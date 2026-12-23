# -*- coding: utf-8 -*-
"""教务处 · 成绩分析（只读统计）。

口径：
- 只做分数分布与集中趋势，输出任何名次 / 排名字段都是设计禁忌；
- 离散度用总体标准差（分母 N）；
- 总分只统计「该考试全部科目都有分数」的学生，避免缺考拉低均值；
- 不修改任何成绩数据，仅读取 exam_batches / exam_scores。
"""

from tasks.domain.academic import exams
from tasks.shared import db


def _scores(plan_id, class_id, subject):
    """取某考试某班某科的分数行（只读）。"""
    return db.q("SELECT s.student_id, s.score, s.full_score FROM exam_scores s "
                "JOIN exam_batches b ON b.id=s.batch_id "
                "WHERE b.plan_id=? AND s.class_id=? AND s.subject=? "
                "ORDER BY s.student_id",
                (str(plan_id), str(class_id), str(subject)))


def _num(value):
    """整数化展示：90.0 → 90，87.5 → 87.5。"""
    value = round(float(value), 1)
    return int(value) if abs(value - int(value)) < 1e-9 else value


def _stats(values, full_total):
    """基础统计：空列表时平均值类字段为 None，通过率归 0。"""
    count = len(values)
    if not count:
        return {"count": 0, "avg": None, "max": None, "min": None,
                "stddev": None, "pass_rate": 0}
    avg = sum(values) / float(count)
    variance = sum((v - avg) ** 2 for v in values) / float(count)
    full = float(full_total or 0)
    passed = len([v for v in values if full > 0 and v >= full * 0.6])
    return {
        "count": count,
        "avg": round(avg, 1),
        "max": round(max(values), 1),
        "min": round(min(values), 1),
        "stddev": round(variance ** 0.5, 1),
        "pass_rate": round(passed * 100.0 / count, 1) if full > 0 else 0,
    }


def _subject_full(plan, subject):
    """该考试某科目的满分；查不到回落 100。"""
    for item in plan.get("subjects") or []:
        if item["subject"] == subject:
            return float(item["full_score"] or 100)
    return 100.0


def _subject_names(plan):
    return [s["subject"] for s in (plan.get("subjects") or [])]


def subject_stats(plan_id, class_id, subject):
    """单科统计。"""
    plan = exams.get_plan(plan_id)
    full = _subject_full(plan, subject)
    values = [float(r["score"]) for r in _scores(plan_id, class_id, subject)]
    stats = _stats(values, full)
    return {"subject": subject, "full_score": full,
            "count": stats["count"], "avg": stats["avg"], "max": stats["max"],
            "min": stats["min"], "stddev": stats["stddev"],
            "pass_rate": stats["pass_rate"]}


def _complete_totals(plan_id, class_id, plan):
    """全科都有分数的学生总分；返回 [(student_id, 总分, {科目: 分数})]。"""
    names = _subject_names(plan)
    if not names:
        return []
    rows = db.q("SELECT s.id, s.student_id, s.subject, s.score FROM exam_scores s "
                "JOIN exam_batches b ON b.id=s.batch_id "
                "WHERE b.plan_id=? AND s.class_id=? ORDER BY s.id",
                (str(plan_id), str(class_id)))
    per = {}
    for r in rows:
        per.setdefault(r["student_id"], {})[r["subject"]] = float(r["score"])
    result = []
    for student_id, subject_scores in per.items():
        if all(name in subject_scores for name in names):
            total = round(sum(subject_scores[name] for name in names), 1)
            result.append((student_id, total, subject_scores))
    return result


def total_stats(plan_id, class_id):
    """总分统计：仅统计全科有分数的学生。"""
    plan = exams.get_plan(plan_id)
    subjects = plan.get("subjects") or []
    names = _subject_names(plan)
    total_full = round(sum(float(s["full_score"] or 0) for s in subjects), 1)
    totals = [total for _, total, _ in _complete_totals(plan_id, class_id, plan)]
    stats = _stats(totals, total_full)
    return {"subjects_count": len(names), "total_full": total_full,
            "total_participants": stats["count"], "avg": stats["avg"],
            "max": stats["max"], "min": stats["min"], "stddev": stats["stddev"],
            "pass_rate": stats["pass_rate"]}


def distribution(plan_id, class_id, subject, bins=10):
    """按满分等分 bins 档的分数分布；最后一档上界包含满分。"""
    plan = exams.get_plan(plan_id)
    full = _subject_full(plan, subject)
    try:
        count = int(bins)
    except (TypeError, ValueError):
        count = 10
    if count < 1:
        count = 10
    values = [float(r["score"]) for r in _scores(plan_id, class_id, subject)]
    items = []
    if full <= 0:
        return {"subject": subject, "bins": count, "items": items}
    width = full / float(count)
    for index in range(count):
        low = round(width * index, 2)
        high = round(full, 2) if index == count - 1 else round(width * (index + 1), 2)
        hit = 0
        for value in values:
            if value < low:
                continue
            if value < high or (index == count - 1 and value <= high):
                hit += 1
        items.append({"from": _num(low), "to": _num(high), "count": hit,
                      "label": "%s-%s" % (_num(low), _num(high))})
    return {"subject": subject, "bins": count, "items": items}


def scatter(plan_id, class_id, subject):
    """单科分 × 总分散点：每点只给序号，不含姓名、不含名次。"""
    plan = exams.get_plan(plan_id)
    names = _subject_names(plan)
    points = _complete_totals(plan_id, class_id, plan)
    roster = db.q("SELECT student_id, student_no FROM students WHERE class_id=?",
                  (str(class_id),))
    order = {}
    for r in roster:
        order[r["student_id"]] = str(r["student_no"] or "") or str(r["student_id"])
    points = [p for p in points if names and subject in p[2]]
    points.sort(key=lambda p: (order.get(p[0], str(p[0])), str(p[0])))
    items = [{"label": "#%d" % (index + 1), "x": p[2][subject], "y": p[1]}
             for index, p in enumerate(points)]
    return {"subject": subject, "items": items}


def _class_name(plan, class_id):
    for item in plan.get("classes") or []:
        if item["class_id"] == class_id:
            return item.get("name") or ""
    row = db.q("SELECT name FROM classes WHERE class_id=?", (str(class_id),), one=True)
    return str((row or {}).get("name") or "")


def summary(plan_id, class_id, subject=""):
    """考试分析汇总：各科统计 + 总分 + 分布 + 散点。"""
    plan = exams.get_plan(plan_id)
    names = _subject_names(plan)
    subject = str(subject or "").strip()
    if subject not in names:
        subject = names[0] if names else ""
    return {
        "plan": {"id": plan["id"], "name": plan["name"], "term": plan["term"],
                 "exam_date": plan["exam_date"]},
        "class": {"class_id": str(class_id), "name": _class_name(plan, class_id)},
        "subjects": [subject_stats(plan_id, class_id, name) for name in names],
        "total": total_stats(plan_id, class_id),
        "distribution": distribution(plan_id, class_id, subject),
        "scatter": scatter(plan_id, class_id, subject),
    }

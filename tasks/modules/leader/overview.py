# -*- coding: utf-8 -*-
"""校领导只读聚合：scope（全校 / 年级 / 班级）× period（日 / 月 / 学期）。

口径与班主任端保持一致：
- 出勤率 = 实到（含迟到）÷ 应到；请假单列，不并入应到；
- 德育只统计 status='confirmed' 事件，净分 = 加分 + 扣分；
- 归寝异常取 dom_dorm.status ∈ unreturned / missing / late；
- 请假 = 电子请假单（已审批）与家长申请（已通过）按学生去重合计；
- 成绩只给均分与及格率参考值，缺数据返回 None，不做排名。

本模块只读，不写任何业务表；不返回敏感内容（不返回成绩明细、不含排名）。
"""

import calendar
from datetime import date, timedelta

from tasks.domain.identity import classes as class_dict
from tasks.shared import db

SCOPES = ("school", "grade", "class")
PERIODS = ("day", "month", "term")
NO_GRADE = "未分年级"

DORM_BAD = ("unreturned", "missing", "late")


class OverviewError(Exception):
    """参数或范围不合法时由接口层映射为 400。"""

    status = 400


# ---------------------------------------------------------------- 时间口径
def _month_bounds(text=""):
    raw = str(text or "").strip()
    try:
        y, m = raw.split("-")
        y, m = int(y), int(m)
        if not (1 <= m <= 12 and 2000 <= y <= 2100):
            raise ValueError
    except Exception:
        today = date.today()
        y, m = today.year, today.month
    last = calendar.monthrange(y, m)[1]
    return date(y, m, 1), date(y, m, last), "%d 年 %d 月" % (y, m)


def _term_bounds(day=None):
    """秋季学期 9/1~次年 1/31；春季学期 2/1~7/31；8 月按秋季学期起点处理。"""
    d = day or date.today()
    y = d.year
    if d.month >= 9:
        return (date(y, 9, 1), date(y + 1, 1, 31),
                "%d—%d 学年第一学期" % (y, y + 1))
    if d.month == 1:
        return (date(y - 1, 9, 1), date(y, 1, 31),
                "%d—%d 学年第一学期" % (y - 1, y))
    if d.month <= 7:
        return (date(y, 2, 1), date(y, 7, 31),
                "%d—%d 学年第二学期" % (y - 1, y))
    return (date(y, 9, 1), date(y + 1, 1, 31),
            "%d—%d 学年第一学期" % (y, y + 1))


def _day_bounds(text=""):
    raw = str(text or "").strip()
    try:
        d = date.fromisoformat(raw) if raw else date.today()
    except ValueError:
        raise OverviewError("date 格式应为 YYYY-MM-DD")
    return d, d, "%d 年 %d 月 %d 日" % (d.year, d.month, d.day)


def resolve_period(period, month="", day=""):
    period = str(period or "month").strip()
    if period not in PERIODS:
        raise OverviewError("period 只能为 day / month / term")
    if period == "day":
        return period, _day_bounds(day)
    if period == "term":
        return period, _term_bounds()
    return period, _month_bounds(month)


# ---------------------------------------------------------------- 范围口径
def _all_classes():
    try:
        return [dict(c) for c in class_dict.list()]
    except Exception:
        return []


def grade_label(item):
    return str(item.get("grade") or "").strip() or NO_GRADE


def scoped_classes(scope, grade="", class_id=""):
    """返回 (scope, scope_label, classes)。非法范围抛 OverviewError。"""
    scope = str(scope or "school").strip()
    if scope not in SCOPES:
        raise OverviewError("scope 只能为 school / grade / class")
    items = _all_classes()
    if scope == "class":
        cid = str(class_id or "").strip()
        if not cid:
            raise OverviewError("scope=class 时必须提供 class_id")
        picked = [c for c in items if str(c.get("class_id")) == cid]
        if not picked:
            raise OverviewError("班级不存在：%s" % cid)
        name = picked[0].get("name") or ("%s班" % cid)
        return scope, name, picked
    if scope == "grade":
        g = str(grade or "").strip()
        if not g:
            raise OverviewError("scope=grade 时必须提供 grade")
        if g == NO_GRADE:
            picked = [c for c in items if grade_label(c) == NO_GRADE]
        else:
            picked = [c for c in items if grade_label(c) == g]
        if not picked:
            raise OverviewError("年级不存在：%s" % g)
        return scope, g, picked
    return scope, "全校", items


def options():
    """领导看板筛选项：年级（含未分年级）与班级。"""
    items = _all_classes()
    grades = sorted({grade_label(c) for c in items})
    return {
        "scopes": [{"key": "school", "label": "全校"},
                   {"key": "grade", "label": "按年级"},
                   {"key": "class", "label": "按班级"}],
        "periods": [{"key": "day", "label": "按日"},
                    {"key": "month", "label": "按月"},
                    {"key": "term", "label": "按学期"}],
        "grades": grades,
        "classes": [{"class_id": str(c["class_id"]),
                     "name": c.get("name") or ("%s班" % c["class_id"]),
                     "grade": grade_label(c)} for c in items],
    }


# ---------------------------------------------------------------- 明细聚合
def _in_clause(values):
    return ",".join("?" for _ in values)


def _student_counts(class_ids):
    """班级 → 学生数。"""
    if not class_ids:
        return {}
    rows = db.q("SELECT class_id,COUNT(*) AS n FROM students WHERE class_id IN ("
                + _in_clause(class_ids) + ") GROUP BY class_id", tuple(class_ids))
    return {str(r["class_id"]): int(r["n"] or 0) for r in rows}


def _attendance(class_ids, start, end):
    """按班级与按日聚合出勤；返回 (by_class, by_day)。"""
    by_class, by_day = {}, {}
    if not class_ids:
        return by_class, by_day
    rows = db.q(
        "SELECT class_id,date,status,COUNT(*) AS n FROM dom_attendance "
        "WHERE date BETWEEN ? AND ? AND class_id IN (" + _in_clause(class_ids) + ") "
        "GROUP BY class_id,date,status",
        tuple([start.isoformat(), end.isoformat()] + list(class_ids)))
    for r in rows:
        cid, day, status, n = str(r["class_id"]), r["date"], str(r["status"]), int(r["n"] or 0)
        item = by_class.setdefault(cid, {"present": 0, "absent": 0, "leave": 0,
                                         "late_morning": 0, "late_noon": 0, "other": 0})
        bucket = by_day.setdefault(day, {"present": 0, "absent": 0, "leave": 0,
                                         "late_morning": 0, "late_noon": 0, "other": 0})
        if status in ("late", "late_morning"):
            key = "late_morning"
        elif status in ("absent", "leave", "present", "late_noon"):
            key = status
        else:
            key = "other"
        item[key] += n
        bucket[key] += n
    return by_class, by_day


def _attendance_summary(bucket):
    bucket = bucket or {}
    due = (int(bucket.get("present") or 0) + int(bucket.get("absent") or 0)
           + int(bucket.get("late_morning") or 0) + int(bucket.get("late_noon") or 0))
    attended = (int(bucket.get("present") or 0) + int(bucket.get("late_morning") or 0)
                + int(bucket.get("late_noon") or 0))
    late = int(bucket.get("late_morning") or 0) + int(bucket.get("late_noon") or 0)
    return {
        "due": due, "attended": attended,
        "present": int(bucket.get("present") or 0),
        "absent": int(bucket.get("absent") or 0),
        "leave": int(bucket.get("leave") or 0),
        "late": late,
        "rate": round(attended * 100.0 / due, 1) if due else None,
        "issue_total": int(bucket.get("absent") or 0) + late,
    }


def _moral(class_ids, start, end):
    """德育：只计已确认事件；返回 (by_class, by_day, totals)。"""
    by_class, by_day = {}, {}
    totals = {"gain": 0, "loss": 0, "net": 0, "confirmed": 0, "pending": 0}
    if not class_ids:
        return by_class, by_day, totals
    args = tuple([start.isoformat(), end.isoformat()] + list(class_ids))
    for r in db.q(
            "SELECT class_id,event_date,"
            "SUM(CASE WHEN points>0 THEN points ELSE 0 END) AS pos,"
            "SUM(CASE WHEN points<0 THEN points ELSE 0 END) AS neg,"
            "SUM(points) AS net,COUNT(*) AS n FROM dom_behavior "
            "WHERE status='confirmed' AND event_date BETWEEN ? AND ? "
            "AND class_id IN (" + _in_clause(class_ids) + ") GROUP BY class_id,event_date",
            args):
        cid, day = str(r["class_id"]), r["event_date"]
        pos, neg = int(r["pos"] or 0), int(r["neg"] or 0)
        item = by_class.setdefault(cid, {"gain": 0, "loss": 0, "net": 0, "confirmed": 0})
        item["gain"] += pos
        item["loss"] += neg
        item["net"] += int(r["net"] or 0)
        item["confirmed"] += int(r["n"] or 0)
        b = by_day.setdefault(day, {"gain": 0, "loss": 0, "net": 0, "confirmed": 0})
        b["gain"] += pos
        b["loss"] += neg
        b["net"] += int(r["net"] or 0)
        b["confirmed"] += int(r["n"] or 0)
    for item in by_class.values():
        totals["gain"] += item["gain"]
        totals["loss"] += item["loss"]
        totals["net"] += item["net"]
        totals["confirmed"] += item["confirmed"]
    pending = db.q(
        "SELECT COUNT(*) AS n FROM dom_behavior WHERE status='pending' "
        "AND event_date BETWEEN ? AND ? AND class_id IN (" + _in_clause(class_ids) + ")",
        args, one=True)
    totals["pending"] = int(pending["n"] or 0) if pending else 0
    return by_class, by_day, totals


def _dorm(class_ids, start, end):
    """归寝异常：按班级与按日计数（未就绪的日期不臆造数据）。"""
    by_class, by_day = {}, {}
    if not class_ids:
        return by_class, by_day
    rows = db.q(
        "SELECT class_id,date,COUNT(*) AS n FROM dom_dorm "
        "WHERE date BETWEEN ? AND ? AND status IN ('unreturned','missing','late') "
        "AND class_id IN (" + _in_clause(class_ids) + ") GROUP BY class_id,date",
        tuple([start.isoformat(), end.isoformat()] + list(class_ids)))
    for r in rows:
        cid, day, n = str(r["class_id"]), r["date"], int(r["n"] or 0)
        by_class[cid] = by_class.get(cid, 0) + n
        by_day[day] = by_day.get(day, 0) + n
    return by_class, by_day


def _leaves(class_ids, start, end):
    """请假：电子请假单（已批）+ 家长申请（已通过），按 (班级, 学生, 日期) 去重合计。"""
    by_class = {}
    if not class_ids:
        return by_class
    first, last = start.isoformat(), end.isoformat()
    seen = {}

    def _add(rows):
        for r in rows:
            try:
                d = date.fromisoformat(r["date_from"])
                e = date.fromisoformat(r["date_to"])
            except (KeyError, TypeError, ValueError):
                continue
            if e < d:
                continue
            bucket = seen.setdefault((str(r["class_id"]), str(r["student_id"])), set())
            cur = d
            while cur <= e:
                bucket.add(cur.isoformat())
                cur += timedelta(days=1)

    _add(db.q(
        "SELECT class_id,student_id,date_from,date_to FROM dom_leave "
        "WHERE approved=1 AND NOT (date_to < ? OR date_from > ?) "
        "AND class_id IN (" + _in_clause(class_ids) + ")",
        tuple([first, last] + list(class_ids))))
    try:
        _add(db.q(
            "SELECT class_id,student_id,date_from,date_to FROM leave_requests "
            "WHERE status='approved' AND NOT (date_to < ? OR date_from > ?) "
            "AND class_id IN (" + _in_clause(class_ids) + ")",
            tuple([first, last] + list(class_ids))))
    except Exception:
        pass
    for (cid, _sid), dates in seen.items():
        by_class[cid] = by_class.get(cid, 0) + len(dates)
    return by_class


def _scores(class_ids, start, end):
    """成绩参考值：均分（百分制折算）与及格率；无数据返回 None。"""
    totals = {"avg_rate": None, "pass_rate": None, "samples": 0}
    by_class = {}
    if not class_ids:
        return by_class, totals
    try:
        rows = db.q(
            "SELECT s.class_id,COUNT(*) AS n,"
            "AVG(CASE WHEN s.full_score>0 THEN s.score*100.0/s.full_score ELSE s.score END) AS avg_rate,"
            "SUM(CASE WHEN s.full_score>0 AND s.score*1.0/s.full_score>=0.6 THEN 1 ELSE 0 END) AS passed "
            "FROM exam_scores s JOIN exam_batches b ON b.id=s.batch_id "
            "WHERE b.exam_date BETWEEN ? AND ? AND s.class_id IN ("
            + _in_clause(class_ids) + ") GROUP BY s.class_id",
            tuple([start.isoformat(), end.isoformat()] + list(class_ids)))
    except Exception:
        return by_class, totals
    total_n = total_pass = 0
    weighted = 0.0
    for r in rows:
        n = int(r["n"] or 0)
        passed = int(r["passed"] or 0)
        avg_rate = round(float(r["avg_rate"] or 0), 1)
        by_class[str(r["class_id"])] = {
            "samples": n, "avg_rate": avg_rate,
            "pass_rate": round(passed * 100.0 / n, 1) if n else None,
        }
        total_n += n
        total_pass += passed
        weighted += avg_rate * n
    if total_n:
        totals.update({
            "avg_rate": round(weighted / total_n, 1),
            "pass_rate": round(total_pass * 100.0 / total_n, 1),
            "samples": total_n,
        })
    return by_class, totals


def _focus(class_ids, start, end, names, limit=10):
    """重点名单：出勤异常与德育扣分靠前的学生（不含排名，仅提示核查）。"""
    if not class_ids:
        return []
    first, last = start.isoformat(), end.isoformat()
    args = tuple([first, last] + list(class_ids))
    rows = db.q(
        "SELECT a.class_id,a.student_id,"
        "SUM(CASE WHEN a.status='absent' THEN 1 ELSE 0 END) AS absent,"
        "SUM(CASE WHEN a.status IN ('late','late_morning','late_noon') THEN 1 ELSE 0 END) AS late "
        "FROM dom_attendance a WHERE a.date BETWEEN ? AND ? AND a.class_id IN ("
        + _in_clause(class_ids) + ") GROUP BY a.class_id,a.student_id", args)
    att = {(str(r["class_id"]), str(r["student_id"])): (int(r["absent"] or 0), int(r["late"] or 0))
           for r in rows}
    moral = {(str(r["class_id"]), str(r["student_id"])): int(r["net"] or 0) for r in db.q(
        "SELECT class_id,student_id,SUM(points) AS net FROM dom_behavior "
        "WHERE status='confirmed' AND points<0 AND event_date BETWEEN ? AND ? "
        "AND class_id IN (" + _in_clause(class_ids) + ") GROUP BY class_id,student_id", args)}
    keys = set(att) | set(moral)
    items = []
    for key in keys:
        absent, late = att.get(key, (0, 0))
        net = moral.get(key, 0)
        if not absent and not late and not net:
            continue
        cid, sid = key
        item = names.get(key) or {}
        items.append({
            "class_id": cid, "class_name": item.get("class_name") or ("%s班" % cid),
            "student_id": sid, "student_no": item.get("student_no") or "",
            "name": item.get("name") or "",
            "absent": absent, "late": late, "moral_loss": net,
            "weight": absent * 2 + late + abs(net),
        })
    items.sort(key=lambda x: (-x["weight"], x["class_id"], x["student_no"], x["student_id"]))
    return items[:limit]


def _student_names(class_ids):
    if not class_ids:
        return {}
    cls = {str(c["class_id"]): (c.get("name") or ("%s班" % c["class_id"])) for c in _all_classes()}
    rows = db.q(
        "SELECT class_id,student_id,COALESCE(student_no,'') AS student_no,"
        "COALESCE(name,'') AS name FROM students WHERE class_id IN ("
        + _in_clause(class_ids) + ")", tuple(class_ids))
    out = {}
    for r in rows:
        cid, sid = str(r["class_id"]), str(r["student_id"])
        out[(cid, sid)] = {"class_name": cls.get(cid, "%s班" % cid),
                           "student_no": r["student_no"], "name": r["name"]}
    return out


def _series(period, start, end, att_by_day, moral_by_day, dorm_by_day):
    """走势序列：日 → 逐日；月 → 逐日（省略未来无数据日）；学期 → 逐月。"""
    def bucket_of(day_key):
        return {
            "key": day_key,
            "label": ("%d日" % int(day_key[8:10])) if period != "term" else ("%d月" % int(day_key[5:7])),
            "_att": {"present": 0, "absent": 0, "leave": 0, "late_morning": 0,
                     "late_noon": 0, "other": 0},
            "_moral": {"gain": 0, "loss": 0, "net": 0, "confirmed": 0},
            "_dorm": 0,
        }

    buckets = {}
    if period == "term":
        cursor = date(start.year, start.month, 1)
        while cursor <= end:
            key = cursor.isoformat()[:7]
            buckets[key] = bucket_of(key)
            cursor = date(cursor.year + (1 if cursor.month == 12 else 0),
                          1 if cursor.month == 12 else cursor.month + 1, 1)
    else:
        cursor = start
        while cursor <= end:
            key = cursor.isoformat()
            buckets[key] = bucket_of(key)
            cursor += timedelta(days=1)

    def key_of(day_text):
        return day_text[:7] if period == "term" else day_text

    for day_text, value in att_by_day.items():
        key = key_of(day_text)
        if key in buckets:
            for k in buckets[key]["_att"]:
                buckets[key]["_att"][k] += int(value.get(k) or 0)
    for day_text, value in moral_by_day.items():
        key = key_of(day_text)
        if key in buckets:
            for k in buckets[key]["_moral"]:
                buckets[key]["_moral"][k] += int(value.get(k) or 0)
    for day_text, value in dorm_by_day.items():
        key = key_of(day_text)
        if key in buckets:
            buckets[key]["_dorm"] += int(value or 0)

    today_key = date.today().isoformat()
    out = []
    for key in sorted(buckets):
        item = buckets[key]
        att = _attendance_summary(item["_att"])
        # 未来日期且无任何数据：不展示，避免走势出现整段空白
        if key > (today_key[:7] if period == "term" else today_key) and not att["due"] \
                and not item["_moral"]["confirmed"] and not item["_dorm"]:
            continue
        out.append({
            "key": key, "label": item["label"],
            "rate": att["rate"], "issue_total": att["issue_total"],
            "due": att["due"], "attended": att["attended"],
            "moral_net": item["_moral"]["net"],
            "moral_confirmed": item["_moral"]["confirmed"],
            "dorm": item["_dorm"],
        })
    return out


# ---------------------------------------------------------------- 对外入口
def overview(scope="school", period="month", month="", day="", grade="", class_id=""):
    period, (start, end, label) = resolve_period(period, month, day)
    scope, scope_label, picked = scoped_classes(scope, grade, class_id)
    class_ids = [str(c["class_id"]) for c in picked]

    counts = _student_counts(class_ids)
    att_by_class, att_by_day = _attendance(class_ids, start, end)
    moral_by_class, moral_by_day, moral_totals = _moral(class_ids, start, end)
    dorm_by_class, dorm_by_day = _dorm(class_ids, start, end)
    leave_by_class = _leaves(class_ids, start, end)
    score_by_class, score_totals = _scores(class_ids, start, end)

    att_totals = _attendance_summary({
        "present": sum(v["present"] for v in att_by_class.values()),
        "absent": sum(v["absent"] for v in att_by_class.values()),
        "leave": sum(v["leave"] for v in att_by_class.values()),
        "late_morning": sum(v["late_morning"] for v in att_by_class.values()),
        "late_noon": sum(v["late_noon"] for v in att_by_class.values()),
    })

    # 分布：全校 → 按年级；年级 / 班级 → 按班级
    group_by_grade = scope == "school"
    groups = {}
    for c in picked:
        cid = str(c["class_id"])
        key = grade_label(c) if group_by_grade else cid
        g = groups.setdefault(key, {
            "key": key,
            "label": key if group_by_grade else (c.get("name") or ("%s班" % cid)),
            "classes": 0, "students": 0,
            "_att": {"present": 0, "absent": 0, "leave": 0,
                     "late_morning": 0, "late_noon": 0, "other": 0},
            "moral_net": 0, "dorm": 0, "leave": 0, "_score_samples": 0,
            "_score_weighted": 0.0,
        })
        g["classes"] += 1
        g["students"] += int(counts.get(cid) or 0)
        v = att_by_class.get(cid) or {}
        for k in g["_att"]:
            g["_att"][k] += int(v.get(k) or 0)
        g["moral_net"] += int((moral_by_class.get(cid) or {}).get("net") or 0)
        g["dorm"] += int(dorm_by_class.get(cid) or 0)
        g["leave"] += int(leave_by_class.get(cid) or 0)
        score = score_by_class.get(cid)
        if score:
            g["_score_samples"] += score["samples"]
            g["_score_weighted"] += score["avg_rate"] * score["samples"]

    distribution = []
    for key in sorted(groups):
        g = groups[key]
        att = _attendance_summary(g.pop("_att"))
        samples = g.pop("_score_samples")
        weighted = g.pop("_score_weighted")
        g["attendance"] = att
        g["score_avg"] = round(weighted / samples, 1) if samples else None
        distribution.append(g)

    names = _student_names(class_ids)
    focus = _focus(class_ids, start, end, names)

    return {
        "scope": scope, "scope_label": scope_label,
        "period": period, "label": label,
        "range": {"start": start.isoformat(), "end": end.isoformat()},
        "meta": {"leave_rule": "请假单列、不计入应到"},
        "totals": {
            "classes": len(picked),
            "students": sum(int(counts.get(cid) or 0) for cid in class_ids),
        },
        "kpi": {
            "attendance": att_totals,
            "moral": moral_totals,
            "dorm": {"anomalies": sum(int(v or 0) for v in dorm_by_class.values())},
            "leave": {"approved": sum(int(v or 0) for v in leave_by_class.values())},
            "score": score_totals,
        },
        "series": _series(period, start, end, att_by_day, moral_by_day, dorm_by_day),
        "distribution": distribution,
        "focus": focus,
        "options": options(),
    }

# -*- coding: utf-8 -*-
"""教务处 · 校级考试计划（考试 → 科目 → 各班成绩录入进度）。

口径：
- 考试计划只描述「考什么、什么时候考、哪些班考」，不含排名；
- 成绩实体仍落在任课教师端已有的 exam_batches / exam_scores，
  本模块只负责按计划建班级批次并把批次挂到计划上（plan_id），
  不新增成绩表、不覆盖 teachers.py 的任教绑定表结构；
- 幂等：同名同日期只能有一个计划；同一班级 + 计划 + 科目重复建批次即复用。
"""

import sqlite3
from datetime import date, datetime

from tasks.domain.growth.exam_scores import current_term, get_or_create_batch
from tasks.shared import db


class ExamError(Exception):
    """业务异常基类：status 供接口层映射 HTTP 状态码。"""

    status = 400


class InvalidInput(ExamError):
    status = 400


class NotFound(ExamError):
    status = 404


class Duplicate(ExamError):
    status = 400


SCHEMA = """
-- 考试计划：一次校级考试（可含多科目、多班级）
CREATE TABLE IF NOT EXISTS exam_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  term TEXT NOT NULL DEFAULT '',
  grade TEXT NOT NULL DEFAULT '',
  exam_date TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_exam_plans_unique ON exam_plans(name, exam_date);
CREATE INDEX IF NOT EXISTS idx_exam_plans_term ON exam_plans(term, exam_date);

-- 考试科目与满分
CREATE TABLE IF NOT EXISTS exam_plan_subjects (
  plan_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  full_score REAL NOT NULL DEFAULT 100,
  sort INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (plan_id, subject)
);
"""

STATUS = {"draft": "草稿", "ongoing": "进行中", "published": "已发布", "archived": "已归档"}

# 可担任任课教师的账号类别
TEACHER_CATEGORIES = ("教师", "行政", "领导", "政教处", "教务处")
DISABLED_STATUS = ("停用", "disabled", "inactive")


def ensure_schema():
    c = db.connect()
    try:
        c.executescript(SCHEMA)
        c.commit()
    finally:
        c.close()
    _migrate()


def init():
    ensure_schema()


def _migrate():
    """兼容已有库：给 exam_batches 幂等补加 plan_id，并建计划索引。"""
    c = db.connect()
    try:
        cols = {r["name"] for r in c.execute("PRAGMA table_info(exam_batches)").fetchall()}
        if not cols:
            return
        if "plan_id" not in cols:
            c.execute("ALTER TABLE exam_batches ADD COLUMN plan_id TEXT NOT NULL DEFAULT ''")
        c.execute("CREATE INDEX IF NOT EXISTS idx_exam_batches_plan "
                  "ON exam_batches(plan_id, class_id)")
        c.commit()
    finally:
        c.close()


# ---------------------------------------------------------------- 基础字典
def classes():
    """全校在用班级：按年级 / 班号排序。"""
    rows = db.q("SELECT class_id, name, grade FROM classes WHERE status='active' "
                "ORDER BY grade, class_id")
    return [{"class_id": r["class_id"], "name": r["name"] or "",
             "grade": r["grade"] or ""} for r in rows]


def teachers():
    """可安排课程的教师名单：优先学校账号表，缺失时回落到通讯录职务表。"""
    items = []
    seen = set()
    try:
        rows = db.q("SELECT userid, name, category, status FROM school_accounts "
                    "ORDER BY name")
    except sqlite3.Error:
        rows = []
    for r in rows:
        uid = str(r.get("userid") or "").strip()
        if not uid or uid in seen:
            continue
        category = str(r.get("category") or "").strip()
        if category not in TEACHER_CATEGORIES:
            continue
        if str(r.get("status") or "").strip() in DISABLED_STATUS:
            continue
        seen.add(uid)
        items.append({"user_id": uid, "name": str(r.get("name") or "").strip(),
                      "category": category})
    if items:
        return items
    try:
        rows = db.q("SELECT user_id, name FROM org_posts ORDER BY name")
    except sqlite3.Error:
        rows = []
    for r in rows:
        uid = str(r.get("user_id") or "").strip()
        if not uid or uid in seen:
            continue
        seen.add(uid)
        items.append({"user_id": uid, "name": str(r.get("name") or "").strip(),
                      "category": ""})
    return items


# ---------------------------------------------------------------- 入参校验
def _clean_name(name):
    text = str(name or "").strip()
    if not text:
        raise InvalidInput("请填写考试名称")
    if len(text) > 40:
        raise InvalidInput("考试名称不能超过 40 字")
    return text


def _clean_date(text):
    value = str(text or "").strip() or date.today().isoformat()
    try:
        datetime.strptime(value, "%Y-%m-%d")
    except ValueError:
        raise InvalidInput("考试日期格式应为 YYYY-MM-DD")
    return value


def _clean_subjects(subjects):
    """校验科目清单：至少 1 个，科目名去空格非空且 ≤20 字。"""
    if not isinstance(subjects, list) or not subjects:
        raise InvalidInput("请至少设置一个考试科目")
    items = []
    seen = set()
    for raw in subjects:
        if not isinstance(raw, dict):
            continue
        subject = str(raw.get("subject") or "").strip()
        if not subject:
            raise InvalidInput("科目名称不能为空")
        if len(subject) > 20:
            raise InvalidInput("科目名称不能超过 20 字")
        if subject in seen:
            continue
        try:
            full = round(float(raw.get("full_score") or 100), 1)
        except (TypeError, ValueError):
            raise InvalidInput("满分格式错误")
        if full < 1 or full > 1000:
            raise InvalidInput("满分应在 1 到 1000 之间")
        seen.add(subject)
        items.append({"subject": subject, "full_score": full})
    if not items:
        raise InvalidInput("请至少设置一个考试科目")
    return items


# ---------------------------------------------------------------- 考试计划
def _plan_row(plan_id):
    row = db.q("SELECT * FROM exam_plans WHERE id=?", (str(plan_id),), one=True)
    if not row:
        raise NotFound("考试不存在")
    return row


def _class_ids_for(plan):
    """该考试适用班级：年级为空视为全校；否则按年级过滤。"""
    grade = str(plan.get("grade") or "").strip()
    if grade:
        rows = db.q("SELECT class_id FROM classes WHERE status='active' AND grade=? "
                    "ORDER BY class_id", (grade,))
    else:
        rows = db.q("SELECT class_id FROM classes WHERE status='active' ORDER BY class_id")
    return [r["class_id"] for r in rows]


def _subjects_of(plan_id):
    rows = db.q("SELECT subject, full_score, sort FROM exam_plan_subjects "
                "WHERE plan_id=? ORDER BY sort, subject", (str(plan_id),))
    return [{"subject": r["subject"], "full_score": r["full_score"], "sort": r["sort"]}
            for r in rows]


def create_plan(name, term, grade, exam_date, subjects, note="", created_by=""):
    """新建考试计划（草稿）并写入科目清单；同名同日期视为重复。"""
    name = _clean_name(name)
    exam_date = _clean_date(exam_date)
    term = str(term or "").strip() or current_term()
    grade = str(grade or "").strip()
    items = _clean_subjects(subjects)
    if db.q("SELECT 1 FROM exam_plans WHERE name=? AND exam_date=?",
            (name, exam_date), one=True):
        raise Duplicate("同名同日期的考试已存在")
    plan_id = db.uid("ep_")
    now = db.now()
    stmts = [(
        "INSERT INTO exam_plans(id,name,term,grade,exam_date,status,note,created_by,"
        "created_at,updated_at) VALUES(?,?,?,?,?, 'draft',?,?,?,?)",
        (plan_id, name, term, grade, exam_date, str(note or "").strip(),
         str(created_by or ""), now, now))]
    for index, item in enumerate(items):
        stmts.append((
            "INSERT INTO exam_plan_subjects(plan_id,subject,full_score,sort) "
            "VALUES(?,?,?,?)",
            (plan_id, item["subject"], item["full_score"], index)))
    db.exec_many(stmts)
    return get_plan(plan_id)


def update_plan(plan_id, name=None, term=None, grade=None, exam_date=None,
                note=None, subjects=None):
    """按传入的非 None 字段更新；subjects 传入时整体替换科目清单。"""
    plan = _plan_row(plan_id)
    sets = []
    args = []
    if name is not None:
        name = _clean_name(name)
        sets.append("name=?")
        args.append(name)
    if exam_date is not None:
        exam_date = _clean_date(exam_date)
        sets.append("exam_date=?")
        args.append(exam_date)
    if term is not None:
        sets.append("term=?")
        args.append(str(term).strip())
    if grade is not None:
        sets.append("grade=?")
        args.append(str(grade).strip())
    if note is not None:
        sets.append("note=?")
        args.append(str(note).strip())
    final_name = name if name is not None else plan["name"]
    final_date = exam_date if exam_date is not None else plan["exam_date"]
    if final_name != plan["name"] or final_date != plan["exam_date"]:
        if db.q("SELECT 1 FROM exam_plans WHERE name=? AND exam_date=? AND id<>?",
                (final_name, final_date, plan["id"]), one=True):
            raise Duplicate("同名同日期的考试已存在")
    items = _clean_subjects(subjects) if subjects is not None else None
    stmts = []
    if sets:
        sets.append("updated_at=?")
        args.append(db.now())
        args.append(plan["id"])
        stmts.append(("UPDATE exam_plans SET %s WHERE id=?" % ", ".join(sets),
                      tuple(args)))
    if items is not None:
        stmts.append(("DELETE FROM exam_plan_subjects WHERE plan_id=?", (plan["id"],)))
        for index, item in enumerate(items):
            stmts.append((
                "INSERT INTO exam_plan_subjects(plan_id,subject,full_score,sort) "
                "VALUES(?,?,?,?)",
                (plan["id"], item["subject"], item["full_score"], index)))
    if stmts:
        db.exec_many(stmts)
    return get_plan(plan["id"])


def set_status(plan_id, status, actor=""):
    """流转考试状态；首次发布时通知适用班级的任课教师（通知失败不影响状态）。"""
    status = str(status or "").strip()
    if status not in STATUS:
        raise InvalidInput("考试状态不合法")
    plan = get_plan(plan_id)
    old_status = plan["status"]
    if old_status != status:
        db.exec_("UPDATE exam_plans SET status=?, updated_at=? WHERE id=?",
                 (status, db.now(), plan["id"]))
    if old_status != "published" and status == "published":
        try:
            from tasks.domain.collaboration import notifications
            from tasks.shared import db as _db
            class_ids = [c["class_id"] for c in plan["classes"]]
            rows = []
            if class_ids:
                rows = _db.q(
                    "SELECT DISTINCT user_id FROM teaching_assignments "
                    "WHERE status='active' AND class_id IN (%s)"
                    % ",".join("?" * len(class_ids)), tuple(class_ids))
            for r in rows:
                notifications.publish(
                    notifications.user_key(r["user_id"]), "user", "announcement",
                    "考试安排：%s" % plan["name"],
                    "考试日期 %s，请及时录入所任班级学科成绩。" % plan["exam_date"],
                    link="/api/teacher", source="academic.exam_publish",
                    ref_type="exam_plan", ref_id=plan["id"])
        except Exception:
            pass
    return get_plan(plan["id"])


def list_plans(term="", status="", limit=100):
    """考试计划清单（含科目数 / 适用班级数），按考试日期倒序。"""
    sql = ("SELECT p.*, (SELECT COUNT(*) FROM exam_plan_subjects s WHERE s.plan_id=p.id) "
           "AS subject_count FROM exam_plans p WHERE 1=1")
    args = []
    if term:
        sql += " AND p.term=?"
        args.append(str(term))
    if status:
        sql += " AND p.status=?"
        args.append(str(status))
    sql += " ORDER BY p.exam_date DESC, p.created_at DESC LIMIT ?"
    args.append(int(limit))
    items = []
    for r in db.q(sql, tuple(args)):
        items.append({
            "id": r["id"], "name": r["name"], "term": r["term"] or "",
            "grade": r["grade"] or "", "exam_date": r["exam_date"],
            "status": r["status"], "status_label": STATUS.get(r["status"], r["status"]),
            "subject_count": r["subject_count"] or 0,
            "class_count": len(_class_ids_for(r)),
        })
    return items


def get_plan(plan_id):
    """考试详情：科目、适用班级与各班成绩录入进度（按班级批次 × 科目计格子）。"""
    plan = _plan_row(plan_id)
    subjects = _subjects_of(plan["id"])
    class_ids = _class_ids_for(plan)
    rows = db.q("SELECT class_id, name, grade FROM classes WHERE status='active' "
                "AND class_id IN (%s) ORDER BY grade, class_id"
                % ",".join("?" * len(class_ids)), tuple(class_ids)) if class_ids else []
    class_items = [{"class_id": r["class_id"], "name": r["name"] or "",
                    "grade": r["grade"] or ""} for r in rows]
    expected = len(class_items) * len(subjects)
    entered_row = db.q(
        "SELECT COUNT(DISTINCT s.batch_id||'|'||s.subject) AS n FROM exam_scores s "
        "JOIN exam_batches b ON b.id=s.batch_id WHERE b.plan_id=?",
        (plan["id"],), one=True)
    entered = int((entered_row or {}).get("n") or 0)
    by_subject = []
    for item in subjects:
        got = db.q(
            "SELECT COUNT(DISTINCT s.class_id) AS n FROM exam_scores s "
            "JOIN exam_batches b ON b.id=s.batch_id "
            "WHERE b.plan_id=? AND s.subject=?",
            (plan["id"], item["subject"]), one=True)
        by_subject.append({
            "subject": item["subject"],
            "entered_classes": int((got or {}).get("n") or 0),
            "expected_classes": len(class_items),
        })
    percent = int(round(entered * 100.0 / expected)) if expected else 0
    if percent > 100:
        percent = 100
    return {
        "id": plan["id"], "name": plan["name"], "term": plan["term"] or "",
        "grade": plan["grade"] or "", "exam_date": plan["exam_date"],
        "status": plan["status"], "status_label": STATUS.get(plan["status"], plan["status"]),
        "note": plan["note"] or "", "created_by": plan["created_by"] or "",
        "created_at": plan["created_at"],
        "subjects": subjects,
        "classes": class_items,
        "progress": {"expected": expected, "entered": entered, "percent": percent,
                     "by_subject": by_subject},
    }


# ---------------------------------------------------------------- 成绩录入
def ensure_batch(plan, class_id, subject):
    """取（或建）该班该考试的班级批次，并把批次挂到计划上。"""
    batch = get_or_create_batch(str(class_id), plan["name"], plan["exam_date"],
                                created_by=str(plan.get("created_by") or ""))
    if str(batch.get("plan_id") or "") != str(plan["id"]):
        db.exec_("UPDATE exam_batches SET plan_id=? WHERE id=?",
                 (plan["id"], batch["id"]))
        batch["plan_id"] = plan["id"]
    return batch


def save_scores(plan_id, class_id, subject, rows, actor=""):
    """教务处按「考试 + 班级 + 科目」代录成绩；口径与任课教师端一致。"""
    plan = get_plan(plan_id)
    class_id = str(class_id or "").strip()
    subject = str(subject or "").strip()
    class_ids = [c["class_id"] for c in plan["classes"]]
    if class_id not in class_ids:
        raise InvalidInput("该班级不在本次考试范围内")
    subject_map = {s["subject"]: s["full_score"] for s in plan["subjects"]}
    if subject not in subject_map:
        raise InvalidInput("该科目不在本次考试科目内")
    full_score = float(subject_map[subject] or 100)
    if not isinstance(rows, list) or not rows:
        raise InvalidInput("请至少填写一条成绩")
    roster = {r["student_id"] for r in
              db.q("SELECT student_id FROM students WHERE class_id=?", (class_id,))}
    clean = []
    for raw in rows:
        if not isinstance(raw, dict):
            continue
        sid = str(raw.get("student_id") or "").strip()
        if sid not in roster:
            raise InvalidInput("学生不在本班：%s" % sid)
        if raw.get("score") in (None, ""):
            continue
        try:
            score = round(float(raw.get("score")), 1)
        except (TypeError, ValueError):
            raise InvalidInput("分数格式错误")
        if score < 0 or score > full_score:
            raise InvalidInput("分数应在 0 到满分之间")
        clean.append((sid, score))
    if not clean:
        raise InvalidInput("请至少填写一条成绩")
    batch = ensure_batch(plan, class_id, subject)
    now = db.now()
    teacher = str(actor or plan.get("created_by") or "")
    db.exec_many([
        ("INSERT INTO exam_scores(batch_id,class_id,student_id,subject,score,full_score,"
         "teacher_user_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?) "
         "ON CONFLICT(batch_id,class_id,student_id,subject) DO UPDATE SET "
         "score=excluded.score, full_score=excluded.full_score, "
         "teacher_user_id=excluded.teacher_user_id, updated_at=excluded.updated_at",
         (batch["id"], class_id, sid, subject, score, full_score, teacher, now, now))
        for sid, score in clean
    ])
    return {"plan_id": plan["id"], "class_id": class_id, "subject": subject,
            "batch_id": batch["id"], "saved": len(clean)}


def scores(plan_id, class_id, subject=""):
    """读取某班该考试已录成绩（学号 / 姓名由 students 表补全）。"""
    sql = ("SELECT s.student_id, st.student_no, st.name, s.subject, s.score, "
           "s.full_score FROM exam_scores s "
           "JOIN exam_batches b ON b.id=s.batch_id "
           "LEFT JOIN students st ON st.class_id=s.class_id "
           "AND st.student_id=s.student_id "
           "WHERE b.plan_id=? AND s.class_id=?")
    args = [str(plan_id), str(class_id)]
    if subject:
        sql += " AND s.subject=?"
        args.append(str(subject))
    sql += " ORDER BY s.subject, st.student_no, s.student_id"
    return [{"student_id": r["student_id"], "student_no": r["student_no"] or "",
             "name": r["name"] or "", "subject": r["subject"],
             "score": r["score"], "full_score": r["full_score"]}
            for r in db.q(sql, tuple(args))]


def overview():
    """教务处首页概览：班级 / 任教绑定 / 本学期考试计划 / 最近一次考试。"""
    cls = db.q("SELECT COUNT(*) AS n FROM classes WHERE status='active'", one=True)
    assigns = db.q("SELECT COUNT(*) AS n FROM teaching_assignments WHERE status='active'",
                   one=True)
    term = current_term()
    plans = db.q("SELECT COUNT(*) AS n FROM exam_plans WHERE term=?", (term,), one=True)
    latest = list_plans(term=term, limit=1)
    return {
        "classes": int((cls or {}).get("n") or 0),
        "assignments": int((assigns or {}).get("n") or 0),
        "plans_this_term": int((plans or {}).get("n") or 0),
        "latest_plan": latest[0] if latest else None,
    }

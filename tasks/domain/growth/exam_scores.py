# -*- coding: utf-8 -*-
"""任课教师 · 成绩录入（平时考试 / 学情批次）。

口径：
- 成绩由各科任课教师上传，只允许上传「本人任教班级 + 科目」的成绩；
  任教绑定来源：教务处课表（本表 teaching_assignments）；
  开发与演示环境回落到 coedu_links 的演示绑定（PC010 待教务处补录）。
- 只存分数，不排名、不算班级均值、不做跨科合成总分。
- 幂等：同一批次 / 班级 / 学生 / 科目重复上传即覆盖，不产生重复行。
"""

import sqlite3
from datetime import date, datetime, timedelta, timezone

from tasks.shared import db


class ScoreError(Exception):
    """业务异常基类：status 供接口层映射 HTTP 状态码。"""

    status = 400


class InvalidInput(ScoreError):
    status = 400


class Forbidden(ScoreError):
    status = 403


class NotFound(ScoreError):
    status = 404


SCHEMA = """
-- 任教绑定：教师 → 班级 + 科目（正式来源为教务处课表）
CREATE TABLE IF NOT EXISTS teaching_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  class_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '教务处课表',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  UNIQUE(user_id, class_id, subject)
);
CREATE INDEX IF NOT EXISTS idx_teaching_user ON teaching_assignments(user_id, status);

-- 考试批次：一次考试（可含多科目）
CREATE TABLE IF NOT EXISTS exam_batches (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL,
  name TEXT NOT NULL,
  exam_date TEXT NOT NULL,
  term TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(class_id, name, exam_date)
);
CREATE INDEX IF NOT EXISTS idx_exam_batches_class ON exam_batches(class_id, exam_date);

-- 单科成绩：只存分数，不存排名
CREATE TABLE IF NOT EXISTS exam_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL,
  class_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  score REAL NOT NULL,
  full_score REAL NOT NULL DEFAULT 100,
  teacher_user_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(batch_id, class_id, student_id, subject)
);
CREATE INDEX IF NOT EXISTS idx_exam_scores_student
  ON exam_scores(class_id, student_id, subject);
CREATE INDEX IF NOT EXISTS idx_exam_scores_batch ON exam_scores(batch_id, class_id);
"""

# 演示任教绑定（与 coedu 演示样本一致，正式上线由教务处课表覆盖）
DEMO_ASSIGNMENTS = (
    ("teacher1", "2611", "语文"),
    ("teacher1", "2607", "语文"),
    ("Tiao", "2607", "数学"),
    ("coredump", "2611", "计算机基础"),
)


def ensure_schema():
    c = db.connect()
    try:
        c.executescript(SCHEMA)
        c.commit()
    finally:
        c.close()
    _seed_assignments()


def init():
    ensure_schema()


def _seed_assignments():
    """演示绑定：已有正式绑定（source 不含「演示」）时不覆盖；重复执行幂等。"""
    now = db.now()
    for user_id, class_id, subject in DEMO_ASSIGNMENTS:
        try:
            db.exec_(
                "INSERT OR IGNORE INTO teaching_assignments"
                "(user_id,class_id,subject,source,status,created_at) "
                "VALUES(?,?,?,?, 'active',?)",
                (user_id, class_id, subject, "演示样本内置（教务处课表待补录）", now))
        except sqlite3.Error:
            pass


def current_term(day=None):
    d = day or date.today()
    y, m = d.year, d.month
    if 2 <= m <= 8:
        return "%d-%d-2" % (y - 1, y)
    if m >= 9:
        return "%d-%d-1" % (y, y + 1)
    return "%d-%d-1" % (y - 1, y)


def _recent_terms(current, n=3):
    """从 YYYY-YYYY-N 推导最近 n 个学期（含当前）。"""
    parts = str(current or "").split("-")
    if len(parts) != 3:
        return [current] if current else []
    try:
        start, end, half = int(parts[0]), int(parts[1]), int(parts[2])
    except ValueError:
        return [current]
    terms = [current]
    s, e, h = start, end, half
    for _ in range(n - 1):
        if h == 1:
            s, e, h = s - 1, e - 1, 2
        else:
            s, e, h = s, e, 1
        terms.append("%d-%d-%d" % (s, e, h))
    return terms


def list_assignments(user_id):
    """聚合三源任教绑定，按 (class_id, subject) 去重后返回。

    数据源优先级（先查到的先占坑，后续同 key 不覆盖）：
      1. teaching_assignments（status=active）— 教务处显式登记的任教绑定
      2. timetable_slots（当前学期 + 最近 2 学期）— 排课中的任课教师
      3. class_course_configs — 班级课程基础配置中的教师绑定
    """
    user_id = str(user_id or "")
    if not user_id:
        return []
    bucket = {}  # (class_id, subject) -> dict

    # 源 1：teaching_assignments（显式登记）
    try:
        for r in db.q(
            "SELECT class_id, subject, source FROM teaching_assignments "
            "WHERE user_id=? AND status='active' ORDER BY class_id, subject",
            (user_id,)):
            bucket[(r["class_id"], r["subject"])] = {
                "class_id": r["class_id"], "subject": r["subject"],
                "source": r["source"] or "teaching_assignments"}
    except Exception:
        pass

    # 源 2：timetable_slots — 排课事实（最近 3 个学期内有排课即视为该班该科任教）
    try:
        terms = _recent_terms(current_term(), 3)
        if terms:
            sql = ("SELECT DISTINCT class_id, subject, term FROM timetable_slots "
                   "WHERE teacher_user_id=? AND subject<>'' AND term IN ({})".format(
                       ",".join(["?"] * len(terms))))
            args = [user_id] + terms
            for r in db.q(sql, tuple(args)):
                key = (r["class_id"], r["subject"])
                if key not in bucket:
                    bucket[key] = {
                        "class_id": r["class_id"], "subject": r["subject"],
                        "source": "教务处课程表(%s)" % r["term"]}
    except Exception:
        pass

    # 源 3：class_course_configs — 班级课程基础配置
    try:
        for r in db.q(
            "SELECT class_id, subject FROM class_course_configs "
            "WHERE teacher_user_id=? AND subject<>''",
            (user_id,)):
            key = (r["class_id"], r["subject"])
            if key not in bucket:
                bucket[key] = {
                    "class_id": r["class_id"], "subject": r["subject"],
                    "source": "教务处课程配置"}
    except Exception:
        pass

    return sorted(bucket.values(), key=lambda x: (x["class_id"], x["subject"]))


def can_teach(user_id, class_id, subject):
    """验证 (user_id, class_id, subject) 任教权限 — 三源 OR 判定。"""
    user_id = str(user_id or "")
    class_id = str(class_id or "")
    subject = str(subject or "")
    if not user_id or not class_id or not subject:
        return False

    # 源 1：teaching_assignments
    try:
        row = db.q(
            "SELECT 1 FROM teaching_assignments WHERE user_id=? AND class_id=? "
            "AND subject=? AND status='active'",
            (user_id, class_id, subject), one=True)
        if row:
            return True
    except Exception:
        pass

    # 源 2：timetable_slots — 本 class + subject 在最近 3 学期内有排课即视为有权限
    try:
        terms = _recent_terms(current_term(), 3)
        if terms:
            sql = ("SELECT 1 FROM timetable_slots "
                   "WHERE teacher_user_id=? AND class_id=? AND subject=? "
                   "AND term IN ({}) LIMIT 1".format(
                       ",".join(["?"] * len(terms))))
            args = [user_id, class_id, subject] + terms
            row = db.q(sql, tuple(args), one=True)
            if row:
                return True
    except Exception:
        pass

    # 源 3：class_course_configs
    try:
        row = db.q(
            "SELECT 1 FROM class_course_configs WHERE teacher_user_id=? "
            "AND class_id=? AND subject=?",
            (user_id, class_id, subject), one=True)
        if row:
            return True
    except Exception:
        pass

    return False


def class_students(class_id):
    rows = db.q("SELECT student_id, student_no, name FROM students WHERE class_id=? "
                "ORDER BY student_no, student_id", (str(class_id),))
    return [{"student_id": r["student_id"], "student_no": r["student_no"] or "",
             "name": r["name"] or ""} for r in rows]


def _clean_batch_name(name):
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


def get_or_create_batch(class_id, name, exam_date=None, created_by=""):
    name = _clean_batch_name(name)
    exam_date = _clean_date(exam_date)
    row = db.q("SELECT * FROM exam_batches WHERE class_id=? AND name=? AND exam_date=?",
               (str(class_id), name, exam_date), one=True)
    if row:
        return dict(row)
    batch_id = db.uid("eb_")
    db.exec_("INSERT INTO exam_batches(id,class_id,name,exam_date,term,created_by,created_at) "
             "VALUES(?,?,?,?,?,?,?)",
             (batch_id, str(class_id), name, exam_date, current_term(), str(created_by or ""),
              db.now()))
    return dict(db.q("SELECT * FROM exam_batches WHERE id=?", (batch_id,), one=True))


def list_batches(class_id, limit=50):
    rows = db.q("SELECT * FROM exam_batches WHERE class_id=? ORDER BY exam_date DESC, "
                "created_at DESC LIMIT ?", (str(class_id), int(limit)))
    return [{"id": r["id"], "name": r["name"], "exam_date": r["exam_date"],
             "term": r["term"]} for r in rows]


def save_scores(user_id, class_id, subject, batch_name, rows, exam_date=None):
    """批量保存成绩：rows=[{student_id, score, full_score}]，覆盖同批次同科目。"""
    class_id = str(class_id or "").strip()
    subject = str(subject or "").strip()
    if not class_id or not subject:
        raise InvalidInput("请选择任教班级与科目")
    if not can_teach(user_id, class_id, subject):
        raise Forbidden("只能录入本人任教班级与科目的成绩")
    if not isinstance(rows, list) or not rows:
        raise InvalidInput("请至少填写一条成绩")
    batch = get_or_create_batch(class_id, batch_name, exam_date, created_by=user_id)
    roster = {s["student_id"] for s in class_students(class_id)}
    clean = []
    now = db.now()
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
            full = round(float(raw.get("full_score") or 100), 1)
        except (TypeError, ValueError):
            raise InvalidInput("分数格式错误")
        if full <= 0 or score < 0 or score > full:
            raise InvalidInput("分数应在 0 到满分之间")
        clean.append((batch["id"], class_id, sid, subject, score, full, str(user_id), now, now))
    if not clean:
        raise InvalidInput("请至少填写一条成绩")
    db.exec_many([
        ("INSERT INTO exam_scores(batch_id,class_id,student_id,subject,score,full_score,"
         "teacher_user_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?) "
         "ON CONFLICT(batch_id,class_id,student_id,subject) DO UPDATE SET "
         "score=excluded.score, full_score=excluded.full_score, "
         "teacher_user_id=excluded.teacher_user_id, updated_at=excluded.updated_at",
         args) for args in clean
    ])
    return {"batch": batch, "saved": len(clean), "subject": subject}


def list_scores(class_id, batch_id=None, subject="", student_id=""):
    sql = ("SELECT s.*, b.name AS exam_name, b.exam_date FROM exam_scores s "
           "JOIN exam_batches b ON b.id=s.batch_id WHERE s.class_id=?")
    args = [str(class_id)]
    if batch_id:
        sql += " AND s.batch_id=?"
        args.append(str(batch_id))
    if subject:
        sql += " AND s.subject=?"
        args.append(str(subject))
    if student_id:
        sql += " AND s.student_id=?"
        args.append(str(student_id))
    sql += " ORDER BY b.exam_date DESC, s.subject, s.student_id"
    return [{"batch_id": r["batch_id"], "exam_name": r["exam_name"],
             "exam_date": r["exam_date"], "student_id": r["student_id"],
             "subject": r["subject"], "score": r["score"],
             "full_score": r["full_score"]} for r in db.q(sql, tuple(args))]


def student_scores(class_id, student_id, limit=100):
    """学生本人 / 已授权家长查看：按考试倒序，不排名、不合成总分。"""
    rows = db.q("SELECT s.*, b.name AS exam_name, b.exam_date FROM exam_scores s "
                "JOIN exam_batches b ON b.id=s.batch_id "
                "WHERE s.class_id=? AND s.student_id=? "
                "ORDER BY b.exam_date DESC, b.created_at DESC, s.subject LIMIT ?",
                (str(class_id), str(student_id), int(limit)))
    items = [{"exam": r["exam_name"], "date": r["exam_date"], "subject": r["subject"],
              "score": r["score"], "full_score": r["full_score"]} for r in rows]
    return items


def student_summary(class_id, student_id):
    """家长 / 学生成绩卡：最近一次考试的各科分数 + 更新时间；无数据返回空。"""
    rows = student_scores(class_id, student_id)
    if not rows:
        return {"available": False, "latest_exam": None, "latest_date": None, "items": []}
    latest_exam = rows[0]["exam"]
    latest_date = rows[0]["date"]
    latest = [r for r in rows if r["exam"] == latest_exam and r["date"] == latest_date]
    return {"available": True, "latest_exam": latest_exam, "latest_date": latest_date,
            "items": latest, "history": rows}

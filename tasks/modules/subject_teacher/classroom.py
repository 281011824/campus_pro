# -*- coding: utf-8 -*-
"""任课教师 · 课堂行为与作业上报。

口径：
- 只允许上报「本人任教班级 + 科目」的记录（任教绑定 teaching_assignments）；
- 课堂事件按条留痕，不覆盖；作业按「班级 + 学生 + 科目 + 日期」幂等覆盖；
- 只记事实（类型 + 可选备注），不作定性、不合成德育扣分；
- 班主任端只读汇总（本月课堂事件数、作业未交数、最近明细），不展示其他班。

表：
- classroom_events：课堂事件（迟到、睡觉、讲话、手机、注意力、未带作业等）；
- homework_records：作业完成状态（未交 / 迟交 / 已交 / 免交）。
"""

from calendar import monthrange
from datetime import date, datetime

from tasks.domain.growth import exam_scores
from tasks.shared import db


class ClassroomError(Exception):
    """业务异常：status 供接口层映射 HTTP 状态码。"""

    status = 400


class InvalidInput(ClassroomError):
    status = 400


class Forbidden(ClassroomError):
    status = 403


SCHEMA = """
CREATE TABLE IF NOT EXISTS classroom_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  class_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_date TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  teacher_user_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_classroom_events_class
  ON classroom_events(class_id, event_date);
CREATE INDEX IF NOT EXISTS idx_classroom_events_student
  ON classroom_events(class_id, student_id, event_date);

CREATE TABLE IF NOT EXISTS homework_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  class_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  homework_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'missing',
  note TEXT NOT NULL DEFAULT '',
  teacher_user_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(class_id, student_id, subject, homework_date)
);
CREATE INDEX IF NOT EXISTS idx_homework_records_class
  ON homework_records(class_id, homework_date);
CREATE INDEX IF NOT EXISTS idx_homework_records_student
  ON homework_records(class_id, student_id, homework_date);
"""

EVENT_TYPES = (
    # --- 课堂纪律 ---
    {"key": "late",      "label": "迟到 / 早退",    "category": "课堂纪律"},
    {"key": "phone",     "label": "使用手机",       "category": "课堂纪律"},
    {"key": "talk",      "label": "课堂讲话",       "category": "课堂纪律"},
    {"key": "whisper",   "label": "讲小话",         "category": "课堂纪律"},
    {"key": "fight",     "label": "打架",           "category": "课堂纪律"},
    {"key": "defiant",   "label": "顶撞老师",       "category": "课堂纪律"},
    {"key": "absent",    "label": "旷课",           "category": "课堂纪律"},
    # --- 学习态度 ---
    {"key": "sleep",     "label": "课堂睡觉",       "category": "学习态度"},
    {"key": "distracted","label": "注意力涣散",     "category": "学习态度"},
    {"key": "novel",     "label": "看小说",         "category": "学习态度"},
    # --- 作业完成 ---
    {"key": "no_book",   "label": "未带教材 / 作业","category": "作业完成"},
    # --- 其他 ---
    {"key": "other",     "label": "其他情况",       "category": "其他"},
)

HOMEWORK_STATUS = (
    {"key": "missing", "label": "未交"},
    {"key": "late", "label": "迟交"},
    {"key": "submitted", "label": "已交"},
    {"key": "exempt", "label": "免交"},
)

_EVENT_LABEL = {item["key"]: item["label"] for item in EVENT_TYPES}
_EVENT_CATEGORY = {item["key"]: item["category"] for item in EVENT_TYPES}
_HOMEWORK_LABEL = {item["key"]: item["label"] for item in HOMEWORK_STATUS}
HOMEWORK_STATUS_KEYS = tuple(item["key"] for item in HOMEWORK_STATUS)


def ensure_schema():
    c = db.connect()
    try:
        c.executescript(SCHEMA)
        c.commit()
    finally:
        c.close()


def init():
    ensure_schema()


# ---------------------------------------------------------------- 公共校验
def _clean_date(text, label="日期"):
    value = str(text or "").strip() or date.today().isoformat()
    try:
        datetime.strptime(value, "%Y-%m-%d")
    except ValueError:
        raise InvalidInput("%s格式应为 YYYY-MM-DD" % label)
    return value


def _clean_text(text, limit=200, label="备注"):
    value = str(text or "").strip()
    if len(value) > limit:
        raise InvalidInput("%s不能超过 %d 字" % (label, limit))
    return value


def _require_teach(user_id, class_id, subject):
    class_id = str(class_id or "").strip()
    subject = str(subject or "").strip()
    if not class_id or not subject:
        raise InvalidInput("请选择任教班级与科目")
    if not exam_scores.can_teach(user_id, class_id, subject):
        raise Forbidden("只能上报本人任教班级与科目的记录")
    return class_id, subject


def _require_student(class_id, student_id):
    sid = str(student_id or "").strip()
    if not sid:
        raise InvalidInput("请选择学生")
    row = db.q("SELECT 1 FROM students WHERE class_id=? AND student_id=?",
               (str(class_id), sid), one=True)
    if not row:
        raise InvalidInput("学生不在本班：%s" % sid)
    return sid


def _names(class_id):
    rows = db.q("SELECT student_id,COALESCE(student_no,'') AS student_no,"
                "COALESCE(name,'') AS name FROM students WHERE class_id=?",
                (str(class_id),))
    return {str(r["student_id"]): {"student_no": r["student_no"], "name": r["name"]}
            for r in rows}


# ---------------------------------------------------------------- 课堂事件
def add_event(user_id, class_id, subject, student_id, event_type, event_date=None, note=""):
    """上报一条课堂事件（逐条留痕，不合并）。"""
    class_id, subject = _require_teach(user_id, class_id, subject)
    key = str(event_type or "").strip()
    if key not in _EVENT_LABEL:
        raise InvalidInput("事件类型不合法")
    sid = _require_student(class_id, student_id)
    day = _clean_date(event_date, "发生日期")
    note = _clean_text(note, 200)
    now = db.now()
    row_id = db.exec_(
        "INSERT INTO classroom_events(ts,class_id,student_id,subject,event_type,"
        "event_date,note,teacher_user_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
        (now, class_id, sid, subject, key, day, note, str(user_id), now))
    return {"id": row_id, "class_id": class_id, "student_id": sid, "subject": subject,
            "event_type": key, "label": _EVENT_LABEL[key], "event_date": day,
            "note": note, "teacher_user_id": str(user_id)}


def _load_event_for_teacher(user_id, event_id):
    row = db.q("SELECT * FROM classroom_events WHERE id=?", (int(event_id),), one=True)
    if not row:
        raise InvalidInput("记录不存在")
    if str(row["teacher_user_id"] or "") != str(user_id or ""):
        raise Forbidden("只能操作本人上报的记录")
    return row


def update_event(user_id, event_id, event_type=None, event_date=None, note=None):
    """编辑一条已上报的课堂事件（限本人上报的记录）。"""
    row = _load_event_for_teacher(user_id, event_id)
    class_id = str(row["class_id"])
    subject = str(row["subject"])
    key = row["event_type"]
    day = row["event_date"]
    new_note = row["note"]
    if event_type is not None:
        key = str(event_type).strip()
        if key not in _EVENT_LABEL:
            raise InvalidInput("事件类型不合法")
    if event_date is not None:
        day = _clean_date(event_date, "发生日期")
    if note is not None:
        new_note = _clean_text(note, 200)
    db.exec_(
        "UPDATE classroom_events SET event_type=?, event_date=?, note=? WHERE id=?",
        (key, day, new_note, int(event_id)))
    return list_events(class_id, subject, limit=1000)  # 仍返回完整列表


def delete_event(user_id, event_id):
    """删除一条已上报的课堂事件（限本人上报的记录）。"""
    row = _load_event_for_teacher(user_id, event_id)
    db.exec_("DELETE FROM classroom_events WHERE id=?", (int(event_id),))
    return True


def get_event(user_id, event_id):
    """读取一条事件（含学生姓名/学号），供编辑表单预填。"""
    row = _load_event_for_teacher(user_id, event_id)
    info = _names(str(row["class_id"])).get(str(row["student_id"])) or {}
    return {
        "id": row["id"],
        "class_id": row["class_id"],
        "student_id": row["student_id"],
        "student_no": info.get("student_no") or "",
        "name": info.get("name") or "",
        "subject": row["subject"],
        "event_type": row["event_type"],
        "label": _EVENT_LABEL.get(row["event_type"], row["event_type"]),
        "event_date": row["event_date"],
        "note": row["note"] or "",
    }


def list_events(class_id, subject="", date_from="", date_to="", limit=50):
    sql = ("SELECT * FROM classroom_events WHERE class_id=?")
    args = [str(class_id)]
    if subject:
        sql += " AND subject=?"
        args.append(str(subject))
    if date_from:
        sql += " AND event_date>=?"
        args.append(_clean_date(date_from, "开始日期"))
    if date_to:
        sql += " AND event_date<=?"
        args.append(_clean_date(date_to, "结束日期"))
    sql += " ORDER BY event_date DESC, id DESC LIMIT ?"
    args.append(int(limit))
    names = _names(class_id)
    items = []
    for r in db.q(sql, tuple(args)):
        sid = str(r["student_id"])
        info = names.get(sid) or {}
        items.append({
            "kind": "classroom", "id": r["id"], "date": r["event_date"],
            "student_id": sid, "student_no": info.get("student_no") or "",
            "name": info.get("name") or "", "subject": r["subject"],
            "event_type": r["event_type"], "label": _EVENT_LABEL.get(r["event_type"], r["event_type"]),
            "category": _EVENT_CATEGORY.get(r["event_type"], "其他"),
            "note": r["note"] or "", "teacher_user_id": r["teacher_user_id"],
        })
    return items


# ---------------------------------------------------------------- 作业
def save_homework(user_id, class_id, subject, rows, homework_date=None):
    """批量登记作业状态：同班同科同日同学生重复提交即覆盖。"""
    class_id, subject = _require_teach(user_id, class_id, subject)
    day = _clean_date(homework_date, "作业日期")
    if not isinstance(rows, list) or not rows:
        raise InvalidInput("请至少登记一条作业记录")
    now = db.now()
    clean = []
    for raw in rows:
        if not isinstance(raw, dict):
            continue
        sid = _require_student(class_id, raw.get("student_id"))
        status = str(raw.get("status") or "").strip() or "missing"
        if status not in _HOMEWORK_LABEL:
            raise InvalidInput("作业状态不合法")
        note = _clean_text(raw.get("note"), 120)
        clean.append((now, class_id, sid, subject, day, status, note, str(user_id), now))
    if not clean:
        raise InvalidInput("请至少登记一条作业记录")
    db.exec_many([
        ("INSERT INTO homework_records(ts,class_id,student_id,subject,homework_date,"
         "status,note,teacher_user_id,created_at) VALUES(?,?,?,?,?,?,?,?,?) "
         "ON CONFLICT(class_id,student_id,subject,homework_date) DO UPDATE SET "
         "status=excluded.status, note=excluded.note, "
         "teacher_user_id=excluded.teacher_user_id, ts=excluded.ts",
         args) for args in clean
    ])
    counts = {}
    for args in clean:
        counts[args[5]] = counts.get(args[5], 0) + 1
    return {"class_id": class_id, "subject": subject, "homework_date": day,
            "saved": len(clean),
            "statuses": [{"key": k, "label": _HOMEWORK_LABEL[k], "count": v}
                         for k, v in counts.items()]}


def list_homework(class_id, subject="", date_from="", date_to="", limit=60):
    sql = ("SELECT * FROM homework_records WHERE class_id=?")
    args = [str(class_id)]
    if subject:
        sql += " AND subject=?"
        args.append(str(subject))
    if date_from:
        sql += " AND homework_date>=?"
        args.append(_clean_date(date_from, "开始日期"))
    if date_to:
        sql += " AND homework_date<=?"
        args.append(_clean_date(date_to, "结束日期"))
    sql += " ORDER BY homework_date DESC, id DESC LIMIT ?"
    args.append(int(limit))
    names = _names(class_id)
    items = []
    for r in db.q(sql, tuple(args)):
        sid = str(r["student_id"])
        info = names.get(sid) or {}
        items.append({
            "kind": "homework", "id": r["id"], "date": r["homework_date"],
            "student_id": sid, "student_no": info.get("student_no") or "",
            "name": info.get("name") or "", "subject": r["subject"],
            "status": r["status"], "label": _HOMEWORK_LABEL.get(r["status"], r["status"]),
            "note": r["note"] or "", "teacher_user_id": r["teacher_user_id"],
        })
    return items


# ---------------------------------------------------------------- 班主任汇总
def class_summary(class_id, month=""):
    """本班课堂事件与作业未交汇总（只读；供学情预警卡片使用）。"""
    class_id = str(class_id or "").strip()
    raw = str(month or "").strip()
    try:
        y, m = (int(x) for x in raw.split("-"))
        if not (1 <= m <= 12 and 2000 <= y <= 2100):
            raise ValueError
    except Exception:
        today = date.today()
        y, m = today.year, today.month
    start = "%04d-%02d-01" % (y, m)
    end = "%04d-%02d-%02d" % (y, m, monthrange(y, m)[1])

    empty = {
        "month": "%04d-%02d" % (y, m),
        "classroom": {"count": 0, "students": 0, "by_type": []},
        "homework": {"missing": 0, "late": 0, "dates": 0},
        "items": [],
    }
    try:
        by_type = db.q(
            "SELECT event_type,COUNT(*) AS n,COUNT(DISTINCT student_id) AS students "
            "FROM classroom_events WHERE class_id=? AND event_date BETWEEN ? AND ? "
            "GROUP BY event_type", (class_id, start, end))
    except Exception:
        return empty
    classroom_count = sum(int(r["n"] or 0) for r in by_type)
    classroom_students = 0
    if by_type:
        row = db.q("SELECT COUNT(DISTINCT student_id) AS n FROM classroom_events "
                   "WHERE class_id=? AND event_date BETWEEN ? AND ?",
                   (class_id, start, end), one=True)
        classroom_students = int(row["n"] or 0) if row else 0

    homework = {"missing": 0, "late": 0, "dates": 0}
    try:
        row = db.q(
            "SELECT SUM(CASE WHEN status='missing' THEN 1 ELSE 0 END) AS missing,"
            "SUM(CASE WHEN status='late' THEN 1 ELSE 0 END) AS late,"
            "COUNT(DISTINCT homework_date) AS dates FROM homework_records "
            "WHERE class_id=? AND homework_date BETWEEN ? AND ?",
            (class_id, start, end), one=True)
        if row:
            homework = {"missing": int(row["missing"] or 0),
                        "late": int(row["late"] or 0),
                        "dates": int(row["dates"] or 0)}
    except Exception:
        pass

    events = list_events(class_id, date_from=start, date_to=end, limit=10)
    homeworks = [x for x in list_homework(class_id, date_from=start, date_to=end, limit=40)
                 if x["status"] in ("missing", "late")][:10]
    items = events + homeworks
    items.sort(key=lambda x: (x["date"], x.get("id") or 0), reverse=True)

    return {
        "month": "%04d-%02d" % (y, m),
        "classroom": {
            "count": classroom_count,
            "students": classroom_students,
            "by_type": [{"key": r["event_type"],
                         "label": _EVENT_LABEL.get(r["event_type"], r["event_type"]),
                         "count": int(r["n"] or 0)} for r in
                        sorted(by_type, key=lambda x: -int(x["n"] or 0))],
        },
        "homework": homework,
        "items": items[:10],
        "options": {"events": list(EVENT_TYPES), "homework_status": list(HOMEWORK_STATUS)},
    }

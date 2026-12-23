# -*- coding: utf-8 -*-
"""教务处 · 班级课程表（班级 × 学期 × 星期 × 节次 的格位存储）。

口径：
- 一个格位（班级 + 学期 + 星期 + 节次）最多一个科目与一位任课教师；
- 科目留空即删除该格位，不做「软删除」历史留存；
- 上课时间表（节次配置）按学期独立配置：早自习 / 正课 / 午休 / 晚自习各有起止时间，
  只有 is_teaching=1 的节次才进入课程表网格；
- 学期沿用成长档案的算法：2-8 月为上一学年第二学期，9 月起为新学年第一学期；
- 只存排课事实，不做调课 / 审批流转。
"""

import sqlite3

from tasks.domain.growth.exam_scores import current_term
from tasks.shared import db


class TimetableError(Exception):
    """业务异常基类：status 供接口层映射 HTTP 状态码。"""

    status = 400


class InvalidInput(TimetableError):
    status = 400


SCHEMA = """
-- 课程表格位：按班级 + 学期铺满星期 × 节次
CREATE TABLE IF NOT EXISTS timetable_slots (
  class_id TEXT NOT NULL,
  term TEXT NOT NULL,
  weekday INTEGER NOT NULL,
  period INTEGER NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  teacher_user_id TEXT NOT NULL DEFAULT '',
  room TEXT NOT NULL DEFAULT '',
  updated_at TEXT,
  PRIMARY KEY (class_id, term, weekday, period)
);
CREATE INDEX IF NOT EXISTS idx_timetable_term ON timetable_slots(term, class_id);

-- 上课时间表（节次配置）：按学期维度可配置，只有 is_teaching=1 的节次进课程表网格
CREATE TABLE IF NOT EXISTS timetable_periods (
  term TEXT NOT NULL,
  period INTEGER NOT NULL,
  label TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'class',
  is_teaching INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (term, period)
);

-- 班级课程基础配置：科目 → 任课教师 → 授课教室（供排课时智能回填）
CREATE TABLE IF NOT EXISTS class_course_configs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  teacher_user_id TEXT NOT NULL DEFAULT '',
  room TEXT NOT NULL DEFAULT '',
  updated_at TEXT,
  UNIQUE(class_id, subject)
);
CREATE INDEX IF NOT EXISTS idx_ccc_class ON class_course_configs(class_id);

-- 专业分类：固定 5 类，内置
CREATE TABLE IF NOT EXISTS major_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);

-- 专业课程科目：每个分类下的可选科目
CREATE TABLE IF NOT EXISTS major_subjects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  UNIQUE(category_id, subject)
);
CREATE INDEX IF NOT EXISTS idx_major_cat ON major_subjects(category_id);
"""

WEEKDAYS = ("周一", "周二", "周三", "周四", "周五", "周六", "周日")

# 默认 8 节课：上午 1-4 节，下午 5-8 节（每节 45 分钟，课间 10 分钟）
PERIODS = (
    {"period": 1, "label": "第1节", "start": "08:00", "end": "08:45"},
    {"period": 2, "label": "第2节", "start": "08:55", "end": "09:40"},
    {"period": 3, "label": "第3节", "start": "10:00", "end": "10:45"},
    {"period": 4, "label": "第4节", "start": "10:55", "end": "11:40"},
    {"period": 5, "label": "第5节", "start": "14:00", "end": "14:45"},
    {"period": 6, "label": "第6节", "start": "14:55", "end": "15:40"},
    {"period": 7, "label": "第7节", "start": "16:00", "end": "16:45"},
    {"period": 8, "label": "第8节", "start": "16:55", "end": "17:40"},
)

# 节次类型：决定前端标签与是否排课（午休等非上课时段不排课）
KINDS = {
    "morning_study": "早自习",
    "class": "正课",
    "noon": "午休",
    "evening_study": "晚自习",
    "other": "其他",
}

# 中职校标准作息：早自习 → 4 节正课 → 午休 → 3 节正课 → 晚自习
DEFAULT_PERIODS = (
    {"period": 1, "label": "早自习", "start": "06:45", "end": "07:25",
     "kind": "morning_study", "is_teaching": 1},
    {"period": 2, "label": "第一节", "start": "08:05", "end": "08:50",
     "kind": "class", "is_teaching": 1},
    {"period": 3, "label": "第二节", "start": "09:00", "end": "09:45",
     "kind": "class", "is_teaching": 1},
    {"period": 4, "label": "第三节", "start": "10:05", "end": "10:50",
     "kind": "class", "is_teaching": 1},
    {"period": 5, "label": "第四节", "start": "11:00", "end": "11:45",
     "kind": "class", "is_teaching": 1},
    {"period": 6, "label": "午休", "start": "12:20", "end": "14:00",
     "kind": "noon", "is_teaching": 0},
    {"period": 7, "label": "第五节", "start": "14:30", "end": "15:15",
     "kind": "class", "is_teaching": 1},
    {"period": 8, "label": "第六节", "start": "15:25", "end": "16:10",
     "kind": "class", "is_teaching": 1},
    {"period": 9, "label": "第七节", "start": "16:20", "end": "17:05",
     "kind": "class", "is_teaching": 1},
    {"period": 10, "label": "晚自习", "start": "19:00", "end": "20:30",
     "kind": "evening_study", "is_teaching": 1},
)

# 上课时间表条数上限（含非上课时段）
MAX_PERIODS = 24


def ensure_schema():
    c = db.connect()
    try:
        c.executescript(SCHEMA)
        c.commit()
    finally:
        c.close()


def init():
    ensure_schema()
    _ensure_default_majors()


def _ensure_default_majors():
    """确保 5 个固定专业分类存在（幂等）。"""
    defaults = [
        ("gaozhong",     "普高",              10),
        ("newenergy",    "新能源汽车专业",     20),
        ("nursing",      "护理专业",          30),
        ("computer",     "计算机专业",        40),
        ("foundation",   "公共基础",          50),
    ]
    c = db.connect()
    try:
        for mid, name, sort in defaults:
            c.execute(
                "INSERT OR IGNORE INTO major_categories(id, name, sort) VALUES(?,?,?)",
                (mid, name, sort))
        c.commit()
    finally:
        c.close()


def _hhmm(value):
    """校验 HH:MM：合法返回规范化文本，非法返回空串。"""
    text = str(value or "").strip()
    if len(text) != 5 or text[2] != ":":
        return ""
    try:
        hour, minute = int(text[:2]), int(text[3:])
    except ValueError:
        return ""
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        return ""
    return "%02d:%02d" % (hour, minute)


def _flag(value):
    """is_teaching 归一：'0'/'false'/None 视为 0，其余真值视为 1。"""
    if isinstance(value, str):
        return 1 if value.strip().lower() in ("1", "true", "yes", "on", "y") else 0
    return 1 if value else 0


def _period_view(period, label, start, end, kind, is_teaching, sort):
    kind = kind if kind in KINDS else "class"
    return {"period": int(period), "label": str(label or ""),
            "start": str(start or ""), "end": str(end or ""),
            "kind": kind, "kind_label": KINDS[kind],
            "is_teaching": _flag(is_teaching), "sort": int(sort or 0)}


def periods(term=None):
    """上课时间表：term 为空时返回默认作息（不落库），传入学期则读该学期配置。

    表内无该学期记录时自动写入默认（ensure_periods），保证课程表网格总有节次可用。
    """
    term = str(term or "").strip()
    if not term:
        return [_period_view(p["period"], p["label"], p["start"], p["end"], p["kind"],
                             p["is_teaching"], p["period"])
                for p in DEFAULT_PERIODS]
    ensure_periods(term)
    rows = db.q("SELECT * FROM timetable_periods WHERE term=? ORDER BY sort, period",
                (term,))
    return [_period_view(r["period"], r["label"], r["start"], r["end"], r["kind"],
                         r["is_teaching"], r["sort"]) for r in rows]


def ensure_periods(term):
    """该学期无节次配置时写入默认作息，返回插入条数（已有配置返回 0）。"""
    term = str(term or "").strip()
    if not term:
        return 0
    row = db.q("SELECT COUNT(*) AS n FROM timetable_periods WHERE term=?", (term,), one=True)
    if row and int(row["n"] or 0) > 0:
        return 0
    stmts = [("INSERT OR IGNORE INTO timetable_periods"
              "(term,period,label,start,end,kind,is_teaching,sort) "
              "VALUES(?,?,?,?,?,?,?,?)",
              (term, p["period"], p["label"], p["start"], p["end"], p["kind"],
               int(p["is_teaching"]), p["period"]))
             for p in DEFAULT_PERIODS]
    db.exec_many(stmts)
    return len(stmts)


def list_periods(term):
    """该学期上课时间表（periods(term) 的语义化别名，供接口层调用）。"""
    return periods(term)


def teaching_periods(term=None):
    """仅排课节次（is_teaching=1），课程表网格按此铺列。"""
    return [p for p in periods(term) if p["is_teaching"]]


def save_periods(term, items):
    """保存某学期上课时间表：items 顺序即节次顺序，period 按 1..N 重排。"""
    term = str(term or "").strip()
    if not term:
        raise InvalidInput("请选择学期")
    if not isinstance(items, list) or not items:
        raise InvalidInput("请至少配置一个节次")
    if len(items) > MAX_PERIODS:
        raise InvalidInput("节次数量不能超过 %d 个" % MAX_PERIODS)
    cleaned = []
    for raw in items:
        if not isinstance(raw, dict):
            raise InvalidInput("节次格式不正确")
        label = str(raw.get("label") or "").strip()
        if not label:
            raise InvalidInput("节次名称不能为空")
        if len(label) > 12:
            raise InvalidInput("节次名称不能超过 12 字")
        start = _hhmm(raw.get("start"))
        end = _hhmm(raw.get("end"))
        if not start or not end:
            raise InvalidInput("起止时间格式应为 HH:MM")
        if end <= start:
            raise InvalidInput("结束时间应晚于开始时间")
        kind = str(raw.get("kind") or "").strip()
        if kind not in KINDS:
            kind = "class"
        cleaned.append((label, start, end, kind, _flag(raw.get("is_teaching", 1))))
    if not any(item[4] for item in cleaned):
        raise InvalidInput("至少保留一个排课节次")
    c = db.connect()
    try:
        c.execute("DELETE FROM timetable_periods WHERE term=?", (term,))
        for index, (label, start, end, kind, is_teaching) in enumerate(cleaned, 1):
            c.execute("INSERT INTO timetable_periods"
                      "(term,period,label,start,end,kind,is_teaching,sort) "
                      "VALUES(?,?,?,?,?,?,?,?)",
                      (term, index, label, start, end, kind, is_teaching, index))
        c.commit()
    finally:
        c.close()
    return {"saved": len(cleaned), "items": periods(term)}


def reset_periods(term):
    """恢复该学期默认作息（先清空再写入默认），返回重置后的时间表。"""
    term = str(term or "").strip()
    if not term:
        raise InvalidInput("请选择学期")
    db.exec_("DELETE FROM timetable_periods WHERE term=?", (term,))
    ensure_periods(term)
    return periods(term)


def teacher_name(user_id):
    """按 user_id 反查姓名：优先学校账号表，其次通讯录职务表。查不到时把 user_id
    原值当作手动录入的老师名返回（支持外聘/兼职等不在系统账号里的老师）。"""
    user_id = str(user_id or "").strip()
    if not user_id:
        return ""
    try:
        row = db.q("SELECT name FROM school_accounts WHERE userid=?",
                   (user_id,), one=True)
        if row and str(row.get("name") or "").strip():
            return str(row["name"]).strip()
    except sqlite3.Error:
        pass
    try:
        row = db.q("SELECT name FROM org_posts WHERE user_id=? LIMIT 1",
                   (user_id,), one=True)
        if row and str(row.get("name") or "").strip():
            return str(row["name"]).strip()
    except sqlite3.Error:
        pass
    # Fallback：手动录入的老师名 —— user_id 本身就是名字
    return user_id


def list_slots(class_id, term):
    """读取某班某学期的全部已排格位，按星期 / 节次排序。"""
    class_id = str(class_id or "").strip()
    term = str(term or "").strip()
    if not class_id or not term:
        return []
    rows = db.q("SELECT * FROM timetable_slots WHERE class_id=? AND term=? "
                "ORDER BY weekday, period", (class_id, term))
    names = {}
    items = []
    for r in rows:
        uid = str(r.get("teacher_user_id") or "")
        if uid and uid not in names:
            names[uid] = teacher_name(uid)
        items.append({
            "class_id": r["class_id"],
            "term": r["term"],
            "weekday": r["weekday"],
            "period": r["period"],
            "subject": r["subject"] or "",
            "teacher_user_id": uid,
            "teacher_name": names.get(uid, ""),
            "room": r["room"] or "",
        })
    return items


def save_slots(class_id, term, rows):
    """批量保存格位：科目留空即删除该格位；其余 upsert。返回 {saved, removed}。"""
    class_id = str(class_id or "").strip()
    term = str(term or "").strip()
    if not class_id or not term:
        raise InvalidInput("请选择班级与学期")
    if not isinstance(rows, list) or not rows:
        return {"saved": 0, "removed": 0}
    # 节次必须落在该学期上课时间表的排课节次内（午休等非排课节次不可排课）
    ensure_periods(term)
    allowed = {p["period"] for p in teaching_periods(term)}
    now = db.now()
    stmts = []
    saved = 0
    removed = 0
    for raw in rows:
        if not isinstance(raw, dict):
            continue
        try:
            weekday = int(raw.get("weekday"))
            period = int(raw.get("period"))
        except (TypeError, ValueError):
            raise InvalidInput("星期与节次必须是数字")
        if weekday < 1 or weekday > 7:
            raise InvalidInput("星期应在 1-7 之间")
        if period not in allowed:
            raise InvalidInput("节次不在上课时间表内")
        subject = str(raw.get("subject") or "").strip()
        if len(subject) > 20:
            raise InvalidInput("科目名称不能超过 20 字")
        if not subject:
            stmts.append((
                "DELETE FROM timetable_slots "
                "WHERE class_id=? AND term=? AND weekday=? AND period=?",
                (class_id, term, weekday, period)))
            removed += 1
            continue
        teacher = str(raw.get("teacher_user_id") or "").strip()
        if len(teacher) > 20:
            raise InvalidInput("教师名称不能超过 20 字")
        room = str(raw.get("room") or "").strip()
        stmts.append((
            "INSERT INTO timetable_slots(class_id,term,weekday,period,subject,"
            "teacher_user_id,room,updated_at) VALUES(?,?,?,?,?,?,?,?) "
            "ON CONFLICT(class_id,term,weekday,period) DO UPDATE SET "
            "subject=excluded.subject, teacher_user_id=excluded.teacher_user_id, "
            "room=excluded.room, updated_at=excluded.updated_at",
            (class_id, term, weekday, period, subject, teacher, room, now)))
        saved += 1
    if stmts:
        db.exec_many(stmts)
    return {"saved": saved, "removed": removed}


def clear_slots(class_id, term):
    """清空某班某学期全部格位，返回删除条数。"""
    class_id = str(class_id or "").strip()
    term = str(term or "").strip()
    if not class_id or not term:
        return 0
    c = db.connect()
    try:
        cur = c.execute("DELETE FROM timetable_slots WHERE class_id=? AND term=?",
                        (class_id, term))
        c.commit()
        return int(cur.rowcount or 0)
    finally:
        c.close()


# ---------------------------------------------------------------- 班级课程配置

def list_course_configs(class_id):
    """读取某班全部科目配置（科目 / 任课教师 / 教室）。"""
    class_id = str(class_id or "").strip()
    if not class_id:
        return []
    rows = db.q("SELECT * FROM class_course_configs WHERE class_id=? ORDER BY subject",
                (class_id,))
    names = {}
    items = []
    for r in rows:
        uid = str(r.get("teacher_user_id") or "")
        if uid and uid not in names:
            names[uid] = teacher_name(uid)
        items.append({
            "id": r["id"],
            "class_id": r["class_id"],
            "subject": r["subject"],
            "teacher_user_id": uid,
            "teacher_name": names.get(uid, ""),
            "room": r["room"] or "",
            "updated_at": r.get("updated_at") or "",
        })
    return items


def save_course_configs(class_id, rows):
    """批量保存班级科目配置：{class_id, subject, teacher_user_id, room}。

    同一班级同一科目 upsert；空 subject 跳过。返回 {saved, removed}。
    """
    class_id = str(class_id or "").strip()
    if not class_id:
        raise InvalidInput("请选择班级")
    if not isinstance(rows, list):
        return {"saved": 0, "removed": 0}
    stmts = []
    saved = 0
    for raw in rows:
        if not isinstance(raw, dict):
            continue
        subject = str(raw.get("subject") or "").strip()
        if not subject:
            continue
        if len(subject) > 20:
            raise InvalidInput("科目名称不能超过 20 字")
        teacher = str(raw.get("teacher_user_id") or "").strip()
        if len(teacher) > 20:
            raise InvalidInput("教师名称不能超过 20 字")
        room = str(raw.get("room") or "").strip()
        if len(room) > 20:
            raise InvalidInput("教室名称不能超过 20 字")
        stmts.append((
            "INSERT INTO class_course_configs(class_id,subject,teacher_user_id,room,updated_at) "
            "VALUES(?,?,?,?,?) "
            "ON CONFLICT(class_id,subject) DO UPDATE SET "
            "teacher_user_id=excluded.teacher_user_id, room=excluded.room, "
            "updated_at=excluded.updated_at",
            (class_id, subject, teacher, room, db.now())))
        saved += 1
    if stmts:
        db.exec_many(stmts)
    return {"saved": saved}


def remove_course_config(class_id, subject):
    """删除某班某科目配置，返回是否删除。"""
    class_id = str(class_id or "").strip()
    subject = str(subject or "").strip()
    if not class_id or not subject:
        return False
    c = db.connect()
    try:
        cur = c.execute("DELETE FROM class_course_configs WHERE class_id=? AND subject=?",
                        (class_id, subject))
        c.commit()
        return int(cur.rowcount or 0) > 0
    finally:
        c.close()


def find_course_config(class_id, subject):
    """查询某班某科目配置（供排课界面智能回填）。"""
    class_id = str(class_id or "").strip()
    subject = str(subject or "").strip()
    if not class_id or not subject:
        return None
    row = db.q("SELECT * FROM class_course_configs WHERE class_id=? AND subject=?",
               (class_id, subject), one=True)
    if not row:
        return None
    uid = str(row.get("teacher_user_id") or "")
    return {
        "subject": row["subject"],
        "teacher_user_id": uid,
        "teacher_name": teacher_name(uid) if uid else "",
        "room": row.get("room") or "",
    }


# ================================================================ 专业课程配置

def list_major_categories():
    """列出全部专业分类（固定 5 类）。"""
    return db.q("SELECT id, name, sort FROM major_categories ORDER BY sort")


def list_major_subjects(category_id=None):
    """列出专业科目（可按分类筛选）。"""
    if category_id:
        rows = db.q(
            "SELECT * FROM major_subjects WHERE category_id=? ORDER BY sort, id",
            (category_id,))
    else:
        rows = db.q(
            "SELECT * FROM major_subjects ORDER BY category_id, sort, id")
    return [dict(r) for r in rows]


def get_major_profile():
    """完整专业配置视图：分类 + 每类科目。供前端弹窗一次拉全。"""
    cats = list_major_categories()
    subs = list_major_subjects()
    by_cat = {}
    for s in subs:
        cid = s["category_id"]
        by_cat.setdefault(cid, []).append({
            "id": s["id"],
            "subject": s["subject"],
            "sort": s["sort"],
        })
    result = []
    for c in cats:
        items = by_cat.get(c["id"], [])
        items.sort(key=lambda x: (x["sort"], x["id"]))
        result.append({
            "id": c["id"],
            "name": c["name"],
            "sort": c["sort"],
            "subjects": items,
        })
    return result


def add_major_subject(category_id, subject):
    """在某分类下新增科目（已存在则静默忽略）。返回是否真的新增。"""
    cid = str(category_id or "").strip()
    sub = str(subject or "").strip()
    if not cid or not sub:
        raise InvalidInput("分类与科目都不能为空")
    if len(sub) > 30:
        raise InvalidInput("科目名称不能超过 30 字")
    row = db.q("SELECT id FROM major_subjects WHERE category_id=? AND subject=?",
               (cid, sub), one=True)
    if row:
        return False
    c = db.connect()
    try:
        c.execute(
            "INSERT INTO major_subjects(category_id, subject, sort) "
            "VALUES(?,?, COALESCE((SELECT MAX(sort)+1 FROM major_subjects WHERE category_id=?), 1))",
            (cid, sub, cid))
        c.commit()
        return True
    finally:
        c.close()


def remove_major_subject(subject_id):
    """删除一个专业科目。"""
    sid = int(subject_id or 0)
    if sid <= 0:
        return False
    c = db.connect()
    try:
        cur = c.execute("DELETE FROM major_subjects WHERE id=?", (sid,))
        c.commit()
        return int(cur.rowcount or 0) > 0
    finally:
        c.close()


def list_all_major_subjects():
    """返回所有专业下的去重科目名列表（供 datalist 用）。"""
    rows = db.q("SELECT DISTINCT subject FROM major_subjects ORDER BY subject")
    return [r["subject"] for r in rows]


def add_major_category(name, category_id=None):
    """新增专业分类。id 可自定义；不指定则由后端自动生成（英文短名）。"""
    name = str(name or "").strip()
    if not name:
        raise InvalidInput("专业名称不能为空")
    if len(name) > 30:
        raise InvalidInput("专业名称不能超过 30 字")
    if not category_id:
        # 自动生成：取拼音首字母 + 随机后缀（足够安全）
        import hashlib
        digest = hashlib.md5(name.encode("utf-8")).hexdigest()[:8]
        category_id = "c_" + digest
    cid = str(category_id).strip()
    row = db.q("SELECT id FROM major_categories WHERE id=?", (cid,), one=True)
    if row:
        raise InvalidInput("该专业 ID 已存在")
    row2 = db.q("SELECT id FROM major_categories WHERE name=?", (name,), one=True)
    if row2:
        raise InvalidInput("该专业名称已存在")
    c = db.connect()
    try:
        # sort 自动取最大值 +1
        c.execute(
            "INSERT INTO major_categories(id, name, sort) VALUES(?,?, "
            "COALESCE((SELECT MAX(sort)+1 FROM major_categories), 1))",
            (cid, name))
        c.commit()
        return {"id": cid, "name": name}
    finally:
        c.close()


def remove_major_category(category_id):
    """删除专业分类 —— 级联删除该分类下所有科目。返回删除的分类名。"""
    cid = str(category_id or "").strip()
    if not cid:
        return None
    cat = db.q("SELECT * FROM major_categories WHERE id=?", (cid,), one=True)
    if not cat:
        return None
    c = db.connect()
    try:
        # 先删科目（级联），再删分类
        c.execute("DELETE FROM major_subjects WHERE category_id=?", (cid,))
        c.execute("DELETE FROM major_categories WHERE id=?", (cid,))
        c.commit()
        return {"id": cat["id"], "name": cat["name"]}
    finally:
        c.close()

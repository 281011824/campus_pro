# -*- coding: utf-8 -*-
"""家长请假申请与班主任审批。

口径：
- 家长只能为已绑定（6 位码或长期绑定）的孩子提交申请，班级 / 学生取自会话，不接受前端指定；
- 同一学生同一时段（状态为待审批 / 已通过）不可重复提交；单次最多 30 天；
- 审批只由本班班主任执行（接口层班级校验），审批留痕：审批人、时间、意见；
- 学生本人可查看结果，班主任端只读本班申请；
- 与电子请假单（dom_leave）分表存放，不互相覆盖，汇总时按学生与时段去重。
"""

from datetime import date, datetime, timedelta

from tasks.shared import db


class LeaveError(Exception):
    """业务异常：status 供接口层映射 HTTP 状态码。"""

    status = 400


class InvalidInput(LeaveError):
    status = 400


class NotFound(LeaveError):
    status = 404


SCHEMA = """
CREATE TABLE IF NOT EXISTS leave_requests (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  class_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  student_name TEXT NOT NULL DEFAULT '',
  parent_binding_id TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '家长申请',
  leave_type TEXT NOT NULL DEFAULT '事假',
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  decided_by TEXT,
  decided_at TEXT,
  decision_note TEXT NOT NULL DEFAULT '',
  student_read INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_leave_requests_class
  ON leave_requests(class_id, status, date_from);
CREATE INDEX IF NOT EXISTS idx_leave_requests_student
  ON leave_requests(class_id, student_id, date_from);
"""

LEAVE_TYPES = ("事假", "病假", "其他")

STATUS_LABEL = {
    "pending": "待审批",
    "approved": "已通过",
    "rejected": "未通过",
}

MAX_DAYS = 30


def ensure_schema():
    c = db.connect()
    try:
        c.executescript(SCHEMA)
        c.commit()
    finally:
        c.close()


def init():
    ensure_schema()


# ---------------------------------------------------------------- 校验
def _clean_date(text, label):
    value = str(text or "").strip()
    try:
        datetime.strptime(value, "%Y-%m-%d")
    except ValueError:
        raise InvalidInput("%s格式应为 YYYY-MM-DD" % label)
    return value


def _clean_type(value):
    text = str(value or "").strip() or "事假"
    if text not in LEAVE_TYPES:
        raise InvalidInput("请假类型只能为事假 / 病假 / 其他")
    return text


def _clean_reason(value):
    text = str(value or "").strip()
    if not text:
        raise InvalidInput("请填写请假事由")
    if len(text) > 200:
        raise InvalidInput("请假事由不能超过 200 字")
    return text


def _student_name(class_id, student_id):
    row = db.q("SELECT name FROM students WHERE class_id=? AND student_id=?",
               (str(class_id), str(student_id)), one=True)
    return (row["name"] if row else "") or ""


# ---------------------------------------------------------------- 读写
def _item(row):
    if not row:
        return None
    days = 1
    try:
        days = (date.fromisoformat(row["date_to"]) - date.fromisoformat(row["date_from"])).days + 1
    except Exception:
        pass
    return {
        "id": row["id"], "ts": row["ts"], "class_id": row["class_id"],
        "student_id": row["student_id"], "student_name": row["student_name"],
        "source": row["source"], "leave_type": row["leave_type"],
        "date_from": row["date_from"], "date_to": row["date_to"], "days": days,
        "reason": row["reason"], "status": row["status"],
        "status_label": STATUS_LABEL.get(row["status"], row["status"]),
        "decided_by": row["decided_by"] or "", "decided_at": row["decided_at"] or "",
        "decision_note": row["decision_note"] or "",
        "student_read": int(row["student_read"] or 0),
    }


def get(request_id):
    row = db.q("SELECT * FROM leave_requests WHERE id=?", (str(request_id),), one=True)
    return _item(row)


def submit(class_id, student_id, leave_type, date_from, date_to, reason,
           parent_binding_id="", source="家长申请"):
    """家长提交请假申请；返回申请详情。"""
    class_id = str(class_id or "").strip()
    student_id = str(student_id or "").strip()
    if not class_id or not student_id:
        raise InvalidInput("缺少学生信息，请重新登录家长端")
    name = _student_name(class_id, student_id)
    if not name:
        raise InvalidInput("学生不在本班，无法提交请假")
    kind = _clean_type(leave_type)
    start = _clean_date(date_from, "开始日期")
    end = _clean_date(date_to, "结束日期")
    if start > end:
        raise InvalidInput("开始日期不能晚于结束日期")
    span = (date.fromisoformat(end) - date.fromisoformat(start)).days + 1
    if span > MAX_DAYS:
        raise InvalidInput("单次请假不能超过 %d 天" % MAX_DAYS)
    text = _clean_reason(reason)

    conflict = db.q(
        "SELECT id FROM leave_requests WHERE class_id=? AND student_id=? "
        "AND status IN ('pending','approved') AND NOT (date_to < ? OR date_from > ?) "
        "LIMIT 1", (class_id, student_id, start, end), one=True)
    if conflict:
        raise InvalidInput("该时段已有请假申请，请勿重复提交")

    request_id = db.uid("lv_")
    now = db.now()
    db.exec_(
        "INSERT INTO leave_requests(id,ts,class_id,student_id,student_name,"
        "parent_binding_id,source,leave_type,date_from,date_to,reason,status,"
        "decision_note,student_read) VALUES(?,?,?,?,?,?,?,?,?,?,?, 'pending','',0)",
        (request_id, now, class_id, student_id, name, str(parent_binding_id or ""),
         str(source or "家长申请"), kind, start, end, text))
    return get(request_id)


def decide(request_id, user_id, approve, note=""):
    """班主任审批：只处理待审批申请；重复处理拒绝。"""
    row = db.q("SELECT * FROM leave_requests WHERE id=?", (str(request_id),), one=True)
    if not row:
        raise NotFound("请假申请不存在")
    if row["status"] != "pending":
        raise InvalidInput("该申请已处理，不能重复审批")
    text = str(note or "").strip()
    if len(text) > 200:
        raise InvalidInput("审批意见不能超过 200 字")
    status = "approved" if approve else "rejected"
    db.exec_(
        "UPDATE leave_requests SET status=?,decided_by=?,decided_at=?,decision_note=?,"
        "student_read=0 WHERE id=?",
        (status, str(user_id), db.now(), text, str(request_id)))
    item = get(request_id)
    try:
        from tasks.domain.collaboration import notifications
        notifications.notify_leave_decision(item)
    except Exception:
        pass
    return item


def list_for_class(class_id, status="", limit=100):
    sql = "SELECT * FROM leave_requests WHERE class_id=?"
    args = [str(class_id)]
    if status:
        sql += " AND status=?"
        args.append(str(status))
    sql += " ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, date_from DESC, ts DESC LIMIT ?"
    args.append(int(limit))
    return [_item(r) for r in db.q(sql, tuple(args))]


def pending_count(class_id):
    row = db.q("SELECT COUNT(*) AS n FROM leave_requests WHERE class_id=? AND status='pending'",
               (str(class_id),), one=True)
    return int(row["n"] or 0) if row else 0


def list_for_student(class_id, student_id, limit=30, mark_read=True):
    rows = db.q(
        "SELECT * FROM leave_requests WHERE class_id=? AND student_id=? "
        "ORDER BY date_from DESC, ts DESC LIMIT ?",
        (str(class_id), str(student_id), int(limit)))
    items = [_item(r) for r in rows]
    if mark_read and any(not x["student_read"] for x in items):
        db.exec_("UPDATE leave_requests SET student_read=1 "
                 "WHERE class_id=? AND student_id=? AND student_read=0",
                 (str(class_id), str(student_id)))
        for item in items:
            item["student_read"] = 1
    return items


def counts(class_id):
    """本班请假概览：待审批 / 已通过 / 未通过。"""
    result = {key: 0 for key in STATUS_LABEL}
    for r in db.q("SELECT status,COUNT(*) AS n FROM leave_requests WHERE class_id=? "
                  "GROUP BY status", (str(class_id),)):
        if r["status"] in result:
            result[r["status"]] = int(r["n"] or 0)
    return result


def today_bounds():
    """便于前端默认日期：今天与明天。"""
    today = date.today()
    return {"today": today.isoformat(), "tomorrow": (today + timedelta(days=1)).isoformat()}

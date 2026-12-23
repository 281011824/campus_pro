# -*- coding: utf-8 -*-
"""统一通知中心（领域层）。

口径：
- 通知是**只读消息流**：发布后接收方只能标记已读，不能修改 / 删除；
- 收件人用「角色键」寻址，与登录态解耦：
    student:<student_id>  学生本人
    parent:<student_id>   该学生的家长（码登录 / 长期绑定均可，按学生聚合）
    user:<userid>         教师 / 校领导 / 管理员（cookie 中的账号）
- 群发在发布时展开为多行（fan-out），每行独立已读状态，查询简单；
- 不做推送 / 附件 / 导出；越权读取一律由 API 层 403。
"""

import time

from tasks.shared import db

# 通知类别（前端可用 category 配色 / 图标）
CATEGORIES = ("leave", "score", "portrait", "classroom", "system", "announcement")

SCHEMA = """
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  ts INTEGER NOT NULL,
  recipient_key TEXT NOT NULL,
  recipient_role TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'system',
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  is_read INTEGER NOT NULL DEFAULT 0,
  read_at INTEGER,
  source TEXT NOT NULL DEFAULT 'system',
  ref_type TEXT,
  ref_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_recipient_read_ts
  ON notifications(recipient_key, is_read, ts DESC);
CREATE INDEX IF NOT EXISTS idx_notif_recipient_ts
  ON notifications(recipient_key, ts DESC);
"""


def ensure_schema():
    c = db.connect()
    try:
        c.executescript(SCHEMA)
        c.commit()
    finally:
        c.close()


def init():
    ensure_schema()


# ---------------------------------------------------------------- 收件人键
def student_key(student_id) -> str:
    return "student:%s" % str(student_id)


def parent_key(student_id) -> str:
    return "parent:%s" % str(student_id)


def user_key(userid) -> str:
    return "user:%s" % str(userid)


# ---------------------------------------------------------------- 发布
def _now_ms() -> int:
    return int(time.time() * 1000)


def publish(recipient_key, recipient_role, category, title, content="",
            link="", source="system", ref_type=None, ref_id=None) -> str:
    """发布单条通知；返回通知 id。失败抛异常（由调用方决定是否吞掉）。"""
    recipient_key = str(recipient_key or "").strip()
    recipient_role = str(recipient_role or "").strip()
    if not recipient_key or not recipient_role:
        raise ValueError("收件人键与角色必填")
    category = str(category or "system").strip() or "system"
    nid = db.uid("nf_")
    db.exec_(
        "INSERT INTO notifications(id,ts,recipient_key,recipient_role,category,title,"
        "content,link,is_read,source,ref_type,ref_id,created_at) "
        "VALUES(?,?,?,?,?,?,?,?,0,?,?,?,?)",
        (nid, _now_ms(), recipient_key, recipient_role, category,
         str(title or "")[:120], str(content or "")[:1000], str(link or "")[:300],
         str(source or "system"),
         str(ref_type) if ref_type else None,
         str(ref_id) if ref_id else None,
         db.now()))
    return nid


def publish_many(items) -> int:
    """批量发布；items 为 dict 列表，字段同 publish。返回成功条数。"""
    stmts = []
    for it in items:
        rk = str(it.get("recipient_key") or "").strip()
        rr = str(it.get("recipient_role") or "").strip()
        if not rk or not rr:
            continue
        stmts.append((
            "INSERT INTO notifications(id,ts,recipient_key,recipient_role,category,title,"
            "content,link,is_read,source,ref_type,ref_id,created_at) "
            "VALUES(?,?,?,?,?,?,?,?,0,?,?,?,?)",
            (db.uid("nf_"), _now_ms(), rk, rr,
             str(it.get("category") or "system"),
             str(it.get("title") or "")[:120], str(it.get("content") or "")[:1000],
             str(it.get("link") or "")[:300], str(it.get("source") or "system"),
             str(it.get("ref_type")) if it.get("ref_type") else None,
             str(it.get("ref_id")) if it.get("ref_id") else None,
             db.now()),
        ))
    if stmts:
        db.exec_many(stmts)
    return len(stmts)


def _row(r):
    return {
        "id": r["id"],
        "ts": r["ts"],
        "recipient_role": r["recipient_role"],
        "category": r["category"],
        "title": r["title"],
        "content": r["content"],
        "link": r["link"],
        "is_read": bool(int(r["is_read"] or 0)),
        "read_at": r["read_at"],
        "source": r["source"],
        "ref_type": r["ref_type"],
        "ref_id": r["ref_id"],
        "created_at": r["created_at"],
    }


def list_for(recipient_key, limit=50, unread_only=False):
    recipient_key = str(recipient_key or "")
    if not recipient_key:
        return []
    sql = "SELECT * FROM notifications WHERE recipient_key=?"
    args = [recipient_key]
    if unread_only:
        sql += " AND is_read=0"
    sql += " ORDER BY ts DESC, id DESC LIMIT ?"
    args.append(max(1, min(200, int(limit or 50))))
    return [_row(r) for r in db.q(sql, tuple(args))]


def unread_count(recipient_key) -> int:
    recipient_key = str(recipient_key or "")
    if not recipient_key:
        return 0
    row = db.q("SELECT COUNT(*) AS n FROM notifications WHERE recipient_key=? AND is_read=0",
               (recipient_key,), one=True)
    return int(row["n"] or 0) if row else 0


def counts(recipient_key) -> dict:
    recipient_key = str(recipient_key or "")
    if not recipient_key:
        return {"total": 0, "unread": 0}
    row = db.q(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN is_read=0 THEN 1 ELSE 0 END) AS unread "
        "FROM notifications WHERE recipient_key=?",
        (recipient_key,), one=True)
    if not row:
        return {"total": 0, "unread": 0}
    return {"total": int(row["total"] or 0), "unread": int(row["unread"] or 0)}


def mark_read(recipient_key, nid) -> bool:
    """标记已读；仅当该通知属于 recipient_key 时生效（所有权校验）。"""
    recipient_key = str(recipient_key or "")
    nid = str(nid or "")
    if not recipient_key or not nid:
        return False
    c = db.connect()
    try:
        cur = c.execute(
            "UPDATE notifications SET is_read=1, read_at=? "
            "WHERE id=? AND recipient_key=? AND is_read=0",
            (_now_ms(), nid, recipient_key))
        c.commit()
        return (cur.rowcount or 0) > 0
    finally:
        c.close()


def mark_all_read(recipient_key) -> int:
    recipient_key = str(recipient_key or "")
    if not recipient_key:
        return 0
    c = db.connect()
    try:
        cur = c.execute(
            "UPDATE notifications SET is_read=1, read_at=? "
            "WHERE recipient_key=? AND is_read=0",
            (_now_ms(), recipient_key))
        c.commit()
        return int(cur.rowcount or 0)
    finally:
        c.close()


def prune(days: int = 180) -> int:
    """清理 N 天前的旧通知（运维调用），返回删除条数。"""
    cutoff = _now_ms() - max(1, int(days)) * 86400 * 1000
    c = db.connect()
    try:
        cur = c.execute("DELETE FROM notifications WHERE ts < ?", (cutoff,))
        c.commit()
        return int(cur.rowcount or 0)
    finally:
        c.close()


# ---------------------------------------------------------------- 群发辅助
def students_in_class(class_id):
    """班级 → 学生 id 列表（用于按班群发）。"""
    rows = db.q("SELECT student_id FROM students WHERE class_id=?", (str(class_id),))
    return [str(r["student_id"]) for r in rows]


def publish_to_class(class_id, category, title, content="", link="",
                     to_students=True, to_parents=True, source="system",
                     ref_type=None, ref_id=None) -> int:
    """向一个班的学生 / 家长群发（fan-out）。返回发布条数。"""
    items = []
    for sid in students_in_class(class_id):
        if to_students:
            items.append({"recipient_key": student_key(sid), "recipient_role": "student",
                          "category": category, "title": title, "content": content,
                          "link": link, "source": source, "ref_type": ref_type,
                          "ref_id": ref_id})
        if to_parents:
            items.append({"recipient_key": parent_key(sid), "recipient_role": "parent",
                          "category": category, "title": title, "content": content,
                          "link": link, "source": source, "ref_type": ref_type,
                          "ref_id": ref_id})
    return publish_many(items)


# ---------------------------------------------------------------- 业务事件封装
def notify_leave_decision(leave_row) -> None:
    """请假审批结果 → 通知家长与学生。任何异常不影响主流程。"""
    try:
        if not leave_row:
            return
        sid = str(leave_row.get("student_id") or "")
        name = str(leave_row.get("student_name") or sid)
        status = str(leave_row.get("status") or "")
        status_label = {"approved": "已通过", "rejected": "未通过"}.get(status, status)
        df = str(leave_row.get("date_from") or "")
        dt = str(leave_row.get("date_to") or "")
        span = df if df == dt else f"{df} ~ {dt}"
        note = str(leave_row.get("decision_note") or "")
        title = f"请假申请{status_label}：{name}"
        content = f"时段：{span}。" + (f"审批意见：{note}" if note else "")
        link = f"/api/student?tab=leave" if sid else ""
        for key, role in ((parent_key(sid), "parent"), (student_key(sid), "student")):
            if not sid:
                continue
            publish(key, role, "leave", title, content, link=link,
                    source="leave.decide", ref_type="leave_request",
                    ref_id=str(leave_row.get("id") or ""))
    except Exception:
        pass


def notify_portrait_grant(student_id, class_id, granted) -> None:
    """学生切换画像授权 → 通知学生本人。任何异常不影响主流程。"""
    try:
        sid = str(student_id or "")
        if not sid:
            return
        action = "已开启" if granted else "已关闭"
        title = "测评画像授权%s" % action
        content = "你%s了班主任查看你的测评画像（五维分值与标签）。" % action
        link = "/api/student?tab=privacy"
        publish(student_key(sid), "student", "portrait", title, content, link=link,
                source="portrait.grant", ref_type="portrait_grant", ref_id=sid)
    except Exception:
        pass

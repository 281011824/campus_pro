# -*- coding: utf-8 -*-
"""测评画像回流成长档案（学生授权后可看）。

口径：
- 画像属学生个人数据，默认「未授权」，需学生本人在学生端开启；
- 班主任仅可查看本班已授权学生的五维分值与标签，不含总分、排名与原始作答；
- 未授权 / 无画像统一返回空态，不提示是否存在；
- 授权留痕：授权状态与更新时间（表 portrait_grants）。
"""

from tasks.modules.student import student_portal as portal
from tasks.shared import db


class PortraitError(Exception):
    status = 400


class InvalidInput(PortraitError):
    status = 400


SCHEMA = """
CREATE TABLE IF NOT EXISTS portrait_grants (
  student_id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL,
  granted INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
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


def set_grant(class_id, student_id, granted):
    """学生开启 / 关闭班主任查看测评画像。"""
    class_id = str(class_id or "").strip()
    student_id = str(student_id or "").strip()
    row = db.q("SELECT 1 FROM students WHERE class_id=? AND student_id=?",
               (class_id, student_id), one=True)
    if not row:
        raise InvalidInput("学生不在本班，无法设置授权")
    now = db.now()
    db.exec_(
        "INSERT INTO portrait_grants(student_id,class_id,granted,updated_at) "
        "VALUES(?,?,?,?) ON CONFLICT(student_id) DO UPDATE SET "
        "class_id=excluded.class_id, granted=excluded.granted, updated_at=excluded.updated_at",
        (student_id, class_id, 1 if granted else 0, now))
    try:
        from tasks.domain.collaboration import notifications
        notifications.notify_portrait_grant(student_id, class_id, bool(granted))
    except Exception:
        pass
    return {"student_id": student_id, "class_id": class_id,
            "granted": bool(granted), "updated_at": now}


def is_granted(student_id):
    row = db.q("SELECT granted FROM portrait_grants WHERE student_id=?",
               (str(student_id),), one=True)
    return bool(row and int(row["granted"] or 0))


def _dims(radar):
    """radar 形如 {"{scale}:{维度}": 0-100}；只给维度名与分值。"""
    items = []
    if not isinstance(radar, dict):
        return items
    for key, value in radar.items():
        text = str(key)
        name = text.split(":")[-1] if ":" in text else text
        try:
            score = int(round(float(value)))
        except (TypeError, ValueError):
            continue
        items.append({"key": text, "name": name,
                      "value": max(0, min(100, score))})
    return items


def _tags(tags):
    items = []
    if not isinstance(tags, list):
        return items
    for tag in tags[:8]:
        if not isinstance(tag, dict):
            continue
        dim = str(tag.get("dim") or "")
        items.append({
            "type": tag.get("type") or "",
            "label": "待发展" if tag.get("type") in ("develop", "weak") else "优势",
            "name": dim.split(":")[-1] if ":" in dim else dim,
            "score": tag.get("score"),
        })
    return items


def view(class_id, student_id):
    """班主任视角：仅返回已授权学生的画像摘要（五维 + 标签）。"""
    class_id = str(class_id or "").strip()
    student_id = str(student_id or "").strip()
    granted = is_granted(student_id)
    base = {"class_id": class_id, "student_id": student_id, "granted": granted,
            "available": False, "latest": None}
    if not granted:
        return base
    profile = portal.get_profile(student_id)
    if not profile or str(profile.get("class_id")) != class_id:
        return base
    dims = _dims(profile.get("radar"))
    if not dims:
        return base
    base["available"] = True
    base["latest"] = {
        "term": profile.get("term") or "",
        "updated_at": profile.get("created_at") or "",
        "dimensions": dims,
        "tags": _tags(profile.get("tags")),
    }
    return base


def status(student_id):
    """学生本人查看授权状态。"""
    row = db.q("SELECT granted,updated_at FROM portrait_grants WHERE student_id=?",
               (str(student_id),), one=True)
    if not row:
        return {"granted": False, "updated_at": ""}
    return {"granted": bool(int(row["granted"] or 0)), "updated_at": row["updated_at"]}

# -*- coding: utf-8 -*-
"""统一通知中心接口。

- `GET  /notifications?unread_only=&limit=`：当前登录者的通知列表；
- `GET  /notifications/unread_count`：未读数；
- `POST /notifications/{id}/read`：标记单条已读（非本人通知 → 403）；
- `POST /notifications/read_all`：全部已读。

身份一律由服务端从会话解析（家长 Cookie / 学生会话 / 普通会话），
前端不传入 recipient，从结构上杜绝越权读取他人通知。
"""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.api.v1.files import _user
from app.services import student_auth
from tasks.domain.collaboration import notifications
from tasks.shared import db

router = APIRouter()


def _ok(data):
    return {"code": 0, "message": "", "data": data}


def _err(status, message):
    return JSONResponse({"code": status, "message": message, "data": None},
                        status_code=status)


def _resolve(request: Request):
    """解析当前调用者的收件人键：家长 → 学生 → 普通用户。
    返回 ((key, role), None) 或 (None, error_response)。"""
    grant = student_auth.current_parent(request)
    if grant:
        sid = str(grant.get("student_id") or "").strip()
        if sid:
            return (notifications.parent_key(sid), "parent"), None
    stu = student_auth.current_student(request)
    if stu:
        sid = str(stu.get("student_id") or "").strip()
        if sid:
            return (notifications.student_key(sid), "student"), None
    user = _user(request)
    if user:
        return (notifications.user_key(user), "user"), None
    return None, _err(401, "未登录或登录已过期")


@router.get("/notifications")
async def list_notifications(request: Request):
    recipient, err = _resolve(request)
    if err:
        return err
    key = recipient[0]
    unread_only = str(request.query_params.get("unread_only") or "0") in ("1", "true", "True")
    try:
        limit = int(request.query_params.get("limit") or 50)
    except ValueError:
        limit = 50
    items = notifications.list_for(key, limit=limit, unread_only=unread_only)
    return _ok({"items": items, "counts": notifications.counts(key)})


@router.get("/notifications/unread_count")
async def unread_count(request: Request):
    recipient, err = _resolve(request)
    if err:
        return err
    return _ok({"unread": notifications.unread_count(recipient[0])})


@router.post("/notifications/{nid}/read")
async def mark_read(request: Request, nid: str):
    recipient, err = _resolve(request)
    if err:
        return err
    key = recipient[0]
    nid = str(nid or "").strip()
    if not nid:
        return _err(400, "缺少通知 id")
    row = db.q("SELECT recipient_key FROM notifications WHERE id=?", (nid,), one=True)
    if not row:
        return _err(404, "通知不存在")
    if str(row["recipient_key"]) != key:
        return _err(403, "无权操作他人通知")
    notifications.mark_read(key, nid)
    return _ok({"unread": notifications.unread_count(key)})


@router.post("/notifications/read_all")
async def read_all(request: Request):
    recipient, err = _resolve(request)
    if err:
        return err
    notifications.mark_all_read(recipient[0])
    return _ok({"unread": 0})

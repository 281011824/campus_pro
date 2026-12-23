# -*- coding: utf-8 -*-
"""班主任端 · 家校协同接口：向本班学生家长发布分享、确认成绩查看申请。

鉴权沿用班主任工作台：会话身份 + 本班范围（越班 403）。
"""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.api.v1.files import _class_id, _guard_class, _unauthorized, _user
from tasks.domain.collaboration import family_share
from tasks.modules.head_teacher import family_share as biz
from tasks.shared import db

router = APIRouter()


def _ok(data):
    return {"code": 0, "message": "", "data": data}


def _err(status, message):
    return JSONResponse({"code": status, "message": message, "data": None},
                        status_code=status)


async def _json_body(request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    return body if isinstance(body, dict) else {}


@router.get("/files/family/students")
async def family_students(request: Request):
    """发布分享时选择本班学生（只给姓名与学号，供下拉）。"""
    user = _user(request)
    if not user:
        return _unauthorized()
    class_id = _class_id(request)
    denied = _guard_class(user, class_id)
    if denied:
        return denied
    rows = db.q("SELECT student_id, student_no, name FROM students WHERE class_id=? "
                "ORDER BY student_no, student_id", (str(class_id),))
    return _ok({"items": [{"student_id": r["student_id"],
                           "student_no": r["student_no"] or "",
                           "name": r["name"] or ""} for r in rows]})


@router.get("/files/family/shares")
async def family_shares(request: Request):
    user = _user(request)
    if not user:
        return _unauthorized()
    class_id = _class_id(request)
    denied = _guard_class(user, class_id)
    if denied:
        return denied
    items = biz.list_items(user, class_id,
                           request.query_params.get("student_id", ""),
                           request.query_params.get("category", ""))
    return _ok({"items": items})


@router.post("/files/family/shares")
async def family_share_publish(request: Request):
    """班主任发布：在校表现 / 学习 / 生活 / 考试 / 通知提醒。"""
    user = _user(request)
    if not user:
        return _unauthorized()
    body = await _json_body(request)
    class_id = _class_id(request, str(body.get("class_id") or ""))
    denied = _guard_class(user, class_id)
    if denied:
        return denied
    try:
        item = biz.publish(user, class_id, body.get("student_id"),
                           body.get("category"), body.get("title"),
                           body.get("content"), body.get("days"))
        db.audit({"user_id": user, "post_id": "-", "agent_id": "htw-web",
                  "level": "L1"}, "family.share.publish", "ok", item["id"],
                 "家校分享·%s" % item["category"])
        return _ok(item)
    except family_share.FamilyShareError as exc:
        return _err(getattr(exc, "status", 400), str(exc))
    except biz.FamilyForbidden as exc:
        return _err(403, str(exc))


@router.delete("/files/family/shares/{item_id}")
async def family_share_revoke(request: Request, item_id: str):
    user = _user(request)
    if not user:
        return _unauthorized()
    try:
        item = family_share.get_item(item_id)
        if not item:
            return _err(404, "分享不存在")
        denied = _guard_class(user, item["class_id"])
        if denied:
            return denied
        biz.revoke(user, item_id)
        db.audit({"user_id": user, "post_id": "-", "agent_id": "htw-web",
                  "level": "L1"}, "family.share.revoke", "ok", item_id, "撤回家校分享")
        return _ok({"revoked": True})
    except family_share.FamilyShareError as exc:
        return _err(getattr(exc, "status", 400), str(exc))
    except biz.FamilyForbidden as exc:
        return _err(403, str(exc))


@router.get("/files/family/score-requests")
async def family_score_requests(request: Request):
    user = _user(request)
    if not user:
        return _unauthorized()
    class_id = _class_id(request)
    denied = _guard_class(user, class_id)
    if denied:
        return denied
    return _ok(biz.score_requests(user, class_id, request.query_params.get("status", "")))


@router.post("/files/family/score-requests/{request_id}/decide")
async def family_score_decide(request: Request, request_id: str):
    """班主任确认家长申请：同意则转「待学生同意」，不代替学生授权。"""
    user = _user(request)
    if not user:
        return _unauthorized()
    row = family_share.get_score_request(request_id)
    if not row:
        return _err(404, "申请不存在")
    denied = _guard_class(user, row["class_id"])
    if denied:
        return denied
    body = await _json_body(request)
    try:
        result = biz.decide_score_request(user, request_id, bool(body.get("approve")),
                                          body.get("note"))
        db.audit({"user_id": user, "post_id": "-", "agent_id": "htw-web",
                  "level": "L1"}, "family.score.forward", "ok", request_id,
                 "班主任%s家长成绩查看申请" % ("转达" if body.get("approve") else "驳回"))
        return _ok(result)
    except family_share.FamilyShareError as exc:
        return _err(getattr(exc, "status", 400), str(exc))

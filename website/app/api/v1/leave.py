# -*- coding: utf-8 -*-
"""班主任请假审批接口。

- `GET  /leave/list?class_id=&status=`：本班请假申请（待审批优先）；
- `POST /leave/decide`：{id, approve, note}，仅本班班主任，重复审批 400；
- 越班一律 403；审批留痕（审批人 / 时间 / 意见），事由不进审计内容。
"""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.api.v1.files import _guard_class, _user
from tasks.domain.collaboration import leave_requests, leave_sync
from tasks.shared import db

router = APIRouter()


def _ok(data):
    return {"code": 0, "message": "", "data": data}


def _err(status, message):
    return JSONResponse({"code": status, "message": message, "data": None},
                        status_code=status)


@router.get("/leave/list")
async def leave_list(request: Request):
    user = _user(request)
    if not user:
        return _err(401, "登录已过期，请重新登录")
    class_id = str(request.query_params.get("class_id") or "").strip()
    if not class_id:
        return _err(400, "缺少班级")
    denied = _guard_class(user, class_id)
    if denied:
        return denied
    items = leave_requests.list_for_class(class_id,
                                          request.query_params.get("status") or "")
    return _ok({"class_id": class_id, "items": items,
                "counts": leave_requests.counts(class_id),
                "types": list(leave_requests.LEAVE_TYPES)})


@router.post("/leave/decide")
async def leave_decide(request: Request):
    """班主任审批：approve=true 通过，false 不通过。"""
    user = _user(request)
    if not user:
        return _err(401, "登录已过期，请重新登录")
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        return _err(400, "请求格式错误")
    request_id = str(body.get("id") or "").strip()
    row = leave_requests.get(request_id)
    if not row:
        return _err(404, "请假申请不存在")
    denied = _guard_class(user, row["class_id"])
    if denied:
        return denied
    try:
        result = leave_requests.decide(request_id, user, bool(body.get("approve")),
                                       body.get("note"))
    except leave_requests.LeaveError as exc:
        return _err(getattr(exc, "status", 400), str(exc))
    # 审批通过 → 按天落考勤；驳回 / 改判 → 清理联动行
    # （仅已批单据才真正写过联动行，驳回为防御性调用）
    synced = 0
    try:
        if result["status"] == "approved":
            synced = leave_sync.sync_approved(request_id)
        else:
            synced = leave_sync.revoke(request_id)
    except Exception as exc:
        # 审批状态已落库，同步失败不回滚，留痕后由 backfill 兜底
        db.audit({"user_id": user, "post_id": "-", "agent_id": "head_teacher", "level": "L2"},
                 "leave.sync", "fail", request_id, str(exc)[:200])
    result = dict(result)
    result["synced_days"] = synced
    db.audit({"user_id": user, "post_id": "-", "agent_id": "head_teacher", "level": "L2"},
             "leave.decide", "ok", request_id,
             "%s %s~%s %s" % (result["student_name"], result["date_from"],
                              result["date_to"], result["status_label"]))
    return _ok(result)

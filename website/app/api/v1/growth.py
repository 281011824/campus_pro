# -*- coding: utf-8 -*-
"""成长档案 · 测评画像回流。

- `GET /growth/portrait?class_id=&student_id=`：班主任查看本班学生测评画像；
- 学生未授权时返回空态（granted=false），不提示是否存在；
- 只返回五维分值与标签，不含总分、排名、原始作答。
"""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.api.v1.files import _guard_class, _user
from tasks.domain.growth import portrait
from tasks.shared import db

router = APIRouter()


def _ok(data):
    return {"code": 0, "message": "", "data": data}


def _err(status, message):
    return JSONResponse({"code": status, "message": message, "data": None},
                        status_code=status)


@router.get("/growth/portrait")
async def growth_portrait(request: Request):
    user = _user(request)
    if not user:
        return _err(401, "登录已过期，请重新登录")
    class_id = str(request.query_params.get("class_id") or "").strip()
    student_id = str(request.query_params.get("student_id") or "").strip()
    if not class_id or not student_id:
        return _err(400, "缺少班级或学生")
    denied = _guard_class(user, class_id)
    if denied:
        return denied
    row = db.q("SELECT 1 FROM students WHERE class_id=? AND student_id=?",
               (class_id, student_id), one=True)
    if not row:
        return _err(404, "学生不在本班")
    data = portrait.view(class_id, student_id)
    if data["available"]:
        db.audit({"user_id": user, "post_id": "-", "agent_id": "head_teacher", "level": "L2"},
                 "growth.portrait", "ok", "%s:%s" % (class_id, student_id),
                 "查看测评画像（学生已授权）")
    return _ok(data)

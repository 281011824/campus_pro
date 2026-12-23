# -*- coding: utf-8 -*-
"""校领导只读聚合接口。

- `GET /leader/overview?scope=school|grade|class&period=day|month|term`
- 只读：不写业务表，仅留一条访问审计（不含明细）；
- 口径与班主任端一致（出勤率含迟到、德育只计已确认、请假单列、成绩仅参考值）。
"""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.services import leader_auth
from tasks.modules.leader import overview
from tasks.shared import db

router = APIRouter()


def _ok(data):
    return {"code": 0, "message": "", "data": data}


def _err(status, message):
    return JSONResponse({"code": status, "message": message, "data": None},
                        status_code=status)


@router.get("/leader/overview")
async def leader_overview(request: Request):
    leader, err = leader_auth.leader_or_error(request)
    if err:
        return err
    q = request.query_params
    try:
        data = overview.overview(
            scope=q.get("scope") or "school",
            period=q.get("period") or "month",
            month=q.get("month") or "",
            day=q.get("day") or "",
            grade=q.get("grade") or "",
            class_id=q.get("class_id") or "",
        )
    except overview.OverviewError as exc:
        return _err(400, str(exc))
    try:
        db.audit({"user_id": leader["userid"], "post_id": "-", "agent_id": "leader",
                  "level": "L5"}, "leader.overview", "ok", data["scope_label"],
                 "scope=%s period=%s 只读聚合" % (data["scope"], data["period"]))
    except Exception:
        pass
    data["viewer"] = leader
    return _ok(data)

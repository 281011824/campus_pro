# -*- coding: utf-8 -*-
"""安防系统每日学生归寝统计简报接收接口（双输入模式）。

- `POST /dorm/brief/manual`：手动录入模式，班主任粘贴简报文本，服务端解析入库；
- `POST /dorm/brief/push`：自动对接模式，学校安防系统 HTTP 推送结构化 JSON，
  鉴权使用 X-Api-Key 请求头（与 DORM_BRIEF_API_KEY 环境变量比对，未配置则拒绝）；
- `GET  /dorm/brief/latest`：班主任查看本班最近一个简报日期的归寝明细；
- `GET  /dorm/brief/history`：近 N 天归寝汇总；
- `GET  /dorm/brief/logs`：操作日志（管理追溯）。

所有入库统一走 tasks.domain.growth.security_brief 处理管线：
格式校验 → 字段映射 → 批内去重 → 幂等写入 dom_dorm → 操作日志。
"""
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.api.v1.files import _user, _guard_class
from app.initializer import g
from tasks.domain.growth import security_brief
from tasks.shared import db

router = APIRouter()


def _ok(data):
    return JSONResponse({"code": 0, "message": "", "data": data})


def _err(status, message):
    return JSONResponse({"code": status, "message": message, "data": None},
                        status_code=status)


def _client_ip(request: Request) -> str:
    return request.headers.get("X-Forwarded-For", "").split(",")[0].strip() \
        or (request.client.host if request.client else "-")


def _check_api_key(request: Request):
    """自动对接模式鉴权：X-Api-Key 必须与服务端配置一致。"""
    expected = str(g.config.DORM_BRIEF_API_KEY or "").strip()
    if not expected:
        return None, _err(503, "归寝简报接口未配置密钥（DORM_BRIEF_API_KEY），自动对接暂不可用")
    given = request.headers.get("X-Api-Key", "")
    if not given or given != expected:
        return None, _err(401, "接口密钥无效")
    return expected, None


# ---------------------------------------------------------------- 手动录入模式
@router.post("/dorm/brief/manual")
async def dorm_brief_manual(request: Request):
    user = _user(request)
    if not user:
        return _err(401, "登录已过期，请重新登录")
    body = await request.json() if request.headers.get("content-type", "").find("json") >= 0 else {}
    if not isinstance(body, dict):
        return _err(400, "请求体必须是 JSON 对象")
    text = str(body.get("text") or "").strip()
    class_id = str(body.get("class_id") or "").strip()
    brief_date = str(body.get("date") or "").strip()
    if not text:
        return _err(400, "简报内容不能为空")
    if class_id:
        denied = _guard_class(user, class_id)
        if denied:
            return denied
    records, parse_errors = security_brief.parse_brief(text)
    if not records:
        security_brief.log("manual", user, class_id or "-", brief_date or "-", "rejected",
                           accepted=0, skipped=len(parse_errors),
                           detail="文本解析失败：" + str(parse_errors[:5]))
        return _err(400, "简报解析失败，未识别到任何归寝记录；请参考页面格式示例")
    result = security_brief.process(
        records, mode="manual", source="手动录入（%s）" % user,
        default_class=class_id, default_date=brief_date or None,
        ctx={"user_id": user, "post_id": "-", "agent_id": "-", "level": "L2"})
    result["parse_errors"] = parse_errors[:50]
    result["skipped"] = result["skipped"] + len(parse_errors)
    db.audit({"user_id": user, "post_id": "-", "agent_id": "-", "level": "L2"},
             "dorm.brief.manual", "ok" if result["ok"] else "partial",
             class_id or "-", "手动录入归寝简报：接收%d 跳过%d" % (
                 result["accepted"], result["skipped"]))
    return _ok(result)


# ---------------------------------------------------------------- 手动录入页面
@router.get("/dorm/brief/entry")
async def dorm_brief_entry(request: Request):
    user = _user(request)
    if not user:
        return _err(401, "登录已过期，请重新登录")
    from fastapi.responses import FileResponse
    from pathlib import Path
    tpl = Path(__file__).resolve().parents[2] / "templates" / "dorm_brief_entry.html"
    return FileResponse(str(tpl), media_type="text/html")


# ---------------------------------------------------------------- 自动对接模式
@router.post("/dorm/brief/push")
async def dorm_brief_push(request: Request):
    _, denied = _check_api_key(request)
    if denied:
        security_brief.log("auto", "安防系统", "-", "-", "rejected",
                           detail="鉴权失败 ip=%s" % _client_ip(request))
        return denied
    try:
        body = await request.json()
    except Exception:
        return _err(400, "请求体必须是合法 JSON")
    if not isinstance(body, dict):
        return _err(400, "请求体必须是 JSON 对象")
    records = body.get("records")
    source = str(body.get("source") or "安防系统")
    class_id = str(body.get("class_id") or "")
    brief_date = str(body.get("date") or "")
    result = security_brief.process(
        records, mode="auto", source=source,
        default_class=class_id, default_date=brief_date or None,
        ctx={"user_id": "security-system", "post_id": "-", "agent_id": "security",
             "level": "-"})
    status_code = 200 if result["ok"] else result["code"]
    return JSONResponse({"code": 0 if result["ok"] else result["code"],
                         "message": result["message"], "data": result},
                        status_code=status_code)


# ---------------------------------------------------------------- 班主任工作台展示
@router.get("/dorm/brief/latest")
async def dorm_brief_latest(request: Request):
    user = _user(request)
    if not user:
        return _err(401, "登录已过期，请重新登录")
    class_id = str(request.query_params.get("class_id") or "").strip()
    if not class_id:
        return _err(400, "缺少班级 class_id")
    denied = _guard_class(user, class_id)
    if denied:
        return denied
    return _ok(security_brief.latest_brief(class_id))


@router.get("/dorm/brief/history")
async def dorm_brief_history(request: Request):
    user = _user(request)
    if not user:
        return _err(401, "登录已过期，请重新登录")
    class_id = str(request.query_params.get("class_id") or "").strip()
    if not class_id:
        return _err(400, "缺少班级 class_id")
    denied = _guard_class(user, class_id)
    if denied:
        return denied
    try:
        days = int(request.query_params.get("days") or 7)
    except ValueError:
        days = 7
    days = max(1, min(days, 90))
    return _ok(security_brief.brief_history(class_id, days))


@router.get("/dorm/brief/logs")
async def dorm_brief_logs(request: Request):
    user = _user(request)
    if not user:
        return _err(401, "登录已过期，请重新登录")
    try:
        limit = int(request.query_params.get("limit") or 50)
    except ValueError:
        limit = 50
    limit = max(1, min(limit, 200))
    return _ok(security_brief.op_logs(limit))
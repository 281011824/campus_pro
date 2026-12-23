# -*- coding: utf-8 -*-
"""家长端：6 位码登录 / 长期绑定登录、分享流、成绩申请与查看。

安全口径：
- 家长会话独立 Cookie（htw_parent），HMAC 同密钥；每次请求回查码 / 绑定是否仍有效。
- 6 位码由学生生成，默认 30 分钟有效、最多 5 次；撤销 / 到期即会话失效。
- 只能看绑定学生；未授权 / 越权一律 403 并写审计。
- 只给摘要与白名单字段；成绩须「家长申请 + 班主任确认 + 学生同意」后限时可见。

路由由 app.main 显式注册（模块标记 _active=False，避免与自动注册重复）。
"""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.services import student_auth
from tasks.domain.collaboration import family_share, leave_requests
from tasks.modules.student import student_portal as portal

router = APIRouter()
_active = False


def _ok(data):
    return {"code": 0, "message": "", "data": data}


def _err(status, message):
    return JSONResponse({"code": status, "message": message, "data": None},
                        status_code=status)


def _fail(exc):
    return _err(getattr(exc, "status", 400), str(exc))


async def _json_body(request: Request):
    try:
        payload = await request.json()
    except Exception:
        raise family_share.InvalidInput("请求格式错误")
    if not isinstance(payload, dict):
        raise family_share.InvalidInput("请求格式错误")
    return payload


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _set_parent_cookie(response, grant):
    token = student_auth.sign_parent_session(grant)
    response.set_cookie(
        student_auth.PARENT_COOKIE, token,
        max_age=student_auth.PARENT_TTL_SECONDS,
        path="/", httponly=True, samesite="lax",
    )
    return response


def _require_scope(grant, scope):
    """6 位码会话按学生勾选范围放行；长期绑定账号默认全量。"""
    if student_auth.grant_allows(grant, scope):
        return None
    return _err(403, "孩子未向您开放该内容")


def _audit_grant(grant, action, detail=""):
    try:
        from tasks.shared import db
        db.audit({"user_id": "parent:%s" % (grant.get("binding_id") or grant.get("code_id")),
                  "post_id": "-", "agent_id": "-", "level": "parent"},
                 action, "ok", grant.get("student_id", ""), detail)
    except Exception:
        pass


# ---------------------------------------------------------------- 登录 / 绑定
@router.post("/family/code-login")
async def family_code_login(request: Request):
    """家长凭学生生成的 6 位实时码登录（无需学号与密码）。"""
    try:
        body = await _json_body(request)
        code = family_share.verify_code(body.get("code"), _client_ip(request))
    except family_share.FamilyShareError as exc:
        return _fail(exc)
    grant = {"source": "code", "code_id": code["id"],
             "class_id": code["class_id"], "student_id": code["student_id"]}
    response = JSONResponse(_ok({
        "scopes": family_share.code_scopes(code),
        "expires_at": code["expires_at"],
    }))
    _audit_grant(grant, "family.code.login", "6 位码登录")
    return _set_parent_cookie(response, grant)


@router.post("/family/bind")
async def family_bind(request: Request):
    """家长凭绑定码绑定学生（长期账号，保留兼容）；密码≥6 位。"""
    try:
        body = await _json_body(request)
        result = portal.bind_parent(body.get("student_no"), body.get("code"),
                                    body.get("password"))
    except portal.PortalError as exc:
        return _fail(exc)
    grant = {"source": "binding", "binding_id": result["binding_id"],
             "class_id": result["class_id"], "student_id": result["student_id"]}
    response = JSONResponse(_ok({
        "binding_id": result["binding_id"], "class_id": result["class_id"],
        "student_id": result["student_id"],
    }))
    return _set_parent_cookie(response, grant)


@router.post("/family/login")
async def family_login(request: Request):
    """家长长期登录：学号 + 自设密码。"""
    try:
        body = await _json_body(request)
        result = portal.parent_login(body.get("student_no"), body.get("password"))
    except portal.PortalError:
        return _err(401, "学号或密码错误")
    grant = {"source": "binding", "binding_id": result["binding_id"],
             "class_id": result["class_id"], "student_id": result["student_id"]}
    response = JSONResponse(_ok({"binding_id": result["binding_id"],
                                 "class_id": result["class_id"],
                                 "student_id": result["student_id"]}))
    return _set_parent_cookie(response, grant)


@router.post("/family/logout")
async def family_logout():
    response = JSONResponse(_ok({"logged_out": True}))
    response.delete_cookie(student_auth.PARENT_COOKIE, path="/")
    return response


# ---------------------------------------------------------------- 家长只读页面
@router.get("/family/child")
async def family_child(request: Request):
    """孩子脱敏身份 + 本周概况（按学生勾选范围）。"""
    grant, err = student_auth.parent_or_error(request)
    if err:
        return err
    try:
        family_share.log_parent_view(grant.get("code"), _client_ip(request), "home")
        data = portal.parent_child(grant)
        if not student_auth.grant_allows(grant, "moral"):
            data["week"]["moral"] = None
        if not student_auth.grant_allows(grant, "attendance"):
            data["week"]["attendance"] = None
        if not student_auth.grant_allows(grant, "homework"):
            data["week"]["homework"] = None
        return _ok(data)
    except (portal.PortalError, family_share.FamilyShareError) as exc:
        return _fail(exc)


@router.get("/family/home")
async def family_home(request: Request):
    grant, err = student_auth.parent_or_error(request)
    if err:
        return err
    try:
        family_share.log_parent_view(grant.get("code"), _client_ip(request), "home")
        if grant.get("source") == "code":
            # 6 位码会话：严格按学生勾选范围返回，避免旧接口越过范围
            data = portal.parent_child(grant)
            if not student_auth.grant_allows(grant, "moral"):
                data["week"]["moral"] = None
            if not student_auth.grant_allows(grant, "attendance"):
                data["week"]["attendance"] = None
            if not student_auth.grant_allows(grant, "homework"):
                data["week"]["homework"] = None
            return _ok(data)
        return _ok(portal.parent_home(grant))
    except (portal.PortalError, family_share.FamilyShareError) as exc:
        return _fail(exc)


@router.get("/family/feed")
async def family_feed(request: Request, category: str = "", page: int = 1, size: int = 20):
    """家校分享流：孩子自定义 + 班主任发布，按类别筛选。"""
    grant, err = student_auth.parent_or_error(request)
    if err:
        return err
    try:
        family_share.log_parent_view(grant.get("code"), _client_ip(request), "feed")
        return _ok(portal.parent_feed(grant, category, page, size))
    except (portal.PortalError, family_share.FamilyShareError) as exc:
        return _fail(exc)


@router.get("/family/timeline")
async def family_timeline(request: Request, type: str = "all", page: int = 1, size: int = 20):
    grant, err = student_auth.parent_or_error(request)
    if err:
        return err
    denied = _require_scope(grant, "timeline")
    if denied:
        return denied
    try:
        family_share.log_parent_view(grant.get("code"), _client_ip(request), "timeline")
        return _ok(portal.parent_timeline(grant, type, page, size))
    except (portal.PortalError, family_share.FamilyShareError) as exc:
        return _fail(exc)


@router.get("/family/profile")
async def family_profile(request: Request):
    grant, err = student_auth.parent_or_error(request)
    if err:
        return err
    denied = _require_scope(grant, "profile")
    if denied:
        return denied
    family_share.log_parent_view(grant.get("code"), _client_ip(request), "profile")
    return _ok(portal.parent_profile(grant))


@router.get("/family/todos")
async def family_todos(request: Request):
    grant, err = student_auth.parent_or_error(request)
    if err:
        return err
    family_share.log_parent_view(grant.get("code"), _client_ip(request), "todos")
    return _ok(portal.parent_todos(grant))


# ---------------------------------------------------------------- 成绩（需授权）
@router.get("/family/scores")
async def family_scores(request: Request):
    """成绩查看：必须已获家长申请 → 班主任确认 → 学生同意的限时授权。"""
    grant, err = student_auth.parent_or_error(request)
    if err:
        return err
    try:
        data = portal.parent_scores(grant)
        family_share.log_parent_view(grant.get("code"), _client_ip(request), "scores")
        return _ok(data)
    except (portal.PortalError, family_share.FamilyShareError) as exc:
        return _fail(exc)


@router.get("/family/score-requests")
async def family_score_requests(request: Request):
    grant, err = student_auth.parent_or_error(request)
    if err:
        return err
    return _ok({
        "latest": family_share.latest_score_request(grant["student_id"]),
        "access": family_share.score_access(grant["student_id"]),
    })


@router.post("/family/score-requests")
async def family_score_request_create(request: Request):
    """家长向班主任提出查看成绩申请。"""
    grant, err = student_auth.parent_or_error(request)
    if err:
        return err
    try:
        body = await _json_body(request)
        result = portal.parent_request_scores(grant, body.get("reason"))
        _audit_grant(grant, "family.score.request", "家长提出成绩查看申请")
        return _ok(result)
    except (portal.PortalError, family_share.FamilyShareError) as exc:
        return _fail(exc)


# ---------------------------------------------------------------- 请假（提交 / 我的申请）
@router.post("/family/leave")
async def family_leave_create(request: Request):
    """家长为孩子提交请假申请：{leave_type, date_from, date_to, reason}。"""
    grant, err = student_auth.parent_or_error(request)
    if err:
        return err
    try:
        body = await _json_body(request)
        item = leave_requests.submit(
            grant["class_id"], grant["student_id"],
            body.get("leave_type"), body.get("date_from"), body.get("date_to"),
            body.get("reason"),
            parent_binding_id=grant.get("binding_id") or grant.get("code_id") or "",
            source="家长申请")
    except (leave_requests.LeaveError, family_share.FamilyShareError) as exc:
        return _fail(exc)
    _audit_grant(grant, "family.leave.submit",
                 "%s %s~%s" % (item["leave_type"], item["date_from"], item["date_to"]))
    return _ok(item)


@router.get("/family/leaves")
async def family_leaves(request: Request):
    """家长查看孩子的请假申请与审批结果。"""
    grant, err = student_auth.parent_or_error(request)
    if err:
        return err
    items = leave_requests.list_for_student(grant["class_id"], grant["student_id"],
                                            mark_read=False)
    return _ok({"items": items, "types": list(leave_requests.LEAVE_TYPES)})

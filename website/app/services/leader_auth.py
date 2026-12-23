# -*- coding: utf-8 -*-
"""校领导只读鉴权：校级职务（企微通讯录 L5/L6 或校长 / 副校长岗）＋管理员账号。

口径：
- 只读聚合页与接口都走本守卫，非校级账号一律 403，不泄露班级明细；
- 身份来源与工作台一致（企微会话 / 本地登录），不信任前端传入的角色。
"""

from fastapi import Request
from fastapi.responses import JSONResponse

from app.api.v1.files import _user
from tasks.domain.identity import accounts
from tasks.modules.leader import admins
from tasks.shared import db

LEADER_LEVELS = ("L5", "L6")
LEADER_CATEGORIES = ("校领导",)


def _leader_post(userid) -> str:
    """命中校级职务时返回职务名，否则返回空串。"""
    try:
        rows = db.q("SELECT post_name,level FROM org_posts "
                    "WHERE user_id=? AND status='active'", (str(userid),))
    except Exception:
        return ""
    for r in rows:
        level = str(r.get("level") or "")
        post = str(r.get("post_name") or "")
        if level in LEADER_LEVELS or "校长" in post:
            return post or "校领导"
    return ""


def is_leader(userid) -> bool:
    userid = str(userid or "").strip()
    if not userid:
        return False
    if admins.is_active_admin(userid):
        return True
    if _leader_post(userid):
        return True
    rec = accounts.get(userid) or {}
    return str(rec.get("category") or "") in LEADER_CATEGORIES


def current_leader(request: Request) -> dict | None:
    userid = _user(request)
    if not userid or not is_leader(userid):
        return None
    rec = accounts.get(userid) or {}
    post = _leader_post(userid)
    if not post:
        # 通讯录（org_posts）无记录时，回退到全校账号表的职务字段，
        # 例如「副校长」「校长」，比笼统的「校领导」更准确。
        if str(rec.get("category") or "") in LEADER_CATEGORIES:
            post = str(rec.get("post_name") or "")
        elif admins.is_active_admin(userid):
            post = "系统管理员"
    return {
        "userid": userid,
        "name": rec.get("name") or userid,
        "post_name": post or "校领导",
    }


def leader_or_error(request: Request):
    """返回 (leader, None) 或 (None, error_response)。"""
    leader = current_leader(request)
    if leader:
        return leader, None
    if _user(request):
        return None, JSONResponse(
            {"code": 403, "message": "仅校领导可查看全校聚合数据"}, status_code=403)
    return None, JSONResponse(
        {"code": 401, "message": "未登录或登录已过期"}, status_code=401)

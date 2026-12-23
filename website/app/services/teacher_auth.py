# -*- coding: utf-8 -*-
"""任课教师角色鉴权守卫（成绩录入）。

身份来源与班主任工作台一致：企微会话 / 本地登录会话；
必须存在有效任教绑定（teaching_assignments + timetable_slots）才进入任课教师端。

多身份用户判定：
    has_subject_role()      有任教绑定（无论是否兼班主任）
    has_headteacher_role()  有班主任班级
    has_dual_identity()     同时具备两个角色（→ 显示切换按钮）

老函数 is_subject_teacher() 保留兼容：纯任课教师（非班主任）。
"""

from fastapi import Request
from fastapi.responses import JSONResponse

from app.api.v1.files import _user
from tasks.domain.growth import exam_scores
from tasks.domain.identity import access, accounts


def has_subject_role(userid) -> bool:
    """是否有任教绑定（任课）。双身份用户同样返回 True。"""
    userid = str(userid or "").strip()
    if not userid:
        return False
    try:
        return bool(exam_scores.list_assignments(userid))
    except Exception:
        return False


def has_headteacher_role(userid) -> bool:
    """是否为班主任（带班级）。"""
    userid = str(userid or "").strip()
    if not userid:
        return False
    try:
        return bool(access.headteacher_classes(userid))
    except Exception:
        return False


def has_dual_identity(userid) -> bool:
    """是否同时具备「班主任 + 任课」双重身份（→ 显示工作台切换按钮）。"""
    return has_subject_role(userid) and has_headteacher_role(userid)


def is_subject_teacher(userid) -> bool:
    """是否为纯任课教师（非班主任）。兼容老调用方，含班主任的双身份用户会返回 False。

    若要"有任课绑定即视为任课教师"，请改用 has_subject_role。
    """
    return has_subject_role(userid) and not has_headteacher_role(userid)


def is_staff_account(userid) -> bool:
    """是否为教工账号（school_accounts 有备案）。

    用于兜底：部门角色（政教处 / 教务处）、教官寝管、校领导、学生等
    已在更早的分支处理；剩余教工一律按「任课教师端」承接，
    避免落到班主任工作台看到别人的骨架。
    """
    userid = str(userid or "").strip()
    if not userid:
        return False
    try:
        return bool(accounts.get(userid))
    except Exception:
        return False


def current_teacher(request: Request) -> dict | None:
    userid = _user(request)
    if not userid:
        return None
    try:
        assignments = exam_scores.list_assignments(userid)
    except Exception:
        return None
    if not assignments:
        return None
    record = accounts.get(userid) or {}
    return {
        "userid": userid,
        "name": record.get("name") or userid,
        "assignments": assignments,
        "head_teacher_classes": sorted(access.headteacher_classes(userid)),
    }


def teacher_or_error(request: Request):
    teacher = current_teacher(request)
    if teacher:
        return teacher, None
    if _user(request):
        return None, JSONResponse(
            {"code": 403, "message": "无任教班级绑定，暂不能录入成绩"}, status_code=403)
    return None, JSONResponse(
        {"code": 401, "message": "未登录或登录已过期"}, status_code=401)

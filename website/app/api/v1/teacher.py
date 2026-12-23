# -*- coding: utf-8 -*-
"""任课教师 · 成绩录入接口。

口径：
- 只能录入本人任教班级 + 科目的成绩（任教绑定由教务处课表维护）；
- 只存分数，不排名、不合成总分、不返回班级均值；
- 幂等：同批次同科目重复上传即覆盖。
"""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.services import teacher_auth
from tasks.domain.growth import exam_scores
from tasks.domain.academic import timetable
from tasks.modules.subject_teacher import classroom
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


@router.get("/teacher/assignments")
async def teacher_assignments(request: Request):
    teacher, err = teacher_auth.teacher_or_error(request)
    if err:
        return err
    items = []
    for item in teacher["assignments"]:
        cls = db.q("SELECT name FROM classes WHERE class_id=?", (item["class_id"],), one=True)
        items.append({"class_id": item["class_id"],
                      "class_name": cls["name"] if cls else item["class_id"],
                      "subject": item["subject"]})
    return _ok({"teacher": {"userid": teacher["userid"], "name": teacher["name"]},
                "items": items})


@router.get("/teacher/roster")
async def teacher_roster(request: Request):
    teacher, err = teacher_auth.teacher_or_error(request)
    if err:
        return err
    class_id = str(request.query_params.get("class_id") or "")
    subject = str(request.query_params.get("subject") or "")
    if not exam_scores.can_teach(teacher["userid"], class_id, subject):
        return _err(403, "只能查看本人任教班级与科目")
    return _ok({"items": exam_scores.class_students(class_id)})


@router.get("/teacher/batches")
async def teacher_batches(request: Request):
    teacher, err = teacher_auth.teacher_or_error(request)
    if err:
        return err
    class_id = str(request.query_params.get("class_id") or "")
    subject = str(request.query_params.get("subject") or "")
    if not exam_scores.can_teach(teacher["userid"], class_id, subject):
        return _err(403, "只能查看本人任教班级与科目")
    return _ok({"items": exam_scores.list_batches(class_id)})


@router.get("/teacher/scores")
async def teacher_scores(request: Request):
    teacher, err = teacher_auth.teacher_or_error(request)
    if err:
        return err
    class_id = str(request.query_params.get("class_id") or "")
    subject = str(request.query_params.get("subject") or "")
    if not exam_scores.can_teach(teacher["userid"], class_id, subject):
        return _err(403, "只能查看本人任教班级与科目")
    rows = exam_scores.list_scores(class_id,
                                   batch_id=request.query_params.get("batch_id") or "",
                                   subject=subject)
    return _ok({"items": rows})


@router.post("/teacher/scores")
async def teacher_save_scores(request: Request):
    """上传 / 覆盖成绩：{class_id, subject, exam_name, exam_date, rows[]}。"""
    teacher, err = teacher_auth.teacher_or_error(request)
    if err:
        return err
    body = await _json_body(request)
    try:
        result = exam_scores.save_scores(
            teacher["userid"], body.get("class_id"), body.get("subject"),
            body.get("exam_name"), body.get("rows") or [], body.get("exam_date"))
        db.audit({"user_id": teacher["userid"], "post_id": "-", "agent_id": "teacher",
                  "level": "L1"}, "score.upload", "ok", result["batch"]["id"],
                 "成绩上传 %s %s · %d 条" % (body.get("class_id"), body.get("subject"),
                                             result["saved"]))
        return _ok(result)
    except exam_scores.ScoreError as exc:
        return _err(getattr(exc, "status", 400), str(exc))


# ------------------------------------------------- 课堂事件 / 作业上报
@router.get("/teacher/event-options")
async def teacher_event_options(request: Request):
    """课堂事件类型与作业状态字典（前端下拉用）。"""
    teacher, err = teacher_auth.teacher_or_error(request)
    if err:
        return err
    return _ok({"events": list(classroom.EVENT_TYPES),
                "homework_status": list(classroom.HOMEWORK_STATUS)})


@router.post("/teacher/classroom-event")
async def teacher_classroom_event(request: Request):
    """上报一条课堂事件：{class_id, subject, student_id, event_type, event_date, note}。"""
    teacher, err = teacher_auth.teacher_or_error(request)
    if err:
        return err
    body = await _json_body(request)
    try:
        item = classroom.add_event(
            teacher["userid"], body.get("class_id"), body.get("subject"),
            body.get("student_id"), body.get("event_type"),
            body.get("event_date"), body.get("note"))
    except classroom.ClassroomError as exc:
        return _err(getattr(exc, "status", 400), str(exc))
    db.audit({"user_id": teacher["userid"], "post_id": "-", "agent_id": "teacher",
              "level": "L1"}, "classroom.event", "ok",
             "%s:%s" % (item["class_id"], item["student_id"]),
             "%s %s %s" % (item["event_date"], item["subject"], item["label"]))
    return _ok(item)


@router.post("/teacher/homework")
async def teacher_homework(request: Request):
    """登记作业状态：{class_id, subject, homework_date, rows:[{student_id,status,note}]}。"""
    teacher, err = teacher_auth.teacher_or_error(request)
    if err:
        return err
    body = await _json_body(request)
    try:
        result = classroom.save_homework(
            teacher["userid"], body.get("class_id"), body.get("subject"),
            body.get("rows"), body.get("homework_date"))
    except classroom.ClassroomError as exc:
        return _err(getattr(exc, "status", 400), str(exc))
    db.audit({"user_id": teacher["userid"], "post_id": "-", "agent_id": "teacher",
              "level": "L1"}, "homework.record", "ok",
             "%s:%s" % (result["class_id"], result["homework_date"]),
             "%s · %d 条" % (result["subject"], result["saved"]))
    return _ok(result)


@router.get("/teacher/events")
async def teacher_events(request: Request):
    """本人任教科目的课堂事件与作业记录（按日期倒序）。"""
    teacher, err = teacher_auth.teacher_or_error(request)
    if err:
        return err
    class_id = str(request.query_params.get("class_id") or "")
    subject = str(request.query_params.get("subject") or "")
    if not exam_scores.can_teach(teacher["userid"], class_id, subject):
        return _err(403, "只能查看本人任教班级与科目")
    try:
        classroom.ensure_schema()
        events = classroom.list_events(
            class_id, subject,
            request.query_params.get("date_from") or "",
            request.query_params.get("date_to") or "", limit=20)
        homeworks = classroom.list_homework(
            class_id, subject,
            request.query_params.get("date_from") or "",
            request.query_params.get("date_to") or "", limit=20)
    except classroom.ClassroomError as exc:
        return _err(getattr(exc, "status", 400), str(exc))
    return _ok({"class_id": class_id, "subject": subject,
                "events": events, "homework": homeworks,
                "options": {"events": list(classroom.EVENT_TYPES),
                            "homework_status": list(classroom.HOMEWORK_STATUS)}})


# ---------------------------------------------------------------- 课堂事件 · 读取
@router.get("/teacher/classroom-event/{event_id}")
async def teacher_classroom_event_get(event_id: int, request: Request):
    """读取一条事件详情（供编辑表单预填）。"""
    teacher, err = teacher_auth.teacher_or_error(request)
    if err: return err
    try:
        return _ok(classroom.get_event(teacher["userid"], event_id))
    except classroom.ClassroomError as exc:
        return _err(getattr(exc, "status", 400), str(exc))


# ---------------------------------------------------------------- 课堂事件 · 编辑
@router.put("/teacher/classroom-event/{event_id}")
async def teacher_classroom_event_update(event_id: int, request: Request):
    body = await _json_body(request)
    teacher, err = teacher_auth.teacher_or_error(request)
    if err: return err
    try:
        result = classroom.update_event(
            teacher["userid"], event_id,
            event_type=body.get("event_type"),
            event_date=body.get("event_date"),
            note=body.get("note"))
        return _ok({"events": result})
    except classroom.ClassroomError as exc:
        return _err(getattr(exc, "status", 400), str(exc))


# ---------------------------------------------------------------- 课堂事件 · 删除
@router.delete("/teacher/classroom-event/{event_id}")
async def teacher_classroom_event_delete(event_id: int, request: Request):
    teacher, err = teacher_auth.teacher_or_error(request)
    if err: return err
    try:
        classroom.delete_event(teacher["userid"], event_id)
        return _ok({"deleted": event_id})
    except classroom.ClassroomError as exc:
        return _err(getattr(exc, "status", 400), str(exc))


# ---------------------------------------------------------------- 我的课表
@router.get("/teacher/my-schedule")
async def teacher_my_schedule(request: Request):
    """任课教师本人的周课表（聚合多教学班）。

    返回结构严格对齐教务处周视课程表：weekdays + periods + slots，
    每个 slot 额外带 class_id / class_name（教师本人字段）。
    """
    teacher, err = teacher_auth.teacher_or_error(request)
    if err:
        return err
    userid = teacher["userid"]
    term = str(request.query_params.get("term") or
               timetable.current_term())

    # 节次配置：与教务处同源
    periods = timetable.list_periods(term)

    # 该教师所有教学班 slot（含 class_name 关联）
    try:
        rows = db.q(
            "SELECT s.class_id, c.name AS class_name, s.weekday, s.period, "
            "s.subject, s.room FROM timetable_slots s "
            "LEFT JOIN classes c ON c.class_id = s.class_id "
            "WHERE s.teacher_user_id=? AND s.term=? AND s.subject<>'' "
            "ORDER BY s.weekday, s.period",
            (userid, term))
    except Exception:
        rows = []

    slots = [{
        "weekday": r["weekday"],
        "period": r["period"],
        "subject": r["subject"],
        "class_id": r["class_id"],
        "class_name": r["class_name"] or r["class_id"],
        "room": r["room"] or "",
    } for r in rows]

    return _ok({
        "teacher": teacher,
        "term": term,
        "weekdays": list(timetable.WEEKDAYS),
        "periods": periods,
        "slots": slots,
    })

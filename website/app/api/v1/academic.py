# -*- coding: utf-8 -*-
"""教务处工作台 · JSON 接口层：课程表 / 任教绑定 / 校级考试 / 成绩录入 / 成绩分析。

口径：
- 全部端点经 app.services.academic_auth 服务端鉴权（教务处账号或 active 管理员），
  绝不信客户端传入的身份；
- 只做分数统计，不排名、不输出名次，导出文件同样不含姓名与名次；
- 业务校验与写库全部落在 tasks.domain.academic（timetable / exams / analysis），
  本层只做参数透传、异常映射与展示字段补全。
"""

import io
import os
import sqlite3
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse
from openpyxl import Workbook
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.cell.text import InlineFont
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape, portrait
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

from app.services import academic_auth
from tasks.domain.academic import analysis, exams, timetable
from tasks.shared import db

router = APIRouter()

XLSX_MEDIA = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
HEAD_FILL = PatternFill("solid", fgColor="E8EEF7")

# 领域层异常统一映射：status 为业务异常自带的状态码
DOMAIN_ERRORS = (exams.ExamError, timetable.TimetableError)

# 常规选科：库里没有数据时前端下拉也要有候选
DEFAULT_SUBJECTS = ("语文", "数学", "英语", "计算机基础", "体育", "德育", "专业课")


def _ok(data):
    return {"code": 0, "message": "", "data": data}


def _err(status, message):
    return JSONResponse({"code": status, "message": message, "data": None},
                        status_code=status)


async def _body(request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    return body if isinstance(body, dict) else {}


def _query(request: Request, key: str, default: str = "") -> str:
    return str(request.query_params.get(key) or default).strip()


def _optional(body, key):
    """更新接口用：字段缺省传 None（不改），显式传空串仍按传入值处理。"""
    return body.get(key) if key in body else None


def _status_options():
    return [{"v": k, "t": v} for k, v in exams.STATUS.items()]


def _period_kinds():
    """节次类型字典（早自习 / 正课 / 午休 / 晚自习 / 其他），供前端渲染标签。"""
    return [{"v": k, "t": v} for k, v in timetable.KINDS.items()]


def _sibling_terms(term: str):
    """学期候选：当前 / 上一 / 下一（由 YYYY-YYYY-N 推导）。"""
    parts = str(term or "").split("-")
    if len(parts) != 3:
        return [term]
    try:
        start, end, half = int(parts[0]), int(parts[1]), int(parts[2])
    except ValueError:
        return [term]
    if half == 1:
        prev = "%d-%d-2" % (start - 1, start)
        nxt = "%d-%d-2" % (start, end)
    else:
        prev = "%d-%d-1" % (start, end)
        nxt = "%d-%d-1" % (end, end + 1)
    return [term, prev, nxt]


def _class_label(class_id):
    row = db.q("SELECT name FROM classes WHERE class_id=?", (str(class_id),), one=True)
    return str((row or {}).get("name") or "")


def _class_name(plan, class_id):
    for item in plan.get("classes") or []:
        if item["class_id"] == class_id:
            return item.get("name") or ""
    return _class_label(class_id)


def _xlsx(workbook, filename):
    buf = io.BytesIO()
    workbook.save(buf)
    headers = {"Content-Disposition": "attachment; filename*=UTF-8''%s" % quote(filename)}
    return StreamingResponse(io.BytesIO(buf.getvalue()), media_type=XLSX_MEDIA,
                             headers=headers)


def _sheet_head(ws, headers, widths):
    ws.append(headers)
    for index, width in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(index)].width = width
    for cell in ws[1]:
        cell.fill = HEAD_FILL
    ws.freeze_panes = "A2"


def _val(value):
    return "" if value is None else value


# ---------------------------------------------------------------- 概览与字典
@router.get("/academic/overview")
async def academic_overview(request: Request):
    """教务处首页概览：班级数 / 任教绑定数 / 本学期考试数 / 最近一次考试。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    data = exams.overview()
    data["term"] = timetable.current_term()
    data["status_options"] = _status_options()
    return _ok(data)


@router.get("/academic/classes")
async def academic_classes(request: Request):
    """全校在用班级（班级 / 课程表 / 考试范围内的下拉候选）。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    return _ok({"items": exams.classes()})


@router.get("/academic/teachers")
async def academic_teachers(request: Request):
    """可排课的教师名单。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    return _ok({"items": exams.teachers()})


@router.get("/academic/subjects")
async def academic_subjects(request: Request):
    """科目候选：考试科目 ∪ 现有任教科目 ∪ 常规选科（去重排序）。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    seen = set(DEFAULT_SUBJECTS)
    for sql in ("SELECT DISTINCT subject FROM exam_plan_subjects",
                "SELECT DISTINCT subject FROM teaching_assignments WHERE status='active'"):
        try:
            rows = db.q(sql)
        except sqlite3.Error:
            continue
        for row in rows:
            subject = str(row.get("subject") or "").strip()
            if subject:
                seen.add(subject)
    return _ok({"items": sorted(seen)})


@router.get("/academic/rooms")
async def academic_rooms(request: Request):
    """教室候选：从 class_course_configs + timetable_slots 聚合 distinct 教室。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    seen = set()
    for sql in ("SELECT DISTINCT room FROM class_course_configs",
                "SELECT DISTINCT room FROM timetable_slots"):
        try:
            rows = db.q(sql)
        except sqlite3.Error:
            continue
        for row in rows:
            room = str(row.get("room") or "").strip()
            if room and len(room) <= 40:
                seen.add(room)
    return _ok({"items": sorted(seen)})


# ---------------------------------------------------------------- 班级课程表
@router.get("/academic/timetable")
async def academic_timetable(request: Request):
    """某班某学期课表：节次配置 + 星期表头 + 已排格位。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    term = _query(request, "term") or timetable.current_term()
    class_id = _query(request, "class_id")
    if not class_id:
        items = exams.classes()
        class_id = items[0]["class_id"] if items else ""
    return _ok({"class_id": class_id,
                "term": term,
                "terms": _sibling_terms(term),
                "weekdays": list(timetable.WEEKDAYS),
                "periods": timetable.list_periods(term),
                "period_kinds": _period_kinds(),
                "slots": timetable.list_slots(class_id, term)})


@router.post("/academic/timetable/save")
async def academic_timetable_save(request: Request):
    """批量保存格位：{class_id, term, rows:[{weekday,period,subject,teacher_user_id,room}]}。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    try:
        result = timetable.save_slots(body.get("class_id"), body.get("term"),
                                      body.get("rows") or [])
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok({"saved": result["saved"], "removed": result["removed"]})


@router.post("/academic/timetable/clear")
async def academic_timetable_clear(request: Request):
    """清空某班某学期课表：{class_id, term}。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    try:
        removed = timetable.clear_slots(body.get("class_id"), body.get("term"))
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok({"removed": int(removed or 0)})


# ---------------------------------------------------------------- 上课时间表（节次配置）
@router.get("/academic/periods")
async def academic_periods(request: Request):
    """某学期上课时间表：首次读取自动写入默认作息。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    term = _query(request, "term") or timetable.current_term()
    return _ok({"term": term, "items": timetable.list_periods(term),
                "kinds": _period_kinds()})


@router.post("/academic/periods/save")
async def academic_periods_save(request: Request):
    """保存上课时间表：{term, items:[{label,start,end,kind,is_teaching}]}，顺序即节次顺序。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    term = str(body.get("term") or "").strip() or timetable.current_term()
    try:
        result = timetable.save_periods(term, body.get("items") or [])
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok(result)


@router.post("/academic/periods/reset")
async def academic_periods_reset(request: Request):
    """恢复某学期默认作息：{term}。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    term = str(body.get("term") or "").strip() or timetable.current_term()
    try:
        items = timetable.reset_periods(term)
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok({"term": term, "items": items})


# ---------------------------------------------------------------- 任教绑定
@router.get("/academic/assignments")
async def academic_assignments(request: Request):
    """任教绑定清单（status='active'），可按班级过滤。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    class_id = _query(request, "class_id")
    sql = ("SELECT id, user_id, class_id, subject, source, status "
           "FROM teaching_assignments WHERE status='active'")
    args = []
    if class_id:
        sql += " AND class_id=?"
        args.append(class_id)
    sql += " ORDER BY class_id, subject, user_id"
    try:
        rows = db.q(sql, tuple(args))
    except sqlite3.Error:
        rows = []
    names = {}
    classes = {}
    items = []
    for row in rows:
        user_id = str(row.get("user_id") or "")
        if user_id not in names:
            names[user_id] = timetable.teacher_name(user_id)
        if row["class_id"] not in classes:
            classes[row["class_id"]] = _class_label(row["class_id"])
        items.append({"id": row["id"], "user_id": user_id,
                      "teacher_name": names[user_id],
                      "class_id": row["class_id"],
                      "class_name": classes[row["class_id"]],
                      "subject": row["subject"], "source": row["source"],
                      "status": row["status"]})
    return _ok({"items": items})


@router.post("/academic/assignments/save")
async def academic_assignment_save(request: Request):
    """登记任课绑定：{user_id, class_id, subject}（同三元组重复登记即复活）。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    user_id = str(body.get("user_id") or "").strip()
    class_id = str(body.get("class_id") or "").strip()
    subject = str(body.get("subject") or "").strip()
    if not user_id or not class_id or not subject:
        return _err(400, "请选择教师、班级与科目")
    if len(subject) > 20:
        return _err(400, "科目名称不能超过 20 字")
    cls = db.q("SELECT name FROM classes WHERE class_id=?", (class_id,), one=True)
    if not cls:
        return _err(400, "班级不存在：%s" % class_id)
    try:
        db.exec_("INSERT INTO teaching_assignments(user_id,class_id,subject,source,"
                 "status,created_at) VALUES(?,?,?,'教务处课表','active',?) "
                 "ON CONFLICT(user_id,class_id,subject) DO UPDATE SET "
                 "source='教务处课表', status='active'",
                 (user_id, class_id, subject, db.now()))
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    row = db.q("SELECT id, source, status FROM teaching_assignments WHERE user_id=? "
               "AND class_id=? AND subject=?",
               (user_id, class_id, subject), one=True) or {}
    return _ok({"saved": True,
                "item": {"id": row.get("id"), "user_id": user_id,
                         "teacher_name": timetable.teacher_name(user_id),
                         "class_id": class_id,
                         "class_name": str(cls.get("name") or ""),
                         "subject": subject,
                         "source": row.get("source") or "教务处课表",
                         "status": row.get("status") or "active"}})


@router.post("/academic/assignments/remove")
async def academic_assignment_remove(request: Request):
    """解除任课绑定：{user_id, class_id, subject}（置 removed，不物理删除）。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    user_id = str(body.get("user_id") or "").strip()
    class_id = str(body.get("class_id") or "").strip()
    subject = str(body.get("subject") or "").strip()
    conn = db.connect()
    try:
        cur = conn.execute("UPDATE teaching_assignments SET status='removed' "
                           "WHERE user_id=? AND class_id=? AND subject=?",
                           (user_id, class_id, subject))
        conn.commit()
        removed = int(cur.rowcount or 0) > 0
    finally:
        conn.close()
    return _ok({"removed": removed})


# ---------------------------------------------------------------- 考试计划
@router.get("/academic/exams")
async def academic_exams(request: Request):
    """考试计划清单（可按学期 / 状态过滤），附状态字典。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    term = _query(request, "term")
    status = _query(request, "status")
    raw_limit = _query(request, "limit")
    try:
        limit = int(raw_limit) if raw_limit else 100
    except ValueError:
        return _err(400, "limit 必须是数字")
    limit = max(1, min(500, limit))
    return _ok({"items": exams.list_plans(term, status, limit),
                "status_options": _status_options()})


@router.get("/academic/exams/{plan_id}")
async def academic_exam_detail(plan_id: str, request: Request):
    """考试详情：科目、适用班级、各班录入进度。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    try:
        plan = exams.get_plan(plan_id)
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok(plan)


@router.post("/academic/exams/create")
async def academic_exam_create(request: Request):
    """新建考试计划：{name, term, grade, exam_date, subjects:[{subject,full_score}], note}。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    try:
        plan = exams.create_plan(body.get("name"), body.get("term"), body.get("grade"),
                                 body.get("exam_date"), body.get("subjects"),
                                 body.get("note") or "", userid)
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok({"plan": plan})


@router.post("/academic/exams/update")
async def academic_exam_update(request: Request):
    """更新考试计划：{id, name?, term?, grade?, exam_date?, note?, subjects?}。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    plan_id = str(body.get("id") or "").strip()
    if not plan_id:
        return _err(400, "缺少考试标识")
    try:
        plan = exams.update_plan(plan_id,
                                 name=_optional(body, "name"),
                                 term=_optional(body, "term"),
                                 grade=_optional(body, "grade"),
                                 exam_date=_optional(body, "exam_date"),
                                 note=_optional(body, "note"),
                                 subjects=_optional(body, "subjects"))
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok({"plan": plan})


@router.post("/academic/exams/status")
async def academic_exam_status(request: Request):
    """流转考试状态：{id, status}（草稿 / 进行中 / 已发布 / 已归档）。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    plan_id = str(body.get("id") or "").strip()
    if not plan_id:
        return _err(400, "缺少考试标识")
    try:
        plan = exams.set_status(plan_id, body.get("status"), userid)
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok({"plan": plan})


# ---------------------------------------------------------------- 成绩录入
@router.get("/academic/scores")
async def academic_scores(request: Request):
    """读取某班该考试已录成绩（可按科目过滤）。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    plan_id = _query(request, "plan_id")
    if not plan_id:
        return _err(400, "缺少考试标识 plan_id")
    subject = _query(request, "subject")
    try:
        plan = exams.get_plan(plan_id)
        class_id = _query(request, "class_id")
        if not class_id and plan["classes"]:
            class_id = plan["classes"][0]["class_id"]
        items = exams.scores(plan["id"], class_id, subject)
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok({"items": items,
                "plan": {"id": plan["id"], "name": plan["name"], "term": plan["term"],
                         "exam_date": plan["exam_date"], "status": plan["status"],
                         "status_label": plan["status_label"],
                         "class_id": class_id,
                         "class_name": _class_name(plan, class_id)},
                "subjects": plan["subjects"]})


@router.post("/academic/scores/save")
async def academic_scores_save(request: Request):
    """代录成绩：{plan_id, class_id, subject, rows:[{student_id, score}]}（幂等覆盖）。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    try:
        result = exams.save_scores(body.get("plan_id"), body.get("class_id"),
                                   body.get("subject"), body.get("rows") or [], userid)
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok(result)


# ---------------------------------------------------------------- 成绩分析
def _plan_and_class(request: Request):
    """解析 plan_id / class_id（班级缺省取该考试适用班级第一个）。"""
    plan_id = _query(request, "plan_id")
    if not plan_id:
        raise exams.InvalidInput("缺少考试标识 plan_id")
    plan = exams.get_plan(plan_id)
    class_id = _query(request, "class_id")
    if not class_id and plan["classes"]:
        class_id = plan["classes"][0]["class_id"]
    return plan, class_id


@router.get("/academic/analysis")
async def academic_analysis(request: Request):
    """考试分析汇总：各科统计 + 总分 + 分布 + 散点（均不含名次）。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    subject = _query(request, "subject")
    try:
        plan, class_id = _plan_and_class(request)
        data = analysis.summary(plan["id"], class_id, subject)
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok(data)


@router.get("/academic/analysis/export")
async def academic_analysis_export(request: Request):
    """导出成绩分析 xlsx（成绩统计 / 分数分布 / 学生明细，不含姓名与名次）。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    subject = _query(request, "subject")
    try:
        plan, class_id = _plan_and_class(request)
        data = analysis.summary(plan["id"], class_id, subject)
        rows = exams.scores(plan["id"], class_id)
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))

    workbook = Workbook()
    # Sheet1 成绩统计：逐科一行 + 末行总分
    ws = workbook.active
    ws.title = "成绩统计"
    _sheet_head(ws, ["科目", "满分", "参考人数", "平均分", "最高分", "最低分",
                     "标准差", "及格率(%)"],
                [16, 10, 12, 10, 10, 10, 10, 12])
    for item in data.get("subjects") or []:
        ws.append([item["subject"], _val(item["full_score"]), _val(item["count"]),
                   _val(item["avg"]), _val(item["max"]), _val(item["min"]),
                   _val(item["stddev"]), _val(item["pass_rate"])])
    total = data.get("total") or {}
    ws.append(["总分", _val(total.get("total_full")),
               _val(total.get("total_participants")), _val(total.get("avg")),
               _val(total.get("max")), _val(total.get("min")),
               _val(total.get("stddev")), _val(total.get("pass_rate"))])

    # Sheet2 分数分布
    ws2 = workbook.create_sheet("分数分布")
    _sheet_head(ws2, ["区间", "人数"], [18, 10])
    for item in (data.get("distribution") or {}).get("items") or []:
        ws2.append([item["label"], item["count"]])

    # Sheet3 学生明细：只含全科有分的学生，序号脱敏、无姓名无名次
    ws3 = workbook.create_sheet("学生明细")
    names = [s["subject"] for s in (plan.get("subjects") or [])]
    _sheet_head(ws3, ["序号"] + names + ["总分"], [8] + [12] * len(names) + [10])
    per = {}
    order = {}
    for row in rows:
        student_id = str(row["student_id"])
        per.setdefault(student_id, {})[row["subject"]] = row["score"]
        order.setdefault(student_id, str(row.get("student_no") or student_id))
    complete = [sid for sid, scores in per.items()
                if names and all(name in scores for name in names)]
    complete.sort(key=lambda sid: (order.get(sid, sid), sid))
    for index, student_id in enumerate(complete, 1):
        scores = per[student_id]
        ws3.append(["#%d" % index] + [_val(scores[name]) for name in names] +
                   [round(sum(scores[name] for name in names), 1)])

    class_name = data["class"]["name"] or class_id
    return _xlsx(workbook, "成绩分析_%s_%s.xlsx" % (plan["name"], class_name))


# ---------------------------------------------------------------- 课程表字体 & 导出

PDF_FONT = "TCJK"
_PDF_FONT_READY = False

_FONT_CANDIDATES = [
    os.environ.get("TC_PDF_FONT") or "",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    r"C:\Windows\Fonts\msyh.ttc",
    "/System/Library/Fonts/PingFang.ttc",
]


def _pdf_font():
    global _PDF_FONT_READY
    if _PDF_FONT_READY:
        return PDF_FONT
    for path in _FONT_CANDIDATES:
        if not path or not Path(path).exists():
            continue
        try:
            if path.lower().endswith(".ttc"):
                pdfmetrics.registerFont(TTFont(PDF_FONT, path, subfontIndex=0))
            else:
                pdfmetrics.registerFont(TTFont(PDF_FONT, path))
            _PDF_FONT_READY = True
            return PDF_FONT
        except Exception:
            continue
    _PDF_FONT_READY = True
    return "Helvetica"


def _collect_timetable(class_id, term):
    """聚合课程表完整视图数据：班名 / 星期 / 节次 / 格位 / 作息。"""
    class_name = _class_label(class_id) or str(class_id)
    periods = timetable.teaching_periods(term)
    slots = timetable.list_slots(class_id, term)
    grid = {}
    for s in slots:
        grid[(int(s["weekday"]), int(s["period"]))] = s
    weekdays = timetable.WEEKDAYS
    return {
        "class_id": class_id,
        "class_name": class_name,
        "term": term,
        "weekdays": weekdays,
        "periods": periods,
        "grid": grid,
    }



# ============ 共用数据网格构建（供 xlsx / pdf 共用） ============
def _classify_period(p):
    """推断 period 属于上午/下午/晚上哪个分类。

    后端 kind 字段可能不准（例如 period=11/12 实际是晚自习但 kind='class'），
    所以这里结合 kind + label 关键字 + 时间兜底推断。
    返回: 'morning' | 'afternoon' | 'evening'
    """
    kind = p.get("kind") or ""
    label = p.get("label") or ""
    start = p.get("start") or ""

    if kind == "morning_study" or "早自习" in label:
        return "morning"
    if kind == "evening_study" or "晚自习" in label:
        return "evening"
    # 兜底：按开始时间推断
    if start:
        try:
            h = int(start.split(":")[0])
            if h < 12:
                return "morning"
            elif h < 17:
                return "afternoon"
            else:
                return "evening"
        except ValueError:
            pass
    # 最后的兜底：按 period 编号
    per = int(p.get("period") or 0)
    if per <= 5: return "morning"
    if per <= 9: return "afternoon"
    return "evening"


def _build_timetable_data_grid(data):
    """从 periods + grid 字典构建 13 行 × 10 列模板数据。

    返回 dict: {
      "rows": list[list],        # 13 行 × 10 列
      "category_ranges": [(3,7),(8,10),(11,13)],   # A 列合并区间（1-based）
    }
    课程数据格式：学科\n教师（两行，无教室）。
    """
    periods = data.get("periods") or []

    # 为每个 period 注入推断后的分类
    for p in periods:
        p["_cat"] = _classify_period(p)

    # 排序：先按分类优先级（上午 0 < 下午 1 < 晚上 2），再按 period 编号
    sorted_p = sorted(periods, key=lambda p: (
        0 if p["_cat"] == "morning"
        else 1 if p["_cat"] == "afternoon"
        else 2,
        int(p.get("period", 0) or 0)))

    # 按分类分桶（用推断后的 _cat 而不是 kind）
    bucket = {"morning": [], "afternoon": [], "evening": []}
    for p in sorted_p:
        bucket[p["_cat"]].append(p)

    # SLOT_DEFS 不变，但 slot_period 改为按分桶取
    def slot_period(cat, idx):
        """cat: 'morning'/'afternoon'/'evening', idx: 1-based 索引"""
        arr = bucket.get(cat, [])
        return arr[idx - 1] if 1 <= idx <= len(arr) else None

    def fmt_time(p):
        if not p: return ""
        s = p.get("start") or ""
        e = p.get("end") or ""
        return ("%s至%s" % (s, e)) if s and e else ""

    SLOT_DEFS = [
        # (模板行号, 分类标签, 推断分类, 分类内序号)
        (3,  "上\n午", "morning",   1),
        (4,  None,     "morning",   2),
        (5,  None,     "morning",   3),
        (6,  None,     "morning",   4),
        (7,  None,     "morning",   5),
        (8,  "下\n午", "afternoon", 1),
        (9,  None,     "afternoon", 2),
        (10, None,     "afternoon", 3),
        (11, "晚\n上", "evening",   1),
        (12, None,     "evening",   2),
        (13, None,     "evening",   3),
    ]

    grid = data.get("grid") or {}
    rows = [[""] * 10 for _ in range(13)]

    # Row 0: 标题
    rows[0][0] = "%s 班 课  程  表" % (data.get("class_name") or "")
    # Row 1: 表头
    rows[1][0] = "节次"
    rows[1][1] = ""
    rows[1][2] = "时间"
    for i, hd in enumerate(["周一", "周二", "周三", "周四", "周五", "周六", "周日"]):
        rows[1][3 + i] = hd
    # Row 2-12: 数据（所有 11 行都填 C 列时间）
    for row_no, cat_label, cat, slot_idx in SLOT_DEFS:
        ri = row_no - 1
        p = slot_period(cat, slot_idx)
        if cat_label is not None:
            rows[ri][0] = cat_label
        rows[ri][1] = str(p.get("label") or "") if p else ""
        rows[ri][2] = fmt_time(p)   # 所有行都填时间！不再只给 morning_study
        for wd_idx in range(7):
            slot = grid.get((wd_idx + 1, int((p or {}).get("period", 0) or 0))) if p else None
            if slot:
                sub = slot.get("subject") or ""
                tea = slot.get("teacher_name") or ""
                rows[ri][3 + wd_idx] = sub + ("\n" + tea if tea else "")
            else:
                rows[ri][3 + wd_idx] = ""

    return {
        "rows": rows,
        "category_ranges": [(3, 7), (8, 10), (11, 13)],
    }


# ============ Excel 导出 ============
def _timetable_xlsx(data):
    gd = _build_timetable_data_grid(data)
    rows = gd["rows"]

    wb = Workbook()
    ws = wb.active
    ws.title = "班级课程表"

    thin = Side(style="thin", color="000000")
    all_border = Border(left=thin, right=thin, top=thin, bottom=thin)
    center_wrap = Alignment(horizontal="center", vertical="center", wrap_text=True)
    center_nowrap = Alignment(horizontal="center", vertical="center")

    title_font = Font(name="微软雅黑", size=18, bold=True)
    head_font  = Font(name="微软雅黑", size=14, bold=True)
    cat_font   = Font(name="微软雅黑", size=11, bold=True)
    label_font = Font(name="微软雅黑", size=11, bold=True)
    time_font  = Font(name="Calibri", size=11)

    # RichText 内联字体：学科 14pt bold + 教师 11pt normal
    # 换行放在学科 run 末尾 → openpyxl 自动加 xml:space="preserve" → Excel/WPS 才认换行
    _subj_run = InlineFont(rFont="宋体", sz=14, b=True,  color="FF000000")
    _tea_run  = InlineFont(rFont="宋体", sz=11, b=False, color="FF444444")

    def _build_course_rich(raw):
        """'学科\\n教师' → CellRichText（2 runs：学科 bold +\\n / 教师 normal）。"""
        if not raw:
            return ""
        parts = raw.split("\n", 1)
        subj = parts[0]
        tea  = parts[1] if len(parts) > 1 else ""
        if tea:
            return CellRichText(
                TextBlock(_subj_run, subj + "\n"),
                TextBlock(_tea_run,  tea),
            )
        return CellRichText(TextBlock(_subj_run, subj))

    for ri in range(13):
        for ci in range(10):
            cell = ws.cell(ri + 1, ci + 1)
            cell.alignment = center_wrap
            cell.border = all_border

            if ri == 0:
                cell.value = rows[ri][ci]
                cell.font = title_font
                cell.border = Border()
            elif ri == 1:
                cell.value = rows[ri][ci]
                cell.font = head_font
                cell.alignment = center_nowrap
            elif ri in (2, 7, 10) and ci == 0:
                cell.value = rows[ri][ci]
                cell.font = cat_font
            elif ci == 1 and rows[ri][1]:
                cell.value = rows[ri][ci]
                cell.font = label_font
                cell.alignment = center_nowrap
            elif ci == 2 and rows[ri][2]:
                cell.value = rows[ri][ci]
                cell.font = time_font
            elif ci >= 3:
                cell.value = _build_course_rich(rows[ri][ci])
                cell.alignment = center_wrap
            else:
                cell.value = rows[ri][ci]

    ws.merge_cells("A1:J1")
    ws.merge_cells("A2:B2")
    ws.merge_cells("A3:A7")
    ws.merge_cells("A8:A10")
    ws.merge_cells("A11:A13")

    widths = {
        # openpyxl 列宽与 Excel 显示有固定偏移：Excel显示 = openpyxl - 0.64
        # 目标显示 5 字符 → openpyxl 设 5.64；目标 12 字符 → openpyxl 设 12.64
        "A": 5.64, "B": 12.64, "C": 12.64,
        "D": 12.64, "E": 12.64, "F": 12.64, "G": 12.64, "H": 12.64, "I": 12.64,
        "J": 12.64,
    }
    for col, w in widths.items():
        ws.column_dimensions[col].width = w

    # 用户指定: 所有行高 77磅
    for r in range(1, 14):
        ws.row_dimensions[r].height = 77

    # A4 纵向页面设置（与 PDF/打印一致）
    ws.page_setup.orientation = "portrait"
    ws.page_setup.paperSize = 9  # A4
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 1

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# ============ PDF 导出（用 reportlab.platypus Table + TableStyle 结构化） ============
def _timetable_pdf(data):
    gd = _build_timetable_data_grid(data)
    rows = gd["rows"]

    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Table, TableStyle

    # ===== 统一字体（wqy-zenhei，bold 靠 <b> 标签模拟）=====
    FN = _pdf_font_cjk()   # "WQY" 或 fallback

    buf = io.BytesIO()
    # 用户指定: A4 纵向 portrait
    doc = SimpleDocTemplate(buf, pagesize=portrait(A4),
                            leftMargin=10*mm, rightMargin=10*mm,
                            topMargin=10*mm,  bottomMargin=10*mm,
                            title="%s 课程表" % (data.get("class_name") or ""))

    page_w_pt, page_h_pt = portrait(A4)
    usable_w = page_w_pt - doc.leftMargin - doc.rightMargin

    # ===== 列宽 — 与 Excel 导出完全一致（用修正后的 openpyxl width 值）=====
    # Excel width → pt: 1 unit = 7px @ 96DPI = 7*72/96 = 5.25pt
    # openpyxl 偏移: 目标字符数 → openpyxl = 字符数 + 0.64
    EXCEL_UNIT_PT = 7 * 72 / 96  # 5.25
    a_w = 5.64 * EXCEL_UNIT_PT   # 目标5字符 → openpyxl 5.64 → 29.61pt
    o_w = 12.64 * EXCEL_UNIT_PT  # 目标12字符 → openpyxl 12.64 → 66.36pt
    raw_cols = [a_w] + [o_w] * 9  # 10列

    # 表格原始宽 > A4 可用 → 按高度缩放适配
    orig_w = sum(raw_cols)       # 593.25pt
    row_h = 77                   # 用户指定: 所有行 77pt
    orig_h = row_h * 13          # 1001pt
    usable_h = page_h_pt - doc.topMargin - doc.bottomMargin  # 785pt
    # 按高度缩放（表格高超出 A4）
    scale = min(usable_w / orig_w, usable_h / orig_h)
    col_widths = [c * scale for c in raw_cols]
    row_heights = [row_h * scale] * 13

    print(f"[timetable_pdf] page={page_w_pt:.1f}×{page_h_pt:.1f}pt "
          f"orig_w={orig_w:.1f} orig_h={orig_h:.1f} "
          f"usable={usable_w:.1f}×{usable_h:.1f} "
          f"scale={scale:.4f} "
          f"final_total_w={sum(col_widths):.1f} final_total_h={sum(row_heights):.1f}")

    # ===== 样式：字体风格统一靠字号和 <b> 控制 =====
    S_TITLE = ParagraphStyle(
        name="title", fontName=FN, fontSize=18, leading=22, alignment=1)
    S_HEAD  = ParagraphStyle(
        name="head",  fontName=FN, fontSize=14, leading=18, alignment=1)
    S_CAT   = ParagraphStyle(
        name="cat",   fontName=FN, fontSize=11, leading=14, alignment=1)
    S_LBL   = ParagraphStyle(
        name="lbl",   fontName=FN, fontSize=11, leading=14, alignment=1)
    S_TIME  = ParagraphStyle(
        name="time",  fontName=FN, fontSize=11, leading=14, alignment=1)

    def _xml_escape(s):
        return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    def make_course(raw):
        """课程格：学科 14pt bold + 教师 11pt normal #444。"""
        if not raw:
            return ""
        parts = raw.split("\n", 1)
        subj = parts[0]
        tea  = parts[1] if len(parts) > 1 else ""
        if tea:
            html = (f"<b><font size='14'>{_xml_escape(subj)}</font></b><br/>"
                    f"<font size='11' color='#444444'>{_xml_escape(tea)}</font>")
        else:
            html = f"<b><font size='14'>{_xml_escape(subj)}</font></b>"
        return Paragraph(html, ParagraphStyle(
            name="course", fontName=FN, fontSize=14, leading=18, alignment=1))

    # ===== 构建 Table 数据 =====
    table_data = []
    for ri, row in enumerate(rows):
        tr = []
        for ci, cell in enumerate(row):
            if ri == 0 and ci == 0:
                tr.append(Paragraph(
                    f"<b><font size='18'>{_xml_escape(cell)}</font></b>", S_TITLE))
            elif ri == 0:
                tr.append("")
            elif ri == 1:
                tr.append(Paragraph(
                    f"<b><font size='14'>{_xml_escape(cell)}</font></b>", S_HEAD) if cell else "")
            elif ri in (2, 7, 10) and ci == 0 and cell:
                tr.append(Paragraph(
                    f"<b><font size='11'>{_xml_escape(cell).replace(chr(10), '<br/>')}</font></b>", S_CAT))
            elif ci == 1 and cell:
                tr.append(Paragraph(
                    f"<b><font size='11'>{_xml_escape(cell)}</font></b>", S_LBL))
            elif ci == 2 and cell:
                # 时间 normal 非粗体
                tr.append(Paragraph(
                    f"<font size='11'>{_xml_escape(cell)}</font>", S_TIME))
            elif ci >= 3:
                tr.append(make_course(cell))
            else:
                tr.append("")
        table_data.append(tr)

    # ===== Table =====
    t = Table(table_data, colWidths=col_widths, rowHeights=row_heights, repeatRows=0)

    # ===== TableStyle =====
    style_cmds = [
        ("GRID",  (0, 0), (9, 12), 0.4, colors.black),
        ("SPAN",  (0, 0), (9, 0)),           # 标题 A1:J1
        ("SPAN",  (0, 1), (1, 1)),           # 节次 A2:B2
        ("SPAN",  (0, 2), (0, 6)),           # 上午 A3:A7
        ("SPAN",  (0, 7), (0, 9)),           # 下午 A8:A10
        ("SPAN",  (0, 10),(0, 12)),          # 晚上 A11:A13
        ("VALIGN",(0, 1), (9, 12), "MIDDLE"),
        ("ALIGN", (0, 0), (9, 12), "CENTER"),
    ]
    t.setStyle(TableStyle(style_cmds))

    doc.build([t])
    return buf.getvalue()


# ============ 字体注册 ============
# Linux 上 reportlab 只支持 TrueType 轮廓字体。
# Noto CJK OPentype TTC 是 CFF 轮廓 → reportlab TTFont 不支持。
# 可用 TrueType 中文字体只剩 wqy-zenhei.ttc（文泉驿正黑）。
# 统一注册为单一字体名 "WQY"，bold/normal 靠 reportlab faux bold（<b> 标签）区分。

def _pdf_font_cjk():
    """注册 TrueType CJK 字体，返回注册名。"""
    global _WQY_REG
    if globals().get("_WQY_REG"):
        return globals()["_WQY_REG"]
    # 搜索顺序：wqy-zenhei（TrueType）> droid fallback > lxgw 文楷 > Windows 雅黑/宋体
    for path, idx in [
        ("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", 0),
        ("/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf", None),
        ("/usr/share/fonts/truetype/lxgw-wenkai/LXGWWenKai-Regular.ttf", None),
        (r"C:\Windows\Fonts\msyh.ttc", 0),
        (r"C:\Windows\Fonts\simsun.ttc", 0),
    ]:
        if not Path(path).exists():
            continue
        try:
            if path.endswith(".ttc"):
                pdfmetrics.registerFont(TTFont("WQY", path, subfontIndex=idx))
            else:
                pdfmetrics.registerFont(TTFont("WQY", path))
            globals()["_WQY_REG"] = "WQY"
            return "WQY"
        except Exception:
            continue
    globals()["_WQY_REG"] = "Helvetica"
    return "Helvetica"

# 兼容旧引用
def _pdf_font():
    return _pdf_font_cjk()
def _pdf_font_songti():
    return _pdf_font_cjk()

def _pdf_response(data_bytes, filename):
    headers = {"Content-Disposition": "attachment; filename*=UTF-8''%s" % quote(filename)}
    return StreamingResponse(io.BytesIO(data_bytes),
                             media_type="application/pdf", headers=headers)


# ---------------------------------------------------------------- 班级课程配置

@router.get("/academic/course-configs")
async def academic_course_configs(request: Request):
    """读取某班全部科目基础配置（供课程配置页与排课界面智能回填）。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    class_id = _query(request, "class_id")
    if not class_id:
        return _err(400, "请选择班级")
    return _ok({"items": timetable.list_course_configs(class_id)})


@router.post("/academic/course-configs/save")
async def academic_course_configs_save(request: Request):
    """批量保存班级科目配置：{class_id, rows:[{subject, teacher_user_id, room}]}。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    try:
        result = timetable.save_course_configs(body.get("class_id"), body.get("rows") or [])
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok(result)


@router.post("/academic/course-configs/remove")
async def academic_course_configs_remove(request: Request):
    """删除某班某科目配置：{class_id, subject}。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    removed = timetable.remove_course_config(body.get("class_id"), body.get("subject"))
    return _ok({"removed": removed})


# ---------------------------------------------------------------- 课程表导出

@router.get("/academic/timetable/export-xlsx")
async def academic_timetable_export_xlsx(request: Request):
    """导出课程表为 Excel。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    term = _query(request, "term") or timetable.current_term()
    class_id = _query(request, "class_id")
    if not class_id:
        return _err(400, "请选择班级")
    data = _collect_timetable(class_id, term)
    filename = "课程表_%s_%s.xlsx" % (data["class_name"], term)
    buf = io.BytesIO(_timetable_xlsx(data))
    headers = {"Content-Disposition": "attachment; filename*=UTF-8''%s" % quote(filename)}
    return StreamingResponse(buf, media_type=XLSX_MEDIA, headers=headers)


@router.get("/academic/timetable/export-pdf")
async def academic_timetable_export_pdf(request: Request):
    """导出课程表为 PDF。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    term = _query(request, "term") or timetable.current_term()
    class_id = _query(request, "class_id")
    if not class_id:
        return _err(400, "请选择班级")
    data = _collect_timetable(class_id, term)
    filename = "课程表_%s_%s.pdf" % (data["class_name"], term)
    return _pdf_response(_timetable_pdf(data), filename)


# ---------------------------------------------------------------- 专业课程配置

@router.get("/academic/major/profile")
async def academic_major_profile(request: Request):
    """完整专业配置（5 个分类 + 每类已有科目）。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    return _ok({
        "categories": timetable.get_major_profile(),
        "all_subjects": timetable.list_all_major_subjects(),
    })


@router.post("/academic/major/subject/add")
async def academic_major_subject_add(request: Request):
    """在某专业分类下新增科目。{category_id, subject}。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    try:
        added = timetable.add_major_subject(
            body.get("category_id"), body.get("subject"))
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok({"added": added})


@router.post("/academic/major/subject/remove")
async def academic_major_subject_remove(request: Request):
    """删除一个专业科目。{subject_id}。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    removed = timetable.remove_major_subject(body.get("subject_id"))
    return _ok({"removed": removed})


@router.post("/academic/major/category/add")
async def academic_major_category_add(request: Request):
    """新增专业分类。{name} — 自动生成 id，重复名称报错。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    try:
        cat = timetable.add_major_category(body.get("name"))
    except DOMAIN_ERRORS as exc:
        return _err(getattr(exc, "status", 400) or 400, str(exc))
    return _ok({"category": cat})


@router.post("/academic/major/category/remove")
async def academic_major_category_remove(request: Request):
    """删除专业分类（级联删除其下所有科目）。{category_id}。"""
    userid, err = academic_auth.academic_or_401(request)
    if err:
        return err
    body = await _body(request)
    removed = timetable.remove_major_category(body.get("category_id"))
    return _ok({"removed": removed})

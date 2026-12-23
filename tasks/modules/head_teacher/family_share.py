# -*- coding: utf-8 -*-
"""班主任 · 家校协同（向本班学生家长分享 / 成绩查看申请确认）。

口径：
- 班主任只能对「本班学生」发布分享；类别限在校表现 / 学习 / 生活 / 考试 / 通知提醒。
- 发布即进入该学生的家长可见列表（家长须持学生生成的登录码登录后可见）。
- 成绩查看：家长提出申请 → 班主任确认转达 → 学生本人同意后才授权，班主任不代替学生同意。
- 不写分数、排名、原始作答；分享正文由班主任如实填写，无数据不臆造。
"""

from tasks.domain.collaboration import family_share
from tasks.shared import db


class FamilyForbidden(Exception):
    """非本班 / 越权：接口层映射 403。"""


def _student_in_class(class_id, student_id):
    return db.q("SELECT student_id, name FROM students WHERE class_id=? AND student_id=?",
                (str(class_id), str(student_id)), one=True)


def publish(actor, class_id, student_id, category, title, content="", days=None):
    """班主任向本班学生发布一条家校分享。"""
    student = _student_in_class(class_id, student_id)
    if not student:
        raise FamilyForbidden("学生不在本班")
    actor = str(actor or "").strip()
    teacher = db.q("SELECT name FROM school_accounts WHERE userid=?", (actor,), one=True)
    name = (teacher["name"] if teacher else "") or "班主任"
    return family_share.add_item(class_id, student_id, "head_teacher", actor, name,
                                 category, title, content, days)


def list_items(actor, class_id, student_id="", category=""):
    """本班已发布分享（可按学生 / 类别筛选）；仅返回本班范围。"""
    sql = ("SELECT * FROM family_share_items WHERE class_id=? AND issuer_role='head_teacher'")
    args = [str(class_id)]
    if student_id:
        sql += " AND student_id=?"
        args.append(str(student_id))
    if category:
        sql += " AND category=?"
        args.append(str(category))
    sql += " ORDER BY created_at DESC LIMIT 200"
    rows = db.q(sql, tuple(args))
    return [{"id": r["id"], "student_id": r["student_id"],
             "category": r["category"],
             "category_label": family_share.CATEGORIES.get(r["category"], r["category"]),
             "title": r["title"], "content": r["content"], "status": r["status"],
             "issuer_name": r["issuer_name"], "created_at": r["created_at"],
             "expires_at": r["expires_at"] or ""} for r in rows]


def revoke(actor, item_id):
    row = db.q("SELECT * FROM family_share_items WHERE id=?", (str(item_id),), one=True)
    if not row or row["issuer_role"] != "head_teacher":
        raise family_share.NotFound("分享不存在")
    if str(row["issuer_id"]) != str(actor or ""):
        raise FamilyForbidden("只能撤回自己发布的分享")
    return family_share.revoke_item(item_id, "head_teacher", issuer_id=actor)


def score_requests(actor, class_id, status=""):
    """本班家长的查看成绩申请（待确认优先）。"""
    rows = family_share.list_score_requests(class_id=class_id, status=status or None)
    result = []
    for row in rows:
        student = db.q("SELECT name FROM students WHERE class_id=? AND student_id=?",
                       (str(class_id), str(row.get("student_id"))), one=True)
        row = dict(row)
        row["student_masked"] = (student["name"][0] + "*") if student and student["name"] else "学生*"
        result.append(row)
    return {"items": result}


def decide_score_request(actor, request_id, approve, note=""):
    row = family_share.get_score_request(request_id)
    if not row:
        raise family_share.NotFound("申请不存在")
    return family_share.teacher_decide(request_id, bool(approve), actor, note)

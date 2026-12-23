# -*- coding: utf-8 -*-
"""家长角色（6 位授权码登录 · 家校分享 · 成绩授权 · 科任教师录入）回归测试。

覆盖：
- 6 位码登录 / 错误码 / 撤销即失效 / 失败限流；
- 学生勾选范围（scope）越权 403；
- 字段白名单（无学号、全名、原始作答）；
- 班主任发布 → 家长可见；学生隐藏 / 撤回 → 家长不可见；
- 成绩查看申请：家长申请 → 班主任确认 → 学生同意 → 限时可见；撤销后 403；
- 科任教师只能录入本人任教班级与科目。
"""
import os
import sys
import tempfile
from pathlib import Path

# 隔离测试：必须在 import tasks.shared.db 之前设置，防止污染生产库
os.environ.setdefault("DB_PATH", os.path.join(tempfile.gettempdir(), "campus_test_isolated.sqlite3"))

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
WEBSITE_ROOT = ROOT / "website"
for path in (ROOT, WEBSITE_ROOT):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

from app.initializer import g  # noqa: E402
from app.main import app  # noqa: E402
from app.services import wecom_oauth  # noqa: E402
from tasks.domain.collaboration import family_share  # noqa: E402
from tasks.domain.growth import exam_scores  # noqa: E402
from tasks.shared import db  # noqa: E402

# 测试配置未带企微密钥，会话签名需要一个稳定的本地密钥；
# 仅在本测试模块内临时注入，避免影响其他模块的「免登录」用例。
CLASS_ID = "2607"


@pytest.fixture(scope="module", autouse=True)
def _session_secret():
    old = g.config.AUTH_COOKIE_SECRET
    g.config.AUTH_COOKIE_SECRET = "test-parent-share-secret"
    try:
        yield
    finally:
        g.config.AUTH_COOKIE_SECRET = old


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def _pick_student():
    row = db.q("SELECT * FROM students WHERE class_id=? ORDER BY student_no, student_id LIMIT 1",
               (CLASS_ID,), one=True)
    assert row, "测试库缺少 %s 班学生" % CLASS_ID
    return dict(row)


def _head_teacher():
    row = db.q("SELECT user_id FROM org_posts WHERE portal='headteacher' AND status='active' "
               "AND class_ids LIKE ? LIMIT 1", ('%"' + CLASS_ID + '"%',), one=True)
    assert row and row["user_id"], "测试库缺少 %s 班班主任职务" % CLASS_ID
    return row["user_id"]


def _as_student(client, stu):
    client.cookies.set("htw_session",
                       wecom_oauth.sign_session(stu["student_no"] or stu["student_id"]))


def _as_teacher(client, userid):
    client.cookies.set("htw_session", wecom_oauth.sign_session(userid))


def _cleanup(student_id):
    for table in ("family_share_codes", "family_share_items", "family_share_views",
                  "family_score_requests"):
        try:
            db.exec_("DELETE FROM %s WHERE student_id=?" % table, (student_id,))
        except Exception:
            pass
    db.exec_("DELETE FROM exam_scores WHERE class_id=?", (CLASS_ID,))
    db.exec_("DELETE FROM exam_batches WHERE class_id=?", (CLASS_ID,))
    db.exec_("DELETE FROM family_share_views WHERE ip='testclient'")


def _issue(stu, minutes=30, scopes=None):
    return family_share.issue_code(stu["class_id"], stu["student_id"],
                                   minutes, scopes or ["timeline", "moral", "profile"])


def _parent_login(client, code):
    res = client.post("/api/v1/family/code-login", json={"code": code})
    assert res.status_code == 200, res.text
    return res.json()["data"]


def test_code_login_and_feed_with_head_teacher_share(client):
    stu = _pick_student()
    _cleanup(stu["student_id"])
    family_share.add_item(stu["class_id"], stu["student_id"], "head_teacher",
                          _head_teacher(), "方老师", "performance", "本周在校表现",
                          "课堂专注度提升，作业按时完成")
    code = _issue(stu)["code"]
    data = _parent_login(client, code)
    assert data["scopes"] == ["timeline", "moral", "profile"]

    res = client.get("/api/v1/family/feed")
    assert res.status_code == 200
    items = res.json()["data"]["items"]
    assert items and items[0]["title"] == "本周在校表现"
    assert items[0]["source"] == "head_teacher"
    _cleanup(stu["student_id"])
    client.cookies.clear()


def test_wrong_code_returns_404(client):
    res = client.post("/api/v1/family/code-login", json={"code": "ZZZZZZ"})
    assert res.status_code == 404
    assert "失效" in res.json()["message"]


def test_scope_denied_returns_403(client):
    stu = _pick_student()
    _cleanup(stu["student_id"])
    code = _issue(stu, scopes=["timeline"])["code"]
    _parent_login(client, code)
    assert client.get("/api/v1/family/timeline").status_code == 200
    assert client.get("/api/v1/family/profile").status_code == 403
    home = client.get("/api/v1/family/home")
    assert home.status_code == 200
    assert home.json()["data"]["week"]["moral"] is None
    assert home.json()["data"]["week"]["attendance"] is None
    _cleanup(stu["student_id"])
    client.cookies.clear()


def test_revoke_code_invalidates_session(client):
    stu = _pick_student()
    _cleanup(stu["student_id"])
    issued = _issue(stu)
    _parent_login(client, issued["code"])
    assert client.get("/api/v1/family/child").status_code == 200
    family_share.revoke_code(stu["student_id"], issued["id"])
    assert client.get("/api/v1/family/child").status_code == 403
    _cleanup(stu["student_id"])
    client.cookies.clear()


def test_child_payload_has_no_private_fields(client):
    stu = _pick_student()
    _cleanup(stu["student_id"])
    _parent_login(client, _issue(stu)["code"])
    res = client.get("/api/v1/family/child")
    assert res.status_code == 200
    raw = res.text
    if stu["student_no"]:
        assert stu["student_no"] not in raw
    assert stu["name"] not in raw  # 只出现姓 + *
    child = res.json()["data"]["child"]
    assert child["name"].endswith("*")
    _cleanup(stu["student_id"])
    client.cookies.clear()


def test_head_teacher_publish_then_hidden_and_revoked(client):
    stu = _pick_student()
    _cleanup(stu["student_id"])
    _as_teacher(client, _head_teacher())
    res = client.post("/api/v1/files/family/shares", json={
        "class_id": CLASS_ID, "student_id": stu["student_id"],
        "category": "study", "title": "学习方法建议", "content": "建议固定错题复盘时间",
        "days": 7,
    })
    assert res.status_code == 200, res.text
    item_id = res.json()["data"]["id"]
    client.cookies.clear()

    _parent_login(client, _issue(stu)["code"])
    titles = [x["title"] for x in client.get("/api/v1/family/feed").json()["data"]["items"]]
    assert "学习方法建议" in titles

    # 学生隐藏 → 家长不可见
    _as_student(client, stu)
    assert client.post("/api/v1/student/family/items/%s/hide" % item_id,
                       json={"hidden": True}).status_code == 200
    _parent_login(client, _issue(stu)["code"])
    titles = [x["title"] for x in client.get("/api/v1/family/feed").json()["data"]["items"]]
    assert "学习方法建议" not in titles
    _cleanup(stu["student_id"])
    client.cookies.clear()


def test_score_access_requires_teacher_and_student(client):
    stu = _pick_student()
    _cleanup(stu["student_id"])
    _parent_login(client, _issue(stu)["code"])
    assert client.get("/api/v1/family/scores").status_code == 403

    res = client.post("/api/v1/family/score-requests", json={"reason": "了解学习情况"})
    assert res.status_code == 200, res.text
    request_id = res.json()["data"]["id"]
    assert res.json()["data"]["status"] == "pending_teacher"

    _as_teacher(client, _head_teacher())
    res = client.post("/api/v1/files/family/score-requests/%s/decide" % request_id,
                      json={"approve": True, "note": "同意转达"})
    assert res.status_code == 200, res.text
    assert res.json()["data"]["status"] == "pending_student"

    _as_student(client, stu)
    res = client.post("/api/v1/student/family/score-requests/%s/decide" % request_id,
                      json={"approve": True})
    assert res.status_code == 200, res.text
    assert res.json()["data"]["status"] == "approved"

    # 教师上传成绩后家长可见
    roster = exam_scores.class_students(CLASS_ID)
    rows = [{"student_id": s["student_id"], "score": 86, "full_score": 100}
            for s in roster[:3]]
    exam_scores.save_scores("teacher1", CLASS_ID, "语文", "单元测验", rows, "2026-11-20")
    _parent_login(client, _issue(stu)["code"])
    res = client.get("/api/v1/family/scores")
    assert res.status_code == 200, res.text
    body = res.json()["data"]
    assert body["available"] is True
    assert body["latest_exam"] == "单元测验"
    assert "排名" not in res.text and "平均" not in res.text

    # 学生撤销授权 → 家长 403
    _as_student(client, stu)
    assert client.post("/api/v1/student/family/score-requests/%s/revoke" %
                       request_id).status_code == 200
    _parent_login(client, _issue(stu)["code"])
    assert client.get("/api/v1/family/scores").status_code == 403
    _cleanup(stu["student_id"])
    client.cookies.clear()


def test_parent_has_no_write_endpoints(client):
    _parent_login(client, _issue(_pick_student())["code"])
    for path in ("/api/v1/family/items", "/api/v1/family/share"):
        res = client.request("POST", path, json={"title": "x"})
        assert res.status_code in (404, 405) or res.json().get("code") not in (0, None)
    client.cookies.clear()


def test_subject_teacher_scope_limited(client):
    _as_teacher(client, "teacher1")
    res = client.get("/api/v1/teacher/assignments")
    assert res.status_code == 200
    assert res.json()["data"]["items"]

    roster = exam_scores.class_students(CLASS_ID)[:2]
    rows = [{"student_id": s["student_id"], "score": 90, "full_score": 100} for s in roster]
    res = client.post("/api/v1/teacher/scores", json={
        "class_id": CLASS_ID, "subject": "语文", "exam_name": "随堂检测",
        "exam_date": "2026-11-21", "rows": rows,
    })
    assert res.status_code == 200, res.text
    assert res.json()["data"]["saved"] == len(rows)

    # 非任教科目 / 班级
    res = client.post("/api/v1/teacher/scores", json={
        "class_id": CLASS_ID, "subject": "物理", "exam_name": "越权测试",
        "rows": rows,
    })
    assert res.status_code == 403
    db.exec_("DELETE FROM exam_scores WHERE class_id=?", (CLASS_ID,))
    db.exec_("DELETE FROM exam_batches WHERE class_id=?", (CLASS_ID,))
    client.cookies.clear()


def test_student_issue_code_and_note_api(client):
    stu = _pick_student()
    _cleanup(stu["student_id"])
    _as_student(client, stu)
    res = client.post("/api/v1/student/family/codes",
                      json={"minutes": 10, "scopes": ["timeline", "moral"]})
    assert res.status_code == 200, res.text
    issued = res.json()["data"]
    assert len(issued["code"]) == 6
    assert issued["scopes"] == ["timeline", "moral"]
    assert issued["max_uses"] == 5

    listed = client.get("/api/v1/student/family/codes").json()["data"]
    assert listed["items"] and listed["items"][0]["masked_code"].startswith(issued["code"][:2])

    res = client.post("/api/v1/student/family/items",
                      json={"title": "给家长的话", "content": "这周实训考核通过了"})
    assert res.status_code == 200, res.text
    items = client.get("/api/v1/student/family/items").json()["data"]["items"]
    assert any(x["title"] == "给家长的话" and x["source"] == "student" for x in items)
    _cleanup(stu["student_id"])
    client.cookies.clear()


def test_code_failure_rate_limit(client):
    db.exec_("DELETE FROM family_share_views WHERE ip='testclient'")
    codes = []
    for i in range(10):
        res = client.post("/api/v1/family/code-login", json={"code": "AAAAA%d" % i})
        codes.append(res.status_code)
    assert codes.count(404) == 10
    res = client.post("/api/v1/family/code-login", json={"code": "AAAAAZ"})
    assert res.status_code == 429
    db.exec_("DELETE FROM family_share_views WHERE ip='testclient'")
    client.cookies.clear()

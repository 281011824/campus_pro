# -*- coding: utf-8 -*-
"""家长请假申请与班主任审批：提交、重复校验、审批、学生可见、越权。"""
import os
import sys
import tempfile
from datetime import date, timedelta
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
from tasks.shared import db  # noqa: E402

CLASS_ID = "2607"
DAY = date.today()
START = (DAY + timedelta(days=1)).isoformat()
END = (DAY + timedelta(days=2)).isoformat()


@pytest.fixture(scope="module", autouse=True)
def _session_secret():
    old = g.config.AUTH_COOKIE_SECRET
    g.config.AUTH_COOKIE_SECRET = "test-family-leave-secret"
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


def _cleanup(student_id):
    db.exec_("DELETE FROM leave_requests WHERE student_id=?", (student_id,))
    try:
        db.exec_("DELETE FROM family_share_codes WHERE student_id=?", (student_id,))
    except Exception:
        pass


def _parent_session(client, stu):
    client.cookies.clear()
    code = family_share.issue_code(stu["class_id"], stu["student_id"], 30,
                                   ["timeline", "moral"])["code"]
    res = client.post("/api/v1/family/code-login", json={"code": code})
    assert res.status_code == 200, res.text


@pytest.fixture(autouse=True)
def clean(client):
    stu = _pick_student()
    _cleanup(stu["student_id"])
    yield
    _cleanup(stu["student_id"])
    client.cookies.clear()


def _submit(client, **body):
    return client.post("/api/v1/family/leave", json=body)


def _body(**over):
    body = {"leave_type": "病假", "date_from": START, "date_to": END,
            "reason": "感冒发热，需在家休息"}
    body.update(over)
    return body


def test_parent_submit_and_list(client):
    stu = _pick_student()
    _parent_session(client, stu)
    res = _submit(client, **_body())
    assert res.status_code == 200, res.text
    item = res.json()["data"]
    assert item["status"] == "pending" and item["status_label"] == "待审批"
    assert item["student_name"] == stu["name"]
    assert item["days"] == 2

    listed = client.get("/api/v1/family/leaves")
    assert listed.status_code == 200, listed.text
    data = listed.json()["data"]
    assert any(x["id"] == item["id"] for x in data["items"])
    assert data["types"] == ["事假", "病假", "其他"]


def test_duplicate_and_invalid_submissions(client):
    stu = _pick_student()
    _parent_session(client, stu)
    assert _submit(client, **_body()).status_code == 200
    duplicate = _submit(client, **_body(reason="再次提交"))
    assert duplicate.status_code == 400
    assert "重复" in duplicate.json()["message"]

    too_long = _submit(client, **_body(
        date_from=START,
        date_to=(date.today() + timedelta(days=40)).isoformat()))
    assert too_long.status_code == 400

    reversed_range = _submit(client, **_body(date_from=END, date_to=START))
    assert reversed_range.status_code == 400

    bad_type = _submit(client, **_body(leave_type="长假"))
    assert bad_type.status_code == 400

    no_reason = _submit(client, **_body(reason="  "))
    assert no_reason.status_code == 400


def test_head_teacher_decide_and_student_visible(client):
    stu = _pick_student()
    _parent_session(client, stu)
    created = _submit(client, **_body()).json()["data"]
    head = _head_teacher()

    listed = client.get("/api/v1/leave/list?class_id=" + CLASS_ID,
                        headers={"X-Auth-User": head})
    assert listed.status_code == 200, listed.text
    data = listed.json()["data"]
    assert data["counts"]["pending"] == 1
    assert data["items"][0]["id"] == created["id"]

    decided = client.post("/api/v1/leave/decide",
                          json={"id": created["id"], "approve": True, "note": "同意，注意休息"},
                          headers={"X-Auth-User": head})
    assert decided.status_code == 200, decided.text
    item = decided.json()["data"]
    assert item["status"] == "approved" and item["decided_by"] == head
    assert item["decision_note"] == "同意，注意休息"

    again = client.post("/api/v1/leave/decide", json={"id": created["id"], "approve": False},
                        headers={"X-Auth-User": head})
    assert again.status_code == 400

    # 已通过后再提交同区间仍被拒绝
    retry = _submit(client, **_body())
    assert retry.status_code == 400

    # 学生本人可查看结果
    client.cookies.clear()
    client.cookies.set("htw_session",
                       wecom_oauth.sign_session(stu["student_no"] or stu["student_id"]))
    mine = client.get("/api/v1/student/leaves")
    assert mine.status_code == 200, mine.text
    rows = mine.json()["data"]["items"]
    assert rows and rows[0]["status"] == "approved"
    assert rows[0]["student_read"] == 1


def test_forbidden_for_other_teacher(client):
    stu = _pick_student()
    _parent_session(client, stu)
    created = _submit(client, **_body()).json()["data"]
    other = "teacher1"

    listed = client.get("/api/v1/leave/list?class_id=" + CLASS_ID,
                        headers={"X-Auth-User": other})
    assert listed.status_code == 403

    decided = client.post("/api/v1/leave/decide",
                          json={"id": created["id"], "approve": True},
                          headers={"X-Auth-User": other})
    assert decided.status_code == 403

    anonymous = client.get("/api/v1/leave/list?class_id=" + CLASS_ID)
    assert anonymous.status_code == 401

    missing = client.post("/api/v1/leave/decide", json={"id": "lv_none"},
                          headers={"X-Auth-User": _head_teacher()})
    assert missing.status_code == 404

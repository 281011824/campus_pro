# -*- coding: utf-8 -*-
"""测评画像回流成长档案：授权可见、未授权空态、越班 403。"""
import json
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
from tasks.shared import db  # noqa: E402

CLASS_ID = "2607"
TERM = "2026-2027-1"


@pytest.fixture(scope="module", autouse=True)
def _session_secret():
    old = g.config.AUTH_COOKIE_SECRET
    g.config.AUTH_COOKIE_SECRET = "test-portrait-secret"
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


def _seed_profile(stu):
    radar = {
        "self:自我认知": 82,
        "career:职业倾向": 64,
        "social:人际协作": 75,
        "study:学习能力": 70,
        "life:生活自理": 88,
    }
    tags = [{"type": "strength", "dim": "life:生活自理", "score": 88},
            {"type": "develop", "dim": "career:职业倾向", "score": 64}]
    db.exec_("DELETE FROM profiles WHERE student_id=?", (stu["student_id"],))
    db.exec_(
        "INSERT INTO profiles(class_id,student_id,term,radar_json,tags_json,advice_json,"
        "created_at) VALUES(?,?,?,?,?,?,?)",
        (CLASS_ID, stu["student_id"], TERM, json.dumps(radar, ensure_ascii=False),
         json.dumps(tags, ensure_ascii=False), "[]", db.now()))


def _cleanup(stu):
    for table in ("profiles", "portrait_grants"):
        try:
            db.exec_("DELETE FROM %s WHERE student_id=?" % table, (stu["student_id"],))
        except Exception:
            pass


@pytest.fixture(autouse=True)
def clean(client):
    stu = _pick_student()
    _cleanup(stu)
    _seed_profile(stu)
    yield
    _cleanup(stu)
    client.cookies.clear()


def _as_student(client, stu):
    client.cookies.clear()
    client.cookies.set("htw_session",
                       wecom_oauth.sign_session(stu["student_no"] or stu["student_id"]))


def _portrait(client, user, student_id=None, class_id=CLASS_ID):
    return client.get("/api/v1/growth/portrait",
                      params={"class_id": class_id,
                              "student_id": student_id or _pick_student()["student_id"]},
                      headers={"X-Auth-User": user})


def test_default_unauthorized_and_grant_flow(client):
    stu = _pick_student()
    head = _head_teacher()

    before = _portrait(client, head)
    assert before.status_code == 200, before.text
    data = before.json()["data"]
    assert data["granted"] is False and data["available"] is False
    assert data["latest"] is None

    _as_student(client, stu)
    granted = client.post("/api/v1/student/privacy/portrait", json={"granted": True})
    assert granted.status_code == 200, granted.text
    assert granted.json()["data"]["granted"] is True
    status = client.get("/api/v1/student/privacy/portrait").json()["data"]
    assert status["granted"] is True

    client.cookies.clear()
    after = _portrait(client, head)
    assert after.status_code == 200, after.text
    data = after.json()["data"]
    assert data["available"] is True and data["granted"] is True
    latest = data["latest"]
    assert len(latest["dimensions"]) == 5
    assert {x["name"] for x in latest["dimensions"]} == {
        "自我认知", "职业倾向", "人际协作", "学习能力", "生活自理"}
    assert all(0 <= x["value"] <= 100 for x in latest["dimensions"])
    assert {x["label"] for x in latest["tags"]} == {"优势", "待发展"}
    # 不含总分与排名
    text = json.dumps(data, ensure_ascii=False)
    assert "rank" not in text and "排名" not in text and "total" not in text


def test_student_can_revoke(client):
    stu = _pick_student()
    head = _head_teacher()
    _as_student(client, stu)
    client.post("/api/v1/student/privacy/portrait", json={"granted": True})
    client.post("/api/v1/student/privacy/portrait", json={"granted": False})
    client.cookies.clear()
    data = _portrait(client, head).json()["data"]
    assert data["granted"] is False and data["available"] is False


def test_forbidden_cross_class_and_anonymous(client):
    stu = _pick_student()
    other = "teacher1"
    assert _portrait(client, other).status_code == 403

    anonymous = client.get("/api/v1/growth/portrait",
                           params={"class_id": CLASS_ID, "student_id": stu["student_id"]})
    assert anonymous.status_code == 401

    missing = _portrait(client, _head_teacher(), student_id="S999")
    assert missing.status_code == 404

    no_params = client.get("/api/v1/growth/portrait", headers={"X-Auth-User": _head_teacher()})
    assert no_params.status_code == 400

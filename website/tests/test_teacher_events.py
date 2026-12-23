# -*- coding: utf-8 -*-
"""任课教师课堂事件 / 作业上报：越权、幂等与班主任汇总口径。"""
import os
import sys
import tempfile
from datetime import date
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

from app.main import app  # noqa: E402
from tasks.shared import db  # noqa: E402

TEACHER = "teacher1"          # 任教 2607 / 2611 语文
HEAD = "Tiao"                 # 2607 班主任，兼 2607 数学
CLASS_ID = "2607"
MARK = "pytest-teacher-event"
DAY = date.today().isoformat()


def _students(class_id=CLASS_ID):
    rows = db.q("SELECT student_id FROM students WHERE class_id=? ORDER BY student_id LIMIT 3",
                (class_id,))
    return [r["student_id"] for r in rows]


def _purge():
    for table in ("classroom_events", "homework_records"):
        try:
            db.exec_("DELETE FROM %s WHERE teacher_user_id=? AND note=?" % table,
                     (TEACHER, MARK))
        except Exception:
            pass


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(autouse=True)
def clean():
    _purge()
    yield
    _purge()


def _post(client, path, body, user=TEACHER):
    return client.post(path, json=body, headers={"X-Auth-User": user})


def _get(client, path, user=TEACHER):
    return client.get(path, headers={"X-Auth-User": user})


def _summary(client):
    res = _get(client, "/api/v1/learning/overview?class_id=" + CLASS_ID, user=HEAD)
    assert res.status_code == 200, res.text
    return res.json()["data"]["classroom"]


def test_options_and_page(client):
    res = _get(client, "/api/v1/teacher/event-options")
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    keys = [x["key"] for x in data["events"]]
    assert "late" in keys and "sleep" in keys
    assert [x["key"] for x in data["homework_status"]][0] == "missing"

    page = client.get("/api/teacher", headers={"X-Auth-User": TEACHER})
    assert page.status_code == 200
    assert "课堂事件上报" in page.text
    asset = client.get("/static/subject_teacher/app.js")
    assert asset.status_code == 200
    assert "classroom-event" in asset.text


def test_classroom_event_flow(client):
    sid = _students()[0]
    baseline = _summary(client)["classroom"]["count"]
    res = _post(client, "/api/v1/teacher/classroom-event", {
        "class_id": CLASS_ID, "subject": "语文", "student_id": sid,
        "event_type": "sleep", "event_date": DAY, "note": MARK,
    })
    assert res.status_code == 200, res.text
    item = res.json()["data"]
    assert item["label"] == "课堂睡觉" and item["event_date"] == DAY

    listing = _get(client, "/api/v1/teacher/events?class_id=%s&subject=语文" % CLASS_ID)
    assert listing.status_code == 200, listing.text
    events = listing.json()["data"]["events"]
    assert any(x["id"] == item["id"] and x["event_type"] == "sleep" for x in events)

    summary = _summary(client)
    assert summary["classroom"]["count"] == baseline + 1
    assert summary["classroom"]["students"] >= 1
    assert any(x["key"] == "sleep" for x in summary["classroom"]["by_type"])


def test_homework_upsert_and_summary(client):
    sids = _students()
    rows = [{"student_id": sids[0], "status": "missing", "note": MARK},
            {"student_id": sids[1], "status": "late", "note": MARK}]
    baseline = _summary(client)["homework"]
    res = _post(client, "/api/v1/teacher/homework", {
        "class_id": CLASS_ID, "subject": "语文", "homework_date": DAY,
        "rows": rows,
    })
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    assert data["saved"] == 2

    after = _summary(client)["homework"]
    assert after["missing"] == baseline["missing"] + 1
    assert after["late"] == baseline["late"] + 1

    # 同日同科重复登记：覆盖而不新增
    again = _post(client, "/api/v1/teacher/homework", {
        "class_id": CLASS_ID, "subject": "语文", "homework_date": DAY,
        "rows": [{"student_id": sids[0], "status": "submitted", "note": MARK}],
    })
    assert again.status_code == 200, again.text
    final = _summary(client)["homework"]
    assert final["missing"] == baseline["missing"]
    assert final["late"] == baseline["late"] + 1


def test_cross_class_forbidden(client):
    """teacher1 只任教语文；以数学科目上报 2607 属越权。"""
    sid = _students(CLASS_ID)[0]
    res = _post(client, "/api/v1/teacher/classroom-event", {
        "class_id": CLASS_ID, "subject": "数学", "student_id": sid,
        "event_type": "late", "event_date": DAY, "note": MARK,
    })
    assert res.status_code == 403
    assert res.json()["code"] == 403

    listing = _get(client, "/api/v1/teacher/events?class_id=%s&subject=数学" % CLASS_ID)
    assert listing.status_code == 403

    homework = _post(client, "/api/v1/teacher/homework", {
        "class_id": CLASS_ID, "subject": "数学", "homework_date": DAY,
        "rows": [{"student_id": sid, "status": "missing", "note": MARK}],
    })
    assert homework.status_code == 403

    anonymous = client.post("/api/v1/teacher/classroom-event", json={})
    assert anonymous.status_code == 401


def test_invalid_input(client):
    sid = _students(CLASS_ID)[0]
    bad_type = _post(client, "/api/v1/teacher/classroom-event", {
        "class_id": CLASS_ID, "subject": "语文", "student_id": sid,
        "event_type": "unknown", "event_date": DAY, "note": MARK,
    })
    assert bad_type.status_code == 400

    bad_student = _post(client, "/api/v1/teacher/classroom-event", {
        "class_id": CLASS_ID, "subject": "语文", "student_id": "S999",
        "event_type": "late", "event_date": DAY, "note": MARK,
    })
    assert bad_student.status_code == 400

    bad_date = _post(client, "/api/v1/teacher/classroom-event", {
        "class_id": CLASS_ID, "subject": "语文", "student_id": sid,
        "event_type": "late", "event_date": "2026/11/28", "note": MARK,
    })
    assert bad_date.status_code == 400

    empty_rows = _post(client, "/api/v1/teacher/homework", {
        "class_id": CLASS_ID, "subject": "语文", "homework_date": DAY, "rows": [],
    })
    assert empty_rows.status_code == 400


def test_learning_overview_is_class_guarded(client):
    """任课教师可上报，但不能越班读取班主任学情看板。"""
    res = _get(client, "/api/v1/learning/overview?class_id=" + CLASS_ID, user=TEACHER)
    assert res.status_code == 403


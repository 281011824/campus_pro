# -*- coding: utf-8 -*-
"""出勤统计（按月 / 按学期）与异常登记接口回归。"""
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

from app.main import app  # noqa: E402
from tasks.shared import db  # noqa: E402

CLASS_ID = "2607"
MONTH = "2031-03"


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def _head_teacher():
    row = db.q("SELECT user_id FROM org_posts WHERE portal='headteacher' AND status='active' "
               "AND class_ids LIKE ? LIMIT 1", ('%"' + CLASS_ID + '"%',), one=True)
    assert row and row["user_id"], "测试库缺少班主任职务"
    return row["user_id"]


def _students(n=3):
    rows = db.q("SELECT student_id, student_no, name FROM students WHERE class_id=? "
                "ORDER BY student_no, student_id LIMIT ?", (CLASS_ID, n))
    assert len(rows) >= n, "测试库学生不足"
    return [dict(r) for r in rows]


def _clear():
    db.exec_("DELETE FROM dom_attendance WHERE class_id=? AND date LIKE ?",
             (CLASS_ID, MONTH + "%"))


def _seed(rows):
    for date_text, sid, status in rows:
        db.exec_("INSERT OR REPLACE INTO dom_attendance"
                 "(ts,class_id,date,student_id,session_no,status,source) "
                 "VALUES(?,?,?,?,?,?,?)",
                 (db.now(), CLASS_ID, date_text, sid, 0, status, "单元测试"))


def test_month_overview_aggregates_three_issue_types(client):
    _clear()
    s = _students(3)
    _seed([
        (MONTH + "-02", s[0]["student_id"], "late_morning"),
        (MONTH + "-03", s[0]["student_id"], "late_noon"),
        (MONTH + "-04", s[0]["student_id"], "late_morning"),
        (MONTH + "-05", s[1]["student_id"], "absent"),
        (MONTH + "-06", s[2]["student_id"], "present"),
    ])
    res = client.get("/api/v1/attendance/overview", params={
        "class_id": CLASS_ID, "period": "month", "month": MONTH,
    }, headers={"X-Auth-User": _head_teacher()})
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    summary = data["summary"]
    assert summary["late_morning"] == 2
    assert summary["late_noon"] == 1
    assert summary["absent"] == 1
    assert summary["present"] == 1
    assert summary["issue_total"] == 4
    assert summary["rate"] == 80.0
    assert data["label"] == "2031 年 3 月"
    assert len(data["days"]) == 31
    students = data["students"]
    assert len(students) == 2
    assert students[0]["student_id"] == s[0]["student_id"]
    assert students[0]["issues"] == 3
    assert students[0]["late_morning"] == 2 and students[0]["late_noon"] == 1
    assert students[1]["absent"] == 1
    assert len(data["records"]) == 4
    assert {x["status"] for x in data["records"]} == {"late_morning", "late_noon", "absent"}
    _clear()


def test_term_overview_returns_monthly_buckets(client):
    _clear()
    s = _students(1)
    _seed([
        (MONTH + "-02", s[0]["student_id"], "late_morning"),
        ("2031-04-02", s[0]["student_id"], "absent"),
    ])
    res = client.get("/api/v1/attendance/overview", params={
        "class_id": CLASS_ID, "period": "term",
    }, headers={"X-Auth-User": _head_teacher()})
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    assert data["period"] == "term"
    assert "学期" in data["label"]
    # 学期视图为按月聚合（2031 年数据不在当前学期时也应结构完整、不报错）
    assert isinstance(data["monthly"], list)
    _clear()
    db.exec_("DELETE FROM dom_attendance WHERE class_id=? AND date LIKE ?",
             (CLASS_ID, "2031-04%"))


def test_mark_attendance_and_validation(client):
    _clear()
    s = _students(2)
    teacher = _head_teacher()
    res = client.post("/api/v1/attendance/mark", json={
        "class_id": CLASS_ID, "student_id": s[0]["student_id"],
        "date": MONTH + "-10", "status": "late_noon",
    }, headers={"X-Auth-User": teacher})
    assert res.status_code == 200, res.text
    assert res.json()["data"]["type_label"] == "午休后迟到"

    overview = client.get("/api/v1/attendance/overview", params={
        "class_id": CLASS_ID, "period": "month", "month": MONTH,
    }, headers={"X-Auth-User": teacher}).json()["data"]
    assert overview["summary"]["late_noon"] == 1
    assert overview["summary"]["issue_total"] == 1

    bad = client.post("/api/v1/attendance/mark", json={
        "class_id": CLASS_ID, "student_id": s[0]["student_id"],
        "date": MONTH + "-10", "status": "sick",
    }, headers={"X-Auth-User": teacher})
    assert bad.status_code == 400

    missing = client.post("/api/v1/attendance/mark", json={
        "class_id": CLASS_ID, "student_id": "S999999",
        "date": MONTH + "-10", "status": "absent",
    }, headers={"X-Auth-User": teacher})
    assert missing.status_code == 404
    _clear()


def test_other_class_forbidden(client):
    res = client.get("/api/v1/attendance/overview", params={
        "class_id": "9999", "period": "month",
    }, headers={"X-Auth-User": _head_teacher()})
    assert res.status_code == 403

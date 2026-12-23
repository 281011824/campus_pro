# -*- coding: utf-8 -*-
"""校领导只读聚合：范围 / 周期 / 越权回归。"""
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

LEADER = "wangxiao"
CLASS_ID = "2607"


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def _get(client, **params):
    return client.get("/api/v1/leader/overview", params=params,
                      headers={"X-Auth-User": LEADER})


def test_school_month_overview(client):
    res = _get(client, scope="school", period="month", month="2026-11")
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    assert data["scope"] == "school" and data["period"] == "month"
    assert data["range"] == {"start": "2026-11-01", "end": "2026-11-30"}
    kpi = data["kpi"]
    assert set(kpi) == {"attendance", "moral", "dorm", "leave", "score"}
    assert kpi["attendance"]["due"] >= 0
    # 出勤率口径：实到（含迟到）÷ 应到
    att = kpi["attendance"]
    if att["due"]:
        assert att["rate"] == round(att["attended"] * 100.0 / att["due"], 1)
    assert kpi["moral"]["net"] == kpi["moral"]["gain"] + kpi["moral"]["loss"]
    assert len(data["series"]) >= 28  # 整月逐日
    assert data["distribution"], "全校视图应有年级分布"
    assert all("attendance" in x and "moral_net" in x for x in data["distribution"])
    assert data["options"]["scopes"][0]["key"] == "school"
    assert data["viewer"]["userid"] == LEADER


def test_term_and_day_period(client):
    term = _get(client, scope="school", period="term")
    assert term.status_code == 200, term.text
    tdata = term.json()["data"]
    assert tdata["period"] == "term"
    assert "学期" in tdata["label"]
    # 学期视图按月聚合
    assert all(len(x["key"]) == 7 for x in tdata["series"])

    day = _get(client, scope="class", period="day", day="2026-11-20",
               class_id=CLASS_ID)
    assert day.status_code == 200, day.text
    ddata = day.json()["data"]
    assert ddata["range"]["start"] == ddata["range"]["end"] == "2026-11-20"
    assert ddata["label"].startswith("2026 年 11 月 20 日")


def test_grade_and_class_scope(client):
    grade_options = _get(client, scope="school", period="month").json()["data"]["options"]["grades"]
    assert grade_options, "看板应返回年级筛选项"
    res = _get(client, scope="grade", period="month", grade=grade_options[0])
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    assert data["scope_label"] == grade_options[0]
    # 年级视图按班级分布
    assert data["distribution"]
    assert all(x["key"] != grade_options[0] for x in data["distribution"])

    res = _get(client, scope="class", period="month", class_id=CLASS_ID)
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    assert data["scope"] == "class"
    assert data["totals"]["classes"] == 1
    assert data["distribution"][0]["key"] == CLASS_ID


def test_invalid_params(client):
    assert _get(client, scope="town", period="month").status_code == 400
    assert _get(client, scope="school", period="year").status_code == 400
    assert _get(client, scope="class", period="month").status_code == 400
    assert _get(client, scope="class", period="month", class_id="9999").status_code == 400
    assert _get(client, scope="grade", period="month", grade="不存在的年级").status_code == 400
    assert _get(client, scope="school", period="day", day="2026/11/20").status_code == 400


def test_forbidden_for_non_leader(client):
    teacher = client.get("/api/v1/leader/overview", params={"scope": "school"},
                         headers={"X-Auth-User": "teacher1"})
    assert teacher.status_code == 403
    assert teacher.json()["code"] == 403
    assert "data" not in teacher.json() or teacher.json().get("data") is None
    head_teacher = db.q("SELECT user_id FROM org_posts WHERE portal='headteacher' "
                        "AND status='active' AND class_ids LIKE ? LIMIT 1",
                        ('%"' + CLASS_ID + '"%',), one=True)
    if head_teacher:
        res = client.get("/api/v1/leader/overview", params={"scope": "school"},
                         headers={"X-Auth-User": head_teacher["user_id"]})
        assert res.status_code == 403, "班主任不能读取全校聚合"
    anonymous = client.get("/api/v1/leader/overview", params={"scope": "school"})
    assert anonymous.status_code == 401


def test_leader_page_and_static(client):
    page = client.get("/api/leader")
    assert page.status_code == 200
    assert "校领导数据看板" in page.text
    for asset in ("/static/leader/leader.css", "/static/leader/leader.js"):
        res = client.get(asset)
        assert res.status_code == 200, asset

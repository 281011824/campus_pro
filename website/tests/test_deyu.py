# -*- coding: utf-8 -*-
"""政教处学生名单 API 端到端测试（班级 / 学生新增 / 编辑 / 删除）。

每个用例使用隔离的临时 SQLite 库：monkeypatch db.DB_PATH 后通过
`with TestClient(app)` 触发 lifespan 建表与播种（admin/abcd1230）。
admin 为 active 管理员，可按 deyu_auth 放行进入政教处接口。
"""
import hashlib
from pathlib import Path
import sys

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
for path in (ROOT, ROOT / "website"):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))

from app.main import app  # noqa: E402
from app.initializer import g  # noqa: E402
from tasks.shared import db  # noqa: E402

ADMIN_USER = "admin"
ADMIN_PWD = "abcd1230"


@pytest.fixture
def client(tmp_path, monkeypatch):
    """隔离临时库 + 启用登录（auth_required=True）。"""
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "deyu_test.db")
    monkeypatch.setattr(g.config, "AUTH_COOKIE_SECRET", "deyu-test-secret")
    dummy = hashlib.sha256(b"dummy").hexdigest()
    monkeypatch.setattr(g.config, "LOCAL_LOGIN_USERS", f"__test_dummy__:{dummy}")
    with TestClient(app) as c:
        yield c


@pytest.fixture
def deyu_client(client):
    """已登录 admin 的客户端（active 管理员可进入政教处接口）。"""
    r = client.post("/api/v1/login", json={"username": ADMIN_USER, "password": ADMIN_PWD})
    assert r.status_code == 200, r.text
    return client


@pytest.fixture
def cls(client):
    """测试班级。"""
    r = client.post("/api/v1/deyu/classes/create",
                    json={"class_id": "3401", "name": "3401班", "grade": "2024"})
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _create_student(c, cls, name="学生甲", gender="男", **extra):
    body = {"class_id": cls["class_id"], "name": name, "gender": gender, **extra}
    r = c.post("/api/v1/deyu/students/create", json=body)
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _list(c, cls):
    return c.get("/api/v1/deyu/students", params={"class_id": cls["class_id"]}).json()["data"]["items"]


# ----------------------------------------------------------------- 编辑
def test_student_update_fields(deyu_client, cls):
    """编辑接口可改姓名/家长信息/床位/状态等明细，学号与 student_id 不变。"""
    s = _create_student(deyu_client, cls, name="学生甲", guardian_name="甲父",
                        guardian_phone="13800000001", dorm="301", bed_no="A1",
                        status="在读")
    before_sid, before_no = s["student_id"], s.get("student_no")
    r = deyu_client.post("/api/v1/deyu/students/update", json={
        "class_id": cls["class_id"], "student_id": before_sid,
        "name": "学生甲（改）", "gender": "女",
        "guardian_name": "甲母", "guardian_phone": "13800000002",
        "bed_no": "A2", "address": "京山市新址", "phone": "13900000000",
        "status": "休学",
    })
    assert r.status_code == 200, r.text
    assert r.json()["code"] == 0
    assert r.json()["data"]["name"] == "学生甲（改）"
    it = [x for x in _list(deyu_client, cls) if x["student_id"] == before_sid][0]
    assert it["name"] == "学生甲（改）"
    assert it["gender"] == "女"
    assert it["guardian_name"] == "甲母"
    assert it["guardian_phone"] == "13800000002"
    assert it["bed_no"] == "A2"
    assert it["status"] == "休学"
    assert it["student_id"] == before_sid
    assert it.get("student_no") == (before_no or "")


def test_student_update_missing_keys(deyu_client, cls):
    """缺 class_id / student_id 返回 400。"""
    r = deyu_client.post("/api/v1/deyu/students/update", json={"student_id": "X1"})
    assert r.status_code == 400 and "班级" in r.json()["error"]
    sid = _create_student(deyu_client, cls)["student_id"]
    r = deyu_client.post("/api/v1/deyu/students/update", json={"class_id": cls["class_id"]})
    assert r.status_code == 400 and "学生" in r.json()["error"]


def test_student_update_not_found(deyu_client, cls):
    """不存在的 student_id 返回 400。"""
    r = deyu_client.post("/api/v1/deyu/students/update", json={
        "class_id": cls["class_id"], "student_id": "NEX", "name": "甲",
    })
    assert r.status_code == 400
    assert "不存在" in r.json()["error"]


def test_student_update_rejects_empty_name_gender(deyu_client, cls):
    """姓名 / 性别为空返回 400。"""
    sid = _create_student(deyu_client, cls, name="学生甲", gender="男")["student_id"]
    r = deyu_client.post("/api/v1/deyu/students/update", json={"class_id": cls["class_id"],
                                                               "student_id": sid,
                                                               "name": "", "gender": "男"})
    assert r.status_code == 400 and "姓名" in r.json()["error"]
    r = deyu_client.post("/api/v1/deyu/students/update", json={"class_id": cls["class_id"],
                                                               "student_id": sid,
                                                               "name": "学生甲", "gender": ""})
    assert r.status_code == 400 and "性别" in r.json()["error"]


# ----------------------------------------------------------------- 寝室分配
def test_dorms_list_shape(deyu_client):
    """寝室列表返回带 label/occupied/remaining 的结构。"""
    r = deyu_client.get("/api/v1/deyu/dorms")
    assert r.status_code == 200
    items = r.json()["data"]
    assert isinstance(items, list)
    for d in items:
        assert d.get("id") is not None
        assert d.get("label")
        assert d["occupied"] >= 0
        assert d["remaining"] >= 0


def test_dorms_ensure_creates_missing(deyu_client):
    """未登记的 4 位房号按楼栋规则补登记；已登记幂等；性别按楼栋。"""
    r = deyu_client.post("/api/v1/deyu/dorms/ensure", json={"room_no": "3101"})
    assert r.status_code == 200 and r.json()["code"] == 0
    d1 = r.json()["data"]
    assert d1["room_no"] == "3101"
    assert d1["id"] is not None
    assert d1["gender"] == "男"          # 3 号楼男寝
    assert d1["building"] == "3号楼"
    r5 = deyu_client.post("/api/v1/deyu/dorms/ensure", json={"room_no": "5301"})
    assert r5.json()["data"]["gender"] == "女"   # 5 号楼女寝

    # 幂等：再次调用返回同一 id
    r2 = deyu_client.post("/api/v1/deyu/dorms/ensure", json={"room_no": "3101"})
    assert r2.json()["data"]["id"] == d1["id"]


def test_dorms_ensure_empty_room_no(deyu_client):
    """空房号返回 400。"""
    r = deyu_client.post("/api/v1/deyu/dorms/ensure", json={"room_no": ""})
    assert r.status_code == 400
    assert "不能为空" in r.json()["error"]


def test_dorms_ensure_then_assign(deyu_client, cls):
    """未登记寝室先 ensure 再 assign，可完成分配并回写学生 dorm。"""
    # 先确保 4 号楼 2 层 03 室（男寝）已登记
    r = deyu_client.post("/api/v1/deyu/dorms/ensure", json={"room_no": "4203",
                                                            "capacity": 6})
    assert r.status_code == 200
    dorm = r.json()["data"]
    assert dorm["room_no"] == "4203" and dorm["gender"] == "男"

    # 创建 2 名男生
    s1 = _create_student(deyu_client, cls, name="甲一", gender="男", bed_no="1号床")
    s2 = _create_student(deyu_client, cls, name="甲二", gender="男", bed_no="2号床")
    r = deyu_client.post("/api/v1/deyu/dorms/assign", json={
        "dorm_id": dorm["id"],
        "student_ids": [s1["student_id"], s2["student_id"]],
        "class_id": cls["class_id"],
    })
    assert r.status_code == 200 and r.json()["code"] == 0
    assert r.json()["data"]["assigned"] == 2
    it1 = [x for x in _list(deyu_client, cls) if x["student_id"] == s1["student_id"]][0]
    it2 = [x for x in _list(deyu_client, cls) if x["student_id"] == s2["student_id"]][0]
    assert it1["dorm"] == "4203"
    assert it2["dorm"] == "4203"

    # 移出寝室
    ru = deyu_client.post("/api/v1/deyu/dorms/unassign", json={
        "student_ids": [s1["student_id"]], "class_id": cls["class_id"]})
    assert ru.json()["data"]["cleared"] == 1
    it1 = [x for x in _list(deyu_client, cls) if x["student_id"] == s1["student_id"]][0]
    assert it1["dorm"] in ("", None)


def test_student_update_clears_optional_fields(deyu_client, cls):
    """空字符串清空可选字段。"""
    s = _create_student(deyu_client, cls, name="学生乙", guardian_phone="13800000003",
                        bed_no="B1", address="旧址", status="在读")
    r = deyu_client.post("/api/v1/deyu/students/update", json={
        "class_id": cls["class_id"], "student_id": s["student_id"],
        "name": "学生乙", "gender": "男",
        "guardian_phone": "", "bed_no": "", "address": "",
        "status": "在读",
    })
    assert r.status_code == 200
    it = [x for x in _list(deyu_client, cls) if x["student_id"] == s["student_id"]][0]
    assert it["guardian_phone"] == ""
    assert it["bed_no"] == ""
    assert it["address"] == ""


# ------------------------------------------------------ 权限拦截 / 页面拆分
def test_deyu_page_allows_admin(deyu_client):
    """政教处（管理员放行）可正常打开工作台页面。"""
    r = deyu_client.get("/api/deyu")
    assert r.status_code == 200, r.text
    html = r.text
    # 拆分后的一级菜单与学生名单 / 寝室安排两个独立视图都在
    assert 'data-view="students"' in html
    assert 'data-view="dorms"' in html
    assert 'data-view="roster"' not in html
    assert 'id="view-students"' in html
    assert 'id="view-dorms"' in html
    assert 'id="rosterTabs"' not in html
    # 寝室安排页的横向按钮组与侧边面板容器
    assert 'id="dormBuildingBtns"' in html
    assert 'id="dormFloorBtns"' in html
    assert 'id="dormClassPanel"' in html
    assert 'id="denyModal"' in html


def test_deyu_page_forbidden_for_non_deyu(client):
    """已登录但非政教处角色：返回 403 权限不足提示页，不返回工作台骨架。"""
    from app.services import wecom_oauth
    from tasks.domain.identity import accounts as school_accounts
    if hasattr(school_accounts, "upsert"):
        school_accounts.upsert("teacher_x", "科任老师", password="abc12345",
                               category="科任教师")
    else:
        pytest.skip("学校账号模块未提供 upsert，无法构造非政教处账号")
    client.cookies.set(wecom_oauth.SESSION_COOKIE, wecom_oauth.sign_session("teacher_x"))
    r = client.get("/api/deyu", follow_redirects=False)
    assert r.status_code == 403, r.text
    assert "权限不足" in r.text
    assert 'data-view="dorms"' not in r.text


def test_deyu_api_forbidden_without_deyu_role(client):
    """无政教处会话访问接口：返回 401（未登录），不泄露数据。"""
    r = client.get("/api/v1/deyu/classes")
    assert r.status_code in (401, 403)
    assert r.json()["code"] in (401, 403)

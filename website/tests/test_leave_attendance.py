# -*- coding: utf-8 -*-
"""请假 ↔ 考勤联动回归：审批落考勤、重复审批、改判清理、旷课覆盖、
出勤公式不变、领导端按人日去重、backfill 幂等、越权 403/401。

口径见《下一步规划·四项功能开发方案》2.3 节。所有测试数据落 2031 年，
与真实数据物理隔离；每个测试前后清理 2607 班 2031-03 区间的
leave_requests / dom_leave / dom_attendance，可重复运行。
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

from app.main import app  # noqa: E402
from app.initializer import g  # noqa: E402
from tasks.domain.collaboration import leave_sync  # noqa: E402
from tasks.domain.collaboration import leave_requests  # noqa: E402
from tasks.shared import db  # noqa: E402

CLASS_ID = "2607"
MONTH = "2031-03"


@pytest.fixture(scope="module", autouse=True)
def _session_secret():
    old = g.config.AUTH_COOKIE_SECRET
    g.config.AUTH_COOKIE_SECRET = "test-leave-sync-secret"
    try:
        yield
    finally:
        g.config.AUTH_COOKIE_SECRET = old


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def _students(n=1):
    rows = db.q("SELECT student_id, student_no, name FROM students WHERE class_id=? "
                "ORDER BY student_no, student_id LIMIT ?", (CLASS_ID, n))
    assert len(rows) == n, "%s 班学生不足" % CLASS_ID
    return [dict(r) for r in rows]


def _head_teacher():
    row = db.q("SELECT user_id FROM org_posts WHERE portal='headteacher' AND status='active' "
               "AND class_ids LIKE ? LIMIT 1", ('%"' + CLASS_ID + '"%',), one=True)
    assert row and row["user_id"], "测试库缺少 %s 班班主任职务" % CLASS_ID
    return row["user_id"]


def _seed_attendance(date_text, student_id, session_no=0, status="present", source="终端导入"):
    db.exec_("INSERT OR REPLACE INTO dom_attendance"
             "(ts,class_id,date,student_id,session_no,status,source) "
             "VALUES(?,?,?,?,?,?,?)",
             (db.now(), CLASS_ID, date_text, student_id, session_no, status, source))


def _cleanup():
    db.exec_("DELETE FROM leave_requests WHERE class_id=? AND date_from LIKE ?",
             (CLASS_ID, MONTH + "%"))
    db.exec_("DELETE FROM dom_leave WHERE class_id=? AND date_from LIKE ?",
             (CLASS_ID, MONTH + "%"))
    db.exec_("DELETE FROM dom_attendance WHERE class_id=? AND date LIKE ?",
             (CLASS_ID, MONTH + "%"))


@pytest.fixture(autouse=True)
def clean(client):
    _cleanup()
    yield
    _cleanup()
    client.cookies.clear()


def _submit(student_id, leave_type, d_from, d_to, reason="测试请假"):
    return leave_requests.submit(CLASS_ID, student_id, leave_type, d_from, d_to, reason)


def _decide(client, leave_id, approve=True):
    return client.post("/api/v1/leave/decide",
                       json={"id": leave_id, "approve": approve, "note": "测试审批"},
                       headers={"X-Auth-User": _head_teacher()})


def _linked_count(student_id):
    row = db.q("SELECT COUNT(*) AS n FROM dom_attendance WHERE class_id=? AND student_id=? "
               "AND date LIKE ? AND source='请假联动'",
               (CLASS_ID, student_id, MONTH + "%"), one=True)
    return int(row["n"] or 0) if row else 0


def test_sync_approved_writes_leave_rows(client):
    """审批通过 → dom_attendance 出现对应天数 leave 行（session_no=0、source=请假联动）。"""
    stu = _students(1)[0]
    item = _submit(stu["student_id"], "病假", MONTH + "-02", MONTH + "-04")
    assert item["status"] == "pending" and item["days"] == 3
    res = _decide(client, item["id"])
    assert res.status_code == 200, res.text
    d = res.json()
    assert d["code"] == 0 and d["data"]["status"] == "approved"
    assert d["data"]["synced_days"] == 3
    rows = db.q("SELECT date, status, source, session_no FROM dom_attendance "
                "WHERE class_id=? AND student_id=? AND date LIKE ? "
                "AND source='请假联动' ORDER BY date",
                (CLASS_ID, stu["student_id"], MONTH + "%"))
    assert len(rows) == 3
    assert {r["date"] for r in rows} == {MONTH + "-02", MONTH + "-03", MONTH + "-04"}
    assert all(r["status"] == "leave" and r["session_no"] == 0 for r in rows)


def test_duplicate_decide_400_no_dup_write(client):
    """同单重复审批 400，不重复写入。"""
    stu = _students(1)[0]
    item = _submit(stu["student_id"], "事假", MONTH + "-08", MONTH + "-09")
    assert _decide(client, item["id"]).status_code == 200
    again = _decide(client, item["id"], approve=False)
    assert again.status_code == 400
    assert "重复" in again.json()["message"]
    assert _linked_count(stu["student_id"]) == 2


def test_reject_clears_sync_rows_keeps_terminal_data(client):
    """改判不通过 → 联动行删除；历史终端导入数据不受影响。"""
    stu = _students(1)[0]
    # 终端导入的历史考勤（不应被联动删除）
    _seed_attendance(MONTH + "-10", stu["student_id"], 0, "present", "终端导入")
    item = _submit(stu["student_id"], "病假", MONTH + "-12", MONTH + "-14")
    assert _decide(client, item["id"]).status_code == 200
    assert _linked_count(stu["student_id"]) == 3
    # 模拟改判：已通过 → 不通过
    db.exec_("UPDATE leave_requests SET status='rejected', decided_by=?, decided_at=?, "
             "decision_note='改判不通过' WHERE id=?",
             (_head_teacher(), db.now(), item["id"]))
    removed = leave_sync.revoke(item["id"])
    assert removed == 3
    assert _linked_count(stu["student_id"]) == 0
    assert db.q("SELECT 1 FROM dom_attendance WHERE class_id=? AND date=? AND student_id=? "
                "AND status='present' AND source='终端导入' LIMIT 1",
                (CLASS_ID, MONTH + "-10", stu["student_id"]))


def test_leave_overrides_absent_session0_keeps_session1(client):
    """原 absent 的一天改为请假：session_no=0 被覆盖为 leave，session_no=1 终端细记录保留。"""
    stu = _students(1)[0]
    day = MONTH + "-15"
    _seed_attendance(day, stu["student_id"], 0, "absent", "终端导入")
    _seed_attendance(day, stu["student_id"], 1, "absent", "终端导入")
    item = _submit(stu["student_id"], "病假", day, day)
    assert _decide(client, item["id"]).status_code == 200
    s0 = db.q("SELECT status, source FROM dom_attendance WHERE class_id=? AND date=? "
              "AND student_id=? AND session_no=0",
              (CLASS_ID, day, stu["student_id"]), one=True)
    s1 = db.q("SELECT status, source FROM dom_attendance WHERE class_id=? AND date=? "
              "AND student_id=? AND session_no=1",
              (CLASS_ID, day, stu["student_id"]), one=True)
    assert s0["status"] == "leave" and s0["source"] == "请假联动"
    assert s1["status"] == "absent" and s1["source"] == "终端导入"


def test_leave_not_in_due_denominator(client):
    """出勤率公式不变：leave 不进应到分母；响应补 leaves 明细（来源标注）。"""
    s = _students(2)
    present_day = MONTH + "-18"
    leave_day = MONTH + "-19"
    _seed_attendance(present_day, s[0]["student_id"], 0, "present", "终端导入")
    _seed_attendance(present_day, s[1]["student_id"], 0, "absent", "终端导入")
    item = _submit(s[0]["student_id"], "病假", leave_day, leave_day)
    assert _decide(client, item["id"]).status_code == 200
    res = client.get("/api/v1/attendance/overview",
                     params={"class_id": CLASS_ID, "period": "month", "month": MONTH},
                     headers={"X-Auth-User": _head_teacher()})
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    summ = data["summary"]
    assert summ["present"] == 1 and summ["absent"] == 1
    assert summ["leave"] == 1
    assert summ["due"] == 2 and summ["attended"] == 1
    assert summ["rate"] == 50.0
    assert summ["issue_total"] == 1
    present_item = next(x for x in data["days"] if x["date"] == present_day)
    assert present_item["present"] == 1 and present_item["absent"] == 1
    assert present_item["rate"] == 50.0 and present_item["leave"] == 0
    leave_item = next(x for x in data["days"] if x["date"] == leave_day)
    assert leave_item["leave"] == 1 and leave_item["present"] == 0
    assert leave_item["rate"] is None
    leaves = data["leaves"]
    assert len(leaves) == 1
    assert leaves[0]["student_id"] == s[0]["student_id"]
    assert leaves[0]["date"] == leave_day
    assert leaves[0]["source"] == "家长申请"


def test_leader_leaves_per_day_dedup(client):
    """领导端请假计数：dom_leave 与 leave_requests 同人同天只算 1；meta.leave_rule 在位。"""
    stu = _students(1)[0]
    db.exec_("INSERT INTO dom_leave(ts,class_id,student_id,date_from,date_to,approved,source) "
             "VALUES(?,?,?,?,?,1,'电子请假单')",
             (db.now(), CLASS_ID, stu["student_id"], MONTH + "-25", MONTH + "-26"))
    item = _submit(stu["student_id"], "病假", MONTH + "-26", MONTH + "-26")
    assert _decide(client, item["id"]).status_code == 200
    res = client.get("/api/v1/leader/overview",
                     params={"scope": "class", "period": "month", "month": MONTH,
                             "class_id": CLASS_ID},
                     headers={"X-Auth-User": "wangxiao"})
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    assert data["meta"]["leave_rule"] == "请假单列、不计入应到"
    assert data["kpi"]["leave"]["approved"] == 2, data["kpi"]
    assert data["distribution"][0]["key"] == CLASS_ID
    assert data["distribution"][0]["leave"] == 2


def test_backfill_idempotent(client):
    """backfill 幂等：连跑两次写入数相同；测试数据 3 天联动行到位。"""
    stu = _students(1)[0]
    r1 = _submit(stu["student_id"], "病假", MONTH + "-08", MONTH + "-08")
    r2 = _submit(stu["student_id"], "事假", MONTH + "-09", MONTH + "-10")
    for rid in (r1["id"], r2["id"]):
        assert _decide(client, rid).status_code == 200
    b1 = leave_sync.backfill()
    b2 = leave_sync.backfill()
    assert b1["scanned"] > 0
    assert b1["written"] == b2["written"]
    assert b1["written"] >= 3
    n = db.q("SELECT COUNT(*) AS n FROM dom_attendance WHERE class_id=? AND student_id=? "
             "AND date IN (?, ?, ?) AND source='请假联动'",
             (CLASS_ID, stu["student_id"], MONTH + "-08", MONTH + "-09", MONTH + "-10"), one=True)
    assert n["n"] == 3


def test_cross_class_403_anonymous_401(client):
    """越班审批 403；未登录 401。"""
    stu = _students(1)[0]
    item = _submit(stu["student_id"], "事假", MONTH + "-20", MONTH + "-20")
    res = client.post("/api/v1/leave/decide", json={"id": item["id"], "approve": True},
                      headers={"X-Auth-User": "teacher1"})
    assert res.status_code == 403
    res = client.post("/api/v1/leave/decide", json={"id": item["id"], "approve": True})
    assert res.status_code == 401

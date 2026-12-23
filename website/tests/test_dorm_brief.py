# -*- coding: utf-8 -*-
"""归寝简报接口单元测试（解析/校验/去重/入库/双模式 API）。"""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

os.environ.setdefault("DB_PATH", "/tmp/campus_brief_test.sqlite3")
if os.path.exists(os.environ["DB_PATH"]):
    os.remove(os.environ["DB_PATH"])
os.environ["DB_PATH"] = "/tmp/campus_brief_test.sqlite3"

from fastapi import FastAPI
from fastapi.testclient import TestClient

from tasks.shared import db
from tasks.domain.growth import security_brief

from app.initializer import g
from app.api.v1 import dorm_brief as api_dorm

g.config.AUTH_COOKIE_SECRET = "test-dorm-brief-secret"

db.init_db()

app = FastAPI()
app.include_router(api_dorm.router, prefix="/api/v1")
client = TestClient(app)

BRIEF_TEXT = """2026-12-10 2607班 归寝统计
01 已归
02 迟归 22:15
03 未归
04 已归 21:40
乱码行没有学号
"""

PUSH_RECORDS = [
    {"student_id": "001", "status": "returned"},
    {"student_id": "002", "status": "late"},
    {"student_id": "003", "status": "unreturned"},
]


class BriefParseTests(unittest.TestCase):
    """手动录入文本解析。"""

    def test_parse_normal_brief(self):
        records, errors = security_brief.parse_brief(BRIEF_TEXT)
        self.assertEqual(len(records), 4)
        self.assertEqual(records[0]["class_id"], "2607")
        self.assertEqual(records[0]["date"], "2026-12-10")
        self.assertEqual(records[0]["status"], "returned")
        self.assertEqual(records[1]["status"], "late")
        self.assertEqual(records[2]["status"], "unreturned")
        self.assertEqual(len(errors), 1)
        self.assertEqual(errors[0]["line"], 6)

    def test_parse_date_formats(self):
        records, _ = security_brief.parse_brief("2026年12月10日 2607班\n01 已归")
        self.assertEqual(records[0]["date"], "2026-12-10")

    def test_parse_status_aliases(self):
        for word, expect in [("已归", "returned"), ("归寝", "returned"), ("就寝", "returned"),
                             ("迟归", "late"), ("晚归", "late"),
                             ("未归", "unreturned"), ("缺寝", "unreturned")]:
            records, _ = security_brief.parse_brief("2607班 01 %s" % word)
            self.assertEqual(records[0]["status"], expect, word)

    def test_parse_empty(self):
        records, errors = security_brief.parse_brief("")
        self.assertEqual(records, [])
        self.assertEqual(errors, [])


class BriefNormalizeTests(unittest.TestCase):
    """字段映射 / 校验 / 批内去重。"""

    def test_normalize_maps_fields(self):
        valid, errors = security_brief.normalize_records(
            [{"student_id": 7, "status": "returned", "date": "2026年12月10日"}],
            default_class="2607", default_date="2026-12-11", source="安防系统")
        self.assertEqual(errors, [])
        self.assertEqual(valid[0]["student_id"], "007")
        self.assertEqual(valid[0]["class_id"], "2607")
        self.assertEqual(valid[0]["date"], "2026-12-10")

    def test_normalize_rejects_bad_status(self):
        _, errors = security_brief.normalize_records(
            [{"student_id": "001", "status": "睡觉了"}], default_class="2607")
        self.assertEqual(len(errors), 1)
        self.assertIn("归寝状态非法", errors[0]["reason"])

    def test_normalize_rejects_missing_id(self):
        _, errors = security_brief.normalize_records(
            [{"status": "returned"}], default_class="2607")
        self.assertEqual(len(errors), 1)
        self.assertIn("缺少学号", errors[0]["reason"])

    def test_normalize_dedup_same_key_later_wins(self):
        valid, errors = security_brief.normalize_records([
            {"student_id": "001", "status": "returned", "date": "2026-12-10"},
            {"student_id": "001", "status": "unreturned", "date": "2026-12-10"},
        ], default_class="2607")
        self.assertEqual(errors, [])
        self.assertEqual(len(valid), 1)
        self.assertEqual(valid[0]["status"], "unreturned")


class BriefStoreTests(unittest.TestCase):
    """入库幂等与查询。"""

    def test_store_idempotent(self):
        db.exec_("DELETE FROM dom_dorm WHERE class_id='2607' AND date='2026-12-09'")
        recs = [{"class_id": "2607", "date": "2026-12-09", "student_id": "010",
                 "status": "returned", "source": "安防系统"}]
        i1, u1 = security_brief.store(recs)
        self.assertEqual((i1, u1), (1, 0))
        i2, u2 = security_brief.store(recs)
        self.assertEqual((i2, u2), (0, 1))
        rows = db.q("SELECT status FROM dom_dorm WHERE class_id='2607' AND date='2026-12-09'")
        self.assertEqual(len(rows), 1)

    def test_latest_and_history(self):
        db.exec_("DELETE FROM dom_dorm WHERE class_id='2608'")
        security_brief.store([
            {"class_id": "2608", "date": "2026-12-10", "student_id": "001",
             "status": "returned", "source": "安防系统"},
            {"class_id": "2608", "date": "2026-12-10", "student_id": "002",
             "status": "unreturned", "source": "安防系统"},
        ])
        latest = security_brief.latest_brief("2608")
        self.assertEqual(latest["date"], "2026-12-10")
        self.assertEqual(latest["summary"]["unreturned"], 1)
        history = security_brief.brief_history("2608", days=7)
        self.assertTrue(any(h["date"] == "2026-12-10" for h in history))


class ManualApiTests(unittest.TestCase):
    """手动录入模式 API。"""

    def setUp(self):
        from app.services import wecom_oauth
        self._oauth = wecom_oauth

    def _head_teacher(self):
        """返回 2607 班班主任 user_id（与 leave 测试同口径）。"""
        row = db.q("SELECT user_id FROM org_posts WHERE portal='headteacher' "
                   "AND status='active' AND class_ids LIKE ? LIMIT 1",
                   ('%"2607"%',), one=True)
        self.assertTrue(row and row["user_id"], "测试库缺少 2607 班班主任职务")
        return row["user_id"]

    def _headers(self):
        return {"X-Auth-User": self._head_teacher()}

    def test_manual_requires_login(self):
        r = client.post("/api/v1/dorm/brief/manual", json={"text": BRIEF_TEXT})
        self.assertEqual(r.status_code, 401)

    def test_manual_parse_and_store(self):
        db.exec_("DELETE FROM dom_dorm WHERE class_id='2607'")
        r = client.post("/api/v1/dorm/brief/manual", json={"text": BRIEF_TEXT},
                        headers=self._headers())
        self.assertEqual(r.status_code, 200)
        data = r.json()["data"]
        self.assertEqual(data["accepted"], 4)
        self.assertEqual(data["skipped"], 1)
        latest = security_brief.latest_brief("2607")
        self.assertEqual(latest["date"], "2026-12-10")

    def test_manual_rejects_garbage(self):
        r = client.post("/api/v1/dorm/brief/manual", json={"text": "今天天气不错"},
                        headers=self._headers())
        self.assertEqual(r.status_code, 400)


class PushApiTests(unittest.TestCase):
    """自动对接模式 API（鉴权 + 批量推送）。"""

    KEY = "test-secret-key"

    def setUp(self):
        from app.initializer import g
        self._old_key = g.config.DORM_BRIEF_API_KEY
        g.config.DORM_BRIEF_API_KEY = self.KEY

    def tearDown(self):
        from app.initializer import g
        g.config.DORM_BRIEF_API_KEY = self._old_key

    def _push(self, headers=None, body=None):
        return client.post("/api/v1/dorm/brief/push", json=body or {
            "source": "安防系统", "class_id": "2609", "date": "2026-12-10",
            "records": PUSH_RECORDS}, headers=headers or {})

    def test_push_requires_key(self):
        r = self._push()
        self.assertEqual(r.status_code, 401)

    def test_push_wrong_key(self):
        r = self._push(headers={"X-Api-Key": "wrong"})
        self.assertEqual(r.status_code, 401)

    def test_push_ok_and_dedup(self):
        r = self._push(headers={"X-Api-Key": self.KEY})
        self.assertEqual(r.status_code, 200)
        data = r.json()["data"]
        self.assertEqual(data["accepted"], 3)
        # 重复推送：幂等覆盖，updated=3
        r2 = self._push(headers={"X-Api-Key": self.KEY})
        self.assertEqual(r2.json()["data"]["updated"], 3)

    def test_push_partial_errors(self):
        r = self._push(headers={"X-Api-Key": self.KEY}, body={
            "source": "安防系统", "class_id": "2610", "date": "2026-12-10",
            "records": [{"student_id": "001", "status": "returned"},
                        {"student_id": "", "status": "returned"},
                        {"student_id": "002", "status": "梦游"}]})
        self.assertEqual(r.status_code, 400)  # 部分失败
        data = r.json()["data"]
        self.assertEqual(data["accepted"], 1)
        self.assertEqual(data["skipped"], 2)

    def test_push_empty_records(self):
        r = self._push(headers={"X-Api-Key": self.KEY}, body={"records": []})
        self.assertEqual(r.status_code, 400)

    def test_push_batch_limit(self):
        big = [{"student_id": str(i).zfill(3), "status": "returned"} for i in range(2001)]
        r = self._push(headers={"X-Api-Key": self.KEY}, body={
            "class_id": "2611", "date": "2026-12-10", "records": big})
        self.assertEqual(r.status_code, 413)


class WorkbenchViewTests(unittest.TestCase):
    """班主任工作台展示与日志。"""

    def test_latest_requires_login(self):
        r = client.get("/api/v1/dorm/brief/latest?class_id=2607")
        self.assertEqual(r.status_code, 401)

    def test_logs_recorded(self):
        logs = security_brief.op_logs(100)
        self.assertTrue(any(l["mode"] in ("manual", "auto") for l in logs))


SECURITY_PUSH_TEXT = """截至推送时刻（21:30）全校未归 18 人
请假 69 人 ｜ 放假 0 人 ｜ 信息缺失 8 人不计入
推送时刻后归寝的学生不在此名单中，以归寝管理页面实时数据为准
2403（1人）
屈文豪  4号楼-4403室
2607（2人）
徐静怡  6号楼-6206室
邹同学  3号楼-3102室
2610（2人）
高子薇  6号楼-6213室
丁远杰  3号楼-3305室"""


class SecurityPushFormatTests(unittest.TestCase):
    """安防系统真实推送格式：班级标题 + 姓名+寝室明细 + 隐含状态。"""

    def setUp(self):
        # 造 students 表测试数据（2610 两个，2607 一个真实 + 一个匿名）
        db.exec_(
            "DELETE FROM students WHERE class_id IN ('2403','2607','2610')")
        for cid, sid, name in [
            ("2403", "001", "屈文豪"),
            ("2607", "001", "徐静怡"),
            ("2610", "001", "高子薇"),
            ("2610", "002", "丁远杰"),
        ]:
            db.exec_(
                "INSERT OR IGNORE INTO students(class_id, student_id, name)"
                " VALUES(?,?,?)", (cid, sid, name))

    def test_parse_sec_push_extracts_context_status(self):
        records, errors = security_brief.parse_brief(SECURITY_PUSH_TEXT)
        # 1. 匿名的邹同学应该进 errors（占位记录）
        self.assertEqual(len(errors), 1)
        self.assertIn("邹同学", errors[0]["text"])
        # 2. 其余 4 条应全部解析
        self.assertEqual(len(records), 4)
        # 3. 状态从顶部"全校未归"推断为 unreturned
        for r in records:
            self.assertEqual(r["status"], "unreturned")
        # 4. 班级正确识别
        classes = sorted({r["class_id"] for r in records})
        self.assertEqual(classes, ["2403", "2607", "2610"])

    def test_normalize_sec_push_backfills_student_id(self):
        records, _ = security_brief.parse_brief(SECURITY_PUSH_TEXT)
        valid, errors = security_brief.normalize_records(
            records, default_date="2026-12-11")
        self.assertEqual(len(valid), 4)
        self.assertEqual(len(errors), 0)
        # 学号全部从 students 表回填成功
        sids = {v["student_id"] for v in valid}
        self.assertEqual(sids, {"001", "002"})  # 2403/2607/2610-001 都是 001；2610-002 是 002

    def test_noise_lines_skipped_not_errors(self):
        """汇总/说明行应跳过，不进 errors。"""
        _, errors = security_brief.parse_brief(SECURITY_PUSH_TEXT)
        # 只有邹同学一个匿名行进 errors，3 行汇总/说明全部跳过
        self.assertEqual(len(errors), 1)

    def test_original_format_backward_compatible(self):
        """原有学号+状态词格式不受影响（回归保障）。"""
        old_format = """2026-12-10 2607班 归寝统计
01 已归
02 迟归 22:15
03 未归"""
        records, errors = security_brief.parse_brief(old_format)
        self.assertEqual(len(records), 3)
        self.assertEqual(len(errors), 0)
        self.assertEqual(records[0]["status"], "returned")
        self.assertEqual(records[1]["status"], "late")
        self.assertEqual(records[2]["status"], "unreturned")


if __name__ == "__main__":
    unittest.main()
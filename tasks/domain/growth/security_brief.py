# -*- coding: utf-8 -*-
"""安防系统每日学生归寝统计简报接收与回流。

两种数据接入方式共用同一套处理管线（解析→校验→字段映射→去重→入库）：
- 手动录入：粘贴简报文本，`parse_brief()` 解析为结构化记录；
- 自动对接：RESTful API 推送 JSON 记录，直接进入校验与入库。

落库目标为 dom_dorm（晚寝数据域，UNIQUE(class_id,date,student_id) 幂等覆盖），
写入即对班主任工作台可见（/api/v1/growth/numbers 的归寝异常口径同源）。
每次接收写入 security_brief_logs 操作日志，便于追溯与排查。
"""
import json
import re
from datetime import date, datetime

from tasks.shared import db

# 状态词表：中文口语 → 系统状态；顺序即匹配优先级（"未归"须先于"已归"判断）
STATUS_ALIASES = [
    ("未归", "unreturned"), ("未归寝", "unreturned"), ("未归舍", "unreturned"),
    ("未眠", "unreturned"), ("缺寝", "unreturned"),
    ("迟归", "late"), ("晚归", "late"),
    ("已归", "returned"), ("归寝", "returned"), ("就寝", "returned"), ("已寝", "returned"),
]
STATUS_VALUES = ("returned", "late", "unreturned")
STATUS_LABELS = {"returned": "已归寝", "late": "迟归", "unreturned": "未归寝"}

MAX_BATCH = 2000  # 单次批量上限，超出直接拒绝，避免内存与锁库风险

SCHEMA = """
CREATE TABLE IF NOT EXISTS security_brief_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL, mode TEXT NOT NULL, source TEXT NOT NULL DEFAULT '-',
  class_id TEXT NOT NULL DEFAULT '-', brief_date TEXT NOT NULL DEFAULT '-',
  status TEXT NOT NULL, accepted INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0, detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_brief_logs_ts ON security_brief_logs(ts);
"""


def ensure_schema():
    c = db.connect()
    try:
        c.executescript(SCHEMA)
        c.commit()
    finally:
        c.close()


# ---------------------------------------------------------------- 文本解析（手动录入）
_DATE_RE = re.compile(r"(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})")
_TIME_RE = re.compile(r"(\d{1,2})[:：点时](\d{1,2})?")
# 班级标题行：2403（1人）/ 2406(3人)
_CLASS_HEAD_RE = re.compile(r"^(\d{3,4})\s*[（(]\s*\d+\s*人\s*[）)]\s*$")
# 姓名+寝室明细：屈文豪  4号楼-4403室 / 夏思哲  4号楼-4418室 / 邹同学  3号楼-3102室
_NAME_ROOM_RE = re.compile(r"^([\u4e00-\u9fffA-Za-z·\u2019]+)\s+\S+\s*室?\s*$")


def _parse_date(text):
    m = _DATE_RE.search(text or "")
    if not m:
        return None
    try:
        return date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()
    except ValueError:
        return None


def _map_status(text):
    for word, value in STATUS_ALIASES:
        if word in (text or ""):
            return value
    return None


def _is_noise_line(line):
    """识别汇总/说明行（应跳过，不计入 errors）。"""
    noise_keywords = ("截至推送时刻", "全校", "请假", "放假", "信息缺失",
                      "推送时刻后", "实时数据为准", "不计入", "以归寝管理")
    return any(k in line for k in noise_keywords)


def _guess_context_status(text):
    """全局推断推送文本隐含的状态（未归/迟归/已归）。

    真实安防推送常有「截至推送时刻全校未归 N 人」等汇总行，
    后文全是该状态的名单行。取首个命中汇总行的状态词。
    """
    for line in (text or "").splitlines():
        for word, value in STATUS_ALIASES:
            if word in ("未归", "迟归", "已归") and word in line and "人" in line:
                return value
    return None


def parse_brief(text):
    r"""解析粘贴的简报文本。返回 (records, errors)。

    支持两种格式：
    ① 学号+状态词（原格式）：2607班 01 已归 / 02 迟归 22:15 / 3号未归
    ② 班级标题+姓名明细（安防推送格式）：2403（1人）+ 屈文豪 4号楼-4403室
       - 班级标题用 (\d{3,4})[（(]\d+人[）)] 识别；
       - 姓名+寝室用中文名/英文名 + 楼栋-寝室 识别；
       - 状态从顶部汇总行推断（默认未归名单）。

    records: [{class_id, student_id(可空), name(可空), date, status, note}]；
    errors: 无法解析或校验失败的行号与原因。
    """
    records, errors = [], []
    cur_class, cur_date = "", None
    # 推断整段推送文本的隐含状态（安防推送通常只列未归名单）
    implied_status = _guess_context_status(text)

    for i, raw in enumerate((text or "").splitlines(), 1):
        line = raw.strip()
        if not line:
            continue
        # 剥离行首序号（如 "1. " / "3、"），不剥离内容本身的数字
        line = re.sub(r"^\d{1,3}\s*[.、)）]\s*", "", line).strip()
        if not line:
            continue

        # ---- 跳过汇总/说明行 ----
        if _is_noise_line(line):
            continue

        d = _parse_date(line)
        if d:
            cur_date = d

        # ---- ② 安防推送格式：班级标题行 ----
        m_head = _CLASS_HEAD_RE.match(line)
        if m_head:
            cur_class = m_head.group(1)
            continue  # 班级标题行本身不是记录

        # ---- ② 安防推送格式：姓名+寝室明细 ----
        m_name = _NAME_ROOM_RE.match(line)
        if m_name and cur_class:
            name = m_name.group(1).strip()
            # 跳过"邹同学"这类占位/匿名记录（名字含"同学""学生"等通用词）
            if any(tag in name for tag in ("同学", "学生", "待定", "未知")):
                errors.append({"line": i, "text": line[:80],
                               "reason": "匿名/占位记录（" + name + "），无法匹配学籍"})
                continue
            status = implied_status or "unreturned"  # 兜底默认未归
            records.append({
                "class_id": cur_class, "student_id": None, "name": name,
                "date": cur_date, "status": status, "note": line})
            continue

        # ---- ① 原格式：班级+状态词 ----
        c = re.search(r"(\d{3,4})\s*班", line)
        if c:
            cur_class = c.group(1)
        status = _map_status(line)
        # 标题行（含日期或"统计/简报"字样）只提取班级与日期，不作为记录
        is_header = bool(d) or ("统计" in line) or ("简报" in line)
        if is_header:
            continue
        # 行首"班级+学号"形式：如 "2607班 01 已归" / "2607 02 未归 21:30"
        m = re.match(r"(\d{3,4})\s*[班\s]*(\d{1,4})\b", line)
        if m and status:
            records.append({
                "class_id": m.group(1), "student_id": m.group(2).zfill(3),
                "date": cur_date, "status": status, "note": line})
            continue
        # 纯学号行：如 "01 已归" / "02 迟归 22:15" / "3号未归"
        sid = None
        m2 = re.match(r"(\d{1,4})\b", line)
        if m2 and not _parse_date(line):
            sid = m2.group(1).zfill(3)
        elif re.match(r"(\d{1,4})\s*号", line):
            sid = re.match(r"(\d{1,4})\s*号", line).group(1).zfill(3)
        if not sid or not status:
            errors.append({"line": i, "text": line[:80], "reason": "无法识别学号或归寝状态"})
            continue
        records.append({"class_id": cur_class, "student_id": sid,
                        "date": cur_date, "status": status, "note": line})
    return records, errors


# ---------------------------------------------------------------- 字段映射与校验
def _norm_date(value, default=None):
    v = str(value or "").strip()
    if not v:
        return default
    v = re.sub(r"[年月/.]", "-", v).replace("日", "")
    m = re.match(r"(\d{4})-(\d{1,2})-(\d{1,2})", v)
    if not m:
        return None
    try:
        return date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()
    except ValueError:
        return None


def _norm_status(value):
    v = str(value or "").strip().lower()
    if v in STATUS_VALUES:
        return v
    for word, mapped in STATUS_ALIASES:
        if word in str(value or ""):
            return mapped
    return None


def _lookup_student_id(class_id, name):
    """通过 (班级, 姓名) 查 students 表返留学号；查不到返回 None。

    仅用于「安防推送格式」解析后的回填——真实安防推送常只给姓名+寝室，
    需从本校学籍表反查学号才能满足 dom_dorm 的 UNIQUE 约束。
    """
    if not class_id or not name:
        return None
    try:
        row = db.q(
            "SELECT student_id FROM students WHERE class_id=? AND name=?",
            (str(class_id), str(name).strip()), one=True)
        if row and row["student_id"]:
            return str(row["student_id"]).zfill(3)
    except Exception:
        pass
    return None


def normalize_records(records, default_class="", default_date=None, source=""):
    """字段映射＋逐条校验＋批内去重（同键后到覆盖先到）。

    支持两种 student_id 获取方式：
    ① 直接给 student_id（原格式 / 自动对接 JSON）；
    ② 只给 name + class_id → 查 students 表回填学号（安防推送格式）。

    返回 (valid, errors)：valid 为已映射记录（含 class_id/date/status/source），
    errors 为 [{index, text, reason}]。
    """
    valid, errors, seen = [], [], {}
    for i, r in enumerate(records):
        if not isinstance(r, dict):
            errors.append({"index": i, "text": str(r)[:80], "reason": "记录必须是对象"})
            continue
        sid = re.sub(r"\D", "", str(r.get("student_id") or ""))
        # ---- 安防推送格式回填：只有 name + class_id，查学籍表补学号 ----
        if not sid and r.get("name"):
            cid_tmp = str(r.get("class_id") or default_class or "").strip()
            sid = _lookup_student_id(cid_tmp, r.get("name"))
            if sid:
                r = dict(r)  # 浅拷贝，回填后继续走原流程
                r["student_id"] = sid
        if not sid:
            errors.append({"index": i, "text": str(r.get("name") or r),
                           "reason": "缺少学号 student_id，且姓名未能匹配到本校学籍"})
            continue
        sid = sid.zfill(3)
        status = _norm_status(r.get("status"))
        if not status:
            errors.append({"index": i, "text": str(r)[:80],
                           "reason": "归寝状态非法（允许：已归/迟归/未归 或 returned/late/unreturned）"})
            continue
        d = _norm_date(r.get("date"), default_date)
        if not d:
            errors.append({"index": i, "text": str(r)[:80], "reason": "日期非法（应为 YYYY-MM-DD）"})
            continue
        cid = str(r.get("class_id") or default_class or "").strip()
        if not cid:
            errors.append({"index": i, "text": str(r)[:80], "reason": "缺少班级 class_id"})
            continue
        key = (cid, d, sid)
        rec = {"class_id": cid, "date": d, "student_id": sid, "status": status,
               "source": str(r.get("source") or source or "安防系统").strip()[:40]}
        if key in seen:
            valid[seen[key]] = rec  # 批内去重：后到覆盖先到
        else:
            seen[key] = len(valid)
            valid.append(rec)
    return valid, errors


# ---------------------------------------------------------------- 入库（去重覆盖 dom_dorm）
def store(records, ctx=None):
    """幂等写入 dom_dorm；返回 (inserted, updated)。"""
    ts = db.now()
    inserted = updated = 0
    for r in records:
        exists = db.q("SELECT 1 FROM dom_dorm WHERE class_id=? AND date=? AND student_id=?",
                      (r["class_id"], r["date"], r["student_id"]), one=True)
        db.exec_("INSERT OR REPLACE INTO dom_dorm"
                 "(ts,class_id,date,student_id,status,source) VALUES(?,?,?,?,?,?)",
                 (ts, r["class_id"], r["date"], r["student_id"], r["status"],
                  r.get("source", "安防系统")))
        if exists:
            updated += 1
        else:
            inserted += 1
    db.audit(ctx or {}, "dorm.brief.store", "ok", "%s:%d" % (
        records[0]["date"] if records else "-", len(records)),
        "归寝简报入库 新增%d 覆盖%d" % (inserted, updated))
    return inserted, updated


def log(mode, source, class_id, brief_date, status, accepted=0, skipped=0, detail=""):
    db.exec_("INSERT INTO security_brief_logs"
             "(ts,mode,source,class_id,brief_date,status,accepted,skipped,detail) "
             "VALUES(?,?,?,?,?,?,?,?,?)",
             (db.now(), mode, str(source)[:60], str(class_id)[:20], str(brief_date)[:20],
              status, accepted, skipped, str(detail)[:1000]))


# ---------------------------------------------------------------- 查询（班主任工作台展示）
def latest_brief(class_id, limit=30):
    """最近一个简报日期的归寝明细，供班主任工作台展示。"""
    row = db.q("SELECT MAX(date) AS d FROM dom_dorm WHERE class_id=? "
               "AND (source LIKE '%安防%' OR source LIKE '%手动录入%')",
               (str(class_id),), one=True)
    day = row["d"] if row else None
    if not day:
        return {"class_id": str(class_id), "date": None, "records": [], "summary": None}
    rows = db.q("SELECT student_id, status, ts, source FROM dom_dorm "
                "WHERE class_id=? AND date=? ORDER BY student_id",
                (str(class_id), day))
    summary = {s: 0 for s in STATUS_VALUES}
    for r in rows:
        if r["status"] in summary:
            summary[r["status"]] += 1
    return {
        "class_id": str(class_id), "date": day,
        "records": [{"student_id": r["student_id"], "status": r["status"],
                     "status_label": STATUS_LABELS.get(r["status"], r["status"]),
                     "time": r["ts"], "source": r["source"]} for r in rows],
        "summary": {"returned": summary["returned"], "late": summary["late"],
                    "unreturned": summary["unreturned"], "total": len(rows)},
    }


def brief_history(class_id, days=7):
    """近 N 天简报汇总（按日聚合），供趋势展示。"""
    rows = db.q("SELECT date, "
                "SUM(CASE WHEN status='returned' THEN 1 ELSE 0 END) AS returned, "
                "SUM(CASE WHEN status='late' THEN 1 ELSE 0 END) AS late, "
                "SUM(CASE WHEN status='unreturned' THEN 1 ELSE 0 END) AS unreturned, "
                "COUNT(*) AS total FROM dom_dorm "
                "WHERE class_id=? AND (source LIKE '%安防%' OR source LIKE '%手动录入%') "
                "GROUP BY date ORDER BY date DESC LIMIT ?",
                (str(class_id), int(days)))
    return [{"date": r["date"], "returned": int(r["returned"] or 0),
             "late": int(r["late"] or 0), "unreturned": int(r["unreturned"] or 0),
             "total": int(r["total"] or 0)} for r in rows]


def op_logs(limit=50):
    """操作日志查询（管理追溯用）。"""
    rows = db.q("SELECT * FROM security_brief_logs ORDER BY id DESC LIMIT ?", (int(limit),))
    return [dict(r) for r in rows]


# ---------------------------------------------------------------- 统一处理管线
def process(records, mode, source="", default_class="", default_date=None, ctx=None):
    """校验→去重→入库→日志。返回处理结果摘要。"""
    if not isinstance(records, list) or not records:
        return {"ok": False, "code": 400, "message": "records 不能为空", "errors": []}
    if len(records) > MAX_BATCH:
        return {"ok": False, "code": 413,
                "message": "单次批量超过上限 %d 条" % MAX_BATCH, "errors": []}
    default_date = _norm_date(default_date) or date.today().isoformat()
    valid, errors = normalize_records(records, default_class, default_date, source)
    inserted = updated = 0
    if valid:
        inserted, updated = store(valid, ctx)
    status = "ok" if valid and not errors else ("partial" if valid else "rejected")
    cids = sorted({r["class_id"] for r in valid}) or [default_class or "-"]
    log(mode, source or "-", ",".join(cids), default_date, status,
        accepted=len(valid), skipped=len(errors),
        detail=json.dumps(errors[:20], ensure_ascii=False))
    return {
        "ok": bool(valid) and not errors,
        "code": 200 if (valid and not errors) else 400,
        "message": "接收成功" if valid and not errors else
                   ("部分记录校验失败" if valid else "全部记录校验失败"),
        "accepted": len(valid), "inserted": inserted, "updated": updated,
        "skipped": len(errors), "errors": errors[:50],
        "date": default_date, "class_ids": cids,
    }
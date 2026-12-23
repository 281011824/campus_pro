# -*- coding: utf-8 -*-
"""请假审批 ↔ 考勤联动。

口径（《下一步规划·四项功能开发方案》2.3 节）：
- leave_requests 是系统请假唯一事实源；dom_leave（电子请假单）只作展示与对账，
  不反向写考勤；
- 审批通过后，按天粒度在 dom_attendance 落 status='leave'、session_no=0、
  source='请假联动'（同一学生同一天已有旷课记录则覆盖该记录；session_no>0 的
  终端细记录不动）；
- 驳回 / 撤回 → 按单据区间删除联动行（不触碰导入与终端数据）；
- 请假不计入应到分母（出勤公式不变）；
- 汇总按 (class_id, student_id, date) 去重。
"""
from datetime import date, timedelta

from tasks.domain.collaboration import leave_requests
from tasks.domain.growth.datadomains import _term_bounds, term_options
from tasks.shared import db

SYNC_SOURCE = "请假联动"
LEAVE_STATUS = "leave"
SYNC_SESSION_NO = 0


def _date_run(date_from, date_to):
    """按天展开 [date_from, date_to]；日期非法 / 倒置 / 超单次上限时返回空列表。"""
    try:
        d = date.fromisoformat(str(date_from or "").strip())
        e = date.fromisoformat(str(date_to or "").strip())
    except (TypeError, ValueError):
        return []
    if e < d or (e - d).days + 1 > leave_requests.MAX_DAYS:
        return []
    out = []
    while d <= e:
        out.append(d)
        d += timedelta(days=1)
    return out


def sync_approved(leave_id):
    """已批请假单按天写入 dom_attendance（INSERT OR REPLACE，幂等）。返回写入天数。"""
    row = leave_requests.get(leave_id)
    if not row or row.get("status") != "approved":
        return 0
    days = _date_run(row.get("date_from"), row.get("date_to"))
    if not days:
        return 0
    ts = db.now()
    sql = ("INSERT OR REPLACE INTO dom_attendance "
           "(ts, class_id, date, student_id, session_no, status, source) "
           "VALUES(?,?,?,?,?,'%s','%s')" % (LEAVE_STATUS, SYNC_SOURCE))
    db.exec_many([
        (sql, (ts, str(row.get("class_id")), d.isoformat(),
               str(row.get("student_id")), SYNC_SESSION_NO))
        for d in days
    ])
    return len(days)


def revoke(leave_id):
    """已批单被改判 / 撤回时，删除对应区间内的联动行。不触碰导入与终端数据。"""
    row = leave_requests.get(leave_id)
    if not row:
        return 0
    days = _date_run(row.get("date_from"), row.get("date_to"))
    if not days:
        return 0
    params = (str(row.get("class_id")), str(row.get("student_id")),
              days[0].isoformat(), days[-1].isoformat(),
              SYNC_SOURCE, SYNC_SESSION_NO)
    cnt = db.q(
        "SELECT COUNT(*) AS n FROM dom_attendance WHERE class_id=? AND student_id=? "
        "AND date BETWEEN ? AND ? AND source=? AND session_no=?", params, one=True)
    n = int(cnt["n"]) if cnt else 0
    if n:
        db.exec_(
            "DELETE FROM dom_attendance WHERE class_id=? AND student_id=? "
            "AND date BETWEEN ? AND ? AND source=? AND session_no=?", params)
    return n


def backfill(term=""):
    """一次性回填历史已批请假（幂等，可反复执行）。

    term 缺省：全量；匹配 term_options() 的学期标题（如「2026冬季」）时只回填该学期，
    匹配不上则按当前学期。返回 {scanned, written, skipped}。
    """
    first = None
    last = None
    t = str(term or "").strip()
    if t:
        for opt in term_options():
            if opt["title"] in (t, t.replace(" ", "")):
                first = date.fromisoformat(opt["start"])
                last = date.fromisoformat(opt["end"])
                break
        if first is None:
            first, last = _term_bounds()
    rows = db.q("SELECT * FROM leave_requests WHERE status='approved' "
                "ORDER BY date_from, id")
    scanned = written = skipped = 0
    for row in rows:
        scanned += 1
        days = _date_run(row.get("date_from"), row.get("date_to"))
        if not days:
            skipped += 1
            continue
        if first and last and (days[0] > last or days[-1] < first):
            skipped += 1
            continue
        written += sync_approved(row["id"])
    return {"scanned": scanned, "written": written, "skipped": skipped}


def summary_for_class(class_id, start=None, end=None):
    """班主任考勤页「请假（已批）」明细：两源合并，按 (学生, 日期) 去重展开。

    来源标注：家长申请（leave_requests，优先）/ 电子请假单（dom_leave）。
    start / end 接受 date 对象或 ISO 字符串。
    """
    cid = str(class_id or "").strip()
    if not cid:
        return []
    first_s = start.isoformat() if hasattr(start, "isoformat") else str(start or "").strip()
    last_s = end.isoformat() if hasattr(end, "isoformat") else str(end or "").strip()
    if not first_s or not last_s:
        return []
    seen = {}

    def _add(rows, default_source):
        for r in rows:
            for d in _date_run(r.get("date_from"), r.get("date_to")):
                key = (str(r.get("student_id") or ""), d.isoformat())
                if key in seen:
                    continue
                seen[key] = {
                    "leave_type": str(r.get("leave_type") or "").strip() or "事假",
                    "source": str(r.get("source") or "").strip() or default_source,
                }

    _add(db.q("SELECT class_id, student_id, date_from, date_to, leave_type, source "
              "FROM leave_requests WHERE class_id=? AND status='approved' "
              "AND NOT (date_to < ? OR date_from > ?) "
              "ORDER BY date_from", (cid, first_s, last_s)), "家长申请")
    _add(db.q("SELECT class_id, student_id, date_from, date_to, leave_type, source "
              "FROM dom_leave WHERE approved=1 AND class_id=? "
              "AND NOT (date_to < ? OR date_from > ?) "
              "ORDER BY date_from", (cid, first_s, last_s)), "电子请假单")
    names = {}
    for r in db.q("SELECT student_id, COALESCE(student_no,'') AS student_no, "
                   "COALESCE(name,'') AS name FROM students WHERE class_id=?", (cid,)):
        names[str(r["student_id"])] = (r["student_no"], r["name"])
    out = []
    for (sid, dstr) in sorted(seen):
        student_no, name = names.get(sid, ("", ""))
        info = seen[(sid, dstr)]
        out.append({"student_id": sid, "student_no": student_no, "name": name,
                    "date": dstr, "leave_type": info["leave_type"],
                    "source": info["source"]})
    return out

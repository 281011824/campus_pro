# -*- coding: utf-8 -*-
"""家校分享领域内核：学生授权码 / 分享内容 / 访问留痕 / 成绩查看授权。

设计口径（与《需求基线 v2.0》及家长角色 Spec 一致）：
- 家长不建独立账号体系，凭学生生成的 6 位实时码登录；库里只存 sha256。
- 家长只读；每次请求回查码是否仍有效（撤销 / 到期 / 用完即时失效）。
- 字段白名单：对外只给昵称（姓 + *）、班级等；不含学号、全名、电话、住址、原始作答。
- 分享项分两类来源：学生自定义（note）与班主任发布（表现 / 学习 / 生活 / 考试 / 通知）。
- 成绩属敏感数据：家长须「向班主任提出申请 + 学生同意」后才可查看，授权有期限、可撤销。
- 不排名、不给班级均值；成绩域未授权一律不返回。
"""

import hashlib
import json
import secrets
from datetime import datetime, timedelta, timezone

from tasks.shared import db

# ---------------------------------------------------------------- 常量
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # 去 0/O/1/I/L 等易混字符
CODE_LENGTH = 6
CODE_DEFAULT_MINUTES = 30
CODE_MAX_MINUTES = 14 * 24 * 60  # 上限 14 天（对齐参照稿「朋友档 ≤14 天」）
CODE_MAX_USES = 5
VERIFY_FAIL_WINDOW_SECONDS = 60
VERIFY_FAIL_LIMIT = 10
SCORE_GRANT_DAYS = 30

# 学生可勾选的可见范围（基础概况与待办始终可见，不在此列）
SCOPES = {
    "profile": "画像摘要",
    "timeline": "成长时间轴",
    "moral": "德育明细",
    "attendance": "考勤摘要",
    "homework": "作业摘要",
    "plan": "计划打卡",
}

# 分享项类别：学生只能发 note；班主任可发其余
CATEGORIES = {
    "note": "孩子分享",
    "performance": "在校表现",
    "study": "学习",
    "life": "生活",
    "exam": "考试",
    "notice": "通知提醒",
}
HEAD_TEACHER_CATEGORIES = ("performance", "study", "life", "exam", "notice")

SCORE_REQUEST_STATUS = {
    "pending_teacher": "待班主任确认",
    "pending_student": "待学生同意",
    "approved": "已授权",
    "rejected": "已驳回",
    "revoked": "已撤销",
    "expired": "已过期",
}

MAX_TITLE = 60
MAX_CONTENT = 1000
MAX_REASON = 200


# ---------------------------------------------------------------- 异常
class FamilyShareError(Exception):
    """业务异常基类：status 供接口层映射 HTTP 状态码。"""

    status = 400


class InvalidInput(FamilyShareError):
    status = 400


class Forbidden(FamilyShareError):
    status = 403


class NotFound(FamilyShareError):
    status = 404


class InvalidCode(NotFound):
    """登录码失效统一按 404（不区分不存在 / 过期 / 撤销，避免枚举）。"""


class TooManyAttempts(FamilyShareError):
    status = 429


# ---------------------------------------------------------------- 建表
SCHEMA = """
-- 学生发给家长的 6 位实时码：只存 sha256，明文只回学生一次
CREATE TABLE IF NOT EXISTS family_share_codes (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  code_hash TEXT NOT NULL UNIQUE,
  code_masked TEXT NOT NULL DEFAULT '',
  scope_json TEXT NOT NULL DEFAULT '[]',
  expires_at TEXT NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 5,
  used_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_family_codes_student
  ON family_share_codes(student_id, status);

-- 家校分享项：学生自定义 + 班主任发布
CREATE TABLE IF NOT EXISTS family_share_items (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  issuer_role TEXT NOT NULL DEFAULT 'student',
  issuer_id TEXT NOT NULL DEFAULT '',
  issuer_name TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'note',
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'visible',
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_family_items_student
  ON family_share_items(student_id, status, created_at);

-- 家长访问留痕（不存正文；供学生查看「最近访问」与安全审计）
CREATE TABLE IF NOT EXISTS family_share_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  code_hash TEXT NOT NULL DEFAULT '',
  student_id TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  result TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_family_views_student
  ON family_share_views(student_id, ts);
CREATE INDEX IF NOT EXISTS idx_family_views_ip
  ON family_share_views(ip, ts, result);

-- 成绩查看授权申请：家长提出 → 班主任确认 → 学生同意 → 限时授权
CREATE TABLE IF NOT EXISTS family_score_requests (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  requester_id TEXT NOT NULL DEFAULT '',
  requester_name TEXT NOT NULL DEFAULT '家长',
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_teacher',
  teacher_note TEXT NOT NULL DEFAULT '',
  student_note TEXT NOT NULL DEFAULT '',
  decided_by TEXT NOT NULL DEFAULT '',
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_family_score_student
  ON family_score_requests(student_id, status);
"""


def ensure_schema():
    """幂等建表；旧库启动即升级。"""
    c = db.connect()
    try:
        c.executescript(SCHEMA)
        c.commit()
    finally:
        c.close()


def init():
    ensure_schema()


# ---------------------------------------------------------------- 工具
def _now_dt():
    return datetime.now(timezone.utc).astimezone()


def _iso(dt):
    return dt.isoformat(timespec="seconds")


def _parse_dt(text):
    try:
        return datetime.fromisoformat(str(text))
    except Exception:
        return None


def _expired(expires_at):
    if not expires_at:
        return False
    dt = _parse_dt(expires_at)
    if dt is None:
        return True
    now = _now_dt()
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=now.tzinfo)
    return dt <= now


def _hash(text):
    return hashlib.sha256(str(text).encode("utf-8")).hexdigest()


def mask_name(name):
    """对外昵称：姓 + *，不出全名。"""
    text = str(name or "").strip()
    return (text[0] + "*") if text else "学生*"


def _clamp_minutes(minutes):
    try:
        minutes = int(minutes if minutes is not None else CODE_DEFAULT_MINUTES)
    except (TypeError, ValueError):
        raise InvalidInput("有效期格式错误")
    return max(1, min(CODE_MAX_MINUTES, minutes))


def _clean_scopes(scopes):
    if isinstance(scopes, str):
        scopes = [scopes]
    if not isinstance(scopes, (list, tuple)):
        scopes = []
    result = []
    for item in scopes:
        key = str(item or "").strip()
        if key in SCOPES and key not in result:
            result.append(key)
    # 未勾选时默认只开「成长时间轴」，避免一次放全量
    return result or ["timeline"]


def _mask_code(code):
    return code[:2] + "••" + code[-2:]


# ---------------------------------------------------------------- 6 位实时码
def issue_code(class_id, student_id, minutes=None, scopes=None, max_uses=CODE_MAX_USES):
    """学生生成家长登录码；返回明文码（仅此一次）。"""
    minutes = _clamp_minutes(minutes)
    scope_list = _clean_scopes(scopes)
    try:
        max_uses = int(max_uses or CODE_MAX_USES)
    except (TypeError, ValueError):
        max_uses = CODE_MAX_USES
    max_uses = max(1, min(20, max_uses))
    expires = _iso(_now_dt() + timedelta(minutes=minutes))
    for _ in range(8):
        code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))
        code_hash = _hash(code)
        if db.q("SELECT 1 FROM family_share_codes WHERE code_hash=?", (code_hash,), one=True):
            continue
        code_id = db.uid("fc_")
        db.exec_(
            "INSERT INTO family_share_codes(id,class_id,student_id,code_hash,code_masked,"
            "scope_json,expires_at,max_uses,used_count,status,created_at) "
            "VALUES(?,?,?,?,?,?,?,?,0,'active',?)",
            (code_id, str(class_id), str(student_id), code_hash, _mask_code(code),
             json.dumps(scope_list, ensure_ascii=False), expires, max_uses, db.now()))
        return {"id": code_id, "code": code, "expires_at": expires,
                "scopes": scope_list, "max_uses": max_uses}
    raise InvalidInput("登录码生成失败，请重试")


def _code_status(row):
    if row["status"] != "active":
        return row["status"]
    if _expired(row["expires_at"]):
        return "expired"
    if int(row["used_count"] or 0) >= int(row["max_uses"] or 0):
        return "used_up"
    return "active"


def list_codes(student_id, limit=20):
    rows = db.q("SELECT * FROM family_share_codes WHERE student_id=? "
                "ORDER BY created_at DESC LIMIT ?",
                (str(student_id), int(limit)))
    items = []
    for row in rows:
        items.append({
            "id": row["id"],
            "masked_code": row["code_masked"],
            "scopes": _loads(row["scope_json"], []),
            "expires_at": row["expires_at"],
            "max_uses": int(row["max_uses"] or 0),
            "used_count": int(row["used_count"] or 0),
            "status": _code_status(row),
            "created_at": row["created_at"],
        })
    return items


def revoke_code(student_id, code_id):
    row = db.q("SELECT id FROM family_share_codes WHERE id=? AND student_id=?",
               (str(code_id), str(student_id)), one=True)
    if not row:
        raise NotFound("登录码不存在")
    db.exec_("UPDATE family_share_codes SET status='revoked', revoked_at=? WHERE id=?",
             (db.now(), str(code_id)))
    return True


def _log_view(code_hash, student_id, ip, action, result):
    db.exec_("INSERT INTO family_share_views(ts,code_hash,student_id,ip,action,result) "
             "VALUES(?,?,?,?,?,?)",
             (db.now(), str(code_hash or ""), str(student_id or ""),
              str(ip or ""), action, result))


def verify_code(code, ip=""):
    """校验 6 位码并计一次使用；失败过多 429。返回码记录（含 scopes）。"""
    raw = str(code or "").strip().upper()
    if not raw:
        raise InvalidCode("登录码无效或已失效")
    since = _iso(_now_dt() - timedelta(seconds=VERIFY_FAIL_WINDOW_SECONDS))
    fails = db.q("SELECT COUNT(*) AS n FROM family_share_views WHERE ip=? AND result='fail' "
                 "AND ts>=?", (str(ip or ""), since), one=True)
    if int(fails["n"] or 0) >= VERIFY_FAIL_LIMIT:
        _log_view(_hash(raw), "", ip, "login", "blocked")
        raise TooManyAttempts("尝试次数过多，请稍后再试")
    row = db.q("SELECT * FROM family_share_codes WHERE code_hash=?", (_hash(raw),), one=True)
    if not row:
        _log_view(_hash(raw), "", ip, "login", "fail")
        raise InvalidCode("登录码无效或已失效")
    status = _code_status(row)
    if status != "active":
        _log_view(row["code_hash"], row["student_id"], ip, "login", "fail")
        raise InvalidCode("登录码无效或已失效")
    db.exec_("UPDATE family_share_codes SET used_count=used_count+1 WHERE id=?",
             (row["id"],))
    _log_view(row["code_hash"], row["student_id"], ip, "login", "ok")
    return dict(row)


def get_code(code_id):
    row = db.q("SELECT * FROM family_share_codes WHERE id=?", (str(code_id),), one=True)
    return dict(row) if row else None


def code_alive(code_id):
    """会话续用校验：码未撤销、未过期即有效。

    使用次数只限制「新登录」，不影响已建立的家长会话（避免用满 1 次即掉线）。
    """
    row = get_code(code_id)
    if not row or row["status"] != "active":
        return False
    return not _expired(row["expires_at"])


def code_scopes(row):
    return _loads(row.get("scope_json"), [])


def log_parent_view(code_row, ip, action):
    """家长访问留痕（不存正文）。"""
    if not code_row:
        return
    _log_view(code_row.get("code_hash", ""), code_row.get("student_id", ""), ip, action, "ok")


def list_views(student_id, limit=20):
    """学生查看「最近访问」：只给时间与动作，不回传家长 IP。"""
    rows = db.q("SELECT ts,action,result FROM family_share_views "
                "WHERE student_id=? AND result='ok' ORDER BY ts DESC LIMIT ?",
                (str(student_id), int(limit)))
    labels = {"login": "家长登录", "feed": "查看分享", "home": "查看首页",
              "profile": "查看画像", "timeline": "查看时间轴", "todos": "查看待办",
              "scores": "查看成绩"}
    return [{"ts": r["ts"], "action": r["action"],
             "label": labels.get(r["action"], "查看")} for r in rows]


def _loads(text, default):
    try:
        value = json.loads(text) if text else default
        return default if value is None else value
    except Exception:
        return default


# ---------------------------------------------------------------- 分享项
def _clean_text(text, limit, field):
    value = str(text or "").strip()
    if len(value) > limit:
        raise InvalidInput("%s不能超过 %d 字" % (field, limit))
    return value


def add_item(class_id, student_id, issuer_role, issuer_id="", issuer_name="",
             category="note", title="", content="", days=None):
    """新增分享项：学生只能发 note；班主任发表现/学习/生活/考试/通知。"""
    issuer_role = str(issuer_role or "").strip()
    category = str(category or "").strip()
    if issuer_role == "student":
        category = "note"
    elif issuer_role == "head_teacher":
        if category not in HEAD_TEACHER_CATEGORIES:
            raise InvalidInput("分享类别不在允许范围")
    else:
        raise Forbidden("无分享权限")
    title = _clean_text(title, MAX_TITLE, "标题")
    content = _clean_text(content, MAX_CONTENT, "内容")
    if not title and not content:
        raise InvalidInput("请填写标题或内容")
    expires = None
    if days is not None and str(days) != "":
        try:
            days = int(days)
        except (TypeError, ValueError):
            raise InvalidInput("有效期格式错误")
        days = max(1, min(14, days))
        expires = _iso(_now_dt() + timedelta(days=days))
    item_id = db.uid("fi_")
    now = db.now()
    db.exec_(
        "INSERT INTO family_share_items(id,class_id,student_id,issuer_role,issuer_id,"
        "issuer_name,category,title,content,status,expires_at,created_at,updated_at) "
        "VALUES(?,?,?,?,?,?,?,?,?, 'visible',?,?,?)",
        (item_id, str(class_id), str(student_id), issuer_role, str(issuer_id or ""),
         str(issuer_name or ""), category, title, content, expires, now, now))
    return get_item(item_id)


def get_item(item_id):
    row = db.q("SELECT * FROM family_share_items WHERE id=?", (str(item_id),), one=True)
    return dict(row) if row else None


def _item_view(row):
    return {
        "id": row["id"],
        "category": row["category"],
        "category_label": CATEGORIES.get(row["category"], row["category"]),
        "source": "head_teacher" if row["issuer_role"] == "head_teacher" else "student",
        "source_label": "班主任" if row["issuer_role"] == "head_teacher" else "孩子",
        "issuer_name": row["issuer_name"] or "",
        "title": row["title"] or "",
        "content": row["content"] or "",
        "status": row["status"],
        "created_at": row["created_at"],
        "expires_at": row["expires_at"] or "",
    }


def list_items(student_id, viewer="parent", category="", issuer_role="", limit=100):
    """分享项列表。

    - viewer=parent：只返回 visible 且未过期的条目（不含隐藏/撤销）；
    - viewer=student：返回全部（含班主任条目与学生自己的），供知情与隐藏；
    - viewer=head_teacher：返回指定学生全部条目（用于管理）。
    """
    sql = "SELECT * FROM family_share_items WHERE student_id=?"
    args = [str(student_id)]
    if category:
        sql += " AND category=?"
        args.append(str(category))
    if issuer_role:
        sql += " AND issuer_role=?"
        args.append(str(issuer_role))
    if viewer == "parent":
        sql += " AND status='visible'"
    elif viewer == "student":
        sql += " AND status<>'revoked'"
    sql += " ORDER BY created_at DESC LIMIT ?"
    args.append(int(limit or 100))
    rows = db.q(sql, tuple(args))
    result = []
    for row in rows:
        if row["status"] == "visible" and _expired(row["expires_at"]):
            continue
        result.append(_item_view(row))
    return result


def set_item_status(student_id, item_id, status):
    """学生隐藏 / 恢复班主任分享项（学生自己的条目请用撤回）。"""
    if status not in ("hidden", "visible"):
        raise InvalidInput("状态不合法")
    row = db.q("SELECT * FROM family_share_items WHERE id=? AND student_id=?",
               (str(item_id), str(student_id)), one=True)
    if not row:
        raise NotFound("分享不存在")
    if row["issuer_role"] != "head_teacher":
        raise Forbidden("只能设置班主任分享的可见性")
    db.exec_("UPDATE family_share_items SET status=?, updated_at=? WHERE id=?",
             (status, db.now(), str(item_id)))
    return get_item(item_id)


def revoke_item(item_id, issuer_role, issuer_id="", student_id=None):
    """撤回分享项：班主任撤回自己发布的；学生删除自己发布的。"""
    row = db.q("SELECT * FROM family_share_items WHERE id=?", (str(item_id),), one=True)
    if not row:
        raise NotFound("分享不存在")
    if student_id and str(row["student_id"]) != str(student_id):
        raise Forbidden("越权操作")
    if row["issuer_role"] != issuer_role:
        raise Forbidden("越权操作")
    if issuer_role == "head_teacher" and str(row["issuer_id"]) != str(issuer_id):
        raise Forbidden("只能撤回自己发布的分享")
    db.exec_("UPDATE family_share_items SET status='revoked', updated_at=? WHERE id=?",
             (db.now(), str(item_id)))
    return True


# ---------------------------------------------------------------- 成绩授权申请
def _score_status(row):
    status = row["status"]
    if status == "approved" and _expired(row["expires_at"]):
        return "expired"
    return status


def _score_view(row):
    return {
        "id": row["id"],
        "status": _score_status(row),
        "status_label": SCORE_REQUEST_STATUS.get(_score_status(row), "未知"),
        "requester_name": row["requester_name"] or "家长",
        "reason": row["reason"] or "",
        "teacher_note": row["teacher_note"] or "",
        "student_note": row["student_note"] or "",
        "expires_at": row["expires_at"] or "",
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def create_score_request(class_id, student_id, requester_id="", requester_name="家长",
                         reason=""):
    """家长提出成绩查看申请；同学存在未结申请时幂等返回原单。"""
    reason = _clean_text(reason, MAX_REASON, "申请说明")
    for row in db.q("SELECT * FROM family_score_requests WHERE student_id=? "
                    "AND status IN ('pending_teacher','pending_student','approved') "
                    "ORDER BY created_at DESC", (str(student_id),)):
        if _score_status(row) in ("pending_teacher", "pending_student", "approved"):
            return _score_view(row)
    request_id = db.uid("sr_")
    now = db.now()
    db.exec_(
        "INSERT INTO family_score_requests(id,class_id,student_id,requester_id,"
        "requester_name,reason,status,teacher_note,student_note,decided_by,"
        "created_at,updated_at) VALUES(?,?,?,?,?,?, 'pending_teacher','','','',?,?)",
        (request_id, str(class_id), str(student_id), str(requester_id or ""),
         str(requester_name or "家长"), reason, now, now))
    return _score_view(db.q("SELECT * FROM family_score_requests WHERE id=?",
                            (request_id,), one=True))


def list_score_requests(class_id=None, student_id=None, status=None, limit=100):
    sql = "SELECT * FROM family_score_requests WHERE 1=1"
    args = []
    if class_id:
        sql += " AND class_id=?"
        args.append(str(class_id))
    if student_id:
        sql += " AND student_id=?"
        args.append(str(student_id))
    if status:
        sql += " AND status=?"
        args.append(str(status))
    sql += " ORDER BY created_at DESC LIMIT ?"
    args.append(int(limit or 100))
    return [_score_view(r) for r in db.q(sql, tuple(args))]


def get_score_request(request_id):
    row = db.q("SELECT * FROM family_score_requests WHERE id=?", (str(request_id),), one=True)
    return dict(row) if row else None


def teacher_decide(request_id, approve, actor="", note=""):
    """班主任确认：同意则转「待学生同意」，不同意直接驳回。"""
    row = get_score_request(request_id)
    if not row:
        raise NotFound("申请不存在")
    if row["status"] != "pending_teacher":
        raise InvalidInput("该申请不在待确认状态")
    status = "pending_student" if approve else "rejected"
    db.exec_("UPDATE family_score_requests SET status=?, teacher_note=?, decided_by=?, "
             "updated_at=? WHERE id=?",
             (status, _clean_text(note, MAX_REASON, "备注"), str(actor or ""),
              db.now(), str(request_id)))
    return _score_view(get_score_request(request_id))


def student_decide(request_id, approve, student_id, note=""):
    """学生本人同意 / 拒绝；同意后授权 30 天。"""
    row = get_score_request(request_id)
    if not row:
        raise NotFound("申请不存在")
    if str(row["student_id"]) != str(student_id):
        raise Forbidden("只能处理自己的申请")
    if row["status"] != "pending_student":
        raise InvalidInput("该申请不在待学生同意状态")
    if approve:
        expires = _iso(_now_dt() + timedelta(days=SCORE_GRANT_DAYS))
        status = "approved"
    else:
        expires = None
        status = "rejected"
    db.exec_("UPDATE family_score_requests SET status=?, student_note=?, expires_at=?, "
             "updated_at=? WHERE id=?",
             (status, _clean_text(note, MAX_REASON, "备注"), expires, db.now(),
              str(request_id)))
    return _score_view(get_score_request(request_id))


def revoke_score_grant(request_id, student_id=None, by_parent=False):
    row = get_score_request(request_id)
    if not row:
        raise NotFound("申请不存在")
    if student_id and str(row["student_id"]) != str(student_id):
        raise Forbidden("只能撤销自己的授权")
    db.exec_("UPDATE family_score_requests SET status='revoked', updated_at=? WHERE id=?",
             (db.now(), str(request_id)))
    return True


def score_access(student_id):
    """家长当前是否具备成绩查看权限（approved 且未过期）。"""
    for row in db.q("SELECT * FROM family_score_requests WHERE student_id=? "
                    "AND status='approved' ORDER BY created_at DESC", (str(student_id),)):
        if not _expired(row["expires_at"]):
            return True
    return False


def latest_score_request(student_id):
    rows = db.q("SELECT * FROM family_score_requests WHERE student_id=? "
                "ORDER BY created_at DESC LIMIT 1", (str(student_id),))
    return _score_view(rows[0]) if rows else None

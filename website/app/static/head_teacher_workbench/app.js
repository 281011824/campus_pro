/* 班主任德育工作台 · 交互（八模块） */
(function () {
  'use strict';
  var S = { sid: '', cid: '', name: '', view: 'home', weekly: null, kind: '', watching: null,
            canViewStudents: false, canViewData: true,
            focusItems: null, students: null, feedbackItems: null, feedbackSummary: null,
            pendingCount: null, todayAbsent: null,
            growthSid: '', growthData: null, growthFilter: 'all', growthDim: '', growthTerm: '',
            reportData: null, ga: null, gaView: [],
            spaceKind: 'seat', spaceData: null, spacePick: '',
            moralData: null, moralView: 'class', moralSort: 'id', moralPeriod: 'month',
            moralMonth: '', moralTerm: '', moralTerms: null };
  var TITLES = {
    home: ['小秘书', '今日待办 · 班级态势 · 重点学生 · 科任反馈'],
    students: ['成长档案', '五维记录、成长时间轴与学期档案'],
    space: ['班级空间', '座位表与寝室表，拖拽卡片即可排位'],
    attendance: ['出勤统计', '本周出勤趋势、今日未到与请假'],
    learning: ['学情预警', '需关注学生、作业提交与考试成绩'],
    moral: ['德育量化', '行为事件确认与德育积分台账'],
    affairs: ['班务减负', '本周班务事项与转介回执'],
    timetable: ['课堂天地', '教务处排定的本班级课程表（只读）'],
    family: ['家校协同', '沟通留痕登记与记录查询'],
    data: ['数据备份', '学生、教师、成绩的 Excel 维护入口']
  };
  var CATS = ['归寝异常', '缺勤关注', '学业联系', '行为观察', '家长告知', '其他'];
  var WEEK = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  var loaded = {};

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  /* 学号统一为纯数字 6 位：T2607003 → 260703，已有 6 位正式学号优先复用 */
  function stuNo(x) {
    if (!x) { return ''; }
    var no = String(x.student_no || '').replace(/\D/g, '');
    if (no) { return no.length >= 7 ? no.slice(0, 4) + no.slice(-2) : no; }
    var id = String(x.student_id || '');
    var d = id.replace(/\D/g, '');
    if (d.length >= 7) { return d.slice(0, 4) + d.slice(-2); }
    if (/[A-Za-z]/.test(id) && d) {
      var cls = String(x.class_id || '').replace(/\D/g, '');
      var seq = d.replace(/^0+/, '').slice(-2);
      if (cls.length >= 4 && seq) { return cls.slice(0, 4) + ('0' + seq).slice(-2); }
    }
    return d || id;
  }
  var tm = null;
  function toast(msg) {
    var t = $('toast'); t.textContent = msg; t.style.display = 'block';
    clearTimeout(tm); tm = setTimeout(function () { t.style.display = 'none'; }, 3000);
  }
  async function api(path, body, method) {
    var opt = { method: method || (body ? 'POST' : 'GET'), credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' } };
    if (body) { opt.body = JSON.stringify(body); }
    try {
      var r = await fetch(path, opt);
      if (r.status === 401) { location.href = '/api/v1/login?next=' + encodeURIComponent(location.pathname); return null; }
      var j = await r.json();
      if (!r.ok || j.code !== 0) { toast(j.error || '请求失败，请稍后再试'); return null; }
      return j.data;
    } catch (e) { toast('网络异常，请检查连接'); return null; }
  }
  function na(v, unit) {
    if (v === null || v === undefined || v === '') { return { t: '暂不可用', cls: ' na' }; }
    return { t: v + (unit || ''), cls: '' };
  }
  function empty(text) { return '<div class="empty">' + esc(text) + '</div>'; }
  function badge(id, text, cls) { var el = $(id); if (el) { el.textContent = text; el.className = 'badge ' + (cls || ''); } }
  function kpi(label, value, note) {
    return '<div class="kpi"><div class="k">' + esc(label) + '</div><div class="v' + value.cls + '">' +
      esc(value.t) + '</div><div class="s">' + esc(note) + '</div></div>';
  }

  /* ---------------- 班主任小秘书 ---------------- */
  async function loadHome() {
    if (!S.canViewStudents) {
      var msg = '仅本班班主任可查看本班学生信息';
      $('kpis').innerHTML = empty(msg);
      $('weeklyBody').innerHTML = empty(msg);
      $('watchBody').innerHTML = empty('');
      $('todoBody').innerHTML = empty('');
      $('focusBody').innerHTML = empty('');
      $('fbBody').innerHTML = empty('');
      $('homeAlerts').innerHTML = '';
      badge('weeklyBadge', '—', ''); badge('watchBadge', '—', ''); badge('todoBadge', '—', '');
      badge('focusBadge', '—', ''); badge('fbBadge', '—', '');
      $('btnArchive').disabled = true;
      return;
    }
    loadWeekly(); loadWatch(); loadTodo();
    loadFocus(); loadFeedback(); loadAlerts();
    var d = await api('/api/v1/growth/numbers?session_id=' + encodeURIComponent(S.sid));
    var n = d && d.data ? d.data : null;
    $('kpis').innerHTML = [
      kpi('出勤率', na(n && n.attendance_rate, '%'), '本周考勤'),
      kpi('需关注', na(n && n.attention_count, ' 人'), '命中关注规则'),
      kpi('德育积分', n && n.moral_delta != null ? { t: (n.moral_delta >= 0 ? '+' : '') + n.moral_delta + ' 分', cls: '' } : { t: '暂不可用', cls: ' na' }, '本周已确认'),
      kpi('归寝异常', na(n && n.dorm_anomaly, ' 人次'), '晚寝异常'),
      kpi('本周请假', na(n && n.leave_count, ' 人次'), '已审批请假')
    ].join('');
  }

  async function loadWeekly() {
    var d = await api('/api/v1/report/weekly?session_id=' + encodeURIComponent(S.sid));
    S.weekly = d && d.card ? d.card : null;
    var c = S.weekly, body = $('weeklyBody');
    if (!c) { body.innerHTML = empty('周报暂时无法生成'); badge('weeklyBadge', '不可用', 'danger'); return; }
    var main = [], notes = [];
    (c.lines || []).forEach(function (t, i) {
      var text = String(t);
      if (i > 0 && (/^(·|数据源|未经确认|说明)/.test(text) || /双轨纪律|未就绪|口径/.test(text))) {
        notes.push(text); return;
      }
      main.push(text);
    });
    body.innerHTML = '<div class="weekly">' + main.map(function (t) {
      return '<p>' + esc(t) + '</p>';
    }).join('') + (notes.length ? '<details><summary>数据口径</summary>' +
      notes.map(function (t) { return '<p>' + esc(t) + '</p>'; }).join('') + '</details>' : '') + '</div>';
    var archived = c.status === 'archived';
    var unavailable = c.status === 'unavailable';
    badge('weeklyBadge', archived ? '已归档' : (unavailable ? '不可用' : '待确认'),
      archived ? 'ok' : (unavailable ? 'danger' : 'warn'));
    var b = $('btnArchive'); b.disabled = archived || unavailable; b.dataset.rid = c.report_id || '';
  }
  async function archive() {
    var rid = $('btnArchive').dataset.rid;
    if (!rid) { return; }
    if (!confirm('确认归档本周周报？归档后不再修改。')) { return; }
    var d = await api('/api/v1/report/archive', { session_id: S.sid, report_id: rid });
    if (d) { toast('已归档'); loadWeekly(); }
  }

  async function loadWatch() {
    var d = await api('/api/v1/report/watchlist?session_id=' + encodeURIComponent(S.sid));
    S.watching = d && d.card ? (d.card.items || []) : null;
    renderWatch($('watchBody'), $('watchBadge'), 8);
  }
  function renderWatch(body, badgeEl, limit) {
    var list = S.watching;
    if (!list) { body.innerHTML = empty('需关注清单暂时不可用'); if (badgeEl) { badgeEl.textContent = '不可用'; badgeEl.className = 'badge danger'; } return; }
    if (badgeEl) { badgeEl.textContent = list.length ? list.length + ' 人' : '暂无'; badgeEl.className = 'badge ' + (list.length ? 'warn' : 'ok'); }
    if (!list.length) { body.innerHTML = empty('本班暂无需要关注的学生'); return; }
    var rows = limit ? list.slice(0, limit) : list;
    body.innerHTML = '<table><thead><tr><th>学生</th><th>关注点</th><th>状态</th><th>处理</th></tr></thead><tbody>' +
      rows.map(function (x) {
        return '<tr><td>' + esc(x.name_masked || x.student_id) + '</td><td>' + esc(x.mark) +
          '<div class="row-hint">' + esc(x.action) + '</div></td><td>' + esc(x.status) + '</td>' +
          '<td><div class="tools"><select data-sel="' + esc(x.student_id) + '">' +
          CATS.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('') +
          '</select><button type="button" class="btn sm" data-refer="' + esc(x.student_id) + '">转介</button></div></td></tr>';
      }).join('') + '</tbody></table>';
  }

  async function loadTodo() {
    var d = await api('/api/v1/todo/list?session_id=' + encodeURIComponent(S.sid));
    var body = $('todoBody');
    if (!d) { body.innerHTML = empty('待办暂时不可用'); badge('todoBadge', '不可用', 'danger'); return; }
    var items = d.items || [];
    badge('todoBadge', items.length ? items.length + ' 项' : '暂无', items.length ? 'warn' : 'ok');
    if (!items.length) { body.innerHTML = empty('本周暂无待办'); return; }
    body.innerHTML = '<table><thead><tr><th>时间</th><th>类型</th><th>事由</th><th>说明</th><th>操作</th></tr></thead><tbody>' +
      items.slice(0, 6).map(function (x) {
        return '<tr><td>' + esc((x.ts || '').replace('T', ' ').slice(5, 16)) + '</td><td>' +
          esc((d.kinds && d.kinds[x.kind]) || x.kind) + '</td><td>' + esc(x.category) + '</td><td>' +
          esc(x.fact) + '</td><td><button type="button" class="btn sm" data-close="' + esc(x.id) + '">完成</button></td></tr>';
      }).join('') + '</tbody></table>';
  }

  /* ---------------- 小秘书 · 提醒条 ---------------- */
  function alertChip(jump, num, label, cls) {
    var v = (num === null || num === undefined) ? '—' : num;
    return '<button type="button" class="alert-chip ' + (cls || '') + '" data-jump="' + esc(jump) + '">' +
      '<b>' + esc(v) + '</b><span>' + esc(label) + '</span></button>';
  }
  function renderAlerts() {
    var focusN = S.focusItems ? S.focusItems.length : null;
    var unread = S.feedbackSummary ? S.feedbackSummary.unread : null;
    $('homeAlerts').innerHTML = [
      alertChip('students', S.pendingCount, '待确认记录', S.pendingCount ? 'warn' : ''),
      alertChip('home-focus', focusN, '重点学生', focusN ? 'focus' : ''),
      alertChip('home-feedback', unread, '科任反馈未读', unread ? 'focus' : ''),
      alertChip('attendance', S.todayAbsent, '今日缺勤', S.todayAbsent ? 'danger' : '')
    ].join('');
  }
  async function loadAlerts() {
    var ov = await api('/api/v1/growth360/class/overview?class_id=' + encodeURIComponent(S.cid));
    S.pendingCount = ov && ov.stats ? ov.stats.pending : null;
    var at = await api('/api/v1/attendance/week?class_id=' + encodeURIComponent(S.cid));
    S.todayAbsent = at && at.today && at.today.absent ? at.today.absent.length : null;
    renderAlerts();
  }

  /* ---------------- 小秘书 · 重点学生标记 ---------------- */
  async function loadFocus() {
    var d = await api('/api/v1/assistant/focus?class_id=' + encodeURIComponent(S.cid));
    if (!d) { $('focusBody').innerHTML = empty('重点学生标记暂时不可用'); badge('focusBadge', '不可用', 'danger'); return; }
    S.focusItems = d.items || [];
    fillTagOptions(d.tags || []);
    renderFocus();
    fillFocusStudents();
    renderAlerts();
  }
  function fillTagOptions(tags) {
    var sel = $('focusTag');
    if (!sel || sel.dataset.filled === '1' || !tags.length) { return; }
    sel.innerHTML = tags.map(function (t) { return '<option>' + esc(t) + '</option>'; }).join('');
    sel.dataset.filled = '1';
  }
  async function fillFocusStudents() {
    if (!S.students) {
      var d = await api('/api/v1/students?class_id=' + encodeURIComponent(S.cid));
      S.students = d && d.items ? d.items : [];
    }
    var sel = $('focusStudent');
    if (!sel || sel.dataset.filled === '1') { return; }
    sel.innerHTML = '<option value="">选择学生</option>' + S.students.map(function (x) {
      return '<option value="' + esc(x.student_id) + '">' +
        esc((x.name || '') + ' ' + stuNo(x)) + '</option>';
    }).join('');
    sel.dataset.filled = '1';
  }
  function renderFocus() {
    var list = S.focusItems || [];
    badge('focusBadge', list.length ? list.length + ' 项' : '暂无', list.length ? 'warn' : 'ok');
    if (!list.length) {
      $('focusBody').innerHTML = empty('暂无重点标记；选择学生与标签后点「标记」');
      return;
    }
    $('focusBody').innerHTML = '<table><thead><tr><th>学生</th><th>标签</th><th>说明</th><th>操作</th></tr></thead><tbody>' +
      list.map(function (x) {
        return '<tr><td>' + esc(x.student_name || stuNo(x)) +
          '<div class="row-hint">' + esc(stuNo(x)) + '</div></td>' +
          '<td><span class="tag-pill">' + esc(x.tag) + '</span></td>' +
          '<td>' + esc(x.note || '—') + '</td>' +
          '<td><button type="button" class="btn sm ghost" data-focus-del="' + esc(x.id) + '">移除</button></td></tr>';
      }).join('') + '</tbody></table>';
  }
  async function addFocus() {
    var sid = $('focusStudent').value;
    var tag = $('focusTag').value;
    if (!sid) { toast('请先选择学生'); return; }
    if (!tag) { toast('请选择标签'); return; }
    var note = prompt('补充说明（可选）', '');
    if (note === null) { return; }
    var d = await api('/api/v1/assistant/focus',
      { class_id: S.cid, student_id: sid, tag: tag, note: note });
    if (d) {
      S.focusItems = d.items || [];
      renderFocus(); renderAlerts();
      toast(d.created === false ? '已更新该标签备注' : '已标记，科任教师可见');
    }
  }
  async function removeFocus(id) {
    if (!confirm('移除该重点标记？')) { return; }
    var d = await api('/api/v1/assistant/focus/remove', { class_id: S.cid, mark_id: id });
    if (d) { S.focusItems = d.items || []; renderFocus(); renderAlerts(); toast('已移除'); }
  }

  /* ---------------- 小秘书 · 科任反馈 ---------------- */
  async function loadFeedback() {
    var d = await api('/api/v1/assistant/feedback?class_id=' + encodeURIComponent(S.cid));
    if (!d) { $('fbBody').innerHTML = empty('科任反馈暂时不可用'); badge('fbBadge', '不可用', 'danger'); return; }
    S.feedbackItems = d.items || [];
    S.feedbackSummary = d.summary || { total: 0, unread: 0 };
    renderFeedback();
    renderAlerts();
  }
  function renderFeedback() {
    var list = S.feedbackItems || [];
    var sum = S.feedbackSummary || {};
    var unread = sum.unread || 0;
    badge('fbBadge', list.length ? (unread ? unread + ' 条未读' : list.length + ' 条') : '暂无',
      unread ? 'warn' : (list.length ? 'ok' : ''));
    if (!list.length) {
      $('fbBody').innerHTML = empty('暂无科任反馈；教师提交课堂或作业点评后在此汇总');
      return;
    }
    $('fbBody').innerHTML = '<ul class="fb-list">' + list.slice(0, 8).map(function (x) {
      var who = x.student_name || x.student_id || '全班';
      return '<li class="fb-item' + (x.status === 'new' ? ' new' : '') + '">' +
        '<div class="fb-top"><b>' + esc(who) + '</b>' +
        '<span class="fb-kind">' + esc(x.kind) + '</span>' +
        '<em>' + esc((x.ts || '').replace('T', ' ').slice(5, 16)) + '</em></div>' +
        '<p>' + esc(x.content) + '</p>' +
        '<div class="fb-foot"><span>' + esc(x.teacher_name || x.teacher_userid || '科任教师') + '</span>' +
        (x.status === 'new'
          ? '<button type="button" class="btn sm" data-fb-read="' + esc(x.id) + '">知晓</button>'
          : '<span class="fb-read">已读</span>') +
        '</div></li>';
    }).join('') + '</ul>';
  }
  async function readFeedback(id) {
    var d = await api('/api/v1/assistant/feedback/read', { class_id: S.cid, comment_id: id });
    if (d) { S.feedbackSummary = d.summary || S.feedbackSummary; loadFeedback(); }
  }

  /* ---------------- 成长档案 ---------------- */
  var DIMS = [];

  function lvCls(lv) { return lv ? 'lv-' + lv : 'lv-none'; }
  function lvTxt(lv) { return lv || '—'; }
  function cnDate(s) {
    var m = String(s || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? m[1] + '年' + m[2] + '月' + m[3] + '日' : String(s || '');
  }
  function dimDots(levels) {
    return DIMS.map(function (d) {
      var lv = levels[d.id];
      return '<i class="gdot ' + lvCls(lv) + '" title="' + esc(d.name + '：' + (lv || '证据不足')) + '">' +
        esc(lv || '·') + '</i>';
    }).join('');
  }

  async function loadDims() {
    if (DIMS.length) { return DIMS; }
    var d = await api('/api/v1/growth360/dimensions');
    DIMS = (d && d.dimensions) || [];
    return DIMS;
  }

  async function loadStudents() {
    await loadDims();
    var q = $('stuSearch').value.trim().toLowerCase();
    var d = await api('/api/v1/growth360/class/overview?class_id=' + encodeURIComponent(S.cid));
    if (!d) { $('studentsBody').innerHTML = empty('成长档案加载失败'); return; }
    S.ga = d;
    $('gaKpis').innerHTML = [
      '<div class="kpi"><div class="k">班级学生</div><div class="v">' + d.total + '</div><div class="s">' + esc(d.term) + '</div></div>',
      '<div class="kpi"><div class="k">需关注</div><div class="v">' + d.stats.attention + '</div><div class="s">待确认或证据缺口</div></div>',
      '<div class="kpi"><div class="k">待确认</div><div class="v">' + d.stats.pending + '</div><div class="s">任课 / 企业提交</div></div>',
      '<div class="kpi"><div class="k">无记录</div><div class="v">' + d.stats.empty + '</div><div class="s">可先记一条</div></div>'
    ].join('');
    $('gaFilters').innerHTML = [
      ['all', '全部', d.total], ['attention', '需关注', d.stats.attention],
      ['pending', '待确认', d.stats.pending], ['empty', '无记录', d.stats.empty]
    ].map(function (x) {
      return '<button type="button" class="ga-filter' + (S.growthFilter === x[0] ? ' on' : '') +
        '" data-gf="' + x[0] + '">' + x[1] + ' <b>' + x[2] + '</b></button>';
    }).join('');
    S.gaView = (d.items || []).filter(function (x) {
      if (q && (x.name || '').toLowerCase().indexOf(q) < 0 &&
          stuNo(x).toLowerCase().indexOf(q) < 0) { return false; }
      if (S.growthFilter === 'attention') { return x.attention; }
      if (S.growthFilter === 'pending') { return x.pending > 0; }
      if (S.growthFilter === 'empty') { return x.count === 0; }
      return true;
    });
    renderRoster();
    if (!S.growthSid || !S.gaView.some(function (x) { return x.student_id === S.growthSid; })) {
      S.growthSid = S.gaView.length ? S.gaView[0].student_id : '';
      S.growthTerm = '';
    }
    if (S.growthSid) { loadGrowthStudent(S.growthSid, S.growthTerm); }
    else { $('gaDetail').innerHTML = empty('没有匹配的学生'); }
  }

  function renderRoster() {
    var arr = S.gaView || [];
    $('gaRosterBadge').textContent = arr.length + ' 人';
    if (!arr.length) { $('studentsBody').innerHTML = empty('没有匹配的学生'); return; }
    $('studentsBody').innerHTML = arr.map(function (x) {
      var tags = '';
      if (x.behaviors && x.behaviors.length) {
        tags = '<span class="ga-tags">' + x.behaviors.slice(0, 3).map(function (b) {
          return '<i class="ga-behavior" title="' + esc(b.label) + ' · 已确认 ' +
            b.count + ' 次">' + esc(b.label) + '</i>';
        }).join('') + (x.behaviors.length > 3
          ? '<i class="ga-behavior">+' + (x.behaviors.length - 3) + '</i>' : '') + '</span>';
      }
      return '<div class="ga-stu' + (x.student_id === S.growthSid ? ' on' : '') + '" data-stu="' +
        esc(x.student_id) + '">' +
        '<span class="ga-ava">' + esc((x.name || '?').slice(0, 1)) + '</span>' +
        '<span class="ga-meta"><b>' + esc(x.name) + '<em>' + esc(stuNo(x)) + '</em></b>' +
        '<span class="ga-sub">' + x.count + ' 条成长' +
        (x.behavior_count ? ' · <b class="ga-beh-num">' + x.behavior_count + ' 条行为</b>' : '') +
        (x.flag ? '<i class="ga-flag">' + esc(x.flag) + '</i>' : '') + '</span>' + tags +
        '</span>' +
        '<span class="ga-dots">' + dimDots(x.levels) + '</span></div>';
    }).join('');
  }

  async function loadGrowthStudent(sid, term) {
    S.growthSid = sid;
    S.growthDim = '';
    S.growthTerm = term || '';
    $('gaDetail').innerHTML = '<div class="loading">加载中…</div>';
    var d = await api('/api/v1/growth360/' + encodeURIComponent(sid) +
      '?class_id=' + encodeURIComponent(S.cid) +
      (S.growthTerm ? '&term=' + encodeURIComponent(S.growthTerm) : ''));
    if (!d) { $('gaDetail').innerHTML = empty('档案加载失败'); return; }
    S.growthData = d;
    document.querySelectorAll('#studentsBody .ga-stu').forEach(function (el) {
      el.className = 'ga-stu' + (el.dataset.stu === sid ? ' on' : '');
    });
    renderGrowthDetail();
    loadPortrait(sid);
  }

  async function loadPortrait(sid) {
    var box = $('gaPortrait');
    if (!box) { return; }
    var d = await api('/api/v1/growth/portrait?class_id=' + encodeURIComponent(S.cid) +
      '&student_id=' + encodeURIComponent(sid));
    if (!d) {
      box.innerHTML = '<div class="ga-panel-head"><b>测评画像</b><span>—</span></div>' +
        '<p class="ga-note">画像暂不可用</p>';
      return;
    }
    if (!d.available) {
      box.innerHTML = '<div class="ga-panel-head"><b>测评画像</b><span>' +
        (d.granted ? '暂无画像' : '未授权') + '</span></div>' +
        '<p class="ga-note">' + (d.granted ?
          '学生已授权，但本学期还没有完成的测评画像。' :
          '测评画像属学生个人数据，需学生在「隐私与数据权利」中授权后才可见。') + '</p>';
      return;
    }
    var latest = d.latest || {};
    var dims = (latest.dimensions || []).map(function (x) {
      return '<div class="ga-pf-row"><span>' + esc(x.name) + '</span>' +
        '<span class="bar"><i style="width:' + Math.max(2, x.value) + '%"></i></span>' +
        '<b>' + esc(x.value) + '</b></div>';
    }).join('');
    var tags = (latest.tags || []).map(function (t) {
      return '<span class="ga-chip ' + (t.label === '优势' ? 'ok' : 'warn') + '">' +
        esc(t.label) + ' · ' + esc(t.name) + '</span>';
    }).join('');
    box.innerHTML = '<div class="ga-panel-head"><b>测评画像</b><span>学生已授权</span></div>' +
      '<div class="ga-pf">' + dims + '</div>' +
      (tags ? '<div class="ga-chips" style="margin-top:8px">' + tags + '</div>' : '') +
      '<p class="ga-note">' + esc(latest.term) + ' 学期测评；只呈现五维分值与标签，不含总分与排名。</p>';
  }

  function renderGrowthDetail() {
    var d = S.growthData;
    if (!d) { return; }
    var s = d.student, c = d.counts, report = d.report;
    var covered = d.dims.filter(function (x) { return x.level; }).length;
    var dimsHtml = d.dims.map(function (x) {
      return '<button type="button" class="ga-dim' + (S.growthDim === x.id ? ' on' : '') +
        '" data-gdim="' + x.id + '">' +
        '<span class="ga-dim-top"><span>' + esc(x.short) + '</span><b class="' + lvCls(x.level) + '">' +
        lvTxt(x.level) + '</b></span>' +
        '<span class="bar"><i style="width:' + Math.max(4, x.coverage) + '%"></i></span>' +
        '<em class="ga-dim-meta">' + x.count + ' 条记录 · ' +
        (x.progress ? '较上学期 ' + x.progress : '暂无对比') + '</em></button>';
    }).join('');
    var list = (d.timeline || []).filter(function (x) { return !S.growthDim || x.dim === S.growthDim; });
    var beh = d.behavior || [];
    var behHtml = beh.length ? '<div class="ga-beh-list">' + beh.slice(0, 6).map(function (x) {
      var pts = Number(x.points) || 0;
      return '<div class="ga-beh">' +
        '<span class="ga-beh-date">' + esc(cnDate(x.event_date)) + '</span>' +
        '<div class="ga-beh-main"><b>' + esc(x.category || '行为记录') + '</b>' +
        '<em>' + esc(x.fact || '') + (x.source ? ' · ' + esc(x.source) : '') + '</em></div>' +
        '<span class="ga-beh-pts ' + (pts < 0 ? 'neg' : 'pos') + '">' +
        (pts > 0 ? '+' : '') + pts + '</span></div>';
    }).join('') + (beh.length > 6
      ? '<p class="ga-note">另有 ' + (beh.length - 6) + ' 条行为记录</p>' : '') + '</div>' :
      '<p class="ga-note">本学期暂无已确认的德育 / 巡查行为记录。</p>';
    var tlHtml = list.length ? list.map(function (x) {
      var actions = x.status === 'pending' ?
        '<span class="ga-ti-act"><button type="button" class="btn sm" data-gconfirm="' + esc(x.id) +
        '">确认</button><button type="button" class="btn sm ghost" data-greturn="' + esc(x.id) +
        '">退回</button></span>' : '';
      var tag = x.status === 'confirmed' ? 'pos' : x.status === 'pending' ? 'pending' : 'neg';
      return '<div class="ga-ti"><span class="ga-ti-date">' + esc(cnDate(x.date)) + '</span>' +
        '<div class="ga-ti-main"><div class="ga-ti-title"><b>' + esc(x.title) + '</b>' +
        '<span class="tag ' + tag + '">' + esc(x.status_text) + '</span></div>' +
        '<p>' + esc(x.dim_name) + ' · ' + esc(x.sub_item) + '</p>' +
        '<em>佐证：' + esc(x.evidence || '待补充') + ' · 来源：' + esc(x.source) + '</em>' +
        actions + '</div></div>';
    }).join('') : empty(S.growthDim ? '该维度本学期暂无记录' : '本学期暂无记录，可从一次班会或一次实训开始');
    var att = d.attendance || {};
    var termOptions = (d.terms || [d.term]).map(function (t) {
      return '<option value="' + esc(t) + '"' + (t === d.term ? ' selected' : '') + '>' + esc(t) + '</option>';
    }).join('');
    var certs = d.certificates || [];
    var certHtml = certs.length ? '<div class="ga-cert-list">' + certs.slice(0, 4).map(function (x) {
      var statusText = { confirmed: '已确认', pending: '待确认', returned: '退回补证' }[x.status] || x.status;
      return '<div class="ga-cert-item"><b>' + esc(x.name) + (x.level ? ' · ' + esc(x.level) : '') + '</b>' +
        '<span>' + esc(x.issued_on) + ' · ' + esc(x.issuer || '发证机构未填写') + ' · ' + esc(statusText) + '</span>' +
        '<span>佐证：' + esc(x.evidence || '待补充') + '</span></div>';
    }).join('') + (certs.length > 4 ? '<p class="ga-note">另有 ' + (certs.length - 4) + ' 条已登记证书</p>' : '') +
      '</div>' : '<p class="ga-note">本学期暂无证书记录，可按证书正文登记。</p>';
    $('gaDetail').innerHTML =
      '<div class="ga-hero">' +
      '<span class="ga-bigava">' + esc((s.name || '?').slice(0, 1)) + '</span>' +
      '<div class="ga-hero-main"><h3>' + esc(s.name) + ' <em>' + esc(stuNo(s)) + '</em></h3>' +
      '<div class="ga-chips">' +
      (s.gender ? '<span class="ga-chip">' + esc(s.gender) + '</span>' : '') +
      '<span class="ga-chip">' + esc(S.cid) + ' 班</span>' +
      '<span class="ga-chip">' + esc(d.term) + '</span>' +
      '<span class="ga-chip ok">已确认 ' + c.confirmed + ' 条</span>' +
      (c.pending ? '<span class="ga-chip warn">待确认 ' + c.pending + ' 条</span>' : '') +
      '</div></div>' +
      '<div class="tools"><select class="ga-term" data-gterm aria-label="选择学期">' + termOptions + '</select>' +
      '<button type="button" class="btn sm" data-cert-add>+ 证书</button>' +
      '<button type="button" class="btn sm primary" data-growth-add>+ 随手记</button></div></div>' +
      '<div class="ga-dims">' + dimsHtml + '</div>' +
      '<div class="ga-cols"><div class="ga-panel">' +
      '<div class="ga-panel-head"><b>成长时间轴</b><span>' + list.length +
      ' 条' + (S.growthDim ? ' · 已筛选' : '') + '</span></div>' +
      '<div class="ga-tl">' + tlHtml + '</div></div>' +
      '<div class="ga-side"><div class="ga-panel">' +
      '<div class="ga-panel-head"><b>本学期概览</b><span>' + esc(d.term) + '</span></div>' +
      '<div class="ga-sum"><div><b>' + c.confirmed + '</b><span>已确认</span></div>' +
      '<div><b>' + c.pending + '</b><span>待确认</span></div>' +
      '<div><b>' + covered + '/5</b><span>维度覆盖</span></div></div>' +
      '<p class="ga-note">近 7 日出勤：实到 ' + (att.present || 0) + ' 天 · 请假 ' +
      (att.leave || 0) + ' 天 · 未到 ' + (att.absent || 0) + ' 天。</p></div>' +
      '<div class="ga-panel"><div class="ga-panel-head"><b>行为记录</b>' +
      '<span>' + beh.length + ' 条</span></div>' + behHtml +
      '<p class="ga-note">来自德育登记与教官寝管巡查，只读引用。</p></div>' +
      '<div class="ga-panel" id="gaPortrait"><div class="ga-panel-head"><b>测评画像</b>' +
      '<span>加载中…</span></div><p class="ga-note">正在读取学生授权状态…</p></div>' +
      '<div class="ga-panel"><div class="ga-panel-head"><b>学期成长报告</b>' +
      '<span class="tag ' + (report ? (report.status === 'published' ? 'pos' : 'pending') : '') + '">' +
      esc(report ? report.status_text : '未生成') + '</span></div>' +
      '<p class="ga-note">' + (report ? 'v' + report.version + ' · ' +
        (report.status === 'published' ? '已发布并冻结，历史版本已保留' : '草稿可编辑，发布后冻结') :
        '按本学期已确认记录汇总五维、代表性事件与证书。') + '</p>' +
      '<div class="ga-actions"><button type="button" class="btn sm" data-report-open>' +
      (report ? '查看 / 编辑报告' : '生成学期报告') + '</button></div></div>' +
      '<div class="ga-panel"><div class="ga-panel-head"><b>1+X / 职业资格证书</b><span>' + certs.length + ' 条</span></div>' +
      certHtml + '<div class="ga-actions"><button type="button" class="btn sm" data-cert-add>登记证书</button></div></div>' +
      '</div></div>';
  }

  function growthFillSubs() {
    var dim = DIMS.find(function (x) { return x.id === $('gmDim').value; });
    $('gmSub').innerHTML = (dim ? dim.items : []).map(function (x) {
      return '<option value="' + esc(x.name) + '">' + esc(x.name) + '</option>';
    }).join('');
  }

  async function growthOpen() {
    await loadDims();
    if (!DIMS.length) { toast('成长维度加载失败'); return; }
    if (!S.growthSid) { toast('请先在左侧选择学生'); return; }
    var s = S.growthData && S.growthData.student;
    $('gmStudent').textContent = s ? (s.name + ' · ' + stuNo(s)) : S.growthSid;
    $('gmDim').innerHTML = DIMS.map(function (x) {
      return '<option value="' + x.id + '">' + esc(x.name) + '</option>';
    }).join('');
    growthFillSubs();
    $('gmTitle').value = '';
    $('gmFact').value = '';
    $('gmEvidence').value = '';
    $('gmDate').value = new Date().toISOString().slice(0, 10);
    $('growthModal').hidden = false;
    $('gmTitle').focus();
  }

  function growthClose() { $('growthModal').hidden = true; }

  async function growthSubmit() {
    var title = $('gmTitle').value.trim();
    if (!title) { toast('请填写记录标题'); return; }
    var r = await api('/api/v1/growth360/' + encodeURIComponent(S.growthSid) + '/items?class_id=' +
      encodeURIComponent(S.cid), {
        dim: $('gmDim').value, sub_item: $('gmSub').value, title: title,
        occurred_on: $('gmDate').value, fact: $('gmFact').value.trim(),
        evidence: $('gmEvidence').value.trim()
      });
    if (!r) { return; }
    toast('已记入成长档案');
    growthClose();
    await loadStudents();
  }

  async function growthConfirm(id, action) {
    if (!confirm(action === 'confirm' ? '确认该记录进入成长档案？' : '退回该记录补充佐证？')) { return; }
    var r = await api('/api/v1/growth360/items/' + encodeURIComponent(id) + '/confirm',
      { action: action });
    if (!r) { return; }
    toast(action === 'confirm' ? '已确认' : '已退回');
    await loadStudents();
  }

  function reportClose() { $('reportModal').hidden = true; }

  function reportOpen() {
    if (!S.growthData) { toast('请先选择学生'); return; }
    S.reportData = S.growthData.report || null;
    $('grTitle').textContent = S.growthData.student.name + ' · ' + S.growthData.term + ' 成长报告';
    $('reportModal').hidden = false;
    reportRender();
  }

  function applyReport(report) {
    S.reportData = report;
    if (S.growthData) { S.growthData.report = report; }
    renderGrowthDetail();
    if (!$('reportModal').hidden) { reportRender(); }
  }

  function reportRender() {
    var r = S.reportData, body = $('grBody');
    if (!r) {
      body.innerHTML = empty('尚未生成本学期报告。系统将只汇总已确认记录，证据不足的维度会如实标注。') +
        '<div class="gr-actions"><button type="button" class="btn primary" data-report-generate>生成报告草稿</button></div>';
      return;
    }
    var c = r.content || {}, dims = c.dims || [], highlights = c.highlights || [];
    var published = r.status === 'published';
    var dimsHtml = dims.map(function (x) {
      return '<div class="gr-dim-row"><span>' + esc(x.name) + '</span><b class="' + lvCls(x.level) + '">' +
        esc(x.level || '未评') + '</b><span>' + x.count + ' 条 · 佐证 ' + x.evidence + ' 条</span></div>';
    }).join('');
    var highlightsHtml = highlights.length ? '<ol class="gr-highlights">' + highlights.map(function (x) {
      return '<li><b>' + esc(x.title) + '</b><span>' + esc(x.date) + ' · ' + esc(x.dim_name) +
        ' · 佐证：' + esc(x.evidence || '待补充') + '</span></li>';
    }).join('') + '</ol>' : empty('本学期暂无已确认的代表性事件');
    var notes = (c.evidence_notes || []).join('；');
    var versions = (r.versions || []).map(function (x) {
      return 'v' + x.version + ' ' + esc(x.status === 'published' ? '已发布' : x.status) +
        (x.published_at ? '（' + esc(x.published_at.slice(0, 10)) + '）' : '');
    }).join(' · ');
    body.innerHTML =
      '<div class="gr-meta"><b>' + esc((c.student && c.student.name) || S.growthData.student.name) +
      ' · ' + esc(r.term) + '</b><span>v' + r.version + ' · ' + esc(r.status_text) +
      (r.generated_at ? ' · 生成于 ' + esc(r.generated_at.replace('T', ' ').slice(0, 16)) : '') + '</span></div>' +
      '<div class="gr-section"><h4>五维摘要</h4>' + dimsHtml + '</div>' +
      '<div class="gr-section"><h4>代表性成长事件</h4>' + highlightsHtml + '</div>' +
      '<div class="gr-section"><h4>证据提示</h4><p class="ga-note">' + esc(notes || '无') + '</p></div>' +
      '<div class="gr-section"><h4>班主任评语</h4><textarea id="grComment" class="gr-comment"' +
      (published ? ' readonly' : '') + ' maxlength="2000" placeholder="只写事实与下学期建议，不作定性标签">' +
      esc(c.teacher_comment || '') + '</textarea></div>' +
      (versions ? '<div class="gr-history">已发布历史版本：' + versions + '</div>' : '') +
      '<div class="gr-actions">' +
      '<button type="button" class="btn ghost" data-report-generate>' +
      (published ? '生成新版本' : '重新汇总记录') + '</button>' +
      (!published ? '<button type="button" class="btn" data-report-save>保存评语</button>' +
        '<button type="button" class="btn primary" data-report-publish>审核并发布</button>' : '') +
      '</div>';
  }

  async function reportGenerate() {
    var old = S.reportData;
    if (old && old.status === 'published' &&
        !confirm('将保留当前已发布版本，并基于最新记录生成新草稿。继续？')) { return; }
    var term = S.growthData && S.growthData.term;
    if (!term) { return; }
    var r = await api('/api/v1/growth360/' + encodeURIComponent(S.growthSid) +
      '/report/generate?class_id=' + encodeURIComponent(S.cid), { term: term });
    if (!r) { return; }
    applyReport(r);
    toast(old && old.status === 'published' ? '已生成新版本草稿' : '报告草稿已生成');
  }

  async function reportSave() {
    var term = S.growthData && S.growthData.term;
    var comment = $('grComment') ? $('grComment').value.trim() :
      ((S.reportData.content || {}).teacher_comment || '');
    var r = await api('/api/v1/growth360/' + encodeURIComponent(S.growthSid) +
      '/report/edit?class_id=' + encodeURIComponent(S.cid),
      { term: term, teacher_comment: comment });
    if (!r) { return false; }
    applyReport(r);
    toast('评语已保存');
    return true;
  }

  async function reportPublish() {
    if (!S.reportData) { toast('请先生成报告草稿'); return; }
    if (S.reportData.status === 'published') { toast('该报告已发布'); return; }
    if (!$('reportModal').hidden && $('grComment')) {
      var saved = await reportSave();
      if (!saved) { return; }
    }
    if (!confirm('确认审核并发布该学期报告？发布后当前版本将冻结。')) { return; }
    var term = S.growthData && S.growthData.term;
    var r = await api('/api/v1/growth360/' + encodeURIComponent(S.growthSid) +
      '/report/publish?class_id=' + encodeURIComponent(S.cid), { term: term });
    if (!r) { return; }
    applyReport(r);
    toast('学期报告已发布并保留版本');
  }

  function certOpen() {
    if (!S.growthData) { toast('请先选择学生'); return; }
    var s = S.growthData.student;
    $('gcStudent').textContent = s.name + ' · ' + stuNo(s) + ' · ' + S.growthData.term;
    ['gcName', 'gcLevel', 'gcIssuer', 'gcNo', 'gcEvidence'].forEach(function (id) { $(id).value = ''; });
    $('gcDate').value = new Date().toISOString().slice(0, 10);
    $('certModal').hidden = false;
    $('gcName').focus();
  }

  function certClose() { $('certModal').hidden = true; }

  async function certSubmit() {
    var name = $('gcName').value.trim();
    if (!name) { toast('请填写证书名称'); return; }
    var r = await api('/api/v1/growth360/' + encodeURIComponent(S.growthSid) +
      '/certificates?class_id=' + encodeURIComponent(S.cid), {
        name: name, level: $('gcLevel').value.trim(), issuer: $('gcIssuer').value.trim(),
        cert_no: $('gcNo').value.trim(), issued_on: $('gcDate').value,
        evidence: $('gcEvidence').value.trim()
      });
    if (!r) { return; }
    certClose();
    toast(r.status === 'confirmed' ? '证书已登记并进入成长时间轴' : '证书已提交，待班主任确认');
    await loadStudents();
  }

  /* ---------------- 班级空间 ---------------- */
  function spaceCard(stu) {
    var g = stu.gender === '女' ? 'girl' : 'boy';
    return '<div class="space-card ' + g + (S.spacePick === stu.student_id ? ' picked' : '') +
      '" draggable="true" data-drag="' + esc(stu.student_id) + '" data-pick="' + esc(stu.student_id) +
      '" title="' + esc(stu.name + ' · ' + stuNo(stu)) + '">' +
      '<b>' + esc(stu.name) + '</b><span>' + esc(stuNo(stu)) + '</span></div>';
  }

  function spaceCell(cell, label) {
    return '<div class="seat-cell' + (cell.student ? ' filled' : '') +
      '" data-seat="' + cell.row + '-' + cell.col + '">' +
      '<em class="seat-no">' + esc(label) + '</em>' +
      (cell.student ? spaceCard(cell.student) : '<span class="seat-empty">空位</span>') + '</div>';
  }

  var SEAT_GROUP_OPTIONS = ['2-2-2-2', '2-4-2', '3-3-3', '4-4', '3-3', '6'];

  function seatGroupList(d) {
    var cols = d.cols || 0;
    var raw = (d.meta && d.meta.groups) || [];
    var groups = raw.map(function (x) { return parseInt(x, 10) || 0; })
      .filter(function (x) { return x > 0; });
    var sum = groups.reduce(function (a, b) { return a + b; }, 0);
    if (groups.length && sum === cols) { return groups; }
    var preset = { 1: [1], 2: [2], 3: [3], 4: [2, 2], 6: [2, 2, 2], 8: [2, 2, 2, 2] };
    if (preset[cols]) { return preset[cols].slice(); }
    var out = [], left = cols;
    while (left > 0) { var w = Math.min(2, left); out.push(w); left -= w; }
    return out.length ? out : [1];
  }

  function seatGroupPick() {
    var val = $('spaceGroups').value;
    if (val === 'custom') {
      val = ($('spaceGroupsCustom').value || '').trim().replace(/[，、\s]+/g, '-');
    }
    var parts = val.split(/[-/]/).filter(Boolean).map(function (x) { return parseInt(x, 10); });
    if (!parts.length || parts.length > 6) { return null; }
    if (parts.some(function (x) { return !(x >= 1 && x <= 6); })) { return null; }
    if (parts.reduce(function (a, b) { return a + b; }, 0) > 12) { return null; }
    return parts;
  }

  function renderSeat(d) {
    var groups = seatGroupList(d);
    var tpl = [];
    groups.forEach(function (w, i) {
      if (i) { tpl.push('12px'); }
      for (var j = 0; j < w; j += 1) { tpl.push('minmax(0,1fr)'); }
    });
    var style = 'grid-template-columns:' + tpl.join(' ');
    var hint = d.stats.seated === 0
      ? '<div class="space-empty-hint">把右侧学生卡片拖到座位即可开始排位；也可点「按学号重排」一键排好。</div>' : '';
    var heads = groups.map(function (w, i) {
      var start = 1 + groups.slice(0, i).reduce(function (a, b) { return a + b; }, 0) + i;
      return (i ? '<span class="seat-aisle" aria-hidden="true"></span>' : '') +
        '<span class="seat-group-head" style="grid-column:' + start + ' / span ' + w + '">第 ' + (i + 1) + ' 组</span>';
    }).join('');
    var html = hint +
      '<div class="space-podium"><span>讲 台</span><em>' + d.rows + ' 行 × ' + groups.join('/') +
      ' 列 · ' + groups.length + ' 组</em></div>' +
      '<div class="seat-group-heads" style="' + style + '">' + heads + '</div>' +
      '<div class="seat-grid" style="' + style + '">';
    d.grid.forEach(function (line) {
      var idx = 0;
      groups.forEach(function (w, gi) {
        if (gi) { html += '<span class="seat-aisle" aria-hidden="true"></span>'; }
        for (var j = 0; j < w && idx < line.length; j += 1, idx += 1) {
          html += spaceCell(line[idx], (gi + 1) + '组 ' + line[idx].row + '排' + (j + 1) + '座');
        }
      });
    });
    $('spaceBoard').innerHTML = html + '</div>';
  }

  function roomGender(line) {
    var boys = 0, girls = 0;
    line.forEach(function (c) {
      if (!c.student) { return; }
      if (c.student.gender === '女') { girls += 1; } else { boys += 1; }
    });
    if (boys && girls) { return 'mixed'; }
    if (girls) { return 'girl'; }
    if (boys) { return 'boy'; }
    return 'empty';
  }

  function roomLoc(name) {
    var m = /^(\d)(\d)(\d{2})$/.exec(String(name || ''));
    if (!m) { return '寝室号未按四位编号'; }
    return m[1] + '号楼 · ' + m[2] + '层 · ' + m[3] + '室';
  }

  function renderDorm(d) {
    var rooms = (d.meta && d.meta.room_names) || [];
    var fixedGenders = (d.meta && d.meta.room_genders) || [];
    var hint = d.stats.seated === 0
      ? '<div class="space-empty-hint">先把学生拖进右侧已建好的寝室；新增寝室时需选择男寝或女寝。</div>' : '';
    var labels = { boy: '男寝', girl: '女寝', mixed: '混合', empty: '待定' };
    var html = hint + d.grid.map(function (line, i) {
      var filled = line.filter(function (c) { return c.student; }).length;
      var g = fixedGenders[i] || roomGender(line);
      var name = rooms[i] || ((i + 1) + ' 号寝室');
      var beds = line.map(function (cell) { return spaceCell(cell, cell.col + ' 床'); }).join('');
      return '<div class="dorm-room ' + g + '"><div class="dorm-head"><b>' +
        esc(name) + ' 寝室</b><span class="dorm-loc">' + esc(roomLoc(name)) + '</span>' +
        '<span class="dorm-gender ' + g + '">' + labels[g] + '</span>' +
        '<span class="dorm-meta">已住 ' + filled + ' / ' + line.length + '</span>' +
        '<span class="dorm-actions">' +
        '<button type="button" data-room-edit="' + esc(name) + '">编辑</button>' +
        '<button type="button" data-room-del="' + esc(name) + '">删除</button></span></div>' +
        '<div class="dorm-beds" style="grid-template-columns:repeat(' + d.cols +
        ',minmax(0,1fr))">' + beds + '</div></div>';
    }).join('');
    $('spaceBoard').innerHTML = html || empty('暂未配置寝室');
  }

  function renderSpace() {
    var d = S.spaceData;
    if (!d) { return; }
    var st = d.stats;
    $('spaceStats').innerHTML = [
      '<span class="space-kpi">学生 <b>' + st.total + '</b></span>',
      '<span class="space-kpi ok">已排 <b>' + st.seated + '</b></span>',
      '<span class="space-kpi' + (st.unseated ? ' warn' : '') + '">未排 <b>' + st.unseated + '</b></span>',
      '<span class="space-kpi">位置 <b>' + st.capacity + '</b> 个 · 空 ' + st.empty + '</span>',
      '<span class="space-kpi">' + esc(d.kind_name) + ' · ' +
      (d.kind === 'dorm' ? (d.rows + ' 间 × 每间 ' + d.cols + ' 床')
        : (d.rows + ' 行 × ' + seatGroupList(d).length + ' 组 ' + seatGroupList(d).join('/') + ' 列')) + '</span>' +
      (S.spacePick ? '<span class="space-kpi pick">已选 <b>' + esc(S.spacePick) + '</b>，点空格落位</span>' : '')
    ].join('');
    if (d.kind === 'dorm') { renderDorm(d); } else { renderSeat(d); }
    var pool = d.pool || [];
    $('spacePoolCount').textContent = pool.length ? pool.length + ' 人' : '已排完';
    $('spacePool').innerHTML = pool.length ? pool.map(spaceCard).join('') : empty('全部学生已排位');
  }

  async function loadSpace() {
    if (!S.canViewStudents) {
      $('spaceBoard').innerHTML = empty('仅本班班主任可维护座位与寝室');
      $('spacePool').innerHTML = '';
      $('spaceStats').innerHTML = '';
      return;
    }
    $('spaceBoard').innerHTML = '<div class="loading">加载中…</div>';
    var d = await api('/api/v1/seating/' + S.spaceKind + '?class_id=' + encodeURIComponent(S.cid));
    if (!d) { $('spaceBoard').innerHTML = empty('座位数据加载失败，请稍后再试'); return; }
    S.spaceData = d;
    S.spacePick = '';
    $('spaceRows').value = d.rows;
    $('spaceCols').value = d.cols;
    var isSeat = d.kind !== 'dorm';
    $('spaceGroupsWrap').hidden = !isSeat;
    $('spaceColsWrap').hidden = isSeat;
    if (isSeat) {
      var key = seatGroupList(d).join('-');
      if (SEAT_GROUP_OPTIONS.indexOf(key) >= 0) {
        $('spaceGroups').value = key;
      } else {
        $('spaceGroups').value = 'custom';
        $('spaceGroupsCustom').value = key;
      }
    }
    $('spaceGroupsCustomWrap').hidden = !isSeat || $('spaceGroups').value !== 'custom';
    $('spaceRoomStartWrap').hidden = d.kind !== 'dorm';
    $('spaceRoomNameWrap').hidden = d.kind !== 'dorm';
    $('spaceRoomGenderWrap').hidden = d.kind !== 'dorm';
    $('spaceAddRoom').hidden = d.kind !== 'dorm';
    $('spaceRowsLabel').textContent = d.kind === 'dorm' ? '寝室数' : '行';
    $('spaceColsLabel').textContent = d.kind === 'dorm' ? '每间床位' : '列';
    if (d.kind === 'dorm') { $('spaceRoomStart').value = (d.meta && d.meta.room_start) || 1101; }
    renderSpace();
  }

  function spaceTab(kind) {
    S.spaceKind = kind;
    document.querySelectorAll('[data-space-tab]').forEach(function (b) {
      b.className = 'space-tab' + (b.dataset.spaceTab === kind ? ' on' : '');
    });
    loadSpace();
  }

  async function spaceAssign(sid, key) {
    var pos = String(key || '').split('-');
    var d = await api('/api/v1/seating/assign?class_id=' + encodeURIComponent(S.cid), {
      kind: S.spaceKind, row: parseInt(pos[0], 10), col: parseInt(pos[1], 10), student_id: sid
    });
    if (!d) { return; }
    S.spaceData = d;
    S.spacePick = '';
    renderSpace();
  }

  async function spaceUnassign(sid) {
    var d = await api('/api/v1/seating/unassign?class_id=' + encodeURIComponent(S.cid),
      { kind: S.spaceKind, student_id: sid });
    if (!d) { return; }
    S.spaceData = d;
    S.spacePick = '';
    renderSpace();
  }

  async function spaceApplyLayout() {
    var rows = parseInt($('spaceRows').value, 10);
    if (!rows) { toast('请填写行数'); return; }
    var cols = parseInt($('spaceCols').value, 10);
    var meta = null;
    if (S.spaceKind === 'dorm') {
      meta = { room_start: parseInt($('spaceRoomStart').value, 10) || 1101 };
    } else {
      var groups = seatGroupPick();
      if (!groups) { toast('分组示例 2-4-2；每组 1—6 列，总列数不超过 12'); return; }
      cols = groups.reduce(function (a, b) { return a + b; }, 0);
      meta = { groups: groups };
    }
    var d = await api('/api/v1/seating/layout?class_id=' + encodeURIComponent(S.cid),
      { kind: S.spaceKind, rows: rows, cols: cols, meta: meta });
    if (!d) { return; }
    S.spaceData = d;
    S.spacePick = '';
    $('spaceRows').value = d.rows;
    $('spaceCols').value = d.cols;
    renderSpace();
    toast('已应用 ' + d.rows + (d.kind === 'dorm' ? ' 间 × 每间 ' : ' 行 × ') +
      (d.kind === 'dorm' ? d.cols + ' 床' : seatGroupList(d).join('/') + ' 列'));
  }

  async function spaceAddRoom() {
    var name = ($('spaceRoomName').value || '').trim();
    if (!/^\d{4}$/.test(name)) { toast('寝室号需为四位数字，例如 1401'); $('spaceRoomName').focus(); return; }
    var d = await api('/api/v1/seating/room?class_id=' + encodeURIComponent(S.cid),
      { room_name: name, gender: $('spaceRoomGender').value });
    if (!d) { return; }
    S.spaceData = d;
    S.spacePick = '';
    $('spaceRoomName').value = '';
    $('spaceRows').value = d.rows;
    $('spaceCols').value = d.cols;
    renderSpace();
    toast('已新增 ' + name + ($('spaceRoomGender').value === '女' ? ' 女寝' : ' 男寝'));
  }

  function roomEditOpen(name) {
    var genders = (S.spaceData.meta && S.spaceData.meta.room_genders) || [];
    var rooms = (S.spaceData.meta && S.spaceData.meta.room_names) || [];
    var idx = rooms.indexOf(name);
    S.roomEdit = name;
    $('roomNoText').textContent = name;
    $('roomLocText').textContent = roomLoc(name);
    $('roomEditGender').value = (idx >= 0 && genders[idx] === 'girl') ? '女' : '男';
    $('roomModal').hidden = false;
  }

  function roomEditClose() {
    $('roomModal').hidden = true;
    S.roomEdit = '';
  }

  async function roomEditSave() {
    var d = await api('/api/v1/seating/room/update?class_id=' + encodeURIComponent(S.cid),
      { room_name: S.roomEdit, gender: $('roomEditGender').value });
    if (!d) { return; }
    S.spaceData = d;
    roomEditClose();
    renderSpace();
    toast('寝室信息已更新');
  }

  async function roomDelete(name) {
    if (!confirm('删除 ' + name + ' 寝室？寝室内学生将回到未分配区。')) { return; }
    var d = await api('/api/v1/seating/room/delete?class_id=' + encodeURIComponent(S.cid),
      { room_name: name });
    if (!d) { return; }
    S.spaceData = d;
    S.spacePick = '';
    renderSpace();
    toast('已删除 ' + name + ' 寝室');
  }

  async function spaceAuto() {
    if (!confirm('按学号顺序重新排位？当前位置会被覆盖。')) { return; }
    var d = await api('/api/v1/seating/auto?class_id=' + encodeURIComponent(S.cid), { kind: S.spaceKind });
    if (!d) { return; }
    S.spaceData = d;
    S.spacePick = '';
    renderSpace();
    toast('已按学号重排');
  }

  async function spaceClear() {
    if (!confirm('清空当前位置？学生全部回到未分配区。')) { return; }
    var d = await api('/api/v1/seating/clear?class_id=' + encodeURIComponent(S.cid), { kind: S.spaceKind });
    if (!d) { return; }
    S.spaceData = d;
    S.spacePick = '';
    renderSpace();
    toast('已清空，可重新拖拽排位');
  }

  function spaceExport() {
    if (!S.canViewStudents) { toast('仅本班班主任可导出'); return; }
    location.href = '/api/v1/seating/' + S.spaceKind + '/export?class_id=' + encodeURIComponent(S.cid);
  }

  function spaceExportXlsx() {
    if (!S.canViewStudents) { toast('仅本班班主任可导出'); return; }
    location.href = '/api/v1/seating/' + S.spaceKind + '/export/xlsx?class_id=' + encodeURIComponent(S.cid);
  }

  /* ---------------- 出勤统计（按月 / 按学期） ---------------- */
  var ATT = { period: 'month', month: '', filter: '', student: '', data: null, bound: false };
  var ATT_TYPE = {
    late_morning: { label: '早自习迟到', cls: 'lm' },
    late_noon: { label: '午休后迟到', cls: 'ln' },
    absent: { label: '旷课', cls: 'ab' }
  };

  function attMonthList() {
    var out = [];
    var d = new Date();
    d.setDate(1);
    for (var i = 0; i < 12; i++) {
      var y = d.getFullYear();
      var m = d.getMonth() + 1;
      out.push({ value: y + '-' + (m < 10 ? '0' + m : m), label: y + ' 年 ' + m + ' 月' });
      d.setMonth(d.getMonth() - 1);
    }
    return out;
  }

  function attEsc(v) { return esc(v); }

  function attEmpty(text) {
    return '<div class="empty att-empty">' + attEsc(text || '暂无数据') + '</div>';
  }

  function attKpi(label, value, note, tone) {
    return '<div class="att-kpi ' + (tone || '') + '">' +
      '<div class="att-kpi-label">' + attEsc(label) + '</div>' +
      '<div class="att-kpi-value">' + value + '</div>' +
      '<div class="att-kpi-note">' + attEsc(note || '') + '</div></div>';
  }

  function renderAttKpis(d) {
    var s = d.summary || {};
    var box = $('attKpis');
    if (!box) { return; }
    function fmt(v, unit) { return (v == null ? '—' : v + (unit || '')); }
    box.innerHTML = [
      attKpi('出勤率', fmt(s.rate, '%'), '应到 ' + (s.due || 0) + ' 人次 · 实到 ' + (s.attended || 0), 'ok'),
      attKpi('旷课', fmt(s.absent, ' 人次'), '无故未到，纳入重点管理', 'danger'),
      attKpi('迟到合计', fmt(s.late_total, ' 人次'), '早自习 ' + (s.late_morning || 0) + ' · 午休后 ' + (s.late_noon || 0), 'warn'),
      attKpi('请假', fmt(s.leave, ' 人次'), '已审批，不计入异常', '')
    ].join('');
    badge('attIssueBadge', (s.issue_total || 0) ? (s.issue_total + ' 人次异常') : '零异常',
      (s.issue_total || 0) ? 'warn' : 'ok');
  }

  function attTrendSvg(d) {
    var term = d.period === 'term';
    var items = term ? (d.monthly || []) : (d.days || []);
    if (!items.length) { return attEmpty('本期暂无出勤数据'); }
    var W = 760, H = 236, padL = 42, padR = 46, padT = 16, padB = 30;
    var iw = W - padL - padR, ih = H - padT - padB;
    var n = items.length, slot = iw / n;
    var barW = Math.min(term ? 26 : 15, slot * 0.62);
    var maxIssue = 1;
    items.forEach(function (v) {
      maxIssue = Math.max(maxIssue, (v.absent || 0) + (v.late_morning || 0) + (v.late_noon || 0));
    });
    var top = Math.max(4, Math.ceil(maxIssue / 4) * 4);
    function yCount(v) { return padT + ih - (v / top) * ih; }
    function yRate(v) { return padT + ih - (v / 100) * ih; }
    var parts = [];
    for (var i = 0; i <= 4; i++) {
      var gy = padT + ih * i / 4;
      parts.push('<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) +
        '" y2="' + gy.toFixed(1) + '" stroke="#EFE9DC" stroke-width="1"/>');
      parts.push('<text x="' + (padL - 8) + '" y="' + (gy + 3.5).toFixed(1) +
        '" text-anchor="end" class="att-axis">' + Math.round(top - top * i / 4) + '</text>');
      parts.push('<text x="' + (W - padR + 8) + '" y="' + (gy + 3.5).toFixed(1) +
        '" text-anchor="start" class="att-axis">' + Math.round(100 - 100 * i / 4) + '%</text>');
    }
    var ratePts = [];
    items.forEach(function (v, idx) {
      var cx = padL + slot * idx + slot / 2;
      var base = padT + ih;
      var stack = [
        ['late_morning', 'att-mark-lm', '早自习迟到'],
        ['late_noon', 'att-mark-ln', '午休后迟到'],
        ['absent', 'att-mark-ab', '旷课']
      ];
      var tip = (term ? v.label : v.date) + ' · 早' + (v.late_morning || 0) +
        ' 午' + (v.late_noon || 0) + ' 旷' + (v.absent || 0);
      stack.forEach(function (pair) {
        var val = v[pair[0]] || 0;
        if (!val) { return; }
        var h = (val / top) * ih;
        base -= h;
        parts.push('<rect class="' + pair[1] + '" x="' + (cx - barW / 2).toFixed(1) + '" y="' +
          base.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' +
          Math.max(1.5, h).toFixed(1) + '" rx="1.4"><title>' + attEsc(tip) + ' · ' +
          pair[2] + ' ' + val + '</title></rect>');
      });
      if (v.rate != null) { ratePts.push((cx).toFixed(1) + ',' + yRate(v.rate).toFixed(1)); }
      var showLabel = term || idx === 0 || idx === n - 1 || idx % 5 === 0;
      if (showLabel) {
        var text = term ? v.label : String(Number(v.date.slice(8, 10)));
        parts.push('<text x="' + cx.toFixed(1) + '" y="' + (H - 9) +
          '" text-anchor="middle" class="att-axis">' + attEsc(text) + '</text>');
      }
    });
    if (ratePts.length) {
      parts.push('<polyline points="' + ratePts.join(' ') +
        '" fill="none" stroke="#2E7D5B" stroke-width="1.8" stroke-dasharray="5 4" stroke-linejoin="round"/>');
      ratePts.forEach(function (p) {
        var xy = p.split(',');
        parts.push('<circle cx="' + xy[0] + '" cy="' + xy[1] + '" r="2.4" fill="#2E7D5B"/>');
      });
    }
    return '<div class="att-chart-wrap"><svg viewBox="0 0 ' + W + ' ' + H +
      '" class="att-svg" role="img" aria-label="出勤走势：柱状为三类异常人次，虚线为出勤率">' +
      parts.join('') + '</svg></div>';
  }

  function attDonutSvg(d) {
    var s = d.summary || {};
    var segs = [
      { key: 'late_morning', label: '早自习迟到', val: s.late_morning || 0, color: '#C9A84C' },
      { key: 'late_noon', label: '午休后迟到', val: s.late_noon || 0, color: '#9A6B2F' },
      { key: 'absent', label: '旷课', val: s.absent || 0, color: '#B03A2E' }
    ];
    var total = segs.reduce(function (a, b) { return a + b.val; }, 0);
    if (!total) {
      return attEmpty('本期无出勤异常，班级状态良好');
    }
    var R = 62, C = 2 * Math.PI * R, offset = 0;
    var rings = segs.map(function (g) {
      if (!g.val) { return ''; }
      var len = g.val / total * C;
      var seg = '<circle cx="90" cy="90" r="' + R + '" fill="none" stroke="' + g.color +
        '" stroke-width="18" stroke-dasharray="' + len.toFixed(2) + ' ' + (C - len).toFixed(2) +
        '" stroke-dashoffset="' + (-offset).toFixed(2) +
        '" transform="rotate(-90 90 90)"><title>' + g.label + ' ' + g.val + ' 人次</title></circle>';
      offset += len;
      return seg;
    }).join('');
    var legend = segs.map(function (g) {
      var pct = total ? Math.round(g.val * 100 / total) : 0;
      return '<div class="att-donut-row"><span><i class="dot" style="background:' + g.color +
        '"></i>' + g.label + '</span><b>' + g.val + ' 人次</b><em>' + pct + '%</em></div>';
    }).join('');
    return '<div class="att-donut">' +
      '<svg viewBox="0 0 180 180" class="att-donut-svg" role="img" aria-label="三类出勤异常占比">' +
      '<circle cx="90" cy="90" r="' + R + '" fill="none" stroke="#F0EBE1" stroke-width="18"/>' +
      rings +
      '<text x="90" y="86" text-anchor="middle" class="att-donut-num">' + total + '</text>' +
      '<text x="90" y="106" text-anchor="middle" class="att-donut-cap">人次异常</text></svg>' +
      '<div class="att-donut-legend">' + legend + '</div></div>';
  }

  function renderAttRank(d) {
    var box = $('attRank');
    if (!box) { return; }
    var rows = d.students || [];
    badge('attRankBadge', rows.length ? rows.length + ' 人' : '无', rows.length ? 'warn' : 'ok');
    if (!rows.length) {
      box.innerHTML = attEmpty('本期无需要重点关注的出勤异常');
      return;
    }
    var max = Math.max.apply(null, rows.map(function (x) { return x.issues || 0; }).concat([1]));
    box.innerHTML = '<div class="att-rank-head"><span>排名</span><span>学生</span>' +
      '<span class="att-rank-legend"><i class="dot dot-lm"></i>早 <i class="dot dot-ln"></i>午 ' +
      '<i class="dot dot-ab"></i>旷</span></div>' +
      '<div class="att-rank">' + rows.slice(0, 8).map(function (x, i) {
      var w = Math.max(6, Math.round((x.issues || 0) * 100 / max));
      return '<button type="button" class="att-rank-row" data-att-student="' + attEsc(x.student_id) +
        '" title="查看该生异常明细">' +
        '<span class="att-rank-no">' + (i + 1) + '</span>' +
        '<span class="att-rank-main"><span class="att-rank-name">' + attEsc(x.name || x.student_id) +
        '<em>' + attEsc(x.student_no || '') + '</em></span>' +
        '<span class="att-rank-bar"><i style="width:' + w + '%"></i></span></span>' +
        '<span class="att-rank-nums">' +
        '<b class="n-lm">' + (x.late_morning || 0) + '</b>' +
        '<b class="n-ln">' + (x.late_noon || 0) + '</b>' +
        '<b class="n-ab">' + (x.absent || 0) + '</b></span></button>';
    }).join('') + '</div>';
  }

  function renderAttRecords(d) {
    var box = $('attRecords');
    if (!box) { return; }
    var rows = (d.records || []).filter(function (x) {
      if (ATT.filter && x.status !== ATT.filter) { return false; }
      if (ATT.student && String(x.student_id) !== String(ATT.student)) { return false; }
      return true;
    });
    var who = ATT.student ? (rows[0] && rows[0].name) || '' : '';
    if (ATT.student && !rows.length) {
      var stu = (d.students || []).filter(function (x) {
        return String(x.student_id) === String(ATT.student);
      })[0];
      who = stu ? stu.name : '';
    }
    var bar = '';
    if (ATT.student) {
      bar = '<div class="att-rec-filter">正在查看 <b>' + attEsc(who || ATT.student) + '</b> 的异常记录' +
        ' <button type="button" class="btn ghost sm" id="attClearStu">查看全班</button></div>';
    }
    if (!rows.length) {
      box.innerHTML = bar + attEmpty(ATT.student || ATT.filter ? '没有符合条件的异常记录' : '本期无出勤异常记录');
      return;
    }
    box.innerHTML = bar + '<table class="att-table"><thead><tr><th>日期</th><th>学生</th>' +
      '<th>异常类型</th><th>时段</th></tr></thead><tbody>' +
      rows.slice(0, 60).map(function (x) {
        var t = ATT_TYPE[x.status] || { label: x.type_label || '异常', cls: '' };
        return '<tr><td>' + attEsc(x.date) + '</td><td><b>' + attEsc(x.name || x.student_id) +
          '</b><span class="att-sub">' + attEsc(x.student_no || '') + '</span></td>' +
          '<td><span class="att-tag ' + t.cls + '">' + attEsc(t.label) + '</span></td>' +
          '<td class="att-sub">' + (x.session_no ? ('第 ' + (x.session_no + 1) + ' 节') : '—') +
          '</td></tr>';
      }).join('') + '</tbody></table>' +
      (rows.length > 60 ? '<p class="att-more">仅显示最近 60 条，共 ' + rows.length + ' 条</p>' : '');
  }

  function renderAttLeaves(d) {
    var box = $('attLeaveList');
    if (!box) { return; }
    var items = (d.leaves || []) || [];
    badge('attLeaveBadge', items.length ? items.length + ' 人次' : '无', items.length ? 'ok' : '');
    box.innerHTML = items.length ?
      '<table class="att-table"><thead><tr><th>学生</th><th>日期</th><th>类型</th>' +
      '<th>来源</th></tr></thead><tbody>' +
      items.slice(0, 60).map(function (x) {
        return '<tr><td><b>' + attEsc(x.name || x.student_id) + '</b>' +
          (x.student_no ? '<span class="att-sub">' + attEsc(x.student_no) + '</span>' : '') +
          '</td><td>' + attEsc(x.date) + '</td>' +
          '<td><span class="att-tag">' + attEsc(x.leave_type || '') + '</span></td>' +
          '<td class="att-sub"><span class="att-tag att-tag-plain">' +
          attEsc(x.source || '') + '</span></td></tr>';
      }).join('') + '</tbody></table>' +
      (items.length > 60 ? '<p class="att-more">仅显示前 60 条，共 ' + items.length + ' 条</p>' : '') :
      attEmpty('本期无已批请假（家长申请 / 电子请假单两源去重）');
  }

  async function fillAttStudents() {
    var sel = $('attMarkStudent');
    if (!sel) { return; }
    if (!S.students) {
      var d = await api('/api/v1/students?class_id=' + encodeURIComponent(S.cid));
      S.students = (d && d.items) || [];
    }
    if (!sel.options.length || sel.options.length < 2) {
      sel.innerHTML = '<option value="">选择学生</option>' + S.students.map(function (x) {
        return '<option value="' + attEsc(x.student_id) + '">' +
          attEsc((x.student_no || '') + ' ' + (x.name || '')) + '</option>';
      }).join('');
    }
  }

  async function submitAttMark() {
    var sid = $('attMarkStudent').value;
    var day = $('attMarkDate').value;
    var type = $('attMarkType').value;
    if (!sid) { toast('请选择学生'); return; }
    if (!day) { toast('请选择日期'); return; }
    var btn = $('attMarkSubmit');
    btn.disabled = true;
    var d = await api('/api/v1/attendance/mark', {
      class_id: S.cid, student_id: sid, date: day, status: type
    });
    btn.disabled = false;
    if (d) {
      toast('已登记：' + d.type_label);
      $('attMarkCard').hidden = true;
      loadAttendance();
    }
  }

  function bindAttOnce() {
    if (ATT.bound) { return; }
    ATT.bound = true;
    var seg = $('attPeriod');
    if (seg) {
      Array.prototype.forEach.call(seg.querySelectorAll('button'), function (btn) {
        btn.addEventListener('click', function () {
          ATT.period = btn.getAttribute('data-period') || 'month';
          Array.prototype.forEach.call(seg.querySelectorAll('button'), function (b) {
            b.classList.remove('on');
            b.setAttribute('aria-selected', 'false');
          });
          btn.classList.add('on');
          btn.setAttribute('aria-selected', 'true');
          $('attMonth').style.display = ATT.period === 'month' ? '' : 'none';
          ATT.student = '';
          loadAttendance();
        });
      });
    }
    var month = $('attMonth');
    if (month) {
      month.innerHTML = attMonthList().map(function (m) {
        return '<option value="' + m.value + '">' + m.label + '</option>';
      }).join('');
      ATT.month = month.value;
      month.addEventListener('change', function () {
        ATT.month = month.value;
        ATT.student = '';
        loadAttendance();
      });
    }
    var filter = $('attFilter');
    if (filter) {
      filter.addEventListener('change', function () {
        ATT.filter = filter.value;
        if (ATT.data) { renderAttRecords(ATT.data); }
      });
    }
    var toggle = $('attMarkToggle');
    if (toggle) {
      toggle.addEventListener('click', async function () {
        var card = $('attMarkCard');
        card.hidden = !card.hidden;
        if (!card.hidden) {
          await fillAttStudents();
          if (!$('attMarkDate').value) {
            var t = new Date();
            $('attMarkDate').value = t.getFullYear() + '-' +
              String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
          }
          card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }
    var submit = $('attMarkSubmit');
    if (submit) { submit.addEventListener('click', submitAttMark); }
    var cancel = $('attMarkCancel');
    if (cancel) { cancel.addEventListener('click', function () { $('attMarkCard').hidden = true; }); }

    var rankHost = $('attRank');
    var recordsHost = $('attRecords');
    [rankHost, recordsHost].forEach(function (host) {
      if (!host) { return; }
      host.addEventListener('click', function (e) {
        var stu = e.target.closest('[data-att-student]');
        if (stu) {
          ATT.student = stu.getAttribute('data-att-student');
          if (ATT.data) { renderAttRecords(ATT.data); }
          return;
        }
        if (e.target.id === 'attClearStu') {
          ATT.student = '';
          if (ATT.data) { renderAttRecords(ATT.data); }
        }
      });
    });
  }

  async function loadAttendance() {
    bindAttOnce();
    loadDormBrief();
    var q = '/api/v1/attendance/overview?class_id=' + encodeURIComponent(S.cid) +
      '&period=' + ATT.period;
    if (ATT.period === 'month' && ATT.month) { q += '&month=' + ATT.month; }
    var d = await api(q);
    if (!d) {
      $('attKpis').innerHTML = '';
      $('attTrend').innerHTML = attEmpty('出勤数据暂不可用');
      $('attDonut').innerHTML = attEmpty('出勤数据暂不可用');
      $('attRank').innerHTML = attEmpty('出勤数据暂不可用');
      $('attRecords').innerHTML = attEmpty('出勤数据暂不可用');
      $('attLeaveList').innerHTML = attEmpty('请假数据暂不可用');
      return;
    }
    ATT.data = d;
    renderAttKpis(d);
    $('attTrend').innerHTML = attTrendSvg(d);
    $('attDonut').innerHTML = attDonutSvg(d);
    renderAttRank(d);
    renderAttRecords(d);
    renderAttLeaves(d);
    var range = $('attRange');
    if (range) {
      range.textContent = d.label + ' · ' + d.range.start + ' 至 ' + d.range.end;
    }
    $('attMonth').style.display = ATT.period === 'month' ? '' : 'none';
  }

  /* ---------------- 学情预警 ---------------- */
  async function loadLearning() {
    var d = await api('/api/v1/learning/overview?class_id=' + encodeURIComponent(S.cid));
    if (!d) { $('learnKpis').innerHTML = ''; }
    else {
      var hw = d.homework || {};
      $('learnKpis').innerHTML = [
        kpi('作业提交率', na(hw.rate, '%'), '本周全部学科'),
        kpi('低提交学生', { t: (hw.low || []).length + ' 人', cls: '' }, '提交率低于 70%')
      ].join('');
    }
    if (!S.watching) {
      var w = await api('/api/v1/report/watchlist?session_id=' + encodeURIComponent(S.sid));
      S.watching = w && w.card ? (w.card.items || []) : null;
    }
    renderWatch($('learnWatch'), $('learnWatchBadge'), 0);
    renderClassroom(d && d.classroom);
    await loadScores();
    if (d && d.homework && (d.homework.low || []).length) {
      $('learnLow').innerHTML =
        '<div class="card"><div class="card-head"><h2>作业提交偏低</h2></div><div class="card-body flush">' +
        '<table><thead><tr><th>学号</th><th>姓名</th><th>提交率</th></tr></thead><tbody>' +
        d.homework.low.map(function (x) {
          return '<tr><td>' + esc(stuNo(x)) + '</td><td>' + esc(x.name) + '</td><td>' + esc(x.rate) + '%</td></tr>';
        }).join('') + '</tbody></table></div></div>';
    } else {
      $('learnLow').innerHTML = '';
    }
  }

  function renderClassroom(data) {
    var box = $('learnClassroom');
    var badge = $('learnClassBadge');
    if (!box) { return; }
    if (!data) {
      box.innerHTML = empty('任课教师暂未上报课堂事件与作业');
      if (badge) { badge.textContent = '暂无'; }
      return;
    }
    var c = data.classroom || {}, hw = data.homework || {};
    if (badge) {
      badge.textContent = (c.count || 0) + ' 条课堂 · ' + (hw.missing || 0) + ' 条未交';
    }
    var head = '<div class="muted" style="margin-bottom:10px">' +
      esc(data.month) + '：课堂事件 ' + (c.count || 0) + ' 条（涉及 ' + (c.students || 0) + ' 人）· ' +
      '作业未交 ' + (hw.missing || 0) + ' 条 · 迟交 ' + (hw.late || 0) + ' 条 · ' +
      '登记 ' + (hw.dates || 0) + ' 天</div>';
    var items = data.items || [];
    if (!items.length) {
      box.innerHTML = head + empty('本月暂无课堂事件或作业异常');
      return;
    }
    box.innerHTML = head + '<table><thead><tr><th>日期</th><th>类型</th><th>学生</th>' +
      '<th>科目</th><th>说明</th></tr></thead><tbody>' + items.map(function (r) {
        return '<tr><td>' + esc(r.date) + '</td><td>' + esc(r.label) + '</td><td>' +
          esc((r.student_no ? r.student_no + ' · ' : '') + r.name) + '</td><td>' +
          esc(r.subject) + '</td><td>' + esc(r.note || '—') + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  async function loadScores() {
    var d = await api('/api/v1/scores/summary?class_id=' + encodeURIComponent(S.cid));
    var body = $('scoresBody');
    if (!d) { body.innerHTML = empty('暂无成绩数据，可先导入'); return; }
    var dist = d.distribution || {}, trend = d.trend || {};
    body.innerHTML = '<div class="muted" style="margin-bottom:12px">' + esc(d.exam) + ' · 共 ' + d.total + ' 人</div>' +
      '<div class="dist">' + Object.keys(dist).sort().map(function (k) {
        return '<div class="d"><span>' + esc(k) + ' 等</span><b>' + esc(dist[k]) + '</b></div>';
      }).join('') + '</div><table><thead><tr><th>趋势</th><th>人数</th></tr></thead><tbody>' +
      Object.keys(trend).map(function (k) {
        return '<tr><td>' + esc(k) + '</td><td>' + esc(trend[k]) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  /* ---------------- 德育量化 ---------------- */
  function moralFmt(v) { return (v > 0 ? '+' : '') + v; }
  function moralDay(day, compact) {
    // compact=true 月视图：只显示 D（标题已含月份）；compact=undefined 学期视图：M/D
    var p = String(day).split('-');
    if (p.length !== 3) { return day; }
    if (compact) { return Number(p[2]); }
    return Number(p[1]) + '/' + Number(p[2]);
  }
  function moralView(name) {
    S.moralView = name;
    $('moralClassPanel').hidden = name !== 'class';
    $('moralStudentsPanel').hidden = name !== 'students';
    document.querySelectorAll('[data-moral-view]').forEach(function (b) {
      var on = b.dataset.moralView === name;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }
  function moralTodayIso() {
    var d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function moralR1(v) { return Math.round(v * 10) / 10; }
  function moralNiceMax(v) {
    var m = Math.max(2, Math.abs(Number(v) || 0));
    var step = m <= 3 ? 1 : m <= 10 ? 2 : m <= 25 ? 5 : m <= 60 ? 10 : 20;
    return Math.ceil(m / step) * step;
  }
  /* 刻度上界：向上取整到 1/2/5/10/20/50 的整数倍 */
  function moralNiceCeil(v) {
    v = Math.abs(Number(v) || 0);
    if (!v) { return 0; }
    var step = v <= 2 ? 1 : v <= 6 ? 2 : v <= 12 ? 5 : v <= 30 ? 10 : v <= 60 ? 20 : 50;
    return Math.ceil(v / step) * step;
  }
  /* 单调三次插值（Fritsch–Carlson）：平滑但不过冲，曲线不会越过数据点 */
  function moralMonotonePath(pts) {
    var n = pts.length;
    if (!n) { return ''; }
    if (n === 1) { return 'M' + moralR1(pts[0].x) + ',' + moralR1(pts[0].y); }
    var i, dx = [], dy = [], s = [], t = [];
    for (i = 0; i < n - 1; i++) {
      dx[i] = pts[i + 1].x - pts[i].x;
      dy[i] = pts[i + 1].y - pts[i].y;
      s[i] = dy[i] / (dx[i] || 1);
    }
    t[0] = s[0];
    for (i = 1; i < n - 1; i++) {
      if (s[i - 1] * s[i] <= 0) { t[i] = 0; }
      else {
        var w1 = 2 * dx[i] + dx[i - 1], w2 = dx[i] + 2 * dx[i - 1];
        t[i] = (w1 + w2) / (w1 / s[i - 1] + w2 / s[i]);
      }
    }
    t[n - 1] = s[n - 2];
    var d = 'M' + moralR1(pts[0].x) + ',' + moralR1(pts[0].y);
    for (i = 0; i < n - 1; i++) {
      var x1 = pts[i].x + dx[i] / 3, y1 = pts[i].y + t[i] * dx[i] / 3;
      var x2 = pts[i + 1].x - dx[i] / 3, y2 = pts[i + 1].y - t[i + 1] * dx[i] / 3;
      var lo = Math.min(pts[i].y, pts[i + 1].y), hi = Math.max(pts[i].y, pts[i + 1].y);
      y1 = Math.min(hi, Math.max(lo, y1));
      y2 = Math.min(hi, Math.max(lo, y2));
      d += ' C' + moralR1(x1) + ',' + moralR1(y1) + ' ' + moralR1(x2) + ',' + moralR1(y2) +
        ' ' + moralR1(pts[i + 1].x) + ',' + moralR1(pts[i + 1].y);
    }
    return d;
  }
  function moralShortDate(dayStr, period) {
    var p = String(dayStr).split('-');
    if (p.length !== 3) { return dayStr; }
    if (period === 'week') { return WEEK[(new Date(dayStr + 'T00:00:00').getDay() + 6) % 7]; }
    if (period === 'term') { return Number(p[1]) + '/' + Number(p[2]); }
    return String(Number(p[2]));
  }
  /* 主走势：当日得分/扣分细柱 + 净变化曲线 + 7 日均线；宽度自适应容器，字号不做缩放 */
  function moralTrendSvg(items, period, width) {
    if (!items || !items.length) { return empty('该周期暂无德育数据'); }
    var n = items.length;
    var W = Math.max(320, Math.min(1080, Math.round(width || 900)));
    var H = 268, L = 40, R = 14, T = 14, B = 32;
    var iw = W - L - R, ih = H - T - B;
    var posMax = 0, negMin = 0, total = 0;
    items.forEach(function (d) {
      total += Number(d.count || 0);
      posMax = Math.max(posMax, Number(d.positive || 0), Number(d.net || 0));
      negMin = Math.min(negMin, Number(d.negative || 0), Number(d.net || 0));
    });
    var top = moralNiceCeil(posMax), bottom = -moralNiceCeil(negMin);
    if (!top && !bottom) { top = 2; bottom = -2; }
    else if (!top) { top = Math.max(1, Math.abs(bottom) * .4); }
    else if (!bottom) { bottom = -Math.max(1, top * .4); }
    var span = (top - bottom) || 1;
    function y(v) { return T + (top - Number(v || 0)) / span * ih; }
    var zero = y(0), slot = iw / n;
    function cx(i) { return L + (i + .5) * slot; }
    var barW = Math.max(2.5, Math.min(18, slot * (n <= 8 ? .46 : .34)));
    var out = '<svg class="moral-trend-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="班级每日德育量化走势">' +
      '<defs>' +
      '<linearGradient id="moralTrendGain" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="#4C8C6B" stop-opacity=".20"/>' +
      '<stop offset="100%" stop-color="#4C8C6B" stop-opacity="0"/></linearGradient>' +
      '<linearGradient id="moralTrendLoss" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="#BA5A4C" stop-opacity="0"/>' +
      '<stop offset="100%" stop-color="#BA5A4C" stop-opacity=".20"/></linearGradient>' +
      '<clipPath id="moralClipUp"><rect x="' + L + '" y="' + T + '" width="' + iw + '" height="' +
      moralR1(Math.max(0, zero - T)) + '"/></clipPath>' +
      '<clipPath id="moralClipDown"><rect x="' + L + '" y="' + moralR1(zero) + '" width="' + iw +
      '" height="' + moralR1(Math.max(0, T + ih - zero)) + '"/></clipPath></defs>';
    [top / 2, bottom / 2].forEach(function (v) {
      if (!v) { return; }
      out += '<line class="mt-grid" x1="' + L + '" y1="' + moralR1(y(v)) + '" x2="' + (W - R) +
        '" y2="' + moralR1(y(v)) + '"></line>';
    });
    out += '<line class="mt-grid zero" x1="' + L + '" y1="' + moralR1(zero) + '" x2="' + (W - R) +
      '" y2="' + moralR1(zero) + '"></line>';
    [top, 0, bottom].forEach(function (v) {
      out += '<text class="mt-axis" x="' + (L - 8) + '" y="' + moralR1(y(v) + 3.5) +
        '" text-anchor="end">' + esc(moralFmt(v)) + '</text>';
    });
    var bars = '', hits = '', labels = '', dots = '', peakIdx = 0;
    items.forEach(function (d, i) {
      var pos = Number(d.positive || 0), neg = Number(d.negative || 0);
      if (Math.abs(Number(d.net || 0)) > Math.abs(Number(items[peakIdx].net || 0))) { peakIdx = i; }
      var x = cx(i) - barW / 2;
      if (pos > 0) {
        bars += '<rect class="mt-bar-gain" x="' + moralR1(x) + '" y="' + moralR1(y(pos)) +
          '" width="' + moralR1(barW) + '" height="' + moralR1(Math.max(1, zero - y(pos))) +
          '" rx="' + moralR1(Math.min(3, barW / 2)) + '"></rect>';
      }
      if (neg < 0) {
        bars += '<rect class="mt-bar-loss" x="' + moralR1(x) + '" y="' + moralR1(zero) +
          '" width="' + moralR1(barW) + '" height="' + moralR1(Math.max(1, y(neg) - zero)) +
          '" rx="' + moralR1(Math.min(3, barW / 2)) + '"></rect>';
      }
      hits += '<rect class="mt-hit" data-i="' + i + '" x="' + moralR1(cx(i) - slot / 2) + '" y="' + T +
        '" width="' + moralR1(slot) + '" height="' + ih + '"></rect>';
    });
    var netPts = items.map(function (d, i) { return { x: cx(i), y: y(d.net || 0) }; });
    var lineD = moralMonotonePath(netPts);
    var areaD = lineD + ' L' + moralR1(netPts[n - 1].x) + ',' + moralR1(zero) +
      ' L' + moralR1(netPts[0].x) + ',' + moralR1(zero) + ' Z';
    out += '<path class="mt-area-gain" clip-path="url(#moralClipUp)" d="' + areaD + '"></path>' +
      '<path class="mt-area-loss" clip-path="url(#moralClipDown)" d="' + areaD + '"></path>' +
      bars;
    if (n >= 10) {
      var win = 7, acc = 0, avgPts = [];
      items.forEach(function (d, i) {
        acc += Number(d.net || 0);
        if (i >= win) { acc -= Number(items[i - win].net || 0); }
        avgPts.push({ x: cx(i), y: y(acc / Math.min(i + 1, win)) });
      });
      out += '<path class="mt-avg" d="' + moralMonotonePath(avgPts) + '"></path>';
    }
    out += '<path class="mt-line" pathLength="1" d="' + lineD + '"></path>';
    items.forEach(function (d, i) {
      if (n > 14 && i !== peakIdx) { return; }
      out += '<circle class="mt-dot" cx="' + moralR1(cx(i)) + '" cy="' + moralR1(netPts[i].y) + '" r="2.6"></circle>';
    });
    var step = n <= 8 ? 1 : n <= 14 ? 2 : Math.ceil(n / 8);
    items.forEach(function (d, i) {
      if (i % step !== 0 && i !== n - 1) { return; }
      var cls = 'mt-xlabel' + (i === peakIdx && total ? ' peak' : '');
      labels += '<text class="' + cls + '" x="' + moralR1(cx(i)) + '" y="' + (H - 10) +
        '" text-anchor="middle">' + esc(moralShortDate(d.date, period)) + '</text>';
    });
    out += labels + dots;
    if (!total) {
      out += '<text class="mt-empty" x="' + moralR1(L + iw / 2) + '" y="' + moralR1(zero - 12) +
        '" text-anchor="middle">该周期暂无已确认的德育事件</text>' +
        '<text class="mt-empty" x="' + moralR1(L + iw / 2) + '" y="' + moralR1(zero + 12) +
        '" text-anchor="middle" style="font-size:11px;opacity:.75">在「德育台账」登记并确认事件后，这里会自动生成走势</text>';
    }
    out += '<line class="mt-cursor" x1="0" y1="' + T + '" x2="0" y2="' + (T + ih) +
      '" style="display:none"></line>' + hits + '</svg>';
    S.moralChart = { W: W, L: L, T: T, iw: iw, ih: ih, n: n, slot: slot, items: items, period: period };
    return out;
  }
  function moralTrendFootText(items) {
    if (!items || !items.length) { return '—'; }
    var active = 0, hi = 0, lo = 0, sum = 0;
    items.forEach(function (d) {
      var net = Number(d.net || 0);
      sum += net;
      if (Number(d.count || 0) > 0) { active++; }
      hi = Math.max(hi, net);
      lo = Math.min(lo, net);
    });
    return '统计 ' + items.length + ' 天 · 有事件 ' + active + ' 天 · 单日最高 ' + moralFmt(hi) +
      ' · 单日最低 ' + moralFmt(lo) + ' · 区间净变化 ' + moralFmt(sum) + ' 分';
  }
  /* 概览区迷你走势：累计净分，只做氛围与趋势提示 */
  function moralSpark(items) {
    var box = $('moralHeroSpark');
    if (!box) { return; }
    if (!items || items.length < 2) { box.innerHTML = ''; return; }
    var w = 132, h = 40, pad = 2, acc = 0;
    var pts = items.map(function (d, i) {
      acc += Number(d.net || 0);
      return { x: pad + i * (w - pad * 2) / (items.length - 1), y: acc };
    });
    var min = 0, max = 0;
    pts.forEach(function (p) { min = Math.min(min, p.y); max = Math.max(max, p.y); });
    if (min === max) { max = min + 1; }
    var mapped = pts.map(function (p) {
      return { x: p.x, y: h - pad - (p.y - min) / (max - min) * (h - pad * 2) };
    });
    var d = moralMonotonePath(mapped), last = mapped[mapped.length - 1];
    box.innerHTML = '<path class="fill" d="' + d + ' L' + moralR1(last.x) + ',' + (h - pad) +
      ' L' + moralR1(mapped[0].x) + ',' + (h - pad) + ' Z"></path>' +
      '<path class="line" d="' + d + '"></path>' +
      '<circle cx="' + moralR1(last.x) + '" cy="' + moralR1(last.y) + '" r="2.2"></circle>';
  }
  function renderMoralTrend(items, period) {
    var box = $('moralDailyChart');
    if (!box) { return; }
    box.innerHTML = moralTrendSvg(items, period, box.clientWidth || 900);
    var foot = $('moralTrendFoot');
    if (foot) { foot.textContent = moralTrendFootText(items); }
    moralBindTrend();
  }
  function moralBindTrend() {
    var box = $('moralDailyChart'), tip = $('moralTip');
    if (!box || !tip || box.dataset.bound === '1') { return; }
    box.dataset.bound = '1';
    var lastIdx = -1;
    function hide() {
      tip.hidden = true;
      lastIdx = -1;
      var cur = box.querySelector('.mt-cursor');
      if (cur) { cur.style.display = 'none'; }
    }
    box.addEventListener('pointerleave', hide);
    box.addEventListener('pointermove', function (e) {
      var geo = S.moralChart, svg = box.querySelector('svg');
      if (!geo || !svg) { return; }
      var rect = svg.getBoundingClientRect();
      var scale = rect.width / geo.W;
      if (!scale) { return; }
      var idx = Math.floor(((e.clientX - rect.left) / scale - geo.L) / geo.slot);
      idx = Math.max(0, Math.min(geo.n - 1, idx));
      var cur = svg.querySelector('.mt-cursor');
      if (cur) {
        cur.style.display = '';
        cur.setAttribute('transform', 'translate(' + moralR1(geo.L + (idx + .5) * geo.slot) + ',0)');
      }
      if (idx !== lastIdx) {
        lastIdx = idx;
        var d = geo.items[idx];
        var parts = String(d.date).split('-');
        var title = parts.length === 3 ? (Number(parts[1]) + ' 月 ' + Number(parts[2]) + ' 日') : d.date;
        tip.innerHTML = '<b>' + esc(title + ' · ' + WEEK[(new Date(d.date + 'T00:00:00').getDay() + 6) % 7]) + '</b>' +
          '<span class="t-gain">得分 ' + esc(moralFmt(Number(d.positive || 0))) + '</span>' +
          '<span class="t-loss">扣分 ' + esc(moralFmt(Number(d.negative || 0))) + '</span>' +
          '<span>净变化 ' + esc(moralFmt(Number(d.net || 0))) + ' · ' + esc(d.count || 0) + ' 条</span>';
      }
      var wrap = box.parentNode.getBoundingClientRect();
      var px = e.clientX - wrap.left;
      px = Math.max(86, Math.min(wrap.width - 86, px));
      tip.hidden = false;
      tip.style.left = px + 'px';
      tip.style.top = (rect.top - wrap.top + 6) + 'px';
    });
  }
  function moralCategoryBars(items, kind) {
    if (!items || !items.length) {
      return '<div class="empty">' + (kind === 'gain' ? '该周期暂无已确认的加分记录' : '该周期暂无已确认的扣分记录') + '</div>';
    }
    var total = 0, max = 1;
    items.forEach(function (x) {
      var v = Math.abs(Number(x.points || 0));
      total += v;
      max = Math.max(max, v);
    });
    total = total || 1;
    return items.map(function (x) {
      var pts = Math.abs(Number(x.points || 0));
      var width = Math.max(5, Math.round(pts / max * 100));
      var share = Math.round(pts / total * 100);
      return '<div class="moral-bar-row">' +
        '<div class="moral-bar-top"><span class="moral-bar-name">' + esc(x.category || '其他') + '</span>' +
        '<span class="moral-bar-val ' + kind + '">' + esc((kind === 'gain' ? '+' : '−') + pts) + ' 分</span></div>' +
        '<div class="moral-bar-track"><i class="' + kind + '" style="width:' + width + '%"></i></div>' +
        '<div class="moral-bar-meta"><span>' + esc(x.count || 0) + ' 次</span><span>占比 ' + share + '%</span></div>' +
        '</div>';
    }).join('');
  }
  function moralScoreStyle(score) {
    var delta = score - 100;
    if (!delta) { return '--score-bg:#F7F3EA;--score-accent:#A79368;--score-ink:#6E675C'; }
    var level = Math.min(4, Math.floor((Math.abs(delta) - 1) / 2));
    var palette = delta < 0 ? [
      ['#FDF0ED', '#C97567', '#8E2F25'], ['#F8DCD6', '#BC5546', '#85241C'],
      ['#F0BDB3', '#A93E32', '#761A14'], ['#E7A093', '#923126', '#691912'],
      ['#D87B6C', '#762019', '#57100C']
    ] : [
      ['#EDF7F0', '#579A76', '#276043'], ['#D8EDDE', '#3F8460', '#20543B'],
      ['#B7DBC3', '#2E704D', '#194831'], ['#8FC4A2', '#205C3D', '#123C28'],
      ['#66A983', '#174A32', '#0D3522']
    ];
    var p = palette[level];
    return '--score-bg:' + p[0] + ';--score-accent:' + p[1] + ';--score-ink:' + p[2];
  }
  function renderMoralStudents() {
    var body = $('moralStudentCards');
    if (!S.moralData) { body.innerHTML = empty('学生量化数据暂不可用'); return; }
    var items = (S.moralData.students || []).slice();
    function byId(a, b) { return String(a.student_id).localeCompare(String(b.student_id), 'zh-CN', { numeric: true }); }
    items.sort(function (a, b) {
      if (S.moralSort === 'asc') { return a.total_score - b.total_score || byId(a, b); }
      if (S.moralSort === 'desc') { return b.total_score - a.total_score || byId(a, b); }
      return byId(a, b);
    });
    if (!items.length) { body.innerHTML = empty('本班暂无学生名册'); return; }
    body.innerHTML = items.map(function (x) {
      var delta = x.total_score - 100;
      var trend = delta > 0 ? '↑' : delta < 0 ? '↓' : '—';
      var cls = delta > 0 ? 'gain' : delta < 0 ? 'loss' : '';
      return '<button type="button" class="moral-student" data-moral-stu="' + esc(x.student_id) + '" style="' + moralScoreStyle(x.total_score) + '" title="' + esc((x.name || '') + ' · 学号 ' + stuNo(x) + ' · 正 ' + x.positive + ' 负 ' + x.negative + ' · ' + x.event_count + ' 条记录') + '">' +
        '<span class="moral-student-top"><span class="moral-student-avatar">' + esc((x.name || '生').slice(0, 1)) + '</span>' +
        '<span class="moral-student-name"><b>' + esc(x.name || stuNo(x)) + '</b><small>' + esc(stuNo(x)) + '</small></span>' +
        '<span class="moral-student-open">详情 ›</span></span>' +
        '<span class="moral-student-score"><b>' + esc(x.total_score) + '</b><em>分</em><small class="' + cls + '">' + trend + '</small></span>' +
        '<span class="moral-student-foot"><span class="gain">+' + x.positive + '</span><span class="loss">−' + x.negative + '</span><span>' + x.event_count + ' 条</span></span></button>';
    }).join('');
  }
  function moralDetailGroup(title, items, kind) {
    if (!items.length) { return ''; }
    return '<section class="moral-detail-group"><h4>' + esc(title) + '<span>' + items.length + ' 条</span></h4>' +
      items.map(function (x) {
        var status = x.status === 'confirmed' ? '已确认' : x.status === 'pending' ? '待确认 · 不计分' : '已作废 · 不计分';
        return '<div class="moral-event ' + kind + '"><div class="moral-event-head"><span>' + esc(x.event_date) + ' · ' + esc(x.category) + '</span><b>' + esc(moralFmt(x.points)) + ' 分</b></div>' +
          '<p>' + esc(x.fact || '未填写具体事实说明') + '</p><small>' + esc(x.source || '政教处事件登记') + ' · ' + esc(status) + '</small></div>';
      }).join('') + '</section>';
  }
  function moralDetailClose() { $('moralDetailModal').hidden = true; }
  function moralDetailBarSvg(daily, period) {
    var n = daily.length || 1, bw = 14, totalW = Math.max(520, n * 22 + 60);
    if (period === 'day') { bw = 36; totalW = 220; }
    else if (period === 'month') { bw = 8; totalW = Math.max(1200, n * 24 + 80); }
    else if (period === 'term') { bw = 5; totalW = Math.max(1200, Math.min(n * 18 + 80, 1680)); }
    var w = totalW, zero = 110, range = 72, left = 38, right = 14, h = 240;
    var plotW = w - left - right, max = 5;
    daily.forEach(function (d) { max = Math.max(max, Math.abs(d.net || 0)); });
    max = Math.max(5, Math.ceil(max / 5) * 5);
    function y(v) { return zero - v / max * range; }
    var out = '<svg class="student-detail-bar" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="每日净得分">';
    [max, max / 2, 0, -max / 2, -max].forEach(function (v) {
      var yy = y(v);
      out += '<line x1="' + left + '" y1="' + yy + '" x2="' + (w - right) + '" y2="' + yy + '" class="moral-grid' + (v === 0 ? ' zero' : '') + '"></line>';
      out += '<text x="' + (left - 4) + '" y="' + (yy + 3) + '" class="moral-axis" text-anchor="end">' + moralFmt(v) + '</text>';
    });
    daily.forEach(function (d, i) {
      var center = left + (i + .5) * plotW / daily.length;
      var net = Number(d.net || 0);
      var py = y(net);
      var hh = Math.max(2, Math.abs(net) / max * range);
      if (net >= 0) {
        out += '<g><title>' + esc(d.date + ' 净 ' + moralFmt(net)) + '</title><rect x="' + (center - bw / 2) + '" y="' + py + '" width="' + bw + '" height="' + Math.max(2, zero - py) + '" rx="2" class="moral-bar-gain"></rect></g>';
      } else {
        out += '<g><title>' + esc(d.date + ' 净 ' + moralFmt(net)) + '</title><rect x="' + (center - bw / 2) + '" y="' + zero + '" width="' + bw + '" height="' + hh + '" rx="2" class="moral-bar-loss"></rect></g>';
      }
      // 日期标签：周/月只显示 D（标题已含"本周"/"本月"）；term 稀疏；day 全部
      var showLabel = true, compact = false;
      if (period === 'week') {
        compact = true;
      } else if (period === 'month') {
        showLabel = (i % Math.max(1, Math.ceil(n / 15)) === 0);
        compact = true;
      } else if (period === 'term') {
        showLabel = (i % Math.max(1, Math.ceil(n / 10)) === 0);
      }
      if (showLabel) out += '<text x="' + center + '" y="' + (h - 4) + '" class="axis-label">' + esc(moralDay(d.date, compact)) + '</text>';
    });
    return out + '</svg>';
  }
  function moralDetailLineSvg(daily, period) {
    // 累计净得分折线
    var n = daily.length || 1, totalW = Math.max(520, n * 22 + 60);
    if (period === 'day') totalW = 220;
    else if (period === 'month') totalW = Math.max(1200, n * 24 + 80);
    else if (period === 'term') totalW = Math.max(1200, Math.min(n * 18 + 80, 1680));
    var w = totalW, zero = 110, range = 72, left = 38, right = 14, h = 240;
    var plotW = w - left - right;
    var cum = 0, points = [];
    daily.forEach(function (d) {
      cum += Number(d.net || 0);
      points.push({ date: d.date, v: cum });
    });
    var vmax = 5;
    points.forEach(function (p) { vmax = Math.max(vmax, Math.abs(p.v)); });
    vmax = Math.max(5, Math.ceil(vmax / 5) * 5);
    function y(v) { return zero - v / vmax * range; }
    var out = '<svg class="student-detail-line" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="累计净得分折线">';
    [vmax, vmax / 2, 0, -vmax / 2, -vmax].forEach(function (v) {
      var yy = y(v);
      out += '<line x1="' + left + '" y1="' + yy + '" x2="' + (w - right) + '" y2="' + yy + '" class="axis"></line>';
      out += '<text x="' + (left - 4) + '" y="' + (yy + 3) + '" class="axis-label" text-anchor="end">' + moralFmt(v) + '</text>';
    });
    var poly = [];
    points.forEach(function (p, i) {
      var xx = left + (i + .5) * plotW / points.length;
      poly.push(xx + ',' + y(p.v));
    });
    out += '<polyline class="line-path" points="' + poly.join(' ') + '"></polyline>';
    points.forEach(function (p, i) {
      var xx = left + (i + .5) * plotW / points.length;
      var yy = y(p.v);
      out += '<circle class="line-dot" cx="' + xx + '" cy="' + yy + '" r="2.2"><title>' + esc(p.date + ' 累计 ' + moralFmt(p.v)) + '</title></circle>';
      var showLabel = true, compact = false;
      if (period === 'week') {
        compact = true;
      } else if (period === 'month') {
        showLabel = (i % Math.max(1, Math.ceil(n / 15)) === 0);
        compact = true;
      } else if (period === 'term') {
        showLabel = (i % Math.max(1, Math.ceil(n / 10)) === 0);
      }
      if (showLabel) out += '<text x="' + xx + '" y="' + (h - 4) + '" class="axis-label">' + esc(moralDay(p.date, compact)) + '</text>';
    });
    return out + '</svg>';
  }
  async function moralDetailOpen(sid) {
    var stu = ((S.moralData && S.moralData.students) || []).filter(function (x) { return x.student_id === sid; })[0];
    if (!stu || !S.moralData) { return; }
    var period = S.moralPeriod || 'week';
    var periodLabel = (S.moralData && (S.moralData.period_title || S.moralData.period_label)) ||
      (period === 'day' ? '当日' : period === 'month' ? '本月' : period === 'term' ? '本学期' : '本周');
    $('moralDetailTitle').textContent = stu.name + ' · ' + periodLabel + '德育明细';
    $('moralDetailBody').innerHTML = '<div class="loading">正在加载个人明细…</div>';
    $('moralDetailModal').hidden = false;
    var d = await api('/api/v1/moral/records?class_id=' + encodeURIComponent(S.cid) + '&student_id=' + encodeURIComponent(sid) +
      '&start=' + encodeURIComponent(S.moralData.start) + '&end=' + encodeURIComponent(S.moralData.end));
    if (!d) { $('moralDetailBody').innerHTML = empty('个人明细加载失败'); return; }
    var items = d.items || [];
    // 前端按日聚合出每日净得分（学生个人可能有某些天无记录 → 净 0）
    var dailyMap = {}, start = S.moralData.start, end = S.moralData.end;
    (items || []).forEach(function (x) {
      if (x.status !== 'confirmed') return;
      dailyMap[x.event_date] = (dailyMap[x.event_date] || 0) + Number(x.points || 0);
    });
    // 生成完整日期序列
    var daily = [];
    if (start && end) {
      var cur = new Date(start + 'T00:00:00'), endD = new Date(end + 'T00:00:00');
      for (var i = 0; cur <= endD; i++) {
        var dstr = cur.toISOString().slice(0, 10);
        daily.push({ date: dstr, net: dailyMap[dstr] || 0 });
        cur.setDate(cur.getDate() + 1);
      }
    }
    var losses = items.filter(function (x) { return x.points < 0; });
    var gains = items.filter(function (x) { return x.points >= 0; });
    $('moralDetailBody').innerHTML = '<div class="moral-detail-summary" style="' + moralScoreStyle(stu.total_score) + '">' +
      '<div><span>' + esc(stu.student_id) + '</span><b>' + esc(stu.name) + '</b></div><strong>' + esc(stu.total_score) + '<small> 分</small></strong>' +
      '<p>' + esc(periodLabel) + ' · 得分 ' + moralFmt(stu.positive) + ' · 扣分 ' + moralFmt(stu.negative) + ' · 基准 100</p></div>' +
      '<div class="moral-detail-charts">' +
      '<div class="moral-detail-chart"><h4>每日净得分</h4>' + moralDetailBarSvg(daily, period) + '</div>' +
      '<div class="moral-detail-chart"><h4>累计净得分趋势</h4>' + moralDetailLineSvg(daily, period) + '</div>' +
      '</div>' +
      (items.length ? moralDetailGroup('扣分明细', losses, 'loss') + moralDetailGroup('加分明细', gains, 'gain') : empty(periodLabel + '暂无德育事件记录')) +
      '<p class="moral-detail-note">仅已确认事件计入总得分；待确认与已作废事件仅作过程留痕。</p>';
  }
  /* 锚点控件：月用月份选择器，学期用下拉 */
  function moralSyncAnchor(d) {
    var p = (d && d.period) || S.moralPeriod || 'month';
    var start = (d && d.start) || '';
    $('moralAnchorMonthWrap').hidden = p !== 'month';
    $('moralAnchorTermWrap').hidden = p !== 'term';
    if (start) { $('moralAnchorMonth').value = start.slice(0, 7); }
    var terms = (d && d.terms) || S.moralTerms || [];
    if (terms.length) {
      S.moralTerms = terms;
      var sel = $('moralAnchorTerm');
      sel.innerHTML = terms.map(function (t) {
        return '<option value="' + esc(t.start) + '">' + esc(t.title) + '（' + esc(t.start) + ' ~ ' + esc(t.end) + '）</option>';
      }).join('');
      sel.value = start;
      if (!sel.value) { sel.value = (terms.filter(function (t) { return t.current; })[0] || terms[0]).start; }
    }
  }
  async function loadMoral() {
    var p = S.moralPeriod || 'month';
    var url = '/api/v1/moral/summary?session_id=' + encodeURIComponent(S.sid) + '&class_id=' + encodeURIComponent(S.cid) +
      '&period=' + encodeURIComponent(p);
    if (p === 'month' && S.moralMonth) { url += '&anchor=' + encodeURIComponent(S.moralMonth + '-01'); }
    if (p === 'term' && S.moralTerm) { url += '&anchor=' + encodeURIComponent(S.moralTerm); }
    var d = await api(url);
    S.moralData = d;
    if (!d) {
      $('moralStrip').innerHTML = ''; $('moralDailyChart').innerHTML = empty('德育图表暂不可用');
      $('moralGainChart').innerHTML = ''; $('moralLossChart').innerHTML = '';
      $('moralPending').innerHTML = empty('德育数据暂不可用'); $('moralStudentCards').innerHTML = empty('学生量化数据暂不可用');
      $('moralOverviewMeta').textContent = '数据暂不可用，请稍后重试';
      $('moralNetValue').textContent = '—';
      $('moralNetValue').className = '';
      $('moralNetNote').textContent = '基准 100 分';
      $('moralHeroSpark').innerHTML = '';
      $('moralTrendFoot').textContent = '—';
      badge('moralPendingBadge', '不可用', 'danger');
    } else {
      S.moralMonth = (d.start || '').slice(0, 7);
      S.moralTerm = d.period === 'term' ? d.start : S.moralTerm;
      S.moralTerms = d.terms || S.moralTerms;
      $('moralPeriod').innerHTML = '<b>' + esc(d.period_title || d.period_label || '本月') + '</b>' +
        '<span>' + esc(d.start + ' — ' + d.end) + ' · ' + d.size + ' 人 · 基准 100 分</span>';
      $('moralOverviewTitle').textContent = (d.period_title || d.period_label || '本月') + '班级德育量化';
      $('moralOverviewMeta').textContent = '统计区间 ' + d.start + ' — ' + d.end + ' · 全班 ' + d.size +
        ' 人 · 已确认 ' + d.confirmed_count + ' 条事件';
      moralSyncAnchor(d);
      var delta = Number(d.week_delta || 0);
      var netEl = $('moralNetValue');
      netEl.innerHTML = esc(moralFmt(delta)) + '<small> 分</small>';
      netEl.className = delta > 0 ? 'gain' : delta < 0 ? 'loss' : '';
      $('moralNetNote').textContent = '已确认 ' + d.confirmed_count + ' 条 · 基准 100 分';
      moralSpark(d.daily || []);
      var gainCount = 0, lossCount = 0;
      (d.positive_categories || []).forEach(function (x) { gainCount += Number(x.count || 0); });
      (d.negative_categories || []).forEach(function (x) { lossCount += Number(x.count || 0); });
      $('moralStrip').innerHTML =
        '<div class="moral-metric"><span>加分合计</span><b class="gain">' + moralFmt(d.positive_points) +
          '<small> 分</small></b><em>' + gainCount + ' 次正向事件</em></div>' +
        '<div class="moral-metric"><span>扣分合计</span><b class="loss">' + moralFmt(d.negative_points) +
          '<small> 分</small></b><em>' + lossCount + ' 次负向事件</em></div>' +
        '<div class="moral-metric"><span>已确认事件</span><b>' + d.confirmed_count +
          '<small> 条</small></b><em>计入班级量化</em></div>' +
        '<div class="moral-metric"><span>待确认事件</span><b>' + (d.pending || []).length +
          '<small> 条</small></b><em>确认后计入</em></div>';
      renderMoralTrend(d.daily || [], d.period || S.moralPeriod);
      $('moralGainChart').innerHTML = moralCategoryBars(d.positive_categories || [], 'gain');
      $('moralLossChart').innerHTML = moralCategoryBars(d.negative_categories || [], 'loss');
      badge('moralGainBadge', (d.positive_categories || []).length + ' 类', 'ok');
      badge('moralLossBadge', (d.negative_categories || []).length + ' 类', (d.negative_categories || []).length ? 'danger' : 'ok');
      renderMoralStudents();
      badge('moralPendingBadge', (d.pending || []).length ? (d.pending || []).length + ' 条' : '无',
        (d.pending || []).length ? 'warn' : 'ok');
      if (!(d.pending || []).length) { $('moralPending').innerHTML = empty('没有待确认的事件'); }
      else {
        $('moralPending').innerHTML = '<table><thead><tr><th>学生</th><th>类别</th><th>分值</th><th>说明</th><th>操作</th></tr></thead><tbody>' +
          d.pending.map(function (p) {
            return '<tr><td>' + esc(p.student_masked) + '</td><td>' + esc(p.category) + '</td><td>' +
              moralFmt(p.points) + '</td><td>' + esc(p.fact) + '</td><td><div class="tools">' +
              '<button type="button" class="btn sm primary" data-moral="' + esc(p.id) + '" data-d="confirm">确认</button>' +
              '<button type="button" class="btn sm ghost" data-moral="' + esc(p.id) + '" data-d="cancel">作废</button>' +
              '</div></td></tr>';
          }).join('') + '</tbody></table>';
      }
    }
    await loadMoralLog();
  }
  async function loadMoralLog() {
    var d = await api('/api/v1/moral/records?class_id=' + encodeURIComponent(S.cid));
    var body = $('moralLog'), items = d ? (d.items || []) : null;
    if (!items) { body.innerHTML = empty('台账加载失败'); badge('moralLogBadge', '不可用', 'danger'); return; }
    badge('moralLogBadge', items.length ? items.length + ' 条' : '暂无', items.length ? '' : 'ok');
    if (!items.length) { body.innerHTML = empty('还没有德育记录'); return; }
    body.innerHTML = '<table><thead><tr><th>日期</th><th>学生</th><th>类别</th><th>分值</th><th>状态</th></tr></thead><tbody>' +
      items.slice(0, 80).map(function (x) {
        var pos = x.polarity === 'positive';
        var st = x.status === 'confirmed' ? '<span class="tag pos">已确认</span>' :
          x.status === 'pending' ? '<span class="tag pending">待确认</span>' : '<span class="tag neg">已作废</span>';
        return '<tr><td>' + esc(x.event_date) + '</td><td>' + esc(x.name || stuNo(x)) + '</td><td>' +
          esc(x.category) + '</td><td>' + (pos ? '+' : '') + esc(x.points) + '</td><td>' + st + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  /* ---------------- 班务减负 ---------------- */
  async function loadAffairs() {
    var d = await api('/api/v1/todo/list?session_id=' + encodeURIComponent(S.sid));
    var body = $('affairsBody');
    if (!d) { body.innerHTML = empty('班务数据暂不可用'); return; }
    var items = d.items || [];
    badge('affairsBadge', items.length ? items.length + ' 项待办' : '暂无', items.length ? 'warn' : 'ok');
    body.innerHTML = items.length ?
      '<table><thead><tr><th>时间</th><th>类型</th><th>事由</th><th>说明</th><th>操作</th></tr></thead><tbody>' +
      items.map(function (x) {
        return '<tr><td>' + esc((x.ts || '').replace('T', ' ').slice(5, 16)) + '</td><td>' +
          esc((d.kinds && d.kinds[x.kind]) || x.kind) + '</td><td>' + esc(x.category) + '</td><td>' +
          esc(x.fact || '—') + '</td><td><button type="button" class="btn sm" data-close="' + esc(x.id) + '">完成</button></td></tr>';
      }).join('') + '</tbody></table>' : empty('本周没有待办事项');
    var s = await api('/api/v1/todo/referrals?session_id=' + encodeURIComponent(S.sid));
    var slips = s && s.slips ? s.slips : [];
    badge('slipBadge', slips.length ? slips.length + ' 张' : '无', slips.length ? '' : 'ok');
    $('slipBody').innerHTML = slips.length ?
      '<table><thead><tr><th>学生</th><th>事由</th><th>状态</th></tr></thead><tbody>' +
      slips.map(function (x) {
        return '<tr><td>' + esc(stuNo(x)) + '</td><td>' + esc(x.category) + '</td><td>' +
          '<span class="tag">' + esc(x.status_text || x.status) + '</span></td></tr>';
      }).join('') + '</tbody></table>' : empty('暂无转介回执');
  }

  /* ---------------- 课堂天地（只读课程表） ---------------- */
  async function loadTimetable() {
    var grid = $('ttGrid');
    var kpis = $('ttKpis');
    if (!grid) { return; }
    grid.innerHTML = '<div class="loading">加载中…</div>';
    var d = await api('/api/v1/timetable/class-view?session_id=' + encodeURIComponent(S.sid) +
      (S.cid ? '&class_id=' + encodeURIComponent(S.cid) : ''));
    if (!d) {
      grid.innerHTML = empty('课程表加载失败，请稍后重试');
      return;
    }
    // 标题
    $('ttTitle').textContent = (d.class_name || d.class_id || '') + ' 班课程表';
    $('ttTerm').textContent = d.term || '';

    var weekdays = d.weekdays || WEEK;
    var teachingPeriods = d.teaching_periods || d.periods || [];
    var slots = d.slots || [];

    if (!teachingPeriods.length) {
      grid.innerHTML = empty('本学期尚未配置上课时间表，请联系教务处');
      kpis.innerHTML = '';
      return;
    }

    // 构建格位查找: (weekday, period) -> slot
    var slotMap = {};
    for (var si = 0; si < slots.length; si++) {
      var s = slots[si];
      slotMap[(s.weekday) + ',' + (s.period)] = s;
    }

    // 按上午/下午/晚上分类 period
    function classifyPeriod(p) {
      var kind = (p.kind || '').toLowerCase();
      var label = p.label || '';
      var start = p.start || '';
      if (kind === 'morning_study' || label.indexOf('早自习') >= 0) return 'morning';
      if (kind === 'evening_study' || label.indexOf('晚自习') >= 0) return 'evening';
      // 兜底: 开始时间
      if (start) {
        var h = parseInt(start.split(':')[0], 10);
        if (h < 12) return 'morning';
        if (h < 17) return 'afternoon';
        return 'evening';
      }
      // 按 period 编号兜底
      var per = parseInt(p.period, 10);
      if (per <= 5) return 'morning';
      if (per <= 9) return 'afternoon';
      return 'evening';
    }

    // 分类 periods
    var buckets = { morning: [], afternoon: [], evening: [] };
    for (var pi = 0; pi < teachingPeriods.length; pi++) {
      teachingPeriods[pi]._cat = classifyPeriod(teachingPeriods[pi]);
      buckets[teachingPeriods[pi]._cat].push(teachingPeriods[pi]);
    }

    // 构建 CSS Grid
    // 列: [分类, 节次, 时间] + 7个星期 = 10列
    // 行: 表头行 + 上午N行 + 下午N行 + 晚上N行
    var totalRows = 1 + buckets.morning.length + buckets.afternoon.length + buckets.evening.length;

    var colTemplate = '48px 64px 88px repeat(' + weekdays.length + ', 1fr)';
    var parts = [];

    // Row 0: 表头
    parts.push('<div class="tt-cell head" style="grid-area:1/1/2/4">节次</div>');
    for (var wi = 0; wi < weekdays.length; wi++) {
      parts.push('<div class="tt-cell head" style="grid-area:1/' + (wi + 4) + '">' +
        esc(weekdays[wi]) + '</div>');
    }

    // 分类区域
    var catLabels = { morning: '上午', afternoon: '下午', evening: '晚上' };
    var rowIdx = 2; // 从第2行开始
    var rowSpanCount = { morning: buckets.morning.length, afternoon: buckets.afternoon.length, evening: buckets.evening.length };

    ['morning', 'afternoon', 'evening'].forEach(function (cat) {
      var ps = buckets[cat];
      if (!ps.length) return;
      // 分类列 (跨越该分类的所有行)
      var spanClass = 'span-' + cat;
      parts.push('<div class="tt-cell cat-label ' + spanClass + '" style="grid-area:' + rowIdx + '/1">' +
        catLabels[cat] + '</div>');

      for (var ci = 0; ci < ps.length; ci++) {
        var period = ps[ci];
        var currentRow = rowIdx + ci;
        // 节次名称
        parts.push('<div class="tt-cell period-label" style="grid-area:' + currentRow + '/2">' +
          esc(period.label || ('第' + period.period + '节')) + '</div>');
        // 时间
        var timeStr = (period.start || '') + (period.end ? '—' + period.end : '');
        parts.push('<div class="tt-cell time" style="grid-area:' + currentRow + '/3">' + esc(timeStr) + '</div>');
        // 星期格位
        for (var wj = 0; wj < weekdays.length; wj++) {
          var slotKey = (wj + 1) + ',' + period.period;
          var slot = slotMap[slotKey];
          var area = currentRow + '/' + (wj + 4);
          if (slot && slot.subject) {
            parts.push('<div class="tt-cell" style="grid-area:' + area + '">' +
              '<div class="tt-course">' + esc(slot.subject) + '</div>' +
              (slot.teacher_name ? '<div class="tt-teacher">' + esc(slot.teacher_name) + '</div>' : '') +
              '</div>');
          } else {
            parts.push('<div class="tt-cell empty" style="grid-area:' + area + '">—</div>');
          }
        }
      }
      rowIdx += ps.length;
    });

    grid.style.gridTemplateColumns = colTemplate;
    grid.innerHTML = parts.join('');

    // KPIs
    var totalSlots = slots.filter(function (s) { return s.subject; }).length;
    var subjectSet = {};
    for (var i = 0; i < slots.length; i++) {
      if (slots[i].subject) subjectSet[slots[i].subject] = true;
    }
    var subjectCount = Object.keys(subjectSet).length;
    var teacherSet = {};
    for (var j = 0; j < slots.length; j++) {
      if (slots[j].teacher_name) teacherSet[slots[j].teacher_name] = true;
    }
    var teacherCount = Object.keys(teacherSet).length;
    // 每天课程数
    var perDay = {};
    for (var k = 0; k < slots.length; k++) {
      if (slots[k].subject) {
        var wdk = slots[k].weekday;
        perDay[wdk] = (perDay[wdk] || 0) + 1;
      }
    }
    var maxDay = 0;
    for (var wk in perDay) if (perDay[wk] > maxDay) maxDay = perDay[wk];
    kpis.innerHTML =
      '<div class="tt-kpi"><div class="k">本周总课时</div><div class="v">' + totalSlots +
      '</div><div class="s">节</div></div>' +
      '<div class="tt-kpi"><div class="k">科目数</div><div class="v">' + subjectCount +
      '</div><div class="s">门</div></div>' +
      '<div class="tt-kpi"><div class="k">任课教师</div><div class="v">' + teacherCount +
      '</div><div class="s">人</div></div>' +
      '<div class="tt-kpi"><div class="k">最高单日</div><div class="v">' + maxDay +
      '</div><div class="s">节</div></div>';
  }

  /* ---------------- 家校协同 ---------------- */
  async function loadFamilyStudents() {
    var sel = $('famStudent');
    if (!sel) { return; }
    var d = await api('/api/v1/files/family/students?class_id=' + encodeURIComponent(S.cid));
    var items = d ? (d.items || []) : [];
    sel.innerHTML = '<option value="">选择学生</option>' + items.map(function (x) {
      return '<option value="' + esc(x.student_id) + '">' + esc((x.student_no || '') + ' ' + (x.name || '')) +
        '</option>';
    }).join('');
  }

  async function loadFamilyShares() {
    var list = $('famShareList');
    if (!list) { return; }
    var d = await api('/api/v1/files/family/shares?class_id=' + encodeURIComponent(S.cid));
    var items = d ? (d.items || []) : null;
    if (!items) { list.innerHTML = empty('分享列表加载失败'); badge('famShareBadge', '不可用', 'danger'); return; }
    badge('famShareBadge', items.length ? items.length + ' 条' : '暂无', items.length ? '' : 'ok');
    var nameOf = {};
    var stu = await api('/api/v1/files/family/students?class_id=' + encodeURIComponent(S.cid));
    ((stu && stu.items) || []).forEach(function (x) { nameOf[x.student_id] = x.name; });
    list.innerHTML = items.length ?
      '<table><thead><tr><th>学生</th><th>类别</th><th>标题</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      items.map(function (x) {
        var st = x.status === 'visible' ? '家长可见' : (x.status === 'hidden' ? '学生已隐藏' : '已撤回');
        return '<tr><td>' + esc(nameOf[x.student_id] || x.student_id) + '</td><td>' +
          esc(x.category_label || x.category) + '</td><td>' + esc(x.title) + '</td><td><span class="tag">' +
          esc(st) + '</span></td><td>' + (x.status === 'revoked' ? '—' :
          '<button type="button" class="btn sm" data-revoke-share="' + esc(x.id) + '">撤回</button>') +
          '</td></tr>';
      }).join('') + '</tbody></table>' : empty('还没有发布给家长的分享');
  }

  async function loadFamilyScoreRequests() {
    var box = $('famScoreBody');
    if (!box) { return; }
    var d = await api('/api/v1/files/family/score-requests?class_id=' + encodeURIComponent(S.cid));
    var items = d ? (d.items || []) : null;
    if (!items) { box.innerHTML = empty('申请列表加载失败'); badge('famScoreBadge', '不可用', 'danger'); return; }
    badge('famScoreBadge', items.length ? items.length + ' 条' : '暂无', items.length ? '' : 'ok');
    box.innerHTML = items.length ?
      '<table><thead><tr><th>学生</th><th>家长申请</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      items.map(function (x) {
        var ops = x.status === 'pending_teacher' ?
          '<button type="button" class="btn sm" data-score-decide="' + esc(x.id) + '" data-approve="1">确认转达</button> ' +
          '<button type="button" class="btn sm ghost" data-score-decide="' + esc(x.id) +
          '" data-approve="0">驳回</button>' : '—';
        return '<tr><td>' + esc(x.student_masked || x.student_id) + '</td><td>' +
          esc(x.reason || '—') + '</td><td><span class="tag">' + esc(x.status_label) +
          '</span></td><td>' + ops + '</td></tr>';
      }).join('') + '</tbody></table>' : empty('暂无家长成绩查看申请');
  }

  async function publishFamilyShare() {
    var student = $('famStudent').value;
    var title = ($('famShareTitle').value || '').trim();
    var content = ($('famShareContent').value || '').trim();
    if (!student) { toast('请选择学生'); return; }
    if (!title && !content) { toast('请填写标题或内容'); return; }
    var days = Number($('famShareDays').value || 0);
    var d = await api('/api/v1/files/family/shares', {
      class_id: S.cid, student_id: student,
      category: $('famShareCategory').value,
      title: title, content: content, days: days || null
    });
    if (d) {
      toast('已发布给家长');
      $('famShareTitle').value = '';
      $('famShareContent').value = '';
      loadFamilyShares();
    }
  }

  async function loadFamilyLeaves() {
    var box = $('famLeaveBody');
    if (!box) { return; }
    var d = await api('/api/v1/leave/list?class_id=' + encodeURIComponent(S.cid));
    var items = d ? (d.items || []) : null;
    if (!items) { box.innerHTML = empty('请假列表加载失败'); badge('famLeaveBadge', '不可用', 'danger'); return; }
    var counts = (d && d.counts) || {};
    badge('famLeaveBadge', counts.pending ? counts.pending + ' 待审批' : '暂无待审批',
      counts.pending ? 'warn' : 'ok');
    box.innerHTML = items.length ?
      '<table><thead><tr><th>学生</th><th>类型</th><th>起止</th><th>事由</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      items.map(function (x) {
        var ops = x.status === 'pending' ?
          '<button type="button" class="btn sm" data-leave-decide="' + esc(x.id) + '" data-approve="1">通过</button> ' +
          '<button type="button" class="btn sm ghost" data-leave-decide="' + esc(x.id) +
          '" data-approve="0">不通过</button>' : '—';
        var cls = x.status === 'approved' ? 'ok' : (x.status === 'pending' ? 'warn' : '');
        return '<tr><td>' + esc(x.student_name || x.student_id) + '</td><td>' + esc(x.leave_type) +
          '</td><td>' + esc(x.date_from) + ' ~ ' + esc(x.date_to) + '（' + esc(x.days) + ' 天）' +
          '</td><td>' + esc((x.reason || '—').slice(0, 40)) + '</td><td><span class="tag ' + cls +
          '">' + esc(x.status_label) + '</span></td><td>' + ops + '</td></tr>';
      }).join('') + '</tbody></table>' : empty('暂无家长请假申请');
  }

  async function decideLeave(id, approve) {
    var d = await api('/api/v1/leave/decide', { id: id, approve: approve });
    if (d) { toast(approve ? '已通过' : '已标记不通过'); loadFamilyLeaves(); }
  }

  async function loadFamily() {
    loadFamilyStudents();
    loadFamilyShares();
    loadFamilyScoreRequests();
    loadFamilyLeaves();
    var d = await api('/api/v1/todo/list?session_id=' + encodeURIComponent(S.sid));
    var items = d ? (d.items || []).filter(function (x) { return x.kind === 'notify'; }) : null;
    if (!items) { $('famBody').innerHTML = empty('沟通记录加载失败'); badge('famBadge', '不可用', 'danger'); return; }
    badge('famBadge', items.length ? items.length + ' 条' : '暂无', items.length ? '' : 'ok');
    $('famBody').innerHTML = items.length ?
      '<table><thead><tr><th>时间</th><th>分类</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      items.map(function (x) {
        return '<tr><td>' + esc((x.ts || '').replace('T', ' ').slice(5, 16)) + '</td><td>' + esc(x.category) +
          '</td><td><span class="tag">' + esc(x.status === 'closed' ? '已归档' : '已登记') + '</span></td><td>' +
          '<button type="button" class="btn sm" data-close="' + esc(x.id) + '">归档</button></td></tr>';
      }).join('') + '</tbody></table>' : empty('还没有家校沟通记录，上方登记一条');
  }
  async function submitFamily() {
    var cat = $('famCategory').value;
    var d = await api('/api/v1/files/family/note', { category: cat });
    if (d) { toast(d.note || '已登记'); loadFamily(); loadHome(); }
  }

  /* ---------------- 数据备份 ---------------- */
  async function loadMapping() {
    var d = await api('/api/v1/org/bindings?limit=8');
    if (!d) { $('mapBody').innerHTML = empty('映射数据暂不可用'); return; }
    var s = d.stats || {}, p = s.by_portal || {};
    badge('mapBadge', (s.bound_users || 0) + ' 人 / ' + (s.bindings || 0) + ' 条',
      s.bound_users ? 'ok' : 'warn');
    $('mapBody').innerHTML =
      '<div class="muted" style="font-size:12.5px;margin-bottom:8px">班主任 ' + (s.headteachers || 0) +
      ' 人；班主任端 ' + (p.headteacher || 0) + ' · 教师端 ' + (p.teacher || 0) +
      ' · 行政端 ' + (p.admin || 0) + '</div>' +
      '<table><thead><tr><th>账号</th><th>姓名</th><th>职务</th><th>端</th><th>班级</th><th>复核</th></tr></thead><tbody>' +
      (d.items || []).map(function (x) {
        return '<tr><td>' + esc(x.userid) + '</td><td>' + esc(x.name) + '</td><td>' +
          esc(x.post_name) + '</td><td>' + esc({ headteacher: '班主任端', teacher: '教师端', admin: '行政端' }[x.portal] || x.portal) +
          '</td><td>' + esc((JSON.parse(x.class_ids || '[]') || []).join(',')) + '</td><td>' +
          esc(x.review_status) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  async function loadData() {
    loadMapping();
    var d = await api('/api/v1/domains/status');
    var body = $('domainBody');
    if (!d) { body.innerHTML = empty('数据域状态暂不可用'); return; }
    var list = d.domains || [];
    var on = list.filter(function (x) { return /已接入|已有|试点已有/.test(x.status); }).length;
    badge('domainBadge', on + ' / ' + list.length + ' 个数据域已接入', on ? 'ok' : 'warn');
    body.innerHTML = '<div class="domain-list">' + list.map(function (x) {
      var cls = /隔离/.test(x.status) ? 'danger' : (/已接入|已有|试点已有/.test(x.status) ? 'ok' : 'warn');
      return '<div class="row"><span>' + esc(x.id) + '. ' + esc(x.name) + '</span>' +
        '<span class="badge ' + cls + '">' + esc(x.status) + '</span></div>';
    }).join('') + '</div>';
  }

  /* ---------------- 文件 ---------------- */
  function download(kind, mode) {
    var base = mode === 'template' ? '/api/v1/files/template/' : '/api/v1/files/export/';
    location.href = base + kind + '?class_id=' + encodeURIComponent(S.cid);
  }
  function pickFile(kind) {
    S.kind = kind;
    var input = $('fileInput'); input.value = ''; input.click();
  }
  async function upload(file) {
    var fd = new FormData(); fd.append('file', file);
    var url = '/api/v1/files/import/' + S.kind + '?class_id=' + encodeURIComponent(S.cid);
    var r = await fetch(url, { method: 'POST', body: fd, credentials: 'same-origin' });
    if (r.status === 401) { location.href = '/api/v1/login'; return; }
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok || j.code !== 0) { toast(j.error || '导入失败'); return; }
    var d = j.data || {};
    toast('导入完成：新增 ' + d.added + '，更新 ' + d.updated + '，跳过 ' + d.skipped);
    if (S.kind === 'students') { loadStudents(); }
    if (S.kind === 'scores') { loadScores(); }
    if (S.view === 'home') { loadHome(); }
  }

  /* ---------------- 操作 ---------------- */
  document.addEventListener('click', async function (e) {
    var mp = e.target.closest('[data-moral-period]');
    if (mp) {
      var period = mp.dataset.moralPeriod;
      if (period === S.moralPeriod) return;
      S.moralPeriod = period;
      document.querySelectorAll('.moral-period-seg [data-moral-period]').forEach(function (b) {
        var on = b.dataset.moralPeriod === period;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      loadMoral();
      return;
    }
    var mv = e.target.closest('[data-moral-view]');
    if (mv) { moralView(mv.dataset.moralView); return; }
    var ms = e.target.closest('[data-moral-stu]');
    if (ms) { moralDetailOpen(ms.dataset.moralStu); return; }
    var gf = e.target.closest('[data-gf]');
    if (gf) { S.growthFilter = gf.dataset.gf; loadStudents(); return; }
    var gd = e.target.closest('[data-gdim]');
    if (gd) {
      S.growthDim = S.growthDim === gd.dataset.gdim ? '' : gd.dataset.gdim;
      renderGrowthDetail();
      return;
    }
    var gadd = e.target.closest('[data-growth-add]');
    if (gadd) { growthOpen(); return; }
    if (e.target.closest('#dormBriefEntryBtn')) {
      window.open('/api/v1/dorm/brief/entry', '_blank');
      return;
    }
    var certAdd = e.target.closest('[data-cert-add]');
    if (certAdd) { certOpen(); return; }
    var reportButton = e.target.closest('[data-report-open],[data-report-generate],[data-report-save],[data-report-publish]');
    if (reportButton) {
      if (reportButton.hasAttribute('data-report-open')) { reportOpen(); }
      else if (reportButton.hasAttribute('data-report-generate')) { reportGenerate(); }
      else if (reportButton.hasAttribute('data-report-save')) { reportSave(); }
      else { reportPublish(); }
      return;
    }
    var gc = e.target.closest('[data-gconfirm],[data-greturn]');
    if (gc) {
      var isConfirm = gc.hasAttribute('data-gconfirm');
      growthConfirm(isConfirm ? gc.dataset.gconfirm : gc.dataset.greturn,
        isConfirm ? 'confirm' : 'return');
      return;
    }
    var stu = e.target.closest('[data-stu]');
    if (stu) { loadGrowthStudent(stu.dataset.stu); return; }
    var b = e.target.closest('[data-import],[data-export],[data-template],[data-refer],[data-moral],[data-close],[data-backup],[data-map-gen],[data-map-csv],[data-focus-del],[data-fb-read],[data-jump]');
    if (!b) { return; }
    if (b.dataset.jump) {
      var jump = b.dataset.jump;
      if (jump === 'students' || jump === 'attendance') { show(jump); return; }
      var target = jump === 'home-focus' ? 'focusBody' : 'fbBody';
      if ($(target)) { $(target).scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      return;
    }
    if (b.dataset.focusDel) { await removeFocus(b.dataset.focusDel); return; }
    if (b.dataset.fbRead) { await readFeedback(b.dataset.fbRead); return; }
    if (b.hasAttribute('data-map-csv')) { location.href = '/api/v1/org/bindings.csv'; return; }
    if (b.hasAttribute('data-map-gen')) {
      if (!confirm('按账号表重新生成职务与班级映射？已确认的人工修正会保留。')) { return; }
      var mg = await api('/api/v1/org/bindings/generate', {});
      if (mg) { toast('已生成：' + mg.bindings + ' 条映射'); loadMapping(); }
      return;
    }
    if (b.hasAttribute('data-backup')) {
      location.href = '/api/v1/files/backup/zip?class_id=' + encodeURIComponent(S.cid);
      return;
    }
    if (b.dataset.import) { pickFile(b.dataset.import); return; }
    if (b.dataset.export) { download(b.dataset.export, 'export'); return; }
    if (b.dataset.template) { download(b.dataset.template, 'template'); return; }
    if (b.dataset.refer) {
      var sel = b.parentNode.querySelector('select');
      var cat = sel ? sel.value : CATS[0];
      if (!confirm('按“' + cat + '”转介该学生？')) { return; }
      var r = await api('/api/v1/todo/refer', { session_id: S.sid, student_id: b.dataset.refer, category: cat });
      if (r) { toast('已转介'); loadWatch(); loadTodo(); }
      return;
    }
    if (b.dataset.moral) {
      var dec = b.dataset.d;
      if (!confirm(dec === 'confirm' ? '确认该事件计入德育分？' : '确认作废该事件？')) { return; }
      var m = await api('/api/v1/moral/confirm', { session_id: S.sid, event_id: b.dataset.moral, decision: dec });
      if (m) { toast(m.reply || '已处理'); loadMoral(); }
      return;
    }
    if (b.dataset.close) {
      if (!confirm('确认完成并销号？')) { return; }
      var c = await api('/api/v1/todo/close', { session_id: S.sid, item_id: b.dataset.close });
      if (c) { toast('已完成'); loadTodo(); loadAffairs(); loadFamily(); }
    }
  });

  $('fileInput').addEventListener('change', function () {
    if (this.files && this.files[0]) { upload(this.files[0]); }
  });
  $('btnArchive').addEventListener('click', archive);
  $('btnFocusAdd').addEventListener('click', addFocus);
  $('logout').addEventListener('click', function () { location.href = '/api/v1/logout'; });
  /* 课堂天地 · 刷新与导出 */
  $('ttRefresh') && $('ttRefresh').addEventListener('click', loadTimetable);
  $('ttExportXlsx') && $('ttExportXlsx').addEventListener('click', function () {
    if (!S.cid) { toast('未绑定班级'); return; }
    window.open('/api/v1/timetable/export-xlsx?session_id=' + encodeURIComponent(S.sid) +
      '&class_id=' + encodeURIComponent(S.cid), '_blank');
  });
  $('ttExportPdf') && $('ttExportPdf').addEventListener('click', function () {
    if (!S.cid) { toast('未绑定班级'); return; }
    window.open('/api/v1/timetable/export-pdf?session_id=' + encodeURIComponent(S.sid) +
      '&class_id=' + encodeURIComponent(S.cid), '_blank');
  });
  $('famSubmit').addEventListener('click', submitFamily);
  $('famSharePublish').addEventListener('click', publishFamilyShare);
  document.addEventListener('click', async function (e) {
    var revoke = e.target.closest('[data-revoke-share]');
    if (revoke) {
      if (!confirm('撤回后家长立即不可见，确定？')) { return; }
      var r = await api('/api/v1/files/family/shares/' +
        encodeURIComponent(revoke.dataset.revokeShare), null, 'DELETE');
      if (r) { toast('已撤回'); loadFamilyShares(); }
      return;
    }
    var decide = e.target.closest('[data-score-decide]');
    if (decide) {
      var approve = decide.dataset.approve === '1';
      if (!confirm(approve ? '确认转达给学生本人同意？' : '驳回该申请？')) { return; }
      var d = await api('/api/v1/files/family/score-requests/' +
        encodeURIComponent(decide.dataset.scoreDecide) + '/decide', { approve: approve });
      if (d) { toast(approve ? '已转达学生' : '已驳回'); loadFamilyScoreRequests(); }
      return;
    }
    var leaveBtn = e.target.closest('[data-leave-decide]');
    if (leaveBtn) {
      var ok = leaveBtn.dataset.approve === '1';
      if (!confirm(ok ? '通过该请假申请？' : '将该请假申请标记为不通过？')) { return; }
      decideLeave(leaveBtn.dataset.leaveDecide, ok);
    }
  });
  $('gmClose').addEventListener('click', growthClose);
  $('gmCancel').addEventListener('click', growthClose);
  $('gmSubmit').addEventListener('click', growthSubmit);
  $('gmDim').addEventListener('change', growthFillSubs);
  $('grClose').addEventListener('click', reportClose);
  $('gcClose').addEventListener('click', certClose);
  $('gcCancel').addEventListener('click', certClose);
  $('gcSubmit').addEventListener('click', certSubmit);
  $('growthModal').addEventListener('click', function (e) {
    if (e.target === this) { growthClose(); }
  });
  $('reportModal').addEventListener('click', function (e) {
    if (e.target === this) { reportClose(); }
  });
  $('certModal').addEventListener('click', function (e) {
    if (e.target === this) { certClose(); }
  });
  $('roomModal').addEventListener('click', function (e) {
    if (e.target === this) { roomEditClose(); }
  });
  $('roomModalX').addEventListener('click', roomEditClose);
  $('roomModalCancel').addEventListener('click', roomEditClose);
  $('roomEditSave').addEventListener('click', roomEditSave);
  $('moralSort').addEventListener('change', function () { S.moralSort = this.value; renderMoralStudents(); });
  $('moralAnchorMonth').addEventListener('change', function () {
    if (!this.value) { return; }
    S.moralMonth = this.value;
    loadMoral();
  });
  $('moralAnchorTerm').addEventListener('change', function () {
    if (!this.value) { return; }
    S.moralTerm = this.value;
    loadMoral();
  });
  $('moralDetailX').addEventListener('click', moralDetailClose);
  $('moralDetailModal').addEventListener('click', function (e) {
    if (e.target === this) { moralDetailClose(); }
  });
  $('spaceBoard').addEventListener('click', function (e) {
    var edit = e.target.closest('[data-room-edit]');
    if (edit) { roomEditOpen(edit.dataset.roomEdit); return; }
    var del = e.target.closest('[data-room-del]');
    if (del) { roomDelete(del.dataset.roomDel); }
  });
  document.addEventListener('change', function (e) {
    var term = e.target.closest('[data-gterm]');
    if (term) { loadGrowthStudent(S.growthSid, term.value); }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') { return; }
    if (!$('growthModal').hidden) { growthClose(); }
    if (!$('reportModal').hidden) { reportClose(); }
    if (!$('certModal').hidden) { certClose(); }
    if (!$('roomModal').hidden) { roomEditClose(); }
    if (!$('moralDetailModal').hidden) { moralDetailClose(); }
  });

  $('spaceTabs').addEventListener('click', function (e) {
    var b = e.target.closest('[data-space-tab]');
    if (b) { spaceTab(b.dataset.spaceTab); }
  });
  $('spaceApply').addEventListener('click', spaceApplyLayout);
  $('spaceAuto').addEventListener('click', spaceAuto);
  $('spaceClear').addEventListener('click', spaceClear);
  $('spaceExport').addEventListener('click', spaceExport);
  $('spaceExportXlsx').addEventListener('click', spaceExportXlsx);
  $('spaceAddRoom').addEventListener('click', spaceAddRoom);
  $('spaceGroups').addEventListener('change', function () {
    $('spaceGroupsCustomWrap').hidden = this.value !== 'custom';
    if (this.value === 'custom') { $('spaceGroupsCustom').focus(); }
  });

  /* 每日归寝情况（安防系统简报）：出勤视图加载时同步刷新 */
  async function loadDormBrief() {
    if (!S.cid) { return; }
    var body = $('dormBriefBody'), badge = $('dormBriefBadge');
    if (!body) { return; }
    var d = await api('/api/v1/dorm/brief/latest?class_id=' + encodeURIComponent(S.cid));
    if (!d) { body.innerHTML = '<div class="empty">暂不可用</div>'; return; }
    if (!d.date) {
      badge.textContent = '暂无数据';
      body.innerHTML = '<div class="empty">尚未接收安防系统归寝简报，可点击右上角「归寝简报录入」手动录入。</div>';
      return;
    }
    var s = d.summary || {};
    badge.textContent = d.date + ' · 共 ' + (s.total || 0) + ' 人';
    var rows = (d.records || []).map(function (r) {
      var cls = r.status === 'unreturned' ? 'danger' : (r.status === 'late' ? 'warn' : 'ok');
      var label = r.status_label || r.status;
      return '<tr><td>' + esc(r.student_id) + '</td><td><span class="badge ' + cls + '">' + esc(label) + '</span></td><td>' + esc(r.time || '') + '</td><td>' + esc(r.source || '') + '</td></tr>';
    }).join('');
    body.innerHTML =
      '<div class="dorm-brief-summary">已归寝 ' + (s.returned || 0) +
      ' · 迟归 ' + (s.late || 0) + ' · <b>未归寝 ' + (s.unreturned || 0) + '</b></div>' +
      (rows ? '<table class="dorm-brief-table"><thead><tr><th>学号</th><th>状态</th><th>时间</th><th>来源</th></tr></thead><tbody>' + rows + '</tbody></table>'
            : '<div class="empty">当日无归寝明细</div>');
  }

  document.addEventListener('click', function (e) {
    var pick = e.target.closest('[data-pick]');
    if (pick) {
      var sid = pick.dataset.pick;
      S.spacePick = S.spacePick === sid ? '' : sid;
      renderSpace();
      return;
    }
    var seat = e.target.closest('[data-seat]');
    if (!seat) { return; }
    if (!S.spacePick) { toast('先点一名学生，再点目标位置'); return; }
    spaceAssign(S.spacePick, seat.dataset.seat);
  });

  document.addEventListener('dragstart', function (e) {
    var card = e.target.closest('[data-drag]');
    if (!card) { return; }
    e.dataTransfer.setData('text/plain', card.dataset.drag);
    e.dataTransfer.effectAllowed = 'move';
    card.classList.add('dragging');
  });
  document.addEventListener('dragend', function (e) {
    var card = e.target.closest('[data-drag]');
    if (card) { card.classList.remove('dragging'); }
    document.querySelectorAll('.drop-on').forEach(function (el) { el.classList.remove('drop-on'); });
  });
  function dragEdgeScroll(el, y) {
    if (!el) { return; }
    var box = el.getBoundingClientRect();
    var edge = 64, step = 18;
    if (y > box.bottom - edge) { el.scrollTop += step; }
    else if (y < box.top + edge) { el.scrollTop -= step; }
  }

  document.addEventListener('dragover', function (e) {
    dragEdgeScroll($('spaceBoard'), e.clientY);
    dragEdgeScroll($('spacePool'), e.clientY);
    var zone = e.target.closest('[data-seat],[data-pool-drop]');
    if (!zone) { return; }
    e.preventDefault();
    zone.classList.add('drop-on');
  });
  document.addEventListener('dragleave', function (e) {
    var zone = e.target.closest('[data-seat],[data-pool-drop]');
    if (zone) { zone.classList.remove('drop-on'); }
  });
  document.addEventListener('drop', function (e) {
    var zone = e.target.closest('[data-seat],[data-pool-drop]');
    if (!zone) { return; }
    e.preventDefault();
    zone.classList.remove('drop-on');
    var sid = e.dataTransfer.getData('text/plain');
    if (!sid) { return; }
    if (zone.hasAttribute('data-pool-drop')) { spaceUnassign(sid); return; }
    spaceAssign(sid, zone.dataset.seat);
  });

  var st;
  $('stuSearch').addEventListener('input', function () {
    clearTimeout(st); st = setTimeout(loadStudents, 300);
  });

  /* ---------------- 路由 ---------------- */
  var LOAD = { home: loadHome, students: loadStudents, space: loadSpace, attendance: loadAttendance,
    learning: loadLearning, moral: loadMoral, affairs: loadAffairs, timetable: loadTimetable,
    family: loadFamily, data: loadData };
  function show(name) {
    if (!S.canViewStudents && name !== 'home' && name !== 'data') { return; }
    if (name === 'data' && !S.canViewData) { return; }
    S.view = name;
    var btns = document.querySelectorAll('#nav button');
    for (var i = 0; i < btns.length; i++) { btns[i].className = btns[i].dataset.view === name ? 'on' : ''; }
    var views = document.querySelectorAll('.view');
    for (var j = 0; j < views.length; j++) { views[j].className = 'view' + (views[j].id === 'view-' + name ? ' on' : ''); }
    $('pageTitle').textContent = TITLES[name][0];
    $('pageSub').textContent = TITLES[name][1];
    var content = document.querySelector('.content');
    if (content) { content.className = 'content' + (name === 'space' || name === 'students' ? ' wide' : ''); }
    if (LOAD[name]) { LOAD[name](); }
  }
  $('nav').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-view]');
    if (b) { show(b.dataset.view); }
  });
  /* 德育走势图随容器宽度自适应；防抖重绘，避免频繁布局 */
  var moralResizeTimer = null;
  window.addEventListener('resize', function () {
    if (S.view !== 'moral' || !S.moralData) { return; }
    clearTimeout(moralResizeTimer);
    moralResizeTimer = setTimeout(function () {
      if (S.view === 'moral' && S.moralData) {
        renderMoralTrend(S.moralData.daily || [], S.moralData.period || S.moralPeriod);
      }
    }, 180);
  });

  async function boot() {
    var d = new Date();
    $('today').textContent = d.getFullYear() + ' 年 ' + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
    var auto = await api('/api/v1/portal/auto', {});
    if (!auto || !auto.ctx) {
      $('userName').textContent = '身份识别失败';
      $('userRole').textContent = '请退出后重新登录';
      return;
    }
    var ctx = auto.ctx;
    S.sid = ctx.session_id;
    S.cid = (ctx.class_ids && ctx.class_ids[0]) || '';
    S.name = ctx.name || '';
    $('userName').textContent = S.name || ctx.user_id;
    $('userRole').textContent = ctx.post_name || '';
    $('avatar').textContent = (S.name || '班').slice(0, 1);
    var me = await api('/api/v1/me');
    S.canViewStudents = !!(me && me.can_view_students);
    if (!S.cid && me && me.class_ids && me.class_ids.length) { S.cid = me.class_ids[0]; }
    $('classChip').textContent = S.cid ? S.cid + ' 班' : '—';
    if (!S.canViewStudents) {
      ['students', 'space', 'attendance', 'learning', 'moral', 'affairs', 'family'].forEach(function (v) {
        var b = document.querySelector('#nav button[data-view="' + v + '"]');
        if (b) { b.style.display = 'none'; }
      });
    }
    if (me && me.can_manage_teachers === false) {
      var tc = $('teacherCard');
      if (tc) { tc.style.display = 'none'; }
      if (!S.canViewStudents) {
        S.canViewData = false;
        var db = document.querySelector('#nav button[data-view="data"]');
        if (db) { db.style.display = 'none'; }
      }
    }
    show('home');
  }
  boot();
})();

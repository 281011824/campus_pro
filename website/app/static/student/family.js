/* 家长端：6 位授权码登录 + 五页（首页 / 分享 / 时间轴 / 画像 / 待办）+ 成绩申请
   - 家长会话独立；401 不回学生登录页，直接渲染登录表单
   - 只读；成绩须「家长申请 + 班主任确认 + 学生同意」后限时可见
   - 不提供实时定位 / 聊天监看 */
(function () {
  'use strict';
  var A = window.App;
  var $ = function (s, h) { return (h || document).querySelector(s); };
  var $all = function (s, h) {
    return Array.prototype.slice.call((h || document).querySelectorAll(s));
  };

  var TITLES = {
    home: ['家长端', '孩子授权可见的内容'],
    share: ['家校分享', '孩子与班主任发布'],
    timeline: ['成长时间轴', '只收录正向记录'],
    profile: ['画像摘要', '需孩子授权'],
    todos: ['待配合事项', '学校的协同提醒'],
    leave: ['请假申请', '提交后由班主任审批'],
    scores: ['成绩', '需申请并通过孩子同意']
  };
  var LEAVE_STATUS = {
    pending: ['待审批', 'warn'], approved: ['已通过', 'ok'], rejected: ['未通过', '']
  };
  var TYPE_NAME = {
    assess: '测评', homework: '作业', attendance: '考勤', plan: '计划',
    moral: '德育', remind: '提醒', positive: '正向记录', milestone: '里程碑'
  };
  var CATS = [
    { key: '', label: '全部' },
    { key: 'note', label: '孩子分享' },
    { key: 'performance', label: '在校表现' },
    { key: 'study', label: '学习' },
    { key: 'life', label: '生活' },
    { key: 'exam', label: '考试' },
    { key: 'notice', label: '通知' }
  ];

  var state = { authed: false, child: null, score: null };

  function fapi(path, opts) {
    opts = opts || {};
    var method = opts.method || (opts.body !== undefined ? 'POST' : 'GET');
    var init = {
      method: method,
      credentials: 'same-origin',
      headers: { 'Accept': 'application/json' }
    };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    return fetch(path, init).then(function (res) {
      return res.text().then(function (raw) {
        var body = null;
        if (raw) {
          try { body = JSON.parse(raw); } catch (e) { body = null; }
        }
        if (res.status === 401) {
          return Promise.reject({ code: 401, message: '请先登录家长端' });
        }
        if (res.status === 403) {
          return Promise.reject({
            code: 403,
            message: (body && (body.message || body.error)) || '暂无权限查看'
          });
        }
        if (body && typeof body.code === 'number') {
          if (body.code !== 0) {
            return Promise.reject({ code: body.code, message: body.message || '请求失败' });
          }
          return body.data;
        }
        if (!res.ok) {
          return Promise.reject({ code: res.status, message: '请求失败（' + res.status + '）' });
        }
        return body;
      });
    }, function () {
      return Promise.reject({ code: 0, message: '网络异常，请检查连接后重试' });
    });
  }

  function chrome(on) {
    var bar = document.getElementById('tabbar');
    var foot = document.getElementById('family-foot');
    var out = document.getElementById('fam-logout');
    if (bar) { bar.hidden = !on; }
    if (foot) { foot.hidden = !on; }
    if (out) { out.hidden = !on; }
  }

  function setTitle(name) {
    var pair = TITLES[name] || TITLES.home;
    document.getElementById('app-title').textContent = pair[0];
    document.getElementById('app-sub').textContent = pair[1];
    document.title = pair[0] + ' · 京山市中等职业技术学校';
    A.setTab(name);
  }

  function first(obj, keys, fallback) {
    if (!obj) { return fallback; }
    for (var i = 0; i < keys.length; i++) {
      if (obj[keys[i]] !== undefined && obj[keys[i]] !== null) { return obj[keys[i]]; }
    }
    return fallback;
  }

  function statusLabel(status) {
    var map = {
      pending_teacher: '待班主任确认', pending_student: '待孩子同意',
      approved: '已授权', rejected: '已驳回', revoked: '已撤销', expired: '已过期'
    };
    return map[status] || '';
  }

  function card(title, bodyHTML, meta) {
    return '<div class="card"><div class="card-h"><h2>' + title + '</h2>' +
      (meta ? '<span class="meta">' + A.esc(meta) + '</span>' : '') + '</div>' +
      '<div class="card-b">' + bodyHTML + '</div></div>';
  }

  /* ---------------- 未登录：6 位码 / 长期登录 / 绑定 ---------------- */
  function showLogin() {
    state.authed = false;
    chrome(false);
    setTitle('home');
    var el = document.getElementById('view');
    el.innerHTML = '<div class="hello"><h1>家长端</h1>' +
      '<div class="id">输入孩子发给您的 6 位登录码即可查看孩子授权分享的内容。</div></div>' +
      '<div class="card"><div class="card-b">' +
      '<form id="fam-code-form" autocomplete="off">' +
      '<label class="tiny" for="fam-code">家长登录码</label>' +
      '<input class="field big-code" id="fam-code" name="code" maxlength="6" ' +
      'inputmode="latin" autocapitalize="characters" placeholder="······" required>' +
      '<button type="submit" class="btn primary block" style="margin-top:12px">登录</button>' +
      '</form><div id="fam-msg"></div>' +
      '<div class="row" style="margin-top:12px">' +
      '<button type="button" class="btn ghost sm" id="fam-toggle-more">长期登录 / 绑定孩子</button></div>' +
      '<div id="fam-more" hidden style="margin-top:10px">' +
      '<div class="seg" id="fam-mode">' +
      '<button type="button" data-mode="login" class="on">学号登录</button>' +
      '<button type="button" data-mode="bind">绑定孩子</button></div>' +
      '<div id="fam-form"></div></div>' +
      '</div></div>' +
      '<div class="card"><div class="card-b">' +
      '<h2 style="font-size:15px;margin-bottom:6px">怎么拿到登录码？</h2>' +
      '<p class="tiny">1. 孩子在「我的 → 隐私与数据权利 → 家长登录码」生成 6 位码；</p>' +
      '<p class="tiny">2. 码默认 30 分钟有效，可随时撤销；</p>' +
      '<p class="tiny">3. 一个码最多可登录 5 次，过期请让孩子重新生成。</p>' +
      '<p class="foot-note">家长端只呈现孩子与班主任主动分享的内容；成绩需另行申请并获孩子同意。</p>' +
      '</div></div>';

    $('#fam-code-form', el).addEventListener('submit', function (e) {
      e.preventDefault();
      var msg = document.getElementById('fam-msg');
      var input = document.getElementById('fam-code');
      var code = (input.value || '').trim().toUpperCase();
      var btn = $('button[type="submit"]', e.target);
      if (code.length !== 6) {
        msg.innerHTML = '<div class="hintbox">请输入 6 位登录码</div>';
        return;
      }
      btn.disabled = true;
      msg.innerHTML = '<p class="tiny" style="margin-top:10px">正在登录…</p>';
      fapi('/api/v1/family/code-login', { body: { code: code } }).then(function () {
        state.authed = true;
        chrome(true);
        try { history.replaceState(null, '', '#/home'); } catch (err) { location.hash = '#/home'; }
        renderRoute('home');
        A.toast('登录成功');
      }).catch(function (err) {
        btn.disabled = false;
        msg.innerHTML = '<div class="hintbox">' +
          A.esc((err && err.message) || '登录失败，请重试') + '</div>';
      });
    });

    $('#fam-toggle-more', el).addEventListener('click', function () {
      var box = document.getElementById('fam-more');
      if (box) { box.hidden = !box.hidden; }
    });

    function formFor(mode) {
      var box = document.getElementById('fam-form');
      if (mode === 'bind') {
        box.innerHTML = '<form id="fam-form-el" autocomplete="off">' +
          '<div style="margin-bottom:10px"><input class="field" name="student_no" ' +
          'placeholder="孩子学号" inputmode="numeric" maxlength="20" required></div>' +
          '<div style="margin-bottom:10px"><input class="field" name="code" ' +
          'placeholder="绑定码" maxlength="12" required></div>' +
          '<div style="margin-bottom:10px"><input class="field" name="password" type="password" ' +
          'placeholder="设置登录密码（至少 6 位）" minlength="6" required></div>' +
          '<button type="submit" class="btn primary block">绑定并登录</button></form>';
      } else {
        box.innerHTML = '<form id="fam-form-el" autocomplete="off">' +
          '<div style="margin-bottom:10px"><input class="field" name="student_no" ' +
          'placeholder="孩子学号" inputmode="numeric" maxlength="20" required></div>' +
          '<div style="margin-bottom:10px"><input class="field" name="password" type="password" ' +
          'placeholder="登录密码" required></div>' +
          '<button type="submit" class="btn primary block">登录</button></form>';
      }
      document.getElementById('fam-form-el').addEventListener('submit', function (e) {
        e.preventDefault();
        submit(mode, e.target);
      });
    }

    function submit(mode, form) {
      var msg = document.getElementById('fam-msg');
      var btn = $('button[type="submit"]', form);
      var studentNo = (form.student_no.value || '').trim();
      var password = form.password.value || '';
      if (!studentNo) { msg.innerHTML = '<div class="hintbox">请填写孩子学号</div>'; return; }
      if (mode === 'bind') {
        var code = (form.code.value || '').trim();
        if (!code) { msg.innerHTML = '<div class="hintbox">请填写孩子提供的绑定码</div>'; return; }
        if (password.length < 6) { msg.innerHTML = '<div class="hintbox">密码至少 6 位</div>'; return; }
      }
      btn.disabled = true;
      var req = mode === 'bind'
        ? fapi('/api/v1/family/bind', { body: { student_no: studentNo, code: code, password: password } })
        : fapi('/api/v1/family/login', { body: { student_no: studentNo, password: password } });
      req.then(function () {
        state.authed = true;
        chrome(true);
        try { history.replaceState(null, '', '#/home'); } catch (e) { location.hash = '#/home'; }
        renderRoute('home');
        A.toast(mode === 'bind' ? '绑定成功' : '登录成功');
      }).catch(function (err) {
        btn.disabled = false;
        msg.innerHTML = '<div class="hintbox">' + A.esc((err && err.message) || '提交失败，请重试') + '</div>';
      });
    }

    $all('#fam-mode button', el).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var mode = btn.getAttribute('data-mode');
        $all('#fam-mode button', el).forEach(function (b) { b.classList.remove('on'); });
        btn.classList.add('on');
        formFor(mode);
      });
    });
    formFor('login');
  }

  /* ---------------- 首页 ---------------- */
  function pageHome() {
    var el = document.getElementById('view');
    el.innerHTML = A.skeleton(3);
    fapi('/api/v1/family/child').then(function (d) {
      d = d || {};
      state.child = d;
      var child = d.child || {};
      var week = d.week || {};
      var moral = week.moral || null;
      var attend = week.attendance || null;
      var homework = week.homework || null;
      var growth = week.growth || {};
      var score = d.score_request || null;

      var html = '<div class="hello"><h1>' + A.esc(child.name || '孩子') + ' 的成长概况</h1>' +
        '<div class="id">' + A.esc(child.class_name || '班级待同步') +
        (child.major ? ' · ' + A.esc(child.major) : '') +
        (child.grade ? ' · ' + A.esc(child.grade) : '') + '</div>' +
        '<div class="date"><span class="chip outline">' + A.todayISO() + '</span></div></div>';

      html += '<div class="grid2">' +
        '<div class="chan"><div class="ch-name">本周德育净分</div>' +
        '<div class="ch-val">' + A.na(moral ? moral.week_delta : null, ' 分') + '</div></div>' +
        '<div class="chan"><div class="ch-name">本周出勤率</div>' +
        '<div class="ch-val">' + A.na(attend ? attend.week_rate : null, '%') + '</div></div>' +
        '<div class="chan"><div class="ch-name">作业提交率</div>' +
        '<div class="ch-val">' + A.na(homework ? homework.rate : null, '%') + '</div></div>' +
        '<div class="chan"><div class="ch-name">测评进度</div>' +
        '<div class="ch-val">' + A.na(growth.assess_done, '') +
        '<small>/ ' + A.na(growth.assess_total, '') + '</small></div></div>' +
        '</div>';

      var scoreLine;
      if (d.score_access) {
        scoreLine = '<span class="badge ok">已授权</span>';
      } else if (score) {
        scoreLine = '<span class="badge ' + (score.status === 'pending_student' ? 'warn' : '') + '">' +
          A.esc(statusLabel(score.status)) + '</span>';
      } else {
        scoreLine = '<span class="badge">未申请</span>';
      }
      html += card('成绩查看', '<div class="between" style="padding:4px 0">' +
        '<span class="tiny">需家长申请 · 班主任确认 · 孩子同意</span>' + scoreLine + '</div>' +
        '<div class="row" style="margin-top:10px">' +
        '<a class="btn ghost sm" href="#/scores">' +
        (d.score_access ? '查看成绩' : '申请查看') + '</a></div>');

      html += card('本周协同', '<div class="between" style="padding:4px 0">' +
        '<span class="tiny">家校分享</span><b>' +
        (d.scopes && d.scopes.length ? '已开放 ' + d.scopes.length + ' 项' : '基础信息') + '</b></div>' +
        '<div class="row" style="margin-top:10px">' +
        '<a class="btn ghost sm" href="#/share">家校分享</a>' +
        '<a class="btn ghost sm" href="#/timeline">成长时间轴</a>' +
        '<a class="btn ghost sm" href="#/todos">待配合</a></div>' +
        '<p class="tiny" style="margin-top:10px">仅展示孩子勾选开放的内容；孩子可随时撤销登录码。</p>');

      el.innerHTML = html;
    }).catch(function (err) {
      if (err && err.code === 401) { showLogin(); return; }
      if (err && err.code === 403) { state.authed = false; showLogin(); return; }
      A.renderError(el, err, pageHome);
    });
  }

  /* ---------------- 家校分享 ---------------- */
  function pageShare() {
    var el = document.getElementById('view');
    var current = '';
    el.innerHTML = A.skeleton(3);

    function load() {
      fapi('/api/v1/family/feed' + (current ? '?category=' + encodeURIComponent(current) : ''))
        .then(function (d) {
          d = d || {};
          var items = d.items || [];
          var html = '<div class="hello"><h1>家校分享</h1>' +
            '<div class="id">孩子主动分享的内容，以及班主任发布的在校表现 / 学习 / 生活 / 考试。</div></div>' +
            '<div class="seg" id="feed-cats">' + CATS.map(function (c) {
              return '<button type="button" data-cat="' + c.key + '"' +
                (c.key === current ? ' class="on"' : '') + '>' + c.label + '</button>';
            }).join('') + '</div>';

          if (!items.length) {
            html += '<div class="card"><div class="empty"><div class="eic">🌱</div>' +
              '<p>暂无可查看的分享</p>' +
              '<p class="tiny" style="margin-top:4px">孩子或班主任发布后会出现在这里。</p></div></div>';
          } else {
            html += '<div class="card"><div class="card-b">' + items.map(function (it) {
              return '<div class="rowitem"><div class="body">' +
                '<div class="between"><b>' + A.esc(it.title || '分享') + '</b>' +
                '<span class="tiny">' + A.esc(A.fmtDate(it.created_at)) + '</span></div>' +
                (it.content ? '<p>' + A.esc(it.content) + '</p>' : '') +
                '<div class="tiny" style="margin-top:2px">' +
                A.esc(it.source_label || '') + ' · ' + A.esc(it.category_label || '') +
                '</div></div></div>';
            }).join('') + '</div></div>';
          }
          el.innerHTML = html;
          $all('#feed-cats button', el).forEach(function (btn) {
            btn.addEventListener('click', function () {
              current = btn.getAttribute('data-cat') || '';
              load();
            });
          });
        }).catch(function (err) {
          if (err && err.code === 401) { showLogin(); return; }
          A.renderError(el, err, load);
        });
    }
    load();
  }

  /* ---------------- 成绩（需授权） ---------------- */
  function pageScores() {
    var el = document.getElementById('view');
    el.innerHTML = A.skeleton(3);
    fapi('/api/v1/family/scores').then(function (d) {
      d = d || {};
      var items = d.items || (d.latest && d.latest.items) || [];
      var history = d.history || [];
      var html = '<div class="hello"><h1>成绩</h1>' +
        '<div class="id">已获孩子授权；只显示本人成绩，不排名、不对比班级。</div></div>';
      if (!items.length) {
        html += '<div class="card"><div class="empty"><p>暂不可用</p>' +
          '<p class="tiny" style="margin-top:4px">任课教师尚未上传成绩。</p></div></div>';
      } else {
        html += card(d.latest_exam || '最近成绩',
          '<p class="tiny" style="margin-bottom:8px">' + A.esc(A.fmtDate(d.latest_date)) + '</p>' +
          items.map(function (it) {
            return '<div class="between" style="padding:8px 0;border-top:1px solid var(--line)">' +
              '<span>' + A.esc(it.subject) + '</span><b>' + A.esc(it.score) + ' / ' +
              A.esc(it.full_score) + '</b></div>';
          }).join(''));
        if (history.length > items.length) {
          html += card('历史成绩', history.map(function (it) {
            return '<div class="between" style="padding:6px 0;border-top:1px solid var(--line)">' +
              '<span class="tiny">' + A.esc(it.exam) + ' · ' + A.esc(it.subject) + '</span>' +
              '<b style="font-size:13px">' + A.esc(it.score) + '</b></div>';
          }).join(''));
        }
      }
      html += '<p class="foot-note">成绩由各科任课教师上传；如需持续查看，请保持孩子授权有效。</p>';
      el.innerHTML = html;
    }).catch(function (err) {
      if (err && err.code === 401) { showLogin(); return; }
      if (err && err.code === 403) { renderScoreRequest(el); return; }
      A.renderError(el, err, pageScores);
    });
  }

  function renderScoreRequest(el) {
    el.innerHTML = A.skeleton(2);
    fapi('/api/v1/family/score-requests').then(function (d) {
      d = d || {};
      var latest = d.latest || null;
      var html = '<div class="hello"><h1>成绩查看申请</h1>' +
        '<div class="id">成绩属敏感数据，需您向班主任提出申请，并经孩子本人同意。</div></div>';
      if (latest) {
        html += card('申请状态', '<div class="between" style="padding:4px 0">' +
          '<span class="tiny">' + A.esc(latest.created_at ? A.fmtDT(latest.created_at) : '') + '</span>' +
          '<span class="badge ' + (latest.status === 'approved' ? 'ok' :
            (latest.status === 'rejected' ? '' : 'warn')) + '">' +
          A.esc(statusLabel(latest.status)) + '</span></div>' +
          (latest.reason ? '<p class="tiny">申请说明：' + A.esc(latest.reason) + '</p>' : '') +
          (latest.teacher_note ? '<p class="tiny">班主任：' + A.esc(latest.teacher_note) + '</p>' : '') +
          (latest.student_note ? '<p class="tiny">孩子：' + A.esc(latest.student_note) + '</p>' : '') +
          (latest.expires_at ? '<p class="tiny">授权至 ' + A.esc(A.fmtDT(latest.expires_at)) + '</p>' : ''));
      }
      var canApply = !latest || ['rejected', 'revoked', 'expired'].indexOf(latest.status) >= 0;
      html += card('提出申请', (canApply
        ? '<p class="tiny">提交后由班主任确认，再转给孩子同意；孩子同意后 30 天内可查看。</p>' +
          '<textarea class="field" id="score-reason" rows="3" maxlength="200" ' +
          'placeholder="申请说明（选填），如：想了解孩子近期学习情况"></textarea>' +
          '<button type="button" class="btn primary block" id="score-apply" ' +
          'style="margin-top:10px">向班主任申请查看成绩</button>'
        : '<p class="tiny">当前申请正在处理中，请耐心等待。</p>') +
        '<div class="row" style="margin-top:12px">' +
        '<a class="btn ghost sm" href="#/home">回首页</a></div>');
      el.innerHTML = html;
      var btn = document.getElementById('score-apply');
      if (btn) {
        btn.addEventListener('click', function () {
          btn.disabled = true;
          fapi('/api/v1/family/score-requests', {
            body: { reason: ($('#score-reason') || {}).value || '' }
          }).then(function () {
            A.toast('申请已提交，等待班主任确认');
            renderScoreRequest(el);
          }).catch(function (err) {
            btn.disabled = false;
            A.toast((err && err.message) || '提交失败');
          });
        });
      }
    }).catch(function (err) {
      A.renderError(el, err, function () { renderScoreRequest(el); });
    });
  }

  /* ---------------- 时间轴 ---------------- */
  function pageTimeline() {
    var el = document.getElementById('view');
    el.innerHTML = A.skeleton(3);
    fapi('/api/v1/family/timeline').then(function (d) {
      d = d || {};
      var items = d.items || d.records || d.events || [];
      var html = '<div class="hello"><h1>成长时间轴</h1>' +
        '<div class="id">只收录孩子的正向成长记录（表扬、进步、获奖、志愿服务等）。</div></div>';
      if (!items.length) {
        html += '<div class="card"><div class="empty"><div class="eic">🌱</div>' +
          '<p>还没有正向记录</p><p class="tiny" style="margin-top:4px">孩子仍在稳步前行，有新的闪光点会出现在这里。</p></div></div>';
      } else {
        html += '<div class="card"><div class="card-b">' + items.map(function (it) {
          var title = it.title || it.fact || TYPE_NAME[it.type] || '成长记录';
          return '<div class="rowitem"><div class="body"><div class="between"><b>' +
            A.esc(title) + '</b><span class="tiny">' + A.esc(A.fmtDate(it.date || it.at)) + '</span></div>' +
            (it.detail ? '<p>' + A.esc(it.detail) + '</p>' : '') +
            '<div class="tiny" style="margin-top:2px">' + A.esc(TYPE_NAME[it.type] || '记录') + '</div>' +
            '</div></div>';
        }).join('') + '</div></div>';
      }
      el.innerHTML = html;
    }).catch(function (err) {
      if (err && err.code === 401) { showLogin(); return; }
      if (err && err.code === 403) {
        el.innerHTML = '<div class="card"><div class="empty"><div class="eic">🔒</div>' +
          '<p>孩子未向您开放成长时间轴</p>' +
          '<p class="tiny" style="margin-top:4px">可在「家校分享」查看孩子主动分享的内容。</p>' +
          '<a class="btn ghost" href="#/share" style="margin-top:12px">去看分享</a></div></div>';
        return;
      }
      A.renderError(el, err, pageTimeline);
    });
  }

  /* ---------------- 画像摘要 ---------------- */
  function pageProfile() {
    var el = document.getElementById('view');
    el.innerHTML = A.skeleton(3);
    fapi('/api/v1/family/profile').then(function (d) {
      d = d || {};
      var content = d.content || d;
      var tags = Array.isArray(content.tags) ? content.tags : [];
      var radar = content.radar || content.dimensions || null;
      var advice = Array.isArray(content.advice) ? content.advice : [];
      var plain = content.plain || [];
      if (!Array.isArray(plain)) { plain = plain ? [String(plain)] : []; }

      if (!tags.length && !radar && !advice.length && !plain.length) {
        el.innerHTML = '<div class="card"><div class="empty"><div class="eic">🔒</div>' +
          '<p>孩子尚未向您开放画像</p>' +
          '<p class="tiny" style="margin-top:4px">画像由孩子决定是否开放、开放哪些部分、开放多久；' +
          '基础情况（测评进度、正向记录、待配合）不受影响。</p></div></div>';
        return;
      }

      var rangeNames = d.range_names || content.range_names || d.rangeNames || content.rangeNames;
      var rangeText = Array.isArray(rangeNames) ? rangeNames.join('＋') :
        (rangeNames ? String(rangeNames) : '');
      var masked = d.student_masked || content.student_masked || d.name || content.name || '孩子';

      var html = '<div class="hello"><h1>画像摘要</h1>' +
        '<div class="id">' + A.esc(masked) +
        (rangeText ? ' · 已授权：' + A.esc(rangeText) : '') + '</div>' +
        (d.expires_at ? '<div class="date"><span class="chip outline">授权至 ' +
          A.esc(A.fmtDate(d.expires_at)) + '</span></div>' : '') + '</div>';

      if (plain.length) {
        html += card('白话版', plain.map(function (s) {
          return '<p class="tiny" style="margin-bottom:4px">' + A.esc(s) + '</p>';
        }).join(''));
      }
      if (tags.length) {
        html += card('成长标签', '<div class="row">' + tags.map(function (t) {
          var name = String(t.dim || t.name || t.key || '').split(':').pop();
          var isDev = t.type === 'develop' || t.type === 'weak';
          return '<span class="chip ' + (isDev ? 'warn' : 'pos') + '">' +
            (isDev ? '待发展 · ' : '优势 · ') + A.esc(name) + '</span>';
        }).join('') + '</div>');
      }
      if (radar) {
        var keys = Object.keys(radar);
        html += card('维度概览', keys.map(function (k) {
          var v = Math.max(0, Math.min(100, Number(radar[k]) || 0));
          return '<div class="dim"><span class="name">' + A.esc(String(k).split(':').pop()) + '</span>' +
            '<div class="bar"><i style="width:' + v + '%"></i></div>' +
            '<span class="val">' + v + '</span></div>';
        }).join(''));
      }
      if (advice.length) {
        html += card('发展建议', advice.slice(0, 5).map(function (a) {
          var text = typeof a === 'string' ? a : (a.text || a.content || '');
          return '<div class="rowitem"><div class="body"><p>' + A.esc(text) + '</p></div></div>';
        }).join(''));
      }
      html += '<p class="foot-note">以上内容由孩子授权展示，孩子可随时撤销。</p>';
      el.innerHTML = html;
    }).catch(function (err) {
      if (err && err.code === 401) { showLogin(); return; }
      if (err && err.code === 403) {
        el.innerHTML = '<div class="card"><div class="empty"><div class="eic">🔒</div>' +
          '<p>孩子尚未向您开放画像</p>' +
          '<p class="tiny" style="margin-top:4px">这是孩子的数据权利；基础情况仍可正常查看。</p>' +
          '<a class="btn ghost" href="#/home" style="margin-top:12px">回首页</a></div></div>';
        return;
      }
      A.renderError(el, err, pageProfile);
    });
  }

  /* ---------------- 待配合事项 ---------------- */
  function pageTodos() {
    var el = document.getElementById('view');
    el.innerHTML = A.skeleton(2);
    fapi('/api/v1/family/todos').then(function (d) {
      d = d || {};
      var items = d.items || [];
      var html = '<div class="hello"><h1>待配合事项</h1>' +
        '<div class="id">学校发起的协同提醒；危机类只显示固定提示文案。</div></div>';
      if (!items.length) {
        html += '<div class="card"><div class="empty"><div class="eic">✅</div>' +
          '<p>暂无待配合事项</p></div></div>';
      } else {
        html += '<div class="card"><div class="card-b">' + items.map(function (it) {
          var crisis = it.kind === 'crisis' || it.type === 'crisis';
          return '<div class="todo-item' + (crisis ? '' : ' t-plan') + '"><span class="tl-bar"></span>' +
            '<div class="tbody"><div class="between"><b>' +
            A.esc(crisis ? '请尽快联系班主任' : (it.title || '待配合')) + '</b>' +
            (it.state ? '<span class="badge ' + (it.state === 'done' ? 'ok' : 'warn') + '">' +
              A.esc(it.state === 'done' ? '已完成' : '待处理') + '</span>' : '') + '</div>' +
            (it.content || it.meta ? '<p>' + A.esc(it.content || it.meta) + '</p>' : '') +
            (it.due || it.at ? '<p class="tiny" style="margin-top:2px">' +
              A.esc(A.fmtDT(it.due || it.at)) + '</p>' : '') +
            '</div></div>';
        }).join('') + '</div></div>';
      }
      el.innerHTML = html;
    }).catch(function (err) {
      if (err && err.code === 401) { showLogin(); return; }
      A.renderError(el, err, pageTodos);
    });
  }

  /* ---------------- 请假申请 ---------------- */
  function dayPlus(days) {
    var d = new Date();
    d.setDate(d.getDate() + days);
    var mm = String(d.getMonth() + 1).padStart(2, '0');
    var dd = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + mm + '-' + dd;
  }

  function pageLeave() {
    var el = document.getElementById('view');
    el.innerHTML = A.skeleton(2);
    fapi('/api/v1/family/leaves').then(function (d) {
      d = d || {};
      var items = d.items || [];
      var types = d.types || ['事假', '病假', '其他'];
      var html = '<div class="hello"><h1>请假申请</h1>' +
        '<div class="id">为孩子提交请假，班主任审批后可在本页查看结果。</div></div>';

      html += card('提交申请',
        '<div style="margin-bottom:10px"><label class="tiny" for="leave-type">请假类型</label>' +
        '<select class="field" id="leave-type">' + types.map(function (t) {
          return '<option value="' + A.esc(t) + '">' + A.esc(t) + '</option>';
        }).join('') + '</select></div>' +
        '<div class="row" style="gap:10px">' +
        '<div style="flex:1"><label class="tiny" for="leave-from">开始日期</label>' +
        '<input class="field" type="date" id="leave-from" value="' + dayPlus(0) + '"></div>' +
        '<div style="flex:1"><label class="tiny" for="leave-to">结束日期</label>' +
        '<input class="field" type="date" id="leave-to" value="' + dayPlus(1) + '"></div></div>' +
        '<div style="margin-top:10px"><label class="tiny" for="leave-reason">请假事由</label>' +
        '<textarea class="field" id="leave-reason" rows="3" maxlength="200" ' +
        'placeholder="请说明原因，如：感冒发热需在家休息"></textarea></div>' +
        '<button type="button" class="btn primary block" id="leave-submit" ' +
        'style="margin-top:12px">提交请假申请</button>' +
        '<p class="tiny" style="margin-top:8px">单次最多 30 天；同一时段不可重复提交。</p>');

      if (!items.length) {
        html += '<div class="card"><div class="empty"><div class="eic">📄</div>' +
          '<p>还没有请假申请</p></div></div>';
      } else {
        html += card('我的申请', items.map(function (it) {
          var st = LEAVE_STATUS[it.status] || [it.status_label || it.status, ''];
          return '<div class="rowitem"><div class="body">' +
            '<div class="between"><b>' + A.esc(it.leave_type) + ' · ' +
            A.esc(it.date_from) + ' 至 ' + A.esc(it.date_to) + '（' + it.days + ' 天）</b>' +
            '<span class="badge ' + st[1] + '">' + A.esc(st[0]) + '</span></div>' +
            (it.reason ? '<p>' + A.esc(it.reason) + '</p>' : '') +
            (it.decision_note ? '<p class="tiny">班主任：' + A.esc(it.decision_note) + '</p>' : '') +
            '</div></div>';
        }).join(''));
      }
      html += '<p class="foot-note">请假审批结果由班主任在本班工作台处理；如需紧急离校请电话联系班主任。</p>';
      el.innerHTML = html;

      var btn = document.getElementById('leave-submit');
      if (btn) {
        btn.addEventListener('click', function () {
          var from = (document.getElementById('leave-from') || {}).value || '';
          var to = (document.getElementById('leave-to') || {}).value || '';
          var reason = ((document.getElementById('leave-reason') || {}).value || '').trim();
          if (!from || !to) { A.toast('请选择请假起止日期'); return; }
          if (from > to) { A.toast('开始日期不能晚于结束日期'); return; }
          if (!reason) { A.toast('请填写请假事由'); return; }
          btn.disabled = true;
          fapi('/api/v1/family/leave', {
            body: {
              leave_type: (document.getElementById('leave-type') || {}).value,
              date_from: from, date_to: to, reason: reason
            }
          }).then(function () {
            A.toast('请假申请已提交，等待班主任审批');
            pageLeave();
          }).catch(function (err) {
            btn.disabled = false;
            A.toast((err && err.message) || '提交失败，请重试');
          });
        });
      }
    }).catch(function (err) {
      if (err && err.code === 401) { showLogin(); return; }
      A.renderError(el, err, pageLeave);
    });
  }

  /* ---------------- 路由 ---------------- */
  function parseName() {
    var raw = String(location.hash || '').replace(/^#\/?/, '').split('?')[0];
    var name = raw.split('/')[0] || 'home';
    return TITLES[name] ? name : 'home';
  }

  function renderRoute(name) {
    if (!state.authed) { showLogin(); return; }
    name = name || parseName();
    chrome(true);
    setTitle(name);
    window.scrollTo(0, 0);
    if (name === 'share') { pageShare(); return; }
    if (name === 'scores') { pageScores(); return; }
    if (name === 'timeline') { pageTimeline(); return; }
    if (name === 'profile') { pageProfile(); return; }
    if (name === 'todos') { pageTodos(); return; }
    if (name === 'leave') { pageLeave(); return; }
    pageHome();
  }

  function boot() {
    var bar = document.getElementById('tabbar');
    if (!bar) { return; }
    $all('button', bar).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tab = btn.getAttribute('data-tab');
        if (location.hash === '#/' + tab) { renderRoute(tab); return; }
        location.hash = '#/' + tab;
      });
    });
    window.addEventListener('hashchange', function () {
      if (!state.authed) { return; }
      renderRoute(parseName());
    });

    var logout = document.getElementById('fam-logout');
    if (logout) {
      logout.addEventListener('click', function () {
        if (!window.confirm('退出家长端登录？')) { return; }
        logout.disabled = true;
        fapi('/api/v1/family/logout', { method: 'POST', body: {} }).catch(function () {
          return null;
        }).then(function () {
          logout.disabled = false;
          state.authed = false;
          chrome(false);
          try { history.replaceState(null, '', '#/home'); } catch (e) { /* ignore */ }
          showLogin();
          A.toast('已退出');
        });
      });
    }

    var authedHint = document.body.getAttribute('data-authed') === '1';
    if (!authedHint) {
      showLogin();
      return;
    }
    fapi('/api/v1/family/child').then(function (d) {
      state.authed = true;
      state.child = d;
      chrome(true);
      renderRoute(parseName());
    }).catch(function () {
      showLogin();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

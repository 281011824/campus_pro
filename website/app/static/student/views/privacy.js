/* 隐私与数据权利：可见范围、家长登录码、班主任分享、自定义分享、成绩授权、访问记录 */
(function () {
  'use strict';
  var A = window.App;
  var $ = function (s, h) { return (h || document).querySelector(s); };
  var $all = function (s, h) {
    return Array.prototype.slice.call((h || document).querySelectorAll(s));
  };

  var ROLES = [
    { key: 'self', label: '本人', text: '全部记录与成长画像' },
    { key: 'head_teacher', label: '班主任', text: '德育 / 考勤 / 作业 / 测评进度' },
    { key: 'dept', label: '政教处', text: '德育事件与考勤台账（汇总）' },
    { key: 'family', label: '家长', text: '仅经我授权的范围' },
    { key: 'guest', label: '分享访客', text: '仅分享码白名单内容' }
  ];
  var ALIAS = {
    self: 'self', student: 'self', me: 'self', 本人: 'self',
    head_teacher: 'head_teacher', teacher: 'head_teacher', class_teacher: 'head_teacher', 班主任: 'head_teacher',
    dept: 'dept', political: 'dept', moral_dept: 'dept', 政教处: 'dept',
    family: 'family', parent: 'family', parents: 'family', 家长: 'family',
    guest: 'guest', share: 'guest', visitor: 'guest', 分享访客: 'guest'
  };
  var DURATIONS = [
    { minutes: 10, label: '10 分钟' },
    { minutes: 30, label: '30 分钟' },
    { minutes: 120, label: '2 小时' },
    { minutes: 1440, label: '24 小时' }
  ];
  var CODE_STATUS = {
    active: '生效中', expired: '已过期', revoked: '已撤销', used_up: '已用完'
  };
  var REQ_STATUS = {
    pending_teacher: '待班主任确认', pending_student: '待我同意',
    approved: '已授权', rejected: '已驳回', revoked: '已撤销', expired: '已过期'
  };

  function normScopes(raw) {
    var result = ROLES.map(function (r) {
      return { key: r.key, label: r.label, text: r.text, visible: null };
    });
    if (!raw) { return result; }
    var list = [];
    if (Array.isArray(raw)) {
      raw.forEach(function (r) {
        if (!r) { return; }
        list.push({
          key: r.key || r.role || r.type,
          text: r.text || r.desc || r.scope || (Array.isArray(r.items) ? r.items.join(' / ') : ''),
          visible: r.visible != null ? !!r.visible : (r.enabled != null ? !!r.enabled : null)
        });
      });
    } else if (typeof raw === 'object') {
      Object.keys(raw).forEach(function (k) {
        var v = raw[k];
        if (v == null) { return; }
        if (typeof v === 'boolean') {
          list.push({ key: k, visible: v, text: '' });
        } else if (typeof v === 'string') {
          list.push({ key: k, visible: null, text: v });
        } else {
          list.push({
            key: v.key || v.role || k,
            text: v.text || v.desc || v.scope || (Array.isArray(v.items) ? v.items.join(' / ') : ''),
            visible: v.visible != null ? !!v.visible : (v.enabled != null ? !!v.enabled : null)
          });
        }
      });
    }
    list.forEach(function (row) {
      var mapped = ALIAS[String(row.key || '')] || row.key;
      result.forEach(function (base) {
        if (base.key !== mapped) { return; }
        if (row.text) { base.text = row.text; }
        base.visible = row.visible;
      });
    });
    return result;
  }

  function bindingsOf(p) {
    var raw = p.bindings || p.parents || p.family || [];
    return Array.isArray(raw) ? raw : [];
  }

  function card(title, body, meta) {
    return '<div class="card"><div class="card-h"><h2>' + title + '</h2>' +
      (meta ? '<span class="meta">' + meta + '</span>' : '') + '</div>' +
      '<div class="card-b">' + body + '</div></div>';
  }

  function render(el) {
    el.innerHTML = '<div class="hello"><h1>隐私与数据权利</h1>' +
      '<div class="id">谁能看到什么，由我决定；家长登录码与授权都可随时撤销。</div></div>' +
      '<div id="privacy-body">' + A.skeleton(4) + '</div>';

    function paint(data) {
      var p = data.privacy || {};
      var scopes = normScopes(p.scopes || p.visibility || p.visible_scope);
      var bindings = bindingsOf(p);
      var family = data.family || {};
      var codes = family.items || [];
      var shareItems = (data.items && data.items.items) || [];
      var pendingReqs = (data.items && data.items.pending_score_requests) || [];
      var scoreReqs = (data.requests && data.requests.items) || [];
      var visits = (data.visits && data.visits.items) || [];
      var portraitGrant = (data.portrait && data.portrait.granted) === true;
      var scopeOptions = (family.scopes || []).map(function (s) {
        return '<label class="chip outline" style="cursor:pointer">' +
          '<input type="checkbox" name="fam-scope" value="' + A.esc(s.key) + '"' +
          (s.key === 'timeline' ? ' checked' : '') + '> ' + A.esc(s.label) + '</label>';
      }).join('');

      var html = card('家长登录码', '<p class="sub">家长输入 6 位码即可查看你勾选的内容；默认 30 分钟有效，最多登录 5 次。</p>' +
        '<div class="seg" id="fam-dur" style="margin-top:10px">' + DURATIONS.map(function (d) {
          return '<button type="button" data-min="' + d.minutes + '"' +
            (d.minutes === 30 ? ' class="on"' : '') + '>' + d.label + '</button>';
        }).join('') + '</div>' +
        '<div class="row" id="fam-scope-box" style="margin-top:6px">' + scopeOptions + '</div>' +
        '<button type="button" class="btn primary block" id="gen-fam-code" style="margin-top:10px">生成家长登录码</button>' +
        '<div id="fam-code-result"></div>' +
        '<div id="fam-code-list" style="margin-top:8px">' + (codes.length ? codes.map(function (c) {
          return '<div class="rowitem"><div class="body"><div class="between"><b>登录码 ' +
            A.esc(c.masked_code || '') + '</b><span class="badge ' + (c.status === 'active' ? 'ok' : '') + '">' +
            A.esc(CODE_STATUS[c.status] || c.status) + '</span></div>' +
            '<p>' + A.esc(A.fmtDT(c.expires_at)) + ' 到期 · 已用 ' + A.esc(c.used_count) +
            '/' + A.esc(c.max_uses) + ' 次</p>' +
            (c.status === 'active' ? '<div class="tacts"><button type="button" class="btn danger sm" ' +
              'data-revoke-code="' + A.esc(c.id) + '">撤销</button></div>' : '') +
            '</div></div>';
        }).join('') : '<p class="tiny">还没有生成登录码。</p>') + '</div>',
        codes.length ? codes.length + ' 个' : '未生成');

      html += card('班主任分享给我', '<p class="sub">班主任发布的在校表现 / 学习 / 生活 / 考试；' +
        '家长持登录码可见，你也可临时隐藏。</p><div style="margin-top:8px">' +
        (shareItems.filter(function (it) { return it.source === 'head_teacher'; }).length
          ? shareItems.filter(function (it) { return it.source === 'head_teacher'; }).map(function (it) {
            return '<div class="rowitem"><div class="body"><div class="between"><b>' +
              A.esc(it.title) + '</b><span class="badge ' + (it.status === 'hidden' ? '' : 'ok') + '">' +
              (it.status === 'hidden' ? '已隐藏' : '家长可见') + '</span></div>' +
              (it.content ? '<p>' + A.esc(it.content) + '</p>' : '') +
              '<p class="tiny">' + A.esc(it.category_label) + ' · ' + A.esc(A.fmtDate(it.created_at)) + '</p>' +
              '<div class="tacts"><button type="button" class="btn ghost sm" data-hide-item="' +
              A.esc(it.id) + '" data-hidden="' + (it.status === 'hidden' ? '1' : '0') + '">' +
              (it.status === 'hidden' ? '恢复可见' : '隐藏') + '</button></div></div></div>';
          }).join('') : '<p class="tiny">暂无班主任分享。</p>') + '</div>');

      html += card('我的分享', '<p class="sub">写给家长的话、在校生活片段等，可随时删除。</p>' +
        '<div style="margin-top:8px"><input class="field" id="note-title" maxlength="60" ' +
        'placeholder="标题（如：这周我学会了静脉输液）" style="margin-bottom:8px">' +
        '<textarea class="field" id="note-content" rows="3" maxlength="1000" ' +
        'placeholder="想对家长说的话（选填）"></textarea>' +
        '<button type="button" class="btn primary block" id="add-note" style="margin-top:8px">发布分享</button></div>' +
        '<div style="margin-top:10px">' + (shareItems.filter(function (it) {
          return it.source === 'student';
        }).length ? shareItems.filter(function (it) { return it.source === 'student'; }).map(function (it) {
          return '<div class="rowitem"><div class="body"><div class="between"><b>' +
            A.esc(it.title || '我的分享') + '</b><span class="tiny">' +
            A.esc(A.fmtDate(it.created_at)) + '</span></div>' +
            (it.content ? '<p>' + A.esc(it.content) + '</p>' : '') +
            '<div class="tacts"><button type="button" class="btn danger sm" data-del-item="' +
            A.esc(it.id) + '">删除</button></div></div></div>';
        }).join('') : '<p class="tiny">还没有发布分享。</p>') + '</div>');

      html += card('成绩查看授权', '<p class="sub">家长申请查看成绩时，需经你本人同意；同意后 30 天内可查看。</p>' +
        (pendingReqs.length ? pendingReqs.map(function (r) {
          return '<div class="rowitem"><div class="body"><div class="between"><b>家长申请查看成绩</b>' +
            '<span class="badge warn">待你同意</span></div>' +
            (r.reason ? '<p>说明：' + A.esc(r.reason) + '</p>' : '') +
            '<div class="tacts"><button type="button" class="btn primary sm" data-req-ok="' +
            A.esc(r.id) + '">同意</button>' +
            '<button type="button" class="btn ghost sm" data-req-no="' + A.esc(r.id) + '">拒绝</button>' +
            '</div></div></div>';
        }).join('') : '<p class="tiny">暂无待你处理的申请。</p>') +
        (scoreReqs.filter(function (r) { return r.status === 'approved'; }).map(function (r) {
          return '<div class="rowitem"><div class="body"><div class="between"><b>成绩查看已授权</b>' +
            '<span class="badge ok">有效</span></div><p class="tiny">授权至 ' +
            A.esc(A.fmtDT(r.expires_at)) + '</p>' +
            '<div class="tacts"><button type="button" class="btn danger sm" data-req-revoke="' +
            A.esc(r.id) + '">撤销授权</button></div></div></div>';
        }).join('')));

      html += card('测评画像授权', '<p class="sub">是否允许班主任在成长档案中查看你的测评五维分值与标签；' +
        '默认不开放，可随时撤销。不包含总分、排名与原始作答。</p>' +
        '<div class="between" style="margin-top:10px"><span class="tiny">向班主任开放测评画像</span>' +
        '<span class="badge ' + (portraitGrant ? 'ok' : '') + '">' +
        (portraitGrant ? '已开放' : '未开放') + '</span></div>' +
        '<button type="button" class="btn ' + (portraitGrant ? 'ghost' : 'primary') + ' block" ' +
        'id="portrait-toggle" data-granted="' + (portraitGrant ? '1' : '0') + '" style="margin-top:10px">' +
        (portraitGrant ? '取消开放测评画像' : '开放测评画像给班主任') + '</button>',
        portraitGrant ? '已开放' : '未开放');

      html += card('家长绑定（长期账号）', '<p class="sub">长期登录使用「学号 + 密码」；' +
        '临时查看建议直接使用 6 位登录码。</p><div class="row" style="margin-top:10px">' +
        '<button type="button" class="btn ghost" id="gen-code">生成绑定码</button>' +
        '<span id="bind-code"></span></div>' +
        '<div id="bind-list" style="margin-top:6px">' +
        (bindings.length ? bindings.map(function (b) {
          return '<div class="parent-item"><div class="between"><b>' +
            A.esc(b.parent_name || b.name || b.relation || '家长') + '</b>' +
            '<span class="tiny">' + A.esc(b.mobile || b.phone || b.mobile_masked || '') + '</span></div>' +
            '<p class="tiny" style="margin-top:2px">绑定于 ' +
            A.esc(A.fmtDate(b.created_at || b.bind_at)) + '</p>' +
            '<div class="tacts" style="margin-top:8px"><button type="button" class="btn danger sm" ' +
            'data-unbind="' + A.esc(b.id || b.binding_id) + '">撤回</button></div></div>';
        }).join('') : '<p class="tiny" style="margin-top:6px">还没有绑定家长。</p>') + '</div>',
        bindings.length ? bindings.length + ' 位' : '暂无');

      html += card('最近访问', '<p class="sub">家长凭登录码查看你的内容会留痕。</p><div style="margin-top:8px">' +
        (visits.length ? visits.slice(0, 8).map(function (v) {
          return '<div class="between" style="padding:6px 0;border-top:1px solid var(--line)">' +
            '<span class="tiny">' + A.esc(v.label || v.action) + '</span>' +
            '<span class="tiny">' + A.esc(A.fmtDT(v.ts)) + '</span></div>';
        }).join('') : '<p class="tiny">暂无访问记录。</p>') + '</div>');

      var shareList = Array.isArray(data.shares) ? data.shares : [];
      html += card('访客分享记录', (shareList.length ? shareList.map(function (it) {
        var status = it.status || 'active';
        var label = status === 'active' ? '生效中' : (status === 'revoked' ? '已撤销' : '已过期');
        return '<div class="rowitem"><div class="body"><b>分享码 ' + A.esc(it.masked_code || it.code || it.id) +
          '</b><p>' + A.esc(A.fmtDT(it.expires_at)) + ' 到期 · ' + A.esc(label) + '</p></div></div>';
      }).join('') : '<p class="tiny">还没有访客分享记录。</p>') +
        '<div class="row" style="margin-top:10px"><a class="btn ghost sm" href="#/share">去分享管理</a></div>',
        shareList.length ? shareList.length + ' 条' : '暂无');

      html += '<div class="card"><div class="card-h"><h2>可见范围</h2>' +
        '<span class="meta">默认最小可见</span></div><div class="card-b flush">' +
        '<table class="priv-table"><thead><tr><th>角色</th><th>可见内容</th><th>状态</th></tr></thead><tbody>' +
        scopes.map(function (s) {
          var status = s.visible === true ? '可见' : (s.visible === false ? '不可见' : '—');
          var cls = s.visible === true ? 'pos' : (s.visible === false ? 'none' : 'outline');
          return '<tr><td>' + A.esc(s.label) + '</td><td>' + A.esc(s.text || '—') +
            '</td><td><span class="chip ' + cls + '">' + status + '</span></td></tr>';
        }).join('') + '</tbody></table></div></div>';

      html += '<p class="foot-note">心理数据等敏感信息单独授权；不签不影响其他功能。</p>';
      document.getElementById('privacy-body').innerHTML = html;
      bind();
    }

    function bind() {
      var body = document.getElementById('privacy-body');
      var minutes = 30;

      $all('#fam-dur button', body).forEach(function (btn) {
        btn.addEventListener('click', function () {
          minutes = Number(btn.getAttribute('data-min')) || 30;
          $all('#fam-dur button', body).forEach(function (b) { b.classList.remove('on'); });
          btn.classList.add('on');
        });
      });

      var genFam = $('#gen-fam-code', body);
      if (genFam) {
        genFam.addEventListener('click', function () {
          var scopes = $all('input[name="fam-scope"]:checked', body).map(function (c) {
            return c.value;
          });
          genFam.disabled = true;
          A.post('/api/v1/student/family/codes', { minutes: minutes, scopes: scopes })
            .then(function (d) {
              genFam.disabled = false;
              var box = $('#fam-code-result', body);
              if (box && d && d.code) {
                box.innerHTML = '<div class="codebox"><div class="tiny">家长登录码（6 位）</div>' +
                  '<div class="code">' + A.esc(d.code) + '</div>' +
                  '<div class="tiny">' + A.esc(A.fmtDT(d.expires_at)) + ' 前有效 · 最多登录 ' +
                  A.esc(d.max_uses) + ' 次</div>' +
                  '<button type="button" class="btn ghost sm" id="copy-fam-code" ' +
                  'style="margin-top:8px">复制登录码</button></div>';
                var copy = $('#copy-fam-code', box);
                if (copy) {
                  copy.addEventListener('click', function () {
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                      navigator.clipboard.writeText(d.code).then(function () {
                        A.toast('已复制');
                      }, function () { A.toast('请长按选择复制'); });
                    } else { A.toast('请长按选择复制'); }
                  });
                }
              }
              A.toast('登录码已生成');
              load();
            }).catch(function (err) {
              genFam.disabled = false;
              A.toast((err && err.message) || '生成失败');
            });
        });
      }

      var portraitToggle = $('#portrait-toggle', body);
      if (portraitToggle) {
        portraitToggle.addEventListener('click', function () {
          var next = portraitToggle.getAttribute('data-granted') !== '1';
          if (!next && !window.confirm('取消后班主任将看不到你的测评画像，确定？')) { return; }
          portraitToggle.disabled = true;
          A.post('/api/v1/student/privacy/portrait', { granted: next })
            .then(function (d) {
              A.toast(d && d.granted ? '已向班主任开放测评画像' : '已取消开放');
              load();
            }).catch(function (err) {
              portraitToggle.disabled = false;
              A.toast((err && err.message) || '设置失败');
            });
        });
      }

      $all('[data-revoke-code]', body).forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (!window.confirm('撤销后家长立即失效，确定？')) { return; }
          btn.disabled = true;
          A.del('/api/v1/student/family/codes/' + encodeURIComponent(btn.getAttribute('data-revoke-code')))
            .then(function () { A.toast('已撤销'); load(); })
            .catch(function (err) { btn.disabled = false; A.toast((err && err.message) || '撤销失败'); });
        });
      });

      $all('[data-hide-item]', body).forEach(function (btn) {
        btn.addEventListener('click', function () {
          var hidden = btn.getAttribute('data-hidden') !== '1';
          btn.disabled = true;
          A.post('/api/v1/student/family/items/' + encodeURIComponent(btn.getAttribute('data-hide-item')) + '/hide',
            { hidden: hidden }).then(function () {
            A.toast(hidden ? '已隐藏' : '已恢复可见');
            load();
          }).catch(function (err) { btn.disabled = false; A.toast((err && err.message) || '操作失败'); });
        });
      });

      var addNote = $('#add-note', body);
      if (addNote) {
        addNote.addEventListener('click', function () {
          var title = ($('#note-title', body) || {}).value || '';
          var content = ($('#note-content', body) || {}).value || '';
          if (!title.trim() && !content.trim()) { A.toast('请填写标题或内容'); return; }
          addNote.disabled = true;
          A.post('/api/v1/student/family/items', { title: title, content: content })
            .then(function () { A.toast('已发布'); load(); })
            .catch(function (err) { addNote.disabled = false; A.toast((err && err.message) || '发布失败'); });
        });
      }

      $all('[data-del-item]', body).forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (!window.confirm('删除后家长将看不到这条分享，确定？')) { return; }
          btn.disabled = true;
          A.del('/api/v1/student/family/items/' + encodeURIComponent(btn.getAttribute('data-del-item')))
            .then(function () { A.toast('已删除'); load(); })
            .catch(function (err) { btn.disabled = false; A.toast((err && err.message) || '删除失败'); });
        });
      });

      function decide(id, approve) {
        A.post('/api/v1/student/family/score-requests/' + encodeURIComponent(id) + '/decide',
          { approve: approve }).then(function () {
          A.toast(approve ? '已同意' : '已拒绝');
          load();
        }).catch(function (err) { A.toast((err && err.message) || '操作失败'); });
      }
      $all('[data-req-ok]', body).forEach(function (btn) {
        btn.addEventListener('click', function () {
          decide(btn.getAttribute('data-req-ok'), true);
        });
      });
      $all('[data-req-no]', body).forEach(function (btn) {
        btn.addEventListener('click', function () {
          decide(btn.getAttribute('data-req-no'), false);
        });
      });
      $all('[data-req-revoke]', body).forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (!window.confirm('撤销后家长将无法继续查看成绩，确定？')) { return; }
          A.post('/api/v1/student/family/score-requests/' +
            encodeURIComponent(btn.getAttribute('data-req-revoke')) + '/revoke', {})
            .then(function () { A.toast('已撤销'); load(); })
            .catch(function (err) { A.toast((err && err.message) || '操作失败'); });
        });
      });

      var gen = $('#gen-code', body);
      if (gen) {
        gen.addEventListener('click', function () {
          gen.disabled = true;
          A.post('/api/v1/student/privacy/binding-code').then(function (d) {
            gen.disabled = false;
            var box = $('#bind-code', body);
            if (box && d && d.code) {
              box.innerHTML = '<span class="bindcode">' + A.esc(d.code) + '</span>' +
                '<div class="tiny" style="margin-top:4px">' + A.esc(A.fmtDT(d.expires_at)) + ' 前有效</div>';
            }
            A.toast('绑定码已生成');
          }).catch(function (err) {
            gen.disabled = false;
            A.toast((err && err.message) || '生成失败');
          });
        });
      }

      $all('[data-unbind]', body).forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-unbind');
          if (!id || id === 'undefined') { A.toast('缺少绑定记录 ID'); return; }
          if (!window.confirm('撤回后对方将看不到你的信息，确定？')) { return; }
          btn.disabled = true;
          A.del('/api/v1/student/privacy/bindings/' + encodeURIComponent(id))
            .then(function () { A.toast('已撤回'); load(); })
            .catch(function (err) { btn.disabled = false; A.toast((err && err.message) || '撤回失败'); });
        });
      });
    }

    function load() {
      Promise.all([
        A.get('/api/v1/student/privacy'),
        A.get('/api/v1/student/shares').catch(function () { return null; }),
        A.get('/api/v1/student/family/codes').catch(function () { return null; }),
        A.get('/api/v1/student/family/items').catch(function () { return null; }),
        A.get('/api/v1/student/family/visits').catch(function () { return null; }),
        A.get('/api/v1/student/family/score-requests').catch(function () { return null; }),
        A.get('/api/v1/student/privacy/portrait').catch(function () { return null; })
      ]).then(function (res) {
        var p = res[0] || {};
        var shares = res[1] && res[1].items ? res[1].items : (p.shares || []);
        paint({
          privacy: p,
          shares: shares,
          family: res[2] || {},
          items: res[3] || {},
          visits: res[4] || {},
          requests: res[5] || {},
          portrait: res[6] || {}
        });
      }).catch(function (err) {
        var body = document.getElementById('privacy-body');
        if (body) { A.renderError(body, err, load); }
      });
    }

    load();
  }

  window.Views = window.Views || {};
  window.Views.privacy = { render: render };
})();

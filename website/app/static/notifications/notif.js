/* 统一通知中心 · 铃铛组件（各端共用，原生 JS，无依赖）。
 * 挂载点：页面需有 <... id="notif-bell"></...>；身份由服务端按 cookie 解析，
 * 前端不传 recipient，从结构上杜绝越权。
 */
(function () {
  'use strict';
  var BASE = '/api/v1';
  var POLL_MS = 60 * 1000;

  var mount = document.getElementById('notif-bell');
  if (!mount) return;

  // ---- 构建铃铛 ----
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'nb-bell';
  btn.setAttribute('aria-label', '通知');
  btn.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9z"/>' +
    '<path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>' +
    '<span class="nb-badge" hidden>0</span>';
  mount.appendChild(btn);
  var badge = btn.querySelector('.nb-badge');

  // ---- 构建下拉面板（挂到 body，避免父级 overflow 裁剪）----
  var panel = document.createElement('div');
  panel.className = 'nb-panel';
  panel.hidden = true;
  panel.innerHTML =
    '<div class="nb-panel-head"><b>通知</b>' +
    '<div class="nb-panel-actions">' +
    '<button type="button" class="nb-link" data-act="all">全部已读</button>' +
    '<button type="button" class="nb-link" data-act="close">关闭</button>' +
    '</div></div>' +
    '<div class="nb-list"><div class="nb-empty">加载中…</div></div>' +
    '<div class="nb-foot">通知仅本人可见 · 不推送不导出</div>';
  document.body.appendChild(panel);
  var listEl = panel.querySelector('.nb-list');

  // ---- 工具 ----
  function setBadge(n) {
    n = parseInt(n, 10) || 0;
    if (n > 0) {
      badge.hidden = false;
      badge.textContent = n > 99 ? '99+' : String(n);
    } else {
      badge.hidden = true;
      badge.textContent = '0';
    }
  }

  function fetchJSON(url, opts) {
    opts = opts || {};
    opts.credentials = 'same-origin';
    return fetch(url, opts).then(function (r) {
      if (r.status === 401) return null;
      if (!r.ok) return null;
      return r.json().then(function (j) {
        return j && j.code === 0 ? j.data : null;
      }, function () { return null; });
    }, function () { return null; });
  }

  function fmtTime(iso) {
    if (!iso) return '';
    var s = String(iso);
    return s.length >= 16 ? s.slice(5, 16).replace('T', ' ') : s;
  }

  function posPanel() {
    var r = btn.getBoundingClientRect();
    var pw = panel.offsetWidth || 340;
    var right = window.innerWidth - r.right;
    var left = r.left;
    panel.style.top = (r.bottom + 6) + 'px';
    // 优先右对齐铃铛右边缘，避免溢出右侧
    if (right + pw <= window.innerWidth - 8 || right < 8) {
      panel.style.right = Math.max(8, right) + 'px';
      panel.style.left = 'auto';
    } else {
      panel.style.left = Math.max(8, left) + 'px';
      panel.style.right = 'auto';
    }
  }

  // ---- 数据 ----
  function refreshBadge() {
    fetchJSON(BASE + '/notifications/unread_count').then(function (data) {
      if (data) setBadge(data.unread);
    });
  }

  function openPanel() {
    posPanel();
    panel.hidden = false;
    listEl.innerHTML = '<div class="nb-empty">加载中…</div>';
    fetchJSON(BASE + '/notifications?limit=30').then(function (data) {
      if (!data) { listEl.innerHTML = '<div class="nb-empty">暂无通知</div>'; return; }
      var items = data.items || [];
      if (!items.length) { listEl.innerHTML = '<div class="nb-empty">暂无通知</div>'; return; }
      listEl.innerHTML = '';
      items.forEach(function (it) {
        var row = document.createElement('div');
        row.className = 'nb-item' + (it.is_read ? '' : ' unread');
        row.innerHTML =
          '<span class="nb-dot ' + (it.category || 'system') + '"></span>' +
          '<div class="nb-item-main">' +
          '<div class="nb-item-title"></div>' +
          '<div class="nb-item-content"></div>' +
          '<div class="nb-item-time"></div>' +
          '</div>';
        row.querySelector('.nb-item-title').textContent = it.title || '';
        row.querySelector('.nb-item-content').textContent = it.content || '';
        row.querySelector('.nb-item-time').textContent = fmtTime(it.created_at);
        row.addEventListener('click', function () {
          if (!it.is_read) {
            fetchJSON(BASE + '/notifications/' + encodeURIComponent(it.id) + '/read',
              { method: 'POST' }).then(function () { refreshBadge(); });
          }
          var link = it.link || '';
          if (link) { window.location.href = link; }
        });
        listEl.appendChild(row);
      });
    });
  }

  function closePanel() { panel.hidden = true; }

  btn.addEventListener('click', function (e) {
    e.stopPropagation();
    if (panel.hidden) openPanel(); else closePanel();
  });

  panel.addEventListener('click', function (e) {
    var t = e.target;
    if (t && t.getAttribute('data-act') === 'close') { closePanel(); return; }
    if (t && t.getAttribute('data-act') === 'all') {
      fetchJSON(BASE + '/notifications/read_all', { method: 'POST' }).then(function () {
        setBadge(0);
        openPanel();
      });
    }
  });

  document.addEventListener('click', function (e) {
    if (panel.hidden) return;
    if (!panel.contains(e.target) && !btn.contains(e.target)) closePanel();
  });
  window.addEventListener('resize', function () { if (!panel.hidden) posPanel(); });
  window.addEventListener('scroll', function () { if (!panel.hidden) posPanel(); }, true);

  // 初始 + 轮询 + 回到前台刷新
  refreshBadge();
  setInterval(refreshBadge, POLL_MS);
  window.addEventListener('focus', refreshBadge);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) refreshBadge();
  });
})();

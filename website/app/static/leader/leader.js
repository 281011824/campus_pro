/* 校领导数据看板：只读聚合，维度 / 周期切换不整页刷新 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var S = { scope: 'school', period: 'month', month: '', day: '', grade: '',
            class_id: '', options: null, loading: false };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var tm = null;
  function toast(msg) {
    var el = $('toast');
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(tm);
    tm = setTimeout(function () { el.style.display = 'none'; }, 3000);
  }

  function pad(n) { return String(n).padStart(2, '0'); }
  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function monthISO() { return todayISO().slice(0, 7); }

  async function api(path) {
    try {
      var res = await fetch(path, { credentials: 'same-origin' });
      if (res.status === 401) {
        location.href = '/api/v1/login?next=' + encodeURIComponent('/api/leader');
        return null;
      }
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok || data.code !== 0) {
        toast(data.message || '数据加载失败');
        return null;
      }
      return data.data;
    } catch (e) {
      toast('网络异常，请检查连接');
      return null;
    }
  }

  function query() {
    var p = { scope: S.scope, period: S.period };
    if (S.period === 'month') { p.month = S.month; }
    if (S.period === 'day') { p.day = S.day; }
    if (S.scope === 'grade') { p.grade = S.grade; }
    if (S.scope === 'class') { p.class_id = S.class_id; }
    return Object.keys(p).map(function (k) {
      return k + '=' + encodeURIComponent(p[k] || '');
    }).join('&');
  }

  function syncControls(d) {
    var opts = d.options || S.options || {};
    if (!S.options || !S.options.grades) {
      S.options = opts;
      var grades = (opts.grades || []);
      if (!S.grade && grades.length) { S.grade = grades[0]; }
      $('grade').innerHTML = grades.map(function (g) {
        return '<option value="' + esc(g) + '"' + (g === S.grade ? ' selected' : '') + '>' +
          esc(g) + '</option>';
      }).join('');
      var classes = (opts.classes || []);
      if (!S.class_id && classes.length) { S.class_id = classes[0].class_id; }
      $('classSel').innerHTML = classes.map(function (c) {
        return '<option value="' + esc(c.class_id) + '"' +
          (c.class_id === S.class_id ? ' selected' : '') + '>' +
          esc(c.name + '（' + c.grade + '）') + '</option>';
      }).join('');
    }
    $('monthWrap').hidden = S.period !== 'month';
    $('dayWrap').hidden = S.period !== 'day';
    $('gradeWrap').hidden = S.scope !== 'grade';
    $('classWrap').hidden = S.scope !== 'class';
  }

  function kpi(k, v, s, unit) {
    return '<div class="kpi"><div class="k">' + esc(k) + '</div>' +
      '<div class="v">' + v + (unit ? '<small>' + esc(unit) + '</small>' : '') + '</div>' +
      '<div class="s">' + s + '</div></div>';
  }

  function renderKpis(d) {
    var a = d.kpi.attendance || {}, m = d.kpi.moral || {};
    var dorm = d.kpi.dorm || {}, leave = d.kpi.leave || {}, sc = d.kpi.score || {};
    var rate = a.rate == null ? '—' : a.rate;
    $('kpis').innerHTML = [
      kpi('学生 / 班级', d.totals.students, '共 ' + d.totals.classes + ' 个班级参与统计'),
      kpi('出勤率', rate, '实到 ' + (a.attended || 0) + ' / 应到 ' + (a.due || 0) +
        '，请假 ' + (a.leave || 0), a.rate == null ? '' : '%'),
      kpi('出勤异常', a.issue_total || 0,
        '旷课 <em>' + (a.absent || 0) + '</em> · 迟到 <b>' + (a.late || 0) + '</b>'),
      kpi('德育净分', (m.net > 0 ? '+' : '') + (m.net || 0),
        '加分 ' + (m.gain || 0) + ' · 扣分 ' + (m.loss || 0) + ' · 待确认 ' + (m.pending || 0)),
      kpi('归寝异常', dorm.anomalies || 0, '寝管点验未归 / 缺寝 / 晚归'),
      kpi('已批请假', leave.approved || 0, '两源按人日去重，单列不计应到'),
      kpi('成绩参考', sc.avg_rate == null ? '—' : sc.avg_rate,
        sc.samples ? ('及格率 ' + (sc.pass_rate == null ? '—' : sc.pass_rate + '%') +
          ' · ' + sc.samples + ' 条成绩') : '本期暂无成绩数据',
        sc.avg_rate == null ? '' : '分')
    ].join('');
  }

  // -------------------------------------------------------------- 走势图
  function lineChart(items, key, opts) {
    var W = 760, H = 186, padL = 36, padR = 14, padT = 14, padB = 26;
    var n = items.length;
    if (!n) { return '<div class="empty">本期暂无数据</div>'; }
    var vals = items.map(function (x) { return x[key]; });
    var max = opts.max != null ? opts.max : Math.max.apply(null, vals.concat([1]));
    var min = opts.min != null ? opts.min : 0;
    if (max === min) { max = min + 1; }
    var innerW = W - padL - padR, innerH = H - padT - padB;
    function px(i) { return n === 1 ? padL + innerW / 2 : padL + i * innerW / (n - 1); }
    function py(v) { return padT + (1 - (v - min) / (max - min)) * innerH; }
    var out = ['<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' +
      esc(opts.title) + '">'];
    for (var g = 0; g <= 4; g++) {
      var val = min + (max - min) * g / 4;
      var y = py(val);
      out.push('<line class="grid-l" x1="' + padL + '" y1="' + y.toFixed(1) +
        '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '"></line>');
      out.push('<text class="val" x="' + (padL - 6) + '" y="' + (y + 3).toFixed(1) +
        '" text-anchor="end">' + Math.round(val) + '</text>');
    }
    var step = Math.max(1, Math.ceil(n / 9));
    items.forEach(function (x, i) {
      if (i % step === 0 || i === n - 1) {
        out.push('<text class="tick" x="' + px(i).toFixed(1) + '" y="' + (H - 8) +
          '" text-anchor="middle">' + esc(x.label) + '</text>');
      }
    });

    if (opts.type === 'bars') {
      var bw = Math.max(3, Math.min(22, innerW / n * 0.6));
      items.forEach(function (x, i) {
        var v = Number(x[key] || 0);
        var y0 = py(0), y1 = py(v);
        out.push('<rect class="' + (v >= 0 ? 'bar-pos' : 'bar-neg') + '" x="' +
          (px(i) - bw / 2).toFixed(1) + '" y="' + Math.min(y0, y1).toFixed(1) +
          '" width="' + bw.toFixed(1) + '" height="' +
          Math.max(1, Math.abs(y1 - y0)).toFixed(1) + '"></rect>');
      });
      out.push('<line class="axis" x1="' + padL + '" y1="' + py(0).toFixed(1) + '" x2="' +
        (W - padR) + '" y2="' + py(0).toFixed(1) + '"></line>');
    } else {
      var pts = [];
      items.forEach(function (x, i) {
        var v = x[key];
        if (v == null) { return; }
        pts.push([px(i), py(Number(v))]);
      });
      if (pts.length > 1) {
        out.push('<path class="area" d="M' + pts[0][0].toFixed(1) + ',' + (padT + innerH).toFixed(1) +
          pts.map(function (p) { return 'L' + p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join('') +
          'L' + pts[pts.length - 1][0].toFixed(1) + ',' + (padT + innerH).toFixed(1) + 'Z"></path>');
        out.push('<path class="line" d="M' + pts.map(function (p) {
          return p[0].toFixed(1) + ',' + p[1].toFixed(1);
        }).join('L') + '"></path>');
      }
      pts.forEach(function (p) {
        out.push('<circle class="dot" cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) +
          '" r="3"></circle>');
      });
      out.push('<line class="axis" x1="' + padL + '" y1="' + (padT + innerH) + '" x2="' +
        (W - padR) + '" y2="' + (padT + innerH) + '"></line>');
    }
    out.push('</svg>');
    return out.join('');
  }

  function renderTrend(d) {
    var series = d.series || [];
    $('trendBadge').textContent = series.length + ' 个区间';
    if (!series.length) {
      $('trend').innerHTML = '<div class="empty">本期暂无数据</div>';
      return;
    }
    $('trend').innerHTML =
      '<div class="chart-block"><div class="chart-head"><b>出勤率</b><span>实到（含迟到）÷ 应到</span></div>' +
      lineChart(series, 'rate', { title: '出勤率走势', max: 100, min: 0 }) + '</div>' +
      '<div class="chart-block"><div class="chart-head"><b>德育净分</b><span>仅已确认事件</span></div>' +
      lineChart(series, 'moral_net', { title: '德育净分走势', type: 'bars' }) + '</div>';
  }

  function renderDist(d) {
    var items = d.distribution || [];
    $('distTitle').textContent = d.scope === 'school' ? '按年级分布' : '按班级分布';
    if (!items.length) {
      $('dist').innerHTML = '<div class="empty">暂无分布数据</div>';
      return;
    }
    $('dist').innerHTML = items.map(function (x) {
      var rate = x.attendance && x.attendance.rate;
      var w = rate == null ? 0 : Math.max(2, Math.min(100, rate));
      return '<div class="dist-item">' +
        '<div class="dist-top"><b>' + esc(x.label) + '</b>' +
        '<span class="meta">' + x.students + ' 人 · 出勤率 ' +
        (rate == null ? '—' : rate + '%') + '</span></div>' +
        '<div class="dist-track"><i style="width:' + w + '%"></i></div>' +
        '<div class="dist-foot"><span>德育净分 <b>' + (x.moral_net > 0 ? '+' : '') +
        (x.moral_net || 0) + '</b></span><span>归寝异常 <em>' + (x.dorm || 0) +
        '</em></span><span>请假 <b>' + (x.leave || 0) + '</b></span>' +
        (x.score_avg == null ? '' : '<span>成绩均分 <b>' + x.score_avg + '</b></span>') +
        '</div></div>';
    }).join('');
  }

  function renderFocus(d) {
    var items = d.focus || [];
    if (!items.length) {
      $('focus').innerHTML = '<div class="empty">本期没有需要提示的学生</div>';
      return;
    }
    $('focus').innerHTML = '<table><thead><tr><th>班级</th><th>学号</th><th>姓名</th>' +
      '<th>旷课</th><th>迟到</th><th>德育扣分</th><th>提示</th></tr></thead><tbody>' +
      items.map(function (x) {
        var tip = x.absent >= 3 ? '重点核查' : x.weight >= 4 ? '持续关注' : '留意';
        return '<tr><td>' + esc(x.class_name) + '</td><td>' + esc(x.student_no) + '</td>' +
          '<td>' + esc(x.name || '—') + '</td><td class="num">' + x.absent +
          '</td><td class="num">' + x.late + '</td><td class="num">' + x.moral_loss +
          '</td><td><span class="tag">' + tip + '</span></td></tr>';
      }).join('') + '</tbody></table>';
  }

  async function load() {
    if (S.loading) { return; }
    S.loading = true;
    $('trend').innerHTML = '<div class="loading">加载中…</div>';
    var d = await api('/api/v1/leader/overview?' + query());
    S.loading = false;
    if (!d) { return; }
    if (!S.options) { syncControls(d); }
    renderKpis(d);
    renderTrend(d);
    renderDist(d);
    renderFocus(d);
    $('viewer').textContent = d.viewer
      ? (d.viewer.name + ' · ' + d.viewer.post_name) : '校领导';
    $('rangeLabel').textContent = d.scope_label + ' · ' + d.label +
      '（' + d.range.start + ' 至 ' + d.range.end + '）';
  }

  function bindSeg(id, attr, onPick) {
    var box = $(id);
    box.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-' + attr + ']');
      if (!btn) { return; }
      Array.prototype.forEach.call(box.querySelectorAll('button'), function (b) {
        b.classList.toggle('on', b === btn);
      });
      onPick(btn.dataset[attr]);
    });
  }

  function boot() {
    S.month = monthISO();
    S.day = todayISO();
    $('month').value = S.month;
    $('day').value = S.day;

    bindSeg('scopeSeg', 'scope', function (v) {
      S.scope = v;
      syncControls({ options: S.options || {} });
      load();
    });
    bindSeg('periodSeg', 'period', function (v) {
      S.period = v;
      syncControls({ options: S.options || {} });
      load();
    });
    $('month').addEventListener('change', function () {
      S.month = this.value || monthISO();
      load();
    });
    $('day').addEventListener('change', function () {
      S.day = this.value || todayISO();
      load();
    });
    $('grade').addEventListener('change', function () {
      S.grade = this.value;
      load();
    });
    $('classSel').addEventListener('change', function () {
      S.class_id = this.value;
      load();
    });
    load();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

/* 教务处 · 成绩分析图表组件库（原生 JS + 内联 SVG，零依赖、零 CDN）
 *
 * 与 /api/v1/academic/analysis 返回结构对齐：
 *   distribution.items = [{from,to,count,label}]
 *   scatter.items      = [{label,x,y}]
 *   subjects           = [{subject,full_score,avg,max,min,count,stddev,pass_rate}]
 *
 * 用法：
 *   var chart = AcademicCharts.histogram(el, items, { height: 240 });
 *   chart.update(nextItems, opts);   // 筛选变化时原地刷新
 *   chart.destroy();                 // 卸载时移除并注销 resize 监听
 *   AcademicCharts.clear(el);        // 仅清空容器
 *
 * 约定：
 * - 配色全部读取政务风 CSS 变量（--red/--gold/--ink…），带同色回退；
 * - 宽度按容器 clientWidth 实时计算坐标系（不用 viewBox 缩放，避免文字变形），
 *   window.resize 经 requestAnimationFrame 节流后重绘；
 * - 空数据统一渲染 .ac-empty 虚线空态，绝不白屏；
 * - 所有文本经 textContent 写入，杜绝 XSS；数值为 null 的点直接跳过。
 */
(function (global) {
  "use strict";

  var NS = "http://www.w3.org/2000/svg";

  var C = {
    red: "var(--red,#4A0C0C)",
    redSoft: "#6B1414",
    gold: "var(--gold,#C9A84C)",
    ink: "var(--ink,#1E1C19)",
    sub: "var(--sub,#6E675C)",
    muted: "var(--muted,#9A9386)",
    line: "var(--line,#E7E1D5)",
    lineSoft: "var(--line-soft,#F0EBE1)",
    paper: "var(--paper,#F4F1EA)",
    ok: "var(--ok,#2E7D5B)"
  };

  /* ---------------- 基础工具 ---------------- */

  function clear(el) {
    while (el && el.firstChild) { el.removeChild(el.firstChild); }
  }

  function h(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) { node.className = cls; }
    if (text !== undefined && text !== null) { node.textContent = String(text); }
    return node;
  }

  function s(tag, attrs, text) {
    var node = document.createElementNS(NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (attrs[k] !== undefined && attrs[k] !== null) { node.setAttribute(k, attrs[k]); }
      });
    }
    if (text !== undefined && text !== null) { node.textContent = String(text); }
    return node;
  }

  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function isNil(v) { return v === null || v === undefined || v === ""; }
  function round1(v) { return Math.round(num(v) * 10) / 10; }

  function emptyBox(root, msg) {
    var box = h("div", "ac-empty", msg || "暂无可分析的数据");
    box.setAttribute("role", "status");
    root.appendChild(box);
  }

  function widthOf(el, fallback) {
    var w = el ? el.clientWidth : 0;
    return w && w > 40 ? w : (fallback || 640);
  }

  /* ---------------- resize 重绘（rAF 节流） ---------------- */

  var REGISTRY = [];
  var rafId = null;
  var bound = false;

  function bindResize() {
    if (bound) { return; }
    bound = true;
    window.addEventListener("resize", function () {
      if (rafId) { return; }
      rafId = requestAnimationFrame(function () {
        rafId = null;
        REGISTRY.slice().forEach(function (entry) {
          if (!entry.el || !entry.el.parentNode) { return; }
          var w = entry.el.clientWidth || 0;
          if (Math.abs(w - entry.width) > 2) { entry.render(); }
        });
      });
    });
  }

  function register(el, render) {
    REGISTRY = REGISTRY.filter(function (e) { return e.el !== el; });
    var entry = { el: el, render: render, width: 0 };
    REGISTRY.push(entry);
    return entry;
  }

  function unregister(el) {
    REGISTRY = REGISTRY.filter(function (e) { return e.el !== el; });
  }

  /* ---------------- 分数分布柱状图 ---------------- */
  /* items: [{from,to,count,label}] */
  function drawHistogram(el, items, opts, entry) {
    var o = opts || {};
    var W = widthOf(el, o.width);
    var H = num(o.height) || 240;
    entry.width = el ? el.clientWidth || 0 : W;

    clear(el);
    var root = h("div", "ac-chart");
    el.appendChild(root);

    var rows = (items || []).filter(function (it) { return it && !isNil(it.count); });
    var total = rows.reduce(function (sum, it) { return sum + num(it.count); }, 0);
    if (!rows.length || total <= 0) {
      emptyBox(root, o.emptyText || "暂无可统计的分数分布");
      return;
    }

    var padL = 34, padR = 10, padT = 22, padB = 30;
    var iw = Math.max(40, W - padL - padR);
    var ih = Math.max(40, H - padT - padB);
    var maxCount = Math.max(1, Math.max.apply(null, rows.map(function (it) { return num(it.count); })));

    var svg = s("svg", {
      width: W, height: H, viewBox: "0 0 " + W + " " + H,
      role: "img", "aria-label": "分数分布柱状图，共 " + total + " 人次"
    });

    // y 轴 4 条浅网格线（25% / 50% / 75% / 100%）
    [0.25, 0.5, 0.75, 1].forEach(function (f) {
      var y = padT + ih - ih * f;
      svg.appendChild(s("line", {
        x1: padL, x2: padL + iw, y1: y, y2: y,
        stroke: C.lineSoft, "stroke-width": 1, "class": "ac-grid"
      }));
      svg.appendChild(s("text", {
        x: padL - 6, y: y + 3, "text-anchor": "end", "class": "ac-axis"
      }, Math.round(maxCount * f)));
    });
    svg.appendChild(s("line", {
      x1: padL, x2: padL + iw, y1: padT + ih, y2: padT + ih,
      stroke: C.line, "stroke-width": 1
    }));

    var step = iw / rows.length;
    var bw = Math.min(46, Math.max(6, step * 0.62));
    var showLabel = step >= 46;

    rows.forEach(function (it, i) {
      var count = num(it.count);
      var hgt = count > 0 ? Math.max(2, (count / maxCount) * ih) : 0;
      var cx = padL + step * i + step / 2;
      var y = padT + ih - hgt;

      var rect = s("rect", {
        x: cx - bw / 2, y: y, width: bw, height: hgt, rx: 2,
        fill: C.red, "class": "ac-bar"
      });
      rect.appendChild(s("title", null,
        (it.label || (it.from + "-" + it.to)) + " 分 · " + count + " 人"));
      svg.appendChild(rect);

      if (count > 0) {
        svg.appendChild(s("text", {
          x: cx, y: y - 4, "text-anchor": "middle", "class": "ac-value"
        }, count));
      }
      if (showLabel || i % 2 === 0) {
        svg.appendChild(s("text", {
          x: cx, y: H - 10, "text-anchor": "middle", "class": "ac-axis"
        }, it.label || (it.from + "-" + it.to)));
      }
    });

    root.appendChild(svg);
    root.appendChild(h("div", "ac-note", "横轴为分数区间，纵轴为人数；柱顶数字为该区间人数，合计 " +
      total + " 人次。"));
  }

  function histogram(el, items, opts) {
    if (!el) { return null; }
    injectStyle();
    bindResize();
    var data = items;
    var options = opts;
    var entry;
    function render() { drawHistogram(el, data, options, entry); }
    entry = register(el, render);
    render();
    return {
      el: el,
      update: function (next, nextOpts) {
        data = next || [];
        if (nextOpts) { options = nextOpts; }
        render();
      },
      destroy: function () { unregister(el); clear(el); }
    };
  }

  /* ---------------- 单科 × 总分散点图 ---------------- */
  /* items: [{label,x,y}] */
  function drawScatter(el, items, opts, entry) {
    var o = opts || {};
    var W = widthOf(el, o.width);
    var H = num(o.height) || 280;
    entry.width = el ? el.clientWidth || 0 : W;

    clear(el);
    var root = h("div", "ac-chart");
    el.appendChild(root);

    var rows = (items || []).filter(function (it) {
      return it && !isNil(it.x) && !isNil(it.y) && isFinite(Number(it.x)) && isFinite(Number(it.y));
    });
    if (!rows.length) {
      emptyBox(root, o.emptyText || "暂无全科有分学生的散点数据");
      return;
    }

    var maxX = Math.max.apply(null, rows.map(function (it) { return num(it.x); }));
    var maxY = Math.max.apply(null, rows.map(function (it) { return num(it.y); }));
    var xMax = num(o.xMax) || Math.ceil(maxX / 10) * 10 || 100;
    var yMax = num(o.yMax) || Math.ceil(maxY / 10) * 10 || 100;
    if (xMax <= 0) { xMax = 100; }
    if (yMax <= 0) { yMax = 100; }

    var padL = 44, padR = 16, padT = 24, padB = 36;
    var iw = Math.max(40, W - padL - padR);
    var ih = Math.max(40, H - padT - padB);
    var xTop = xMax * 1.04;
    var yTop = yMax * 1.08;

    function sx(v) { return padL + (num(v) / xTop) * iw; }
    function sy(v) { return padT + ih - (num(v) / yTop) * ih; }

    var svg = s("svg", {
      width: W, height: H, viewBox: "0 0 " + W + " " + H,
      role: "img", "aria-label": "单科得分与总分关系散点图，共 " + rows.length + " 个点"
    });

    // 网格与刻度
    [0, 0.25, 0.5, 0.75, 1].forEach(function (f) {
      var y = padT + ih - ih * f;
      svg.appendChild(s("line", {
        x1: padL, x2: padL + iw, y1: y, y2: y,
        stroke: f === 0 ? C.line : C.lineSoft, "stroke-width": 1, "class": "ac-grid"
      }));
      svg.appendChild(s("text", {
        x: padL - 6, y: y + 3, "text-anchor": "end", "class": "ac-axis"
      }, Math.round(yMax * f)));

      var x = padL + iw * f;
      svg.appendChild(s("line", {
        x1: x, x2: x, y1: padT, y2: padT + ih,
        stroke: f === 0 ? C.line : C.lineSoft, "stroke-width": 1, "class": "ac-grid"
      }));
      svg.appendChild(s("text", {
        x: x, y: H - 16, "text-anchor": "middle", "class": "ac-axis"
      }, Math.round(xMax * f)));
    });

    // 总分满分参考线
    var refY = sy(yMax);
    svg.appendChild(s("line", {
      x1: padL, x2: padL + iw, y1: refY, y2: refY,
      stroke: C.gold, "stroke-width": 1.2, "stroke-dasharray": "5 4"
    }));
    svg.appendChild(s("text", {
      x: padL + iw, y: refY - 5, "text-anchor": "end", "class": "ac-ref"
    }, "总分满分 " + round1(yMax)));

    // 散点
    var ns = "http://www.w3.org/2000/svg";
    rows.forEach(function (it) {
      var dot = document.createElementNS(ns, "circle");
      dot.setAttribute("cx", sx(it.x));
      dot.setAttribute("cy", sy(it.y));
      dot.setAttribute("r", 4);
      dot.setAttribute("fill", C.red);
      dot.setAttribute("fill-opacity", "0.5");
      dot.setAttribute("class", "ac-dot");
      dot.appendChild(s("title", null,
        (it.label || "") + " · 单科 " + round1(it.x) + " · 总分 " + round1(it.y)));
      svg.appendChild(dot);
    });

    // 轴名
    svg.appendChild(s("text", { x: 6, y: 12, "class": "ac-axis-name" }, "总分"));
    svg.appendChild(s("text", {
      x: padL + iw, y: H - 4, "text-anchor": "end", "class": "ac-axis-name"
    }, "单科得分"));

    root.appendChild(svg);
    root.appendChild(h("div", "ac-note",
      "每点代表一名全科有分学生（仅序号，不含姓名与名次）；金色虚线为总分满分 " +
      round1(yMax) + "。"));
  }

  function scatter(el, items, opts) {
    if (!el) { return null; }
    injectStyle();
    bindResize();
    var data = items;
    var options = opts;
    var entry;
    function render() { drawScatter(el, data, options, entry); }
    entry = register(el, render);
    render();
    return {
      el: el,
      update: function (next, nextOpts) {
        data = next || [];
        if (nextOpts) { options = nextOpts; }
        render();
      },
      destroy: function () { unregister(el); clear(el); }
    };
  }

  /* ---------------- 各科对比横向条形 ---------------- */
  /* subjects: [{subject,avg,full_score}] */
  function subjectBars(el, subjects, opts) {
    if (!el) { return null; }
    injectStyle();
    var o = opts || {};
    var data = subjects;

    function render() {
      clear(el);
      var root = h("div", "ac-bars");
      if (o.height) { root.style.minHeight = num(o.height) + "px"; }
      el.appendChild(root);

      var rows = (data || []).filter(function (it) { return it && it.subject; });
      if (!rows.length) {
        emptyBox(root, o.emptyText || "暂无科目对比数据");
        return;
      }

      rows.forEach(function (it) {
        var full = num(it.full_score) || 100;
        var avg = isNil(it.avg) ? null : num(it.avg);
        var pct = avg === null ? 0 : Math.max(0, Math.min(100, (avg / full) * 100));

        var row = h("div", "ac-bar-row");
        var name = h("div", "ac-bar-name", it.subject);
        name.title = it.subject;
        row.appendChild(name);

        var track = h("div", "ac-bar-track");
        track.title = it.subject + " 平均分 " + (avg === null ? "—" : round1(avg)) +
          " / 满分 " + round1(full);
        var pass = h("i", "ac-bar-pass");
        pass.style.left = "60%";
        track.appendChild(pass);
        var fill = h("b", "ac-bar-fill");
        fill.style.width = pct + "%";
        track.appendChild(fill);
        row.appendChild(track);

        var val = h("div", "ac-bar-val");
        val.appendChild(h("b", null, avg === null ? "—" : round1(avg)));
        val.appendChild(h("small", null, " / " + round1(full)));
        row.appendChild(val);

        root.appendChild(row);
      });

      root.appendChild(h("div", "ac-note",
        "条形长度按「平均分 / 满分」归一；轨道右端即满分基准，细虚线为 60% 及格线。"));
    }

    render();
    return {
      el: el,
      update: function (next, nextOpts) {
        data = next || [];
        if (nextOpts) { o = nextOpts; }
        render();
      },
      destroy: function () { clear(el); }
    };
  }

  /* ---------------- 组件样式（ac- 前缀，不污染业务样式） ---------------- */
  var CSS = ""
    + ".ac-chart{color:var(--ink,#1E1C19);font-size:13px}"
    + ".ac-chart svg{display:block;max-width:100%;overflow:visible}"
    + ".ac-empty{padding:34px 16px;text-align:center;color:var(--muted,#9A9386);"
    + "background:#FCFAF5;border:1px dashed var(--line,#E7E1D5);border-radius:4px;font-size:13px}"
    + ".ac-axis{font-size:10px;fill:var(--muted,#9A9386)}"
    + ".ac-axis-name{font-size:11px;fill:var(--sub,#6E675C);letter-spacing:.06em}"
    + ".ac-value{font-size:10px;fill:var(--sub,#6E675C);font-variant-numeric:tabular-nums}"
    + ".ac-ref{font-size:10px;fill:#A9862F}"
    + ".ac-bar{transition:fill .12s}"
    + ".ac-bar:hover{fill:var(--gold,#C9A84C)}"
    + ".ac-dot{transition:fill .12s,fill-opacity .12s}"
    + ".ac-dot:hover{fill:var(--gold,#C9A84C);fill-opacity:1}"
    + ".ac-note{margin-top:8px;font-size:11.5px;color:var(--muted,#9A9386);line-height:1.6}"
    + ".ac-bars{padding:2px 0}"
    + ".ac-bar-row{display:flex;align-items:center;gap:10px;padding:7px 0;"
    + "border-bottom:1px solid var(--line-soft,#F0EBE1)}"
    + ".ac-bar-row:last-of-type{border-bottom:0}"
    + ".ac-bar-name{flex:0 0 96px;max-width:96px;font-size:12.5px;font-weight:600;"
    + "color:var(--red,#4A0C0C);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}"
    + ".ac-bar-track{position:relative;flex:1;min-width:60px;height:14px;border-radius:3px;"
    + "background:var(--paper,#F4F1EA);border-right:1px dashed var(--gold,#C9A84C);overflow:hidden}"
    + ".ac-bar-pass{position:absolute;top:-1px;bottom:-1px;width:0;border-left:1px dashed #C0B79F}"
    + ".ac-bar-fill{position:absolute;left:0;top:0;bottom:0;border-radius:3px;"
    + "background:linear-gradient(90deg,#6B1414,var(--red,#4A0C0C))}"
    + ".ac-bar-val{flex:0 0 96px;text-align:right;font-variant-numeric:tabular-nums}"
    + ".ac-bar-val b{font-size:13px;color:var(--red,#4A0C0C);font-weight:600}"
    + ".ac-bar-val small{font-size:11px;color:var(--muted,#9A9386)}"
    + "@media(max-width:768px){.ac-bar-name{flex-basis:74px;max-width:74px}"
    + ".ac-bar-val{flex-basis:76px}}";

  function injectStyle() {
    if (document.getElementById("academic-charts-style")) { return; }
    var style = h("style");
    style.id = "academic-charts-style";
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  global.AcademicCharts = {
    palette: C,
    histogram: histogram,
    scatter: scatter,
    subjectBars: subjectBars,
    clear: function (el) { clear(el); unregister(el); }
  };
})(window);

/* 教务处工作台 · 前端逻辑（无依赖，原生 JS） */
(function () {
  "use strict";

  var API = "/api/v1";
  var LOGIN = "/api/v1/login?next=/api/academic";

  var STATUS_CLASS = { draft: "", ongoing: "warn", published: "ok", archived: "muted" };
  var STATUS_LABEL = { draft: "草稿", ongoing: "进行中", published: "已发布", archived: "已归档" };

  var VIEW_META = {
    home: { title: "教务处概览", sub: "全校教学运行与考试录入总览" },
    timetable: { title: "课程表", sub: "按班级与学期编排周一至周日课表" },
    assignments: { title: "任课安排", sub: "维护教师 · 班级 · 科目的任课绑定" },
    exams: { title: "考试与成绩", sub: "考试计划、状态流转与班级成绩代录" },
    analysis: { title: "成绩分析", sub: "分数分布、各科对比与总分统计（不作排名）" }
  };

  var EXAM_EMPTY_TITLE = "尚未选择考试";
  var EXAM_EMPTY_TEXT = "从左侧选择一场考试，或新建考试。选中后可查看各班各科录入进度、代录成绩并流转考试状态。";

  var state = {
    view: "home",
    term: "",
    classes: [],
    teachers: [],
    subjects: [],
    dictReady: false,
    tt: {
      classId: "", term: "", terms: [], weekdays: [], periods: [], periodKinds: [],
      grid: {}, base: {}, editing: null, dirty: false, loadedKey: "",
      courseConfigs: {}, courseLoaded: false, courseForClass: "",
      majorCourses: {}, majorLoaded: false
    },
    periodCache: {},
    periodForm: { term: "", items: [], kinds: [] },
    asg: { classId: "", keyword: "", items: [], loaded: false },
    exams: {
      items: [], terms: [], details: {}, currentId: "", plan: null,
      scoreClass: "", scoreSubject: "", scoreFull: 100, scores: [],
      term: "", loaded: false
    },
    examForm: { editing: false, id: "" },
    analysis: { planId: "", classId: "", subject: "", data: null }
  };

  /* ================= 基础工具 ================= */

  function $(id) { return document.getElementById(id); }

  function clear(node) { while (node && node.firstChild) { node.removeChild(node.firstChild); } }

  function h(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) { n.className = cls; }
    if (text !== undefined && text !== null) { n.textContent = String(text); }
    return n;
  }

  /* 转义：任何需要拼进属性/文本的动态字符串都先过这里 */
  function esc(s) {
    if (s === null || s === undefined) { return ""; }
    return String(s).replace(/[&<>"']/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c];
    });
  }

  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }

  function isNil(v) { return v === null || v === undefined || v === ""; }

  function fmtNum(v) {
    if (isNil(v)) { return "—"; }
    var n = Number(v);
    if (!isFinite(n)) { return "—"; }
    return String(Math.round(n * 10) / 10);
  }

  function fmtDate(v) {
    if (!v) { return "—"; }
    return String(v).replace("T", " ").slice(0, 10);
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function todayStr() {
    var d = new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function tdText(value, cls) {
    var td = document.createElement("td");
    if (cls) { td.className = cls; }
    td.textContent = (value === null || value === undefined || value === "") ? "—" : String(value);
    return td;
  }

  function teacherName(userId) {
    var found = "";
    (state.teachers || []).forEach(function (t) {
      if (String(t.user_id) === String(userId)) { found = t.name || t.user_id; }
    });
    return found || String(userId || "");
  }

  function classLabel(classId) {
    var found = "";
    (state.classes || []).forEach(function (c) {
      if (String(c.class_id) === String(classId)) { found = c.name || c.class_id; }
    });
    return found || String(classId || "");
  }

  /* ================= 通信 ================= */

  function expired() {
    var box = $("expired");
    if (box) { box.hidden = false; }
  }

  function api(path, opts) {
    opts = opts || {};
    opts.credentials = "include";
    return fetch(API + path, opts).then(function (r) {
      if (r.status === 401) {
        expired();
        throw new Error("登录已过期");
      }
      var ct = r.headers.get("content-type") || "";
      if (ct.indexOf("application/json") >= 0) {
        return r.json().then(function (j) {
          if (j && typeof j.code !== "undefined" && j.code !== 0) {
            throw new Error(j.message || j.error || "操作失败");
          }
          if (!r.ok) { throw new Error((j && j.message) || ("HTTP " + r.status)); }
          return j;
        });
      }
      if (!r.ok) { throw new Error("HTTP " + r.status); }
      return r;
    });
  }

  function apiJson(path, method, body) {
    return api(path, {
      method: method || "POST",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined
    });
  }

  /* ================= Toast ================= */

  var toastTimer = null;
  function toast(msg, kind) {
    var t = $("toast");
    if (!t) { return; }
    t.textContent = msg === null || msg === undefined ? "" : String(msg);
    t.className = "toast" + (kind ? " " + kind : "");
    t.style.display = "block";
    if (toastTimer) { clearTimeout(toastTimer); }
    toastTimer = setTimeout(function () { t.style.display = "none"; }, 2600);
  }

  function errToast(e) {
    if (e && e.message && e.message !== "登录已过期") { toast(e.message, "err"); }
  }

  /* ================= 确认弹窗 ================= */

  function openConfirm(o) {
    o = o || {};
    $("confirmTitle").textContent = o.title || "确认操作";
    $("confirmText").textContent = o.text || "";
    $("confirmOk").textContent = o.okText || "确定";
    var m = $("confirmModal");
    m.hidden = false;
    return new Promise(function (resolve) {
      function cleanup(v) {
        m.hidden = true;
        $("confirmOk").onclick = null;
        $("confirmCancel").onclick = null;
        $("confirmClose").onclick = null;
        resolve(v);
      }
      $("confirmOk").onclick = function () { cleanup(true); };
      $("confirmCancel").onclick = function () { cleanup(false); };
      $("confirmClose").onclick = function () { cleanup(false); };
    });
  }

  /* ================= 下拉填充 ================= */

  function fillSelect(sel, items, placeholder) {
    if (!sel) { return; }
    var prev = sel.value;
    clear(sel);
    if (placeholder !== null && placeholder !== undefined) {
      var op = document.createElement("option");
      op.value = "";
      op.textContent = placeholder;
      sel.appendChild(op);
    }
    (items || []).forEach(function (it) {
      var o = document.createElement("option");
      o.value = it.v === null || it.v === undefined ? "" : String(it.v);
      o.textContent = it.t === null || it.t === undefined ? String(it.v) : String(it.t);
      sel.appendChild(o);
    });
    if (prev) { sel.value = prev; }
    if (sel.selectedIndex < 0 && sel.options.length) { sel.selectedIndex = 0; }
  }

  /* ================= 字典（班级 / 教师 / 科目） ================= */

  function loadDict() {
    if (state.dictReady) { return Promise.resolve(); }
    return Promise.all([
      api("/academic/classes"),
      api("/academic/teachers"),
      api("/academic/subjects"),
      api("/academic/rooms")
    ]).then(function (res) {
      state.classes = ((res[0] && res[0].data && res[0].data.items) || []);
      state.teachers = ((res[1] && res[1].data && res[1].data.items) || []);
      state.subjects = ((res[2] && res[2].data && res[2].data.items) || []);
      state.rooms = ((res[3] && res[3].data && res[3].data.items) || []);
      fillSubjectList();
      state.dictReady = true;
    });
  }

  function fillSubjectList() {
    /* subjectList datalist 候选科目 = 系统字典 ∪ 专业配置全集 ∪ 当前班级已配置科目。
     * 任何时候三者之一变了都应该重算一次。 */
    var list = $("subjectList");
    if (!list) { return; }
    clear(list);
    var seen = {};
    var push = function (name) {
      var n = String(name || "").trim();
      if (!n || seen[n]) return;
      seen[n] = 1;
      var opt = document.createElement("option");
      opt.value = n;
      list.appendChild(opt);
    };
    /* 1) 系统字典（考试科目 + 任教科目） */
    (state.subjects || []).forEach(push);
    /* 2) 专业配置全集 */
    var majorData = (state.tt && state.tt.majorCourses) || {};
    (majorData.all_subjects || []).forEach(push);
    /* 3) 当前班级已配置的课程 —— 这个是关键！齿轮弹窗里加的科目必须进候选 */
    var cc = (state.tt && state.tt.courseConfigs) || {};
    Object.keys(cc).forEach(push);
  }

  function classOptions() {
    return (state.classes || []).map(function (c) {
      return { v: c.class_id, t: c.name || c.class_id };
    });
  }

  /* ================= 视图切换 ================= */

  function switchView(v) {
    if (!VIEW_META[v]) { v = "home"; }
    state.view = v;
    [].forEach.call(document.querySelectorAll(".nav button"), function (b) {
      b.classList.toggle("on", b.getAttribute("data-view") === v);
    });
    [].forEach.call(document.querySelectorAll(".view"), function (sec) {
      sec.classList.toggle("on", sec.id === "view-" + v);
    });
    $("pageTitle").textContent = VIEW_META[v].title;
    $("pageSub").textContent = VIEW_META[v].sub;

    if (v === "home") { loadHome(); }
    else if (v === "timetable") { loadTimetable(); }
    else if (v === "assignments") { loadAssignments(); }
    else if (v === "exams") { loadExamsView(); }
    else if (v === "analysis") { loadAnalysisView(); }
  }

  /* ================= 概览 ================= */

  function loadHome() {
    return api("/academic/overview").then(function (j) {
      var d = (j && j.data) || {};
      if (d.term) { state.term = d.term; }
      $("kpiClasses").textContent = fmtNum(d.classes);
      $("kpiAssignments").textContent = fmtNum(d.assignments);
      $("kpiExams").textContent = fmtNum(d.plans_this_term);

      var latest = d.latest_plan || null;
      if (latest && latest.id) {
        ensureDetail(latest.id).then(function (plan) {
          var pg = (plan && plan.progress) || {};
          $("kpiProgress").textContent = num(pg.percent) + "%";
          $("kpiProgressNote").textContent =
            "已录 " + num(pg.entered) + " / 应录 " + num(pg.expected) + "（" + (plan.name || latest.name || "") + "）";
        }).catch(function () {
          $("kpiProgress").textContent = "—";
          $("kpiProgressNote").textContent = latest.name || "尚无考试计划";
        });
      } else {
        $("kpiProgress").textContent = "—";
        $("kpiProgressNote").textContent = "尚无考试计划";
      }

      var term = state.term;
      if (!term) { renderHomeExams([]); return; }
      return api("/academic/exams?term=" + encodeURIComponent(term)).then(function (ej) {
        renderHomeExams(((ej && ej.data && ej.data.items) || []));
      });
    }).catch(errToast);
  }

  function renderHomeExams(items) {
    var body = $("homeExamBody");
    clear(body);
    (items || []).forEach(function (it) {
      var tr = document.createElement("tr");
      tr.appendChild(tdText(it.name || "—"));
      tr.appendChild(tdText(fmtDate(it.exam_date), "mono"));
      tr.appendChild(tdText(it.term || "—", "mono"));
      tr.appendChild(tdText(fmtNum(it.subject_count), "mono"));
      tr.appendChild(tdText(fmtNum(it.class_count), "mono"));
      var td = document.createElement("td");
      td.appendChild(h("span", "badge " + (STATUS_CLASS[it.status] || ""),
        it.status_label || STATUS_LABEL[it.status] || it.status || "—"));
      tr.appendChild(td);
      body.appendChild(tr);
    });
    $("homeExamCount").textContent = (items || []).length + " 场";
    $("homeExamEmpty").hidden = (items || []).length > 0;
  }

  /* ================= 课程表 ================= */

  function ttKey(wd, pd) { return wd + "|" + pd; }

  function cellNode(wd, pd) {
    var gridEl = $("ttGrid");
    if (!gridEl) { return null; }
    return gridEl.querySelector('.tt-cell[data-wd="' + wd + '"][data-pd="' + pd + '"]');
  }

  function snapshot(grid) {
    var out = {};
    Object.keys(grid || {}).forEach(function (k) {
      var c = grid[k];
      if (!c || !c.subject) { return; }
      out[k] = [c.subject, c.teacher_user_id || "", c.room || ""].join("\u0001");
    });
    return out;
  }

  function changedRows() {
    var tt = state.tt;
    var now = snapshot(tt.grid);
    var keys = {};
    Object.keys(tt.base || {}).forEach(function (k) { keys[k] = 1; });
    Object.keys(now).forEach(function (k) { keys[k] = 1; });
    var rows = [];
    Object.keys(keys).forEach(function (k) {
      if ((tt.base[k] || "") === (now[k] || "")) { return; }
      var parts = k.split("|");
      var cell = tt.grid[k] || {};
      rows.push({
        weekday: Number(parts[0]),
        period: Number(parts[1]),
        subject: cell.subject || "",
        teacher_user_id: cell.teacher_user_id || "",
        room: cell.room || ""
      });
    });
    return rows;
  }

  function loadTimetable() {
    var tt = state.tt;
    return loadDict().then(function () {
      var sel = $("ttClass");
      fillSelect(sel, classOptions(), "");
      var cid = tt.classId || ((classOptions()[0] || {}).v || "");
      if (!cid) {
        $("ttEmpty").hidden = false;
        $("ttEmpty").textContent = "暂无在用班级，请先在管理台维护班级";
        $("ttGrid").style.display = "none";
        $("ttBadge").textContent = "—";
        return null;
      }
      if (tt.loadedKey && tt.loadedKey === cid + "|" + tt.term) {
        sel.value = tt.classId;
        $("ttTerm").value = tt.term;
        renderTimetable();
        return null;
      }
      sel.value = cid;
      return fetchTimetable(cid, tt.term);
    }).catch(errToast);
  }

  var FALLBACK_WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

  function fetchTimetable(classId, term) {
    var tt = state.tt;
    var q = "/academic/timetable?class_id=" + encodeURIComponent(classId) +
      (term ? "&term=" + encodeURIComponent(term) : "");
    return api(q).then(function (j) {
      var d = (j && j.data) || {};
      tt.classId = d.class_id || classId;
      tt.term = d.term || term || "";
      tt.terms = d.terms || (tt.term ? [tt.term] : []);
      tt.weekdays = d.weekdays || FALLBACK_WEEKDAYS;
      tt.periods = d.periods || [];
      tt.periodKinds = d.period_kinds || [];

      fillSelect($("ttTerm"), tt.terms.map(function (t) { return { v: t, t: t }; }), null);
      $("ttTerm").value = tt.term;
      $("ttClass").value = tt.classId;

      var grid = {};
      (d.slots || []).forEach(function (s) {
        if (!s || !s.weekday || !s.period) { return; }
        grid[ttKey(s.weekday, s.period)] = {
          subject: s.subject || "",
          teacher_user_id: s.teacher_user_id || "",
          teacher_name: s.teacher_name || "",
          room: s.room || ""
        };
      });
      tt.grid = grid;
      tt.base = snapshot(grid);
      tt.editing = null;
      tt.loadedKey = tt.classId + "|" + tt.term;
      detachEditorEvents();
      renderTimetable();
      loadCourseConfigs(tt.classId).then(function () { renderPool(); });
      renderPool(); /* 先渲染一次，再等 courseConfigs 异步加载完后刷新 */
    });
  }

  function teachingPeriods(list) {
    return (list || []).filter(function (p) {
      return !!p && !(p.is_teaching === false || p.is_teaching === 0);
    });
  }

  function renderTimetable() {
    var tt = state.tt;
    var gridEl = $("ttGrid");
    clear(gridEl);
    var periods = teachingPeriods(tt.periods);
    var weekdays = tt.weekdays || [];

    if (!periods.length) {
      renderTtPeriodsEmpty(gridEl);
      return;
    }
    gridEl.style.display = "grid";
    $("ttEmpty").hidden = true;
    $("ttSave").disabled = false;
    /* 列宽：节次列 72px，星期列 ~minmax(96px, 1fr) 足够 7 天紧凑排布 */
    gridEl.style.gridTemplateColumns = "72px repeat(" + weekdays.length + ",minmax(96px,1fr))";
    gridEl.style.minWidth = (72 + weekdays.length * 96) + "px";

    gridEl.appendChild(h("div", "tt-corner", "节次"));

    weekdays.forEach(function (w) {
      gridEl.appendChild(h("div", "tt-head", w));
    });

    periods.forEach(function (p) {
      var side = h("div", "tt-side");
      side.appendChild(h("b", null, p.label || ("第" + p.period + "节")));
      var start = String(p.start || "");
      var end = String(p.end || "");
      var time = start + (end ? "–" + end : "");
      if (time) { side.appendChild(h("small", null, time)); }
      if (p.kind && p.kind !== "class") {
        var kl = p.kind_label || kindLabel(p.kind, tt.periodKinds);
        if (kl) { side.appendChild(h("span", "badge kind", kl)); }
      }
      gridEl.appendChild(side);

      weekdays.forEach(function (w, idx) {
        var weekday = idx + 1;
        var cell = h("div", "tt-cell");
        cell.setAttribute("data-wd", weekday);
        cell.setAttribute("data-pd", p.period);
        cell.setAttribute("tabindex", "0");
        cell.setAttribute("role", "button");
        paintCell(cell, weekday, p.period);
        gridEl.appendChild(cell);
      });
    });

    updateTtMeta();
  }

  function paintCell(cell, wd, pd) {
    if (!cell) { return; }
    var tt = state.tt;
    clear(cell);
    var editing = !!(tt.editing && tt.editing.wd === wd && tt.editing.pd === pd);
    var weekLabel = (tt.weekdays[wd - 1] || ("周" + wd));
    if (editing) {
      cell.className = "tt-cell is-editing";
      cell.setAttribute("aria-label", weekLabel + " 第" + pd + "节 编辑中");
      buildEditor(cell, wd, pd);
      return;
    }
    var item = tt.grid[ttKey(wd, pd)];
    if (!item || !item.subject) {
      cell.className = "tt-cell is-empty";
      cell.appendChild(h("span", "tt-plus", "+ 排课"));
      cell.setAttribute("aria-label", weekLabel + " 第" + pd + "节 未排课");
      return;
    }
    cell.className = "tt-cell";
    /* 用可拖拽卡片包裹已排课程 —— 拖回右侧面板即可取消排课 */
    var tname = item.teacher_name || teacherName(item.teacher_user_id);
    var dragCard = document.createElement("div");
    dragCard.className = "tt-card from-grid";
    dragCard.setAttribute("draggable", "true");
    /* data-drag 格式：grid|wd|pd|subject|teacher_user_id|room —— 来源标记为 grid 表示已排入 */
    dragCard.setAttribute("data-drag", [
      "grid", wd, pd, item.subject || "",
      item.teacher_user_id || "", item.room || ""
    ].join("|"));
    dragCard.setAttribute("aria-label",
      weekLabel + " 第" + pd + "节 " + item.subject +
      (tname ? " " + tname : "") + (item.room ? " " + item.room : ""));
    var subEl = document.createElement("div"); subEl.className = "tt-card-sub"; subEl.textContent = item.subject;
    dragCard.appendChild(subEl);
    if (tname || item.room) {
      var meta = document.createElement("div"); meta.className = "tt-card-meta";
      if (tname) {
        var tea = document.createElement("span"); tea.textContent = tname; meta.appendChild(tea);
      }
      if (item.room) {
        var rm = document.createElement("span"); rm.textContent = "· " + item.room; meta.appendChild(rm);
      }
      dragCard.appendChild(meta);
    }
    cell.appendChild(dragCard);
    cell.setAttribute("aria-label",
      weekLabel + " 第" + pd + "节 " + item.subject +
      (tname ? " " + tname : "") + (item.room ? " " + item.room : ""));
  }

  function buildEditor(cell, wd, pd) {
    var item = state.tt.grid[ttKey(wd, pd)] || {};
    var box = h("div", "tt-edit");

    var subIn = document.createElement("input");
    subIn.type = "text";
    subIn.className = "tt-in-subject";
    subIn.setAttribute("list", "subjectList");
    subIn.setAttribute("maxlength", "20");
    subIn.setAttribute("placeholder", "科目");
    subIn.value = item.subject || "";

    var teaIn = document.createElement("input");
    teaIn.type = "text";
    teaIn.className = "tt-in-teacher";
    teaIn.setAttribute("maxlength", "20");
    teaIn.setAttribute("placeholder", "教师（可联想/自定义）");
    /* 优先显示老师名，没有就显示 teacher_user_id（可能是手工录入的名字） */
    teaIn.value = item.teacher_name || item.teacher_user_id || "";
    createAutocomplete(teaIn, function () {
      return (state.teachers || []).map(function (t) { return t.name || t.user_id || ""; }).filter(Boolean);
    }, { emptyText: "无匹配教师", minChars: 1 });

    var roomIn = document.createElement("input");
    roomIn.type = "text";
    roomIn.className = "tt-in-room";
    roomIn.setAttribute("maxlength", "10");
    roomIn.setAttribute("placeholder", "教室");
    roomIn.value = item.room || "";

    /* 教室联想 —— 先绑，让 AC 的 keydown 早于 Enter-to-commit */
    createAutocomplete(roomIn, function () { return state.rooms || []; },
      { emptyText: "无匹配教室", minChars: 1 });

    var acts = h("div", "tt-edit-actions");
    var okBtn = h("button", "btn sm primary", "确定");
    okBtn.type = "button";
    var delBtn = h("button", "btn sm danger", "清除");
    delBtn.type = "button";

    okBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      commitEditor();
    });
    delBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      applyCell(wd, pd, "", "", "");
      closeEditor();
    });
    [subIn, teaIn, roomIn].forEach(function (inp) {
      inp.addEventListener("keydown", function (e) {
        /* AC 已 preventDefault 时（用户选了候选项）不要自动 commit */
        if (e.key === "Enter" && !e.defaultPrevented) {
          e.preventDefault(); commitEditor();
        }
      });
    });

    /* 智能回填：科目变更时，若当前班级已配置过该科目，自动回填教师与教室 */
    subIn.addEventListener("blur", function () {
      suggestFromConfig(subIn, teaIn, roomIn, item);
    });
    subIn.addEventListener("change", function () {
      suggestFromConfig(subIn, teaIn, roomIn, item);
    });

    acts.appendChild(okBtn);
    acts.appendChild(delBtn);
    box.appendChild(subIn);
    box.appendChild(teaIn);
    box.appendChild(roomIn);
    box.appendChild(acts);
    cell.appendChild(box);
  }

  function applyCell(wd, pd, subject, teacherUserId, room) {
    var tt = state.tt;
    var key = ttKey(wd, pd);
    if (!subject) {
      delete tt.grid[key];
    } else {
      tt.grid[key] = {
        subject: subject,
        teacher_user_id: teacherUserId || "",
        teacher_name: teacherUserId ? teacherName(teacherUserId) : "",
        room: room || ""
      };
    }
    paintCell(cellNode(wd, pd), wd, pd);
    updateTtMeta();
  }

  function updateTtMeta() {
    var tt = state.tt;
    var periodCount = teachingPeriods(tt.periods).length;
    var total = (tt.weekdays || []).length * periodCount;
    var filled = Object.keys(tt.grid || {}).filter(function (k) {
      return tt.grid[k] && tt.grid[k].subject;
    }).length;
    $("ttBadge").textContent = "已排 " + filled + " / " + total + " 格";
    tt.dirty = changedRows().length > 0;
    $("ttSave").classList.toggle("dirty", tt.dirty);
    $("ttClear").disabled = filled === 0;
    $("ttHint").textContent = tt.dirty
      ? "有未保存的排课改动，请点「保存课程表」"
      : "点击格位开始排课 · Enter 进入编辑 · Esc 取消当前编辑";
  }

  function onDocMouseDown(ev) {
    var tt = state.tt;
    if (!tt.editing) { return; }
    var cell = cellNode(tt.editing.wd, tt.editing.pd);
    if (cell && cell.contains(ev.target)) { return; }
    commitEditor();
  }

  function onDocKeyDown(ev) {
    if (ev.key === "Escape" && state.tt.editing) {
      ev.preventDefault();
      closeEditor();
    }
  }

  function detachEditorEvents() {
    document.removeEventListener("mousedown", onDocMouseDown, true);
    document.removeEventListener("keydown", onDocKeyDown, true);
  }

  function openEditor(wd, pd) {
    var tt = state.tt;
    if (tt.editing) {
      if (tt.editing.wd === wd && tt.editing.pd === pd) { return; }
      if (!commitEditor()) { return; }
    }
    tt.editing = { wd: wd, pd: pd };
    var cell = cellNode(wd, pd);
    if (!cell) { tt.editing = null; return; }
    paintCell(cell, wd, pd);
    document.addEventListener("mousedown", onDocMouseDown, true);
    document.addEventListener("keydown", onDocKeyDown, true);
    var inp = cell.querySelector(".tt-in-subject");
    if (inp) { inp.focus(); inp.select(); }
  }

  function commitEditor() {
    var tt = state.tt;
    if (!tt.editing) { return true; }
    var wd = tt.editing.wd, pd = tt.editing.pd;
    var cell = cellNode(wd, pd);
    var subIn = cell && cell.querySelector(".tt-in-subject");
    if (!cell || !subIn) { closeEditor(); return true; }
    var subject = String(subIn.value || "").trim();
    if (subject.length > 20) {
      toast("科目名称不能超过 20 字", "err");
      subIn.classList.add("invalid");
      return false;
    }
    var teaIn = cell.querySelector(".tt-in-teacher");
    var roomIn = cell.querySelector(".tt-in-room");
    var teaName = String(teaIn ? teaIn.value : "").trim();
    var uid = _resolveTeacherSaveValue(teaName);
    var room = String(roomIn ? roomIn.value : "").trim();
    applyCell(wd, pd, subject, uid, room);
    closeEditor();
    return true;
  }

  /** 前端保存前的教师名 → teacher_user_id 解析
   *  如果显示名在 state.teachers 里能匹配到 → 返回 user_id；
   *  否则返回原始显示名（后端 teacher_name() 会把它当 manual 名字存）。*/
  function _resolveTeacherSaveValue(displayName) {
    var n = String(displayName || "").trim();
    if (!n) return "";
    var ts = state.teachers || [];
    for (var i = 0; i < ts.length; i++) {
      if (ts[i].user_id === n) return n;      /* 已经是 user_id，直接存 */
      if (ts[i].name === n && ts[i].user_id) return ts[i].user_id; /* name → user_id */
    }
    return n; /* manual 名字 —— 后端 fallback 会原样显示 */
  }

  function closeEditor() {
    var tt = state.tt;
    var old = tt.editing;
    tt.editing = null;
    detachEditorEvents();
    if (old) { paintCell(cellNode(old.wd, old.pd), old.wd, old.pd); }
    updateTtMeta();
  }

  function changeTtScope(classId, term) {
    var tt = state.tt;
    if (tt.dirty) {
      return openConfirm({
        title: "有未保存的排课改动",
        text: "切换班级或学期会丢弃未保存的排课改动，是否继续？",
        okText: "继续切换"
      }).then(function (ok) {
        if (!ok) {
          $("ttClass").value = tt.classId;
          $("ttTerm").value = tt.term;
          return null;
        }
        tt.dirty = false;
        return fetchTimetable(classId, term).catch(errToast);
      });
    }
    return fetchTimetable(classId, term).catch(errToast);
  }

  function saveTimetable() {
    var tt = state.tt;
    if (tt.editing && !commitEditor()) { return; }
    if (!tt.classId || !tt.term) { toast("请先选择班级与学期", "err"); return; }
    var rows = changedRows();
    if (!rows.length) { toast("课程表没有变化"); return; }
    var btn = $("ttSave");
    btn.disabled = true;
    apiJson("/academic/timetable/save", "POST",
      { class_id: tt.classId, term: tt.term, rows: rows }).then(function (j) {
      var d = (j && j.data) || {};
      var msg = "已保存 " + num(d.saved) + " 格";
      if (num(d.removed)) { msg += "，清除 " + num(d.removed) + " 格"; }
      toast(msg, "ok");
      tt.base = snapshot(tt.grid);
      btn.disabled = false;
      updateTtMeta();
    }).catch(function (e) {
      btn.disabled = false;
      errToast(e);
    });
  }

  function clearTimetable() {
    var tt = state.tt;
    if (!tt.classId || !tt.term) { toast("请先选择班级与学期", "err"); return; }
    openConfirm({
      title: "清空课程表",
      text: "将清空「" + classLabel(tt.classId) + " · " + tt.term + "」的全部排课记录，操作不可撤销。",
      okText: "清空"
    }).then(function (ok) {
      if (!ok) { return null; }
      var btn = $("ttClear");
      btn.disabled = true;
      return apiJson("/academic/timetable/clear", "POST",
        { class_id: tt.classId, term: tt.term }).then(function (j) {
        var d = (j && j.data) || {};
        toast("已清空 " + num(d.removed) + " 格", "ok");
        tt.grid = {};
        tt.base = {};
        tt.editing = null;
        detachEditorEvents();
        renderTimetable();
      }).catch(function (e) {
        btn.disabled = false;
        errToast(e);
      });
    });
  }

  /* ================= 课程资源面板（右侧可拖拽卡片） ================= */

  /** 渲染右侧课程资源面板，数据源 = 当前班级 courseConfigs */
  function renderPool() {
    var tt = state.tt;
    var list = $("ttPoolList");
    var count = $("ttPoolCount");
    var empty = $("ttPoolEmpty");
    if (!list) { return; }
    if (!tt.classId) {
      list.innerHTML = '<p class="tt-pool-empty">请先选择班级</p>';
      count.textContent = "0 门";
      return;
    }
    var configs = tt.courseConfigs || {};
    var subs = Object.keys(configs);
    subs.sort(function (a, b) { return String(a).localeCompare(String(b), "zh-Hans-CN"); });
    count.textContent = subs.length + " 门";

    if (!subs.length) {
      list.innerHTML =
        '<p class="tt-pool-empty">请先点工具栏的「课程配置」<br>为当前班级配置科目</p>';
      return;
    }
    clear(list);
    subs.forEach(function (sub) {
      var cfg = configs[sub] || {};
      list.appendChild(buildPoolCard(cfg));
    });
  }

  /** 构建单个课程资源卡片 */
  function buildPoolCard(cfg) {
    var sub = String(cfg.subject || "");
    var tname = _teacherNameFromUid(cfg.teacher_user_id || "");
    var room = String(cfg.room || "");
    var card = document.createElement("div");
    card.className = "tt-card";
    card.setAttribute("draggable", "true");
    /* data-drag 格式：pool|subject|teacher_user_id|room —— 来源标记为 pool 表示资源池 */
    card.setAttribute("data-drag", [
      "pool", sub, cfg.teacher_user_id || "", room
    ].join("|"));
    card.title = sub + (tname ? " · " + tname : "") + (room ? " · " + room : "");

    var subEl = document.createElement("div"); subEl.className = "tt-card-sub"; subEl.textContent = sub;
    card.appendChild(subEl);

    if (tname || room) {
      var meta = document.createElement("div");
      meta.className = "tt-card-meta" + (tname ? " has-teacher" : "");
      if (tname) {
        var tea = document.createElement("span"); tea.textContent = tname; meta.appendChild(tea);
      }
      if (room) {
        var rm = document.createElement("span"); rm.textContent = "· " + room; meta.appendChild(rm);
      }
      card.appendChild(meta);
    }
    return card;
  }

  /** 解析 data-drag 字符串为结构化对象
   *  格式约定：
   *    grid 来源: grid|wd|pd|subject|teacher_user_id|room     6 段
   *    pool 来源: pool|subject|teacher_user_id|room            4 段
   *  必须按 source 动态取下标，避免 pool 段数错位
   */
  function parseDragToken(token) {
    if (!token) { return null; }
    var parts = String(token).split("|");
    var src = parts[0] || "";
    var out = { source: src, wd: 0, pd: 0, subject: "", teacher_user_id: "", room: "" };
    if (src === "grid") {
      out.wd = Number(parts[1]) || 0;
      out.pd = Number(parts[2]) || 0;
      out.subject = parts[3] || "";
      out.teacher_user_id = parts[4] || "";
      out.room = parts[5] || "";
    } else if (src === "pool") {
      out.subject = parts[1] || "";
      out.teacher_user_id = parts[2] || "";
      out.room = parts[3] || "";
    }
    if (!out.subject) { return null; }
    return out;
  }

  /** 边界校验：检查拖拽到的目标格子是否有冲突（同一课程已在该时段） */
  function checkConflict(targetWd, targetPd, dragInfo) {
    var tt = state.tt;
    var key = ttKey(targetWd, targetPd);
    var existing = tt.grid[key];
    if (!existing || !existing.subject) { return false; }
    /* 如果拖的是 pool 资源池的卡片，同目标格已有任何课程都是冲突 */
    if (dragInfo.source === "pool") { return true; }
    /* 如果拖的是 grid 里的卡片，移动到自身不算冲突 */
    if (dragInfo.source === "grid" && dragInfo.wd === targetWd && dragInfo.pd === targetPd) {
      return false;
    }
    /* grid 来源：目标格已有其他课程 = 冲突（会覆盖，让用户确认） */
    return true;
  }

  /** 统一的放置处理：将课程排入格子 / 从格子移除 */
  function handleDropOnCell(wd, pd, dragInfo) {
    var tt = state.tt;
    /* 冲突检查 */
    if (checkConflict(wd, pd, dragInfo)) {
      /* 目标格已被占用 —— 让用户确认是否覆盖 */
      var existKey = ttKey(wd, pd);
      var exist = tt.grid[existKey] || {};
      var existSub = exist.subject || "其他课程";
      openConfirm({
        title: "该时段已有课程",
        text: "「" + (tt.weekdays[wd - 1] || ("周" + wd)) + " 第" + pd + "节」已排「" +
          existSub + "」。拖入的「" + dragInfo.subject + "」将覆盖原课程，是否继续？",
        okText: "覆盖"
      }).then(function (ok) {
        if (!ok) { return; }
        commitDropOnCell(wd, pd, dragInfo);
      });
      return;
    }
    commitDropOnCell(wd, pd, dragInfo);
  }

  function commitDropOnCell(wd, pd, dragInfo) {
    var tt = state.tt;
    /* 如果是 grid 来源（从另一个格子拖来），先清除原位置 */
    if (dragInfo.source === "grid" && (dragInfo.wd !== wd || dragInfo.pd !== pd)) {
      applyCell(dragInfo.wd, dragInfo.pd, "", "", "");
    }
    /* 写入目标格子 */
    applyCell(wd, pd, dragInfo.subject, dragInfo.teacher_user_id, dragInfo.room);
    renderPool();  /* 已排的课程如果在资源池里仍显示，但状态同步 */
  }

  /** 拖到资源面板（data-pool-drop）= 取消分配 */
  function handleDropOnPool(dragInfo) {
    var tt = state.tt;
    if (dragInfo.source === "grid") {
      /* 从课程表拖回资源池 = 从课程表移除 */
      applyCell(dragInfo.wd, dragInfo.pd, "", "", "");
      toast("已从课程表移除「" + dragInfo.subject + "」", "ok");
    } else if (dragInfo.source === "pool") {
      /* 资源池内部拖拽 —— 忽略（不做重排） */
    }
  }

  /* ================= 课程表拖拽事件（全局监听，一次绑定） ================= */

  var _ttDragBound = false;
  function bindTtDragEvents() {
    if (_ttDragBound) { return; }
    _ttDragBound = true;

    document.addEventListener("dragstart", function (e) {
      var card = e.target.closest("[data-drag]");
      if (!card) { return; }
      var token = card.getAttribute("data-drag");
      var info = parseDragToken(token);
      if (!info) { return; }
      e.dataTransfer.setData("text/plain", token);
      e.dataTransfer.effectAllowed = "move";
      card.classList.add("dragging");
      document.body.classList.add("is-dragging");
    });

    document.addEventListener("dragend", function (e) {
      var card = e.target.closest("[data-drag]");
      if (card) { card.classList.remove("dragging"); }
      document.body.classList.remove("is-dragging");
      /* 清理所有 drop-on / drop-conflict 高亮 */
      document.querySelectorAll(".drop-on").forEach(function (el) { el.classList.remove("drop-on"); });
      document.querySelectorAll(".drop-conflict").forEach(function (el) { el.classList.remove("drop-conflict"); });
    });

    document.addEventListener("dragover", function (e) {
      var cell = e.target.closest(".tt-cell");
      var pool = e.target.closest("[data-pool-drop]");
      var zone = cell || pool;
      if (!zone) { return; }
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      zone.classList.add("drop-on");
      /* 边缘自动滚动 */
      if (cell) {
        dragEdgeScrollGrid(cell, e.clientY);
      } else if (pool) {
        dragEdgeScrollPool(pool, e.clientY);
      }
      /* 实时冲突高亮 */
      if (cell) {
        var token = e.dataTransfer.getData("text/plain");
        if (token) {
          var info = parseDragToken(token);
          cell.classList.toggle("drop-conflict",
            checkConflict(Number(cell.getAttribute("data-wd")), Number(cell.getAttribute("data-pd")), info));
        }
      }
    });

    document.addEventListener("dragleave", function (e) {
      var zone = e.target.closest(".tt-cell,[data-pool-drop]");
      if (zone) {
        zone.classList.remove("drop-on");
        zone.classList.remove("drop-conflict");
      }
    });

    document.addEventListener("drop", function (e) {
      var zone = e.target.closest(".tt-cell,[data-pool-drop]");
      if (!zone) { return; }
      e.preventDefault();
      zone.classList.remove("drop-on");
      zone.classList.remove("drop-conflict");
      var token = e.dataTransfer.getData("text/plain");
      if (!token) { return; }
      var info = parseDragToken(token);
      if (!info) { return; }
      if (zone.hasAttribute("data-pool-drop")) {
        handleDropOnPool(info);
      } else {
        handleDropOnCell(Number(zone.getAttribute("data-wd")), Number(zone.getAttribute("data-pd")), info);
      }
    });

    /* 课程表网格边缘自动滚动 */
    function dragEdgeScrollGrid(cell, y) {
      var wrap = document.querySelector(".tt-wrap");
      if (!wrap) { return; }
      var box = wrap.getBoundingClientRect();
      var edge = 60, step = 18;
      if (y > box.bottom - edge) { wrap.scrollTop += step; }
      else if (y < box.top + edge) { wrap.scrollTop -= step; }
    }
    function dragEdgeScrollPool(pool, y) {
      var list = pool.querySelector(".tt-pool-list");
      if (!list) { return; }
      var box = list.getBoundingClientRect();
      var edge = 60, step = 14;
      if (y > box.bottom - edge) { list.scrollTop += step; }
      else if (y < box.top + edge) { list.scrollTop -= step; }
    }
  }

  /* ================= 班级课程配置 ================= */

  function loadCourseConfigs(classId) {
    var tt = state.tt;
    if (!classId) { tt.courseConfigs = {}; tt.courseLoaded = false; tt.courseForClass = ""; return Promise.resolve({}); }
    tt.courseConfigs = {};
    tt.courseLoaded = false;
    tt.courseForClass = classId;
    return api("/academic/course-configs?class_id=" + encodeURIComponent(classId)).then(function (j) {
      var items = ((j && j.data && j.data.items) || []);
      var map = {};
      items.forEach(function (c) { map[String(c.subject)] = c; });
      tt.courseConfigs = map;
      tt.courseLoaded = true;
      fillSubjectList();  /* 让 datalist 吸收当前班已配置的课程 */
      return map;
    }).catch(function () { tt.courseLoaded = true; return {}; });
  }

  function suggestFromConfig(subIn, teaIn, roomIn, existing) {
    var tt = state.tt;
    var subject = String(subIn.value || "").trim();
    if (!subject) { return; }
    var cfg = tt.courseConfigs[String(subject)];
    if (!cfg) { return; }
    /* 如果当前格位已填了老师或教室，说明用户可能已有输入，只在全空或值与之前一致时才回填 */
    var existingName = String((existing && (existing.teacher_name || existing.teacher_user_id)) || "").trim();
    var existingRoom = String((existing && existing.room) || "").trim();
    var cfgName = _teacherNameFromUid(cfg.teacher_user_id);
    var cfgRoom = String(cfg.room || "");

    /* 教师回填：如果用户没填教师（值为空或等于 existing 的值），且配置有值 */
    if (!teaIn.value || String(teaIn.value).trim() === existingName) {
      if (cfgName) { teaIn.value = cfgName; }
    }
    /* 教室回填：如果用户没填教室，且配置有值 */
    if (!String(roomIn.value || "").trim() || String(roomIn.value || "").trim() === existingRoom) {
      if (cfgRoom) { roomIn.value = cfgRoom; }
    }
  }

  /** teacher_user_id → 显示名字（优先 state.teachers 反查，查不到当 manual 名字） */
  function _teacherNameFromUid(uid) {
    var u = String(uid || "").trim();
    if (!u) return "";
    var ts = state.teachers || [];
    for (var i = 0; i < ts.length; i++) {
      if (ts[i].user_id === u && ts[i].name) return ts[i].name;
    }
    /* 可能本身就是 manual 名字（比如老师外聘），直接显示 */
    return u;
  }

  function courseCfgTeacherOptions() {
    var items = [{ v: "", t: "未指定教师" }];
    (state.teachers || []).forEach(function (t) {
      items.push({ v: t.user_id, t: t.name || t.user_id });
    });
    return items;
  }

  function openCourseCfgModal() {
    if (state.tt.editing) { closeEditor(); }
    var cid = state.tt.classId;
    if (!cid) { toast("请先选择班级", "err"); return; }
    $("courseCfgTitle").textContent = "课程配置 · " + classLabel(cid);
    $("courseCfgModal").hidden = false;
    var rowsEl = $("courseCfgRows");
    clear(rowsEl);

    /* 确保当前班级的配置已加载（换班级必须重新拉） */
    if (state.tt.courseForClass !== cid || !state.tt.courseLoaded) {
      loadCourseConfigs(cid);
    }

    var items = [];
    Object.keys(state.tt.courseConfigs || {}).forEach(function (sub) {
      items.push(state.tt.courseConfigs[sub]);
    });
    items.sort(function (a, b) {
      return String(a.subject).localeCompare(String(b.subject), "zh-Hans-CN");
    });
    if (!items.length) { items.push({ subject: "", teacher_user_id: "", room: "" }); }

    items.forEach(function (cfg) { rowsEl.appendChild(courseCfgRowNode(cfg)); });
  }

  function courseCfgRowNode(cfg) {
    cfg = cfg || {};
    var tr = document.createElement("tr");

    /* # */
    tr.appendChild(h("td", "p-idx", String($("courseCfgRows").children.length + 1)));

    /* 科目 */
    var subTd = h("td", "cfg-sub");
    var subIn = document.createElement("input");
    subIn.type = "text";
    subIn.setAttribute("list", "subjectList");
    subIn.setAttribute("maxlength", "20");
    subIn.setAttribute("placeholder", "如 语文");
    subIn.value = cfg.subject || "";
    subTd.appendChild(subIn);
    tr.appendChild(subTd);

    /* 教师 */
    var teachTd = h("td", "cfg-teach");
    var teachIn = document.createElement("input");
    teachIn.type = "text";
    teachIn.setAttribute("maxlength", "20");
    teachIn.setAttribute("placeholder", "教师（可联想/自定义）");
    teachIn.value = _teacherNameFromUid(cfg.teacher_user_id || "");
    createAutocomplete(teachIn, function () {
      return (state.teachers || []).map(function (t) { return t.name || t.user_id || ""; }).filter(Boolean);
    }, { emptyText: "无匹配教师", minChars: 1 });
    teachTd.appendChild(teachIn);
    tr.appendChild(teachTd);

    /* 教室 */
    var roomTd = h("td", "cfg-room");
    var roomIn = document.createElement("input");
    roomIn.type = "text";
    roomIn.setAttribute("maxlength", "20");
    roomIn.setAttribute("placeholder", "如 1-307（可联想输入）");
    roomIn.value = cfg.room || "";
    createAutocomplete(roomIn, function () { return state.rooms || []; },
      { emptyText: "无匹配教室", minChars: 1 });
    roomTd.appendChild(roomIn);
    tr.appendChild(roomTd);

    /* 操作 */
    var actTd = h("td", "cfg-acts");
    var del = h("button", "btn xs ghost", "✕");
    del.type = "button";
    del.title = "删除此行";
    del.addEventListener("click", function () {
      var rows = $("courseCfgRows").querySelectorAll("tr");
      if (rows.length <= 1) {
        subIn.value = ""; teachIn.value = ""; roomIn.value = "";
        return;
      }
      tr.parentNode.removeChild(tr);
      /* 重排行号 */
      [].slice.call($("courseCfgRows").querySelectorAll("tr")).forEach(function (r, i) {
        var idx = r.querySelector(".p-idx");
        if (idx) { idx.textContent = String(i + 1); }
      });
    });
    actTd.appendChild(del);
    tr.appendChild(actTd);

    return tr;
  }

  function closeCourseCfgModal() { $("courseCfgModal").hidden = true; }

  function addCourseCfgRow() {
    $("courseCfgRows").appendChild(courseCfgRowNode({}));
  }

  function collectCourseCfgRows() {
    var bad = false;
    var rows = [];
    var seen = {};
    [].forEach.call($("courseCfgRows").querySelectorAll("tr"), function (tr) {
      var subIn = tr.querySelector(".cfg-sub input");
      var teachIn = tr.querySelector(".cfg-teach input");
      var roomIn = tr.querySelector(".cfg-room input");
      if (!subIn) { return; }
      var sub = String(subIn.value || "").trim();
      subIn.classList.remove("invalid");
      if (!sub) {
        bad = true;
        return; /* 空行跳过，不算错误 */
      }
      if (seen[sub]) { subIn.classList.add("invalid"); bad = true; return; }
      seen[sub] = 1;
      rows.push({
        subject: sub,
        teacher_user_id: _resolveTeacherSaveValue(teachIn ? teachIn.value : ""),
        room: roomIn ? String(roomIn.value || "").trim() : ""
      });
    });
    return { rows: rows, bad: bad };
  }

  function saveCourseConfigs() {
    var cid = state.tt.classId;
    if (!cid) { toast("请先选择班级", "err"); return; }
    var got = collectCourseCfgRows();
    if (got.bad) { toast("请检查科目是否重复或留空", "err"); return; }
    var btn = $("courseCfgSave");
    btn.disabled = true;
    apiJson("/academic/course-configs/save", "POST",
      { class_id: cid, rows: got.rows }).then(function (j) {
      var d = (j && j.data) || {};
      toast("已保存 " + num(d.saved) + " 项科目配置", "ok");
      btn.disabled = false;
      closeCourseCfgModal();
      loadCourseConfigs(cid).then(function () { renderPool(); });
    }).catch(function (e) {
      btn.disabled = false;
      errToast(e);
    });
  }

  /* ================= 专业课程配置 ================= */

  function loadMajorProfile() {
    var tt = state.tt;
    tt.majorCourses = {};
    tt.majorLoaded = false;
    return api("/academic/major/profile").then(function (j) {
      var d = (j && j.data) || {};
      tt.majorCourses = d;
      tt.majorLoaded = true;
      return d;
    }).catch(function () { tt.majorLoaded = true; return null; });
  }

  function openMajorCfgModal() {
    $("majorCfgModal").hidden = false;
    $("majorCats").innerHTML = "";
    $("majorSubsList").innerHTML =
      '<p class="hint">加载中...</p>';
    $("majorCatLabel").textContent = "选择左侧分类";
    var input = $("majorNewSubject");
    input.value = ""; input.disabled = true;
    $("majorAddSubject").disabled = true;
    if (!state.tt.majorLoaded) {
      loadMajorProfile().then(renderMajorCats);
    } else {
      renderMajorCats(state.tt.majorCourses);
    }
  }

  function closeMajorCfgModal() { $("majorCfgModal").hidden = true; }

  function renderMajorCats(profile) {
    profile = profile || state.tt.majorCourses || {};
    var cats = profile.categories || [];
    var all_subs = profile.all_subjects || [];
    var catsEl = $("majorCats");
    clear(catsEl);
    if (!cats.length) {
      catsEl.innerHTML = '<p class="hint">暂无分类</p>';
      return;
    }
    cats.forEach(function (c) {
      var div = document.createElement("div");
      div.className = "major-cat";
      div.dataset.id = c.id;

      var label = document.createElement("span");
      label.className = "cat-label";
      label.textContent = c.name + " (" + (c.subjects ? c.subjects.length : 0) + ")";
      div.appendChild(label);

      var del = document.createElement("button");
      del.type = "button";
      del.className = "cat-del";
      del.title = "删除「" + c.name + "」及其下所有科目";
      del.textContent = "×";
      del.addEventListener("click", function (e) {
        e.stopPropagation();
        confirmRemoveCategory(c);
      });
      div.appendChild(del);

      div.addEventListener("click", function () {
        document.querySelectorAll(".major-cat.active")
          .forEach(function (x) { x.classList.remove("active"); });
        div.classList.add("active");
        renderMajorSubs(c);
      });
      catsEl.appendChild(div);
    });
    // 默认选中第一个
    var first = catsEl.querySelector(".major-cat");
    if (first) { first.classList.add("active"); renderMajorSubs(cats[0]); }
    // 同步更新 courseCfg 的 datalist（所有专业科目合集）
    syncSubjectListToDatalist(all_subs);
  }

  function confirmRemoveCategory(cat) {
    var cnt = cat.subjects ? cat.subjects.length : 0;
    var text = "确定删除专业分类「" + cat.name + "」吗？";
    if (cnt > 0) text += "\n该分类下 " + cnt + " 门课程会被一并删除";
    if (!window.confirm(text)) return;
    removeMajorCategory(cat);
  }

  function removeMajorCategory(cat) {
    apiJson("/academic/major/category/remove", "POST",
      { category_id: cat.id }).then(function (j) {
      var d = (j && j.data) || {};
      if (!d.removed) { toast("删除失败", "err"); return; }
      toast("已删除「" + cat.name + "」", "ok");
      refreshMajorSubjects().then(function (profile) {
        // 选第一个分类重新渲染右侧
        var cats = (profile && profile.categories) || [];
        if (cats.length) {
          renderMajorSubs(cats[0]);
          var first = document.querySelector(".major-cat[data-id='" + cats[0].id + "']");
          if (first) first.classList.add("active");
        } else {
          $("majorCatLabel").textContent = "暂无分类，请先添加";
          $("majorSubsList").innerHTML = '<p class="hint">请先添加一个专业分类</p>';
        }
      });
    }).catch(errToast);
  }

  function addMajorCategory() {
    var input = $("majorNewCat");
    var name = String(input.value || "").trim();
    if (!name) { toast("请输入专业名称", "err"); input.focus(); return; }
    var btn = $("majorAddCat");
    btn.disabled = true; input.disabled = true;
    apiJson("/academic/major/category/add", "POST", { name: name })
      .then(function (j) {
        var d = (j && j.data) || {};
        if (!d.category) { toast("添加失败", "err"); return; }
        toast("已添加「" + d.category.name + "」", "ok");
        input.value = "";
        refreshMajorSubjects().then(function (profile) {
          // 选中新添加的分类
          var cats = (profile && profile.categories) || [];
          var target = cats.find(function (c) { return c.id === d.category.id; });
          if (target) {
            renderMajorSubs(target);
            setTimeout(function () {
              var el = document.querySelector('.major-cat[data-id="' + target.id + '"]');
              document.querySelectorAll(".major-cat.active").forEach(function (x) { x.classList.remove("active"); });
              if (el) el.classList.add("active");
            }, 0);
          }
        });
      }).catch(errToast).then(function () {
        btn.disabled = false; input.disabled = false; input.focus();
      });
  }

  function renderMajorSubs(cat) {
    $("majorCatLabel").textContent = cat.name + " — 已有 " +
      (cat.subjects ? cat.subjects.length : 0) + " 门课程";
    var list = $("majorSubsList");
    clear(list);
    if (!cat.subjects || !cat.subjects.length) {
      list.innerHTML = '<p class="hint">暂无科目，请在下方添加</p>';
    } else {
      cat.subjects.forEach(function (s) {
        var row = document.createElement("div");
        row.className = "major-sub-item";
        row.innerHTML =
          '<span class="sub-name"></span>' +
          '<button type="button" class="sub-del" title="删除">×</button>';
        row.querySelector(".sub-name").textContent = s.subject;
        row.querySelector(".sub-del").addEventListener("click", function () {
          removeMajorSubject(s.id, cat);
        });
        list.appendChild(row);
      });
    }
    // 记住当前选中分类（给添加按钮用）
    $("majorAddSubject").dataset.catId = cat.id;
    $("majorAddSubject").dataset.catName = cat.name;
    $("majorNewSubject").disabled = false;
    $("majorAddSubject").disabled = false;
    $("majorNewSubject").focus();
  }

  function removeMajorSubject(id, cat) {
    apiJson("/academic/major/subject/remove", "POST", { subject_id: id })
      .then(function (j) {
        var d = (j && j.data) || {};
        if (!d.removed) { toast("删除失败", "err"); return; }
        toast("已删除", "ok");
        // 本地更新
        cat.subjects = (cat.subjects || []).filter(function (s) { return s.id !== id; });
        renderMajorSubs(cat);
        refreshMajorSubjects();
      }).catch(errToast);
  }

  function addMajorSubject() {
    var btn = $("majorAddSubject");
    var catId = btn.dataset.catId;
    var catName = btn.dataset.catName;
    if (!catId) { toast("请先选择分类", "err"); return; }
    var input = $("majorNewSubject");
    var sub = String(input.value || "").trim();
    if (!sub) { toast("请输入科目名称", "err"); input.focus(); return; }
    btn.disabled = true; input.disabled = true;
    apiJson("/academic/major/subject/add", "POST",
      { category_id: catId, subject: sub }).then(function (j) {
      var d = (j && j.data) || {};
      if (d.added) { toast("已添加「" + sub + "」到" + catName, "ok"); }
      else { toast("该分类下已存在同名科目", "err"); }
      input.value = "";
      refreshMajorSubjects().then(function (profile) {
        // 找到对应分类重新渲染
        var cats = (profile && profile.categories) || [];
        var target = cats.find(function (c) { return c.id === catId; });
        if (target) {
          document.querySelectorAll(".major-cat.active")
            .forEach(function (x) { x.classList.remove("active"); });
          var catEl = document.querySelector('.major-cat[data-id="' + catId + '"]');
          if (catEl) catEl.classList.add("active");
          renderMajorSubs(target);
        }
      });
    }).catch(errToast).then(function () {
      btn.disabled = false; input.disabled = false; input.focus();
    });
  }

  function refreshMajorSubjects() {
    return loadMajorProfile().then(function (profile) {
      if (profile) renderMajorCats(profile);
      return profile;
    });
  }

  function syncSubjectListToDatalist(subjects) {
    /* 统一入口：fillSubjectList 会算系统字典 ∪ 专业全集 ∪ 当前班课程的并集 */
    fillSubjectList();
  }

  /* ================= AutoComplete（教室 / 科目等联想输入） =================
   * createAutocomplete(inputEl, source, opts)
   *   source: string[]  或  function(term) -> string[] | Promise<string[]>
   *   opts:   { minChars, debounceMs, emptyText, onSelect }
   * 返回 { destroy() }。
   * 组件只负责联想 —— 不强制用户选择，失焦后输入框保留用户文本。
   * ================================================================= */
  var _acPanels = [];          /* 现存面板集合，用于全局点击关闭 */
  var _acOutsideBound = false; /* 只绑一次 document.click */

  function _escReg(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  function _highlight(text, term) {
    /* 把 text 中出现的所有 term 片段包进 <mark> （大小写不敏感） */
    if (!term) return esc(text);
    var t = String(term);
    var re = new RegExp("(" + _escReg(t) + ")", "gi");
    return esc(text).replace(re, "<mark>$1</mark>");
  }

  function _positionPanel(panel, input) {
    var r = input.getBoundingClientRect();
    panel.style.top = (r.bottom + 2) + "px";
    panel.style.left = r.left + "px";
    panel.style.width = r.width + "px";
    /* 避免超出视口底部 */
    var maxH = window.innerHeight - r.bottom - 8;
    if (maxH < 60) maxH = 60;
    panel.style.maxHeight = Math.min(maxH, 240) + "px";
  }

  function createAutocomplete(inputEl, source, opts) {
    opts = opts || {};
    var minChars = opts.minChars !== undefined ? opts.minChars : 1;
    var debounceMs = opts.debounceMs !== undefined ? opts.debounceMs : 120;
    var emptyText = opts.emptyText || "无匹配项";
    var onSelect = opts.onSelect || null;

    var panel = document.createElement("ul");
    panel.className = "ac-panel";
    panel.setAttribute("role", "listbox");
    panel.hidden = true;
    document.body.appendChild(panel);
    _acPanels.push(panel);

    var debounceTimer = null;
    var activeIndex = -1;
    var candidates = [];
    var destroyed = false;

    function close() {
      panel.hidden = true;
      panel.innerHTML = "";
      activeIndex = -1;
      candidates = [];
    }

    function open() {
      _positionPanel(panel, inputEl);
      panel.hidden = false;
    }

    function render(term, items) {
      clear(panel);
      candidates = items;
      activeIndex = -1;

      if (!items.length) {
        if (!term) { close(); return; }
        var empty = document.createElement("li");
        empty.className = "ac-empty";
        empty.textContent = emptyText;
        panel.appendChild(empty);
        open();
        return;
      }

      items.forEach(function (label) {
        var li = document.createElement("li");
        li.className = "ac-item";
        li.setAttribute("role", "option");
        li.setAttribute("tabindex", "-1");
        li.innerHTML = _highlight(label, term);
        li.dataset.value = label;
        li.addEventListener("mousedown", function (e) {
          /* mousedown 早于 input blur，避免被 blur 关闭 */
          e.preventDefault();
        });
        li.addEventListener("click", function () {
          _pick(label);
        });
        li.addEventListener("mouseenter", function () {
          [].forEach.call(panel.querySelectorAll(".ac-item"), function (x) { x.classList.remove("sel"); });
          li.classList.add("sel");
          activeIndex = items.indexOf(label);
        });
        panel.appendChild(li);
      });
      open();
    }

    function _pick(label) {
      inputEl.value = label;
      close();
      /* 触发原生 change 事件，让外层代码（如 suggestFromConfig）收到 */
      try { inputEl.dispatchEvent(new Event("change", { bubbles: true })); } catch (e) {}
      try { inputEl.dispatchEvent(new Event("input", { bubbles: true })); } catch (e) {}
      if (onSelect) { try { onSelect(label); } catch (e) {} }
    }

    function _filter(term) {
      term = String(term || "").trim();
      if (!term || term.length < minChars) { close(); return; }
      var all;
      if (typeof source === "function") {
        var r = source(term);
        if (r && typeof r.then === "function") {
          r.then(function (arr) { if (!destroyed) render(term, _match(term, arr)); });
          return;
        } else {
          all = r || [];
        }
      } else {
        all = source || [];
      }
      render(term, _match(term, all));
    }

    function _match(term, all) {
      var lower = String(term).toLowerCase();
      var filtered = [];
      for (var i = 0; i < all.length; i++) {
        var v = String(all[i]);
        if (v.toLowerCase().indexOf(lower) !== -1) filtered.push(v);
      }
      /* 排序：前缀匹配优先 → 长度 → 字母序 */
      filtered.sort(function (a, b) {
        var ap = a.toLowerCase().indexOf(lower) === 0 ? 0 : 1;
        var bp = b.toLowerCase().indexOf(lower) === 0 ? 0 : 1;
        if (ap !== bp) return ap - bp;
        if (a.length !== b.length) return a.length - b.length;
        return a.localeCompare(b, "zh-CN");
      });
      return filtered.slice(0, 50);
    }

    function scheduleFilter() {
      if (destroyed) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(function () { _filter(inputEl.value); }, debounceMs);
    }

    /* 事件绑定 */
    var evInput = function () { scheduleFilter(); };
    var evFocus = function () {
      if (!inputEl.value) {
        /* 空值聚焦时也弹出全部，便于浏览 */
        _filter("");
      } else {
        scheduleFilter();
      }
    };
    var evBlur = function () {
      /* 给 click-to-select 留点时间 */
      setTimeout(function () { if (!destroyed) close(); }, 150);
    };
    var evKey = function (e) {
      if (panel.hidden) return;
      var items = panel.querySelectorAll(".ac-item");
      var total = items.length;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        activeIndex = (activeIndex + 1) % total;
        [].forEach.call(items, function (x, i) { x.classList.toggle("sel", i === activeIndex); });
        if (items[activeIndex]) items[activeIndex].scrollIntoView({ block: "nearest" });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (activeIndex <= 0) activeIndex = total;
        activeIndex = activeIndex - 1;
        [].forEach.call(items, function (x, i) { x.classList.toggle("sel", i === activeIndex); });
        if (items[activeIndex]) items[activeIndex].scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter") {
        if (activeIndex >= 0 && candidates[activeIndex] !== undefined) {
          e.preventDefault();
          _pick(candidates[activeIndex]);
        } else {
          close();
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        close();
      } else if (e.key === "Tab") {
        close();
      }
    };

    inputEl.addEventListener("input", evInput);
    inputEl.addEventListener("focus", evFocus);
    inputEl.addEventListener("blur", evBlur);
    inputEl.addEventListener("keydown", evKey);

    /* 首次 focus 时，若 source 还未加载完（undefined），降级为空数组 */
    if (Array.isArray(source) && !source.length) {
      /* source 数组可能是 state.rooms 的引用 —— 后续 state 更新会同步到数组本身 */
      /* 所以不做任何操作，用户输入时会重新读取数组 */
    }

    /* 全局点击关闭（只绑一次） */
    if (!_acOutsideBound) {
      _acOutsideBound = true;
      document.addEventListener("mousedown", function (e) {
        for (var i = 0; i < _acPanels.length; i++) {
          var p = _acPanels[i];
          if (p.hidden) continue;
          if (p.contains(e.target)) continue;
          /* 点到自己 input 不算外部 */
          var anyInput = false;
          for (var j = 0; j < _acPanels.length; j++) {
            var other = _acPanels[j];
            if (other._owner && other._owner.contains && other._owner.contains(e.target)) { anyInput = true; break; }
          }
          if (!anyInput) { p.hidden = true; p.innerHTML = ""; }
        }
      });
      window.addEventListener("scroll", function () {
        for (var k = 0; k < _acPanels.length; k++) {
          var pp = _acPanels[k];
          if (!pp.hidden && pp._owner) { _positionPanel(pp, pp._owner); }
        }
      }, true);
      window.addEventListener("resize", function () {
        for (var k = 0; k < _acPanels.length; k++) {
          var pp = _acPanels[k];
          if (!pp.hidden && pp._owner) { _positionPanel(pp, pp._owner); }
        }
      });
    }

    /* 把 input 存在 panel 上，给全局 click 判断用 */
    panel._owner = inputEl;

    return {
      destroy: function () {
        destroyed = true;
        inputEl.removeEventListener("input", evInput);
        inputEl.removeEventListener("focus", evFocus);
        inputEl.removeEventListener("blur", evBlur);
        inputEl.removeEventListener("keydown", evKey);
        if (debounceTimer) clearTimeout(debounceTimer);
        if (panel.parentNode) panel.parentNode.removeChild(panel);
        var idx = _acPanels.indexOf(panel);
        if (idx >= 0) _acPanels.splice(idx, 1);
      }
    };
  }

  /* ================= 课程表导出 ================= */

  function exportTimetableXlsx() {
    var tt = state.tt;
    if (!tt.classId || !tt.term) { toast("请先选择班级与学期", "err"); return; }
    var q = "/academic/timetable/export-xlsx?class_id=" + encodeURIComponent(tt.classId) +
      "&term=" + encodeURIComponent(tt.term);
    window.location.href = API + q;
  }

  function exportTimetablePdf() {
    var tt = state.tt;
    if (!tt.classId || !tt.term) { toast("请先选择班级与学期", "err"); return; }
    var q = "/academic/timetable/export-pdf?class_id=" + encodeURIComponent(tt.classId) +
      "&term=" + encodeURIComponent(tt.term);
    window.location.href = API + q;
  }

  /* ================= 上课时间表 ================= */

  var PERIOD_KINDS = [
    { v: "morning_study", t: "早自习" },
    { v: "class", t: "正课" },
    { v: "noon", t: "午休" },
    { v: "evening_study", t: "晚自习" },
    { v: "other", t: "其他" }
  ];
  var TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

  function kindLabel(v, kinds) {
    var list = (kinds && kinds.length) ? kinds : PERIOD_KINDS;
    var out = "";
    (list || []).forEach(function (k) {
      if (String(k.v) === String(v)) { out = k.t || k.v; }
    });
    return out || String(v || "");
  }

  function renderTtPeriodsEmpty(gridEl) {
    clear(gridEl);
    gridEl.style.display = "block";
    gridEl.style.gridTemplateColumns = "";
    $("ttEmpty").hidden = true;
    $("ttBadge").textContent = "—";
    $("ttSave").disabled = true;
    $("ttClear").disabled = true;
    $("ttHint").textContent = "尚未设置上课时间表，请点击「上课时间表」完成设置";

    var box = h("div", "empty-state tt-empty");
    box.appendChild(h("b", null, "尚未设置上课时间表"));
    box.appendChild(h("p", null, "请点击『上课时间表』完成设置：先设定每节的起止时间，课程表按此排课。"));
    var btn = h("button", "btn primary", "上课时间表");
    btn.type = "button";
    btn.addEventListener("click", openPeriodModal);
    box.appendChild(btn);
    gridEl.appendChild(box);
  }

  function periodTerm() {
    var sel = $("ttTerm");
    return String((sel && sel.value) || state.tt.term || state.term || "");
  }

  function currentKinds() {
    var pf = state.periodForm;
    return (pf.kinds && pf.kinds.length) ? pf.kinds : PERIOD_KINDS;
  }

  function normalizePeriod(it) {
    it = it || {};
    var teaching = !(it.is_teaching === false || it.is_teaching === 0);
    return {
      label: String(it.label || ""),
      start: String(it.start || ""),
      end: String(it.end || ""),
      kind: String(it.kind || "class"),
      is_teaching: teaching
    };
  }

  function loadPeriods(term) {
    var q = "/academic/periods" + (term ? "?term=" + encodeURIComponent(term) : "");
    return api(q).then(function (j) {
      var d = (j && j.data) || {};
      var out = {
        term: d.term || term || "",
        items: (d.items || []).map(normalizePeriod),
        kinds: (d.kinds && d.kinds.length) ? d.kinds : PERIOD_KINDS.slice()
      };
      state.periodCache[term || out.term] = out;
      return out;
    });
  }

  function openPeriodModal() {
    var pf = state.periodForm;
    if (state.tt.editing) { closeEditor(); }
    var term = periodTerm();
    pf.term = term;
    $("periodTitle").textContent = "上课时间表" + (term ? " · " + term : "");
    $("periodSave").disabled = false;
    $("periodModal").hidden = false;

    var cached = state.periodCache[term];
    if (cached) {
      pf.items = cached.items.map(normalizePeriod);
      pf.kinds = (cached.kinds || []).slice();
      renderPeriodRows();
      return;
    }

    pf.items = [];
    pf.kinds = [];
    var body = $("periodRows");
    clear(body);
    var tr = document.createElement("tr");
    var td = document.createElement("td");
    td.colSpan = 7;
    td.className = "loading";
    td.textContent = "正在加载上课时间表…";
    tr.appendChild(td);
    body.appendChild(tr);

    loadPeriods(term).then(function (data) {
      if (pf.term !== term) { return null; }
      pf.items = data.items.map(normalizePeriod);
      pf.kinds = (data.kinds || []).slice();
      renderPeriodRows();
      return null;
    }).catch(function (e) {
      clear($("periodRows"));
      closePeriodModal();
      errToast(e);
    });
  }

  function closePeriodModal() { $("periodModal").hidden = true; }

  function timeInput(cls, value) {
    var inp = document.createElement("input");
    inp.type = "time";
    inp.className = cls;
    inp.value = value || "";
    return inp;
  }

  function periodRowNode(it, idx) {
    var tr = document.createElement("tr");
    tr.appendChild(h("td", "p-idx", String(idx + 1)));

    var labelTd = document.createElement("td");
    var labelIn = document.createElement("input");
    labelIn.type = "text";
    labelIn.className = "p-label";
    labelIn.setAttribute("maxlength", "12");
    labelIn.setAttribute("placeholder", "如 第一节 / 早自习");
    labelIn.setAttribute("aria-label", "第" + (idx + 1) + "节 节次名");
    labelIn.value = it.label || "";
    labelTd.appendChild(labelIn);
    tr.appendChild(labelTd);

    var startTd = document.createElement("td");
    var startIn = timeInput("p-start", it.start);
    startIn.setAttribute("aria-label", "第" + (idx + 1) + "节 开始时间");
    startTd.appendChild(startIn);
    tr.appendChild(startTd);

    var endTd = document.createElement("td");
    var endIn = timeInput("p-end", it.end);
    endIn.setAttribute("aria-label", "第" + (idx + 1) + "节 结束时间");
    endTd.appendChild(endIn);
    tr.appendChild(endTd);

    var kindTd = document.createElement("td");
    var kindSel = document.createElement("select");
    kindSel.className = "p-kind";
    kindSel.setAttribute("aria-label", "第" + (idx + 1) + "节 类型");
    var kinds = currentKinds();
    var hasKind = false;
    kinds.forEach(function (k) {
      var o = document.createElement("option");
      o.value = String(k.v);
      o.textContent = k.t || k.v;
      if (String(k.v) === String(it.kind)) { o.selected = true; hasKind = true; }
      kindSel.appendChild(o);
    });
    if (!hasKind && it.kind) {
      var extra = document.createElement("option");
      extra.value = String(it.kind);
      extra.textContent = kindLabel(it.kind, kinds);
      extra.selected = true;
      kindSel.appendChild(extra);
    }
    kindTd.appendChild(kindSel);
    tr.appendChild(kindTd);

    var teachTd = h("td", "p-teach");
    var teachIn = document.createElement("input");
    teachIn.type = "checkbox";
    teachIn.className = "p-teach-in";
    teachIn.checked = it.is_teaching !== false;
    teachIn.setAttribute("aria-label", "第" + (idx + 1) + "节 参与排课");
    teachTd.appendChild(teachIn);
    tr.appendChild(teachTd);

    var actTd = h("td", "p-acts");
    var up = h("button", "btn xs ghost", "↑");
    up.type = "button";
    up.title = "上移";
    up.setAttribute("aria-label", "上移第" + (idx + 1) + "行");
    up.disabled = idx === 0;
    up.addEventListener("click", function () { movePeriodRow(idx, -1); });

    var down = h("button", "btn xs ghost", "↓");
    down.type = "button";
    down.title = "下移";
    down.setAttribute("aria-label", "下移第" + (idx + 1) + "行");
    down.disabled = idx === state.periodForm.items.length - 1;
    down.addEventListener("click", function () { movePeriodRow(idx, 1); });

    var del = h("button", "btn xs ghost", "✕");
    del.type = "button";
    del.title = "删除";
    del.setAttribute("aria-label", "删除第" + (idx + 1) + "行");
    del.addEventListener("click", function () { removePeriodRow(idx); });

    actTd.appendChild(up);
    actTd.appendChild(down);
    actTd.appendChild(del);
    tr.appendChild(actTd);
    return tr;
  }

  function renderPeriodRows() {
    var pf = state.periodForm;
    var body = $("periodRows");
    clear(body);
    if (!pf.items.length) {
      var tr = document.createElement("tr");
      var td = document.createElement("td");
      td.colSpan = 7;
      td.className = "loading";
      td.textContent = "还没有节次，点击「＋ 添加一节」开始设置";
      tr.appendChild(td);
      body.appendChild(tr);
      return;
    }
    pf.items.forEach(function (it, idx) {
      body.appendChild(periodRowNode(it, idx));
    });
  }

  function checkPeriodRow(tr) {
    if (!tr) { return true; }
    var labelIn = tr.querySelector(".p-label");
    var startIn = tr.querySelector(".p-start");
    var endIn = tr.querySelector(".p-end");
    if (!labelIn || !startIn || !endIn) { return true; }
    var labelBad = !String(labelIn.value || "").trim();
    var start = String(startIn.value || "");
    var end = String(endIn.value || "");
    var timeBad = !!(start && end && end <= start);
    labelIn.classList.toggle("invalid", labelBad);
    startIn.classList.toggle("invalid", timeBad);
    endIn.classList.toggle("invalid", timeBad);
    return !labelBad && !timeBad;
  }

  function collectPeriodRows() {
    var body = $("periodRows");
    var trs = [].slice.call(body.querySelectorAll("tr")).filter(function (tr) {
      return !!tr.querySelector(".p-label");
    });
    var items = trs.map(function (tr) {
      var labelIn = tr.querySelector(".p-label");
      var startIn = tr.querySelector(".p-start");
      var endIn = tr.querySelector(".p-end");
      var kindSel = tr.querySelector(".p-kind");
      var teachIn = tr.querySelector(".p-teach-in");
      return {
        label: String(labelIn ? labelIn.value : "").trim(),
        start: String(startIn ? startIn.value : ""),
        end: String(endIn ? endIn.value : ""),
        kind: String(kindSel ? kindSel.value : "class"),
        is_teaching: !!(teachIn && teachIn.checked)
      };
    });
    return { items: items, trs: trs };
  }

  function validatePeriodRows(items, trs) {
    var out = { error: "", badInput: null };
    if (!items.length) { out.error = "请至少添加一节"; return out; }
    var teaching = 0;
    items.forEach(function (it, idx) {
      var tr = trs[idx];
      checkPeriodRow(tr);
      if (it.is_teaching) { teaching += 1; }
      if (out.error) { return; }
      var labelIn = tr.querySelector(".p-label");
      var startIn = tr.querySelector(".p-start");
      var endIn = tr.querySelector(".p-end");
      if (!it.label) {
        out.error = "第 " + (idx + 1) + " 节缺少节次名";
        out.badInput = labelIn;
        return;
      }
      if (!TIME_RE.test(it.start)) {
        out.error = "第 " + (idx + 1) + " 节的开始时间格式不正确";
        out.badInput = startIn;
        return;
      }
      if (!TIME_RE.test(it.end)) {
        out.error = "第 " + (idx + 1) + " 节的结束时间格式不正确";
        out.badInput = endIn;
        return;
      }
      if (it.end <= it.start) {
        out.error = "第 " + (idx + 1) + " 节的结束时间需晚于开始时间";
        out.badInput = endIn;
        return;
      }
    });
    if (!out.error && !teaching) { out.error = "请至少勾选一节「排课」"; }
    return out;
  }

  function addPeriodRow() {
    var pf = state.periodForm;
    var items = collectPeriodRows().items;
    items.push({ label: "", start: "", end: "", kind: "class", is_teaching: true });
    pf.items = items;
    renderPeriodRows();
    var trs = $("periodRows").querySelectorAll("tr");
    var last = trs[trs.length - 1];
    var inp = last ? last.querySelector(".p-label") : null;
    if (inp) { inp.focus(); }
  }

  function removePeriodRow(idx) {
    var pf = state.periodForm;
    var items = collectPeriodRows().items;
    items.splice(idx, 1);
    pf.items = items;
    renderPeriodRows();
  }

  function movePeriodRow(idx, dir) {
    var pf = state.periodForm;
    var items = collectPeriodRows().items;
    var to = idx + dir;
    if (to < 0 || to >= items.length) { return; }
    var tmp = items[idx];
    items[idx] = items[to];
    items[to] = tmp;
    pf.items = items;
    renderPeriodRows();
  }

  function reloadTimetable() {
    var tt = state.tt;
    var cid = tt.classId || ($("ttClass") ? $("ttClass").value : "");
    if (!cid) { return Promise.resolve(null); }
    return fetchTimetable(cid, tt.term).catch(errToast);
  }

  function savePeriods() {
    var pf = state.periodForm;
    if (!pf.term) { toast("请先选择学期", "err"); return; }
    var got = collectPeriodRows();
    var chk = validatePeriodRows(got.items, got.trs);
    if (chk.error) {
      toast(chk.error, "err");
      if (chk.badInput && chk.badInput.focus) { chk.badInput.focus(); }
      return;
    }
    var items = got.items.map(function (it, idx) {
      return {
        label: it.label, start: it.start, end: it.end,
        kind: it.kind, is_teaching: it.is_teaching, sort: idx + 1
      };
    });

    var btn = $("periodSave");
    btn.disabled = true;
    apiJson("/academic/periods/save", "POST", { term: pf.term, items: items }).then(function (j) {
      var d = (j && j.data) || {};
      var saved = (d.items && d.items.length) ? d.items.map(normalizePeriod) : items;
      state.periodCache[pf.term] = { term: pf.term, items: saved, kinds: currentKinds() };
      state.tt.periodKinds = currentKinds();
      btn.disabled = false;
      closePeriodModal();
      toast("时间表已保存", "ok");
      return reloadTimetable();
    }).catch(function (e) {
      btn.disabled = false;
      errToast(e);
    });
  }

  function resetPeriods() {
    var pf = state.periodForm;
    if (!pf.term) { toast("请先选择学期", "err"); return; }
    openConfirm({
      title: "恢复默认时间表",
      text: "将把「" + pf.term + "」的上课时间表恢复为系统默认，表中未保存的修改会丢失。",
      okText: "恢复默认"
    }).then(function (ok) {
      if (!ok) { return null; }
      return apiJson("/academic/periods/reset", "POST", { term: pf.term }).then(function (j) {
        var d = (j && j.data) || {};
        pf.items = (d.items || []).map(normalizePeriod);
        if (d.kinds && d.kinds.length) { pf.kinds = d.kinds.slice(); }
        state.periodCache[pf.term] = {
          term: d.term || pf.term, items: pf.items.map(normalizePeriod), kinds: currentKinds()
        };
        renderPeriodRows();
        toast("已恢复默认时间表", "ok");
        return reloadTimetable();
      });
    }).catch(errToast);
  }

  /* ================= 任课安排 ================= */

  function loadAssignments() {
    var a = state.asg;
    return loadDict().then(function () {
      fillSelect($("asgClass"), classOptions(), "全部班级");
      $("asgClass").value = a.classId || "";
      fillSelect($("asgNewClass"), classOptions(), "");
      fillSelect($("asgTeacher"), (state.teachers || []).map(function (t) {
        return { v: t.user_id, t: (t.name || t.user_id) + (t.category ? " · " + t.category : "") };
      }), "");
      var q = "/academic/assignments" + (a.classId ? "?class_id=" + encodeURIComponent(a.classId) : "");
      return api(q).then(function (j) {
        a.items = ((j && j.data && j.data.items) || []);
        a.loaded = true;
        renderAssignments();
      });
    }).catch(errToast);
  }

  function renderAssignments() {
    var a = state.asg;
    var body = $("asgBody");
    clear(body);
    var kw = String(a.keyword || "").trim().toLowerCase();
    var items = (a.items || []).filter(function (it) {
      if (!kw) { return true; }
      return [it.teacher_name, it.class_name, it.subject, it.user_id, it.class_id]
        .join(" ").toLowerCase().indexOf(kw) >= 0;
    });

    items.forEach(function (it) {
      var tr = document.createElement("tr");
      tr.appendChild(tdText(it.teacher_name || it.user_id));
      tr.appendChild(tdText(it.class_name || it.class_id));
      tr.appendChild(tdText(it.subject));
      tr.appendChild(tdText(it.source || "—"));
      var opTd = document.createElement("td");
      var wrap = h("div", "row-actions");
      var btn = h("button", "btn sm danger", "解除");
      btn.type = "button";
      btn.setAttribute("data-act", "remove");
      btn.setAttribute("data-uid", it.user_id || "");
      btn.setAttribute("data-cid", it.class_id || "");
      btn.setAttribute("data-subject", it.subject || "");
      wrap.appendChild(btn);
      opTd.appendChild(wrap);
      tr.appendChild(opTd);
      body.appendChild(tr);
    });

    $("asgBadge").textContent = items.length + " 条";
    $("asgEmpty").hidden = items.length > 0;
    $("asgEmpty").textContent = (a.items || []).length
      ? "当前筛选条件下没有任课绑定"
      : "暂无任课绑定，请先在上方添加";
  }

  function addAssignment() {
    var uid = $("asgTeacher").value;
    var cid = $("asgNewClass").value;
    var subject = String($("asgSubject").value || "").trim();
    if (!uid) { toast("请选择教师", "err"); return; }
    if (!cid) { toast("请选择班级", "err"); return; }
    if (!subject) { toast("请填写科目", "err"); return; }
    if (subject.length > 20) { toast("科目名称不能超过 20 字", "err"); return; }
    var btn = $("asgAdd");
    btn.disabled = true;
    apiJson("/academic/assignments/save", "POST",
      { user_id: uid, class_id: cid, subject: subject }).then(function () {
      toast("已添加任课绑定", "ok");
      $("asgSubject").value = "";
      btn.disabled = false;
      return loadAssignments();
    }).catch(function (e) {
      btn.disabled = false;
      errToast(e);
    });
  }

  function onAssignmentAction(e) {
    var btn = e.target.closest("[data-act]");
    if (!btn || btn.getAttribute("data-act") !== "remove") { return; }
    var uid = btn.getAttribute("data-uid");
    var cid = btn.getAttribute("data-cid");
    var subject = btn.getAttribute("data-subject");
    openConfirm({
      title: "解除任课绑定",
      text: "确认解除「" + teacherName(uid) + " · " + classLabel(cid) + " · " + subject +
        "」的任课关系？解除后该教师不再具备该班该科的成绩录入权限。",
      okText: "解除"
    }).then(function (ok) {
      if (!ok) { return null; }
      return apiJson("/academic/assignments/remove", "POST",
        { user_id: uid, class_id: cid, subject: subject }).then(function () {
        toast("已解除该任课绑定", "ok");
        return loadAssignments();
      });
    }).catch(errToast);
  }

  /* ================= 考试与成绩 ================= */

  function showExamPlaceholder(title, text) {
    var box = $("examDetailEmpty");
    if (!box) { return; }
    var b = box.querySelector("b");
    var p = box.querySelector("p");
    if (b) { b.textContent = title || EXAM_EMPTY_TITLE; }
    if (p) { p.textContent = text || EXAM_EMPTY_TEXT; }
  }

  function fillExamTermOptions() {
    var ex = state.exams;
    var terms = ex.terms.slice();
    fillSelect($("examTerm"), terms.map(function (t) { return { v: t, t: t }; }), "全部学期");
    $("examTerm").value = ex.term || "";
  }

  function ensureDetail(id) {
    var ex = state.exams;
    if (!id) { return Promise.resolve(null); }
    if (ex.details[id]) { return Promise.resolve(ex.details[id]); }
    return api("/academic/exams/" + encodeURIComponent(id)).then(function (j) {
      var plan = (j && j.data) || null;
      if (plan && plan.id) { ex.details[plan.id] = plan; }
      return plan;
    });
  }

  function prefetchDetails(items) {
    var ex = state.exams;
    var jobs = (items || []).slice(0, 40).filter(function (it) {
      return it && it.id && !ex.details[it.id];
    });
    if (!jobs.length) { return Promise.resolve(); }
    return Promise.all(jobs.map(function (it) {
      return ensureDetail(it.id).catch(function () { return null; });
    })).then(function () { renderExamList(); });
  }

  function loadExams() {
    var ex = state.exams;
    var q = "/academic/exams" + (ex.term ? "?term=" + encodeURIComponent(ex.term) : "");
    return api(q).then(function (j) {
      var d = (j && j.data) || {};
      ex.items = d.items || [];
      (ex.items || []).forEach(function (it) {
        if (it && it.term && ex.terms.indexOf(it.term) < 0) { ex.terms.push(it.term); }
      });
      if (state.term && ex.terms.indexOf(state.term) < 0) { ex.terms.push(state.term); }
      ex.terms.sort();
      ex.terms.reverse();
      ex.loaded = true;
      fillExamTermOptions();
      renderExamList();
      return prefetchDetails(ex.items);
    }).catch(errToast);
  }

  function renderExamList() {
    var ex = state.exams;
    var list = $("examList");
    if (!list) { return; }
    clear(list);
    (ex.items || []).forEach(function (it) {
      var detail = ex.details[it.id];
      var percent = detail && detail.progress ? num(detail.progress.percent) : null;
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "exam-item" + (String(it.id) === String(ex.currentId) ? " on" : "");
      btn.setAttribute("data-id", it.id);

      var top = h("div", "exam-item-top");
      top.appendChild(h("b", null, it.name || "未命名考试"));
      top.appendChild(h("span", "badge " + (STATUS_CLASS[it.status] || ""),
        it.status_label || STATUS_LABEL[it.status] || it.status || "—"));
      btn.appendChild(top);

      btn.appendChild(h("div", "exam-item-meta",
        fmtDate(it.exam_date) + " · " + (it.term || "—") +
        " · " + num(it.subject_count) + " 科 / " + num(it.class_count) + " 班"));

      var bar = h("div", "exam-bar");
      var fill = document.createElement("i");
      fill.style.width = (percent === null ? 0 : Math.max(0, Math.min(100, percent))) + "%";
      bar.appendChild(fill);
      btn.appendChild(bar);
      if (percent !== null) { bar.title = "录入进度 " + percent + "%"; }

      list.appendChild(btn);
    });
    $("examCount").textContent = (ex.items || []).length + " 场";
    $("examListEmpty").hidden = (ex.items || []).length > 0;
  }

  function loadExamsView() {
    return loadExams().then(function () {
      var ex = state.exams;
      if (!ex.items.length) {
        ex.currentId = "";
        ex.plan = null;
        $("examDetail").hidden = true;
        $("examDetailEmpty").hidden = false;
        showExamPlaceholder(EXAM_EMPTY_TITLE,
          "本学期还没有考试计划，点击「＋ 新建考试」创建第一场考试。");
        return null;
      }
      var keep = (ex.currentId && ex.items.some(function (it) {
        return String(it.id) === String(ex.currentId);
      })) ? ex.currentId : ex.items[0].id;
      return selectExam(keep);
    });
  }

  function selectExam(id) {
    var ex = state.exams;
    ex.currentId = id;
    renderExamList();
    $("examDetail").hidden = true;
    $("examDetailEmpty").hidden = false;
    showExamPlaceholder("正在载入考试…", "正在读取考试科目、适用班级与录入进度。");
    return ensureDetail(id).then(function (plan) {
      if (!plan) { throw new Error("考试不存在或已删除"); }
      ex.plan = plan;
      $("examDetail").hidden = false;
      $("examDetailEmpty").hidden = true;
      renderExamDetail();
      return loadScores();
    }).catch(function (e) {
      $("examDetail").hidden = true;
      $("examDetailEmpty").hidden = false;
      showExamPlaceholder(EXAM_EMPTY_TITLE, EXAM_EMPTY_TEXT);
      errToast(e);
    });
  }

  function renderExamDetail() {
    var ex = state.exams;
    var plan = ex.plan;
    if (!plan) { return; }

    $("detName").textContent = plan.name || "考试";
    $("detMeta").textContent = "学期 " + (plan.term || "—") +
      " · 考试日期 " + fmtDate(plan.exam_date) +
      " · 适用年级 " + (plan.grade || "全部年级") +
      (plan.note ? " · 说明 " + plan.note : "");

    var badge = $("detBadge");
    badge.textContent = plan.status_label || STATUS_LABEL[plan.status] || plan.status || "—";
    badge.className = "badge " + (STATUS_CLASS[plan.status] || "");

    $("detOngoing").disabled = plan.status === "ongoing";
    $("detPublished").disabled = plan.status === "published";
    $("detArchive").disabled = plan.status === "archived";

    var pg = plan.progress || {};
    $("detProgressText").textContent = "科目 " + (plan.subjects || []).length +
      " · 班级 " + (plan.classes || []).length +
      " · 录入进度 " + num(pg.percent) + "%";
    $("detProgressBar").style.width = Math.max(0, Math.min(100, num(pg.percent))) + "%";

    var chips = $("detBySubject");
    clear(chips);
    (pg.by_subject || []).forEach(function (it) {
      var done = num(it.expected_classes) > 0 && num(it.entered_classes) >= num(it.expected_classes);
      chips.appendChild(h("span", "prog-chip" + (done ? " ok" : ""),
        (it.subject || "") + " " + num(it.entered_classes) + "/" + num(it.expected_classes)));
    });

    var classSel = $("scoreClass");
    var classes = (plan.classes || []).map(function (c) {
      return { v: c.class_id, t: c.name || c.class_id };
    });
    var keepClass = classes.some(function (o) {
      return String(o.v) === String(ex.scoreClass);
    }) ? ex.scoreClass : ((classes[0] || {}).v || "");
    fillSelect(classSel, classes, classes.length ? null : "无适用班级");
    classSel.value = keepClass;
    ex.scoreClass = keepClass;

    var subSel = $("scoreSubject");
    var subs = (plan.subjects || []).map(function (s) {
      return { v: s.subject, t: s.subject + "（满分 " + fmtNum(s.full_score) + "）" };
    });
    var keepSub = subs.some(function (o) {
      return String(o.v) === String(ex.scoreSubject);
    }) ? ex.scoreSubject : ((subs[0] || {}).v || "");
    fillSelect(subSel, subs, subs.length ? null : "无科目");
    subSel.value = keepSub;
    ex.scoreSubject = keepSub;

    updateScoreFull();
  }

  function updateScoreFull() {
    var ex = state.exams;
    var full = 100;
    ((ex.plan && ex.plan.subjects) || []).forEach(function (s) {
      if (String(s.subject) === String(ex.scoreSubject)) { full = num(s.full_score) || 100; }
    });
    ex.scoreFull = full;
    $("scoreFull").textContent = "满分 " + fmtNum(full);
    [].forEach.call($("scoreBody").querySelectorAll("input.score-input"), function (inp) {
      inp.max = String(full);
      checkScoreInput(inp, full);
    });
    return full;
  }

  function checkScoreInput(inp, full) {
    var raw = String(inp.value || "").trim();
    if (raw === "") {
      inp.classList.remove("invalid");
      return true;
    }
    var n = Number(raw);
    var ok = isFinite(n) && n >= 0 && n <= full;
    inp.classList.toggle("invalid", !ok);
    return ok;
  }

  function loadScores() {
    var ex = state.exams;
    if (!ex.plan) { return Promise.resolve(); }
    if (!ex.scoreClass || !ex.scoreSubject) {
      ex.scores = [];
      renderScores();
      return Promise.resolve();
    }
    var q = "/academic/scores?plan_id=" + encodeURIComponent(ex.plan.id) +
      "&class_id=" + encodeURIComponent(ex.scoreClass) +
      "&subject=" + encodeURIComponent(ex.scoreSubject);
    return api(q).then(function (j) {
      var d = (j && j.data) || {};
      ex.scores = d.items || [];
      renderScores();
    }).catch(errToast);
  }

  function renderScores() {
    var ex = state.exams;
    var body = $("scoreBody");
    clear(body);
    var full = num(ex.scoreFull) || 100;
    var items = ex.scores || [];

    items.forEach(function (it, index) {
      var tr = document.createElement("tr");
      tr.appendChild(tdText(index + 1, "mono"));
      tr.appendChild(tdText(it.student_no, "mono"));
      tr.appendChild(tdText(it.name));

      var td = document.createElement("td");
      var inp = document.createElement("input");
      inp.type = "number";
      inp.className = "score-input";
      inp.step = "0.5";
      inp.min = "0";
      inp.max = String(full);
      inp.value = isNil(it.score) ? "" : String(it.score);
      inp.setAttribute("data-sid", it.student_id);
      inp.setAttribute("aria-label", (it.name || it.student_no || "学生") + " 分数");
      inp.addEventListener("input", function () { checkScoreInput(inp, full); });
      td.appendChild(inp);
      tr.appendChild(td);
      body.appendChild(tr);
    });

    $("scoreEmpty").hidden = items.length > 0;
    $("scoreEmpty").textContent = items.length
      ? ""
      : "该班该科目暂无成绩记录（成绩由任课教师端录入后，可在此核对与修正）";
    $("scoreSave").disabled = items.length === 0;
  }

  function saveScores() {
    var ex = state.exams;
    if (!ex.plan) { toast("请先选择考试", "err"); return; }
    if (!ex.scoreClass || !ex.scoreSubject) { toast("请选择班级与科目", "err"); return; }
    var full = num(ex.scoreFull) || 100;
    var rows = [];
    var bad = 0;
    [].forEach.call($("scoreBody").querySelectorAll("input.score-input"), function (inp) {
      var raw = String(inp.value || "").trim();
      if (raw === "") { return; }
      var n = Number(raw);
      if (!isFinite(n) || n < 0 || n > full) { inp.classList.add("invalid"); bad += 1; return; }
      rows.push({ student_id: inp.getAttribute("data-sid"), score: n });
    });
    if (bad) { toast("有 " + bad + " 条分数超出 0 ~ " + fmtNum(full) + " 或格式错误，请修正后再保存", "err"); return; }
    if (!rows.length) { toast("请至少填写一条成绩", "err"); return; }

    var btn = $("scoreSave");
    btn.disabled = true;
    apiJson("/academic/scores/save", "POST", {
      plan_id: ex.plan.id, class_id: ex.scoreClass, subject: ex.scoreSubject, rows: rows
    }).then(function (j) {
      toast("已保存 " + num((j && j.data && j.data.saved)) + " 条成绩", "ok");
      btn.disabled = false;
      return refreshPlan(ex.plan.id);
    }).catch(function (e) {
      btn.disabled = false;
      errToast(e);
    });
  }

  function refreshPlan(id) {
    var ex = state.exams;
    delete ex.details[id];
    return ensureDetail(id).then(function (plan) {
      if (!plan) { return null; }
      if (String(ex.currentId) === String(plan.id)) {
        ex.plan = plan;
        renderExamDetail();
      }
      return loadScores().then(function () { renderExamList(); });
    }).catch(errToast);
  }

  function setExamStatus(status) {
    var ex = state.exams;
    var plan = ex.plan;
    if (!plan) { return; }
    var label = STATUS_LABEL[status] || status;
    openConfirm({
      title: "流转考试状态",
      text: "确认将「" + plan.name + "」状态改为「" + label + "」？" +
        (status === "published" ? "发布后将通知相关任课教师录入成绩。" : ""),
      okText: "确认"
    }).then(function (ok) {
      if (!ok) { return null; }
      return apiJson("/academic/exams/status", "POST", { id: plan.id, status: status })
        .then(function (j) {
          var p = (j && j.data && j.data.plan) || null;
          if (p && p.id) { ex.details[p.id] = p; ex.plan = p; }
          toast("状态已更新为「" + label + "」", "ok");
          renderExamDetail();
          return loadExams().then(function () {
            renderExamList();
            return loadScores();
          });
        });
    }).catch(errToast);
  }

  /* ---------- 考试新建 / 编辑弹窗 ---------- */

  function fillGradeOptions(current) {
    var sel = $("examGrade");
    var seen = {};
    var grades = [];
    (state.classes || []).forEach(function (c) {
      var g = c.grade || "";
      if (g && !seen[g]) { seen[g] = 1; grades.push(g); }
    });
    grades.sort();
    fillSelect(sel, grades.map(function (g) { return { v: g, t: g }; }), "全部年级");
    sel.value = current || "";
    if (sel.value !== (current || "")) { sel.value = ""; }
  }

  function addSubjectRow(subject, full) {
    var rowsEl = $("examSubjectRows");
    var row = h("div", "subject-row");

    var nameIn = document.createElement("input");
    nameIn.type = "text";
    nameIn.className = "sj-name";
    nameIn.setAttribute("list", "subjectList");
    nameIn.setAttribute("maxlength", "20");
    nameIn.setAttribute("placeholder", "科目名称");
    nameIn.value = subject || "";

    var fullIn = document.createElement("input");
    fullIn.type = "number";
    fullIn.className = "sj-full";
    fullIn.min = "1";
    fullIn.max = "1000";
    fullIn.step = "0.5";
    fullIn.value = isNil(full) ? 100 : full;

    var del = h("button", "btn sm danger", "删除");
    del.type = "button";
    del.addEventListener("click", function () {
      if (rowsEl.children.length <= 1) {
        nameIn.value = "";
        fullIn.value = 100;
        toast("至少保留一行科目", "err");
        return;
      }
      rowsEl.removeChild(row);
    });

    row.appendChild(nameIn);
    row.appendChild(fullIn);
    row.appendChild(del);
    rowsEl.appendChild(row);
    return row;
  }

  function openExamModal(plan) {
    var editing = !!plan;
    state.examForm = { editing: editing, id: editing ? plan.id : "" };
    $("examTitle").textContent = editing ? "编辑考试" : "新建考试";
    $("examName").value = plan ? (plan.name || "") : "";
    $("examTermInput").value = plan ? (plan.term || "") : (state.term || "");
    $("examDate").value = plan ? (plan.exam_date || todayStr()) : todayStr();
    $("examNote").value = plan ? (plan.note || "") : "";
    $("examName").classList.remove("invalid");
    fillGradeOptions(plan ? plan.grade : "");

    var rowsEl = $("examSubjectRows");
    clear(rowsEl);
    var subs = (plan && plan.subjects && plan.subjects.length)
      ? plan.subjects : [{ subject: "", full_score: 100 }];
    subs.forEach(function (s) { addSubjectRow(s.subject, s.full_score); });

    $("examSave").disabled = false;
    $("examModal").hidden = false;
    setTimeout(function () { $("examName").focus(); }, 30);
  }

  function closeExamModal() { $("examModal").hidden = true; }

  function saveExam() {
    var form = state.examForm || { editing: false, id: "" };
    var name = String($("examName").value || "").trim();
    if (!name) {
      toast("请填写考试名称", "err");
      $("examName").classList.add("invalid");
      $("examName").focus();
      return;
    }
    $("examName").classList.remove("invalid");

    var termText = String($("examTermInput").value || "").trim() || state.term || "";
    var grade = $("examGrade").value || "";
    var date = $("examDate").value || "";
    var note = String($("examNote").value || "").trim();

    var subjects = [];
    var seen = {};
    var bad = 0;
    [].forEach.call($("examSubjectRows").children, function (row) {
      var nameIn = row.querySelector(".sj-name");
      var fullIn = row.querySelector(".sj-full");
      if (!nameIn || !fullIn) { return; }
      nameIn.classList.remove("invalid");
      fullIn.classList.remove("invalid");
      var subject = String(nameIn.value || "").trim();
      if (!subject) { nameIn.classList.add("invalid"); bad += 1; return; }
      if (seen[subject]) { return; }
      var full = Number(String(fullIn.value || "").trim());
      if (!isFinite(full) || full < 1 || full > 1000) {
        fullIn.classList.add("invalid");
        bad += 1;
        return;
      }
      seen[subject] = 1;
      subjects.push({ subject: subject, full_score: full });
    });

    if (bad) { toast("请检查科目名称与满分（满分 1 ~ 1000）", "err"); return; }
    if (!subjects.length) { toast("请至少设置一个考试科目", "err"); return; }

    var btn = $("examSave");
    btn.disabled = true;
    var req = form.editing
      ? apiJson("/academic/exams/update", "POST", {
        id: form.id, name: name, term: termText, grade: grade,
        exam_date: date, note: note, subjects: subjects
      })
      : apiJson("/academic/exams/create", "POST", {
        name: name, term: termText, grade: grade, exam_date: date,
        subjects: subjects, note: note
      });

    req.then(function (j) {
      btn.disabled = false;
      closeExamModal();
      var plan = (j && j.data && j.data.plan) || null;
      if (plan && plan.id) { state.exams.details[plan.id] = plan; }
      toast(form.editing ? "考试已更新" : "考试已创建", "ok");
      return loadExams().then(function () {
        if (plan && plan.id) { return selectExam(plan.id); }
        return null;
      });
    }).catch(function (e) {
      btn.disabled = false;
      errToast(e);
    });
  }

  /* ================= 成绩分析 ================= */

  function syncAnalysisScope() {
    var an = state.analysis;
    if (!an.planId) { return Promise.resolve(null); }
    return ensureDetail(an.planId).then(function (plan) {
      if (!plan) { return null; }
      var classes = (plan.classes || []).map(function (c) {
        return { v: c.class_id, t: c.name || c.class_id };
      });
      var keepClass = classes.some(function (o) {
        return String(o.v) === String(an.classId);
      }) ? an.classId : ((classes[0] || {}).v || "");
      fillSelect($("anClass"), classes, classes.length ? null : "无适用班级");
      $("anClass").value = keepClass;
      an.classId = keepClass;

      var subs = (plan.subjects || []).map(function (s) {
        return { v: s.subject, t: s.subject + "（满分 " + fmtNum(s.full_score) + "）" };
      });
      var keepSub = subs.some(function (o) {
        return String(o.v) === String(an.subject);
      }) ? an.subject : ((subs[0] || {}).v || "");
      fillSelect($("anSubject"), subs, subs.length ? null : "无科目");
      $("anSubject").value = keepSub;
      an.subject = keepSub;
      return plan;
    });
  }

  function loadAnalysisView() {
    return loadExams().then(function () {
      var an = state.analysis;
      var items = (state.exams.items || []).map(function (it) {
        return { v: it.id, t: it.name || it.id };
      });
      var planSel = $("anPlan");
      if (!items.length) {
        fillSelect(planSel, [], "暂无考试");
        planSel.disabled = true;
        renderAnalysisEmpty("暂无考试计划，请先在「考试与成绩」中新建考试");
        return null;
      }
      planSel.disabled = false;
      if (!an.planId || !items.some(function (o) { return String(o.v) === String(an.planId); })) {
        an.planId = items[0].v;
      }
      fillSelect(planSel, items, null);
      planSel.value = an.planId;
      return syncAnalysisScope().then(loadAnalysis);
    }).catch(errToast);
  }

  function loadAnalysis() {
    var an = state.analysis;
    if (!an.planId) {
      renderAnalysisEmpty("请选择考试后查看分析");
      return Promise.resolve();
    }
    var q = "/academic/analysis?plan_id=" + encodeURIComponent(an.planId);
    if (an.classId) { q += "&class_id=" + encodeURIComponent(an.classId); }
    if (an.subject) { q += "&subject=" + encodeURIComponent(an.subject); }
    return api(q).then(function (j) {
      an.data = (j && j.data) || null;
      renderAnalysis();
    }).catch(function (e) {
      an.data = null;
      renderAnalysisEmpty("分析数据加载失败，请稍后点击「刷新」重试");
      errToast(e);
    });
  }

  function renderAnalysisEmpty(msg) {
    var kpis = $("anKpis");
    clear(kpis);
    clear($("anSubjectBody"));
    $("anSubjectBadge").textContent = "—";
    $("anSubjectEmpty").hidden = false;
    $("anSubjectEmpty").textContent = msg || "暂无可分析的成绩";
    var total = $("anTotal");
    clear(total);
    total.appendChild(h("em", null, msg || "暂无可分析的成绩"));
    $("anHistBadge").textContent = "—";
    $("anScatterBadge").textContent = "—";
    if (window.AcademicCharts) {
      window.AcademicCharts.subjectBars($("anSubjectBars"), [], { emptyText: "暂无科目对比数据" });
      window.AcademicCharts.histogram($("anHist"), [], { height: 240, emptyText: "暂无分数分布数据" });
      window.AcademicCharts.scatter($("anScatter"), [], { height: 280, emptyText: "暂无散点数据" });
    }
  }

  function renderAnalysis() {
    var an = state.analysis;
    var d = an.data;
    if (!d) { renderAnalysisEmpty(); return; }

    var total = d.total || {};
    var subs = d.subjects || [];
    var dist = d.distribution || {};
    var scat = d.scatter || {};

    /* KPI */
    var kpis = $("anKpis");
    clear(kpis);
    var cards = [
      { k: "平均分", v: fmtNum(total.avg), s: "总分均值" },
      { k: "最高分", v: fmtNum(total.max), s: "总分最高" },
      { k: "最低分", v: fmtNum(total.min), s: "总分最低" },
      { k: "标准差", v: fmtNum(total.stddev), s: "总体标准差" },
      { k: "参考人数", v: fmtNum(total.total_participants), s: "全科有分人数" },
      { k: "及格率", v: isNil(total.pass_rate) ? "—" : fmtNum(total.pass_rate) + "%", s: "按总分 60% 计" }
    ];
    cards.forEach(function (c, i) {
      var card = h("div", "kpi");
      card.style.setProperty("--i", String(i));
      card.appendChild(h("div", "k", c.k));
      card.appendChild(h("div", "v", c.v));
      card.appendChild(h("div", "s", c.s));
      kpis.appendChild(card);
    });

    /* 各科表格 */
    var body = $("anSubjectBody");
    clear(body);
    subs.forEach(function (it) {
      var tr = document.createElement("tr");
      tr.appendChild(tdText(it.subject));
      tr.appendChild(tdText(fmtNum(it.full_score), "mono"));
      tr.appendChild(tdText(fmtNum(it.count), "mono"));
      tr.appendChild(tdText(fmtNum(it.avg), "mono"));
      tr.appendChild(tdText(fmtNum(it.max), "mono"));
      tr.appendChild(tdText(fmtNum(it.min), "mono"));
      tr.appendChild(tdText(fmtNum(it.stddev), "mono"));
      tr.appendChild(tdText(isNil(it.pass_rate) ? "—" : fmtNum(it.pass_rate) + "%", "mono"));
      body.appendChild(tr);
    });
    $("anSubjectEmpty").hidden = subs.length > 0;
    $("anSubjectEmpty").textContent = "暂无科目成绩";
    $("anSubjectBadge").textContent = subs.length + " 科";

    /* 图表 */
    if (window.AcademicCharts) {
      window.AcademicCharts.subjectBars($("anSubjectBars"), subs, {});

      var fullOfDist = 100;
      subs.forEach(function (it) {
        if (String(it.subject) === String(dist.subject)) { fullOfDist = num(it.full_score) || 100; }
      });
      window.AcademicCharts.histogram($("anHist"), dist.items || [], { height: 240 });
      window.AcademicCharts.scatter($("anScatter"), scat.items || [], {
        height: 280,
        xMax: fullOfDist,
        yMax: isNil(total.total_full) ? undefined : num(total.total_full)
      });
      $("anHistBadge").textContent = (dist.subject || "—") + " · 满分 " + fmtNum(fullOfDist);
      $("anScatterBadge").textContent =
        ((d.class && d.class.name) ? d.class.name + " · " : "") +
        (scat.items || []).length + " 人";
    }

    /* 总分统计 */
    var box = $("anTotal");
    clear(box);
    box.appendChild(h("b", null, fmtNum(total.avg)));
    box.appendChild(h("em", null, "总分平均 / 满分 " + fmtNum(total.total_full)));
    box.appendChild(h("span", null, "参考 " + fmtNum(total.total_participants) + " 人"));
    box.appendChild(h("span", null, "最高 " + fmtNum(total.max)));
    box.appendChild(h("span", null, "最低 " + fmtNum(total.min)));
    box.appendChild(h("span", null, "标准差 " + fmtNum(total.stddev)));
    box.appendChild(h("span", null, "科目 " + fmtNum(total.subjects_count) + " 门"));
  }

  function exportAnalysis() {
    var an = state.analysis;
    if (!an.planId) { toast("请先选择考试", "err"); return; }
    var q = "/academic/analysis/export?plan_id=" + encodeURIComponent(an.planId);
    if (an.classId) { q += "&class_id=" + encodeURIComponent(an.classId); }
    if (an.subject) { q += "&subject=" + encodeURIComponent(an.subject); }
    window.location.href = API + q;
  }

  /* ================= 启动 ================= */

  function init() {
    var d = new Date();
    $("today").textContent = d.getFullYear() + "年" + (d.getMonth() + 1) + "月" + d.getDate() + "日";

    $("nav").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-view]");
      if (btn) { switchView(btn.getAttribute("data-view")); }
    });

    $("logout").addEventListener("click", function () { location.href = "/api/v1/logout"; });

    /* 概览快速开始 */
    $("quickTimetable").addEventListener("click", function () { switchView("timetable"); });
    $("quickAnalysis").addEventListener("click", function () { switchView("analysis"); });
    $("quickNewExam").addEventListener("click", function () {
      switchView("exams");
      loadDict().then(function () {
        return loadExams();
      }).then(function () {
        openExamModal(null);
      }).catch(errToast);
    });

    /* 课程表 */
    $("ttClass").addEventListener("change", function () {
      changeTtScope(this.value, state.tt.term);
    });
    $("ttTerm").addEventListener("change", function () {
      changeTtScope(state.tt.classId, this.value);
    });
    $("ttGrid").addEventListener("click", function (e) {
      if (e.target.closest(".tt-edit")) { return; }
      var cell = e.target.closest(".tt-cell");
      if (!cell) { return; }
      openEditor(Number(cell.getAttribute("data-wd")), Number(cell.getAttribute("data-pd")));
    });
    $("ttGrid").addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") { return; }
      var cell = e.target.closest(".tt-cell");
      if (!cell || e.target.closest(".tt-edit")) { return; }
      e.preventDefault();
      openEditor(Number(cell.getAttribute("data-wd")), Number(cell.getAttribute("data-pd")));
    });

    /* 绑定全局拖拽事件（一次绑定，全局生效） */
    bindTtDragEvents();
    $("ttSave").addEventListener("click", saveTimetable);
    $("ttClear").addEventListener("click", clearTimetable);
    $("ttPrint").addEventListener("click", function () { window.print(); });
    $("ttCourseCfg").addEventListener("click", openCourseCfgModal);
    $("ttExportXlsx").addEventListener("click", exportTimetableXlsx);
    $("ttExportPdf").addEventListener("click", exportTimetablePdf);

    /* 课程配置弹窗 */
    $("courseCfgClose").addEventListener("click", closeCourseCfgModal);
    $("courseCfgCancel").addEventListener("click", closeCourseCfgModal);
    $("courseCfgAdd").addEventListener("click", addCourseCfgRow);
    $("courseCfgSave").addEventListener("click", saveCourseConfigs);

    /* 专业课程配置弹窗 */
    $("ttMajorCfg").addEventListener("click", openMajorCfgModal);
    $("majorCfgClose").addEventListener("click", closeMajorCfgModal);
    $("majorCfgCancel").addEventListener("click", closeMajorCfgModal);
    $("majorAddSubject").addEventListener("click", addMajorSubject);
    $("majorNewSubject").addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); addMajorSubject(); }
    });
    $("majorAddCat").addEventListener("click", addMajorCategory);
    $("majorNewCat").addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); addMajorCategory(); }
    });

    /* 上课时间表 */
    $("ttPeriods").addEventListener("click", openPeriodModal);
    $("periodAdd").addEventListener("click", addPeriodRow);
    $("periodReset").addEventListener("click", resetPeriods);
    $("periodCancel").addEventListener("click", closePeriodModal);
    $("periodClose").addEventListener("click", closePeriodModal);
    $("periodSave").addEventListener("click", savePeriods);
    $("periodRows").addEventListener("input", function (e) {
      checkPeriodRow(e.target.closest("tr"));
    });
    $("periodRows").addEventListener("change", function (e) {
      checkPeriodRow(e.target.closest("tr"));
    });

    /* 任课安排 */
    $("asgClass").addEventListener("change", function () {
      state.asg.classId = this.value;
      loadAssignments();
    });
    $("asgSearch").addEventListener("input", function () {
      state.asg.keyword = this.value;
      renderAssignments();
    });
    $("asgAdd").addEventListener("click", addAssignment);
    $("asgBody").addEventListener("click", onAssignmentAction);

    /* 考试与成绩 */
    $("examTerm").addEventListener("change", function () {
      state.exams.term = this.value;
      loadExamsView();
    });
    $("examList").addEventListener("click", function (e) {
      var item = e.target.closest("[data-id]");
      if (item) { selectExam(item.getAttribute("data-id")); }
    });
    $("examNew").addEventListener("click", function () {
      loadDict().then(function () { openExamModal(null); }).catch(errToast);
    });
    $("detEdit").addEventListener("click", function () {
      if (state.exams.plan) { openExamModal(state.exams.plan); }
    });
    $("detOngoing").addEventListener("click", function () { setExamStatus("ongoing"); });
    $("detPublished").addEventListener("click", function () { setExamStatus("published"); });
    $("detArchive").addEventListener("click", function () { setExamStatus("archived"); });
    $("scoreClass").addEventListener("change", function () {
      state.exams.scoreClass = this.value;
      updateScoreFull();
      loadScores();
    });
    $("scoreSubject").addEventListener("change", function () {
      state.exams.scoreSubject = this.value;
      updateScoreFull();
      loadScores();
    });
    $("scoreSave").addEventListener("click", saveScores);
    $("scoreClear").addEventListener("click", function () {
      [].forEach.call($("scoreBody").querySelectorAll("input.score-input"), function (inp) {
        inp.value = "";
        inp.classList.remove("invalid");
      });
      toast("已清空输入，未保存前不影响已有成绩");
    });

    $("examClose").addEventListener("click", closeExamModal);
    $("examCancel").addEventListener("click", closeExamModal);
    $("examSave").addEventListener("click", saveExam);
    $("examAddSubject").addEventListener("click", function () { addSubjectRow("", 100); });

    /* 成绩分析 */
    $("anPlan").addEventListener("change", function () {
      state.analysis.planId = this.value;
      state.analysis.classId = "";
      state.analysis.subject = "";
      syncAnalysisScope().then(loadAnalysis).catch(errToast);
    });
    $("anClass").addEventListener("change", function () {
      state.analysis.classId = this.value;
      loadAnalysis();
    });
    $("anSubject").addEventListener("change", function () {
      state.analysis.subject = this.value;
      loadAnalysis();
    });
    $("anRefresh").addEventListener("click", function () { loadAnalysisView(); });
    $("anExport").addEventListener("click", exportAnalysis);

    switchView("home");
  }

  init();
})();

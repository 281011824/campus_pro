/* 校园巡查 · 教官/寝管前端逻辑（原生 JS，无依赖）
 * 四步向导：选日期 → 选对象 → 选事项 → 二次确认后提交
 * 撤回：本人当日本人记录 / 政教处与管理员任意记录；无权限时置灰并提示原因。
 */
(function () {
  "use strict";

  var API = "/api/v1/inspector";
  var LOGIN = "/api/v1/login?next=/api/inspector";

  var state = {
    me: null,
    items: { violation: [], appearance: [], sanitation: [] },
    classes: [],
    dorms: [],
    mode: "student",          // student | class | dorm
    picked: null,             // 选中的学生
    pickedClass: "",          // 选中的班级
    dormValid: null,          // 精确命中的寝室
    selected: {},             // 学生模式：code -> 事项（可多选）
    selectedSan: null,        // 班级 / 寝室模式：单选卫生项
    category: "",
    mine: false,
    selectedDate: today(),
    viewMode: "day",
    records: [],
    summary: null,
    busy: false,
    searchSeq: 0
  };

  var searchTimer = null;
  var toastTimer = null;
  var deniedShown = false;

  /* ---------------- 基础工具 ---------------- */
  function $(id) { return document.getElementById(id); }

  function esc(s) {
    if (s == null) return "";
    return String(s).replace(/[&<>"']/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c];
    });
  }

  function closest(node, sel) {
    while (node && node.nodeType === 1) {
      if (node.matches ? node.matches(sel) : false) return node;
      node = node.parentNode;
    }
    return null;
  }

  function pad2(n) { return n < 10 ? "0" + n : "" + n; }

  function today() {
    var d = new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function parseDate(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
    if (!m) return null;
    var d = new Date(+m[1], +m[2] - 1, +m[3]);
    if (d.getFullYear() !== +m[1] || d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) return null;
    return d;
  }
  function fmtDate(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }
  function shiftDateStr(s, delta) {
    var d = parseDate(s);
    if (!d) return s;
    d.setDate(d.getDate() + delta);
    return fmtDate(d);
  }
  function weekday(s) {
    var d = parseDate(s);
    return d ? "日一二三四五六"[d.getDay()] : "";
  }
  function isToday(s) { return s === today(); }
  function shortDate(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
    return m ? (+m[2]) + "月" + (+m[3]) + "日" : s;
  }

  function signed(n) {
    n = Number(n) || 0;
    return n > 0 ? "+" + n : String(n);
  }

  function fmtTime(ts) {
    if (ts == null || ts === "") return "--:--";
    if (typeof ts === "number") {
      var d = new Date(ts * 1000);
      return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    }
    var s = String(ts).replace("T", " ");
    var m = s.match(/(\d{1,2}:\d{2})/);
    return m ? m[1] : s;
  }

  /* ---------------- Toast ---------------- */
  function toast(msg, kind) {
    var t = $("toast");
    if (!t) return;
    t.textContent = msg;
    t.className = "toast" + (kind ? " " + kind : "");
    t.style.display = "block";
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.style.display = "none"; }, 2600);
  }

  /* ---------------- 通信 ---------------- */
  function api(path, opts) {
    opts = opts || {};
    opts.credentials = "include";
    if (opts.method && opts.method !== "GET") {
      opts.headers = opts.headers || {};
      if (!opts.headers["Content-Type"]) opts.headers["Content-Type"] = "application/json";
    }
    return fetch(API + path, opts).then(function (r) {
      if (r.status === 401) {
        location.href = LOGIN;
        var e401 = new Error("登录已过期");
        e401.silent = true;
        throw e401;
      }
      if (r.status === 403) {
        showDenied();
        var e403 = new Error("当前账号无巡查权限");
        e403.silent = true;
        throw e403;
      }
      var ct = r.headers.get("content-type") || "";
      if (ct.indexOf("application/json") >= 0) {
        return r.json().then(function (j) {
          if (j && typeof j.code !== "undefined" && j.code !== 0) {
            throw new Error(j.message || "操作失败");
          }
          return j;
        });
      }
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r;
    }).catch(function (err) {
      if (!err.silent) {
        var msg = err && err.message;
        if (!msg || /Failed to fetch|NetworkError|Load failed|fetch/i.test(msg)) {
          msg = "网络异常，请检查网络后重试";
        }
        toast(msg, "err");
      }
      throw err;
    });
  }

  function postJson(path, body) {
    return api(path, { method: "POST", body: JSON.stringify(body || {}) });
  }

  function showDenied() {
    var box = $("denied");
    if (box) box.hidden = false;
    if (!deniedShown) {
      deniedShown = true;
      toast("当前账号无巡查权限", "err");
    }
  }

  /* ---------------- 确认弹窗 ---------------- */
  function confirmBox(o) {
    o = o || {};
    $("confirmTitle").textContent = o.title || "确认操作";
    $("confirmText").textContent = o.text || "";
    var listEl = $("confirmList");
    if (o.lines && o.lines.length) {
      listEl.hidden = false;
      var html = "";
      for (var i = 0; i < o.lines.length; i++) html += "<li>" + esc(o.lines[i]) + "</li>";
      listEl.innerHTML = html;
    } else {
      listEl.hidden = true;
      listEl.innerHTML = "";
    }
    $("confirmOk").textContent = o.okText || "确定";
    var m = $("confirmModal");
    m.hidden = false;
    return new Promise(function (resolve) {
      function done(v) {
        m.hidden = true;
        $("confirmOk").onclick = null;
        $("confirmCancel").onclick = null;
        resolve(v);
      }
      $("confirmOk").onclick = function () { done(true); };
      $("confirmCancel").onclick = function () { done(false); };
    });
  }

  /* ---------------- 渲染：顶部用户 ---------------- */
  function renderMe() {
    var me = state.me || {};
    $("meName").textContent = me.name || "未知用户";
    $("meCat").textContent = me.category || "巡查";
  }

  /* ---------------- 步骤与提交栏 ---------------- */
  function hasTarget() {
    if (state.mode === "student") return !!state.picked;
    if (state.mode === "class") return !!state.pickedClass;
    return !!state.dormValid;
  }

  function selectedCount() {
    if (state.mode === "student") return Object.keys(state.selected).length;
    return state.selectedSan ? 1 : 0;
  }

  function classById(id) {
    for (var i = 0; i < state.classes.length; i++) {
      if (state.classes[i].class_id === id) return state.classes[i];
    }
    return null;
  }

  function targetDesc() {
    if (state.mode === "student") {
      if (!state.picked) return "";
      return state.picked.name + (state.picked.class_name ? " · " + state.picked.class_name : "");
    }
    if (state.mode === "class") {
      var c = classById(state.pickedClass);
      return c ? c.name : "";
    }
    return state.dormValid ? dormName(state.dormValid) : "";
  }

  function syncSteps() {
    var done = { 1: true, 2: hasTarget(), 3: selectedCount() > 0 };
    var active = done[2] ? (done[3] ? 4 : 3) : 2;
    var lis = document.querySelectorAll("#steps .step");
    for (var i = 0; i < lis.length; i++) {
      var n = Number(lis[i].getAttribute("data-step"));
      lis[i].className = "step" + (n === active ? " on" : "") + (done[n] ? " done" : "");
    }
    var blks = document.querySelectorAll(".step-blk");
    for (var j = 0; j < blks.length; j++) {
      var bn = Number(blks[j].getAttribute("data-stepblk"));
      blks[j].className = "panel step-blk" + (bn === active ? " active" : "");
    }
  }

  function syncSubmitBar() {
    var n = selectedCount();
    var ok = hasTarget() && n > 0 && !state.busy;
    var btn = $("btnSubmit");
    if (btn) btn.disabled = !ok;
    var cnt = $("sbCount");
    var det = $("sbDetail");
    if (!cnt) return;
    if (!n) {
      cnt.textContent = "尚未选择事项";
    } else if (state.mode === "student") {
      var pts = 0;
      var keys = Object.keys(state.selected);
      for (var i = 0; i < keys.length; i++) pts += Number(state.selected[keys[i]].points) || 0;
      cnt.textContent = "已选 " + n + " 项 · 合计 " + signed(pts) + " 分";
    } else {
      cnt.textContent = "已选：" + state.selectedSan.name + " " + signed(state.selectedSan.points);
    }
    det.textContent = (hasTarget() ? targetDesc() : "请选择巡查对象") + " · " +
      (isToday(state.selectedDate) ? "今天" : shortDate(state.selectedDate));
    syncSteps();
  }

  /* ---------------- 渲染：日期 ---------------- */
  function renderDateBar() {
    var d = state.selectedDate;
    var input = $("recordDate");
    if (input) { input.value = d; input.max = today(); }
    var chip = $("dateChip");
    if (chip) chip.textContent = isToday(d) ? "今天" : (shortDate(d) + " · 周" + weekday(d));
    var hint = $("dateHint");
    if (hint) hint.textContent = isToday(d)
      ? "记录将计入今天；仅本人当日记录可撤回。"
      : "记录将计入 " + shortDate(d) + "；隔日记录需政教处撤回。";
    var next = $("dateNext");
    if (next) next.disabled = isToday(d);
    var dl = $("ovDateLabel");
    var pl = $("ovPointsLabel");
    if (dl) dl.textContent = isToday(d) ? "今日记录" : shortDate(d) + " 记录";
    if (pl) pl.textContent = isToday(d) ? "今日净分" : shortDate(d) + " 净分";
    syncSubmitBar();
  }

  function setSelectedDate(d) {
    if (!d) { renderDateBar(); return; }
    if (d === state.selectedDate) { renderDateBar(); return; }
    if (d > today()) {
      toast("巡查日期不能晚于今天", "err");
      renderDateBar();
      return;
    }
    state.selectedDate = d;
    renderDateBar();
    syncViewUI();
    refreshRecords();
  }

  /* ---------------- 渲染：对象 ---------------- */
  function renderPicked() {
    var p = state.picked;
    var bar = $("picked");
    if (state.mode !== "student" || !p) {
      bar.hidden = true;
    } else {
      bar.hidden = false;
      $("pickedName").textContent = p.name + (p.student_no ? "（" + p.student_no + "）" : "");
      $("pickedMeta").textContent = (p.class_name ? " · " + p.class_name : "") +
        (p.head_teacher_name ? " · 班主任 " + p.head_teacher_name : "");
    }
    var h = $("searchHint");
    if (h) h.textContent = p
      ? "已选中学生，可在下方勾选事项。"
      : "支持姓名 / 学号模糊匹配，同名学生全部列出，点选其一。";
  }

  function setMode(mode) {
    if (mode === state.mode) return;
    state.mode = mode;
    state.picked = null;
    state.pickedClass = "";
    state.dormValid = null;
    state.selected = {};
    state.selectedSan = null;

    $("q").value = "";
    hideResults();
    $("classSelect").value = "";
    $("dormInput").value = "";
    hideDormSuggest();
    setDormHint("");

    var segs = document.querySelectorAll("#targetMode .seg-btn");
    for (var i = 0; i < segs.length; i++) {
      segs[i].classList.toggle("on", segs[i].getAttribute("data-mode") === mode);
    }
    $("studentBox").classList.toggle("hidden", mode !== "student");
    $("classBox").classList.toggle("hidden", mode !== "class");
    $("dormBox").classList.toggle("hidden", mode !== "dorm");
    $("targetTag").textContent = mode === "student" ? "学生" : mode === "class" ? "班级" : "寝室";

    renderPicked();
    renderStep3();
  }

  /* ---------------- 渲染：事项 ---------------- */
  function renderGroup(boxId, list, cat, cls) {
    var box = $(boxId);
    if (!list.length) {
      box.innerHTML = '<p class="empty-tip">暂无可用事项，请刷新页面重试。</p>';
      return;
    }
    var html = "";
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      html += '<button type="button" class="item-btn ' + cls + '"' +
        ' data-act="pick-item" data-cat="' + cat + '"' +
        ' data-code="' + esc(it.code) + '">' +
        '<span class="nm">' + esc(it.name) + '</span>' +
        '<span class="pt">' + signed(it.points) + '</span>' +
        '</button>';
    }
    box.innerHTML = html;
  }

  function renderSanItems() {
    var objs = state.mode === "dorm" ? ["dorm"] : ["classroom", "area"];
    var html = "";
    for (var i = 0; i < state.items.sanitation.length; i++) {
      var it = state.items.sanitation[i];
      if (objs.indexOf(it.object) < 0) continue;
      html += '<button type="button" class="item-btn ' +
        (Number(it.points) > 0 ? "ok" : "danger") + '"' +
        ' data-act="pick-san" data-code="' + esc(it.code) + '">' +
        '<span class="nm">' + esc(it.name) + '</span>' +
        '<span class="pt">' + signed(it.points) + '</span>' +
        '</button>';
    }
    $("sanItems").innerHTML = html || '<p class="empty-tip">暂无可用事项。</p>';
  }

  function renderStep3() {
    var student = state.mode === "student";
    $("violationGroup").classList.toggle("hidden", !student);
    $("appearanceGroup").classList.toggle("hidden", !student);
    $("sanGroup").classList.toggle("hidden", student);
    $("itemTag").textContent = student ? "可多选" : "单选";

    if (student) {
      renderGroup("violationItems", state.items.violation, "violation", "danger");
      renderGroup("appearanceItems", state.items.appearance, "appearance", "warn");
    } else {
      $("sanGroupTitle").textContent = state.mode === "dorm" ? "寝室卫生" : "教室 / 清洁区";
      renderSanItems();
    }

    var hint = $("itemHint");
    if (student) {
      hint.textContent = state.picked ? "勾选事项（可多选），选好后在下方提交。" : "请先在上方选择学生。";
    } else {
      hint.textContent = hasTarget()
        ? "选择「优」或「差」，点击下方提交。"
        : "请先在上方选择" + (state.mode === "dorm" ? "寝室。" : "班级。");
    }

    syncItemUI();
    syncSubmitBar();
  }

  function syncItemUI() {
    var btns = document.querySelectorAll('#violationItems .item-btn, #appearanceItems .item-btn');
    for (var i = 0; i < btns.length; i++) {
      var on = !!state.selected[btns[i].getAttribute("data-code")];
      btns[i].classList.toggle("on", on);
      btns[i].setAttribute("aria-pressed", on ? "true" : "false");
    }
    var sanBtns = document.querySelectorAll("#sanItems .item-btn");
    for (var j = 0; j < sanBtns.length; j++) {
      var on2 = !!state.selectedSan && state.selectedSan.code === sanBtns[j].getAttribute("data-code");
      sanBtns[j].classList.toggle("on", on2);
      sanBtns[j].setAttribute("aria-pressed", on2 ? "true" : "false");
    }
  }

  function findItem(cat, code) {
    var list = state.items[cat] || [];
    for (var i = 0; i < list.length; i++) if (list[i].code === code) return list[i];
    return null;
  }
  function findSan(code) {
    for (var i = 0; i < state.items.sanitation.length; i++) {
      if (state.items.sanitation[i].code === code) return state.items.sanitation[i];
    }
    return null;
  }

  function toggleItem(cat, code) {
    var it = findItem(cat, code);
    if (!it) return;
    if (state.selected[code]) {
      delete state.selected[code];
    } else {
      state.selected[code] = { code: it.code, name: it.name,
        points: Number(it.points) || -1, category: cat };
    }
    syncItemUI();
    syncSubmitBar();
  }

  function pickSanItem(code) {
    var it = findSan(code);
    if (!it) return;
    state.selectedSan = (state.selectedSan && state.selectedSan.code === code) ? null :
      { code: it.code, name: it.name, points: Number(it.points) || 0 };
    syncItemUI();
    syncSubmitBar();
  }

  /* ---------------- 寝室检索 ---------------- */
  function normRoom(v) {
    return String(v == null ? "" : v).replace(/\s+/g, "").toUpperCase();
  }
  function matchDorms(q) {
    var key = normRoom(q);
    var out = [];
    if (!key) return out;
    for (var i = 0; i < state.dorms.length; i++) {
      var it = state.dorms[i];
      if (normRoom(it.room_no).indexOf(key) >= 0 || normRoom(it.label).indexOf(key) >= 0) out.push(it);
      if (out.length >= 20) break;
    }
    return out;
  }
  function findDormExact(text) {
    var key = normRoom(text);
    if (!key) return null;
    for (var i = 0; i < state.dorms.length; i++) {
      var it = state.dorms[i];
      if (normRoom(it.room_no) === key || normRoom(it.label) === key) return it;
    }
    return null;
  }
  function dormName(it) {
    return String(it.label || it.room_no || "").trim() || String(it.room_no || "");
  }
  function hideDormSuggest() {
    var box = $("dormSuggest");
    if (box) { box.hidden = true; box.innerHTML = ""; }
  }
  function setDormHint(text, kind) {
    var el = $("dormHint");
    if (!text) { el.hidden = true; el.textContent = ""; el.className = "field-hint"; return; }
    el.hidden = false;
    el.textContent = text;
    el.className = "field-hint" + (kind ? " " + kind : "");
  }
  function onDormInput() {
    var inp = $("dormInput");
    var text = String(inp.value || "").trim();
    var exact = findDormExact(text);
    state.dormValid = exact;
    inp.classList.remove("valid", "invalid");

    if (!text) {
      hideDormSuggest();
      setDormHint("");
      syncSubmitBar();
      return;
    }
    if (exact) {
      hideDormSuggest();
      inp.classList.add("valid");
      var extra = exact.occupied ? "，已住 " + exact.occupied + " 人" : "";
      setDormHint("已匹配寝室：" + dormName(exact) + extra, "ok");
      syncSubmitBar();
      return;
    }

    inp.classList.add("invalid");
    setDormHint("寝室号不存在，请从下面的匹配结果中选择", "err");
    var hits = matchDorms(text);
    var box = $("dormSuggest");
    if (!hits.length) {
      hideDormSuggest();
    } else {
      box.hidden = false;
      var html = "";
      for (var i = 0; i < hits.length; i++) {
        var it = hits[i];
        var meta = [];
        if (it.building) meta.push(it.building);
        if (it.occupied) meta.push("已住 " + it.occupied + " 人");
        html += '<button type="button" class="suggest-item" data-act="pick-dorm" data-room="' +
          esc(it.room_no || dormName(it)) + '">' +
          '<span class="s-room">' + esc(dormName(it)) + '</span>' +
          '<span class="s-meta">' + esc(meta.join(" · ")) + '</span></button>';
      }
      box.innerHTML = html;
    }
    syncSubmitBar();
  }
  function applyDormPick(room) {
    $("dormInput").value = room || "";
    onDormInput();
    $("dormInput").focus();
  }

  /* ---------------- 学生搜索 ---------------- */
  function hideResults() {
    var box = $("searchResults");
    if (box) box.hidden = true;
  }

  // 去重：同一学籍号只保留一条，避免重复选项
  function dedupeStudents(items) {
    var seen = {};
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var key = it.student_id || (it.class_id + "|" + it.student_no) || it.student_no || it.name;
      if (seen[key]) continue;
      seen[key] = 1;
      out.push(it);
    }
    return out;
  }

  function hl(text, q) {
    var s = String(text == null ? "" : text);
    var key = String(q || "").trim();
    if (!key) return esc(s);
    var idx = s.indexOf(key);
    if (idx < 0) return esc(s);
    return esc(s.slice(0, idx)) + '<mark class="hl">' +
      esc(s.slice(idx, idx + key.length)) + '</mark>' + esc(s.slice(idx + key.length));
  }

  function renderResults(rawItems, q) {
    var items = dedupeStudents(rawItems);
    var box = $("searchResults");
    box.hidden = false;
    if (!items.length) {
      box.innerHTML = '<p class="res-empty">未找到匹配的学生，请检查姓名或学号。</p>';
      return;
    }
    var html = '<p class="res-count">共 ' + items.length + ' 名匹配学生</p>';
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var sid = (it.student_id != null && it.student_id !== "") ? it.student_id : it.student_no;
      html += '<button type="button" class="res-item" data-act="pick"' +
        ' data-sid="' + esc(sid) + '"' +
        ' data-sno="' + esc(it.student_no) + '"' +
        ' data-name="' + esc(it.name) + '"' +
        ' data-cid="' + esc(it.class_id) + '"' +
        ' data-cname="' + esc(it.class_name) + '"' +
        ' data-ht="' + esc(it.head_teacher_name || "") + '">' +
        '<span class="res-name">' + hl(it.name, q) + '</span>' +
        '<span class="res-meta">' + hl(it.student_no, q) +
          (it.class_name ? " · " + esc(it.class_name) : "") +
          (it.head_teacher_name ? " · 班主任 " + esc(it.head_teacher_name) : "") +
        '</span>' +
        '</button>';
    }
    box.innerHTML = html;
  }

  function doSearch(q) {
    var seq = ++state.searchSeq;
    var box = $("searchResults");
    box.hidden = false;
    box.innerHTML = '<p class="res-empty">搜索中…</p>';
    api("/students/search?q=" + encodeURIComponent(q)).then(function (j) {
      if (seq !== state.searchSeq) return;
      renderResults(((j && j.data) || {}).items || [], q);
    }).catch(function () {
      if (seq !== state.searchSeq) return;
      box.hidden = false;
      box.innerHTML = '<p class="res-empty">搜索失败，请检查网络后重试。</p>';
    });
  }

  function onSearchInput() {
    var q = ($("q").value || "").replace(/^\s+|\s+$/g, "");
    if (searchTimer) clearTimeout(searchTimer);
    if (!q) {
      state.searchSeq++;
      hideResults();
      return;
    }
    searchTimer = setTimeout(function () { doSearch(q); }, 220);
  }

  function pickStudent(btn) {
    state.picked = {
      student_id: btn.getAttribute("data-sid"),
      student_no: btn.getAttribute("data-sno") || "",
      name: btn.getAttribute("data-name") || "",
      class_id: btn.getAttribute("data-cid"),
      class_name: btn.getAttribute("data-cname") || "",
      head_teacher_name: btn.getAttribute("data-ht") || ""
    };
    $("q").value = "";
    hideResults();
    renderPicked();
    renderStep3();
    toast("已选择：" + state.picked.name, "ok");
  }

  /* ---------------- 提交 ---------------- */
  function setBusy(b) {
    state.busy = b;
    var nodes = document.querySelectorAll(".item-btn");
    for (var i = 0; i < nodes.length; i++) nodes[i].disabled = b;
    if (b) {
      var btn = $("btnSubmit");
      if (btn) btn.disabled = true;
    } else {
      syncSubmitBar();
    }
  }

  function readNote() {
    var ni = $("noteInput");
    return ni ? String(ni.value || "").replace(/^\s+|\s+$/g, "") : "";
  }

  function buildSubmission() {
    var list = [];
    var note = readNote();
    if (state.mode === "student") {
      if (!state.picked) return { error: "请先选择学生" };
      var keys = Object.keys(state.selected);
      for (var i = 0; i < keys.length; i++) {
        var it = state.selected[keys[i]];
        var p = {
          item_code: it.code, event_date: state.selectedDate,
          class_id: state.picked.class_id, student_id: state.picked.student_id
        };
        if (note) p.note = note;
        list.push({ url: "/records", payload: p, name: it.name, points: it.points });
      }
    } else if (state.mode === "class") {
      if (!state.pickedClass) return { error: "请先选择班级" };
      if (!state.selectedSan) return { error: "请选择巡查事项" };
      var p2 = {
        item_code: state.selectedSan.code, event_date: state.selectedDate,
        class_id: state.pickedClass
      };
      if (note) p2.note = note;
      list.push({ url: "/records/class", payload: p2,
        name: state.selectedSan.name, points: state.selectedSan.points });
    } else {
      if (!state.dormValid) return { error: "请先选择有效的寝室" };
      if (!state.selectedSan) return { error: "请选择巡查事项" };
      var p3 = {
        item_code: state.selectedSan.code, event_date: state.selectedDate,
        dorm_id: state.dormValid.id,
        dorm_label: state.dormValid.room_no || dormName(state.dormValid)
      };
      if (note) p3.note = note;
      list.push({ url: "/records/dorm", payload: p3,
        name: state.selectedSan.name, points: state.selectedSan.points });
    }
    return { list: list };
  }

  function onSubmit() {
    if (state.busy) return;
    var built = buildSubmission();
    if (built.error) { toast(built.error, "err"); return; }
    if (!built.list.length) { toast("请至少选择一个事项", "err"); return; }

    var lines = [];
    lines.push("日期：" + (isToday(state.selectedDate)
      ? "今天（" + state.selectedDate + "）" : state.selectedDate));
    lines.push("对象：" + targetDesc());
    for (var i = 0; i < built.list.length; i++) {
      lines.push("事项：" + built.list[i].name + "（" + signed(built.list[i].points) + " 分）");
    }

    confirmBox({
      title: "确认提交",
      text: "是否确定提交该巡查记录？",
      lines: lines,
      okText: "确认提交"
    }).then(function (ok) {
      if (!ok) return;
      runSubmit(built.list);
    });
  }

  function runSubmit(list) {
    setBusy(true);
    var okCount = 0;
    var failed = 0;
    var chain = Promise.resolve();
    for (var i = 0; i < list.length; i++) {
      (function (s) {
        chain = chain.then(function () {
          return postJson(s.url, s.payload).then(function () { okCount++; })
            .catch(function () { failed++; });
        });
      })(list[i]);
    }
    chain.then(function () {
      if (okCount) {
        var when = isToday(state.selectedDate) ? "" : "（" + shortDate(state.selectedDate) + "）";
        toast("已提交" + when + " " + okCount + " 条" + (failed ? "，失败 " + failed + " 条" : ""),
          failed ? "err" : "ok");
        clearSelection();
        refreshRecords();
      }
      setBusy(false);
    });
  }

  function clearSelection() {
    state.selected = {};
    state.selectedSan = null;
    var ni = $("noteInput");
    if (ni) ni.value = "";
    var nf = $("noteField");
    if (nf) nf.hidden = true;
    var nt = $("noteToggle");
    if (nt) nt.textContent = "添加备注（可选）";
    syncItemUI();
    syncSubmitBar();
  }

  function voidRecord(id, name) {
    if (!id) return;
    confirmBox({
      title: "撤回记录",
      text: "确认撤回「" + (name || "该记录") + "」？撤回后分数回退，且不可恢复。",
      okText: "确认撤回"
    }).then(function (ok) {
      if (!ok) return;
      postJson("/records/" + encodeURIComponent(id) + "/void", { reason: "本人撤回" })
        .then(function () {
          toast("已撤回：" + (name || "记录"), "ok");
          refreshRecords();
        }).catch(function () {});
    });
  }

  /* ---------------- 渲染：概览 / 记录 ---------------- */
  function countText(v) {
    return (v == null || v === "") ? "—" : String(v);
  }
  function countLine(label, v) {
    return label + " " + ((v == null || v === "") ? "—" : v + " 条");
  }

  function renderSummary() {
    var s = state.summary || {};
    var pts = Number(s.total_points);
    if (s.total_points == null || isNaN(pts)) pts = null;

    $("sumCount").textContent = countText(s.total_count);
    var pv = $("sumPoints");
    pv.textContent = pts == null ? "—" : signed(pts);
    pv.className = "ov-v" + (pts > 0 ? " pos" : pts < 0 ? " neg" : "");

    $("sumSub").textContent = countLine("违纪", s.violation_count) +
      " · " + countLine("仪容", s.appearance_count) +
      " · " + countLine("卫生", s.sanitation_count);
  }

  function syncViewUI() {
    var btns = document.querySelectorAll("#viewMode .seg-btn");
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle("on", (btns[i].getAttribute("data-view") || "") === state.viewMode);
    }
    var mineWrap = $("mineFilterWrap");
    if (mineWrap) mineWrap.style.display = (state.viewMode === "mine") ? "none" : "";
    var scope = $("recScope");
    if (scope) {
      var d = state.selectedDate;
      if (state.viewMode === "mine") {
        scope.textContent = "本人全部历史记录" + (state.category ? " · 已按类别筛选" : "");
      } else {
        scope.textContent = (isToday(d) ? "今天" : shortDate(d) + " 周" + weekday(d)) +
          (state.mine ? " · 只看我的" : "") +
          (state.category ? " · 已按类别筛选" : "");
      }
    }
  }

  function renderRecords() {
    var list = state.records || [];
    $("recCount").textContent = list.length + " 条";

    var box = $("recList");
    if (!list.length) {
      var tip = state.viewMode === "mine"
        ? "暂无本人历史记录。"
        : (state.category || state.mine ? "当前筛选条件下暂无记录。" : "当日暂无记录。");
      box.innerHTML = '<p class="empty-tip">' + tip + "</p>";
      return;
    }

    var showDate = state.viewMode === "mine";
    var html = "";
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      var st = String(r.status || "").toLowerCase();
      var voided = st.indexOf("void") >= 0;
      var pts = Number(r.points) || 0;

      var meta = [];
      if (r.target_label) meta.push(r.target_label);
      if (r.student_name) {
        meta.push(r.student_name + (r.student_no ? "（" + r.student_no + "）" : ""));
      }
      if (r.operator) {
        meta.push((r.operator_category ? r.operator_category + " " : "") + r.operator);
      }

      var ops = "";
      if (!voided) {
        if (r.can_void) {
          ops = '<button type="button" class="btn ghost sm rec-void" data-act="void"' +
            ' data-id="' + esc(r.id) + '" data-name="' + esc(r.item_name || "") + '">撤回</button>';
        } else {
          var why = r.void_hint || "无撤回权限";
          ops = '<span class="rec-void-wrap">' +
            '<button type="button" class="btn ghost sm rec-void" disabled aria-disabled="true"' +
            ' title="' + esc(why) + '">撤回</button>' +
            '<span class="rec-void-hint">' + esc(why) + '</span></span>';
        }
      }

      html += '<div class="rec' + (voided ? " voided" : "") + '">' +
        '<div class="rec-line">' +
          (showDate ? '<span class="rec-date">' + esc(shortDate(r.event_date)) + '</span>' : '') +
          '<span class="rec-time">' + esc(fmtTime(r.ts)) + '</span>' +
          '<span class="rec-item">' + esc(r.item_name || "未命名事项") + '</span>' +
          '<span class="rec-pts ' + (pts > 0 ? "pos" : pts < 0 ? "neg" : "") + '">' +
            signed(pts) + '</span>' +
        '</div>' +
        '<div class="rec-meta">' + esc(meta.join(" · ")) + '</div>' +
        '<div class="rec-foot">' +
          '<span class="tag ' + (voided ? "muted" : "ok") + '">' +
            (voided ? "已撤回" : "有效") + '</span>' +
          '<div class="rec-ops">' + ops + '</div>' +
        '</div>' +
      '</div>';
    }
    box.innerHTML = html;
  }

  function refreshRecords() {
    var d = state.selectedDate;
    var recUrl;
    if (state.viewMode === "mine") {
      recUrl = "/records?mine=1&all_dates=1&limit=200";
      if (state.category) recUrl += "&category=" + encodeURIComponent(state.category);
    } else {
      recUrl = "/records?date=" + encodeURIComponent(d) + "&limit=50";
      if (state.category) recUrl += "&category=" + encodeURIComponent(state.category);
      if (state.mine) recUrl += "&mine=1";
    }
    return Promise.all([
      api(recUrl),
      api("/summary?date=" + encodeURIComponent(d))
    ]).then(function (res) {
      state.records = ((res[0] && res[0].data) || {}).items || [];
      state.summary = (res[1] && res[1].data) || null;
      renderRecords();
      renderSummary();
    }).catch(function () {
      $("recList").innerHTML = '<p class="empty-tip">记录加载失败，请稍后重试。</p>';
    });
  }

  /* ---------------- 事件 ---------------- */
  function syncCatTabs() {
    var btns = document.querySelectorAll("#catFilter .seg-btn");
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle("on", (btns[i].getAttribute("data-cat") || "") === state.category);
    }
  }

  function toggleNote() {
    var field = $("noteField");
    field.hidden = !field.hidden;
    $("noteToggle").textContent = field.hidden ? "添加备注（可选）" : "收起备注";
    if (!field.hidden) $("noteInput").focus();
  }

  function onClick(ev) {
    var node = closest(ev.target, "[data-act]");
    if (!node) {
      if (!closest(ev.target, "#searchResults") && ev.target !== $("q")) hideResults();
      if (!closest(ev.target, "#dormBox")) hideDormSuggest();
      return;
    }
    var act = node.getAttribute("data-act");
    if (act !== "pick") hideResults();

    if (act === "mode") { setMode(node.getAttribute("data-mode")); return; }
    if (act === "pick-item") { toggleItem(node.getAttribute("data-cat"), node.getAttribute("data-code")); return; }
    if (act === "pick-san") { pickSanItem(node.getAttribute("data-code")); return; }
    if (act === "pick") { pickStudent(node); return; }
    if (act === "pick-dorm") { applyDormPick(node.getAttribute("data-room") || ""); return; }
    if (act === "change-student") {
      $("q").value = "";
      hideResults();
      if ($("q").scrollIntoView) $("q").scrollIntoView({ behavior: "smooth", block: "center" });
      $("q").focus();
      return;
    }
    if (act === "clear-student") {
      state.picked = null;
      renderPicked();
      renderStep3();
      return;
    }
    if (act === "toggle-note") { toggleNote(); return; }
    if (act === "cat") {
      state.category = node.getAttribute("data-cat") || "";
      syncCatTabs();
      syncViewUI();
      refreshRecords();
      return;
    }
    if (act === "view") {
      var v = node.getAttribute("data-view") || "day";
      if (v === state.viewMode) return;
      state.viewMode = v;
      syncViewUI();
      refreshRecords();
      return;
    }
    if (act === "void") { voidRecord(node.getAttribute("data-id"), node.getAttribute("data-name")); return; }
  }

  function bind() {
    $("recordDate").addEventListener("change", function () { setSelectedDate(this.value); });
    $("datePrev").addEventListener("click", function () { setSelectedDate(shiftDateStr(state.selectedDate, -1)); });
    $("dateNext").addEventListener("click", function () { setSelectedDate(shiftDateStr(state.selectedDate, 1)); });
    $("dateToday").addEventListener("click", function () { setSelectedDate(today()); });

    $("q").addEventListener("input", onSearchInput);
    $("q").addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.keyCode === 13) {
        ev.preventDefault();
        if (searchTimer) clearTimeout(searchTimer);
        var q = ($("q").value || "").replace(/^\s+|\s+$/g, "");
        if (q) doSearch(q);
      }
    });

    $("classSelect").addEventListener("change", function () {
      state.pickedClass = this.value || "";
      syncSubmitBar();
    });
    $("dormInput").addEventListener("input", onDormInput);
    $("dormInput").addEventListener("focus", onDormInput);
    $("dormInput").addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.keyCode === 13) {
        ev.preventDefault();
        var hits = matchDorms($("dormInput").value);
        if (!state.dormValid && hits.length === 1) applyDormPick(hits[0].room_no || dormName(hits[0]));
      }
    });

    $("btnSubmit").addEventListener("click", onSubmit);
    $("mineFilter").addEventListener("change", function () {
      state.mine = this.checked;
      syncViewUI();
      refreshRecords();
    });
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" || ev.keyCode === 27) {
        if (!$("confirmModal").hidden) {
          $("confirmCancel").click();
        } else {
          hideResults();
        }
      }
    });
  }

  /* ---------------- 启动 ---------------- */
  function fillClasses() {
    var sel = $("classSelect");
    var opts = '<option value="">请选择班级</option>';
    for (var i = 0; i < state.classes.length; i++) {
      opts += '<option value="' + esc(state.classes[i].class_id) + '">' +
        esc(state.classes[i].name) + "</option>";
    }
    sel.innerHTML = opts;
    sel.value = state.pickedClass || "";
  }

  function init() {
    bind();
    renderDateBar();
    renderPicked();
    renderStep3();
    syncViewUI();

    Promise.all([
      api("/me").catch(function () { return null; }),
      api("/items").catch(function () { return null; }),
      api("/classes").catch(function () { return null; }),
      api("/dorms").catch(function () { return null; })
    ]).then(function (res) {
      state.me = (res[0] && res[0].data) || {};
      renderMe();

      var items = (res[1] && res[1].data) || {};
      state.items.violation = items.violation || [];
      state.items.appearance = items.appearance || [];
      state.items.sanitation = items.sanitation || [];

      state.classes = ((res[2] && res[2].data) || {}).items || [];
      state.dorms = ((res[3] && res[3].data) || {}).items || [];

      fillClasses();
      renderStep3();
    });

    refreshRecords();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

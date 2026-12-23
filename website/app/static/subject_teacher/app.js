/* 任课教师工作台 · Tab 架构 v20261213
 * 模块划分：Tab 状态机 | 任教绑定 | 课表 | 成绩 | 课堂事件 | 作业 | 最近
 */
(function () {
  "use strict";

  // ================================================================
  // 通用工具
  // ================================================================
  function $(id) { return document.getElementById(id); }
  function clear(el) { while (el && el.firstChild) el.removeChild(el.firstChild); }
  function h(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function todayISO() {
    var d = new Date(), y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"),
        dd = String(d.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + dd;
  }
  function showToast(msg) {
    var t = $("toast"); if (!t) return;
    t.textContent = msg;
    t.style.display = "block";
    clearTimeout(showToast._t);
    showToast._t = setTimeout(function () { t.style.display = "none"; }, 2200);
  }
  async function api(url, opts) {
    opts = opts || {};
    var headers = Object.assign({}, opts.headers || {});
    var init = { method: opts.method || "GET", headers: headers, credentials: "include" };
    if (opts.body != null) {
      headers["Content-Type"] = "application/json";
      init.body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
    }
    var resp = await fetch(url, init);
    if (resp.status === 401) { window.location.href = "/api/login"; return null; }
    var data = await resp.json().catch(function () { return null; });
    if (!data) throw new Error("空响应");
    if (data.code !== 0 && data.code != null) {
      showToast(data.message || "请求失败");
      throw new Error(data.message || "code=" + data.code);
    }
    return data.data;
  }

  // ================================================================
  // 全局状态
  // ================================================================
  var state = {
    currentTab: "schedule",
    tabsLoaded: {},           // 懒加载标记
    assignments: [],          // 任教绑定列表
    schedule: null,           // 课表数据缓存
    classNames: {},           // class_id -> name 映射（前端兜底）
    selected: function () {
      var sel = $("assignment");
      var v = sel ? sel.value : "";
      if (!v) return {};
      var parts = v.split("|");
      return { class_id: parts[0] || "", subject: parts[1] || "", class_name: parts[2] || parts[0] };
    },
    editingEventId: null,   // 编辑模式：当前正在编辑的事件 id（null 表示新建）
  };

  // ================================================================
  // Tab 状态机
  // ================================================================
  function switchTab(tab) {
    if (state.currentTab === tab) return;
    state.currentTab = tab;

    // 侧栏 nav 高亮
    var navBtns = document.querySelectorAll("#nav button[data-tab]");
    navBtns.forEach(function (b) { b.classList.toggle("on", b.getAttribute("data-tab") === tab); });

    // Tab 导航按钮高亮
    var tabBtns = document.querySelectorAll(".tabs-nav button[data-tab]");
    tabBtns.forEach(function (b) {
      var on = b.getAttribute("data-tab") === tab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });

    // 显示对应 pane
    document.querySelectorAll(".tab-pane").forEach(function (p) {
      p.classList.remove("on");
    });
    var pane = $("pane-" + tab);
    if (pane) pane.classList.add("on");

    // 懒加载首次进入的 Tab
    ensureTabLoaded(tab);
  }

  function ensureTabLoaded(tab) {
    if (state.tabsLoaded[tab]) return;
    state.tabsLoaded[tab] = true;
    try {
      switch (tab) {
        case "schedule": loadSchedule(); break;
        case "scores":   loadScores();   break;
        case "events":   loadRecent();   break;
        case "homework": loadRecent();   break;
        case "recent":   loadRecent();   break;
      }
    } catch (e) { console.warn("tab load error:", tab, e); }
  }

  // ================================================================
  // 任教绑定模块
  // ================================================================
  async function loadAssignments() {
    try {
      var data = await api("/api/v1/teacher/assignments");
      var sel = $("assignment"); clear(sel);
      // 顶部显示姓名
      if (data.teacher) {
        $("teacherName").textContent = data.teacher.name || data.teacher.userid;
      }
      var items = data.items || [];
      if (!items.length) {
        $("assignBadge").textContent = "无任教绑定";
        $("assignBadge").className = "badge danger";
        sel.appendChild(h("option", "", "— 暂无任教绑定 —"));
        return;
      }
      $("assignBadge").textContent = items.length + " 项绑定";
      $("assignBadge").className = "badge ok";
      // 排序：班级 ID 升序，科目升序
      items.sort(function (a, b) {
        return (a.class_id > b.class_id ? 1 :
               a.class_id < b.class_id ? -1 :
               a.subject > b.subject ? 1 : -1);
      });
      items.forEach(function (it) {
        var opt = h("option", "", it.class_id + " · " + it.subject);
        opt.value = it.class_id + "|" + it.subject + "|" + (it.class_name || it.class_id);
        sel.appendChild(opt);
        // 同步填充 class_names 映射（schedule 渲染兜底）
        if (it.class_name) state.classNames[it.class_id] = it.class_name;
      });
      // 触发 change → 载入成绩/事件数据
      sel.dispatchEvent(new Event("change"));
    } catch (e) {
      $("assignBadge").textContent = "加载失败";
      $("assignBadge").className = "badge warn";
    }
  }

  function onAssignmentChange() {
    var a = state.selected();
    // 更新 teacherSub 显示当前绑定
    var subEl = $("teacherSub");
    if (a.class_id) {
      if (subEl) subEl.textContent = a.class_id + " · " + a.subject;
      // 触发各 Tab 刷新（各自懒加载 + 已加载则刷新）
      state.tabsLoaded = {}; // 重置，让 active Tab 重新拉数据
      // 当前活跃 tab 立即刷新
      if (state.currentTab !== "schedule") {
        ensureTabLoaded(state.currentTab);
      }
      if (state.tabsLoaded.schedule) loadSchedule(); // schedule 独立拉，不受 assignment change 影响
    } else {
      if (subEl) subEl.textContent = "仅限本人任教班级";
    }
  }

  // ================================================================
  // Tab 1: 我的课表 —— 严格对齐教务处周视规范
  // ================================================================
  async function loadSchedule() {
    var box = $("scheduleBox");
    clear(box);
    box.appendChild(h("div", "loading", "正在加载我的课表…"));
    try {
      var data = await api("/api/v1/teacher/my-schedule");
      state.schedule = data;
      $("scheduleTitle").textContent = (data.teacher && data.teacher.name || "") + " 的周课表";
      $("scheduleTerm").textContent = data.term || "";
      renderTimetable(data, box);
    } catch (e) {
      clear(box);
      box.appendChild(h("div", "empty", "加载课表失败：" + (e.message || e)));
    }
  }

  function renderTimetable(tt, box) {
    clear(box);
    var periods = (tt.periods || []).filter(function (p) { return p.is_teaching !== 0; });
    var weekdays = tt.weekdays || [];

    if (!periods.length) {
      box.appendChild(h("div", "empty", "当前学期无节次配置"));
      return;
    }

    var grid = h("div", "tt-grid");
    // 列宽：节次列 72px，星期列 minmax(96px,1fr)
    grid.style.gridTemplateColumns = "72px repeat(" + weekdays.length + ",minmax(96px,1fr))";
    grid.style.minWidth = (72 + weekdays.length * 96) + "px";

    // 1. 左上角 corner
    grid.appendChild(h("div", "tt-corner", "节次"));

    // 2. 星期表头
    weekdays.forEach(function (w) { grid.appendChild(h("div", "tt-head", w)); });

    // 3. 构建 slots 索引：(weekday, period) -> slot
    var slotMap = {};
    (tt.slots || []).forEach(function (s) {
      var key = (s.weekday || "") + "|" + (s.period || "");
      // 同一格位有多个排课时合并，或取第一个
      if (!slotMap[key]) slotMap[key] = s;
    });

    // 4. 逐节次构建行
    periods.forEach(function (p) {
      // 节次侧栏
      var side = h("div", "tt-side");
      side.appendChild(h("b", null, p.label || ("第" + p.period + "节")));
      var time = (p.start || "") + (p.end ? "–" + p.end : "");
      if (time) side.appendChild(h("small", null, time));
      if (p.kind && p.kind !== "class" && p.label) {
        side.appendChild(h("span", "badge kind", p.label));
      }
      grid.appendChild(side);

      // 每个星期
      weekdays.forEach(function (wdLabel, idx) {
        var weekdayNum = idx + 1; // 周一=1
        var cell = h("div", "tt-cell");
        cell.setAttribute("role", "cell");
        var slot = slotMap[weekdayNum + "|" + p.period];
        if (!slot || !slot.subject) {
          cell.className = "tt-cell is-empty";
          cell.setAttribute("aria-label", wdLabel + " 第" + p.period + "节 无课");
        } else {
          cell.className = "tt-cell";
          // 上行：课程名（加粗，12.5px）
          cell.appendChild(h("div", "tt-sub", slot.subject));
          // 下行：班级（11px）
          var cls = (slot.class_name || slot.class_id || "");
          if (cls) cell.appendChild(h("div", "tt-class", cls + "班"));
          // 第三行：教室（可选）
          if (slot.room) cell.appendChild(h("div", "tt-room", slot.room));
          cell.setAttribute("aria-label",
            wdLabel + " 第" + p.period + "节 " + slot.subject + " · " + cls);
        }
        grid.appendChild(cell);
      });
    });

    box.appendChild(grid);
  }

  // ================================================================
  // Tab 2: 成绩录入
  // ================================================================
  async function loadRoster() {
    var a = state.selected();
    if (!a.class_id) {
      $("rosterBox").innerHTML = '<div class="empty">先选择任教班级与科目</div>';
      return;
    }
    try {
      var data = await api(
        "/api/v1/teacher/roster?class_id=" + encodeURIComponent(a.class_id) +
        "&subject=" + encodeURIComponent(a.subject));
      $("rosterBadge").textContent = data.items.length + " 人";
      renderRoster(data.items);
      loadScores();
    } catch (e) {
      showToast("载入学生名单失败");
    }
  }

  function renderRoster(items) {
    var box = $("rosterBox"); clear(box);
    if (!items.length) { box.appendChild(h("div", "empty", "该班级暂无学生")); return; }
    var t = h("table");
    t.innerHTML = "<thead><tr><th style='width:72px'>学号</th><th style='width:120px'>姓名</th><th style='width:140px'>分数（0-100）</th><th>缺考</th></tr></thead>";
    var tb = h("tbody");
    items.forEach(function (s) {
      var tr = h("tr");
      tr.appendChild(h("td", null, s.student_no || s.student_id));
      tr.appendChild(h("td", null, s.name));
      var tdScore = h("td");
      var inp = h("input"); inp.type = "number"; inp.min = "0"; inp.max = "100"; inp.step = "0.5";
      inp.setAttribute("data-score-for", s.student_id);
      tdScore.appendChild(inp); tr.appendChild(tdScore);
      var tdAbs = h("td");
      var sel = h("select");
      sel.innerHTML = '<option value="">—</option><option value="AB">缺考(AB)</option><option value="NA">未参加(NA)</option>';
      sel.setAttribute("data-abs-for", s.student_id);
      tdAbs.appendChild(sel); tr.appendChild(tdAbs);
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    box.appendChild(t);
  }

  async function loadScores() {
    var a = state.selected();
    if (!a.class_id) return;
    try {
      var data = await api(
        "/api/v1/teacher/scores?class_id=" + encodeURIComponent(a.class_id) +
        "&subject=" + encodeURIComponent(a.subject));
      renderScoreBox(data.items || []);
    } catch (e) { /* 空是正常的 */ }
  }

  function renderScoreBox(items) {
    var box = $("scoreBox"); clear(box);
    $("scoreBadge").textContent = items.length + " 项已录";
    if (!items.length) { box.appendChild(h("div", "empty", "该班级该科目暂无已上传成绩")); return; }
    var t = h("table");
    t.innerHTML = "<thead><tr><th>学号</th><th>姓名</th><th>分数</th><th>考试</th><th>日期</th></tr></thead>";
    var tb = h("tbody");
    items.forEach(function (s) {
      var tr = h("tr");
      tr.appendChild(h("td", null, s.student_no || s.student_id));
      tr.appendChild(h("td", null, s.name || "—"));
      tr.appendChild(h("td", null, s.score != null ? s.score.toString() : (s.score_code || "—")));
      tr.appendChild(h("td", null, s.exam_name || "—"));
      tr.appendChild(h("td", null, s.exam_date || "—"));
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    box.appendChild(t);
  }

  async function saveScores() {
    var a = state.selected();
    if (!a.class_id) { showToast("请先选择任教班级与科目"); return; }
    var rows = [];
    document.querySelectorAll("#rosterBox input[data-score-for]").forEach(function (inp) {
      var sid = inp.getAttribute("data-score-for");
      var abs = document.querySelector('#rosterBox select[data-abs-for="' + sid + '"]');
      var score = inp.value.trim();
      var absVal = abs ? abs.value : "";
      if (score || absVal) rows.push({
        student_id: sid,
        score: score ? parseFloat(score) : null,
        score_code: absVal || null,
      });
    });
    if (!rows.length) { showToast("没有需要保存的成绩"); return; }
    $("saveHint").textContent = "保存中…";
    try {
      await api("/api/v1/teacher/scores", {
        method: "POST",
        body: { class_id: a.class_id, subject: a.subject,
                exam_name: ($("examName").value || "").trim(),
                exam_date: $("examDate").value, rows: rows }
      });
      $("saveHint").textContent = "✓ 已保存 " + rows.length + " 条";
      showToast("成绩已保存");
      loadScores();
      setTimeout(function () { $("saveHint").textContent = ""; }, 2000);
    } catch (e) { $("saveHint").textContent = "保存失败"; }
  }

  // ================================================================
  // Tab 3: 课堂事件
  // ================================================================
  async function loadEventOptions() {
    try {
      var data = await api("/api/v1/teacher/event-options");
      var et = $("eventType"); clear(et);
      (data.events || []).forEach(function (e) {
        var opt = h("option", "", e.label || e.key);
        opt.value = e.key;
        if (e.category) opt.setAttribute("data-cat", e.category);
        et.appendChild(opt);
      });
    } catch (e) { console.warn(e); }
  }

  async function refreshEventStudentList() {
    var a = state.selected();
    var sel = $("eventStudent"); clear(sel);
    if (!a.class_id) {
      sel.appendChild(h("option", "", "先选择任教班级与科目")); return;
    }
    try {
      var data = await api(
        "/api/v1/teacher/roster?class_id=" + encodeURIComponent(a.class_id) +
        "&subject=" + encodeURIComponent(a.subject));
      sel.appendChild(h("option", "", "— 请选择学生 —"));
      (data.items || []).forEach(function (s) {
        var opt = h("option", "", (s.student_no || "") + " " + s.name);
        opt.value = s.student_id;
        sel.appendChild(opt);
      });
    } catch (e) { console.warn(e); }
  }

  async function submitEvent() {
    var editId = state.editingEventId;
    var a = state.selected();
    var type = $("eventType").value;
    if (!type) { showToast("请选择事件类型"); return; }

    if (editId) {
      // ========== 编辑模式：PUT /teacher/classroom-event/{id} ==========
      $("eventHint").textContent = "保存中…";
      try {
        await api("/api/v1/teacher/classroom-event/" + editId, {
          method: "PUT",
          body: { event_type: type, event_date: $("eventDate").value,
                  note: ($("eventNote").value || "").trim() }
        });
        $("eventHint").textContent = "✓ 已保存修改";
        showToast("修改已保存");
        cancelEditEvent();
        setTimeout(function () { $("eventHint").textContent = ""; }, 2000);
        if (state.currentTab === "recent" || state.currentTab === "events") loadRecent();
      } catch (e) { $("eventHint").textContent = "保存失败"; }
      return;
    }

    // ========== 新建模式：POST /teacher/classroom-event ==========
    if (!a.class_id) { showToast("请先选择任教班级与科目"); return; }
    var sid = $("eventStudent").value;
    if (!sid) { showToast("请选择学生"); return; }
    $("eventHint").textContent = "提交中…";
    try {
      await api("/api/v1/teacher/classroom-event", {
        method: "POST",
        body: { class_id: a.class_id, subject: a.subject,
                student_id: sid, event_type: type,
                event_date: $("eventDate").value,
                note: ($("eventNote").value || "").trim() }
      });
      $("eventHint").textContent = "✓ 已提交";
      showToast("课堂事件已上报");
      // 清空表单学生和事件类型，便于连续上报
      $("eventNote").value = "";
      setTimeout(function () { $("eventHint").textContent = ""; }, 2000);
      if (state.currentTab === "events" || state.currentTab === "recent") loadRecent();
    } catch (e) { $("eventHint").textContent = "提交失败"; }
  }

  // ================================================================
  // Tab 4: 作业登记
  // ================================================================
  async function loadHomework() {
    var a = state.selected();
    if (!a.class_id) {
      $("hwBox").innerHTML = '<div class="empty">先选择任教班级与科目</div>';
      return;
    }
    try {
      var data = await api(
        "/api/v1/teacher/roster?class_id=" + encodeURIComponent(a.class_id) +
        "&subject=" + encodeURIComponent(a.subject));
      renderHomework(data.items);
    } catch (e) { console.warn(e); }
  }

  function renderHomework(items) {
    var box = $("hwBox"); clear(box);
    if (!items.length) { box.appendChild(h("div", "empty", "该班级暂无学生")); return; }
    var t = h("table");
    t.innerHTML = "<thead><tr><th style='width:80px'>学号</th><th style='width:140px'>姓名</th><th>作业状态</th></tr></thead>";
    var tb = h("tbody");
    items.forEach(function (s) {
      var tr = h("tr");
      tr.appendChild(h("td", null, s.student_no || s.student_id));
      tr.appendChild(h("td", null, s.name));
      var td = h("td");
      var sel = h("select");
      sel.innerHTML = '<option value="">— 未登记 —</option>' +
                     '<option value="submitted">已交</option>' +
                     '<option value="missing">未交</option>' +
                     '<option value="late">迟交</option>' +
                     '<option value="exempt">免交</option>';
      sel.setAttribute("data-hw-for", s.student_id);
      td.appendChild(sel); tr.appendChild(td);
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    box.appendChild(t);
  }

  async function saveHomework() {
    var a = state.selected();
    if (!a.class_id) { showToast("请先选择任教班级与科目"); return; }
    var hw_date = $("hwDate").value;
    if (!hw_date) { showToast("请选择作业日期"); return; }
    var rows = [];
    document.querySelectorAll("#hwBox select[data-hw-for]").forEach(function (sel) {
      var v = sel.value;
      if (v) rows.push({ student_id: sel.getAttribute("data-hw-for"), status: v });
    });
    if (!rows.length) { showToast("没有需要保存的作业记录"); return; }
    $("hwHint").textContent = "保存中…";
    try {
      await api("/api/v1/teacher/homework", {
        method: "POST",
        body: { class_id: a.class_id, subject: a.subject,
                hw_date: hw_date, rows: rows }
      });
      $("hwHint").textContent = "✓ 已保存 " + rows.length + " 条";
      showToast("作业已保存");
      setTimeout(function () { $("hwHint").textContent = ""; }, 2000);
      if (state.tabsLoaded.recent) loadRecent();
    } catch (e) { $("hwHint").textContent = "保存失败"; }
  }

  // ================================================================
  // Tab 5: 最近上报
  // ================================================================
  async function loadRecent() {
    var a = state.selected();
    if (!a.class_id) {
      $("eventBox").innerHTML = '<div class="empty">先选择任教班级与科目</div>';
      return;
    }
    try {
      var data = await api(
        "/api/v1/teacher/events?class_id=" + encodeURIComponent(a.class_id) +
        "&subject=" + encodeURIComponent(a.subject));
      renderRecentEvents(data.events || []);
      renderRecentHomework(data.homework || []);
    } catch (e) { console.warn(e); }
  }

  function renderRecentEvents(items) {
    var box = $("eventBox"); clear(box);
    $("eventBadge").textContent = items.length + " 条";
    if (!items.length) { box.appendChild(h("div", "empty", "暂无课堂事件上报")); return; }
    var t = h("table");
    t.innerHTML = "<thead><tr><th>日期</th><th>事件类型</th><th>学生</th><th>备注</th><th style='width:130px'>操作</th></tr></thead>";
    var tb = h("tbody");
    items.forEach(function (e) {
      var tr = h("tr");
      tr.appendChild(h("td", null, e.date || "—"));
      var typeTd = h("td", null, e.label || e.event_type || "—");
      if (e.category) { typeTd.title = e.category; }
      tr.appendChild(typeTd);
      // 学生列：姓名 + 学号（修正之前 student_name 字段不存在的问题）
      var stuTd = h("td");
      stuTd.appendChild(h("span", null, (e.name || "—") + " "));
      stuTd.appendChild(h("span", "hint", e.student_no || ""));
      tr.appendChild(stuTd);
      tr.appendChild(h("td", null, e.note || ""));
      // 操作列：编辑 + 删除
      var act = h("td");
      var editBtn = h("button", "btn sm ghost", "编辑");
      editBtn.addEventListener("click", function () { startEditEvent(e.id); });
      var delBtn = h("button", "btn sm", "删除");
      delBtn.style.color = "var(--danger)";
      delBtn.style.borderColor = "var(--danger)";
      delBtn.addEventListener("click", function () { confirmDeleteEvent(e.id, e.label, e.name); });
      act.appendChild(editBtn); act.appendChild(document.createTextNode(" ")); act.appendChild(delBtn);
      tr.appendChild(act);
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    box.appendChild(t);
  }

  function renderRecentHomework(items) {
    var box = $("hwRecentBox");
    if (!box) return;
    clear(box);
    if (!items.length) { box.appendChild(h("div", "empty", "暂无作业登记")); return; }
    var t = h("table");
    t.innerHTML = "<thead><tr><th>日期</th><th>状态</th><th>学生</th></tr></thead>";
    var tb = h("tbody");
    items.forEach(function (hw) {
      var tr = h("tr");
      tr.appendChild(h("td", null, hw.date || "—"));            // ← 修正：hw_date→date
      tr.appendChild(h("td", null, hw.label || hw.status || "—")); // ← 修正：加 label 兜底
      var stuTd = h("td");
      stuTd.appendChild(h("span", null, (hw.name || "—") + " "));
      stuTd.appendChild(h("span", "hint", hw.student_no || ""));
      tr.appendChild(stuTd);
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    box.appendChild(t);
  }

  // ---------- 事件：编辑 / 删除 ----------
  function startEditEvent(id) {
    state.editingEventId = id;
    // 滚动到 events Tab
    switchTab("events");
    // 预填表单（先等 Tab 切换 + 学生下拉加载）
    setTimeout(function () { loadEventByIdAndPrefill(id); }, 120);
  }

  async function loadEventByIdAndPrefill(id) {
    try {
      var ev = await api("/api/v1/teacher/classroom-event/" + id);
      // 确保学生下拉已加载
      await refreshEventStudentList();
      $("eventDate").value = ev.event_date || todayISO();
      $("eventStudent").value = ev.student_id;
      // 学生锁定（显示已选学生 + 隐藏下拉避免误改）
      var sel = $("eventStudent");
      sel.disabled = true;
      // 事件类型下拉
      $("eventType").value = ev.event_type;
      $("eventNote").value = ev.note || "";
      // 按钮变为"保存修改"模式
      var btn = $("saveEvent");
      btn.textContent = "✓ 保存修改";
      btn.style.background = "var(--warn)";
      showToast("编辑模式：完成后点「保存修改」");
    } catch (e) { showToast("加载记录失败"); }
  }

  function cancelEditEvent() {
    state.editingEventId = null;
    var sel = $("eventStudent"); sel.disabled = false;
    $("saveEvent").textContent = "提交课堂事件";
    $("saveEvent").style.background = "";
    $("eventNote").value = "";
  }

  async function confirmDeleteEvent(id, label, studentName) {
    if (!confirm("确认删除：" + label + " · " + (studentName || "") + "？此操作不可撤销。")) return;
    try {
      await api("/api/v1/teacher/classroom-event/" + id, { method: "DELETE" });
      showToast("已删除");
      if (state.currentTab === "events" || state.currentTab === "recent") loadRecent();
      else state.tabsLoaded.recent = false; // 让下次 recent Tab 再加载
    } catch (e) { showToast("删除失败"); }
  }

  // ================================================================
  // 全绑定：assignment change → 自动刷新依赖 Tab
  // ================================================================
  function refreshAssignmentDependents() {
    if (state.currentTab === "scores") {
      loadRoster();
    } else if (state.currentTab === "events") {
      refreshEventStudentList();
    } else if (state.currentTab === "homework") {
      loadHomework();
    } else if (state.currentTab === "recent") {
      loadRecent();
    }
  }

  // ================================================================
  // boot
  // ================================================================
  function boot() {
    // 表单默认日期
    $("examDate").value = todayISO();
    $("eventDate").value = todayISO();
    $("hwDate").value = todayISO();

    // 任教绑定 select
    $("assignment").addEventListener("change", function () {
      onAssignmentChange();
      refreshAssignmentDependents();
    });

    // 按钮
    $("loadRoster").addEventListener("click", loadRoster);
    $("saveScores").addEventListener("click", saveScores);
    $("saveEvent").addEventListener("click", submitEvent);
    $("saveHomework").addEventListener("click", saveHomework);

    // 侧栏 nav 按钮 → Tab 切换
    document.querySelectorAll("#nav button[data-tab]").forEach(function (b) {
      b.addEventListener("click", function () { switchTab(b.getAttribute("data-tab")); });
    });

    // Tab 导航按钮 → Tab 切换
    document.querySelectorAll(".tabs-nav button[data-tab]").forEach(function (b) {
      b.addEventListener("click", function () { switchTab(b.getAttribute("data-tab")); });
    });

    // 退出登录
    var logout = $("logout");
    if (logout) logout.addEventListener("click", function () {
      if (confirm("确认退出登录？")) { window.location.href = "/api/v1/logout"; }
    });

    // 初始加载
    loadEventOptions();       // 事件类型字典（独立于绑定）
    loadAssignments();        // 任教绑定（会触发 change → 刷新）
    ensureTabLoaded("schedule"); // 课表始终加载，独立于绑定

    // 切换到 events/homework Tab 时，若当前 assignment 已选，刷新学生列表
    var origSwitchTab = switchTab;
    // 拦截 events Tab → 刷新学生下拉
    var navBtns = document.querySelectorAll(".tabs-nav button[data-tab]");
    navBtns.forEach(function (b) {
      var tab = b.getAttribute("data-tab");
      if (tab === "events") {
        b.addEventListener("click", function () {
          setTimeout(refreshEventStudentList, 50);
        });
      } else if (tab === "homework") {
        b.addEventListener("click", function () {
          setTimeout(loadHomework, 50);
        });
      } else if (tab === "recent") {
        b.addEventListener("click", function () {
          setTimeout(loadRecent, 50);
        });
      }
    });
    // 侧栏也加同样的拦截
    document.querySelectorAll("#nav button[data-tab]").forEach(function (b) {
      var tab = b.getAttribute("data-tab");
      if (tab === "events") {
        b.addEventListener("click", function () { setTimeout(refreshEventStudentList, 50); });
      } else if (tab === "homework") {
        b.addEventListener("click", function () { setTimeout(loadHomework, 50); });
      } else if (tab === "recent") {
        b.addEventListener("click", function () { setTimeout(loadRecent, 50); });
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();

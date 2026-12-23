/* 政教处工作台 · 前端逻辑（无依赖，原生 JS） */
(function () {
  "use strict";

  var API = "/api/v1";
  var LOGIN = "/api/v1/login?next=/api/deyu";

  var state = {
    view: "home",
    me: null,
    criteria: [],
    directions: [],
    classes: [],
    students: [],
    loaded: {},
    stats: null,
    classMetric: "net",
    statsClasses: [],
    statsCharts: {},
    statsReady: false,
    roster: {
      tab: "students",
      classes: [],
      classId: "",
      students: [],
      checked: {},
      picked: {},
      pendingFile: null,
      importErrors: [],
      numbering: null,
      dorms: [],
      dormLoaded: false,
      floorBuilding: "3",
      floorFloor: "1",
      floorSeq: null,
      dormByRoomNo: {},
      detailToken: 0
    }
  };

  /* 政教处楼层剖面 · 楼栋性别规则（与后端一致） */
  var DORM_BUILDING_GENDER = { "3": "男", "4": "男", "5": "女", "6": "女" };
  var DORM_BUILDING_IDS = ["3", "4", "5", "6"];
  var DORM_FLOORS = ["1", "2", "3", "4", "5", "6"];

  function roomsPerFloor(floor) {
    return (String(floor) === "1") ? 27 : 28;
  }
  function pad2(n) { return (n < 10 ? "0" : "") + String(n); }

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }
  function esc(s) {
    if (s == null) return "";
    return String(s).replace(/[&<>"']/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c];
    });
  }
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function fmtDay(s) {
    if (!s) return "—";
    return String(s).replace("T", " ").slice(0, 10);
  }
  /* 学号统一展示为纯数字：T2403042 → 240342（年级2+班号2+序号2），不再带字母前缀 */
  function stuNoOf(obj) {
    if (!obj) return "";
    var id = String(obj.student_id || "").trim();
    var digits = id.replace(/\D/g, "");
    if (digits.length >= 7) {
      return digits.slice(0, 4) + digits.slice(-2);
    }
    if (digits.length === 6 && !/[A-Za-z]/.test(id)) {
      return digits;
    }
    if (/[A-Za-z]/.test(id)) {
      var cid = String(obj.class_id || "").replace(/\D/g, "");
      var seq = digits.replace(/^0+/, "").slice(-2);
      if (cid.length >= 4 && seq) {
        return cid.slice(0, 4) + ("0" + seq).slice(-2);
      }
      return digits || "—";
    }
    var no = String(obj.student_no || "").replace(/\D/g, "");
    if (no.length >= 7) return no.slice(0, 4) + no.slice(-2);
    return no || digits || "—";
  }
  /* 学生姓名：后端按学籍号 / 正式学号双重关联，前端再用当前名单兜底 */
  function studentNameOf(ev) {
    if (!ev) return "";
    if (ev.student_name) return ev.student_name;
    var list = state.students || [];
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (String(s.student_id) === String(ev.student_id) ||
          (ev.student_no && String(s.student_no) === String(ev.student_no))) {
        return s.name || "";
      }
    }
    return "";
  }
  /* 登记人：后端已回落 recorded_by / confirmed_by，并补账号姓名 →「账号 姓名」 */
  function recordedByLabel(ev) {
    var acct = String((ev && ev.recorded_by) || "").trim();
    var name = String((ev && ev.recorded_by_name) || "").trim();
    if (acct && name) return acct + " " + name;
    return acct || name || "系统录入";
  }
  /* 行操作：删除 / 作废 / 恢复（不适用时置灰），待确认额外提供「确认」 */
  function actionButtons(ev, withConfirm) {
    var isVoid = ev.status === "void";
    var canVoid = ev.status === "pending" || ev.status === "confirmed";
    var html = '<div class="row-actions">';
    if (withConfirm && ev.status === "pending") {
      html += '<button type="button" class="btn sm primary" data-review="confirm" data-id="' + esc(ev.id) + '">确认</button>';
    }
    html += '<button type="button" class="btn sm ghost" data-review="delete" data-id="' + esc(ev.id) + '">删除</button>';
    html += '<button type="button" class="btn sm danger" data-review="void" data-id="' + esc(ev.id) + '"' +
            (canVoid ? "" : " disabled") + '>作废</button>';
    html += '<button type="button" class="btn sm primary" data-review="restore" data-id="' + esc(ev.id) + '"' +
            (isVoid ? "" : " disabled") + '>恢复</button>';
    return html + '</div>';
  }

  /* ---------------- 通信 ---------------- */
  function api(path, opts) {
    opts = opts || {};
    opts.credentials = "include";
    return fetch(API + path, opts).then(function (r) {
      if (r.status === 401) {
        location.href = LOGIN;
        return Promise.reject(new Error("未登录或登录已过期"));
      }
      if (r.status === 403) {
        showDenied("当前账号没有「政教处」权限，相关数据已被拦截。请返回本人首页或联系管理员调整角色。");
        var e403 = new Error("无政教处权限");
        e403.status = 403;
        throw e403;
      }
      var ct = r.headers.get("content-type") || "";
      if (ct.indexOf("application/json") >= 0) {
        return r.json().then(function (j) {
          if (j && typeof j.code !== "undefined" && j.code !== 0) {
            var err = new Error(j.message || j.error || "操作失败");
            err.status = j.code;
            throw err;
          }
          return j;
        });
      }
      if (!r.ok) throw new Error("HTTP " + r.status);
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

  /* ---------------- Toast ---------------- */
  var toastTimer = null;
  function toast(msg, kind) {
    var t = $("toast");
    if (!t) return;
    t.textContent = msg == null ? "" : String(msg);
    t.className = "toast" + (kind ? " " + kind : "");
    t.style.display = "block";
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.style.display = "none"; }, 2600);
  }
  function errToast(e) {
    if (e && e.message && e.message !== "未登录或登录已过期") toast(e.message, "err");
  }

  /* ---------------- 确认弹窗 ---------------- */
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

  /* ---------------- 通用表单弹窗 ---------------- */
  function openForm(o) {
    o = o || {};
    var box = $("formModalBox");
    box.className = "modal-box" + (o.wide ? " wide" : "");
    $("formTitle").textContent = o.title || "编辑";
    $("formSubmit").textContent = o.submitText || "保存";
    var body = $("formBody");
    body.innerHTML = "";
    var grid = el("div", "form-grid");
    body.appendChild(grid);
    (o.fields || []).forEach(function (f) {
      var wrap = el("div", "form-field" + (f.full ? " full" : ""));
      var label = el("label");
      label.innerHTML = esc(f.label) + (f.required ? '<span class="req">*</span>' : "");
      wrap.appendChild(label);
      var input;
      if (f.type === "select") {
        input = document.createElement("select");
        input.name = f.name;
        var opts = f.options || [];
        if (!f.required) opts = [{ v: "", t: "请选择" }].concat(opts);
        opts.forEach(function (op) {
          var opt = document.createElement("option");
          opt.value = op.v; opt.textContent = op.t;
          if (String(f.value) === String(op.v)) opt.selected = true;
          input.appendChild(opt);
        });
      } else if (f.type === "textarea") {
        input = document.createElement("textarea");
        input.name = f.name; input.rows = f.rows || 2;
        input.value = f.value == null ? "" : f.value;
      } else {
        input = document.createElement("input");
        input.type = f.type || "text";
        input.name = f.name;
        input.value = f.value == null ? "" : f.value;
        if (f.readonly) input.readOnly = true;
        if (f.placeholder) input.placeholder = f.placeholder;
        if (f.min != null) input.min = f.min;
        if (f.max != null) input.max = f.max;
        if (f.step != null) input.step = f.step;
      }
      wrap.appendChild(input);
      grid.appendChild(wrap);
    });
    if (o.tip) { body.appendChild(el("p", "form-tip", esc(o.tip))); }

    var m = $("formModal");
    m.hidden = false;
    function close() { m.hidden = true; }
    $("formClose").onclick = close;
    $("formCancel").onclick = close;
    $("formSubmit").onclick = function () {
      var values = {};
      var ok = true;
      [].forEach.call(grid.querySelectorAll("[name]"), function (inp) {
        values[inp.name] = inp.value;
      });
      (o.fields || []).forEach(function (f) {
        if (f.required && !String(values[f.name] || "").trim()) {
          toast((f.label || f.name) + "不能为空", "err"); ok = false;
        }
      });
      if (!ok) return;
      var btn = $("formSubmit");
      btn.disabled = true;
      Promise.resolve()
        .then(function () { return o.onSubmit(values); })
        .then(function () { btn.disabled = false; close(); })
        .catch(function (e) { btn.disabled = false; toast(e.message || "操作失败", "err"); });
    };
  }

  /* ---------------- 视图切换 ---------------- */
  var VIEW_META = {
    home: { title: "政教处概览", sub: "全校德育治理总览" },
    criteria: { title: "德育指标", sub: "维护掌声鼓励 / 有待改善指标与分值" },
    records: { title: "德育登记", sub: "全校德育事件登记与确认跟踪" },
    stats: { title: "全校统计", sub: "按周 / 月 / 学期汇总班级与学生德育得分" },
    students: { title: "学生名单", sub: "班级名单、学号编排与名单导入" },
    dorms: { title: "寝室安排", sub: "楼层平面图、寝室分配与床位调整" }
  };

  /* 路由守卫：服务端已放行的账号才拿得到本页面；此处再按角色做一次兜底 */
  function roleAllowed() {
    if (!state.me || !state.me.user_id) return true;   // /me 未返回前不误判，交由接口 401/403 兜底
    var c = String(state.me.category || "").trim();
    if (!c) return true;                               // 管理员等未标注部门的账号，服务端已放行
    return c === "政教处" || c === "管理员";
  }

  function showDenied(msg) {
    var m = $("denyModal");
    if (!m) return;
    $("denyText").textContent = msg ||
      "当前账号没有「政教处」角色，无法访问政教处工作台。请联系管理员调整账号角色后重新登录。";
    m.hidden = false;
  }

  function viewFromHash() {
    var h = String(location.hash || "").replace(/^#\/?/, "");
    return VIEW_META[h] ? h : "home";
  }

  function switchView(v, fromHash) {
    if (!VIEW_META[v]) v = "home";
    if (!roleAllowed()) {
      showDenied();
      v = "home";
    }
    state.view = v;
    [].forEach.call(document.querySelectorAll(".nav button"), function (b) {
      b.classList.toggle("on", b.getAttribute("data-view") === v);
    });
    [].forEach.call(document.querySelectorAll(".view"), function (s) {
      s.classList.toggle("on", s.id === "view-" + v);
    });
    var meta = VIEW_META[v];
    $("pageTitle").textContent = meta.title;
    $("pageSub").textContent = meta.sub;
    if (!fromHash) {
      var h = v === "home" ? "" : "#" + v;
      if ((location.hash || "") !== h) {
        if (h) location.hash = h;
        else history.replaceState(null, "", location.pathname);
      }
    }
    if (v === "home") loadHome();
    if (v === "criteria") loadCriteria();
    if (v === "records") loadRecordsView();
    if (v === "stats") {
      if (!state.statsReady) {
        loadStatsClasses().then(loadStats).catch(errToast);
      } else {
        loadStats();
      }
    }
    if (v === "students") loadStudentsPage();
    if (v === "dorms") loadDormsPage();
  }

  /* ---------------- 概览 ---------------- */
  function loadHome() {
    var day = todayStr();
    Promise.all([
      api("/deyu/moral/records?status=pending&limit=500"),
      api("/deyu/moral/records?start=" + day + "&end=" + day + "&limit=500")
    ]).then(function (res) {
      var pending = (res[0] && res[0].data && res[0].data.items) || [];
      var today = (res[1] && res[1].data && res[1].data.items) || [];
      $("kpiPending").textContent = pending.length;
      $("kpiToday").textContent = today.length;
    }).catch(errToast);
    api("/deyu/stats?period=week").then(function (j) {
      var data = (j && j.data) || {};
      var focus = data.focus || [];
      $("kpiFocus").textContent = focus.length;
      renderHomeFocus(focus);
    }).catch(errToast);
  }

  /* ---------------- 德育指标 ---------------- */
  function loadCriteria() {
    return api("/deyu/criteria").then(function (j) {
      var data = (j && j.data) || {};
      state.criteria = data.items || [];
      state.directions = data.directions || [
        { key: "praise", label: "掌声鼓励" }, { key: "improve", label: "有待改善" }
      ];
      renderCriteria();
      return state.criteria;
    }).catch(function (e) { errToast(e); });
  }

  function criteriaRow(c) {
    var on = Number(c.enabled) === 1;
    var pts = Number(c.points) || 0;
    var tr = el("tr");
    tr.innerHTML =
      '<td>' + esc(c.name) + '</td>' +
      '<td class="mono">' + (pts > 0 ? "+" : "") + pts + '</td>' +
      '<td><span class="status-dot ' + (on ? "on" : "off") + '"></span>' + (on ? "启用" : "停用") + '</td>' +
      '<td><div class="row-actions">' +
      '<button type="button" class="btn sm" data-act="edit" data-id="' + esc(c.id) + '">编辑</button>' +
      '<button type="button" class="btn sm" data-act="toggle" data-id="' + esc(c.id) + '">' +
      (on ? "停用" : "启用") + '</button>' +
      '<button type="button" class="btn sm danger" data-act="remove" data-id="' + esc(c.id) + '">删除</button>' +
      '</div></td>';
    return tr;
  }

  function renderCriteria() {
    var praise = state.criteria.filter(function (c) { return c.direction === "praise"; });
    var improve = state.criteria.filter(function (c) { return c.direction === "improve"; });
    var tp = $("criteriaPraise"), ti = $("criteriaImprove");
    tp.innerHTML = ""; ti.innerHTML = "";
    praise.forEach(function (c) { tp.appendChild(criteriaRow(c)); });
    improve.forEach(function (c) { ti.appendChild(criteriaRow(c)); });
    $("praiseCount").textContent = praise.length + " 项";
    $("improveCount").textContent = improve.length + " 项";
    $("criteriaPraiseEmpty").hidden = praise.length > 0;
    $("criteriaImproveEmpty").hidden = improve.length > 0;
  }

  function findCriteria(id) {
    for (var i = 0; i < state.criteria.length; i++) {
      if (String(state.criteria[i].id) === String(id)) return state.criteria[i];
    }
    return null;
  }

  function openCriteriaForm(item) {
    var isEdit = !!item;
    openForm({
      title: isEdit ? "编辑指标" : "新增指标",
      submitText: isEdit ? "保存" : "新增",
      tip: "分值范围 -20 ~ 20；修改分值只影响后续登记，已登记事件保持快照分值。",
      fields: [
        { name: "name", label: "指标名称", required: true, value: item && item.name || "" },
        { name: "direction", label: "方向", type: "select", required: true,
          value: item && item.direction || "praise",
          options: state.directions.map(function (d) { return { v: d.key, t: d.label }; }) },
        { name: "points", label: "分值", type: "number", required: true,
          value: item ? item.points : "", min: -20, max: 20, step: 1 },
        { name: "category", label: "类别", value: item && item.category || "" },
        { name: "term", label: "生效学期", value: item && item.term || "",
          placeholder: "如 2026-2027-1，可留空" }
      ],
      onSubmit: function (v) {
        var pts = Number(v.points);
        if (!isFinite(pts) || Math.floor(pts) !== pts || pts < -20 || pts > 20) {
          return Promise.reject(new Error("分值需为 -20 到 20 之间的整数"));
        }
        var body = {
          name: v.name, direction: v.direction, points: pts,
          category: v.category, term: v.term
        };
        var req;
        if (isEdit) {
          body.id = item.id;
          req = apiJson("/deyu/criteria/update", "POST", body);
        } else {
          req = apiJson("/deyu/criteria", "POST", body);
        }
        return req.then(function () {
          toast(isEdit ? "指标已更新" : "指标已新增", "ok");
          return loadCriteria();
        });
      }
    });
  }

  function onCriteriaAction(e) {
    var btn = e.target.closest("[data-act]");
    if (!btn) return;
    var item = findCriteria(btn.getAttribute("data-id"));
    if (!item) return;
    var act = btn.getAttribute("data-act");
    if (act === "edit") { openCriteriaForm(item); return; }
    if (act === "toggle") {
      var enable = Number(item.enabled) !== 1;
      apiJson("/deyu/criteria/toggle", "POST", { id: item.id, enabled: enable })
        .then(function () {
          toast(enable ? "指标已启用" : "指标已停用", "ok");
          return loadCriteria();
        }).catch(errToast);
      return;
    }
    if (act === "remove") {
      openConfirm({
        title: "删除指标",
        text: "确认删除「" + item.name + "」？若已有事件引用，将改为停用并保留历史。",
        okText: "删除"
      }).then(function (yes) {
        if (!yes) return;
        apiJson("/deyu/criteria/remove", "POST", { id: item.id })
          .then(function (j) {
            var action = (j && j.data && j.data.action) || "deleted";
            toast(action === "disabled" ? "已有历史引用，已改为停用" : "指标已删除",
                  action === "disabled" ? "ok" : "ok");
            return loadCriteria();
          }).catch(errToast);
      });
    }
  }

  /* ---------------- 德育登记 ---------------- */
  function loadRecordsView() {
    return Promise.all([loadClasses(), loadCriteria()]).then(function () {
      refreshRecords();
    }).catch(errToast);
  }

  function loadClasses() {
    return api("/deyu/classes").then(function (j) {
      state.classes = ((j && j.data && j.data.items) || []);
      var sel = $("regClass");
      var prev = sel.value;
      sel.innerHTML = '<option value="">请选择班级</option>';
      state.classes.forEach(function (c) {
        var opt = document.createElement("option");
        opt.value = c.class_id;
        opt.textContent = (c.name || c.class_id) + "（" + (c.student_count || 0) + "人）";
        sel.appendChild(opt);
      });
      if (prev) {
        sel.value = prev;
        if (!sel.value) sel.value = "";
      }
      if (sel.value) loadStudents(sel.value).catch(errToast);
      return state.classes;
    });
  }

  function loadStudents(cid) {
    if (!cid) {
      state.students = [];
      renderStudents();
      return Promise.resolve([]);
    }
    return api("/deyu/students?class_id=" + encodeURIComponent(cid)).then(function (j) {
      state.students = ((j && j.data && j.data.items) || []);
      renderStudents();
      return state.students;
    });
  }

  function renderStudents() {
    var sel = $("regStudent");
    sel.innerHTML = '<option value="">请选择学生</option>';
    state.students.forEach(function (s) {
      var opt = document.createElement("option");
      opt.value = s.student_id;
      opt.textContent = stuNoOf(s) + " " + s.name + (s.dorm ? "（" + s.dorm + "）" : "");
      sel.appendChild(opt);
    });
  }

  function renderCriteriaSelect() {
    var sel = $("regCriteria");
    sel.innerHTML = '<option value="">请选择指标</option>';
    state.directions.forEach(function (d) {
      var group = document.createElement("optgroup");
      group.label = d.label + (d.key === "praise" ? "（加分）" : "（扣分）");
      var any = false;
      state.criteria.forEach(function (c) {
        if (c.direction !== d.key || Number(c.enabled) !== 1) return;
        any = true;
        var opt = document.createElement("option");
        opt.value = c.id;
        var pts = Number(c.points) || 0;
        opt.textContent = c.name + "（" + (pts > 0 ? "+" : "") + pts + "）";
        group.appendChild(opt);
      });
      if (any) sel.appendChild(group);
    });
  }

  function refreshRecords() {
    renderCriteriaSelect();
    Promise.all([
      api("/deyu/moral/records?status=pending&limit=100"),
      api("/deyu/moral/records?status=active&limit=100"),
      api("/deyu/moral/records?status=void&limit=100")
    ]).then(function (res) {
      var pending = ((res[0] && res[0].data && res[0].data.items) || []);
      var recent = ((res[1] && res[1].data && res[1].data.items) || []);
      var voided = ((res[2] && res[2].data && res[2].data.items) || []);
      renderPending(pending);
      renderRecent(recent);
      renderVoid(voided);
      var pendingBadge = $("pendingCount");
      if (pendingBadge) pendingBadge.textContent = pending.length + " 条";
      var voidBadge = $("voidCount");
      if (voidBadge) voidBadge.textContent = voided.length + " 条";
      var recentBadge = $("recentCount");
      if (recentBadge) {
        recentBadge.textContent = "最近 " + recent.length + " 条 · 不含已作废";
      }
    }).catch(errToast);
  }

  function switchRecordTab(tab) {
    if (tab !== "void") tab = "recent";
    [].forEach.call(document.querySelectorAll("#recordTabs button"), function (b) {
      b.classList.toggle("on", b.getAttribute("data-rtab") === tab);
    });
    var rp = $("recentPanel");
    var vp = $("voidPanel");
    if (rp) rp.hidden = tab !== "recent";
    if (vp) vp.hidden = tab !== "void";
  }

  function eventClassLabel(ev) {
    var cid = ev.class_id || "";
    for (var i = 0; i < state.classes.length; i++) {
      if (String(state.classes[i].class_id) === String(cid)) {
        return (state.classes[i].name || cid);
      }
    }
    return cid;
  }

  function renderPending(items) {
    var body = $("pendingBody");
    body.innerHTML = "";
    items.forEach(function (ev) {
      var tr = el("tr");
      var pts = Number(ev.points) || 0;
      tr.innerHTML =
        '<td>' + esc(fmtDay(ev.event_date)) + '</td>' +
        '<td>' + esc(eventClassLabel(ev)) + ' / ' + esc(stuNoOf(ev)) + ' ' + esc(studentNameOf(ev) || "—") + '</td>' +
        '<td>' + esc(ev.criteria_name || ev.category) + '</td>' +
        '<td class="mono">' + (pts > 0 ? "+" : "") + pts + '</td>' +
        '<td>' + esc(ev.fact || "") + '</td>' +
        '<td>' + esc(recordedByLabel(ev)) + '</td>' +
        '<td>' + actionButtons(ev, true) + '</td>';
      body.appendChild(tr);
    });
    $("pendingEmpty").hidden = items.length > 0;
  }

  function statusBadge(status) {
    if (status === "confirmed") return '<span class="badge ok">已确认</span>';
    if (status === "void") return '<span class="badge danger">已作废</span>';
    return '<span class="badge warn">待确认</span>';
  }

  function renderRecent(items) {
    var body = $("recentBody");
    body.innerHTML = "";
    items.forEach(function (ev) {
      var tr = el("tr");
      var pts = Number(ev.points) || 0;
      tr.innerHTML =
        '<td>' + esc(fmtDay(ev.event_date)) + '</td>' +
        '<td>' + esc(eventClassLabel(ev)) + ' / ' + esc(stuNoOf(ev)) + ' ' + esc(studentNameOf(ev) || "—") + '</td>' +
        '<td>' + esc(ev.criteria_name || ev.category) + '</td>' +
        '<td class="mono">' + (pts > 0 ? "+" : "") + pts + '</td>' +
        '<td>' + statusBadge(ev.status) + '</td>' +
        '<td>' + esc(ev.fact || "") + '</td>' +
        '<td>' + esc(recordedByLabel(ev)) + '</td>' +
        '<td>' + actionButtons(ev) + '</td>';
      body.appendChild(tr);
    });
    $("recentEmpty").hidden = items.length > 0;
  }

  function renderVoid(items) {
    var body = $("voidBody");
    if (!body) return;
    body.innerHTML = "";
    items.forEach(function (ev) {
      var tr = el("tr");
      var pts = Number(ev.points) || 0;
      tr.innerHTML =
        '<td>' + esc(fmtDay(ev.event_date)) + '</td>' +
        '<td>' + esc(eventClassLabel(ev)) + ' / ' + esc(stuNoOf(ev)) + ' ' + esc(studentNameOf(ev) || "—") + '</td>' +
        '<td>' + esc(ev.criteria_name || ev.category) + '</td>' +
        '<td class="mono">' + (pts > 0 ? "+" : "") + pts + '</td>' +
        '<td>' + statusBadge(ev.status) + '</td>' +
        '<td>' + esc(ev.fact || "") + '</td>' +
        '<td>' + esc(recordedByLabel(ev)) + '</td>' +
        '<td>' + actionButtons(ev) + '</td>';
      body.appendChild(tr);
    });
    var empty = $("voidEmpty");
    if (empty) empty.hidden = items.length > 0;
  }

  function submitRegister() {
    var cid = $("regClass").value;
    var sid = $("regStudent").value;
    var criteriaId = $("regCriteria").value;
    var fact = $("regFact").value.trim();
    var day = $("regDate").value;
    if (!cid) { toast("请先选择班级", "err"); return; }
    if (!sid) { toast("请选择学生", "err"); return; }
    if (!criteriaId) { toast("请选择德育指标", "err"); return; }
    if (!fact) { toast("请填写事实描述", "err"); return; }
    var btn = $("regSubmit");
    btn.disabled = true;
    apiJson("/deyu/moral/register", "POST", {
      class_id: cid, student_id: sid, criteria_id: criteriaId,
      fact: fact, event_date: day || todayStr()
    }).then(function () {
      toast("已登记，待班主任确认后计分", "ok");
      $("regFact").value = "";
      refreshRecords();
      loadHome();
    }).catch(errToast).then(function () {
      btn.disabled = false;
    });
  }

  function onReviewAction(e) {
    var btn = e.target.closest("[data-review]");
    if (!btn) return;
    var id = btn.getAttribute("data-id");
    var action = btn.getAttribute("data-review");
    var isConfirm = action === "confirm";
    var isRestore = action === "restore";
    var isDelete = action === "delete";
    var title = isDelete ? "删除记录"
                        : (isRestore ? "恢复记录" : (isConfirm ? "确认事件" : "作废事件"));
    var text;
    if (isDelete) {
      text = "删除后该记录将被永久移除且不可恢复；若来自教官寝管巡查，关联台账同步删除。";
    } else if (isRestore) {
      text = "恢复后该记录将回到「最近登记」：教官寝管登记的恢复为已确认，政教处登记的恢复为待确认。";
    } else if (isConfirm) {
      text = "确认后该事件将计入德育量化。";
    } else {
      text = "作废后该事件不计分；已确认的分数同步回退，可随时恢复。";
    }
    openConfirm({
      title: title,
      text: text,
      okText: isDelete ? "删除" : (isRestore ? "恢复" : (isConfirm ? "确认" : "作废"))
    }).then(function (yes) {
      if (!yes) return;
      apiJson("/deyu/moral/review", "POST", { event_id: id, action: action })
        .then(function () {
          toast(isDelete ? "已删除该记录"
                         : (isRestore ? "已恢复到最近登记"
                                      : (isConfirm ? "已确认并计入德育量化" : "已作废")), "ok");
          refreshRecords();
          loadHome();
        }).catch(errToast);
    });
  }

  /* ---------------- 全校统计 ---------------- */
  var BAND_CLASS = { "领先": "lead", "良好": "good", "关注": "watch", "重点": "focus" };

  function signed(n) {
    n = Number(n) || 0;
    return (n > 0 ? "+" : "") + n;
  }

  function bandBadge(band) {
    return '<span class="band ' + (BAND_CLASS[band] || "good") + '">' + esc(band || "—") + '</span>';
  }

  function focusRow(f) {
    var obj = f.name || f.id;
    if (f.type === "student" && f.class_name) obj += "（" + f.class_name + "）";
    var tr = el("tr");
    tr.innerHTML =
      '<td>' + (f.type === "class" ? "班级" : "学生") + '</td>' +
      '<td>' + esc(obj) + '</td>' +
      '<td class="focus-reason">' + esc((f.reasons || []).join("；")) + '</td>' +
      '<td class="mono">' + signed(f.score) + '</td>';
    return tr;
  }

  function renderHomeFocus(items) {
    var body = $("homeFocusBody");
    body.innerHTML = "";
    items.slice(0, 5).forEach(function (f) { body.appendChild(focusRow(f)); });
    $("homeFocusEmpty").hidden = items.length > 0;
    $("homeFocusCount").textContent = items.length + " 项";
  }

  function fillSelect(sel, items, placeholder) {
    var prev = sel.value;
    sel.innerHTML = '<option value="">' + esc(placeholder) + '</option>';
    (items || []).forEach(function (it) {
      var opt = document.createElement("option");
      opt.value = it.v;
      opt.textContent = it.t;
      sel.appendChild(opt);
    });
    sel.value = prev;
  }

  function fillStatsClassOptions() {
    var grade = $("statGrade").value;
    var opts = state.statsClasses.filter(function (c) {
      return !grade || c.grade === grade;
    }).map(function (c) {
      return { v: c.class_id, t: (c.name || c.class_id) + "（" + (c.student_count || 0) + "人）" };
    });
    fillSelect($("statClass"), opts, "全部班级");
  }

  function fillStatCriteriaOptions() {
    if (!state.criteria.length) {
      return loadCriteria().then(fillStatCriteriaOptions);
    }
    var sel = $("statCriteria");
    var prev = sel.value;
    sel.innerHTML = "";
    var all = document.createElement("option");
    all.value = "";
    all.textContent = "全部指标";
    sel.appendChild(all);
    state.criteria.forEach(function (c) {
      var opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = c.name + "（" + signed(c.points) + "）";
      sel.appendChild(opt);
    });
    sel.value = prev;
  }

  function loadStatsClasses() {
    return api("/deyu/classes").then(function (j) {
      state.statsClasses = ((j && j.data && j.data.items) || []);
      var seen = {}, grades = [];
      state.statsClasses.forEach(function (c) {
        var g = c.grade || "";
        if (g && !seen[g]) { seen[g] = 1; grades.push(g); }
      });
      grades.sort();
      fillSelect($("statGrade"), grades.map(function (g) {
        return { v: g, t: g + "级" };
      }), "全部年级");
      fillStatsClassOptions();
      fillStatCriteriaOptions();
      state.statsReady = true;
    });
  }

  function statsQuery() {
    var q = "period=" + encodeURIComponent($("statPeriod").value || "week");
    var grade = $("statGrade").value;
    var cid = $("statClass").value;
    if (grade) q += "&grade=" + encodeURIComponent(grade);
    if (cid) q += "&class_id=" + encodeURIComponent(cid);
    var crit = $("statCriteria").value;
    if (crit) q += "&criteria_id=" + encodeURIComponent(crit);
    return q;
  }

  function loadStats() {
    return api("/deyu/stats?" + statsQuery()).then(function (j) {
      state.stats = (j && j.data) || null;
      renderStats();
    }).catch(errToast);
  }

  function renderStatsChart(name, elementId, data, opts) {
    var current = state.statsCharts[name];
    if (current) {
      current.update(data, opts);
      return;
    }
    state.statsCharts[name] = window.DeyuCharts[name]($(elementId), data, opts);
  }

  function renderStats() {
    var d = state.stats;
    if (!d) return;
    if (!window.DeyuCharts) throw new Error("统计图表组件未加载，请刷新页面");
    var t = d.totals || {};
    var focus = d.focus || [];
    var kpiData = {
      classes: t.classes || 0, students: t.students || 0, net: t.net || 0,
      pending: t.pending || 0, focus: focus.length
    };
    renderStatsChart("kpis", "statKpis", kpiData, { items: [
      { key: "classes", label: "班级数", unit: "个", tone: "ink" },
      { key: "students", label: "学生数", unit: "人", tone: "ink" },
      { key: "net", label: "净分", unit: "分", tone: "gold", sign: true },
      { key: "pending", label: "待确认", unit: "条", tone: "warn" },
      { key: "focus", label: "重点对象", unit: "项", tone: "danger" }
    ] });
    $("statTrendRange").textContent = d.range ? (d.range.start + " ~ " + d.range.end) : "—";
    $("statFocusCount").textContent = focus.length + " 项";
    // 本周无已确认事件时给出可操作提示，避免被误认为图表未渲染
    var period = $("statPeriod").value || "week";
    var weekEmpty = period === "week" && !(t.confirmed || 0);
    var emptyText = weekEmpty ? "本周暂无已确认事件，可切换「本月」查看" : "";
    var emptyAction = weekEmpty ? {
      text: "查看本月",
      onClick: function () {
        $("statPeriod").value = "month";
        loadStats();
      }
    } : null;
    renderStatsChart("trend", "statTrend", d.daily || [], {
      height: 280, emptyText: emptyText, emptyAction: emptyAction
    });
    renderStatsChart("criteriaMix", "statCriteriaMix", d.criteria_breakdown || [], {
      emptyText: weekEmpty ? "本周暂无指标明细，可切换「本月」查看" : "", emptyAction: emptyAction
    });
    renderClassRank();
    renderStatsChart("focusList", "statFocusCards", focus);
  }

  function classMetricDef(metric) {
    var all = (window.DeyuCharts && window.DeyuCharts.classMetrics) || {};
    return all[metric] || all.net || {
      label: "净分",
      value: function (c) { return Number(c.net) || 0; },
      fmt: function (v) { return signed(Math.round(v)); }
    };
  }

  function sortedClassRows(items) {
    var list = (items || []).slice();
    if (window.DeyuCharts && window.DeyuCharts.sortClasses) {
      return window.DeyuCharts.sortClasses(list, state.classMetric);
    }
    var def = classMetricDef(state.classMetric);
    return list.sort(function (a, b) {
      var va = def.value(a), vb = def.value(b);
      if (vb !== va) return vb - va;
      var na = Number(a.net) || 0, nb = Number(b.net) || 0;
      if (nb !== na) return nb - na;
      return String(a.name || a.class_id)
        .localeCompare(String(b.name || b.class_id), "zh-Hans-CN");
    });
  }

  function renderClassRank() {
    if (!state.stats) return;
    var classes = state.stats.classes || [];
    var seg = $("statClassMetric");
    if (seg) {
      [].forEach.call(seg.querySelectorAll("button"), function (b) {
        var on = b.getAttribute("data-metric") === state.classMetric;
        b.classList.toggle("on", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
    }
    renderStatsChart("classBars", "statClassBars", classes, {
      metric: state.classMetric,
      onSelect: function (classId) {
        $("statClass").value = String(classId);
        loadStats();
      }
    });
    renderStatsClasses(classes);
  }

  function renderStatsClasses(items) {
    var body = $("statClassBody");
    body.innerHTML = "";
    var rows = sortedClassRows(items);
    rows.forEach(function (c, idx) {
      var net = Number(c.net) || 0;
      var students = Number(c.student_count) || 0;
      var per = students ? net / students : 0;
      var tr = el("tr");
      tr.innerHTML =
        '<td><span class="dc-rank' + (idx < 3 ? " is-top" + (idx + 1) : "") + '">' + (idx + 1) + '</span></td>' +
        '<td>' + esc(c.name || c.class_id) + '</td>' +
        '<td class="mono ' + (net < 0 ? "dc-num-neg" : "dc-num-pos") + '">' + signed(net) + '</td>' +
        '<td class="mono">' + signed(c.positive) + ' / ' + signed(c.negative) + '</td>' +
        '<td class="mono">' + per.toFixed(1) + '</td>' +
        '<td>' + bandBadge(c.band) + '</td>';
      body.appendChild(tr);
    });
    $("statClassEmpty").hidden = rows.length > 0;
  }

  function exportStats() {
    fetch(API + "/deyu/stats/export?" + statsQuery(), { credentials: "include" })
      .then(function (r) {
        if (r.status === 401) {
          location.href = LOGIN;
          throw new Error("未登录或登录已过期");
        }
        if (!r.ok) {
          return r.json().then(function (j) {
            throw new Error((j && (j.message || j.error)) || "导出失败");
          }, function () {
            throw new Error("导出失败");
          });
        }
        return r.blob();
      })
      .then(function (blob) {
        var a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "全校德育统计_" + todayStr() + ".xlsx";
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
        toast("已导出 Excel", "ok");
      })
      .catch(errToast);
  }

  /* ---------------- 学生名单 / 寝室安排 ---------------- */
  function loadStudentsPage() {
    return loadRosterClasses().then(function () {
      renderRosterTable();
    }).catch(errToast);
  }

  function loadDormsPage() {
    return loadRosterClasses().then(function () {
      fillDormBuildingBtns();
      fillDormFloorBtns();
      if (!state.roster.dormLoaded) {
        return loadDormList();
      }
      renderDormView();
    }).catch(errToast);
  }

  function loadRosterClasses() {
    return api("/deyu/classes").then(function (j) {
      state.roster.classes = (j && j.data && j.data.items) || [];
      fillRosterClassSelect($("rosterClass"));
      fillRosterClassSelect($("dormClass"));
    });
  }

  function fillRosterClassSelect(sel) {
    var prev = sel.value;
    sel.innerHTML = '<option value="">请选择班级</option>';
    state.roster.classes.forEach(function (c) {
      var opt = document.createElement("option");
      opt.value = c.class_id;
      opt.textContent = (c.name || c.class_id) + "（" + (c.student_count || 0) + "人）";
      sel.appendChild(opt);
    });
    if (prev) sel.value = prev;
  }

  /* 楼栋横向按钮组 */
  function fillDormBuildingBtns() {
    var box = $("dormBuildingBtns");
    if (!box) return;
    box.innerHTML = DORM_BUILDING_IDS.map(function (b) {
      var on = b === state.roster.floorBuilding ? " on" : "";
      var g = DORM_BUILDING_GENDER[b] === "女" ? " girl" : " boy";
      return '<button type="button" class="seg' + on + " " + g + '" data-b="' + b +
        '" aria-pressed="' + (on ? "true" : "false") + '">' + b + ' 号楼' +
        '<span class="seg-sub">' + (DORM_BUILDING_GENDER[b] || "") + '寝</span></button>';
    }).join("");
  }

  /* 楼层横向按钮组 */
  function fillDormFloorBtns() {
    var box = $("dormFloorBtns");
    if (!box) return;
    box.innerHTML = DORM_FLOORS.map(function (f) {
      var on = f === state.roster.floorFloor ? " on" : "";
      return '<button type="button" class="seg sm' + on + '" data-f="' + f +
        '" aria-pressed="' + (on ? "true" : "false") + '">' + f + 'F' +
        '<span class="seg-sub">' + roomsPerFloor(f) + ' 间</span></button>';
    }).join("");
  }

  function uploadRoster(file, overwrite) {
    if (!file) return;
    var fd = new FormData();
    fd.append("file", file);
    if (overwrite) fd.append("overwrite", "true");
    $("rosterUploadBtn").disabled = true;
    fetch(API + "/deyu/students/import", {
      method: "POST", credentials: "include", body: fd
    }).then(function (r) {
      if (r.status === 401) { location.href = LOGIN; throw new Error("未登录或登录已过期"); }
      return r.json().then(function (j) {
        if (!j || j.code !== 0) throw new Error((j && (j.error || j.message)) || "导入失败");
        return j.data;
      });
    }).then(function (data) {
      renderImportResult(data);
      var msg = "导入完成：成功 " + data.ok_count + " 行";
      if (data.conflict_count) msg += "，冲突 " + data.conflict_count + " 行";
      if (data.failed_count) msg += "，错误 " + data.failed_count + " 行";
      toast(msg, data.failed_count ? "err" : "ok");
      if (state.roster.classId) loadRosterStudents(state.roster.classId).catch(errToast);
      loadRosterClasses().catch(errToast);
      if (!overwrite && data.conflicts && data.conflicts.length) {
        state.roster.pendingFile = file;
        openConflictModal(data.conflicts);
      } else {
        state.roster.pendingFile = null;
      }
    }).catch(errToast).then(function () {
      $("rosterUploadBtn").disabled = false;
      $("rosterFile").value = "";
    });
  }

  function renderImportResult(data) {
    var body = $("importBody");
    body.innerHTML = "";
    (data.rows || []).forEach(function (r) {
      var tr = el("tr");
      var badge;
      if (r.status === "ok") badge = '<span class="badge ok">成功</span>';
      else if (r.status === "conflict") badge = '<span class="badge warn">冲突</span>';
      else badge = '<span class="badge danger">错误</span>';
      tr.innerHTML =
        '<td class="mono">' + esc(r.row) + '</td>' +
        '<td>' + esc(r.class_id || "—") + '</td>' +
        '<td>' + esc(r.name || "—") + '</td>' +
        '<td class="mono">' + esc(r.student_no || "—") + '</td>' +
        '<td>' + badge + '</td>' +
        '<td class="focus-reason">' + esc(r.message || "") + '</td>';
      body.appendChild(tr);
    });
    state.roster.importErrors = data.errors || [];
    $("importBadge").textContent =
      "成功 " + (data.ok_count || 0) +
      " / 冲突 " + (data.conflict_count || 0) +
      " / 错误 " + (data.failed_count || 0) + " 行";
    var errBtn = $("importErrBtn");
    if (errBtn) {
      errBtn.hidden = !state.roster.importErrors.length;
      errBtn.onclick = downloadImportErrors;
    }
    $("importEmpty").hidden = !!(data.rows && data.rows.length);
  }

  /* ---------------- 导入错误明细导出（CSV，带 UTF-8 BOM） ---------------- */
  function csvCell(v) {
    var s = v == null ? "" : String(v);
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function downloadImportErrors() {
    var errors = state.roster.importErrors || [];
    if (!errors.length) return;
    var lines = ["行号,学号,姓名,原因"];
    errors.forEach(function (e) {
      lines.push([csvCell(e.row), csvCell(e.student_no), csvCell(e.name),
        csvCell(e.reason)].join(","));
    });
    var blob = new Blob(["\ufeff" + lines.join("\r\n")],
      { type: "text/csv;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "导入错误明细.csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  /* ---------------- 名单冲突确认 ---------------- */
  function openConflictModal(conflicts) {
    var body = $("conflictBody");
    body.innerHTML = "";
    conflicts.forEach(function (c) {
      var tr = el("tr");
      tr.innerHTML =
        '<td class="mono">' + esc(c.row) + '</td>' +
        '<td>' + esc(c.class_id || "—") + '</td>' +
        '<td class="mono">' + esc(c.student_no || c.student_id || "—") + '</td>' +
        '<td>' + esc(c.name || "—") + '</td>' +
        '<td><span class="badge warn">待确认</span></td>';
      body.appendChild(tr);
    });
    $("conflictText").textContent =
      "检测到 " + conflicts.length + " 名学生与现有名单冲突（见下表学号与姓名）。" +
      "请选择使用新上传的数据覆盖，或保留旧数据。";
    var m = $("conflictModal");
    m.hidden = false;
    function close(v) {
      m.hidden = true;
      $("conflictClose").onclick = null;
      $("conflictKeep").onclick = null;
      $("conflictOverwrite").onclick = null;
      return v;
    }
    $("conflictClose").onclick = function () {
      close("keep");
      state.roster.pendingFile = null;
    };
    $("conflictKeep").onclick = function () {
      close("keep");
      state.roster.pendingFile = null;
      toast("已保留旧数据", "ok");
    };
    $("conflictOverwrite").onclick = function () {
      close("overwrite");
      var file = state.roster.pendingFile;
      state.roster.pendingFile = null;
      if (file) uploadRoster(file, true);
    };
  }

  function previewNumbering() {
    var cid = $("rosterClass").value;
    if (!cid) { toast("请先选择班级", "err"); return Promise.resolve(); }
    var width = parseInt($("numberWidth").value, 10) || 2;
    return apiJson("/deyu/students/numbering/preview", "POST", {
      class_id: cid, prefix: $("numberPrefix").value.trim(), width: width
    }).then(function (j) {
      state.roster.numbering = j.data;
      renderNumbering(j.data);
    }).catch(errToast);
  }

  function renderNumbering(data) {
    var body = $("numberBody");
    body.innerHTML = "";
    var items = (data && data.items) || [];
    items.forEach(function (it) {
      var tr = el("tr");
      var badge;
      if (it.skipped) badge = '<span class="badge">已有学号</span>';
      else if (it.conflict) badge = '<span class="badge danger">冲突</span>';
      else badge = '<span class="badge warn">待写入</span>';
      tr.innerHTML =
        '<td class="mono">' + esc(it.student_no) + '</td>' +
        '<td class="mono">' + esc(it.student_id) + '</td>' +
        '<td>' + esc(it.name) + '</td>' +
        '<td>' + badge + '</td>';
      body.appendChild(tr);
    });
    var rule = "规则：" + ((data && data.rule) || "—");
    if (data && data.conflict_count) rule += " · 冲突 " + data.conflict_count + " 项，请调整前缀";
    $("numberRule").textContent = rule;
    $("numberEmpty").hidden = items.length > 0;
    var pending = items.filter(function (it) { return !it.skipped && !it.conflict; });
    $("numberApply").disabled = !pending.length || !!(data && data.conflict_count);
  }

  function applyNumbering() {
    var data = state.roster.numbering;
    if (!data) return;
    var items = (data.items || []).filter(function (it) { return !it.skipped; })
      .map(function (it) {
        return { student_id: it.student_id, student_no: it.student_no };
      });
    if (!items.length) { toast("没有需要写入的学号", "err"); return; }
    $("numberApply").disabled = true;
    apiJson("/deyu/students/numbering/apply", "POST",
            { class_id: data.class_id, items: items }).then(function (j) {
      var d = j.data || {};
      toast("已写入 " + (d.updated || 0) + " 个学号，跳过 " + (d.skipped || 0) + " 个已有学号", "ok");
      return previewNumbering();
    }).catch(function (e) {
      $("numberApply").disabled = false;
      errToast(e);
    });
  }

  /* ---------------- 政教处 · 楼层剖面 ---------------- */
  function loadDormList() {
    return api("/deyu/dorms").then(function (j) {
      var items = (j && j.data) || [];
      state.roster.dorms = items;
      state.roster.dormLoaded = true;
      var byRoom = {};
      items.forEach(function (d) {
        if (d.room_no) byRoom[String(d.room_no)] = d;
      });
      state.roster.dormByRoomNo = byRoom;
      renderDormView();
      return items;
    });
  }

  /* 四位数房号 "3101" → {building,floor,seq,roomNo}；非 boarding 楼栋/楼层返回 null */
  function parseRoomNo(s) {
    s = String(s == null ? "" : s).trim();
    if (s.length === 4 && /^\d{4}$/.test(s)) {
      var b = s.charAt(0), f = s.charAt(1);
      if (DORM_BUILDING_IDS.indexOf(b) >= 0 && DORM_FLOORS.indexOf(f) >= 0) {
        return { building: b, floor: f, seq: parseInt(s.slice(2), 10), roomNo: s };
      }
    }
    return null;
  }

  /* 当前 (楼栋, 楼层) 的真实平面布局
     · 3/4 号楼（男）：左「东」右「西」，上排奇数正序、下排偶数正序，洗漱间插下排第 3 间后
     · 5/6 号楼（女）：左「西」右「东」，上排偶数反序、下排奇数反序，洗漱间插上排约 3/4 处
     每层 1 层 27 间、2-6 层 28 间，洗漱间不占房号 */
  function floorLayout(building, floor) {
    var n = roomsPerFloor(floor);
    var male = DORM_BUILDING_GENDER[building] === "男";
    var odds = [], evens = [];
    for (var i = 1; i <= n; i++) {
      if (i % 2 === 1) odds.push(i); else evens.push(i);
    }
    var topArr, botArr;
    if (male) {
      topArr = odds.slice();
      botArr = evens.slice();
      botArr.splice(3, 0, { wash: true });
    } else {
      topArr = evens.slice().reverse();
      botArr = odds.slice().reverse();
      topArr.splice(Math.max(1, Math.round(topArr.length * 0.78)), 0, { wash: true });
    }
    function norm(arr, row) {
      return arr.map(function (v) {
        if (v && v.wash) return { wash: true, row: row };
        return { seq: v, row: row, roomNo: building + floor + pad2(v) };
      });
    }
    var top = norm(topArr, 0), bottom = norm(botArr, 1);
    var rooms = [];
    top.concat(bottom).forEach(function (it) { if (!it.wash) rooms.push(it); });
    return { n: n, male: male, top: top, bottom: bottom, rooms: rooms };
  }

  function rowWidth(items) {
    var w = 0;
    items.forEach(function (it) { w += it.wash ? PLAN.washW : PLAN.roomW; });
    return w;
  }

  /* 当前楼层每间入住情况：occupied 取寝室字典（全校口径），students 为选中班级的明细 */
  function floorOccupancy(building, floor) {
    var layout = floorLayout(building, floor);
    var bySeq = {};
    var totalOcc = 0;
    layout.rooms.forEach(function (r) {
      var rec = state.roster.dormByRoomNo[r.roomNo];
      var occupied = rec && rec.occupied != null ? (parseInt(rec.occupied, 10) || 0) : 0;
      bySeq[r.seq] = { roomNo: r.roomNo, students: [], occupied: occupied };
      totalOcc += occupied;
    });
    (state.roster.students || []).forEach(function (s) {
      var p = parseRoomNo(s.dorm);
      if (p && p.building === building && p.floor === floor && bySeq[p.seq]) {
        bySeq[p.seq].students.push(s);
      }
    });
    // 未登记的寝室没有字典统计，用本批学生数兜底
    layout.rooms.forEach(function (r) {
      var it = bySeq[r.seq];
      if (!state.roster.dormByRoomNo[r.roomNo] && it.students.length > it.occupied) {
        totalOcc += it.students.length - it.occupied;
        it.occupied = it.students.length;
      }
    });
    return {
      layout: layout, bySeq: bySeq, totalOcc: totalOcc,
      hasClass: !!state.roster.classId
    };
  }

  function roomCapacityFor(roomNo) {
    var rec = state.roster.dormByRoomNo[roomNo];
    if (rec) {
      var cap = parseInt(rec.capacity, 10);
      if (cap > 0) return cap;
    }
    return 6;
  }

  function loadRosterStudents(cid) {
    state.roster.classId = cid || "";
    state.roster.checked = {};
    state.roster.picked = {};
    state.roster.pendingFile = null;
    if (!cid) {
      state.roster.students = [];
      renderRosterTable();
      renderDormView();
      return Promise.resolve([]);
    }
    return api("/deyu/students?class_id=" + encodeURIComponent(cid)).then(function (j) {
      state.roster.students = (j && j.data && j.data.items) || [];
      renderRosterTable();
      renderDormView();
      return state.roster.students;
    });
  }

  function renderRosterTable() {
    var body = $("rosterBody");
    if (!body) return;
    var items = state.roster.students || [];
    body.innerHTML = items.map(function (s, i) {
      return '<tr>' +
        '<td class="mono">' + (i + 1) + '</td>' +
        '<td><input type="checkbox" data-pick value="' + esc(s.student_id) + '"' +
        (state.roster.picked[s.student_id] ? ' checked' : '') + '></td>' +
        '<td class="mono">' + esc(s.student_no || s.student_id) + '</td>' +
        '<td>' + esc(s.name) + '</td>' +
        '<td>' + esc(s.gender || "") + '</td>' +
        '<td>' + esc(s.major || "") + '</td>' +
        '<td>' + esc(s.grade || "") + '</td>' +
        '<td>' + esc(s.class_id || "") + '</td>' +
        '<td>' + esc(s.dorm || "") + '</td>' +
        '<td>' + esc(s.boarding_type || "") + '</td>' +
        '<td>' + esc(s.guardian_name || "") + '</td>' +
        '<td>' + esc(s.guardian_relation || "") + '</td>' +
        '<td class="mono">' + esc(s.guardian_phone || "") + '</td>' +
        '<td>' + esc(s.bed_no || "") + '</td>' +
        '<td>' + esc(s.address || "") + '</td>' +
        '<td>' + esc(s.status || "") + '</td>' +
        '<td><div class="row-actions">' +
        '<button type="button" class="btn sm ghost" data-stu-edit="' +
        esc(s.student_id) + '">编辑</button>' +
        '<button type="button" class="btn sm danger" data-stu-del="' +
        esc(s.student_id) + '">删除</button>' +
        '</div></td>' +
        '</tr>';
    }).join("");
    $("rosterStuBadge").textContent = items.length + " 人";
    $("rosterEmpty").textContent = state.roster.classId
      ? "该班级暂无学生，可上传名单导入" : "选择班级后加载学生名单";
    $("rosterEmpty").hidden = items.length > 0;
    updateRosterSelection();
  }

  function pickedStudents() {
    return Object.keys(state.roster.picked).filter(function (k) {
      return state.roster.picked[k];
    });
  }

  function updateRosterSelection() {
    var ids = pickedStudents();
    var total = (state.roster.students || []).length;
    $("rosterDelete").disabled = !ids.length;
    $("rosterSelHint").textContent = ids.length ? ("已选 " + ids.length + " 人") : "未选择学生";
    $("rosterPickAll").checked = total > 0 && ids.length === total;
    $("rosterPickAll").indeterminate = ids.length > 0 && ids.length < total;
  }

  function togglePickAll(checked) {
    state.roster.picked = {};
    if (checked) {
      (state.roster.students || []).forEach(function (s) {
        state.roster.picked[s.student_id] = true;
      });
    }
    renderRosterTable();
  }

  function removeRosterStudents(ids) {
    var cid = state.roster.classId;
    if (!cid || !ids.length) return Promise.resolve();
    return openConfirm({
      title: "删除学生",
      text: "确定删除选中的 " + ids.length + " 名学生？删除后不可恢复。",
      okText: "删除"
    }).then(function (ok) {
      if (!ok) return;
      return apiJson("/deyu/students/delete", "POST",
                     { class_id: cid, student_ids: ids }).then(function (j) {
        var d = j.data || {};
        toast("已删除 " + (d.deleted || 0) + " 名学生", "ok");
        return loadRosterStudents(cid).then(function () {
          return loadRosterClasses();
        });
      });
    }).catch(errToast);
  }

  function selectedClass() {
    var cid = String(state.roster.classId || "");
    var hit = (state.roster.classes || []).filter(function (c) {
      return String(c.class_id) === cid;
    })[0];
    return hit || null;
  }

  function openClassEditForm() {
    var c = selectedClass();
    if (!c) {
      toast("请先选择班级", "err");
      return;
    }
    openForm({
      title: "编辑班级：" + c.class_id,
      fields: [
        { name: "class_id", label: "班级编号", value: c.class_id, readonly: true },
        { name: "name", label: "班级名称", value: c.name || "", placeholder: "留空默认「编号+班」" },
        { name: "grade", label: "年级", value: c.grade || "" }
      ],
      tip: "班级编号不可修改；名称与年级保存后立即生效。",
      onSubmit: function (v) {
        return apiJson("/deyu/classes/update", "POST", {
          class_id: c.class_id, name: v.name, grade: v.grade
        }).then(function () {
          toast("班级已更新", "ok");
          return loadRosterClasses();
        });
      }
    });
  }

  function deleteClass() {
    var c = selectedClass();
    if (!c) {
      toast("请先选择班级", "err");
      return;
    }
    return openConfirm({
      title: "删除班级",
      text: "确定删除 " + (c.name || c.class_id) + "？班内仍有学生时无法删除。",
      okText: "删除"
    }).then(function (ok) {
      if (!ok) return;
      return apiJson("/deyu/classes/delete", "POST", { class_id: c.class_id }).then(function () {
        toast("班级已删除", "ok");
        state.roster.classId = "";
        state.roster.students = [];
        state.roster.picked = {};
        return loadRosterClasses().then(function () {
          $("rosterClass").value = "";
          renderRosterTable();
        });
      });
    }).catch(errToast);
  }

  function openClassForm() {
    openForm({
      title: "新增班级",
      fields: [
        { name: "class_id", label: "班级编号", required: true, placeholder: "如 2403" },
        { name: "name", label: "班级名称", placeholder: "留空默认「编号+班」" },
        { name: "grade", label: "年级", placeholder: "如 2024" }
      ],
      tip: "班级编号创建后作为学生归属班级，不可重复。",
      onSubmit: function (v) {
        return apiJson("/deyu/classes/create", "POST", {
          class_id: v.class_id, name: v.name, grade: v.grade
        }).then(function (j) {
          var cid = (j.data && j.data.class_id) || v.class_id;
          toast("班级已创建", "ok");
          return loadRosterClasses().then(function () {
            $("rosterClass").value = cid;
            return loadRosterStudents(cid);
          });
        });
      }
    });
  }

  function openStudentEditForm(sid) {
    var s = (state.roster.students || []).filter(function (x) {
      return String(x.student_id) === sid;
    })[0];
    if (!s) {
      toast("未找到该学生", "err");
      return;
    }
    openForm({
      title: "编辑学生：" + s.name, wide: true,
      fields: [
        { name: "class_id", label: "班级", readonly: true, value: s.class_id },
        { name: "student_no", label: "学号", readonly: true, value: s.student_no || "" },
        { name: "name", label: "姓名", required: true, value: s.name || "" },
        { name: "gender", label: "性别", type: "select", required: true, value: s.gender || "",
          options: [{ v: "男", t: "男" }, { v: "女", t: "女" }] },
        { name: "major", label: "专业", value: s.major || "" },
        { name: "grade", label: "年级", value: s.grade || "" },
        { name: "dorm", label: "宿舍号", value: s.dorm || "" },
        { name: "boarding_type", label: "住宿类型", type: "select", value: s.boarding_type || "",
          options: [{ v: "住校", t: "住校" }, { v: "走读", t: "走读" }] },
        { name: "bed_no", label: "床位号", value: s.bed_no || "" },
        { name: "guardian_name", label: "家长姓名", value: s.guardian_name || "" },
        { name: "guardian_relation", label: "家长关系", value: s.guardian_relation || "" },
        { name: "guardian_phone", label: "家长电话", value: s.guardian_phone || "" },
        { name: "phone", label: "学生电话", value: s.phone || "" },
        { name: "address", label: "家庭住址", full: true, value: s.address || "" },
        { name: "status", label: "状态", type: "select", value: s.status || "在读",
          options: ["在读", "休学", "毕业", "退学"].map(function (t) { return { v: t, t: t }; }) }
      ],
      tip: "学号与班级不可在此修改（学号用「学号编排」，跨班用「名单导入」）；保存后立即生效。",
      onSubmit: function (v) {
        v.class_id = s.class_id;
        v.student_id = s.student_id;
        return apiJson("/deyu/students/update", "POST", v).then(function () {
          toast("学生已更新", "ok");
          return loadRosterStudents(s.class_id).then(function () {
            return loadRosterClasses();
          });
        });
      }
    });
  }

  function openStudentForm() {
    var cid = state.roster.classId;
    if (!cid) {
      toast("请先选择班级", "err");
      return;
    }
    var clsOpts = state.roster.classes.map(function (c) {
      return { v: c.class_id, t: (c.name || c.class_id) + "（" + (c.student_count || 0) + "人）" };
    });
    openForm({
      title: "新增学生", wide: true,
      fields: [
        { name: "class_id", label: "班级", type: "select", required: true, value: cid, options: clsOpts },
        { name: "student_no", label: "学号", placeholder: "可留空，系统自动生成" },
        { name: "name", label: "姓名", required: true },
        { name: "gender", label: "性别", type: "select", required: true, value: "",
          options: [{ v: "", t: "请选择" }, { v: "男", t: "男" }, { v: "女", t: "女" }] },
        { name: "major", label: "专业" },
        { name: "grade", label: "年级" },
        { name: "dorm", label: "宿舍号" },
        { name: "boarding_type", label: "住宿类型", type: "select",
          options: [{ v: "住校", t: "住校" }, { v: "走读", t: "走读" }] },
        { name: "bed_no", label: "床位号" },
        { name: "guardian_name", label: "家长姓名" },
        { name: "guardian_relation", label: "家长关系" },
        { name: "guardian_phone", label: "家长电话" },
        { name: "address", label: "家庭住址", full: true },
        { name: "phone", label: "学生电话" },
        { name: "status", label: "状态", type: "select", value: "在读",
          options: ["在读", "休学", "毕业", "退学"].map(function (s) { return { v: s, t: s }; }) }
      ],
      tip: "姓名、性别、班级为必填项；学号留空时自动生成。",
      onSubmit: function (v) {
        return apiJson("/deyu/students/create", "POST", v).then(function (j) {
          var target = (j.data && j.data.class_id) || v.class_id;
          toast("学生已添加", "ok");
          $("rosterClass").value = target;
          return loadRosterClasses().then(function () {
            return loadRosterStudents(target);
          });
        });
      }
    });
  }

  var DORM_TABLE_HEAD =
    '<th style="width:34px"></th><th>学号</th><th>姓名</th><th>性别</th><th>床位号</th>' +
    '<th>班级</th><th>家长</th><th>家长电话</th><th>操作</th>';

  /* 上半区统一刷新：楼层平面图 + 班级寝室侧边栏 + 寝室详情 */
  function renderDormView() {
    if (state.view !== "dorms") return;
    renderFloorPlan();
    renderClassPanel();
    renderDormDetail();
  }

  /* 当前选中班级的男 / 女生寝室号（按 students.dorm 归集） */
  function classRoomList() {
    var male = [], female = [];
    (state.roster.students || []).forEach(function (s) {
      var p = parseRoomNo(s.dorm);
      if (!p) return;
      var arr = DORM_BUILDING_GENDER[p.building] === "女" ? female : male;
      if (arr.indexOf(p.roomNo) < 0) arr.push(p.roomNo);
    });
    male.sort();
    female.sort();
    return { male: male, female: female };
  }

  function renderClassPanel() {
    var box = $("dormClassPanel");
    if (!box) return;
    var badge = $("dormClassBadge");
    var cid = state.roster.classId;
    if (!cid) {
      badge.textContent = "未选班级";
      box.innerHTML = '<div class="dorm-side-empty"><b>选择班级后显示</b>' +
        '<p>平面图中该班寝室会以红色外框标注，此处列出男、女生寝室号。</p></div>';
      return;
    }
    var list = classRoomList();
    var total = list.male.length + list.female.length;
    badge.textContent = total + " 间";
    function chips(arr) {
      if (!arr.length) return '<p class="side-none">暂无</p>';
      return '<div class="room-chips">' + arr.map(function (r) {
        return '<button type="button" class="room-chip" data-goto="' + esc(r) + '">' +
          esc(r) + '</button>';
      }).join("") + '</div>';
    }
    box.innerHTML =
      '<div class="side-block">' +
        '<div class="side-title">男生寝室<span class="count">' + list.male.length + ' 间</span></div>' +
        chips(list.male) +
      '</div>' +
      '<div class="side-block">' +
        '<div class="side-title">女生寝室<span class="count">' + list.female.length + ' 间</span></div>' +
        chips(list.female) +
      '</div>' +
      (total ? '<p class="side-tip">点击寝室号可跳转到对应楼层</p>' : "");
  }

  /* 楼层剖面 · 建筑平面图尺寸（单位 px，viewBox 坐标） */
  var PLAN = {
    roomW: 56, roomH: 52, corrH: 44, stairW: 46, washW: 46,
    padX: 30, padTop: 44, padBottom: 32
  };

  /* 寝室床位格：按容量等分，已住实心、空位浅底 */
  function planBeds(x, y, w, occ, cap, isGirl) {
    var n = Math.max(cap || 0, 1);
    var gap = 2;
    var sw = Math.floor((w - 12 - (n - 1) * gap) / n);
    if (sw < 2) sw = 2;
    var total = n * sw + (n - 1) * gap;
    var sx = x + (w - total) / 2;
    var out = [];
    for (var i = 0; i < n; i++) {
      out.push('<rect x="' + (sx + i * (sw + gap)) + '" y="' + y + '" width="' + sw +
        '" height="6" rx="1.2" fill="' +
        (i < occ ? (isGirl ? "#C9787A" : "#6B87C4") : "#E4DED0") + '"/>');
    }
    return out.join("");
  }

  /* 单个寝室区块
     occ=实际入住人数（全校口径），students=选中班级的明细，classOn=是否已选班级 */
  function planRoom(r, x, y, students, occ, cap, reg, sel, isGirl, inClass, classOn) {
    var full = cap > 0 && occ >= cap;
    var fill, stroke, sw, ink;
    if (sel) { fill = "#FCEDEA"; stroke = "#C62828"; sw = 2.6; ink = "#2A2823"; }
    else if (!classOn) {
      // 未选班级：统一灰色底，但保留实际入住人数
      if (occ > 0) { fill = "#F6F3EA"; stroke = "#C9C2B2"; sw = 1.2; ink = "#4A4438"; }
      else { fill = "#FDFCF8"; stroke = "#DCD5C6"; sw = 1.1; ink = "#9A9386"; }
    }
    else if (full) { fill = "#FBEAE8"; stroke = "#C86A5E"; sw = 1.3; ink = "#2A2823"; }
    else if (occ > 0) {
      fill = isGirl ? "#FDF1EF" : "#EFF3F9";
      stroke = isGirl ? "#D8A0A0" : "#A9B7D2"; sw = 1.1; ink = "#2A2823";
    } else { fill = "#FDFCF8"; stroke = "#DCD5C6"; sw = 1.1; ink = "#8C887D"; }
    var dash = reg ? "" : ' stroke-dasharray="5 3"';
    var g = ['<g class="dorm-room' + (sel ? " on" : "") + '" data-seq="' + r.seq +
      '" data-roomno="' + esc(r.roomNo) + '" tabindex="0" role="button" aria-label="' +
      esc(r.roomNo + " 已住 " + occ + " 人 / 容量 " + cap) + '">'];
    g.push('<rect class="room-fill" x="' + x + '" y="' + (y + 1) + '" width="' +
      PLAN.roomW + '" height="' + (PLAN.roomH - 2) + '" fill="' + fill + '" stroke="' +
      stroke + '" stroke-width="' + sw + '"' + dash + '/>');
    if (inClass && !sel) {
      g.push('<rect class="room-mark" x="' + (x + 2.5) + '" y="' + (y + 3.5) + '" width="' +
        (PLAN.roomW - 5) + '" height="' + (PLAN.roomH - 7) + '" rx="2" fill="none" ' +
        'stroke="#D33A2C" stroke-width="2" pointer-events="none"/>');
    }
    g.push('<text x="' + (x + PLAN.roomW / 2) + '" y="' + (y + 20) + '" text-anchor="middle" ' +
      'font-size="11.5" font-weight="600" letter-spacing=".3" fill="' + ink + '">' +
      esc(r.roomNo) + '</text>');
    g.push('<text x="' + (x + PLAN.roomW / 2) + '" y="' + (y + 31) + '" text-anchor="middle" ' +
      'font-size="9" fill="' + (occ ? "#5F594E" : "#B6B0A3") + '">' + occ + '/' + cap + '</text>');
    g.push(planBeds(x, y + 36, PLAN.roomW, occ, cap, isGirl && classOn));
    g.push('<title>' + esc(r.roomNo + " · " + (isGirl ? "女生寝室" : "男生寝室") +
      " · 已住 " + occ + "/" + cap + (reg ? "" : " · 未登记（分配时自动补登记）")) + '</title>');
    g.push('</g>');
    return g.join("");
  }

  /* 楼梯间：两端竖向楼梯，含踏步线与竖排标注 */
  function planStair(x, y, w, h, isEntry) {
    var out = [];
    out.push('<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h +
      '" fill="' + (isEntry ? "#FBF2D9" : "#F5F1E6") + '" stroke="#D8D2C2" stroke-width="1"/>');
    var sx = x + 8, ex = x + w - 8, mid = x + w / 2;
    for (var yy = y + 12; yy < y + h - 8; yy += 9) {
      out.push('<line x1="' + sx + '" y1="' + yy + '" x2="' + (mid - 3) + '" y2="' + yy +
        '" stroke="#DFD9C9" stroke-width="1"/>');
      out.push('<line x1="' + (mid + 3) + '" y1="' + yy + '" x2="' + ex + '" y2="' + yy +
        '" stroke="#DFD9C9" stroke-width="1"/>');
    }
    out.push('<line x1="' + mid + '" y1="' + (y + 10) + '" x2="' + mid + '" y2="' + (y + h - 8) +
      '" stroke="#CFC8B6" stroke-width="1"/>');
    out.push('<text x="' + mid + '" y="' + (y + h / 2) +
      '" transform="rotate(-90 ' + mid + ' ' + (y + h / 2) + ')" text-anchor="middle" ' +
      'font-size="11" font-weight="600" fill="' + (isEntry ? "#8A6D3B" : "#8C887D") +
      '" letter-spacing="2" stroke="#F7F4EB" stroke-width="3" paint-order="stroke">楼梯间</text>');
    return out.join("");
  }

  /* 楼层剖面 SVG 渲染：外墙 + 两端楼梯间 + 中央走廊 + 两侧对向寝室 */
  function renderFloorPlan() {
    var wrap = $("dormPlanScroll");
    if (!wrap) return;
    var building = DORM_BUILDING_IDS.indexOf(state.roster.floorBuilding) >= 0
      ? state.roster.floorBuilding : "3";
    var floor = DORM_FLOORS.indexOf(state.roster.floorFloor) >= 0
      ? state.roster.floorFloor : "1";
    state.roster.floorBuilding = building;
    state.roster.floorFloor = floor;

    var oc = floorOccupancy(building, floor);
    var layout = oc.layout;
    var isGirl = DORM_BUILDING_GENDER[building] === "女";

    var roomW = PLAN.roomW, roomH = PLAN.roomH, corrH = PLAN.corrH, stairW = PLAN.stairW;
    var topW = rowWidth(layout.top), botW = rowWidth(layout.bottom);
    var innerW = Math.max(topW, botW);
    var xL = PLAN.padX;
    var xRooms = xL + stairW;
    var xRoomEnd = xRooms + innerW;
    var xR = xRoomEnd + stairW;
    var W = xR + PLAN.padX;
    var yTop = PLAN.padTop;
    var yCorr = yTop + roomH;
    var ySouth = yCorr + corrH;
    var yBottom = ySouth + roomH;
    var H = yBottom + PLAN.padBottom;
    var cy = yCorr + corrH / 2;

    var p = [];
    p.push('<svg class="dorm-floor-svg" viewBox="0 0 ' + W + ' ' + H +
      '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="' +
      esc(building + "号楼" + floor + "层平面图") + '">');
    p.push('<defs><pattern id="dormCorrHatch" width="9" height="9" patternUnits="userSpaceOnUse" ' +
      'patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="9" stroke="#E7DCC0" ' +
      'stroke-width="1.2"/></pattern></defs>');
    p.push('<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="#FFFFFF"/>');

    /* 图签：楼层标题 + 北向 + 间数 */
    p.push('<text x="' + xL + '" y="27" font-size="12.5" font-weight="700" fill="#4A0C0C" ' +
      'letter-spacing="1.4">' + esc(building + " 号楼 · " + floor + "F 平面示意") + '</text>');
    var nX = W - xL - 4;
    p.push('<text x="' + (nX - 14) + '" y="27" text-anchor="end" font-size="10.5" fill="#9A9386">' +
      esc((isGirl ? "女生" : "男生") + "寝室 · 共 " + layout.n + " 间") + '</text>');
    p.push('<g transform="translate(' + nX + ',18)"><path d="M0,-8 L4.4,4.6 L0,2 L-4.4,4.6 Z" ' +
      'fill="#4A0C0C"/></g>');

    /* 建筑外墙 */
    p.push('<rect x="' + xL + '" y="' + yTop + '" width="' + (xR - xL) + '" height="' +
      (yBottom - yTop) + '" fill="#FEFDFA" stroke="#A79C84" stroke-width="2.4"/>');

    /* 东西向标注（男楼左东右西，女楼左西右东） */
    var posL = layout.male ? "东" : "西";
    var posR = layout.male ? "西" : "东";
    p.push('<text x="' + (xL / 2 + 1) + '" y="' + (cy + 5) + '" text-anchor="middle" ' +
      'font-size="11.5" font-weight="700" fill="#C0BCAE">' + posL + '</text>');
    p.push('<text x="' + (W - xL / 2 - 1) + '" y="' + (cy + 5) + '" text-anchor="middle" ' +
      'font-size="11.5" font-weight="700" fill="#C0BCAE">' + posR + '</text>');

    /* 两端楼梯间 */
    p.push(planStair(xL, yTop, stairW, yBottom - yTop, floor === "1"));
    p.push(planStair(xRoomEnd, yTop, stairW, yBottom - yTop, false));

    /* 中央走廊 */
    p.push('<rect x="' + xRooms + '" y="' + yCorr + '" width="' + innerW + '" height="' +
      corrH + '" fill="url(#dormCorrHatch)" stroke="#D8CBA8" stroke-width="1"/>');
    p.push('<text x="' + (xRooms + innerW / 2) + '" y="' + (cy + 5) + '" text-anchor="middle" ' +
      'font-size="12" font-weight="600" fill="#8A6D3B" letter-spacing="6" stroke="#FEFDFA" ' +
      'stroke-width="5" paint-order="stroke">走廊</text>');
    p.push('<text x="' + (xRooms + 14) + '" y="' + (cy + 4) + '" font-size="11" fill="#B9A87F">◀</text>');
    p.push('<text x="' + (xRoomEnd - 14) + '" y="' + (cy + 4) + '" text-anchor="end" ' +
      'font-size="11" fill="#B9A87F">▶</text>');

    /* 两排区块（寝室 + 公共洗漱间），整排居中于外墙 */
    function renderRow(items, y) {
      var x = xRooms + (innerW - rowWidth(items)) / 2;
      items.forEach(function (it) {
        if (it.wash) {
          var w = PLAN.washW;
          p.push('<g class="dorm-room is-void">' +
            '<rect x="' + x + '" y="' + (y + 1) + '" width="' + w + '" height="' + (roomH - 2) +
            '" fill="#F3F1EA" stroke="#CFC8B6" stroke-dasharray="4 3"/>' +
            '<text x="' + (x + w / 2) + '" y="' + (y + roomH / 2) +
            '" transform="rotate(-90 ' + (x + w / 2) + ' ' + (y + roomH / 2) + ')" ' +
            'text-anchor="middle" font-size="8" font-weight="600" fill="#8C887D" ' +
            'letter-spacing="0">公共洗漱间</text>' +
            '<title>公共洗漱间（不占寝室房号）</title></g>');
          x += w;
          return;
        }
        var cell = oc.bySeq[it.seq] || { students: [], occupied: 0 };
        var students = cell.students || [];
        var occ = cell.occupied || 0;
        var cap = roomCapacityFor(it.roomNo);
        var reg = !!state.roster.dormByRoomNo[it.roomNo];
        var sel = (state.roster.floorSeq === it.seq);
        var inClass = !!state.roster.classId && students.length > 0;
        p.push(planRoom(it, x, y, students, occ, cap, reg, sel, isGirl, inClass,
          oc.hasClass));
        x += roomW;
      });
    }
    renderRow(layout.top, yTop);
    renderRow(layout.bottom, ySouth);

    if (floor === "1") {
      var ex = xL + stairW / 2;
      p.push('<path d="M' + ex + ',' + (yBottom + 18) + ' L' + ex + ',' + (yBottom + 4) +
        '" stroke="#4A0C0C" stroke-width="1.5"/>');
      p.push('<path d="M' + (ex - 4.5) + ',' + (yBottom + 8) + ' L' + ex + ',' + (yBottom + 2) +
        ' L' + (ex + 4.5) + ',' + (yBottom + 8) + '" fill="none" stroke="#4A0C0C" stroke-width="1.5"/>');
      p.push('<text x="' + (ex + 10) + '" y="' + (yBottom + 14) + '" font-size="10" ' +
        'font-weight="600" fill="#4A0C0C">入口</text>');
    }

    p.push('</svg>');
    wrap.innerHTML = p.join("");
    $("dormPlanEmpty").hidden = true;

    $("dormPlanBadge").textContent =
      building + "号楼 " + floor + " 层 · " + layout.n + " 间 · 已住 " + oc.totalOcc + " 人";
    if (state.roster.dormLoaded) {
      $("dormPlanFoot").innerHTML =
        '<span class="dorm-legend">' +
        '<span><i style="background:#FDFCF8"></i>空置</span>' +
        '<span><i style="background:#EFF3F9;border-color:#A9B7D2"></i>男生已住</span>' +
        '<span><i style="background:#FDF1EF;border-color:#D8A0A0"></i>女生已住</span>' +
        '<span><i style="background:#FBEAE8;border-color:#C86A5E"></i>满员</span>' +
        '<span><i style="background:#FCEDEA;border-color:#C62828"></i>已选中</span>' +
        '<span><i style="background:#FDFCF8;border-style:dashed"></i>未登记</span>' +
        '<span><i style="background:#F3F1EA;border-style:dashed"></i>公共洗漱间</span>' +
        '</span>' +
        '<span class="hint">本层已登记 ' + registeredInFloor(building, floor) + ' 间</span>';
    } else {
      $("dormPlanFoot").textContent = "寝室字典加载中…";
    }
    renderDormDetail();
  }

  function registeredInFloor(building, floor) {
    var n = 0;
    (state.roster.dorms || []).forEach(function (d) {
      var p = parseRoomNo(d.room_no);
      if (p && p.building === building && p.floor === floor) n++;
    });
    return n;
  }

  /* 下半区：寝室详情 + 学生管理 */
  function renderDormDetail() {
    var body = $("dormDetailBody");
    if (!body) return;
    var title = $("dormDetailTitle"), badge = $("dormDetailBadge");
    var building = state.roster.floorBuilding;
    var floor = state.roster.floorFloor;
    var seq = state.roster.floorSeq;

    if (!seq) {
      title.textContent = "寝室详情";
      badge.textContent = "未选择";
      body.innerHTML =
        '<div class="empty-state"><b>点击楼层剖面中的寝室</b>' +
        '<p>选中任意寝室后，展示该寝室内已入住学生的完整信息，并可进行分配、移出、编辑与删除。</p></div>';
      state.roster.dormRem = null;
      return;
    }

    var oc = floorOccupancy(building, floor);
    var room = (oc.bySeq && oc.bySeq[seq]) || { students: [], occupied: 0 };
    var students = room.students || [];
    var roomNo = room.roomNo;
    var cap = roomCapacityFor(roomNo);
    var classOn = !!state.roster.classId;
    // 入住人数一律取实际值（寝室字典全校口径），不随班级选择变化
    var occ = parseInt(room.occupied, 10) || 0;
    var reg = !!state.roster.dormByRoomNo[roomNo];
    // 余量优先取登记寝室的全校口径（含跨班）；未登记则按本批学生推算
    var regRem = reg ? state.roster.dormByRoomNo[roomNo].remaining : undefined;
    var rem = (regRem != null && regRem >= 0)
      ? Math.max(regRem, 0)
      : Math.max(cap - occ, 0);
    var gender = DORM_BUILDING_GENDER[building] || "";
    var genderLabel = gender === "男" ? "男生寝室" : (gender === "女" ? "女生寝室" : "不限性别");
    state.roster.dormRem = rem;
    state.roster.dormCap = cap;

    title.textContent = roomNo + " 寝室";
    badge.textContent = genderLabel;

    var totalOcc = occ;
    var metaParts = [
      esc(building + "号楼 " + floor + " 层"),
      genderLabel,
      "容量 " + cap,
      "已住 " + totalOcc + "/" + cap,
      rem > 0 ? "余 " + rem + " 床" : "满员",
      (reg ? "已登记" : "未登记（分配时自动补登记）")
    ];

    var infoHtml =
      '<div class="dorm-info">' +
        '<div class="dorm-room-big">' + esc(roomNo) + '</div>' +
        '<div class="dorm-room-meta">' +
          metaParts.join(" · ") +
        '</div>' +
      '</div>' +
      '<div class="toolbar dorm-ops">' +
        '<button type="button" class="btn primary" id="dormAssignBtn">分配到本寝</button>' +
        '<button type="button" class="btn danger" id="dormUnassignBtn">移出本寝</button>' +
        '<span class="hint" id="dormInfoHint"></span>' +
      '</div>';

    // 未入住：本班中完全没有寝室（students.dorm 为空）的学生；已住本寝或他寝都不算
    // 同时按寝室性别收敛，避免男寝里列出女生（后端会以「性别不符」拒绝）
    var roomGender = DORM_BUILDING_GENDER[building] || "";
    var others = (state.roster.students || []).filter(function (s) {
      if (String(s.dorm == null ? "" : s.dorm).trim()) return false;
      if (roomGender && s.gender && s.gender !== roomGender) return false;
      return true;
    });

    var outBlock = classOn
      ? '<div class="dorm-block dorm-block-gap">' +
          '<div class="block-title">未入住学生 <span class="count">' + others.length + " 名" +
            (roomGender ? " · 仅" + roomGender + "生" : "") + '</span></div>' +
          '<div class="tbl-scroll">' +
            '<table><thead><tr>' + DORM_TABLE_HEAD + '</tr></thead>' +
            '<tbody id="dormOutBody"></tbody></table></div>' +
          '<div class="loading" id="dormOutEmpty" hidden>' +
            (others.length ? "" : (roomGender ? "本班已无待安排的" + roomGender + "生"
                                              : "本班学生均已安排寝室")) + '</div>' +
        '</div>'
      : '<div class="dorm-block dorm-block-gap">' +
          '<div class="block-title">分配与调整</div>' +
          '<p class="dorm-tip">当前未选择班级：上表为该寝室的实际入住学生（全校口径）。' +
          '选择班级后，可在此分配本班学生入住或移出。</p>' +
        '</div>';

    body.innerHTML = infoHtml +
      '<div class="dorm-block">' +
        '<div class="block-title">本寝学生 <span class="count">' + occ + " 人</span></div>" +
        '<div class="tbl-scroll">' +
          '<table><thead><tr>' + DORM_TABLE_HEAD + '</tr></thead>' +
          '<tbody id="dormInBody"></tbody></table></div>' +
        '<div class="loading" id="dormInEmpty" hidden>' +
          (occ ? "" : "本寝室暂无学生") + '</div>' +
      '</div>' + outBlock;

    if (classOn) {
      renderStuBody("dormInBody", students, true);
      renderStuBody("dormOutBody", others, false);
      $("dormInEmpty").hidden = true;
      $("dormOutEmpty").hidden = others.length > 0;
      $("dormInfoHint").textContent =
        "勾选「未入住」学生点「分配到本寝」；勾选「本寝」学生点「移出本寝」。" +
        (rem === 0 ? " · 当前已无空位" : "");
      updateDormOpState();
      return;
    }

    // 未选班级：按房号回查全校入住学生
    var token = ++state.roster.detailToken;
    var tb = $("dormInBody");
    if (tb) tb.innerHTML = '<tr><td colspan="9" class="dorm-td-loading">加载入住学生…</td></tr>';
    $("dormInEmpty").hidden = true;
    $("dormInfoHint").textContent = "选择班级后可分配或移出学生。";
    updateDormOpState();
    api("/deyu/dorms/students?room_no=" + encodeURIComponent(roomNo)).then(function (j) {
      if (token !== state.roster.detailToken) return;
      if (state.roster.floorSeq !== seq || state.roster.classId) return;
      var list = (j && j.data && j.data.items) || [];
      renderStuBody("dormInBody", list, "ro");
      $("dormInEmpty").hidden = list.length > 0;
    }).catch(errToast);
  }

  function renderStuBody(tbodyId, students, inRoom) {
    var tb = document.getElementById(tbodyId);
    if (!tb) return;
    tb.innerHTML = students.map(function (s) {
      var chk = '<td><input type="checkbox" value="' + esc(s.student_id) + '"></td>';
      var acts = "";
      if (inRoom === true) {
        acts += '<button type="button" class="btn sm danger" data-act="unassign" ' +
          'data-stu="' + esc(s.student_id) + '">移出</button>';
      }
      acts += '<button type="button" class="btn sm ghost" data-act="edit" ' +
        'data-stu="' + esc(s.student_id) + '">编辑</button>';
      acts += '<button type="button" class="btn sm danger" data-act="del" ' +
        'data-stu="' + esc(s.student_id) + '">删除</button>';
      var guardian = s.guardian_name
        ? esc(s.guardian_name) + (s.guardian_relation ? '（' + esc(s.guardian_relation) + '）' : '')
        : "";
      return '<tr>' + chk +
        '<td class="mono">' + esc(s.student_no || s.student_id) + '</td>' +
        '<td><b>' + esc(s.name) + '</b></td>' +
        '<td>' + esc(s.gender || "") + '</td>' +
        '<td class="mono">' + esc(s.bed_no || "") + '</td>' +
        '<td>' + esc(s.class_id || "") + '</td>' +
        '<td>' + guardian + '</td>' +
        '<td class="mono">' + esc(s.guardian_phone || "") + '</td>' +
        '<td><div class="row-actions">' + acts + '</div></td></tr>';
    }).join("");
  }

  function checkedDormStu(container) {
    if (!container) return [];
    var ids = [];
    [].forEach.call(container.querySelectorAll('input[type=checkbox]:checked'), function (cb) {
      ids.push(cb.value);
    });
    return ids;
  }

  function updateDormOpState() {
    var out = $("dormOutBody"), inEl = $("dormInBody");
    var assignBtn = $("dormAssignBtn"), unassignBtn = $("dormUnassignBtn");
    if (!assignBtn || !unassignBtn) return;
    var classOn = !!state.roster.classId;
    var outIds = (out && classOn) ? checkedDormStu(out) : [];
    var inIds = (inEl && classOn) ? checkedDormStu(inEl) : [];
    var rem = state.roster.dormRem;
    assignBtn.disabled = !classOn || outIds.length === 0 ||
      (rem != null && rem < outIds.length);
    unassignBtn.disabled = !classOn || inIds.length === 0;
  }

  function onDormStuAction(btn) {
    var act = btn.getAttribute("data-act");
    var sid = btn.getAttribute("data-stu");
    var cid = $("dormClass").value;
    if (act === "edit") {
      openStudentEditForm(sid);
    } else if (act === "del") {
      removeRosterStudents([sid]);
    } else if (act === "unassign") {
      apiJson("/deyu/dorms/unassign", "POST", { student_ids: [sid], class_id: cid })
        .then(function (j) {
          toast("已移出 " + (j.data ? j.data.cleared : 0) + " 人", "ok");
          return Promise.all([loadDormList(), loadRosterStudents(cid)]);
        }).catch(errToast);
    }
  }

  function assignToRoom() {
    var seq = state.roster.floorSeq;
    if (!seq) { toast("请先选择寝室", "err"); return; }
    var ids = checkedDormStu($("dormOutBody"));
    if (!ids.length) { toast("请先勾选未入住学生", "err"); return; }
    if (state.roster.dormRem != null && state.roster.dormRem < ids.length) {
      toast("寝室余量不足，最多可分 " + state.roster.dormRem + " 人", "err"); return;
    }
    var roomNo = state.roster.floorBuilding + state.roster.floorFloor + pad2(seq);
    var cid = $("dormClass").value;
    var btn = $("dormAssignBtn");
    if (btn) btn.disabled = true;
    apiJson("/deyu/dorms/ensure", "POST", { room_no: roomNo }).then(function (j) {
      var rec = (j && j.data) || {};
      if (!rec || rec.id == null) {
        throw new Error("寝室登记失败");
      }
      return apiJson("/deyu/dorms/assign", "POST", {
        dorm_id: rec.id, student_ids: ids, class_id: cid
      }).then(function (j2) {
        toast("已分配 " + (j2.data ? j2.data.assigned : 0) + " 人到 " + roomNo, "ok");
        return Promise.all([loadDormList(), loadRosterStudents(cid)]);
      });
    }).catch(function (e) {
      errToast(e);
      if (btn) btn.disabled = false;
    });
  }

  function unassignFromRoom() {
    var ids = checkedDormStu($("dormInBody"));
    if (!ids.length) { toast("请先勾选本寝学生", "err"); return; }
    var cid = $("dormClass").value;
    var btn = $("dormUnassignBtn");
    if (btn) btn.disabled = true;
    apiJson("/deyu/dorms/unassign", "POST", { student_ids: ids, class_id: cid }).then(function (j) {
      toast("已移出 " + (j.data ? j.data.cleared : 0) + " 人", "ok");
      return Promise.all([loadDormList(), loadRosterStudents(cid)]);
    }).catch(function (e) {
      errToast(e);
      if (btn) btn.disabled = false;
    });
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    var d = new Date();
    $("today").textContent = d.getFullYear() + "年" + (d.getMonth() + 1) + "月" + d.getDate() + "日";
    $("regDate").value = todayStr();

    $("nav").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-view]");
      if (btn) switchView(btn.getAttribute("data-view"));
    });

    $("logout").addEventListener("click", function () {
      location.href = "/api/v1/logout";
    });

    $("criteriaAddBtn").addEventListener("click", function () {
      if (!state.criteria.length) {
        loadCriteria().then(function () { openCriteriaForm(null); });
      } else {
        openCriteriaForm(null);
      }
    });
    $("criteriaPraise").addEventListener("click", onCriteriaAction);
    $("criteriaImprove").addEventListener("click", onCriteriaAction);

    $("regClass").addEventListener("change", function () {
      loadStudents(this.value).catch(errToast);
    });
    $("regSubmit").addEventListener("click", submitRegister);
    $("pendingBody").addEventListener("click", onReviewAction);
    $("recentBody").addEventListener("click", onReviewAction);
    var voidBody = $("voidBody");
    if (voidBody) voidBody.addEventListener("click", onReviewAction);
    var recordTabs = $("recordTabs");
    if (recordTabs) {
      recordTabs.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-rtab]");
        if (btn) switchRecordTab(btn.getAttribute("data-rtab"));
      });
    }

    $("statPeriod").addEventListener("change", loadStats);
    $("statGrade").addEventListener("change", function () {
      fillStatsClassOptions();
      loadStats();
    });
    $("statClass").addEventListener("change", loadStats);
    $("statCriteria").addEventListener("change", loadStats);
    $("statRefresh").addEventListener("click", loadStats);
    $("statExport").addEventListener("click", exportStats);
    var classMetric = $("statClassMetric");
    if (classMetric) {
      classMetric.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-metric]");
        if (!btn) return;
        state.classMetric = btn.getAttribute("data-metric") || "net";
        [].forEach.call(classMetric.querySelectorAll("button"), function (b) {
          var on = b === btn;
          b.classList.toggle("on", on);
          b.setAttribute("aria-selected", on ? "true" : "false");
        });
        renderClassRank();
      });
    }

    $("rosterUploadBtn").addEventListener("click", function () { $("rosterFile").click(); });
    $("rosterFile").addEventListener("change", function () {
      uploadRoster(this.files && this.files[0]);
    });
    $("rosterClass").addEventListener("change", function () {
      state.roster.numbering = null;
      $("numberBody").innerHTML = "";
      $("numberEmpty").hidden = false;
      $("numberApply").disabled = true;
      loadRosterStudents(this.value).catch(errToast);
    });
    $("rosterBody").addEventListener("change", function (e) {
      var cb = e.target.closest("input[data-pick]");
      if (!cb) return;
      state.roster.picked[cb.value] = cb.checked;
      updateRosterSelection();
    });
    $("rosterBody").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-stu-del]");
      if (btn) removeRosterStudents([btn.getAttribute("data-stu-del")]);
      var editBtn = e.target.closest("[data-stu-edit]");
      if (editBtn) openStudentEditForm(editBtn.getAttribute("data-stu-edit"));
    });
    $("rosterPickAll").addEventListener("change", function () {
      togglePickAll(this.checked);
    });
    $("rosterDelete").addEventListener("click", function () {
      removeRosterStudents(pickedStudents());
    });
    $("rosterClassAdd").addEventListener("click", openClassForm);
    $("rosterClassEdit").addEventListener("click", openClassEditForm);
    $("rosterClassDel").addEventListener("click", deleteClass);
    $("rosterAddStu").addEventListener("click", openStudentForm);
    $("numberPreview").addEventListener("click", previewNumbering);
    $("numberApply").addEventListener("click", applyNumbering);

    $("dormClass").addEventListener("change", function () {
      loadRosterStudents(this.value).catch(errToast);
    });
    $("dormBuildingBtns").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-b]");
      if (!btn) return;
      state.roster.floorBuilding = btn.getAttribute("data-b");
      state.roster.floorSeq = null;
      fillDormBuildingBtns();
      renderDormView();
    });
    $("dormFloorBtns").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-f]");
      if (!btn) return;
      state.roster.floorFloor = btn.getAttribute("data-f");
      state.roster.floorSeq = null;
      fillDormFloorBtns();
      renderDormView();
    });
    $("dormPlanScroll").addEventListener("click", function (e) {
      var g = e.target.closest("[data-seq]");
      if (!g) return;
      state.roster.floorSeq = parseInt(g.getAttribute("data-seq"), 10);
      renderDormView();
    });
    $("dormPlanScroll").addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var g = e.target.closest("[data-seq]");
      if (!g) return;
      e.preventDefault();
      state.roster.floorSeq = parseInt(g.getAttribute("data-seq"), 10);
      renderDormView();
    });
    $("dormClassPanel").addEventListener("click", function (e) {
      var chip = e.target.closest("[data-goto]");
      if (!chip) return;
      var p = parseRoomNo(chip.getAttribute("data-goto"));
      if (!p) return;
      state.roster.floorBuilding = p.building;
      state.roster.floorFloor = p.floor;
      state.roster.floorSeq = p.seq;
      fillDormBuildingBtns();
      fillDormFloorBtns();
      renderDormView();
    });
    $("dormDetailBody").addEventListener("change", function (e) {
      if (e.target.tagName === "INPUT" && e.target.type === "checkbox") updateDormOpState();
    });
    $("dormDetailBody").addEventListener("click", function (e) {
      var act = e.target.closest("[data-act]");
      if (act) { onDormStuAction(act); return; }
      if (e.target.id === "dormAssignBtn") { assignToRoom(); return; }
      if (e.target.id === "dormUnassignBtn") { unassignFromRoom(); return; }
    });
    fillDormBuildingBtns();
    fillDormFloorBtns();

    api("/me").then(function (j) {
      state.me = j.data || {};
      var name = state.me.name || state.me.user_id || "政教处";
      $("userName").textContent = name;
      $("userRole").textContent = state.me.category || "管理员";
      $("avatar").textContent = name.slice(0, 1);
      if (!roleAllowed()) {
        showDenied();
        return;
      }
      switchView(viewFromHash(), true);
    }).catch(function (e) {
      if (e && e.status === 403) { showDenied(); return; }
      errToast(e);
      switchView("home");
    });

    window.addEventListener("hashchange", function () {
      var v = viewFromHash();
      if (v !== state.view) switchView(v, true);
    });

    $("denyBack").addEventListener("click", function () {
      location.href = "/api/head_teacher_workbench";
    });
  }

  init();
})();

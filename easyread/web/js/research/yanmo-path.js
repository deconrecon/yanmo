/* 研墨：科研看板的“阅读路径”标签页（3c）。
   写一个主题，选好模型，让模型从文献库和候选清单里挑相关的论文排成先后顺序（后端 easyread/yanmo/paths.py）。
   两种看法：地图按阶段分三列（打基础、核心方法、延伸与前沿），箭头连到它接着读的论文；列表按顺序一篇一篇写理由。
   排好以后可以手动调：列表里拖动或 Alt + 上下方向键换顺序，改阶段、移出、再加论文。
   每篇显示文献库里的阅读状态和进度；候选还没导入的可以直接导入。生成在后台跑，换标签页不影响。 */
(function (PR) {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const esc = PR.esc;
  const STAGES = () => [PR.t("打基础"), PR.t("核心方法"), PR.t("延伸与前沿")];
  const P = {
    list: [], cur: null, curId: "", items: new Map(), cands: [], models: [], model: "", drawn: false, loading: false, formOpen: false,
    view: PR.ls ? PR.ls.get("yanmo-path-view", "map") : "map", adding: false, addQ: "", sel: "", drag: "", timer: 0, wasRunning: false,
  };

  /* ---------- 数据 ---------- */
  async function loadSide() {
    const [lib, cands, models] = await Promise.all([
      PR.api("/api/library").catch(() => null), PR.api("/api/yanmo/candidates").catch(() => null), PR.api("/api/chat/models").catch(() => null)]);
    if (lib) {
      if (PR.yanmoStatus && lib.statuses) PR.yanmoStatus.set(lib.statuses);
      P.items = new Map((lib.items || []).filter((i) => !i.load_error).map((i) => [i.id, i]));
    }
    if (cands) P.cands = cands.items || [];
    if (models) {
      P.models = models.models || [];
      const saved = PR.ls ? PR.ls.get("yanmo-path-model", "") : "";
      const want = [saved, (models.tasks || {}).reading_path, models.default].find((id) => id && P.models.some((m) => m.id === id && m.ready));
      P.model = want || (P.models.find((m) => m.ready) || {}).id || "";
    }
  }

  async function loadList() {
    try { P.list = (await PR.api("/api/yanmo/paths")).paths || []; } catch (e) { P.list = []; }
  }

  async function open(id) {
    clearTimeout(P.timer);
    P.curId = id || "";
    P.sel = "";
    if (!id) { P.cur = null; return render(); }
    try {
      P.cur = await PR.api("/api/yanmo/paths?id=" + encodeURIComponent(id));
    } catch (e) {
      P.cur = null;
      PR.toast(esc(e.message));
    }
    const running = P.cur && P.cur.state === "running";
    if (P.wasRunning && P.cur && !running) {
      await loadList();
      if (P.cur.state === "done") PR.toast(PR.t("阅读路径排好了：{topic}", { topic: esc(P.cur.topic) }));
    }
    P.wasRunning = running;
    if (P.cur && !running && PR.yanmoTasks && !$("#ybPanePath").hidden) PR.yanmoTasks.seen("path", P.cur.id, P.cur.finished);  // 结果就在眼前，任务按钮不用再提示
    render();
    if (running) P.timer = setTimeout(() => { if (P.curId === id) open(id); }, 2000);
  }

  async function edit(body, okMsg) {
    try {
      P.cur = await PR.api("/api/yanmo/paths/edit", { method: "POST", body: Object.assign({ id: P.curId }, body) });
      if (okMsg) PR.toast(okMsg);
    } catch (e) {
      PR.toast(PR.t("没改成：{msg}", { msg: esc(e.message) }));
    }
    render();
  }

  /* ---------- 一篇的状态 ---------- */
  const pct = (i) => Math.round(Math.max(0, Math.min(1, Number(i.progress) || 0)) * 100);
  function info(s) {
    const item = s.in_library ? P.items.get(s.in_library) : null;
    if (item) {
      const st = PR.yanmoStatus ? PR.yanmoStatus.of(item.status) : { id: item.status, label: item.status, color: "#8b8b8b" };
      const p = pct(item);
      return { pid: item.id, done: st.id === "done", label: st.label + (st.id !== "done" && p ? " · " + p + "%" : ""), color: st.color };
    }
    if (s.ref.startsWith("cand:")) return { cand: true, label: PR.t("候选，还没导入") };
    return { gone: true, label: PR.t("已不在文献库") };
  }
  const importRef = (s) => (PR.yanmoDiscover ? PR.yanmoDiscover.ref(s) : s.doi || s.title);
  function actHtml(s, i) {
    if (i.pid) return '<a class="btn sm line" href="/read/' + encodeURIComponent(i.pid) + '">' + PR.icon("book", "sm") + PR.t("打开") + "</a>";
    return '<button class="btn sm accent" type="button" data-yp="import" data-ref="' + esc(s.ref) + '">' + PR.icon("upload", "sm") + PR.t("导入") + "</button>";
  }
  const stepOf = (ref) => (P.cur && P.cur.steps || []).find((s) => s.ref === ref);
  const numOf = (ref) => (P.cur && P.cur.steps || []).findIndex((s) => s.ref === ref) + 1;

  /* ---------- 表单 ---------- */
  function formHtml() {
    return '<div class="yp-bar" id="ypBar"></div>' +
      '<form class="yp-form" id="ypForm">' +
      '<div class="yp-line"><input class="input yp-topic" id="ypTopic" required maxlength="200" placeholder="' + PR.t("主题，比如“扩散模型做图像编辑”") + '" aria-label="' + PR.t("主题") + '">' +
      '<input class="input yp-goal" id="ypGoal" maxlength="500" placeholder="' + PR.t("想达到什么（可不填），比如“能复现主流方法”") + '" aria-label="' + PR.t("目标") + '"></div>' +
      '<div class="yp-line"><span class="yp-lbl">' + PR.t("从哪里挑") + "</span>" +
      '<label class="yb-check"><input type="checkbox" id="ypLib" checked> ' + PR.t("文献库") + ' <span class="yp-n" id="ypLibN"></span></label>' +
      '<label class="yb-check"><input type="checkbox" id="ypCands" checked> ' + PR.t("候选清单") + ' <span class="yp-n" id="ypCandN"></span></label>' +
      '<label class="yp-model"><span class="yp-lbl">' + PR.t("模型") + '</span><select class="input" id="ypModel" aria-label="' + PR.t("模型") + '"></select></label>' +
      '<span class="grow"></span><button class="btn accent" type="submit" id="ypGo">' + PR.icon("sparkle", "sm") + PR.t("生成阅读路径") + "</button></div>" +
      '<p class="yd-privacy">' + PR.t("发给所选模型的只有主题、目标和各篇的标题、年份、出处、摘要开头。仅本地的论文只在选本地模型时才放进去；关掉“AI 可读”的论文不放。") + "</p></form>" +
      '<div id="ypBody" aria-live="polite"></div>';
  }

  function fillForm() {
    const usable = [...P.items.values()].filter((i) => i.ai_indexed !== false).length;
    $("#ypLibN").textContent = PR.t("{n} 篇", { n: usable });
    $("#ypCandN").textContent = PR.t("{n} 篇", { n: P.cands.length });
    const sel = $("#ypModel");
    sel.innerHTML = P.models.length ? P.models.map((m) => '<option value="' + esc(m.id) + '"' + (m.id === P.model ? " selected" : "") + (m.ready ? "" : " disabled") + ">" +
      esc(m.label + " · " + m.source) + (m.local ? " · " + PR.t("本地") : "") + "</option>").join("") : '<option value="">' + PR.t("还没有可用的模型") + "</option>";
  }

  function barHtml() {
    if (!P.list.length) return "";
    const state = (r) => r.state === "running" ? " · " + PR.t("生成中") : r.state === "error" ? " · " + PR.t("没成功") : r.state === "cancelled" ? " · " + PR.t("已取消") : " · " + PR.t("{n} 篇", { n: r.count || 0 });
    const toggle = '<button class="btn sm line' + (P.formOpen ? " on" : "") + '" type="button" data-yp="toggle-form" aria-expanded="' + P.formOpen + '">' +
      (P.formOpen ? PR.t("收起") : PR.icon("plus", "sm") + PR.t("新建阅读路径")) + "</button>";
    return '<label class="yp-pick"><span class="yp-lbl">' + PR.t("已有的路径") + '</span><select class="input" id="ypPick">' +
      P.list.map((r) => '<option value="' + esc(r.id) + '"' + (r.id === P.curId ? " selected" : "") + ">" + esc(r.topic) + " · " + esc((r.created || "").slice(0, 10)) + state(r) + "</option>").join("") + "</select></label>" +
      (P.cur ? '<button class="btn sm line" type="button" data-yp="rename">' + PR.icon("edit", "sm") + PR.t("改主题") + "</button>" +
        '<button class="btn sm line" type="button" data-yp="delete">' + PR.icon("trash", "sm") + PR.t("删除") + "</button>" : "") +
      '<span class="grow"></span>' + toggle;
  }

  /* ---------- 结果 ---------- */
  function bodyHtml() {
    const c = P.cur;
    if (P.loading && !c) return '<div class="yb-empty" role="status"><span class="spin"></span> ' + PR.t("正在加载…") + "</div>";
    if (!c) return '<div class="yb-empty">' + PR.t("写一个主题，研墨会让模型从文献库和候选清单里挑出相关的论文，排成先读什么、后读什么。排好以后可以手动调。") + "</div>";
    if (c.state === "running") {
      return '<div class="yp-running" role="status"><span class="spin"></span><div><b>' + esc(c.topic) + "</b><span>" +
        PR.t("正在让 {model} 从 {n} 篇里挑论文、排顺序，一般要几十秒到几分钟。可以先去别的标签页。", { model: esc(c.model || PR.t("模型")), n: c.considered || 0 }) +
        '</span></div><button class="btn sm line" type="button" data-yp="cancel">' + PR.t("取消") + "</button></div>";
    }
    if (c.state !== "done") {
      return '<div class="yp-failed"><div class="yd-error">' + esc(c.error || PR.t("生成失败")) + "</div>" +
        '<button class="btn sm accent" type="button" data-yp="again">' + PR.t("用同样的主题再生成") + "</button></div>";
    }
    const steps = c.steps || [];
    const done = steps.filter((s) => info(s).done).length;
    const meta = [PR.t("从 {a} 篇里挑了 {n} 篇", { a: c.available || c.considered || 0, n: steps.length }), esc(c.model || ""),
      c.skipped_local ? PR.t("跳过 {n} 篇仅本地的论文", { n: c.skipped_local }) : "", c.edited ? PR.t("手动调过") : "", esc((c.created || "").slice(0, 10))].filter(Boolean).join(" · ");
    const seg = (v, label) => '<button type="button" data-yp-view="' + v + '" class="' + (P.view === v ? "on" : "") + '" aria-pressed="' + (P.view === v) + '">' + label + "</button>";
    return '<header class="yp-head"><div><h2 class="yp-title">' + esc(c.topic) + "</h2>" +
      (c.goal ? '<div class="yp-goal-line">' + PR.t("目标：{goal}", { goal: esc(c.goal) }) + "</div>" : "") +
      '<div class="yp-meta">' + meta + "</div></div>" +
      '<div class="yp-tools"><span class="yp-done">' + PR.t("已读 {a} / {n}", { a: done, n: steps.length }) + "</span>" +
      '<div class="seg" role="group" aria-label="' + PR.t("看法") + '">' + seg("map", PR.t("地图")) + seg("list", PR.t("按顺序")) + "</div>" +
      '<button class="btn sm line" type="button" data-yp="add" aria-expanded="' + P.adding + '">' + PR.icon("plus", "sm") + PR.t("加论文") + "</button></div></header>" +
      (P.adding ? addHtml() : "") +
      (steps.length ? (P.view === "list" ? listHtml(steps) : mapHtml(steps)) : '<div class="yb-empty">' + PR.t("路径里没有论文了，点“加论文”加几篇。") + "</div>");
  }

  function mapHtml(steps) {
    const cols = STAGES().map((name, k) => {
      const mine = steps.map((s, n) => [s, n]).filter(([s]) => s.stage === k);
      return '<section class="yp-col" data-stage="' + k + '"><h3>' + name + ' <span class="yp-n">' + mine.length + "</span></h3>" +
        mine.map(([s, n]) => nodeHtml(s, n)).join("") + (mine.length ? "" : '<div class="yp-col-empty">' + PR.t("这一阶段没有") + "</div>") + "</section>";
    }).join("");
    const sel = P.sel && stepOf(P.sel);
    return '<div class="yp-map" id="ypMap">' + cols + '<svg class="yp-links" id="ypLinks" aria-hidden="true"></svg></div>' +
      (sel ? detailHtml(sel) : '<p class="yp-hint">' + PR.t("点一篇看为什么在这一步读；箭头从先读的指向接着读的。") + "</p>");
  }

  function nodeHtml(s, n) {
    const i = info(s);
    return '<article class="yp-node' + (i.done ? " done" : "") + (P.sel === s.ref ? " sel" : "") + '" tabindex="0" data-node="' + esc(s.ref) + '">' +
      '<span class="yp-num">' + (n + 1) + "</span>" +
      '<div class="yp-node-title">' + esc(s.title) + "</div>" +
      (s.role ? '<div class="yp-node-role">' + esc(s.role) + "</div>" : "") +
      '<div class="yp-st' + (i.cand ? " cand" : i.gone ? " gone" : "") + '"' + (i.color ? ' style="--st:' + esc(i.color) + '"' : "") + ">" + esc(i.label) + "</div></article>";
  }

  function afterHtml(s) {
    const prev = (s.after || []).map((r) => [numOf(r), stepOf(r)]).filter(([n, x]) => n && x);
    return prev.length ? '<div class="yp-after">' + PR.t("接着读：") + prev.map(([n, x]) => '<button class="linkish" type="button" data-yp="jump" data-ref="' + esc(x.ref) + '">#' + n + " " + esc(x.title) + "</button>").join(PR.t("、")) + "</div>" : "";
  }

  function metaLine(s) {
    const names = String(s.authors || "").split(/\s*,\s*/).filter(Boolean);
    const who = names.length > 3 ? PR.t("{names} 等 {n} 人", { names: names.slice(0, 3).join(", "), n: names.length }) : names.join(", ");
    return [who, s.year, s.venue].filter(Boolean).map(esc).join(" · ");
  }

  function detailHtml(s) {
    const i = info(s);
    return '<section class="yp-detail" aria-label="' + PR.t("这一篇") + '"><div class="yp-detail-head"><span class="yp-num">' + numOf(s.ref) + "</span><div><b>" + esc(s.title) + "</b>" +
      '<div class="yd-meta">' + metaLine(s) + "</div></div></div>" +
      (s.role ? '<div class="yp-role"><span class="yp-chip">' + STAGES()[s.stage] + "</span>" + esc(s.role) + "</div>" : "") +
      (s.reason ? '<p class="yp-reason">' + esc(s.reason) + "</p>" : "") + afterHtml(s) +
      '<div class="yd-acts"><span class="yp-st' + (i.cand ? " cand" : i.gone ? " gone" : "") + '"' + (i.color ? ' style="--st:' + esc(i.color) + '"' : "") + ">" + esc(i.label) + "</span>" + actHtml(s, i) + "</div></section>";
  }

  function listHtml(steps) {
    return '<p class="yp-hint">' + PR.t("拖动或按 Alt + 上下方向键换顺序；改阶段、移出都会记下来。") + "</p>" +
      '<ol class="yp-list">' + steps.map((s, n) => {
        const i = info(s);
        const opts = STAGES().map((name, k) => '<option value="' + k + '"' + (s.stage === k ? " selected" : "") + ">" + name + "</option>").join("");
        return '<li class="yp-item' + (i.done ? " done" : "") + '" draggable="true" tabindex="0" data-item="' + esc(s.ref) + '" aria-label="' + esc("#" + (n + 1) + " " + s.title) + '">' +
          '<span class="yp-grip" aria-hidden="true">⋮⋮</span><span class="yp-num">' + (n + 1) + "</span>" +
          '<div class="yp-main"><div class="yp-item-title">' + esc(s.title) + "</div>" +
          '<div class="yd-meta">' + metaLine(s) + "</div>" +
          (s.role ? '<div class="yp-role">' + esc(s.role) + "</div>" : "") + (s.reason ? '<p class="yp-reason">' + esc(s.reason) + "</p>" : "") + afterHtml(s) + "</div>" +
          '<div class="yp-side"><span class="yp-st' + (i.cand ? " cand" : i.gone ? " gone" : "") + '"' + (i.color ? ' style="--st:' + esc(i.color) + '"' : "") + ">" + esc(i.label) + "</span>" +
          '<select class="input yp-stage" data-ref="' + esc(s.ref) + '" aria-label="' + PR.t("阶段") + '">' + opts + "</select>" +
          '<div class="yd-acts">' + actHtml(s, i) +
          '<button class="btn sm icon line" type="button" data-yp="up" data-ref="' + esc(s.ref) + '" title="' + PR.t("往前挪") + '" aria-label="' + PR.t("往前挪") + '"' + (n ? "" : " disabled") + ">↑</button>" +
          '<button class="btn sm icon line" type="button" data-yp="down" data-ref="' + esc(s.ref) + '" title="' + PR.t("往后挪") + '" aria-label="' + PR.t("往后挪") + '"' + (n < steps.length - 1 ? "" : " disabled") + ">↓</button>" +
          '<button class="btn sm icon line" type="button" data-yp="remove" data-ref="' + esc(s.ref) + '" title="' + PR.t("从路径移出") + '" aria-label="' + PR.t("从路径移出") + '">' + PR.icon("x", "sm") + "</button>" +
          "</div></div></li>";
      }).join("") + "</ol>";
  }

  /* 加论文：文献库和候选清单里还不在路径上的 */
  function addable() {
    const inPath = new Set((P.cur.steps || []).map((s) => s.ref));
    const inLib = new Set((P.cur.steps || []).map((s) => s.in_library).filter(Boolean));
    const q = P.addQ.trim().toLowerCase();
    const hit = (t) => !q || String(t || "").toLowerCase().includes(q);
    const lib = [...P.items.values()].filter((i) => !inPath.has("lib:" + i.id) && !inLib.has(i.id))
      .map((i) => ({ ref: "lib:" + i.id, title: i.display_title || i.title_zh || i.title_en || i.id, alt: i.title_en, from: PR.t("文献库") }));
    const cands = P.cands.filter((c) => !c.in_library && !inPath.has("cand:" + c.key)).map((c) => ({ ref: "cand:" + c.key, title: c.title, from: PR.t("候选") }));
    return lib.concat(cands).filter((x) => hit(x.title) || hit(x.alt)).slice(0, 40);
  }

  function addHtml() {
    const opts = STAGES().map((name, k) => '<option value="' + k + '"' + (k === 1 ? " selected" : "") + ">" + name + "</option>").join("");
    return '<section class="yp-add" aria-label="' + PR.t("加论文") + '"><div class="yp-line"><input class="input" id="ypAddQ" value="' + esc(P.addQ) + '" placeholder="' + PR.t("在文献库和候选清单里找") + '" aria-label="' + PR.t("找论文") + '">' +
      '<label class="yp-model"><span class="yp-lbl">' + PR.t("加到") + '</span><select class="input" id="ypAddStage">' + opts + "</select></label></div>" +
      '<div class="yp-add-list" id="ypAddList">' + addListHtml() + "</div></section>";
  }

  function addListHtml() {
    const rows = addable();
    return rows.length ? rows.map((x) => '<div class="yp-add-row"><span class="yp-add-from">' + esc(x.from) + "</span><span class=\"yp-add-title\">" + esc(x.title) + "</span>" +
      '<button class="btn sm line" type="button" data-yp="add-one" data-ref="' + esc(x.ref) + '">' + PR.icon("plus", "sm") + PR.t("加入") + "</button></div>").join("")
      : '<div class="yp-col-empty">' + PR.t("没有能加的了") + "</div>";
  }

  /* ---------- 地图上的箭头 ---------- */
  function drawLinks() {
    const map = $("#ypMap"), svg = $("#ypLinks");
    if (!map || !svg || !P.cur) return;
    const box = map.getBoundingClientRect();
    svg.setAttribute("width", map.scrollWidth);
    svg.setAttribute("height", map.scrollHeight);
    const at = (ref) => { const el = map.querySelector('[data-node="' + CSS.escape(ref) + '"]'); return el && el.getBoundingClientRect(); };
    const parts = ['<defs><marker id="ypArrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L8 4L0 8z"/></marker></defs>'];
    for (const s of P.cur.steps || []) {
      const b = at(s.ref);
      if (!b) continue;
      for (const r of s.after || []) {
        const a = at(r), from = stepOf(r);
        if (!a || !from) continue;
        let d;
        if (from.stage !== s.stage) {  // 跨列：从右边连到左边
          const flip = from.stage > s.stage;
          const x1 = (flip ? a.left : a.right) - box.left, y1 = a.top + a.height / 2 - box.top;
          const x2 = (flip ? b.right : b.left) - box.left, y2 = b.top + b.height / 2 - box.top, dx = Math.max(30, Math.abs(x2 - x1) / 2) * (flip ? -1 : 1);
          d = "M" + x1 + " " + y1 + " C" + (x1 + dx) + " " + y1 + " " + (x2 - dx) + " " + y2 + " " + x2 + " " + y2;
        } else {  // 同一列：从左边绕过去
          const x1 = a.left - box.left, y1 = a.top + a.height / 2 - box.top, x2 = b.left - box.left, y2 = b.top + b.height / 2 - box.top;
          d = "M" + x1 + " " + y1 + " C" + (x1 - 26) + " " + y1 + " " + (x2 - 26) + " " + y2 + " " + x2 + " " + y2;
        }
        const on = P.sel && (P.sel === s.ref || P.sel === r);
        parts.push('<path class="' + (on ? "on" : P.sel ? "dim" : "") + '" d="' + d + '" marker-end="url(#ypArrow)"/>');
      }
    }
    svg.innerHTML = parts.join("");
  }

  /* ---------- 画页面 ---------- */
  function render() {
    const pane = $("#ybPanePath");
    if (!pane) return;
    if (!P.drawn) { pane.innerHTML = formHtml(); P.drawn = true; }
    const form = $("#ypForm");
    if (form) form.hidden = P.loading || (P.list.length > 0 && !P.formOpen);
    fillForm();
    $("#ypBar").innerHTML = barHtml();
    if (document.activeElement && document.activeElement.id === "ypAddQ") {  // 打字时只换下面的列表，不丢光标
      $("#ypAddList").innerHTML = addListHtml();
      return;
    }
    $("#ypBody").innerHTML = bodyHtml();
    $("#ypGo").disabled = !!(P.cur && P.cur.state === "running" && P.list.some((r) => r.state === "running"));
    if (P.view === "map") requestAnimationFrame(drawLinks);
  }

  let started = false;
  async function show(want) {  // want：地址是 #path/<id> 时（任务按钮“查看”）打开那一份
    if (!started) {
      started = true;
      P.loading = true;
      render();
      await Promise.all([loadSide(), loadList()]);
      P.loading = false;
      const running = P.list.find((r) => r.state === "running");
      return open(want && P.list.some((r) => r.id === want) ? want : running ? running.id : P.list[0] ? P.list[0].id : "");
    }
    await loadSide();  // 回到这一页：文献库的进度可能变了
    if (want) {
      P.formOpen = false;
      if (want !== P.curId) { await loadList(); return open(want); }
    }
    render();
  }

  async function generate() {
    const body = { topic: $("#ypTopic").value.trim(), goal: $("#ypGoal").value.trim(), library: $("#ypLib").checked, candidates: $("#ypCands").checked, model: $("#ypModel").value };
    if (!body.topic) return $("#ypTopic").focus();
    $("#ypGo").disabled = true;
    try {
      const row = await PR.api("/api/yanmo/paths", { method: "POST", body });
      if (PR.ls) PR.ls.set("yanmo-path-model", body.model);
      P.list.unshift(Object.assign({ count: 0 }, row));
      P.formOpen = false;
      P.wasRunning = true;
      await open(row.id);
      if (PR.yanmoTasks) PR.yanmoTasks.refresh();
    } catch (e) {
      PR.toast(PR.t("没开始：{msg}", { msg: esc(e.message) }));
      $("#ypGo").disabled = false;
    }
  }

  function move(ref, by) {
    const refs = P.cur.steps.map((s) => s.ref), at = refs.indexOf(ref), to = at + by;
    if (at < 0 || to < 0 || to >= refs.length) return;
    refs.splice(to, 0, refs.splice(at, 1)[0]);
    edit({ action: "order", refs }).then(() => { const el = document.querySelector('[data-item="' + CSS.escape(ref) + '"]'); if (el) el.focus(); });
  }

  async function afterImport(step, r) {
    if (r && r.id && step) step.in_library = r.id;
    await loadSide();
    if (P.curId) {
      const keepSel = P.sel;
      await open(P.curId);
      const fresh = step ? stepOf(step.ref) : null;
      if (fresh && !fresh.in_library && r && r.id) fresh.in_library = r.id;
      if (keepSel && stepOf(keepSel)) P.sel = keepSel;
      render();
    } else {
      render();
    }
    if (PR.yanmoDiscover && PR.yanmoDiscover.refreshMarks) PR.yanmoDiscover.refreshMarks();
    if (PR.yanmoBoard) PR.yanmoBoard.load(true);
  }

  function importStep(s) {
    if (!s) return;
    const target = importRef(s);
    if (PR.yanmoQuickImport) PR.yanmoQuickImport(target, { title: s.title || "", onDone: (r) => afterImport(s, r) });
    else location.href = "/?import=" + encodeURIComponent(target);
  }

  /* ---------- 事件 ---------- */
  document.addEventListener("submit", (e) => {
    if (e.target.id !== "ypForm") return;
    e.preventDefault();
    generate();
  });
  document.addEventListener("click", async (e) => {
    if (!e.target.closest("#ybPanePath")) return;
    const v = e.target.closest("[data-yp-view]");
    if (v) { P.view = v.dataset.ypView; if (PR.ls) PR.ls.set("yanmo-path-view", P.view); return render(); }
    const node = e.target.closest("[data-node]");
    if (node) { P.sel = P.sel === node.dataset.node ? "" : node.dataset.node; return render(); }
    const a = e.target.closest("[data-yp]");
    if (!a) return;
    const act = a.dataset.yp, s = a.dataset.ref ? stepOf(a.dataset.ref) : null;
    if (act === "toggle-form") { P.formOpen = !P.formOpen; render(); if (P.formOpen) $("#ypTopic")?.focus(); }
    else if (act === "cancel") { await PR.api("/api/yanmo/paths/cancel", { method: "POST", body: { id: P.curId } }).catch(() => {}); await open(P.curId); if (PR.yanmoTasks) PR.yanmoTasks.refresh(); }
    else if (act === "again") { $("#ypTopic").value = P.cur.topic; $("#ypGoal").value = P.cur.goal || ""; generate(); }
    else if (act === "import" && s) importStep(s);
    else if (act === "up" && s) move(s.ref, -1);
    else if (act === "down" && s) move(s.ref, 1);
    else if (act === "remove" && s) edit({ action: "remove", ref: s.ref }, PR.t("已从路径移出"));
    else if (act === "jump" && s) { P.view === "map" ? (P.sel = s.ref, render()) : document.querySelector('[data-item="' + CSS.escape(s.ref) + '"]')?.focus(); }
    else if (act === "add") { P.adding = !P.adding; render(); if (P.adding) $("#ypAddQ")?.focus(); }
    else if (act === "add-one") edit({ action: "add", ref: a.dataset.ref, stage: Number($("#ypAddStage").value) }, PR.t("已加到路径"));
    else if (act === "rename") {
      const topic = await PR.promptText({ title: PR.t("改主题"), value: P.cur.topic, max: 200, ok: PR.t("保存") });
      if (topic) { await edit({ action: "rename", topic }); await loadList(); render(); }
    } else if (act === "delete") {
      if (!(await PR.confirm({ title: PR.t("删除这条阅读路径？"), body: PR.t("只删排好的顺序，文献库和候选清单里的论文都不动。"), ok: PR.t("删除"), danger: true }))) return;
      await edit({ action: "delete" });
      await loadList();
      open(P.list[0] ? P.list[0].id : "");
    }
  });
  document.addEventListener("change", (e) => {
    if (e.target.id === "ypPick") open(e.target.value);
    else if (e.target.id === "ypModel") P.model = e.target.value;
    else if (e.target.classList && e.target.classList.contains("yp-stage")) edit({ action: "stage", ref: e.target.dataset.ref, stage: Number(e.target.value) });
  });
  document.addEventListener("input", (e) => {
    if (e.target.id === "ypAddQ") { P.addQ = e.target.value; $("#ypAddList").innerHTML = addListHtml(); }
  });
  document.addEventListener("keydown", (e) => {
    const node = e.target.closest && e.target.closest("[data-node]");
    if (node && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); node.click(); return; }
    const item = e.target.closest && e.target.closest("[data-item]");
    if (item && e.target === item && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); move(item.dataset.item, e.key === "ArrowUp" ? -1 : 1); }
  });
  // 列表里拖动换顺序
  document.addEventListener("dragstart", (e) => {
    const item = e.target.closest && e.target.closest("[data-item]");
    if (!item) return;
    P.drag = item.dataset.item;
    item.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", P.drag);
  });
  document.addEventListener("dragover", (e) => {
    const item = P.drag && e.target.closest && e.target.closest("[data-item]");
    if (!item) return;
    e.preventDefault();
    const r = item.getBoundingClientRect(), before = e.clientY < r.top + r.height / 2;
    document.querySelectorAll(".yp-item.drop-before, .yp-item.drop-after").forEach((x) => x.classList.remove("drop-before", "drop-after"));
    if (item.dataset.item !== P.drag) item.classList.add(before ? "drop-before" : "drop-after");
  });
  document.addEventListener("drop", (e) => {
    const item = P.drag && e.target.closest && e.target.closest("[data-item]");
    if (!item) return;
    e.preventDefault();
    const before = item.classList.contains("drop-before"), target = item.dataset.item, dragged = P.drag;
    P.drag = "";
    if (target === dragged) return render();
    const refs = P.cur.steps.map((s) => s.ref).filter((r) => r !== dragged);
    refs.splice(refs.indexOf(target) + (before ? 0 : 1), 0, dragged);
    edit({ action: "order", refs });
  });
  document.addEventListener("dragend", () => {
    P.drag = "";
    document.querySelectorAll(".yp-item.dragging, .yp-item.drop-before, .yp-item.drop-after").forEach((x) => x.classList.remove("dragging", "drop-before", "drop-after"));
  });
  let resizeT = 0;
  window.addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (P.view === "map") drawLinks(); }, 120); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && started && P.curId && !$("#ybPanePath").hidden) show(); });

  PR.yanmoPath = { state: P, show, render, barHtml, bodyHtml, info };  // yanmo-discover.js 切到这个标签页时调 show；测试也用
  if (PR.yanmoDiscover && PR.yanmoDiscover.state.tab === "path") show(PR.yanmoDiscover.state.sub);  // 打开时地址就是 #path 或 #path/<id>
})(window.PR);

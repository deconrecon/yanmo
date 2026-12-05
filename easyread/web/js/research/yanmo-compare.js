/* 研墨：科研看板的“跨论文比较”标签页（4d）。
   从文献库选 2–5 篇论文、几个比较维度（可加一句焦点），让模型每篇摘一张资料卡（已有深度剖析的直接用剖析报告），
   再写一份比较报告：比较范围、对照表、主要异同、局限、候选研究问题（后端 easyread/yanmo/compare.py）。
   在后台跑，换标签页不影响；出错或取消后可以“继续”，已摘好的不重摘。报告可以复制 Markdown、导出到 Obsidian（yanmo-obsidian.js），各篇的资料卡也能展开核对。 */
(function (PR) {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const esc = PR.esc;
  const MAX = 5, MAX_DIMS = 12;
  const t = (s) => s;  // 只标出词条（scripts/i18n_check.py 认 t("…")），显示和发给模型时再按界面语言 PR.t
  // 内置的比较维度（存中文原文）；默认勾标了 true 的
  const DIMS = [[t("研究问题"), true], [t("方法类别"), false], [t("核心机制"), true], [t("输入与输出"), false], [t("训练需求"), false],
    [t("数据集"), true], [t("评价指标"), true], [t("实验条件"), false], [t("主要结果"), true], [t("计算成本"), false], [t("局限"), true]];
  const saved = PR.ls ? PR.ls.get("yanmo-compare-dims", null) : null;
  const C = {
    list: [], cur: null, curId: "", papers: [], models: [], model: "", sel: [], q: "", drawn: false, loading: false, formOpen: false, timer: 0, wasRunning: false,
    on: new Set(saved && Array.isArray(saved.on) ? saved.on : DIMS.filter((d) => d[1]).map((d) => d[0])),
    custom: saved && Array.isArray(saved.custom) ? saved.custom.filter((d) => d && typeof d.text === "string") : [],
    reuse: PR.ls ? PR.ls.get("yanmo-compare-reuse", true) !== false : true, cards: false,
  };

  /* ---------- 数据 ---------- */
  async function loadSide() {
    const [papers, models] = await Promise.all([
      PR.api("/api/yanmo/compare/papers").catch(() => null), PR.api("/api/chat/models").catch(() => null)]);
    if (papers) {
      C.papers = papers.papers || [];
      const ok = new Set(C.papers.filter((p) => p.ok).map((p) => p.id));
      C.sel = C.sel.filter((id) => ok.has(id));
    }
    if (models) {
      C.models = models.models || [];
      C.taskModel = (models.tasks || {}).compare || "";
      C.defaultModel = models.default || "";
    }
  }

  async function loadList() {
    try { C.list = (await PR.api("/api/yanmo/compare")).comparisons || []; } catch (e) { C.list = []; }
  }

  async function open(id) {
    clearTimeout(C.timer);
    C.curId = id || "";
    if (!id) { C.cur = null; return render(); }
    try {
      C.cur = await PR.api("/api/yanmo/compare?id=" + encodeURIComponent(id));
    } catch (e) {
      C.cur = null;
      PR.toast(esc(e.message));
    }
    const running = C.cur && C.cur.state === "running";
    if (C.wasRunning && C.cur && !running) {
      await loadList();
      if (C.cur.state === "done") PR.toast(PR.t("比较做好了：{title}", { title: esc(C.cur.title) }));
    }
    C.wasRunning = running;
    if (C.cur && !running && PR.yanmoTasks && !$("#ybPaneCompare").hidden) PR.yanmoTasks.seen("compare", C.cur.id, C.cur.finished);  // 结果就在眼前，任务按钮不用再提示
    render();
    if (running) C.timer = setTimeout(() => { if (C.curId === id) open(id); }, 2000);
  }

  /* ---------- 选论文、维度 ---------- */
  const byId = (id) => C.papers.find((p) => p.id === id);
  const chosen = () => C.sel.map(byId).filter(Boolean);
  const anyLocal = () => chosen().some((p) => p.local);
  function dims() {  // 发给后端的维度：界面语言下的名字
    return DIMS.filter((d) => C.on.has(d[0])).map((d) => PR.t(d[0])).concat(C.custom.filter((d) => d.on).map((d) => d.text));
  }
  function saveDims() {
    if (PR.ls) PR.ls.set("yanmo-compare-dims", { on: [...C.on], custom: C.custom });
  }
  function metaLine(p) {
    const names = String(p.authors || "").split(/\s*,\s*/).filter(Boolean);
    const who = names.length > 3 ? PR.t("{names} 等 {n} 人", { names: names.slice(0, 3).join(", "), n: names.length }) : names.join(", ");
    return [who, p.year, p.venue].filter(Boolean).map(esc).join(" · ");
  }
  function badges(p) {
    return (p.deep ? '<span class="yd-badge yc-deep">' + PR.t("有深度剖析") + "</span>" : "") +
      (p.local ? '<span class="yd-badge yc-local">' + PR.t("仅本地") + "</span>" : "") +
      (p.ok ? "" : '<span class="yd-badge">' + esc(p.why) + "</span>");
  }

  function pickable() {
    const q = C.q.trim().toLowerCase();
    const hit = (p) => !q || [p.title, p.title_alt, p.authors, p.venue, String(p.year || ""), (p.tags || []).join(" ")].some((x) => String(x || "").toLowerCase().includes(q));
    const recent = (p) => p.last_opened || p.added || "";
    return C.papers.filter(hit).sort((a, b) => recent(b).localeCompare(recent(a)));
  }

  function pickHtml() {
    if (!C.papers.length) return '<div class="yp-col-empty">' + PR.t("文献库里还没有论文，先导入几篇。") + "</div>";
    const rows = pickable();
    if (!rows.length) return '<div class="yp-col-empty">' + PR.t("没有找到对得上的论文") + "</div>";
    const full = C.sel.length >= MAX;
    const shown = rows.slice(0, 60);
    return shown.map((p) => {
      const on = C.sel.includes(p.id), off = !p.ok || (full && !on);
      return '<label class="yc-row' + (on ? " on" : "") + (off ? " off" : "") + '"><input type="checkbox" data-yc-pick="' + esc(p.id) + '"' + (on ? " checked" : "") + (off ? " disabled" : "") + ">" +
        '<span class="yc-row-main"><span class="yc-row-title">' + esc(p.title) + "</span>" +
        (metaLine(p) ? '<span class="yd-meta">' + metaLine(p) + "</span>" : "") + "</span>" + badges(p) + "</label>";
    }).join("") + (rows.length > shown.length ? '<div class="yp-col-empty">' + PR.t("还有 {n} 篇，搜索缩小范围", { n: rows.length - shown.length }) + "</div>" : "");
  }

  function chosenHtml() {
    const ps = chosen();
    if (!ps.length) return '<span class="yp-hint">' + PR.t("在下面勾 2 到 5 篇") + "</span>";
    return ps.map((p, n) => '<span class="yc-chip"><b>P' + (n + 1) + '</b><span class="yc-chip-t" title="' + esc(p.title) + '">' + esc(p.title) + "</span>" +
      '<button type="button" class="yc-x" data-yc="unpick" data-id="' + esc(p.id) + '" title="' + PR.t("移出") + '" aria-label="' + esc(PR.t("移出") + " " + p.title) + '">' + PR.icon("x", "sm") + "</button></span>").join("");
  }

  function dimsHtml() {
    const n = dims().length;
    const chip = (attr, label, on, x) => '<span class="yc-dim' + (on ? " on" : "") + '"><button type="button" ' + attr + ' aria-pressed="' + on + '"' +
      (!on && n >= MAX_DIMS ? " disabled" : "") + ">" + esc(label) + "</button>" + (x || "") + "</span>";
    return DIMS.map((d) => chip('data-yc-dim="' + esc(d[0]) + '"', PR.t(d[0]), C.on.has(d[0]))).join("") +
      C.custom.map((d, i) => chip('data-yc-cdim="' + i + '"', d.text, d.on,
        '<button type="button" class="yc-x" data-yc="dim-del" data-i="' + i + '" title="' + PR.t("删掉这个维度") + '" aria-label="' + esc(PR.t("删掉这个维度") + " " + d.text) + '">' + PR.icon("x", "sm") + "</button>")).join("");
  }

  /* ---------- 表单 ---------- */
  function formHtml() {
    return '<div class="yp-bar" id="ycBar"></div>' +
      '<form class="yp-form yc-form" id="ycForm">' +
      '<section class="yc-sec" aria-labelledby="ycPapersH"><div class="yc-sec-h"><b id="ycPapersH">' + PR.t("要比较的论文") + '</b><span class="yp-n" id="ycSelN"></span></div>' +
      '<div class="yc-chosen" id="ycChosen"></div>' +
      '<input class="input yc-q" id="ycQ" placeholder="' + PR.t("在文献库里找：标题、作者、分类") + '" aria-label="' + PR.t("找论文") + '">' +
      '<div class="yc-pick" id="ycPick" role="group" aria-label="' + PR.t("文献库") + '"></div></section>' +
      '<section class="yc-sec" aria-labelledby="ycDimsH"><div class="yc-sec-h"><b id="ycDimsH">' + PR.t("比较维度") + '</b><span class="yp-n" id="ycDimN"></span></div>' +
      '<div class="yc-dims" id="ycDims"></div>' +
      '<div class="yp-line"><input class="input yc-dim-add" id="ycDimAdd" maxlength="40" placeholder="' + PR.t("再加一个维度，比如“是否开源”") + '" aria-label="' + PR.t("再加一个维度") + '">' +
      '<button class="btn sm line" type="button" data-yc="dim-add">' + PR.icon("plus", "sm") + PR.t("加上") + "</button></div></section>" +
      '<div class="yp-line"><input class="input yc-focus" id="ycFocus" maxlength="300" placeholder="' + PR.t("比较焦点（可不填），比如“哪种方法更适合小样本”") + '" aria-label="' + PR.t("比较焦点") + '"></div>' +
      '<div class="yp-line"><label class="yp-model"><span class="yp-lbl">' + PR.t("模型") + '</span><select class="input" id="ycModel" aria-label="' + PR.t("模型") + '"></select></label>' +
      '<label class="yb-check"><input type="checkbox" id="ycReuse"' + (C.reuse ? " checked" : "") + "> " + PR.t("已有深度剖析的直接用剖析报告") + "</label>" +
      '<span class="grow"></span><span class="yp-n" id="ycCalls"></span>' +
      '<button class="btn accent" type="submit" id="ycGo">' + PR.icon("sparkle", "sm") + PR.t("开始比较") + "</button></div>" +
      '<p class="yd-privacy" id="ycPrivacy"></p></form>' +
      '<div id="ycBody" aria-live="polite"></div>';
  }

  function fillModels() {
    const local = anyLocal();
    const usable = C.models.filter((m) => !local || m.local);
    const saved = PR.ls ? PR.ls.get("yanmo-compare-model", "") : "";
    if (!usable.some((m) => m.id === C.model && m.ready)) {
      const want = [saved, C.taskModel, C.defaultModel].find((id) => id && usable.some((m) => m.id === id && m.ready));
      C.model = want || (usable.find((m) => m.ready) || {}).id || "";
    }
    const sel = $("#ycModel");
    sel.innerHTML = usable.length ? usable.map((m) => '<option value="' + esc(m.id) + '"' + (m.id === C.model ? " selected" : "") + (m.ready ? "" : " disabled") + ">" +
      esc(m.label + " · " + m.source) + (m.local ? " · " + PR.t("本地") : "") + "</option>").join("")
      : '<option value="">' + (local ? PR.t("还没有本地模型") : PR.t("还没有可用的模型")) + "</option>";
  }

  function fillForm() {
    $("#ycSelN").textContent = PR.t("已选 {n}/{max}", { n: C.sel.length, max: MAX });
    $("#ycChosen").innerHTML = chosenHtml();
    $("#ycPick").innerHTML = pickHtml();
    $("#ycDims").innerHTML = dimsHtml();
    $("#ycDimN").textContent = PR.t("已选 {n}/{max}", { n: dims().length, max: MAX_DIMS });
    fillModels();
    const ps = chosen(), calls = ps.filter((p) => !(C.reuse && p.deep)).length + 1;
    $("#ycCalls").textContent = ps.length >= 2 ? PR.t("要调用模型 {n} 次", { n: calls }) : "";
    $("#ycPrivacy").textContent = PR.t("发给所选模型的是各篇的正文（每篇最多约 4 万字，太长按章节节选）或已有的深度剖析报告，以及比较维度和焦点。") +
      (anyLocal() ? " " + PR.t("选的论文里有仅本地的，整个比较只用本地模型。") : "");
    const running = C.list.some((r) => r.state === "running");
    $("#ycGo").disabled = ps.length < 2 || !dims().length || !C.model || running;
    $("#ycGo").title = running ? PR.t("已经有一份比较在做，等它好了或先取消") : "";
  }

  function barHtml() {
    if (!C.list.length) return "";
    const state = (r) => r.state === "running" ? " · " + PR.t("比较中") : r.state === "error" ? " · " + PR.t("没成功") : r.state === "cancelled" ? " · " + PR.t("已取消") : " · " + PR.t("{n} 篇", { n: r.count || 0 });
    const toggle = '<button class="btn sm line' + (C.formOpen ? " on" : "") + '" type="button" data-yc="toggle-form" aria-expanded="' + C.formOpen + '">' +
      (C.formOpen ? PR.t("收起") : PR.icon("plus", "sm") + PR.t("新建比较")) + "</button>";
    return '<label class="yp-pick"><span class="yp-lbl">' + PR.t("已有的比较") + '</span><select class="input" id="ycList">' +
      C.list.map((r) => '<option value="' + esc(r.id) + '"' + (r.id === C.curId ? " selected" : "") + ">" + esc(r.title) + " · " + esc((r.created || "").slice(0, 10)) + state(r) + "</option>").join("") + "</select></label>" +
      (C.cur ? '<button class="btn sm line" type="button" data-yc="rename">' + PR.icon("edit", "sm") + PR.t("改名") + "</button>" +
        '<button class="btn sm line" type="button" data-yc="delete">' + PR.icon("trash", "sm") + PR.t("删除") + "</button>" : "") +
      '<span class="grow"></span>' + toggle;
  }

  /* ---------- 结果 ---------- */
  function papersHtml(c) {
    return '<ol class="yc-papers">' + (c.papers || []).map((p, n) => '<li><span class="yp-num">P' + (n + 1) + "</span>" +
      '<span class="yc-paper-title">' + esc(p.title) + (p.year ? ' <span class="yd-meta">' + esc(p.year) + "</span>" : "") + "</span>" +
      (p.card ? '<span class="yd-badge">' + (p.source === "deep" ? PR.t("用的深度剖析") : PR.t("已摘资料卡")) + "</span>" : "") +
      (p.in_library ? '<a class="btn sm line" href="/read/' + encodeURIComponent(p.in_library) + '">' + PR.icon("book", "sm") + PR.t("打开") + "</a>"
        : '<span class="yp-st gone">' + PR.t("已不在文献库") + "</span>") + "</li>").join("") + "</ol>";
  }

  const md = (text) => (PR.mdBlocks ? PR.mdBlocks(text) : "<pre>" + esc(text) + "</pre>");

  function cardsHtml(c) {
    return '<section class="yc-cards" aria-label="' + PR.t("各篇资料卡") + '">' + (c.papers || []).filter((p) => p.card).map((p) => {
      const n = c.papers.indexOf(p) + 1;
      return '<details class="yc-card"><summary><span class="yp-num">P' + n + "</span>" + esc(p.title) +
        ' <span class="yd-meta">' + (p.source === "deep" ? PR.t("深度剖析报告") : PR.t("模型摘的资料卡")) + "</span></summary>" +
        '<div class="yc-md">' + md(p.card) + "</div></details>";
    }).join("") + "</section>";
  }

  function bodyHtml() {
    const c = C.cur;
    if (C.loading && !c) return '<div class="yb-empty" role="status"><span class="spin"></span> ' + PR.t("正在加载…") + "</div>";
    if (!c) return '<div class="yb-empty">' + PR.t("选 2 到 5 篇论文和几个比较维度，研墨会让模型每篇摘一张资料卡，再写一份比较报告：对照表、主要异同、局限和值得研究的问题。") + "</div>";
    const head = '<div><h2 class="yp-title">' + esc(c.title) + "</h2>" +
      (c.focus ? '<div class="yp-goal-line">' + PR.t("焦点：{focus}", { focus: esc(c.focus) }) + "</div>" : "") +
      '<div class="yp-meta">' + [PR.t("维度：{dims}", { dims: (c.dims || []).map(esc).join(PR.t("、")) }), esc(c.model || ""),
        c.local ? PR.t("仅本地模型") : "", esc((c.created || "").slice(0, 10))].filter(Boolean).join(" · ") + "</div></div>";
    if (c.state === "running") {
      const pct = c.total ? Math.round(((c.done || 0) / c.total) * 100) : 0;
      return '<header class="yp-head">' + head + "</header>" + papersHtml(c) +
        '<div class="yp-running" role="status"><span class="spin"></span><div><b>' + esc(c.stage || PR.t("准备中…")) + "</b><span>" +
        PR.t("第 {done}/{total} 步，每一步一般要几十秒到几分钟。可以先去别的标签页。", { done: Math.min(c.total || 1, (c.done || 0) + 1), total: c.total || 1 }) +
        '</span><span class="yt-bar yc-bar" aria-hidden="true"><i style="width:' + pct + '%"></i></span></div>' +
        '<button class="btn sm line" type="button" data-yc="cancel">' + PR.t("取消") + "</button></div>";
    }
    if (c.state !== "done") {
      const have = (c.papers || []).filter((p) => p.card).length;
      return '<header class="yp-head">' + head + "</header>" + papersHtml(c) +
        '<div class="yp-failed"><div class="yd-error">' + esc(c.error || PR.t("没做成")) + "</div>" +
        '<div class="yd-acts"><button class="btn sm accent" type="button" data-yc="resume">' + PR.t("继续") + "</button>" +
        (have ? '<span class="yp-hint">' + PR.t("已有资料卡的 {n} 篇不重摘；用表单里选的模型", { n: have }) + "</span>" : '<span class="yp-hint">' + PR.t("用表单里选的模型") + "</span>") + "</div></div>" +
        (have ? '<button class="btn sm line" type="button" data-yc="cards" aria-expanded="' + C.cards + '">' + PR.t("各篇资料卡") + "</button>" + (C.cards ? cardsHtml(c) : "") : "");
    }
    return '<header class="yp-head">' + head + '<div class="yp-tools">' +
      '<button class="btn sm line" type="button" data-yc="copy">' + PR.icon("copy", "sm") + PR.t("复制 Markdown") + "</button>" +
      (PR.yanmoObsidian ? '<button class="btn sm line" type="button" data-yc="obsidian">' + PR.icon("download", "sm") + PR.t("导出到 Obsidian…") + "</button>" : "") +
      '<button class="btn sm line" type="button" data-yc="cards" aria-expanded="' + C.cards + '">' + PR.t("各篇资料卡") + "</button>" +
      '<button class="btn sm line" type="button" data-yc="again">' + PR.t("用这几篇再比较") + "</button></div></header>" +
      papersHtml(c) + (C.cards ? cardsHtml(c) : "") +
      '<article class="yc-report yc-md">' + md(c.markdown || "") + "</article>";
  }

  /* ---------- 画页面 ---------- */
  function render() {
    const pane = $("#ybPaneCompare");
    if (!pane) return;
    if (!C.drawn) { pane.innerHTML = formHtml(); C.drawn = true; }
    const form = $("#ycForm");
    if (form) form.hidden = C.loading || (C.list.length > 0 && !C.formOpen);
    fillForm();  // 表单只画一次，搜索框、焦点框里打的字不会丢
    $("#ycBar").innerHTML = barHtml();
    $("#ycBody").innerHTML = bodyHtml();
  }

  let started = false;
  async function show(want) {  // want：地址是 #compare/<id> 时（任务按钮“查看”）打开那一份
    if (!started) {
      started = true;
      C.loading = true;
      render();
      await Promise.all([loadSide(), loadList()]);
      C.loading = false;
      const running = C.list.find((r) => r.state === "running");
      return open(want && C.list.some((r) => r.id === want) ? want : running ? running.id : C.list[0] ? C.list[0].id : "");
    }
    await loadSide();  // 回到这一页：可能新导入了论文、做了深度剖析
    if (want) {
      C.formOpen = false;
      if (want !== C.curId) { await loadList(); return open(want); }
    }
    render();
  }

  async function begin(body) {
    $("#ycGo").disabled = true;
    try {
      const row = await PR.api("/api/yanmo/compare", { method: "POST", body });
      if (PR.ls && body.model) PR.ls.set("yanmo-compare-model", body.model);
      await loadList();
      C.formOpen = false;
      C.wasRunning = true;
      C.cards = false;
      await open(row.id);
      if (PR.yanmoTasks) PR.yanmoTasks.refresh();
    } catch (e) {
      PR.toast(PR.t("没开始：{msg}", { msg: esc(e.message) }));
      render();
    }
  }

  function startNew() {
    if (C.sel.length < 2) return PR.toast(PR.t("在下面勾 2 到 5 篇"));
    begin({ papers: C.sel.slice(), dims: dims(), focus: $("#ycFocus").value.trim(), model: $("#ycModel").value, reuse_deep: C.reuse });
  }

  function refill(c) {  // “用这几篇再比较”：把这份的论文、维度、焦点填回表单
    const ok = new Set(C.papers.filter((p) => p.ok).map((p) => p.id));
    C.sel = (c.papers || []).map((p) => p.id).filter((id) => ok.has(id)).slice(0, MAX);
    const names = new Map(DIMS.map((d) => [PR.t(d[0]), d[0]]));
    C.on = new Set();
    for (const d of c.dims || []) {
      if (names.has(d)) C.on.add(names.get(d));
      else if (!C.custom.some((x) => x.text === d)) C.custom.push({ text: d, on: true });
      else C.custom.forEach((x) => { if (x.text === d) x.on = true; });
    }
    C.custom.forEach((x) => { if (!(c.dims || []).includes(x.text)) x.on = false; });
    saveDims();
    $("#ycFocus").value = c.focus || "";
    C.formOpen = true;
    render();
    $("#ycForm").scrollIntoView({ behavior: "smooth", block: "start" });
    $("#ycGo").focus({ preventScroll: true });
    PR.toast(PR.t("已填好，改好后点“开始比较”"));
  }

  /* ---------- 事件 ---------- */
  document.addEventListener("submit", (e) => {
    if (e.target.id !== "ycForm") return;
    e.preventDefault();
    startNew();
  });
  document.addEventListener("keydown", (e) => {
    if (e.target.id === "ycDimAdd" && e.key === "Enter") { e.preventDefault(); $("[data-yc='dim-add']").click(); }
  });
  document.addEventListener("click", async (e) => {
    if (!e.target.closest("#ybPaneCompare")) return;
    const dim = e.target.closest("[data-yc-dim]");
    if (dim) { const k = dim.dataset.ycDim; C.on.has(k) ? C.on.delete(k) : C.on.add(k); saveDims(); return render(); }
    const cdim = e.target.closest("[data-yc-cdim]");
    if (cdim) { const d = C.custom[Number(cdim.dataset.ycCdim)]; if (d) d.on = !d.on; saveDims(); return render(); }
    const a = e.target.closest("[data-yc]");
    if (!a) return;
    const act = a.dataset.yc;
    if (act === "toggle-form") { C.formOpen = !C.formOpen; render(); if (C.formOpen) $("#ycQ")?.focus(); }
    else if (act === "unpick") { C.sel = C.sel.filter((id) => id !== a.dataset.id); render(); }
    else if (act === "dim-add") {
      const text = $("#ycDimAdd").value.replace(/\s+/g, " ").trim().slice(0, 40);
      if (!text) return $("#ycDimAdd").focus();
      if (dims().length >= MAX_DIMS) return PR.toast(PR.t("比较维度选 1 到 {n} 个", { n: MAX_DIMS }));
      const builtin = DIMS.find((d) => PR.t(d[0]) === text);
      if (builtin) C.on.add(builtin[0]);
      else if (C.custom.some((d) => d.text === text)) C.custom.forEach((d) => { if (d.text === text) d.on = true; });
      else C.custom.push({ text, on: true });
      $("#ycDimAdd").value = "";
      saveDims();
      render();
      $("#ycDimAdd").focus();
    } else if (act === "dim-del") { C.custom.splice(Number(a.dataset.i), 1); saveDims(); render(); }
    else if (act === "cancel") { await PR.api("/api/yanmo/compare/cancel", { method: "POST", body: { id: C.curId } }).catch(() => {}); await open(C.curId); if (PR.yanmoTasks) PR.yanmoTasks.refresh(); }
    else if (act === "resume") begin({ resume: C.curId, model: $("#ycModel").value });
    else if (act === "again") refill(C.cur);
    else if (act === "cards") { C.cards = !C.cards; render(); }
    else if (act === "obsidian") PR.yanmoObsidian.export({ comparisons: [C.curId], title: C.cur.title, withPapers: (C.cur.papers || []).map((p) => p.id) });
    else if (act === "copy") {
      try { await navigator.clipboard.writeText("# " + C.cur.title + "\n\n" + C.cur.markdown); PR.toast(esc(PR.t("已复制 Markdown"))); }
      catch (err) { PR.toast(esc(PR.t("复制失败"))); }
    } else if (act === "rename") {
      const title = await PR.promptText({ title: PR.t("改名"), value: C.cur.title, max: 120, ok: PR.t("保存") });
      if (!title) return;
      try { C.cur = await PR.api("/api/yanmo/compare/edit", { method: "POST", body: { id: C.curId, action: "rename", title } }); } catch (err) { PR.toast(PR.t("没改成：{msg}", { msg: esc(err.message) })); }
      await loadList();
      render();
    } else if (act === "delete") {
      if (!(await PR.confirm({ title: PR.t("删除这份比较？"), body: PR.t("只删比较报告和资料卡，论文和它们的深度剖析都不动。"), ok: PR.t("删除"), danger: true }))) return;
      await PR.api("/api/yanmo/compare/edit", { method: "POST", body: { id: C.curId, action: "delete" } }).catch(() => {});
      await loadList();
      open(C.list[0] ? C.list[0].id : "");
    }
  });
  document.addEventListener("change", (e) => {
    if (e.target.dataset && e.target.dataset.ycPick) {
      const id = e.target.dataset.ycPick;
      C.sel = e.target.checked ? (C.sel.includes(id) || C.sel.length >= MAX ? C.sel : C.sel.concat(id)) : C.sel.filter((x) => x !== id);
      render();
    } else if (e.target.id === "ycList") open(e.target.value);
    else if (e.target.id === "ycModel") C.model = e.target.value;
    else if (e.target.id === "ycReuse") { C.reuse = e.target.checked; if (PR.ls) PR.ls.set("yanmo-compare-reuse", C.reuse); render(); }
  });
  document.addEventListener("input", (e) => {
    if (e.target.id === "ycQ") { C.q = e.target.value; $("#ycPick").innerHTML = pickHtml(); }
  });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && started && !$("#ybPaneCompare").hidden) show(); });

  PR.yanmoCompare = { state: C, show, render, barHtml, bodyHtml, dims, pickHtml };  // yanmo-discover.js 切到这个标签页时调 show；测试也用
  if (PR.yanmoDiscover && PR.yanmoDiscover.state.tab === "compare") show(PR.yanmoDiscover.state.sub);  // 打开时地址就是 #compare 或 #compare/<id>
})(window.PR);

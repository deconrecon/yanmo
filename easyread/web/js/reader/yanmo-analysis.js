/* 研墨：阅读页侧栏的“AI 剖析”面板，三个视图：
   - 深度剖析（阶段 4a）：选模型、可写一句关注点，后台让模型按审稿人的眼光写报告；报告用 Markdown 显示（公式用 KaTeX），可复制、重做、删除。
   - AI 导图（阶段 4b）：模型把论文整理成大纲，用论文笔记那套 Markmap 画出来；可以放进论文笔记（之后和笔记的导图一样能改），
     或直接导出 XMind。
   - 智能划线（阶段 4c）：视图里面由 yanmo-marks.js 画（PR.yanmoMarks），这里只管标签、外框和面板显示隐藏。
   做的时候可以接着读，顶栏“任务”按钮也看得到、能取消。地址带 ?panel=analysis（导图再带 &view=map，划线 &view=marks）时直接展开这个面板。
   数据来自 /api/p/<id>/yanmo-analysis（easyread/yanmo/analysis.py）。 */
(function (PR) {
  "use strict";
  const esc = PR.esc;
  const OWN = ["deep", "map"];  // 这个文件自己取数的两种
  const VIEWS = [...OWN, "marks"];
  const marks = () => PR.yanmoMarks;
  const A = { data: null, loading: false, node: null, view: "deep", again: { deep: false, map: false }, timer: 0, sig: "",
    wasRunning: { deep: false, map: false }, error: "", loadedAt: 0, mm: null };
  const MODEL_KEY = { deep: "yanmo-analysis-model", map: "yanmo-mindmap-model" };
  const TASK = { deep: "analysis", map: "mindmap" };  // 任务监控里的 kind
  const api = (p, body) => PR.api("/api/p/" + encodeURIComponent(PR.pid) + "/yanmo-analysis" + (p || ""), body ? { method: "POST", body } : undefined);
  const running = (kind) => kind === "marks" ? !!(marks() && marks().running()) : !!(A.data && A.data[kind + "_run"] && A.data[kind + "_run"].state === "running");

  function elapsed(iso) {
    const s = (Date.now() - new Date(iso)) / 1000;
    if (!iso || isNaN(s)) return "";
    return s < 60 ? PR.t("刚开始") : PR.t("已 {n} 分钟", { n: Math.floor(s / 60) });
  }

  function savedModel(kind, models) {
    let id = "";
    try { id = localStorage.getItem(MODEL_KEY[kind]) || ""; } catch (e) { id = ""; }
    const ok = (x) => x && models.some((m) => m.id === x && m.ready !== false);
    const def = (A.data.defaults || {})[kind] || A.data.default;
    return ok(A.data.local_only ? "" : id) ? id : ok(def) ? def : ((models.find((m) => m.ready !== false) || {}).id || "");
  }

  function formHtml(kind) {
    const models = A.data.models || [];
    const pick = savedModel(kind, models);
    const opts = models.map((m) => '<option value="' + esc(m.id) + '"' + (m.id === pick ? " selected" : "") + (m.ready === false ? " disabled" : "") + ">" +
      esc(m.label + (m.source ? " · " + m.source : "")) + "</option>").join("");
    const run = A.data[kind + "_run"] || {};
    const deep = kind === "deep";
    return '<form class="ya-form" id="yaForm" data-kind="' + kind + '">' +
      '<p class="ya-intro">' + esc(deep ? PR.t("按审稿人的眼光看这篇论文：核心主张和证据对不对得上、消融实验、关键公式（带一个手算的小例子）、实验条件和基线公不公平、局限和可能失效的情况。")
        : PR.t("让模型把整篇论文整理成大纲，画成思维导图。可以放进论文笔记，之后和笔记的导图一样能改、能导出 XMind。")) + "</p>" +
      (deep ? '<label class="ya-field"><span>' + esc(PR.t("关注点（可不填）")) + '</span><input id="yaFocus" maxlength="300" value="' +
        esc(A.again.deep ? run.focus || (A.data.deep || {}).focus || "" : "") + '" placeholder="' + esc(PR.t("比如：这个方法放到小数据集上还成立吗")) + '"></label>' : "") +
      '<label class="ya-field"><span>' + esc(PR.t("模型")) + '</span><select id="yaModel"' + (models.length ? "" : " disabled") + ">" +
      (opts || '<option value="">' + esc(A.data.local_only ? PR.t("还没有本地模型") : PR.t("没有可用的模型")) + "</option>") + "</select></label>" +
      '<p class="ya-privacy">' + esc(A.data.local_only ? PR.t("这篇论文仅用本地模型：正文只发给本地模型。")
        : deep ? PR.t("会把论文正文（太长时按章节节选，约 4 万字）发给所选模型，一次调用。") : PR.t("会把论文正文（太长时按章节节选，约 3 万字）发给所选模型，一次调用。")) + "</p>" +
      '<div class="ya-actions"><button class="btn accent sm" type="submit"' + (models.length ? "" : " disabled") + ">" + PR.icon("sparkle", "sm") +
      esc(deep ? PR.t("开始剖析") : PR.t("生成导图")) + "</button>" +
      (A.again[kind] ? '<button class="btn sm" type="button" data-ya="keep">' + esc(deep ? PR.t("先不剖析") : PR.t("先不生成")) + "</button>" : "") + "</div></form>";
  }

  function runHtml(kind) {
    const run = A.data[kind + "_run"];
    if (!run) return "";
    if (run.state === "running") {
      const vars = { model: run.model || "", elapsed: elapsed(run.started) };
      const msg = kind === "deep" ? PR.t("正在剖析…用 {model}，{elapsed}。可以接着读，做完会提示。", vars)
        : PR.t("正在生成导图…用 {model}，{elapsed}。可以接着读，做完会提示。", vars);
      return '<div class="ya-run" role="status"><span class="spin" aria-hidden="true"></span><span>' + esc(msg) +
        '</span><button class="btn sm line danger" type="button" data-ya="cancel">' + esc(PR.t("取消")) + "</button></div>";
    }
    if (run.state === "error") {
      const msg = kind === "deep" ? PR.t("上次没剖析成：{msg}", { msg: run.error || "" }) : PR.t("上次没生成导图：{msg}", { msg: run.error || "" });
      return '<p class="ya-run bad" role="alert">' + esc(msg) + "</p>";
    }
    return "";
  }

  function scopeText(sc) {  // 发了多少正文：{pages, excerpt}，excerpt 为 0 是全文
    if (!sc || typeof sc !== "object") return sc || "";
    return sc.excerpt ? PR.t("全文 {pages} 页较长，按章节节选约 {n} 字", { pages: sc.pages, n: sc.excerpt }) : PR.t("全文 {pages} 页", { pages: sc.pages });
  }

  function metaHtml(rep) {
    const bits = [rep.model, PR.shortTime ? PR.shortTime(rep.created) : rep.created, scopeText(rep.scope)].filter(Boolean);
    return '<div class="ya-meta">' + esc(bits.join(" · ")) + (rep.focus ? '<span class="ya-focus">' + esc(PR.t("关注：{focus}", { focus: rep.focus })) + "</span>" : "") + "</div>";
  }

  function reportHtml(rep) {
    return '<article class="ya-report">' + metaHtml(rep) +
      '<div class="ya-body md">' + (PR.mdBlocks ? PR.mdBlocks(rep.markdown) : "<pre>" + esc(rep.markdown) + "</pre>") + "</div></article>";
  }

  function mapHtml(rep) {
    return '<article class="ya-mapbox">' + metaHtml(rep) +
      '<div class="ya-map"><svg class="ya-map-svg" role="img" tabindex="0" aria-label="' + esc(PR.t("AI 导图：拖动平移、滚轮缩放，点击圆点展开或收起")) + '"></svg></div>' +
      '<div class="ya-actions"><button class="btn sm accent" type="button" data-ya="note">' + PR.icon("note", "sm") + esc(PR.t("放进论文笔记")) + "</button>" +
      '<button class="btn sm" type="button" data-ya="xmind">' + esc(PR.t("导出 XMind")) + "</button>" +
      '<button class="btn sm" type="button" data-ya="fit">' + esc(PR.t("适合窗口")) + "</button></div></article>";
  }

  function html() {
    if (!A.data) return '<div class="ya"><p class="hint">' + (A.error ? esc(A.error) : '<span class="spin"></span> ' + esc(PR.t("正在加载…"))) + "</p></div>";
    const kind = A.view, rep = kind === "marks" ? null : A.data[kind], busy = running(kind);
    const tab = (k, label) => '<button type="button" role="tab" data-ya-view="' + k + '" aria-selected="' + (k === kind) + '" class="' + (k === kind ? "on" : "") + '">' +
      esc(label) + (running(k) ? ' <span class="spin" aria-hidden="true"></span>' : "") + "</button>";
    const tools = kind === "marks" ? (marks() ? marks().tools() : "") : rep && !busy ? '<span class="grow"></span>' +
      '<button class="btn sm" type="button" data-ya="copy">' + esc(PR.t("复制")) + "</button>" +
      '<button class="btn sm" type="button" data-ya="again">' + esc(kind === "deep" ? PR.t("重新剖析") : PR.t("重新生成")) + "</button>" +
      '<button class="btn sm danger" type="button" data-ya="delete">' + esc(PR.t("删除")) + "</button>" : "";
    return '<div class="ya"><div class="ya-head"><div class="seg" role="tablist" aria-label="' + esc(PR.t("AI 剖析")) + '">' +
      tab("deep", PR.t("深度剖析")) + tab("map", PR.t("AI 导图")) + (marks() ? tab("marks", PR.t("智能划线")) : "") + "</div>" + tools + "</div>" +
      (kind === "marks" ? (marks() ? marks().html() : "") :
        runHtml(kind) + (!busy && (!rep || A.again[kind]) ? formHtml(kind) : "") + (rep ? (kind === "deep" ? reportHtml(rep) : mapHtml(rep)) : "")) + "</div>";
  }

  /* ---------- 导图 ---------- */
  function paperTitle() {
    const meta = (PR.state && PR.state.paper && PR.state.paper.meta) || {};
    return meta.short_zh || meta.title_zh || meta.title_en || PR.t("论文");
  }

  function tree(markdown) {
    const lib = PR.noteLibraries;
    let doc = PR.paperNoteEditor && PR.paperNoteEditor.documentForMap ? PR.paperNoteEditor.documentForMap(markdown) : null;
    if (!doc) {  // 笔记编辑器没打开时借一个不挂到页面上的编辑器把 Markdown 读成文档
      const editor = lib.createEditor({ element: document.createElement("div"), content: markdown, onChange() {}, onSelection() {}, onMathClick() {} });
      doc = editor.getJSON();
      editor.destroy();
    }
    return lib.toMindMap(doc, paperTitle());
  }

  function drawMap() {
    if (A.mm) { A.mm.destroy(); A.mm = null; }
    const svg = A.node && A.node.querySelector(".ya-map-svg");
    const rep = A.data && A.data.map;
    if (!svg || !rep || !PR.noteLibraries) return;
    const mm = A.mm = PR.noteLibraries.Markmap.create(svg, { duration: 0, maxWidth: 220, paddingX: 10, spacingVertical: 6 });
    mm.setData(tree(rep.markdown)).then(() => { if (A.mm === mm && svg.clientHeight) mm.fit(); });
  }

  function insertNote() {
    const ta = PR.$("#paperNote");
    const cur = ta ? ta.value : ((PR.state.reader || {}).paper_note || {}).body || "";
    const outline = A.data.map.markdown.trim();
    // 笔记空着就直接用大纲；已有内容时接在末尾，放在“AI 导图”这个一级标题下，笔记的导图里是单独一枝
    const body = cur.trim() ? cur.replace(/\s+$/, "") + "\n\n# " + PR.t("AI 导图") + "\n\n" + outline : outline;
    const set = (text) => { PR.commit({ op: "paper_note", body: text }); if (PR.renderNotesPanel) PR.renderNotesPanel(); };
    set(body);
    PR.toast(esc(PR.t("已放进论文笔记")), { label: PR.t("撤销"), fn: () => set(cur) });
  }

  /* ---------- 画、取数 ---------- */
  function render() {
    if (!A.node) return;
    const sig = JSON.stringify([A.data, A.view, A.again, A.error, OWN.some(running) ? Math.floor(Date.now() / 60000) : 0, marks() ? marks().sig() : 0]);
    if (sig === A.sig) return;  // 没变就不重画，免得冲掉正在填的关注点
    A.sig = sig;
    A.node.innerHTML = html();
    if (A.view === "map") drawMap();
    else if (A.mm) { A.mm.destroy(); A.mm = null; }
    if (marks()) { if (A.view === "marks" && !A.node.hidden) marks().shown(); else marks().hidden(); }
  }

  const visible = () => !!(A.node && !A.node.hidden && A.node.isConnected && document.visibilityState === "visible");

  // 正在看的那种做完了：结果就在眼前，任务按钮不用再提示；任务按钮已经弹过“做完了”的，这里不再弹。
  // 没在看的那种留给任务按钮提示，切过去时再算看过。
  function settle(kind) {
    if (kind === "marks") return marks() && marks().settle();
    const run = A.data && A.data[kind + "_run"];
    if (!run || running(kind)) { A.wasRunning[kind] = running(kind); return; }
    if (kind !== A.view || !visible()) return;
    const told = PR.yanmoTasks ? PR.yanmoTasks.seen(TASK[kind], PR.pid, run.finished) : false;
    if (A.wasRunning[kind] && run.state === "done" && !told) PR.toast(esc(kind === "deep" ? PR.t("深度剖析做完了") : PR.t("AI 导图做好了")));
    A.wasRunning[kind] = false;
  }

  async function load() {
    if (A.loading) return;
    A.loading = true;
    A.loadedAt = Date.now();
    clearTimeout(A.timer);
    try {
      A.data = await api();
      A.error = "";
    } catch (e) {
      A.error = PR.t("没取到：{msg}", { msg: e.message });
    }
    A.loading = false;
    OWN.forEach(settle);
    render();
    if (OWN.some(running)) A.timer = setTimeout(() => { if (visible()) load(); }, 3000);
  }

  async function start(form) {
    const kind = form.dataset.kind || "deep";
    const model = PR.$("#yaModel") ? PR.$("#yaModel").value : "";
    const focus = kind === "deep" && PR.$("#yaFocus") ? PR.$("#yaFocus").value.trim() : "";
    const btn = A.node.querySelector('#yaForm [type="submit"]');
    if (btn) btn.disabled = true;
    try {
      try { if (!A.data.local_only) localStorage.setItem(MODEL_KEY[kind], model); } catch (e) { /* 记不下下次用默认 */ }
      A.data = Object.assign({}, A.data, await api("/start", kind === "deep" ? { focus, model } : { kind, model }));
      A.again[kind] = false;
      A.wasRunning[kind] = true;
      if (PR.yanmoTasks) PR.yanmoTasks.refresh();
      render();
      clearTimeout(A.timer);
      A.timer = setTimeout(load, 3000);
    } catch (e) {
      if (btn) btn.disabled = false;
      PR.toast(esc(PR.t("没开始：{msg}", { msg: e.message })));
    }
  }

  function show(view) {
    if (!VIEWS.includes(view) || view === A.view) return;
    A.view = view;
    render();
    settle(view);
  }

  async function act(name, el) {
    const kind = A.view, rep = A.data && A.data[kind];
    if (name === "cancel") {
      el.disabled = true;
      await api("/cancel", { kind }).catch(() => {});
      await load();
      if (PR.yanmoTasks) PR.yanmoTasks.refresh();
    } else if (name === "again") { A.again[kind] = true; render(); const f = PR.$("#yaFocus") || PR.$("#yaModel"); if (f) f.focus(); }
    else if (name === "keep") { A.again[kind] = false; render(); }
    else if (name === "copy") {
      try { await navigator.clipboard.writeText(rep.markdown); PR.toast(esc(PR.t("已复制 Markdown"))); }
      catch (e) { PR.toast(esc(PR.t("复制失败：{msg}", { msg: e.message }))); }
    } else if (name === "delete") {
      const title = kind === "deep" ? PR.t("删除这份深度剖析？") : PR.t("删除这份 AI 导图？");
      const body = kind === "deep" ? PR.t("删掉后要重新剖析才有，会再调用一次模型。") : PR.t("已经放进论文笔记的不受影响；导图删掉后要重新生成，会再调用一次模型。");
      if (PR.confirm && !(await PR.confirm({ title, body, ok: PR.t("删除"), danger: true, at: el }))) return;
      try { A.data = Object.assign({}, A.data, await api("/delete", { kind })); render(); } catch (e) { PR.toast(esc(e.message)); }
    } else if (name === "note") insertNote();
    else if (name === "xmind") {
      const file = (paperTitle() + " " + PR.t("AI 导图")).replace(/[\\/:*?"<>|]/g, "");
      PR.noteLibraries.exportXmind(tree(rep.markdown), file).catch((e) => PR.toast(esc(e.message)));
    } else if (name === "fit" && A.mm) A.mm.fit();
  }

  document.addEventListener("submit", (e) => {
    if (e.target.id !== "yaForm") return;
    e.preventDefault();
    start(e.target);
  });
  document.addEventListener("click", (e) => {
    const v = e.target.closest && e.target.closest("[data-ya-view]");
    if (v && A.node && A.node.contains(v)) return show(v.dataset.yaView);
    const b = e.target.closest && e.target.closest("[data-ya]");
    if (b && A.node && A.node.contains(b)) act(b.dataset.ya, b);
  });
  document.addEventListener("visibilitychange", () => { if (visible() && OWN.some(running)) load(); });

  PR.yanmoAnalysis = {
    state: A, html,
    render(node) {  // dock-resources.js 在面板显示时调
      const first = A.node !== node;
      A.node = node;
      if (first) {
        A.sig = "";
        if (typeof ResizeObserver === "function") new ResizeObserver(() => { if (A.mm && node.clientHeight) A.mm.fit(); }).observe(node);
        // 面板藏起来（关掉侧栏、切到别的标签）时去掉智能划线在正文里的预览，再显示时画回来
        if (typeof MutationObserver === "function") new MutationObserver(() => {
          if (marks()) { if (!node.hidden && A.view === "marks") marks().shown(); else marks().hidden(); }
        }).observe(node, { attributes: true, attributeFilter: ["hidden"] });
      }
      render();
      if (first || !A.data) load();
      else if (OWN.some(running) && Date.now() - A.loadedAt > 2500) load();  // 面板刚切回来
    },
    refresh: render,  // yanmo-marks.js 数据变了时调
    open(view) {
      if (VIEWS.includes(view) && view !== A.view) { A.view = view; if (A.node) { render(); settle(view); } }
      if (PR.openSide) PR.openSide("analysis");
    },
  };

  // 任务按钮“查看”带着 ?panel=analysis（导图再带 &view=map）过来：阅读页画好后展开面板，再把参数去掉
  const params = new URLSearchParams(location.search);
  if (params.get("panel") === "analysis") {
    const view = params.get("view");
    let done = false;
    PR.on("rendered", () => {
      if (done) return;
      done = true;
      params.delete("panel");
      params.delete("view");
      history.replaceState(history.state, "", location.pathname + (params.toString() ? "?" + params : "") + location.hash);
      setTimeout(() => PR.yanmoAnalysis.open(view), 0);
    });
  }
})(window.PR);

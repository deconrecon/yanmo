/* 研墨：智能划线（阶段 4c），“AI 剖析”面板的第三个视图（yanmo-analysis.js 负责面板的标签和外框，这里画视图里面）。
   - 开始前：选范围（全文或某一章）、强度（精简、标准、详细）、模型，写明大概要调用几次、发多少字；
   - 做的时候：显示做到第几段、提出几条，能取消；可以接着读，做完会提示；
   - 做完：待确认的划线按章列出，正文里用虚线底色预览（CSS 高亮，不改正文）；逐条或按种类一起接受、不要。
     接受就像手动划线一样提交一条划线（可选把理由写进笔记），之后和自己划的没有区别；提示条里能撤销。
   数据来自 /api/p/<id>/yanmo-marks（easyread/yanmo/marks.py）。 */
(function (PR) {
  "use strict";
  const esc = PR.esc;
  const TYPES = [["key", "yellow"], ["method", "green"], ["background", "blue"], ["limit", "pink"]];
  const COLOR = Object.fromEntries(TYPES);
  const typeName = (t) => ({ key: PR.t("重点"), method: PR.t("方法与证据"), background: PR.t("背景"), limit: PR.t("局限") })[t] || t;
  const levelName = (l) => ({ concise: PR.t("精简"), standard: PR.t("标准"), detailed: PR.t("详细") })[l] || l;
  const levelHint = (l) => ({ concise: PR.t("只划最要紧的，每段最多一处"), standard: PR.t("每段一两处"), detailed: PR.t("连关键数字、定义、假设都划") })[l] || "";
  const KEY = { model: "yanmo-marks-model", level: "yanmo-marks-level", why: "yanmo-marks-why" };
  const M = { data: null, loading: false, error: "", timer: 0, again: false, filter: "", wasRunning: false, loadedAt: 0, section: "", level: "" };
  const api = (p, body) => PR.api("/api/p/" + encodeURIComponent(PR.pid) + "/yanmo-marks" + (p || ""), body ? { method: "POST", body } : undefined);
  const running = () => !!(M.data && M.data.run && M.data.run.state === "running");
  const pending = () => (M.data && M.data.items) || [];
  const shown = () => pending().filter((i) => !M.filter || i.type === M.filter);
  const store = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* 记不下就用默认 */ } };
  const recall = (k) => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } };

  function elapsed(iso) {
    const s = (Date.now() - new Date(iso)) / 1000;
    if (!iso || isNaN(s)) return "";
    return s < 60 ? PR.t("刚开始") : PR.t("已 {n} 分钟", { n: Math.floor(s / 60) });
  }

  /* ---------- 在正文里找原话 ---------- */
  const SKIP_RE = /[\s，,。.;；:：!！?？()（）[\]【】"'“”‘’「」『』—–\-·•、]/;
  function skeleton(text, punct) {
    const chars = [], pos = [];
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (/\s/.test(ch) || (punct && SKIP_RE.test(ch))) continue;
      chars.push(ch.toLowerCase());
      pos.push(i);
    }
    return [chars.join(""), pos];
  }
  /* quote 在 text 里的 [起, 止)：先原样找（有几处时挑前文对得上的），再不管空白，再不管空白和标点 */
  function findIn(text, quote, prefix) {
    if (!text || !quote) return null;
    let best = -1;
    for (let i = text.indexOf(quote); i >= 0; i = text.indexOf(quote, i + 1)) {
      if (best < 0 || (prefix && text.slice(0, i).endsWith(prefix.slice(-8)))) best = i;
    }
    if (best >= 0) return [best, best + quote.length];
    for (const punct of [false, true]) {
      const [sk, pos] = skeleton(text, punct), [q] = skeleton(quote, punct);
      if (q.length < 4) return null;
      const j = sk.indexOf(q);
      if (j >= 0) return [pos[j], pos[j + q.length - 1] + 1];
    }
    return null;
  }
  const holder = (key) => document.querySelector('#paper .zh[data-key="' + CSS.escape(key) + '"]');
  /* 网页排版里从 iframe 取这一块的文字容器和边（未翻译在 en）；论文和研墨风格排版走 #paper */
  function targetOf(item) {
    if (PR.webMarkRoots && PR.webContentWindow && PR.webContentWindow()) {
      const web = PR.webMarkRoots(item.anchor || item.key);
      return web && web.roots && web.roots.length ? { el: web.roots, side: web.side || "zh" } : null;
    }
    const el = holder(item.key);
    return el ? { el, side: "" } : null;
  }
  /* 条目在正文里的位置：{el, side, start, end, text}；那一段还没排出来或找不到原话返回 null */
  function locate(item) {
    const target = targetOf(item);
    if (!target || !PR.fullText) return null;
    const text = PR.fullText(target.el);
    const at = findIn(text, item.quote, item.prefix);
    return at ? { el: target.el, side: target.side, start: at[0], end: at[1], text } : null;
  }
  function rangeOf(at) {
    const nodes = PR.anchorTextNodes ? PR.anchorTextNodes(at.el) : [];
    if (!nodes.length) return null;
    const r = (nodes[0].ownerDocument || document).createRange();
    let pos = 0, started = false;
    for (const t of nodes) {
      const next = pos + t.data.length;
      if (!started && at.start < next) { r.setStart(t, at.start - pos); started = true; }
      if (started && at.end <= next) { r.setEnd(t, at.end - pos); return r; }
      pos = next;
    }
    return null;
  }

  /* ---------- 正文里的预览（CSS 高亮，不动正文的 DOM） ---------- */
  let previewOn = false, focusId = "", lastWebWin = null;
  function previewTargets() {
    const out = [{ doc: document, css: typeof CSS !== "undefined" ? CSS : null, Highlight: typeof Highlight === "function" ? Highlight : null }];
    const w = PR.webContentWindow && PR.webContentWindow();
    if (w && w.document !== document) out.push({ doc: w.document, css: w.CSS, Highlight: w.Highlight, win: w });
    return out.filter((t) => t.css && t.css.highlights && typeof t.Highlight === "function");
  }
  function wipe(css) {
    if (!css || !css.highlights) return;
    TYPES.forEach(([, c]) => css.highlights.delete("ym-" + c));
    css.highlights.delete("ym-focus");
  }
  function clearPreview() {
    for (const t of previewTargets()) wipe(t.css);
    if (lastWebWin) { wipe(lastWebWin.CSS); lastWebWin = null; }
    previewOn = false;
  }
  function drawPreview() {
    const targets = previewTargets();
    clearPreview();
    if (!targets.length) return;
    const ranges = [];
    for (const item of shown()) {
      const at = locate(item), r = at && rangeOf(at);
      if (!r) continue;
      ranges.push({ item, r, doc: (r.startContainer && r.startContainer.ownerDocument) || document });
    }
    for (const t of targets) {
      const sets = Object.fromEntries(TYPES.map(([, c]) => [c, []])), focus = [];
      for (const { item, r, doc } of ranges) {
        if (doc !== t.doc) continue;
        sets[COLOR[item.type] || "yellow"].push(r);
        if (item.id === focusId) focus.push(typeof r.cloneRange === "function" ? r.cloneRange() : r);
      }
      TYPES.forEach(([, c]) => { if (sets[c].length) t.css.highlights.set("ym-" + c, new t.Highlight(...sets[c])); });
      if (focus.length) t.css.highlights.set("ym-focus", new t.Highlight(...focus));
      if (t.win) lastWebWin = t.win;
    }
    previewOn = true;
  }
  const refreshPreview = PR.debounce ? PR.debounce(() => { if (previewOn) drawPreview(); }, 120) : () => { if (previewOn) drawPreview(); };
  ["reader", "rendered", "remote", "web-layout"].forEach((ev) => PR.on && PR.on(ev, refreshPreview));

  /* ---------- 画 ---------- */
  function savedModel(models) {
    const id = recall(KEY.model);
    const ok = (x) => x && models.some((m) => m.id === x && m.ready !== false);
    return ok(M.data.local_only ? "" : id) ? id : ok(M.data.default) ? M.data.default : ((models.find((m) => m.ready !== false) || {}).id || "");
  }
  function legend() {
    return '<div class="ym-legend">' + TYPES.map(([t, c]) => '<span class="ym-chip"><i class="dot-' + c + '"></i>' + esc(typeName(t)) + "</span>").join("") + "</div>";
  }
  function cost() {
    const plan = M.data.plan || {}, sec = (plan.sections || []).find((s) => s.id === M.section) || plan.all || {};
    return sec;
  }
  function estimate() {
    const c = cost(), lv = M.level;
    return PR.t("大约调用 {n} 次模型，发约 {chars} 字正文。", { n: c[lv] || 1, chars: c.chars || 0 });
  }
  function formHtml() {
    const models = M.data.models || [], pick = savedModel(models), plan = M.data.plan || {};
    M.level = M.level || (["concise", "standard", "detailed"].includes(recall(KEY.level)) ? recall(KEY.level) : "standard");
    const opts = models.map((m) => '<option value="' + esc(m.id) + '"' + (m.id === pick ? " selected" : "") + (m.ready === false ? " disabled" : "") + ">" +
      esc(m.label + (m.source ? " · " + m.source : "")) + "</option>").join("");
    const secs = '<option value="">' + esc(PR.t("全文")) + "</option>" + (plan.sections || []).map((s) =>
      '<option value="' + esc(s.id) + '"' + (s.id === M.section ? " selected" : "") + ">" + " ".repeat(Math.max(0, (s.level || 1) - 1)) + esc(s.label) + "</option>").join("");
    const levels = (M.data.levels || ["concise", "standard", "detailed"]).map((l) => '<label class="ym-level' + (l === M.level ? " on" : "") + '"><input type="radio" name="ymLevel" value="' + l + '"' +
      (l === M.level ? " checked" : "") + "><b>" + esc(levelName(l)) + "</b><span>" + esc(levelHint(l)) + "</span></label>").join("");
    return '<form class="ya-form" id="ymForm">' +
      '<p class="ya-intro">' + esc(PR.t("让模型按段读这篇论文，提出值得划的句子，分四种颜色。提出的先列在这里，你逐条接受了才变成划线。")) + "</p>" + legend() +
      '<label class="ya-field"><span>' + esc(PR.t("范围")) + '</span><select class="input" id="ymSection">' + secs + "</select></label>" +
      '<div class="ya-field"><span>' + esc(PR.t("强度")) + '</span><div class="ym-levels" role="radiogroup">' + levels + "</div></div>" +
      '<label class="ya-field"><span>' + esc(PR.t("模型")) + '</span><select class="input" id="ymModel"' + (models.length ? "" : " disabled") + ">" +
      (opts || '<option value="">' + esc(M.data.local_only ? PR.t("还没有本地模型") : PR.t("没有可用的模型")) + "</option>") + "</select></label>" +
      '<p class="ya-privacy" id="ymCost">' + esc(estimate()) + " " + esc(M.data.local_only ? PR.t("这篇论文仅用本地模型：正文只发给本地模型。") : PR.t("分段发给所选模型。")) + "</p>" +
      '<div class="ya-actions"><button class="btn accent sm" type="submit"' + (models.length ? "" : " disabled") + ">" + PR.icon("sparkle", "sm") + esc(PR.t("开始划线")) + "</button>" +
      (M.again ? '<button class="btn sm" type="button" data-ym="keep">' + esc(PR.t("先不划")) + "</button>" : "") + "</div></form>";
  }
  function runHtml() {
    const run = M.data.run;
    if (!run) return "";
    if (run.state === "running") {
      const msg = PR.t("正在划线…第 {done}/{total} 段，已提出 {found} 条，用 {model}，{elapsed}。可以接着读，做完会提示。",
        { done: run.done || 0, total: run.total || "?", found: run.found || 0, model: run.model || "", elapsed: elapsed(run.started) });
      return '<div class="ya-run" role="status"><span class="spin" aria-hidden="true"></span><span>' + esc(msg) +
        '</span><button class="btn sm line danger" type="button" data-ym="cancel">' + esc(PR.t("取消")) + "</button></div>";
    }
    if (run.state === "error") return '<p class="ya-run bad" role="alert">' + esc(PR.t("上次没划完：{msg}", { msg: run.error || "" })) + (pending().length ? esc(PR.t("（已提出的留着）")) : "") + "</p>";
    return "";
  }
  function itemHtml(i) {
    return '<li class="ym-item c-' + (COLOR[i.type] || "yellow") + (i.id === focusId ? " on" : "") + '" data-id="' + esc(i.id) + '" tabindex="-1">' +
      '<button type="button" class="ym-quote" data-ym="go" title="' + esc(PR.t("在正文里看")) + '"><span class="ym-tag">' + esc(typeName(i.type)) + "</span>" + esc(i.quote) + "</button>" +
      (i.why ? '<p class="ym-why">' + esc(i.why) + "</p>" : "") +
      '<div class="ym-acts"><button class="btn sm" type="button" data-ym="accept">' + esc(PR.t("接受")) + '</button><button class="btn sm line" type="button" data-ym="reject">' +
      esc(PR.t("不要")) + "</button>" + (i.page ? '<span class="ym-page">' + esc(PR.t("第 {page} 页", { page: i.page })) + "</span>" : "") + "</div></li>";
  }
  function listHtml() {
    if (M.filter && !shown().length) M.filter = "";  // 这一类处理完了，回到全部
    const all = pending(), list = shown(), counts = (M.data && M.data.counts) || {};
    const chip = (t, label, n) => '<button type="button" class="ym-filter' + (M.filter === t ? " on" : "") + '" data-ym="filter" data-type="' + t + '"' + (t && !n ? " disabled" : "") + ">" +
      (t ? '<i class="dot-' + COLOR[t] + '"></i>' : "") + esc(label) + " " + n + "</button>";
    let html = '<div class="ym-bar">' + chip("", PR.t("全部"), all.length) +
      TYPES.map(([t]) => chip(t, typeName(t), all.filter((i) => i.type === t).length)).join("") + "</div>" +
      '<div class="ym-bulk"><button class="btn sm accent" type="button" data-ym="accept-all">' + esc(M.filter ? PR.t("接受这一类 {n} 条", { n: list.length }) : PR.t("全部接受 {n} 条", { n: list.length })) + "</button>" +
      '<button class="btn sm line" type="button" data-ym="reject-all">' + esc(M.filter ? PR.t("这一类都不要") : PR.t("全部不要")) + "</button>" +
      '<label class="ym-why-opt"><input type="checkbox" id="ymWhy"' + (recall(KEY.why) === "1" ? " checked" : "") + ">" + esc(PR.t("接受时把理由写进划线的笔记")) + "</label></div>" +
      '<p class="ym-kbd-hint">' + esc(PR.t("键盘审阅：J/K 或 ↑/↓ 切换 · A/Enter 接受 · R/X/Backspace 不要")) + "</p>";
    let section = null;
    html += '<ol class="ym-list" tabindex="0">';
    for (const i of list) {
      if (i.section !== section) { section = i.section; html += '<li class="ym-sec">' + esc(section || PR.t("论文开头")) + "</li>"; }
      html += itemHtml(i);
    }
    html += "</ol>";
    if (counts.accepted || counts.rejected) html += '<p class="ym-done">' + esc(PR.t("已接受 {a} 条，不要 {r} 条。", { a: counts.accepted || 0, r: counts.rejected || 0 })) + "</p>";
    return html;
  }
  function body() {
    if (!M.data) return '<p class="hint">' + (M.error ? esc(M.error) : '<span class="spin"></span> ' + esc(PR.t("正在加载…"))) + "</p>";
    const busy = running(), items = pending().length;
    const counts = M.data.counts || {};
    const finished = !busy && !items && M.data.run && M.data.run.state === "done" && !M.again;
    return runHtml() + (!busy && (!items || M.again) ? (finished ? '<p class="ym-done">' + esc(PR.t("这一轮的都处理完了（接受 {a} 条，不要 {r} 条）。", { a: counts.accepted || 0, r: counts.rejected || 0 })) + "</p>" : "") + formHtml() : "") +
      (items ? listHtml() : busy ? "" : "");
  }
  function tools() {
    return M.data && !running() && pending().length && !M.again ? '<span class="grow"></span><button class="btn sm" type="button" data-ym="again">' + esc(PR.t("重新划线")) + "</button>" : "";
  }

  /* ---------- 取数、动作 ---------- */
  const panel = () => PR.yanmoAnalysis && PR.yanmoAnalysis.state.node;
  const visible = () => { const n = panel(); return !!(n && !n.hidden && n.isConnected && document.visibilityState === "visible" && PR.yanmoAnalysis.state.view === "marks"); };
  const redraw = () => { if (PR.yanmoAnalysis) PR.yanmoAnalysis.refresh(); };

  function settle() {
    const run = M.data && M.data.run;
    if (!run || running()) { M.wasRunning = running(); return; }
    if (!visible()) return;
    const told = PR.yanmoTasks ? PR.yanmoTasks.seen("marks", PR.pid, run.finished) : false;
    if (M.wasRunning && run.state === "done" && !told) PR.toast(esc(PR.t("智能划线做好了：提出 {n} 条，等你确认", { n: run.found || 0 })));
    M.wasRunning = false;
  }

  async function load() {
    if (M.loading) return;
    M.loading = true;
    M.loadedAt = Date.now();
    clearTimeout(M.timer);
    try { M.data = await api(); M.error = ""; } catch (e) { M.error = PR.t("没取到：{msg}", { msg: e.message }); }
    M.loading = false;
    settle();
    redraw();
    if (running()) M.timer = setTimeout(() => { if (visible()) load(); else M.timer = 0; }, 3000);
  }

  async function start(form) {
    const model = PR.$("#ymModel") ? PR.$("#ymModel").value : "";
    const btn = form.querySelector('[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      if (!M.data.local_only) store(KEY.model, model);
      store(KEY.level, M.level);
      const r = await api("/start", { level: M.level, section: M.section, model });
      M.data = Object.assign({}, M.data, r);
      M.again = false;
      M.wasRunning = true;
      M.filter = "";
      if (PR.yanmoTasks) PR.yanmoTasks.refresh();
      redraw();
      clearTimeout(M.timer);
      M.timer = setTimeout(load, 3000);
    } catch (e) {
      if (btn) btn.disabled = false;
      PR.toast(esc(PR.t("没开始：{msg}", { msg: e.message })));
    }
  }

  async function mark(ids, status, notes) {
    const r = await api("/mark", { ids, status, ...(notes ? { notes } : {}) });
    M.data = Object.assign({}, M.data, r);
    redraw();
  }

  function accept(items, opts) {
    if (!items.length) return Promise.resolve();
    if (PR.finishPaperChunks) PR.finishPaperChunks();  // 正文是分批排的：先排完，才找得到每一段
    const why = !!(PR.$("#ymWhy") && PR.$("#ymWhy").checked);
    const notes = {}, made = [];
    for (const i of items) {
      const at = locate(i);
      const note = { id: PR.uid("n"), anchor: i.anchor, key: i.key, kind: "highlight", color: COLOR[i.type] || "yellow", body: why ? i.why || "" : "",
        created: PR.nowIso(), ai: { model: i.model || "", mark: i.id } };
      if (at) {
        Object.assign(note, { start: at.start, quote: at.text.slice(at.start, at.end), prefix: at.text.slice(Math.max(0, at.start - 32), at.start), suffix: at.text.slice(at.end, at.end + 32) });
        if (at.side === "en") note.side = "en";
      }
      else Object.assign(note, { start: 0, quote: i.quote, prefix: i.prefix || "", suffix: i.suffix || "" });
      PR.saveNote(note);
      notes[i.id] = note.id;
      made.push(note);
    }
    const ids = items.map((i) => i.id);
    const p = mark(ids, "accepted", notes).then(() => { if (opts && opts.after) opts.after(); }).catch((e) => PR.toast(esc(e.message)));
    PR.toast(esc(items.length > 1 ? PR.t("已接受 {n} 条划线", { n: items.length }) : PR.t("已划线")), { label: PR.t("撤销"), fn: () => {
      made.forEach((n) => PR.commit({ op: "note_del", id: n.id }));
      mark(ids, "pending").catch((e) => PR.toast(esc(e.message)));
    } }, undoMs(items));
    return p;
  }

  const undoMs = (items) => (items.length > 1 ? 8000 : 0);  // 一次处理多条时，撤销提示留久一点

  function reject(items, opts) {
    if (!items.length) return Promise.resolve();
    const ids = items.map((i) => i.id);
    return mark(ids, "rejected").then(() => {
      PR.toast(esc(items.length > 1 ? PR.t("已去掉 {n} 条", { n: items.length }) : PR.t("已去掉这条")), { label: PR.t("撤销"), fn: () => mark(ids, "pending").catch((e) => PR.toast(esc(e.message))) }, undoMs(items));
      if (opts && opts.after) opts.after();
    }).catch((e) => PR.toast(esc(e.message)));
  }

  function go(item, opts) {
    focusId = item.id;
    if (PR.finishPaperChunks) PR.finishPaperChunks();
    const at = locate(item), r = at && rangeOf(at);
    if (PR.jumpTo) PR.jumpTo("b-" + item.anchor);
    drawPreview();
    PR.$$(".ym-item.on", panel()).forEach((el) => el.classList.remove("on"));
    const li = panel() && panel().querySelector('.ym-item[data-id="' + CSS.escape(item.id) + '"]');
    if (li) {
      li.classList.add("on");
      if (opts && opts.focus) {
        if (li.focus) li.focus();
        if (li.scrollIntoView) li.scrollIntoView({ block: "nearest" });
      }
    }
    if (!r) PR.toast(esc(PR.t("正文里没对上这句（那一段可能改过），接受后会尽量按原话找")));
  }

  /* 键盘审阅：焦点在清单内时接管 J/K/↑/↓/A/Enter/R/X/Backspace，避免触发阅读页全局快捷键 */
  let reviewBusy = false;
  function afterReview(nextId, prevIdx) {
    const list = shown();
    if (!list.length) { focusId = ""; return; }
    const next = (nextId && list.find((i) => i.id === nextId)) || list[Math.min(prevIdx, list.length - 1)];
    if (next) go(next, { focus: true });
  }
  function decide(action, item, list, idx) {
    if (reviewBusy) return;
    const nextId = (list[idx + 1] || list[idx - 1] || {}).id || "";
    reviewBusy = true;
    const after = () => afterReview(nextId, idx);
    Promise.resolve(action === "accept" ? accept([item], { after }) : reject([item], { after })).finally(() => { reviewBusy = false; });
  }
  function onKeyDown(e) {
    if (!visible() || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const target = e.target;
    if (!target || (target.closest && target.closest("textarea, input, select, [contenteditable]"))) return;
    const n = panel();
    if (!n || !n.contains(target) || !(target.closest && target.closest(".ym-list"))) return;
    const list = shown();
    if (!list.length) return;
    const raw = e.key || "", k = raw.toLowerCase();
    const move = k === "j" || raw === "ArrowDown" ? 1 : k === "k" || raw === "ArrowUp" ? -1 : 0;
    const onRejectBtn = !!(target.closest && target.closest('[data-ym="reject"]'));
    const wantAccept = k === "a" || (raw === "Enter" && !onRejectBtn);
    const wantReject = k === "r" || k === "x" || raw === "Backspace" || (raw === "Enter" && onRejectBtn);
    if (!move && !wantAccept && !wantReject) return;

    const itemEl = target.closest && target.closest(".ym-item");
    let idx = itemEl && itemEl.dataset && itemEl.dataset.id ? list.findIndex((i) => i.id === itemEl.dataset.id) : -1;
    if (idx < 0 && focusId) idx = list.findIndex((i) => i.id === focusId);

    if (move) {
      e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      const nextIdx = idx < 0 ? 0 : Math.max(0, Math.min(list.length - 1, idx + move));
      go(list[nextIdx], { focus: true });
      return;
    }
    if (idx < 0) return;
    e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    decide(wantAccept ? "accept" : "reject", list[idx], list, idx);
  }

  async function act(name, el) {
    const li = el.closest(".ym-item"), item = li && pending().find((i) => i.id === li.dataset.id);
    if (name === "cancel") {
      el.disabled = true;
      await api("/cancel", {}).catch(() => {});
      await load();
      if (PR.yanmoTasks) PR.yanmoTasks.refresh();
    } else if (name === "again") { M.again = true; redraw(); }
    else if (name === "keep") { M.again = false; redraw(); }
    else if (name === "filter") { M.filter = el.dataset.type || ""; redraw(); }
    else if (name === "go" && item) go(item);
    else if (name === "accept" && item) accept([item]);
    else if (name === "reject" && item) reject([item]);
    else if (name === "accept-all") accept(shown());
    else if (name === "reject-all") {
      const list = shown();
      if (list.length > 3 && PR.confirm && !(await PR.confirm({ title: PR.t("{n} 条都不要？", { n: list.length }), body: PR.t("可以在提示条里撤销。"), ok: PR.t("都不要"), at: el }))) return;
      reject(list);
    }
  }

  document.addEventListener("submit", (e) => {
    if (e.target.id !== "ymForm") return;
    e.preventDefault();
    start(e.target);
  });
  document.addEventListener("change", (e) => {
    const n = panel();
    if (!n || !n.contains(e.target)) return;
    if (e.target.id === "ymSection") M.section = e.target.value;
    else if (e.target.name === "ymLevel") M.level = e.target.value;
    else if (e.target.id === "ymWhy") { store(KEY.why, e.target.checked ? "1" : "0"); return; }
    else return;
    n.querySelectorAll(".ym-level").forEach((l) => l.classList.toggle("on", l.querySelector("input").checked));
    const c = n.querySelector("#ymCost");
    if (c) c.textContent = estimate() + " " + (M.data.local_only ? PR.t("这篇论文仅用本地模型：正文只发给本地模型。") : PR.t("分段发给所选模型。"));
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-ym]"), n = panel();
    if (b && n && n.contains(b)) act(b.dataset.ym, b);
  });
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("visibilitychange", () => { if (visible() && running()) load(); });

  /* yanmo-analysis.js 调这些 */
  PR.yanmoMarks = {
    state: M,
    running,
    sig: () => [M.data, M.again, M.filter, M.error, running() ? Math.floor(Date.now() / 60000) : 0],
    tools,
    html: body,
    shown() {  // 视图画好之后：第一次取数；在跑的隔一会儿再取；正文里画预览
      if (!M.data || (running() && Date.now() - M.loadedAt > 2500)) load();
      else if (running() && !M.timer) M.timer = setTimeout(load, 3000);
      drawPreview();
    },
    hidden() { clearPreview(); focusId = ""; },
    settle,
    _findIn: findIn,  // 给测试
    _locate: locate,
    _rangeOf: rangeOf,
  };
})(window.PR);

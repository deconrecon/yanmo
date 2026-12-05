/* 研墨：问文献库（文献库右侧滑出的跨论文问答面板）。
   不打开论文也能对选中的几篇、某个分类或整个文献库提问；对话存在文献库的 .yanmo/ask/chat.json。 */
(function (PR) {
  "use strict";
  const L = PR.lib;
  const T = PR.catTree;
  const st = {
    open: false,
    threads: [],
    threadsLoaded: false,
    cur: null,
    curTitle: "",
    messages: [],
    scope: {},
    models: [],
    defModel: "",
    model: "",
    modelsLoaded: false,
    historyOpen: false,
    scopeOpen: false,
    loadingThread: false,
    streaming: null,
    draft: "",
  };
  let panelEl = null, threadSeq = 0;

  /* ---------- 范围 ---------- */
  function normalizeScope(scope) {
    if (scope && Array.isArray(scope.papers) && scope.papers.length) {
      const seen = new Set(), papers = [];
      for (const id of scope.papers) {
        if (typeof id === "string" && id && !seen.has(id)) { seen.add(id); papers.push(id); }
      }
      if (papers.length) return { papers };
    }
    if (scope && typeof scope.category === "string" && scope.category.trim()) {
      return { category: scope.category.trim() };
    }
    return {};
  }

  function sameScope(a, b) {
    const x = normalizeScope(a), y = normalizeScope(b);
    if (x.papers || y.papers) {
      return !!(x.papers && y.papers && x.papers.length === y.papers.length && x.papers.every((id, i) => id === y.papers[i]));
    }
    return (x.category || "") === (y.category || "");
  }

  function paperTitle(item) {
    if (!item) return "";
    if (PR.titles) return PR.titles(item).main;
    return item.display_title || item.title_zh || item.title_en || item.id || "";
  }

  function scopeLabel(scope) {
    const s = normalizeScope(scope);
    if (s.papers) return PR.t("这 {n} 篇", { n: s.papers.length });
    if (s.category) return PR.t("分类：{name}", { name: T ? T.label(s.category) : s.category });
    return PR.t("整个文献库");
  }

  function scopePaperTitles(scope) {
    const s = normalizeScope(scope);
    const items = (L && L.items) || [];
    if (s.papers) {
      return s.papers.map((id) => {
        const it = L?.byId ? L.byId(id) : items.find((x) => x.id === id);
        return it ? paperTitle(it) : id;
      });
    }
    if (s.category) {
      return items.filter((i) => i.ai_indexed !== false && !i.load_error && (L?.inCat ? L.inCat(i, s.category) : (i.tags || []).includes(s.category)))
        .map(paperTitle);
    }
    return items.filter((i) => i.ai_indexed !== false && !i.load_error).map(paperTitle);
  }

  function scopeItems(scope) {
    const s = normalizeScope(scope);
    const items = (L && L.items) || [];
    if (s.papers) {
      return s.papers
        .map((id) => (L?.byId ? L.byId(id) : items.find((x) => x.id === id)))
        .filter((i) => i && !i.load_error);
    }
    if (s.category) {
      return items.filter((i) => i.ai_indexed !== false && !i.load_error && (L?.inCat ? L.inCat(i, s.category) : (i.tags || []).includes(s.category)));
    }
    return items.filter((i) => i.ai_indexed !== false && !i.load_error);
  }

  const hasText = (i) => i.source_type === "web" || i.done_pages > 0;

  function noTextNotice(scope) {
    const s = normalizeScope(scope);
    const all = scopeItems(s);
    if (!all.length) return null;
    const missing = all.filter((i) => !hasText(i));
    if (!missing.length) return null;
    const names = missing.map(paperTitle);
    const title = names.length <= 8
      ? names.join("\n")
      : names.slice(0, 8).join("\n") + "\n" + PR.t("等 {n} 篇", { n: names.length });
    const allMissing = missing.length === all.length;
    const text = allMissing
      ? (s.papers ? PR.t("选中的论文都还没翻译或整理原文，先打开论文翻译或整理原文再问") : PR.t("这里的论文都还没翻译或整理原文，先打开论文翻译或整理原文再问"))
      : s.papers
        ? PR.t("其中 {n} 篇还没翻译或整理原文，问不到内容", { n: missing.length })
        : PR.t("这里有 {n} 篇还没翻译或整理原文，问不到内容", { n: missing.length });
    return { text, title, count: missing.length, total: all.length, all: allMissing };
  }

  function noTextBarHtml() {
    const info = noTextNotice(st.scope);
    if (!info) return "";
    return '<p class="yask-notext-warn" data-ask-notext title="' + PR.esc(info.title) + '">' + PR.esc(info.text) + "</p>";
  }

  function scopeTooltip(scope) {
    const names = scopePaperTitles(scope);
    if (!names.length) return scopeLabel(scope);
    if (names.length <= 8) return names.join("\n");
    return names.slice(0, 8).join("\n") + "\n" + PR.t("等 {n} 篇", { n: names.length });
  }

  function selectedPaperIds() {
    if (L?.picking && L.picked && L.picked.size) {
      const items = (L.items || []).filter((i) => L.picked.has(i.id)).map((i) => i.id);
      return items.length ? items : Array.from(L.picked);
    }
    if (L?.selected && (!L.byId || L.byId(L.selected))) return [L.selected];
    return [];
  }

  /* ---------- 引用与出处渲染 ---------- */
  const sourceHref = (s) => "/read/" + encodeURIComponent(s.paper) + "#b-" + encodeURIComponent(s.anchor);

  function linkCitationsFallback(html, sources) {
    let skip = 0;
    return html.replace(/(<\/?(?:a|code|pre)\b[^>]*>|<[^>]+>)|(\[(\d+)\])/gi, (raw, tag, bracket, num) => {
      if (tag) {
        if (/^<(?:a|code|pre)\b/i.test(tag)) skip++;
        else if (/^<\/(?:a|code|pre)\b/i.test(tag)) skip = Math.max(0, skip - 1);
        return tag;
      }
      if (skip) return raw;
      const src = sources[Number(num) - 1];
      if (!src) return raw;
      return '<a class="yask-cite" data-ask-src href="' + PR.esc(sourceHref(src)) + '" target="_blank" rel="noopener">' + PR.esc(bracket) + "</a>";
    });
  }

  function renderBody(message) {
    const html = PR.mdBlocks ? PR.mdBlocks(message.content, { cite: false, xref: false }) : "<p>" + PR.esc(message.content) + "</p>";
    if (!message.sources || !message.sources.length) return html;
    if (typeof document !== "undefined" && document.createElement && document.createTreeWalker && typeof NodeFilter !== "undefined") {
      const node = document.createElement("div");
      node.innerHTML = html;
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), leaves = [];
      while (walker.nextNode()) {
        if (!walker.currentNode.parentElement?.closest?.("a, code, pre, .katex")) leaves.push(walker.currentNode);
      }
      for (const leaf of leaves) {
        if (!/\[\d+\]/.test(leaf.data)) continue;
        leaf.replaceWith(...leaf.data.split(/(\[\d+\])/).map((part) => {
          const match = /^\[(\d+)\]$/.exec(part), src = match && message.sources[Number(match[1]) - 1];
          if (!src) return part;
          const a = document.createElement("a");
          a.className = "yask-cite";
          a.setAttribute("data-ask-src", "");
          a.href = sourceHref(src);
          a.target = "_blank";
          a.rel = "noopener";
          a.textContent = part;
          return a;
        }));
      }
      return node.innerHTML;
    }
    return linkCitationsFallback(html, message.sources);
  }

  function renderReferences(message, live) {
    const parts = [];
    if (message.sources && message.sources.length) {
      const entries = message.sources.map((s) =>
        '<li><a data-ask-src href="' + PR.esc(sourceHref(s)) + '" target="_blank" rel="noopener">' +
        PR.esc(s.title || s.paper) + "</a><br>" + PR.esc(s.text || "") + "</li>"
      ).join("");
      parts.push('<details class="yask-sources"><summary>' + PR.esc(PR.t("参考原文（{n} 段）", { n: message.sources.length })) + "</summary><ol>" + entries + "</ol></details>");
    } else if (!live && Array.isArray(message.sources) && !message.sources.length && !String(message.content || "").includes(PR.t("没有找到相关段落"))) {
      parts.push('<p class="hint yask-note">' + PR.esc(PR.t("没有找到相关段落")) + "</p>");
    }
    // 没翻译也没整理原文的论文查不到内容：单独说清原因，不再混在“本次未提供正文”里
    const noText = message.no_text && message.no_text.n ? message.no_text : null;
    const noTextNames = new Set(noText ? noText.names || [] : []);
    const missing = (message.missing || []).filter((t) => !noTextNames.has(t));
    if (missing.length) {
      parts.push('<p class="hint yask-note">' + PR.esc(PR.t("本次未提供正文：{names}", { names: missing.join(" · ") })) + "</p>");
    }
    if (noText) {
      const shown = (noText.names || []).slice(0, 3).join(" · ") + (noText.n > 3 ? " …" : "");
      parts.push('<p class="hint yask-note yask-notext-note">' + PR.esc(PR.t("{n} 篇还没翻译或整理原文，暂时查不到内容：{names}", { n: noText.n, names: shown })) + "</p>");
    }
    if (message.local_skipped) {
      parts.push('<p class="hint yask-note yask-local-note">' + PR.esc(PR.t("{n} 篇仅用本地模型的论文没有发给当前模型", { n: message.local_skipped })) + "</p>");
    }
    return parts.join("");
  }

  /* ---------- 侧栏入口 ---------- */
  function refreshSide() {
    if (PR.$ && PR.$("#side") && PR.renderSide) PR.renderSide();
  }

  if (L) {
    L.askSideRow = function () {
      const n = st.threads.length;
      if (!n) return "";
      const slot = PR.foldSlot ? PR.foldSlot(false) : "";
      return '<button type="button" class="srow tree' + (st.open ? " on" : "") + '" data-yanmo-ask aria-label="' +
        PR.esc(PR.t("AI 对话（{n}）", { n })) + '">' + slot + PR.icon("sparkle", "sm") +
        '<span class="t">' + PR.esc(PR.t("AI 对话")) + '</span><span class="n">' + n + "</span></button>";
    };
  }

  /* ---------- 画面 ---------- */
  const when = (iso) => (iso && PR.shortTime ? PR.shortTime(iso) : "");

  function historyHtml() {
    if (!st.historyOpen) return "";
    const busy = !!st.streaming;
    const rows = st.threads.map((t) => {
      const meta = [when(t.updated), scopeLabel(t.scope), t.n ? PR.t("{n} 问", { n: t.n }) : ""].filter(Boolean).join(" · ");
      return '<div class="yask-hist-item' + (t.id === st.cur ? " on" : "") + '" data-ask-thread="' + PR.esc(t.id) + '" role="button" tabindex="0">' +
        '<div class="yask-hist-t">' + PR.esc(t.title || PR.t("新对话")) + "</div>" +
        '<div class="yask-hist-m">' + PR.esc(meta) + "</div>" +
        '<button type="button" class="yask-hist-act" data-ask="rename" data-tid="' + PR.esc(t.id) + '" title="' + PR.esc(busy ? PR.t("请先停止当前回答") : PR.t("改名")) + '"' + (busy ? " disabled" : "") + ">" + PR.icon("edit", "sm") + "</button>" +
        '<button type="button" class="yask-hist-act" data-ask="delete" data-tid="' + PR.esc(t.id) + '" title="' + PR.esc(busy ? PR.t("请先停止当前回答") : PR.t("删除")) + '"' + (busy ? " disabled" : "") + ">" + PR.icon("trash", "sm") + "</button></div>";
    }).join("");
    return '<div class="yask-pop" data-ask-pop="history">' + (rows || '<div class="yask-pop-empty">' + PR.esc(PR.t("还没有对话。")) + "</div>") + "</div>";
  }

  function scopeMenuHtml() {
    if (!st.scopeOpen) return "";
    const cur = normalizeScope(st.scope);
    const sel = selectedPaperIds();
    const cats = L?.cats ? L.cats() : [];
    const allCount = ((L && L.items) || []).filter((i) => i.ai_indexed !== false && !i.load_error).length;
    let html = '<button type="button" class="yask-scope-opt' + (sameScope(cur, {}) ? " on" : "") + '" data-ask-scope="all">' +
      PR.icon("book", "sm") + "<span>" + PR.esc(PR.t("整个文献库")) + "</span><small>" + allCount + "</small></button>";
    html += '<button type="button" class="yask-scope-opt' + (sel.length && sameScope(cur, { papers: sel }) ? " on" : "") + '" data-ask-scope="selected"' + (sel.length ? "" : " disabled") + ">" +
      PR.icon("check", "sm") + "<span>" + PR.esc(sel.length ? PR.t("当前选中的论文（{n} 篇）", { n: sel.length }) : PR.t("当前选中的论文")) + "</span>" +
      "<small>" + PR.esc(sel.length ? String(sel.length) : PR.t("未选中论文")) + "</small></button>";
    if (cats.length) {
      html += '<hr><div class="yask-scope-sec">' + PR.esc(PR.t("分类")) + "</div>";
      html += cats.map((c) => {
        const d = T ? T.depth(c) : 0;
        const n = ((L && L.items) || []).filter((i) => i.ai_indexed !== false && !i.load_error && (L?.inCat ? L.inCat(i, c) : (i.tags || []).includes(c))).length;
        return '<button type="button" class="yask-scope-opt' + (sameScope(cur, { category: c }) ? " on" : "") + '" data-ask-scope="cat" data-cat="' + PR.esc(c) + '"' +
          (d ? ' style="--lvl:' + d + '"' : "") + ' title="' + PR.esc(T ? T.label(c) : c) + '">' +
          PR.icon("folder", "sm") + "<span>" + PR.esc(T ? T.leaf(c) : c) + "</span><small>" + n + "</small></button>";
      }).join("");
    }
    return '<div class="yask-pop" data-ask-pop="scope">' + html + "</div>";
  }

  function headHtml() {
    const busy = !!st.streaming;
    const label = scopeLabel(st.scope);
    const tip = scopeTooltip(st.scope);
    return '<div class="yask-head"><div class="yask-top">' +
      '<h2 class="yask-title">' + PR.esc(PR.t("问文献库")) + '</h2><span class="grow"></span>' +
      '<button type="button" class="btn sm line" data-ask="history" aria-expanded="' + st.historyOpen + '">' + PR.esc(PR.t("历史")) + (st.threads.length ? " (" + st.threads.length + ")" : "") + "</button>" +
      '<button type="button" class="btn sm line" data-ask="new"' + (busy ? ' disabled title="' + PR.esc(PR.t("请先停止当前回答")) + '"' : "") + ">" + PR.esc(PR.t("新对话")) + "</button>" +
      '<button type="button" class="btn icon" data-ask="close" title="' + PR.esc(PR.t("收起（Esc）")) + '" aria-label="' + PR.esc(PR.t("关闭")) + '">×</button>' +
      '</div><div class="yask-scope-row">' +
      '<button type="button" class="yask-scope" data-ask="scope" aria-expanded="' + st.scopeOpen + '" title="' + PR.esc(tip) + '"' + (busy ? " disabled" : "") + ">" +
      "<span>" + PR.esc(label) + "</span>" + PR.icon("chevron", "sm") + "</button>" +
      "</div>" + historyHtml() + scopeMenuHtml() + "</div>";
  }

  function emptyHtml() {
    const sugs = [
      PR.t("这几篇的方法有什么不同？"),
      PR.t("各自用了哪些数据集和指标？"),
      PR.t("有哪些共同的局限？"),
    ];
    return '<div class="yask-empty"><p class="yask-intro">' + PR.esc(PR.t("直接对所选范围内的论文提问，回答会附上可点击的原文出处。")) + "</p>" +
      '<div class="yask-sugs">' + sugs.map((q) => '<button type="button" data-ask="suggest">' + PR.esc(q) + "</button>").join("") + "</div>" +
      '<div class="yask-empty-scope"><button type="button" class="linkish" data-ask="scope">' + PR.esc(PR.t("切换范围")) + "</button></div></div>";
  }

  function msgHtml(m, index) {
    if (m.role === "user") {
      const content = PR.md ? PR.md(m.content, { cite: false, xref: false }) : PR.esc(m.content);
      return '<div class="yask-msg user"><div class="yask-bubble">' + content + "</div>" +
        (m.library_scope ? '<small class="hint">' + PR.esc(scopeLabel(m.library_scope)) + "</small>" : "") + "</div>";
    }
    const live = !!(st.streaming && st.streaming.msg === m);
    const body = m.error ? PR.esc(m.error) : m.content ? renderBody(m) : '<p class="yask-thinking"><i></i><i></i><i></i></p>';
    const usage = !live && m.usage && m.usage.calls && PR.fmtTokens
      ? '<span class="yask-usage" title="' + PR.esc(PR.t("输入 {input}（缓存命中 {cached}），输出 {output}", {
          input: PR.fmtTokens(m.usage.input), cached: PR.fmtTokens(m.usage.cached), output: PR.fmtTokens(m.usage.output),
        })) + '">' + PR.fmtTokens(m.usage.input + m.usage.output) + " token</span>"
      : "";
    const acts = !live && !m.error && m.content
      ? '<div class="yask-acts"><button type="button" data-ask="copy" data-i="' + index + '">' + PR.icon("copy", "sm") + PR.esc(PR.t("复制")) + "</button>" + usage + "</div>"
      : "";
    return '<div class="yask-msg ai' + (m.error ? " err" : "") + '" data-i="' + index + '">' +
      '<div class="yask-who"><span class="yask-av">' + PR.icon("sparkle", "sm") + "</span>" + PR.esc(m.model || "AI") + (live ? ' <span class="spin"></span>' : "") + "</div>" +
      '<div class="yask-body">' + body + "</div>" +
      '<div class="yask-refs">' + renderReferences(m, live) + "</div>" + acts + "</div>";
  }

  function composerHtml() {
    const busy = !!st.streaming;
    const opts = st.models.length
      ? st.models.map((m) => {
          const suffix = m.ready === false ? " (" + PR.t("还不能用") + ")" : "";
          return '<option value="' + PR.esc(m.id) + '"' + (m.id === st.model ? " selected" : "") + (m.ready === false ? " disabled" : "") + ">" +
            PR.esc((m.label || m.name || m.id) + suffix) + "</option>";
        }).join("")
      : '<option value="">' + PR.esc(st.modelsLoaded ? PR.t("模型") : PR.t("加载中…")) + "</option>";
    const actionBtn = busy
      ? '<button type="button" class="btn sm line" data-ask="stop" title="' + PR.esc(PR.t("停止")) + '">' + PR.icon("stop", "sm") + PR.esc(PR.t("停止")) + "</button>"
      : '<button type="button" class="btn sm accent" data-ask="send" title="' + PR.esc(PR.t("发送（Enter）；换行用 Shift+Enter")) + '">' + PR.esc(PR.t("发送")) + "</button>";
    return '<div class="yask-compose">' +
      '<textarea id="yanmoAskInput" rows="2" aria-label="' + PR.esc(PR.t("问文献库")) + '" placeholder="' + PR.esc(PR.t("输入问题，按 Enter 发送…")) + '">' + PR.esc(st.draft) + "</textarea>" +
      '<div class="yask-bar"><select class="input yask-model" data-ask="model" aria-label="' + PR.esc(PR.t("模型")) + '"' + (busy ? " disabled" : "") + ">" + opts + "</select>" +
      actionBtn + "</div></div>";
  }

  function ensurePanel() {
    if (panelEl) return panelEl;
    const el = document.createElement("aside");
    el.id = "yanmoAsk";
    el.className = "yanmo-ask";
    el.setAttribute("role", "complementary");
    el.setAttribute("aria-label", PR.t("问文献库"));
    el.setAttribute("aria-hidden", "true");
    el.inert = true;
    document.body.appendChild(el);
    bindPanel(el);
    panelEl = el;
    return el;
  }

  function render() {
    if (!panelEl && !st.open) return;
    const el = ensurePanel();
    const ta = el.querySelector?.("#yanmoAskInput");
    if (ta) st.draft = ta.value;
    el.classList.toggle("open", st.open);
    el.setAttribute("aria-hidden", String(!st.open));
    el.inert = !st.open;
    if (!st.open) return;
    const body = st.loadingThread
      ? '<p class="hint" style="padding:16px">' + PR.esc(PR.t("加载中…")) + "</p>"
      : st.messages.length ? st.messages.map(msgHtml).join("") : emptyHtml();
    el.innerHTML = headHtml() + '<div class="yask-scroll" id="yanmoAskList">' + body + "</div>" +
      '<div class="yask-notext-slot" data-ask-notext-slot>' + noTextBarHtml() + "</div>" + composerHtml();
    const box = el.querySelector?.("#yanmoAskList");
    if (box) box.scrollTop = box.scrollHeight;
    const input = el.querySelector?.("#yanmoAskInput");
    if (input && PR.autosize) PR.autosize(input);
  }

  // 文献库列表每次重画都会调到：只原地改提示行，不整块重画（免得读到一半的回答被滚到底、输入框丢焦点）
  function refresh() {
    if (!st.open || !panelEl) return;
    const slot = panelEl.querySelector?.("[data-ask-notext-slot]");
    if (slot) slot.innerHTML = noTextBarHtml();
    const scopeBtn = panelEl.querySelector?.(".yask-scope");
    if (scopeBtn) scopeBtn.title = scopeTooltip(st.scope);
  }

  function renderLive() {
    if (!panelEl || !st.streaming) return;
    const msg = st.streaming.msg;
    const idx = st.messages.indexOf(msg);
    const card = idx >= 0 ? panelEl.querySelector?.('.yask-msg.ai[data-i="' + idx + '"]') : null;
    if (!card) return;
    const body = card.querySelector?.(".yask-body");
    if (body) body.innerHTML = msg.content ? renderBody(msg) : '<p class="yask-thinking"><i></i><i></i><i></i></p>';
    const refs = card.querySelector?.(".yask-refs");
    if (refs) refs.innerHTML = renderReferences(msg, true);
    const box = panelEl.querySelector?.("#yanmoAskList");
    if (box && box.scrollHeight - box.scrollTop - box.clientHeight < 160) box.scrollTop = box.scrollHeight;
  }
  const renderLiveSoon = PR.throttle ? PR.throttle(renderLive, 60) : renderLive;

  function focusInput() {
    setTimeout(() => {
      const input = panelEl?.querySelector?.("#yanmoAskInput");
      if (st.open && input && input.focus) input.focus();
    }, 30);
  }

  /* ---------- 数据加载 ---------- */
  async function loadModels(force) {
    if (st.modelsLoaded && !force) return st.models;
    try {
      const d = await PR.api("/api/chat/models");
      st.models = Array.isArray(d?.models) ? d.models : [];
      st.defModel = d?.default || (st.models[0]?.id || "");
      if (!st.model || !st.models.some((m) => m.id === st.model)) st.model = st.defModel;
      st.modelsLoaded = true;
      if (st.open) render();
    } catch (e) {
      st.modelsLoaded = true;
    }
    return st.models;
  }

  async function loadThreads() {
    try {
      const d = await PR.api("/api/yanmo/ask");
      st.threads = Array.isArray(d?.threads) ? d.threads : [];
      st.threadsLoaded = true;
      refreshSide();
      if (st.open) render();
    } catch (e) {
      /* 后端不可用时静默跳过 */
    }
    return st.threads;
  }

  async function openThread(tid) {
    if (!tid || st.streaming) return;
    const seq = ++threadSeq;
    st.historyOpen = false;
    st.scopeOpen = false;
    st.loadingThread = true;
    st.cur = tid;
    render();
    try {
      const d = await PR.api("/api/yanmo/ask?id=" + encodeURIComponent(tid));
      if (seq !== threadSeq) return;
      st.cur = d.id;
      st.curTitle = d.title || "";
      st.messages = Array.isArray(d.messages) ? d.messages : [];
      st.scope = normalizeScope(d.scope);
      if (d.model && st.models.some((m) => m.id === d.model)) st.model = d.model;
      st.loadingThread = false;
      render();
      focusInput();
    } catch (e) {
      if (seq !== threadSeq) return;
      st.loadingThread = false;
      PR.toast?.(PR.t("读不到对话记录：{msg}", { msg: PR.esc(e.message) }));
      render();
    }
  }

  function setDraft(val) {
    st.draft = val;
    const input = panelEl?.querySelector?.("#yanmoAskInput");
    if (input) input.value = val;
  }

  function newChat(scope) {
    if (st.streaming) return;
    threadSeq++;
    st.cur = null;
    st.curTitle = "";
    st.messages = [];
    st.loadingThread = false;
    st.historyOpen = false;
    st.scopeOpen = false;
    setDraft("");
    if (scope !== undefined) st.scope = normalizeScope(scope);
    render();
    focusInput();
  }

  async function open(opts) {
    opts = opts || {};
    st.open = true;
    st.historyOpen = false;
    st.scopeOpen = false;
    if (opts.fresh && !st.streaming) {
      threadSeq++;
      st.cur = null;
      st.curTitle = "";
      st.messages = [];
      st.loadingThread = false;
      setDraft("");
    }
    if (opts.scope !== undefined && !st.streaming) st.scope = normalizeScope(opts.scope);
    render();
    refreshSide();
    const jobs = [loadModels(false)];
    if (!st.threadsLoaded) jobs.push(loadThreads());
    await Promise.all(jobs);
    if (opts.threadId) await openThread(opts.threadId);
    else focusInput();
  }

  async function openLatest() {
    st.open = true;
    st.historyOpen = false;
    st.scopeOpen = false;
    render();
    refreshSide();
    await Promise.all([loadModels(false), loadThreads()]);
    if (st.threads.length) {
      await openThread(st.threads[0].id);
    } else {
      newChat({});
    }
  }

  function close() {
    if (!st.open) return;
    st.open = false;
    st.historyOpen = false;
    st.scopeOpen = false;
    render();
    refreshSide();
  }

  async function renameThread(tid) {
    if (st.streaming) return PR.toast?.(PR.t("请先停止当前回答，再修改对话"));
    const t = st.threads.find((x) => x.id === tid);
    if (!t) return;
    const title = await PR.promptText({ title: PR.t("对话改名"), value: t.title, ok: PR.t("改名") });
    if (!title) return;
    try {
      const updated = await PR.api("/api/yanmo/ask/edit", { method: "POST", body: { thread: tid, action: "rename", title } });
      t.title = updated?.title || title;
      if (st.cur === tid) st.curTitle = t.title;
      render();
    } catch (e) {
      PR.toast?.(PR.t("保存失败：{msg}", { msg: PR.esc(e.message) }));
    }
  }

  async function deleteThread(tid) {
    if (st.streaming) return PR.toast?.(PR.t("请先停止当前回答，再修改对话"));
    const t = st.threads.find((x) => x.id === tid);
    if (!t) return;
    const ok = await PR.confirm({
      title: PR.t("删除这个对话？"),
      body: PR.t("「{title}」。删了不能撤销。", { title: t.title || PR.t("新对话") }),
      ok: PR.t("删除"),
      danger: true,
    });
    if (!ok) return;
    try {
      await PR.api("/api/yanmo/ask/edit", { method: "POST", body: { thread: tid, action: "delete" } });
      st.threads = st.threads.filter((x) => x.id !== tid);
      if (st.cur === tid) {
        st.cur = null;
        st.curTitle = "";
        st.messages = [];
      }
      refreshSide();
      render();
    } catch (e) {
      PR.toast?.(PR.t("删除失败：{msg}", { msg: PR.esc(e.message) }));
    }
  }

  /* ---------- 流式发送 ---------- */
  function stop() {
    if (st.streaming) st.streaming.ctrl.abort();
  }

  async function send(explicitText) {
    if (st.streaming) return;
    const input = panelEl?.querySelector?.("#yanmoAskInput");
    const raw = explicitText != null ? explicitText : (input ? input.value : st.draft);
    const text = String(raw || "").trim();
    if (!text) return;
    if (!st.modelsLoaded) await loadModels(false);
    const scope = normalizeScope(st.scope);
    const modelId = st.model || st.defModel || "";
    const modelObj = st.models.find((m) => m.id === modelId) || st.models[0] || { label: PR.t("模型") };
    const user = { role: "user", content: text, library_scope: scope };
    const msg = { role: "assistant", content: "", model: modelObj.label || modelObj.name || "AI" };
    st.messages.push(user, msg);
    const ctrl = new AbortController();
    st.streaming = { ctrl, msg };
    setDraft("");
    st.historyOpen = false;
    st.scopeOpen = false;
    render();

    function applyEvent(line) {
      if (!line.trim()) return;
      const ev = JSON.parse(line);
      if (ev.thread) st.cur = ev.thread;
      if (ev.sources !== undefined) {
        msg.sources = ev.sources;
        msg.missing = ev.missing || [];
        if (ev.local_skipped) msg.local_skipped = ev.local_skipped;
        if (ev.no_text) msg.no_text = ev.no_text;
        renderLive();
      }
      if (ev.model) msg.model = ev.model;
      if (ev.t) { msg.content += ev.t; renderLiveSoon(); }
      if (ev.done) { msg.id = ev.id; if (ev.usage) msg.usage = ev.usage; }
      if (ev.error) msg.error = ev.error;
    }

    try {
      const res = await fetch("/api/yanmo/ask/chat", {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json", "X-Token": PR.token || "" },
        body: JSON.stringify({ text, thread: st.cur || null, model: modelId, library_scope: scope }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || PR.t("请求失败 {status}", { status: res.status }));
      const reader = res.body.getReader(), dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          applyEvent(line);
        }
      }
      buf += dec.decode();
      if (buf.trim()) applyEvent(buf);
    } catch (e) {
      if (e && e.name === "AbortError") {
        msg.content = msg.content ? msg.content + "\n\n" + PR.t("（已停止）") : PR.t("（已停止）");
      } else {
        msg.error = PR.t("没能回答：{msg}", { msg: e?.message || String(e) });
        if (!(panelEl?.querySelector?.("#yanmoAskInput")?.value)) setDraft(text);
      }
    }
    st.streaming = null;
    render();
    if (!msg.error || msg.id || st.cur) await loadThreads();
  }

  /* ---------- 事件 ---------- */
  function bindPanel(el) {
    el.addEventListener("click", (e) => {
      const link = e.target.closest?.("a[data-ask-src]");
      if (link) {
        if (e.defaultPrevented) return;
        const openTab = PR.openPaperTab || PR.navigate;
        if (openTab) {
          e.preventDefault();
          openTab(link.getAttribute("href"));
        }
        return;
      }
      const scopeOpt = e.target.closest?.("[data-ask-scope]");
      if (scopeOpt && !scopeOpt.disabled) {
        const kind = scopeOpt.dataset.askScope;
        if (kind === "all") st.scope = {};
        else if (kind === "selected") {
          const ids = selectedPaperIds();
          if (ids.length) st.scope = { papers: ids };
        } else if (kind === "cat") {
          st.scope = { category: scopeOpt.dataset.cat };
        }
        st.scopeOpen = false;
        render();
        focusInput();
        return;
      }
      const act = e.target.closest?.("[data-ask]");
      if (act) {
        if (act.disabled) return;
        const k = act.dataset.ask;
        if (k === "close") return close();
        if (k === "new") return newChat();
        if (k === "history") {
          st.historyOpen = !st.historyOpen;
          st.scopeOpen = false;
          if (st.historyOpen) loadThreads();
          return render();
        }
        if (k === "scope") {
          if (st.streaming) return;
          st.scopeOpen = !st.scopeOpen;
          st.historyOpen = false;
          return render();
        }
        if (k === "rename") return renameThread(act.dataset.tid);
        if (k === "delete") return deleteThread(act.dataset.tid);
        if (k === "suggest") {
          const q = act.textContent || "";
          st.draft = q;
          const input = el.querySelector?.("#yanmoAskInput");
          if (input) {
            input.value = q;
            PR.autosize?.(input);
            input.focus?.();
          }
          return;
        }
        if (k === "send") return send();
        if (k === "stop") return stop();
        if (k === "copy") {
          const m = st.messages[Number(act.dataset.i)];
          if (m && navigator.clipboard) navigator.clipboard.writeText(m.content).then(() => PR.toast?.(PR.t("已复制")));
          return;
        }
        return;
      }
      const histRow = e.target.closest?.("[data-ask-thread]");
      if (histRow) return openThread(histRow.dataset.askThread);
      if ((st.historyOpen || st.scopeOpen) && !e.target.closest?.("[data-ask-pop]")) {
        st.historyOpen = st.scopeOpen = false;
        render();
      }
    });

    el.addEventListener("change", (e) => {
      if (e.target?.matches?.('[data-ask="model"]')) st.model = e.target.value;
    });

    el.addEventListener("input", (e) => {
      if (e.target?.id === "yanmoAskInput") {
        st.draft = e.target.value;
        PR.autosize?.(e.target);
      }
    });

    el.addEventListener("keydown", (e) => {
      if (e.target?.id === "yanmoAskInput" && e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        send();
      }
      const histRow = e.target?.closest?.("[data-ask-thread]");
      if (histRow && e.target === histRow && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        openThread(histRow.dataset.askThread);
      }
    });
  }

  document.addEventListener("keydown", (e) => {
    if (!st.open || e.key !== "Escape") return;
    if (PR.$?.(".dialog-backdrop.open, dialog[open], #ctxmenu.open")) return;
    e.preventDefault();
    e.stopPropagation();
    if (st.historyOpen || st.scopeOpen) {
      st.historyOpen = st.scopeOpen = false;
      render();
    } else {
      close();
    }
  }, true);

  PR.on?.("settings-saved", () => { if (st.modelsLoaded) loadModels(true); });
  loadThreads();

  PR.yanmoAsk = {
    open, openLatest, close, openThread, newChat, send, stop,
    loadThreads, loadModels, refresh,
    scopeLabel, scopeTooltip, noTextNotice, renderBody, renderReferences,
    state: st,
  };
})(window.PR);

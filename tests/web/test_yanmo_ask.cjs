// 研墨：问文献库（easyread/web/js/library/yanmo-ask.js、batch.js、sidebar.js）
// node --test tests/web/test_yanmo_ask.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const ROOT = path.join(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const plain = (x) => JSON.parse(JSON.stringify(x));

const t = (s, v = {}) => String(s).replace(/\{(\w+)\}/g, (_, k) => (k in v ? v[k] : "{" + k + "}"));
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const PAPERS = [
  { id: "170603762001", title_en: "Attention Is All You Need", title_zh: "注意力就是一切", arxiv: "1706.03762", doi: "10.48550/arXiv.1706.03762", tags: ["NLP/Transformer"] },
  { id: "201011929001", title_en: "An Image is Worth 16x16 Words", title_zh: "ViT 视觉 Transformer", arxiv: "2010.11929", doi: "10.48550/arXiv.2010.11929", tags: ["Vision/Transformer"] },
  { id: "210314030001", title_en: "Swin Transformer", title_zh: "Swin 层次视觉 Transformer", arxiv: "2103.14030", doi: "10.48550/arXiv.2103.14030", tags: ["Vision/Transformer"] },
];

function makeClassList() {
  const set = new Set();
  return {
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
    contains: (c) => set.has(c),
    toggle: (c, force) => {
      const on = force === undefined ? !set.has(c) : !!force;
      if (on) set.add(c); else set.delete(c);
      return on;
    },
  };
}

function makePanelMock() {
  const listeners = new Map();
  const attrs = new Map();
  const input = { id: "yanmoAskInput", value: "", focused: false, focus() { this.focused = true; }, matches: (s) => s === "#yanmoAskInput" };
  const slot = { innerHTML: "" };  // 无正文提示的占位块；refresh 只改它
  return {
    id: "",
    className: "",
    innerHTML: "",
    inert: false,
    classList: makeClassList(),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    emit(type, ev) {
      for (const fn of listeners.get(type) || []) fn(ev);
    },
    querySelector(sel) {
      if (sel === "#yanmoAskInput") return input;
      if (sel === "[data-ask-notext-slot]") return slot;
      return null;
    },
    input,
    slot,
  };
}

function ndjsonResponse(events) {
  const enc = new TextEncoder();
  const chunks = events.map((ev) => enc.encode(JSON.stringify(ev) + "\n"));
  let idx = 0;
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          async read() {
            if (idx >= chunks.length) return { value: undefined, done: true };
            return { value: chunks[idx++], done: false };
          },
        };
      },
    },
  };
}

function setupAsk(opts = {}) {
  const items = opts.items || PAPERS;
  const models = opts.models || {
    models: [
      { id: "opus", label: "Claude Opus", source: "Claude Code", ready: true },
      { id: "ollama", label: "Qwen 本地", source: "Ollama", ready: true, local: true },
    ],
    default: "opus",
  };
  let threads = opts.threads ? opts.threads.slice() : [];
  const fullThreads = opts.fullThreads || {};
  const apiCalls = [];
  const fetchCalls = [];
  const openedTabs = [];
  const docListeners = new Map();
  let sideRenders = 0;
  let panel = null;

  const PR = {
    t,
    esc,
    token: "tok-test-123",
    icon: (n) => "<i data-icon=\"" + n + "\"></i>",
    foldSlot: () => "<span class=\"tw\"></span>",
    titles: (i) => ({ main: i.title_zh || i.title_en || i.id, short: i.title_zh || i.title_en || i.id }),
    shortTime: (iso) => (iso ? iso.slice(5, 10) : ""),
    md: (s) => esc(s),
    mdBlocks: (s) => "<p>" + esc(s) + "</p>",
    fmtTokens: (n) => String(n),
    toast: () => {},
    autosize: () => {},
    throttle: (fn) => fn,
    on: () => {},
    $: (sel) => (sel === "#side" ? {} : null),
    renderSide: () => { sideRenders++; },
    openPaperTab: (href) => openedTabs.push(href),
    confirm: async () => (opts.confirmResult !== undefined ? opts.confirmResult : true),
    promptText: async () => opts.promptResult || null,
    api: async (url, req) => {
      apiCalls.push({ url, req });
      if (url === "/api/chat/models") return models;
      if (url === "/api/yanmo/ask") return { threads };
      if (url.startsWith("/api/yanmo/ask?id=")) {
        const id = decodeURIComponent(url.slice("/api/yanmo/ask?id=".length));
        if (!fullThreads[id]) throw new Error("这个对话已经删掉了");
        return fullThreads[id];
      }
      if (url === "/api/yanmo/ask/edit") {
        const b = req.body;
        if (b.action === "rename") {
          const row = threads.find((x) => x.id === b.thread);
          if (row) row.title = b.title;
          return { id: b.thread, title: b.title };
        }
        if (b.action === "delete") {
          threads = threads.filter((x) => x.id !== b.thread);
          return { deleted: b.thread };
        }
      }
      throw new Error("unexpected api " + url);
    },
  };
  PR.lib = {
    items,
    picked: new Set(opts.picked || []),
    picking: !!(opts.picked && opts.picked.length),
    selected: opts.selected || null,
    byId: (id) => items.find((i) => i.id === id),
    cats: () => ["NLP/Transformer", "Vision/Transformer"],
    inCat: (i, c) => (i.tags || []).some((tag) => tag === c || tag.startsWith(c + "/")),
  };

  const sandbox = {
    window: { PR },
    PR,
    document: {
      createElement() {
        panel = makePanelMock();
        return panel;
      },
      body: { appendChild() {} },
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
    },
    fetch: async (url, req) => {
      fetchCalls.push({ url, headers: req.headers, body: JSON.parse(req.body) });
      if (opts.onFetch) return opts.onFetch(url, req);
      return ndjsonResponse([
        { model: "Claude Opus", thread: "t-ask-1" },
        {
          sources: [{ paper: "170603762001", title: "注意力就是一切", anchor: "p1-1", text: "Transformer 完全依赖自注意力机制。" }],
          missing: ["Direct Preference Optimization"],
          local_skipped: 1,
        },
        { t: "这两篇都采用自注意力 [1]。" },
        { done: true, id: "m1", usage: { calls: 1, input: 320, cached: 0, output: 48 } },
      ]);
    },
    AbortController,
    TextDecoder,
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout: () => 0,
    clearTimeout() {},
  };

  vm.runInNewContext(read("easyread/web/js/library/cat-tree.js"), sandbox);
  vm.runInNewContext(read("easyread/web/js/library/yanmo-ask.js"), sandbox);
  return {
    PR,
    L: PR.lib,
    getPanel: () => panel,
    apiCalls,
    fetchCalls,
    openedTabs,
    sideRenders: () => sideRenders,
    setThreads: (next) => { threads = next; },
    fireDoc(type, ev) {
      for (const fn of docListeners.get(type) || []) fn(ev);
    },
  };
}

test("opening panel renders exact scope pill text and hover tooltip for papers, category and library", async () => {
  const many = Array.from({ length: 10 }, (_, k) => ({
    id: "24010000" + String(k).padStart(4, "0"),
    title_zh: "论文 " + (k + 1),
    tags: ["Vision/Transformer"],
  }));
  const env = setupAsk({ items: many });

  await env.PR.yanmoAsk.open({ scope: { papers: [many[0].id, many[1].id, many[2].id] }, fresh: true });
  assert.match(env.getPanel().innerHTML, /class="yask-scope"[^>]*><span>这 3 篇<\/span>/);
  assert.equal(env.PR.yanmoAsk.scopeTooltip({ papers: [many[0].id, many[1].id, many[2].id] }), "论文 1\n论文 2\n论文 3");

  await env.PR.yanmoAsk.open({ scope: { category: "Vision/Transformer" }, fresh: true });
  assert.match(env.getPanel().innerHTML, /<span>分类：Vision \/ Transformer<\/span>/);
  const tip = env.PR.yanmoAsk.scopeTooltip({ category: "Vision/Transformer" });
  assert.equal(tip.split("\n").length, 9, "8 titles plus '等 N 篇'");
  assert.match(tip, /论文 8\n等 10 篇$/);

  await env.PR.yanmoAsk.open({ scope: {}, fresh: true });
  assert.match(env.getPanel().innerHTML, /<span>整个文献库<\/span>/);
});

test("sending posts library_scope and thread, streams citations, missing, local_skipped, and opens desktop tab", async () => {
  const env = setupAsk();
  await env.PR.yanmoAsk.open({ scope: { papers: ["170603762001", "201011929001"] }, fresh: true });

  await env.PR.yanmoAsk.send("这两篇有什么异同？");
  assert.equal(env.fetchCalls.length, 1);
  assert.equal(env.fetchCalls[0].url, "/api/yanmo/ask/chat");
  assert.equal(env.fetchCalls[0].headers["X-Token"], "tok-test-123");
  assert.deepEqual(plain(env.fetchCalls[0].body), {
    text: "这两篇有什么异同？",
    thread: null,
    model: "opus",
    library_scope: { papers: ["170603762001", "201011929001"] },
  });

  const html = env.getPanel().innerHTML;
  assert.match(html, /href="\/read\/170603762001#b-p1-1"[^>]*>\[1\]<\/a>/);
  assert.match(html, /参考原文（1 段）/);
  assert.match(html, /本次未提供正文：Direct Preference Optimization/);
  assert.match(html, /1 篇仅用本地模型的论文没有发给当前模型/);

  // 点击出处链接在桌面壳里走 PR.openPaperTab
  let prevented = false;
  const fakeLink = { getAttribute: (k) => (k === "href" ? "/read/170603762001#b-p1-1" : null) };
  env.getPanel().emit("click", {
    defaultPrevented: false,
    preventDefault() { prevented = true; },
    target: { closest: (sel) => (sel === "a[data-ask-src]" ? fakeLink : null) },
  });
  assert.equal(prevented, true);
  assert.deepEqual(env.openedTabs, ["/read/170603762001#b-p1-1"]);

  // 第二轮追问自动带上服务端返回的 thread ID
  await env.PR.yanmoAsk.send("接着展开讲");
  assert.equal(env.fetchCalls.length, 2);
  assert.equal(env.fetchCalls[1].body.thread, "t-ask-1");
  assert.deepEqual(plain(env.fetchCalls[1].body.library_scope), { papers: ["170603762001", "201011929001"] });
});

test("papers without text get their own note and are not repeated under 本次未提供正文", async () => {
  const env = setupAsk({
    onFetch: async () => ndjsonResponse([
      { model: "Claude Opus", thread: "t-ask-2" },
      { sources: [], missing: ["Cut By Limit", "No Text B"], no_text: { n: 4, names: ["No Text B", "No Text C", "No Text D", "No Text E"] } },
      { t: "没有找到相关段落" },
      { done: true, id: "m2" },
    ]),
  });
  await env.PR.yanmoAsk.open({ scope: { papers: ["170603762001", "201011929001"] }, fresh: true });
  await env.PR.yanmoAsk.send("讲了什么？");
  const html = env.getPanel().innerHTML;
  assert.match(html, /本次未提供正文：Cut By Limit</);
  assert.match(html, /4 篇还没翻译或整理原文，暂时查不到内容：No Text B · No Text C · No Text D …/);
  assert.doesNotMatch(html, /No Text E/, "only the first three names are listed");
});

test("history list renders threads, switches conversations, and sidebar row reflects thread count", async () => {
  const t1 = { id: "t-1", title: "Transformer 对比", updated: "2026-12-05T09:30:00+08:00", scope: { papers: ["170603762001", "201011929001"] }, n: 2 };
  const t2 = { id: "t-2", title: "视觉分类总结", updated: "2026-12-04T15:00:00+08:00", scope: { category: "Vision/Transformer" }, n: 1 };
  const fullThreads = {
    "t-1": {
      id: "t-1", title: "Transformer 对比", model: "opus", scope: t1.scope,
      messages: [
        { role: "user", content: "对比两篇", library_scope: t1.scope },
        { role: "assistant", id: "m1", model: "Claude Opus", content: "关键区别在输入表示 [1]。", sources: [{ paper: "170603762001", title: "注意力就是一切", anchor: "p1-1", text: "原文" }], missing: [] },
      ],
    },
    "t-2": {
      id: "t-2", title: "视觉分类总结", model: "ollama", scope: t2.scope,
      messages: [
        { role: "user", content: "总结视觉论文", library_scope: t2.scope },
        { role: "assistant", id: "m2", model: "Qwen 本地", content: "ViT 与 Swin 都基于图像块。", sources: [], missing: [] },
      ],
    },
  };
  const env = setupAsk({ threads: [t1, t2], fullThreads, promptResult: "已改名对话" });
  await new Promise((r) => setImmediate(r));

  // 侧栏显示“AI 对话”和数量
  const sideRow = env.L.askSideRow();
  assert.match(sideRow, /data-yanmo-ask/);
  assert.match(sideRow, /AI 对话/);
  assert.match(sideRow, />2<\/span>/);

  // 从侧栏打开显示最近一个对话 t-1
  await env.PR.yanmoAsk.openLatest();
  assert.equal(env.PR.yanmoAsk.state.cur, "t-1");
  assert.match(env.getPanel().innerHTML, /关键区别在输入表示/);

  // 展开历史下拉并切换到 t-2
  const histBtn = { dataset: { ask: "history" }, disabled: false };
  env.getPanel().emit("click", { target: { closest: (s) => (s === "[data-ask]" ? histBtn : null) } });
  const histHtml = env.getPanel().innerHTML;
  assert.match(histHtml, /Transformer 对比/);
  assert.match(histHtml, /视觉分类总结/);
  assert.match(histHtml, /12-04 · 分类：Vision \/ Transformer · 1 问/);

  await env.PR.yanmoAsk.openThread("t-2");
  assert.equal(env.PR.yanmoAsk.state.cur, "t-2");
  assert.deepEqual(plain(env.PR.yanmoAsk.state.scope), { category: "Vision/Transformer" });
  assert.match(env.getPanel().innerHTML, /ViT 与 Swin 都基于图像块/);

  // 改名和删除历史对话
  const renameBtn = { dataset: { ask: "rename", tid: "t-2" }, disabled: false };
  env.getPanel().emit("click", { target: { closest: (s) => (s === "[data-ask]" ? renameBtn : null) } });
  await new Promise((r) => setImmediate(r));
  assert.equal(env.PR.yanmoAsk.state.threads.find((x) => x.id === "t-2").title, "已改名对话");

  const delBtn = { dataset: { ask: "delete", tid: "t-2" }, disabled: false };
  env.getPanel().emit("click", { target: { closest: (s) => (s === "[data-ask]" ? delBtn : null) } });
  await new Promise((r) => setImmediate(r));
  assert.equal(env.PR.yanmoAsk.state.threads.length, 1);
  assert.equal(env.PR.yanmoAsk.state.cur, null, "deleting active thread clears current selection");

  // 新对话默认沿用当前范围，并能通过范围菜单切换到全库
  env.PR.yanmoAsk.newChat();
  assert.equal(env.PR.yanmoAsk.state.cur, null);
  assert.deepEqual(plain(env.PR.yanmoAsk.state.scope), { category: "Vision/Transformer" });
  const allOpt = { dataset: { askScope: "all" }, disabled: false };
  env.getPanel().emit("click", { target: { closest: (s) => (s === "[data-ask-scope]" ? allOpt : null) } });
  assert.deepEqual(plain(env.PR.yanmoAsk.state.scope), {});

  // 没有历史对话时侧栏不显示
  env.setThreads([]);
  await env.PR.yanmoAsk.loadThreads();
  assert.equal(env.L.askSideRow(), "");
});

test("suggestion chips fill the input box without sending, and Esc closes the panel", async () => {
  const env = setupAsk();
  await env.PR.yanmoAsk.open({ scope: {}, fresh: true });

  const sugBtn = { dataset: { ask: "suggest" }, textContent: "这几篇的方法有什么不同？", disabled: false };
  env.getPanel().emit("click", { target: { closest: (s) => (s === "[data-ask]" ? sugBtn : null) } });
  assert.equal(env.getPanel().input.value, "这几篇的方法有什么不同？");
  assert.equal(env.getPanel().input.focused, true);
  assert.equal(env.fetchCalls.length, 0, "clicking suggestion fills input without sending");

  let stopped = false;
  env.fireDoc("keydown", { key: "Escape", preventDefault() {}, stopPropagation() { stopped = true; } });
  assert.equal(stopped, true);
  assert.equal(env.PR.yanmoAsk.state.open, false);
});

test("batch bar hides Ask AI when 0 papers are selected and opens panel when 1+ selected", () => {
  const barListeners = [];
  const head = { classList: makeClassList() };
  const bar = { innerHTML: "", addEventListener: (ev, fn) => { if (ev === "click") barListeners.push(fn); } };
  const pickBtn = { innerHTML: "", title: "", disabled: false, onclick: null };
  const listEl = { classList: makeClassList(), addEventListener() {} };
  const allBox = { indeterminate: false };
  const opened = [];

  const PR = {
    t,
    esc,
    icon: (n) => "<i data-icon=\"" + n + "\"></i>",
    toast: () => {},
    menu: () => {},
    $: (sel) => ({ ".list-head": head, "#batchBar": bar, "#pickBtn": pickBtn, "#list": listEl, '[data-b="all"]': allBox })[sel] || null,
    $$: () => [],
    yanmoAsk: { open: (opts) => opened.push(opts) },
  };
  PR.lib = {
    items: PAPERS,
    picked: new Set(),
    picking: true,
    view: "all",
    tag: null,
    byId: (id) => PAPERS.find((p) => p.id === id),
    filtered: () => PAPERS,
    modelBusy: () => false,
    render: () => {},
    select: () => {},
  };

  const sandbox = { window: { PR }, PR, document: { addEventListener() {} } };
  vm.runInNewContext(read("easyread/web/js/library/cat-tree.js"), sandbox);
  vm.runInNewContext(read("easyread/web/js/library/batch.js"), sandbox);

  // 选中 0 篇：没有“问 AI”
  PR.renderBatch(PAPERS);
  assert.doesNotMatch(bar.innerHTML, /data-b="ask"/);
  assert.doesNotMatch(bar.innerHTML, /问 AI/);

  // 选中 2 篇：出现“问 AI”，点击打开面板并带 {papers: [...]}、fresh: true
  PR.lib.picked.add("170603762001");
  PR.lib.picked.add("201011929001");
  PR.renderBatch(PAPERS);
  assert.match(bar.innerHTML, /data-b="ask"/);
  assert.match(bar.innerHTML, /问 AI/);

  const askBtn = { dataset: { b: "ask" }, disabled: false };
  barListeners[0]({ target: { closest: (s) => (s === "[data-b]" ? askBtn : null) } });
  assert.deepEqual(plain(opened), [{ scope: { papers: ["170603762001", "201011929001"] }, fresh: true }]);
});

test("sidebar category context menu includes Ask this folder with category scope", () => {
  const sideListeners = new Map();
  let menuItems = null;
  const opened = [];
  const side = {
    innerHTML: "",
    classList: makeClassList(),
    contains: () => false,
    addEventListener(type, fn) { sideListeners.set(type, fn); },
  };
  const libEl = { style: { setProperty() {} }, appendChild() {} };
  const PR = {
    t,
    esc,
    icon: (n) => "<i data-icon=\"" + n + "\"></i>",
    foldSlot: () => "",
    sideTreeHtml: () => "",
    el: () => ({ addEventListener() {} }),
    ls: { get: (_, d) => d, set() {} },
    menu: (_, items) => { menuItems = items; },
    $: (sel) => ({ "#side": side, ".lib": libEl })[sel] || null,
    $$: () => [],
    yanmoAsk: { open: (opts) => opened.push(opts) },
  };
  PR.lib = {
    items: PAPERS,
    view: "all",
    tag: null,
    side: { pinned: [], hidden: [], cats: ["Vision/Transformer"] },
    isPinned: () => false,
    cats: () => ["Vision", "Vision/Transformer"],
    inCat: (i, c) => (i.tags || []).some((tag) => tag === c || tag.startsWith(c + "/")),
    byId: (id) => PAPERS.find((p) => p.id === id),
    render: () => {},
  };

  const sandbox = { window: { PR }, PR, document: { addEventListener() {}, activeElement: null, body: { classList: makeClassList() } } };
  vm.runInNewContext(read("easyread/web/js/library/cat-tree.js"), sandbox);
  vm.runInNewContext(read("easyread/web/js/library/sidebar.js"), sandbox);

  const catRow = { dataset: { cat: "Vision/Transformer" } };
  sideListeners.get("contextmenu")({
    clientX: 100,
    clientY: 200,
    preventDefault() {},
    target: { closest: () => catRow },
  });
  const askItem = menuItems.find((it) => it && it.label === "问这个分类");
  assert.ok(askItem, "category context menu includes '问这个分类'");
  askItem.fn();
  assert.deepEqual(plain(opened), [{ scope: { category: "Vision/Transformer" }, fresh: true }]);
});

test("pre-ask notice warns about untranslated papers, counts web articles as ready, and updates on refresh", async () => {
  const mix = [
    { id: "170603762001", source_type: "pdf", title_zh: "注意力就是一切", arxiv: "1706.03762", doi: "10.48550/arXiv.1706.03762", tags: ["NLP"], done_pages: 12 },
    { id: "201011929001", source_type: "pdf", title_zh: "ViT 视觉 Transformer", arxiv: "2010.11929", doi: "10.48550/arXiv.2010.11929", tags: ["NLP"], done_pages: 0 },
    { id: "210314030001", source_type: "pdf", title_zh: "Swin 层次视觉 Transformer", arxiv: "2103.14030", doi: "10.48550/arXiv.2103.14030", tags: ["Vision"], done_pages: 0 },
    { id: "web990011223", source_type: "web", title_zh: "Transformer 图解博客", url: "https://example.com/posts/transformer", tags: ["NLP"], done_pages: 0 },
  ];
  const env = setupAsk({ items: mix });

  // 选中 2 篇，其中 1 篇 done_pages 为 0 → 显示“其中 1 篇…”，发送按钮保持可用
  await env.PR.yanmoAsk.open({ scope: { papers: ["170603762001", "201011929001"] }, fresh: true });
  let html = env.getPanel().innerHTML;
  assert.match(html, /data-ask-notext title="ViT 视觉 Transformer">其中 1 篇还没翻译或整理原文，问不到内容<\/p>/);
  assert.match(html, /data-ask="send"[^>]*>发送<\/button>/);
  assert.doesNotMatch(html, /data-ask="send"[^>]*disabled/);

  // 选中全部没正文 → 显示全无提示，发送按钮仍保持可用
  await env.PR.yanmoAsk.open({ scope: { papers: ["201011929001", "210314030001"] }, fresh: true });
  html = env.getPanel().innerHTML;
  assert.match(html, /data-ask-notext title="ViT 视觉 Transformer\nSwin 层次视觉 Transformer">选中的论文都还没翻译或整理原文，先打开论文翻译或整理原文再问<\/p>/);
  assert.doesNotMatch(html, /data-ask="send"[^>]*disabled/);

  // 网页文章算有正文：选中 1 篇已译 PDF + 1 篇网页文章 → 不显示提示
  await env.PR.yanmoAsk.open({ scope: { papers: ["170603762001", "web990011223"] }, fresh: true });
  html = env.getPanel().innerHTML;
  assert.doesNotMatch(html, /data-ask-notext title/);
  assert.doesNotMatch(html, /还没翻译或整理原文/);

  // 整个文献库 / 分类部分没正文 → 显示“这里有 N 篇…”
  await env.PR.yanmoAsk.open({ scope: { category: "NLP" }, fresh: true });
  assert.match(env.getPanel().innerHTML, /这里有 1 篇还没翻译或整理原文，问不到内容/);
  await env.PR.yanmoAsk.open({ scope: {}, fresh: true });
  assert.match(env.getPanel().innerHTML, /这里有 2 篇还没翻译或整理原文，问不到内容/);

  // 文献库列表刷新（2 篇翻译完成）后调用 refresh，提示自动消失
  mix[1].done_pages = 8;
  mix[2].done_pages = 6;
  env.getPanel().slot.innerHTML = "(旧提示)";
  const before = env.getPanel().innerHTML;
  env.PR.yanmoAsk.refresh();
  assert.equal(env.getPanel().slot.innerHTML, "", "提示行原地清空");
  assert.equal(env.getPanel().innerHTML, before, "不整块重画面板");

  // 超过 8 篇没正文时，悬停 title 只列前 8 个并加“等 N 篇”
  const many = Array.from({ length: 10 }, (_, k) => ({
    id: "24010000" + String(k).padStart(4, "0"),
    source_type: "pdf",
    title_zh: "未译论文 " + (k + 1),
    tags: ["Batch"],
    done_pages: 0,
  }));
  many.push({ id: "240100009999", source_type: "pdf", title_zh: "已译论文", tags: ["Batch"], done_pages: 10 });
  const envMany = setupAsk({ items: many });
  const info = envMany.PR.yanmoAsk.noTextNotice({ category: "Batch" });
  assert.equal(info.text, "这里有 10 篇还没翻译或整理原文，问不到内容");
  assert.equal(info.title.split("\n").length, 9);
  assert.match(info.title, /未译论文 8\n等 10 篇$/);
});

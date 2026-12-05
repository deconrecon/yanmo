// 研墨：阅读页侧栏的“AI 剖析”面板。node --test tests/web/test_yanmo_analysis.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const SRC = fs.readFileSync(path.join(__dirname, "../../easyread/web/js/reader/yanmo-analysis.js"), "utf8");
const MODELS = [{ id: "opus", label: "Opus", source: "Claude", ready: true }, { id: "neon", label: "Neon", source: "agy", ready: true },
  { id: "off", label: "Off", source: "", ready: false }];

function storage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

async function load(reply, opts = {}) {
  const toasts = [], posts = [], seen = [], handlers = {}, doc = {}, commits = [], maps = [];
  const svg = { clientHeight: 400 };
  const node = { innerHTML: "", hidden: false, isConnected: true, contains: () => true,
    querySelector: (sel) => (sel === ".ya-map-svg" && /ya-map-svg/.test(node.innerHTML) ? svg : null) };
  const PR = {
    pid: "attn0001",
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: (n) => "<svg data-icon=\"" + n + "\"></svg>",
    mdBlocks: opts.mdBlocks || ((t) => "<md>" + t + "</md>"),
    blockById: opts.blockById || {},
    jumpTo: (id) => posts.push(["jump", id]),
    ...(opts.openPage === false ? {} : { openPage: (p) => posts.push(["page", p]) }),
    ...(opts.feature ? { feature: opts.feature } : {}),
    toast: (html, action) => toasts.push(action ? html + " [" + action.label + "]" : html) && (PR.lastAction = action),
    state: { paper: { meta: Object.assign({ short_zh: "注意力", title_en: "Attention" }, opts.meta || {}) }, reader: { paper_note: { body: opts.note || "" } } },
    commit: (op) => commits.push(op),
    noteLibraries: {
      createEditor: ({ content }) => ({ getJSON: () => ({ md: content }), destroy() {} }),
      toMindMap: (doc, title) => ({ title, md: doc.md }),
      Markmap: { create: () => { const m = { data: null, fits: 0, destroyed: false, setData(d) { m.data = d; return Promise.resolve(); }, fit() { m.fits++; }, destroy() { m.destroyed = true; } }; maps.push(m); return m; } },
      exportXmind: (tree, name) => { posts.push(["xmind", name, tree.title]); return Promise.resolve(); },
    },
    $: (sel) => (opts.fields || {})[sel] || null,
    on: (name, fn) => { handlers[name] = fn; },
    openSide: (k) => posts.push(["open", k]),
    yanmoTasks: { seen: (k, id, fin) => { seen.push(k + ":" + id + "@" + (fin || "")); return !!opts.told; }, refresh() {} },
    api: (p, o) => {
      if (o && o.method === "POST") { posts.push([p, o.body]); return Promise.resolve(opts.post ? opts.post(p) : {}); }
      return Promise.resolve(typeof reply === "function" ? reply() : reply);
    },
  };
  const replaced = [];
  const sandbox = {
    window: { PR }, PR,
    document: { addEventListener: (name, fn) => { doc[name] = fn; }, visibilityState: "visible", createElement: () => ({}) },
    location: { search: opts.search || "", pathname: "/read/attn0001", hash: "" },
    history: { state: null, replaceState: (s, t, url) => replaced.push(url) },
    localStorage: opts.storage || storage(),
    URLSearchParams, setTimeout: (fn) => { if (opts.timers) opts.timers.push(fn); return 1; }, clearTimeout() {},
    Date, JSON, Object, Math, isNaN, String, encodeURIComponent,
  };
  vm.runInNewContext(SRC, sandbox);
  if (!opts.noRender) {
    PR.yanmoAnalysis.render(node);
    await new Promise((r) => setImmediate(r));
  }
  return { PR, A: PR.yanmoAnalysis.state, node, toasts, posts, seen, handlers, replaced, doc, commits, maps };
}

const DATA = { deep: null, deep_run: null, models: MODELS, default: "neon", local_only: false };
const REPORT = { markdown: "## 1. 核心主张\n证据 <够>", model: "Neon", focus: "小数据集", scope: { pages: 9, excerpt: 40000 }, created: "2026-12-04T08:00:00+08:00" };

test("no report yet: the form, with the task default picked and unready models disabled", async () => {
  const { node } = await load(DATA);
  assert.match(node.innerHTML, /id="yaForm"/);
  assert.match(node.innerHTML, /<option value="neon" selected>Neon · agy<\/option>/);
  assert.match(node.innerHTML, /<option value="off" disabled>/);
  assert.match(node.innerHTML, /会把论文正文/);
  assert.doesNotMatch(node.innerHTML, /data-ya="keep"/, "nothing to go back to");
});

test("the model last used is remembered, but not for a local-only paper", async () => {
  const kept = storage({ "yanmo-analysis-model": "opus" });
  const a = await load(DATA, { storage: kept });
  assert.match(a.node.innerHTML, /value="opus" selected/);
  const local = { ...DATA, models: [{ id: "qwen", label: "Qwen", source: "这篇论文仅用本地模型", ready: true }], default: "qwen", local_only: true };
  const b = await load(local, { storage: kept });
  assert.match(b.node.innerHTML, /value="qwen" selected/);
  assert.match(b.node.innerHTML, /正文只发给本地模型/);
  const none = await load({ ...local, models: [], default: "" });
  assert.match(none.node.innerHTML, /还没有本地模型/);
  assert.match(none.node.innerHTML, /type="submit" disabled/);
});

test("start sends the focus and model, then shows the run", async () => {
  const kept = storage();
  const fields = { "#yaModel": { value: "opus" }, "#yaFocus": { value: "  小数据集 " } };
  const running = { deep_run: { state: "running", model: "Opus", started: new Date().toISOString() } };
  const { node, posts, doc } = await load(DATA, { storage: kept, fields, post: () => running });
  doc.submit({ target: { id: "yaForm", dataset: { kind: "deep" } }, preventDefault() {} });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(JSON.parse(JSON.stringify(posts.find((p) => p[0].endsWith("/start")))), ["/api/p/attn0001/yanmo-analysis/start", { focus: "小数据集", model: "opus" }]);
  assert.equal(kept.getItem("yanmo-analysis-model"), "opus");
  assert.match(node.innerHTML, /正在剖析…用 Opus，刚开始/);
  assert.match(node.innerHTML, /data-ya="cancel"/);
  assert.doesNotMatch(node.innerHTML, /id="yaForm"/, "no second start while running");
});

test("a finished report: markdown, meta, tools, and the task button is told it was seen", async () => {
  const { node, seen } = await load({ ...DATA, deep: REPORT, deep_run: { state: "done", finished: "2026-12-04T08:00:00+08:00" } });
  assert.match(node.innerHTML, /<md>## 1. 核心主张\n证据 <够><\/md>/, "markdown goes through PR.mdBlocks");
  assert.match(node.innerHTML, /Neon · 2026-12-04T08:00:00\+08:00 · 全文 9 页较长，按章节节选约 40000 字/);
  assert.match(node.innerHTML, /关注：小数据集/);
  for (const a of ["copy", "again", "delete"]) assert.match(node.innerHTML, new RegExp('data-ya="' + a + '"'));
  assert.doesNotMatch(node.innerHTML, /id="yaForm"/);
  assert.deepEqual([...seen], ["analysis:attn0001@2026-12-04T08:00:00+08:00"]);
  assert.match(node.innerHTML, /data-ya-view="deep" aria-selected="true" class="on">深度剖析/);
});

test("a failed rerun shows the error above the old report and lets you try again", async () => {
  const { node } = await load({ ...DATA, deep: REPORT, deep_run: { state: "error", error: "额度<用完>" } });
  assert.match(node.innerHTML, /role="alert">上次没剖析成：额度&lt;用完&gt;/);
  assert.match(node.innerHTML, /<md>/);
});

test("running → done polls, then toasts once", async () => {
  const timers = [];
  let reply = { ...DATA, deep_run: { state: "running", model: "Neon", started: new Date(Date.now() - 5 * 60000).toISOString() } };
  const { node, toasts } = await load(() => reply, { timers });
  assert.match(node.innerHTML, /已 5 分钟/);
  assert.equal(timers.length, 1, "polls again while running");
  reply = { ...DATA, deep: REPORT, deep_run: { state: "done" } };
  timers.shift()();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([...toasts], ["深度剖析做完了"]);
  assert.match(node.innerHTML, /<md>/);
  assert.equal(timers.length, 0, "stops polling when done");
  const told = await load({ ...DATA, deep_run: { state: "running", started: new Date().toISOString() } }, { timers: [], told: true });
  told.A.data = null;
  told.PR.api = () => Promise.resolve({ ...DATA, deep: REPORT, deep_run: { state: "done" } });
  await told.PR.yanmoAnalysis.render({ ...told.node });
  await new Promise((r) => setImmediate(r));
  assert.equal(told.toasts.length, 0, "the task button already said so");
});

test("?panel=analysis opens the panel once the page is drawn and drops the parameter", async () => {
  const timers = [];
  const { handlers, posts, replaced } = await load(DATA, { search: "?panel=analysis&x=1", noRender: true, timers });
  handlers.rendered();
  handlers.rendered();
  assert.deepEqual([...replaced], ["/read/attn0001?x=1"]);
  timers.forEach((fn) => fn());
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [["open", "analysis"]], "opened once");
});

const OUTLINE = "## 问题\n- RNN 难并行\n## 方法\n- 注意力";
const MAP = { markdown: OUTLINE, model: "Neon", scope: { pages: 9, excerpt: 0 }, created: "2026-12-04T09:00:00+08:00" };
const click = (doc, attrs) => doc.click({ target: { closest: (sel) => {
  const m = sel.match(/^\[(data-[\w-]+)\]$/);
  return m && attrs[m[1]] !== undefined ? { dataset: { [m[1] === "data-ya-view" ? "yaView" : "ya"]: attrs[m[1]] }, disabled: false } : null;
} } });

test("the map view has its own form, model default and start", async () => {
  const fields = { "#yaModel": { value: "neon" } };
  const data = { ...DATA, defaults: { deep: "opus", map: "neon" } };
  const { node, doc, posts, seen } = await load(data, { fields, post: () => ({ map_run: { state: "running", model: "Neon", started: new Date().toISOString() } }) });
  assert.match(node.innerHTML, /value="opus" selected/, "the report defaults to its own task model");
  click(doc, { "data-ya-view": "map" });
  assert.match(node.innerHTML, /aria-selected="true" class="on">AI 导图/);
  assert.match(node.innerHTML, /data-kind="map"/);
  assert.match(node.innerHTML, /value="neon" selected/);
  assert.doesNotMatch(node.innerHTML, /yaFocus/, "no focus question for a map");
  assert.match(node.innerHTML, /约 3 万字/);
  doc.submit({ target: { id: "yaForm", dataset: { kind: "map" } }, preventDefault() {} });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(JSON.parse(JSON.stringify(posts.find((p) => p[0].endsWith("/start")))), ["/api/p/attn0001/yanmo-analysis/start", { kind: "map", model: "neon" }]);
  assert.match(node.innerHTML, /正在生成导图…用 Neon/);
  assert.match(node.innerHTML, /AI 导图 <span class="spin"/, "the tab shows it is busy");
  assert.equal(seen.length, 0);
});

test("a finished map is drawn with Markmap, can go into the note (with undo) and out as XMind", async () => {
  const { node, doc, maps, commits, toasts, posts, PR, seen } = await load({ ...DATA, map: MAP, map_run: { state: "done", finished: "t1" } }, { note: "# 我的笔记\n要点\n\n" });
  PR.yanmoAnalysis.open("map");
  assert.equal(maps.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(maps[0].data)), { title: "注意力", md: OUTLINE }, "the paper title is the root");
  await new Promise((r) => setImmediate(r));
  assert.equal(maps[0].fits, 1);
  assert.deepEqual([...seen], ["mindmap:attn0001@t1"]);
  assert.match(node.innerHTML, /data-ya="note"/);
  assert.match(node.innerHTML, /data-ya="again">重新生成/);
  click(doc, { "data-ya": "note" });
  assert.equal(commits[0].op, "paper_note");
  assert.equal(commits[0].body, "# 我的笔记\n要点\n\n# AI 导图\n\n" + OUTLINE);
  assert.match(toasts.at(-1), /已放进论文笔记 \[撤销\]/);
  PR.lastAction.fn();
  assert.equal(commits[1].body, "# 我的笔记\n要点\n\n", "undo puts the old note back");
  click(doc, { "data-ya": "xmind" });
  assert.deepEqual(JSON.parse(JSON.stringify(posts.find((p) => p[0] === "xmind"))), ["xmind", "注意力 AI 导图", "注意力"]);
  click(doc, { "data-ya-view": "deep" });
  assert.equal(maps[0].destroyed, true, "leaving the map view frees Markmap");
});

test("an empty note simply becomes the outline", async () => {
  const { doc, commits, PR } = await load({ ...DATA, map: MAP, map_run: { state: "done" } });
  PR.yanmoAnalysis.open("map");
  click(doc, { "data-ya": "note" });
  assert.equal(commits[0].body, OUTLINE);
});

test("?panel=analysis&view=map opens the map view", async () => {
  const timers = [];
  const { handlers, posts, replaced, PR } = await load({ ...DATA, map: MAP }, { search: "?panel=analysis&view=map", noRender: true, timers });
  handlers.rendered();
  assert.deepEqual([...replaced], ["/read/attn0001"]);
  timers.forEach((fn) => fn());
  assert.equal(PR.yanmoAnalysis.state.view, "map");
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [["open", "analysis"]]);
});

test("report block tags, #b- anchors and page numbers become clickable without affecting code, math or mind map", async () => {
  const blockById = { "p4-5": { id: "p4-5", page: 3 }, "p4-6": { id: "p4-6", page: 4 }, eq1: { id: "eq1", page: 2 } };
  const pages = Array.from({ length: 6 }, (_, i) => ({ n: i + 1 }));
  const md = [
    "<p>主结论见 [p4-5 p.3]，对照 [p4-5 p.3, p4-6 p.4] 与 [eq1]，另见 <a href=\"#b-eq1\">公式推导</a>。</p>",
    "<p>详见 p.5、第 4 页、pp. 2-3，但 p.99 和 [nope p.3] 不应误指；exp.5 也不是页码。</p>",
    "<p><code>[p4-5 p.3] p.5</code> 和 <span class=\"katex\"><span>p.5</span></span> 以及 <a class=\"xref\" data-kind=\"tab\" data-key=\"2\">表 2</a> 保持原样。</p>",
  ].join("");
  const { node, doc, posts, maps, PR } = await load(
    { ...DATA, deep: { ...REPORT, markdown: md }, map: MAP },
    { blockById, meta: { pages }, mdBlocks: (t) => t },
  );
  assert.match(node.innerHTML, /<a class="ya-src" href="#b-p4-5" data-ya-block="p4-5" title="跳到正文核对（第 3 页）">p4-5 p\.3<\/a>/);
  assert.match(node.innerHTML, /<a class="ya-src" href="#b-p4-6" data-ya-block="p4-6" title="跳到正文核对（第 4 页）">p4-6 p\.4<\/a>/);
  assert.match(node.innerHTML, /<a class="ya-src" href="#b-eq1" data-ya-block="eq1" title="跳到正文核对（第 2 页）">eq1<\/a>/);
  assert.match(node.innerHTML, /<a class="ya-page" href="#page-5" data-ya-page="5" title="查看 PDF 第 5 页">p\.5<\/a>/);
  assert.match(node.innerHTML, /<a class="ya-page" href="#page-4" data-ya-page="4" title="查看 PDF 第 4 页">第 4 页<\/a>/);
  assert.match(node.innerHTML, /<a class="ya-page" href="#page-2" data-ya-page="2" title="查看 PDF 第 2 页">pp\. 2-3<\/a>/);
  assert.doesNotMatch(node.innerHTML, /data-ya-page="99"/);
  assert.doesNotMatch(node.innerHTML, /data-ya-block="nope"/);
  assert.ok(node.innerHTML.includes("exp.5 也不是页码"));
  assert.ok(node.innerHTML.includes("<code>[p4-5 p.3] p.5</code>"));
  assert.ok(node.innerHTML.includes('<span class="katex"><span>p.5</span></span>'));
  assert.ok(node.innerHTML.includes('<a class="xref" data-kind="tab" data-key="2">表 2</a>'));

  const clickSrc = (el) => {
    let prevented = false;
    doc.click({ preventDefault() { prevented = true; }, target: { closest: (sel) => (sel.includes("data-ya-block") ? el : null) } });
    return prevented;
  };
  assert.equal(clickSrc({ dataset: { yaBlock: "p4-5" } }), true);
  assert.equal(clickSrc({ dataset: { yaPage: "5" } }), true);
  assert.equal(clickSrc({ dataset: {}, getAttribute: (k) => (k === "href" ? "#b-eq1" : null) }), true);
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [["jump", "b-p4-5"], ["page", 5], ["jump", "b-eq1"]]);

  // 切到 AI 导图视图不受影响
  PR.yanmoAnalysis.open("map");
  assert.equal(maps.length, 1);
  assert.equal(maps[0].data.md, OUTLINE);
});

test("plain page numbers stay plain for web articles, disabled pages feature, or missing openPage", async () => {
  const md = "<p>见 p.3 和 第 2 页。</p>";
  const pages = [{ n: 1 }, { n: 2 }, { n: 3 }];
  const web = await load({ ...DATA, deep: { ...REPORT, markdown: md } }, { meta: { source_type: "web", pages }, mdBlocks: (t) => t });
  assert.doesNotMatch(web.node.innerHTML, /data-ya-page/);
  const off = await load({ ...DATA, deep: { ...REPORT, markdown: md } }, { meta: { pages }, feature: () => false, mdBlocks: (t) => t });
  assert.doesNotMatch(off.node.innerHTML, /data-ya-page/);
  const noApi = await load({ ...DATA, deep: { ...REPORT, markdown: md } }, { meta: { pages }, openPage: false, mdBlocks: (t) => t });
  assert.doesNotMatch(noApi.node.innerHTML, /data-ya-page/);
});

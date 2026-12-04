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
  const toasts = [], posts = [], seen = [], handlers = {}, doc = {};
  const node = { innerHTML: "", hidden: false, isConnected: true, contains: () => true, querySelector: () => null };
  const PR = {
    pid: "attn0001",
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: (n) => "<svg data-icon=\"" + n + "\"></svg>",
    mdBlocks: (t) => "<md>" + t + "</md>",
    toast: (html) => toasts.push(html),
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
    document: { addEventListener: (name, fn) => { doc[name] = fn; }, visibilityState: "visible" },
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
  return { PR, A: PR.yanmoAnalysis.state, node, toasts, posts, seen, handlers, replaced, doc };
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
  doc.submit({ target: { id: "yaForm" }, preventDefault() {} });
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

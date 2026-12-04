// 研墨：顶栏的“任务”按钮（任务监控）。node --test tests/web/test_yanmo_tasks.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const SRC = fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/yanmo-tasks.js"), "utf8");
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();

function storage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

async function load(reply, opts = {}) {
  const toasts = [], posts = [];
  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: (n) => "<svg data-icon=\"" + n + "\"></svg>",
    relTime: () => "3 分钟前",
    titles: (i) => ({ main: i.title_zh || i.title_en || "" }),
    toast: (html, action) => toasts.push({ html, action }),
    api: (p, o) => {
      if (o && o.method === "POST") { posts.push([p, o.body]); return Promise.resolve({ ok: true }); }
      return Promise.resolve(typeof reply === "function" ? reply() : reply);
    },
  };
  const sandbox = {
    window: { PR, addEventListener() {}, innerWidth: 1200, focus() {} }, PR,
    document: { querySelector: () => null, addEventListener() {}, visibilityState: "visible", hasFocus: () => true, body: { appendChild() {} } },
    location: { pathname: opts.pathname || "/", hash: "" },
    localStorage: opts.storage || storage(),
    setTimeout: () => 0, clearTimeout() {}, Date, JSON, Set, Array, Math, isNaN, String, Object,
  };
  vm.runInNewContext(SRC, sandbox);
  await new Promise((r) => setImmediate(r));
  return { PR, M: PR.yanmoTasks.state, toasts, posts, storage: sandbox.localStorage };
}

const PATH_DONE = { kind: "path", id: "p1", title: "视觉 <Transformer>", state: "done", finished: ago(2), count: 5, url: "/research#path/p1", cancel: false };

test("a path that just finished is announced once, across pages", async () => {
  const shared = storage();
  const a = await load({ tasks: [PATH_DONE], running: 0 }, { storage: shared });
  assert.equal(a.toasts.length, 1);
  assert.match(a.toasts[0].html, /阅读路径排好了：视觉 &lt;Transformer&gt;/);
  assert.equal(a.toasts[0].action.label, "查看");
  await a.PR.yanmoTasks.refresh();
  assert.equal(a.toasts.length, 1, "not again on the next poll");
  const b = await load({ tasks: [PATH_DONE], running: 0 }, { storage: shared });
  assert.equal(b.toasts.length, 0, "another page doesn't repeat it");
});

test("old results are only marked on the button, cancelled ones not at all", async () => {
  const old = Object.assign({}, PATH_DONE, { id: "p2", finished: ago(60) });
  const cancelled = Object.assign({}, PATH_DONE, { id: "p3", state: "cancelled" });
  const { toasts, PR } = await load({ tasks: [old, cancelled], running: 0 });
  assert.equal(toasts.length, 0);
  assert.match(PR.yanmoTasks.buttonHtml(), /yt-dot/, "the unviewed result still shows a dot");
});

test("a result already on screen is not announced", async () => {
  const shared = storage();
  let tasks = [Object.assign({}, PATH_DONE, { state: "running", finished: "", cancel: true })];
  const a = await load(() => ({ tasks, running: tasks.filter((t) => t.state === "running").length }), { storage: shared });
  a.PR.yanmoTasks.seen("path", "p1");
  tasks = [PATH_DONE];
  await a.PR.yanmoTasks.refresh();
  assert.equal(a.toasts.length, 0);
  assert.doesNotMatch(a.PR.yanmoTasks.buttonHtml(), /yt-dot/);
});

test("errors are announced and shown in red", async () => {
  const bad = Object.assign({}, PATH_DONE, { state: "error", error: "额度<用完>" });
  const { toasts, PR, M } = await load({ tasks: [bad], running: 0 });
  assert.match(toasts[0].html, /阅读路径没排成/);
  M.open = true;
  const html = PR.yanmoTasks.panelHtml();
  assert.match(html, /yt-meta bad">额度&lt;用完&gt;/);
  assert.match(PR.yanmoTasks.buttonHtml(), /yt-dot bad/);
});

test("the panel lists running work with progress and a way to stop it", async () => {
  const tr = { kind: "translate", id: "x1", title: "", paper: { title_zh: "注意力" }, state: "running", done: 3, total: 12, url: "/read/x1", cancel: true };
  const run = { kind: "path", id: "p9", title: "ViT", state: "running", stage: "正在等模型排顺序…", started: ago(4), model: "Gemini", url: "/research#path/p9", cancel: true };
  const { PR } = await load({ tasks: [tr, run], running: 2 }, { pathname: "/read/x1" });
  const html = PR.yanmoTasks.panelHtml();
  assert.match(html, /注意力/);
  assert.match(html, /第 3 \/ 12 页/);
  assert.match(html, /width:25%/);
  assert.match(html, /data-yt-cancel="translate:x1">停止/);
  assert.match(html, /正在等模型排顺序… · 已 4 分钟 · Gemini/);
  assert.match(html, /data-yt-cancel="path:p9">取消/);
  assert.doesNotMatch(html, /href="\/read\/x1"/, "no 'open' link for the paper already on screen");
  assert.match(html, /href="\/research#path\/p9"/);
  assert.match(PR.yanmoTasks.buttonHtml(), /任务 2/);
});

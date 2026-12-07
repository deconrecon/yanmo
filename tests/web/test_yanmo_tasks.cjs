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
  const doc = Object.assign(
    { querySelector: () => null, addEventListener() {}, visibilityState: "visible", hasFocus: () => true, body: { appendChild() {} } },
    opts.document || {}
  );
  const win = { PR, addEventListener() {}, innerWidth: 1200, focus() {}, frameElement: opts.frame || null, easyreadDesktop: opts.desktop };
  if (opts.topDocument) win.top = { document: opts.topDocument };
  const sandbox = {
    window: win, PR,
    document: doc,
    location: opts.location || { pathname: opts.pathname || "/", hash: "" },
    localStorage: opts.storage || storage(),
    Notification: opts.Notification,
    setTimeout: () => 0, clearTimeout() {}, Date, JSON, Set, Array, Math, isNaN, String, Object,
  };
  vm.runInNewContext(SRC, sandbox);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  return { PR, M: PR.yanmoTasks.state, toasts, posts, storage: sandbox.localStorage };
}

test("the offline export has no local service: no button, no polling", () => {
  let polled = 0;
  const PR = { esc: String, api: () => { polled++; return Promise.resolve({}); } };
  vm.runInNewContext(SRC, { window: { PR }, PR, document: { getElementById: (id) => (id === "pr-data" ? {} : null), addEventListener() {} } });
  assert.equal(PR.yanmoTasks, undefined);
  assert.equal(polled, 0);
});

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
  assert.equal(a.PR.yanmoTasks.seen("path", "p1", PATH_DONE.finished), false, "the page may announce it itself");
  tasks = [PATH_DONE];
  await a.PR.yanmoTasks.refresh();
  assert.equal(a.toasts.length, 0);
  assert.doesNotMatch(a.PR.yanmoTasks.buttonHtml(), /yt-dot/);
});

test("the button announcing first tells the page not to repeat it", async () => {
  const a = await load({ tasks: [PATH_DONE], running: 0 });
  assert.equal(a.toasts.length, 1);
  assert.equal(a.PR.yanmoTasks.seen("path", "p1", PATH_DONE.finished), true);
  assert.equal(a.PR.yanmoTasks.seen("path", "p1"), true, "without a time, every finished run of it counts");
});

test("running the same paper again is announced again", async () => {
  const shared = storage();
  const first = { kind: "analysis", id: "x1", title: "", paper: { title_zh: "注意力" }, state: "done", finished: ago(30), url: "/read/x1?panel=analysis", cancel: false };
  const a = await load({ tasks: [first], running: 0 }, { storage: shared });
  assert.equal(a.toasts.length, 0, "too old to pop up");
  assert.match(a.PR.yanmoTasks.buttonHtml(), /yt-dot/);
  a.PR.yanmoTasks.seen("analysis", "x1");
  assert.doesNotMatch(a.PR.yanmoTasks.buttonHtml(), /yt-dot/);
  const again = Object.assign({}, first, { finished: ago(1) });
  const b = await load({ tasks: [again], running: 0 }, { storage: shared });
  assert.equal(b.toasts.length, 1);
  assert.match(b.toasts[0].html, /深度剖析做完了：注意力/);
  assert.match(b.PR.yanmoTasks.buttonHtml(), /yt-dot/);
});

test("a running analysis shows its own wording and a way to open it", async () => {
  const run = { kind: "analysis", id: "x1", title: "", paper: { title_zh: "注意力" }, state: "running", stage: "", started: ago(2), model: "Neon", url: "/read/x1?panel=analysis", cancel: true };
  const { PR } = await load({ tasks: [run], running: 1 });
  const html = PR.yanmoTasks.panelHtml();
  assert.match(html, /深度剖析/);
  assert.match(html, /正在剖析… · 已 2 分钟 · Neon/);
  assert.match(html, /href="\/read\/x1\?panel=analysis"/);
  assert.match(html, /data-yt-cancel="analysis:x1">取消/);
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

test("an AI map is listed under its own name", async () => {
  const run = { kind: "mindmap", id: "x1", title: "", paper: { title_zh: "注意力" }, state: "running", stage: "", started: ago(1), model: "Neon", url: "/read/x1?panel=analysis&view=map", cancel: true };
  const { PR } = await load({ tasks: [run], running: 1 });
  const html = PR.yanmoTasks.panelHtml();
  assert.match(html, /yt-kind">AI 导图/);
  assert.match(html, /正在生成导图… · 已 1 分钟 · Neon/);
  assert.match(html, /data-yt-cancel="mindmap:x1">取消/);
  const done = await load({ tasks: [Object.assign({}, run, { state: "done", finished: ago(1), cancel: false })], running: 0 });
  assert.match(done.toasts[0].html, /AI 导图做完了：注意力/);
});

test("smart highlights show the part being read and how many were suggested", async () => {
  const run = { kind: "marks", id: "x1", title: "", paper: { title_zh: "注意力" }, state: "running", stage: "", started: ago(1), model: "Neon",
    done: 2, total: 5, count: 7, url: "/read/x1?panel=analysis&view=marks", cancel: true };
  const { PR } = await load({ tasks: [run], running: 1 });
  const html = PR.yanmoTasks.panelHtml();
  assert.match(html, /yt-kind">智能划线/);
  assert.match(html, /正在划线…第 2\/5 段 · 已 1 分钟 · Neon/);
  assert.match(html, /data-yt-cancel="marks:x1">取消/);
  const done = await load({ tasks: [Object.assign({}, run, { state: "done", finished: ago(1), cancel: false })], running: 0 });
  assert.match(done.PR.yanmoTasks.panelHtml(), /提出 7 条，等你确认/);
  assert.match(done.toasts[0].html, /智能划线做完了：注意力/);
});

// 研墨：桌面版标签外壳。藏起来的标签（iframe 带 inactive）不取数、不弹提示，切过来再取；“查看”走标签外壳给的 PR.navigate
test("a hidden desktop tab neither polls nor announces; it catches up once shown", async () => {
  const shared = storage();
  const classes = new Set(["paper-pane", "inactive"]);
  const frame = { classList: { contains: (c) => classes.has(c) } };
  let polled = 0;
  const hidden = await load(() => { polled++; return { tasks: [PATH_DONE], running: 0 }; }, { storage: shared, frame });
  assert.equal(polled, 0);
  assert.equal(hidden.toasts.length, 0);
  assert.equal(shared.getItem("yanmo-tasks-notified"), null, "nothing marked as announced");
  classes.delete("inactive");
  await hidden.PR.yanmoTasks.refresh();
  assert.equal(polled, 1);
  assert.equal(hidden.toasts.length, 1);
});

test("in the desktop tab shell, View opens the result through the shell instead of replacing this page", async () => {
  const loc = { pathname: "/read/other", hash: "", href: "http://127.0.0.1:8765/read/other" };
  const done = { kind: "mindmap", id: "x1", title: "", paper: { title_zh: "注意力" }, state: "done", finished: ago(1), url: "/read/x1?panel=analysis&view=map", cancel: false };
  const went = [];
  const a = await load({ tasks: [done], running: 0 }, { location: loc });
  a.PR.navigate = (u) => went.push(u);
  a.toasts[0].action.fn();
  assert.deepEqual(went, ["/read/x1?panel=analysis&view=map"]);
  assert.equal(loc.href, "http://127.0.0.1:8765/read/other");
  const webLoc = Object.assign({}, loc);
  const b = await load({ tasks: [done], running: 0 }, { location: webLoc });
  b.toasts[0].action.fn();
  assert.equal(webLoc.href, "/read/x1?panel=analysis&view=map", "the web version still navigates");
});

function makeNotifier(permission = "granted") {
  const sent = [];
  function FakeNotification(title, options) {
    sent.push({ title, options });
  }
  FakeNotification.permission = permission;
  return { FakeNotification, sent };
}

test("no system notification when top window is focused even if iframe is blurred", async () => {
  const { FakeNotification, sent } = makeNotifier("granted");
  const a = await load({ tasks: [PATH_DONE], running: 0 }, {
    document: { visibilityState: "visible", hasFocus: () => false },
    topDocument: { visibilityState: "visible", hasFocus: () => true },
    Notification: FakeNotification,
  });
  assert.equal(a.toasts.length, 1);
  assert.equal(sent.length, 0);
});

test("desktop skips system notification when appFocused() returns true (e.g. login import window)", async () => {
  const { FakeNotification, sent } = makeNotifier("granted");
  let asked = 0;
  const a = await load({ tasks: [PATH_DONE], running: 0 }, {
    document: { visibilityState: "visible", hasFocus: () => false },
    topDocument: { visibilityState: "visible", hasFocus: () => false },
    desktop: { appFocused: async () => { asked++; return true; } },
    Notification: FakeNotification,
  });
  assert.equal(a.toasts.length, 1);
  assert.equal(asked, 1);
  assert.equal(sent.length, 0);
});

test("sends system notification when neither top window nor any desktop window is focused", async () => {
  const desk = makeNotifier("granted");
  const a = await load({ tasks: [PATH_DONE], running: 0 }, {
    document: { visibilityState: "visible", hasFocus: () => false },
    topDocument: { visibilityState: "visible", hasFocus: () => false },
    desktop: { appFocused: async () => false },
    Notification: desk.FakeNotification,
  });
  assert.equal(a.toasts.length, 1);
  assert.equal(desk.sent.length, 1);
  assert.equal(desk.sent[0].title, "研墨");
  assert.match(desk.sent[0].options.body, /阅读路径排好了/);

  // 网页版（没有 easyreadDesktop）在失焦时照旧发系统通知
  const web = makeNotifier("granted");
  const b = await load({ tasks: [PATH_DONE], running: 0 }, {
    document: { visibilityState: "hidden", hasFocus: () => false },
    topDocument: { visibilityState: "hidden", hasFocus: () => false },
    Notification: web.FakeNotification,
  });
  assert.equal(b.toasts.length, 1);
  assert.equal(web.sent.length, 1);
});

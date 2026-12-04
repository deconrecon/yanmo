// 研墨：登录后导入窗口（electron/yanmo-web-login.cjs）和 yanmo://import。node --test tests/desktop/test_yanmo_web_login.cjs
const assert = require("node:assert/strict");
const http = require("node:http");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");
const { registerWebLogin, normalize, cleanOptions, PARTITION } = require("../../electron/yanmo-web-login.cjs");
const deepLink = require("../../electron/deep-link.cjs");

function fakeElectron() {
  const sessions = new Map();
  const views = [], windows = [];
  const session = {
    fromPartition(name) {
      if (!sessions.has(name)) {
        const s = new EventEmitter();
        Object.assign(s, { name, cleared: 0,
          setPermissionRequestHandler(fn) { s.permission = fn; }, setPermissionCheckHandler(fn) { s.check = fn; },
          clearStorageData: async () => { s.cleared++; }, clearCache: async () => { s.cache = true; } });
        sessions.set(name, s);
      }
      return sessions.get(name);
    },
  };
  class WebContentsView {
    constructor(opts) {
      this.opts = opts;
      const wc = new EventEmitter();
      let url = "", history = [];
      Object.assign(wc, {
        loaded: [], sent: [], closed: false,
        loadURL(u) { url = u; history.push(u); wc.loaded.push(u); }, loadFile(f) { wc.file = f; },
        getURL: () => url, getTitle: () => "A page", isLoading: () => false, isDestroyed: () => wc.closed,
        setWindowOpenHandler(fn) { wc.openHandler = fn; }, send(ch, data) { wc.sent.push([ch, data]); },
        reload() { wc.reloaded = true; }, stop() {}, close() { wc.closed = true; },
        navigationHistory: { canGoBack: () => history.length > 1, canGoForward: () => false, goBack() { history.pop(); url = history.at(-1); }, goForward() {} },
        executeJavaScriptInIsolatedWorld: async (world, scripts) => { wc.isolated = [world, scripts]; return "<html><body><p>signed in</p></body></html>"; },
      });
      this.webContents = wc;
      views.push(this);
    }
    setBounds(b) { this.bounds = b; }
  }
  class BaseWindow extends EventEmitter {
    constructor(opts) { super(); this.opts = opts; this.children = []; this.contentView = { addChildView: (v) => this.children.push(v) }; windows.push(this); }
    getContentBounds() { return { width: 1000, height: 800 }; }
    isDestroyed() { return false; } isMinimized() { return false; } focus() { this.focused = true; } setTitle(t) { this.title = t; }
  }
  return { electron: { BaseWindow, WebContentsView, session }, sessions, views, windows };
}

function setup(backendUrl = "http://127.0.0.1:1") {
  const fake = fakeElectron();
  const handlers = new Map(), opened = [];
  const main = {};
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn) };
  const trustedWindow = (event) => { if (event.sender !== main) throw new Error("Untrusted IPC sender"); };
  registerWebLogin({ electron: fake.electron, ipcMain, trustedWindow, getBackendUrl: () => backendUrl, openPaper: (id) => opened.push(id) });
  const call = (name, sender, ...args) => handlers.get(name)({ sender }, ...args);
  return { ...fake, handlers, opened, main, call };
}

test("address bar: only http(s), https added when missing", () => {
  assert.equal(normalize("example.com/a b"), "https://example.com/a%20b");
  assert.equal(normalize("http://example.com"), "http://example.com/");
  for (const bad of ["", "javascript:alert(1)", "file:///etc/passwd", "yanmo://open?id=x", "data:text/html,x"]) assert.equal(normalize(bad), null, bad);
});

test("only known import options are passed on", () => {
  assert.deepEqual(cleanOptions({ translate: true, read: "yes", model: "m", target: "zh", translation_extra: "x", evil: 1, scope: "all" }),
    { translate: true, read: false, model: "m", target: "zh", translation_extra: "x" });
  assert.deepEqual(cleanOptions(null), { translate: false, read: false, model: "", target: "", translation_extra: "" });
});

test("only the main window can open the login window; the page is isolated", async () => {
  const t = setup();
  assert.throws(() => t.call("yanmo:web-login-open", {}, { url: "https://example.com" }), /Untrusted/);
  t.call("yanmo:web-login-open", t.main, { url: "example.com/post", labels: { title: "登录后导入", import: "导入这一页" }, options: { translate: true } });
  const [bar, page] = t.views;
  assert.equal(t.windows.length, 1);
  assert.match(bar.opts.webPreferences.preload, /yanmo-web-login-preload\.cjs$/);
  assert.equal(page.opts.webPreferences.preload, undefined, "the web page gets no preload");
  for (const v of [bar, page]) {
    assert.equal(v.opts.webPreferences.sandbox, true);
    assert.equal(v.opts.webPreferences.contextIsolation, true);
    assert.equal(v.opts.webPreferences.nodeIntegration, false);
  }
  const ses = t.sessions.get(PARTITION);
  assert.equal(page.opts.webPreferences.session, ses, "own persistent sign-in storage");
  assert.deepEqual(page.webContents.loaded, ["https://example.com/post"]);
  let granted = null;
  ses.permission(null, "notifications", (ok) => { granted = ok; });
  assert.equal(granted, false);
  assert.equal(ses.check(), false);
  let prevented = false;
  ses.emit("will-download", { preventDefault() { prevented = true; } });
  assert.ok(prevented, "no downloads");
  assert.equal(page.webContents.openHandler({ url: "javascript:x" }).action, "deny");
  const popup = page.webContents.openHandler({ url: "https://accounts.example.com/login" });
  assert.equal(popup.action, "allow");
  assert.equal(popup.overrideBrowserWindowOptions.webPreferences.session, ses);
  let blocked = false;
  page.webContents.emit("will-navigate", { preventDefault() { blocked = true; } }, "file:///etc/passwd");
  assert.ok(blocked);
  // 再开一次：同一扇窗口，换个地址
  t.call("yanmo:web-login-open", t.main, { url: "https://example.com/next" });
  assert.equal(t.windows.length, 1);
  assert.deepEqual(page.webContents.loaded, ["https://example.com/post", "https://example.com/next"]);
  assert.equal(page.bounds.y, 50);
});

test("toolbar calls only come from the toolbar", async () => {
  const t = setup();
  t.call("yanmo:web-login-open", t.main, { url: "https://example.com" });
  const [bar, page] = t.views;
  assert.throws(() => t.call("yanmo:web-bar-go", page.webContents, "https://evil.example"), /Untrusted/);
  assert.throws(() => t.call("yanmo:web-bar-open", t.main, "abc"), /Untrusted/);
  assert.equal(t.call("yanmo:web-bar-go", bar.webContents, "javascript:alert(1)"), false);
  assert.equal(t.call("yanmo:web-bar-go", bar.webContents, "example.com/b"), true);
  assert.equal(page.webContents.getURL(), "https://example.com/b");
  t.call("yanmo:web-bar-nav", bar.webContents, "back");
  assert.equal(page.webContents.getURL(), "https://example.com/");
  assert.equal(t.call("yanmo:web-bar-open", bar.webContents, "../x"), false);
  assert.equal(t.call("yanmo:web-bar-open", bar.webContents, "abc123"), true);
  assert.deepEqual(t.opened, ["abc123"]);
  await t.call("yanmo:web-bar-clear", bar.webContents);
  await t.call("yanmo:web-login-clear", t.main);
  assert.equal(t.sessions.get(PARTITION).cleared, 2);
  assert.ok(page.webContents.reloaded);
  const st = await t.call("yanmo:web-bar-state", bar.webContents);
  assert.equal(st.url, "https://example.com/");
});

test("import this page: isolated-world HTML goes to the local backend with the token", async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, token: req.headers["x-token"], body: body ? JSON.parse(body) : null });
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/api/library") return res.end(JSON.stringify({ token: "t0k" }));
      if (req.url === "/api/yanmo/web/page") return res.end(JSON.stringify({ id: "abc123", new: true, queued: true }));
      res.statusCode = 404; res.end("{}");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const t = setup(`http://127.0.0.1:${server.address().port}`);
    t.call("yanmo:web-login-open", t.main, { url: "https://example.com/members/1", options: { translate: true, read: false, model: "m", evil: "x" } });
    const [bar, page] = t.views;
    const r = await t.call("yanmo:web-bar-import", bar.webContents);
    assert.deepEqual(r, { id: "abc123", new: true, title: "A page" });
    assert.notEqual(page.webContents.isolated[0], 0, "not the page's own world");
    const post = seen.find((s) => s.url === "/api/yanmo/web/page");
    assert.equal(post.token, "t0k");
    assert.deepEqual(post.body, { translate: true, read: false, model: "m", target: "", translation_extra: "",
      url: "https://example.com/members/1", html: "<html><body><p>signed in</p></body></html>" });
    await assert.rejects(async () => t.call("yanmo:web-bar-import", page.webContents), /Untrusted/);
  } finally { server.close(); }
});

test("yanmo://import only carries an http(s) link into the import dialog", () => {
  assert.equal(deepLink.openPath("yanmo://import?url=" + encodeURIComponent("https://example.com/a?b=1#c")),
    "/?import=" + encodeURIComponent("https://example.com/a?b=1#c"));
  assert.equal(deepLink.openPath("yanmo://import?url=" + encodeURIComponent("javascript:alert(1)")), null);
  assert.equal(deepLink.openPath("yanmo://import"), null);
  assert.equal(deepLink.openPath("yanmo://import?url=https://" + "a".repeat(2100)), null);
  assert.equal(deepLink.openPath("yanmo://open?id=abc"), "/open?id=abc", "existing links unchanged");
});

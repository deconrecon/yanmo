// 研墨：多标签同步语言/主题（yanmo-sync.js）与顶栏 [文献库 | 科研看板] 统一切换。
// 运行：node --test tests/web/test_yanmo_sync.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const ROOT = path.join(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const plain = (x) => JSON.parse(JSON.stringify(x));

const SYNC_SRC = read("easyread/web/js/common/yanmo-sync.js");
const LANG_SRC = read("easyread/web/js/common/yanmo-lang.js");
const TOGGLE_SRC = read("easyread/web/js/common/lang-toggle.js");
const THEME_SRC = read("easyread/web/js/common/theme.js");

function makeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    dump: () => Object.fromEntries(m),
  };
}

function loadSync(opts = {}) {
  const winListeners = {};
  const docListeners = {};
  const mqListeners = [];
  const prEvents = {};
  const observers = [];
  const intervals = new Map();
  let nextTimerId = 1;
  let dialogOpen = !!opts.dialogOpen;
  let visibility = opts.visibilityState || "visible";
  let activeElement = opts.activeElement || null;
  let now = opts.now ?? 10000;
  let flushCalls = 0;

  const ls = makeStorage();
  const ss = makeStorage();
  const appliedThemes = [];
  const replaced = [];
  const savedPrefs = [];
  const setPrefCalls = [];

  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.active = false; observers.push(this); }
    observe() { this.active = true; }
    disconnect() { this.active = false; }
    trigger() { if (this.active) this.cb([]); }
  }

  const themeSel = opts.withThemeSel ? { value: opts.initialTheme || "auto" } : null;
  const PR = {
    lang: opts.lang || "zh",
    langChoice: opts.langChoice || "auto",
    applyTheme: (t) => appliedThemes.push(t),
    savePrefs: (sec, body) => savedPrefs.push([sec, body]),
    setPref: opts.withReaderPrefs ? (k, v) => setPrefCalls.push([k, v]) : undefined,
    prefs: opts.withReaderPrefs ? { theme: opts.initialTheme || "light" } : undefined,
    settingsState: opts.withThemeSel ? { theme: opts.initialTheme || "auto" } : undefined,
    $: (sel) => (sel === "#themeSel" ? themeSel : null),
    ls: {
      get: (k, d) => {
        const raw = ls.getItem(k);
        return raw == null ? d : JSON.parse(raw);
      },
      set: (k, v) => { ls.setItem(k, JSON.stringify(v)); return true; },
    },
    on: (ev, fn) => { (prEvents[ev] = prEvents[ev] || []).push(fn); },
    emit: (ev, data) => { (prEvents[ev] || []).forEach((fn) => fn(data)); },
    store: opts.store,
    flush: () => { flushCalls++; return Promise.resolve(true); },
    lib: opts.lib,
  };

  const doc = {
    get visibilityState() { return visibility; },
    get hidden() { return visibility !== "visible"; },
    get activeElement() { return activeElement; },
    body: {},
    getElementById: (id) => (opts.offlineData && id === "pr-data" ? {} : null),
    querySelector: (sel) => (dialogOpen && sel.includes(".dialog-backdrop.open") ? {} : null),
    addEventListener: (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); },
  };
  const win = {
    PR,
    addEventListener: (type, fn) => { (winListeners[type] = winListeners[type] || []).push(fn); },
  };
  const loc = {
    protocol: opts.protocol || "http:",
    pathname: opts.pathname || "/",
    hash: opts.hash || "",
    href: opts.href || "http://127.0.0.1:8765/",
    replace: (u) => replaced.push(u),
  };

  const FakeDate = { now: () => now };
  const sandbox = {
    window: win,
    PR,
    document: doc,
    location: loc,
    localStorage: ls,
    sessionStorage: ss,
    matchMedia: () => ({ matches: false, addEventListener: (ev, fn) => { if (ev === "change") mqListeners.push(fn); } }),
    MutationObserver: FakeMutationObserver,
    setInterval: (fn) => { const id = nextTimerId++; intervals.set(id, fn); return id; },
    clearInterval: (id) => { intervals.delete(id); },
    Date: FakeDate,
    JSON, Number, Object, Set, Math,
  };
  vm.runInNewContext(SYNC_SRC, sandbox);

  function fireStorage(payload, key = "yanmo-ui-sync") {
    const newValue = typeof payload === "string" ? payload : JSON.stringify(payload);
    for (const fn of winListeners.storage || []) fn({ key, newValue });
  }
  function setVisible(v) {
    visibility = v ? "visible" : "hidden";
    for (const fn of docListeners.visibilitychange || []) fn();
  }
  function setDialogOpen(open) {
    dialogOpen = open;
    if (!open) observers.forEach((o) => o.trigger());
  }
  function tickIntervals() {
    for (const fn of [...intervals.values()]) fn();
  }

  return {
    PR, ls, ss, appliedThemes, replaced, savedPrefs, setPrefCalls, themeSel,
    observers, intervals, winListeners, docListeners, mqListeners,
    setNow: (t) => { now = t; },
    setActiveElement: (el) => { activeElement = el; },
    get flushCalls() { return flushCalls; },
    fireStorage, setVisible, setDialogOpen, tickIntervals,
  };
}

test("announce writes lang/theme with monotonically increasing timestamps", () => {
  const env = loadSync({ now: 1700000000000 });
  const a = env.PR.yanmoSync.announce({ lang: "en" });
  const b = env.PR.yanmoSync.announce({ theme: "dark" });
  assert.deepEqual(plain(a), { lang: "en", at: 1700000000000 });
  assert.deepEqual(plain(b), { theme: "dark", at: 1700000000001 });
  assert.deepEqual(JSON.parse(env.ls.getItem("yanmo-ui-sync")), { theme: "dark", at: 1700000000001 });
});

test("different language reloads immediately when visible and no dialog is open, keeping research tab hash", () => {
  const env = loadSync({ lang: "zh", pathname: "/research", hash: "#compare", href: "http://127.0.0.1:8765/research#compare" });
  env.fireStorage({ lang: "en", at: 2000 });
  assert.deepEqual(env.replaced, ["http://127.0.0.1:8765/research"]);
  assert.deepEqual(JSON.parse(env.ss.getItem("yanmo-lang-hash")), { path: "/research", hash: "#compare" });

  // 相同语言不触发重载
  const same = loadSync({ lang: "en" });
  same.fireStorage({ lang: "en", at: 2000 });
  assert.deepEqual(same.replaced, []);

  // 切换到“跟随系统”时，原选择不是 auto 也要重载
  const auto = loadSync({ lang: "en", langChoice: "en", href: "http://127.0.0.1:8765/read/2305.18290#b-p1" });
  auto.fireStorage({ lang: "auto", at: 2000 });
  assert.deepEqual(auto.replaced, ["http://127.0.0.1:8765/read/2305.18290"]);
});

test("hidden tab defers language reload until visible, and cancels if switched back", () => {
  const env = loadSync({ lang: "zh", visibilityState: "hidden", href: "http://127.0.0.1:8765/" });
  env.fireStorage({ lang: "zh-Hant", at: 3000 });
  assert.deepEqual(env.replaced, []);
  assert.equal(env.PR.yanmoSync.pendingLang, "zh-Hant");

  env.setVisible(true);
  assert.deepEqual(env.replaced, ["http://127.0.0.1:8765/"]);
  assert.equal(env.intervals.size, 0, "cleans up polling after reload");

  // 隐藏期间又切回当前语言，切回来不再多余重载
  const back = loadSync({ lang: "zh", visibilityState: "hidden" });
  back.fireStorage({ lang: "en", at: 3001 });
  assert.equal(back.PR.yanmoSync.pendingLang, "en");
  back.fireStorage({ lang: "zh", at: 3002 });
  assert.equal(back.PR.yanmoSync.pendingLang, null);
  back.setVisible(true);
  assert.deepEqual(back.replaced, []);
});

test("open dialog blocks language reload until closed", () => {
  const env = loadSync({ lang: "zh", dialogOpen: true, href: "http://127.0.0.1:8765/" });
  env.fireStorage({ lang: "en", at: 4000 });
  assert.deepEqual(env.replaced, []);
  assert.equal(env.PR.yanmoSync.pendingLang, "en");
  assert.equal(env.observers.length, 1);
  assert.equal(env.observers[0].active, true);

  env.setDialogOpen(false);
  assert.deepEqual(env.replaced, ["http://127.0.0.1:8765/"]);
  assert.equal(env.observers[0].active, false, "disconnects observer once reloaded");
});

test("reader waits for pending saves and active inline edits before reloading", () => {
  const store = { mode: "server", pending: 1, status: "saving" };
  const env = loadSync({ lang: "zh", store, href: "http://127.0.0.1:8765/read/1706.03762" });
  env.PR.editingKey = "p1";

  env.fireStorage({ lang: "en", at: 5000 });
  assert.deepEqual(env.replaced, []);
  assert.equal(env.flushCalls, 1, "triggers flush for queued ops");

  // 仍在编辑译文，即使 outbox 已清空也不重载
  store.pending = 0;
  store.status = "saved";
  env.PR.emit("status", { s: "saved", pending: 0 });
  assert.deepEqual(env.replaced, []);

  // 结束编辑后轮询检查立即重载
  env.PR.editingKey = null;
  env.tickIntervals();
  assert.deepEqual(env.replaced, ["http://127.0.0.1:8765/read/1706.03762"]);
});

test("theme sync applies immediately across pages without writing back to server, including auto", () => {
  const reader = loadSync({ withReaderPrefs: true, withThemeSel: true, initialTheme: "light", visibilityState: "hidden", dialogOpen: true });
  reader.fireStorage({ theme: "dark", at: 6000 });
  assert.deepEqual(reader.appliedThemes, ["dark"]);
  assert.equal(reader.PR.prefs.theme, "dark");
  assert.equal(reader.PR.settingsState.theme, "dark");
  assert.equal(reader.themeSel.value, "dark");
  assert.deepEqual(reader.savedPrefs, [], "must not write back to server");
  assert.deepEqual(reader.setPrefCalls, [], "must not loop through PR.setPref");

  reader.fireStorage({ theme: "auto", at: 6001 });
  assert.deepEqual(reader.appliedThemes, ["dark", "auto"]);
  assert.equal(reader.PR.prefs.theme, "auto");

  // 跟随系统时系统深浅色变化会重新应用 auto
  reader.mqListeners.forEach((fn) => fn());
  assert.deepEqual(reader.appliedThemes, ["dark", "auto", "auto"]);
});

test("older or equal timestamps and unrelated storage events are ignored", () => {
  const env = loadSync({ lang: "zh" });
  env.fireStorage({ theme: "dark", at: 7000 });
  assert.deepEqual(env.appliedThemes, ["dark"]);

  env.fireStorage({ theme: "light", lang: "en", at: 6999 });
  env.fireStorage({ theme: "light", lang: "en", at: 7000 });
  env.fireStorage("not-json");
  env.fireStorage({ theme: "light", at: 9000 }, "other-key");
  assert.deepEqual(env.appliedThemes, ["dark"]);
  assert.deepEqual(env.replaced, []);
});

test("offline export skips sync silently without registering listeners", () => {
  const fileEnv = loadSync({ protocol: "file:" });
  assert.equal(fileEnv.PR.yanmoSync, undefined);
  assert.equal((fileEnv.winListeners.storage || []).length, 0);

  const staticEnv = loadSync({ offlineData: true });
  assert.equal(staticEnv.PR.yanmoSync, undefined);
  assert.equal((staticEnv.winListeners.storage || []).length, 0);
});

test("language and theme controls announce changes to other tabs", async () => {
  // yanmo-lang.js
  const announced = [];
  const langBtn = { setAttribute() {} };
  let menuItems = null;
  const langPR = {
    lang: "zh", t: (s) => s, esc: (s) => s, toast() {},
    $: (sel) => (sel === "#langBtn" ? langBtn : null),
    menu: (_a, items) => { menuItems = items; },
    api: async () => ({}),
    yanmoSync: { announce: (p) => announced.push(["yanmo-lang", plain(p)]) },
  };
  vm.runInNewContext(LANG_SRC, {
    window: { PR: langPR },
    location: { protocol: "http:", pathname: "/", hash: "", href: "http://127.0.0.1:8765/", replace() {} },
    sessionStorage: { setItem() {} },
  });
  langBtn.onclick();
  await menuItems[2].fn();
  assert.deepEqual(announced, [["yanmo-lang", { lang: "en" }]]);

  // lang-toggle.js
  const toggleBtn = {};
  const togglePR = {
    lang: "zh", t: (s) => s, esc: (s) => s, toast() {},
    $: (sel) => (sel === "#langBtn" ? toggleBtn : null),
    api: async () => ({}),
    yanmoSync: { announce: (p) => announced.push(["lang-toggle", plain(p)]) },
  };
  vm.runInNewContext(TOGGLE_SRC, {
    window: { PR: togglePR },
    location: { protocol: "http:", href: "http://127.0.0.1:8765/", replace() {} },
    sessionStorage: { setItem() {} },
  });
  await toggleBtn.onclick();
  assert.deepEqual(announced[1], ["lang-toggle", { lang: "en" }]);

  // theme.js (library / research path)
  const themeStored = {};
  const themePR = {
    t: (s) => s,
    $$: () => [],
    ls: { get: (k, d) => (k in themeStored ? themeStored[k] : d), set: (k, v) => { themeStored[k] = v; } },
    applyTheme() {},
    savePrefs() {},
    yanmoSync: { announce: (p) => announced.push(["theme", plain(p)]) },
  };
  vm.runInNewContext(THEME_SRC, {
    window: { PR: themePR },
    document: { documentElement: { dataset: { theme: "light" } }, addEventListener() {} },
  });
  themePR.toggleTheme();
  assert.deepEqual(announced[2], ["theme", { theme: "dark" }]);
});

test("library and research share the unified switcher, load yanmo-sync, and update help/i18n", () => {
  const libHtml = read("easyread/web/library.html");
  const resHtml = read("easyread/web/research.html");
  const rdrHtml = read("easyread/web/reader.html");
  const boardCss = read("easyread/web/css/yanmo-board.css");
  const helpJs = read("easyread/web/js/library/help.js");
  const en = JSON.parse(read("easyread/web/i18n/en.json"));
  const hant = JSON.parse(read("easyread/web/i18n/zh-Hant.json"));

  // 两个页面都在 brand 后放 [文献库 | 科研看板] 统一切换，去掉旧入口
  for (const [name, html] of [["library.html", libHtml], ["research.html", resHtml]]) {
    const brandAt = html.indexOf('class="brand"');
    const navAt = html.indexOf('<nav class="seg yanmo-nav" aria-label="切换页面">');
    assert.ok(brandAt > 0 && navAt > brandAt, name + " places yanmo-nav right after brand");
    assert.ok(html.indexOf("/web/js/common/yanmo-sync.js") > html.indexOf("/web/js/common/yanmo-lang.js"), name + " loads yanmo-sync after yanmo-lang");
  }
  assert.match(libHtml, /<span class="yanmo-nav-item" aria-current="page"[^>]*>[\s\S]*?<span>文献库<\/span><\/span>/);
  assert.match(libHtml, /<a class="yanmo-nav-item" href="\/research"[^>]*>[\s\S]*?<span>科研看板<\/span><\/a>/);
  assert.doesNotMatch(libHtml, /yanmo-board-link/);

  assert.match(resHtml, /<a class="yanmo-nav-item" href="\/"[^>]*>[\s\S]*?<span>文献库<\/span><\/a>/);
  assert.match(resHtml, /<span class="yanmo-nav-item" aria-current="page"[^>]*>[\s\S]*?<span>科研看板<\/span><\/span>/);
  assert.doesNotMatch(resHtml, /yb-crumb/);

  assert.ok(rdrHtml.indexOf("/web/js/common/yanmo-sync.js") > rdrHtml.indexOf("/web/js/common/theme.js"), "reader.html loads yanmo-sync after theme.js");

  // 样式涵盖深色模式和 < 900px 窄屏
  assert.match(boardCss, /\.yanmo-nav\b/);
  assert.match(boardCss, /:root\[data-theme="dark"\]\s*\.yanmo-nav/);
  assert.match(boardCss, /@media\s*\(max-width:\s*900px\)/);

  // 帮助文案与新旧词条
  assert.match(helpJs, /点文献库顶栏 logo 旁边的“科研看板”。/);
  assert.deepEqual([en["切换页面"], hant["切换页面"]], ["Switch view", "切換頁面"]);
  const help = "点文献库顶栏 logo 旁边的“科研看板”。里面有阅读看板（拖动卡片改阅读状态）、查找论文与候选清单、按主题生成阅读路径，以及选 2–5 篇做跨论文比较。";
  assert.ok(en[help] && hant[help], "new help answer is translated");
  assert.equal(en["点文献库顶栏的“科研看板”。里面有阅读看板（拖动卡片改阅读状态）、查找论文与候选清单、按主题生成阅读路径，以及选 2–5 篇做跨论文比较。"], undefined, "old help answer removed");
});

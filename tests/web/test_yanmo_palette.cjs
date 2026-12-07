// 研墨：⌘K 命令面板（打分、when 过滤、键盘交互、论文缓存与 ?settings= 解析）。
// node --test tests/web/test_yanmo_palette.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const PALETTE_SRC = fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/yanmo-palette.js"), "utf8");
const SETTINGS_SRC = fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/settings.js"), "utf8");

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cs) => cs.forEach((c) => set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c); return true;
      }
      if (force) set.add(c); else set.delete(c);
      return !!force;
    },
    contains: (c) => set.has(c),
  };
}

function setupPalette(opts = {}) {
  const docListeners = {};
  const apiCalls = [];
  const openedReaders = [];
  const openedTabs = [];
  const navigated = [];
  const toasts = [];
  const prefStore = new Map();
  if (opts.prefs) prefStore.set("easyread-prefs", JSON.stringify(opts.prefs));

  const document = {
    activeElement: opts.activeElement || null,
    body: {
      children: [],
      appendChild(el) { this.children.push(el); return el; },
    },
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    createElement(tag) {
      const attrs = {};
      const listeners = {};
      const el = {
        tagName: tag.toUpperCase(),
        id: "",
        className: "",
        classList: makeClassList(),
        attrs,
        listeners,
        _html: "",
        _input: null,
        _list: null,
        setAttribute(k, v) { attrs[k] = String(v); },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
        removeAttribute(k) { delete attrs[k]; },
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        dispatch(type, ev) { for (const fn of (listeners[type] || []).slice()) fn(ev); },
        get innerHTML() { return this._html; },
        set innerHTML(v) {
          this._html = String(v);
          if (this.id === "yanmoPalette") {
            const inputAttrs = {};
            const inputListeners = {};
            this._input = {
              id: "ypInput",
              value: "",
              focused: false,
              attrs: inputAttrs,
              setAttribute(k, val) { inputAttrs[k] = String(val); },
              getAttribute(k) { return Object.prototype.hasOwnProperty.call(inputAttrs, k) ? inputAttrs[k] : null; },
              removeAttribute(k) { delete inputAttrs[k]; },
              addEventListener(type, fn) { (inputListeners[type] = inputListeners[type] || []).push(fn); },
              dispatch(type, ev) { for (const fn of (inputListeners[type] || []).slice()) fn(ev); },
              focus() { this.focused = true; document.activeElement = this; },
            };
            const listListeners = {};
            this._list = {
              id: "ypList",
              _html: "",
              options: [],
              addEventListener(type, fn) { (listListeners[type] = listListeners[type] || []).push(fn); },
              dispatch(type, ev) { for (const fn of (listListeners[type] || []).slice()) fn(ev); },
              get innerHTML() { return this._html; },
              set innerHTML(html) {
                this._html = String(html);
                this.options = [];
                const re = /<div id="(yp-opt-\d+)" class="([^"]*)" role="option" aria-selected="(true|false)" data-yp-idx="(\d+)">/g;
                let m;
                while ((m = re.exec(this._html))) {
                  const optAttrs = { id: m[1], role: "option", "aria-selected": m[3] };
                  const opt = {
                    id: m[1],
                    dataset: { ypIdx: m[4] },
                    classList: makeClassList(m[2].split(/\s+/).filter(Boolean)),
                    attrs: optAttrs,
                    scrolled: false,
                    setAttribute(k, val) { optAttrs[k] = String(val); },
                    getAttribute(k) { return Object.prototype.hasOwnProperty.call(optAttrs, k) ? optAttrs[k] : null; },
                    scrollIntoView() { this.scrolled = true; },
                    closest(sel) { return sel === "[data-yp-idx]" ? opt : null; },
                  };
                  this.options.push(opt);
                }
              },
              querySelectorAll(sel) { return sel === "[data-yp-idx]" ? this.options : []; },
            };
          }
        },
        querySelector(sel) {
          if (sel === "#ypInput") return this._input;
          if (sel === "#ypList") return this._list;
          return null;
        },
      };
      return el;
    },
    querySelector(sel) {
      if (sel === ".dialog-backdrop.open") {
        if (opts.otherDialogOpen) return { id: "otherDlg" };
        const pal = this.body.children.find((c) => c.id === "yanmoPalette" && c.classList.contains("open"));
        return pal || null;
      }
      if (sel === "dialog[open]") return opts.nativeDialogOpen ? { id: "nativeDlg" } : null;
      if (sel === "#settingsDlg") return opts.hasSettingsDlg ? { id: "settingsDlg" } : null;
      if (sel === "#backBtn") return opts.backHref ? { getAttribute: (k) => (k === "href" ? opts.backHref : null) } : null;
      return null;
    },
  };

  const location = {
    protocol: opts.protocol || "http:",
    pathname: opts.pathname || "/",
    search: opts.search || "",
    href: opts.href || "http://127.0.0.1:8765/",
    reloadCalled: false,
    reload() { this.reloadCalled = true; },
  };

  const PR = Object.assign({
    lang: opts.lang || "zh",
    t: (s, vars) => (vars ? String(s).replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : "{" + k + "}")) : String(s)),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    $: (sel) => document.querySelector(sel),
    titles: (i) => ({ main: i.display_title || i.title_zh || i.title_en || i.id || "" }),
    ls: {
      get: (k, d) => (prefStore.has(k) ? JSON.parse(prefStore.get(k)) : d),
      set: (k, v) => prefStore.set(k, JSON.stringify(v)),
    },
    toast: (m) => toasts.push(m),
    api: (url, req) => {
      apiCalls.push({ url, req });
      if (opts.api) return Promise.resolve().then(() => opts.api(url, req));
      if (url === "/api/library") return Promise.resolve({ token: "tok-1", items: opts.remotePapers || [] });
      return Promise.resolve({});
    },
  }, opts.PR || {});

  if (opts.libItems) {
    PR.lib = {
      items: opts.libItems,
      openReader: (id) => openedReaders.push(id),
    };
  }
  if (opts.withOpenPaperTab) PR.openPaperTab = (u) => openedTabs.push(u);
  if (opts.withNavigate) PR.navigate = (u) => navigated.push(u);

  const sandbox = {
    window: { PR },
    PR,
    document,
    location,
    navigator: { platform: opts.platform || "MacIntel", userAgent: "" },
    encodeURIComponent,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Math,
  };
  vm.runInNewContext(PALETTE_SRC, sandbox);

  const fireKey = (ev) => {
    let prevented = false;
    let stopped = false;
    const e = Object.assign({
      isComposing: false,
      keyCode: 0,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      preventDefault() { prevented = true; },
      stopImmediatePropagation() { stopped = true; },
    }, ev);
    for (const fn of (docListeners.keydown || []).slice()) fn(e);
    return { prevented, stopped };
  };

  const getBackdrop = () => document.body.children.find((c) => c.id === "yanmoPalette") || null;
  const setQuery = (q) => {
    const b = getBackdrop();
    b._input.value = q;
    b._input.dispatch("input", { target: b._input });
  };
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

  return {
    PR, document, location, apiCalls, openedReaders, openedTabs, navigated, toasts,
    fireKey, getBackdrop, setQuery, flush, opts,
  };
}

test("_score ranks prefix > substring > keywords > fuzzy > no-match, case-insensitively", () => {
  const { PR } = setupPalette();
  const score = PR.yanmoPalette._score;

  const sPrefix = score("mod", "Models", "");
  const sSub = score("mod", "AI Models", "");
  const sKw = score("mod", "模型", "models api engine");
  const sFuzzy = score("mds", "Models", "");
  const sNone = score("xyz", "Models", "models api");

  assert.ok(sPrefix > sSub, "prefix > substring");
  assert.ok(sSub > sKw, "substring > keywords");
  assert.ok(sKw > sFuzzy, "keywords > fuzzy");
  assert.ok(sFuzzy > 0, "fuzzy > 0");
  assert.ok(sNone <= 0, "no match returns 0 or negative");

  // 中文顺序模糊匹配 & 不区分大小写
  assert.ok(score("导图", "AI 导图", "") > score("ai图", "AI 导图", ""));
  assert.ok(score("ai图", "AI 导图", "") > 0);
  assert.equal(score("图ai", "AI 导图", ""), 0);
  assert.ok(score("OBSIDIAN", "Obsidian", "") > score("sid", "Obsidian", ""));
});

test("when() returning false hides command until condition turns true", () => {
  const { PR } = setupPalette({ pathname: "/research" });
  let enabled = false;
  PR.yanmoPalette.add([
    { id: "custom-a", group: "action", label: "秘密操作", keywords: "secret", when: () => enabled, run() {} },
    { id: "custom-b", group: "action", label: "公开操作", keywords: "secret", when: () => true, run() {} },
  ]);

  let ids = JSON.parse(JSON.stringify(PR.yanmoPalette._match("secret").flat.map((x) => x.id)));
  assert.deepEqual(ids, ["custom-b"]);

  enabled = true;
  ids = JSON.parse(JSON.stringify(PR.yanmoPalette._match("secret").flat.map((x) => x.id)));
  assert.deepEqual(ids, ["custom-a", "custom-b"]);
});

test("open with Cmd+K, ArrowDown/Up updates active & aria-activedescendant, Enter closes then runs, Esc restores focus", () => {
  const beforeEl = {
    id: "beforeBtn",
    isConnected: true,
    focused: false,
    focus() { this.focused = true; env.document.activeElement = beforeEl; },
  };
  const env = setupPalette({ activeElement: beforeEl, pathname: "/research" });
  const events = [];
  env.PR.yanmoPalette.add([
    { id: "t-1", group: "action", label: "测试项甲", keywords: "zztest", run: () => events.push(["run-1", env.PR.yanmoPalette.isOpen()]) },
    { id: "t-2", group: "action", label: "测试项乙", keywords: "zztest", run: () => events.push(["run-2", env.PR.yanmoPalette.isOpen()]) },
    { id: "t-3", group: "action", label: "测试项丙", keywords: "zztest", run: () => events.push(["run-3", env.PR.yanmoPalette.isOpen()]) },
  ]);

  // 输入法组字时不打开
  env.fireKey({ metaKey: true, key: "k", isComposing: true });
  assert.equal(env.PR.yanmoPalette.isOpen(), false);

  // ⌘K 打开
  const opened = env.fireKey({ metaKey: true, key: "k" });
  assert.equal(opened.prevented, true);
  assert.equal(env.PR.yanmoPalette.isOpen(), true);
  const box = env.getBackdrop();
  assert.equal(box.classList.contains("open"), true);
  assert.match(box.innerHTML, /role="dialog" aria-modal="true"/);
  assert.match(box.innerHTML, /role="listbox"/);
  assert.equal(box._input.focused, true);

  // 过滤到 3 条测试命令
  env.setQuery("zztest");
  assert.equal(box._list.options.length, 3);
  assert.equal(box._input.getAttribute("aria-activedescendant"), "yp-opt-0");

  // ↓ -> ↓ -> ↑ 落回第 2 条（index 1）
  env.fireKey({ key: "ArrowDown" });
  assert.equal(box._input.getAttribute("aria-activedescendant"), "yp-opt-1");
  assert.equal(box._list.options[1].getAttribute("aria-selected"), "true");
  assert.equal(box._list.options[1].scrolled, true);

  env.fireKey({ key: "ArrowDown" });
  assert.equal(box._input.getAttribute("aria-activedescendant"), "yp-opt-2");

  // 到底不越界
  env.fireKey({ key: "ArrowDown" });
  assert.equal(box._input.getAttribute("aria-activedescendant"), "yp-opt-2");

  env.fireKey({ key: "ArrowUp" });
  assert.equal(box._input.getAttribute("aria-activedescendant"), "yp-opt-1");

  // Enter 先关面板再执行 run
  env.fireKey({ key: "Enter" });
  assert.equal(env.PR.yanmoPalette.isOpen(), false);
  assert.equal(box.classList.contains("open"), false);
  assert.deepEqual(events, [["run-2", false]]);

  // 再次 Ctrl+K 打开，输入无匹配词显示空提示，Esc 关闭并归还焦点
  beforeEl.focused = false;
  env.document.activeElement = beforeEl;
  env.fireKey({ ctrlKey: true, key: "k" });
  assert.equal(env.PR.yanmoPalette.isOpen(), true);
  env.setQuery("no-such-item-999");
  assert.match(box._list.innerHTML, /没有匹配的结果/);
  assert.equal(box._input.getAttribute("aria-activedescendant"), null);

  env.fireKey({ key: "Escape" });
  assert.equal(env.PR.yanmoPalette.isOpen(), false);
  assert.equal(beforeEl.focused, true, "Esc restores focus to element before opening");

  // 已有其他对话框打开时不响应 ⌘K
  env.opts.otherDialogOpen = true;
  env.fireKey({ metaKey: true, key: "k" });
  assert.equal(env.PR.yanmoPalette.isOpen(), false);
});

test("papers: hidden when empty, capped at 8, matches Chinese/English/author/year, cached on non-library pages", async () => {
  const samplePapers = Array.from({ length: 10 }, (_, i) => ({
    id: "p" + i,
    title_zh: "注意力机制研究 " + i,
    title_en: "Attention Study " + i,
    authors: i === 9 ? "Vaswani, Shazeer" : "Smith, Doe",
    year: 2017 + i,
    source_type: i === 0 ? "web" : "pdf",
    tags: [],
  }));

  // 文献库页直接用 PR.lib.items，不发 /api/library
  const libEnv = setupPalette({ pathname: "/", libItems: samplePapers });
  libEnv.PR.yanmoPalette.open();
  assert.equal(libEnv.apiCalls.length, 0);
  assert.equal(libEnv.PR.yanmoPalette._match("").flat.some((x) => x.group === "paper"), false, "no papers when query is empty");

  const hits = libEnv.PR.yanmoPalette._match("Attention").flat.filter((x) => x.group === "paper");
  assert.equal(hits.length, 8, "papers capped at 8");
  assert.equal(hits[0].hint, "网页文章");
  assert.equal(hits[1].hint, "2018");

  const byAuthor = libEnv.PR.yanmoPalette._match("vaswani").flat.filter((x) => x.group === "paper");
  assert.equal(byAuthor.length, 1);
  assert.equal(byAuthor[0].id, "paper:p9");
  byAuthor[0].run();
  assert.deepEqual(libEnv.openedReaders, ["p9"]);

  // 非文献库页（阅读页）：首次打开请求一次 /api/library 并缓存，打开走 PR.openPaperTab
  const readerEnv = setupPalette({
    pathname: "/read/p1",
    remotePapers: samplePapers.slice(0, 2),
    withOpenPaperTab: true,
    PR: { state: { paper: { meta: {} } } },
  });
  readerEnv.PR.yanmoPalette.open();
  await readerEnv.flush();
  assert.equal(readerEnv.apiCalls.filter((c) => c.url === "/api/library").length, 1);
  readerEnv.PR.yanmoPalette.close();
  readerEnv.PR.yanmoPalette.open();
  await readerEnv.flush();
  assert.equal(readerEnv.apiCalls.filter((c) => c.url === "/api/library").length, 1, "cached across reopens");

  const rHits = readerEnv.PR.yanmoPalette._match("2018").flat.filter((x) => x.group === "paper");
  assert.equal(rHits.length, 1);
  rHits[0].run();
  assert.deepEqual(readerEnv.openedTabs, ["/read/p1"]);
});

test("offline export and demo mode disable command palette", () => {
  for (const o of [
    { protocol: "file:" },
    { PR: { store: { mode: "static" } } },
    { PR: { state: { demo: true } } },
  ]) {
    const env = setupPalette(o);
    assert.equal(env.PR.yanmoPalette.available(), false, JSON.stringify(o));
    env.fireKey({ metaKey: true, key: "k" });
    assert.equal(env.PR.yanmoPalette.isOpen(), false);
  }
});

test("reader and research pages register only commands available on that page", () => {
  const ran = [];
  const readerEnv = setupPalette({
    pathname: "/read/p1",
    hasSettingsDlg: true,
    backHref: "/?library=tok1",
    withNavigate: true,
    PR: {
      state: { paper: { meta: {} } },
      settingsTabs: { chat: {}, reading: {}, mineru: {}, keys: {} },
      openSettings: (tab) => ran.push(["settings", tab]),
      toggleInk: () => ran.push(["ink"]),
      openFind: () => ran.push(["find"]),
      openExport: () => ran.push(["export"]),
      toggleChat: (v) => ran.push(["chat", v]),
      yanmoAnalysis: { open: (v) => ran.push(["analysis", v]) },
      yanmoTasks: { open: () => ran.push(["tasks"]) },
      setTheme: (th) => ran.push(["theme", th]),
    },
  });
  const allReader = readerEnv.PR.yanmoPalette._match("").flat;
  const rIds = allReader.map((x) => x.id);
  assert.ok(rIds.includes("settings-chat"));
  assert.ok(rIds.includes("settings-mineru"));
  assert.ok(!rIds.includes("settings-library"), "library settings tab absent on reader");
  assert.ok(!rIds.includes("act-ask-library"), "ask-library absent on reader");
  assert.ok(rIds.includes("act-ink"));
  assert.ok(rIds.includes("act-find"));
  assert.ok(rIds.includes("act-export-notes"));
  assert.ok(rIds.includes("act-chat"));
  assert.ok(rIds.includes("act-analysis-deep"));
  assert.ok(rIds.includes("act-analysis-map"));
  assert.ok(rIds.includes("act-analysis-marks"));
  assert.ok(rIds.includes("act-back-library"));

  allReader.find((x) => x.id === "act-analysis-map").run();
  allReader.find((x) => x.id === "act-back-library").run();
  allReader.find((x) => x.id === "act-theme-dark").run();
  assert.deepEqual(ran, [["analysis", "map"], ["theme", "dark"]]);
  assert.deepEqual(readerEnv.navigated, ["/?library=tok1"]);

  // 科研看板页：当前视图（find）不列，其余视图调用 showTab，设置项跳 /?settings=<tab>
  const tabsShown = [];
  const boardEnv = setupPalette({
    pathname: "/research",
    withNavigate: true,
    PR: {
      yanmoDiscover: { state: { tab: "find" }, showTab: (tab) => tabsShown.push(tab) },
    },
  });
  const allBoard = boardEnv.PR.yanmoPalette._match("").flat;
  const bIds = allBoard.map((x) => x.id);
  assert.ok(!bIds.includes("nav-research-find"), "active research tab hidden");
  assert.ok(bIds.includes("nav-research-board"));
  assert.ok(bIds.includes("nav-library"));
  assert.ok(bIds.includes("settings-obsidian"));

  allBoard.find((x) => x.id === "nav-research-path").run();
  assert.deepEqual(tabsShown, ["path"]);
  allBoard.find((x) => x.id === "settings-obsidian").run();
  const impCmd = allBoard.find((x) => x.id === "act-import");
  assert.equal(impCmd.label, "导入论文或网页文章…");
  impCmd.run();
  assert.deepEqual(boardEnv.navigated, ["/?settings=obsidian", "/?import="]);
});

test("settings.js ?settings=<tab> parses all known tabs and ignores unknown ones", () => {
  function runSettings(search, registeredTabs) {
    const winListeners = {};
    const replaced = [];
    const opened = [];
    const dlg = {
      classList: { contains: () => false, add() {}, remove() {} },
      addEventListener() {},
      querySelector: () => null,
    };
    const PR = {
      t: (s) => s,
      esc: (s) => String(s),
      $: (sel) => (sel === "#settingsDlg" ? dlg : null),
      ls: { get: (_k, d) => d, set() {} },
      settingsTabs: Object.assign({}, registeredTabs),
      agentClis: {},
    };
    const sandbox = {
      window: {
        PR,
        addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); },
      },
      PR,
      document: { addEventListener() {}, querySelector: () => null },
      location: { search, href: "http://127.0.0.1:8765/" + search + "#sec" },
      history: { replaceState: (_s, _t, u) => replaced.push(u) },
      URL,
      URLSearchParams,
      Set,
      Object,
      Array,
      JSON,
      Promise,
      setTimeout,
      clearTimeout,
    };
    vm.runInNewContext(SETTINGS_SRC, sandbox);
    PR.openSettings = (tab) => opened.push(tab);
    for (const fn of winListeners.load || []) fn();
    return { PR, opened, replaced };
  }

  // 所有 ALL_TABS 里的页名都能识别，未知页名返回 null
  const base = runSettings("", {});
  for (const tab of ["chat", "reading", "mineru", "library", "cloud", "web", "obsidian", "keys"]) {
    assert.equal(base.PR.parseSettingsParam("?settings=" + tab), tab);
  }
  assert.equal(base.PR.parseSettingsParam("?settings=unknown"), null);
  assert.equal(base.PR.parseSettingsParam("?settings=engine"), null);
  assert.equal(base.PR.parseSettingsParam(""), null);

  // 认识且已注册的页名：打开该页并清理 URL 参数
  const ok = runSettings("?settings=web&keep=1", { web: {} });
  assert.deepEqual(ok.opened, ["web"]);
  assert.deepEqual(ok.replaced, ["/?keep=1#sec"]);

  // 不认识的页名：不打开设置
  const bad = runSettings("?settings=nonexistent", { chat: {}, web: {} });
  assert.deepEqual(bad.opened, []);
  assert.deepEqual(bad.replaced, []);

  // 认识但当前页未注册的页名（如阅读页没有 library 页）：不打开
  const unregistered = runSettings("?settings=library", { chat: {}, reading: {} });
  assert.deepEqual(unregistered.opened, []);
});

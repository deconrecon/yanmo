// 研墨：阅读页顶栏精简（保存状态展示、侧栏图标与快捷键提示、窄屏“⋯”菜单与 show() 规则）。
// 响应式 CSS 断点定义在 easyread/web/css/yanmo-topbar.css（< 1440px 与 < 1100px），Node 沙箱无法计算媒体查询，仅核对样式规则声明。
// 运行：node --test tests/web/test_yanmo_topbar.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const ROOT = path.join(__dirname, "../..");
const SRC = fs.readFileSync(path.join(ROOT, "easyread/web/js/reader/yanmo-topbar.js"), "utf8");
const CSS = fs.readFileSync(path.join(ROOT, "easyread/web/css/yanmo-topbar.css"), "utf8");
const HTML = fs.readFileSync(path.join(ROOT, "easyread/web/reader.html"), "utf8");

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cs) => cs.forEach((c) => set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    toggle: (c, force) => {
      const on = force == null ? !set.has(c) : !!force;
      if (on) set.add(c); else set.delete(c);
      return on;
    },
    contains: (c) => set.has(c),
  };
}

function makeEl(attrs = {}, opts = {}) {
  const map = new Map(Object.entries(attrs));
  let html = opts.html || "";
  const el = {
    dataset: Object.assign({}, opts.dataset || {}),
    classList: makeClassList(opts.classes || []),
    hidden: !!opts.hidden,
    disabled: !!opts.disabled,
    title: opts.title || "",
    textContent: opts.textContent || "",
    get innerHTML() { return html; },
    set innerHTML(v) { html = String(v); },
    get firstChild() { return html ? {} : null; },
    setAttribute(k, v) { map.set(k, String(v)); },
    getAttribute(k) { return map.has(k) ? map.get(k) : null; },
    querySelector: (sel) => (opts.children && opts.children[sel]) || null,
    closest(sel) {
      for (const part of sel.split(",")) {
        const s = part.trim();
        if (s === "[data-yanmo-more]" && "yanmoMore" in el.dataset) return el;
        if (s === "[data-yanmo-act]" && el.dataset.yanmoAct) return el;
      }
      return null;
    },
  };
  return el;
}

function loadTopbar(opts = {}) {
  const events = {};
  const barListeners = {};
  const docListeners = {};
  const winListeners = {};
  const openTabs = new Set(opts.openTabs || []);
  const features = Object.assign({ pages: true, chat: true }, opts.features || {});
  const keys = Object.assign({ pages: "O", notes: "M", chat: "A", inkToggle: "W", stickerToggle: "S" }, opts.keys || {});
  const meta = Object.assign({ arxiv_id: "2305.18290", title_zh: "直接偏好优化：你的语言模型本质上是一个奖励模型" }, opts.meta || {});
  let storeMode = opts.mode || "server";
  let menuOpen = false;
  let lastMenu = null;
  let closeMenuCalls = 0;

  const saveSpan = makeEl({}, { textContent: "…" });
  const els = {
    pages: makeEl({}, { dataset: { yanmoAct: "pages" } }),
    notes: makeEl({}, { dataset: { yanmoAct: "notes" } }),
    chat: makeEl({}, { dataset: { yanmoAct: "chat" } }),
    analysis: makeEl({}, { dataset: { yanmoAct: "analysis" } }),
    more: makeEl({ "aria-expanded": "false" }, { dataset: { yanmoMore: "" }, hidden: true }),
    dockBtn: makeEl({ "aria-expanded": "false" }, { disabled: opts.dockDisabled !== false }),
    ink: makeEl({ "aria-pressed": "false" }),
    sticker: makeEl({}),
    saveState: makeEl({ role: "status" }, { title: "保存状态", children: { span: saveSpan } }),
    saveSpan,
  };

  const barMap = {
    '[data-yanmo-act="pages"]': els.pages,
    '[data-yanmo-act="notes"]': els.notes,
    '[data-yanmo-act="chat"]': els.chat,
    '[data-yanmo-act="analysis"]': els.analysis,
    "[data-yanmo-more]": els.more,
    '[data-act="dock"]': els.dockBtn,
    ".save-state": els.saveState,
  };
  const bar = {
    querySelector: (sel) => barMap[sel] || null,
    addEventListener(type, fn) { (barListeners[type] = barListeners[type] || []).push(fn); },
  };

  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: (name, cls) => '<svg data-icon="' + name + '" class="i' + (cls ? " " + cls : "") + '"></svg>',
    debounce: (fn) => fn,
    $: (sel) => ({ "#bar": bar, "#inkToggle": els.ink, "#stickerToggle": els.sticker, "#ctxmenu.open": menuOpen ? {} : null })[sel] || null,
    on: (ev, fn) => { (events[ev] = events[ev] || []).push(fn); },
    emit: (ev, data) => (events[ev] || []).forEach((fn) => fn(data)),
    feature: (id) => features[id] !== false,
    keyOf: (id) => keys[id] || "",
    chatView: () => opts.chatView !== false,
    dockVisible: (id) => openTabs.has(id),
    togglePages: () => (openTabs.has("pages") ? openTabs.delete("pages") : openTabs.add("pages")),
    toggleNotesPanel: () => (openTabs.has("notes") ? openTabs.delete("notes") : openTabs.add("notes")),
    toggleChat: () => (openTabs.has("chat") ? openTabs.delete("chat") : openTabs.add("chat")),
    openSide: (id) => openTabs.add(id),
    closeDockTab: (id) => openTabs.delete(id),
    menu: (anchor, items) => { menuOpen = true; lastMenu = { anchor, items }; },
    closeMenu: () => { menuOpen = false; closeMenuCalls++; },
    state: { paper: { meta } },
    store: { get mode() { return storeMode; }, set mode(v) { storeMode = v; } },
  };

  const win = {
    PR,
    innerWidth: opts.innerWidth ?? 1024,
    addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); },
  };
  const sandbox = {
    window: win,
    PR,
    document: {
      addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    },
    Object, Set, Number, String, Array, JSON,
  };
  vm.runInNewContext(SRC, sandbox);

  function clickBar(target) {
    (barListeners.mousedown || []).forEach((fn) => fn({ target }));
    if (menuOpen && target === els.more) menuOpen = false; // 模拟 util.js 里 mousedown 关闭旧菜单
    (barListeners.click || []).forEach((fn) => fn({ target }));
  }
  function resizeTo(width) {
    win.innerWidth = width;
    (winListeners.resize || []).forEach((fn) => fn());
  }

  return {
    PR, els, features, keys, meta, openTabs,
    get lastMenu() { return lastMenu; },
    get menuOpen() { return menuOpen; },
    get closeMenuCalls() { return closeMenuCalls; },
    setMode(m) { storeMode = m; },
    clickBar,
    resizeTo,
  };
}

test("save state shows only a dot with tooltip normally, and reveals short red text on error or offline", () => {
  const ctx = loadTopbar();
  const { PR, els } = ctx;

  PR.emit("status", { s: "saved", text: "已保存", pending: 0 });
  assert.equal(els.saveState.dataset.s, "saved");
  assert.equal(els.saveState.classList.contains("is-alert"), false);
  assert.equal(els.saveSpan.textContent, "已保存");
  assert.equal(els.saveState.title, "已保存");

  PR.emit("status", { s: "saving", text: "保存中", pending: 1 });
  assert.equal(els.saveState.dataset.s, "saving");
  assert.equal(els.saveState.classList.contains("is-alert"), false);
  assert.equal(els.saveSpan.textContent, "保存中");
  assert.equal(els.saveState.title, "保存中");

  PR.emit("status", { s: "local", text: "离线版", pending: 0 });
  assert.equal(els.saveState.dataset.s, "local");
  assert.equal(els.saveState.classList.contains("is-alert"), false);
  assert.equal(els.saveState.title, "离线版");

  PR.emit("status", { s: "error", text: "浏览器存储已满，修改只在内存里，请尽快导出", pending: 2 });
  assert.equal(els.saveState.dataset.s, "error");
  assert.equal(els.saveState.classList.contains("is-alert"), true);
  assert.equal(els.saveSpan.textContent, "保存失败");
  assert.equal(els.saveState.title, "浏览器存储已满，修改只在内存里，请尽快导出");

  PR.emit("status", { s: "offline", text: "未连上本地服务，3 条修改暂存在浏览器", pending: 3 });
  assert.equal(els.saveState.dataset.s, "offline");
  assert.equal(els.saveState.classList.contains("is-alert"), true);
  assert.equal(els.saveSpan.textContent, "离线 · 3 未存");
  assert.equal(els.saveState.title, "未连上本地服务，3 条修改暂存在浏览器");

  PR.emit("status", { s: "offline", text: "未连上本地服务（只读）", pending: 0 });
  assert.equal(els.saveState.classList.contains("is-alert"), true);
  assert.equal(els.saveSpan.textContent, "离线");
  assert.equal(els.saveState.title, "未连上本地服务（只读）");

  PR.emit("status", { s: "saved", text: "已保存", pending: 0 });
  assert.equal(els.saveState.classList.contains("is-alert"), false);
  assert.equal(els.saveSpan.textContent, "已保存");
});

test("dock button renders panel icon only with shortcut hint and preserves disabled state", () => {
  const ctx = loadTopbar({ dockDisabled: true });
  const { PR, els, keys } = ctx;

  assert.match(els.dockBtn.innerHTML, /data-icon="panel"/);
  assert.doesNotMatch(els.dockBtn.innerHTML, /<span>/);
  assert.equal(els.dockBtn.title, "侧栏");
  assert.equal(els.dockBtn.getAttribute("aria-label"), "侧栏");
  assert.equal(els.dockBtn.disabled, true);

  keys.dock = "D";
  PR.emit("ui-changed");
  assert.equal(els.dockBtn.title, "侧栏（D）");
  assert.equal(els.dockBtn.getAttribute("aria-label"), "侧栏（D）");

  assert.equal(els.pages.getAttribute("aria-label"), "原页（O）");
  assert.equal(els.pages.title, "PDF 原页，跟着阅读位置走（O）");
  assert.equal(els.ink.getAttribute("aria-label"), "手写（W）");
  assert.equal(els.notes.getAttribute("aria-label"), "笔记（M）");
  assert.equal(els.chat.getAttribute("aria-label"), "问 AI（A）");
  assert.equal(els.analysis.getAttribute("aria-label"), "剖析");
});

test("overflow menu shows current open/closed status, runs original actions, and closes when widened", () => {
  const ctx = loadTopbar({ innerWidth: 1024 });
  const { els, openTabs } = ctx;

  assert.equal(els.more.hidden, false);
  assert.equal(els.more.classList.contains("on"), false);

  ctx.clickBar(els.more);
  assert.equal(ctx.lastMenu.anchor, els.more);
  assert.equal(els.more.getAttribute("aria-expanded"), "true");
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.lastMenu.items.map((it) => [it.icon, it.label, it.kbd]))),
    [["pdf", "原页（已关闭）", "O"], ["search", "剖析（已关闭）", ""]],
  );

  ctx.lastMenu.items[1].fn();
  assert.equal(openTabs.has("analysis"), true);
  assert.equal(els.more.getAttribute("aria-expanded"), "false");
  assert.equal(els.more.classList.contains("on"), true);

  ctx.clickBar(els.more);
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.lastMenu.items.map((it) => it.label))),
    ["原页（已关闭）", "剖析（已打开）"],
  );

  // 点击已打开项会关闭对应面板，与原按钮行为一致
  ctx.lastMenu.items[1].fn();
  assert.equal(openTabs.has("analysis"), false);
  assert.equal(els.more.classList.contains("on"), false);

  // 窗口拉宽回到 >= 1100px 时关闭展开中的菜单
  ctx.clickBar(els.more);
  assert.equal(els.more.getAttribute("aria-expanded"), "true");
  const before = ctx.closeMenuCalls;
  ctx.resizeTo(1280);
  assert.equal(ctx.closeMenuCalls, before + 1);
  assert.equal(els.more.getAttribute("aria-expanded"), "false");
});

test("overflow menu items follow show() rules for feature flags, web articles, and offline mode", () => {
  const ctx = loadTopbar({ innerWidth: 1024 });
  const { PR, els, features, meta } = ctx;

  assert.deepEqual(
    JSON.parse(JSON.stringify(PR.yanmoTopbar.overflowItems().map((it) => it.id))),
    ["pages", "analysis"],
  );

  // 网页文章没有原页，只留剖析
  meta.source_type = "web";
  PR.emit("rendered");
  assert.equal(els.pages.hidden, true);
  assert.equal(els.more.hidden, false);
  assert.deepEqual(
    JSON.parse(JSON.stringify(PR.yanmoTopbar.overflowItems().map((it) => it.id))),
    ["analysis"],
  );

  // 恢复 PDF，但功能开关关掉 pages：同样只留剖析
  delete meta.source_type;
  features.pages = false;
  PR.emit("ui-changed");
  assert.equal(els.pages.hidden, true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(PR.yanmoTopbar.overflowItems().map((it) => it.id))),
    ["analysis"],
  );

  // 离线版没有本机服务，剖析隐藏；打开 pages 时只留原页
  features.pages = true;
  ctx.setMode("static");
  PR.emit("rendered");
  assert.equal(els.analysis.hidden, true);
  assert.equal(els.more.hidden, false);
  assert.deepEqual(
    JSON.parse(JSON.stringify(PR.yanmoTopbar.overflowItems().map((it) => it.id))),
    ["pages"],
  );

  // 离线网页文章：原页与剖析都不可用，“⋯”按钮本身隐藏
  meta.source_type = "web";
  PR.emit("rendered");
  assert.deepEqual(JSON.parse(JSON.stringify(PR.yanmoTopbar.overflowItems())), []);
  assert.equal(els.more.hidden, true);
});

test("reader HTML and yanmo-topbar.css declare the expected layout and responsive breakpoints", () => {
  assert.match(HTML, /\/web\/css\/yanmo-topbar\.css/);
  const titlesAt = HTML.indexOf('class="bar-titles"');
  const saveAt = HTML.indexOf('class="save-state"');
  const growAt = HTML.indexOf('class="grow"');
  assert.ok(titlesAt > 0 && saveAt > titlesAt && growAt > saveAt, "save-state sits right after bar-titles before grow");
  assert.match(HTML, /data-yanmo-more/);
  assert.match(CSS, /@media\s*\(max-width:\s*1439px\)/);
  assert.match(CSS, /@media\s*\(max-width:\s*1099px\)/);
  assert.match(CSS, /\[data-yanmo-act="pages"\],\s*\n?\s*#bar\s*\[data-yanmo-act="analysis"\]\s*\{\s*display:\s*none;\s*\}/);
});

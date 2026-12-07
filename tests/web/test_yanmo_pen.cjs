// 研墨：手写按需浮现（触控笔自动打开手写、设置开关、本页防重复、离线禁用、笔迹数量角标与隐藏提示）。
// 运行：node --test tests/web/test_yanmo_pen.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const ROOT = path.join(__dirname, "../..");
const FEATURES_SRC = fs.readFileSync(path.join(ROOT, "easyread/web/js/common/features.js"), "utf8");
const INK_SRC = fs.readFileSync(path.join(ROOT, "easyread/web/js/reader/ink.js"), "utf8");
const PEN_SRC = fs.readFileSync(path.join(ROOT, "easyread/web/js/reader/yanmo-pen.js"), "utf8");
const TOPBAR_SRC = fs.readFileSync(path.join(ROOT, "easyread/web/js/reader/yanmo-topbar.js"), "utf8");
const TOPBAR_CSS = fs.readFileSync(path.join(ROOT, "easyread/web/css/yanmo-topbar.css"), "utf8");
const READER_HTML = fs.readFileSync(path.join(ROOT, "easyread/web/reader.html"), "utf8");

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cs) => cs.forEach((c) => set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    toggle(c, force) {
      const on = force == null ? !set.has(c) : !!force;
      if (on) set.add(c); else set.delete(c);
      return on;
    },
    contains: (c) => set.has(c),
  };
}

function makeEl(tag, opts = {}) {
  const attrs = new Map(Object.entries(opts.attrs || {}));
  const listeners = {};
  const children = [];
  const el = {
    tagName: String(tag || "div").toUpperCase(),
    id: opts.id || "",
    className: opts.className || "",
    dataset: Object.assign({}, opts.dataset || {}),
    classList: makeClassList(opts.classes || []),
    style: {},
    hidden: !!opts.hidden,
    disabled: !!opts.disabled,
    title: opts.title || "",
    textContent: opts.textContent || "",
    innerText: opts.innerText || opts.textContent || "",
    clientWidth: opts.clientWidth ?? 800,
    scrollHeight: opts.scrollHeight ?? 1200,
    scrollTop: opts.scrollTop ?? 0,
    children,
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    dispatch(type, ev) {
      for (const fn of listeners[type] || []) fn(ev);
    },
    click() { el.dispatch("click", { target: el, preventDefault() {}, stopImmediatePropagation() {} }); },
    appendChild(child) { children.push(child); return child; },
    append(...nodes) { children.push(...nodes); },
    replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
    setPointerCapture() {},
    getBoundingClientRect: () => Object.assign({ left: 0, top: 0, bottom: 1200, width: 800, height: 1200 }, opts.rect || {}),
    querySelector(sel) {
      if (opts.query && sel in opts.query) return opts.query[sel];
      if (sel === "[data-ink-badge]") return children.find((c) => c.hasAttribute && c.hasAttribute("data-ink-badge")) || null;
      return null;
    },
    querySelectorAll() { return []; },
    matches(sel) {
      const parts = sel.split(",").map((s) => s.trim());
      return parts.some((p) => (opts.matches || []).includes(p));
    },
    closest(sel) {
      const parts = sel.split(",").map((s) => s.trim());
      if (parts.some((p) => (opts.matches || []).includes(p))) return el;
      return null;
    },
  };
  return el;
}

const sampleStroke = (id, extra = {}) => ({
  id, group: "g-" + id, anchor: "p1", ref: [600, 120], textHash: "12345678",
  color: "#1d1d1d", width: 2, points: [[10, 12], [40, 24]],
  created: "2026-10-01T00:00:00Z", updated: "2026-10-01T00:00:00Z",
  ...extra,
});

const sampleSticker = (id, extra = {}) => ({
  id, assetId: "lightbulb", anchor: "p1", ref: [600, 120], textHash: "12345678",
  x: 20, y: 30, width: 48, height: 48, rotation: 0, opacity: 1, z: 1, locked: false,
  updated: "2026-10-01T00:00:00Z",
  ...extra,
});

function createEnv(opts = {}) {
  const storage = new Map(Object.entries(opts.storage || {}));
  const events = {};
  const docListeners = {};
  const winListeners = {};
  const toasts = [];
  const commits = [];
  let uidSeq = 0;
  let dialogOpen = !!opts.dialogOpen;

  const block = makeEl("section", {
    id: "b-p1",
    dataset: { id: "p1" },
    innerText: "Direct preference optimization aligns models without a separate reward model.",
    rect: { left: 100, top: 120, bottom: 240, width: 600, height: 120 },
  });
  const paper = makeEl("article", { id: "paper" });
  const stage = makeEl("main", { id: "stage" });
  const layer = makeEl("svg", { id: "inkLayer" });
  const inkToggle = makeEl("button", { id: "inkToggle", attrs: { "aria-pressed": "false" } });
  const hideLabel = makeEl("span", { textContent: "隐藏笔迹" });
  const hideBtn = makeEl("button", {
    attrs: { "data-ink-hide": "", "aria-pressed": "false" },
    matches: ["button", "[data-ink-hide]"],
    query: { "[data-ink-hide-label]": hideLabel },
  });
  const eraserPopup = makeEl("label", { hidden: true });
  const tools = makeEl("div", {
    id: "inkTools",
    hidden: true,
    query: {
      "[data-eraser-size]": eraserPopup,
      "[data-ink-erase]": makeEl("button"),
      "[data-ink-text]": makeEl("button"),
      "[data-ink-lasso]": makeEl("button"),
      "[data-ink-hide]": hideBtn,
    },
  });
  const prData = opts.offline ? makeEl("script", { id: "pr-data", textContent: "{}" }) : null;

  const byId = {
    stage,
    paper,
    inkLayer: layer,
    inkTools: tools,
    inkToggle,
    "b-p1": block,
    ...(prData ? { "pr-data": prData } : {}),
  };

  let storeMode = opts.mode || (opts.offline ? "static" : "server");
  const reader = {
    ink: Object.assign({}, opts.ink || {}),
    stickers: Object.assign({}, opts.stickers || {}),
  };

  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    debounce: (fn) => fn,
    uid: (p) => (p || "id") + (++uidSeq),
    nowIso: () => "2026-10-01T00:00:05Z",
    hashText: () => "12345678",
    ls: {
      get: (k, d) => (storage.has(k) ? JSON.parse(JSON.stringify(storage.get(k))) : d),
      set: (k, v) => { storage.set(k, JSON.parse(JSON.stringify(v))); return true; },
    },
    savePrefs() {},
    $: (sel) => ({ "#inkToggle": inkToggle, "#stage": stage, "#inkLayer": layer, "#inkTools": tools })[sel] || null,
    $$: (sel) => (sel === "#paper > .blk[data-id]" ? [block] : []),
    on: (ev, fn) => { (events[ev] = events[ev] || []).push(fn); },
    emit: (ev, data) => { (events[ev] || []).forEach((fn) => fn(data)); },
    toast: (html, action, ms) => { toasts.push({ html, action, ms }); },
    commit(op) {
      commits.push(op);
      if (op.op === "ink") reader.ink[op.stroke.id] = Object.assign({}, op.stroke);
      if (op.op === "ink_del" && reader.ink[op.id]) reader.ink[op.id] = Object.assign({}, reader.ink[op.id], { deleted: true });
      if (op.op === "sticker") reader.stickers[op.sticker.id] = Object.assign({}, op.sticker);
      if (op.op === "sticker_del" && reader.stickers[op.id]) reader.stickers[op.id] = Object.assign({}, reader.stickers[op.id], { deleted: true });
      PR.emit("reader", op);
    },
    state: { paper: { meta: {} }, reader },
    store: { get mode() { return storeMode; }, set mode(v) { storeMode = v; } },
  };

  const doc = {
    getElementById: (id) => byId[id] || null,
    querySelector(sel) {
      if (sel.includes(".dialog-backdrop.open") && dialogOpen) return {};
      if (sel === "#inkTools [data-ink-hide]") return hideBtn;
      return null;
    },
    createElement: (tag) => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    body: makeEl("body"),
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
  };
  const win = {
    PR,
    addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); },
  };
  const sandbox = {
    window: win,
    PR,
    document: doc,
    location: { protocol: opts.protocol || "http:" },
    ResizeObserver: class { observe() {} disconnect() {} },
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    Object, Array, Set, Map, Number, String, Boolean, Math, Date, JSON,
  };

  vm.runInNewContext(FEATURES_SRC, sandbox);
  vm.runInNewContext(INK_SRC, sandbox);
  vm.runInNewContext(PEN_SRC, sandbox);

  function penDown(ev = {}) {
    let prevented = false;
    const event = Object.assign({
      pointerType: "pen",
      button: 0,
      pointerId: 1,
      clientX: 200,
      clientY: 160,
      target: block,
      preventDefault() { prevented = true; },
      stopImmediatePropagation() {},
    }, ev);
    // 模拟真实 DOM 冒泡：先经过 #inkLayer（如命中），再冒泡到 #stage
    if (event.fromLayer) layer.dispatch("pointerdown", event);
    stage.dispatch("pointerdown", event);
    return { prevented, event };
  }

  function pressEsc() {
    const event = {
      key: "Escape",
      defaultPrevented: false,
      isComposing: false,
      target: block,
      preventDefault() { event.defaultPrevented = true; },
      stopImmediatePropagation() {},
    };
    (docListeners.keydown || []).forEach((fn) => fn(event));
  }

  return {
    PR, stage, layer, tools, inkToggle, hideBtn, hideLabel, block, reader, toasts, commits,
    penDown, pressEsc,
    setDialogOpen(v) { dialogOpen = !!v; },
    badge: () => inkToggle.querySelector("[data-ink-badge]"),
  };
}

test("pen pointerdown opens handwriting without drawing on the first touch, shows toast with Close, and allows subsequent strokes", () => {
  const env = createEnv();
  assert.equal(env.PR.inkActive(), false);
  assert.equal(env.tools.hidden, true);
  assert.equal(env.layer.classList.contains("active"), false);

  // 第一次触控笔按下（即便从 #inkLayer 冒泡）只负责打开，不画
  const first = env.penDown({ pointerType: "pen", fromLayer: true });
  assert.equal(first.prevented, true);
  assert.equal(env.PR.inkActive(), true);
  assert.equal(env.tools.hidden, false);
  assert.equal(env.layer.classList.contains("active"), true);
  assert.equal(env.inkToggle.getAttribute("aria-pressed"), "true");
  assert.equal(env.commits.length, 0, "the opening touch must not create a stroke");
  assert.equal(env.toasts.length, 1);
  assert.equal(env.toasts[0].html, "检测到触控笔，已打开手写");
  assert.equal(env.toasts[0].action.label, "关闭");

  // 之后的笔画照常落笔并提交
  env.layer.dispatch("pointerdown", {
    pointerType: "pen", button: 0, pointerId: 2, clientX: 220, clientY: 165,
    target: env.layer, preventDefault() {},
  });
  env.layer.dispatch("pointerup", { pointerType: "pen", pointerId: 2 });
  assert.equal(env.commits.length, 1);
  assert.equal(env.commits[0].op, "ink");
  assert.equal(env.toasts.length, 1, "drawing does not re-trigger the auto-open toast");
  assert.equal(env.badge().hidden, false);
  assert.equal(env.badge().textContent, "1");
});

test("mouse, touch, secondary button, and excluded UI areas never trigger auto-open", () => {
  const env = createEnv();

  env.penDown({ pointerType: "mouse" });
  env.penDown({ pointerType: "touch" });
  env.penDown({ pointerType: "pen", button: 2 });
  assert.equal(env.PR.inkActive(), false);

  for (const sel of ["input", "textarea", "[contenteditable]", "#margin", ".side-panel", ".dialog-backdrop", "dialog", "#readerDock"]) {
    const target = makeEl("div", { matches: [sel] });
    env.penDown({ pointerType: "pen", target });
    assert.equal(env.PR.inkActive(), false, "should ignore pen inside " + sel);
  }

  env.setDialogOpen(true);
  env.penDown({ pointerType: "pen" });
  assert.equal(env.PR.inkActive(), false, "should ignore pen while a modal dialog is open");
  assert.equal(env.toasts.length, 0);

  // 以上都未触发，因此不消耗同一页的一次自动打开机会
  env.setDialogOpen(false);
  env.penDown({ pointerType: "pen" });
  assert.equal(env.PR.inkActive(), true);
  assert.equal(env.toasts.length, 1);
});

test("pen_auto_ink feature flag defaults to on and disables auto-open when turned off", () => {
  const env = createEnv();
  const entry = env.PR.FEATURES.find(([id]) => id === "pen_auto_ink");
  assert.ok(entry, "pen_auto_ink is registered in PR.FEATURES");
  assert.equal(entry[1], "检测到触控笔时自动打开手写");
  assert.equal(entry[2], true);

  env.PR.applyUi({ features: { pen_auto_ink: false } }, false);
  env.penDown({ pointerType: "pen" });
  assert.equal(env.PR.inkActive(), false);
  assert.equal(env.toasts.length, 0);

  // 重新开启设置后恢复自动打开
  env.PR.applyUi({ features: { pen_auto_ink: true } }, false);
  env.penDown({ pointerType: "pen" });
  assert.equal(env.PR.inkActive(), true);
  assert.equal(env.toasts.length, 1);
});

test("auto-open happens at most once per page and never re-triggers after closing via toast, button, or Escape", () => {
  // 1) 点 toast 的“关闭”按钮后不再自动打开
  const a = createEnv();
  a.penDown({ pointerType: "pen" });
  assert.equal(a.PR.inkActive(), true);
  a.toasts[0].action.fn();
  assert.equal(a.PR.inkActive(), false);
  a.penDown({ pointerType: "pen" });
  assert.equal(a.PR.inkActive(), false);
  assert.equal(a.toasts.length, 1);

  // 2) 用户自己打开再点按钮关掉手写后，本页不再自动打开
  const b = createEnv();
  b.inkToggle.click();
  assert.equal(b.PR.inkActive(), true);
  b.inkToggle.click();
  assert.equal(b.PR.inkActive(), false);
  b.penDown({ pointerType: "pen" });
  assert.equal(b.PR.inkActive(), false);
  assert.equal(b.toasts.length, 0);

  // 3) 用户按 Esc 关闭手写后，本页不再自动打开
  const c = createEnv();
  c.inkToggle.click();
  assert.equal(c.PR.inkActive(), true);
  c.pressEsc();
  assert.equal(c.PR.inkActive(), false);
  c.penDown({ pointerType: "pen" });
  assert.equal(c.PR.inkActive(), false);
  assert.equal(c.toasts.length, 0);
});

test("offline single-file exports disable stylus auto-open while keeping the annotation count badge", () => {
  const env = createEnv({
    offline: true,
    ink: { s1: sampleStroke("s1"), s2: sampleStroke("s2") },
  });
  env.PR.emit("rendered");

  env.penDown({ pointerType: "pen" });
  assert.equal(env.PR.inkActive(), false);
  assert.equal(env.toasts.length, 0);
  assert.equal(env.badge().hidden, false);
  assert.equal(env.badge().textContent, "2");
  assert.match(env.inkToggle.title, /这篇有 2 处手写笔迹/);
});

test("badge counts only non-deleted strokes and stickers, updates on edits, hides at zero, and does not toast", () => {
  const env = createEnv();
  assert.equal(env.badge().hidden, true);
  assert.equal(env.badge().textContent, "");
  assert.equal(env.inkToggle.title, "手写（W）");
  assert.equal(env.inkToggle.getAttribute("aria-label"), "手写（W）");

  env.reader.ink.s1 = sampleStroke("s1");
  env.reader.ink.s2 = sampleStroke("s2");
  env.reader.ink.s3 = sampleStroke("s3", { deleted: true });
  env.reader.stickers.k1 = sampleSticker("k1");
  env.reader.stickers.k2 = sampleSticker("k2", { deleted: true });
  env.PR.emit("rendered");

  assert.equal(env.badge().hidden, false);
  assert.equal(env.badge().textContent, "3");
  assert.equal(env.inkToggle.title, "手写（W） · 这篇有 3 处手写笔迹");
  assert.equal(env.inkToggle.getAttribute("aria-label"), "手写（W） · 这篇有 3 处手写笔迹");
  assert.equal(env.toasts.length, 0, "loading annotations must not show a toast");

  // 打开手写后角标照常显示
  env.inkToggle.click();
  assert.equal(env.PR.inkActive(), true);
  assert.equal(env.badge().hidden, false);
  assert.equal(env.badge().textContent, "3");

  // 增删笔迹和贴纸实时更新
  env.PR.commit({ op: "ink", stroke: sampleStroke("s4") });
  assert.equal(env.badge().textContent, "4");
  assert.equal(env.inkToggle.title, "手写（W） · 这篇有 4 处手写笔迹");

  env.PR.commit({ op: "sticker_del", id: "k1" });
  assert.equal(env.badge().textContent, "3");

  // 全部删除（通过远端同步）后角标隐藏，提示回到基础文案
  for (const id of Object.keys(env.reader.ink)) env.reader.ink[id].deleted = true;
  env.PR.emit("remote", ["reader"]);
  assert.equal(env.badge().hidden, true);
  assert.equal(env.badge().textContent, "");
  assert.equal(env.inkToggle.title, "手写（W）");
  assert.equal(env.inkToggle.getAttribute("aria-label"), "手写（W）");

  // 超过 99 时角标显示 99+，title 保留精确数字
  for (let i = 0; i < 105; i++) env.reader.ink["m" + i] = sampleStroke("m" + i);
  env.PR.emit("rendered");
  assert.equal(env.badge().hidden, false);
  assert.equal(env.badge().textContent, "99+");
  assert.equal(env.inkToggle.title, "手写（W） · 这篇有 105 处手写笔迹");
});

test("hidden strokes keep the badge visible and append the hidden state to title and aria-label", () => {
  const env = createEnv({
    ink: { s1: sampleStroke("s1"), s2: sampleStroke("s2") },
  });
  env.PR.emit("rendered");
  assert.equal(env.inkToggle.title, "手写（W） · 这篇有 2 处手写笔迹");

  env.inkToggle.click();
  env.tools.dispatch("click", { target: env.hideBtn });
  assert.equal(env.PR.inkHidden(), true);
  assert.equal(env.badge().hidden, false);
  assert.equal(env.badge().textContent, "2");
  assert.equal(env.inkToggle.title, "手写（W） · 这篇有 2 处手写笔迹（已隐藏）");
  assert.equal(env.inkToggle.getAttribute("aria-label"), "手写（W） · 这篇有 2 处手写笔迹（已隐藏）");

  // 取消隐藏后恢复普通提示
  env.tools.dispatch("click", { target: env.hideBtn });
  assert.equal(env.PR.inkHidden(), false);
  assert.equal(env.inkToggle.title, "手写（W） · 这篇有 2 处手写笔迹");
});

test("reader.html loads yanmo-pen.js right after ink.js, topbar preserves badge hint, and narrow CSS uses absolute positioning", () => {
  const inkPos = READER_HTML.indexOf('/web/js/reader/ink.js');
  const penPos = READER_HTML.indexOf('/web/js/reader/yanmo-pen.js');
  const topbarPos = READER_HTML.indexOf('/web/js/reader/yanmo-topbar.js');
  assert.ok(inkPos > 0 && penPos > inkPos && topbarPos > penPos, "yanmo-pen.js loads after ink.js and before yanmo-topbar.js");
  assert.match(TOPBAR_SRC, /PR\.inkBadgeHint\?\.\(\)/);
  assert.match(TOPBAR_CSS, /#bar\s+#inkToggle\s+\.ink-badge/);
  const narrowBlock = TOPBAR_CSS.slice(TOPBAR_CSS.indexOf("@media (max-width: 1439px)"));
  assert.match(narrowBlock, /#bar\s+#inkToggle\s+\.ink-badge[\s\S]*?position:\s*absolute/);
  assert.doesNotMatch(TOPBAR_CSS, /:\s*#[0-9a-fA-F]{3,8}\b/, "topbar badge CSS must use theme CSS variables without hardcoded hex colors");
});

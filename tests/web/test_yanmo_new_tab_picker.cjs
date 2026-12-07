// 研墨：标签栏“+”切到文献库并打开命令面板，不可用时退回聚焦搜索框。node --test tests/web/test_yanmo_new_tab_picker.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const TABS_SRC = fs.readFileSync(path.join(__dirname, "../../easyread/web/js/tabs.js"), "utf8");

function makeEl(tag) {
  const attrs = {};
  const classes = new Set();
  const children = [];
  const listeners = {};
  const el = {
    tagName: tag.toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    title: "",
    tabIndex: 0,
    inert: false,
    src: "",
    onclick: null,
    children,
    classList: {
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) { classes.delete(c); return false; }
          classes.add(c); return true;
        }
        if (force) classes.add(c); else classes.delete(c);
        return !!force;
      },
      contains: (c) => classes.has(c),
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    append(...nodes) { children.push(...nodes); },
    remove() {},
    scrollIntoView() {},
    focus() { this.focused = true; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
  };
  if (tag === "iframe") {
    const searchInput = { focused: false, focus() { this.focused = true; } };
    const win = {
      focused: 0,
      location: { pathname: "/", search: "", hash: "", href: "http://127.0.0.1:8765/" },
      focus() { this.focused++; },
      PR: {},
      document: {
        documentElement: { dataset: {} },
        querySelector: (sel) => (sel === "#q" ? searchInput : null),
      },
      _searchInput: searchInput,
    };
    el.contentWindow = win;
    el.contentDocument = win.document;
  }
  return el;
}

function setup(opts = {}) {
  const strip = makeEl("nav");
  const panes = makeEl("main");
  const newTabBtn = makeEl("button");
  const msg = makeEl("div");
  msg.hidden = true;

  const PR = { t: (s) => String(s) };
  const win = {
    PR,
    easyreadDesktop: opts.desktop,
  };
  const document = {
    title: "",
    documentElement: { dataset: {} },
    querySelector(sel) {
      if (sel === "#tabs") return strip;
      if (sel === "#panes") return panes;
      if (sel === "#newTab") return newTabBtn;
      if (sel === "#message") return msg;
      return null;
    },
    createElement: makeEl,
    addEventListener() {},
  };

  const sandbox = {
    window: win,
    PR,
    document,
    location: { hash: "", search: "", href: "http://127.0.0.1:8765/web/tabs.html", origin: "http://127.0.0.1:8765" },
    history: { replaceState() {} },
    navigator: { platform: opts.platform || "MacIntel", userAgent: opts.userAgent || "" },
    MutationObserver: class { observe() {} disconnect() {} },
    URL,
    URLSearchParams,
    Map,
    Set,
    Array,
    Object,
    String,
    RegExp,
    Promise,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => fn(),
  };

  vm.runInNewContext(TABS_SRC, sandbox);
  const libFrame = panes.children[0];
  return { win, newTabBtn, panes, libFrame, libWin: libFrame.contentWindow };
}

test("newTab button label adapts to platform (⌘K on macOS, Ctrl+K on Windows/Linux)", () => {
  const mac = setup({ desktop: { platform: "darwin", onBeforeQuit() {} } });
  assert.equal(mac.newTabBtn.title, "打开另一篇论文（⌘K）");
  assert.equal(mac.newTabBtn.getAttribute("aria-label"), "打开另一篇论文（⌘K）");

  const winOs = setup({ desktop: { platform: "win32", onBeforeQuit() {} }, platform: "Win32" });
  assert.equal(winOs.newTabBtn.title, "打开另一篇论文（Ctrl+K）");
  assert.equal(winOs.newTabBtn.getAttribute("aria-label"), "打开另一篇论文（Ctrl+K）");

  const linux = setup({ platform: "Linux x86_64" });
  assert.equal(linux.newTabBtn.title, "打开另一篇论文（Ctrl+K）");
});

test("clicking + while already on the library tab opens the command palette", () => {
  const env = setup({ desktop: { platform: "darwin", onBeforeQuit() {} } });
  let opened = 0;
  env.libWin.PR.yanmoPalette = { open() { opened++; return true; } };

  env.newTabBtn.onclick();
  assert.equal(opened, 1);
  assert.equal(env.libWin._searchInput.focused, false, "does not fall back when palette opened");
});

test("clicking + from a paper tab switches back to library and opens the command palette", async () => {
  const env = setup({ desktop: { platform: "darwin", onBeforeQuit() {} } });
  let opened = 0;
  env.libWin.PR.yanmoPalette = { open() { opened++; return true; } };

  await env.win.easyreadTabs.open("/read/abc123");
  assert.equal(env.libFrame.classList.contains("inactive"), true);

  env.newTabBtn.onclick();
  assert.equal(env.libFrame.classList.contains("inactive"), false, "switched back to library");
  assert.equal(opened, 1);
});

test("clicking + falls back to focusing #q when the command palette is unavailable", () => {
  // 场景 1：palette.open() 返回 false（如离线或被其他弹窗挡住）
  const env1 = setup();
  let tried = 0;
  env1.libWin.PR.yanmoPalette = { open() { tried++; return false; } };
  env1.newTabBtn.onclick();
  assert.equal(tried, 1);
  assert.equal(env1.libWin._searchInput.focused, true);

  // 场景 2：没有挂 yanmoPalette
  const env2 = setup();
  env2.newTabBtn.onclick();
  assert.equal(env2.libWin._searchInput.focused, true);
});

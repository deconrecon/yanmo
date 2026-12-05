// 研墨：上游残留清理（帮助弹窗、功能说明、离线对话只读区）和对话框主按钮统一。node --test tests/web/test_yanmo_cleanup.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const ROOT = path.join(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const fmt = (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}"));
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

test("help dialog drops upstream feedback link, fixes Mac update FAQ, and includes YanMo FAQs", () => {
  const dialogEl = { innerHTML: "" };
  const dlg = {
    querySelector: () => dialogEl,
    classList: { added: [], add(c) { this.added.push(c); } },
    addEventListener() {},
  };
  const btn = { innerHTML: "", title: "", onclick: null };
  const PR = {
    t: fmt, esc, icon: () => "", logo: () => "",
    $: (sel) => (sel === "#textDlg" ? dlg : sel === "#helpBtn" ? btn : null),
    updatePanel: () => '<div class="help-update"></div>',
  };
  const sandbox = { window: { PR }, PR, document: { addEventListener() {} } };
  vm.runInNewContext(read("easyread/web/js/library/help.js"), sandbox);
  PR.openHelp();
  const html = dialogEl.innerHTML;
  assert.doesNotMatch(html, /Edwardxlai\/easyread/);
  assert.doesNotMatch(html, /去 GitHub 反馈/);
  assert.doesNotMatch(html, /AppImage|Windows/);
  assert.match(html, /自用 Mac 版本/);
  for (const topic of ["科研看板", "AI 剖析和智能划线", "仅用本地模型", "Obsidian", "网页或博客文章"]) {
    assert.ok(html.includes(topic), "missing FAQ topic: " + topic);
  }
});

test("features.js describes Ask AI via reader top bar instead of legacy sidebar menu", () => {
  const PR = { t: fmt, ls: { get: (_k, d) => d, set() {} } };
  vm.runInNewContext(read("easyread/web/js/common/features.js"), { window: { PR }, PR });
  const chat = PR.FEATURES.find(([id]) => id === "chat");
  assert.ok(chat);
  assert.match(chat[3], /顶栏.*问 AI/);
  assert.doesNotMatch(chat[3], /侧栏.*→.*\+/);
});

test("chat.js offline composer omits upstream repo link unless demo.repo is explicitly set", () => {
  function renderOffline(demo) {
    const panel = { innerHTML: "", addEventListener() {}, classList: { add() {}, remove() {} } };
    const chatList = { scrollTop: 0, scrollHeight: 100 };
    const PR = {
      t: fmt, esc, icon: () => "", logo: () => "",
      md: (s) => esc(s),
      throttle: (fn) => fn,
      on() {},
      $: (sel) => (sel === "#chatpanel" ? panel : sel === "#chatList" ? chatList : null),
      state: { paper: { blocks: [] }, chat: { threads: [] }, demo },
      store: { mode: "static" },
      blockById: {},
      HL_COLORS: [],
      myNotes: () => [],
      chatStyles: { resolve: (s) => s || "standard" },
      createChatImages: () => ({ html: () => "", reset() {}, add() {} }),
      createChatDocuments: () => ({ html: () => "", reset() {}, add() {} }),
      dockVisible: () => false,
      openSide() {},
      closeDockTab() {},
    };
    const sandbox = {
      window: { PR, addEventListener() {} },
      PR,
      document: { addEventListener() {} },
      setTimeout: () => 0,
    };
    vm.runInNewContext(read("easyread/web/js/reader/chat.js"), sandbox);
    PR.toggleChat(true);
    return panel.innerHTML;
  }

  const offlineHtml = renderOffline(null);
  assert.doesNotMatch(offlineHtml, /Edwardxlai\/easyread/);
  assert.doesNotMatch(offlineHtml, /<a\b/);
  assert.match(offlineHtml, /离线记录/);

  const demoHtml = renderOffline({ repo: "https://example.com/yanmo-demo" });
  assert.match(demoHtml, /href="https:\/\/example\.com\/yanmo-demo"/);
  assert.doesNotMatch(demoHtml, /Edwardxlai\/easyread/);
});

test("dialog primary action buttons use btn accent and dark theme keeps accent text readable", () => {
  const files = [
    "easyread/web/js/reader/figure-crop.js",
    "easyread/web/js/common/export-dialog.js",
    "easyread/web/js/common/translation-task.js",
    "easyread/web/js/common/yanmo-obsidian.js",
    "easyread/web/js/common/yanmo-web.js",
    "easyread/web/js/common/yanmo-retarget.js",
  ];
  for (const file of files) {
    const src = read(file);
    assert.doesNotMatch(src, /btn primary/, file + " still uses btn primary");
    assert.match(src, /btn accent/, file + " should use btn accent");
  }
  const css = read("easyread/web/css/base.css");
  assert.match(css, /:root\[data-theme="dark"\]\s+\.btn\.accent\s*\{[^}]*color:\s*#10201f/);
});

// 研墨：空文献库欢迎页增加“从 Zotero 迁移”入口，以及列表刷新触发问文献库刷新（easyread/web/js/library/app.js）
// node --test tests/web/test_yanmo_welcome.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const ROOT = path.join(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeEl() {
  const set = new Set();
  return {
    innerHTML: "",
    outerHTML: "",
    textContent: "",
    value: "",
    onclick: null,
    classList: {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
      toggle: (c, on) => { if (on) set.add(c); else set.delete(c); },
    },
    addEventListener() {},
  };
}

test("empty library welcome screen includes Zotero migration button and L.render refreshes yanmoAsk", () => {
  const nodes = {
    "#importBtn": makeEl(),
    "#settingsBtn": makeEl(),
    ".search .si": makeEl(),
    "#sort": makeEl(),
    "#engineChip": makeEl(),
    "#list": makeEl(),
    "#q": makeEl(),
    "#viewTitle": makeEl(),
    "#count": makeEl(),
    ".lib": makeEl(),
  };
  let askRefreshes = 0;

  const PR = {
    $: (sel) => nodes[sel] || null,
    $$: () => [],
    t: (s, v = {}) => String(s).replace(/\{(\w+)\}/g, (_, k) => (k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: (n) => '<i data-icon="' + n + '"></i>',
    logo: (c) => '<svg class="' + c + '"></svg>',
    applyTheme() {},
    debounce: (fn) => fn,
    ls: { get: (_k, d) => d, set() {} },
    renderSide() {},
    yanmoAsk: { refresh: () => { askRefreshes++; } },
  };

  vm.runInNewContext(read("easyread/web/js/library/app.js"), {
    window: { PR, addEventListener() {} },
    document: { addEventListener() {} },
    matchMedia: () => ({ addEventListener() {} }),
    location: { href: "" },
    setTimeout: () => 0,
    clearTimeout() {},
  });

  PR.lib.VIEWS = [["all", "全部论文", "book", () => true]];
  PR.lib.loadStatus = "ready";
  PR.lib.items = [];
  PR.lib.engineReady = true;
  PR.lib.engineLabel = "Claude Code";
  PR.lib.render();

  const html = nodes["#list"].innerHTML;
  assert.match(html, /class="welcome"/);
  assert.match(html, /Attention Is All You Need/);
  assert.match(html, /已经在用 Zotero？/);
  assert.match(html, /<button class="linkish" onclick="PR\.openZotero\(\)">从 Zotero 迁移<\/button>/);
  assert.equal(askRefreshes, 1, "L.render notifies yanmoAsk.refresh");
});

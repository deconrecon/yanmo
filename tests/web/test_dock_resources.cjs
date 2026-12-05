// 研墨：侧栏“思维导图”空状态“用 AI 生成导图”按钮。node --test tests/web/test_dock_resources.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const SRC = fs.readFileSync(path.join(__dirname, "../../easyread/web/js/reader/dock-resources.js"), "utf8");

function makeNode() {
  const listeners = {};
  const btn = {
    hidden: true, textContent: "", htmlBefore: "",
    insertAdjacentHTML(pos, html) { if (pos === "afterbegin") this.htmlBefore = html; },
    addEventListener(name, fn) { (listeners[name] = listeners[name] || []).push(fn); },
    click() { (listeners.click || []).forEach((fn) => fn()); },
  };
  const empty = { hidden: false };
  const p = { textContent: "", hidden: false };
  const svg = { style: { display: "" } };
  return {
    innerHTML: "", clientHeight: 400, btn, empty, p, svg,
    querySelector(sel) {
      return { "[data-dock-ai-map]": btn, ".dock-map-empty": empty, p, svg }[sel] || null;
    },
  };
}

function load(opts = {}) {
  let body = opts.body ?? "";
  const opened = [], maps = [];
  const PR = {
    t: (s) => s,
    icon: (n) => "<svg data-icon=\"" + n + "\"></svg>",
    store: { mode: opts.mode ?? "server" },
    state: { paper: { meta: Object.assign({ title_zh: "示例论文" }, opts.meta || {}) }, reader: { paper_note: { body } } },
    paperNoteEditor: { getBody: () => body, documentForMap: (t) => ({ md: t }) },
    noteLibraries: {
      toMindMap: (doc, title) => ({ title, md: doc.md }),
      Markmap: { create: () => { const m = { data: null, fits: 0, setData(d) { m.data = d; return Promise.resolve(); }, fit() { m.fits++; } }; maps.push(m); return m; } },
    },
    yanmoAnalysis: opts.analysis === false ? undefined : { open: (v) => opened.push(v) },
    debounce: (fn) => fn,
    on() {},
    refreshDockResource() {},
  };
  const sandbox = {
    window: { PR }, PR,
    document: { addEventListener() {}, createElement: () => ({}) },
    ResizeObserver: class { observe() {} },
    WeakMap, Map, Set, Array, JSON,
  };
  vm.runInNewContext(SRC, sandbox);
  return { PR, opened, maps, setBody: (next) => { body = next; PR.state.reader.paper_note.body = next; } };
}

test("empty paper note shows the AI mind-map button and opens the AI map view", () => {
  const { PR, opened } = load();
  const node = makeNode();
  PR.renderDockResource("map", node);
  assert.equal(node.empty.hidden, false);
  assert.equal(node.btn.hidden, false);
  assert.equal(node.btn.textContent, "用 AI 生成导图");
  assert.equal(node.svg.style.display, "none");
  node.btn.click();
  assert.deepEqual(opened, ["map"]);
});

test("non-empty paper note hides the empty state and button and draws the map", async () => {
  const { PR, maps, setBody } = load();
  const node = makeNode();
  PR.renderDockResource("map", node);
  assert.equal(node.btn.hidden, false);
  setBody("## 核心\n- 要点");
  PR.renderDockResource("map", node);
  assert.equal(node.empty.hidden, true);
  assert.equal(node.btn.hidden, true);
  assert.equal(node.svg.style.display, "");
  assert.equal(maps.length, 1);
  assert.equal(maps[0].data.md, "## 核心\n- 要点");
});

test("button stays hidden for web articles or when AI analysis is unavailable", () => {
  for (const opts of [{ meta: { source_type: "web" } }, { mode: "static" }, { analysis: false }]) {
    const { PR } = load(opts);
    const node = makeNode();
    PR.renderDockResource("map", node);
    assert.equal(node.empty.hidden, false, "the hint itself still shows");
    assert.equal(node.btn.hidden, true);
  }
});

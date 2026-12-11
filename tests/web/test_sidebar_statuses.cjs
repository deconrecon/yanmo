const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const WEB_JS = path.join(__dirname, "../../easyread/web/js");

function makeClassList() {
  const set = new Set();
  return {
    add(...xs) { xs.forEach((x) => set.add(x)); },
    remove(...xs) { xs.forEach((x) => set.delete(x)); },
    toggle(x, on) { if (on === undefined) { if (set.has(x)) set.delete(x); else set.add(x); } else if (on) set.add(x); else set.delete(x); },
    contains(x) { return set.has(x); },
  };
}

function makeTarget(attrs = {}) {
  const dataset = Object.assign({}, attrs.dataset || {});
  const el = {
    dataset,
    classList: makeClassList(),
    closest(sel) {
      if (sel.includes("[data-id]") && dataset.id) return el;
      if (sel.includes("[data-leaf]") && dataset.leaf) return el;
      if (sel.includes("[data-cat]") && dataset.cat) return el;
      if (sel.includes("[data-view]") && dataset.view) return el;
      if (sel.includes("[data-add]") && dataset.add !== undefined) return el;
      return null;
    },
  };
  return el;
}

function setupSidebar() {
  const docListeners = new Map();
  const sideListeners = new Map();
  const toasts = [];
  const patched = [];
  const storage = new Map();

  const side = {
    innerHTML: "",
    classList: makeClassList(),
    contains: () => false,
    addEventListener(type, fn) {
      if (!sideListeners.has(type)) sideListeners.set(type, []);
      sideListeners.get(type).push(fn);
    },
  };
  const styleMap = new Map();
  const libEl = {
    style: {
      setProperty(k, v) { styleMap.set(k, v); },
      getPropertyValue(k) { return styleMap.get(k) || ""; },
    },
    appendChild() {},
  };
  const sidebarBtn = { innerHTML: "", setAttribute() {}, onclick: null, focus() {} };
  const sidebarBackdrop = { hidden: true, onclick: null };

  const PR = {
    lang: "zh",
    t(zh, vars) {
      return vars ? zh.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)) : zh;
    },
    esc(s) {
      return String(s == null ? "" : s)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    },
    icon(name) { return '<i data-icon="' + name + '"></i>'; },
    foldSlot() { return ""; },
    sideTreeHtml() { return ""; },
    titles(i) { return { main: i.title || i.id, short: i.title || i.id }; },
    relTime() { return ""; },
    el() { return { addEventListener() {} }; },
    ls: {
      get(k, d) { return storage.has(k) ? storage.get(k) : d; },
      set(k, v) { storage.set(k, v); return true; },
    },
    toast(msg) { toasts.push(msg); },
    $(sel) {
      if (sel === "#side") return side;
      if (sel === ".lib") return libEl;
      if (sel === "#librarySidebarBtn") return sidebarBtn;
      if (sel === "#librarySideBackdrop") return sidebarBackdrop;
      return null;
    },
    $$() { return []; },
    settingsTabs: {},
    lib: {
      items: [],
      projects: [],
      view: "all",
      tag: null,
      loadStatus: "ready",
      picking: false,
      picked: new Set(),
      side: { cats: [], hidden: [], pinned: [], collapsed: [], expanded: [] },
      cats() { return []; },
      byId(id) { return PR.lib.items.find((i) => i.id === id); },
      isPinned(key) { return PR.lib.side.pinned.includes(key); },
      inCat() { return false; },
      patchMany(changes) { patched.push(changes); },
      render() { PR.renderSide(); },
    },
  };

  const document = {
    activeElement: null,
    body: { classList: makeClassList() },
    querySelector: () => null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener() {},
  };
  const window = { PR };
  const context = {
    window,
    document,
    PR,
    matchMedia: () => ({ addEventListener() {} }),
    setTimeout,
    clearTimeout,
  };

  for (const rel of [
    "common/yanmo-statuses.js",
    "library/cat-tree.js",
    "library/sidebar.js",
    "library/project-folders.js",
    "library/settings-library.js",
  ]) {
    vm.runInNewContext(fs.readFileSync(path.join(WEB_JS, rel), "utf8"), context, { filename: rel });
  }

  function fireDoc(type, event) {
    (docListeners.get(type) || []).forEach((fn) => fn(event));
  }
  function fireSide(type, event) {
    (sideListeners.get(type) || []).forEach((fn) => fn(event));
  }

  return { PR, L: PR.lib, side, toasts, patched, fireDoc, fireSide };
}

function viewIdsInHtml(html) {
  return [...html.matchAll(/data-view="([^"]+)"/g)].map((m) => m[1]);
}

test("dynamic status views follow board order and visibility rules", () => {
  const { PR, L, side } = setupSidebar();
  PR.yanmoStatus.set([
    { id: "reading", label: "精读中", color: "#6b9eb1", builtin: true },
    { id: "s-repro1", label: "复现中", color: "#5b8def", builtin: false },
    { id: "unread", label: "未读", color: "#8b8b8b", builtin: true },
    { id: "organizing", label: "待整理", color: "#b68a54", builtin: true },
    { id: "done", label: "已读", color: "#719879", builtin: true },
    { id: "paused", label: "暂停", color: "#9a819e", builtin: true },
  ]);
  L.items = [{ id: "p1", status: "s-repro1", tags: [] }];

  PR.renderSide();
  assert.deepEqual(viewIdsInHtml(side.innerHTML), ["all", "reading", "s-repro1", "unread", "done", "starred"]);
  assert.match(side.innerHTML, /data-view="reading"[^>]*>.*精读中/);
  assert.match(side.innerHTML, /data-view="s-repro1"[^>]*>.*复现中/);
  assert.doesNotMatch(side.innerHTML, /data-category-match/);

  L.items.push({ id: "p2", status: "organizing", tags: [] });
  PR.renderSide();
  assert.deepEqual(viewIdsInHtml(side.innerHTML), ["all", "reading", "s-repro1", "unread", "organizing", "done", "starred"]);
});

test("unread view uses yanmoStatus.of so papers with deleted statuses count as unread", () => {
  const { PR, L } = setupSidebar();
  PR.yanmoStatus.set([
    { id: "unread", label: "未读", color: "#8b8b8b", builtin: true },
    { id: "reading", label: "在读", color: "#6b9eb1", builtin: true },
    { id: "done", label: "已读", color: "#719879", builtin: true },
    { id: "s-live01", label: "复现中", color: "#5b8def", builtin: false },
  ]);
  L.items = [
    { id: "p1", tags: [] },
    { id: "p2", status: "s-removed", tags: [] },
    { id: "p3", status: "s-live01", tags: [] },
  ];

  const unreadView = L.VIEWS.find((v) => v[0] === "unread");
  const customView = L.VIEWS.find((v) => v[0] === "s-live01");
  assert.deepEqual(L.items.filter(unreadView[3]).map((i) => i.id), ["p1", "p2"]);
  assert.deepEqual(L.items.filter(customView[3]).map((i) => i.id), ["p3"]);
});

test("dragging papers onto any dynamic status view patches status and uses live label", () => {
  const { PR, L, toasts, patched, fireDoc, fireSide } = setupSidebar();
  PR.yanmoStatus.set([
    { id: "unread", label: "未读", color: "#8b8b8b", builtin: true },
    { id: "reading", label: "在读", color: "#6b9eb1", builtin: true },
    { id: "done", label: "已读", color: "#719879", builtin: true },
    { id: "s-repro1", label: "复现中", color: "#5b8def", builtin: false },
  ]);
  L.items = [
    { id: "p1", status: "unread", tags: [] },
    { id: "p2", status: "reading", tags: [] },
  ];

  const dragRow = makeTarget({ dataset: { id: "p1" } });
  fireDoc("dragstart", { target: dragRow, dataTransfer: { setData() {} } });

  let prevented = false;
  const customTarget = makeTarget({ dataset: { view: "s-repro1" } });
  fireSide("dragover", { target: customTarget, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  fireSide("drop", { target: customTarget, preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(patched.at(-1))), [["p1", { status: "s-repro1" }]]);
  assert.equal(toasts.at(-1), "已标为复现中");

  // 看板改名后，拖放提示同步更新
  PR.yanmoStatus.set([
    { id: "unread", label: "未读", color: "#8b8b8b", builtin: true },
    { id: "reading", label: "在读", color: "#6b9eb1", builtin: true },
    { id: "done", label: "已读", color: "#719879", builtin: true },
    { id: "s-repro1", label: "实验中", color: "#5b8def", builtin: false },
  ]);
  L.picking = true;
  L.picked = new Set(["p1", "p2"]);
  fireDoc("dragstart", { target: dragRow, dataTransfer: { setData() {} } });
  fireSide("drop", { target: customTarget, preventDefault() {} });
  assert.equal(toasts.at(-1), "2 篇已标为实验中");

  // 非状态视图（如全部）不可投放
  let allPrevented = false;
  fireDoc("dragstart", { target: dragRow, dataTransfer: { setData() {} } });
  fireSide("dragover", { target: makeTarget({ dataset: { view: "all" } }), preventDefault() { allPrevented = true; } });
  assert.equal(allPrevented, false);
});

test("L.VIEWS keeps dynamic statuses alongside project views and supports view restoration", () => {
  const { PR, L } = setupSidebar();
  L.useProjects([{ id: "proj1", name: "My Project", path: "/example/proj", papers: ["p1"] }]);
  PR.yanmoStatus.set([
    { id: "unread", label: "未读", color: "#8b8b8b", builtin: true },
    { id: "reading", label: "在读", color: "#6b9eb1", builtin: true },
    { id: "done", label: "已读", color: "#719879", builtin: true },
    { id: "s-repro1", label: "复现中", color: "#5b8def", builtin: false },
  ]);

  const ids = L.VIEWS.map((v) => v[0]);
  assert.ok(ids.includes("s-repro1"));
  assert.ok(ids.includes("project-proj1"));

  const restoreView = (saved) => (L.VIEWS.some((v) => v[0] === saved) ? saved : "all");
  assert.equal(restoreView("s-repro1"), "s-repro1");
  assert.equal(restoreView("project-proj1"), "project-proj1");

  // 自定义列删掉后，还原安全回退到 all
  PR.yanmoStatus.set([
    { id: "unread", label: "未读", color: "#8b8b8b", builtin: true },
    { id: "reading", label: "在读", color: "#6b9eb1", builtin: true },
    { id: "done", label: "已读", color: "#719879", builtin: true },
  ]);
  assert.equal(restoreView("s-repro1"), "all");
});

test("settings-library lists dynamic statuses with v:<id> pin keys and sidebar hides empty project header", () => {
  const { PR, L, side } = setupSidebar();
  PR.yanmoStatus.set([
    { id: "unread", label: "未读", color: "#8b8b8b", builtin: true },
    { id: "reading", label: "在读", color: "#6b9eb1", builtin: true },
    { id: "organizing", label: "待整理", color: "#b68a54", builtin: true },
    { id: "done", label: "已读", color: "#719879", builtin: true },
    { id: "s-repro1", label: "复现中", color: "#5b8def", builtin: false },
  ]);
  L.items = [{ id: "p1", status: "s-repro1", tags: [] }];

  const settingsHtml = PR.settingsTabs.library.render({});
  assert.match(settingsHtml, /data-key="v:organizing"/);
  assert.match(settingsHtml, /data-libshow="organizing"/);
  assert.match(settingsHtml, /data-key="v:s-repro1"/);
  assert.match(settingsHtml, /data-libshow="s-repro1"/);
  assert.match(settingsHtml, /复现中/);
  assert.match(settingsHtml, /有论文时才出现/);

  // 上游 1.5.2 把项目文件夹并进了分类：不再有单独的“项目文件夹”分组和添加入口；旧式项目文件夹作为分类行出现
  L.useProjects([]);
  PR.renderSide();
  assert.doesNotMatch(side.innerHTML, /<h3>项目文件夹<\/h3>|data-project-add/);
  L.useProjects([{ id: "proj1", name: "Lab", path: "/example/lab", papers: [] }]);
  PR.renderSide();
  assert.match(side.innerHTML, /data-project="proj1"[\s\S]*Lab/);
  assert.ok(L.VIEWS.some((v) => v[0] === "project-proj1"), "project view kept alongside dynamic statuses");
  assert.ok(L.VIEWS.some((v) => v[0] === "s-repro1"), "dynamic status views still listed");
});

test("library-nav list snapshot preserves statuses for return restoration", () => {
  const store = new Map();
  const context = {
    window: { PR: { uid: () => "ltest1", t: (s) => s, $: () => null } },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    history: { state: {}, replaceState(s) { this.state = s; } },
    location: { href: "http://example.com/", pathname: "/", search: "" },
    URL,
    URLSearchParams,
  };
  vm.runInNewContext(fs.readFileSync(path.join(WEB_JS, "common/library-nav.js"), "utf8"), context, { filename: "common/library-nav.js" });
  const nav = context.window.PR.libraryNav;

  const statuses = [
    { id: "unread", label: "未读", color: "#8b8b8b", builtin: true },
    { id: "s-repro1", label: "复现中", color: "#5b8def", builtin: false },
  ];
  nav.rememberList({ items: [{ id: "p1", tags: [] }], projects: [], statuses });
  nav.readerUrl("p1", { view: "s-repro1", tag: null, q: "", sort: "opened", label: "复现中", scroll: 0, offset: null });
  const cached = nav.cachedList();
  assert.deepEqual(JSON.parse(JSON.stringify(cached.statuses)), statuses);
});

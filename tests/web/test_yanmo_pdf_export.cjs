// 研墨：中文 PDF 从导入框挪到单篇“导出”菜单和批量操作（yanmo-pdf-export.js、detail.js、batch.js、import.js）
// node --test tests/web/test_yanmo_pdf_export.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const ROOT = path.join(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const plain = (x) => JSON.parse(JSON.stringify(x));

const t = (s, v = {}) => String(s).replace(/\{(\w+)\}/g, (_, k) => (k in v ? v[k] : "{" + k + "}"));
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unesc = (s) => String(s || "").replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");

const ITEMS = [
  { id: "170603762001", source_type: "pdf", title_en: "Attention Is All You Need", title_zh: "注意力就是一切", arxiv: "1706.03762", doi: "10.48550/arXiv.1706.03762", tags: ["NLP"], pages: 15, done_pages: 15 },
  { id: "201011929001", source_type: "pdf", title_en: "An Image is Worth 16x16 Words", title_zh: "ViT 视觉 Transformer", arxiv: "2010.11929", doi: "10.48550/arXiv.2010.11929", tags: ["Vision"], pages: 22, done_pages: 0 },
  { id: "web889900112", source_type: "web", title_en: "Understanding Attention", title_zh: "理解注意力机制", url: "https://example.com/posts/attention", tags: ["NLP"], pages: 0, done_pages: 0 },
];

function makeClassList() {
  const set = new Set();
  return {
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
    contains: (c) => set.has(c),
    toggle: (c, force) => {
      const on = force === undefined ? !set.has(c) : !!force;
      if (on) set.add(c); else set.delete(c);
      return on;
    },
  };
}

function setupDialog(opts = {}) {
  const storage = new Map();
  if (opts.savedDir !== undefined) storage.set("easyread-pdf-output-dir", JSON.stringify(opts.savedDir));
  const startCalls = [];
  const showCalls = [];
  const pickCalls = [];
  const toasts = [];
  const appended = [];
  const docListeners = {};

  function makeBtn(ype, disabled = false) {
    const btn = {
      disabled,
      focused: false,
      dataset: { ype },
      focus() { this.focused = true; },
      closest(sel) {
        if (sel === "[data-ype]" || sel === "button, a" || sel === `[data-ype="${ype}"]`) return btn;
        return null;
      },
    };
    return btn;
  }

  function makeDialogBox(html) {
    const valMatch = html.match(/id="ypeDir"[^>]*value="([^"]*)"/);
    const dirInput = { value: valMatch ? unesc(valMatch[1]) : "", title: valMatch ? unesc(valMatch[1]) : "" };
    const startDisabled = /data-ype="start"[^>]*disabled/.test(html);
    const btns = {
      pick: makeBtn("pick", false),
      cancel: makeBtn("cancel", false),
      start: makeBtn("start", startDisabled),
    };
    const clickListeners = [];
    const dialog = {
      querySelector(sel) {
        if (sel === "#ypeDir") return dirInput;
        if (sel === '[data-ype="pick"]') return btns.pick;
        if (sel === '[data-ype="cancel"]') return btns.cancel;
        if (sel === '[data-ype="start"]') return btns.start;
        return null;
      },
    };
    return {
      html,
      removed: false,
      dirInput,
      btns,
      querySelector(sel) { return sel === ".dialog" ? dialog : dialog.querySelector(sel); },
      addEventListener(type, fn) { if (type === "click") clickListeners.push(fn); },
      remove() {
        this.removed = true;
        const i = appended.indexOf(this);
        if (i >= 0) appended.splice(i, 1);
      },
      fireClick(target) {
        for (const fn of clickListeners.slice()) fn({ target });
      },
    };
  }

  const PR = {
    t,
    esc,
    el: (_tag, _attrs, html) => makeDialogBox(html || ""),
    ls: {
      get: (k, d) => (storage.has(k) ? JSON.parse(storage.get(k)) : d),
      set: (k, v) => { storage.set(k, JSON.stringify(v)); },
    },
    toast: (m) => toasts.push(m),
    pickFolder: async (o) => {
      pickCalls.push(o);
      return opts.pickedDir !== undefined ? opts.pickedDir : "/path/to/zh-pdf";
    },
    pdfExport: {
      start: async (id, model, dir) => { startCalls.push({ id, model, dir }); },
      show: (id, refresh) => { showCalls.push({ id, refresh }); },
    },
    lib: {
      items: ITEMS,
      selected: opts.selected !== undefined ? opts.selected : null,
      byId: (id) => ITEMS.find((x) => x.id === id),
    },
  };

  const document = {
    body: { appendChild(node) { appended.push(node); return node; } },
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    removeEventListener(type, fn) {
      const list = docListeners[type];
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
  };

  vm.runInNewContext(read("easyread/web/js/library/yanmo-pdf-export.js"), {
    window: { PR },
    document,
    Set,
  });

  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  return { PR, storage, startCalls, showCalls, pickCalls, toasts, appended, docListeners, flush };
}

test("single-paper Export & Cite submenu and detail More menu show Generate Chinese PDF only for PDF papers", () => {
  let lastMenu = null;
  const opened = [];
  const detailBox = { innerHTML: "", addEventListener() {} };
  const PR = {
    t,
    esc,
    icon: () => "",
    $: (sel) => (sel === "#detail" ? detailBox : null),
    menu: (_where, items) => { lastMenu = items; },
    cite: () => "@article{}",
    toast: () => {},
    yanmoPdfExport: { open: (items) => opened.push(items) },
    lib: {
      items: ITEMS,
      loadStatus: "ready",
      side: { pinned: [] },
      byId: (id) => ITEMS.find((x) => x.id === id),
      catMenuItems: () => [],
      openReader: () => {},
      patch: () => {},
      togglePin: () => {},
    },
  };

  vm.runInNewContext(read("easyread/web/js/library/detail.js"), {
    window: { PR, open() {} },
    document: { activeElement: null },
    location: { href: "" },
  });

  function exportItemsFor(id) {
    lastMenu = null;
    PR.rowMenu(id, { x: 10, y: 20 });
    const exp = lastMenu.find((m) => m && m.label === "导出与引用…");
    assert.ok(exp && Array.isArray(exp.items), "rowMenu has Export & Cite submenu");
    return exp.items;
  }

  const pdfMenu = exportItemsFor("170603762001");
  const pdfItem = pdfMenu.find((m) => m && m.label === "生成中文 PDF…");
  assert.ok(pdfItem, "PDF paper includes Generate Chinese PDF…");
  pdfItem.fn();
  assert.equal(opened.length, 1);
  assert.deepEqual(plain(opened[0].map((i) => i.id)), ["170603762001"]);

  const webMenu = exportItemsFor("web889900112");
  assert.equal(webMenu.find((m) => m && m.label === "生成中文 PDF…"), undefined, "web article omits Generate Chinese PDF…");

  // 详情栏“⋯”菜单一层平铺，同样只在 PDF 论文里显示“生成中文 PDF…”
  const inDetailWhere = { closest: (sel) => (sel === "#detail" ? detailBox : null) };
  lastMenu = null;
  PR.rowMenu("170603762001", inDetailWhere);
  const detailPdfItem = lastMenu.find((m) => m && m.label === "生成中文 PDF…");
  assert.ok(detailPdfItem, "detail More menu includes Generate Chinese PDF… for PDF paper");
  detailPdfItem.fn();
  assert.equal(opened.length, 2);
  assert.deepEqual(plain(opened[1].map((i) => i.id)), ["170603762001"]);

  lastMenu = null;
  PR.rowMenu("web889900112", inDetailWhere);
  assert.equal(lastMenu.find((m) => m && m.label === "生成中文 PDF…"), undefined, "detail More menu omits Generate Chinese PDF… for web article");
});

test("batch toolbar and context menu include Chinese PDF action", () => {
  const barListeners = [];
  const listListeners = new Map();
  let ctxMenu = null;
  const opened = [];
  const head = { classList: makeClassList() };
  const bar = { innerHTML: "", addEventListener: (ev, fn) => { if (ev === "click") barListeners.push(fn); } };
  const pickBtn = { innerHTML: "", title: "", disabled: false, onclick: null };
  const listEl = {
    classList: makeClassList(),
    addEventListener: (ev, fn) => { listListeners.set(ev, fn); },
  };
  const allBox = { indeterminate: false };

  const PR = {
    t,
    esc,
    icon: (n) => '<i data-icon="' + n + '"></i>',
    toast: () => {},
    menu: (_at, items) => { ctxMenu = items; },
    $: (sel) => ({ ".list-head": head, "#batchBar": bar, "#pickBtn": pickBtn, "#list": listEl, '[data-b="all"]': allBox })[sel] || null,
    $$: () => [],
    yanmoPdfExport: { open: (items) => opened.push(items) },
    lib: {
      items: ITEMS,
      picked: new Set(["170603762001", "web889900112"]),
      picking: true,
      view: "all",
      tag: null,
      byId: (id) => ITEMS.find((p) => p.id === id),
      filtered: () => ITEMS,
      modelBusy: () => false,
      render: () => {},
      select: () => {},
    },
  };

  const sandbox = { window: { PR }, PR, document: { addEventListener() {} } };
  vm.runInNewContext(read("easyread/web/js/library/cat-tree.js"), sandbox);
  vm.runInNewContext(read("easyread/web/js/library/batch.js"), sandbox);

  PR.renderBatch(ITEMS);
  // 低频操作不占批量栏的位置，只在右键菜单里
  assert.doesNotMatch(bar.innerHTML, /data-b="pdf"/);

  const row = { dataset: { id: "170603762001" } };
  listListeners.get("contextmenu")({
    clientX: 100,
    clientY: 120,
    preventDefault() {},
    stopPropagation() {},
    target: { closest: (s) => (s === ".row" ? row : null) },
  });
  const menuEntry = ctxMenu.find((it) => it && it.label === "生成中文 PDF…");
  assert.ok(menuEntry, "batch context menu includes Generate Chinese PDF…");
  menuEntry.fn();
  assert.equal(opened.length, 1);
  assert.deepEqual(plain(opened[0].map((i) => i.id)), ["170603762001", "web889900112"]);
});

test("dialog disables Start without folder, saves chosen folder, starts single PDF and refreshes detail", async () => {
  const env = setupDialog({ selected: "170603762001", pickedDir: "/path/to/zh-pdf" });
  env.PR.yanmoPdfExport.open([ITEMS[0]]);

  assert.equal(env.appended.length, 1);
  const box = env.appended[0];
  assert.match(box.html, /生成中文 PDF/);
  assert.match(box.html, /保留原排版，另存为 原文件名-zh\.pdf。会额外消耗翻译额度。/);
  assert.doesNotMatch(box.html, /ype-batch/, "single paper omits batch count line");
  assert.equal(box.btns.start.disabled, true, "Start disabled when output directory is unset");

  // 选文件夹后保存并启用“开始”
  box.fireClick(box.btns.pick);
  await env.flush();
  assert.equal(env.pickCalls.length, 1);
  assert.equal(box.dirInput.value, "/path/to/zh-pdf");
  assert.equal(env.PR.ls.get("easyread-pdf-output-dir", ""), "/path/to/zh-pdf");
  assert.equal(box.btns.start.disabled, false);
  assert.equal(box.btns.start.focused, true);

  // 点击“开始”
  box.fireClick(box.btns.start);
  await env.flush();
  assert.deepEqual(plain(env.startCalls), [{ id: "170603762001", model: "", dir: "/path/to/zh-pdf" }]);
  assert.equal(box.removed, true);
  assert.deepEqual(plain(env.toasts), ["已开始生成中文 PDF"]);
  assert.deepEqual(plain(env.showCalls), [{ id: "170603762001", refresh: true }]);

  // 详情栏显示别的论文时不调 show
  const otherEnv = setupDialog({ savedDir: "/path/to/zh-pdf", selected: "201011929001" });
  otherEnv.PR.yanmoPdfExport.open([ITEMS[0]]);
  const box2 = otherEnv.appended[0];
  assert.equal(box2.btns.start.disabled, false);
  assert.equal(box2.btns.start.focused, true);
  box2.fireClick(box2.btns.start);
  await otherEnv.flush();
  assert.equal(otherEnv.showCalls.length, 0);
});

test("batch dialog skips web articles, notes count in body, starts each PDF, and toasts count", async () => {
  const env = setupDialog({ savedDir: "/path/to/zh-pdf" });
  env.PR.yanmoPdfExport.open(ITEMS);

  assert.equal(env.appended.length, 1);
  const box = env.appended[0];
  assert.match(box.html, /共 2 篇/);
  assert.match(box.html, /另有 1 篇网页文章不能生成，已跳过/);
  assert.equal(box.btns.start.disabled, false);

  box.fireClick(box.btns.start);
  await env.flush();
  assert.deepEqual(plain(env.startCalls), [
    { id: "170603762001", model: "", dir: "/path/to/zh-pdf" },
    { id: "201011929001", model: "", dir: "/path/to/zh-pdf" },
  ]);
  assert.equal(box.removed, true);
  assert.deepEqual(plain(env.toasts), ["已开始生成 2 篇中文 PDF"]);
  assert.equal(env.showCalls.length, 0);

  // 全是网页文章：直接提示不弹框
  const webOnly = setupDialog({ savedDir: "/path/to/zh-pdf" });
  webOnly.PR.yanmoPdfExport.open([ITEMS[2]]);
  assert.equal(webOnly.appended.length, 0);
  assert.deepEqual(plain(webOnly.toasts), ["选中的都是网页文章，不能生成中文 PDF"]);
});

test("import.js works without #impPdfExport or #impPdfDirectory in DOM", async () => {
  const apiCalls = [];
  const events = {};
  const classes = new Set();
  const dialogBox = { innerHTML: "" };
  const makeEl = (extra = {}) => ({
    value: "", checked: false, hidden: false, disabled: false, textContent: "", innerHTML: "",
    dataset: {}, options: [], selectedIndex: 0,
    classList: makeClassList(),
    addEventListener() {},
    focus() {},
    ...extra,
  });
  const nodes = {
    "#importBtn": makeEl(),
    "#fileInput": makeEl({ files: [] }),
    "#dropOverlay": makeEl(),
    "#arxivRef": makeEl({ value: "2411.00640" }),
    "#arxivGo": makeEl(),
    "#impErr": makeEl({ hidden: true }),
    "#impSummary": makeEl(),
    "#impMore": makeEl({ hidden: true }),
    "#impTarget": makeEl({ value: "zh" }),
    "#enTargetHint": makeEl({ hidden: true }),
    "#originalModelHint": makeEl({ hidden: true }),
    "#scopeRow": makeEl(),
    "#modelRow": makeEl(),
    "#impModel": makeEl({ value: "", insertAdjacentHTML() {} }),
    "#impKind": makeEl({ value: "auto" }),
    "#impExtra": makeEl({ hidden: false }),
    ".first-n": makeEl({ hidden: true }),
  };
  const afterBtns = ["translate", "read", "none"].map((k) => makeEl({ dataset: { after: k } }));
  const dlg = {
    querySelector: (sel) => (sel === ".dialog" ? dialogBox : nodes[sel] || null),
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    addEventListener: (name, fn) => { (events[name] ||= []).push(fn); },
  };
  const PR = {
    $: (sel) => (sel === "#importDlg" ? dlg : nodes[sel] || null),
    $$: (sel) => (sel === "[data-after]" ? afterBtns : []),
    t,
    esc,
    icon: () => "",
    opt: () => "",
    TARGETS: [["zh", "简体中文"]],
    lang: "zh",
    target: "zh",
    targetName: () => "中文",
    ls: { get: (_k, d) => d, set() {} },
    lib: { engine: "agy", engineLabel: "Claude Sonnet", async load() {}, select() {}, openReader() {} },
    translationExtraHtml: () => "",
    pdfExport: { optionHtml: () => { throw new Error("should not call optionHtml"); }, prepare: async () => true, start: async () => {} },
    toast: () => {},
    api: async (url, req) => {
      apiCalls.push({ url, req });
      if (url === "/api/chat/models") return { translate: "m1", models: [{ id: "m1", label: "Claude Sonnet", source: "API", ready: true }] };
      return { id: "241100640001", new: true };
    },
  };

  vm.runInNewContext(read("easyread/web/js/library/import.js"), {
    window: { PR, addEventListener() {} },
    document: { addEventListener() {} },
    setTimeout: () => 0,
  });

  PR.openImport();
  // 点击“先不处理”：没有 #impPdfExport 时不能抛错
  for (const fn of events.click || []) fn({ target: { closest: (q) => (q === "[data-after]" ? afterBtns[2] : null) } });
  assert.equal(nodes["#modelRow"].classList.contains("dim"), true);

  // 点击导入：不抛错，pdf_export 为 false
  for (const fn of events.click || []) fn({ target: { closest: (q) => (q === "#arxivGo" ? nodes["#arxivGo"] : null) } });
  for (let i = 0; i < 12; i++) await Promise.resolve();
  const post = apiCalls.find((c) => c.url === "/api/import-url");
  assert.ok(post);
  assert.equal(post.req.body.pdf_export, false);
  assert.equal(post.req.body.pdf_output_dir, "");
});

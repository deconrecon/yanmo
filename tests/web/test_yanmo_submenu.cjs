// 研墨：通用下拉菜单 PR.menu 的悬停二级菜单（util.js）及调用方（detail.js、sidebar.js、batch.js）。
// node --test tests/web/test_submenu.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const ROOT = path.join(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const plain = (x) => JSON.parse(JSON.stringify(x));
const unesc = (s) => String(s || "")
  .replace(/&quot;/g, '"')
  .replace(/&gt;/g, ">")
  .replace(/&lt;/g, "<")
  .replace(/&amp;/g, "&");

function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const tasks = new Map();
  return {
    setTimeout(fn, ms = 0) {
      const id = nextId++;
      tasks.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
    advance(ms) {
      now += ms;
      while (true) {
        let pick = null;
        for (const [id, t] of tasks.entries()) {
          if (t.at <= now && (!pick || t.at < pick.at)) pick = { id, ...t };
        }
        if (!pick) break;
        tasks.delete(pick.id);
        pick.fn();
      }
    },
    pendingCount() { return tasks.size; },
  };
}

function makeEl(tag, opts = {}) {
  const classes = new Set();
  const attrs = {};
  const listeners = {};
  let html = "";
  const el = {
    tagName: tag.toUpperCase(),
    id: "",
    style: {},
    dataset: {},
    disabled: false,
    scrollTop: 0,
    isConnected: true,
    parent: null,
    children: [],
    offsetWidth: opts.width || 200,
    _customHeight: opts.height || null,
    get offsetHeight() {
      if (this._customHeight != null) return this._customHeight;
      const items = this.children.filter((c) => c.tagName === "BUTTON");
      const hrs = this.children.filter((c) => c.tagName === "HR");
      return items.length ? 10 + items.length * 32 + hrs.length * 11 : 40;
    },
    get className() { return [...classes].join(" "); },
    set className(v) {
      classes.clear();
      String(v || "").split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
    },
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
      toggle: (c, f) => {
        const on = f === undefined ? !classes.has(c) : !!f;
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
    },
    setAttribute(k, v) {
      const sv = String(v);
      attrs[k] = sv;
      if (k === "id") el.id = sv;
      else if (k === "class") el.className = sv;
      else if (k === "disabled") el.disabled = true;
      else if (k.startsWith("data-")) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        el.dataset[key] = sv;
      }
    },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    dispatch(type, ev = {}) {
      const event = { target: el, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of (listeners[type] || []).slice()) fn(event);
      return event;
    },
    appendChild(child) {
      child.parent = el;
      el.children.push(child);
      return child;
    },
    contains(other) {
      for (let cur = other; cur; cur = cur.parent) if (cur === el) return true;
      return false;
    },
    matches(sel) {
      for (const part of sel.split(",")) {
        const s = part.trim();
        if (!s) continue;
        if (s === "#ctxmenu" && el.id === "ctxmenu") return true;
        if (s === "#ctxmenu.open" && el.id === "ctxmenu" && classes.has("open")) return true;
        if (s === ".menu-sub" && classes.has("menu-sub")) return true;
        if (s === ".menu" && classes.has("menu")) return true;
        if (s === "[data-i]" && "i" in el.dataset) return true;
      }
      return false;
    },
    closest(sel) {
      for (let cur = el; cur; cur = cur.parent) {
        if (cur.matches && cur.matches(sel)) return cur;
      }
      return null;
    },
    getBoundingClientRect() {
      if (el.tagName === "BUTTON" && el.parent) {
        const pr = el.parent.getBoundingClientRect();
        const idx = el.parent.children.filter((c) => c.tagName === "BUTTON").indexOf(el);
        const top = pr.top + 5 + Math.max(0, idx) * 32;
        return { left: pr.left + 5, right: pr.right - 5, top, bottom: top + 32, width: pr.width - 10, height: 32 };
      }
      const left = parseFloat(el.style.left) || 0;
      const top = parseFloat(el.style.top) || 0;
      const w = el.offsetWidth;
      const maxH = parseFloat(el.style.maxHeight);
      const h = Number.isFinite(maxH) ? Math.min(el.offsetHeight, maxH) : el.offsetHeight;
      return { left, top, right: left + w, bottom: top + h, width: w, height: h };
    },
    get innerHTML() { return html; },
    set innerHTML(v) {
      html = String(v);
      el.children = [];
      const tokenRe = /<hr>|<button([^>]*)>([\s\S]*?)<\/button>/g;
      let m;
      while ((m = tokenRe.exec(html))) {
        if (m[0] === "<hr>") {
          el.appendChild(makeEl("hr"));
          continue;
        }
        const attrStr = m[1], inner = m[2];
        const btn = makeEl("button");
        btn._rawInner = inner;
        if (/\sdisabled(?=\s|$)/.test(attrStr)) btn.disabled = true;
        const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
        let am;
        while ((am = attrRe.exec(attrStr))) btn.setAttribute(am[1], unesc(am[2]));
        const spanMatch = inner.match(/<span>([\s\S]*?)<\/span>/);
        btn.label = spanMatch ? unesc(spanMatch[1]) : "";
        el.appendChild(btn);
      }
    },
    buttons() { return el.children.filter((c) => c.tagName === "BUTTON"); },
    hrs() { return el.children.filter((c) => c.tagName === "HR"); },
  };
  return el;
}

function loadUtil({ innerWidth = 1000, innerHeight = 700 } = {}) {
  const clock = createFakeClock();
  const body = makeEl("body");
  const docListeners = {};

  function findAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.children || []) {
        if (c.matches && c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(body);
    return out;
  }

  const document = {
    body,
    documentElement: { dataset: {} },
    createElement: (tag) => makeEl(tag),
    querySelector: (sel) => findAll(sel)[0] || null,
    querySelectorAll: (sel) => findAll(sel),
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
  };
  const PR = {
    lang: "zh",
    target: "zh",
    t: (s, v) => (v ? String(s).replace(/\{(\w+)\}/g, (_, k) => (k in v ? v[k] : "{" + k + "}")) : String(s)),
  };
  const win = {
    PR,
    innerWidth,
    innerHeight,
    addEventListener() {},
  };
  const sandbox = {
    window: win,
    PR,
    document,
    location: { protocol: "http:" },
    localStorage: {},
    innerWidth,
    innerHeight,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    matchMedia: () => ({ matches: false }),
    Array, Object, String, Number, Math, Date, JSON, Error,
  };
  vm.runInNewContext(read("easyread/web/js/common/util.js"), sandbox);

  const rootMenu = () => document.querySelector("#ctxmenu");
  const subMenus = () => document.querySelectorAll(".menu-sub");
  const openSubs = () => subMenus().filter((el) => el.classList.contains("open"));
  const fireDoc = (type, ev = {}) => {
    let prevented = false;
    const e = { target: body, preventDefault() { prevented = true; }, ...ev };
    for (const fn of (docListeners[type] || []).slice()) fn(e);
    return { prevented };
  };

  return { PR, body, clock, rootMenu, subMenus, openSubs, fireDoc };
}

test("submenu item renders aria-haspopup and arrow, opens on hover with right content, and skips disabled groups", () => {
  const env = loadUtil();
  env.PR.menu({ x: 100, y: 80 }, [
    { label: "打开阅读", icon: "book", kbd: "Enter", fn() {} },
    {
      label: "加入分类…",
      icon: "folder",
      items: [
        { label: "NLP", icon: "folder", kbd: "✓", fn() {} },
        "-",
        { label: "新建分类…", icon: "plus", fn() {} },
      ],
    },
    { label: "移到…", icon: "folder", disabled: true, items: [] },
  ]);

  const root = env.rootMenu();
  assert.ok(root.classList.contains("open"));
  const [openBtn, catBtn, disBtn] = root.buttons();

  assert.equal(openBtn.getAttribute("aria-haspopup"), null);
  assert.match(openBtn._rawInner, /class="kbd">Enter<\/span>/);
  assert.equal(catBtn.getAttribute("aria-haspopup"), "menu");
  assert.equal(catBtn.getAttribute("aria-expanded"), "false");
  assert.match(catBtn._rawInner, /class="menu-arrow"[^>]*>›<\/span>/);
  assert.equal(disBtn.disabled, true);
  assert.equal(disBtn.getAttribute("aria-haspopup"), "menu");

  // 悬停禁用项不弹二级菜单
  root.dispatch("mouseover", { target: disBtn });
  assert.equal(env.openSubs().length, 0);

  // 悬停带 items 的项立即展开二级菜单，高亮父项并标记 aria-expanded="true"
  root.dispatch("mouseover", { target: catBtn });
  assert.equal(env.openSubs().length, 1);
  assert.equal(catBtn.getAttribute("aria-expanded"), "true");
  assert.equal(catBtn.classList.contains("kb-on"), true);

  const sub = env.openSubs()[0];
  assert.deepEqual(sub.buttons().map((b) => b.label), ["NLP", "新建分类…"]);
  assert.equal(sub.hrs().length, 1);
  assert.match(sub.buttons()[0]._rawInner, /class="kbd">✓<\/span>/);
});

test("clicking submenu leaf runs fn and closes all levels; clicking separator or parent trigger keeps menu open", () => {
  const env = loadUtil();
  const calls = [];
  env.PR.menu({ x: 100, y: 80 }, [
    {
      label: "加入分类…",
      fn: () => calls.push("parent-should-not-run"),
      items: [
        { label: "视觉", fn: () => calls.push("vision") },
        "-",
        { label: "语言", fn: () => calls.push("nlp") },
      ],
    },
  ]);

  const root = env.rootMenu();
  const [catBtn] = root.buttons();

  // 触控或鼠标点击父项：展开二级菜单，不关菜单，也不调用父项 fn
  root.dispatch("click", { target: catBtn });
  assert.equal(root.classList.contains("open"), true);
  assert.equal(env.openSubs().length, 1);
  assert.deepEqual(calls, []);

  // 紧跟着再点一次（模拟触控 mouseover 后跟 click）：不收起二级菜单（不是开关）
  root.dispatch("click", { target: catBtn });
  assert.equal(root.classList.contains("open"), true);
  assert.equal(env.openSubs().length, 1);

  // 点二级菜单里的分隔线或空白处：不关菜单
  const sub = env.openSubs()[0];
  sub.dispatch("click", { target: sub.hrs()[0] });
  sub.dispatch("click", { target: sub });
  assert.equal(root.classList.contains("open"), true);
  assert.equal(env.openSubs().length, 1);

  // 点二级菜单项：执行 fn 并关闭两级菜单，恢复父项状态
  sub.dispatch("click", { target: sub.buttons()[1] });
  assert.deepEqual(calls, ["nlp"]);
  assert.equal(root.classList.contains("open"), false);
  assert.equal(env.openSubs().length, 0);
  assert.equal(catBtn.classList.contains("kb-on"), false);
  assert.equal(catBtn.getAttribute("aria-expanded"), "false");
});

test("hover switch delays ~200ms and cancels if pointer enters submenu, protecting diagonal movement", () => {
  const env = loadUtil();
  env.PR.menu({ x: 100, y: 80 }, [
    { label: "加入分类…", items: [{ label: "NLP", fn() {} }] },
    { label: "加星标", fn() {} },
    { label: "更多", items: [{ label: "翻译记录", fn() {} }] },
  ]);

  const root = env.rootMenu();
  const [catBtn, starBtn, moreBtn] = root.buttons();

  root.dispatch("mouseover", { target: catBtn });
  const sub = env.openSubs()[0];
  assert.deepEqual(sub.buttons().map((b) => b.label), ["NLP"]);

  // 移到别的项：150ms 内不收起
  root.dispatch("mouseover", { target: starBtn });
  env.clock.advance(150);
  assert.equal(env.openSubs().length, 1, "still open before 200ms");

  // 期间鼠标进了二级菜单：取消收起，过 300ms 仍保持打开
  sub.dispatch("mouseover", { target: sub.buttons()[0] });
  env.clock.advance(300);
  assert.equal(env.openSubs().length, 1, "entering submenu cancels close timer");
  assert.equal(catBtn.classList.contains("kb-on"), true);

  // 移到另一个普通项并停留 200ms：二级菜单收起
  root.dispatch("mouseover", { target: starBtn });
  env.clock.advance(200);
  assert.equal(env.openSubs().length, 0);
  assert.equal(catBtn.classList.contains("kb-on"), false);
  assert.equal(catBtn.getAttribute("aria-expanded"), "false");

  // 打开第一个二级菜单后移到另一个二级菜单项：200ms 后切换过去
  root.dispatch("mouseover", { target: catBtn });
  assert.deepEqual(env.openSubs()[0].buttons().map((b) => b.label), ["NLP"]);
  root.dispatch("mouseover", { target: moreBtn });
  env.clock.advance(100);
  assert.deepEqual(env.openSubs()[0].buttons().map((b) => b.label), ["NLP"]);
  env.clock.advance(100);
  assert.deepEqual(env.openSubs()[0].buttons().map((b) => b.label), ["翻译记录"]);
  assert.equal(catBtn.classList.contains("kb-on"), false);
  assert.equal(moreBtn.classList.contains("kb-on"), true);
  assert.equal(moreBtn.getAttribute("aria-expanded"), "true");
});

test("Esc closes submenu first then root menu; outside mousedown closes both while submenu mousedown keeps open", () => {
  const env = loadUtil();
  env.PR.menu({ x: 100, y: 80 }, [
    { label: "加入分类…", items: [{ label: "NLP", fn() {} }] },
  ]);

  const root = env.rootMenu();
  const [catBtn] = root.buttons();
  root.dispatch("mouseover", { target: catBtn });
  const sub = env.openSubs()[0];

  // mousedown 在二级菜单里：不关菜单
  env.fireDoc("mousedown", { target: sub.buttons()[0] });
  assert.equal(root.classList.contains("open"), true);
  assert.equal(env.openSubs().length, 1);

  // 第一次 Esc：只收二级菜单
  const esc1 = env.fireDoc("keydown", { key: "Escape" });
  assert.equal(esc1.prevented, true);
  assert.equal(env.openSubs().length, 0);
  assert.equal(root.classList.contains("open"), true);
  assert.equal(catBtn.getAttribute("aria-expanded"), "false");

  // 第二次 Esc：关掉主菜单
  const esc2 = env.fireDoc("keydown", { key: "Escape" });
  assert.equal(esc2.prevented, true);
  assert.equal(root.classList.contains("open"), false);

  // 点菜单外面：两级一起关
  env.PR.menu({ x: 100, y: 80 }, [
    { label: "加入分类…", items: [{ label: "NLP", fn() {} }] },
  ]);
  root.dispatch("mouseover", { target: root.buttons()[0] });
  assert.equal(env.openSubs().length, 1);
  env.fireDoc("mousedown", { target: makeEl("div") });
  assert.equal(root.classList.contains("open"), false);
  assert.equal(env.openSubs().length, 0);
});

test("submenu flips to left when right overflows and caps maxHeight to innerHeight - 16 when tall", () => {
  const env = loadUtil({ innerWidth: 600, innerHeight: 400 });
  const manyCats = Array.from({ length: 30 }, (_, i) => ({ label: "分类 " + (i + 1), fn() {} }));

  // 靠右打开主菜单（x=450, w=200 -> clamped left=392, right=592），二级菜单右边放不下应翻到左边
  env.PR.menu({ x: 450, y: 120 }, [{ label: "加入分类…", items: manyCats }]);
  const root = env.rootMenu();
  root.dispatch("mouseover", { target: root.buttons()[0] });
  const sub = env.openSubs()[0];

  const pr = root.getBoundingClientRect();
  const left = parseFloat(sub.style.left);
  const top = parseFloat(sub.style.top);
  assert.ok(left + sub.offsetWidth <= pr.left, `submenu (${left}+${sub.offsetWidth}) flips left of main (${pr.left})`);
  assert.ok(left >= 8, "stays at least 8px from left edge");
  assert.equal(sub.style.maxHeight, "384px", "maxHeight = innerHeight(400) - 16");
  assert.equal(top, 8, "tall submenu aligns within 8px top/bottom viewport margin");
});

test("supports 3-level nesting for detail.js More -> Export and closes deepest level on Esc", () => {
  const env = loadUtil({ innerWidth: 1200, innerHeight: 800 });
  const ran = [];
  env.PR.menu({ x: 100, y: 80 }, [
    {
      label: "更多",
      items: [
        { label: "打开原 PDF", fn() {} },
        { label: "导出", items: [{ label: "复制 BibTeX", fn: () => ran.push("bibtex") }] },
      ],
    },
  ]);

  const root = env.rootMenu();
  root.dispatch("mouseover", { target: root.buttons()[0] });
  assert.equal(env.openSubs().length, 1);

  const lv1 = env.openSubs()[0];
  lv1.dispatch("mouseover", { target: lv1.buttons()[1] });
  assert.equal(env.openSubs().length, 2);

  // Esc 先收最深一层（导出），保留“更多”
  env.fireDoc("keydown", { key: "Escape" });
  assert.equal(env.openSubs().length, 1);
  assert.equal(lv1.classList.contains("open"), true);

  // 再展开“导出”并点击其中的项，全部三层一起关闭
  lv1.dispatch("mouseover", { target: lv1.buttons()[1] });
  const lv2 = env.openSubs()[1];
  lv2.dispatch("click", { target: lv2.buttons()[0] });
  assert.deepEqual(ran, ["bibtex"]);
  assert.equal(root.classList.contains("open"), false);
  assert.equal(env.openSubs().length, 0);
});

test("sidebar.js move menu and batch.js context menu pass nested items arrays to PR.menu", () => {
  const t = (s, v = {}) => String(s).replace(/\{(\w+)\}/g, (_, k) => (k in v ? v[k] : "{" + k + "}"));
  const esc = (s) => String(s == null ? "" : s);

  // sidebar.js：“移到…”产出 items 数组；顶层无其他目标时禁用
  let sideMenu = null;
  const moved = [];
  const sideListeners = new Map();
  const sidePR = {
    t, esc, icon: () => "", foldSlot: () => "", sideTreeHtml: () => "",
    el: () => ({ addEventListener() {} }),
    ls: { get: (_, d) => d, set() {} },
    menu: (_w, items) => { sideMenu = items; },
    $: (sel) => (sel === "#side"
      ? { innerHTML: "", classList: { add() {}, remove() {} }, contains: () => false, addEventListener: (k, f) => sideListeners.set(k, f) }
      : { style: { setProperty() {} }, appendChild() {} }),
    $$: () => [],
    lib: {
      items: [], view: "all", tag: null,
      side: { pinned: [], hidden: [], cats: ["ML", "ML/LLM", "Systems"] },
      isPinned: () => false,
      cats: () => ["ML", "ML/LLM", "Systems"],
      inCat: () => false,
      byId: () => null,
      render() {},
      moveCatTo: (c, to) => moved.push([c, to]),
    },
  };
  const sideCtx = { window: { PR: sidePR }, PR: sidePR, document: { addEventListener() {}, activeElement: null, body: { classList: { add() {}, remove() {} } } } };
  vm.runInNewContext(read("easyread/web/js/library/cat-tree.js"), sideCtx);
  vm.runInNewContext(read("easyread/web/js/library/sidebar.js"), sideCtx);

  sideListeners.get("contextmenu")({
    clientX: 50, clientY: 60, preventDefault() {},
    target: { closest: () => ({ dataset: { cat: "ML/LLM" } }) },
  });
  const moveEntry = sideMenu.find((it) => it && it.label === "移到…");
  assert.ok(moveEntry && Array.isArray(moveEntry.items), "sidebar move entry uses items");
  assert.equal(moveEntry.fn, undefined);
  assert.equal(moveEntry.disabled, false);
  assert.deepEqual(plain(moveEntry.items.map((x) => (x === "-" ? "-" : x.label))), ["移到最外层", "-", "Systems"]);
  moveEntry.items[2].fn();
  assert.deepEqual(moved, [["ML/LLM", "Systems"]]);

  // batch.js 右键菜单：“加入分类…”和“切换状态…”使用 items 数组
  let batchMenu = null;
  const listListeners = new Map();
  const papers = [{ id: "p1", tags: ["ML"], status: "unread" }, { id: "p2", tags: [], status: "reading" }];
  const batchPR = {
    t, esc, icon: () => "", toast() {},
    menu: (_w, items) => { batchMenu = items; },
    $: (sel) => ({
      ".list-head": { classList: { toggle() {} } },
      "#batchBar": { innerHTML: "", addEventListener() {} },
      "#pickBtn": { innerHTML: "", title: "", disabled: false },
      "#list": { classList: { toggle() {} }, addEventListener: (k, f) => listListeners.set(k, f) },
    })[sel] || null,
    $$: () => [],
    lib: {
      items: papers, picked: new Set(["p1", "p2"]), picking: true, view: "all", tag: null,
      byId: (id) => papers.find((p) => p.id === id),
      filtered: () => papers,
      cats: () => ["ML", "Systems"],
      modelBusy: () => false,
      render() {}, select() {},
    },
  };
  const batchCtx = { window: { PR: batchPR }, PR: batchPR, document: { addEventListener() {} } };
  vm.runInNewContext(read("easyread/web/js/library/cat-tree.js"), batchCtx);
  vm.runInNewContext(read("easyread/web/js/library/batch.js"), batchCtx);

  listListeners.get("contextmenu")({
    clientX: 40, clientY: 50, preventDefault() {}, stopPropagation() {},
    target: { closest: (s) => (s === ".row" ? { dataset: { id: "p1" } } : null) },
  });
  const batchCat = batchMenu.find((it) => it && it.label === "加入分类…");
  const batchStatus = batchMenu.find((it) => it && it.label === "切换状态…");
  assert.ok(batchCat && Array.isArray(batchCat.items) && !batchCat.fn, "batch cat uses items");
  assert.ok(batchStatus && Array.isArray(batchStatus.items) && !batchStatus.fn, "batch status uses items");
  assert.ok(batchCat.items.some((it) => it && it.label === "ML"));
  assert.deepEqual(plain(batchStatus.items.map((it) => it.label)), ["在读", "未读", "已读"]);
});

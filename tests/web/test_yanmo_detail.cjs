// 研墨：文献库详情栏（分类芯片与多选选择器、去掉标签行“按相似论文归类”按钮、元数据占位、仅本地按需显示、状态换行样式）
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const root = path.join(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const t = (s, v = {}) => s.replace(/\{(\w+)\}/g, (_, k) => (k in v ? v[k] : "{" + k + "}"));
const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function makeClassList(initial = "") {
  const set = new Set(String(initial).split(/\s+/).filter(Boolean));
  return {
    add: (...cs) => cs.forEach((c) => set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    contains: (c) => set.has(c),
    toggle: (c, f) => (f === undefined ? (set.has(c) ? set.delete(c) : set.add(c)) : f ? set.add(c) : set.delete(c)),
  };
}

function makeEl(tag, className = "") {
  const attrs = {};
  const listeners = {};
  const el = {
    tagName: tag.toUpperCase(),
    id: "",
    className,
    classList: makeClassList(className),
    hidden: false,
    style: {},
    dataset: {},
    value: "",
    scrollTop: 0,
    isConnected: true,
    focused: false,
    children: [],
    parent: null,
    _html: "",
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    focus() { el.focused = true; },
    getClientRects() { return [{ left: 40, top: 100, right: 120, bottom: 124, width: 80, height: 24 }]; },
    getBoundingClientRect() { return { left: 40, top: 100, right: 120, bottom: 124, width: 80, height: 24 }; },
    addEventListener(type, fn, opts) {
      (listeners[type] = listeners[type] || []).push(fn);
      opts?.signal?.addEventListener("abort", () => {
        listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
      });
    },
    dispatch(type, e = {}) {
      const ev = { target: el, preventDefault() {}, stopPropagation() {}, ...e };
      (listeners[type] || []).slice().forEach((fn) => fn(ev));
      return ev;
    },
    click() {
      if (el.parent) el.parent.dispatch("click", { target: el });
      else el.dispatch("click", { target: el });
    },
    contains(other) {
      for (let cur = other; cur; cur = cur.parent) if (cur === el) return true;
      return false;
    },
    closest(sel) {
      const want = sel.replace(/^\./, "");
      for (let cur = el; cur; cur = cur.parent) {
        if (sel.startsWith(".") && cur.classList.contains(want)) return cur;
        if (sel === "[data-d]" && "d" in cur.dataset) return cur;
        if (sel.startsWith("[data-d=") && cur.dataset.d === sel.slice(9, -2)) return cur;
      }
      return null;
    },
    appendChild(child) { child.parent = el; el.children.push(child); return child; },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const want = sel.replace(/^\./, "");
      const out = [];
      const walk = (n) => n.children.forEach((c) => {
        if (sel.startsWith(".") && c.classList.contains(want)) out.push(c);
        walk(c);
      });
      walk(el);
      return out;
    },
    get innerHTML() { return el._html; },
    set innerHTML(html) {
      el._html = String(html);
      el.children = [];
      if (html.includes("ycp-search")) {
        const input = makeEl("input", "input ycp-search");
        const list = makeEl("div", "menu-list ycp-list");
        el.appendChild(input);
        el.appendChild(list);
      } else if (el.classList.contains("ycp-list")) {
        const re = /<button[^>]*class="([^"]*ycp-item[^"]*)"[^>]*>/g;
        let m;
        while ((m = re.exec(html))) {
          const btn = makeEl("button", m[1]);
          const cat = m[0].match(/data-cat="([^"]*)"/);
          const create = m[0].match(/data-create="([^"]*)"/);
          const sel = m[0].match(/aria-selected="([^"]*)"/);
          if (cat) btn.dataset.cat = cat[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&");
          if (create) btn.dataset.create = create[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&");
          if (sel) btn.setAttribute("aria-selected", sel[1]);
          el.appendChild(btn);
        }
      }
    },
  };
  return el;
}

function setup({ items, cats, localStatus = { categories: [], papers: [], model: "" }, loadDetail = false }) {
  const body = makeEl("body");
  const detailBox = makeEl("aside", "detail");
  detailBox.id = "detail";
  const anchorBtn = makeEl("button", "catchip add");
  anchorBtn.dataset.d = "newcat";
  const docListeners = {};
  const winListeners = {};
  const toggles = [];
  const added = [];
  const menus = [];
  let allCats = cats.slice();

  const document = {
    body,
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    addEventListener(type, fn, opts) {
      (docListeners[type] = docListeners[type] || []).push(fn);
      opts?.signal?.addEventListener("abort", () => {
        docListeners[type] = (docListeners[type] || []).filter((f) => f !== fn);
      });
    },
    dispatch(type, e = {}) {
      const ev = { target: body, preventDefault() {}, stopPropagation() {}, ...e };
      (docListeners[type] || []).slice().forEach((fn) => fn(ev));
    },
  };

  const PR = {
    t, esc,
    icon: (n) => "[" + n + "]",
    toast: () => {},
    api: async () => localStatus,
    relTime: () => "刚刚",
    usageShort: () => "",
    usageCard: () => "",
    targetName: () => "中文",
    titles: (i) => ({ main: i.title_zh || i.title_en || "" }),
    $: (sel) => {
      if (sel === "#detail") return detailBox;
      if (sel === '#detail [data-d="newcat"]') return anchorBtn;
      return null;
    },
    menu: (where, list) => { menus.push({ where, list }); },
  };
  PR.lib = {
    items,
    selected: items[0]?.id || null,
    engine: "claude",
    loadStatus: "ready",
    side: { pinned: [] },
    byId: (id) => items.find((i) => i.id === id),
    cats: () => PR.catTree.ordered(allCats),
    catMenuItems: () => [],
    render: () => { PR.renderDetail?.(); },
    load: () => {},
    toggleInCat: (id, cat) => {
      toggles.push([id, cat]);
      const it = PR.lib.byId(id);
      if (!it) return;
      it.tags = (it.tags || []).includes(cat) ? it.tags.filter((x) => x !== cat) : (it.tags || []).concat(cat);
      PR.lib.render();
    },
    addCat: (name, id) => {
      added.push([name, id]);
      if (!allCats.includes(name)) allCats.push(name);
      const it = PR.lib.byId(id);
      if (it && !(it.tags || []).includes(name)) it.tags = (it.tags || []).concat(name);
      PR.lib.render();
    },
  };

  const window = {
    PR,
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener(type, fn, opts) {
      (winListeners[type] = winListeners[type] || []).push(fn);
      opts?.signal?.addEventListener("abort", () => {
        winListeners[type] = (winListeners[type] || []).filter((f) => f !== fn);
      });
    },
  };
  const ctx = { window, document, AbortController };
  vm.runInNewContext(read("easyread/web/js/library/cat-tree.js"), ctx);
  vm.runInNewContext(read("easyread/web/js/library/yanmo-detail-cats.js"), ctx);
  if (loadDetail) {
    vm.runInNewContext(read("easyread/web/js/library/detail.js"), ctx);
    vm.runInNewContext(read("easyread/web/js/library/yanmo-local.js"), ctx);
    PR.lib.localOnly = localStatus;
  }
  return { PR, L: PR.lib, body, detailBox, anchorBtn, document, toggles, added, menus };
}

test("detailCatRows filters categories, shows full path when searching, and offers create when absent", () => {
  const items = [{ id: "p1", tags: ["LAB/器件"] }];
  const { L } = setup({ items, cats: ["LAB", "LAB/器件", "综述"] });

  const all = L.detailCatRows(items[0], "");
  assert.equal(all.create, "");
  assert.deepEqual(
    JSON.parse(JSON.stringify(all.rows.map((r) => [r.cat, r.text, r.depth, r.selected]))),
    [["LAB", "LAB", 0, false], ["LAB/器件", "器件", 1, true], ["综述", "综述", 0, false]]
  );

  const filtered = L.detailCatRows(items[0], "器件");
  assert.equal(filtered.rows.length, 1);
  assert.equal(filtered.rows[0].text, "LAB / 器件");
  assert.equal(filtered.rows[0].depth, 0);
  assert.equal(filtered.create, "器件");

  const exact = L.detailCatRows(items[0], "lab/器件");
  assert.equal(exact.create, "");
  assert.equal(exact.exact, "LAB/器件");

  const fresh = L.detailCatRows(items[0], " AI / Agent ");
  assert.equal(fresh.rows.length, 0);
  assert.equal(fresh.create, "AI/Agent");
});

test("detail category picker supports multi-select, Enter-to-create, Escape, and closing on paper switch", () => {
  const items = [{ id: "p1", tags: ["ML"] }, { id: "p2", tags: [] }];
  const { L, body, anchorBtn, toggles, added } = setup({ items, cats: ["ML", "NLP", "CV"] });

  L.openDetailCatPicker("p1", anchorBtn);
  const picker = body.children.find((c) => c.id === "detailCatPicker");
  assert.ok(picker && picker.classList.contains("open") && !picker.hidden);
  assert.equal(anchorBtn.getAttribute("aria-expanded"), "true");

  const list = picker.querySelector(".ycp-list");
  const input = picker.querySelector(".ycp-search");
  list.querySelectorAll(".ycp-item")[1].click(); // NLP
  list.querySelectorAll(".ycp-item")[2].click(); // CV
  assert.deepEqual(toggles, [["p1", "NLP"], ["p1", "CV"]]);
  assert.equal(picker.classList.contains("open"), true, "stays open for multi-select");

  input.value = "AI/Agent";
  input.dispatch("input");
  assert.match(list.innerHTML, /data-create="AI\/Agent"/);
  input.dispatch("keydown", { key: "Enter" });
  assert.deepEqual(added, [["AI/Agent", "p1"]]);
  assert.equal(input.value, "");
  assert.equal(items[0].tags.includes("AI/Agent"), true);

  input.dispatch("keydown", { key: "Escape" });
  assert.equal(picker.hidden, true);
  assert.equal(anchorBtn.getAttribute("aria-expanded"), "false");
  assert.equal(anchorBtn.focused, true);

  L.openDetailCatPicker("p1", anchorBtn);
  L.selected = "p2";
  L.syncDetailCatPicker();
  assert.equal(picker.hidden, true, "closes when switching to another paper");
});

test("detail pane renders newcat trigger to open picker, removes inline smart-category, adds empty metadata placeholders, and reveals local-only via More menu", () => {
  const items = [{ id: "p1", title_en: "Demo Paper", tags: ["ML"], authors: "", year: "", venue: "", url: "", doi: "", added: "2026-01-01T00:00:00Z" }];
  const { PR, L, body, detailBox, anchorBtn, menus } = setup({
    items,
    cats: ["ML", "NLP", "CV"],
    localStatus: { categories: [], papers: [], model: "" },
    loadDetail: true,
  });

  PR.renderDetail();
  assert.doesNotMatch(detailBox.innerHTML, /data-d="smart-category"/, "inline smart-category button removed");
  assert.match(detailBox.innerHTML, /data-cattoggle="ML"/);
  assert.doesNotMatch(detailBox.innerHTML, /data-cattoggle="NLP"|data-cattoggle="CV"/, "only paper's current categories are rendered as chips");
  assert.match(detailBox.innerHTML, /data-d="newcat"/);
  assert.doesNotMatch(detailBox.innerHTML, /local-only-row/, "local-only row hidden by default without local models");
  for (const field of ["authors", "year", "venue", "url", "doi"]) {
    assert.match(detailBox.innerHTML, new RegExp('data-meta="' + field + '"[^>]*data-ph="点击补充"'));
  }

  // 点击 data-d="newcat" 打开研墨的多选分类选择器
  detailBox.dispatch("click", { target: anchorBtn });
  const picker = body.children.find((c) => c.id === "detailCatPicker");
  assert.ok(picker && picker.classList.contains("open") && !picker.hidden, "clicking newcat opens category picker");
  L.closeDetailCatPicker();

  // 列表右键菜单不放“仅用本地模型…”，详情栏更多菜单才放
  PR.rowMenu("p1", { x: 10, y: 10 });
  const listMenu = menus[0].list;
  assert.equal(listMenu.some((x) => x.label === "仅用本地模型…"), false);

  // 列表右键菜单的“加入分类…”二级菜单保留“按相似论文归类”入口
  const filingMenu = listMenu.find((x) => x.label === "加入分类…");
  assert.ok(filingMenu && Array.isArray(filingMenu.items));
  assert.ok(filingMenu.items.some((x) => x.label === "按相似论文归类"));

  PR.rowMenu("p1", { closest: (sel) => (sel === "#detail" ? detailBox : null) });
  const detailMenu = menus[1].list;
  const reveal = detailMenu.find((x) => x.label === "仅用本地模型…");
  assert.ok(reveal, "detail More menu offers 仅用本地模型…");

  reveal.fn();
  assert.match(detailBox.innerHTML, /local-only-row/);
  assert.match(detailBox.innerHTML, /打开后，这篇的内容只发给本地模型/);

  PR.rowMenu("p1", { closest: (sel) => (sel === "#detail" ? detailBox : null) });
  assert.equal(menus[2].list.some((x) => x.label === "仅用本地模型…"), false);
});

test("library.css allows detail status segment wrapping and styles empty metadata placeholders for light and dark themes", () => {
  const css = read("easyread/web/css/library.css");
  assert.match(css, /\.detail \.seg\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.kv \[contenteditable\]\[data-ph\]:empty::before\s*\{[^}]*content:\s*attr\(data-ph\)[^}]*var\(--ink-3\)/);
  assert.match(css, /:root\[data-theme="dark"\] \.kv \[contenteditable\]\[data-ph\]:empty::before/);
});

// 研墨：网页排版（webpage.js）的样式注入与高度测量。node --test tests/web/test_webpage_layout.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const WEBPAGE = fs.readFileSync(path.join(__dirname, "../../easyread/web/js/reader/webpage.js"), "utf8");

function makeNode(tag, opts = {}) {
  const children = opts.children || [];
  const childNodes = [];
  if (opts.text != null) {
    childNodes.push({ nodeType: 3, nodeValue: opts.text, _rangeRect: opts.textRect || null, nextSibling: null });
  }
  for (const child of children) childNodes.push(child);
  for (let i = 0; i < childNodes.length; i++) {
    childNodes[i].nextSibling = childNodes[i + 1] || null;
  }
  const upper = tag.toUpperCase();
  const st = opts.style || {};
  const isSvg = upper === "SVG" || opts.svg;
  const defaultOffsetParent = isSvg
    ? undefined
    : (upper === "BODY" || st.position === "fixed" || st.display === "none" || st.display === "contents")
      ? null
      : {};
  const node = {
    nodeType: 1,
    tagName: upper,
    dataset: { ...(opts.dataset || {}) },
    hidden: !!opts.hidden,
    style: { ...(opts.inlineStyle || {}) },
    offsetParent: "offsetParent" in opts ? opts.offsetParent : defaultOffsetParent,
    children,
    firstElementChild: children[0] || null,
    firstChild: childNodes[0] || null,
    nextSibling: null,
    parentElement: null,
    textContent: opts.text != null ? opts.text : children.map((c) => c.textContent || "").join(""),
    _style: st,
    _rangeRect: opts.rangeRect || null,
    getBoundingClientRect() {
      return typeof opts.rect === "function" ? opts.rect() : (opts.rect || { width: 0, height: 0, bottom: 0 });
    },
  };
  for (const child of children) child.parentElement = node;
  return node;
}

function makeSnapshotDoc({ scrollHeight = 2000, scrollY = 0, scrollTop = 0, bodyChildren = [], headChildren = [] } = {}) {
  const head = {
    children: [...headChildren],
    append(...nodes) { this.children.push(...nodes); },
    querySelector(sel) {
      if (sel === "style[data-easyread-style]") {
        return this.children.find((el) => el.tagName === "STYLE" && "easyreadStyle" in el.dataset) || null;
      }
      return null;
    },
  };
  const body = makeNode("body", { children: bodyChildren });
  body.scrollTop = 0;

  function walkElements(root, filter) {
    const out = [];
    const accept = typeof filter === "function" ? filter : (filter && typeof filter.acceptNode === "function" ? filter.acceptNode : null);
    const visit = (el) => {
      for (const child of el.children || []) {
        const res = accept ? accept(child) : 1;
        if (res === 2) continue; // FILTER_REJECT：跳过元素及其整个子树
        if (res === 1) out.push(child);
        visit(child);
      }
    };
    visit(root);
    return out;
  }

  let styleCalls = 0;
  const contentDocument = {
    head,
    body,
    documentElement: { dataset: {}, scrollHeight, scrollTop, lang: "zh-CN" },
    createElement(tag) {
      return { tagName: tag.toUpperCase(), dataset: {}, style: {}, textContent: "" };
    },
    createRange() {
      let target = null;
      return {
        selectNodeContents(el) { target = el; },
        selectNode(node) { target = node; },
        getBoundingClientRect() {
          return (target && target._rangeRect) || { width: 0, height: 0, bottom: 0 };
        },
      };
    },
    createTreeWalker(root, _whatToShow, filter) {
      const list = walkElements(root, filter);
      let idx = 0;
      return { nextNode: () => (idx < list.length ? list[idx++] : null) };
    },
    querySelector(sel) {
      if (sel === "style[data-easyread-style]") return head.querySelector(sel);
      return null;
    },
    querySelectorAll() { return []; },
    getSelection() { return null; },
    addEventListener() {},
  };
  const contentWindow = {
    scrollY,
    getComputedStyle(el) {
      styleCalls++;
      return el._style || {};
    },
  };
  return {
    contentDocument,
    contentWindow,
    get styleCalls() { return styleCalls; },
    resetStyleCalls() { styleCalls = 0; },
  };
}

function loadWebpage(snapOpts) {
  const handlers = new Map();
  const resizeObservers = [];
  const snap = makeSnapshotDoc(snapOpts);
  const frameListeners = new Map();
  let frame = null;

  const PR = {
    pid: "web001",
    state: { paper: { meta: { source_type: "web", title_en: "Demo Post", target: "zh-CN" }, blocks: [] }, reader: {} },
    prefs: {},
    blockById: {},
    noteGroups: {},
    store: { mode: "server" },
    t: (s) => s,
    ls: { get: (_, d) => d, set() {} },
    debounce: (fn) => fn,
    readingView: () => "translation",
    originalFirst: () => false,
    editOf: () => null,
    isStale: () => false,
    applyMarks() {},
    renderMargin() {},
    applyReadingLanguage() {},
    restoreProgress() { return false; },
    saveProgress() {},
    captureProgress() {},
    openNoteEditor() {},
    toggleEn() {},
    readingBlock: () => "head",
    readingLine: () => 200,
    on(name, fn) { (handlers.get(name) || handlers.set(name, []).get(name)).push(fn); },
    emit() {},
    $(sel) {
      if (sel === "#bar .view-seg" || sel === "#stage") return { before() {} };
      return { classList: { remove() {}, add() {}, toggle() {} } };
    },
    el(tag, attrs = {}) {
      const el = {
        tagName: tag.toUpperCase(),
        attrs,
        hidden: false,
        style: {},
        dataset: {},
        children: [],
        append(...n) { this.children.push(...n); },
        // 上游 1.5.2 的 loadWebSnapshot 用 src / srcdoc 属性判断 iframe 是否已在加载
        hasAttribute(name) { return name in this.attrs || this[name] !== undefined; },
        querySelectorAll() { return []; },
        addEventListener(type, fn) { (frameListeners.get(type) || frameListeners.set(type, []).get(type)).push(fn); },
        getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; },
      };
      if (tag === "iframe") {
        frame = el;
        frame.contentDocument = snap.contentDocument;
        frame.contentWindow = snap.contentWindow;
      }
      return el;
    },
  };

  const sandbox = {
    window: { PR, scrollTo() {}, addEventListener() {}, dispatchEvent() {}, getSelection: () => null },
    PR,
    scrollY: 0,
    innerHeight: 900,
    location: { hash: "" },
    document: {
      body: { classList: { add() {}, toggle() {} } },
      documentElement: { scrollHeight: 2000 },
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    ResizeObserver: class {
      constructor(fn) { this.fn = fn; resizeObservers.push(this); }
      observe(target) { this.target = target; }
    },
    MutationObserver: class {
      observe() {}
    },
    requestAnimationFrame: (fn) => fn(),
    Event: class { constructor(type) { this.type = type; } },
  };
  vm.runInNewContext(WEBPAGE, sandbox);
  for (const fn of handlers.get("rendered") || []) fn();

  const fireLoad = () => {
    for (const fn of frameListeners.get("load") || []) fn();
  };
  const triggerBodyResize = () => {
    const obs = resizeObservers.find((o) => o.target === snap.contentDocument.body);
    if (obs) obs.fn();
  };
  return { frame, snap, fireLoad, triggerBodyResize };
}

test("injected snapshot style overrides overscroll-behavior once at head end", () => {
  const siteLink = { tagName: "LINK", dataset: {} };
  const env = loadWebpage({
    scrollHeight: 1600,
    headChildren: [siteLink],
    bodyChildren: [makeNode("p", { text: "正文", rect: { width: 600, height: 40, bottom: 1580 } })],
  });
  env.fireLoad();

  const head = env.snap.contentDocument.head;
  assert.equal(head.children.length, 2);
  const style = head.children[1];
  assert.equal(style.tagName, "STYLE");
  assert.equal(style.dataset.easyreadStyle, "1");
  assert.match(style.textContent, /overscroll-behavior\s*:\s*auto\s*!important/);
  assert.match(style.textContent, /overscroll-behavior-y\s*:\s*auto\s*!important/);
  assert.match(style.textContent, /overflow-y\s*:\s*hidden\s*!important/);

  // 重复触发 load 不重复注入样式
  env.fireLoad();
  const injected = head.children.filter((el) => el.tagName === "STYLE" && "easyreadStyle" in el.dataset);
  assert.equal(injected.length, 1);
});

test("trims trailing virtual-list blank space to content bottom + 48 and respects snapshot scroll offset", () => {
  const env = loadWebpage({
    scrollHeight: 27758,
    scrollY: 200,
    bodyChildren: [
      makeNode("article", {
        children: [
          makeNode("p", { text: "主帖正文", rect: { width: 600, height: 80, bottom: 300 } }),
          makeNode("p", { text: "最后一条真实回复", rect: { width: 600, height: 40, bottom: 16200 } }),
        ],
      }),
      // X 虚拟列表留下的空白占位容器（无直接非空文本）
      makeNode("div", {
        text: "   \n  ",
        rect: { width: 600, height: 27758, bottom: 27558 },
        children: [makeNode("div", { rect: { width: 600, height: 11000, bottom: 27558 } })],
      }),
    ],
  });
  env.fireLoad();
  // 16200 + scrollY(200) = 16400，加上 48 边距 = 16448
  assert.equal(env.frame.style.height, "16448px");
});

test("uses scrollHeight when there is no trailing blank placeholder", () => {
  const env = loadWebpage({
    scrollHeight: 3200,
    bodyChildren: [
      makeNode("p", { text: "结尾段落", rect: { width: 600, height: 40, bottom: 3180 } }),
    ],
  });
  env.fireLoad();
  assert.equal(env.frame.style.height, "3200px");
});

test("clamps very short content to minimum height 500 with or without blank placeholder", () => {
  const shortNormal = loadWebpage({
    scrollHeight: 260,
    bodyChildren: [makeNode("p", { text: "短帖", rect: { width: 400, height: 30, bottom: 220 } })],
  });
  shortNormal.fireLoad();
  assert.equal(shortNormal.frame.style.height, "500px");

  const shortWithPlaceholder = loadWebpage({
    scrollHeight: 9000,
    bodyChildren: [
      makeNode("p", { text: "短帖", rect: { width: 400, height: 30, bottom: 220 } }),
      makeNode("div", { rect: { width: 600, height: 8800, bottom: 9000 } }),
    ],
  });
  shortWithPlaceholder.fireLoad();
  assert.equal(shortWithPlaceholder.frame.style.height, "500px");
});

test("ignores zero-sized and hidden nodes, includes media and display:contents text, and avoids per-node getComputedStyle", () => {
  const manyParas = Array.from({ length: 20 }, (_, i) =>
    makeNode("p", { text: `第 ${i + 1} 段`, rect: { width: 600, height: 30, bottom: 100 + i * 40 } }),
  );
  const env = loadWebpage({
    scrollHeight: 8000,
    bodyChildren: [
      ...manyParas,
      makeNode("img", { rect: { width: 400, height: 200, bottom: 1500 } }),
      // display:contents 的叶子文字容器（如原文模式下的 en span）：自身 rect 为 0，需走 Range
      makeNode("span", {
        text: "English run",
        rect: { width: 0, height: 0, bottom: 0 },
        rangeRect: { width: 320, height: 24, bottom: 1600 },
      }),
      // 下面三个底部节点都应被过滤
      makeNode("p", { text: "zero", rect: { width: 0, height: 0, bottom: 4000 } }),
      makeNode("p", { text: "none", rect: { width: 500, height: 30, bottom: 4500 }, style: { display: "none" } }),
      makeNode("svg", { rect: { width: 100, height: 100, bottom: 5000 }, style: { visibility: "hidden" } }),
    ],
  });
  env.fireLoad();
  assert.equal(env.frame.style.height, "1648px");

  // 单次 resize 只对最靠下的候选查样式，找到第一个可见的（1600）即停，不遍历前 20 段
  env.snap.resetStyleCalls();
  env.triggerBodyResize();
  assert.equal(env.snap.styleCalls, 3);
});

test("skips position:fixed subtrees so fixed sidebars never inflate iframe height across repeated resizes", () => {
  let frameRef = null;
  const fixedAvatar = makeNode("img", {
    // 模拟 X 左侧 position:fixed height:100% 导航栏底部的头像，下沿跟着 iframe 高度走
    rect: () => {
      const curH = frameRef && parseInt(frameRef.style.height, 10);
      const h = Number.isFinite(curH) && curH > 1 ? curH : 27811;
      return { width: 40, height: 40, bottom: h - 20 };
    },
  });
  const fixedNav = makeNode("header", {
    style: { position: "fixed" },
    rect: { width: 260, height: 27811, bottom: 27811 },
    children: [
      makeNode("nav", {
        children: [
          makeNode("span", { text: "首页", rect: { width: 80, height: 30, bottom: 120 } }),
          makeNode("div", {
            children: [
              fixedAvatar,
              makeNode("span", { text: "@reader", rect: { width: 100, height: 24, bottom: 27700 } }),
            ],
          }),
        ],
      }),
    ],
  });
  const env = loadWebpage({
    scrollHeight: 27811,
    bodyChildren: [
      fixedNav,
      makeNode("main", {
        children: [
          makeNode("p", { text: "X 帖子首段", rect: { width: 600, height: 60, bottom: 260 } }),
          makeNode("p", { text: "X 帖子末尾段落", rect: { width: 600, height: 40, bottom: 16500 } }),
        ],
      }),
    ],
  });
  frameRef = env.frame;

  env.fireLoad();
  assert.equal(env.frame.style.height, "16548px");

  // 连续 resize 多次，高度保持 16548px，不再每次涨 48px
  for (let i = 0; i < 5; i++) {
    env.triggerBodyResize();
    assert.equal(env.frame.style.height, "16548px");
  }
});

test("skips display:none subtrees without checking children, while still traversing display:contents runs", () => {
  const hiddenSubtree = makeNode("div", {
    style: { display: "none" },
    rect: { width: 600, height: 500, bottom: 25000 },
    children: [
      makeNode("p", { text: "隐藏区块里的段落", rect: { width: 600, height: 40, bottom: 24900 } }),
      makeNode("img", { rect: { width: 200, height: 200, bottom: 25000 } }),
    ],
  });
  // 原文/未翻译模式下的 display:contents 容器：offsetParent 为 null，但必须照常往下走
  const contentsRun = makeNode("span", {
    style: { display: "contents" },
    rect: { width: 0, height: 0, bottom: 0 },
    children: [
      makeNode("span", {
        text: "Visible English run inside display:contents",
        style: { display: "contents" },
        rect: { width: 0, height: 0, bottom: 0 },
        rangeRect: { width: 520, height: 28, bottom: 1800 },
      }),
    ],
  });
  const env = loadWebpage({
    scrollHeight: 26000,
    bodyChildren: [
      makeNode("p", { text: "前文段落", rect: { width: 600, height: 30, bottom: 400 } }),
      contentsRun,
      hiddenSubtree,
    ],
  });

  env.fireLoad();
  assert.equal(env.frame.style.height, "1848px");

  // 只查了 display:none 根（1 次）和两个 display:contents（各 1 次，且候选命中缓存不重复查），共 3 次
  env.snap.resetStyleCalls();
  env.triggerBodyResize();
  assert.equal(env.snap.styleCalls, 3);
});

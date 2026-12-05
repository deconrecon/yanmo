// 研墨：科研看板的“跨论文比较”（4d）。node --test tests/web/test_yanmo_compare.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function makeDom() {
  const els = {};
  const listeners = {};
  const makeEl = (id) => {
    let html = "";
    const node = {
      id: id || "", hidden: false, textContent: "", value: "", checked: false, disabled: false, title: "", dataset: {},
      focus() {}, scrollIntoView() {}, closest: () => null,
      get innerHTML() { return html; },
      set innerHTML(v) {
        html = String(v);
        for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
          const cid = "#" + m[1];
          if (!els[cid]) els[cid] = makeEl(m[1]);
        }
      },
    };
    return node;
  };
  els["#ybPaneCompare"] = makeEl("ybPaneCompare");
  const document = {
    querySelector: (s) => els[s] || null,
    querySelectorAll: () => [],
    addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
    activeElement: null,
  };
  const emit = async (ev, event) => { for (const fn of listeners[ev] || []) await fn(event); };
  return { els, document, emit };
}

function load(stored, apiFn) {
  const calls = [], toasts = [];
  const dom = apiFn ? makeDom() : null;
  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    toast: (m) => { toasts.push(m); },
    api: (p, o) => { calls.push({ p, o }); return Promise.resolve(apiFn ? apiFn(p, o) : {}); },
    ls: { get: (k, d) => (stored && k in stored ? stored[k] : d), set() {} },
  };
  const sandbox = {
    window: { PR, addEventListener() {} }, PR,
    document: dom ? dom.document : { querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, activeElement: null },
    setTimeout: () => 0, clearTimeout() {}, Map, Set,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/research/yanmo-compare.js"), "utf8"), sandbox);
  return { PR, calls, toasts, C: PR.yanmoCompare.state, els: dom && dom.els, emit: dom && dom.emit };
}

const PAPERS = [
  { id: "a", title: "Vision <Transformer>", authors: "A, B, C, D", year: 2021, ok: true, deep: true, local: false, last_opened: "2026-12-02" },
  { id: "b", title: "Swin", authors: "E", ok: true, deep: false, local: true, tags: ["vision/backbone"], last_opened: "2026-12-03" },
  { id: "c", title: "Hidden", ok: false, why: "关掉了“AI 可读”" },
];

const DONE = {
  id: "x", title: "ViT <vs> Swin", focus: "小样本", dims: ["数据集", "局限"], model: "M", state: "done", created: "2026-12-04T00:00:00Z",
  papers: [{ id: "a", title: "Vision <Transformer>", year: 2021, source: "deep", card: "## <b>card</b>", in_library: "a" },
    { id: "b", title: "Swin", source: "extract", card: "### 数据集", in_library: "" }],
  markdown: "## 1. 比较范围\n<script>x</script>",
};

test("does nothing until the tab is opened", () => {
  const { calls } = load();
  assert.deepEqual(calls, []);
});

test("default dimensions, and the ones the reader saved", () => {
  assert.deepEqual(Array.from(load().PR.yanmoCompare.dims()), ["研究问题", "核心机制", "数据集", "评价指标", "主要结果", "局限"]);
  const { PR } = load({ "yanmo-compare-dims": { on: ["数据集"], custom: [{ text: "是否开源", on: true }, { text: "off", on: false }] } });
  assert.deepEqual(Array.from(PR.yanmoCompare.dims()), ["数据集", "是否开源"]);
});

test("picker: recent first, search by tag, badges, disabled papers, and a cap of five", () => {
  const { PR, C } = load();
  C.papers = PAPERS;
  let html = PR.yanmoCompare.pickHtml();
  assert.ok(html.indexOf("Swin") < html.indexOf("Vision"), "opened more recently comes first");
  assert.match(html, /Vision &lt;Transformer&gt;/);
  assert.match(html, /有深度剖析/);
  assert.match(html, /仅本地/);
  assert.match(html, /data-yc-pick="c" disabled/);
  assert.match(html, /A, B, C 等 4 人/);
  C.q = "backbone";
  html = PR.yanmoCompare.pickHtml();
  assert.match(html, /Swin/);
  assert.doesNotMatch(html, /Vision/);
  C.q = "";
  C.papers = Array.from({ length: 7 }, (_, n) => ({ id: "p" + n, title: "P" + n, ok: true }));
  C.sel = ["p0", "p1", "p2", "p3", "p4"];
  html = PR.yanmoCompare.pickHtml();
  assert.match(html, /data-yc-pick="p5" disabled/, "five chosen: the rest can't be ticked");
  assert.doesNotMatch(html, /data-yc-pick="p0"[^>]*disabled/, "chosen ones can still be unticked");
});

test("finished comparison: papers with open links, report rendered, model text escaped", () => {
  const { PR, C } = load();
  C.cur = DONE;
  let html = PR.yanmoCompare.bodyHtml();
  assert.match(html, /ViT &lt;vs&gt; Swin/);
  assert.match(html, /焦点：小样本/);
  assert.match(html, /维度：数据集、局限/);
  assert.match(html, /href="\/read\/a"/);
  assert.match(html, /已不在文献库/);
  assert.match(html, /用的深度剖析/);
  assert.match(html, /已摘资料卡/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /yc-cards/, "cards are folded away until asked for");
  C.cards = true;
  html = PR.yanmoCompare.bodyHtml();
  assert.match(html, /yc-cards/);
  assert.match(html, /&lt;b&gt;card&lt;\/b&gt;/, "no markdown renderer in the test: falls back to escaped text");
});

test("running shows the step and a cancel button; failure offers to continue", () => {
  const { PR, C } = load();
  C.cur = Object.assign({}, DONE, { state: "running", stage: "正在摘第 1/2 篇：Swin", done: 1, total: 3, markdown: "" });
  let html = PR.yanmoCompare.bodyHtml();
  assert.match(html, /正在摘第 1\/2 篇：Swin/);
  assert.match(html, /第 2\/3 步/);
  assert.match(html, /width:33%/);
  assert.match(html, /data-yc="cancel"/);
  C.cur = Object.assign({}, DONE, { state: "error", error: "额度用完了", markdown: "" });
  html = PR.yanmoCompare.bodyHtml();
  assert.match(html, /额度用完了/);
  assert.match(html, /data-yc="resume"/);
  assert.match(html, /已有资料卡的 2 篇不重摘/);
});

test("empty state explains what the tab does", () => {
  const { PR } = load();
  assert.match(PR.yanmoCompare.bodyHtml(), /选 2 到 5 篇论文和几个比较维度/);
});

test("form expands when there is no history, collapses when history exists, preserves input across toggles, and collapses on start or #compare/<id>", async () => {
  const list = [{ id: "x", title: DONE.title, state: "done", count: 2, created: DONE.created }];
  const second = Object.assign({}, DONE, { id: "x2", title: "Second Compare" });
  const running = Object.assign({}, DONE, { id: "x3", title: "New Run", state: "running", stage: "正在摘第 1/2 篇", done: 0, total: 3, markdown: "" });
  const empty = load(null, (p) => {
    if (p === "/api/yanmo/compare/papers") return { papers: PAPERS };
    if (p === "/api/chat/models") return { models: [{ id: "m1", label: "M1", source: "api", ready: true }], default: "m1" };
    return { comparisons: [] };
  });
  await empty.PR.yanmoCompare.show();
  assert.equal(empty.els["#ycForm"].hidden, false, "no history: form starts expanded");
  assert.equal(empty.els["#ycBar"].innerHTML, "");
  assert.ok(empty.els["#ybPaneCompare"].innerHTML.indexOf('id="ycBar"') < empty.els["#ybPaneCompare"].innerHTML.indexOf('id="ycForm"'));
  assert.ok(empty.els["#ybPaneCompare"].innerHTML.indexOf('id="ycForm"') < empty.els["#ybPaneCompare"].innerHTML.indexOf('id="ycBody"'));

  const withHist = load(null, (p, o) => {
    if (p === "/api/yanmo/compare/papers") return { papers: PAPERS };
    if (p === "/api/chat/models") return { models: [{ id: "m1", label: "M1", source: "api", ready: true }], default: "m1" };
    if (p === "/api/yanmo/compare" && o && o.method === "POST") {
      list.unshift({ id: "x3", title: "New Run", state: "running", count: 2, created: DONE.created });
      return { id: "x3" };
    }
    if (p === "/api/yanmo/compare") return { comparisons: list.slice() };
    if (p === "/api/yanmo/compare?id=x") return DONE;
    if (p === "/api/yanmo/compare?id=x2") return second;
    if (p === "/api/yanmo/compare?id=x3") return running;
    return {};
  });
  await withHist.PR.yanmoCompare.show("x");
  assert.equal(withHist.els["#ycForm"].hidden, true, "with history: form starts collapsed");
  assert.match(withHist.els["#ycBar"].innerHTML, /data-yc="toggle-form"[^>]*aria-expanded="false"[^>]*>新建比较/);
  assert.match(withHist.els["#ycBody"].innerHTML, /ViT &lt;vs&gt; Swin/);

  const toggleBtn = { dataset: { yc: "toggle-form" }, closest: (s) => (s === "#ybPaneCompare" || s === "[data-yc]" ? toggleBtn : null) };
  await withHist.emit("click", { target: toggleBtn });
  assert.equal(withHist.els["#ycForm"].hidden, false);
  assert.match(withHist.els["#ycBar"].innerHTML, /aria-expanded="true"[^>]*>收起/);
  const formRef = withHist.els["#ycForm"];
  withHist.els["#ycFocus"].value = "小样本";
  withHist.els["#ycQ"].value = "Swin";
  await withHist.emit("click", { target: toggleBtn });
  assert.equal(withHist.els["#ycForm"].hidden, true);
  await withHist.emit("click", { target: toggleBtn });
  assert.equal(withHist.els["#ycForm"], formRef, "form is rendered once");
  assert.equal(withHist.els["#ycFocus"].value, "小样本", "focus input survives collapse");
  assert.equal(withHist.els["#ycQ"].value, "Swin", "search input survives collapse");

  await withHist.PR.yanmoCompare.show("x2");
  assert.equal(withHist.els["#ycForm"].hidden, true, "opening #compare/<id> collapses form to show the report");
  assert.match(withHist.els["#ycBody"].innerHTML, /Second Compare/);

  await withHist.emit("click", { target: toggleBtn });
  withHist.C.sel = ["a", "b"];
  withHist.els["#ycModel"].value = "m1";
  await withHist.emit("submit", { target: withHist.els["#ycForm"], preventDefault() {} });
  await new Promise((r) => setImmediate(r));
  assert.equal(withHist.els["#ycForm"].hidden, true, "starting a new comparison collapses the form");
  assert.match(withHist.els["#ycBody"].innerHTML, /yp-running[\s\S]*正在摘第 1\/2 篇/);
});

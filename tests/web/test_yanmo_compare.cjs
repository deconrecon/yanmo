// 研墨：科研看板的“跨论文比较”（4d）。node --test tests/web/test_yanmo_compare.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function load(stored) {
  const calls = [];
  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    api: (p) => { calls.push(p); return Promise.resolve({}); },
    ls: { get: (k, d) => (stored && k in stored ? stored[k] : d), set() {} },
  };
  const sandbox = {
    window: { PR, addEventListener() {} }, PR,
    document: { querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, activeElement: null },
    setTimeout, clearTimeout, Map, Set,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/research/yanmo-compare.js"), "utf8"), sandbox);
  return { PR, calls, C: PR.yanmoCompare.state };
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

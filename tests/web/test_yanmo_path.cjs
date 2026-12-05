// 研墨：科研看板的“阅读路径”。node --test tests/web/test_yanmo_path.cjs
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
      id: id || "", hidden: false, textContent: "", value: "", checked: true, disabled: false, dataset: {},
      focus() {}, closest: () => null,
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
  els["#ybPanePath"] = makeEl("ybPanePath");
  const document = {
    querySelector: (s) => els[s] || null,
    querySelectorAll: () => [],
    addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
    activeElement: null,
  };
  const emit = async (ev, event) => { for (const fn of listeners[ev] || []) await fn(event); };
  return { els, document, emit };
}

function load(apiFn) {
  const calls = [];
  const dom = apiFn ? makeDom() : null;
  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    toast() {},
    api: (p, o) => { calls.push({ p, o }); return Promise.resolve(apiFn ? apiFn(p, o) : {}); },
    yanmoStatus: { set() {}, of: (id) => ({ id, label: { done: "已读", reading: "在读" }[id] || "未读", color: "#719879" }) },
  };
  const sandbox = {
    window: { PR, addEventListener() {} }, PR,
    document: dom ? dom.document : { querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, activeElement: null },
    requestAnimationFrame() {}, setTimeout: () => 0, clearTimeout() {}, Map, Set, CSS: { escape: (s) => s },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/research/yanmo-path.js"), "utf8"), sandbox);
  return { PR, calls, els: dom && dom.els, emit: dom && dom.emit };
}

const STEPS = [
  { ref: "lib:p1", title: "Attention <b>Is</b> All", year: 2017, authors: "A, B", venue: "NeurIPS", stage: 0, role: "打基础", reason: "先懂注意力", after: [], in_library: "p1" },
  { ref: "cand:doi:10.1/x", title: "ViT", stage: 1, role: "核心", reason: "<script>", after: ["lib:p1"], in_library: "", doi: "10.1/x" },
  { ref: "lib:gone", title: "Deleted", stage: 2, role: "", reason: "", after: [], in_library: "" },
];

function withPath(PR, extra) {
  const P = PR.yanmoPath.state;
  P.items = new Map([["p1", { id: "p1", status: "reading", progress: 0.42 }]]);
  P.cur = Object.assign({ id: "x", topic: "视觉 <Transformer>", goal: "", state: "done", model: "M", available: 5, considered: 5, skipped_local: 2, edited: false, created: "2026-12-03T00:00:00Z", steps: STEPS }, extra);
  P.curId = "x";
  return P;
}

test("does nothing until the tab is opened", () => {
  const { calls } = load();
  assert.deepEqual(calls, [], "no requests on page load when another tab is showing");
});

test("statuses: library progress, candidates not imported yet, papers deleted since", () => {
  const { PR } = load();
  withPath(PR);
  const info = PR.yanmoPath.info;
  assert.equal(info(STEPS[0]).label, "在读 · 42%");
  assert.equal(info(STEPS[0]).pid, "p1");
  assert.ok(info(STEPS[1]).cand);
  assert.ok(info(STEPS[2]).gone);
});

test("map view groups by stage, numbers by reading order and escapes model text", () => {
  const { PR } = load();
  const P = withPath(PR);
  P.view = "map";
  const html = PR.yanmoPath.bodyHtml();
  assert.match(html, /视觉 &lt;Transformer&gt;/);
  assert.match(html, /Attention &lt;b&gt;Is&lt;\/b&gt; All/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /从 5 篇里挑了 3 篇/);
  assert.match(html, /跳过 2 篇仅本地的论文/);
  const cols = html.split('class="yp-col"').slice(1);
  assert.equal(cols.length, 3);
  assert.match(cols[0], /yp-num">1</);
  assert.match(cols[1], /yp-num">2</);
  assert.match(cols[2], /yp-num">3</);
  assert.match(html, /已读 0 \/ 3/);
});

test("list view offers open for library papers and import for the rest, with move buttons", () => {
  const { PR } = load();
  const P = withPath(PR);
  P.view = "list";
  const html = PR.yanmoPath.bodyHtml();
  assert.match(html, /href="\/read\/p1"/);
  assert.equal((html.match(/data-yp="import"/g) || []).length, 2);
  assert.match(html, /data-yp="up" data-ref="lib:p1"[^>]* disabled/, "the first one can't move earlier");
  assert.match(html, /data-yp="down" data-ref="lib:gone"[^>]* disabled/, "the last one can't move later");
  assert.match(html, /接着读：.*#1 Attention/);
  assert.match(html, /&lt;script&gt;/);
});

test("running and failed paths say what is happening", () => {
  const { PR } = load();
  withPath(PR, { state: "running", steps: [], considered: 12 });
  assert.match(PR.yanmoPath.bodyHtml(), /从 12 篇里挑论文[\s\S]*data-yp="cancel"/);
  withPath(PR, { state: "error", error: "额度<用完>", steps: [] });
  const html = PR.yanmoPath.bodyHtml();
  assert.match(html, /额度&lt;用完&gt;/);
  assert.match(html, /data-yp="again"/);
});

test("form expands without history, collapses with history, preserves input across toggles, and collapses on generate or #path/<id>", async () => {
  const done1 = { id: "x", topic: "视觉 <Transformer>", goal: "", state: "done", model: "M", available: 5, considered: 5, created: "2026-12-03T00:00:00Z", steps: STEPS };
  const done2 = Object.assign({}, done1, { id: "x2", topic: "扩散模型" });
  const running = Object.assign({}, done1, { id: "x3", topic: "新主题", state: "running", steps: [], considered: 8 });
  const empty = load((p) => {
    if (p === "/api/library") return { items: [{ id: "p1", status: "reading", progress: 0.4 }] };
    if (p === "/api/yanmo/candidates") return { items: [] };
    if (p === "/api/chat/models") return { models: [{ id: "m1", label: "M1", source: "api", ready: true }], default: "m1" };
    return { paths: [] };
  });
  await empty.PR.yanmoPath.show();
  assert.equal(empty.els["#ypForm"].hidden, false, "no history: form starts expanded");
  assert.equal(empty.els["#ypBar"].innerHTML, "");
  assert.ok(empty.els["#ybPanePath"].innerHTML.indexOf('id="ypBar"') < empty.els["#ybPanePath"].innerHTML.indexOf('id="ypForm"'));
  assert.ok(empty.els["#ybPanePath"].innerHTML.indexOf('id="ypForm"') < empty.els["#ybPanePath"].innerHTML.indexOf('id="ypBody"'));

  const list = [{ id: "x", topic: done1.topic, state: "done", count: 3, created: done1.created }];
  const withHist = load((p, o) => {
    if (p === "/api/library") return { items: [{ id: "p1", status: "reading", progress: 0.4 }] };
    if (p === "/api/yanmo/candidates") return { items: [] };
    if (p === "/api/chat/models") return { models: [{ id: "m1", label: "M1", source: "api", ready: true }], default: "m1" };
    if (p === "/api/yanmo/paths" && o && o.method === "POST") return { id: "x3", topic: "新主题", state: "running", created: done1.created };
    if (p === "/api/yanmo/paths") return { paths: list.slice() };
    if (p === "/api/yanmo/paths?id=x") return done1;
    if (p === "/api/yanmo/paths?id=x2") return done2;
    if (p === "/api/yanmo/paths?id=x3") return running;
    return {};
  });
  await withHist.PR.yanmoPath.show("x");
  assert.equal(withHist.els["#ypForm"].hidden, true, "with history: form starts collapsed");
  assert.match(withHist.els["#ypBar"].innerHTML, /data-yp="toggle-form"[^>]*aria-expanded="false"[^>]*>新建阅读路径/);
  assert.match(withHist.els["#ypBody"].innerHTML, /视觉 &lt;Transformer&gt;/);

  const toggleBtn = { dataset: { yp: "toggle-form" }, closest: (s) => (s === "#ybPanePath" || s === "[data-yp]" ? toggleBtn : null) };
  await withHist.emit("click", { target: toggleBtn });
  assert.equal(withHist.els["#ypForm"].hidden, false);
  assert.match(withHist.els["#ypBar"].innerHTML, /aria-expanded="true"[^>]*>收起/);
  const formRef = withHist.els["#ypForm"];
  withHist.els["#ypTopic"].value = "新主题";
  withHist.els["#ypGoal"].value = "复现";
  await withHist.emit("click", { target: toggleBtn });
  assert.equal(withHist.els["#ypForm"].hidden, true);
  await withHist.emit("click", { target: toggleBtn });
  assert.equal(withHist.els["#ypForm"], formRef, "form is rendered once");
  assert.equal(withHist.els["#ypTopic"].value, "新主题", "topic input survives collapse");
  assert.equal(withHist.els["#ypGoal"].value, "复现", "goal input survives collapse");

  await withHist.PR.yanmoPath.show("x2");
  assert.equal(withHist.els["#ypForm"].hidden, true, "opening #path/<id> collapses form to show the path");
  assert.match(withHist.els["#ypBody"].innerHTML, /扩散模型/);

  await withHist.emit("click", { target: toggleBtn });
  withHist.els["#ypModel"].value = "m1";
  await withHist.emit("submit", { target: withHist.els["#ypForm"], preventDefault() {} });
  await new Promise((r) => setImmediate(r));
  assert.equal(withHist.els["#ypForm"].hidden, true, "generating collapses the form");
  assert.match(withHist.els["#ypBody"].innerHTML, /yp-running[\s\S]*新主题/);
});

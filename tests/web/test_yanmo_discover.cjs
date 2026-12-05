// 研墨：科研看板的“查找论文”“候选清单”卡片。node --test tests/web/test_yanmo_discover.cjs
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
      id: id || "", hidden: false, textContent: "", value: "", checked: false, disabled: false, tabIndex: 0, dataset: {},
      classList: { toggle() {}, contains: () => false },
      setAttribute() {}, remove() {}, focus() {}, scrollIntoView() {}, closest: () => null,
      querySelector: () => ({ disabled: false }),
      get innerHTML() { return html; },
      set innerHTML(v) {
        html = String(v);
        for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
          const cid = "#" + m[1];
          if (!els[cid]) els[cid] = makeEl(m[1]);
        }
        for (const m of html.matchAll(/<input\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
          const cid = "#" + m[1];
          if (els[cid]) els[cid].checked = /\bchecked\b/.test(m[0]);
        }
      },
    };
    return node;
  };
  for (const id of ["#ybPaneBoard", "#ybPaneFind", "#ybPaneCands", "#ybPanePath", "#ybPaneCompare", "#ybCandN"]) {
    els[id] = makeEl(id.slice(1));
  }
  const document = {
    querySelector: (s) => els[s] || null,
    querySelectorAll: () => [],
    addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
    activeElement: null,
  };
  const emit = async (ev, event) => { for (const fn of listeners[ev] || []) await fn(event); };
  return { els, document, emit };
}

function load(opts = {}) {
  const { els, document, emit } = makeDom();
  const calls = [], toasts = [];
  const stored = Object.assign({}, opts.stored || {});
  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    toast: (m) => { toasts.push(m); },
    ls: {
      get: (k, d) => (k in stored ? stored[k] : d),
      set: (k, v) => { stored[k] = v; return true; },
    },
    api: (p, o) => {
      calls.push({ p, o });
      if (opts.api) return Promise.resolve(opts.api(p, o));
      return Promise.resolve(p.includes("/key") ? { has_key: false, hint: "" } : { items: [] });
    },
  };
  const sandbox = {
    window: { PR, addEventListener() {} }, document, PR,
    location: { hash: "", pathname: "/research", search: "", href: "" },
    history: { state: null, replaceState() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    URLSearchParams, Map, Set, setTimeout: () => 0, clearTimeout() {},
  };
  sandbox.window.document = document;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/research/yanmo-discover.js"), "utf8"), sandbox);
  if (opts.withCompare) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/research/yanmo-compare.js"), "utf8"), sandbox);
  }
  return { PR, calls, toasts, stored, els, emit };
}

const WORK = { key: "doi:10.1/x", title: "A <b>bold</b> idea", authors: "A One, B Two, C Three, D Four", year: 2021, venue: "Venue",
  doi: "10.1/x", arxiv: "", url: "https://doi.org/10.1/x", pdf_url: "", is_oa: true, cited: 1234, abstract: "short" };

test("import picks arXiv, then DOI, then a PDF or page link, then the title", () => {
  const { PR } = load();
  const ref = PR.yanmoDiscover.ref;
  assert.equal(ref({ ...WORK, arxiv: "1706.03762" }), "1706.03762");
  assert.equal(ref(WORK), "10.1/x");
  assert.equal(ref({ ...WORK, doi: "", pdf_url: "https://x.org/a.pdf" }), "https://x.org/a.pdf");
  assert.equal(ref({ ...WORK, doi: "", url: "javascript:alert(1)" }), "A <b>bold</b> idea", "no unsafe links");
});

test("cards escape text, never link non-http URLs, and show the right buttons", () => {
  const { PR } = load();
  const html = PR.yanmoDiscover.workHtml(WORK, "find");
  assert.match(html, /A &lt;b&gt;bold&lt;\/b&gt; idea/);
  assert.match(html, /A One, B Two, C Three 等 4 人/);
  assert.match(html, /可免费下载/);
  assert.match(html, /data-yd="cand"/);
  assert.doesNotMatch(html, /已在文献库/);
  const bad = PR.yanmoDiscover.workHtml({ ...WORK, url: "javascript:alert(1)" }, "find");
  assert.doesNotMatch(bad, /javascript:/);
  const inLib = PR.yanmoDiscover.workHtml({ ...WORK, in_library: "paper001", candidate: true }, "find");
  assert.match(inLib, /href="\/read\/paper001"/);
  assert.match(inLib, /data-yd="uncand"/);
  assert.doesNotMatch(inLib, /data-yd="import"/);
  const cand = PR.yanmoDiscover.workHtml({ ...WORK, note: "</textarea><script>" }, "cand");
  assert.match(cand, /&lt;\/textarea&gt;&lt;script&gt;/, "notes are escaped inside the textarea");
  assert.match(cand, /移出候选/);
  const unknown = PR.yanmoDiscover.workHtml({ ...WORK, is_oa: null, cited: null }, "find");
  assert.doesNotMatch(unknown, /可免费下载|被引/, "Crossref/arXiv results don't claim what they don't know");
});

test("the page loads the candidate count and key status, and starts on the board", () => {
  const { PR, calls } = load();
  const paths = calls.map((c) => c.p);
  assert.ok(paths.includes("/api/yanmo/candidates"));
  assert.ok(paths.includes("/api/yanmo/discover/key"));
  assert.ok(!paths.some((c) => c.startsWith("/api/yanmo/discover?")), "no search until the user asks");
  assert.equal(PR.yanmoDiscover.state.tab, "board");
});

test("the OpenAlex key status stays muted until a key fails or hits budget", () => {
  const { PR } = load();
  const d = PR.yanmoDiscover;
  assert.match(d.keyBoxHtml(), /数据源 OpenAlex/);
  assert.match(d.keyBoxHtml(), /data-yd="key"[^>]*>填专属 Key/);
  assert.doesNotMatch(d.keyBoxHtml(), /accent|OpenAlex Key 未填/);
  d.state.key = { has_key: true, hint: "••••1234" };
  assert.match(d.keyBoxHtml(), /OpenAlex Key 已填（••••1234）/);
  assert.match(d.keyBoxHtml(), /data-yd="key"[^>]*>更换或删除/);
  assert.doesNotMatch(d.keyBoxHtml(), /accent/);
  Object.assign(d.state, { searched: true, results: [WORK], total: 1, page: 1, source: "crossref", notice: "额度用完了", why: "budget", key: { has_key: false, hint: "" } });
  assert.match(d.resultsHtml(), /yd-notice[\s\S]*data-yd="key"[^>]*>填 OpenAlex Key/);
  d.state.why = "down";
  assert.doesNotMatch(d.resultsHtml(), /data-yd="key"/, "a key doesn't help when OpenAlex is down");
  Object.assign(d.state, { why: "key", key: { has_key: true, hint: "••••1234" } });
  assert.match(d.resultsHtml(), /换一个 Key/);
});

test("candidates pane and compare pane do not collide on DOM ids or input handlers", async () => {
  const cand = Object.assign({}, WORK, { key: "doi:10.1/c1", title: "Candidate Alpha" });
  const { PR, els, emit } = load({
    withCompare: true,
    api: (p) => {
      if (p === "/api/yanmo/candidates") return { items: [cand] };
      if (p === "/api/yanmo/compare/papers") return { papers: [{ id: "p1", title: "Swin", ok: true }] };
      if (p === "/api/chat/models") return { models: [{ id: "m1", label: "M1", source: "api", ready: true }], default: "m1" };
      if (p === "/api/yanmo/compare") return { comparisons: [{ id: "c1", title: "Old Compare", state: "done", count: 2, created: "2026-12-04" }] };
      if (p.startsWith("/api/yanmo/compare?id=")) return { id: "c1", title: "Old Compare", state: "done", dims: ["局限"], papers: [], markdown: "ok" };
      return { has_key: false, hint: "" };
    },
  });
  await PR.yanmoCompare.show();
  assert.ok(els["#ycQ"] && els["#ycList"], "compare pane owns #ycQ and #ycList");
  const compareSelectHtml = els["#ycList"].innerHTML;
  PR.yanmoDiscover.showTab("candidates");
  await new Promise((r) => setImmediate(r));
  assert.ok(els["#ycaQ"] && els["#ycaList"] && els["#ycaHide"] && els["#ycaCount"], "candidates pane uses yca* ids");
  assert.match(els["#ycaList"].innerHTML, /Candidate Alpha/);
  assert.equal(els["#ycList"].innerHTML, compareSelectHtml, "compare select is untouched");
  els["#ycaQ"].value = "missing";
  await emit("input", { target: els["#ycaQ"] });
  assert.equal(PR.yanmoDiscover.state.candQ, "missing");
  assert.equal(PR.yanmoCompare.state.q, "", "typing in candidate filter does not trigger compare filter");
  els["#ycQ"].value = "swin";
  await emit("input", { target: els["#ycQ"] });
  assert.equal(PR.yanmoCompare.state.q, "swin");
  assert.equal(PR.yanmoDiscover.state.candQ, "missing");
});

test("hide imported defaults on and persists through PR.ls", async () => {
  const cands = [
    Object.assign({}, WORK, { key: "k1", title: "Unread Paper", in_library: "" }),
    Object.assign({}, WORK, { key: "k2", title: "Imported Paper", in_library: "lib1" }),
  ];
  const { PR, stored, els, emit } = load({ api: (p) => (p === "/api/yanmo/candidates" ? { items: cands } : { has_key: false, hint: "" }) });
  assert.equal(PR.yanmoDiscover.state.hideImported, true);
  PR.yanmoDiscover.showTab("candidates");
  await new Promise((r) => setImmediate(r));
  assert.equal(els["#ycaHide"].checked, true);
  assert.match(els["#ycaList"].innerHTML, /Unread Paper/);
  assert.doesNotMatch(els["#ycaList"].innerHTML, /Imported Paper/);
  els["#ycaHide"].checked = false;
  await emit("change", { target: els["#ycaHide"] });
  assert.equal(PR.yanmoDiscover.state.hideImported, false);
  assert.equal(stored["yanmo-cand-hide-imported"], false);
  assert.match(els["#ycaList"].innerHTML, /Imported Paper/);
  const second = load({ stored: { "yanmo-cand-hide-imported": false } });
  assert.equal(second.PR.yanmoDiscover.state.hideImported, false);
});

test("candidate quick-add accepts arXiv IDs, DOIs, and web URLs, and reports lookup misses", async () => {
  const found = Object.assign({}, WORK, { key: "arxiv:1706.03762", arxiv: "1706.03762", title: "Attention Is All You Need" });
  const { PR, calls, toasts, els, emit } = load({
    api: (p, o) => {
      if (p === "/api/yanmo/discover?q=1706.03762") return { results: [found] };
      if (p === "/api/yanmo/discover?q=10.1145%2F3292500") return { results: [WORK] };
      if (p.startsWith("/api/yanmo/discover?")) return { results: [] };
      if (p === "/api/yanmo/candidates" && o && o.method === "POST") return { items: [found] };
      return p.includes("/key") ? { has_key: false, hint: "" } : { items: [] };
    },
  });
  PR.yanmoDiscover.showTab("candidates");
  await new Promise((r) => setImmediate(r));
  assert.match(els["#ybPaneCands"].innerHTML, /id="ycUrl" type="text"/);
  const submit = async (val) => {
    els["#ycUrl"].value = val;
    await emit("submit", { target: els["#ycUrlForm"], preventDefault() {} });
  };
  await submit("1706.03762");
  assert.ok(calls.some((c) => c.p === "/api/yanmo/discover?q=1706.03762"));
  assert.ok(calls.some((c) => c.p === "/api/yanmo/candidates" && c.o?.body?.action === "add" && c.o.body.work.key === found.key));
  assert.equal(els["#ycUrl"].value, "");
  await submit("10.1145/3292500");
  assert.ok(calls.some((c) => c.p === "/api/yanmo/discover?q=10.1145%2F3292500"));
  const beforeMiss = calls.filter((c) => c.p === "/api/yanmo/candidates" && c.o?.method === "POST").length;
  await submit("10.9999/missing");
  assert.equal(calls.filter((c) => c.p === "/api/yanmo/candidates" && c.o?.method === "POST").length, beforeMiss);
  assert.equal(els["#ycUrl"].value, "10.9999/missing", "keeps input on lookup miss");
  assert.match(toasts[toasts.length - 1], /没查到这篇论文/);
  await submit("https://example.com/post");
  assert.ok(calls.some((c) => c.p === "/api/yanmo/candidates" && c.o?.body?.action === "add-url" && c.o.body.url === "https://example.com/post"));
  await submit("not a link");
  assert.match(toasts[toasts.length - 1], /arXiv 编号或 DOI/);
});

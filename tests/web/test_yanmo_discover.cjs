// 研墨：科研看板的“查找论文”“候选清单”卡片。node --test tests/web/test_yanmo_discover.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function load() {
  const el = () => ({ hidden: false, textContent: "", innerHTML: "", tabIndex: 0, classList: { toggle() {} }, setAttribute() {}, remove() {}, focus() {} });
  const els = {};
  const document = {
    querySelector: (s) => (s === "#ydForm" || s === "#ycQ" ? null : (els[s] = els[s] || el())),
    querySelectorAll: () => [],
    addEventListener() {},
    activeElement: null,
  };
  const calls = [];
  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    api: (p) => { calls.push(p); return Promise.resolve(p.includes("/key") ? { has_key: false, hint: "" } : { items: [] }); },
  };
  const sandbox = {
    window: { PR, addEventListener() {} }, document, PR,
    location: { hash: "", pathname: "/research", search: "", href: "" },
    history: { state: null, replaceState() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    URLSearchParams, Map, Set,
  };
  sandbox.window.document = document;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/research/yanmo-discover.js"), "utf8").replace("})(window.PR);", "})(PR);"), sandbox);
  return { PR, calls };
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
  assert.ok(calls.includes("/api/yanmo/candidates"));
  assert.ok(calls.includes("/api/yanmo/discover/key"));
  assert.ok(!calls.some((c) => c.startsWith("/api/yanmo/discover?")), "no search until the user asks");
  assert.equal(PR.yanmoDiscover.state.tab, "board");
});

test("the OpenAlex key box stands out until a key is saved, and fallback notices offer to add one", () => {
  const { PR } = load();
  const d = PR.yanmoDiscover;
  assert.match(d.keyBoxHtml(), /OpenAlex Key 未填/);
  assert.match(d.keyBoxHtml(), /class="btn sm accent"[^>]*data-yd="key"/);
  d.state.key = { has_key: true, hint: "••••1234" };
  assert.match(d.keyBoxHtml(), /OpenAlex Key 已填（••••1234）/);
  assert.doesNotMatch(d.keyBoxHtml(), /accent/);
  Object.assign(d.state, { searched: true, results: [WORK], total: 1, page: 1, source: "crossref", notice: "额度用完了", why: "budget", key: { has_key: false, hint: "" } });
  assert.match(d.resultsHtml(), /yd-notice[\s\S]*data-yd="key"[^>]*>填 OpenAlex Key/);
  d.state.why = "down";
  assert.doesNotMatch(d.resultsHtml(), /data-yd="key"/, "a key doesn't help when OpenAlex is down");
  Object.assign(d.state, { why: "key", key: { has_key: true, hint: "••••1234" } });
  assert.match(d.resultsHtml(), /换一个 Key/);
});

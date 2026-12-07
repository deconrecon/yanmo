// 研墨：“AI 剖析”面板里的智能划线（阶段 4c）。node --test tests/web/test_yanmo_marks.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const read = (f) => fs.readFileSync(path.join(__dirname, "../../easyread/web/js/reader/" + f), "utf8");
const ANALYSIS = read("yanmo-analysis.js"), MARKS = read("yanmo-marks.js");
const MODELS = [{ id: "neon", label: "Neon", source: "agy", ready: true }];
const PLAN = { all: { chars: 36000, concise: 3, standard: 6, detailed: 9 }, sections: [{ id: "s3", label: "III 方法", level: 1, chars: 8800, concise: 1, standard: 2, detailed: 3 }] };
const ITEMS = [
  { id: "m1", key: "p1", anchor: "p1", page: 1, section: "I 引言", quote: "完全用注意力取代了循环结构", prefix: "Transformer ", suffix: "。", type: "key", why: "核心主张", model: "Neon" },
  { id: "m2", key: "p2", anchor: "p2", page: 3, section: "III 方法", quote: "每层两个子层", prefix: "", suffix: "", type: "method", why: "结构", model: "Neon" },
];

function storage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

async function load(marks, opts = {}) {
  const toasts = [], posts = [], commits = [], saved = [], focused = [], handlers = {}, doc = {}, kept = opts.storage || storage();
  const node = { innerHTML: "", hidden: false, isConnected: true, contains: (el) => !(el && el._outside),
    querySelector: (sel) => {
      if ((opts.nodeFields || {})[sel]) return opts.nodeFields[sel];
      const m = sel.match(/^\.ym-item\[data-id="([^"]+)"\]$/);
      if (m && node.innerHTML.includes('data-id="' + m[1] + '"')) {
        return { dataset: { id: m[1] }, classList: { add() {}, remove() {} }, focus() { focused.push(m[1]); }, scrollIntoView() {} };
      }
      return null;
    },
    querySelectorAll: () => [] };
  let uid = 0;
  const PR = {
    pid: "attn0001",
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: (n) => "<svg data-icon=\"" + n + "\"></svg>",
    toast: (html, action) => { toasts.push(action ? html + " [" + action.label + "]" : html); PR.lastAction = action; },
    state: { paper: { meta: { short_zh: "注意力" } }, reader: {} },
    commit: (op) => commits.push(op),
    saveNote: (n) => saved.push(n),
    uid: (p) => p + (++uid), nowIso: () => "2026-12-04T10:00:00+08:00",
    finishPaperChunks() {}, jumpTo: (id) => posts.push(["jump", id]),
    $: (sel) => (opts.fields || {})[sel] || null, $$: () => [],
    on: (name, fn) => { (handlers[name] = handlers[name] || []).push(fn); },
    openSide() {},
    yanmoTasks: { seen: () => false, refresh() {} },
    api: (p, o) => {
      if (o && o.method === "POST") { posts.push([p.replace(/^.*yanmo-marks/, ""), o.body]); return Promise.resolve(opts.post ? opts.post(p, o.body) : {}); }
      if (/yanmo-marks$/.test(p)) return Promise.resolve(typeof marks === "function" ? marks() : marks);
      return Promise.resolve({ deep: null, deep_run: null, map: null, map_run: null, models: MODELS, default: "neon", defaults: { deep: "neon", map: "neon" }, local_only: false });
    },
    ...(opts.pr || {}),
  };
  const sandbox = {
    window: { PR }, PR,
    document: { addEventListener: (name, fn) => { (doc[name] = doc[name] || []).push(fn); }, visibilityState: "visible", createElement: () => ({}), querySelector: () => null, ...(opts.doc || {}) },
    location: { search: opts.search || "", pathname: "/read/attn0001", hash: "" },
    history: { state: null, replaceState() {} },
    localStorage: kept,
    CSS: { escape: (s) => s, ...(opts.css || {}) },
    ...(opts.Highlight ? { Highlight: opts.Highlight } : {}),
    URLSearchParams, setTimeout: () => 1, clearTimeout() {},
    Date, JSON, Object, Math, isNaN, String, Array, encodeURIComponent,
  };
  vm.runInNewContext(ANALYSIS, sandbox);
  vm.runInNewContext(MARKS, sandbox);
  PR.yanmoAnalysis.render(node);
  await new Promise((r) => setImmediate(r));
  PR.yanmoAnalysis.open("marks");
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  const fire = (name, target) => (doc[name] || []).forEach((fn) => fn({ target, preventDefault() {} }));
  const button = (attrs, item) => ({ dataset: attrs, disabled: false,
    closest: (sel) => (sel === "[data-ym]" ? button(attrs, item) : sel === ".ym-item" && item ? { dataset: { id: item } } : null) });
  const click = async (attrs, item) => { fire("click", button(attrs, item)); for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };
  const press = async (key, target, extra = {}) => {
    const state = { prevented: false, stopped: false, immediate: false };
    const ev = { key, target, ...extra, preventDefault() { state.prevented = true; }, stopPropagation() { state.stopped = true; }, stopImmediatePropagation() { state.immediate = true; } };
    (doc.keydown || []).forEach((fn) => fn(ev));
    for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
    return state;
  };
  return { PR, M: PR.yanmoMarks.state, node, toasts, posts, commits, saved, focused, click, press, fire, handlers, storage: kept };
}

const DATA = { run: null, items: [], counts: { pending: 0, accepted: 0, rejected: 0 }, plan: PLAN, levels: ["concise", "standard", "detailed"], web: false, models: MODELS, default: "neon", local_only: false };

test("finding a quote tolerates spaces and punctuation and prefers the right occurrence", async () => {
  const { PR } = await load(DATA);
  const find = PR.yanmoMarks._findIn;
  assert.deepEqual([...find("甲乙丙丁。甲乙丙丁", "甲乙丙丁", "。")], [5, 9]);
  assert.deepEqual([...find("注意力 机制，让训练更容易并行。", "注意力机制让训练更容易并行")], [0, 15]);
  assert.equal(find("abc", "zzzz"), null);
});

test("the third tab shows the form with an estimate of the calls", async () => {
  const { node, posts } = await load(DATA);
  assert.match(node.innerHTML, /data-ya-view="marks" aria-selected="true"/);
  assert.match(node.innerHTML, /id="ymForm"/);
  assert.match(node.innerHTML, /大约调用 6 次模型，发约 36000 字正文/, "standard density over the whole paper");
  assert.match(node.innerHTML, /<option value="s3">III 方法<\/option>/);
  assert.match(node.innerHTML, /value="standard" checked/);
  assert.equal(posts.length, 0, "nothing starts by itself");
});

test("start sends the density, section and model; changing them updates the estimate", async () => {
  const cost = { textContent: "" };
  const r = await load(DATA, { fields: { "#ymModel": { value: "neon" } }, nodeFields: { "#ymCost": cost },
    post: () => ({ run: { state: "running", done: 1, total: 3, found: 4, model: "Neon", started: "" }, items: [] }) });
  r.fire("change", { id: "ymSection", value: "s3" });
  r.fire("change", { name: "ymLevel", value: "detailed" });
  assert.match(cost.textContent, /大约调用 3 次模型，发约 8800 字正文/);
  r.fire("submit", { id: "ymForm", querySelector: () => null });
  for (let i = 0; i < 3; i++) await new Promise((res) => setImmediate(res));
  assert.deepEqual(JSON.parse(JSON.stringify(r.posts.at(-1))), ["/start", { level: "detailed", section: "s3", model: "neon" }]);
  assert.match(r.node.innerHTML, /正在划线…第 1\/3 段，已提出 4 条/);
  assert.equal(r.storage.getItem("yanmo-marks-level"), "detailed", "the density is remembered");
});

test("pending marks are listed by section with filters and bulk actions", async () => {
  const { node } = await load({ ...DATA, items: ITEMS, counts: { pending: 2, accepted: 1, rejected: 0 }, run: { state: "done", found: 2 } });
  assert.doesNotMatch(node.innerHTML, /id="ymForm"/, "the list replaces the form");
  assert.match(node.innerHTML, /data-ym="again"/);
  assert.match(node.innerHTML, /<li class="ym-sec">I 引言<\/li>/);
  assert.match(node.innerHTML, /class="ym-item c-yellow"/);
  assert.match(node.innerHTML, /class="ym-item c-green"/);
  assert.match(node.innerHTML, /全部接受 2 条/);
  assert.match(node.innerHTML, /已接受 1 条，不要 0 条/);
});

test("accepting commits a highlight like a manual one, records it, and can be undone", async () => {
  const after = { ...DATA, items: [ITEMS[1]], counts: { pending: 1, accepted: 1, rejected: 0 } };
  const r = await load({ ...DATA, items: ITEMS, counts: { pending: 2 } }, { post: (p) => (/mark$/.test(p) ? after : {}) });
  await r.click({ ym: "accept" }, "m1");
  assert.equal(r.saved.length, 1);
  const note = r.saved[0];
  assert.deepEqual({ ...note, ai: { ...note.ai } }, { id: "n1", anchor: "p1", key: "p1", kind: "highlight", color: "yellow", body: "", created: "2026-12-04T10:00:00+08:00",
    ai: { model: "Neon", mark: "m1" }, start: 0, quote: "完全用注意力取代了循环结构", prefix: "Transformer ", suffix: "。" });
  const mark = r.posts.find((p) => p[0] === "/mark");
  assert.deepEqual(JSON.parse(JSON.stringify(mark[1])), { ids: ["m1"], status: "accepted", notes: { m1: "n1" } });
  assert.match(r.toasts.at(-1), /已划线 \[撤销\]/);
  assert.doesNotMatch(r.node.innerHTML, /data-id="m1"/, "the accepted one leaves the list");
  r.PR.lastAction.fn();
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(JSON.parse(JSON.stringify(r.commits.at(-1))), { op: "note_del", id: "n1" });
  assert.deepEqual(JSON.parse(JSON.stringify(r.posts.at(-1)[1])), { ids: ["m1"], status: "pending" });
});

test("the reason goes into the note only when asked", async () => {
  const r = await load({ ...DATA, items: ITEMS }, { fields: { "#ymWhy": { checked: true } }, post: () => ({ items: [] }) });
  await r.click({ ym: "accept-all" });
  assert.deepEqual(r.saved.map((n) => [n.color, n.body]), [["yellow", "核心主张"], ["green", "结构"]]);
  assert.match(r.toasts.at(-1), /已接受 2 条划线/);
});

test("filtering narrows the bulk actions; discarding can be undone", async () => {
  const r = await load({ ...DATA, items: ITEMS }, { post: (p, b) => ({ items: b.status === "rejected" ? [ITEMS[0]] : ITEMS }) });
  await r.click({ ym: "filter", type: "method" });
  assert.match(r.node.innerHTML, /接受这一类 1 条/);
  assert.doesNotMatch(r.node.innerHTML, /data-id="m1"/);
  await r.click({ ym: "reject-all" });
  assert.deepEqual(JSON.parse(JSON.stringify(r.posts.at(-1)[1])), { ids: ["m2"], status: "rejected" });
  assert.match(r.toasts.at(-1), /已去掉这条 \[撤销\]/);
});

test("a run in progress shows the part being read; web articles show the form", async () => {
  const r = await load({ ...DATA, run: { state: "running", done: 2, total: 6, found: 9, model: "Neon", started: "" } });
  assert.match(r.node.innerHTML, /正在划线…第 2\/6 段，已提出 9 条，用 Neon/);
  assert.match(r.node.innerHTML, /data-ym="cancel"/);
  assert.match(r.node.innerHTML, /data-ya-view="marks"[^>]*>智能划线 <span class="spin"/);
  const w = await load({ ...DATA, web: true });
  assert.match(w.node.innerHTML, /id="ymForm"/);
  assert.doesNotMatch(w.node.innerHTML, /暂时不能智能划线/);
});

test("web articles locate across iframe runs, preview in iframe CSS.highlights, accept with matching note fields, and jump", async () => {
  const makeRange = () => ({
    startContainer: null, startOffset: 0, endContainer: null, endOffset: 0,
    setStart(n, o) { this.startContainer = n; this.startOffset = o; },
    setEnd(n, o) { this.endContainer = n; this.endOffset = o; },
    cloneRange() { return { ...this }; },
  });
  class FakeHighlight { constructor(...ranges) { this.ranges = ranges; } }
  const mainHighlights = new Map(), frameHighlights = new Map();
  const frameDoc = { createRange: makeRange };
  let frameWin = { document: frameDoc, CSS: { highlights: frameHighlights }, Highlight: FakeHighlight };
  const n1 = { data: "长程智能体把大部分预算花在重读之前的上下文上。", ownerDocument: frameDoc };
  const n2 = { data: "保持工作记忆精简可以同时提升延迟和准确率。", ownerDocument: frameDoc };
  const enNode = { data: "We measured a 38% drop in token usage across twenty tasks.", ownerDocument: frameDoc };
  const webRoots = {
    "web-0002": { roots: [{ nodes: [n1] }, { nodes: [n2] }], side: "zh" },
    "web-0004": { roots: [{ nodes: [enNode] }], side: "en" },
  };
  const webItems = [
    { id: "wm1", key: "web-0002", anchor: "web-0002", page: 1, section: "为什么上下文重要", quote: "重读之前的上下文上。保持工作记忆精简", prefix: "预算花在", suffix: "可以同时提升", type: "key", why: "核心结论", model: "Neon" },
    { id: "wm2", key: "web-0004", anchor: "web-0004", page: 1, section: "为什么上下文重要", quote: "38% drop in token usage", prefix: "We measured a ", suffix: " across", type: "method", why: "量化证据", model: "Neon" },
  ];
  let remaining = [...webItems];
  const anchorTextNodes = (root) => (Array.isArray(root) ? root.flatMap((x) => x.nodes) : root.nodes);
  const fullText = (root) => anchorTextNodes(root).map((t) => t.data).join("");
  const r = await load({ ...DATA, web: true, items: remaining, counts: { pending: 2, accepted: 0, rejected: 0 } }, {
    css: { highlights: mainHighlights },
    Highlight: FakeHighlight,
    doc: { createRange: makeRange },
    pr: {
      anchorTextNodes,
      fullText,
      webContentWindow: () => frameWin,
      webMarkRoots: (id) => (frameWin ? webRoots[id] || null : null),
    },
    post: (p, b) => {
      if (/mark$/.test(p)) { remaining = remaining.filter((i) => !b.ids.includes(i.id)); return { items: remaining }; }
      return {};
    },
  });

  // 定位跨越 iframe 的两个 run，算出和手动划线一致的起点、终点、范围和边
  const atZh = r.PR.yanmoMarks._locate(webItems[0]);
  assert.deepEqual(JSON.parse(JSON.stringify({ side: atZh.side, start: atZh.start, end: atZh.end })), { side: "zh", start: 13, end: 31 });
  const rangeZh = r.PR.yanmoMarks._rangeOf(atZh);
  assert.equal(rangeZh.startContainer, n1);
  assert.equal(rangeZh.startOffset, 13);
  assert.equal(rangeZh.endContainer, n2);
  assert.equal(rangeZh.endOffset, 8);
  const atEn = r.PR.yanmoMarks._locate(webItems[1]);
  assert.deepEqual(JSON.parse(JSON.stringify({ side: atEn.side, start: atEn.start, end: atEn.end })), { side: "en", start: 14, end: 37 });

  // 预览画在 iframe 自己的 CSS.highlights 里，不在主文档
  assert.equal(frameHighlights.has("ym-yellow"), true);
  assert.equal(frameHighlights.has("ym-green"), true);
  assert.equal(mainHighlights.size, 0);

  // 跳到这条调用 PR.jumpTo 并在 iframe 里设 ym-focus
  await r.click({ ym: "go" }, "wm1");
  assert.deepEqual(JSON.parse(JSON.stringify(r.posts.at(-1))), ["jump", "b-web-0002"]);
  assert.equal(frameHighlights.has("ym-focus"), true);

  // 切到研墨风格（webContentWindow 变 null）时仍会清理之前画在 iframe 里的预览，再切回网页排版
  const savedWin = frameWin;
  frameWin = null;
  (r.handlers["web-layout"] || []).forEach((fn) => fn());
  assert.equal(frameHighlights.size, 0);
  frameWin = savedWin;
  (r.handlers["web-layout"] || []).forEach((fn) => fn());
  assert.equal(frameHighlights.has("ym-yellow"), true);

  // 接受已翻译段落（无 side）和未翻译段落（side: "en"），字段与手动划线一致
  await r.click({ ym: "accept" }, "wm1");
  await r.click({ ym: "accept" }, "wm2");
  assert.deepEqual(JSON.parse(JSON.stringify(r.saved[0])), {
    id: "n1", anchor: "web-0002", key: "web-0002", kind: "highlight", color: "yellow", body: "",
    created: "2026-12-04T10:00:00+08:00", ai: { model: "Neon", mark: "wm1" },
    start: 13, quote: "重读之前的上下文上。保持工作记忆精简", prefix: "长程智能体把大部分预算花在", suffix: "可以同时提升延迟和准确率。",
  });
  assert.deepEqual(JSON.parse(JSON.stringify(r.saved[1])), {
    id: "n2", anchor: "web-0004", key: "web-0004", kind: "highlight", color: "green", body: "",
    created: "2026-12-04T10:00:00+08:00", ai: { model: "Neon", mark: "wm2" },
    start: 14, quote: "38% drop in token usage", prefix: "We measured a ", suffix: " across twenty tasks.", side: "en",
  });
});

test("web preview degrades safely when the iframe lacks CSS Highlight API", async () => {
  const frameDoc = { createRange: () => ({ setStart() {}, setEnd() {} }) };
  const node = { data: "这是一段用来测试降级的网页正文内容。", ownerDocument: frameDoc };
  const webItems = [{ id: "wm1", key: "web-0002", anchor: "web-0002", page: 1, section: "", quote: "用来测试降级的网页正文", prefix: "", suffix: "", type: "key", why: "", model: "Neon" }];
  const r = await load({ ...DATA, web: true, items: webItems }, {
    pr: {
      anchorTextNodes: (root) => (Array.isArray(root) ? root.flatMap((x) => x.nodes) : root.nodes),
      fullText: (root) => (Array.isArray(root) ? root.flatMap((x) => x.nodes) : root.nodes).map((t) => t.data).join(""),
      webContentWindow: () => ({ document: frameDoc }),
      webMarkRoots: () => ({ roots: [{ nodes: [node] }], side: "zh" }),
    },
  });
  await r.click({ ym: "go" }, "wm1");
  assert.deepEqual(JSON.parse(JSON.stringify(r.posts.at(-1))), ["jump", "b-web-0002"]);
  r.PR.yanmoMarks.hidden();
});

test("when the filtered kind runs out the list goes back to all; empty kinds can't be picked", async () => {
  const r = await load({ ...DATA, items: ITEMS }, { post: () => ({ items: [ITEMS[0]] }) });
  await r.click({ ym: "filter", type: "method" });
  await r.click({ ym: "accept-all" });
  assert.match(r.node.innerHTML, /全部接受 1 条/, "back to all");
  assert.match(r.node.innerHTML, /data-id="m1"/);
  assert.match(r.node.innerHTML, /data-type="method" disabled/);
  assert.doesNotMatch(r.node.innerHTML, /data-type="key" disabled/);
});

test("keyboard review navigates with J/K and arrows, accepts with A/Enter, discards with R/X/Backspace, and advances focus", async () => {
  const m3 = { id: "m3", key: "p3", anchor: "p3", page: 4, section: "IV 实验", quote: "在 WMT 上达到 28.4", prefix: "", suffix: "", type: "limit", why: "结果", model: "Neon" };
  let remaining = [...ITEMS, m3];
  const r = await load({ ...DATA, items: remaining }, {
    post: (p, b) => {
      if (/\/mark$/.test(p)) {
        remaining = remaining.filter((x) => !b.ids.includes(x.id));
        return { items: remaining, counts: { pending: remaining.length, accepted: 0, rejected: 0 } };
      }
      return {};
    },
  });
  assert.match(r.node.innerHTML, /class="ym-kbd-hint"/);
  assert.match(r.node.innerHTML, /<ol class="ym-list" tabindex="0">/);
  assert.match(r.node.innerHTML, /data-id="m1" tabindex="-1"/);

  const inList = (id, extra) => ({
    closest: (sel) => {
      if (sel === ".ym-list") return {};
      if (sel === ".ym-item" && id) return { dataset: { id } };
      if (extra && sel === extra) return {};
      return null;
    },
  });

  // 清单获焦后按 J 选中第一条并定位正文，阻断事件传播不触发阅读页全局 J/K
  const s1 = await r.press("j", inList(""));
  assert.deepEqual(s1, { prevented: true, stopped: true, immediate: true });
  assert.deepEqual(JSON.parse(JSON.stringify(r.posts.at(-1))), ["jump", "b-p1"]);
  assert.equal(r.focused.at(-1), "m1");

  // ↓ 切到第二条，K 切回第一条
  await r.press("ArrowDown", inList("m1"));
  assert.deepEqual(JSON.parse(JSON.stringify(r.posts.at(-1))), ["jump", "b-p2"]);
  assert.equal(r.focused.at(-1), "m2");
  await r.press("k", inList("m2"));
  assert.equal(r.focused.at(-1), "m1");

  // A 接受 m1，焦点自动移到 m2 并定位正文
  const sA = await r.press("a", inList("m1"));
  assert.equal(sA.prevented, true);
  assert.equal(r.saved.length, 1);
  assert.equal(r.saved[0].anchor, "p1");
  assert.equal(r.focused.at(-1), "m2");
  assert.deepEqual(JSON.parse(JSON.stringify(r.posts.at(-1))), ["jump", "b-p2"]);

  // Backspace 不要 m2，焦点自动移到 m3
  const sR = await r.press("Backspace", inList("m2"));
  assert.equal(sR.prevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r.posts.find((p) => p[0] === "/mark" && p[1].status === "rejected")[1])), { ids: ["m2"], status: "rejected" });
  assert.equal(r.focused.at(-1), "m3");

  // 焦点在“不要”按钮上按 Enter 走不要而非接受
  const sEnterReject = await r.press("Enter", inList("m3", '[data-ym="reject"]'));
  assert.equal(sEnterReject.prevented, true);
  assert.equal(r.saved.length, 1, "Enter on Discard button must not accept");
  assert.equal(remaining.length, 0);
});

test("keyboard review stays inactive outside the list or inside inputs", async () => {
  const r = await load({ ...DATA, items: ITEMS });
  const outside = { _outside: true, closest: () => null };
  const input = { closest: (sel) => (sel.includes("input") ? {} : sel === ".ym-list" ? {} : null) };
  assert.equal((await r.press("j", outside)).prevented, false);
  assert.equal((await r.press("a", input)).prevented, false);
  assert.equal((await r.press("x", { closest: () => null })).prevented, false);
  assert.equal(r.posts.length, 0);
  assert.equal(r.saved.length, 0);
});

// 研墨：登录后导入 X 帖子时自动收集评论（electron/yanmo-x-replies.cjs 与 yanmo-web-login.cjs 挂接）。
// node --test tests/desktop/test_yanmo_x_replies.cjs
const assert = require("node:assert/strict");
const http = require("node:http");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");
const {
  WORLD_ID,
  xStatusId,
  collectXReplies,
  sanitizeReply,
  sanitizeReplies,
  parseTweetArticle,
  findFocalArticle,
  parseLikes,
} = require("../../electron/yanmo-x-replies.cjs");
const { registerWebLogin } = require("../../electron/yanmo-web-login.cjs");

function makeReply(id, text, extra = {}) {
  return Object.assign({
    id: String(id),
    text,
    author: { name: "User " + id, screen_name: "user_" + id },
    likes: 5,
    created_timestamp: 1764672570,
  }, extra);
}

function fakeWc(responses) {
  let i = 0;
  const calls = [];
  const wc = {
    destroyed: false,
    calls,
    isDestroyed() { return wc.destroyed; },
    async executeJavaScriptInIsolatedWorld(world, scripts) {
      const code = scripts && scripts[0] ? scripts[0].code : "";
      calls.push({ world, code });
      if (i >= responses.length) throw new Error(`Unexpected isolated-world call #${i + 1}`);
      const next = responses[i++];
      return typeof next === "function" ? next(code, i - 1) : next;
    },
  };
  return wc;
}

// ---------- 迷你假 DOM（用于直接测 parseTweetArticle / findFocalArticle） ----------

function matchSimple(node, part) {
  if (!node || node.nodeType !== 1) return false;
  const tagMatch = part.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch && String(node.tagName || "").toUpperCase() !== tagMatch[0].toUpperCase()) return false;
  const attrRe = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
  let m;
  while ((m = attrRe.exec(part)) !== null) {
    const val = node.getAttribute(m[1]);
    if (m[2] === undefined) {
      if (val === null || val === undefined) return false;
    } else if (val !== m[2]) {
      return false;
    }
  }
  return true;
}

function matchSelector(node, selector) {
  return selector.split(",").some((group) => {
    const parts = group.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return false;
    if (!matchSimple(node, parts[parts.length - 1])) return false;
    let cur = node.parentElement;
    for (let idx = parts.length - 2; idx >= 0; idx--) {
      while (cur && !matchSimple(cur, parts[idx])) cur = cur.parentElement;
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  });
}

function textNode(value) {
  return { nodeType: 3, nodeValue: String(value), parentElement: null };
}

function el(tag, attrs = {}, children = []) {
  const attrMap = Object.assign({}, attrs);
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    parentElement: null,
    childNodes: [],
    style: {},
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrMap, k) ? String(attrMap[k]) : null; },
    setAttribute(k, v) { attrMap[k] = String(v); },
    removeAttribute(k) { delete attrMap[k]; },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(sel) {
      const found = [];
      const walk = (n) => {
        for (const c of n.childNodes || []) {
          if (c.nodeType === 1) {
            if (matchSelector(c, sel)) found.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return found;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    get textContent() {
      let out = "";
      for (const c of this.childNodes) out += c.nodeType === 3 ? c.nodeValue : (c.textContent || "");
      return out;
    },
  };
  for (const child of children) {
    const item = typeof child === "string" ? textNode(child) : child;
    item.parentElement = node;
    node.childNodes.push(item);
  }
  return node;
}

// ---------- 1. 认链接 ----------

test("xStatusId: recognizes X/Twitter status URLs and rejects other pages", () => {
  assert.equal(xStatusId("https://x.com/ada/status/1234567890"), "1234567890");
  assert.equal(xStatusId("https://www.x.com/ada/status/1234567890?s=20"), "1234567890");
  assert.equal(xStatusId("https://twitter.com/ada/status/9876543210/photo/1"), "9876543210");
  assert.equal(xStatusId("https://www.twitter.com/i/web/status/42"), "42");
  assert.equal(xStatusId("https://mobile.x.com/i/status/1001"), "1001");
  assert.equal(xStatusId("https://mobile.twitter.com/alice_1/statuses/2002"), "2002");

  for (const nonStatus of [
    "https://x.com/ada",
    "https://x.com/search?q=yanmo",
    "https://x.com/home",
    "https://x.com/ada/status/not-digits",
    "https://example.com/ada/status/1234567890",
    "https://fxtwitter.com/ada/status/1234567890",
    "javascript:alert(1)",
    "",
    null,
  ]) {
    assert.equal(xStatusId(nonStatus), null, String(nonStatus));
  }
});

// ---------- 2. 收集循环：去重保序、收满 20 条、end、底部连续 3 次、超时、必回顶部 ----------

test("collectXReplies: deduplicates in order, stops at max=20, reports progress, scrolls back to top", async () => {
  const batch1 = Array.from({ length: 12 }, (_, idx) => makeReply(1001 + idx, `reply ${idx + 1}`));
  const batch2 = Array.from({ length: 12 }, (_, idx) => makeReply(1010 + idx, `reply dup/new ${idx + 1}`));
  const wc = fakeWc([
    { found: true, focalBottom: 420, focalPos: 0, useTranslate: true },
    { scrollY: 220 },
    { items: batch1, end: false, atBottom: false },
    { scrollY: 900 },
    { items: batch2, end: false, atBottom: false },
    true,
    { found: true, focalBottom: 420, focalPos: 0, useTranslate: true },
  ]);
  const waits = [];
  const progress = [];
  const res = await collectXReplies(wc, "9000", {
    max: 20,
    sleep: async (ms) => { waits.push(ms); },
    onProgress: (n) => progress.push(n),
  });
  assert.equal(Array.isArray(res), true);
  assert.equal(res.length, 20);
  assert.deepEqual(res.map((r) => r.id), Array.from({ length: 20 }, (_, idx) => String(1001 + idx)));
  assert.equal(res[9].text, "reply 10", "first occurrence kept when deduplicating");
  assert.deepEqual(progress, [12, 20]);
  assert.deepEqual(waits, [1200, 700, 600]);
  assert.ok(wc.calls.every((c) => c.world === WORLD_ID));
  assert.match(wc.calls.at(-2).code, /window\.scrollTo\(0,\s*0\)/);
  assert.match(wc.calls.at(-1).code, /data-yanmo-focal/);
});

test("collectXReplies: stops on end marker and scrolls back to top", async () => {
  const wc = fakeWc([
    { found: true, focalBottom: 400, focalPos: 0, useTranslate: false },
    { scrollY: 200 },
    { items: [makeReply("2001", "first"), makeReply("2002", "second")], end: true, atBottom: false },
    true,
    { found: true },
  ]);
  const res = await collectXReplies(wc, "9000", { sleep: async () => {} });
  assert.deepEqual(res.map((r) => r.id), ["2001", "2002"]);
  assert.equal(wc.calls.length, 5);
  assert.match(wc.calls[3].code, /window\.scrollTo\(0,\s*0\)/);
});

test("collectXReplies: stops after 3 consecutive bottom reads with no new replies and waits for focal on return", async () => {
  const wc = fakeWc([
    { found: true, focalBottom: 300, focalPos: 0, useTranslate: true },
    { scrollY: 150 },
    { items: [makeReply("3001", "only one")], end: false, atBottom: true },
    { scrollY: 830 },
    { items: [makeReply("3001", "only one")], end: false, atBottom: true },
    { scrollY: 830 },
    { items: [], end: false, atBottom: true },
    { scrollY: 830 },
    { items: [], end: false, atBottom: true },
    true,
    { found: false },
    { found: true },
  ]);
  const waits = [];
  const res = await collectXReplies(wc, "9000", { sleep: async (ms) => { waits.push(ms); } });
  assert.deepEqual(res.map((r) => r.id), ["3001"]);
  assert.deepEqual(waits, [1200, 700, 700, 700, 200, 600]);
  assert.equal(wc.calls.length, 12);
});

test("collectXReplies: stops on timeout and still scrolls back to top", async () => {
  let clock = 0;
  const wc = fakeWc([
    { found: true, focalBottom: 300, focalPos: 0, useTranslate: true },
    { scrollY: 100 },
    { items: [makeReply("4001", "a")], end: false, atBottom: false },
    { scrollY: 780 },
    { items: [makeReply("4002", "b")], end: false, atBottom: false },
    { scrollY: 1460 },
    { items: [makeReply("4003", "c")], end: false, atBottom: false },
    true,
    { found: true },
  ]);
  const res = await collectXReplies(wc, "9000", {
    timeoutMs: 2000,
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
  });
  assert.deepEqual(res.map((r) => r.id), ["4001", "4002", "4003"]);
  assert.match(wc.calls.at(-2).code, /window\.scrollTo\(0,\s*0\)/);
  assert.match(wc.calls.at(-1).code, /data-yanmo-focal/);
});

// ---------- 3. 异常与边界：找不到主帖、脚本报错、窗口销毁 ----------

test("collectXReplies: returns null when focal post is not found", async () => {
  const wc = fakeWc([{ found: false, focalBottom: 0, focalPos: 0, useTranslate: false }]);
  const res = await collectXReplies(wc, "9000", { sleep: async () => {} });
  assert.equal(res, null);
  assert.equal(wc.calls.length, 1);
});

test("collectXReplies: returns clipped reason string on script error and scrolls back to top", async () => {
  const wc = fakeWc([
    { found: true, focalBottom: 300, focalPos: 0, useTranslate: true },
    { scrollY: 100 },
    () => { throw new Error("DOM boom: " + "x".repeat(400)); },
    true,
    { found: true },
  ]);
  const res = await collectXReplies(wc, "9000", { sleep: async () => {} });
  assert.equal(typeof res, "string");
  assert.ok(res.startsWith("DOM boom: "));
  assert.equal(res.length, 300);
  assert.match(wc.calls.at(-2).code, /window\.scrollTo\(0,\s*0\)/);
});

test("collectXReplies: throws when webContents is destroyed mid-collection", async () => {
  const wc1 = fakeWc([
    { found: true, focalBottom: 300, focalPos: 0, useTranslate: true },
    { scrollY: 100 },
  ]);
  await assert.rejects(
    () => collectXReplies(wc1, "9000", { sleep: async () => { wc1.destroyed = true; } }),
    /Window closed/,
  );

  const wc2 = fakeWc([
    () => { wc2.destroyed = true; throw new Error("Render frame was disposed"); },
  ]);
  await assert.rejects(
    () => collectXReplies(wc2, "9000", { sleep: async () => {} }),
    /Render frame was disposed/,
  );
});

// ---------- 4. 返回值校验 ----------

test("sanitizeReply / sanitizeReplies: drops invalid entries and enforces schema and limits", () => {
  assert.equal(sanitizeReply(null), null);
  assert.equal(sanitizeReply({ id: "not-digits", text: "hi" }), null);
  assert.equal(sanitizeReply({ id: "123", text: "   ", author: { name: "A", screen_name: "a" } }), null);

  const cleaned = sanitizeReply({
    id: "1234567890",
    text: "line 1\r\nline 2",
    author: { name: "  Ada  ", screen_name: "@ada_lovelace" },
    likes: 12,
    created_timestamp: 1764672570.9,
    media: {
      photos: [
        { url: "http://insecure.example.com/1.jpg" },
        { url: "javascript:alert(1)" },
        { url: "https://pbs.twimg.com/media/1.jpg" },
        { url: "https://pbs.twimg.com/media/1.jpg" },
        { url: "https://pbs.twimg.com/media/2.jpg" },
        { url: "https://pbs.twimg.com/media/3.jpg" },
        { url: "https://pbs.twimg.com/media/4.jpg" },
        { url: "https://pbs.twimg.com/media/5.jpg" },
      ],
    },
    extraEvilField: "should not pass",
  });
  assert.deepEqual(cleaned, {
    id: "1234567890",
    text: "line 1\nline 2",
    author: { name: "Ada", screen_name: "ada_lovelace" },
    likes: 12,
    created_timestamp: 1764672570,
    media: {
      photos: [
        { url: "https://pbs.twimg.com/media/1.jpg" },
        { url: "https://pbs.twimg.com/media/2.jpg" },
        { url: "https://pbs.twimg.com/media/3.jpg" },
        { url: "https://pbs.twimg.com/media/4.jpg" },
      ],
    },
  });

  const badTypes = sanitizeReply({
    id: "222",
    text: "ok",
    author: { name: 42, screen_name: "bad/handle" },
    likes: "123",
    created_timestamp: -1,
    media: { photos: [{ url: "http://example.com/no.jpg" }] },
  });
  assert.deepEqual(badTypes, {
    id: "222",
    text: "ok",
    author: { name: "", screen_name: "" },
    likes: null,
    created_timestamp: null,
  });
  assert.equal("media" in badTypes, false);

  const list = sanitizeReplies([
    { id: "bad", text: "drop" },
    { id: "1", text: "first" },
    { id: "1", text: "duplicate" },
    { id: "2", text: "second" },
  ], 10);
  assert.deepEqual(list.map((x) => [x.id, x.text]), [["1", "first"], ["2", "second"]]);
});

// ---------- 5. 页面解析函数（假节点） ----------

test("parseTweetArticle: parses author, id, emoji/links, likes, and ignores quoted media & ads", () => {
  assert.equal(parseLikes("1,234 Likes. Like"), 1234);
  assert.equal(parseLikes("762 喜欢次数。喜欢"), 762);
  assert.equal(parseLikes("Like"), null);

  const quotedArticle = el("article", { "data-testid": "tweet", tabindex: "0" }, [
    el("div", { "data-testid": "User-Name" }, [
      el("a", { href: "/quoted" }, ["Quoted User"]),
      el("a", { href: "/quoted" }, ["@quoted"]),
    ]),
    el("a", { href: "/quoted/status/888888" }, [
      el("time", { datetime: "2024-01-01T00:00:00.000Z" }),
    ]),
    el("div", { "data-testid": "tweetText" }, ["Quoted text"]),
    el("div", { "data-testid": "tweetPhoto" }, [
      el("img", { src: "https://pbs.twimg.com/media/quoted-article.jpg" }),
    ]),
    el("button", { "data-testid": "like", "aria-label": "9,999 Likes. Like" }),
  ]);

  const quotedCard = el("div", { role: "link", tabindex: "0" }, [
    el("div", { "data-testid": "tweetPhoto" }, [
      el("img", { src: "https://pbs.twimg.com/media/quoted-card.jpg" }),
    ]),
  ]);

  const replyArticle = el("article", { "data-testid": "tweet", tabindex: "0" }, [
    el("div", { "data-testid": "User-Name" }, [
      el("a", { href: "/alice_dev" }, ["Alice ", el("img", { alt: "✨" })]),
      el("a", { href: "/alice_dev" }, ["@alice_dev"]),
      el("a", { href: "/alice_dev/status/999001" }, [
        el("time", { datetime: "2025-12-02T10:49:30.000Z" }),
      ]),
    ]),
    el("div", { "data-testid": "tweetText" }, [
      "好文 ",
      el("img", { alt: "🔥" }),
      el("br"),
      el("a", { href: "https://t.co/short" }, [
        el("span", {}, ["https://example.com/long"]),
        el("span", {}, ["…"]),
      ]),
    ]),
    el("div", { "data-testid": "tweetPhoto" }, [
      el("img", { src: "https://pbs.twimg.com/media/own.jpg" }),
      el("img", { src: "http://example.com/skip-http.jpg" }),
    ]),
    // 视频播放器内部的 placementTracking 不算广告
    el("div", { "data-testid": "placementTracking" }, [el("div", {}, ["video"])]),
    quotedArticle,
    quotedCard,
    el("button", { "data-testid": "like", "aria-label": "1,234 Likes. Like" }),
  ]);

  const parsed = parseTweetArticle(replyArticle, "555000");
  assert.deepEqual(parsed, {
    id: "999001",
    text: "好文 🔥\nhttps://example.com/long",
    author: { name: "Alice ✨", screen_name: "alice_dev" },
    likes: 1234,
    created_timestamp: 1764672570,
    media: { photos: [{ url: "https://pbs.twimg.com/media/own.jpg" }] },
  });

  // 主帖自身跳过
  assert.equal(parseTweetArticle(replyArticle, "999001"), null);

  // 整条包在 placementTracking 里的推广跳过
  const adArticle = el("article", { "data-testid": "tweet", tabindex: "0" }, [
    el("a", { href: "/brand/status/777" }, [el("time", { datetime: "2025-12-02T10:49:30.000Z" })]),
    el("div", { "data-testid": "tweetText" }, ["Buy now"]),
  ]);
  el("div", { "data-testid": "placementTracking" }, [adArticle]);
  assert.equal(parseTweetArticle(adArticle, "555000"), null);

  // 无正文无图跳过
  const emptyArticle = el("article", { "data-testid": "tweet", tabindex: "0" }, [
    el("a", { href: "/bob/status/778" }, [el("time", { datetime: "2025-12-02T10:49:30.000Z" })]),
  ]);
  assert.equal(parseTweetArticle(emptyArticle, "555000"), null);

  // findFocalArticle：优先 tabindex=-1，其次按 statusId 找非引用时间链接
  const docWithTab = el("div", {}, [
    el("article", { "data-testid": "tweet", tabindex: "0" }, [
      el("a", { href: "/a/status/111" }, [el("time")]),
    ]),
    el("article", { "data-testid": "tweet", tabindex: "-1" }, [
      el("a", { href: "/a/status/222" }, [el("time")]),
    ]),
  ]);
  assert.equal(findFocalArticle(docWithTab, "111").getAttribute("tabindex"), "-1");

  const targetArt = el("article", { "data-testid": "tweet", tabindex: "0" }, [
    el("a", { href: "/a/status/333" }, [el("time")]),
  ]);
  const docFallback = el("div", {}, [
    el("article", { "data-testid": "tweet", tabindex: "0" }, [
      el("a", { href: "/b/status/444" }, [el("time")]),
      el("article", { "data-testid": "tweet", tabindex: "0" }, [
        el("a", { href: "/a/status/333" }, [el("time")]),
      ]),
    ]),
    targetArt,
  ]);
  assert.equal(findFocalArticle(docFallback, "333"), targetArt);
});

// ---------- 6. importPage() 挂接 ----------

function fakeElectron(isolatedHandler) {
  const sessions = new Map();
  const views = [];
  const session = {
    fromPartition(name) {
      if (!sessions.has(name)) {
        const s = new EventEmitter();
        Object.assign(s, {
          setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
          clearStorageData: async () => {}, clearCache: async () => {},
        });
        sessions.set(name, s);
      }
      return sessions.get(name);
    },
  };
  class WebContentsView {
    constructor(opts) {
      this.opts = opts;
      const wc = new EventEmitter();
      let url = "";
      Object.assign(wc, {
        sent: [], closed: false,
        loadURL(u) { url = u; }, loadFile() {},
        getURL: () => url, getTitle: () => "X Post", isLoading: () => false, isDestroyed: () => wc.closed,
        setWindowOpenHandler() {}, send(ch, data) { wc.sent.push([ch, data]); },
        reload() {}, stop() {}, close() { wc.closed = true; },
        navigationHistory: { canGoBack: () => false, canGoForward: () => false, goBack() {}, goForward() {} },
        executeJavaScriptInIsolatedWorld: async (world, scripts) => isolatedHandler(world, scripts, url),
      });
      this.webContents = wc;
      views.push(this);
    }
    setBounds() {}
  }
  class BaseWindow extends EventEmitter {
    constructor() { super(); this.contentView = { addChildView() {} }; }
    getContentBounds() { return { width: 1000, height: 800 }; }
    isDestroyed() { return false; } isMinimized() { return false; } focus() {} setTitle() {}
  }
  return { electron: { BaseWindow, WebContentsView, session }, views };
}

test("importPage: collects X replies and pushes progress for X status URL, skips for other URLs", async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ url: req.url, body: body ? JSON.parse(body) : null });
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/api/library") return res.end(JSON.stringify({ token: "t0k" }));
      if (req.url === "/api/yanmo/web/page") return res.end(JSON.stringify({ id: "p1", new: true, queued: false }));
      res.statusCode = 404; res.end("{}");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    let queue = [];
    const fake = fakeElectron((world, scripts) => {
      assert.equal(world, WORLD_ID);
      const code = scripts[0].code;
      if (!queue.length) throw new Error("Unexpected eval: " + code.slice(0, 60));
      const next = queue.shift();
      return typeof next === "function" ? next(code) : next;
    });
    const handlers = new Map();
    const main = {};
    registerWebLogin({
      electron: fake.electron,
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
      trustedWindow: (e) => { if (e.sender !== main) throw new Error("Untrusted"); },
      getBackendUrl: () => `http://127.0.0.1:${server.address().port}`,
      openPaper: () => {},
      xRepliesOptions: { sleep: async () => {} },
    });
    const call = (name, sender, ...args) => handlers.get(name)({ sender }, ...args);

    // 1) X 帖子链接：带 x_replies 且推送进度
    call("yanmo:web-login-open", main, { url: "https://x.com/ada/status/555001", options: { translate: false } });
    const [bar] = fake.views;
    queue = [
      { found: true, focalBottom: 500, focalPos: 0, useTranslate: true },
      { scrollY: 300 },
      { items: [makeReply("555002", "great"), makeReply("555003", "thanks")], end: true, atBottom: false },
      true,
      { found: true },
      (code) => { assert.equal(code, "document.documentElement.outerHTML"); return '<html><body><article data-yanmo-focal="">main</article></body></html>'; },
    ];
    await call("yanmo:web-bar-import", bar.webContents);
    const xPost = seen.filter((s) => s.url === "/api/yanmo/web/page")[0].body;
    assert.equal(Array.isArray(xPost.x_replies), true);
    assert.deepEqual(xPost.x_replies.map((r) => r.id), ["555002", "555003"]);
    const counts = bar.webContents.sent.filter(([ch]) => ch === "yanmo:web-state").map(([, st]) => st.repliesCount);
    assert.deepEqual(counts, [0, 2, null]);

    // 2) 非 X 链接：不收评论，请求体不带 x_replies
    bar.webContents.sent.length = 0;
    call("yanmo:web-login-open", main, { url: "https://example.com/article/1", options: { translate: false } });
    bar.webContents.sent.length = 0;
    queue = [
      (code) => { assert.equal(code, "document.documentElement.outerHTML"); return "<html><body><p>normal</p></body></html>"; },
    ];
    await call("yanmo:web-bar-import", bar.webContents);
    const otherPost = seen.filter((s) => s.url === "/api/yanmo/web/page")[1].body;
    assert.equal("x_replies" in otherPost, false);
    assert.equal(bar.webContents.sent.length, 0);

    // 3) X 帖子但找不到主帖：请求体不带 x_replies，导入照常
    call("yanmo:web-login-open", main, { url: "https://x.com/ada/status/555099", options: { translate: false } });
    queue = [
      { found: false, focalBottom: 0, focalPos: 0, useTranslate: false },
      "<html><body><p>login wall</p></body></html>",
    ];
    await call("yanmo:web-bar-import", bar.webContents);
    const missingFocalPost = seen.filter((s) => s.url === "/api/yanmo/web/page")[2].body;
    assert.equal("x_replies" in missingFocalPost, false);
  } finally {
    server.close();
  }
});

test("extractAuthor: display name that is plain text (not a link) falls back to the text before @handle", () => {
  const { extractAuthor } = require("../../electron/yanmo-x-replies.cjs");
  const article = el("article", { "data-testid": "tweet", tabindex: "0" }, [
    el("div", { "data-testid": "User-Name" }, [
      el("div", { dir: "ltr" }, [el("span", {}, ["Example Author"])]),
      el("div", { dir: "ltr" }, [el("span", {}, ["@example_author"]), el("span", {}, ["·"]),
        el("a", { href: "/example_author/status/123" }, [el("time", { datetime: "2026-12-02T10:49:30.000Z" }, ["Dec 2"])])]),
    ]),
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(extractAuthor(article))), { name: "Example Author", screen_name: "example_author" });
});

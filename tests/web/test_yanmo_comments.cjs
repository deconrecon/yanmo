// 研墨：评论区折叠显示（yanmo-comments.js）。node --test tests/web/test_yanmo_comments.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const COMMENTS_JS = fs.readFileSync(
  path.join(__dirname, "../../easyread/web/js/reader/yanmo-comments.js"),
  "utf8",
);

function makeSamplePaper(commentsFrom) {
  const meta = {
    source_type: "web",
    title_en: "A long thread on model evaluation",
    title_zh: "关于模型评测的长帖",
    target: "zh",
  };
  if (commentsFrom !== undefined) meta.comments_from = commentsFrom;
  const blocks = [
    { id: "web-0001", type: "para", en: "Main post paragraph 1.", zh: "主帖第一段。" },
    { id: "web-0002", type: "para", en: "Main post paragraph 2.", zh: "主帖第二段。" },
    { id: "web-0003", type: "heading", level: 2, en: "Replies", zh: "评论" },
    { id: "web-0004", type: "para", en: "@alice: Great point.", zh: "@alice：说得好。" },
    { id: "web-0005", type: "para", en: "@bob: Agreed.", zh: "@bob：同意。" },
  ];
  return { meta, blocks };
}

function loadComments(opts = {}) {
  const paper = opts.paper || makeSamplePaper("commentsFrom" in opts ? opts.commentsFrom : "web-0003");
  const order = {};
  (paper.blocks || []).forEach((b, i) => { order[b.id] = i; });
  const lsData = new Map(Object.entries(opts.ls || {}));
  const calls = [];
  const savePrefsCalls = [];
  const centered = [];
  const docListeners = new Map();
  const barNode = { id: "ym-comments-bar", dataset: {} };

  const PR = {
    pid: opts.pid || "xpost001",
    state: { paper, reader: {} },
    order: "order" in opts ? opts.order : order,
    prefs: { ...(opts.prefs || {}) },
    store: { mode: opts.mode || "server" },
    editingKey: opts.editingKey || null,
    t: (s) => s,
    esc: (s) => String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    ls: {
      get(k, d) { return lsData.has(k) ? lsData.get(k) : d; },
      set(k, v) { lsData.set(k, v); calls.push(["ls.set", k, v]); return true; },
    },
    savePrefs(section, obj) {
      savePrefsCalls.push({ section, obj });
      calls.push(["savePrefs", section, obj]);
    },
    rerenderKeepingPlace() { calls.push(["rerenderKeepingPlace"]); },
    webSyncComments() { calls.push(["webSyncComments"]); },
    applyMarks() { calls.push(["applyMarks"]); },
    renderMargin() { calls.push(["renderMargin"]); },
    renderDrawer() { calls.push(["renderDrawer"]); },
    readingBlock: () => opts.readingBlock || "web-0001",
    currentBlock: () => opts.currentBlock || null,
    setCurrent(id) { calls.push(["setCurrent", id]); },
    centerOn(el, instant) { centered.push({ el, instant }); calls.push(["centerOn", el.id, !!instant]); },
    webContentWindow: () => opts.webWin || null,
  };

  const document = {
    body: { classList: { contains: () => !!opts.drawerOpen } },
    getElementById(id) { return id === "ym-comments-bar" ? barNode : null; },
    querySelector(sel) { return sel === "#paper .ym-comments-bar" ? barNode : null; },
    addEventListener(type, fn) {
      (docListeners.get(type) || docListeners.set(type, []).get(type)).push(fn);
    },
  };

  const sandbox = { window: { PR }, PR, document };
  vm.runInNewContext(COMMENTS_JS, sandbox);
  return {
    PR,
    lsData,
    calls,
    savePrefsCalls,
    centered,
    barNode,
    dispatchClick(target) {
      const event = { target, prevented: false, preventDefault() { this.prevented = true; } };
      for (const fn of docListeners.get("click") || []) fn(event);
      return event;
    },
  };
}

test("commentsFrom returns empty string when comments_from is missing, empty, or not in order", () => {
  const noField = loadComments({ commentsFrom: undefined });
  assert.equal(noField.PR.commentsFrom(), "");
  assert.equal(noField.PR.isCommentBlock("web-0003"), false);
  assert.equal(noField.PR.commentsHidden(), false);
  assert.equal(noField.PR.commentsBarHtml(), "");

  const empty = loadComments({ commentsFrom: "" });
  assert.equal(empty.PR.commentsFrom(), "");
  assert.equal(empty.PR.commentsBarHtml(), "");

  const dangling = loadComments({ commentsFrom: "web-9999" });
  assert.equal(dangling.PR.commentsFrom(), "");
  assert.equal(dangling.PR.isCommentBlock("web-0003"), false);
  assert.equal(dangling.PR.commentsHidden(), false);
});

test("isCommentBlock respects block order boundary around comments_from", () => {
  const { PR } = loadComments({ commentsFrom: "web-0003" });
  assert.equal(PR.commentsFrom(), "web-0003");
  assert.equal(PR.isCommentBlock("web-0001"), false);
  assert.equal(PR.isCommentBlock("web-0002"), false);
  assert.equal(PR.isCommentBlock("web-0003"), true);
  assert.equal(PR.isCommentBlock("web-0004"), true);
  assert.equal(PR.isCommentBlock("web-0005"), true);
  assert.equal(PR.isCommentBlock("web-missing"), false);
});

test("preference lookup prioritizes PR.prefs over PR.ls fallback", () => {
  const fallbackHide = loadComments({
    pid: "p42",
    ls: { "easyread-web-comments-p42": "hide" },
  });
  assert.equal(fallbackHide.PR.commentsHidden(), true);
  assert.equal(fallbackHide.PR.hiddenComment("web-0002"), false);
  assert.equal(fallbackHide.PR.hiddenComment("web-0003"), true);
  assert.equal(fallbackHide.PR.hiddenComment("web-0005"), true);

  const prefsWinsShow = loadComments({
    pid: "p42",
    prefs: { web_comments_p42: "show" },
    ls: { "easyread-web-comments-p42": "hide" },
  });
  assert.equal(prefsWinsShow.PR.commentsHidden(), false);
  assert.equal(prefsWinsShow.PR.hiddenComment("web-0003"), false);

  const prefsWinsHide = loadComments({
    pid: "p42",
    prefs: { web_comments_p42: "hide" },
    ls: { "easyread-web-comments-p42": "show" },
  });
  assert.equal(prefsWinsHide.PR.commentsHidden(), true);
});

test("setCommentsHidden saves preference, rerenders, syncs web view, and refreshes marks/margin", () => {
  const env = loadComments({ pid: "p99", mode: "server", readingBlock: "web-0001" });
  env.PR.setCommentsHidden(true);

  assert.equal(env.PR.prefs.web_comments_p99, "hide");
  assert.equal(env.lsData.get("easyread-web-comments-p99"), "hide");
  assert.deepEqual(
    JSON.parse(JSON.stringify(env.savePrefsCalls)),
    [{ section: "reader", obj: { web_comments_p99: "hide" } }],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(env.calls.map((c) => c[0]))),
    ["ls.set", "savePrefs", "rerenderKeepingPlace", "webSyncComments", "applyMarks", "renderMargin"],
  );
  assert.equal(env.centered.length, 0);

  // 离线模式不调 savePrefs
  const staticEnv = loadComments({ pid: "p99", mode: "static" });
  staticEnv.PR.setCommentsHidden(true);
  assert.equal(staticEnv.PR.prefs.web_comments_p99, "hide");
  assert.equal(staticEnv.lsData.get("easyread-web-comments-p99"), "hide");
  assert.equal(staticEnv.savePrefsCalls.length, 0);
});

test("setCommentsHidden skips while editing translation and scrolls bar into view when hiding from comments", () => {
  const editing = loadComments({ editingKey: "web-0004" });
  editing.PR.setCommentsHidden(true);
  assert.equal(editing.PR.commentsHidden(), false);
  assert.equal(editing.calls.length, 0);

  const inComments = loadComments({ readingBlock: "web-0004", currentBlock: "web-0004" });
  inComments.PR.setCommentsHidden(true);
  assert.equal(inComments.PR.commentsHidden(), true);
  assert.equal(inComments.centered.length, 1);
  assert.equal(inComments.centered[0].el, inComments.barNode);
  assert.equal(inComments.centered[0].instant, true);
  assert.ok(inComments.calls.some((c) => c[0] === "setCurrent" && c[1] === null));
});

test("commentsBarHtml renders appropriate labels in both states and click handler toggles", () => {
  const env = loadComments({ pid: "p7" });

  const shownHtml = env.PR.commentsBarHtml();
  assert.match(shownHtml, /class="ym-comments-bar"/);
  assert.doesNotMatch(shownHtml, /\bblk\b/);
  assert.match(shownHtml, /隐藏评论/);
  assert.doesNotMatch(shownHtml, /评论已隐藏/);
  assert.doesNotMatch(shownHtml, /显示评论/);

  const clickToHide = env.dispatchClick({ closest: (sel) => (sel === "[data-ym-comments-toggle]" ? {} : null) });
  assert.equal(clickToHide.prevented, true);
  assert.equal(env.PR.commentsHidden(), true);

  const hiddenHtml = env.PR.commentsBarHtml();
  assert.match(hiddenHtml, /ym-comments-bar/);
  assert.match(hiddenHtml, /评论已隐藏/);
  assert.match(hiddenHtml, /显示评论/);
  assert.doesNotMatch(hiddenHtml, /隐藏评论/);

  env.dispatchClick({ closest: (sel) => (sel === "[data-ym-comments-toggle]" ? {} : null) });
  assert.equal(env.PR.commentsHidden(), false);
});

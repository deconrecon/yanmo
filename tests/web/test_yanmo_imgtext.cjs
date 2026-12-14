// 研墨：网页文章图内文字识别（yanmo-imgtext.js）。node --test tests/web/test_yanmo_imgtext.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const IMGTEXT_JS = fs.readFileSync(
  path.join(__dirname, "../../easyread/web/js/reader/yanmo-imgtext.js"),
  "utf8",
);
const PANELS_JS = fs.readFileSync(
  path.join(__dirname, "../../easyread/web/js/reader/panels.js"),
  "utf8",
);

const tick = () => new Promise((r) => setTimeout(r, 0));

function makeBtn(act) {
  const btn = {
    dataset: { ymImgtextAct: act },
    disabled: false,
    closest(sel) {
      return sel === "[data-ym-imgtext-act]" ? btn : null;
    },
  };
  return btn;
}

function makeStubEl() {
  const listeners = new Map();
  return {
    innerHTML: "",
    className: "",
    hidden: false,
    onclick: null,
    style: {},
    dataset: {},
    addEventListener(ev, fn) {
      (listeners.get(ev) || listeners.set(ev, []).get(ev)).push(fn);
    },
    dispatch(ev, event) {
      for (const fn of listeners.get(ev) || []) fn(event);
    },
  };
}

function load(o = {}) {
  const calls = [];
  const toasts = [];
  const openedSettings = [];
  const webSyncCalls = [];
  const reloadCalls = [];
  const lsMap = new Map(Object.entries(o.ls || {}));
  const subs = {};
  let readerBanner = null;
  let paperClickHandler = null;
  let frameImgTextIds = o.frameImgTextIds || [];
  let frameRunIds = o.frameRunIds || [];
  let hasWebFrame = "hasWebFrame" in o ? o.hasWebFrame : true;

  function makeNode(html) {
    const node = {
      outerHTML: html,
      innerHTML: html,
      _paperSource: "",
      remove() {
        if (readerBanner === node) readerBanner = null;
      },
      replaceWith(next) {
        if (readerBanner === node) readerBanner = next;
      },
    };
    return node;
  }

  const headNode = {
    insertAdjacentElement(pos, node) {
      if (pos === "afterend") readerBanner = node;
    },
  };

  const paperBox = {
    addEventListener(ev, fn) {
      if (ev === "click") paperClickHandler = fn;
    },
    querySelector(sel) {
      if (sel === "#yanmoImgTextBanner") return readerBanner;
      if (sel === "#b-head") return headNode;
      return null;
    },
    insertBefore(node) {
      readerBanner = node;
    },
  };

  const drawerEl = makeStubEl();
  const drawerBodyEl = makeStubEl();
  const stubs = {
    "#paper": paperBox,
    "#drawer": drawerEl,
    ".drawer-body": drawerBodyEl,
    "#settings": makeStubEl(),
    "#backBtn": makeStubEl(),
    '[data-act="drawer"]': makeStubEl(),
    '[data-act="dock"]': makeStubEl(),
    "#bar": makeStubEl(),
    "#scrim": makeStubEl(),
    '[data-tab="recent"]': makeStubEl(),
    '[data-tab="citations"]': makeStubEl(),
    ".drawer-tabs": makeStubEl(),
    "#popover": makeStubEl(),
  };

  const bodyClasses = new Set();
  const bodyClassList = {
    contains: (c) => bodyClasses.has(c),
    add: (c) => bodyClasses.add(c),
    remove: (c) => bodyClasses.delete(c),
    toggle(c, force) {
      const next = force == null ? !bodyClasses.has(c) : !!force;
      if (next) bodyClasses.add(c);
      else bodyClasses.delete(c);
      return next;
    },
  };

  const frameDoc = {
    querySelectorAll(sel) {
      if (sel === "[data-yanmo-imgtext]") {
        return frameImgTextIds.map((id) => ({
          getAttribute: (k) => (k === "data-yanmo-imgtext" ? id : null),
          dataset: { yanmoImgtext: id },
        }));
      }
      if (sel === "[data-easyread-run]") {
        return frameRunIds.map((id) => ({
          getAttribute: (k) => (k === "data-easyread-run" ? id : null),
          dataset: { easyreadRun: id },
        }));
      }
      return [];
    },
  };

  const paper = o.paper || {
    meta: { source_type: "sourceType" in o ? o.sourceType : "web", title_en: "Screenshot thread", pages: [{ n: 1 }] },
    translation: { done_pages: [1], en_pages: [] },
    blocks: o.blocks || [{ id: "fig1", type: "figure", src: "img1.jpg" }],
  };

  const PR = {
    pid: "pid" in o ? o.pid : "xpost01",
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: (name) => (name === "x" ? "×" : ""),
    logo: () => "YM",
    TYPE_DEFAULTS: { fs: 18, measure: 35, lh: 1.9, font: "serif" },
    savedDockSide: () => "right",
    debounce: (fn) => fn,
    pdfUrl: () => "",
    keysOn: false,
    KEY_ACTIONS: [],
    ls: {
      get(k, d) { return lsMap.has(k) ? lsMap.get(k) : d; },
      set(k, v) { lsMap.set(k, v); return true; },
      del(k) { lsMap.delete(k); },
    },
    $: (sel) => stubs[sel] || makeStubEl(),
    $$: () => [],
    on(ev, fn) { (subs[ev] = subs[ev] || []).push(fn); },
    emit(ev, data) { (subs[ev] || []).forEach((fn) => fn(data)); },
    toast: (m) => toasts.push(m),
    openSettings: (tab) => openedSettings.push(tab),
    webSyncImgText: () => webSyncCalls.push(true),
    reloadWebSnapshot: () => reloadCalls.push(true),
    webContentWindow: () => (hasWebFrame ? { document: frameDoc } : null),
    api: (p, opts) => {
      calls.push([p, (opts && opts.method) || "GET", opts && opts.body]);
      if (o.api) return o.api(p, opts);
      return Promise.resolve({
        web: true,
        images: 3,
        pending: 3,
        done: 0,
        hint: true,
        ready: true,
        reason: "",
      });
    },
    store: o.store || { mode: "server", pending: 0 },
    state: o.state || {
      paper,
      reader: {},
      job: o.job || {},
      demo: o.demo || null,
    },
  };

  const document = {
    body: { classList: bodyClassList },
    documentElement: { style: { setProperty() {} } },
    addEventListener() {},
    getElementById(id) {
      return id === "yanmoImgTextBanner" ? readerBanner : null;
    },
    createElement() {
      let html = "";
      return {
        set innerHTML(v) { html = v; },
        get innerHTML() { return html; },
        get firstChild() { return html ? makeNode(html) : null; },
      };
    },
  };

  const sandbox = {
    window: { PR },
    PR,
    location: { protocol: o.protocol || "http:" },
    document,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    encodeURIComponent,
    setTimeout,
    clearTimeout,
  };

  vm.runInNewContext(IMGTEXT_JS, sandbox);
  if (o.withPanels) {
    vm.runInNewContext(PANELS_JS, sandbox);
  }

  return {
    PR,
    calls,
    toasts,
    openedSettings,
    webSyncCalls,
    reloadCalls,
    lsMap,
    drawerEl,
    drawerBodyEl,
    bodyClasses,
    getReaderBanner: () => readerBanner,
    setFrameImgText(ids, runs = []) { frameImgTextIds = ids; frameRunIds = runs; },
    setHasWebFrame(v) { hasWebFrame = v; },
    triggerReaderClick: (act) => paperClickHandler && paperClickHandler({ target: makeBtn(act) }),
  };
}

test("availability rules: only server mode, non-demo, non-file:, and web articles", async () => {
  const ok = load();
  assert.equal(ok.PR.yanmoImgText.available(), true);

  for (const cfg of [
    { sourceType: "pdf" },
    { sourceType: "" },
    { store: { mode: "static", pending: 0 } },
    { protocol: "file:" },
    { demo: { credit: "CC BY" } },
  ]) {
    const env = load(cfg);
    assert.equal(env.PR.yanmoImgText.available(), false);
    assert.equal(env.PR.yanmoImgText.readerHtml(), "");
    assert.equal(env.PR.yanmoImgText.barState(), null);
    assert.equal(env.PR.yanmoImgText.status(), null);
    env.PR.emit("rendered");
    await tick();
    assert.equal(env.calls.length, 0);
    assert.equal(env.getReaderBanner(), null);
  }
});

test("hint bar shows/hides by hint, dismiss, and job state", async () => {
  // hint=false: no banner shown
  const noHint = load({
    api: () => Promise.resolve({ web: true, images: 1, pending: 1, done: 0, hint: false, ready: true, reason: "" }),
  });
  noHint.PR.emit("rendered");
  await tick();
  assert.equal(noHint.calls.length, 1);
  assert.equal(noHint.PR.yanmoImgText.readerHtml(), "");
  assert.equal(noHint.PR.yanmoImgText.barState(), null);
  assert.equal(noHint.getReaderBanner(), null);
  assert.equal(noHint.PR.yanmoImgText.status().pending, 1);

  // hint=true, ready=true: GET once across repeated rendered events
  const env = load({ pid: "x_hint" });
  env.PR.emit("rendered");
  await tick();
  env.PR.emit("rendered");
  await tick();
  assert.equal(env.calls.filter(([p, m]) => p === "/api/yanmo/image-text?id=x_hint" && m === "GET").length, 1);
  const banner = env.getReaderBanner();
  assert.ok(banner);
  assert.match(banner.outerHTML, /class="ym-scan ym-scan-reader"/);
  assert.match(banner.outerHTML, /id="yanmoImgTextBanner"/);
  assert.match(banner.outerHTML, /这篇的正文在图片里，识别图中文字后才能翻译。/);
  assert.match(banner.outerHTML, /data-ym-imgtext-act="run"[^>]*>识别图中文字<\/button>/);
  assert.match(banner.outerHTML, /data-ym-imgtext-act="dismiss"[^>]*aria-label="这篇不再提示"[^>]*title="这篇不再提示"/);
  assert.ok(env.webSyncCalls.length >= 1);

  // active job hides the bar; non-active restores it
  for (const activeState of ["queued", "running", "confirm"]) {
    env.PR.state.job = { type: "translate", state: activeState };
    env.PR.emit("remote", ["job"]);
    assert.equal(env.PR.yanmoImgText.barState(), null);
    assert.equal(env.getReaderBanner(), null);
  }
  env.PR.state.job = { type: "translate", state: "done" };
  env.PR.emit("remote", ["job"]);
  assert.ok(env.PR.yanmoImgText.barState());
  assert.ok(env.getReaderBanner());

  // dismiss stores per-paper key and hides bar
  env.triggerReaderClick("dismiss");
  assert.equal(env.lsMap.get("yanmo-imgtext-dismiss-x_hint"), true);
  assert.equal(env.getReaderBanner(), null);
  assert.equal(env.PR.yanmoImgText.readerHtml(), "");
  assert.equal(env.PR.yanmoImgText.barState(), null);
});

test("ready=false shows MinerU settings button and refreshes on settings-saved", async () => {
  let serverReady = false;
  const env = load({
    pid: "x_cfg",
    api: () => Promise.resolve({ web: true, images: 2, pending: 2, done: 0, hint: true, ready: serverReady, reason: "未配置 MinerU" }),
  });

  env.PR.emit("rendered");
  await tick();
  assert.match(env.getReaderBanner().outerHTML, /data-ym-imgtext-act="settings"[^>]*>设置 MinerU…<\/button>/);
  assert.doesNotMatch(env.getReaderBanner().outerHTML, /识别图中文字<\/button>/);

  env.triggerReaderClick("settings");
  assert.deepEqual(JSON.parse(JSON.stringify(env.openedSettings)), ["mineru"]);

  serverReady = true;
  env.PR.emit("settings-saved");
  await tick();
  assert.match(env.getReaderBanner().outerHTML, /data-ym-imgtext-act="run"[^>]*>识别图中文字<\/button>/);
});

test("run posts {id, translate: true}, shows spinner until job active, reloads snapshot once on done, and handles error", async () => {
  let failPost = false;
  let statusResp = { web: true, images: 2, pending: 2, done: 0, hint: true, ready: true, reason: "" };
  const env = load({
    pid: "x_run",
    api: (p, opts) => {
      if (opts && opts.method === "POST") {
        return failPost ? Promise.reject(new Error("MinerU 服务不可用")) : Promise.resolve({ ok: true, count: 2 });
      }
      return Promise.resolve(statusResp);
    },
  });

  env.PR.emit("rendered");
  await tick();

  // POST error toasts message and restores button
  failPost = true;
  env.triggerReaderClick("run");
  await tick();
  assert.equal(env.toasts[env.toasts.length - 1], "MinerU 服务不可用");
  assert.match(env.getReaderBanner().outerHTML, /data-ym-imgtext-act="run"[^>]*>识别图中文字<\/button>/);
  assert.doesNotMatch(env.getReaderBanner().outerHTML, /disabled/);

  // POST success sends {id, translate: true} and switches to spinner bar
  failPost = false;
  env.triggerReaderClick("run");
  await tick();
  const posts = env.calls.filter(([p, m]) => p === "/api/yanmo/image-text" && m === "POST");
  assert.equal(posts.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(posts[1][2])), { id: "x_run", translate: true });
  assert.match(env.getReaderBanner().outerHTML, /正在识别图中文字…/);
  assert.match(env.getReaderBanner().outerHTML, /class="spin"/);
  assert.doesNotMatch(env.getReaderBanner().outerHTML, /data-ym-imgtext-act/);

  // Job becomes active -> bar hides so job progress UI takes over
  env.PR.state.job = { type: "yanmo-image-text", state: "running", message: "识别图中文字 1/2" };
  env.PR.emit("remote", ["job"]);
  assert.equal(env.getReaderBanner(), null);
  assert.equal(env.reloadCalls.length, 0);

  // Job finishes with new image_text blocks not yet in frame -> reload snapshot once and refetch status
  const getsBeforeDone = env.calls.filter(([, m]) => m === "GET").length;
  statusResp = { web: true, images: 2, pending: 0, done: 2, hint: false, ready: true, reason: "" };
  env.PR.state.paper.blocks.push({
    id: "fig1-t01",
    type: "para",
    en: "Recognized text",
    web_runs: [{ id: "fig1-t01-r0", en: "Recognized text" }],
    page: 1,
    image_text: "fig1",
  });
  env.PR.state.job = { type: "yanmo-image-text", state: "done" };
  env.PR.emit("remote", ["paper", "job"]);
  await tick();
  assert.equal(env.reloadCalls.length, 1);
  assert.equal(env.calls.filter(([, m]) => m === "GET").length, getsBeforeDone + 1);
  assert.equal(env.getReaderBanner(), null);

  // Subsequent remote updates do not reload again
  env.PR.emit("remote", ["paper"]);
  await tick();
  assert.equal(env.reloadCalls.length, 1);
});

test("about-drawer button renders only for web papers when status is loaded and pending > 0", async () => {
  let statusResp = { web: true, images: 2, pending: 0, done: 2, hint: false, ready: true, reason: "" };
  const env = load({
    pid: "x_about",
    withPanels: true,
    api: (p, opts) => {
      if (opts && opts.method === "POST") return Promise.resolve({ ok: true, count: 2 });
      return Promise.resolve(statusResp);
    },
  });

  // Before status is loaded: no button
  env.PR.toggleDrawer(true, "about");
  assert.doesNotMatch(env.drawerBodyEl.innerHTML, /data-x="imgtext"/);

  // Loaded with pending === 0: no button
  env.PR.emit("rendered");
  await tick();
  env.PR.renderDrawer();
  assert.doesNotMatch(env.drawerBodyEl.innerHTML, /data-x="imgtext"/);

  // Loaded with pending > 0: button appears and clicking closes drawer and starts job
  statusResp = { web: true, images: 2, pending: 2, done: 0, hint: false, ready: true, reason: "" };
  await env.PR.yanmoImgText.load(true);
  env.PR.renderDrawer();
  assert.match(env.drawerBodyEl.innerHTML, /<button class="btn sm line" data-x="imgtext">识别图中文字<\/button>/);

  env.drawerEl.dispatch("click", {
    target: { closest: (sel) => (sel === "[data-x]" ? { dataset: { x: "imgtext" } } : null) },
  });
  await tick();
  assert.equal(env.bodyClasses.has("drawer-open"), false);
  const posts = env.calls.filter(([p, m]) => p === "/api/yanmo/image-text" && m === "POST");
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(posts[0][2])), { id: "x_about", translate: true });

  // PDF paper never shows the button
  const pdfEnv = load({ pid: "pdf01", sourceType: "pdf", withPanels: true });
  pdfEnv.PR.toggleDrawer(true, "about");
  assert.doesNotMatch(pdfEnv.drawerBodyEl.innerHTML, /data-x="imgtext"/);
});

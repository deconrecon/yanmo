// 研墨：扫描件轻提示（阶段 6）。node --test tests/web/test_yanmo_scan.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function makeBtn(act) {
  const btn = {
    dataset: { ymScanAct: act },
    disabled: false,
    closest(sel) {
      return sel === "[data-ym-scan-act]" ? btn : null;
    },
  };
  return btn;
}

function load(o = {}) {
  const calls = [];
  const toasts = [];
  const openedSettings = [];
  const libLoads = [];
  const lsMap = new Map(Object.entries(o.ls || {}));
  const subs = {};
  const detailSlots = new Map();
  let readerBanner = null;
  let readerClickHandler = null;

  const detailBox = {
    querySelectorAll(sel) {
      if (sel !== "[data-ym-scan-slot]") return [];
      return Array.from(detailSlots.values());
    },
  };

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

  const paperBox = o.reader ? {
    addEventListener(ev, fn) {
      if (ev === "click") readerClickHandler = fn;
    },
    querySelector(sel) {
      if (sel === "#yanmoScanBanner") return readerBanner;
      if (sel === "#b-head") return headNode;
      return null;
    },
    insertBefore(node) {
      readerBanner = node;
    },
  } : null;

  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: (name) => (name === "x" ? "×" : ""),
    ls: {
      get(k, d) { return lsMap.has(k) ? lsMap.get(k) : d; },
      set(k, v) { lsMap.set(k, v); return true; },
      del(k) { lsMap.delete(k); },
    },
    $: (sel) => {
      if (sel === "#detail") return detailBox;
      if (sel === "#paper") return paperBox;
      return null;
    },
    on(ev, fn) { (subs[ev] = subs[ev] || []).push(fn); },
    emit(ev, data) { (subs[ev] || []).forEach((fn) => fn(data)); },
    toast: (m) => toasts.push(m),
    openSettings: (tab) => openedSettings.push(tab),
    api: (p, opts) => {
      calls.push([p, (opts && opts.method) || "GET", opts && opts.body]);
      if (o.api) return o.api(p, opts);
      return Promise.resolve({ hint: true, ready: true });
    },
    lib: {
      selected: o.selected || null,
      items: o.items || [],
      byId(id) { return this.items.find((x) => x.id === id) || null; },
      load() { libLoads.push(true); return Promise.resolve(); },
    },
    pid: o.pid || "",
    store: o.store || { mode: "server" },
    state: o.state || {
      paper: o.paper || { meta: { source_type: "pdf" }, translation: { done_pages: [] } },
      job: o.job || {},
    },
  };

  const sandbox = {
    window: { PR },
    PR,
    location: { protocol: o.protocol || "http:" },
    document: {
      getElementById(id) {
        return id === "yanmoScanBanner" ? readerBanner : null;
      },
      createElement() {
        let html = "";
        return {
          set innerHTML(v) { html = v; },
          get innerHTML() { return html; },
          get firstChild() { return html ? makeNode(html) : null; },
        };
      },
    },
    encodeURIComponent,
    setTimeout,
    clearTimeout,
  };

  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/yanmo-scan.js"), "utf8"), sandbox);

  function mountDetailSlot(id) {
    const slot = { dataset: { ymScanSlot: id }, innerHTML: "" };
    detailSlots.set(id, slot);
    return slot;
  }

  return {
    PR,
    calls,
    toasts,
    openedSettings,
    libLoads,
    lsMap,
    mountDetailSlot,
    getReaderBanner: () => readerBanner,
    triggerReaderClick: (act) => readerClickHandler && readerClickHandler({ target: makeBtn(act) }),
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test("detail bar renders expected buttons for all hint/ready combinations", async () => {
  const responses = {
    p_nohint: { hint: false, ready: true },
    p_ready: { hint: true, ready: true },
    p_notready: { hint: true, ready: false },
  };
  const env = load({
    api: (p) => {
      const m = p.match(/id=([^&]+)/);
      return Promise.resolve(responses[m ? m[1] : ""] || { hint: false, ready: false });
    },
  });

  // scan_hint 为假：不渲染、不发 GET
  assert.equal(env.PR.yanmoScan.detailHtml({ id: "p_off", scan_hint: false }), "");
  assert.equal(env.calls.length, 0);

  // scan_hint 为真但接口返回 hint=false：槽位保持空
  const slotNo = env.mountDetailSlot("p_nohint");
  assert.match(env.PR.yanmoScan.detailHtml({ id: "p_nohint", scan_hint: true }), /data-ym-scan-slot="p_nohint"/);
  await tick();
  assert.equal(slotNo.innerHTML, "");
  assert.equal(env.PR.yanmoScan.detailHtml({ id: "p_nohint", scan_hint: true }), "");

  // hint=true, ready=true -> “用 MinerU 整理原文”按钮 + “×”
  const slotReady = env.mountDetailSlot("p_ready");
  env.PR.yanmoScan.detailHtml({ id: "p_ready", scan_hint: true });
  await tick();
  assert.match(slotReady.innerHTML, /这篇像是扫描件，抽不出文字。用 MinerU 整理原文，公式和表格会更准。/);
  assert.match(slotReady.innerHTML, /data-ym-scan-act="run"[^>]*>用 MinerU 整理原文<\/button>/);
  assert.match(slotReady.innerHTML, /data-ym-scan-act="dismiss"/);
  assert.doesNotMatch(slotReady.innerHTML, /设置 MinerU…/);

  // hint=true, ready=false -> “设置 MinerU…”按钮 + “×”
  const slotNotReady = env.mountDetailSlot("p_notready");
  env.PR.yanmoScan.detailHtml({ id: "p_notready", scan_hint: true });
  await tick();
  assert.match(slotNotReady.innerHTML, /data-ym-scan-act="settings"[^>]*>设置 MinerU…<\/button>/);
  assert.match(slotNotReady.innerHTML, /data-ym-scan-act="dismiss"/);
  assert.doesNotMatch(slotNotReady.innerHTML, /用 MinerU 整理原文<\/button>/);
});

test("detail actions: settings, POST scan run, and per-paper dismiss", async () => {
  let failPost = false;
  const env = load({
    api: (p, opts) => {
      if (opts && opts.method === "POST") {
        return failPost ? Promise.reject(new Error("MinerU 未开启")) : Promise.resolve({ ok: true });
      }
      return Promise.resolve({ hint: true, ready: true });
    },
  });

  // 打开 MinerU 设置页
  const handledSet = env.PR.yanmoScan.detailClick({ target: makeBtn("settings") }, { id: "p1" });
  assert.equal(handledSet, true);
  assert.deepEqual(JSON.parse(JSON.stringify(env.openedSettings)), ["mineru"]);

  // POST 成功：toast“已开始整理原文”并刷新列表
  const runBtn = makeBtn("run");
  const handledRun = env.PR.yanmoScan.detailClick({ target: runBtn }, { id: "p1" });
  assert.equal(handledRun, true);
  await tick();
  const posts = env.calls.filter(([p, m]) => p === "/api/yanmo/mineru/scan" && m === "POST");
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(posts[0][2])), { id: "p1" });
  assert.deepEqual(JSON.parse(JSON.stringify(env.toasts)), ["已开始整理原文"]);
  assert.equal(env.libLoads.length, 1);

  // POST 失败：恢复按钮并 toast 错误原因
  failPost = true;
  const runBtn2 = makeBtn("run");
  env.PR.yanmoScan.detailClick({ target: runBtn2 }, { id: "p2" });
  await tick();
  assert.equal(runBtn2.disabled, false);
  assert.equal(env.toasts[env.toasts.length - 1], "MinerU 未开启");

  // 点“×”关闭：写入 localStorage，这一篇不再显示，另一篇仍显示
  const slotA = env.mountDetailSlot("pA");
  const slotB = env.mountDetailSlot("pB");
  env.PR.yanmoScan.detailHtml({ id: "pA", scan_hint: true });
  env.PR.yanmoScan.detailHtml({ id: "pB", scan_hint: true });
  await tick();
  assert.match(slotA.innerHTML, /用 MinerU 整理原文/);
  assert.match(slotB.innerHTML, /用 MinerU 整理原文/);

  const callsBeforeDismiss = env.calls.length;
  assert.equal(env.PR.yanmoScan.detailClick({ target: makeBtn("dismiss") }, { id: "pA" }), true);
  assert.equal(slotA.innerHTML, "");
  assert.equal(env.lsMap.get("yanmo-scan-dismiss-pA"), true);
  assert.equal(env.PR.yanmoScan.detailHtml({ id: "pA", scan_hint: true }), "");
  assert.equal(env.calls.length, callsBeforeDismiss, "dismissed paper must not fetch again");
  assert.match(env.PR.yanmoScan.detailHtml({ id: "pB", scan_hint: true }), /用 MinerU 整理原文/);
});

test("reader bar: GET once, settings refresh, POST switches to preparing, and dismiss hides", async () => {
  let serverReady = false;
  const env = load({
    reader: true,
    pid: "p_read",
    api: (p, opts) => {
      if (opts && opts.method === "POST") return Promise.resolve({ ok: true });
      return Promise.resolve({ hint: true, ready: serverReady });
    },
  });

  // 打开 PDF 论文渲染后 GET 一次；重复 rendered 不重复请求
  env.PR.emit("rendered");
  await tick();
  env.PR.emit("rendered");
  await tick();
  assert.equal(env.calls.filter(([p, m]) => p.startsWith("/api/yanmo/mineru/scan") && m === "GET").length, 1);
  assert.match(env.getReaderBanner().outerHTML, /data-ym-scan-act="settings"[^>]*>设置 MinerU…<\/button>/);

  // 点“设置 MinerU…”打开设置页，保存设置后自动刷新 ready 状态
  env.triggerReaderClick("settings");
  assert.deepEqual(JSON.parse(JSON.stringify(env.openedSettings)), ["mineru"]);
  serverReady = true;
  env.PR.emit("settings-saved");
  await tick();
  assert.match(env.getReaderBanner().outerHTML, /data-ym-scan-act="run"[^>]*>用 MinerU 整理原文<\/button>/);

  // 点“用 MinerU 整理原文”后换成“正在整理原文…”，且不轮询
  const beforePostCalls = env.calls.length;
  env.triggerReaderClick("run");
  await tick();
  assert.equal(env.calls.length, beforePostCalls + 1);
  assert.equal(env.calls[env.calls.length - 1][1], "POST");
  assert.deepEqual(JSON.parse(JSON.stringify(env.calls[env.calls.length - 1][2])), { id: "p_read" });
  assert.match(env.getReaderBanner().outerHTML, /正在整理原文…/);
  assert.doesNotMatch(env.getReaderBanner().outerHTML, /data-ym-scan-act/);

  // 任务一排上就收起，交给阅读页自己的进度条；做完以后也不再出现
  env.PR.state.job = { state: "running" };
  env.PR.emit("remote", ["job"]);
  assert.equal(env.getReaderBanner(), null);
  env.PR.state.job = { state: "done" };
  env.PR.state.paper.translation = { done_pages: [], en_pages: [1, 2] };
  env.PR.emit("remote", ["paper", "job"]);
  assert.equal(env.getReaderBanner(), null);

  // 另一篇在阅读页点“×”后不再提示
  const envDismiss = load({
    reader: true,
    pid: "p_hide",
    api: () => Promise.resolve({ hint: true, ready: true }),
  });
  envDismiss.PR.emit("rendered");
  await tick();
  assert.ok(envDismiss.getReaderBanner());
  envDismiss.triggerReaderClick("dismiss");
  assert.equal(envDismiss.getReaderBanner(), null);
  assert.equal(envDismiss.lsMap.get("yanmo-scan-dismiss-p_hide"), true);
  assert.equal(envDismiss.PR.yanmoScan.readerHtml(), "");
  const countAfter = envDismiss.calls.length;
  await envDismiss.PR.yanmoScan.loadReader(true);
  assert.equal(envDismiss.calls.length, countAfter);

  // 网页文章不发 GET 不渲染
  const envWeb = load({
    reader: true,
    pid: "p_web",
    paper: { meta: { source_type: "web" }, translation: { done_pages: [] } },
  });
  envWeb.PR.emit("rendered");
  await tick();
  assert.equal(envWeb.calls.length, 0);
  assert.equal(envWeb.getReaderBanner(), null);
});

test("offline export and demo mode disable scan hint completely", async () => {
  for (const cfg of [
    { protocol: "file:" },
    { store: { mode: "static" } },
    { state: { demo: { credit: "CC BY" }, paper: { meta: {}, translation: { done_pages: [] } } } },
  ]) {
    const env = load(Object.assign({ reader: true, pid: "p1" }, cfg));
    assert.equal(env.PR.yanmoScan.available(), false);
    assert.equal(env.PR.yanmoScan.detailHtml({ id: "p1", scan_hint: true }), "");
    env.PR.emit("rendered");
    await tick();
    assert.equal(env.calls.length, 0);
    assert.equal(env.getReaderBanner(), null);
  }
});

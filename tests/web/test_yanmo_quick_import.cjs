// 研墨：科研看板快速导入对话框（摘要、请求参数、确认/调整/取消、成功 toast、失败原位错误、看板联动）。
// node --test tests/web/test_yanmo_quick_import.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function unescHtml(s) {
  return String(s || "").replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
}

function setupQuickImport(opts = {}) {
  const storage = new Map();
  if (opts.saved !== undefined) storage.set("easyread-import", JSON.stringify(opts.saved));
  const apiCalls = [];
  const toasts = [];
  const openedTabs = [];
  const navigated = [];
  const webClicks = [];
  const docListeners = {};
  const appended = [];
  let tasksRefreshed = 0;

  function makeBtn(yqi) {
    const btn = {
      disabled: false,
      textContent: "",
      innerHTML: "",
      focused: false,
      dataset: { yqi },
      focus() { this.focused = true; },
      closest(sel) {
        if (sel === "[data-yqi]" || sel === "button, a" || sel === `[data-yqi="${yqi}"]`) return btn;
        return null;
      },
    };
    return btn;
  }

  function makeDialogBox(html) {
    const sumMatch = html.match(/id="yqiSummary">([^<]*)<\/p>/);
    const sumEl = { textContent: sumMatch ? unescHtml(sumMatch[1]) : "" };
    const errEl = { hidden: true, innerHTML: "" };
    const btns = {
      cancel: makeBtn("cancel"),
      adjust: makeBtn("adjust"),
      go: makeBtn("go"),
    };
    const clickListeners = [];
    const dialog = {
      querySelector(sel) {
        if (sel === "#yqiSummary") return sumEl;
        if (sel === "#yqiErr") return errEl;
        if (sel === '[data-yqi="cancel"]') return btns.cancel;
        if (sel === '[data-yqi="adjust"]') return btns.adjust;
        if (sel === '[data-yqi="go"]') return btns.go;
        return null;
      },
    };
    const box = {
      html,
      removed: false,
      sumEl,
      errEl,
      btns,
      querySelector(sel) { return sel === ".dialog" ? dialog : dialog.querySelector(sel); },
      addEventListener(type, fn) { if (type === "click") clickListeners.push(fn); },
      remove() {
        this.removed = true;
        const i = appended.indexOf(this);
        if (i >= 0) appended.splice(i, 1);
      },
      fireClick(target) {
        for (const fn of clickListeners.slice()) fn({ target });
      },
    };
    return box;
  }

  const document = {
    body: {
      appendChild(node) { appended.push(node); return node; },
    },
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    removeEventListener(type, fn) {
      const list = docListeners[type];
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
  };

  const location = { href: "" };
  const PR = {
    lang: opts.lang || "zh",
    target: opts.target || "zh",
    importAfter: opts.importAfter || "none",
    TARGETS: [["zh", "简体中文"], ["zh-Hant", "繁体中文"], ["en", "英语"]],
    targetName: (c) => ({ zh: "中文", "zh-Hant": "繁体中文", en: "英语" }[c] || "中文"),
    t: (s, vars) => (vars ? String(s).replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : "{" + k + "}")) : String(s)),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    el: (_tag, _attrs, html) => makeDialogBox(html || ""),
    ls: {
      get: (k, d) => (storage.has(k) ? JSON.parse(storage.get(k)) : d),
      set: (k, v) => { storage.set(k, JSON.stringify(v)); },
    },
    toast: (msg, action, ms) => { toasts.push({ msg, action, ms }); },
    api: (url, req) => {
      apiCalls.push({ url, req });
      if (opts.api) return Promise.resolve().then(() => opts.api(url, req));
      if (url === "/api/library") {
        return Promise.resolve(opts.library || { engine: "agy", engine_label: "Gemini 4 Neon · High", import_after: opts.importAfter || "none", token: "tok-test" });
      }
      if (url === "/api/import-url") {
        if (opts.importError) return Promise.reject(opts.importError);
        return Promise.resolve(opts.importResult || { id: "a1b2c3d4e5f6", new: true });
      }
      return Promise.resolve({});
    },
  };

  if (opts.withOpenPaperTab) PR.openPaperTab = (u) => openedTabs.push(u);
  if (opts.withNavigate) PR.navigate = (u) => navigated.push(u);
  if (opts.withTasks) PR.yanmoTasks = { refresh: () => { tasksRefreshed++; } };
  if (opts.withYanmoWeb) {
    PR.yanmoWeb = {
      blockedActions: (url) => '<button class="btn sm line" type="button" data-yw-blocked="paste" data-url="' + PR.esc(url) + '">粘贴网页正文</button>' +
        (opts.desktop ? '<button class="btn sm line" type="button" data-yw-blocked="login" data-url="' + PR.esc(url) + '">登录后导入</button>' : ""),
      importClick: (e, close, getOpts) => {
        const b = e.target && e.target.closest && e.target.closest("[data-yw-blocked]");
        if (!b) return false;
        webClicks.push({ action: b.dataset.ywBlocked, url: b.dataset.url, opts: getOpts() });
        close();
        return true;
      },
    };
  }

  const win = { PR };
  if (opts.desktop) win.easyreadDesktop = { yanmoWebLogin: async () => {} };

  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/yanmo-quick-import.js"), "utf8"), {
    window: win,
    document,
    location,
    encodeURIComponent,
    Set,
  });

  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  const fireKey = (ev) => {
    let prevented = false;
    const e = Object.assign({ isComposing: false, preventDefault() { prevented = true; }, stopPropagation() {} }, ev);
    for (const fn of (docListeners.keydown || []).slice()) fn(e);
    return prevented;
  };
  const currentBox = () => appended[appended.length - 1] || null;
  return { PR, location, apiCalls, toasts, openedTabs, navigated, webClicks, appended, docListeners, flush, fireKey, currentBox, getTasksRefreshed: () => tasksRefreshed };
}

test("summary formats translate, read, none, scopes, target language, and disabled engine", () => {
  const { PR } = setupQuickImport();
  const s = PR.yanmoQuickImport.summary;
  const info = { engine: "agy", engineLabel: "Gemini 4 Neon · High", importAfter: "translate" };

  assert.equal(s({ scope: "all" }, info), "导入后：翻译成简体中文 · 全文 · Gemini 4 Neon · High");
  assert.equal(s({ scope: "body" }, { engine: "claude", engineLabel: "Claude Sonnet", target: "zh-Hant", importAfter: "translate" }), "导入后：翻译成繁体中文 · 正文 · Claude Sonnet");
  assert.equal(s({ scope: "range", from: 8, to: 3 }, info), "导入后：翻译成简体中文 · 第 3–8 页 · Gemini 4 Neon · High");
  assert.equal(s({ scope: "first", first: 5 }, info), "导入后：翻译成简体中文 · 第 1–5 页 · Gemini 4 Neon · High");
  assert.equal(s({ scope: "all" }, { engine: "agy", engineLabel: "Gemini 4 Neon · High", importAfter: "read" }), "导入后：读英文原文 · 全文 · Gemini 4 Neon · High");
  assert.equal(s({ scope: "body" }, { engine: "agy", engineLabel: "Gemini 4 Neon · High", importAfter: "read" }), "导入后：读英文原文 · 正文 · Gemini 4 Neon · High");
  assert.equal(s({ scope: "all" }, { engine: "agy", engineLabel: "Gemini 4 Neon · High", importAfter: "none" }), "导入后：先不处理");
  // 忽略 localStorage 残留的 after/auto，默认先不处理
  assert.equal(s({ after: "translate", auto: true, scope: "all" }, { engine: "agy", engineLabel: "Gemini 4 Neon · High" }), "导入后：先不处理");
  assert.equal(s({ scope: "all" }, { engine: "none", engineLabel: "", importAfter: "translate" }), "导入后：先不处理");
  assert.equal(s({ scope: "all" }, { engine: "agy", engineLabel: "", importAfter: "translate" }), "导入后：翻译成简体中文 · 全文 · 未设置");

  // 英文界面也统一按配置（默认先不处理）
  const enEnv = setupQuickImport({ lang: "en" });
  assert.equal(enEnv.PR.yanmoQuickImport.summary(null, { engine: "agy", engineLabel: "Gemini 4 Neon · High" }), "导入后：先不处理");
});

test("params matches closed import dialog opts across modes and disabled engine", () => {
  const { PR } = setupQuickImport({ target: "zh" });
  const p = PR.yanmoQuickImport.params;

  assert.deepEqual(JSON.parse(JSON.stringify(p({ scope: "all", model: "m2" }, { importAfter: "translate" }))), {
    kind: "auto",
    translate: true,
    read: false,
    scope: "all",
    model: "",
    target: "zh",
    pdf_export: false,
    pdf_output_dir: "",
    translation_extra: "",
  });

  assert.deepEqual(JSON.parse(JSON.stringify(p({ scope: "range", from: 12, to: 4 }, { target: "zh-Hant", importAfter: "translate" }))), {
    kind: "auto",
    translate: true,
    read: false,
    scope: "range:4-12",
    model: "",
    target: "zh-Hant",
    pdf_export: false,
    pdf_output_dir: "",
    translation_extra: "",
  });

  assert.deepEqual(JSON.parse(JSON.stringify(p({ scope: "body" }, { importAfter: "read" }))), {
    kind: "auto",
    translate: true,
    read: true,
    scope: "body",
    model: "",
    target: "",
    pdf_export: false,
    pdf_output_dir: "",
    translation_extra: "",
  });

  assert.deepEqual(JSON.parse(JSON.stringify(p({ after: "translate", scope: "all" }))), {
    kind: "auto",
    translate: false,
    read: false,
    scope: "all",
    model: "",
    target: "",
    pdf_export: false,
    pdf_output_dir: "",
    translation_extra: "",
  });

  assert.deepEqual(JSON.parse(JSON.stringify(p({ scope: "body" }, { engine: "none", importAfter: "translate" }))), {
    kind: "auto",
    translate: false,
    read: false,
    scope: "body",
    model: "",
    target: "",
    pdf_export: false,
    pdf_output_dir: "",
    translation_extra: "",
  });
});

test("confirming import posts /api/import-url, disables while busy, calls onDone, toasts with Open, and caches engine info", async () => {
  let resolveImport;
  const doneResults = [];
  const env = setupQuickImport({
    saved: { scope: "body" },
    withOpenPaperTab: true,
    withTasks: true,
    api: (url) => {
      if (url === "/api/library") return { engine: "agy", engine_label: "Gemini 4 Neon · High", import_after: "translate", token: "tok-1" };
      if (url === "/api/import-url") return new Promise((r) => { resolveImport = r; });
      return {};
    },
  });

  env.PR.yanmoQuickImport("2411.00640", {
    title: "Attention <Is> All You Need",
    onDone: (r) => doneResults.push(r),
  });
  await env.flush();

  const box = env.currentBox();
  assert.ok(box, "dialog opened");
  assert.match(box.html, /导入到文献库/);
  assert.match(box.html, /Attention &lt;Is&gt; All You Need/);
  assert.equal(box.sumEl.textContent, "导入后：翻译成简体中文 · 正文 · Gemini 4 Neon · High");
  assert.equal(box.btns.go.focused, true, "Import button receives default focus");
  assert.equal(env.PR.token, "tok-1");

  // 点“导入”：进入导入中状态
  box.fireClick(box.btns.go);
  await env.flush();
  assert.equal(box.btns.go.disabled, true);
  assert.equal(box.btns.cancel.disabled, true);
  assert.equal(box.btns.adjust.disabled, true);
  assert.match(box.btns.go.innerHTML, /正在导入…/);

  const post = env.apiCalls.find((c) => c.url === "/api/import-url");
  assert.ok(post);
  assert.equal(post.req.method, "POST");
  assert.deepEqual(JSON.parse(JSON.stringify(post.req.body)), {
    ref: "2411.00640",
    kind: "auto",
    translate: true,
    read: false,
    scope: "body",
    model: "",
    target: "zh",
    pdf_export: false,
    pdf_output_dir: "",
    translation_extra: "",
  });

  // 导入完成：关框、toast 带“打开”、调 onDone、刷新任务栏
  resolveImport({ id: "a1b2c3d4e5f6", new: true });
  await env.flush();

  assert.equal(box.removed, true);
  assert.equal((env.docListeners.keydown || []).length, 0);
  assert.equal(doneResults.length, 1);
  assert.equal(doneResults[0].id, "a1b2c3d4e5f6");
  assert.equal(env.toasts.length, 1);
  assert.equal(env.toasts[0].msg, "已导入，后台开始翻译");
  assert.equal(env.toasts[0].action.label, "打开");
  assert.equal(env.getTasksRefreshed(), 1);
  env.toasts[0].action.fn();
  assert.deepEqual(env.openedTabs, ["/read/a1b2c3d4e5f6"]);

  // 第二次打开：复用缓存的 engine 信息，不再请求 /api/library；按回车即导入
  env.PR.yanmoQuickImport("10.18653/v1/N19-1423");
  await env.flush();
  const libCalls = env.apiCalls.filter((c) => c.url === "/api/library");
  assert.equal(libCalls.length, 1, "engine info cached after first fetch");
  const box2 = env.currentBox();
  assert.doesNotMatch(box2.html, /yqi-paper-title/, "no title line when title is omitted");
  assert.equal(box2.sumEl.textContent, "导入后：翻译成简体中文 · 正文 · Gemini 4 Neon · High");
  const prevented = env.fireKey({ key: "Enter", target: box2.btns.go });
  assert.equal(prevented, true);
  await env.flush();
  resolveImport({ id: "f6e5d4c3b2a1", new: false, queued: false });
  await env.flush();
  assert.equal(env.toasts[1].msg, "这篇已经在库里了");
});

test("toast messages match library across read-original, import-only, requeued, same-language skipped, and open fallback", async () => {
  const env = setupQuickImport({
    importAfter: "read",
    importResult: { id: "paper99887766", new: true },
  });
  const tm = env.PR.yanmoQuickImport.toastMessage;
  assert.equal(tm({ new: true }, { translate: true, read: false }), "已导入，后台开始翻译");
  assert.equal(tm({ new: true }, { translate: true, read: true }), "已导入，后台开始整理原文");
  assert.equal(tm({ new: true }, { translate: false, read: false }), "已导入");
  assert.equal(tm({ new: false, queued: true }, { translate: true, read: false }), "已重新加入准备队列");
  assert.equal(tm({ new: false, queued: false }, { translate: true, read: false }), "这篇已经在库里了");
  assert.equal(tm({ new: true, queued: false, skipped: "same_language", source_lang: "zh" }, { translate: true, read: false, target: "zh" }), "这篇原文已经是中文，没有翻译");

  env.PR.yanmoQuickImport("1706.03762");
  await env.flush();
  env.currentBox().fireClick(env.currentBox().btns.go);
  await env.flush();
  assert.equal(env.toasts[0].msg, "已导入，后台开始整理原文");
  env.toasts[0].action.fn();
  assert.equal(env.location.href, "/read/paper99887766", "falls back to location.href without openPaperTab");
});

test("Adjust jumps to /?import=<ref>, and Cancel or Escape close without importing", async () => {
  const env = setupQuickImport();
  env.PR.yanmoQuickImport("10.18653/v1/N19-1423");
  await env.flush();
  const box = env.currentBox();
  box.fireClick(box.btns.adjust);
  assert.equal(box.removed, true);
  assert.equal(env.location.href, "/?import=10.18653%2Fv1%2FN19-1423");
  assert.equal(env.apiCalls.filter((c) => c.url === "/api/import-url").length, 0);

  const navEnv = setupQuickImport({ withNavigate: true });
  navEnv.PR.yanmoQuickImport("2411.00640");
  await navEnv.flush();
  navEnv.currentBox().fireClick(navEnv.currentBox().btns.adjust);
  assert.deepEqual(navEnv.navigated, ["/?import=2411.00640"]);
  assert.equal(navEnv.location.href, "");

  env.location.href = "";
  env.PR.yanmoQuickImport("2411.00640");
  await env.flush();
  env.currentBox().fireClick(env.currentBox().btns.cancel);
  assert.equal(env.currentBox(), null);
  assert.equal(env.location.href, "");

  env.PR.yanmoQuickImport("2411.00640");
  await env.flush();
  env.fireKey({ key: "Escape" });
  assert.equal(env.currentBox(), null);
  assert.equal(env.apiCalls.filter((c) => c.url === "/api/import-url").length, 0);
});

test("ordinary import failure renders in-place error inside dialog and re-enables buttons", async () => {
  const env = setupQuickImport({ importError: new Error("找不到这篇论文") });
  env.PR.yanmoQuickImport("10.9999/missing");
  await env.flush();
  const box = env.currentBox();
  box.fireClick(box.btns.go);
  await env.flush();

  assert.equal(box.removed, false, "dialog stays open on error");
  assert.equal(env.toasts.length, 0);
  assert.equal(box.errEl.hidden, false);
  assert.match(box.errEl.innerHTML, /导入失败：找不到这篇论文/);
  assert.equal(box.btns.go.disabled, false);
  assert.equal(box.btns.go.textContent, "导入");
});

test("blocked web error shows paste/login actions in-place and falls back to adjust jump without yanmo-web", async () => {
  const err = Object.assign(new Error("需要登录才能看到正文"), { code: "web_login" });
  const env = setupQuickImport({ desktop: true, importError: err });
  env.PR.yanmoQuickImport("https://example.com/posts/42", { title: "Example Post" });
  await env.flush();
  const box = env.currentBox();
  box.fireClick(box.btns.go);
  await env.flush();

  assert.equal(box.errEl.hidden, false);
  assert.match(box.errEl.innerHTML, /需要登录才能看到正文/);
  assert.match(box.errEl.innerHTML, /data-yqi-blocked="paste"[^>]*>粘贴网页正文/);
  assert.match(box.errEl.innerHTML, /data-yqi-blocked="login"[^>]*>登录后导入/);

  const fallbackBtn = { dataset: { yqiBlocked: "paste" }, closest: (s) => (s === "[data-yqi-blocked]" ? fallbackBtn : null) };
  box.fireClick(fallbackBtn);
  assert.equal(box.removed, true);
  assert.equal(env.location.href, "/?import=" + encodeURIComponent("https://example.com/posts/42"));

  // 无桌面桥接时只显示“粘贴网页正文”
  const browserEnv = setupQuickImport({ desktop: false, importError: Object.assign(new Error("网页被拦截"), { code: "web_blocked" }) });
  browserEnv.PR.yanmoQuickImport("https://example.com/blocked");
  await browserEnv.flush();
  browserEnv.currentBox().fireClick(browserEnv.currentBox().btns.go);
  await browserEnv.flush();
  assert.match(browserEnv.currentBox().errEl.innerHTML, /粘贴网页正文/);
  assert.doesNotMatch(browserEnv.currentBox().errEl.innerHTML, /登录后导入/);

  // 有 yanmo-web.js 时走 PR.yanmoWeb.blockedActions 和 importClick
  const webEnv = setupQuickImport({ desktop: true, importAfter: "translate", withYanmoWeb: true, importError: Object.assign(new Error("需要验证"), { code: "web_verify" }) });
  webEnv.PR.yanmoQuickImport("https://example.com/verify");
  await webEnv.flush();
  const wBox = webEnv.currentBox();
  wBox.fireClick(wBox.btns.go);
  await webEnv.flush();
  assert.match(wBox.errEl.innerHTML, /data-yw-blocked="paste"/);
  assert.match(wBox.errEl.innerHTML, /data-yw-blocked="login"/);
  const ywBtn = { dataset: { ywBlocked: "login", url: "https://example.com/verify" }, closest: (s) => (s === "[data-yw-blocked]" ? ywBtn : null) };
  wBox.fireClick(ywBtn);
  assert.equal(wBox.removed, true);
  assert.equal(webEnv.location.href, "");
  assert.equal(webEnv.webClicks.length, 1);
  assert.equal(webEnv.webClicks[0].action, "login");
  assert.equal(webEnv.webClicks[0].opts.translate, true);
});

test("discover and reading path invoke PR.yanmoQuickImport without navigating and update in_library onDone", async () => {
  // 1. yanmo-discover.js（查找论文 + 直接导入查询词）
  const dEls = {};
  const dListeners = {};
  const makeEl = (bag, id) => {
    let html = "";
    return {
      id: id || "", hidden: false, textContent: "", value: "", checked: false, disabled: false, tabIndex: 0, dataset: {},
      classList: { toggle() {}, contains: () => false },
      setAttribute() {}, remove() {}, focus() {}, closest: () => null,
      get innerHTML() { return html; },
      set innerHTML(v) {
        html = String(v);
        for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
          if (!bag["#" + m[1]]) bag["#" + m[1]] = makeEl(bag, m[1]);
        }
      },
    };
  };
  for (const id of ["#ybPaneBoard", "#ybPaneFind", "#ybPaneCands", "#ybPanePath", "#ybPaneCompare", "#ybCandN"]) {
    dEls[id] = makeEl(dEls, id.slice(1));
  }
  const qiCalls = [];
  const dApiCalls = [];
  const dLoc = { hash: "", pathname: "/research", search: "", href: "" };
  const dPR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    toast() {},
    ls: { get: (_k, d) => d, set() {} },
    yanmoQuickImport: (ref, opts) => qiCalls.push({ ref, opts }),
    api: (p, o) => {
      dApiCalls.push({ p, o });
      if (p === "/api/yanmo/discover/mark") return Promise.resolve({ results: [{ key: "arxiv:2411.00640", in_library: "lib99", candidate: false }] });
      return Promise.resolve(p.includes("/key") ? { has_key: false, hint: "" } : { items: [] });
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/research/yanmo-discover.js"), "utf8"), {
    window: { PR: dPR, addEventListener() {} },
    document: { querySelector: (s) => dEls[s] || null, querySelectorAll: () => [], addEventListener: (ev, fn) => { (dListeners[ev] = dListeners[ev] || []).push(fn); }, activeElement: null },
    PR: dPR,
    location: dLoc,
    history: { state: null, replaceState() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    URLSearchParams, Map, Set, setTimeout: () => 0, clearTimeout() {},
  });

  const work = { key: "arxiv:2411.00640", title: "Sample Paper", arxiv: "2411.00640", doi: "", in_library: "" };
  dPR.yanmoDiscover.state.tab = "find";
  dPR.yanmoDiscover.state.searched = true;
  dPR.yanmoDiscover.state.results = [work];
  dPR.yanmoDiscover.showTab("find");

  const impBtn = { dataset: { yd: "import", key: work.key }, closest: (s) => (s === "[data-yd]" ? impBtn : null) };
  for (const fn of dListeners.click || []) fn({ target: impBtn });
  assert.equal(dLoc.href, "", "does not navigate away from research board");
  assert.equal(qiCalls.length, 1);
  assert.equal(qiCalls[0].ref, "2411.00640");
  assert.equal(qiCalls[0].opts.title, "Sample Paper");

  qiCalls[0].opts.onDone({ id: "lib99", new: true });
  await new Promise((r) => setImmediate(r));
  assert.equal(work.in_library, "lib99");
  assert.ok(dApiCalls.some((c) => c.p === "/api/yanmo/discover/mark"), "refreshMarks called onDone");
  assert.match(dEls["#ydResults"].innerHTML, /已在文献库，打开/);

  dPR.yanmoDiscover.state.q = "10.18653/v1/N19-1423";
  const impQBtn = { dataset: { yd: "import-q" }, closest: (s) => (s === "[data-yd]" ? impQBtn : null) };
  for (const fn of dListeners.click || []) fn({ target: impQBtn });
  assert.equal(qiCalls.length, 2);
  assert.equal(qiCalls[1].ref, "10.18653/v1/N19-1423");
  assert.equal(dLoc.href, "");

  // 2. yanmo-path.js（阅读路径里的候选论文导入）
  const pEls = {};
  pEls["#ybPanePath"] = makeEl(pEls, "ybPanePath");
  const pListeners = {};
  const pQiCalls = [];
  const pLoc = { href: "" };
  let importedInBackend = false;
  const pPR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    toast() {},
    yanmoQuickImport: (ref, opts) => pQiCalls.push({ ref, opts }),
    yanmoStatus: { set() {}, of: (id) => ({ id, label: { unread: "未读", reading: "在读", done: "已读" }[id] || "未读", color: "#719879" }) },
    api: (p) => {
      if (p === "/api/library") {
        return Promise.resolve({ items: importedInBackend ? [{ id: "lib88", status: "unread", progress: 0 }] : [] });
      }
      if (p === "/api/yanmo/candidates") return Promise.resolve({ items: [] });
      if (p === "/api/chat/models") return Promise.resolve({ models: [{ id: "m1", label: "M1", source: "api", ready: true }], default: "m1" });
      if (p === "/api/yanmo/paths") return Promise.resolve({ paths: [{ id: "path1", topic: "T", state: "done", count: 1, created: "2026-12-04" }] });
      if (p === "/api/yanmo/paths?id=path1") {
        return Promise.resolve({
          id: "path1", topic: "T", goal: "", state: "done", model: "M1", available: 1, considered: 1, created: "2026-12-04",
          steps: [{ ref: "cand:doi:10.18653/v1/N19-1423", title: "BERT", doi: "10.18653/v1/N19-1423", stage: 0, role: "基础", reason: "必读", after: [], in_library: importedInBackend ? "lib88" : "" }],
        });
      }
      return Promise.resolve({});
    },
  };
  const pDoc = {
    querySelector: (s) => pEls[s] || null,
    querySelectorAll: () => [],
    addEventListener: (ev, fn) => { (pListeners[ev] = pListeners[ev] || []).push(fn); },
    activeElement: null,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/research/yanmo-path.js"), "utf8"), {
    window: { PR: pPR, addEventListener() {} },
    PR: pPR,
    document: pDoc,
    location: pLoc,
    requestAnimationFrame() {}, setTimeout: () => 0, clearTimeout() {}, Map, Set, CSS: { escape: (s) => s },
  });

  await pPR.yanmoPath.show("path1");
  pPR.yanmoPath.state.sel = "cand:doi:10.18653/v1/N19-1423";
  const pathImpBtn = {
    dataset: { yp: "import", ref: "cand:doi:10.18653/v1/N19-1423" },
    closest: (s) => (s === "#ybPanePath" || s === "[data-yp]" ? pathImpBtn : null),
  };
  for (const fn of pListeners.click || []) await fn({ target: pathImpBtn });
  assert.equal(pLoc.href, "", "reading path does not navigate away");
  assert.equal(pQiCalls.length, 1);
  assert.equal(pQiCalls[0].ref, "10.18653/v1/N19-1423");
  assert.equal(pQiCalls[0].opts.title, "BERT");

  importedInBackend = true;
  await pQiCalls[0].opts.onDone({ id: "lib88", new: true });
  assert.equal(pPR.yanmoPath.state.sel, "cand:doi:10.18653/v1/N19-1423", "preserves selected map node");
  assert.equal(pPR.yanmoPath.info(pPR.yanmoPath.state.cur.steps[0]).pid, "lib88");
  assert.match(pEls["#ypBody"].innerHTML, /href="\/read\/lib88"/);
});

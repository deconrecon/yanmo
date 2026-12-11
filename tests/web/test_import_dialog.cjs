// 研墨：导入对话框渐进呈现（摘要行、按需展开、opts 兼容、被拦原位错误条）与 PR.api 错误码透传。
// node --test tests/web/test_import_dialog.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function setupImport(opts = {}) {
  const storage = new Map();
  if (opts.saved) storage.set("easyread-import", JSON.stringify(opts.saved));
  const toasts = [], apiCalls = [], clickedAlt = [], dialogs = [], winEvents = {};
  const events = {};
  const classes = new Set();
  const dialogBox = { innerHTML: "" };

  const makeEl = (extra = {}) => ({
    value: "", checked: false, hidden: false, disabled: false, textContent: "", innerHTML: "",
    dataset: {}, attrs: {}, options: [], selectedIndex: 0,
    classList: {
      set: new Set(),
      add(c) { this.set.add(c); },
      remove(c) { this.set.delete(c); },
      contains(c) { return this.set.has(c); },
      toggle(c, on) { if (on === undefined) { if (this.set.has(c)) this.set.delete(c); else this.set.add(c); } else if (on) this.set.add(c); else this.set.delete(c); },
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener() {},
    focus() {},
    ...extra,
  });

  const nodes = {
    "#importBtn": makeEl(),
    "#fileInput": makeEl({ files: [] }),
    "#dropOverlay": makeEl(),
    "#arxivRef": makeEl(),
    "#arxivGo": makeEl(),
    "#impErr": makeEl({ hidden: true }),
    "#impSummary": makeEl(),
    "#impToggle": makeEl({ textContent: "调整", attrs: { "aria-expanded": "false" } }),
    "#impMore": makeEl({ hidden: true }),
    "#impTarget": makeEl({ value: "zh" }),
    "#enTargetHint": makeEl({ hidden: true }),
    "#originalModelHint": makeEl({ hidden: true }),
    "#scopeRow": makeEl(),
    "#modelRow": makeEl(),
    "#impModel": makeEl({
      value: "",
      options: [{ value: "", textContent: "Gemini 4 Neon · High", dataset: {} }],
      selectedIndex: 0,
      insertAdjacentHTML(_pos, html) {
        for (const m of html.matchAll(/<option value="([^"]*)"(?: disabled)? data-label="([^"]*)">([^<]*)<\/option>/g)) {
          this.options.push({ value: m[1], dataset: { label: m[2] }, textContent: m[3] });
        }
      },
    }),
    "#impKind": makeEl({ value: "auto" }),
    "#impKeepFilename": makeEl({ checked: false }),
    "#impExtra": makeEl({ hidden: false }),
    "#impPdfExport": makeEl({ checked: false }),
    "#impPdfDirectory": makeEl({ value: "" }),
    ".first-n": makeEl({ hidden: true }),
  };

  Object.defineProperty(nodes["#impModel"], "innerHTML", {
    get() { return this._html ?? ""; },
    set(v) { this._html = v; if (v === "") this.options = []; },
  });
  Object.defineProperty(nodes["#impModel"], "value", {
    get() { return this._val ?? ""; },
    set(v) {
      this._val = v;
      const idx = this.options.findIndex((o) => o.value === v);
      this.selectedIndex = idx >= 0 ? idx : 0;
    },
  });
  nodes["#impModel"].value = "";

  const afterBtns = ["translate", "read", "none"].map((k) => makeEl({ dataset: { after: k } }));
  const scopeBtns = ["all", "body", "range"].map((k) => makeEl({ dataset: { scope: k } }));

  const dlg = {
    querySelector(sel) {
      if (sel === ".dialog") return dialogBox;
      if (sel === "[data-translation-extra]") return { value: "keep terms" };
      return nodes[sel] || null;
    },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    addEventListener: (name, fn) => { (events[name] ||= []).push(fn); },
  };

  const PR = {
    $: (sel) => (sel === "#importDlg" ? dlg : nodes[sel] || null),
    $$: (sel) => (sel === "[data-after]" ? afterBtns : sel === "[data-scope]" ? scopeBtns : []),
    t: (s, vars) => (vars ? String(s).replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : "{" + k + "}")) : String(s)),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    opt: (list, cur) => list.map(([k, l]) => '<option value="' + k + '"' + (k === cur ? " selected" : "") + ">" + l + "</option>").join(""),
    TARGETS: [["zh", "简体中文"], ["zh-Hant", "繁体中文"], ["en", "英语"]],
    lang: opts.lang || "zh",
    target: opts.target || "zh",
    importAfter: opts.importAfter || "none",
    targetName: (c) => ({ zh: "中文", "zh-Hant": "繁体中文", en: "英语" }[c] || "中文"),
    ls: {
      get: (k, d) => (storage.has(k) ? JSON.parse(storage.get(k)) : d),
      set: (k, v) => { storage.set(k, JSON.stringify(v)); },
    },
    lib: { engine: opts.engine || "agy", engineLabel: opts.engineLabel || "Gemini 4 Neon · High", importAfter: opts.importAfter || "none", async load() {}, select() {}, openReader() {} },
    translationExtraHtml: () => '<details class="translation-extra"><textarea data-translation-extra></textarea></details>',
    pdfExport: {
      optionHtml: () => '<div class="imp-pdf-export"><input type="checkbox" id="impPdfExport"><input id="impPdfDirectory"></div>',
      prepare: async () => true,
      start: async () => {},
    },
    yanmoWeb: {
      importLinks: () => '<button class="linkish" id="ywPasteGo" type="button">粘贴网页正文</button>' +
        (opts.desktop ? '<button class="linkish" id="ywLoginGo" type="button">登录后导入…</button>' : ""),
      blockedActions: (url) => '<button class="btn sm line" type="button" data-yw-blocked="paste" data-url="' + url + '">粘贴网页正文</button>' +
        (opts.desktop ? '<button class="btn sm line" type="button" data-yw-blocked="login" data-url="' + url + '">登录后导入</button>' : ""),
      importClick: (e, close, getOpts) => {
        const b = e.target.closest("[data-yw-blocked]");
        if (!b) return false;
        clickedAlt.push({ action: b.dataset.ywBlocked, url: b.dataset.url, opts: getOpts() });
        close();
        return true;
      },
    },
    toast: (m) => toasts.push(m),
    translationDialog: async (o) => { dialogs.push(o || {}); return null; },
    api: async (url, req) => {
      apiCalls.push({ url, req });
      if (url === "/api/chat/models") {
        return opts.models || {
          translate: "m1",
          models: [
            { id: "m1", label: "Gemini 4 Neon · High", source: "Antigravity", ready: true },
            { id: "m2", label: "Claude Sonnet", source: "Claude Code", ready: true },
          ],
        };
      }
      if (url === "/api/import-url" && opts.importError) throw opts.importError;
      if (url === "/api/import-url" && opts.importResult) return opts.importResult;
      return { id: "p1", new: true };
    },
  };

  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/library/import.js"), "utf8"), {
    window: { PR, addEventListener: (name, fn) => { winEvents[name] = fn; } },
    document: { addEventListener() {} },
    setTimeout: () => 0,
  });

  const fire = (type, event) => { for (const fn of events[type] || []) fn(event); };
  const clickEl = (matchSel, el) => fire("click", { target: { closest: (q) => (q === matchSel ? el : null) } });
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  return { PR, dlg, dialogBox, nodes, afterBtns, scopeBtns, toasts, apiCalls, clickedAlt, dialogs, winEvents, storage, fire, clickEl, flush };
}

test("import dialog starts collapsed with live summary and preserves all original ids", async () => {
  const env = setupImport();
  env.PR.openImport();
  await env.flush();

  const html = env.dialogBox.innerHTML;
  assert.match(html, /<h2>导入论文或网页文章<\/h2>/);
  assert.match(html, /id="impSummary"/);
  assert.match(html, /id="impToggle"[^>]*aria-expanded="false"[^>]*aria-controls="impMore"/);
  assert.match(html, /id="impMore" hidden/);
  assert.match(html, /id="impErr" role="alert" hidden/);
  for (const id of ["pick", "arxivRef", "arxivGo", "afterSeg", "impTarget", "scopeSeg", "impModel", "impEngine", "impExtra", "impKind", "impKeepFilename", "folderGo", "zoteroGo", "ywPasteGo"]) {
    assert.match(html, new RegExp(`id="${id}"`), `keeps #${id} in DOM`);
  }
  assert.doesNotMatch(html, /id="impPdfExport"/, "PDF export option moved out of import dialog");
  assert.ok(html.indexOf('id="impMore"') < html.indexOf('class="imp-bulk"'), "secondary entries sit below the main and options area");
  assert.equal(env.nodes["#impSummary"].textContent, "导入后：先不处理");

  // 展开与收起
  env.clickEl("#impToggle", env.nodes["#impToggle"]);
  assert.equal(env.nodes["#impMore"].hidden, false);
  assert.equal(env.nodes["#impToggle"].attrs["aria-expanded"], "true");
  assert.equal(env.nodes["#impToggle"].textContent, "收起");
  env.clickEl("#impToggle", env.nodes["#impToggle"]);
  assert.equal(env.nodes["#impMore"].hidden, true);
  assert.equal(env.nodes["#impToggle"].attrs["aria-expanded"], "false");
  assert.equal(env.nodes["#impToggle"].textContent, "调整");
});

test("summary updates live as options change and opts() still reads collapsed controls", async () => {
  const env = setupImport({ importAfter: "translate" });
  env.PR.openImport();
  await env.flush();

  env.clickEl("[data-scope]", env.scopeBtns[1]); // body
  assert.equal(env.nodes["#impSummary"].textContent, "导入后：翻译成简体中文 · 正文 · Gemini 4 Neon · High");

  env.clickEl("[data-scope]", env.scopeBtns[2]); // range
  env.fire("input", { target: { id: "pgFrom", value: "2" } });
  env.fire("input", { target: { id: "pgTo", value: "7" } });
  assert.equal(env.nodes["#impSummary"].textContent, "导入后：翻译成简体中文 · 第 2–7 页 · Gemini 4 Neon · High");

  env.nodes["#impModel"].value = "m2";
  env.fire("change", { target: { id: "impModel", value: "m2" } });
  assert.equal(env.nodes["#impSummary"].textContent, "导入后：翻译成简体中文 · 第 2–7 页 · Claude Sonnet");

  env.nodes["#impKind"].value = "web";
  env.fire("change", { target: { id: "impKind", value: "web" } });
  assert.equal(env.nodes["#impSummary"].textContent, "导入后：翻译成简体中文 · 第 2–7 页 · Claude Sonnet · 网页");

  env.nodes["#impPdfExport"].checked = true;
  env.fire("change", { target: { id: "impPdfExport", checked: true } });
  assert.equal(env.nodes["#impSummary"].textContent, "导入后：翻译成简体中文 · 第 2–7 页 · Claude Sonnet · 中文 PDF · 网页");

  env.clickEl("[data-after]", env.afterBtns[2]); // none
  assert.equal(env.nodes["#impSummary"].textContent, "导入后：先不处理 · Claude Sonnet · 中文 PDF · 网页");

  env.nodes["#impPdfExport"].checked = false;
  env.fire("change", { target: { id: "impPdfExport", checked: false } });
  assert.equal(env.nodes["#impSummary"].textContent, "导入后：先不处理 · 网页");

  // 即使选项面板保持收起，提交仍沿用所有原控件值
  env.clickEl("[data-after]", env.afterBtns[0]); // translate
  env.nodes["#impTarget"].value = "zh-Hant";
  env.fire("change", { target: { id: "impTarget", value: "zh-Hant" } });
  assert.equal(env.nodes["#impSummary"].textContent, "导入后：翻译成繁体中文 · 第 2–7 页 · Claude Sonnet · 网页");

  env.nodes["#arxivRef"].value = "https://example.com/post";
  env.clickEl("#arxivGo", env.nodes["#arxivGo"]);
  await env.flush();
  const post = env.apiCalls.find((c) => c.url === "/api/import-url");
  assert.deepEqual(JSON.parse(JSON.stringify(post.req.body)), {
    ref: "https://example.com/post",
    kind: "web",
    category: "",
    translate: true,
    read: false,
    scope: "range:2-7",
    model: "m2",
    target: "zh-Hant",
    pdf_export: false,
    pdf_output_dir: "",
    translation_extra: "keep terms",
  });
});

test("blocked web error shows in-place banner with actions instead of toast", async () => {
  const err = Object.assign(new Error("公众号要求验证"), { code: "web_verify" });
  const env = setupImport({ desktop: true, importAfter: "translate", importError: err });
  env.PR.openImport();
  await env.flush();

  env.nodes["#arxivRef"].value = "https://mp.weixin.qq.com/s/abc";
  env.clickEl("#arxivGo", env.nodes["#arxivGo"]);
  await env.flush();

  assert.equal(env.toasts.length, 0, "does not fall back to 8s toast");
  assert.equal(env.nodes["#impErr"].hidden, false);
  assert.match(env.nodes["#impErr"].innerHTML, /公众号要求验证/);
  assert.match(env.nodes["#impErr"].innerHTML, /data-yw-blocked="paste" data-url="https:\/\/mp\.weixin\.qq\.com\/s\/abc"/);
  assert.match(env.nodes["#impErr"].innerHTML, /data-yw-blocked="login" data-url="https:\/\/mp\.weixin\.qq\.com\/s\/abc"/);
  assert.equal(env.nodes["#arxivGo"].disabled, false);

  // 点击原位按钮：关掉导入框并带上链接与当前导入选项
  env.clickEl("[data-yw-blocked]", { dataset: { ywBlocked: "login", url: "https://mp.weixin.qq.com/s/abc" } });
  assert.equal(env.dlg.classList.contains("open"), false);
  assert.equal(env.clickedAlt.length, 1);
  assert.equal(env.clickedAlt[0].action, "login");
  assert.equal(env.clickedAlt[0].url, "https://mp.weixin.qq.com/s/abc");
  assert.equal(env.clickedAlt[0].opts.translate, true);

  // 修改链接输入会清掉错误条
  env.PR.openImport();
  env.nodes["#impErr"].hidden = false;
  env.nodes["#impErr"].innerHTML = "old";
  env.fire("input", { target: { id: "arxivRef", value: "https://example.com/other" } });
  assert.equal(env.nodes["#impErr"].hidden, true);
  assert.equal(env.nodes["#impErr"].innerHTML, "");
});

test("ordinary import error without blocked code still uses toast", async () => {
  const env = setupImport({ importError: new Error("找不到这篇论文") });
  env.PR.openImport();
  await env.flush();
  env.nodes["#arxivRef"].value = "unknown paper";
  env.clickEl("#arxivGo", env.nodes["#arxivGo"]);
  await env.flush();
  assert.equal(env.nodes["#impErr"].hidden, true);
  assert.equal(env.toasts.length, 1);
  assert.match(env.toasts[0], /找不到这篇论文/);
});

test("PR.api attaches server error code onto thrown Error", async () => {
  const win = { PR: { t: (s) => s, lang: "zh", target: "zh" }, addEventListener() {} };
  const sandbox = {
    window: win,
    location: { protocol: "http:" },
    document: { addEventListener() {}, documentElement: { dataset: {} } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    Blob: class {}, ArrayBuffer,
    fetch: async () => ({ ok: false, status: 400, json: async () => ({ error: "need login", code: "web_login" }) }),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/util.js"), "utf8"), sandbox);
  await assert.rejects(
    win.PR.api("/api/import-url", { method: "POST", body: { ref: "https://x.com/a/status/1" } }),
    (err) => err.message === "need login" && err.code === "web_login"
  );
});

test("dropping PDFs asks once and says what will run (language, scope, model), without PDF export or link type", async () => {
  const env = setupImport({ importAfter: "translate" });
  env.nodes["#impPdfExport"].checked = true;  // 对话框没开时生成中文 PDF 不适用，摘要里不能出现
  env.nodes["#impKind"].value = "web";
  const drop = (names) => env.winEvents.drop({ preventDefault() {}, dataTransfer: { types: ["Files"], files: names.map((name) => ({ name, type: "application/pdf" })) } });
  drop(["a.pdf"]);
  await env.flush();
  assert.equal(env.dialogs.length, 1);
  assert.equal(env.dialogs[0].title, "导入并翻译");
  assert.equal(env.dialogs[0].body, "导入后：翻译成简体中文 · 全文 · Gemini 4 Neon · High。要换语言、范围或模型，打开“导入”点“调整”。");
  assert.equal(env.apiCalls.filter((c) => /^\/api\/import\?/.test(c.url)).length, 0, "cancelled: nothing imported");
  drop(["a.pdf", "b.pdf"]);
  await env.flush();
  assert.equal(env.dialogs[1].title, "导入 2 篇并翻译");
});

test("import_after comes from config, ignores old localStorage after and en locale, and temporary change is not saved to localStorage", async () => {
  // 旧 localStorage 残留 after: "translate" 与英文界面都不再覆盖配置默认值
  const env = setupImport({ lang: "en", importAfter: "none", saved: { after: "translate", auto: true, scope: "body" } });
  env.PR.openImport();
  await env.flush();
  assert.equal(env.nodes["#impSummary"].textContent, "导入后：先不处理");

  // 临时切到“翻译成”和改范围：范围写进 localStorage，after 不写进 localStorage
  env.clickEl("[data-after]", env.afterBtns[0]);
  assert.equal(env.nodes["#impSummary"].textContent, "导入后：翻译成简体中文 · 正文 · Gemini 4 Neon · High");
  env.clickEl("[data-scope]", env.scopeBtns[2]);
  const stored = JSON.parse(env.storage.get("easyread-import"));
  assert.equal(stored.scope, "range");
  assert.equal("after" in stored, false, "after must not be persisted to localStorage");
  assert.equal("auto" in stored, false, "legacy auto must not be persisted to localStorage");

  // 重新打开导入框回到配置里的默认值
  env.PR.openImport();
  await env.flush();
  assert.equal(env.nodes["#impSummary"].textContent, "导入后：先不处理");

  // 配置改成 read 时默认读英文原文；引擎关闭时仍为先不处理
  const readEnv = setupImport({ importAfter: "read" });
  readEnv.PR.openImport();
  await readEnv.flush();
  assert.equal(readEnv.nodes["#impSummary"].textContent, "导入后：读英文原文 · 全文 · Gemini 4 Neon · High");

  const offEnv = setupImport({ importAfter: "translate", engine: "none" });
  offEnv.PR.openImport();
  await offEnv.flush();
  assert.equal(offEnv.nodes["#impSummary"].textContent, "导入后：先不处理");
});

test("same-language skipped import shows tailored toast message", async () => {
  const env = setupImport({
    importAfter: "translate",
    importResult: { id: "w1", new: true, queued: false, skipped: "same_language", source_lang: "zh" },
  });
  env.PR.openImport();
  await env.flush();
  env.nodes["#arxivRef"].value = "https://example.com/zh-article";
  env.clickEl("#arxivGo", env.nodes["#arxivGo"]);
  await env.flush();
  assert.equal(env.toasts[0], "这篇原文已经是中文，没有翻译");
});

// 研墨：设置页“导入后默认”下拉与保存同步，以及阅读页同语言文献不显示翻译引导。
// node --test tests/web/test_import_settings.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function setupTranslationSettings(opts = {}) {
  const apiCalls = [];
  const dlgListeners = {};
  const openSet = new Set();
  const dialogEl = { innerHTML: "" };
  const bodyEl = { scrollTop: 0 };
  const footEl = { innerHTML: "", querySelector: () => null };
  const kControls = [];

  const dlg = {
    classList: {
      add: (c) => openSet.add(c),
      remove: (c) => openSet.delete(c),
      contains: (c) => openSet.has(c),
    },
    closest: () => null,
    addEventListener(type, fn) { (dlgListeners[type] ||= []).push(fn); },
    querySelector(sel) {
      if (sel === ".dialog") return dialogEl;
      if (sel === ".set-body") return bodyEl;
      if (sel === ".set-foot") return footEl;
      return null;
    },
  };

  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    $: (sel) => (sel === "#settingsDlg" ? dlg : null),
    $$: (sel) => (sel === "[data-k]" ? kControls : []),
    ls: { get: (_k, d) => d, set() {} },
    token: "tok",
    lang: "zh",
    langChoice: "zh",
    target: opts.target || "zh",
    targetChoice: opts.target || "zh",
    importAfter: opts.importAfter || "none",
    lib: { importAfter: opts.importAfter || "none" },
    TARGETS: [["zh", "简体中文"], ["zh-Hant", "繁体中文"], ["en", "英语"]],
    targetName: (c) => ({ zh: "中文", "zh-Hant": "繁体中文", en: "英语" }[c] || "中文"),
    agentClis: {},
    applyTheme() {},
    toast() {},
    emit() {},
    settingsTabs: {},
    api: async (p, req) => {
      apiCalls.push({ url: p, method: (req && req.method) || "GET", body: req && req.body });
      if (p === "/api/config" && (!req || req.method !== "POST")) {
        return {
          config: {
            engine: "claude",
            batch_pages: 2,
            concurrency: 0,
            paper_concurrency: 1,
            page_cap: 60,
            auto_translate: true,
            import_after: opts.importAfter || "none",
            claude: { model: "opus", command: "" },
            codex: { model: "", command: "" },
            openai: { custom_apis: [], preset: "", base_url: "", api: "chat", model: "", api_key: "", vision: false, saved_keys: [] },
          },
          presets: [],
          groups: [],
        };
      }
      if (p === "/api/config" && req.method === "POST") {
        return { config: JSON.parse(JSON.stringify(req.body)) };
      }
      if (p === "/api/chat/models") {
        return req && req.method === "POST"
          ? req.body
          : { models: [{ id: "m1", engine: "claude", model: "opus", label: "Claude", source: "Claude Code", ready: true }], default: "m1", translate: "m1" };
      }
      if (p.startsWith("/api/engines")) return { found: {}, sources: [], models: {} };
      return {};
    },
  };

  const sandbox = {
    window: { PR, addEventListener() {} },
    document: { addEventListener() {}, querySelector: () => null },
    location: { protocol: "http:", search: "", href: "http://127.0.0.1:8765/" },
    history: { replaceState() {} },
    URL, URLSearchParams, Set, Object, Array, JSON, Promise, setTimeout, clearTimeout,
  };
  const common = path.join(__dirname, "../../easyread/web/js/common");
  for (const file of ["settings-models.js", "settings-api.js", "settings-custom-apis.js", "settings.js", "settings-translation.js", "settings-chat.js"]) {
    vm.runInNewContext(fs.readFileSync(path.join(common, file), "utf8"), sandbox);
  }

  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  return { PR, dlg, dialogEl, kControls, apiCalls, dlgListeners, flush };
}

test("translation settings renders import_after dropdown and saves changed value to /api/config", async () => {
  const env = setupTranslationSettings({ importAfter: "none", target: "zh" });
  await env.PR.openSettings("chat");

  const html = env.dialogEl.innerHTML;
  assert.match(html, /导入后默认/);
  assert.match(html, /data-k="import_after"/);
  assert.match(html, /<option value="none" selected>先不处理<\/option>/);
  assert.match(html, /<option value="translate">翻译成中文<\/option>/);
  assert.match(html, /<option value="read">读英文原文<\/option>/);
  assert.match(html, /导入框里还可以临时改，只对这一次导入有效。/);

  // 切换下拉为 translate → 经 settings-chat.js 读回 cfg 并保存 /api/config
  const sel = { dataset: { k: "import_after" }, type: "select-one", value: "translate", matches: () => false };
  env.kControls.push(sel);
  for (const fn of env.dlgListeners.change || []) fn({ target: sel });
  await env.flush();

  const posts = env.apiCalls.filter((c) => c.url === "/api/config" && c.method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.import_after, "translate");
  assert.equal(env.PR.importAfter, "translate");
  assert.equal(env.PR.lib.importAfter, "translate");

  // 切为 read 同样保存
  sel.value = "read";
  for (const fn of env.dlgListeners.change || []) fn({ target: sel });
  await env.flush();
  const posts2 = env.apiCalls.filter((c) => c.url === "/api/config" && c.method === "POST");
  assert.equal(posts2.length, 2);
  assert.equal(posts2[1].body.import_after, "read");
  assert.equal(env.PR.importAfter, "read");
  assert.equal(env.PR.lib.importAfter, "read");
});

test("reader suppresses translate prompts when paper source_lang matches target language", () => {
  const paperEl = { innerHTML: "", lang: "" };
  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    titleHtml: (s) => String(s || ""),
    md: (s) => String(s || ""),
    icon: () => "",
    $: (sel) => (sel === "#paper" ? paperEl : null),
    $$: () => [],
    canAsk: () => true,
    usageShort: () => "",
    pageCapHtml: () => "",
    imageUrl: (u) => u || "",
    buildFootnoteIndex() {},
    buildCitationIndex() {},
    buildCiteIndex() {},
    footnoteOptions: () => ({}),
    updatePaperHtml: (el, html) => { el.innerHTML = html; },
    emit() {},
    canonTarget: (c) => ({ "zh-TW": "zh-Hant", "zh-CN": "zh" }[c] || c),
    target: "zh",
    targetName: (c) => ({ zh: "中文", "zh-Hant": "繁体中文", en: "英语" }[c] || "中文"),
    store: { mode: "server" },
    state: {
      paper: {
        meta: { source_type: "web", source_lang: "zh", title_en: "中文博客", pages: [{ n: 1 }] },
        translation: { done_pages: [1], en_pages: [1] },
        blocks: [{ id: "p1", type: "para", page: 1, en: "这是中文正文。" }],
      },
      reader: { edits: {} },
      job: { state: "done", skipped: "same_language" },
    },
  };
  const doc = {
    body: { classList: { toggle() {} } },
    documentElement: { dataset: {} },
    getElementById: (id) => (id === "paper" ? paperEl : null),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/reader/render.js"), "utf8"), {
    window: { PR },
    PR,
    document: doc,
    Set, Object, Array, Number, String, console,
  });

  PR.renderPaper(false);
  assert.doesNotMatch(paperEl.innerHTML, /data-t="translate-en"/, "no translate button on same-language web article");
  assert.doesNotMatch(paperEl.innerHTML, /英文原文/);
  assert.match(paperEl.innerHTML, /正文是原文/);

  // PDF 同语言未译页也不弹“翻译剩下的页”
  PR.state.paper = {
    meta: { source_type: "pdf", source_lang: "zh", title_en: "中文论文", pages: [{ n: 1, w: 612, h: 792, img: "pages/page-001.webp" }] },
    translation: { done_pages: [], en_pages: [] },
    blocks: [],
  };
  PR.renderPaper(false);
  assert.doesNotMatch(paperEl.innerHTML, /data-t="translate-rest"/, "no translate-rest button on same-language PDF");

  // 英文文章在中文目标下仍正常显示翻译引导
  PR.state.paper = {
    meta: { source_type: "web", title_en: "English Post", pages: [{ n: 1 }] },
    translation: { done_pages: [1], en_pages: [1] },
    blocks: [{ id: "p1", type: "para", page: 1, en: "English body." }],
  };
  PR.renderPaper(false);
  assert.match(paperEl.innerHTML, /data-t="translate-en"/);
});

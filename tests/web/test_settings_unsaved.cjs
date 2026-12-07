// 研墨：设置弹窗未保存状态、底栏规则、关闭前询问与保存链。
// node --test tests/web/test_settings_unsaved.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function makeTarget(opts = {}) {
  const tags = opts.matches || [];
  const node = {
    id: opts.id || "",
    value: opts.value ?? "",
    checked: !!opts.checked,
    dataset: opts.dataset || {},
    matches: (sel) => tags.includes(sel),
    closest(sel) {
      const parts = sel.split(",").map((s) => s.trim());
      return parts.some((p) => tags.includes(p)) ? node : null;
    },
  };
  return node;
}

function createEnv(opts = {}) {
  const stored = Object.assign({ "easyread-prefs": { theme: "light", fs: 21 } }, opts.stored || {});
  const apiCalls = [], toasts = [], confirms = [], savedPrefs = [], appliedThemes = [];
  let confirmResult = opts.confirmResult ?? false;
  let confirmOpen = false;
  let reloaded = 0;

  const dlgListeners = {}, docListeners = {};
  const openSet = new Set();
  const bodyEl = { scrollTop: 0 };
  const footEl = {
    _html: "",
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = v; },
    querySelector(sel) {
      if (sel === "#setSave") return this._html.includes('id="setSave"') ? {} : null;
      if (sel === "#setDiscard") return this._html.includes('id="setDiscard"') ? {} : null;
      if (sel === "#setCancel") return this._html.includes('id="setCancel"') ? {} : null;
      return null;
    },
  };
  const dialogEl = {
    _html: "",
    get innerHTML() { return this._html; },
    set innerHTML(v) {
      this._html = v;
      const m = v.match(/<div class="actions set-foot">([\s\S]*?)<\/div>/);
      footEl._html = m ? m[1] : "";
    },
  };
  const inputs = opts.inputs || {};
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
      return inputs[sel] || null;
    },
  };

  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: (name) => "<svg data-icon=\"" + name + "\"></svg>",
    $: (sel) => (sel === "#settingsDlg" ? dlg : inputs[sel] || null),
    $$: (sel) => {
      if (sel === "[data-af]") return Object.values(inputs).filter((el) => el && el.dataset && el.dataset.af);
      return [];
    },
    translationSettingsHtml: () => "",
    ls: {
      get: (k, d) => (k in stored ? JSON.parse(JSON.stringify(stored[k])) : d),
      set: (k, v) => { stored[k] = JSON.parse(JSON.stringify(v)); },
    },
    token: "tok",
    langChoice: "zh",
    targetChoice: "zh",
    TARGETS: [["zh", "简体中文"], ["en", "英语"]],
    agentClis: {},
    applyTheme: (v) => appliedThemes.push(v),
    savePrefs: (sec, obj) => savedPrefs.push([sec, obj]),
    toast: (m) => toasts.push(m),
    emit: () => {},
    confirm: async (cfg) => {
      confirms.push(cfg);
      confirmOpen = true;
      const res = typeof confirmResult === "function" ? confirmResult(cfg) : confirmResult;
      confirmOpen = false;
      return res;
    },
    api: async (p, req) => {
      apiCalls.push([p, req && req.method || "GET", req && req.body]);
      if (p === "/api/config" && (!req || req.method !== "POST")) {
        return {
          config: { engine: "claude", batch_pages: 2, concurrency: 0, page_cap: 60, auto_translate: true,
            claude: { model: "opus", command: "" }, codex: { model: "", command: "" },
            openai: { custom_apis: [], preset: "", base_url: "", api: "chat", model: "", api_key: "", vision: false, saved_keys: [] } },
          presets: opts.presets || [], groups: opts.groups || [],
        };
      }
      if (p === "/api/config" && req.method === "POST") return { config: req.body };
      if (p === "/api/chat/models") return req && req.method === "POST" ? req.body : JSON.parse(JSON.stringify(opts.chat || { models: [], default: "" }));
      if (p.startsWith("/api/engines")) return { found: {}, sources: opts.sources || [], models: {} };
      return {};
    },
    settingsTabs: {},
  };

  const sandbox = {
    window: { PR, addEventListener() {} },
    document: {
      addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
      querySelector: (sel) => (confirmOpen && sel.includes("dialog.confirm[open]") ? {} : null),
    },
    location: { protocol: "http:", search: "", href: "http://127.0.0.1:8765/", reload() { reloaded++; } },
    history: { replaceState() {} },
    URL, URLSearchParams, setTimeout, clearTimeout,
  };
  const common = path.join(__dirname, "../../easyread/web/js/common");
  const files = opts.realChat
    ? ["reader-typography.js", "features.js", "settings-models.js", "settings-api.js", "settings-custom-apis.js", "settings.js", "settings-tabs.js", "settings-chat.js"]
    : ["reader-typography.js", "features.js", "settings.js", "settings-tabs.js"];
  for (const file of files) {
    vm.runInNewContext(fs.readFileSync(path.join(common, file), "utf8"), sandbox);
  }
  // Register stub instant tabs (chat / library / cloud) so tab switching works in tests.
  if (!opts.realChat) PR.settingsTabs.chat = { render: () => "<div class=\"chat-stub\"></div>" };
  PR.settingsTabs.library = { render: () => "<div class=\"lib-stub\"></div>", click: () => true };
  PR.settingsTabs.cloud = { render: () => "<div class=\"cloud-stub\"></div>", click: () => true };

  async function emitDlg(type, ev) {
    for (const fn of dlgListeners[type] || []) await fn(ev);
  }
  async function pressEsc() {
    for (const fn of docListeners.keydown || []) {
      await fn({ key: "Escape", preventDefault() {}, stopImmediatePropagation() {} });
    }
    // Esc 处理函数不返回 promise（和真实的 keydown 一样），等询问和保存的异步链跑完
    await new Promise((resolve) => setImmediate(resolve));
  }
  async function clickBackdrop() {
    await emitDlg("pointerdown", { target: dlg });
    await emitDlg("click", { target: dlg });
  }

  return {
    PR, dlg, footEl, dialogEl, stored, apiCalls, toasts, confirms, savedPrefs, appliedThemes,
    get reloaded() { return reloaded; },
    setConfirmResult(v) { confirmResult = v; },
    emitDlg, pressEsc, clickBackdrop,
  };
}

test("clean footer shows only Done across all tabs, and instant tabs never mark unsaved", async () => {
  const env = createEnv();
  for (const tab of ["chat", "reading", "library", "cloud", "keys"]) {
    await env.PR.openSettings(tab);
    assert.match(env.footEl.innerHTML, /id="setCancel">完成</, tab + " starts with Done only");
    assert.doesNotMatch(env.footEl.innerHTML, /id="setSave"/);
    assert.doesNotMatch(env.footEl.innerHTML, /id="setDiscard"/);
    assert.doesNotMatch(env.footEl.innerHTML, /btn primary/);
    assert.equal(env.PR.settingsHasUnsaved(), false);
  }

  // Instant tabs (library, cloud) actions do not trigger unsaved state
  await env.PR.openSettings("library");
  await env.emitDlg("click", { target: makeTarget({ matches: ["[data-lib]"] }) });
  assert.equal(env.PR.settingsHasUnsaved(), false);
  assert.match(env.footEl.innerHTML, /id="setCancel">完成</);

  await env.PR.openSettings("cloud");
  await env.emitDlg("click", { target: makeTarget({ matches: ["[data-cloud]"] }) });
  assert.equal(env.PR.settingsHasUnsaved(), false);
  assert.match(env.footEl.innerHTML, /id="setCancel">完成</);

  // Theme change persists immediately and does not mark unsaved
  await env.PR.openSettings("reading");
  await env.emitDlg("change", { target: makeTarget({ id: "themeSel", value: "dark" }) });
  assert.equal(env.stored["easyread-prefs"].theme, "dark");
  assert.equal(env.PR.settingsHasUnsaved(), false);
  assert.match(env.footEl.innerHTML, /id="setCancel">完成</);
  await env.pressEsc();
  assert.equal(env.dlg.classList.contains("open"), false);
  assert.equal(env.confirms.length, 0);
});

test("save-required edits flip footer to Discard + accent Save, keep state across tabs, and revert when restored", async () => {
  const env = createEnv();
  await env.PR.openSettings("reading");
  assert.match(env.footEl.innerHTML, /id="setCancel">完成</);

  // Change font size -> dirty
  await env.emitDlg("change", { target: makeTarget({ dataset: { type: "fs" }, value: "24" }) });
  assert.equal(env.PR.settingsHasUnsaved(), true);
  assert.match(env.footEl.innerHTML, /id="setDiscard">放弃改动</);
  assert.match(env.footEl.innerHTML, /class="btn accent" id="setSave">保存</);
  assert.doesNotMatch(env.footEl.innerHTML, /btn primary/);

  // Switching to an instant tab preserves unsaved state and footer actions
  await env.emitDlg("click", { target: makeTarget({ matches: ["[data-set-tab]"], dataset: { setTab: "chat" } }) });
  assert.equal(env.PR.settingsState.tab, "chat");
  assert.equal(env.PR.settingsHasUnsaved(), true);
  assert.match(env.footEl.innerHTML, /id="setDiscard">放弃改动</);
  assert.match(env.footEl.innerHTML, /class="btn accent" id="setSave">保存</);

  // Reverting font size back to 21 clears dirty state
  await env.emitDlg("click", { target: makeTarget({ matches: ["[data-set-tab]"], dataset: { setTab: "reading" } }) });
  await env.emitDlg("change", { target: makeTarget({ dataset: { type: "fs" }, value: "21" }) });
  assert.equal(env.PR.settingsHasUnsaved(), false);
  assert.match(env.footEl.innerHTML, /id="setCancel">完成</);

  // Toggling default view away and back to translation also clears dirty state
  await env.emitDlg("change", { target: makeTarget({ dataset: { type: "view" }, value: "both" }) });
  assert.equal(env.PR.settingsHasUnsaved(), true);
  await env.emitDlg("change", { target: makeTarget({ dataset: { type: "view" }, value: "translation" }) });
  assert.equal(env.PR.settingsHasUnsaved(), false);
});

test("closing via X, Esc, backdrop, or Done prompts when unsaved; Cancel stays, Don't save closes, Save persists", async () => {
  const env = createEnv();
  await env.PR.openSettings("reading");
  await env.emitDlg("change", { target: makeTarget({ dataset: { type: "fs" }, value: "25" }) });

  // Cancel stays open for X, Esc, backdrop, and Done
  env.setConfirmResult(false);
  await env.emitDlg("click", { target: makeTarget({ matches: ["#setClose"] }) });
  assert.equal(env.dlg.classList.contains("open"), true);
  await env.pressEsc();
  assert.equal(env.dlg.classList.contains("open"), true);
  await env.clickBackdrop();
  assert.equal(env.dlg.classList.contains("open"), true);
  await env.emitDlg("click", { target: makeTarget({ matches: ["#setCancel"] }) });
  assert.equal(env.dlg.classList.contains("open"), true);
  assert.equal(env.confirms.length, 4);
  assert.equal(env.confirms[0].ok, "保存");
  assert.equal(env.confirms[0].alt, "不保存");

  // "Don't save" ("alt") closes without posting config
  env.setConfirmResult("alt");
  const postsBefore = env.apiCalls.filter(([, m]) => m === "POST").length;
  await env.pressEsc();
  assert.equal(env.dlg.classList.contains("open"), false);
  assert.equal(env.apiCalls.filter(([, m]) => m === "POST").length, postsBefore);

  // Reopen, edit again, confirm "Save" (true) persists and closes
  await env.PR.openSettings("reading");
  await env.emitDlg("change", { target: makeTarget({ dataset: { type: "fs" }, value: "26" }) });
  env.setConfirmResult(true);
  await env.emitDlg("click", { target: makeTarget({ matches: ["#setClose"] }) });
  assert.equal(env.dlg.classList.contains("open"), false);
  assert.equal(env.stored["easyread-prefs"].fs, 26);

  // "Discard changes" closes immediately without prompting
  await env.PR.openSettings("keys");
  await env.emitDlg("change", { target: makeTarget({ id: "keysOn", checked: false }) });
  assert.equal(env.PR.settingsHasUnsaved(), true);
  const confirmsBefore = env.confirms.length;
  await env.emitDlg("click", { target: makeTarget({ matches: ["#setDiscard"] }) });
  assert.equal(env.dlg.classList.contains("open"), false);
  assert.equal(env.confirms.length, confirmsBefore);
});

test("yanmoSettingsSave hook runs on save and keeps dialog on the failing tab", async () => {
  const env = createEnv();
  let draft = "ok", savedVal = "ok", shouldFail = true;
  env.PR.settingsTabs.obsidian = {
    render: () => "<div class=\"yo-stub\"></div>",
    sync() {},
    dirty: () => draft !== savedVal,
  };
  const hookCalls = [];
  env.PR.yanmoSettingsSave = async (s) => {
    hookCalls.push(draft);
    if (shouldFail) {
      if (s.tab !== "obsidian") { s.tab = "obsidian"; env.PR.settingsRender(); }
      throw new Error("Vault 路径不对");
    }
    savedVal = draft;
  };

  await env.PR.openSettings("obsidian");
  assert.equal(env.PR.settingsHasUnsaved(), false);
  draft = "/bad/path";
  await env.emitDlg("input", { target: makeTarget() });
  assert.equal(env.PR.settingsHasUnsaved(), true);
  assert.match(env.footEl.innerHTML, /id="setSave">保存</);

  // Switch away to reading, then try closing and choose Save -> fails and returns to obsidian tab
  await env.emitDlg("click", { target: makeTarget({ matches: ["[data-set-tab]"], dataset: { setTab: "reading" } }) });
  env.setConfirmResult(true);
  await env.pressEsc();
  assert.equal(env.dlg.classList.contains("open"), true, "stays open on failure");
  assert.equal(env.PR.settingsState.tab, "obsidian", "jumps back to the failing tab");
  assert.match(env.toasts.at(-1), /Vault 路径不对/);

  // Fix and click Save -> succeeds and closes
  shouldFail = false;
  await env.emitDlg("click", { target: makeTarget({ matches: ["#setSave"] }) });
  assert.equal(env.dlg.classList.contains("open"), false);
  assert.equal(savedVal, "/bad/path");
  assert.equal(hookCalls.length, 2);
});

test("new model form tracks unsaved edits across tabs, prompts on close, validates on Save, and discards on Don't save", async () => {
  const inputs = {};
  const env = createEnv({
    realChat: true,
    inputs,
    presets: [{ id: "deepseek", name: "DeepSeek", region: "cn", base_url: "https://api.deepseek.com/v1", api: "chat", key: true, model: "deepseek-chat", models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }] }],
    groups: [["cn", "国内"]],
    chat: {
      default: "opus",
      models: [{ id: "opus", engine: "claude", model: "opus", name: "Claude Opus", label: "Claude Opus", source: "Claude Code" }],
    },
  });

  // Open Add model form without editing anything -> clean, X closes immediately without prompt
  await env.PR.openSettings("chat");
  await env.emitDlg("click", { target: makeTarget({ matches: ["[data-cm]"], dataset: { cm: "add" } }) });
  assert.equal(env.PR.settingsState.editing, "new");
  assert.equal(env.PR.settingsHasUnsaved(), false);
  await env.emitDlg("click", { target: makeTarget({ matches: ["#setClose"] }) });
  assert.equal(env.dlg.classList.contains("open"), false);
  assert.equal(env.confirms.length, 0);

  // Reopen, enter Add model (defaults to API since no CLI is installed), switch to custom API and type partial fields
  await env.PR.openSettings("chat");
  await env.emitDlg("click", { target: makeTarget({ matches: ["[data-cm]"], dataset: { cm: "add" } }) });
  await env.emitDlg("change", { target: makeTarget({ matches: ["[data-api-provider]"], value: "" }) });
  inputs["#cmName"] = { value: "自建模型" };
  inputs['[data-af="base_url"]'] = { value: "https://example.com/v1", dataset: { af: "base_url" } };
  inputs['[data-af="model"]'] = { value: "", dataset: { af: "model" } };
  inputs['[data-af="key"]'] = { value: "sk-demo", dataset: { af: "key" } };
  await env.emitDlg("input", { target: inputs["#cmName"] });
  assert.equal(env.PR.settingsHasUnsaved(), true);

  // Switch to another tab and back: form state and typed content stay intact
  await env.emitDlg("click", { target: makeTarget({ matches: ["[data-set-tab]"], dataset: { setTab: "reading" } }) });
  assert.equal(env.PR.settingsState.tab, "reading");
  assert.equal(env.PR.settingsState.editing, "new");
  assert.equal(env.PR.settingsHasUnsaved(), true);
  assert.match(env.footEl.innerHTML, /id="setSave">保存</);
  await env.emitDlg("click", { target: makeTarget({ matches: ["[data-set-tab]"], dataset: { setTab: "chat" } }) });
  assert.equal(env.PR.settingsState.editing, "new");
  assert.match(env.dialogEl.innerHTML, /value="自建模型"/);
  assert.match(env.dialogEl.innerHTML, /value="https:\/\/example\.com\/v1"/);

  // Close via X and choose Save with missing model -> validation fails, stays open on chat page with toast
  env.setConfirmResult(true);
  const postsBeforeFail = env.apiCalls.filter(([p, m]) => p === "/api/chat/models" && m === "POST").length;
  await env.emitDlg("click", { target: makeTarget({ matches: ["#setClose"] }) });
  assert.equal(env.confirms.length, 1);
  assert.equal(env.confirms[0].ok, "保存");
  assert.equal(env.confirms[0].alt, "不保存");
  assert.equal(env.dlg.classList.contains("open"), true, "stays open on validation error");
  assert.equal(env.PR.settingsState.tab, "chat");
  assert.equal(env.PR.settingsState.editing, "new");
  assert.match(env.toasts.at(-1), /填一个模型名/);
  assert.equal(env.apiCalls.filter(([p, m]) => p === "/api/chat/models" && m === "POST").length, postsBeforeFail);

  // Choose Don't save ("alt") -> closes without adding the model
  env.setConfirmResult("alt");
  await env.pressEsc();
  assert.equal(env.dlg.classList.contains("open"), false);
  assert.equal(env.apiCalls.filter(([p, m]) => p === "/api/chat/models" && m === "POST").length, postsBeforeFail);

  // Reopen, fill all required fields, switch to reading tab, close via X and choose Save -> adds model and closes
  for (const k of Object.keys(inputs)) delete inputs[k];
  await env.PR.openSettings("chat");
  await env.emitDlg("click", { target: makeTarget({ matches: ["[data-cm]"], dataset: { cm: "add" } }) });
  await env.emitDlg("change", { target: makeTarget({ matches: ["[data-api-provider]"], value: "" }) });
  inputs["#cmName"] = { value: "自建模型" };
  inputs['[data-af="base_url"]'] = { value: "https://example.com/v1", dataset: { af: "base_url" } };
  inputs['[data-af="model"]'] = { value: "demo-model", dataset: { af: "model" } };
  inputs['[data-af="key"]'] = { value: "sk-demo", dataset: { af: "key" } };
  await env.emitDlg("input", { target: inputs['[data-af="model"]'] });
  await env.emitDlg("click", { target: makeTarget({ matches: ["[data-set-tab]"], dataset: { setTab: "reading" } }) });
  env.setConfirmResult(true);
  await env.emitDlg("click", { target: makeTarget({ matches: ["#setClose"] }) });
  assert.equal(env.dlg.classList.contains("open"), false);
  const posted = env.apiCalls.filter(([p, m]) => p === "/api/chat/models" && m === "POST").at(-1)[2];
  const models = JSON.parse(JSON.stringify(posted.models));
  assert.equal(models.length, 2);
  assert.equal(models[1].model, "demo-model");
  assert.equal(models[1].display_name, "自建模型");
  assert.equal(models[1].base_url, "https://example.com/v1");
  assert.equal(posted.keys["url:https://example.com/v1"], "sk-demo");
});

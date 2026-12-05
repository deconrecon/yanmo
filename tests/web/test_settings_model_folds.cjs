// 研墨：设置 → 模型页分层、折叠状态保持、摘要文案与表单高级折叠
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const PRESETS = [
  { id: "deepseek", name: "DeepSeek", region: "cn", key: true, base_url: "https://api.deepseek.com/v1", api: "chat",
    model: "deepseek-chat", models: [{ id: "deepseek-chat", name: "DeepSeek Chat", vision: false }] },
];

function createEnv(opts = {}) {
  const stored = opts.stored || {};
  const listeners = {};
  const elements = opts.elements || {};
  const afNodes = opts.afNodes || [];
  let saved = 0;

  const dlg = {
    addEventListener(type, fn, capture) {
      (listeners[type] ||= []).push({ fn, capture: !!capture });
    },
  };
  const PR = {
    settingsTabs: {},
    settingsState: null,
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    t: (s, v = {}) => String(s).replace(/\{(\w+)\}/g, (_, k) => (k in v ? v[k] : "{" + k + "}")),
    opt: (list, val) => list.map(([v, l]) => '<option value="' + v + '"' + (String(v) === String(val) ? " selected" : "") + ">" + l + "</option>").join(""),
    $: (sel) => (sel === "#settingsDlg" ? dlg : elements[sel] || null),
    $$: (sel) => (sel === "[data-af]" ? afNodes : []),
    ls: {
      get: (k, d) => (k in stored ? JSON.parse(JSON.stringify(stored[k])) : d),
      set: (k, v) => { stored[k] = JSON.parse(JSON.stringify(v)); return true; },
    },
    api: opts.api,
    lib: opts.lib,
    saveModelSettings: () => { saved++; },
    toast: () => {},
  };

  const common = path.join(__dirname, "../../easyread/web/js/common");
  const ctx = { window: { PR } };
  for (const name of ["settings-models.js", "yanmo-models.js", "settings-api.js", "settings-custom-apis.js", "settings-translation.js", "settings-chat.js"]) {
    vm.runInNewContext(fs.readFileSync(path.join(common, name), "utf8"), ctx);
  }

  function emitToggle(target) {
    for (const item of listeners.toggle || []) item.fn({ target });
  }

  return { PR, stored, listeners, emitToggle, get saved() { return saved; } };
}

function makeState(extra = {}) {
  return Object.assign({
    transChecked: true,
    presets: PRESETS,
    groups: [["cn", "国内直连"]],
    sources: [
      { id: "claude", name: "Claude Code", installed: true },
      { id: "codex", name: "Codex CLI", installed: true },
      { id: "agy", name: "Antigravity CLI", installed: true },
      { id: "cursor", name: "Cursor CLI", installed: true },
    ],
    models: {
      claude: { default: "opus", models: [{ id: "opus", name: "Opus", actual: "Claude Opus 5.5" }] },
      codex: { default: "gpt-5", models: [{ id: "gpt-5", name: "GPT-5" }] },
      agy: { families: [{ id: "gemini-4-neon", name: "Gemini 4 Neon", efforts: ["low", "high"], slugs: { low: "gemini-4-neon-low", high: "gemini-4-neon-high" } }] },
    },
    cfg: {
      engine: "claude",
      batch_pages: 2,
      concurrency: 0,
      paper_concurrency: 1,
      page_cap: 60,
      translate_figure_text: true,
      figure_images: { enabled: false, provider: "codex" },
      claude: { model: "opus", reasoning_effort: "" },
      codex: { model: "", reasoning_effort: "", service_tier: "" },
      agy: { model: "", reasoning_effort: "" },
      cursor: { model: "" },
      openai: { preset: "deepseek", base_url: "https://api.deepseek.com/v1", api: "chat", model: "deepseek-chat", vision: false, saved_keys: ["deepseek"], custom_apis: [] },
    },
    chat: {
      default: "m1",
      tasks: {},
      task_list: [
        { id: "organize", name: "整理文献库", desc: "归类" },
        { id: "deep_analysis", name: "深度剖析", desc: "剖析" },
        { id: "compare", name: "跨论文比较", desc: "比较" },
      ],
      fallbacks: [],
      local_model: "",
      models: [
        { id: "m1", engine: "claude", model: "opus", name: "Claude Opus 5.5", label: "Claude Opus 5.5", source: "Claude Code" },
        { id: "m2", engine: "codex", model: "gpt-5", name: "GPT-5", label: "GPT-5", source: "Codex CLI" },
      ],
    },
    localOnly: { papers: [], categories: [], model: "" },
  }, extra);
}

test("model list puts cards first, agy quota below cards only when agy exists, and folds all four sections with live summaries", () => {
  const { PR } = createEnv();
  const s = makeState();

  const html = PR.settingsTabs.chat.render(s);
  assert.doesNotMatch(html, /agy-usage-slot/, "no agy quota row without an agy card");
  assert.match(html, /<details class="set-fold" data-fold="tasks">/);
  assert.match(html, /<details class="set-fold" data-fold="fallbacks">/);
  assert.match(html, /<details class="set-fold" data-fold="local">/);
  assert.match(html, /<details class="set-fold" data-fold="translation">/);
  assert.doesNotMatch(html, /<details class="set-fold" data-fold="[^"]+" open>/, "all four folds start collapsed");

  // Default summaries
  assert.match(html, /按任务选模型<\/span><span class="set-fold-sep"[^>]*> · <\/span><span class="set-fold-meta">全部用默认<\/span>/);
  assert.match(html, /额度用完时依次改用<\/span><span class="set-fold-sep"[^>]*> · <\/span><span class="set-fold-meta">未设置<\/span>/);
  assert.match(html, /仅用本地模型的论文<\/span><span class="set-fold-sep"[^>]*> · <\/span><span class="set-fold-meta">未开启<\/span>/);
  assert.match(html, /翻译设置<\/span><span class="set-fold-sep"[^>]*> · <\/span><span class="set-fold-meta">每批 2 页 · 并行自动 · 同时 1 篇<\/span>/);
  assert.match(html, /id="testBtn"/);
  assert.doesNotMatch(html, /<h4 class="set-h">翻译设置<\/h4>/, "folded translation section does not repeat heading");

  // Non-default summaries + agy card quota position
  s.chat.models.push({ id: "m3", engine: "agy", model: "gemini-4-neon-low", name: "Gemini 4 Neon · Low", label: "Gemini 4 Neon · Low", source: "Antigravity CLI" });
  s.agyUsage = { pools: [{ pool: "Gemini Models", window: "5h", remaining: 60 }] };
  s.chat.tasks = { organize: "m2", deep_analysis: "m3", compare: "deleted-card" };
  s.chat.fallbacks = ["m2", "m3", "deleted-card"];
  s.localOnly = { papers: ["p1", "p2"], categories: ["ML/LLM"], model: "" };
  s.cfg.batch_pages = 4;
  s.cfg.concurrency = 3;
  s.cfg.paper_concurrency = 2;

  const html2 = PR.settingsTabs.chat.render(s);
  const cardsIdx = html2.indexOf("mc-cards model-list");
  const usageIdx = html2.indexOf("agy-usage-slot");
  const foldsIdx = html2.indexOf("model-folds");
  assert.ok(cardsIdx >= 0 && usageIdx > cardsIdx && foldsIdx > usageIdx, "order: cards -> agy usage -> four folds");
  assert.match(html2, /2 项单独指定/);
  assert.match(html2, /依次改用 2 个/);
  assert.match(html2, /2 篇论文、1 个分类/);
  assert.match(html2, /每批 4 页 · 并行 3 段 · 同时 2 篇/);

  // Single-side localOnly counts
  s.localOnly = { papers: ["p1"], categories: [] };
  assert.equal(PR.modelFoldSummaries.local(s), "1 篇论文");
  s.localOnly = { papers: [], categories: ["CV", "NLP"] };
  assert.equal(PR.modelFoldSummaries.local(s), "2 个分类");
});

test("local-only fold loads status asynchronously and updates summary in place", async () => {
  const metaEl = { textContent: "" };
  const { PR } = createEnv({
    elements: { '[data-fold="local"] .set-fold-meta': metaEl },
    api: async (url) => {
      assert.equal(url, "/api/yanmo/local-only");
      return { papers: ["p1", "p2"], categories: ["隐私"], model: "Qwen" };
    },
  });
  const s = makeState({ localOnly: null, localOnlyLoading: false });
  PR.settingsTabs.chat.render(s);
  await new Promise((r) => setImmediate(r));
  assert.equal(metaEl.textContent, "2 篇论文、1 个分类");
  assert.equal(PR.modelFoldSummaries.local(s), "2 篇论文、1 个分类");
});

test("fold open state survives full re-renders and persists across sessions in PR.ls", () => {
  const stored = {};
  const env1 = createEnv({ stored });
  assert.equal(env1.listeners.toggle[0].capture, true, "toggle listener uses capture because details toggle does not bubble");

  const s = makeState();
  env1.PR.settingsTabs.chat.render(s);
  env1.emitToggle({ dataset: { fold: "tasks" }, open: true });
  env1.emitToggle({ dataset: { fold: "translation" }, open: true });
  assert.deepEqual(JSON.parse(JSON.stringify(stored["yanmo-settings-folds"])), { tasks: true, translation: true });

  const rerendered = env1.PR.settingsTabs.chat.render(s);
  assert.match(rerendered, /data-fold="tasks" open>/);
  assert.match(rerendered, /data-fold="translation" open>/);
  assert.match(rerendered, /data-fold="fallbacks">/);
  assert.match(rerendered, /data-fold="local">/);

  // Closing one fold updates memory and storage
  env1.emitToggle({ dataset: { fold: "tasks" }, open: false });
  assert.deepEqual(JSON.parse(JSON.stringify(stored["yanmo-settings-folds"])), { tasks: false, translation: true });
  const afterClose = env1.PR.settingsTabs.chat.render(s);
  assert.match(afterClose, /data-fold="tasks">/);
  assert.match(afterClose, /data-fold="translation" open>/);

  // Fresh module load restores persisted state from PR.ls("yanmo-settings-folds")
  const env2 = createEnv({ stored });
  const reopened = env2.PR.settingsTabs.chat.render(makeState());
  assert.match(reopened, /data-fold="tasks">/);
  assert.match(reopened, /data-fold="translation" open>/);
});

test("card editor keeps basic fields visible, folds advanced params with changed count, and preserves form logic", () => {
  const elements = {};
  const afNodes = [];
  const env = createEnv({ elements, afNodes });
  const s = makeState();
  env.PR.settingsState = s;

  // Claude card: source, model, name outside advanced; reasoning inside advanced
  s.editing = "m1";
  s.form = { kind: "claude", model: "opus", preset: "", base_url: "", api: "", vision: false, name: "", key: "", reasoning_effort: "", service_tier: "", local: false, no_think: false };
  s.formAdvOpen = false;
  const claudeHtml = env.PR.settingsTabs.chat.render(s);
  const advIdx = claudeHtml.indexOf("data-form-adv");
  assert.ok(advIdx > 0);
  assert.ok(claudeHtml.indexOf("data-model-source") < advIdx);
  assert.ok(claudeHtml.indexOf('id="cmModel"') < advIdx);
  assert.ok(claudeHtml.indexOf('id="cmName"') < advIdx);
  assert.ok(claudeHtml.indexOf('data-reasoning="reasoning_effort"') > advIdx);
  assert.doesNotMatch(claudeHtml, /data-form-adv open/);
  assert.match(claudeHtml, /class="set-fold-meta" hidden><\/span>/);

  // Codex card with two non-default advanced fields
  s.form = { kind: "codex", model: "gpt-5", preset: "", base_url: "", api: "", vision: false, name: "", key: "", reasoning_effort: "xhigh", service_tier: "fast", local: false, no_think: false };
  const codexHtml = env.PR.settingsTabs.chat.render(s);
  assert.match(codexHtml, /class="set-fold-meta">已改 2 项<\/span>/);

  // Preset API card: single unified advanced fold with preset URL/API, reasoning, local & no_think
  s.editing = "api1";
  s.chat.models.push({ id: "api1", engine: "openai", preset: "deepseek", base_url: "", api: "", model: "deepseek-chat", name: "DeepSeek Chat", label: "DeepSeek Chat", source: "DeepSeek", local: false, no_think: false });
  s.form = { kind: "api", model: "deepseek-chat", preset: "deepseek", base_url: "https://api.deepseek.com/v1", api: "chat", vision: false, name: "", key: "", reasoning_effort: "", service_tier: "", local: false, no_think: false };
  const apiDefault = env.PR.settingsTabs.chat.render(s);
  assert.doesNotMatch(apiDefault, /class="api-adv"/, "preset API does not render a second nested advanced fold");
  const apiAdvIdx = apiDefault.indexOf("data-form-adv");
  assert.ok(apiDefault.indexOf("data-api-provider") < apiAdvIdx);
  assert.ok(apiDefault.indexOf('data-af="key"') < apiAdvIdx);
  assert.ok(apiDefault.indexOf('data-af="model"') < apiAdvIdx);
  assert.ok(apiDefault.indexOf('id="cmName"') < apiAdvIdx);
  assert.ok(apiDefault.indexOf('data-af="base_url"') > apiAdvIdx);
  assert.ok(apiDefault.indexOf('id="cmLocal"') > apiAdvIdx);
  assert.ok(apiDefault.indexOf('id="cmNoThink"') > apiAdvIdx);
  assert.equal(env.PR.modelFormAdvCount(s, s.form), 0);

  // Modifying advanced fields updates count, and open state stays across change + re-render
  env.emitToggle({ dataset: { formAdv: "" }, open: true });
  assert.equal(s.formAdvOpen, true);
  elements["#cmName"] = { value: "" };
  elements["#cmLocal"] = { checked: true };
  elements["#cmNoThink"] = { checked: true };
  elements['[data-reasoning="reasoning_effort"]'] = { value: "medium" };
  elements['[data-reasoning="service_tier"]'] = { value: "" };
  elements["[data-form-adv]"] = { open: true };
  afNodes.push(
    { dataset: { af: "base_url" }, value: "https://proxy.example.com/v1" },
    { dataset: { af: "api" }, value: "responses" },
    { dataset: { af: "model" }, value: "deepseek-chat" },
  );
  const needRender = env.PR.settingsTabs.chat.change({ target: { id: "cmLocal", dataset: {}, matches: () => false } }, s);
  assert.equal(needRender, true);
  assert.equal(env.saved, 1);
  assert.equal(s.chat.models[2].local, true);
  assert.equal(s.chat.models[2].no_think, true);
  assert.equal(env.PR.modelFormAdvCount(s, s.form), 5);
  const apiChanged = env.PR.settingsTabs.chat.render(s);
  assert.match(apiChanged, /data-form-adv open/);
  assert.match(apiChanged, /已改 5 项/);

  // Custom API: base_url & api stay visible in basic section and do not count toward advanced changes
  s.form = { kind: "api", model: "qwen3", preset: "", base_url: "http://127.0.0.1:11434/v1", api: "chat", vision: false, name: "", key: "", reasoning_effort: "", service_tier: "", local: true, no_think: false };
  const customHtml = env.PR.settingsTabs.chat.render(s);
  assert.ok(customHtml.indexOf('data-af="base_url"') < customHtml.indexOf("data-form-adv"));
  assert.equal(env.PR.modelFormAdvCount(s, s.form), 1);

  // CLI without advanced options renders no empty advanced fold
  s.form = { kind: "cursor", model: "", preset: "", base_url: "", api: "", vision: false, name: "", key: "", reasoning_effort: "", service_tier: "", local: false, no_think: false };
  assert.doesNotMatch(env.PR.settingsTabs.chat.render(s), /data-form-adv/);
});

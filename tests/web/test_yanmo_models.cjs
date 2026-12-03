// 研墨：agy 两级模型选择和按任务选模型（easyread/web/js/common/yanmo-models.js）
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { test } = require("node:test");

const FAMILIES = [
  { id: "gemini-4-neon", name: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"],
    slugs: { low: "gemini-4-neon-low", medium: "gemini-4-neon-medium", high: "gemini-4-neon-high", xhigh: "gemini-4-neon-xhigh" } },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", efforts: ["high", "max"],
    slugs: { high: "claude-opus-5-5-high", max: "claude-opus-5-5-max" } },
  { id: "orchestrator", name: "Orchestrator", efforts: [], slugs: { "": "orchestrator" } },
];

function load(elements = {}) {
  const PR = { t: (s, v = {}) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]), esc: String,
    $: (sel) => elements[sel] || null,
    opt: (list, val) => list.map(([v, l]) => "<option value=\"" + v + "\"" + (String(v) === String(val) ? " selected" : "") + ">" + l + "</option>").join(""),
    modelDefaultLabelText: () => "CLI default" };
  vm.runInNewContext(fs.readFileSync("easyread/web/js/common/yanmo-models.js", "utf8"), { window: { PR } });
  return PR;
}
const state = (extra = {}) => Object.assign({ models: { agy: { families: FAMILIES } } }, extra);

test("agy model IDs split into family and effort, and back", () => {
  const PR = load(), s = state();
  assert.deepEqual([...PR.agy.split(s, "gemini-4-neon-high")], ["gemini-4-neon", "high"]);
  assert.deepEqual([...PR.agy.split(s, "orchestrator")], ["orchestrator", ""]);
  assert.deepEqual([...PR.agy.split(s, "someday-model-max")], ["someday-model", "max"]);
  assert.equal(PR.agy.slug(s, "gemini-4-neon", "xhigh"), "gemini-4-neon-xhigh");
  assert.equal(PR.agy.slug(s, "claude-opus-5-5", "medium"), "claude-opus-5-5-high", "missing effort falls back to the family's first");
  assert.equal(PR.agy.slug(s, "orchestrator", "high"), "orchestrator");
  assert.equal(PR.agy.label(s, "gemini-4-neon-xhigh"), "Gemini 4 Neon · XHigh");
  assert.equal(PR.agy.label(s, "orchestrator"), "Orchestrator");
});

test("agy fields show family and effort selects only when the catalog is known", () => {
  const PR = load();
  assert.equal(PR.agy.fieldHtml({ models: {} }, { model: "x" }), null);
  const html = PR.agy.fieldHtml(state(), { model: "gemini-4-neon-high" });
  assert.match(html, /id="cmAgyFamily"/);
  assert.match(html, /value="gemini-4-neon" selected/);
  assert.match(html, /id="cmAgyEffort"/);
  assert.match(html, /value="high" selected/);
  const unknown = PR.agy.fieldHtml(state(), { model: "retired-model" });
  assert.match(unknown, /value="retired-model" selected>retired-model · 名单里没有/);
  assert.doesNotMatch(PR.agy.fieldHtml(state(), { model: "orchestrator" }), /cmAgyEffort/);
});

test("reading the agy fields builds the full model ID", () => {
  const fam = { value: "claude-opus-5-5" }, eff = { value: "max" };
  const PR = load({ "#cmAgyFamily": fam, "#cmAgyEffort": eff });
  assert.equal(PR.agy.read(state(), null), "claude-opus-5-5-max");
  fam.value = "";
  assert.equal(PR.agy.read(state(), null), "", "empty family follows the CLI default");
  assert.equal(load().agy.read(state(), null), null, "no selects on the page");
});

test("task section lists cards, keeps the choice and saves on change", () => {
  const PR = load();
  let saved = 0;
  PR.saveModelSettings = () => { saved++; };
  const s = state({ chat: { default: "a", tasks: { organize: "b" },
    task_list: [{ id: "organize", name: "整理文献库", desc: "智能分类" }],
    models: [{ id: "a", engine: "claude", label: "Opus" }, { id: "b", engine: "codex", label: "GPT" }] } });
  const html = PR.taskModelsHtml(s);
  assert.match(html, /data-task-model="organize"/);
  assert.match(html, /<option value="">跟随问 AI 默认（Opus）<\/option>/);
  assert.match(html, /value="b" selected/);
  assert.doesNotMatch(html, /agy-usage-slot/, "no quota line without an agy card");
  const target = { value: "", dataset: { taskModel: "organize" } };
  target.closest = (sel) => (sel === "[data-task-model]" ? target : null);
  assert.equal(PR.taskModelsChange({ target }, s), true);
  assert.equal(s.chat.tasks.organize, "");
  assert.equal(saved, 1);
});

test("fallback order keeps picks in order, drops blanks and offers one more slot", () => {
  const PR = load();
  let saved = 0;
  PR.saveModelSettings = () => { saved++; };
  const s = state({ chat: { default: "a", tasks: {}, task_list: [], fallbacks: ["b"],
    models: [{ id: "a", engine: "claude", label: "Opus" }, { id: "b", engine: "codex", label: "GPT" }, { id: "c", engine: "agy", model: "gemini-4-neon-high" }] },
    agyUsage: { pools: [] } });
  const html = PR.taskModelsHtml(s);
  assert.match(html, /data-fallback="0"><option value="">不用<\/option>.*value="b" selected/);
  assert.match(html, /data-fallback="1">/, "an empty slot after the chosen one");
  assert.match(html, /Gemini 4 Neon · High/);
  const selects = [{ value: "c" }, { value: "" }, { value: "c" }];
  const box = { innerHTML: "" };
  PR.$$ = () => selects;
  const target = { closest: (sel) => (sel === "[data-fallback]" ? target : sel === ".fallback-slot" ? box : null) };
  assert.equal(PR.taskModelsChange({ target }, s), true);
  assert.deepEqual([...s.chat.fallbacks], ["c"]);
  assert.match(box.innerHTML, /data-fallback="1"/);
  assert.equal(saved, 1);
});

test("agy quota shows the tightest window per pool", async () => {
  const PR = load();
  const s = state({ chat: { default: "a", task_list: [], tasks: {}, models: [{ id: "a", engine: "agy" }] },
    agyUsage: { pools: [
      { pool: "Gemini Models", window: "weekly", remaining: 80 }, { pool: "Gemini Models", window: "5h", remaining: 40 },
      { pool: "Claude and GPT models", window: "weekly", remaining: 6 }] } });
  const html = PR.taskModelsHtml(s);
  assert.match(html, /Gemini 剩 40%（5 小时）/);
  assert.match(html, /class="agy-pool bad">Claude \/ GPT 剩 6%（本周）/);
});

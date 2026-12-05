// 研墨：仅本地模型的页面部分（easyread/web/js/library/yanmo-local.js、common/yanmo-models.js）
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { test } = require("node:test");

const t = (s, v = {}) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]);

function library(status, items) {
  const posts = [];
  let renders = 0;
  const PR = { t, esc: String, icon: (n) => "[" + n + "]", toast: () => {},
    api: async (url, opts) => { if (opts) { posts.push(opts.body); return status; } return status; } };
  PR.lib = { items, byId: (id) => items.find((i) => i.id === id), render: () => { renders++; }, load: () => {} };
  const ctx = { window: { PR } };
  vm.runInNewContext(fs.readFileSync("easyread/web/js/library/cat-tree.js", "utf8"), ctx);
  vm.runInNewContext(fs.readFileSync("easyread/web/js/library/yanmo-local.js", "utf8"), ctx);
  PR.lib.localOnly = status;
  return { PR, L: PR.lib, posts, renders: () => renders };
}

test("a paper is local-only by its own flag or by a category above it", () => {
  const items = [{ id: "a", tags: ["LAB/器件"] }, { id: "b", tags: ["LAB2"] }, { id: "c", local_only: true, tags: ["LAB"] }];
  const { L } = library({ categories: ["LAB"], papers: ["c"], model: "Qwen" }, items);
  assert.equal(L.localReason(items[0]), "LAB");
  assert.equal(L.localReason(items[1]), "", "a sibling with a longer name is not a child");
  assert.equal(L.localReason(items[2]), "paper");
  assert.match(L.localCatMark("LAB/器件"), /\[lock\]/, "subcategories show the lock too");
  assert.equal(L.localCatMark("LAB2"), "");
  const sub = L.localCatMenu("LAB/器件");
  assert.equal(sub.disabled, true);
  assert.match(sub.label, /随“LAB”/);
  assert.equal(L.localCatMenu("LAB").label, "取消仅用本地模型");
  assert.equal(L.localPaperMenu("a").disabled, true);
  assert.equal(L.localPaperMenu("c").kbd, "✓");
});

test("detail toggle explains where the mark comes from and which model answers", () => {
  const items = [{ id: "a", tags: ["LAB"] }, { id: "b", tags: [] }];
  const { L } = library({ categories: ["LAB"], papers: [], model: "Qwen 本地" }, items);
  const inherited = L.localDetailHtml(items[0]);
  assert.match(inherited, /disabled/);
  assert.match(inherited, /随分类“LAB” · AI 功能改用“Qwen 本地”/);
  assert.match(L.localDetailHtml(items[1]), /打开后，这篇的内容只发给本地模型/);
  L.localOnly.model = "";
  assert.match(L.localDetailHtml(items[0]), /还没有本地模型/);
  assert.equal(L.localDetailHtml(items[1]), "", "hidden when no local model and not enabled");
});

test("detail row hides until revealed from More menu when no local model is configured", () => {
  const items = [{ id: "a", tags: ["LAB"] }, { id: "b", tags: [] }, { id: "c", local_only: true, tags: [] }];
  const { PR, L, renders } = library({ categories: ["LAB"], papers: ["c"], model: "" }, items);
  let detailRenders = 0;
  PR.renderDetail = () => { detailRenders++; };

  assert.equal(L.localDetailHtml(items[1]), "");
  assert.match(L.localDetailHtml(items[0]), /随分类“LAB”/);
  assert.match(L.localDetailHtml(items[2]), /还没有本地模型/);
  assert.equal(L.localDetailMenu("a"), null);
  assert.equal(L.localDetailMenu("c"), null);

  const menu = L.localDetailMenu("b");
  assert.equal(menu.label, "仅用本地模型…");
  assert.equal(menu.icon, "lock");
  menu.fn();
  assert.equal(detailRenders, 1);
  assert.equal(renders(), 0);
  assert.match(L.localDetailHtml(items[1]), /打开后，这篇的内容只发给本地模型/);
  assert.equal(L.localDetailMenu("b"), null, "menu entry disappears once the row is shown");

  const withModel = library({ categories: [], papers: [], model: "Qwen" }, [{ id: "d", tags: [] }]);
  assert.match(withModel.L.localDetailHtml({ id: "d", tags: [] }), /local-only-row/);
  assert.equal(withModel.L.localDetailMenu("d"), null);
});

test("toggling and renaming send the change to the server", async () => {
  const items = [{ id: "a", tags: ["LAB/器件"] }];
  const { L, posts } = library({ categories: ["LAB"], papers: [], model: "Qwen" }, items);
  L.toggleLocalPaper("a");
  assert.equal(items[0].local_only, true);
  L.toggleLocalCat("综述");
  L.localRenamed("LAB", "项目/LAB");
  L.localRenamed("不相干", "别的");
  await new Promise((r) => setImmediate(r));
  assert.equal(JSON.stringify(posts), JSON.stringify([{ paper: "a", on: true }, { category: "综述", on: true }, { rename: ["LAB", "项目/LAB"] }]));
});

function settings() {
  const PR = { t, esc: String, $: () => null, modelDefaultLabelText: () => "",
    opt: (list, val) => list.map(([v, l]) => "<option value=\"" + v + "\"" + (String(v) === String(val) ? " selected" : "") + ">" + l + "</option>").join("") };
  vm.runInNewContext(fs.readFileSync("easyread/web/js/common/yanmo-models.js", "utf8"), { window: { PR } });
  return PR;
}

test("settings list local cards to choose from, or explain how to add one", () => {
  const PR = settings();
  let saved = 0;
  PR.saveModelSettings = () => { saved++; };
  const base = { default: "a", task_list: [], tasks: {}, fallbacks: [] };
  const none = PR.taskModelsHtml({ models: {}, chat: { ...base, models: [{ id: "a", engine: "claude", label: "Opus" }] } });
  assert.match(none, /还没有本地模型。/);
  assert.doesNotMatch(none, /data-local-model/);
  const s = { models: {}, chat: { ...base, local_model: "q2", models: [{ id: "a", engine: "claude", label: "Opus" },
    { id: "q1", engine: "openai", label: "Qwen", source: "Ollama", local: true }, { id: "q2", engine: "openai", label: "GLM", source: "lanbox", local: true },
    { id: "d", engine: "openai", label: "DeepSeek", source: "DeepSeek" }] } };
  const html = PR.taskModelsHtml(s);
  assert.match(html, /<option value="">第一个本地模型（Qwen · Ollama）<\/option>/);
  assert.match(html, /value="q2" selected>GLM · lanbox/);
  assert.doesNotMatch(html.split("data-local-model")[1], /DeepSeek/, "cloud cards are not offered");
  const target = { value: "q1" };
  target.closest = (sel) => (sel === "[data-local-model]" ? target : null);
  assert.equal(PR.taskModelsChange({ target }, s), true);
  assert.equal(s.chat.local_model, "q1");
  assert.equal(saved, 1);
  assert.match(PR.apiCardExtrasHtml(s, { local: true }), /id="cmLocal" checked/);
  assert.match(PR.apiCardExtrasHtml(s, { no_think: true }), /id="cmNoThink" checked/);
  assert.doesNotMatch(PR.apiCardExtrasHtml(s, {}), /checked/);
});

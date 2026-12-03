// 研墨：阅读状态（科研看板的列）在文献库里怎么显示。node --test tests/web/test_yanmo_statuses.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function load() {
  const PR = { t: (s) => s, esc: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;") };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/yanmo-statuses.js"), "utf8"), { window: { PR } });
  return PR;
}

test("defaults are the five PaperRead columns; unknown statuses show as unread", () => {
  const PR = load();
  assert.deepEqual(JSON.parse(JSON.stringify(PR.yanmoStatus.list().map((s) => s.id))), ["unread", "reading", "organizing", "done", "paused"]);
  assert.equal(PR.yanmoStatus.label("organizing"), "待整理");
  assert.equal(PR.yanmoStatus.of("s-deleted").id, "unread", "a deleted custom column falls back to unread");
});

test("the library data replaces the list; custom names are escaped and coloured", () => {
  const PR = load();
  PR.yanmoStatus.set([{ id: "unread", label: "未读", color: "#8b8b8b" }, { id: "s-1a2b3c4d", label: "<b>复现</b>", color: "#5b8def" }]);
  assert.equal(PR.yanmoStatus.pairs().length, 2);
  const pill = PR.yanmoStatus.pill("s-1a2b3c4d");
  assert.match(pill, /&lt;b&gt;复现&lt;\/b&gt;/);
  assert.match(pill, /color:#5b8def/);
  assert.doesNotMatch(PR.yanmoStatus.pill("unread"), /style=/, "built-in pills keep the library's own style");
  PR.yanmoStatus.set([]);
  assert.equal(PR.yanmoStatus.list().length, 2, "an empty list from the server is ignored");
});

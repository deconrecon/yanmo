// 研墨：简繁转换后，段落文字变了的笔迹、贴纸（rehash）认一次，并换成新指纹。node --test tests/web/test_yanmo_ink_rehash.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const INK = fs.readFileSync(path.join(__dirname, "../../easyread/web/js/reader/ink.js"), "utf8");

function load() {
  const commits = [], timers = [];
  const node = () => ({ addEventListener() {}, querySelectorAll: () => [], querySelector: () => null, style: {}, dataset: {}, hidden: false, replaceChildren() {} });
  const PR = {
    state: { reader: { ink: {} } }, commit: (op) => commits.push(op), on() {}, t: (s) => s, debounce: (fn) => fn,
    hashText(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return ("0000000" + h.toString(16)).slice(-8); },
  };
  const sandbox = {
    window: { PR, addEventListener() {} }, PR,
    document: { getElementById: () => node(), addEventListener() {}, createElementNS: () => node() },
    ResizeObserver: class { observe() {} }, MutationObserver: class { observe() {} }, requestAnimationFrame: () => 0,
    setTimeout: (fn) => timers.push(fn), clearTimeout() {}, Date, Math, Number, Object, Set, String, Array, JSON,
  };
  vm.runInNewContext(INK, sandbox);
  return { PR, commits, flush: () => timers.splice(0).forEach((fn) => fn()) };
}

test("a stroke shows only while its paragraph text is unchanged", () => {
  const { PR, commits, flush } = load();
  const block = { innerText: "軟體框架" };
  assert.equal(PR.inkTextOk({ id: "i1", textHash: PR.hashText("軟體框架") }, block, "ink"), true);
  assert.equal(PR.inkTextOk({ id: "i2", textHash: PR.hashText("软件框架") }, block, "ink"), false);
  flush();
  assert.equal(commits.length, 0);
});

test("after a conversion it is accepted once and gets the new fingerprint", () => {
  const { PR, commits, flush } = load();
  const block = { innerText: "軟體框架" };
  const stroke = { id: "i1", anchor: "p1", textHash: PR.hashText("软件框架"), rehash: true, updated: "t0", points: [[1, 2]] };
  assert.equal(PR.inkTextOk(stroke, block, "ink"), true);
  assert.equal(PR.inkTextOk(stroke, block, "ink"), true, "still shown until the commit comes back");
  flush();
  assert.equal(commits.length, 1, "restamped once");
  assert.deepEqual(JSON.parse(JSON.stringify(commits[0])), { op: "ink", stroke: { id: "i1", anchor: "p1", textHash: PR.hashText("軟體框架"), points: [[1, 2]] } });
  PR.inkTextOk({ id: "s1", textHash: "00000000", rehash: true }, block, "sticker");
  flush();
  assert.equal(commits[1].op, "sticker");
  assert.equal(commits[1].sticker.textHash, PR.hashText("軟體框架"));
});

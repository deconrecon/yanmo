// 研墨：手写笔迹、贴纸在页面这边怎么合并（yanmo-annotations.js 挂进 store.js）。node --test tests/web/test_yanmo_annotations.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const WEB = path.join(__dirname, "../../easyread/web/js/reader/");

async function offlineReader(reader = {}) {
  const storage = new Map();
  const PR = {
    t: (s, v) => (v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k]) : s),
    uid: () => "client", nowIso: () => "2026-10-01T00:00:00Z", emit() {},
    ls: { get: (key, fallback) => storage.get(key) || fallback, set: (key, value) => { storage.set(key, value); return true; } },
  };
  const env = {
    window: { PR, addEventListener() {} }, location: { pathname: "" },
    document: { getElementById: () => ({ textContent: JSON.stringify({ paper: { meta: { source_sha256: "paper0001" } }, reader }) }) },
    setTimeout() {}, clearTimeout() {},
  };
  for (const name of ["yanmo-annotations.js", "store.js"]) vm.runInNewContext(fs.readFileSync(WEB + name, "utf8"), { ...env });
  await PR.load();
  return PR;
}

const stroke = (id, extra = {}) => ({ id, anchor: "p5-1", group: "g1", textHash: "0a1b2c3d", color: "#d32f2f", width: 2, ref: [600, 120], points: [[1, 2], [3, 4]], ...extra });
const sticker = (id, extra = {}) => ({ id, assetId: "lightbulb", anchor: "p5-1", textHash: "0a1b2c3d", ref: [600, 120], x: 10, y: 20, width: 48, height: 48, rotation: 0, opacity: 1, z: 1, locked: false, ...extra });

test("strokes and stickers merge into the reader; deleting leaves a tombstone", async () => {
  const PR = await offlineReader();
  PR.commit({ op: "ink", stroke: stroke("s1"), at: "2026-10-01T00:00:01Z" });
  assert.equal(PR.state.reader.ink.s1.updated, "2026-10-01T00:00:01Z");
  assert.deepEqual(PR.state.reader.ink.s1.points, [[1, 2], [3, 4]]);
  PR.commit({ op: "ink_del", id: "s1", at: "2026-10-01T00:00:02Z" });
  assert.equal(PR.state.reader.ink.s1.deleted, true);
  assert.equal(PR.state.reader.ink.s1.color, "#d32f2f", "the tombstone keeps the stroke");
  PR.commit({ op: "ink", stroke: stroke("s1"), at: "2026-10-01T00:00:00Z" });
  assert.equal(PR.state.reader.ink.s1.deleted, true, "an older op does not bring a deleted stroke back");
  assert.equal(PR.store.pending, 2);

  PR.commit({ op: "sticker", sticker: sticker("k1"), at: "2026-10-01T00:00:03Z" });
  PR.commit({ op: "sticker", sticker: sticker("k1", { x: 30 }), at: "2026-10-01T00:00:04Z" });
  assert.equal(PR.state.reader.stickers.k1.x, 30);
  assert.equal(PR.store.pending, 3, "unsent moves of the same sticker collapse into one");
});

test("an op older than the saved stroke is dropped before it is queued", async () => {
  const PR = await offlineReader({ ink: { s2: { ...stroke("s2"), color: "#1565c0", updated: "2026-12-01T00:00:00Z" } } });
  PR.commit({ op: "ink", stroke: stroke("s2"), at: "2026-10-01T00:00:00Z" });
  assert.equal(PR.store.pending, 0);
  assert.equal(PR.state.reader.ink.s2.color, "#1565c0");
});

test("the offline copy exports strokes, stickers and their deletions", async () => {
  const PR = await offlineReader();
  PR.commit({ op: "ink", stroke: stroke("s1"), at: "2026-10-01T00:00:01Z" });
  PR.commit({ op: "ink_del", id: "s1", at: "2026-10-01T00:00:02Z" });
  PR.commit({ op: "sticker", sticker: sticker("k1"), at: "2026-10-01T00:00:03Z" });
  const ops = JSON.parse(JSON.stringify(PR.exportOps().ops));  // 换成本测试的对象，deepEqual 才不比原型
  assert.deepEqual(ops.find(o => o.op === "ink_del"), { op: "ink_del", id: "s1", at: "2026-10-01T00:00:02Z" });
  const placed = ops.find(o => o.op === "sticker");
  assert.equal(placed.sticker.assetId, "lightbulb");
  assert.equal(placed.at, "2026-10-01T00:00:03Z");
  assert.equal(ops.filter(o => o.op === "ink").length, 0, "a deleted stroke exports only its tombstone");
});

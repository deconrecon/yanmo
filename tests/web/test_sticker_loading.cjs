// 研墨：贴纸素材按需加载——打开论文只取这篇用到的，完整素材库等第一次打开贴纸面板
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 1h4"/></svg>';
const manifestAsset = (id, extra = {}) => ({ id, name: id, category: "shapes", format: "svg", source: "Lucide",
  path: "/public/stickers/shapes/" + id + ".svg", sha256: "0".repeat(64), ...extra });
const MANIFEST = { assets: ["star", "heart", "circle"].map(id => manifestAsset(id)) };

// Node 没有 DOMParser：只模拟 validateSvg 用到的部分（含 script 的算不合格）
class DOMParser {
  parseFromString(text) {
    const nodes = [{ localName: "svg" }, { localName: /<script/.test(text) ? "script" : "path" }].map(n => ({ ...n, attributes: [], textContent: "" }));
    return { querySelector: () => null, documentElement: nodes[0], querySelectorAll: () => nodes };
  }
}

function element() {
  return { hidden: true, style: {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    addEventListener() {}, setAttribute(k, v) { this[k] = v; }, getAttribute: () => null, querySelector: () => null, querySelectorAll: () => [],
    append() {}, focus() {}, replaceChildren() {}, innerText: "", getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) };
}

function load({ stickers = {}, bodies = {}, embedded } = {}) {
  const fetched = [], elements = {}, renders = [];
  const el = id => elements[id] ||= element();
  const doc = { getElementById: id => id === "pr-data" ? (embedded ? { textContent: JSON.stringify(embedded) } : null) : el(id),
    documentElement: { dataset: {} }, querySelector: () => null, addEventListener() {}, createElementNS: () => element() };
  const PR = { ls: { get: (_k, d) => d, set: () => true }, t: s => s, esc: s => String(s), toast() {}, on() {}, icon: () => "",
    state: { reader: { stickers } }, renderInk: () => renders.push(1), $: () => null,
    toggleInk() {}, hashText: () => "h", stickerStyle: { lucideSvg: svg => svg } };
  const context = { window: { PR, addEventListener() {}, innerWidth: 1200, innerHeight: 800 }, document: doc, innerWidth: 1200, innerHeight: 800,
    PR, fetch: async url => {
      fetched.push(url);
      if (url.endsWith("sticker-manifest.json")) return { ok: true, json: async () => MANIFEST };
      const body = bodies[url] ?? SVG;
      return body === null ? { ok: false } : { ok: true, arrayBuffer: async () => new TextEncoder().encode(body).buffer };
    },
    MutationObserver: class { observe() {} }, DOMParser, TextDecoder, TextEncoder, URL: { createObjectURL: blob => "blob:" + blob.size },
    Blob, Uint8Array, atob, setTimeout, clearTimeout, console };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/reader/stickers.js"), "utf8"), context);
  return { PR, fetched, renders, elements, el };
}
const placed = (id, assetId, extra = {}) => ({ id, assetId, deleted: false, anchor: "p1", textHash: "h", ref: [100, 100], x: 0, y: 0, width: 50, height: 50, rotation: 0, opacity: 1, z: 1, ...extra });
const files = fetched => fetched.filter(u => !u.endsWith("sticker-manifest.json"));
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

test("opening a paper without stickers fetches no sticker files at all", async () => {
  const r = load();
  await tick();
  assert.deepEqual(r.fetched, [], "no manifest and no 199 SVGs");
});

test("a rendered sticker pulls in only its own asset and then redraws", async () => {
  const r = load({ stickers: { s1: placed("s1", "star"), s2: placed("s2", "heart", { deleted: true }) } });
  const svg = { append() {} };
  r.PR.renderStickers(svg, { left: 0, top: 0 }, { scrollTop: 0 }, "front");
  await tick();
  assert.deepEqual(files(r.fetched), ["/web/stickers/shapes/star.svg"], "deleted stickers load nothing");
  assert.equal(r.renders.length, 1, "redrawn once the asset is ready");
  r.PR.renderStickers(svg, { left: 0, top: 0 }, { scrollTop: 0 }, "front");
  await tick();
  assert.deepEqual(files(r.fetched), ["/web/stickers/shapes/star.svg"], "asked only once");
});

const drawn = (r) => { const out = []; r.PR.renderStickers({ append: g => out.push(g) }, { left: 0, top: 0 }, { scrollTop: 0 }, "front"); return out.map(g => g["data-sticker"]).filter(Boolean); };

test("a wrong sha256 in the manifest no longer drops a placed sticker; unsafe SVG still does", async () => {
  const bad = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
  const r = load({ stickers: { s1: placed("s1", "star"), s2: placed("s2", "heart") }, bodies: { "/web/stickers/shapes/heart.svg": bad } });
  drawn(r); await tick();
  assert.deepEqual(drawn(r), ["s1"], "star is kept although the manifest hash is wrong; the script-bearing heart is not drawn");
});

test("a sticker whose file cannot be fetched is still drawn from its static path", async () => {
  const r = load({ stickers: { s1: placed("s1", "star") }, bodies: { "/web/stickers/shapes/star.svg": null } });
  drawn(r); await tick();
  assert.deepEqual(drawn(r), ["s1"]);
});

test("the full library loads once, when the sticker panel is first opened", async () => {
  const r = load();
  const panel = r.el("stickerPanel");
  panel.hidden = true;
  r.PR.toggleStickerPanel();
  await tick();
  assert.deepEqual(r.fetched, ["/web/stickers/sticker-manifest.json"], "manifest only: the grid uses static paths");
  panel.hidden = true; // 关了再开不重复取
  r.PR.toggleStickerPanel();
  await tick();
  assert.equal(r.fetched.length, 1);
});

test("the offline copy decodes only the embedded assets and never fetches", async () => {
  const data = "data:image/svg+xml;base64," + Buffer.from(SVG).toString("base64");
  const r = load({ embedded: { stickerAssets: [{ ...manifestAsset("star"), offlineData: data }] }, stickers: { s1: placed("s1", "star") } });
  assert.deepEqual(drawn(r), ["s1"], "drawn at once from the embedded data");
  await tick();
  assert.deepEqual(r.fetched, []);
});

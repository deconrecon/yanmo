// 研墨：顶栏语言按钮能选简体、繁体、英文。node --test tests/web/test_yanmo_lang.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const CODE = fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/yanmo-lang.js"), "utf8");

function load(lang) {
  const btn = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
  const calls = { menu: null, api: [], replaced: null };
  const PR = {
    lang, t: s => s, esc: s => s, toast() {},
    $: sel => (sel === "#langBtn" ? btn : null),
    menu: (anchor, items) => { calls.menu = items; },
    api: async (url, opts) => { calls.api.push([url, opts.body]); return {}; },
  };
  vm.runInNewContext(CODE, { window: { PR }, location: { protocol: "http:", href: "http://x/#a", replace: u => { calls.replaced = u; } }, sessionStorage: { setItem() {} } });
  return { PR, btn, calls };
}

test("the button names the current language and the menu offers all three", () => {
  for (const [lang, short] of [["zh", "简"], ["zh-Hant", "繁"], ["en", "EN"]]) assert.equal(load(lang).btn.textContent, short);
  const { btn, calls } = load("zh-Hant");
  btn.onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.menu.map(i => i.label))), ["简体中文", "✓ 繁體中文", "English"]);
});

test("picking a language saves it and reloads; picking the current one does nothing", async () => {
  const { btn, calls } = load("en");
  btn.onclick();
  await calls.menu[1].fn();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.api)), [["/api/prefs", { ui: { lang: "zh-Hant" } }]]);
  assert.equal(calls.replaced, "http://x/");
  calls.api.length = 0;
  await calls.menu[2].fn();
  assert.equal(calls.api.length, 0);
});

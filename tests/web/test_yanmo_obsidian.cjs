// 研墨：导出到 Obsidian（4e）的设置页和对话框里不碰 DOM 的部分。node --test tests/web/test_yanmo_obsidian.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const SETTINGS = {
  vault: "/V/My <Vault>", folders: { notes: "研墨/论文笔记", deep: "研墨/深度剖析", map: "研墨/AI 导图", compare: "研墨/跨论文比较" },
  filename: "{title}", properties: "reviewed: false", ready: true, problem: "", obsidian_dir: true,
  defaults: { notes: "研墨/论文笔记", deep: "研墨/深度剖析", map: "研墨/AI 导图", compare: "研墨/跨论文比较" },
  placeholders: ["title", "year"],
};

function load(o = {}) {
  const calls = [];
  const inputs = [];
  const dlg = { classList: { contains: () => true }, querySelector: (sel) => (sel === "[data-yo]" && inputs.length ? inputs[0] : null) };
  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    $: (sel) => (sel === "#settingsDlg" && !o.noSettings ? dlg : null),
    $$: (sel) => inputs.filter((el) => (sel === "[data-yo]" ? el.dataset.yo : el.dataset.yoFolder)),
    api: (p, opts) => {
      calls.push([p, opts && opts.body]);
      if (o.fail && opts && opts.method === "POST") return Promise.reject(new Error(o.fail));
      return Promise.resolve(p === "/api/yanmo/obsidian" && opts ? Object.assign({}, SETTINGS, opts.body) : SETTINGS);
    },
    ls: { get: (k, d) => d, set() {} },
    settingsTabs: o.noSettings ? undefined : {},
    settingsState: { tab: "obsidian", cfg: {} },
    settingsRender: () => calls.push(["render"]),
    store: o.store,
    state: o.state,
    pid: o.pid,
  };
  const sandbox = {
    window: { PR, addEventListener() {} }, PR, URLSearchParams,
    location: { protocol: o.protocol || "http:", search: "" },
    document: { addEventListener() {}, body: { appendChild() {} } },
    setTimeout, clearTimeout,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/yanmo-obsidian.js"), "utf8"), sandbox);
  return { PR, calls, inputs, dlg };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("settings tab loads, then renders escaped values and the vault status", async () => {
  const { PR, calls } = load();
  const tab = PR.settingsTabs.obsidian, s = PR.settingsState;
  assert.match(tab.render(s), /正在读取/);
  await tick();
  assert.deepEqual(calls.slice(0, 2), [["/api/yanmo/obsidian", undefined], ["render"]]);
  const h = tab.render(s);
  assert.match(h, /value="\/V\/My &lt;Vault&gt;"/);
  assert.match(h, /yo-status ok/);
  assert.match(h, /data-yo-folder="map" value="研墨\/AI 导图"/);
  assert.match(h, /<code>\{year\}<\/code> 年份/);
  s.cfg = {};  // 重新打开设置：再读一次
  assert.match(tab.render(s), /正在读取/);
});

test("vault status: problem, not set, no .obsidian folder", () => {
  const { PR } = load();
  const st = PR.yanmoObsidian.statusHtml;
  assert.match(st({ problem: "找不到 <x>" }), /yo-status bad[^>]*>找不到 &lt;x&gt;/);
  assert.match(st({ ready: false, problem: "" }), /填好以后/);
  assert.match(st({ ready: true, obsidian_dir: false }), /yo-status warn/);
});

test("save only posts when something changed, and stays on the tab when it fails", async () => {
  let env = load();
  const s = env.PR.settingsState;
  env.PR.settingsTabs.obsidian.render(s);
  await tick();
  await env.PR.yanmoSettingsSave(s);
  assert.equal(env.calls.filter(([p, b]) => b).length, 0, "nothing changed");
  const T = env.PR.settingsTabs.obsidian;
  assert.equal(T.dirty(s), false, "just loaded: nothing unsaved");
  s.yo.form.properties = "reviewed: false\nstatus: new";
  assert.equal(T.dirty(s), true, "edited: unsaved");
  s.yo.cfg = {};  // 设置重开后 cfg 换了对象，旧表单不再算未保存
  assert.equal(T.dirty(s), false);
  s.yo.cfg = s.cfg;
  await env.PR.yanmoSettingsSave(s);
  assert.equal(T.dirty(s), false, "saved: baseline moves");
  const posted = env.calls.filter(([, b]) => b);
  assert.equal(posted.length, 1);
  assert.equal(posted[0][1].properties, "reviewed: false\nstatus: new");
  await env.PR.yanmoSettingsSave(s);
  assert.equal(env.calls.filter(([, b]) => b).length, 1, "saved state becomes the new baseline");

  env = load({ fail: "第 1 行要写成“名称: 值”" });
  const s2 = env.PR.settingsState;
  env.PR.settingsTabs.obsidian.render(s2);
  await tick();
  s2.yo.form.properties = "oops";
  s2.tab = "reading";
  await assert.rejects(env.PR.yanmoSettingsSave(s2), /第 1 行/);
  assert.equal(s2.tab, "obsidian");
});

test("sync reads the inputs into the form", async () => {
  const { PR, inputs, dlg } = load();
  const s = PR.settingsState;
  PR.settingsTabs.obsidian.render(s);
  await tick();
  inputs.push({ dataset: { yo: "vault" }, value: "/new/vault" }, { dataset: { yo: "filename" }, value: "{year} {title}" },
    { dataset: { yoFolder: "deep" }, value: "论文/剖析" });
  PR.settingsTabs.obsidian.sync(s, dlg);
  assert.equal(s.yo.form.vault, "/new/vault");
  assert.equal(s.yo.form.filename, "{year} {title}");
  assert.equal(s.yo.form.folders.deep, "论文/剖析");
  assert.equal(s.yo.form.folders.notes, "研墨/论文笔记");
});

test("not offered where there is no backend", () => {
  for (const o of [{ protocol: "file:" }, { store: { mode: "static" } }, { state: { demo: true } }]) {
    const { PR } = load(Object.assign({ pid: "p1" }, o));
    assert.equal(PR.yanmoObsidian.available(), false, JSON.stringify(o));
    assert.equal(PR.yanmoObsidian.readerLink(), "");
    assert.equal(PR.settingsTabs.obsidian, undefined, "no settings tab either");
  }
  const { PR } = load({ pid: "p1", store: { mode: "server" } });
  assert.match(PR.yanmoObsidian.readerLink(), /data-yo-reader/);
  assert.equal(load({ store: { mode: "server" } }).PR.yanmoObsidian.readerLink(), "", "library page has no current paper");
});

test("research page (no settings dialog) still gets the export dialog", () => {
  const { PR } = load({ noSettings: true });
  assert.equal(typeof PR.yanmoObsidian.export, "function");
  assert.equal(PR.yanmoSettingsSave, undefined);
});

test("summary counts each outcome", () => {
  const { PR } = load();
  const r = { items: [{ action: "create" }, { action: "create" }, { action: "update" }, { action: "same" }, { action: "conflict" }] };
  assert.equal(PR.yanmoObsidian.summary(r, false), "新建 2 篇，更新 1 篇，1 篇没变，1 篇没动");
  assert.equal(PR.yanmoObsidian.summary(r, true), "新建了 2 篇，更新了 1 篇，1 篇没变，1 篇没动");
  assert.equal(PR.yanmoObsidian.summary({ items: [] }, true), "");
});

test("properties textarea prefixes a newline for HTML parsing and trims leading/trailing blank lines on save", async () => {
  const env = load();
  const T = env.PR.settingsTabs.obsidian, s = env.PR.settingsState;
  T.render(s);
  await tick();

  // Leading newline is preserved in HTML by emitting a fixed newline right after <textarea ...>
  s.yo.form.properties = "\nreviewed: false";
  const html = T.render(s);
  assert.match(html, /<textarea[^>]*data-yo="properties"[^>]*>\n\nreviewed: false<\/textarea>/);

  // Saving trims leading/trailing blank lines and clears dirty state
  s.yo.form.properties = "\n  \nreviewed: false\ntags: [paper]\n\t\n";
  assert.equal(T.dirty(s), true);
  await env.PR.yanmoSettingsSave(s);
  const posted = env.calls.filter(([, b]) => b);
  assert.equal(posted.length, 1);
  assert.equal(posted[0][1].properties, "reviewed: false\ntags: [paper]");
  assert.equal(s.yo.form.properties, "reviewed: false\ntags: [paper]");
  assert.equal(T.dirty(s), false, "no longer marked dirty after save");
  await env.PR.yanmoSettingsSave(s);
  assert.equal(env.calls.filter(([, b]) => b).length, 1, "does not re-post unchanged properties");
});

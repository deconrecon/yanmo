// 研墨：网页文章（阶段 5）里不碰真实 DOM 的部分：设置页、保存挂接、导入对话框的两个入口、书签。
// node --test tests/web/test_yanmo_web.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function load(o = {}) {
  const calls = [], toasts = [], closed = [];
  const box = { checked: !!o.checked };
  const replies = { checked: false, disabled: false };
  const row = { off: null, classList: { toggle: (c, on) => { row.off = on; } } };
  const dlg = { classList: { contains: () => true },
    querySelector: (sel) => ({ '[data-yw="fxtwitter"]': box, '[data-yw="x_replies"]': replies, '[data-yw-row="x_replies"]': row })[sel] || null };
  const ref = { value: o.ref || "" };
  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    $: (sel) => (sel === "#settingsDlg" ? dlg : sel === "#arxivRef" ? ref : null),
    api: (p, opts) => {
      calls.push([p, opts && opts.body]);
      if (o.fail && opts && opts.method === "POST") return Promise.reject(new Error(o.fail));
      return Promise.resolve(opts && opts.body ? Object.assign({ fxtwitter: false }, opts.body) : { fxtwitter: false });
    },
    toast: (m) => toasts.push(m),
    settingsTabs: {},
    settingsState: { tab: "web", cfg: {} },
    settingsRender: () => calls.push(["render"]),
    yanmoSettingsSave: o.before,
    lang: "zh",
  };
  const desktopCalls = [];
  const win = { PR, addEventListener() {} };
  if (o.desktop) win.easyreadDesktop = { yanmoWebLogin: async (x) => desktopCalls.push(x), yanmoWebLoginClear: async () => desktopCalls.push("clear") };
  const sandbox = { window: win, PR, location: { protocol: "http:", origin: "http://127.0.0.1:18777", search: "" }, document: { addEventListener() {} }, setTimeout, URLSearchParams };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/yanmo-web.js"), "utf8"), sandbox);
  return { PR, calls, toasts, box, replies, row, closed, desktopCalls };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("settings tab: FxTwitter is off until switched on, and says what gets sent", async () => {
  const { PR, calls } = load();
  const tab = PR.settingsTabs.web, s = PR.settingsState;
  assert.match(tab.render(s), /正在读取/);
  await tick();
  assert.deepEqual(calls.slice(0, 2), [["/api/yanmo/web/settings", undefined], ["render"]]);
  const h = tab.render(s);
  assert.match(h, /data-yw="fxtwitter">/, "unchecked");
  assert.match(h, /data-yw="x_replies" disabled>/, "comments: off, and greyed out while FxTwitter is off");
  assert.match(h, /这个开关只管 FxTwitter/);
  assert.match(h, /api\.fxtwitter\.com/);
  assert.match(h, /trafilatura/);
  assert.doesNotMatch(h, /登录后导入<\/h4>/, "no sign-in section outside the desktop app");
  assert.match(h, /href="javascript:void\(window\.open\(&#39;|href="javascript:void\(window\.open\('/);
});

test("save runs the earlier hook first and posts only a change", async () => {
  const order = [];
  const env = load({ before: async () => order.push("obsidian") });
  const s = env.PR.settingsState;
  env.PR.settingsTabs.web.render(s);
  await tick();
  await env.PR.yanmoSettingsSave(s);
  assert.deepEqual(order, ["obsidian"]);
  assert.equal(env.calls.filter(([, b]) => b).length, 0);
  assert.equal(env.PR.settingsTabs.web.dirty(s), false, "just loaded: nothing unsaved");
  env.box.checked = true;
  env.PR.settingsTabs.web.change({ target: env.box }, s);
  assert.equal(env.PR.settingsTabs.web.dirty(s), true, "edited: unsaved");
  await env.PR.yanmoSettingsSave(s);
  assert.equal(env.PR.settingsTabs.web.dirty(s), false, "saved: baseline moves");
  assert.deepEqual(JSON.parse(JSON.stringify(env.calls.filter(([, b]) => b))), [["/api/yanmo/web/settings", { fxtwitter: true, x_replies: false }]]);
  assert.equal(env.replies.disabled, false, "comments switch usable once FxTwitter is on");
  assert.equal(env.row.off, false);
  await env.PR.yanmoSettingsSave(s);
  assert.equal(env.calls.filter(([, b]) => b).length, 1);
  env.replies.checked = true;
  env.PR.settingsTabs.web.change({ target: env.replies }, s);
  await env.PR.yanmoSettingsSave(s);
  assert.deepEqual(JSON.parse(JSON.stringify(env.calls.filter(([, b]) => b).at(-1))), ["/api/yanmo/web/settings", { fxtwitter: true, x_replies: true }]);
  assert.match(env.PR.settingsTabs.web.render(s), /data-yw="x_replies" checked>/);
  env.box.checked = false;
  env.PR.settingsTabs.web.change({ target: env.box }, s);
  assert.equal(env.replies.disabled, true, "FxTwitter off again: comments greyed out, value kept");
  assert.equal(env.row.off, true);

  const bad = load({ fail: "磁盘满了" });
  const s2 = bad.PR.settingsState;
  bad.PR.settingsTabs.web.render(s2);
  await tick();
  bad.box.checked = true;
  bad.PR.settingsTabs.web.sync(s2, { querySelector: (sel) => (sel === '[data-yw="fxtwitter"]' ? bad.box : null) });
  s2.tab = "reading";
  await assert.rejects(bad.PR.yanmoSettingsSave(s2), /磁盘满了/);
  assert.equal(s2.tab, "web");
});

test("bookmarklet opens YanMo with the page link, never imports by itself", () => {
  assert.equal(load().PR.yanmoWeb.bookmarklet(), "javascript:void(window.open('http://127.0.0.1:18777/?import='+encodeURIComponent(location.href)))");
  assert.equal(load({ desktop: true }).PR.yanmoWeb.bookmarklet(), "javascript:void(location.href='yanmo://import?url='+encodeURIComponent(location.href))");
});

test("import dialog entries: paste everywhere, sign-in import only on desktop", async () => {
  assert.match(load().PR.yanmoWeb.importLinks(), /ywPasteGo/);
  assert.doesNotMatch(load().PR.yanmoWeb.importLinks(), /ywLoginGo/);
  const env = load({ desktop: true, ref: "https://example.com/members/1" });
  assert.match(env.PR.yanmoWeb.importLinks(), /ywLoginGo/);
  const target = { closest: (sel) => (sel === "#ywLoginGo" ? {} : null) };
  let closed = 0;
  const handled = env.PR.yanmoWeb.importClick({ target }, () => { closed++; }, () => ({ translate: true, read: false, model: "m" }));
  assert.equal(handled, true);
  assert.equal(closed, 1);
  await tick();
  const sent = env.desktopCalls[0];
  assert.equal(sent.url, "https://example.com/members/1");
  assert.deepEqual(JSON.parse(JSON.stringify(sent.options)), { translate: true, read: false, model: "m" });
  assert.equal(sent.labels.import, "导入这一页");
  assert.equal(sent.labels.collectingReplies, "正在收评论（{n} 条）…");
  const other = { closest: () => null };
  assert.equal(env.PR.yanmoWeb.importClick({ target: other }, () => { closed++; }, () => { throw new Error("not called"); }), false);
  assert.equal(closed, 1);
});

test("blocked web fetch actions carry the blocked URL to paste or desktop login", async () => {
  const webEnv = load();
  const webHtml = webEnv.PR.yanmoWeb.blockedActions("https://mp.weixin.qq.com/s/abc");
  assert.match(webHtml, /data-yw-blocked="paste"/);
  assert.match(webHtml, /data-url="https:\/\/mp\.weixin\.qq\.com\/s\/abc"/);
  assert.doesNotMatch(webHtml, /data-yw-blocked="login"/);

  const deskEnv = load({ desktop: true, ref: "" });
  const deskHtml = deskEnv.PR.yanmoWeb.blockedActions("https://x.com/ada/status/100");
  assert.match(deskHtml, /data-yw-blocked="paste"/);
  assert.match(deskHtml, /data-yw-blocked="login"/);
  assert.match(deskHtml, /data-url="https:\/\/x\.com\/ada\/status\/100"/);

  let closed = 0;
  const loginBtn = { dataset: { ywBlocked: "login", url: "https://x.com/ada/status/100" } };
  const target = { closest: (sel) => (sel === "[data-yw-blocked]" ? loginBtn : null) };
  const handled = deskEnv.PR.yanmoWeb.importClick({ target }, () => { closed++; }, () => ({ translate: true, read: false, model: "m" }));
  assert.equal(handled, true);
  assert.equal(closed, 1);
  await tick();
  assert.equal(deskEnv.desktopCalls[0].url, "https://x.com/ada/status/100");
  assert.deepEqual(JSON.parse(JSON.stringify(deskEnv.desktopCalls[0].options)), { translate: true, read: false, model: "m" });
});

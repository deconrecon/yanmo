// 研墨：MinerU PDF 解析设置页（阶段 6）。node --test tests/web/test_yanmo_mineru.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function defaultData(over = {}) {
  const settings = Object.assign({
    enabled: false,
    tier: "standard",
    autostart: true,
    services: [{ url: "http://127.0.0.1:18800", local: true, key: "••••" }],
  }, over.settings || {});
  const local = Object.assign({
    installed: "/opt/bin/mineru-kit",
    running: false,
    ours: false,
    port: 18800,
    url: "http://127.0.0.1:18800",
  }, over.local || {});
  return { settings, local };
}

function makeTarget(attrs = {}) {
  const dataset = attrs.dataset || {};
  const node = {
    dataset,
    closest(sel) {
      if (sel === "[data-ym-act]" && dataset.ymAct) return node;
      if (sel === "[data-ym-copy]" && dataset.ymCopy != null) return node;
      return null;
    },
  };
  return node;
}

function load(o = {}) {
  const calls = [];
  const toasts = [];
  const copied = [];
  const dom = Object.assign({ inputs: [], bySel: {} }, o.dom || {});
  const dlg = {
    classList: { contains: () => true },
    querySelector: (sel) => dom.bySel[sel] || null,
    querySelectorAll: (sel) => (sel === "[data-ym-svc]" ? dom.inputs : []),
  };
  const initData = defaultData(o);
  const PR = {
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    icon: () => "",
    $: (sel) => (sel === "#settingsDlg" && !o.noSettings ? dlg : null),
    $$: (sel) => (sel === "[data-ym-svc]" ? dom.inputs : []),
    toast: (m) => toasts.push(m),
    api: (p, opts) => {
      calls.push([p, (opts && opts.method) || "GET", opts && opts.body]);
      if (o.api) return o.api(p, opts, initData);
      if (p === "/api/yanmo/mineru" && (!opts || opts.method !== "POST")) {
        return Promise.resolve(JSON.parse(JSON.stringify(initData)));
      }
      if (p === "/api/yanmo/mineru" && opts && opts.method === "POST") {
        if (o.saveFail) return Promise.reject(new Error(o.saveFail));
        return Promise.resolve({ settings: opts.body, local: initData.local });
      }
      return Promise.resolve({});
    },
    settingsTabs: o.noSettings ? undefined : {},
    settingsState: { tab: "mineru", cfg: {} },
    settingsRender: () => calls.push(["render"]),
    yanmoSettingsSave: o.before,
    store: o.store,
    state: o.state,
  };
  const sandbox = {
    window: { PR, addEventListener() {} },
    PR,
    URL,
    URLSearchParams,
    history: { replaceState() {} },
    location: { protocol: o.protocol || "http:", search: "", href: "http://127.0.0.1:18777/" },
    document: { addEventListener() {} },
    navigator: { clipboard: { writeText: async (txt) => { copied.push(txt); } } },
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/yanmo-mineru.js"), "utf8"), sandbox);
  return { PR, calls, toasts, copied, dom, dlg };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test("local status: not installed, how-to-install toggle, copy and recheck", async () => {
  let installed = null;
  const env = load({
    local: { installed: null, running: false, ours: false },
    api: async (p) => ({
      settings: defaultData().settings,
      local: { installed, running: false, ours: false, port: 18800, url: "http://127.0.0.1:18800" },
    }),
  });
  const tab = env.PR.settingsTabs.mineru, s = env.PR.settingsState;
  assert.match(tab.render(s), /正在读取/);
  await tick();

  let h = tab.render(s);
  assert.match(h, /这台电脑还没装 MinerU。/);
  assert.match(h, /data-ym-act="toggle-install"[^>]*>怎么装<\/button>/);
  assert.doesNotMatch(h, /mineru-kit models download/);

  // 展开安装说明
  const redraw = await tab.click({ target: makeTarget({ dataset: { ymAct: "toggle-install" } }) }, s);
  assert.equal(redraw, true);
  h = tab.render(s);
  assert.match(h, /uv tool install &quot;mineru&gt;=4\.3,&lt;5&quot;/);
  assert.match(h, /mineru-kit models download --tier standard/);
  assert.match(h, /data-ym-act="recheck"[^>]*>重新检查<\/button>/);

  // 复制第一条命令
  await tab.click({ target: makeTarget({ dataset: { ymCopy: "0" } }) }, s);
  assert.deepEqual(env.copied, ['uv tool install "mineru>=4.3,<5"']);

  // 安装好后点重新检查
  installed = "/usr/local/bin/mineru-kit";
  await tab.click({ target: makeTarget({ dataset: { ymAct: "recheck" } }) }, s);
  h = tab.render(s);
  assert.match(h, /已安装，没有运行。/);
  assert.match(h, /data-ym-act="start"[^>]*>启动<\/button>/);
});

test("local status: installed not running (autostart note, starting state, start error) and running (ours true/false)", async () => {
  let finishStart;
  const env = load({
    settings: { enabled: true, tier: "standard", autostart: true, services: [] },
    local: { installed: "/opt/mineru-kit", running: false, ours: false, port: 18800, url: "http://127.0.0.1:18800" },
    api: (p, opts, init) => {
      if (p === "/api/yanmo/mineru") return Promise.resolve(JSON.parse(JSON.stringify(init)));
      if (p === "/api/yanmo/mineru/local/start") return new Promise((resolve, reject) => { finishStart = { resolve, reject }; });
      if (p === "/api/yanmo/mineru/local/stop") return Promise.resolve({ installed: "/opt/mineru-kit", running: false, ours: false, port: 18800, url: "http://127.0.0.1:18800" });
      return Promise.resolve({});
    },
  });
  const tab = env.PR.settingsTabs.mineru, s = env.PR.settingsState;
  tab.render(s);
  await tick();

  let h = tab.render(s);
  assert.match(h, /已安装，没有运行。/);
  assert.match(h, /data-ym-act="start"[^>]*>启动<\/button>/);
  assert.match(h, /翻译需要时会自动启动，空闲 10 分钟自动停止/);

  // 关掉 autostart，自动启动提示消失
  s.ym.form.autostart = false;
  h = tab.render(s);
  assert.doesNotMatch(h, /空闲 10 分钟自动停止/);

  // 点击启动：等待中按钮禁用并显示“启动中…”
  const startPromise = tab.click({ target: makeTarget({ dataset: { ymAct: "start" } }) }, s);
  h = tab.render(s);
  assert.match(h, /data-ym-act="start" disabled>.*启动中…<\/button>/);

  // 启动失败：页内显示错误原因
  finishStart.reject(new Error("端口 18800 已被占用"));
  await startPromise;
  h = tab.render(s);
  assert.match(h, /ym-msg bad[^>]*>端口 18800 已被占用<\/p>/);

  // 再次启动成功且 ours = true -> 显示停止按钮
  const startPromise2 = tab.click({ target: makeTarget({ dataset: { ymAct: "start" } }) }, s);
  finishStart.resolve({ installed: "/opt/mineru-kit", running: true, ours: true, port: 18800, url: "http://127.0.0.1:18800" });
  await startPromise2;
  h = tab.render(s);
  assert.match(h, /运行中（http:\/\/127\.0\.0\.1:18800）/);
  assert.match(h, /data-ym-act="stop"[^>]*>停止<\/button>/);
  assert.doesNotMatch(h, /不是研墨启动的/);

  // 停止成功
  await tab.click({ target: makeTarget({ dataset: { ymAct: "stop" } }) }, s);
  assert.match(tab.render(s), /已安装，没有运行。/);

  // 运行中且 ours = false：不显示停止按钮，改成小字
  const envExt = load({
    local: { installed: "/opt/mineru-kit", running: true, ours: false, port: 18800, url: "http://127.0.0.1:18800" },
  });
  const sExt = envExt.PR.settingsState;
  envExt.PR.settingsTabs.mineru.render(sExt);
  await tick();
  const hExt = envExt.PR.settingsTabs.mineru.render(sExt);
  assert.match(hExt, /运行中（http:\/\/127\.0\.0\.1:18800）/);
  assert.doesNotMatch(hExt, /data-ym-act="stop"/);
  assert.match(hExt, /不是研墨启动的，研墨不会停止它/);
});

test("save posts updated enabled/tier/autostart/services, keeps masked key verbatim, and chains prior hook", async () => {
  const order = [];
  const env = load({
    before: async () => order.push("earlier"),
    settings: {
      enabled: false,
      tier: "standard",
      autostart: true,
      services: [
        { url: "http://127.0.0.1:18800", local: true, key: "••••" },
        { url: "https://example.com/mineru", local: false, key: "••••" },
      ],
    },
  });
  const tab = env.PR.settingsTabs.mineru, s = env.PR.settingsState;
  tab.render(s);
  await tick();

  // 未改动不发 POST，但链上前序钩子照常执行
  assert.equal(tab.dirty(s), false);
  await env.PR.yanmoSettingsSave(s);
  assert.deepEqual(order, ["earlier"]);
  assert.equal(env.calls.filter(([, m]) => m === "POST").length, 0);

  // 通过 sync 改开关、改档位、改 autostart
  env.dom.bySel['[data-ym="enabled"]'] = { checked: true };
  env.dom.bySel['[data-ym="autostart"]'] = { checked: false };
  env.dom.bySel['[data-ym="tier"]'] = { value: "advanced" };
  tab.sync(s, env.dlg);
  assert.equal(tab.dirty(s), true);

  // 删掉第二条地址，再新增一条地址
  await tab.click({ target: makeTarget({ dataset: { ymAct: "del", ymIdx: "1" } }) }, s);
  assert.equal(s.ym.form.services.length, 1);
  await tab.click({ target: makeTarget({ dataset: { ymAct: "add" } }) }, s);
  assert.equal(s.ym.form.services.length, 2);
  s.ym.form.services[1] = { url: "https://example.com/api", local: false, key: "new-secret" };

  await env.PR.yanmoSettingsSave(s);
  const posts = env.calls.filter(([p, m]) => p === "/api/yanmo/mineru" && m === "POST");
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(posts[0][2])), {
    enabled: true,
    tier: "advanced",
    autostart: false,
    services: [
      { url: "http://127.0.0.1:18800", local: true, key: "••••" },
      { url: "https://example.com/api", local: false, key: "new-secret" },
    ],
  });
  assert.equal(tab.dirty(s), false, "baseline updated after save");

  // 再次保存不重复 POST
  await env.PR.yanmoSettingsSave(s);
  assert.equal(env.calls.filter(([p, m]) => p === "/api/yanmo/mineru" && m === "POST").length, 1);
});

test("service test: v1 full, partial fields, legacy flavor, and failure display", async () => {
  let reply = null;
  let rejectWith = null;
  const env = load({
    settings: {
      enabled: true,
      tier: "standard",
      autostart: true,
      services: [{ url: "http://127.0.0.1:18800", local: true, key: "••••" }],
    },
    api: (p, opts, init) => {
      if (p === "/api/yanmo/mineru") return Promise.resolve(JSON.parse(JSON.stringify(init)));
      if (p === "/api/yanmo/mineru/test") {
        if (rejectWith) return Promise.reject(new Error(rejectWith));
        return Promise.resolve(reply);
      }
      return Promise.resolve({});
    },
  });
  const tab = env.PR.settingsTabs.mineru, s = env.PR.settingsState;
  tab.render(s);
  await tick();

  // v1 完整返回
  reply = { ok: true, flavor: "v1", version: "4.3.0", tiers: ["flash", "basic", "standard"], error: null };
  await tab.click({ target: makeTarget({ dataset: { ymAct: "test", ymIdx: "0" } }) }, s);
  const testCall = env.calls.find(([p]) => p === "/api/yanmo/mineru/test");
  assert.deepEqual(JSON.parse(JSON.stringify(testCall[2])), {
    service: { url: "http://127.0.0.1:18800", local: true, key: "••••" },
  });
  assert.match(tab.render(s), /ym-msg ok ym-svc-res[^>]*>已连接 · MinerU 4\.3\.0 · 可用档位：flash, basic, standard<\/p>/);

  // version 和 tiers 为 null 时省略对应部分，legacy 显示“（旧版接口）”
  reply = { ok: true, flavor: "legacy", version: null, tiers: null, error: null };
  await tab.click({ target: makeTarget({ dataset: { ymAct: "test", ymIdx: "0" } }) }, s);
  assert.match(tab.render(s), /ym-msg ok ym-svc-res[^>]*>已连接（旧版接口）<\/p>/);

  // legacy 但带 version
  reply = { ok: true, flavor: "legacy", version: "2.5.0", tiers: null, error: null };
  await tab.click({ target: makeTarget({ dataset: { ymAct: "test", ymIdx: "0" } }) }, s);
  assert.match(tab.render(s), /ym-msg ok ym-svc-res[^>]*>已连接 · MinerU 2\.5\.0（旧版接口）<\/p>/);

  // ok: false 显示 error
  reply = { ok: false, flavor: null, version: null, tiers: null, error: "认证失败：Key 无效" };
  await tab.click({ target: makeTarget({ dataset: { ymAct: "test", ymIdx: "0" } }) }, s);
  assert.match(tab.render(s), /ym-msg bad ym-svc-res[^>]*>认证失败：Key 无效<\/p>/);

  // 网络/接口抛错
  rejectWith = "连接超时";
  await tab.click({ target: makeTarget({ dataset: { ymAct: "test", ymIdx: "0" } }) }, s);
  assert.match(tab.render(s), /ym-msg bad ym-svc-res[^>]*>连接超时<\/p>/);
});

test("invalid URL shows inline hint, blocks test request and refuses to submit on save", async () => {
  const env = load({
    settings: {
      enabled: true,
      tier: "standard",
      autostart: true,
      services: [{ url: "http://127.0.0.1:18800", local: true, key: "" }],
    },
  });
  const tab = env.PR.settingsTabs.mineru, s = env.PR.settingsState;
  tab.render(s);
  await tick();

  // 通过 sync 写入非 http/https 地址
  const errEl = { hidden: true, textContent: "" };
  const urlInput = { dataset: { ymSvc: "url", ymIdx: "0" }, value: "ftp://127.0.0.1:18800", classList: { toggle() {} } };
  env.dom.inputs.push(urlInput);
  env.dom.bySel['[data-ym-err="0"]'] = errEl;
  tab.sync(s, env.dlg);

  assert.equal(errEl.hidden, false);
  assert.match(errEl.textContent, /http:\/\/ 或 https:\/\//);
  assert.match(tab.render(s), /ym-svc-url invalid/);
  assert.match(tab.render(s), /data-ym-err="0" role="alert">地址要以 http:\/\/ 或 https:\/\/ 开头<\/p>/);

  // 点“测试”不发请求，也不重复显示第二条相同报错
  await tab.click({ target: makeTarget({ dataset: { ymAct: "test", ymIdx: "0" } }) }, s);
  assert.equal(env.calls.filter(([p]) => p === "/api/yanmo/mineru/test").length, 0);
  assert.match(tab.render(s), /data-ym-res="0"[^>]*hidden><\/p>/);

  // 切到别的页点保存：不发 POST，跳回 mineru 页并报错
  s.tab = "reading";
  await assert.rejects(env.PR.yanmoSettingsSave(s), /http:\/\/ 或 https:\/\//);
  assert.equal(s.tab, "mineru");
  assert.equal(env.calls.filter(([p, m]) => p === "/api/yanmo/mineru" && m === "POST").length, 0);

  // 修正地址并留一条空行：空行不报格式错，保存时自动忽略空行
  urlInput.value = "http://127.0.0.1:18800";
  tab.sync(s, env.dlg);
  assert.equal(errEl.hidden, true);
  await tab.click({ target: makeTarget({ dataset: { ymAct: "add" } }) }, s);
  assert.doesNotMatch(tab.render(s), /data-ym-err="1" role="alert">地址要以/);
  s.ym.form.tier = "basic";
  await env.PR.yanmoSettingsSave(s);
  const post = env.calls.find(([p, m]) => p === "/api/yanmo/mineru" && m === "POST");
  assert.ok(post);
  assert.deepEqual(JSON.parse(JSON.stringify(post[2].services)), [
    { url: "http://127.0.0.1:18800", local: true, key: "" },
  ]);
});

test("not registered where there is no backend", () => {
  for (const o of [{ protocol: "file:" }, { store: { mode: "static" } }, { state: { demo: true } }]) {
    const { PR } = load(o);
    assert.equal(PR.yanmoMineru.available(), false, JSON.stringify(o));
    assert.equal(PR.settingsTabs.mineru, undefined);
  }
});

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
  const data = { settings, local };
  if (!("install" in over)) {
    data.install = {
      supported: true,
      state: "idle",
      steps: ["uv", "mineru", "models"],
      step: null,
      index: 0,
      line: "",
      error: "",
      has_uv: true,
      incomplete: false,
      log: "/tmp/mineru-install.log",
    };
  } else if (over.install !== undefined) {
    data.install = over.install === null ? null : Object.assign({
      supported: true,
      state: "idle",
      steps: ["uv", "mineru", "models"],
      step: null,
      index: 0,
      line: "",
      error: "",
      has_uv: true,
      incomplete: false,
      log: "/tmp/mineru-install.log",
    }, over.install);
  }
  return data;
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
  const confirms = [];
  const timers = new Map();
  let nextTimerId = 1;
  let dlgOpen = true;
  const dom = Object.assign({ inputs: [], bySel: {} }, o.dom || {});
  const dlg = {
    classList: { contains: (c) => (c === "open" ? dlgOpen : false) },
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
    confirm: async (opts) => {
      confirms.push(JSON.parse(JSON.stringify({ title: opts.title, body: opts.body, ok: opts.ok })));
      return o.confirm ? o.confirm(opts) : true;
    },
    api: (p, opts) => {
      calls.push([p, (opts && opts.method) || "GET", opts && opts.body]);
      if (o.api) return o.api(p, opts, initData);
      if (p === "/api/yanmo/mineru" && (!opts || opts.method !== "POST")) {
        return Promise.resolve(JSON.parse(JSON.stringify(initData)));
      }
      if (p === "/api/yanmo/mineru" && opts && opts.method === "POST") {
        if (o.saveFail) return Promise.reject(new Error(o.saveFail));
        return Promise.resolve({ settings: opts.body, local: initData.local, install: initData.install });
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
  const fakeSetTimeout = (fn, ms) => {
    const id = nextTimerId++;
    timers.set(id, { fn, ms });
    return id;
  };
  const fakeClearTimeout = (id) => { timers.delete(id); };
  const runTimers = async () => {
    const list = Array.from(timers.entries());
    timers.clear();
    for (const [, t] of list) await t.fn();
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
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/yanmo-mineru.js"), "utf8"), sandbox);
  return {
    PR, calls, toasts, copied, confirms, dom, dlg, timers, runTimers,
    setOpen: (v) => { dlgOpen = v; },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test("local status: not installed, one-click install button, manual commands with --python 3.13, copy and recheck", async () => {
  let installed = null;
  const env = load({
    local: { installed: null, running: false, ours: false },
    install: { supported: true, state: "idle", has_uv: true, incomplete: false },
    api: async () => ({
      settings: defaultData().settings,
      local: { installed, running: false, ours: false, port: 18800, url: "http://127.0.0.1:18800" },
      install: { supported: true, state: "idle", has_uv: true, incomplete: false, steps: ["mineru", "models"], step: null, index: 0, line: "", error: "" },
    }),
  });
  const tab = env.PR.settingsTabs.mineru, s = env.PR.settingsState;
  assert.match(tab.render(s), /正在读取/);
  await tick();

  let h = tab.render(s);
  assert.match(h, /这台电脑还没装 MinerU。/);
  assert.match(h, /class="btn sm accent"[^>]*data-ym-act="install"[^>]*>一键安装<\/button>/);
  assert.match(h, /data-ym-act="toggle-install"[^>]*>自己在终端装<\/button>/);
  assert.match(h, /要下载约 2\.5 GB/);
  assert.doesNotMatch(h, /mineru-kit models download/);

  // 展开“自己在终端装”
  const redraw = await tab.click({ target: makeTarget({ dataset: { ymAct: "toggle-install" } }) }, s);
  assert.equal(redraw, true);
  h = tab.render(s);
  assert.match(h, /在终端里依次运行下面的命令：/);
  assert.match(h, /uv tool install --python 3\.13 &quot;mineru&gt;=4\.3,&lt;5&quot;/);
  assert.match(h, /~\/\.local\/bin\/mineru-kit models download --tier standard/);
  assert.doesNotMatch(h, /astral\.sh\/uv\/install\.sh/);
  assert.match(h, /data-ym-act="recheck"[^>]*>重新检查<\/button>/);

  // 复制第一条命令
  await tab.click({ target: makeTarget({ dataset: { ymCopy: "0" } }) }, s);
  assert.deepEqual(JSON.parse(JSON.stringify(env.copied)), ['uv tool install --python 3.13 "mineru>=4.3,<5"']);

  // 安装好后点重新检查
  installed = "/usr/local/bin/mineru-kit";
  await tab.click({ target: makeTarget({ dataset: { ymAct: "recheck" } }) }, s);
  h = tab.render(s);
  assert.match(h, /已安装，没有运行。/);
  assert.match(h, /data-ym-act="start"[^>]*>启动<\/button>/);
});

test("manual commands include curl uv install when has_uv is false", async () => {
  const env = load({
    local: { installed: null, running: false, ours: false },
    install: { supported: true, state: "idle", has_uv: false, incomplete: false },
  });
  const tab = env.PR.settingsTabs.mineru, s = env.PR.settingsState;
  tab.render(s);
  await tick();

  assert.deepEqual(JSON.parse(JSON.stringify(env.PR.yanmoMineru.installCmds(false))), [
    "curl -LsSf https://astral.sh/uv/install.sh | sh",
    '~/.local/bin/uv tool install --python 3.13 "mineru>=4.3,<5"',
    "~/.local/bin/mineru-kit models download --tier standard",
  ]);

  await tab.click({ target: makeTarget({ dataset: { ymAct: "toggle-install" } }) }, s);
  const h = tab.render(s);
  assert.match(h, /curl -LsSf https:\/\/astral\.sh\/uv\/install\.sh \| sh/);
  assert.match(h, /~\/\.local\/bin\/uv tool install --python 3\.13 &quot;mineru&gt;=4\.3,&lt;5&quot;/);

  await tab.click({ target: makeTarget({ dataset: { ymCopy: "0" } }) }, s);
  assert.deepEqual(JSON.parse(JSON.stringify(env.copied)), ["curl -LsSf https://astral.sh/uv/install.sh | sh"]);
});

test("one-click install confirms before POST, polls running progress without redrawing inputs, and cancels after confirm", async () => {
  let allowConfirm = false;
  let pollReply = {
    install: {
      supported: true, state: "running", steps: ["uv", "mineru", "models"], step: "mineru", index: 2,
      line: "Installing mineru 4.3.0...", error: "", has_uv: true, incomplete: true,
    },
    local: { installed: null, running: false, ours: false, port: 18800, url: "http://127.0.0.1:18800" },
  };
  const localBox = { innerHTML: "" };
  const env = load({
    local: { installed: null, running: false, ours: false },
    install: { supported: true, state: "idle", has_uv: false, incomplete: false },
    dom: { bySel: { "[data-ym-local-box]": localBox } },
    confirm: () => allowConfirm,
    api: (p, opts, init) => {
      if (p === "/api/yanmo/mineru") return Promise.resolve(JSON.parse(JSON.stringify(init)));
      if (p === "/api/yanmo/mineru/local/install") {
        return Promise.resolve({
          install: {
            supported: true, state: "running", steps: ["uv", "mineru", "models"], step: "uv", index: 1,
            line: "Downloading uv...", error: "", has_uv: false, incomplete: true,
          },
          local: init.local,
        });
      }
      if (p === "/api/yanmo/mineru/install") return Promise.resolve(JSON.parse(JSON.stringify(pollReply)));
      if (p === "/api/yanmo/mineru/local/install/cancel") {
        return Promise.resolve({
          install: {
            supported: true, state: "cancelled", steps: ["uv", "mineru", "models"], step: "mineru", index: 2,
            line: "", error: "", has_uv: true, incomplete: true,
          },
          local: init.local,
        });
      }
      return Promise.resolve({});
    },
  });
  const tab = env.PR.settingsTabs.mineru, s = env.PR.settingsState;
  tab.render(s);
  await tick();

  // 点取消确认 -> 不发 POST
  await tab.click({ target: makeTarget({ dataset: { ymAct: "install" } }) }, s);
  assert.equal(env.confirms.length, 1);
  assert.equal(env.confirms[0].title, "开始安装 MinerU？");
  assert.equal(env.calls.filter(([p]) => p === "/api/yanmo/mineru/local/install").length, 0);

  // 确认后 POST 开始安装
  allowConfirm = true;
  await tab.click({ target: makeTarget({ dataset: { ymAct: "install" } }) }, s);
  assert.equal(env.calls.filter(([p, m]) => p === "/api/yanmo/mineru/local/install" && m === "POST").length, 1);
  assert.match(localBox.innerHTML, /正在安装 MinerU：第 1 步，共 3 步，下载安装工具 uv/);
  assert.match(localBox.innerHTML, /Downloading uv\.\.\./);
  assert.match(localBox.innerHTML, /data-ym-act="install-cancel"[^>]*>取消<\/button>/);
  assert.match(localBox.innerHTML, /可以关掉设置，装好后回来就能看到。/);

  // 轮询一次：更新到第 2 步，且只更新 localBox，不触发全页 settingsRender
  const rendersBefore = env.calls.filter(([p]) => p === "render").length;
  await env.runTimers();
  assert.equal(env.calls.filter(([p]) => p === "/api/yanmo/mineru/install").length, 1);
  assert.equal(env.calls.filter(([p]) => p === "render").length, rendersBefore);
  assert.match(localBox.innerHTML, /正在安装 MinerU：第 2 步，共 3 步，安装 MinerU 程序/);
  assert.match(localBox.innerHTML, /Installing mineru 4\.3\.0\.\.\./);

  // 点取消先确认再 POST cancel
  await tab.click({ target: makeTarget({ dataset: { ymAct: "install-cancel" } }) }, s);
  assert.equal(env.confirms[env.confirms.length - 1].title, "取消安装？");
  assert.equal(env.calls.filter(([p, m]) => p === "/api/yanmo/mineru/local/install/cancel" && m === "POST").length, 1);
  assert.match(localBox.innerHTML, /安装已取消。/);
  assert.match(localBox.innerHTML, /继续安装/);
  assert.equal(env.timers.size, 0);
});

test("failed install shows error, resume button and no-redownload hint", async () => {
  const env = load({
    local: { installed: null, running: false, ours: false },
    install: {
      supported: true, state: "failed", steps: ["uv", "mineru", "models"], step: "mineru", index: 2,
      line: "timeout", error: "安装 MinerU 程序没成功（退出码 1）：timeout", has_uv: true, incomplete: true,
    },
  });
  const tab = env.PR.settingsTabs.mineru, s = env.PR.settingsState;
  tab.render(s);
  await tick();

  const h = tab.render(s);
  assert.match(h, /ym-msg bad[^>]*>安装 MinerU 程序没成功（退出码 1）：timeout<\/p>/);
  assert.match(h, /data-ym-act="install"[^>]*>继续安装<\/button>/);
  assert.match(h, /已经下好的不会重下。/);
});

test("install completion reloads settings, appends local URL when dirty, and shows completion hint", async () => {
  let installed = null;
  let state = "running";
  let services = [{ url: "https://remote.example.com", local: false, key: "" }];
  const env = load({
    settings: { enabled: false, tier: "standard", autostart: true, services },
    local: { installed: null, running: false, ours: false },
    install: { supported: true, state: "running", steps: ["models"], step: "models", index: 1, line: "90%", error: "", has_uv: true, incomplete: true, downloaded: 1.5 * 1024 ** 3 },
    api: (p) => {
      if (p === "/api/yanmo/mineru") {
        return Promise.resolve({
          settings: { enabled: false, tier: "standard", autostart: true, services: JSON.parse(JSON.stringify(services)) },
          local: { installed, running: false, ours: false, port: 18800, url: "http://127.0.0.1:18800" },
          install: { supported: true, state, steps: ["models"], step: state === "done" ? null : "models", index: 1, line: "", error: "", has_uv: true, incomplete: state !== "done", downloaded: state === "done" ? 0 : 1.5 * 1024 ** 3 },
        });
      }
      if (p === "/api/yanmo/mineru/install") {
        return Promise.resolve({
          install: { supported: true, state, steps: ["models"], step: state === "done" ? null : "models", index: 1, line: "", error: "", has_uv: true, incomplete: state !== "done" },
          local: { installed, running: false, ours: false, port: 18800, url: "http://127.0.0.1:18800" },
        });
      }
      return Promise.resolve({});
    },
  });
  const tab = env.PR.settingsTabs.mineru, s = env.PR.settingsState;
  tab.render(s);
  await tick();
  assert.match(tab.render(s), /已下载 1\.5 GB/);

  // 用户在安装期间改了表单（dirty = true），后端装完后补了本机地址
  s.ym.form.tier = "basic";
  assert.equal(tab.dirty(s), true);

  installed = "/Users/me/.local/bin/mineru-kit";
  state = "done";
  services = [
    { url: "https://remote.example.com", local: false, key: "" },
    { url: "http://127.0.0.1:18800", local: true, key: "" },
  ];

  await env.runTimers();
  assert.equal(s.ym.form.tier, "basic", "user edit preserved when dirty");
  assert.deepEqual(
    JSON.parse(JSON.stringify(s.ym.form.services.map((x) => x.url))),
    ["https://remote.example.com", "http://127.0.0.1:18800"]
  );
  const h = tab.render(s);
  assert.match(h, /ym-msg ok[^>]*>MinerU 装好了。 打开最上面的开关，翻译和整理原文时就会用它。<\/p>/);

  // 设置关掉或换页时停止轮询
  const envClosed = load({
    local: { installed: null, running: false, ours: false },
    install: { supported: true, state: "running", steps: ["models"], step: "models", index: 1, line: "10%", error: "", has_uv: true, incomplete: true },
  });
  envClosed.PR.settingsTabs.mineru.render(envClosed.PR.settingsState);
  await tick();
  assert.equal(envClosed.timers.size, 1);
  envClosed.setOpen(false);
  await envClosed.runTimers();
  assert.equal(envClosed.calls.filter(([p]) => p === "/api/yanmo/mineru/install").length, 0);
  assert.equal(envClosed.timers.size, 0);
});

test("unsupported platform or missing install field falls back to how-to-install only", async () => {
  for (const inst of [{ supported: false, state: "idle", has_uv: false }, null]) {
    const env = load({
      local: { installed: null, running: false, ours: false },
      install: inst,
    });
    const tab = env.PR.settingsTabs.mineru, s = env.PR.settingsState;
    tab.render(s);
    await tick();
    const h = tab.render(s);
    assert.match(h, /这台电脑还没装 MinerU。/);
    assert.match(h, /data-ym-act="toggle-install"[^>]*>怎么装<\/button>/);
    assert.doesNotMatch(h, /data-ym-act="install"/);
  }
});

test("installed but incomplete shows resume install below start row", async () => {
  const env = load({
    local: { installed: "/Users/me/.local/bin/mineru-kit", running: false, ours: false },
    install: {
      supported: true, state: "failed", steps: ["mineru", "models"], step: "models", index: 2,
      line: "", error: "上次安装没装完，点“继续安装”接着装。", has_uv: true, incomplete: true,
    },
  });
  const tab = env.PR.settingsTabs.mineru, s = env.PR.settingsState;
  tab.render(s);
  await tick();

  const h = tab.render(s);
  assert.match(h, /已安装，没有运行。/);
  assert.match(h, /data-ym-act="start"[^>]*>启动<\/button>/);
  assert.match(h, /ym-msg bad[^>]*>上次安装没装完，点“继续安装”接着装。<\/p>/);
  assert.match(h, /data-ym-act="install"[^>]*>继续安装<\/button>/);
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

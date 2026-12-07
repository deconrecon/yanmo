// 研墨：全部重新翻译语言选择与其余翻译确认框的只读语言提示。node --test tests/web/test_yanmo_retranslate_target.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const TASK_SRC = fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/translation-task.js"), "utf8");
const RETARGET_SRC = fs.readFileSync(path.join(__dirname, "../../easyread/web/js/common/yanmo-retarget.js"), "utf8");

function makeDialogElement(html) {
  const listeners = {};
  const optMatch = html.match(/<option value="([^"]+)" selected>/);
  const textarea = { value: "", disabled: false, focus() {} };
  const goBtn = {
    disabled: false,
    focused: false,
    focus() { this.focused = true; },
    closest(sel) { return sel === "[data-translation-go]" ? goBtn : null; },
  };
  const cancelBtn = {
    disabled: false,
    closest(sel) { return sel === "[data-translation-cancel]" ? cancelBtn : null; },
  };
  const select = /data-translation-target(?![-\w])/.test(html)
    ? { value: optMatch ? optMatch[1] : "", disabled: false }
    : null;
  const details = { open: false };
  const el = {
    html,
    removed: false,
    textarea,
    select,
    goBtn,
    cancelBtn,
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    remove() { this.removed = true; },
    querySelector(sel) {
      if (sel === "textarea") return textarea;
      if (sel === "[data-translation-go]") return goBtn;
      if (sel === "[data-translation-target]") return select;
      if (sel === "details") return details;
      return null;
    },
    querySelectorAll() {
      return [goBtn, cancelBtn, textarea].concat(select ? [select] : []);
    },
    clickGo() {
      for (const fn of (listeners.click || []).slice()) fn({ target: goBtn });
    },
    clickCancel() {
      for (const fn of (listeners.click || []).slice()) fn({ target: cancelBtn });
    },
  };
  return el;
}

function setup(opts = {}) {
  const apiCalls = [];
  const dialogs = [];
  const PR = {
    target: opts.target || "zh",
    TARGETS: [
      ["zh", "简体中文"],
      ["zh-Hant", "繁体中文"],
      ["en", "英语"],
      ["ja", "日语"],
    ],
    t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => (v && k in v ? v[k] : "{" + k + "}")),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    el: (_tag, _attrs, html) => makeDialogElement(String(html || "")),
    toast() {},
    api: (url, req) => {
      apiCalls.push({ url, method: req && req.method, body: req && req.body });
      return Promise.resolve({ ok: true });
    },
  };
  PR.canonTarget = (code) => ({ "zh-TW": "zh-Hant", "zh-HK": "zh-Hant", "zh-MO": "zh-Hant", "zh-Hans": "zh", "zh-CN": "zh", auto: PR.target })[code] || code;
  PR.targetName = (code) => {
    code = PR.canonTarget(code);
    return code === "zh" || !code ? "中文" : (PR.TARGETS.find(([k]) => k === code) || PR.TARGETS[0])[1];
  };
  if (opts.libItems) {
    PR.lib = { byId: (id) => opts.libItems.find((x) => x.id === id) || null };
  }
  if (opts.readerMeta) {
    PR.pid = opts.pid || "p1";
    PR.state = { paper: { meta: opts.readerMeta } };
  }

  const sandbox = {
    window: { PR },
    PR,
    document: {
      body: { appendChild(el) { dialogs.push(el); return el; } },
      addEventListener() {},
      removeEventListener() {},
    },
    setTimeout,
    clearTimeout,
    Promise,
    Array,
    Object,
    String,
  };
  vm.runInNewContext(TASK_SRC, sandbox);
  vm.runInNewContext(RETARGET_SRC, sandbox);
  return { PR, apiCalls, dialogs };
}

test("retranslate-all defaults to global target, shows current-language hint when different, and routes via yanmoRetarget.translate", async () => {
  const env = setup({ target: "zh" });
  const retargetCalls = [];
  env.PR.yanmoRetarget.translate = (id, pages, target, extra) => {
    retargetCalls.push({ id, pages, target, extra });
    return Promise.resolve({ ok: true });
  };

  const paper = { id: "p1", pages: 12, target: "zh-TW", title_zh: "繁體標題" };
  const done = env.PR.startTranslation(paper.id, { pages: "1-12" }, {
    title: "全部重新翻译？",
    body: "会消耗模型额度。你改过的译文、笔记都保留。",
    ok: "重新翻译",
    pickTarget: true,
    paper,
  });

  assert.equal(env.dialogs.length, 1);
  const dlg = env.dialogs[0];
  assert.equal(dlg.select.value, "zh", "defaults to global default translation language");
  assert.match(dlg.html, /data-translation-target-hint>现在的译文是繁体中文<\/p>/);

  dlg.textarea.value = "  保留 agent 原文  ";
  dlg.clickGo();
  assert.equal(await done, true);

  assert.equal(env.apiCalls.length, 0, "does not call the plain translate path when language changes");
  assert.deepEqual(JSON.parse(JSON.stringify(retargetCalls)), [
    { id: "p1", pages: 12, target: "zh", extra: "保留 agent 原文" },
  ]);
});

test("retranslate-all keeps normal translate path when chosen language matches paper target and omits hint when equal to default", async () => {
  const env = setup({ target: "zh" });
  const retargetCalls = [];
  env.PR.yanmoRetarget.translate = (...args) => { retargetCalls.push(args); return Promise.resolve({ ok: true }); };

  // 论文和默认都是简体：不显示“现在的译文是…”提示，直接确认走普通流程
  const zhPaper = { id: "p2", pages: 8, target: "zh" };
  const p1 = env.PR.startTranslation(zhPaper.id, { pages: "1-8" }, { pickTarget: true, paper: zhPaper });
  assert.equal(env.dialogs[0].select.value, "zh");
  assert.doesNotMatch(env.dialogs[0].html, /data-translation-target-hint/);
  env.dialogs[0].clickGo();
  assert.equal(await p1, true);
  assert.equal(retargetCalls.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(env.apiCalls)), [
    { url: "/api/p/p2/translate", method: "POST", body: { pages: "1-8", translation_extra: "" } },
  ]);

  // 论文是繁体、默认简体，用户手动把下拉改回繁体：同样走普通流程
  const twPaper = { id: "p3", pages: 6, target: "zh-TW" };
  const p2 = env.PR.startTranslation(twPaper.id, { pages: "1-6" }, { pickTarget: true, paper: twPaper });
  assert.match(env.dialogs[1].html, /现在的译文是繁体中文/);
  env.dialogs[1].select.value = "zh-Hant";
  env.dialogs[1].clickGo();
  assert.equal(await p2, true);
  assert.equal(retargetCalls.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(env.apiCalls[1])), {
    url: "/api/p/p3/translate",
    method: "POST",
    body: { pages: "1-6", translation_extra: "" },
  });
});

test("yanmoRetarget.translate sends target and pages to /api/p/{id}/translate", async () => {
  const env = setup({ target: "zh" });
  await env.PR.yanmoRetarget.translate("p9", 15, "ja", "  keep terms  ");
  assert.deepEqual(JSON.parse(JSON.stringify(env.apiCalls)), [
    { url: "/api/p/p9/translate", method: "POST", body: { pages: "1-15", target: "ja", translation_extra: "keep terms" } },
  ]);
});

test("other startTranslation dialogs show read-only target line using paper meta target or global default", async () => {
  // 文献库：论文有 zh-TW
  const libEnv = setup({ target: "zh", libItems: [{ id: "a1", target: "zh-TW", done_pages: 3, en_pages: 0 }, { id: "a2", done_pages: 0, en_pages: 0 }] });
  const p1 = libEnv.PR.startTranslation("a1");
  assert.equal(libEnv.dialogs[0].select, null);
  assert.match(libEnv.dialogs[0].html, /data-translation-target-note>译成：繁体中文（和已译的页一致）<\/p>/);
  libEnv.dialogs[0].clickCancel();
  assert.equal(await p1, false);

  // 文献库：论文没有 target，退回全局默认
  const p2 = libEnv.PR.startTranslation("a2", { en: true });
  assert.match(libEnv.dialogs[1].html, /data-translation-target-note>译成：简体中文<\/p>/);
  libEnv.dialogs[1].clickGo();
  assert.equal(await p2, true);

  // 阅读页：从 PR.state.paper.meta 取 target；还没有译好的页时不说“和已译的页一致”
  const readerEnv = setup({ target: "zh", pid: "r1", readerMeta: { target: "ja" } });
  const p3 = readerEnv.PR.startTranslation("r1");
  assert.match(readerEnv.dialogs[0].html, /data-translation-target-note>译成：日语<\/p>/);
  readerEnv.dialogs[0].clickCancel();
  assert.equal(await p3, false);
});

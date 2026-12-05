// 研墨：简繁转换一键还原（easyread/web/js/common/yanmo-retarget.js）
// node --test tests/web/test_yanmo_retarget_restore.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const ROOT = path.join(__dirname, "../..");
const SRC = fs.readFileSync(path.join(ROOT, "easyread/web/js/common/yanmo-retarget.js"), "utf8");
const plain = (x) => JSON.parse(JSON.stringify(x));
const tick = () => new Promise((r) => setImmediate(r));

const t = (s, v = {}) => String(s).replace(/\{(\w+)\}/g, (_, k) => (k in v ? v[k] : "{" + k + "}"));
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function makeBox(tag, attrs, html) {
  const listeners = new Map();
  const selMatch = html && html.match(/<option value="([^"]+)" selected>/);
  const targetSel = {
    value: selMatch ? selMatch[1] : "zh",
    disabled: false,
    focused: false,
    focus() { this.focused = true; },
  };
  const modeRadio = { value: "convert", disabled: false };
  const modesDiv = { hidden: false };
  const convertDiv = { hidden: false };
  const translateDiv = { hidden: false };
  const goBtn = { textContent: "", disabled: false };
  const cancelBtn = { disabled: false };
  const phrasesChk = { checked: false, disabled: false };
  const extraArea = { value: "", disabled: false };
  const restoreBtn = { disabled: false };
  const restoreRow = {
    hidden: true,
    innerHTML: "",
    querySelector(sel) {
      if ((sel === "button" || sel === "[data-yr-do-restore]") && this.innerHTML) return restoreBtn;
      return null;
    },
  };

  return {
    tag,
    attrs: attrs || {},
    innerHTML: html || "",
    removed: false,
    restoreRow,
    restoreBtn,
    goBtn,
    cancelBtn,
    targetSel,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async emit(type, ev) {
      for (const fn of listeners.get(type) || []) await fn(ev);
    },
    remove() { this.removed = true; },
    querySelector(sel) {
      const map = {
        "[data-yr-target]": targetSel,
        'input[name="yrMode"]:checked': modeRadio,
        "[data-yr-modes]": modesDiv,
        "[data-yr-convert]": convertDiv,
        "[data-yr-translate]": translateDiv,
        "[data-yr-go]": goBtn,
        "[data-yr-phrases]": phrasesChk,
        "[data-translation-extra]": extraArea,
        "[data-yr-restore]": restoreRow,
        "[data-yr-do-restore]": restoreRow.innerHTML ? restoreBtn : null,
      };
      return map[sel] || null;
    },
    querySelectorAll(sel) {
      if (sel === "button, select, textarea, input") {
        const list = [cancelBtn, goBtn, targetSel, modeRadio, phrasesChk, extraArea];
        if (restoreRow.innerHTML) list.push(restoreBtn);
        return list;
      }
      return [];
    },
  };
}

function setup(opts = {}) {
  const apiCalls = [];
  const confirmCalls = [];
  const toasts = [];
  const docListeners = new Map();
  let box = null;

  const PR = {
    lang: opts.lang || "zh",
    t,
    esc,
    TARGETS: [["zh", "简体中文"], ["zh-Hant", "繁体中文"], ["en", "英语"], ["ja", "日语"]],
    canonTarget: (c) => ({ "zh-TW": "zh-Hant", "zh-HK": "zh-Hant", "zh-MO": "zh-Hant", "zh-Hans": "zh", "zh-CN": "zh" }[c] || c),
    translationExtraHtml: () => '<textarea data-translation-extra></textarea>',
    el: (tag, attrs, html) => {
      box = makeBox(tag, attrs, html);
      return box;
    },
    toast: (msg) => toasts.push(msg),
    confirm: async (o) => {
      confirmCalls.push(plain(o));
      if (opts.onConfirm) return opts.onConfirm(o);
      return opts.confirmResult !== undefined ? opts.confirmResult : true;
    },
    api: async (url, req) => {
      apiCalls.push({ url, req: req ? plain(req) : undefined });
      if (!req || !req.method || req.method === "GET") {
        if (opts.getError) throw new Error(opts.getError);
        return opts.getResult !== undefined ? opts.getResult : { backup: null };
      }
      if (opts.onPost) return opts.onPost(url, req);
      if (opts.postError) throw new Error(opts.postError);
      return opts.postResult || { restored: req.body.backup, target: "zh", undo: "history/zhconv-undo-20261205-094500" };
    },
  };

  const document = {
    body: { appendChild() {} },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (docListeners.has(type)) docListeners.get(type).delete(fn);
    },
  };

  const sandbox = { window: { PR }, PR, document, setTimeout, clearTimeout };
  vm.runInNewContext(SRC, sandbox);
  return {
    PR,
    apiCalls,
    confirmCalls,
    toasts,
    getBox: () => box,
    fireDoc(type, ev) {
      for (const fn of [...(docListeners.get(type) || [])]) fn(ev);
    },
  };
}

test("shows backup info with date, disables buttons during restore, and closes with converted result", async () => {
  let resolvePost;
  const postPending = new Promise((r) => { resolvePost = r; });
  const env = setup({
    getResult: {
      backup: {
        name: "zhconv-20261205-093015",
        at: "2026-12-05 09:30",
        from: "zh",
        to: "zh-Hant",
        later_edits: false,
      },
    },
    onPost: () => postPending,
  });

  const dlgPromise = env.PR.yanmoRetarget({ id: "230518290001", pages: 27, target: "zh-Hant" });
  await tick();
  const box = env.getBox();
  assert.equal(env.apiCalls.length, 1);
  assert.equal(env.apiCalls[0].url, "/api/p/230518290001/yanmo-convert");
  assert.equal(box.restoreRow.hidden, false);
  assert.match(box.restoreRow.innerHTML, /上次从简体中文转成了繁体中文（2026-12-05 09:30）/);
  assert.match(box.restoreRow.innerHTML, /data-yr-do-restore[^>]*>还原到转换前<\/button>/);

  const clickPromise = box.emit("click", {
    target: { closest: (sel) => (sel === "[data-yr-do-restore]" ? box.restoreBtn : null) },
  });
  await tick();
  assert.equal(env.confirmCalls.length, 1);
  assert.equal(env.confirmCalls[0].ok, "还原");
  assert.equal(
    env.confirmCalls[0].body,
    "恢复成转换前的简体中文译文。转换前的文件已备份，还原前也会再备份一次。"
  );
  assert.doesNotMatch(env.confirmCalls[0].body, /划线、笔记、手写/);

  assert.equal(env.apiCalls.length, 2);
  assert.equal(env.apiCalls[1].url, "/api/p/230518290001/yanmo-convert/restore");
  assert.deepEqual(env.apiCalls[1].req, { method: "POST", body: { backup: "zhconv-20261205-093015" } });
  assert.equal(box.restoreBtn.disabled, true);
  assert.equal(box.goBtn.disabled, true);
  assert.equal(box.cancelBtn.disabled, true);
  assert.equal(box.targetSel.disabled, true);

  resolvePost({ restored: "zhconv-20261205-093015", target: "zh", undo: "history/zhconv-undo-20261205-094500" });
  await clickPromise;
  const result = await dlgPromise;
  assert.deepEqual(plain(result), { converted: "zh", message: "已还原成简体中文" });
  assert.equal(box.removed, true);
  assert.deepEqual(env.toasts, ["已还原成简体中文"]);
});

test("later_edits adds warning sentence to confirm dialog and cancelling confirm keeps dialog open", async () => {
  let resolveConfirm;
  const env = setup({
    getResult: {
      backup: {
        name: "zhconv-20261205-093015",
        at: "2026-12-05 09:30",
        from: "zh-Hant",
        to: "zh",
        later_edits: true,
      },
    },
    onConfirm: () => new Promise((r) => { resolveConfirm = r; }),
  });

  const dlgPromise = env.PR.yanmoRetarget({ id: "170603762001", pages: 15, target: "zh" });
  await tick();
  const box = env.getBox();
  assert.match(box.restoreRow.innerHTML, /上次从繁体中文转成了简体中文（2026-12-05 09:30）/);

  const clickPromise = box.emit("click", {
    target: { closest: (sel) => (sel === "[data-yr-do-restore]" ? box.restoreBtn : null) },
  });
  await tick();
  assert.equal(env.confirmCalls.length, 1);
  assert.match(env.confirmCalls[0].body, /恢复成转换前的繁体中文译文。转换前的文件已备份，还原前也会再备份一次。/);
  assert.match(env.confirmCalls[0].body, /转换之后加的划线、笔记、手写会一起退回转换前的样子。/);

  // 确认框打开期间按 Esc 不关掉外层对话框
  env.fireDoc("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(box.removed, false);

  resolveConfirm(false);
  await clickPromise;
  assert.equal(env.apiCalls.length, 1, "no restore POST when cancelled");
  assert.equal(box.removed, false);

  env.fireDoc("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(await dlgPromise, "");
  assert.equal(box.removed, true);
});

test("restore failure shows error toast and re-enables dialog controls", async () => {
  const env = setup({
    getResult: {
      backup: {
        name: "zhconv-20261205-093015",
        at: "2026-12-05 09:30",
        from: "zh",
        to: "zh-Hant",
        later_edits: false,
      },
    },
    postError: "这篇论文有翻译、剖析或划线任务在跑，等它结束，或先取消再转换。",
  });

  const dlgPromise = env.PR.yanmoRetarget({ id: "201011929001", pages: 22, target: "zh-Hant" });
  await tick();
  const box = env.getBox();
  await box.emit("click", {
    target: { closest: (sel) => (sel === "[data-yr-do-restore]" ? box.restoreBtn : null) },
  });
  assert.equal(box.removed, false);
  assert.equal(box.restoreBtn.disabled, false);
  assert.equal(box.goBtn.disabled, false);
  assert.equal(box.cancelBtn.disabled, false);
  assert.equal(box.targetSel.disabled, false);
  assert.deepEqual(env.toasts, ["这篇论文有翻译、剖析或划线任务在跑，等它结束，或先取消再转换。"]);

  await box.emit("click", {
    target: { closest: (sel) => (sel === "[data-yr-cancel]" ? box.cancelBtn : null) },
  });
  assert.equal(await dlgPromise, "");
  assert.equal(box.removed, true);
});

test("hides restore row when there is no backup, GET fails, or current language is not Chinese", async () => {
  // 无备份
  let env = setup({ getResult: { backup: null } });
  let dlgPromise = env.PR.yanmoRetarget({ id: "210314030001", pages: 14, target: "zh-Hant" });
  await tick();
  assert.equal(env.apiCalls.length, 1);
  assert.equal(env.getBox().restoreRow.hidden, true);
  assert.equal(env.getBox().restoreRow.innerHTML, "");
  env.fireDoc("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(await dlgPromise, "");

  // GET 失败：静默忽略，不弹错也不显示
  env = setup({ getError: "500 Internal Server Error" });
  dlgPromise = env.PR.yanmoRetarget({ id: "210314030001", pages: 14, target: "zh" });
  await tick();
  assert.equal(env.apiCalls.length, 1);
  assert.equal(env.getBox().restoreRow.hidden, true);
  assert.equal(env.getBox().restoreRow.innerHTML, "");
  assert.deepEqual(env.toasts, []);
  env.fireDoc("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(await dlgPromise, "");

  // 英文译文：不发 GET，也不显示
  env = setup({
    getResult: {
      backup: { name: "zhconv-20261205-093015", at: "2026-12-05 09:30", from: "zh", to: "zh-Hant", later_edits: false },
    },
  });
  dlgPromise = env.PR.yanmoRetarget({ id: "210314030001", pages: 14, target: "en" });
  await tick();
  assert.equal(env.apiCalls.length, 0);
  assert.equal(env.getBox().restoreRow.hidden, true);
  assert.equal(env.getBox().restoreRow.innerHTML, "");
  env.fireDoc("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(await dlgPromise, "");
});

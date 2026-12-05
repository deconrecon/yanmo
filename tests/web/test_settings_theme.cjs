const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

test("reading settings keep the old theme out of the typography save", () => {
  const saved = { theme: "light", fs: 24, mode: "bi", lead: "original", biOrder: "original" };
  const PR = {
    settingsTabs: {}, ls: { get: (key, fallback) => key === "easyread-prefs" ? saved : fallback },
    FEATURES: [], t: key => key, opt: () => "", applyTheme() {},
  };
  const context = { window: { PR }, location: { protocol: "file:" } };
  for (const name of ["reader-typography.js", "settings-tabs.js"]) {
    const script = path.join(__dirname, "../../easyread/web/js/common", name);
    vm.runInNewContext(fs.readFileSync(script, "utf8"), context);
  }
  const state = { theme: saved.theme };
  PR.settingsTabs.reading.render(state);
  PR.settingsTabs.reading.change({ target: { id: "themeSel", value: "auto", dataset: {} } }, state);
  assert.deepEqual({ theme: state.theme, ...state.type }, {
    ...PR.TYPE_DEFAULTS, theme: "auto", fs: 24, mode: "bi", lead: "original", biOrder: "original", dockSide: "right",
  });
});

test("changing theme in settings persists immediately on library and reader pages", () => {
  const stored = { "easyread-prefs": { theme: "light", fs: 21 } };
  const applied = [], savedPrefs = [];
  const PR = {
    settingsTabs: {},
    ls: {
      get: (key, fallback) => (key in stored ? stored[key] : fallback),
      set: (key, val) => { stored[key] = val; },
    },
    FEATURES: [], TARGETS: [["zh", "简体中文"], ["en", "英语"]], t: (key) => key, opt: () => "",
    applyTheme: (v) => applied.push(v),
    savePrefs: (sec, obj) => savedPrefs.push([sec, obj]),
  };
  const context = { window: { PR }, location: { protocol: "http:" } };
  for (const name of ["reader-typography.js", "settings-tabs.js"]) {
    const script = path.join(__dirname, "../../easyread/web/js/common", name);
    vm.runInNewContext(fs.readFileSync(script, "utf8"), context);
  }
  const state = { theme: "light", ui: { features: {} } };
  PR.settingsTabs.reading.render(state);
  PR.settingsTabs.reading.change({ target: { id: "themeSel", value: "dark", dataset: {} } }, state);
  assert.equal(state.theme, "dark");
  assert.equal(stored["easyread-prefs"].theme, "dark");
  assert.equal(stored["easyread-prefs"].fs, 21);
  assert.deepEqual(JSON.parse(JSON.stringify(applied)), ["dark"]);  // 跨 vm 沙箱的对象要先转一遍再比
  assert.deepEqual(JSON.parse(JSON.stringify(savedPrefs)), [["reader", { theme: "dark" }]]);

  // Reader page path: delegates to PR.setPref when PR.prefs is present
  const setCalls = [];
  PR.prefs = { theme: "dark" };
  PR.setPref = (k, v) => setCalls.push([k, v]);
  PR.settingsTabs.reading.change({ target: { id: "themeSel", value: "auto", dataset: {} } }, state);
  assert.equal(state.theme, "auto");
  assert.deepEqual(JSON.parse(JSON.stringify(setCalls)), [["theme", "auto"]]);
});

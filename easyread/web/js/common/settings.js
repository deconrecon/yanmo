/* 设置对话框（文献库页和阅读页共用）：外壳、分页、保存。
   页：模型（翻译和问 AI 合在一起，settings-chat.js）、阅读 / 侧边栏 / 快捷键（settings-tabs.js 等）。
   本文件里的 engine 不再单独成页，只留它的 collect：存的时候从 cfg 取翻译设置。
   PR.openSettings("keys") 直接打开某一页；不指定就从“模型”页开始（不记上次停在哪页）。 */
(function (PR) {
  "use strict";
  const dlg = () => PR.$("#settingsDlg");
  const ALL_TABS = [["chat", PR.t("模型")], ["reading", PR.t("阅读")], ["mineru", PR.t("PDF 解析")], ["library", PR.t("侧边栏")], ["cloud", PR.t("云文献库")], ["web", PR.t("网页文章")], ["obsidian", "Obsidian"], ["keys", PR.t("快捷键")]];  // 研墨：PDF 解析页在 yanmo-mineru.js，网页文章页在 yanmo-web.js，Obsidian 页在 yanmo-obsidian.js
  const tabs = () => ALL_TABS.filter(([k]) => PR.settingsTabs[k]);  // “侧边栏”页只在文献库页面有
  PR.settingsTabs = PR.settingsTabs || {};
  const st = (PR.settingsState = { tab: "chat", cfg: null, presets: [], groups: [], found: null, chat: null, ui: null });

  PR.opt = (list, val) => list.map(([v, l]) => '<option value="' + PR.esc(v) + '"' + (String(v) === String(val) ? " selected" : "") + ">" + PR.esc(l) + "</option>").join("");

  PR.openSettings = async function (tab) {
    await modelSaveQueue;
    const [d, chat] = await Promise.all([PR.api("/api/config"), PR.api("/api/chat/models").catch(() => null)]);
    if (!PR.token) PR.token = (await PR.api("/api/library")).token;
    Object.assign(st, { tab: typeof tab === "string" && tab !== "engine" ? tab : "chat", cfg: d.config, presets: d.presets, groups: d.groups || [], chat,
      fetchMsg: null, apiTyping: false, advOpen: false, ui: { features: Object.assign({}, PR.features), keys_on: PR.keysOn, keys: Object.assign({}, PR.keymap) },
      theme: PR.ls.get("easyread-prefs", {}).theme || "auto", lang: null, target: null, recording: null, editing: null, form: null, formSnap: null, chatKeys: null, type: null, transChecked: false,
      localOnly: null, localOnlyLoading: false });  // 研墨：重开设置时重新读取仅本地论文/分类数
    st.snap = takeSnapshot();  // 研墨：记下打开时的快照，判断要点保存的页有没有未保存改动
    render();
    dlg().classList.add("open");
    // 每次打开都问一次（后端有缓存，很快）：刚装好或更新了 Claude Code / Codex，版本号和模型名单马上跟上
    const r = await PR.api("/api/engines?catalog=1").catch(() => null);
    if (r && (JSON.stringify([r.found, r.models]) !== JSON.stringify([st.found, st.models]))) {
      st.found = r.found; st.sources = r.sources; st.models = r.models;
      if (dlg().classList.contains("open") && st.tab !== "reading") { sync(); render(); }
    }
  };
  window.addEventListener("focus", async () => {
    if (!dlg().classList.contains("open")) return;
    const r = await PR.api("/api/engines?catalog=1").catch(() => null);
    if (r && JSON.stringify([r.models, r.found]) !== JSON.stringify([st.models, st.found])) {
      sync(); st.models = r.models; st.found = r.found; st.sources = r.sources;
      if (st.tab !== "reading") render();
    }
  });
  const btn = PR.$("#settingsBtn");
  if (btn) btn.onclick = () => PR.openSettings();
  // 研墨：认 ALL_TABS 里任意设置页名，不认识的页名忽略
  function parseSettingsParam(search) {
    const raw = new URLSearchParams(search || "").get("settings");
    if (!raw) return null;
    return ALL_TABS.some(([k]) => k === raw) ? raw : null;
  }
  PR.parseSettingsParam = parseSettingsParam;
  const initialSettingsTab = parseSettingsParam(location.search);
  if (initialSettingsTab) {
    window.addEventListener("load", () => {
      if (!PR.settingsTabs[initialSettingsTab]) return;
      const url = new URL(location.href);
      url.searchParams.delete("settings");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
      PR.openSettings(initialSettingsTab);
    }, { once: true });
  }

  // 研墨：比较打开时的快照，只对要点保存的页计未保存改动（模型、侧边栏、云文献库、主题立即生效）
  const INSTANT_TABS = new Set(["chat", "library", "cloud"]);
  function stableJson(v) {
    if (Array.isArray(v)) return "[" + v.map(stableJson).join(",") + "]";
    if (v && typeof v === "object") {
      return "{" + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + stableJson(v[k])).join(",") + "}";
    }
    return JSON.stringify(v);
  }
  function normalizeType(t) {
    const out = Object.assign({}, t);
    out.mode = out.mode === "bi" ? "bi" : "zh";
    out.lead = out.lead === "original" ? "original" : "translation";
    delete out.view;
    return out;
  }
  function typeSnapshot() {
    if (!PR.TYPE_DEFAULTS) return null;
    const saved = (PR.ls && PR.ls.get("easyread-prefs", {})) || {};
    const t = Object.assign({}, PR.TYPE_DEFAULTS);
    t.dockSide = PR.savedDockSide ? PR.savedDockSide(saved) : (saved.dockSide || "right");
    for (const key of [...Object.keys(PR.TYPE_DEFAULTS), "mode", "lead", "biOrder"]) {
      if (key in saved) t[key] = saved[key];
    }
    return stableJson(normalizeType(t));
  }
  function takeSnapshot() {
    return {
      features: stableJson((st.ui && st.ui.features) || {}),
      keys_on: !!(st.ui && st.ui.keys_on),
      keys: stableJson((st.ui && st.ui.keys) || {}),
      type: typeSnapshot(),
      lang: PR.langChoice || "auto",
      target: PR.targetChoice || "",
    };
  }
  function hasUnsaved() {
    const snap = st.snap;
    if (snap) {
      const ui = st.ui || {};
      if (stableJson(ui.features || {}) !== snap.features) return true;
      if (!!ui.keys_on !== snap.keys_on) return true;
      if (stableJson(ui.keys || {}) !== snap.keys) return true;
      if (st.type && snap.type !== null && stableJson(normalizeType(st.type)) !== snap.type) return true;
      if ((st.lang || snap.lang) !== snap.lang) return true;
      if ((st.target || snap.target) !== snap.target) return true;
    }
    for (const [k, t] of Object.entries(PR.settingsTabs)) {
      if ((!INSTANT_TABS.has(k) || k === "chat") && t && typeof t.dirty === "function" && t.dirty(st)) return true;  // 研墨：模型页新卡片表单也参与未保存检查
    }
    return false;
  }
  PR.settingsHasUnsaved = hasUnsaved;

  function sync() { const t = PR.settingsTabs[st.tab]; if (t && t.sync) t.sync(st, dlg()); }
  PR.settingsRender = render;
  function render() {
    const oldBody = dlg().querySelector(".set-body");
    const scroll = oldBody ? oldBody.scrollTop : 0;
    const t = PR.settingsTabs[st.tab];
    dlg().querySelector(".dialog").innerHTML =
      '<div class="set-head"><h2>' + PR.t("设置") + '</h2><div class="set-tabs">' + tabs().map(([k, l]) => '<button data-set-tab="' + k + '" class="' + (st.tab === k ? "on" : "") + '">' + l + "</button>").join("") + "</div>" + (st.tab === "chat" ? saveStatusHtml() : "") +
      '<button type="button" class="btn icon set-close" id="setClose" aria-label="' + PR.t("关闭") + '" title="' + PR.t("关闭") + '">' + (PR.icon ? PR.icon("x", "sm") : "×") + "</button></div>" +  // 研墨：右上角关闭按钮
      '<div class="set-body">' + (t ? t.render(st) : "") + "</div>" +
      footerHtml();
    dlg().querySelector(".set-body").scrollTop = scroll;
  }

  function footerInnerHtml() {
    if (st.tab === "chat" && st.editing) {
      const adding = st.editing === "new";
      return '<button class="btn" data-cm="cancel">' + (adding ? PR.t("取消") : PR.t("完成")) +
        '</button>' + (adding ? '<button class="btn accent" data-cm="ok">' + PR.t("添加模型") + '</button>' : "");
    }
    // 研墨：无未保存改动时只显示「完成」；有未保存改动时显示「放弃改动」+「保存」
    const dirty = hasUnsaved();
    return '<button class="linkish" id="showLog">' + PR.t("运行日志") + '</button><span class="grow"></span>' +
      (dirty
        ? '<button class="btn" id="setDiscard">' + PR.t("放弃改动") + '</button><button class="btn accent" id="setSave">' + PR.t("保存") + "</button>"
        : '<button class="btn" id="setCancel">' + PR.t("完成") + "</button>");
  }
  function footerHtml() {
    return '<div class="actions set-foot">' + footerInnerHtml() + "</div>";
  }
  function updateFooter() {
    if (st.tab === "chat" && st.editing) return;
    const foot = dlg().querySelector(".set-foot");
    if (!foot) return;
    const dirty = hasUnsaved();
    if (Boolean(foot.querySelector && foot.querySelector("#setSave")) === dirty) return;
    foot.innerHTML = footerInnerHtml();
  }

  function saveStatusHtml() {
    return '<span id="modelSaveStatus" class="set-save-status" data-state="' + (st.modelSavePhase || "idle") + '" role="status" aria-live="polite" title="' + PR.esc(st.modelSaveDetail || "") + '">' + PR.esc(st.modelSaveStatus || "") + '</span>';
  }
  let statusTimer, saveRevision = 0;
  function setSaveStatus(phase, text, detail = "") {
    clearTimeout(statusTimer);
    Object.assign(st, { modelSavePhase: phase, modelSaveStatus: text, modelSaveDetail: detail });
    const el = PR.$("#modelSaveStatus");
    if (el) { el.dataset.state = phase; el.textContent = text; el.title = detail; }
    if (phase === "saved") statusTimer = setTimeout(() => setSaveStatus("idle", ""), 2200);
  }

  let modelSaveQueue = Promise.resolve();
  PR.saveModelSettings = function () {
    const config = JSON.parse(JSON.stringify(PR.settingsTabs.engine.collect(st)));
    const chat = JSON.parse(JSON.stringify({ models: st.chat.models, default: st.chat.default, tasks: st.chat.tasks || {}, fallbacks: st.chat.fallbacks || [], local_model: st.chat.local_model || "", keys: st.chatKeys || {} }));
    const revision = ++saveRevision;
    setSaveStatus("saving", PR.t("正在保存…"));
    modelSaveQueue = modelSaveQueue.then(async () => {
      await PR.api("/api/chat/models", { method: "POST", body: chat });
      const cfgRes = await PR.api("/api/config", { method: "POST", body: config });
      const savedAfter = (cfgRes && cfgRes.config && cfgRes.config.import_after) || config.import_after || "none";  // 研墨：同步导入后默认动作
      PR.importAfter = savedAfter;
      if (PR.lib) PR.lib.importAfter = savedAfter;
      if (revision === saveRevision) setSaveStatus("saved", PR.t("已保存"));
      PR.onSettingsSaved && PR.onSettingsSaved();
      PR.emit("settings-saved", st);
    }).catch((err) => {
      if (revision === saveRevision) setSaveStatus("error", PR.t("保存失败"), err.message);
      PR.toast(PR.t("保存失败：{msg}", { msg: err.message }));
    });
    return modelSaveQueue;
  };

  async function save() {
    await modelSaveQueue;
    sync();
    if (PR.settingsTabs.chat && typeof PR.settingsTabs.chat.commit === "function" && !PR.settingsTabs.chat.commit(st)) return false;  // 研墨：新卡片表单填过内容时先按“添加”校验并提交
    if (PR.yanmoSettingsSave) await PR.yanmoSettingsSave(st);  // 研墨：Obsidian 导出、网页文章的设置，填错了停在那一页、别的也先不存
    const r = await PR.api("/api/config", { method: "POST", body: PR.settingsTabs.engine.collect(st) });
    st.cfg = r.config;
    PR.importAfter = (st.cfg && st.cfg.import_after) || "none";  // 研墨：同步导入后默认动作
    if (PR.lib) PR.lib.importAfter = PR.importAfter;
    if (st.chat) st.chat = await PR.api("/api/chat/models", { method: "POST", body: { models: st.chat.models, default: st.chat.default, tasks: st.chat.tasks || {}, fallbacks: st.chat.fallbacks || [], local_model: st.chat.local_model || "", keys: st.chatKeys || {} } });
    PR.applyUi(st.ui, true);
    PR.ls.set("easyread-auto-translate", !!st.cfg.auto_translate);
    const prefs = PR.ls.get("easyread-prefs", {});
    if (prefs.theme !== st.theme) { prefs.theme = st.theme; PR.ls.set("easyread-prefs", prefs); PR.savePrefs("reader", { theme: st.theme }); if (PR.prefs) PR.prefs.theme = st.theme; PR.yanmoSync?.announce({ theme: st.theme }); }  // 研墨：通知其他标签同步主题
    PR.applyTheme(st.theme);
    if (st.type) {  // 排版：阅读页里立刻生效；文献库页只存起来
      PR.ls.set("easyread-prefs", Object.assign(PR.ls.get("easyread-prefs", {}), st.type));
      if (PR.resetAllType) PR.resetAllType(st.type); else PR.savePrefs("reader", st.type);
    }
    if (st.target && st.target !== PR.targetChoice) {  // 译文语言存在 config.json，按钮文字跟着变，所以也刷新一下（研墨：和设置里选的比，auto 也算）
      await PR.api("/api/config", { method: "POST", body: { target: st.target } });
      if (!st.lang || st.lang === PR.langChoice) return location.reload();
    }
    if (st.lang && st.lang !== PR.langChoice) {  // 换界面语言：存好后刷新，页面由后端按新语言重新生成
      await PR.api("/api/prefs", { method: "POST", body: { ui: { lang: st.lang } } });
      PR.yanmoSync?.announce({ lang: st.lang });  // 研墨：通知其他标签同步界面语言
      return location.reload();
    }
    closeNow();
    PR.toast(PR.t("设置已保存"));
    PR.onSettingsSaved && PR.onSettingsSaved();
    PR.emit("settings-saved", st);
  }

  // 研墨：有未保存改动时，关闭前先问保存 / 不保存；取消询问留在设置里
  function closeNow() {
    st.recording = null;
    st.editing = null;
    st.form = null;
    st.formSnap = null;  // 研墨：关闭时清掉新卡片表单快照
    dlg().classList.remove("open");
  }
  let closing = false;
  async function requestClose() {
    if (closing || !dlg().classList.contains("open")) return;
    sync();
    if (!hasUnsaved()) return closeNow();
    closing = true;
    try {
      const choice = await PR.confirm({
        title: PR.t("有未保存的改动"),
        body: PR.t("关闭前要保存设置吗？"),
        ok: PR.t("保存"),
        alt: PR.t("不保存"),
      });
      if (choice === true) {
        try { await save(); } catch (err) { PR.toast(PR.t("保存失败：{msg}", { msg: PR.esc(err.message) })); updateFooter(); }
      } else if (choice === "alt") {
        closeNow();
      }
    } finally {
      closing = false;
    }
  }

  PR.showText = function (title, text) {
    const d = PR.$("#textDlg");
    d.querySelector(".dialog").innerHTML = "<h2>" + PR.esc(title) + '</h2><pre class="logview">' + PR.esc(text || PR.t("（还没有记录）")) + '</pre><div class="actions"><button class="btn" data-close>' + PR.t("关闭") + "</button></div>";
    d.classList.add("open");
    const pre = d.querySelector("pre"); pre.scrollTop = pre.scrollHeight;
  };
  const td = PR.$("#textDlg");
  if (td) td.addEventListener("click", (e) => { if (e.target.id === "textDlg" || e.target.closest("[data-close]")) td.classList.remove("open"); });

  let backdropPress = false;
  dlg().addEventListener("pointerdown", (e) => { backdropPress = e.target === dlg(); });
  dlg().addEventListener("pointercancel", () => { backdropPress = false; });
  dlg().addEventListener("click", async (e) => {
    const closeBackdrop = backdropPress && e.target === dlg();
    backdropPress = false;
    if (e.target.closest("#setDiscard")) { return closeNow(); }
    if (closeBackdrop || e.target.closest("#setCancel, #setClose")) { return requestClose(); }
    const tb = e.target.closest("[data-set-tab]");
    if (tb) { sync(); st.tab = tb.dataset.setTab; st.recording = null; if (st.editing !== "new") st.editing = null; render(); return; }  // 研墨：切页时保留正在填的“添加模型”表单
    if (e.target.closest("#showLog")) { const r = await PR.api("/api/log"); PR.showText(PR.t("运行日志"), r.text + "\n\n" + PR.t("（完整日志：{path}）", { path: r.path })); return; }
    if (e.target.closest("#setSave")) { try { await save(); } catch (err) { PR.toast(PR.t("保存失败：{msg}", { msg: PR.esc(err.message) })); updateFooter(); } return; }
    const t = PR.settingsTabs[st.tab];
    if (t && t.click && (await t.click(e, st, dlg()))) render();
    else updateFooter();
  });
  dlg().addEventListener("input", () => {  // 研墨：输入框打字时同步并刷新底栏（新卡片表单打字也同步，方便检测未保存）
    if (INSTANT_TABS.has(st.tab) && !(st.tab === "chat" && st.editing === "new")) return;
    sync();
    updateFooter();
  });
  dlg().addEventListener("change", (e) => {
    const t = PR.settingsTabs[st.tab];
    if (t && t.change && t.change(e, st, dlg())) render();
    else updateFooter();
  });
  document.addEventListener("keydown", (e) => {
    if (document.querySelector('.translation-dialog, dialog.confirm[open]')) return;
    if (!dlg().classList.contains("open")) return;
    const t = PR.settingsTabs[st.tab];
    if (st.recording && t && t.key) { e.preventDefault(); e.stopImmediatePropagation(); if (t.key(e, st)) render(); return; }
    if (e.key === "Escape") { e.preventDefault(); requestClose(); }
  }, true);

  /* ---------- 翻译设置：存的时候从 cfg 取（页面在 settings-chat.js，改动随时写回 cfg） ---------- */
  PR.settingsTabs.engine = {
    collect(state) {
      const c = state.cfg, o = c.openai;
      return { engine: c.engine, batch_pages: c.batch_pages, concurrency: c.concurrency, page_cap: c.page_cap, auto_translate: c.auto_translate,
        import_after: c.import_after || "none",  // 研墨：导入后默认动作
        translation_instructions: c.translation_instructions || "",
        translation_prompt: c.translation_prompt ?? null,
        translate_figure_text: c.translate_figure_text !== false,
        figure_images: { enabled: !!c.figure_images?.enabled, provider: c.figure_images?.provider || "codex", base_url: c.figure_images?.base_url || "",
          model: c.figure_images?.model || "", api_key: c.figure_images?.api_key || "" },
        paper_concurrency: Number.isInteger(c.paper_concurrency) ? Math.max(1, Math.min(4, c.paper_concurrency)) : 1,
        claude: { model: c.claude.model, command: c.claude.command, reasoning_effort: c.claude.reasoning_effort || "" },
        codex: { model: c.codex.model, command: c.codex.command, reasoning_effort: c.codex.reasoning_effort || "", service_tier: c.codex.service_tier || "" },
        ...Object.fromEntries(Object.keys(PR.agentClis).filter((k) => c[k]).map((k) => [k, { model: c[k].model || "", command: c[k].command || "", reasoning_effort: c[k].reasoning_effort || "" }])),
        openai: { custom_apis: o.custom_apis || [], preset: o.preset, base_url: o.base_url, api: o.api, model: o.model, api_key: o.api_key, vision: o.vision,
          reasoning_effort: o.reasoning_effort || "", service_tier: o.service_tier || "", no_think: !!o.no_think } };  // 研墨：关闭思考
    },
  };
})(window.PR);

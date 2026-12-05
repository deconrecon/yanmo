/* 研墨：多个标签页之间同步界面语言与深浅色主题。
   通过 localStorage 的 "yanmo-ui-sync" 广播变更（{lang, theme, at}）：
   - 主题：直接应用到当前页（阅读页同步更新 PR.prefs.theme，不写回服务端，避免来回触发）。
   - 语言：页面可见、无打开对话框且阅读页无未保存编辑时重载；否则记下，等条件满足后再重载。
   离线导出的单文件阅读页没有本地服务，直接跳过。 */
window.PR = window.PR || {};
(function (PR) {
  "use strict";
  const KEY = "yanmo-ui-sync";
  const VALID_THEMES = new Set(["auto", "light", "dark"]);
  const DIALOG_SEL = ".dialog-backdrop.open, dialog[open]";
  const POLL_MS = 300;

  const isOffline = () =>
    (typeof location !== "undefined" && location.protocol === "file:") ||
    !!(typeof document !== "undefined" && document.getElementById && document.getElementById("pr-data"));
  if (isOffline()) return;

  let lastAt = 0;
  let lastSentAt = 0;
  let pendingLang = null;
  let reloading = false;
  let observer = null;
  let watchTimer = null;

  function announce(patch) {
    if (!patch || typeof patch !== "object") return null;
    const at = Math.max(Date.now(), lastSentAt + 1);
    lastSentAt = at;
    const msg = Object.assign({}, patch, { at });
    try {
      localStorage.setItem(KEY, JSON.stringify(msg));
    } catch (e) { /* 存储不可用时仅影响跨标签同步 */ }
    return msg;
  }

  function isVisible() {
    if (typeof document.visibilityState === "string") return document.visibilityState === "visible";
    return !document.hidden;
  }

  function hasOpenDialog() {
    return !!(document.querySelector && document.querySelector(DIALOG_SEL));
  }

  function isEditingText() {
    const el = document.activeElement;
    if (!el || !el.matches) return false;
    if (el.matches("textarea, [contenteditable='true'], [contenteditable='']")) return true;
    return !!(el.closest && el.closest("[contenteditable='true'], [contenteditable='']"));
  }

  function hasUnsavedWork() {
    if (PR.editingKey || PR.editingNote || PR.noteMedia?.isRenaming?.()) return true;
    if (PR.store && PR.store.mode === "server") {
      if (PR.store.pending > 0) return true;
      if (PR.store.status && PR.store.status !== "saved") return true;
    }
    if (PR.yanmoAsk?.state?.streaming) return true;
    if (isEditingText()) return true;
    return false;
  }

  function langDiffers(lang) {
    if (typeof lang !== "string" || !lang) return false;
    if (lang === "auto") return (PR.langChoice || "auto") !== "auto";
    return lang !== (PR.lang || "zh");
  }

  function stopWatching() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (watchTimer != null) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
  }

  function startWatching() {
    if (!observer && typeof MutationObserver === "function" && document.body) {
      observer = new MutationObserver(() => tryReload());
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "open"] });
    }
    if (watchTimer == null && typeof setInterval === "function") {
      watchTimer = setInterval(() => tryReload(), POLL_MS);
    }
  }

  function doReload() {
    if (reloading) return;
    reloading = true;
    pendingLang = null;
    stopWatching();
    try {
      if (PR.lib && PR.lib.lastData) {
        sessionStorage.setItem("easyread-lib-snap", JSON.stringify({ t: Date.now(), d: PR.lib.lastData }));
      }
    } catch (e) { /* 存不下就普通刷新 */ }
    try {
      if (location.pathname === "/research" && location.hash) {
        sessionStorage.setItem("yanmo-lang-hash", JSON.stringify({ path: location.pathname, hash: location.hash }));
      }
    } catch (e) { /* 记不下就回默认页 */ }
    location.replace(location.href.split("#")[0]);
  }

  function tryReload() {
    if (!pendingLang || reloading) return false;
    if (!langDiffers(pendingLang)) {
      pendingLang = null;
      stopWatching();
      return false;
    }
    if (!isVisible() || hasOpenDialog()) {
      startWatching();
      return false;
    }
    // 阅读页仅剩待发队列（如阅读进度）时立即触发落盘，保存完再重载
    if (PR.store && PR.store.mode === "server" && PR.store.pending > 0 && PR.store.status !== "offline" && PR.store.status !== "error" && !isEditingText()) {
      if (PR.flush) PR.flush();
    }
    if (hasUnsavedWork()) {
      startWatching();
      return false;
    }
    doReload();
    return true;
  }

  function applySyncedTheme(theme) {
    if (!VALID_THEMES.has(theme)) return;
    if (PR.prefs) PR.prefs.theme = theme;
    if (PR.settingsState) {
      PR.settingsState.theme = theme;
      const sel = PR.$ && PR.$("#themeSel");
      if (sel) sel.value = theme;
    }
    if (PR.applyTheme) PR.applyTheme(theme);
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    const at = Number(msg.at);
    if (!Number.isFinite(at) || at <= lastAt) return;
    lastAt = at;
    if (typeof msg.theme === "string") applySyncedTheme(msg.theme);
    if (typeof msg.lang === "string") {
      if (langDiffers(msg.lang)) {
        pendingLang = msg.lang;
        tryReload();
      } else if (pendingLang) {
        pendingLang = null;
        stopWatching();
      }
    }
  }

  function onStorage(e) {
    if (!e || e.key !== KEY || !e.newValue) return;
    let msg;
    try { msg = JSON.parse(e.newValue); } catch (_) { return; }
    handleMessage(msg);
  }

  window.addEventListener("storage", onStorage);
  document.addEventListener("visibilitychange", () => { if (pendingLang) tryReload(); });
  document.addEventListener("focusout", () => { if (pendingLang) tryReload(); });
  document.addEventListener("close", () => { if (pendingLang) tryReload(); }, true);
  if (PR.on) PR.on("status", () => { if (pendingLang) tryReload(); });

  // 科研看板等页面没有单独监听系统深浅色变化，跟随系统时在这里补齐
  try {
    if (typeof matchMedia === "function") {
      matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
        const cur = PR.prefs ? PR.prefs.theme : (PR.ls ? PR.ls.get("easyread-prefs", {}).theme : null);
        if (!cur || cur === "auto") PR.applyTheme?.("auto");
      });
    }
  } catch (e) { /* ignore */ }

  PR.yanmoSync = {
    KEY,
    announce,
    check: tryReload,
    isBlocked: () => !isVisible() || hasOpenDialog() || hasUnsavedWork(),
    get pendingLang() { return pendingLang; },
    get lastAt() { return lastAt; },
  };
})(window.PR);

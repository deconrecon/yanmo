/* Existing library and reader pages stay mounted per tab. */
(() => {
  "use strict";
  const tabs = new Map();
  const strip = document.querySelector("#tabs");
  let active = "library";
  const saved = new URLSearchParams(location.hash.slice(1));
  const initial = new URLSearchParams(location.search).get("open");
  let restoring = true;
  function rememberTabs() {
    if (restoring) return;
    const state = new URLSearchParams();
    for (const id of tabs.keys()) if (id !== "library") state.append("paper", id);
    if (active !== "library") state.set("active", active);
    const url = new URL(location.href);
    url.searchParams.delete("open");
    url.hash = state.toString();
    if (url.href !== location.href) history.replaceState(null, "", url);
  }
  const t = text => window.PR?.t(text) || text;
  function syncTheme(tab) {
    const theme = tab.frame.contentDocument?.documentElement.dataset.theme;
    if (active === tab.id && theme) document.documentElement.dataset.theme = theme;
  }
  function notify(text) {
    const el = document.querySelector("#message");
    el.textContent = text; el.hidden = false;
    clearTimeout(notify.timer); notify.timer = setTimeout(() => { el.hidden = true; }, 5000);
  }
  function select(id) {
    if (!tabs.has(id)) return;
    const previous = tabs.get(active), changed = active !== id;
    if (previous && changed) previous.frame.contentWindow.PR?.captureProgress?.();
    active = id;
    for (const [key, tab] of tabs) {
      const selected = key === id;
      tab.node.classList.toggle("active", selected);
      tab.button.setAttribute("aria-selected", String(selected));
      tab.button.tabIndex = selected ? 0 : -1;
      tab.frame.classList.toggle("inactive", !selected);
      const hidden = !selected || tab.frame.classList.contains("live-covered");
      tab.frame.setAttribute("aria-hidden", String(hidden));
      tab.frame.inert = hidden;
    }
    const tab = tabs.get(id);
    window.easyreadLiveTabs?.select(id);
    if (tab.needsSnapshot && !tab.frame.classList.contains("live-covered")) {
      tab.needsSnapshot = false;
      const reader = tab.frame.contentWindow.PR;
      (reader?.resumeDeferredReader || reader?.resumeWebSnapshot)?.();
    }
    syncTheme(tab);
    document.title = tab.button.textContent + " · " + PR.t("研墨");
    tab.node.scrollIntoView({ block: "nearest", inline: "nearest" });
    tab.frame.contentWindow.focus();
    if (changed) tab.frame.contentWindow.PR?.yanmoTasks?.refresh();  // 研墨：只有当前标签取任务、弹提示，切过来的接着取
    rememberTabs();
  }
  async function save(tab) {
    const pr = tab.frame.contentWindow.PR;
    pr?.finishPanelNote?.();
    pr?.autosaveNote?.flush();
    await pr?.flushPrefs?.();
    return await pr?.flushProgress?.() !== false;
  }
  async function close(id) {
    const tab = tabs.get(id);
    if (!tab || id === "library" || tab.closing) return;
    tab.closing = true;
    try {
      if (!await save(tab)) throw new Error("save failed");
      const ids = [...tabs.keys()], index = ids.indexOf(id);
      if (active === id) select(ids[index - 1] || "library");
      await window.easyreadLiveTabs?.drop(id);
      tab.observer?.disconnect(); tab.themeObserver?.disconnect();
      tab.frame.remove(); tab.node.remove(); tabs.delete(id);
      rememberTabs();
    } catch (_) { notify(t("尚未保存成功，请保持标签打开，稍后重试")); }
    finally { tab.closing = false; }
  }
  function keyboard(e) {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key === "Tab") {
      e.preventDefault(); e.stopImmediatePropagation();
      const ids = [...tabs.keys()], step = e.shiftKey ? -1 : 1;
      select(ids[(ids.indexOf(active) + step + ids.length) % ids.length]);
    } else if (e.key.toLowerCase() === "w") {
      e.preventDefault(); e.stopImmediatePropagation(); void close(active);
    } else if (!e.altKey && !e.shiftKey && !e.isComposing && e.key.toLowerCase() === "k" && (!e.currentTarget || e.currentTarget === document)) {
      // 研墨：焦点在标签栏时按 ⌘K / Ctrl+K，转给当前标签页打开命令面板
      const win = tabs.get(active)?.frame.contentWindow;
      if (win?.PR?.yanmoPalette?.toggle) {
        e.preventDefault(); e.stopImmediatePropagation();
        win.focus();
        win.PR.yanmoPalette.toggle();
      }
    }
  }
  /* 研墨：文献库标签也会走到别的页面（科研看板），回文献库、导入、设置都在这里收口 */
  const atHome = win => { try { return ["/", "/index.html"].includes(win.location.pathname); } catch (_) { return false; } };
  function library(action, arg) {  // 研墨：切到文献库标签，打开导入框（action "import"）或设置（"settings"）
    select("library");
    const tab = tabs.get("library"), win = tab.frame.contentWindow;
    const fn = action === "import" ? "openImport" : "openSettings";
    const run = w => { if (w.PR?.[fn]) w.PR[fn](arg || undefined); };
    if (atHome(win) && win.PR?.[fn]) return void run(win);
    tab.pending = run;  // 文献库页加载好（bind）后再打开
    if (!atHome(win)) win.location.href = "/";
  }
  function openPicker() {  // 研墨：点“+”切到文献库并打开命令面板，不可用时退回聚焦搜索框
    select("library");
    const tab = tabs.get("library"), win = tab.frame.contentWindow;
    const run = w => {
      w.focus?.();
      const pal = w.PR?.yanmoPalette;
      if (pal && typeof pal.open === "function" && pal.open() !== false) return;
      w.document?.querySelector?.("#q")?.focus?.();
    };
    if (atHome(win) && (win.PR?.yanmoPalette || win.document?.querySelector?.("#q"))) return void run(win);
    tab.pending = run;
    if (!atHome(win)) win.location.href = "/";
  }
  function home(url) {
    const p = url.searchParams;
    if (p.has("import")) return library("import", (p.get("import") || "").slice(0, 2000));  // 研墨：yanmo://import、看板“导入”和命令面板导入链接
    if (p.get("settings")) return library("settings", p.get("settings").slice(0, 40));
    select("library");
    const win = tabs.get("library").frame.contentWindow;
    if (!atHome(win)) win.location.href = url.pathname + url.search + url.hash;  // 在科研看板：回到文献库首页
  }
  function inLibrary(url) {  // 研墨：科研看板等文献库那一侧的页面，在文献库标签里打开
    select("library");
    const win = tabs.get("library").frame.contentWindow;
    if (win.location.pathname === url.pathname && win.location.search === url.search) { if (url.hash) win.location.hash = url.hash; }
    else win.location.href = url.pathname + url.search + url.hash;
  }
  async function open(raw, options = {}) {
    const url = new URL(raw, location.origin);
    if (url.origin !== location.origin) return;
    if (url.pathname === "/" || url.pathname === "/index.html") return home(url);
    if (url.pathname === "/research") return inLibrary(url);
    if (url.pathname === "/open") {
      try {
        const response = await fetch(url.href);
        if (!response.ok) throw new Error(t("没有这篇论文"));
        const target = new URL(response.url);
        const block = url.searchParams.get("block");
        if (block) target.hash = block;
        return open(target.href, options);
      } catch (error) { notify(error.message); return; }
    }
    const match = url.pathname.match(/^\/read\/([a-zA-Z0-9_-]+)$/);
    if (url.origin !== location.origin || !match) return;
    const id = match[1];
    const existing = tabs.has(id);
    if (!existing) create(id, url.href, t("正在打开…"));
    select(id);
    if (options.interactive) {
      const frame = tabs.get(id).frame;
      frame.dataset.requestInline = "true";
      frame.contentDocument?.querySelector('[data-web-layout="native"]')?.click();
    }
    if (!existing) return;
    const frame = tabs.get(id).frame, win = frame.contentWindow;
    if (url.searchParams.has("cite_from") || url.searchParams.has("cite_return")) {
      if (!win.PR?.state?.paper) { frame.src = url.href; return; }
      win.history.replaceState(win.history.state, "", url.href);
      win.PR.citationNav.setup();
      if (url.searchParams.has("cite_return")) win.PR.citationNav.restore();
      else if (url.hash) win.PR.jumpTo(decodeURIComponent(url.hash.slice(1)), { noBack: true, instant: true });
    } else if (url.searchParams.get("panel") === "analysis") {  // 研墨：任务“查看”剖析、导图、划线：已开的标签直接展开面板，不重载正文
      if (win.PR?.yanmoAnalysis && win.PR.state?.paper) win.PR.yanmoAnalysis.open(url.searchParams.get("view") || "deep");
      else frame.src = url.href;
    } else if (url.hash) {
      win.location.hash = url.hash;
      if (win.PR?.jumpTo) requestAnimationFrame(() => win.PR.jumpTo(url.hash.slice(1), { instant: true }));
    }
  }
  function bind(tab) {
    const win = tab.frame.contentWindow, doc = win.document;
    win.PR?.setPollingPaused?.(tab.frame.classList.contains("live-covered"));
    if (win.PR?.lib) win.PR.lib.openReader = id => open("/read/" + encodeURIComponent(id));
    if (win.PR) win.PR.openPaperTab = win.PR.navigate = open;  // 研墨：看板卡片、任务“查看”也走标签，不把当前页换掉
    doc.addEventListener("click", e => {
      const link = e.target.closest("a[href]");
      if (!link || link.matches("[data-cite-paper], [data-cite-passage]")) return;
      const url = new URL(link.href);
      if (url.origin !== location.origin) return;
      if (url.hash && url.pathname === win.location.pathname && url.search === win.location.search) return;
      if (url.pathname.startsWith("/read/")) {
        e.preventDefault(); e.stopImmediatePropagation(); open(url.href);
      } else if (url.pathname === "/" || url.pathname === "/index.html") {
        e.preventDefault(); e.stopImmediatePropagation(); home(url);
      }
    }, true);
    doc.addEventListener("keydown", keyboard, true);
    const updateTitle = () => {
      const name = doc.title.replace(/\s*[·|–-]\s*(?:研墨|YanMo).*$/i, "");
      const title = tab.id === "library" ? (atHome(win) ? t("文献库") : name || t("文献库")) : (name || t("论文"));  // 研墨：文献库标签走到科研看板时标题跟着变
      tab.button.textContent = title; tab.button.title = title;
      tab.frame.title = title;
      if (active === tab.id) document.title = title + " · " + PR.t("研墨");
    };
    tab.observer?.disconnect();
    tab.observer = new MutationObserver(updateTitle);
    tab.observer.observe(doc.querySelector("title") || doc.head, { childList: true, subtree: true, characterData: true });
    tab.themeObserver?.disconnect();
    tab.themeObserver = new MutationObserver(() => syncTheme(tab));
    tab.themeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    syncTheme(tab);
    updateTitle();
    if (tab.pending && atHome(win)) {  // 研墨：菜单或看板要在文献库里开导入框/设置：等列表加载完再开（导入框要用模型设置）
      const run = tab.pending; tab.pending = null;
      let tries = 0;
      (function wait() {
        const status = win.PR?.lib?.loadStatus;
        if (status === "ready" || status === "error" || ++tries > 100) return run(win);
        setTimeout(wait, 100);
      })();
    }
  }
  function create(id, url, title) {
    const node = document.createElement("div"); node.className = "paper-tab";
    const button = document.createElement("button"); button.className = "tab-title";
    button.setAttribute("role", "tab"); button.id = "tab-" + id;
    button.textContent = title; button.onclick = () => select(id); node.append(button);
    const frame = document.createElement("iframe"); frame.className = "paper-pane inactive";
    frame.id = "pane-" + id; frame.title = title;
    button.setAttribute("aria-controls", frame.id);
    const tab = { id, node, button, frame }; tabs.set(id, tab);
    if (id !== "library") {
      const x = document.createElement("button"); x.className = "tab-close";
      x.textContent = "×"; x.setAttribute("aria-label", t("关闭论文"));
      x.onclick = () => void close(id); node.append(x);
      node.addEventListener("auxclick", e => { if (e.button === 1) { e.preventDefault(); void close(id); } });
    }
    button.addEventListener("keydown", e => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const ids = [...tabs.keys()], pos = ids.indexOf(id);
      const next = e.key === "Home" ? 0 : e.key === "End" ? ids.length - 1 : (pos + (e.key === "ArrowLeft" ? -1 : 1) + ids.length) % ids.length;
      select(ids[next]); tabs.get(ids[next]).button.focus();
    });
    frame.addEventListener("load", () => bind(tab));
    frame.src = url; strip.append(node); document.querySelector("#panes").append(frame);
  }
  document.addEventListener("keydown", keyboard, true);
  // 研墨：点“+”切到文献库并开命令面板，按平台显示 ⌘K / Ctrl+K
  const isMac = window.easyreadDesktop?.platform
    ? window.easyreadDesktop.platform === "darwin"
    : typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent || "");
  const newTabBtn = document.querySelector("#newTab");
  const newTabLabel = isMac ? t("打开另一篇论文（⌘K）") : t("打开另一篇论文（Ctrl+K）");
  newTabBtn.title = newTabLabel;
  newTabBtn.setAttribute("aria-label", newTabLabel);
  newTabBtn.onclick = openPicker;
  function setSnapshotCovered(id, covered) {
    const tab = tabs.get(id);
    if (!tab) return;
    tab.frame.classList.toggle("live-covered", covered);
    tab.frame.inert = id !== active || covered;
    tab.frame.setAttribute("aria-hidden", String(tab.frame.inert));
    const pr = tab.frame.contentWindow.PR;
    pr?.setPollingPaused?.(covered);
    tab.needsSnapshot = !covered && id !== active;
    if (!covered && id === active) (pr?.resumeDeferredReader || pr?.resumeWebSnapshot)?.();
  }
  async function translateInteractive(id) {
    const pr = tabs.get(id)?.frame.contentWindow.PR;
    if (!pr?.canAsk?.()) { notify(t("没有可用的翻译模型")); return; }
    try {
      const failed = pr.state.job?.state === "partial";
      if (await pr.startTranslation(id, failed ? { failed: true } : {})) await pr.poll();
    } catch (error) { notify(error.message); }
  }
  async function translateVisible(id, texts) {
    const pr = tabs.get(id)?.frame.contentWindow.PR;
    if (!pr?.canAsk?.()) throw new Error(t("没有可用的翻译模型"));
    return pr.api("/api/p/" + id + "/translate-visible", { method: "POST", body: { texts } });
  }
  window.easyreadTabs = { open, select, close, library, openPicker, translateInteractive, translateVisible, setSnapshotCovered,
    saveAll: () => Promise.all([...tabs.values()].map(save)), keyboard };
  window.easyreadDesktop?.onBeforeQuit(() => window.easyreadTabs.saveAll());
  create("library", "/", t("文献库")); select("library");
  for (const id of new Set(saved.getAll("paper"))) {
    if (/^[a-zA-Z0-9_-]+$/.test(id) && id !== "library") create(id, "/read/" + id, t("正在打开…"));
  }
  if (tabs.has(saved.get("active"))) select(saved.get("active"));
  restoring = false;
  if (initial) void open(initial);
})();

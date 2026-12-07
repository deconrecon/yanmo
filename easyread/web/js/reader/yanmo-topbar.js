/* 研墨：阅读页顶栏直达按钮、窄屏“⋯”收起菜单、侧栏图标提示与保存状态展示。
   原页、笔记、问 AI、AI 剖析直接打开侧栏里对应的面板，按下的样子跟着侧栏走；
   手写、贴纸的点击由 ink.js、stickers.js 接管，这里补提示与无障碍名称。提示里的快捷键按当前键位显示。
   窄屏断点定义在 easyread/web/css/yanmo-topbar.css：< 1440px 按钮只留图标，< 1100px 原页与剖析收进“⋯”。
   功能关掉（设置 → 阅读）、网页导入的论文没有原页、不能问 AI、离线版没有本机服务时，对应按钮和菜单项一并隐藏。 */
(function (PR) {
  "use strict";
  const bar = PR.$("#bar");
  if (!bar) return;

  const BUTTONS = {
    pages: { icon: "pdf", label: () => PR.t("原页"), title: () => PR.t("PDF 原页，跟着阅读位置走"), run: () => PR.togglePages(),
      show: () => PR.feature("pages") && PR.state.paper?.meta?.source_type !== "web" },
    notes: { icon: "note", label: () => PR.t("笔记"), title: () => PR.t("笔记面板"), run: () => PR.toggleNotesPanel(), show: () => true },
    chat: { icon: "sparkle", label: () => PR.t("问 AI"), title: () => PR.t("边读边问 AI"), run: () => PR.toggleChat(),
      show: () => PR.feature("chat") && !!PR.chatView?.() },
    analysis: { icon: "search", label: () => PR.t("剖析"), title: () => PR.t("AI 剖析：按审稿人的眼光剖析整篇论文"),
      run: () => (PR.dockVisible?.("analysis") ? PR.closeDockTab("analysis") : PR.openSide("analysis")), show: () => PR.store?.mode === "server" },
  };
  const OVERFLOW_IDS = ["pages", "analysis"];
  const ALERT_STATES = new Set(["error", "offline"]);
  const hint = (text, id) => { const k = PR.keyOf?.(id); return k ? PR.t("{text}（{key}）", { text, key: k }) : text; };

  let moreOpen = false, closingMore = false;
  function setMoreExpanded(open) {
    moreOpen = open;
    const more = bar.querySelector("[data-yanmo-more]");
    if (more) more.setAttribute("aria-expanded", String(open));
  }
  function closeMore() {
    if (!moreOpen) return;
    setMoreExpanded(false);
    PR.closeMenu?.();
  }

  function overflowItems() {
    const out = [];
    for (const id of OVERFLOW_IDS) {
      const b = BUTTONS[id];
      if (!b || !b.show()) continue;
      const open = !!PR.dockVisible?.(id);
      const label = open ? PR.t("{name}（已打开）", { name: b.label() }) : PR.t("{name}（已关闭）", { name: b.label() });
      out.push({ id, open, icon: b.icon, label, kbd: PR.keyOf?.(id) || "", fn: () => { b.run(); sync(); } });
    }
    return out;
  }

  function alertText(s, pending) {
    if (s === "error") return PR.t("保存失败");
    return pending > 0 ? PR.t("离线 · {n} 未存", { n: pending }) : PR.t("离线");
  }

  function updateSaveState(info) {
    const el = bar.querySelector(".save-state");
    if (!el || !info) return;
    const s = info.s || "";
    const text = info.text || PR.t("保存状态");
    const pending = Number(info.pending) || 0;
    const alert = ALERT_STATES.has(s);
    el.dataset.s = s;
    el.classList.toggle("is-alert", alert);
    const span = el.querySelector("span");
    if (span) span.textContent = alert ? alertText(s, pending) : text;
    el.title = text;
  }

  function sync() {
    for (const [id, b] of Object.entries(BUTTONS)) {
      const el = bar.querySelector('[data-yanmo-act="' + id + '"]');
      if (!el) continue;
      if (!el.firstChild) el.innerHTML = PR.icon(b.icon, "sm") + "<span>" + PR.esc(b.label()) + "</span>";
      el.title = hint(b.title(), id);
      el.setAttribute("aria-label", hint(b.label(), id));
      el.hidden = !b.show();
      el.setAttribute("aria-pressed", String(!!PR.dockVisible?.(id)));
    }
    const ink = PR.$("#inkToggle"), sticker = PR.$("#stickerToggle");
    if (ink) {
      const baseTip = hint(PR.t("手写"), "inkToggle");
      const extraTip = PR.inkBadgeHint?.();
      const inkTip = extraTip ? baseTip + " · " + extraTip : baseTip;
      ink.title = inkTip;
      ink.setAttribute("aria-label", inkTip);
    }
    if (sticker) sticker.title = hint(PR.t("贴纸素材库"), "stickerToggle");

    const dockBtn = bar.querySelector('[data-act="dock"]');
    if (dockBtn) {
      if (!dockBtn.firstChild) dockBtn.innerHTML = PR.icon("panel", "sm");
      const dockTip = hint(PR.t("侧栏"), "dock");
      dockBtn.title = dockTip;
      dockBtn.setAttribute("aria-label", dockTip);
    }

    const more = bar.querySelector("[data-yanmo-more]");
    if (more) {
      if (!more.firstChild) more.innerHTML = PR.icon("more");
      const moreTip = PR.t("更多工具");
      more.title = moreTip;
      more.setAttribute("aria-label", moreTip);
      const items = overflowItems();
      more.hidden = !items.length;
      more.classList.toggle("on", items.some((it) => it.open));
      if (!items.length && moreOpen) closeMore();
    }
  }

  bar.addEventListener("mousedown", (e) => {
    const more = e.target.closest?.("[data-yanmo-more]");
    if (more) closingMore = !!(moreOpen && PR.$("#ctxmenu.open"));
  });
  bar.addEventListener("click", (e) => {
    const more = e.target.closest?.("[data-yanmo-more]");
    if (more) {
      if (closingMore || (moreOpen && PR.$("#ctxmenu.open"))) { closingMore = false; closeMore(); return; }
      const items = overflowItems();
      if (!items.length || !PR.menu) { setMoreExpanded(false); return; }
      setMoreExpanded(true);
      PR.menu(more, items.map((it) => ({
        icon: it.icon, label: it.label, kbd: it.kbd,
        fn: () => { setMoreExpanded(false); it.fn(); },
      })));
      return;
    }
    const a = e.target.closest?.("[data-yanmo-act]");
    if (!a) return;
    BUTTONS[a.dataset.yanmoAct]?.run();
    sync();
  });
  document.addEventListener("mousedown", (e) => {
    if (moreOpen && !e.target.closest?.("#ctxmenu, [data-yanmo-more]")) setMoreExpanded(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && moreOpen) setMoreExpanded(false);
  });
  window.addEventListener("resize", () => {
    if (moreOpen && window.innerWidth >= 1100) closeMore();
  });

  const dock = PR.$("#readerDock");
  if (dock && typeof MutationObserver === "function") {
    new MutationObserver(PR.debounce(sync, 50)).observe(dock, { attributes: true, childList: true, subtree: true });
  }
  PR.on("status", updateSaveState);
  PR.on("ui-changed", sync);
  PR.on("rendered", sync);
  PR.yanmoTopbar = { sync, overflowItems, updateSaveState };
  sync();
})(window.PR);

/* 研墨：阅读页顶栏直达按钮（PaperRead 的做法）。原页、笔记、问 AI、AI 剖析直接打开侧栏里对应的面板，按下的样子跟着侧栏走；
   手写、贴纸的点击由 ink.js、stickers.js 接管，这里只补图标外的提示。提示里的快捷键按当前键位显示。
   功能关掉（设置 → 功能）、网页导入的论文没有原页、不能问 AI 时，对应按钮隐藏；离线版没有本机服务，不显示 AI 剖析。 */
(function (PR) {
  "use strict";
  const bar = PR.$("#bar");
  const BUTTONS = {
    pages: { icon: "pdf", label: () => PR.t("原页"), title: () => PR.t("PDF 原页，跟着阅读位置走"), run: () => PR.togglePages(),
      show: () => PR.feature("pages") && PR.state.paper?.meta?.source_type !== "web" },
    notes: { icon: "note", label: () => PR.t("笔记"), title: () => PR.t("笔记面板"), run: () => PR.toggleNotesPanel(), show: () => true },
    chat: { icon: "sparkle", label: () => PR.t("问 AI"), title: () => PR.t("边读边问 AI"), run: () => PR.toggleChat(),
      show: () => PR.feature("chat") && !!PR.chatView?.() },
    analysis: { icon: "search", label: () => PR.t("剖析"), title: () => PR.t("AI 剖析：按审稿人的眼光剖析整篇论文"),
      run: () => (PR.dockVisible?.("analysis") ? PR.closeDockTab("analysis") : PR.openSide("analysis")), show: () => PR.store?.mode === "server" },
  };
  const hint = (text, id) => { const k = PR.keyOf?.(id); return k ? PR.t("{text}（{key}）", { text, key: k }) : text; };

  function sync() {
    for (const [id, b] of Object.entries(BUTTONS)) {
      const el = bar.querySelector('[data-yanmo-act="' + id + '"]');
      if (!el) continue;
      if (!el.firstChild) el.innerHTML = PR.icon(b.icon, "sm") + "<span>" + PR.esc(b.label()) + "</span>";
      el.title = hint(b.title(), id);
      el.hidden = !b.show();
      el.setAttribute("aria-pressed", String(!!PR.dockVisible?.(id)));
    }
    const ink = PR.$("#inkToggle"), sticker = PR.$("#stickerToggle");
    if (ink) ink.title = hint(PR.t("手写"), "inkToggle");
    if (sticker) sticker.title = hint(PR.t("贴纸素材库"), "stickerToggle");
  }

  bar.addEventListener("click", (e) => {
    const a = e.target.closest("[data-yanmo-act]");
    if (!a) return;
    BUTTONS[a.dataset.yanmoAct]?.run();
    sync();
  });
  const dock = PR.$("#readerDock");
  if (dock) new MutationObserver(PR.debounce(sync, 50)).observe(dock, { attributes: true, childList: true, subtree: true });
  PR.on("ui-changed", sync);
  PR.on("rendered", sync);
  sync();
})(window.PR);

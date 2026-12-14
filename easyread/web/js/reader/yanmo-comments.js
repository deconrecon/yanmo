/* 研墨：X 帖子等网页文章的评论区折叠显示。评论区起点由后端写在 meta.comments_from。 */
(function (PR) {
  "use strict";
  const prefKey = () => "web_comments_" + PR.pid;
  const lsKey = () => "easyread-web-comments-" + PR.pid;

  PR.commentsFrom = function () {
    const id = PR.state?.paper?.meta?.comments_from;
    return typeof id === "string" && id && PR.order && PR.order[id] != null ? id : "";
  };

  PR.isCommentBlock = function (id) {
    const from = PR.commentsFrom();
    if (!from || !PR.order) return false;
    const pos = PR.order[id];
    return pos != null && pos >= PR.order[from];
  };

  PR.commentsHidden = function () {
    if (!PR.commentsFrom()) return false;
    const saved = (PR.prefs && PR.prefs[prefKey()]) || (PR.ls ? PR.ls.get(lsKey(), "show") : "show");
    return saved === "hide";
  };

  PR.hiddenComment = function (id) {
    return PR.commentsHidden() && PR.isCommentBlock(id);
  };

  PR.commentsBarHtml = function () {
    if (!PR.commentsFrom()) return "";
    const esc = PR.esc || ((s) => String(s == null ? "" : s));
    if (PR.commentsHidden()) {
      return '<div class="ym-comments-bar is-hidden" id="ym-comments-bar" data-ym-comments="hide">' +
        '<span class="ym-comments-note">' + esc(PR.t("评论已隐藏")) + "</span>" +
        '<button type="button" class="btn sm line" data-ym-comments-toggle>' + esc(PR.t("显示评论")) + "</button></div>";
    }
    return '<div class="ym-comments-bar" id="ym-comments-bar" data-ym-comments="show">' +
      '<button type="button" class="btn sm line" data-ym-comments-toggle>' + esc(PR.t("隐藏评论")) + "</button></div>";
  };

  function commentsBarEl() {
    const webWin = PR.webContentWindow?.();
    if (webWin) return webWin.document?.querySelector?.("[data-easyread-comments-bar]") || null;
    if (typeof document === "undefined") return null;
    return document.getElementById?.("ym-comments-bar") || document.querySelector?.("#paper .ym-comments-bar") || null;
  }

  function revealCommentsBar() {
    const bar = commentsBarEl();
    if (!bar) return;
    if (PR.centerOn) PR.centerOn(bar, true);
    else bar.scrollIntoView?.({ block: "center" });
  }

  PR.setCommentsHidden = function (hide) {
    if (!PR.commentsFrom() || PR.editingKey) return;
    const next = !!hide;
    const wasInComments = next && !!PR.readingBlock && PR.isCommentBlock(PR.readingBlock());
    if (next && PR.currentBlock && PR.isCommentBlock(PR.currentBlock())) PR.setCurrent?.(null);
    const value = next ? "hide" : "show";
    const key = prefKey();
    PR.ls?.set(lsKey(), value);
    if (PR.prefs) PR.prefs[key] = value;
    if (PR.store?.mode === "server") PR.savePrefs?.("reader", { [key]: value });
    PR.rerenderKeepingPlace?.();
    PR.webSyncComments?.();
    PR.applyMarks?.();
    PR.renderMargin?.();
    if (typeof document !== "undefined" && document.body?.classList?.contains?.("drawer-open")) {
      PR.renderDrawer?.();
    }
    if (wasInComments) revealCommentsBar();
  };

  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("click", (e) => {
      const btn = e.target?.closest?.("[data-ym-comments-toggle]");
      if (!btn) return;
      e.preventDefault();
      PR.setCommentsHidden(!PR.commentsHidden());
    });
  }
})(window.PR);

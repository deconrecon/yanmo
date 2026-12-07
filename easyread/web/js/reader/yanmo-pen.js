/* 研墨：手写按需浮现。
   1. 检测到触控笔在正文区域（#stage）按下时自动打开手写（这一下只打开不画），弹出可关闭的提示；
      同一页只自动打开一次，用户关闭手写后本页不再自动打开；离线单文件不启用；设置 → 阅读可开关。
   2. 论文有未删除的手写笔迹或贴纸时，在顶栏“手写”按钮上显示数字角标，并在 title / aria-label 补提示。 */
(function (PR) {
  "use strict";

  const EXCLUDED_SEL = [
    "input", "textarea", "select", "option",
    "[contenteditable]",
    "dialog", "[role=\"dialog\"]", ".dialog-backdrop",
    ".side-panel", "#readerDock", "#drawer", "#margin",
    "#inkTools", "#stickerPanel", "#stickerTools",
    "#settings", "#popover", "#selbar", "#blockbar", "#ctxmenu",
  ].join(",");
  const NON_EDITABLE_EXCLUDED = [
    "input", "textarea", "select", "option",
    "dialog", "[role=\"dialog\"]", ".dialog-backdrop",
    ".side-panel", "#readerDock", "#drawer", "#margin",
    "#inkTools", "#stickerPanel", "#stickerTools",
    "#settings", "#popover", "#selbar", "#blockbar", "#ctxmenu",
  ].join(",");

  const inkBtn = () => document.getElementById("inkToggle");
  let suppressed = false;

  function isOffline() {
    if (typeof location !== "undefined" && location.protocol === "file:") return true;
    if (typeof document !== "undefined" && document.getElementById && document.getElementById("pr-data")) return true;
    if (PR.store && PR.store.mode === "static") return true;
    return false;
  }

  function isAutoOpenEnabled() {
    return typeof PR.feature === "function" ? PR.feature("pen_auto_ink") : true;
  }

  function isInkActive() {
    if (typeof PR.inkActive === "function") return !!PR.inkActive();
    return inkBtn()?.getAttribute("aria-pressed") === "true";
  }

  function isInkHidden() {
    if (typeof PR.inkHidden === "function") return !!PR.inkHidden();
    return document.querySelector?.("#inkTools [data-ink-hide]")?.getAttribute("aria-pressed") === "true";
  }

  function toggleInk() {
    if (typeof PR.toggleInk === "function") PR.toggleInk();
    else inkBtn()?.click();
  }

  function isExcludedTarget(target) {
    if (!target || typeof target.closest !== "function") return false;
    const hit = target.closest(EXCLUDED_SEL);
    if (!hit) return false;
    if (hit.getAttribute?.("contenteditable") === "false" && !hit.matches?.(NON_EDITABLE_EXCLUDED)) {
      return false;
    }
    return true;
  }

  function hasBlockingDialog() {
    return !!(document.querySelector && document.querySelector(".dialog-backdrop.open, dialog[open]"));
  }

  function onStagePointerDown(e) {
    if (!e || e.pointerType !== "pen") return;
    if (e.button != null && e.button !== 0) return;
    if (suppressed || isInkActive() || isOffline() || !isAutoOpenEnabled()) return;
    if (hasBlockingDialog() || isExcludedTarget(e.target)) return;
    const btn = inkBtn();
    if (!btn || btn.hidden || btn.disabled) return;
    // 这一下只负责打开手写，不画；并且同一页之后不再自动打开
    e.preventDefault?.();
    suppressed = true;
    toggleInk();
    const msg = PR.esc ? PR.esc(PR.t("检测到触控笔，已打开手写")) : PR.t("检测到触控笔，已打开手写");
    PR.toast?.(msg, {
      label: PR.t("关闭"),
      fn: () => {
        suppressed = true;
        if (isInkActive()) toggleInk();
      },
    });
  }

  function countAnnotations() {
    const reader = PR.state && PR.state.reader ? PR.state.reader : {};
    let n = 0;
    for (const s of Object.values(reader.ink || {})) if (s && !s.deleted) n++;
    for (const s of Object.values(reader.stickers || {})) if (s && !s.deleted) n++;
    return n;
  }

  function badgeHint(n, hidden) {
    if (!n) return "";
    return hidden
      ? PR.t("这篇有 {n} 处手写笔迹（已隐藏）", { n })
      : PR.t("这篇有 {n} 处手写笔迹", { n });
  }

  function ensureBadge(btn) {
    let el = btn.querySelector?.("[data-ink-badge]");
    if (!el) {
      el = document.createElement("em");
      el.className = "ink-badge";
      el.setAttribute("data-ink-badge", "");
      el.setAttribute("aria-hidden", "true");
      el.hidden = true;
      btn.appendChild(el);
    }
    return el;
  }

  function updateBadge() {
    const btn = inkBtn();
    if (!btn) return 0;
    const n = countAnnotations();
    const hidden = isInkHidden();
    const badge = ensureBadge(btn);
    badge.hidden = n <= 0;
    badge.textContent = n <= 0 ? "" : (n > 99 ? "99+" : String(n));
    if (badge.dataset) badge.dataset.count = String(n);
    btn.classList?.toggle("has-ink-badge", n > 0);
    const k = PR.keyOf?.("inkToggle");
    const base = k ? PR.t("{text}（{key}）", { text: PR.t("手写"), key: k }) : PR.t("手写");
    const extra = badgeHint(n, hidden);
    const tip = extra ? base + " · " + extra : base;
    btn.title = tip;
    btn.setAttribute("aria-label", tip);
    return n;
  }

  function onInkUi(state) {
    if (state && state.active === false) suppressed = true;
    updateBadge();
  }

  const stage = document.getElementById("stage");
  if (stage) stage.addEventListener("pointerdown", onStagePointerDown);
  // 网页文章的“网页排版”把正文放在 iframe 里，笔按在文字上时外层收不到：iframe 就绪后在它的 document 上也听一次
  const webDocs = new WeakSet();
  function hookWebFrame() {
    const d = PR.webContentWindow?.()?.document;
    if (!d || webDocs.has(d)) return;
    webDocs.add(d);
    d.addEventListener("pointerdown", onStagePointerDown);
  }
  PR.on?.("web-layout", hookWebFrame);
  inkBtn()?.addEventListener("click", () => {
    if (!isInkActive()) suppressed = true;
  });

  PR.on?.("ink-ui", onInkUi);
  PR.on?.("rendered", updateBadge);
  PR.on?.("ui-changed", updateBadge);
  PR.on?.("reader", (op) => {
    if (!op || op.op === "ink" || op.op === "ink_del" || op.op === "sticker" || op.op === "sticker_del") {
      updateBadge();
    }
  });
  PR.on?.("remote", (changed) => {
    if (!changed || (Array.isArray(changed) && changed.includes("reader"))) updateBadge();
  });

  PR.inkBadgeHint = () => badgeHint(countAnnotations(), isInkHidden());
  PR.yanmoPen = {
    count: countAnnotations,
    badgeHint: () => PR.inkBadgeHint(),
    updateBadge,
    isOffline,
    isSuppressed: () => suppressed,
  };
  updateBadge();
})(window.PR);

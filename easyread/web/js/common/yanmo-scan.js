/* 研墨：扫描件轻提示（阶段 6）。
   - 文献库详情栏：选中论文 scan_hint 为真且未被关闭时，在标题下方显示一行轻提示，按 MinerU 可用性显示
     “用 MinerU 整理原文”或“设置 MinerU…”按钮，以及“×”（这篇不再提示，存 localStorage）。
   - 阅读页：打开 PDF 论文时 GET 一次 /api/yanmo/mineru/scan，hint 为真时在正文上方显示同款细横条；
     点“用 MinerU 整理原文”后原地换成“正在整理原文…”，不另起轮询。
   - 离线导出版、演示模式不启用。 */
(function (PR) {
  "use strict";
  const esc = PR.esc;
  const available = () => location.protocol !== "file:" && !(PR.store && PR.store.mode && PR.store.mode !== "server") && !(PR.state && PR.state.demo);
  const dismissKey = (id) => "yanmo-scan-dismiss-" + id;
  const isDismissed = (id) => !!(id && PR.ls && PR.ls.get(dismissKey(id), false));
  const dismiss = (id) => { if (id && PR.ls) PR.ls.set(dismissKey(id), true); };

  const detailCache = new Map();     // pid -> { hint, ready }
  const detailInflight = new Map();  // pid -> Promise
  const runningIds = new Set();
  const readerState = { id: "", checked: false, hint: false, ready: false, busy: false, started: false, seenActive: false };

  function renderBar(opts) {
    const o = opts || {};
    const where = o.where === "reader" ? "reader" : "detail";
    const idAttr = where === "reader" ? ' id="yanmoScanBanner"' : "";
    const pid = String(o.id || "");
    if (o.started) {
      return '<div class="ym-scan ym-scan-' + where + '"' + idAttr + ' data-ym-scan-id="' + esc(pid) + '" role="status">' +
        '<span class="ym-scan-text"><span class="spin" aria-hidden="true"></span>' + esc(PR.t("正在整理原文…")) + "</span></div>";
    }
    const actBtn = o.ready
      ? '<button class="btn sm line" type="button" data-ym-scan-act="run"' + (o.busy ? " disabled" : "") + ">" + esc(PR.t("用 MinerU 整理原文")) + "</button>"
      : '<button class="btn sm line" type="button" data-ym-scan-act="settings">' + esc(PR.t("设置 MinerU…")) + "</button>";
    const closeIcon = PR.icon ? PR.icon("x", "sm") : "×";
    return '<div class="ym-scan ym-scan-' + where + '"' + idAttr + ' data-ym-scan-id="' + esc(pid) + '" role="status">' +
      '<span class="ym-scan-text">' + esc(PR.t("这篇像是扫描件，抽不出文字。用 MinerU 整理原文，公式和表格会更准。")) + "</span>" +
      '<span class="ym-scan-acts">' + actBtn +
      '<button class="btn sm icon ym-scan-close" type="button" data-ym-scan-act="dismiss" aria-label="' + esc(PR.t("这篇不再提示")) + '" title="' + esc(PR.t("这篇不再提示")) + '">' + closeIcon + "</button>" +
      "</span></div>";
  }

  /* ---------- 文献库详情栏 ---------- */
  function findDetailSlot(id) {
    const box = PR.$ && PR.$("#detail");
    if (!box || !box.querySelectorAll) return null;
    const list = box.querySelectorAll("[data-ym-scan-slot]");
    for (let k = 0; k < list.length; k++) {
      if (list[k].dataset && list[k].dataset.ymScanSlot === id) return list[k];
    }
    return null;
  }

  function loadDetail(id) {
    if (!available() || !id || isDismissed(id) || !PR.api) return Promise.resolve(null);
    if (detailInflight.has(id)) return detailInflight.get(id);
    const p = Promise.resolve()
      .then(() => PR.api("/api/yanmo/mineru/scan?id=" + encodeURIComponent(id)))
      .then((r) => {
        const st = { hint: !!(r && r.hint), ready: !!(r && r.ready) };
        detailCache.set(id, st);
        const slot = findDetailSlot(id);
        if (slot && !isDismissed(id)) {
          slot.innerHTML = st.hint ? renderBar({ id, ready: st.ready, where: "detail", busy: runningIds.has(id) }) : "";
        }
        return st;
      })
      .catch(() => null)
      .finally(() => { detailInflight.delete(id); });
    detailInflight.set(id, p);
    return p;
  }

  function detailHtml(item) {
    if (!available() || !item || !item.id || !item.scan_hint || isDismissed(item.id)) return "";
    const id = item.id;
    const cached = detailCache.get(id);
    if (cached) {
      if (!cached.hint) return "";
      return '<div class="ym-scan-slot" data-ym-scan-slot="' + esc(id) + '">' +
        renderBar({ id, ready: cached.ready, where: "detail", busy: runningIds.has(id) }) + "</div>";
    }
    loadDetail(id);
    return '<div class="ym-scan-slot" data-ym-scan-slot="' + esc(id) + '"></div>';
  }

  async function runFromDetail(id, btn) {
    if (!id || runningIds.has(id) || !PR.api) return;
    runningIds.add(id);
    if (btn) btn.disabled = true;
    try {
      await PR.api("/api/yanmo/mineru/scan", { method: "POST", body: { id } });
      detailCache.delete(id);
      PR.toast && PR.toast(PR.t("已开始整理原文"));
      PR.lib && PR.lib.load && PR.lib.load();
    } catch (err) {
      if (btn) btn.disabled = false;
      PR.toast && PR.toast(esc(err.message));
    } finally {
      runningIds.delete(id);
    }
  }

  function detailClick(e, item) {
    const btn = e && e.target && e.target.closest ? e.target.closest("[data-ym-scan-act]") : null;
    if (!btn || !item || !item.id) return false;
    const act = btn.dataset && btn.dataset.ymScanAct;
    if (act === "dismiss") {
      dismiss(item.id);
      detailCache.delete(item.id);
      const slot = findDetailSlot(item.id);
      if (slot) slot.innerHTML = "";
      return true;
    }
    if (act === "settings") {
      PR.openSettings && PR.openSettings("mineru");
      return true;
    }
    if (act === "run") {
      runFromDetail(item.id, btn);
      return true;
    }
    return false;
  }

  /* ---------- 阅读页 ---------- */
  function paperDone() {  // 已有译文或已整理的原文（整理原文的页记在 en_pages）
    const tl = (PR.state && PR.state.paper && PR.state.paper.translation) || {};
    return [tl.done_pages, tl.en_pages].some((pages) => Array.isArray(pages) && pages.length > 0);
  }

  function jobActive() {
    const st = PR.state && PR.state.job && PR.state.job.state;
    return st === "queued" || st === "running" || st === "confirm";
  }

  function readerHtml() {
    if (!available()) return "";
    const pid = PR.pid || "";
    if (!pid || readerState.id !== pid || isDismissed(pid)) return "";
    if (readerState.started) {
      // 只垫在“点了按钮”到“任务进度出现”之间：任务一排上，阅读页自己的进度条接手（做完、失败也由它显示）
      if (jobActive()) readerState.seenActive = true;
      if (readerState.seenActive) return "";
      return renderBar({ id: pid, ready: true, where: "reader", started: true });
    }
    if (!readerState.hint || paperDone() || jobActive()) return "";
    return renderBar({ id: pid, ready: readerState.ready, where: "reader", busy: readerState.busy });
  }

  function syncReaderDom() {
    const paper = PR.$ && PR.$("#paper");
    if (!paper) return;
    const html = readerHtml();
    const existing = (paper.querySelector && paper.querySelector("#yanmoScanBanner")) || (typeof document !== "undefined" && document.getElementById && document.getElementById("yanmoScanBanner"));
    if (!html) {
      if (existing && existing.remove) existing.remove();
      return;
    }
    if (typeof document === "undefined" || !document.createElement) return;
    const wrap = document.createElement("div");
    wrap.innerHTML = html;
    const node = wrap.firstChild;
    if (!node) return;
    node._paperSource = node.outerHTML;
    if (existing && existing.replaceWith) {
      existing.replaceWith(node);
    } else {
      const head = paper.querySelector && paper.querySelector("#b-head");
      if (head && head.insertAdjacentElement) head.insertAdjacentElement("afterend", node);
      else if (paper.insertBefore) paper.insertBefore(node, paper.firstChild || null);
    }
  }

  function loadReader(force) {
    if (!available() || !PR.api) return Promise.resolve(null);
    const pid = PR.pid || "";
    const paper = PR.state && PR.state.paper;
    if (!pid || !paper || (paper.meta && paper.meta.source_type === "web") || isDismissed(pid)) return Promise.resolve(null);
    if (!force && readerState.checked && readerState.id === pid) return Promise.resolve(readerState);
    if (readerState.id !== pid) {
      Object.assign(readerState, { id: pid, checked: false, hint: false, ready: false, busy: false, started: false, seenActive: false });
    }
    readerState.checked = true;
    return Promise.resolve()
      .then(() => PR.api("/api/yanmo/mineru/scan?id=" + encodeURIComponent(pid)))
      .then((r) => {
        if ((PR.pid || "") !== pid || readerState.started || isDismissed(pid)) return readerState;
        readerState.hint = !!(r && r.hint);
        readerState.ready = !!(r && r.ready);
        syncReaderDom();
        return readerState;
      })
      .catch(() => null);
  }

  async function runFromReader(pid) {
    if (!pid || readerState.busy || readerState.started || !PR.api) return;
    readerState.busy = true;
    syncReaderDom();
    try {
      await PR.api("/api/yanmo/mineru/scan", { method: "POST", body: { id: pid } });
      readerState.busy = false;
      readerState.started = true;
      syncReaderDom();
    } catch (err) {
      readerState.busy = false;
      syncReaderDom();
      PR.toast && PR.toast(esc(err.message));
    }
  }

  function readerClick(e) {
    const btn = e && e.target && e.target.closest ? e.target.closest("[data-ym-scan-act]") : null;
    if (!btn) return false;
    const pid = PR.pid || readerState.id;
    const act = btn.dataset && btn.dataset.ymScanAct;
    if (act === "dismiss") {
      dismiss(pid);
      readerState.hint = false;
      readerState.started = false;
      syncReaderDom();
      return true;
    }
    if (act === "settings") {
      PR.openSettings && PR.openSettings("mineru");
      return true;
    }
    if (act === "run") {
      runFromReader(pid);
      return true;
    }
    return false;
  }

  const paperEl = PR.$ && PR.$("#paper");
  if (paperEl && paperEl.addEventListener) {
    paperEl.addEventListener("click", readerClick);
  }
  if (PR.on) {
    PR.on("rendered", () => { if (PR.$ && PR.$("#paper")) loadReader(false); });
    PR.on("remote", (changed) => {
      if (PR.$ && PR.$("#paper") && Array.isArray(changed) && (changed.includes("paper") || changed.includes("job"))) {
        syncReaderDom();
      }
    });
    PR.on("settings-saved", () => {
      detailCache.clear();
      if (PR.lib && PR.lib.selected && PR.lib.byId) {
        const cur = PR.lib.byId(PR.lib.selected);
        if (cur && cur.scan_hint && !isDismissed(cur.id)) loadDetail(cur.id);
      }
      if (PR.$ && PR.$("#paper") && readerState.hint && !readerState.started) {
        loadReader(true);
      }
    });
  }

  function reset() {
    detailCache.clear();
    detailInflight.clear();
    runningIds.clear();
    Object.assign(readerState, { id: "", checked: false, hint: false, ready: false, busy: false, started: false, seenActive: false });
  }

  PR.yanmoScan = {
    available,
    dismissKey,
    isDismissed,
    dismiss,
    renderBar,
    detailHtml,
    detailClick,
    loadDetail,
    readerHtml,
    loadReader,
    readerClick,
    syncReaderDom,
    reset,
  };
})(window.PR);

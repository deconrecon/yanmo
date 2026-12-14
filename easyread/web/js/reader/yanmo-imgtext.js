/* 研墨：网页文章图内文字识别（MinerU）。
   - 打开网页文章时 GET 一次 /api/yanmo/image-text?id=<pid>；设置保存、图内文字任务结束后再刷一次。
   - status.hint 为真、未关闭且无活跃任务时，在“研墨风格”正文上方和“网页排版”快照顶部都显示提示条。
   - 点“识别图中文字”后 POST /api/yanmo/image-text {id, translate: true}，原地显示“正在识别图中文字…”，
     等任务进入活跃态后收起交给阅读页进度条；任务 done/partial 且新增了快照里尚未显示的 image_text 块时，
     调用 PR.reloadWebSnapshot() 重载一次快照并刷新状态。
   - 仅在 server 模式、非演示、非 file: 协议且文章为网页（source_type === "web"）时启用。 */
(function (PR) {
  "use strict";
  const esc = PR.esc || ((s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"));
  const TERMINAL_JOB = new Set(["done", "partial", "error", "cancelled"]);

  const isWeb = () => !!(PR.state && PR.state.paper && PR.state.paper.meta && PR.state.paper.meta.source_type === "web");
  const available = () => (typeof location === "undefined" || location.protocol !== "file:") &&
    !!(PR.store && PR.store.mode === "server") &&
    !(PR.state && PR.state.demo) &&
    isWeb();

  const dismissKey = (id) => "yanmo-imgtext-dismiss-" + id;
  const isDismissed = (id) => !!(id && PR.ls && PR.ls.get(dismissKey(id), false));
  const dismiss = (id) => { if (id && PR.ls) PR.ls.set(dismissKey(id), true); };

  const state = {
    id: "",
    checked: false,
    loaded: false,
    web: false,
    images: 0,
    pending: 0,
    done: 0,
    hint: false,
    ready: false,
    reason: "",
    busy: false,
    started: false,
    seenActive: false,
    lastJobState: "",
    pendingReloadCheck: false,
    reloadedSig: "",
  };

  function currentImgTextBlocks() {
    const blocks = (PR.state && PR.state.paper && PR.state.paper.blocks) || [];
    return blocks.filter((b) => b && b.image_text);
  }

  function imgTextSig(blocks) {
    return blocks.map((b) => String(b.id || "")).join(",");
  }

  function resetForPaper(pid) {
    const job = (PR.state && PR.state.job) || {};
    Object.assign(state, {
      id: pid,
      checked: false,
      loaded: false,
      web: false,
      images: 0,
      pending: 0,
      done: 0,
      hint: false,
      ready: false,
      reason: "",
      busy: false,
      started: false,
      seenActive: false,
      lastJobState: job.type === "yanmo-image-text" ? String(job.state || "") : "",
      pendingReloadCheck: false,
      reloadedSig: imgTextSig(currentImgTextBlocks()),
    });
  }

  function jobActive() {
    const st = PR.state && PR.state.job && PR.state.job.state;
    return st === "queued" || st === "running" || st === "confirm";
  }

  function status() {
    if (!available()) return null;
    const pid = PR.pid || "";
    if (!pid || !state.loaded || state.id !== pid) return null;
    return {
      web: state.web,
      images: state.images,
      pending: state.pending,
      done: state.done,
      hint: state.hint,
      ready: state.ready,
      reason: state.reason,
    };
  }

  function barState() {
    if (!available()) return null;
    const pid = PR.pid || "";
    if (!pid || state.id !== pid) return null;
    if (state.started) {
      if (jobActive()) state.seenActive = true;
      if (state.seenActive) return null;
      return { id: pid, mode: "started", ready: true, busy: false };
    }
    if (isDismissed(pid) || !state.hint || jobActive()) return null;
    return { id: pid, mode: "hint", ready: state.ready, busy: state.busy };
  }

  function renderBar(opts) {
    const o = opts || {};
    const pid = String(o.id || "");
    if (o.started) {
      return '<div class="ym-scan ym-scan-reader" id="yanmoImgTextBanner" data-ym-imgtext-id="' + esc(pid) + '" role="status">' +
        '<span class="ym-scan-text"><span class="spin" aria-hidden="true"></span>' + esc(PR.t("正在识别图中文字…")) + "</span></div>";
    }
    const actBtn = o.ready
      ? '<button class="btn sm line" type="button" data-ym-imgtext-act="run"' + (o.busy ? " disabled" : "") + ">" + esc(PR.t("识别图中文字")) + "</button>"
      : '<button class="btn sm line" type="button" data-ym-imgtext-act="settings">' + esc(PR.t("设置 MinerU…")) + "</button>";
    const closeIcon = PR.icon ? PR.icon("x", "sm") : "×";
    return '<div class="ym-scan ym-scan-reader" id="yanmoImgTextBanner" data-ym-imgtext-id="' + esc(pid) + '" role="status">' +
      '<span class="ym-scan-text">' + esc(PR.t("这篇的正文在图片里，识别图中文字后才能翻译。")) + "</span>" +
      '<span class="ym-scan-acts">' + actBtn +
      '<button class="btn sm icon ym-scan-close" type="button" data-ym-imgtext-act="dismiss" aria-label="' + esc(PR.t("这篇不再提示")) + '" title="' + esc(PR.t("这篇不再提示")) + '">' + closeIcon + "</button>" +
      "</span></div>";
  }

  function readerHtml() {
    const bs = barState();
    if (!bs) return "";
    return renderBar({ id: bs.id, started: bs.mode === "started", ready: bs.ready, busy: bs.busy });
  }

  function syncReaderDom() {
    const paper = PR.$ && PR.$("#paper");
    if (!paper) return;
    const html = readerHtml();
    const existing = (paper.querySelector && paper.querySelector("#yanmoImgTextBanner")) ||
      (typeof document !== "undefined" && document.getElementById && document.getElementById("yanmoImgTextBanner"));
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
      const anchor = (paper.querySelector && (paper.querySelector("#yanmoScanBanner") || paper.querySelector("#b-head"))) || null;
      if (anchor && anchor.insertAdjacentElement) anchor.insertAdjacentElement("afterend", node);
      else if (paper.insertBefore) paper.insertBefore(node, paper.firstChild || null);
    }
  }

  function syncDrawer() {
    if (typeof document !== "undefined" && document.body && document.body.classList && document.body.classList.contains("drawer-open")) {
      PR.renderDrawer && PR.renderDrawer();
    }
  }

  function syncAll() {
    syncReaderDom();
    PR.webSyncImgText && PR.webSyncImgText();
  }

  function load(force) {
    if (!available() || !PR.api) return Promise.resolve(null);
    const pid = PR.pid || "";
    if (!pid) return Promise.resolve(null);
    if (!force && state.checked && state.id === pid) return Promise.resolve(status());
    if (state.id !== pid) resetForPaper(pid);
    state.checked = true;
    return Promise.resolve()
      .then(() => PR.api("/api/yanmo/image-text?id=" + encodeURIComponent(pid)))
      .then((r) => {
        if ((PR.pid || "") !== pid || state.id !== pid) return status();
        state.loaded = true;
        state.web = !!(r && r.web);
        state.images = Number(r && r.images) || 0;
        state.pending = Number(r && r.pending) || 0;
        state.done = Number(r && r.done) || 0;
        state.hint = !!(r && r.hint);
        state.ready = !!(r && r.ready);
        state.reason = String((r && r.reason) || "");
        syncAll();
        syncDrawer();
        return status();
      })
      .catch(() => null);
  }

  async function run(pid) {
    const id = pid || PR.pid || state.id;
    if (!id || !available() || state.busy || state.started || !PR.api) return false;
    if (state.id !== id) resetForPaper(id);
    state.busy = true;
    syncAll();
    try {
      await PR.api("/api/yanmo/image-text", { method: "POST", body: { id, translate: true } });
      state.busy = false;
      state.started = true;
      state.seenActive = false;
      syncAll();
      return true;
    } catch (err) {
      state.busy = false;
      syncAll();
      PR.toast && PR.toast(esc(err && err.message ? err.message : String(err || "")));
      return false;
    }
  }

  function openSettings() {
    PR.openSettings && PR.openSettings("mineru");
  }

  function dismissBar(pid) {
    const id = pid || PR.pid || state.id;
    if (!id) return;
    dismiss(id);
    state.hint = false;
    syncAll();
  }

  function readerClick(e) {
    const btn = e && e.target && e.target.closest ? e.target.closest("[data-ym-imgtext-act]") : null;
    if (!btn) return false;
    const pid = PR.pid || state.id;
    const act = btn.dataset && btn.dataset.ymImgtextAct;
    if (act === "dismiss") {
      dismissBar(pid);
      return true;
    }
    if (act === "settings") {
      openSettings();
      return true;
    }
    if (act === "run") {
      run(pid);
      return true;
    }
    return false;
  }

  function frameMissingImgText(imgBlocks) {
    if (!imgBlocks.length) return false;
    const win = PR.webContentWindow && PR.webContentWindow();
    const d = win && win.document;
    if (!d || !d.querySelectorAll) return true;
    const figIds = new Set();
    for (const el of Array.from(d.querySelectorAll("[data-yanmo-imgtext]"))) {
      const v = el.getAttribute ? el.getAttribute("data-yanmo-imgtext") : (el.dataset && el.dataset.yanmoImgtext);
      if (v) figIds.add(String(v));
    }
    for (const b of imgBlocks) {
      if (!figIds.has(String(b.image_text))) return true;
    }
    const runEls = d.querySelectorAll("[data-easyread-run]");
    if (runEls && runEls.length) {
      const runIds = new Set();
      for (const el of Array.from(runEls)) {
        const v = el.getAttribute ? el.getAttribute("data-easyread-run") : (el.dataset && el.dataset.easyreadRun);
        if (v) runIds.add(String(v));
      }
      for (const b of imgBlocks) {
        for (const r of b.web_runs || []) {
          if (r && r.id && !runIds.has(String(r.id))) return true;
        }
      }
    }
    return false;
  }

  function handleRemote(changed) {
    if (!available() || !Array.isArray(changed)) return;
    if (!changed.includes("paper") && !changed.includes("job")) return;
    const pid = PR.pid || "";
    if (!pid) return;
    if (state.id && state.id !== pid) resetForPaper(pid);
    const job = (PR.state && PR.state.job) || {};
    const isImgJob = job.type === "yanmo-image-text";
    const jState = isImgJob ? String(job.state || "") : "";
    const justEnded = isImgJob && TERMINAL_JOB.has(jState) &&
      (state.lastJobState !== jState || (changed.includes("job") && state.started));

    if (justEnded) {
      state.lastJobState = jState;
      state.started = false;
      state.seenActive = false;
      state.hint = false;
      if (jState === "done" || jState === "partial") state.pendingReloadCheck = true;
      load(true);
    } else if (isImgJob) {
      state.lastJobState = jState;
    } else if (changed.includes("job")) {
      state.lastJobState = "";
    }

    if (state.pendingReloadCheck && isImgJob && (jState === "done" || jState === "partial")) {
      const imgBlocks = currentImgTextBlocks();
      const sig = imgTextSig(imgBlocks);
      if (sig) {
        if (sig !== state.reloadedSig && frameMissingImgText(imgBlocks)) {
          state.reloadedSig = sig;
          state.pendingReloadCheck = false;
          PR.reloadWebSnapshot && PR.reloadWebSnapshot();
        } else if (!frameMissingImgText(imgBlocks)) {
          state.reloadedSig = sig;
          state.pendingReloadCheck = false;
        }
      }
    }

    syncAll();
  }

  const paperEl = PR.$ && PR.$("#paper");
  if (paperEl && paperEl.addEventListener) {
    paperEl.addEventListener("click", readerClick);
  }
  if (PR.on) {
    PR.on("rendered", () => { if (available()) load(false); });
    PR.on("remote", handleRemote);
    PR.on("settings-saved", () => {
      if (available() && !state.started) load(true);
    });
  }

  function reset() {
    Object.assign(state, {
      id: "",
      checked: false,
      loaded: false,
      web: false,
      images: 0,
      pending: 0,
      done: 0,
      hint: false,
      ready: false,
      reason: "",
      busy: false,
      started: false,
      seenActive: false,
      lastJobState: "",
      pendingReloadCheck: false,
      reloadedSig: "",
    });
  }

  PR.yanmoImgText = {
    available,
    dismissKey,
    isDismissed,
    dismiss,
    status,
    barState,
    renderBar,
    readerHtml,
    load,
    run,
    openSettings,
    dismissBar,
    readerClick,
    syncReaderDom,
    syncAll,
    reset,
  };
})(window.PR);

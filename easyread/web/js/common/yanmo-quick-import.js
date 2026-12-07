/* 研墨：科研看板等页面的快速导入对话框。
   不跳回文献库，原地确认后直接调 POST /api/import-url；点“调整…”才跳到文献库打开完整导入框。 */
(function (PR) {
  "use strict";
  const WEB_BLOCKED = new Set(["web_verify", "web_login", "web_blocked"]);
  let cachedInfo = null;
  let infoPromise = null;
  let activeClose = null;

  const VALID_AFTER = new Set(["none", "translate", "read"]);

  function defaultAfter(info) {
    const v = (info && info.importAfter) || (PR.lib && PR.lib.importAfter) || PR.importAfter || "none";
    return VALID_AFTER.has(v) ? v : "none";
  }

  function normalizePref(saved, info) {
    // 统一按配置里的 import_after 决定导入后动作；不再读 localStorage 里的旧 after/auto，也不区分界面语言
    const clean = saved && typeof saved === "object" ? Object.assign({}, saved) : {};
    delete clean.after;
    delete clean.auto;
    const p = Object.assign({ scope: "all", from: 1, to: 10 }, clean);
    if (p.scope === "first") Object.assign(p, { scope: "range", from: 1, to: p.first || 10 });
    p.after = defaultAfter(info);
    return p;
  }

  function readPref(info) {
    const saved = PR.ls ? PR.ls.get("easyread-import", null) : null;
    return normalizePref(saved, info);
  }

  function targetLabel(code) {
    const hit = (PR.TARGETS || []).find(([k]) => k === code);
    if (hit) return hit[1];
    return PR.targetName ? PR.targetName(code) : code;
  }

  function summary(rawPref, info) {
    const meta = info || {};
    const p = normalizePref(rawPref === undefined ? readPref(meta) : rawPref, meta);
    const after = meta.engine === "none" ? "none" : p.after;
    const parts = [];
    if (after === "translate") {
      const code = meta.target || PR.target || "zh";
      parts.push(PR.t("翻译成{lang}", { lang: targetLabel(code) }));
    } else if (after === "read") {
      parts.push(PR.t("读英文原文"));
    } else {
      parts.push(PR.t("先不处理"));
    }
    if (after !== "none") {
      if (p.scope === "body") parts.push(PR.t("正文"));
      else if (p.scope === "range") {
        const from = Math.max(1, +p.from || 1), to = Math.max(1, +p.to || from);
        parts.push(PR.t("第 {a}–{b} 页", { a: Math.min(from, to), b: Math.max(from, to) }));
      } else parts.push(PR.t("全文"));
      parts.push(meta.engineLabel || PR.t("未设置"));
    }
    return PR.t("导入后：{summary}", { summary: parts.join(" · ") });
  }

  function params(rawPref, info) {
    const meta = info || {};
    const p = normalizePref(rawPref === undefined ? readPref(meta) : rawPref, meta);
    const after = meta.engine === "none" ? "none" : p.after;
    const from = Math.max(1, +p.from || 1), to = Math.max(1, +p.to || from);
    const scope = p.scope === "range" ? "range:" + Math.min(from, to) + "-" + Math.max(from, to) : (p.scope || "all");
    const target = after === "translate" ? (meta.target || PR.target || "zh") : "";
    return {
      kind: "auto",
      translate: after !== "none",
      read: after === "read",
      scope,
      model: "",
      target,
      pdf_export: false,
      pdf_output_dir: "",
      translation_extra: "",
    };
  }

  function adjustUrl(ref) {
    return "/?import=" + encodeURIComponent(ref);
  }

  function toastMessage(r, o) {
    if (r && r.skipped === "same_language") {
      const code = r.source_lang || (o && o.target) || PR.target || "zh";
      const lang = PR.targetName ? PR.targetName(code) : targetLabel(code);
      return PR.t("这篇原文已经是{lang}，没有翻译", { lang });
    }
    if (r && r.new) {
      if (o && o.read) return PR.t("已导入，后台开始整理原文");
      if (o && o.translate) return PR.t("已导入，后台开始翻译");
      return PR.t("已导入");
    }
    if (r && r.queued) return PR.t("已重新加入准备队列");
    return PR.t("这篇已经在库里了");
  }

  function loadEngineInfo() {
    if (PR.lib && PR.lib.engine) {
      cachedInfo = { engine: PR.lib.engine, engineLabel: PR.lib.engineLabel || "", importAfter: PR.lib.importAfter || PR.importAfter || "none" };
      return Promise.resolve(cachedInfo);
    }
    if (cachedInfo) {
      cachedInfo = Object.assign({}, cachedInfo, { importAfter: PR.importAfter || cachedInfo.importAfter || "none" });
      return Promise.resolve(cachedInfo);
    }
    if (!infoPromise) {
      infoPromise = PR.api("/api/library").then((d) => {
        if (d && d.token && !PR.token) PR.token = d.token;
        const importAfter = (d && d.import_after) || PR.importAfter || "none";
        if (d && d.import_after) PR.importAfter = d.import_after;
        cachedInfo = { engine: (d && d.engine) || "", engineLabel: (d && d.engine_label) || "", importAfter };
        return cachedInfo;
      }).catch(() => {
        infoPromise = null;
        return { engine: "", engineLabel: "", importAfter: PR.importAfter || "none" };
      });
    }
    return infoPromise;
  }
  if (PR.on) PR.on("settings-saved", () => { cachedInfo = null; infoPromise = null; });

  function openPaper(id) {
    const url = "/read/" + encodeURIComponent(id);
    if (PR.openPaperTab) PR.openPaperTab(url);
    else if (PR.navigate) PR.navigate(url);
    else location.href = url;
  }

  function goAdjust(ref) {
    const url = adjustUrl(ref);
    if (PR.navigate) PR.navigate(url);
    else location.href = url;
  }

  function blockedFallbackActions(url) {
    const esc = PR.esc;
    const safe = /^https?:\/\//i.test(url || "") ? url : "";
    const attr = ' data-url="' + esc(safe) + '"';
    const hasDesktop = !!(window.easyreadDesktop && window.easyreadDesktop.yanmoWebLogin);
    return '<button class="btn sm line" type="button" data-yqi-blocked="paste"' + attr + ">" + esc(PR.t("粘贴网页正文")) + "</button>" +
      (hasDesktop ? '<button class="btn sm line" type="button" data-yqi-blocked="login"' + attr + ">" + esc(PR.t("登录后导入")) + "</button>" : "");
  }

  function quickImport(rawRef, opts) {
    const ref = String(rawRef || "").trim();
    if (!ref) return;
    if (activeClose) activeClose(true);
    const o = opts || {};
    const title = String(o.title || "").trim();
    const esc = PR.esc;
    const initialInfo = cachedInfo
      ? Object.assign({}, cachedInfo, { importAfter: (PR.lib && PR.lib.importAfter) || PR.importAfter || cachedInfo.importAfter || "none" })
      : (PR.lib && PR.lib.engine
        ? { engine: PR.lib.engine, engineLabel: PR.lib.engineLabel || "", importAfter: PR.lib.importAfter || PR.importAfter || "none" }
        : { engine: "", engineLabel: "…", importAfter: PR.importAfter || "none" });
    const p = readPref(initialInfo);

    const box = PR.el("div", { class: "dialog-backdrop open yqi-backdrop" },
      '<div class="dialog yqi-dialog" role="dialog" aria-modal="true" aria-labelledby="yqiTitle">' +
      '<h2 id="yqiTitle">' + esc(PR.t("导入到文献库")) + "</h2>" +
      (title ? '<p class="yqi-paper-title">' + esc(title) + "</p>" : "") +
      '<p class="yqi-summary" id="yqiSummary">' + esc(summary(p, initialInfo)) + "</p>" +
      '<div class="yqi-err" id="yqiErr" role="alert" hidden></div>' +
      '<div class="actions">' +
      '<button class="btn" type="button" data-yqi="cancel">' + esc(PR.t("取消")) + "</button>" +
      '<button class="btn line" type="button" data-yqi="adjust">' + esc(PR.t("调整…")) + "</button>" +
      '<button class="btn accent" type="button" data-yqi="go">' + esc(PR.t("导入")) + "</button>" +
      "</div></div>"
    );
    document.body.appendChild(box);

    const dialog = box.querySelector(".dialog");
    const sumEl = dialog.querySelector("#yqiSummary");
    const errEl = dialog.querySelector("#yqiErr");
    const cancelBtn = dialog.querySelector('[data-yqi="cancel"]');
    const adjustBtn = dialog.querySelector('[data-yqi="adjust"]');
    const goBtn = dialog.querySelector('[data-yqi="go"]');
    let busy = false;
    let alive = true;

    function close(force) {
      if (!alive || (busy && !force)) return;
      alive = false;
      if (activeClose === close) activeClose = null;
      document.removeEventListener("keydown", onKey, true);
      box.remove();
    }
    activeClose = close;

    function setBusy(on) {
      busy = on;
      cancelBtn.disabled = on;
      adjustBtn.disabled = on;
      goBtn.disabled = on;
      if (on) goBtn.innerHTML = '<span class="spin"></span> ' + esc(PR.t("正在导入…"));
      else goBtn.textContent = PR.t("导入");
    }

    function showError(e) {
      const msg = (e && e.message) || String(e || "");
      const blocked = !!(e && WEB_BLOCKED.has(e.code));
      if (blocked) {
        const acts = PR.yanmoWeb ? PR.yanmoWeb.blockedActions(ref) : blockedFallbackActions(ref);
        errEl.innerHTML = '<p class="yqi-err-msg">' + esc(msg) + "</p>" + (acts ? '<div class="yqi-err-acts">' + acts + "</div>" : "");
      } else {
        errEl.innerHTML = '<p class="yqi-err-msg">' + esc(PR.t("导入失败：{msg}", { msg })) + "</p>";
      }
      errEl.hidden = false;
    }

    async function go() {
      if (busy || !alive) return;
      errEl.hidden = true;
      errEl.innerHTML = "";
      setBusy(true);
      const info = await loadEngineInfo();
      if (!alive) return;
      const reqOpts = params(readPref(), info);
      try {
        const r = await PR.api("/api/import-url", { method: "POST", body: Object.assign({ ref }, reqOpts) });
        if (!alive) return;
        close(true);
        const action = r && r.id ? { label: PR.t("打开"), fn: () => openPaper(r.id) } : null;
        PR.toast(toastMessage(r, reqOpts), action, 6000);
        if (reqOpts.translate && PR.yanmoTasks) PR.yanmoTasks.refresh();
        if (typeof o.onDone === "function") o.onDone(r);
      } catch (e) {
        if (!alive) return;
        setBusy(false);
        showError(e);
      }
    }

    function onKey(e) {
      if (!alive) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (e.key === "Enter" && !e.isComposing && !busy) {
        const target = e.target;
        const btn = target && target.closest ? target.closest("button, a") : null;
        if (!btn || btn === goBtn) {
          e.preventDefault();
          go();
        }
      }
    }
    document.addEventListener("keydown", onKey, true);

    box.addEventListener("click", (e) => {
      if (!alive || busy) return;
      if (PR.yanmoWeb && PR.yanmoWeb.importClick(e, () => close(), () => params(readPref(), cachedInfo))) return;
      if (e.target === box) return close();
      const fallback = e.target.closest && e.target.closest("[data-yqi-blocked]");
      if (fallback) {
        close();
        goAdjust(ref);
        return;
      }
      const btn = e.target.closest && e.target.closest("[data-yqi]");
      if (!btn || btn.disabled) return;
      const act = btn.dataset.yqi;
      if (act === "cancel") close();
      else if (act === "adjust") { close(); goAdjust(ref); }
      else if (act === "go") go();
    });

    goBtn.focus();
    loadEngineInfo().then((info) => {
      if (alive && sumEl) sumEl.textContent = summary(readPref(), info);
    });
  }

  quickImport.pref = readPref;
  quickImport.normalizePref = normalizePref;
  quickImport.summary = summary;
  quickImport.params = params;
  quickImport.adjustUrl = adjustUrl;
  quickImport.toastMessage = toastMessage;
  PR.yanmoQuickImport = quickImport;
})(window.PR);

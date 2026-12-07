/* 研墨：网页文章（阶段 5）。后端在 easyread/yanmo/web_sources.py、web_x.py、web_import.py。
   - 设置 → 网页文章：用 FxTwitter 导入 X 帖子（默认关）、连同评论一起导入（默认关，要先开 FxTwitter）；
     “发到研墨”书签；桌面版清除登录信息。
     存在本机 yanmo-web.json，保存接在 PR.yanmoSettingsSave 上（Obsidian 页先存）。
   - 导入对话框底下两条路：粘贴网页正文（PR.yanmoWeb.paste）；登录后导入（只在桌面版，开研墨自己的浏览窗口，
     见 electron/yanmo-web-login.cjs）。导入后做什么（翻译、读原文、模型）沿用导入对话框里的选择。
   - 粘贴进来的网页格式只拿去发给后端，不在研墨页面里显示（只显示纯文字），避免粘贴内容里的脚本在这里跑。 */
(function (PR) {
  "use strict";
  const esc = PR.esc;
  const available = () => location.protocol !== "file:" && !(PR.store && PR.store.mode && PR.store.mode !== "server") && !(PR.state && PR.state.demo);
  const desktop = () => (window.easyreadDesktop && window.easyreadDesktop.yanmoWebLogin ? window.easyreadDesktop : null);
  const MAX = 8 * 1024 * 1024;

  function bookmarklet() {
    // 桌面版用 yanmo:// 打开研墨；浏览器版直接开现在这个地址的文献库（换了端口要重拖）
    return desktop()
      ? "javascript:void(location.href='yanmo://import?url='+encodeURIComponent(location.href))"
      : "javascript:void(window.open('" + location.origin + "/?import='+encodeURIComponent(location.href)))";
  }

  function loginLabels() {
    return {
      title: PR.t("登录后导入"), back: PR.t("后退"), forward: PR.t("前进"), reload: PR.t("刷新"), address: PR.t("网址"),
      import: PR.t("导入这一页"), importing: PR.t("正在导入…"), collectingReplies: PR.t("正在收评论（{n} 条）…"), imported: PR.t("已导入《{title}》"), exists: PR.t("这篇已经在库里了"),
      open: PR.t("在研墨里打开"), clear: PR.t("清除登录信息"), cleared: PR.t("已清除登录信息"), failed: PR.t("导入失败：{msg}"),
      confirmClear: PR.t("清除这个窗口里所有网站的登录信息？"), notPage: PR.t("先打开一篇文章再导入。"),
      hint: PR.t("在这里登录网站、打开文章，再点“导入这一页”。登录信息只存在这个窗口里，和你的浏览器分开。"),
      sameLanguage: PR.t("这篇原文已经是{lang}，没有翻译", { lang: "{lang}" }),
      langZh: PR.t("中文"), langEn: PR.t("英语"), langJa: PR.t("日语"), langKo: PR.t("韩语"),
    };
  }

  /* ---------- 设置 → 网页文章 ---------- */
  const T = PR.settingsTabs;
  if (T && PR.$("#settingsDlg") && available()) {
    const S = () => PR.settingsState;
    const dlg = () => PR.$("#settingsDlg");
    const redraw = () => { if (S().tab === "web" && dlg().classList.contains("open")) PR.settingsRender(); };
    const pick = (d) => ({ fxtwitter: d.fxtwitter === true, x_replies: d.x_replies === true });
    async function load(s) {
      if (s.ywLoading) return;
      s.ywLoading = true;
      const cfg = s.cfg;
      try {
        const d = await PR.api("/api/yanmo/web/settings");
        const form = pick(d);
        s.yw = { cfg, form, orig: JSON.stringify(form) };
      } catch (err) { s.yw = { cfg, error: err.message }; }
      finally { s.ywLoading = false; redraw(); }
    }
    T.web = {
      render(s) {
        if (!s.yw || s.yw.cfg !== s.cfg) { load(s); return '<p class="hint">' + esc(PR.t("正在读取…")) + "</p>"; }
        if (s.yw.error) return '<p class="yo-status bad">' + esc(s.yw.error) + "</p>";
        const d = desktop();
        return '<p class="hint yo-intro">' + esc(PR.t("导入网页时，研墨用开源的 trafilatura 认出正文，导航、侧栏、评论不算进段落；公众号文章按公众号的页面取正文、作者和日期。遇到验证页、付费墙、要登录才能看的页面，研墨不会绕过。")) + "</p>" +
          '<h4 class="set-h">' + esc(PR.t("X（Twitter）")) + '</h4><div class="settings-sec">' +
          '<label class="switch-row"><span><b>' + esc(PR.t("用 FxTwitter 导入 X 帖子")) + "</b><small>" +
          esc(PR.t("X 的网页要登录才能看到内容。打开后，导入 X 帖子的链接时，研墨会把这条链接发给 FxTwitter（开源项目 FxEmbed 提供的公开接口 api.fxtwitter.com），取回帖子的文字和图片。作者接着发的整串帖子拼成一篇，X 长文也能导入。")) +
          '</small></span><input type="checkbox" class="switch" data-yw="fxtwitter"' + (s.yw.form.fxtwitter ? " checked" : "") + "></label>" +
          '<label class="switch-row' + (s.yw.form.fxtwitter ? "" : " yw-off") + '" data-yw-row="x_replies"><span><b>' + esc(PR.t("连同评论一起导入")) + "</b><small>" +
          esc(PR.t("要先打开上面的 FxTwitter。导入时再向 FxTwitter 要一次这条帖子的评论（只取第一页）：作者在评论区的回复连同被回复的那条都收进来，别人的评论按点赞收前 20 条，放在正文后面，也能划线、翻译。这个开关只管 FxTwitter；桌面版“登录后导入”X 帖子时总会按 X 显示的顺序收前 20 条评论。")) +
          '</small></span><input type="checkbox" class="switch" data-yw="x_replies"' + (s.yw.form.x_replies ? " checked" : "") + (s.yw.form.fxtwitter ? "" : " disabled") + "></label></div>" +
          '<h4 class="set-h">' + esc(PR.t("一键发到研墨")) + '</h4><div class="settings-sec">' +
          '<p class="hint">' + esc(PR.t("把下面这个按钮拖到浏览器的书签栏。看到想读的文章时点一下这个书签，研墨会打开导入框并填好这篇的链接，你确认后才导入。")) + "</p>" +
          '<p class="yw-bm"><a class="btn line" data-yw-bm href="' + esc(bookmarklet()) + '" title="' + esc(PR.t("拖到书签栏")) + '">' + esc(PR.t("发到研墨")) + "</a>" +
          '<button class="linkish" type="button" data-yw-act="copy-bm">' + esc(PR.t("复制书签地址")) + "</button></p>" +
          '<p class="hint">' + esc(d ? PR.t("这个书签用 yanmo:// 链接打开桌面版研墨，浏览器第一次会问要不要打开。") : PR.t("这个书签指向现在的地址（{origin}）；研墨换了端口，要重新拖一次。", { origin: location.origin })) + "</p></div>" +
          (d ? '<h4 class="set-h">' + esc(PR.t("登录后导入")) + '</h4><div class="settings-sec"><p class="hint">' +
            esc(PR.t("导入对话框里点“登录后导入…”，在研墨自己的浏览窗口里登录网站、打开文章，再点“导入这一页”。登录信息只存在那个窗口里，和你的浏览器分开；研墨不读其他浏览器的 Cookie。")) +
            '</p><p class="yw-bm"><button class="btn line" type="button" data-yw-act="clear">' + esc(PR.t("清除登录信息")) + '</button><span class="hint" data-yw-cleared></span></p></div>' : "");
      },
      sync(s, d) {
        if (!s.yw || !s.yw.form) return;
        const box = d.querySelector('[data-yw="fxtwitter"]'), replies = d.querySelector('[data-yw="x_replies"]');
        if (box) s.yw.form.fxtwitter = box.checked;
        if (replies) {
          s.yw.form.x_replies = replies.checked;
          replies.disabled = !s.yw.form.fxtwitter;  // 评论也走 FxTwitter：它关着时这一项不起作用
          const row = d.querySelector('[data-yw-row="x_replies"]');
          if (row) row.classList.toggle("yw-off", !s.yw.form.fxtwitter);
        }
      },
      async click(e, s) {
        if (e.target.closest("[data-yw-bm]")) { e.preventDefault(); PR.toast(esc(PR.t("把它拖到浏览器的书签栏；在这里点不会有反应。"))); return false; }
        const act = e.target.closest("[data-yw-act]");
        if (!act) return false;
        if (act.dataset.ywAct === "copy-bm") {
          try { await navigator.clipboard.writeText(bookmarklet()); PR.toast(esc(PR.t("已复制。在浏览器里新建书签，把它粘贴到网址那一栏。"))); }
          catch (err) { PR.toast(esc(err.message)); }
        } else if (act.dataset.ywAct === "clear" && desktop()) {
          const ok = await PR.confirm({ title: PR.t("清除登录信息？"), body: PR.t("“登录后导入”窗口里登录过的网站都要重新登录。已经导入的文章不受影响。"), ok: PR.t("清除"), center: true });
          if (!ok) return false;
          await desktop().yanmoWebLoginClear();
          const el = dlg().querySelector("[data-yw-cleared]");
          if (el) el.textContent = PR.t("已清除登录信息");
        }
        return false;
      },
      change(e, s) {
        if (s.yw && s.yw.form) T.web.sync(s, dlg());
        return false;
      },
      dirty(s) {
        return !!(s.yw && s.yw.form && s.yw.cfg === s.cfg && JSON.stringify(s.yw.form) !== s.yw.orig);
      },
    };
    const before = PR.yanmoSettingsSave;  // Obsidian 页的保存（yanmo-obsidian.js 先加载）
    PR.yanmoSettingsSave = async function (s) {
      if (before) await before(s);
      if (!s.yw || !s.yw.form || s.yw.cfg !== s.cfg || JSON.stringify(s.yw.form) === s.yw.orig) return;
      try {
        const d = await PR.api("/api/yanmo/web/settings", { method: "POST", body: s.yw.form });
        s.yw.form = pick(d);
        s.yw.orig = JSON.stringify(s.yw.form);
      } catch (err) {
        if (s.tab !== "web") { s.tab = "web"; PR.settingsRender(); }
        throw err;
      }
    };
  }

  /* ---------- 粘贴网页正文 ---------- */
  function describe(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");  // 不渲染、不跑脚本，只数一数
    return { images: doc.querySelectorAll("img[src]").length, links: doc.querySelectorAll("a[href]").length };
  }

  function pasteDialog(opts) {
    const o = opts || {};
    const box = PR.el("div", { class: "dialog-backdrop open yanmo-web" }, '<div class="dialog" role="dialog" aria-modal="true" aria-label="' + esc(PR.t("粘贴网页正文")) + '"></div>');
    const dialog = box.querySelector(".dialog");
    dialog.innerHTML = "<h2>" + esc(PR.t("粘贴网页正文")) + "</h2>" +
      '<p class="hint">' + esc(PR.t("在浏览器里选中文章正文、复制，再粘贴到下面。带网页格式时保留图片、链接和小标题；只有纯文字时按 Markdown 读。")) + "</p>" +
      '<textarea class="input yw-text" id="ywText" rows="10" placeholder="' + esc(PR.t("在这里粘贴（⌘V / Ctrl+V）")) + '"></textarea>' +
      '<p class="hint yw-state" id="ywState" aria-live="polite"></p>' +
      '<label class="field"><span>' + esc(PR.t("原文链接（可不填）")) + '</span><input class="input" id="ywUrl" placeholder="https://…" spellcheck="false" autocomplete="off" value="' + esc(o.url || "") + '">' +
      '<span class="hint">' + esc(PR.t("填了以后能打开原网页；以后再从这个链接导入，不会重复。")) + "</span></label>" +
      '<label class="field"><span>' + esc(PR.t("标题（可不填）")) + '</span><input class="input" id="ywTitle" placeholder="' + esc(PR.t("不填就用第一行")) + '"></label>' +
      '<div class="actions"><button class="btn" data-yw-x="close">' + esc(PR.t("取消")) + '</button><button class="btn accent" data-yw-x="go" disabled>' + esc(PR.t("导入")) + "</button></div>";
    document.body.appendChild(box);
    const $ = (sel) => dialog.querySelector(sel);
    let html = "", pastedText = null, busy = false, downOnBackdrop = false;
    const close = () => { if (busy) return; document.removeEventListener("keydown", onKey, true); box.remove(); };
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } };
    document.addEventListener("keydown", onKey, true);
    box.addEventListener("pointerdown", (e) => { downOnBackdrop = e.target === box; });
    const state = () => {
      const text = $("#ywText").value;
      if (html && pastedText !== null && text !== pastedText) html = "";  // 粘贴后又改了字：按改过的纯文字导入
      const n = html ? describe(html) : null;
      $("#ywState").textContent = !text.trim() ? "" : n ? PR.t("带网页格式：图片 {images} 张，链接 {links} 个", n) : PR.t("纯文字，按 Markdown 读");
      $("[data-yw-x='go']").disabled = busy || !text.trim();
    };
    $("#ywText").addEventListener("paste", (e) => {
      const rich = e.clipboardData && e.clipboardData.getData("text/html");
      if (rich && rich.length > MAX) { e.preventDefault(); PR.toast(esc(PR.t("内容太大了（超过 8 MB）。"))); return; }
      const whole = !$("#ywText").value.trim() || ($("#ywText").selectionStart === 0 && $("#ywText").selectionEnd === $("#ywText").value.length);
      html = rich && whole ? rich : "";  // 只有整段替换时才用网页格式；往已有文字里插一段，按纯文字算
      setTimeout(() => { pastedText = $("#ywText").value; state(); }, 0);
    });
    $("#ywText").addEventListener("input", state);
    async function go() {
      const text = $("#ywText").value;
      if (!text.trim()) return;
      busy = true;
      PR.$$("button, input, textarea", dialog).forEach((el) => { el.disabled = true; });
      $("[data-yw-x='go']").innerHTML = '<span class="spin"></span> ' + esc(PR.t("正在导入…"));
      try {
        const r = await PR.api("/api/yanmo/web/paste", { method: "POST", body: Object.assign({}, o.options || {}, { html, text, url: $("#ywUrl").value.trim(), title: $("#ywTitle").value.trim() }) });
        busy = false;
        close();
        await done(r, o.options || {});
      } catch (err) {
        busy = false;
        PR.$$("button, input, textarea", dialog).forEach((el) => { el.disabled = false; });
        $("[data-yw-x='go']").textContent = PR.t("导入");
        $("#ywState").textContent = PR.t("导入失败：{msg}", { msg: err.message });
      }
    }
    box.addEventListener("click", (e) => {
      if (e.target === box && downOnBackdrop) return close();
      const b = e.target.closest("[data-yw-x]");
      if (!b || b.disabled) return;
      if (b.dataset.ywX === "close") close();
      else if (b.dataset.ywX === "go") go();
    });
    setTimeout(() => $("#ywText").focus(), 30);
  }

  async function done(r, o) {
    const L = PR.lib;
    if (L && L.load) { await L.load(); L.select && L.select(r.id); }
    const skipped = r.skipped === "same_language"
      ? PR.t("这篇原文已经是{lang}，没有翻译", { lang: PR.targetName ? PR.targetName(r.source_lang || o.target || PR.target) : (r.source_lang || "") })
      : "";
    const msg = skipped || (r.new ? (o.read ? PR.t("已导入，后台开始整理原文") : o.translate ? PR.t("已导入，后台开始翻译") : PR.t("已导入"))
      : r.queued ? PR.t("已重新加入准备队列") : PR.t("这篇已经在库里了"));
    PR.toast(msg, L && L.openReader ? { label: PR.t("打开"), fn: () => L.openReader(r.id) } : null, 6000);
  }

  /* ---------- 登录后导入（桌面版） ---------- */
  async function loginWindow(opts) {
    const d = desktop();
    if (!d) return;
    const o = opts || {};
    const url = /^https?:\/\//i.test(o.url || "") ? o.url : "";
    try { await d.yanmoWebLogin({ url, options: o.options || {}, labels: loginLabels(), lang: PR.lang || "zh" }); }
    catch (err) { PR.toast(esc(err.message)); }
  }

  PR.yanmoWeb = {
    available, bookmarklet, describe,
    paste: pasteDialog,
    login: loginWindow,
    /* 导入对话框底部次要入口（import.js 调用） */
    importLinks() {
      if (!available()) return "";
      return '<button class="linkish" id="ywPasteGo" type="button">' + esc(PR.t("粘贴网页正文")) + "</button>" +
        (desktop() ? '<button class="linkish" id="ywLoginGo" type="button" title="' + esc(PR.t("在研墨自己的浏览窗口里登录网站，再导入正在看的文章")) + '">' + esc(PR.t("登录后导入…")) + "</button>" : "");
    },
    /* 网页抓取被拦时的原位替代按钮（import.js 调用） */
    blockedActions(url) {
      if (!available()) return "";
      const safe = /^https?:\/\//i.test(url || "") ? url : "";
      const attr = ' data-url="' + esc(safe) + '"';
      return '<button class="btn sm line" type="button" data-yw-blocked="paste"' + attr + ">" + esc(PR.t("粘贴网页正文")) + "</button>" +
        (desktop() ? '<button class="btn sm line" type="button" data-yw-blocked="login"' + attr + ">" + esc(PR.t("登录后导入")) + "</button>" : "");
    },
    /* import.js 的点击处理先问这里；是底部入口或被拦提示按钮就关掉导入框再开 */
    importClick(e, close, options) {
      const blocked = e.target.closest("[data-yw-blocked]");
      const paste = e.target.closest("#ywPasteGo") || (blocked && blocked.dataset.ywBlocked === "paste");
      const login = e.target.closest("#ywLoginGo") || (blocked && blocked.dataset.ywBlocked === "login");
      if (!paste && !login) return false;
      const ref = (blocked && blocked.dataset.url) || (PR.$("#arxivRef") && PR.$("#arxivRef").value.trim()) || "";
      const o = { url: /^https?:\/\//i.test(ref) ? ref : "", options: typeof options === "function" ? options() : options };
      close();
      (paste ? pasteDialog : loginWindow)(o);
      return true;
    },
  };
})(window.PR);

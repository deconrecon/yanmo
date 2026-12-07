/* 研墨：整篇改译成别的语言。入口在文献库“更多”菜单和阅读页目录栏的“说明”里。
   比如繁体译好了想要简体：选一种语言，全部页重新翻译；服务端（langs.switch）先把论文记的译文语言改掉，
   旧语言的术语表清掉，之后问 AI、单段重译也都按新语言。要消耗模型额度，和整篇翻译一次差不多。
   你改过的段落保留你写的版本（标“译者稿有更新”），划在译文上的划线可能对不上新译文，笔记和划线本身都保留。
   简体、繁体互换时默认“直接转换”（服务端 zhconv，OpenCC），几秒做完、不调模型；阅读页转完整页重载。
   默认只换字形；换用语是可选的，OpenCC 的词表会改错术语（范式↔正規化），所以不默认勾。 */
(function (PR) {
  "use strict";
  const NEXT = { zh: "zh-Hant", "zh-Hant": "zh" };  // 默认选中：简繁互换，其他语言换成简体
  const ZH = ["zh", "zh-Hant"];
  const AFTER = "yanmo-retarget-toast";  // 阅读页转完重载，提示放到重载以后

  try {
    const msg = sessionStorage.getItem(AFTER);
    if (msg) { sessionStorage.removeItem(AFTER); setTimeout(() => PR.toast(PR.esc(msg)), 800); }
  } catch (e) { /* 存储不可用就不提示 */ }
  PR.yanmoToastAfterReload = (msg) => { try { sessionStorage.setItem(AFTER, msg); } catch (e) { /* 同上 */ } };

  /* 论文现在的译文语言：记了的用记的，没记但有中文标题的旧论文是简体，没译过返回空 */
  /* 研墨：导入时测出的原文语言（meta.source_lang）和译文语言相同，比如中文文章、译文中文（简繁算同一种） */
  PR.yanmoSameLanguage = (meta) => {
    const src = String((meta && meta.source_lang) || "").toLowerCase().split("-")[0];
    if (!src) return false;
    return src === String(PR.canonTarget((meta && meta.target) || PR.target) || "").toLowerCase().split("-")[0];
  };
  PR.yanmoPaperTarget = (meta) => {
    meta = meta || {};
    return meta.target ? PR.canonTarget(meta.target) : meta.title_zh ? "zh" : "";
  };
  const nameOf = (code) => (PR.TARGETS.find(([k]) => k === code) || [code, code])[1];

  /* 研墨：整篇改译模型重译接口（服务端 langs.switch），供“翻译成其他语言”与“全部重新翻译”共用 */
  function retargetTranslate(id, pages, target, extra) {
    return PR.api("/api/p/" + id + "/translate", {
      method: "POST",
      body: { pages: "1-" + pages, target, translation_extra: String(extra || "").trim() },
    });
  }

  /* info：{id, pages: 总页数, target: 现在的译文语言}。开始重译返回新语言，直接转换完返回 {converted: 新语言, message}，取消返回空 */
  PR.yanmoRetarget = function (info) {
    const now = PR.canonTarget(info.target) || "zh";
    const choices = PR.TARGETS.filter(([k]) => k !== now);
    const pick = NEXT[now] || "zh";
    return new Promise((resolve) => {
      const canConvert = ZH.includes(now);
      const phrases = now === "zh" ? PR.t("连用语一起换成台湾用法（软件→軟體、数据→資料）") : PR.t("连用语一起换成大陆用法（軟體→软件、資料→数据）");
      const risk = now === "zh" ? PR.t("不勾只换字形，用词照旧，不会改错意思。勾上会顺带换用语，但词表不看上下文，可能改错术语，比如“范式”变“正規化”、“参数”变“引數”。")
        : PR.t("不勾只换字形，用词照旧，不会改错意思。勾上会顺带换用语，但词表不看上下文，可能改错术语，比如“正規化”变“范式”、“向量”变“矢量”。");
      const mode = (value, title, note, on) => '<label class="yr-mode"><input type="radio" name="yrMode" value="' + value + '"' + (on ? " checked" : "") + "><span><b>" +
        PR.esc(title) + "</b><small>" + PR.esc(note) + "</small></span></label>";
      const box = PR.el("div", { class: "dialog-backdrop open translation-dialog yanmo-retarget" },
        '<div class="dialog" role="dialog" aria-modal="true" aria-label="' + PR.esc(PR.t("翻译成其他语言")) + '"><h2>' + PR.esc(PR.t("翻译成其他语言")) + "</h2>" +
        '<p class="hint">' + PR.esc(PR.t("现在的译文是{lang}。", { lang: nameOf(now) })) + "</p>" +
        '<label class="yr-row"><span>' + PR.esc(PR.t("译成")) + '</span><select class="input" data-yr-target>' +
        choices.map(([k, v]) => '<option value="' + k + '"' + (k === pick ? " selected" : "") + ">" + PR.esc(v) + "</option>").join("") + "</select></label>" +
        (canConvert ? '<div class="yr-modes" role="radiogroup" aria-label="' + PR.esc(PR.t("方式")) + '" data-yr-modes>' +
          mode("convert", PR.t("直接转换"), PR.t("几秒做完，不调模型、不花额度"), true) +
          mode("translate", PR.t("用模型重新翻译"), PR.t("要消耗模型额度，和整篇翻译一次差不多"), false) + "</div>" : "") +
        '<div data-yr-convert><label class="yr-check"><input type="checkbox" data-yr-phrases>' + PR.esc(phrases) + "</label>" +
        '<ul class="hint yr-notes"><li>' + PR.esc(risk) + "</li>" +
        "<li>" + PR.esc(PR.t("一并转换你改过的段落、划线和笔记挂的原话、页边讨论、AI 剖析和智能划线；你写的笔记正文不动。")) + "</li>" +
        "<li>" + PR.esc(PR.t("嵌着译文的图片转不了，会改回显示原图和文字译文。")) + "</li>" +
        "<li>" + PR.esc(PR.t("转换前的文件备份在论文目录的 history 文件夹里。")) + "</li></ul></div>" +
        '<div data-yr-translate><p class="hint">' + PR.esc(PR.t("全部 {n} 页重新翻译，消耗的模型额度和整篇翻译一次差不多。", { n: info.pages || "?" })) + "</p>" +
        '<ul class="hint yr-notes"><li>' + PR.esc(PR.t("你改过的段落保留你写的版本，旁边会标“译者稿有更新”，点开可以换成新译文。")) + "</li>" +
        "<li>" + PR.esc(PR.t("划在译文上的划线可能对不上新译文；笔记和划线本身都保留。")) + "</li>" +
        "<li>" + PR.esc(PR.t("术语表按新语言重新生成。")) + "</li></ul>" +
        PR.translationExtraHtml() + "</div>" +
        '<p class="hint yr-restore" data-yr-restore hidden></p>' +
        '<div class="actions"><button class="btn" data-yr-cancel>' + PR.esc(PR.t("取消")) + '</button><button class="btn accent" data-yr-go>' + PR.esc(PR.t("开始翻译")) + "</button></div></div>");
      document.body.appendChild(box);
      const $ = (sel) => box.querySelector(sel);
      const converting = () => canConvert && ZH.includes($("[data-yr-target]").value) && ($('input[name="yrMode"]:checked') || {}).value === "convert";
      const update = () => {
        const conv = converting();
        if ($("[data-yr-modes]")) $("[data-yr-modes]").hidden = !ZH.includes($("[data-yr-target]").value);
        $("[data-yr-convert]").hidden = !conv;
        $("[data-yr-translate]").hidden = conv;
        $("[data-yr-go]").textContent = conv ? PR.t("开始转换") : PR.t("开始翻译");
      };
      box.addEventListener("change", update);
      update();
      let busy = false, confirming = false, closed = false, downOnBackdrop = false, backup = null;
      const setDisabled = (on) => box.querySelectorAll("button, select, textarea, input").forEach((el) => { el.disabled = on; });
      const close = (value) => { if (busy || confirming || closed) return; closed = true; document.removeEventListener("keydown", onKey, true); box.remove(); resolve(value); };
      const onKey = (e) => { if (e.key === "Escape" && !confirming) { e.preventDefault(); e.stopPropagation(); close(""); } };
      document.addEventListener("keydown", onKey, true);
      if (canConvert && info.id) {
        PR.api("/api/p/" + info.id + "/yanmo-convert").then((d) => {
          if (closed || !d || !d.backup || !d.backup.name) return;
          backup = d.backup;
          const row = $("[data-yr-restore]");
          row.innerHTML = '<span>' + PR.esc(PR.t("上次从{from}转成了{to}（{at}）", { from: nameOf(backup.from), to: nameOf(backup.to), at: backup.at || "" })) +
            '</span> · <button type="button" class="linkish" data-yr-do-restore>' + PR.esc(PR.t("还原到转换前")) + "</button>";
          row.hidden = false;
          const btn = row.querySelector("[data-yr-do-restore]");
          if (btn && busy) btn.disabled = true;
        }).catch(() => { /* 取数失败不显示还原入口，不影响转换和重译 */ });
      }
      box.addEventListener("pointerdown", (e) => { downOnBackdrop = e.target === box; });
      box.addEventListener("click", async (e) => {
        if ((e.target === box && downOnBackdrop) || e.target.closest("[data-yr-cancel]")) return close("");
        if (e.target.closest("[data-yr-do-restore]")) {
          if (busy || confirming || !backup) return;
          let body = PR.t("恢复成转换前的{from}译文。转换前的文件已备份，还原前也会再备份一次。", { from: nameOf(backup.from) });
          if (backup.later_edits) body += (PR.lang === "en" ? " " : "") + PR.t("转换之后加的划线、笔记、手写会一起退回转换前的样子。");
          confirming = true;
          let ok = false;
          try {
            ok = await PR.confirm({ title: PR.t("还原到转换前？"), body, ok: PR.t("还原") });
          } finally {
            confirming = false;
          }
          if (!ok || closed) return;
          busy = true;
          setDisabled(true);
          try {
            const r = await PR.api("/api/p/" + info.id + "/yanmo-convert/restore", { method: "POST", body: { backup: backup.name } });
            const target = (r && r.target) || backup.from;
            const message = PR.t("已还原成{lang}", { lang: nameOf(target) });
            busy = false;
            close({ converted: target, message });
            PR.toast(PR.esc(message));
          } catch (err) {
            busy = false;
            setDisabled(false);
            PR.toast(PR.esc(err.message));
          }
          return;
        }
        if (!e.target.closest("[data-yr-go]") || busy || confirming) return;
        const target = $("[data-yr-target]").value;
        const extra = ($("[data-translation-extra]") || {}).value || "";
        const conv = converting();
        busy = true;
        setDisabled(true);
        try {
          if (conv) {
            const r = await PR.api("/api/p/" + info.id + "/yanmo-convert", { method: "POST", body: { target, phrases: $("[data-yr-phrases]").checked } });
            const message = PR.t("已转成{lang}，共 {n} 块译文", { lang: nameOf(target), n: (r.count || {}).blocks || 0 });
            busy = false;
            close({ converted: target, message });
            PR.toast(PR.esc(message));
            return;
          }
          await retargetTranslate(info.id, info.pages, target, extra);
          busy = false;
          close(target);
          PR.toast(PR.t("已开始翻译成{lang}，译好的页就地替换", { lang: nameOf(target) }));
        } catch (err) {
          busy = false;
          setDisabled(false);
          PR.toast(PR.esc(err.message));
        }
      });
      box.querySelector("[data-yr-target]").focus();
    });
  };
  PR.yanmoRetarget.translate = retargetTranslate;
})(window.PR);

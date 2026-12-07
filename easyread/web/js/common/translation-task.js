/* Shared, transient translation input; never store task instructions in preferences. */
(function (PR) {
  "use strict";
  PR.translationExtraHtml = () => '<details class="translation-extra"><summary>' + PR.t("本次补充要求（选填）") + '</summary><textarea class="input" data-translation-extra rows="3" maxlength="4000" aria-label="' + PR.t("本次补充要求（选填）") + '" placeholder="' + PR.t("例如：这篇论文中的 agent 保留英文") + '"></textarea><p class="hint">' + PR.t("仅用于本次翻译；长期规则可在设置中编辑翻译提示词") + '</p></details>';

  // 研墨：解析默认译文语言、论文当前语言与显示名（区分简繁）
  function canonTarget(code) {
    return (PR.canonTarget ? PR.canonTarget(code) : code) || "";
  }
  function defaultTarget() {
    const c = canonTarget(PR.target || "zh");
    return (PR.TARGETS || []).some(([k]) => k === c) ? c : "zh";
  }
  function targetLabel(code) {
    const c = canonTarget(code) || defaultTarget();
    const hit = (PR.TARGETS || []).find(([k]) => k === c);
    return hit ? hit[1] : (PR.targetName ? PR.targetName(c) : c);
  }
  function paperMetaOf(id, options) {
    if (options && options.paper) return options.paper;
    if (PR.lib && typeof PR.lib.byId === "function") {
      const it = PR.lib.byId(id);
      if (it) return it;
    }
    if (PR.state && PR.state.paper && PR.state.paper.meta && (!PR.pid || PR.pid === id)) {
      return PR.state.paper.meta;
    }
    return null;
  }

  // 研墨：已经有译好的页时才说“和已译的页一致”（文献库条目是页数，阅读页是页号列表）
  function hasTranslated(id, paper) {
    const count = (v) => Array.isArray(v) ? v.length : (+v || 0);
    if (paper && paper.done_pages != null) return count(paper.done_pages) > count(paper.en_pages);
    const tl = PR.state && PR.state.paper && (!PR.pid || PR.pid === id) ? PR.state.paper.translation || {} : {};
    return count(tl.done_pages) > count(tl.en_pages);
  }

  PR.translationDialog = function (options = {}) {
    return new Promise(resolve => {
      const editor = options.editor;
      // 研墨：全部重新翻译允许选择目标语言；其他翻译确认框展示只读语言提示
      const picker = !editor && options.targetPicker ? options.targetPicker : null;
      let targetHtml = '';
      if (picker) {
        const targets = PR.TARGETS || [["zh", PR.t("简体中文")]];
        const selVal = targets.some(([k]) => k === picker.value) ? picker.value : targets[0][0];
        targetHtml = '<label class="yr-row"><span>' + PR.esc(PR.t("译成")) + '</span><select class="input" data-translation-target>' +
          targets.map(([k, v]) => '<option value="' + PR.esc(k) + '"' + (k === selVal ? ' selected' : '') + '>' + PR.esc(v) + '</option>').join('') +
          '</select></label>' +
          (picker.current && picker.current !== selVal
            ? '<p class="hint yr-target-hint" data-translation-target-hint>' + PR.esc(PR.t("现在的译文是{lang}", { lang: targetLabel(picker.current) })) + '</p>'
            : '');
      } else if (!editor && options.targetNote) {
        targetHtml = '<p class="hint" data-translation-target-note>' + PR.esc(options.targetNote) + '</p>';
      }
      const backdrop = PR.el('div', {class:'dialog-backdrop open translation-dialog'},
        '<div class="dialog" role="dialog" aria-modal="true" aria-label="' + PR.esc(options.title || PR.t("开始翻译")) + '"><h2>' + PR.esc(options.title || PR.t("开始翻译")) + '</h2>' +
        (options.body ? '<p class="hint">' + PR.esc(options.body) + '</p>' : '') +
        targetHtml +
        (editor ? '<textarea class="input translation-prompt-editor" data-translation-extra maxlength="12000" rows="10" aria-label="' + PR.t("翻译提示词") + '"></textarea>' : PR.translationExtraHtml()) +
        '<div class="actions">' + (editor ? '<button class="btn line" data-translation-reset>' + PR.t("恢复默认") + '</button><span class="grow"></span>' : '') +
        // 研墨：主按钮统一用 accent
        '<button class="btn" data-translation-cancel>' + PR.t("取消") + '</button><button class="btn accent" data-translation-go>' + PR.esc(options.ok || PR.t("开始翻译")) + '</button></div></div>');
      document.body.appendChild(backdrop);
      const input = backdrop.querySelector('textarea'), go = backdrop.querySelector('[data-translation-go]'), targetSel = backdrop.querySelector('[data-translation-target]');
      input.value = options.value || '';
      if (!editor && input.value) backdrop.querySelector('details').open = true;
      let saving = false, downOnBackdrop = false;
      const close = value => { if (saving) return; document.removeEventListener('keydown', onKey, true); backdrop.remove(); resolve(value); };
      const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); } };
      document.addEventListener('keydown', onKey, true);
      backdrop.addEventListener('pointerdown', e => { downOnBackdrop = e.target === backdrop; });
      backdrop.addEventListener('click', async e => {
        if ((e.target === backdrop && downOnBackdrop) || e.target.closest('[data-translation-cancel]')) return close(null);
        if (e.target.closest('[data-translation-reset]')) { input.value = options.defaultValue; input.focus(); return; }
        if (!e.target.closest('[data-translation-go]') || saving) return;
        const value = input.value.trim();
        if (editor && !value) { input.focus(); return PR.toast(PR.t("翻译提示词不能为空，最多 12000 字")); }
        saving = true;
        backdrop.querySelectorAll('button, textarea, select').forEach(el => { el.disabled = true; });
        try {
          if (options.save) await options.save(value);
          saving = false;
          close(picker ? { extra: value, target: targetSel ? targetSel.value : picker.value } : value);
        } catch (err) {
          saving = false;
          backdrop.querySelectorAll('button, textarea, select').forEach(el => { el.disabled = false; });
          PR.toast(err.message);
        }
      });
      (editor ? input : go).focus();
    });
  };

  PR.startTranslation = async function (id, body = {}, options = {}) {
    const paper = paperMetaOf(id, options);
    const def = defaultTarget();
    // 研墨：全部重新翻译时可选语言，选了不同语言走改译接口；其余翻译确认框标明当前论文的译文语言
    if (options.pickTarget) {
      const current = PR.yanmoPaperTarget ? PR.yanmoPaperTarget(paper) : canonTarget(paper && paper.target);
      const picked = await PR.translationDialog({ ...options, targetPicker: { value: def, current } });
      if (picked === null) return false;
      const needSwitch = current ? picked.target !== current : picked.target !== def;
      if (needSwitch) {
        const pageCount = (paper && (Array.isArray(paper.pages) ? paper.pages.length : (paper.pages || paper.page_count))) || String(body.pages || '').replace(/^1-/, '');
        if (PR.yanmoRetarget && typeof PR.yanmoRetarget.translate === 'function') {
          await PR.yanmoRetarget.translate(id, pageCount, picked.target, picked.extra);
        } else {
          await PR.api('/api/p/' + id + '/translate', { method: 'POST', body: { ...body, target: picked.target, translation_extra: picked.extra } });
        }
      } else {
        await PR.api('/api/p/' + id + '/translate', { method: 'POST', body: { ...body, translation_extra: picked.extra } });
      }
      return true;
    }
    const lang = canonTarget(paper && paper.target) || def;
    const note = hasTranslated(id, paper) ? PR.t("译成：{lang}（和已译的页一致）", { lang: targetLabel(lang) }) : PR.t("译成：{lang}", { lang: targetLabel(lang) });
    const dialogOpts = options.targetNote ? options : { ...options, targetNote: note };
    const extra = await PR.translationDialog(dialogOpts);
    if (extra === null) return false;
    await PR.api('/api/p/' + id + '/translate', {method:'POST', body:{...body, translation_extra:extra}});
    return true;
  };

  PR.editTranslationPrompt = function () {
    const cfg = PR.settingsState.cfg;
    return PR.translationDialog({editor:true, title:PR.t("翻译提示词"), ok:PR.t("保存"),
      body:PR.t("论文译成：{lang}", {lang:PR.targetName(cfg.target || PR.target)}) + '\n' + PR.t("默认提示词跟随界面语言；自行编辑的内容保留原文。格式、公式和逐句对齐由程序保留"),
      value:cfg.translation_prompt_effective, defaultValue:cfg.translation_prompt_default,
      save:async value => {
        await PR.saveModelSettings();
        const result = await PR.api('/api/config', {method:'POST', body:{translation_prompt:value === cfg.translation_prompt_default ? null : value, translation_instructions:''}});
        Object.assign(cfg, {translation_prompt:result.config.translation_prompt, translation_prompt_effective:result.config.translation_prompt_effective, translation_instructions:''});
        PR.toast(PR.t("已保存"));
      }});
  };
})(window.PR);

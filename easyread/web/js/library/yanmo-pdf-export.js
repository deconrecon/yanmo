/* 研墨：生成中文 PDF 对话框（从导入框挪到单篇“导出”菜单与批量操作）。
   调用 PR.pdfExport.start(id, "", dir) 发起后台生成；结果展示仍沿用详情栏 #pdfExportResult。 */
(function (PR) {
  "use strict";
  const DIR_KEY = "easyread-pdf-output-dir";
  let activeClose = null;

  function resolveItems(rawItems) {
    const L = PR.lib;
    const list = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];
    const seen = new Set();
    const out = [];
    for (const entry of list) {
      const item = typeof entry === "string" ? (L && L.byId ? L.byId(entry) : { id: entry }) : entry;
      if (!item || !item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
    return out;
  }

  function open(rawItems) {
    const items = resolveItems(rawItems);
    if (!items.length) return;
    const pdfs = items.filter((i) => i.source_type !== "web");
    const skipped = items.length - pdfs.length;
    if (!pdfs.length) {
      PR.toast(PR.t("选中的都是网页文章，不能生成中文 PDF"));
      return;
    }
    if (activeClose) activeClose(true);

    const esc = PR.esc;
    const isBatch = items.length > 1;
    let dir = String(PR.ls.get(DIR_KEY, "") || "").trim();
    const batchLine = isBatch
      ? (skipped
          ? PR.t("共 {n} 篇。另有 {m} 篇网页文章不能生成，已跳过。", { n: pdfs.length, m: skipped })
          : PR.t("共 {n} 篇", { n: pdfs.length }))
      : "";

    const box = PR.el("div", { class: "dialog-backdrop open yanmo-pdf-export" },
      '<div class="dialog ype-dialog" role="dialog" aria-modal="true" aria-labelledby="ypeTitle">' +
      '<h2 id="ypeTitle">' + esc(PR.t("生成中文 PDF")) + "</h2>" +
      '<p class="ype-body">' + esc(PR.t("保留原排版，另存为 原文件名-zh.pdf。会额外消耗翻译额度。")) + "</p>" +
      (batchLine ? '<p class="ype-batch">' + esc(batchLine) + "</p>" : "") +
      '<div class="pdf-output-row ype-output"><label for="ypeDir">' + esc(PR.t("输出目录")) + "</label>" +
      '<input class="input" id="ypeDir" readonly placeholder="' + esc(PR.t("请选择输出目录")) + '" value="' + esc(dir) + '" title="' + esc(dir) + '">' +
      '<button class="btn sm line" type="button" data-ype="pick">' + esc(PR.t("选择文件夹")) + "</button></div>" +
      '<div class="actions">' +
      '<button class="btn" type="button" data-ype="cancel">' + esc(PR.t("取消")) + "</button>" +
      '<button class="btn accent" type="button" data-ype="start"' + (dir ? "" : " disabled") + ">" + esc(PR.t("开始")) + "</button>" +
      "</div></div>"
    );
    document.body.appendChild(box);

    const dialog = box.querySelector(".dialog");
    const dirInput = dialog.querySelector("#ypeDir");
    const pickBtn = dialog.querySelector('[data-ype="pick"]');
    const cancelBtn = dialog.querySelector('[data-ype="cancel"]');
    const startBtn = dialog.querySelector('[data-ype="start"]');
    startBtn.disabled = !dir;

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

    async function chooseDirectory() {
      if (!alive || busy || pickBtn.disabled) return;
      pickBtn.disabled = true;
      try {
        const picked = await PR.pickFolder({ title: PR.t("选择中文 PDF 的输出目录") });
        if (!picked || !alive) return;
        dir = String(picked).trim();
        dirInput.value = dir;
        dirInput.title = dir;
        PR.ls.set(DIR_KEY, dir);
        startBtn.disabled = !dir;
        if (dir) startBtn.focus();
      } catch (error) {
        PR.toast(esc(error && error.message ? error.message : String(error)));
      } finally {
        if (alive) pickBtn.disabled = false;
      }
    }

    async function start() {
      if (!alive || busy || !dir) return;
      busy = true;
      pickBtn.disabled = true;
      cancelBtn.disabled = true;
      startBtn.disabled = true;
      try {
        for (const p of pdfs) {
          await PR.pdfExport.start(p.id, "", dir);
        }
      } catch (error) {
        busy = false;
        if (alive) {
          pickBtn.disabled = false;
          cancelBtn.disabled = false;
          startBtn.disabled = !dir;
        }
        PR.toast(esc(error && error.message ? error.message : String(error)));
        return;
      }
      close(true);
      PR.toast(pdfs.length > 1
        ? PR.t("已开始生成 {n} 篇中文 PDF", { n: pdfs.length })
        : PR.t("已开始生成中文 PDF"));
      if (pdfs.length === 1 && PR.lib && PR.lib.selected === pdfs[0].id) {
        PR.pdfExport.show(pdfs[0].id, true);
      }
    }

    function onKey(e) {
      if (!alive) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (e.key === "Enter" && !e.isComposing && !busy && dir) {
        const target = e.target;
        const btn = target && target.closest ? target.closest("button, a") : null;
        if (!btn || btn === startBtn) {
          e.preventDefault();
          start();
        }
      }
    }
    document.addEventListener("keydown", onKey, true);

    box.addEventListener("click", (e) => {
      if (!alive || busy) return;
      if (e.target === box) return close();
      const btn = e.target.closest && e.target.closest("[data-ype]");
      if (!btn || btn.disabled) return;
      const act = btn.dataset.ype;
      if (act === "pick") chooseDirectory();
      else if (act === "cancel") close();
      else if (act === "start") start();
    });

    if (dir) startBtn.focus();
    else pickBtn.focus();
  }

  PR.yanmoPdfExport = { open };
})(window.PR);

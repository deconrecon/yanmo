/* 顶栏的问号：最上面是版本信息（update.js 画，PR.updatePanel），下面是几条常见问题，
   答案直接写在这里，要动手的地方（看日志、打开文献库）就在答案里放按钮。按 ? 也能打开。 */
(function (PR) {
  "use strict";
  // 研墨：去掉指向上游仓库的反馈链接，补充研墨常用功能的 FAQ
  const dlg = PR.$("#textDlg");
  const btn = PR.$("#helpBtn");
  btn.innerHTML = PR.icon("question") + '<span class="help-dot"></span>';
  btn.title = PR.t("帮助与关于");
  btn.onclick = () => PR.openHelp();

  const act = (name, label) => ' <button class="linkish" data-help-do="' + name + '">' + label + "</button>";
  const faq = () => [
    [PR.t("翻译到一半失败了怎么办？"), PR.t("在文献库里点这篇，右侧“翻译”一栏写着失败的原因和页码，点“重试”就行，已经译好的页不会重译。额度用完了就等额度恢复，或者在“设置 → 模型”里临时换一个模型。") +
      act("log", PR.t("看运行日志"))],
    [PR.t("怎么更新？论文和笔记会丢吗？"), PR.t("研墨是自用 Mac 版本，不自动检查更新；重新打包安装或拉取新代码覆盖即可。论文、笔记和设置存在文献库文件夹里，不会受影响。")],
    [PR.t("论文和笔记存在哪？怎么备份、换电脑？"), PR.t("都在文献库文件夹里，每篇论文一个文件夹，复制整个文件夹就是备份。想在几台电脑上接着读，在“设置 → 云文献库”里把它迁到网盘的同步文件夹。") +
      act("library", PR.t("打开文献库文件夹"))],
    [PR.t("能发给没装研墨的人看吗？"), PR.t("能。在文献库里右键论文，选“导出离线 HTML”，得到一个网页文件，对方用浏览器打开就能看译文、原页、你的划线和笔记。")],
    [PR.t("用 Claude Code 翻译要挂梯子吗？"), PR.t("和你平时在终端里用 claude 一样：平时要，这里也要。不想折腾就在“设置 → 模型”里加智谱、硅基流动、DeepSeek 这类国内能直连的 API，或者本机 Ollama。")],
    [PR.t("科研看板在哪？能做什么？"), PR.t("点文献库顶栏 logo 旁边的“科研看板”。里面有阅读看板（拖动卡片改阅读状态）、查找论文与候选清单、按主题生成阅读路径，以及选 2–5 篇做跨论文比较。")],
    [PR.t("AI 剖析和智能划线在哪？"), PR.t("打开论文后点阅读页顶栏的“剖析”。同一面板里可以生成深度剖析、AI 思维导图和智能划线；智能划线会先在正文里预览，由你逐条或按类别决定是否保留。")],
    [PR.t("怎么让某些论文只用本地模型？"), PR.t("先在“设置 → 模型”里添加 Ollama、LM Studio 或自建接口并勾选“本地模型”，再在文献库里给分类或单篇论文打开“仅用本地模型”。开启后，这些论文的内容只发给本地模型，没有可用本地模型时会报错而不会发到云端。")],
    [PR.t("怎么把笔记导出到 Obsidian？"), PR.t("先在“设置 → Obsidian”里填好 Vault 位置，之后在文献库右键“导出”、阅读页“导出笔记”或科研看板的比较结果里点“导出到 Obsidian…”。再次导出只会更新研墨标记内的内容，你在外面写的字和改过的属性都会保留。")],
    [PR.t("能导入网页或博客文章吗？"), PR.t("能。在导入框里粘贴文章链接即可，研墨会自动提取正文、图片和链接；要登录才能看的文章可点“粘贴网页正文”或桌面版的“登录后导入…”。X 帖子可在“设置 → 网页文章”里按需开启 FxTwitter 导入。")],
  ];

  PR.openHelp = function () {
    dlg.querySelector(".dialog").innerHTML =
      '<div class="help-head">' + PR.logo("hero sm") + '<div><h2>' + PR.t("研墨") + '</h2><div class="hint">' + PR.t("本地运行，论文和笔记只存在你的电脑上") + "</div></div></div>" +
      (PR.updatePanel ? PR.updatePanel() : "") +
      '<h4 class="help-h">' + PR.t("常见问题") + '</h4><div class="help-faq">' +
      faq().map(([q, a]) => "<details><summary>" + q + "</summary><p>" + a + "</p></details>").join("") + "</div>" +
      '<div class="actions"><button class="btn" data-close>' + PR.t("关闭") + "</button></div>";
    dlg.classList.add("open");
  };

  dlg.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-help-do]");
    if (!b) return;
    e.preventDefault();
    try {
      if (b.dataset.helpDo === "library") return void await PR.api("/api/library/reveal", { method: "POST", body: {} });
      const r = await PR.api("/api/log");  // 和设置底部的“运行日志”一样
      PR.showText(PR.t("运行日志"), r.text + "\n\n" + PR.t("（完整日志：{path}）", { path: r.path }));
    } catch (err) { PR.toast(PR.esc(err.message)); }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "?" || e.target.closest("input, textarea, select, [contenteditable]") || PR.$(".dialog-backdrop.open")) return;
    e.preventDefault();
    PR.openHelp();
  });
})(window.PR);

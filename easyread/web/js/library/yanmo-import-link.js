/* 研墨：/?import=<arXiv 编号、DOI、链接或标题> 打开文献库时，直接弹出导入框并填好（科研看板的“导入”按钮用）。
   等文献库加载完（导入框要用到模型设置）再弹；弹完把地址栏里的参数去掉，刷新页面不会再弹。 */
(function (PR) {
  "use strict";
  const url = new URL(location.href);
  if (!url.searchParams.has("import")) return;
  const ref = (url.searchParams.get("import") || "").trim().slice(0, 2000);
  url.searchParams.delete("import");
  history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  let tries = 0;
  (function wait() {
    const L = PR.lib || {};
    if (L.loadStatus === "ready" || L.loadStatus === "error" || ++tries > 100) return PR.openImport?.(ref || undefined);
    setTimeout(wait, 100);
  })();
})(window.PR);

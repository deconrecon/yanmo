/* 研墨：阅读页侧栏的“AI 剖析”面板（阶段 4a 深度剖析）。
   选模型、可写一句关注点，点开始后后台让模型按审稿人的眼光写报告；做的时候可以接着读，顶栏“任务”按钮也看得到、能取消。
   报告用 Markdown 显示（公式用 KaTeX），可以复制、重新剖析、删除。地址带 ?panel=analysis 时（任务按钮“查看”）打开时直接展开这个面板。
   数据来自 /api/p/<id>/yanmo-analysis（easyread/yanmo/analysis.py）。 */
(function (PR) {
  "use strict";
  const esc = PR.esc;
  const A = { data: null, loading: false, node: null, again: false, timer: 0, sig: "", wasRunning: false, error: "", loadedAt: 0 };
  const MODEL_KEY = "yanmo-analysis-model";
  const api = (p, body) => PR.api("/api/p/" + encodeURIComponent(PR.pid) + "/yanmo-analysis" + (p || ""), body ? { method: "POST", body } : undefined);

  function elapsed(iso) {
    const s = (Date.now() - new Date(iso)) / 1000;
    if (!iso || isNaN(s)) return "";
    return s < 60 ? PR.t("刚开始") : PR.t("已 {n} 分钟", { n: Math.floor(s / 60) });
  }

  function savedModel(models) {
    let id = "";
    try { id = localStorage.getItem(MODEL_KEY) || ""; } catch (e) { id = ""; }
    const ok = (x) => x && models.some((m) => m.id === x && m.ready !== false);
    return ok(A.data.local_only ? "" : id) ? id : ok(A.data.default) ? A.data.default : ((models.find((m) => m.ready !== false) || {}).id || "");
  }

  function formHtml() {
    const models = A.data.models || [];
    const pick = savedModel(models);
    const opts = models.map((m) => '<option value="' + esc(m.id) + '"' + (m.id === pick ? " selected" : "") + (m.ready === false ? " disabled" : "") + ">" +
      esc(m.label + (m.source ? " · " + m.source : "")) + "</option>").join("");
    const run = A.data.deep_run || {};
    return '<form class="ya-form" id="yaForm">' +
      '<p class="ya-intro">' + esc(PR.t("按审稿人的眼光看这篇论文：核心主张和证据对不对得上、消融实验、关键公式（带一个手算的小例子）、实验条件和基线公不公平、局限和可能失效的情况。")) + "</p>" +
      '<label class="ya-field"><span>' + esc(PR.t("关注点（可不填）")) + '</span><input id="yaFocus" maxlength="300" value="' + esc(A.again ? run.focus || (A.data.deep || {}).focus || "" : "") + '" placeholder="' +
      esc(PR.t("比如：这个方法放到小数据集上还成立吗")) + '"></label>' +
      '<label class="ya-field"><span>' + esc(PR.t("模型")) + '</span><select id="yaModel"' + (models.length ? "" : " disabled") + ">" +
      (opts || '<option value="">' + esc(A.data.local_only ? PR.t("还没有本地模型") : PR.t("没有可用的模型")) + "</option>") + "</select></label>" +
      '<p class="ya-privacy">' + esc(A.data.local_only ? PR.t("这篇论文仅用本地模型：正文只发给本地模型。") : PR.t("会把论文正文（太长时按章节节选，约 4 万字）发给所选模型，一次调用。")) + "</p>" +
      '<div class="ya-actions"><button class="btn accent sm" type="submit"' + (models.length ? "" : " disabled") + ">" + PR.icon("sparkle", "sm") + esc(PR.t("开始剖析")) + "</button>" +
      (A.again ? '<button class="btn sm" type="button" data-ya="keep">' + esc(PR.t("先不剖析")) + "</button>" : "") + "</div></form>";
  }

  function runHtml(run) {
    if (!run) return "";
    if (run.state === "running") {
      return '<div class="ya-run" role="status"><span class="spin" aria-hidden="true"></span><span>' +
        esc(PR.t("正在剖析…用 {model}，{elapsed}。可以接着读，做完会提示。", { model: run.model || "", elapsed: elapsed(run.started) })) +
        '</span><button class="btn sm line danger" type="button" data-ya="cancel">' + esc(PR.t("取消")) + "</button></div>";
    }
    if (run.state === "error") return '<p class="ya-run bad" role="alert">' + esc(PR.t("上次没剖析成：{msg}", { msg: run.error || "" })) + "</p>";
    return "";
  }

  function scopeText(sc) {  // 发了多少正文：{pages, excerpt}，excerpt 为 0 是全文
    if (!sc || typeof sc !== "object") return sc || "";
    return sc.excerpt ? PR.t("全文 {pages} 页较长，按章节节选约 {n} 字", { pages: sc.pages, n: sc.excerpt }) : PR.t("全文 {pages} 页", { pages: sc.pages });
  }

  function reportHtml(rep) {
    const bits = [rep.model, PR.shortTime ? PR.shortTime(rep.created) : rep.created, scopeText(rep.scope)].filter(Boolean);
    return '<article class="ya-report">' +
      '<div class="ya-meta">' + esc(bits.join(" · ")) + (rep.focus ? '<span class="ya-focus">' + esc(PR.t("关注：{focus}", { focus: rep.focus })) + "</span>" : "") + "</div>" +
      '<div class="ya-body md">' + (PR.mdBlocks ? PR.mdBlocks(rep.markdown) : "<pre>" + esc(rep.markdown) + "</pre>") + "</div></article>";
  }

  function html() {
    if (!A.data) return '<div class="ya"><p class="hint">' + (A.error ? esc(A.error) : '<span class="spin"></span> ' + esc(PR.t("正在加载…"))) + "</p></div>";
    const rep = A.data.deep, run = A.data.deep_run;
    const running = run && run.state === "running";
    const tools = rep && !running ? '<span class="grow"></span>' +
      '<button class="btn sm" type="button" data-ya="copy">' + esc(PR.t("复制")) + "</button>" +
      '<button class="btn sm" type="button" data-ya="again">' + esc(PR.t("重新剖析")) + "</button>" +
      '<button class="btn sm danger" type="button" data-ya="delete">' + esc(PR.t("删除")) + "</button>" : "";
    return '<div class="ya"><div class="ya-head"><b>' + esc(PR.t("深度剖析")) + "</b>" + tools + "</div>" +
      runHtml(run) + (!running && (!rep || A.again) ? formHtml() : "") + (rep ? reportHtml(rep) : "") + "</div>";
  }

  function render() {
    if (!A.node) return;
    const sig = JSON.stringify([A.data, A.again, A.error, A.data && A.data.deep_run && A.data.deep_run.state === "running" ? Math.floor(Date.now() / 60000) : 0]);
    if (sig === A.sig) return;  // 没变就不重画，免得冲掉正在填的关注点
    A.sig = sig;
    A.node.innerHTML = html();
  }

  async function load() {
    if (A.loading) return;
    A.loading = true;
    A.loadedAt = Date.now();
    clearTimeout(A.timer);
    try {
      A.data = await api();
      A.error = "";
    } catch (e) {
      A.error = PR.t("没取到：{msg}", { msg: e.message });
    }
    A.loading = false;
    const running = !!(A.data && A.data.deep_run && A.data.deep_run.state === "running");
    if (A.data && !running && A.data.deep_run && visible()) {
      // 结果就在眼前，任务按钮不用再提示；任务按钮已经弹过“做完了”的，这里不再弹
      const told = PR.yanmoTasks ? PR.yanmoTasks.seen("analysis", PR.pid, A.data.deep_run.finished) : false;
      if (A.wasRunning && A.data.deep_run.state === "done" && !told) PR.toast(esc(PR.t("深度剖析做完了")));
    }
    A.wasRunning = running;
    render();
    if (running) A.timer = setTimeout(() => { if (visible()) load(); }, 3000);
  }

  const visible = () => !!(A.node && !A.node.hidden && A.node.isConnected && document.visibilityState === "visible");

  async function start() {
    const model = PR.$("#yaModel") ? PR.$("#yaModel").value : "";
    const focus = PR.$("#yaFocus") ? PR.$("#yaFocus").value.trim() : "";
    const btn = A.node.querySelector('#yaForm [type="submit"]');
    if (btn) btn.disabled = true;
    try {
      try { if (!A.data.local_only) localStorage.setItem(MODEL_KEY, model); } catch (e) { /* 记不下下次用默认 */ }
      A.data = Object.assign({}, A.data, await api("/start", { focus, model }));
      A.again = false;
      A.wasRunning = true;
      if (PR.yanmoTasks) PR.yanmoTasks.refresh();
      render();
      A.timer = setTimeout(load, 3000);
    } catch (e) {
      if (btn) btn.disabled = false;
      PR.toast(esc(PR.t("没开始：{msg}", { msg: e.message })));
    }
  }

  async function act(name, el) {
    if (name === "cancel") {
      el.disabled = true;
      await api("/cancel", {}).catch(() => {});
      await load();
      if (PR.yanmoTasks) PR.yanmoTasks.refresh();
    } else if (name === "again") { A.again = true; render(); const f = PR.$("#yaFocus"); if (f) f.focus(); }
    else if (name === "keep") { A.again = false; render(); }
    else if (name === "copy") {
      try { await navigator.clipboard.writeText(A.data.deep.markdown); PR.toast(esc(PR.t("已复制 Markdown"))); }
      catch (e) { PR.toast(esc(PR.t("复制失败：{msg}", { msg: e.message }))); }
    } else if (name === "delete") {
      if (PR.confirm && !(await PR.confirm({ title: PR.t("删除这份深度剖析？"), body: PR.t("删掉后要重新剖析才有，会再调用一次模型。"), ok: PR.t("删除"), danger: true, at: el }))) return;
      try { A.data = Object.assign({}, A.data, await api("/delete", {})); render(); } catch (e) { PR.toast(esc(e.message)); }
    }
  }

  document.addEventListener("submit", (e) => {
    if (e.target.id !== "yaForm") return;
    e.preventDefault();
    start();
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-ya]");
    if (b && A.node && A.node.contains(b)) act(b.dataset.ya, b);
  });
  document.addEventListener("visibilitychange", () => { if (visible() && A.data && A.data.deep_run && A.data.deep_run.state === "running") load(); });

  PR.yanmoAnalysis = {
    state: A, html,
    render(node) {  // dock-resources.js 在面板显示时调
      const first = A.node !== node;
      A.node = node;
      if (first) A.sig = "";
      render();
      if (first || !A.data) load();
      else if (A.data.deep_run && A.data.deep_run.state === "running" && Date.now() - A.loadedAt > 2500) load();  // 面板刚切回来
    },
    open() { if (PR.openSide) PR.openSide("analysis"); },
  };

  // 任务按钮“查看”带着 ?panel=analysis 过来：阅读页画好后展开面板，再把参数去掉
  const params = new URLSearchParams(location.search);
  if (params.get("panel") === "analysis") {
    let done = false;
    PR.on("rendered", () => {
      if (done) return;
      done = true;
      params.delete("panel");
      history.replaceState(history.state, "", location.pathname + (params.toString() ? "?" + params : "") + location.hash);
      setTimeout(() => PR.yanmoAnalysis.open(), 0);
    });
  }
})(window.PR);

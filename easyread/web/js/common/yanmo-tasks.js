/* 研墨：任务监控。文献库、阅读页、科研看板顶栏的“任务”按钮：有在跑或刚结束、还没看过的任务才出现。
   点开列出在跑的（阅读路径、跨论文比较、整篇翻译、深度剖析、AI 导图、智能划线）和最近结束的，能取消、能去看结果。离线版（页面里嵌着数据）没有本机服务，不启用。
   任务刚结束（10 分钟内）时提示一次；页面不在前台就发系统通知（桌面版默认允许）。
   提示过、看过的记在 localStorage，几个页面共用，同一个任务不会每个页面都提示。桌面版标签外壳里只有当前标签取数和提示。数据来自 /api/yanmo/tasks（easyread/yanmo/tasks.py）。 */
(function (PR) {
  "use strict";
  if (document.getElementById && document.getElementById("pr-data")) return;  // 离线版
  const esc = PR.esc;
  const NOTIFIED = "yanmo-tasks-notified", VIEWED = "yanmo-tasks-viewed";
  const FRESH_MS = 10 * 60 * 1000;  // 结束超过这么久才看到的，不再弹提示，只在按钮上标出来
  const M = { tasks: [], running: 0, open: false, timer: 0, busy: false, again: false };

  const kindName = (t) => ({ path: PR.t("阅读路径"), compare: PR.t("跨论文比较"), analysis: PR.t("深度剖析"), mindmap: PR.t("AI 导图"), marks: PR.t("智能划线"), translate: PR.t("翻译"), read: PR.t("整理原文"),
    figures: PR.t("译图") }[t.kind] || PR.t("后台任务"));
  const key = (t) => t.kind + ":" + t.id;
  const runKey = (t) => key(t) + "@" + (t.finished || "");  // 同一篇再剖析、同一条路径重排：按结束时间算新的一次，照样提示
  const finished = (t) => t.state !== "running";
  const isTranslation = (t) => ["translate", "read", "figures"].includes(t.kind);

  function getSet(k) {
    try { const v = JSON.parse(localStorage.getItem(k) || "[]"); return new Set(Array.isArray(v) ? v : []); } catch (e) { return new Set(); }
  }
  function addTo(k, keys) {
    if (!keys.length) return;
    const s = getSet(k);
    keys.forEach((x) => s.add(x));
    try { localStorage.setItem(k, JSON.stringify([...s].slice(-200))); } catch (e) { /* 存不下也不影响这一页 */ }
  }

  function title(t) {
    if (t.title) return t.title;
    const p = t.paper || {};
    return PR.titles ? PR.titles(p).main : (p.display_title || p.title_zh || p.title_en || "");
  }

  function elapsed(iso) {
    const s = (Date.now() - new Date(iso)) / 1000;
    if (!iso || isNaN(s)) return "";
    return s < 60 ? PR.t("刚开始") : PR.t("已 {n} 分钟", { n: Math.floor(s / 60) });
  }

  /* ---------- 页面上的按钮和面板 ---------- */
  let btn = null, panel = null;
  function mount() {
    const bar = document.querySelector("header.topbar");
    if (!bar || btn) return;
    btn = document.createElement("button");
    btn.className = "btn yt-btn";
    btn.id = "ytBtn";
    btn.type = "button";
    btn.hidden = true;
    btn.setAttribute("aria-haspopup", "dialog");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", "ytPanel");
    const grow = bar.querySelector(".grow");
    if (grow) grow.insertAdjacentElement("afterend", btn); else bar.appendChild(btn);
    panel = document.createElement("div");
    panel.className = "yt-panel";
    panel.id = "ytPanel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", PR.t("后台任务"));
    panel.hidden = true;
    document.body.appendChild(panel);
    btn.addEventListener("click", () => (M.open ? close() : openPanel()));
  }

  function unviewed() {
    const seen = getSet(VIEWED);
    return M.tasks.filter((t) => finished(t) && t.state !== "cancelled" && !seen.has(runKey(t)));
  }

  function buttonHtml() {
    const fresh = unviewed();
    if (M.running) {
      return '<span class="spin" aria-hidden="true"></span><span>' + esc(PR.t("任务 {n}", { n: M.running })) + "</span>" +
        (fresh.length ? '<i class="yt-dot' + (fresh.some((t) => t.state === "error") ? " bad" : "") + '"></i>' : "");
    }
    const bad = fresh.some((t) => t.state === "error");
    return (PR.icon ? PR.icon(bad ? "x" : "check", "sm") : "") + "<span>" + esc(PR.t("任务")) + "</span>" +
      (fresh.length ? '<i class="yt-dot' + (bad ? " bad" : "") + '"></i>' : "");
  }

  function renderButton() {
    if (!btn) return;
    const show = M.running > 0 || unviewed().length > 0 || M.open;
    btn.hidden = !show;
    if (!show) return;
    btn.innerHTML = buttonHtml();
    btn.classList.toggle("is-running", M.running > 0);
    btn.title = M.running ? PR.t("后台有 {n} 个任务在跑，点开查看", { n: M.running }) : PR.t("有任务做完了，点开查看");
  }

  function metaHtml(t) {
    const when = t.finished ? PR.relTime(t.finished) : "";
    if (t.state === "running") {
      if (isTranslation(t)) {
        const pct = t.total ? Math.round((t.done / t.total) * 100) : 0;
        return '<span class="yt-meta"><span class="spin" aria-hidden="true"></span> ' +
          esc(t.total ? PR.t("第 {done} / {total} 页", { done: t.done, total: t.total }) : t.stage || PR.t("正在开始")) + "</span>" +
          (t.total ? '<span class="yt-bar" aria-hidden="true"><i style="width:' + pct + '%"></i></span>' : "");
      }
      const stage = t.kind === "marks" && t.total ? PR.t("正在划线…第 {done}/{total} 段", { done: t.done || 0, total: t.total })  // 研墨 4c
        : t.kind === "compare" && t.total ? PR.t("正在比较…第 {done}/{total} 步", { done: Math.min(t.total, (t.done || 0) + 1), total: t.total })  // 研墨 4d
        : { analysis: PR.t("正在剖析…"), mindmap: PR.t("正在生成导图…"), marks: PR.t("正在划线…") }[t.kind] || PR.t("正在生成…");
      const bits = [t.stage || stage, elapsed(t.started), t.model].filter(Boolean);
      return '<span class="yt-meta"><span class="spin" aria-hidden="true"></span> ' + esc(bits.join(" · ")) + "</span>";
    }
    if (t.state === "done") return '<span class="yt-meta ok">' + esc((t.kind === "path" ? PR.t("排好了，{n} 篇", { n: t.count || 0 })
      : t.kind === "marks" ? PR.t("提出 {n} 条，等你确认", { n: t.count || 0 }) : t.kind === "compare" ? PR.t("比较了 {n} 篇", { n: t.count || 0 }) : PR.t("做完了")) + " · " + when) + "</span>";
    if (t.state === "cancelled") return '<span class="yt-meta">' + esc(PR.t("已取消") + " · " + when) + "</span>";
    return '<span class="yt-meta bad">' + esc((t.error || PR.t("出错了")) + " · " + when) + "</span>";
  }

  function rowHtml(t) {
    const here = isTranslation(t) && location.pathname === "/read/" + t.id;
    const look = here ? "" : '<a class="btn sm" href="' + esc(t.url) + '" data-yt-go="' + esc(key(t)) + '">' +
      esc(isTranslation(t) ? PR.t("打开") : PR.t("查看")) + "</a>";
    const stop = t.cancel ? '<button type="button" class="btn sm line danger" data-yt-cancel="' + esc(key(t)) + '">' +
      esc(isTranslation(t) ? PR.t("停止") : PR.t("取消")) + "</button>" : "";
    return '<li class="yt-row is-' + esc(t.state) + '"><div class="yt-main"><span class="yt-kind">' + esc(kindName(t)) + "</span>" +
      '<span class="yt-title" title="' + esc(title(t)) + '">' + esc(title(t)) + "</span>" + metaHtml(t) + "</div>" +
      '<div class="yt-acts">' + look + stop + "</div></li>";
  }

  function panelHtml() {
    const rows = M.tasks.map(rowHtml).join("");
    return '<div class="yt-head"><b>' + esc(PR.t("后台任务")) + '</b><span>' + esc(PR.t("换页面不影响，退出研墨会中断")) + "</span></div>" +
      (rows ? '<ul class="yt-list">' + rows + "</ul>" : '<p class="yt-empty">' + esc(PR.t("现在没有后台任务")) + "</p>");
  }

  function renderPanel() {
    if (!panel || !M.open) return;
    panel.innerHTML = panelHtml();
    place();
  }

  function place() {
    if (!btn || !panel || btn.hidden) return;
    const r = btn.getBoundingClientRect(), w = panel.offsetWidth;
    panel.style.top = Math.round(r.bottom + 6) + "px";
    panel.style.left = Math.round(Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))) + "px";  // 和按钮右对齐，放不下就贴着窗口边
  }

  function openPanel() {
    if (!btn || !panel) mount();
    if (!btn || !panel) return;
    M.open = true;
    panel.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    addTo(VIEWED, M.tasks.filter(finished).map(runKey));
    renderButton();
    renderPanel();
    const first = panel.querySelector("a, button");
    if (first) first.focus();
  }

  function close(focusBack) {
    if (!M.open) return;
    M.open = false;
    panel.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    renderButton();
    if (focusBack && !btn.hidden) btn.focus();
  }

  /* ---------- 做完提示 ---------- */
  function go(t) {
    addTo(VIEWED, [runKey(t)]);
    close();
    if ((t.kind === "analysis" || t.kind === "mindmap" || t.kind === "marks") && location.pathname === "/read/" + t.id && PR.yanmoAnalysis) {  // 就在这篇的阅读页：直接展开面板
      PR.yanmoAnalysis.open({ mindmap: "map", marks: "marks" }[t.kind] || "deep");
      renderButton();
      return;
    }
    if ((t.kind === "path" || t.kind === "compare") && location.pathname === "/research") {  // 就在科研看板：换到那个标签页
      if (location.hash === "#" + t.kind + "/" + t.id) window.dispatchEvent(new HashChangeEvent("hashchange"));
      else location.hash = t.kind + "/" + t.id;
      renderButton();
      return;
    }
    if (PR.navigate) PR.navigate(t.url);  // 桌面版标签外壳：论文开在它自己的标签里，看板结果去文献库标签，不把当前页换掉
    else location.href = t.url;
  }

  function message(t) {
    const topic = title(t);
    if (t.kind === "path") return t.state === "done" ? PR.t("阅读路径排好了：{topic}", { topic }) : PR.t("阅读路径没排成：{topic}", { topic });
    return t.state === "done" ? PR.t("{kind}做完了：{topic}", { kind: kindName(t), topic }) : PR.t("{kind}出错了：{topic}", { kind: kindName(t), topic });
  }

  function isAway() {
    let doc = document;
    try {
      if (window.top && window.top.document) doc = window.top.document;
    } catch (e) { /* 拿不到顶层窗口就看自己的 */ }
    return doc.visibilityState !== "visible" || (typeof doc.hasFocus === "function" && !doc.hasFocus());
  }

  async function sendSystemNotice(t, more) {
    if (typeof Notification !== "function" || Notification.permission !== "granted") return;
    if (!isAway()) return;
    const desk = typeof window !== "undefined" && window.easyreadDesktop;
    if (desk && typeof desk.appFocused === "function") {
      try {
        if (await desk.appFocused()) return;
      } catch (e) { /* 查询主进程失败时按原判断继续 */ }
    }
    try {
      const n = new Notification(PR.t("研墨"), { body: message(t) + more, tag: "yanmo-" + key(t) });
      n.onclick = () => { window.focus(); go(t); };
    } catch (e) { /* 系统通知发不出就只留页面里的提示 */ }
  }

  function notify(list) {
    const done = getSet(NOTIFIED);
    const now = Date.now();
    const todo = list.filter((t) => finished(t) && !done.has(runKey(t)));
    addTo(NOTIFIED, todo.map(runKey));
    const fresh = todo.filter((t) => t.state !== "cancelled" && now - new Date(t.finished) < FRESH_MS);
    if (!fresh.length) return;
    const t = fresh[0];
    const more = fresh.length > 1 ? " " + PR.t("（另有 {n} 个）", { n: fresh.length - 1 }) : "";
    PR.toast(esc(message(t)) + esc(more), { label: PR.t("查看"), fn: () => go(t) }, 9000);
    sendSystemNotice(t, more);
  }

  /* ---------- 取数 ---------- */
  // 桌面版标签外壳里每个标签是一个 iframe，藏起来的标签 visibilityState 仍是 visible：只让当前标签取数、弹提示，
  // 不然先取到的隐藏标签把提示弹在看不见的地方，又记成“已提示”。切到哪个标签，tabs.js 就叫它 refresh
  function backgroundTab() {
    try { const f = window.frameElement; return !!(f && f.classList && f.classList.contains("inactive")); } catch (e) { return false; }
  }

  async function poll() {
    if (backgroundTab()) { clearTimeout(M.timer); return; }
    if (M.busy) { M.again = true; return; }
    M.busy = true;
    clearTimeout(M.timer);
    try {
      const r = await PR.api("/api/yanmo/tasks");
      M.tasks = Array.isArray(r.tasks) ? r.tasks : [];
      M.running = r.running || 0;
      notify(M.tasks);
      renderButton();
      renderPanel();
    } catch (e) { /* 服务暂时连不上：下次再取 */ }
    M.busy = false;
    if (M.again) { M.again = false; return poll(); }
    schedule();
  }

  function schedule() {
    clearTimeout(M.timer);
    const visible = document.visibilityState === "visible";
    const ms = M.running ? (visible ? 3000 : 10000) : visible ? 20000 : 0;
    if (ms) M.timer = setTimeout(poll, ms);
  }

  document.addEventListener("click", (e) => {
    if (!M.open) return;
    const goEl = e.target.closest && e.target.closest("[data-yt-go]");
    if (goEl) {
      const t = M.tasks.find((x) => key(x) === goEl.dataset.ytGo);
      if (t && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); go(t); }
      return;
    }
    const stop = e.target.closest && e.target.closest("[data-yt-cancel]");
    if (stop) return cancel(stop.dataset.ytCancel, stop);
    // 用事件路径判断：点按钮会重画按钮里的图标，e.target 到这里已经不在页面上了，contains 会误判成点在外面
    const path = e.composedPath ? e.composedPath() : [e.target];
    if (!path.includes(panel) && !path.includes(btn)) close();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && M.open) { e.stopPropagation(); close(true); } }, true);
  window.addEventListener("resize", () => { if (M.open) place(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") poll(); else schedule(); });

  async function cancel(k, el) {
    const t = M.tasks.find((x) => key(x) === k);
    if (!t) return;
    if (isTranslation(t) && PR.confirm && !(await PR.confirm({ title: PR.t("停止这篇论文的后台任务？"), body: PR.t("已译的部分保留，之后可以接着译；还没渲染的原页照常渲染。"), ok: PR.t("停止"), danger: true, at: el }))) return;
    el.disabled = true;
    try {
      await PR.api("/api/yanmo/tasks/cancel", { method: "POST", body: { kind: t.kind, id: t.id } });
      PR.toast(esc(isTranslation(t) ? PR.t("已停止") : PR.t("已取消")));
    } catch (e) {
      el.disabled = false;
      PR.toast(esc(PR.t("没停下：{msg}", { msg: e.message })));
    }
    poll();
  }

  PR.yanmoTasks = {
    state: M,
    refresh: poll,
    open: openPanel,
    close,
    // 结果已经摆在页面上：任务按钮别再提示。finished 是那次运行的结束时间。回答之前是不是已经提示过（页面自己就别再弹一次）
    seen(kind, id, fin) {
      const keys = M.tasks.filter((t) => t.kind === kind && t.id === id && finished(t)).map(runKey);
      if (fin) keys.push(kind + ":" + id + "@" + fin);
      const before = getSet(NOTIFIED);
      const told = keys.some((k) => before.has(k));
      addTo(NOTIFIED, keys);
      addTo(VIEWED, keys);
      renderButton();
      return told;
    },
    panelHtml, buttonHtml,
  };
  mount();
  poll();
})(window.PR);

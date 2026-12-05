/* 研墨：科研看板（阶段 3a，参照 PaperRead 的阅读看板重写）。
   列是阅读状态（yanmo-statuses.js，列的设置存在服务端 .yanmo/research.json），卡片是文献库的论文。
   拖到别的列就改这篇的状态（存进 item.json，和文献库里改是同一个接口）；键盘：Alt + 左右方向键换列，Enter 打开。
   上方汇总各状态篇数、最近 7 天读过几篇、在读的平均进度。切回这一页、或每 15 秒取一次数据，阅读进度跟着更新。 */
(function (PR) {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const esc = PR.esc;
  const SHOWN = 30;      // 每列先显示多少张，多的点“显示全部”
  const POLL = 15000;
  const PALETTE = ["#5b8def", "#c2185b", "#00897b", "#f4a261", "#7e57c2", "#8d6e63", "#43a047", "#e53935"];
  const S = { items: [], loaded: false, error: "", q: "", cat: "", kind: "", starred: false, sort: "recent", expanded: new Set(), dragging: "", stamp: "" };
  const isWeb = (i) => i.source_type === "web";  // 网页文章（阶段 5e）

  const statuses = () => PR.yanmoStatus.list();
  const colOf = (i) => PR.yanmoStatus.of(i.status || "unread").id;
  const pct = (i) => Math.round(Math.max(0, Math.min(1, Number(i.progress) || 0)) * 100);
  const within = (iso, days) => iso && Date.now() - new Date(iso) < days * 86400000;

  /* ---------- 取数据 ---------- */
  async function load(force) {
    if (S.dragging || document.querySelector("dialog.confirm[open]")) return;
    try {
      const d = await PR.api("/api/library");
      PR.token = d.token;
      const stamp = JSON.stringify([d.items, d.statuses]);
      S.error = "";
      if (!force && S.loaded && stamp === S.stamp) return;  // 没变就不重画，免得打断键盘焦点和滚动
      S.stamp = stamp;
      PR.yanmoStatus.set(d.statuses);
      S.items = (d.items || []).filter((i) => !i.load_error);
      S.loaded = true;
    } catch (e) {
      S.error = e.message;
    }
    render();
  }

  /* ---------- 汇总 ---------- */
  function summaryHtml() {
    const all = S.items;
    const reading = all.filter((i) => colOf(i) === "reading");
    const avg = reading.length ? Math.round(reading.reduce((n, i) => n + pct(i), 0) / reading.length) : 0;
    const week = all.filter((i) => within(i.last_opened, 7)).length;
    const notes = all.reduce((n, i) => n + (i.notes || 0) + (i.highlights || 0), 0);
    const chips = statuses().map((s) => {
      const n = all.filter((i) => colOf(i) === s.id).length;
      return '<span class="yb-chip" style="--col:' + s.color + '"><i></i>' + esc(s.label) + " <b>" + n + "</b></span>";
    }).join("");
    const stat = (label, value) => '<div class="yb-stat"><span>' + label + "</span><b>" + value + "</b></div>";
    return '<div class="yb-stats">' + stat(PR.t("论文"), all.length) + stat(PR.t("最近 7 天读过"), PR.t("{n} 篇", { n: week })) +
      stat(PR.t("在读的平均进度"), reading.length ? avg + "%" : "—") + stat(PR.t("笔记和划线"), notes) + "</div>" +
      '<div class="yb-chips">' + chips + "</div>";
  }

  /* ---------- 筛选、排序 ---------- */
  function visible() {
    const q = S.q.trim().toLowerCase();
    let list = S.items.filter((i) => (!S.cat || (i.tags || []).some((t) => t === S.cat || String(t).startsWith(S.cat + "/"))) &&
      (!S.starred || i.starred) && (!S.kind || (S.kind === "web") === isWeb(i)) &&
      (!q || [i.title_zh, i.title_en, i.display_title, i.authors, i.venue, ...(i.tags || [])].some((v) => String(v || "").toLowerCase().includes(q))));
    const by = {
      recent: (a, b) => String(b.last_opened || b.added || "").localeCompare(String(a.last_opened || a.added || "")),
      added: (a, b) => String(b.added || "").localeCompare(String(a.added || "")),
      progress: (a, b) => pct(b) - pct(a),
    }[S.sort];
    return list.sort(by);
  }

  function toolsHtml() {
    const cats = [...new Set(S.items.flatMap((i) => i.tags || []))].sort((a, b) => a.localeCompare(b));
    const opt = (v, label, cur) => '<option value="' + esc(v) + '"' + (v === cur ? " selected" : "") + ">" + esc(label) + "</option>";
    return '<input class="input yb-q" type="search" id="ybQ" placeholder="' + PR.t("筛选标题、作者、分类") + '" aria-label="' + PR.t("筛选标题、作者、分类") + '" value="' + esc(S.q) + '">' +
      '<select class="input" id="ybCat" aria-label="' + PR.t("分类") + '">' + opt("", PR.t("全部分类"), S.cat) + cats.map((c) => opt(c, c, S.cat)).join("") + "</select>" +
      (S.items.some(isWeb) || S.kind ? '<select class="input" id="ybKind" aria-label="' + PR.t("类型") + '">' + opt("", PR.t("论文和网页文章"), S.kind) + opt("paper", PR.t("只看论文"), S.kind) + opt("web", PR.t("只看网页文章"), S.kind) + "</select>" : "") +
      '<label class="yb-check"><input type="checkbox" id="ybStar"' + (S.starred ? " checked" : "") + "> " + PR.t("只看星标") + "</label>" +
      '<select class="input" id="ybSort" aria-label="' + PR.t("排序") + '">' + opt("recent", PR.t("最近打开"), S.sort) + opt("added", PR.t("最近加入"), S.sort) + opt("progress", PR.t("读得最多"), S.sort) + "</select>" +
      '<span class="grow"></span><button class="btn line sm" data-act="add-col">' + PR.icon("plus", "sm") + PR.t("添加列") + "</button>";
  }

  /* ---------- 看板 ---------- */
  function cardHtml(i, s) {
    const t = PR.titles(i), p = pct(i);
    const first = String(i.authors || "").split(/[,，;]/)[0].trim();
    const authors = first && /[,，;]/.test(i.authors) ? PR.t("{name} 等", { name: first }) : first;
    const web = isWeb(i);  // 网页文章：写上来源（站点、公众号、X），“页数”是内部分批，不显示
    const meta = [authors, web && i.venue !== authors ? i.venue : "", i.year].filter(Boolean).join(" · ");  // 公众号作者和号名常是同一个
    const read = p > 1 ? PR.t("读到 {n}%", { n: p }) : PR.t("还没开始读");
    const bits = [i.pages && !web ? PR.t("{n} 页", { n: i.pages }) : "", i.notes ? PR.t("{n} 条笔记", { n: i.notes }) : "",
      i.last_opened ? PR.t("{when}打开过", { when: PR.relTime(i.last_opened) }) : ""].filter(Boolean);
    const label = PR.t("{title}，{status}。拖到别的列改状态，或按 Alt 加左右方向键；按 Enter 打开", { title: t.main, status: s.label });
    return '<article class="yb-card" draggable="true" tabindex="0" data-id="' + esc(i.id) + '" aria-label="' + esc(label) + '">' +
      '<a class="yb-title" href="/read/' + encodeURIComponent(i.id) + '" draggable="false" tabindex="-1">' + (i.starred ? '<span class="yb-star" title="' + PR.t("星标") + '">★</span>' : "") +
        (web ? '<span class="yb-web" title="' + PR.t("网页文章") + '">' + PR.t("网页") + "</span>" : "") + esc(t.main) + "</a>" +
      (meta ? '<div class="yb-meta">' + esc(meta) + "</div>" : "") +
      '<div class="yb-progress" title="' + esc(read) + '"><i style="width:' + p + '%"></i></div>' +
      '<div class="yb-foot"><span>' + esc(read) + "</span>" + bits.map((b) => "<span>" + esc(b) + "</span>").join("") + "</div></article>";
  }

  function columnHtml(s, list) {
    const items = list.filter((i) => colOf(i) === s.id);
    const open = S.expanded.has(s.id), shown = open ? items : items.slice(0, SHOWN);
    const more = items.length > SHOWN ? '<button class="yb-more" data-act="toggle-col" data-col="' + esc(s.id) + '">' +
      (open ? PR.t("收起") : PR.t("显示全部（{n} 篇）", { n: items.length })) + "</button>" : "";
    return '<section class="yb-col" data-col="' + esc(s.id) + '" style="--col:' + s.color + '" aria-label="' + esc(s.label) + '">' +
      '<header class="yb-col-head"><i class="yb-dot"></i><span class="yb-col-name">' + esc(s.label) + '</span><span class="yb-n">' + items.length + "</span>" +
      '<button class="btn icon sm yb-col-menu" data-act="col-menu" data-col="' + esc(s.id) + '" title="' + PR.t("这一列的设置") + '" aria-label="' + PR.t("这一列的设置") + '">' + PR.icon("more", "sm") + "</button></header>" +
      '<div class="yb-cards">' + (shown.map((i) => cardHtml(i, s)).join("") || '<div class="yb-drop-hint">' + PR.t("把论文拖到这里") + "</div>") + more + "</div></section>";
  }

  function render() {
    const board = $("#ybBoard");
    if (!S.loaded) {
      board.innerHTML = S.error ? '<div class="yb-empty">' + esc(PR.t("加载失败：{msg}", { msg: S.error })) + ' <button class="btn sm" data-act="retry">' + PR.t("重试") + "</button></div>" : board.innerHTML;
      return;
    }
    const focused = document.activeElement && document.activeElement.closest?.(".yb-card")?.dataset.id;
    const scroll = board.scrollLeft;
    $("#ybSummary").innerHTML = summaryHtml();
    if (!$("#ybQ")) $("#ybTools").innerHTML = toolsHtml();  // 工具栏只画一次，输入时不丢光标
    const list = visible();
    board.innerHTML = S.items.length ? statuses().map((s) => columnHtml(s, list)).join("")
      : '<div class="yb-empty">' + PR.t("文献库还没有论文。回到文献库导入 PDF 后，这里会按阅读状态排好。") + "</div>";
    board.scrollLeft = scroll;
    const card = focused && board.querySelector('.yb-card[data-id="' + CSS.escape(focused) + '"]');
    if (card) { card.focus({ preventScroll: true }); card.scrollIntoView({ block: "nearest", inline: "nearest" }); }  // 用键盘换列后跟过去
  }

  /* ---------- 改状态 ---------- */
  async function move(id, status) {
    const i = S.items.find((x) => x.id === id);
    if (!i || colOf(i) === status) return;
    const before = i.status;
    i.status = status;
    render();
    try {
      await PR.api("/api/p/" + encodeURIComponent(id) + "/item", { method: "POST", body: { status } });
      PR.toast(PR.t("已移到“{status}”", { status: esc(PR.yanmoStatus.label(status)) }));
    } catch (e) {
      i.status = before;
      render();
      PR.toast(PR.t("保存失败：{msg}", { msg: esc(e.message) }));
    }
  }

  /* ---------- 列的设置 ---------- */
  async function saveColumns(list, moves) {
    try {
      const d = await PR.api("/api/yanmo/statuses", { method: "POST", body: { statuses: list.map((s) => ({ id: s.id, label: s.label, color: s.color })), moves } });
      PR.yanmoStatus.set(d.statuses);
    } catch (e) {
      PR.toast(PR.t("保存失败：{msg}", { msg: esc(e.message) }));
    }
    await load(true);
  }

  function pickColor(s) {
    const input = $("#ybColor");
    input.value = s.color;
    input.onchange = () => saveColumns(statuses().map((x) => x.id === s.id ? { ...x, color: input.value } : x));
    input.click();
  }

  async function addColumn() {
    const label = await PR.promptText({ title: PR.t("添加列"), placeholder: PR.t("列名，比如“复现中”"), max: 30, ok: PR.t("添加") });
    if (!label) return;
    const used = new Set(statuses().map((s) => s.color));
    await saveColumns([...statuses(), { label, color: PALETTE.find((c) => !used.has(c)) || PALETTE[0] }]);
  }

  function columnMenu(anchor, id) {
    const list = statuses(), at = list.findIndex((s) => s.id === id), s = list[at];
    if (!s) return;
    const swap = (to) => { const next = list.slice(); [next[at], next[to]] = [next[to], next[at]]; saveColumns(next); };
    const n = S.items.filter((i) => colOf(i) === id).length;
    PR.menu(anchor, [
      { label: PR.t("改名…"), fn: async () => {
        const label = await PR.promptText({ title: PR.t("改列名"), value: s.label, max: 30, ok: PR.t("保存") });
        if (label && label !== s.label) saveColumns(list.map((x) => x.id === id ? { ...x, label } : x));
      } },
      { label: PR.t("改颜色…"), fn: () => pickColor(s) },
      { label: PR.t("往左移"), disabled: at === 0, fn: () => swap(at - 1) },
      { label: PR.t("往右移"), disabled: at === list.length - 1, fn: () => swap(at + 1) },
      "-",
      { label: s.builtin ? PR.t("内置的列不能删") : PR.t("删除这一列…"), disabled: s.builtin, fn: async () => {
        const ok = await PR.confirm({ title: PR.t("删除“{name}”这一列？", { name: s.label }),
          body: n ? PR.t("里面的 {n} 篇论文会移到“{to}”。", { n, to: PR.yanmoStatus.label("unread") }) : "", ok: PR.t("删除"), danger: true });
        if (ok) saveColumns(list.filter((x) => x.id !== id), { [id]: "unread" });
      } },
    ]);
  }

  /* ---------- 事件 ---------- */
  // 桌面版标签外壳给了 PR.navigate：论文开在新标签里，看板留在原处；网页版照旧跳转
  const openPaper = (id) => { const url = "/read/" + encodeURIComponent(id); if (PR.navigate) PR.navigate(url); else location.href = url; };
  document.addEventListener("click", (e) => {
    const a = e.target.closest("[data-act]");
    if (a) {
      const act = a.dataset.act;
      if (act === "add-col") addColumn();
      else if (act === "col-menu") columnMenu(a, a.dataset.col);
      else if (act === "retry") load(true);
      else if (act === "toggle-col") { S.expanded.has(a.dataset.col) ? S.expanded.delete(a.dataset.col) : S.expanded.add(a.dataset.col); render(); }
      return;
    }
    const card = e.target.closest(".yb-card");
    if (card && !e.target.closest("a")) openPaper(card.dataset.id);
  });
  document.addEventListener("input", (e) => { if (e.target.id === "ybQ") { S.q = e.target.value; render(); } });
  document.addEventListener("change", (e) => {
    if (e.target.id === "ybCat") S.cat = e.target.value;
    else if (e.target.id === "ybKind") S.kind = e.target.value;
    else if (e.target.id === "ybStar") S.starred = e.target.checked;
    else if (e.target.id === "ybSort") S.sort = e.target.value;
    else return;
    render();
  });
  document.addEventListener("keydown", (e) => {
    const card = e.target.closest?.(".yb-card");
    if (!card) return;
    if (e.key === "Enter") { e.preventDefault(); openPaper(card.dataset.id); return; }
    if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const list = statuses(), i = S.items.find((x) => x.id === card.dataset.id);
    const to = list[list.findIndex((s) => s.id === colOf(i)) + (e.key === "ArrowLeft" ? -1 : 1)];
    if (to) move(i.id, to.id);
  });

  const board = $("#ybBoard");
  board.addEventListener("dragstart", (e) => {
    const card = e.target.closest(".yb-card");
    if (!card) return;
    S.dragging = card.dataset.id;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", card.dataset.id);
    card.classList.add("dragging");
  });
  board.addEventListener("dragend", () => {
    S.dragging = "";
    board.querySelectorAll(".dragging, .drop-on").forEach((el) => el.classList.remove("dragging", "drop-on"));
  });
  board.addEventListener("dragover", (e) => {
    const col = e.target.closest(".yb-col");
    if (!col || !S.dragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    board.querySelectorAll(".drop-on").forEach((el) => el !== col && el.classList.remove("drop-on"));
    col.classList.add("drop-on");
  });
  board.addEventListener("dragleave", (e) => {
    const col = e.target.closest(".yb-col");
    if (col && !col.contains(e.relatedTarget)) col.classList.remove("drop-on");
  });
  board.addEventListener("drop", (e) => {
    const col = e.target.closest(".yb-col");
    const id = S.dragging || e.dataTransfer.getData("text/plain");
    S.dragging = "";
    if (!col || !id) return;
    e.preventDefault();
    move(id, col.dataset.col);
  });

  // 阅读进度跟着更新：切回这一页马上取，开着的时候每 15 秒取一次
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") load(); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) load(); });  // 从阅读页按“返回”回来
  setInterval(() => { if (document.visibilityState === "visible") load(); }, POLL);
  PR.yanmoBoard = { state: S, visible, move, load };  // 给测试用
  load(true);
})(window.PR);

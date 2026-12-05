/* 研墨：科研看板的“查找论文”和“候选清单”两页（阶段 3b，参照 PaperRead 的研究探索重写），也管各个标签页的切换。
   查找：只把搜索词发给服务端，服务端去问 OpenAlex（用不了时改用 Crossref、arXiv，见 easyread/yanmo/discover.py）。
   候选清单：想读、还没导入的论文先放这里，可以写备注；“导入”跳到文献库，导入框里已经填好 arXiv 编号或 DOI。
   已在文献库的（按 DOI、arXiv 编号、标题对上）显示“打开”。上一次的搜索记在 sessionStorage，导入完按“返回”回来还在。 */
(function (PR) {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const esc = PR.esc;
  const TABS = { board: "#ybPaneBoard", find: "#ybPaneFind", candidates: "#ybPaneCands", path: "#ybPanePath", compare: "#ybPaneCompare" };  // path：阅读路径（yanmo-path.js）；compare：跨论文比较（yanmo-compare.js）
  const SAVED = "yanmo-discover";
  const PAPER_REF = /^(?:arxiv:\s*|https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/)?\d{4}\.\d{4,5}(?:v\d+)?(?:\.pdf)?$|^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d{4,9}\/\S+$/i;
  const D = {
    tab: "board", sub: "", q: "", from: "", to: "", oa: false, sort: "relevance",
    results: [], total: 0, page: 0, source: "", notice: "", searched: false, loading: false, error: "", more: false,
    key: { has_key: false, hint: "" }, why: "", cands: [], candsLoaded: false, candQ: "",
    hideImported: PR.ls ? PR.ls.get("yanmo-cand-hide-imported", true) !== false : true, restorePages: 0,
  };

  /* ---------- 标签页 ---------- */
  function showTab(name, focus) {
    let sub = "";
    [name, sub = ""] = String(name || "").split("/");  // #path/<id>、#compare/<id>：任务按钮的“查看”直接打开那一份
    if (!TABS[name]) name = "board";
    D.tab = name;
    D.sub = sub;
    document.querySelectorAll(".yb-tab").forEach((t) => {
      const on = t.dataset.tab === name;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    });
    Object.entries(TABS).forEach(([k, sel]) => { $(sel).hidden = k !== name; });
    history.replaceState(history.state, "", name === "board" ? location.pathname + location.search : "#" + name);
    if (name === "find") { renderFind(); if (D.restorePages) restore(); }
    if (name === "candidates") { renderCands(); loadCands(); }
    if (name === "path" && PR.yanmoPath) PR.yanmoPath.show(sub);
    if (name === "compare" && PR.yanmoCompare) PR.yanmoCompare.show(sub);
  }

  /* ---------- 一篇论文的卡片（搜索结果和候选清单共用） ---------- */
  const httpUrl = (u) => /^https?:\/\//i.test(u || "") ? u : "";
  const ref = (w) => w.arxiv || w.doi || httpUrl(w.pdf_url) || httpUrl(w.url) || w.title;

  function authorsText(s) {
    const names = String(s || "").split(/\s*,\s*/).filter(Boolean);
    return names.length > 3 ? PR.t("{names} 等 {n} 人", { names: names.slice(0, 3).join(", "), n: names.length }) : names.join(", ");
  }

  function workHtml(w, mode) {
    const link = httpUrl(w.url);
    const title = esc(w.title || PR.t("（没有标题）"));
    const meta = [authorsText(w.authors), w.year, w.venue].filter(Boolean).map((x) => esc(x)).join(" · ");
    const badges = [w.is_oa === true ? '<span class="yd-badge oa">' + PR.t("可免费下载") + "</span>" : "",
      typeof w.cited === "number" && w.kind !== "web" ? '<span class="yd-badge">' + PR.t("被引 {n}", { n: w.cited.toLocaleString() }) + "</span>" : "",
      w.arxiv ? '<span class="yd-badge">arXiv ' + esc(w.arxiv) + "</span>" : (w.doi ? '<span class="yd-badge">DOI ' + esc(w.doi) + "</span>" : ""),
      w.kind === "web" ? '<span class="yd-badge web">' + PR.t("网页文章") + "</span>" : ""].join("");
    const k = ' data-key="' + esc(w.key) + '"';
    const acts = [];
    if (w.in_library) acts.push('<a class="btn sm accent" href="/read/' + encodeURIComponent(w.in_library) + '">' + PR.icon("book", "sm") + PR.t("已在文献库，打开") + "</a>");
    else acts.push('<button class="btn sm accent" data-yd="import"' + k + ">" + PR.icon("upload", "sm") + PR.t("导入") + "</button>");
    if (mode === "find") {
      acts.push(w.candidate
        ? '<button class="btn sm line on" data-yd="uncand"' + k + ' title="' + PR.t("再点一下移出候选") + '">' + PR.icon("check", "sm") + PR.t("已在候选") + "</button>"
        : '<button class="btn sm line" data-yd="cand"' + k + ">" + PR.icon("plus", "sm") + PR.t("加入候选") + "</button>");
    }
    if (link) acts.push('<a class="btn sm line" href="' + esc(link) + '" target="_blank" rel="noopener">' + PR.icon("link", "sm") + PR.t("打开原文") + "</a>");
    if (mode === "cand") acts.push('<button class="btn sm line" data-yd="uncand"' + k + ">" + PR.icon("trash", "sm") + PR.t("移出候选") + "</button>");
    return '<article class="yd-card' + (w.in_library ? " in-lib" : "") + '"' + k + ">" +
      '<div class="yd-title">' + (link ? '<a href="' + esc(link) + '" target="_blank" rel="noopener">' + title + "</a>" : title) + "</div>" +
      (meta ? '<div class="yd-meta">' + meta + "</div>" : "") +
      (badges ? '<div class="yd-badges">' + badges + "</div>" : "") +
      (w.abstract ? '<details class="yd-abs"><summary>' + (w.kind === "web" ? PR.t("简介") : PR.t("摘要")) + "</summary><p>" + esc(w.abstract) + "</p></details>" : "") +
      (mode === "cand" ? '<textarea class="input yd-note" rows="2" maxlength="2000" data-key="' + esc(w.key) + '" placeholder="' + PR.t("备注：为什么想读、先看哪部分…") + '" aria-label="' + PR.t("备注") + '">' + esc(w.note || "") + "</textarea>" : "") +
      '<div class="yd-acts">' + acts.join("") + "</div></article>";
  }

  /* ---------- 查找论文 ---------- */
  function formHtml() {
    const opt = (v, label) => '<option value="' + v + '"' + (D.sort === v ? " selected" : "") + ">" + label + "</option>";
    return '<form class="yd-form" id="ydForm" role="search">' +
      '<input class="input yd-q" id="ydQ" type="search" required maxlength="300" value="' + esc(D.q) + '" placeholder="' + PR.t("主题、论文标题、作者、DOI 或 arXiv 编号") + '" aria-label="' + PR.t("搜索论文") + '">' +
      '<input class="input yd-year" id="ydFrom" inputmode="numeric" maxlength="4" value="' + esc(D.from) + '" placeholder="' + PR.t("起始年份") + '" aria-label="' + PR.t("起始年份") + '">' +
      '<span class="yd-dash">–</span>' +
      '<input class="input yd-year" id="ydTo" inputmode="numeric" maxlength="4" value="' + esc(D.to) + '" placeholder="' + PR.t("结束年份") + '" aria-label="' + PR.t("结束年份") + '">' +
      '<select class="input" id="ydSort" aria-label="' + PR.t("排序") + '">' + opt("relevance", PR.t("最相关")) + opt("date", PR.t("最新发表")) + opt("cited", PR.t("引用最多")) + "</select>" +
      '<label class="yb-check"><input type="checkbox" id="ydOa"' + (D.oa ? " checked" : "") + "> " + PR.t("只要能免费下载的") + "</label>" +
      '<button class="btn accent" type="submit">' + PR.icon("search", "sm") + PR.t("搜索") + "</button></form>" +
      '<div class="yd-source"><div class="yd-keybox" id="ydKeyBox"></div>' +
      '<p class="yd-privacy">' + PR.t("搜索词会发给 OpenAlex（公开的论文数据库；用不了时改用 Crossref），文献库里的内容不会发出去。") + "</p></div>" +
      '<div id="ydResults" aria-live="polite"></div>';
  }

  /* OpenAlex Key 状态：平时是一行很淡的文字，避免没搜就制造焦虑；限流或 Key 失效时由 resultsHtml 里的提示条提醒 */
  function keyBoxHtml() {
    if (D.key.has_key) {
      return '<span class="yd-key-state ok">' + PR.icon("check", "sm") + PR.t("OpenAlex Key 已填（{hint}）", { hint: esc(D.key.hint) }) + "</span>" +
        ' · <button class="yd-key-link" type="button" data-yd="key" id="ydKey">' + PR.t("更换或删除") + "</button>";
    }
    return '<span class="yd-key-state">' + PR.t("数据源 OpenAlex") + ' · <button class="yd-key-link" type="button" data-yd="key" id="ydKey">' + PR.t("填专属 Key") + "</button></span>";
  }

  function renderKey() {
    const box = $("#ydKeyBox");
    if (!box) return;
    box.classList.toggle("set", !!D.key.has_key);
    box.innerHTML = keyBoxHtml();
  }

  function resultsHtml() {
    if (D.loading && !D.results.length) return '<div class="yb-empty" role="status"><span class="spin"></span> ' + PR.t("正在搜索…") + "</div>";
    if (D.error && !D.results.length) return '<div class="yd-error">' + esc(D.error) + "</div>";
    if (!D.searched) return '<div class="yb-empty">' + PR.t("输入主题或论文标题开始找。觉得值得读的先“加入候选”，以后再导入。") + "</div>";
    // 因为额度用完或 Key 不对才改用 Crossref 的，提示里直接给“填 Key”按钮
    const fix = D.why === "budget" && !D.key.has_key ? PR.t("填 OpenAlex Key") : D.why === "key" ? PR.t("换一个 Key") : "";
    const notice = D.notice ? '<div class="yd-notice"><span>' + esc(D.notice) + "</span>" +
      (fix ? ' <button class="btn sm accent" type="button" data-yd="key">' + fix + "</button>" : "") + "</div>" : "";
    if (!D.results.length) {
      const direct = /^(arxiv:\s*)?\d{4}\.\d{4,5}(v\d+)?$|^(doi:\s*)?10\.\d{4,9}\//i.test(D.q.trim())
        ? ' <button class="btn sm accent" data-yd="import-q">' + PR.t("直接导入“{ref}”", { ref: esc(D.q.trim()) }) + "</button>" : "";
      return notice + '<div class="yb-empty">' + PR.t("没找到。换个说法，或者放宽年份试试。") + direct + "</div>";
    }
    const count = D.page === 1 && D.results.length === 1 && D.total <= 1 ? "" :
      '<div class="yd-count">' + PR.t("约 {n} 篇，按{sort}排", { n: Number(D.total || 0).toLocaleString(), sort: { relevance: PR.t("相关度"), date: PR.t("发表时间"), cited: PR.t("引用数") }[D.sort] || "" }) +
      (D.source && D.source !== "openalex" ? " · " + PR.t("来自 {source}", { source: D.source === "arxiv" ? "arXiv" : "Crossref" }) : "") + "</div>";
    const more = D.more ? '<button class="btn line yd-more" data-yd="more"' + (D.loading ? " disabled" : "") + ">" + (D.loading ? PR.t("正在加载…") : PR.t("加载更多")) + "</button>" : "";
    return notice + count + '<div class="yd-list">' + D.results.map((w) => workHtml(w, "find")).join("") + "</div>" +
      (D.error ? '<div class="yd-error">' + esc(D.error) + "</div>" : "") + more;
  }

  function renderFind() {
    const pane = $("#ybPaneFind");
    if (!$("#ydForm")) pane.innerHTML = formHtml();  // 表单只画一次，输入时不丢光标
    renderKey();
    $("#ydResults").innerHTML = resultsHtml();
  }

  function remember() {
    try { sessionStorage.setItem(SAVED, JSON.stringify({ q: D.q, from: D.from, to: D.to, oa: D.oa, sort: D.sort, page: D.page })); } catch (e) { /* 存不了就算了 */ }
  }

  async function search(page) {
    if (!D.q.trim() || D.loading) return;
    D.loading = true; D.error = "";
    if (page === 1) { D.results = []; D.searched = true; }
    renderFind();
    const qs = new URLSearchParams({ q: D.q.trim(), year_from: D.from.trim(), year_to: D.to.trim(), oa: D.oa ? "1" : "0", sort: D.sort, page: String(page) });
    try {
      const d = await PR.api("/api/yanmo/discover?" + qs);
      const seen = new Set(D.results.map((w) => w.key));
      D.results = page === 1 ? d.results : D.results.concat(d.results.filter((w) => !seen.has(w.key)));
      Object.assign(D, { total: d.total, page: d.page, source: d.source, notice: d.notice || "", why: d.why || "", key: d.key || D.key });
      D.more = !d.exact && d.results.length >= 20 && d.page < 50;
      remember();
    } catch (e) {
      D.error = PR.t("搜索失败：{msg}", { msg: e.message });
    }
    D.loading = false;
    renderFind();
  }

  /* 回到这一页时把上次的搜索补回来；当时加载了几页就补几页（服务端 10 分钟内有缓存，不会再问 OpenAlex）。
     打开“查找论文”时才补，只看看板就不发请求。 */
  async function restore() {
    const pages = D.restorePages;
    D.restorePages = 0;
    await search(1);
    for (let p = 2; p <= Math.min(pages, 10) && D.more && !D.error; p++) await search(p);
  }

  async function setKey(anchor) {
    const choose = async () => {
      const key = await PR.promptText({ title: PR.t("填 OpenAlex Key"), placeholder: PR.t("粘贴 Key"), max: 200, ok: PR.t("保存"),
        body: PR.t("Key 只存在这台电脑上，只用来向 OpenAlex 查论文。没有的话可以去 openalex.org 免费申请（要用邮箱注册）。不填也能搜，只是和同一网络的人共用每天的免费额度，用完了会改用 Crossref。") });
      if (key) save(key);
    };
    const save = async (key) => {
      try {
        D.key = await PR.api("/api/yanmo/discover/key", { method: "POST", body: { key } });
        PR.toast(key ? PR.t("已保存 OpenAlex Key") : PR.t("已删掉 OpenAlex Key"));
      } catch (e) {
        PR.toast(PR.t("保存失败：{msg}", { msg: esc(e.message) }));
      }
      if (D.tab === "find") renderFind();
    };
    if (!D.key.has_key) return choose();
    PR.menu(anchor || $("#ydKey"), [
      { label: PR.t("换一个 Key…"), fn: choose },
      { label: PR.t("删掉 Key"), fn: async () => {
        if (await PR.confirm({ title: PR.t("删掉 OpenAlex Key？"), body: PR.t("删掉以后搜索还能用，只是改用共用的免费额度。"), ok: PR.t("删除"), danger: true })) save("");
      } },
    ]);
  }

  /* ---------- 候选清单 ---------- */
  async function loadCands() {
    try {
      D.cands = (await PR.api("/api/yanmo/candidates")).items || [];
      D.candsLoaded = true;
    } catch (e) {
      if (!D.candsLoaded) { D.error = e.message; }
    }
    syncCands();
  }

  /* 候选清单变了：标签上的数字、搜索结果里“已在候选”的标记、清单本身都跟着变 */
  function syncCands() {
    const keys = new Set(D.cands.map((w) => w.key));
    D.results.forEach((w) => { w.candidate = keys.has(w.key); });
    $("#ybCandN").textContent = D.cands.length ? String(D.cands.length) : "";
    if (D.tab === "find" && $("#ydResults")) $("#ydResults").innerHTML = resultsHtml();
    if (D.tab === "candidates") renderCands();
  }

  function candsVisible() {
    const q = D.candQ.trim().toLowerCase();
    return D.cands.filter((w) => !(D.hideImported && w.in_library) &&
      (!q || [w.title, w.authors, w.venue, w.note, w.doi, w.arxiv].some((v) => String(v || "").toLowerCase().includes(q))));
  }

  function renderCands() {
    const pane = $("#ybPaneCands");
    if (!$("#ycaQ")) {
      pane.innerHTML = '<div class="yb-tools"><input class="input yb-q" type="search" id="ycaQ" placeholder="' + PR.t("筛选标题、作者、备注") + '" aria-label="' + PR.t("筛选标题、作者、备注") + '">' +
        '<label class="yb-check"><input type="checkbox" id="ycaHide"' + (D.hideImported ? " checked" : "") + "> " + PR.t("隐藏已导入的") + "</label>" +
        '<span class="grow"></span><span class="yd-count" id="ycaCount"></span></div>' +
        // 研墨：按网页链接、arXiv 编号或 DOI 加一篇进候选，读的时候再导入
        '<form class="yb-tools yc-url" id="ycUrlForm"><input class="input" id="ycUrl" type="text" maxlength="2000" placeholder="' + PR.t("贴网页链接、arXiv 编号或 DOI，先放进候选") + '" aria-label="' + PR.t("网页链接、arXiv 编号或 DOI") + '">' +
        '<button class="btn sm line" type="submit">' + PR.icon("plus", "sm") + PR.t("加入候选") + "</button></form>" +
        '<div id="ycaList"></div>';
    }
    const hideBox = $("#ycaHide");
    if (hideBox) hideBox.checked = !!D.hideImported;
    const imported = D.cands.filter((w) => w.in_library).length;
    $("#ycaCount").textContent = D.cands.length ? PR.t("{n} 篇候选，{m} 篇已导入", { n: D.cands.length, m: imported }) : "";
    const focused = document.activeElement?.classList.contains("yd-note") ? document.activeElement.dataset.key : "";
    if (focused) return;  // 正在写备注时不重画，免得打断输入
    const list = candsVisible();
    $("#ycaList").innerHTML = !D.candsLoaded ? '<div class="yb-empty" role="status"><span class="spin"></span> ' + PR.t("正在加载…") + "</div>"
      : !D.cands.length ? '<div class="yb-empty">' + PR.t("还没有候选。在“查找论文”里点“加入候选”，或在上面贴链接、arXiv 编号或 DOI，想读的先放在这里。") + "</div>"
      : !list.length ? '<div class="yb-empty">' + PR.t("没有符合筛选条件的候选。") + "</div>"
      : '<div class="yd-list">' + list.map((w) => workHtml(w, "cand")).join("") + "</div>";
  }

  async function candChange(body, okMsg) {
    let ok = false;
    try {
      D.cands = (await PR.api("/api/yanmo/candidates", { method: "POST", body })).items || [];
      D.candsLoaded = true;
      ok = true;
      if (okMsg) PR.toast(okMsg);
    } catch (e) {
      PR.toast(PR.t("保存失败：{msg}", { msg: esc(e.message) }));
    }
    syncCands();
    return ok;
  }

  const findWork = (key) => D.results.find((w) => w.key === key) || D.cands.find((w) => w.key === key);

  function importWork(w) {
    if (!w) return;
    const target = ref(w);
    if (!PR.yanmoQuickImport) { location.href = "/?import=" + encodeURIComponent(target); return; }
    PR.yanmoQuickImport(target, {
      title: w.title || "",
      onDone: (r) => {
        if (r && r.id) {
          w.in_library = r.id;
          const res = D.results.find((x) => x.key === w.key);
          if (res) res.in_library = r.id;
          const cand = D.cands.find((x) => x.key === w.key);
          if (cand) cand.in_library = r.id;
          if (D.tab === "find") renderFind();
          if (D.tab === "candidates") renderCands();
        }
        refreshMarks();
        if (PR.yanmoBoard) PR.yanmoBoard.load(true);
      },
    });
  }

  /* 从文献库导入完回来：重新对一下哪些已在文献库 */
  async function refreshMarks() {
    if (D.candsLoaded || D.tab === "candidates") loadCands();
    if (!D.results.length) return;
    try {
      const d = await PR.api("/api/yanmo/discover/mark", { method: "POST", body: { works: D.results } });
      const byKey = new Map(d.results.map((w) => [w.key, w]));
      D.results.forEach((w) => { const m = byKey.get(w.key); if (m) { w.in_library = m.in_library; w.candidate = m.candidate; } });
      if (D.tab === "find") renderFind();
    } catch (e) { /* 下次再对 */ }
  }

  /* ---------- 事件 ---------- */
  document.addEventListener("click", (e) => {
    const tab = e.target.closest(".yb-tab");
    if (tab) return showTab(tab.dataset.tab);
    const a = e.target.closest("[data-yd]");
    if (!a) return;
    const act = a.dataset.yd, w = a.dataset.key ? findWork(a.dataset.key) : null;
    if (act === "import") importWork(w);
    else if (act === "import-q") {
      const q = D.q.trim();
      if (!q) return;
      if (PR.yanmoQuickImport) {
        PR.yanmoQuickImport(q, {
          onDone: () => {
            refreshMarks();
            if (PR.yanmoBoard) PR.yanmoBoard.load(true);
          },
        });
      } else {
        location.href = "/?import=" + encodeURIComponent(q);
      }
    }
    else if (act === "cand" && w) candChange({ action: "add", work: w }, PR.t("已加入候选清单"));
    else if (act === "uncand" && w) candChange({ action: "remove", key: w.key }, PR.t("已移出候选清单"));
    else if (act === "more") search(D.page + 1);
    else if (act === "key") setKey(a);
  });
  document.addEventListener("keydown", (e) => {
    const tab = e.target.closest?.(".yb-tab");
    if (!tab || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    const names = Object.keys(TABS), at = names.indexOf(tab.dataset.tab);
    showTab(names[(at + (e.key === "ArrowLeft" ? names.length - 1 : 1)) % names.length], true);
  });
  document.addEventListener("submit", async (e) => {
    if (e.target.id === "ycUrlForm") {  // 研墨：按网页链接、arXiv 编号或 DOI 加入候选
      e.preventDefault();
      const input = $("#ycUrl"), raw = input.value.trim();
      const isPaper = PAPER_REF.test(raw);
      if (!isPaper && !/^https?:\/\/\S+$/i.test(raw)) {
        PR.toast(PR.t("请输入网页链接（http/https）、arXiv 编号或 DOI。"));
        return;
      }
      const btn = e.target.querySelector("button");
      btn.disabled = true; input.disabled = true;
      let ok = false;
      try {
        if (isPaper) {
          const d = await PR.api("/api/yanmo/discover?" + new URLSearchParams({ q: raw }));
          const w = d.results && d.results[0];
          if (!w) PR.toast(PR.t("没查到这篇论文，核对一下 arXiv 编号或 DOI 再试。"));
          else ok = await candChange({ action: "add", work: w }, PR.t("已加入候选清单"));
        } else {
          ok = await candChange({ action: "add-url", url: raw }, PR.t("已加入候选清单"));
        }
      } catch (err) {
        PR.toast(PR.t("搜索失败：{msg}", { msg: esc(err.message) }));
      }
      btn.disabled = false; input.disabled = false;
      if (ok) input.value = "";
      input.focus();
      return;
    }
    if (e.target.id !== "ydForm") return;
    e.preventDefault();
    Object.assign(D, { q: $("#ydQ").value, from: $("#ydFrom").value, to: $("#ydTo").value, oa: $("#ydOa").checked, sort: $("#ydSort").value });
    search(1);
  });
  document.addEventListener("input", (e) => {
    if (e.target.id === "ycaQ") { D.candQ = e.target.value; renderCands(); }
  });
  document.addEventListener("change", (e) => {
    if (e.target.id === "ycaHide") { D.hideImported = e.target.checked; if (PR.ls) PR.ls.set("yanmo-cand-hide-imported", D.hideImported); renderCands(); }
    else if (e.target.classList?.contains("yd-note")) {
      const w = D.cands.find((x) => x.key === e.target.dataset.key);
      if (w && w.note !== e.target.value.trim()) { w.note = e.target.value.trim(); candChange({ action: "note", key: w.key, note: w.note }, PR.t("备注已保存")); }
    }
  });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refreshMarks(); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) refreshMarks(); });
  window.addEventListener("hashchange", () => showTab(location.hash.slice(1)));

  PR.yanmoDiscover = { state: D, showTab, workHtml, ref, keyBoxHtml, resultsHtml, renderCands, candsVisible, refreshMarks };  // 给测试用
  PR.api("/api/yanmo/discover/key").then((k) => { D.key = k; renderKey(); }).catch(() => {});
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem(SAVED) || "null"); } catch (e) { saved = null; }
  if (saved && typeof saved.q === "string" && saved.q.trim()) {
    Object.assign(D, { q: saved.q, from: String(saved.from || ""), to: String(saved.to || ""), oa: !!saved.oa, sort: saved.sort || "relevance", restorePages: Number(saved.page) || 1 });
  }
  let tab = location.hash.slice(1);
  try {  // 换界面语言会刷新页面、去掉锚点（yanmo-lang.js），回到换语言前的标签页
    const kept = JSON.parse(sessionStorage.getItem("yanmo-lang-hash") || "null");
    sessionStorage.removeItem("yanmo-lang-hash");
    if (!tab && kept && kept.path === location.pathname) tab = String(kept.hash || "").slice(1);
  } catch (e) { /* 没记下就看锚点 */ }
  loadCands();
  showTab(tab);
})(window.PR);

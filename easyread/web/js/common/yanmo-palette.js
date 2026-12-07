/* 研墨：⌘K / Ctrl+K 命令面板（文献库、科研看板、阅读页共用）。
   - 支持搜论文、跳转页面与看板视图、打开设置分页、执行常用操作。
   - 各页通过 PR.yanmoPalette.add([...]) 注册命令；离线单文件与演示模式不启用。 */
(function (PR) {
  "use strict";
  if (!PR) return;

  const esc = PR.esc || ((s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"));
  const t = PR.t || ((s) => String(s));
  const available = () =>
    location.protocol !== "file:" &&
    !(PR.store && PR.store.mode && PR.store.mode !== "server") &&
    !(PR.state && PR.state.demo);

  const MAX_PAPERS = 8;
  const GROUP_ORDER = ["paper", "nav", "settings", "action"];
  const GROUP_LABELS = () => ({
    paper: t("论文"),
    nav: t("跳转"),
    settings: t("设置"),
    action: t("操作"),
  });

  function canonicalGroup(g) {
    if (!g) return "action";
    if (GROUP_ORDER.includes(g)) return g;
    const labels = GROUP_LABELS();
    for (const k of GROUP_ORDER) {
      if (g === labels[k]) return k;
    }
    if (g === "papers") return "paper";
    if (g === "actions") return "action";
    return String(g);
  }

  function groupRank(g) {
    const idx = GROUP_ORDER.indexOf(g);
    return idx >= 0 ? idx : GROUP_ORDER.length;
  }

  function groupTitle(g) {
    return GROUP_LABELS()[g] || g;
  }

  /* 匹配打分（纯函数）：label 开头匹配(4) > label 包含(3) > keywords 包含(2) > 顺序模糊匹配(1) > 不匹配(0) */
  function score(query, label, keywords) {
    const q = String(query == null ? "" : query).trim().toLowerCase();
    if (!q) return 1;
    const lbl = String(label == null ? "" : label).toLowerCase();
    if (lbl.startsWith(q)) return 4;
    if (lbl.includes(q)) return 3;
    const kw = Array.isArray(keywords)
      ? keywords.filter(Boolean).join(" ").toLowerCase()
      : String(keywords == null ? "" : keywords).toLowerCase();
    if (kw && kw.includes(q)) return 2;
    const compact = q.replace(/\s+/g, "");
    if (!compact || !lbl) return 0;
    let pos = 0;
    for (let i = 0; i < compact.length; i++) {
      const found = lbl.indexOf(compact[i], pos);
      if (found < 0) return 0;
      pos = found + 1;
    }
    return 1;
  }

  function resolveText(v) {
    return typeof v === "function" ? String(v() || "") : String(v || "");
  }

  /* ---------- 命令注册表 ---------- */
  const registry = [];
  let seq = 0;

  function add(list) {
    const arr = Array.isArray(list) ? list : (list ? [list] : []);
    for (const item of arr) {
      if (!item || !item.id || typeof item.run !== "function") continue;
      const idx = registry.findIndex((x) => x.id === item.id);
      const rec = {
        id: String(item.id),
        group: canonicalGroup(item.group),
        label: item.label,
        hint: item.hint || "",
        keywords: item.keywords || "",
        when: typeof item.when === "function" ? item.when : null,
        run: item.run,
        order: idx >= 0 ? registry[idx].order : seq++,
      };
      if (idx >= 0) registry[idx] = rec;
      else registry.push(rec);
    }
  }

  /* ---------- 论文数据与打开 ---------- */
  let cachedPapers = null;
  let papersPromise = null;

  function openPaper(id) {
    if (PR.lib && typeof PR.lib.openReader === "function") return PR.lib.openReader(id);
    const url = "/read/" + encodeURIComponent(id);
    if (PR.openPaperTab) return PR.openPaperTab(url);
    if (PR.navigate) return PR.navigate(url);
    location.href = url;
  }

  function goUrl(url) {
    if (PR.navigate) return PR.navigate(url);
    location.href = url;
  }

  function currentPapers() {
    if (PR.lib && Array.isArray(PR.lib.items)) {
      return PR.lib.items.filter((i) => i && i.id && !i.load_error);
    }
    return Array.isArray(cachedPapers) ? cachedPapers : [];
  }

  function ensurePapers() {
    if (PR.lib && Array.isArray(PR.lib.items)) return Promise.resolve(currentPapers());
    if (cachedPapers !== null) return Promise.resolve(cachedPapers);
    if (!papersPromise && PR.api) {
      papersPromise = PR.api("/api/library").then((d) => {
        if (d && d.token && !PR.token) PR.token = d.token;
        cachedPapers = Array.isArray(d && d.items) ? d.items.filter((i) => i && i.id && !i.load_error) : [];
        if (isOpen && currentQuery()) renderList();
        return cachedPapers;
      }).catch(() => {
        papersPromise = null;
        return [];
      });
    }
    return papersPromise || Promise.resolve([]);
  }

  function paperMainTitle(item) {
    if (PR.titles) return PR.titles(item).main;
    return item.display_title || item.title_zh || item.title_en || item.id || "";
  }

  function scorePaper(q, item) {
    const main = paperMainTitle(item);
    const kw = [item.authors, item.year, item.source_type === "web" ? t("网页文章") + " web" : ""].filter(Boolean).join(" ");
    let best = score(q, main, kw);
    const others = [item.display_title, item.title_zh, item.title_en];
    for (const alt of others) {
      if (alt && alt !== main) {
        const s = score(q, alt, "");
        if (s > best) best = s;
      }
    }
    return best >= 2 ? best : 0;  // 论文标题长，按顺序的模糊匹配几乎都能中，只认连续包含
  }

  function matchAll(rawQuery) {
    const q = String(rawQuery == null ? "" : rawQuery).trim();
    const byGroup = new Map();

    const pushItem = (g, item) => {
      let bucket = byGroup.get(g);
      if (!bucket) { bucket = { group: g, rank: groupRank(g), best: 0, items: [] }; byGroup.set(g, bucket); }
      if (item.score > bucket.best) bucket.best = item.score;
      bucket.items.push(item);
    };

    // 输入为空时不列论文，只列命令
    if (q) {
      const papers = currentPapers();
      const hits = [];
      for (let i = 0; i < papers.length; i++) {
        const p = papers[i];
        const s = scorePaper(q, p);
        if (s > 0) {
          hits.push({
            id: "paper:" + p.id,
            group: "paper",
            label: paperMainTitle(p),
            hint: p.source_type === "web" ? t("网页文章") : (p.year ? String(p.year) : ""),
            score: s,
            order: i,
            run: () => openPaper(p.id),
          });
        }
      }
      hits.sort((a, b) => (b.score - a.score) || (a.order - b.order));
      for (const h of hits.slice(0, MAX_PAPERS)) pushItem("paper", h);
    }

    for (const cmd of registry) {
      if (cmd.when && !cmd.when()) continue;
      const label = resolveText(cmd.label);
      const kw = resolveText(cmd.keywords);
      const s = q ? score(q, label, kw) : 1;
      if (s <= 0) continue;
      pushItem(cmd.group, {
        id: cmd.id,
        group: cmd.group,
        label,
        hint: resolveText(cmd.hint),
        score: s,
        order: cmd.order,
        run: cmd.run,
      });
    }

    const groups = Array.from(byGroup.values());
    for (const g of groups) {
      g.items.sort((a, b) => (b.score - a.score) || (a.order - b.order));
    }
    groups.sort((a, b) => (b.best - a.best) || (a.rank - b.rank));

    const flat = [];
    for (const g of groups) {
      for (const item of g.items) flat.push(item);
    }
    return { groups, flat };
  }

  /* ---------- 面板界面 ---------- */
  let backdrop = null;
  let inputEl = null;
  let listEl = null;
  let isOpen = false;
  let prevFocus = null;
  let currentItems = [];
  let activeIdx = 0;
  let downInside = false;

  const currentQuery = () => (inputEl ? inputEl.value : "");

  function ensureDom() {
    if (backdrop) return backdrop;
    backdrop = document.createElement("div");
    backdrop.id = "yanmoPalette";
    backdrop.className = "dialog-backdrop yp-backdrop";
    backdrop.innerHTML =
      '<div class="dialog yp-dialog" role="dialog" aria-modal="true" aria-label="' + esc(t("命令面板")) + '">' +
        '<div class="yp-head">' +
          '<span class="yp-icon" aria-hidden="true">' + (PR.icon ? PR.icon("search", "sm") : "") + "</span>" +
          '<input id="ypInput" class="yp-input" type="search" role="combobox" aria-expanded="true" aria-controls="ypList" aria-autocomplete="list" autocomplete="off" spellcheck="false" placeholder="' + esc(t("搜论文、设置、操作…")) + '" aria-label="' + esc(t("搜论文、设置、操作…")) + '">' +
          '<kbd class="yp-esc" aria-hidden="true">Esc</kbd>' +
        "</div>" +
        '<div id="ypList" class="yp-list" role="listbox" aria-label="' + esc(t("搜索结果")) + '"></div>' +
      "</div>";
    document.body.appendChild(backdrop);
    inputEl = backdrop.querySelector("#ypInput");
    listEl = backdrop.querySelector("#ypList");

    inputEl.addEventListener("input", () => {
      activeIdx = 0;
      renderList();
    });

    backdrop.addEventListener("pointerdown", (e) => {
      downInside = e.target !== backdrop;
    });
    backdrop.addEventListener("click", (e) => {
      const wasInside = downInside;
      downInside = false;
      if (e.target === backdrop && !wasInside) { close(); return; }
      const opt = e.target && e.target.closest ? e.target.closest("[data-yp-idx]") : null;
      if (opt) runAt(Number(opt.dataset.ypIdx));
    });

    listEl.addEventListener("mousemove", (e) => {
      const opt = e.target && e.target.closest ? e.target.closest("[data-yp-idx]") : null;
      if (!opt) return;
      const idx = Number(opt.dataset.ypIdx);
      if (Number.isInteger(idx) && idx !== activeIdx) setActive(idx, false);
    });
    return backdrop;
  }

  function updateAriaActive() {
    if (!inputEl) return;
    if (currentItems.length && activeIdx >= 0 && activeIdx < currentItems.length) {
      inputEl.setAttribute("aria-activedescendant", "yp-opt-" + activeIdx);
    } else {
      inputEl.removeAttribute("aria-activedescendant");
    }
  }

  function setActive(next, scroll) {
    if (!currentItems.length) {
      activeIdx = 0;
      updateAriaActive();
      return;
    }
    const clamped = Math.max(0, Math.min(currentItems.length - 1, next));
    activeIdx = clamped;
    if (listEl && listEl.querySelectorAll) {
      const opts = listEl.querySelectorAll("[data-yp-idx]");
      for (let i = 0; i < opts.length; i++) {
        const el = opts[i];
        const on = Number(el.dataset.ypIdx) === clamped;
        el.classList.toggle("active", on);
        el.setAttribute("aria-selected", on ? "true" : "false");
        if (on && scroll && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
      }
    }
    updateAriaActive();
  }

  function renderList() {
    if (!listEl) return;
    const { groups, flat } = matchAll(currentQuery());
    currentItems = flat;
    if (!flat.length) {
      activeIdx = 0;
      listEl.innerHTML = '<div class="yp-empty">' + esc(t("没有匹配的结果")) + "</div>";
      updateAriaActive();
      return;
    }
    if (activeIdx >= flat.length) activeIdx = 0;
    let html = "";
    let idx = 0;
    for (const g of groups) {
      html += '<div class="yp-group" role="presentation">' + esc(groupTitle(g.group)) + "</div>";
      for (const item of g.items) {
        const on = idx === activeIdx;
        html += '<div id="yp-opt-' + idx + '" class="yp-opt' + (on ? " active" : "") + '" role="option" aria-selected="' + (on ? "true" : "false") + '" data-yp-idx="' + idx + '">' +
          '<span class="yp-label">' + esc(item.label) + "</span>" +
          (item.hint ? '<span class="yp-hint">' + esc(item.hint) + "</span>" : "") +
          "</div>";
        idx++;
      }
    }
    listEl.innerHTML = html;
    updateAriaActive();
  }

  function runAt(idx) {
    const item = currentItems[idx];
    if (!item) return;
    close();
    item.run();
  }

  function otherDialogOpen() {
    if (!document.querySelector) return false;
    return !!(document.querySelector(".dialog-backdrop.open") || document.querySelector("dialog[open]"));
  }

  function open() {
    if (!available()) return false;
    if (isOpen) { if (inputEl && inputEl.focus) inputEl.focus(); return true; }
    if (otherDialogOpen()) return false;
    prevFocus = document.activeElement || null;
    ensureDom();
    isOpen = true;
    activeIdx = 0;
    inputEl.value = "";
    backdrop.classList.add("open");
    renderList();
    ensurePapers();
    if (inputEl && inputEl.focus) inputEl.focus();
    return true;
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    if (backdrop) backdrop.classList.remove("open");
    const target = prevFocus;
    prevFocus = null;
    if (target && target.isConnected !== false && typeof target.focus === "function") {
      target.focus();
    }
  }

  function toggle() {
    if (isOpen) close();
    else open();
  }

  function onKeyDown(e) {
    if (!available()) return;
    if (e.isComposing || e.keyCode === 229) return;
    const k = String(e.key || "").toLowerCase();
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && k === "k") {
      if (isOpen) {
        e.preventDefault();
        e.stopImmediatePropagation?.();
        close();
      } else if (!otherDialogOpen()) {
        e.preventDefault();
        e.stopImmediatePropagation?.();
        open();
      }
      return;
    }
    if (!isOpen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      setActive(activeIdx + 1, true);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      setActive(activeIdx - 1, true);
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      runAt(activeIdx);
    }
  }

  if (available() && document.addEventListener) {
    document.addEventListener("keydown", onKeyDown, true);
  }

  /* ---------- 各页内置命令 ---------- */
  const isLibrary = () => !!(PR.lib || location.pathname === "/" || location.pathname === "/index.html");
  const isResearch = () => !!(PR.yanmoBoard || PR.yanmoDiscover || location.pathname === "/research");
  const isReader = () => !!(PR.state && PR.state.paper) || String(location.pathname || "").startsWith("/read/");
  const curResearchTab = () => (PR.yanmoDiscover && PR.yanmoDiscover.state && PR.yanmoDiscover.state.tab) || "board";
  const hasSettingsDlg = () => !!(PR.openSettings && PR.settingsTabs && PR.$ && PR.$("#settingsDlg"));
  const isMac = () => typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent || "");

  function curThemePref() {
    if (PR.prefs && PR.prefs.theme) return PR.prefs.theme;
    const p = PR.ls ? PR.ls.get("easyread-prefs", {}) : {};
    return (p && p.theme) || "auto";
  }

  async function setLang(lang) {
    if (typeof PR.yanmoSetLang === "function") return PR.yanmoSetLang(lang);
    if (lang === PR.lang) return;
    try {
      await PR.api("/api/prefs", { method: "POST", body: { ui: { lang } } });
      PR.yanmoSync?.announce({ lang });
      location.reload();
    } catch (err) {
      PR.toast?.(t("保存失败：{msg}", { msg: esc(err.message) }));
    }
  }

  function registerDefaults() {
    // 跳转：文献库与科研看板及各视图（当前所在页不列）
    const switchResearch = (tab) => {
      if (isResearch() && PR.yanmoDiscover && typeof PR.yanmoDiscover.showTab === "function") {
        PR.yanmoDiscover.showTab(tab);
      } else {
        goUrl(tab === "board" ? "/research" : "/research#" + tab);
      }
    };

    add([
      {
        id: "nav-library",
        group: "nav",
        label: () => t("文献库"),
        keywords: "library home papers 文献库 首页",  // i18n-ok 搜索别名
        when: () => isResearch(),
        run: () => goUrl("/"),
      },
      {
        id: "nav-research-board",
        group: "nav",
        label: () => (isResearch() ? t("阅读看板") : t("科研看板")),
        hint: () => (isResearch() ? t("科研看板") : ""),
        keywords: "research board kanban 科研看板 阅读看板 看板",  // i18n-ok 搜索别名
        when: () => !(isResearch() && curResearchTab() === "board"),
        run: () => switchResearch("board"),
      },
      {
        id: "nav-research-find",
        group: "nav",
        label: () => t("查找论文"),
        hint: () => t("科研看板"),
        keywords: "discover search find openalex crossref 找论文 查找",  // i18n-ok 搜索别名
        when: () => !(isResearch() && curResearchTab() === "find"),
        run: () => switchResearch("find"),
      },
      {
        id: "nav-research-candidates",
        group: "nav",
        label: () => t("候选清单"),
        hint: () => t("科研看板"),
        keywords: "candidates wishlist queue 候选 待读",  // i18n-ok 搜索别名
        when: () => !(isResearch() && curResearchTab() === "candidates"),
        run: () => switchResearch("candidates"),
      },
      {
        id: "nav-research-path",
        group: "nav",
        label: () => t("阅读路径"),
        hint: () => t("科研看板"),
        keywords: "reading path roadmap order 路径 顺序",  // i18n-ok 搜索别名
        when: () => !(isResearch() && curResearchTab() === "path"),
        run: () => switchResearch("path"),
      },
      {
        id: "nav-research-compare",
        group: "nav",
        label: () => t("跨论文比较"),
        hint: () => t("科研看板"),
        keywords: "compare comparison matrix report 比较 对比",  // i18n-ok 搜索别名
        when: () => !(isResearch() && curResearchTab() === "compare"),
        run: () => switchResearch("compare"),
      },
    ]);

    // 设置：各分页（以 settings.js 的 ALL_TABS 为准）
    const SETTING_DEFS = [
      ["chat", () => t("模型"), "models model api engine ai chat translate llm 模型 设置 settings"],  // i18n-ok 搜索别名
      ["reading", () => t("阅读"), "reading typography font theme language layout 排版 阅读 设置 settings"],  // i18n-ok 搜索别名
      ["mineru", () => t("PDF 解析"), "pdf parse mineru ocr layout 解析 设置 settings"],  // i18n-ok 搜索别名
      ["library", () => t("侧边栏"), "sidebar library navigation 侧栏 侧边栏 设置 settings"],  // i18n-ok 搜索别名
      ["cloud", () => t("云文献库"), "cloud sync folder migrate zotero 云 迁移 设置 settings"],  // i18n-ok 搜索别名
      ["web", () => t("网页文章"), "web article blog fxtwitter twitter x bookmarklet 网页 设置 settings"],  // i18n-ok 搜索别名
      ["obsidian", "Obsidian", "obsidian vault export markdown notes 导出 设置 settings"],  // i18n-ok 搜索别名
      ["keys", () => t("快捷键"), "shortcuts keybindings hotkeys keys 键位 快捷键 设置 settings"],  // i18n-ok 搜索别名
    ];
    add(SETTING_DEFS.map(([tab, label, keywords]) => ({
      id: "settings-" + tab,
      group: "settings",
      label,
      keywords,
      when: () => (hasSettingsDlg() ? !!PR.settingsTabs[tab] : true),
      run: () => (hasSettingsDlg() ? PR.openSettings(tab) : goUrl("/?settings=" + encodeURIComponent(tab))),
    })));

    // 操作：通用 + 文献库 + 阅读页
    add([
      {
        id: "act-import",
        group: "action",
        label: () => t("导入论文或网页文章…"),
        keywords: "import pdf arxiv doi url web add 上传 添加 导入",  // i18n-ok 搜索别名
        run: () => (typeof PR.openImport === "function" ? PR.openImport() : goUrl("/?import=")),
      },
      {
        id: "act-ask-library",
        group: "action",
        label: () => t("问文献库"),
        keywords: "ask library ai chat question 问文献库 问答 对话",  // i18n-ok 搜索别名
        when: () => !!(PR.yanmoAsk && typeof PR.yanmoAsk.open === "function"),
        run: () => PR.yanmoAsk.open(),
      },
      {
        id: "act-tasks",
        group: "action",
        label: () => t("任务监控"),
        keywords: "tasks jobs background progress queue monitor 后台任务 任务",  // i18n-ok 搜索别名
        when: () => !!(PR.yanmoTasks && typeof PR.yanmoTasks.open === "function"),
        run: () => PR.yanmoTasks.open(),
      },
      // 阅读页专属操作
      {
        id: "act-ink",
        group: "action",
        label: () => t("打开或关闭手写"),
        keywords: "ink draw pen handwrite 手写 画笔 批注",  // i18n-ok 搜索别名
        when: () => typeof PR.toggleInk === "function",
        run: () => PR.toggleInk(),
      },
      {
        id: "act-find",
        group: "action",
        label: () => t("查找"),
        hint: () => (isMac() ? "⌘F" : "Ctrl+F"),
        keywords: "find search in page 搜索 查找",  // i18n-ok 搜索别名
        when: () => typeof PR.openFind === "function",
        run: () => PR.openFind(),
      },
      {
        id: "act-export-notes",
        group: "action",
        label: () => t("导出笔记"),
        keywords: "export notes markdown obsidian 导出 笔记",  // i18n-ok 搜索别名
        when: () => typeof PR.openExport === "function",
        run: () => PR.openExport(),
      },
      {
        id: "act-chat",
        group: "action",
        label: () => t("问 AI"),
        keywords: "ask ai chat assistant 对话 提问 问 AI",  // i18n-ok 搜索别名
        when: () => typeof PR.toggleChat === "function" && (!PR.feature || PR.feature("chat")) && (!PR.chatView || !!PR.chatView()),
        run: () => PR.toggleChat(true),
      },
      {
        id: "act-analysis-deep",
        group: "action",
        label: () => t("AI 剖析"),
        keywords: "ai analysis deep review 剖析 深度剖析 审稿",  // i18n-ok 搜索别名
        when: () => !!(PR.yanmoAnalysis && typeof PR.yanmoAnalysis.open === "function"),
        run: () => PR.yanmoAnalysis.open("deep"),
      },
      {
        id: "act-analysis-map",
        group: "action",
        label: () => t("AI 导图"),
        keywords: "ai mindmap map outline 导图 思维导图 大纲",  // i18n-ok 搜索别名
        when: () => !!(PR.yanmoAnalysis && typeof PR.yanmoAnalysis.open === "function"),
        run: () => PR.yanmoAnalysis.open("map"),
      },
      {
        id: "act-analysis-marks",
        group: "action",
        label: () => t("智能划线"),
        keywords: "ai smart highlights marks 划线 重点",  // i18n-ok 搜索别名
        when: () => !!(PR.yanmoAnalysis && typeof PR.yanmoAnalysis.open === "function"),
        run: () => PR.yanmoAnalysis.open("marks"),
      },
      {
        id: "act-back-library",
        group: "action",
        label: () => t("回到文献库"),
        keywords: "back library home papers 文献库 返回",  // i18n-ok 搜索别名
        when: () => isReader(),
        run: () => {
          const back = PR.$ && PR.$("#backBtn");
          goUrl((back && back.getAttribute && back.getAttribute("href")) || "/");
        },
      },
      // 主题
      {
        id: "act-theme-light",
        group: "action",
        label: () => t("主题：浅色"),
        hint: () => (curThemePref() === "light" ? t("当前使用") : ""),
        keywords: "theme light day mode 浅色 亮色 主题",  // i18n-ok 搜索别名
        when: () => typeof PR.setTheme === "function",
        run: () => PR.setTheme("light"),
      },
      {
        id: "act-theme-dark",
        group: "action",
        label: () => t("主题：深色"),
        hint: () => (curThemePref() === "dark" ? t("当前使用") : ""),
        keywords: "theme dark night mode 深色 暗色 夜间 主题",  // i18n-ok 搜索别名
        when: () => typeof PR.setTheme === "function",
        run: () => PR.setTheme("dark"),
      },
      {
        id: "act-theme-auto",
        group: "action",
        label: () => t("主题：跟随系统"),
        hint: () => (curThemePref() === "auto" ? t("当前使用") : ""),
        keywords: "theme auto system 跟随系统 自动 主题",  // i18n-ok 搜索别名
        when: () => typeof PR.setTheme === "function",
        run: () => PR.setTheme("auto"),
      },
      // 界面语言（用各自语言原名，不翻译）
      {
        id: "act-lang-zh",
        group: "action",
        label: "简体中文",  // i18n-ok
        hint: () => (PR.lang === "zh" ? t("当前使用") : t("界面语言")),
        keywords: "language 语言 chinese simplified 简中 zh",  // i18n-ok 搜索别名
        run: () => setLang("zh"),
      },
      {
        id: "act-lang-zh-hant",
        group: "action",
        label: "繁體中文",  // i18n-ok
        hint: () => (PR.lang === "zh-Hant" ? t("当前使用") : t("界面语言")),
        keywords: "language 语言 chinese traditional 繁体 繁中 zh-hant",  // i18n-ok 搜索别名
        run: () => setLang("zh-Hant"),
      },
      {
        id: "act-lang-en",
        group: "action",
        label: "English",  // i18n-ok
        hint: () => (PR.lang === "en" ? t("当前使用") : t("界面语言")),
        keywords: "language 语言 英文 英语 en",  // i18n-ok 搜索别名
        run: () => setLang("en"),
      },
    ]);
  }

  if (available()) registerDefaults();

  PR.yanmoPalette = {
    available,
    add,
    open,
    close,
    toggle,
    isOpen: () => isOpen,
    _score: score,
    _match: matchAll,
  };
})(window.PR);

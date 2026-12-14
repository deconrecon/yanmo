/* Web articles keep their DOM/CSS in a scriptless frame and share the reader's
   selection, annotation, editor, notes and AI actions through stable block ids. */
(function (PR) {
  "use strict";
  const S = PR.state;
  const isWeb = () => S.paper?.meta?.source_type === "web";
  let frame, layout, nativeMode = true, pendingPosition, loaded = false, dirty = false, resizing = false, lastView, lastOrder;
  let snapshotVersion = 0;  // 研墨：重载快照时加版本参数绕过缓存
  const runs = new Map(), hosts = new Map(), editors = new Map(), codeRoots = new Map();
  const doc = () => loaded ? frame.contentDocument : null;
  const selection = () => doc()?.getSelection();
  const rootsFor = (id, side) => side === "en" && codeRoots.has(id) ? [codeRoots.get(id)] : (PR.blockById[id]?.web_runs || [])
    .map(r => runs.get(r.id)?.[side]).filter(Boolean);

  // Only YanMo's own nodes are styled; the site's layout and assets stay intact.
  const FRAME_STYLE = `
    [data-easyread-run] { display:contents }
    [data-easyread-side][hidden] { display:none!important }
    [data-easyread-document] mark.hl { color:inherit; border:0; border-radius:2px; padding:.06em 0; cursor:pointer; background:#f8e6a1 }
    [data-easyread-document] mark.hl.c-green { background:#c8e3b5 }
    [data-easyread-document] mark.hl.c-blue { background:#bedcf2 }
    [data-easyread-document] mark.hl.c-pink { background:#f2c8d9 }
    [data-easyread-document] mark.hl.s-ul { background:transparent; box-shadow:inset 0 -2.5px #d4a52b }
    [data-easyread-document] mark.hl.s-ul.c-green { box-shadow:inset 0 -2.5px #73a354 }
    [data-easyread-document] mark.hl.s-ul.c-blue { box-shadow:inset 0 -2.5px #5c9dc5 }
    [data-easyread-document] mark.hl.s-ul.c-pink { box-shadow:inset 0 -2.5px #c985a0 }
    [data-easyread-document] mark.hl.agent { background:transparent; box-shadow:inset 0 -2px #6695a5 }
    [data-easyread-document] [data-easyread-mirror] { text-decoration:underline dotted #9c995c; text-underline-offset:4px; cursor:pointer }
    [data-easyread-block].current { outline:1px dashed #7195a0; outline-offset:5px }
    [data-easyread-block].flash { animation:er-flash 1s ease-out }
    @keyframes er-flash { from { background:#f8e6a1 } to { background:transparent } }
    [data-easyread-pin] { display:inline-block; margin-left:6px; padding:0 5px; border:1px solid #a5b9c0; border-radius:8px; font:11px/1.5 sans-serif; color:#315f70; background:#eef5f5; cursor:pointer }
    [data-easyread-editor] { display:block; margin:14px 0; padding:12px; background:#faf8f3; color:#262622; border:1px solid #c1bbb0; border-radius:8px; font:14px/1.6 sans-serif }
    [data-easyread-editor] textarea { display:block; box-sizing:border-box; width:100%; min-height:160px; padding:10px; color:#262622; background:#fff; border:1px solid #bbb; font:16px/1.7 sans-serif; resize:vertical }
    [data-easyread-editor] .editor-bar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:8px }
    [data-easyread-editor] button { cursor:pointer; border:1px solid #bbb; padding:4px 12px; border-radius:5px; background:#fff; color:#262622 }
    [data-easyread-document]::highlight(reader-find) { background:#f8e6a1 }
    [data-easyread-document]::highlight(reader-find-active) { background:#efad5b }
    [data-easyread-document]::highlight(ym-yellow) { background-color:rgba(248, 230, 161, .45); text-decoration:underline dashed #d4a52b }
    [data-easyread-document]::highlight(ym-green) { background-color:rgba(200, 227, 181, .45); text-decoration:underline dashed #73a354 }
    [data-easyread-document]::highlight(ym-blue) { background-color:rgba(190, 220, 242, .45); text-decoration:underline dashed #5c9dc5 }
    [data-easyread-document]::highlight(ym-pink) { background-color:rgba(242, 200, 217, .45); text-decoration:underline dashed #c985a0 }
    [data-easyread-document]::highlight(ym-focus) { background-color:rgba(248, 230, 161, .85) }
    html[data-easyread-document], html[data-easyread-document] body { overscroll-behavior:auto!important; overscroll-behavior-y:auto!important }
    html[data-easyread-document] { overflow-y:hidden!important }
    html[data-easyread-hide-comments] .yx-comments { display:none!important }
    [data-easyread-comments-bar] { display:flex; align-items:center; gap:10px; margin:16px 0 8px; padding:6px 0; font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; color:inherit; opacity:.78 }
    [data-easyread-comments-bar] [hidden] { display:none!important }
    [data-easyread-comments-bar] span { opacity:.85 }
    [data-easyread-comments-bar] button { padding:2px 9px; border:1px solid currentColor; border-radius:6px; background:transparent; color:inherit; font:inherit; line-height:1.5; cursor:pointer; opacity:.85 }
    [data-easyread-comments-bar] button:hover { opacity:1 }
    .yx-imgtext { border-left:3px solid #d2d2d7; padding-left:.9em; margin:.4em 0 1.6em }
    .yx-imgtext h2 { font-size:1.15em; margin:.9em 0 .4em }
    .yx-imgtext h3 { font-size:1.05em; margin:.7em 0 .35em }
    .yx-imgtext > :first-child { margin-top:0 }
    .yx-imgtext > :last-child { margin-bottom:0 }
    [data-easyread-imgtext-bar] { display:flex; flex-wrap:wrap; align-items:center; gap:8px 10px; margin:0 0 14px; padding:6px 0; font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; color:inherit; opacity:.78 }
    [data-easyread-imgtext-bar][hidden], [data-easyread-imgtext-bar] [hidden] { display:none!important }
    [data-easyread-imgtext-bar] .ym-it-text { flex:1 1 180px; opacity:.85 }
    [data-easyread-imgtext-bar] .ym-it-acts { display:inline-flex; align-items:center; gap:6px }
    [data-easyread-imgtext-bar] button { padding:2px 9px; border:1px solid currentColor; border-radius:6px; background:transparent; color:inherit; font:inherit; line-height:1.5; cursor:pointer; opacity:.85 }
    [data-easyread-imgtext-bar] button:hover { opacity:1 }
    [data-easyread-imgtext-bar] button:disabled { opacity:.45; cursor:default }
    [data-easyread-imgtext-bar] .ym-it-close { border-color:transparent; padding:2px 6px }
    [data-easyread-imgtext-bar] .ym-it-spin { display:inline-block; width:11px; height:11px; margin-right:6px; vertical-align:-1px; border:1.5px solid currentColor; border-top-color:transparent; border-radius:50%; animation:er-spin .7s linear infinite }
    @keyframes er-spin { to { transform:rotate(360deg) } }
  `;
  // 研墨：FRAME_STYLE 末尾的 ym-* 是智能划线的预览高亮；其后覆盖快照自带的 overscroll-behavior 和 html 纵向滚动，最后几条用于隐藏/显示评论区和图内文字提示条

  PR.webRect = function (el) {
    if (!loaded || el?.ownerDocument !== doc()) return null;
    const r = el.getBoundingClientRect(), f = frame.getBoundingClientRect();
    return new DOMRect(f.left + r.left, f.top + r.top, r.width, r.height);
  };
  PR.webBlockHost = id => nativeMode && loaded && isWeb() ? hosts.get(id) || (id === "head" ? doc().querySelector("h1") || doc().body : null) : null;
  PR.webClearCurrent = () => doc()?.querySelectorAll("[data-easyread-block].current").forEach(el => el.classList.remove("current"));
  PR.webClearSelection = () => selection()?.removeAllRanges();
  PR.webAnnotationRoots = (part, side) => nativeMode && loaded && isWeb() ? rootsFor(part.anchor, side) : null;
  // 研墨：智能划线按块取 iframe 里的文字容器（未翻译时页面只显示 en，与手动划线保持同一边）
  PR.webMarkRoots = id => {
    if (!nativeMode || !loaded || !isWeb()) return null;
    const b = PR.blockById[id];
    if (!b) return null;
    const translated = !!(PR.editOf(id) || b.zh || (b.web_runs || []).some(r => r.zh));
    const side = translated ? "zh" : "en";
    const roots = rootsFor(id, side);
    return roots.length ? { roots, side } : null;
  };
  PR.webClearMarks = onlyBlock => {
    if (!loaded) return;
    for (const b of S.paper.blocks || []) {
      if (onlyBlock && b.id !== onlyBlock) continue;
      for (const root of [...rootsFor(b.id, "en"), ...rootsFor(b.id, "zh")]) {
        root.querySelectorAll("mark.hl").forEach(m => m.replaceWith(...m.childNodes));
        root.normalize();
        root.removeAttribute("data-easyread-mirror");
        root.removeAttribute("title");
      }
    }
  };
  PR.webMirrorMarks = onlyBlock => {
    if (!loaded) return;
    for (const n of PR.myNotes()) {
      for (const part of n.parts?.length ? n.parts : [n]) {
        if (onlyBlock && part.anchor !== onlyBlock) continue;
        const side = part.side || "zh", source = rootsFor(part.anchor, side);
        if (!source.some(el => el.querySelector('mark[data-note="' + CSS.escape(n.id) + '"]'))) continue;
        for (const target of rootsFor(part.anchor, side === "en" ? "zh" : "en")) {
          if (target.dataset.easyreadMirror) continue;
          target.dataset.easyreadMirror = n.id;
          target.title = side === "en" ? PR.t("对应原文里的标注") : PR.t("对应译文里的标注");
        }
      }
    }
  };

  PR.webContentWindow = () => nativeMode && loaded ? frame.contentWindow : null;
  PR.webSearchGroups = () => !nativeMode || !loaded ? null : (S.paper.blocks || []).flatMap(b =>
    PR.hiddenComment?.(b.id) ? [] :  // 研墨：隐藏的评论不参与页内查找
    ["zh", "en"].map(side => ({ roots: rootsFor(b.id, side), block: hosts.get(b.id), domId: "b-" + b.id }))
      .filter(group => group.block && group.roots.length));

  PR.webReadSelection = function () {
    if (!nativeMode) return null;
    const sel = selection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const start = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const side = start.closest("[data-easyread-side]")?.dataset.easyreadSide;
    if (!side || start.closest("[data-easyread-editor]")) return null;
    const parts = [];
    for (const b of S.paper.blocks || []) {
      const roots = rootsFor(b.id, side).filter(el => !el.hidden);
      if (!roots.length) continue;
      const part = PR.selectionPart(roots, range, b.id, b.id, side);
      if (part) parts.push(part);
    }
    if (!parts.length || parts.length > 20) return null;
    const r = range.getBoundingClientRect(), f = frame.getBoundingClientRect();
    const rect = new DOMRect(r.left + f.left, r.top + f.top, r.width, r.height);
    return { ...parts[0], ...(parts.length > 1 ? { parts, quote: parts.map(p => p.quote.trim()).join("\n") } : {}), rect };
  };

  function register() {
    const d = doc();
    runs.clear(); hosts.clear(); codeRoots.clear();
    const byRun = new Map(Array.from(d.querySelectorAll('[data-easyread-run]'), el => [el.dataset.easyreadRun, el]));
    for (const b of S.paper.blocks || []) {
      const elements = [];
      for (const r of b.web_runs || []) {
        const el = byRun.get(r.id);
        if (!el) continue;
        const zh = d.createElement("span"), en = d.createElement("span");
        zh.dataset.easyreadSide = "zh"; en.dataset.easyreadSide = "en";
        zh.dataset.key = b.id; en.lang = "en";
        el.replaceChildren(zh, en);
        runs.set(r.id, { el, zh, en }); elements.push(el);
      }
      if (!elements.length) continue;
      let host = elements[0].parentElement;
      while (host && !elements.every(el => host.contains(el))) host = host.parentElement;
      // Prefer the semantic paragraph, including headings that contain nested <p>s.
      const semantic = b.type === "heading" ? elements[0].closest("h1,h2,h3,h4,h5,h6")
        : elements[0].closest("p,li,figcaption,td,th,blockquote");
      if (semantic && elements.every(el => semantic.contains(el))) host = semantic;
      if (!host || host === d.body || host === d.documentElement) host = elements[0].parentElement;
      if (host && !host.dataset.easyreadBlock) { host.dataset.easyreadBlock = b.id; hosts.set(b.id, host); }
    }
    // Upgrade older saved snapshots as well: figures/code did not originally carry DOM ids.
    const hidden = el => Array.from((function* () { for (let p = el; p; p = p.parentElement) yield p; })()).some(p =>
      p.hidden || p.getAttribute("aria-hidden") === "true" || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(p.getAttribute("style") || ""));
    const images = Array.from(d.querySelectorAll("img")).filter(el => !hidden(el) && !(+el.getAttribute("width") > 0 && +el.getAttribute("width") <= 150));
    // 研墨：新快照在冻结时就给图和代码标了块号（只在正文容器里切段，按第几张图对会错位）；旧快照仍按序号
    const marked = new Map(Array.from(d.querySelectorAll("img[data-easyread-block],pre[data-easyread-block]")).map(el => [el.dataset.easyreadBlock, el]));
    const figures = (S.paper.blocks || []).filter(b => b.type === "figure");
    figures.forEach((b, i) => { const el = marked.size ? marked.get(b.id) : images[i]; if (el) { hosts.set(b.id, el); el.dataset.easyreadBlock = b.id; } });
    const codeBlocks = (S.paper.blocks || []).filter(b => !b.web_runs && b.en?.startsWith("```"));
    const pres = Array.from(d.querySelectorAll("pre")).filter(el => !hidden(el));
    codeBlocks.forEach((b, i) => {
      const el = marked.size ? marked.get(b.id) : pres[i];
      if (!el) return;
      el.dataset.easyreadBlock = b.id; el.dataset.easyreadSide = "en";
      hosts.set(b.id, el); codeRoots.set(b.id, el);
    });
    hosts.set("head", d.querySelector("h1") || d.body);
  }

  function updateText() {
    if (!nativeMode || !loaded || PR.editingKey) return;
    const view = PR.readingView(), originalFirst = PR.originalFirst();
    if (selection()?.toString()) {
      if (view !== lastView || originalFirst !== lastOrder) PR.webClearSelection();
      else { dirty = true; return; }
    }
    dirty = false; lastView = view; lastOrder = originalFirst;
    doc().documentElement.lang = view === "original" ? "en" : (S.paper.meta.target || "zh-CN");
    for (const b of S.paper.blocks || []) {
      const source = b.web_runs || [], edited = PR.editOf(b.id);
      const joined = source.map(r => r.zh ?? r.en).join("");
      const override = edited ? edited.zh : b.zh && b.zh !== joined ? b.zh : null;
      const translated = !!(edited || b.zh || source.some(r => r.zh));
      for (const [i, run] of source.entries()) {
        const entry = runs.get(run.id);
        if (!entry) continue;
        const value = override != null ? (i === 0 ? override : "") : (run.zh ?? run.en);
        // Compare the source, not textContent: KaTeX produces a structured DOM
        // and marks may have been inserted into it since the last update.
        if (entry.zhValue !== value) { entry.zh.innerHTML = PR.webMathHtml(value); entry.zhValue = value; }
        if (entry.enValue !== run.en) { entry.en.innerHTML = PR.webMathHtml(run.en); entry.enValue = run.en; }
        entry.zh.hidden = !translated || view === "original";
        entry.en.hidden = translated && view === "translation" && !hosts.get(b.id)?.classList.contains("show-en");
        entry.en.style.display = view === "both" ? "block" : "contents";
        const first = originalFirst ? entry.en : entry.zh;
        if (entry.el.firstChild !== first) entry.el.replaceChildren(first, originalFirst ? entry.zh : entry.en);
      }
    }
    PR.applyMarks();
    renderPins();
    syncComments(false);  // 研墨：同步评论显隐与提示条文字
    syncImgText(false);   // 研墨：同步图内文字提示条
    resize(true);
  }
  // 研墨：在快照的 .yx-comments 前插入提示条并同步评论显隐状态
  function mountCommentsBar() {
    const d = doc();
    const from = PR.commentsFrom?.();
    if (!d || !from || d.querySelector?.("[data-easyread-comments-bar]")) return;
    const section = hosts.get(from)?.closest?.(".yx-comments") || d.querySelector?.(".yx-comments");
    if (!section) return;
    const bar = d.createElement("div");
    bar.dataset.easyreadCommentsBar = "";
    bar.setAttribute?.("translate", "no");
    bar.setAttribute?.("contenteditable", "false");
    const note = d.createElement("span");
    const btn = d.createElement("button");
    btn.type = "button";
    btn.addEventListener?.("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      PR.setCommentsHidden?.(!PR.commentsHidden?.());
    });
    bar.append?.(note, btn);
    section.before?.(bar);
  }
  function syncComments(shouldResize = true) {
    const d = doc();
    if (!d) return;
    mountCommentsBar();
    const hidden = !!PR.commentsHidden?.();
    const root = d.documentElement;
    if (root) {
      if (hidden) root.dataset.easyreadHideComments = "";
      else delete root.dataset.easyreadHideComments;
    }
    const bar = d.querySelector?.("[data-easyread-comments-bar]");
    if (bar) {
      const note = bar.querySelector?.("span");
      const btn = bar.querySelector?.("button");
      if (note) {
        note.textContent = hidden ? PR.t("评论已隐藏") : "";
        note.hidden = !hidden;
      }
      if (btn) btn.textContent = hidden ? PR.t("显示评论") : PR.t("隐藏评论");
    }
    if (shouldResize) resize(true);
  }
  PR.webSyncComments = () => syncComments(true);
  // 研墨：在快照正文顶部挂载“识别图中文字”提示条并同步状态
  function mountImgTextBar() {
    const d = doc();
    if (!d || d.querySelector?.("[data-easyread-imgtext-bar]")) return null;
    const host = d.querySelector?.(".yx-post") || d.querySelector?.("article") || d.body;
    if (!host) return null;
    const bar = d.createElement("div");
    bar.dataset.easyreadImgtextBar = "";
    bar.setAttribute?.("translate", "no");
    bar.setAttribute?.("contenteditable", "false");
    bar.setAttribute?.("role", "status");
    bar.hidden = true;
    const spin = d.createElement("span");
    spin.className = "ym-it-spin";
    spin.setAttribute?.("aria-hidden", "true");
    spin.hidden = true;
    const text = d.createElement("span");
    text.className = "ym-it-text";
    const label = d.createElement("span");
    text.append?.(spin, label);
    const acts = d.createElement("span");
    acts.className = "ym-it-acts";
    const actBtn = d.createElement("button");
    actBtn.type = "button";
    actBtn.dataset.ymImgtextAct = "run";
    const closeBtn = d.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ym-it-close";
    closeBtn.dataset.ymImgtextAct = "dismiss";
    closeBtn.textContent = "×";
    acts.append?.(actBtn, closeBtn);
    bar.append?.(text, acts);
    bar.addEventListener?.("click", (e) => {
      const btn = e.target?.closest?.("[data-ym-imgtext-act]");
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const act = btn.dataset?.ymImgtextAct;
      if (act === "run") PR.yanmoImgText?.run?.();
      else if (act === "settings") PR.yanmoImgText?.openSettings?.();
      else if (act === "dismiss") PR.yanmoImgText?.dismissBar?.();
    });
    if (host.prepend) host.prepend(bar);
    else if (host.insertBefore) host.insertBefore(bar, host.firstChild || null);
    return bar;
  }
  function syncImgText(shouldResize = true) {
    const d = doc();
    if (!d) return;
    const state = PR.yanmoImgText?.barState?.();
    let bar = d.querySelector?.("[data-easyread-imgtext-bar]");
    if (!state) {
      if (bar && !bar.hidden) {
        bar.hidden = true;
        if (shouldResize) resize(true);
      }
      return;
    }
    if (!bar) bar = mountImgTextBar();
    if (!bar) return;
    bar.hidden = false;
    const spin = bar.querySelector?.(".ym-it-spin");
    const label = bar.querySelector?.(".ym-it-text > span:last-child");
    const acts = bar.querySelector?.(".ym-it-acts");
    const actBtn = acts?.querySelector?.("button:first-child");
    const closeBtn = bar.querySelector?.(".ym-it-close");
    if (state.mode === "started") {
      if (spin) spin.hidden = false;
      if (label) label.textContent = PR.t("正在识别图中文字…");
      if (acts) acts.hidden = true;
    } else {
      if (spin) spin.hidden = true;
      if (label) label.textContent = PR.t("这篇的正文在图片里，识别图中文字后才能翻译。");
      if (acts) acts.hidden = false;
      if (actBtn) {
        actBtn.dataset.ymImgtextAct = state.ready ? "run" : "settings";
        actBtn.textContent = state.ready ? PR.t("识别图中文字") : PR.t("设置 MinerU…");
        actBtn.disabled = !!(state.ready && state.busy);
      }
      if (closeBtn) {
        const tip = PR.t("这篇不再提示");
        closeBtn.setAttribute?.("aria-label", tip);
        closeBtn.setAttribute?.("title", tip);
      }
    }
    if (shouldResize) resize(true);
  }
  PR.webSyncImgText = () => syncImgText(true);
  // 研墨：图内文字识别完成后重载网页快照并保持阅读位置
  PR.reloadWebSnapshot = function () {
    if (!frame || !isWeb() || S.web_snapshot) return;
    snapshotVersion = Math.max(Date.now(), snapshotVersion + 1);
    if (nativeMode) {
      if (loaded && PR.progressOp) pendingPosition = PR.progressOp();
      loaded = false; dirty = false;
      runs.clear(); hosts.clear(); editors.clear(); codeRoots.clear();
      frame.src = "/p/" + PR.pid + "/source.html?v=" + snapshotVersion;
    } else {
      loaded = false; dirty = false;
      runs.clear(); hosts.clear(); editors.clear(); codeRoots.clear();
      frame.removeAttribute("src");
    }
  };
  // 研墨：量快照里最后一块真正有内容的元素的下沿，裁掉虚拟列表等留下的尾部空白占位
  const CONTENT_TAGS = new Set(["IMG", "VIDEO", "SVG", "CANVAS", "PICTURE", "IFRAME", "TABLE", "PRE"]);
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
  function directTextNodes(el) {
    if (!("firstChild" in el)) return null;
    const out = [];
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && /\S/.test(n.nodeValue || "")) out.push(n);
    }
    return out;
  }
  function isLeafElement(el) {
    return "firstElementChild" in el ? !el.firstElementChild : !el.children?.length;
  }
  function measureContentBottom(d) {
    const root = d.body;
    if (!root) return 0;
    const win = frame.contentWindow;
    const scrollTop = (win && typeof win.scrollY === "number" ? win.scrollY : 0) || d.documentElement.scrollTop || root.scrollTop || 0;
    const range = typeof d.createRange === "function" ? d.createRange() : null;
    const getStyle = win && typeof win.getComputedStyle === "function" ? el => win.getComputedStyle(el) : null;
    const styleCache = new Map();
    const styleOf = el => {
      if (!getStyle) return null;
      if (styleCache.has(el)) return styleCache.get(el);
      const cs = getStyle(el);
      styleCache.set(el, cs);
      return cs;
    };
    const FILTER_ACCEPT = 1, FILTER_REJECT = 2;
    // 研墨：跳过 position:fixed 和 display:none 的整个子树（fixed 元素跟着 iframe 高度走，会让高度每次 resize 越量越大）；
    // 只对 offsetParent === null 的元素查样式避免逐个调 getComputedStyle，display:contents（如原文 en 容器）照常往下走
    const skipSubtree = el => {
      const tag = (el.tagName || "").toUpperCase();
      if (SKIP_TAGS.has(tag) || el.hidden) return true;
      if (el !== root && el.offsetParent === null) {
        const cs = styleOf(el);
        if (cs && (cs.position === "fixed" || cs.display === "none")) return true;
      }
      return false;
    };
    const candidates = [];
    const check = el => {
      const tag = (el.tagName || "").toUpperCase();
      if (SKIP_TAGS.has(tag) || el.hidden) return;
      if (CONTENT_TAGS.has(tag)) {
        const r = el.getBoundingClientRect?.();
        if (r && r.width > 0 && r.height > 0 && r.bottom + scrollTop > 0) candidates.push({ el, bottom: r.bottom + scrollTop });
        return;
      }
      const texts = directTextNodes(el);
      const leaf = isLeafElement(el);
      if (texts ? !texts.length : !(leaf && /\S/.test(el.textContent || ""))) return;
      if (leaf) {
        let r = el.getBoundingClientRect?.();
        // display:contents（如未翻译或原文模式下的 en 容器）自身盒为 0，用 Range 量实际文字
        if ((!r || r.width <= 0 || r.height <= 0) && range) {
          try { range.selectNodeContents(el); r = range.getBoundingClientRect(); } catch (_) { r = null; }
        }
        if (r && r.width > 0 && r.height > 0 && r.bottom + scrollTop > 0) candidates.push({ el, bottom: r.bottom + scrollTop });
      } else if (range && texts) {
        for (const node of texts) {
          let r;
          try { range.selectNode(node); r = range.getBoundingClientRect(); } catch (_) { r = null; }
          if (r && r.width > 0 && r.height > 0 && r.bottom + scrollTop > 0) candidates.push({ el, bottom: r.bottom + scrollTop });
        }
      }
    };
    if (typeof d.createTreeWalker === "function") {
      const walker = d.createTreeWalker(root, 1, {
        acceptNode: el => (skipSubtree(el) ? FILTER_REJECT : FILTER_ACCEPT),
      });
      check(root);
      for (let el = walker.nextNode(); el; el = walker.nextNode()) check(el);
    } else if (typeof root.querySelectorAll === "function") {
      const rejected = new Set();
      check(root);
      root.querySelectorAll("*").forEach(el => {
        if (rejected.has(el.parentElement) || skipSubtree(el)) { rejected.add(el); return; }
        check(el);
      });
    }
    // 从最靠下的候选开始查样式，避免对大文档的每个元素都调 getComputedStyle
    candidates.sort((a, b) => b.bottom - a.bottom);
    for (const item of candidates) {
      const cs = styleOf(item.el);
      if (cs && (cs.position === "fixed" || cs.display === "none" || cs.visibility === "hidden")) continue;
      return item.bottom;
    }
    return 0;
  }
  function resize(shrink = false) {
    if (!nativeMode || !loaded || resizing) return;
    resizing = true;
    const parentScroll = scrollY;
    if (shrink) frame.style.height = "1px";
    const d = doc();
    const scrollHeight = d.documentElement.scrollHeight;
    // 研墨：取 scrollHeight 与内容下沿 + 48 的较小值（不低于 500），去掉虚拟列表尾部空白
    const bottom = measureContentBottom(d);
    const height = Math.max(500, bottom > 0 ? Math.min(scrollHeight, Math.ceil(bottom) + 48) : scrollHeight);
    if (frame.style.height !== height + "px") frame.style.height = height + "px";
    // Shrinking the frame for measurement must not clamp the outer page to its top.
    if (shrink) { frame.getBoundingClientRect(); window.scrollTo({ top: parentScroll, behavior: "instant" }); }
    resizing = false;
  }

  function renderPins() {
    if (!loaded) return;
    doc().querySelectorAll("[data-easyread-pin], [data-easyread-stale]").forEach(el => el.remove());
    for (const [anchor, items] of Object.entries(PR.noteGroups || {})) {
      const host = hosts.get(anchor);
      if (!host || !items.length) continue;
      const pin = doc().createElement("button");
      pin.dataset.easyreadPin = anchor; pin.type = "button";
      pin.textContent = String(items.length); pin.title = PR.t("讨论与笔记");
      if (host.tagName === "IMG" || host.tagName === "PRE") host.after(pin); else host.append(pin);
    }
    for (const b of S.paper.blocks || []) {
      const host = hosts.get(b.id);
      if (!host || !PR.isStale(b.id)) continue;
      const badge = doc().createElement("button");
      badge.dataset.easyreadStale = b.id; badge.dataset.key = b.id; badge.type = "button";
      badge.textContent = PR.t("译者稿有更新"); badge.style.cssText = "font:12px sans-serif;color:#9a6b24;cursor:pointer;margin-left:6px";
      host.append(badge);
    }
    resize();
  }

  PR.webEditorMount = key => {
    const host = PR.webBlockHost(key);
    if (!host || !rootsFor(key, "zh").length) return null;
    const mount = doc().createElement("div"); mount.dataset.easyreadEditor = key;
    host.after(mount); editors.set(key, { mount, host, display: host.style.display });
    host.style.display = "none";
    return mount;
  };
  PR.webEditorFinish = key => {
    const edit = editors.get(key);
    if (!edit) return;
    edit.host.style.display = edit.display; edit.mount.remove(); editors.delete(key);
  };

  function bind() {
    const d = doc();
    d.documentElement.dataset.easyreadDocument = "";
    // The frame is scriptless and has its own CSS. Copy the reader's KaTeX
    // stylesheet, including the embedded fonts in single-file offline exports.
    const katexStyle = document.querySelector('link[href$="/vendor/katex/katex.min.css"]') ||
      Array.from(document.querySelectorAll("style")).find(el => el.textContent.includes(".katex-version"));
    if (katexStyle) {
      const copy = katexStyle.cloneNode(true);
      if (copy.tagName === "LINK") copy.href = katexStyle.href;
      d.head.append(copy);
    }
    // 研墨：带标记加在 head 末尾，重复加载时不重复注入
    const head = d.head || d.documentElement;
    if (head && !d.querySelector?.("style[data-easyread-style]")) {
      const style = d.createElement("style");
      style.dataset.easyreadStyle = "1";
      style.textContent = FRAME_STYLE;
      head.append(style);
    }
    const showSelection = PR.debounce(() => {
      if (dirty && !selection()?.toString()) updateText();
      PR.showSelectionBar();
    }, 30);
    d.addEventListener("mouseup", showSelection);
    d.addEventListener("selectionchange", showSelection);
    d.addEventListener("keyup", e => { if (e.shiftKey) showSelection(); });
    d.addEventListener("keydown", e => {
      if (e.target.closest("textarea,input,[contenteditable]")) return;
      const forwarded = new KeyboardEvent("keydown", { key: e.key, code: e.code, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, bubbles: true, cancelable: true });
      if (!frame.dispatchEvent(forwarded)) e.preventDefault();
    });
    d.addEventListener("click", e => {
      const stale = e.target.closest("[data-easyread-stale]");
      if (stale) { e.preventDefault(); PR.showStale(stale); return; }
      const pin = e.target.closest("[data-easyread-pin], mark[data-card]");
      if (pin) { e.preventDefault(); PR.toggleNotesPanel(true); if (pin.dataset.card) PR.flashCard(pin.dataset.card); return; }
      const mark = e.target.closest("mark[data-note], [data-easyread-mirror]");
      if (mark && !selection()?.toString()) {
        const n = S.reader.notes[mark.dataset.note || mark.dataset.easyreadMirror];
        if (n && !n.deleted) { e.preventDefault(); PR.noteMarkClick(mark, n); return; }
      }
      if (e.target.closest("a,button,textarea,input,[data-easyread-editor]")) {
        const a = e.target.closest("a[href]");
        if (a?.getAttribute("href").startsWith("#")) {
          let id = a.getAttribute("href").slice(1); try { id = decodeURIComponent(id); } catch (_) { /* literal fragment */ }
          const target = d.getElementById(id);
          if (target) { e.preventDefault(); PR.centerOn(target); }
        }
        return;
      }
      if (selection()?.toString()) return;
      const id = e.target.closest("[data-easyread-block]")?.dataset.easyreadBlock;
      if (id) PR.setCurrent(id);
      else { PR.setCurrent(null); PR.hidePopover(); }
    });
    d.addEventListener("contextmenu", e => {
      const id = e.target.closest("[data-easyread-block]")?.dataset.easyreadBlock;
      if (!id || selection()?.toString() || e.target.closest("textarea,input")) return;
      e.preventDefault(); PR.setCurrent(id, { bar: false });
      const f = frame.getBoundingClientRect(); PR.showBlockMenu(id, { x: e.clientX + f.left, y: e.clientY + f.top });
    });
    d.addEventListener("dblclick", e => {
      if (e.target.closest("a,button,textarea,input,[data-easyread-editor],mark")) return;
      const id = e.target.closest("[data-easyread-block]")?.dataset.easyreadBlock;
      const zh = id && PR.$('#b-' + CSS.escape(id) + ' .zh[data-key]');
      if (!zh || !PR.blockById[id]?.web_runs?.length || !PR.feature("edit")) return;
      PR.webClearSelection(); PR.$("#selbar").classList.remove("open"); PR.editZh(zh);
    });
    d.addEventListener("dragstart", e => {
      const selected = PR.webReadSelection();
      if (!selected || !e.dataTransfer) return;
      PR.beginChatDrag?.(selected);
      e.dataTransfer.setData("application/x-easyread-ref", JSON.stringify({ anchor: selected.anchor, quote: selected.quote }));
      e.dataTransfer.setData("text/plain", selected.quote);
    });
    d.addEventListener("dragend", () => PR.endChatDrag?.());
    new ResizeObserver(() => resize()).observe(d.body);
    d.fonts?.ready.then(() => resize(true));
  }

  // Do not overwrite or restore a saved position against the hidden PDF-style projection
  // while the actual web document is still loading.
  const originalRestore = PR.restoreProgress, originalSave = PR.saveProgress, originalCapture = PR.captureProgress;
  PR.restoreProgress = (...args) => isWeb() && nativeMode && !loaded ? false : originalRestore(...args);
  PR.saveProgress = (...args) => { if (!isWeb() || !nativeMode || loaded) return originalSave(...args); };
  PR.captureProgress = (...args) => { if (!isWeb() || !nativeMode || loaded) return originalCapture(...args); };

  const originalOpenNote = PR.openNoteEditor;
  PR.openNoteEditor = function (id) {
    if (!nativeMode || !loaded || !isWeb()) return originalOpenNote(id);
    if (!PR.notesPanelOpen()) PR.toggleNotesPanel(true);
    PR.renderNotesPanel(id);
  };
  const originalToggleEn = PR.toggleEn;
  PR.toggleEn = function (id, force) {
    if (!nativeMode || !loaded || !isWeb()) return originalToggleEn(id, force);
    const host = hosts.get(id); if (host) host.classList.toggle("show-en", force);
    updateText();
  };
  const originalReadingLanguage = PR.applyReadingLanguage;
  PR.applyReadingLanguage = function (...args) { const result = originalReadingLanguage.apply(this, args); if (isWeb()) updateText(); return result; };

  function alignPosition(position) {
    if (!position) return;
    const el = PR.webBlockHost(position.block) || document.getElementById("b-" + position.block);
    if (el) {
      el.style.contentVisibility = "visible";
      const r = PR.webRect(el) || el.getBoundingClientRect();
      if (r.height) { window.scrollTo({ top: Math.max(0, scrollY + r.top + r.height * (position.off || 0) - PR.readingLine()), behavior: "instant" }); return; }
    }
    window.scrollTo({ top: (position.ratio || 0) * Math.max(0, document.documentElement.scrollHeight - innerHeight), behavior: "instant" });
  }
  function syncLayout() {
    document.body.classList.toggle("web-native", nativeMode);
    frame.hidden = !nativeMode;
    layout.querySelectorAll("[data-web-layout]").forEach(button => {
      const active = (button.dataset.webLayout === "native") === nativeMode;
      button.classList.toggle("on", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }
  function setLayout(value) {
    const next = value === "native";
    if (next === nativeMode) { if (next) PR.enableInlineWeb?.(); return; }
    if (PR.editingKey) {
      (doc()?.querySelector("[data-easyread-editor] textarea") || PR.$("#paper textarea.editor"))?.focus();
      return;
    }
    PR.finishPanelNote?.();
    if (PR.editingNote) PR.closeNoteEditor();
    const position = PR.progressOp();
    PR.webClearSelection(); window.getSelection()?.removeAllRanges();
    PR.setCurrent(null); PR.hidePopover(); PR.$("#selbar").classList.remove("open");
    nativeMode = next;
    PR.ls.set("easyread-web-layout-" + PR.pid, value);
    const preference = "web_layout_" + PR.pid;
    PR.prefs[preference] = value;
    if (PR.store.mode === "server") PR.savePrefs("reader", { [preference]: value });
    syncLayout();
    if (!PR.syncInlineWeb?.() && nativeMode) PR.loadWebSnapshot?.();
    PR.applyReadingLanguage(); PR.applyMarks(); PR.renderMargin();
    PR.emit?.("web-layout"); // 研墨：切排版后刷新智能划线预览
    if (nativeMode && !loaded) pendingPosition = position;
    else { alignPosition(position); requestAnimationFrame(() => alignPosition(position)); }
    PR.saveProgress();
    window.dispatchEvent(new Event("resize"));
  }

  function setup() {
    if (!isWeb() || window.frameElement?.classList.contains("live-covered")) return;
    if (!frame) {
      document.body.classList.add("web-article");
      nativeMode = (PR.prefs["web_layout_" + PR.pid] || PR.ls.get("easyread-web-layout-" + PR.pid, "native")) !== "reader";
      layout = PR.el("div", { class: "seg", id: "webLayoutToggle", role: "group", "aria-label": PR.t("阅读排版") });
      for (const [value, label] of [["native", PR.t("网页排版")], ["reader", PR.t("研墨风格")]]) {
        const button = PR.el("button", { "data-web-layout": value, text: label });
        button.onclick = () => setLayout(value);
        layout.append(button);
      }
      PR.$("#bar .view-seg").before(layout);
      frame = PR.el("iframe", { id: "webSnapshot", title: S.paper.meta.title_en, sandbox: "allow-same-origin allow-popups allow-popups-to-escape-sandbox", referrerpolicy: "no-referrer" });
      PR.$("#stage").before(frame);
      syncLayout();
      frame.addEventListener("load", () => {
        if (!frame.hasAttribute("src") && !frame.hasAttribute("srcdoc")) return;
        loaded = true; register(); bind(); syncComments(false); syncImgText(false); updateText();  // 研墨：加载完成时插入并同步评论与图内文字提示条
        PR.emit?.("web-layout"); // 研墨：iframe 就绪后画出智能划线预览
        if (doc()?.querySelector('canvas, input[type="range"], [role="slider"], [data-easyread-interactive]')) PR.detectInlineWeb?.();
        if (!nativeMode) return;
        if (pendingPosition) { const pos = pendingPosition; pendingPosition = null; alignPosition(pos); requestAnimationFrame(() => alignPosition(pos)); }
        else if (location.hash.startsWith("#b-")) PR.jumpTo(location.hash.slice(1), { noBack: true, instant: true });
        else PR.restoreProgress();
      });
      PR.loadWebSnapshot = () => {
        if (frame.hasAttribute("src") || frame.hasAttribute("srcdoc")) return;
        if (S.web_snapshot) frame.srcdoc = S.web_snapshot;
        else frame.src = "/p/" + PR.pid + "/source.html" + (snapshotVersion ? "?v=" + snapshotVersion : "");  // 研墨：切回网页排版时加载最新快照
      };
      if (window.frameElement?.dataset.requestInline) {
        delete window.frameElement.dataset.requestInline;
        if (!nativeMode) setLayout("native");
        PR.enableInlineWeb?.();
      }
      if (!PR.syncInlineWeb?.() && nativeMode) PR.loadWebSnapshot();
      const originalReadingBlock = PR.readingBlock;
      PR.readingBlock = (line = PR.readingLine()) => {
        if (!nativeMode || !loaded) return originalReadingBlock(line);
        let found = "head";
        for (const b of S.paper.blocks || []) {
          const host = hosts.get(b.id), r = host && PR.webRect(host);
          if (r?.height && r.top <= line) found = b.id;
        }
        return found;
      };
      const sideObserver = new MutationObserver(() => { requestAnimationFrame(() => resize(true)); });
      sideObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });
      let lastWidth = 0;
      new ResizeObserver(entries => {
        const width = entries[0].contentRect.width;
        if (width !== lastWidth) { lastWidth = width; resize(true); }
      }).observe(frame);
    }
    updateText();
  }
  PR.on("margin-rendered", renderPins);
  PR.resumeWebSnapshot = () => { if (!frame && isWeb()) setup(); };
  PR.on("rendered", setup);
  PR.on("reader", op => { if (!op || op.op === "edit") updateText(); });
  PR.on("block-rendered", updateText);
})(window.PR);

/* 研墨：详情栏分类芯片与多选分类选择器。
   详情栏里只画这篇论文已在的分类（带 × 移出）和“+ 分类”按钮，避免全库分类一多把元数据挤出首屏。
   点“+ 分类”打开挂在 body 上的弹层，支持搜索、多选切换和直接输入新建分类（含“父/子”层级）。 */
(function (PR) {
  "use strict";
  const L = PR.lib, T = PR.catTree;
  let pickerEl = null, openId = null, active = -1, listeners = null, openAnchor = null;

  /* 这篇论文已在的分类，按全库树序排好（同时保留不在列表里的旧标签） */
  function paperCats(i) {
    const tags = (i && i.tags) || [];
    const out = L.cats().filter((c) => tags.includes(c));
    tags.forEach((t) => { if (!out.includes(t)) out.push(t); });
    return out;
  }

  /* 详情栏分类区 HTML：已选分类芯片（带 × 移出）+“+ 分类”按钮 */
  L.detailCatsHtml = function (i) {
    const chips = paperCats(i).map((c) => {
      const label = T.label(c), escLabel = PR.esc(label), escCat = PR.esc(c);
      const rm = PR.esc(PR.t("移出“{name}”", { name: label }));
      return '<span class="catchip on" title="' + escLabel + '"><span>' + escLabel + '</span>' +
        '<button type="button" class="catchip-x" data-cattoggle="' + escCat + '" aria-label="' + rm + '" title="' + rm + '">' +
        PR.icon("x", "sm") + "</button></span>";
    }).join("");
    const expanded = openId && i && openId === i.id ? "true" : "false";
    return chips + '<button type="button" class="catchip add" data-d="pickcat" aria-haspopup="listbox" aria-expanded="' +
      expanded + '">' + PR.icon("plus", "sm") + PR.t("分类") + "</button>";
  };

  /* 选择器候选行与新建项（纯数据，方便渲染与测试） */
  L.detailCatRows = function (i, query) {
    const needle = String(query || "").trim().toLocaleLowerCase();
    const cats = L.cats();
    const tags = (i && i.tags) || [];
    const rows = cats
      .filter((c) => !needle || c.toLocaleLowerCase().includes(needle) || T.label(c).toLocaleLowerCase().includes(needle))
      .map((c) => ({
        cat: c,
        label: T.label(c),
        text: needle ? T.label(c) : T.leaf(c),
        depth: needle ? 0 : T.depth(c),
        selected: tags.includes(c),
      }));
    const clean = T.clean(query);
    const exact = clean ? cats.find((c) => c.toLocaleLowerCase() === clean.toLocaleLowerCase()) || "" : "";
    return { rows, create: clean && !exact ? clean : "", exact };
  };

  function anchorEl() {
    return (PR.$ && PR.$('#detail [data-d="pickcat"]')) || (openAnchor?.isConnected ? openAnchor : null);
  }

  function closePicker(restoreFocus) {
    if (!openId && (!pickerEl || !pickerEl.classList.contains("open"))) return;
    const btn = anchorEl();
    openId = null;
    openAnchor = null;
    active = -1;
    listeners?.abort();
    listeners = null;
    if (pickerEl) {
      pickerEl.classList.remove("open");
      pickerEl.hidden = true;
    }
    if (btn) {
      btn.setAttribute("aria-expanded", "false");
      if (restoreFocus) btn.focus();
    }
  }
  L.closeDetailCatPicker = () => closePicker(false);

  function position() {
    const btn = anchorEl();
    if (!pickerEl || !btn || !btn.getClientRects?.().length) return closePicker(false);
    const r = btn.getBoundingClientRect();
    const w = Math.min(268, (window.innerWidth || 800) - 16);
    const left = Math.max(8, Math.min((window.innerWidth || 800) - w - 8, r.left));
    const vh = window.innerHeight || 600;
    const below = vh - r.bottom - 12, above = r.top - 12;
    const flip = below < 200 && above > below;
    const avail = Math.max(96, flip ? above : below);
    const list = pickerEl.querySelector(".ycp-list");
    if (list) list.style.maxHeight = Math.min(240, Math.max(64, avail - 52)) + "px";
    Object.assign(pickerEl.style, {
      width: w + "px",
      left: left + "px",
      top: flip ? "auto" : (r.bottom + 4) + "px",
      bottom: flip ? (vh - r.top + 4) + "px" : "auto",
    });
  }

  function renderList() {
    if (!pickerEl || !openId) return;
    const i = L.byId(openId);
    if (!i) return closePicker(false);
    const input = pickerEl.querySelector(".ycp-search");
    const list = pickerEl.querySelector(".ycp-list");
    const { rows, create } = L.detailCatRows(i, input ? input.value : "");
    let html = rows.map((row) =>
      '<button type="button" class="ycp-item" role="option" data-cat="' + PR.esc(row.cat) + '" aria-selected="' +
      row.selected + '" title="' + PR.esc(row.label) + '"' + (row.depth ? ' style="--lvl:' + row.depth + '"' : "") + ">" +
      '<span class="ycp-box" aria-hidden="true">' + (row.selected ? PR.icon("check", "sm") : "") + "</span>" +
      '<span class="ycp-name">' + PR.esc(row.text) + "</span></button>"
    ).join("");
    if (create) {
      if (rows.length) html += "<hr>";
      html += '<button type="button" class="ycp-item ycp-create" role="option" data-create="' + PR.esc(create) + '">' +
        PR.icon("plus", "sm") + '<span class="ycp-name">' + PR.t("新建“{name}”", { name: PR.esc(T.label(create)) }) + "</span></button>";
    }
    if (!html) html = '<div class="ycp-empty">' + PR.t("输入名称回车新建分类") + "</div>";
    const keepTop = list.scrollTop;
    list.innerHTML = html;
    list.scrollTop = keepTop;
    const items = list.querySelectorAll(".ycp-item");
    if (active >= items.length) active = items.length - 1;
    if (active >= 0 && items[active]) items[active].classList.add("kb-on");
  }

  function createAndAdd(name) {
    const id = openId;
    if (!id || !name) return;
    const input = pickerEl?.querySelector(".ycp-search");
    if (input) input.value = "";
    active = -1;
    L.addCat(name, id);
    if (openId === id) {
      renderList();
      position();
      input?.focus();
    }
  }

  function ensurePicker() {
    if (pickerEl) return pickerEl;
    const el = document.createElement("div");
    el.id = "detailCatPicker";
    el.className = "menu yanmo-cat-picker";
    el.hidden = true;
    const ph = PR.esc(PR.t("搜索或新建分类"));
    el.innerHTML = '<div class="ycp-head"><input type="search" class="input ycp-search" placeholder="' + ph +
      '" aria-label="' + ph + '" autocomplete="off" maxlength="' + T.MAX_PATH + '"></div>' +
      '<div class="menu-list ycp-list" role="listbox" aria-multiselectable="true" aria-label="' + PR.esc(PR.t("选择分类")) + '"></div>';
    document.body.appendChild(el);
    const input = el.querySelector(".ycp-search");
    const list = el.querySelector(".ycp-list");
    list.addEventListener("mousedown", (e) => e.preventDefault());  // 点选项时不让搜索框失焦
    list.addEventListener("click", (e) => {
      const btn = e.target.closest(".ycp-item");
      if (!btn || !openId) return;
      if (btn.dataset.create) return createAndAdd(btn.dataset.create);
      if (btn.dataset.cat) {
        L.toggleInCat(openId, btn.dataset.cat);
        renderList();
        position();
      }
    });
    input.addEventListener("input", () => {
      active = -1;
      renderList();
      position();
    });
    input.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      const items = list.querySelectorAll(".ycp-item");
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!items.length) return;
        e.preventDefault();
        if (active >= 0 && items[active]) items[active].classList.remove("kb-on");
        active = e.key === "ArrowDown" ? Math.min(items.length - 1, active + 1) : Math.max(0, active - 1);
        items[active].classList.add("kb-on");
        items[active].scrollIntoView?.({ block: "nearest" });
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        if (active >= 0 && items[active]) return items[active].click();
        const { rows, create, exact } = L.detailCatRows(L.byId(openId), input.value);
        if (create) return createAndAdd(create);
        if (exact) { input.value = ""; L.toggleInCat(openId, exact); renderList(); position(); return; }
        if (rows.length === 1) { L.toggleInCat(openId, rows[0].cat); renderList(); position(); }
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closePicker(true);
      }
    });
    pickerEl = el;
    return el;
  }

  L.openDetailCatPicker = function (paperId, anchor) {
    if (openId === paperId && pickerEl && pickerEl.classList.contains("open")) return closePicker(false);
    const el = ensurePicker();
    openId = paperId;
    openAnchor = anchor || null;
    active = -1;
    const input = el.querySelector(".ycp-search");
    if (input) input.value = "";
    el.hidden = false;
    el.classList.add("open");
    (anchor || anchorEl())?.setAttribute("aria-expanded", "true");
    renderList();
    position();
    input?.focus();
    listeners?.abort();
    listeners = new AbortController();
    const opts = { signal: listeners.signal };
    document.addEventListener("mousedown", (e) => {
      if (el.contains(e.target) || e.target.closest?.('[data-d="pickcat"]')) return;
      closePicker(false);
    }, opts);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closePicker(true); }
    }, { ...opts, capture: true });
    window.addEventListener("resize", position, opts);
    document.addEventListener("scroll", (e) => {
      if (!el.contains(e.target)) position();
    }, { ...opts, capture: true });
  };

  /* 详情栏重绘后同步：换了论文或关闭详情就收起；同一篇则刷新勾选和位置 */
  L.syncDetailCatPicker = function () {
    if (!openId) return;
    if (L.selected !== openId || !anchorEl()) return closePicker(false);
    anchorEl().setAttribute("aria-expanded", "true");
    renderList();
    position();
  };
})(window.PR);

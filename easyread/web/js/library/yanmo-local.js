/* 研墨：仅本地模型。给分类或单篇论文打标记后，它们的内容只发给标成“本地模型”的卡片（后端 easyread/yanmo/local_only.py 把关）。
   这里只管文献库页面：侧栏分类的锁标记和菜单、论文菜单和详情里的开关；分类改名时标记跟着走。
   单篇的标记在论文条目上（local_only），分类的标记在 L.localOnly.categories。 */
(function (PR) {
  "use strict";
  const L = PR.lib, T = PR.catTree;
  const revealed = new Set();  // 在详情栏“更多”菜单里点过“仅用本地模型…”后展开的论文
  L.localOnly = { categories: [], papers: [], model: "" };

  function use(data) {
    if (data && Array.isArray(data.categories)) L.localOnly = data;
  }
  L.loadLocalOnly = () => PR.api("/api/yanmo/local-only").then((d) => { use(d); L.render(); }).catch(() => {});

  /* 这篇为什么仅本地："paper"、分类名，或 ""（不是） */
  L.localReason = function (i) {
    if (!i) return "";
    if (i.local_only) return "paper";
    return L.localOnly.categories.find((c) => (i.tags || []).some((t) => T.under(t, c))) || "";
  };
  const catMarked = (c) => L.localOnly.categories.includes(c);
  const inherited = (c) => L.localOnly.categories.find((x) => x !== c && T.under(c, x)) || "";

  async function send(body) {
    try {
      use(await PR.api("/api/yanmo/local-only", { method: "POST", body }));
    } catch (e) {
      PR.toast(PR.t("保存失败：{msg}", { msg: PR.esc(e.message) }));
    }
    L.load();
  }
  function noModelHint() {
    if (!L.localOnly.model) PR.toast(PR.t("还没有本地模型：在 设置 → 模型 里添加 Ollama、LM Studio 或自建接口，并勾选“本地模型”。没有本地模型时，这些论文的 AI 功能会报错，不会发到云端。"), null, 8000);
  }

  L.toggleLocalPaper = function (id) {
    const i = L.byId(id);
    if (!i) return;
    const on = !i.local_only;
    i.local_only = on;
    L.render();
    if (on) noModelHint();
    send({ paper: id, on });
  };
  L.toggleLocalCat = function (c) {
    const on = !catMarked(c);
    L.localOnly.categories = on ? L.localOnly.categories.concat(c) : L.localOnly.categories.filter((x) => x !== c);
    L.render();
    if (on) {
      PR.toast(PR.t("“{name}”和它的子分类里的论文只用本地模型", { name: PR.esc(T.label(c)) }));
      noModelHint();
    }
    send({ category: c, on });
  };
  /* categories.js 改名、移动分类后调用 */
  L.localRenamed = function (from, to) {
    if (!L.localOnly.categories.some((c) => T.under(c, from))) return;
    L.localOnly.categories = L.localOnly.categories.map((c) => T.move(c, from, to));
    send({ rename: [from, to] });
  };

  /* 侧栏：分类名后的锁 */
  L.localCatMark = (c) => catMarked(c) || inherited(c)
    ? '<span class="local-mark" title="' + PR.esc(PR.t("仅用本地模型")) + '">' + PR.icon("lock", "sm") + "</span>" : "";
  /* 侧栏分类菜单里的一项 */
  L.localCatMenu = function (c) {
    const from = inherited(c);
    if (from) return { label: PR.t("仅用本地模型（随“{name}”）", { name: T.label(from) }), icon: "lock", disabled: true, fn: () => {} };
    return { label: catMarked(c) ? PR.t("取消仅用本地模型") : PR.t("仅用本地模型"), icon: "lock", fn: () => L.toggleLocalCat(c) };
  };
  /* 论文菜单（归类那一组）里的一项 */
  L.localPaperMenu = function (id) {
    const why = L.localReason(L.byId(id));
    if (why && why !== "paper") return { label: PR.t("仅用本地模型（随分类“{name}”）", { name: T.label(why) }), icon: "lock", disabled: true, fn: () => {} };
    return { label: why ? PR.t("取消仅用本地模型") : PR.t("仅用本地模型"), icon: "lock", kbd: why ? "✓" : "", fn: () => L.toggleLocalPaper(id) };
  };
  /* 详情栏里要不要直接画这一行：已配本地模型、这篇或分类已开启，或刚在更多菜单点过展开 */
  L.localDetailVisible = function (i) {
    if (!i) return false;
    return !!(L.localOnly.model || L.localReason(i) || revealed.has(i.id));
  };
  /* 详情栏“更多”菜单：这一行隐藏时提供入口，点了再展开（含现有说明和引导） */
  L.localDetailMenu = function (id) {
    const i = L.byId(id);
    if (!i || L.localDetailVisible(i)) return null;
    return { label: PR.t("仅用本地模型…"), icon: "lock", fn: () => L.revealLocalDetail(id) };
  };
  L.revealLocalDetail = function (id) {
    if (!id) return;
    revealed.add(id);
    if (PR.renderDetail) PR.renderDetail();
    else L.render?.();
  };
  /* 详情：分类下面一行 */
  L.localDetailHtml = function (i) {
    if (!L.localDetailVisible(i)) return "";
    const why = L.localReason(i);
    const model = L.localOnly.model ? PR.t("AI 功能改用“{model}”", { model: PR.esc(L.localOnly.model) }) : PR.t("还没有本地模型，AI 功能会报错，不会发到云端");
    const note = !why ? PR.t("打开后，这篇的内容只发给本地模型") : why === "paper" ? model
      : PR.t("随分类“{name}”", { name: PR.esc(T.label(why)) }) + " · " + model;
    return '<div class="local-only-row"><button class="catchip' + (why ? " on" : "") + '" data-local-paper aria-pressed="' + !!why + '"' +
      (why && why !== "paper" ? " disabled" : "") + ">" + PR.icon("lock", "sm") + PR.t("仅用本地模型") + "</button>" +
      '<small class="hint">' + note + "</small></div>";
  };
  L.localDetailClick = function (e, i) {
    if (!e.target.closest("[data-local-paper]")) return false;
    L.toggleLocalPaper(i.id);
    return true;
  };

  L.loadLocalOnly();
  PR.on?.("settings-saved", () => L.loadLocalOnly());  // 设置里加了、删了本地模型，详情里的说明跟着变
})(window.PR);

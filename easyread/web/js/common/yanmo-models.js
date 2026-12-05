/* 研墨：模型设置里的扩展功能（后端见 easyread/yanmo/agy_models.py、task_models.py、local_only.py）。
   1. Antigravity CLI 的模型先选系列、再选推理强度；卡片里存完整 ID（gemini-4-neon-high），和 `agy models` 一致。
      没检测到名单（agy 没装或查不到）时，退回 EasyRead 原来的手填输入框。
   2. 按任务选模型、额度用完时依次改用、仅用本地模型的论文、翻译设置：各自收进折叠区并带状态摘要，展开状态记住。
   3. 有 agy 卡片时在卡片列表下方显示 Antigravity 两个额度池还剩多少。
   4. 卡片编辑表单的非基本参数收进“高级”折叠，并显示“已改 N 项”。 */
(function (PR) {
  "use strict";
  const EFFORT_NAMES = { low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max" };
  const SUFFIX = /^(.+)-(low|medium|high|xhigh|max)$/;
  const families = (s) => (((s && s.models) || {}).agy || {}).families || [];

  function split(s, model) {
    for (const fam of families(s)) {
      for (const [effort, slug] of Object.entries(fam.slugs || {})) if (slug === model) return [fam.id, effort];
    }
    const m = SUFFIX.exec(model || "");
    return m ? [m[1], m[2]] : [model || "", ""];
  }
  function pickEffort(fam, want) {
    if (!fam || !fam.efforts.length) return "";
    if (fam.efforts.includes(want)) return want;
    return fam.efforts.includes("medium") ? "medium" : fam.efforts[0];
  }
  function slug(s, family, effort) {
    const fam = families(s).find((f) => f.id === family);
    if (!fam) return family;
    const e = pickEffort(fam, effort);
    return (fam.slugs || {})[e] || (fam.slugs || {})[""] || family;
  }
  function label(s, model) {
    const [family, effort] = split(s, model);
    const fam = families(s).find((f) => f.id === family);
    const name = fam ? fam.name : family;
    return effort ? name + " · " + (EFFORT_NAMES[effort] || effort) : name;
  }

  PR.agy = {
    families, split, slug, label,
    /* 有名单时：两个下拉（系列、推理强度）；没有名单返回 null，用原来的输入框 */
    fieldHtml(s, f) {
      const fams = families(s);
      if (!fams.length) return null;
      const [family, effort] = f.model ? split(s, f.model) : ["", ""];
      const fam = fams.find((x) => x.id === family);
      const opts = [["", PR.modelDefaultLabelText(s, "agy")], ...fams.map((x) => [x.id, x.name])];
      if (family && !fam) opts.push([family, family + " · " + PR.t("名单里没有")]);
      let html = '<label class="field"><span>' + PR.t("模型") + '</span><select class="input" id="cmAgyFamily">' + PR.opt(opts, family) + "</select></label>";
      if (fam && fam.efforts.length) {
        const e = pickEffort(fam, effort);
        html += '<label class="field"><span>' + PR.t("推理强度") + '</span><select class="input" id="cmAgyEffort">' +
          PR.opt(fam.efforts.map((x) => [x, EFFORT_NAMES[x] || x]), e) + "</select></label>";
      }
      return html;
    },
    /* 表单 → 卡片的 model；没有这两个下拉时返回 null */
    read(s, root) {
      const famEl = PR.$("#cmAgyFamily", root);
      if (!famEl) return null;
      const effEl = PR.$("#cmAgyEffort", root);
      return famEl.value ? slug(s, famEl.value, effEl ? effEl.value : "") : "";
    },
    hasCatalog: (s) => families(s).length > 0,
  };

  /* ---------- 按任务选模型 + agy 额度 ---------- */
  /* 下拉里卡片的名字：和卡片上的写法一致，后面带来源，免得几张同名卡片分不清 */
  function cardName(s, m) {
    const cli = PR.isCli ? PR.isCli(m.engine) : false;
    const source = cli ? PR.cliName(m.engine) : m.source;
    if (m.display_name) return source && source !== m.display_name ? m.display_name + " · " + source : m.display_name;
    if (cli && !m.model) return PR.cliName(m.engine) + " · " + PR.t("跟随默认");
    const name = m.engine === "agy" && families(s).length ? label(s, m.model) : m.label || m.name || m.model || PR.t("模型");
    return source && source !== name ? name + " · " + source : name;
  }

  function usageHtml(s) {
    const u = s.agyUsage;
    if (!u) return s.agyUsageLoading ? '<p class="hint">' + PR.t("正在查 Antigravity 额度…") + "</p>" : "";
    const pools = u.pools || [];
    if (!pools.length) return '<p class="hint">' + PR.t("Antigravity 额度：没查到（agy usage 没有返回）") + "</p>";
    const byPool = {};
    for (const p of pools) (byPool[p.pool] ||= []).push(p);
    const parts = Object.entries(byPool).map(([pool, rows]) => {
      const name = /gemini/i.test(pool) ? "Gemini" : /claude|gpt/i.test(pool) ? "Claude / GPT" : pool;
      const low = rows.reduce((a, b) => (b.remaining < a.remaining ? b : a));
      const win = low.window === "weekly" ? PR.t("本周") : low.window === "5h" ? PR.t("5 小时") : low.window;
      return '<span class="agy-pool' + (low.remaining <= 10 ? " bad" : "") + '">' + PR.esc(name) + " " +
        PR.t("剩 {p}%（{win}）", { p: low.remaining, win }) + "</span>";
    });
    return '<p class="hint agy-usage">' + PR.t("Antigravity 额度：") + parts.join(" · ") +
      ' <button type="button" class="linkish" data-agy-usage>' + PR.t("刷新") + "</button></p>";
  }

  /* 额度用完时依次改用：已选的几张 + 一个空的（最多 3 张） */
  const MAX_FALLBACKS = 3;
  function fallbackHtml(s) {
    const models = s.chat.models || [];
    const chosen = (s.chat.fallbacks || []).filter((id) => models.some((m) => m.id === id));
    const slots = chosen.length < MAX_FALLBACKS ? [...chosen, ""] : chosen;
    return slots.map((id, i) => '<label class="field"><span>' + PR.t("备用 {n}", { n: i + 1 }) + '</span><select class="input" data-fallback="' + i + '">' +
      PR.opt([["", PR.t("不用")], ...models.map((m) => [m.id, cardName(s, m)])], id) + "</select></label>").join("");
  }

  /* ---------- 仅本地模型 ---------- */
  /* API 卡片编辑页上的两个勾选。本地模型：用户自己确认这个接口跑在本机或自己的主机上。
     关闭思考：本地推理模型（Qwen3 等）默认先长篇思考，翻译一页要很久；勾上后请求带 enable_thinking=false */
  const check = (id, on, text) => '<span class="local-card-check"><input type="checkbox" id="' + id + '"' + (on ? " checked" : "") + ">" + text + "</span>";
  PR.apiCardExtrasHtml = (s, f) =>
    '<label class="field local-card"><span>' + PR.t("本地模型") + "</span>" +
    check("cmLocal", f.local, PR.t("这个接口的模型跑在这台电脑或我自己的主机上（如 Ollama、llama.cpp、LM Studio）")) + "</label>" +
    '<p class="hint">' + PR.t("标为“仅用本地模型”的论文和分类，内容只发给勾了这一项的模型。本机地址也可能是把请求转到云端的网关，确认模型真在本地再勾。") + "</p>" +
    '<label class="field local-card"><span>' + PR.t("关闭思考") + "</span>" +
    check("cmNoThink", f.no_think, PR.t("让推理模型直接回答，不先思考（请求带 enable_thinking: false；Qwen3 这类模型认，有的模型不认，照样会想）")) + "</label>" +
    '<p class="hint">' + PR.t("本地推理模型默认会先长篇思考，翻译一页可能要很久。接口报错说不认这个参数时，会去掉它再发一次。") + "</p>";

  /* ---------- 折叠状态与摘要 ---------- */
  const FOLD_LS_KEY = "yanmo-settings-folds";
  let foldMem = null;
  function loadFolds() {
    if (foldMem) return foldMem;
    const saved = PR.ls && typeof PR.ls.get === "function" ? PR.ls.get(FOLD_LS_KEY, null) : null;
    foldMem = saved && typeof saved === "object" && !Array.isArray(saved) ? Object.assign({}, saved) : {};
    return foldMem;
  }
  PR.modelFolds = {
    isOpen(key) { return !!loadFolds()[key]; },
    set(key, open) {
      const m = loadFolds();
      m[key] = !!open;
      if (PR.ls && typeof PR.ls.set === "function") PR.ls.set(FOLD_LS_KEY, m);
    },
    reset() { foldMem = null; },
  };

  function localOnlyInfo(s) {
    return (s && s.localOnly) || (s && s.chat && s.chat.local_only) || (PR.lib && PR.lib.localOnly) || null;
  }
  const summaries = {
    tasks(s) {
      const chat = (s && s.chat) || {};
      const models = chat.models || [];
      const ids = new Set(models.map((m) => m.id));
      const tasks = chat.task_list || [];
      const chosen = chat.tasks || {};
      const keys = tasks.length ? tasks.map((t) => t.id) : Object.keys(chosen);
      const n = keys.filter((id) => chosen[id] && ids.has(chosen[id])).length;
      return n ? PR.t("{n} 项单独指定", { n }) : PR.t("全部用默认");
    },
    fallbacks(s) {
      const chat = (s && s.chat) || {};
      const models = chat.models || [];
      const n = (chat.fallbacks || []).filter((id) => models.some((m) => m.id === id)).length;
      return n ? PR.t("依次改用 {n} 个", { n }) : PR.t("未设置");
    },
    local(s) {
      const lo = localOnlyInfo(s);
      const p = lo && Array.isArray(lo.papers) ? lo.papers.length : 0;
      const c = lo && Array.isArray(lo.categories) ? lo.categories.length : 0;
      if (p && c) return PR.t("{p} 篇论文、{c} 个分类", { p, c });
      if (p) return PR.t("{n} 篇论文", { n: p });
      if (c) return PR.t("{n} 个分类", { n: c });
      return PR.t("未开启");
    },
    translation(s) {
      const c = (s && s.cfg) || {};
      const batch = c.batch_pages || 2;
      const conc = c.concurrency ? PR.t("并行 {n} 段", { n: c.concurrency }) : PR.t("并行自动");
      const papers = c.paper_concurrency || 1;
      return [PR.t("每批 {n} 页", { n: batch }), conc, PR.t("同时 {n} 篇", { n: papers })].join(" · ");
    },
  };
  PR.modelFoldSummaries = summaries;

  PR.modelFoldHtml = function (key, title, meta, bodyHtml) {
    const open = PR.modelFolds.isOpen(key) ? " open" : "";
    return '<details class="set-fold" data-fold="' + PR.esc(key) + '"' + open + '>' +
      '<summary class="set-fold-sum"><span class="set-fold-title">' + PR.esc(title) + '</span>' +
      (meta ? '<span class="set-fold-sep" aria-hidden="true"> · </span><span class="set-fold-meta">' + PR.esc(meta) + "</span>" : "") +
      '</summary><div class="set-fold-body">' + bodyHtml + "</div></details>";
  };

  PR.refreshModelFoldSummary = function (key, s, root) {
    if (!summaries[key] || typeof PR.$ !== "function") return;
    const scope = root || PR.$("#settingsDlg");
    const el = PR.$('[data-fold="' + key + '"] .set-fold-meta', scope);
    if (el) el.textContent = summaries[key](s);
  };

  /* 编辑卡片表单的“高级”折叠：统计改动的非默认项数 */
  function formAdvCount(s, f) {
    if (!f) return 0;
    let n = 0;
    const api = f.kind === "api";
    const hasAgyCatalog = f.kind === "agy" && PR.agy && PR.agy.hasCatalog(s);
    const hasReasoning = !hasAgyCatalog && (!PR.isAgentCli || !PR.isAgentCli(f.kind) || ((PR.agentClis && PR.agentClis[f.kind] && PR.agentClis[f.kind].efforts) || []).length > 0);
    if (hasReasoning && f.reasoning_effort) n++;
    if ((f.kind === "codex" || api) && f.service_tier) n++;
    if (api) {
      if (f.local) n++;
      if (f.no_think) n++;
      const p = ((s && s.presets) || []).find((x) => x.id === f.preset);
      if (p) {
        const url = String(f.base_url || "").trim(), defUrl = String(p.base_url || "").trim();
        if (url && url !== defUrl) n++;
        if ((f.api || "chat") !== (p.api || "chat")) n++;
      }
    }
    return n;
  }
  PR.modelFormAdvCount = formAdvCount;
  PR.modelFormAdvHtml = function (s, f, bodyHtml) {
    if (!bodyHtml) return "";
    const n = formAdvCount(s, f);
    const meta = n ? PR.t("已改 {n} 项", { n }) : "";
    const open = s && s.formAdvOpen ? " open" : "";
    return '<details class="set-fold model-adv" data-form-adv' + open + '>' +
      '<summary class="set-fold-sum"><span class="set-fold-title">' + PR.esc(PR.t("高级")) + '</span>' +
      '<span class="set-fold-sep" aria-hidden="true"' + (meta ? "" : " hidden") + '> · </span>' +
      '<span class="set-fold-meta"' + (meta ? "" : " hidden") + '>' + PR.esc(meta) + '</span></summary>' +
      '<div class="set-fold-body">' + bodyHtml + "</div></details>";
  };
  PR.refreshFormAdvSummary = function (s, root) {
    if (!s || !s.form || typeof PR.$ !== "function") return;
    const scope = root || PR.$("#settingsDlg");
    const box = PR.$("[data-form-adv]", scope);
    if (!box) return;
    const n = formAdvCount(s, s.form);
    const meta = n ? PR.t("已改 {n} 项", { n }) : "";
    const sep = PR.$(".set-fold-sep", box), el = PR.$(".set-fold-meta", box);
    if (sep) sep.hidden = !meta;
    if (el) { el.hidden = !meta; el.textContent = meta; }
  };

  PR.loadLocalOnlyStatus = async function (s) {
    if (!s || s.localOnlyLoading || typeof PR.api !== "function") return;
    s.localOnlyLoading = true;
    try {
      s.localOnly = await PR.api("/api/yanmo/local-only");
    } catch (e) {
      s.localOnly = s.localOnly || { categories: [], papers: [], model: "" };
    } finally {
      s.localOnlyLoading = false;
    }
    PR.refreshModelFoldSummary("local", s);
  };

  function localBodyHtml(s) {
    const cards = (s.chat.models || []).filter((m) => m.engine === "openai" && m.local);
    if (!cards.length) {
      return '<p class="hint">' + PR.t("还没有本地模型。添加 Ollama、LM Studio 或自建接口时勾选“本地模型”；在此之前，标为仅用本地模型的论文用 AI 功能会报错，不会发到云端。") + "</p>";
    }
    return '<p class="hint">' + PR.t("在文献库里给分类或论文选“仅用本地模型”。这些论文的翻译、问 AI、按相似论文归类都改用下面这个模型；全库问 AI 等多篇一起的任务用云端模型时跳过它们。") + "</p>" +
      '<label class="field"><span>' + PR.t("用哪个本地模型") + '</span><select class="input" data-local-model>' +
      PR.opt([["", PR.t("第一个本地模型（{name}）", { name: cardName(s, cards[0]) })], ...cards.map((m) => [m.id, cardName(s, m)])], s.chat.local_model || "") +
      "</select></label>";
  }

  /* 挪到模型卡片列表下方（settings-chat.js 调用），只在有 agy 卡片时显示 */
  PR.agyUsageSlotHtml = function (s) {
    const models = (s && s.chat && s.chat.models) || [];
    if (!models.some((m) => m.engine === "agy")) return "";
    if (!s.agyUsage && !s.agyUsageLoading) PR.loadAgyUsage(s, false);
    return '<div class="agy-usage-slot">' + usageHtml(s) + "</div>";
  };

  PR.taskModelsHtml = function (s) {
    if (!s.chat) return "";
    if (!s.localOnly && !s.localOnlyLoading && typeof PR.api === "function") PR.loadLocalOnlyStatus(s);
    const tasks = s.chat.task_list || [];
    const models = s.chat.models || [];
    const chosen = s.chat.tasks || {};
    const def = models.find((m) => m.id === s.chat.default);
    const followLabel = PR.t("跟随问 AI 默认（{name}）", { name: def ? cardName(s, def) : PR.t("未设") });
    const rows = tasks.map((t) => '<label class="field task-model"><span>' + PR.esc(t.name) + "<small>" + PR.esc(t.desc) + "</small></span>" +
      '<select class="input" data-task-model="' + PR.esc(t.id) + '">' +
      PR.opt([["", followLabel], ...models.map((m) => [m.id, cardName(s, m)])], chosen[t.id] || "") + "</select></label>").join("");
    const tasksBody = '<p class="hint">' + PR.t("翻译和问 AI 用上面卡片标的默认模型；下面的任务可以单独指定，空着就跟问 AI 默认。") + "</p>" + rows;
    const fallbacksBody = '<p class="hint">' + PR.t("当前模型报额度用完，或 Antigravity 额度池剩不到 5% 时，按顺序改用下面的模型。问 AI 用 Claude Code 或 API 逐字回答时不切换。") + "</p>" +
      '<div class="fallback-slot model-fields">' + fallbackHtml(s) + "</div>";
    return PR.modelFoldHtml("tasks", PR.t("按任务选模型"), summaries.tasks(s), tasksBody) +
      PR.modelFoldHtml("fallbacks", PR.t("额度用完时依次改用"), summaries.fallbacks(s), fallbacksBody) +
      PR.modelFoldHtml("local", PR.t("仅用本地模型的论文"), summaries.local(s), localBodyHtml(s));
  };

  PR.loadAgyUsage = async function (s, fresh) {
    s.agyUsageLoading = true;
    try {
      s.agyUsage = await PR.api("/api/agy/usage" + (fresh ? "?fresh=1" : ""));
    } catch (e) {
      s.agyUsage = { pools: [] };
    } finally {
      s.agyUsageLoading = false;
    }
    // 只换额度那一行，不重画整页（免得打断正在填的输入框）
    const slot = PR.$("#settingsDlg .agy-usage-slot");
    if (slot) slot.innerHTML = usageHtml(s);
  };

  /* settings-chat.js 的 change / click 里先问这里；处理了返回 true */
  PR.taskModelsChange = function (e, s) {
    const box = e.target.closest && e.target.closest("[data-fallback]") && e.target.closest(".fallback-slot");
    if (box && s.chat) {
      s.chat.fallbacks = [...new Set(PR.$$("[data-fallback]", box).map((x) => x.value).filter(Boolean))];
      box.innerHTML = fallbackHtml(s);  // 选了一张就多出一个空位
      PR.refreshModelFoldSummary("fallbacks", s);
      PR.saveModelSettings();
      return true;
    }
    if (e.target.closest && e.target.closest("[data-local-model]") && s.chat) {
      s.chat.local_model = e.target.value;
      PR.refreshModelFoldSummary("local", s);
      PR.saveModelSettings();
      return true;
    }
    const sel = e.target.closest && e.target.closest("[data-task-model]");
    if (!sel || !s.chat) return false;
    (s.chat.tasks ||= {})[sel.dataset.taskModel] = sel.value;
    PR.refreshModelFoldSummary("tasks", s);
    PR.saveModelSettings();
    return true;
  };
  PR.taskModelsClick = function (e, s) {
    if (!e.target.closest("[data-agy-usage]")) return false;
    PR.loadAgyUsage(s, true);
    return true;
  };
})(window.PR);

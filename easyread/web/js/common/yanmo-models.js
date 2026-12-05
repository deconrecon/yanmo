/* 研墨：模型设置里加的三样东西（后端见 easyread/yanmo/agy_models.py、task_models.py）。
   1. Antigravity CLI 的模型先选系列、再选推理强度；卡片里存完整 ID（gemini-4-neon-high），和 `agy models` 一致。
      没检测到名单（agy 没装或查不到）时，退回 EasyRead 原来的手填输入框。
   2. 按任务选模型：翻译、问 AI 之外的任务各自指定一张卡片，空着跟“问 AI 默认”。
   3. 有 agy 卡片时显示 Antigravity 两个额度池还剩多少。 */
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

  function localHtml(s) {
    const cards = (s.chat.models || []).filter((m) => m.engine === "openai" && m.local);
    const head = '<h4 class="set-h">' + PR.t("仅用本地模型的论文") + "</h4>";
    if (!cards.length) {
      return head + '<p class="hint">' + PR.t("还没有本地模型。添加 Ollama、LM Studio 或自建接口时勾选“本地模型”；在此之前，标为仅用本地模型的论文用 AI 功能会报错，不会发到云端。") + "</p>";
    }
    return head + '<p class="hint">' + PR.t("在文献库里给分类或论文选“仅用本地模型”。这些论文的翻译、问 AI、按相似论文归类都改用下面这个模型；全库问 AI 等多篇一起的任务用云端模型时跳过它们。") + "</p>" +
      '<label class="field"><span>' + PR.t("用哪个本地模型") + '</span><select class="input" data-local-model>' +
      PR.opt([["", PR.t("第一个本地模型（{name}）", { name: cardName(s, cards[0]) })], ...cards.map((m) => [m.id, cardName(s, m)])], s.chat.local_model || "") +
      "</select></label>";
  }

  /* 挪到模型卡片列表标题正下方（settings-chat.js 调用），只在有 agy 卡片时显示 */
  PR.agyUsageSlotHtml = function (s) {
    const models = (s && s.chat && s.chat.models) || [];
    if (!models.some((m) => m.engine === "agy")) return "";
    if (!s.agyUsage && !s.agyUsageLoading) PR.loadAgyUsage(s, false);
    return '<div class="agy-usage-slot">' + usageHtml(s) + "</div>";
  };

  PR.taskModelsHtml = function (s) {
    if (!s.chat) return "";
    const tasks = s.chat.task_list || [];
    const models = s.chat.models || [];
    const chosen = s.chat.tasks || {};
    const def = models.find((m) => m.id === s.chat.default);
    const followLabel = PR.t("跟随问 AI 默认（{name}）", { name: def ? cardName(s, def) : PR.t("未设") });
    const rows = tasks.map((t) => '<label class="field task-model"><span>' + PR.esc(t.name) + "<small>" + PR.esc(t.desc) + "</small></span>" +
      '<select class="input" data-task-model="' + PR.esc(t.id) + '">' +
      PR.opt([["", followLabel], ...models.map((m) => [m.id, cardName(s, m)])], chosen[t.id] || "") + "</select></label>").join("");
    return '<div class="settings-sec task-models"><h4 class="set-h">' + PR.t("按任务选模型") + "</h4>" +
      '<p class="hint">' + PR.t("翻译和问 AI 用上面卡片标的默认模型；下面的任务可以单独指定，空着就跟问 AI 默认。") + "</p>" +
      rows + '<h4 class="set-h">' + PR.t("额度用完时依次改用") + "</h4>" +
      '<p class="hint">' + PR.t("当前模型报额度用完，或 Antigravity 额度池剩不到 5% 时，按顺序改用下面的模型。问 AI 用 Claude Code 或 API 逐字回答时不切换。") + "</p>" +
      '<div class="fallback-slot model-fields">' + fallbackHtml(s) + "</div>" +
      localHtml(s) + "</div>";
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
      PR.saveModelSettings();
      return true;
    }
    if (e.target.closest && e.target.closest("[data-local-model]") && s.chat) {
      s.chat.local_model = e.target.value;
      PR.saveModelSettings();
      return true;
    }
    const sel = e.target.closest && e.target.closest("[data-task-model]");
    if (!sel || !s.chat) return false;
    (s.chat.tasks ||= {})[sel.dataset.taskModel] = sel.value;
    PR.saveModelSettings();
    return true;
  };
  PR.taskModelsClick = function (e, s) {
    if (!e.target.closest("[data-agy-usage]")) return false;
    PR.loadAgyUsage(s, true);
    return true;
  };
})(window.PR);

/* 研墨：导出到 Obsidian（4e）。后端在 easyread/yanmo/obsidian.py。
   - 设置 → Obsidian：Vault 位置、各类放哪个文件夹、文件名规则、新建笔记时加的属性。存在本机 yanmo-obsidian.json，
     不进 /api/config；保存走 settings.js 里的 PR.yanmoSettingsSave 挂接点，填错了停在这一页。
   - PR.yanmoObsidian.export({papers, comparisons, title, withPapers}) 打开导出对话框：先预演（dry）列出会新建、更新哪些，再导出。
     入口：阅读页“导出笔记”对话框、文献库单篇“导出”菜单和批量操作、科研看板的比较结果。
   - 文献库页认 ?settings=obsidian（科研看板没有设置对话框，从那里跳过来）。 */
(function (PR) {
  "use strict";
  const esc = PR.esc;
  const FOLDERS = ["notes", "deep", "map", "compare"];
  const KIND = () => ({ notes: PR.t("论文笔记"), deep: PR.t("深度剖析"), map: PR.t("AI 导图"), compare: PR.t("跨论文比较") });
  const ACTION = () => ({ create: PR.t("新建"), update: PR.t("更新"), same: PR.t("没变"), conflict: PR.t("没动") });
  const PH = () => ({ title: PR.t("标题"), title_en: PR.t("英文标题"), short: PR.t("简称"), year: PR.t("年份"), author: PR.t("第一作者"), id: PR.t("论文编号") });
  const KINDS_KEY = "yanmo-obsidian-kinds";
  // 离线导出的单文件、在线演示里没有后端，不显示
  const available = () => location.protocol !== "file:" && !(PR.store && PR.store.mode && PR.store.mode !== "server") && !(PR.state && PR.state.demo);

  function statusHtml(st) {
    if (!st) return "";
    if (st.problem) return '<span class="yo-status bad" role="status">' + esc(st.problem) + "</span>";
    if (!st.ready) return '<span class="yo-status" role="status">' + esc(PR.t("填好以后，文献库、阅读页和科研看板里就能导出到 Obsidian。")) + "</span>";
    if (!st.obsidian_dir) return '<span class="yo-status warn" role="status">' + esc(PR.t("这个文件夹里没有 .obsidian，可能不是 Obsidian 的 Vault（照样可以导出）。")) + "</span>";
    return '<span class="yo-status ok" role="status">' + esc(PR.t("是 Obsidian 的 Vault。")) + "</span>";
  }

  /* ---------- 设置 → Obsidian ---------- */
  const T = PR.settingsTabs;
  if (T && PR.$("#settingsDlg") && available()) {
    const S = () => PR.settingsState;
    const dlg = () => PR.$("#settingsDlg");
    const trimBlankLines = (text) => {
      const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
      while (lines.length && !lines[0].trim()) lines.shift();
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      return lines.join("\n");
    };
    const form = (d) => ({ vault: d.vault || "", folders: Object.assign({}, d.folders), filename: d.filename || "{title}", properties: d.properties || "" });
    const redraw = () => { if (S().tab === "obsidian" && dlg().classList.contains("open")) PR.settingsRender(); };

    async function load(s) {
      if (s.yoLoading) return;
      s.yoLoading = true;
      const cfg = s.cfg;
      try {
        const d = await PR.api("/api/yanmo/obsidian");
        s.yo = { cfg, form: form(d), orig: JSON.stringify(form(d)), status: d, defaults: d.defaults || {}, placeholders: d.placeholders || [] };
      } catch (err) { s.yo = { cfg, error: err.message }; }
      finally { s.yoLoading = false; redraw(); }
    }
    /* 换了 Vault 位置马上查一下；只换状态那一行，不重画（焦点可能已经在下一个输入框） */
    async function check(s) {
      const vault = s.yo.form.vault.trim();
      try { s.yo.status = await PR.api("/api/yanmo/obsidian/check", { method: "POST", body: { vault } }); }
      catch (err) { s.yo.status = { problem: err.message }; }
      const el = S().tab === "obsidian" && s.yo.form.vault.trim() === vault && dlg().querySelector(".yo-status");
      if (el) el.outerHTML = statusHtml(s.yo.status);
    }

    T.obsidian = {
      render(s) {
        if (!s.yo || s.yo.cfg !== s.cfg) { load(s); return '<p class="hint">' + esc(PR.t("正在读取…")) + "</p>"; }
        if (s.yo.error) return '<p class="yo-status bad">' + esc(s.yo.error) + "</p>";
        const f = s.yo.form, kind = KIND(), ph = PH();
        const input = (attr, value, placeholder) => '<input class="input" ' + attr + ' value="' + esc(value) + '" placeholder="' + esc(placeholder) + '" spellcheck="false" autocomplete="off">';
        return '<p class="hint yo-intro">' + esc(PR.t("把论文笔记、划线、深度剖析、AI 导图和跨论文比较写进 Obsidian 的 Vault，互相用 [[链接]] 连起来。这些设置只存在这台电脑上。")) + "</p>" +
          '<h4 class="set-h">Vault</h4><div class="settings-sec"><div class="field"><span>' + esc(PR.t("Vault 位置")) + '</span><div class="model-row">' +
          input('data-yo="vault" aria-label="' + esc(PR.t("Vault 位置")) + '"', f.vault, PR.t("Vault 文件夹的完整路径")) +
          '<button class="btn line" type="button" data-yo-act="pick">' + esc(PR.t("选择…")) + "</button></div>" + statusHtml(s.yo.status) + "</div></div>" +
          '<h4 class="set-h">' + esc(PR.t("放在哪个文件夹")) + '</h4><div class="settings-sec grid2">' +
          FOLDERS.map((k) => '<label class="field"><span>' + esc(kind[k]) + "</span>" + input('data-yo-folder="' + k + '"', f.folders[k] || "", s.yo.defaults[k] || "") + "</label>").join("") +
          '</div><p class="hint yo-note">' + esc(PR.t("写 Vault 里面的相对位置，没有的文件夹导出时会建好。")) + "</p>" +
          '<h4 class="set-h">' + esc(PR.t("文件名和属性")) + '</h4><div class="settings-sec">' +
          '<label class="field"><span>' + esc(PR.t("论文的文件名")) + "</span>" + input('data-yo="filename"', f.filename, "{title}") +
          '<span class="hint">' + esc(PR.t("能用：")) + (s.yo.placeholders || []).map((p) => "<code>{" + esc(p) + "}</code> " + esc(ph[p] || p)).join("　") +
          "<br>" + esc(PR.t("深度剖析、AI 导图和论文笔记同名，放在各自的文件夹；比较报告用比较的标题。")) + "</span></label>" +
          '<label class="field"><span>' + esc(PR.t("新建笔记时加的属性")) + '</span><textarea class="input yo-props" data-yo="properties" rows="4" spellcheck="false" placeholder="reviewed: false&#10;tags: [paper]">\n' +
          esc(f.properties) + '</textarea><span class="hint">' + esc(PR.t("一行一个“名称: 值”，照原样写进笔记开头的属性。只在第一次建笔记时写，之后你在 Obsidian 里改了，研墨不会改回去。")) + "</span></label></div>" +
          '<h4 class="set-h">' + esc(PR.t("再次导出时")) + '</h4><ul class="hint yo-rules">' +
          "<li>" + esc(PR.t("研墨写的内容在一对标记之间，只换这一段；你在标记外面写的字、改过的属性都保留。")) + "</li>" +
          "<li>" + esc(PR.t("笔记被你挪了位置、改了名，研墨按属性里的 yanmo_id 找到它，原地更新。")) + "</li>" +
          "<li>" + esc(PR.t("不移动、不删除 Vault 里的任何文件；同名的别的文件不覆盖，新笔记的名字后面加 (2)。")) + "</li></ul>";
      },
      sync(s, d) {
        if (!s.yo || !s.yo.form || !d.querySelector("[data-yo]")) return;
        const f = s.yo.form;
        PR.$$("[data-yo]", d).forEach((el) => { f[el.dataset.yo] = el.value; });
        PR.$$("[data-yo-folder]", d).forEach((el) => { f.folders[el.dataset.yoFolder] = el.value; });
      },
      async click(e, s) {
        if (!e.target.closest('[data-yo-act="pick"]') || !s.yo || !s.yo.form) return false;
        T.obsidian.sync(s, dlg());
        const path = await PR.pickFolder({ title: PR.t("选择 Obsidian 的 Vault 文件夹") });
        if (!path) return false;
        s.yo.form.vault = path;
        await check(s);
        return true;
      },
      change(e, s) {
        if (!s.yo || !s.yo.form) return false;
        T.obsidian.sync(s, dlg());
        if (e.target.dataset.yo === "vault") check(s);
        return false;
      },
      dirty(s) {
        return !!(s.yo && s.yo.form && s.yo.cfg === s.cfg && JSON.stringify(s.yo.form) !== s.yo.orig);
      },
    };

    /* settings.js 的 save() 一开头调用：只在改过时存；存不进去（路径不对、属性写错）就回到这一页再报错 */
    PR.yanmoSettingsSave = async function (s) {
      if (!s.yo || !s.yo.form || s.yo.cfg !== s.cfg || JSON.stringify(s.yo.form) === s.yo.orig) return;
      try {
        const body = Object.assign({}, s.yo.form, { properties: trimBlankLines(s.yo.form.properties) });
        const d = await PR.api("/api/yanmo/obsidian", { method: "POST", body });
        Object.assign(s.yo, { form: form(d), orig: JSON.stringify(form(d)), status: d });
      } catch (err) {
        if (s.tab !== "obsidian") { s.tab = "obsidian"; PR.settingsRender(); }
        throw err;
      }
    };
  }

  /* ---------- 导出对话框 ---------- */
  function openSettings() {
    if (PR.openSettings && PR.settingsTabs && PR.settingsTabs.obsidian) return PR.openSettings("obsidian");
    location.href = "/?settings=obsidian";
  }

  function itemsHtml(r, kind, action) {
    const rows = r.items.map((i) => '<li class="yo-item ' + i.action + '"><span class="yo-act">' + esc(action[i.action] || i.action) + '</span><span class="yo-kind">' + esc(kind[i.kind] || i.kind) +
      '</span><span class="yo-path" title="' + esc(i.path) + '">' + esc(i.path) + "</span></li>").join("");
    const skipped = (r.skipped || []).map((s) => '<li class="yo-item skip"><span class="yo-act">' + esc(PR.t("没导出")) + '</span><span class="yo-path">' + esc(s.title + PR.t("：") + s.reason) + "</span></li>").join("");
    return rows || skipped ? '<ul class="yo-items">' + rows + skipped + "</ul>" : '<p class="hint">' + esc(PR.t("没有要导出的内容。")) + "</p>";
  }
  function summary(r, done) {
    const n = (a) => r.items.filter((i) => i.action === a).length;
    const parts = [];
    if (n("create")) parts.push(done ? PR.t("新建了 {n} 篇", { n: n("create") }) : PR.t("新建 {n} 篇", { n: n("create") }));
    if (n("update")) parts.push(done ? PR.t("更新了 {n} 篇", { n: n("update") }) : PR.t("更新 {n} 篇", { n: n("update") }));
    if (n("same")) parts.push(PR.t("{n} 篇没变", { n: n("same") }));
    if (n("conflict")) parts.push(PR.t("{n} 篇没动", { n: n("conflict") }));
    return parts.join(PR.t("，"));
  }

  /* opts: {papers: [id], comparisons: [id], title: 显示用, withPapers: [id]（比较里的论文，可勾选连同导出）} */
  async function exportDialog(opts) {
    let st;
    try { st = await PR.api("/api/yanmo/obsidian"); } catch (err) { return PR.toast(esc(err.message)); }
    const papers = opts.papers || [], comparisons = opts.comparisons || [], extra = (opts.withPapers || []).filter((id) => !papers.includes(id));
    const saved = PR.ls.get(KINDS_KEY, { deep: true, map: true, papers: true });
    const kind = KIND(), action = ACTION();
    const box = PR.el("div", { class: "dialog-backdrop open yanmo-obsidian" }, '<div class="dialog" role="dialog" aria-modal="true" aria-label="' + esc(PR.t("导出到 Obsidian")) + '"></div>');
    const dialog = box.querySelector(".dialog");
    document.body.appendChild(box);
    let busy = false, downOnBackdrop = false, seq = 0, last = null;
    const close = () => { if (busy) return; document.removeEventListener("keydown", onKey, true); box.remove(); };
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } };
    document.addEventListener("keydown", onKey, true);
    box.addEventListener("pointerdown", (e) => { downOnBackdrop = e.target === box; });
    const head = "<h2>" + esc(PR.t("导出到 Obsidian")) + "</h2>" + (opts.title ? '<p class="yo-what">' + esc(opts.title) + "</p>" : "");

    if (!st.ready) {
      dialog.innerHTML = head + '<p class="hint">' + esc(st.problem || PR.t("还没有填 Vault 的位置")) + "</p>" +
        '<div class="actions"><button class="btn" data-yo-x="close">' + esc(PR.t("取消")) + '</button><button class="btn accent" data-yo-x="settings">' + esc(PR.t("去设置")) + "</button></div>";
    } else {
      const check = (k, label, on) => '<label class="yo-check"><input type="checkbox" data-yo-kind="' + k + '"' + (on ? " checked" : "") + ">" + esc(label) + "</label>";
      dialog.innerHTML = head + '<p class="hint yo-vault">' + esc(PR.t("Vault：{path}", { path: st.vault })) + "</p>" +
        (extra.length ? check("papers", PR.t("连同这 {n} 篇论文的笔记一起导出", { n: extra.length }), saved.papers !== false) : "") +
        (papers.length || extra.length ? '<div class="yo-kinds"><span class="yo-always">' + esc(PR.t("论文笔记和划线总会导出")) + "</span>" +
          check("deep", PR.t("深度剖析"), saved.deep !== false) + check("map", PR.t("AI 导图"), saved.map !== false) + "</div>" : "") +
        '<div class="yo-preview" aria-live="polite"><p class="hint">' + esc(PR.t("正在查看会写哪些笔记…")) + "</p></div>" +
        '<div class="actions"><button class="btn" data-yo-x="settings">' + esc(PR.t("设置…")) + '</button><span class="grow"></span><button class="btn" data-yo-x="close">' + esc(PR.t("取消")) +
        '</button><button class="btn accent" data-yo-x="go" disabled>' + esc(PR.t("导出")) + "</button></div>";
    }
    const $ = (sel) => dialog.querySelector(sel);
    const body = (dry) => {
      const on = (k) => { const el = $('[data-yo-kind="' + k + '"]'); return el ? el.checked : false; };
      const withExtra = extra.length && on("papers");
      return { papers: papers.concat(withExtra ? extra : []), comparisons, kinds: ["deep", "map"].filter(on), dry };
    };
    async function preview() {
      if (!st.ready) return;
      const mine = ++seq;
      const b = body(true);
      $("[data-yo-x='go']").disabled = true;
      const kinds = $(".yo-kinds");
      if (kinds) kinds.hidden = !b.papers.length;
      if (!b.papers.length && !b.comparisons.length) { $(".yo-preview").innerHTML = '<p class="hint">' + esc(PR.t("没有要导出的内容。")) + "</p>"; return; }
      try {
        const r = await PR.api("/api/yanmo/obsidian/export", { method: "POST", body: b });
        if (mine !== seq) return;
        last = r;
        $(".yo-preview").innerHTML = '<p class="yo-sum">' + esc(summary(r, false) || PR.t("没有要导出的内容。")) + "</p>" + itemsHtml(r, kind, action) +
          (r.items.some((i) => i.action === "conflict") ? '<p class="hint">' + esc(PR.t("“没动”的笔记里研墨的标记被删掉了，为了不覆盖你写的内容，这次不改它。想让研墨接着更新，把它挪走或删掉再导出。")) + "</p>" : "");
        $("[data-yo-x='go']").disabled = !r.items.some((i) => i.action === "create" || i.action === "update");
      } catch (err) {
        if (mine === seq) $(".yo-preview").innerHTML = '<p class="yo-status bad">' + esc(err.message) + "</p>";
      }
    }
    async function go() {
      const b = body(false);
      PR.ls.set(KINDS_KEY, { deep: b.kinds.includes("deep"), map: b.kinds.includes("map"), papers: !extra.length || b.papers.length > papers.length });
      busy = true;
      PR.$$("button, input", dialog).forEach((el) => { el.disabled = true; });
      $(".yo-preview").innerHTML = '<p class="hint">' + esc(PR.t("正在导出…")) + "</p>";
      try {
        const r = await PR.api("/api/yanmo/obsidian/export", { method: "POST", body: b });
        busy = false;
        const ok = r.items.filter((i) => i.action !== "conflict");
        const first = ok.find((i) => i.kind === "compare") || ok[0];  // 导出比较时打开比较报告，否则打开第一篇的论文笔记
        dialog.innerHTML = head + '<p class="yo-sum done">' + esc(summary(r, true) || PR.t("没有要导出的内容。")) + "</p>" + itemsHtml(r, kind, action) +
          '<div class="actions">' + (first ? '<button class="btn" data-yo-x="open" data-path="' + esc(first.path) + '">' + esc(PR.t("在 Obsidian 中打开")) + "</button>" : "") +
          '<span class="grow"></span><button class="btn accent" data-yo-x="close">' + esc(PR.t("完成")) + "</button></div>";
      } catch (err) {
        busy = false;
        PR.$$("button, input", dialog).forEach((el) => { el.disabled = false; });
        $(".yo-preview").innerHTML = '<p class="yo-status bad">' + esc(PR.t("导出失败：{msg}", { msg: err.message })) + "</p>";
        if (last) $("[data-yo-x='go']").disabled = false;
      }
    }
    box.addEventListener("change", (e) => { if (e.target.matches("[data-yo-kind]")) preview(); });
    box.addEventListener("click", async (e) => {
      if (e.target === box && downOnBackdrop) return close();
      const b = e.target.closest("[data-yo-x]");
      if (!b || b.disabled) return;
      const x = b.dataset.yoX;
      if (x === "close") close();
      else if (x === "settings") { close(); openSettings(); }
      else if (x === "go") go();
      else if (x === "open") {
        try { await PR.api("/api/yanmo/obsidian/open", { method: "POST", body: { path: b.dataset.path } }); }
        catch (err) { PR.toast(esc(err.message)); }
      }
    });
    preview();
  }

  PR.yanmoObsidian = {
    available, statusHtml, summary,
    export: exportDialog,
    /* 阅读页“导出笔记”对话框里的另一条路：导出到 Obsidian（关掉原对话框再开） */
    readerLink() {
      if (!available() || !PR.pid) return "";
      return '<p class="yo-alt"><button class="linkish" type="button" data-yo-reader>' + esc(PR.t("导出到 Obsidian…")) + "</button>" +
        '<span class="hint">' + esc(PR.t("写进 Vault，和深度剖析、AI 导图互相链接；再导出只更新研墨写的部分。")) + "</span></p>";
    },
  };
  document.addEventListener("click", (e) => {
    if (!e.target.closest("[data-yo-reader]")) return;
    const d = e.target.closest(".dialog-backdrop");
    if (d) d.classList.remove("open");
    const m = (PR.state && PR.state.paper && PR.state.paper.meta) || {};
    exportDialog({ papers: [PR.pid], title: m.title_zh || m.title_en || "" });
  });
})(window.PR);

/* 研墨：顶栏的界面语言按钮，点开选简体中文、繁體中文、English（替代上游只在中、英之间来回切的 lang-toggle.js）。
   按钮上写当前语言；菜单里每种语言用它自己的文字写，看不懂当前界面也找得到。
   “跟随系统”仍在 设置 → 阅读 → 界面语言 里选。离线单文件版没有服务存设置，不显示。 */
(function (PR) {
  "use strict";
  const btn = PR.$("#langBtn");
  if (!btn) return;
  if (location.protocol === "file:") { btn.hidden = true; return; }
  // [界面语言, 按钮上的短名, 菜单里的名字]：都用该语言自己的文字，不随界面翻译
  const LANGS = [["zh", "简", "简体中文"], ["zh-Hant", "繁", "繁體中文"], ["en", "EN", "English"]];  // i18n-ok
  const current = LANGS.find(l => l[0] === PR.lang) || LANGS[0];
  btn.textContent = current[1];
  btn.title = PR.t("界面语言");
  btn.setAttribute("aria-haspopup", "menu");

  async function choose(lang) {
    if (lang === PR.lang) return;
    btn.disabled = true;
    try {
      await PR.api("/api/prefs", { method: "POST", body: { ui: { lang } } });
      PR.yanmoSync?.announce({ lang });
      try { if (PR.lib && PR.lib.lastData) sessionStorage.setItem("easyread-lib-snap", JSON.stringify({ t: Date.now(), d: PR.lib.lastData })); } catch (e) { /* 存不下就普通刷新 */ }
      // 科研看板的标签页记在 #find 这样的锚点里；跳转去掉了锚点，先记下来，换完语言回到同一页
      try { if (location.hash) sessionStorage.setItem("yanmo-lang-hash", JSON.stringify({ path: location.pathname, hash: location.hash })); } catch (e) { /* 记不下就回到默认页 */ }
      location.replace(location.href.split("#")[0]);  // 不用 reload：普通跳转才有淡入淡出（library.css 的 @view-transition）
    } catch (e) {
      btn.disabled = false;
      PR.toast(PR.t("保存失败：{msg}", { msg: PR.esc(e.message) }));
    }
  }

  btn.onclick = () => PR.menu(btn, LANGS.map(([lang, , name]) => ({ label: (lang === PR.lang ? "✓ " : "") + name, fn: () => choose(lang) })));
  PR.yanmoSetLang = choose;  // 研墨：供命令面板复用
  PR.yanmoLangs = LANGS;  // 给测试看
})(window.PR);

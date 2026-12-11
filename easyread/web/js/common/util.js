/* 共用小工具。所有脚本共用全局 PR 命名空间（不打包、不用构建，也能内联成单文件离线版）。 */
window.PR = window.PR || {};
(function (PR) {
  "use strict";

  PR.$ = (sel, root) => (root || document).querySelector(sel);
  PR.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  PR.el = function (tag, attrs, html) {
    const e = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    if (html != null) e.innerHTML = html;
    return e;
  };

  /* 译文语言的名字跟着界面语言写：中文界面“日语”，英文界面“Japanese” */
  PR.TARGETS = [["zh", PR.t("简体中文")], ["zh-Hant", PR.t("繁体中文")], ["en", PR.t("英语")], ["ja", PR.t("日语")], ["ko", PR.t("韩语")], ["es", PR.t("西班牙语")], ["fr", PR.t("法语")], ["de", PR.t("德语")], ["it", PR.t("意大利语")]];
  // 按钮上（“翻译成中文”）简体照旧叫中文，只在选语言的下拉里分简繁
  // 研墨：PaperRead 记的 zh-TW 等写法认成繁体；auto（跟随界面语言）换成当前实际的译文语言
  PR.canonTarget = (code) => ({ "zh-TW": "zh-Hant", "zh-HK": "zh-Hant", "zh-MO": "zh-Hant", "zh-Hans": "zh", "zh-CN": "zh", auto: PR.target })[code] || code;
  PR.targetName = (code) => { code = PR.canonTarget(code); return code === "zh" || !code ? PR.t("中文") : (PR.TARGETS.find(([k]) => k === code) || PR.TARGETS[0])[1]; };

  /* 论文标题哪个当主标题：译文语言和界面语言一样时用译文标题（中文界面看中文译文），
     繁体也算中文；否则用英文原标题，译文标题放第二行。short 是侧栏用的短标题。
     译成英文时原标题可能是别的语言，不标 lang；原文本来就是英文、标题照抄的，第二行不重复 */
  PR.titles = function (i) {
    const tr = i.title_zh || "", en = i.title_en || "", lang = i.target || "zh";
    if (i.display_title) {
      const sub = tr && PR.lang.split("-")[0] === lang.split("-")[0] ? tr : en;
      return { main: i.display_title, short: i.display_title, sub: sub === i.display_title ? "" : sub, subLang: sub === tr ? lang : "" };
    }
    if (tr && (PR.lang.split("-")[0] === lang.split("-")[0] || !en)) return { main: tr, sub: tr === en ? "" : en, subLang: lang === "en" ? "" : "en", short: i.short_zh || tr.split(/[：:]/)[0] };
    return { main: en || PR.t("（未命名）"), sub: tr, subLang: lang, short: en.split(/:\s/)[0] || PR.t("（未命名）") };
  };

  PR.esc = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  /* 和 Python store.text_hash 一致：FNV-1a 32 位，按 UTF-16 码元 */
  PR.hashText = function (s) {
    let h = 0x811c9dc5;
    s = s || "";
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ("0000000" + h.toString(16)).slice(-8);
  };

  PR.nowIso = function () {
    const d = new Date();
    const off = -d.getTimezoneOffset();
    const pad = (n) => String(Math.floor(Math.abs(n))).padStart(2, "0");
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" +
      pad(d.getMinutes()) + ":" + pad(d.getSeconds()) + "." + String(d.getMilliseconds()).padStart(3, "0") +
      (off >= 0 ? "+" : "-") + pad(off / 60) + ":" + pad(off % 60);
  };

  PR.shortTime = function (iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d)) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return PR.t("{m}月{d}日 {time}", { m: d.getMonth() + 1, d: d.getDate(), time: pad(d.getHours()) + ":" + pad(d.getMinutes()) });
  };
  PR.relTime = function (iso) {
    if (!iso) return "";
    const s = (Date.now() - new Date(iso)) / 1000;
    if (s < 60) return PR.t("刚刚");
    if (s < 3600) return PR.t("{n} 分钟前", { n: Math.floor(s / 60) });
    if (s < 86400) return PR.t("{n} 小时前", { n: Math.floor(s / 3600) });
    if (s < 86400 * 30) return PR.t("{n} 天前", { n: Math.floor(s / 86400) });
    return new Date(iso).toLocaleDateString(PR.lang === "en" ? "en-US" : PR.lang === "zh-Hant" ? "zh-TW" : "zh-CN");
  };

  PR.uid = (p) => (p || "n") + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  PR.debounce = function (fn, ms) {
    let t;
    const f = function () { clearTimeout(t); t = setTimeout(() => fn.apply(this, arguments), ms); };
    f.flush = () => { clearTimeout(t); fn(); };
    f.cancel = () => clearTimeout(t);
    return f;
  };
  PR.throttle = function (fn, ms) {
    let last = 0, t;
    return function () {
      const now = Date.now(), wait = ms - (now - last);
      clearTimeout(t);
      if (wait <= 0) { last = now; fn(); } else t = setTimeout(() => { last = Date.now(); fn(); }, wait);
    };
  };

  PR.ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };
  try { // 改名前（coread-*）存的偏好搬过来
    Object.keys(localStorage).filter((k) => k.startsWith("coread-")).forEach((k) => {
      const nk = "easyread-" + k.slice(7);
      if (localStorage.getItem(nk) == null) localStorage.setItem(nk, localStorage.getItem(k));
      localStorage.removeItem(k);
    });
  } catch (e) { /* ignore */ }

  /* 偏好存到本机数据目录的 prefs.json（换浏览器、清缓存都还在）；localStorage 只当缓存。离线单文件版没有服务，只用缓存。 */
  let prefQueue = {}, prefT = null;
  PR.savePrefs = function (section, obj) {
    prefQueue[section] = Object.assign(prefQueue[section] || {}, obj);
    clearTimeout(prefT);
    prefT = setTimeout(flushPrefs, 700);
  };
  function flushPrefs(leaving) {
    clearTimeout(prefT);
    if (!PR.token || location.protocol === "file:" || !Object.keys(prefQueue).length) return;
    const body = prefQueue; prefQueue = {};
    if (leaving) {  // 关页面、刷新时：keepalive 让请求在页面走掉后也能发完
      return fetch("/api/prefs", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json", "X-Token": PR.token }, body: JSON.stringify(body) }).catch(() => {});
    } else return PR.api("/api/prefs", { method: "POST", body }).catch(() => { /* 下次改动再存 */ });
  }
  window.addEventListener("pagehide", () => flushPrefs(true));
  PR.flushPrefs = () => flushPrefs(true);
  /* 桌面版退出前会来问一句：把偏好和补存写回去再停后端（见 electron/main.cjs） */
  if (window.easyreadDesktop && window.easyreadDesktop.onBeforeQuit) {
    window.easyreadDesktop.onBeforeQuit(() => Promise.all([flushPrefs(true), PR.flushProgress?.()]));
  }
  PR.loadPrefs = async function () {
    if (location.protocol === "file:") return {};
    try {
      const p = await PR.api("/api/prefs");
      if (p.reader) PR.ls.set("easyread-prefs", Object.assign(PR.ls.get("easyread-prefs", {}), p.reader));
      if (p.keys) PR.ls.set("easyread-keys", Object.fromEntries(Object.entries(p.keys).filter(([, v]) => v !== null)));
      return p;
    } catch (e) { return {}; }
  };

  PR.autosize = function (ta) { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + 2 + "px"; };

  /* 图标：线性 20×20 */
  const P = {
    menu: "M3 5.5h14M3 10h14M3 14.5h9",
    back: "M12.5 4.5L7 10l5.5 5.5",
    search: "M9 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM13.5 13.5L17 17",
    plus: "M10 4v12M4 10h12",
    lock: "M6.5 9V6.5a3.5 3.5 0 0 1 7 0V9M5 9h10v8H5z",  // 研墨：仅本地模型
    gear: "M8.58 4.69L8.73 2.81L11.27 2.81L11.42 4.69A5.5 5.5 0 0 1 12.75 5.24L14.19 4.02L15.98 5.81L14.76 7.25A5.5 5.5 0 0 1 15.31 8.58L17.19 8.73L17.19 11.27L15.31 11.42A5.5 5.5 0 0 1 14.76 12.75L15.98 14.19L14.19 15.98L12.75 14.76A5.5 5.5 0 0 1 11.42 15.31L11.27 17.19L8.73 17.19L8.58 15.31A5.5 5.5 0 0 1 7.25 14.76L5.81 15.98L4.02 14.19L5.24 12.75A5.5 5.5 0 0 1 4.69 11.42L2.81 11.27L2.81 8.73L4.69 8.58A5.5 5.5 0 0 1 5.24 7.25L4.02 5.81L5.81 4.02L7.25 5.24A5.5 5.5 0 0 1 8.58 4.69ZM12.4 10a2.4 2.4 0 1 0 -4.8 0a2.4 2.4 0 1 0 4.8 0z",
    star: "M10 3l2.1 4.4 4.8.6-3.5 3.3.9 4.7L10 13.7 5.7 16l.9-4.7L3.1 8l4.8-.6z",
    note: "M4 4.5h12v8.5H9l-3.5 3v-3H4z",
    edit: "M13 3.5l3.5 3.5L7.5 16 3.5 16.5 4 12.5z",
    en: "M8.5 5h-5v10h5M3.5 10h4.5M12 9v6M12 11c.6-1.3 1.5-2 2.7-2 1.1 0 1.8.8 1.8 2.1V15",
    page: "M5 2.5h6.5L15 6v11.5H5zM11 2.5V6h4",
    redo: "M15.5 8.5A6 6 0 1 0 16 12M16 4v4.5h-4.5",
    copy: "M7 7h9v9H7zM4 13V4h9",
    trash: "M4 6h12M8 6V4h4v2M5.5 6l.8 10h7.4l.8-10",
    pdf: "M5 2.5h6.5L15 6v11.5H5zM7.5 10h5M7.5 13h5",
    book: "M3.5 4.5c2.5-.8 4.8-.5 6.5.8 1.7-1.3 4-1.6 6.5-.8v11c-2.5-.8-4.8-.5-6.5.8-1.7-1.3-4-1.6-6.5-.8zM10 5.3v11",
    panel: "M3.5 4h13v12h-13zM12 4v12",
    upload: "M10 13V4M6.5 7.5L10 4l3.5 3.5M4 13.5V16h12v-2.5",
    x: "M5 5l10 10M15 5L5 15",
    folder: "M2.5 5.5v10h15V7.5H9.5l-2-2z",
    cloud: "M6 15.5h8.5a3.5 3.5 0 0 0 .4-6.97A5 5 0 0 0 5.3 9.6 3 3 0 0 0 6 15.5z",
    marker: "M11.5 3.5l4 4-6.5 6.5H5v-4zM4 17h12",
    chevron: "M6 8l4 4 4-4",
    arrowUp: "M10 15.5V4.5M5.5 9L10 4.5 14.5 9",
    stop: "M6.5 6.5h7v7h-7z",
    underline: "M6 3.5v5.5a4 4 0 0 0 8 0V3.5M4.5 16.5h11",
    more: "M5 10h.01M10 10h.01M15 10h.01",
    download: "M10 4v9M6.5 9.5L10 13l3.5-3.5M4 16h12",
    log: "M5 5h10M5 8.5h10M5 12h7M5 15.5h5",
    check: "M4.5 10.5l3.5 3.5 7.5-8",
    tag: "M3.5 3.5h6l7 7-6 6-7-7zM7 7h.01",
    pin: "M7.5 3.5h5l-.7 4.3 2.7 2.7v1.2h-9v-1.2l2.7-2.7zM10 11.7v4.8",
    link: "M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-1 1M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l1-1",
    sparkle: "M10 3v4M10 13v4M3 10h4M13 10h4M5.5 5.5l2 2M12.5 12.5l2 2M14.5 5.5l-2 2M7.5 12.5l-2 2",
    question: "M7.5 7.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.4v.8M10 14.5v.01M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16z",
  };
  PR.HL_COLORS = [["yellow", PR.t("黄")], ["green", PR.t("绿")], ["blue", PR.t("蓝")], ["pink", PR.t("红")]];  // pink 历史上叫粉，现在画成红
  PR.logo = (cls) => '<svg class="' + (cls || "mark") + '" viewBox="0 0 32 32" aria-hidden="true"><rect x="1" y="1" width="30" height="30" rx="8" fill="#1d2427"/><path d="M24.66 17.81Q24.66 18.11 24.56 18.36Q24.45 18.6 24 18.88Q23.54 19.16 22.57 19.52Q21.6 19.87 19.84 20.43Q19.89 20.89 19.87 21.2Q19.84 21.5 19.73 21.72Q19.61 21.94 19.36 22.13Q19.1 22.32 18.69 22.58Q19.1 23.24 19.41 23.48Q19.71 23.72 20.07 23.77Q20.63 23.82 20.98 24.16Q21.32 24.49 21.68 25.25Q21.83 25.61 21.78 25.94Q21.73 26.27 21.4 26.3Q20.83 26.32 20.27 26.26Q19.71 26.2 19.61 26.14Q19.25 25.97 18.63 25.91Q18.01 25.86 17.33 25.97Q16.65 26.07 16.02 26.28Q15.38 26.5 14.97 26.86Q14.74 27.06 14.33 26.97Q13.93 26.88 13.54 26.63Q13.16 26.37 12.91 26.06Q12.65 25.74 12.7 25.51Q12.88 24.74 13.4 24.55Q13.93 24.36 14.72 24.36Q15.02 24.23 15.46 24.03Q15.89 23.82 16.2 23.57Q16.2 23.47 16.16 23.24Q16.12 23.01 16.07 22.96Q15.51 23.16 14.96 23.2Q14.41 23.24 13.93 23.16Q13.37 23.06 12.96 22.82Q12.55 22.58 12.55 22.4Q12.55 22.19 12.7 21.95Q12.86 21.71 13.14 21.66Q13.7 21.56 13.94 21.5Q14.18 21.45 14.31 21.38Q14.33 21.17 14.16 20.88Q13.98 20.59 13.7 20.41Q13.01 20.64 12.61 20.6Q12.22 20.56 11.86 20.31Q11.63 20.15 11.3 20.17Q10.97 20.18 10.63 20.33Q10.28 20.49 9.94 20.74Q9.59 21 9.34 21.3Q9.11 21.58 8.78 21.87Q8.45 22.17 8.22 22.12Q7.78 22.01 7.59 21.61Q7.4 21.2 7.35 20.71Q7.3 20.31 7.52 19.94Q7.73 19.57 8.27 19.36Q8.55 19.24 8.4 19.52Q8.19 19.8 8.52 19.92Q8.85 20.05 9.72 19.72Q10.69 19.36 11.44 19.22Q12.19 19.08 12.98 19.21Q13.03 18.7 12.63 18.42Q12.3 18.5 11.93 18.51Q11.56 18.52 10.89 18.57Q10.77 18.57 10.77 18.54Q10.77 18.5 10.97 18.42Q11.3 18.29 11.75 18.22Q12.19 18.14 12.58 18.09Q12.45 17.6 12.4 17.03Q12.35 16.46 12.47 16.13Q12.83 15 13.12 14.28Q13.42 13.55 13.8 13.05Q14.18 12.56 14.76 12.2Q15.33 11.84 16.25 11.46Q16.22 11.36 16.21 11.24Q16.2 11.13 16.12 11.08Q15.66 10.88 15.3 10.56Q14.95 10.24 14.92 9.96Q14.87 9.55 15.3 8.76Q15.74 7.97 16.63 7.26Q17.09 6.9 17.48 6.92Q17.88 6.95 18.17 7.24Q18.46 7.54 18.6 8.05Q18.74 8.56 18.69 9.17Q20.02 8.4 20.67 7.77Q21.32 7.13 21.46 6.66Q21.6 6.18 21.32 5.88Q21.04 5.57 20.48 5.47Q20.2 5.42 19.75 5.52Q19.31 5.62 18.77 5.84Q18.23 6.06 17.69 6.35Q17.14 6.64 16.68 6.97Q14.9 8.27 13.65 9.45Q12.98 10.24 12.35 11.12Q11.71 12 11.3 12.61Q11.02 13.04 10.83 12.99Q10.64 12.94 10.43 12.43Q10.23 11.87 10.22 11.33Q10.2 10.8 10.36 10.62Q10.51 10.44 10.65 10.25Q10.79 10.06 10.97 9.77Q11.15 9.47 11.39 9.03Q11.63 8.58 11.99 7.89Q12.27 7.38 12.33 7.09Q12.4 6.8 12.4 6.44Q12.4 6.16 12.59 6.13Q12.78 6.11 12.86 6.34Q12.93 6.54 13.01 7.03Q13.09 7.51 13.14 8.05Q14.51 6.95 15.51 6.3Q16.5 5.65 17.25 5.28Q18.01 4.91 18.62 4.78Q19.23 4.66 19.84 4.6Q20.22 4.58 20.72 4.71Q21.22 4.83 21.66 5.17Q22.11 5.5 22.42 6.04Q22.72 6.59 22.72 7.43Q22.72 8.15 21.74 8.98Q20.76 9.8 18.46 10.88Q18.97 11.46 19.22 11.84Q19.46 12.23 19.46 12.51Q19.46 12.74 19.31 13.05Q19.15 13.37 19.02 13.7Q19.38 13.78 19.55 13.99Q19.71 14.19 19.71 14.98Q19.71 15.21 19.68 15.4Q19.64 15.59 19.46 15.79Q19.28 16 18.95 16.25Q18.62 16.51 18.01 16.92Q18.01 17.07 18.03 17.24Q18.06 17.4 18.11 17.48Q19.56 17.02 20.71 16.76Q21.85 16.51 22.93 16.46Q23.64 16.43 24.16 16.83Q24.68 17.22 24.66 17.81ZM16.76 8.48Q16.55 8.43 16.21 8.8Q15.86 9.17 15.81 9.68Q15.79 9.88 15.98 9.98Q16.17 10.08 16.68 10.06Q16.86 9.58 16.87 9.13Q16.88 8.68 16.76 8.48ZM15.69 14.27Q15.1 14.34 14.56 14.57Q14.03 14.8 13.62 15.13Q13.21 15.46 12.95 15.86Q12.68 16.25 12.65 16.71Q12.63 16.97 12.66 17.34Q12.7 17.71 12.83 18.01Q13.31 17.91 14.03 17.75Q14.74 17.58 15.28 17.35Q14.77 16.99 14.45 16.79Q14.13 16.59 14.13 16.33Q14.13 15.85 14.53 15.58Q14.92 15.31 15.56 15.08Q15.66 15 15.67 14.69Q15.69 14.37 15.69 14.27ZM16.04 18.27Q15.97 18.17 15.9 18.1Q15.84 18.04 15.79 17.99Q15.2 18.19 14.55 18.27Q13.9 18.34 13.11 18.37Q13.11 18.5 13.16 18.7Q13.21 18.9 13.34 19.11Q14.16 18.9 14.88 18.7Q15.61 18.5 16.04 18.27ZM21.88 17.78Q21.42 17.83 20.86 17.92Q20.3 18.01 19.76 18.14Q19.23 18.27 18.77 18.4Q18.31 18.52 18.06 18.65Q18.01 18.8 17.99 18.99Q17.98 19.19 17.98 19.39Q18.29 19.36 18.64 19.44Q19 19.52 19.48 19.67Q20.48 19.16 21.03 18.79Q21.57 18.42 21.83 18.19Q22.08 17.96 22.06 17.86Q22.03 17.76 21.88 17.78ZM17.04 19.82Q17.06 19.62 17.05 19.43Q17.04 19.24 16.93 19.06Q16.58 19.26 15.93 19.55Q15.28 19.85 14.39 20.2Q14.59 20.41 14.72 20.56Q14.84 20.71 15.05 20.84Q16.12 20.49 16.51 20.28Q16.91 20.08 17.04 19.82ZM19.15 23.77Q19.1 23.57 18.95 23.28Q18.8 22.98 18.57 22.83Q17.9 23.57 18.29 23.85Q18.52 23.82 18.74 23.82Q18.97 23.82 19.15 23.77Z" fill="#f5efe1"/><rect x="22.2" y="22.2" width="5.6" height="5.6" rx="1.2" fill="#b23a2c"/></svg>';
  PR.icon = (name, cls) => '<svg class="i' + (cls ? " " + cls : "") + '" viewBox="0 0 20 20" aria-hidden="true"><path d="' + (P[name] || "") + '"/></svg>';
  PR.icons = { menu: PR.icon("menu"), edit: PR.icon("edit", "sm"), note: PR.icon("note", "sm") };

  PR.toast = function (html, action, ms) {
    let t = PR.$("#toast");
    if (!t) { t = PR.el("div", { id: "toast", role: "status" }); document.body.appendChild(t); }
    t.innerHTML = "<span>" + html + "</span>";
    if (action) {
      const b = PR.el("button", { text: action.label });
      b.onclick = () => { t.classList.remove("open"); action.fn(); };
      t.appendChild(b);
    }
    t.classList.add("open");
    clearTimeout(PR._toastT);
    PR._toastT = setTimeout(() => t.classList.remove("open"), ms || 4200);
  };

  /* 服务接口：写操作带页面加载时拿到的令牌 */
  PR.api = async function (path, opts) {
    opts = opts || {};
    const headers = Object.assign({}, opts.headers || {});
    let body = opts.body;
    if (body != null && !(body instanceof Blob) && !(body instanceof ArrayBuffer)) { body = JSON.stringify(body); headers["Content-Type"] = "application/json"; }
    if (opts.method && opts.method !== "GET") headers["X-Token"] = PR.token || "";
    const r = await fetch(path, { method: opts.method || "GET", headers, body, cache: "no-store" });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const err = new Error(data.error || PR.t("请求失败 {status}", { status: r.status }));
      if (data.code) err.code = data.code;  // 研墨：透传服务端错误码（如网页被拦）
      throw err;
    }
    return data;
  };

  /* 主题：文献库和阅读页共用 */
  PR.applyTheme = function (theme) {
    const dark = theme === "dark" || (theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  };

  /* 简单事件总线 */
  const subs = {};
  PR.on = (ev, fn) => (subs[ev] = subs[ev] || []).push(fn);
  PR.emit = (ev, data) => (subs[ev] || []).forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } });

  /* 通用下拉菜单：items = [{label, icon, kbd, disabled, fn, items} | "-"] */
  // 研墨：支持 items 嵌套子菜单（悬停展开、200ms 防误收延迟、点击展开、Esc 逐级收起）
  const SUB_DELAY = 200;
  const subPool = [];
  let menuLevels = [];
  let subTimer = null, pendingDepth = -1, pendingIdx = -1;

  function clearSubTimer() {
    if (subTimer) { clearTimeout(subTimer); subTimer = null; }
    pendingDepth = -1;
    pendingIdx = -1;
  }

  // 和上游一致：空的 items 当普通菜单项；danger 项标红
  const hasSubItems = (it) => !!it && Array.isArray(it.items) && it.items.length > 0;

  function renderMenuItems(items) {
    return '<div class="menu-list">' + items.map((it, i) => {
      if (it === "-") return "<hr>";
      const sub = hasSubItems(it);
      return '<button type="button" data-i="' + i + '"' + (it.danger ? ' class="danger"' : "") + (it.disabled ? " disabled" : "") +
        (sub ? ' aria-haspopup="menu" aria-expanded="false"' : "") + ">" +
        (it.icon ? PR.icon(it.icon, "sm") : "") + "<span>" + PR.esc(it.label) + "</span>" +
        (sub ? '<span class="menu-arrow" aria-hidden="true">›</span>' : (it.kbd ? '<span class="kbd">' + PR.esc(it.kbd) + "</span>" : "")) +
        "</button>";
    }).join("") + "</div>";
  }

  function closeMenuFrom(depth) {
    clearSubTimer();
    for (let d = menuLevels.length - 1; d >= depth; d--) {
      const lv = menuLevels[d];
      lv.el.classList.remove("open");
      if (lv.trigger) {
        lv.trigger.classList.remove("kb-on");
        lv.trigger.setAttribute("aria-expanded", "false");
      }
    }
    if (menuLevels.length > depth) menuLevels.length = depth;
    if (depth > 0 && menuLevels[depth - 1]) menuLevels[depth - 1].openIndex = -1;
  }

  function ensureSubEl(depth) {
    let el = subPool[depth - 1];
    if (!el || el.isConnected === false) {
      el = PR.el("div", { class: "menu menu-sub", "data-menu-level": String(depth) });
      document.body.appendChild(el);
      subPool[depth - 1] = el;
      bindMenuPanel(el, depth);
    }
    return el;
  }

  function openSubmenu(parentDepth, idx, triggerBtn) {
    clearSubTimer();
    const parent = menuLevels[parentDepth];
    if (!parent) return;
    const it = parent.items[idx];
    if (!it || it.disabled || !hasSubItems(it)) return;
    if (parent.openIndex === idx && menuLevels[parentDepth + 1]) {
      closeMenuFrom(parentDepth + 2);
      return;
    }
    closeMenuFrom(parentDepth + 1);
    const depth = parentDepth + 1;
    const subEl = ensureSubEl(depth);
    subEl.innerHTML = renderMenuItems(it.items);
    subEl.scrollTop = 0;
    const maxH = Math.max(80, innerHeight - 16);
    subEl.style.maxHeight = maxH + "px";
    subEl.style.zIndex = String(100 + depth);
    subEl.classList.add("open");

    const pr = parent.el.getBoundingClientRect();
    const br = triggerBtn.getBoundingClientRect();
    const w = subEl.offsetWidth;
    const h = Math.min(subEl.offsetHeight, maxH);
    let x;
    if (pr.right + 2 + w <= innerWidth - 8) x = pr.right + 2;
    else if (pr.left - 2 - w >= 8) x = pr.left - 2 - w;
    else {
      const preferRight = innerWidth - pr.right >= pr.left;
      x = Math.max(8, Math.min(innerWidth - w - 8, preferRight ? pr.right + 2 : pr.left - 2 - w));
    }
    const y = Math.max(8, Math.min(innerHeight - h - 8, br.top - 5));
    subEl.style.left = x + "px";
    subEl.style.top = y + "px";

    triggerBtn.classList.add("kb-on");
    triggerBtn.setAttribute("aria-expanded", "true");
    parent.openIndex = idx;
    menuLevels[depth] = { el: subEl, items: it.items, openIndex: -1, trigger: triggerBtn };
  }

  function bindMenuPanel(el, depth) {
    if (el._prMenuBound) return;
    el._prMenuBound = true;
    el.addEventListener("click", (e) => {
      const b = e.target && e.target.closest ? e.target.closest("[data-i]") : null;
      if (!b || b.disabled) return;
      const lv = menuLevels[depth];
      if (!lv) return;
      const idx = +b.dataset.i, it = lv.items[idx];
      if (!it || it.disabled) return;
      if (hasSubItems(it)) {
        openSubmenu(depth, idx, b);
        return;
      }
      PR.closeMenu();
      if (typeof it.fn === "function") it.fn();
    });
    el.addEventListener("mouseover", (e) => {
      if (subTimer && pendingDepth >= 0 && pendingDepth < depth) clearSubTimer();
      const b = e.target && e.target.closest ? e.target.closest("[data-i]") : null;
      if (!b) return;
      const lv = menuLevels[depth];
      if (!lv) return;
      const idx = +b.dataset.i, it = lv.items[idx];
      const hasSub = hasSubItems(it) && !it.disabled && !b.disabled;
      if (lv.openIndex === idx) {
        if (subTimer && pendingDepth === depth) clearSubTimer();
        return;
      }
      if (lv.openIndex < 0) {
        if (hasSub) openSubmenu(depth, idx, b);
        return;
      }
      if (subTimer && pendingDepth === depth && pendingIdx === idx) return;
      clearSubTimer();
      pendingDepth = depth;
      pendingIdx = idx;
      subTimer = setTimeout(() => {
        subTimer = null; pendingDepth = -1; pendingIdx = -1;
        if (menuLevels[depth] !== lv) return;
        if (hasSub) openSubmenu(depth, idx, b);
        else closeMenuFrom(depth + 1);
      }, SUB_DELAY);
    });
  }

  function isInsideMenu(target) {
    if (!target) return false;
    if (target.closest && target.closest("#ctxmenu, .menu-sub")) return true;
    return menuLevels.some((lv) => lv.el === target || (lv.el.contains && lv.el.contains(target)));
  }

  PR.menu = function (anchorOrPoint, items) {
    closeMenuFrom(0);
    let m = PR.$("#ctxmenu");
    if (!m) { m = PR.el("div", { id: "ctxmenu", class: "menu" }); document.body.appendChild(m); }
    bindMenuPanel(m, 0);
    m.innerHTML = renderMenuItems(items);
    m.classList.add("open");
    menuLevels = [{ el: m, items, openIndex: -1, trigger: null }];
    const r = anchorOrPoint.getBoundingClientRect ? anchorOrPoint.getBoundingClientRect() : { left: anchorOrPoint.x, right: anchorOrPoint.x, top: anchorOrPoint.y, bottom: anchorOrPoint.y };
    const w = m.offsetWidth, h = m.offsetHeight;
    let x = anchorOrPoint.getBoundingClientRect ? r.right - w : r.left;
    let y = r.bottom + 4;
    if (y + h > innerHeight - 8) y = Math.max(8, r.top - h - 4);
    m.style.left = Math.max(8, Math.min(innerWidth - w - 8, x)) + "px";
    m.style.top = y + "px";
  };
  PR.closeMenu = () => {
    closeMenuFrom(0);
    const m = PR.$("#ctxmenu"); m && m.classList.remove("open");
  };
  document.addEventListener("mousedown", (e) => { if (!isInsideMenu(e.target)) PR.closeMenu(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && PR.$("#ctxmenu.open")) {
      e.preventDefault();
      if (menuLevels.length > 1) closeMenuFrom(menuLevels.length - 1);
      else PR.closeMenu();
    }
  });
})(window.PR);

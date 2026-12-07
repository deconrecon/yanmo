// 研墨：登录后导入 X 单条帖子时自动向下滚动收集评论，并在取 HTML 前标记主帖（data-yanmo-focal）。
// 页面脚本跑在隔离环境（world 1999），只滚动和读 DOM，不读 Cookie、不点按钮、不提交数据；
// 拿到的数据在主进程里重新校验类型和长度，再交给后端 /api/yanmo/web/page。
const { URL } = require("url");

const WORLD_ID = 1999;
const DEFAULT_MAX = 20;
const MAX_LIMIT = 40;
const DEFAULT_TIMEOUT_MS = 20000;
const FIRST_WAIT_MS = 1200;
const STEP_WAIT_MS = 700;
const RETURN_MAX_WAIT_MS = 5000;
const RETURN_POLL_MS = 200;
const RETURN_SETTLE_MS = 600;
const STALE_BOTTOM_LIMIT = 3;
const MAX_STEPS = 60;

const X_HOSTS = new Set(["x.com", "twitter.com", "mobile.x.com", "mobile.twitter.com"]);
const STATUS_RE = /^\/(?:[A-Za-z0-9_]{1,15}|i(?:\/web)?)\/status(?:es)?\/(\d{1,25})(?:\/|$)/;
const ID_RE = /^\d{1,25}$/;
const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;

// 认 X 单条帖子链接（照 easyread/yanmo/web_x.py 的 _STATUS）；不是这类链接返回 null
function xStatusId(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  let u;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  let host = u.hostname.toLowerCase();
  if (host.startsWith("www.")) host = host.slice(4);
  if (!X_HOSTS.has(host)) return null;
  const m = STATUS_RE.exec(u.pathname);
  return m ? m[1] : null;
}

// ---------- 页面内执行的纯解析函数（无外部闭包，既注入隔离环境，也直接导出给单元测试） ----------

function isInsideQuote(el, article) {
  let cur = el && el.parentElement;
  while (cur && cur !== article) {
    const tag = String(cur.tagName || "").toUpperCase();
    const tid = cur.getAttribute ? cur.getAttribute("data-testid") : "";
    if (tag === "ARTICLE" || tid === "tweet" || tid === "quoteTweet") return true;
    const role = cur.getAttribute ? cur.getAttribute("role") : "";
    if (role === "link" && tag !== "A") {
      const tab = cur.getAttribute ? cur.getAttribute("tabindex") : "";
      if (tab === "0" || (cur.querySelector && cur.querySelector('[data-testid="User-Name"]'))) {
        return true;
      }
    }
    cur = cur.parentElement;
  }
  return false;
}

function extractNodeText(node) {
  if (!node) return "";
  if (node.nodeType === 3) return String(node.nodeValue || "");
  if (node.nodeType !== 1) return "";
  const tag = String(node.tagName || "").toUpperCase();
  if (tag === "BR") return "\n";
  if (tag === "IMG") return (node.getAttribute && node.getAttribute("alt")) || "";
  let out = "";
  const kids = node.childNodes || [];
  for (let i = 0; i < kids.length; i++) out += extractNodeText(kids[i]);
  if (tag === "A") return out.replace(/…+$/, "");
  return out;
}

function parseLikes(label) {
  if (typeof label !== "string" || !label) return null;
  const m = label.match(/\d+(?:[,\s\u00a0\u202f]\d{3})*/);
  if (!m) return null;
  const n = Number(m[0].replace(/[,\s\u00a0\u202f]/g, ""));
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function extractTimeLink(article) {
  const links = article && article.querySelectorAll ? article.querySelectorAll("a") : [];
  for (let i = 0; i < links.length; i++) {
    const a = links[i];
    if (isInsideQuote(a, article)) continue;
    const t = a.querySelector ? a.querySelector("time") : null;
    if (!t) continue;
    const href = (a.getAttribute && a.getAttribute("href")) || "";
    const m = href.match(/\/status(?:es)?\/(\d{1,25})(?:\/|$|[?#])/);
    if (!m) continue;
    const dt = (t.getAttribute && t.getAttribute("datetime")) || "";
    const ms = dt ? Date.parse(dt) : NaN;
    return {
      id: m[1],
      created_timestamp: Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null,
    };
  }
  return null;
}

function extractAuthor(article) {
  const boxes = article && article.querySelectorAll ? article.querySelectorAll('[data-testid="User-Name"]') : [];
  let box = null;
  for (let i = 0; i < boxes.length; i++) {
    if (!isInsideQuote(boxes[i], article)) { box = boxes[i]; break; }
  }
  let name = "";
  let screen_name = "";
  if (!box) return { name, screen_name };
  const links = box.querySelectorAll ? box.querySelectorAll("a") : [];
  for (let i = 0; i < links.length; i++) {
    const a = links[i];
    if (a.querySelector && a.querySelector("time")) continue;
    const txt = extractNodeText(a).trim();
    const hm = txt.match(/^@([A-Za-z0-9_]{1,15})$/);
    if (hm) {
      if (!screen_name) screen_name = hm[1];
    } else if (txt && !name) {
      name = txt;
    }
  }
  if (!screen_name) {
    const raw = String(box.textContent || "");
    const hm = raw.match(/@([A-Za-z0-9_]{1,15})\b/);
    if (hm) screen_name = hm[1];
  }
  if (!name) {
    // 研墨：有的版式里显示名不是链接（只是文字），取“@账号”前面那段
    const raw = String(box.textContent || "");
    const at = raw.indexOf("@");
    const cand = (at > 0 ? raw.slice(0, at) : "").replace(/[·\s]+$/, "").trim();
    if (cand) name = cand.slice(0, 120);
  }
  if (!screen_name) {
    for (let i = 0; i < links.length; i++) {
      const href = (links[i].getAttribute && links[i].getAttribute("href")) || "";
      const pm = href.match(/^(?:https?:\/\/[^/]+)?\/([A-Za-z0-9_]{1,15})(?:\/?$|[?#])/);
      if (pm && pm[1] !== "i" && pm[1] !== "home" && pm[1] !== "search") {
        screen_name = pm[1];
        break;
      }
    }
  }
  return { name, screen_name };
}

function parseTweetArticle(article, focalStatusId) {
  if (!article) return null;
  if (article.closest && article.closest('[data-testid="placementTracking"]')) return null;
  const timeInfo = extractTimeLink(article);
  if (!timeInfo || !timeInfo.id) return null;
  if (focalStatusId && timeInfo.id === String(focalStatusId)) return null;

  const author = extractAuthor(article);

  const textNodes = article.querySelectorAll ? article.querySelectorAll('[data-testid="tweetText"]') : [];
  let text = "";
  for (let i = 0; i < textNodes.length; i++) {
    if (!isInsideQuote(textNodes[i], article)) {
      text = extractNodeText(textNodes[i]).replace(/\r\n?/g, "\n").trim();
      break;
    }
  }

  const photoImgs = article.querySelectorAll ? article.querySelectorAll('[data-testid="tweetPhoto"] img') : [];
  const seenPhoto = {};
  const photos = [];
  for (let i = 0; i < photoImgs.length; i++) {
    const img = photoImgs[i];
    if (isInsideQuote(img, article)) continue;
    const src = ((img.getAttribute && img.getAttribute("src")) || "").trim();
    if (!/^https:\/\//i.test(src) || seenPhoto[src]) continue;
    seenPhoto[src] = true;
    photos.push({ url: src });
    if (photos.length >= 4) break;
  }

  if (!text && photos.length === 0) return null;

  const likeBtns = article.querySelectorAll ? article.querySelectorAll('[data-testid="like"], [data-testid="unlike"]') : [];
  let likes = null;
  for (let i = 0; i < likeBtns.length; i++) {
    if (!isInsideQuote(likeBtns[i], article)) {
      likes = parseLikes(likeBtns[i].getAttribute ? likeBtns[i].getAttribute("aria-label") : "");
      break;
    }
  }

  const out = {
    id: timeInfo.id,
    text,
    author,
    likes,
    created_timestamp: timeInfo.created_timestamp,
  };
  if (photos.length > 0) out.media = { photos };
  return out;
}

function findFocalArticle(doc, statusId) {
  if (!doc || !doc.querySelector) return null;
  const direct = doc.querySelector('article[data-testid="tweet"][tabindex="-1"]');
  if (direct) return direct;
  if (!statusId) return null;
  const want = String(statusId);
  const arts = doc.querySelectorAll ? doc.querySelectorAll("article") : [];
  for (let i = 0; i < arts.length; i++) {
    const art = arts[i];
    if (art.parentElement && art.parentElement.closest && art.parentElement.closest("article")) continue;
    const info = extractTimeLink(art);
    if (info && info.id === want) return art;
  }
  return null;
}

function cellTranslateY(cell) {
  const tr = cell && cell.style ? String(cell.style.transform || "") : "";
  const m = tr.match(/translateY\(\s*([+-]?\d+(?:\.\d+)?)px\s*\)/i);
  return m ? Number(m[1]) : null;
}

const PAGE_HELPERS = [
  isInsideQuote,
  extractNodeText,
  parseLikes,
  extractTimeLink,
  extractAuthor,
  parseTweetArticle,
  findFocalArticle,
  cellTranslateY,
].map(fn => fn.toString()).join("\n");

// 动作 1：找主帖并加 data-yanmo-focal=""，返回是否找到及主帖所在 cell 位置
function markFocalScript(statusId) {
  return `((statusId) => {
${PAGE_HELPERS}
const prev = document.querySelectorAll("[data-yanmo-focal]");
for (let i = 0; i < prev.length; i++) prev[i].removeAttribute("data-yanmo-focal");
const focal = findFocalArticle(document, statusId);
if (!focal) return { found: false, focalBottom: 0, focalPos: 0, useTranslate: false };
focal.setAttribute("data-yanmo-focal", "");
const cell = (focal.closest && focal.closest('[data-testid="cellInnerDiv"]')) || focal;
const rect = cell.getBoundingClientRect();
const ty = cellTranslateY(cell);
const scrollY = window.scrollY || 0;
return {
  found: true,
  focalBottom: Math.round(scrollY + rect.bottom),
  focalPos: ty !== null ? ty : Math.round(scrollY + rect.top),
  useTranslate: ty !== null,
};
})(${JSON.stringify(String(statusId || ""))})`;
}

// 动作 2a：往下滚一步（第一次滚到主帖下沿附近，以后每次约 0.85 屏）
function scrollStepScript(stepIndex, focalBottom) {
  return `((stepIndex, focalBottom) => {
const vh = window.innerHeight || 800;
if (stepIndex === 0) {
  const target = Math.max(0, Number(focalBottom || 0) - Math.round(vh * 0.25));
  window.scrollTo(0, target);
} else {
  window.scrollBy(0, Math.max(200, Math.round(vh * 0.85)));
}
return { scrollY: Math.round(window.scrollY || 0) };
})(${JSON.stringify(Number(stepIndex) || 0)}, ${JSON.stringify(Number(focalBottom) || 0)})`;
}

// 动作 2b：读取当前 DOM 中主帖之后的评论
function readRepliesScript(statusId, focalPos, useTranslate) {
  return `((statusId, focalPos, useTranslate) => {
${PAGE_HELPERS}
const scrollY = window.scrollY || 0;
const cells = Array.from(document.querySelectorAll('[data-testid="cellInnerDiv"]'));
const entries = cells.map((cell, idx) => {
  const ty = cellTranslateY(cell);
  const rectTop = cell.getBoundingClientRect ? scrollY + cell.getBoundingClientRect().top : idx;
  const pos = useTranslate && ty !== null ? ty : rectTop;
  return { cell, idx, pos };
});
entries.sort((a, b) => (a.pos !== b.pos ? a.pos - b.pos : a.idx - b.idx));

let startIdx = -1;
for (let i = 0; i < entries.length; i++) {
  if (entries[i].cell.querySelector && entries[i].cell.querySelector("[data-yanmo-focal]")) {
    startIdx = i + 1;
    break;
  }
}
if (startIdx < 0) {
  const focal = findFocalArticle(document, statusId);
  const focalCell = focal && focal.closest ? focal.closest('[data-testid="cellInnerDiv"]') : null;
  if (focalCell) {
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].cell === focalCell) { startIdx = i + 1; break; }
    }
  }
}

const items = [];
let end = false;
for (let i = startIdx >= 0 ? startIdx : 0; i < entries.length; i++) {
  const { cell, pos } = entries[i];
  if (startIdx < 0 && pos <= focalPos + 1) continue;
  const hasArticle = !!(cell.querySelector && cell.querySelector("article"));
  if (!hasArticle) {
    if (cell.querySelector && cell.querySelector('[role="heading"]')) {
      end = true;
      break;
    }
    continue;
  }
  const art = cell.querySelector('article[data-testid="tweet"]');
  if (!art) continue;
  const parsed = parseTweetArticle(art, statusId);
  if (parsed) items.push(parsed);
}

const docEl = document.documentElement;
const scrollHeight = Math.max(docEl ? docEl.scrollHeight : 0, document.body ? document.body.scrollHeight : 0);
const atBottom = scrollY + (window.innerHeight || 0) >= scrollHeight - 4;
return { items, end, atBottom };
})(${JSON.stringify(String(statusId || ""))}, ${JSON.stringify(Number(focalPos) || 0)}, ${JSON.stringify(!!useTranslate)})`;
}

// 动作 3：滚回顶部
function scrollTopScript() {
  return "(() => { window.scrollTo(0, 0); return true; })()";
}

// ---------- 主进程校验与采集循环 ----------

function validHttpsUrl(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2000) return null;
  try {
    const u = new URL(trimmed);
    return u.protocol === "https:" && u.hostname ? u.href : null;
  } catch {
    return null;
  }
}

// 校验单条评论，只保留和后端约定的字段与合法值；不合格返回 null
function sanitizeReply(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!ID_RE.test(id)) return null;

  const text = typeof raw.text === "string" ? raw.text.replace(/\r\n?/g, "\n").trim().slice(0, 10000) : "";

  const srcAuthor = raw.author && typeof raw.author === "object" && !Array.isArray(raw.author) ? raw.author : {};
  const name = typeof srcAuthor.name === "string" ? srcAuthor.name.trim().slice(0, 120) : "";
  const rawHandle = typeof srcAuthor.screen_name === "string" ? srcAuthor.screen_name.trim().replace(/^@/, "") : "";
  const screen_name = HANDLE_RE.test(rawHandle) ? rawHandle : "";

  const likes = typeof raw.likes === "number" && Number.isSafeInteger(raw.likes) && raw.likes >= 0 && raw.likes <= 1e12
    ? raw.likes : null;
  const created_timestamp = typeof raw.created_timestamp === "number" && Number.isFinite(raw.created_timestamp)
    && raw.created_timestamp > 0 && raw.created_timestamp < 1e12
    ? Math.floor(raw.created_timestamp) : null;

  const photos = [];
  const rawPhotos = raw.media && typeof raw.media === "object" && Array.isArray(raw.media.photos) ? raw.media.photos : [];
  const seenPhoto = new Set();
  for (const p of rawPhotos) {
    const url = validHttpsUrl(p && typeof p === "object" ? p.url : null);
    if (!url || seenPhoto.has(url)) continue;
    seenPhoto.add(url);
    photos.push({ url });
    if (photos.length >= 4) break;
  }

  if (!text && photos.length === 0) return null;

  const out = { id, text, author: { name, screen_name }, likes, created_timestamp };
  if (photos.length > 0) out.media = { photos };
  return out;
}

function sanitizeReplies(list, max = DEFAULT_MAX) {
  if (!Array.isArray(list)) return [];
  const limit = Math.max(1, Math.min(MAX_LIMIT, Number(max) || DEFAULT_MAX));
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const clean = sanitizeReply(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

function isDestroyed(wc) {
  return !wc || (typeof wc.isDestroyed === "function" && wc.isDestroyed());
}

function clipError(err) {
  const raw = String((err && err.message) || err || "Unknown error").replace(/\s+/g, " ").trim();
  return (raw || "Unknown error").slice(0, 300);
}

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function evalInPage(wc, code) {
  if (isDestroyed(wc)) throw new Error("Window closed");
  return wc.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code }]);
}

async function returnToTopAndRemark(wc, statusId, { sleep, now }) {
  await evalInPage(wc, scrollTopScript());
  const started = now();
  const maxAttempts = Math.ceil(RETURN_MAX_WAIT_MS / RETURN_POLL_MS) + 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (isDestroyed(wc)) throw new Error("Window closed");
    const res = await evalInPage(wc, markFocalScript(statusId));
    if (res && res.found) {
      await sleep(RETURN_SETTLE_MS);
      if (isDestroyed(wc)) throw new Error("Window closed");
      return true;
    }
    if (now() - started >= RETURN_MAX_WAIT_MS) break;
    await sleep(RETURN_POLL_MS);
  }
  return false;
}

async function collectXReplies(wc, statusId, opts = {}) {
  const max = Math.max(1, Math.min(MAX_LIMIT, Number(opts.max) || DEFAULT_MAX));
  const timeoutMs = Math.max(0, opts.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : Number(opts.timeoutMs));
  const sleep = typeof opts.sleep === "function" ? opts.sleep : defaultSleep;
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
  const sid = String(statusId || "");

  if (isDestroyed(wc)) throw new Error("Window closed");

  let focal;
  try {
    focal = await evalInPage(wc, markFocalScript(sid));
  } catch (err) {
    if (isDestroyed(wc)) throw err;
    return clipError(err);
  }
  if (!focal || !focal.found) return null;

  const replies = [];
  const seen = new Set();
  const started = now();
  let noNewAtBottom = 0;
  let errorReason = null;

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      if (step > 0 && now() - started >= timeoutMs) break;
      if (isDestroyed(wc)) throw new Error("Window closed");

      await evalInPage(wc, scrollStepScript(step, focal.focalBottom));
      await sleep(step === 0 ? FIRST_WAIT_MS : STEP_WAIT_MS);
      if (isDestroyed(wc)) throw new Error("Window closed");

      const res = await evalInPage(wc, readRepliesScript(sid, focal.focalPos, !!focal.useTranslate));
      const rawItems = res && Array.isArray(res.items) ? res.items : [];
      let added = 0;
      for (const raw of rawItems) {
        const clean = sanitizeReply(raw);
        if (!clean || clean.id === sid || seen.has(clean.id)) continue;
        seen.add(clean.id);
        replies.push(clean);
        added++;
        if (replies.length >= max) break;
      }
      if (added > 0) {
        noNewAtBottom = 0;
        if (onProgress) onProgress(replies.length);
      } else if (res && res.atBottom) {
        noNewAtBottom++;
      } else {
        noNewAtBottom = 0;
      }

      if (replies.length >= max) break;
      if (res && res.end) break;
      if (noNewAtBottom >= STALE_BOTTOM_LIMIT) break;
      if (now() - started >= timeoutMs) break;
    }
  } catch (err) {
    if (isDestroyed(wc)) throw err;
    errorReason = clipError(err);
  }

  if (isDestroyed(wc)) throw new Error("Window closed");
  try {
    await returnToTopAndRemark(wc, sid, { sleep, now });
  } catch (err) {
    if (isDestroyed(wc)) throw err;
    if (!errorReason) errorReason = clipError(err);
  }

  return errorReason !== null ? errorReason : replies;
}

module.exports = {
  WORLD_ID,
  xStatusId,
  collectXReplies,
  sanitizeReply,
  sanitizeReplies,
  // 页面解析辅助函数（供测试直接验证）
  isInsideQuote,
  extractNodeText,
  parseLikes,
  extractTimeLink,
  extractAuthor,
  parseTweetArticle,
  findFocalArticle,
  cellTranslateY,
  markFocalScript,
  scrollStepScript,
  readRepliesScript,
  scrollTopScript,
};

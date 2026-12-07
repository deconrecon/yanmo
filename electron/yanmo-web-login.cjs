// 研墨：登录后导入（阶段 5d）。一扇独立的浏览窗口：上面是研墨自己的工具栏（yanmo-web-login.html），
// 下面是网页。网页用单独的、会保存下来的登录存储（partition persist:yanmo-web），和用户的浏览器、研墨主窗口都分开；
// 研墨不读任何浏览器的 Cookie。网页这一层没有 preload、开了 sandbox，不给任何权限、不让下载。
// 点“导入这一页”：在隔离环境里取渲染好的整页 HTML，连同地址交给后端 /api/yanmo/web/page，和链接导入走同一条路。
const path = require("path");
const http = require("http");
const { URL } = require("url");
const { xStatusId, collectXReplies } = require("./yanmo-x-replies.cjs");  // 研墨：登录后导入 X 帖子时收集评论

const PARTITION = "persist:yanmo-web";
const BAR = 50;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

// 导入后做什么：只认这几项，别的不带进后端
function cleanOptions(o) {
  const src = o && typeof o === "object" ? o : {};
  const text = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
  return { translate: src.translate === true, read: src.read === true, model: text(src.model, 200),
    target: text(src.target, 20), translation_extra: text(src.translation_extra, 4000) };
}

function cleanLabels(o) {
  const out = {};
  for (const [k, v] of Object.entries(o && typeof o === "object" ? o : {})) if (typeof v === "string" && k.length < 40) out[k] = v.slice(0, 300);
  return out;
}

// 地址栏：没写协议补 https://；只开 http / https
function normalize(raw) {
  let text = String(raw || "").trim();
  if (!text) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = "https://" + text;
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch { return null; }
}

function registerWebLogin({ electron, ipcMain, trustedWindow, getBackendUrl, openPaper, xRepliesOptions }) {
  const { BaseWindow, WebContentsView, session } = electron;
  let win, bar, page, ses;
  let state = { options: cleanOptions(), labels: {} };
  let repliesCount = null;  // 研墨：正在收 X 评论时的已收条数，null 表示未在收集

  function webSession() {
    if (ses) return ses;
    ses = session.fromPartition(PARTITION);
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on("will-download", event => event.preventDefault());
    return ses;
  }

  function backend(method, endpoint, body, token) {
    return new Promise((resolve, reject) => {
      const base = getBackendUrl();
      if (!base) return reject(new Error("YanMo backend is not running"));
      const data = body ? Buffer.from(JSON.stringify(body)) : null;
      const req = http.request(new URL(endpoint, base), {
        method,
        headers: Object.assign({}, token ? { "X-Token": token } : {},
          data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}),
      }, res => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", part => { text += part; });
        res.on("end", () => {
          try {
            const json = JSON.parse(text);
            if (res.statusCode !== 200) return reject(new Error(json.error || `HTTP ${res.statusCode}`));
            resolve(json);
          } catch (error) { reject(error); }
        });
      });
      req.setTimeout(180000, () => req.destroy(new Error("timeout")));
      req.on("error", reject);
      req.end(data || undefined);
    });
  }

  function snapshot() {
    const wc = page && !page.webContents.isDestroyed() ? page.webContents : null;
    const history = wc && wc.navigationHistory;
    return {
      labels: state.labels,
      url: wc ? wc.getURL() : "",
      title: wc ? wc.getTitle() : "",
      loading: wc ? wc.isLoading() : false,
      canBack: !!(history && history.canGoBack()),
      canForward: !!(history && history.canGoForward()),
      repliesCount,  // 研墨：X 评论收集进度
    };
  }
  function push() {
    if (bar && !bar.webContents.isDestroyed()) bar.webContents.send("yanmo:web-state", snapshot());
    if (win && !win.isDestroyed() && page) win.setTitle((state.labels.title || "YanMo") + (page.webContents.getTitle() ? " · " + page.webContents.getTitle() : ""));
  }
  function layout() {
    if (!win || win.isDestroyed()) return;
    const { width, height } = win.getContentBounds();
    bar.setBounds({ x: 0, y: 0, width, height: BAR });
    page.setBounds({ x: 0, y: BAR, width, height: Math.max(0, height - BAR) });
  }

  const secure = { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true };

  function open(opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    state = { options: cleanOptions(o.options), labels: cleanLabels(o.labels) };
    const target = normalize(o.url);
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.focus();
      if (target) page.webContents.loadURL(target);
      push();
      return true;
    }
    win = new BaseWindow({ width: 1120, height: 840, minWidth: 640, minHeight: 420, title: state.labels.title || "YanMo" });
    bar = new WebContentsView({ webPreferences: Object.assign({ preload: path.join(__dirname, "yanmo-web-login-preload.cjs") }, secure) });
    page = new WebContentsView({ webPreferences: Object.assign({ session: webSession() }, secure) });
    win.contentView.addChildView(page);
    win.contentView.addChildView(bar);
    layout();
    win.on("resize", layout);
    bar.webContents.loadFile(path.join(__dirname, "yanmo-web-login.html"));
    bar.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    bar.webContents.on("will-navigate", event => event.preventDefault());
    const wc = page.webContents;
    // 登录常常要弹小窗（用别的账号登录）：放行 http(s) 的，用同一份登录存储、同样的限制
    wc.setWindowOpenHandler(({ url }) => (/^https?:/i.test(url)
      ? { action: "allow", overrideBrowserWindowOptions: { width: 560, height: 720, webPreferences: Object.assign({ session: webSession() }, secure) } }
      : { action: "deny" }));
    wc.on("will-navigate", (event, url) => { if (!/^(https?:|about:blank)/i.test(url)) event.preventDefault(); });
    for (const name of ["did-start-loading", "did-stop-loading", "did-navigate", "did-navigate-in-page", "page-title-updated"]) wc.on(name, push);
    win.on("closed", () => {
      for (const view of [bar, page]) if (view && !view.webContents.isDestroyed()) view.webContents.close();
      win = bar = page = undefined;
      repliesCount = null;
    });
    if (target) wc.loadURL(target);
    return true;
  }

  async function clear() {
    const s = webSession();
    await s.clearStorageData();
    await s.clearCache();
    if (page && !page.webContents.isDestroyed() && /^https?:/i.test(page.webContents.getURL())) page.webContents.reload();
    return true;
  }

  async function importPage() {
    const wc = page && page.webContents;
    const url = wc ? wc.getURL() : "";
    if (!/^https?:/i.test(url)) throw new Error(state.labels.notPage || "Open an article first.");
    // 研墨：X 单条帖子先自动滚动收集评论并标记主帖，再取整页 HTML
    const statusId = xStatusId(url);
    let xReplies;
    if (statusId) {
      repliesCount = 0;
      push();
      try {
        xReplies = await collectXReplies(wc, statusId, Object.assign({}, xRepliesOptions, {
          onProgress(n) { repliesCount = n; push(); },
        }));
      } finally {
        repliesCount = null;
        push();
      }
    }
    // 隔离环境里取：网页自己的脚本改不了这里用的 DOM 接口
    const html = await wc.executeJavaScriptInIsolatedWorld(1999, [{ code: "document.documentElement.outerHTML" }]);
    if (typeof html !== "string" || !html) throw new Error(state.labels.notPage || "Open an article first.");
    const info = await backend("GET", "/api/library");
    const payload = Object.assign({}, state.options, { url, html });
    if (xReplies !== undefined && xReplies !== null) payload.x_replies = xReplies;
    const result = await backend("POST", "/api/yanmo/web/page", payload, info.token);
    return Object.assign({ id: result.id, new: !!result.new, title: wc.getTitle() },  // 研墨：原文已是目标语言时带上说明
      result.skipped ? { skipped: result.skipped, source_lang: result.source_lang || "" } : {});
  }

  const fromBar = event => {
    if (!bar || event.sender !== bar.webContents) throw new Error("Untrusted IPC sender");
  };
  ipcMain.handle("yanmo:web-login-open", (event, opts) => { trustedWindow(event); return open(opts); });
  ipcMain.handle("yanmo:web-login-clear", event => { trustedWindow(event); return clear(); });
  ipcMain.handle("yanmo:web-bar-state", event => { fromBar(event); return snapshot(); });
  ipcMain.handle("yanmo:web-bar-go", (event, raw) => {
    fromBar(event);
    const url = normalize(raw);
    if (url) page.webContents.loadURL(url);
    return !!url;
  });
  ipcMain.handle("yanmo:web-bar-nav", (event, action) => {
    fromBar(event);
    const wc = page.webContents, history = wc.navigationHistory;
    if (action === "back" && history.canGoBack()) history.goBack();
    else if (action === "forward" && history.canGoForward()) history.goForward();
    else if (action === "reload") wc.reload();
    else if (action === "stop") wc.stop();
    return true;
  });
  ipcMain.handle("yanmo:web-bar-import", event => { fromBar(event); return importPage(); });
  ipcMain.handle("yanmo:web-bar-clear", event => { fromBar(event); return clear(); });
  ipcMain.handle("yanmo:web-bar-open", (event, id) => {
    fromBar(event);
    if (typeof id !== "string" || !ID.test(id)) return false;
    openPaper(id);
    return true;
  });
  return { open, clear };
}

module.exports = { registerWebLogin, normalize, cleanOptions, PARTITION };

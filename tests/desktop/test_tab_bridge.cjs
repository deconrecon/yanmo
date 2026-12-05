const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { shellUrl } = require('../../electron/desktop-tabs.cjs');

test('desktop startup preserves the paper target inside the tab shell', () => {
  const url = new URL(shellUrl('http://127.0.0.1:8765', '/open?id=abc&block=p1'));
  assert.equal(url.pathname, '/web/tabs.html');
  assert.equal(url.searchParams.get('open'), '/open?id=abc&block=p1');
});

test('only same-origin shell children inherit desktop calls, without quit listeners', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../easyread/web/js/common/desktop-bridge.js'), 'utf8');
  const pickFolder = () => 'folder';
  for (const origin of ['http://127.0.0.1:8765', 'https://example.com']) {
    const parent = { location: { origin }, easyreadTabs: {}, easyreadDesktop: { pickFolder, onBeforeQuit() {} } };
    const window = { parent };
    vm.runInNewContext(source, { window, location: { origin: 'http://127.0.0.1:8765' } });
    if (origin.startsWith('https:')) assert.equal(window.easyreadDesktop, undefined);
    else {
      assert.equal(window.easyreadDesktop.pickFolder(), 'folder');
      assert.equal(window.easyreadDesktop.onBeforeQuit, undefined);
    }
  }
});

test('preload reports a failed or rejected tab save to the main process', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../../electron/preload.cjs'), 'utf8');
  let bridge, listener;
  const sent = [];
  const electron = {
    contextBridge: { exposeInMainWorld(_name, value) { bridge = value; } },
    ipcRenderer: { on(_name, callback) { listener = callback; }, send(...args) { sent.push(args); }, removeListener() {} },
  };
  vm.runInNewContext(source, { require: () => electron, process: { platform: 'win32' } });
  bridge.onBeforeQuit(async () => [true, false]);
  await listener();
  assert.equal(sent.at(-1)[1].ok, false);
  bridge.onBeforeQuit(async () => { throw new Error('offline'); });
  await listener();
  assert.equal(sent.at(-1)[1].error, 'offline');
  bridge.onBeforeQuit(async () => [true, true]);
  await listener();
  assert.equal(sent.at(-1)[1].ok, true);
});

/* 研墨：标签外壳（easyread/web/js/tabs.js）的导航闭环。假 DOM：每个 iframe 的 contentWindow 由 pages 按地址给出 */
function shell({ hash = '' } = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../../easyread/web/js/tabs.js'), 'utf8');
  const els = {};
  const el = (tag) => {
    const listeners = {};
    const classes = new Set();
    const node = {
      tag, attrs: {}, children: [], textContent: '', listeners,
      classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
      setAttribute(k, v) { this.attrs[k] = v; }, append(...n) { this.children.push(...n); }, remove() { this.removed = true; },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); }, scrollIntoView() {}, focus() {},
      set className(v) { classes.clear(); v.split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
    };
    if (tag === 'iframe') {
      Object.defineProperty(node, 'src', { get() { return this._src; }, set(v) { this._src = v; node.contentWindow = page(node, v); } });
    }
    return node;
  };
  // 一个页面窗口：location 改了就当作换页，换一个新窗口并触发 load
  function page(frame, href) {
    const url = new URL(href, 'http://127.0.0.1:8765');
    const docListeners = {};
    const win = {
      PR: { calls: [] }, focus() {},
      document: {
        title: url.pathname === '/research' ? '科研看板 · 研墨' : url.pathname.startsWith('/read/') ? '论文甲 · 研墨' : '研墨',
        querySelector: () => ({}), head: {}, documentElement: { dataset: {} },
        addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); }, docListeners,
      },
      history: { state: null, replaceState() {} },
    };
    const loc = { pathname: url.pathname, search: url.search, hash: url.hash };
    Object.defineProperty(loc, 'href', { get: () => 'http://127.0.0.1:8765' + loc.pathname + loc.search + loc.hash, set(v) { frame.contentWindow = page(frame, v); frame.navigations = (frame.navigations || 0) + 1; } });
    win.location = loc;
    return win;
  }
  const load = (frame, setup) => { setup?.(frame.contentWindow); for (const fn of frame.listeners.load || []) fn(); };
  const document = {
    title: '', documentElement: { dataset: {} },
    querySelector(sel) { return (els[sel] ||= el(sel)); },
    createElement: el, addEventListener() {},
  };
  const window = {};
  const location = { origin: 'http://127.0.0.1:8765', href: 'http://127.0.0.1:8765/web/tabs.html' + hash, search: '', hash };
  const ctx = { window, document, location, history: { replaceState() {} }, URL, URLSearchParams, MutationObserver: class { observe() {} disconnect() {} },
    PR: { t: s => s }, setTimeout: fn => fn(), clearTimeout() {}, requestAnimationFrame: fn => fn(), fetch };
  window.PR = ctx.PR;
  vm.runInNewContext(source, ctx);
  const frames = () => els['#panes'].children;
  const frame = id => frames().find(f => f.id === 'pane-' + id);
  const click = (frameNode, href) => {
    const event = { target: { closest: () => ({ href: new URL(href, 'http://127.0.0.1:8765').href, matches: () => false }) },
      preventDefault() { this.prevented = true; }, stopImmediatePropagation() {} };
    for (const fn of frameNode.contentWindow.document.docListeners.click || []) fn(event);
    return event;
  };
  return { tabs: window.easyreadTabs, frame, load, click, document };
}

test('the library tab follows the research board and its brand link leads back to the library', () => {
  const s = shell();
  const lib = s.frame('library');
  s.load(lib);
  assert.equal(s.click(lib, '/research').prevented, undefined, 'the board itself opens inside the library tab');
  lib.contentWindow.location.href = '/research';
  s.load(lib);
  assert.equal(s.document.querySelector('#tabs').children[0].children[0].textContent, '科研看板');
  const back = s.click(lib, '/');
  assert.equal(back.prevented, true);
  assert.equal(lib.contentWindow.location.pathname, '/');
  s.load(lib);
  assert.equal(s.document.querySelector('#tabs').children[0].children[0].textContent, '文献库');
});

test('board cards open papers in their own tab through PR.navigate, leaving the board in place', async () => {
  const s = shell();
  const lib = s.frame('library');
  lib.contentWindow.location.href = '/research';
  s.load(lib);
  assert.equal(typeof lib.contentWindow.PR.openPaperTab, 'function');
  await lib.contentWindow.PR.navigate('/read/abc');
  assert.ok(s.frame('abc'), 'a new tab for the paper');
  assert.equal(lib.contentWindow.location.pathname, '/research');
});

test('a task result for an open paper expands the analysis view without reloading the text', async () => {
  const s = shell();
  await s.tabs.open('/read/abc');
  const paper = s.frame('abc');
  const opened = [];
  s.load(paper, w => { w.PR.state = { paper: {} }; w.PR.yanmoAnalysis = { open: v => opened.push(v) }; });
  const before = paper.contentWindow;
  await s.tabs.select('library');
  await s.tabs.open('/read/abc?panel=analysis&view=map');
  assert.deepEqual(opened, ['map']);
  assert.equal(paper.contentWindow, before, 'same page, no reload');
  assert.equal(paper.classList.contains('inactive'), false);
  // 看板结果（阅读路径）从论文标签点“查看”：去文献库标签的科研看板，论文标签不动
  await paper.contentWindow.PR.navigate('/research#path/p1');
  const lib = s.frame('library');
  assert.equal(lib.contentWindow.location.pathname, '/research');
  assert.equal(lib.contentWindow.location.hash, '#path/p1');
  assert.equal(paper.contentWindow, before);
});

test('only the visible tab is asked to refresh tasks when tabs switch', async () => {
  const s = shell();
  const lib = s.frame('library');
  let refreshed = 0;
  s.load(lib, w => { w.PR.yanmoTasks = { refresh: () => refreshed++ }; });
  await s.tabs.open('/read/abc');
  s.tabs.select('library');
  assert.equal(refreshed, 1);
  s.tabs.select('library');
  assert.equal(refreshed, 1, 'not again when already active');
});

test('import links and the settings menu open dialogs in the library, returning from the board first', () => {
  const s = shell();
  const lib = s.frame('library');
  const calls = [];
  const ready = w => { w.PR.lib = { loadStatus: 'ready' }; w.PR.openImport = ref => calls.push(['import', ref]); w.PR.openSettings = tab => calls.push(['settings', tab]); };
  s.load(lib, ready);
  s.click(lib, '/?import=2411.00640');
  assert.deepEqual(calls.pop(), ['import', '2411.00640'], 'no reload when the library is already there');
  lib.contentWindow.location.href = '/research';
  s.load(lib);
  s.click(lib, '/?import=10.1000%2Fexample');
  assert.equal(lib.contentWindow.location.pathname, '/');
  s.load(lib, ready);
  assert.deepEqual(calls.pop(), ['import', '10.1000/example']);
  s.tabs.library('settings');
  assert.deepEqual(calls.pop(), ['settings', undefined]);
});

test('the macOS menu offers Settings and Import, in the system language, routed to the library tab', async () => {
  const { macMenu, openLibrary } = require('../../electron/desktop-tabs.cjs');
  const runs = [];
  const zh = macMenu('zh-CN', '研墨', a => runs.push(a));
  const items = zh.flatMap(m => m.submenu || []);
  const settings = items.find(i => i.accelerator === 'CmdOrCtrl+,'), imp = items.find(i => i.accelerator === 'CmdOrCtrl+O');
  assert.equal(settings.label, '设置…');
  assert.equal(imp.label, '导入论文…');
  settings.click(); imp.click();
  assert.deepEqual(runs, ['settings', 'import']);
  assert.equal(macMenu('zh-TW', 'x', () => {}).flatMap(m => m.submenu || []).find(i => i.accelerator === 'CmdOrCtrl+O').label, '匯入論文…');
  assert.equal(macMenu('en-US', 'x', () => {}).flatMap(m => m.submenu || []).find(i => i.accelerator === 'CmdOrCtrl+,').label, 'Settings…');
  const scripts = [];
  const win = { webContents: { executeJavaScript: async src => { scripts.push(src); return true; } } };
  assert.equal(await openLibrary(win, 'settings'), true);
  assert.match(scripts[0], /easyreadTabs\.library\("settings"\)/);
  assert.equal(await openLibrary(win, 'alert(1)'), false, 'only the two known actions');
  assert.equal(scripts.length, 1);
});

test('inside the tab shell the reader hides its own back button; the board drops its duplicate return link', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../easyread/web/js/reader/main.js'), 'utf8');
  for (const [parent, hidden] of [[{ easyreadTabs: {} }, true], [undefined, false]]) {
    const back = { style: {} };
    const PR = { state: {}, throttle: fn => fn, debounce: fn => fn, on() {}, libraryNav: { readerBack() {} }, applyPrefs() {},
      load: () => new Promise(() => {}), $: () => back };
    const window = { PR };
    window.parent = parent || window;
    vm.runInNewContext(source, { window, document: { body: { classList: { contains: () => false } }, querySelector: () => null, addEventListener() {} } });
    assert.equal(back.style.display === 'none', hidden);
  }
  const research = fs.readFileSync(path.join(__dirname, '../../easyread/web/research.html'), 'utf8');
  const bar = research.slice(research.indexOf('<header'), research.indexOf('</header>'));
  // 研墨 P2：回文献库只走 logo 和顶栏的 [文献库 | 科研看板] 切换，不再有单独的返回链接
  assert.equal((bar.match(/href="\/"/g) || []).length, 2, 'brand link plus the Library segment of the page switch');
  const nav = bar.slice(bar.indexOf('<nav class="seg yanmo-nav"'), bar.indexOf('</nav>'));
  assert.match(nav, /<a class="yanmo-nav-item" href="\/"/);
  assert.match(nav, /aria-current="page"[^>]*>.*科研看板/s);
});

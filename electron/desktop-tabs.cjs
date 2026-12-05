// The desktop shell owns reader tabs; native IPC remains in its main frame.
function shellUrl(base, target) {
  const url = new URL('/web/tabs.html', base);
  if (target) url.searchParams.set('open', target);
  return url.href;
}

function openPaper(window, target) {
  return window.webContents.executeJavaScript(
    `window.easyreadTabs ? (window.easyreadTabs.open(${JSON.stringify(target)}), true) : false`
  );
}

// 研墨：菜单“设置…”“导入论文…”：切到文献库标签再打开对话框（tabs.js 的 easyreadTabs.library）。只认这两个动作
function openLibrary(window, action) {
  if (!window || !['settings', 'import'].includes(action)) return Promise.resolve(false);
  return window.webContents.executeJavaScript(
    `window.easyreadTabs?.library ? (window.easyreadTabs.library(${JSON.stringify(action)}), true) : false`
  );
}

// 研墨：macOS 菜单。系统语言是繁体中文时用繁体，其他中文用简体，否则英文
function macMenu(locale, name, run) {
  const lang = /^zh[-_](tw|hk|mo|hant)/i.test(locale || '') ? 1 : /^zh/i.test(locale || '') ? 0 : 2;
  const pick = (...texts) => texts[lang];
  return [
    { label: name, submenu: [
      { role: 'about' }, { type: 'separator' },
      { label: pick('设置…', '設定…', 'Settings…'), accelerator: 'CmdOrCtrl+,', click: () => run('settings') },
      { type: 'separator' }, { role: 'services' }, { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
    ] },
    { label: pick('文件', '檔案', 'File'), submenu: [
      { label: pick('导入论文…', '匯入論文…', 'Import Paper…'), accelerator: 'CmdOrCtrl+O', click: () => run('import') },
    ] },
    { role: 'editMenu' },
    { role: 'windowMenu' },
  ];
}

function windowZoom(window, percent) {
  const wc = window.webContents;
  if (Number.isFinite(percent)) wc.setZoomFactor(Math.min(200, Math.max(50, percent)) / 100);
  return Math.round(wc.getZoomFactor() * 100);
}

function bindShortcuts(window) {
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return;
    if (['+', '=', '-', '0'].includes(input.key)) {
      event.preventDefault();
      const step = input.key === '-' ? -10 : 10;
      const percent = input.key === '0' ? 100 : windowZoom(window) + step;
      windowZoom(window, percent);
      return;
    }
    if (!['Tab', 'w', 'W'].includes(input.key)) return;
    event.preventDefault();
    const key = JSON.stringify({ key: input.key, ctrlKey: true, shiftKey: input.shift });
    window.webContents.executeJavaScript(
      `window.easyreadTabs?.keyboard({...${key}, preventDefault(){}, stopImmediatePropagation(){}})`
    ).catch(() => {});
  });
}

module.exports = { shellUrl, openPaper, openLibrary, macMenu, bindShortcuts, windowZoom };

// 研墨：登录后导入窗口的工具栏（yanmo-web-login.html）能用的几件事；网页那一层没有 preload。
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("yanmoWebBar", {
  state: () => ipcRenderer.invoke("yanmo:web-bar-state"),
  go: (url) => ipcRenderer.invoke("yanmo:web-bar-go", String(url || "")),
  nav: (action) => ipcRenderer.invoke("yanmo:web-bar-nav", String(action || "")),
  importPage: () => ipcRenderer.invoke("yanmo:web-bar-import"),
  clear: () => ipcRenderer.invoke("yanmo:web-bar-clear"),
  openPaper: (id) => ipcRenderer.invoke("yanmo:web-bar-open", String(id || "")),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("yanmo:web-state", listener);
    return () => ipcRenderer.removeListener("yanmo:web-state", listener);
  },
});

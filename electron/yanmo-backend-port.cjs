// 研墨：记住上次后端监听的端口（存在 userData/backend-port.json），避免每次启动换端口导致页面 localStorage 全丢。
const fs = require("fs");
const net = require("net");
const path = require("path");
const { URL } = require("url");

const FILE_NAME = "backend-port.json";

function portFile(userDataDir) {
  return path.join(userDataDir, FILE_NAME);
}

function validPort(port) {
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

function parsePort(portOrUrl) {
  if (typeof portOrUrl === "number") return validPort(portOrUrl) ? portOrUrl : 0;
  if (typeof portOrUrl === "string") {
    try {
      const n = Number(new URL(portOrUrl).port);
      if (validPort(n)) return n;
    } catch (_) {
      const n = Number(portOrUrl);
      if (validPort(n)) return n;
    }
  }
  return 0;
}

function readPort(userDataDir) {
  if (!userDataDir) return 0;
  try {
    const raw = JSON.parse(fs.readFileSync(portFile(userDataDir), "utf8"));
    return raw && validPort(raw.port) ? raw.port : 0;
  } catch (_) {
    return 0;
  }
}

function savePort(userDataDir, portOrUrl) {
  if (!userDataDir) return false;
  const port = parsePort(portOrUrl);
  if (!port) return false;
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(portFile(userDataDir), JSON.stringify({ port }));
    return true;
  } catch (_) {
    return false;
  }
}

function isPortFree(port, host = "127.0.0.1") {
  if (!validPort(port)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const server = net.createServer();
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    if (typeof server.unref === "function") server.unref();
    server.once("error", () => finish(false));
    server.once("listening", () => {
      server.close(() => finish(true));
    });
    try {
      server.listen({ port, host, exclusive: true });
    } catch (_) {
      finish(false);
    }
  });
}

async function pickPort(userDataDir, host = "127.0.0.1") {
  const saved = readPort(userDataDir);
  if (!saved) return 0;
  return (await isPortFree(saved, host)) ? saved : 0;
}

// 先按记住的空闲端口启动；若用记住的端口启动失败（如被抢占后进程退出），自动退回 --port 0 再试一次。
// 后端就绪后把实际端口写回 backend-port.json。
async function startWithPort(userDataDir, startOnce, opts = {}) {
  const isCancelled = opts.isCancelled || (() => false);
  const preferred = await pickPort(userDataDir, opts.host);
  if (isCancelled()) throw new Error("Startup cancelled");
  try {
    const url = await startOnce(preferred);
    savePort(userDataDir, url);
    return url;
  } catch (err) {
    if (!preferred || isCancelled() || (err && err.retryable === false)) throw err;
    const url = await startOnce(0);
    savePort(userDataDir, url);
    return url;
  }
}

module.exports = {
  FILE_NAME,
  portFile,
  readPort,
  savePort,
  isPortFree,
  pickPort,
  startWithPort,
};

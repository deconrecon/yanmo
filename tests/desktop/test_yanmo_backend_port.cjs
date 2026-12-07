// 研墨：桌面版记住后端端口、空闲检测、就绪写回与失败回退。node --test tests/desktop/test_yanmo_backend_port.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const backendPort = require("../../electron/yanmo-backend-port.cjs");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yanmo-port-"));
}

function listenOnRandom() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("returns 0 when backend-port.json does not exist or is invalid", async () => {
  const dir = tmpDir();
  try {
    assert.equal(await backendPort.pickPort(dir), 0);
    fs.writeFileSync(backendPort.portFile(dir), "not-json");
    assert.equal(await backendPort.pickPort(dir), 0);
    fs.writeFileSync(backendPort.portFile(dir), JSON.stringify({ port: 80 }));
    assert.equal(await backendPort.pickPort(dir), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("reuses saved port when it is free", async () => {
  const dir = tmpDir();
  try {
    const { server, port } = await listenOnRandom();
    await closeServer(server);
    assert.equal(backendPort.savePort(dir, port), true);
    assert.equal(await backendPort.pickPort(dir), port);

    const tried = [];
    const url = await backendPort.startWithPort(dir, async (p) => {
      tried.push(p);
      return `http://127.0.0.1:${p}`;
    });
    assert.deepEqual(tried, [port]);
    assert.equal(url, `http://127.0.0.1:${port}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("falls back to 0 when saved port is already in use", async () => {
  const dir = tmpDir();
  const { server, port } = await listenOnRandom();
  try {
    backendPort.savePort(dir, port);
    assert.equal(await backendPort.pickPort(dir), 0);

    const tried = [];
    const url = await backendPort.startWithPort(dir, async (p) => {
      tried.push(p);
      return "http://127.0.0.1:43219";
    });
    assert.deepEqual(tried, [0]);
    assert.equal(url, "http://127.0.0.1:43219");
    assert.equal(backendPort.readPort(dir), 43219);
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("writes actual port back to backend-port.json once backend is ready", async () => {
  const dir = tmpDir();
  try {
    const url = await backendPort.startWithPort(dir, async (p) => {
      assert.equal(p, 0);
      return "http://127.0.0.1:43210";
    });
    assert.equal(url, "http://127.0.0.1:43210");
    const saved = JSON.parse(fs.readFileSync(backendPort.portFile(dir), "utf8"));
    assert.deepEqual(saved, { port: 43210 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("retries once with port 0 when starting on saved port fails before ready", async () => {
  const dir = tmpDir();
  try {
    const { server, port } = await listenOnRandom();
    await closeServer(server);
    backendPort.savePort(dir, port);

    const tried = [];
    const url = await backendPort.startWithPort(dir, async (p) => {
      tried.push(p);
      if (p === port) throw new Error("YanMo backend exited (code=1): Address already in use");
      return "http://127.0.0.1:45678";
    });
    assert.deepEqual(tried, [port, 0]);
    assert.equal(url, "http://127.0.0.1:45678");
    assert.equal(backendPort.readPort(dir), 45678);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("does not retry when the error is marked non-retryable", async () => {
  const dir = tmpDir();
  try {
    const { server, port } = await listenOnRandom();
    await closeServer(server);
    backendPort.savePort(dir, port);

    const tried = [];
    await assert.rejects(
      () => backendPort.startWithPort(dir, async (p) => {
        tried.push(p);
        const err = new Error("spawn ENOENT");
        err.retryable = false;
        throw err;
      }),
      /ENOENT/
    );
    assert.deepEqual(tried, [port]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

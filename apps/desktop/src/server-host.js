/**
 * 使用 Electron 内置 utilityProcess.fork() 托管嵌入式 Hono 服务端，
 * 不再捆绑独立 node.exe，并通过随机内部令牌与 IPC 实现可靠启动与优雅停机。
 */
const { utilityProcess } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const { dataDir, resolveRuntimePaths } = require("./config");
const { log, logServer } = require("./logger");
const { resolveSystemProxy } = require("./proxy");

const PREFERRED_PORTS = [34781, 34782, 34783, 34784, 34785];

function tryListenPort(port) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(port, "127.0.0.1", () => {
      const actual = srv.address().port;
      srv.close(() => resolve(actual));
    });
  });
}

async function pickPort() {
  for (const port of PREFERRED_PORTS) {
    try {
      return await tryListenPort(port);
    } catch {
      /* port busy */
    }
  }
  return tryListenPort(0);
}

function createServerHost() {
  let child = null;
  let baseUrl = null;
  let stopping = false;
  const internalToken = crypto.randomBytes(24).toString("hex");

  function api(endpoint, { method = "GET", body, timeoutMs = 120_000 } = {}) {
    if (!baseUrl) return Promise.reject(new Error("服务尚未启动"));
    return new Promise((resolve, reject) => {
      const target = new URL(endpoint, baseUrl);
      const payload = body === undefined ? null : JSON.stringify(body);
      const req = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: target.pathname + target.search,
          method,
          timeout: timeoutMs,
          headers: {
            "X-FupanBook-Internal": internalToken,
            ...(payload
              ? {
                  "Content-Type": "application/json",
                  "Content-Length": Buffer.byteLength(payload),
                }
              : {}),
          },
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const raw = Buffer.concat(chunks).toString("utf8");
            let parsed = {};
            try {
              parsed = raw ? JSON.parse(raw) : {};
            } catch {
              parsed = { raw };
            }
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
              resolve(parsed);
            } else {
              reject(new Error(parsed.error || `HTTP ${res.statusCode}`));
            }
          });
        },
      );
      req.on("timeout", () => req.destroy(new Error("请求超时")));
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async function waitForHealth(url, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        await new Promise((resolve, reject) => {
          const req = http.get(new URL("/api/health", url), { timeout: 1500 }, (res) => {
            res.resume();
            if (res.statusCode === 200) resolve();
            else reject(new Error(`status ${res.statusCode}`));
          });
          req.on("timeout", () => req.destroy(new Error("timeout")));
          req.on("error", reject);
        });
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    throw new Error("等待本地服务就绪超时");
  }

  async function start() {
    if (child && baseUrl) return baseUrl;
    const paths = resolveRuntimePaths();
    if (!fs.existsSync(paths.serverEntry)) {
      throw new Error(`找不到服务端入口文件：${paths.serverEntry}`);
    }
    fs.mkdirSync(dataDir(), { recursive: true });
    const port = await pickPort();
    const expectedUrl = `http://127.0.0.1:${port}`;
    const sysProxy = await resolveSystemProxy();
    const resolvedNodePath = process.env.NODE_PATH
      ? `${paths.nodePath}${require("node:path").delimiter}${process.env.NODE_PATH}`
      : paths.nodePath;
    const env = {
      ...process.env,
      NODE_ENV: "production",
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
      FUPANBOOK_DATA_DIR: dataDir(),
      FUPANBOOK_WEB_DIR: paths.webDir,
      FUPANBOOK_INTERNAL_TOKEN: internalToken,
      FUPANBOOK_SERVER_ENTRY: paths.serverEntry,
      FUPANBOOK_NODE_PATH: paths.nodePath,
      NODE_PATH: resolvedNodePath,
      NO_PROXY: process.env.NO_PROXY
        ? `${process.env.NO_PROXY},127.0.0.1,localhost,::1`
        : "127.0.0.1,localhost,::1",
    };
    if (sysProxy && !env.HTTPS_PROXY && !env.HTTP_PROXY) {
      env.HTTPS_PROXY = sysProxy;
      env.HTTP_PROXY = sysProxy;
    }

    log("starting embedded server", paths.serverEntry, "via", paths.serverWorker, "port", port);
    stopping = false;
    let stderrTail = "";
    child = utilityProcess.fork(paths.serverWorker, [], {
      cwd: dataDir(),
      env,
      serviceName: "FupanBookServer",
      stdio: "pipe",
    });

    if (child.stdout) child.stdout.on("data", logServer);
    if (child.stderr) {
      child.stderr.on("data", (chunk) => {
        logServer(chunk);
        const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
        stderrTail = (stderrTail + text).slice(-2000);
      });
    }

    const readyPromise = new Promise((resolve, reject) => {
      let settled = false;
      const onMsg = (msg) => {
        if (!settled && msg && msg.type === "ready" && msg.url) {
          settled = true;
          resolve(msg.url);
        }
      };
      const onExit = (code) => {
        if (settled || baseUrl) return;
        // 稍作等待以便 Windows 管道把最后的 stderr 栈信息刷完
        setTimeout(() => {
          if (settled || baseUrl) return;
          settled = true;
          const tail = stderrTail.trim().slice(-900);
          reject(new Error(`服务端意外退出（退出码 ${code}）${tail ? `\n\n${tail}` : ""}`));
        }, 180);
      };
      child.on("message", onMsg);
      child.once("exit", onExit);
      setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error("服务端启动超时（IPC）"));
        }
      }, 30_000);
    });

    child.once("exit", (code) => {
      log("server exited", code, stopping ? "(expected)" : "(unexpected)");
      child = null;
      baseUrl = null;
    });

    try {
      baseUrl = await Promise.race([
        readyPromise,
        waitForHealth(expectedUrl, 30_000).then(() => expectedUrl),
      ]);
      log("server ready", baseUrl);
      return baseUrl;
    } catch (err) {
      await stop();
      throw err;
    }
  }

  async function stop() {
    if (!child || stopping) return;
    stopping = true;
    const proc = child;
    const exited = new Promise((resolve) => {
      proc.once("exit", () => resolve());
      proc.on("message", (msg) => {
        if (msg && msg.type === "stopped") resolve();
      });
    });

    try {
      proc.postMessage({ type: "shutdown" });
    } catch {
      /* fallback below */
    }
    if (baseUrl) {
      api("/api/system/shutdown", { method: "POST", timeoutMs: 2500 }).catch(() => {});
    }

    await Promise.race([exited, new Promise((r) => setTimeout(r, 4000))]);
    if (child === proc) {
      try {
        proc.kill();
      } catch {
        /* already dead */
      }
    }
    child = null;
    baseUrl = null;
    stopping = false;
  }

  function stopSync() {
    if (!child) return;
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    child = null;
    baseUrl = null;
  }

  return {
    start,
    stop,
    stopSync,
    api,
    isRunning: () => Boolean(child),
    getUrl: () => baseUrl,
  };
}

module.exports = { createServerHost };

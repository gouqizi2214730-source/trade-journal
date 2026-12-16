/**
 * 复盘本（FupanBook）Electron 主进程入口。
 */
const { app, ipcMain } = require("electron");
const fs = require("node:fs");
const http = require("node:http");
const { getSettings, loadSettings } = require("./config");
const { createJobs } = require("./jobs");
const { buildMenu } = require("./menu");
const { createServerHost } = require("./server-host");
const { setupTray } = require("./tray");
const { createUpdater } = require("./updater");
const { createWindowController } = require("./window");

if (process.env.FUPANBOOK_USER_DATA) {
  app.setPath("userData", process.env.FUPANBOOK_USER_DATA);
}

let quitting = false;
let serverStopped = false;
let tray = null;

const host = createServerHost();
let windowCtrl = null;
let jobs = null;
let updater = null;

function fetchText(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 10_000 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () =>
        resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString("utf8") }),
      );
    });
    req.on("timeout", () => req.destroy(new Error("GET timeout")));
    req.on("error", reject);
  });
}

async function runSmokeTest() {
  const outFile = process.env.FUPANBOOK_SMOKE_OUT;
  const writeResult = (payload) => {
    if (outFile) fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), "utf8");
  };
  try {
    const url = await host.start();
    const health = await host.api("/api/health");
    const home = await fetchText(`${url}/`);
    const brokers = await host.api("/api/brokers");
    const demo = await host.api("/api/demo", { method: "POST" });
    await host.stop();
    serverStopped = true;
    writeResult({
      ok: Boolean(
        health.ok && home.status === 200 && home.body.includes("复盘本") && demo.inserted,
      ),
      health,
      homeStatus: home.status,
      hasTitle: home.body.includes("复盘本"),
      brokerTop3: (brokers.brokers || []).slice(0, 3).map((b) => b.id),
      demo,
    });
    app.exit(0);
  } catch (err) {
    await host.stop().catch(() => {});
    writeResult({ ok: false, error: err && err.message ? err.message : String(err) });
    app.exit(1);
  }
}

function requestQuit() {
  quitting = true;
  app.quit();
}

function refreshMenu() {
  buildMenu({
    jobs,
    getWindow: () => windowCtrl && windowCtrl.get(),
    onCheckUpdates: () => updater && updater.checkNow(),
    onQuit: requestQuit,
  });
}

const isSmoke = process.env.FUPANBOOK_SMOKE_TEST === "1";

if (!isSmoke && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (windowCtrl) windowCtrl.show();
  });

  app.whenReady().then(async () => {
    if (isSmoke) {
      await runSmokeTest();
      return;
    }
    if (process.platform === "win32") {
      app.setAppUserModelId("io.github.gouqizi2214730.fupanbook");
    }
    loadSettings();

    jobs = createJobs({
      host,
      getWindow: () => windowCtrl && windowCtrl.get(),
      onMenuRefresh: refreshMenu,
    });

    updater = createUpdater({
      getWindow: () => windowCtrl && windowCtrl.get(),
      onBeforeInstall: async () => {
        quitting = true;
        jobs.stop();
        await host.stop();
        serverStopped = true;
      },
    });

    windowCtrl = createWindowController({
      host,
      hasTray: () => Boolean(tray),
      isQuitting: () => quitting,
      onReady: () => jobs.start(),
    });

    refreshMenu();
    tray = setupTray({
      onShow: () => windowCtrl.show(),
      onSyncAll: () => void jobs.syncAll({ manual: true }),
      onBackup: () => void jobs.runBackup({ manual: true }),
      onQuit: requestQuit,
    });

    updater.setup();

    try {
      await windowCtrl.create();
    } catch {
      requestQuit();
    }
  });

  app.on("before-quit", (event) => {
    quitting = true;
    if (jobs) jobs.stop();
    if (host.isRunning() && !serverStopped) {
      event.preventDefault();
      serverStopped = true;
      host.stop().finally(() => app.quit());
    }
  });

  app.on("window-all-closed", () => {
    if (!tray || !getSettings().closeToTray || quitting) {
      app.quit();
    }
  });

  process.on("exit", () => host.stopSync());
  ipcMain.handle("app:version", () => app.getVersion());
}

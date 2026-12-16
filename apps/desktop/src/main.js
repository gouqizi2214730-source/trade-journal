/**
 * 复盘本（FupanBook）Electron 主进程入口。
 */
const { app, ipcMain } = require("electron");
const { getSettings, loadSettings } = require("./config");
const { createJobs } = require("./jobs");
const { buildMenu } = require("./menu");
const { createServerHost } = require("./server-host");
const { setupTray } = require("./tray");
const { createUpdater } = require("./updater");
const { createWindowController } = require("./window");

let quitting = false;
let serverStopped = false;
let tray = null;

const host = createServerHost();
let windowCtrl = null;
let jobs = null;
let updater = null;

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

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (windowCtrl) windowCtrl.show();
  });

  app.whenReady().then(async () => {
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

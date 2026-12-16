/**
 * 基于 electron-updater 的 GitHub Releases 自动更新模块。
 */
const { app, dialog } = require("electron");
const { autoUpdater } = require("electron-updater");
const { log } = require("./logger");

const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;

function createUpdater({ getWindow, onBeforeInstall }) {
  let manualCheck = false;

  function setup() {
    if (!app.isPackaged) return;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.logger = {
      info: (m) => log("[update]", m),
      warn: (m) => log("[update]", m),
      error: (m) => log("[update]", m),
      debug: () => {},
    };

    autoUpdater.on("update-available", (info) => {
      log("update available", info.version);
      if (manualCheck) {
        void dialog.showMessageBox(getWindow() || undefined, {
          type: "info",
          title: "发现新版本",
          message: `发现新版本 ${info.version}，正在后台下载…`,
        });
      }
    });

    autoUpdater.on("update-not-available", () => {
      if (manualCheck) {
        void dialog.showMessageBox(getWindow() || undefined, {
          type: "info",
          title: "检查更新",
          message: `已是最新版本（${app.getVersion()}）。`,
        });
      }
      manualCheck = false;
    });

    autoUpdater.on("error", (err) => {
      log("update error", err && err.message);
      if (manualCheck) {
        void dialog.showMessageBox(getWindow() || undefined, {
          type: "warning",
          title: "检查更新失败",
          message: String(err && err.message),
        });
      }
      manualCheck = false;
    });

    autoUpdater.on("update-downloaded", async (info) => {
      manualCheck = false;
      const { response } = await dialog.showMessageBox(getWindow() || undefined, {
        type: "info",
        buttons: ["立即重启并安装", "稍后（退出时自动安装）"],
        defaultId: 0,
        cancelId: 1,
        title: "更新已就绪",
        message: `新版本 ${info.version} 已下载完成。`,
        detail: "你的复盘数据保存在独立的数据文件夹中，更新不会影响数据。",
      });
      if (response === 0) {
        if (onBeforeInstall) await onBeforeInstall();
        setImmediate(() => autoUpdater.quitAndInstall(false, true));
      }
    });

    const check = () =>
      autoUpdater.checkForUpdates().catch((err) => log("update check failed", err && err.message));
    setTimeout(check, 10_000);
    setInterval(check, UPDATE_INTERVAL_MS);
  }

  function checkNow() {
    if (!app.isPackaged) {
      void dialog.showMessageBox(getWindow() || undefined, {
        type: "info",
        message: "开发模式下不检查更新。",
      });
      return;
    }
    manualCheck = true;
    autoUpdater
      .checkForUpdates()
      .catch((err) => log("manual update check failed", err && err.message));
  }

  return { setup, checkNow };
}

module.exports = { createUpdater };

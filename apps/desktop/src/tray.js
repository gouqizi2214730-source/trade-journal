/**
 * 系统托盘图标与快捷菜单。
 */
const { Menu, Tray, app, nativeImage } = require("electron");
const fs = require("node:fs");
const { APP_NAME, iconPath } = require("./config");
const { log } = require("./logger");

function setupTray({ onShow, onSyncAll, onBackup, onQuit }) {
  try {
    const file = iconPath();
    if (!fs.existsSync(file)) return null;
    const image = nativeImage.createFromPath(file);
    if (image.isEmpty()) return null;
    const tray = new Tray(
      process.platform === "win32" ? image.resize({ width: 16, height: 16 }) : image,
    );
    tray.setToolTip(`${APP_NAME} ${app.getVersion()}`);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "打开复盘本", click: onShow },
        { type: "separator" },
        { label: "立即同步全部账户", click: onSyncAll },
        { label: "立即备份", click: onBackup },
        { type: "separator" },
        { label: "退出", click: onQuit },
      ]),
    );
    tray.on("click", onShow);
    tray.on("double-click", onShow);
    return tray;
  } catch (err) {
    log("tray setup failed", err && err.message);
    return null;
  }
}

module.exports = { setupTray };

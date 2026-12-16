/**
 * 主窗口创建、加载占位页、外部链接安全拦截与托盘隐藏逻辑。
 */
const { BrowserWindow, Notification, dialog, shell } = require("electron");
const fs = require("node:fs");
const { APP_NAME, getSettings, iconPath, logDir, saveSettings } = require("./config");
const { log } = require("./logger");

function loadingHtml() {
  return (
    "data:text/html;charset=utf-8," +
    encodeURIComponent(`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>${APP_NAME}</title>
<style>
  html,body{margin:0;height:100%;background:#0b0b0c;color:#e4e4e7;font:14px/1.6 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;display:flex;align-items:center;justify-content:center}
  .box{text-align:center}.dot{width:8px;height:8px;border-radius:50%;background:#0b7cbd;display:inline-block;margin:0 4px;animation:p 1.2s infinite ease-in-out}
  .dot:nth-child(2){animation-delay:.2s}.dot:nth-child(3){animation-delay:.4s}
  @keyframes p{0%,80%,100%{opacity:.25;transform:scale(.85)}40%{opacity:1;transform:scale(1)}}
  p{margin:14px 0 0;color:#a1a1aa}
</style></head>
<body><div class="box"><div><span class="dot"></span><span class="dot"></span><span class="dot"></span></div><p>正在启动复盘本…</p></div></body>
</html>`)
  );
}

function isSafeExternal(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function createWindowController({ host, hasTray, isQuitting, onReady }) {
  let win = null;

  function show() {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  function reload() {
    if (win && !win.isDestroyed()) win.webContents.reload();
  }

  async function create() {
    const icon = iconPath();
    win = new BrowserWindow({
      width: 1360,
      height: 860,
      minWidth: 960,
      minHeight: 620,
      title: APP_NAME,
      backgroundColor: "#0b0b0c",
      icon: fs.existsSync(icon) ? icon : undefined,
      show: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (isSafeExternal(url)) void shell.openExternal(url);
      return { action: "deny" };
    });

    win.webContents.on("will-navigate", (event, url) => {
      const origin = host.getUrl();
      if (origin && url.startsWith(origin)) return;
      if (url.startsWith("data:text/html")) return;
      event.preventDefault();
      if (isSafeExternal(url)) void shell.openExternal(url);
    });

    win.on("close", (event) => {
      const settings = getSettings();
      if (!isQuitting() && hasTray() && settings.closeToTray) {
        event.preventDefault();
        win.hide();
        if (!settings.trayHintShown) {
          saveSettings({ trayHintShown: true }, log);
          if (Notification.isSupported()) {
            new Notification({
              title: APP_NAME,
              body: "已最小化到系统托盘继续在后台同步。右键托盘图标可退出。",
            }).show();
          }
        }
      }
    });

    win.on("closed", () => {
      win = null;
    });

    await win.loadURL(loadingHtml());

    try {
      const url = await host.start();
      if (win && !win.isDestroyed()) {
        await win.loadURL(url);
      }
      if (onReady) onReady();
    } catch (err) {
      log("failed to start server", err && err.stack ? err.stack : String(err));
      await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
        type: "error",
        title: "启动失败",
        message: "复盘本本地服务未能启动。",
        detail: `${err && err.message ? err.message : String(err)}\n\n日志目录：${logDir()}`,
      });
      throw err;
    }
  }

  return {
    create,
    show,
    reload,
    get: () => win,
  };
}

module.exports = { createWindowController };

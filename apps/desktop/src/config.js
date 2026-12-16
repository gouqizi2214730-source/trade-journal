/**
 * 桌面端路径常量与原子写入的 desktop-settings.json 管理。
 */
const { app } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const APP_NAME = "复盘本";
const REPO_URL = "https://github.com/gouqizi2214730-source/trade-journal";

const SETTINGS_DEFAULTS = {
  syncIntervalMin: 20, // 0 = 关闭定时同步
  closeToTray: true,
  trayHintShown: false,
  backupEnabled: true,
  backupDir: null, // null = 文档/复盘本备份
  backupKeep: 30,
  lastBackupAt: null,
};

let cached = null;

const userDir = () => app.getPath("userData");
const dataDir = () => path.join(userDir(), "data");
const logDir = () => path.join(userDir(), "logs");
const settingsFile = () => path.join(userDir(), "desktop-settings.json");
const iconPath = () => path.join(__dirname, "..", "build", "icon.png");

function loadSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
    cached = { ...SETTINGS_DEFAULTS, ...(parsed && typeof parsed === "object" ? parsed : {}) };
  } catch {
    cached = { ...SETTINGS_DEFAULTS };
  }
  return cached;
}

function getSettings() {
  return cached ?? loadSettings();
}

function saveSettings(patch, log) {
  const next = { ...getSettings(), ...patch };
  cached = next;
  try {
    fs.mkdirSync(userDir(), { recursive: true });
    const tmp = `${settingsFile()}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tmp, settingsFile());
  } catch (err) {
    if (log) log("save settings failed", err && err.message);
  }
  return next;
}

function backupDir() {
  const custom = getSettings().backupDir;
  if (custom && typeof custom === "string" && custom.trim()) return custom.trim();
  return path.join(app.getPath("documents"), "复盘本备份");
}

function resolveRuntimePaths() {
  const serverWorker = path.join(__dirname, "server-worker.js");
  if (app.isPackaged) {
    return {
      serverWorker,
      serverEntry: path.join(process.resourcesPath, "server", "index.cjs"),
      serverCwd: path.join(process.resourcesPath, "server"),
      webDir: path.join(process.resourcesPath, "web"),
      nodePath: [
        path.join(process.resourcesPath, "app.asar.unpacked", "node_modules"),
        path.join(process.resourcesPath, "app.asar", "node_modules"),
      ].join(path.delimiter),
    };
  }
  const repoDir = path.resolve(__dirname, "../../..");
  const desktopNodeModules = path.resolve(__dirname, "../node_modules");
  const serverNodeModules = path.resolve(repoDir, "apps", "server", "node_modules");
  return {
    serverWorker,
    serverEntry: path.join(repoDir, "apps", "server", "dist", "index.cjs"),
    serverCwd: path.join(repoDir, "apps", "server"),
    webDir: path.join(repoDir, "apps", "web", "dist"),
    nodePath: [desktopNodeModules, serverNodeModules].join(path.delimiter),
  };
}

module.exports = {
  APP_NAME,
  REPO_URL,
  userDir,
  dataDir,
  logDir,
  iconPath,
  backupDir,
  loadSettings,
  getSettings,
  saveSettings,
  resolveRuntimePaths,
};

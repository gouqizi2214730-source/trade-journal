/**
 * Electron 中文应用菜单。
 */
const { Menu, app, dialog, shell } = require("electron");
const fs = require("node:fs");
const {
  APP_NAME,
  REPO_URL,
  backupDir,
  dataDir,
  getSettings,
  logDir,
  saveSettings,
} = require("./config");
const { log } = require("./logger");

function buildMenu({ jobs, getWindow, onCheckUpdates, onQuit }) {
  const settings = getSettings();
  const template = [
    {
      label: "文件",
      submenu: [
        {
          label: "立即同步全部账户",
          accelerator: "F5",
          click: () => void jobs.syncAll({ manual: true }),
        },
        { label: "补全入场位置标签", click: () => void jobs.locateAll({ manual: true }) },
        {
          label: "全部重新计算入场位置",
          click: () => void jobs.locateAll({ manual: true, force: true }),
        },
        {
          label: "定时同步",
          submenu: [0, 10, 20, 30, 60].map((m) => ({
            label: m ? `每 ${m} 分钟` : "关闭",
            type: "radio",
            checked: Number(settings.syncIntervalMin) === m,
            click: () => {
              saveSettings({ syncIntervalMin: m }, log);
              jobs.scheduleSync();
            },
          })),
        },
        { type: "separator" },
        { label: "立即备份", click: () => void jobs.runBackup({ manual: true }) },
        {
          label: "打开备份文件夹",
          click: () => {
            fs.mkdirSync(backupDir(), { recursive: true });
            void shell.openPath(backupDir());
          },
        },
        { label: "更改备份文件夹…", click: () => void jobs.chooseBackupDir() },
        {
          label: "每日自动备份",
          type: "checkbox",
          checked: Boolean(settings.backupEnabled),
          click: (item) => saveSettings({ backupEnabled: item.checked }, log),
        },
        { type: "separator" },
        {
          label: "打开数据文件夹",
          click: () => {
            fs.mkdirSync(dataDir(), { recursive: true });
            void shell.openPath(dataDir());
          },
        },
        {
          label: "打开日志文件夹",
          click: () => {
            fs.mkdirSync(logDir(), { recursive: true });
            void shell.openPath(logDir());
          },
        },
        {
          label: "关闭窗口时最小化到托盘",
          type: "checkbox",
          checked: Boolean(settings.closeToTray),
          click: (item) => saveSettings({ closeToTray: item.checked }, log),
        },
        { type: "separator" },
        { label: "退出", click: onQuit },
      ],
    },
    {
      label: "编辑",
      submenu: [
        { role: "undo", label: "撤销" },
        { role: "redo", label: "重做" },
        { type: "separator" },
        { role: "cut", label: "剪切" },
        { role: "copy", label: "复制" },
        { role: "paste", label: "粘贴" },
        { role: "selectAll", label: "全选" },
      ],
    },
    {
      label: "视图",
      submenu: [
        { role: "reload", label: "刷新" },
        { role: "toggleDevTools", label: "开发者工具" },
        { type: "separator" },
        { role: "resetZoom", label: "实际大小" },
        { role: "zoomIn", label: "放大" },
        { role: "zoomOut", label: "缩小" },
        { type: "separator" },
        { role: "togglefullscreen", label: "全屏" },
      ],
    },
    {
      label: "帮助",
      submenu: [
        { label: "检查更新…", click: onCheckUpdates },
        { label: "项目主页", click: () => void shell.openExternal(REPO_URL) },
        { type: "separator" },
        {
          label: "关于",
          click: () =>
            void dialog.showMessageBox(getWindow() || undefined, {
              type: "info",
              title: "关于",
              message: `${APP_NAME} ${app.getVersion()}`,
              detail:
                "复盘本（FupanBook）— 独立维护的本地优先交易复盘桌面应用。\n部分早期界面与基础逻辑源自 MIT 许可的开源项目（详见 NOTICE.md）。\n不构成投资建议。",
            }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

module.exports = { buildMenu };

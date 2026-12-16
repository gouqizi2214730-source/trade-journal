/**
 * 桌面端后台任务调度：定时同步券商账户、自动补全入场位置标签、每日在线 gzip 备份。
 * 全部通过本地 Hono API（携带随机内部令牌）执行，彻底移除旧版内嵌备份脚本。
 */
const { Notification, dialog } = require("electron");
const { backupDir, getSettings, logDir, saveSettings } = require("./config");
const { log } = require("./logger");

function notify(title, body) {
  try {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  } catch {
    /* ignore */
  }
}

function createJobs({ host, getWindow, onMenuRefresh }) {
  let syncTimer = null;
  let backupTimer = null;
  let syncing = false;
  let locating = false;
  let backingUp = false;

  async function locateAll({ manual = false, force = false } = {}) {
    if (locating || !host.isRunning()) return;
    locating = true;
    try {
      const res = await host.api("/api/location", {
        method: "POST",
        body: { limit: force ? 500 : 60, force },
        timeoutMs: 10 * 60_000,
      });
      log("locateAll ok", JSON.stringify(res));
      if (manual) {
        const done = res.located ?? res.updated ?? 0;
        const failed = res.failed ?? 0;
        notify("入场位置标注完成", `已标注 ${done} 笔${failed ? `，失败 ${failed} 笔` : ""}。`);
      }
    } catch (err) {
      log("locateAll failed", err && err.message);
      if (manual) notify("入场位置标注失败", err && err.message ? err.message : String(err));
    } finally {
      locating = false;
    }
  }

  async function syncAll({ manual = false } = {}) {
    if (syncing || !host.isRunning()) return;
    syncing = true;
    try {
      const { accounts = [] } = await host.api("/api/accounts");
      const targets = accounts.filter(
        (a) => a.kind === "sync" && !a.archivedAt && (manual || a.autoSync !== false),
      );
      if (targets.length === 0) {
        if (manual) notify("同步完成", "当前没有启用同步的券商账户。");
        return;
      }
      let totalInserted = 0;
      const errors = [];
      for (const acct of targets) {
        try {
          const res = await host.api(`/api/accounts/${encodeURIComponent(acct.id)}/actions`, {
            method: "POST",
            body: { action: "sync" },
            timeoutMs: 5 * 60_000,
          });
          totalInserted += res.sync?.inserted ?? 0;
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          errors.push(`${acct.name}：${msg}`);
          log("sync account failed", acct.id, msg);
        }
      }
      log(
        "syncAll finished",
        `targets=${targets.length}`,
        `inserted=${totalInserted}`,
        `errors=${errors.length}`,
      );
      if (manual) {
        if (errors.length > 0) {
          notify(
            "部分账户同步失败",
            `新增 ${totalInserted} 笔成交。\n${errors.slice(0, 3).join("\n")}`,
          );
        } else {
          notify("同步完成", `已同步 ${targets.length} 个账户，新增 ${totalInserted} 笔成交。`);
        }
      }
      if (totalInserted > 0 || manual) {
        void locateAll({ manual: false });
      }
    } catch (err) {
      log("syncAll error", err && err.message);
      if (manual) notify("同步失败", err && err.message ? err.message : String(err));
    } finally {
      syncing = false;
    }
  }

  function scheduleSync() {
    if (syncTimer) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
    const min = Number(getSettings().syncIntervalMin) || 0;
    if (min > 0) {
      syncTimer = setInterval(() => void syncAll(), Math.max(1, min) * 60 * 1000);
    }
  }

  async function runBackup({ manual = false } = {}) {
    if (backingUp || !host.isRunning()) return;
    backingUp = true;
    try {
      const settings = getSettings();
      const targetDir = backupDir();
      const keep = Math.max(1, Number(settings.backupKeep) || 30);
      const res = await host.api("/api/system/backup", {
        method: "POST",
        body: { targetDir, keep },
        timeoutMs: 5 * 60_000,
      });
      saveSettings({ lastBackupAt: new Date().toISOString() }, log);
      log("backup ok", res.file || res.name || "");
      if (manual) notify("备份完成", `已保存到 ${res.file || targetDir}`);
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      log("backup failed", msg);
      if (manual) notify("备份失败", `${msg}\n日志：${logDir()}`);
    } finally {
      backingUp = false;
    }
  }

  function backupIfDue() {
    const settings = getSettings();
    if (!settings.backupEnabled) return;
    const last = settings.lastBackupAt ? Date.parse(settings.lastBackupAt) : 0;
    if (!last || Date.now() - last > 20 * 3600 * 1000) {
      void runBackup();
    }
  }

  async function chooseBackupDir() {
    const result = await dialog.showOpenDialog(getWindow() || undefined, {
      title: "选择备份文件夹",
      defaultPath: backupDir(),
      properties: ["openDirectory", "createDirectory"],
    });
    if (!result.canceled && result.filePaths[0]) {
      saveSettings({ backupDir: result.filePaths[0] }, log);
      if (onMenuRefresh) onMenuRefresh();
      await runBackup({ manual: true });
    }
  }

  function start() {
    setTimeout(() => void syncAll(), 30 * 1000);
    scheduleSync();
    setTimeout(backupIfDue, 60 * 1000);
    if (backupTimer) clearInterval(backupTimer);
    backupTimer = setInterval(backupIfDue, 60 * 60 * 1000);
  }

  function stop() {
    if (syncTimer) clearInterval(syncTimer);
    if (backupTimer) clearInterval(backupTimer);
    syncTimer = null;
    backupTimer = null;
  }

  return {
    start,
    stop,
    syncAll,
    locateAll,
    scheduleSync,
    runBackup,
    chooseBackupDir,
  };
}

module.exports = { createJobs };

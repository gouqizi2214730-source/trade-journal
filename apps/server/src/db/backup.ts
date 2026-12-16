/**
 * 在线 SQLite 备份（better-sqlite3 .backup() + Gzip 压缩 + 原子清理 + 保留策略）。
 */
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { dataDir, getSqlite } from "./index";

const BACKUP_NAME_RE = /^复盘本备份-\d{8}-\d{6}\.db(\.gz)?$/;
const LEGACY_BACKUP_NAME_RE = /^复盘本备份-\d{8}-\d{4}\.db(\.gz)?$/;

export interface BackupResult {
  file: string;
  size: number;
  createdAt: string;
  pruned: number;
}

export interface BackupEntry {
  name: string;
  file: string;
  size: number;
  createdAt: string;
}

export const defaultBackupDir = (): string => path.join(dataDir(), "backups");

const pad2 = (n: number) => String(n).padStart(2, "0");

let activeBackup: Promise<BackupResult> | null = null;

export async function createOnlineBackup(
  options: { targetDir?: string; keep?: number } = {},
): Promise<BackupResult> {
  if (activeBackup) return activeBackup;
  activeBackup = runBackup(options).finally(() => {
    activeBackup = null;
  });
  return activeBackup;
}

async function runBackup(options: { targetDir?: string; keep?: number }): Promise<BackupResult> {
  const dir = options.targetDir?.trim() || defaultBackupDir();
  const keep = Math.max(1, Math.min(365, Math.floor(options.keep ?? 30)));
  fs.mkdirSync(dir, { recursive: true });

  const now = new Date();
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  const rawTmp = path.join(dir, `复盘本备份-${stamp}.db.tmp`);
  const gzTmp = path.join(dir, `复盘本备份-${stamp}.db.gz.tmp`);
  const finalDest = path.join(dir, `复盘本备份-${stamp}.db.gz`);

  const cleanup = () => {
    for (const p of [rawTmp, gzTmp]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        /* ignore cleanup error */
      }
    }
  };

  try {
    const sqlite = getSqlite();
    await sqlite.backup(rawTmp);
    await pipeline(
      fs.createReadStream(rawTmp),
      zlib.createGzip({ level: 6 }),
      fs.createWriteStream(gzTmp),
    );
    fs.renameSync(gzTmp, finalDest);
    cleanup();
  } catch (error) {
    cleanup();
    throw error;
  }

  const stat = fs.statSync(finalDest);
  let pruned = 0;
  try {
    const entries = fs
      .readdirSync(dir)
      .filter((name) => BACKUP_NAME_RE.test(name) || LEGACY_BACKUP_NAME_RE.test(name))
      .sort()
      .reverse();
    for (const old of entries.slice(keep)) {
      try {
        fs.unlinkSync(path.join(dir, old));
        pruned++;
      } catch {
        /* ignore individual prune error */
      }
    }
  } catch {
    /* ignore list error */
  }

  return {
    file: finalDest,
    size: stat.size,
    createdAt: now.toISOString(),
    pruned,
  };
}

export function listBackups(targetDir?: string): BackupEntry[] {
  const dir = targetDir?.trim() || defaultBackupDir();
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => BACKUP_NAME_RE.test(name) || LEGACY_BACKUP_NAME_RE.test(name))
    .sort()
    .reverse()
    .map((name) => {
      const file = path.join(dir, name);
      const st = fs.statSync(file);
      return { name, file, size: st.size, createdAt: st.mtime.toISOString() };
    });
}

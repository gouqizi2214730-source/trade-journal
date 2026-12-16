import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { runMigrations } from "./migrations";
import * as schema from "./schema";

export type FupanDb = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

export const DB_FILENAME = "fupanbook.db";
export const LEGACY_DB_FILENAME = "journal.db";

export const dataDir = (): string =>
  process.env.FUPANBOOK_DATA_DIR ?? process.env.JOURNAL_DATA_DIR ?? join(process.cwd(), "data");

export const databaseFile = (): string => join(dataDir(), DB_FILENAME);

export const hasLegacyDatabase = (): boolean => existsSync(join(dataDir(), LEGACY_DB_FILENAME));

const SETUP_DEADLINE_MS = 15_000;
const sleeper = new Int32Array(new SharedArrayBuffer(4));

function retryWhileBusy<T>(step: () => T): T {
  const deadline = Date.now() + SETUP_DEADLINE_MS;
  for (let delay = 5; ; delay = Math.min(delay * 2, 250)) {
    try {
      return step();
    } catch (error) {
      const busy = error instanceof Database.SqliteError && error.code.startsWith("SQLITE_BUSY");
      if (!busy || Date.now() >= deadline) throw error;
      Atomics.wait(sleeper, 0, 0, delay * (0.5 + Math.random()));
    }
  }
}

export function openJournalDatabase(file: string): Database.Database {
  const sqlite = new Database(file);
  sqlite.pragma("busy_timeout = 5000");
  retryWhileBusy(() => sqlite.pragma("journal_mode = WAL"));
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("cache_size = -64000");
  sqlite.pragma("temp_store = MEMORY");
  sqlite.pragma("mmap_size = 268435456");
  sqlite.pragma("wal_autocheckpoint = 1000");
  retryWhileBusy(() => sqlite.transaction(() => runMigrations(sqlite)).immediate());
  return sqlite;
}

const globalForDb = globalThis as unknown as {
  __fupanbookDb?: FupanDb;
  __fupanbookSqlite?: Database.Database;
  __fupanbookDbPath?: string;
  __fupanbookDataRevision?: number;
};

const createDb = (): FupanDb => {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, DB_FILENAME);
  const sqlite = openJournalDatabase(file);
  globalForDb.__fupanbookSqlite = sqlite;
  globalForDb.__fupanbookDbPath = file;
  return drizzle(sqlite, { schema }) as FupanDb;
};

const currentTargetFile = () => join(dataDir(), DB_FILENAME);
if (
  globalForDb.__fupanbookDb &&
  (globalForDb.__fupanbookDbPath !== currentTargetFile() || !globalForDb.__fupanbookSqlite?.open)
) {
  closeDatabase();
}

export const db: FupanDb = globalForDb.__fupanbookDb ?? (globalForDb.__fupanbookDb = createDb());

export const getSqlite = (): Database.Database => globalForDb.__fupanbookSqlite ?? db.$client;

/** 每次写入成交、交易、账户或设置后自动递增（结合 SQLite total_changes，防止直接写入导致缓存陈旧） */
export const getDataRevision = (): number => {
  const sqlite = globalForDb.__fupanbookSqlite;
  let changes = 0;
  if (sqlite && sqlite.open) {
    try {
      const row = sqlite.prepare("SELECT total_changes() AS c").get() as { c: number } | undefined;
      changes = row?.c ?? 0;
    } catch {
      changes = 0;
    }
  }
  return (globalForDb.__fupanbookDataRevision ?? 0) + changes;
};

export const bumpDataRevision = (): number => {
  const next = (globalForDb.__fupanbookDataRevision ?? 0) + 1;
  globalForDb.__fupanbookDataRevision = next;
  return next;
};

/** 优雅关闭数据库：执行 optimize 与 WAL TRUNCATE checkpoint */
export function closeDatabase(): void {
  const sqlite = globalForDb.__fupanbookSqlite;
  if (!sqlite || !sqlite.open) return;
  try {
    sqlite.pragma("optimize");
  } catch {
    /* ignore optimize failure on shutdown */
  }
  try {
    sqlite.pragma("wal_checkpoint(TRUNCATE)");
  } catch {
    /* ignore checkpoint failure on shutdown */
  }
  try {
    sqlite.close();
  } catch {
    /* ignore close failure */
  }
  globalForDb.__fupanbookSqlite = undefined;
  globalForDb.__fupanbookDb = undefined;
  globalForDb.__fupanbookDbPath = undefined;
}

export * from "./schema";

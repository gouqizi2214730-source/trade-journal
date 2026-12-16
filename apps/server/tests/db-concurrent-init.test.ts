import { afterAll, expect, it } from "vitest";
import Database from "better-sqlite3";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

// Verify multiple OS processes can initialize fupanbook.db concurrently without SQLITE_BUSY.
const run = promisify(execFile);
const here = fileURLToPath(new URL(".", import.meta.url));
const migrationsUrl = pathToFileURL(resolve(here, "../src/db/migrations.ts")).href;
const child = `
import Database from "better-sqlite3";
const [file, start, url] = process.argv.slice(1);
const { runMigrations } = await import(url);
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const deadline = Date.now() + 15000;
const retry = (fn) => {
  for (let d = 5; ; d = Math.min(d * 2, 250)) {
    try { return fn(); } catch (e) {
      if (!(e instanceof Database.SqliteError && e.code.startsWith("SQLITE_BUSY")) || Date.now() >= deadline) throw e;
      Atomics.wait(sleeper, 0, 0, d * (0.5 + Math.random()));
    }
  }
};
while (Date.now() < Number(start));
const sqlite = new Database(file);
sqlite.pragma("busy_timeout = 5000");
retry(() => sqlite.pragma("journal_mode = WAL"));
retry(() => sqlite.transaction(() => runMigrations(sqlite)).immediate());
sqlite.close();
`;
const scratch = mkdtempSync(join(tmpdir(), "fupanbook-concurrent-init-"));
const PROCESSES = 12;

async function openConcurrently(file: string) {
  const start = Date.now() + 1200;
  const results = await Promise.allSettled(
    Array.from({ length: PROCESSES }, () =>
      run(
        process.execPath,
        [
          "--experimental-strip-types",
          "--no-warnings",
          "--input-type=module",
          "-e",
          child,
          file,
          String(start),
          migrationsUrl,
        ],
        { cwd: resolve(here, ".."), timeout: 30_000 },
      ),
    ),
  );
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [String((result.reason as { stderr?: string }).stderr)] : [],
  );
  expect(failures).toEqual([]);
  const sqlite = new Database(file, { readonly: true });
  try {
    expect(sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
    const columns = (table: string) =>
      (sqlite.pragma(`table_info(${table})`) as { name: string }[]).map((column) => column.name);
    expect(columns("accounts")).toContain("ibkr_sync_time_zone");
    expect(columns("executions")).toContain("external_id");
    expect(columns("trades")).toContain("commission_total");
    expect(columns("folders")).toContain("deleted_at");
    expect(sqlite.prepare("SELECT count(*) AS n FROM folders").get()).toEqual({ n: 5 });
    expect(sqlite.prepare("SELECT count(*) AS n FROM schema_migrations").get()).toEqual({ n: 1 });
  } finally {
    sqlite.close();
  }
}

it.each([1, 2, 3])(
  "creates a fresh v2 journal from concurrent processes without SQLITE_BUSY (batch %i)",
  async (round) => {
    await openConcurrently(join(scratch, `fresh-${round}.db`));
  },
  60_000,
);

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

describe("Hono server v2 smoke & system routes", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fupanbook-server-v2-"));
  const backupDir = path.join(tmp, "custom-backups");
  const prevDir = process.env.FUPANBOOK_DATA_DIR;
  const prevPw = process.env.FUPANBOOK_PASSWORD;
  const prevToken = process.env.FUPANBOOK_INTERNAL_TOKEN;

  beforeAll(() => {
    vi.resetModules();
    process.env.FUPANBOOK_DATA_DIR = tmp;
    process.env.FUPANBOOK_PASSWORD = "test-password-123";
    process.env.FUPANBOOK_INTERNAL_TOKEN = "internal-secret-xyz";
    // Simulate a legacy v1 journal.db alongside fupanbook.db
    fs.writeFileSync(path.join(tmp, "journal.db"), "legacy-placeholder");
  });

  afterAll(() => {
    if (prevDir === undefined) delete process.env.FUPANBOOK_DATA_DIR;
    else process.env.FUPANBOOK_DATA_DIR = prevDir;
    if (prevPw === undefined) delete process.env.FUPANBOOK_PASSWORD;
    else process.env.FUPANBOOK_PASSWORD = prevPw;
    if (prevToken === undefined) delete process.env.FUPANBOOK_INTERNAL_TOKEN;
    else process.env.FUPANBOOK_INTERNAL_TOKEN = prevToken;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("serves public health, gates APIs behind password/internal token, registers Exness/Bybit/Longbridge, and creates valid gzip backups", async () => {
    const dbMod = await import("@server/db");
    const { createApp } = await import("@server/app");
    const app = createApp();

    // Public health check
    const health = await app.request("/api/health");
    expect(health.status).toBe(200);
    const healthBody = (await health.json()) as {
      ok: boolean;
      name: string;
      passwordRequired: boolean;
    };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.name).toBe("FupanBook");
    expect(healthBody.passwordRequired).toBe(true);

    // Protected route rejects without auth
    expect((await app.request("/api/brokers")).status).toBe(401);
    expect((await app.request("/api/system/info")).status).toBe(401);

    // Shutdown rejects without internal token (even with wrong token)
    expect(
      (
        await app.request("/api/system/shutdown", {
          method: "POST",
          headers: { "X-FupanBook-Internal": "wrong" },
        })
      ).status,
    ).toBeGreaterThanOrEqual(401);

    // Login with password -> gets Set-Cookie
    const login = await app.request("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "test-password-123" }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(cookie).toContain("fupanbook_session=");

    // Broker list includes Exness, Bybit, Longbridge at the top
    const brokersRes = await app.request("/api/brokers", { headers: { Cookie: cookie } });
    expect(brokersRes.status).toBe(200);
    const { brokers } = (await brokersRes.json()) as { brokers: { id: string }[] };
    const ids = brokers.map((b) => b.id);
    expect(ids.slice(0, 3)).toEqual(["exness", "bybit", "longbridge"]);

    // System info detects legacy journal.db without modifying it
    const infoRes = await app.request("/api/system/info", {
      headers: { "X-FupanBook-Internal": "internal-secret-xyz" },
    });
    expect(infoRes.status).toBe(200);
    const info = (await infoRes.json()) as {
      hasLegacyDatabase: boolean;
      databaseFile: string;
    };
    expect(info.hasLegacyDatabase).toBe(true);
    expect(info.databaseFile.endsWith("fupanbook.db")).toBe(true);
    expect(fs.readFileSync(path.join(tmp, "journal.db"), "utf8")).toBe("legacy-placeholder");

    // Online gzip backup creates valid SQLite header and leaves no .tmp files
    const backupRes = await app.request("/api/system/backup", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-FupanBook-Internal": "internal-secret-xyz",
      },
      body: JSON.stringify({ targetDir: backupDir, keep: 5 }),
    });
    expect(backupRes.status).toBe(200);
    const backup = (await backupRes.json()) as { file: string; name: string };
    expect(fs.existsSync(backup.file)).toBe(true);
    const inflated = zlib.gunzipSync(fs.readFileSync(backup.file));
    expect(inflated.subarray(0, 16).toString("utf8")).toBe("SQLite format 3\0");
    const leftoverTmp = fs.readdirSync(backupDir).filter((f) => f.includes(".tmp"));
    expect(leftoverTmp).toEqual([]);

    // Shutdown accepts internal token — mock process.exit so vitest stays alive
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const shutdownRes = await app.request("/api/system/shutdown", {
      method: "POST",
      headers: { "X-FupanBook-Internal": "internal-secret-xyz" },
    });
    expect(shutdownRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 80));
    expect(exitSpy).toHaveBeenCalledWith(0);
    exitSpy.mockRestore();
    dbMod.closeDatabase();
  });
});

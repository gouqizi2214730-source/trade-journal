/**
 * 系统运维、健康检查、优雅停机、在线备份、代理配置、缓存清理与券商测试路由。
 */
import fs from "node:fs";
import { eq, sql } from "drizzle-orm";
import {
  clearExnessClientCaches,
  getBrokerAdapter,
  normalizeExnessConfig,
  loadExnessPrivateKey,
} from "@server/brokers";
import {
  accounts,
  candlesCache,
  closeDatabase,
  dataDir,
  databaseFile,
  db,
  hasLegacyDatabase,
  tradeLocations,
} from "@server/db";
import { createOnlineBackup, listBackups } from "@server/db/backup";
import { LATEST_SCHEMA_VERSION } from "@server/db/migrations";
import { clearCandleCache } from "@server/market-data/cache";
import { configureGlobalProxy, getProxyStatus } from "@server/net/proxy";
import { bad, handler, ok, requireValue } from "@server/services/api";
import { passwordConfigured } from "@server/services/auth";
import { decryptJson, encryptJson } from "@server/services/crypto";
import { getProxyUrl, setProxyUrl } from "@server/services/settings";
import { listSyncLogs, testBrokerConnection } from "@server/services/sync";

export const APP_VERSION = "2.0.0";

export type ShutdownCallback = () => Promise<void> | void;
let shutdownHook: ShutdownCallback | null = null;

export const registerShutdownHook = (fn: ShutdownCallback) => {
  shutdownHook = fn;
};

export const healthGet = handler(
  () =>
    ok({
      ok: true,
      name: "FupanBook",
      version: APP_VERSION,
      schemaVersion: LATEST_SCHEMA_VERSION,
      passwordRequired: passwordConfigured(),
    }),
  { public: true },
);

export const systemInfoGet = handler(() => {
  const dbPath = databaseFile();
  let dbSize = 0;
  try {
    dbSize = fs.statSync(dbPath).size;
  } catch {
    /* ignore */
  }
  const candleCount =
    db
      .select({ c: sql<number>`count(*)` })
      .from(candlesCache)
      .get()?.c ?? 0;
  const locationCount =
    db
      .select({ c: sql<number>`count(*)` })
      .from(tradeLocations)
      .get()?.c ?? 0;
  return ok({
    name: "复盘本",
    version: APP_VERSION,
    schemaVersion: LATEST_SCHEMA_VERSION,
    nodeVersion: process.version,
    dataDir: dataDir(),
    databaseFile: dbPath,
    databaseSizeBytes: dbSize,
    hasLegacyDatabase: hasLegacyDatabase(),
    cachedCandles: candleCount,
    locatedTrades: locationCount,
    proxy: getProxyStatus(),
    configuredProxyUrl: getProxyUrl(),
  });
});

export const systemShutdownPost = handler(
  async () => {
    setTimeout(async () => {
      try {
        if (shutdownHook) await shutdownHook();
        else closeDatabase();
      } finally {
        process.exit(0);
      }
    }, 40);
    return ok({ ok: true });
  },
  { internalOnly: true },
);

export const systemBackupGet = handler((request: Request) => {
  const targetDir = new URL(request.url).searchParams.get("dir") ?? undefined;
  return ok({ backups: listBackups(targetDir) });
});

export const systemBackupPost = handler(async (request: Request) => {
  const body = (await request.json().catch(() => ({}))) as { targetDir?: string; keep?: number };
  const result = await createOnlineBackup({
    targetDir: typeof body.targetDir === "string" ? body.targetDir : undefined,
    keep: typeof body.keep === "number" ? body.keep : undefined,
  });
  return ok(result);
});

export const systemProxyPut = handler(async (request: Request) => {
  const body = (await request.json().catch(() => ({}))) as { proxyUrl?: string | null };
  const raw = typeof body.proxyUrl === "string" ? body.proxyUrl.trim() : "";
  if (raw) {
    requireValue(raw.length <= 512 && !/[\x00-\x1f\s]/.test(raw), "代理地址格式无效");
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
    try {
      const parsed = new URL(candidate);
      requireValue(
        ["http:", "https:"].includes(parsed.protocol),
        "仅支持 http:// 或 https:// 代理",
      );
    } catch {
      requireValue(false, "代理地址格式无效，例如 http://127.0.0.1:7890");
    }
    setProxyUrl(raw);
    const status = configureGlobalProxy({ proxyUrl: raw });
    return ok({ proxy: status, configuredProxyUrl: raw });
  }
  setProxyUrl(null);
  const status = configureGlobalProxy();
  return ok({ proxy: status, configuredProxyUrl: null });
});

export const systemCacheDelete = handler((request: Request) => {
  const provider = new URL(request.url).searchParams.get("provider") ?? undefined;
  clearCandleCache(provider);
  return ok({ cleared: true });
});

export const syncLogsGet = handler((request: Request) => {
  const url = new URL(request.url);
  const accountId = url.searchParams.get("accountId") ?? undefined;
  const limit = Number(url.searchParams.get("limit") ?? 40);
  return ok({ logs: listSyncLogs(accountId, Number.isFinite(limit) ? limit : 40) });
});

export const brokerTestPost = handler(async (request: Request) => {
  const body = (await request.json().catch(() => ({}))) as {
    broker?: string;
    credentials?: Record<string, string>;
    accountId?: string;
  };
  let broker = body.broker;
  let credentials = body.credentials;
  if (body.accountId && !credentials) {
    const row = db.select().from(accounts).where(eq(accounts.id, body.accountId)).get();
    requireValue(row && row.credentialsEnc, "找不到已保存凭据的账户", 404);
    broker = row.broker;
    credentials = decryptJson<Record<string, string>>(row.credentialsEnc!);
  }
  requireValue(broker && credentials && typeof credentials === "object", "请提供券商与连接凭据");
  try {
    const result = await testBrokerConnection(broker, credentials);
    return ok(result);
  } catch (error) {
    return bad(error instanceof Error ? error.message : "连接测试失败", 400);
  }
});

/** 更新/轮换已有同步账户的凭据（空字符串字段保持原值） */
export const accountCredentialsPatch = handler(
  async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const row = db.select().from(accounts).where(eq(accounts.id, id)).get();
    if (!row) return bad("账户不存在", 404);
    requireValue(row.kind === "sync", "仅支持更新券商同步账户的凭据");
    const adapter = getBrokerAdapter(row.broker);
    requireValue(adapter, `不支持的券商：${row.broker}`);

    const body = (await request.json().catch(() => ({}))) as {
      credentials?: Record<string, string>;
      test?: boolean;
    };
    requireValue(body.credentials && typeof body.credentials === "object", "请提供凭据字段");
    const existing = row.credentialsEnc
      ? decryptJson<Record<string, string>>(row.credentialsEnc)
      : {};
    const merged: Record<string, string> = { ...existing };
    for (const [k, v] of Object.entries(body.credentials)) {
      if (typeof v === "string" && v.trim() !== "") merged[k] = v.trim();
    }

    if (row.broker === "exness") {
      try {
        const normalized = normalizeExnessConfig(merged);
        loadExnessPrivateKey(normalized.privateKey);
        Object.assign(merged, normalized);
      } catch (err) {
        return bad(err instanceof Error ? err.message : "Exness 凭据格式无效", 400);
      }
      clearExnessClientCaches();
    }

    if (body.test !== false && adapter.testConnection) {
      try {
        await adapter.testConnection(merged);
      } catch (err) {
        return bad(err instanceof Error ? err.message : "凭据验证失败，未保存修改", 400);
      }
    }

    db.update(accounts)
      .set({ credentialsEnc: encryptJson(merged), lastSyncError: null })
      .where(eq(accounts.id, id))
      .run();
    return ok({ updated: true });
  },
);

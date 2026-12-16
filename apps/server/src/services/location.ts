/**
 * 通用入场位置自动标注服务（支持 Bybit 与 Exness）。
 *
 * 相比旧版 zh/location.ts 的底层升级：
 * - 纯数学计算抽取至 @fupanbook/core（analyzeEntryLocation），零耦合
 * - 历史 5 分钟 K 线与完整日覆盖标记写入 SQLite（candles_cache / candles_coverage），
 *   彻底移除每次 miss 就全量重写 zh-kline-cache.json 的性能瓶颈
 * - 标注结果写入专用 trade_locations 表（外键级联删除），不再污染 settings 表
 * - 统一使用全局 undici 代理，删除手写 TLS CONNECT 隧道
 * - 支持 Exness 外汇/黄金/CFD 跨周末与节假日回溯（最多往前查找 5 个 UTC 自然日以找到上一个有效交易日），
 *   并在结果中注明 Tick 成交量口径
 */
import { eq, inArray } from "drizzle-orm";
import {
  AUTO_LOCATION_TAG,
  LOCATION_ALGO_VERSION,
  analyzeEntryLocation,
  sessionTagOf,
  utcDayStart,
  type LocationBar,
  type LocationContext,
} from "@fupanbook/core";
import type { MarketBar } from "@fupanbook/shared/market-data";
import {
  ExnessApiError,
  ExnessReadOnlyClient,
  EXNESS_DEFAULT_GATEWAY,
  fetchExnessCandles,
} from "@server/brokers";
import { accounts, db, executions, tradeLocations, trades } from "@server/db";
import { hasCachedDay, readCachedCandles, writeCachedCandles } from "@server/market-data/cache";
import { decryptJson } from "./crypto";
import { getSetting, setSetting } from "./settings";

const M5 = 300_000;
const DAY = 86_400_000;
const BYBIT_HOST = "https://api.bybit.com";

export { AUTO_LOCATION_TAG as AUTO_TAG };
export type { LocationContext };

class UnsupportedInstrument extends Error {}

type TradeRow = typeof trades.$inferSelect;
type SupportedBroker = "bybit" | "exness";

interface AccountMeta {
  id: string;
  broker: SupportedBroker;
  credentialsEnc: string | null;
}

const toLocationBar = (b: MarketBar): LocationBar => ({
  t: b.time,
  o: b.open,
  h: b.high,
  l: b.low,
  c: b.close,
  v: b.volume,
});

const dateLabel = (ms: number) => new Date(ms).toISOString().slice(0, 10);

async function fetchBybitM5(
  category: string,
  symbol: string,
  start: number,
  end: number,
): Promise<MarketBar[]> {
  const q = new URLSearchParams({
    category,
    symbol,
    interval: "5",
    start: String(start),
    end: String(end - 1),
    limit: "1000",
  });
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BYBIT_HOST}/v5/market/kline?${q}`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 429 && attempt < 3) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    const json = (await res.json().catch(() => null)) as {
      retCode?: number;
      retMsg?: string;
      result?: { list?: string[][] };
    } | null;
    if (!json) throw new Error(`Bybit K 线请求失败（HTTP ${res.status}）`);
    if (json.retCode === 10006 && attempt < 3) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    if (json.retCode === 10001 && /symbol/i.test(json.retMsg ?? "")) {
      throw new UnsupportedInstrument(`Bybit 没有 ${symbol} 的 K 线`);
    }
    if (json.retCode !== 0) throw new Error(`Bybit K 线：${json.retMsg ?? json.retCode}`);
    return (json.result?.list ?? [])
      .map((r) => ({
        time: Number(r[0]),
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[5]),
      }))
      .filter(
        (b) =>
          b.time >= start &&
          b.time < end &&
          [b.open, b.high, b.low, b.close, b.volume].every(Number.isFinite),
      )
      .sort((a, b) => a.time - b.time);
  }
}

async function loadBybitDayBars(rawSymbol: string, dayStart: number): Promise<LocationBar[]> {
  const now = Date.now();
  const complete = dayStart + DAY + M5 <= now;
  if (complete && hasCachedDay("bybit", rawSymbol, "5m", dayStart)) {
    return readCachedCandles("bybit", rawSymbol, "5m", dayStart, dayStart + DAY).map(toLocationBar);
  }
  const isSpot = rawSymbol.endsWith(".SPOT");
  const symbol = isSpot ? rawSymbol.slice(0, -5) : rawSymbol;
  const bars = await fetchBybitM5(
    isSpot ? "spot" : "linear",
    symbol,
    dayStart,
    Math.min(dayStart + DAY, now),
  );
  const closed = bars.filter((b) => b.time + M5 <= now);
  if (closed.length > 0 || complete) {
    writeCachedCandles("bybit", rawSymbol, "5m", closed, complete ? dayStart : undefined);
  }
  return bars.map(toLocationBar);
}

const exnessClients = new Map<string, ExnessReadOnlyClient>();

function getExnessClientForAccount(meta: AccountMeta): ExnessReadOnlyClient {
  if (!meta.credentialsEnc) {
    throw new Error("该 Exness 账户缺少已保存的 API 凭据，无法拉取 K 线");
  }
  const cacheKey = `${meta.id}:${meta.credentialsEnc.slice(0, 16)}`;
  const hit = exnessClients.get(cacheKey);
  if (hit) return hit;
  const creds = decryptJson<Record<string, string>>(meta.credentialsEnc);
  const client = new ExnessReadOnlyClient({
    accountId: creds.accountId ?? "",
    apiKey: creds.apiKey ?? "",
    privateKey: creds.privateKey ?? "",
    gatewayUrl: creds.gatewayUrl?.trim() || EXNESS_DEFAULT_GATEWAY,
  });
  exnessClients.set(cacheKey, client);
  return client;
}

async function loadExnessDayBars(
  meta: AccountMeta,
  symbol: string,
  dayStart: number,
): Promise<LocationBar[]> {
  const now = Date.now();
  const complete = dayStart + DAY + M5 <= now;
  if (complete && hasCachedDay("exness", symbol, "5m", dayStart)) {
    return readCachedCandles("exness", symbol, "5m", dayStart, dayStart + DAY).map(toLocationBar);
  }
  const client = getExnessClientForAccount(meta);
  try {
    const fetched = await fetchExnessCandles(client, {
      instrument: symbol,
      resolution: "5m",
      from: dayStart,
      to: Math.min(dayStart + DAY, now),
    });
    const closed = fetched.bars.filter((b) => b.time + M5 <= now);
    if (closed.length > 0 || (complete && !fetched.truncated)) {
      writeCachedCandles(
        "exness",
        symbol,
        "5m",
        closed,
        complete && !fetched.truncated ? dayStart : undefined,
      );
    }
    return fetched.bars.map(toLocationBar);
  } catch (err) {
    if (
      err instanceof ExnessApiError &&
      (err.code === 4000 || err.code === 3004 || err.code === 4004)
    ) {
      throw new UnsupportedInstrument(
        `Exness API 暂不提供 ${symbol} 在 ${dateLabel(dayStart)} 的 5 分钟 K 线`,
      );
    }
    throw err;
  }
}

const loadEligibleAccounts = (): Map<string, AccountMeta> => {
  const rows = db
    .select({
      id: accounts.id,
      broker: accounts.broker,
      credentialsEnc: accounts.credentialsEnc,
    })
    .from(accounts)
    .all();
  const map = new Map<string, AccountMeta>();
  for (const row of rows) {
    if (row.broker === "bybit") {
      map.set(row.id, { id: row.id, broker: "bybit", credentialsEnc: row.credentialsEnc });
    } else if (row.broker === "exness" && row.credentialsEnc) {
      map.set(row.id, { id: row.id, broker: "exness", credentialsEnc: row.credentialsEnc });
    }
  }
  return map;
};

export const eligibleForLocation = (
  row: TradeRow,
  accountMap = loadEligibleAccounts(),
): SupportedBroker | null => accountMap.get(row.accountId)?.broker ?? null;

export const readLocationContext = (tradeKey: string): LocationContext | null => {
  const row = db
    .select({ contextJson: tradeLocations.contextJson })
    .from(tradeLocations)
    .where(eq(tradeLocations.tradeKey, tradeKey))
    .get();
  if (!row) return null;
  try {
    return JSON.parse(row.contextJson) as LocationContext;
  } catch {
    return null;
  }
};

const firstFillOf = (row: TradeRow) => {
  const ids = JSON.parse(row.executionIdsJson || "[]") as string[];
  const fills = ids.length
    ? db
        .select()
        .from(executions)
        .where(inArray(executions.id, ids.slice(0, 200)))
        .all()
    : [];
  fills.sort((a, b) => a.executedAt.localeCompare(b.executedAt));
  const f = fills[0];
  return f
    ? { at: Date.parse(f.executedAt), price: f.price }
    : { at: Date.parse(row.openedAt), price: row.avgEntry };
};

const writeAutoTags = (row: TradeRow, auto: string[]) => {
  const own = (JSON.parse(row.tagsJson || "[]") as string[]).filter(
    (t) => !AUTO_LOCATION_TAG.test(t),
  );
  const next = [...own, ...auto].slice(0, 100);
  db.update(trades)
    .set({ tagsJson: JSON.stringify(next) })
    .where(eq(trades.key, row.key))
    .run();
};

export async function locateTrade(
  row: TradeRow,
  accountMap = loadEligibleAccounts(),
): Promise<LocationContext> {
  const meta = accountMap.get(row.accountId);
  if (!meta) {
    throw new Error("目前仅支持 Bybit 与 Exness（已连接 API）账户的交易");
  }
  const fill = firstFillOf(row);
  const dayStart = utcDayStart(fill.at);
  const computedAt = new Date().toISOString();
  const base: Omit<LocationContext, "levels" | "tags" | "notes"> = {
    v: LOCATION_ALGO_VERSION,
    key: row.key,
    provider: meta.broker,
    symbol: row.symbol,
    direction: row.direction as "long" | "short",
    entryAt: new Date(fill.at).toISOString(),
    entry: fill.price,
    computedAt,
    volumeBasis: meta.broker === "exness" ? "tick" : "traded",
  };

  let ctx: LocationContext;
  try {
    const fetchDay = (ds: number) =>
      meta.broker === "bybit"
        ? loadBybitDayBars(row.symbol, ds)
        : loadExnessDayBars(meta, row.symbol, ds);

    // Exness 外汇/黄金存在周末或节假日休市：最多往前回溯 5 个 UTC 自然日寻找上一个有效交易日
    const maxLookback = meta.broker === "exness" ? 5 : 1;
    const minPrevBars = meta.broker === "exness" ? 24 : 48;
    let prev: LocationBar[] = [];
    let prevDayStart = dayStart - DAY;
    for (let offset = 1; offset <= maxLookback; offset++) {
      const candidateStart = dayStart - offset * DAY;
      const bars = await fetchDay(candidateStart);
      if (bars.length >= minPrevBars) {
        prev = bars;
        prevDayStart = candidateStart;
        break;
      }
    }

    const day = await fetchDay(dayStart);
    const extraNotes: string[] = [];
    if (prevDayStart !== dayStart - DAY) {
      extraNotes.push(
        `前日为休市日，已自动采用上一有效交易日（${dateLabel(prevDayStart)} UTC）计算前日高低点与价值区`,
      );
    }
    if (meta.broker === "exness") {
      extraNotes.push("Exness 使用 Bid 买入价与 Tick 成交量计算 VWAP 与价值区，仅作结构参考");
    }

    const analyzed = analyzeEntryLocation(prev, day, fill.at, fill.price, base.direction, {
      minPrevBars,
      extraNotes,
    });
    ctx = {
      ...base,
      prevDayDate: prev.length >= minPrevBars ? dateLabel(prevDayStart) : null,
      ...analyzed,
    };
  } catch (error) {
    if (!(error instanceof UnsupportedInstrument)) throw error;
    ctx = { ...base, levels: null, tags: [sessionTagOf(fill.at)], notes: [error.message] };
  }

  db.transaction((tx) => {
    tx.insert(tradeLocations)
      .values({
        tradeKey: row.key,
        version: ctx.v,
        provider: ctx.provider,
        symbol: ctx.symbol,
        entryAt: ctx.entryAt,
        computedAt: ctx.computedAt,
        contextJson: JSON.stringify(ctx),
      })
      .onConflictDoUpdate({
        target: tradeLocations.tradeKey,
        set: {
          version: ctx.v,
          provider: ctx.provider,
          symbol: ctx.symbol,
          entryAt: ctx.entryAt,
          computedAt: ctx.computedAt,
          contextJson: JSON.stringify(ctx),
        },
      })
      .run();
  });
  writeAutoTags(row, ctx.tags);
  return ctx;
}

export const clearLocationContexts = (): void => {
  db.delete(tradeLocations).run();
};

export async function locatePending({ limit = 40, force = false } = {}) {
  const accountMap = loadEligibleAccounts();
  const ids = [...accountMap.keys()];
  if (ids.length === 0) return { done: 0, failed: 0, remaining: 0, errors: [] as string[] };

  // 有 Bybit 账户时自动开启一次 Bybit 公开行情源（之后用户若关闭不再干预）
  const hasBybit = [...accountMap.values()].some((a) => a.broker === "bybit");
  if (hasBybit && !getSetting("fbBybitMarketAuto")) {
    setSetting("fbBybitMarketAuto", "1");
    if (!getSetting("marketData:bybit:keyEnc")) setSetting("marketData:bybit:keyEnc", "enabled");
  }

  const rows = db.select().from(trades).where(inArray(trades.accountId, ids)).all();
  const saved = new Map(
    db
      .select({
        tradeKey: tradeLocations.tradeKey,
        version: tradeLocations.version,
        entryAt: tradeLocations.entryAt,
      })
      .from(tradeLocations)
      .all()
      .map((s) => [s.tradeKey, s] as const),
  );

  const pending = rows
    .filter((r) => {
      if (force) return true;
      const c = saved.get(r.key);
      return (
        !c ||
        c.version !== LOCATION_ALGO_VERSION ||
        Date.parse(c.entryAt) !== Date.parse(r.openedAt)
      );
    })
    .sort((a, b) => b.openedAt.localeCompare(a.openedAt));

  let done = 0;
  let failed = 0;
  let streak = 0;
  const errors = new Set<string>();

  for (const row of pending.slice(0, limit)) {
    try {
      await locateTrade(row, accountMap);
      done++;
      streak = 0;
    } catch (error) {
      failed++;
      errors.add(error instanceof Error ? error.message : String(error));
      if (++streak >= 3) break;
    }
  }
  return {
    done,
    failed,
    remaining: Math.max(0, pending.length - done),
    errors: [...errors].slice(0, 3),
  };
}

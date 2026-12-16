/**
 * Exness 品种目录、交易条件、接口限额与历史 K 线读取。
 *
 * 注意：
 * - Exness getCandleHistory 限频约 2 req/s，本模块按账户串行节流。
 * - Exness 返回的价格可能包含浮点尾差（如 1.0971700000000002），统一按 point_digits 四舍五入。
 */
import type { AssetClass } from "@fupanbook/core";
import { RESOLUTIONS, type MarketBar, type Resolution } from "@fupanbook/shared/market-data";
import { ExnessReadOnlyClient } from "./client";

export const EXNESS_TIMEFRAME: Record<Resolution, string> = {
  "1m": "M1",
  "5m": "M5",
  "15m": "M15",
  "1h": "H1",
  "1d": "D1",
};

export interface ExnessInstrumentCondition {
  instrument: string;
  description?: string;
  category?: string;
  base_currency?: string;
  quote_currency?: string;
  margin_currency?: string;
  point_digits?: number;
  calc_mode?: string;
  contract_size?: string | number | null;
}

export interface ExnessMethodLimits {
  maxCandles: number;
  dealsMaxLimit: number;
  dealsMaxTimeRangeDays: number;
  dealsMaxHistoryAgeDays: number;
}

const DEFAULT_LIMITS: ExnessMethodLimits = {
  maxCandles: 500,
  dealsMaxLimit: 200,
  dealsMaxTimeRangeDays: 30,
  dealsMaxHistoryAgeDays: 365,
};

const catalogCache = new Map<string, string[]>();
const conditionCache = new Map<string, ExnessInstrumentCondition>();
const limitsCache = new Map<string, ExnessMethodLimits>();
const nextCandleCall = new Map<string, number>();

export function clearExnessMarketCaches(): void {
  catalogCache.clear();
  conditionCache.clear();
  limitsCache.clear();
  nextCandleCall.clear();
}

export const toNumber = (value: unknown): number => {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
};

const parseDurationDays = (raw: unknown, fallback: number): number => {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw !== "string") return fallback;
  const s = raw.trim();
  const isoDays = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?$/i.exec(s);
  if (isoDays) {
    const y = Number(isoDays[1] ?? 0);
    const mo = Number(isoDays[2] ?? 0);
    const w = Number(isoDays[3] ?? 0);
    const d = Number(isoDays[4] ?? 0);
    const total = y * 365 + mo * 30 + w * 7 + d;
    if (total > 0) return total;
  }
  const simple = /^(\d+(?:\.\d+)?)\s*(d|day|days|h|hour|hours|m|min|w|week|weeks)$/i.exec(s);
  if (simple) {
    const val = Number(simple[1]);
    const unit = simple[2]!.toLowerCase();
    if (unit.startsWith("d")) return val;
    if (unit.startsWith("h")) return val / 24;
    if (unit.startsWith("w")) return val * 7;
  }
  return fallback;
};

export async function getExnessCatalog(
  client: ExnessReadOnlyClient,
  signal?: AbortSignal,
): Promise<string[]> {
  const hit = catalogCache.get(client.accountId);
  if (hit) return hit;
  const payload = await client.get<{ instruments?: unknown }>(
    client.accountPath("configuration", "instruments"),
    undefined,
    signal,
  );
  const names = Array.isArray(payload?.instruments)
    ? payload.instruments.map((v) => String(v ?? "").trim()).filter(Boolean)
    : [];
  catalogCache.set(client.accountId, names);
  return names;
}

export async function getExnessCondition(
  client: ExnessReadOnlyClient,
  instrument: string,
  signal?: AbortSignal,
): Promise<ExnessInstrumentCondition | null> {
  const key = `${client.accountId}:${instrument}`;
  const hit = conditionCache.get(key);
  if (hit) return hit;
  try {
    const payload = await client.get<ExnessInstrumentCondition>(
      client.accountPath("configuration", "instruments", instrument, "conditions"),
      undefined,
      signal,
    );
    if (payload && typeof payload === "object") {
      conditionCache.set(key, payload);
      return payload;
    }
  } catch {
    /* 股票/指数等部分手动成交品种可能不支持条件接口，优雅降级 */
  }
  return null;
}

export async function getExnessLimits(
  client: ExnessReadOnlyClient,
  signal?: AbortSignal,
): Promise<ExnessMethodLimits> {
  const hit = limitsCache.get(client.accountId);
  if (hit) return hit;
  const result: ExnessMethodLimits = { ...DEFAULT_LIMITS };
  try {
    const payload = await client.get<{
      limits?: { rest?: { methods?: unknown } };
    }>(client.accountPath("configuration", "limits"), undefined, signal);
    const methods = payload?.limits?.rest?.methods;
    const inspect = (opId: string, entry: Record<string, unknown>) => {
      const req = (entry.request ?? entry.limits ?? entry) as Record<string, unknown>;
      if (opId === "getCandleHistory") {
        const cap = Number(req.max_candles_per_request ?? req.max_candles);
        if (Number.isInteger(cap) && cap > 0) result.maxCandles = Math.min(cap, 1000);
      }
      if (opId === "getDealsHistory") {
        const lim = Number(req.max_limit);
        if (Number.isInteger(lim) && lim > 0) result.dealsMaxLimit = Math.min(lim, 1000);
        const range = parseDurationDays(req.max_time_range, result.dealsMaxTimeRangeDays);
        if (range >= 1) result.dealsMaxTimeRangeDays = Math.min(range, 90);
        const age = parseDurationDays(req.max_history_age, result.dealsMaxHistoryAgeDays);
        if (age >= 1) result.dealsMaxHistoryAgeDays = Math.min(age, 1095);
      }
    };
    if (Array.isArray(methods)) {
      for (const item of methods) {
        if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>;
          const opId = String(rec.api_operation_id ?? "");
          if (opId) inspect(opId, rec);
        }
      }
    } else if (methods && typeof methods === "object") {
      for (const [opId, item] of Object.entries(methods as Record<string, unknown>)) {
        if (item && typeof item === "object") inspect(opId, item as Record<string, unknown>);
      }
    }
  } catch {
    /* 限额接口失败时使用保守默认值 */
  }
  limitsCache.set(client.accountId, result);
  return result;
}

export const roundPrice = (value: number, digits: number | undefined): number => {
  if (typeof digits !== "number" || !Number.isInteger(digits) || digits < 0 || digits > 12) {
    return value;
  }
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

export const classifyExnessAsset = (
  symbol: string,
  condition?: ExnessInstrumentCondition | null,
): AssetClass => {
  const cat = (condition?.category ?? "").toLowerCase();
  const mode = (condition?.calc_mode ?? "").toLowerCase();
  const upper = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (
    cat.includes("crypto") ||
    /^(BTC|ETH|SOL|XRP|BNB|DOGE|LTC|ADA|AVAX|DOT|LINK|MATIC|TON|SUI)(USD|USDT|EUR|JPY)/.test(upper)
  ) {
    return "crypto";
  }
  if (cat.includes("stock") || cat.includes("equit")) return "equity";
  if (
    cat.includes("metal") ||
    cat.includes("energ") ||
    cat.includes("indic") ||
    cat.includes("index") ||
    /^(XAU|XAG|XPT|XPD|USOIL|UKOIL|USTEC|US30|US500|DE30|DE40|UK100|JP225|HK50|NAS100|SPX500)/.test(
      upper,
    )
  ) {
    return "cfd";
  }
  if (mode.startsWith("forex") || cat.includes("forex") || /^[A-Z]{6}[MC]?$/.test(upper)) {
    return "forex";
  }
  return "cfd";
};

const normalizeSym = (s: string) => s.trim().toUpperCase().replace(/[/_-]/g, "");
const stripSuffix = (s: string) => s.replace(/(?:[MCZ]|RAW|PRO)$/i, "");

export async function resolveExnessInstrument(
  client: ExnessReadOnlyClient,
  symbol: string,
  signal?: AbortSignal,
): Promise<string> {
  const trimmed = symbol.trim();
  if (!trimmed) throw new Error("请提供 Exness 品种代码");
  const catalog = await getExnessCatalog(client, signal);
  if (catalog.length === 0) return trimmed;
  if (catalog.includes(trimmed)) return trimmed;
  const wanted = normalizeSym(trimmed);
  const exact = catalog.find((n) => normalizeSym(n) === wanted);
  if (exact) return exact;
  const baseWanted = stripSuffix(wanted);
  const variants = catalog.filter((n) => stripSuffix(normalizeSym(n)) === baseWanted);
  if (variants.length === 1) return variants[0]!;
  // 目录里找不到时保留原名（例如部分股票/指数），由服务端返回明确错误
  return trimmed;
}

const throttleCandle = async (accountId: string, minIntervalMs: number, signal?: AbortSignal) => {
  if (minIntervalMs <= 0) return;
  const now = Date.now();
  const target = nextCandleCall.get(accountId) ?? 0;
  const wait = target - now;
  nextCandleCall.set(accountId, Math.max(now, target) + minIntervalMs);
  if (wait > 0) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, wait);
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason ?? new Error("Aborted"));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
};

interface RawCandle {
  time?: string;
  open?: number | string;
  high?: number | string;
  low?: number | string;
  close?: number | string;
  bid?: {
    open?: number | string;
    high?: number | string;
    low?: number | string;
    close?: number | string;
  };
  volume?: number | string;
}

const parseCandle = (raw: RawCandle, digits: number | undefined): MarketBar | null => {
  const time = typeof raw.time === "string" ? Date.parse(raw.time) : NaN;
  const src = raw.bid ?? raw;
  const open = toNumber(src.open);
  const high = toNumber(src.high);
  const low = toNumber(src.low);
  const close = toNumber(src.close);
  const volume = toNumber(raw.volume);
  if (!Number.isFinite(time) || ![open, high, low, close].every(Number.isFinite)) return null;
  const o = roundPrice(open, digits);
  const h = roundPrice(high, digits);
  const l = roundPrice(low, digits);
  const c = roundPrice(close, digits);
  const safeHigh = Math.max(h, o, c, l);
  const safeLow = Math.min(l, o, c, h);
  return {
    time: Math.trunc(time),
    open: o,
    high: safeHigh,
    low: safeLow,
    close: c,
    volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
  };
};

export interface FetchExnessCandlesOptions {
  instrument: string;
  resolution: Resolution;
  from: number;
  to: number;
  signal?: AbortSignal;
  /** 默认 550ms，安全低于 2 req/s 限额；测试可设为 0 */
  minIntervalMs?: number;
  maxPages?: number;
  maxBars?: number;
}

export async function fetchExnessCandles(
  client: ExnessReadOnlyClient,
  options: FetchExnessCandlesOptions,
): Promise<{
  bars: MarketBar[];
  truncated: boolean;
  condition: ExnessInstrumentCondition | null;
  resolvedSymbol: string;
}> {
  const step = RESOLUTIONS[options.resolution];
  const timeframe = EXNESS_TIMEFRAME[options.resolution];
  const resolvedSymbol = await resolveExnessInstrument(client, options.instrument, options.signal);
  const [condition, limits] = await Promise.all([
    getExnessCondition(client, resolvedSymbol, options.signal),
    getExnessLimits(client, options.signal),
  ]);
  const digits = condition?.point_digits;
  const pageCap = Math.max(10, limits.maxCandles);
  const minIntervalMs = options.minIntervalMs ?? 550;
  const maxPages = options.maxPages ?? 60;
  const maxBars = options.maxBars ?? 20_000;

  let cursor = Math.floor(options.from / step) * step;
  const end = Math.ceil(Math.min(options.to, Date.now()) / step) * step;
  const unique = new Map<number, MarketBar>();
  let pages = 0;

  while (cursor < end && pages < maxPages && unique.size < maxBars) {
    pages++;
    const windowEnd = Math.min(end, cursor + pageCap * step);
    const expectedCount = Math.min(pageCap, Math.max(1, Math.ceil((windowEnd - cursor) / step)));
    await throttleCandle(client.accountId, minIntervalMs, options.signal);
    const payload = await client.get<{ candles?: RawCandle[] }>(
      client.accountPath("market-data", "candles"),
      {
        instrument: resolvedSymbol,
        timeframe,
        from: new Date(cursor).toISOString(),
        to: new Date(windowEnd).toISOString(),
        count: expectedCount,
        price_type: "bid",
      },
      options.signal,
    );
    const list = Array.isArray(payload?.candles) ? payload.candles : [];
    for (const item of list) {
      const bar = parseCandle(item, digits);
      if (bar && bar.time >= cursor && bar.time < windowEnd) {
        unique.set(bar.time, bar);
      }
    }
    cursor = windowEnd;
  }

  const bars = [...unique.values()].sort((a, b) => a.time - b.time);
  return {
    bars: bars.slice(0, maxBars),
    truncated: cursor < end || bars.length > maxBars,
    condition,
    resolvedSymbol,
  };
}

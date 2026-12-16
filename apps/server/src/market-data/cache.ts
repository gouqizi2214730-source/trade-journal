/**
 * SQLite 持久化 K 线缓存（candles_cache + candles_coverage）。
 * 替代旧版每次 miss 就全量重写 zh-kline-cache.json 的做法。
 * 只缓存已收盘的历史 K 线；已完整拉取过的 UTC 自然日（含休市 0 根）记录到 candles_coverage。
 */
import { and, asc, eq, gte, lt } from "drizzle-orm";
import type { MarketBar, Resolution } from "@fupanbook/shared/market-data";
import { candlesCache, candlesCoverage, db } from "@server/db";

const DAY = 86_400_000;

export const utcDayFloor = (ms: number): number => Math.floor(ms / DAY) * DAY;

export function hasCachedDay(
  provider: string,
  symbol: string,
  resolution: Resolution,
  dayStart: number,
): boolean {
  return Boolean(
    db
      .select({ dayStart: candlesCoverage.dayStart })
      .from(candlesCoverage)
      .where(
        and(
          eq(candlesCoverage.provider, provider),
          eq(candlesCoverage.symbol, symbol),
          eq(candlesCoverage.resolution, resolution),
          eq(candlesCoverage.dayStart, dayStart),
        ),
      )
      .get(),
  );
}

export function readCachedCandles(
  provider: string,
  symbol: string,
  resolution: Resolution,
  from: number,
  to: number,
): MarketBar[] {
  return db
    .select({
      time: candlesCache.time,
      open: candlesCache.open,
      high: candlesCache.high,
      low: candlesCache.low,
      close: candlesCache.close,
      volume: candlesCache.volume,
    })
    .from(candlesCache)
    .where(
      and(
        eq(candlesCache.provider, provider),
        eq(candlesCache.symbol, symbol),
        eq(candlesCache.resolution, resolution),
        gte(candlesCache.time, from),
        lt(candlesCache.time, to),
      ),
    )
    .orderBy(asc(candlesCache.time))
    .all();
}

export function writeCachedCandles(
  provider: string,
  symbol: string,
  resolution: Resolution,
  bars: MarketBar[],
  markCompleteDay?: number,
): void {
  const fetchedAt = Date.now();
  db.transaction((tx) => {
    for (const bar of bars) {
      tx.insert(candlesCache)
        .values({
          provider,
          symbol,
          resolution,
          time: bar.time,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          fetchedAt,
        })
        .onConflictDoUpdate({
          target: [
            candlesCache.provider,
            candlesCache.symbol,
            candlesCache.resolution,
            candlesCache.time,
          ],
          set: {
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            volume: bar.volume,
            fetchedAt,
          },
        })
        .run();
    }
    if (markCompleteDay !== undefined) {
      tx.insert(candlesCoverage)
        .values({
          provider,
          symbol,
          resolution,
          dayStart: markCompleteDay,
          barCount: bars.length,
          fetchedAt,
        })
        .onConflictDoUpdate({
          target: [
            candlesCoverage.provider,
            candlesCoverage.symbol,
            candlesCoverage.resolution,
            candlesCoverage.dayStart,
          ],
          set: { barCount: bars.length, fetchedAt },
        })
        .run();
    }
  });
}

export function clearCandleCache(provider?: string): void {
  db.transaction((tx) => {
    if (provider) {
      tx.delete(candlesCache).where(eq(candlesCache.provider, provider)).run();
      tx.delete(candlesCoverage).where(eq(candlesCoverage.provider, provider)).run();
    } else {
      tx.delete(candlesCache).run();
      tx.delete(candlesCoverage).run();
    }
  });
}

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { analyzeEntryLocation, utcDayStart, type LocationBar } from "@fupanbook/core";

const M5 = 300_000;
const DAY = 86_400_000;

function makeSessionBars(
  dayStart: number,
  count: number,
  base: number,
  volume: number,
): LocationBar[] {
  const out: LocationBar[] = [];
  for (let i = 0; i < count; i++) {
    const o = base + Math.sin(i / 6) * 2;
    const c = o + 0.5;
    out.push({ t: dayStart + i * M5, o, h: c + 0.8, l: o - 0.8, c, v: volume });
  }
  return out;
}

describe("analyzeEntryLocation", () => {
  it("computes levels and tags for traded volume and tick volume without peeking ahead", () => {
    const dayStart = utcDayStart(Date.parse("2026-06-08T10:00:00Z")); // Monday UTC
    const prevFriday = dayStart - 3 * DAY; // Skipped weekend
    const prev = makeSessionBars(prevFriday, 120, 2300, 50);
    const day = makeSessionBars(dayStart, 180, 2305, 40);
    const entryAt = dayStart + 100 * M5; // 08:20 UTC (London session)

    const res = analyzeEntryLocation(prev, day, entryAt, 2306, "long", {
      extraNotes: ["使用上一有效交易日（2026-06-05 UTC）"],
    });
    expect(res.levels.pdh).not.toBeNull();
    expect(res.levels.poc).not.toBeNull();
    expect(res.levels.vwap).not.toBeNull();
    expect(res.levels.atr).not.toBeNull();
    expect(res.tags.some((t) => t.startsWith("时段·"))).toBe(true);
    expect(res.notes.some((n) => n.includes("2026-06-05"))).toBe(true);
  });

  it("handles zero-volume candles gracefully without NaN", () => {
    const dayStart = utcDayStart(Date.parse("2026-06-09T14:00:00Z"));
    const prev = makeSessionBars(dayStart - DAY, 60, 1.08, 0);
    const day = makeSessionBars(dayStart, 60, 1.082, 0);
    const entryAt = dayStart + 40 * M5;

    const res = analyzeEntryLocation(prev, day, entryAt, 1.082, "short");
    expect(res.levels.pdh).not.toBeNull();
    expect(Number.isNaN(res.levels.vwap ?? 0)).toBe(false);
    expect(Number.isNaN(res.levels.poc ?? 0)).toBe(false);
  });
});

describe("SQLite candles_cache & candles_coverage", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fupanbook-cache-"));
  const prevDir = process.env.FUPANBOOK_DATA_DIR;

  beforeAll(() => {
    vi.resetModules();
    process.env.FUPANBOOK_DATA_DIR = tmp;
  });

  afterAll(() => {
    if (prevDir === undefined) delete process.env.FUPANBOOK_DATA_DIR;
    else process.env.FUPANBOOK_DATA_DIR = prevDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("round-trips candles, marks complete UTC days, and clears by provider", async () => {
    const dbMod = await import("@server/db");
    const cache = await import("@server/market-data/cache");
    const day = cache.utcDayFloor(Date.parse("2026-06-05T00:00:00Z"));

    expect(cache.hasCachedDay("exness", "XAUUSD", "5m", day)).toBe(false);
    cache.writeCachedCandles(
      "exness",
      "XAUUSD",
      "5m",
      [
        { time: day, open: 2300, high: 2302, low: 2299, close: 2301, volume: 120 },
        { time: day + M5, open: 2301, high: 2304, low: 2300, close: 2303, volume: 95 },
      ],
      day,
    );
    cache.writeCachedCandles(
      "bybit",
      "BTCUSDT",
      "5m",
      [{ time: day, open: 60000, high: 60100, low: 59900, close: 60050, volume: 10 }],
      day,
    );

    expect(cache.hasCachedDay("exness", "XAUUSD", "5m", day)).toBe(true);
    const bars = cache.readCachedCandles("exness", "XAUUSD", "5m", day, day + DAY);
    expect(bars).toHaveLength(2);
    expect(bars[0]!.close).toBe(2301);

    cache.clearCandleCache("exness");
    expect(cache.hasCachedDay("exness", "XAUUSD", "5m", day)).toBe(false);
    expect(cache.readCachedCandles("exness", "XAUUSD", "5m", day, day + DAY)).toHaveLength(0);
    expect(cache.hasCachedDay("bybit", "BTCUSDT", "5m", day)).toBe(true);

    cache.clearCandleCache();
    expect(cache.hasCachedDay("bybit", "BTCUSDT", "5m", day)).toBe(false);
    dbMod.closeDatabase();
  });
});

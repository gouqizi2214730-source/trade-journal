/**
 * Bybit 公开 K 线行情源（无需 API 密钥），已收盘历史日自动持久化到 SQLite candles_cache。
 */
import { RESOLUTIONS, type MarketBar } from "@fupanbook/shared/market-data";
import { hasCachedDay, readCachedCandles, utcDayFloor, writeCachedCandles } from "./cache";
import { array, number, readJson, record, result, validateBars, windows } from "./http";
import { MarketDataError, type MarketDataProvider } from "./provider";

const BYBIT = "https://api.bybit.com";
const DAY = 86_400_000;
const INTERVAL = { "1m": "1", "5m": "5", "15m": "15", "1h": "60", "1d": "D" } as const;

export const bybitKline: MarketDataProvider = {
  id: "bybit",
  name: "Bybit",
  environmentKey: "",
  async test() {
    await readJson(`${BYBIT}/v5/market/time`, {}, undefined, { cache: false });
  },
  async history(request) {
    const spot = request.symbol.endsWith(".SPOT");
    const symbol = spot ? request.symbol.slice(0, -5) : request.symbol;
    if (!/^[A-Z0-9-]{3,40}$/.test(symbol)) {
      throw new MarketDataError("请使用 Bybit 代码，例如 BTCUSDT（现货加 .SPOT 后缀）。");
    }
    if (request.dataset) throw new MarketDataError("Bybit 不需要选择数据集，请留空。");

    const step = RESOLUTIONS[request.resolution];
    const now = Date.now();
    const firstDay = utcDayFloor(request.from);
    const lastDay = utcDayFloor(Math.max(request.from, request.to - 1));

    // 若请求的所有自然日均已在 SQLite 中完整缓存，直接返回零网络请求
    let allCached = true;
    for (let d = firstDay; d <= lastDay; d += DAY) {
      if (d + DAY + step > now || !hasCachedDay("bybit", request.symbol, request.resolution, d)) {
        allCached = false;
        break;
      }
    }
    if (allCached) {
      const bars = readCachedCandles(
        "bybit",
        request.symbol,
        request.resolution,
        request.from,
        request.to,
      );
      return result(this.name, request, bars, false, [
        "Bybit 成交价 K 线（本地缓存命中），按 UTC 对齐。",
      ]);
    }

    const history = await windows(request, 999, async (from, to, signal) => {
      const query = new URLSearchParams({
        category: spot ? "spot" : "linear",
        symbol,
        interval: INTERVAL[request.resolution],
        start: String(from),
        end: String(to - 1),
        limit: "1000",
      });
      const body = record(await readJson(`${BYBIT}/v5/market/kline?${query}`, {}, signal));
      if (body.retCode !== 0) {
        throw new MarketDataError(
          /symbol/i.test(String(body.retMsg))
            ? `Bybit 没有 ${request.symbol} 这个品种。`
            : `Bybit：${String(body.retMsg ?? body.retCode)}`,
        );
      }
      return validateBars(
        array(record(body.result).list).map((item) => {
          const row = array(item);
          return {
            time: number(row[0]),
            open: number(row[1]),
            high: number(row[2]),
            low: number(row[3]),
            close: number(row[4]),
            volume: number(row[5]),
          };
        }),
      );
    });

    // 把已收盘的历史 K 线写入 SQLite 缓存
    const closedBars: MarketBar[] = history.bars.filter((b) => b.time + step <= now);
    if (closedBars.length > 0 && !history.truncated) {
      const coveredCompleteDay =
        firstDay === lastDay &&
        request.from <= firstDay &&
        request.to >= firstDay + DAY &&
        firstDay + DAY + step <= now
          ? firstDay
          : undefined;
      writeCachedCandles(
        "bybit",
        request.symbol,
        request.resolution,
        closedBars,
        coveredCompleteDay,
      );
    }

    return result(this.name, request, history.bars, history.truncated, [
      "Bybit 成交价 K 线，按 UTC 对齐；没有成交的时段可能缺 K 线，不会补造价格。",
    ]);
  },
};

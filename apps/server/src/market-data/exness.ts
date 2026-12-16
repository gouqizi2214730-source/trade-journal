/**
 * Exness 官方 Trader API 历史 K 线行情源（卖/买价中的 Bid 价格，与 Exness Terminal / MT 图表一致）。
 *
 * 凭据支持：
 * 1. 自动复用已连接的 Exness 券商账户凭据（无需在设置页重复粘贴 Ed25519 私钥）
 * 2. 在「设置 → 行情数据」单独保存的 Exness 凭据（或环境变量 EXNESS_API_KEY / EXNESS_PRIVATE_KEY / EXNESS_ACCOUNT_ID）
 *
 * 已收盘历史 K 线持久化写入 SQLite candles_cache，减少对 getCandleHistory（~2 req/s）的重复请求。
 */
import { RESOLUTIONS, type MarketBar } from "@fupanbook/shared/market-data";
import {
  EXNESS_DEFAULT_GATEWAY,
  ExnessApiError,
  ExnessConfigError,
  ExnessKeyError,
  ExnessReadOnlyClient,
  fetchExnessCandles,
} from "@server/brokers";
import { hasCachedDay, readCachedCandles, utcDayFloor, writeCachedCandles } from "./cache";
import { credentials, result, validateBars } from "./http";
import { MarketDataError, type MarketDataProvider } from "./provider";

const DAY = 86_400_000;

const buildClient = (rawKey: string): ExnessReadOnlyClient => {
  const cfg = credentials(rawKey);
  try {
    return new ExnessReadOnlyClient({
      accountId: cfg.accountId ?? "",
      apiKey: cfg.apiKey ?? "",
      privateKey: cfg.privateKey ?? "",
      gatewayUrl: cfg.gatewayUrl?.trim() || EXNESS_DEFAULT_GATEWAY,
    });
  } catch (err) {
    if (err instanceof ExnessConfigError || err instanceof ExnessKeyError) {
      throw new MarketDataError(err.message);
    }
    throw err;
  }
};

export const exnessKline: MarketDataProvider = {
  id: "exness",
  name: "Exness",
  environmentKey: "EXNESS_API_KEY",

  async test(key) {
    const client = buildClient(key);
    try {
      await client.get(client.accountPath("configuration", "account"));
    } catch (err) {
      if (
        err instanceof ExnessApiError ||
        err instanceof ExnessConfigError ||
        err instanceof ExnessKeyError
      ) {
        throw new MarketDataError(err.message);
      }
      throw new MarketDataError("Exness 行情连接测试失败，请检查密钥与网络。");
    }
  },

  async history(request, key) {
    const symbol = request.symbol.trim();
    if (!/^[A-Za-z0-9._/-]{2,40}$/.test(symbol)) {
      throw new MarketDataError("请输入有效的 Exness 品种代码，例如 XAUUSD、EURUSD、BTCUSD。");
    }
    if (request.dataset) throw new MarketDataError("Exness 不需要选择数据集，请留空。");

    const step = RESOLUTIONS[request.resolution];
    const now = Date.now();
    const firstDay = utcDayFloor(request.from);
    const lastDay = utcDayFloor(Math.max(request.from, request.to - 1));

    let allCached = true;
    for (let d = firstDay; d <= lastDay; d += DAY) {
      if (d + DAY + step > now || !hasCachedDay("exness", symbol, request.resolution, d)) {
        allCached = false;
        break;
      }
    }
    if (allCached) {
      const bars = readCachedCandles(
        "exness",
        symbol,
        request.resolution,
        request.from,
        request.to,
      );
      return result(this.name, request, bars, false, [
        "Exness Bid 买入价 K 线（本地缓存命中），成交量为 Tick 计数；不含点差与汇率换算。",
      ]);
    }

    const client = buildClient(key);
    try {
      const fetched = await fetchExnessCandles(client, {
        instrument: symbol,
        resolution: request.resolution,
        from: request.from,
        to: request.to,
        signal: request.signal,
      });
      const valid = validateBars(fetched.bars);
      const closedBars: MarketBar[] = valid.filter((b) => b.time + step <= now);
      if (closedBars.length > 0 || !fetched.truncated) {
        const coveredCompleteDay =
          firstDay === lastDay &&
          request.from <= firstDay &&
          request.to >= firstDay + DAY &&
          firstDay + DAY + step <= now &&
          !fetched.truncated
            ? firstDay
            : undefined;
        if (closedBars.length > 0 || coveredCompleteDay !== undefined) {
          writeCachedCandles("exness", symbol, request.resolution, closedBars, coveredCompleteDay);
        }
      }
      const quoteCurrency = fetched.condition?.quote_currency?.toUpperCase() || undefined;
      return result(
        this.name,
        request,
        valid,
        fetched.truncated,
        [
          "Exness Bid 买入价 K 线（按 UTC 对齐，成交量为 Tick 计数，价格已按品种精度取整）。不含点差与交叉盘汇率换算。",
        ],
        quoteCurrency,
      );
    } catch (err) {
      if (err instanceof MarketDataError) throw err;
      if (err instanceof ExnessApiError) {
        if (err.code === 4000) {
          throw new MarketDataError(
            `Exness API 当前账户不支持查询 ${symbol} 的 K 线（股票与指数品种暂不支持直接行情接口）。`,
          );
        }
        throw new MarketDataError(err.message);
      }
      if (err instanceof ExnessConfigError || err instanceof ExnessKeyError) {
        throw new MarketDataError(err.message);
      }
      throw new MarketDataError("拉取 Exness 历史 K 线失败，请稍后重试。");
    }
  },
};

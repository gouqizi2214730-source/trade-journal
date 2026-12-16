/**
 * Bybit 券商适配器（只读）。
 *
 * 余额与持仓复用 @luxalgo/broker-sdk，成交记录通过 Bybit V5 `/v5/execution/list`
 * 补拉 USDT/USDC 永续与现货（现货代码加 `.SPOT` 后缀与同名永续隔离）。
 */
import { createHmac } from "node:crypto";
import { connect as sdkConnect, type BrokerInfo } from "@luxalgo/broker-sdk";
import type {
  BrokerAdapter,
  BrokerCredentials,
  BrokerFill,
  BrokerSnapshot,
  BrokerSyncContext,
  BrokerTestResult,
} from "./types";

const BYBIT_API = "https://api.bybit.com";
const BYBIT_RECV = "20000";
const BYBIT_TRADE_TYPES = new Set(["Trade", "AdlTrade", "BustTrade", "BlockTrade"]);
const QUOTES = ["USDT", "USDC", "USDE", "USD1", "FDUSD", "DAI", "BTC", "ETH", "EUR", "BRL", "TRY"];
const DAY = 86_400_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : NaN;
};

const startFrom = (since: string | null | undefined, maxBackDays: number): number => {
  const floor = Date.now() - maxBackDays * DAY;
  const t = since ? Date.parse(since) : NaN;
  return Number.isFinite(t) ? Math.max(floor, t - 3 * DAY) : floor;
};

const bybitGet = async (creds: BrokerCredentials, path: string, params: Record<string, string>) => {
  const query = new URLSearchParams(params).toString();
  for (let attempt = 0; ; attempt++) {
    const timestamp = Date.now().toString();
    const sign = createHmac("sha256", creds.apiSecret ?? "")
      .update(timestamp + (creds.apiKey ?? "") + BYBIT_RECV + query)
      .digest("hex");
    const res = await fetch(`${BYBIT_API}${path}${query ? `?${query}` : ""}`, {
      headers: {
        "X-BAPI-API-KEY": creds.apiKey ?? "",
        "X-BAPI-TIMESTAMP": timestamp,
        "X-BAPI-RECV-WINDOW": BYBIT_RECV,
        "X-BAPI-SIGN": sign,
      },
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => null)) as {
      retCode?: number;
      retMsg?: string;
      result?: { list?: Record<string, string>[]; nextPageCursor?: string };
    } | null;
    if ((res.status === 429 || body?.retCode === 10006) && attempt < 5) {
      await sleep(1000 * (attempt + 1));
      continue;
    }
    if (!res.ok || !body) throw new Error(`Bybit 成交接口请求失败（HTTP ${res.status}）`);
    return body;
  }
};

const bybitSpotFee = (
  symbol: string,
  fee: number,
  feeCurrency: string | undefined,
  price: number,
) => {
  if (!feeCurrency) return fee;
  const quote = QUOTES.find((q) => symbol.endsWith(q));
  const base = quote ? symbol.slice(0, -quote.length) : "";
  return base && feeCurrency === base ? fee * price : fee;
};

export async function fetchBybitTrades(
  creds: BrokerCredentials,
  since?: string | null,
): Promise<BrokerFill[]> {
  const trades: BrokerFill[] = [];
  const now = Date.now();
  const begin = startFrom(since, 730);
  const failures: string[] = [];
  let succeeded = 0;

  for (const category of ["linear", "spot"] as const) {
    try {
      for (let end = now; end > begin; end -= 7 * DAY) {
        const start = Math.max(begin, end - 7 * DAY + 1);
        let cursor = "";
        for (let page = 0; page < 200; page++) {
          const params: Record<string, string> = {
            category,
            startTime: String(start),
            endTime: String(end),
            limit: "100",
          };
          if (cursor) params.cursor = cursor;
          const body = await bybitGet(creds, "/v5/execution/list", params);
          if (body.retCode !== 0) {
            if (/time|range|exceed|older/i.test(body.retMsg ?? "")) break;
            throw new Error(`Bybit 接口返回错误：${body.retMsg ?? body.retCode}`);
          }
          for (const e of body.result?.list ?? []) {
            if (e.execType && !BYBIT_TRADE_TYPES.has(e.execType)) continue;
            const quantity = num(e.execQty);
            const price = num(e.execPrice);
            const time = Number.parseInt(e.execTime ?? "", 10);
            if (!(quantity > 0) || !Number.isFinite(price) || !Number.isFinite(time)) continue;
            const rawFee = num(e.execFee);
            const fee = Number.isFinite(rawFee)
              ? category === "spot"
                ? bybitSpotFee(e.symbol ?? "", rawFee, e.feeCurrency, price)
                : rawFee
              : 0;
            trades.push({
              symbol: category === "spot" ? `${e.symbol}.SPOT` : e.symbol!,
              side: e.side === "Sell" ? "sell" : "buy",
              quantity,
              price,
              fee,
              commission: fee,
              preserveFee: true,
              assetClass: "crypto",
              executedAt: new Date(time).toISOString(),
              ...(e.execId ? { externalId: e.execId } : {}),
            });
          }
          cursor = body.result?.nextPageCursor ?? "";
          if (!cursor) break;
          await sleep(120);
        }
        await sleep(120);
      }
      succeeded++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[brokers/bybit] ${category} 成交同步失败：${message}`);
      failures.push(`${category === "linear" ? "合约" : "现货"}：${message}`);
    }
  }

  if (succeeded === 0 && failures.length > 0) {
    throw new Error(
      `Bybit 成交同步失败（${failures.join("；")}）。请确认 API Key 勾选了合约和现货的「只读」订单/持仓权限。`,
    );
  }
  return trades;
}

const BYBIT_SETUP =
  "在 Bybit「API 管理」新建系统生成的 API Key，权限只勾「只读」（读取合约、现货订单与持仓）。复盘本会同步余额以及最近 2 年的 USDT/USDC 永续和现货成交（首次同步需几十秒）；现货代码带 .SPOT 后缀以与同名永续区分，并支持自动标注入场位置。";

export function createBybitAdapter(sdkInfo: BrokerInfo): BrokerAdapter {
  return {
    descriptor: {
      id: "bybit",
      displayName: "Bybit（合约 / 现货）",
      priority: 2,
      authMode: "credentials",
      supportsBars: true,
      supportsLocation: true,
      credentials: sdkInfo.credentials.map((c) => ({
        key: c.key,
        label: c.key === "apiKey" ? "API Key" : c.key === "apiSecret" ? "API Secret" : c.label,
        secret: Boolean(c.secret),
      })),
      readOnlySetup: BYBIT_SETUP,
    },
    async testConnection(credentials: BrokerCredentials): Promise<BrokerTestResult> {
      const body = await bybitGet(credentials, "/v5/user/query-api", {});
      if (body.retCode !== 0) {
        throw new Error(`Bybit 鉴权失败：${body.retMsg ?? body.retCode}`);
      }
      return { ok: true, detail: "Bybit API Key 验证通过" };
    },
    async fetchSnapshot(ctx: BrokerSyncContext): Promise<BrokerSnapshot> {
      const base = sdkConnect({
        broker: "bybit",
        credentials: ctx.credentials,
      } as Parameters<typeof sdkConnect>[0]);
      const snapshot = (await base.fetchSnapshot()) as unknown as BrokerSnapshot;
      const trades = await fetchBybitTrades(ctx.credentials, ctx.since);
      const [first, ...rest] = snapshot.accounts;
      return {
        ...snapshot,
        broker: "bybit",
        accounts: first ? [{ ...first, trades: [...first.trades, ...trades] }, ...rest] : [],
      };
    },
  };
}

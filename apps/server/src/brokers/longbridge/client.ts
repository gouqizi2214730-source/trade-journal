/**
 * 长桥（Longbridge / LongPort）OpenAPI 券商适配器（只读）。
 * 支持 OAuth 2.0 授权（推荐）与旧版 App Key 签名兼容。
 */
import { createHash, createHmac } from "node:crypto";
import type {
  BrokerAdapter,
  BrokerCredentials,
  BrokerDescriptor,
  BrokerFill,
  BrokerSnapshot,
  BrokerSyncContext,
  BrokerTestResult,
} from "../types";
import { getLongbridgeToken, type LbToken } from "./oauth";

const LONGBRIDGE_HOSTS = [
  "https://openapi.longbridge.com",
  "https://openapi.longbridge.cn",
  "https://openapi.longportapp.com",
];
const DAY = 86_400_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const sha1 = (s: string) => createHash("sha1").update(s, "utf8").digest("hex");
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : NaN;
};

const legacyHeaders = (creds: BrokerCredentials, method: string, path: string, query: string) => {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signedValues = `authorization:${creds.accessToken}\nx-api-key:${creds.appKey}\nx-timestamp:${timestamp}\n`;
  const signedHeaders = "authorization;x-api-key;x-timestamp";
  const canonical = `${method}|${path}|${query}|${signedValues}|${signedHeaders}|`;
  const toSign = `HMAC-SHA256|${sha1(canonical)}`;
  const signature = createHmac("sha256", creds.appSecret ?? "")
    .update(toSign, "utf8")
    .digest("hex");
  const region = [creds.appKey, creds.appSecret, creds.accessToken].some((c) =>
    c?.startsWith("us_"),
  )
    ? "us"
    : "ap";
  return {
    "X-Api-Key": creds.appKey ?? "",
    Authorization: creds.accessToken ?? "",
    "X-Timestamp": timestamp,
    "X-Api-Signature": `HMAC-SHA256 SignedHeaders=${signedHeaders}, Signature=${signature}`,
    "x-dc-region": region,
    "Content-Type": "application/json; charset=utf-8",
  };
};

const oauthHeaders = (token: LbToken) => ({
  "X-Api-Key": token.clientId,
  Authorization: `Bearer ${token.accessToken}`,
  "X-Timestamp": Math.floor(Date.now() / 1000).toString(),
  "x-dc-region": token.accessToken.startsWith("us_") ? "us" : "ap",
  "Content-Type": "application/json; charset=utf-8",
});

let cachedHost: string | null = null;

const oauthRefOf = (creds: BrokerCredentials) => creds.oauthRef || creds.zhOAuth || "";

async function longbridgeGet<T>(
  creds: BrokerCredentials,
  path: string,
  params: Record<string, string> = {},
): Promise<T> {
  const query = new URLSearchParams(params).toString();
  const ref = oauthRefOf(creds);
  let token = ref ? await getLongbridgeToken(ref) : null;
  const hosts = token ? [token.base] : cachedHost ? [cachedHost] : LONGBRIDGE_HOSTS;
  let lastError: unknown = null;
  let refreshed = false;

  for (const host of hosts) {
    for (let attempt = 0; attempt < 4; attempt++) {
      let res: Response;
      try {
        res = await fetch(`${host}${path}${query ? `?${query}` : ""}`, {
          headers: token ? oauthHeaders(token) : legacyHeaders(creds, "GET", path, query),
          signal: AbortSignal.timeout(20_000),
        });
      } catch (error) {
        lastError = error;
        break;
      }
      const body = (await res.json().catch(() => null)) as {
        code?: number;
        message?: string;
        data?: T;
      } | null;
      if (res.status === 429 && attempt < 3) {
        await sleep(1500 * (attempt + 1));
        continue;
      }
      if (!token) cachedHost = host;
      if (token && res.status === 401 && !refreshed) {
        token = await getLongbridgeToken(ref, true);
        refreshed = true;
        continue;
      }
      if (token && (res.status === 403 || body?.code === 403308)) {
        throw new Error(
          "长桥授权缺少权限：请在「账户」页点「重新授权」，并勾选「账户资产/持仓」与「订单/成交查询」",
        );
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(
          token
            ? "长桥授权已失效，请在「账户」页点「重新授权」"
            : "长桥认证失败：旧的 App Key 方式已不推荐，请在「账户」页点「重新授权」",
        );
      }
      if (!res.ok || !body || body.code !== 0) {
        throw new Error(`长桥接口返回错误：${body?.message ?? `HTTP ${res.status}`}`);
      }
      return body.data as T;
    }
  }
  throw new Error(
    `无法连接长桥 OpenAPI：${lastError instanceof Error ? lastError.message : "网络错误"}`,
  );
}

interface LbExecution {
  trade_id: string;
  symbol: string;
  trade_done_at: string;
  quantity: string;
  price: string;
  side: string;
}

const parseMarkets = (creds: BrokerCredentials): Set<string> | null => {
  const raw = (creds.markets ?? "").trim();
  if (raw.toUpperCase() === "ALL" || raw === "全部") return null;
  const list = (raw || "US")
    .split(/[\s,，;；]+/)
    .map((m) => m.trim().toUpperCase())
    .filter(Boolean);
  return new Set(list);
};

export const LONGBRIDGE_DESCRIPTOR: BrokerDescriptor = {
  id: "longbridge",
  displayName: "长桥 Longbridge（LongPort）",
  priority: 3,
  authMode: "oauth",
  supportsBars: false,
  supportsLocation: false,
  credentials: [
    {
      key: "markets",
      label: "同步市场（可选，默认 US；可填 US,HK 或 ALL）",
      optional: true,
      defaultValue: "US",
      placeholder: "US",
    },
  ],
  readOnlySetup:
    "使用长桥账号 OAuth 2.0 授权，无需 App Key / Secret。点击「在浏览器中授权」，登录后仅勾选「账户资产/持仓」和「订单/成交查询」两项只读权限即可。授权会自动续期；长桥成交接口不返回手续费，默认仅同步美股以避免多币种混算。",
};

export const longbridgeAdapter: BrokerAdapter = {
  descriptor: LONGBRIDGE_DESCRIPTOR,

  async testConnection(credentials: BrokerCredentials): Promise<BrokerTestResult> {
    const balance = await longbridgeGet<{ list?: { net_assets?: string; currency?: string }[] }>(
      credentials,
      "/v1/asset/account",
      { currency: "USD" },
    );
    const main = balance.list?.[0];
    return {
      ok: true,
      currency: main?.currency ?? "USD",
      equity: num(main?.net_assets) || 0,
      detail: "长桥 OAuth 授权有效",
    };
  },

  async fetchSnapshot(ctx: BrokerSyncContext): Promise<BrokerSnapshot> {
    const creds = ctx.credentials;
    if (!oauthRefOf(creds) && !(creds.appKey && creds.appSecret && creds.accessToken)) {
      throw new Error("长桥尚未授权：请在连接长桥时点击「在浏览器中授权」");
    }
    const markets = parseMarkets(creds);
    const inMarket = (symbol: string) =>
      !markets || markets.has(symbol.split(".").pop()!.toUpperCase());
    const currency = (
      creds.currency || (markets && markets.size === 1 && markets.has("HK") ? "HKD" : "USD")
    ).toUpperCase();

    const balance = await longbridgeGet<{
      list?: { net_assets?: string; total_cash?: string; currency?: string }[];
    }>(creds, "/v1/asset/account", { currency });
    const main = balance.list?.find((b) => b.currency === currency) ?? balance.list?.[0];
    const equity = num(main?.net_assets);
    const cash = num(main?.total_cash);

    const stock = await longbridgeGet<{
      list?: { stock_info?: { symbol: string; quantity: string; cost_price?: string }[] }[];
    }>(creds, "/v1/asset/stock");
    const positions = (stock.list ?? [])
      .flatMap((ch) => ch.stock_info ?? [])
      .filter((p) => inMarket(p.symbol) && num(p.quantity) !== 0)
      .map((p) => ({
        symbol: p.symbol,
        quantity: num(p.quantity),
        ...(Number.isFinite(num(p.cost_price)) ? { averageEntryPrice: num(p.cost_price) } : {}),
        assetClass: "equity",
      }));

    const executions = new Map<string, LbExecution>();
    const floor = Date.now() - 730 * DAY;
    const sinceMs = ctx.since ? Date.parse(ctx.since) : NaN;
    const begin = Number.isFinite(sinceMs) ? Math.max(floor, sinceMs - 3 * DAY) : floor;

    for (let end = Date.now(); end > begin; end -= 90 * DAY) {
      const start = Math.max(begin, end - 90 * DAY);
      for (let page = 1; page <= 50; page++) {
        const data = await longbridgeGet<{ has_more?: boolean; trades?: LbExecution[] }>(
          creds,
          "/v1/trade/execution/history",
          {
            start_at: String(Math.floor(start / 1000)),
            end_at: String(Math.floor(end / 1000)),
            page: String(page),
          },
        );
        let added = 0;
        for (const t of data.trades ?? []) {
          if (!executions.has(t.trade_id)) {
            executions.set(t.trade_id, t);
            added++;
          }
        }
        if (!data.has_more || added === 0) break;
        await sleep(350);
      }
      await sleep(350);
    }

    const today = await longbridgeGet<{ trades?: LbExecution[] }>(
      creds,
      "/v1/trade/execution/today",
    );
    for (const t of today.trades ?? []) executions.set(t.trade_id, t);

    const trades: BrokerFill[] = [];
    for (const t of executions.values()) {
      if (!inMarket(t.symbol)) continue;
      const quantity = num(t.quantity);
      const price = num(t.price);
      const time = Number.parseInt(t.trade_done_at, 10);
      if (!(quantity > 0) || !Number.isFinite(price) || !Number.isFinite(time)) continue;
      trades.push({
        symbol: t.symbol,
        side: t.side === "Sell" ? "sell" : "buy",
        quantity,
        price,
        fee: 0,
        assetClass: "equity",
        executedAt: new Date(time * 1000).toISOString(),
        externalId: t.trade_id,
      });
    }

    return {
      broker: "longbridge",
      fetchedAt: new Date().toISOString(),
      accounts: [
        {
          id: "longbridge",
          name: "长桥",
          currency,
          equity: Number.isFinite(equity) ? equity : 0,
          ...(Number.isFinite(cash) ? { cash } : {}),
          positions,
          trades,
        },
      ],
    };
  },
};

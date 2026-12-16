/**
 * 入场位置自动标注路由（/api/location）
 */
import { bad, handler, ok, requireValue } from "@server/services/api";
import {
  clearLocationContexts,
  eligibleForLocation,
  locatePending,
  locateTrade,
  readLocationContext,
} from "@server/services/location";
import { getTradeByKey } from "@server/services/trades-query";

export const GET = handler(async (request: Request) => {
  const key = new URL(request.url).searchParams.get("key");
  requireValue(key, "缺少交易键");
  const row = getTradeByKey(key);
  if (!row) return bad("找不到这笔交易", 404);
  const provider = eligibleForLocation(row);
  return ok({ eligible: Boolean(provider), provider, context: readLocationContext(key) });
});

export const POST = handler(async (request: Request) => {
  const body = (await request.json().catch(() => ({}))) as {
    key?: unknown;
    limit?: unknown;
    force?: unknown;
  };
  if (typeof body.key === "string") {
    const row = getTradeByKey(body.key);
    if (!row) return bad("找不到这笔交易", 404);
    if (!eligibleForLocation(row)) {
      return bad("目前仅支持 Bybit 与 Exness（已连接 API）账户的交易");
    }
    try {
      return ok({ context: await locateTrade(row) });
    } catch (error) {
      return bad(error instanceof Error ? error.message : "计算失败", 502);
    }
  }
  const limit =
    typeof body.limit === "number" ? Math.min(500, Math.max(1, Math.floor(body.limit))) : 40;
  if (body.force === true) clearLocationContexts();
  return ok(await locatePending({ limit, force: body.force === true }));
});

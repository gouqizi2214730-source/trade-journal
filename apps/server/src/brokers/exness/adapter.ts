/**
 * Exness Trader API v1 券商适配器（只读）。
 *
 * 仅支持 Exness 原生平台交易账户（不支持标准 MT4/MT5 账户）。
 * 同步内容：
 * - 账户配置（币种、杠杆、账户名、创建日期）
 * - 交易状态快照（余额、净值、已用保证金、当前持仓）
 * - 历史成交（open / close），按 position_id 隔离锁仓，透传券商原生毛盈亏（reportedGrossPnl）
 * - 独立 swap_fee / admin_fee 成交按 position_id 归集至对应仓位，保留佣金与隔夜息拆分
 * - 可选读取历史订单（orders），提取止损（SL）与止盈（TP）参考价
 */
import type {
  BrokerAdapter,
  BrokerCredentials,
  BrokerDescriptor,
  BrokerFill,
  BrokerPosition,
  BrokerSnapshot,
  BrokerSyncContext,
  BrokerTestResult,
} from "../types";
import {
  EXNESS_ALT_GATEWAY,
  EXNESS_DEFAULT_GATEWAY,
  ExnessApiError,
  ExnessReadOnlyClient,
} from "./client";
import {
  classifyExnessAsset,
  getExnessCondition,
  getExnessLimits,
  toNumber,
  type ExnessInstrumentCondition,
} from "./market";

const DAY = 86_400_000;
const OVERLAP_MS = 3 * DAY;

interface ExnessAccountResponse {
  account_id?: string | number;
  create_date?: string;
  account_name?: string;
  currency?: string;
  leverage?: string;
  settings?: {
    currency?: string;
    leverage?: string;
    trade_mode?: string;
    account_status?: string;
    execution_mode?: string;
  };
}

interface ExnessPositionRaw {
  position_id?: string | number;
  direction?: string;
  instrument?: string;
  volume?: string | number;
  state?: string;
  create_time?: string;
  open_price?: string | number;
  commission?: string | number;
  swap?: string | number;
}

interface ExnessSnapshotResponse {
  account_state?: {
    balance?: string | number;
    equity?: string | number;
    used_margin?: string | number;
  };
  positions?: ExnessPositionRaw[];
}

export interface ExnessDealRaw {
  deal_id?: string | number;
  type?: string;
  create_time?: string;
  order_id?: string | number;
  position_id?: string | number;
  direction?: string;
  instrument?: string;
  volume?: string | number;
  price?: string | number;
  profit?: { amount?: string | number; currency?: string };
  commission?: string | number;
}

interface ExnessDealsResponse {
  items?: { event_time?: string; deal?: ExnessDealRaw }[];
  next_cursor?: string;
  has_more?: boolean;
}

interface ExnessOrderRaw {
  order_id?: string | number;
  position_id?: string | number;
  order_type?: string;
  state?: string;
  stop_loss_price?: string | number | null;
  take_profit_price?: string | number | null;
  update_time?: string;
  create_time?: string;
}

interface ExnessOrdersResponse {
  items?: { event_time?: string; order?: ExnessOrderRaw }[];
  next_cursor?: string;
  has_more?: boolean;
}

const strId = (v: unknown): string => (v === undefined || v === null ? "" : String(v).trim());

/** 将 Exness 原始成交与订单记录规范化为复盘本 BrokerFill 列表（纯函数，便于单测） */
export function normalizeExnessDeals(
  deals: { eventTime?: string; deal: ExnessDealRaw }[],
  conditionsBySymbol: Map<string, ExnessInstrumentCondition | null>,
  slTpByPosition: Map<string, { stopLoss?: number; takeProfit?: number }> = new Map(),
): BrokerFill[] {
  const deduped = new Map<string, { eventTime?: string; deal: ExnessDealRaw }>();
  for (const item of deals) {
    const id = strId(item.deal.deal_id);
    if (!id) continue;
    deduped.set(id, item);
  }

  const swapByPosition = new Map<string, number>();
  const adminFeeByPosition = new Map<string, number>();
  const tradeDeals: { eventTime?: string; deal: ExnessDealRaw }[] = [];

  for (const item of deduped.values()) {
    const type = String(item.deal.type ?? "").toLowerCase();
    const posId = strId(item.deal.position_id);
    if (type === "open" || type === "close") {
      tradeDeals.push(item);
    } else if (type === "swap_fee" && posId) {
      const amount = toNumber(item.deal.profit?.amount);
      if (Number.isFinite(amount)) {
        swapByPosition.set(posId, (swapByPosition.get(posId) ?? 0) + amount);
      }
    } else if (type === "admin_fee" && posId) {
      const amount = toNumber(item.deal.profit?.amount ?? item.deal.commission);
      if (Number.isFinite(amount)) {
        // admin_fee 通常以负数表示扣费，正数表示返还
        adminFeeByPosition.set(posId, (adminFeeByPosition.get(posId) ?? 0) + -amount);
      }
    }
  }

  // 按时间与 deal_id 稳定排序
  tradeDeals.sort((a, b) => {
    const ta = Date.parse(a.deal.create_time ?? a.eventTime ?? "") || 0;
    const tb = Date.parse(b.deal.create_time ?? b.eventTime ?? "") || 0;
    return ta - tb || strId(a.deal.deal_id).localeCompare(strId(b.deal.deal_id));
  });

  // 为每个 position_id 选定归集隔夜息与管理费的目标成交索引（优先最后一笔 close，否则最后一笔 open）
  const feeTargetIndex = new Map<string, number>();
  tradeDeals.forEach(({ deal }, idx) => {
    const posId = strId(deal.position_id);
    if (!posId) return;
    const type = String(deal.type ?? "").toLowerCase();
    const prevIdx = feeTargetIndex.get(posId);
    if (prevIdx === undefined) {
      feeTargetIndex.set(posId, idx);
    } else {
      const prevType = String(tradeDeals[prevIdx]!.deal.type ?? "").toLowerCase();
      if (type === "close" || prevType !== "close") {
        feeTargetIndex.set(posId, idx);
      }
    }
  });

  const fills: BrokerFill[] = [];
  tradeDeals.forEach(({ eventTime, deal }, idx) => {
    const symbol = String(deal.instrument ?? "").trim();
    const quantity = toNumber(deal.volume);
    const price = toNumber(deal.price);
    const rawTime = deal.create_time ?? eventTime;
    const parsedTime = rawTime ? Date.parse(rawTime) : NaN;
    if (!symbol || !(quantity > 0) || !Number.isFinite(price) || !Number.isFinite(parsedTime)) {
      return;
    }

    const type = String(deal.type ?? "").toLowerCase() === "close" ? "close" : "open";
    const side: "buy" | "sell" =
      String(deal.direction ?? "").toLowerCase() === "sell" ? "sell" : "buy";
    const dealId = strId(deal.deal_id);
    const posId = strId(deal.position_id) || undefined;

    const rawCommission = toNumber(deal.commission);
    // Exness / MT 惯例：佣金支出为负数（如 -3.50）；若 API 返回正数同样按支出成本处理，避免误计收益
    let commission = Number.isFinite(rawCommission) ? Math.abs(rawCommission) : 0;
    let swap = 0;

    if (posId && feeTargetIndex.get(posId) === idx) {
      swap = swapByPosition.get(posId) ?? 0;
      const admin = adminFeeByPosition.get(posId) ?? 0;
      commission += admin;
    }

    // 净费用成本：netPnl = grossPnl - fee = grossPnl - commission + swap
    const fee = commission - swap;

    const rawProfit = toNumber(deal.profit?.amount);
    const reportedGrossPnl = type === "close" && Number.isFinite(rawProfit) ? rawProfit : undefined;

    const condition = conditionsBySymbol.get(symbol);
    const contractSize = toNumber(condition?.contract_size);
    const multiplier = Number.isFinite(contractSize) && contractSize > 0 ? contractSize : undefined;
    const slTp = posId ? slTpByPosition.get(posId) : undefined;

    fills.push({
      symbol,
      side,
      quantity,
      price,
      fee,
      ...(commission !== 0 ? { commission } : {}),
      ...(swap !== 0 ? { swap } : {}),
      preserveFee: true,
      executedAt: new Date(parsedTime).toISOString(),
      assetClass: classifyExnessAsset(symbol, condition),
      positionEffect: type,
      externalId: dealId,
      ...(posId ? { positionId: posId, groupKey: `exness:pos:${posId}` } : {}),
      ...(reportedGrossPnl !== undefined ? { reportedGrossPnl } : {}),
      ...(multiplier !== undefined ? { multiplier } : {}),
      ...(type === "open" && slTp?.stopLoss !== undefined ? { stopLoss: slTp.stopLoss } : {}),
      ...(type === "open" && slTp?.takeProfit !== undefined ? { takeProfit: slTp.takeProfit } : {}),
    });
  });

  return fills;
}

export const EXNESS_DESCRIPTOR: BrokerDescriptor = {
  id: "exness",
  displayName: "Exness（官方 Trader API）",
  priority: 1,
  authMode: "credentials",
  supportsBars: true,
  supportsLocation: true,
  credentials: [
    {
      key: "accountId",
      label: "交易账户 ID（纯数字）",
      placeholder: "例如：123456789",
      hint: "必须是 Exness 原生平台交易账号，标准 MT4/MT5 账号无法使用官方 API。",
    },
    {
      key: "apiKey",
      label: "API Key（公钥标识）",
      placeholder: "例如：exnsk-...",
    },
    {
      key: "privateKey",
      label: "Ed25519 私钥",
      secret: true,
      multiline: true,
      fileAccept: ".pem,.key,.txt",
      placeholder: "粘贴 128 位十六进制密钥、未加密 PKCS#8 PEM 或 Base64",
      hint: "仅使用 AES-256-GCM 加密保存在本机数据库；复盘本客户端严格只发送 GET 只读请求。",
    },
    {
      key: "gatewayUrl",
      label: "网关地址",
      optional: true,
      defaultValue: EXNESS_DEFAULT_GATEWAY,
      placeholder: EXNESS_DEFAULT_GATEWAY,
      hint: `默认 ${EXNESS_DEFAULT_GATEWAY}；若遇到 403 浏览器检查页，可改为 ${EXNESS_ALT_GATEWAY} 或密钥管理页显示的专属 DNS 地址。`,
    },
  ],
  readOnlySetup:
    "在 Exness 个人专区（PA）的「API」页面，为已完成验证且已入金的 Exness 原生平台交易账户生成 API Key 与 Ed25519 私钥（建议仅勾选只读权限）。标准 MT4/MT5 账户不支持此 API。复盘本支持自动发现接入点、时钟偏移校准、精确同步外汇/黄金/CFD 盈亏与隔夜息/佣金、锁仓独立撮合，以及历史 K 线回放与入场位置自动标注。",
};

async function fetchDealsInChunks(
  client: ExnessReadOnlyClient,
  beginMs: number,
  endMs: number,
  chunkDays: number,
  pageLimit: number,
): Promise<{ eventTime?: string; deal: ExnessDealRaw }[]> {
  const path = client.accountPath("history", "deals");
  const all: { eventTime?: string; deal: ExnessDealRaw }[] = [];
  const stepMs = Math.max(1, chunkDays) * DAY;
  const maxPagesPerChunk = 100;

  for (let windowEnd = endMs; windowEnd > beginMs; windowEnd -= stepMs) {
    const windowStart = Math.max(beginMs, windowEnd - stepMs);
    let cursor: string | undefined;
    for (let pageIdx = 0; pageIdx < maxPagesPerChunk; pageIdx++) {
      let page: ExnessDealsResponse;
      try {
        page = await client.get<ExnessDealsResponse>(
          path,
          cursor
            ? { cursor, limit: pageLimit }
            : {
                from: new Date(windowStart).toISOString(),
                to: new Date(windowEnd).toISOString(),
                limit: pageLimit,
              },
        );
      } catch (err) {
        // 超出券商允许的历史查询范围（3004）时停止继续往前翻页
        if (
          err instanceof ExnessApiError &&
          (err.code === 3004 || /time_range|history/i.test(err.errorMessage))
        ) {
          return all;
        }
        throw err;
      }
      for (const item of page?.items ?? []) {
        if (item?.deal) all.push({ eventTime: item.event_time, deal: item.deal });
      }
      if (!page?.has_more || !page.next_cursor || page.next_cursor === cursor) break;
      cursor = page.next_cursor;
    }
  }
  return all;
}

async function fetchOrderSlTpBestEffort(
  client: ExnessReadOnlyClient,
  beginMs: number,
  endMs: number,
  chunkDays: number,
): Promise<Map<string, { stopLoss?: number; takeProfit?: number }>> {
  const map = new Map<string, { stopLoss?: number; takeProfit?: number }>();
  const path = client.accountPath("history", "orders");
  const stepMs = Math.max(1, chunkDays) * DAY;
  try {
    for (let windowEnd = endMs; windowEnd > beginMs; windowEnd -= stepMs) {
      const windowStart = Math.max(beginMs, windowEnd - stepMs);
      let cursor: string | undefined;
      for (let pageIdx = 0; pageIdx < 30; pageIdx++) {
        const page = await client.get<ExnessOrdersResponse>(
          path,
          cursor
            ? { cursor, limit: 200 }
            : {
                from: new Date(windowStart).toISOString(),
                to: new Date(windowEnd).toISOString(),
                limit: 200,
              },
        );
        for (const item of page?.items ?? []) {
          const order = item?.order;
          if (!order) continue;
          const posId = strId(order.position_id);
          if (!posId) continue;
          const sl = toNumber(order.stop_loss_price);
          const tp = toNumber(order.take_profit_price);
          if (!Number.isFinite(sl) && !Number.isFinite(tp)) continue;
          const prev = map.get(posId) ?? {};
          if (Number.isFinite(sl) && sl > 0 && prev.stopLoss === undefined) prev.stopLoss = sl;
          if (Number.isFinite(tp) && tp > 0 && prev.takeProfit === undefined) prev.takeProfit = tp;
          map.set(posId, prev);
        }
        if (!page?.has_more || !page.next_cursor || page.next_cursor === cursor) break;
        cursor = page.next_cursor;
      }
    }
  } catch {
    /* 历史订单接口为可选增强（仅用于回填 SL/TP），失败不阻断成交同步 */
  }
  return map;
}

export function createExnessClient(credentials: BrokerCredentials): ExnessReadOnlyClient {
  return new ExnessReadOnlyClient({
    accountId: credentials.accountId ?? "",
    apiKey: credentials.apiKey ?? "",
    privateKey: credentials.privateKey ?? "",
    gatewayUrl: credentials.gatewayUrl || EXNESS_DEFAULT_GATEWAY,
  });
}

export const exnessAdapter: BrokerAdapter = {
  descriptor: EXNESS_DESCRIPTOR,

  async testConnection(credentials: BrokerCredentials): Promise<BrokerTestResult> {
    const client = createExnessClient(credentials);
    client.invalidateAccessPoint();
    const [details, snapshot] = await Promise.all([
      client.get<ExnessAccountResponse>(client.accountPath("configuration", "account")),
      client.get<ExnessSnapshotResponse>(client.accountPath("trading", "snapshot")),
    ]);
    const currency = (details?.settings?.currency ?? details?.currency ?? "USD").toUpperCase();
    const leverage = details?.settings?.leverage ?? details?.leverage;
    const equity = toNumber(snapshot?.account_state?.equity);
    const balance = toNumber(snapshot?.account_state?.balance);
    return {
      ok: true,
      accountName: details?.account_name || `Exness ${client.accountId}`,
      currency,
      ...(Number.isFinite(equity) ? { equity } : {}),
      ...(Number.isFinite(balance) ? { balance } : {}),
      ...(leverage ? { leverage } : {}),
      detail: `已连接账户 #${client.accountId}（${currency}${leverage ? `，杠杆 ${leverage}` : ""}）`,
    };
  },

  async fetchSnapshot(ctx: BrokerSyncContext): Promise<BrokerSnapshot> {
    const client = createExnessClient(ctx.credentials);
    const [details, snapshot, limits] = await Promise.all([
      client.get<ExnessAccountResponse>(client.accountPath("configuration", "account")),
      client.get<ExnessSnapshotResponse>(client.accountPath("trading", "snapshot")),
      getExnessLimits(client),
    ]);

    const currency = (details?.settings?.currency ?? details?.currency ?? "USD").toUpperCase();
    const leverage = details?.settings?.leverage ?? details?.leverage;
    const equity = toNumber(snapshot?.account_state?.equity);
    const balance = toNumber(snapshot?.account_state?.balance);
    const usedMargin = toNumber(snapshot?.account_state?.used_margin);

    const now = Date.now();
    const maxFloor = now - limits.dealsMaxHistoryAgeDays * DAY;
    const createdAt = details?.create_date ? Date.parse(details.create_date) : NaN;
    const floor = Number.isFinite(createdAt) ? Math.max(maxFloor, createdAt - DAY) : maxFloor;
    const sinceMs = ctx.since ? Date.parse(ctx.since) : NaN;
    const begin = Number.isFinite(sinceMs) ? Math.max(floor, sinceMs - OVERLAP_MS) : floor;

    const rawDeals = await fetchDealsInChunks(
      client,
      begin,
      now,
      limits.dealsMaxTimeRangeDays,
      limits.dealsMaxLimit,
    );

    const symbols = new Set<string>();
    for (const item of rawDeals) {
      const sym = String(item.deal.instrument ?? "").trim();
      if (sym) symbols.add(sym);
    }
    for (const pos of snapshot?.positions ?? []) {
      const sym = String(pos.instrument ?? "").trim();
      if (sym) symbols.add(sym);
    }

    const conditions = new Map<string, ExnessInstrumentCondition | null>();
    await Promise.all(
      [...symbols].map(async (sym) => {
        conditions.set(sym, await getExnessCondition(client, sym));
      }),
    );

    const slTpMap =
      rawDeals.length > 0
        ? await fetchOrderSlTpBestEffort(client, begin, now, limits.dealsMaxTimeRangeDays)
        : new Map<string, { stopLoss?: number; takeProfit?: number }>();

    const trades = normalizeExnessDeals(rawDeals, conditions, slTpMap);

    const positions: BrokerPosition[] = [];
    for (const pos of snapshot?.positions ?? []) {
      const symbol = String(pos.instrument ?? "").trim();
      const volume = toNumber(pos.volume);
      if (!symbol || !(volume > 0)) continue;
      const side = String(pos.direction ?? "").toLowerCase() === "sell" ? "short" : "long";
      const openPrice = toNumber(pos.open_price);
      const commission = toNumber(pos.commission);
      const swap = toNumber(pos.swap);
      positions.push({
        symbol,
        quantity: side === "short" ? -volume : volume,
        ...(Number.isFinite(openPrice) ? { averageEntryPrice: openPrice } : {}),
        assetClass: classifyExnessAsset(symbol, conditions.get(symbol)),
        positionSide: side,
        ...(strId(pos.position_id) ? { positionId: strId(pos.position_id) } : {}),
        ...(Number.isFinite(commission) ? { commission: Math.abs(commission) } : {}),
        ...(Number.isFinite(swap) ? { swap } : {}),
      });
    }

    const fetchedAt = new Date().toISOString();
    return {
      broker: "exness",
      fetchedAt,
      nextCursor: fetchedAt,
      accounts: [
        {
          id: client.accountId,
          name: details?.account_name || `Exness ${client.accountId}`,
          currency,
          equity: Number.isFinite(equity) ? equity : 0,
          ...(Number.isFinite(balance) ? { balance, cash: balance } : {}),
          ...(Number.isFinite(usedMargin) ? { usedMargin } : {}),
          ...(leverage ? { leverage } : {}),
          positions,
          trades,
        },
      ],
    };
  },
};

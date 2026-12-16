import { and, asc, eq, inArray } from "drizzle-orm";
import { matchesFilters, type AnalysisFilters, type AnnotatedTrade } from "@fupanbook/core";
import { db, getDataRevision, trades } from "@server/db";
import { getJournalDefaults, getMultipliers, getTimeZone } from "./settings";

export type TradeFilters = AnalysisFilters & { accountIds?: string[] };
export type TradeRow = typeof trades.$inferSelect;

const parseJsonArray = (value: string | null): string[] => {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
};

const context = () => ({ multipliers: getMultipliers(), defaults: getJournalDefaults() });

export const rowToTrade = (row: TradeRow, config = context()): AnnotatedTrade => {
  const multiplier = config.multipliers[row.symbol] ?? row.contractMultiplier ?? undefined;
  const defaults = config.defaults;
  const missingMultiplier =
    multiplier == null && ["futures", "option", "forex", "cfd"].includes(row.assetClass ?? "");
  const notional = missingMultiplier
    ? 0
    : Math.abs(row.avgEntry * row.quantity * (multiplier ?? 1));
  const tolerance =
    defaults.breakevenMode === "percent"
      ? (notional * defaults.breakeven) / 100
      : defaults.breakeven;
  const status =
    row.status === "open"
      ? "open"
      : Math.abs(row.netPnl) <= Math.max(1e-9, tolerance)
        ? "breakeven"
        : row.netPnl > 0
          ? "win"
          : "loss";
  return {
    key: row.key,
    accountId: row.accountId,
    symbol: row.symbol,
    assetClass: (row.assetClass ?? undefined) as AnnotatedTrade["assetClass"],
    direction: row.direction,
    status,
    contractMultiplier: multiplier,
    positionId: row.positionId ?? undefined,
    openedAt: row.openedAt,
    closedAt: row.closedAt ?? undefined,
    quantity: row.quantity,
    openQuantity: row.openQuantity,
    avgEntry: row.avgEntry,
    avgExit: row.avgExit ?? undefined,
    grossPnl: row.grossPnl,
    fees: row.fees,
    commissionTotal: row.commissionTotal,
    swapTotal: row.swapTotal,
    netPnl: row.netPnl,
    executionCount: row.executionCount,
    executionIds: parseJsonArray(row.executionIdsJson),
    exits: JSON.parse(row.exitsJson) as AnnotatedTrade["exits"],
    durationMs: row.durationMs ?? undefined,
    annotations: {
      tags: parseJsonArray(row.tagsJson),
      mistakes: parseJsonArray(row.mistakesJson),
      playbook: row.playbookId ?? undefined,
      rating: row.rating ?? undefined,
      stopLoss: row.stopLoss ?? undefined,
      profitTarget: row.profitTarget ?? undefined,
      reviewed: row.reviewedAt !== null,
    },
  };
};

interface QueryCacheEntry {
  revision: number;
  rows: TradeRow[];
  trades: AnnotatedTrade[];
}

const MAX_QUERY_CACHE = 24;
const queryCache = new Map<string, QueryCacheEntry>();

const cacheKeyFor = (filters: TradeFilters): string =>
  JSON.stringify(
    Object.entries(filters)
      .filter(([, v]) => v !== undefined && v !== "")
      .sort(([a], [b]) => a.localeCompare(b)),
  );

/**
 * 面向大账本的索引下推 + 版本化轻量缓存查询。
 * 任何数据写入都会递增 getDataRevision()，避免读取陈旧数据。
 */
export const queryTrades = (
  filters: TradeFilters = {},
): { rows: TradeRow[]; trades: AnnotatedTrade[] } => {
  const revision = getDataRevision();
  const key = cacheKeyFor(filters);
  const hit = queryCache.get(key);
  if (hit && hit.revision === revision) {
    queryCache.delete(key);
    queryCache.set(key, hit);
    return { rows: hit.rows, trades: hit.trades };
  }

  const effective = { ...filters, accounts: filters.accounts ?? filters.accountIds?.join(",") };
  const accountIds = effective.accounts
    ?.split(",")
    .map((id) => id.trim())
    .filter(Boolean);

  const all = db
    .select()
    .from(trades)
    .where(
      and(
        accountIds?.length ? inArray(trades.accountId, accountIds) : undefined,
        effective.playbookId ? eq(trades.playbookId, effective.playbookId) : undefined,
        effective.direction
          ? eq(trades.direction, effective.direction as "long" | "short")
          : undefined,
        effective.assetClass ? eq(trades.assetClass, effective.assetClass) : undefined,
      ),
    )
    .orderBy(asc(trades.openedAt))
    .all();

  const timeZone = getTimeZone();
  const config = context();
  const pairs = all
    .map((row) => ({ row, trade: rowToTrade(row, config) }))
    .filter(({ trade }) => matchesFilters(trade, effective, timeZone));

  const result = {
    rows: pairs.map(({ row, trade }) => ({ ...row, status: trade.status })),
    trades: pairs.map((p) => p.trade),
  };

  queryCache.set(key, { revision, ...result });
  if (queryCache.size > MAX_QUERY_CACHE) {
    queryCache.delete(queryCache.keys().next().value!);
  }
  return result;
};

export const getTradeByKey = (key: string): TradeRow | undefined =>
  db.select().from(trades).where(eq(trades.key, key)).get();

export const getAdjacentTradeKeys = (
  currentKey: string,
  filters: TradeFilters = {},
  accountId?: string,
) => {
  const scoped = accountId ? { ...filters, accounts: accountId, accountIds: undefined } : filters;
  const { trades: list } = queryTrades(scoped);
  const ordered = [...list].sort(
    (a, b) => Date.parse(a.openedAt) - Date.parse(b.openedAt) || a.key.localeCompare(b.key),
  );
  const index = ordered.findIndex((trade) => trade.key === currentKey);
  if (index === -1) return { prevKey: null, nextKey: null, position: null, total: ordered.length };
  return {
    prevKey: index > 0 ? ordered[index - 1]!.key : null,
    nextKey: index < ordered.length - 1 ? ordered[index + 1]!.key : null,
    position: index + 1,
    total: ordered.length,
  };
};

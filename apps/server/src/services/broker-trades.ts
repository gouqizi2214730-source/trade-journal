import type { AssetClass, ImportMetadata } from "@fupanbook/core";
import type { ImportedExecution } from "@fupanbook/importers";
import type { BrokerFill } from "@server/brokers/types";
import { numberIdenticalFills } from "./ids";

export interface SlTpHint {
  stopLoss?: number;
  takeProfit?: number;
}

/**
 * 将券商统一成交格式（BrokerFill）映射为入库执行记录（ImportedExecution）。
 * 保留原生成交 ID、锁仓持仓分组、精确毛盈亏（reportedGrossPnl）及佣金/隔夜息拆分。
 */
export const brokerTradesToExecutions = (
  trades: BrokerFill[],
): {
  timed: ImportedExecution[];
  untimed: number;
  positionEffects: Map<ImportedExecution, "open" | "close">;
  slTpByPosition: Map<string, SlTpHint>;
} => {
  const timedTrades = trades.filter((trade) => Boolean(trade.executedAt));
  const slTpByPosition = new Map<string, SlTpHint>();

  const mapped: ImportedExecution[] = timedTrades.map((trade) => {
    if (trade.positionId && (trade.stopLoss !== undefined || trade.takeProfit !== undefined)) {
      const prev = slTpByPosition.get(trade.positionId) ?? {};
      if (trade.stopLoss !== undefined && prev.stopLoss === undefined)
        prev.stopLoss = trade.stopLoss;
      if (trade.takeProfit !== undefined && prev.takeProfit === undefined)
        prev.takeProfit = trade.takeProfit;
      slTpByPosition.set(trade.positionId, prev);
    }

    const group =
      trade.groupKey ??
      (trade.positionId
        ? `pos:${trade.positionId}`
        : trade.positionSide
          ? `sync-hedge:${trade.positionSide}`
          : undefined);

    const needsMeta = Boolean(
      trade.externalId || group || trade.reportedGrossPnl !== undefined || trade.preserveFee,
    );

    const importMetadata: ImportMetadata | undefined = needsMeta
      ? {
          id: trade.externalId ? `ext:${trade.externalId}` : "sync",
          ...(group ? { group } : {}),
          order: trade.positionEffect === "open" ? 0 : trade.positionEffect === "close" ? 1 : 0,
          ...(trade.reportedGrossPnl !== undefined && Number.isFinite(trade.reportedGrossPnl)
            ? { reportedGrossPnl: trade.reportedGrossPnl }
            : {}),
          ...(trade.preserveFee ? { preserveFee: true } : {}),
        }
      : undefined;

    return {
      symbol: trade.symbol,
      side: trade.side,
      quantity: trade.quantity,
      price: trade.price,
      fee: trade.fee ?? 0,
      ...(trade.commission !== undefined ? { commission: trade.commission } : {}),
      ...(trade.swap !== undefined ? { swap: trade.swap } : {}),
      ...(trade.externalId ? { externalId: trade.externalId } : {}),
      ...(trade.positionId ? { positionId: trade.positionId } : {}),
      ...(trade.positionEffect ? { positionEffect: trade.positionEffect } : {}),
      ...(trade.multiplier !== undefined ? { multiplier: trade.multiplier } : {}),
      executedAt: trade.executedAt!,
      ...(trade.assetClass && trade.assetClass !== "cash"
        ? { assetClass: trade.assetClass as AssetClass }
        : {}),
      ...(importMetadata ? { importMetadata } : {}),
    };
  });

  // 含原生 externalId 的成交已由 importMetadata.id 唯一标识，无需按出现次数编号；
  // 无 ID 的成交沿用 numberIdenticalFills，确保同价同秒分笔成交不被误去重。
  const withIdIndices = new Set<number>();
  mapped.forEach((row, i) => {
    if (row.externalId) withIdIndices.add(i);
  });
  const withoutId = mapped.filter((_, i) => !withIdIndices.has(i));
  const numberedWithoutId = numberIdenticalFills(withoutId);
  let cursor = 0;
  const timed = mapped.map((row, i) => (withIdIndices.has(i) ? row : numberedWithoutId[cursor++]!));

  const positionEffects = new Map<ImportedExecution, "open" | "close">();
  timed.forEach((row, index) => {
    const effect = timedTrades[index]!.positionEffect;
    if (effect) positionEffects.set(row, effect);
  });

  return {
    timed,
    untimed: trades.length - timedTrades.length,
    positionEffects,
    slTpByPosition,
  };
};

export const untimedFillsReason = (untimed: number, statementTimeZone: boolean): string =>
  statementTimeZone
    ? `${untimed} 笔成交缺少有效时间戳（请检查账单时区设置、夏令时跳变或 yyyyMMdd;HHmmss 日期格式）。`
    : `${untimed} 笔成交缺少有效时间戳。`;

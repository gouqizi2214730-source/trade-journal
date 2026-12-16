import { and, eq, inArray } from "drizzle-orm";
import {
  buildRoundTrips,
  type Execution,
  type ImportMetadata,
  type ProfitCalcMethod,
} from "@fupanbook/core";
import { defaultRisk } from "@fupanbook/shared/journal-defaults";
import { accounts, bumpDataRevision, db, executions, trades } from "@server/db";
import { getJournalDefaults, getMultipliers } from "./settings";

const hydrateMetadata = (row: typeof executions.$inferSelect): ImportMetadata | undefined => {
  let meta: ImportMetadata | undefined = row.importMetadataJson
    ? (JSON.parse(row.importMetadataJson) as ImportMetadata)
    : undefined;
  if (row.groupKey || row.reportedGrossPnl !== null || row.preserveFee || row.externalId) {
    meta = {
      id: meta?.id ?? (row.externalId ? `ext:${row.externalId}` : row.id),
      order: meta?.order ?? row.sequence ?? 0,
      ...meta,
      ...(row.groupKey && !meta?.group ? { group: row.groupKey } : {}),
      ...(row.reportedGrossPnl !== null && meta?.reportedGrossPnl === undefined
        ? { reportedGrossPnl: row.reportedGrossPnl }
        : {}),
      ...(row.preserveFee ? { preserveFee: true } : {}),
    };
  }
  return meta;
};

/**
 * 从 executions 重建指定账户的回合交易（trades）。
 * 所有用户标注列（notes、tagsJson、mistakesJson、playbookId、rating、stopLoss、profitTarget、reviewedAt）
 * 在重建后完整保留。
 */
export const rebuildAccount = (accountId: string): void => {
  const account = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (!account) return;

  const rows = db.select().from(executions).where(eq(executions.accountId, accountId)).all();
  const multipliers = getMultipliers();
  const executionInputs: Execution[] = rows.map((row) => ({
    id: row.id,
    accountId: row.accountId,
    symbol: row.symbol,
    side: row.side,
    quantity: row.quantity,
    price: row.price,
    fee: row.fee,
    ...(row.commission !== null ? { commission: row.commission } : {}),
    ...(row.swap !== null ? { swap: row.swap } : {}),
    ...(row.positionId ? { positionId: row.positionId } : {}),
    executedAt: row.executedAt,
    assetClass: (row.assetClass ?? undefined) as Execution["assetClass"],
    source: row.source,
    importMetadata: hydrateMetadata(row),
  }));

  const trips = buildRoundTrips(executionInputs, {
    method: account.profitCalcMethod as ProfitCalcMethod,
    multipliers,
  });

  const obsolete = new Set(
    db
      .select({ key: trades.key })
      .from(trades)
      .where(eq(trades.accountId, accountId))
      .all()
      .map((row) => row.key),
  );
  const defaults = getJournalDefaults();

  db.transaction((tx) => {
    for (const trip of trips) {
      obsolete.delete(trip.key);
      const computed = {
        accountId: trip.accountId,
        symbol: trip.symbol,
        assetClass: trip.assetClass ?? null,
        direction: trip.direction,
        status: trip.status,
        openedAt: trip.openedAt,
        closedAt: trip.closedAt ?? null,
        quantity: trip.quantity,
        openQuantity: trip.openQuantity,
        avgEntry: trip.avgEntry,
        avgExit: trip.avgExit ?? null,
        grossPnl: trip.grossPnl,
        fees: trip.fees,
        commissionTotal: trip.commissionTotal ?? 0,
        swapTotal: trip.swapTotal ?? 0,
        netPnl: trip.netPnl,
        contractMultiplier: trip.contractMultiplier ?? null,
        positionId: trip.positionId ?? null,
        executionCount: trip.executionCount,
        executionIdsJson: JSON.stringify(trip.executionIds),
        exitsJson: JSON.stringify(trip.exits),
        durationMs: trip.durationMs ?? null,
      };
      tx.insert(trades)
        .values({
          key: trip.key,
          ...computed,
          ...defaultRisk(trip.avgEntry, trip.direction, accountId, trip.symbol, defaults),
        })
        .onConflictDoUpdate({ target: trades.key, set: computed })
        .run();
    }
    const vanished = [...obsolete];
    for (let i = 0; i < vanished.length; i += 500) {
      tx.delete(trades)
        .where(
          and(eq(trades.accountId, accountId), inArray(trades.key, vanished.slice(i, i + 500))),
        )
        .run();
    }
  });
  bumpDataRevision();
};

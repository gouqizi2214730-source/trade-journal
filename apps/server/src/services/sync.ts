/**
 * 复盘本券商同步引擎。
 *
 * 特性：
 * - 单账户进程内并发互斥锁（避免定时同步与手动刷新重复拉取）
 * - 统一调度 @server/brokers 注册表（Exness / Bybit / 长桥 / 全部 SDK 券商）
 * - 持久化增量游标与同步历史日志（sync_logs）
 * - 支持外汇/黄金/CFD 真实毛盈亏、锁仓隔离与孤立平仓防护
 * - 首次同步自动采用券商返回的账户币种
 * - 自动回填 Exness 订单的止损/止盈（绝不覆盖用户已填值）
 */
import { and, desc, eq } from "drizzle-orm";
import type { ImportedExecution } from "@fupanbook/importers";
import {
  getBrokerAdapter,
  listBrokerDescriptors,
  type BrokerCredentials,
  type BrokerDescriptor,
  type BrokerTestResult,
} from "@server/brokers";
import { accounts, bumpDataRevision, db, executions, syncLogs, trades } from "@server/db";
import { getBrokerState, setBrokerState } from "@server/db/state";
import { requireValue } from "./api";
import { expiredOptionCloses, keepWithinHistory } from "./broker-history";
import { brokerTradesToExecutions, untimedFillsReason } from "./broker-trades";
import { decryptJson, encryptJson } from "./crypto";
import { insertExecutions, type InsertResult } from "./executions";
import { withoutSummaryRows } from "./ibkr-flex-xml-import";
import {
  assertIbkrSyncTimeZone,
  canonicalImportTimeZone,
  isIbkrSyncAccount,
} from "./ibkr-sync-timezone";
import { executionHash, newId, nowIso } from "./ids";
import { getImportTimeZone, getMultipliers, setSetting } from "./settings";

export { listBrokerDescriptors as listBrokers };
export type { BrokerDescriptor };

const CHECKED_ASSET_CLASS: Record<string, string> = { webull: "equity", binance: "futures" };
const HISTORY_OVERLAP_MS = 30 * 86_400_000;
const CURSOR_SCOPE = "sync:cursor";

const flexExecutionRowsOnly: typeof globalThis.fetch = async (input, init) => {
  const response = await fetch(input, init);
  return new Response(withoutSummaryRows(await response.text()).xml, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
};

export interface SyncOutcome extends InsertResult {
  accountId: string;
  equity: number | null;
  balance?: number | null;
  currency: string;
  positions: number;
  syncedAt: string;
  durationMs: number;
}

const g = globalThis as unknown as { __fbSyncLocks?: Map<string, Promise<SyncOutcome>> };
const inFlightSyncs = (g.__fbSyncLocks ??= new Map());

export const isAccountSyncing = (accountId: string): boolean => inFlightSyncs.has(accountId);

export async function testBrokerConnection(
  brokerId: string,
  credentials: BrokerCredentials,
): Promise<BrokerTestResult> {
  const adapter = getBrokerAdapter(brokerId);
  if (!adapter) throw new Error(`不支持的券商：${brokerId}`);
  if (adapter.testConnection) {
    return adapter.testConnection(credentials);
  }
  const snapshot = await adapter.fetchSnapshot({
    accountId: "test",
    credentials,
    since: new Date(Date.now() - 86_400_000).toISOString(),
  });
  const first = snapshot.accounts[0];
  return {
    ok: true,
    accountName: first?.name,
    currency: first?.currency,
    equity: first?.equity,
    detail: `已成功读取 ${snapshot.accounts.length} 个子账户快照`,
  };
}

export const syncAccount = (accountId: string): Promise<SyncOutcome> => {
  const existing = inFlightSyncs.get(accountId);
  if (existing) return existing;
  const task = runSyncAccount(accountId).finally(() => {
    if (inFlightSyncs.get(accountId) === task) inFlightSyncs.delete(accountId);
  });
  inFlightSyncs.set(accountId, task);
  return task;
};

async function runSyncAccount(accountId: string): Promise<SyncOutcome> {
  const startedMs = Date.now();
  const startedAt = nowIso();
  const account = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (!account) throw new Error("Account not found");
  if (account.kind !== "sync" || !account.credentialsEnc) {
    throw new Error("Account is not broker-connected");
  }

  const adapter = getBrokerAdapter(account.broker);
  if (!adapter) throw new Error(`不支持的券商：${account.broker}`);

  const statementTimeZone = isIbkrSyncAccount(account)
    ? canonicalImportTimeZone(getImportTimeZone())
    : undefined;
  if (statementTimeZone !== undefined) assertIbkrSyncTimeZone(account, statementTimeZone);

  try {
    const credentials = decryptJson<BrokerCredentials>(account.credentialsEnc);
    const latestSynced = db
      .select({ t: executions.executedAt })
      .from(executions)
      .where(and(eq(executions.accountId, accountId), eq(executions.source, "sync")))
      .orderBy(desc(executions.executedAt))
      .limit(1)
      .get();
    const savedCursor = getBrokerState<{ since?: string }>(CURSOR_SCOPE, accountId)?.since ?? null;
    const since = latestSynced?.t ?? savedCursor;
    const historySince =
      latestSynced && account.lastSyncAt
        ? new Date(Date.parse(account.lastSyncAt) - HISTORY_OVERLAP_MS).toISOString()
        : undefined;

    const snapshot = await adapter.fetchSnapshot({
      accountId,
      credentials,
      since,
      ...(historySince !== undefined ? { historySince } : {}),
      ...(statementTimeZone !== undefined ? { statementTimeZone } : {}),
      ...(isIbkrSyncAccount(account) ? { fetch: flexExecutionRowsOnly } : {}),
      onCredentialsRotated: (next: BrokerCredentials) => {
        db.update(accounts)
          .set({ credentialsEnc: encryptJson(next) })
          .where(eq(accounts.id, accountId))
          .run();
      },
    });

    const syncedAt = nowIso();
    const primary = snapshot.accounts[0];
    const detectedCurrency =
      primary?.currency && /^[A-Z]{3,5}$/.test(primary.currency.toUpperCase())
        ? primary.currency.toUpperCase()
        : null;
    const shouldAdoptCurrency =
      account.lastSyncAt === null &&
      !latestSynced &&
      detectedCurrency !== null &&
      account.currency === "USD";
    const finalCurrency = shouldAdoptCurrency ? detectedCurrency! : account.currency;

    const rawTrades = snapshot.accounts.flatMap((brokerAccount) => brokerAccount.trades);
    // 合约乘数：只补充用户尚未手动配置的品种
    const multipliers = getMultipliers();
    let multipliersChanged = false;
    for (const trade of rawTrades) {
      if (trade.multiplier && trade.multiplier > 0 && multipliers[trade.symbol] === undefined) {
        multipliers[trade.symbol] = trade.multiplier;
        multipliersChanged = true;
      }
    }
    if (multipliersChanged) setSetting("multipliers", JSON.stringify(multipliers));

    const { timed, untimed, positionEffects, slTpByPosition } = brokerTradesToExecutions(rawTrades);

    const checked = CHECKED_ASSET_CLASS[account.broker ?? ""];
    const brokerQuantities = new Map<string, number>();
    for (const position of snapshot.accounts.flatMap((a) => a.positions)) {
      if (position.positionSide) continue;
      brokerQuantities.set(
        position.symbol,
        (brokerQuantities.get(position.symbol) ?? 0) + position.quantity,
      );
    }
    const delivered = (symbol: string) => account.broker === "binance" && /_\d{6}$/.test(symbol);
    const brokerQuantity = (symbol: string) =>
      checked && !delivered(symbol) ? (brokerQuantities.get(symbol) ?? 0) : undefined;

    let dropped = 0;
    let trimmed = 0;

    const withinHistory = (fills: ImportedExecution[]): ImportedExecution[] => {
      const stored = db.select().from(executions).where(eq(executions.accountId, accountId)).all();
      const storedHashes = new Set(stored.map((row) => row.contentHash));

      // 对 Exness 等按 position_id 隔离且显式标注 open/close 的券商，跳过早于历史窗口开仓的孤立平仓
      let filtered = fills;
      if (account.broker === "exness") {
        const knownOpenPositions = new Set<string>();
        for (const row of stored) {
          if (row.positionId && row.positionEffect === "open")
            knownOpenPositions.add(row.positionId);
        }
        for (const fill of fills) {
          if (fill.positionId && fill.positionEffect === "open")
            knownOpenPositions.add(fill.positionId);
        }
        filtered = fills.filter((fill) => {
          if (
            fill.positionEffect === "close" &&
            fill.positionId &&
            !knownOpenPositions.has(fill.positionId)
          ) {
            dropped++;
            return false;
          }
          return true;
        });
      }

      const fresh = filtered.filter((fill) => !storedHashes.has(executionHash(fill)));
      const groupOf = (row: typeof executions.$inferSelect) =>
        row.groupKey ??
        (row.importMetadataJson
          ? (JSON.parse(row.importMetadataJson) as { group?: string }).group
          : undefined);
      const toEffect = (value: string | null | undefined): "open" | "close" | undefined =>
        value === "open" || value === "close" ? value : undefined;
      const keep = keepWithinHistory(
        stored.map((row) => ({
          ...row,
          side: row.side as "buy" | "sell",
          group: groupOf(row),
          positionEffect: toEffect(row.positionEffect),
        })),
        fresh.map((fill) => ({
          ...fill,
          group: fill.importMetadata?.group,
          positionEffect: positionEffects.get(fill),
        })),
        brokerQuantity,
        checked,
      );
      const kept = new Map([...keep].map(([index, quantity]) => [fresh[index]!, quantity]));
      const keepDropped = [...keep.values()].filter((quantity) => quantity < 1e-9).length;
      dropped += keepDropped;
      trimmed = keep.size - keepDropped;
      return filtered.flatMap((fill) => {
        const quantity = kept.get(fill);
        if (quantity === undefined) return [fill];
        if (quantity < 1e-9) return [];
        const fee = (fill.fee * quantity) / fill.quantity;
        return [{ ...fill, quantity, fee, hashQuantity: fill.quantity }];
      });
    };

    const equity = snapshot.accounts.reduce((total, a) => total + a.equity, 0);
    const hasBalance = snapshot.accounts.some((a) => typeof a.balance === "number");
    const balance = hasBalance
      ? snapshot.accounts.reduce((total, a) => total + (a.balance ?? a.equity), 0)
      : null;
    const positions = snapshot.accounts.flatMap((a) => a.positions);
    const durationMs = Math.max(0, Date.now() - startedMs);

    const result = db.transaction(
      (tx) => {
        if (statementTimeZone !== undefined) {
          const current = tx.select().from(accounts).where(eq(accounts.id, accountId)).get();
          requireValue(
            current &&
              isIbkrSyncAccount(current) &&
              current.credentialsEnc === account.credentialsEnc,
            "The IBKR connection changed during sync. Try again.",
          );
          assertIbkrSyncTimeZone(current, statementTimeZone);
        }

        const inserted = insertExecutions(accountId, withinHistory(timed), "sync");

        if (account.broker === "webull") {
          const optionFills = tx
            .select()
            .from(executions)
            .where(and(eq(executions.accountId, accountId), eq(executions.assetClass, "option")))
            .all()
            .map((row) => ({
              ...row,
              side: row.side as "buy" | "sell",
              positionEffect:
                row.positionEffect === "open" || row.positionEffect === "close"
                  ? row.positionEffect
                  : undefined,
            }));
          const expired = expiredOptionCloses(optionFills, syncedAt).map((fill) => ({
            ...fill,
            assetClass: "option" as const,
            price: 0,
            fee: 0,
          }));
          if (expired.length > 0) {
            inserted.inserted += insertExecutions(accountId, expired, "sync", undefined, {
              preserveFees: true,
            }).inserted;
          }
        }

        // 回填 Exness 订单止损/止盈（仅在尚未设置时写入，不覆盖用户修改）
        if (slTpByPosition.size > 0) {
          const acctTrades = tx
            .select({
              key: trades.key,
              positionId: trades.positionId,
              stopLoss: trades.stopLoss,
              profitTarget: trades.profitTarget,
            })
            .from(trades)
            .where(eq(trades.accountId, accountId))
            .all();
          for (const tr of acctTrades) {
            if (!tr.positionId) continue;
            const hint = slTpByPosition.get(tr.positionId);
            if (!hint) continue;
            const patch: Partial<typeof trades.$inferInsert> = {};
            if (tr.stopLoss === null && hint.stopLoss !== undefined) patch.stopLoss = hint.stopLoss;
            if (tr.profitTarget === null && hint.takeProfit !== undefined) {
              patch.profitTarget = hint.takeProfit;
            }
            if (Object.keys(patch).length > 0) {
              tx.update(trades).set(patch).where(eq(trades.key, tr.key)).run();
            }
          }
        }

        tx.update(accounts)
          .set({
            currency: finalCurrency,
            lastSyncAt: syncedAt,
            lastSyncStatus: "ok",
            lastSyncError: null,
            snapshotJson: JSON.stringify({
              equity,
              ...(balance !== null ? { balance } : {}),
              ...(primary?.cash !== undefined ? { cash: primary.cash } : {}),
              ...(primary?.usedMargin !== undefined ? { usedMargin: primary.usedMargin } : {}),
              ...(primary?.leverage ? { leverage: primary.leverage } : {}),
              positions,
              fetchedAt: snapshot.fetchedAt,
            }),
            ...(statementTimeZone !== undefined && inserted.inserted > 0
              ? { ibkrSyncTimeZone: statementTimeZone }
              : {}),
          })
          .where(eq(accounts.id, accountId))
          .run();

        tx.insert(syncLogs)
          .values({
            id: newId(),
            accountId,
            broker: account.broker,
            status: "ok",
            inserted: inserted.inserted,
            duplicates: inserted.duplicates,
            skipped: inserted.skipped + dropped + trimmed + untimed,
            equity,
            durationMs,
            error: null,
            startedAt,
            finishedAt: syncedAt,
          })
          .run();

        return inserted;
      },
      { behavior: "immediate" },
    );

    if (snapshot.nextCursor) {
      setBrokerState(CURSOR_SCOPE, accountId, { since: snapshot.nextCursor });
    }
    bumpDataRevision();

    if (dropped > 0) {
      result.skipped += dropped;
      if (result.skippedReasons.length < 5) {
        result.skippedReasons.push(
          `${dropped} 笔平仓成交对应的开仓早于券商可查询历史范围，已自动跳过。`,
        );
      }
    }
    if (trimmed > 0) {
      result.skipped += trimmed;
      if (result.skippedReasons.length < 5) {
        result.skippedReasons.push(`${trimmed} 笔平仓成交仅部分匹配到历史开仓，已仅保留覆盖部分。`);
      }
    }
    if (untimed > 0) {
      result.skipped += untimed;
      if (result.skippedReasons.length < 5) {
        result.skippedReasons.push(untimedFillsReason(untimed, statementTimeZone !== undefined));
      }
    }

    return {
      accountId,
      ...result,
      equity,
      balance,
      currency: finalCurrency,
      positions: positions.length,
      syncedAt,
      durationMs,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const finishedAt = nowIso();
    const durationMs = Math.max(0, Date.now() - startedMs);
    try {
      const stillExists = db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.id, accountId))
        .get();
      if (stillExists) {
        db.update(accounts)
          .set({ lastSyncStatus: "error", lastSyncError: message.slice(0, 500) })
          .where(eq(accounts.id, accountId))
          .run();
        db.insert(syncLogs)
          .values({
            id: newId(),
            accountId,
            broker: account.broker,
            status: "error",
            inserted: 0,
            duplicates: 0,
            skipped: 0,
            equity: null,
            durationMs,
            error: message.slice(0, 1000),
            startedAt,
            finishedAt,
          })
          .run();
      }
    } catch {
      /* ignore sync log failure */
    }
    throw error;
  }
}

export function listSyncLogs(accountId?: string, limit = 50) {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  if (accountId) {
    return db
      .select()
      .from(syncLogs)
      .where(eq(syncLogs.accountId, accountId))
      .orderBy(desc(syncLogs.finishedAt))
      .limit(safeLimit)
      .all();
  }
  return db.select().from(syncLogs).orderBy(desc(syncLogs.finishedAt)).limit(safeLimit).all();
}

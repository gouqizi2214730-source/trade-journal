import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fupanbook-exness-sync-"));
const prevDir = process.env.FUPANBOOK_DATA_DIR;
process.env.FUPANBOOK_DATA_DIR = tmp;
const dbMod = await import("@server/db");
const { roundPrice } = await import("@server/brokers/exness/market");
const { encryptJson } = await import("@server/services/crypto");
const { normalizeExnessDeals, exnessAdapter: liveAdapter } =
  await import("@server/brokers/exness/adapter");
const { syncAccount, listSyncLogs } = await import("@server/services/sync");

afterAll(() => {
  vi.restoreAllMocks();
  dbMod.closeDatabase();
  if (prevDir === undefined) delete process.env.FUPANBOOK_DATA_DIR;
  else process.env.FUPANBOOK_DATA_DIR = prevDir;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("normalizeExnessDeals & roundPrice", () => {
  it("rounds floating-point candle noise to point_digits", () => {
    expect(roundPrice(1.0971700000000002, 5)).toBe(1.09717);
    expect(roundPrice(2645.1200000000003, 2)).toBe(2645.12);
    expect(roundPrice(100.5, undefined)).toBe(100.5);
  });

  it("dedupes deal_id, attributes negative/positive swaps & admin_fee, isolates hedged positions, skips balance/dividend, and attaches SL/TP", () => {
    const deals = [
      // Duplicate open deal for position 100
      {
        deal: {
          deal_id: "d1",
          type: "open",
          create_time: "2026-06-01T08:00:00Z",
          position_id: "100",
          direction: "buy",
          instrument: "XAUUSD",
          volume: "0.10",
          price: "2300.00",
          commission: "-0.70",
        },
      },
      {
        deal: {
          deal_id: "d1",
          type: "open",
          create_time: "2026-06-01T08:00:00Z",
          position_id: "100",
          direction: "buy",
          instrument: "XAUUSD",
          volume: "0.10",
          price: "2300.00",
          commission: "-0.70",
        },
      },
      // Negative swap cost on position 100
      {
        deal: {
          deal_id: "d2",
          type: "swap_fee",
          create_time: "2026-06-01T21:00:00Z",
          position_id: "100",
          profit: { amount: "-1.50", currency: "USD" },
        },
      },
      // Admin fee on position 100
      {
        deal: {
          deal_id: "d2b",
          type: "admin_fee",
          create_time: "2026-06-01T21:05:00Z",
          position_id: "100",
          profit: { amount: "-0.30", currency: "USD" },
        },
      },
      // Close position 100 with reportedGrossPnl = +120.00
      {
        deal: {
          deal_id: "d3",
          type: "close",
          create_time: "2026-06-02T10:00:00Z",
          position_id: "100",
          direction: "sell",
          instrument: "XAUUSD",
          volume: "0.10",
          price: "2312.00",
          commission: "-0.70",
          profit: { amount: "120.00", currency: "USD" },
        },
      },
      // Hedged short position 101 overlapping in time with positive swap credit
      {
        deal: {
          deal_id: "d4",
          type: "open",
          create_time: "2026-06-01T09:00:00Z",
          position_id: "101",
          direction: "sell",
          instrument: "XAUUSD",
          volume: "0.05",
          price: "2305.00",
          commission: "0",
        },
      },
      {
        deal: {
          deal_id: "d5",
          type: "swap_fee",
          create_time: "2026-06-01T21:00:00Z",
          position_id: "101",
          profit: { amount: "0.80", currency: "USD" },
        },
      },
      {
        deal: {
          deal_id: "d6",
          type: "close",
          create_time: "2026-06-02T09:30:00Z",
          position_id: "101",
          direction: "buy",
          instrument: "XAUUSD",
          volume: "0.05",
          price: "2310.00",
          commission: "0",
          profit: { amount: "-25.00", currency: "USD" },
        },
      },
      // Non-trade ledger entries must be ignored
      {
        deal: {
          deal_id: "d7",
          type: "balance",
          create_time: "2026-06-01T00:00:00Z",
          profit: { amount: "1000.00", currency: "USD" },
        },
      },
      {
        deal: {
          deal_id: "d8",
          type: "dividend",
          create_time: "2026-06-01T00:01:00Z",
          profit: { amount: "5.00", currency: "USD" },
        },
      },
    ];

    const conditions = new Map([
      ["XAUUSD", { instrument: "XAUUSD", contract_size: 100, point_digits: 2 }],
    ]);
    const slTp = new Map([["100", { stopLoss: 2290, takeProfit: 2320 }]]);

    const fills = normalizeExnessDeals(deals, conditions, slTp);
    expect(fills).toHaveLength(4);

    const p100Open = fills.find((f) => f.externalId === "d1")!;
    const p100Close = fills.find((f) => f.externalId === "d3")!;
    expect(p100Open.groupKey).toBe("exness:pos:100");
    expect(p100Open.commission).toBeCloseTo(0.7, 6);
    expect(p100Open.fee).toBeCloseTo(0.7, 6);
    expect(p100Open.preserveFee).toBe(true);
    expect(p100Open.stopLoss).toBe(2290);
    expect(p100Open.takeProfit).toBe(2320);

    // close has commission 0.70 + admin 0.30 = 1.00, swap = -1.50 -> fee = 1.00 - (-1.50) = 2.50
    expect(p100Close.groupKey).toBe("exness:pos:100");
    expect(p100Close.reportedGrossPnl).toBe(120);
    expect(p100Close.commission).toBeCloseTo(1.0, 6);
    expect(p100Close.swap).toBeCloseTo(-1.5, 6);
    expect(p100Close.fee).toBeCloseTo(2.5, 6);

    const p101Close = fills.find((f) => f.externalId === "d6")!;
    expect(p101Close.groupKey).toBe("exness:pos:101");
    expect(p101Close.reportedGrossPnl).toBe(-25);
    expect(p101Close.swap).toBeCloseTo(0.8, 6);
    // positive swap credit lowers fee -> netPnl = -25 - (-0.8) = -24.2
    expect(p101Close.fee).toBeCloseTo(-0.8, 6);
  });
});

describe("syncAccount end-to-end with mocked Exness adapter", () => {
  it("persists executions, trades, auto-currency, SL/TP without overwriting user edits, sync_logs, and deduplicates concurrent syncs via mutex", async () => {
    const acctId = "acct-exness-1";
    dbMod.db
      .insert(dbMod.accounts)
      .values({
        id: acctId,
        name: "Exness 实盘",
        broker: "exness",
        kind: "sync",
        currency: "USD",
        initialBalance: 0,
        profitCalcMethod: "fifo",
        credentialsEnc: encryptJson({
          accountId: "555",
          apiKey: "exnsk-x",
          privateKey: "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
        }),
        autoSync: true,
        createdAt: "2026-06-01T00:00:00Z",
      })
      .run();

    let snapshotCalls = 0;
    vi.spyOn(liveAdapter, "fetchSnapshot").mockImplementation(async () => {
      snapshotCalls++;
      await new Promise((r) => setTimeout(r, 30));
      return {
        broker: "exness",
        fetchedAt: "2026-06-02T12:00:00Z",
        nextCursor: "2026-06-02T10:00:00Z",
        accounts: [
          {
            id: "555",
            name: "Exness #555",
            currency: "EUR",
            equity: 5116.8,
            balance: 5116.8,
            leverage: "1:500",
            positions: [],
            trades: [
              {
                symbol: "EURUSD",
                side: "buy",
                quantity: 1,
                price: 1.08,
                commission: 3.5,
                swap: 0,
                fee: 3.5,
                preserveFee: true,
                executedAt: "2026-06-01T08:00:00Z",
                assetClass: "forex",
                positionEffect: "open",
                externalId: "exness:e1",
                positionId: "700",
                groupKey: "exness:pos:700",
                multiplier: 100000,
                stopLoss: 1.075,
                takeProfit: 1.095,
              },
              {
                symbol: "EURUSD",
                side: "sell",
                quantity: 1,
                price: 1.09,
                commission: 3.5,
                swap: -2.0,
                fee: 5.5,
                preserveFee: true,
                executedAt: "2026-06-02T10:00:00Z",
                assetClass: "forex",
                positionEffect: "close",
                externalId: "exness:e2",
                positionId: "700",
                groupKey: "exness:pos:700",
                reportedGrossPnl: 120.0,
                multiplier: 100000,
                stopLoss: 1.075,
                takeProfit: 1.095,
              },
              // Orphan close (position 999 has no open) should be guarded/skipped
              {
                symbol: "EURUSD",
                side: "sell",
                quantity: 0.5,
                price: 1.09,
                fee: 0,
                preserveFee: true,
                executedAt: "2026-06-01T07:00:00Z",
                assetClass: "forex",
                positionEffect: "close",
                externalId: "exness:orphan",
                positionId: "999",
                groupKey: "exness:pos:999",
                reportedGrossPnl: 50,
              },
            ],
          },
        ],
      };
    });

    // Fire two concurrent syncs — mutex should share one in-flight call
    const [r1, r2] = await Promise.all([syncAccount(acctId), syncAccount(acctId)]);
    expect(snapshotCalls).toBe(1);
    expect(r1.inserted).toBe(2);
    expect(r2.inserted).toBe(2);

    const acct = dbMod.db.select().from(dbMod.accounts).where(eq(dbMod.accounts.id, acctId)).get()!;
    expect(acct.currency).toBe("EUR"); // auto-detected on first sync
    expect(acct.lastSyncStatus).toBe("ok");

    const tradeRows = dbMod.db
      .select()
      .from(dbMod.trades)
      .where(eq(dbMod.trades.accountId, acctId))
      .all();
    expect(tradeRows).toHaveLength(1);
    const t = tradeRows[0]!;
    expect(t.grossPnl).toBeCloseTo(120, 6);
    expect(t.fees).toBeCloseTo(9, 6); // 3.5 + 3.5 - (-2.0)
    expect(t.netPnl).toBeCloseTo(111, 6); // 120 - 9
    expect(t.commissionTotal).toBeCloseTo(7, 6);
    expect(t.swapTotal).toBeCloseTo(-2, 6);
    expect(t.positionId).toBe("700");
    expect(t.stopLoss).toBe(1.075);
    expect(t.profitTarget).toBe(1.095);

    // User manually changes stopLoss — subsequent sync must NOT overwrite it
    dbMod.db.update(dbMod.trades).set({ stopLoss: 1.072 }).where(eq(dbMod.trades.key, t.key)).run();

    await syncAccount(acctId);
    const afterResync = dbMod.db
      .select()
      .from(dbMod.trades)
      .where(eq(dbMod.trades.key, t.key))
      .get()!;
    expect(afterResync.stopLoss).toBe(1.072);

    const logs = listSyncLogs(acctId, 10);
    expect(logs.length).toBeGreaterThanOrEqual(2);
    expect(logs[0]!.status).toBe("ok");

    dbMod.closeDatabase();
  });
});

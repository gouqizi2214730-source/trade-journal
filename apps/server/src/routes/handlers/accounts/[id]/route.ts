import { eq } from "drizzle-orm";
import { accounts, db, executions, trades } from "@server/db";
import { deleteBrokerState, deleteOAuthToken } from "@server/db/state";
import { bad, handler, ok, requireValue } from "@server/services/api";
import { decryptJson } from "@server/services/crypto";
import { rebuildAccount } from "@server/services/rebuild";
import { hasSyncedExecutions, isIbkrSyncAccount } from "@server/services/ibkr-sync-timezone";

type Params = { params: Promise<{ id: string }> };

interface PatchBody {
  name?: string;
  broker?: string;
  currency?: string;
  initialBalance?: number;
  profitCalcMethod?: "fifo" | "lifo" | "wavg";
  autoSync?: boolean;
}

export const PATCH = handler(async (request: Request, { params }: Params) => {
  const { id } = await params;
  const account = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!account) return bad("Account not found", 404);

  const body = (await request.json()) as PatchBody;
  const patch: Partial<typeof accounts.$inferInsert> = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.broker !== undefined) patch.broker = body.broker;
  if (body.currency !== undefined) patch.currency = body.currency;
  if (body.initialBalance !== undefined) patch.initialBalance = body.initialBalance;
  if (body.autoSync !== undefined) patch.autoSync = body.autoSync;
  if (body.profitCalcMethod !== undefined) patch.profitCalcMethod = body.profitCalcMethod;

  db.transaction(
    () => {
      const current = db.select().from(accounts).where(eq(accounts.id, id)).get();
      requireValue(current, "Account not found.");
      if (
        body.broker !== undefined &&
        body.broker !== current.broker &&
        isIbkrSyncAccount(current)
      ) {
        requireValue(
          !hasSyncedExecutions(id),
          "An IBKR account with synced history cannot change brokers. Connect a separate account to preserve its timestamp history.",
        );
      }
      if (Object.keys(patch).length > 0) {
        db.update(accounts).set(patch).where(eq(accounts.id, id)).run();
      }
      // A new profit-calc method changes per-exit attribution — recompute.
      if (body.profitCalcMethod && body.profitCalcMethod !== current.profitCalcMethod) {
        rebuildAccount(id);
      }
    },
    { behavior: "immediate" },
  );
  return ok({ updated: true });
});

export const DELETE = handler(async (_request: Request, { params }: Params) => {
  const { id } = await params;
  const existing = db.select().from(accounts).where(eq(accounts.id, id)).get();
  let oauthRef: string | null = null;
  if (existing?.broker === "longbridge" && existing.credentialsEnc) {
    try {
      const creds = decryptJson<Record<string, string>>(existing.credentialsEnc);
      oauthRef = creds.oauthRef || creds.zhOAuth || null;
    } catch {
      oauthRef = null;
    }
  }
  db.transaction((tx) => {
    tx.delete(trades).where(eq(trades.accountId, id)).run();
    tx.delete(executions).where(eq(executions.accountId, id)).run();
    tx.delete(accounts).where(eq(accounts.id, id)).run();
  });
  deleteBrokerState("sync:cursor", id);
  if (oauthRef) deleteOAuthToken(oauthRef);
  return ok({ deleted: true });
});

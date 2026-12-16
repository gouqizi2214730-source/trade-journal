/**
 * 券商运行时状态（broker_state）与加密 OAuth 令牌（oauth_tokens）存取辅助。
 */
import { and, eq } from "drizzle-orm";
import { brokerState, db, oauthTokens } from "./index";
import { decryptJson, encryptJson } from "@server/services/crypto";

export function getBrokerState<T>(scope: string, stateKey: string): T | null {
  const row = db
    .select({ valueJson: brokerState.valueJson })
    .from(brokerState)
    .where(and(eq(brokerState.scope, scope), eq(brokerState.stateKey, stateKey)))
    .get();
  if (!row) return null;
  try {
    return JSON.parse(row.valueJson) as T;
  } catch {
    return null;
  }
}

export function setBrokerState(scope: string, stateKey: string, value: unknown): void {
  const updatedAt = new Date().toISOString();
  const valueJson = JSON.stringify(value);
  db.insert(brokerState)
    .values({ scope, stateKey, valueJson, updatedAt })
    .onConflictDoUpdate({
      target: [brokerState.scope, brokerState.stateKey],
      set: { valueJson, updatedAt },
    })
    .run();
}

export function deleteBrokerState(scope: string, stateKey?: string): void {
  if (stateKey === undefined) {
    db.delete(brokerState).where(eq(brokerState.scope, scope)).run();
  } else {
    db.delete(brokerState)
      .where(and(eq(brokerState.scope, scope), eq(brokerState.stateKey, stateKey)))
      .run();
  }
}

export function getOAuthToken<T>(id: string): T | null {
  const row = db
    .select({ payloadEnc: oauthTokens.payloadEnc })
    .from(oauthTokens)
    .where(eq(oauthTokens.id, id))
    .get();
  if (!row) return null;
  return decryptJson<T>(row.payloadEnc);
}

export function hasOAuthToken(id: string): boolean {
  return Boolean(
    db.select({ id: oauthTokens.id }).from(oauthTokens).where(eq(oauthTokens.id, id)).get(),
  );
}

export function saveOAuthToken(id: string, provider: string, payload: unknown): void {
  const updatedAt = new Date().toISOString();
  const payloadEnc = encryptJson(payload);
  db.insert(oauthTokens)
    .values({ id, provider, payloadEnc, updatedAt })
    .onConflictDoUpdate({
      target: oauthTokens.id,
      set: { provider, payloadEnc, updatedAt },
    })
    .run();
}

export function deleteOAuthToken(id: string): void {
  db.delete(oauthTokens).where(eq(oauthTokens.id, id)).run();
}

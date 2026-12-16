import { and, asc, eq, isNotNull } from "drizzle-orm";
import type { MarketConnection } from "@fupanbook/shared/market-data";
import { MARKET_PROVIDERS, providerInfo } from "@fupanbook/shared/market-providers";
import {
  ExnessConfigError,
  ExnessKeyError,
  loadExnessPrivateKey,
  normalizeExnessConfig,
} from "@server/brokers";
import { accounts, db } from "@server/db";
import { decryptJson, encryptJson } from "@server/services/crypto";
import { deleteSetting, getSetting, setSetting } from "@server/services/settings";
import { alpaca } from "./alpaca";
import { bybitKline } from "./bybit";
import { csvDatasets, marketCsv } from "./csv";
import { exnessKline } from "./exness";
import { londonStrategicEdge } from "./london-strategic-edge";
import { oanda } from "./oanda";
import { MarketDataError, type MarketDataProvider } from "./provider";
import { binance, coinbase } from "./public-crypto";

const orderIndex = (id: string) => {
  const i = MARKET_PROVIDERS.findIndex((p) => p.id === id);
  return i === -1 ? 999 : i;
};

const providers: MarketDataProvider[] = [
  exnessKline,
  bybitKline,
  binance,
  coinbase,
  oanda,
  alpaca,
  londonStrategicEdge,
  marketCsv,
].sort((a, b) => orderIndex(a.id) - orderIndex(b.id));

export const providerFor = (id: string): MarketDataProvider => {
  const provider = providers.find((entry) => entry.id === id);
  if (!provider) throw new MarketDataError("Choose an available market data provider.");
  return provider;
};

const settingKey = (id: string) => `marketData:${id}:keyEnc`;

const environment = (id: string) => {
  const fields = providerInfo(id)!.fields;
  const managed = fields.some((field) => process.env[field.environmentKey]?.trim());
  const values = Object.fromEntries(
    fields.map((field) => [
      field.key,
      process.env[field.environmentKey]?.trim() || field.defaultValue || "",
    ]),
  );
  const complete = fields.every((field) => Boolean(field.optional || values[field.key]));
  return { managed, values, complete };
};

/** 查找可复用的已连接 Exness 券商账户凭据（优先匹配指定 accountId） */
function findLinkedExnessCredentials(preferredAccountId?: string): string | null {
  if (preferredAccountId) {
    const exact = db
      .select({ credentialsEnc: accounts.credentialsEnc, broker: accounts.broker })
      .from(accounts)
      .where(
        and(
          eq(accounts.id, preferredAccountId),
          eq(accounts.broker, "exness"),
          isNotNull(accounts.credentialsEnc),
        ),
      )
      .get();
    if (exact?.credentialsEnc) {
      try {
        return JSON.stringify(decryptJson<Record<string, string>>(exact.credentialsEnc));
      } catch {
        return null;
      }
    }
  }
  const any = db
    .select({ credentialsEnc: accounts.credentialsEnc, archivedAt: accounts.archivedAt })
    .from(accounts)
    .where(and(eq(accounts.broker, "exness"), isNotNull(accounts.credentialsEnc)))
    .orderBy(asc(accounts.createdAt))
    .all()
    .sort((a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)))[0];
  if (!any?.credentialsEnc) return null;
  try {
    return JSON.stringify(decryptJson<Record<string, string>>(any.credentialsEnc));
  } catch {
    return null;
  }
}

export const connections = (): MarketConnection[] =>
  providers.map((provider) => {
    const info = providerInfo(provider.id)!;
    if (info.mode === "csv") {
      const configured = csvDatasets().length > 0;
      return {
        id: provider.id,
        name: provider.name,
        configured,
        source: configured ? "uploaded" : null,
      };
    }
    if (info.mode === "public") {
      const configured = getSetting(settingKey(provider.id)) === "enabled";
      return {
        id: provider.id,
        name: provider.name,
        configured,
        source: configured ? "public" : null,
      };
    }
    const env = environment(provider.id);
    if (env.managed) {
      return {
        id: provider.id,
        name: provider.name,
        configured: env.complete,
        source: "environment",
      };
    }
    if (getSetting(settingKey(provider.id))) {
      return { id: provider.id, name: provider.name, configured: true, source: "saved" };
    }
    if (provider.id === "exness" && findLinkedExnessCredentials()) {
      return { id: provider.id, name: provider.name, configured: true, source: "account" };
    }
    return { id: provider.id, name: provider.name, configured: false, source: null };
  });

export function connectionKey(id: string, preferredAccountId?: string): string {
  providerFor(id);
  const info = providerInfo(id)!;
  if (info.mode === "csv") return "";
  if (info.mode === "public") {
    if (getSetting(settingKey(id)) !== "enabled")
      throw new MarketDataError("Enable this public market data source in Settings first.");
    return "";
  }
  const env = environment(id);
  if (env.managed) {
    if (!env.complete)
      throw new MarketDataError("Complete all market data credentials in the server environment.");
    return id === "london-strategic-edge" ? env.values.apiKey! : JSON.stringify(env.values);
  }
  // Exness 交易回放优先使用该交易所属 Exness 账户的只读凭据，其次使用设置页单独保存的凭据
  if (id === "exness" && preferredAccountId) {
    const linked = findLinkedExnessCredentials(preferredAccountId);
    if (linked) return linked;
  }
  const saved = getSetting(settingKey(id));
  if (saved) {
    try {
      return decryptJson<string>(saved);
    } catch {
      throw new MarketDataError(
        "Could not unlock the saved market data key. Save it again in Settings.",
      );
    }
  }
  if (id === "exness") {
    const linked = findLinkedExnessCredentials();
    if (linked) return linked;
  }
  throw new MarketDataError("Add a market data API key in Settings first.");
}

export function saveConnection(id: string, key: string | null) {
  providerFor(id);
  const info = providerInfo(id)!;
  if (info.mode === "csv")
    throw new MarketDataError("Manage CSV files in the market data upload section.");
  if (environment(id).managed)
    throw new MarketDataError(
      "This connection is managed by the server environment. Update it there.",
    );
  if (key === null) deleteSetting(settingKey(id));
  else setSetting(settingKey(id), info.mode === "public" ? "enabled" : encryptJson(key));
}

export function validateCredentials(id: string, input: unknown): string {
  const info = providerInfo(id)!;
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new MarketDataError("Enter the required connection fields.");
  const values: Record<string, string> = {};
  for (const field of info.fields) {
    const raw = (input as Record<string, unknown>)[field.key] ?? field.defaultValue ?? "";
    if (typeof raw !== "string") {
      throw new MarketDataError(`Enter a valid ${field.label.toLowerCase()}.`);
    }
    const value = raw.trim();
    if (!value) {
      if (field.optional) {
        values[field.key] = "";
        continue;
      }
      throw new MarketDataError(`Enter a valid ${field.label.toLowerCase()}.`);
    }
    // 允许 PEM 私钥包含 \r 和 \n，禁止其他控制字符
    const badCtrl = field.multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f]/ : /[\x00-\x1f]/;
    const maxLen = field.multiline ? 8192 : 4096;
    if (
      value.length > maxLen ||
      badCtrl.test(value) ||
      (field.options && !field.options.some((option) => option.value === value))
    ) {
      throw new MarketDataError(`Enter a valid ${field.label.toLowerCase()}.`);
    }
    values[field.key] = value;
  }
  if (id === "oanda" && !/^[0-9-]{3,80}$/.test(values.accountId!)) {
    throw new MarketDataError("Enter your OANDA v20 account ID.");
  }
  if (id === "exness") {
    try {
      const normalized = normalizeExnessConfig(values);
      loadExnessPrivateKey(normalized.privateKey);
      return JSON.stringify(normalized);
    } catch (err) {
      if (err instanceof ExnessConfigError || err instanceof ExnessKeyError) {
        throw new MarketDataError(err.message);
      }
      throw err;
    }
  }
  return id === "london-strategic-edge" ? values.apiKey! : JSON.stringify(values);
}

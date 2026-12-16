/**
 * 复盘本统一券商注册表。
 * 整合 Exness（原生官方 API）、Bybit（V5 成交扩展）、长桥（OAuth 2.0）
 * 以及 @luxalgo/broker-sdk 提供的全部其余券商。
 */
import {
  connect as sdkConnect,
  listBrokers as sdkListBrokers,
  type BrokerId,
  type BrokerInfo,
} from "@luxalgo/broker-sdk";
import { createBybitAdapter } from "./bybit";
import { exnessAdapter } from "./exness/adapter";
import { longbridgeAdapter } from "./longbridge/client";
import type { BrokerAdapter, BrokerDescriptor, BrokerSnapshot, BrokerSyncContext } from "./types";

const wrapSdkBroker = (info: BrokerInfo): BrokerAdapter => ({
  descriptor: {
    id: info.id,
    displayName: info.displayName,
    priority: 100,
    authMode: "credentials",
    supportsBars: Boolean(info.supportsBars),
    supportsLocation: false,
    credentials: info.credentials.map((c) => ({
      key: c.key,
      label: c.label,
      secret: Boolean(c.secret),
      optional: /optional/i.test(c.label),
    })),
    readOnlySetup: info.readOnlySetup,
  },
  async fetchSnapshot(ctx: BrokerSyncContext): Promise<BrokerSnapshot> {
    const connection = sdkConnect({
      broker: info.id as BrokerId,
      credentials: ctx.credentials,
      ...(ctx.historySince !== undefined ? { historySince: ctx.historySince } : {}),
      ...(ctx.statementTimeZone !== undefined ? { statementTimeZone: ctx.statementTimeZone } : {}),
      ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
      ...(ctx.onCredentialsRotated ? { onCredentialsRotated: ctx.onCredentialsRotated } : {}),
    } as Parameters<typeof sdkConnect>[0]);
    const snapshot = (await connection.fetchSnapshot()) as unknown as BrokerSnapshot;
    return snapshot;
  },
});

let cachedAdapters: Map<string, BrokerAdapter> | null = null;

const loadAdapters = (): Map<string, BrokerAdapter> => {
  if (cachedAdapters) return cachedAdapters;
  const map = new Map<string, BrokerAdapter>();
  map.set("exness", exnessAdapter);
  map.set("longbridge", longbridgeAdapter);
  for (const sdkInfo of sdkListBrokers()) {
    if ((sdkInfo.id as string) === "bybit") {
      map.set("bybit", createBybitAdapter(sdkInfo));
    } else if (!map.has(sdkInfo.id)) {
      map.set(sdkInfo.id, wrapSdkBroker(sdkInfo));
    }
  }
  cachedAdapters = map;
  return map;
};

export const listBrokerDescriptors = (): BrokerDescriptor[] =>
  [...loadAdapters().values()]
    .map((a) => a.descriptor)
    .sort(
      (a, b) =>
        (a.priority ?? 100) - (b.priority ?? 100) ||
        a.displayName.localeCompare(b.displayName, "zh-CN"),
    );

export const getBrokerAdapter = (brokerId: string): BrokerAdapter | undefined =>
  loadAdapters().get(brokerId);

/** 兼容旧调用与测试注入 */
export const registerBrokerAdapter = (adapter: BrokerAdapter): void => {
  loadAdapters().set(adapter.descriptor.id, adapter);
};

export const resetBrokerRegistry = (): void => {
  cachedAdapters = null;
};

/**
 * 复盘本统一券商适配器契约。
 *
 * 所有自定义券商（Exness、Bybit、长桥）以及 @luxalgo/broker-sdk 包装器均实现同一接口，
 * 支持外汇/黄金/CFD 精确盈亏（reportedGrossPnl）、独立佣金与隔夜息、锁仓持仓隔离（positionId/groupKey）、
 * 原生成交 ID 去重、以及订单止损/止盈回填。
 */
import type { AssetClass } from "@fupanbook/core";

export type BrokerCredentials = Record<string, string>;

export interface BrokerCredentialField {
  key: string;
  label: string;
  secret?: boolean;
  optional?: boolean;
  multiline?: boolean;
  placeholder?: string;
  hint?: string;
  defaultValue?: string;
  fileAccept?: string;
  options?: { value: string; label: string }[];
}

export interface BrokerDescriptor {
  id: string;
  displayName: string;
  credentials: BrokerCredentialField[];
  readOnlySetup: string;
  supportsBars: boolean;
  /** 认证模式：默认 api-key；长桥支持 oauth */
  authMode?: "credentials" | "oauth";
  /** 是否支持入场位置自动标注 */
  supportsLocation?: boolean;
  /** 推荐排序（越小越靠前） */
  priority?: number;
}

export interface BrokerPosition {
  symbol: string;
  quantity: number;
  marketValue?: number;
  averageEntryPrice?: number;
  assetClass?: string;
  positionSide?: "long" | "short" | string;
  positionId?: string;
  commission?: number;
  swap?: number;
}

export interface BrokerFill {
  symbol: string;
  side: "buy" | "sell";
  quantity: number;
  price: number;
  /** 净费用成本（commission - swap；正数表示总成本支出） */
  fee?: number;
  /** 独立佣金（正数表示支出） */
  commission?: number;
  /** 独立隔夜息/资金费（负数表示支出，正数表示收入） */
  swap?: number;
  /** 是否保留原始费用（不应用账户默认手续费规则） */
  preserveFee?: boolean;
  executedAt?: string;
  assetClass?: AssetClass | "cash" | string;
  /** 对冲方向（如 Binance 双向持仓 long/short） */
  positionSide?: string;
  positionEffect?: "open" | "close";
  /** 券商原生成交 ID */
  externalId?: string;
  /** 券商原生持仓 ID（用于外汇/CFD 锁仓隔离） */
  positionId?: string;
  /** 显式撮合分组键（默认按 positionId 生成） */
  groupKey?: string;
  /** 券商直接回报的毛盈亏（账户币种） */
  reportedGrossPnl?: number;
  /** 合约乘数/合约规模 */
  multiplier?: number;
  /** 关联订单的止损/止盈参考价（仅在用户未手动设置时回填） */
  stopLoss?: number;
  takeProfit?: number;
}

export interface BrokerSnapshotAccount {
  id: string;
  name: string;
  currency: string;
  equity: number;
  balance?: number;
  cash?: number;
  usedMargin?: number;
  leverage?: string;
  positions: BrokerPosition[];
  trades: BrokerFill[];
}

export interface BrokerSnapshot {
  broker: string;
  fetchedAt: string;
  accounts: BrokerSnapshotAccount[];
  /** 可选：本次同步覆盖的最新游标时间（ISO 8601） */
  nextCursor?: string;
}

export interface BrokerSyncContext {
  accountId: string;
  credentials: BrokerCredentials;
  /** 账户上次成功同步的增量起始时间（ISO 8601） */
  since?: string | null;
  /** 上游 SDK 兼容的 30 天回看起始时间 */
  historySince?: string;
  /** IBKR Flex 账单时区 */
  statementTimeZone?: string;
  /** 自定义 fetch（如 IBKR Flex 过滤汇总行） */
  fetch?: typeof globalThis.fetch;
  /** 令牌自动轮换回调 */
  onCredentialsRotated?: (next: BrokerCredentials) => void;
}

export interface BrokerTestResult {
  ok: true;
  accountName?: string;
  currency?: string;
  equity?: number;
  balance?: number;
  leverage?: string;
  detail?: string;
}

export interface BrokerAdapter {
  readonly descriptor: BrokerDescriptor;
  fetchSnapshot(ctx: BrokerSyncContext): Promise<BrokerSnapshot>;
  testConnection?(credentials: BrokerCredentials): Promise<BrokerTestResult>;
}

/**
 * 数据库枚举值的中文展示映射（替代旧版 MutationObserver 文本替换）。
 */

export const DIRECTION_LABELS: Record<string, string> = {
  long: "做多",
  short: "做空",
  LONG: "做多",
  SHORT: "做空",
  buy: "买入",
  sell: "卖出",
};

export const STATUS_LABELS: Record<string, string> = {
  win: "盈利",
  loss: "亏损",
  breakeven: "保本",
  open: "持仓中",
  WIN: "盈利",
  LOSS: "亏损",
  BE: "保本",
};

export const ACCOUNT_KIND_LABELS: Record<string, string> = {
  sync: "券商同步",
  broker: "券商同步",
  import: "文件导入",
  manual: "手动录入",
  demo: "演示",
};

export const ASSET_CLASS_LABELS: Record<string, string> = {
  forex: "外汇",
  cfd: "差价合约",
  crypto: "加密货币",
  equity: "股票",
  futures: "期货",
  option: "期权",
  other: "其他",
};

export const WEEKDAY_LABELS: Record<string, string> = {
  Sun: "周日",
  Mon: "周一",
  Tue: "周二",
  Wed: "周三",
  Thu: "周四",
  Fri: "周五",
  Sat: "周六",
};

export const PHASE_LABELS: Record<string, string> = {
  "Before trading": "盘前",
  "During trading": "盘中",
  "After trading": "盘后",
};

export const labelDirection = (value: string | null | undefined) =>
  (value && DIRECTION_LABELS[value]) || value || "";

export const labelStatus = (value: string | null | undefined) =>
  (value && STATUS_LABELS[value]) || value || "";

export const labelAccountKind = (value: string | null | undefined) =>
  (value && ACCOUNT_KIND_LABELS[value]) || value || "";

export const labelAssetClass = (value: string | null | undefined) =>
  (value && ASSET_CLASS_LABELS[value]) || value || "";

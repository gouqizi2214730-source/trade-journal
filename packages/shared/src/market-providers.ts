import type { Resolution } from "./market-data";

export interface CredentialField {
  key: string;
  label: string;
  environmentKey: string;
  options?: { value: string; label: string }[];
  defaultValue?: string;
  optional?: boolean;
  multiline?: boolean;
  secret?: boolean;
  placeholder?: string;
}

export interface ProviderInfo {
  id: string;
  name: string;
  mode: "credentials" | "public" | "csv";
  description: string;
  symbolHint: string;
  fields: CredentialField[];
  datasets?: { value: string; label: string }[];
  resolutions?: Resolution[];
}

export const MARKET_PROVIDERS: ProviderInfo[] = [
  {
    id: "exness",
    name: "Exness",
    mode: "credentials",
    description:
      "Exness 官方 Trader API 历史 Bid K 线（外汇、黄金、原油、加密货币 CFD；成交量为 Tick 计数）。若你已在「账户」连接 Exness 同步账户，将自动复用其只读凭据，无需重复填写。",
    symbolHint: "使用 Exness 品种代码，例如 XAUUSD、EURUSD、BTCUSD（股票与指数暂不支持）。",
    fields: [
      {
        key: "accountId",
        label: "Exness 交易账户 ID",
        environmentKey: "EXNESS_ACCOUNT_ID",
        secret: false,
        placeholder: "例如：123456789",
      },
      {
        key: "apiKey",
        label: "API Key",
        environmentKey: "EXNESS_API_KEY",
        secret: false,
        placeholder: "例如：exnsk-...",
      },
      {
        key: "privateKey",
        label: "Ed25519 私钥",
        environmentKey: "EXNESS_PRIVATE_KEY",
        secret: true,
        multiline: true,
        placeholder: "粘贴 128 位十六进制密钥、PKCS#8 PEM 或 Base64",
      },
      {
        key: "gatewayUrl",
        label: "网关地址",
        environmentKey: "EXNESS_GATEWAY_URL",
        defaultValue: "https://api.exness.com",
        optional: true,
        secret: false,
        placeholder: "https://api.exness.com",
      },
    ],
  },
  {
    id: "bybit",
    name: "Bybit",
    mode: "public",
    description:
      "Bybit 公开 K 线（USDT/USDC 永续，含股票永续；现货代码加 .SPOT 后缀），无需 API 密钥，已收盘 K 线自动缓存到本地 SQLite。",
    symbolHint: "永续直接用 BTCUSDT、ETHUSDT；现货用 ETHUSDT.SPOT。",
    fields: [],
  },
  {
    id: "binance",
    name: "Binance",
    mode: "public",
    description: "Binance 公开现货 K 线，无需 API 密钥。",
    symbolHint: "现货交易对如 BTCUSDT、ETHUSDT。",
    fields: [],
  },
  {
    id: "coinbase",
    name: "Coinbase",
    mode: "public",
    description: "Coinbase Exchange 公开现货 K 线，无需 API 密钥。",
    symbolHint: "使用 Coinbase 产品代码，如 BTC-USD、ETH-USD。",
    fields: [],
  },
  {
    id: "oanda",
    name: "OANDA",
    mode: "credentials",
    description: "OANDA v20 外汇与 CFD 中间价 K 线，按 UTC 对齐，成交量为 Tick 计数。",
    symbolHint: "使用 OANDA 品种格式，如 EUR_USD、XAU_USD。",
    fields: [
      { key: "apiKey", label: "Access token", environmentKey: "OANDA_API_TOKEN" },
      { key: "accountId", label: "v20 account ID", environmentKey: "OANDA_ACCOUNT_ID" },
      {
        key: "environment",
        label: "Environment",
        environmentKey: "OANDA_ENVIRONMENT",
        defaultValue: "practice",
        options: [
          { value: "practice", label: "Practice" },
          { value: "live", label: "Live" },
        ],
      },
    ],
  },
  {
    id: "alpaca",
    name: "Alpaca",
    mode: "credentials",
    description: "美股与加密货币历史 K 线（IEX / SIP / Crypto）。",
    symbolHint: "美股：AAPL；加密货币：BTC/USD（需选 Crypto 数据集）。",
    fields: [
      { key: "apiKey", label: "Key ID", environmentKey: "ALPACA_API_KEY" },
      { key: "secretKey", label: "Secret key", environmentKey: "ALPACA_SECRET_KEY" },
    ],
    datasets: [
      { value: "", label: "选择数据源" },
      { value: "iex", label: "IEX stocks" },
      { value: "sip", label: "SIP stocks" },
      { value: "crypto", label: "Crypto (US)" },
    ],
  },
  {
    id: "london-strategic-edge",
    name: "London Strategic Edge",
    mode: "credentials",
    description: "历史 K 线数据，支持股票、ETF、期货与外汇。",
    symbolHint: "使用数据源原始品种代码。",
    fields: [{ key: "apiKey", label: "API key", environmentKey: "LSE_API_KEY" }],
  },
  {
    id: "market-csv",
    name: "Market data CSV",
    mode: "csv",
    description: "本地上传的 OHLCV K 线 CSV 文件。",
    symbolHint: "使用上传文件记录的品种与周期。",
    fields: [],
  },
];

export const providerInfo = (id: string) => MARKET_PROVIDERS.find((item) => item.id === id);

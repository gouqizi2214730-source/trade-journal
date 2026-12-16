/**
 * 复盘本统一网络代理与 HTTP 调度层。
 *
 * Node.js 内置 fetch 默认忽略 HTTP_PROXY / HTTPS_PROXY。
 * 服务启动时通过 undici 的 EnvHttpProxyAgent / ProxyAgent 安装全局 Dispatcher，
 * 使 Exness、Bybit、长桥、行情源、AI 复盘等所有出站请求统一走系统代理，
 * 同时自动绕过 127.0.0.1 / localhost，并支持代理鉴权与运行时切换。
 */
import { EnvHttpProxyAgent, ProxyAgent, Agent, setGlobalDispatcher, type Dispatcher } from "undici";

export interface ProxyStatus {
  enabled: boolean;
  httpProxy: string | null;
  httpsProxy: string | null;
  noProxy: string;
}

const DEFAULT_NO_PROXY = "localhost,127.0.0.1,::1";
let currentStatus: ProxyStatus = {
  enabled: false,
  httpProxy: null,
  httpsProxy: null,
  noProxy: DEFAULT_NO_PROXY,
};

const redactProxyUrl = (raw: string | undefined): string | null => {
  if (!raw?.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.username || u.password) {
      u.username = "***";
      u.password = "***";
    }
    return u.toString().replace(/\/$/, "");
  } catch {
    return raw.trim();
  }
};

const normalizeProxy = (raw: string | undefined): string | undefined => {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
};

const mergeNoProxy = (raw: string | undefined): string => {
  const items = new Set(
    [DEFAULT_NO_PROXY, raw ?? ""]
      .join(",")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  return [...items].join(",");
};

/**
 * 安装全局 HTTP/HTTPS 代理调度器。
 * 优先级：显式参数 > 环境变量（HTTPS_PROXY / HTTP_PROXY / https_proxy / http_proxy）。
 */
export function configureGlobalProxy(override?: {
  proxyUrl?: string | null;
  noProxy?: string | null;
}): ProxyStatus {
  const explicit =
    override?.proxyUrl !== undefined ? normalizeProxy(override.proxyUrl ?? "") : undefined;
  const httpProxy =
    override?.proxyUrl !== undefined
      ? explicit
      : normalizeProxy(process.env.HTTP_PROXY ?? process.env.http_proxy);
  const httpsProxy =
    override?.proxyUrl !== undefined
      ? explicit
      : normalizeProxy(process.env.HTTPS_PROXY ?? process.env.https_proxy ?? httpProxy);
  const noProxy = mergeNoProxy(
    override?.noProxy ?? process.env.NO_PROXY ?? process.env.no_proxy ?? "",
  );

  let dispatcher: Dispatcher;
  if (httpProxy || httpsProxy) {
    dispatcher =
      httpProxy && httpsProxy && httpProxy === httpsProxy && !noProxy
        ? new ProxyAgent({ uri: httpsProxy, connect: { timeout: 15_000 } })
        : new EnvHttpProxyAgent({
            httpProxy,
            httpsProxy,
            noProxy,
            connect: { timeout: 15_000 },
          });
  } else {
    dispatcher = new Agent({ connect: { timeout: 15_000 }, pipelining: 1 });
  }

  setGlobalDispatcher(dispatcher);
  currentStatus = {
    enabled: Boolean(httpProxy || httpsProxy),
    httpProxy: redactProxyUrl(httpProxy),
    httpsProxy: redactProxyUrl(httpsProxy),
    noProxy,
  };
  return currentStatus;
}

export const getProxyStatus = (): ProxyStatus => ({ ...currentStatus });

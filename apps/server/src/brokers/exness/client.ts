/**
 * Exness Trader API 只读 REST 客户端（严格仅暴露 GET）。
 *
 * 安全与可靠性约束：
 * 1. 只读边界：不提供 POST / PATCH / DELETE 方法，绝不发送下单或改撤单请求。
 * 2. 域名固定：网关与发现到的 Access Point 均校验为 https://*.exness.com 或 https://*.exness-api.com，
 *    且设置 redirect: "error"，防止签名头被重定向转发至第三方。
 * 3. Access Point 发现缓存：通过 /v1/trading/access-point 解析后写入内存与 SQLite broker_state（6 小时 TTL），
 *    避免触发 AUTH_RATE_LIMIT（1003）。
 * 4. 非对称时钟偏移校准：Exness 要求 0 <= server_now_ms - signed_timestamp_ms <= 3000，
 *    从响应 Date 头维护时钟偏移并施加轻微过去余量，遇到 1000/1001 或时间戳超差时校准后重试一次。
 * 5. WAF/HTML 识别与 429 有界重试。
 */
import type { KeyObject } from "node:crypto";
import { deleteBrokerState, getBrokerState, setBrokerState } from "@server/db/state";
import { buildExnessSignedHeaders, loadExnessPrivateKey } from "./signing";

export const EXNESS_DEFAULT_GATEWAY = "https://api.exness.com";
export const EXNESS_ALT_GATEWAY = "https://api.exness-api.com";
export const EXNESS_TRUSTED_SUFFIXES = ["exness.com", "exness-api.com"] as const;

const ACCESS_POINT_PATH = "/v1/trading/access-point";
const ACCESS_POINT_TTL_MS = 6 * 3_600_000;
const CLOCK_SAFETY_MARGIN_MS = 500;
const MAX_RETRY_AFTER_MS = 3_000;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]{1,64}$/;
const STATE_SCOPE = "exness";

export class ExnessConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExnessConfigError";
  }
}

export class ExnessApiError extends Error {
  constructor(
    message: string,
    public readonly options: {
      status?: number;
      code?: number;
      errorMessage?: string;
      retryAfterSec?: number;
    } = {},
  ) {
    super(message);
    this.name = "ExnessApiError";
  }
  get status() {
    return this.options.status;
  }
  get code() {
    return this.options.code;
  }
  get errorMessage() {
    return this.options.errorMessage ?? "";
  }
  get retryAfterSec() {
    return this.options.retryAfterSec;
  }
}

export interface ExnessClientConfig {
  accountId: string;
  apiKey: string;
  privateKey: string;
  gatewayUrl?: string;
  timeoutMs?: number;
  /** 可注入的底层 fetch（供单元测试或自定义传输使用） */
  fetchFn?: typeof globalThis.fetch;
  /** 可注入的时钟与持久化缓存开关（测试用） */
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  persistState?: boolean;
}

export function trustedExnessBaseUrl(raw: string, label: string): string {
  const trimmed = (raw ?? "").trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ExnessConfigError(`${label} 不是有效的 https:// URL`);
  }
  const host = parsed.hostname.toLowerCase();
  const trusted = EXNESS_TRUSTED_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
  if (
    parsed.protocol !== "https:" ||
    !host ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (parsed.pathname !== "/" && parsed.pathname !== "") ||
    !trusted
  ) {
    throw new ExnessConfigError(
      `${label} 必须为受信任的 Exness HTTPS 域名（${EXNESS_TRUSTED_SUFFIXES.join(" / ")}）`,
    );
  }
  return `https://${parsed.host.toLowerCase()}`;
}

export function normalizeExnessConfig(input: Record<string, string | undefined>): {
  accountId: string;
  apiKey: string;
  privateKey: string;
  gatewayUrl: string;
} {
  const accountId = (input.accountId ?? "").trim();
  const apiKey = (input.apiKey ?? "").trim();
  const privateKey = (input.privateKey ?? "").trim();
  const gatewayUrl = trustedExnessBaseUrl(
    input.gatewayUrl?.trim() || EXNESS_DEFAULT_GATEWAY,
    "Exness 网关地址",
  );
  if (!/^\d{3,24}$/.test(accountId)) {
    throw new ExnessConfigError("Exness 账户 ID（accountId）必须为纯数字交易账号");
  }
  if (!apiKey) {
    throw new ExnessConfigError("请填写 Exness API Key（例如 exnsk-...）");
  }
  if (!privateKey) {
    throw new ExnessConfigError("请填写 Exness Ed25519 私钥");
  }
  return { accountId, apiKey, privateKey, gatewayUrl };
}

type QueryValue = string | number | boolean | undefined | null;
type AccessPointCacheEntry = { accessPoint: string; resolvedAt: number };

const memAccessPoints = new Map<string, AccessPointCacheEntry>();
const memClockOffsets = new Map<string, number>();

export function clearExnessClientCaches(): void {
  memAccessPoints.clear();
  memClockOffsets.clear();
}

const buildQuery = (params?: Record<string, QueryValue>): string => {
  if (!params) return "";
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length > 0 ? `?${parts.join("&")}` : "";
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const parseRetryAfter = (response: Response, body: unknown): number | undefined => {
  const header = response.headers.get("retry-after");
  if (header !== null) {
    const num = Number(header);
    if (Number.isFinite(num) && num >= 0) return num;
    const at = Date.parse(header);
    if (Number.isFinite(at)) return Math.max(0, (at - Date.now()) / 1000);
  }
  if (body && typeof body === "object" && "retry_after" in body) {
    const num = Number((body as { retry_after?: unknown }).retry_after);
    if (Number.isFinite(num) && num >= 0) return num;
  }
  return undefined;
};

const friendlyExnessError = (
  status: number,
  code: number | undefined,
  name: string,
  detail: string,
): string => {
  if (code === 1000) {
    return /timestamp/i.test(detail || name)
      ? "Exness 请求时间戳超出允许范围（请同步本机系统时间后重试）"
      : "Exness API Key 无效或已过期，请检查密钥管理页面";
  }
  if (code === 1001) {
    return "Exness 请求签名校验失败：请检查 API Key 与 Ed25519 私钥是否配对，并确认系统时间准确";
  }
  if (code === 1002) {
    return "Exness 拒绝访问（权限不足或来源 IP 受限）：请确认该密钥已授权读取此交易账户";
  }
  if (code === 1003 || status === 429) {
    return "Exness 接口触发限流，请稍后再试";
  }
  if (code === 2000) {
    return "找不到该 Exness 交易账户：请确认填写的是原生 Exness 平台交易账号（非 MT4/MT5 账号）";
  }
  if (status === 403 && /<html|<!doctype/i.test(detail)) {
    return `Exness 主网关返回了浏览器安全检查页面（HTTP 403）。请在连接配置中将网关地址切换为 ${EXNESS_ALT_GATEWAY} 或密钥管理页面显示的专属 DNS 地址`;
  }
  const suffix = code !== undefined ? `（错误码 ${code}）` : "";
  return `Exness 接口请求失败（HTTP ${status}）：${name || detail || "未知错误"}${suffix}`;
};

export class ExnessReadOnlyClient {
  readonly accountId: string;
  readonly apiKey: string;
  readonly gatewayUrl: string;
  private readonly signingKey: KeyObject;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly persistState: boolean;

  constructor(config: ExnessClientConfig) {
    const normalized = normalizeExnessConfig(
      config as unknown as Record<string, string | undefined>,
    );
    this.accountId = normalized.accountId;
    this.apiKey = normalized.apiKey;
    this.gatewayUrl = normalized.gatewayUrl;
    this.signingKey = loadExnessPrivateKey(normalized.privateKey);
    this.timeoutMs = config.timeoutMs ?? 20_000;
    this.fetchFn = config.fetchFn ?? globalThis.fetch;
    this.nowFn = config.nowFn ?? (() => Date.now());
    this.sleepFn = config.sleepFn ?? defaultSleep;
    this.persistState = config.persistState ?? true;
  }

  accountPath(section: string, ...segments: string[]): string {
    for (const seg of [section, ...segments]) {
      if (!SAFE_SEGMENT_RE.test(seg) || seg === "." || seg === "..") {
        throw new ExnessApiError(`拒绝不安全的路径段：${seg.slice(0, 40)}`);
      }
    }
    const tail = segments.length > 0 ? `/${segments.join("/")}` : "";
    return `/v1/${section}/accounts/${this.accountId}${tail}`;
  }

  private apCacheKey(): string {
    return `ap:${this.gatewayUrl}|${this.accountId}`;
  }

  private clockCacheKey(host: string): string {
    return `clock:${host}`;
  }

  private getClockOffset(host: string): number {
    const key = this.clockCacheKey(host);
    const mem = memClockOffsets.get(key);
    if (mem !== undefined) return mem;
    if (this.persistState) {
      try {
        const stored = getBrokerState<{ offsetMs?: number }>(STATE_SCOPE, key);
        if (stored && typeof stored.offsetMs === "number" && Number.isFinite(stored.offsetMs)) {
          memClockOffsets.set(key, stored.offsetMs);
          return stored.offsetMs;
        }
      } catch {
        /* ignore state read errors */
      }
    }
    return 0;
  }

  private updateClockOffset(host: string, response: Response): boolean {
    const dateHeader = response.headers.get("date");
    if (!dateHeader) return false;
    const serverMs = Date.parse(dateHeader);
    if (!Number.isFinite(serverMs)) return false;
    // HTTP Date 精度为 1 秒；取 serverMs - now 作为偏移基线，签名时再扣除安全余量
    const nextOffset = serverMs - this.nowFn();
    const key = this.clockCacheKey(host);
    memClockOffsets.set(key, nextOffset);
    if (this.persistState) {
      try {
        setBrokerState(STATE_SCOPE, key, { offsetMs: nextOffset });
      } catch {
        /* ignore state write errors */
      }
    }
    return true;
  }

  invalidateAccessPoint(): void {
    const key = this.apCacheKey();
    memAccessPoints.delete(key);
    if (this.persistState) {
      try {
        deleteBrokerState(STATE_SCOPE, key);
      } catch {
        /* ignore */
      }
    }
  }

  async resolveAccessPoint(signal?: AbortSignal): Promise<string> {
    const key = this.apCacheKey();
    const now = this.nowFn();
    const mem = memAccessPoints.get(key);
    if (mem && now - mem.resolvedAt >= 0 && now - mem.resolvedAt < ACCESS_POINT_TTL_MS) {
      return mem.accessPoint;
    }
    if (this.persistState) {
      try {
        const stored = getBrokerState<AccessPointCacheEntry>(STATE_SCOPE, key);
        if (
          stored &&
          stored.accessPoint &&
          now - stored.resolvedAt >= 0 &&
          now - stored.resolvedAt < ACCESS_POINT_TTL_MS
        ) {
          const safe = trustedExnessBaseUrl(stored.accessPoint, "Access Point");
          memAccessPoints.set(key, { accessPoint: safe, resolvedAt: stored.resolvedAt });
          return safe;
        }
      } catch {
        /* ignore stale or tampered cache */
      }
    }
    const payload = await this.request<{ access_point?: string }>(
      this.gatewayUrl,
      ACCESS_POINT_PATH,
      { account_id: this.accountId },
      signal,
    );
    let resolved: string;
    try {
      resolved = trustedExnessBaseUrl(String(payload?.access_point ?? ""), "Access Point");
    } catch {
      throw new ExnessApiError("Exness 返回的接入点不是受信任的 HTTPS 域名，已拒绝连接");
    }
    const entry: AccessPointCacheEntry = { accessPoint: resolved, resolvedAt: this.nowFn() };
    memAccessPoints.set(key, entry);
    if (this.persistState) {
      try {
        setBrokerState(STATE_SCOPE, key, entry);
      } catch {
        /* ignore */
      }
    }
    return resolved;
  }

  /** 向账户对应的 Access Point 发送签名 GET 请求（本客户端唯一支持的 HTTP 方法） */
  async get<T>(
    path: string,
    params?: Record<string, QueryValue>,
    signal?: AbortSignal,
  ): Promise<T> {
    const base = await this.resolveAccessPoint(signal);
    return this.request<T>(base, path, params, signal);
  }

  private async request<T>(
    base: string,
    path: string,
    params?: Record<string, QueryValue>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (
      !path.startsWith("/") ||
      path.startsWith("//") ||
      path.includes("..") ||
      path.includes("\\") ||
      /[\x00-\x1f\s]/.test(path)
    ) {
      throw new ExnessConfigError("Exness 请求路径无效");
    }
    const target = `${path}${buildQuery(params)}`;
    let retriedClock = false;
    let retriedRate = false;

    for (;;) {
      try {
        return await this.signedGet<T>(base, target, signal);
      } catch (err) {
        if (!(err instanceof ExnessApiError)) throw err;
        const isClockCandidate =
          (err.code === 1000 ||
            err.code === 1001 ||
            err.code === 1002 ||
            /timestamp/i.test(err.errorMessage ?? "") ||
            /timestamp out of tolerance/i.test(err.message)) &&
          !retriedClock &&
          memClockOffsets.has(this.clockCacheKey(new URL(base).host));
        if (isClockCandidate) {
          retriedClock = true;
          continue;
        }
        if ((err.status === 429 || err.code === 1 || err.code === 1003) && !retriedRate) {
          const waitMs = Math.round((err.retryAfterSec ?? 1) * 1000);
          if (waitMs <= MAX_RETRY_AFTER_MS) {
            retriedRate = true;
            await this.sleepFn(Math.max(250, waitMs));
            continue;
          }
        }
        throw err;
      }
    }
  }

  private async signedGet<T>(base: string, target: string, signal?: AbortSignal): Promise<T> {
    const host = new URL(base).host;
    const offset = this.getClockOffset(host);
    const timestampMs = this.nowFn() + offset - CLOCK_SAFETY_MARGIN_MS;
    const headers: Record<string, string> = {
      ...buildExnessSignedHeaders({
        method: "GET",
        pathWithQuery: target,
        body: "",
        apiKey: this.apiKey,
        privateKey: this.signingKey,
        idempotencyKey: "",
        timestampMs,
      }),
      Accept: "application/json",
      "User-Agent": "FupanBook/2.0",
    };

    const bounded = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)])
      : AbortSignal.timeout(this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchFn(`${base}${target}`, {
        method: "GET",
        headers,
        redirect: "error",
        cache: "no-store",
        signal: bounded,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      const msg = error instanceof Error ? error.message : String(error);
      throw new ExnessApiError(`连接 Exness 网络失败：${msg}`);
    }

    this.updateClockOffset(host, response);

    if (response.status >= 300 && response.status < 400) {
      throw new ExnessApiError("Exness 返回了重定向响应，出于安全策略拒绝转发签名头", {
        status: response.status,
      });
    }

    const text = await response.text().catch(() => "");
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      const root =
        parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
      const obj =
        root?.error && typeof root.error === "object"
          ? (root.error as Record<string, unknown>)
          : root;
      const code = typeof obj?.code === "number" ? obj.code : undefined;
      const errorMessage =
        typeof obj?.error_message === "string"
          ? obj.error_message.trim()
          : typeof obj?.key === "string"
            ? obj.key.trim()
            : typeof obj?.message === "string"
              ? obj.message.trim()
              : "";
      const description =
        typeof obj?.description === "string"
          ? obj.description.trim()
          : typeof obj?.message === "string"
            ? obj.message.trim()
            : parsed === null
              ? text.trim().slice(0, 200)
              : "";
      throw new ExnessApiError(
        friendlyExnessError(response.status, code, errorMessage, description),
        {
          status: response.status,
          code,
          errorMessage,
          retryAfterSec: parseRetryAfter(response, parsed),
        },
      );
    }

    if (!text) return {} as T;
    if (parsed === null) {
      throw new ExnessApiError(
        /<html|<!doctype/i.test(text)
          ? `Exness 网关返回了 HTML 检查页而非 JSON。请尝试将网关地址改为 ${EXNESS_ALT_GATEWAY} 或密钥管理页面显示的专属 DNS 地址`
          : `Exness 返回了无效的 JSON 响应（HTTP ${response.status}）`,
        { status: response.status },
      );
    }
    return parsed as T;
  }
}

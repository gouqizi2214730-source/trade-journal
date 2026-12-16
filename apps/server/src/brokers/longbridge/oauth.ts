/**
 * 长桥 OpenAPI OAuth 2.0（PKCE + 动态客户端注册）。
 *
 * 令牌加密存储在专用 oauth_tokens 表，动态注册的 client_id 存在 broker_state 表。
 * 所有出站请求通过全局 undici 代理调度器发送。
 */
import { createHash, randomBytes } from "node:crypto";
import {
  getBrokerState,
  getOAuthToken,
  hasOAuthToken,
  saveOAuthToken,
  setBrokerState,
} from "@server/db/state";

const BASE_COM = "https://openapi.longbridge.com";
const BASE_CN = "https://openapi.longbridge.cn";
const PROVIDER = "longbridge";
const CLIENT_SCOPE = "longbridge:client";

export interface LbToken {
  base: string;
  clientId: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
}

interface PendingAuth {
  base: string;
  clientId: string;
  redirect: string;
  verifier: string;
  ref: string;
  createdAt: number;
  status: "pending" | "done" | "error";
  error?: string;
}

const g = globalThis as unknown as {
  __fbLbPending?: Map<string, PendingAuth>;
  __fbLbCn?: boolean;
};
const pending = (g.__fbLbPending ??= new Map());

const isCn = async (): Promise<boolean> => {
  if (g.__fbLbCn !== undefined) return g.__fbLbCn;
  try {
    const res = await fetch("https://geotest.lbkrs.com", { signal: AbortSignal.timeout(3000) });
    g.__fbLbCn = res.status === 200;
  } catch {
    g.__fbLbCn = false;
  }
  return g.__fbLbCn;
};

const readError = async (res: Response): Promise<string> => {
  const text = await res.text().catch(() => "");
  try {
    const j = JSON.parse(text) as { error_description?: string; error?: string; message?: string };
    return j.error_description || j.message || j.error || text || `HTTP ${res.status}`;
  } catch {
    return text.slice(0, 200) || `HTTP ${res.status}`;
  }
};

const registerClient = async (base: string, redirect: string): Promise<string> => {
  const key = `${base}|${redirect}`;
  const cached = getBrokerState<{ clientId?: string }>(CLIENT_SCOPE, key);
  if (cached?.clientId) return cached.clientId;
  const res = await fetch(`${base}/oauth2/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "复盘本 FupanBook",
      redirect_uris: [redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`长桥注册授权客户端失败：${await readError(res)}`);
  const body = (await res.json()) as { client_id?: string };
  if (!body.client_id) throw new Error("长桥注册授权客户端失败：没有返回 client_id");
  setBrokerState(CLIENT_SCOPE, key, { clientId: body.client_id });
  return body.client_id;
};

const b64url = (buf: Buffer) => buf.toString("base64url");

export async function startLongbridgeAuthorization(origin: string, ref?: string) {
  const base = (await isCn()) ? BASE_CN : BASE_COM;
  const port = new URL(origin).port;
  const redirect = `http://localhost${port ? `:${port}` : ""}/api/longbridge`;
  const clientId = await registerClient(base, redirect);
  const state = b64url(randomBytes(16));
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  for (const [k, p] of pending) {
    if (Date.now() - p.createdAt > 15 * 60_000) pending.delete(k);
  }
  pending.set(state, {
    base,
    clientId,
    redirect,
    verifier,
    ref: ref || b64url(randomBytes(12)),
    createdAt: Date.now(),
    status: "pending",
  });
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirect,
    state,
    scope: "",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return { url: `${base}/oauth2/authorize?${q}`, state };
}

export const longbridgeAuthStatus = (state: string) => {
  const p = pending.get(state);
  if (!p) return { status: "error" as const, error: "授权已过期，请重新点击授权" };
  return { status: p.status, ref: p.status === "done" ? p.ref : undefined, error: p.error };
};

const tokenRequest = async (base: string, form: Record<string, string>) => {
  const res = await fetch(`${base}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(await readError(res));
  const j = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!j.access_token) throw new Error("没有返回 access_token");
  return j;
};

export async function completeLongbridgeAuthorization(
  state: string,
  code: string | null,
  error: string | null,
): Promise<void> {
  const p = pending.get(state);
  if (!p) throw new Error("授权已过期或已完成，请回到复盘本重新点击授权");
  try {
    if (error || !code) throw new Error(error || "长桥没有返回授权码");
    const j = await tokenRequest(p.base, {
      grant_type: "authorization_code",
      code,
      redirect_uri: p.redirect,
      client_id: p.clientId,
      code_verifier: p.verifier,
    });
    saveOAuthToken(p.ref, PROVIDER, {
      base: p.base,
      clientId: p.clientId,
      accessToken: j.access_token!,
      refreshToken: j.refresh_token ?? null,
      expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000,
    } satisfies LbToken);
    p.status = "done";
  } catch (e) {
    p.status = "error";
    p.error = `长桥授权失败：${e instanceof Error ? e.message : String(e)}`;
    throw new Error(p.error);
  }
}

export const hasLongbridgeToken = (ref: string): boolean => hasOAuthToken(ref);

export async function getLongbridgeToken(ref: string, force = false): Promise<LbToken> {
  const token = getOAuthToken<LbToken>(ref);
  if (!token) {
    throw new Error("长桥尚未授权：请到「导入 → 券商同步」选择长桥并点「在浏览器中授权」");
  }
  if (!force && token.expiresAt - Date.now() > 5 * 60_000) return token;
  if (!token.refreshToken) throw new Error("长桥授权已过期，请在「账户」页点「重新授权」");
  try {
    const j = await tokenRequest(token.base, {
      grant_type: "refresh_token",
      refresh_token: token.refreshToken,
      client_id: token.clientId,
    });
    const next: LbToken = {
      ...token,
      accessToken: j.access_token!,
      refreshToken: j.refresh_token ?? token.refreshToken,
      expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000,
    };
    saveOAuthToken(ref, PROVIDER, next);
    return next;
  } catch (e) {
    throw new Error(
      `长桥授权已过期且自动续期失败（${e instanceof Error ? e.message : String(e)}），请在「账户」页点「重新授权」`,
    );
  }
}

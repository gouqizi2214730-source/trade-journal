import { createHmac, timingSafeEqual } from "node:crypto";

export const AUTH_COOKIE = "fupanbook_session";
export const LEGACY_AUTH_COOKIE = "journal_session";
export const INTERNAL_TOKEN_HEADER = "x-fupanbook-internal";

const configuredPassword = (): string =>
  process.env.FUPANBOOK_PASSWORD ?? process.env.JOURNAL_PASSWORD ?? "";

export const passwordConfigured = (): boolean => Boolean(configuredPassword());

export const sessionToken = (): string =>
  createHmac("sha256", configuredPassword()).update("fupanbook-session-v2").digest("hex");

const safeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
};

export const verifyPassword = (candidate: string): boolean => {
  const expected = configuredPassword();
  if (!expected) return true;
  return safeEqual(expected, candidate);
};

export const verifySession = (token: string | undefined): boolean => {
  if (!passwordConfigured()) return true;
  if (!token) return false;
  return safeEqual(sessionToken(), token);
};

/** 桌面宿主内部调用令牌（即使设置了访问密码，托盘同步/备份/优雅停机仍可鉴权通过） */
export const verifyInternalToken = (headerValue: string | null | undefined): boolean => {
  const expected = process.env.FUPANBOOK_INTERNAL_TOKEN;
  if (!expected || !headerValue) return false;
  return safeEqual(expected, headerValue.trim());
};

export const parseCookies = (cookieHeader: string | null): Record<string, string> => {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
};

export const isRequestAuthorized = (request: Request): boolean => {
  if (!passwordConfigured()) return true;
  if (verifyInternalToken(request.headers.get(INTERNAL_TOKEN_HEADER))) return true;
  const cookies = parseCookies(request.headers.get("cookie"));
  return verifySession(cookies[AUTH_COOKIE] ?? cookies[LEGACY_AUTH_COOKIE]);
};

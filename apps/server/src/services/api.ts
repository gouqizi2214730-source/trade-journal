import {
  isRequestAuthorized,
  passwordConfigured,
  verifyInternalToken,
  INTERNAL_TOKEN_HEADER,
} from "./auth";

export class RequestError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
  }
}

export function requireValue(condition: unknown, message: string, status = 400): asserts condition {
  if (!condition) throw new RequestError(message, status);
}

export const ok = (data: unknown, init?: ResponseInit): Response => {
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json; charset=utf-8");
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "private, no-store");
  return new Response(JSON.stringify(data), { status: init?.status ?? 200, headers });
};

export const bad = (message: string, status = 400): Response => ok({ error: message }, { status });

export interface HandlerOptions {
  public?: boolean;
  /** 仅允许内部宿主令牌或本机无令牌模式访问（如 /api/system/shutdown） */
  internalOnly?: boolean;
}

/** 统一 API 路由包装器（纯 Web Request/Response，无框架耦合） */
export const handler =
  <A extends unknown[]>(
    fn: (...args: A) => Promise<Response> | Response,
    options: HandlerOptions = {},
  ) =>
  async (...args: A): Promise<Response> => {
    try {
      const request = args[0] instanceof Request ? args[0] : undefined;
      if (options.internalOnly) {
        const expected = process.env.FUPANBOOK_INTERNAL_TOKEN;
        if (
          expected &&
          (!request || !verifyInternalToken(request.headers.get(INTERNAL_TOKEN_HEADER)))
        ) {
          return bad("Forbidden", 403);
        }
      } else if (
        !options.public &&
        passwordConfigured() &&
        (!request || !isRequestAuthorized(request))
      ) {
        return bad("Unauthorized", 401);
      }
      return await fn(...args);
    } catch (error) {
      if (error instanceof RequestError) {
        return bad(error.message, error.status);
      }
      const message = error instanceof Error ? error.message : "Internal error";
      return bad(message, 500);
    }
  };

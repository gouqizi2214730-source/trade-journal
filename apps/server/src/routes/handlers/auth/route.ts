import {
  AUTH_COOKIE,
  passwordConfigured,
  sessionToken,
  verifyPassword,
} from "@server/services/auth";
import { bad, handler, ok } from "@server/services/api";

export const GET = handler(async () => ok({ passwordRequired: passwordConfigured() }), {
  public: true,
});

export const POST = handler(
  async (request: Request) => {
    if (!passwordConfigured()) return ok({ authenticated: true });
    const { password } = (await request.json().catch(() => ({}))) as { password?: string };
    if (typeof password !== "string" || !password || !verifyPassword(password)) {
      return bad("密码错误", 401);
    }
    const isHttps = new URL(request.url).protocol === "https:";
    const cookie = [
      `${AUTH_COOKIE}=${encodeURIComponent(sessionToken())}`,
      "HttpOnly",
      "SameSite=Lax",
      "Path=/",
      `Max-Age=${60 * 60 * 24 * 30}`,
      ...(isHttps ? ["Secure"] : []),
    ].join("; ");
    return ok({ authenticated: true }, { headers: { "Set-Cookie": cookie } });
  },
  { public: true },
);

export const DELETE = handler(
  async () =>
    ok(
      { authenticated: false },
      { headers: { "Set-Cookie": `${AUTH_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` } },
    ),
  { public: true },
);

import { afterEach, describe, expect, it, vi } from "vitest";
import { handler, ok } from "@server/services/api";
import { AUTH_COOKIE, sessionToken, verifyPassword } from "@server/services/auth";

const req = (token?: string) =>
  new Request("http://localhost/api/test", {
    headers: token ? { cookie: `${AUTH_COOKIE}=${token}` } : undefined,
  });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("optional journal password protection", () => {
  it("permits local access when no password is configured", async () => {
    vi.stubEnv("JOURNAL_PASSWORD", "");
    vi.stubEnv("FUPANBOOK_PASSWORD", "");
    expect((await handler(() => ok({ data: true }))(req())).status).toBe(200);
  });
  it("rejects both missing and forged cookies before executing any handler", async () => {
    vi.stubEnv("JOURNAL_PASSWORD", "test-password");
    const action = vi.fn(() => ok({ secret: true }));
    for (const token of [undefined, "forged", "0".repeat(64)]) {
      expect((await handler(action)(req(token))).status).toBe(401);
    }
    expect((await handler(action)()).status).toBe(401);
    expect(action).not.toHaveBeenCalled();
  });
  it("accepts signed sessions and invalidates them when the password changes", async () => {
    vi.stubEnv("JOURNAL_PASSWORD", "test-password");
    const valid = sessionToken();
    expect((await handler(() => ok({ data: true }))(req(valid))).status).toBe(200);
    vi.stubEnv("JOURNAL_PASSWORD", "new-password");
    expect((await handler(() => ok({ data: true }))(req(valid))).status).toBe(401);
  });
  it("allows the login endpoint to verify a password without a session", async () => {
    vi.stubEnv("JOURNAL_PASSWORD", "test-password");
    expect(verifyPassword("test-password")).toBe(true);
    expect(verifyPassword("wrong-password")).toBe(false);
    expect((await handler(() => ok({ login: true }), { public: true })(req())).status).toBe(200);
  });
});

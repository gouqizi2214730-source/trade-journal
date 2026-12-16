import { afterEach, describe, expect, it } from "vitest";
import { handler } from "@server/services/api";
import { AUTH_COOKIE, sessionToken } from "@server/services/auth";

const route = handler(async () => new Response("secret", { status: 200 }));
const req = (cookieValue?: string) =>
  new Request("http://localhost/api/secret", {
    headers: cookieValue ? { cookie: `${AUTH_COOKIE}=${cookieValue}` } : undefined,
  });

afterEach(() => {
  delete process.env.JOURNAL_PASSWORD;
  delete process.env.FUPANBOOK_PASSWORD;
});

describe("optional password protection", () => {
  it("a forged session cookie is rejected when a password is configured", async () => {
    process.env.JOURNAL_PASSWORD = "correct-horse";
    expect((await route(req("totally-forged"))).status).toBe(401);
  });

  it("a missing cookie is rejected when a password is configured", async () => {
    process.env.JOURNAL_PASSWORD = "correct-horse";
    expect((await route(req())).status).toBe(401);
    expect((await route()).status).toBe(401);
  });

  it("the real session cookie is accepted", async () => {
    process.env.JOURNAL_PASSWORD = "correct-horse";
    expect((await route(req(sessionToken()))).status).toBe(200);
  });

  it("without a password the journal is open, as documented", async () => {
    expect((await route(req())).status).toBe(200);
  });

  it("a route marked public skips the gate so login itself can work", async () => {
    process.env.JOURNAL_PASSWORD = "correct-horse";
    const login = handler(async () => new Response("ok"), { public: true });
    expect((await login(req())).status).toBe(200);
  });
});

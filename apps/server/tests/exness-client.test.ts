import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fupanbook-exness-client-"));
const prevDir = process.env.FUPANBOOK_DATA_DIR;
process.env.FUPANBOOK_DATA_DIR = tmpDir;
const {
  ExnessApiError,
  ExnessConfigError,
  ExnessReadOnlyClient,
  clearExnessClientCaches,
  trustedExnessBaseUrl,
} = await import("@server/brokers/exness/client");

afterAll(() => {
  if (prevDir === undefined) delete process.env.FUPANBOOK_DATA_DIR;
  else process.env.FUPANBOOK_DATA_DIR = prevDir;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const SEED_HEX = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify(body), { status: 200, ...init, headers });
}

describe("ExnessReadOnlyClient", () => {
  beforeEach(() => {
    clearExnessClientCaches();
  });

  it("exposes strictly read-only HTTP methods (no post/put/patch/delete)", () => {
    const proto = Object.getOwnPropertyNames(ExnessReadOnlyClient.prototype);
    expect(proto).toContain("get");
    for (const forbidden of ["post", "put", "patch", "delete", "placeOrder", "cancelOrder"]) {
      expect(proto).not.toContain(forbidden);
    }
  });

  it("pins gateway URLs to trusted HTTPS Exness domains without userinfo or paths", () => {
    expect(trustedExnessBaseUrl("https://api.exness.com/", "gw")).toBe("https://api.exness.com");
    expect(trustedExnessBaseUrl("https://api.exness-api.com", "gw")).toBe(
      "https://api.exness-api.com",
    );
    expect(trustedExnessBaseUrl("https://mt.real.exness.com", "gw")).toBe(
      "https://mt.real.exness.com",
    );

    for (const bad of [
      "http://api.exness.com",
      "https://evil.example.com",
      "https://api.exness.com.evil.com",
      "https://user:pass@api.exness.com",
      "https://api.exness.com/v1",
      "https://api.exness.com?x=1",
      "not-a-url",
    ]) {
      expect(() => trustedExnessBaseUrl(bad, "gw")).toThrow(ExnessConfigError);
    }
  });

  it("discovers access point, caches it, uses redirect:error, and rejects unsafe paths", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      expect(init?.method).toBe("GET");
      expect(init?.redirect).toBe("error");
      if (url.includes("/v1/trading/access-point")) {
        return jsonResponse({
          access_point: "https://ap1.exness-api.com",
        });
      }
      return jsonResponse({ account_id: 12345, currency: "USD" });
    });

    const client = new ExnessReadOnlyClient({
      accountId: "12345",
      apiKey: "exnsk-test",
      privateKey: SEED_HEX,
      fetchFn: fetchFn as unknown as typeof fetch,
      nowFn: () => 1_750_000_000_000,
      sleepFn: async () => {},
      persistState: false,
    });

    const r1 = await client.get<{ currency: string }>("/v1/trading/accounts/12345");
    const r2 = await client.get<{ currency: string }>("/v1/trading/accounts/12345");
    expect(r1.currency).toBe("USD");
    expect(r2.currency).toBe("USD");
    // 1 access-point discovery + 2 account calls (cached AP)
    expect(calls.length).toBe(3);
    expect(calls[0]!.url).toBe("https://api.exness.com/v1/trading/access-point?account_id=12345");
    expect(calls[1]!.url).toBe("https://ap1.exness-api.com/v1/trading/accounts/12345");
    expect(calls[2]!.url).toBe("https://ap1.exness-api.com/v1/trading/accounts/12345");

    // Path traversal / untrusted scheme rejected
    await expect(client.get("/v1/trading/../secret")).rejects.toThrow(ExnessConfigError);
  });

  it("calibrates clock offset from HTTP Date header and retries once on timestamp error", async () => {
    const localNow = 1_750_000_010_000;
    const serverNow = 1_750_000_000_000; // 10s behind local clock
    const timestamps: number[] = [];
    let attempt = 0;

    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url.includes("/v1/trading/access-point")) {
        return jsonResponse({ access_point: "https://ap1.exness-api.com" });
      }
      timestamps.push(Number(headers.get("EXN-TIMESTAMP")));
      attempt++;
      if (attempt === 1) {
        return jsonResponse(
          {
            error: { code: 1002, key: "AUTH_INVALID_TIMESTAMP", message: "timestamp out of range" },
          },
          { status: 401, headers: { Date: new Date(serverNow).toUTCString() } },
        );
      }
      return jsonResponse({ ok: true });
    });

    const client = new ExnessReadOnlyClient({
      accountId: "99001",
      apiKey: "exnsk-test",
      privateKey: SEED_HEX,
      fetchFn: fetchFn as unknown as typeof fetch,
      nowFn: () => localNow,
      sleepFn: async () => {},
      persistState: false,
    });

    const res = await client.get<{ ok: boolean }>("/v1/trading/accounts/99001");
    expect(res.ok).toBe(true);
    expect(attempt).toBe(2);
    // Second timestamp should be shifted ~10s earlier (serverNow - margin)
    expect(timestamps[1]!).toBeLessThan(serverNow);
    expect(timestamps[1]!).toBeGreaterThanOrEqual(serverNow - 2000);
  });

  it("retries once on HTTP 429 respecting Retry-After", async () => {
    const slept: number[] = [];
    let calls = 0;
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes("/access-point")) {
        return jsonResponse({ access_point: "https://ap1.exness-api.com" });
      }
      calls++;
      if (calls === 1) {
        return jsonResponse(
          { code: "RATE_LIMIT", message: "too many requests" },
          { status: 429, headers: { "Retry-After": "1" } },
        );
      }
      return jsonResponse({ items: [] });
    });

    const client = new ExnessReadOnlyClient({
      accountId: "99001",
      apiKey: "exnsk-test",
      privateKey: SEED_HEX,
      fetchFn: fetchFn as unknown as typeof fetch,
      sleepFn: async (ms) => {
        slept.push(ms);
      },
      persistState: false,
    });

    const res = await client.get<{ items: unknown[] }>("/v1/history/accounts/99001/deals");
    expect(res.items).toEqual([]);
    expect(calls).toBe(2);
    expect(slept.length).toBeGreaterThanOrEqual(1);
    expect(slept[0]!).toBeGreaterThanOrEqual(1000);
  });

  it("detects HTML WAF challenge pages without attempting bypass", async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response("<!doctype html><html><body>Just a moment...</body></html>", {
          status: 403,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    );

    const client = new ExnessReadOnlyClient({
      accountId: "99001",
      apiKey: "exnsk-test",
      privateKey: SEED_HEX,
      fetchFn: fetchFn as unknown as typeof fetch,
      sleepFn: async () => {},
      persistState: false,
    });

    await expect(client.resolveAccessPoint()).rejects.toThrow(ExnessApiError);
    await expect(client.resolveAccessPoint()).rejects.toThrow(/exness-api\.com/i);
  });

  it("surfaces clear Chinese errors for known Exness API error codes", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse(
        { code: 1001, key: "AUTH_INVALID_API_KEY", message: "invalid key" },
        { status: 401 },
      ),
    );
    const client = new ExnessReadOnlyClient({
      accountId: "99001",
      apiKey: "exnsk-bad",
      privateKey: SEED_HEX,
      fetchFn: fetchFn as unknown as typeof fetch,
      sleepFn: async () => {},
      persistState: false,
    });
    await expect(client.resolveAccessPoint()).rejects.toThrow(/API Key|密钥/);
  });
});

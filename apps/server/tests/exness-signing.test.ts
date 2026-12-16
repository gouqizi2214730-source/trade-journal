import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  EMPTY_BODY_HASH,
  EXNESS_SIGN_VERSION,
  ExnessKeyError,
  buildExnessSignedHeaders,
  loadExnessPrivateKey,
  sha256Base64Url,
} from "@server/brokers/exness/signing";

// 官方 Exness 开发者门户签名测试向量（RFC 8032 测试种子，非真实密钥）
const SEED_HEX = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const PUB_HEX = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const SEED_AND_PUB_HEX = SEED_HEX + PUB_HEX;
const EXPECTED_EMPTY_HASH = "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU";
const EXPECTED_SIGN =
  "l-H_Acia8YoTjKFMg-3fon3NOEX8TalNVA7c01DQ9dHb7pVBJC4y06qC-DbpETzh1KToiOprqEV6uzN3t69ICQ";

function buildPkcs8PemFromSeedHex(seedHex: string): string {
  const derPrefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const der = Buffer.concat([derPrefix, Buffer.from(seedHex, "hex")]);
  return createPrivateKey({ key: der, format: "der", type: "pkcs8" })
    .export({ format: "pem", type: "pkcs8" })
    .toString();
}

describe("Exness Ed25519 signing", () => {
  it("computes the standard empty body hash", () => {
    expect(EMPTY_BODY_HASH).toBe(EXPECTED_EMPTY_HASH);
    expect(sha256Base64Url("")).toBe(EXPECTED_EMPTY_HASH);
  });

  it("matches the official Exness portal vector byte-for-byte with 128-hex key", () => {
    const key = loadExnessPrivateKey(SEED_AND_PUB_HEX);
    const headers = buildExnessSignedHeaders({
      method: "get",
      pathWithQuery: "/v1/trading/access-point?account_id=123456",
      body: "",
      apiKey: "exnsk-synthetic-example",
      privateKey: key,
      idempotencyKey: "",
      timestampMs: 1773656070123,
    });
    expect(headers["EXN-API-KEY"]).toBe("exnsk-synthetic-example");
    expect(headers["EXN-SIGN-VERSION"]).toBe(String(EXNESS_SIGN_VERSION));
    expect(headers["EXN-TIMESTAMP"]).toBe("1773656070123");
    expect(headers["EXN-SIGN"]).toBe(EXPECTED_SIGN);
    expect(headers["Content-Type"]).toBeUndefined();
    const decoded = JSON.parse(Buffer.from(headers["EXN-DATA"]!, "base64url").toString("utf8"));
    expect(Object.keys(decoded)).toEqual([
      "api_key",
      "idempotency_key",
      "timestamp",
      "sign_version",
      "method",
      "path",
      "body_hash",
    ]);
    expect(decoded.method).toBe("GET");
    expect(decoded.body_hash).toBe(EXPECTED_EMPTY_HASH);
  });

  it("accepts runtime-generated PKCS#8 PEM, escaped newlines, 64-hex seed, and base64/base64url", () => {
    const pem = buildPkcs8PemFromSeedHex(SEED_HEX);
    const escapedPem = pem.replace(/\n/g, "\\n");
    const seedB64 = Buffer.from(SEED_HEX, "hex").toString("base64");
    const seedB64Url = Buffer.from(SEED_HEX, "hex").toString("base64url");
    const fullB64 = Buffer.from(SEED_AND_PUB_HEX, "hex").toString("base64");
    const derPrefix = Buffer.from("302e020100300506032b657004220420", "hex");
    const derB64 = Buffer.concat([derPrefix, Buffer.from(SEED_HEX, "hex")]).toString("base64");

    for (const candidate of [pem, escapedPem, SEED_HEX, seedB64, seedB64Url, fullB64, derB64]) {
      const key = loadExnessPrivateKey(candidate);
      const headers = buildExnessSignedHeaders({
        method: "GET",
        pathWithQuery: "/v1/trading/access-point?account_id=123456",
        apiKey: "exnsk-synthetic-example",
        privateKey: key,
        timestampMs: 1773656070123,
      });
      expect(headers["EXN-SIGN"]).toBe(EXPECTED_SIGN);
    }
  });

  it("rejects mismatched public half in 128-hex key", () => {
    const badPub = "0".repeat(64);
    expect(() => loadExnessPrivateKey(SEED_HEX + badPub)).toThrow(ExnessKeyError);
  });

  it("rejects non-Ed25519 PEM keys", () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const ecPem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    expect(() => loadExnessPrivateKey(ecPem)).toThrow(ExnessKeyError);
  });

  it("never echoes malformed private key material in error messages", () => {
    const secret = "SUPER_SECRET_KEY_MATERIAL_987654321";
    try {
      loadExnessPrivateKey(secret);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ExnessKeyError);
      expect((err as Error).message).not.toContain(secret);
    }
    expect(() => loadExnessPrivateKey("   ")).toThrow(ExnessKeyError);
  });

  it("hashes non-empty bodies and sets Content-Type", () => {
    const key = loadExnessPrivateKey(SEED_HEX);
    const body = JSON.stringify({ hello: "world" });
    const headers = buildExnessSignedHeaders({
      method: "post",
      pathWithQuery: "/v1/test",
      body,
      apiKey: "k",
      privateKey: key,
      timestampMs: 1700000000000,
    });
    expect(headers["Content-Type"]).toBe("application/json");
    const decoded = JSON.parse(Buffer.from(headers["EXN-DATA"]!, "base64url").toString("utf8"));
    expect(decoded.body_hash).toBe(sha256Base64Url(body));
  });
});

/**
 * Exness Trader API 请求签名（Ed25519，sign_version = 1）。
 *
 * 严格遵循 Exness 开发者门户规范：
 * - EXN-DATA：紧凑 UTF-8 JSON（固定键序，无空格）的无填充 base64url 编码。
 * - EXN-SIGN：对 EXN-DATA 解码后的原始 UTF-8 JSON 字节做 Ed25519 签名，再做无填充 base64url 编码。
 * - 零第三方加密依赖，直接使用 Node.js 内置 node:crypto。
 * - 任何错误消息绝不回显私钥内容。
 */
import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";

export const EXNESS_SIGN_VERSION = 1;

/** RFC 8410 Ed25519 PKCS#8 DER 固定前缀（16 字节，后接 32 字节种子） */
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export class ExnessKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExnessKeyError";
  }
}

export const sha256Base64Url = (input: string | Buffer): string =>
  createHash("sha256").update(input).digest("base64url");

/** 空请求体的 SHA-256 base64url 常量 */
export const EMPTY_BODY_HASH = sha256Base64Url("");

const keyFromSeed = (seed: Buffer): KeyObject => {
  if (seed.length !== 32) {
    throw new ExnessKeyError("Ed25519 私钥种子长度必须为 32 字节");
  }
  const der = Buffer.concat([PKCS8_ED25519_PREFIX, seed]);
  return createPrivateKey({ key: der, format: "der", type: "pkcs8" });
};

const verifyPublicHalf = (privateKey: KeyObject, expectedPub: Buffer): void => {
  // Ed25519 SPKI DER 为 44 字节：12 字节头 + 32 字节原始公钥
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  const actualPub = spki.subarray(spki.length - 32);
  if (!actualPub.equals(expectedPub)) {
    throw new ExnessKeyError("Exness 私钥中的公钥部分与种子不匹配，请检查是否复制完整");
  }
};

/**
 * 解析 Exness Ed25519 私钥，支持：
 * 1. 未加密 PKCS#8 PEM（支持从环境变量粘贴的字面量 `\n`）
 * 2. 128 位十六进制（Exness 密钥管理默认导出格式：32 字节种子 + 32 字节公钥，会校验公钥一致性）
 * 3. 64 位十六进制（32 字节种子）
 * 4. base64 / base64url（32 字节种子、64 字节种子+公钥、或 48 字节 PKCS#8 DER）
 */
export function loadExnessPrivateKey(rawText: string): KeyObject {
  const clean = (rawText ?? "").trim();
  if (!clean) {
    throw new ExnessKeyError("请填写 Exness Ed25519 私钥");
  }

  if (clean.includes("-----BEGIN")) {
    const normalizedPem = clean.includes("\\n") ? clean.replace(/\\n/g, "\n") : clean;
    let key: KeyObject;
    try {
      key = createPrivateKey({ key: normalizedPem, format: "pem" });
    } catch {
      throw new ExnessKeyError("无法解析 PEM 私钥，请确认它是未加密的 PKCS#8 Ed25519 私钥");
    }
    if (key.asymmetricKeyType !== "ed25519") {
      throw new ExnessKeyError("PEM 私钥不是 Ed25519 类型");
    }
    return key;
  }

  const compact = clean.replace(/\s+/g, "");

  if (/^[0-9a-fA-F]{128}$/.test(compact)) {
    const raw = Buffer.from(compact, "hex");
    const key = keyFromSeed(raw.subarray(0, 32));
    verifyPublicHalf(key, raw.subarray(32, 64));
    return key;
  }

  if (/^[0-9a-fA-F]{64}$/.test(compact)) {
    return keyFromSeed(Buffer.from(compact, "hex"));
  }

  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact) && compact.length >= 42 && compact.length <= 96) {
    const b64 = compact.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, "=");
    const raw = Buffer.from(padded, "base64");
    if (raw.length === 32) return keyFromSeed(raw);
    if (raw.length === 64) {
      const key = keyFromSeed(raw.subarray(0, 32));
      verifyPublicHalf(key, raw.subarray(32, 64));
      return key;
    }
    if (raw.length === 48 && raw.subarray(0, 16).equals(PKCS8_ED25519_PREFIX)) {
      return createPrivateKey({ key: raw, format: "der", type: "pkcs8" });
    }
  }

  throw new ExnessKeyError(
    "Exness 私钥格式无效：请粘贴 128 位十六进制（或 64 位种子）、未加密 PKCS#8 PEM 或 Base64/Base64url 格式的 Ed25519 私钥",
  );
}

export interface BuildSignedHeadersInput {
  method: string;
  /** 实际发送的路径及查询字符串（不含协议与域名） */
  pathWithQuery: string;
  body?: string | Buffer;
  apiKey: string;
  privateKey: KeyObject;
  idempotencyKey?: string;
  timestampMs: number;
}

export function buildExnessSignedHeaders(input: BuildSignedHeadersInput): Record<string, string> {
  const method = input.method.toUpperCase();
  const idempotencyKey = input.idempotencyKey ?? "";
  const timestamp = Math.trunc(input.timestampMs);
  const body = input.body ?? "";
  const bodyHash =
    typeof body === "string"
      ? body.length === 0
        ? EMPTY_BODY_HASH
        : sha256Base64Url(body)
      : body.length === 0
        ? EMPTY_BODY_HASH
        : sha256Base64Url(body);

  // 键序与官方开发者门户签名向量保持严格一致
  const payload = {
    api_key: input.apiKey,
    idempotency_key: idempotencyKey,
    timestamp,
    sign_version: EXNESS_SIGN_VERSION,
    method,
    path: input.pathWithQuery,
    body_hash: bodyHash,
  };

  const rawBytes = Buffer.from(JSON.stringify(payload), "utf8");
  const signature = sign(null, rawBytes, input.privateKey);

  const headers: Record<string, string> = {
    "EXN-API-KEY": input.apiKey,
    "EXN-IDEMPOTENCY-KEY": idempotencyKey,
    "EXN-TIMESTAMP": String(timestamp),
    "EXN-SIGN-VERSION": String(EXNESS_SIGN_VERSION),
    "EXN-DATA": rawBytes.toString("base64url"),
    "EXN-SIGN": signature.toString("base64url"),
  };

  if ((typeof body === "string" ? body.length : body.length) > 0) {
    headers["Content-Type"] = "application/json";
  }
  return headers;
}

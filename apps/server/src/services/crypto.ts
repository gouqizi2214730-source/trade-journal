/**
 * 复盘本本地凭据加密（AES-256-GCM）。
 *
 * 密钥来源优先级：环境变量 FUPANBOOK_SECRET / JOURNAL_SECRET > 数据目录下的 .secret 随机密钥文件。
 * 备份数据库文件时不包含 .secret，因此单独泄露数据库文件无法解密券商密钥与 OAuth 令牌。
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@server/db";

let cachedKey: { source: string; key: Buffer } | null = null;

const keyMaterial = (): Buffer => {
  const secret = process.env.FUPANBOOK_SECRET ?? process.env.JOURNAL_SECRET;
  if (secret && secret.length > 0) {
    const tag = `env:${secret.length}:${secret.slice(0, 8)}`;
    if (cachedKey?.source === tag) return cachedKey.key;
    const key = scryptSync(secret, "fupanbook-v2-key-derivation", 32);
    cachedKey = { source: tag, key };
    return key;
  }
  const dir = dataDir();
  const keyPath = join(dir, ".secret");
  if (!existsSync(keyPath)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(keyPath, randomBytes(32).toString("hex"), { mode: 0o600 });
  }
  const raw = readFileSync(keyPath, "utf8").trim();
  const tag = `file:${keyPath}:${raw.slice(0, 8)}`;
  if (cachedKey?.source === tag) return cachedKey.key;
  const key = Buffer.from(raw, "hex");
  cachedKey = { source: tag, key };
  return key;
};

export const encryptJson = (value: unknown): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyMaterial(), iv);
  const plaintext = Buffer.from(JSON.stringify(value), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return [
    iv.toString("base64"),
    encrypted.toString("base64"),
    cipher.getAuthTag().toString("base64"),
  ].join(".");
};

export const decryptJson = <T>(envelope: string): T => {
  const [iv, encrypted, tag] = envelope.split(".");
  if (!iv || !encrypted || !tag) throw new Error("凭据密文格式无效");
  const decipher = createDecipheriv("aes-256-gcm", keyMaterial(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(encrypted, "base64")),
    decipher.final(),
  ]);
  return JSON.parse(plaintext.toString("utf8")) as T;
};

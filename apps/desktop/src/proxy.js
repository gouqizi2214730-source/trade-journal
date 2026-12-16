/**
 * 通过 Electron session 解析操作系统代理配置，供嵌入式服务端访问券商 API。
 */
const { session } = require("electron");
const { log } = require("./logger");

const PROBE_URLS = ["https://api.exness.com", "https://api.bybit.com"];

function parsePacEntry(pac) {
  if (!pac || typeof pac !== "string") return null;
  for (const part of pac.split(";")) {
    const trimmed = part.trim();
    if (!trimmed || /^DIRECT$/i.test(trimmed)) return null;
    const match = /^(PROXY|HTTP|HTTPS)\s+([^\s;]+)$/i.exec(trimmed);
    if (match) {
      const scheme = match[1].toUpperCase() === "HTTPS" ? "https" : "http";
      return `${scheme}://${match[2]}`;
    }
  }
  return null;
}

async function resolveSystemProxy() {
  for (const url of PROBE_URLS) {
    try {
      const pac = await session.defaultSession.resolveProxy(url);
      const parsed = parsePacEntry(pac);
      if (parsed) {
        log("resolved system proxy for", url, "->", parsed);
        return parsed;
      }
    } catch (err) {
      log("resolveProxy failed", url, err && err.message);
    }
  }
  return null;
}

module.exports = { resolveSystemProxy };

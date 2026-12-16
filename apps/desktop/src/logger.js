/**
 * 简单按大小轮转的本地文件日志（app.log / server.log）。
 */
const fs = require("node:fs");
const path = require("node:path");
const { logDir } = require("./config");

const MAX_LOG_BYTES = 5 * 1024 * 1024;

function rotateIfNeeded(file) {
  try {
    const st = fs.statSync(file);
    if (st.size >= MAX_LOG_BYTES) {
      const prev = `${file}.1`;
      try {
        fs.unlinkSync(prev);
      } catch {
        /* ignore */
      }
      fs.renameSync(file, prev);
    }
  } catch {
    /* file does not exist yet */
  }
}

function append(filename, line) {
  try {
    const dir = logDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, filename);
    rotateIfNeeded(file);
    fs.appendFileSync(file, line, "utf8");
  } catch {
    /* logging must never break the app */
  }
}

function log(...args) {
  append("app.log", `[${new Date().toISOString()}] ${args.join(" ")}\n`);
}

function logServer(chunk) {
  const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
  if (text) append("server.log", text);
}

module.exports = { log, logServer };

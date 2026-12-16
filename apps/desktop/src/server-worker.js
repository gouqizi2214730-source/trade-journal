/**
 * Electron utilityProcess 启动引导脚本（打包在 app.asar/src 内）。
 *
 * Electron 37 的 utilityProcess 经由 V8 启动快照初始化，不会重新读取子进程传入的
 * process.env.NODE_PATH；因此在此显式把 app.asar.unpacked/node_modules 等路径注入
 * Module._nodeModulePaths 与 Module.globalPaths 后，再加载外部单文件服务端 index.cjs，
 * 确保 better-sqlite3 / bindings / file-uri-to-path 原生模块能被正确解析。
 */
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");

const extraDirs = (process.env.FUPANBOOK_NODE_PATH || "")
  .split(path.delimiter)
  .map((dir) => dir.trim())
  .filter((dir) => dir && fs.existsSync(dir));

if (extraDirs.length > 0) {
  const originalNodeModulePaths = Module._nodeModulePaths.bind(Module);
  Module._nodeModulePaths = function patchedNodeModulePaths(from) {
    return [...extraDirs, ...originalNodeModulePaths(from)];
  };
  for (const dir of [...extraDirs].reverse()) {
    if (!Module.globalPaths.includes(dir)) {
      Module.globalPaths.unshift(dir);
    }
  }
}

const serverEntry = process.env.FUPANBOOK_SERVER_ENTRY;
if (!serverEntry) {
  console.error("[fupanbook-worker] 缺少环境变量 FUPANBOOK_SERVER_ENTRY");
  process.exit(1);
}

try {
  require(serverEntry);
} catch (err) {
  console.error("[fupanbook-worker] 启动服务端失败：", err && err.stack ? err.stack : err);
  process.exit(1);
}

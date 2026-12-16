/**
 * 将构建好的服务端单文件与 Vite 静态前端复制到 apps/desktop/resources-stage，
 * 供 electron-builder 打包进 extraResources（无需再捆绑独立 node.exe）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, "..");
const repoDir = path.resolve(desktopDir, "../..");
const serverDist = path.join(repoDir, "apps/server/dist");
const webDist = path.join(repoDir, "apps/web/dist");
const stageDir = path.join(desktopDir, "resources-stage");
const stageServer = path.join(stageDir, "server");
const stageWeb = path.join(stageDir, "web");

const serverEntry = path.join(serverDist, "index.cjs");
const webEntry = path.join(webDist, "index.html");

if (!fs.existsSync(serverEntry)) {
  throw new Error(`缺少服务端构建产物：${serverEntry}（请先运行 pnpm build:server）`);
}
if (!fs.existsSync(webEntry)) {
  throw new Error(`缺少前端构建产物：${webEntry}（请先运行 pnpm build:web）`);
}

fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(stageServer, { recursive: true });
fs.mkdirSync(stageWeb, { recursive: true });

// 仅复制运行时所需文件（跳过 .map 减小安装包体积）
for (const entry of fs.readdirSync(serverDist)) {
  if (entry.endsWith(".map")) continue;
  fs.cpSync(path.join(serverDist, entry), path.join(stageServer, entry), { recursive: true });
}

fs.cpSync(webDist, stageWeb, { recursive: true });

const sizeMb = (fs.statSync(path.join(stageServer, "index.cjs")).size / (1024 * 1024)).toFixed(2);
console.log(`[desktop:stage] 完成：server/index.cjs (${sizeMb} MB) + web/`);

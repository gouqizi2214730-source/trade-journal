/**
 * 复盘本服务端入口（支持独立 Node/Docker 运行，以及 Electron utilityProcess 嵌入式运行）。
 */
import fs from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { closeDatabase, dataDir, db } from "@server/db";
import { configureGlobalProxy } from "@server/net/proxy";
import { registerShutdownHook } from "@server/routes/system";
import { getProxyUrl } from "@server/services/settings";
import { createApp } from "./app";

function resolveWebDir(): string | undefined {
  if (process.env.FUPANBOOK_WEB_DIR) return process.env.FUPANBOOK_WEB_DIR;
  const candidates = [
    path.resolve(process.cwd(), "../web/dist"),
    path.resolve(process.cwd(), "apps/web/dist"),
    path.resolve(process.cwd(), "web"),
  ];
  return candidates.find((dir) => fs.existsSync(path.join(dir, "index.html")));
}

function main() {
  // 1. 先按环境变量配置代理，再打开数据库读取用户手动保存的代理覆盖项（代理格式异常时回退直连，避免阻断启动）
  try {
    configureGlobalProxy();
  } catch (err) {
    console.warn(
      "[fupanbook] 忽略无效的环境变量代理，已回退直连：",
      err instanceof Error ? err.message : err,
    );
  }
  void db; // 触发数据库初始化与迁移
  const savedProxy = getProxyUrl();
  if (savedProxy) {
    try {
      configureGlobalProxy({ proxyUrl: savedProxy });
    } catch (err) {
      console.warn(
        "[fupanbook] 忽略无效的已保存代理，已回退直连：",
        err instanceof Error ? err.message : err,
      );
    }
  }

  const hostname = process.env.HOSTNAME || "127.0.0.1";
  const port = Number(process.env.PORT || 34781);
  const webDir = resolveWebDir();
  const app = createApp({ webDir });

  let shuttingDown = false;
  let server: ReturnType<typeof serve> | null = null;

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await new Promise<void>((resolve) => {
      if (!server) return resolve();
      const timer = setTimeout(resolve, 2500);
      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    closeDatabase();
  };

  registerShutdownHook(shutdown);

  server = serve(
    {
      fetch: app.fetch,
      hostname,
      port,
    },
    (info) => {
      const url = `http://${hostname}:${info.port}`;
      console.log(
        `[fupanbook] 服务已启动：${url}（数据目录：${dataDir()}${webDir ? `，静态前端：${webDir}` : ""}）`,
      );
      const parentPort = (
        process as unknown as {
          parentPort?: {
            postMessage: (msg: unknown) => void;
            on: (event: string, fn: (e: { data?: unknown }) => void) => void;
          };
        }
      ).parentPort;
      if (parentPort) {
        parentPort.postMessage({ type: "ready", port: info.port, url });
        parentPort.on("message", (event) => {
          const msg = event?.data as { type?: string } | undefined;
          if (msg?.type === "shutdown") {
            void shutdown().finally(() => {
              try {
                parentPort.postMessage({ type: "stopped" });
              } catch {
                /* ignore */
              }
              process.exit(0);
            });
          }
        });
      }
    },
  );

  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      void shutdown().finally(() => process.exit(0));
    });
  }
}

main();

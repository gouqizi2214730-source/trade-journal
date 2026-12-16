/**
 * 复盘本 Hono HTTP 应用工厂。
 * 统一挂载全部业务 API、系统运维 API、长桥 OAuth 回调、入场位置标注接口，
 * 以及生产环境下的 Vite SPA 静态资源与 History API 回退。
 */
import fs from "node:fs";
import path from "node:path";
import { Hono, type Context } from "hono";
import { isRequestAuthorized } from "@server/services/auth";

import * as accountsRoute from "./routes/handlers/accounts/route";
import * as accountByIdRoute from "./routes/handlers/accounts/[id]/route";
import * as accountActionsRoute from "./routes/handlers/accounts/[id]/actions/route";
import * as adherenceRoute from "./routes/handlers/adherence/route";
import * as aiAskRoute from "./routes/handlers/ai/ask/route";
import * as aiCritiqueRoute from "./routes/handlers/ai/critique/route";
import * as aiRecapRoute from "./routes/handlers/ai/recap/route";
import * as analysisRoute from "./routes/handlers/analysis/route";
import * as attachmentsRoute from "./routes/handlers/attachments/route";
import * as attachmentByIdRoute from "./routes/handlers/attachments/[id]/route";
import * as authRoute from "./routes/handlers/auth/route";
import * as brokersRoute from "./routes/handlers/brokers/route";
import * as calendarRoute from "./routes/handlers/calendar/route";
import * as demoRoute from "./routes/handlers/demo/route";
import * as executionsRoute from "./routes/handlers/executions/route";
import * as exportRoute from "./routes/handlers/export/route";
import * as foldersRoute from "./routes/handlers/folders/route";
import * as folderByIdRoute from "./routes/handlers/folders/[id]/route";
import * as importRoute from "./routes/handlers/import/route";
import * as journalRoute from "./routes/handlers/journal/route";
import * as journalDateRoute from "./routes/handlers/journal/[date]/route";
import * as mdConnectionsRoute from "./routes/handlers/market-data/connections/route";
import * as mdCsvRoute from "./routes/handlers/market-data/csv/route";
import * as notesRoute from "./routes/handlers/notes/route";
import * as noteByIdRoute from "./routes/handlers/notes/[id]/route";
import * as perfTrendsRoute from "./routes/handlers/performance-trends/route";
import * as playbooksRoute from "./routes/handlers/playbooks/route";
import * as playbookByIdRoute from "./routes/handlers/playbooks/[id]/route";
import * as propCsvRoute from "./routes/handlers/prop-firms/csv/route";
import * as propFirmsRoute from "./routes/handlers/prop-firms/route";
import * as settingsRoute from "./routes/handlers/settings/route";
import * as statsRoute from "./routes/handlers/stats/route";
import * as tradeExplorerRoute from "./routes/handlers/trade-explorer/route";
import * as tradesRoute from "./routes/handlers/trades/route";
import * as tradesBulkRoute from "./routes/handlers/trades/bulk/route";
import * as tradesLookupRoute from "./routes/handlers/trades/lookup/route";
import * as tradeByKeyRoute from "./routes/handlers/trades/[key]/route";
import * as tradeMdRoute from "./routes/handlers/trades/[key]/market-data/route";
import * as tradeNavRoute from "./routes/handlers/trades/[key]/navigation/route";
import * as tradeRulesRoute from "./routes/handlers/trades/[key]/rules/route";
import * as workspaceRoute from "./routes/handlers/workspace/[resource]/route";

import * as locationRoute from "./routes/location";
import * as longbridgeRoute from "./routes/longbridge";
import {
  accountCredentialsPatch,
  brokerTestPost,
  healthGet,
  syncLogsGet,
  systemBackupGet,
  systemBackupPost,
  systemCacheDelete,
  systemInfoGet,
  systemProxyPut,
  systemShutdownPost,
} from "./routes/system";

type WebHandler = (
  request: Request,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response> | Response;

type SimpleHandler = (request: Request) => Promise<Response> | Response;

const wrap = (fn: SimpleHandler) => (c: Context) => fn(c.req.raw);

const wrapParams = (fn: WebHandler, keys: string[]) => (c: Context) => {
  const params: Record<string, string> = {};
  for (const k of keys) params[k] = c.req.param(k) ?? "";
  return fn(c.req.raw, { params: Promise.resolve(params) });
};

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".csv": "text/csv; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

export interface CreateAppOptions {
  /** 可选：前端 Vite 打包产物目录（生产与 Electron 模式提供） */
  webDir?: string;
}

export function createApp(options: CreateAppOptions = {}): Hono {
  const app = new Hono();

  // 基础安全响应头
  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set("X-Content-Type-Options", "nosniff");
    c.res.headers.set("X-Frame-Options", "SAMEORIGIN");
    c.res.headers.set("Referrer-Policy", "same-origin");
  });

  // ---- 系统运维与健康检查 ----
  app.get("/api/health", wrap(healthGet));
  app.get("/api/system/info", wrap(systemInfoGet));
  app.post("/api/system/shutdown", wrap(systemShutdownPost));
  app.get("/api/system/backup", wrap(systemBackupGet));
  app.post("/api/system/backup", wrap(systemBackupPost));
  app.put("/api/system/proxy", wrap(systemProxyPut));
  app.delete("/api/system/cache", wrap(systemCacheDelete));
  app.get("/api/sync-logs", wrap(syncLogsGet));

  // ---- 认证 ----
  app.get("/api/auth", wrap(authRoute.GET));
  app.post("/api/auth", wrap(authRoute.POST));
  app.delete("/api/auth", wrap(authRoute.DELETE));

  // ---- 券商与账户 ----
  app.get("/api/brokers", wrap(brokersRoute.GET));
  app.post("/api/brokers/test", wrap(brokerTestPost));
  app.get("/api/accounts", wrap(accountsRoute.GET));
  app.post("/api/accounts", wrap(accountsRoute.POST));
  app.patch(
    "/api/accounts/:id/credentials",
    wrapParams(accountCredentialsPatch as WebHandler, ["id"]),
  );
  app.post("/api/accounts/:id/actions", wrapParams(accountActionsRoute.POST as WebHandler, ["id"]));
  app.patch("/api/accounts/:id", wrapParams(accountByIdRoute.PATCH as WebHandler, ["id"]));
  app.delete("/api/accounts/:id", wrapParams(accountByIdRoute.DELETE as WebHandler, ["id"]));

  // ---- 长桥 OAuth & 入场位置标注 ----
  app.get("/api/longbridge", wrap(longbridgeRoute.GET));
  app.post("/api/longbridge", wrap(longbridgeRoute.POST));
  app.get("/api/location", wrap(locationRoute.GET));
  app.post("/api/location", wrap(locationRoute.POST));

  // ---- 交易与执行（静态子路径放在 :key 之前） ----
  app.get("/api/trades", wrap(tradesRoute.GET));
  app.post("/api/trades/bulk", wrap(tradesBulkRoute.POST));
  app.get("/api/trades/lookup", wrap(tradesLookupRoute.GET));
  app.get("/api/trades/:key/market-data", wrapParams(tradeMdRoute.GET as WebHandler, ["key"]));
  app.post("/api/trades/:key/market-data", wrapParams(tradeMdRoute.POST as WebHandler, ["key"]));
  app.get("/api/trades/:key/navigation", wrapParams(tradeNavRoute.GET as WebHandler, ["key"]));
  app.get("/api/trades/:key/rules", wrapParams(tradeRulesRoute.GET as WebHandler, ["key"]));
  app.post("/api/trades/:key/rules", wrapParams(tradeRulesRoute.POST as WebHandler, ["key"]));
  app.get("/api/trades/:key", wrapParams(tradeByKeyRoute.GET as WebHandler, ["key"]));
  app.patch("/api/trades/:key", wrapParams(tradeByKeyRoute.PATCH as WebHandler, ["key"]));
  app.delete("/api/trades/:key", wrapParams(tradeByKeyRoute.DELETE as WebHandler, ["key"]));
  app.post("/api/executions", wrap(executionsRoute.POST));

  // ---- 统计、分析、日历、导入导出 ----
  app.get("/api/stats", wrap(statsRoute.GET));
  app.get("/api/calendar", wrap(calendarRoute.GET));
  app.get("/api/analysis", wrap(analysisRoute.GET));
  app.get("/api/adherence", wrap(adherenceRoute.GET));
  app.get("/api/performance-trends", wrap(perfTrendsRoute.GET));
  app.get("/api/trade-explorer", wrap(tradeExplorerRoute.GET));
  app.get("/api/import", wrap(importRoute.GET));
  app.post("/api/import", wrap(importRoute.POST));
  app.get("/api/export", wrap(exportRoute.GET));
  app.post("/api/demo", wrap(demoRoute.POST));

  // ---- 行情数据源 ----
  app.get("/api/market-data/connections", wrap(mdConnectionsRoute.GET));
  app.post("/api/market-data/connections", wrap(mdConnectionsRoute.POST));
  app.get("/api/market-data/csv", wrap(mdCsvRoute.GET));
  app.post("/api/market-data/csv", wrap(mdCsvRoute.POST));

  // ---- 日志、笔记、附件、策略、工作区 ----
  app.get("/api/journal", wrap(journalRoute.GET));
  app.get("/api/journal/:date", wrapParams(journalDateRoute.GET as WebHandler, ["date"]));
  app.put("/api/journal/:date", wrapParams(journalDateRoute.PUT as WebHandler, ["date"]));
  app.get("/api/notes", wrap(notesRoute.GET));
  app.post("/api/notes", wrap(notesRoute.POST));
  app.patch("/api/notes/:id", wrapParams(noteByIdRoute.PATCH as WebHandler, ["id"]));
  app.delete("/api/notes/:id", wrapParams(noteByIdRoute.DELETE as WebHandler, ["id"]));
  app.post("/api/folders", wrap(foldersRoute.POST));
  app.delete("/api/folders/:id", wrapParams(folderByIdRoute.DELETE as WebHandler, ["id"]));
  app.get("/api/attachments", wrap(attachmentsRoute.GET));
  app.post("/api/attachments", wrap(attachmentsRoute.POST));
  app.get("/api/attachments/:id", wrapParams(attachmentByIdRoute.GET as WebHandler, ["id"]));
  app.delete("/api/attachments/:id", wrapParams(attachmentByIdRoute.DELETE as WebHandler, ["id"]));
  app.get("/api/playbooks", wrap(playbooksRoute.GET));
  app.post("/api/playbooks", wrap(playbooksRoute.POST));
  app.patch("/api/playbooks/:id", wrapParams(playbookByIdRoute.PATCH as WebHandler, ["id"]));
  app.delete("/api/playbooks/:id", wrapParams(playbookByIdRoute.DELETE as WebHandler, ["id"]));
  app.get("/api/workspace/:resource", wrapParams(workspaceRoute.GET as WebHandler, ["resource"]));
  app.post("/api/workspace/:resource", wrapParams(workspaceRoute.POST as WebHandler, ["resource"]));
  app.delete(
    "/api/workspace/:resource",
    wrapParams(workspaceRoute.DELETE as WebHandler, ["resource"]),
  );

  // ---- 资助账户（Prop firms） ----
  app.get("/api/prop-firms", wrap(propFirmsRoute.GET));
  app.post("/api/prop-firms", wrap(propFirmsRoute.POST));
  app.post("/api/prop-firms/csv", wrap(propCsvRoute.POST));

  // ---- AI 复盘 ----
  app.post("/api/ai/ask", wrap(aiAskRoute.POST));
  app.post("/api/ai/critique", wrap(aiCritiqueRoute.POST));
  app.post("/api/ai/recap", wrap(aiRecapRoute.POST));

  // ---- 设置 ----
  app.get("/api/settings", wrap(settingsRoute.GET));
  app.patch("/api/settings", wrap(settingsRoute.PATCH));

  // 未知 API 路径统一返回 JSON 404
  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

  // ---- 生产环境静态 SPA 服务 ----
  const webDir = options.webDir ? path.resolve(options.webDir) : null;
  if (webDir && fs.existsSync(path.join(webDir, "index.html"))) {
    const indexHtml = () => fs.readFileSync(path.join(webDir, "index.html"));
    app.get("*", (c) => {
      const reqPath = new URL(c.req.url).pathname;
      if (
        reqPath !== "/login" &&
        !reqPath.startsWith("/assets/") &&
        !reqPath.startsWith("/fonts/") &&
        !reqPath.startsWith("/licenses/") &&
        !isRequestAuthorized(c.req.raw)
      ) {
        return c.redirect("/login", 302);
      }
      let decodedPath = "/";
      try {
        decodedPath = decodeURIComponent(reqPath);
      } catch {
        return new Response("Bad Request", { status: 400 });
      }
      const safeRel = path.normalize(decodedPath).replace(/^(\.\.(\/|\\|$))+/, "");
      const candidate = path.join(webDir, safeRel);
      const insideWebDir = candidate === webDir || candidate.startsWith(webDir + path.sep);
      if (insideWebDir && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const ext = path.extname(candidate).toLowerCase();
        const isHashed = reqPath.startsWith("/assets/");
        return new Response(fs.readFileSync(candidate), {
          status: 200,
          headers: {
            "Content-Type": MIME[ext] ?? "application/octet-stream",
            "Cache-Control": isHashed ? "public, max-age=31536000, immutable" : "no-cache",
          },
        });
      }
      return new Response(indexHtml(), {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      });
    });
  }

  return app;
}

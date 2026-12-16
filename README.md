# 复盘本（FupanBook）2.0

本地优先、完全独立维护的中文交易复盘与券商同步系统。所有交易记录、复盘笔记、附件截图、K 线缓存与加密凭据均保存在你自己的本地 SQLite 数据库中。

> **免责声明**：本软件仅用于交易记录整理与个人复盘统计，不构成任何投资建议。

---

## v2.0 核心升级

- **彻底脱离 Next.js 与上游定时合并**：移除 `next`、脆弱的构建期正则补丁 `zh/apply.mjs`、独立 `node.exe` 捆绑以及上游自动合并流水线，全部简体中文与定制功能均原生集成在源码中。
- **全新轻量架构**：
  - **后端（`apps/server`）**：Node.js 22 + [Hono](https://hono.dev/) + `better-sqlite3` + Drizzle ORM，打包为单个 `dist/index.cjs`（~3.8 MB）。
  - **前端（`apps/web`）**：React 19 + Vite 7 + React Router 7 + Tailwind CSS v4 SPA，按路由与图表库分包。
  - **桌面端（`apps/desktop`）**：Electron 37 通过内置 `utilityProcess.fork()` 直接托管服务端，不再额外捆绑 `node.exe`，支持系统托盘、定时同步、每日在线压缩备份与 GitHub Releases 自动更新。
  - **共享包（`packages/*`）**：`@fupanbook/core`（撮合、统计与纯入场位置分析引擎）、`@fupanbook/importers`（11+ 券商账单解析器）、`@fupanbook/shared`（前后端共享类型与预设）。
- **原生 Exness 官方 Trader API v1 支持（严格只读）**：
  - **账户与成交同步**：余额、净值、已用保证金、杠杆、币种自动识别、当前持仓、分页历史成交（`reportedGrossPnl` 精确外汇/黄金/CFD 盈亏、独立佣金 `commission` 与隔夜息 `swap`、按 `position_id` 隔离锁仓/双向持仓、从历史订单回填止损/止盈参考价）。
  - **历史 K 线行情**：用于已平仓交易的 K 线回放与 MAE/MFE 估算；在「账户」页连接 Exness 后自动复用只读凭据，也可在「设置 → 行情数据」配置独立凭据。
  - **入场位置自动标注**：将 `位置·…` / `时段·…` 自动标注从 Bybit 扩展至 **Bybit + Exness**，支持外汇/CFD 周末休市向前跳过最多 5 个 UTC 自然日，并注明 Tick 成交量口径。
- **存储、同步与网络升级**：
  - 全新 `fupanbook.db` 数据库结构（WAL、外键约束、复合索引、版本化迁移、基于 `total_changes()` 的零陈旧查询缓存），**不会修改或删除旧版 `journal.db`**。
  - 历史 K 线增量缓存写入 SQLite `candles_cache` / `candles_coverage`，替代旧版全量重写 JSON 文件。
  - 统一 `undici` 全局代理调度（支持桌面端自动读取系统代理或在「设置 → 数据与备份 → 网络代理」中实时保存）。
  - 服务端按账户互斥锁（防止并发重复同步）、增量游标、`sync_logs` 同步历史记录与密钥轮换弹窗。
  - 通过 SQLite 在线备份 API 生成一致的 `.db.gz` 压缩快照，无需关闭应用。

---

## 接入 Exness 官方 API

> **重要限制**：Exness 官方 Trader API 仅支持 **Exness 原生平台交易账户**，**不支持**标准 MT4 / MT5 账户。如使用 MT4 / MT5，请继续使用「导入 → 上传文件」导入账单。

1. 登录 Exness 个人专区 → **API 密钥管理（Key Management）**，创建一个 **仅限读取 / 历史与行情** 的 Ed25519 API 密钥对。
2. 在复盘本打开 **导入 → 连接券商**，选择 **Exness**，填入：
   - **Exness 交易账户 ID**（纯数字）
   - **API Key**（`EXN-API-KEY`）
   - **Ed25519 私钥**（支持 128 位十六进制密钥、64 位十六进制种子、PKCS#8 PEM 或 Base64，也支持点击「导入密钥文件」选择 `.pem` / `.key` / `.txt`）
   - **网关地址**（默认 `https://api.exness.com`；若遇到浏览器安全校验拦截，请改为 `https://api.exness-api.com` 或 Exness 密钥管理页提供的专用 DNS 域名）
3. 点击 **测试连接** 验证余额与净值后，再点击 **连接并同步**。

**安全边界**：

- Exness 客户端在代码层面**严格限制为仅发送 `GET` 请求**，并锁定 HTTPS 域名为 `*.exness.com` 与 `*.exness-api.com`（拒绝 HTTP 重定向）。
- 所有私钥与密钥均使用本地随机密钥加密（AES-256-GCM）存储在 SQLite 中，不会回传浏览器，也不会出现在 JSON/CSV 导出或报错日志中。
- Exness 股票与指数品种暂不支持通过标准 API 拉取行情，但手工平仓成交仍会从历史成交记录中同步。

---

## 其他已支持的券商与数据源

- **Bybit V5**：支持合约与现货（`.SPOT`）成交同步、公开 K 线行情与入场位置自动标注。
- **长桥（Longbridge）**：支持 OAuth 2.0 PKCE 浏览器一键授权与账户页重新授权（令牌加密存入 `oauth_tokens`）。
- **多券商 SDK & 文件导入**：保留原有全部 `@luxalgo/broker-sdk` 券商连接与 11+ 种 CSV/XLSX/Flex XML 账单导入器，以及 AI 复盘、Prop Firms、策略手册、K 线回放、附件截图粘贴与 PDF/PNG 导出。

---

## 数据库与备份说明

- 默认数据目录：`./data`（桌面端为 `%APPDATA%\FupanBook\data`），数据库文件名为 **`fupanbook.db`**。
- 若同目录下存在 v1 旧版 `journal.db`，复盘本 2.0 会自动将其原样保留并在「设置 → 数据与备份」中给出提示。
- 在线备份生成 `复盘本备份-YYYYMMDD-HHMMSS.db.gz`（兼容旧备份命名 `复盘本备份-*.db(.gz)`）。恢复时请先完全退出应用，将 `.db.gz` 解压为 `fupanbook.db` 并覆盖数据目录中的同名文件（同时删除遗留的 `fupanbook.db-wal` / `fupanbook.db-shm`）。

---

## 本地开发与构建

需要 **Node.js 22+** 与 **pnpm 10+**（项目已通过 `packageManager` 固定 pnpm 版本）。

```bash
# 安装依赖
pnpm install

# 同时启动后端（127.0.0.1:34781）与前端 Vite 开发服务器（5173）
pnpm dev

# 代码格式化、类型检查与测试
pnpm format:check
pnpm typecheck
pnpm test
node scripts/check-licenses.mjs

# 生产构建（packages + server 单文件 + web 静态资源）
pnpm build

# 组装 Electron 桌面端运行时资源
pnpm desktop:stage

# 启动生产模式（单进程同时提供 API 与静态前端）
pnpm start
```

Windows 安装程序打包（在 Windows 环境执行）：

```bash
pnpm desktop:stage
cd apps/desktop
npm install --no-audit --no-fund
npx electron-builder --win --x64 --publish never
```

Docker 自托管：

```bash
docker compose up -d --build
```

---

## 开源许可与致谢

本项目采用 **MIT 许可证** 发布，详见 [LICENSE](./LICENSE)。部分早期界面与基础逻辑源自 MIT 许可的开源项目，原始版权声明与第三方致谢请见 [NOTICE.md](./NOTICE.md)。

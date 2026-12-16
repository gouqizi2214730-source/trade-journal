# 复盘本（FupanBook）2.0 — 单容器自托管（Node + Hono + Vite SPA + SQLite）
FROM node:22-slim AS builder
RUN corepack enable
WORKDIR /repo
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps/server/package.json ./apps/server/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN pnpm install --frozen-lockfile
COPY apps/server ./apps/server
COPY apps/web ./apps/web
RUN pnpm build

FROM node:22-slim AS runner
ENV NODE_ENV=production
ENV FUPANBOOK_DATA_DIR=/data
ENV FUPANBOOK_WEB_DIR=/app/web
ENV PORT=34781
ENV HOSTNAME=0.0.0.0
WORKDIR /app
# 仅保留单文件服务端、better-sqlite3 原生模块及静态前端
RUN npm init -y >/dev/null 2>&1 && npm install --no-audit --no-fund better-sqlite3@12.11.1
COPY --from=builder /repo/apps/server/dist/index.cjs ./index.cjs
COPY --from=builder /repo/apps/web/dist ./web
RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME /data
EXPOSE 34781
CMD ["node", "index.cjs"]

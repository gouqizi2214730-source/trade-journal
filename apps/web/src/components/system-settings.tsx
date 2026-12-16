/**
 * 设置页「系统、网络与备份」面板：
 * - 版本、SQLite 架构版本、数据库路径与大小、旧版 journal.db 共存提示
 * - 全局 HTTP/HTTPS 代理配置（PUT /api/system/proxy）
 * - K 线缓存计数与一键清理（DELETE /api/system/cache）
 * - 在线 gzip 备份触发与历史备份列表（GET/POST /api/system/backup）
 */
import { useEffect, useState } from "react";
import { Database, Globe, HardDriveDownload, RefreshCw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { postJson, useApi } from "@/lib/use-api";

interface SystemInfo {
  name: string;
  version: string;
  schemaVersion: number;
  nodeVersion: string;
  dataDir: string;
  databaseFile: string;
  databaseSizeBytes: number;
  hasLegacyDatabase: boolean;
  cachedCandles: number;
  locatedTrades: number;
  proxy: {
    active: boolean;
    mode: string;
    url?: string | null;
  };
  configuredProxyUrl: string | null;
}

interface BackupEntry {
  name: string;
  file: string;
  size: number;
  createdAt: string;
}

const fmtBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const fmtTime = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
};

export function SystemSettings() {
  const infoApi = useApi<SystemInfo>("/api/system/info");
  const backupApi = useApi<{ backups: BackupEntry[] }>("/api/system/backup");
  const info = infoApi.data;

  const [proxyInput, setProxyInput] = useState("");
  const [proxyBusy, setProxyBusy] = useState(false);
  const [proxyMsg, setProxyMsg] = useState("");
  const [proxyErr, setProxyErr] = useState("");

  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMsg, setBackupMsg] = useState("");
  const [backupErr, setBackupErr] = useState("");

  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheMsg, setCacheMsg] = useState("");

  useEffect(() => {
    if (info) setProxyInput(info.configuredProxyUrl ?? "");
  }, [info]);

  const saveProxy = async (event: React.FormEvent) => {
    event.preventDefault();
    setProxyBusy(true);
    setProxyMsg("");
    setProxyErr("");
    try {
      await postJson("/api/system/proxy", { proxyUrl: proxyInput.trim() }, "PUT");
      setProxyMsg(
        proxyInput.trim() ? "代理已更新并立即生效。" : "已清除自定义代理，改用系统环境变量或直连。",
      );
      infoApi.refresh();
    } catch (e) {
      setProxyErr(e instanceof Error ? e.message : "代理保存失败");
    } finally {
      setProxyBusy(false);
    }
  };

  const runBackup = async () => {
    setBackupBusy(true);
    setBackupMsg("");
    setBackupErr("");
    try {
      const res = await postJson<{ name?: string; file?: string }>("/api/system/backup", {});
      setBackupMsg(`备份完成：${res.name ?? res.file ?? "已保存"}`);
      backupApi.refresh();
    } catch (e) {
      setBackupErr(e instanceof Error ? e.message : "备份失败");
    } finally {
      setBackupBusy(false);
    }
  };

  const clearCache = async () => {
    setCacheBusy(true);
    setCacheMsg("");
    try {
      await postJson("/api/system/cache", undefined, "DELETE");
      setCacheMsg("已清空本地 K 线缓存。");
      infoApi.refresh();
    } catch (e) {
      setCacheMsg(e instanceof Error ? e.message : "清理失败");
    } finally {
      setCacheBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex-row items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Database className="h-4 w-4" />
              本地数据库与运行信息
            </CardTitle>
            <p className="text-xs text-muted-foreground">
              所有交易记录、复盘笔记、K 线缓存与加密凭据均存储在本地 SQLite 数据库中。
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => infoApi.refresh()}>
            <RefreshCw className={infoApi.loading ? "animate-spin" : undefined} />
            刷新
          </Button>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {info ? (
            <>
              <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">应用版本</dt>
                  <dd className="tabular-nums">
                    v{info.version}（Schema v{info.schemaVersion}）
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">运行时</dt>
                  <dd className="tabular-nums">Node {info.nodeVersion}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">数据库大小</dt>
                  <dd className="tabular-nums">{fmtBytes(info.databaseSizeBytes)}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">缓存 K 线 / 已标注入场</dt>
                  <dd className="tabular-nums">
                    {info.cachedCandles.toLocaleString("zh-CN")} 根 /{" "}
                    {info.locatedTrades.toLocaleString("zh-CN")} 笔
                  </dd>
                </div>
              </dl>
              <div className="rounded-md bg-muted/50 px-3 py-2 font-mono text-xs break-all text-muted-foreground">
                {info.databaseFile}
              </div>
              {info.hasLegacyDatabase && (
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
                  检测到同目录下存在旧版 <code>journal.db</code>。复盘本 v2 使用全新结构的{" "}
                  <code>fupanbook.db</code>，旧库未被修改或删除，可随时保留作归档或自行导出。
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button variant="outline" size="sm" disabled={cacheBusy} onClick={clearCache}>
                  <Trash2 />
                  {cacheBusy ? "正在清理…" : "清空 K 线缓存"}
                </Button>
                {cacheMsg && <span className="text-xs text-muted-foreground">{cacheMsg}</span>}
              </div>
            </>
          ) : (
            <p className="text-muted-foreground">{infoApi.error ?? "正在读取系统信息…"}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Globe className="h-4 w-4" />
            网络代理
            {info?.proxy.active && (
              <Badge variant="secondary" className="text-[11px] font-normal">
                已启用（{info.proxy.mode}）
              </Badge>
            )}
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            用于券商同步（Exness、Bybit、长桥等）与历史行情拉取。留空时自动跟随系统代理或{" "}
            <code>HTTPS_PROXY</code> 环境变量；本地回环地址始终直连。
          </p>
        </CardHeader>
        <CardContent>
          <form onSubmit={saveProxy} className="space-y-2">
            <Label htmlFor="system-proxy-url">HTTP / HTTPS 代理地址</Label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="system-proxy-url"
                value={proxyInput}
                onChange={(e) => setProxyInput(e.target.value)}
                placeholder="例如：http://127.0.0.1:7890（留空为自动/直连）"
                className="font-mono text-xs"
              />
              <Button type="submit" disabled={proxyBusy}>
                {proxyBusy ? "保存中…" : "保存代理"}
              </Button>
            </div>
            {info?.proxy.url && (
              <p className="text-xs text-muted-foreground">当前生效：{info.proxy.url}</p>
            )}
            {proxyMsg && <p className="text-xs text-profit">{proxyMsg}</p>}
            {proxyErr && (
              <p role="alert" className="text-xs text-loss">
                {proxyErr}
              </p>
            )}
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2">
              <HardDriveDownload className="h-4 w-4" />
              在线压缩备份
            </CardTitle>
            <p className="text-xs text-muted-foreground">
              通过 SQLite 在线备份 API 生成一致的 <code>.db.gz</code> 压缩快照，无需关闭应用。
            </p>
          </div>
          <Button size="sm" disabled={backupBusy} onClick={runBackup}>
            <HardDriveDownload />
            {backupBusy ? "正在备份…" : "立即备份"}
          </Button>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {backupMsg && <p className="text-xs text-profit">{backupMsg}</p>}
          {backupErr && (
            <p role="alert" className="text-xs text-loss">
              {backupErr}
            </p>
          )}
          {(backupApi.data?.backups ?? []).length === 0 ? (
            <p className="text-xs text-muted-foreground">
              暂无备份文件。点击右上角「立即备份」创建第一份快照。
            </p>
          ) : (
            <div className="divide-y rounded-md border">
              {(backupApi.data?.backups ?? []).slice(0, 10).map((b) => (
                <div
                  key={b.name}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                >
                  <span className="font-mono">{b.name}</span>
                  <span className="tabular-nums text-muted-foreground">
                    {fmtBytes(b.size)} · {fmtTime(b.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

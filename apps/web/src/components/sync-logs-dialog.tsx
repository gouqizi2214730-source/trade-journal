/**
 * 同步历史日志弹窗（读取 GET /api/sync-logs）。
 */
import { useState } from "react";
import { History, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useApi } from "@/lib/use-api";

interface SyncLogRow {
  id: string;
  accountId: string;
  broker: string;
  status: "ok" | "error";
  inserted: number;
  duplicates: number;
  skipped: number;
  equity: number | null;
  durationMs: number;
  error: string | null;
  startedAt: string;
  finishedAt: string;
}

const fmtTime = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", { hour12: false });
};

export function SyncLogsDialog({
  accountId,
  accountNames,
}: {
  accountId?: string;
  accountNames?: Record<string, string>;
}) {
  const [open, setOpen] = useState(false);
  const url = open
    ? `/api/sync-logs?limit=50${accountId ? `&accountId=${encodeURIComponent(accountId)}` : ""}`
    : null;
  const { data, loading, error, refresh } = useApi<{ logs: SyncLogRow[] }>(url);
  const logs = data?.logs ?? [];

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <History />
          同步记录
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader className="flex-row items-center justify-between gap-2">
          <div>
            <DialogTitle>券商同步记录</DialogTitle>
            <DialogDescription>最近 50 次账户同步的执行结果、新增成交数与耗时。</DialogDescription>
          </div>
          <Button variant="ghost" size="sm" onClick={refresh} disabled={loading}>
            <RefreshCw className={loading ? "animate-spin" : undefined} />
            刷新
          </Button>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto pr-1">
          {error && <p className="text-sm text-loss">{error}</p>}
          {!loading && logs.length === 0 && (
            <p className="py-8 text-center text-sm text-muted-foreground">暂无同步记录。</p>
          )}
          <div className="divide-y">
            {logs.map((log) => (
              <div key={log.id} className="space-y-1 py-2.5 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge variant={log.status === "ok" ? "secondary" : "loss"}>
                      {log.status === "ok" ? "成功" : "失败"}
                    </Badge>
                    <span className="font-medium">
                      {accountNames?.[log.accountId] ?? log.broker}
                    </span>
                    <span className="text-xs uppercase text-muted-foreground">{log.broker}</span>
                  </div>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {fmtTime(log.finishedAt)} · {(log.durationMs / 1000).toFixed(2)}s
                  </span>
                </div>
                {log.status === "ok" ? (
                  <p className="text-xs tabular-nums text-muted-foreground">
                    新增 {log.inserted} 笔 · 去重 {log.duplicates} 笔 · 跳过 {log.skipped} 笔
                  </p>
                ) : (
                  log.error && <p className="text-xs text-loss">{log.error}</p>
                )}
              </div>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

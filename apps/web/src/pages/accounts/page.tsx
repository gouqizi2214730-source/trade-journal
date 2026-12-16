"use client";

import { Suspense, useMemo, useState } from "react";
import { Archive, ArchiveRestore, Plus, RefreshCw, Trash2 } from "lucide-react";
import { AccountCreateForm } from "@/components/account-create-form";
import {
  AccountCredentialsDialog,
  type CredentialFieldSpec,
} from "@/components/account-credentials-dialog";
import { LongbridgeReauth } from "@/components/longbridge-oauth";
import { SyncLogsDialog } from "@/components/sync-logs-dialog";
import { FilterBar } from "@/components/filter-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { labelAccountKind } from "@/lib/labels";
import { postJson, useApi } from "@/lib/use-api";
import { fmtMoney } from "@/lib/utils";
import { MonetaryValue, MonetaryField } from "@/components/privacy";

interface BrokerDescriptor {
  id: string;
  displayName: string;
  credentials: CredentialFieldSpec[];
  authMode?: "credentials" | "oauth";
}

interface AccountRow {
  id: string;
  name: string;
  broker: string;
  kind: "sync" | "import" | "manual";
  currency: string;
  initialBalance: number;
  profitCalcMethod: "fifo" | "lifo" | "wavg";
  autoSync: boolean;
  lastSyncAt: string | null;
  lastSyncStatus?: "ok" | "error" | null;
  lastSyncError?: string | null;
  syncing?: boolean;
  archivedAt: string | null;
  connected: boolean;
  snapshot: {
    equity: number;
    balance?: number | null;
    leverage?: string | null;
    positions: unknown[];
  } | null;
}

const fmtSyncTime = (iso: string | null) => {
  if (!iso) return "尚未同步";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace("T", " ");
  return d.toLocaleString("zh-CN", { hour12: false });
};

export default function AccountsPage() {
  return (
    <Suspense>
      <Accounts />
    </Suspense>
  );
}

function Accounts() {
  const { data, refresh } = useApi<{ accounts: AccountRow[] }>("/api/accounts");
  const { data: brokersData } = useApi<{ brokers: BrokerDescriptor[] }>("/api/brokers");
  const [syncing, setSyncing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const brokerById = useMemo(
    () => new Map((brokersData?.brokers ?? []).map((b) => [b.id, b])),
    [brokersData],
  );
  const accountNames = useMemo(
    () => Object.fromEntries((data?.accounts ?? []).map((a) => [a.id, a.name])),
    [data],
  );

  const action = async <T = unknown,>(id: string, body: Record<string, unknown>) => {
    const result = await postJson<T>(`/api/accounts/${id}/actions`, body);
    refresh();
    return result;
  };

  const sync = async (id: string) => {
    setSyncing(id);
    try {
      const { sync: outcome } = await action<{
        sync: { inserted: number; skipped: number; skippedReasons: string[] };
      }>(id, { action: "sync" });
      if (outcome.skipped > 0)
        alert(
          `同步完成，新增 ${outcome.inserted} 笔成交。跳过了 ${outcome.skipped} 条券商记录：${outcome.skippedReasons.join(" ")}`,
        );
    } catch (error) {
      alert(error instanceof Error ? error.message : "同步失败");
    } finally {
      setSyncing(null);
    }
  };

  return (
    <div>
      <FilterBar
        title={"账户"}
        actions={
          <div className="flex items-center gap-2">
            <SyncLogsDialog accountNames={accountNames} />
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus />
              新建账户
            </Button>
          </div>
        }
      />
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>新建账户</DialogTitle>
            <DialogDescription>为手动录入或文件导入的交易创建一个账户。</DialogDescription>
          </DialogHeader>
          <AccountCreateForm
            showTitle={false}
            onCreated={() => {
              refresh();
              setCreating(false);
            }}
          />
        </DialogContent>
      </Dialog>
      <div className="grid gap-3 p-4 md:grid-cols-2">
        {data?.accounts.length === 0 && (
          <p className="col-span-full py-16 text-center text-sm text-muted-foreground">
            还没有账户——点「新建账户」创建第一个。
          </p>
        )}
        {data?.accounts.map((account) => {
          const brokerMeta = brokerById.get(account.broker);
          const isBusy = syncing === account.id || Boolean(account.syncing);
          return (
            <Card key={account.id} className={account.archivedAt ? "opacity-60" : undefined}>
              <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
                <CardTitle className="min-w-0 flex-1 text-base font-semibold normal-case tracking-normal text-foreground">
                  <span className="block break-words">{account.name}</span>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <Badge variant="secondary">{labelAccountKind(account.kind)}</Badge>
                    {account.currency && (
                      <Badge variant="outline" className="text-[11px] font-normal">
                        {account.currency}
                      </Badge>
                    )}
                    {account.broker && (
                      <span className="text-xs font-normal text-muted-foreground">
                        {brokerMeta?.displayName ?? account.broker}
                      </span>
                    )}
                    {account.kind === "sync" && account.lastSyncStatus === "error" && (
                      <Badge
                        variant="loss"
                        className="text-[11px] font-normal"
                        title={account.lastSyncError ?? "上次同步失败"}
                      >
                        同步异常
                      </Badge>
                    )}
                  </div>
                </CardTitle>
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  {account.broker === "longbridge" && (
                    <LongbridgeReauth accountId={account.id} onDone={refresh} />
                  )}
                  {account.kind === "sync" &&
                    brokerMeta &&
                    brokerMeta.credentials.length > 0 &&
                    account.broker !== "longbridge" && (
                      <AccountCredentialsDialog
                        accountId={account.id}
                        accountName={account.name}
                        brokerName={brokerMeta.displayName}
                        fields={brokerMeta.credentials}
                        onUpdated={refresh}
                      />
                    )}
                  {account.kind === "sync" && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      disabled={isBusy}
                      onClick={() => void sync(account.id)}
                      title={"立即同步"}
                    >
                      <RefreshCw className={isBusy ? "animate-spin" : undefined} />
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    title={account.archivedAt ? "取消归档" : "归档"}
                    onClick={() =>
                      void action(account.id, {
                        action: account.archivedAt ? "unarchive" : "archive",
                      })
                    }
                  >
                    {account.archivedAt ? <ArchiveRestore /> : <Archive />}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-muted-foreground hover:text-destructive"
                    title={"删除账户"}
                    onClick={async () => {
                      if (confirm(`确定删除「${account.name}」及其全部交易吗？此操作无法撤销。`)) {
                        await postJson(`/api/accounts/${account.id}`, undefined, "DELETE");
                        refresh();
                      }
                    }}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {account.snapshot && (
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                    <span>
                      净值：{" "}
                      <span className="tnum font-medium">
                        <MonetaryValue>{fmtMoney(account.snapshot.equity)}</MonetaryValue>
                      </span>
                    </span>
                    {typeof account.snapshot.balance === "number" && (
                      <span className="text-xs text-muted-foreground">
                        余额：
                        <span className="tnum ml-0.5 text-foreground">
                          <MonetaryValue>{fmtMoney(account.snapshot.balance)}</MonetaryValue>
                        </span>
                      </span>
                    )}
                    {account.snapshot.leverage && (
                      <span className="text-xs text-muted-foreground">
                        杠杆 {account.snapshot.leverage}
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground">
                      {account.snapshot.positions.length} 个持仓 · 上次同步{" "}
                      {fmtSyncTime(account.lastSyncAt)}
                    </span>
                  </div>
                )}
                {account.lastSyncStatus === "error" && account.lastSyncError && (
                  <p className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-loss">
                    {account.lastSyncError}
                  </p>
                )}
                <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <label className="mb-1 block text-xs text-muted-foreground">
                      初始资金（用于计算回撤百分比）
                    </label>
                    <MonetaryField>
                      <Input
                        defaultValue={account.initialBalance || ""}
                        placeholder="0"
                        inputMode="decimal"
                        onBlur={async (event) => {
                          const value = Number(event.target.value || 0);
                          if (value !== account.initialBalance) {
                            await postJson(
                              `/api/accounts/${account.id}`,
                              { initialBalance: value },
                              "PATCH",
                            );
                            refresh();
                          }
                        }}
                      />
                    </MonetaryField>
                  </div>
                  <div className="min-w-0">
                    <label className="mb-1 block text-xs text-muted-foreground">盈亏计算方式</label>
                    <Select
                      value={account.profitCalcMethod}
                      onValueChange={async (value) => {
                        await postJson(
                          `/api/accounts/${account.id}`,
                          { profitCalcMethod: value },
                          "PATCH",
                        );
                        refresh();
                      }}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="fifo">FIFO</SelectItem>
                        <SelectItem value="lifo">LIFO</SelectItem>
                        <SelectItem value="wavg">加权平均</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      if (confirm(`确定清空「${account.name}」的全部交易吗？账户本身会保留。`)) {
                        await action(account.id, { action: "clear" });
                      }
                    }}
                  >
                    清空交易
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      const others = data.accounts.filter(
                        (candidate) => candidate.id !== account.id,
                      );
                      if (others.length === 0) return alert("没有其他账户可以转入。");
                      const target = prompt(
                        `Transfer all data into which account?\n${others.map((candidate, index) => `${index + 1}. ${candidate.name}`).join("\n")}\n\nEnter a number:`,
                      );
                      const chosen = others[Number(target) - 1];
                      if (chosen) {
                        try {
                          await action(account.id, { action: "transfer", toAccountId: chosen.id });
                        } catch (error) {
                          alert(error instanceof Error ? error.message : "转移失败");
                        }
                      }
                    }}
                  >
                    转移数据
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

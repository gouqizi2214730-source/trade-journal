"use client";

import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { useApi, postJson } from "@/lib/use-api";
import type { MarketConnection } from "@fupanbook/shared/market-data";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { OptionSelect } from "./ui/option-select";
import { Textarea } from "./ui/textarea";
import { providerInfo } from "@fupanbook/shared/market-providers";
import { MarketCsvSettings } from "./market-csv-settings";

export function MarketDataSettings() {
  const { data, error, refresh } = useApi<{ connections: MarketConnection[] }>(
    "/api/market-data/connections",
  );
  return (
    <Card id="market-data" className="scroll-mt-24">
      <CardHeader>
        <CardTitle>行情数据</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          连接历史价格，为已平仓交易估算 MAE/MFE 并回放 K 线，图表由 Vela
          绘制。默认不启用任何数据源。你可以选择一个连接或上传自己的 K 线。若已在「账户」连接
          Exness，将自动复用其只读凭据。
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {!data && !error && <p className="text-sm text-muted-foreground">正在加载连接…</p>}
        {data?.connections
          .filter((connection) => connection.id !== "market-csv")
          .map((connection) => (
            <Connection key={connection.id} connection={connection} refresh={refresh} />
          ))}
        <MarketCsvSettings onChange={refresh} />
      </CardContent>
    </Card>
  );
}

function Connection({
  connection,
  refresh,
}: {
  connection: MarketConnection;
  refresh: () => void;
}) {
  const info = providerInfo(connection.id)!;
  const defaults = () =>
    Object.fromEntries(info.fields.map((field) => [field.key, field.defaultValue ?? ""]));
  const [fields, setFields] = useState<Record<string, string>>(defaults);
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const publicSource = info.mode === "public";
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const managed = connection.source === "environment";
  const reusedAccount = connection.source === "account";

  const handleFile = (key: string, file: File | undefined) => {
    if (!file) return;
    if (file.size > 64 * 1024) {
      setError("密钥文件过大（不能超过 64 KB）。");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === "string" ? reader.result.trim() : "";
      setFields((current) => ({ ...current, [key]: text }));
      setError("");
    };
    reader.onerror = () => setError("读取密钥文件失败。");
    reader.readAsText(file);
  };

  const act = async (action: "save" | "remove" | "test" | "enable") => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await postJson("/api/market-data/connections", {
        provider: connection.id,
        action,
        ...(action === "save" ? { credentials: fields } : {}),
      });
      setFields(defaults());
      setMessage(
        action === "test"
          ? publicSource
            ? "公共接口可访问，无需 API 密钥或付费数据套餐。能否获取 K 线取决于交易对、日期范围和公共接口限制。"
            : "连接已验证。可用品种取决于你的服务商权限。"
          : action === "save"
            ? "凭据已保存，请测试连接确认可用。"
            : action === "enable"
              ? "已启用公共行情数据。"
              : "连接已删除。",
      );
      refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "更新连接失败。");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{connection.name}</h3>
        <span className="text-xs text-muted-foreground">
          {managed
            ? "由服务器环境管理"
            : reusedAccount
              ? `已复用 ${connection.name} 账户凭据`
              : connection.configured
                ? publicSource
                  ? "已启用 · 无需密钥"
                  : "凭据已保存"
                : "未连接"}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">{info.description}</p>
      {reusedAccount && (
        <p className="text-xs text-profit">
          当前已自动复用你在「账户」页连接的 {connection.name}{" "}
          只读凭据；如需使用另一组独立只读密钥，可在下方填写并保存覆盖。
        </p>
      )}
      {!publicSource && !reusedAccount && (
        <p className="text-xs text-muted-foreground">
          凭据在本地加密保存，仅由服务器用于获取行情。已保存的密钥不会返回给浏览器，也不会包含在日志导出中。
        </p>
      )}
      {managed && !connection.configured && (
        <p className="text-xs text-destructive">请在服务器环境中填写全部必填项。</p>
      )}
      {!managed &&
        !publicSource &&
        info.fields.map((field) => (
          <div key={field.key} className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={`key-${connection.id}-${field.key}`}>
                {field.label}
                {field.optional && (
                  <span className="ml-1 text-xs text-muted-foreground">（可选）</span>
                )}
              </Label>
              {field.multiline && (
                <>
                  <input
                    ref={(el) => {
                      fileRefs.current[field.key] = el;
                    }}
                    type="file"
                    accept=".pem,.key,.txt"
                    className="hidden"
                    onChange={(e) => {
                      handleFile(field.key, e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-xs"
                    disabled={busy}
                    onClick={() => fileRefs.current[field.key]?.click()}
                  >
                    <Upload className="h-3 w-3" />
                    导入文件
                  </Button>
                </>
              )}
            </div>
            {field.options ? (
              <OptionSelect
                id={`key-${connection.id}-${field.key}`}
                value={fields[field.key] ?? ""}
                disabled={busy}
                onValueChange={(value) =>
                  setFields((current) => ({ ...current, [field.key]: value }))
                }
              >
                {field.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </OptionSelect>
            ) : field.multiline ? (
              <Textarea
                id={`key-${connection.id}-${field.key}`}
                rows={4}
                className="font-mono text-xs"
                value={fields[field.key] ?? ""}
                onChange={(event) =>
                  setFields((current) => ({ ...current, [field.key]: event.target.value }))
                }
                placeholder={field.placeholder ?? `输入 ${field.label}`}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
              />
            ) : (
              <Input
                id={`key-${connection.id}-${field.key}`}
                type={field.secret === false ? "text" : "password"}
                value={fields[field.key] ?? ""}
                onChange={(event) =>
                  setFields((current) => ({ ...current, [field.key]: event.target.value }))
                }
                placeholder={
                  field.placeholder ??
                  (connection.configured
                    ? `输入新的 ${field.label.toLowerCase()}`
                    : `输入 ${field.label.toLowerCase()}`)
                }
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
              />
            )}
          </div>
        ))}
      <div className="flex flex-wrap gap-2">
        {!managed && !publicSource && (
          <Button
            disabled={
              busy || info.fields.some((field) => !field.optional && !fields[field.key]?.trim())
            }
            onClick={() => void act("save")}
          >
            {reusedAccount ? "保存独立凭据" : "保存凭据"}
          </Button>
        )}
        {publicSource && !connection.configured && (
          <Button disabled={busy} onClick={() => void act("enable")}>
            启用数据源
          </Button>
        )}
        {connection.configured && (
          <Button variant="outline" disabled={busy} onClick={() => void act("test")}>
            测试连接
          </Button>
        )}
        {connection.configured && !managed && !reusedAccount && (
          <Button variant="outline" disabled={busy} onClick={() => void act("remove")}>
            {publicSource ? "停用数据源" : "删除凭据"}
          </Button>
        )}
      </div>
      {message && (
        <p role="status" className="text-xs text-muted-foreground">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

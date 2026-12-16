"use client";

import { Suspense, useRef, useState } from "react";
import { useRouter } from "@/lib/router";
import { CheckCircle2, FileUp, Landmark, PencilLine, Upload } from "lucide-react";
import { AccountPicker } from "@/components/account-picker";
import { LongbridgeOAuth } from "@/components/longbridge-oauth";
import { ManualTradeEntry } from "@/components/manual-trade-entry";
import { FilterBar } from "@/components/filter-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { postJson, useApi } from "@/lib/use-api";
import { decodeImportFile } from "@/lib/decode-import";
import { formatTimestamp, isTimeZone } from "@fupanbook/shared/timezone";
import { dayKeyOf } from "@fupanbook/core";
import { ImportReconciliation } from "@/components/import-reconciliation";
import type { ImportReview, ImportReviewOptions } from "@fupanbook/shared/import-review";
import { TimeZonePicker } from "@/components/timezone-picker";
import { AiImportOptions } from "@/components/ai-import-options";
import { AI_DEFAULT_MODELS, type AiSettingsPayload } from "@fupanbook/shared/ai-settings";
import {
  AI_IMPORT_MAX_BYTES,
  AI_IMPORT_MAX_TEXT,
  type AiImportOptions as AiOptions,
} from "@fupanbook/shared/ai-import";
import { XLSX_MAX_BYTES } from "@fupanbook/shared/xlsx-import";
import { Checkbox } from "@/components/ui/checkbox";

interface BrokerCredentialField {
  key: string;
  label: string;
  secret?: boolean;
  optional?: boolean;
  multiline?: boolean;
  placeholder?: string;
  hint?: string;
  defaultValue?: string;
  fileAccept?: string;
  options?: { value: string; label: string }[];
}

interface BrokerInfo {
  id: string;
  displayName: string;
  credentials: BrokerCredentialField[];
  readOnlySetup: string;
  authMode?: "credentials" | "oauth";
}

interface PreviewTotals {
  executions: number;
  symbols: number;
  skippedRows: number;
  from: string | null;
  to: string | null;
}

interface PreviewResponse {
  aiPreviewToken?: string;
  sources?: string[];
  reconciliation?: ImportReview;
  detected: string | null;
  timeZone: string;
  needsMapping?: boolean;
  headers?: string[];
  totals?: PreviewTotals;
  warnings?: string[];
  errors?: string[];
  needsSymbol?: boolean;
  executions?: {
    symbol: string;
    side: string;
    quantity: number;
    price: number;
    fee?: number;
    executedAt: string;
    importMetadata?: { position?: { direction: "long" | "short"; effect: "open" | "close" } };
  }[];
}

export default function ImportPage() {
  return (
    <Suspense>
      <ImportView />
    </Suspense>
  );
}

function ImportView() {
  const router = useRouter();
  return (
    <div>
      <FilterBar title={"导入交易"} />
      <div className="mx-auto max-w-3xl p-4">
        <Tabs defaultValue="file">
          <TabsList>
            <TabsTrigger value="file" className="max-sm:px-2 max-sm:text-xs">
              <FileUp className="mr-1.5 hidden h-4 w-4 min-[420px]:block" />
              上传文件
            </TabsTrigger>
            <TabsTrigger value="sync" className="max-sm:px-2 max-sm:text-xs">
              <Landmark className="mr-1.5 hidden h-4 w-4 min-[420px]:block" />
              券商同步
            </TabsTrigger>
            <TabsTrigger value="manual" className="max-sm:px-2 max-sm:text-xs">
              <PencilLine className="mr-1.5 hidden h-4 w-4 min-[420px]:block" />
              手动
            </TabsTrigger>
          </TabsList>
          <TabsContent value="file">
            <FileImport />
          </TabsContent>
          <TabsContent value="sync">
            <BrokerConnect />
          </TabsContent>
          <TabsContent value="manual">
            <Card>
              <CardHeader>
                <CardTitle>手动添加成交</CardTitle>
              </CardHeader>
              <CardContent>
                <ManualTradeEntry onSaved={() => router.push("/trades")} />
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

function FileImport() {
  const router = useRouter();
  const [accountId, setAccountId] = useState("");
  const [reviewOptions, setReviewOptions] = useState<ImportReviewOptions>({});
  const changeReview = (options: ImportReviewOptions) => {
    setReviewOptions(options);
    setPreview((current) =>
      current
        ? {
            ...current,
            reconciliation: current.reconciliation
              ? { ...current.reconciliation, token: null }
              : undefined,
          }
        : null,
    );
  };
  const [content, setContent] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [mappingApplied, setMappingApplied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiOptions, setAiOptions] = useState<AiOptions>({
    provider: "openai",
    model: AI_DEFAULT_MODELS.openai,
    apiKey: "",
  });
  const [encoding, setEncoding] = useState<"text" | "pdf" | "xlsx">("text");
  const [aiReviewed, setAiReviewed] = useState(false);
  const { data: formatData } = useApi<{ formats: { id: string; label: string }[] }>("/api/import");
  const { data: settingsData, error: settingsError } = useApi<
    AiSettingsPayload & {
      timeZone: string;
      importTimeZone: string;
    }
  >("/api/settings");
  const [statementTimeZone, setStatementTimeZone] = useState<string | null>(null);
  const timeZone = statementTimeZone ?? settingsData?.importTimeZone ?? "";
  const validTimeZone = isTimeZone(timeZone);
  const displayTimeZone = settingsData?.timeZone ?? "UTC";
  const aiReady = Boolean(
    aiOptions.model.trim() &&
    (aiOptions.apiKey?.trim() || settingsData?.aiConnections[aiOptions.provider].configured),
  );
  const invalidateAiPreview = () => {
    setPreview(null);
    setAiReviewed(false);
    setError(null);
  };

  const onFile = async (file: File) => {
    if (!validTimeZone) return;
    setStatementTimeZone(timeZone);
    setPreview(null);
    setAiReviewed(false);
    setContent(null);
    setFileName(file.name);
    setReviewOptions({});
    setSymbol("");
    setMapping({});
    setMappingApplied(false);
    setError(null);
    setBusy(true);
    try {
      const pdf = /\.pdf$/i.test(file.name);
      const xlsx = /\.xlsx$/i.test(file.name);
      if (pdf && !aiEnabled) throw new Error("上传 PDF 对账单需要先开启 AI 解析。");
      if (xlsx && aiEnabled)
        throw new Error("导入 XTB Excel 报告时请关闭 AI 解析，XTB 导入器会直接读取。");
      if (aiEnabled && file.size > AI_IMPORT_MAX_BYTES)
        throw new Error("AI 上传的文件不能超过 8 MB。");
      if (xlsx && file.size > XLSX_MAX_BYTES)
        throw new Error("Excel 文件必须是 5 MB 以内的 .xlsx。");
      if (aiEnabled && !/\.(csv|tsv|txt|html?|xml|pdf)$/i.test(file.name))
        throw new Error(
          "请选择 CSV、TSV、HTML、XML、TXT 或 PDF 文件。XTB Excel 报告请关闭 AI 后用 XTB 导入器。",
        );
      const buffer = await file.arrayBuffer();
      let text: string;
      // Binary statements travel as base64; the server reads them.
      if (pdf || xlsx) {
        const bytes = new Uint8Array(buffer);
        let binary = "";
        for (let i = 0; i < bytes.length; i += 8192)
          binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        text = btoa(binary);
      } else {
        text = decodeImportFile(buffer);
        if (aiEnabled && text.length > AI_IMPORT_MAX_TEXT)
          throw new Error("请使用更小的导出文件：AI 文本解析最多支持 150,000 个字符。");
      }
      const fileEncoding = pdf ? "pdf" : xlsx ? "xlsx" : "text";
      setEncoding(fileEncoding);
      setContent(text);
      // Choosing a file alone never sends it to an AI provider.
      if (aiEnabled) return;
      setPreview(
        await postJson<PreviewResponse>("/api/import", {
          mode: "preview",
          content: text,
          accountId: accountId || undefined,
          review: {},
          fileName: file.name,
          timeZone,
          ...(fileEncoding === "xlsx" ? { encoding: fileEncoding } : {}),
        }),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "导入预览失败");
    } finally {
      setBusy(false);
    }
  };

  const previewFile = async () => {
    if (!content || !validTimeZone || (aiEnabled && !aiReady)) return;
    setPreview(null);
    setAiReviewed(false);
    setBusy(true);
    setError(null);
    try {
      setPreview(
        await postJson<PreviewResponse>("/api/import", {
          mode: "preview",
          content,
          accountId: accountId || undefined,
          review: reviewOptions,
          fileName,
          symbol,
          timeZone,
          encoding,
          ...(aiEnabled ? { ai: aiOptions } : {}),
        }),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "导入预览失败");
    } finally {
      setBusy(false);
    }
  };

  const previewWithMapping = async () => {
    if (!content || !validTimeZone) return;
    setBusy(true);
    setError(null);
    try {
      setPreview(
        await postJson<PreviewResponse>("/api/import", {
          mode: "preview",
          content,
          mapping,
          timeZone,
        }),
      );
      setMappingApplied(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "导入预览失败");
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!content || !accountId || !preview) return;
    setBusy(true);
    try {
      const result = await postJson<{
        inserted: number;
        duplicates: number;
        corrected?: number;
        skipped?: number;
        warnings?: string[];
      }>("/api/import", {
        mode: "commit",
        review: { ...reviewOptions, previewToken: preview.reconciliation?.token ?? undefined },
        content,
        accountId,
        mapping: mappingApplied ? mapping : undefined,
        fileName,
        symbol,
        // Commit with the exact parsing zone used by the reviewed preview.
        timeZone: preview.timeZone,
        ...(encoding === "xlsx" ? { encoding } : {}),
        ...(preview.aiPreviewToken
          ? {
              ai: { provider: aiOptions.provider, model: aiOptions.model },
              encoding,
              aiPreviewToken: preview.aiPreviewToken,
              aiReviewed,
            }
          : {}),
      });
      const skippedNote =
        result.skipped && result.skipped > 0
          ? ` ${result.skipped} invalid rows were skipped: ${(result.warnings ?? []).at(-1) ?? ""}`
          : "";
      alert(
        `已导入 ${result.inserted} 笔成交（跳过 ${result.duplicates} 笔重复，修正 ${result.corrected ?? 0} 处手续费）。${skippedNote}`,
      );
      router.push(`/?accounts=${encodeURIComponent(accountId)}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "导入失败");
    } finally {
      setBusy(false);
    }
  };

  const mappingFields = ["symbol", "side", "quantity", "price", "fee", "timestamp"] as const;

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle>上传对账单或导出文件</CardTitle>
          <AiImportOptions
            enabled={aiEnabled}
            onEnabledChange={(enabled) => {
              setAiEnabled(enabled);
              invalidateAiPreview();
              setContent(null);
              setFileName("");
              setMappingApplied(false);
            }}
            value={aiOptions}
            onChange={(options) => {
              setAiOptions(options);
              invalidateAiPreview();
            }}
            settings={settingsData ?? undefined}
            disabled={busy}
          />
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <Label
              htmlFor="statement-timezone"
              className="mb-1 block text-xs text-muted-foreground"
            >
              对账单时区（IANA）
            </Label>
            <TimeZonePicker
              id="statement-timezone"
              label={"对账单时区"}
              value={timeZone}
              disabled={busy || !settingsData}
              describedBy="statement-timezone-help"
              onValueChange={(zone) => {
                setStatementTimeZone(zone);
                setPreview(null);
                setAiReviewed(false);
                setMappingApplied(false);
              }}
            />
            <p id="statement-timezone-help" className="mt-1 text-xs text-muted-foreground">
              选择券商对账单所用的时区。带明确时差的时间戳保持原样。日志显示时间所用时区为{" "}
              {displayTimeZone}.
            </p>
            {timeZone && !validTimeZone && (
              <p role="alert" className="mt-1 text-xs text-loss">
                请输入有效的 IANA 时区，例如 Asia/Shanghai。
              </p>
            )}
            {settingsError && (
              <p role="alert" className="mt-1 text-xs text-loss">
                {settingsError}
              </p>
            )}
          </div>
          <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-8 text-center hover:border-ring">
            <FileUp className="h-6 w-6 text-muted-foreground" />
            <span className="text-sm">
              {fileName ||
                (aiEnabled
                  ? "选择要用 AI 解析的对账单"
                  : "选择 CSV / HTML / XML 对账单或 XTB Excel 报告")}
            </span>
            <span className="text-xs text-muted-foreground">
              {aiEnabled ? (
                "CSV、TSV、HTML、XML、TXT 或 PDF。用 AI 预览前文件只保存在本地。"
              ) : (
                <>
                  自动识别：{" "}
                  {[
                    ...new Set(
                      formatData?.formats.map((format) => format.label.split(" (")[0]) ?? [],
                    ),
                  ].join(", ")}{" "}
                  ——其他格式可通过列映射导入。XTB：每个账户一个
                  .xlsx，导入已平仓和持仓中的头寸，资金流水不导入。
                </>
              )}
            </span>
            <input
              type="file"
              accept={
                aiEnabled
                  ? ".csv,.txt,.htm,.html,.tsv,.xml,.pdf"
                  : ".csv,.txt,.htm,.html,.tsv,.xml,.xlsx"
              }
              disabled={busy || !settingsData || !validTimeZone}
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void onFile(file);
                event.target.value = "";
              }}
            />
          </label>
          {content && !preview && (
            <Button
              onClick={previewFile}
              disabled={busy || !validTimeZone || (aiEnabled && !aiReady)}
              variant={aiEnabled ? "default" : "outline"}
            >
              {busy
                ? aiEnabled
                  ? "AI 正在读取你的对账单…"
                  : "读取中…"
                : aiEnabled
                  ? "用 AI 预览"
                  : "预览文件"}
            </Button>
          )}

          {error && (
            <p role="alert" className="text-sm text-loss">
              {error}
            </p>
          )}
          {preview?.needsSymbol && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-0 flex-1 text-xs text-muted-foreground">
                代码
                <Input
                  value={symbol}
                  onChange={(event) => setSymbol(event.target.value.toUpperCase())}
                  placeholder={"AAPL、EURUSD…"}
                  className="mt-1"
                />
              </label>
              <Button
                size="sm"
                variant="outline"
                onClick={previewFile}
                disabled={busy || !symbol.trim()}
              >
                预览
              </Button>
            </div>
          )}
          {preview?.needsMapping && preview.headers && (
            <div className="space-y-2 rounded-md border p-3">
              <p className="text-sm">未识别的格式——请映射你的列（不会擅自猜测）：</p>
              <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
                {mappingFields.map((field) => (
                  <div key={field}>
                    <Label className="mb-1 block text-xs capitalize text-muted-foreground">
                      {field}
                      {field === "fee" ? "（可选）" : ""}
                    </Label>
                    <Select
                      value={mapping[field] ?? "none"}
                      onValueChange={(value) =>
                        setMapping((m) => ({ ...m, [field]: value === "none" ? "" : value }))
                      }
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue placeholder="column" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">—</SelectItem>
                        {preview.headers!.map((header) => (
                          <SelectItem key={header} value={header}>
                            {header}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
              <details className="space-y-2 text-xs">
                <summary className="cursor-pointer text-muted-foreground">
                  头寸标识与顺序（可选）
                </summary>
                <p className="text-muted-foreground">
                  对于开多/平多/开空/平空记录，如有可能请映射来源的持仓 ID、成交 ID 或序号。名为
                  Position ID、Execution ID、Fill ID、Sequence 的列会自动识别。订单 ID 不是成交 ID。
                </p>
                <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
                  {(["positionId", "executionId", "sequence"] as const).map((field) => (
                    <div key={field}>
                      <Label className="mb-1 block text-xs capitalize text-muted-foreground">
                        {
                          {
                            positionId: "Position ID",
                            executionId: "Execution ID",
                            sequence: "Sequence",
                          }[field]
                        }
                      </Label>
                      <Select
                        value={mapping[field] || "none"}
                        onValueChange={(value) =>
                          setMapping((m) => ({ ...m, [field]: value === "none" ? "" : value }))
                        }
                      >
                        <SelectTrigger className="h-8 text-xs">
                          <SelectValue placeholder="column" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">—</SelectItem>
                          {preview.headers!.map((header) => (
                            <SelectItem key={header} value={header}>
                              {header}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ))}
                </div>
              </details>
              <Button
                size="sm"
                onClick={previewWithMapping}
                disabled={
                  busy ||
                  !mapping.symbol ||
                  !mapping.side ||
                  !mapping.quantity ||
                  !mapping.price ||
                  !mapping.timestamp
                }
              >
                按映射预览
              </Button>
            </div>
          )}

          {preview && !preview.needsMapping && preview.totals && (
            <div className="space-y-2 rounded-md border p-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant="secondary">{preview.detected}</Badge>
                <span>{preview.totals.executions} 笔成交</span>
                <span className="text-muted-foreground">· {preview.totals.symbols} 个代码</span>
                {preview.totals.from && (
                  <span className="text-muted-foreground">
                    · {dayKeyOf(preview.totals.from, displayTimeZone)} →{" "}
                    {preview.totals.to && dayKeyOf(preview.totals.to, displayTimeZone)}
                  </span>
                )}
                {preview.totals.skippedRows > 0 && (
                  <span className="text-muted-foreground">
                    · {preview.totals.skippedRows} 行被跳过
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                对账单时区： {preview.timeZone}。预览时间： {displayTimeZone}.
              </p>
              {!!preview.executions?.length && (
                <div className="space-y-1 border-t pt-2 text-xs">
                  <div
                    className={
                      preview.aiPreviewToken ? "max-h-80 space-y-2 overflow-auto" : "space-y-1"
                    }
                  >
                    {(preview.aiPreviewToken
                      ? preview.executions
                      : preview.executions.slice(0, 5)
                    ).map((execution, index) => (
                      <div key={index}>
                        <div className="flex flex-wrap gap-x-3">
                          <span>
                            {execution.symbol} ·{" "}
                            {execution.importMetadata?.position
                              ? `${execution.importMetadata.position.effect} ${execution.importMetadata.position.direction}`.toUpperCase()
                              : execution.side.toUpperCase()}
                          </span>
                          <span className="text-muted-foreground">
                            {formatTimestamp(execution.executedAt, displayTimeZone)}
                          </span>
                          {preview.aiPreviewToken && (
                            <span>
                              {execution.quantity} @ {execution.price} · 手续费 {execution.fee}
                            </span>
                          )}
                        </div>
                        {preview.aiPreviewToken && preview.sources?.[index] && (
                          <p className="mt-0.5 text-muted-foreground">
                            来源： {preview.sources[index]}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                  {!preview.aiPreviewToken && preview.totals.executions > 5 && (
                    <p className="text-muted-foreground">仅显示前 5 笔成交。</p>
                  )}
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                {preview.detected === "ninjatrader"
                  ? "要恢复旧的 NinjaTrader 导入或修正其时区？请把完整历史导入一个新的日志账户，再核对总额。在确认恢复无误前，保留原账户及其复盘记录。"
                  : "要修正之前的导入？请先删除受影响的交易，再用新时区重新导入，以免重复。请先备份数据。"}
              </p>
              {preview.warnings?.map((warning, index) => (
                <p key={index} className="text-xs text-muted-foreground">
                  ⚠ {warning}
                </p>
              ))}
              {!preview.needsSymbol &&
                preview.errors?.map((message, index) => (
                  <p key={index} role="alert" className="text-xs text-loss">
                    {message}
                  </p>
                ))}
              <fieldset disabled={busy}>
                <AccountPicker
                  value={accountId}
                  onChange={(id) => {
                    setAccountId(id);
                    setReviewOptions({});
                    setPreview((current) =>
                      current ? { ...current, reconciliation: undefined } : null,
                    );
                  }}
                  kind="import"
                />
              </fieldset>
              {preview.detected === "ninjatrader" && accountId && (
                <ImportReconciliation
                  review={preview.reconciliation}
                  options={reviewOptions}
                  onChange={changeReview}
                  onReview={previewFile}
                  busy={busy}
                />
              )}
              <Button
                onClick={commit}
                disabled={
                  !accountId ||
                  busy ||
                  !!preview.errors?.length ||
                  !preview.totals.executions ||
                  (Boolean(preview.aiPreviewToken) && !aiReviewed) ||
                  (preview.detected === "ninjatrader" && !preview.reconciliation?.token)
                }
              >
                {busy ? "导入中…" : "导入"}
              </Button>
              {preview.aiPreviewToken && (
                <label className="flex items-start gap-2 text-xs text-muted-foreground">
                  <Checkbox
                    checked={aiReviewed}
                    disabled={busy}
                    onCheckedChange={(checked) => setAiReviewed(checked === true)}
                  />
                  我已核对提取出的全部成交与对账单一致，包括账户、数量、价格、手续费和时间。导入此预览。
                </label>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function BrokerConnect() {
  const router = useRouter();
  const { data } = useApi<{ brokers: BrokerInfo[] }>("/api/brokers");
  const { data: settingsData, error: settingsError } = useApi<{ importTimeZone: string }>(
    "/api/settings",
  );
  const [brokerId, setBrokerId] = useState("");
  const [name, setName] = useState("");
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testOk, setTestOk] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const broker = data?.brokers.find((b) => b.id === brokerId) ?? null;

  const selectBroker = (value: string) => {
    setBrokerId(value);
    const chosen = data?.brokers.find((b) => b.id === value);
    const defaults: Record<string, string> = {};
    for (const field of chosen?.credentials ?? []) {
      if (field.defaultValue) defaults[field.key] = field.defaultValue;
    }
    setCredentials(defaults);
    setTestOk(null);
    setError(null);
  };

  const handleFile = (key: string, file: File | undefined) => {
    if (!file) return;
    if (file.size > 64 * 1024) {
      setError("密钥文件过大（不能超过 64 KB）。");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === "string" ? reader.result.trim() : "";
      setCredentials((c) => ({ ...c, [key]: text }));
      setError(null);
      setTestOk(null);
    };
    reader.onerror = () => setError("读取密钥文件失败。");
    reader.readAsText(file);
  };

  const isOAuthBroker = broker?.authMode === "oauth" || broker?.id === "longbridge";
  const hasMissingRequired = !broker
    ? true
    : isOAuthBroker && !credentials.oauthRef
      ? true
      : !isOAuthBroker &&
        broker.credentials.some(
          (field) =>
            !field.optional && !/optional/i.test(field.label) && !credentials[field.key]?.trim(),
        );

  const testConnection = async () => {
    if (!broker) return;
    setTesting(true);
    setError(null);
    setTestOk(null);
    try {
      const res = await postJson<{
        ok: boolean;
        accountName?: string;
        currency?: string;
        equity?: number;
        balance?: number;
        leverage?: string;
        detail?: string;
      }>("/api/brokers/test", { broker: broker.id, credentials });
      const parts = [
        res.detail,
        res.accountName && `账户 ${res.accountName}`,
        res.currency && `币种 ${res.currency}`,
        typeof res.balance === "number" && `余额 ${res.balance.toFixed(2)}`,
        typeof res.equity === "number" && `净值 ${res.equity.toFixed(2)}`,
        res.leverage && `杠杆 ${res.leverage}`,
      ].filter(Boolean);
      setTestOk(parts.length > 0 ? `连接成功：${parts.join(" · ")}` : "连接成功，凭据有效。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "连接测试失败");
    } finally {
      setTesting(false);
    }
  };

  const connect = async () => {
    if (!broker) return;
    setBusy(true);
    setError(null);
    try {
      const created = await postJson<{
        id: string;
        sync: { skipped: number; skippedReasons: string[] };
      }>("/api/accounts", {
        name: name || broker.displayName,
        kind: "sync",
        broker: broker.id,
        credentials,
      });
      if (created.sync.skipped > 0) {
        alert(
          `跳过了 ${created.sync.skipped} 条券商记录：${created.sync.skippedReasons.join(" ")}`,
        );
      }
      router.push(`/?accounts=${encodeURIComponent(created.id)}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "连接失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>连接券商（只读密钥，加密保存在本地数据库）</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div>
          <Label className="mb-1 block text-xs text-muted-foreground">券商 / 交易所</Label>
          <Select value={brokerId} onValueChange={selectBroker}>
            <SelectTrigger>
              <SelectValue placeholder={"选择券商"} />
            </SelectTrigger>
            <SelectContent>
              {data?.brokers.map((b) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {broker && (
          <>
            <p className="whitespace-pre-line rounded-md bg-muted/60 p-2.5 text-xs leading-relaxed text-muted-foreground">
              {broker.readOnlySetup}
            </p>
            {broker.id === "ibkr-flex" && (
              <p className="text-xs text-muted-foreground">
                {settingsError
                  ? "无法加载导入时区，请刷新后重试。"
                  : settingsData
                    ? `对账单时区：${settingsData.importTimeZone}。用于没有时差信息的 Flex 时间戳，向此账户上传 Flex XML 文件时也必须使用。连接前请在 设置 → 日志 中修改。`
                    : "正在加载对账单时区…"}
              </p>
            )}
            <div>
              <Label className="mb-1 block text-xs text-muted-foreground">账户名称</Label>
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={broker.displayName}
              />
            </div>
            {broker.id === "longbridge" && (
              <LongbridgeOAuth
                value={credentials.oauthRef ?? ""}
                onAuthorized={(ref) => {
                  setCredentials((c) => ({ ...c, oauthRef: ref }));
                  setTestOk(null);
                  setError(null);
                }}
              />
            )}
            {broker.credentials.map((field) => (
              <div key={field.key} className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <Label className="block text-xs text-muted-foreground">
                    {field.label}
                    {field.optional ? <span className="ml-1 opacity-75">（可选）</span> : null}
                  </Label>
                  {field.fileAccept && (
                    <>
                      <input
                        ref={(el) => {
                          fileRefs.current[field.key] = el;
                        }}
                        type="file"
                        accept={field.fileAccept}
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
                        onClick={() => fileRefs.current[field.key]?.click()}
                      >
                        <Upload className="h-3 w-3" />
                        导入密钥文件
                      </Button>
                    </>
                  )}
                </div>
                {field.options ? (
                  <OptionSelect
                    aria-label={field.label}
                    value={credentials[field.key] ?? ""}
                    onValueChange={(value) => {
                      setCredentials((c) => ({ ...c, [field.key]: value }));
                      setTestOk(null);
                    }}
                  >
                    {field.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </OptionSelect>
                ) : field.multiline ? (
                  <Textarea
                    aria-label={field.label}
                    rows={4}
                    className="font-mono text-xs"
                    value={credentials[field.key] ?? ""}
                    onChange={(event) => {
                      setCredentials((c) => ({ ...c, [field.key]: event.target.value }));
                      setTestOk(null);
                    }}
                    placeholder={field.placeholder}
                    autoComplete="off"
                    spellCheck={false}
                  />
                ) : (
                  <Input
                    aria-label={field.label}
                    type={field.secret ? "password" : "text"}
                    value={credentials[field.key] ?? ""}
                    onChange={(event) => {
                      setCredentials((c) => ({ ...c, [field.key]: event.target.value }));
                      setTestOk(null);
                    }}
                    placeholder={field.placeholder}
                    autoComplete="off"
                    spellCheck={false}
                  />
                )}
                {field.hint && <p className="text-xs text-muted-foreground">{field.hint}</p>}
              </div>
            ))}
            {testOk && (
              <p role="status" className="flex items-center gap-1.5 text-sm text-profit">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{testOk}</span>
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm text-loss">
                {error}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={testConnection}
                disabled={busy || testing || hasMissingRequired}
              >
                {testing ? "测试中…" : "测试连接"}
              </Button>
              <Button
                onClick={connect}
                disabled={
                  busy ||
                  testing ||
                  hasMissingRequired ||
                  (broker.id === "ibkr-flex" && !isTimeZone(settingsData?.importTimeZone))
                }
              >
                {busy ? "连接中…" : "连接并同步"}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

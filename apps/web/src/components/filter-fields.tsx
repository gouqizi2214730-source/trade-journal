"use client";
import { OptionSelect } from "@/components/ui/option-select";
import { Checkbox } from "@/components/ui/checkbox";

import type { AnalysisFilters, FilterKey } from "@fupanbook/core";
import { useApi } from "@/lib/use-api";
import { MonetaryField } from "./privacy";
import { ChevronDown, CircleHelp } from "lucide-react";
import { HoverHint } from "./ui/tooltip";
import { DatePicker } from "./ui/date-picker";
const FIELD_HINTS: Record<string, string> = {
  From: "第一个包含的日期。已平仓交易按平仓日，持仓中交易按开仓日。",
  To: "最后一个包含的日期。日期按日志时区计算。",
  Strategy: "包含指定此策略的交易。「全部」也包含未指定策略的交易。",
  "代码（逗号分隔）": "只包含这些代码，多个代码用逗号分隔，例如 AAPL, NVDA。",
  排除代码: "从结果中隐藏这些代码，多个代码用逗号分隔。",
  "必含标签（逗号分隔）": "按交易上记录的标签筛选，多个标签用逗号分隔。",
  必含错误: "按记录的交易错误筛选，多个错误用逗号分隔。",
  复盘状态: "查找已标为复盘或尚待复盘的交易。",
  "已实现 R": "以交易初始风险的倍数表示的盈亏。",
  "计划 R": "相对交易初始风险的计划收益。",
  持仓分钟数: "从开仓到平仓的时间，以分钟计。",
};
export const fieldClass = "h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm";
export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="journal-filter-field grid min-w-0 gap-1 text-xs text-muted-foreground">
      <span className="flex items-center gap-1.5">
        {label}
        {FIELD_HINTS[label.split(" · ")[0]!] && (
          <HoverHint heading={label} content={FIELD_HINTS[label.split(" · ")[0]!]}>
            <span
              tabIndex={0}
              aria-label={`关于 ${label}`}
              className="inline-flex cursor-help rounded-sm text-muted-foreground/70 outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <CircleHelp aria-hidden="true" className="h-3 w-3" />
            </span>
          </HoverHint>
        )}
      </span>
      {children}
    </label>
  );
}
export function FilterFields({
  value,
  onChange,
}: {
  value: AnalysisFilters;
  onChange: (v: AnalysisFilters) => void;
}) {
  const { data: accounts } = useApi<{
    accounts: { id: string; name: string; archivedAt: string | null }[];
  }>("/api/accounts");
  const { data: playbooks } = useApi<{ playbooks: { id: string; name: string }[] }>(
    "/api/playbooks",
  );
  const set = (key: FilterKey, v: string) => onChange({ ...value, [key]: v });
  const input = (key: FilterKey, label: string, type = "text") => (
    <Field key={key} label={label}>
      <MonetaryField sensitive={/^(entry|exit|pnl)(Min|Max)$/.test(key)}>
        {type === "date" ? (
          <DatePicker
            value={value[key] ?? ""}
            onValueChange={(next) => set(key, next)}
            label={label}
          />
        ) : (
          <input
            className={fieldClass}
            aria-label={label}
            type={type}
            step={type === "number" ? "any" : undefined}
            value={value[key] ?? ""}
            onChange={(e) => set(key, e.target.value)}
          />
        )}
      </MonetaryField>
    </Field>
  );
  const select = (key: FilterKey, label: string, choices: [string, string][]) => (
    <Field key={key} label={label}>
      <span className="journal-filter-select relative block min-w-0">
        <OptionSelect
          className={fieldClass}
          value={value[key] ?? ""}
          onValueChange={(next) => set(key, next)}
        >
          <option value="">全部</option>
          {choices.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </OptionSelect>
      </span>
    </Field>
  );
  return (
    <div className="journal-filter-fields space-y-5">
      <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-3">
        {input("from", "从", "date")}
        {input("to", "至", "date")}
        {select(
          "playbookId",
          "策略",
          (playbooks?.playbooks ?? []).map((p) => [p.id, p.name]),
        )}
        {input("symbol", "代码（逗号分隔）")}
        {input("excludeSymbol", "排除代码")}
        {input("tag", "必含标签（逗号分隔）")}
        {input("mistake", "必含错误")}
        {select("direction", "方向", [
          ["long", "做多"],
          ["short", "做空"],
        ])}
        {select("status", "结果", [
          ["closed", "全部已平仓"],
          ["open", "持仓中"],
          ["win", "盈利"],
          ["loss", "亏损"],
          ["breakeven", "保本"],
        ])}
        {select("reviewed", "复盘状态", [
          ["yes", "已复盘"],
          ["no", "未复盘"],
        ])}
        {select(
          "assetClass",
          "资产类别",
          ["equity", "futures", "forex", "option", "crypto", "cfd", "other"].map((v) => [v, v]),
        )}
      </div>
      <fieldset className="journal-filter-accounts rounded-lg border p-3">
        <legend className="px-1 text-xs text-muted-foreground">账户 · 不选即为全部</legend>
        <div className="flex flex-wrap gap-3">
          {accounts?.accounts
            .filter((a) => !a.archivedAt)
            .map((a) => (
              <label key={a.id} className="journal-filter-choice flex items-center gap-2 text-xs">
                <Checkbox
                  checked={(value.accounts ?? "").split(",").includes(a.id)}
                  onCheckedChange={(checked) => {
                    const ids = new Set((value.accounts ?? "").split(",").filter(Boolean));
                    if (checked === true) ids.add(a.id);
                    else ids.delete(a.id);
                    set("accounts", [...ids].join(","));
                  }}
                />
                {a.name}
              </label>
            ))}
        </div>
      </fieldset>
      <details className="journal-filter-advanced">
        <summary className="flex cursor-pointer items-center justify-between gap-3 text-sm">
          <span>仓位、价格、风险和时间</span>
          <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
        </summary>
        <div className="journal-filter-advanced-grid mt-3 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-4">
          {(
            [
              ["quantity", "入场总数量"],
              ["entry", "入场价"],
              ["exit", "离场价"],
              ["duration", "持仓分钟数"],
              ["r", "已实现 R"],
              ["plannedR", "计划 R"],
              ["pnl", "净盈亏"],
              ["rating", "评分"],
            ] as const
          ).flatMap(([k, l]) => [
            input(`${k}Min` as FilterKey, `${l} · 最小`, "number"),
            input(`${k}Max` as FilterKey, `${l} · 最大`, "number"),
          ])}
          {input("entryAfter", "入场晚于", "time")}
          {input("entryBefore", "入场早于", "time")}
          {input("exitAfter", "离场晚于", "time")}
          {input("exitBefore", "离场早于", "time")}
        </div>
        <div className="journal-filter-weekdays mt-3 flex flex-wrap gap-2">
          {["日", "一", "二", "三", "四", "五", "六"].map((day, i) => (
            <label key={day} className="journal-filter-choice flex items-center gap-2 text-xs">
              <Checkbox
                checked={(value.weekdays ?? "").split(",").includes(String(i))}
                onCheckedChange={(checked) => {
                  const days = new Set((value.weekdays ?? "").split(",").filter(Boolean));
                  if (checked === true) days.add(String(i));
                  else days.delete(String(i));
                  set("weekdays", [...days].join(","));
                }}
              />
              {day}
            </label>
          ))}
        </div>
      </details>
    </div>
  );
}

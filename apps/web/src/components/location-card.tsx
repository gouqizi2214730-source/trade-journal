/**
 * 交易详情页「入场位置（自动）」卡片（支持 Bybit 与 Exness）。
 * 自动标签（位置·… / 时段·…）在此展示，不混入手动输入的标签框。
 */
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { AUTO_LOCATION_TAG, type LocationContext } from "@fupanbook/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { usePrivacy } from "@/components/privacy";
import { postJson, useApi } from "@/lib/use-api";

export const AUTO_TAG = AUTO_LOCATION_TAG;

/** 手动标签框保存时保留已有的自动标签，避免被覆盖 */
export const withAutoTags = (own: string[], tagsJson: string | null) => [
  ...own.filter((t) => !AUTO_LOCATION_TAG.test(t)),
  ...(JSON.parse(tagsJson ?? "[]") as string[]).filter((t) => AUTO_LOCATION_TAG.test(t)),
];

export const ownTagsOf = (tagsJson: string | null) =>
  (JSON.parse(tagsJson ?? "[]") as string[]).filter((t) => !AUTO_LOCATION_TAG.test(t));

/** 自动标签变化时用于让表单重置初始标签 */
export const autoTagKey = (key: string, tagsJson: string | null) =>
  `${key}|${(JSON.parse(tagsJson ?? "[]") as string[]).filter((t) => AUTO_LOCATION_TAG.test(t)).join(",")}`;

const fmt = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n)
    ? "–"
    : n.toLocaleString("en-US", { maximumSignificantDigits: 6 });

const PROVIDER_NAME: Record<string, string> = {
  bybit: "Bybit 公开 5 分钟 K 线",
  exness: "Exness 官方 5 分钟 Bid K 线（Tick 成交量）",
};

export function LocationCard({ tradeKey, onUpdated }: { tradeKey: string; onUpdated: () => void }) {
  const { data, refresh } = useApi<{
    eligible: boolean;
    provider?: string | null;
    context: LocationContext | null;
  }>(`/api/location?key=${encodeURIComponent(tradeKey)}`);
  const hidden = usePrivacy();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!data?.eligible) return null;
  const c = data.context;
  const L = c?.levels;
  const provider = c?.provider ?? data.provider ?? "";

  const run = async () => {
    setBusy(true);
    setError("");
    try {
      await postJson("/api/location", { key: tradeKey });
      refresh();
      onUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "计算失败");
    } finally {
      setBusy(false);
    }
  };

  const price = (n: number | null | undefined) => (hidden ? "••••" : fmt(n));
  const z = L?.vwap != null && L.sigma && c ? (c.entry - L.vwap) / L.sigma : null;
  const prevLabel = c?.prevDayDate ? `前一交易日（${c.prevDayDate} UTC）` : "前日";
  const rows: [string, string][] = L
    ? [
        ["入场价（首笔成交）", price(c!.entry)],
        [
          "当日 VWAP",
          L.vwap == null ? "–" : `${price(L.vwap)}（入场 ${z! >= 0 ? "+" : ""}${z!.toFixed(2)}σ）`,
        ],
        [
          "VWAP 斜率（近 1 小时）",
          L.vwapSlope == null
            ? "–"
            : `${L.vwapSlope > 0 ? "向上" : L.vwapSlope < 0 ? "向下" : "走平"} ${L.vwapSlope >= 0 ? "+" : ""}${L.vwapSlope.toFixed(2)}σ`,
        ],
        [`${prevLabel} VAH / POC / VAL`, `${price(L.vah)} / ${price(L.poc)} / ${price(L.val)}`],
        [`${prevLabel} 高 / 低 / 收`, `${price(L.pdh)} / ${price(L.pdl)} / ${price(L.pdc)}`],
        ["当日开盘价", price(L.open)],
        ["亚盘 高 / 低", `${price(L.asiaHigh)} / ${price(L.asiaLow)}`],
        ["5 分钟平均波幅", price(L.atr)],
      ]
    : [];

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CardTitle>入场位置（自动）</CardTitle>
          {provider && (
            <Badge variant="outline" className="text-[11px] font-normal uppercase">
              {provider}
            </Badge>
          )}
        </div>
        <Button variant="ghost" size="sm" disabled={busy} onClick={run}>
          <RefreshCw className={busy ? "animate-spin" : undefined} />
          {c ? "重新计算" : "计算"}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {!c && !busy && (
          <p className="text-muted-foreground">
            尚未计算。桌面版同步后会自动补全，也可以点击「计算」立即分析。
          </p>
        )}
        {c && c.tags.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {c.tags.map((t) => (
              <Badge key={t} variant="secondary" className="font-normal">
                {t.replace(AUTO_LOCATION_TAG, "")}
              </Badge>
            ))}
          </div>
        )}
        {rows.length > 0 && (
          <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
            {rows.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
        )}
        {c?.volumeBasis === "tick" && (
          <p className="text-xs text-muted-foreground">
            说明：Exness 场外外汇/CFD 的成交量为 Tick 跳动次数，VWAP 与成交量分布（POC/VAH/VAL）均按
            Tick 权重估算；周一或节假日后会自动向前跳过最多 5 个 UTC 自然日以定位上一有效交易日。
          </p>
        )}
        {c?.notes.map((n) => (
          <p key={n} className="text-xs text-muted-foreground">
            {n}
          </p>
        ))}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          数据源：{PROVIDER_NAME[provider] ?? "5 分钟 K 线"}，仅使用入场前已收盘 K
          线（不偷看未来）；按 UTC 日划分（北京时间 08:00 换日）。标签会自动计入「报告 →
          按标签」胜率统计。
        </p>
      </CardContent>
    </Card>
  );
}

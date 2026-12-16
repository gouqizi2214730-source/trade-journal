"use client";

import {
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import { useMemo } from "react";
import {
  clockLabel,
  type PlottedTrade,
  type TradeXAxis,
  type TradeYAxis,
} from "@fupanbook/shared/trade-explorer";
import { fmtMoney } from "@/lib/utils";
import { usePrivacy } from "../privacy";
import { ChartFrame } from "./chart-frame";
import { tooltipStyle, useVizTokens } from "./tokens";

export function TradeScatter({
  points,
  x,
  y,
  currency,
  timeZone,
  onSelect,
}: {
  points: PlottedTrade[];
  x: TradeXAxis;
  y: TradeYAxis;
  currency: string;
  timeZone: string;
  onSelect: (point: PlottedTrade) => void;
}) {
  const tokens = useVizTokens();
  const privateMode = usePrivacy();
  const groups = useMemo(
    () => [
      points.filter((p) => (p.netPnl ?? 0) > 0),
      points.filter((p) => (p.netPnl ?? 0) < 0),
      points.filter((p) => (p.netPnl ?? 0) === 0),
    ],
    [points],
  );
  const date = useMemo(
    () => new Intl.DateTimeFormat("en", { timeZone, dateStyle: "medium", timeStyle: "short" }),
    [timeZone],
  );
  const yLabel = (n: number) =>
    y === "realizedR" ? `${n.toFixed(2)}R` : privateMode ? "••••" : fmtMoney(n, currency);
  const xLabel = (n: number) =>
    x === "entryMinute"
      ? clockLabel(n)
      : x === "mae" || x === "mfe"
        ? privateMode
          ? "••••"
          : fmtMoney(n, currency)
        : n.toLocaleString("zh-CN", { maximumFractionDigits: 1, notation: "compact" });
  if (!tokens) return <div className="h-80" />;
  return (
    <ChartFrame height={340}>
      <ResponsiveContainer width="100%" height="100%">
        <ScatterChart
          margin={{ top: 12, right: 24, bottom: 8, left: 0 }}
          aria-label={"每笔交易的结果。选择一个点查看详情；所有交易在下表中也有链接。"}
        >
          <CartesianGrid stroke={tokens.gridline} />
          <XAxis
            type="number"
            dataKey="x"
            domain={x === "entryMinute" ? [0, 1440] : [0, "auto"]}
            ticks={x === "entryMinute" ? [0, 360, 720, 1080, 1440] : undefined}
            minTickGap={24}
            tickFormatter={xLabel}
            tick={{ fill: tokens.inkMuted, fontSize: 11 }}
            tickLine={false}
            axisLine={{ stroke: tokens.baseline }}
          />
          <YAxis
            type="number"
            dataKey="y"
            width={82}
            domain={[(min: number) => Math.min(min, 0), (max: number) => Math.max(max, 0)]}
            tickFormatter={yLabel}
            tick={{ fill: tokens.inkMuted, fontSize: 11 }}
            tickLine={false}
            axisLine={false}
          />
          <ZAxis range={[44, 44]} />
          <ReferenceLine y={0} stroke={tokens.inkMuted} />
          <Tooltip
            cursor={{ strokeDasharray: "3 3", stroke: tokens.inkMuted }}
            content={({ active, payload }) => {
              const point = payload?.[0]?.payload as PlottedTrade | undefined;
              return active && point ? (
                <div style={{ ...tooltipStyle(tokens), maxWidth: 230, overflowWrap: "anywhere" }}>
                  <p className="font-medium">
                    {point.symbol} · {point.direction}
                  </p>
                  <p className="text-xs">已平仓 {date.format(new Date(point.closedAt))}</p>
                  <p>
                    {x === "durationMinutes"
                      ? `${point.x.toLocaleString("zh-CN", { maximumFractionDigits: 2 })} 分钟`
                      : x === "entryMinute"
                        ? `${clockLabel(point.x)} 入场`
                        : `估算 ${x.toUpperCase()}：${xLabel(point.x)}`}
                  </p>
                  <p>
                    {y === "netPnl"
                      ? "净盈亏"
                      : y === "realizedR"
                        ? "已实现 R"
                        : `估算 ${y.toUpperCase()}`}
                    : {yLabel(point.y)}
                  </p>
                  <p className="text-xs text-muted-foreground">选择以查看这笔交易</p>
                </div>
              ) : null;
            }}
          />
          {groups.map((data, index) => (
            <Scatter
              key={index}
              data={data}
              name={["Positive net P&L", "Negative net P&L", "Zero net P&L"][index]}
              shape="circle"
              fill={[tokens.profitFill, tokens.loss, tokens.inkMuted][index]}
              fillOpacity={0.7}
              stroke={[tokens.profit, tokens.loss, tokens.inkMuted][index]}
              strokeWidth={1}
              isAnimationActive={false}
              onClick={(value: { payload?: PlottedTrade }) => {
                if (value.payload) onSelect(value.payload);
              }}
              cursor="pointer"
            />
          ))}
        </ScatterChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}

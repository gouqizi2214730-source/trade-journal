"use client";

import type { CalendarPnlPoint } from "@fupanbook/shared/calendar-insights";
import { cn } from "@/lib/utils";
import { Pnl } from "./pnl";

/** A compact step chart: one step per closed trade, starting from zero each day. */
export function CalendarDayPreview({
  points,
  total,
  trades,
  currency,
  monetary,
}: {
  points: CalendarPnlPoint[];
  total: number;
  trades: number;
  currency: string;
  monetary: boolean;
}) {
  const low = Math.min(0, ...points.map((point) => point.cumNetPnl));
  const high = Math.max(0, ...points.map((point) => point.cumNetPnl));
  const y = (value: number) => (high === low ? 50 : 88 - ((value - low) / (high - low)) * 76);
  const baseline = y(0);
  const steps = points
    .map((point, index) => `H${8 + ((index + 1) / points.length) * 248} V${y(point.cumNetPnl)}`)
    .join(" ");
  const line = `M8 ${baseline} ${steps}`;

  return (
    <div className="w-64 max-w-full">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs">累计盈亏</span>
        {monetary ? (
          <Pnl value={total} currency={currency} className="text-sm font-semibold" />
        ) : (
          <span className="text-xs">多种币种</span>
        )}
      </div>
      {monetary && points.length > 0 ? (
        <>
          <svg
            viewBox="0 0 264 100"
            role="img"
            aria-label={`${trades} 笔已平仓交易的累计净盈亏`}
            className={cn(
              "journal-calendar-pnl-preview my-2 block w-full",
              total > 0 ? "text-profit" : total < 0 ? "text-loss" : "text-muted-foreground",
            )}
          >
            <line
              x1="8"
              x2="256"
              y1={baseline}
              y2={baseline}
              stroke="var(--border)"
              strokeDasharray="3 3"
            />
            <path d={`${line} H256 V${baseline} Z`} fill="currentColor" fillOpacity={0.1} />
            <path
              className="journal-calendar-pnl-line"
              d={line}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinejoin="round"
              pathLength="1"
            />
            <circle cx="256" cy={y(points.at(-1)!.cumNetPnl)} r="3" fill="currentColor" />
          </svg>
          <div className="flex justify-between text-[10px]">
            <span>首次平仓前</span>
            <span>最后平仓后</span>
          </div>
          <p className="mt-2 text-[11px]">
            {trades} 笔已平仓交易{trades === 1 ? "" : "s"} · 扣除手续费
          </p>
        </>
      ) : (
        <p className="mt-3 text-xs">
          {!monetary ? "请选择单一币种的账户以查看累计盈亏。" : "当天没有已平仓交易。"}
        </p>
      )}
    </div>
  );
}

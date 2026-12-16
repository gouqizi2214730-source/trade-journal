"use client";

import type { ImportReview, ImportReviewOptions } from "@fupanbook/shared/import-review";
import { Button } from "@/components/ui/button";
import { fmtMoney } from "@/lib/utils";

export function ImportReconciliation({
  review,
  options,
  onChange,
  onReview,
  busy,
}: {
  review?: ImportReview;
  options: ImportReviewOptions;
  onChange: (next: ImportReviewOptions) => void;
  onReview: () => void;
  busy: boolean;
}) {
  return (
    <div className="space-y-3 border-t pt-3">
      <p className="text-sm font-medium">检查 NinjaTrader 导入</p>
      <p className="text-xs text-muted-foreground">
        在所选日志账户内保持各来源账户相互独立，保存前请检查结果。
      </p>
      {review && (
        <>
          {review.sources.map((source) => (
            <label key={source.key} className="block space-y-1 text-sm">
              <span>{source.label}</span>
              <select
                aria-label={`${source.label} 的来源映射`}
                disabled={busy || source.saved}
                className="block w-full rounded-md border bg-background p-2 text-sm"
                value={options.sourceMappings?.[source.key] ?? source.selected ?? ""}
                onChange={(event) =>
                  onChange({
                    ...options,
                    sourceMappings: { ...options.sourceMappings, [source.key]: event.target.value },
                  })
                }
              >
                <option value="">选择这个文件所属的来源</option>
                {review.savedSources.map((saved) => (
                  <option key={saved.id} value={saved.id}>
                    {saved.name}
                  </option>
                ))}
                <option value="new">创建单独的来源账户</option>
              </select>
            </label>
          ))}
          <p className="text-xs text-muted-foreground">
            如果账户或连接改过名，请选择它已有的来源。只有确实是不同账户时才选择新来源。
          </p>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm" role="status">
            <span>{review.inserted} 笔新成交</span>
            <span>{review.duplicates} 笔重复成交</span>
            <span>{review.corrections.length} 处手续费修正</span>
          </div>
          {review.multipliers.map((item) => (
            <p key={item.symbol} className="text-xs">
              {item.symbol} 乘数： {item.value ?? "缺失——请在设置中配置"}
            </p>
          ))}
          {review.multipliers.some((item) => item.value === null) && (
            <a className="text-sm underline" href="/settings" target="_blank" rel="noreferrer">
              打开设置后重新检查
            </a>
          )}
          {review.totals && (
            <div className="rounded-md bg-muted/40 p-3 text-sm">
              <p className="font-medium">导入后的目标账户（{review.currency})</p>
              <p>
                {review.totals.closedTrades} 笔已平仓交易 · {review.totals.openTrades} 笔持仓中交易
              </p>
              <p>
                已平仓交易净盈亏： {fmtMoney(review.totals.netPnl, review.currency)} · 手续费：{" "}
                {fmtMoney(review.totals.fees, review.currency)}
              </p>
            </div>
          )}
          {review.needsCompleteHistory && (
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={!!options.completeHistory}
                disabled={busy}
                onChange={(event) =>
                  onChange({ ...options, completeHistory: event.target.checked })
                }
              />
              <span>
                此导出包含每个来源合约从首个到最后一个时间戳之间的全部成交，不是部分挑选的重复成交。
              </span>
            </label>
          )}
          {!!review.corrections.length && (
            <div className="space-y-2">
              {review.corrections.slice(0, 10).map((correction, index) => (
                <p key={index} className="text-xs">
                  {correction.symbol} · {correction.executedAt}：佣金{" "}
                  {fmtMoney(correction.oldFee, review.currency)} →{" "}
                  {fmtMoney(correction.newFee, review.currency)}
                </p>
              ))}
              {review.corrections.length > 10 && (
                <p className="text-xs">另有 {review.corrections.length - 10} 处手续费修正。</p>
              )}
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={!!options.approveFeeCorrections}
                  disabled={busy}
                  onChange={(event) =>
                    onChange({ ...options, approveFeeCorrections: event.target.checked })
                  }
                />
                <span>把这些佣金修正应用到已有成交并重新计算盈亏。</span>
              </label>
            </div>
          )}
          {review.warnings.map((message) => (
            <p key={message} className="text-xs text-muted-foreground">
              {message}
            </p>
          ))}
          {review.conflicts.map((message) => (
            <p key={message} role="alert" className="text-xs text-loss">
              {message}
            </p>
          ))}
        </>
      )}
      <Button variant="outline" disabled={busy} onClick={onReview}>
        {busy ? "检查中…" : "检查导入"}
      </Button>
      {review?.token && (
        <p className="text-xs text-muted-foreground">
          检查完成。导入会保存这个结果；如果文件、设置或日志有变化，需要重新检查。
        </p>
      )}
    </div>
  );
}

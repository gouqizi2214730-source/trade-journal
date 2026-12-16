import { Link } from "@/lib/router";
import { TriangleAlert } from "lucide-react";
import type { CurrencyScope } from "@fupanbook/shared/currencies";
import { Button } from "@/components/ui/button";

export function CurrencyNotice({ scope }: { scope: CurrencyScope }) {
  if (scope.converted)
    return (
      <p className="px-4 py-2 text-xs text-muted-foreground">
        交易盈亏，币种： {scope.currency} · 使用已保存的基准汇率。{" "}
        <Link className="underline" href="/settings#currency-conversion">
          编辑汇率
        </Link>
      </p>
    );
  if (scope.monetary && !scope.missingCurrencies.length) return null;
  return (
    <div
      role="status"
      className="mx-4 my-3 flex flex-col gap-4 rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/30 lg:flex-row lg:items-center lg:justify-between"
    >
      <div className="flex items-start gap-3">
        <TriangleAlert
          aria-hidden="true"
          className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400"
        />
        <div className="space-y-1">
          <p className="font-semibold text-amber-950 dark:text-amber-100">
            设置货币换算后才能查看合并仪表盘
          </p>
          <p className="text-sm text-amber-900 dark:text-amber-200">
            {scope.missingCurrencies.length
              ? `保存 ${scope.missingCurrencies.join(", ")} 的汇率后才能使用报告币种。下方金额仍为原币种。`
              : `这些账户使用 ${scope.sourceCurrencies.join(", ")}。设置汇率后即可合并它们的表现。`}
          </p>
        </div>
      </div>
      <Button asChild className="shrink-0 self-start lg:self-auto">
        <Link href="/settings#currency-conversion">设置货币换算</Link>
      </Button>
    </div>
  );
}

"use client";
import { useEffect, useState } from "react";
import { CurrencyPicker } from "./currency-picker";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import {
  DEFAULT_CONVERSION,
  currencyName,
  parseCurrencyConversion,
  type CurrencyConversion,
} from "@fupanbook/shared/currencies";
import { postJson, useApi } from "@/lib/use-api";

export function CurrencySettings() {
  const settings = useApi<{ currencyConversion: CurrencyConversion }>("/api/settings");
  const accounts = useApi<{ accounts: { currency: string }[] }>("/api/accounts");
  const [enabled, setEnabled] = useState(false);
  const [reportingCurrency, setReportingCurrency] = useState(DEFAULT_CONVERSION.reportingCurrency);
  const [rates, setRates] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!settings.data) return;
    const config = settings.data.currencyConversion;
    setEnabled(config.enabled);
    setReportingCurrency(config.reportingCurrency);
    setRates(
      Object.fromEntries(Object.entries(config.rates).map(([code, rate]) => [code, String(rate)])),
    );
  }, [settings.data]);
  const currencies = [
    ...new Set([
      reportingCurrency,
      ...(accounts.data?.accounts.map((account) => account.currency) ?? []),
      ...Object.keys(rates),
    ]),
  ].sort();
  const dirty = () => {
    setSaved(false);
    setError("");
  };
  const save = async () => {
    setError("");
    setSaved(false);
    try {
      const parsedRates = Object.fromEntries(
        Object.entries(rates)
          .filter(([code, value]) => code !== reportingCurrency && value.trim() !== "")
          .map(([code, value]) => [code, Number(value)]),
      );
      const config = parseCurrencyConversion({ enabled, reportingCurrency, rates: parsedRates });
      const missing = currencies.filter(
        (code) => code !== reportingCurrency && !config.rates[code],
      );
      if (enabled && missing.length)
        throw new Error(`启用换算前请填写 ${missing.join(", ")} 的汇率。`);
      setBusy(true);
      await postJson("/api/settings", { currencyConversion: config }, "PATCH");
      setSaved(true);
      settings.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法保存汇率。");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card id="currency-conversion" className="scroll-mt-20">
      <CardHeader>
        <CardTitle>货币换算</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          用你自己保存的汇率合并多个账户，完全离线运行。
        </p>
        <fieldset disabled={busy || !settings.data || !accounts.data} className="space-y-4">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => {
                setEnabled(event.target.checked);
                dirty();
              }}
            />
            仪表盘和日历换算为报告币种
          </label>
          <div className="space-y-1">
            <Label htmlFor="reporting-currency">报告币种</Label>
            <CurrencyPicker
              id="reporting-currency"
              value={reportingCurrency}
              extraCodes={currencies}
              onChange={(code) => {
                setReportingCurrency(code);
                setRates({});
                dirty();
              }}
            />
            <p className="text-xs text-muted-foreground">
              修改报告币种会清空草稿汇率，保存前请重新填写。
            </p>
          </div>
          <div className="space-y-3">
            {currencies.map((code) => (
              <div key={code} className="space-y-1">
                <Label htmlFor={`conversion-${code}`}>{currencyName(code)}</Label>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="tnum">1 {code} =</span>
                  <Input
                    id={`conversion-${code}`}
                    type="number"
                    step="any"
                    min="0"
                    className="w-40"
                    aria-label={`每 1 ${code} 折合报告币种`}
                    value={code === reportingCurrency ? "1" : (rates[code] ?? "")}
                    disabled={code === reportingCurrency}
                    onChange={(event) => {
                      setRates((current) => ({ ...current, [code]: event.target.value }));
                      dirty();
                    }}
                  />
                  <span>{reportingCurrency}</span>
                </div>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            这些是固定的基准汇率，不是实时市场汇率。修改已保存的汇率会重新计算仪表盘和日历的全部历史，包括初始资金和回撤。原始账户记录、交易详情和报告仍保留账户本身的币种。
          </p>
          <Button onClick={save} disabled={busy}>
            {busy ? "保存中…" : "保存换算设置"}
          </Button>
        </fieldset>
        {(error || settings.error || accounts.error) && (
          <p role="alert" className="text-sm text-destructive">
            {error || settings.error || accounts.error}
          </p>
        )}
        {saved && (
          <p role="status" className="text-sm text-muted-foreground">
            换算设置已保存，仪表盘和日历数据已使用新设置。
          </p>
        )}
      </CardContent>
    </Card>
  );
}

"use client";

import { useId, useState } from "react";
import { MonetaryField } from "@/components/privacy";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { postJson } from "@/lib/use-api";

import { AccountPicker } from "./account-picker";
import { fmtNumber } from "@/lib/utils";

interface ManualLeg {
  datetime: string;
  side: "buy" | "sell";
  quantity: string;
  price: string;
  fee: string;
}

export function ManualTradeEntry({ onSaved }: { onSaved: () => void }) {
  const [accountId, setAccountId] = useState("");
  const [symbol, setSymbol] = useState("");
  const [notes, setNotes] = useState("");
  const [legs, setLegs] = useState<ManualLeg[]>([
    { datetime: "", side: "buy", quantity: "", price: "", fee: "" },
    { datetime: "", side: "sell", quantity: "", price: "", fee: "" },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fieldId = useId();

  const setLeg = (index: number, patch: Partial<ManualLeg>) =>
    setLegs((current) => current.map((leg, i) => (i === index ? { ...leg, ...patch } : leg)));

  const complete = (leg: ManualLeg) =>
    Boolean(leg.datetime) &&
    Number(leg.quantity) > 0 &&
    leg.price.trim() !== "" &&
    Number.isFinite(Number(leg.price)) &&
    (leg.fee.trim() === "" || Number.isFinite(Number(leg.fee)));
  const started = (leg: ManualLeg) =>
    Boolean(leg.datetime || leg.quantity.trim() || leg.price.trim() || leg.fee.trim());
  // A leg that is filled in only partly must not be dropped silently: losing one
  // exit leaves the trade open with its P&L missing from the totals.
  const unfinished = legs.flatMap((leg, index) =>
    started(leg) && !complete(leg) ? [index + 1] : [],
  );
  const valid = accountId && symbol && legs.some(complete) && unfinished.length === 0;

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    try {
      await postJson("/api/executions", {
        accountId,
        ...(notes.trim() ? { notes } : {}),
        executions: legs.filter(complete).map((leg) => ({
          symbol,
          side: leg.side,
          quantity: Number(leg.quantity),
          price: Number(leg.price),
          fee: leg.fee === "" ? 0 : Number(leg.fee),
          executedAt: new Date(leg.datetime).toISOString(),
        })),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存交易失败，请重试。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      <AccountPicker value={accountId} onChange={setAccountId} kind="manual" />
      <div>
        <Label htmlFor={`${fieldId}-symbol`} className="mb-1 block text-xs text-muted-foreground">
          代码
        </Label>
        <Input
          id={`${fieldId}-symbol`}
          value={symbol}
          onChange={(event) => setSymbol(event.target.value.toUpperCase())}
          placeholder={"AAPL、ESZ6、BTCUSDT…"}
        />
      </div>
      <div className="manual-executions space-y-3">
        {legs.map((leg, index) => (
          <fieldset
            key={index}
            className="manual-execution-row grid min-w-0 gap-2 rounded-lg border p-3"
          >
            <legend className="px-1 text-xs text-muted-foreground">成交 {index + 1}</legend>
            <label className="manual-execution-date grid min-w-0 gap-1 text-xs text-muted-foreground">
              日期和时间
              <Input
                type="datetime-local"
                value={leg.datetime}
                onChange={(event) => setLeg(index, { datetime: event.target.value })}
              />
            </label>
            <div className="grid min-w-0 gap-1 text-xs text-muted-foreground">
              <span id={`${fieldId}-execution-side-${index}`}>方向</span>
              <Select
                value={leg.side}
                onValueChange={(value) => setLeg(index, { side: value as "buy" | "sell" })}
              >
                <SelectTrigger aria-labelledby={`${fieldId}-execution-side-${index}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="buy">买入</SelectItem>
                  <SelectItem value="sell">卖出</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
              数量
              <Input
                placeholder="qty"
                inputMode="decimal"
                value={leg.quantity}
                onChange={(event) => setLeg(index, { quantity: event.target.value })}
              />
            </label>
            <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
              价格
              <MonetaryField>
                <Input
                  placeholder="price"
                  inputMode="decimal"
                  value={leg.price}
                  onChange={(event) => setLeg(index, { price: event.target.value })}
                />
              </MonetaryField>
            </label>
            <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
              手续费
              <MonetaryField>
                <Input
                  placeholder="fee"
                  inputMode="decimal"
                  value={leg.fee}
                  onChange={(event) => setLeg(index, { fee: event.target.value })}
                />
              </MonetaryField>
            </label>
          </fieldset>
        ))}
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${fieldId}-notes`}>笔记（可选）</Label>
        <textarea
          id={`${fieldId}-notes`}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          maxLength={100000}
          rows={4}
          placeholder={"你的交易形态、入场理由，或者学到了什么…"}
          className="flex w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
        />
        <p className="text-xs text-muted-foreground">
          支持 Markdown。笔记随交易保存；给持仓中的交易加仓时，原有笔记会保留。
        </p>
      </div>
      {unfinished.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Finish or clear {unfinished.length === 1 ? "execution" : "笔成交"} {unfinished.join(", ")}
          : each needs a date & time, a quantity and a price.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            setLegs((current) => [
              ...current,
              { datetime: "", side: "sell", quantity: "", price: "", fee: "" },
            ])
          }
        >
          添加成交
        </Button>
        <Button size="sm" onClick={save} disabled={!valid || busy}>
          {busy ? "保存中…" : "保存交易"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        日期和时间使用本设备的时区。与持仓匹配的成交（相同 {symbol || "代码"}{" "}
        ）会自动拼接成完整交易（目前
        {fmtNumber(legs.filter((leg) => leg.datetime).length, 0)} 笔）。
      </p>
    </fieldset>
  );
}

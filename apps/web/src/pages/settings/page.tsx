"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ChartCandlestick,
  Database,
  Download,
  Globe,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { JournalDefaultSettings } from "@/components/journal-default-settings";
import { ContractMultiplierSettings, TimeZoneSettings } from "@/components/journal-settings";
import { MarketDataSettings } from "@/components/market-data-settings";
import { AiSettings } from "@/components/ai-settings";
import { CurrencySettings } from "@/components/currency-settings";
import { SystemSettings } from "@/components/system-settings";
import { FilterBar } from "@/components/filter-bar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { cn } from "@/lib/utils";

const sections = [
  {
    id: "general",
    label: "常规",
    icon: Globe,
    description: "选择显示和导入交易时使用的时区。",
  },
  {
    id: "trading",
    label: "交易",
    icon: SlidersHorizontal,
    description: "管理合约乘数、保本规则、手续费和风险默认值。",
  },
  {
    id: "currency-conversion",
    label: "货币换算",
    icon: ArrowLeftRight,
    description: "设置报告币种和保存的汇率，用于合并计算表现。",
  },
  {
    id: "market-data",
    label: "行情数据",
    icon: ChartCandlestick,
    description: "连接历史行情或上传 K 线，用于回放和交易分析。",
  },
  {
    id: "ai-settings",
    label: "AI",
    icon: Sparkles,
    description: "选择 AI 服务商，管理模型和 API 密钥。",
  },
  {
    id: "your-data",
    label: "数据与备份",
    icon: Database,
    description: "下载你的日志数据用于备份或在其他工具中使用。",
  },
] as const;
type Section = (typeof sections)[number]["id"];

function sectionForHash(hash: string): Section {
  const id = hash.replace(/^#/, "");
  if (id === "market-csv") return "market-data";
  if (id === "contract-multipliers" || id === "journal-defaults") return "trading";
  return sections.find((section) => section.id === id)?.id ?? "general";
}

export default function SettingsPage() {
  return (
    <Suspense>
      <Settings />
    </Suspense>
  );
}

function Settings() {
  const [active, setActive] = useState<Section>("general");
  const top = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const restore = () => setActive(sectionForHash(window.location.hash));
    restore();
    window.addEventListener("hashchange", restore);
    window.addEventListener("popstate", restore);
    return () => {
      window.removeEventListener("hashchange", restore);
      window.removeEventListener("popstate", restore);
    };
  }, []);

  const openSection = (section: Section) => {
    if (window.location.hash !== `#${section}`)
      window.history.pushState(window.history.state, "", `#${section}`);
    setActive(section);
    top.current?.scrollIntoView({ block: "start" });
  };

  return (
    <div>
      <FilterBar title={"设置"} />
      <div
        ref={top}
        className="mx-auto grid max-w-5xl scroll-mt-20 gap-6 p-4 sm:p-6 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-8"
      >
        <nav
          aria-label={"设置分类"}
          className="hidden space-y-1 lg:sticky lg:top-20 lg:block lg:self-start"
        >
          {sections.map(({ id, label, icon: Icon }) => (
            <a
              key={id}
              href={`#${id}`}
              aria-current={active === id ? "page" : undefined}
              className={cn(
                "flex items-center gap-3 rounded-md px-3 py-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active === id
                  ? "bg-muted font-medium text-foreground"
                  : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
              )}
              onClick={(event) => {
                if (
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return;
                event.preventDefault();
                openSection(id);
              }}
            >
              <Icon aria-hidden="true" className="size-4 shrink-0" />
              {label}
            </a>
          ))}
        </nav>
        <div className="space-y-2 lg:hidden">
          <Label htmlFor="settings-section" className="text-xs text-muted-foreground">
            设置分类
          </Label>
          <OptionSelect
            id="settings-section"
            value={active}
            onValueChange={(value) => openSection(value as Section)}
          >
            {sections.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </OptionSelect>
        </div>
        <div className="min-w-0">
          {sections.map(({ id, label, description }) => (
            // Keep panels mounted so changing sections preserves unsaved form drafts.
            <section key={id} hidden={active !== id} aria-labelledby={`settings-heading-${id}`}>
              <div className="mb-5 space-y-1.5">
                <h2 id={`settings-heading-${id}`} className="text-xl font-semibold tracking-tight">
                  {label}
                </h2>
                <p className="text-sm text-muted-foreground">{description}</p>
              </div>
              <div className="space-y-4">
                {id === "general" && <TimeZoneSettings />}
                {id === "trading" && (
                  <>
                    <ContractMultiplierSettings />
                    <JournalDefaultSettings />
                  </>
                )}
                {id === "currency-conversion" && <CurrencySettings />}
                {id === "market-data" && <MarketDataSettings />}
                {id === "ai-settings" && <AiSettings />}
                {id === "your-data" && (
                  <div className="space-y-4">
                    <SystemSettings />
                    <Card>
                      <CardHeader>
                        <CardTitle>导出数据</CardTitle>
                      </CardHeader>
                      <CardContent className="space-y-4">
                        <p className="text-sm text-muted-foreground">
                          保存完整的 JSON 导出（不含密钥凭据），或把交易导出为 CSV。
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <Button variant="outline" asChild>
                            <a href="/api/export" download="fupanbook-export.json">
                              <Download aria-hidden="true" />
                              完整导出（JSON）
                            </a>
                          </Button>
                          <Button variant="outline" asChild>
                            <a href="/api/export?format=csv" download>
                              <Download aria-hidden="true" />
                              交易（CSV）
                            </a>
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  </div>
                )}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

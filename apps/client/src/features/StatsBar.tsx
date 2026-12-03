// Headline numbers for the rows currently shown (after filters), in one panel.
// Whether it can be folded (or is shown at all) is an interface preference.
import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { DisplayRow } from "@/grid/model";
import { formatMoney, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { UiPrefs } from "@/settings/prefs";

export function useStats(rows: DisplayRow[]) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const area = rows.reduce((s, r) => s + (Number(r._row.area_ha) || 0), 0);
  const byCurrency = new Map<string, { total: number; area: number }>();
  for (const r of rows) {
    const total = r._row.price_total;
    if (typeof total !== "number") continue;
    const cur = String(r._row.currency ?? "USD");
    const acc = byCurrency.get(cur) ?? { total: 0, area: 0 };
    acc.total += total;
    acc.area += Number(r._row.area_ha) || 0;
    byCurrency.set(cur, acc);
  }
  const money = (f: (v: { total: number; area: number }, cur: string) => string) =>
    [...byCurrency].map(([cur, v]) => f(v, cur)).join(" · ") || "—";

  return [
    { id: "count", label: t("stats.count"), value: formatNumber(rows.length, lang, 0) },
    { id: "area", label: t("stats.area"), value: formatNumber(area, lang, 4) },
    { id: "value", label: t("stats.value"), value: money((v, cur) => formatMoney(v.total, cur, lang)) },
    // Weighted by area: total price ÷ total sotkas (1 ha = 100 sotkas).
    { id: "avg", label: t("stats.avg_sotka"), value: money((v, cur) => (v.area ? formatMoney(v.total / (v.area * 100), cur, lang) : "—")) },
  ];
}

export function StatsBar(props: { rows: DisplayRow[]; mode: UiPrefs["stats"]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const stats = useStats(props.rows);
  if (props.mode === "hidden") return null;
  const foldable = props.mode === "collapsible";
  const open = !foldable || props.open;

  const toggle = foldable && (
    <CollapsibleTrigger asChild>
      <Button variant="ghost" size="icon" className="size-7 shrink-0 text-muted-foreground" aria-label={open ? t("stats.hide") : t("stats.show")} title={open ? t("stats.hide") : t("stats.show")}>
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
      </Button>
    </CollapsibleTrigger>
  );

  return (
    <Collapsible open={open} onOpenChange={props.onOpenChange} asChild>
      <Card className="relative gap-0 py-0" data-testid="stats-panel" data-state={open ? "open" : "closed"}>
        {/* Folded: the same numbers in one line. */}
        {!open && (
          <div className="flex min-h-10 items-center gap-2 px-4 py-1.5">
            <p className="min-w-0 flex-1 truncate text-sm tabular-nums">
              {stats.map((s, i) => (
                <span key={s.id}>
                  {i > 0 && <span className="px-2 text-muted-foreground">·</span>}
                  <span className="text-muted-foreground">{s.label}: </span>
                  <span className="font-medium">{s.value}</span>
                </span>
              ))}
            </p>
            {toggle}
          </div>
        )}
        <CollapsibleContent>
          <div className={cn("grid grid-cols-2 gap-y-2 py-3 lg:grid-cols-4 lg:divide-x", foldable && "pr-10")}>
            {stats.map((s) => (
              <div key={s.id} className="min-w-0 px-4" data-stat={s.id}>
                <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{s.label}</p>
                <p className="truncate text-xl font-semibold tabular-nums sm:text-2xl">{s.value}</p>
              </div>
            ))}
          </div>
          {open && toggle && <div className="absolute top-2 right-2">{toggle}</div>}
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}

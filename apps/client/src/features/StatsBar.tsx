import { useTranslation } from "react-i18next";

import { Card } from "@/components/ui/card";
import type { DisplayRow } from "@/grid/model";
import { formatMoney, formatNumber } from "@/lib/format";

/** Headline numbers for the rows currently shown (after filters). */
export function StatsBar({ rows }: { rows: DisplayRow[] }) {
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

  const stats = [
    { label: t("stats.count"), value: formatNumber(rows.length, lang, 0) },
    { label: t("stats.area"), value: formatNumber(area, lang, 4) },
    { label: t("stats.value"), value: money((v, cur) => formatMoney(v.total, cur, lang)) },
    // Weighted by area: total price ÷ total sotkas (1 ha = 100 sotkas).
    { label: t("stats.avg_sotka"), value: money((v, cur) => (v.area ? formatMoney(v.total / (v.area * 100), cur, lang) : "—")) },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {stats.map((s) => (
        <Card key={s.label} className="gap-1 px-4 py-3">
          <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{s.label}</p>
          <p className="truncate text-xl font-semibold tabular-nums sm:text-2xl">{s.value}</p>
        </Card>
      ))}
    </div>
  );
}

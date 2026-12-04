// From–to filters for numeric columns (grid schema `"filter": "range"`): one
// compact button per column that opens a popover with two inputs, or (an
// interface preference) a two-handle slider over the data's span. Values are
// part of the saved table layout (GridLayout.ranges) and of saved views.
import { ChevronDown, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { columnLabel, type DisplayRow, type GridColumnSpec, type GridSpec } from "./model";
import { isSet, type Range } from "./settings";

/** "1,5" or "1.5" → 1.5; empty or not a number → null. */
export function parseBound(text: string): number | null {
  const s = text.replace(/\s/g, "").replace(",", ".");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function extent(rows: DisplayRow[], id: string): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of rows) {
    const v = r[id];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return lo <= hi ? [lo, hi] : null;
}

function digitsOf(col: GridColumnSpec): number {
  return col.as === "money" ? 0 : 4;
}

export function RangeFilters(props: {
  grid: GridSpec;
  rows: DisplayRow[];
  ranges: Record<string, Range>;
  onChange: (ranges: Record<string, Range>) => void;
  mode?: "fields" | "sliders";
}) {
  const { grid, ranges, onChange } = props;
  const columns = grid.columns.filter((c) => c.filter === "range");
  if (!columns.length) return null;

  const set = (id: string, r: Range) => {
    const next = { ...ranges };
    if (isSet(r)) next[id] = r;
    else delete next[id];
    onChange(next);
  };

  if (props.mode === "sliders") {
    return (
      <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-x-6 gap-y-3" data-testid="range-filters" data-mode="sliders">
        {columns.map((col) => (
          <RangeSlider key={col.id} grid={grid} col={col} rows={props.rows} value={ranges[col.id] ?? {}} onChange={(r) => set(col.id, r)} />
        ))}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap [&>*]:justify-between sm:[&>*]:justify-center" data-testid="range-filters" data-mode="fields">
      {columns.map((col) => (
        <RangeButton key={col.id} grid={grid} col={col} rows={props.rows} value={ranges[col.id] ?? {}} onChange={(r) => set(col.id, r)} />
      ))}
    </div>
  );
}

/** A round step giving about `parts` steps over `span` (1, 2 or 5 × 10ⁿ). */
export function niceStep(span: number, parts = 100): number {
  if (!(span > 0)) return 1;
  const raw = span / parts;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const m = raw / pow;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * pow;
}

/** Slider bounds that cover the data and fall on whole steps. */
export function sliderScale(span: [number, number]): { min: number; max: number; step: number } {
  const step = niceStep(span[1] - span[0]);
  const min = Math.floor(span[0] / step) * step;
  const max = Math.max(min + step, Math.ceil(span[1] / step) * step);
  return { min, max, step };
}

function RangeSlider(props: { grid: GridSpec; col: GridColumnSpec; rows: DisplayRow[]; value: Range; onChange: (r: Range) => void }) {
  const { col, value } = props;
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const label = columnLabel(t, props.grid, col);
  const span = extent(props.rows, col.id);
  const scale = span ? sliderScale(span) : null;
  const lo = typeof value.min === "number" ? value.min : (scale?.min ?? 0);
  const hi = typeof value.max === "number" ? value.max : (scale?.max ?? 0);
  // While dragging only the labels follow; the filter changes on release.
  const [draft, setDraft] = useState<[number, number]>([lo, hi]);
  useEffect(() => setDraft([lo, hi]), [lo, hi]);
  const fmt = (n: number) => formatNumber(n, lang, col.as === "money" ? 0 : scale && scale.step < 1 ? Math.min(4, Math.ceil(-Math.log10(scale.step))) : 0);
  const active = isSet(value);
  if (!scale) return null;

  return (
    <div className="space-y-2" data-range={col.id}>
      <div className="flex min-w-0 items-center justify-between gap-2 text-sm">
        <span className={cn("truncate", active ? "font-medium" : "text-muted-foreground")}>{label}</span>
        <span className="flex shrink-0 items-center gap-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
          {fmt(draft[0])} – {fmt(draft[1])}
          {active && (
            <Button variant="ghost" size="icon" className="size-6" aria-label={t("filter.range_clear")} onClick={() => props.onChange({})}>
              <X className="size-3.5" />
            </Button>
          )}
        </span>
      </div>
      <Slider
        min={scale.min}
        max={scale.max}
        step={scale.step}
        minStepsBetweenThumbs={0}
        value={draft}
        aria-label={label}
        onValueChange={(v) => setDraft([v[0]!, v[1]!])}
        onValueCommit={(v) =>
          props.onChange({
            min: v[0]! > scale.min ? v[0] : null,
            max: v[1]! < scale.max ? v[1] : null,
          })
        }
      />
    </div>
  );
}

function RangeButton(props: { grid: GridSpec; col: GridColumnSpec; rows: DisplayRow[]; value: Range; onChange: (r: Range) => void }) {
  const { col, value } = props;
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const id = useId();
  const label = columnLabel(t, props.grid, col);
  const active = isSet(value);
  const fmt = (n: number | null | undefined) => (typeof n === "number" ? formatNumber(n, lang, digitsOf(col)) : "");
  const summary =
    typeof value.min === "number" && typeof value.max === "number"
      ? `${fmt(value.min)} – ${fmt(value.max)}`
      : typeof value.min === "number"
        ? `≥ ${fmt(value.min)}`
        : typeof value.max === "number"
          ? `≤ ${fmt(value.max)}`
          : "";
  const span = extent(props.rows, col.id);

  return (
    <Popover>
      <div className={cn("flex items-center rounded-md border bg-background shadow-xs", active && "border-primary/60 bg-primary/5")}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className="h-8 gap-1 rounded-r-none font-normal" data-range={col.id}>
            <span className={cn(!active && "text-muted-foreground")}>{label}</span>
            {active && <span className="font-medium tabular-nums">{summary}</span>}
            <ChevronDown className="size-3.5 opacity-60" />
          </Button>
        </PopoverTrigger>
        {active && (
          <Button variant="ghost" size="icon" className="size-8 rounded-l-none" aria-label={t("filter.range_clear")} onClick={() => props.onChange({})}>
            <X className="size-3.5" />
          </Button>
        )}
      </div>
      <PopoverContent align="start" className="w-72 space-y-3">
        <p className="text-sm font-medium">{label}</p>
        <div className="grid grid-cols-2 gap-2">
          {(["min", "max"] as const).map((bound) => (
            <div key={bound} className="space-y-1">
              <Label htmlFor={`${id}-${bound}`} className="text-xs text-muted-foreground">
                {t(`filter.range_${bound}`)}
              </Label>
              <Input
                id={`${id}-${bound}`}
                inputMode="decimal"
                className="h-8 tabular-nums"
                // Remount when the value is cleared from outside so the text follows.
                key={String(value[bound] ?? "")}
                defaultValue={fmt(value[bound]).replace(/\s/g, "")}
                placeholder={span ? fmt(bound === "min" ? span[0] : span[1]) : ""}
                onBlur={(e) => props.onChange({ ...value, [bound]: parseBound(e.currentTarget.value) })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") props.onChange({ ...value, [bound]: parseBound(e.currentTarget.value) });
                }}
              />
            </div>
          ))}
        </div>
        <div className="flex justify-between">
          <Button variant="ghost" size="sm" disabled={!active} onClick={() => props.onChange({})}>
            {t("filter.range_clear")}
          </Button>
          {span && (
            <span className="self-center text-xs text-muted-foreground tabular-nums">
              {fmt(span[0])} – {fmt(span[1])}
            </span>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

// SVAR DataGrid driven by the grid schema: columns, formatting, totals and
// row actions all come from schemas/ui/<entity>.grid.json.
import { Grid, Willow, WillowDark, type ICellProps, type IColumnConfig } from "@svar-ui/react-grid";
import { Copy, ExternalLink, Pencil, Trash2 } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatMoney, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { columnLabel, type DisplayRow, type GridColumnSpec, type GridSpec } from "./model";

export interface ParcelGridProps {
  grid: GridSpec;
  rows: DisplayRow[];
  dark: boolean;
  onEdit: (row: DisplayRow) => void;
  onDelete: (row: DisplayRow) => void;
}

function sumByCurrency(rows: DisplayRow[], column: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const v = r[column];
    if (typeof v !== "number") continue;
    const cur = String(r._row.currency ?? "USD");
    out.set(cur, (out.get(cur) ?? 0) + v);
  }
  return out;
}

function footerText(col: GridColumnSpec, rows: DisplayRow[], lang: string): string {
  if (!col.total) return "";
  if (col.as === "money") {
    if (col.total === "sum") {
      return [...sumByCurrency(rows, col.id)].map(([cur, sum]) => formatMoney(sum, cur, lang)).join(" + ");
    }
    const nums = rows.map((r) => r[col.id]).filter((v): v is number => typeof v === "number");
    return nums.length ? `Ø ${formatNumber(nums.reduce((a, b) => a + b, 0) / nums.length, lang)}` : "";
  }
  const nums = rows.map((r) => r[col.id]).filter((v): v is number => typeof v === "number");
  const sum = nums.reduce((a, b) => a + b, 0);
  return col.total === "sum" ? formatNumber(sum, lang, 4) : nums.length ? `Ø ${formatNumber(sum / nums.length, lang)}` : "";
}

export function ParcelGrid({ grid, rows, dark, onEdit, onDelete }: ParcelGridProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;

  const columns = useMemo<IColumnConfig[]>(() => {
    const cols: IColumnConfig[] = grid.columns
      .filter((c) => !c.hidden)
      .map((col) => {
        const config: IColumnConfig = {
          id: col.id,
          header: columnLabel(t, grid, col),
          footer: footerText(col, rows, lang),
          width: col.width,
          sort: col.sort ?? false,
          resize: true,
          css: cn(col.align === "right" && "text-right tabular-nums", col.mono && "font-mono text-xs"),
        };
        const cell = cellFor(col, lang, t);
        if (cell) config.cell = cell;
        return config;
      });
    if (grid.rowActions?.length) {
      // First column, so edit/delete stay visible when the table scrolls sideways.
      cols.unshift({
        id: "_actions",
        header: "",
        width: 76,
        cell: ({ row }: ICellProps) => (
          <div className="flex h-full items-center gap-0.5">
            <Button size="icon" variant="ghost" className="size-7" aria-label={t("action.edit")} onClick={() => onEdit(row as DisplayRow)}>
              <Pencil className="size-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="size-7 text-destructive hover:text-destructive"
              aria-label={t("action.delete")}
              onClick={() => onDelete(row as DisplayRow)}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        ),
      });
    }
    return cols;
  }, [grid, rows, lang, t, onEdit, onDelete]);

  const Theme = dark ? WillowDark : Willow;
  return (
    <Theme>
      <Grid
        data={rows}
        columns={columns}
        footer
        sizes={{ rowHeight: 40, headerHeight: 40, footerHeight: 38 }}
      />
    </Theme>
  );
}

function cellFor(col: GridColumnSpec, lang: string, t: ReturnType<typeof useTranslation>["t"]) {
  if (col.as === "money") {
    return ({ row }: ICellProps) => (
      <span className="block text-right font-medium tabular-nums">
        {formatMoney(row[col.id], String(row._row.currency ?? "USD"), lang)}
      </span>
    );
  }
  if (col.id === "area_ha") {
    return ({ row }: ICellProps) => <span className="block text-right font-semibold tabular-nums">{formatNumber(row[col.id], lang, 4)}</span>;
  }
  if (col.as === "badge") {
    return ({ row }: ICellProps) => {
      const v = row[col.id];
      if (v === null || v === "" || v === undefined) return null;
      const yes = row._row[col.id] === true;
      return (
        <Badge variant={yes ? "default" : "secondary"} className="max-w-full truncate font-normal">
          {String(v)}
        </Badge>
      );
    };
  }
  if (col.as === "link") {
    return ({ row }: ICellProps) => {
      const url = row._row[col.id];
      return typeof url === "string" && url ? (
        <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
          {t("action.open_map")} <ExternalLink className="size-3" />
        </a>
      ) : null;
    };
  }
  if (col.as === "phone") {
    return ({ row }: ICellProps) => {
      const v = row[col.id];
      return typeof v === "string" && v ? (
        <a href={`tel:${v.replace(/[^\d+]/g, "")}`} className="tabular-nums hover:underline">
          {v}
        </a>
      ) : null;
    };
  }
  if (col.as === "blob-count") {
    return ({ row }: ICellProps) => (row[col.id] ? <Badge variant="outline">📷 {String(row[col.id])}</Badge> : null);
  }
  if (col.copy) {
    return ({ row }: ICellProps) => (
      <span className="group flex items-center gap-1">
        <span className="truncate font-mono text-xs">{String(row[col.id] ?? "")}</span>
        <button
          type="button"
          className="opacity-0 transition group-hover:opacity-100"
          aria-label={t("action.copy")}
          onClick={(e) => {
            e.stopPropagation();
            void navigator.clipboard.writeText(String(row[col.id] ?? ""));
            toast(t("action.copied"));
          }}
        >
          <Copy className="size-3.5 text-muted-foreground" />
        </button>
      </span>
    );
  }
  return null;
}

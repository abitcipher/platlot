import type { TFunction } from "i18next";

import { columnLabel, detailsKey, type DisplayRow, type GridSpec } from "./model";

/** CSV of the visible columns, ";"-separated with a BOM so Excel opens it in UTF-8. */
export function toCsv(grid: GridSpec, rows: DisplayRow[], t: TFunction): string {
  const cols = grid.columns.filter((c) => !c.hidden);
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : typeof v === "number" ? String(v).replace(".", ",") : String(v);
    return /[";\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const lines = [cols.map((c) => esc(columnLabel(t, grid, c))).join(";")];
  const value = (r: DisplayRow, c: GridSpec["columns"][number]) => {
    const raw = c.as === "link" || c.as === "phone" ? r._row[c.id] : r[c.id];
    const v = Array.isArray(raw) ? raw.join(", ") : raw;
    // Detail lines follow the value: "Так | → 11.02 — … | note".
    const lines = c.details ? ((r[detailsKey(c)] as string[] | undefined) ?? []) : [];
    return lines.length ? [String(v ?? ""), ...lines].join(" | ") : v;
  };
  for (const r of rows) lines.push(cols.map((c) => esc(value(r, c))).join(";"));
  return "﻿" + lines.join("\r\n");
}

export function exportCsv(grid: GridSpec, rows: DisplayRow[], t: TFunction): void {
  const blob = new Blob([toCsv(grid, rows, t)], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${grid.entity}_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

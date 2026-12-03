// Turns a grid schema (schemas/ui/<entity>.grid.json) and stored rows into
// display rows, filter fields and totals. No React here, so it can be tested.
import type { IField, IFilterSet } from "@svar-ui/react-filter";
import { createArrayFilter } from "@svar-ui/react-filter";
import type { TFunction } from "i18next";

import { refLabel, resolvePath, type RefIndex } from "@/db/refs";
import type { StoredRow } from "@/db/repository";
import { entitySpec, type FieldSpec } from "@/lib/manifest";

export interface GridColumnSpec {
  id: string;
  /** Reference path for derived columns, e.g. "admin_unit_id.parent_id". */
  path?: string;
  fallback?: string;
  i18n?: string;
  width?: number;
  sort?: boolean;
  filter?: "ref" | "range" | "boolean" | "text";
  total?: "sum" | "avg";
  align?: "left" | "right";
  as?: "badge" | "money" | "link" | "phone" | "blob-count";
  show?: "code+name";
  hidden?: boolean;
  copy?: boolean;
  mono?: boolean;
  /**
   * Fields of the row shown after the value, one per line (e.g. the new purpose
   * and a note beside a yes/no badge). References show as "code — name".
   */
  details?: string[];
}

export interface GridGroupSpec {
  id: string;
  i18n: string;
  columns: string[];
  collapsible?: boolean;
}

export interface GridSpec {
  entity: string;
  groups?: GridGroupSpec[];
  /** Rows can be dragged out of the table; "text" lists the columns put into text/plain. */
  drag?: { out?: boolean; text?: string[] };
  defaultSort?: { field: string; dir: "asc" | "desc" }[];
  search: string[];
  columns: GridColumnSpec[];
  rowActions?: string[];
  selection?: "multi" | "single";
}

export type DisplayRow = Record<string, unknown> & { id: string; _row: StoredRow };

/** Key of a column's detail lines in a display row. */
export const detailsKey = (col: GridColumnSpec) => `${col.id}:details`;

function detailLines(grid: GridSpec, col: GridColumnSpec, row: StoredRow, refs: RefIndex, lang: string): string[] {
  return (col.details ?? [])
    .map((name) => {
      const v = row[name];
      if (v === null || v === undefined || v === "") return "";
      const ref = fieldOf(grid.entity, name)?.reference;
      return ref ? `→ ${String(v)} — ${refLabel(refs, ref, v, lang)}` : String(v).trim();
    })
    .filter(Boolean);
}

export function columnLabel(t: TFunction, grid: GridSpec, col: GridColumnSpec): string {
  return t(col.i18n ?? `field.${grid.entity}.${col.id}`, { defaultValue: col.id });
}

function fieldOf(entity: string, name: string): FieldSpec | undefined {
  return entitySpec(entity).fields.find((f) => f.name === name);
}

/** The value a column shows (and sorts / filters by). */
export function cellValue(grid: GridSpec, col: GridColumnSpec, row: StoredRow, refs: RefIndex, t: TFunction, lang: string): unknown {
  if (col.path) {
    const target = resolvePath(refs, grid.entity, row, col.path);
    // A path ending at the row's own reference may be replaced by free text.
    if (col.fallback && row[col.fallback]) return row[col.fallback];
    if (!target) return "";
    const label = refLabel(refs, target.entity, target.id, lang);
    return col.show === "code+name" ? `${target.id} — ${label}` : label;
  }
  const field = fieldOf(grid.entity, col.id);
  const value = row[col.id];
  if (field?.reference) {
    if (value === null || value === undefined) return "";
    const label = refLabel(refs, field.reference, value, lang);
    return col.show === "code+name" ? `${value} — ${label}` : label;
  }
  if (field?.jsonType === "boolean") return t(value ? "value.yes" : "value.no", { defaultValue: value ? "✓" : "—" });
  if (field?.enumValues?.length && typeof value === "string") {
    return t(`enum.${grid.entity}.${col.id}.${value}`, { defaultValue: value });
  }
  if (col.as === "blob-count") return Array.isArray(value) ? value.length : 0;
  // Lists of strings (phones) show, sort and filter as one text.
  if (Array.isArray(value)) return value.filter((v) => typeof v === "string").join(", ");
  return value ?? null;
}

export function displayRows(grid: GridSpec, rows: StoredRow[], refs: RefIndex, t: TFunction, lang: string): DisplayRow[] {
  return rows.map((row) => {
    const out: DisplayRow = { id: row.id, _row: row, created_at: row.created_at };
    for (const col of grid.columns) {
      out[col.id] = cellValue(grid, col, row, refs, t, lang);
      if (col.details) out[detailsKey(col)] = detailLines(grid, col, row, refs, lang);
    }
    for (const s of grid.search) {
      if (!(s in out)) {
        const [first, ...rest] = s.split(".");
        const own = row[first!];
        out[s] = rest.length
          ? cellValue(grid, { id: s, path: s.replace(/\.name$/, "") }, row, refs, t, lang)
          : Array.isArray(own)
            ? own.join(", ")
            : own;
      }
    }
    return out;
  });
}

/** Filter fields for SVAR Filter: numbers for numeric columns, text otherwise. */
export function filterFields(grid: GridSpec, t: TFunction): IField[] {
  return grid.columns.map((col) => {
    const f = fieldOf(grid.entity, col.id);
    const numeric = !col.path && !f?.reference && (f?.jsonType === "number" || f?.jsonType === "integer" || col.as === "blob-count");
    return { id: col.id, label: columnLabel(t, grid, col), type: numeric ? "number" : "text" };
  });
}

/** Distinct values of a column, for select filters. */
export function distinctOptions(rows: DisplayRow[], column: string): { id: string; label: string }[] {
  const values = new Set<string>();
  for (const r of rows) {
    const v = r[column];
    if (v !== null && v !== undefined && v !== "") values.add(String(v));
  }
  return [...values].sort((a, b) => a.localeCompare(b, "uk")).map((v) => ({ id: v, label: v }));
}

export function applyFilters(rows: DisplayRow[], fields: IField[], sets: (IFilterSet | null | undefined)[]): DisplayRow[] {
  const rules = sets.filter((s): s is IFilterSet => Boolean(s?.rules?.length));
  if (!rules.length) return rows;
  const filter = createArrayFilter({ glue: "and", rules }, {}, fields);
  return filter(rows) as DisplayRow[];
}

export function totals(grid: GridSpec, rows: DisplayRow[]): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const col of grid.columns) {
    if (!col.total) continue;
    const nums = rows.map((r) => r[col.id]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    const sum = nums.reduce((a, b) => a + b, 0);
    out[col.id] = col.total === "sum" ? sum : nums.length ? sum / nums.length : null;
  }
  return out;
}

// Per-user table settings: column order / visibility / width, collapsed
// groups, sort, filters, density and named views. Defaults come from the grid
// schema; saved settings are merged with it so schema changes never break them.
import type { IFilterSet } from "@svar-ui/react-filter";

import { createAjv } from "@/db/validation";
import { entitySpec } from "@/lib/manifest";
import type { GridSpec } from "./model";

export type Density = "compact" | "normal" | "comfortable";

export interface ColumnState {
  id: string;
  hidden?: boolean;
  width?: number;
}

export const PAGE_SIZES = [0, 25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

export interface GridLayout {
  columns: ColumnState[];
  collapsed: string[];
  sort: { key: string; order: "asc" | "desc" }[];
  /** Quick filter bar (SVAR FilterBar) as a filter set; field values are read back with barValues(). */
  filterBar: IFilterSet | null;
  advancedFilter: IFilterSet | null;
  /** From–to filters of numeric columns (grid schema filter: "range"), by column id. */
  ranges: Record<string, Range>;
  density: Density;
  footer: boolean;
  /** Long text wraps onto several lines and rows grow to fit. */
  wrap: boolean;
  /** Rows per page; 0 = no paging, every row in one scrolling table. */
  pageSize: PageSize;
  /** Data columns frozen on the left (after the actions column). */
  frozen: number;
}

export interface Range {
  min?: number | null;
  max?: number | null;
}

export interface SavedView {
  id: string;
  name: string;
  layout: GridLayout;
}

export interface GridSettings extends GridLayout {
  views: SavedView[];
  activeView: string | null;
}

export const ROW_HEIGHT: Record<Density, number> = { compact: 32, normal: 40, comfortable: 52 };

export function defaultSettings(grid: GridSpec): GridSettings {
  return {
    columns: grid.columns.map((c) => ({ id: c.id, ...(c.hidden ? { hidden: true } : {}), ...(c.width ? { width: c.width } : {}) })),
    collapsed: [],
    sort: (grid.defaultSort ?? []).map((s) => ({ key: s.field, order: s.dir })),
    filterBar: null,
    advancedFilter: null,
    ranges: {},
    density: "normal",
    footer: true,
    wrap: false,
    pageSize: 50,
    frozen: 0,
    views: [],
    activeView: null,
  };
}

/** Keeps the saved order and choices, drops columns that no longer exist, appends new ones. */
function mergeColumns(grid: GridSpec, saved: ColumnState[] | undefined): ColumnState[] {
  const known = new Map(grid.columns.map((c) => [c.id, c]));
  const out: ColumnState[] = [];
  for (const c of saved ?? []) {
    if (known.has(c.id) && !out.some((o) => o.id === c.id)) out.push({ ...c });
  }
  // Columns added to the schema later go right after their schema neighbour.
  grid.columns.forEach((c, i) => {
    if (out.some((o) => o.id === c.id)) return;
    const prev = grid.columns[i - 1];
    const at = prev ? out.findIndex((o) => o.id === prev.id) + 1 : 0;
    out.splice(at, 0, { id: c.id, ...(c.hidden ? { hidden: true } : {}), ...(c.width ? { width: c.width } : {}) });
  });
  return out;
}

function mergeLayout(grid: GridSpec, saved: Partial<GridLayout> | undefined, base: GridLayout): GridLayout {
  const columnIds = new Set(grid.columns.map((c) => c.id));
  const groupIds = new Set((grid.groups ?? []).map((g) => g.id));
  const rangeColumns = new Set(grid.columns.filter((c) => c.filter === "range").map((c) => c.id));
  return {
    columns: mergeColumns(grid, saved?.columns ?? base.columns),
    collapsed: (saved?.collapsed ?? base.collapsed).filter((g) => groupIds.has(g)),
    sort: (saved?.sort ?? base.sort).filter((s) => columnIds.has(s.key) || s.key === "created_at"),
    filterBar: saved?.filterBar ?? base.filterBar,
    advancedFilter: saved?.advancedFilter ?? base.advancedFilter,
    ranges: Object.fromEntries(
      Object.entries(saved?.ranges ?? base.ranges).filter(([id, r]) => rangeColumns.has(id) && isSet(r)),
    ),
    density: saved?.density ?? base.density,
    footer: saved?.footer ?? base.footer,
    wrap: saved?.wrap ?? base.wrap,
    pageSize: saved?.pageSize ?? base.pageSize,
    frozen: saved?.frozen ?? base.frozen,
  };
}

export function mergeSettings(grid: GridSpec, saved: Partial<GridSettings> | null | undefined): GridSettings {
  const base = defaultSettings(grid);
  if (!saved || !isValidSettings(saved)) return base;
  return {
    ...mergeLayout(grid, saved, base),
    views: (saved.views ?? []).map((v) => ({ ...v, layout: mergeLayout(grid, v.layout, base) })),
    activeView: saved.activeView ?? null,
  };
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** A range with at least one bound. */
export function isSet(r: Range | undefined): boolean {
  return Boolean(r && (isNum(r.min) || isNum(r.max)));
}

/** Range filters as a filter set for applyFilters (bounds are inclusive). */
export function rangeFilter(ranges: Record<string, Range>): IFilterSet | null {
  const rules: { field: string; filter: "greaterOrEqual" | "lessOrEqual"; type: "number"; value: number }[] = [];
  for (const [field, r] of Object.entries(ranges)) {
    if (isNum(r.min)) rules.push({ field, filter: "greaterOrEqual", type: "number", value: r.min });
    if (isNum(r.max)) rules.push({ field, filter: "lessOrEqual", type: "number", value: r.max });
  }
  return rules.length ? { glue: "and", rules } : null;
}

export function layoutOf(s: GridSettings): GridLayout {
  const { views: _views, activeView: _active, ...layout } = s;
  return structuredClone(layout);
}

// Saved values are validated against $defs/gridSettings of the ui_setting schema.
let validate: ((v: unknown) => boolean) | null = null;
export function isValidSettings(value: unknown): boolean {
  if (!validate) {
    const schema = entitySpec("ui_setting").schema as { $defs: Record<string, unknown> };
    validate = createAjv().compile({ $defs: schema.$defs, $ref: "#/$defs/gridSettings" });
  }
  return validate(value);
}

/** Visible columns in the user's order. */
export function visibleColumns(grid: GridSpec, s: GridLayout) {
  const byId = new Map(grid.columns.map((c) => [c.id, c]));
  return s.columns
    .filter((c) => !c.hidden && byId.has(c.id))
    .map((c) => ({ spec: byId.get(c.id)!, width: c.width ?? byId.get(c.id)!.width }));
}

/** Moves a column before another one (or to the end). */
export function moveColumn(s: GridLayout, id: string, beforeId: string | null): GridLayout {
  const cols = s.columns.filter((c) => c.id !== id);
  const moved = s.columns.find((c) => c.id === id);
  if (!moved) return s;
  const at = beforeId ? cols.findIndex((c) => c.id === beforeId) : -1;
  cols.splice(at < 0 ? cols.length : at, 0, moved);
  return { ...s, columns: cols };
}

export function setColumn(s: GridLayout, id: string, patch: Partial<ColumnState>): GridLayout {
  return { ...s, columns: s.columns.map((c) => (c.id === id ? { ...c, ...patch } : c)) };
}

/** Next sort after a header click; `add` (Ctrl/Cmd+click) keeps the other keys. */
export function nextSort(sort: GridLayout["sort"], key: string, add: boolean): GridLayout["sort"] {
  const current = sort.find((s) => s.key === key);
  const order: "asc" | "desc" = current?.order === "asc" ? "desc" : "asc";
  if (!add) return [{ key, order }];
  return current ? sort.map((s) => (s.key === key ? { key, order } : s)) : [...sort, { key, order }];
}

/** Rows ordered by the saved sort; values compare as numbers, then as Ukrainian text. */
export function sortRows<T extends Record<string, unknown>>(rows: T[], sort: GridLayout["sort"], lang: string): T[] {
  if (!sort.length) return rows;
  const collator = new Intl.Collator(lang, { numeric: true, sensitivity: "base" });
  const empty = (v: unknown) => v === null || v === undefined || v === "";
  const cmp = (a: unknown, b: unknown) =>
    typeof a === "number" && typeof b === "number" ? a - b : collator.compare(String(a), String(b));
  return [...rows].sort((x, y) => {
    for (const s of sort) {
      const a = x[s.key];
      const b = y[s.key];
      // Empty values go last in either direction.
      if (empty(a) || empty(b)) {
        if (empty(a) !== empty(b)) return empty(a) ? 1 : -1;
        continue;
      }
      const d = cmp(a, b);
      if (d) return s.order === "asc" ? d : -d;
    }
    return 0;
  });
}

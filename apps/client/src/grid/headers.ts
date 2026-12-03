// Two-row headers from the grid schema's column groups. Groups follow the
// user's column order: consecutive columns of one group share a header cell
// (hidden ones included: SVAR skips them inside a span), so a reordered
// column simply leaves its group's span.
import type { GridLayout } from "./settings";
import type { GridSpec } from "./model";

export interface HeaderCellSpec {
  text: string;
  colspan?: number;
  rowspan?: number;
  collapsible?: boolean;
  collapsed?: boolean;
}

export type HeaderSpec = string | HeaderCellSpec | (string | HeaderCellSpec)[];

export interface GroupRun {
  group: string;
  /** Column that carries the group cell (first column of the run). */
  first: string;
  columns: string[];
}

export function groupRuns(grid: GridSpec, layout: GridLayout): GroupRun[] {
  const groupOf = new Map<string, string>();
  for (const g of grid.groups ?? []) for (const c of g.columns) groupOf.set(c, g.id);
  const runs: GroupRun[] = [];
  // A span must not cross the frozen boundary either.
  let visibleBefore = 0;
  layout.columns.forEach((col, i) => {
    // Frozen columns get a plain two-row header: sticky spans render badly.
    const frozen = !col.hidden && visibleBefore < layout.frozen;
    const group = frozen ? undefined : groupOf.get(col.id);
    const last = runs.at(-1);
    const atBoundary = !col.hidden && layout.frozen > 0 && visibleBefore === layout.frozen;
    if (!col.hidden) visibleBefore++;
    if (group && !atBoundary && last?.group === group && last.columns.at(-1) === layout.columns[i - 1]?.id) {
      last.columns.push(col.id);
    } else if (group) {
      runs.push({ group, first: col.id, columns: [col.id] });
    }
  });
  return runs;
}

/**
 * Header for each column. Without groups in the schema it is a single row.
 * label(id) gives a column label, groupLabel(id) a group label.
 */
export function buildHeaders(
  grid: GridSpec,
  layout: GridLayout,
  label: (columnId: string) => string,
  groupLabel: (groupId: string) => string,
): Map<string, HeaderSpec> {
  const out = new Map<string, HeaderSpec>();
  if (!grid.groups?.length) {
    for (const c of layout.columns) out.set(c.id, label(c.id));
    return out;
  }
  const runs = groupRuns(grid, layout);
  const runOf = new Map<string, GroupRun>();
  for (const r of runs) for (const c of r.columns) runOf.set(c, r);
  const collapsible = new Map((grid.groups ?? []).map((g) => [g.id, g.collapsible ?? false]));

  for (const c of layout.columns) {
    const run = runOf.get(c.id);
    if (!run) {
      out.set(c.id, [{ text: label(c.id), rowspan: 2 }]);
    } else if (run.first === c.id) {
      // SVAR sizes a cell with an explicit colspan of 1 by its text, not its column.
      const cell: HeaderCellSpec = { text: groupLabel(run.group), ...(run.columns.length > 1 ? { colspan: run.columns.length } : {}) };
      const shown = run.columns.filter((id) => !layout.columns.find((c) => c.id === id)?.hidden).length;
      if (collapsible.get(run.group) && shown > 1) {
        cell.collapsible = true;
        cell.collapsed = layout.collapsed.includes(run.group);
      }
      out.set(c.id, [cell, { text: label(c.id) }]);
    } else {
      out.set(c.id, ["", { text: label(c.id) }]);
    }
  }
  return out;
}

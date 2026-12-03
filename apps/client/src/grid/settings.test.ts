import { describe, expect, it } from "vitest";

import gridJson from "@schemas/ui/parcel.grid.json";
import { buildHeaders, groupRuns } from "./headers";
import type { GridSpec } from "./model";
import { defaultSettings, isValidSettings, mergeSettings, moveColumn, setColumn, visibleColumns } from "./settings";

const grid = gridJson as GridSpec;

describe("grid settings", () => {
  it("defaults follow the grid schema and are valid against ui_setting $defs", () => {
    const s = defaultSettings(grid);
    expect(s.columns.map((c) => c.id)).toEqual(grid.columns.map((c) => c.id));
    expect(s.columns.find((c) => c.id === "land_category_id")?.hidden).toBe(true);
    expect(isValidSettings(s)).toBe(true);
  });

  it("merging keeps the user's order and choices, drops removed columns, inserts new ones by their schema neighbour", () => {
    const saved = {
      ...defaultSettings(grid),
      columns: [{ id: "price_total", width: 222 }, { id: "gone_column" }, { id: "raion", hidden: true }],
      collapsed: ["price", "no_such_group"],
    };
    const merged = mergeSettings(grid, saved);
    const ids = merged.columns.map((c) => c.id);
    expect(merged.columns.find((c) => c.id === "price_total")).toEqual({ id: "price_total", width: 222 });
    expect(merged.columns.find((c) => c.id === "raion")).toEqual({ id: "raion", hidden: true });
    expect(ids.indexOf("price_total")).toBeLessThan(ids.indexOf("raion"));
    expect(ids).not.toContain("gone_column");
    expect(merged.columns).toHaveLength(grid.columns.length);
    expect(merged.collapsed).toEqual(["price"]);
  });

  it("puts a column added to the schema next to its neighbour, not at the end", () => {
    const old = defaultSettings(grid).columns.filter((c) => c.id !== "purpose_section");
    const ids = mergeSettings(grid, { ...defaultSettings(grid), columns: old }).columns.map((c) => c.id);
    expect(ids.indexOf("purpose_section")).toBe(ids.indexOf("land_category_id") + 1);
  });

  it("keeps only range filters of range columns, and turns them into rules", async () => {
    const { rangeFilter } = await import("./settings");
    const merged = mergeSettings(grid, {
      ...defaultSettings(grid),
      ranges: { area_ha: { min: 1, max: null }, owner_name: { min: 1 }, price_total: { min: null, max: null } },
    });
    expect(merged.ranges).toEqual({ area_ha: { min: 1, max: null } });
    expect(rangeFilter({ area_ha: { min: 1, max: 5 } })?.rules).toEqual([
      { field: "area_ha", filter: "greaterOrEqual", type: "number", value: 1 },
      { field: "area_ha", filter: "lessOrEqual", type: "number", value: 5 },
    ]);
    expect(rangeFilter({})).toBeNull();
  });

  it("falls back to defaults when the saved value is not valid", () => {
    const merged = mergeSettings(grid, { density: "huge" } as never);
    expect(merged).toEqual(defaultSettings(grid));
  });

  it("moves, hides and resizes columns", () => {
    let s = defaultSettings(grid);
    s = { ...s, ...moveColumn(s, "price_total", "raion") };
    expect(s.columns[0]!.id).toBe("price_total");
    s = { ...s, ...setColumn(s, "raion", { hidden: true, width: 99 }) };
    expect(visibleColumns(grid, s).map((c) => c.spec.id)).not.toContain("raion");
  });
});

describe("group headers", () => {
  const label = (id: string) => `L:${id}`;
  const group = (id: string) => `G:${id}`;

  it("spans consecutive visible columns of a group and marks collapsed groups", () => {
    const s = { ...defaultSettings(grid), collapsed: ["price"] };
    const h = buildHeaders(grid, s, label, group);
    expect(h.get("raion")).toEqual([{ text: "G:location", colspan: 5, collapsible: true, collapsed: false }, { text: "L:raion" }]);
    expect(h.get("hromada")).toEqual(["", { text: "L:hromada" }]);
    expect(h.get("price_per_sotka")).toEqual([{ text: "G:price", colspan: 2, collapsible: true, collapsed: true }, { text: "L:price_per_sotka" }]);
    expect(h.get("map_url")).toEqual([{ text: "L:map_url", rowspan: 2 }]);
  });

  it("splits a group when a column is moved away from it", () => {
    const s = moveColumn(defaultSettings(grid), "area_ha", "map_url");
    const runs = groupRuns(grid, { ...defaultSettings(grid), ...s });
    const location = runs.filter((r) => r.group === "location");
    expect(location.map((r) => r.columns)).toEqual([["raion", "hromada", "settlement", "cadastre_number"], ["area_ha"]]);
  });
});

describe("sorting", () => {
  it("toggles, adds keys, and keeps empty values last", async () => {
    const { nextSort, sortRows } = await import("./settings");
    expect(nextSort([], "a", false)).toEqual([{ key: "a", order: "asc" }]);
    expect(nextSort([{ key: "a", order: "asc" }], "a", false)).toEqual([{ key: "a", order: "desc" }]);
    expect(nextSort([{ key: "a", order: "asc" }], "b", true)).toEqual([{ key: "a", order: "asc" }, { key: "b", order: "asc" }]);
    const rows = [{ n: 10 }, { n: null }, { n: 2 }];
    expect(sortRows(rows, [{ key: "n", order: "desc" }], "uk").map((r) => r.n)).toEqual([10, 2, null]);
  });
});

describe("frozen columns and groups", () => {
  it("keeps frozen columns out of group headers", () => {
    const s = { ...defaultSettings(grid), frozen: 2 };
    const location = groupRuns(grid, s).filter((r) => r.group === "location").map((r) => r.columns);
    expect(location).toEqual([["settlement", "cadastre_number", "area_ha"]]);
    expect(groupRuns(grid, { ...s, frozen: 0 }).find((r) => r.group === "location")?.columns).toHaveLength(5);
  });
});

describe("single-column group", () => {
  it("has no colspan, so SVAR sizes the cell by its column", () => {
    const s = moveColumn(defaultSettings(grid), "price_total", "raion");
    const h = buildHeaders(grid, { ...defaultSettings(grid), ...s }, (id) => id, (g) => g);
    expect(h.get("price_total")).toEqual([{ text: "price" }, { text: "price_total" }]);
  });
});

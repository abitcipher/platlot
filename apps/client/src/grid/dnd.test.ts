import { describe, expect, it } from "vitest";

import gridJson from "@schemas/ui/parcel.grid.json";
import { barValues } from "@/settings/filterbar";
import { cadastresIn, dragPayload, newRowsFrom, PARCEL_MIME, readDrop } from "./dnd";
import type { DisplayRow, GridSpec } from "./model";

const grid = gridJson as GridSpec;
const row = (id: string, cad: string): DisplayRow =>
  ({ id, cadastre_number: cad, settlement: "Бровари", area_ha: 1.5, price_total: 9000, _row: { id, cadastre_number: cad, area_ha: 1.5, _rev: 3, workspace_id: "w" } }) as unknown as DisplayRow;

function dataTransfer(data: Record<string, string>, files: File[] = []) {
  return { types: [...Object.keys(data), ...(files.length ? ["Files"] : [])], getData: (t: string) => data[t] ?? "", files: files as unknown as FileList };
}

describe("drag out", () => {
  it("puts tab-separated text, an HTML table and rows without system columns", () => {
    const p = dragPayload(grid, [row("a", "3221289000:04:005:0054")], (c) => c);
    expect(p.text).toBe("3221289000:04:005:0054\tБровари\t1.5\t9000");
    expect(p.html).toContain("<th>cadastre_number</th>");
    expect(JSON.parse(p.json)).toEqual({ entity: "parcel", rows: [{ id: "a", cadastre_number: "3221289000:04:005:0054", area_ha: 1.5 }] });
  });
});

describe("drop in", () => {
  it("prefers platlot rows, then files, then cadastral numbers in text", () => {
    const json = JSON.stringify({ entity: "parcel", rows: [{ id: "x" }] });
    expect(readDrop(dataTransfer({ [PARCEL_MIME]: json, "text/plain": "1234567890:12:123:1234" })).kind).toBe("rows");
    expect(readDrop(dataTransfer({}, [new File(["{}"], "b.json")])).kind).toBe("files");
    expect(readDrop(dataTransfer({ "text/plain": "ділянки 3222486200:03:002:0045 та 3222486200:03:002:0046, ще раз 3222486200:03:002:0045" }))).toEqual({
      kind: "cadastres",
      numbers: ["3222486200:03:002:0045", "3222486200:03:002:0046"],
    });
    expect(readDrop(dataTransfer({ "text/plain": "hello" })).kind).toBe("nothing");
    expect(cadastresIn("12345678901:12:123:1234")).toEqual([]);
  });

  it("skips rows that already exist by id or cadastre", () => {
    const existing = [{ id: "a", cadastre_number: "1" }, { id: "b", cadastre_number: "2" }] as never;
    expect(newRowsFrom([{ id: "a", cadastre_number: "9" }, { id: "c", cadastre_number: "2" }, { id: "d", cadastre_number: "4" }], existing)).toEqual([{ id: "d", cadastre_number: "4" }]);
  });
});

describe("filter bar values", () => {
  it("reads field values and the quick search back from a filter set", () => {
    const set = {
      glue: "and",
      rules: [
        { glue: "or", rules: [{ field: "owner_name", filter: "contains", value: "Ірп" }, { field: "settlement", filter: "contains", value: "Ірп" }] },
        { field: "raion", filter: "equal", value: "Бучанський район" },
      ],
    };
    expect(barValues(set as never)).toEqual({ all: "Ірп", raion: "Бучанський район" });
    expect(barValues(null)).toEqual({});
    // The search alone: the whole set is the "or" group (it used to be lost on reload).
    const search = { glue: "or", rules: ["owner_name", "cadastre_number"].map((field) => ({ field, type: "text", filter: "contains", value: "Kyiv" })) };
    expect(barValues(search as never)).toEqual({ all: "Kyiv" });
  });
});

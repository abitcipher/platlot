import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { toCsv } from "./csv";
import type { DisplayRow, GridSpec } from "./model";

const t = ((k: string) => k) as unknown as TFunction;

describe("CSV", () => {
  it("puts a column's note after its value", () => {
    const grid: GridSpec = { entity: "parcel", search: [], columns: [{ id: "purpose_change_planned", i18n: "flag", note: "purpose_change_note" }] };
    const row = (flag: string, note: string | null): DisplayRow =>
      ({ id: flag, purpose_change_planned: flag, _row: { purpose_change_note: note } }) as unknown as DisplayRow;
    const lines = toCsv(grid, [row("Так", "ДПТ; на погодженні"), row("Ні", null)], t).slice(1).split("\r\n");
    expect(lines).toEqual(["flag", '"Так — ДПТ; на погодженні"', "Ні"]);
  });
});

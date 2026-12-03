import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { toCsv } from "./csv";
import type { DisplayRow, GridSpec } from "./model";

const t = ((k: string) => k) as unknown as TFunction;

describe("CSV", () => {
  it("puts a column's detail lines after its value", () => {
    const grid: GridSpec = {
      entity: "parcel",
      search: [],
      columns: [{ id: "purpose_change_planned", i18n: "flag", details: ["target_purpose_id", "purpose_change_note"] }],
    };
    const row = (flag: string, details: string[]): DisplayRow =>
      ({ id: flag, purpose_change_planned: flag, "purpose_change_planned:details": details, _row: {} }) as unknown as DisplayRow;
    const lines = toCsv(grid, [row("Так", ["→ 11.02 — Промисловість", "ДПТ; на погодженні"]), row("Ні", [])], t).slice(1).split("\r\n");
    expect(lines).toEqual(["flag", '"Так | → 11.02 — Промисловість | ДПТ; на погодженні"', "Ні"]);
  });
});

// Reads a CSV of parcels: the table export (headers are column labels, in
// any language) or a hand-made file whose headers are field names. Rows become
// import records and go through the same matching as the prototype import.
import type { TFunction } from "i18next";

import { columnLabel, type GridSpec } from "@/grid/model";
import { entitySpec } from "@/lib/manifest";
import { splitPhones, type ImportRecord } from "./prototype";

/** Splits CSV text into rows. Handles a BOM, quotes, "" escapes, CRLF and ; , or tab separators. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const first = src.slice(0, src.search(/\r?\n|$/));
  const sep = [";", ",", "\t"].map((c) => [c, first.split(c).length] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** "1 234,56", "1234.56", "689 925 USD" → number; anything else → undefined. */
export function parseCsvNumber(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const s = text.replace(/[\s  ]/g, "").replace(/[^\d,.-]/g, "").replace(",", ".");
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

const YES = new Set(["так", "yes", "true", "1", "✓", "+", "да"]);

/**
 * Header text → column or field id. Every grid column label in every given
 * language, field labels, and the field names themselves are recognised.
 */
export function headerMap(grid: GridSpec, ts: TFunction[]): Map<string, string> {
  const map = new Map<string, string>();
  const add = (label: string, id: string) => map.set(label.trim().toLowerCase(), id);
  for (const f of entitySpec(grid.entity).fields) {
    add(f.name, f.name);
    for (const t of ts) add(t(`field.${grid.entity}.${f.name}`, { defaultValue: f.name }), f.name);
  }
  for (const c of grid.columns) {
    add(c.id, c.id);
    for (const t of ts) add(columnLabel(t, grid, c), c.id);
  }
  return map;
}

export function csvRecords(rows: string[][], headers: Map<string, string>): { records: ImportRecord[]; unknown: string[] } {
  const [head, ...body] = rows;
  if (!head) return { records: [], unknown: [] };
  const ids = head.map((h) => headers.get(h.trim().toLowerCase()) ?? null);
  const unknown = head.filter((_, i) => !ids[i]);
  const records = body.map((cells) => {
    const get = (id: string) => {
      const i = ids.indexOf(id);
      const v = i >= 0 ? cells[i]?.trim() : undefined;
      return v ? v : undefined;
    };
    // "Так | → 11.02 — … | ДПТ на погодженні": the flag, the new purpose, the note.
    const planned = get("purpose_change_planned") ?? "";
    const [flag = "", ...parts] = planned.split(" | ").map((p) => p.trim());
    const target = parts.find((p) => /^→\s*\d{2}\.\d{2}/.test(p))?.replace(/^→\s*/, "");
    const note = parts.filter((p) => !p.startsWith("→"));
    const phonesText = get("owner_phones") ?? get("owner_phone");
    return {
      raion: get("raion"),
      hromada: get("hromada"),
      settlement: get("settlement") ?? get("settlement_custom"),
      cadastre: get("cadastre_number"),
      area: parseCsvNumber(get("area_ha")),
      ownership: get("ownership_form_id"),
      category: get("land_category_id"),
      purposeCode: get("purpose_id"),
      purposeChangeFlag: YES.has(flag.trim().toLowerCase()),
      purposeChangeNote: note.join(" | ") || get("purpose_change_note"),
      targetPurposeCode: target ?? get("target_purpose_id"),
      owner: get("owner_name"),
      phones: phonesText ? splitPhones(phonesText).phones : [],
      currency: get("currency"),
      priceSotka: parseCsvNumber(get("price_per_sotka")),
      totalPrice: parseCsvNumber(get("price_total")),
      link: get("map_url"),
      description: get("description"),
      comment: get("internal_comment"),
    } satisfies ImportRecord;
  });
  return { records, unknown };
}

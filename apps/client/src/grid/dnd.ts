// Drag and drop for the parcel table.
//  - Rows dragged out carry text/plain (tab-separated, for spreadsheets, mail,
//    messengers), text/html (a small table) and our own JSON type, so another
//    platlot window or the collection panel can take them as rows.
//  - Things dropped onto the table become rows: platlot rows, prototype
//    backup files, or text with cadastral numbers (opens prefilled forms).
import type { StoredRow } from "@/db/repository";
import type { DisplayRow, GridSpec } from "./model";

export const PARCEL_MIME = "application/x-platlot-parcels+json";
export const CADASTRE_RE = /\b\d{10}:\d{2}:\d{3}:\d{4}\b/g;

const SYSTEM = new Set(["workspace_id", "created_at", "updated_at", "deleted_at", "_rev", "_hlc"]);

export interface DragPayload {
  text: string;
  html: string;
  json: string;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

export function dragPayload(grid: GridSpec, rows: DisplayRow[], label: (columnId: string) => string): DragPayload {
  const cols = grid.drag?.text ?? grid.columns.map((c) => c.id);
  const cell = (r: DisplayRow, c: string) => String(r[c] ?? "").replace(/[\t\n\r]+/g, " ");
  const text = rows.map((r) => cols.map((c) => cell(r, c)).join("\t")).join("\n");
  const html =
    `<table><thead><tr>${cols.map((c) => `<th>${escapeHtml(label(c))}</th>`).join("")}</tr></thead><tbody>` +
    rows.map((r) => `<tr>${cols.map((c) => `<td>${escapeHtml(cell(r, c))}</td>`).join("")}</tr>`).join("") +
    `</tbody></table>`;
  const json = JSON.stringify({
    entity: grid.entity,
    rows: rows.map((r) => Object.fromEntries(Object.entries(r._row).filter(([k]) => !SYSTEM.has(k)))),
  });
  return { text, html, json };
}

export function writeDrag(dt: DataTransfer, p: DragPayload): void {
  dt.effectAllowed = "copy";
  dt.setData("text/plain", p.text);
  dt.setData("text/html", p.html);
  dt.setData(PARCEL_MIME, p.json);
}

export type Dropped =
  | { kind: "rows"; entity: string; rows: Record<string, unknown>[] }
  | { kind: "files"; files: File[] }
  | { kind: "cadastres"; numbers: string[] }
  | { kind: "nothing" };

/** Cadastral numbers in free text, in order, without duplicates. */
export function cadastresIn(text: string): string[] {
  return [...new Set(text.match(CADASTRE_RE) ?? [])];
}

export function readDrop(dt: Pick<DataTransfer, "getData" | "files" | "types">): Dropped {
  if (dt.types.includes(PARCEL_MIME)) {
    try {
      const parsed = JSON.parse(dt.getData(PARCEL_MIME)) as { entity: string; rows: Record<string, unknown>[] };
      if (Array.isArray(parsed.rows)) return { kind: "rows", entity: parsed.entity, rows: parsed.rows };
    } catch {
      // fall through to the other formats
    }
  }
  if (dt.files?.length) return { kind: "files", files: [...dt.files] };
  const numbers = cadastresIn(dt.getData("text/plain") || dt.getData("text/uri-list") || "");
  return numbers.length ? { kind: "cadastres", numbers } : { kind: "nothing" };
}

/** True while the drag carries something the table can turn into rows. */
export function acceptsDrop(types: readonly string[]): boolean {
  return types.includes(PARCEL_MIME) || types.includes("Files") || types.includes("text/plain");
}

/** Rows from another platlot window, minus those already here (same id or cadastre). */
export function newRowsFrom(dropped: Record<string, unknown>[], existing: StoredRow[]): Record<string, unknown>[] {
  const ids = new Set(existing.map((r) => r.id));
  const cad = new Set(existing.map((r) => r.cadastre_number));
  return dropped.filter((r) => !ids.has(r.id as string) && !cad.has(r.cadastre_number));
}

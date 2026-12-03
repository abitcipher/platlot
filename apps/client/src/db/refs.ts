// In-memory index of reference data (a few thousand rows at most), built from
// the manifest: lookups by id, children by parent, translated labels.
import type { PGlite } from "@electric-sql/pglite";

import { referenceEntities, entitySpec } from "@/lib/manifest";
import type { I18nText } from "@generated/ts/entities";

export interface RefRow {
  id: string;
  parent_id?: string | null;
  name?: I18nText;
  sort?: number;
  deleted_at?: string | null;
  [key: string]: unknown;
}

export interface RefTable {
  rows: RefRow[];
  byId: Map<string, RefRow>;
  children: Map<string | null, RefRow[]>;
}

export type RefIndex = Map<string, RefTable>;

export async function loadRefs(db: PGlite): Promise<RefIndex> {
  const index: RefIndex = new Map();
  for (const spec of referenceEntities()) {
    const order = spec.order.length ? spec.order.map((o) => `"${o.replace(/^-/, "")}"`).join(", ") : `"id"`;
    const res = await db.query<RefRow>(`SELECT * FROM "${spec.table}" ORDER BY ${order}`);
    const rows = res.rows;
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    const children = new Map<string | null, RefRow[]>();
    if (spec.tree) {
      for (const r of rows) {
        if (r.deleted_at) continue;
        const parent = (r[spec.tree] as string | null) ?? null;
        const list = children.get(parent) ?? [];
        list.push(r);
        children.set(parent, list);
      }
    }
    index.set(spec.name, { rows, byId, children });
  }
  return index;
}

/** Translated text with Ukrainian as the fallback. */
export function tr(text: I18nText | undefined | null, lang: string): string {
  if (!text) return "";
  return text[lang] ?? text.uk ?? "";
}

/** Display label of a reference row in the given language. */
export function refLabel(refs: RefIndex, entity: string, id: unknown, lang: string): string {
  if (id === null || id === undefined) return "";
  const row = refs.get(entity)?.byId.get(String(id));
  if (!row) return String(id);
  const display = entitySpec(entity).display;
  const value = row[display];
  return typeof value === "object" ? tr(value as I18nText, lang) : String(value ?? "");
}

/** The row and its ancestors, nearest first. */
export function ancestors(refs: RefIndex, entity: string, id: string | null | undefined): RefRow[] {
  const table = refs.get(entity);
  const tree = entitySpec(entity).tree;
  const chain: RefRow[] = [];
  let current = id ? table?.byId.get(id) : undefined;
  while (current && chain.length < 16) {
    chain.push(current);
    const parent = tree ? (current[tree] as string | null) : null;
    current = parent ? table?.byId.get(parent) : undefined;
  }
  return chain;
}

/** Follows a dotted reference path such as "admin_unit_id.parent_id". */
export function resolvePath(
  refs: RefIndex,
  entity: string,
  row: Record<string, unknown>,
  path: string,
): { entity: string; id: string } | null {
  const [first, ...rest] = path.split(".");
  const field = entitySpec(entity).fields.find((f) => f.name === first);
  if (!field?.reference) return null;
  let target = field.reference;
  let id = row[first!] as string | null;
  for (const step of rest) {
    if (!id) return null;
    const refRow = refs.get(target)?.byId.get(id);
    const stepField = entitySpec(target).fields.find((f) => f.name === step);
    if (!refRow || !stepField?.reference) return null;
    target = stepField.reference;
    id = refRow[step] as string | null;
  }
  return id ? { entity: target, id } : null;
}

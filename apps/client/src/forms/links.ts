// Declarative linked fields from the UI schema, e.g. on price_per_sotka:
//   "linked": { "with": "price_total", "via": "area_ha", "factor": 100 }
// meaning price_total = price_per_sotka × area_ha × 100 (and the reverse).
import type { UISchemaElement } from "@jsonforms/core";

export interface Link {
  field: string;
  with: string;
  via: string;
  factor: number;
}

type Data = Record<string, unknown>;

export function collectLinks(element: UISchemaElement | undefined): Link[] {
  if (!element) return [];
  const el = element as UISchemaElement & { scope?: string; elements?: UISchemaElement[] };
  const own: Link[] = [];
  const linked = el.options?.linked as Omit<Link, "field"> | undefined;
  if (linked && el.scope) own.push({ field: el.scope.split("/").pop()!, ...linked });
  return own.concat((el.elements ?? []).flatMap(collectLinks));
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const round = (v: number, scale: number) => Math.round(v * 10 ** scale) / 10 ** scale;

/** Recomputes the dependent field of each link after an edit. */
export function applyLinks(prev: Data, next: Data, links: Link[], scaleOf: (field: string) => number): Data {
  let out = next;
  for (const link of links) {
    const via = num(out[link.via]);
    if (!via) continue;
    const changed = (f: string) => prev[f] !== out[f];
    const unit = num(out[link.field]);
    const total = num(out[link.with]);
    if (changed(link.with) && !changed(link.field) && total !== null) {
      out = { ...out, [link.field]: round(total / (via * link.factor), scaleOf(link.field)) };
    } else if ((changed(link.field) || changed(link.via)) && unit !== null) {
      out = { ...out, [link.with]: round(unit * via * link.factor, scaleOf(link.with)) };
    }
  }
  return out;
}

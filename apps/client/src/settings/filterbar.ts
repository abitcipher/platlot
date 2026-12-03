// FilterBar reports an IFilterSet; to restore the bar we need per-field values.
import type { IFilterSet } from "@svar-ui/react-filter";

interface RuleLike {
  field?: string;
  value?: unknown;
  glue?: string;
  rules?: RuleLike[];
}

/** Field values of a FilterBar filter set; a nested "or" group is the quick search ("all"). */
export function barValues(set: IFilterSet | null | undefined): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const r of (set?.rules ?? []) as RuleLike[]) {
    if (r.rules?.length) {
      const v = r.rules.find((x) => x.value !== undefined && x.value !== "")?.value;
      if (typeof v === "string" || typeof v === "number") out.all = v;
    } else if (r.field && (typeof r.value === "string" || typeof r.value === "number") && r.value !== "") {
      out[r.field] = r.value;
    }
  }
  return out;
}

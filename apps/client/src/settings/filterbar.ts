// FilterBar reports an IFilterSet; to restore the bar we need per-field values.
import type { IFilterSet } from "@svar-ui/react-filter";

interface RuleLike {
  field?: string;
  value?: unknown;
  glue?: string;
  rules?: RuleLike[];
}

const searchText = (rules: RuleLike[]) => rules.find((x) => x.value !== undefined && x.value !== "")?.value;

/**
 * Field values of a FilterBar filter set. The quick search ("all") is an "or"
 * group over several fields: nested when other fields are set too, the whole
 * set when it is the only filter.
 */
export function barValues(set: IFilterSet | null | undefined): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  const top = (set?.rules ?? []) as RuleLike[];
  if ((set as RuleLike | null | undefined)?.glue === "or" && top.length && top.every((r) => r.field && !r.rules)) {
    const v = searchText(top);
    if (typeof v === "string" || typeof v === "number") out.all = v;
    return out;
  }
  for (const r of top) {
    if (r.rules?.length) {
      const v = searchText(r.rules);
      if (typeof v === "string" || typeof v === "number") out.all = v;
    } else if (r.field && (typeof r.value === "string" || typeof r.value === "number") && r.value !== "") {
      out[r.field] = r.value;
    }
  }
  return out;
}

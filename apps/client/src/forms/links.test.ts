import { describe, expect, it } from "vitest";

import { applyLinks, collectLinks } from "./links";
import uischema from "@schemas/ui/parcel.form.json";

const links = collectLinks(uischema as never);
const scale = () => 2;

describe("linked price fields", () => {
  it("are read from the parcel UI schema", () => {
    expect(links).toEqual([{ field: "price_per_sotka", with: "price_total", via: "area_ha", factor: 100 }]);
  });

  it("price per sotka → total, total → price per sotka, area → total", () => {
    const base = { area_ha: 1.5067, price_per_sotka: null, price_total: null };
    const a = applyLinks(base, { ...base, price_per_sotka: 1700 }, links, scale);
    expect(a.price_total).toBe(256139);
    const b = applyLinks(a, { ...a, price_total: 300000 }, links, scale);
    expect(b.price_per_sotka).toBe(1991.11);
    const c = applyLinks(b, { ...b, area_ha: 2 }, links, scale);
    expect(c.price_total).toBe(398222);
  });

  it("does nothing without an area", () => {
    const base = { area_ha: null, price_per_sotka: null, price_total: null };
    expect(applyLinks(base, { ...base, price_per_sotka: 10 }, links, scale)).toEqual({ ...base, price_per_sotka: 10 });
  });
});

import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { testDb } from "@/db/__tests__/testdb";
import { ValidationError } from "@/db/validation";
import { ENTITY, includedPhotos, newOffer, offerFromRow, parcelsOf, summarize, type OfferParcel } from "./model";
import { offerHtml } from "./OfferDocument";

// Echoes the key and its values, so tests can check what reaches the text.
const t = ((key: string, opts?: Record<string, unknown>) =>
  opts ? `${key}(${Object.entries(opts).map(([k, v]) => `${k}=${String(v)}`).join(",")})` : key) as unknown as TFunction;

const SHA = (n: number) => String(n).repeat(64).slice(0, 64);

function parcel(id: string, extra: Partial<OfferParcel> = {}): OfferParcel {
  return {
    id,
    cadastre: "3221289000:04:005:0054",
    settlement: "Бровари",
    hromada: "Броварська міська",
    raion: "Броварський район",
    areaHa: 2,
    ownership: "Приватна власність",
    category: "Землі сільськогосподарського призначення",
    purpose: "01.03 — Для ведення особистого селянського господарства",
    targetPurpose: null,
    purposeChangeNote: "",
    owner: "Марія Олексіївна",
    phone: "+380674075525",
    currency: "USD",
    pricePerSotka: 500,
    priceTotal: 100_000,
    mapUrl: "https://kadastrova-karta.com/dilyanka/3221289000:04:005:0054",
    description: "Рівна ділянка біля дороги",
    comment: "Торг",
    photos: [],
    ...extra,
  };
}

describe("new offer", () => {
  it("for one parcel: title with area and settlement, the parcel's description, private fields hidden", () => {
    const o = newOffer([parcel("a")], t, "uk");
    expect(o.title).toBe("offer.default_title_one(area=2,settlement=Бровари)");
    expect(o.description).toBe("Рівна ділянка біля дороги");
    expect(o).toMatchObject({ parcel_ids: ["a"], currency: "USD", show_owner: false, show_phone: false, show_comment: false, show_cadastre: true });
  });

  it("for several parcels: the «масив» title and a generated description", () => {
    const o = newOffer([parcel("a"), parcel("b", { settlement: "Требухів", areaHa: 1.5 })], t, "uk");
    expect(o.title).toBe("offer.default_title_many");
    expect(o.description).toContain("count=2");
    expect(o.description).toContain("Требухів (1,5 unit.ha)");
  });
});

describe("summary", () => {
  it("sums area and prices, averages per sotka by area", () => {
    const s = summarize({ currency: "USD", price_override: null }, [parcel("a"), parcel("b", { areaHa: 3, priceTotal: 120_000 })]);
    expect(s).toMatchObject({ count: 2, areaHa: 5, sotky: 500, price: { value: 220_000, currency: "USD" }, unpriced: 0 });
    expect(s.perSotka?.value).toBe(440);
    expect(s.byPurpose).toEqual([{ label: parcel("a").purpose, areaHa: 5 }]);
  });

  it("uses the package price when set", () => {
    const s = summarize({ currency: "EUR", price_override: 150_000 }, [parcel("a"), parcel("b")]);
    expect(s.price).toEqual({ value: 150_000, currency: "EUR" });
    expect(s.perSotka).toEqual({ value: 375, currency: "EUR" });
  });

  it("gives no single price for mixed currencies or unpriced parcels, but keeps per-currency sums", () => {
    const mixed = summarize({ currency: "USD", price_override: null }, [parcel("a"), parcel("b", { currency: "UAH", priceTotal: 4_000_000 })]);
    expect(mixed.price).toBeNull();
    expect(mixed.sums).toEqual([
      { currency: "USD", value: 100_000 },
      { currency: "UAH", value: 4_000_000 },
    ]);
    const unpriced = summarize({ currency: "USD", price_override: null }, [parcel("a"), parcel("b", { priceTotal: null })]);
    expect(unpriced).toMatchObject({ price: null, unpriced: 1 });
  });

  it("groups the planned change of purpose", () => {
    const s = summarize({ currency: "USD", price_override: null }, [parcel("a", { targetPurpose: "11.02 — Промисловість" }), parcel("b")]);
    expect(s.byTarget).toEqual([{ label: "11.02 — Промисловість", areaHa: 2 }]);
  });
});

describe("photos and parcels", () => {
  it("puts offer photos first, skips duplicates and parcel photos switched off", () => {
    const parcels = [
      parcel("a", { photos: [{ sha256: SHA(1), mime: "image/jpeg", caption: "Схема" }, { sha256: SHA(2), mime: "image/jpeg" }] }),
      parcel("b", { settlement: "Требухів", photos: [{ sha256: SHA(1), mime: "image/jpeg" }] }),
    ];
    const offer = { photos: [{ sha256: SHA(3), mime: "image/jpeg", caption: "План масиву" }], excluded_photos: [SHA(2)] };
    expect(includedPhotos(offer, parcels)).toEqual([
      { sha256: SHA(3), caption: "План масиву", source: "offer" },
      { sha256: SHA(1), caption: "Бровари — Схема", source: "a" },
    ]);
  });

  it("keeps the offer's order and skips parcels deleted since", () => {
    const byId = new Map([parcel("a"), parcel("b")].map((p) => [p.id, p]));
    expect(parcelsOf({ parcel_ids: ["b", "gone", "a"] }, byId).map((p) => p.id)).toEqual(["b", "a"]);
  });
});

describe("document", () => {
  const images = new Map<string, string>();

  it("one parcel: specification table, private fields only when switched on", () => {
    const o = newOffer([parcel("a")], t, "uk");
    const html = offerHtml({ offer: o, parcels: [parcel("a")], images, t, lang: "uk" });
    expect(html).toContain('<table class="spec">');
    expect(html).toContain("3221289000:04:005:0054");
    expect(html).not.toContain("Марія Олексіївна");
    expect(html).not.toContain("Торг");
    const shown = offerHtml({ offer: { ...o, show_owner: true, show_comment: true, show_cadastre: false, show_map_link: false }, parcels: [parcel("a")], images, t, lang: "uk" });
    expect(shown).toContain("Марія Олексіївна");
    expect(shown).toContain("Торг");
    expect(shown).not.toContain("3221289000:04:005:0054");
  });

  it("several parcels: totals, structure by purpose and a card per parcel; summary only hides the cards", () => {
    const parcels = [parcel("a"), parcel("b", { cadastre: "3221289000:04:005:0055" })];
    const o = newOffer(parcels, t, "uk");
    const html = offerHtml({ offer: o, parcels, images, t, lang: "uk" });
    expect(html).toContain("doc.total_many(count=2");
    expect(html).toContain("doc.by_purpose");
    expect(html.match(/class="card"/g)).toHaveLength(2);
    expect(offerHtml({ offer: { ...o, show_parcel_list: false }, parcels, images, t, lang: "uk" })).not.toContain('class="card"');
  });

  it("shows the note on the change of purpose with the target purpose, or alone", () => {
    const withBoth = parcel("a", { targetPurpose: "11.02 — Промисловість", purposeChangeNote: "ДПТ на погодженні" });
    const one = offerHtml({ offer: newOffer([withBoth], t, "uk"), parcels: [withBoth], images, t, lang: "uk" });
    expect(one).toContain("<strong>11.02 — Промисловість</strong>");
    expect(one).toContain("ДПТ на погодженні");
    const noteOnly = parcel("b", { purposeChangeNote: "Можлива зміна під логістику" });
    const many = offerHtml({ offer: newOffer([withBoth, noteOnly], t, "uk"), parcels: [withBoth, noteOnly], images, t, lang: "uk" });
    expect(many).toContain("11.02 — Промисловість — ДПТ на погодженні");
    expect(many).toContain("doc.target_short:</b> Можлива зміна під логістику");
  });

  it("escapes text and inlines only photos that were loaded", () => {
    const p = parcel("a", { photos: [{ sha256: SHA(4), mime: "image/jpeg", caption: "<b>x</b>" }] });
    const o = { ...newOffer([p], t, "uk"), title: "A & <B>" };
    const html = offerHtml({ offer: o, parcels: [p], images: new Map([[SHA(4), "data:image/jpeg;base64,AA=="]]), t, lang: "uk" });
    expect(html).toContain("<title>A &amp; &lt;B&gt;</title>");
    expect(html).toContain('src="data:image/jpeg;base64,AA=="');
    expect(html).not.toContain("<b>x</b>");
  });
});

describe("offer entity", () => {
  it("saves through the repository and reads back with defaults", async () => {
    const { repo } = await testDb();
    const id = "0190f2a0-0000-7000-8000-000000000001";
    const draft = newOffer([parcel(id)], t, "uk");
    const { row } = await repo.save(ENTITY, draft as never);
    const back = offerFromRow((await repo.get(ENTITY, row.id))!);
    expect(back).toMatchObject({ title: draft.title, parcel_ids: [id], show_cadastre: true, photos: [], excluded_photos: [] });
  });

  it("rejects an offer without parcels", async () => {
    const { repo } = await testDb();
    await expect(repo.save(ENTITY, { ...newOffer([], t, "uk"), title: "x" } as never)).rejects.toBeInstanceOf(ValidationError);
  });
});

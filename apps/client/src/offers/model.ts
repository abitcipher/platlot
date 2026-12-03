// Commercial offers (entity "offer"): one parcel or a «масив» of parcels shown
// to a client and printed to PDF. Pure functions: defaults for a new offer,
// totals and the photos that go into the document.
import type { TFunction } from "i18next";

import { refLabel, type RefIndex } from "@/db/refs";
import type { StoredRow } from "@/db/repository";
import type { DisplayRow } from "@/grid/model";
import { formatNumber } from "@/lib/format";

export const ENTITY = "offer";

export interface Photo {
  sha256: string;
  mime: string;
  caption?: string | null;
}

/** The stored offer (schemas/entities/offer.schema.json). */
export interface Offer {
  id?: string;
  title: string;
  parcel_ids: string[];
  contacts?: string | null;
  description?: string | null;
  currency: string;
  price_override?: number | null;
  show_cadastre: boolean;
  show_map_link: boolean;
  show_owner: boolean;
  show_phone: boolean;
  show_comment: boolean;
  show_parcel_list: boolean;
  photos: Photo[];
  excluded_photos: string[];
  updated_at?: string;
}

/** A parcel as the document shows it: labels resolved, numbers kept. */
export interface OfferParcel {
  id: string;
  cadastre: string;
  settlement: string;
  hromada: string;
  raion: string;
  areaHa: number;
  ownership: string;
  category: string;
  purpose: string;
  targetPurpose: string | null;
  /** Free text about the change of purpose (stage, documents), shown with it. */
  purposeChangeNote: string;
  owner: string;
  phone: string;
  currency: string;
  pricePerSotka: number | null;
  priceTotal: number | null;
  mapUrl: string;
  description: string;
  comment: string;
  photos: Photo[];
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function toOfferParcel(r: DisplayRow, refs: RefIndex, lang: string): OfferParcel {
  const row = r._row;
  const target = row.purpose_change_planned && row.target_purpose_id ? String(row.target_purpose_id) : null;
  return {
    id: r.id,
    cadastre: str(row.cadastre_number),
    settlement: str(r.settlement),
    hromada: str(r.hromada),
    raion: str(r.raion),
    areaHa: num(row.area_ha) ?? 0,
    ownership: str(r.ownership_form_id),
    category: str(r.land_category_id),
    purpose: str(r.purpose_id),
    targetPurpose: target ? `${target} — ${refLabel(refs, "land_purpose", target, lang)}` : null,
    purposeChangeNote: str(row.purpose_change_note).trim(),
    owner: str(row.owner_name),
    phone: Array.isArray(row.owner_phones) ? (row.owner_phones as string[]).join(", ") : "",
    currency: str(row.currency) || "USD",
    pricePerSotka: num(row.price_per_sotka),
    priceTotal: num(row.price_total),
    mapUrl: str(row.map_url),
    description: str(row.description),
    comment: str(row.internal_comment),
    photos: Array.isArray(row.photos) ? (row.photos as Photo[]) : [],
  };
}

/** Parcels of an offer in its order; ids of deleted parcels are skipped. */
export function parcelsOf(offer: Pick<Offer, "parcel_ids">, byId: Map<string, OfferParcel>): OfferParcel[] {
  return offer.parcel_ids.map((id) => byId.get(id)).filter((p): p is OfferParcel => Boolean(p));
}

/** A new offer for the given parcels, with v4-compatible defaults. */
export function newOffer(parcels: OfferParcel[], t: TFunction, lang: string): Offer {
  const first = parcels[0];
  const single = parcels.length === 1 && first;
  const ha = (n: number) => formatNumber(n, lang, 4);
  return {
    title: single
      ? t("offer.default_title_one", { area: ha(first.areaHa), settlement: first.settlement })
      : t("offer.default_title_many"),
    parcel_ids: parcels.map((p) => p.id),
    contacts: null,
    description: single
      ? first.description || null
      : t("offer.default_description", {
          count: parcels.length,
          list: parcels.map((p) => `${p.settlement} (${ha(p.areaHa)} ${t("unit.ha")})`).join(", "),
        }),
    currency: parcels.find((p) => p.priceTotal !== null)?.currency ?? "USD",
    price_override: null,
    show_cadastre: true,
    show_map_link: true,
    show_owner: false,
    show_phone: false,
    show_comment: false,
    show_parcel_list: true,
    photos: [],
    excluded_photos: [],
  };
}

/** An offer read from the database, with defaults for anything missing. */
export function offerFromRow(row: StoredRow): Offer {
  const base = newOffer([], ((k: string) => k) as TFunction, "uk");
  return {
    ...base,
    ...(row as unknown as Partial<Offer>),
    parcel_ids: Array.isArray(row.parcel_ids) ? (row.parcel_ids as string[]) : [],
    photos: Array.isArray(row.photos) ? (row.photos as Photo[]) : [],
    excluded_photos: Array.isArray(row.excluded_photos) ? (row.excluded_photos as string[]) : [],
  };
}

export interface Money {
  value: number;
  currency: string;
}

export interface OfferSummary {
  count: number;
  areaHa: number;
  sotky: number;
  /** Sum of parcel prices per currency (parcels without a price are left out). */
  sums: Money[];
  /** The offer price: the package price, or the sum when all parcels share one currency. */
  price: Money | null;
  perSotka: Money | null;
  /** Parcels that have no total price. */
  unpriced: number;
  byPurpose: { label: string; areaHa: number }[];
  byTarget: { label: string; areaHa: number }[];
}

function groupArea(parcels: OfferParcel[], key: (p: OfferParcel) => string | null) {
  const m = new Map<string, number>();
  for (const p of parcels) {
    const k = key(p);
    if (k) m.set(k, (m.get(k) ?? 0) + p.areaHa);
  }
  return [...m].map(([label, areaHa]) => ({ label, areaHa }));
}

export function summarize(offer: Pick<Offer, "price_override" | "currency">, parcels: OfferParcel[]): OfferSummary {
  const areaHa = parcels.reduce((s, p) => s + p.areaHa, 0);
  const sotky = areaHa * 100;
  const byCurrency = new Map<string, number>();
  let unpriced = 0;
  for (const p of parcels) {
    if (p.priceTotal === null) unpriced++;
    else byCurrency.set(p.currency, (byCurrency.get(p.currency) ?? 0) + p.priceTotal);
  }
  const sums = [...byCurrency].map(([currency, value]) => ({ currency, value }));
  const override = typeof offer.price_override === "number" ? { value: offer.price_override, currency: offer.currency } : null;
  const price = override ?? (sums.length === 1 && !unpriced ? sums[0]! : null);
  return {
    count: parcels.length,
    areaHa,
    sotky,
    sums,
    price,
    perSotka: price && sotky > 0 ? { value: price.value / sotky, currency: price.currency } : null,
    unpriced,
    byPurpose: groupArea(parcels, (p) => p.purpose),
    byTarget: groupArea(parcels, (p) => p.targetPurpose),
  };
}

export interface DocPhoto {
  sha256: string;
  caption: string;
  /** "offer" for the offer's own photos, else the parcel id. */
  source: string;
}

/** Every photo that can go into the document, offer photos first. */
export function allPhotos(offer: Pick<Offer, "photos">, parcels: OfferParcel[], single: boolean): DocPhoto[] {
  const out: DocPhoto[] = offer.photos.map((p) => ({ sha256: p.sha256, caption: p.caption ?? "", source: "offer" }));
  const seen = new Set(out.map((p) => p.sha256));
  for (const parcel of parcels) {
    for (const p of parcel.photos) {
      if (seen.has(p.sha256)) continue;
      seen.add(p.sha256);
      const caption = single ? (p.caption ?? "") : [parcel.settlement, p.caption].filter(Boolean).join(" — ");
      out.push({ sha256: p.sha256, caption, source: parcel.id });
    }
  }
  return out;
}

/** Photos printed: all of them except parcel photos switched off for this offer. */
export function includedPhotos(offer: Pick<Offer, "photos" | "excluded_photos">, parcels: OfferParcel[]): DocPhoto[] {
  const off = new Set(offer.excluded_photos);
  return allPhotos(offer, parcels, parcels.length === 1).filter((p) => p.source === "offer" || !off.has(p.sha256));
}

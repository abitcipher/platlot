// Imports a JSON backup made by the HTML prototype ("Резервна копія (.json)")
// into parcels. Names from the prototype's dropdowns are matched against the
// reference data; anything that cannot be matched is reported, not guessed.
import type { BlobStore } from "@/blobs/store";
import type { RefIndex, RefRow } from "@/db/refs";
import type { Repository } from "@/db/repository";
import { ValidationError } from "@/db/validation";

/** One record as the prototype stored it in localStorage. */
export interface PrototypeRecord {
  id?: string;
  createdAt?: number;
  raion?: string;
  hromada?: string;
  settlement?: string;
  cadastre?: string;
  area?: number;
  ownership?: string;
  category?: string;
  purposeSection?: string;
  purposeCode?: string;
  purposeChangeFlag?: boolean;
  targetPurposeCode?: string;
  owner?: string;
  contacts?: string;
  priceSotka?: number;
  totalPrice?: number;
  link?: string;
  description?: string;
  comment?: string;
  photos?: { id?: string; dataUrl?: string; caption?: string }[];
}

/** A record to import: the prototype's fields plus what other formats (CSV) can carry. */
export interface ImportRecord extends PrototypeRecord {
  /** Phone numbers; without them, numbers are taken from `contacts`. */
  phones?: string[];
  purposeChangeNote?: string;
  currency?: string;
}

export interface ImportIssue {
  index: number;
  cadastre: string;
  reason: string;
}

export interface ImportReport {
  imported: number;
  /** Already there: empty fields were filled in from the file (nothing is overwritten). */
  updated?: number;
  /** Already there and nothing to add: left as they are. */
  unchanged?: number;
  skipped: ImportIssue[];
  /** Imported, but with something the user should check. */
  warnings: ImportIssue[];
}

const SETTLEMENT_PREFIX = /^(м\.|с-ще|смт|с\.)\s+/u;
const PHONE = /^\+?[0-9 ()-]{7,20}$/;
const DISAMBIGUATION = /\s*\([^)]*\)$/u;

/** A reference row's name in every language (files may come from an English export). */
const names = (r: RefRow | undefined): string[] => Object.values(r?.name ?? {}).filter((v): v is string => typeof v === "string");
const named = (r: RefRow | undefined, name: string) => names(r).includes(name);

function findChild(refs: RefIndex, parentId: string | null, name: string, strip: RegExp | null) {
  const wanted = strip ? name.replace(strip, "") : name;
  return refs.get("admin_unit")?.children.get(parentId)?.find((r) => named(r, wanted) || named(r, name));
}

/** Maps the prototype's raion → hromada → settlement names to an admin unit. */
export function matchAdminUnit(refs: RefIndex, rec: PrototypeRecord) {
  const top = refs.get("admin_unit")?.rows.find((r) => r.level === "oblast");
  const raion =
    rec.raion === "м. Київ" || rec.raion === "Київ" || rec.raion === "Kyiv"
      ? refs.get("admin_unit")?.rows.find((r) => r.level === "city" && named(r, "Київ"))
      : findChild(refs, top ? top.id : null, rec.raion ?? "", null);
  if (!raion) return { error: `район «${rec.raion ?? ""}» не знайдено` };
  const hromada = findChild(refs, raion.id, rec.hromada ?? "", DISAMBIGUATION);
  if (!hromada) return { error: `громаду «${rec.hromada ?? ""}» не знайдено` };
  const settlementName = (rec.settlement ?? "").trim();
  if (!settlementName) return { error: "не вказано населений пункт" };
  const settlement = findChild(refs, hromada.id, settlementName, SETTLEMENT_PREFIX);
  return settlement
    ? { adminUnitId: settlement.id, custom: null }
    : { adminUnitId: hromada.id, custom: settlementName };
}

/**
 * Phone numbers in a free-text contacts field ("+380… +380…", "067…, 050…").
 * `rest` is whatever is not a number (a name, a note), "" when only numbers.
 */
export function splitPhones(contacts: string): { phones: string[]; rest: string } {
  const phones: string[] = [];
  const rest = contacts.replace(/\+?\d[\d ()-]{5,18}\d/g, (m) => {
    const v = m.trim();
    if (!PHONE.test(v) || phones.length >= 10) return m;
    if (!phones.includes(v)) phones.push(v);
    return " ";
  });
  return { phones, rest: rest.replace(/[\s,;/]+/g, " ").trim() };
}

function byName(refs: RefIndex, entity: string, name: string | undefined) {
  if (!name) return undefined;
  return refs.get(entity)?.rows.find((r) => r.id === name || named(r, name))?.id;
}

/** "01.01 — Для ведення ..." → "01.01" */
function purposeCode(label: string | undefined): string | null {
  return /^(\d{2}\.\d{2})/.exec(label ?? "")?.[1] ?? null;
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  return (await fetch(dataUrl)).blob();
}

export async function importPrototypeBackup(
  records: unknown,
  deps: { repo: Repository; refs: RefIndex; blobs: BlobStore },
): Promise<ImportReport> {
  if (!Array.isArray(records)) throw new Error("Очікувався масив записів (резервна копія прототипу).");
  return importRecords(records as PrototypeRecord[], deps);
}

const CURRENCIES = new Set(["USD", "EUR", "UAH"]);
const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

/** Saves records as parcels; names are matched to reference data, problems are reported per record. */
export async function importRecords(
  records: ImportRecord[],
  deps: { repo: Repository; refs: RefIndex; blobs: BlobStore },
): Promise<ImportReport> {
  const report: ImportReport = { imported: 0, skipped: [], warnings: [] };
  const byCadastre = new Map((await deps.repo.list("parcel")).map((r) => [String(r.cadastre_number), r]));

  for (const [index, rec] of records.entries()) {
    const cadastre = rec.cadastre ?? "";
    const skip = (reason: string) => report.skipped.push({ index, cadastre, reason });

    const unit = matchAdminUnit(deps.refs, rec);
    if ("error" in unit) {
      skip(unit.error!);
      continue;
    }
    const ownership = byName(deps.refs, "ownership_form", rec.ownership);
    const category = byName(deps.refs, "land_category", rec.category);
    const purpose = purposeCode(rec.purposeCode);
    if (!ownership || !category || !purpose) {
      skip(`не знайдено: ${[!ownership && "форма власності", !category && "категорія", !purpose && "вид призначення"].filter(Boolean).join(", ")}`);
      continue;
    }

    const photos = [];
    for (const p of rec.photos ?? []) {
      if (!p.dataUrl) continue;
      const ref = await deps.blobs.add(await dataUrlToBlob(p.dataUrl));
      photos.push({ sha256: ref.sha256, mime: ref.mime, caption: p.caption || null });
    }

    // Numbers go into the phone list; contacts with anything else are also kept in the comment.
    const contacts = (rec.contacts ?? "").trim();
    const split = splitPhones(contacts);
    const phones = rec.phones ?? split.phones;
    const rest = rec.phones ? contacts : split.rest;
    const comment = [rec.comment, rest ? `Контакти: ${contacts}` : ""].filter(Boolean).join("\n");

    const values: Record<string, unknown> = {
        admin_unit_id: unit.adminUnitId,
        settlement_custom: unit.custom,
        cadastre_number: cadastre,
        area_ha: rec.area,
        ownership_form_id: ownership,
        land_category_id: category,
        purpose_id: purpose,
        purpose_change_planned: Boolean(rec.purposeChangeFlag),
        purpose_change_note: rec.purposeChangeNote?.trim() || null,
        target_purpose_id: rec.purposeChangeFlag ? purposeCode(rec.targetPurposeCode) : null,
        owner_name: rec.owner,
        owner_phones: phones,
        currency: rec.currency && CURRENCIES.has(rec.currency) ? rec.currency : "USD",
        price_per_sotka: rec.priceSotka || null,
        price_total: rec.totalPrice || null,
        map_url: rec.link,
        description: rec.description,
        internal_comment: comment || null,
        photos,
        created_at: rec.createdAt ? new Date(rec.createdAt).toISOString() : undefined,
    };

    // A parcel that is already here only gets its empty fields filled in.
    const existing = byCadastre.get(cadastre);
    if (existing) {
      const patch = Object.fromEntries(
        Object.entries(values).filter(([k, v]) => k !== "created_at" && isEmpty(existing[k]) && !isEmpty(v)),
      );
      if (!Object.keys(patch).length) {
        report.unchanged = (report.unchanged ?? 0) + 1;
        continue;
      }
      try {
        const { row } = await deps.repo.save("parcel", { ...existing, ...patch });
        byCadastre.set(cadastre, row);
        report.updated = (report.updated ?? 0) + 1;
        report.warnings.push({ index, cadastre, reason: `вже існує; доповнено: ${Object.keys(patch).join(", ")}` });
      } catch (e) {
        if (!(e instanceof ValidationError)) throw e;
        skip(e.violations.map((v) => `${v.field}: ${v.message}`).join("; "));
      }
      continue;
    }

    try {
      const { row } = await deps.repo.save("parcel", values);
      byCadastre.set(cadastre, row);
      report.imported++;
      if (unit.custom) {
        report.warnings.push({ index, cadastre, reason: `населений пункт «${unit.custom}» додано вручну` });
      }
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      skip(e.violations.map((v) => `${v.field}: ${v.keyword === "unique" ? "вже існує" : v.message}`).join("; "));
    }
  }
  return report;
}

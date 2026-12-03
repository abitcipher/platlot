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

export interface ImportIssue {
  index: number;
  cadastre: string;
  reason: string;
}

export interface ImportReport {
  imported: number;
  skipped: ImportIssue[];
  /** Imported, but with something the user should check. */
  warnings: ImportIssue[];
}

const SETTLEMENT_PREFIX = /^(м\.|с-ще|смт|с\.)\s+/u;
const PHONE = /^\+?[0-9 ()-]{7,20}$/;
const DISAMBIGUATION = /\s*\([^)]*\)$/u;

const uk = (r: RefRow | undefined) => r?.name?.uk ?? "";

function findChild(refs: RefIndex, parentId: string | null, name: string, strip: RegExp | null) {
  const wanted = strip ? name.replace(strip, "") : name;
  return refs.get("admin_unit")?.children.get(parentId)?.find((r) => uk(r) === wanted);
}

/** Maps the prototype's raion → hromada → settlement names to an admin unit. */
export function matchAdminUnit(refs: RefIndex, rec: PrototypeRecord) {
  const top = refs.get("admin_unit")?.rows.find((r) => r.level === "oblast");
  const raion =
    rec.raion === "м. Київ"
      ? refs.get("admin_unit")?.rows.find((r) => r.level === "city" && uk(r) === "Київ")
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

function byUkName(refs: RefIndex, entity: string, name: string | undefined) {
  return refs.get(entity)?.rows.find((r) => uk(r) === name)?.id;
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
  const report: ImportReport = { imported: 0, skipped: [], warnings: [] };

  for (const [index, rec] of (records as PrototypeRecord[]).entries()) {
    const cadastre = rec.cadastre ?? "";
    const skip = (reason: string) => report.skipped.push({ index, cadastre, reason });

    const unit = matchAdminUnit(deps.refs, rec);
    if ("error" in unit) {
      skip(unit.error!);
      continue;
    }
    const ownership = byUkName(deps.refs, "ownership_form", rec.ownership);
    const category = byUkName(deps.refs, "land_category", rec.category);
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

    // Free-text contacts that are not a phone number go into the comment.
    const contacts = (rec.contacts ?? "").trim();
    const phone = PHONE.test(contacts) ? contacts : null;
    const comment = [rec.comment, !phone && contacts ? `Контакти: ${contacts}` : ""].filter(Boolean).join("\n");

    try {
      await deps.repo.save("parcel", {
        admin_unit_id: unit.adminUnitId,
        settlement_custom: unit.custom,
        cadastre_number: cadastre,
        area_ha: rec.area,
        ownership_form_id: ownership,
        land_category_id: category,
        purpose_id: purpose,
        purpose_change_planned: Boolean(rec.purposeChangeFlag),
        target_purpose_id: rec.purposeChangeFlag ? purposeCode(rec.targetPurposeCode) : null,
        owner_name: rec.owner,
        owner_phone: phone,
        currency: "USD",
        price_per_sotka: rec.priceSotka || null,
        price_total: rec.totalPrice || null,
        map_url: rec.link,
        description: rec.description,
        internal_comment: comment || null,
        photos,
        created_at: rec.createdAt ? new Date(rec.createdAt).toISOString() : undefined,
      });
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

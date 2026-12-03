// The printable offer: a standalone HTML page (own styles, photos inlined as
// data URLs) shown in the editor's preview and printed / saved as PDF by the
// system print dialog. One parcel gets a specification table; several parcels
// get the «масив» layout: totals, area by purpose, then a card per parcel.
import type { TFunction } from "i18next";
import { renderToStaticMarkup } from "react-dom/server";

import { formatNumber } from "@/lib/format";
import { includedPhotos, summarize, type Money, type Offer, type OfferParcel } from "./model";

const locales: Record<string, string> = { uk: "uk-UA", en: "en-GB" };

export interface DocumentInput {
  offer: Offer;
  parcels: OfferParcel[];
  /** sha256 → image URL (data: URL, so the page works on its own). */
  images: Map<string, string>;
  t: TFunction;
  lang: string;
  date?: Date;
}

export function offerHtml(input: DocumentInput): string {
  const body = renderToStaticMarkup(<OfferDocument {...input} />);
  const title = escapeHtml(input.offer.title || input.t("offer.untitled"));
  return `<!DOCTYPE html><html lang="${input.lang}"><head><meta charset="utf-8"><title>${title}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function OfferDocument({ offer, parcels, images, t, lang, date = new Date() }: DocumentInput) {
  const s = summarize(offer, parcels);
  const ha = (n: number) => formatNumber(n, lang, 4);
  const sot = (n: number) => formatNumber(n * 100, lang, 2);
  const money = (m: Money | null | undefined) =>
    m ? new Intl.NumberFormat(locales[lang] ?? lang, { style: "currency", currency: m.currency, minimumFractionDigits: 2 }).format(m.value) : "";
  const single = parcels.length === 1 ? parcels[0]! : null;
  const photos = includedPhotos(offer, parcels).filter((p) => images.has(p.sha256));
  const priceText = s.price ? money(s.price) : s.sums.length ? s.sums.map(money).join(" + ") : t("doc.price_on_request");
  const perSotka = single?.pricePerSotka !== null && single?.pricePerSotka !== undefined && !offer.price_override
    ? money({ value: single.pricePerSotka, currency: single.currency })
    : money(s.perSotka);

  return (
    <main>
      <header className="doc-header">
        <div>
          <h1>{offer.title || t("offer.untitled")}</h1>
          {offer.contacts && <div className="contacts">{offer.contacts}</div>}
        </div>
        <div className="meta">
          {t("doc.date")}: {date.toLocaleDateString(locales[lang] ?? lang)}
        </div>
      </header>

      <section className="banner">
        <div>
          <div className="lbl">
            {single
              ? t("doc.total_one")
              : t("doc.total_many", { count: s.count, area: ha(s.areaHa), sotky: sot(s.areaHa) })}
          </div>
          <div className="big">{priceText}</div>
        </div>
        {perSotka && (
          <div className="right">
            <div className="lbl">{single ? t("doc.per_sotka") : t("doc.avg_per_sotka")}</div>
            <div className="sub">
              {perSotka} / {t("doc.sotka")}
            </div>
          </div>
        )}
      </section>

      {single ? (
        <table className="spec">
          <tbody>
            <Spec label={t("doc.location")}>
              <strong>{[single.raion, single.hromada, single.settlement].filter(Boolean).join(", ")}</strong>
            </Spec>
            {offer.show_cadastre && (
              <Spec label={t("field.parcel.cadastre_number")}>
                <span className="mono">{single.cadastre}</span>
              </Spec>
            )}
            <Spec label={t("doc.area")}>
              <strong>
                {ha(single.areaHa)} {t("unit.ha")} ({sot(single.areaHa)} {t("doc.sotky")})
              </strong>
            </Spec>
            <Spec label={t("doc.legal")}>{[single.ownership, single.category].filter(Boolean).join(" • ")}</Spec>
            <Spec label={t("doc.purpose")}>{single.purpose}</Spec>
            {(single.targetPurpose || single.purposeChangeNote) && (
              <Spec label={t("doc.target_purpose")}>
                {single.targetPurpose && <strong>{single.targetPurpose}</strong>}
                {single.purposeChangeNote && <div className="pre">{single.purposeChangeNote}</div>}
              </Spec>
            )}
            {offer.show_owner && single.owner && <Spec label={t("field.parcel.owner_name")}>{single.owner}</Spec>}
            {offer.show_phone && single.phone && <Spec label={t("field.parcel.owner_phones")}>{single.phone}</Spec>}
            {offer.show_map_link && single.mapUrl && (
              <Spec label={t("doc.map")}>
                <a href={single.mapUrl}>{single.mapUrl}</a>
              </Spec>
            )}
          </tbody>
        </table>
      ) : (
        <section className="box">
          <h4>{t("doc.by_purpose")}</h4>
          <ul>
            {s.byPurpose.map((g) => (
              <li key={g.label}>
                {g.label} — <strong>{ha(g.areaHa)} {t("unit.ha")}</strong> ({sot(g.areaHa)} {t("doc.sotky")})
              </li>
            ))}
          </ul>
          {s.byTarget.length > 0 && (
            <>
              <div className="sub-h">{t("doc.by_target")}:</div>
              <ul>
                {s.byTarget.map((g) => (
                  <li key={g.label}>
                    → {g.label} — <strong>{ha(g.areaHa)} {t("unit.ha")}</strong>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {offer.description && (
        <section className="box">
          <h4>{single ? t("doc.description_one") : t("doc.description_many")}</h4>
          <p className="pre">{offer.description}</p>
        </section>
      )}

      {photos.length > 0 && (
        <section className="box">
          <h4>{t("doc.photos")}</h4>
          <div className="photos">
            {photos.map((p) => (
              <figure key={p.sha256}>
                <img src={images.get(p.sha256)} alt={p.caption} />
                {p.caption && <figcaption>{p.caption}</figcaption>}
              </figure>
            ))}
          </div>
        </section>
      )}

      {single && offer.show_comment && single.comment && (
        <section className="box">
          <h4>{t("doc.notes")}</h4>
          <p className="pre">{single.comment}</p>
        </section>
      )}

      {!single && offer.show_parcel_list && (
        <>
          <h3>{t("doc.parcel_list", { count: parcels.length })}</h3>
          {parcels.map((p, i) => (
            <article key={p.id} className="card">
              <div className="card-head">
                <strong>
                  #{i + 1}. {p.settlement} ({[p.hromada, p.raion].filter(Boolean).join(", ")})
                </strong>
                {p.priceTotal !== null && (
                  <span className="price">
                    {money({ value: p.priceTotal, currency: p.currency })}
                    {p.pricePerSotka !== null && ` (${money({ value: p.pricePerSotka, currency: p.currency })}/${t("doc.sot")})`}
                  </span>
                )}
              </div>
              <div>
                <b>{t("doc.area_short")}:</b> {ha(p.areaHa)} {t("unit.ha")} ({sot(p.areaHa)} {t("doc.sot")}) • <b>{t("doc.ownership")}:</b> {p.ownership} •{" "}
                <b>{t("doc.category")}:</b> {p.category}
              </div>
              {offer.show_cadastre && (
                <div>
                  <b>{t("doc.cadastre_short")}:</b> <span className="mono">{p.cadastre}</span>
                </div>
              )}
              <div>
                <b>{t("doc.purpose_short")}:</b> {p.purpose}
              </div>
              {(p.targetPurpose || p.purposeChangeNote) && (
                <div>
                  <b>{t("doc.target_short")}:</b> {[p.targetPurpose, p.purposeChangeNote].filter(Boolean).join(" — ")}
                </div>
              )}
              {offer.show_owner && p.owner && (
                <div>
                  <b>{t("field.parcel.owner_name")}:</b> {p.owner}
                </div>
              )}
              {offer.show_phone && p.phone && (
                <div>
                  <b>{t("field.parcel.owner_phones")}:</b> {p.phone}
                </div>
              )}
              {offer.show_map_link && p.mapUrl && (
                <div>
                  <b>{t("doc.map_short")}:</b> <a href={p.mapUrl}>{p.mapUrl}</a>
                </div>
              )}
              {p.description && <div className="desc pre">{p.description}</div>}
              {offer.show_comment && p.comment && (
                <div className="comment pre">
                  {t("doc.comment")}: {p.comment}
                </div>
              )}
            </article>
          ))}
        </>
      )}
    </main>
  );
}

function Spec(props: { label: string; children: React.ReactNode }) {
  return (
    <tr>
      <th>{props.label}</th>
      <td>{props.children}</td>
    </tr>
  );
}

const CSS = `
@page { size: A4; margin: 14mm 12mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; padding: 28px 32px; color: #1e293b; background: #fff;
  font: 13px/1.5 "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
@media print { body { padding: 0; } }
main { max-width: 820px; margin: 0 auto; }
.doc-header { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px;
  border-bottom: 3px solid #1e4d3b; padding-bottom: 12px; margin-bottom: 18px; }
h1 { margin: 0; font-size: 21px; line-height: 1.25; color: #1e4d3b; }
.contacts { margin-top: 4px; font-weight: 600; color: #2e7d5b; white-space: pre-line; }
.meta { font-size: 12px; color: #64748b; white-space: nowrap; }
.banner { display: flex; justify-content: space-between; align-items: center; gap: 16px;
  background: #f0f7f4; border: 1px solid #cce3d8; border-radius: 8px; padding: 14px 18px; margin-bottom: 16px; break-inside: avoid; }
.banner .lbl { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #4b635a; }
.banner .big { font-size: 25px; font-weight: 700; color: #1e4d3b; font-variant-numeric: tabular-nums; }
.banner .right { text-align: right; }
.banner .sub { font-size: 16px; font-weight: 600; color: #2e7d5b; font-variant-numeric: tabular-nums; }
.spec { width: 100%; border-collapse: collapse; margin-bottom: 16px; break-inside: avoid; }
.spec th, .spec td { border: 1px solid #cbd5e1; padding: 8px 12px; text-align: left; vertical-align: top; }
.spec th { width: 34%; background: #f8fafc; color: #334155; font-weight: 600; }
.box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px 16px; margin-bottom: 14px; break-inside: avoid; }
.box h4 { margin: 0 0 8px; font-size: 14px; color: #1e4d3b; }
.box p { margin: 0; }
.box ul { margin: 4px 0 0 18px; padding: 0; }
.sub-h { margin-top: 8px; font-weight: 600; }
.pre { white-space: pre-line; }
.mono { font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace; }
a { color: #1b6ca8; word-break: break-all; }
.photos { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
.photos figure { margin: 0; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px; break-inside: avoid; }
.photos img { display: block; width: 100%; height: 220px; object-fit: cover; border-radius: 4px; }
.photos figcaption { margin-top: 5px; font-size: 11.5px; color: #475569; text-align: center; }
h3 { margin: 18px 0 10px; font-size: 15px; color: #1e4d3b; }
.card { border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px 14px; margin-bottom: 10px; break-inside: avoid; }
.card > div { margin-bottom: 2px; }
.card-head { display: flex; justify-content: space-between; gap: 12px; color: #1e4d3b;
  border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; margin-bottom: 6px !important; }
.card-head .price { font-weight: 700; white-space: nowrap; font-variant-numeric: tabular-nums; }
.desc { margin-top: 4px; color: #334155; }
.comment { margin-top: 4px; color: #64748b; }
`;

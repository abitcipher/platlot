// Editor of a commercial offer: the form (title, contacts, price, what to
// show, offer photos) and the parcels on the left, a live preview of the
// printed page on the right. The offer can be printed without saving.
import { ArrowDown, ArrowUp, Loader2, Maximize2, Printer, Save, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { useApp } from "@/app/context";
import { EditorPanel } from "@/components/EditorPanel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ValidationError } from "@/db/validation";
import { EntityForm, type FormData } from "@/forms/EntityForm";
import { openGallery } from "@/features/PhotoGallery";
import { Thumb } from "@/forms/renderers";
import { handleExternalLinks } from "@/lib/external-links";
import { formatMoney, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useMedia } from "@/components/menu-section";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { usePrefs } from "@/settings/prefs";
import uischema from "@schemas/ui/offer.form.json";
import { ENTITY, allPhotos, parcelsOf, summarize, type Offer, type OfferParcel } from "./model";
import { offerHtml } from "./OfferDocument";
import { loadImages, printHtml } from "./print";

export function OfferEditor(props: {
  open: boolean;
  /** The offer to edit; without an id it is a new, unsaved one. */
  offer: Offer | null;
  parcels: Map<string, OfferParcel>;
  onClose: () => void;
}) {
  const { repo, blobs, notifyChanged } = useApp();
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [data, setData] = useState<Offer | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Wide screens: form and preview side by side; narrower: as the user chose.
  const wide = useMedia("(width >= 64rem)");
  const { prefs } = usePrefs();
  const layout = wide ? "side" : prefs.offerPreview;
  const [tab, setTab] = useState<"form" | "preview">("form");

  useEffect(() => {
    if (!props.open || !props.offer) return;
    setData(structuredClone(props.offer));
    setShowErrors(false);
    setError(null);
  }, [props.open, props.offer]);

  const parcels = useMemo(() => (data ? parcelsOf(data, props.parcels) : []), [data, props.parcels]);
  const summary = useMemo(() => (data ? summarize(data, parcels) : null), [data, parcels]);
  const photos = useMemo(() => (data ? allPhotos(data, parcels, parcels.length === 1) : []), [data, parcels]);

  // Photos as data URLs for the preview and the printed page; loaded once per editor session.
  const cache = useRef(new Map<string, string>());
  const [imagesVersion, setImagesVersion] = useState(0);
  useEffect(() => {
    if (!props.open) return;
    const missing = photos.map((p) => p.sha256).filter((sha) => !cache.current.has(sha));
    if (!missing.length) return;
    let alive = true;
    void loadImages(blobs, missing, cache.current).then(() => alive && setImagesVersion((v) => v + 1));
    return () => {
      alive = false;
    };
  }, [blobs, photos, props.open]);
  useEffect(() => {
    if (!props.open) cache.current = new Map();
  }, [props.open]);

  // The preview follows edits after a short pause.
  const [html, setHtml] = useState("");
  useEffect(() => {
    if (!data) return;
    const timer = setTimeout(() => setHtml(offerHtml({ offer: data, parcels, images: cache.current, t, lang })), 250);
    return () => clearTimeout(timer);
  }, [data, parcels, imagesVersion, t, lang]);

  if (!data || !summary) return null;
  const update = (patch: Partial<Offer>) => setData((d) => (d ? { ...d, ...patch } : d));
  const moveParcel = (i: number, by: number) => {
    const ids = data.parcel_ids.filter((id) => props.parcels.has(id));
    const [id] = ids.splice(i, 1);
    ids.splice(i + by, 0, id!);
    update({ parcel_ids: ids });
  };

  const save = async () => {
    setSaving(true);
    try {
      const { row } = await repo.save(ENTITY, { ...data, parcel_ids: parcels.map((p) => p.id) } as unknown as FormData);
      setData((d) => (d ? { ...d, id: row.id } : d));
      notifyChanged();
      toast.success(t("offer.saved"));
    } catch (e) {
      if (e instanceof ValidationError) {
        setShowErrors(true);
        setError(t("error.form"));
      } else {
        console.error("saving offer", e);
        setError(t("error.save", { error: e instanceof Error ? e.message : String(e) }));
      }
    } finally {
      setSaving(false);
    }
  };

  const print = async () => {
    setPrinting(true);
    try {
      await loadImages(blobs, photos.map((p) => p.sha256), cache.current);
      await printHtml(offerHtml({ offer: data, parcels, images: cache.current, t, lang }));
    } finally {
      setPrinting(false);
    }
  };

  const ha = (n: number) => formatNumber(n, lang, 4);
  const excluded = new Set(data.excluded_photos);
  const parcelPhotos = photos.filter((p) => p.source !== "offer");

  return (
    <EditorPanel
      open={props.open}
      onClose={props.onClose}
      size="xl"
      tall
      testId="offer-editor"
      bodyClassName="flex flex-col overflow-hidden"
      title={data.id ? t("offer.edit") : parcels.length === 1 ? t("offer.new_one") : t("offer.new_many")}
      description={
        <>
          {t("offer.summary_line", { count: summary.count, area: ha(summary.areaHa) })}
          {summary.price && ` • ${formatMoney(summary.price.value, summary.price.currency, lang)}`}
        </>
      }
      status={error}
      actions={
        <>
          <Button type="button" variant="ghost" onClick={props.onClose}>
            {t("action.close")}
          </Button>
          <Button type="button" variant="outline" onClick={() => void save()} disabled={saving}>
            {saving ? <Loader2 className="animate-spin" /> : <Save />}
            {t("action.save")}
          </Button>
          <Button type="button" onClick={() => void print()} disabled={printing || !parcels.length}>
            {printing ? <Loader2 className="animate-spin" /> : <Printer />}
            {t("offer.print")}
          </Button>
        </>
      }
    >
      {layout === "tabs" && (
        <div className="border-b px-3 py-2">
          <ToggleGroup type="single" variant="outline" size="sm" className="w-full" value={tab} onValueChange={(v) => v && setTab(v as "form" | "preview")} data-testid="offer-tabs">
            <ToggleGroupItem value="form" className="flex-1">
              {t("offer.form_tab")}
            </ToggleGroupItem>
            <ToggleGroupItem value="preview" className="flex-1">
              {t("offer.preview")}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      )}
      <div className={cn("grid min-h-0 flex-1 grid-cols-1", layout === "side" && "grid-cols-[minmax(0,5fr)_minmax(0,6fr)]")}>
        <div className={cn("min-h-0 space-y-6 overflow-y-auto px-4 py-5 sm:px-6", layout === "tabs" && tab === "preview" && "hidden")}>
          <EntityForm
            entity={ENTITY}
            uischema={uischema as never}
            data={data as unknown as FormData}
            showErrors={showErrors}
            onChange={(next) =>
              setData((d) => {
                if (!d) return d;
                // Parcels and photo choices are edited outside the form; keep ours.
                const merged = { ...d, ...(next as unknown as Offer), parcel_ids: d.parcel_ids, excluded_photos: d.excluded_photos };
                // The form reports back every data it receives: keep the same object when nothing changed,
                // or each report would re-render the form and report again.
                return JSON.stringify(merged) === JSON.stringify(d) ? d : merged;
              })
            }
          />

          <section className="space-y-2">
            <h3 className="flex items-center gap-2 text-sm font-medium">
              {t("offer.parcels")} <Badge variant="secondary">{parcels.length}</Badge>
            </h3>
            <ol className="divide-y rounded-md border" data-testid="offer-parcels">
              {parcels.map((p, i) => (
                <li key={p.id} className="flex items-center gap-2 px-2 py-1.5 text-sm">
                  <span className="w-6 text-right text-xs text-muted-foreground tabular-nums">{i + 1}.</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate">
                      {p.settlement} <span className="text-muted-foreground">· {ha(p.areaHa)} {t("unit.ha")}</span>
                    </div>
                    <div className="truncate font-mono text-xs text-muted-foreground">{p.cadastre}</div>
                  </div>
                  <span className="text-right text-xs font-medium tabular-nums">
                    {p.priceTotal !== null ? formatMoney(p.priceTotal, p.currency, lang) : "—"}
                  </span>
                  <div className="flex">
                    <Button size="icon" variant="ghost" className="size-7" disabled={i === 0} aria-label={t("offer.move_up")} onClick={() => moveParcel(i, -1)}>
                      <ArrowUp className="size-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-7"
                      disabled={i === parcels.length - 1}
                      aria-label={t("offer.move_down")}
                      onClick={() => moveParcel(i, 1)}
                    >
                      <ArrowDown className="size-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-7"
                      disabled={parcels.length <= 1}
                      aria-label={t("offer.remove_parcel")}
                      onClick={() => update({ parcel_ids: data.parcel_ids.filter((id) => id !== p.id) })}
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
            {summary.unpriced > 0 && <p className="text-xs text-amber-700 dark:text-amber-400">{t("offer.unpriced", { count: summary.unpriced })}</p>}
            {!summary.price && summary.sums.length > 1 && <p className="text-xs text-muted-foreground">{t("offer.mixed_currency")}</p>}
          </section>

          {parcelPhotos.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-sm font-medium">{t("offer.parcel_photos")}</h3>
              <p className="text-xs text-muted-foreground">{t("offer.parcel_photos_hint")}</p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {parcelPhotos.map((ph) => {
                  const on = !excluded.has(ph.sha256);
                  return (
                    <label key={ph.sha256} className={cn("relative flex cursor-pointer flex-col gap-1.5 rounded-lg border bg-card p-1.5", !on && "opacity-50")}>
                      <Thumb sha256={ph.sha256} alt={ph.caption} />
                      <Button
                        type="button"
                        size="icon"
                        variant="secondary"
                        className="absolute top-2.5 right-2.5 size-7 opacity-90 shadow-sm"
                        aria-label={t("photos.view")}
                        onClick={(e) => {
                          e.preventDefault();
                          openGallery(parcelPhotos, parcelPhotos.indexOf(ph));
                        }}
                      >
                        <Maximize2 />
                      </Button>
                      <span className="flex items-center gap-2 text-xs">
                        <Checkbox
                          checked={on}
                          onCheckedChange={(v) =>
                            update({
                              excluded_photos: v === true ? data.excluded_photos.filter((s) => s !== ph.sha256) : [...data.excluded_photos, ph.sha256],
                            })
                          }
                        />
                        <span className="truncate">{ph.caption || t("offer.photo")}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </section>
          )}
          {layout === "below" && (
            <section className="space-y-2" data-testid="offer-preview-below">
              <PreviewHeader />
              <OfferPreview html={html} fit />
            </section>
          )}
        </div>

        {layout === "side" && (
          <div className="flex min-h-0 flex-col border-l bg-muted/40">
            <PreviewHeader />
            <div className="min-h-0 flex-1 px-4 pb-4">
              <OfferPreview html={html} />
            </div>
          </div>
        )}
        {layout === "tabs" && tab === "preview" && (
          <div className="flex min-h-0 flex-1 flex-col bg-muted/40 p-3">
            <OfferPreview html={html} fit />
          </div>
        )}
      </div>

    </EditorPanel>
  );
}

/** "Попередній перегляд · A4" above a preview. */
function PreviewHeader() {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-between px-4 py-2 text-xs text-muted-foreground">
      <span>{t("offer.preview")}</span>
      <span>A4</span>
    </div>
  );
}

/** A4 width in CSS pixels (210 mm). */
const A4_PX = 794;

/**
 * The offer as it will print. With `fit`, a narrow container shows the page
 * shrunk to its width (as on paper) instead of reflowing the text.
 */
function OfferPreview({ html, fit = false }: { html: string; fit?: boolean }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!fit || !el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);
  const scale = fit && size && size.w < A4_PX ? size.w / A4_PX : 1;
  return (
    // Below the form there is no height to fill: one A4 page tall.
    <div ref={box} className={cn("relative overflow-hidden", fit ? "min-h-0 flex-1" : "h-full")} style={fit ? { minHeight: Math.round(1123 * scale) } : undefined}>
      <iframe
        title={t("offer.preview")}
        srcDoc={html}
        sandbox="allow-same-origin"
        className="rounded-md border bg-white shadow-sm"
        style={
          scale < 1 && size
            ? { width: A4_PX, height: Math.max(size.h, 1123 * scale) / scale, transform: `scale(${scale})`, transformOrigin: "0 0", position: "absolute", inset: 0 }
            : { width: "100%", height: "100%", position: fit ? "absolute" : undefined, inset: 0 }
        }
        data-testid="offer-preview"
        onLoad={(e) => {
          const doc = e.currentTarget.contentDocument;
          if (doc) handleExternalLinks(doc);
        }}
      />
    </div>
  );
}

// Saved offers: open, print, duplicate or delete. Totals are computed from
// the parcels as they are now, so an offer always shows current prices.
import { Copy, FileText, MoreHorizontal, Pencil, Printer, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { useApp } from "@/app/context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatMoney, formatNumber } from "@/lib/format";
import { ENTITY, offerFromRow, parcelsOf, summarize, type Offer, type OfferParcel } from "./model";

export function useOffers(): Offer[] {
  const { repo, revision } = useApp();
  const [offers, setOffers] = useState<Offer[]>([]);
  useEffect(() => {
    void repo.list(ENTITY).then((rows) => setOffers(rows.map(offerFromRow)));
  }, [repo, revision]);
  return offers;
}

export function OffersList(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  offers: Offer[];
  parcels: Map<string, OfferParcel>;
  onOpen: (offer: Offer) => void;
  onPrint: (offer: Offer) => void;
}) {
  const { repo, notifyChanged } = useApp();
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const rows = useMemo(
    () =>
      props.offers.map((o) => {
        const parcels = parcelsOf(o, props.parcels);
        return { offer: o, parcels, summary: summarize(o, parcels) };
      }),
    [props.offers, props.parcels],
  );

  const duplicate = async (o: Offer) => {
    const { id: _id, updated_at: _u, ...rest } = o;
    await repo.save(ENTITY, { ...rest, title: `${o.title} ${t("offer.copy_suffix")}` } as never);
    notifyChanged();
    toast.success(t("offer.duplicated"));
  };
  const [deleting, setDeleting] = useState<Offer | null>(null);
  const remove = async (o: Offer) => {
    if (!o.id) return;
    await repo.remove(ENTITY, o.id);
    setDeleting(null);
    notifyChanged();
    toast(t("offer.deleted"));
  };

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-xl" data-testid="offers-list">
        <SheetHeader className="border-b px-5 py-4">
          <SheetTitle>{t("offer.list_title")}</SheetTitle>
          <SheetDescription>{t("offer.list_hint")}</SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto">
          {!rows.length && (
            <div className="flex flex-col items-center gap-2 p-10 text-center text-sm text-muted-foreground">
              <FileText className="size-8 opacity-50" />
              {t("offer.list_empty")}
            </div>
          )}
          <ul className="divide-y">
            {rows.map(({ offer, parcels, summary }) => (
              <li key={offer.id} className="flex items-start gap-3 px-5 py-3">
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => props.onOpen(offer)}>
                  <div className="truncate font-medium hover:underline">{offer.title}</div>
                  <div className="text-xs text-muted-foreground tabular-nums">
                    {t("offer.summary_line", { count: parcels.length, area: formatNumber(summary.areaHa, lang, 4) })}
                    {summary.price && ` • ${formatMoney(summary.price.value, summary.price.currency, lang)}`}
                    {offer.parcel_ids.length > parcels.length && ` • ${t("offer.missing", { count: offer.parcel_ids.length - parcels.length })}`}
                  </div>
                  {offer.updated_at && (
                    <div className="text-xs text-muted-foreground">
                      {t("offer.updated", { date: new Date(offer.updated_at).toLocaleString(lang === "uk" ? "uk-UA" : "en-GB") })}
                    </div>
                  )}
                </button>
                <Button size="sm" variant="outline" disabled={!parcels.length} onClick={() => props.onPrint(offer)}>
                  <Printer /> PDF
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="icon" variant="ghost" className="size-8" aria-label={t("offer.more")}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => props.onOpen(offer)}>
                      <Pencil /> {t("action.edit")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void duplicate(offer)}>
                      <Copy /> {t("offer.duplicate")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(offer)}>
                      <Trash2 /> {t("action.delete")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            ))}
          </ul>
        </div>
        <Dialog open={Boolean(deleting)} onOpenChange={(o) => !o && setDeleting(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("offer.delete_confirm")}</DialogTitle>
              <DialogDescription>{deleting?.title}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setDeleting(null)}>
                {t("action.cancel")}
              </Button>
              <Button variant="destructive" onClick={() => deleting && void remove(deleting)}>
                {t("action.delete")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </SheetContent>
    </Sheet>
  );
}

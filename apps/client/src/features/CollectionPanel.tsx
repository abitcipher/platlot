// A saved per-user selection of parcels ("collection"): rows are dragged out of
// the table (or added from the row menu) and dropped here. It can narrow the
// table, be copied (e.g. into a message to a client) or exported.
import { ClipboardCopy, Download, FileText, Filter, FolderHeart, Trash2, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PARCEL_MIME, readDrop } from "@/grid/dnd";
import type { DisplayRow } from "@/grid/model";
import { cn } from "@/lib/utils";

export interface Collection {
  ids: string[];
  /** Table shows only collected rows. */
  only: boolean;
}

export const EMPTY_COLLECTION: Collection = { ids: [], only: false };

export function restoreCollection(stored: unknown): Collection {
  const v = stored as Partial<Collection> | null;
  if (!v || !Array.isArray(v.ids)) return EMPTY_COLLECTION;
  return { ids: v.ids.filter((x): x is string => typeof x === "string"), only: v.only === true };
}

export function CollectionPanel(props: {
  collection: Collection;
  rows: DisplayRow[];
  dragging: boolean;
  onChange: (update: (c: Collection) => Collection) => void;
  onCopy: (rows: DisplayRow[]) => void;
  onExport: (rows: DisplayRow[]) => void;
  onOffer: (rows: DisplayRow[]) => void;
}) {
  const { collection, onChange } = props;
  const { t } = useTranslation();
  const [over, setOver] = useState(false);
  const byId = new Map(props.rows.map((r) => [r.id, r]));
  const items = collection.ids.map((id) => byId.get(id)).filter((r): r is DisplayRow => Boolean(r));

  if (!items.length && !props.dragging) return null;

  return (
    <Card
      data-testid="collection"
      className={cn(
        "gap-2 border-dashed p-3 transition-colors",
        props.dragging && "border-primary/60 bg-primary/5",
        over && "border-primary bg-primary/10 ring-2 ring-primary/30",
      )}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(PARCEL_MIME)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const dropped = readDrop(e.dataTransfer);
        if (dropped.kind !== "rows") return;
        const ids = dropped.rows.map((r) => String(r.id)).filter((id) => byId.has(id));
        onChange((c) => ({ ...c, ids: [...new Set([...c.ids, ...ids])] }));
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <FolderHeart className="size-4 text-primary" />
        <span className="text-sm font-medium">{t("collection.title")}</span>
        <Badge variant="secondary">{items.length}</Badge>
        {!items.length && <span className="text-sm text-muted-foreground">{t("collection.drop_here")}</span>}
        <div className="ml-auto flex flex-wrap gap-1">
          {items.length > 0 && (
            <>
              <Button
                size="sm"
                variant={collection.only ? "default" : "ghost"}
                aria-pressed={collection.only}
                onClick={() => onChange((c) => ({ ...c, only: !c.only }))}
              >
                <Filter /> {t("collection.only")}
              </Button>
              <Button size="sm" variant="outline" onClick={() => props.onOffer(items)}>
                <FileText /> {t("offer.from_collection")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => props.onCopy(items)}>
                <ClipboardCopy /> {t("action.copy")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => props.onExport(items)}>
                <Download /> CSV
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onChange(() => ({ ids: [], only: false }))}>
                <Trash2 /> {t("collection.clear")}
              </Button>
            </>
          )}
        </div>
      </div>
      {items.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {items.map((r) => (
            <Badge key={r.id} variant="outline" className="gap-1 py-1 font-normal">
              <span className="font-mono text-xs">{String(r.cadastre_number ?? "")}</span>
              <span className="text-muted-foreground">{String(r.settlement ?? "")}</span>
              <button
                type="button"
                className="rounded-sm opacity-60 hover:opacity-100"
                aria-label={t("collection.remove")}
                onClick={() => onChange((c) => ({ ...c, ids: c.ids.filter((id) => id !== r.id) }))}
              >
                <X className="size-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}
    </Card>
  );
}

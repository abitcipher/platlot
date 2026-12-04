import { FilterBar, FilterBuilder, type TFilterBarField, Willow as FilterWillow, WillowDark as FilterWillowDark, type IApi as FilterApi, type IFilterSet } from "@svar-ui/react-filter";
import { ChevronsDownUp, ChevronsUpDown, Download, FileText, FileUp, Plus, Settings2, SlidersHorizontal, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { useNavigate } from "@tanstack/react-router";

import { useApp } from "@/app/context";
import { AppHeader } from "@/app/shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { StoredRow } from "@/db/repository";
import { CollectionPanel, restoreCollection } from "@/features/CollectionPanel";
import { ParcelEditor } from "@/features/ParcelEditor";
import { AppMenu, OfferItems, TransferItems, type MenuActions, type MenuState } from "@/features/AppMenu";
import { formatOf, ImportReportDialog, useDataTransfer } from "@/features/DataTransfer";
import { StatsBar } from "@/features/StatsBar";
import { PhotoGalleryHost } from "@/features/PhotoGallery";
import { exportCsv } from "@/grid/csv";
import { acceptsDrop, dragPayload, newRowsFrom, readDrop } from "@/grid/dnd";
import { applyFilters, columnLabel, displayRows, distinctOptions, filterFields, type DisplayRow, type GridColumnSpec, type GridSpec } from "@/grid/model";
import { ParcelGrid, type RowMenuAction } from "@/grid/ParcelGrid";
import { RangeFilters } from "@/grid/RangeFilters";
import { layoutOf, mergeSettings, rangeFilter, sortRows, type GridLayout, type GridSettings } from "@/grid/settings";
import { TableSettings } from "@/grid/TableSettings";
import { ViewsMenu } from "@/grid/ViewsMenu";
import { allPhotos, newOffer, parcelsOf, toOfferParcel, type Offer } from "@/offers/model";
import { offerHtml } from "@/offers/OfferDocument";
import { OfferEditor } from "@/offers/OfferEditor";
import { OffersList, useOffers } from "@/offers/OffersList";
import { loadImages, printHtml } from "@/offers/print";
import { useDarkMode } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { barValues } from "@/settings/filterbar";
import { usePrefs } from "@/settings/prefs";
import { usePersistentSetting } from "@/settings/store";
import gridJson from "@schemas/ui/parcel.grid.json";

const grid = gridJson as GridSpec;

/**
 * SVAR FilterBar (2.6) reports an empty filter right after it mounts, whatever
 * values its fields start with (its state starts as {} and a mount effect
 * reports that), which would wipe the saved filter. That start-up report is
 * always the first one, so it is skipped.
 */
function SavedFilterBar({ fields, onChange }: { fields: TFilterBarField[]; onChange: (value: IFilterSet | undefined) => void }) {
  const startup = useRef(true);
  return (
    <FilterBar
      fields={fields}
      onChange={({ value }) => {
        if (startup.current) startup.current = false;
        else onChange(value);
      }}
    />
  );
}

function addRule(set: IFilterSet | null, rule: { field: string; filter: string; value: unknown }): IFilterSet {
  const rules = [...(set?.rules ?? []), rule] as IFilterSet["rules"];
  return { glue: set?.glue ?? "and", rules };
}

async function copyRows(rows: DisplayRow[], label: (id: string) => string) {
  const p = dragPayload(grid, rows, label);
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
    await navigator.clipboard.write([
      new ClipboardItem({ "text/plain": new Blob([p.text], { type: "text/plain" }), "text/html": new Blob([p.html], { type: "text/html" }) }),
    ]);
  } else {
    await navigator.clipboard.writeText(p.text);
  }
}

export default function ParcelsPage() {
  const { db, repo, refs, blobs, revision, notifyChanged } = useApp();
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [dark, toggleDark] = useDarkMode();
  const { prefs, setPrefs } = usePrefs();

  const [stored, setStored] = useState<StoredRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void repo.list(grid.entity).then((rows) => {
      setStored(rows);
      setLoaded(true);
    });
  }, [repo, revision]);

  // Per-user settings, saved in ui_setting and restored on the next start.
  const restoreGrid = useCallback((v: unknown) => mergeSettings(grid, v as Partial<GridSettings> | null), []);
  const [settings, setSettings] = usePersistentSetting<GridSettings>(db, `grid:${grid.entity}`, restoreGrid);
  const [collection, setCollection] = usePersistentSetting(db, `basket:${grid.entity}`, restoreCollection);
  const onLayout = useCallback((fn: (l: GridLayout) => GridLayout) => setSettings((s) => ({ ...s, ...fn(layoutOf(s)) })), [setSettings]);
  // FilterBar takes values only when mounted: re-mount it when filters change from outside.
  const [barKey, setBarKey] = useState(0);
  const remountFilters = useCallback(() => setBarKey((k) => k + 1), []);

  const all = useMemo(() => displayRows(grid, stored, refs, t, lang), [stored, refs, t, lang]);
  const fields = useMemo(
    () => [...filterFields(grid, t), ...grid.search.filter((s) => !grid.columns.some((c) => c.id === s)).map((id) => ({ id, label: id, type: "text" as const }))],
    [t],
  );
  const label = useCallback((id: string) => columnLabel(t, grid, grid.columns.find((c) => c.id === id) ?? { id }), [t]);

  const barFilter = settings?.filterBar ?? null;
  const settingsLoaded = Boolean(settings);
  const advanced = settings?.advancedFilter ?? null;
  const ranges = settings?.ranges;
  const rows = useMemo(() => {
    const collected = collection?.only ? new Set(collection.ids) : null;
    const base = collected ? all.filter((r) => collected.has(r.id)) : all;
    return sortRows(applyFilters(base, fields, [barFilter, advanced, rangeFilter(ranges ?? {})]), settings?.sort ?? [], lang);
  }, [all, fields, barFilter, advanced, ranges, collection, settings?.sort, lang]);

  // Paging returns to the first page when what the table shows changes.
  const pageKey = useMemo(
    () => JSON.stringify([barFilter, advanced, ranges, collection?.only, settings?.sort]),
    [barFilter, advanced, ranges, collection?.only, settings?.sort],
  );
  // Rows selected in the table; ids of rows filtered away since then don't count.
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const selected = useMemo(() => {
    const ids = new Set(selectedIds);
    return rows.filter((r) => ids.has(r.id));
  }, [rows, selectedIds]);

  const barFields = useMemo<TFilterBarField[]>(() => {
    const values = barValues(barFilter);
    return [
      { type: "all" as const, by: grid.search, placeholder: t("action.search"), ...(values.all !== undefined ? { value: values.all } : {}) },
      ...grid.columns
        .filter((c) => c.filter === "ref" || c.filter === "boolean")
        .map((c) => ({
          type: "text",
          id: c.id,
          label: columnLabel(t, grid, c),
          placeholder: columnLabel(t, grid, c),
          options: distinctOptions(all, c.id),
          ...(values[c.id] !== undefined ? { value: values[c.id] } : {}),
        })),
    ];
    // Values are read only on (re)mount, so barFilter is deliberately not a
    // dependency; but the saved settings load after the first render, and the
    // bar must start from them (an empty bar would also overwrite them).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, t, barKey, settingsLoaded]);

  const [editing, setEditing] = useState<{ open: boolean; row: StoredRow | null; draft?: Record<string, unknown>; note?: string }>({ open: false, row: null });
  const [drafts, setDrafts] = useState<string[]>([]);
  const [deleting, setDeleting] = useState<DisplayRow[] | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // The search field leaves room for the table buttons beside it (narrow screens).
  const filterCard = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const card = filterCard.current;
    const actions = card?.querySelector<HTMLElement>(".filter-actions");
    if (!card || !actions) return;
    const ro = new ResizeObserver(() => card.style.setProperty("--filter-actions", `${actions.offsetWidth}px`));
    ro.observe(actions);
    return () => ro.disconnect();
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draggingOut, setDraggingOut] = useState(false);
  const [dropOver, setDropOver] = useState(false);
  const builder = useRef<FilterApi>(null);
  const navigate = useNavigate();
  const { pickFile, importFile, exportJson, exportSql, report, clearReport, busy } = useDataTransfer(grid);

  // Commercial offers (PDF): from a row, the selection, the shortlist or the filtered rows.
  const offerParcels = useMemo(() => new Map(all.map((r) => [r.id, toOfferParcel(r, refs, lang)])), [all, refs, lang]);
  const offers = useOffers();
  const [offerEdit, setOfferEdit] = useState<{ open: boolean; offer: Offer | null }>({ open: false, offer: null });
  const [offersOpen, setOffersOpen] = useState(false);
  const startOffer = useCallback(
    (from: DisplayRow[]) => {
      if (!from.length) return;
      if (from.length > 500) return void toast.error(t("offer.too_many", { count: from.length }));
      const parcels = from.map((r) => offerParcels.get(r.id)).filter((p) => p !== undefined);
      setOfferEdit({ open: true, offer: newOffer(parcels, t, lang) });
    },
    [offerParcels, t, lang],
  );
  const printOffer = async (offer: Offer) => {
    const parcels = parcelsOf(offer, offerParcels);
    const images = await loadImages(blobs, allPhotos(offer, parcels, parcels.length === 1).map((p) => p.sha256), new Map());
    await printHtml(offerHtml({ offer, parcels, images, t, lang }));
  };

  // Dropped cadastral numbers open the form one after another.
  const openDraft = useCallback((queue: string[], index: number) => {
    const number = queue[index];
    if (number === undefined) {
      setDrafts([]);
      setEditing({ open: false, row: null });
      return;
    }
    setDrafts(queue);
    setEditing({ open: true, row: null, draft: { cadastre_number: number }, note: queue.length > 1 ? `${index + 1} / ${queue.length}` : undefined });
  }, []);
  const closeEditor = () => {
    const at = editing.draft ? drafts.indexOf(String(editing.draft.cadastre_number)) : -1;
    if (at >= 0 && at + 1 < drafts.length) openDraft(drafts, at + 1);
    else {
      setDrafts([]);
      setEditing({ open: false, row: null });
    }
  };

  const onEdit = useCallback((r: DisplayRow) => setEditing({ open: true, row: r._row }), []);
  const onDelete = useCallback((r: DisplayRow) => setDeleting([r]), []);
  const onMenu = useCallback(
    (action: RowMenuAction, row: DisplayRow, col: GridColumnSpec | null, selected: DisplayRow[]) => {
      switch (action) {
        case "edit":
          return setEditing({ open: true, row: row._row });
        case "delete":
          return setDeleting(selected);
        case "collect":
          setCollection((c) => ({ ...c, ids: [...new Set([...c.ids, ...selected.map((r) => r.id)])] }));
          return toast(t("collection.added", { count: selected.length }));
        case "copy":
          return void copyRows(selected, label).then(() => toast(t("menu.copied", { count: selected.length })));
        case "offer":
          return startOffer(selected);
        case "filter-only":
        case "filter-exclude":
        case "filter-advanced": {
          if (!col) return;
          const value = row[col.id];
          const rule = { field: col.id, filter: action === "filter-exclude" ? "notEqual" : "equal", value: value ?? "" };
          onLayout((l) => ({ ...l, advancedFilter: addRule(l.advancedFilter, rule) }));
          if (action === "filter-advanced") setAdvancedOpen(true);
          return;
        }
      }
    },
    [label, onLayout, setCollection, startOffer, t],
  );

  const onDropRows = async (e: React.DragEvent) => {
    e.preventDefault();
    setDropOver(false);
    const dropped = readDrop(e.dataTransfer);
    // Rows dragged out of this table and dropped back onto it: nothing to add.
    if (dropped.kind === "rows" && dropped.rows.every((r) => stored.some((s) => s.id === r.id))) return;
    if (dropped.kind === "files") {
      for (const f of dropped.files) {
        if (formatOf(f.name)) await importFile(f);
        else toast.error(t("drop.unsupported", { name: f.name }));
      }
    } else if (dropped.kind === "rows") {
      if (dropped.entity !== grid.entity) return void toast.error(t("drop.unsupported", { name: dropped.entity }));
      const fresh = newRowsFrom(dropped.rows, stored);
      let added = 0;
      const failed: string[] = [];
      for (const r of fresh) {
        try {
          // Photos live in the other device's store; they arrive with sync.
          await repo.save(grid.entity, { ...r, photos: [] });
          added++;
        } catch {
          failed.push(String(r.cadastre_number ?? r.id));
        }
      }
      notifyChanged();
      toast.success(t("drop.rows_added", { added, skipped: dropped.rows.length - added }));
      if (failed.length) toast.error(failed.join(", "));
    } else if (dropped.kind === "cadastres") {
      const existing = new Set(stored.map((r) => r.cadastre_number));
      const fresh = dropped.numbers.filter((n) => !existing.has(n));
      if (!fresh.length) return void toast(t("drop.all_exist"));
      openDraft(fresh, 0);
    } else {
      toast(t("drop.nothing"));
    }
  };

  const menu: MenuActions = {
    add: () => setEditing({ open: true, row: null }),
    offerFromFiltered: () => startOffer(rows),
    offerFromSelected: () => startOffer(selected),
    offerFromCollection: () => startOffer(all.filter((r) => collection?.ids.includes(r.id))),
    openOffers: () => setOffersOpen(true),
    importFile: pickFile,
    exportData: (f) => (f === "csv" ? exportCsv(grid, rows, t) : f === "json" ? void exportJson() : void exportSql()),
    tableSettings: () => setSettingsOpen(true),
    uiSettings: () => void navigate({ to: "/settings/$section", params: { section: "interface" } }),
    sync: () => void navigate({ to: "/settings/$section", params: { section: "sync" } }),
    toggleDark,
  };
  const menuState: MenuState = {
    filtered: rows.length,
    selected: selected.length,
    collected: collection?.ids.length ?? 0,
    offers: offers.length,
    hasRows: stored.length > 0,
    dark,
    busy,
  };

  // Filters set in the dropdowns and ranges, hidden while the panel is folded.
  const hiddenFilters = Object.keys(barValues(barFilter)).filter((k) => k !== "all").length + Object.keys(ranges ?? {}).length;
  const filtered = Boolean(barFilter?.rules?.length || advanced?.rules?.length || Object.keys(ranges ?? {}).length);
  const FilterTheme = dark ? FilterWillowDark : FilterWillow;
  if (!settings || !collection) return null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AppHeader
        menu={<AppMenu a={menu} s={menuState} />}
        actions={
          <>
            {prefs.toolbar === "full" && (
              <>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="secondary" data-testid="offers-menu" className="max-sm:px-2.5" title={t("offer.menu")} aria-label={t("offer.menu")}>
                      <FileText /> <span className="hidden sm:inline">{t("offer.menu")}</span>
                      {offers.length > 0 && <Badge variant="outline" className="ml-0.5 px-1.5">{offers.length}</Badge>}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <OfferItems a={menu} s={menuState} />
                  </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="secondary" disabled={busy} data-testid="import-menu" className="max-2xl:px-2.5" title={t("action.import")} aria-label={t("action.import")}>
                      <FileUp /> <span className="hidden 2xl:inline">{t("action.import")}</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-72">
                    <TransferItems kind="import" a={menu} s={menuState} />
                  </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="secondary" disabled={busy} data-testid="export-menu" className="max-2xl:px-2.5" title={t("action.export")} aria-label={t("action.export")}>
                      <Download /> <span className="hidden 2xl:inline">{t("action.export")}</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-72">
                    <TransferItems kind="export" a={menu} s={menuState} />
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
            <Button
              className="bg-warning text-black hover:bg-warning/90 max-sm:px-2.5"
              title={t("action.add")}
              aria-label={t("action.add")}
              onClick={() => setEditing({ open: true, row: null })}
            >
              <Plus /> <span className="hidden sm:inline">{t("action.add")}</span>
            </Button>
          </>
        }
      />

      <main className="mx-auto flex w-full max-w-[1800px] min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-6">
        <StatsBar rows={rows} mode={prefs.stats} open={prefs.statsOpen} onOpenChange={(open) => setPrefs({ statsOpen: open })} />

        <Card className="filter-card relative gap-3 p-3" ref={filterCard} data-folded={prefs.filtersOpen ? undefined : ""}>
          <div className="flex flex-wrap items-start gap-2">
            <div className="min-w-0 flex-1">
              <FilterTheme fonts={false}>
                <SavedFilterBar
                  key={barKey}
                  fields={barFields}
                  onChange={(value) => onLayout((l) => ({ ...l, filterBar: value?.rules?.length ? value : null }))}
                />
              </FilterTheme>
              <div className={cn("mt-2", !prefs.filtersOpen && "hidden")}>
                <RangeFilters grid={grid} rows={all} ranges={settings.ranges} mode={prefs.ranges} onChange={(r) => onLayout((l) => ({ ...l, ranges: r }))} />
              </div>
            </div>
            {/* Narrow screens: in the card's corner, beside the search field (see .filter-card in index.css). */}
            <div className="filter-actions flex gap-2 max-lg:absolute max-lg:top-3 max-lg:right-3 lg:flex-wrap">
              <ViewsMenu
                grid={grid}
                settings={settings}
                onSettings={setSettings}
                onApplied={remountFilters}
                badge={advanced?.rules?.length ? <Badge variant="secondary" className="ml-0.5 px-1.5" title={t("filter.advanced")}>{advanced.rules.length}</Badge> : null}
                before={
                  <DropdownMenuItem onSelect={() => setAdvancedOpen(true)}>
                    <SlidersHorizontal /> {t("filter.advanced")}
                    {advanced?.rules?.length ? <Badge variant="secondary" className="ml-auto px-1.5">{advanced.rules.length}</Badge> : null}
                  </DropdownMenuItem>
                }
                after={
                  <DropdownMenuItem onSelect={() => setSettingsOpen(true)}>
                    <Settings2 /> {t("table.settings")}
                  </DropdownMenuItem>
                }
              />
              <Button
                variant="outline"
                size="sm"
                className="relative"
                onClick={() => setPrefs({ filtersOpen: !prefs.filtersOpen })}
                title={t(prefs.filtersOpen ? "filter.fold" : "filter.unfold")}
                aria-label={t(prefs.filtersOpen ? "filter.fold" : "filter.unfold")}
                aria-expanded={prefs.filtersOpen}
                data-testid="filters-fold"
              >
                {prefs.filtersOpen ? <ChevronsDownUp /> : <ChevronsUpDown />}
                {/* Folded with filters on: how many are hidden. */}
                {!prefs.filtersOpen && hiddenFilters > 0 && (
                  <Badge className="absolute -top-2 -right-2 h-4 min-w-4 px-1 text-[10px]" data-testid="hidden-filters">
                    {hiddenFilters}
                  </Badge>
                )}
              </Button>
              {filtered && (
                <Button
                  variant="ghost"
                  size="sm"
                  title={t("action.clear_filters")}
                  aria-label={t("action.clear_filters")}
                  onClick={() => {
                    onLayout((l) => ({ ...l, filterBar: null, advancedFilter: null, ranges: {} }));
                    remountFilters();
                  }}
                >
                  <X /> <span className="hidden sm:inline">{t("action.clear_filters")}</span>
                </Button>
              )}
            </div>
          </div>
        </Card>

        <CollectionPanel
          collection={collection}
          rows={all}
          dragging={draggingOut}
          onChange={setCollection}
          onCopy={(items) => void copyRows(items, label).then(() => toast(t("menu.copied", { count: items.length })))}
          onExport={(items) => exportCsv(grid, items, t)}
          onOffer={startOffer}
        />

        <Card
          className={cn("relative min-h-[420px] flex-1 overflow-hidden p-0", dropOver && "ring-2 ring-primary")}
          onDragOver={(e) => {
            if (draggingOut || !acceptsDrop(e.dataTransfer.types)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            setDropOver(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropOver(false);
          }}
          onDrop={(e) => void onDropRows(e)}
        >
          {dropOver && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-primary/10 backdrop-blur-[1px]">
              <div className="rounded-lg border border-primary bg-card px-5 py-3 text-center shadow-lg">
                <p className="font-medium">{t("drop.title")}</p>
                <p className="text-sm text-muted-foreground">{t("drop.hint")}</p>
              </div>
            </div>
          )}
          {loaded && !stored.length ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-10 text-center">
              <p className="text-lg font-medium">{t("parcel.empty")}</p>
              <p className="max-w-md text-sm text-muted-foreground">{t("parcel.empty_hint")}</p>
              <div className="flex gap-2">
                <Button onClick={() => setEditing({ open: true, row: null })}>
                  <Plus /> {t("action.add")}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" disabled={busy}>
                      <FileUp /> {t("action.import")}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="w-72">
                    <TransferItems kind="import" a={menu} s={menuState} />
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <p className="text-xs text-muted-foreground">{t("drop.empty_hint")}</p>
            </div>
          ) : (
            <ParcelGrid
              grid={grid}
              rows={rows}
              layout={settings}
              onLayout={onLayout}
              dark={dark}
              onEdit={onEdit}
              onDelete={onDelete}
              onOffer={(r) => startOffer([r])}
              onMenu={onMenu}
              onDragStart={() => setDraggingOut(true)}
              onDragEnd={() => setDraggingOut(false)}
              onSelectionChange={(r) => setSelectedIds(r.map((x) => x.id))}
              pageKey={pageKey}
            />
          )}
        </Card>
      </main>

      <ParcelEditor open={editing.open} row={editing.row} draft={editing.draft} note={editing.note} onClose={closeEditor} />

      <OfferEditor
        open={offerEdit.open}
        offer={offerEdit.offer}
        parcels={offerParcels}
        onClose={() => setOfferEdit((e) => ({ ...e, open: false }))}
      />
      <OffersList
        open={offersOpen}
        onOpenChange={setOffersOpen}
        offers={offers}
        parcels={offerParcels}
        onOpen={(offer) => {
          setOffersOpen(false);
          setOfferEdit({ open: true, offer });
        }}
        onPrint={(offer) => void printOffer(offer)}
      />

      <PhotoGalleryHost />
      <TableSettings open={settingsOpen} onOpenChange={setSettingsOpen} grid={grid} layout={settings} onLayout={onLayout} />

      <Dialog open={advancedOpen} onOpenChange={setAdvancedOpen}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t("filter.advanced")}</DialogTitle>
            <DialogDescription>{t("filter.advanced_hint")}</DialogDescription>
          </DialogHeader>
          <FilterTheme fonts={false}>
            <div className="max-h-[60vh] min-h-48 overflow-auto">
              <FilterBuilder
                ref={builder}
                value={advanced ?? undefined}
                fields={fields.filter((f) => grid.columns.some((c) => c.id === f.id))}
                options={(id: string) => distinctOptions(all, id).map((o) => o.label)}
              />
            </div>
          </FilterTheme>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                onLayout((l) => ({ ...l, advancedFilter: null }));
                setAdvancedOpen(false);
              }}
            >
              {t("action.clear_filters")}
            </Button>
            <Button
              onClick={() => {
                const value = builder.current?.getValue();
                onLayout((l) => ({ ...l, advancedFilter: value?.rules?.length ? value : null }));
                setAdvancedOpen(false);
              }}
            >
              {t("filter.apply")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(deleting)} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {deleting?.length === 1
                ? t("parcel.delete_confirm", { cadastre: deleting[0]?.cadastre_number ?? "" })
                : t("parcel.delete_many", { count: deleting?.length ?? 0 })}
            </DialogTitle>
            <DialogDescription>{deleting?.map((r) => String(r.owner_name ?? "")).filter(Boolean).join(", ")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              {t("action.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={async () => {
                if (!deleting) return;
                for (const r of deleting) await repo.remove(grid.entity, r.id);
                setCollection((c) => ({ ...c, ids: c.ids.filter((id) => !deleting.some((r) => r.id === id)) }));
                setDeleting(null);
                notifyChanged();
                toast(t("parcel.deleted"));
              }}
            >
              {t("action.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ImportReportDialog report={report} onClose={clearReport} />
    </div>
  );
}

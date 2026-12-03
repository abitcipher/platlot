import { FilterBar, FilterBuilder, type TFilterBarField, Willow as FilterWillow, WillowDark as FilterWillowDark, type IApi as FilterApi, type IFilterSet } from "@svar-ui/react-filter";
import { CloudOff, Download, FileUp, Languages, Moon, Plus, SlidersHorizontal, Sun, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { useApp } from "@/app/context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { StoredRow } from "@/db/repository";
import { ParcelEditor } from "@/features/ParcelEditor";
import { ImportReportDialog, useImportPrototype } from "@/features/ImportPrototype";
import { StatsBar } from "@/features/StatsBar";
import { exportCsv } from "@/grid/csv";
import { applyFilters, columnLabel, displayRows, distinctOptions, filterFields, type DisplayRow, type GridSpec } from "@/grid/model";
import { ParcelGrid } from "@/grid/ParcelGrid";
import { LANGUAGES } from "@/lib/i18n";
import gridJson from "@schemas/ui/parcel.grid.json";

const grid = gridJson as GridSpec;

function useDarkMode(): [boolean, () => void] {
  const [dark, setDark] = useState(() => localStorage.getItem("platlot.theme") === "dark");
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("platlot.theme", dark ? "dark" : "light");
  }, [dark]);
  return [dark, () => setDark((d) => !d)];
}

export default function App() {
  const { repo, refs, revision, pending, notifyChanged } = useApp();
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [dark, toggleDark] = useDarkMode();

  const [stored, setStored] = useState<StoredRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void repo.list(grid.entity).then((rows) => {
      setStored(rows);
      setLoaded(true);
    });
  }, [repo, revision]);

  const all = useMemo(() => displayRows(grid, stored, refs, t, lang), [stored, refs, t, lang]);
  const fields = useMemo(
    () => [...filterFields(grid, t), ...grid.search.filter((s) => !grid.columns.some((c) => c.id === s)).map((id) => ({ id, label: id, type: "text" as const }))],
    [t],
  );
  const [barFilter, setBarFilter] = useState<IFilterSet | null>(null);
  const [advanced, setAdvanced] = useState<IFilterSet | null>(null);
  const [barKey, setBarKey] = useState(0);
  const rows = useMemo(() => applyFilters(all, fields, [barFilter, advanced]), [all, fields, barFilter, advanced]);

  const barFields = useMemo<TFilterBarField[]>(
    () => [
      { type: "all" as const, by: grid.search, placeholder: t("action.search") },
      ...grid.columns
        .filter((c) => c.filter === "ref" || c.filter === "boolean")
        .map((c) => ({ type: "text", id: c.id, label: columnLabel(t, grid, c), placeholder: columnLabel(t, grid, c), options: distinctOptions(all, c.id) })),
    ],
    [all, t],
  );

  const [editing, setEditing] = useState<{ open: boolean; row: StoredRow | null }>({ open: false, row: null });
  const [deleting, setDeleting] = useState<DisplayRow | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const builder = useRef<FilterApi>(null);
  const { pickFile, report, clearReport, busy } = useImportPrototype();

  const onEdit = useCallback((r: DisplayRow) => setEditing({ open: true, row: r._row }), []);
  const onDelete = useCallback((r: DisplayRow) => setDeleting(r), []);
  const filtered = Boolean(barFilter?.rules?.length || advanced?.rules?.length);
  const FilterTheme = dark ? FilterWillowDark : FilterWillow;

  return (
    <div className="flex h-full flex-col">
      <header className="bg-header text-header-foreground shadow-sm">
        <div className="mx-auto flex max-w-[1800px] flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
          <div className="mr-auto min-w-0">
            <h1 className="truncate text-lg font-semibold tracking-tight">{t("app.title")}</h1>
            <p className="truncate text-xs text-header-foreground/70">{t("app.subtitle")}</p>
          </div>

          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant="outline" className="gap-1.5 border-header-foreground/25 bg-header-foreground/10 py-1 text-header-foreground">
                <CloudOff className="size-3.5" />
                {pending ? t("sync.pending", { count: pending }) : t("sync.all_saved")}
              </Badge>
            </TooltipTrigger>
            <TooltipContent>{t("sync.local_only")}</TooltipContent>
          </Tooltip>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="text-header-foreground hover:bg-header-foreground/10 hover:text-header-foreground" aria-label="Language">
                <Languages />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup value={lang} onValueChange={(v) => void i18n.changeLanguage(v)}>
                {LANGUAGES.map((l) => (
                  <DropdownMenuRadioItem key={l.code} value={l.code}>
                    {l.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="ghost"
            size="icon"
            className="text-header-foreground hover:bg-header-foreground/10 hover:text-header-foreground"
            aria-label={t("theme.toggle")}
            onClick={toggleDark}
          >
            {dark ? <Sun /> : <Moon />}
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary" disabled={busy}>
                <FileUp /> {t("action.import")}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={pickFile}>{t("action.import_prototype")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="secondary" onClick={() => exportCsv(grid, rows, t)} disabled={!rows.length}>
            <Download /> {t("action.export_csv")}
          </Button>
          <Button className="bg-warning text-black hover:bg-warning/90" onClick={() => setEditing({ open: true, row: null })}>
            <Plus /> {t("action.add")}
          </Button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[1800px] min-h-0 flex-1 flex-col gap-4 px-4 py-4 sm:px-6">
        <StatsBar rows={rows} />

        <Card className="gap-3 p-3">
          <div className="flex flex-wrap items-start gap-2">
            <div className="min-w-0 flex-1">
              <FilterTheme>
                <FilterBar key={barKey} fields={barFields} onChange={({ value }) => setBarFilter(value)} />
              </FilterTheme>
            </div>
            <Button variant={advanced ? "default" : "outline"} size="sm" onClick={() => setAdvancedOpen(true)}>
              <SlidersHorizontal /> {t("filter.advanced")}
            </Button>
            {filtered && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setBarFilter(null);
                  setAdvanced(null);
                  setBarKey((k) => k + 1);
                }}
              >
                <X /> {t("action.clear_filters")}
              </Button>
            )}
          </div>
        </Card>

        <Card className="min-h-[420px] flex-1 overflow-hidden p-0">
          {loaded && !stored.length ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-10 text-center">
              <p className="text-lg font-medium">{t("parcel.empty")}</p>
              <p className="max-w-md text-sm text-muted-foreground">{t("parcel.empty_hint")}</p>
              <div className="flex gap-2">
                <Button onClick={() => setEditing({ open: true, row: null })}>
                  <Plus /> {t("action.add")}
                </Button>
                <Button variant="outline" onClick={pickFile}>
                  <FileUp /> {t("action.import_prototype")}
                </Button>
              </div>
            </div>
          ) : (
            <ParcelGrid grid={grid} rows={rows} dark={dark} onEdit={onEdit} onDelete={onDelete} />
          )}
        </Card>
      </main>

      <ParcelEditor open={editing.open} row={editing.row} onClose={() => setEditing({ open: false, row: null })} />

      <Dialog open={advancedOpen} onOpenChange={setAdvancedOpen}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t("filter.advanced")}</DialogTitle>
            <DialogDescription className="sr-only">{t("filter.advanced")}</DialogDescription>
          </DialogHeader>
          <FilterTheme>
            <div className="max-h-[60vh] min-h-48 overflow-auto">
              <FilterBuilder ref={builder} value={advanced ?? undefined} fields={fields.filter((f) => grid.columns.some((c) => c.id === f.id))} options={(id: string) => distinctOptions(all, id).map((o) => o.label)} />
            </div>
          </FilterTheme>
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setAdvanced(null); setAdvancedOpen(false); }}>
              {t("action.clear_filters")}
            </Button>
            <Button
              onClick={() => {
                const value = builder.current?.getValue();
                setAdvanced(value?.rules?.length ? value : null);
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
            <DialogTitle>{t("parcel.delete_confirm", { cadastre: deleting?.cadastre_number ?? "" })}</DialogTitle>
            <DialogDescription>{String(deleting?.owner_name ?? "")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              {t("action.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={async () => {
                if (!deleting) return;
                await repo.remove(grid.entity, deleting.id);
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

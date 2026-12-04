// Table settings panel: column visibility and order, widths, density, totals
// row, frozen columns, and reset. Changes apply immediately and are saved.
import { GripVertical, RotateCcw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { columnLabel, type GridSpec } from "./model";
import { defaultSettings, layoutOf, moveColumn, setColumn, PAGE_SIZES, type Density, type GridLayout, type PageSize } from "./settings";

export function TableSettings(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  grid: GridSpec;
  layout: GridLayout;
  onLayout: (update: (l: GridLayout) => GridLayout) => void;
}) {
  const { grid, layout, onLayout } = props;
  const { t } = useTranslation();
  const specs = new Map(grid.columns.map((c) => [c.id, c]));
  const groupOf = new Map<string, string>();
  for (const g of grid.groups ?? []) for (const c of g.columns) groupOf.set(c, t(g.i18n));
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const visibleCount = layout.columns.filter((c) => !c.hidden).length;

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="border-b px-5 py-4">
          <SheetTitle>{t("table.settings")}</SheetTitle>
          <SheetDescription>{t("table.settings_hint")}</SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <section className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{t("table.density")}</Label>
              <Select value={layout.density} onValueChange={(v) => onLayout((l) => ({ ...l, density: v as Density }))}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(["compact", "normal", "comfortable"] as const).map((d) => (
                    <SelectItem key={d} value={d}>
                      {t(`table.density_${d}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>{t("table.frozen")}</Label>
              <Select value={String(layout.frozen)} onValueChange={(v) => onLayout((l) => ({ ...l, frozen: Number(v) }))}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[0, 1, 2, 3, 4].map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      {n === 0 ? t("table.frozen_none") : t("table.frozen_n", { count: n })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>{t("table.page_size")}</Label>
              <Select value={String(layout.pageSize)} onValueChange={(v) => onLayout((l) => ({ ...l, pageSize: Number(v) as PageSize }))}>
                <SelectTrigger className="w-full" data-setting="pageSize">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PAGE_SIZES.map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      {n === 0 ? t("table.page_all") : t("table.page_n", { count: n })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <label className="col-span-2 flex items-center gap-2 text-sm">
              <Checkbox checked={layout.footer} onCheckedChange={(v) => onLayout((l) => ({ ...l, footer: v === true }))} />
              {t("table.footer")}
            </label>
            <label className="col-span-2 flex items-center gap-2 text-sm">
              <Checkbox checked={layout.wrap} onCheckedChange={(v) => onLayout((l) => ({ ...l, wrap: v === true }))} data-setting="wrap" />
              {t("table.wrap")}
            </label>
          </section>

          <Separator />

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium">{t("table.columns")}</h3>
              <span className="text-xs text-muted-foreground">{t("table.columns_hint")}</span>
            </div>
            <ul className="divide-y rounded-md border" onDragLeave={() => setOver(null)}>
              {layout.columns.map((c) => {
                const spec = specs.get(c.id);
                if (!spec) return null;
                return (
                  <li
                    key={c.id}
                    draggable
                    data-column={c.id}
                    onDragStart={(e) => {
                      setDragging(c.id);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/x-platlot-column", c.id);
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                    onDragOver={(e) => {
                      if (!dragging) return;
                      e.preventDefault();
                      setOver(c.id);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragging && dragging !== c.id) onLayout((l) => moveColumn(l, dragging, c.id));
                      setDragging(null);
                      setOver(null);
                    }}
                    className={cn(
                      "flex items-center gap-2 bg-card px-2 py-1.5 text-sm",
                      dragging === c.id && "opacity-40",
                      over === c.id && dragging !== c.id && "border-t-2 border-t-primary",
                    )}
                  >
                    <GripVertical className="size-4 shrink-0 cursor-grab text-muted-foreground" />
                    <Checkbox
                      checked={!c.hidden}
                      disabled={!c.hidden && visibleCount <= 1}
                      aria-label={columnLabel(t, grid, spec)}
                      onCheckedChange={(v) => onLayout((l) => setColumn(l, c.id, { hidden: v !== true }))}
                    />
                    <span className={cn("min-w-0 flex-1 truncate", c.hidden && "text-muted-foreground")}>{columnLabel(t, grid, spec)}</span>
                    {groupOf.get(c.id) && <span className="truncate text-xs text-muted-foreground">{groupOf.get(c.id)}</span>}
                    {c.width !== undefined && c.width !== spec.width && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-6"
                        title={t("table.reset_width")}
                        onClick={() => onLayout((l) => setColumn(l, c.id, { width: spec.width }))}
                      >
                        <RotateCcw className="size-3" />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        <div className="flex justify-between border-t px-5 py-3">
          <Button variant="ghost" onClick={() => onLayout((l) => ({ ...layoutOf(defaultSettings(grid)), filterBar: l.filterBar, advancedFilter: l.advancedFilter, ranges: l.ranges }))}>
            <RotateCcw /> {t("table.reset")}
          </Button>
          <Button onClick={() => props.onOpenChange(false)}>{t("action.done")}</Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

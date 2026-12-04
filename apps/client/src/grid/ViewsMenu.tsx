// The table menu (one button above the table): extra items from the page
// (advanced filter, table settings) and the named views submenu. A view is a
// saved layout (columns, sort, filters, density...). Applying a view copies
// its layout into the current settings; the view stays "active" until
// deleted, and can be updated from the current layout.
import { Bookmark, Check, Plus, Save, Table2, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { uuidv7 } from "@/db/ids";
import type { GridSpec } from "./model";
import { defaultSettings, layoutOf, type GridSettings } from "./settings";

export function isModified(s: GridSettings): boolean {
  const view = s.views.find((v) => v.id === s.activeView);
  return Boolean(view) && JSON.stringify(layoutOf(s)) !== JSON.stringify(view!.layout);
}

export function ViewsMenu(props: {
  grid: GridSpec;
  settings: GridSettings;
  onSettings: (update: (s: GridSettings) => GridSettings) => void;
  /** Called after a layout was replaced from outside the grid (filters must re-mount). */
  onApplied: () => void;
  /** Menu items above the views (e.g. the advanced filter). */
  before?: ReactNode;
  /** Menu items below the views (e.g. table settings). */
  after?: ReactNode;
  /** Shown on the button, e.g. the number of advanced filter rules. */
  badge?: ReactNode;
}) {
  const { settings: s, onSettings, onApplied } = props;
  const { t } = useTranslation();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const active = s.views.find((v) => v.id === s.activeView);
  const modified = isModified(s);

  const apply = (id: string | null) => {
    onSettings((cur) => {
      const view = cur.views.find((v) => v.id === id);
      const layout = view ? structuredClone(view.layout) : layoutOf(defaultSettings(props.grid));
      return { ...cur, ...layout, activeView: view ? view.id : null };
    });
    onApplied();
  };

  const saveNew = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const id = uuidv7();
    onSettings((cur) => ({ ...cur, views: [...cur.views, { id, name: trimmed, layout: layoutOf(cur) }], activeView: id }));
    setNaming(false);
    setName("");
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" className="max-w-56" data-testid="table-menu" title={t("table.menu")} aria-label={t("table.menu")}>
            <Table2 />
            <span className="hidden truncate sm:inline">{t("table.menu")}</span>
            {props.badge}
            {modified && <span className="text-warning" title={t("views.modified")}>●</span>}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          {props.before}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Bookmark />
              <span className="truncate">{active ? active.name : t("views.default")}</span>
              {modified && <span className="text-warning" title={t("views.modified")}>●</span>}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-64">
          <DropdownMenuLabel>{t("views.title")}</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => apply(null)}>
            <Check className={active ? "invisible" : ""} /> {t("views.default")}
          </DropdownMenuItem>
          {s.views.map((v) => (
            <DropdownMenuItem key={v.id} onSelect={() => apply(v.id)}>
              <Check className={v.id === s.activeView ? "" : "invisible"} />
              <span className="truncate">{v.name}</span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          {active && (
            <DropdownMenuItem disabled={!modified} onSelect={() => onSettings((cur) => ({ ...cur, views: cur.views.map((v) => (v.id === cur.activeView ? { ...v, layout: layoutOf(cur) } : v)) }))}>
              <Save /> {t("views.update", { name: active.name })}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => setNaming(true)}>
            <Plus /> {t("views.save_as")}
          </DropdownMenuItem>
          {active && (
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => onSettings((cur) => ({ ...cur, views: cur.views.filter((v) => v.id !== cur.activeView), activeView: null }))}
            >
              <Trash2 /> {t("views.delete", { name: active.name })}
            </DropdownMenuItem>
          )}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {props.after}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={naming} onOpenChange={setNaming}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("views.save_as")}</DialogTitle>
            <DialogDescription>{t("views.save_hint")}</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveNew();
            }}
          >
            <Input autoFocus value={name} maxLength={80} placeholder={t("views.name")} aria-label={t("views.name")} onChange={(e) => setName(e.target.value)} />
            <DialogFooter className="mt-4">
              <Button type="button" variant="ghost" onClick={() => setNaming(false)}>
                {t("action.cancel")}
              </Button>
              <Button type="submit" disabled={!name.trim()}>
                {t("action.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

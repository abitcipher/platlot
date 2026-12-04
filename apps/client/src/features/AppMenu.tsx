// The main menu (burger button in the top bar) and the menu items it shares
// with the top bar's own buttons: offers, import, export.
import { Braces, Check, Cloud, Database, FileSpreadsheet, FileText, FileUp, Download, Languages, Menu, Moon, PanelsTopLeft, Plus, Settings2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LANGUAGES } from "@/lib/i18n";
import type { TransferFormat } from "./DataTransfer";

export interface MenuActions {
  add: () => void;
  offerFromFiltered: () => void;
  offerFromSelected: () => void;
  offerFromCollection: () => void;
  openOffers: () => void;
  importFile: (format: TransferFormat) => void;
  exportData: (format: TransferFormat) => void;
  tableSettings: () => void;
  uiSettings: () => void;
  sync: () => void;
  toggleDark: () => void;
}

export interface MenuState {
  filtered: number;
  /** Rows selected in the table. */
  selected: number;
  collected: number;
  offers: number;
  hasRows: boolean;
  dark: boolean;
  busy: boolean;
}

const FORMAT_ICON = { json: Braces, sql: Database, csv: FileSpreadsheet } as const;
const FORMATS: TransferFormat[] = ["sql", "json", "csv"];

export function OfferItems({ a, s }: { a: MenuActions; s: MenuState }) {
  const { t } = useTranslation();
  return (
    <>
      <DropdownMenuItem disabled={!s.selected} onSelect={a.offerFromSelected} data-offer="selected">
        {t("offer.from_selected", { count: s.selected })}
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!s.filtered} onSelect={a.offerFromFiltered}>
        {t("offer.from_filtered", { count: s.filtered })}
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!s.collected} onSelect={a.offerFromCollection}>
        {t("offer.from_collection_n", { count: s.collected })}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={a.openOffers}>{t("offer.saved_n", { count: s.offers })}</DropdownMenuItem>
    </>
  );
}

export function TransferItems({ kind, a, s }: { kind: "import" | "export"; a: MenuActions; s: MenuState }) {
  const { t } = useTranslation();
  return FORMATS.map((f) => {
    const Icon = FORMAT_ICON[f];
    return (
      <DropdownMenuItem
        key={f}
        disabled={s.busy || (kind === "export" && !s.hasRows)}
        onSelect={() => (kind === "import" ? a.importFile(f) : a.exportData(f))}
        data-format={f}
      >
        <Icon />
        <div className="flex flex-col">
          <span>{f.toUpperCase()}</span>
          <span className="text-xs text-muted-foreground">{t(`${kind}.${f}_hint`)}</span>
        </div>
      </DropdownMenuItem>
    );
  });
}

export function AppMenu({ a, s }: { a: MenuActions; s: MenuState }) {
  const { t, i18n } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="text-header-foreground hover:bg-header-foreground/10 hover:text-header-foreground"
          aria-label={t("menu.main")}
          data-testid="app-menu"
        >
          <Menu />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuItem onSelect={a.add}>
          <Plus /> {t("action.add")}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <FileText /> {t("offer.menu")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-64">
            <OfferItems a={a} s={s} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <FileUp /> {t("action.import")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-72">
            <TransferItems kind="import" a={a} s={s} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Download /> {t("action.export")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-72">
            <TransferItems kind="export" a={a} s={s} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={a.tableSettings}>
          <Settings2 /> {t("table.settings")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={a.uiSettings}>
          <PanelsTopLeft /> {t("ui.settings")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={a.sync} data-testid="menu-sync">
          <Cloud /> {t("menu.sync")}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Languages /> {t("menu.language")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup value={i18n.language} onValueChange={(v) => void i18n.changeLanguage(v)}>
              {LANGUAGES.map((l) => (
                <DropdownMenuRadioItem key={l.code} value={l.code}>
                  {l.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem onSelect={(e) => (e.preventDefault(), a.toggleDark())} role="menuitemcheckbox" aria-checked={s.dark}>
          <Moon /> {t("theme.dark")}
          {s.dark && <Check className="ml-auto" />}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

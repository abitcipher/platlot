// Interface preferences: one row per behaviour, each a segmented choice.
// Changes apply at once and are saved (settings/prefs.tsx).
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { DEFAULT_PREFS, usePrefs, type UiPrefs } from "@/settings/prefs";

type Choice = { [K in keyof UiPrefs]: UiPrefs[K] extends string ? K : never }[keyof UiPrefs];

const ROWS: { key: Choice; values: string[] }[] = [
  { key: "stats", values: ["fixed", "collapsible", "hidden"] },
  { key: "editor", values: ["sheet", "dialog"] },
  { key: "actions", values: ["footer", "header"] },
  { key: "ranges", values: ["fields", "sliders"] },
  { key: "toolbar", values: ["full", "menu"] },
];

export function UiSettings(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const { prefs, setPrefs } = usePrefs();
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-xl" data-testid="ui-settings">
        <DialogHeader>
          <DialogTitle>{t("ui.settings")}</DialogTitle>
          <DialogDescription>{t("ui.settings_hint")}</DialogDescription>
        </DialogHeader>
        <div className="divide-y">
          {ROWS.map((row) => (
            <div key={row.key} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-sm">{t(`ui.${row.key}`)}</span>
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={prefs[row.key]}
                onValueChange={(v) => v && setPrefs({ [row.key]: v } as Partial<UiPrefs>)}
                data-pref={row.key}
              >
                {row.values.map((v) => (
                  <ToggleGroupItem key={v} value={v} className="px-3 whitespace-nowrap">
                    {t(`ui.${row.key}.${v}`)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setPrefs(DEFAULT_PREFS)}>
            {t("ui.reset")}
          </Button>
          <Button onClick={() => props.onOpenChange(false)}>{t("action.done")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

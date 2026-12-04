// Interface preferences (Settings → Інтерфейс): one row per behaviour, each a
// choice of buttons that wrap on narrow screens. Changes apply at once and
// are saved (settings/prefs.tsx).
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { DEFAULT_PREFS, usePrefs, type UiPrefs } from "@/settings/prefs";

type Choice = { [K in keyof UiPrefs]: UiPrefs[K] extends string ? K : never }[keyof UiPrefs];

const ROWS: { key: Choice; values: string[] }[] = [
  { key: "stats", values: ["fixed", "collapsible", "hidden"] },
  { key: "editor", values: ["sheet", "dialog"] },
  { key: "actions", values: ["footer", "header"] },
  { key: "ranges", values: ["fields", "sliders"] },
  { key: "toolbar", values: ["full", "menu"] },
  { key: "offerPreview", values: ["tabs", "below"] },
];

export function UiSettings() {
  const { t } = useTranslation();
  const { prefs, setPrefs } = usePrefs();
  return (
    <div className="space-y-2" data-testid="ui-settings">
      <p className="text-sm text-muted-foreground">{t("ui.settings_hint")}</p>
      <div className="divide-y">
        {ROWS.map((row) => (
          <div key={row.key} className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between">
            <span className="text-sm font-medium">{t(`ui.${row.key}`)}</span>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              spacing={2}
              className="flex-wrap"
              value={prefs[row.key]}
              onValueChange={(v) => v && setPrefs({ [row.key]: v } as Partial<UiPrefs>)}
              data-pref={row.key}
            >
              {row.values.map((v) => (
                <ToggleGroupItem key={v} value={v} className="px-3 whitespace-nowrap data-[state=on]:border-primary/50">
                  {t(`ui.${row.key}.${v}`)}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        ))}
      </div>
      <Button variant="outline" size="sm" onClick={() => setPrefs(DEFAULT_PREFS)}>
        {t("ui.reset")}
      </Button>
    </div>
  );
}

// Interface preferences (ui_setting "app:ui", $defs/uiPrefs): how panels,
// editors and filters behave. Saved per user like the table settings; any key
// that is missing or invalid falls back to its default.
import { createContext, use, useCallback, type ReactNode } from "react";

import { useApp } from "@/app/context";
import { createAjv } from "@/db/validation";
import { entitySpec } from "@/lib/manifest";
import { usePersistentSetting } from "./store";

export interface UiPrefs {
  /** Summary panel: always open, can be folded, or not shown. */
  stats: "fixed" | "collapsible" | "hidden";
  statsOpen: boolean;
  /** Filter panel: all filters, or folded to the search field. */
  filtersOpen: boolean;
  /** Editors open as a side panel or a centred window. */
  editor: "sheet" | "dialog";
  /** Where an editor's Save / Cancel buttons are. */
  actions: "footer" | "header";
  /** Range filters as from–to fields or as sliders. */
  ranges: "fields" | "sliders";
  /** Top bar: buttons and the menu, or the menu only. */
  toolbar: "full" | "menu";
  /** Offer preview on narrow screens: its own tab, or below the form. */
  offerPreview: "tabs" | "below";
}

export const DEFAULT_PREFS: UiPrefs = {
  stats: "collapsible",
  statsOpen: true,
  filtersOpen: true,
  editor: "sheet",
  actions: "footer",
  ranges: "fields",
  toolbar: "full",
  offerPreview: "tabs",
};

let validateOne: ((v: unknown) => boolean) | null = null;

/** Saved preferences merged over the defaults; each key is checked on its own. */
export function restorePrefs(saved: unknown): UiPrefs {
  if (!validateOne) {
    const { $defs } = entitySpec("ui_setting").schema as { $defs: Record<string, unknown> };
    validateOne = createAjv().compile({ $defs, $ref: "#/$defs/uiPrefs" });
  }
  const out = { ...DEFAULT_PREFS };
  if (!saved || typeof saved !== "object") return out;
  for (const [k, v] of Object.entries(saved)) {
    if (k in DEFAULT_PREFS && validateOne({ [k]: v })) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

type Ctx = { prefs: UiPrefs; setPrefs: (patch: Partial<UiPrefs>) => void };
const PrefsCtx = createContext<Ctx>({ prefs: DEFAULT_PREFS, setPrefs: () => {} });

export function PrefsProvider({ children }: { children: ReactNode }) {
  const { db } = useApp();
  const [prefs, update] = usePersistentSetting<UiPrefs>(db, "app:ui", restorePrefs);
  const setPrefs = useCallback((patch: Partial<UiPrefs>) => update((p) => ({ ...p, ...patch })), [update]);
  if (!prefs) return null;
  return <PrefsCtx value={{ prefs, setPrefs }}>{children}</PrefsCtx>;
}

export function usePrefs(): Ctx {
  return use(PrefsCtx);
}

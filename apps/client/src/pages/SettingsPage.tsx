// Settings: a list of sections and the chosen section. Wide screens show
// both side by side (the first section when none is chosen); phones show the
// list first and each section on its own screen with a way back.
import { Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Cloud, Info, Languages, PanelsTopLeft } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useApp } from "@/app/context";
import { AppHeader } from "@/app/shell";
import { useMedia } from "@/components/menu-section";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { SyncSettings } from "@/features/SyncPanel";
import { UiSettings } from "@/features/UiSettings";
import { isDesktop } from "@/lib/desktop-log";
import { LANGUAGES } from "@/lib/i18n";
import { manifest } from "@/lib/manifest";
import { useDarkMode } from "@/lib/theme";
import { cn } from "@/lib/utils";
import pkg from "../../package.json";

export const SETTINGS_SECTIONS = ["interface", "sync", "general", "about"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

const ICONS: Record<SettingsSection, typeof Cloud> = { interface: PanelsTopLeft, sync: Cloud, general: Languages, about: Info };

function Choice<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; testid?: string }) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={2}
      className="flex-wrap"
      value={props.value}
      onValueChange={(v) => v && props.onChange(v as T)}
      data-testid={props.testid}
    >
      {props.options.map((o) => (
        <ToggleGroupItem key={o.value} value={o.value} className="px-3 whitespace-nowrap data-[state=on]:border-primary/50">
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between">
      <span className="text-sm font-medium">{label}</span>
      {children}
    </div>
  );
}

function GeneralSettings() {
  const { t, i18n } = useTranslation();
  const [dark, toggleDark] = useDarkMode();
  return (
    <div className="divide-y">
      <Row label={t("menu.language")}>
        <Choice
          value={i18n.language}
          options={LANGUAGES.map((l) => ({ value: l.code as string, label: l.label }))}
          onChange={(v) => void i18n.changeLanguage(v)}
          testid="settings-language"
        />
      </Row>
      <Row label={t("settings.theme")}>
        <Choice
          value={dark ? "dark" : "light"}
          options={[
            { value: "light", label: t("settings.theme_light") },
            { value: "dark", label: t("settings.theme_dark") },
          ]}
          onChange={(v) => v === "dark" !== dark && toggleDark()}
          testid="settings-theme"
        />
      </Row>
    </div>
  );
}

function About() {
  const { t } = useTranslation();
  const { sync } = useApp();
  const [persisted, setPersisted] = useState<boolean | null>(null);
  useEffect(() => {
    void navigator.storage?.persisted?.().then(setPersisted);
  }, []);
  const rows: [string, ReactNode][] = [
    [t("about.version"), <span data-testid="about-version">{pkg.version}</span>],
    [t("about.schema"), <code className="text-xs">{manifest.version.slice(0, 12)}</code>],
    [t("about.app"), isDesktop ? t("about.app_desktop") : t("about.app_browser")],
    [t("about.storage"), persisted === false ? t("about.storage_temporary") : t("about.storage_device")],
    [t("about.server"), sync ? sync.server : t("about.no_server")],
  ];
  return (
    <div className="divide-y rounded-md border px-3">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-4 py-2 text-sm">
          <span className="text-muted-foreground">{label}</span>
          <span className="min-w-0 truncate text-right font-medium">{value}</span>
        </div>
      ))}
    </div>
  );
}

function SectionBody({ section }: { section: SettingsSection }) {
  switch (section) {
    case "interface":
      return <UiSettings />;
    case "sync":
      return <SyncSettings />;
    case "general":
      return <GeneralSettings />;
    case "about":
      return <About />;
  }
}

function SectionList({ current }: { current: SettingsSection | null }) {
  const { t } = useTranslation();
  return (
    <nav className="flex flex-col gap-1" aria-label={t("nav.settings")} data-testid="settings-sections">
      {SETTINGS_SECTIONS.map((s) => {
        const Icon = ICONS[s];
        return (
          <Link
            key={s}
            to="/settings/$section"
            params={{ section: s }}
            data-section={s}
            className={cn(
              "flex items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium hover:bg-accent max-md:border max-md:bg-card",
              current === s && "bg-accent text-accent-foreground",
            )}
            aria-current={current === s ? "page" : undefined}
          >
            <Icon className="size-4 text-muted-foreground" />
            {t(`settings.section.${s}`)}
            <ChevronRight className="ml-auto size-4 text-muted-foreground md:hidden" />
          </Link>
        );
      })}
    </nav>
  );
}

export function SettingsPage({ section }: { section: SettingsSection | null }) {
  const { t } = useTranslation();
  // Below md the list and a section take turns; wider screens always show a section.
  const narrow = useMedia("(width < 48rem)");
  const shown = section ?? (narrow ? null : "interface");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AppHeader title={t("nav.settings")} />
      <main className="mx-auto w-full max-w-5xl flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        <div className="md:grid md:grid-cols-[14rem_1fr] md:gap-6">
          <div className={cn(shown && "max-md:hidden")}>
            <SectionList current={shown} />
          </div>
          {shown && (
            <section className="min-w-0 space-y-3" data-testid={`settings-${shown}`}>
              <Link to="/settings" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground md:hidden">
                <ChevronLeft className="size-4" /> {t("nav.settings")}
              </Link>
              <h2 className="text-lg font-semibold">{t(`settings.section.${shown}`)}</h2>
              <SectionBody section={shown} />
            </section>
          )}
        </div>
      </main>
    </div>
  );
}

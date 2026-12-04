// What every page shares: the top bar (page menu, title, section tabs on wide
// screens, sync status, the page's own buttons) and, on phones, a tab bar at
// the bottom within thumb reach.
import { Link, useRouterState } from "@tanstack/react-router";
import { Map as MapIcon, Settings } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { SyncBadge } from "@/features/SyncPanel";
import { cn } from "@/lib/utils";

/** Top-level sections, in order. */
const NAV = [
  { to: "/parcels", icon: MapIcon, label: "nav.parcels" },
  { to: "/settings", icon: Settings, label: "nav.settings" },
] as const;

function useSection(): string {
  const path = useRouterState({ select: (s) => s.location.pathname });
  return NAV.find((n) => path === n.to || path.startsWith(`${n.to}/`))?.to ?? "";
}

export function AppHeader({ menu, title, actions }: { menu?: ReactNode; title?: ReactNode; actions?: ReactNode }) {
  const { t } = useTranslation();
  const current = useSection();
  return (
    // Installed on an iPhone the page runs under the status bar: keep clear of it.
    <header className="bg-header pt-[env(safe-area-inset-top)] text-header-foreground shadow-sm">
      {/* One row: on phones all buttons are icons; below 2xl (1536 px) import,
          export and the sync status too (names in their hints). */}
      <div className="mx-auto flex max-w-[1800px] items-center gap-2 px-3 py-2.5 sm:flex-wrap sm:gap-3 sm:px-6 sm:py-3">
        {menu}
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold tracking-tight sm:text-lg">{title ?? t("app.title")}</h1>
        </div>
        <nav className="hidden items-center gap-1 sm:flex" aria-label={t("nav.sections")}>
          {NAV.map((n) => (
            <Link
              key={n.to}
              to={n.to}
              data-testid={`nav-${n.to.slice(1)}`}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium text-header-foreground/75 transition hover:bg-header-foreground/10 hover:text-header-foreground",
                current === n.to && "bg-header-foreground/15 text-header-foreground",
              )}
              aria-current={current === n.to ? "page" : undefined}
            >
              <n.icon className="size-4" />
              {t(n.label)}
            </Link>
          ))}
        </nav>
        <div className="mr-auto" />
        <SyncBadge />
        {actions}
      </div>
    </header>
  );
}

/** Phones only: the sections as a bottom tab bar. */
export function BottomNav() {
  const { t } = useTranslation();
  const current = useSection();
  return (
    <nav
      className="grid shrink-0 border-t bg-background pb-[env(safe-area-inset-bottom)] sm:hidden"
      style={{ gridTemplateColumns: `repeat(${NAV.length}, 1fr)` }}
      aria-label={t("nav.sections")}
      data-testid="bottom-nav"
    >
      {NAV.map((n) => (
        <Link
          key={n.to}
          to={n.to}
          className={cn(
            "flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium text-muted-foreground",
            current === n.to && "text-primary",
          )}
          aria-current={current === n.to ? "page" : undefined}
        >
          <n.icon className="size-5" />
          {t(n.label)}
        </Link>
      ))}
    </nav>
  );
}

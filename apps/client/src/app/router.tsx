// Pages and their addresses. Hash addresses (#/parcels) work the same in the
// browser, the installed web app and the desktop app (no server routes), and
// give Back/Forward, bookmarks and reopening where you left off.
//
//   #/parcels              the register (default)
//   #/settings             settings: the section list on phones,
//                          the first section on wide screens
//   #/settings/<section>   interface | sync | general | about
import { createHashHistory, createRootRoute, createRoute, createRouter, Navigate, Outlet, redirect } from "@tanstack/react-router";

import { BottomNav } from "@/app/shell";
import ParcelsPage from "@/pages/ParcelsPage";
import { SETTINGS_SECTIONS, SettingsPage, type SettingsSection } from "@/pages/SettingsPage";

const root = createRootRoute({
  component: () => (
    <div className="flex h-full flex-col">
      <Outlet />
      <BottomNav />
    </div>
  ),
  // An unknown address (old bookmark, typo) goes to the register.
  notFoundComponent: () => <Navigate to="/parcels" replace />,
});

const index = createRoute({
  getParentRoute: () => root,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/parcels", replace: true });
  },
});

const parcels = createRoute({ getParentRoute: () => root, path: "/parcels", component: ParcelsPage });

const settings = createRoute({ getParentRoute: () => root, path: "/settings", component: () => <SettingsPage section={null} /> });

const settingsSection = createRoute({
  getParentRoute: () => root,
  path: "/settings/$section",
  beforeLoad: ({ params }) => {
    if (!SETTINGS_SECTIONS.includes(params.section as SettingsSection)) throw redirect({ to: "/settings", replace: true });
  },
  component: function Section() {
    const { section } = settingsSection.useParams();
    return <SettingsPage section={section as SettingsSection} />;
  },
});

export const router = createRouter({
  routeTree: root.addChildren([index, parcels, settings, settingsSection]),
  history: createHashHistory(),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

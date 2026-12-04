// The installed web app's service worker (browser only; the desktop app ships
// its files itself). A new version is announced with a button instead of
// reloading by itself, so nothing typed in an open form is lost.
import { toast } from "sonner";

import { isDesktop } from "@/lib/desktop-log";
import i18n from "@/lib/i18n";

export async function registerPwa() {
  if (isDesktop || import.meta.env.DEV || !("serviceWorker" in navigator)) return;
  const { registerSW } = await import("virtual:pwa-register");
  const update = registerSW({
    onNeedRefresh() {
      toast(i18n.t("pwa.update"), {
        duration: Infinity,
        action: { label: i18n.t("pwa.reload"), onClick: () => void update(true) },
      });
    },
    onOfflineReady() {
      toast.success(i18n.t("pwa.offline_ready"));
    },
  });
}

import { bootStep } from "./lib/desktop-log";
import "./lib/external-links";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { useTranslation } from "react-i18next";

import { RouterProvider } from "@tanstack/react-router";

import { AppProvider } from "./app/context";
import { router } from "./app/router";
import { Toaster } from "./components/ui/sonner";
import { TooltipProvider } from "./components/ui/tooltip";
import "./index.css";
import "./lib/i18n";
import { registerPwa } from "./lib/pwa";
import { PrefsProvider } from "./settings/prefs";

if (localStorage.getItem("platlot.theme") === "dark") document.documentElement.classList.add("dark");

function Splash({ error }: { error: Error | null }) {
  const { t } = useTranslation();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      {error ? (
        <>
          <p className="font-medium text-destructive">{t("loading.error")}</p>
          <pre className="max-w-xl text-xs whitespace-pre-wrap text-muted-foreground">{error.message}</pre>
        </>
      ) : (
        <>
          <div className="size-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <p className="text-sm text-muted-foreground">{t("loading")}</p>
        </>
      )}
    </div>
  );
}

bootStep("render");
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TooltipProvider>
      <AppProvider fallback={(error) => <Splash error={error} />}>
        <PrefsProvider>
          <RouterProvider router={router} />
        </PrefsProvider>
      </AppProvider>
      <Toaster richColors position="top-center" />
    </TooltipProvider>
  </StrictMode>,
);

void registerPwa();

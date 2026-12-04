// External links (map URLs, phone numbers, e-mail) must leave the app: the
// desktop webview cannot open new windows or tel:/mailto: links by itself, so
// there they go to the system browser, dialer or mail client through Tauri's
// opener plugin. In a browser, http(s) links open in a new tab.
//
// The desktop shell also refuses any navigation away from the app (see
// src-tauri/src/lib.rs), so a link this code misses cannot strand the window.
import { openUrl } from "@tauri-apps/plugin-opener";
import i18next from "i18next";
import { toast } from "sonner";

import { isDesktop } from "./desktop-log";

const EXTERNAL = /^(https?|tel|mailto):/i;

/** Opens an external URL outside the app. */
export function openExternal(url: string): void {
  if (isDesktop) {
    openUrl(url).catch((err: unknown) => console.error("Cannot open link", url, err));
    // Desktops often have no app for phone calls, and the system does not say
    // so: the number is copied as well, so the click always does something.
    if (/^tel:/i.test(url)) {
      const phone = decodeURIComponent(url.slice(4));
      void navigator.clipboard
        .writeText(phone)
        .then(() => toast(i18next.t("link.phone_copied", { phone })))
        .catch(() => {});
    }
  } else if (/^https?:/i.test(url)) {
    window.open(url, "_blank", "noopener,noreferrer");
  } else {
    window.location.href = url; // tel:, mailto: hand over to the browser's handler
  }
}

function onClick(e: MouseEvent): void {
  if (e.button !== 0) return;
  const link = (e.target as Element | null)?.closest?.("a[href]");
  const href = link?.getAttribute("href");
  if (!href || !EXTERNAL.test(href)) return;
  e.preventDefault();
  openExternal(href);
}

/**
 * Routes clicks on external links inside `doc` through openExternal. Listens
 * in the capture phase, before any handler in the page can stop the click.
 * Used for the app (desktop only: browsers handle links themselves) and for
 * documents shown in iframes, such as the offer preview.
 */
export function handleExternalLinks(doc: Document): () => void {
  doc.addEventListener("click", onClick, true);
  return () => doc.removeEventListener("click", onClick, true);
}

if (isDesktop) handleExternalLinks(document);

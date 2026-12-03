// Photos for the document and printing it. The page is printed from a hidden
// iframe, so the app itself is not printed and the PDF gets the offer's title
// as its file name. Works in browsers and in the Tauri webview.
import type { BlobStore } from "@/blobs/store";

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** Loads the given photos as data URLs, reusing (and filling) the cache. Missing files are skipped. */
export async function loadImages(blobs: BlobStore, sha256s: string[], cache: Map<string, string>): Promise<Map<string, string>> {
  for (const sha of sha256s) {
    if (cache.has(sha)) continue;
    const blob = await blobs.get(sha);
    if (blob) cache.set(sha, await toDataUrl(blob));
  }
  return cache;
}

/** Opens the system print dialog for a standalone HTML page ("Save as PDF" is one of its printers). */
export function printHtml(html: string): Promise<void> {
  return new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      // Some engines return from print() before the dialog closes; keep the frame a little longer.
      setTimeout(() => frame.remove(), 1000);
      resolve();
    };
    frame.onload = async () => {
      const win = frame.contentWindow;
      if (!win) return cleanup();
      const images = Array.from(win.document.images);
      await Promise.all(
        images.map((img) =>
          img.complete
            ? null
            : new Promise((r) => {
                img.addEventListener("load", r, { once: true });
                img.addEventListener("error", r, { once: true });
              }),
        ),
      );
      await win.document.fonts?.ready;
      win.addEventListener("afterprint", cleanup, { once: true });
      win.focus();
      win.print();
      // Fallback for engines that do not fire afterprint.
      setTimeout(cleanup, 60_000);
    };
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });
}

// In the desktop app, forward console warnings/errors, uncaught errors and
// startup steps to the Tauri log (stdout + a log file in the app's log dir),
// so problems inside the webview can be diagnosed without devtools.
// Must be the first import of main.tsx. Does nothing in a browser.
import { error as logError, info as logInfo, warn as logWarn } from "@tauri-apps/plugin-log";

export const isDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const text = (args: unknown[]) =>
  args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack ?? ""}` : typeof a === "string" ? a : safeJson(a))).join(" ");

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/** A startup milestone, logged in the desktop app only. */
export function bootStep(step: string): void {
  // Visible in the browser's Performance panel (and to startup timing checks).
  performance.mark(`boot: ${step}`);
  if (isDesktop) void logInfo(`[boot] ${step}`);
}

if (isDesktop) {
  const original = { warn: console.warn.bind(console), error: console.error.bind(console) };
  console.warn = (...args: unknown[]) => {
    original.warn(...args);
    void logWarn(text(args));
  };
  console.error = (...args: unknown[]) => {
    original.error(...args);
    void logError(text(args));
  };
  window.addEventListener("error", (e) => void logError(`uncaught: ${e.message} at ${e.filename}:${e.lineno}`));
  window.addEventListener("unhandledrejection", (e) => void logError(`unhandled rejection: ${text([e.reason])}`));
  bootStep(`webview ${navigator.userAgent}`);
}

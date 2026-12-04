// Light or dark theme, shared by every page (menu, settings) and kept in
// localStorage; main.tsx applies it before the first paint.
import { useSyncExternalStore } from "react";

const KEY = "platlot.theme";
const listeners = new Set<() => void>();

function isDark(): boolean {
  return localStorage.getItem(KEY) === "dark";
}

export function setDark(dark: boolean): void {
  localStorage.setItem(KEY, dark ? "dark" : "light");
  document.documentElement.classList.toggle("dark", dark);
  listeners.forEach((l) => l());
}

export function useDarkMode(): [boolean, () => void] {
  const dark = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    isDark,
    () => false,
  );
  return [dark, () => setDark(!dark)];
}

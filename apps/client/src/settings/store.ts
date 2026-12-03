// Per-user UI settings in the local ui_setting table (id "<kind>:<entity>").
// Values are plain JSON; callers validate them (see grid/settings.ts).
import type { PGlite } from "@electric-sql/pglite";
import { useCallback, useEffect, useRef, useState } from "react";

export async function readSetting<T>(db: PGlite, id: string): Promise<T | null> {
  const res = await db.query<{ value: T }>(`SELECT value FROM ui_setting WHERE id = $1`, [id]);
  return res.rows[0]?.value ?? null;
}

export async function writeSetting(db: PGlite, id: string, value: unknown): Promise<void> {
  await db.query(
    `INSERT INTO ui_setting (id, value) VALUES ($1, $2)
     ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [id, JSON.stringify(value)],
  );
}

/**
 * Loads a setting once, keeps it in React state and writes changes back after
 * `delay` ms of quiet (and on page hide, so nothing is lost on close).
 * `restore` turns the stored value (or null) into a usable one.
 */
export function usePersistentSetting<T>(
  db: PGlite,
  id: string,
  restore: (stored: unknown) => T,
  delay = 400,
): [T | null, (update: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T | null>(null);
  const pending = useRef<{ value: T; timer: ReturnType<typeof setTimeout> } | null>(null);
  const restoreRef = useRef(restore);
  restoreRef.current = restore;

  useEffect(() => {
    let alive = true;
    // A broken or unreadable saved value must never block the app: fall back to defaults.
    const restoreSafely = (stored: unknown) => {
      try {
        return restoreRef.current(stored);
      } catch (e) {
        console.error(`setting ${id}: could not restore, using defaults`, e);
        return restoreRef.current(null);
      }
    };
    void readSetting(db, id).then(
      (stored) => alive && setValue(restoreSafely(stored)),
      (e: unknown) => {
        console.error(`setting ${id}: could not read, using defaults`, e);
        if (alive) setValue(restoreSafely(null));
      },
    );
    return () => {
      alive = false;
    };
  }, [db, id]);

  const flush = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    clearTimeout(p.timer);
    pending.current = null;
    void writeSetting(db, id, p.value);
  }, [db, id]);

  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && flush();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  const update = useCallback(
    (u: T | ((prev: T) => T)) => {
      setValue((prev) => {
        if (prev === null) return prev;
        const next = typeof u === "function" ? (u as (p: T) => T)(prev) : u;
        // Components may report a value they were given back (e.g. the filter bar on mount): no write then.
        if (next === prev || JSON.stringify(next) === JSON.stringify(prev)) return prev;
        if (pending.current) clearTimeout(pending.current.timer);
        pending.current = { value: next, timer: setTimeout(flush, delay) };
        return next;
      });
    },
    [delay, flush],
  );

  return [value, update];
}

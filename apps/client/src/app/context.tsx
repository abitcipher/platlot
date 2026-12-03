// Opens the local database once and shares it (and the reference index) with the UI.
import { PGlite } from "@electric-sql/pglite";
import { createContext, use, useCallback, useEffect, useState, type ReactNode } from "react";

import schemaSql from "@generated/sql/client.sql?raw";
import seedSql from "@generated/sql/seed.sql?raw";
import { BlobStore, indexedDbBytes } from "@/blobs/store";
import { bootstrap, type DeviceInfo } from "@/db/database";
import { HlcClock } from "@/db/hlc";
import { loadRefs, type RefIndex } from "@/db/refs";
import { Repository } from "@/db/repository";
import { bootStep } from "@/lib/desktop-log";

export interface AppServices {
  db: PGlite;
  device: DeviceInfo;
  repo: Repository;
  refs: RefIndex;
  blobs: BlobStore;
  /** Increments after every local write; views re-query when it changes. */
  revision: number;
  pending: number;
  notifyChanged: () => void;
}

const Ctx = createContext<AppServices | null>(null);

export function useApp(): AppServices {
  const value = use(Ctx);
  if (!value) throw new Error("useApp outside <AppProvider>");
  return value;
}

type Core = Omit<AppServices, "revision" | "pending" | "notifyChanged">;

async function open(): Promise<Core> {
  // IndexedDB storage works in every browser engine, including Safari/WebKit.
  bootStep("opening database");
  const db = await PGlite.create("idb://platlot");
  bootStep("database open; checking schema");
  const device = await bootstrap(db, { schema: schemaSql, seed: seedSql });
  bootStep("schema ready");
  const repo = new Repository(db, device.workspaceId, new HlcClock(device.nodeId));
  return { db, device, repo, refs: await loadRefs(db), blobs: new BlobStore(db, indexedDbBytes()) };
}

export function AppProvider({ children, fallback }: { children: ReactNode; fallback: (error: Error | null) => ReactNode }) {
  const [core, setCore] = useState<Core | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(0);

  useEffect(() => {
    open().then(
      (c) => {
        bootStep("ready");
        setCore(c);
      },
      (e: unknown) => {
        console.error("startup failed", e);
        setError(e instanceof Error ? e : new Error(String(e)));
      },
    );
    if (navigator.storage?.persist) void navigator.storage.persist();
  }, []);

  useEffect(() => {
    if (core) void core.repo.pendingChanges().then(setPending);
  }, [core, revision]);

  const notifyChanged = useCallback(() => setRevision((r) => r + 1), []);

  if (!core) return fallback(error);
  return <Ctx value={{ ...core, revision, pending, notifyChanged }}>{children}</Ctx>;
}

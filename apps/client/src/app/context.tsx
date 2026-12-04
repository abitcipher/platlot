// Opens the local database once and shares it (and the reference index) with the UI.
import { PGlite } from "@electric-sql/pglite";
import { createContext, use, useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import schemaSql from "@generated/sql/client.sql?raw";
import seedSql from "@generated/sql/seed.sql?raw";
import { BlobStore, indexedDbBytes } from "@/blobs/store";
import { bootstrap, type DeviceInfo } from "@/db/database";
import { HlcClock } from "@/db/hlc";
import { loadRefs, type RefIndex } from "@/db/refs";
import { Repository } from "@/db/repository";
import { bootStep } from "@/lib/desktop-log";
import { loadSyncConfig, SyncEngine, type SyncConfig, type SyncStatus } from "@/sync/engine";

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
  /** Server connection; null when this device works on its own. */
  sync: SyncConfig | null;
  syncStatus: SyncStatus;
  syncNow: () => void;
  /** Re-reads the server connection after connecting or disconnecting. */
  reloadSync: () => Promise<void>;
  engine: SyncEngine | null;
}

const Ctx = createContext<AppServices | null>(null);

export function useApp(): AppServices {
  const value = use(Ctx);
  if (!value) throw new Error("useApp outside <AppProvider>");
  return value;
}

type Core = Omit<AppServices, "revision" | "pending" | "notifyChanged" | "sync" | "syncStatus" | "syncNow" | "reloadSync" | "engine">;

const OFF: SyncStatus = { state: "off", conflicts: 0 };

// One database per page: React's development mode mounts components twice,
// and two PGlite instances on the same IndexedDB would both run the setup
// and contend for the storage.
let opening: Promise<Core> | null = null;
function openOnce(): Promise<Core> {
  opening ??= open();
  // A failed start may be retried (e.g. after closing another tab).
  opening.catch(() => (opening = null));
  return opening;
}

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
  const [sync, setSync] = useState<SyncConfig | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(OFF);
  const [engine, setEngine] = useState<SyncEngine | null>(null);
  const engineRef = useRef<SyncEngine | null>(null);

  useEffect(() => {
    openOnce().then(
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
  }, [core, revision, syncStatus.lastSync]);

  const reloadSync = useCallback(async () => {
    if (core) setSync(await loadSyncConfig(core.db));
  }, [core]);
  useEffect(() => void reloadSync(), [reloadSync]);

  // One engine per server connection.
  useEffect(() => {
    if (!core || !sync) {
      setSyncStatus(OFF);
      return;
    }
    const e = new SyncEngine(core.db, core.repo, core.blobs, sync, {
      status: setSyncStatus,
      // Pulled changes: views re-query, without starting another sync.
      applied: () => setRevision((r) => r + 1),
    });
    engineRef.current = e;
    setEngine(e);
    e.start();
    return () => {
      e.stop();
      engineRef.current = null;
      setEngine(null);
    };
  }, [core, sync]);

  const notifyChanged = useCallback(() => {
    setRevision((r) => r + 1);
    engineRef.current?.kick();
  }, []);
  const syncNow = useCallback(() => engineRef.current?.kick(0), []);

  if (!core) return fallback(error);
  return <Ctx value={{ ...core, revision, pending, notifyChanged, sync, syncStatus, syncNow, reloadSync, engine }}>{children}</Ctx>;
}

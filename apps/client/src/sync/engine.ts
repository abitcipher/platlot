// Syncs this device's workspace with the server:
// 1. push: the outbox goes in batches; applied changes leave it, rejected ones
//    move to sync_conflict for the user;
// 2. pull: changes after the cursor are applied (per field, newer wins) without
//    going back into the outbox.
// 3. photos: see photos.ts; after the data, within a time budget.
// Runs on start, shortly after local edits, every 30 s, and when the browser
// comes back online or the window gets focus.
import type { PGlite } from "@electric-sql/pglite";

import { compressImage, type BlobStore, type PhotoMode } from "@/blobs/store";
import { uuidv7 } from "@/db/ids";
import type { Repository, Row } from "@/db/repository";
import { entitySpec, manifest } from "@/lib/manifest";
import { SyncApi, SyncError, serverUrl, type OutgoingChange, type Session } from "./api";
import { PhotoSync, type PhotoProgress } from "./photos";

const PUSH_BATCH = 200;
const INTERVAL_MS = 30_000;
const STREAM = "workspace";

export interface SyncConfig {
  server: string;
  token: string;
  deviceId: string;
  deviceName: string;
  admin: boolean;
  workspaceName: string;
  photoMode: PhotoMode;
}

export type SyncState = "off" | "syncing" | "ok" | "offline" | "error" | "unauthorized";

export interface SyncStatus {
  state: SyncState;
  /** When the last full push + pull finished. */
  lastSync?: string;
  error?: string;
  /** Changes the server rejected or that could not be applied here. */
  conflicts: number;
  /** The server runs another schema version: one side should be updated. */
  schemaMismatch?: boolean;
  /** False when the server does not store photos; unknown until it answers. */
  serverPhotos?: boolean;
  photos?: PhotoProgress;
  photoError?: string;
}

const KEYS = {
  server: "sync.server",
  token: "sync.token",
  deviceId: "sync.device_id",
  deviceName: "sync.device_name",
  admin: "sync.admin",
  workspaceName: "sync.workspace_name",
  photoMode: "sync.photos",
} as const;

export async function savePhotoMode(db: PGlite, mode: PhotoMode): Promise<void> {
  await db.query("INSERT INTO schema_meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [KEYS.photoMode, mode]);
}

export async function loadSyncConfig(db: PGlite): Promise<SyncConfig | null> {
  const res = await db.query<{ key: string; value: string }>("SELECT key, value FROM schema_meta WHERE key LIKE 'sync.%'");
  const m = new Map(res.rows.map((r) => [r.key, r.value]));
  const server = m.get(KEYS.server);
  const token = m.get(KEYS.token);
  if (!server || !token) return null;
  return {
    server,
    token,
    deviceId: m.get(KEYS.deviceId) ?? "",
    deviceName: m.get(KEYS.deviceName) ?? "",
    admin: m.get(KEYS.admin) === "1",
    workspaceName: m.get(KEYS.workspaceName) ?? "",
    photoMode: (["full", "hybrid", "online"] as const).find((x) => x === m.get(KEYS.photoMode)) ?? "full",
  };
}

async function saveSession(db: PGlite, server: string, deviceName: string, s: Session): Promise<void> {
  const values: [string, string][] = [
    [KEYS.server, server],
    [KEYS.token, s.token],
    [KEYS.deviceId, s.device_id],
    [KEYS.deviceName, deviceName],
    [KEYS.admin, s.admin ? "1" : "0"],
    [KEYS.workspaceName, s.workspace.name],
  ];
  await db.transaction(async (tx) => {
    for (const [k, v] of values) {
      await tx.query("INSERT INTO schema_meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [k, v]);
    }
    await tx.query("INSERT INTO workspace (id, name, personal) VALUES ($1, $2, false) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, personal = false", [
      s.workspace.id,
      s.workspace.name,
    ]);
  });
}

/** Entities this device sends and receives. */
const syncedEntities = () => manifest.entities.filter((e) => e.sync.direction === "both" && e.sync.scope === "workspace");

/**
 * Moves this device's rows and queued changes into another workspace (after
 * joining one). They are sent there on the next sync.
 */
async function rehome(db: PGlite, from: string, to: string): Promise<void> {
  await db.transaction(async (tx) => {
    for (const e of syncedEntities()) {
      await tx.query(`UPDATE "${e.table}" SET "workspace_id" = $2 WHERE "workspace_id" = $1`, [from, to]);
    }
    await tx.query("UPDATE sync_outbox SET workspace_id = $2 WHERE workspace_id = $1", [from, to]);
    await tx.query("DELETE FROM sync_cursor");
    await tx.query("INSERT INTO schema_meta (key, value) VALUES ('device.workspace', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [to]);
  });
}

/** Creates the team workspace on the server from this device's workspace. */
export async function createSharedWorkspace(
  db: PGlite,
  repo: Repository,
  req: { server: string; password: string; workspaceName: string; deviceName: string },
): Promise<void> {
  const server = serverUrl(req.server);
  const session = await new SyncApi(server).createWorkspace({
    admin_password: req.password,
    workspace_id: repo.workspaceId,
    workspace_name: req.workspaceName.trim(),
    device_name: req.deviceName.trim(),
  });
  await saveSession(db, server, req.deviceName.trim(), session);
}

/**
 * Joins a workspace with an invite code. Returns true when this device's rows
 * moved to another workspace: the app must restart to use it.
 */
export async function joinWorkspace(db: PGlite, repo: Repository, req: { server: string; code: string; deviceName: string }): Promise<boolean> {
  const server = serverUrl(req.server);
  const session = await new SyncApi(server).join({ code: req.code, device_name: req.deviceName.trim() });
  await saveSession(db, server, req.deviceName.trim(), session);
  if (session.workspace.id === repo.workspaceId) return false;
  await rehome(db, repo.workspaceId, session.workspace.id);
  return true;
}

/**
 * Repair: forgets past problems, queues everything on this device again and
 * pulls the whole register again. Safe to repeat: the server merges by field
 * clock and by natural key (cadastre number).
 */
export async function resendEverything(db: PGlite, repo: Repository): Promise<number> {
  await db.query("UPDATE sync_conflict SET resolved_at = now() WHERE resolved_at IS NULL");
  await db.query("DELETE FROM sync_cursor");
  return repo.queueEverything();
}

/** Forgets the server. Data and queued changes stay on the device. */
export async function disconnect(db: PGlite): Promise<void> {
  await db.query("DELETE FROM schema_meta WHERE key LIKE 'sync.%'");
  await db.query("DELETE FROM sync_cursor");
}

export class SyncEngine {
  readonly api: SyncApi;
  private readonly photos: PhotoSync;
  private status: SyncStatus = { state: "ok", conflicts: 0 };
  private running = false;
  private again = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private kickTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly db: PGlite,
    private readonly repo: Repository,
    private readonly blobs: BlobStore,
    readonly config: SyncConfig,
    private readonly on: { status: (s: SyncStatus) => void; applied: () => void },
  ) {
    this.api = new SyncApi(config.server, config.token);
    this.photos = new PhotoSync(db, blobs, this.api, (photo) => compressImage(photo, 360, 0.7));
  }

  start(): void {
    void this.run();
    this.timer = setInterval(() => void this.run(), INTERVAL_MS);
    const wake = () => this.kick(0);
    const visible = () => document.visibilityState === "visible" && this.kick(0);
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", visible);
    this.cleanup.push(
      () => window.removeEventListener("online", wake),
      () => document.removeEventListener("visibilitychange", visible),
    );
  }

  stop(): void {
    this.blobs.setRemote(null);
    clearInterval(this.timer);
    clearTimeout(this.kickTimer);
    this.cleanup.splice(0).forEach((f) => f());
  }

  /** Syncs soon: after local edits (debounced) or right away. */
  kick(delayMs = 1500): void {
    clearTimeout(this.kickTimer);
    this.kickTimer = setTimeout(() => void this.run(), delayMs);
  }

  private set(patch: Partial<SyncStatus>): void {
    this.status = { ...this.status, ...patch };
    this.on.status(this.status);
  }

  private async checkServer(): Promise<void> {
    const me = await this.api.me();
    this.set({ schemaMismatch: me.schema !== manifest.version, serverPhotos: me.photos });
    if (me.photos) {
      const api = this.api;
      this.blobs.setRemote(
        { original: (sha) => api.downloadBlob(sha, "original"), thumb: (sha) => api.downloadBlob(sha, "thumb") },
        this.config.photoMode,
      );
    }
  }

  /** Photo transfer; its problems do not stop data sync. */
  private async syncPhotos(): Promise<void> {
    if (!this.status.serverPhotos) return;
    try {
      const progress = await this.photos.run(this.config.photoMode);
      this.set({ photos: progress, photoError: undefined });
      // New pictures arrived: thumbnails re-read them.
      if (progress.received) this.on.applied();
      // Moving along with more to do: continue soon rather than in 30 s.
      if (progress.moved && progress.toUpload + progress.toDownload > 0) this.kick(1000);
    } catch (e) {
      if (!(e instanceof SyncError && e.code === "network")) console.error("photo sync failed", e);
      this.set({ photoError: e instanceof Error ? e.message : String(e) });
    }
  }

  async run(): Promise<void> {
    if (this.status.state === "unauthorized") return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    this.set({ state: "syncing", error: undefined });
    try {
      if (this.status.serverPhotos === undefined) await this.checkServer();
      while (await this.pushBatch()) {
        /* until the outbox is empty */
      }
      await this.pullAll();
      this.set({ state: "ok", lastSync: new Date().toISOString(), conflicts: await this.conflictCount() });
      await this.syncPhotos();
    } catch (e) {
      const err = e instanceof SyncError ? e : new SyncError("internal", e instanceof Error ? e.message : String(e));
      if (err.code !== "network") console.error("sync failed", err);
      this.set({
        state: err.code === "network" ? "offline" : err.code === "unauthorized" ? "unauthorized" : "error",
        error: err.message,
        conflicts: await this.conflictCount(),
      });
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        void this.run();
      }
    }
  }

  private async conflictCount(): Promise<number> {
    const res = await this.db.query<{ n: number }>("SELECT count(*)::int AS n FROM sync_conflict WHERE resolved_at IS NULL");
    return res.rows[0]?.n ?? 0;
  }

  /** Sends one batch; true when there may be more. */
  private async pushBatch(): Promise<boolean> {
    const res = await this.db.query<OutgoingChange>(
      "SELECT mutation_id, entity, row_id, op, patch, hlc FROM sync_outbox ORDER BY hlc, mutation_id LIMIT $1",
      [PUSH_BATCH],
    );
    const changes = res.rows;
    if (!changes.length) return false;
    await this.attachCreatedAt(changes);

    let results;
    try {
      ({ results } = await this.api.push(changes));
    } catch (e) {
      await this.db.query("UPDATE sync_outbox SET attempts = attempts + 1, last_error = $2 WHERE mutation_id = ANY($1::uuid[])", [
        changes.map((c) => c.mutation_id),
        e instanceof Error ? e.message : String(e),
      ]);
      throw e;
    }
    const byId = new Map(changes.map((c) => [c.mutation_id, c]));
    let adopted = false;
    await this.db.transaction(async (tx) => {
      for (const r of results) {
        const c = byId.get(r.mutation_id);
        if (!c) continue;
        if (r.row_id && r.row_id !== c.row_id) {
          // Merged on the server with the same parcel from another device.
          await this.repo.adoptId(tx, c.entity, c.row_id, r.row_id);
          adopted = true;
        }
        if (r.status === "rejected") {
          await tx.query(
            `INSERT INTO sync_conflict (id, mutation_id, entity, row_id, reason, local, remote)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
            [uuidv7(), c.mutation_id, c.entity, c.row_id, r.reason ?? "rejected", JSON.stringify(c.patch), r.remote ? JSON.stringify(r.remote) : null],
          );
        }
        await tx.query("DELETE FROM sync_outbox WHERE mutation_id = $1", [c.mutation_id]);
      }
    });
    // Rows took new ids: the views must re-read them.
    if (adopted) this.on.applied();
    return changes.length === PUSH_BATCH;
  }

  /** The server keeps a new row's creation time from the device. */
  private async attachCreatedAt(changes: OutgoingChange[]): Promise<void> {
    const byEntity = new Map<string, OutgoingChange[]>();
    for (const c of changes) if (c.op === "upsert") byEntity.set(c.entity, [...(byEntity.get(c.entity) ?? []), c]);
    for (const [entity, list] of byEntity) {
      const res = await this.db.query<{ id: string; created_at: Date | string }>(
        `SELECT "id"::text AS id, "created_at" FROM "${entitySpec(entity).table}" WHERE "id"::text = ANY($1::text[])`,
        [list.map((c) => c.row_id)],
      );
      const created = new Map(res.rows.map((r) => [r.id, r.created_at]));
      for (const c of list) {
        const t = created.get(c.row_id);
        if (t) c.created_at = t instanceof Date ? t.toISOString() : String(t);
      }
    }
  }

  private async pullAll(): Promise<void> {
    const res = await this.db.query<{ seq: string | number }>("SELECT seq FROM sync_cursor WHERE stream = $1", [STREAM]);
    let cursor = Number(res.rows[0]?.seq ?? 0);
    const synced = new Set(syncedEntities().map((e) => e.name));
    let applied = 0;
    for (;;) {
      const page = await this.api.pull(cursor);
      await this.db.transaction(async (tx) => {
        for (const change of page.changes) {
          if (!synced.has(change.entity)) continue;
          await tx.query("SAVEPOINT apply_change");
          try {
            if (await this.repo.applyRemote(tx, change)) applied++;
            await tx.query("RELEASE SAVEPOINT apply_change");
          } catch (e) {
            // E.g. the same cadastre number already exists here under another
            // id. Keep it for the user; the rest of the batch goes on.
            await tx.query("ROLLBACK TO SAVEPOINT apply_change");
            await tx.query(
              `INSERT INTO sync_conflict (id, mutation_id, entity, row_id, reason, local, remote)
               VALUES ($1, $1, $2, $3, $4, '{}'::jsonb, $5::jsonb)`,
              [uuidv7(), change.entity, change.row_id, `не вдалося застосувати: ${e instanceof Error ? e.message : String(e)}`, JSON.stringify(change.patch as Row)],
            );
          }
          this.repo.clock.observe(change.hlc);
        }
        await tx.query(
          `INSERT INTO sync_cursor (stream, seq, pulled_at) VALUES ($1, $2, now())
           ON CONFLICT (stream) DO UPDATE SET seq = EXCLUDED.seq, pulled_at = now()`,
          [STREAM, page.last_seq],
        );
      });
      cursor = page.last_seq;
      if (!page.more) break;
    }
    if (applied) this.on.applied();
  }
}

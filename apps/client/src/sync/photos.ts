// Photo transfer, after the data (see engine.ts). Photos are named by the
// SHA-256 of their content, so each file crosses the network once, whichever
// device has it.
// - Upload: every photo the workspace's rows refer to that this device has
//   and has not uploaded yet, with a small preview for other devices.
// - Download, by the device's photo mode: "full" fetches every missing photo,
//   "hybrid" only previews (full photos come when opened), "online" nothing.
// Each run does a bounded amount of work; the next run continues.
import type { PGlite } from "@electric-sql/pglite";

import { thumbKey, type BlobStore, type PhotoMode } from "@/blobs/store";
import { manifest } from "@/lib/manifest";
import { SyncError, type SyncApi } from "./api";

/** Seconds of photo work per sync run, so data changes are not held up. */
const BUDGET_MS = 20_000;
const MISSING_CHUNK = 500;

export interface PhotoProgress {
  /** Photos of this device not on the server yet. */
  toUpload: number;
  /** Photos (or previews, in hybrid mode) not on this device yet. */
  toDownload: number;
  /** Files the server refused; they are retried after a restart. */
  failed: number;
  /** Files (or previews) this run brought to the device. */
  received: number;
  /** Files sent or received in this run. */
  moved: number;
}

/** Hashes of all photos the live rows of the workspace refer to. */
export async function referencedPhotos(db: PGlite): Promise<string[]> {
  const parts: string[] = [];
  for (const e of manifest.entities) {
    if (e.sync.scope !== "workspace") continue;
    for (const f of e.fields.filter((f) => f.blob)) {
      const col = `t."${f.name}"`;
      const live = e.softDelete ? `WHERE t."deleted_at" IS NULL` : "";
      parts.push(
        `SELECT x->>'sha256' AS sha FROM "${e.table}" t
         CROSS JOIN LATERAL jsonb_array_elements(CASE jsonb_typeof(${col}) WHEN 'array' THEN ${col} WHEN 'object' THEN jsonb_build_array(${col}) ELSE '[]'::jsonb END) x ${live}`,
      );
    }
  }
  if (!parts.length) return [];
  const res = await db.query<{ sha: string }>(`SELECT DISTINCT sha FROM (${parts.join(" UNION ALL ")}) s WHERE sha ~ '^[0-9a-f]{64}$' ORDER BY sha`);
  return res.rows.map((r) => r.sha);
}

export class PhotoSync {
  /** Refused by the server in this session: not tried again until restart. */
  private readonly refused = new Set<string>();

  constructor(
    private readonly db: PGlite,
    private readonly blobs: BlobStore,
    private readonly api: SyncApi,
    private readonly makeThumb: (photo: Blob) => Promise<Blob>,
  ) {}

  async run(mode: PhotoMode, budgetMs = BUDGET_MS): Promise<PhotoProgress> {
    const deadline = Date.now() + budgetMs;
    const all = await referencedPhotos(this.db);
    const states = new Map(
      (await this.db.query<{ sha256: string; state: string }>("SELECT sha256, state FROM blob_local")).rows.map((r) => [r.sha256, r.state]),
    );
    const here: string[] = [];
    const absent: string[] = [];
    for (const sha of all) ((await this.blobs.bytes.has(sha)) ? here : absent).push(sha);

    // Upload what only this device may have.
    const toCheck = here.filter((sha) => !["uploaded", "remote"].includes(states.get(sha) ?? "") && !this.refused.has(sha));
    let toUpload = toCheck.length;
    let sent = 0;
    let received = 0;
    for (let i = 0; i < toCheck.length && Date.now() < deadline; i += MISSING_CHUNK) {
      const chunk = toCheck.slice(i, i + MISSING_CHUNK);
      const missing = await this.api.missingBlobs(chunk);
      const originals = new Set(missing.originals);
      const thumbs = new Set(missing.thumbs);
      for (const sha of chunk) {
        if (Date.now() >= deadline) break;
        try {
          const photo = await this.blobs.bytes.get(sha);
          if (!photo) continue;
          if (thumbs.has(sha)) {
            const thumb = (await this.blobs.bytes.get(thumbKey(sha))) ?? (await this.makeThumb(photo));
            await this.api.uploadBlob(sha, thumb, "thumb");
          }
          if (originals.has(sha)) {
            const typed = photo.type ? photo : new Blob([photo], { type: await this.mime(sha) });
            await this.api.uploadBlob(sha, typed, "original");
          }
          await this.db.query(
            `INSERT INTO blob_local (sha256, mime, size, state) VALUES ($1, $2, $3, 'uploaded')
             ON CONFLICT (sha256) DO UPDATE SET state = 'uploaded'`,
            [sha, photo.type || "application/octet-stream", photo.size],
          );
          toUpload--;
          sent++;
        } catch (e) {
          if (refusedByServer(e)) {
            console.warn(`photo ${sha} refused by the server`, e);
            this.refused.add(sha);
            toUpload--;
          } else throw e;
        }
      }
    }

    // Download what this device should keep.
    let toDownload = 0;
    if (mode !== "online") {
      const wanted: string[] = [];
      for (const sha of absent) {
        if (this.refused.has(sha)) continue;
        if (mode === "hybrid" && (await this.blobs.bytes.has(thumbKey(sha)))) continue;
        wanted.push(sha);
      }
      toDownload = wanted.length;
      for (const sha of wanted) {
        if (Date.now() >= deadline) break;
        if (mode === "full") {
          const blob = await this.api.downloadBlob(sha, "original");
          // Not uploaded yet by its device: try again next time.
          if (!blob) continue;
          if (await this.blobs.keep(sha, blob)) {
            toDownload--;
            received++;
          } else this.refused.add(sha);
        } else {
          const thumb = await this.api.downloadBlob(sha, "thumb");
          if (!thumb) continue;
          await this.blobs.bytes.put(thumbKey(sha), thumb);
          toDownload--;
          received++;
        }
      }
    }
    return { toUpload, toDownload, failed: this.refused.size, received, moved: sent + received };
  }

  private async mime(sha: string): Promise<string> {
    const res = await this.db.query<{ mime: string }>("SELECT mime FROM blob_local WHERE sha256 = $1", [sha]);
    return res.rows[0]?.mime ?? "image/jpeg";
  }
}

/** The server looked at the file and said no (type, size, content): retrying will not help. */
function refusedByServer(e: unknown): boolean {
  return e instanceof SyncError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 408 && e.status !== 429;
}

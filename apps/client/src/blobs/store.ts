// Files (photos, plans) kept on the device under their SHA-256. The database
// only stores hashes; bytes live in IndexedDB (browser, PWA, Tauri webview).
// Previews (small JPEGs) are kept under "thumb:<sha256>". With a sync server
// (see sync/photos.ts) a file missing here is fetched from the server; the
// device's photo mode decides whether it is then kept.
import type { PGlite } from "@electric-sql/pglite";

export interface BlobRef {
  sha256: string;
  mime: string;
  size: number;
}

export interface BlobBytes {
  put(key: string, blob: Blob): Promise<void>;
  get(key: string): Promise<Blob | null>;
  has(key: string): Promise<boolean>;
}

/**
 * Which photos this device keeps when a sync server stores them:
 * - full: all photos, downloaded in the background after the data (default);
 * - hybrid: previews of all photos; a full photo when it is opened, then kept;
 * - online: nothing is kept; photos are shown from the server when needed.
 * Photos taken on this device are always kept and uploaded.
 */
export type PhotoMode = "full" | "hybrid" | "online";
export const PHOTO_MODES: PhotoMode[] = ["full", "hybrid", "online"];

/** Reads files from the sync server; null when it does not have them. */
export interface RemoteBlobs {
  original(sha256: string): Promise<Blob | null>;
  thumb(sha256: string): Promise<Blob | null>;
}

export const thumbKey = (sha256: string) => `thumb:${sha256}`;

export async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export class BlobStore {
  private remote: RemoteBlobs | null = null;
  private mode: PhotoMode = "full";
  /** One download per file at a time. */
  private readonly inflight = new Map<string, Promise<Blob | null>>();

  constructor(
    private readonly db: PGlite,
    readonly bytes: BlobBytes,
  ) {}

  /** Connects to (or, with null, disconnects from) the sync server's files. */
  setRemote(remote: RemoteBlobs | null, mode: PhotoMode = "full"): void {
    this.remote = remote;
    this.mode = mode;
  }

  /** Stores a file that came from the server; its content must match its name. */
  async keep(sha256: string, blob: Blob): Promise<boolean> {
    if ((await sha256Hex(blob)) !== sha256) return false;
    await this.bytes.put(sha256, blob);
    await this.db.query(
      `INSERT INTO blob_local (sha256, mime, size, state) VALUES ($1, $2, $3, 'remote') ON CONFLICT (sha256) DO NOTHING`,
      [sha256, blob.type || "application/octet-stream", blob.size],
    );
    return true;
  }

  private once(key: string, load: () => Promise<Blob | null>): Promise<Blob | null> {
    let p = this.inflight.get(key);
    if (!p) {
      p = load().finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  /** Stores a file once per content; returns its reference. */
  async add(blob: Blob): Promise<BlobRef> {
    const sha256 = await sha256Hex(blob);
    const mime = blob.type || "application/octet-stream";
    await this.bytes.put(sha256, blob);
    await this.db.query(
      `INSERT INTO blob_local (sha256, mime, size) VALUES ($1, $2, $3) ON CONFLICT (sha256) DO NOTHING`,
      [sha256, mime, blob.size],
    );
    return { sha256, mime, size: blob.size };
  }

  /** The full file: from this device, else from the server. */
  async get(sha256: string): Promise<Blob | null> {
    const local = await this.bytes.get(sha256);
    if (local || !this.remote) return local;
    const remote = this.remote;
    return this.once(sha256, async () => {
      const blob = await remote.original(sha256).catch(() => null);
      if (blob && this.mode !== "online" && !(await this.keep(sha256, blob))) return null;
      return blob;
    });
  }

  /** A picture for a thumbnail: the preview if there is one, else the full file. */
  async preview(sha256: string): Promise<Blob | null> {
    const local = (await this.bytes.get(thumbKey(sha256))) ?? (await this.bytes.get(sha256));
    if (local || !this.remote) return local;
    const remote = this.remote;
    const thumb = await this.once(thumbKey(sha256), async () => {
      const blob = await remote.thumb(sha256).catch(() => null);
      if (blob && this.mode !== "online") await this.bytes.put(thumbKey(sha256), blob);
      return blob;
    });
    return thumb ?? this.get(sha256);
  }
}

/** IndexedDB-backed byte storage. */
export function indexedDbBytes(dbName = "platlot-blobs"): BlobBytes {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore("blobs");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  let dbPromise: Promise<IDBDatabase> | null = null;
  const store = async (mode: IDBTransactionMode) => {
    dbPromise ??= open();
    return (await dbPromise).transaction("blobs", mode).objectStore("blobs");
  };
  const done = <T>(req: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  return {
    async put(key, blob) {
      await done((await store("readwrite")).put(blob, key));
    },
    async get(key) {
      return ((await done((await store("readonly")).get(key))) as Blob | undefined) ?? null;
    },
    async has(key) {
      return (await done((await store("readonly")).count(key))) > 0;
    },
  };
}

/** In-memory byte storage, for tests. */
export function memoryBytes(): BlobBytes & { size(): number } {
  const map = new Map<string, Blob>();
  return {
    async put(sha, blob) {
      map.set(sha, blob);
    },
    async get(sha) {
      return map.get(sha) ?? null;
    },
    async has(key) {
      return map.has(key);
    },
    size: () => map.size,
  };
}

/** Shrinks an image to at most maxSide pixels and re-encodes it as JPEG. */
export async function compressImage(file: Blob, maxSide = 1600, quality = 0.82): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.convertToBlob({ type: "image/jpeg", quality });
}

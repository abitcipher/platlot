// Files (photos, plans) kept on the device under their SHA-256. The database
// only stores hashes; bytes live in IndexedDB (browser, PWA, Tauri webview).
import type { PGlite } from "@electric-sql/pglite";

export interface BlobRef {
  sha256: string;
  mime: string;
  size: number;
}

export interface BlobBytes {
  put(sha256: string, blob: Blob): Promise<void>;
  get(sha256: string): Promise<Blob | null>;
}

export async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export class BlobStore {
  constructor(
    private readonly db: PGlite,
    private readonly bytes: BlobBytes,
  ) {}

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

  get(sha256: string): Promise<Blob | null> {
    return this.bytes.get(sha256);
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
    async put(sha256, blob) {
      await done((await store("readwrite")).put(blob, sha256));
    },
    async get(sha256) {
      return ((await done((await store("readonly")).get(sha256))) as Blob | undefined) ?? null;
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

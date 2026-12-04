import { describe, expect, it } from "vitest";

import { BlobStore, memoryBytes, sha256Hex, thumbKey, type PhotoMode } from "@/blobs/store";
import { settlementId, testDb } from "@/db/__tests__/testdb";
import { uuidv7 } from "@/db/ids";
import { SyncError, type BlobKind, type SyncApi } from "./api";
import { PhotoSync, referencedPhotos } from "./photos";

/** A server keeping files in memory, like crates/server/src/blobs.rs. */
function fakeServer() {
  const files = new Map<string, Blob>();
  const k = (sha: string, kind: BlobKind) => `${kind}:${sha}`;
  const uploads: string[] = [];
  const api = {
    async missingBlobs(shas: string[]) {
      return { originals: shas.filter((s) => !files.has(k(s, "original"))), thumbs: shas.filter((s) => !files.has(k(s, "thumb"))) };
    },
    async uploadBlob(sha: string, blob: Blob, kind: BlobKind) {
      if (kind === "original" && blob.type === "application/pdf") throw new SyncError("bad_request", "type", 400);
      uploads.push(k(sha, kind));
      files.set(k(sha, kind), blob);
    },
    async downloadBlob(sha: string, kind: BlobKind) {
      return files.get(k(sha, kind)) ?? null;
    },
  };
  return { files, uploads, api: api as unknown as SyncApi };
}

async function device(server: ReturnType<typeof fakeServer>) {
  const t = await testDb();
  const bytes = memoryBytes();
  const blobs = new BlobStore(t.db, bytes);
  const photos = new PhotoSync(t.db, blobs, server.api, async () => new Blob(["thumb"], { type: "image/jpeg" }));
  const parcel = async (shas: string[], cadastre = "3221289000:04:006:0007") =>
    t.repo.save("parcel", {
      admin_unit_id: await settlementId(t.db, "Бровари"),
      cadastre_number: cadastre,
      area_ha: 1,
      ownership_form_id: "private",
      land_category_id: "agricultural",
      purpose_id: "01.01",
      currency: "USD",
      owner_name: "Власник",
      photos: shas.map((sha256) => ({ sha256, mime: "image/jpeg", caption: null })),
    });
  return { ...t, bytes, blobs, photos, parcel, run: (mode: PhotoMode = "full") => photos.run(mode) };
}

const photo = (text: string) => new Blob([text], { type: "image/jpeg" });

describe("photo sync", () => {
  it("finds the photos live rows refer to", async () => {
    const server = fakeServer();
    const a = await device(server);
    const p = await a.parcel(["a".repeat(64), "b".repeat(64)]);
    await a.parcel(["b".repeat(64)], "3221289000:04:006:0008");
    expect(await referencedPhotos(a.db)).toEqual(["a".repeat(64), "b".repeat(64)]);
    await a.repo.remove("parcel", p.row.id);
    expect(await referencedPhotos(a.db)).toEqual(["b".repeat(64)]);
  });

  it("uploads each photo once with a preview; other devices get it by mode", async () => {
    const server = fakeServer();
    const a = await device(server);
    const ref = await a.blobs.add(photo("photo one"));
    await a.parcel([ref.sha256]);

    expect(await a.run()).toMatchObject({ toUpload: 0, moved: 1 });
    expect(server.uploads).toEqual([`thumb:${ref.sha256}`, `original:${ref.sha256}`]);
    expect(await a.run()).toMatchObject({ toUpload: 0, moved: 0 });
    expect(server.uploads).toHaveLength(2);

    // A full copy downloads the photo.
    const b = await device(server);
    await b.parcel([ref.sha256]);
    expect(await b.run("full")).toMatchObject({ toDownload: 0, received: 1 });
    expect(await b.bytes.has(ref.sha256)).toBe(true);
    expect(server.uploads).toHaveLength(2);

    // Hybrid keeps only the preview; opening the photo fetches and keeps it.
    const c = await device(server);
    await c.parcel([ref.sha256]);
    c.blobs.setRemote({ original: (s) => server.api.downloadBlob(s, "original"), thumb: (s) => server.api.downloadBlob(s, "thumb") }, "hybrid");
    expect(await c.run("hybrid")).toMatchObject({ toDownload: 0, received: 1 });
    expect([await c.bytes.has(thumbKey(ref.sha256)), await c.bytes.has(ref.sha256)]).toEqual([true, false]);
    expect(await (await c.blobs.get(ref.sha256))?.text()).toBe("photo one");
    expect(await c.bytes.has(ref.sha256)).toBe(true);

    // Online keeps nothing.
    const d = await device(server);
    await d.parcel([ref.sha256]);
    d.blobs.setRemote({ original: (s) => server.api.downloadBlob(s, "original"), thumb: (s) => server.api.downloadBlob(s, "thumb") }, "online");
    expect(await d.run("online")).toMatchObject({ toDownload: 0, received: 0 });
    expect(await (await d.blobs.preview(ref.sha256))?.text()).toBe("thumb");
    expect(d.bytes.size()).toBe(0);
  });

  it("waits for photos not uploaded yet, and skips ones the server refuses", async () => {
    const server = fakeServer();
    const a = await device(server);
    const bad = await a.blobs.add(new Blob(["%PDF"], { type: "application/pdf" }));
    const missing = await sha256Hex(photo("on another phone"));
    await a.parcel([bad.sha256, missing]);
    expect(await a.run()).toMatchObject({ toUpload: 0, toDownload: 1, failed: 1 });
    // The preview went up before the original was refused; nothing more is tried.
    server.uploads.length = 0;
    expect(await a.run()).toMatchObject({ toDownload: 1, failed: 1, moved: 0 });
    expect(server.uploads).toEqual([]);
  });

  it("does not keep a download that does not match its name", async () => {
    const server = fakeServer();
    const b = await device(server);
    const sha = await sha256Hex(photo("real"));
    server.files.set(`original:${sha}`, photo("forged"));
    await b.parcel([sha]);
    expect(await b.run()).toMatchObject({ received: 0, failed: 1 });
    expect(await b.bytes.has(sha)).toBe(false);
  });
});

describe("uuidv7", () => {
  it("keeps increasing within one millisecond", () => {
    const ids = Array.from({ length: 2000 }, () => uuidv7(1_700_000_000_000));
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

import { describe, expect, it } from "vitest";

import { settlementId, testDb } from "@/db/__tests__/testdb";
import type { RemoteChange } from "@/db/repository";

const hlc = (ms: number, node = "srv") => `${String(ms).padStart(13, "0")}:0000:${node}`;
const ID = "01900000-0000-7000-8000-000000000001";

async function setup() {
  const t = await testDb();
  const full = {
    id: ID,
    admin_unit_id: await settlementId(t.db, "Бровари"),
    cadastre_number: "3221289000:04:006:0007",
    area_ha: 1.5,
    ownership_form_id: "private",
    land_category_id: "agricultural",
    purpose_id: "01.01",
    owner_name: "Руслан Павленко",
    currency: "USD",
    owner_phones: [],
    photos: [],
    purpose_change_planned: false,
    created_at: "2026-01-02T03:04:05.000Z",
  };
  let seq = 0;
  const apply = (op: RemoteChange["op"], patch: Record<string, unknown>, at: number) =>
    t.db.transaction((tx) => t.repo.applyRemote(tx, { seq: ++seq, entity: "parcel", row_id: ID, op, patch, hlc: hlc(at) }));
  return { ...t, full, apply };
}

describe("applying pulled changes", () => {
  it("creates a new row with its creation time, outside the outbox", async () => {
    const { repo, full, apply } = await setup();
    expect(await apply("upsert", full, 1000)).toBe(true);
    const row = await repo.get("parcel", ID);
    expect(row).toMatchObject({ owner_name: "Руслан Павленко", area_ha: 1.5, created_at: "2026-01-02T03:04:05.000Z" });
    expect(await repo.pendingChanges()).toBe(0);
  });

  it("takes a field only when it is newer than this device's value", async () => {
    const { repo, full, apply } = await setup();
    await apply("upsert", full, 1000);
    // A local edit at "now" is newer than anything stamped in 1970.
    await repo.save("parcel", { ...(await repo.get("parcel", ID)), price_total: 5000 });
    expect(await apply("upsert", { price_total: 7000, owner_name: "Інший" }, 2000)).toBe(true);
    const row = await repo.get("parcel", ID);
    expect(row).toMatchObject({ price_total: 5000, owner_name: "Інший" });
    // The same change again does nothing.
    expect(await apply("upsert", { owner_name: "Інший" }, 2000)).toBe(false);
  });

  it("deletes, and brings back only with a newer full save", async () => {
    const { repo, full, apply } = await setup();
    await apply("upsert", full, 1000);
    await apply("delete", { _deleted: true }, 2000);
    expect(await repo.list("parcel")).toHaveLength(0);
    expect(await apply("upsert", { _deleted: false }, 1500)).toBe(false);
    expect(await apply("upsert", { ...full, _deleted: false }, 3000)).toBe(true);
    expect(await repo.list("parcel")).toHaveLength(1);
  });

  it("keeps a local restore when an older deletion arrives", async () => {
    const { repo, full, apply } = await setup();
    await apply("upsert", full, 1000);
    await repo.remove("parcel", ID);
    await repo.save("parcel", { ...full, created_at: undefined });
    expect(await apply("delete", { _deleted: true }, 2000)).toBe(false);
    expect(await repo.list("parcel")).toHaveLength(1);
  });
});

describe("the same parcel on two devices", () => {
  it("takes the server's id when a pulled parcel has a local twin, and offers follow", async () => {
    const { db, repo, full, apply } = await setup();
    // This device has its own copy (own id) and an offer that lists it.
    const { id: _ignored, created_at: _c, ...fields } = full;
    const mine = await repo.save("parcel", fields);
    const offer = await repo.save("offer", { title: "Пропозиція", parcel_ids: [mine.row.id] });
    await db.query("DELETE FROM sync_outbox");

    expect(await apply("upsert", full, 1000)).toBe(true);
    const parcels = await repo.list("parcel");
    expect(parcels.map((p) => p.id)).toEqual([ID]);
    expect((await repo.get("offer", offer.row.id))?.parcel_ids).toEqual([ID]);
    const queued = await db.query<{ entity: string; patch: Record<string, unknown> }>("SELECT entity, patch FROM sync_outbox");
    expect(queued.rows).toEqual([{ entity: "offer", patch: { parcel_ids: [ID] } }]);
  });

  it("queues everything again with each field's own clock", async () => {
    const { db, repo, full, apply } = await setup();
    await apply("upsert", full, 1000);
    await apply("upsert", { owner_name: "Інший" }, 2000);
    await apply("delete", { _deleted: true }, 3000);
    expect(await repo.queueEverything()).toBe(1);
    const q = await db.query<{ op: string; hlc: string; patch: Record<string, unknown> }>("SELECT op, hlc, patch FROM sync_outbox ORDER BY mutation_id");
    expect(q.rows.map((r) => [r.op, r.hlc.slice(0, 13), Object.keys(r.patch).length > 5 ? "all" : Object.keys(r.patch)])).toEqual([
      ["upsert", "0000000001000", "all"],
      ["upsert", "0000000002000", ["owner_name"]],
      ["delete", "0000000003000", []],
    ]);
  });
});

import { describe, expect, it } from "vitest";

import { bootstrap } from "../database";
import { formatHlc, HlcClock, parseHlc } from "../hlc";
import { ValidationError } from "../validation";
import { SQL, settlementId, testDb } from "./testdb";

async function parcel(db: Parameters<typeof settlementId>[0], extra: Record<string, unknown> = {}) {
  return {
    admin_unit_id: await settlementId(db, "Бровари"),
    cadastre_number: "3221289000:04:006:0007",
    area_ha: 1.5067,
    ownership_form_id: "private",
    land_category_id: "agricultural",
    purpose_id: "01.01",
    owner_name: "Руслан Павленко",
    ...extra,
  };
}

describe("bootstrap", () => {
  it("creates the schema, seeds references and a personal workspace once", async () => {
    const { db, device } = await testDb();
    const again = await bootstrap(db, SQL);
    expect(again).toEqual(device);
    const counts = await db.query<{ t: string; n: number }>(`
      SELECT 'admin_unit' t, count(*)::int n FROM ref_admin_unit UNION ALL
      SELECT 'purpose', count(*)::int FROM ref_land_purpose UNION ALL
      SELECT 'workspace', count(*)::int FROM workspace`);
    expect(Object.fromEntries(counts.rows.map((r) => [r.t, r.n]))).toEqual({
      admin_unit: 992,
      purpose: 117,
      workspace: 1,
    });
  });
});

describe("Repository", () => {
  it("saves a parcel with defaults and queues the whole row", async () => {
    const { db, repo } = await testDb();
    const { row, created, changed } = await repo.save("parcel", await parcel(db));
    expect(created).toBe(true);
    expect(row).toMatchObject({ area_ha: 1.5067, currency: "USD", photos: [], purpose_change_planned: false });
    expect(changed).toContain("cadastre_number");
    const outbox = await db.query<{ op: string; patch: Record<string, unknown> }>("SELECT op, patch FROM sync_outbox");
    expect(outbox.rows).toHaveLength(1);
    expect(outbox.rows[0]!.op).toBe("upsert");
    expect(outbox.rows[0]!.patch.owner_name).toBe("Руслан Павленко");
  });

  it("queues only changed fields and stamps them with a newer clock", async () => {
    const { db, repo } = await testDb();
    const first = await repo.save("parcel", await parcel(db));
    const second = await repo.save("parcel", { ...first.row, price_per_sotka: 1700, price_total: 256139 });
    expect(second.changed.sort()).toEqual(["price_per_sotka", "price_total"]);
    const noop = await repo.save("parcel", second.row);
    expect(noop.changed).toEqual([]);

    const res = await db.query<{ patch: Record<string, unknown>; hlc: string }>(
      "SELECT patch, hlc FROM sync_outbox ORDER BY created_at, hlc",
    );
    expect(res.rows).toHaveLength(2);
    expect(Object.keys(res.rows[1]!.patch).sort()).toEqual(["price_per_sotka", "price_total"]);
    expect(res.rows[1]!.hlc > res.rows[0]!.hlc).toBe(true);
    const hlc = await db.query<{ h: Record<string, string> }>("SELECT _hlc h FROM parcel");
    expect(hlc.rows[0]!.h.price_total).toBe(res.rows[1]!.hlc);
    expect(hlc.rows[0]!.h.owner_name).toBe(res.rows[0]!.hlc);
  });

  it("rejects invalid rows with field-level errors and writes nothing", async () => {
    const { db, repo } = await testDb();
    const bad = await parcel(db, { cadastre_number: "12345", area_ha: -1, currency: "GBP" });
    const err = await repo.save("parcel", bad).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    const fields = (err as ValidationError).violations.map((v) => v.field).sort();
    expect(fields).toEqual(["area_ha", "cadastre_number", "currency"]);
    expect(await repo.pendingChanges()).toBe(0);
  });

  it("reports a duplicate cadastral number on that field", async () => {
    const { db, repo } = await testDb();
    await repo.save("parcel", await parcel(db));
    const err = await repo.save("parcel", await parcel(db)).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).violations).toEqual([
      expect.objectContaining({ field: "cadastre_number", keyword: "unique" }),
    ]);
  });

  it("soft-deletes, hides the row and queues a delete; the number can be reused", async () => {
    const { db, repo } = await testDb();
    const { row } = await repo.save("parcel", await parcel(db));
    await repo.remove("parcel", row.id);
    expect(await repo.list("parcel")).toEqual([]);
    expect(await repo.list("parcel", { includeDeleted: true })).toHaveLength(1);
    const ops = await db.query<{ op: string }>("SELECT op FROM sync_outbox ORDER BY hlc");
    expect(ops.rows.map((r) => r.op)).toEqual(["upsert", "delete"]);
    await expect(repo.save("parcel", await parcel(db))).resolves.toMatchObject({ created: true });
  });

  it("refuses to edit reference data locally", async () => {
    const { repo } = await testDb();
    await expect(repo.save("land_category", { id: "x", name: { uk: "x" }, sort: 1 })).rejects.toThrow(/reference data/);
  });
});

describe("HlcClock", () => {
  it("is monotonic even when the wall clock stands still or goes back", () => {
    let now = 1000;
    const clock = new HlcClock("a", () => now);
    const t1 = clock.tick();
    const t2 = clock.tick();
    now = 500;
    const t3 = clock.tick();
    expect([t1, t2, t3]).toEqual([...[t1, t2, t3]].sort());
    expect(new Set([t1, t2, t3]).size).toBe(3);
  });

  it("moves past timestamps observed from other nodes", () => {
    const clock = new HlcClock("a", () => 1000);
    const remote = formatHlc({ wall: 5000, counter: 3, node: "b" });
    clock.observe(remote);
    const next = clock.tick();
    expect(next > remote).toBe(true);
    expect(parseHlc(next)).toMatchObject({ wall: 5000, node: "a" });
  });
});

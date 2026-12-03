import { describe, expect, it } from "vitest";

import { BlobStore, memoryBytes } from "@/blobs/store";
import { testDb } from "@/db/__tests__/testdb";
import { loadRefs } from "@/db/refs";
import { importPrototypeBackup, type PrototypeRecord } from "./prototype";

const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const base: PrototypeRecord = {
  createdAt: Date.UTC(2026, 10, 30),
  raion: "Броварський район",
  hromada: "Броварська міська",
  settlement: "м. Бровари",
  cadastre: "3221289000:04:006:0007",
  area: 1.5067,
  ownership: "Приватна власність",
  category: "Землі сільськогосподарського призначення",
  purposeSection: "01. Землі сільськогосподарського призначення",
  purposeCode: "01.01 — Для ведення товарного сільськогосподарського виробництва",
  purposeChangeFlag: true,
  targetPurposeCode: "11.02 — Для розміщення та експлуатації основних, підсобних і допоміжних будівель та споруд",
  owner: "Руслан Павленко",
  contacts: "+380504629382",
  priceSotka: 1700,
  totalPrice: 256139,
  link: "https://kadastr.live/parcel/3221289000:04:006:0007",
  photos: [{ dataUrl: PIXEL, caption: "Схема" }, { dataUrl: PIXEL, caption: "Та сама" }],
};

async function setup() {
  const t = await testDb();
  const bytes = memoryBytes();
  return { ...t, bytes, deps: { repo: t.repo, refs: await loadRefs(t.db), blobs: new BlobStore(t.db, bytes) } };
}

describe("importPrototypeBackup", () => {
  it("maps names to references, keeps prices, photos and dates", async () => {
    const { deps, repo, bytes } = await setup();
    const report = await importPrototypeBackup([base], deps);
    expect(report).toEqual({ imported: 1, skipped: [], warnings: [] });

    const [row] = await repo.list("parcel");
    expect(row).toMatchObject({
      purpose_id: "01.01",
      target_purpose_id: "11.02",
      purpose_change_planned: true,
      ownership_form_id: "private",
      land_category_id: "agricultural",
      owner_phone: "+380504629382",
      price_total: 256139,
      created_at: "2026-11-30T00:00:00.000Z",
    });
    expect(deps.refs.get("admin_unit")!.byId.get(row!.admin_unit_id as string)!.name!.uk).toBe("Бровари");
    // Two photos with identical bytes: two references, one stored file.
    expect(row!.photos).toHaveLength(2);
    expect(bytes.size()).toBe(1);
  });

  it("keeps an unknown settlement as custom text under its hromada", async () => {
    const { deps, repo } = await setup();
    const report = await importPrototypeBackup([{ ...base, settlement: "с. Нове Поселення" }], deps);
    expect(report.imported).toBe(1);
    expect(report.warnings).toHaveLength(1);
    const [row] = await repo.list("parcel");
    expect(row!.settlement_custom).toBe("с. Нове Поселення");
    expect(deps.refs.get("admin_unit")!.byId.get(row!.admin_unit_id as string)!.level).toBe("hromada");
  });

  it("handles Kyiv districts and hromadas with a disambiguation suffix", async () => {
    const { deps } = await setup();
    const report = await importPrototypeBackup(
      [
        { ...base, raion: "м. Київ", hromada: "Голосіївський район", settlement: "с-ще Конча-Заспа", cadastre: "8000000000:90:001:0001" },
        { ...base, raion: "Фастівський район", hromada: "Калинівська селищна (Фастівський р-н)", settlement: "с. Варовичі", cadastre: "3224900000:01:001:0001" },
      ],
      deps,
    );
    expect(report).toMatchObject({ imported: 2, skipped: [] });
  });

  it("skips duplicates and unknown references with a reason, moves free-text contacts to the comment", async () => {
    const { deps, repo } = await setup();
    const report = await importPrototypeBackup(
      [
        { ...base, contacts: "Вадим, дзвонити після 18:00" },
        base,
        { ...base, cadastre: "3221289000:04:006:0008", raion: "Невідомий район" },
      ],
      deps,
    );
    expect(report.imported).toBe(1);
    expect(report.skipped.map((s) => s.index)).toEqual([1, 2]);
    expect(report.skipped[0]!.reason).toMatch(/cadastre_number: вже існує/);
    expect(report.skipped[1]!.reason).toMatch(/район/);
    const [row] = await repo.list("parcel");
    expect(row!.owner_phone).toBeNull();
    expect(row!.internal_comment).toBe("Контакти: Вадим, дзвонити після 18:00");
  });
});

import i18next from "i18next";
import { describe, expect, it } from "vitest";

import { BlobStore, memoryBytes } from "@/blobs/store";
import { testDb } from "@/db/__tests__/testdb";
import { loadRefs } from "@/db/refs";
import type { GridSpec } from "@/grid/model";
import { importSummary } from "@/features/DataTransfer";
import { niceStep, sliderScale } from "@/grid/RangeFilters";
import { restorePrefs, DEFAULT_PREFS } from "@/settings/prefs";
import en from "@schemas/i18n/en.json";
import uk from "@schemas/i18n/uk.json";
import gridJson from "@schemas/ui/parcel.grid.json";
import { buildJsonBackup, buildSqlBackup, checkSqlImport, restoreRows, rowsFromSql } from "./backup";
import { csvRecords, headerMap, parseCsv, parseCsvNumber } from "./csv";
import { importRecords } from "./prototype";

const grid = gridJson as GridSpec;

async function setup() {
  const t = await testDb();
  const bytes = memoryBytes();
  return { ...t, deps: { repo: t.repo, refs: await loadRefs(t.db), blobs: new BlobStore(t.db, bytes) } };
}

async function translators() {
  const i = i18next.createInstance();
  await i.init({ resources: { uk: { translation: uk }, en: { translation: en } }, lng: "uk", keySeparator: false, interpolation: { prefix: "{", suffix: "}" } });
  return [i.getFixedT("uk"), i.getFixedT("en")];
}

const parcel = {
  admin_unit_id: undefined as string | undefined,
  cadastre_number: "3221289000:04:006:0007",
  area_ha: 1.5067,
  ownership_form_id: "private",
  land_category_id: "agricultural",
  purpose_id: "01.01",
  purpose_change_planned: true,
  purpose_change_note: "ДПТ на погодженні; 'лапки'",
  owner_name: "Руслан",
  owner_phones: ["+380504629382", "+380671234567"],
  price_total: 256139.5,
};

describe("CSV", () => {
  it("parses quotes, separators and numbers", () => {
    expect(parseCsv('﻿a;b\r\n"x;1";"он ""так"""\r\n\r\n')).toEqual([["a", "b"], ["x;1", 'он "так"']]);
    expect(parseCsv("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsvNumber("689 925 USD")).toBe(689925);
    expect(parseCsvNumber("11,9987")).toBe(11.9987);
    expect(parseCsvNumber("")).toBeUndefined();
  });

  it("reads the table export back, in Ukrainian or English headers", async () => {
    const { deps, repo } = await setup();
    const ts = await translators();
    const csv = [
      "Район;Громада / район Києва;Населений пункт;Кадастровий номер;Площа, га;Форма власності;Категорія земель;Вид цільового призначення;Планується зміна призначення;Телефони;Ціна загальна;owner_name;Зайве",
      "Броварський район;Броварська міська;Бровари;3221289000:04:006:0007;1,5067;Приватна власність;Землі сільськогосподарського призначення;01.01 — Для ведення товарного сільськогосподарського виробництва;Так | → 11.02 — Для розміщення | ДПТ на погодженні;+380504629382, +380671234567;256139;Руслан;x",
    ].join("\r\n");
    const { records, unknown } = csvRecords(parseCsv(csv), headerMap(grid, ts));
    expect(unknown).toEqual(["Зайве"]);
    const report = await importRecords(records, deps);
    expect(report.skipped.map((x) => x.reason)).toEqual([]);
    const [row] = await repo.list("parcel");
    expect(row).toMatchObject({
      area_ha: 1.5067,
      purpose_change_planned: true,
      purpose_change_note: "ДПТ на погодженні",
      target_purpose_id: "11.02",
      owner_phones: ["+380504629382", "+380671234567"],
      price_total: 256139,
    });
    const english = csvRecords(parseCsv("Cadastral number;Form of ownership\n1;Private property"), headerMap(grid, ts));
    expect(english.unknown).toEqual([]);
  });
});

describe("backups", () => {
  it("round-trips parcels through SQL without touching other tables", async () => {
    const { db, deps, repo } = await setup();
    const unit = deps.refs.get("admin_unit")!.rows.find((r) => r.level === "city")!;
    await repo.save("parcel", { ...parcel, admin_unit_id: unit.id });
    const sql = await buildSqlBackup(repo);
    expect(checkSqlImport(sql)).toBeNull();

    const fresh = await setup();
    const rows = await rowsFromSql(fresh.db, sql);
    const report = await restoreRows(rows, fresh.deps);
    expect(report).toMatchObject({ imported: 1, updated: 0, skipped: [] });
    const [copy] = await fresh.repo.list("parcel");
    expect(copy).toMatchObject({ ...parcel, admin_unit_id: unit.id });
    // Importing the same file again changes nothing.
    expect(await restoreRows(await rowsFromSql(fresh.db, sql), fresh.deps)).toMatchObject({ imported: 0, updated: 0, unchanged: 1 });
    expect((await db.query("SELECT to_regnamespace('platlot_import') AS s")).rows[0]).toEqual({ s: null });
  });

  it("refuses SQL that does anything but insert into exported tables", () => {
    expect(checkSqlImport("BEGIN; INSERT INTO \"parcel\" (\"id\") VALUES ('a; DROP TABLE x'); COMMIT;")).toBeNull();
    expect(checkSqlImport("DROP TABLE parcel;")).not.toBeNull();
    expect(checkSqlImport("INSERT INTO ui_setting (id) VALUES ('x');")).not.toBeNull();
    expect(checkSqlImport("INSERT INTO parcel (id) SELECT id FROM workspace;")).not.toBeNull();
    expect(checkSqlImport("DO $$ BEGIN END $$;")).not.toBeNull();
  });

  it("restores a JSON backup with its photos", async () => {
    const { deps, repo } = await setup();
    const unit = deps.refs.get("admin_unit")!.rows.find((r) => r.level === "city")!;
    const photo = await deps.blobs.add(new Blob(["png"], { type: "image/png" }));
    await repo.save("parcel", { ...parcel, admin_unit_id: unit.id, photos: [{ sha256: photo.sha256, mime: "image/png" }] });
    const backup = await buildJsonBackup(repo, deps.blobs);
    expect(Object.keys(backup.blobs ?? {})).toEqual([photo.sha256]);

    const fresh = await setup();
    const report = await restoreRows(JSON.parse(JSON.stringify(backup.entities)), fresh.deps, backup.blobs);
    expect(report).toMatchObject({ imported: 1, warnings: [] });
    expect(await fresh.deps.blobs.get(photo.sha256)).not.toBeNull();
  });
});

describe("interface preferences", () => {
  it("keeps valid keys and drops the rest", () => {
    expect(restorePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(restorePrefs({ editor: "dialog", stats: "nope", toolbar: "menu", extra: 1 })).toEqual({ ...DEFAULT_PREFS, editor: "dialog", toolbar: "menu" });
  });
});

describe("slider scale", () => {
  it("uses round steps covering the data", () => {
    expect(niceStep(100)).toBe(1);
    expect(niceStep(11.88)).toBe(0.2);
    expect(sliderScale([0.12, 11.9987])).toEqual({ min: 0, max: 12, step: 0.2 });
    expect(sliderScale([5, 5])).toEqual({ min: 5, max: 6, step: 1 });
  });
});

describe("import summary", () => {
  it("lists only non-zero counts and does not call up-to-date records skipped", async () => {
    const [uk] = await translators();
    const issue = { index: 0, cadastre: "", reason: "" };
    expect(importSummary(uk!, { imported: 0, unchanged: 26, skipped: [], warnings: [] })).toBe("Усі записи (26) уже актуальні — нічого не змінено.");
    expect(importSummary(uk!, { imported: 2, updated: 1, unchanged: 23, skipped: [issue], warnings: [] })).toBe(
      "Імпортовано: 2, оновлено: 1, уже актуальні: 23, пропущено: 1.",
    );
    expect(importSummary(uk!, { imported: 0, skipped: [], warnings: [] })).toBe("У файлі немає записів для імпорту.");
  });
});

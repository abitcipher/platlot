import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { PGlite } from "@electric-sql/pglite";

import { bootstrap } from "../database";
import { HlcClock } from "../hlc";
import { Repository } from "../repository";

const generated = resolve(import.meta.dirname, "../../../../../generated/sql");
export const SQL = {
  schema: readFileSync(resolve(generated, "client.sql"), "utf8"),
  seed: readFileSync(resolve(generated, "seed.sql"), "utf8"),
};

export async function testDb() {
  const db = await PGlite.create();
  const device = await bootstrap(db, SQL);
  const clock = new HlcClock(device.nodeId);
  return { db, device, clock, repo: new Repository(db, device.workspaceId, clock) };
}

export async function settlementId(db: PGlite, ukName: string): Promise<string> {
  const res = await db.query<{ id: string }>(
    "SELECT id FROM ref_admin_unit WHERE level = 'settlement' AND name->>'uk' = $1 LIMIT 1",
    [ukName],
  );
  if (!res.rows[0]) throw new Error(`no settlement ${ukName}`);
  return res.rows[0].id;
}

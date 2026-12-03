// Opens the local PostgreSQL (PGlite), applies the generated schema and
// reference seeds when the schema version changed, and prepares the device.
import type { PGlite, PGliteInterface } from "@electric-sql/pglite";

import { manifest } from "@/lib/manifest";
import { uuidv7 } from "./ids";

export interface DeviceInfo {
  /** Stable id of this installation; part of every HLC timestamp. */
  nodeId: string;
  /** Workspace new rows go to. Starts as the personal workspace. */
  workspaceId: string;
}

export interface BootstrapSql {
  schema: string;
  seed: string;
}

export async function currentSchemaVersion(db: PGliteInterface): Promise<string | null> {
  const exists = await db.query<{ t: string | null }>("SELECT to_regclass('schema_meta')::text AS t");
  if (!exists.rows[0]?.t) return null;
  const res = await db.query<{ value: string }>("SELECT value FROM schema_meta WHERE key = 'version'");
  return res.rows[0]?.value ?? null;
}

async function meta(db: PGliteInterface, key: string): Promise<string | null> {
  const res = await db.query<{ value: string }>("SELECT value FROM schema_meta WHERE key = $1", [key]);
  return res.rows[0]?.value ?? null;
}

async function setMeta(db: PGliteInterface, key: string, value: string): Promise<void> {
  await db.query(
    "INSERT INTO schema_meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [key, value],
  );
}

export async function bootstrap(db: PGlite, sql: BootstrapSql): Promise<DeviceInfo> {
  if ((await currentSchemaVersion(db)) !== manifest.version) {
    await db.exec(sql.schema);
    await db.exec(sql.seed);
  }

  let nodeId = await meta(db, "device.node");
  if (!nodeId) {
    // Short random id: unique enough per installation, keeps HLC strings compact.
    nodeId = uuidv7().replaceAll("-", "").slice(-12);
    await setMeta(db, "device.node", nodeId);
  }

  let workspaceId = await meta(db, "device.workspace");
  if (!workspaceId) {
    workspaceId = uuidv7();
    await db.query("INSERT INTO workspace (id, name, personal) VALUES ($1, $2, true)", [workspaceId, "Personal"]);
    await setMeta(db, "device.workspace", workspaceId);
  }
  return { nodeId, workspaceId };
}

// Whole-database backups of the user's data (parcels and offers):
// - JSON: rows plus photo files, for a full restore on another device;
// - SQL: INSERT statements (PostgreSQL), without photo files.
// Imports go through the repository, so rows are validated and queued for sync
// like any edit; a row is replaced only by a newer version of itself.
import type { PGlite } from "@electric-sql/pglite";

import type { BlobStore } from "@/blobs/store";
import type { Repository, Row } from "@/db/repository";
import { ValidationError } from "@/db/validation";
import { entitySpec, manifest } from "@/lib/manifest";
import type { ImportReport } from "./prototype";

/** Exported entities, in an order where references come first. */
export const BACKUP_ENTITIES = ["parcel", "offer"] as const;
export const BACKUP_FORMAT = "platlot-backup";

export interface Backup {
  format: typeof BACKUP_FORMAT;
  schema_version: string;
  exported_at: string;
  entities: Record<string, Row[]>;
  /** Photo files by SHA-256, as data URLs. */
  blobs?: Record<string, string>;
}

const SYSTEM = ["created_at", "updated_at"];

function columnsOf(entity: string): string[] {
  return [...entitySpec(entity).fields.map((f) => f.name), ...SYSTEM];
}

async function rowsOf(repo: Repository, entity: string): Promise<Row[]> {
  const cols = columnsOf(entity);
  return (await repo.list(entity)).map((r) => Object.fromEntries(cols.filter((c) => r[c] !== undefined).map((c) => [c, r[c]])));
}

/** SHA-256 of every file the rows point to (blob fields hold {sha256, …} objects). */
export function blobRefs(entity: string, rows: Row[]): string[] {
  const fields = entitySpec(entity).fields.filter((f) => f.blob);
  const out = new Set<string>();
  for (const r of rows) {
    for (const f of fields) {
      const v = r[f.name];
      for (const item of Array.isArray(v) ? v : v ? [v] : []) {
        const sha = (item as { sha256?: unknown }).sha256;
        if (typeof sha === "string") out.add(sha);
      }
    }
  }
  return [...out];
}

async function toDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${blob.type || "application/octet-stream"};base64,${btoa(bin)}`;
}

export async function buildJsonBackup(repo: Repository, blobs: BlobStore): Promise<Backup> {
  const entities: Record<string, Row[]> = {};
  const files: Record<string, string> = {};
  for (const e of BACKUP_ENTITIES) {
    entities[e] = await rowsOf(repo, e);
    for (const sha of blobRefs(e, entities[e])) {
      const blob = files[sha] ? null : await blobs.get(sha);
      if (blob) files[sha] = await toDataUrl(blob);
    }
  }
  return { format: BACKUP_FORMAT, schema_version: manifest.version, exported_at: new Date().toISOString(), entities, blobs: files };
}

const quoteIdent = (s: string) => `"${s.replaceAll('"', '""')}"`;

/** A value as a PostgreSQL literal. */
export function sqlLiteral(v: unknown, sqlType: string): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (v instanceof Date) return `'${v.toISOString()}'`;
  const text = typeof v === "string" ? v : JSON.stringify(v);
  const lit = `'${text.replaceAll("'", "''")}'`;
  return sqlType === "jsonb" ? `${lit}::jsonb` : lit;
}

export async function buildSqlBackup(repo: Repository): Promise<string> {
  const lines = [
    "-- Platlot data export (PostgreSQL). Photo files are not included: use the JSON backup for them.",
    `-- schema ${manifest.version}, exported ${new Date().toISOString()}`,
    "BEGIN;",
  ];
  for (const e of BACKUP_ENTITIES) {
    const spec = entitySpec(e);
    const types = new Map<string, string>([...spec.fields.map((f) => [f.name, f.sqlType] as const), ["created_at", "timestamptz"], ["updated_at", "timestamptz"]]);
    const cols = columnsOf(e);
    const rows = await rowsOf(repo, e);
    lines.push("", `-- ${e}: ${rows.length}`);
    for (const r of rows) {
      const values = cols.map((c) => sqlLiteral(r[c], types.get(c) ?? "text"));
      lines.push(`INSERT INTO ${quoteIdent(spec.table)} (${cols.map(quoteIdent).join(", ")}) VALUES (${values.join(", ")}) ON CONFLICT ("id") DO NOTHING;`);
    }
  }
  lines.push("", "COMMIT;", "");
  return lines.join("\n");
}

/**
 * Checks that a SQL file only inserts into the exported tables (plus BEGIN /
 * COMMIT): no other statement may run against the local database.
 */
export function checkSqlImport(sql: string): string | null {
  const tables = BACKUP_ENTITIES.map((e) => entitySpec(e).table);
  // Remove string literals and comments, then look at each statement's start.
  const bare = sql
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/--[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  if (/\$\$|\$[a-z_]*\$/i.test(bare)) return "dollar-quoted code is not allowed";
  for (const raw of bare.split(";")) {
    const st = raw.trim();
    if (!st || /^(BEGIN|COMMIT)$/i.test(st)) continue;
    const m = /^INSERT\s+INTO\s+"?([a-z_]+)"?\s*\(/i.exec(st);
    if (!m || !tables.includes(m[1]!)) return st.slice(0, 80);
    if (/\b(SELECT|RETURNING|DO\s+UPDATE)\b/i.test(st)) return st.slice(0, 80);
  }
  return null;
}

/** Runs an exported SQL file into a scratch schema and reads the rows back. */
export async function rowsFromSql(db: PGlite, sql: string): Promise<Record<string, Row[]>> {
  const bad = checkSqlImport(sql);
  if (bad !== null) throw new Error(`Непідтримувана інструкція SQL: ${bad}`);
  const stage = "platlot_import";
  const out: Record<string, Row[]> = {};
  await db.exec(`DROP SCHEMA IF EXISTS ${stage} CASCADE; CREATE SCHEMA ${stage};`);
  try {
    for (const e of BACKUP_ENTITIES) {
      const spec = entitySpec(e);
      const cols = [...spec.fields.map((f) => `${quoteIdent(f.name)} ${f.sqlType}`), `"created_at" timestamptz`, `"updated_at" timestamptz`];
      await db.exec(`CREATE TABLE ${stage}.${quoteIdent(spec.table)} (${cols.join(", ")}, PRIMARY KEY ("id"))`);
    }
    await db.exec(`SET search_path TO ${stage}`);
    try {
      await db.exec(sql);
    } finally {
      await db.exec(`RESET search_path`);
    }
    for (const e of BACKUP_ENTITIES) {
      const res = await db.query<{ r: Row }>(`SELECT to_jsonb(t) AS r FROM ${stage}.${quoteIdent(entitySpec(e).table)} t`);
      out[e] = res.rows.map((x) => x.r);
    }
  } finally {
    await db.exec(`DROP SCHEMA IF EXISTS ${stage} CASCADE`);
  }
  return out;
}

const time = (v: unknown) => (typeof v === "string" ? Date.parse(v) || 0 : 0);

export function isBackup(v: unknown): v is Backup {
  return Boolean(v && typeof v === "object" && (v as Backup).format === BACKUP_FORMAT && typeof (v as Backup).entities === "object");
}

/** Saves backup rows: new ones are added, older copies of existing rows are left alone. */
export async function restoreRows(
  entities: Record<string, Row[]>,
  deps: { repo: Repository; blobs: BlobStore },
  files: Record<string, string> = {},
): Promise<ImportReport & { updated: number; unchanged: number }> {
  const report = { imported: 0, updated: 0, unchanged: 0, skipped: [] as ImportReport["skipped"], warnings: [] as ImportReport["warnings"] };
  for (const [sha, url] of Object.entries(files)) {
    const ref = await deps.blobs.add(await (await fetch(url)).blob());
    if (ref.sha256 !== sha) report.warnings.push({ index: -1, cadastre: "", reason: `файл ${sha.slice(0, 12)}… пошкоджений` });
  }
  for (const e of BACKUP_ENTITIES) {
    const label = entitySpec(e).display;
    for (const [index, row] of (entities[e] ?? []).entries()) {
      const name = String(row[label] ?? row.id ?? "");
      try {
        const existing = row.id ? await deps.repo.get(e, String(row.id)) : null;
        if (existing && !existing.deleted_at && time(existing.updated_at) >= time(row.updated_at)) {
          report.unchanged++; // the same or a newer version is already here
          continue;
        }
        const { changed, created } = await deps.repo.save(e, row);
        if (created) report.imported++;
        else if (changed.length) report.updated++;
        else report.unchanged++;
      } catch (err) {
        if (!(err instanceof ValidationError)) throw err;
        report.skipped.push({
          index,
          cadastre: name,
          reason: err.violations.map((v) => `${v.field}: ${v.keyword === "unique" ? "вже існує" : v.message}`).join("; "),
        });
      }
    }
  }
  return report;
}

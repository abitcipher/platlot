// Generic, manifest-driven data access. Every write goes to the entity's table
// and, in the same transaction, to sync_outbox as a field-level patch, so it
// can be sent to the server later (or never, in personal mode).
import type { PGlite, Transaction } from "@electric-sql/pglite";

import { entitySpec, manifest, type EntitySpec, type FieldSpec } from "@/lib/manifest";
import type { HlcClock } from "./hlc";
import { uuidv7 } from "./ids";
import { ValidationError, validateRow } from "./validation";

export type Row = Record<string, unknown>;

/** Business fields plus the system columns the UI uses. */
export interface StoredRow extends Row {
  id: string;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
}

export interface SaveResult {
  row: StoredRow;
  /** Fields that actually changed; empty when the save was a no-op. */
  changed: string[];
  created: boolean;
}

type Queryable = PGlite | Transaction;

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Values come back from PostgreSQL as strings (numeric), Dates and objects. */
function fromDb(field: FieldSpec, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if ((field.jsonType === "number" || field.jsonType === "integer") && typeof value !== "number") {
    return Number(value);
  }
  if (value instanceof Date) return value.toISOString();
  return value;
}

function toDb(field: FieldSpec, value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (field.sqlType === "jsonb") return JSON.stringify(value);
  return value;
}

function isoOrNull(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  return v instanceof Date ? v.toISOString() : String(v);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return (a ?? null) === (b ?? null);
  if (typeof a === "object" || typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

/** Keeps only the entity's fields, fills defaults, drops empty strings to null. */
export function normalize(spec: EntitySpec, input: Row): Row {
  const out: Row = {};
  for (const f of spec.fields) {
    let v = input[f.name];
    if (v === "" && f.jsonType === "string") v = null;
    if ((v === undefined || v === null) && f.default !== undefined) v = structuredClone(f.default);
    // Missing, or null where the schema does not allow it: leave it out and
    // let "required" validation report it.
    if (v === undefined || (v === null && !nullAllowed(spec, f))) continue;
    out[f.name] = v;
  }
  return out;
}

/** True when the JSON Schema itself accepts null for the field. */
function nullAllowed(spec: EntitySpec, f: FieldSpec): boolean {
  const props = spec.schema.properties as Record<string, { type?: unknown }> | undefined;
  const t = props?.[f.name]?.type;
  return Array.isArray(t) && t.includes("null");
}

export class Repository {
  constructor(
    private readonly db: PGlite,
    readonly workspaceId: string,
    readonly clock: HlcClock,
  ) {}

  private mapRow(spec: EntitySpec, raw: Row): StoredRow {
    const row: Row = {};
    for (const f of spec.fields) row[f.name] = fromDb(f, raw[f.name]);
    row.created_at = isoOrNull(raw.created_at);
    row.updated_at = isoOrNull(raw.updated_at);
    if (spec.softDelete) row.deleted_at = isoOrNull(raw.deleted_at);
    return row as StoredRow;
  }

  private scopeSql(spec: EntitySpec, params: unknown[]): string {
    if (spec.sync.scope !== "workspace") return "";
    params.push(this.workspaceId);
    return ` AND "workspace_id" = $${params.length}`;
  }

  async list(entity: string, opts: { includeDeleted?: boolean } = {}): Promise<StoredRow[]> {
    const spec = entitySpec(entity);
    const params: unknown[] = [];
    let where = "TRUE" + this.scopeSql(spec, params);
    if (spec.softDelete && !opts.includeDeleted) where += ` AND "deleted_at" IS NULL`;
    const order = spec.order.length
      ? spec.order.map((o) => (o.startsWith("-") ? `${q(o.slice(1))} DESC` : `${q(o)} ASC`)).join(", ")
      : `"id"`;
    const res = await this.db.query<Row>(`SELECT * FROM ${q(spec.table)} WHERE ${where} ORDER BY ${order}`, params);
    return res.rows.map((r) => this.mapRow(spec, r));
  }

  async get(entity: string, id: string, tx: Queryable = this.db): Promise<StoredRow | null> {
    const spec = entitySpec(entity);
    const params: unknown[] = [id];
    const res = await tx.query<Row>(
      `SELECT * FROM ${q(spec.table)} WHERE "id" = $1${this.scopeSql(spec, params)}`,
      params,
    );
    return res.rows[0] ? this.mapRow(spec, res.rows[0]) : null;
  }

  /** Validates and stores a row. Without an id, a new UUIDv7 is assigned. */
  async save(entity: string, input: Row): Promise<SaveResult> {
    const spec = entitySpec(entity);
    if (spec.sync.direction === "pull") {
      throw new Error(`${entity} is reference data and is edited on the server`);
    }
    const idField = spec.fields.find((f) => f.name === "id")!;
    const row = normalize(spec, { ...input, id: input.id ?? (idField.format === "uuid" ? uuidv7() : undefined) });
    const violations = validateRow(entity, row);
    if (violations.length) throw new ValidationError(violations);

    try {
      return await this.db.transaction(async (tx) => {
        const existing = await this.get(entity, String(row.id), tx);
        const live = existing && !existing.deleted_at ? existing : null;
        const changed = spec.fields
          .map((f) => f.name)
          .filter((name) => !live || !sameValue(live[name] ?? null, row[name] ?? null));
        if (!changed.length && live) return { row: live, changed: [], created: false };

        const hlc = this.clock.tick();
        const fields = spec.fields;
        const params: unknown[] = fields.map((f) => toDb(f, row[f.name]));
        const cols = fields.map((f) => q(f.name));
        const vals = fields.map((f, i) => `$${i + 1}::${f.sqlType}`);
        const sets = changed.filter((n) => n !== "id").map((n) => `${q(n)} = EXCLUDED.${q(n)}`);
        sets.push(`"updated_at" = now()`);
        if (spec.softDelete) sets.push(`"deleted_at" = NULL`);

        if (spec.sync.scope === "workspace") {
          params.push(this.workspaceId);
          cols.push(`"workspace_id"`);
          vals.push(`$${params.length}::uuid`);
        }
        if (spec.sync.conflict === "field_lww") {
          const clocks = Object.fromEntries(changed.map((n) => [n, hlc]));
          // Saving a deleted row brings it back: that is newer than the deletion.
          if (existing?.deleted_at) clocks._deleted = hlc;
          params.push(JSON.stringify(clocks));
          cols.push(`"_hlc"`);
          vals.push(`$${params.length}::jsonb`);
          sets.push(`"_hlc" = ${q(spec.table)}."_hlc" || EXCLUDED."_hlc"`);
        }
        if (input.created_at && !existing) {
          params.push(input.created_at);
          cols.push(`"created_at"`);
          vals.push(`$${params.length}::timestamptz`);
        }

        await tx.query(
          `INSERT INTO ${q(spec.table)} (${cols.join(", ")}) VALUES (${vals.join(", ")})
           ON CONFLICT ("id") DO UPDATE SET ${sets.join(", ")}`,
          params,
        );
        if (spec.sync.direction === "both") {
          const patch = Object.fromEntries(changed.map((n) => [n, row[n] ?? null]));
          await this.enqueue(tx, spec, String(row.id), "upsert", patch, hlc);
        }
        const saved = (await this.get(entity, String(row.id), tx))!;
        return { row: saved, changed, created: !existing };
      });
    } catch (e) {
      throw uniqueViolation(spec, e) ?? e;
    }
  }

  /** Soft-deletes (or deletes) a row and queues the deletion. */
  async remove(entity: string, id: string): Promise<void> {
    const spec = entitySpec(entity);
    if (spec.sync.direction === "pull") throw new Error(`${entity} is reference data`);
    await this.db.transaction(async (tx) => {
      const hlc = this.clock.tick();
      const params: unknown[] = [id];
      const scope = this.scopeSql(spec, params);
      if (spec.softDelete) {
        const hlcSet = spec.sync.conflict === "field_lww" ? `, "_hlc" = "_hlc" || jsonb_build_object('_deleted', '${hlc}')` : "";
        await tx.query(
          `UPDATE ${q(spec.table)} SET "deleted_at" = now(), "updated_at" = now()${hlcSet} WHERE "id" = $1${scope}`,
          params,
        );
      } else {
        await tx.query(`DELETE FROM ${q(spec.table)} WHERE "id" = $1${scope}`, params);
      }
      if (spec.sync.direction === "both") await this.enqueue(tx, spec, id, "delete", {}, hlc);
    });
  }

  /**
   * Applies a change pulled from the server: per field, only where it is newer
   * than what this device has (field_lww). Does not go into the outbox.
   * Returns true when the row changed.
   */
  async applyRemote(tx: Transaction, change: RemoteChange): Promise<boolean> {
    const spec = entitySpec(change.entity);
    const table = q(spec.table);
    const idType = spec.fields.find((f) => f.name === "id")?.sqlType ?? "text";
    let res = await tx.query<{ r: Row }>(`SELECT to_jsonb(t) AS r FROM ${table} t WHERE "id" = $1::${idType}`, [change.row_id]);
    let adopted = false;
    if (!res.rows[0] && change.op === "upsert") {
      // The same thing created here too (same cadastre number, another id):
      // this copy takes the server's id, then the fields merge as usual.
      const twin = await this.sameNaturalKey(tx, spec, change.patch);
      if (twin) {
        await this.adoptId(tx, change.entity, twin, change.row_id);
        adopted = true;
        res = await tx.query<{ r: Row }>(`SELECT to_jsonb(t) AS r FROM ${table} t WHERE "id" = $1::${idType}`, [change.row_id]);
      }
    }
    const local = res.rows[0]?.r ?? null;
    const clocks: Record<string, string> = { ...((local?._hlc as Record<string, string> | undefined) ?? {}) };
    const newer = (key: string) => spec.sync.conflict !== "field_lww" || change.hlc > (clocks[key] ?? "");
    const { _deleted: deletedFlag, created_at: createdAt, ...fields } = change.patch;
    const now = new Date().toISOString();

    let row: Row;
    let changed = false;
    if (!local) {
      if (change.op === "delete") return false;
      row = { id: change.row_id, created_at: createdAt ?? now, deleted_at: null };
      for (const f of spec.fields) row[f.name] = f.name in fields ? fields[f.name] : (f.default ?? null);
      row.id = change.row_id;
      for (const k of Object.keys(fields)) if (k !== "id") clocks[k] = change.hlc;
      changed = true;
    } else {
      row = { ...local };
      for (const [k, v] of Object.entries(fields)) {
        if (k === "id" || !spec.fields.some((f) => f.name === k) || !newer(k)) continue;
        row[k] = v;
        clocks[k] = change.hlc;
        changed = true;
      }
      if (deletedFlag !== undefined && spec.softDelete && newer("_deleted")) {
        row.deleted_at = deletedFlag ? now : null;
        clocks._deleted = change.hlc;
        changed = true;
      }
    }
    if (!changed) return adopted;
    if (spec.sync.scope === "workspace") row.workspace_id = this.workspaceId;
    row._hlc = clocks;
    row._rev = change.seq;
    row.updated_at = now;
    const cols = [...spec.fields.map((f) => f.name), ...SYNCED_SYSTEM.filter((c) => c !== "workspace_id" || spec.sync.scope === "workspace")].map(q);
    const sets = cols.filter((c) => c !== '"id"').map((c) => `${c} = EXCLUDED.${c}`);
    await tx.query(
      `INSERT INTO ${table} (${cols.join(", ")}) SELECT ${cols.join(", ")} FROM jsonb_populate_record(NULL::${table}, $1::jsonb)
       ON CONFLICT ("id") DO UPDATE SET ${sets.join(", ")}`,
      [JSON.stringify(row)],
    );
    return true;
  }

  /** Id of a live local row with the same natural key (unique field) as `patch`. */
  private async sameNaturalKey(tx: Transaction, spec: EntitySpec, patch: Row): Promise<string | null> {
    for (const f of spec.fields.filter((x) => x.index === "unique")) {
      const value = patch[f.name];
      if (typeof value !== "string" || !value) continue;
      const params: unknown[] = [value];
      const live = spec.softDelete ? ` AND "deleted_at" IS NULL` : "";
      const res = await tx.query<{ id: string }>(
        `SELECT "id"::text AS id FROM ${q(spec.table)} WHERE ${q(f.name)}::text = $1${live}${this.scopeSql(spec, params)} LIMIT 1`,
        params,
      );
      if (res.rows[0]) return res.rows[0].id;
    }
    return null;
  }

  /**
   * Gives a local row the id it has on the server (it was created on two
   * devices and merged there by natural key). Queued changes follow it, and
   * so do lists of ids that point to it (offer.parcel_ids); those lists are
   * queued to be sent with the new id.
   */
  async adoptId(tx: Transaction, entity: string, from: string, to: string): Promise<void> {
    if (from === to) return;
    const spec = entitySpec(entity);
    const table = q(spec.table);
    const has = await tx.query(`SELECT 1 FROM ${table} WHERE "id"::text = $1`, [to]);
    if (has.rows.length) {
      // The server's row is already here: drop the local copy; its changes
      // were merged on the server and come back with the next pull.
      await tx.query(`DELETE FROM ${table} WHERE "id"::text = $1`, [from]);
    } else {
      await tx.query(`UPDATE ${table} SET "id" = $2 WHERE "id"::text = $1`, [from, to]);
    }
    await tx.query(
      `UPDATE sync_outbox SET row_id = $3,
         patch = CASE WHEN patch ? 'id' THEN jsonb_set(patch, '{id}', to_jsonb($3::text)) ELSE patch END
       WHERE entity = $1 AND row_id = $2`,
      [entity, from, to],
    );
    for (const other of manifest.entities) {
      const list = other.fields.find((f) => f.name === `${entity}_ids` && f.sqlType === "jsonb");
      if (!list) continue;
      const col = q(list.name);
      const res = await tx.query<{ id: string; ids: string[] }>(`SELECT "id"::text AS id, ${col} AS ids FROM ${q(other.table)} WHERE ${col} ? $1`, [from]);
      for (const r of res.rows) {
        const ids = [...new Set(r.ids.map((x) => (x === from ? to : x)))];
        const hlc = this.clock.tick();
        const clocks = other.sync.conflict === "field_lww" ? `, "_hlc" = "_hlc" || jsonb_build_object('${list.name}', $3::text)` : "";
        await tx.query(`UPDATE ${q(other.table)} SET ${col} = $2::jsonb, "updated_at" = now()${clocks} WHERE "id"::text = $1`, [r.id, JSON.stringify(ids), hlc]);
        if (other.sync.direction === "both") await this.enqueue(tx, other, r.id, "upsert", { [list.name]: ids }, hlc);
      }
    }
  }

  /**
   * Queues everything this device has, with each field's own clock, so a
   * server (or a register this device joined) gets all of it again. The
   * first change of each row carries every field at the row's oldest clock,
   * so it never overrides newer values elsewhere; later ones bring the fields
   * edited since, each at its own clock.
   */
  async queueEverything(): Promise<number> {
    let queued = 0;
    await this.db.transaction(async (tx) => {
      for (const spec of manifest.entities.filter((e) => e.sync.direction === "both")) {
        const params: unknown[] = [];
        const res = await tx.query<{ r: Row }>(`SELECT to_jsonb(t) AS r FROM ${q(spec.table)} t WHERE TRUE${this.scopeSql(spec, params)}`, params);
        for (const { r } of res.rows) {
          const id = String(r.id);
          const clocks = (r._hlc ?? {}) as Record<string, string>;
          const fields = spec.fields.map((f) => f.name);
          const all = Object.fromEntries(fields.map((n) => [n, r[n] ?? null]));
          const known = fields.filter((n) => n !== "id" && clocks[n]).map((n) => clocks[n]!);
          // Fields without a clock (added to the schema later) go with the oldest one.
          const oldest = known.length ? [...known].sort()[0]! : this.clock.tick();
          await this.enqueue(tx, spec, id, "upsert", all, oldest);
          const later = [...new Set(known.filter((c) => c > oldest))].sort();
          for (const c of later) {
            await this.enqueue(tx, spec, id, "upsert", Object.fromEntries(fields.filter((n) => clocks[n] === c).map((n) => [n, r[n] ?? null])), c);
          }
          if (r.deleted_at) await this.enqueue(tx, spec, id, "delete", {}, clocks._deleted ?? this.clock.tick());
          queued++;
        }
      }
    });
    return queued;
  }

  async pendingChanges(): Promise<number> {
    const res = await this.db.query<{ n: number }>("SELECT count(*)::int AS n FROM sync_outbox");
    return res.rows[0]?.n ?? 0;
  }

  private async enqueue(tx: Transaction, spec: EntitySpec, rowId: string, op: "upsert" | "delete", patch: Row, hlc: string) {
    await tx.query(
      `INSERT INTO sync_outbox (mutation_id, entity, row_id, workspace_id, op, patch, hlc)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [uuidv7(), spec.name, rowId, spec.sync.scope === "workspace" ? this.workspaceId : null, op, JSON.stringify(patch), hlc],
    );
  }
}

/** A change pulled from the server (see crates/server/src/sync.rs). */
export interface RemoteChange {
  seq: number;
  entity: string;
  row_id: string;
  op: "upsert" | "delete";
  /** Fields that won; `created_at` for new rows; `_deleted` true/false. */
  patch: Row;
  hlc: string;
}

const SYNCED_SYSTEM = ["workspace_id", "created_at", "updated_at", "deleted_at", "_rev", "_hlc"];

/** Turns a unique-index violation into a field-level ValidationError. */
function uniqueViolation(spec: EntitySpec, e: unknown): ValidationError | null {
  const err = e as { code?: string; constraint?: string; message?: string };
  if (err?.code !== "23505") return null;
  const constraint = err.constraint ?? /"([^"]+)"/.exec(err.message ?? "")?.[1] ?? "";
  const field = spec.fields.find((f) => constraint === `${spec.table}_${f.name}_key`);
  if (!field) return null;
  return new ValidationError([{ field: field.name, keyword: "unique", message: "already exists", params: {} }]);
}

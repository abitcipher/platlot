//! Push and pull.
//!
//! Push: each change is merged in its own transaction, under a per-workspace
//! lock so that `sync_change.seq` values commit in order (a puller never skips
//! one). `field_lww`: per field, the change with the higher HLC wins. The
//! merged row is validated against the entity's JSON Schema before it is
//! written. A `mutation_id` already in `sync_change` is acknowledged again
//! without being applied, so resending is always safe.
//!
//! `sync_change.patch` holds what a change actually did:
//! - fields that won (a new row: every field, plus `created_at`);
//! - `"_deleted": true` for a deletion, `"_deleted": false` when an edit
//!   brought a deleted row back;
//! - `{}` when nothing won: kept only to recognise the mutation if resent.
//!
//! Natural keys: a new row whose unique field (a cadastre number) matches a
//! live row of the workspace is the same thing created on two devices. The
//! change is merged into that row instead of being rejected, and the result
//! names the row's id (`row_id`) so the device can adopt it. Later changes to
//! the device's id in the same push follow it.
//!
//! Pull: the workspace's non-empty changes after a cursor, in `seq` order.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Query, State};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::AssertSqlSafe;
use uuid::Uuid;

use crate::AppState;
use crate::auth::Device;
use crate::error::{ApiError, ApiResult};
use crate::manifest::{Conflict, Entity};

const MAX_PUSH: usize = 500;
const MAX_PULL: i64 = 1000;
/// System columns every synced table has, after the entity's own fields.
const SYSTEM: [&str; 6] = [
    "workspace_id",
    "created_at",
    "updated_at",
    "deleted_at",
    "_rev",
    "_hlc",
];

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Op {
    Upsert,
    Delete,
}

#[derive(Debug, Deserialize)]
pub struct Change {
    pub mutation_id: Uuid,
    pub entity: String,
    pub row_id: String,
    pub op: Op,
    #[serde(default)]
    pub patch: Map<String, Value>,
    pub hlc: String,
    /// When the row was created on the device; used only if the server does
    /// not have the row yet.
    #[serde(default)]
    pub created_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize)]
pub struct PushRequest {
    pub changes: Vec<Change>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    /// Merged (some or all fields may have lost to newer values).
    Applied,
    /// Seen before; nothing done.
    Duplicate,
    /// Not applied; `reason` says why. The device keeps it for the user.
    Rejected,
}

#[derive(Debug, Serialize)]
pub struct PushResult {
    pub mutation_id: Uuid,
    pub status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The server's row (its own fields), when a change was rejected.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote: Option<Value>,
    /// The row's id on the server, when it differs from the change's row_id
    /// (merged by natural key): the device should adopt it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_id: Option<String>,
}

#[derive(Serialize)]
pub struct PushResponse {
    pub results: Vec<PushResult>,
}

/// HLC strings ("<13-digit ms>:<4 base-36>:<node>") sort in causal order.
fn valid_hlc(hlc: &str) -> bool {
    let mut parts = hlc.splitn(3, ':');
    let (Some(wall), Some(counter), Some(node)) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    wall.len() == 13
        && wall.bytes().all(|b| b.is_ascii_digit())
        && counter.len() == 4
        && counter
            .bytes()
            .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
        && !node.is_empty()
        && node.len() <= 64
}

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn rejected(mutation_id: Uuid, reason: impl Into<String>, remote: Option<Value>) -> PushResult {
    PushResult {
        mutation_id,
        status: Status::Rejected,
        reason: Some(reason.into()),
        remote,
        row_id: None,
    }
}

pub async fn push(
    State(state): State<AppState>,
    device: Device,
    Json(req): Json<PushRequest>,
) -> ApiResult<Json<PushResponse>> {
    if req.changes.len() > MAX_PUSH {
        return Err(ApiError::bad_request(format!(
            "at most {MAX_PUSH} changes per push"
        )));
    }
    let mut results = Vec::with_capacity(req.changes.len());
    // (entity, device row id) → server row id, for rows merged by natural key.
    let mut aliases = HashMap::new();
    for change in &req.changes {
        results.push(apply(&state, &device, change, &mut aliases).await?);
    }
    Ok(Json(PushResponse { results }))
}

/// What merging a change into a row did.
struct Merge {
    row: Map<String, Value>,
    hlc: Map<String, Value>,
    effect: Map<String, Value>,
}

/// Merges one change. Database errors other than constraint violations are
/// returned as errors (the device retries the whole batch later).
async fn apply(
    state: &AppState,
    device: &Device,
    change: &Change,
    aliases: &mut HashMap<(String, String), String>,
) -> ApiResult<PushResult> {
    let id = change.mutation_id;
    let Some(entity) = state.manifest.writable(&change.entity) else {
        return Ok(rejected(
            id,
            format!("{} cannot be changed by devices", change.entity),
            None,
        ));
    };
    if !valid_hlc(&change.hlc) {
        return Ok(rejected(id, format!("bad HLC {}", change.hlc), None));
    }
    if let Some(field) = change.patch.keys().find(|k| !entity.has_field(k)) {
        return Ok(rejected(id, format!("unknown field {field}"), None));
    }
    if change
        .patch
        .get("id")
        .is_some_and(|v| v.as_str() != Some(&change.row_id))
    {
        return Ok(rejected(id, "patch id differs from row_id", None));
    }
    let id_type = entity.field("id").map_or("text", |f| f.sql_type.as_str());
    let table = quote(&entity.table);

    let mut tx = state.db.begin().await?;
    // References are checked when the row is written, not at commit, so a
    // missing one rejects this change instead of failing the request.
    sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(device.workspace_id.to_string())
        .execute(&mut *tx)
        .await?;
    let seen: Option<i64> =
        sqlx::query_scalar("SELECT seq FROM sync_change WHERE mutation_id = $1")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    if seen.is_some() {
        return Ok(PushResult {
            mutation_id: id,
            status: Status::Duplicate,
            reason: None,
            remote: None,
            row_id: None,
        });
    }

    let alias_key = (entity.name.clone(), change.row_id.clone());
    let mut row_id = aliases
        .get(&alias_key)
        .cloned()
        .unwrap_or_else(|| change.row_id.clone());

    // Table, column and type names come from the compiled-in manifest, never
    // from a request, and are quoted: safe to put into the statement.
    let existing: Option<Value> = sqlx::query_scalar(AssertSqlSafe(format!(
        "SELECT to_jsonb(t) FROM {table} t WHERE \"id\" = $1::{id_type} FOR UPDATE"
    )))
    .bind(&row_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| {
        tracing::warn!("loading {} {}: {e}", entity.name, change.row_id);
        e
    })?;
    let mut existing = existing.and_then(|v| match v {
        Value::Object(m) => Some(m),
        _ => None,
    });
    if existing.is_none()
        && change.op == Op::Upsert
        && let Some(found) =
            same_natural_key(&mut tx, entity, device.workspace_id, &change.patch).await?
    {
        row_id = found
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        aliases.insert(alias_key, row_id.clone());
        existing = Some(found);
    }
    if let Some(row) = &existing
        && row.get("workspace_id").and_then(Value::as_str) != Some(&device.workspace_id.to_string())
    {
        return Ok(rejected(id, "the row belongs to another workspace", None));
    }

    let merge = merge(entity, device.workspace_id, existing.as_ref(), change);
    let op = if merge.effect.get("_deleted") == Some(&Value::Bool(true)) {
        Op::Delete
    } else {
        Op::Upsert
    };
    let live = merge.row.get("deleted_at").is_none_or(Value::is_null);
    if !merge.effect.is_empty() && live {
        let problems = entity.validate(&merge.row);
        if !problems.is_empty() {
            let remote = existing
                .as_ref()
                .map(|r| Value::Object(entity.business_fields(r)));
            return Ok(rejected(id, problems.join("; "), remote));
        }
    }

    let seq: i64 = sqlx::query_scalar(
        "INSERT INTO sync_change (entity, row_id, workspace_id, op, patch, hlc, mutation_id, actor)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING seq",
    )
    .bind(&entity.name)
    .bind(&row_id)
    .bind(device.workspace_id)
    .bind(if op == Op::Delete { "delete" } else { "upsert" })
    .bind(Value::Object(merge.effect.clone()))
    .bind(&change.hlc)
    .bind(id)
    .bind(device.id.to_string())
    .fetch_one(&mut *tx)
    .await?;

    if !merge.effect.is_empty() {
        let mut row = merge.row;
        row.insert("_hlc".into(), Value::Object(merge.hlc));
        row.insert("_rev".into(), json!(seq));
        row.insert("updated_at".into(), json!(Utc::now()));
        let columns: Vec<String> = entity
            .fields
            .iter()
            .map(|f| f.name.as_str())
            .chain(SYSTEM)
            .map(quote)
            .collect();
        let sets: Vec<String> = columns
            .iter()
            .filter(|c| *c != "\"id\"")
            .map(|c| format!("{c} = EXCLUDED.{c}"))
            .collect();
        let written = sqlx::query(AssertSqlSafe(format!(
            "INSERT INTO {table} ({cols}) SELECT {cols} FROM jsonb_populate_record(NULL::{table}, $1)
             ON CONFLICT (\"id\") DO UPDATE SET {sets}",
            cols = columns.join(", "),
            sets = sets.join(", "),
        )))
        .bind(Value::Object(row))
        .execute(&mut *tx)
        .await;
        if let Err(e) = written {
            // Constraint violations (a duplicate cadastre number, a missing
            // reference) belong to this change only: reject it, keep going.
            if let Some(db) = e.as_database_error()
                && db.code().is_some_and(|c| c.starts_with("23"))
            {
                let reason = match db.constraint() {
                    Some(c) => format!("violates {c}"),
                    None => db.message().to_owned(),
                };
                let remote = existing
                    .as_ref()
                    .map(|r| Value::Object(entity.business_fields(r)));
                return Ok(rejected(id, reason, remote));
            }
            return Err(e.into());
        }
    }
    tx.commit().await?;
    let moved = (row_id != change.row_id).then_some(row_id);
    Ok(PushResult {
        mutation_id: id,
        status: Status::Applied,
        reason: None,
        remote: None,
        row_id: moved,
    })
}

/// A live row of the workspace with the same natural key (e.g. cadastre
/// number) as `patch`, locked for the merge.
async fn same_natural_key(
    tx: &mut sqlx::PgConnection,
    entity: &Entity,
    workspace: Uuid,
    patch: &Map<String, Value>,
) -> ApiResult<Option<Map<String, Value>>> {
    let table = quote(&entity.table);
    let live = if entity.soft_delete {
        " AND \"deleted_at\" IS NULL"
    } else {
        ""
    };
    for field in entity.natural_keys() {
        let Some(value) = patch.get(&field.name).and_then(Value::as_str) else {
            continue;
        };
        // Names come from the compiled-in manifest and are quoted.
        let found: Option<Value> = sqlx::query_scalar(AssertSqlSafe(format!(
            "SELECT to_jsonb(t) FROM {table} t WHERE \"workspace_id\" = $1 AND {col}::text = $2{live} LIMIT 1 FOR UPDATE",
            col = quote(&field.name),
        )))
        .bind(workspace)
        .bind(value)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(Value::Object(row)) = found {
            return Ok(Some(row));
        }
    }
    Ok(None)
}

fn hlc_of<'a>(hlc: &'a Map<String, Value>, key: &str) -> &'a str {
    hlc.get(key).and_then(Value::as_str).unwrap_or("")
}

/// Merges `change` into `existing` (or a new row) by the entity's conflict rule.
fn merge(
    entity: &Entity,
    workspace: Uuid,
    existing: Option<&Map<String, Value>>,
    change: &Change,
) -> Merge {
    let lww = entity.sync.conflict == Conflict::FieldLww;
    let mut hlc = existing
        .and_then(|r| r.get("_hlc"))
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let mut effect = Map::new();

    let Some(existing) = existing else {
        // A new row. A deletion of a row the server never had does nothing.
        let mut row = Map::new();
        if change.op == Op::Delete {
            return Merge { row, hlc, effect };
        }
        for f in &entity.fields {
            let v = change
                .patch
                .get(&f.name)
                .cloned()
                .or_else(|| f.default.clone())
                .unwrap_or(Value::Null);
            row.insert(f.name.clone(), v.clone());
            effect.insert(f.name.clone(), v);
            if f.name != "id" {
                hlc.insert(f.name.clone(), json!(change.hlc));
            }
        }
        row.insert("id".into(), json!(change.row_id));
        effect.insert("id".into(), json!(change.row_id));
        let created = change.created_at.unwrap_or_else(Utc::now);
        row.insert("workspace_id".into(), json!(workspace));
        row.insert("created_at".into(), json!(created));
        row.insert("deleted_at".into(), Value::Null);
        effect.insert("created_at".into(), json!(created));
        return Merge { row, hlc, effect };
    };

    let mut row = existing.clone();
    let newer =
        |key: &str, hlc: &Map<String, Value>| !lww || change.hlc.as_str() > hlc_of(hlc, key);
    let deleted = row.get("deleted_at").is_some_and(|v| !v.is_null());
    match change.op {
        Op::Delete => {
            if entity.soft_delete && !deleted && newer("_deleted", &hlc) {
                row.insert("deleted_at".into(), json!(Utc::now()));
                hlc.insert("_deleted".into(), json!(change.hlc));
                effect.insert("_deleted".into(), json!(true));
            }
        }
        Op::Upsert => {
            for (k, v) in &change.patch {
                if k == "id" || !newer(k, &hlc) {
                    continue;
                }
                if row.get(k) != Some(v) {
                    effect.insert(k.clone(), v.clone());
                }
                row.insert(k.clone(), v.clone());
                hlc.insert(k.clone(), json!(change.hlc));
            }
            // A full row saved after the deletion (a restore, a re-import)
            // brings the row back; a single edited field does not.
            let full = entity
                .fields
                .iter()
                .filter(|f| f.required)
                .all(|f| change.patch.contains_key(&f.name));
            if deleted && full && newer("_deleted", &hlc) {
                row.insert("deleted_at".into(), Value::Null);
                hlc.insert("_deleted".into(), json!(change.hlc));
                effect.insert("_deleted".into(), json!(false));
            }
        }
    }
    Merge { row, hlc, effect }
}

#[derive(Deserialize)]
pub struct PullQuery {
    #[serde(default)]
    pub since: i64,
    pub limit: Option<i64>,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct PulledChange {
    pub seq: i64,
    pub entity: String,
    pub row_id: String,
    pub op: String,
    pub patch: Value,
    pub hlc: String,
}

#[derive(Serialize)]
pub struct PullResponse {
    pub changes: Vec<PulledChange>,
    /// Cursor for the next pull: the last seq looked at.
    pub last_seq: i64,
    /// More changes are waiting: pull again with `since = last_seq`.
    pub more: bool,
}

pub async fn pull(
    State(state): State<AppState>,
    device: Device,
    Query(q): Query<PullQuery>,
) -> ApiResult<Json<PullResponse>> {
    let limit = q.limit.unwrap_or(MAX_PULL).clamp(1, MAX_PULL);
    let mut rows: Vec<PulledChange> = sqlx::query_as(
        "SELECT seq, entity, row_id, op, patch, hlc FROM sync_change
         WHERE workspace_id = $1 AND seq > $2 ORDER BY seq LIMIT $3",
    )
    .bind(device.workspace_id)
    .bind(q.since)
    .bind(limit + 1)
    .fetch_all(&state.db)
    .await?;
    let more = rows.len() as i64 > limit;
    rows.truncate(limit as usize);
    let last_seq = rows.last().map_or(q.since, |r| r.seq);
    rows.retain(|r| r.patch.as_object().is_some_and(|p| !p.is_empty()));
    Ok(Json(PullResponse {
        changes: rows,
        last_seq,
        more,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hlc_format_is_checked() {
        assert!(valid_hlc("1796340896429:000a:3f9c2b1d0e4a"));
        assert!(!valid_hlc("179634089642:000a:x"));
        assert!(!valid_hlc("1796340896429:00A0:x"));
        assert!(!valid_hlc("1796340896429:0000:"));
        assert!(!valid_hlc("garbage"));
    }
}

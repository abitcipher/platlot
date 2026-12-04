//! Photo files, addressed by the SHA-256 of their content.
//!
//! - `POST /blobs/missing`: which of these files (and their previews) the
//!   server does not have yet, so a device uploads each file only once, even
//!   when several devices hold the same photos.
//! - `PUT /blobs/{sha}?kind=original|thumb`: upload. An original must hash to
//!   its name and be an accepted image type; a thumb is the device-made JPEG
//!   preview of that original.
//! - `GET /blobs/{sha}?kind=original|thumb`: download, only for devices whose
//!   workspace has a row that refers to the file.

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::AppState;
use crate::auth::Device;
use crate::error::{ApiError, ApiResult};
use crate::storage::Storage;

const THUMB_MIME: &str = "image/jpeg";
/// A preview is small; anything bigger is not one.
const MAX_THUMB_BYTES: usize = 1024 * 1024;
const MAX_MISSING: usize = 2000;

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    #[default]
    Original,
    Thumb,
}

#[derive(Deserialize)]
pub struct KindQuery {
    #[serde(default)]
    pub kind: Kind,
}

fn key(sha: &str, kind: Kind) -> String {
    match kind {
        Kind::Original => format!("blobs/{sha}"),
        Kind::Thumb => format!("thumbs/{sha}"),
    }
}

fn storage(state: &AppState) -> ApiResult<&Storage> {
    state.storage.as_deref().ok_or_else(|| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "storage_not_configured",
            "this server does not store photos (S3_ENDPOINT is not set)",
        )
    })
}

/// A SHA-256 as 64 lowercase hex digits, decoded.
fn digest(sha: &str) -> ApiResult<Vec<u8>> {
    if sha.len() != 64
        || !sha
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(ApiError::bad_request(
            "a file name must be its SHA-256 (64 lowercase hex digits)",
        ));
    }
    Ok((0..32)
        .map(|i| u8::from_str_radix(&sha[2 * i..2 * i + 2], 16).unwrap())
        .collect())
}

fn storage_error(e: anyhow::Error) -> ApiError {
    tracing::error!("object storage: {e:#}");
    ApiError::new(
        StatusCode::BAD_GATEWAY,
        "storage_error",
        "the file storage did not answer as expected",
    )
}

#[derive(Deserialize)]
pub struct MissingRequest {
    pub sha256: Vec<String>,
}

#[derive(Serialize)]
pub struct MissingResponse {
    /// Files whose original is not stored yet.
    pub originals: Vec<String>,
    /// Files whose preview is not stored yet.
    pub thumbs: Vec<String>,
}

pub async fn missing(
    State(state): State<AppState>,
    _device: Device,
    Json(req): Json<MissingRequest>,
) -> ApiResult<Json<MissingResponse>> {
    storage(&state)?;
    if req.sha256.len() > MAX_MISSING {
        return Err(ApiError::bad_request(format!(
            "at most {MAX_MISSING} files per request"
        )));
    }
    let digests = req
        .sha256
        .iter()
        .map(|s| digest(s))
        .collect::<ApiResult<Vec<_>>>()?;
    let rows: Vec<(Vec<u8>, bool, bool)> = sqlx::query_as(
        "SELECT sha256, state = 'stored', thumb_stored FROM blob WHERE sha256 = ANY($1)",
    )
    .bind(&digests)
    .fetch_all(&state.db)
    .await?;
    let have = |d: &Vec<u8>, pick: fn(&(Vec<u8>, bool, bool)) -> bool| {
        rows.iter().any(|r| &r.0 == d && pick(r))
    };
    let mut out = MissingResponse {
        originals: Vec::new(),
        thumbs: Vec::new(),
    };
    for (sha, d) in req.sha256.iter().zip(&digests) {
        if !have(d, |r| r.1) {
            out.originals.push(sha.clone());
        }
        if !have(d, |r| r.2) {
            out.thumbs.push(sha.clone());
        }
    }
    Ok(Json(out))
}

pub async fn upload(
    State(state): State<AppState>,
    _device: Device,
    Path(sha): Path<String>,
    Query(q): Query<KindQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<StatusCode> {
    let store = storage(&state)?;
    let d = digest(&sha)?;
    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    match q.kind {
        Kind::Original => {
            let (accept, max) = state.manifest.blob_limits();
            if !accept.iter().any(|a| a == &mime) {
                return Err(ApiError::bad_request(format!(
                    "file type {mime:?} is not accepted"
                )));
            }
            if body.len() > max {
                return Err(ApiError::new(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "too_large",
                    format!("files are limited to {max} bytes"),
                ));
            }
            if Sha256::digest(&body).as_slice() != d.as_slice() {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "hash_mismatch",
                    "the file does not match its SHA-256",
                ));
            }
            let stored: Option<bool> =
                sqlx::query_scalar("SELECT state = 'stored' FROM blob WHERE sha256 = $1")
                    .bind(&d)
                    .fetch_optional(&state.db)
                    .await?;
            if stored != Some(true) {
                store
                    .put(&key(&sha, Kind::Original), &body, &mime)
                    .await
                    .map_err(storage_error)?;
                sqlx::query(
                    "INSERT INTO blob (sha256, mime, size, state, stored_at) VALUES ($1, $2, $3, 'stored', now())
                     ON CONFLICT (sha256) DO UPDATE SET mime = EXCLUDED.mime, size = EXCLUDED.size, state = 'stored', stored_at = now()",
                )
                .bind(&d)
                .bind(&mime)
                .bind(body.len() as i64)
                .execute(&state.db)
                .await?;
            }
        }
        Kind::Thumb => {
            if mime != THUMB_MIME || body.len() > MAX_THUMB_BYTES {
                return Err(ApiError::bad_request(format!(
                    "a preview must be a {THUMB_MIME} of at most {MAX_THUMB_BYTES} bytes"
                )));
            }
            store
                .put(&key(&sha, Kind::Thumb), &body, THUMB_MIME)
                .await
                .map_err(storage_error)?;
            // The preview may arrive before its original: the row waits for it.
            sqlx::query(
                "INSERT INTO blob (sha256, mime, size, state, thumb_stored) VALUES ($1, 'application/octet-stream', 0, 'pending', true)
                 ON CONFLICT (sha256) DO UPDATE SET thumb_stored = true",
            )
            .bind(&d)
            .execute(&state.db)
            .await?;
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Whether a row of the workspace refers to the file.
async fn referenced(state: &AppState, device: &Device, sha: &str) -> ApiResult<bool> {
    let one = json!({ "sha256": sha });
    let list = Value::Array(vec![one.clone()]);
    for (entity, field) in state.manifest.blob_fields() {
        // Names come from the compiled-in manifest and are quoted.
        let sql = format!(
            "SELECT EXISTS (SELECT 1 FROM \"{table}\" WHERE \"workspace_id\" = $1 AND (\"{col}\" @> $2 OR \"{col}\" @> $3))",
            table = entity.table.replace('"', "\"\""),
            col = field.name.replace('"', "\"\""),
        );
        let found: bool = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
            .bind(device.workspace_id)
            .bind(&list)
            .bind(&one)
            .fetch_one(&state.db)
            .await?;
        if found {
            return Ok(true);
        }
    }
    Ok(false)
}

pub async fn download(
    State(state): State<AppState>,
    device: Device,
    Path(sha): Path<String>,
    Query(q): Query<KindQuery>,
) -> ApiResult<Response> {
    let store = storage(&state)?;
    let d = digest(&sha)?;
    let not_found = || {
        ApiError::new(
            StatusCode::NOT_FOUND,
            "not_found",
            "no such file on the server (yet)",
        )
    };
    if !referenced(&state, &device, &sha).await? {
        return Err(not_found());
    }
    let row: Option<(String, bool, bool)> =
        sqlx::query_as("SELECT mime, state = 'stored', thumb_stored FROM blob WHERE sha256 = $1")
            .bind(&d)
            .fetch_optional(&state.db)
            .await?;
    let Some((mime, original, thumb)) = row else {
        return Err(not_found());
    };
    let (available, mime) = match q.kind {
        Kind::Original => (original, mime),
        Kind::Thumb => (thumb, THUMB_MIME.to_owned()),
    };
    if !available {
        return Err(not_found());
    }
    let bytes = store
        .get(&key(&sha, q.kind))
        .await
        .map_err(storage_error)?
        .ok_or_else(not_found)?;
    let mut res = bytes.into_response();
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&mime)
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    // Content never changes under the same name.
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=31536000, immutable"),
    );
    Ok(res)
}

//! Who may sync. The first device creates the team workspace with the
//! server's admin password (PLATLOT_ADMIN_PASSWORD) and becomes its admin;
//! the admin hands out single-use invite codes; each device that joins gets
//! its own token, which the admin can revoke.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::AppState;
use crate::auth::{Device, new_invite_code, new_token, normalize_code, sha256};
use crate::error::{ApiError, ApiResult};

const INVITE_DAYS: i64 = 7;

#[derive(Serialize)]
pub struct WorkspaceInfo {
    pub id: Uuid,
    pub name: String,
}

#[derive(Serialize)]
pub struct Session {
    pub device_id: Uuid,
    pub token: String,
    pub workspace: WorkspaceInfo,
    pub admin: bool,
}

fn device_name(name: &str) -> ApiResult<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(ApiError::bad_request("device name must be 1–80 characters"));
    }
    Ok(name.to_owned())
}

async fn add_device(
    tx: &mut sqlx::PgConnection,
    workspace_id: Uuid,
    name: &str,
    admin: bool,
) -> ApiResult<(Uuid, String)> {
    let id = Uuid::now_v7();
    let token = new_token();
    sqlx::query("INSERT INTO device (id, workspace_id, name, role, token_sha256) VALUES ($1, $2, $3, $4, $5)")
        .bind(id)
        .bind(workspace_id)
        .bind(name)
        .bind(if admin { "admin" } else { "member" })
        .bind(sha256(&token))
        .execute(&mut *tx)
        .await?;
    Ok((id, token))
}

#[derive(Deserialize)]
pub struct CreateWorkspace {
    pub admin_password: String,
    /// The creating device's own workspace id, so its rows keep their workspace.
    pub workspace_id: Uuid,
    pub workspace_name: String,
    pub device_name: String,
}

pub async fn create_workspace(
    State(state): State<AppState>,
    Json(req): Json<CreateWorkspace>,
) -> ApiResult<(StatusCode, Json<Session>)> {
    let Some(expected) = state.admin_password.as_deref() else {
        return Err(ApiError::forbidden(
            "creating workspaces is disabled: PLATLOT_ADMIN_PASSWORD is not set on the server",
        ));
    };
    if sha256(&req.admin_password) != sha256(expected) {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "wrong_password",
            "wrong admin password",
        ));
    }
    let name = req.workspace_name.trim();
    if name.is_empty() || name.chars().count() > 120 {
        return Err(ApiError::bad_request(
            "workspace name must be 1–120 characters",
        ));
    }
    let device = device_name(&req.device_name)?;
    let mut tx = state.db.begin().await?;
    let created = sqlx::query("INSERT INTO workspace (id, name, personal) VALUES ($1, $2, false) ON CONFLICT (id) DO NOTHING")
        .bind(req.workspace_id)
        .bind(name)
        .execute(&mut *tx)
        .await?;
    if created.rows_affected() == 0 {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "workspace_exists",
            "this workspace is already on the server: join it with an invite code",
        ));
    }
    let (device_id, token) = add_device(&mut tx, req.workspace_id, &device, true).await?;
    tx.commit().await?;
    tracing::info!(workspace = %req.workspace_id, "workspace created by {device}");
    let workspace = WorkspaceInfo {
        id: req.workspace_id,
        name: name.to_owned(),
    };
    Ok((
        StatusCode::CREATED,
        Json(Session {
            device_id,
            token,
            workspace,
            admin: true,
        }),
    ))
}

#[derive(Serialize)]
pub struct Invite {
    pub code: String,
    pub expires_at: DateTime<Utc>,
}

pub async fn create_invite(State(state): State<AppState>, me: Device) -> ApiResult<Json<Invite>> {
    if !me.admin {
        return Err(ApiError::forbidden(
            "only the workspace admin can invite devices",
        ));
    }
    let code = new_invite_code();
    let expires_at = Utc::now() + Duration::days(INVITE_DAYS);
    sqlx::query("INSERT INTO invite (code_sha256, workspace_id, created_by, expires_at) VALUES ($1, $2, $3, $4)")
        .bind(sha256(&code))
        .bind(me.workspace_id)
        .bind(me.id)
        .bind(expires_at)
        .execute(&state.db)
        .await?;
    Ok(Json(Invite { code, expires_at }))
}

#[derive(Deserialize)]
pub struct Join {
    pub code: String,
    pub device_name: String,
}

pub async fn join(
    State(state): State<AppState>,
    Json(req): Json<Join>,
) -> ApiResult<Json<Session>> {
    let device = device_name(&req.device_name)?;
    let mut tx = state.db.begin().await?;
    let invite: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT i.workspace_id, w.name FROM invite i JOIN workspace w ON w.id = i.workspace_id
         WHERE i.code_sha256 = $1 AND i.used_at IS NULL AND i.expires_at > now() FOR UPDATE OF i",
    )
    .bind(sha256(&normalize_code(&req.code)))
    .fetch_optional(&mut *tx)
    .await?;
    let Some((workspace_id, name)) = invite else {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "bad_invite",
            "the invite code is wrong, used or expired",
        ));
    };
    let (device_id, token) = add_device(&mut tx, workspace_id, &device, false).await?;
    sqlx::query("UPDATE invite SET used_at = now(), used_by = $2 WHERE code_sha256 = $1")
        .bind(sha256(&normalize_code(&req.code)))
        .bind(device_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    tracing::info!(workspace = %workspace_id, "device {device} joined");
    Ok(Json(Session {
        device_id,
        token,
        workspace: WorkspaceInfo {
            id: workspace_id,
            name,
        },
        admin: false,
    }))
}

#[derive(Serialize)]
pub struct Me {
    pub device: DeviceInfo,
    pub workspace: WorkspaceInfo,
    /// The server's schema version; a client with another version should update.
    pub schema: String,
    /// The server stores photos.
    pub photos: bool,
}

#[derive(Serialize)]
pub struct DeviceInfo {
    pub id: Uuid,
    pub name: String,
    pub admin: bool,
}

pub async fn me(State(state): State<AppState>, me: Device) -> ApiResult<Json<Me>> {
    let name: String = sqlx::query_scalar("SELECT name FROM workspace WHERE id = $1")
        .bind(me.workspace_id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(Me {
        device: DeviceInfo {
            id: me.id,
            name: me.name,
            admin: me.admin,
        },
        workspace: WorkspaceInfo {
            id: me.workspace_id,
            name,
        },
        schema: state.manifest.version.clone(),
        photos: state.storage.is_some(),
    }))
}

#[derive(Serialize, sqlx::FromRow)]
pub struct DeviceRow {
    pub id: Uuid,
    pub name: String,
    pub role: String,
    pub created_at: DateTime<Utc>,
    pub last_seen_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
}

pub async fn devices(State(state): State<AppState>, me: Device) -> ApiResult<Json<Vec<DeviceRow>>> {
    if !me.admin {
        return Err(ApiError::forbidden(
            "only the workspace admin can list devices",
        ));
    }
    let rows = sqlx::query_as("SELECT id, name, role, created_at, last_seen_at, revoked_at FROM device WHERE workspace_id = $1 ORDER BY created_at")
        .bind(me.workspace_id)
        .fetch_all(&state.db)
        .await?;
    Ok(Json(rows))
}

pub async fn revoke_device(
    State(state): State<AppState>,
    me: Device,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    if !me.admin {
        return Err(ApiError::forbidden(
            "only the workspace admin can revoke devices",
        ));
    }
    if id == me.id {
        return Err(ApiError::bad_request("a device cannot revoke itself"));
    }
    let done = sqlx::query("UPDATE device SET revoked_at = now() WHERE id = $1 AND workspace_id = $2 AND revoked_at IS NULL")
        .bind(id)
        .bind(me.workspace_id)
        .execute(&state.db)
        .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "not_found",
            "no such active device in this workspace",
        ));
    }
    Ok(StatusCode::NO_CONTENT)
}

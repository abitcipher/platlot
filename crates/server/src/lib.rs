//! Platlot server: applies the generated schema and seeds, serves the
//! manifest, gives devices access to a workspace (see `access`) and syncs
//! their changes (see `sync`).

pub mod access;
pub mod auth;
pub mod blobs;
pub mod error;
pub mod manifest;
pub mod storage;
pub mod sync;

use std::sync::Arc;

use anyhow::{Context, Result};
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use sqlx::PgPool;
use tower_http::cors::{Any, CorsLayer};

pub const SCHEMA_SQL: &str = include_str!("../../../generated/sql/server.sql");
pub const SEED_SQL: &str = include_str!("../../../generated/sql/seed.sql");
pub const MANIFEST: &str = include_str!("../../../generated/manifest.json");

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub manifest: Arc<manifest::Manifest>,
    /// Needed to create a workspace; None disables creating workspaces.
    pub admin_password: Option<Arc<str>>,
    /// Photo storage; None when the server does not store photos.
    pub storage: Option<Arc<storage::Storage>>,
}

impl AppState {
    pub fn new(db: PgPool, admin_password: Option<String>) -> Result<Self> {
        Ok(Self {
            db,
            manifest: Arc::new(manifest::Manifest::parse(MANIFEST)?),
            admin_password: admin_password.filter(|p| !p.is_empty()).map(Arc::from),
            storage: None,
        })
    }

    pub fn with_storage(mut self, storage: storage::Storage) -> Self {
        self.storage = Some(Arc::new(storage));
        self
    }
}

/// Applies the generated DDL and reference seeds. Both scripts are idempotent.
pub async fn migrate(db: &PgPool) -> Result<()> {
    sqlx::raw_sql(SCHEMA_SQL)
        .execute(db)
        .await
        .context("applying generated/sql/server.sql")?;
    sqlx::raw_sql(SEED_SQL)
        .execute(db)
        .await
        .context("applying generated/sql/seed.sql")?;
    Ok(())
}

pub fn router(state: AppState) -> Router {
    // Devices authenticate with a bearer token, never cookies, so any origin
    // may call the API: the web app, the desktop app (tauri://localhost) or a
    // phone.
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]);
    Router::new()
        .route("/health", get(health))
        .route("/api/manifest", get(manifest))
        .route("/api/workspaces", post(access::create_workspace))
        .route("/api/join", post(access::join))
        .route("/api/me", get(access::me))
        .route("/api/invites", post(access::create_invite))
        .route("/api/devices", get(access::devices))
        .route("/api/devices/{id}/revoke", post(access::revoke_device))
        .route("/sync/push", post(sync::push))
        .route("/sync/pull", get(sync::pull))
        .route("/blobs/missing", post(blobs::missing))
        .route(
            "/blobs/{sha}",
            // Originals up to the schema's limit (20 MB), plus some headroom.
            put(blobs::upload)
                .layer(DefaultBodyLimit::max(25 * 1024 * 1024))
                .get(blobs::download),
        )
        .layer(cors)
        .with_state(state)
}

async fn health(State(state): State<AppState>) -> impl IntoResponse {
    let version: Result<String, _> =
        sqlx::query_scalar("SELECT value FROM schema_meta WHERE key = 'version'")
            .fetch_one(&state.db)
            .await;
    match version {
        Ok(v) => (
            StatusCode::OK,
            Json(serde_json::json!({ "status": "ok", "schema": v })),
        ),
        Err(e) => {
            tracing::warn!("health check failed: {e}");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "status": "db_unavailable" })),
            )
        }
    }
}

async fn manifest() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "application/json")], MANIFEST)
}

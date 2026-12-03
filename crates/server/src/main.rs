//! Platlot server. This first version applies the generated schema and seeds
//! and serves the sync manifest; the sync endpoints come next.

use std::net::SocketAddr;

use anyhow::{Context, Result};
use axum::extract::State;
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use tracing_subscriber::EnvFilter;

const SCHEMA_SQL: &str = include_str!("../../../generated/sql/server.sql");
const SEED_SQL: &str = include_str!("../../../generated/sql/seed.sql");
const MANIFEST: &str = include_str!("../../../generated/manifest.json");

#[derive(Clone)]
struct AppState {
    db: PgPool,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let database_url = std::env::var("DATABASE_URL").context("DATABASE_URL is not set")?;
    let addr: SocketAddr = std::env::var("PLATLOT_LISTEN")
        .unwrap_or_else(|_| "0.0.0.0:8080".into())
        .parse()
        .context("PLATLOT_LISTEN must be host:port")?;

    let db = PgPoolOptions::new()
        .max_connections(10)
        .connect(&database_url)
        .await
        .context("connecting to PostgreSQL")?;
    migrate(&db).await?;

    let app = router(AppState { db });
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!("listening on {addr}");
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

/// Applies the generated DDL and reference seeds. Both scripts are idempotent.
async fn migrate(db: &PgPool) -> Result<()> {
    sqlx::raw_sql(SCHEMA_SQL).execute(db).await.context("applying generated/sql/server.sql")?;
    sqlx::raw_sql(SEED_SQL).execute(db).await.context("applying generated/sql/seed.sql")?;
    tracing::info!("schema and reference seeds applied");
    Ok(())
}

fn router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/api/manifest", get(manifest))
        .with_state(state)
}

async fn health(State(state): State<AppState>) -> impl IntoResponse {
    let version: Result<String, _> =
        sqlx::query_scalar("SELECT value FROM schema_meta WHERE key = 'version'")
            .fetch_one(&state.db)
            .await;
    match version {
        Ok(v) => (StatusCode::OK, Json(serde_json::json!({ "status": "ok", "schema": v }))),
        Err(e) => {
            tracing::warn!("health check failed: {e}");
            (StatusCode::SERVICE_UNAVAILABLE, Json(serde_json::json!({ "status": "db_unavailable" })))
        }
    }
}

async fn manifest() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "application/json")], MANIFEST)
}

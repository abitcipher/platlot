//! Platlot server binary. Settings come from the environment:
//! - DATABASE_URL: PostgreSQL connection string (required);
//! - PLATLOT_LISTEN: host:port, default 0.0.0.0:8080;
//! - PLATLOT_ADMIN_PASSWORD: needed to create the team workspace; when unset,
//!   devices can only join existing workspaces with invite codes;
//! - S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY: photo storage
//!   (RustFS); without S3_ENDPOINT photos stay on the devices.

use std::net::SocketAddr;

use anyhow::{Context, Result};
use platlot_server::storage::{Storage, StorageConfig};
use platlot_server::{AppState, migrate, router};
use sqlx::postgres::PgPoolOptions;
use tracing_subscriber::EnvFilter;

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
    tracing::info!("schema and reference seeds applied");

    let mut state = AppState::new(db, std::env::var("PLATLOT_ADMIN_PASSWORD").ok())?;
    match StorageConfig::from_env()? {
        None => tracing::warn!("S3_ENDPOINT is not set: photos are not synced"),
        Some(cfg) => state = state.with_storage(connect_storage(&cfg).await?),
    }
    if state.admin_password.is_none() {
        tracing::warn!("PLATLOT_ADMIN_PASSWORD is not set: new workspaces cannot be created");
    }
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!("listening on {addr}");
    axum::serve(listener, router(state))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

/// The storage may still be starting (docker compose): try for a minute.
async fn connect_storage(cfg: &StorageConfig) -> Result<Storage> {
    let mut attempt = 0;
    loop {
        match Storage::connect(cfg).await {
            Ok(s) => {
                tracing::info!(
                    "photo storage ready at {} (bucket {})",
                    cfg.endpoint,
                    cfg.bucket
                );
                return Ok(s);
            }
            Err(e) if attempt < 30 => {
                attempt += 1;
                tracing::info!("waiting for photo storage: {e:#}");
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            }
            Err(e) => return Err(e.context("connecting to photo storage")),
        }
    }
}

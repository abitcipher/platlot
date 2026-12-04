//! Platlot server binary. Settings come from the environment:
//! - DATABASE_URL: PostgreSQL connection string (required);
//! - PLATLOT_LISTEN: host:port, default 0.0.0.0:8080;
//! - PLATLOT_ADMIN_PASSWORD: needed to create the team workspace; when unset,
//!   devices can only join existing workspaces with invite codes.

use std::net::SocketAddr;

use anyhow::{Context, Result};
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

    let state = AppState::new(db, std::env::var("PLATLOT_ADMIN_PASSWORD").ok())?;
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

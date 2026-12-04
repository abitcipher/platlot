//! Schema-driven code generation for Platlot.
//!
//! `schemas/` (JSON Schema + `x-*` extensions) is the single source of truth.
//! This crate turns it into SQL for PostgreSQL and PGlite, reference seeds,
//! the runtime sync manifest and TypeScript types, and validates rows.

pub mod manifest;
pub mod model;
pub mod seed;
pub mod sql;
pub mod ts;
pub mod validate;

use std::path::{Path, PathBuf};

use anyhow::Result;

pub use model::Registry;
pub use validate::{Validators, Violation};

/// One generated file: path relative to the output directory, and its content.
pub struct Output {
    pub path: PathBuf,
    pub content: String,
}

/// Loads `schemas_root` and renders every generated file.
pub fn generate(schemas_root: &Path) -> Result<Vec<Output>> {
    let registry = Registry::load(schemas_root)?;
    let validators = Validators::new(&registry)?;
    let seeds = seed::load(schemas_root, &registry, &validators)?;
    let file = |path: &str, content: String| Output {
        path: PathBuf::from(path),
        content,
    };
    Ok(vec![
        file("manifest.json", manifest::json(&registry)),
        file("sql/server.sql", sql::ddl(&registry, sql::Target::Server)),
        file("sql/client.sql", sql::ddl(&registry, sql::Target::Client)),
        file("sql/seed.sql", seed::sql(&registry, &seeds)),
        file("ts/entities.ts", ts::types(&registry)),
    ])
}

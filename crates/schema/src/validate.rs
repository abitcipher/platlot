//! JSON Schema validation of rows, compiled once per entity.

use std::collections::BTreeMap;

use anyhow::{Result, anyhow};
use serde_json::Value;

use crate::model::Registry;

pub struct Validators {
    by_entity: BTreeMap<String, jsonschema::Validator>,
}

/// One validation failure, located by JSON pointer.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Violation {
    pub path: String,
    pub message: String,
}

impl Validators {
    pub fn new(registry: &Registry) -> Result<Self> {
        let mut by_entity = BTreeMap::new();
        for entity in &registry.entities {
            let validator = jsonschema::options()
                .should_validate_formats(true)
                .build(&entity.schema)
                .map_err(|e| anyhow!("{}: invalid JSON Schema: {e}", entity.spec.name))?;
            by_entity.insert(entity.spec.name.clone(), validator);
        }
        Ok(Self { by_entity })
    }

    /// Validates a full row (business properties only, no system columns).
    pub fn validate(&self, entity: &str, row: &Value) -> Result<Vec<Violation>> {
        let validator = self
            .by_entity
            .get(entity)
            .ok_or_else(|| anyhow!("unknown entity {entity}"))?;
        Ok(validator
            .iter_errors(row)
            .map(|e| Violation {
                path: e.instance_path().to_string(),
                message: e.to_string(),
            })
            .collect())
    }
}

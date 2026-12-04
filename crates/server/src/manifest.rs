//! The generated manifest, as the server uses it: which entities sync, their
//! tables, fields and JSON Schema (compiled once, to validate merged rows).

use std::collections::HashMap;

use anyhow::{Context, Result, anyhow};
use serde::Deserialize;
use serde_json::{Map, Value};

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Pull,
    Both,
    None,
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    Global,
    Workspace,
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Conflict {
    FieldLww,
    ServerWins,
}

#[derive(Debug, Deserialize)]
pub struct SyncRules {
    pub direction: Direction,
    pub scope: Scope,
    pub conflict: Conflict,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldSpec {
    pub name: String,
    pub sql_type: String,
    #[serde(default)]
    pub required: bool,
    /// "unique": the field identifies a row within a workspace (a natural key).
    #[serde(default)]
    pub index: Option<String>,
    /// Files: `{accept, maxBytes}`; values are `{sha256, mime, …}` or lists of them.
    #[serde(default)]
    pub blob: Option<Value>,
    #[serde(default)]
    pub default: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawEntity {
    name: String,
    table: String,
    sync: SyncRules,
    #[serde(default)]
    soft_delete: bool,
    fields: Vec<FieldSpec>,
    schema: Value,
}

#[derive(Deserialize)]
struct RawManifest {
    version: String,
    entities: Vec<RawEntity>,
}

pub struct Entity {
    pub name: String,
    pub table: String,
    pub sync: SyncRules,
    pub soft_delete: bool,
    pub fields: Vec<FieldSpec>,
    /// Fields whose schema type allows null; other fields drop a null value
    /// before validation, as the client does (absent = not set).
    nullable: Vec<String>,
    validator: jsonschema::Validator,
}

impl Entity {
    pub fn field(&self, name: &str) -> Option<&FieldSpec> {
        self.fields.iter().find(|f| f.name == name)
    }

    /// Fields that identify a row within a workspace, like a cadastre number.
    pub fn natural_keys(&self) -> impl Iterator<Item = &FieldSpec> {
        self.fields
            .iter()
            .filter(|f| f.index.as_deref() == Some("unique"))
    }

    pub fn has_field(&self, name: &str) -> bool {
        self.fields.iter().any(|f| f.name == name)
    }

    /// The entity's own fields of `row`, shaped like the client validates them.
    pub fn business_fields(&self, row: &Map<String, Value>) -> Map<String, Value> {
        self.fields
            .iter()
            .filter_map(|f| {
                let v = row.get(&f.name)?;
                (!v.is_null() || self.nullable.contains(&f.name))
                    .then(|| (f.name.clone(), v.clone()))
            })
            .collect()
    }

    /// Problems with `row` (business fields only); empty when it is valid.
    pub fn validate(&self, row: &Map<String, Value>) -> Vec<String> {
        let instance = Value::Object(self.business_fields(row));
        self.validator
            .iter_errors(&instance)
            .map(|e| {
                let path = e.instance_path().to_string();
                if path.is_empty() {
                    e.to_string()
                } else {
                    format!("{}: {e}", path.trim_start_matches('/'))
                }
            })
            .collect()
    }
}

pub struct Manifest {
    pub version: String,
    entities: HashMap<String, Entity>,
}

impl Manifest {
    pub fn parse(json: &str) -> Result<Self> {
        let raw: RawManifest = serde_json::from_str(json).context("parsing manifest.json")?;
        let mut entities = HashMap::new();
        for e in raw.entities {
            let validator = jsonschema::validator_for(&e.schema)
                .map_err(|err| anyhow!("schema of {}: {err}", e.name))?;
            let props = e.schema.get("properties").and_then(Value::as_object);
            let nullable = e
                .fields
                .iter()
                .filter(|f| {
                    let t = props
                        .and_then(|p| p.get(&f.name))
                        .and_then(|p| p.get("type"));
                    matches!(t, Some(Value::Array(types)) if types.iter().any(|t| t == "null"))
                })
                .map(|f| f.name.clone())
                .collect();
            entities.insert(
                e.name.clone(),
                Entity {
                    name: e.name,
                    table: e.table,
                    sync: e.sync,
                    soft_delete: e.soft_delete,
                    fields: e.fields,
                    nullable,
                    validator,
                },
            );
        }
        Ok(Self {
            version: raw.version,
            entities,
        })
    }

    /// (table, field) pairs that hold file references in workspace data.
    pub fn blob_fields(&self) -> Vec<(&Entity, &FieldSpec)> {
        self.entities
            .values()
            .filter(|e| e.sync.scope == Scope::Workspace)
            .flat_map(|e| {
                e.fields
                    .iter()
                    .filter(|f| f.blob.is_some())
                    .map(move |f| (e, f))
            })
            .collect()
    }

    /// File types any blob field accepts, and the largest size allowed.
    pub fn blob_limits(&self) -> (Vec<String>, usize) {
        let mut accept = Vec::new();
        let mut max = 0usize;
        for (_, f) in self.blob_fields() {
            let b = f.blob.as_ref().unwrap();
            for m in b
                .get("accept")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                if !accept.iter().any(|a| a == m) {
                    accept.push(m.to_owned());
                }
            }
            max = max.max(b.get("maxBytes").and_then(Value::as_u64).unwrap_or(0) as usize);
        }
        (accept, max)
    }

    /// An entity that devices may write: two-way sync, per workspace.
    pub fn writable(&self, name: &str) -> Option<&Entity> {
        self.entities
            .get(name)
            .filter(|e| e.sync.direction == Direction::Both && e.sync.scope == Scope::Workspace)
    }
}

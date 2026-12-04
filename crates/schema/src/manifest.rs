//! The sync manifest: everything a client or the server needs to know about
//! entities at runtime (tables, sync rules, fields, the JSON Schema itself).

use serde::Serialize;
use serde_json::Value;

use crate::model::{EntitySpec, Field, Registry};

#[derive(Serialize)]
pub struct Manifest<'a> {
    pub version: &'a str,
    pub entities: Vec<EntityManifest<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityManifest<'a> {
    #[serde(flatten)]
    pub spec: &'a EntitySpec,
    pub fields: &'a [Field],
    pub system_columns: Vec<&'static str>,
    pub schema: &'a Value,
}

pub fn build(registry: &Registry) -> Manifest<'_> {
    Manifest {
        version: &registry.version,
        entities: registry
            .entities
            .iter()
            .map(|e| {
                let mut system = Vec::new();
                if e.workspace_scoped() {
                    system.push("workspace_id");
                }
                system.extend(["created_at", "updated_at"]);
                if e.spec.soft_delete {
                    system.push("deleted_at");
                }
                if e.synced() {
                    system.push("_rev");
                    if e.spec.sync.conflict == crate::model::Conflict::FieldLww {
                        system.push("_hlc");
                    }
                }
                EntityManifest {
                    spec: &e.spec,
                    fields: &e.fields,
                    system_columns: system,
                    schema: &e.schema,
                }
            })
            .collect(),
    }
}

pub fn json(registry: &Registry) -> String {
    serde_json::to_string_pretty(&build(registry)).expect("manifest is always serialisable") + "\n"
}

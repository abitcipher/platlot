//! Loads entity schemas (JSON Schema + `x-*` extensions) into a [`Registry`].

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Bump when the generated SQL changes for the same schemas (e.g. a new kind
/// of migration statement), so existing databases apply it.
pub const DDL_REVISION: u32 = 3;

/// Folders under the schema root that hold `*.schema.json` entity files.
pub const ENTITY_DIRS: [&str; 2] = ["refs", "entities"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// Server-managed lookup data (admin units, classifiers).
    Reference,
    /// User data entered on devices.
    Data,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    /// Server → clients only; clients never write.
    Pull,
    /// Clients write offline, changes flow both ways.
    Both,
    /// Never leaves the device.
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    Global,
    Workspace,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Conflict {
    /// Per-field last-writer-wins by hybrid logical clock.
    FieldLww,
    /// The server's version always replaces the client's.
    ServerWins,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SyncSpec {
    pub direction: Direction,
    pub scope: Scope,
    pub conflict: Conflict,
}

/// The `x-entity` block of a schema.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EntitySpec {
    pub name: String,
    pub table: String,
    pub kind: Kind,
    pub sync: SyncSpec,
    #[serde(default)]
    pub soft_delete: bool,
    pub display: String,
    #[serde(default)]
    pub order: Vec<String>,
    /// Self-reference column that makes the entity a tree.
    #[serde(default)]
    pub tree: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JsonType {
    String,
    Number,
    Integer,
    Boolean,
    Object,
    Array,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IndexKind {
    Plain,
    Unique,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub name: String,
    pub json_type: JsonType,
    pub format: Option<String>,
    pub sql_type: String,
    pub nullable: bool,
    pub required: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<IndexKind>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub enum_values: Vec<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub i18n: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub sensitive: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scale: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blob: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<Value>,
    /// `x-replaces`: an older column whose values move into this field (wrapped
    /// in an array when this field is one) and which is then dropped.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replaces: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Entity {
    pub spec: EntitySpec,
    pub fields: Vec<Field>,
    /// The full JSON Schema document, used for validation.
    pub schema: Value,
    pub source: PathBuf,
}

impl Entity {
    pub fn field(&self, name: &str) -> Option<&Field> {
        self.fields.iter().find(|f| f.name == name)
    }

    pub fn id_field(&self) -> &Field {
        self.field("id")
            .expect("registry validation guarantees an id field")
    }

    pub fn synced(&self) -> bool {
        self.spec.sync.direction != Direction::None
    }

    pub fn workspace_scoped(&self) -> bool {
        self.spec.sync.scope == Scope::Workspace
    }
}

#[derive(Debug, Clone)]
pub struct Registry {
    /// Entities in dependency order: an entity comes after every entity it references.
    pub entities: Vec<Entity>,
    /// SHA-256 over every schema file, in a stable order.
    pub version: String,
}

impl Registry {
    pub fn load(root: &Path) -> Result<Self> {
        let mut files = Vec::new();
        for dir in ENTITY_DIRS {
            let dir = root.join(dir);
            if !dir.is_dir() {
                continue;
            }
            for entry in fs::read_dir(&dir).with_context(|| format!("reading {}", dir.display()))? {
                let path = entry?.path();
                if path.to_string_lossy().ends_with(".schema.json") {
                    files.push(path);
                }
            }
        }
        files.sort();
        ensure!(
            !files.is_empty(),
            "no *.schema.json files under {}",
            root.display()
        );

        let mut hasher = <sha2::Sha256 as sha2::Digest>::new();
        // Devices re-run the DDL only when the version changes, so it must change
        // with the generator's output too, not only with the schemas.
        sha2::Digest::update(
            &mut hasher,
            format!("ddl-revision:{DDL_REVISION}\n").as_bytes(),
        );
        let mut entities = Vec::new();
        for path in files {
            let text =
                fs::read_to_string(&path).with_context(|| format!("reading {}", path.display()))?;
            sha2::Digest::update(&mut hasher, text.as_bytes());
            let schema: Value = serde_json::from_str(&text)
                .with_context(|| format!("parsing {}", path.display()))?;
            let entity = parse_entity(schema, path.clone())
                .with_context(|| format!("in {}", path.display()))?;
            entities.push(entity);
        }
        let version = hex::encode(sha2::Digest::finalize(hasher));
        let entities = order_by_dependencies(entities)?;
        let registry = Registry { entities, version };
        registry.check()?;
        Ok(registry)
    }

    pub fn entity(&self, name: &str) -> Option<&Entity> {
        self.entities.iter().find(|e| e.spec.name == name)
    }

    fn check(&self) -> Result<()> {
        let mut tables = BTreeSet::new();
        for e in &self.entities {
            let name = &e.spec.name;
            ensure!(
                tables.insert(e.spec.table.as_str()),
                "table {} is used twice",
                e.spec.table
            );
            ensure!(
                is_identifier(&e.spec.table),
                "{name}: bad table name {}",
                e.spec.table
            );
            let id = e
                .field("id")
                .with_context(|| format!("{name}: no id property"))?;
            ensure!(
                id.required && !id.nullable,
                "{name}: id must be required and non-null"
            );
            ensure!(
                e.field(&e.spec.display).is_some(),
                "{name}: display field {} not found",
                e.spec.display
            );
            if let Some(tree) = &e.spec.tree {
                let f = e
                    .field(tree)
                    .with_context(|| format!("{name}: tree field {tree} not found"))?;
                ensure!(
                    f.reference.as_deref() == Some(name),
                    "{name}: tree field {tree} must reference {name}"
                );
            }
            for key in &e.spec.order {
                let col = key.trim_start_matches('-');
                ensure!(
                    e.field(col).is_some() || SYSTEM_ORDER_COLUMNS.contains(&col),
                    "{name}: order column {col} not found"
                );
            }
            if e.spec.kind == Kind::Reference {
                ensure!(
                    e.spec.sync.direction != Direction::Both,
                    "{name}: reference data cannot sync both ways"
                );
            }
            for f in &e.fields {
                ensure!(
                    is_identifier(&f.name),
                    "{name}: bad property name {}",
                    f.name
                );
                if let Some(old) = &f.replaces {
                    ensure!(
                        is_identifier(old),
                        "{name}.{}: bad x-replaces name {old}",
                        f.name
                    );
                    ensure!(
                        e.field(old).is_none(),
                        "{name}.{}: replaced column {old} is still a property",
                        f.name
                    );
                    ensure!(
                        f.nullable || f.default.is_some(),
                        "{name}.{}: a replacing field must be nullable or have a default",
                        f.name
                    );
                }
                let Some(target) = &f.reference else { continue };
                let t = self.entity(target).with_context(|| {
                    format!("{name}.{}: references unknown entity {target}", f.name)
                })?;
                ensure!(
                    t.id_field().sql_type == f.sql_type,
                    "{name}.{}: type {} does not match {target}.id type {}",
                    f.name,
                    f.sql_type,
                    t.id_field().sql_type
                );
                if e.spec.kind == Kind::Reference {
                    ensure!(
                        t.spec.kind == Kind::Reference,
                        "{name}.{}: reference data may only point to reference data",
                        f.name
                    );
                }
            }
        }
        Ok(())
    }
}

/// System columns that `order` may name in addition to schema properties.
pub const SYSTEM_ORDER_COLUMNS: [&str; 2] = ["created_at", "updated_at"];

pub fn is_identifier(s: &str) -> bool {
    let mut chars = s.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
        && s.len() <= 63
}

fn parse_entity(schema: Value, source: PathBuf) -> Result<Entity> {
    let spec: EntitySpec = serde_json::from_value(
        schema
            .get("x-entity")
            .cloned()
            .context("missing x-entity")?,
    )
    .context("invalid x-entity")?;
    ensure!(is_identifier(&spec.name), "bad entity name {}", spec.name);
    ensure!(
        schema.get("additionalProperties") == Some(&Value::Bool(false)),
        "{}: set \"additionalProperties\": false so unknown fields are rejected",
        spec.name
    );

    let required: BTreeSet<&str> = schema
        .get("required")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let props = schema
        .get("properties")
        .and_then(Value::as_object)
        .context("missing properties")?;

    let mut fields = Vec::new();
    for (name, raw) in props {
        let prop = resolve_local_ref(&schema, raw)?;
        fields.push(
            parse_field(name, prop, required.contains(name.as_str()))
                .with_context(|| format!("property {name}"))?,
        );
    }
    for name in &required {
        ensure!(
            props.contains_key(*name),
            "required property {name} is not defined"
        );
    }
    Ok(Entity {
        spec,
        fields,
        schema,
        source,
    })
}

/// Follows a `{"$ref": "#/$defs/..."}` inside the same document.
fn resolve_local_ref<'a>(root: &'a Value, prop: &'a Value) -> Result<&'a Value> {
    let Some(reference) = prop.get("$ref").and_then(Value::as_str) else {
        return Ok(prop);
    };
    let pointer = reference
        .strip_prefix('#')
        .with_context(|| format!("only local $ref is supported, got {reference}"))?;
    root.pointer(pointer)
        .with_context(|| format!("$ref {reference} not found"))
}

fn parse_field(name: &str, prop: &Value, required: bool) -> Result<Field> {
    let (json_type, nullable_by_type) = json_type(prop)?;
    let format = prop
        .get("format")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let i18n = prop.get("x-i18n").and_then(Value::as_bool).unwrap_or(false);
    let reference = prop.get("x-ref").and_then(Value::as_str).map(str::to_owned);
    let sql_override = prop.get("x-sql").and_then(Value::as_str).map(str::to_owned);

    let sql_type = match (&sql_override, json_type, format.as_deref()) {
        (Some(sql), _, _) => sql.clone(),
        (None, JsonType::String, Some("uuid")) => "uuid".into(),
        (None, JsonType::String, Some("date-time")) => "timestamptz".into(),
        (None, JsonType::String, Some("date")) => "date".into(),
        (None, JsonType::String, _) => "text".into(),
        (None, JsonType::Integer, _) => "bigint".into(),
        (None, JsonType::Number, _) => "double precision".into(),
        (None, JsonType::Boolean, _) => "boolean".into(),
        (None, JsonType::Object | JsonType::Array, _) => "jsonb".into(),
    };
    if i18n && json_type != JsonType::Object {
        bail!("x-i18n is only valid on objects");
    }

    let enum_values = prop
        .get("enum")
        .and_then(Value::as_array)
        .map(|values| {
            values
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();

    let index = match prop.get("x-index") {
        None | Some(Value::Bool(false)) => None,
        Some(Value::Bool(true)) => Some(IndexKind::Plain),
        Some(Value::String(s)) if s == "unique" => Some(IndexKind::Unique),
        Some(other) => bail!("x-index must be true or \"unique\", got {other}"),
    };

    let blob = prop
        .get("items")
        .and_then(|items| items.get("x-blob"))
        .or_else(|| prop.get("x-blob"))
        .cloned();

    let default = prop.get("default").cloned();
    // A column may be NULL when the schema allows null, or when the property is
    // optional and has no default to fall back on.
    let nullable = nullable_by_type || (!required && default.is_none());

    Ok(Field {
        name: name.to_owned(),
        json_type,
        format,
        sql_type,
        nullable,
        required,
        reference,
        index,
        enum_values,
        i18n,
        sensitive: prop
            .get("x-sensitive")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        scale: prop
            .get("x-scale")
            .and_then(Value::as_u64)
            .map(|s| s as u32),
        blob,
        default,
        replaces: prop
            .get("x-replaces")
            .and_then(Value::as_str)
            .map(str::to_owned),
    })
}

/// Returns the JSON type of a property and whether `null` is allowed.
fn json_type(prop: &Value) -> Result<(JsonType, bool)> {
    let names: Vec<&str> = match prop.get("type") {
        Some(Value::String(s)) => vec![s.as_str()],
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).collect(),
        _ => bail!("\"type\" is required"),
    };
    let nullable = names.contains(&"null");
    let non_null: Vec<&str> = names.into_iter().filter(|n| *n != "null").collect();
    let [one] = non_null.as_slice() else {
        bail!("exactly one non-null type is supported, got {non_null:?}");
    };
    let t = match *one {
        "string" => JsonType::String,
        "number" => JsonType::Number,
        "integer" => JsonType::Integer,
        "boolean" => JsonType::Boolean,
        "object" => JsonType::Object,
        "array" => JsonType::Array,
        other => bail!("unsupported type {other}"),
    };
    Ok((t, nullable))
}

/// Topological sort so referenced tables are created and seeded first.
fn order_by_dependencies(entities: Vec<Entity>) -> Result<Vec<Entity>> {
    let mut pending: BTreeMap<String, Entity> = entities
        .into_iter()
        .map(|e| (e.spec.name.clone(), e))
        .collect();
    let mut ordered: Vec<Entity> = Vec::new();
    while !pending.is_empty() {
        let ready: Vec<String> = pending
            .values()
            .filter(|e| {
                e.fields
                    .iter()
                    .filter_map(|f| f.reference.as_deref())
                    .all(|r| {
                        r == e.spec.name
                            || ordered.iter().any(|o| o.spec.name == r)
                            || !pending.contains_key(r)
                    })
            })
            .map(|e| e.spec.name.clone())
            .collect();
        ensure!(
            !ready.is_empty(),
            "reference cycle between {:?}",
            pending.keys().collect::<Vec<_>>()
        );
        for name in ready {
            ordered.push(pending.remove(&name).expect("name came from pending"));
        }
    }
    Ok(ordered)
}

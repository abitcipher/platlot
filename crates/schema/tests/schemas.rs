use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use platlot_schema::{Registry, Validators};
use serde_json::{Value, json};

fn schemas_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../schemas")
}

fn valid_parcel() -> Value {
    json!({
        "id": "0193a1b2-0000-7000-8000-000000000001",
        "admin_unit_id": "0193a1b2-0000-7000-8000-000000000002",
        "cadastre_number": "3221289000:04:006:0007",
        "area_ha": 1.5067,
        "ownership_form_id": "private",
        "land_category_id": "agricultural",
        "purpose_id": "01.01",
        "owner_name": "Test Owner",
        "currency": "USD",
        "photos": []
    })
}

#[test]
fn project_schemas_load_in_dependency_order() {
    let registry = Registry::load(&schemas_root()).unwrap();
    let names: Vec<&str> = registry
        .entities
        .iter()
        .map(|e| e.spec.name.as_str())
        .collect();
    let pos = |n: &str| names.iter().position(|x| *x == n).unwrap();
    assert!(pos("land_category") < pos("land_purpose"));
    assert!(pos("land_purpose") < pos("parcel"));
    assert!(pos("admin_unit") < pos("parcel"));
}

#[test]
fn generated_files_are_up_to_date() {
    let root = schemas_root();
    for file in platlot_schema::generate(&root).unwrap() {
        let path = root.join("../generated").join(&file.path);
        let on_disk = fs::read_to_string(&path).unwrap_or_default();
        assert!(
            on_disk == file.content,
            "{} is stale; run `cargo run -p platlot-schema -- generate`",
            path.display()
        );
    }
}

#[test]
fn validator_accepts_a_valid_parcel() {
    let registry = Registry::load(&schemas_root()).unwrap();
    let validators = Validators::new(&registry).unwrap();
    assert_eq!(
        validators.validate("parcel", &valid_parcel()).unwrap(),
        vec![]
    );
}

#[test]
fn validator_rejects_bad_values_and_unknown_fields() {
    let registry = Registry::load(&schemas_root()).unwrap();
    let validators = Validators::new(&registry).unwrap();
    let cases = [
        (
            "cadastre_number",
            json!("3221289000-04-006-0007"),
            "/cadastre_number",
        ),
        ("area_ha", json!(0), "/area_ha"),
        ("currency", json!("GBP"), "/currency"),
        ("admin_unit_id", json!("not-a-uuid"), "/admin_unit_id"),
        ("owner_name", json!(""), "/owner_name"),
        ("injected", json!(1), ""),
    ];
    for (field, value, path) in cases {
        let mut row = valid_parcel();
        row[field] = value;
        let violations = validators.validate("parcel", &row).unwrap();
        assert!(
            violations.iter().any(|v| v.path == path),
            "{field}: expected a violation at {path:?}, got {violations:?}"
        );
    }
}

/// Writes a one-entity schema set into a temp dir and tries to load it.
fn load_with(entity: Value) -> anyhow::Result<Registry> {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("platlot-schema-test-{}-{n}", std::process::id()));
    let refs = dir.join("refs");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&refs).unwrap();
    fs::write(refs.join("thing.schema.json"), entity.to_string()).unwrap();
    let result = Registry::load(&dir);
    fs::remove_dir_all(&dir).unwrap();
    result
}

fn thing(properties: Value) -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["id"],
        "x-entity": {
            "name": "thing", "table": "ref_thing", "kind": "reference", "display": "id",
            "sync": { "direction": "pull", "scope": "global", "conflict": "server_wins" }
        },
        "properties": properties
    })
}

#[test]
fn registry_rejects_unknown_reference_targets() {
    let err = load_with(thing(json!({
        "id": { "type": "string" },
        "other_id": { "type": "string", "x-ref": "missing" }
    })))
    .unwrap_err();
    assert!(
        format!("{err:#}").contains("unknown entity missing"),
        "{err:#}"
    );
}

#[test]
fn registry_rejects_reference_data_that_syncs_both_ways() {
    let mut schema = thing(json!({ "id": { "type": "string" } }));
    schema["x-entity"]["sync"]["direction"] = json!("both");
    let err = load_with(schema).unwrap_err();
    assert!(
        format!("{err:#}").contains("cannot sync both ways"),
        "{err:#}"
    );
}

#[test]
fn registry_requires_closed_schemas() {
    let mut schema = thing(json!({ "id": { "type": "string" } }));
    schema
        .as_object_mut()
        .unwrap()
        .remove("additionalProperties");
    let err = load_with(schema).unwrap_err();
    assert!(
        format!("{err:#}").contains("additionalProperties"),
        "{err:#}"
    );
}

#[test]
fn ddl_adds_new_optional_columns_to_existing_tables() {
    let registry = Registry::load(&schemas_root()).unwrap();
    let sql = platlot_schema::sql::ddl(&registry, platlot_schema::sql::Target::Client);
    // Nullable and defaulted columns can be added to a table that already has rows...
    assert!(
        sql.contains(
            "ALTER TABLE \"parcel\" ADD COLUMN IF NOT EXISTS \"purpose_change_note\" text;"
        )
    );
    assert!(sql.contains("ALTER TABLE \"parcel\" ADD COLUMN IF NOT EXISTS \"photos\" jsonb NOT NULL DEFAULT '[]'::jsonb;"));
    // ...required ones without a default cannot, and the primary key never is.
    assert!(!sql.contains("ADD COLUMN IF NOT EXISTS \"owner_name\""));
    assert!(!sql.contains("ADD COLUMN IF NOT EXISTS \"id\""));
}

#[test]
fn ddl_moves_replaced_columns_once() {
    let registry = Registry::load(&schemas_root()).unwrap();
    let sql = platlot_schema::sql::ddl(&registry, platlot_schema::sql::Target::Client);
    // owner_phone (one number) became owner_phones (a list): old values are wrapped and the column dropped.
    let add = sql
        .find("ADD COLUMN IF NOT EXISTS \"owner_phones\" jsonb NOT NULL DEFAULT '[]'::jsonb;")
        .unwrap();
    let mv = sql.find("UPDATE \"parcel\" SET \"owner_phones\" = jsonb_build_array(\"owner_phone\") WHERE \"owner_phone\" IS NOT NULL;").unwrap();
    assert!(
        add < mv,
        "the new column must exist before values move into it"
    );
    assert!(sql.contains("column_name = 'owner_phone'"));
    assert!(sql.contains("ALTER TABLE \"parcel\" DROP COLUMN \"owner_phone\";"));
}

#[test]
fn a_replaced_column_cannot_still_be_a_property() {
    let err = load_with(thing(json!({
        "id": { "type": "string" },
        "phone": { "type": ["string", "null"] },
        "phones": { "type": "array", "items": { "type": "string" }, "default": [], "x-replaces": "phone" }
    })))
    .unwrap_err();
    assert!(format!("{err:#}").contains("still a property"), "{err:#}");
}

//! Access and sync against a real PostgreSQL. Each test creates its own
//! database. Set TEST_DATABASE_URL to a server's maintenance database, e.g.
//!   docker run -d --name platlot-test-pg -e POSTGRES_PASSWORD=test \
//!     -p 127.0.0.1:55432:5432 postgres:19-alpine
//!   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/postgres cargo test -p platlot-server
//! Without it the tests are skipped. Photo tests also need an S3 service:
//!   docker run -d --name platlot-test-s3 -e RUSTFS_ACCESS_KEY=platlot \
//!     -e RUSTFS_SECRET_KEY=platlot-secret -p 127.0.0.1:59000:9000 rustfs/rustfs:1.0.7
//!   TEST_S3_ENDPOINT=http://127.0.0.1:59000 (keys as above, or TEST_S3_ACCESS_KEY / TEST_S3_SECRET_KEY)

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use http_body_util::BodyExt;
use platlot_server::storage::{Storage, StorageConfig};
use platlot_server::{AppState, migrate, router};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

const ADMIN_PASSWORD: &str = "admin-secret";

struct Server {
    app: Router,
    db: PgPool,
}

async fn server() -> Option<Server> {
    let Ok(base) = std::env::var("TEST_DATABASE_URL") else {
        eprintln!("TEST_DATABASE_URL is not set: skipping");
        return None;
    };
    let admin = PgPool::connect(&base)
        .await
        .expect("connecting to TEST_DATABASE_URL");
    let name = format!("platlot_test_{}", Uuid::now_v7().simple());
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!("CREATE DATABASE {name}")))
        .execute(&admin)
        .await
        .unwrap();
    let url = match base.rsplit_once('/') {
        Some((prefix, _)) => format!("{prefix}/{name}"),
        None => panic!("TEST_DATABASE_URL must end with /<database>"),
    };
    let db = PgPool::connect(&url).await.unwrap();
    migrate(&db).await.unwrap();
    let mut state = AppState::new(db.clone(), Some(ADMIN_PASSWORD.into())).unwrap();
    if let Ok(endpoint) = std::env::var("TEST_S3_ENDPOINT") {
        let cfg = StorageConfig {
            endpoint,
            bucket: "platlot-test".into(),
            access_key: std::env::var("TEST_S3_ACCESS_KEY").unwrap_or_else(|_| "platlot".into()),
            secret_key: std::env::var("TEST_S3_SECRET_KEY")
                .unwrap_or_else(|_| "platlot-secret".into()),
            region: "us-east-1".into(),
        };
        state = state.with_storage(
            Storage::connect(&cfg)
                .await
                .expect("connecting to TEST_S3_ENDPOINT"),
        );
    }
    let app = router(state);
    Some(Server { app, db })
}

impl Server {
    async fn call(
        &self,
        method: Method,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut req = Request::builder().method(method).uri(uri);
        if let Some(t) = token {
            req = req.header("authorization", format!("Bearer {t}"));
        }
        let req = match body {
            Some(b) => req
                .header("content-type", "application/json")
                .body(Body::from(b.to_string())),
            None => req.body(Body::empty()),
        }
        .unwrap();
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (
            status,
            if bytes.is_empty() {
                Value::Null
            } else {
                serde_json::from_slice(&bytes).unwrap()
            },
        )
    }

    /// Creates a workspace; returns (workspace id, admin token).
    async fn workspace(&self, name: &str) -> (String, String) {
        let ws = Uuid::now_v7().to_string();
        let (status, body) = self
            .call(
                Method::POST,
                "/api/workspaces",
                None,
                Some(json!({ "admin_password": ADMIN_PASSWORD, "workspace_id": ws, "workspace_name": name, "device_name": "office" })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        (ws, body["token"].as_str().unwrap().to_owned())
    }

    /// A member token for the admin's workspace, through an invite.
    async fn member(&self, admin: &str, name: &str) -> String {
        let (_, invite) = self
            .call(Method::POST, "/api/invites", Some(admin), None)
            .await;
        let (status, body) = self
            .call(
                Method::POST,
                "/api/join",
                None,
                Some(json!({ "code": invite["code"], "device_name": name })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["token"].as_str().unwrap().to_owned()
    }

    async fn raw(
        &self,
        method: Method,
        uri: &str,
        token: &str,
        mime: &str,
        body: Vec<u8>,
    ) -> (StatusCode, Vec<u8>) {
        let req = Request::builder()
            .method(method)
            .uri(uri)
            .header("authorization", format!("Bearer {token}"))
            .header("content-type", mime)
            .body(Body::from(body))
            .unwrap();
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        (
            status,
            res.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
    }

    async fn push(&self, token: &str, changes: Value) -> Vec<Value> {
        let (status, body) = self
            .call(
                Method::POST,
                "/sync/push",
                Some(token),
                Some(json!({ "changes": changes })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["results"].as_array().unwrap().clone()
    }

    async fn pull(&self, token: &str, since: i64) -> Value {
        let (status, body) = self
            .call(
                Method::GET,
                &format!("/sync/pull?since={since}"),
                Some(token),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    }

    async fn first(&self, sql: &str) -> String {
        sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_owned()))
            .fetch_one(&self.db)
            .await
            .unwrap()
    }

    /// A complete, valid parcel using seeded reference data.
    async fn parcel(&self, cadastre: &str) -> Value {
        json!({
            "id": Uuid::now_v7().to_string(),
            "admin_unit_id": self.first("SELECT id::text FROM ref_admin_unit ORDER BY id LIMIT 1").await,
            "cadastre_number": cadastre,
            "area_ha": 1.5,
            "ownership_form_id": self.first("SELECT id FROM ref_ownership_form ORDER BY id LIMIT 1").await,
            "land_category_id": self.first("SELECT id FROM ref_land_category ORDER BY id LIMIT 1").await,
            "purpose_id": self.first("SELECT id FROM ref_land_purpose WHERE parent_id IS NOT NULL ORDER BY id LIMIT 1").await,
            "owner_name": "Петренко П. П.",
            "currency": "USD",
            "price_total": 9000,
        })
    }
}

fn hlc(ms: u64, node: &str) -> String {
    format!("{ms:013}:0000:{node}")
}

fn upsert(row: &Value, patch: Value, hlc: &str) -> Value {
    json!({ "mutation_id": Uuid::now_v7(), "entity": "parcel", "row_id": row["id"], "op": "upsert", "patch": patch, "hlc": hlc })
}

#[tokio::test]
async fn devices_get_access_only_through_the_admin_password_and_invites() {
    let Some(s) = server().await else { return };
    let ws = Uuid::now_v7();
    let create = |pw: &str| json!({ "admin_password": pw, "workspace_id": ws, "workspace_name": "Команда", "device_name": "office" });

    let (status, _) = s
        .call(Method::POST, "/api/workspaces", None, Some(create("wrong")))
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, admin) = s
        .call(
            Method::POST,
            "/api/workspaces",
            None,
            Some(create(ADMIN_PASSWORD)),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let admin_token = admin["token"].as_str().unwrap();
    let (status, _) = s
        .call(
            Method::POST,
            "/api/workspaces",
            None,
            Some(create(ADMIN_PASSWORD)),
        )
        .await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "the same workspace cannot be created twice"
    );

    let (status, me) = s
        .call(Method::GET, "/api/me", Some(admin_token), None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me["workspace"]["name"], "Команда");
    assert_eq!(me["device"]["admin"], true);

    // An invite works once, typed in any case and without dashes.
    let (_, invite) = s
        .call(Method::POST, "/api/invites", Some(admin_token), None)
        .await;
    let typed = invite["code"]
        .as_str()
        .unwrap()
        .to_lowercase()
        .replace('-', " ");
    let (status, member) = s
        .call(
            Method::POST,
            "/api/join",
            None,
            Some(json!({ "code": typed, "device_name": "phone" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(member["workspace"]["id"], ws.to_string());
    let (status, _) = s
        .call(
            Method::POST,
            "/api/join",
            None,
            Some(json!({ "code": typed, "device_name": "again" })),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let member_token = member["token"].as_str().unwrap();
    let (status, _) = s
        .call(Method::POST, "/api/invites", Some(member_token), None)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "only the admin invites");

    let (_, devices) = s
        .call(Method::GET, "/api/devices", Some(admin_token), None)
        .await;
    assert_eq!(devices.as_array().unwrap().len(), 2);
    let uri = format!(
        "/api/devices/{}/revoke",
        member["device_id"].as_str().unwrap()
    );
    let (status, _) = s.call(Method::POST, &uri, Some(admin_token), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = s
        .call(Method::GET, "/api/me", Some(member_token), None)
        .await;
    assert_eq!(
        status,
        StatusCode::UNAUTHORIZED,
        "a revoked device is locked out"
    );
    let (status, _) = s
        .call(Method::GET, "/api/me", Some("not-a-token"), None)
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn changes_merge_per_field_and_reach_the_other_devices() {
    let Some(s) = server().await else { return };
    let (_, a) = s.workspace("Команда").await;
    let b = s.member(&a, "phone").await;
    let row = s.parcel("3222783202:04:016:0006").await;

    // A creates the parcel; B pulls it whole, with its creation time.
    let mut create = upsert(&row, row.clone(), &hlc(1_000, "a"));
    create["created_at"] = json!("2026-01-02T03:04:05Z");
    assert_eq!(
        s.push(&a, json!([create.clone()])).await[0]["status"],
        "applied"
    );
    let pulled = s.pull(&b, 0).await;
    let changes = pulled["changes"].as_array().unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0]["patch"]["owner_name"], "Петренко П. П.");
    assert_eq!(
        changes[0]["patch"]["owner_phones"],
        json!([]),
        "defaults are filled in"
    );
    assert!(
        changes[0]["patch"]["created_at"]
            .as_str()
            .unwrap()
            .starts_with("2026-01-02T03:04:05")
    );
    let cursor = pulled["last_seq"].as_i64().unwrap();

    // Resending is harmless.
    assert_eq!(s.push(&a, json!([create])).await[0]["status"], "duplicate");

    // Offline edits: A changes the price later than B, B also changes the owner.
    let results = s
        .push(
            &b,
            json!([upsert(
                &row,
                json!({ "price_total": 8000, "owner_name": "Іваненко І. І." }),
                &hlc(2_000, "b")
            )]),
        )
        .await;
    assert_eq!(results[0]["status"], "applied");
    s.push(
        &a,
        json!([upsert(
            &row,
            json!({ "price_total": 9500 }),
            &hlc(3_000, "a")
        )]),
    )
    .await;
    // An older price arriving late loses to the newer one.
    s.push(
        &b,
        json!([upsert(
            &row,
            json!({ "price_total": 7000 }),
            &hlc(2_500, "b")
        )]),
    )
    .await;

    let (price, owner): (f64, String) =
        sqlx::query_as("SELECT price_total::float8, owner_name FROM parcel WHERE id = $1::uuid")
            .bind(row["id"].as_str().unwrap())
            .fetch_one(&s.db)
            .await
            .unwrap();
    assert_eq!((price, owner.as_str()), (9500.0, "Іваненко І. І."));

    let later = s.pull(&a, cursor).await;
    let patches: Vec<&Value> = later["changes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| &c["patch"])
        .collect();
    assert_eq!(
        patches,
        [
            &json!({ "price_total": 8000, "owner_name": "Іваненко І. І." }),
            &json!({ "price_total": 9500 })
        ]
    );

    // Deleting; a later single-field edit does not bring the row back, a full save does.
    let delete = json!({ "mutation_id": Uuid::now_v7(), "entity": "parcel", "row_id": row["id"], "op": "delete", "hlc": hlc(4_000, "a") });
    s.push(&a, json!([delete])).await;
    s.push(
        &b,
        json!([upsert(
            &row,
            json!({ "description": "edited offline" }),
            &hlc(5_000, "b")
        )]),
    )
    .await;
    let deleted = || async {
        sqlx::query_scalar::<_, bool>(
            "SELECT deleted_at IS NOT NULL FROM parcel WHERE id = $1::uuid",
        )
        .bind(row["id"].as_str().unwrap())
        .fetch_one(&s.db)
        .await
        .unwrap()
    };
    assert!(deleted().await);
    s.push(&b, json!([upsert(&row, row.clone(), &hlc(6_000, "b"))]))
        .await;
    assert!(!deleted().await);
    let ops: Vec<Value> = s.pull(&a, cursor).await["changes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| json!([c["op"], c["patch"].get("_deleted")]))
        .collect();
    assert!(ops.contains(&json!(["delete", true])));
    assert!(ops.contains(&json!(["upsert", false])));
}

#[tokio::test]
async fn invalid_changes_are_rejected_one_by_one() {
    let Some(s) = server().await else { return };
    let (_, a) = s.workspace("Команда").await;
    let good = s.parcel("3221289000:04:006:0008").await;
    let mut missing = s.parcel("3221289000:04:006:0009").await;
    missing.as_object_mut().unwrap().remove("owner_name");
    let mut bad_ref = s.parcel("3221289000:04:006:0010").await;
    bad_ref["admin_unit_id"] = json!(Uuid::now_v7());

    let results = s
        .push(
            &a,
            json!([
                upsert(&good, good.clone(), &hlc(1_000, "a")),
                upsert(&missing, missing.clone(), &hlc(1_002, "a")),
                upsert(&bad_ref, bad_ref.clone(), &hlc(1_003, "a")),
                upsert(&good, json!({ "secret_column": 1 }), &hlc(1_004, "a")),
                { "mutation_id": Uuid::now_v7(), "entity": "admin_unit", "row_id": "x", "op": "upsert", "patch": {}, "hlc": hlc(1_005, "a") },
            ]),
        )
        .await;
    let status: Vec<&str> = results
        .iter()
        .map(|r| r["status"].as_str().unwrap())
        .collect();
    assert_eq!(
        status,
        ["applied", "rejected", "rejected", "rejected", "rejected"]
    );
    assert!(
        results[1]["reason"]
            .as_str()
            .unwrap()
            .contains("owner_name"),
        "{}",
        results[1]
    );
    assert!(
        results[2]["reason"]
            .as_str()
            .unwrap()
            .contains("admin_unit"),
        "{}",
        results[2]
    );
    assert!(
        results[3]["reason"]
            .as_str()
            .unwrap()
            .contains("secret_column")
    );
    assert!(
        results[4]["reason"]
            .as_str()
            .unwrap()
            .contains("cannot be changed")
    );
    // A rejected change can be sent again (e.g. after fixing it on the server).
    assert_eq!(
        s.push(
            &a,
            json!([upsert(&missing, missing.clone(), &hlc(1_002, "a"))])
        )
        .await[0]["status"],
        "rejected"
    );
}

#[tokio::test]
async fn workspaces_do_not_see_or_touch_each_other() {
    let Some(s) = server().await else { return };
    let (_, a) = s.workspace("Перша").await;
    let (_, other) = s.workspace("Друга").await;
    let row = s.parcel("3222783202:04:010:0017").await;
    s.push(&a, json!([upsert(&row, row.clone(), &hlc(1_000, "a"))]))
        .await;

    let results = s
        .push(
            &other,
            json!([upsert(&row, json!({ "price_total": 1 }), &hlc(2_000, "x"))]),
        )
        .await;
    assert_eq!(results[0]["status"], "rejected");
    assert_eq!(s.pull(&other, 0).await["changes"], json!([]));
    assert_eq!(s.pull(&a, 0).await["changes"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn the_same_parcel_from_two_devices_becomes_one() {
    let Some(s) = server().await else { return };
    let (_, a) = s.workspace("Команда").await;
    let b = s.member(&a, "laptop").await;
    // Both devices imported the same parcel: same cadastre number, other ids.
    let on_a = s.parcel("3222783202:04:016:0006").await;
    let mut on_b = s.parcel("3222783202:04:016:0006").await;
    on_b["price_total"] = json!(12000);
    s.push(&a, json!([upsert(&on_a, on_a.clone(), &hlc(1_000, "a"))]))
        .await;

    // B's copy (newer) merges into A's row; B's later edit of its own id follows.
    let results = s
        .push(
            &b,
            json!([
                upsert(&on_b, on_b.clone(), &hlc(2_000, "b")),
                upsert(
                    &on_b,
                    json!({ "description": "з ноутбука" }),
                    &hlc(2_001, "b")
                ),
            ]),
        )
        .await;
    for r in &results {
        assert_eq!(r["status"], "applied", "{r}");
        assert_eq!(r["row_id"], on_a["id"], "B is told to use A's id");
    }
    let rows: Vec<(String, f64, Option<String>)> = sqlx::query_as(
        "SELECT id::text, price_total::float8, description FROM parcel WHERE deleted_at IS NULL",
    )
    .fetch_all(&s.db)
    .await
    .unwrap();
    assert_eq!(
        rows,
        [(
            on_a["id"].as_str().unwrap().to_owned(),
            12000.0,
            Some("з ноутбука".to_owned())
        )]
    );
    // A pulls B's values under its own id.
    let changes = s.pull(&a, 0).await["changes"].as_array().unwrap().clone();
    assert!(changes.iter().all(|c| c["row_id"] == on_a["id"]));
}

#[tokio::test]
async fn photos_upload_once_and_reach_only_their_workspace() {
    let Some(s) = server().await else { return };
    if std::env::var("TEST_S3_ENDPOINT").is_err() {
        eprintln!("TEST_S3_ENDPOINT is not set: skipping");
        return;
    }
    use sha2::{Digest, Sha256};
    let (_, a) = s.workspace("Команда").await;
    let b = s.member(&a, "phone").await;
    let (_, other) = s.workspace("Чужа").await;
    let photo: Vec<u8> = (0..50_000u32).map(|i| (i * 7 % 251) as u8).collect();
    let thumb = b"tiny-jpeg".to_vec();
    let sha: String = Sha256::digest(&photo)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();

    let (_, missing) = s
        .call(
            Method::POST,
            "/blobs/missing",
            Some(&a),
            Some(json!({ "sha256": [sha] })),
        )
        .await;
    assert_eq!(missing, json!({ "originals": [sha], "thumbs": [sha] }));

    let uri = format!("/blobs/{sha}");
    let (status, _) = s
        .raw(
            Method::PUT,
            &uri,
            &a,
            "image/jpeg",
            b"not the photo".to_vec(),
        )
        .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "content must match its name"
    );
    let (status, _) = s
        .raw(Method::PUT, &uri, &a, "application/pdf", photo.clone())
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "only accepted image types");
    let (status, _) = s
        .raw(Method::PUT, &uri, &a, "image/jpeg", photo.clone())
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = s
        .raw(
            Method::PUT,
            &format!("{uri}?kind=thumb"),
            &a,
            "image/jpeg",
            thumb.clone(),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, missing) = s
        .call(
            Method::POST,
            "/blobs/missing",
            Some(&b),
            Some(json!({ "sha256": [sha] })),
        )
        .await;
    assert_eq!(
        missing,
        json!({ "originals": [], "thumbs": [] }),
        "another device need not upload it again"
    );

    // Not referenced by any row yet: nobody can read it.
    let (status, _) = s.raw(Method::GET, &uri, &b, "", vec![]).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let mut row = s.parcel("3222783202:04:016:0004").await;
    row["photos"] = json!([{ "sha256": sha, "mime": "image/jpeg", "caption": null }]);
    s.push(&a, json!([upsert(&row, row.clone(), &hlc(1_000, "a"))]))
        .await;

    let (status, bytes) = s.raw(Method::GET, &uri, &b, "", vec![]).await;
    assert_eq!((status, bytes == photo), (StatusCode::OK, true));
    let (status, bytes) = s
        .raw(Method::GET, &format!("{uri}?kind=thumb"), &b, "", vec![])
        .await;
    assert_eq!((status, bytes), (StatusCode::OK, thumb));
    let (status, _) = s.raw(Method::GET, &uri, &other, "", vec![]).await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "other workspaces cannot read it"
    );
}

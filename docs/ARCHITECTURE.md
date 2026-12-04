# Platlot architecture

Platlot is a registry of land parcels: an offline-first app for macOS, Windows,
Linux, Android and iPhone, with an optional self-hosted server. Personal use
needs no server. Team use syncs through a server that runs on one machine.

Only two languages: **Rust** (server, schema tooling, Tauri shell) and
**TypeScript** (UI).

## Principles

1. **Schemas are the single source of truth.** Tables, validation, sync rules,
   forms, grid columns and labels all come from `schemas/`. Code reads the
   generated manifest instead of hard-coding entities.
2. **Offline first.** Every device has its own PostgreSQL (PGlite). Edits are
   saved locally first and sent to the server when it can be reached.
3. **One SQL dialect.** The server runs PostgreSQL and clients run PGlite
   (PostgreSQL compiled to WebAssembly), so the generated SQL is the same on both.
4. **Single machine.** `deploy/docker-compose.yml` runs PostgreSQL, RustFS and
   the server on a laptop or a VPS.

## Components

| Part | Technology | Role |
|---|---|---|
| `schemas/` | JSON Schema 2020-12 + `x-*`, JSON Forms UI schema, i18n JSON | Source of truth |
| `crates/schema` | Rust | Generates SQL, seeds, manifest and TS types; validates rows |
| `crates/server` | Rust, Axum, SQLx | Sync API, reference-data admin, pre-signed file URLs, serves the PWA |
| `apps/client` (next) | React, TypeScript, Tailwind, shadcn/ui, SVAR, JSON Forms, PGlite | UI and local database |
| `apps/client/src-tauri` (next) | Tauri 2 | Desktop and Android shell: files, backups, native dialogs |
| PostgreSQL 19 | Docker | Server database and change log |
| RustFS | Docker, S3 API | Photos, scans, generated PDFs |

Delivery: Tauri builds `.dmg`, `.msi`/`.exe`, `.AppImage`/`.deb` and `.apk` on
GitHub Actions. The iPhone gets the same React app as an installable PWA,
because a native iOS build needs a paid Apple Developer account.

## Schemas

```
schemas/
  entities/*.schema.json   user data (parcel)
  refs/*.schema.json       reference data (admin_unit, ownership_form, land_category, land_purpose)
  seed/<entity>.json       initial reference rows, validated against the schema
  ui/<entity>.form.json    JSON Forms UI schema (layout, groups, rules, widgets)
  ui/<entity>.grid.json    SVAR DataGrid columns, filters, totals
  i18n/<lang>.json         labels by key (uk, en)
```

### `x-entity` (per schema)

| Key | Values | Meaning |
|---|---|---|
| `name`, `table` | identifiers | Entity name and SQL table |
| `kind` | `reference`, `data` | Reference data is server-managed |
| `sync.direction` | `pull`, `both`, `none` | Server → client only, two-way, or device-only |
| `sync.scope` | `global`, `workspace` | Visible to everyone, or per workspace (adds `workspace_id`) |
| `sync.conflict` | `field_lww`, `server_wins` | Merge rule on the server |
| `softDelete` | bool | Rows get `deleted_at` instead of being removed |
| `display`, `order`, `tree` | field names | Label field, default sort, self-reference for hierarchies |

### Property extensions

| Key | Effect |
|---|---|
| `x-ref: "<entity>"` | Foreign key (deferred, so sync batches can arrive in any order) |
| `x-index: true \| "unique"` | Index; unique ones ignore soft-deleted rows and are per workspace |
| `x-i18n: true` | Translated text stored as `jsonb` `{"uk": …, "en": …}` |
| `x-sql`, `x-scale` | SQL type override (e.g. `numeric(12,4)`) and decimal places for the UI |
| `x-sensitive: true` | Personal data: can be hidden in exports and PDFs, kept out of logs |
| `x-blob` | Item is a file reference (content hash) stored in RustFS |
| `x-encoding: "bytes"` | Sent as a CBOR byte string (hashes) |

Rules enforced by the generator: every schema is closed
(`"additionalProperties": false`), has an `id`, references point to existing
entities with the same id type, reference data never syncs both ways, and
there are no reference cycles.

### Generated files (`generated/`, committed)

```
cargo run -p platlot-schema -- generate   # rewrite generated/
cargo run -p platlot-schema -- check      # CI: fail if generated/ is stale
```

| File | Used by |
|---|---|
| `manifest.json` | Server and client at run time: entities, fields, sync rules, the JSON Schemas |
| `sql/server.sql` | Server start-up (PostgreSQL) |
| `sql/client.sql` | Client first start and upgrades (PGlite) |
| `sql/seed.sql` | Reference data for offline first start and personal mode |
| `ts/entities.ts` | Client types |

Each generated table gets system columns: `workspace_id` (workspace scope),
`created_at`, `updated_at`, `deleted_at` (soft delete), `_rev` (last change
sequence) and `_hlc` (per-field clocks for `field_lww`).

Today the DDL is "create if missing". Schema changes that alter existing
tables need generated migrations; that is a later step.

## Sync

The engine is generic. It reads the manifest to decide what to send, where,
and how to merge.

**On the device**

1. A save writes the row to PGlite and, in the same transaction, a field-level
   patch to `sync_outbox`, with a `mutation_id` (UUIDv7) and a hybrid logical
   clock (HLC) value.
2. When the server is reachable, the outbox is sent in batches. Tauri sends
   in the background while the app runs. The PWA uses Background Sync where the
   browser has it; on iPhone the queue is sent when the app is opened. The UI
   shows how many changes are waiting.
3. Pulling: `GET /sync/pull?stream=<workspace|global>&since=<seq>` returns
   changes after the last cursor (`sync_cursor`); they are applied locally
   without going back into the outbox.

**On the server**

1. `POST /sync/push` takes a batch. A `mutation_id` already in `sync_change` is
   acknowledged and skipped, so resending is always safe.
2. For each change: check the workspace permission, merge (`field_lww`: per
   field, the higher HLC wins; `server_wins`: the server's value stays),
   validate the **merged** row against the entity's JSON Schema, write the row
   and append to `sync_change` with a new `seq`.
3. Rejected or overridden changes come back in the response. The client moves
   them to `sync_conflict` for the user to resolve.
4. A WebSocket or SSE message tells online clients that a new `seq` exists.

**Access.** Devices, not user accounts:
1. The first device creates the team workspace (Sync → Create) with the
   server's admin password (`PLATLOT_ADMIN_PASSWORD`). Its own workspace id
   becomes the team workspace, so its data stays where it is; it is the admin.
2. The admin makes single-use invite codes (valid 7 days). Another device
   joins with the server address and a code; its existing rows move into the
   team workspace and are sent there.
3. Every device has its own bearer token (stored on the server only as a
   SHA-256 hash). The admin can list devices and revoke one.

**Endpoints:** `POST /api/workspaces`, `POST /api/join`, `GET /api/me`,
`POST /api/invites`, `GET /api/devices`, `POST /api/devices/{id}/revoke`,
`POST /sync/push`, `GET /sync/pull?since=<seq>`. CORS allows any origin
(tokens, not cookies).

**Merge details.** Each pushed change runs in its own transaction under a
per-workspace advisory lock, so `seq` values commit in order and a pull never
skips one. `sync_change.patch` records what a change did: the fields that won
(a new row: all fields plus `created_at`), `"_deleted": true` for a deletion,
`"_deleted": false` when a full save after the deletion brought the row back
(a single edited field does not), or `{}` when nothing won. Constraint
violations (a duplicate cadastre number, a missing reference) reject only that
change. On the device, pulled changes are applied per field by the same
rule, each inside a savepoint; one that cannot be applied goes to
`sync_conflict` and the rest continue. The client syncs on start, about 1.5 s
after local edits, every 30 s, and when it comes back online or into view.

Not yet: photos (next step), reference-data pull from the server, a push
notification channel (clients poll), CBOR.

**Personal mode:** the same local database with sync off. A personal workspace
can later be attached to a server, and its outbox is then sent.

**Wire format:** CBOR (RFC 8949, deterministic encoding) for sync batches and
backup files; JSON is accepted and returned too (`Content-Type` /
`Accept`), which helps debugging. The data model stays JSON-compatible so the
same JSON Schema validates both; only `x-encoding: "bytes"` fields are byte
strings. Libraries: `ciborium` (Rust), `cbor-x` (TypeScript).

## Reference data

- Server-authoritative (`sync.direction = "pull"`). Clients store it read-only.
- Admins edit it in screens generated from the same schemas (SVAR grid and
  JSON Forms editor). Every change is a normal `sync_change`, so clients get
  only the differences.
- Translations are per field (`x-i18n`). The UI falls back to Ukrainian when a
  language is missing.
- Seeds in `schemas/seed/` come from the HTML prototype
  (`tools/import-prototype-refs.mjs`); English names of places are
  transliterated automatically and should be reviewed. The official КАТОТТГ
  codifier (`admin_unit.code`) and the full КВЦПЗ classifier will replace them.

## Files (RustFS)

1. A photo is stored on the device under its SHA-256 and recorded in
   `blob_local`; the parcel keeps only `{sha256, mime, caption}`.
2. After the data, the device asks `POST /blobs/missing` which of the photos
   its rows refer to the server lacks, and uploads them (`PUT /blobs/{sha}`)
   with a small JPEG preview it makes itself (`?kind=thumb`). The server checks
   type, size and hash before storing; identical files are stored once,
   whichever device sends them.
3. Devices never see storage credentials: the server reads and writes RustFS
   itself, and `GET /blobs/{sha}` serves a file only to devices whose workspace
   has a row that refers to it.
4. Each device chooses which photos it keeps (Sync window → Photos):
   - **All photos** (default): downloaded in the background after the data;
     available offline.
   - **Previews, photos on demand**: previews of all photos; a full photo is
     downloaded when opened (or printed, exported) and then kept.
   - **From the server only**: nothing is kept; photos are shown from the
     server while online.

   Photos taken on the device are always kept and uploaded, in every mode.
5. Photo transfer runs within a time budget per sync, so data changes are not
   held up; refused files are reported in the Sync window. Without
   `S3_ENDPOINT` the server does not store photos and devices keep their own.

## Local data safety

- PGlite in a browser or Tauri webview keeps data in IndexedDB (OPFS is not
  supported by Safari). The whole database is loaded into memory at start, so
  files never go into the database.
- Tauri writes regular backups with `dumpDataDir()` to the user's disk.
- The iPhone PWA must be installed to the home screen and asks for persistent
  storage (`navigator.storage.persist()`); otherwise Safari may clear it.
- Owner names and phone numbers are personal data (`x-sensitive`): backups are
  encrypted and these fields can be hidden in exports.

## Deployment

```
cp deploy/.env.example deploy/.env      # set passwords
docker compose -f deploy/docker-compose.yml up -d --build
```

The server applies `generated/sql/server.sql` and `seed.sql` on start (both
are idempotent). RustFS's console listens on 127.0.0.1:9001 only. HTTPS on a
VPS will be handled by the server itself (rustls + ACME).

## Considered and set aside

- **Electric sync for PGlite:** read-only and alpha, and its server is a
  separate Elixir service. Our own sync covers writes and conflicts.
- **Hasura:** GraphQL and declarative permissions, but no offline sync, and
  clients query their local database anyway. It can be added later as an
  optional read-only API for integrations, with permissions generated from
  `schemas/`.
- **DuckDB as the main database:** built for analytics, slow at frequent small
  writes. It can still read the data for reports and exports.
- **Mob (Elixir on the phone):** no desktop target, and iOS needs a Mac.

# platlot

Registry of land parcels (Kyiv and Kyiv oblast to start): offline-first apps for
macOS, Windows, Linux, Android and iPhone, with optional sync to a self-hosted
server. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Layout

```
schemas/          JSON Schema + UI schema + i18n: the source of truth
generated/        SQL, manifest and TS types made from schemas/ (do not edit)
crates/schema     the generator and validator (Rust)
crates/server     Axum server (Rust)
deploy/           Docker Compose: PostgreSQL + RustFS + server
tools/            one-off import scripts
```

## Common commands

```sh
cargo run -p platlot-schema -- generate   # after editing schemas/
cargo test --workspace                    # includes a check that generated/ is current

cp deploy/.env.example deploy/.env        # set passwords first
docker compose -f deploy/docker-compose.yml up -d --build
curl localhost:8080/health
```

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

## Desktop app (Tauri)

```sh
cd apps/client
pnpm tauri dev                     # app window with hot reload
pnpm tauri build --bundles deb     # Linux package in target/release/bundle/
```

Linux needs `libwebkit2gtk-4.1-dev` (and `librsvg2-dev`, `libayatana-appindicator3-dev`
for AppImage). On NVIDIA GPUs, if the window stays blank, start it with
`WEBKIT_DISABLE_DMABUF_RENDERER=1`.

macOS and Windows installers are built on GitHub: **Actions → Desktop apps → Run
workflow** (or push a `v*` tag for a draft release). They are unsigned:

- macOS: ad-hoc signed; on first launch right-click the app → **Open**, or run
  `xattr -cr /Applications/Platlot.app`.
- Windows: SmartScreen warns about an unknown publisher → **More info → Run anyway**.

## CI

`.github/workflows/ci.yml` checks that `generated/` matches the schemas, runs the Rust
tests, and type-checks, tests and builds the web client on every push and pull request.

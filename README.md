<p align="center"><img src="assets/brand/logo.svg" width="166" height="166" alt="Plat Lot logo"></p>

## Plat Lot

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

## iPhone and other phones (web app)

The web app is published to GitHub Pages by `.github/workflows/pages.yml` on each
version tag, or by hand (Actions → Web app → Run workflow); one-time setup:
Settings → Pages → Source: **GitHub Actions**. Its address is
`https://<owner>.github.io/platlot/`.

On the iPhone open that address in Safari, then Share → **Add to Home Screen**. It then
opens full screen, starts without internet, and keeps its data (Safari may delete data
of sites that are only bookmarked after about 7 days without a visit). A new version is
offered with an **Update** button. Without the sync server, move data with
Export → JSON (with photos) and Import → JSON, e.g. via AirDrop.

## Sync server

To share one register between devices, run the server with Docker: see
[docs/SERVER.md](docs/SERVER.md).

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
for AppImage). The app sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` itself (blank windows on
NVIDIA/Wayland); set it to `0` to opt out. Webview errors and startup steps are written to
`~/.local/share/app.platlot.registry/logs/platlot.log` (Linux) and to stdout.

### Releases

Installers for Linux, macOS and Windows are built on GitHub from version tags; GitHub keeps
only the latest release (older releases are deleted, their tags stay):

```sh
node tools/release.mjs 0.2.0        # sets the version everywhere, commits, tags v0.2.0
git push origin HEAD v0.2.0         # builds all installers and replaces the release
```

The installers are unsigned:

- macOS: ad-hoc signed; on first launch right-click the app → **Open**, or run
  `xattr -cr /Applications/Platlot.app`.
- Windows: SmartScreen warns about an unknown publisher → **More info → Run anyway**.

## CI

`.github/workflows/ci.yml` checks that `generated/` matches the schemas, runs the Rust
tests, and type-checks, tests and builds the web client on every push and pull request.

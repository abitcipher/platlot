# Build context: repository root.
FROM rust:1-slim-trixie AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY generated generated
# Only the server is built here: drop the desktop app from the workspace.
RUN sed -i 's#, *"apps/client/src-tauri"##' Cargo.toml && grep -q '"crates/server"' Cargo.toml
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release -p platlot-server && cp target/release/platlot-server /platlot-server

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* && useradd --system --uid 10002 platlot
COPY --from=build /platlot-server /usr/local/bin/platlot-server
USER platlot
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s CMD curl -fsS http://localhost:8080/health || exit 1
ENTRYPOINT ["platlot-server"]

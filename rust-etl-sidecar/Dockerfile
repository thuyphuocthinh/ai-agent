FROM rust:1-bookworm AS builder
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr tesseract-ocr-vie \
    && rm -rf /var/lib/apt/lists/*

RUN rustup component add rustfmt clippy

RUN arch="$(uname -m)" \
    && if [ "$arch" = "aarch64" ]; then d_arch="arm64"; else d_arch="amd64"; fi \
    && mkdir -p /opt/duckdb \
    && curl -fsSL --retry 3 "https://install.duckdb.org/v2.0.1/duckdb-shared-libs-linux-${d_arch}.tar.gz" -o /tmp/duckdb.tgz \
    && tar -xzf /tmp/duckdb.tgz -C /opt/duckdb \
    && rm -f /tmp/duckdb.tgz

ENV DUCKDB_LIB_DIR=/opt/duckdb
ENV DUCKDB_INCLUDE_DIR=/opt/duckdb

COPY Cargo.toml Cargo.lock clippy.toml ./
COPY src ./src

RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/app/target \
    cargo fmt --check \
    && cargo clippy --all-targets -- -D warnings \
    && cargo build --release \
    && cp /app/target/release/rust-etl-sidecar /tmp/rust-etl-sidecar \
    && cp /opt/duckdb/libduckdb.so /tmp/libduckdb.so

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl poppler-utils tesseract-ocr tesseract-ocr-vie \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 1000 -s /bin/sh appuser

WORKDIR /app
COPY --from=builder /tmp/rust-etl-sidecar /usr/local/bin/rust-etl-sidecar
COPY --from=builder /tmp/libduckdb.so /usr/local/lib/libduckdb.so
RUN ldconfig

ENV ARTIFACTS_DIR=/tmp/artifacts
ENV RUST_ETL_PORT=3020
EXPOSE 3020

USER 1000:1000
CMD ["rust-etl-sidecar"]

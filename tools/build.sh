#!/usr/bin/env bash
# Rebuild the WASM package in web/pkg. Needs: rustup target add
# wasm32-unknown-unknown, and cargo install wasm-bindgen-cli --version 0.2.131
set -euo pipefail
cd "$(dirname "$0")/../engine"
RUSTFLAGS="-C target-feature=+simd128,+bulk-memory" \
  cargo build --release --quiet --target wasm32-unknown-unknown -p pd-engine
wasm-bindgen --target web --no-typescript --out-dir ../web/pkg \
  "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/pd_engine.wasm"
ls -l ../web/pkg

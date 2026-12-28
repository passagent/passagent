#!/bin/sh
# Builds engine.wasm so that everybody gets the same bytes, names it by its hash and puts it into registry/engine/.
#   tools/build-engine.sh           with the Rust toolchain of this machine (rustup installs the pinned one)
#   tools/build-engine.sh --docker  in the official image of the same toolchain
#   tools/build-engine.sh --check   builds and compares with the file in the registry, changes nothing
#   tools/build-engine.sh --cases   builds nothing but the test cases: engine/cases/sha.wasm and engine/cases/cases.json
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
rust=$(sed -n 's/^channel = "\(.*\)"/\1/p' "$root/engine/rust-toolchain.toml")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
target=wasm32-unknown-unknown

if [ "${1:-}" = --cases ]; then
  cp -r "$root/engine" "$work/src"
  cp "$work/src/rust-toolchain.toml" "$work/src/cases/sha/"
  export CARGO_TARGET_DIR="$work/target"
  (cd "$work/src/cases/sha" && RUSTFLAGS="--remap-path-prefix=$work/src=/src --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo" cargo build --release --locked --target $target)
  install -m 644 "$work/target/$target/release/"*.wasm "$root/engine/cases/sha.wasm"
  cd "$root/engine" && exec cargo run --release --locked --example cases
fi

if [ "${1:-}" = --docker ]; then
  docker run --rm -v "$root/engine:/src:ro" -v "$work:/out" "rust:$rust-slim" sh -c "
    set -e; rustup target add $target >/dev/null 2>&1; cp -r /src /build; cd /build
    export CARGO_TARGET_DIR=/target RUSTFLAGS='--remap-path-prefix=/build=/src --remap-path-prefix=/usr/local/cargo=/cargo'
    cargo build --release --locked --lib --target $target; cp /target/$target/release/sandbox_engine.wasm /out/engine.wasm; chmod 666 /out/engine.wasm"
else
  cargo_home=${CARGO_HOME:-$HOME/.cargo}
  cp -r "$root/engine" "$work/src"
  cd "$work/src"
  export CARGO_TARGET_DIR="$work/target" RUSTFLAGS="--remap-path-prefix=$work/src=/src --remap-path-prefix=$cargo_home=/cargo"
  cargo build --release --locked --lib --target $target
  cp "$CARGO_TARGET_DIR/$target/release/sandbox_engine.wasm" "$work/engine.wasm"
fi

id=$(sha256sum "$work/engine.wasm" | cut -c1-64)
size=$(wc -c < "$work/engine.wasm")
if [ "${1:-}" = --check ]; then
  test -f "$root/registry/engine/$id.wasm" || { echo "built $id, which is not in registry/engine" >&2; exit 1; }
  echo "$id matches"
  exit
fi
mkdir -p "$root/registry/engine"
rm -f "$root"/registry/engine/*.wasm
install -m 644 "$work/engine.wasm" "$root/registry/engine/$id.wasm"
echo "$id $size bytes"

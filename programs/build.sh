#!/bin/sh
# Builds the on-chain programs, one at a time: built together, cargo would switch off the entrypoint of escrow_core, because the replay verifier links it as a library.
# --arch v3: the clusters refuse new programs in older formats.
set -e
cd "$(dirname "$0")"
for p in ${@:-escrow_core verifier_state verifier_replay stub_verifier}; do
  cargo-build-sbf --arch v3 --manifest-path "$p/Cargo.toml" --sbf-out-dir target/deploy
done

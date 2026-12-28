#!/usr/bin/env bash
# The sketch solver gate's lane (docs/plans/2026-12-27-occt-kernel-module.md, step KS0): builds upstream's Rust sketch
# solver as a WebAssembly file, with and without upstream's kernel, and runs it beside PlaneGCS. scripts/test.sh --kernel
# runs it; it needs cargo and, once, the network: the first run downloads about 3 GB and compiles for about 12 minutes, a
# later one takes about 7. Nothing it builds is published.
# Exit 0 ok · 1 a check failed · 2 usage · 3 environment.
#
#   scripts/kernel/lane-sketch.sh [--build-only]
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
# shellcheck source=scripts/lib/errors.sh
. "$ROOT/scripts/lib/errors.sh"

BUILD_ONLY=no
while [ $# -gt 0 ]; do
  case "$1" in
    --build-only) BUILD_ONLY=yes; shift ;;
    -h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) usage_fail "usage: scripts/kernel/lane-sketch.sh [--build-only]" "unknown argument: $1" ;;
  esac
done
need_tool jq "brew install jq (≥ 1.7)"

CRATE=$ROOT/kernel/gate-sketch
PIN=$(jq -r '.pin' "$ROOT/docs/solidcraft-port-ledger.json")
# Moving the ledger's pin moves this crate's, or the gate would measure another solver than the one the port follows.
if ! grep -qF "rev = \"$PIN\"" "$CRATE/Cargo.toml" || ! grep -qF "?rev=$PIN#" "$CRATE/Cargo.lock"; then
  echo "kernel/gate-sketch is not at the ledger's pin $PIN: set rev in its Cargo.toml and run cargo update -p solidcraft-sketch there (docs/solidcraft-porting-guide.md §13.4)" >&2
  exit 1
fi
need_tool cargo "https://rustup.rs (rustup reads the version from kernel/gate-sketch/rust-toolchain.toml)"
need_tool node "brew install node (≥ 22)"

# The two builds have a target directory each, so that they can run side by side.
build() { # name, cargo arguments...
  local name=$1; shift
  (cd "$CRATE" && CARGO_TARGET_DIR=target/$name cargo build --quiet --release --locked --target wasm32-unknown-unknown "$@")
}
build plain & plain=$!
BUILT=yes
build solidcore --features solidcore || BUILT=no
wait "$plain" || BUILT=no
[ "$BUILT" = yes ] || { echo "kernel/gate-sketch does not build (cargo's message is above)" >&2; exit 1; }

# The module asks its host for the two things of clock/ and src/lib.rs, and for nothing else: no JavaScript glue.
cd "$ROOT"
for name in plain solidcore; do
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { brotliCompressSync, gzipSync } from "node:zlib";
    const [name, file] = process.argv.slice(1), bytes = readFileSync(file);
    const asks = WebAssembly.Module.imports(new WebAssembly.Module(bytes)).map((i) => `${i.module}.${i.name}`).sort();
    console.log(`${name}: ${bytes.length} bytes, ${gzipSync(bytes, { level: 9 }).length} with gzip, ${brotliCompressSync(bytes).length} with brotli; asks its host for ${asks.join(", ")}`);
    if (asks.some((a) => a !== "gate.now" && a !== "gate.stop_requested")) { console.error("the module asks its host for something else"); process.exit(1); }
  ' "$name" "$CRATE/target/$name/wasm32-unknown-unknown/release/nuocad_gate_sketch.wasm"
done
[ "$BUILD_ONLY" = no ] || exit 0

OUT=$(mktemp -d "${TMPDIR:-/tmp}/lane-sketch.XXXXXX")
trap 'rm -rf "$OUT"' EXIT
node --import tsx scripts/kernel/sketch/stopping.ts
node --import tsx scripts/kernel/sketch/freeform.ts --check
node --import tsx scripts/kernel/sketch/recordings.ts "$OUT" --jobs 4
node --import tsx scripts/kernel/sketch/summary.ts "$OUT" --check

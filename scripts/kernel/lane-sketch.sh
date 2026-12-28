#!/usr/bin/env bash
# The sketch solver's lane (docs/plans/2026-12-27-occt-kernel-module.md, steps KS0 and KS1): checks that the TypeScript of
# the kernel's requests is what kernel/api generates, builds upstream's Rust sketch solver behind them as a WebAssembly
# file, with and without upstream's kernel, asks it what the app would, and runs it beside PlaneGCS. scripts/test.sh
# --kernel runs it; it needs cargo and, once, the network: the first run downloads about 200 MB of upstream's source
# (solver-source.sh, which also applies NuoCAD's fixes to it) and compiles for about 12 minutes, a later one takes about 2. Nothing it builds is published.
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
    -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) usage_fail "usage: scripts/kernel/lane-sketch.sh [--build-only]" "unknown argument: $1" ;;
  esac
done
need_tool jq "brew install jq (≥ 1.7)"

CRATE=$ROOT/kernel/wasm-sketch
PIN=$(jq -r '.pin' "$ROOT/docs/solidcraft-port-ledger.json")
# Moving the ledger's pin moves the crate's, or this would build another solver than the one the port follows.
if ! grep -qF "rev = \"$PIN\"" "$ROOT/kernel/sketch/Cargo.toml"; then
  echo "the sketch solver is not at the ledger's pin $PIN: set rev in kernel/sketch/Cargo.toml (docs/solidcraft-porting-guide.md §13.4)" >&2
  exit 1
fi
need_tool cargo "https://rustup.rs (rustup reads the version from kernel/rust-toolchain.toml)"
need_tool node "brew install node (≥ 22)"

# The generated TypeScript, before anything long is built.
(cd "$ROOT/kernel" && cargo run --quiet --locked -p xtask -- types --check) || exit 1

# Upstream's source at that commit, with the fixes of kernel/sketch/patches.
"$HERE/solver-source.sh"

# NuoCAD's own crates: how they are written, and what clippy says of them. Upstream's are left as they are.
OWN="-p nuocad-kernel-sketch -p nuocad-kernel-wasm-sketch"
# shellcheck disable=SC2086 # one argument each
(cd "$CRATE" && cargo fmt $OWN -- --check) || { echo "run: cd kernel/wasm-sketch && cargo fmt $OWN" >&2; exit 1; }
# shellcheck disable=SC2086
(cd "$CRATE" && CARGO_BUILD_WARNINGS=allow cargo clippy --quiet --locked --no-deps --target wasm32-unknown-unknown $OWN -- -D warnings) || exit 1

# The two builds have a target directory each, so that they can run side by side.
build() { # name, cargo arguments...
  local name=$1; shift
  # The compiler's warnings are about upstream's crates: cargo shows them as the source is a folder here.
  (cd "$CRATE" && CARGO_BUILD_WARNINGS=allow CARGO_TARGET_DIR=target/$name cargo build --quiet --release --locked --target wasm32-unknown-unknown "$@")
}
build plain & plain=$!
BUILT=yes
build solidcore --features solidcore || BUILT=no
wait "$plain" || BUILT=no
[ "$BUILT" = yes ] || { echo "kernel/wasm-sketch does not build (cargo's message is above)" >&2; exit 1; }

# The file asks its host for the time (clock/), and for nothing else: no JavaScript glue.
cd "$ROOT"
for name in plain solidcore; do
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { brotliCompressSync, gzipSync } from "node:zlib";
    const [name, file] = process.argv.slice(1), bytes = readFileSync(file);
    const asks = WebAssembly.Module.imports(new WebAssembly.Module(bytes)).map((i) => `${i.module}.${i.name}`).sort();
    console.log(`${name}: ${bytes.length} bytes, ${gzipSync(bytes, { level: 9 }).length} with gzip, ${brotliCompressSync(bytes).length} with brotli; asks its host for ${asks.join(", ")}`);
    if (asks.some((a) => a !== "nuocad.now")) { console.error("the file asks its host for something else"); process.exit(1); }
  ' "$name" "$CRATE/target/$name/wasm32-unknown-unknown/release/nuocad_kernel_wasm_sketch.wasm"
done
[ "$BUILD_ONLY" = no ] || exit 0

OUT=$(mktemp -d "${TMPDIR:-/tmp}/lane-sketch.XXXXXX")
trap 'rm -rf "$OUT"' EXIT
node --import tsx scripts/kernel/sketch/requests.ts
node --import tsx scripts/kernel/sketch/freeform.ts --check
node --import tsx scripts/kernel/sketch/recordings.ts "$OUT" --jobs 4
node --import tsx scripts/kernel/sketch/summary.ts "$OUT" --check
# What a solve needs beyond the sketch: the state it was last solved in, the spot a line was grabbed at, and the pattern
# copies it leaves out. These tests fail without them.
KS0_MODE=rust bunx vitest run --config scripts/kernel/sketch/vitest.config.ts --reporter=dot \
  tests/drag.test.ts tests/sketch-pattern.test.ts tests/sketch-offset.test.ts
KS0_MODE=rust bunx vitest run --config scripts/kernel/sketch/vitest.config.ts --reporter=dot \
  tests/sketch-dimension-inputs.test.ts -t "takes a text along where|tries the other side for a value it keeps"

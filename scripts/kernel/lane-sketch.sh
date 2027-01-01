#!/usr/bin/env bash
# The sketch solver's lane (docs/plans/2026-12-27-occt-kernel-module.md, steps KS0 to KS3): checks that the TypeScript of
# the kernel's requests is what kernel/api generates and how NuoCAD's own Rust is written, builds upstream's Rust sketch
# solver behind those requests as a WebAssembly file (sketch-build.sh), asks it what the app would, and runs the tests that
# rest on it. scripts/test.sh --kernel runs it; it needs cargo and, once, the network: the first run downloads about 200 MB
# of upstream's source (solver-source.sh, which also applies NuoCAD's fixes to it). It takes about 3 minutes.
# Exit 0 ok · 1 a check failed · 2 usage · 3 environment.
#
#   scripts/kernel/lane-sketch.sh [--build-only] [--solidcore]
#
# --solidcore also builds the file with upstream's geometry kernel (12 minutes the first time) and compares what the two
# give on free-form curves, whose functions kernel/sketch-curves has in its place. Run it when the port's pin moves.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
# shellcheck source=scripts/lib/errors.sh
. "$ROOT/scripts/lib/errors.sh"

BUILD_ONLY=no SOLIDCORE=no
while [ $# -gt 0 ]; do
  case "$1" in
    --build-only) BUILD_ONLY=yes; shift ;;
    --solidcore) SOLIDCORE=yes; shift ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) usage_fail "usage: scripts/kernel/lane-sketch.sh [--build-only] [--solidcore]" "unknown argument: $1" ;;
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
need_tool bun "curl -fsSL https://bun.sh/install | bash (≥ 1.3)"
# The tests at the end run on the kernel module, too: said before anything long is built.
[ "$BUILD_ONLY" = yes ] || "$HERE/fetch.sh" --check || exit 3

# The generated TypeScript, before anything long is built.
(cd "$ROOT/kernel" && cargo run --quiet --locked -p xtask -- types --check) || exit 1

# Upstream's source at that commit, with the fixes of kernel/sketch/patches.
"$HERE/solver-source.sh"

# NuoCAD's own crates: how they are written, what clippy says of them, and the tests of the adapter and the curve functions.
# Upstream's are left as they are. sketch-curves has the name of upstream's crate that it stands in for, so cargo wants its
# version too.
OWN="-p nuocad-kernel-sketch -p nuocad-kernel-wasm-sketch"
CURVES="-p solidcraft-kernel@0.0.0"
# shellcheck disable=SC2086 # one argument each
(cd "$CRATE" && cargo fmt $OWN -- --check && cargo fmt --manifest-path ../sketch-curves/Cargo.toml -- --check) ||
  { echo "run: cd kernel/wasm-sketch && cargo fmt $OWN && cargo fmt --manifest-path ../sketch-curves/Cargo.toml" >&2; exit 1; }
# The compiler's warnings are about upstream's crates: cargo shows them as the source is a folder here.
export CARGO_BUILD_WARNINGS=allow
# shellcheck disable=SC2086
(cd "$CRATE" && cargo clippy --quiet --locked --no-deps --target wasm32-unknown-unknown $OWN $CURVES -- -D warnings) || exit 1
# shellcheck disable=SC2086
(cd "$CRATE" && cargo test --quiet --locked --lib -p nuocad-kernel-sketch $CURVES) || exit 1

# shellcheck disable=SC2046
"$HERE/sketch-build.sh" $([ "$SOLIDCORE" = no ] || echo --solidcore)
[ "$BUILD_ONLY" = no ] || exit 0

cd "$ROOT"
node --import tsx scripts/kernel/sketch/requests.ts
# shellcheck disable=SC2046
node --import tsx scripts/kernel/sketch/freeform.ts --check $([ "$SOLIDCORE" = no ] || echo --solidcore)
# The tests that rest on the file most. scripts/test.sh --all runs every test on it.
bunx vitest run --reporter=dot tests/constraint-error.test.ts tests/drag.test.ts tests/sketch-*.test.ts \
  tests/solver-*.test.ts

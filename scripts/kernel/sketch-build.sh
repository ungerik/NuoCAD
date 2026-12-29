#!/usr/bin/env bash
# Builds the sketch solver's WebAssembly file from this checkout's sources, with the list of what is in it and its licences,
# into kernel/build/sketch. It needs cargo and, once, the network: solver-source.sh downloads about 200 MB of solidcraft's
# source. It takes 1 to 2 minutes. scripts/kernel/sketch-file.sh runs it where no built file can be had.
#
#   scripts/kernel/sketch-build.sh [--solidcore]
#
# --solidcore builds a second file with upstream's geometry kernel (12 minutes the first time), to compare with; it stays in
# kernel/wasm-sketch/target/solidcore.
#
# This file is part of what names the solver's file (sketch-file.sh --id): a change here gives it another name.
# Exit 0 ok · 1 it does not build, or is not as it should be · 2 usage · 3 environment.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
# shellcheck source=scripts/lib/errors.sh
. "$ROOT/scripts/lib/errors.sh"
BUILDS=plain
case "${1:-}" in
  "") ;;
  --solidcore) BUILDS="plain solidcore" ;;
  -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) usage_fail "usage: scripts/kernel/sketch-build.sh [--solidcore]" "unknown argument: $1" ;;
esac
need_tool cargo "https://rustup.rs (rustup reads the version from kernel/rust-toolchain.toml)"
need_tool rustc "https://rustup.rs (it comes with cargo)"
need_tool node "brew install node (≥ 22)"

CRATE=$ROOT/kernel/wasm-sketch
OUT=$ROOT/kernel/build/sketch
ID=$("$HERE/sketch-file.sh" --id)
"$HERE/solver-source.sh"

# The compiler's warnings are about upstream's crates: cargo shows them as the source is a folder here.
export CARGO_BUILD_WARNINGS=allow
# The file goes to others, so it names no folder of this computer: a panic says kernel/sketch/src/solve.rs. That also makes
# two computers' builds of the same sources alike. The sources of Rust's standard library are in the toolchain's folder
# where the component rust-src is installed (editors install it), and are then named as they are without it: by the
# compiler's commit. Both are asked in the crate's folder, where rustup picks the pinned toolchain.
SYSROOT=$(cd "$CRATE" && rustc --print sysroot) || SYSROOT=
[ -n "$SYSROOT" ] || { echo "rustc does not say where its toolchain is (rustc --print sysroot)" >&2; exit 3; }
RUST_COMMIT=$(cd "$CRATE" && rustc -vV | sed -n 's/^commit-hash: //p') || RUST_COMMIT=
# A compiler that a distribution built can say "unknown".
case "$RUST_COMMIT" in
  ""|*[!0-9a-f]*) echo "rustc does not say which commit it was built from (rustc -vV)" >&2; exit 3 ;;
esac
export RUSTFLAGS="--remap-path-prefix=$ROOT/= --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}/registry/src/=crates/ --remap-path-prefix=$SYSROOT/lib/rustlib/src/rust/=/rustc/$RUST_COMMIT/"
# The two builds have a target directory each, so that they can run side by side.
build() { # name, id, cargo arguments...
  local name=$1 id=$2; shift 2
  (cd "$CRATE" && NUOCAD_SKETCH_ID=$id CARGO_TARGET_DIR=target/$name cargo build --quiet --release --locked --target wasm32-unknown-unknown "$@")
}
BUILT=yes
build plain "$ID" & plain=$!
[ "$BUILDS" = plain ] || build solidcore "$ID-solidcore" --features solidcore || BUILT=no
wait "$plain" || BUILT=no
[ "$BUILT" = yes ] || { echo "kernel/wasm-sketch does not build (cargo's message is above)" >&2; exit 1; }

# The file asks its host for the time (clock/), and for nothing else: no JavaScript glue.
for name in $BUILDS; do
  file=$CRATE/target/$name/wasm32-unknown-unknown/release/nuocad_kernel_wasm_sketch.wasm
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { brotliCompressSync, gzipSync } from "node:zlib";
    const [name, file] = process.argv.slice(1), bytes = readFileSync(file);
    const asks = WebAssembly.Module.imports(new WebAssembly.Module(bytes)).map((i) => `${i.module}.${i.name}`).sort();
    console.log(`${name}: ${bytes.length} bytes, ${gzipSync(bytes, { level: 9 }).length} with gzip, ${brotliCompressSync(bytes).length} with brotli; asks its host for ${asks.join(", ")}`);
    if (asks.some((a) => a !== "nuocad.now")) { console.error("the file asks its host for something else"); process.exit(1); }
  ' "$name" "$file"
  if LC_ALL=C grep -aqF -e "$ROOT" -e "$HOME/" "$file"; then
    echo "the file $name names a folder of this computer" >&2
    exit 1
  fi
done

mkdir -p "$ROOT/kernel/build"
STAGE=$(mktemp -d "$ROOT/kernel/build/sketch.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT
cp "$CRATE/target/plain/wasm32-unknown-unknown/release/nuocad_kernel_wasm_sketch.wasm" "$STAGE/nuocad-sketch.wasm"
echo "$ID" > "$STAGE/nuocad-sketch.id"
node "$HERE/sketch/licences.mjs" "$ID" > "$STAGE/LICENCES.txt"
# The name last: a run that stops leaves no file under a name that is not its own.
mkdir -p "$OUT"
rm -f "$OUT/nuocad-sketch.id"
mv "$STAGE/nuocad-sketch.wasm" "$STAGE/LICENCES.txt" "$OUT/"
mv "$STAGE/nuocad-sketch.id" "$OUT/"
echo "sketch solver $ID in kernel/build/sketch" >&2

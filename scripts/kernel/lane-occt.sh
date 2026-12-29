#!/usr/bin/env bash
# The kernel module's lane, a part of `scripts/test.sh --kernel`: builds the module from a clean checkout in the container
# and checks it. Needs Docker, bun, node and, once, the network. .github/workflows/kernel-occt.yml runs the same.
#
#   scripts/kernel/lane-occt.sh                      everything of the module that would ship
#   scripts/kernel/lane-occt.sh --checked <variant>  the module's own checks on a build with assertions (assert), the
#                                                    address sanitizer (asan) or the one for undefined behaviour (ubsan);
#                                                    on assert and ubsan the frozen set as well
#
# The first run compiles OCCT for each variant (assert uses the release's), minutes on many cores. It is kept in the Docker
# volume that scripts/kernel/container.sh names. What is built lies in kernel/build and is never uploaded anywhere.
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"
VARIANT=release
case "${1:-}" in
  "") ;;
  --checked) VARIANT=${2:?a variant: assert, asan or ubsan} ;;
  *) echo "usage: scripts/kernel/lane-occt.sh [--checked assert|asan|ubsan]" >&2; exit 2 ;;
esac
in_container() { scripts/kernel/container.sh "$@"; }
step() { printf '\n== %s\n' "$1" >&2; }

FOLDER=kernel/build/module
[ "$VARIANT" = release ] || FOLDER=kernel/build/module-$VARIANT
step "OCCT's libraries ($VARIANT)"
# assert links the release's.
OCCT=$VARIANT; [ "$VARIANT" != assert ] || OCCT=release
in_container cargo run -q -p xtask -- occt --variant "$OCCT"
if [ "$VARIANT" = release ]; then
  step "the crates: generated files, clippy, tests"
  in_container bash -c 'cargo run -q -p xtask -- ffi --check && cargo run -q -p xtask -- types --check &&
    cargo clippy -q --workspace --exclude nuocad-kernel-wasm --all-targets -- -D warnings &&
    cargo clippy -q --workspace --exclude xtask --target wasm32-unknown-emscripten -- -D warnings && cargo test -q'
fi
step "the module ($VARIANT)"
# As in dev.sh: made here, the folder is not root's on Linux, and a copy that stops leaves no name.
mkdir -p "$FOLDER"
in_container bash -c '
  set -e
  cargo run -q -p xtask -- module --variant "$1"
  from=$NUOCAD_KERNEL_OWN/module-$1 to=/repo/$2
  rm -f "$to/nuocad-kernel.id"
  for file in "$from"/nuocad-kernel.* "$from"/LICENCES.txt; do
    case $file in *.id) ;; *) cp "$file" "$to/" ;; esac
  done
  cp "$from/nuocad-kernel.id" "$to/"
' lane "$VARIANT" "$FOLDER"
export NUOCAD_KERNEL_MODULE=$FOLDER

step "the module's own checks"
OUT=$(mktemp)
# What the module itself writes: a sanitizer's findings, after which the one for undefined behaviour goes on.
export NUOCAD_KERNEL_ERRORS=$OUT.errors
trap 'rm -f "$OUT" "$NUOCAD_KERNEL_ERRORS"' EXIT
sound() {
  if cat "$OUT" "$NUOCAD_KERNEL_ERRORS" 2>/dev/null | grep "runtime error:" | sort | uniq -c | head -40 | grep .; then echo "the sanitizer found undefined behaviour" >&2; exit 1; fi
}
if ! bunx vitest run --config scripts/kernel/vitest.config.ts >"$OUT" 2>&1; then cat "$OUT" "$NUOCAD_KERNEL_ERRORS" 2>/dev/null || true; exit 1; fi
cat "$OUT"
sound
if [ "$VARIANT" != release ]; then
  # With the address sanitizer the set would take hours.
  [ "$VARIANT" != asan ] || exit 0
  step "the frozen set on this build, and whether an operation changes the bodies it is given"
  AGREES=0
  NUOCAD_KERNEL_INPUTS=1 bun scripts/kernel/compare.ts --second tests/kernel-gate/module-through-bytes.ts || AGREES=1
  # Also when the set fails: undefined behaviour may be why.
  sound
  exit "$AGREES"
fi

step "the files of a release, packed and checked; nothing is uploaded"
rm -rf kernel/build/release
scripts/kernel/publish.sh

step "beside today's adapter"
bun scripts/kernel/compare.ts --second tests/kernel-gate/module.ts
step "beside today's adapter, unrelated memory allocated before each call"
bun scripts/kernel/compare.ts --second tests/kernel-gate/module.ts --disturb
step "whether an operation changes the bodies it is given"
NUOCAD_KERNEL_INPUTS=1 bun scripts/kernel/compare.ts --second tests/kernel-gate/module-through-bytes.ts

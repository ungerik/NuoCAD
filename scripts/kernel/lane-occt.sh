#!/usr/bin/env bash
# The kernel module's lane, a part of `scripts/test.sh --kernel`: builds the module from a clean checkout in the container
# and checks it. Needs Docker, bun, node and, once, the network. .github/workflows/kernel-occt.yml runs the same.
#
#   scripts/kernel/lane-occt.sh                      everything of the module that would ship
#   scripts/kernel/lane-occt.sh --checked <variant>  the module's own checks on a build with assertions (assert), the
#                                                    address sanitizer (asan) or the one for undefined behaviour (ubsan);
#                                                    on assert and ubsan the frozen set as well
#
# Either runs in parts on several machines too, as in CI. Each builds the module and runs only what is asked for:
#
#   --part <part>      checks      the module's own checks; for the module that would ship, the crates' and its release's files too
#                      disturbed   the frozen set with unrelated memory allocated before each call (the one that would ship)
#                      inputs      the frozen set, and whether an operation changes the bodies it is given (not on asan)
#                      May be given more than once. Without it, all parts of the variant run.
#   --shard <i>/<n>    the ith of n shares of the module's own checks (tests/shards.ts), with --part checks alone
#   --list-parts       only names the variant's parts
#
# The first run compiles OCCT for each variant (assert uses the release's), minutes on many cores. It is kept in the Docker
# volume that scripts/kernel/container.sh names. What is built lies in kernel/build and is never uploaded anywhere.
# Exit 0 ok · 2 usage · 3 the module that ships is not there, for a checked build · any other: a check or a build failed.
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"
usage() { echo "$1" >&2; echo "usage: scripts/kernel/lane-occt.sh [--checked assert|asan|ubsan] [--part checks|disturbed|inputs]... [--shard <i>/<n>] [--list-parts]" >&2; exit 2; }
VARIANT=release PARTS="" SHARD="" LIST=no
while [ $# -gt 0 ]; do
  case "$1" in
    --checked) case "${2:-}" in assert|asan|ubsan) VARIANT=$2 ;; *) usage "--checked takes a variant: assert, asan or ubsan" ;; esac; shift 2 ;;
    --part) case "${2:-}" in checks|disturbed|inputs) ;; *) usage "--part takes a part: checks, disturbed or inputs" ;; esac; PARTS="$PARTS $2"; shift 2 ;;
    --shard) [[ "${2:-}" =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] && [ "${BASH_REMATCH[1]}" -le "${BASH_REMATCH[2]}" ] || usage "--shard takes <i>/<n>, i from 1 to n"; SHARD=$2; shift 2 ;;
    --list-parts) LIST=yes; shift ;;
    -h|--help) sed -n '2,21p' scripts/kernel/lane-occt.sh | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) usage "unknown argument: $1" ;;
  esac
done
case "$VARIANT" in
  release) ALL="checks disturbed inputs" ;;
  # With the address sanitizer the set would take hours.
  asan) ALL="checks" ;;
  *) ALL="checks inputs" ;;
esac
[ "$LIST" = no ] || { echo "$ALL"; exit 0; }
for part in $PARTS; do
  case " $ALL " in *" $part "*) ;; *) usage "$VARIANT has no part \"$part\", only: $ALL" ;; esac
done
# A share of the checks is no check of the module: only a job that has the others beside it asks for one.
[ -z "$SHARD" ] || [ "$PARTS" = " checks" ] || usage "--shard needs --part checks, and no other part"
[ -n "$PARTS" ] || PARTS=$ALL
runs() { case " $PARTS " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
in_container() { scripts/kernel/container.sh "$@"; }
step() { printf '\n== %s\n' "$1" >&2; }

FOLDER=kernel/build/module
[ "$VARIANT" = release ] || FOLDER=kernel/build/module-$VARIANT
# The tests start the module that ships as well, which only the release's run builds: said before anything long is built.
[ "$VARIANT" = release ] || scripts/kernel/fetch.sh --check || exit 3
step "OCCT's libraries ($VARIANT)"
# assert links the release's.
OCCT=$VARIANT; [ "$VARIANT" != assert ] || OCCT=release
in_container cargo run -q -p xtask -- occt --variant "$OCCT"
if [ "$VARIANT" = release ] && runs checks; then
  step "the crates: generated files, clippy, tests"
  in_container bash -c 'cargo run -q -p xtask -- ffi --check && cargo run -q -p xtask -- types --check &&
    cargo clippy -q --workspace --exclude nuocad-kernel-wasm --all-targets -- -D warnings &&
    cargo clippy -q --workspace --exclude xtask --target wasm32-unknown-emscripten -- -D warnings && cargo test -q'
fi
step "the module ($VARIANT)"
scripts/kernel/dev.sh "$VARIANT"
if [ "$VARIANT" = release ] && runs checks; then
  step "the build for tests, which is never published"
  scripts/kernel/dev.sh tests
fi
export NUOCAD_KERNEL_MODULE=$FOLDER

OUT=$(mktemp)
# What the module itself writes: a sanitizer's findings, after which the one for undefined behaviour goes on.
export NUOCAD_KERNEL_ERRORS=$OUT.errors
trap 'rm -f "$OUT" "$NUOCAD_KERNEL_ERRORS"' EXIT
sound() {
  if cat "$OUT" "$NUOCAD_KERNEL_ERRORS" 2>/dev/null | grep "runtime error:" | sort | uniq -c | head -40 | grep .; then echo "the sanitizer found undefined behaviour" >&2; exit 1; fi
}
if runs checks; then
  step "the module's own checks${SHARD:+, share $SHARD}"
  if ! bunx vitest run --config scripts/kernel/vitest.config.ts ${SHARD:+--shard="$SHARD"} >"$OUT" 2>&1; then cat "$OUT" "$NUOCAD_KERNEL_ERRORS" 2>/dev/null || true; exit 1; fi
  cat "$OUT"
  sound
fi
if [ "$VARIANT" = release ] && runs checks; then
  step "the files of a release, packed and checked; nothing is uploaded"
  rm -rf kernel/build/release
  scripts/kernel/publish.sh
fi
if runs disturbed; then
  step "whether an answer hangs on what else is in memory: the frozen set, unrelated memory allocated before each call"
  bun scripts/kernel/compare.ts --disturb
fi
if runs inputs; then
  step "the frozen set on this build, and whether an operation changes the bodies it is given"
  AGREES=0
  NUOCAD_KERNEL_INPUTS=1 bun scripts/kernel/compare.ts --second tests/kernel-gate/module-through-bytes.ts || AGREES=1
  # Also when the set fails: undefined behaviour may be why.
  sound
  exit "$AGREES"
fi

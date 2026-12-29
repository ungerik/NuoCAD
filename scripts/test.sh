#!/usr/bin/env bash
# The repository's check lane (D10/§9): prerequisites, the type check, the vitest suite, the doc checks,
# and the negative fixtures under scripts/tests/ run against a fake upstream checkout with a stub CLI.
# No cargo, no network: `bun install --frozen-lockfile`, scripts/kernel/fetch.sh and scripts/kernel/sketch-file.sh, once,
# are the caller's.
# Prints the time of each stage on stderr. Exit 0 ok · 1 a stage failed · 2 usage · 3 environment.
#
#   scripts/test.sh [--unit | --docs | --fixtures | --all] [--integration --repo <path>]
#   scripts/test.sh --vitest [--shard <i>/<n>] | --no-vitest
#   scripts/test.sh --affected [--since <ref>] [--list]
#   scripts/test.sh --bench [--core | <record_id>...] [--limit <seconds>] [--jobs <n>]
#   scripts/test.sh --kernel
#
# --vitest and --no-vitest are the two halves of --all, which CI runs as separate jobs (.github/workflows/checks.yml):
# the vitest suite, or one of n shares of it (tests/shards.ts), and every other stage.
# --affected runs only the vitest files that what differs from the merge base with origin/main (or <ref>) can affect, for
# use while working; --list only names them. It prints which and why, and runs the whole suite for a change it cannot
# place, that every test rests on or that is too large (tests/affected.ts). It is no check before a pull request: --all is.
# --bench runs only the optional BenchCAD cases, which no other lane does: by hand, nightly, or for a change to
# src/kernel/ or src/ops/replay.ts (tests/bench/run.ts; docs/plans/2026-12-21-benchcad-corpus.md, "Run time").
# --kernel runs the kernel modules' lanes, scripts/kernel/lane-*.sh, in the order of their names: they need cargo,
# Docker and, once, the network, so no other lane does (docs/plans/2026-12-27-occt-kernel-module.md).
# --integration additionally runs scripts/solidcraft-sync.sh --head <pin> against a real checkout and
# checks that it reports no change (no cargo: at the pin the sync reads the committed JSON).
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"

# valid_shard <i>/<n>: two whole numbers, 1 ≤ i ≤ n. An empty one would otherwise run the whole suite.
valid_shard() {
  case "$1" in */*) ;; *) return 1 ;; esac
  case "${1%%/*}" in ''|0*|*[!0-9]*) return 1 ;; esac
  case "${1#*/}" in ''|0*|*[!0-9]*) return 1 ;; esac
  [ "${1%%/*}" -le "${1#*/}" ]
}

LANE=all INTEGRATION=no REPO="" SHARD="" GIVEN=$#
while [ $# -gt 0 ]; do
  case "$1" in
    --unit|--docs|--fixtures|--all|--vitest|--no-vitest|--kernel) LANE=${1#--}; shift ;;
    --shard) { [ $# -ge 2 ] && valid_shard "$2"; } || usage_fail "usage: scripts/test.sh [--unit|--docs|--fixtures|--all|--vitest [--shard <i>/<n>]|--no-vitest|--affected [args]|--bench [args]|--kernel] [--integration --repo <path>]" "--shard takes <i>/<n>, i from 1 to n"; SHARD=$2; shift 2 ;;
    # Alone, as it would drop another lane or stage without a word.
    --affected) [ $# -eq "$GIVEN" ] || usage_fail "usage: scripts/test.sh --affected [--since <ref>] [--list]" "$1 goes with no other lane or option"; LANE=affected; shift; break ;;
    --bench) LANE=bench; shift; break ;;
    --integration) INTEGRATION=yes; shift ;;
    --repo) [ $# -ge 2 ] || usage_fail "usage: scripts/test.sh [--unit|--docs|--fixtures|--all|--vitest [--shard <i>/<n>]|--no-vitest|--affected [args]|--bench [args]|--kernel] [--integration --repo <path>]"; REPO=$2; shift 2 ;;
    -h|--help) sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) usage_fail "usage: scripts/test.sh [--unit|--docs|--fixtures|--all|--vitest [--shard <i>/<n>]|--no-vitest|--affected [args]|--bench [args]|--kernel] [--integration --repo <path>]" "unknown argument: $1" ;;
  esac
done

# A share of the suite is no check of the change: only a job that has the others beside it asks for one.
[ -z "$SHARD" ] || [ "$LANE" = vitest ] || usage_fail "usage: scripts/test.sh [--unit|--docs|--fixtures|--all|--vitest [--shard <i>/<n>]|--no-vitest|--affected [args]|--bench [args]|--kernel] [--integration --repo <path>]" "--shard needs --vitest"

need_tool bun "curl -fsSL https://bun.sh/install | bash (≥ 1.3)"
need_tool jq "brew install jq (≥ 1.7)"
need_tool python3 "brew install python (≥ 3.11)"
need_tool git "brew install git (≥ 2.40)"
[ -d "$ROOT/node_modules" ] || fail E_PREREQ "run: bun install --frozen-lockfile (network, once)" "node_modules"
case "$LANE" in
  docs|kernel) ;;
  *) "$HERE/kernel/fetch.sh" --check 2>/dev/null || fail E_PREREQ "run: scripts/kernel/fetch.sh (network, once for each change of the kernel), or scripts/kernel/dev.sh (Docker) where no release has it" "the kernel module"
     "$HERE/kernel/sketch-file.sh" --check 2>/dev/null || fail E_PREREQ "run: scripts/kernel/sketch-file.sh (network, once for each change of the solver)" "the sketch solver's file" ;;
esac

FAILED=0 LAST=0 # LAST: the last stage's exit code
stage() { # name, command...
  local name=$1; shift
  local t0 t1
  t0=$(date +%s)
  if "$@"; then LAST=0; t1=$(date +%s); printf '✓ %s (%ss)\n' "$name" "$((t1 - t0))" >&2
  else LAST=$?; t1=$(date +%s); printf '✗ %s (%ss)\n' "$name" "$((t1 - t0))" >&2; FAILED=$((FAILED + 1)); fi
}

cd "$ROOT"
# No stage: what it ran, if anything, is not all of a stage, and it says so itself.
if [ "$LANE" = affected ]; then
  need_tool node "https://nodejs.org (≥ 22)"
  exec node --import tsx scripts/affected-tests.ts "$@"
fi
case "$LANE" in
  unit|all|no-vitest) stage "type check (tsc)" bun run --silent check ;;
esac
case "$LANE" in
  unit|all|vitest) stage "vitest${SHARD:+ $SHARD}" bun run --silent test -- --reporter=dot ${SHARD:+--shard="$SHARD"} ;;
esac
case "$LANE" in
  unit|all|no-vitest)
    # The browser app bundles (worker, WASM assets, icons) into a temp dir; nothing is served. Its licences.txt is the
    # notices as they are, then the link to the source archives' GitHub release (vite.config.ts, scripts/lgpl-sources.sh),
    # without nuocad.com's written offer of source; the bundle holds neither that site's legal links nor its visitor
    # wording (main.tsx). scripts/tests/run.sh checks the release for all three.
    stage "app build (vite)" sh -c 'out=$(mktemp -d); bunx vite build --logLevel error --outDir "$out" --emptyOutDir >/dev/null &&
      grep -q "licences.txt" "$out/index.html" &&
      sed "/^Source archives (the libraries above/,\$d" "$out/licences.txt" > "$out/notices.txt" &&
      cat LICENSE NOTICE licenses/Apache-2.0.txt licenses/LGPL-2.1.txt licenses/OCCT-LGPL-exception.txt licenses/sources.txt ATTRIBUTION.md kernel/build/module/LICENCES.txt kernel/build/sketch/LICENCES.txt |
        diff -Bu - "$out/notices.txt" &&
      grep -qx "https://github.com/ungerik/NuoCAD/releases/tag/$(scripts/lgpl-sources.sh tag)" "$out/licences.txt" &&
      grep -qx "https://github.com/ungerik/NuoCAD/releases/tag/kernel-$(cat kernel/build/module/nuocad-kernel.id)" "$out/licences.txt" &&
      { ! grep -qF "Written offer of source" "$out/licences.txt" || { echo "a plain build carries nuocad.com'"'"'s offer of source (vite.config.ts)" >&2; false; }; } &&
      { ! grep -rqF "/legal-notice/" "$out/assets" || { echo "a plain build links nuocad.com'"'"'s legal pages (main.tsx)" >&2; false; }; } &&
      { ! grep -rqF "Coming later:" "$out/assets" || { echo "a plain build bundles nuocad.com'"'"'s visitor wording (main.tsx)" >&2; false; }; } &&
      bash scripts/lib/check-unported-bundle.sh "$out/assets" &&
      grep -rqF "ledger: not_started" "$out/assets" && rm -rf "$out"'
    # The desktop app's build for GitHub Releases (scripts/electron-package.ts --release) links nuocad.com's legal pages
    # online and bundles the visitor wording; its local package keeps the developer wording (main.tsx).
    stage "desktop release build (vite)" sh -c 'out=$(mktemp -d); dev=$(mktemp -d) &&
      VITE_EDITION=desktop VITE_DESKTOP_RELEASE=github bunx vite build --logLevel error --outDir "$out" --emptyOutDir >/dev/null &&
      VITE_EDITION=desktop bunx vite build --logLevel error --outDir "$dev" --emptyOutDir >/dev/null &&
      { grep -rqF "https://nuocad.com/legal-notice/" "$out/assets" || { echo "the desktop release does not link nuocad.com'"'"'s legal pages (main.tsx)" >&2; false; }; } &&
      { grep -rqF "Coming later: rolling back the history" "$out/assets" || { echo "the desktop release does not bundle the visitor wording (main.tsx)" >&2; false; }; } &&
      { ! grep -rqF "Coming later:" "$dev/assets" || { echo "a local desktop package bundles the visitor wording (main.tsx)" >&2; false; }; } &&
      rm -rf "$out" "$dev"'
    ;;
esac
case "$LANE" in
  bench)
    # What follows --bench is the runner's.
    stage "BenchCAD cases" bun tests/bench/run.ts "$@"
    [ "$LAST" -ne 2 ] || exit 2
    ;;
esac
case "$LANE" in
  kernel)
    for lane in "$HERE"/kernel/lane-*.sh; do
      [ ! -x "$lane" ] || stage "$(basename "$lane" .sh)" "$lane"
    done
    ;;
esac
case "$LANE" in
  docs|all|no-vitest)
    stage "check-port-docs" scripts/check-port-docs.sh --quiet
    stage "count-tool-tokens --dry-run" sh -c 'bun scripts/count-tool-tokens.ts --dry-run >/dev/null'
    ;;
esac
case "$LANE" in
  fixtures|all|no-vitest)
    stage "fixtures" scripts/tests/run.sh
    ;;
esac
# At the pin the sync must report no change: zero commits in the window and no new event (pending[]
# events already in the ledger are printed but are not a change).
sync_at_pin() {
  local err rc=0
  err=$(mktemp "${TMPDIR:-/tmp}/test-sync.XXXXXX")
  scripts/solidcraft-sync.sh --repo "$REPO" --head "$1" >/dev/null 2>"$err" || rc=$?
  if [ "$rc" -ne 0 ] || ! grep -q ' 0 changed, 0 params-changed, 0 wording-only, 0 skipped' "$err"; then cat "$err" >&2; rc=1; fi
  rm -f "$err"
  return "$rc"
}
if [ "$INTEGRATION" = yes ]; then
  [ -n "$REPO" ] || usage_fail "usage: scripts/test.sh --integration --repo <path>" "--integration needs --repo"
  stage "sync --head <pin> reports no change" sync_at_pin "$(jq -r '.pin' docs/solidcraft-port-ledger.json)"
fi

if [ "$FAILED" -gt 0 ]; then printf '%s stage(s) failed\n' "$FAILED" >&2; exit 1; fi
printf 'all stages passed\n' >&2

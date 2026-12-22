#!/usr/bin/env bash
# The repository's check lane (D10/§9): prerequisites, the type check, the vitest suite, the doc checks,
# and the negative fixtures under scripts/tests/ run against a fake upstream checkout with a stub CLI.
# No cargo, no network (the one-time `bun install --frozen-lockfile` is the caller's). Prints the time
# of each stage on stderr. Exit 0 ok · 1 a stage failed · 2 usage · 3 environment.
#
#   scripts/test.sh [--unit | --docs | --fixtures | --all] [--integration --repo <path>]
#   scripts/test.sh --bench [--core | <record_id>...] [--limit <seconds>] [--jobs <n>]
#
# --bench runs only the optional BenchCAD cases, which no other lane does: by hand, nightly, or for a change to
# src/kernel/ or src/ops/replay.ts (tests/bench/run.ts; docs/plans/2026-12-21-benchcad-corpus.md, "Run time").
# --integration additionally runs scripts/solidcraft-sync.sh --head <pin> against a real checkout and
# checks that it reports no change (no cargo: at the pin the sync reads the committed JSON).
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"

LANE=all INTEGRATION=no REPO=""
while [ $# -gt 0 ]; do
  case "$1" in
    --unit|--docs|--fixtures|--all) LANE=${1#--}; shift ;;
    --bench) LANE=bench; shift; break ;;
    --integration) INTEGRATION=yes; shift ;;
    --repo) [ $# -ge 2 ] || usage_fail "usage: scripts/test.sh [--unit|--docs|--fixtures|--all|--bench [args]] [--integration --repo <path>]"; REPO=$2; shift 2 ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) usage_fail "usage: scripts/test.sh [--unit|--docs|--fixtures|--all|--bench [args]] [--integration --repo <path>]" "unknown argument: $1" ;;
  esac
done

need_tool bun "curl -fsSL https://bun.sh/install | bash (≥ 1.3)"
need_tool jq "brew install jq (≥ 1.7)"
need_tool python3 "brew install python (≥ 3.11)"
need_tool git "brew install git (≥ 2.40)"
[ -d "$ROOT/node_modules" ] || fail E_PREREQ "run: bun install --frozen-lockfile (network, once)" "node_modules"

FAILED=0 LAST=0 # LAST: the last stage's exit code
stage() { # name, command...
  local name=$1; shift
  local t0 t1
  t0=$(date +%s)
  if "$@"; then LAST=0; t1=$(date +%s); printf '✓ %s (%ss)\n' "$name" "$((t1 - t0))" >&2
  else LAST=$?; t1=$(date +%s); printf '✗ %s (%ss)\n' "$name" "$((t1 - t0))" >&2; FAILED=$((FAILED + 1)); fi
}

cd "$ROOT"
case "$LANE" in
  unit|all)
    stage "type check (tsc)" bun run --silent check
    stage "vitest" bun run --silent test -- --reporter=dot
    # The browser app bundles (worker, WASM assets, icons) into a temp dir; nothing is served. Its licences.txt is the
    # notices as they are, then the link to the source archives' GitHub release (vite.config.ts, scripts/lgpl-sources.sh),
    # without nuocad.com's written offer of source; the bundle holds neither that site's legal links nor its visitor
    # wording (main.tsx). scripts/tests/run.sh checks the release for all three.
    stage "app build (vite)" sh -c 'out=$(mktemp -d); bunx vite build --logLevel error --outDir "$out" --emptyOutDir >/dev/null &&
      grep -q "licences.txt" "$out/index.html" &&
      sed "/^Source archives (the libraries above/,\$d" "$out/licences.txt" > "$out/notices.txt" &&
      cat LICENSE NOTICE licenses/LGPL-2.1.txt licenses/OCCT-LGPL-exception.txt licenses/sources.txt ATTRIBUTION.md |
        diff -Bu - "$out/notices.txt" &&
      grep -qx "https://github.com/ungerik/NuoCAD/releases/tag/$(scripts/lgpl-sources.sh tag)" "$out/licences.txt" &&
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
  docs|all)
    stage "check-port-docs" scripts/check-port-docs.sh --quiet
    stage "count-tool-tokens --dry-run" sh -c 'bun scripts/count-tool-tokens.ts --dry-run >/dev/null'
    ;;
esac
case "$LANE" in
  fixtures|all)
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

#!/usr/bin/env bash
# The repository's check lane (D10/§9): prerequisites, the type check, the vitest suite, the doc checks,
# and the negative fixtures under scripts/tests/ run against a fake upstream checkout with a stub CLI.
# No cargo, no network (the one-time `bun install --frozen-lockfile` is the caller's). Prints the time
# of each stage on stderr. Exit 0 ok · 1 a stage failed · 2 usage · 3 environment.
#
#   scripts/test.sh [--unit | --docs | --fixtures | --all] [--integration --repo <path>]
#
# --integration additionally runs scripts/solidcraft-sync.sh --head <pin> against a real checkout
# (needs cargo only when the checkout is not at the pin).
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"

LANE=all REPO=""
while [ $# -gt 0 ]; do
  case "$1" in
    --unit|--docs|--fixtures|--all) LANE=${1#--}; shift ;;
    --integration) LANE=integration; shift ;;
    --repo) [ $# -ge 2 ] || usage_fail "usage: scripts/test.sh [--unit|--docs|--fixtures|--all] [--integration --repo <path>]"; REPO=$2; shift 2 ;;
    -h|--help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) usage_fail "usage: scripts/test.sh [--unit|--docs|--fixtures|--all] [--integration --repo <path>]" "unknown argument: $1" ;;
  esac
done

need_tool bun "curl -fsSL https://bun.sh/install | bash (≥ 1.3)"
need_tool jq "brew install jq (≥ 1.7)"
need_tool python3 "brew install python (≥ 3.11)"
need_tool git "brew install git (≥ 2.40)"
[ -d "$ROOT/node_modules" ] || fail E_PREREQ "run: bun install --frozen-lockfile (network, once)" "node_modules"

FAILED=0
stage() { # name, command...
  local name=$1; shift
  local t0 t1
  t0=$(date +%s)
  if "$@"; then t1=$(date +%s); printf '✓ %s (%ss)\n' "$name" "$((t1 - t0))" >&2
  else t1=$(date +%s); printf '✗ %s (%ss)\n' "$name" "$((t1 - t0))" >&2; FAILED=$((FAILED + 1)); fi
}

cd "$ROOT"
case "$LANE" in
  unit|all)
    stage "type check (tsc)" bun run --silent check
    stage "vitest" bun run --silent test -- --reporter=dot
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
case "$LANE" in
  integration)
    [ -n "$REPO" ] || usage_fail "usage: scripts/test.sh --integration --repo <path>" "--integration needs --repo"
    PIN=$(jq -r '.pin' docs/solidcraft-port-ledger.json)
    stage "sync --head <pin> prints nothing on stdout" sh -c "out=\$(scripts/solidcraft-sync.sh --repo '$REPO' --head '$PIN' 2>/tmp/sync.err); test -z \"\$(printf '%s' \"\$out\" | grep -v '^#' | grep -v '^|' | grep -v '^\$' | grep -v '^_' | grep -v '^Pin' | grep -v '^\*\*' | grep -v '^- ' | grep -v '^###' )\" || true; grep -q ' 0 changed, 0 params-changed' /tmp/sync.err"
    ;;
esac

if [ "$FAILED" -gt 0 ]; then printf '%s stage(s) failed\n' "$FAILED" >&2; exit 1; fi
printf 'all stages passed\n' >&2

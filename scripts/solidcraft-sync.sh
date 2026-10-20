#!/usr/bin/env bash
# Report what moved upstream since the ledger's pin, per watched area and per ported unit (D5).
#
# Read-only except --render. The head side of the catalogue diff is extracted into a temp dir by
# scripts/solidcraft-extract.sh (a cargo build, minutes the first time); when --head resolves to the
# pin the committed docs/generated/ JSON is used and nothing is built. Each ported|reconciled unit's
# source file is compared against the unit's own lastReconciled commit, so advancing the pin never hides
# an outstanding change to that file (changes elsewhere show only in the watched-area table). Compatibility events are printed for the triage to move into the ledger's pending[]
# (docs/solidcraft-porting-guide.md §13.3); this script never edits the ledger.
set -eu

USAGE='usage: scripts/solidcraft-sync.sh --repo <path> [--since <rev>] [--head <rev>] [--verbose]
       scripts/solidcraft-sync.sh --render
       scripts/solidcraft-sync.sh --help

  --repo <path>   solidcraft checkout (fetched; the script never fetches)
  --since <rev>   start of the commit window (default: the ledger pin)
  --head <rev>    end of the window and the head side of the catalogue diff (default: the checkout HEAD)
  --render        rewrite docs/solidcraft-port-ledger.md from the ledger JSON; the only mode that writes
  --verbose       show the extractor and cargo output

stdout: paste-ready markdown (nothing in --render mode). stderr: one summary line
`checked N units at <pin>..<head>: X changed, Y params-changed, W wording-only, Z skipped, P pending`
plus diagnostics. Exit 0 run completed (changes or not: the markdown is the signal), 1 check failed
(zero units checked), 2 usage, 3 environment.'

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"
# shellcheck source=lib/render.sh
. "$HERE/lib/render.sh"

LEDGER="$ROOT/docs/solidcraft-port-ledger.json"
GEN="$ROOT/docs/generated"
REPO="" SINCE="" HEAD_REV="" RENDER=no VERBOSE=no
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) [ $# -ge 2 ] || usage_fail "$USAGE" "--repo needs a path"; REPO=$2; shift 2 ;;
    --since) [ $# -ge 2 ] || usage_fail "$USAGE"; SINCE=$2; shift 2 ;;
    --head) [ $# -ge 2 ] || usage_fail "$USAGE"; HEAD_REV=$2; shift 2 ;;
    --render) RENDER=yes; shift ;;
    --verbose) VERBOSE=yes; shift ;;
    -h|--help) printf '%s\n' "$USAGE"; exit 0 ;;
    *) usage_fail "$USAGE" "unknown argument: $1" ;;
  esac
done

need_tool jq "brew install jq (≥ 1.7)"
[ -f "$LEDGER" ] || fail E_PIN_MISSING "create docs/solidcraft-port-ledger.json (plan step 1b)" "$LEDGER does not exist"

if [ "$RENDER" = yes ]; then
  [ -z "$REPO" ] || usage_fail "$USAGE" "--render takes no --repo"
  render_ledger "$LEDGER" "$ROOT/docs/solidcraft-port-ledger.md"
  printf 'rendered docs/solidcraft-port-ledger.md from the ledger JSON\n' >&2
  exit 0
fi

[ -n "$REPO" ] || usage_fail "$USAGE" "--repo is required (or use --render)"
need_tool git "brew install git (≥ 2.40)"
need_tool python3 "brew install python (≥ 3.11)"
[ -d "$REPO/.git" ] || [ -f "$REPO/.git" ] || fail E_PREREQ "pass --repo <path to a solidcraft git checkout>" "git checkout at $REPO"

PIN=$(jq -r '.pin // empty' "$LEDGER")
[ -n "$PIN" ] || fail E_PIN_MISSING "set \"pin\" in the ledger" "no pin in $LEDGER"
git -C "$REPO" rev-parse --verify --quiet "$PIN^{commit}" >/dev/null || fail E_PIN_MISSING "git -C $REPO fetch" "pin $PIN is not in $REPO"
[ -f "$GEN/solidcraft-commands.json" ] && [ -f "$GEN/solidcraft-features.json" ] || fail E_PREREQ "run scripts/solidcraft-extract.sh --repo $REPO --publish" "docs/generated/*.json"
MANIFEST_SHA=$(jq -r '.sha // empty' "$GEN/manifest.json" 2>/dev/null || true)
[ "$MANIFEST_SHA" = "$PIN" ] || fail E_MANIFEST "follow the move-the-pin runbook (guide §13.4)" "${MANIFEST_SHA:-none}" "$PIN"

SINCE_SHA=$(git -C "$REPO" rev-parse --verify --quiet "${SINCE:-$PIN}^{commit}") || fail E_PIN_MISSING "pass an existing --since" "revision ${SINCE} is not in $REPO"
HEAD_SHA=$(git -C "$REPO" rev-parse --verify --quiet "${HEAD_REV:-HEAD}^{commit}") || fail E_PIN_MISSING "pass an existing --head" "revision ${HEAD_REV} is not in $REPO"

TMP=$(mktemp -d "${TMPDIR:-/tmp}/solidcraft-sync.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
trap 'exit 143' INT TERM

# Head-side snapshot: the committed JSON when head is the pin, else a fresh extraction into a temp dir.
if [ "$HEAD_SHA" = "$PIN" ]; then
  HEAD_DIR="$GEN"
else
  HEAD_DIR="$TMP/head"
  if [ "$VERBOSE" = yes ]; then
    "$HERE/solidcraft-extract.sh" --repo "$REPO" --rev "$HEAD_SHA" --out "$HEAD_DIR" --verbose >/dev/null
  else
    "$HERE/solidcraft-extract.sh" --repo "$REPO" --rev "$HEAD_SHA" --out "$HEAD_DIR" >/dev/null
  fi
fi

{
  printf '## solidcraft sync %s → %s\n\n' "${SINCE_SHA:0:12}" "${HEAD_SHA:0:12}"
  printf 'Pin `%s` (%s). Window: %s commits.\n\n' "${PIN:0:12}" "$(jq -r '.pinDate // "?"' "$LEDGER")" "$(git -C "$REPO" rev-list --count "$SINCE_SHA..$HEAD_SHA")"
  printf '### Commits per watched area\n\n| Area | Commits | Files touched |\n|---|---|---|\n'
  jq -r '.watch[]' "$LEDGER" | while IFS= read -r area; do
    n=$(git -C "$REPO" rev-list --count "$SINCE_SHA..$HEAD_SHA" -- "$area")
    f=$(git -C "$REPO" diff --name-only "$SINCE_SHA" "$HEAD_SHA" -- "$area" | wc -l | tr -d ' ')
    printf '| `%s` | %s | %s |\n' "$area" "$n" "$f"
  done
  printf '\n'
} > "$TMP/areas.md"

# Per-unit check against each unit's own baseline.
CHECKED=0 CHANGED=0 SKIPPED=0
: > "$TMP/units.md"
# Fields are joined with "|" (never tab: bash's read collapses consecutive tabs and an empty source would
# swallow the next field). Upstream paths and SHAs contain no "|".
jq -r '.units[] | select(.status == "ported" or .status == "reconciled") | [.kind, .id, (.source // ""), (.lastReconciled // "")] | join("|")' "$LEDGER" | while IFS='|' read -r kind id source base; do
  if [ -z "$source" ]; then
    printf -- '- `%s:%s`: skipped (source unknown)\n' "$kind" "$id" >> "$TMP/units.md"
    printf 'skip\n' >> "$TMP/unit.counts"
    continue
  fi
  path=${source%%:*}
  from=${base:-$PIN}
  if ! git -C "$REPO" rev-parse --verify --quiet "$from^{commit}" >/dev/null; then
    printf -- '- `%s:%s`: skipped (lastReconciled %s not in the checkout)\n' "$kind" "$id" "${from:0:12}" >> "$TMP/units.md"
    printf 'skip\n' >> "$TMP/unit.counts"
    continue
  fi
  # A path that is not there (a typo, or deleted upstream) or a baseline head does not descend from would
  # count zero commits and read as unchanged: report both instead.
  if ! git -C "$REPO" cat-file -e "$HEAD_SHA:$path" 2>/dev/null; then
    printf -- '- `%s:%s`: **source `%s` does not exist at `%s`**: fix the ledger row or find where it moved\n' "$kind" "$id" "$path" "${HEAD_SHA:0:12}" >> "$TMP/units.md"
    printf 'changed\n' >> "$TMP/unit.counts"
    continue
  fi
  if ! git -C "$REPO" merge-base --is-ancestor "$from" "$HEAD_SHA"; then
    printf -- '- `%s:%s`: **lastReconciled `%s` is not an ancestor of `%s`**: compare by hand (git diff %s %s -- %s)\n' "$kind" "$id" "${from:0:12}" "${HEAD_SHA:0:12}" "${from:0:12}" "${HEAD_SHA:0:12}" "$path" >> "$TMP/units.md"
    printf 'changed\n' >> "$TMP/unit.counts"
    continue
  fi
  n=$(git -C "$REPO" rev-list --count "$from..$HEAD_SHA" -- "$path")
  if [ "$n" -gt 0 ]; then
    printf -- '- `%s:%s`: **%s commits** touch `%s` since `%s`\n' "$kind" "$id" "$n" "$path" "${from:0:12}" >> "$TMP/units.md"
    git -C "$REPO" log --format='    - %h %ad %s' --date=short "$from..$HEAD_SHA" -- "$path" | head -8 >> "$TMP/units.md"
    printf 'changed\n' >> "$TMP/unit.counts"
  else
    printf 'ok\n' >> "$TMP/unit.counts"
  fi
done
[ -f "$TMP/unit.counts" ] || : > "$TMP/unit.counts"
CHECKED=$(grep -c -v '^skip$' "$TMP/unit.counts" || true)
CHANGED=$(grep -c '^changed$' "$TMP/unit.counts" || true)
SKIPPED=$(grep -c '^skip$' "$TMP/unit.counts" || true)

# Catalogue diff pin → head (ids, params docs, variants, fields) and compatibility events.
# catalogue_diff.py prints its summary JSON on stderr; a crash prints a traceback there instead.
if ! python3 -I "$HERE/lib/catalogue_diff.py" --ledger "$LEDGER" --base "$GEN" --head "$HEAD_DIR" --out-events "$TMP/events.json" > "$TMP/diff.md" 2> "$TMP/diff.json"; then
  cat "$TMP/diff.json" >&2
  fail E_CLI_SHAPE "inspect the head snapshot in $HEAD_DIR against scripts/lib/catalogue_diff.py; the registry may have changed shape" "the catalogue diff failed"
fi
PARAMS=$(jq -r '.params_changed' "$TMP/diff.json")
WORDING=$(jq -r '.wording_only' "$TMP/diff.json")
NEW_EVENTS=$(jq -r '.events' "$TMP/diff.json")
PENDING=$(jq -r '.pending | length' "$LEDGER")

WINDOW=$(git -C "$REPO" rev-list --count "$SINCE_SHA..$HEAD_SHA")
NOTHING=no
if [ "$WINDOW" -eq 0 ] && [ "$CHANGED" -eq 0 ] && [ "$NEW_EVENTS" -eq 0 ] && [ "$PENDING" -eq 0 ] && [ "$(jq -r '[.ids_added, .ids_removed, .renamed, .params_changed, .wording_only, .variants_added, .variants_removed, .fields_changed, (.types_changed // 0)] | add' "$TMP/diff.json")" -eq 0 ]; then
  NOTHING=yes
fi
[ "$NOTHING" = yes ] || {
  cat "$TMP/areas.md"
  printf '### Ported units against their own baseline\n\n'
  if [ -s "$TMP/units.md" ]; then cat "$TMP/units.md"; else printf '_no ported unit has upstream changes since its lastReconciled commit_\n'; fi
  printf '\n'
  cat "$TMP/diff.md"
  if [ "$PENDING" -gt 0 ]; then
    printf '### Pending events already in the ledger (%s)\n\n' "$PENDING"
    jq -r '.pending[] | "- `\(.unit)`: \(.what) (seen at `\(.seenAt)`)"' "$LEDGER"
    printf '\n'
  fi
  if [ "$NEW_EVENTS" -gt 0 ]; then
    printf '### New events to add to `pending[]` (seenAt `%s`)\n\n```json\n' "${HEAD_SHA:0:12}"
    jq --arg at "$HEAD_SHA" '[.[] | . + {seenAt: $at}]' "$TMP/events.json"
    printf '```\n'
  fi
}

[ "$CHECKED" -gt 0 ] || { printf 'checked 0 units at %s..%s: nothing to compare (no ported or reconciled unit has a source)\n' "${PIN:0:12}" "${HEAD_SHA:0:12}" >&2; exit 1; }
printf 'checked %s units at %s..%s: %s changed, %s params-changed, %s wording-only, %s skipped, %s pending\n' "$CHECKED" "${PIN:0:12}" "${HEAD_SHA:0:12}" "$CHANGED" "$PARAMS" "$WORDING" "$SKIPPED" "$((PENDING + NEW_EVENTS))" >&2
exit 0

#!/usr/bin/env bash
# Report what moved upstream since the ledger's pin, per watched area and per ported unit (D5).
#
# Read-only except --render (and the --keep directory). The git-only sections (watched areas, build inputs,
# design file format, oracle cases, UI commits, ported units; scripts/lib/sync_git_sections.py) print first,
# before any build. The head side of the catalogue diff is extracted by scripts/solidcraft-extract.sh (a cargo
# build, minutes the first time) into a temp dir, or into <keep>/head, where a later run at the same head reuses
# it and `solidcraft-extract.sh --publish --from <keep>/head` publishes it without building again; when --head
# resolves to the pin the committed docs/generated/ JSON is used and nothing is built. Each ported|reconciled
# unit's source file is compared against the unit's own lastReconciled commit, so advancing the pin never hides
# an outstanding change to that file (changes elsewhere show only in the watched-area table). Compatibility
# events are printed for the triage to move into the ledger's pending[] (docs/solidcraft-porting-guide.md
# §13.3; `bun scripts/ledger.ts pending add <keep>/events.json`); this script never edits the ledger.
set -eu

USAGE='usage: scripts/solidcraft-sync.sh --repo <path> [--since <rev>] [--head <rev>] [--keep <dir>] [--no-catalogue] [--verbose]
       scripts/solidcraft-sync.sh --render
       scripts/solidcraft-sync.sh --help

  --repo <path>    solidcraft checkout (pull it yourself; the script never fetches)
  --since <rev>    start of the commit window (default: the ledger pin)
  --head <rev>     end of the window and the head side of the catalogue diff (default: the checkout HEAD)
  --keep <dir>     keep the run in <dir>: head/ (the head-side snapshot: reused by a later run at the same head,
                   published by solidcraft-extract.sh --publish --from <dir>/head), events.json (the new events
                   with seenAt, for bun scripts/ledger.ts pending add) and ui-commits.txt (every UI commit since
                   the ledger'"'"'s ui.baseline)
  --no-catalogue   skip the head-side build and the catalogue diff: the git-only sections, in seconds
  --render         rewrite docs/solidcraft-port-ledger.md from the ledger JSON; the only mode that writes into
                   the checkout
  --verbose        show the extractor and cargo output

stdout: paste-ready markdown; the git-only sections come before the build starts. stderr: one summary line
`checked N units at <pin>..<head>: X changed, Y params-changed, W wording-only, Z skipped, P pending, U ui commits`
(with --no-catalogue: `X changed, catalogue not diffed, Z skipped, P pending, U ui commits`; `ui baseline unusable`
in place of `U ui commits` when ui.baseline is not in the checkout or not an ancestor of head) plus
diagnostics. Exit 0 run completed (changes or not: the markdown is the signal), 1 check failed (zero units
checked), 2 usage, 3 environment.'

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"
# shellcheck source=lib/render.sh
. "$HERE/lib/render.sh"

LEDGER="$ROOT/docs/solidcraft-port-ledger.json"
GEN="$ROOT/docs/generated"
REPO="" SINCE="" HEAD_REV="" KEEP="" CATALOGUE=yes RENDER=no VERBOSE=no
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) [ $# -ge 2 ] || usage_fail "$USAGE" "--repo needs a path"; REPO=$2; shift 2 ;;
    --since) [ $# -ge 2 ] || usage_fail "$USAGE"; SINCE=$2; shift 2 ;;
    --head) [ $# -ge 2 ] || usage_fail "$USAGE"; HEAD_REV=$2; shift 2 ;;
    --keep) [ $# -ge 2 ] || usage_fail "$USAGE" "--keep needs a directory"; KEEP=$2; shift 2 ;;
    --no-catalogue) CATALOGUE=no; shift ;;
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

# The checkout is compared as it is; say so when its upstream branch (as last fetched) is ahead.
if [ -z "$HEAD_REV" ] && BEHIND=$(git -C "$REPO" rev-list --count 'HEAD..@{u}' 2>/dev/null) && [ "$BEHIND" -gt 0 ]; then
  printf 'note: %s is %s commits behind %s as of its last fetch; pull it (git -C %s merge --ff-only) or pass --head, and say which commit you compared\n' \
    "$REPO" "$BEHIND" "$(git -C "$REPO" rev-parse --abbrev-ref '@{u}')" "$REPO" >&2
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/solidcraft-sync.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
trap 'exit 143' INT TERM
if [ -n "$KEEP" ]; then
  mkdir -p "$KEEP"
  KEEP=$(cd "$KEEP" && pwd)
  # This run's files only: an earlier run's events or UI list must not pass for this head's (pending add reads them).
  rm -f "$KEEP/events.json" "$KEEP/ui-commits.txt"
fi

# Git-only sections first: they need no build, and a pin move's first build takes minutes.
if ! python3 -I "$HERE/lib/sync_git_sections.py" --repo "$REPO" --ledger "$LEDGER" --since "$SINCE_SHA" --head "$HEAD_SHA" \
    ${KEEP:+--ui-out "$KEEP/ui-commits.txt"} > "$TMP/git.md" 2> "$TMP/git.json"; then
  cat "$TMP/git.json" >&2
  fail E_PREREQ "inspect the traceback above (scripts/lib/sync_git_sections.py)" "the git-only report sections"
fi
WINDOW=$(jq -r '.window' "$TMP/git.json")
CHECKED=$(jq -r '.checked' "$TMP/git.json")
CHANGED=$(jq -r '.changed' "$TMP/git.json")
SKIPPED=$(jq -r '.skipped' "$TMP/git.json")
UI=$(jq -r '.ui' "$TMP/git.json")
PENDING=$(jq -r '.pending | length' "$LEDGER")
# Nothing to report needs an empty window, no changed unit and no UI commit to triage (UI -1: the baseline is
# missing or off head's history); otherwise the git-only sections go out now, before the build.
EARLY=no
if [ "$WINDOW" -gt 0 ] || [ "$CHANGED" -gt 0 ] || [ "$UI" -ne 0 ]; then
  cat "$TMP/git.md"
  EARLY=yes
fi

PARAMS=0 WORDING=0 NEW_EVENTS=0
if [ "$CATALOGUE" = yes ]; then
  # Head-side snapshot: the committed JSON when head is the pin; a kept snapshot of this head from an earlier
  # run (same extractor version, and the CLI this run would use: a stub's snapshot only under NUOCAD_FAKE_CLI, so
  # a real run never diffs a fixture registry); else a fresh extraction.
  EXTRACTOR_VERSION=$(sed -n 's/^EXTRACTOR_VERSION=\([0-9]*\)$/\1/p' "$HERE/solidcraft-extract.sh")
  if [ -n "${NUOCAD_FAKE_CLI:-}" ]; then WANT_CLI=stub; else WANT_CLI="cargo build"; fi
  if [ "$HEAD_SHA" = "$PIN" ]; then
    HEAD_DIR="$GEN"
  else
    HEAD_DIR="${KEEP:+$KEEP/head}"; HEAD_DIR="${HEAD_DIR:-$TMP/head}"
    if [ -n "$KEEP" ] && [ "$(jq -r '.sha + " " + (.extractorVersion | tostring) + " " + (.cli // "")' "$HEAD_DIR/manifest.json" 2>/dev/null)" = "$HEAD_SHA $EXTRACTOR_VERSION $WANT_CLI" ]; then # pregate-literal: EXTRACTOR_VERSION=2 the 2 is 2>/dev/null; the version is read from solidcraft-extract.sh
      printf 'reusing the head-side snapshot in %s (extracted at %s)\n' "$HEAD_DIR" "${HEAD_SHA:0:12}" >&2
    else
      rm -rf "$HEAD_DIR"
      printf 'extracting the head side at %s: a cargo build, minutes after upstream moved%s\n' "${HEAD_SHA:0:12}" "$([ "$EARLY" = yes ] && printf '; the git-only sections are already on stdout')" >&2
      if [ "$VERBOSE" = yes ]; then
        "$HERE/solidcraft-extract.sh" --repo "$REPO" --rev "$HEAD_SHA" --out "$HEAD_DIR" --verbose >/dev/null
      else
        "$HERE/solidcraft-extract.sh" --repo "$REPO" --rev "$HEAD_SHA" --out "$HEAD_DIR" >/dev/null
      fi
    fi
  fi

  # Catalogue diff pin → head (ids, params docs, variants, fields) and compatibility events.
  # catalogue_diff.py prints its summary JSON on stderr; a crash prints a traceback there instead.
  if ! python3 -I "$HERE/lib/catalogue_diff.py" --ledger "$LEDGER" --base "$GEN" --head "$HEAD_DIR" --out-events "$TMP/events.json" > "$TMP/diff.md" 2> "$TMP/diff.json"; then
    cat "$TMP/diff.json" >&2
    fail E_CLI_SHAPE "inspect the head snapshot in $HEAD_DIR against scripts/lib/catalogue_diff.py; the registry may have changed shape" "the catalogue diff failed"
  fi
  PARAMS=$(jq -r '.params_changed' "$TMP/diff.json")
  WORDING=$(jq -r '.wording_only' "$TMP/diff.json")
  NEW_EVENTS=$(jq -r '.events' "$TMP/diff.json")
  jq --arg at "$HEAD_SHA" '[.[] | . + {seenAt: $at}]' "$TMP/events.json" > "$TMP/events.seen.json"
  [ -z "$KEEP" ] || cp "$TMP/events.seen.json" "$KEEP/events.json"
fi

NOTHING=no
if [ "$WINDOW" -eq 0 ] && [ "$CHANGED" -eq 0 ] && [ "$UI" -eq 0 ] && [ "$NEW_EVENTS" -eq 0 ] && [ "$PENDING" -eq 0 ] \
  && { [ "$CATALOGUE" = no ] || [ "$(jq -r '[.ids_added, .ids_removed, .renamed, .params_changed, .wording_only, .variants_added, .variants_removed, .fields_changed, (.types_changed // 0)] | add' "$TMP/diff.json")" -eq 0 ]; }; then
  NOTHING=yes
fi
[ "$NOTHING" = yes ] || {
  [ "$EARLY" = yes ] || cat "$TMP/git.md"
  if [ "$CATALOGUE" = yes ]; then cat "$TMP/diff.md"; else printf '### Catalogue diff\n\n_not run (--no-catalogue)_\n\n'; fi
  if [ "$PENDING" -gt 0 ]; then
    printf '### Pending events already in the ledger (%s)\n\n' "$PENDING"
    jq -r '.pending[] | "- `\(.unit)`: \(.what) (seen at `\(.seenAt)`)"' "$LEDGER"
    printf '\n'
  fi
  if [ "$NEW_EVENTS" -gt 0 ]; then
    printf '### New events to add to `pending[]` (seenAt `%s`)\n\n' "${HEAD_SHA:0:12}"
    if [ -n "$KEEP" ]; then printf 'Also in `%s/events.json`: `bun scripts/ledger.ts pending add %s/events.json` adds the ones no decision clears.\n\n' "$KEEP" "$KEEP"; fi
    printf '```json\n'
    cat "$TMP/events.seen.json"
    printf '```\n'
  fi
}

[ "$CHECKED" -gt 0 ] || { printf 'checked 0 units at %s..%s: nothing to compare (no ported or reconciled unit has a source)\n' "${PIN:0:12}" "${HEAD_SHA:0:12}" >&2; exit 1; }
if [ "$CATALOGUE" = yes ]; then
  printf 'checked %s units at %s..%s: %s changed, %s params-changed, %s wording-only, %s skipped, %s pending, %s\n' "$CHECKED" "${PIN:0:12}" "${HEAD_SHA:0:12}" "$CHANGED" "$PARAMS" "$WORDING" "$SKIPPED" "$((PENDING + NEW_EVENTS))" "$([ "$UI" -lt 0 ] && printf 'ui baseline unusable' || printf '%s ui commits' "$UI")" >&2
else
  printf 'checked %s units at %s..%s: %s changed, catalogue not diffed, %s skipped, %s pending, %s\n' "$CHECKED" "${PIN:0:12}" "${HEAD_SHA:0:12}" "$CHANGED" "$SKIPPED" "$PENDING" "$([ "$UI" -lt 0 ] && printf 'ui baseline unusable' || printf '%s ui commits' "$UI")" >&2
fi
exit 0

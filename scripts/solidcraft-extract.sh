#!/usr/bin/env bash
# Extract solidcraft's command registry and FeatureKind enum at one upstream revision (D8).
#
# The registry comes from `solidcraft-cli commands` built at --rev (never from a grep of the
# sources: three ids are registered through a constant or a macro). The enum comes from
# scripts/lib/parse_feature_kinds.py. Output is a snapshot directory; only --publish replaces
# the committed docs/generated/. See docs/solidcraft-porting-guide.md §13 for the runbook and
# the error code reference.
set -eu

USAGE='usage: scripts/solidcraft-extract.sh --repo <path> [--rev <sha>] [--out <dir>] [--publish]
                                      [--cli-package <name>] [--features-file <path>] [--features-md <path>]
                                      [--expect-commands N] [--expect-features N] [--verbose]
       scripts/solidcraft-extract.sh --publish --from <snapshot dir> [--rev <sha>]
       scripts/solidcraft-extract.sh --render
       scripts/solidcraft-extract.sh --help

  --repo <path>          solidcraft checkout (any branch; the revision is checked out into a throwaway worktree,
                         or used in place when the checkout is clean and already at --rev)
  --rev <sha>            revision to extract (default: the pin in docs/solidcraft-port-ledger.json)
  --out <dir>            snapshot directory (default: a new temp dir; its path is printed on stdout)
  --publish              copy the snapshot over docs/generated/ (the only mode that writes into the checkout)
  --from <dir>           with --publish: publish this snapshot (solidcraft-sync.sh --keep <dir> leaves one in
                         <dir>/head) instead of building again; it must come from a cargo build by this extractor
                         version, and from --rev when given (a full SHA, or a prefix of the snapshot'"'"'s)
  --cli-package <name>   cargo package of the CLI (default solidcraft-cli; v0.1.x used solvecraft-cli)
  --features-file <path> file that defines `pub enum FeatureKind` (default crates/doc/src/document.rs)
  --features-md <path>   upstream features page whose rows are counted for the manifest (default docs/features.md)
  --expect-commands N    fail with E_COUNT_MISMATCH unless the registry has N commands
  --expect-features N    fail with E_COUNT_MISMATCH unless the enum has N variants
  --render               re-render docs/generated/*.md from the committed JSON; no checkout, no build
  --verbose              show cargo output
  --cli-bin <path>       use this `solidcraft-cli` binary instead of building one (the fixture stub; also
                         read from $NUOCAD_FAKE_CLI); cargo and rustup are then not required

Environment: CARGO_TARGET_DIR (default ~/.cache/nuocad/solidcraft-target, shared across revisions).
Exit codes: 0 ok · 1 check failed · 2 usage · 3 environment. stdout: the snapshot path (extract) or nothing
(--render). stderr: one summary line plus diagnostics; failures end with `fix: …`.'

# 3: the manifest records `cli` ("cargo build" or "stub"), so --publish --from can refuse a stub snapshot.
EXTRACTOR_VERSION=3
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"
# shellcheck source=lib/render.sh
. "$HERE/lib/render.sh"

GEN="$ROOT/docs/generated"
LEDGER="$ROOT/docs/solidcraft-port-ledger.json"
REPO="" REV="" OUT="" PUBLISH=no CLI_PKG=solidcraft-cli FEATURES_FILE=crates/doc/src/document.rs
FEATURES_MD=docs/features.md EXPECT_CMDS="" EXPECT_FEATS="" RENDER=no VERBOSE=no FROM=""
# NUOCAD_FAKE_CLI is the fixtures' stub hook (scripts/tests/run.sh); --cli-bin overrides it, and --publish refuses it.
CLI_BIN="${NUOCAD_FAKE_CLI:-}"
CLI_FROM_ENV=$([ -n "$CLI_BIN" ] && printf yes || printf no)

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) [ $# -ge 2 ] || usage_fail "$USAGE" "--repo needs a path"; REPO=$2; shift 2 ;;
    --rev) [ $# -ge 2 ] || usage_fail "$USAGE" "--rev needs a revision"; REV=$2; shift 2 ;;
    --out) [ $# -ge 2 ] || usage_fail "$USAGE" "--out needs a directory"; OUT=$2; shift 2 ;;
    --publish) PUBLISH=yes; shift ;;
    --from) [ $# -ge 2 ] || usage_fail "$USAGE" "--from needs a snapshot directory"; FROM=$2; shift 2 ;;
    --cli-package) [ $# -ge 2 ] || usage_fail "$USAGE"; CLI_PKG=$2; shift 2 ;;
    --features-file) [ $# -ge 2 ] || usage_fail "$USAGE"; FEATURES_FILE=$2; shift 2 ;;
    --features-md) [ $# -ge 2 ] || usage_fail "$USAGE"; FEATURES_MD=$2; shift 2 ;;
    --expect-commands) [ $# -ge 2 ] || usage_fail "$USAGE"; EXPECT_CMDS=$2; shift 2 ;;
    --expect-features) [ $# -ge 2 ] || usage_fail "$USAGE"; EXPECT_FEATS=$2; shift 2 ;;
    --render) RENDER=yes; shift ;;
    --verbose) VERBOSE=yes; shift ;;
    --cli-bin) [ $# -ge 2 ] || usage_fail "$USAGE"; CLI_BIN=$2; CLI_FROM_ENV=no; shift 2 ;;
    -h|--help) printf '%s\n' "$USAGE"; exit 0 ;;
    *) usage_fail "$USAGE" "unknown argument: $1" ;;
  esac
done

need_tool jq "brew install jq (≥ 1.7)"
if [ "$PUBLISH" = yes ] && [ "$CLI_FROM_ENV" = yes ]; then
  fail E_PREREQ "unset NUOCAD_FAKE_CLI (a test hook), or pass --cli-bin explicitly" "a real CLI build for --publish (NUOCAD_FAKE_CLI is set)"
fi

PUBLISHED="solidcraft-commands.json solidcraft-features.json solidcraft-command-map.md solidcraft-features.md manifest.json"
if [ -n "$FROM" ]; then
  # Publish a kept snapshot: no checkout and no build, so the SHA comes from its manifest.
  [ "$PUBLISH" = yes ] || usage_fail "$USAGE" "--from works with --publish only"
  [ -z "$REPO" ] || usage_fail "$USAGE" "--from takes no --repo: the snapshot is already extracted"
  for f in $PUBLISHED; do
    [ -f "$FROM/$f" ] || fail E_PREREQ "run scripts/solidcraft-sync.sh --keep <dir> (or solidcraft-extract.sh --out <dir>) first" "$FROM/$f"
  done
  M_SHA=$(jq -r '.sha // empty' "$FROM/manifest.json")
  M_VER=$(jq -r '.extractorVersion // empty' "$FROM/manifest.json")
  M_CLI=$(jq -r '.cli // empty' "$FROM/manifest.json")
  [ "$M_VER" = "$EXTRACTOR_VERSION" ] || fail E_PREREQ "extract again: the snapshot comes from extractor version ${M_VER:-unknown}" "a snapshot from extractor version $EXTRACTOR_VERSION"
  [ "$M_CLI" = "cargo build" ] || fail E_PREREQ "extract again without --cli-bin or NUOCAD_FAKE_CLI" "a snapshot from a cargo build (this one used ${M_CLI:-an unknown CLI})"
  case "$M_SHA" in "$REV"*) ;; *) fail E_PIN_MISSING "pass the --rev the snapshot was extracted at, or extract that rev" "snapshot at ${M_SHA:-unknown} is not --rev $REV" ;; esac
  for f in solidcraft-commands.json solidcraft-features.json; do
    [ "$(jq -r '.sha // empty' "$FROM/$f")" = "$M_SHA" ] || fail E_PREREQ "extract again: $f is not from the manifest's extraction" "$FROM/$f at ${M_SHA:0:12}"
  done
  mkdir -p "$GEN"
  for f in $PUBLISHED; do cp "$FROM/$f" "$GEN/$f"; done
  printf 'published %s (extracted at %s) to docs/generated/\n' "$FROM" "${M_SHA:0:12}" >&2
  exit 0
fi

if [ "$RENDER" = yes ]; then
  [ -z "$REPO" ] || usage_fail "$USAGE" "--render takes no --repo: it reads the committed JSON"
  for f in solidcraft-commands.json solidcraft-features.json; do
    [ -f "$GEN/$f" ] || fail E_PREREQ "run scripts/solidcraft-extract.sh --repo <path> --publish first" "$GEN/$f"
  done
  render_command_map "$GEN/solidcraft-commands.json" "$GEN/solidcraft-command-map.md"
  render_features "$GEN/solidcraft-features.json" "$GEN/solidcraft-features.md"
  printf 'rendered docs/generated/solidcraft-command-map.md and solidcraft-features.md from the committed JSON\n' >&2
  exit 0
fi

[ -n "$REPO" ] || usage_fail "$USAGE" "--repo is required (or use --render)"
need_tool git "brew install git (≥ 2.40)"
need_tool python3 "brew install python (≥ 3.11)"
if [ -z "$CLI_BIN" ]; then
  need_tool cargo "curl https://sh.rustup.rs -sSf | sh"
  need_tool rustup "curl https://sh.rustup.rs -sSf | sh"
fi
need_tool shasum "part of macOS / perl; on Linux use the coreutils package"
[ -d "$REPO/.git" ] || [ -f "$REPO/.git" ] || fail E_PREREQ "pass --repo <path to a solidcraft git checkout>" "git checkout at $REPO"

if [ -z "$REV" ]; then
  if [ -f "$LEDGER" ]; then
    REV=$(jq -r '.pin // empty' "$LEDGER")
  fi
  [ -n "$REV" ] || fail E_PIN_MISSING "pass --rev <sha>, or create docs/solidcraft-port-ledger.json with a \"pin\"" "no --rev and no pin in $LEDGER"
fi
SHA=$(git -C "$REPO" rev-parse --verify --quiet "$REV^{commit}") || fail E_PIN_MISSING "fetch the revision into $REPO (git -C $REPO fetch) or pass an existing --rev" "revision $REV is not in $REPO"

TMP=$(mktemp -d "${TMPDIR:-/tmp}/solidcraft-extract.XXXXXX")
WT=""
cleanup() {
  if [ -n "$WT" ]; then
    git -C "$REPO" worktree remove --force "$WT" >/dev/null 2>&1 || true
    git -C "$REPO" worktree prune >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT
trap 'exit 143' INT TERM

if [ -z "$OUT" ]; then
  OUT=$(mktemp -d "${TMPDIR:-/tmp}/solidcraft-snapshot.XXXXXX")
fi
mkdir -p "$OUT"

# Source tree at --rev: in place when the checkout is clean and already there, otherwise a detached worktree.
HEAD_SHA=$(git -C "$REPO" rev-parse HEAD)
if [ "$HEAD_SHA" = "$SHA" ] && [ -z "$(git -C "$REPO" status --porcelain)" ]; then
  SRC=$REPO
  printf 'using %s in place (clean checkout at %s)\n' "$REPO" "${SHA:0:12}" >&2
else
  WT="$TMP/src"
  if ! git -C "$REPO" worktree add --detach "$WT" "$SHA" >"$TMP/worktree.log" 2>&1; then
    if grep -q "already" "$TMP/worktree.log"; then
      fail E_WORKTREE_EXISTS "git -C $REPO worktree remove --force $WT; git -C $REPO worktree prune" "$WT"
    fi
    cat "$TMP/worktree.log" >&2
    fail E_PREREQ "check that $REPO is a healthy git checkout" "git worktree add failed"
  fi
  SRC=$WT
  printf 'checked out %s into a throwaway worktree\n' "${SHA:0:12}" >&2
fi

# Toolchain: the rev's rust-version must be ≤ the installed rustc (skipped with --cli-bin).
REQ=$(sed -n 's/^rust-version *= *"\([0-9.]*\)".*/\1/p' "$SRC/Cargo.toml" | head -1)
HAVE=$( [ -n "$CLI_BIN" ] && printf '999.0' || rustc --version | awk '{print $2}')
ver_ge() { # $1 >= $2 on major.minor
  local a1 a2 b1 b2
  a1=${1%%.*}; a2=${1#*.}; a2=${a2%%.*}
  b1=${2%%.*}; b2=${2#*.}; b2=${b2%%.*}
  [ "$a1" -gt "$b1" ] || { [ "$a1" -eq "$b1" ] && [ "${a2:-0}" -ge "${b2:-0}" ]; }
}
if [ -n "$REQ" ] && ! ver_ge "$HAVE" "$REQ"; then
  fail E_TOOLCHAIN "rustup toolchain install $REQ && rustup default $REQ" "$HAVE" "$REQ" "${SHA:0:12}"
fi

# Build the CLI: one audited fetch (prints what it downloads), then an offline, lockfile-pinned build.
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/nuocad/solidcraft-target}"
BUILD_RC=0 # cargo's exit status; never read from the environment
if [ -n "$CLI_BIN" ]; then
  [ -x "$CLI_BIN" ] || fail E_PREREQ "pass --cli-bin <executable>" "$CLI_BIN is not executable"
  printf 'using %s instead of a cargo build\n' "$CLI_BIN" >&2
  printf '   Finished (skipped: --cli-bin)\n' > "$TMP/build.log"
else
mkdir -p "$CARGO_TARGET_DIR"
printf 'building %s at %s (CARGO_TARGET_DIR=%s)\n' "$CLI_PKG" "${SHA:0:12}" "$CARGO_TARGET_DIR" >&2
# The target dir is shared across revisions: a binary another revision left behind must never stand in
# for this one, so remove it and require cargo's own exit status as well as its "Finished" line.
rm -f "$CARGO_TARGET_DIR/debug/$CLI_PKG"
if [ "$VERBOSE" = yes ]; then
  (cd "$SRC" && cargo fetch --locked) 2>&1 | tee "$TMP/fetch.log" >&2 || true
  (cd "$SRC" && cargo build --locked --offline -p "$CLI_PKG") 2>&1 | tee "$TMP/build.log" >&2; BUILD_RC=${PIPESTATUS[0]}
else
  (cd "$SRC" && cargo fetch --locked) >"$TMP/fetch.log" 2>&1 || true
  (cd "$SRC" && cargo build --locked --offline -p "$CLI_PKG") >"$TMP/build.log" 2>&1 || BUILD_RC=$?
fi
fi
BIN="${CLI_BIN:-$CARGO_TARGET_DIR/debug/$CLI_PKG}"
if [ "$BUILD_RC" -ne 0 ] || ! grep -q "^ *Finished" "$TMP/build.log" || [ ! -x "$BIN" ]; then
  tail -20 "$TMP/build.log" >&2
  fail E_BUILD "check the cargo output above; pass --cli-package if the package was renamed at this rev, or install the rev's rust-version" "$CLI_PKG" "${SHA:0:12}"
fi

# Registry.
if ! (cd "$SRC" && "$BIN" commands) >"$TMP/raw.json" 2>"$TMP/commands.err"; then
  cat "$TMP/commands.err" >&2
  fail E_CLI_SHAPE "run $BIN commands by hand and inspect its output" "the CLI exited non-zero"
fi
SHAPE=$(jq -r '
  if type != "array" then "top level is " + type
  elif length == 0 then "empty array"
  else (first(.[] | select((.id | type) != "string")) | "an entry without a string id: " + (keys | join(","))) //
       (first(.[] | select(.id | test("^[a-z0-9_]+(\\.[A-Za-z0-9_]+)+$") | not)) | "an id outside the dotted grammar: " + (.id | tojson)) //
       (first(.[] | select((.label | type) != "string" or (.params | type) != "string" or (.tab | type) != "string" or (.panel | type) != "string")) | "entry " + .id + " lacks a string label, params, tab or panel") //
       "ok"
  end' "$TMP/raw.json" 2>/dev/null || printf 'not JSON')
[ "$SHAPE" = ok ] || fail E_CLI_SHAPE "the registry changed shape upstream: update scripts/solidcraft-extract.sh and the guide §13" "$SHAPE"

# Source file:line per id: literal `CommandSpec::new("id"`, `planned!("id"`, or a `const CMD: &str = "id"`
# used by `CommandSpec::new(CMD`. Anything else is `source: null` with a reason.
(cd "$SRC" && grep -rn -E 'CommandSpec::new\("[^"]+"|planned!\("[^"]+"' crates/engine/src --include='*.rs' \
  | sed -E 's/^([^:]+):([0-9]+):.*(CommandSpec::new|planned!)\("([^"]+)".*/\4\t\1:\2\tliteral/' ) > "$TMP/index.tsv" || true
(cd "$SRC" && grep -rn -E 'const CMD: &str = "[^"]+"' crates/engine/src --include='*.rs' \
  | sed -E 's/^([^:]+):([0-9]+):.*"([^"]+)".*/\3\t\1:\2\tconstant/' ) > "$TMP/consts.tsv" || true
# A constant counts only when the same file registers with CommandSpec::new(CMD.
while IFS=$'\t' read -r id loc kind; do
  f=${loc%%:*}
  if grep -q 'CommandSpec::new(CMD' "$SRC/$f" 2>/dev/null; then
    printf '%s\t%s\t%s\n' "$id" "$loc" "$kind"
  fi
done < "$TMP/consts.tsv" >> "$TMP/index.tsv"
jq -R 'split("\t") | {key: .[0], value: {source: .[1], how: .[2]}}' "$TMP/index.tsv" | jq -s 'from_entries' > "$TMP/index.json"

jq --arg sha "$SHA" --arg rev "$REV" --slurpfile idx "$TMP/index.json" '
  ($idx[0]) as $i
  | {sha: $sha, rev: $rev,
     commands: [.[] | . + {
       planned: (.planned // null),
       source: ($i[.id].source // null),
       sourceNote: (if $i[.id] then null else "registered through code the extractor does not index (not a literal, planned! or const CMD)" end)
     }]}
' "$TMP/raw.json" > "$OUT/solidcraft-commands.json"
CMD_COUNT=$(jq '.commands | length' "$OUT/solidcraft-commands.json")
PLANNED=$(jq '[.commands[] | select(.planned != null)] | length' "$OUT/solidcraft-commands.json")
NO_SOURCE=$(jq '[.commands[] | select(.source == null)] | length' "$OUT/solidcraft-commands.json")

# Features.
[ -f "$SRC/$FEATURES_FILE" ] || fail E_ENUM_NOT_FOUND "pass --features-file <path> (the enum moved?); ask a human before changing the ledger" "FeatureKind" "$FEATURES_FILE at ${SHA:0:12}"
python3 -I "$HERE/lib/parse_feature_kinds.py" --file "$SRC/$FEATURES_FILE" --out "$TMP/features.json"
jq --arg sha "$SHA" --arg file "$FEATURES_FILE" '. + {sha: $sha, file: $file}' "$TMP/features.json" > "$OUT/solidcraft-features.json"
FEAT_COUNT=$(jq '.variantCount' "$OUT/solidcraft-features.json")

# Upstream's own features page, for the manifest (its row count should equal the registry).
MD_ROWS=null
if [ -f "$SRC/$FEATURES_MD" ]; then
  MD_ROWS=$(grep -c -E '^\| .*\| `[a-z_]+\.[a-z_.0-9]+` \|' "$SRC/$FEATURES_MD" || true)
  if [ "$MD_ROWS" != "$CMD_COUNT" ]; then
    printf 'note: %s has %s command rows, the registry %s (upstream page may lag; the registry is the truth)\n' "$FEATURES_MD" "$MD_ROWS" "$CMD_COUNT" >&2
  fi
fi

if [ -n "$EXPECT_CMDS" ] && [ "$EXPECT_CMDS" != "$CMD_COUNT" ]; then
  fail E_COUNT_MISMATCH "upstream added or removed commands: run scripts/solidcraft-sync.sh, then update the expectation" "commands" "$EXPECT_CMDS" "$CMD_COUNT"
fi
if [ -n "$EXPECT_FEATS" ] && [ "$EXPECT_FEATS" != "$FEAT_COUNT" ]; then
  fail E_COUNT_MISMATCH "upstream changed FeatureKind: run scripts/solidcraft-sync.sh, then update the expectation" "features" "$EXPECT_FEATS" "$FEAT_COUNT"
fi

render_command_map "$OUT/solidcraft-commands.json" "$OUT/solidcraft-command-map.md"
render_features "$OUT/solidcraft-features.json" "$OUT/solidcraft-features.md"

# Manifest: what was read, hashed, so a later run can tell whether the inputs changed. Written last: a
# snapshot with a manifest is complete (sync --keep reuses it, --publish --from publishes it).
sha256() { shasum -a 256 "$1" | awk '{print $1}'; }
jq -n --arg sha "$SHA" --arg rev "$REV" --arg ver "$EXTRACTOR_VERSION" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg pkg "$CLI_PKG" --arg cli "$([ -n "$CLI_BIN" ] && printf stub || printf 'cargo build')" --arg rustv "$REQ" --arg ff "$FEATURES_FILE" --arg fmd "$FEATURES_MD" \
  --argjson cmds "$CMD_COUNT" --argjson planned "$PLANNED" --argjson nosrc "$NO_SOURCE" --argjson feats "$FEAT_COUNT" --argjson mdrows "$MD_ROWS" \
  --arg h_ff "$(sha256 "$SRC/$FEATURES_FILE")" --arg h_cargo "$(sha256 "$SRC/Cargo.toml")" --arg h_lock "$(sha256 "$SRC/Cargo.lock")" \
  --arg h_raw "$(sha256 "$TMP/raw.json")" '
  {sha: $sha, rev: $rev, extractorVersion: ($ver | tonumber), extractedAt: $at, cliPackage: $pkg, cli: $cli, rustVersion: $rustv,
   commandCount: $cmds, plannedCount: $planned, sourceNullCount: $nosrc, featureCount: $feats,
   featuresFile: $ff, featuresMd: $fmd, featuresMdRows: $mdrows,
   sources: {($ff): $h_ff, "Cargo.toml": $h_cargo, "Cargo.lock": $h_lock, "solidcraft-cli commands": $h_raw}}
' > "$OUT/manifest.json"


if [ "$PUBLISH" = yes ]; then
  mkdir -p "$GEN"
  for f in $PUBLISHED; do
    cp "$OUT/$f" "$GEN/$f"
  done
  printf 'published to docs/generated/\n' >&2
fi

printf 'extracted %s commands (%s planned, %s without a source line), %s feature variants at %s → %s\n' \
  "$CMD_COUNT" "$PLANNED" "$NO_SOURCE" "$FEAT_COUNT" "${SHA:0:12}" "$OUT" >&2
printf '%s\n' "$OUT"

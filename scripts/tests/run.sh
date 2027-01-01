#!/usr/bin/env bash
# Negative fixtures (plan §9): each case runs a script against a fake upstream checkout (fake-repo.sh)
# or a scratch copy of the repo's docs, and asserts an exit code and a substring of stderr. No cargo,
# no network. Prints one line per case; exit 1 when any case fails.
#
#   scripts/tests/run.sh              every case: the parts below at the same time (scripts/lib/parts.sh)
#   scripts/tests/run.sh --part <i>   the cases of one part
#
# A part is a stretch of this file, `elif part <i>; then` to the next. It has a $TMP and a fake checkout of its own and
# sees no variable or file of another part, so what several parts need is a function before the first one. A new section
# goes into the part it fits; one that takes long may become a part of its own, with the next number.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
S="$ROOT/scripts"
PARTS=$(grep -cE '^(el)?if part [0-9]' "$HERE/run.sh")
CORES=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)
if [ $# -eq 0 ]; then
  # The checks look for some files from the repository's root (tsx, for scripts/electron-package.ts).
  cd "$ROOT"
  TMP=$(mktemp -d "${TMPDIR:-/tmp}/nuocad-fixtures.XXXXXX")
  # shellcheck source=../lib/parts.sh
  . "$S/lib/parts.sh"
  trap 'rm -rf "$TMP"' EXIT
  # HUP, when the terminal closes: without it the parts would run on by themselves.
  trap 'stop_parts; exit 129' HUP
  trap 'stop_parts; exit 130' INT
  trap 'stop_parts; exit 143' TERM
  # A processor stays free for the cases a part runs in the background; most parts wait on one process at a time.
  run_parts "$TMP" "$PARTS" "$((CORES > 2 ? CORES - 1 : 1))" "$HERE/run.sh" || exit 1
  exit 0
fi
PART=${2:-}
{ [ "$1" = --part ] && [[ $PART =~ ^[1-9][0-9]?$ ]] && [ "$PART" -le "$PARTS" ]; } || { echo "usage: scripts/tests/run.sh [--part <1 to $PARTS>]" >&2; exit 2; }
part() { [ "$PART" = "$1" ]; }
# No signature on the fixtures' commits, whatever the user's git does: gpg-agent runs out of memory when parts sign at once.
for key in commit.gpgsign tag.gpgsign; do
  export GIT_CONFIG_COUNT=$((${GIT_CONFIG_COUNT:-0} + 1))
  export "GIT_CONFIG_KEY_$((GIT_CONFIG_COUNT - 1))=$key" "GIT_CONFIG_VALUE_$((GIT_CONFIG_COUNT - 1))=false"
done
cd "$ROOT"
# Always a folder made here, as it is deleted at the end.
TMP=$(mktemp -d "${3:-${TMPDIR:-/tmp}}/nuocad-fixtures.XXXXXX")
# An early end waits for the background cases (expect_later): they still write below $TMP. The fake app of the capture cases,
# in a process group of its own, ends by itself when its folder is gone.
trap 'trap "" HUP INT TERM; wait; rm -rf "$TMP"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
PASS=0 FAIL=0

# expect <name> <expected-exit> <stderr-substring> -- command...
expect() {
  local name=$1 want=$2 needle=$3; shift 3; [ "$1" = "--" ] && shift
  local err="$TMP/$RANDOM.err" got=0
  "$@" >"$TMP/out" 2>"$err" || got=$?
  if [ "$got" = "$want" ] && { [ -z "$needle" ] || grep -q -- "$needle" "$err" "$TMP/out"; }; then
    PASS=$((PASS + 1)); printf '  ok   %s\n' "$name" >&2
  else
    FAIL=$((FAIL + 1)); printf '  FAIL %s: exit %s (want %s)%s\n' "$name" "$got" "$want" "${needle:+, looked for \"$needle\"}" >&2
    sed 's/^/       | /' "$err" | head -12 >&2
  fi
}

# expect_later <as expect>: the case in the background, at most three at a time (the other parts run as well), for a case
# nothing after it reads or changes a file of (the doc checks, each about 1.5 s on a scratch copy of its own).
# settle_later waits for them, prints their lines in order and counts them.
LATER=0 LATER_MAX=$((CORES / 4))
[ "$LATER_MAX" -le 3 ] || LATER_MAX=3
[ "$LATER_MAX" -ge 1 ] || LATER_MAX=1
expect_later() {
  while [ "$(jobs -rp | wc -l)" -ge "$LATER_MAX" ]; do sleep 0.05; done
  LATER=$((LATER + 1))
  mkdir -p "$TMP/later/$LATER"
  # Its own $TMP (expect's output files) and no trap: the script's would delete everything when the case ends. The file
  # `done` is written only by a case that ran to its end.
  ( trap - EXIT INT TERM; TMP="$TMP/later/$LATER" PASS=0 FAIL=0; expect "$@" 2>"$TMP/log"; echo "$PASS $FAIL" > "$TMP/done" ) &
}
settle_later() {
  local i=0 counts
  wait
  while [ "$i" -lt "$LATER" ]; do
    i=$((i + 1))
    cat "$TMP/later/$i/log" >&2 || true
    if counts=$(cat "$TMP/later/$i/done" 2>/dev/null); then PASS=$((PASS + ${counts% *})) FAIL=$((FAIL + ${counts#* }))
    else FAIL=$((FAIL + 1)); printf '  FAIL background case %s did not finish\n' "$i" >&2; fi
  done
  LATER=0
  rm -rf "$TMP/later"
}

# A scratch copy of the repo's demos, docs, scripts and spec so checks that render or diff never touch the checkout.
# macOS copies on write (cp -c), which takes less than half the time; other systems' cp has no such flag.
COPY="cp -R"
if cp -c "$HERE/run.sh" "$TMP/clone" 2>/dev/null; then COPY="cp -cR"; fi
rm -f "$TMP/clone"
scratch() {
  local d="$TMP/scratch-$1"
  mkdir -p "$d"
  $COPY "$ROOT/demos" "$ROOT/docs" "$ROOT/listings" "$ROOT/plugins" "$ROOT/scripts" "$ROOT/spec" "$ROOT/src" "$ROOT/tests" "$d/"
  ln -s "$ROOT/node_modules" "$d/node_modules"
  cp "$ROOT/README.md" "$ROOT/ATTRIBUTION.md" "$ROOT/CHANGELOG.md" "$ROOT/TODOS.md" "$ROOT/LICENSE" "$ROOT/NOTICE" \
    "$ROOT/CLA.md" "$ROOT/CONTRIBUTING.md" "$ROOT/AGENTS.md" "$ROOT/package.json" "$d/"
  mkdir "$d/kernel" && cp "$ROOT/kernel/README.md" "$d/kernel/" # README.md links to it
  printf '%s' "$d"
}

FAKE="$TMP/fake"
CLI=$("$HERE/fake-repo.sh" "$FAKE")
SHA=$(git -C "$FAKE" rev-parse HEAD)

# What more than one part needs. The fake checkout moves on twice: HEAD2 renames inspect.silhouette → inspect.outline, adds
# a key to solid.extrude's params and touches features.rs; HEAD3 rewords sketch.create's params doc without changing its
# keys: wording-only, not a type-level change.
upstream_renames() {
  sed -i.bak 's/inspect.silhouette/inspect.outline/' "$FAKE/bin/solidcraft-cli" "$FAKE/crates/engine/src/cmd/features.rs" && rm -f "$FAKE/bin/solidcraft-cli.bak" "$FAKE/crates/engine/src/cmd/features.rs.bak"
  sed -i.bak 's/distance: expr; sketch?: id/distance: expr; taper?: angle; sketch?: id/' "$FAKE/bin/solidcraft-cli" && rm -f "$FAKE/bin/solidcraft-cli.bak"
  git -C "$FAKE" commit -q -am "fixture: rename and a new key"
  HEAD2=$(git -C "$FAKE" rev-parse HEAD)
}
upstream_rewords() {
  sed -i.bak 's/plane: XY|XZ|YZ; name?/plane: XY|XZ|YZ (named); name?/' "$FAKE/bin/solidcraft-cli" && rm -f "$FAKE/bin/solidcraft-cli.bak"
  git -C "$FAKE" commit -q -am "fixture: reword a params doc"
  HEAD3=$(git -C "$FAKE" rev-parse HEAD)
}
# A CLI that always fails: a run that passes with it extracted nothing.
failing_cli() { printf '#!/bin/sh\nexit 1\n' > "$TMP/failing-cli"; chmod +x "$TMP/failing-cli"; }
# Crafted snapshots for catalogue_diff in $CD, base and head, with a ledger; rledger.json renames solid.fillet.
catalogue_snapshots() {
CD="$TMP/catdiff"; mkdir -p "$CD/base" "$CD/head"
cat > "$CD/ledger.json" <<'EOF'
{"scope": {"ids": ["solid.extrude", "solid.fillet"], "prefixes": ["sketch."], "exclude": ["sketch.legacy"], "featureKinds": ["Extrude", "Fillet", "Sketch"]},
 "renames": {"solid.chamfer_old": "solid.chamfer"},
 "units": [{"kind": "command", "id": "solid.extrude", "status": "ported"}, {"kind": "command", "id": "sketch.create", "status": "not_started"},
           {"kind": "featureKind", "id": "Extrude", "status": "reconciled"}, {"kind": "featureKind", "id": "Sketch", "status": "ported"}]}
EOF
cat > "$CD/base/solidcraft-commands.json" <<'EOF'
{"commands": [
 {"id": "solid.extrude", "label": "Extrude", "tab": "SOLID", "panel": "CREATE", "params": "distance: expr; sketch?: id"},
 {"id": "solid.fillet", "label": "Fillet", "tab": "SOLID", "panel": "MODIFY", "params": "edges: [refs]; radius: expr"},
 {"id": "solid.chamfer_old", "label": "Chamfer", "tab": "SOLID", "panel": "MODIFY", "params": "distance: expr"},
 {"id": "sketch.create", "label": "Create Sketch", "tab": "SKETCH", "panel": "CREATE", "params": "plane: XY|XZ|YZ"},
 {"id": "sketch.legacy", "label": "Legacy", "tab": "", "panel": "", "params": ""},
 {"id": "inspect.x", "label": "X", "tab": "", "panel": "", "params": ""}]}
EOF
cat > "$CD/head/solidcraft-commands.json" <<'EOF'
{"commands": [
 {"id": "solid.extrude", "label": "Extrude", "tab": "SOLID", "panel": "CREATE", "params": "distance: expr; taper?: deg; sketch?: id"},
 {"id": "solid.chamfer", "label": "Chamfer", "tab": "SOLID", "panel": "MODIFY", "params": "distance: expr"},
 {"id": "sketch.create", "label": "Create Sketch", "tab": "SKETCH", "panel": "CREATE", "params": "plane: XY|XZ|YZ (named)"}]}
EOF
cat > "$CD/base/solidcraft-features.json" <<'EOF'
{"variants": [{"name": "Extrude", "fields": [{"name": "sketch", "type": "SketchId"}, {"name": "extent", "type": "Extent"}]},
              {"name": "Fillet", "fields": [{"name": "edges", "type": "Vec<EdgeRef>"}]},
              {"name": "Sketch", "fields": [{"name": "plane", "type": "PlaneRef"}]}, {"name": "Loft", "fields": []}]}
EOF
cat > "$CD/head/solidcraft-features.json" <<'EOF'
{"variants": [{"name": "Extrude", "fields": [{"name": "sketch", "type": "SketchId"}, {"name": "extent", "type": "ExtentV2"}, {"name": "taper", "type": "Angle"}]},
              {"name": "Sketch", "fields": [{"name": "plane", "type": "PlaneRef"}]}, {"name": "Revolve", "fields": []}]}
EOF
jq '.renames = {"solid.fillet": "solid.round"} | .units += [{"kind": "command", "id": "solid.fillet", "status": "ported"}]' "$CD/ledger.json" > "$CD/rledger.json"
# A second head, where that id is renamed and gains a params key.
jq '.commands |= map(if .id == "solid.fillet" then .id = "solid.round" | .params = "edges: [refs]; radius: expr; setback?: expr" else . end)' "$CD/base/solidcraft-commands.json" > "$CD/rn.json"
mkdir -p "$CD/rh"; mv "$CD/rn.json" "$CD/rh/solidcraft-commands.json"; cp "$CD/base/solidcraft-features.json" "$CD/rh/"
}

if part 1; then
# --- D8 extract against the fake repo (stub CLI, no cargo) ---------------------------------------------
expect "extract: --help exits 0" 0 "usage:" -- "$S/solidcraft-extract.sh" --help
expect "extract: unknown flag exits 2 with usage" 2 "usage:" -- "$S/solidcraft-extract.sh" --bogus
expect "extract: stub registry, 7 commands, 3 variants" 0 "extracted 7 commands (1 planned, 0 without a source line), 3 feature variants" -- "$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --cli-bin "$CLI" --out "$TMP/snap"
expect "extract: const CMD id has a source line" 0 "" -- sh -c "jq -e '.commands[] | select(.id==\"inspect.silhouette\") | .source | test(\"features.rs:1\")' '$TMP/snap/solidcraft-commands.json' >/dev/null"
expect "extract: E_COUNT_MISMATCH on a wrong expectation" 1 "E_COUNT_MISMATCH" -- "$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --cli-bin "$CLI" --out "$TMP/snap2" --expect-commands 99
expect "extract: E_ENUM_NOT_FOUND when the features file is wrong" 1 "E_ENUM_NOT_FOUND" -- "$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --cli-bin "$CLI" --out "$TMP/snap3" --features-file crates/doc/src/nope.rs
expect "extract: E_PIN_MISSING for an unknown rev" 2 "E_PIN_MISSING" -- "$S/solidcraft-extract.sh" --repo "$FAKE" --rev deadbeef --cli-bin "$CLI" --out "$TMP/snap4"
# worktree path: a dirty checkout forces the worktree branch; the trap removes it afterwards
printf 'dirty\n' >> "$FAKE/README.fixture"
expect "extract: dirty checkout → throwaway worktree, cleaned up" 0 "checked out" -- "$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --cli-bin "$CLI" --out "$TMP/snap5"
expect "extract: no worktree left behind" 0 "" -- sh -c "test \$(git -C '$FAKE' worktree list | wc -l) -eq 1"
# E_WORKTREE_EXISTS has no fixture: the worktree path sits under a fresh mktemp directory, so a collision
# cannot be arranged from outside the script; the branch stays as a guard.
rm -f "$FAKE/README.fixture"
# kill -TERM during extraction: the trap must still remove the worktree
cat > "$TMP/slow-cli" <<'EOF'
#!/usr/bin/env bash
sleep 5; echo '[]'
EOF
chmod +x "$TMP/slow-cli"
( printf 'dirty\n' >> "$FAKE/README.fixture"; "$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --cli-bin "$TMP/slow-cli" --out "$TMP/snap6" & echo $! > "$TMP/pid"; wait ) >/dev/null 2>&1 &
SAW_WT=no
for _ in $(seq 1 20); do [ -f "$TMP/pid" ] && [ "$(git -C "$FAKE" worktree list | wc -l)" -gt 1 ] && { SAW_WT=yes; break; }; sleep 0.25; done
if [ -f "$TMP/pid" ]; then kill -TERM "$(cat "$TMP/pid")" 2>/dev/null || true; fi
# bash runs a trapped signal's handler only after the foreground child (the 5 s stub) exits: wait for the process to go.
for _ in $(seq 1 40); do kill -0 "$(cat "$TMP/pid" 2>/dev/null || echo 0)" 2>/dev/null || break; sleep 0.25; done
rm -f "$FAKE/README.fixture"
expect "extract: the worktree existed when TERM was sent" 0 "" -- test "$SAW_WT" = yes
expect "extract: TERM mid-run leaves no worktree" 0 "" -- sh -c "test \$(git -C '$FAKE' worktree list | wc -l) -eq 1"

# --- enum parser --------------------------------------------------------------------------------------
printf 'pub enum FeatureKind {\n    A {\n        x: u8,\n' > "$TMP/unbalanced.rs"
expect "parse_feature_kinds: E_ENUM_PARSE on an unbalanced brace" 1 "E_ENUM_PARSE" -- python3 -I "$S/lib/parse_feature_kinds.py" --file "$TMP/unbalanced.rs"
printf '#[weird]\npub enum FeatureKind {\n    A { x: u8 },\n}\n' > "$TMP/attr.rs"
expect "parse_feature_kinds: E_ENUM_PARSE on an unknown attribute" 1 "unknown attribute" -- python3 -I "$S/lib/parse_feature_kinds.py" --file "$TMP/attr.rs"
printf "#[allow(clippy::x)] // serde's signature\npub enum FeatureKind {\n    A { x: u8 },\n}\n" > "$TMP/attr-comment.rs"
expect "parse_feature_kinds: an attribute with a comment behind it is read" 0 "" -- sh -c "python3 -I '$S/lib/parse_feature_kinds.py' --file '$TMP/attr-comment.rs' | jq -e '(.variants | map(.name)) == [\"A\"]' >/dev/null"
# Value: protects=a one-line struct variant keeps its fields and their types join the closure; fails_when=the
# parser drops fields of `Name { a: T, b: U },` (it did for PlaneRef, ProfileSel and AxisRef at the pin);
# why_new=every fixture variant spanned several lines; seam=none; no_claim=shapes the line parser does not support.
printf 'pub enum FeatureKind {\n    A { base: Box<Inner>, d: Expr },\n}\npub struct Inner {\n    pub x: u8,\n}\n' > "$TMP/inline.rs"
expect "parse_feature_kinds: one-line variant keeps its fields and their types" 0 "" -- sh -c "python3 -I '$S/lib/parse_feature_kinds.py' --file '$TMP/inline.rs' | jq -e '(.variants[0].fields | map(.name)) == [\"base\", \"d\"] and (.types | has(\"Inner\"))' >/dev/null"

# --- D10 doc checks on scratch copies -----------------------------------------------------------------
D=$(scratch clean)
git -C "$ROOT" status --porcelain > "$TMP/status.before"
expect "check-port-docs: clean copy passes" 0 "all checks passed" -- "$S/check-port-docs.sh" --root "$D" --quiet
git -C "$ROOT" status --porcelain > "$TMP/status.after"
D=$(scratch typo); printf '\nThe command `sketch.rectangel.two_point` is wrong.\n' >> "$D/docs/cad-api.md"
expect_later "check-port-docs: namespace typo → E_UNKNOWN_ID with nearest" 1 'nearest: "sketch.rectangle.two_point"' -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch prefix); printf '\nAll of `sketch.constraint.*` and none of `sketch.nothing.*`.\n' >> "$D/docs/cad-api.md"
expect_later "check-port-docs: prefix rule passes a real prefix, fails a bogus one" 1 'no catalogue id has the prefix "sketch.nothing."' -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch allow); printf '\nUpstream names it `control.pending`.\n' >> "$D/docs/cad-api.md"
expect_later "check-port-docs: allowlisted upstream name passes" 0 "all checks passed" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch frag); printf '\nSee [the runbook](solidcraft-porting-guide.md#no-such-heading).\n' >> "$D/docs/cad-api.md"
expect_later "check-port-docs: broken #fragment → E_BROKEN_LINK" 1 "E_BROKEN_LINK" -- "$S/check-port-docs.sh" --root "$D" --quiet
# A plan the plans index does not list: AGENTS.md sends every planner to docs/plans/README.md first, so an unlisted plan
# is one nobody extends.
D=$(scratch unindexed); printf '# A plan\n' > "$D/docs/plans/2099-01-01-unindexed.md"
expect_later "check-port-docs: a plan missing from the plans index → E_BROKEN_LINK" 1 "2099-01-01-unindexed.md has no line in docs/plans/README.md" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch stale); printf '\nedited by hand\n' >> "$D/docs/generated/solidcraft-features.md"
expect_later "check-port-docs: hand-edited render → E_STALE_RENDER" 1 "E_STALE_RENDER" -- "$S/check-port-docs.sh" --root "$D" --quiet
expect "check-port-docs: never writes into the checkout" 0 "" -- diff -q "$TMP/status.before" "$TMP/status.after"
D=$(scratch dup); jq '.entries["sketch.finish"].toolName = "sketch_create" | .entries["sketch.finish"].authored = true' "$D/docs/cad-catalogue.overlay.json" > "$D/o.json" && mv "$D/o.json" "$D/docs/cad-catalogue.overlay.json"
expect_later "check-port-docs: duplicate toolName → E_OVERLAY" 1 "duplicate toolName" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch kinds); jq '.scope.featureKinds += ["Unicorn"]' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect_later "check-port-docs: featureKinds mismatch → E_FEATUREKINDS" 1 "E_FEATUREKINDS" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch manifest); jq '.pin = "0000000000000000000000000000000000000000"' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect_later "check-port-docs: pin ≠ manifest → E_MANIFEST" 1 "E_MANIFEST" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch discipline); jq '.units |= map(if .status == "ported" then .lastReconciled = null else . end)' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect_later "check-port-docs: ported row without lastReconciled → E_LEDGER_DISCIPLINE" 1 "E_LEDGER_DISCIPLINE" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch schema); jq '.units[0].status = "done"' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect_later "check-port-docs: bad status → E_LEDGER_SCHEMA" 1 "E_LEDGER_SCHEMA" -- "$S/check-port-docs.sh" --root "$D" --quiet
# check-port-docs sources errors.sh from its own directory, so a code added to the scratch copy's errors.sh
# reaches the used-code scan only; the anchor check itself is the #### E_NETWORK case further down.
D=$(scratch unanchored); python3 -I - "$D/scripts/lib/errors.sh" <<'PY'
import sys; p=sys.argv[1]; s=open(p).read(); s=s.replace("E_NETWORK|3|e_network|network error: %s", "E_IMAGINARY|1|e_imaginary|made up %s\nE_NETWORK|3|e_network|network error: %s"); open(p,'w').write(s)
PY
expect_later "check-port-docs: code used by a script but not registered → E_CODE_UNANCHORED" 1 "E_IMAGINARY is used by a script but not defined" -- "$S/check-port-docs.sh" --root "$D" --quiet

elif part 2; then
# --- batch validation ------------------------------------------------------------------------------------
jq '.steps[1].params.sketch = {"$ref": "#/steps/4/result/feature"}' "$ROOT/spec/examples/plate.batch.json" > "$TMP/fwd.json"
expect "validate-batch: forward \$ref rejected" 1 "forward reference" -- bun "$S/lib/validate-batch.ts" "$TMP/fwd.json"
jq '.steps += [{"command":"inspect.measure","params":{},"intent":"x"}]' "$ROOT/spec/examples/plate.batch.json" > "$TMP/ro.json"
expect "validate-batch: read-only step rejected" 1 "not batchable" -- bun "$S/lib/validate-batch.ts" "$TMP/ro.json"
# Value: protects=the batch envelope rules (operationId, expected_revision, non-empty steps, well-formed $ref,
# a step intent) and the ledger discipline rules the schema cannot express; fails_when=one of those checks is
# dropped; why_new=no case reached them; seam=none; no_claim=none beyond protects.
for c in 'del(.operationId)@@operationId must be a non-empty string' 'del(.expected_revision)@@expected_revision is required' '.steps = []@@steps must be a non-empty array' '.steps[1].params.sketch = {"$ref": "#/bogus"}@@malformed $ref' '.steps[0].intent = ""@@intent must be a non-empty sentence'; do
  jq "${c%%@@*}" "$ROOT/spec/examples/plate.batch.json" > "$TMP/env.json"
  expect "validate-batch: ${c%%@@*} rejected" 1 "${c#*@@}" -- bun "$S/lib/validate-batch.ts" "$TMP/env.json"
done
for c in '(.units[] | select(.status == "ported")) |= (.target = null)@@needs a target' '(.units[] | select(.status == "ported")) |= (.target = "docs/nope.md")@@target docs/nope.md does not exist' '.units[0] |= (.status = "dropped" | .notes = "")@@a dropped row needs a note'; do
  jq "${c%%@@*}" "$ROOT/docs/solidcraft-port-ledger.json" > "$TMP/ledger.json"
  expect "validate-ledger: ${c#*@@}" 1 "${c#*@@}" -- bun "$S/lib/validate-ledger.ts" "$TMP/ledger.json" --root "$ROOT"
done

# Value: protects=history and camera commands are refused inside a batch, and gen-catalogue never drops a
# hand-written overlay entry silently: a rename in the ledger carries it, anything else stops the run;
# fails_when=batchable is derived from effects alone again, or the drop guard / rename carry is removed;
# why_new=edit.undo was batchable and a rename deleted authored fields without a message; seam=none;
# no_claim=renames the ledger does not record (they stop the run by design).
jq '.steps += [{"command":"edit.undo","params":{},"intent":"undo inside a batch"}]' "$ROOT/spec/examples/plate.batch.json" > "$TMP/undo.json"
expect "validate-batch: edit.undo in a batch rejected" 1 "edit.undo is not batchable" -- bun "$S/lib/validate-batch.ts" "$TMP/undo.json"
D=$(scratch drop); jq '.scope.exclude += ["solid.fillet"]' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect "gen-catalogue: an authored entry leaving the scope stops the run" 1 "authored overlay entry solid.fillet is no longer in scope" -- bun "$D/scripts/gen-catalogue.ts" --check
expect "gen-catalogue: --allow-drop lets it go" 0 "" -- bun "$D/scripts/gen-catalogue.ts" --allow-drop
D=$(scratch carry)
jq '(.commands[] | select(.id == "solid.fillet") | .id) = "solid.round"' "$D/docs/generated/solidcraft-commands.json" > "$D/c.json" && mv "$D/c.json" "$D/docs/generated/solidcraft-commands.json"
jq '.renames = {"solid.fillet": "solid.round"} | .scope.ids = ((.scope.ids - ["solid.fillet"]) + ["solid.round"])' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect "gen-catalogue: a ledger rename carries the authored entry" 0 "carried authored entry solid.fillet → solid.round" -- bun "$D/scripts/gen-catalogue.ts"
expect "gen-catalogue: the carried entry keeps its schema and notes the rename" 0 "" -- jq -e '.entries["solid.round"] | .authored and .paramsSchema != null and (.note | test("renamed upstream from solid.fillet"))' "$D/docs/cad-catalogue.overlay.json"
# Value: protects=a registry command's overlay fields are generated from its definition in src/ops/commands/, so a
# hand edit of one is stale (docs/plans/2026-11-21-agent-interface.md, stage 1, criterion 4); fails_when=the generator
# keeps a hand-edited schema for a registry entry (as it keeps an authored one); why_new=the registry is new; seam=none;
# no_claim=that the definitions themselves are right (tests/registry.test.ts).
D=$(scratch registry); jq '.entries["sketch.solve"].paramsSchema.properties.sketch.maxLength = 7' "$D/docs/cad-catalogue.overlay.json" > "$D/o.json" && mv "$D/o.json" "$D/docs/cad-catalogue.overlay.json"
expect "gen-catalogue: a hand edit of a registry entry's schema is stale" 1 "stale: docs/cad-catalogue.overlay.json" -- bun "$D/scripts/gen-catalogue.ts" --check
# No command implemented by hand reaches describe_command without a summary or a params schema, and a changed one
# reaches it.
D=$(scratch nosummary); jq 'del(.entries["solid.hole"].summary)' "$D/docs/cad-catalogue.overlay.json" > "$D/o.json" && mv "$D/o.json" "$D/docs/cad-catalogue.overlay.json"
bun "$D/scripts/gen-catalogue.ts" 2>/dev/null
expect "gen-catalogue: a command implemented by hand without a summary fails the check" 1 "solid.hole is implemented by hand, but its entry in docs/cad-catalogue.overlay.json has no summary" -- bun "$D/scripts/gen-catalogue.ts" --check
D=$(scratch docstale); jq '.entries["solid.hole"].summary = "Drills."' "$D/docs/cad-catalogue.overlay.json" > "$D/o.json" && mv "$D/o.json" "$D/docs/cad-catalogue.overlay.json"
expect "gen-catalogue: a changed summary makes describe_command's file stale" 1 "stale: src/runtime/generated/command-docs.json" -- bun "$D/scripts/gen-catalogue.ts" --check
# A row's source line follows the pin when its file is the pin's; a source a human pointed at another file stays.
D=$(scratch srcline); jq '(.units[] | select(.id == "body.rename") | .source) |= sub(":[0-9]+$"; ":1")' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect "gen-ledger-units: a stale source line makes the ledger stale" 1 "ledger is stale" -- bun "$D/scripts/gen-ledger-units.ts" --check
D=$(scratch srcfile); jq '(.units[] | select(.id == "body.rename") | .source) = "crates/engine/src/cmd/elsewhere.rs:7"' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect "gen-ledger-units: a source in another file is left as it is" 0 "no change" -- bun "$D/scripts/gen-ledger-units.ts" --check
D=$(scratch srcwrite); jq '(.units[] | select(.id == "body.rename") | .source) |= sub(":[0-9]+$"; ":1")' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect "gen-ledger-units: the stale line is counted and written" 0 "1 source lines moved" -- bun "$D/scripts/gen-ledger-units.ts"
expect "gen-ledger-units: the written line is the pin's" 0 "" -- jq -e --slurpfile c "$D/docs/generated/solidcraft-commands.json" '(.units[] | select(.id == "body.rename") | .source) == ($c[0].commands[] | select(.id == "body.rename") | .source)' "$D/docs/solidcraft-port-ledger.json"
D=$(scratch fkline); jq '(.units[] | select(.kind == "featureKind" and .id == "Box") | .source) |= sub(":[0-9]+$"; ":1")' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect "gen-ledger-units: a feature kind's stale line makes the ledger stale" 1 "ledger is stale" -- bun "$D/scripts/gen-ledger-units.ts" --check
D=$(scratch mcptut); printf '\n// stale\n' >> "$D/src/ui/generated/mcp-tutorial.ts"
expect_later "check-port-docs: stale mcp-tutorial render → E_STALE_RENDER" 1 "E_STALE_RENDER" -- "$S/check-port-docs.sh" --root "$D" --quiet

# --- the sketch solver's lane (no cargo: the pin is checked before it is looked for) -----------------------
D=$(scratch kspin); mkdir -p "$D/kernel/sketch"; cp "$ROOT/kernel/sketch/Cargo.toml" "$D/kernel/sketch/"
jq '.pin = "0000000000000000000000000000000000000000"' "$ROOT/docs/solidcraft-port-ledger.json" > "$D/docs/solidcraft-port-ledger.json"
expect "lane-sketch: a crate at another commit than the ledger's pin" 1 "not at the ledger's pin" -- "$D/scripts/kernel/lane-sketch.sh" --build-only

# --- upstream's source with NuoCAD's patches, from a small repository in upstream's place (no network) ------
UP="$TMP/solver-upstream"; git init -q "$UP"; mkdir -p "$UP/crates/sketch"; printf 'one\ntwo\nthree\n' > "$UP/crates/sketch/lib.rs"
printf '[workspace.dependencies]\nsolidcraft-kernel = { path = "crates/kernel" }\n' > "$UP/Cargo.toml"
upstream_commit() { git -C "$UP" add -A && git -C "$UP" -c user.name=f -c user.email=f@example.com commit -qm "$1" && git -C "$UP" rev-parse HEAD; }
ONE=$(upstream_commit one)
sed -i.bak 's/two/2/' "$UP/crates/sketch/lib.rs" && rm "$UP/crates/sketch/lib.rs.bak"; git -C "$UP" diff > "$TMP/two.patch"; TWO=$(upstream_commit "the fix is in")
printf 'other\n' > "$UP/crates/sketch/lib.rs"; THREE=$(upstream_commit "the code went")
D=$(scratch solversource); mkdir -p "$D/kernel/sketch/patches"
solver_at() { printf '[dependencies]\nsolidcraft-sketch = { git = "file://%s", rev = "%s", default-features = false }\n' "$UP" "$1" > "$D/kernel/sketch/Cargo.toml"; }
SRC="$D/kernel/build/solidcraft"; solver_at "$ONE"
expect "solver-source: fetches the commit the crate names" 0 "fetching solidcraft at $ONE" -- "$D/scripts/kernel/solver-source.sh"
expect "solver-source: ... as it is" 0 "" -- grep -q two "$SRC/crates/sketch/lib.rs"
expect "solver-source: ... but for the curve functions, which are NuoCAD's" 0 "" -- grep -qx 'solidcraft-kernel = { path = "../../sketch-curves" }' "$SRC/Cargo.toml"
{ printf 'Why, and until when.\n\n'; cat "$TMP/two.patch"; } > "$D/kernel/sketch/patches/1-two.patch"
expect "solver-source: a new patch is applied, whatever is written above it" 0 "" -- "$D/scripts/kernel/solver-source.sh"
expect "solver-source: ... to the source" 0 "" -- grep -qx 2 "$SRC/crates/sketch/lib.rs"
echo mine >> "$SRC/crates/sketch/lib.rs"; rm "$D/kernel/sketch/patches/1-two.patch"
expect "solver-source: a source changed by hand is not overwritten" 1 "changed by hand" -- "$D/scripts/kernel/solver-source.sh"
expect "solver-source: ... and keeps the change" 0 "" -- grep -q mine "$SRC/crates/sketch/lib.rs"
git -C "$SRC" add -A
expect "solver-source: ... nor one that is staged" 1 "changed by hand" -- "$D/scripts/kernel/solver-source.sh"
git -C "$SRC" reset -q --hard
expect "solver-source: a source whose patches were taken away is not taken for the patched one" 1 "changed by hand" -- "$D/scripts/kernel/solver-source.sh"
rm -rf "$D/kernel/build" "$D/kernel/sketch/patches"
expect "solver-source: starts over without the folder" 0 "" -- "$D/scripts/kernel/solver-source.sh"
expect "solver-source: a patch that is gone is not applied" 0 "" -- grep -q two "$SRC/crates/sketch/lib.rs"
expect "solver-source: ... and the solver is upstream's as it is" 0 "" -- grep -qx "$ONE" "$SRC/.git/nuocad-made"
touch "$SRC/crates/sketch/mine.rs"
expect "solver-source: a file added by hand is a change too" 1 "changed by hand" -- "$D/scripts/kernel/solver-source.sh"
rm "$SRC/crates/sketch/mine.rs"; mkdir "$D/kernel/sketch/patches"
cp "$TMP/two.patch" "$D/kernel/sketch/patches/1-two.patch"; solver_at "$TWO"
expect "solver-source: a patch upstream has taken is named, to be deleted" 1 "1-two.patch is in solidcraft at $TWO already: delete it" -- "$D/scripts/kernel/solver-source.sh"
solver_at "$THREE"
expect "solver-source: a patch that does not apply is named" 1 "1-two.patch does not apply to solidcraft at $THREE" -- "$D/scripts/kernel/solver-source.sh"
expect "solver-source: ... and still fails when run again" 1 "1-two.patch does not apply" -- "$D/scripts/kernel/solver-source.sh"
printf 'other, repaired\n' > "$SRC/crates/sketch/lib.rs"
expect "solver-source: ... but does not write over its repair" 1 "changed by hand" -- "$D/scripts/kernel/solver-source.sh"
git -C "$SRC" diff > "$D/kernel/sketch/patches/1-two.patch"; git -C "$SRC" checkout -q -- .
expect "solver-source: ... which applies as the README has it made" 0 "" -- "$D/scripts/kernel/solver-source.sh"
expect "solver-source: ... to the source again" 0 "" -- grep -q repaired "$SRC/crates/sketch/lib.rs"
expect "solver-source: ... and is named with the solver" 0 "" -- grep -qx "$THREE with 1-two" "$SRC/.git/nuocad-made"
solver_at 0000000000000000000000000000000000000000
expect "solver-source: a commit that cannot be fetched" 3 "cannot be fetched" -- "$D/scripts/kernel/solver-source.sh"
echo mine >> "$SRC/crates/sketch/lib.rs"; solver_at "$THREE"
expect "solver-source: ... and a change made by hand since is kept" 1 "changed by hand" -- "$D/scripts/kernel/solver-source.sh"
git -C "$SRC" checkout -q -- .
# The commit is there, a file of it is not: git fetches the files' contents only for the checkout.
git -C "$UP" config uploadpack.allowFilter true; git -C "$UP" config uploadpack.allowAnySHA1InWant true
printf 'gone\n' > "$UP/crates/sketch/lib.rs"; FOUR=$(upstream_commit "a file that goes missing"); BLOB=$(git -C "$UP" rev-parse "$FOUR:crates/sketch/lib.rs")
mv "$UP/.git/objects/${BLOB:0:2}/${BLOB:2}" "$TMP/blob"; solver_at "$FOUR"
expect "solver-source: a commit whose files cannot be fetched" 3 "" -- "$D/scripts/kernel/solver-source.sh"
echo mine >> "$SRC/crates/sketch/lib.rs"
expect "solver-source: ... and a change made by hand since is kept there too" 1 "changed by hand" -- "$D/scripts/kernel/solver-source.sh"
expect "solver-source: ... as it was" 0 "" -- grep -q mine "$SRC/crates/sketch/lib.rs"
git -C "$SRC" checkout -q -- .; mv "$TMP/blob" "$UP/.git/objects/${BLOB:0:2}/${BLOB:2}"; rm -rf "$D/kernel/sketch/patches"
expect "solver-source: ... and the files are fetched once they can be" 0 "" -- "$D/scripts/kernel/solver-source.sh"
expect "solver-source: ... as the commit has them" 0 "" -- grep -qx gone "$SRC/crates/sketch/lib.rs"
# Without its own repository git would take the one around the folder, which is NuoCAD's.
git init -q "$D"; rm "$SRC/.git/HEAD"
expect "solver-source: a source whose repository is damaged is named, to be deleted" 1 "not a whole git repository" -- "$D/scripts/kernel/solver-source.sh"
rm -rf "$SRC/.git"
expect "solver-source: ... and so is one without" 1 "not a whole git repository" -- "$D/scripts/kernel/solver-source.sh"
expect "solver-source: ... and the repository around it is left alone" 1 "" -- git -C "$D" config remote.origin.url
solver_at 1234
expect "solver-source: a commit that is not named in full" 1 "a full rev" -- "$D/scripts/kernel/solver-source.sh"

# --- the sketch solver's built file, from a folder in the place of GitHub's releases ------------------------
D=$(scratch sketchfile); mkdir -p "$D/kernel" "$D/kernel/build/sketch"
for f in Cargo.toml api/Cargo.toml api/src rust-toolchain.toml sketch sketch-curves wasm-sketch/Cargo.toml wasm-sketch/src; do mkdir -p "$D/kernel/$(dirname "$f")"; cp -R "$ROOT/kernel/$f" "$D/kernel/$f"; done
FILE="$D/scripts/kernel/sketch-file.sh"; SOLVER=$("$FILE" --id); export NUOCAD_SKETCH_RELEASES="file://$TMP/releases"
expect "sketch-file: --check without the file says how to get it" 1 "$SOLVER: run scripts/kernel/sketch-file.sh" -- "$FILE" --check
expect "sketch-file: without a release and without cargo it says what is missing" 1 "https://rustup.rs" -- env PATH=/usr/bin:/bin "$FILE"
make_file() { mkdir -p "$D/kernel/build/sketch"; printf 'wasm %s\n' "$1" > "$D/kernel/build/sketch/nuocad-sketch.wasm"; printf 'sketch solver %s\nsolidcraft-sketch\nApache License\nMIT License\n' "$1" > "$D/kernel/build/sketch/LICENCES.txt"; echo "$1" > "$D/kernel/build/sketch/nuocad-sketch.id"; }
make_file "$SOLVER"
expect "sketch-file: --check finds the file" 0 "" -- "$FILE" --check
expect "sketch-file: --pack uploads nothing" 0 "nothing was uploaded" -- "$FILE" --pack
expect "sketch-file: --publish asks for the file's name" 1 "with NUOCAD_SKETCH_PUBLISH=$SOLVER" -- "$FILE" --publish
mkdir -p "$TMP/releases"; cp -R "$D/kernel/build/sketch-release" "$TMP/releases/sketch-solver-$SOLVER"; rm -rf "$D/kernel/build/sketch"
expect "sketch-file: fetches the release of its name" 0 "sketch solver $SOLVER in" -- "$FILE"
expect "sketch-file: ... whole" 0 "" -- sh -c "grep -qx 'wasm $SOLVER' '$D/kernel/build/sketch/nuocad-sketch.wasm' && grep -q 'MIT License' '$D/kernel/build/sketch/LICENCES.txt'"
expect "sketch-file: ... once" 0 "" -- env NUOCAD_SKETCH_RELEASES=file:///nowhere "$FILE"
make_file "$SOLVER"; printf 'wasm of something else\n' > "$D/kernel/build/sketch/nuocad-sketch.wasm"
expect "sketch-file: a file that is not what its name says is not packed" 1 "does not say that it is $SOLVER" -- "$FILE" --pack
rm -rf "$D/kernel/build/sketch"; echo more >> "$TMP/releases/sketch-solver-$SOLVER/nuocad-sketch-$SOLVER.tar.gz"
expect "sketch-file: a broken download is not taken" 1 "SHA-256 mismatch" -- "$FILE"
expect "sketch-file: ... and leaves nothing" 1 "" -- test -e "$D/kernel/build/sketch/nuocad-sketch.wasm"
make_file "$SOLVER"; echo "// another solver" >> "$D/kernel/sketch/src/lib.rs"
expect "sketch-file: a change of the solver's sources makes the file another one's" 1 "has sketch solver $SOLVER, and does not have" -- "$FILE" --check
unset NUOCAD_SKETCH_RELEASES

elif part 3; then
# --- D12 redaction and dry run ----------------------------------------------------------------------------
expect "count-tool-tokens: --dry-run needs no key" 0 "dry run:" -- env -u ANTHROPIC_API_KEY bun "$S/count-tool-tokens.ts" --dry-run
expect "count-tool-tokens: E_NO_API_KEY without a key" 3 "E_NO_API_KEY" -- env -u ANTHROPIC_API_KEY bun "$S/count-tool-tokens.ts"
# The SDK honours ANTHROPIC_BASE_URL: a closed local port fails fast with E_NETWORK and keeps the lane offline.
expect "count-tool-tokens: a network failure is E_NETWORK, exit 3" 3 "E_NETWORK" -- sh -c "ANTHROPIC_BASE_URL=http://127.0.0.1:9 ANTHROPIC_API_KEY=sk-ant-FIXTURE-SECRET-123 bun '$S/count-tool-tokens.ts' --model no-such-model > '$TMP/ctt.all' 2>&1; rc=\$?; cat '$TMP/ctt.all' >&2; exit \$rc"
expect "count-tool-tokens: the key never appears in that output" 1 "" -- grep -q FIXTURE-SECRET "$TMP/ctt.all"

# --- every entrypoint: --help exits 0, an unknown flag exits 2 with the usage on stderr (plan §9) -----------
# Value: protects=the CLI contract of every script (--help never runs the script, a mistyped flag never runs it);
# fails_when=an entrypoint finds flags by substring or ignores unknown ones; why_new=only the extractor's flags
# were covered; seam=none; no_claim=the wording of each usage text.
# gen-brand-icons.sh writes the committed icons when it runs, and checks its arguments before it looks for
# rsvg-convert and magick, so both cases pass on a runner that has neither.
for s in "$S/solidcraft-extract.sh" "$S/solidcraft-sync.sh" "$S/check-port-docs.sh" "$S/test.sh" "$S/kernel/lane-occt.sh" "$S/kernel/lane-sketch.sh" "$S/kernel/solver-source.sh" "$S/kernel/sketch-build.sh" "$S/kernel/sketch-file.sh" "bun $S/gen-catalogue.ts" "bun $S/gen-ledger-units.ts" "bun $S/gen-mcp-tutorial.ts" "bun $S/count-tool-tokens.ts" "bun $S/lib/validate-batch.ts" "bun $S/lib/validate-ledger.ts" "python3 -I $S/lib/catalogue_diff.py" "python3 -I $S/lib/parse_feature_kinds.py" "python3 -I $S/lib/sync_git_sections.py" "bun $S/ledger.ts" "$S/plugin-runtime-lock.sh" "$S/listing-openai-zip.sh" "$S/listing-community-plugins.sh" "$S/gen-brand-icons.sh" "$S/macos-local-signing.sh" "node --import tsx $S/electron-package.ts" "bun $S/kernel/compare.ts" "bun $S/kernel/frozen-set.ts" "node --import tsx $S/kernel/timing.ts"; do
  name=${s##*/}
  # shellcheck disable=SC2086
  expect "$name: --help exits 0" 0 "usage" -- $s --help
  # shellcheck disable=SC2086
  expect "$name: unknown flag exits 2 with usage" 2 "usage" -- $s --no-such-flag
done
expect "kernel/compare.ts: a flag without its value exits 2 with usage" 2 "--json needs a value" -- bun "$S/kernel/compare.ts" --json --alone
expect "kernel/frozen-set.ts: --write without --commit exits 2" 2 "--write needs --commit" -- bun "$S/kernel/frozen-set.ts" --write
expect "kernel/timing.ts: --runs 0 exits 2" 2 "--runs takes a whole number" -- node --import tsx "$S/kernel/timing.ts" --runs 0
# Value: protects=a share of the vitest suite is only ever run as one, never taken for a passed --all; fails_when=--shard
# is accepted, and ignored or applied, on a lane that promises every test; why_new=--shard is new (CI's jobs, 2026-12-22);
# seam=none; no_claim=the split itself (tests/shards.test.ts).
expect "test.sh: --shard without --vitest exits 2" 2 "--shard needs --vitest" -- "$S/test.sh" --all --shard 1/4
for share in "" 4 0/4 5/4 1/x; do
  expect "test.sh: --shard \"$share\" exits 2" 2 "--shard takes <i>/<n>" -- "$S/test.sh" --vitest --shard "$share"
done
# Value: protects=a part or a share of the kernel's lane is only ever run as one, and a mistyped one never passes as a run of
# nothing; fails_when=lane-occt.sh ignores an argument it does not know, or takes a share without the part it belongs to; why_new=the
# lane runs in parts in CI since 2027-01-01; seam=none, it exits before anything is built; no_claim=the parts themselves.
expect "kernel/lane-occt.sh: a part the build has not exits 2" 2 "asan has no part \"inputs\"" -- "$S/kernel/lane-occt.sh" --checked asan --part inputs
expect "kernel/lane-occt.sh: a build there is not exits 2" 2 "--checked takes a variant" -- "$S/kernel/lane-occt.sh" --checked release
expect "kernel/lane-occt.sh: --shard without --part checks exits 2" 2 "--shard needs --part checks" -- "$S/kernel/lane-occt.sh" --checked asan --shard 1/4
expect "kernel/lane-occt.sh: --shard with another part exits 2" 2 "--shard needs --part checks" -- "$S/kernel/lane-occt.sh" --part checks --part inputs --shard 1/4
expect "kernel/lane-occt.sh: --shard 5/4 exits 2" 2 "--shard takes <i>/<n>" -- "$S/kernel/lane-occt.sh" --part checks --shard 5/4
expect "kernel/lane-occt.sh: an unknown argument exits 2" 2 "unknown argument: --all" -- "$S/kernel/lane-occt.sh" --all
expect "kernel/lane-occt.sh: --help in another folder" 0 "usage" -- sh -c "cd '$S/kernel' && ./lane-occt.sh --help"
for part in "" " " "checks inputs" input; do
  expect "kernel/lane-occt.sh: --part \"$part\" exits 2" 2 "--part takes a part" -- "$S/kernel/lane-occt.sh" --part "$part"
done
# Value: protects=what follows test.sh --bench reaches the runner, and its wrong usage exits 2 before a case runs;
# fails_when=the stage turns a usage error into exit 1, or drops an argument; why_new=the loop above checks test.sh's own
# flags; seam=none; no_claim=the cases themselves (scripts/test.sh --bench).
expect "test.sh --bench: unknown flag exits 2 with usage" 2 "unknown argument: --no-such-flag" -- "$S/test.sh" --bench --no-such-flag
expect "test.sh --bench: unknown record exits 2" 2 "no case no_such_record" -- "$S/test.sh" --bench no_such_record
expect "test.sh --bench: a limit that is no number exits 2" 2 "takes a positive number" -- "$S/test.sh" --bench --limit soon
# Value: protects=a case stopped at its limit fails the lane; fails_when=a stopped case counts as passed, or its exit code is
# lost on the way out; why_new=only usage errors were checked; seam=none; no_claim=a case that fails its checks, or whose
# vitest dies while it writes the report.
expect "test.sh --bench: a case over its limit exits 1" 1 "stopped after 0.2 s" -- sh -c "'$S/test.sh' --bench --limit 0.2 t2med_pipe_elbow 1>&2"

# The parts of this file run at the same time and must still fail as one run did: for a failed case, a part that dies early,
# one that breaks after its last case and one that ran nothing. The output keeps the parts' order, and an end by TERM
# leaves no process and no folder. scripts/tests/fake-parts.sh stands in for this file.
parts_of() { mkdir -p "$TMP/parts"; KINDS="$1" "$HERE/fake-parts.sh" "$(mktemp -d "$TMP/parts/XXXXXX")"; }
expect "run_parts: the parts' cases add up" 0 "6 passed, 0 failed" -- parts_of "ok ok ok"
expect "run_parts: ... and print in the parts' order, whichever ends first" 0 "part 1 ok part 2 ok part 3 ok" -- sh -c "KINDS='ok ok ok' '$HERE/fake-parts.sh' '$(mktemp -d "$TMP/parts/XXXXXX")' 2>&1 | tr -s '\\n ' ' '"
expect "run_parts: a failed case in one part fails the run" 1 "5 passed, 1 failed" -- parts_of "ok fails ok"
expect "run_parts: a part that dies early fails the run and is named" 1 "part 2 of 3 ended early, exit 3" -- parts_of "ok dies ok"
expect "run_parts: a part that breaks after its last case fails the run" 1 "part 1 of 2: exit 4 after its last case" -- parts_of "late ok"
expect "run_parts: a part without a case fails the run" 1 "part 2 of 2 ran no case" -- parts_of "ok empty"
mkdir -p "$TMP/parts/term"
KINDS="hangs hangs" "$HERE/fake-parts.sh" "$TMP/parts/term" 2>/dev/null &
RUNNING=$!
for _ in $(seq 1 40); do [ "$(cat "$TMP/parts/term/"*.log 2>/dev/null | grep -c hangs)" -eq 2 ] && break; sleep 0.25; done
BELOW=$(pgrep -P "$RUNNING" | tr '\n' ' ')
kill -TERM "$RUNNING"; GOT=0; wait "$RUNNING" || GOT=$?
expect "run_parts: TERM ends the run and its parts" 0 "" -- sh -c "test '$GOT' = 143 && test \$(echo $BELOW | wc -w) -eq 2 && for p in $BELOW; do ! kill -0 \$p 2>/dev/null || exit 1; done"
expect "run_parts: ... and each part has removed its folder" 0 "" -- sh -c "! test -e '$TMP/parts/term/1/own' && ! test -e '$TMP/parts/term/2/own'"
mkdir -p "$TMP/parts/early"
KINDS="hangs hangs" "$HERE/fake-parts.sh" "$TMP/parts/early" 2>/dev/null &
RUNNING=$!; sleep 0.02; SINCE=$SECONDS; kill -TERM "$RUNNING"; wait "$RUNNING" || true
expect "run_parts: TERM while the parts are starting does not wait for them" 0 "" -- test "$((SECONDS - SINCE))" -lt 30
mkdir -p "$TMP/given"; : > "$TMP/given/kept"
expect "run.sh: a part that ends at once leaves the folder it is given" 0 "" -- sh -c "! GIT_DIR=/dev/null '$HERE/run.sh' --part 4 '$TMP/given' 2>/dev/null && test -f '$TMP/given/kept'"
expect "run.sh: an unknown part exits 2 with usage" 2 "usage: scripts/tests/run.sh" -- "$HERE/run.sh" --part 0

# --- benchcad-lift.py: the notes in selection.md, and the download ------------------------------------------
# Value: protects=the notes people wrote survive a rewrite of selection.md, however the table is indented, and a row the
# parser cannot read or two notes on one record stop the script; a download that is not the pinned file never gets the
# cache's name and leaves nothing behind; fails_when=a note is dropped without a word, or wrong bytes are cached;
# why_new=the script needs BenchCAD's data, so no lane runs it; seam=the script's functions, with SELECTION and CACHE in
# the scratch folder, duckdb left out and the download replaced; no_claim=what the commands read from the dataset.
lift() {
  python3 -I -B -c 'import importlib.util, pathlib, sys, types
sys.modules["duckdb"] = types.ModuleType("duckdb")
spec = importlib.util.spec_from_file_location("lift", sys.argv[1])
lift = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lift)
lift.SELECTION, lift.CACHE = pathlib.Path(sys.argv[2], "selection.md"), pathlib.Path(sys.argv[2], "benchcad")
lift.urllib.request.urlretrieve = lambda url, to: pathlib.Path(to).write_bytes(b"not the dataset")
exec(sys.argv[3])' "$S/benchcad-lift.py" "$TMP" "$1"
}
lift_notes() {
  printf '%b' "$1" >"$TMP/selection.md"
  lift 'print(sorted(lift.notes().items()))'
}
HEAD_ROW='| Record | Edit | State | Note |\n|---|---|---|---|\n'
expect "benchcad-lift: notes kept, indented rows too" 0 "\[('a', 'Dropped: two solids'), ('b', 'read')\]" -- lift_notes "$HEAD_ROW| \`a\` | T1 | dropped | Dropped: two solids |\n  | \`b\` | T1 | candidate | read |\n| \`c\` | T1 | candidate | |\n"
expect "benchcad-lift: two notes on one record are refused" 1 "two notes on a" -- lift_notes "$HEAD_ROW| \`a\` | T1 | dropped | one |\n| \`a\` | T1 | dropped | two |\n"
expect "benchcad-lift: a row cut short is refused" 1 "has a row that is no" -- lift_notes "$HEAD_ROW| \`a\` | T1 | dropped\n"
expect "benchcad-lift: a row without the pipe after its record is refused" 1 "has a row that is no" -- lift_notes "$HEAD_ROW| \`a\` T1 | dropped | Dropped: two solids |\n"
expect "benchcad-lift: a row without the pipe before its record is refused" 1 "has a row that is no" -- lift_notes "$HEAD_ROW\`a\` | T1 | dropped | Dropped: two solids |\n"
expect "benchcad-lift: a row without its record's backticks is refused" 1 "has a row that is no" -- lift_notes "$HEAD_ROW| a | T1 | dropped | Dropped: two solids |\n"
expect "benchcad-lift: a download that is not the pinned file is refused" 1 "is not the pinned file" -- lift 'lift.fetch()'
expect "benchcad-lift: and nothing of it stays in the cache" 0 "" -- sh -c "test -d '$TMP/benchcad' && test -z \"\$(ls -A '$TMP/benchcad')\""

# --- D5 sync against the fake repo (renames entry, pending event visible) ----------------------------------
D=$(scratch sync)
"$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --cli-bin "$CLI" --out "$D/docs/generated" >/dev/null 2>&1
jq --arg pin "$SHA" '.pin = $pin | .renames = {"inspect.silhouette": "inspect.outline"} | .pending = [{"unit":"command:solid.extrude","what":"fixture event","seenAt":"abc1234"}] | .units = [{"id":"solid.extrude","kind":"command","source":"crates/engine/src/cmd/features.rs","target":"docs/cad-api.md","status":"ported","lastReconciled":$pin,"workflowTag":"unresolved","notes":"fixture"},{"id":"Sketch","kind":"featureKind","source":null,"target":"docs/cad-api.md","status":"ported","lastReconciled":$pin,"workflowTag":"unresolved","notes":"fixture: unknown source"}]' "$ROOT/docs/solidcraft-port-ledger.json" > "$D/docs/solidcraft-port-ledger.json"
upstream_renames
expect "sync: reports the rename, the type-level change on a ported unit, and the pending event" 0 "1 skipped" -- env NUOCAD_FAKE_CLI="$CLI" sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD2' > '$TMP/sync.md'"
expect "sync: rename per renames map" 0 "" -- grep -q 'inspect.silhouette` → `inspect.outline' "$TMP/sync.md"
# Value: protects=a ported unit with source null is skipped with a note and counted as skipped, never silently dropped; fails_when=the skip branch is removed or the count omits it; why_new=no other fixture has a source-less unit; seam=none; no_claim=none beyond protects
expect "sync: source null unit is skipped with a note" 0 "" -- grep -q 'featureKind:Sketch`: skipped (source unknown)' "$TMP/sync.md"
expect "sync: type-level params change on the ported unit" 0 "" -- grep -q 'solid.extrude` \*\*(ported)\*\*: +\[.taper' "$TMP/sync.md"
expect "sync: existing pending event stays visible" 0 "" -- grep -q 'fixture event' "$TMP/sync.md"
expect "sync: --render is the only writer" 0 "rendered" -- sh -c "cd '$D' && scripts/solidcraft-sync.sh --render"

# --- error guards the cases above do not reach (added by the /ship test coverage audit) ---------------------
# Value: protects=each script refuses its malformed input with the documented E_* code and exit status, and the
# sync classifies a params-doc change as wording-only when the key set is unchanged; fails_when=a guard is dropped,
# an exit status drifts, or KEY_RE in catalogue_diff.py stops separating key changes from wording;
# why_new=the fixtures above only reach E_CLI_SHAPE/E_PREREQ/E_ENUM_NOT_FOUND through other scripts' checks and never
# produce a wording-only change or an empty unit set; seam=none; no_claim=green does not prove the cargo build paths
# (E_TOOLCHAIN, E_BUILD) or the network paths of count-tool-tokens.
printf '#!/usr/bin/env bash\necho "{}"\n' > "$TMP/object-cli"; chmod +x "$TMP/object-cli"
expect "extract: registry that is not an array → E_CLI_SHAPE" 1 "E_CLI_SHAPE" -- "$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --cli-bin "$TMP/object-cli" --out "$TMP/snap7"
mkdir -p "$TMP/notgit"
expect "extract: --repo that is not a git checkout → E_PREREQ" 3 "E_PREREQ" -- "$S/solidcraft-extract.sh" --repo "$TMP/notgit" --rev "$SHA" --cli-bin "$CLI" --out "$TMP/snap8"
printf 'pub struct Nothing;\n' > "$TMP/noenum.rs"
expect "parse_feature_kinds: file without the enum → E_ENUM_NOT_FOUND" 1 "E_ENUM_NOT_FOUND" -- python3 -I "$S/lib/parse_feature_kinds.py" --file "$TMP/noenum.rs"
jq '.steps[0].command = "sketch.nothing"' "$ROOT/spec/examples/plate.batch.json" > "$TMP/unknown.json"
expect "validate-batch: command outside the scope rejected" 1 "not in the catalogue scope" -- bun "$S/lib/validate-batch.ts" "$TMP/unknown.json"
jq '.steps[3].params.distance = true' "$ROOT/spec/examples/plate.batch.json" > "$TMP/schema.json"
expect "validate-batch: authored paramsSchema violation rejected" 1 "params/distance: must be number" -- bun "$S/lib/validate-batch.ts" "$TMP/schema.json"
upstream_rewords
expect "sync: reworded params doc counts as wording-only" 0 "1 params-changed, 1 wording-only" -- env NUOCAD_FAKE_CLI="$CLI" sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD3' > '$TMP/sync2.md'"
expect "sync: wording-only change named in the report" 0 "" -- sh -c "grep -A2 'Wording-only params changes:' '$TMP/sync2.md' | grep -q '^- \`sketch.create\` (in scope)$'"
jq '.units = []' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect "sync: no ported unit to compare → exit 1" 1 "checked 0 units" -- env NUOCAD_FAKE_CLI="$CLI" sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD3' >/dev/null"
jq '.sha = "0000000000000000000000000000000000000000"' "$D/docs/generated/manifest.json" > "$D/m.json" && mv "$D/m.json" "$D/docs/generated/manifest.json"
expect "sync: manifest sha ≠ pin → E_MANIFEST" 1 "E_MANIFEST" -- sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD3'"

# --- per-unit baselines, compatibility events, generator drift (added by the /ship test coverage audit) -------
# Value: protects=sync compares each ported|reconciled unit with its own lastReconciled commit, so a change made before
# the pin still shows for a unit reconciled earlier; it strips the :line suffix and skips a lastReconciled missing from
# the checkout; fails_when=the baseline falls back to the pin, the path keeps its :line, or the missing-commit branch is
# dropped; why_new=the sync cases above set lastReconciled equal to the pin, so the own-baseline rule is never tested;
# seam=none; no_claim=green does not prove cargo-built extractions (the stub CLI prints the registry).
D=$(scratch baseline)
"$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$HEAD2" --cli-bin "$CLI" --out "$D/docs/generated" >/dev/null 2>&1
jq --arg pin "$HEAD2" --arg old "$SHA" '.pin = $pin | .renames = {} | .pending = [] | .units = [
  {"id":"solid.extrude","kind":"command","source":"crates/engine/src/cmd/features.rs:3","target":"docs/cad-api.md","status":"ported","lastReconciled":$old,"workflowTag":"unresolved","notes":"reconciled before the pin; features.rs changed in between"},
  {"id":"sketch.finish","kind":"command","source":"crates/engine/src/cmd/sketch.rs:4","target":"docs/cad-api.md","status":"ported","lastReconciled":$pin,"workflowTag":"unresolved","notes":"reconciled at the pin, nothing since"},
  {"id":"sketch.create","kind":"command","source":"crates/engine/src/cmd/sketch.rs:2","target":"docs/cad-api.md","status":"reconciled","lastReconciled":"1111111111111111111111111111111111111111","workflowTag":"unresolved","notes":"baseline never fetched"}]' "$ROOT/docs/solidcraft-port-ledger.json" > "$D/docs/solidcraft-port-ledger.json"
expect "sync: each unit against its own lastReconciled" 0 "checked 2 units at ${HEAD2:0:12}..${HEAD3:0:12}: 1 changed, 0 params-changed, 0 wording-only, 1 skipped, 0 pending" -- env NUOCAD_FAKE_CLI="$CLI" sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD3' > '$TMP/sync3.md'"
expect "sync: a change before the pin shows for a unit reconciled earlier" 0 "" -- grep -q "^- \`crates/engine/src/cmd/features.rs\` since \`${SHA:0:12}\`: \*\*1 commits\*\*; units \`command:solid.extrude\`$" "$TMP/sync3.md"
expect "sync: a unit reconciled at the pin with no later change is not listed" 1 "" -- grep -q 'command:sketch.finish' "$TMP/sync3.md"
expect "sync: a lastReconciled missing from the checkout is skipped with a note" 0 "" -- grep -q 'command:sketch.create`: skipped (lastReconciled 111111111111 not in the checkout)' "$TMP/sync3.md"

# Value: protects=catalogue_diff raises a pending[] event for each upstream move on a tracked or in-scope unit (type-level
# params change, in-scope id removed without a renames entry, field added or retyped on a tracked variant, in-scope
# variant removed) and none for renamed, excluded, out-of-scope or untracked ones; fails_when=an event branch is dropped,
# reconciled rows stop counting as tracked, exclusions or renames raise events, or field types are no longer compared;
# why_new=the sync cases produce only one type-level change and never read the events or the summary counts;
# seam=none; no_claim=none beyond protects.
catalogue_snapshots
expect "catalogue_diff: runs on two crafted snapshots" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/ledger.json' --base '$CD/base' --head '$CD/head' --out-events '$CD/events.json' > '$CD/diff.md' 2> '$CD/summary.json'"
expect "catalogue_diff: summary counts (a rename absorbs its removal)" 0 "" -- jq -e '. == {"ids_added": 0, "ids_removed": 3, "renamed": 1, "params_changed": 1, "wording_only": 1, "variants_added": 1, "variants_removed": 2, "fields_changed": 1, "types_changed": 0, "events": 4}' "$CD/summary.json"
expect "catalogue_diff: one event per tracked or in-scope move, none for excluded or untracked" 0 "" -- jq -e '[.[].unit] == ["command:solid.extrude", "command:solid.fillet", "featureKind:Extrude", "featureKind:Fillet"]' "$CD/events.json"
expect "catalogue_diff: the field event names the added and the retyped field" 0 "" -- jq -e '.[] | select(.unit == "featureKind:Extrude") | .what | test("^fields \\+\\[.taper.\\] -\\[\\] changed\\[.extent.\\]$")' "$CD/events.json"
# a tracked command renamed upstream with a params change in the same window still raises an event
expect "catalogue_diff: a rename with a params change is an event for the tracked unit" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/rledger.json' --base '$CD/base' --head '$CD/rh' --out-events '$CD/revents.json' >/dev/null 2>'$CD/rsummary.json' && jq -e '.renamed == 1 and .params_changed == 1' '$CD/rsummary.json' >/dev/null && jq -e 'any(.[]; .unit == \"command:solid.fillet\" and (.what | test(\"renamed upstream to solid.round\")))' '$CD/revents.json' >/dev/null"

# a convention change inside a type a tracked variant reaches (Extent's serde default) is an event for it,
# and a changed field default on the variant itself counts as a field change
jq '.variants[0].fields[1].serdeDefault = "Extent::one_side" | .types = {"Extent": {"kind": "enum", "attrs": [], "variants": [{"name": "Distance", "attrs": [], "fields": [{"name": "d", "type": "Expr", "attrs": [], "serdeDefault": null}]}]}}' "$CD/base/solidcraft-features.json" > "$CD/tbase.json"
jq '.types = {"Extent": {"kind": "enum", "attrs": [], "variants": [{"name": "Distance", "attrs": [], "fields": [{"name": "d", "type": "Expr", "attrs": [], "serdeDefault": "total"}]}]}}' "$CD/base/solidcraft-features.json" > "$CD/thead.json"
mkdir -p "$CD/tb" "$CD/th"; cp "$CD/base/solidcraft-commands.json" "$CD/tb/"; cp "$CD/base/solidcraft-commands.json" "$CD/th/"; mv "$CD/tbase.json" "$CD/tb/solidcraft-features.json"; mv "$CD/thead.json" "$CD/th/solidcraft-features.json"
expect "catalogue_diff: a changed referenced type is an event for the tracked variant" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/ledger.json' --base '$CD/tb' --head '$CD/th' --out-events '$CD/tevents.json' >/dev/null 2>'$CD/tsummary.json' && jq -e '.types_changed == 1 and .fields_changed == 1' '$CD/tsummary.json' >/dev/null && jq -e 'map(select(.unit == \"featureKind:Extrude\") | .what) | any(test(\"referenced types changed\"))' '$CD/tevents.json' >/dev/null"

# Value: protects=check-port-docs fails when a generator output drifts from its inputs (hand-edited
# spec/cad-catalogue.generated.ts, a ledger missing an in-scope row), when the TypeScript error-code mirror drifts from
# errors.sh, and when a registered E_* code loses its #### heading in the guide; fails_when=a --check exit status is
# lost, or the mirror diff or the anchor loop is dropped; why_new=the cases above prove these four checks pass on a
# clean copy, never that they fail (the "code without an anchor" case above reaches the used-code scan instead: --root
# does not change which errors.sh is sourced); seam=none; no_claim=none beyond protects.
D=$(scratch gencat); printf '// edited by hand\n' >> "$D/spec/cad-catalogue.generated.ts"
expect_later "check-port-docs: hand-edited generated catalogue → E_STALE_RENDER" 1 "catalogue outputs are stale: stale: spec/cad-catalogue.generated.ts" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch rows); jq '.units |= map(select(.id != "body.rename"))' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect_later "check-port-docs: ledger missing an in-scope row → E_STALE_RENDER" 1 "ledger rows are stale" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch mirror); sed -i.bak 's/"E_RATE_LIMIT", "E_NETWORK",/"E_RATE_LIMIT",/' "$D/scripts/count-tool-tokens.ts" && rm -f "$D/scripts/count-tool-tokens.ts.bak"
expect_later "check-port-docs: TypeScript code mirror drifts → E_CODE_UNANCHORED" 1 "error code set in scripts/count-tool-tokens.ts differs from scripts/lib/errors.sh" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch anchor); grep -v '^#### E_NETWORK$' "$D/docs/solidcraft-porting-guide.md" > "$D/g.md" && mv "$D/g.md" "$D/docs/solidcraft-porting-guide.md"
expect_later "check-port-docs: registered code without its guide heading → E_CODE_UNANCHORED" 1 "error code E_NETWORK has no anchor in docs/solidcraft-porting-guide.md" -- "$S/check-port-docs.sh" --root "$D" --quiet

elif part 4; then
upstream_renames
upstream_rewords
# --- second /ship coverage pass: scope typos, piped dry run, sync at the pin --------------------------------
# Value: protects=a Python check that crashes (here on a non-UTF-8 byte) fails the doc check instead of reading as
# "no findings"; fails_when=the crash guard reads the exit code again (python exits 1 on a traceback, as on findings);
# why_new=pass-2 coverage audit reproduced "all checks passed" after two tracebacks; seam=none; no_claim=crashes in
# the bun steps (they exit non-zero and are caught by their own checks).
D=$(scratch crash); printf '\377\n' >> "$D/docs/cad-api.md"
expect_later "check-port-docs: a crashing python check fails the run" 1 "crashed" -- "$S/check-port-docs.sh" --root "$D" --quiet
# Each guard on its own: docs/design.md is read by the link check only, spec/cad-api.ts by the id check only.
D=$(scratch crash-links); printf '\377\n' >> "$D/docs/design.md"
expect_later "check-port-docs: a crash in the link check alone fails the run" 1 "crashed" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch crash-ids); printf '\377\n' >> "$D/spec/cad-api.ts"
expect_later "check-port-docs: a crash in the id check alone fails the run" 1 "crashed" -- "$S/check-port-docs.sh" --root "$D" --quiet

# --- third /ship coverage pass: schema validity, registry shape, $ref types ---------------------------------
# Value: protects=an input schema that is not valid JSON Schema stops count-tool-tokens with E_OVERLAY before any
# request; the extractor refuses an id outside the dotted grammar (ids are emitted as code; a camelCase segment after the namespace, as upstream's `ui.appBarCustomize`, is allowed) and an entry without a
# string tab; a $ref to a numeric result field passes batch validation; fails_when=the Ajv validateSchema loop or a
# jq shape branch is dropped, or validate-batch reports schema errors at $ref positions again; why_new=pass-3
# testing audit (G7, G8) and red team (a numeric $ref was rejected with a misleading fix); seam=none; no_claim=API-side
# schema rules beyond the JSON Schema meta-schema.
D=$(scratch badschema); jq '.entries["solid.fillet"].paramsSchema.properties.radius.type = "nonsense"' "$D/docs/cad-catalogue.overlay.json" > "$D/o.json" && mv "$D/o.json" "$D/docs/cad-catalogue.overlay.json"
expect "count-tool-tokens: an invalid input schema → E_OVERLAY, exit 1" 1 "E_OVERLAY" -- bun "$D/scripts/count-tool-tokens.ts" --dry-run
cat > "$TMP/badid-cli" <<'EOF'
#!/usr/bin/env bash
echo '[{"id":"solid.ex-trude","label":"x","params":"","tab":"t","panel":"p"}]'
EOF
chmod +x "$TMP/badid-cli"
expect "extract: an id outside the dotted grammar → E_CLI_SHAPE" 1 "outside the dotted grammar" -- "$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --cli-bin "$TMP/badid-cli" --out "$TMP/snap-badid"
cat > "$TMP/nulltab-cli" <<'EOF'
#!/usr/bin/env bash
echo '[{"id":"solid.extrude","label":"x","params":"","tab":null,"panel":"p"}]'
EOF
chmod +x "$TMP/nulltab-cli"
expect "extract: an entry without a string tab → E_CLI_SHAPE" 1 "lacks a string label, params, tab or panel" -- "$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --cli-bin "$TMP/nulltab-cli" --out "$TMP/snap-nulltab"
jq '.steps[3].params.distance = {"$ref": "#/steps/1/result/revision"}' "$ROOT/spec/examples/plate.batch.json" > "$TMP/numref.json"
expect "validate-batch: a \$ref to a numeric result field is valid" 0 "steps valid" -- bun "$S/lib/validate-batch.ts" "$TMP/numref.json"
jq '.steps[4].params.edges = [{"step": {"$ref": "#/steps/3/result/feature"}, "index": {"$ref": "#/steps/1/result/revision"}}]' "$ROOT/spec/examples/plate.batch.json" > "$TMP/oneofref.json"
expect "validate-batch: \$refs inside a oneOf branch (a string and a number) are valid" 0 "steps valid" -- bun "$S/lib/validate-batch.ts" "$TMP/oneofref.json"

# Value: protects=a ledger scope id or prefix that names nothing at the pin fails the doc check instead of silently
# shrinking the port scope; fails_when=the scope-id or prefix loop in check-port-docs.sh is dropped; why_new=no case
# edits scope.ids or scope.prefixes for check-port-docs; seam=none; no_claim=none beyond protects.
D=$(scratch scopeid); jq '.scope.ids += ["solid.extrud"]' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect_later "check-port-docs: scope id that names no catalogue id → E_UNKNOWN_ID" 1 'ledger scope names "solid.extrud", which is not in the catalogue' -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch scopeprefix); jq '.scope.prefixes += ["nothing."]' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect_later "check-port-docs: scope prefix that matches no catalogue id → E_UNKNOWN_ID" 1 'ledger scope prefix "nothing." matches no catalogue id' -- "$S/check-port-docs.sh" --root "$D" --quiet

# Value: protects=the scope is by category: an upstream id in no in-scope or out-of-scope namespace, or an exclusion
# without a reason, fails the doc check (2026-12-04); fails_when=the E_UNCLASSIFIED checks in check-port-docs.sh are
# dropped; why_new=the scope used to be a list of ids, and new upstream ids fell out of it without a decision;
# seam=none; no_claim=the sync report's section for them (the catalogue_diff cases below).
D=$(scratch unclassified); jq '.scope.excludePrefixes -= ["drawing."] | .scope.reasons |= del(.["drawing."])' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect_later "check-port-docs: an upstream namespace in no scope category → E_UNCLASSIFIED" 1 "upstream ids in no scope category: drawing." -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch noreason); jq '.scope.reasons |= del(.["sheet."])' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect_later "check-port-docs: an exclusion without a reason → E_UNCLASSIFIED" 1 "exclusions without a reason in scope.reasons: sheet." -- "$S/check-port-docs.sh" --root "$D" --quiet

# Value: protects=the dry run's JSON survives a pipe whole (about 160 KB, past a 64 KB pipe buffer), a draft schema turns
# `a|b` into an enum and ` | ` into alternative keys, and a mutating tool gets the meta triad; fails_when=a process.exit
# follows the stdout write again (the pipe gets 65536 bytes), or draftSchema's enum, alternative-key or meta rule
# regresses; why_new=the dry-run case above writes to a file, which never truncates, and reads only stderr; seam=none;
# no_claim=draft fidelity beyond these rules (the drafts give a token floor, not the contract).
cat > "$TMP/ctt.jq" <<'EOF'
(.toolCount == (.tools | length)) and (.toolCount > 100)
and ([.tools[] | select(.name == "model_select") | .input_schema | (.properties.kind.enum == ["face", "edge"]) and (.properties | has("intent") | not)] == [true])
and ([.tools[] | select(.name == "sketch_constraint_horizontal_vertical") | .input_schema | (.properties | has("line") and has("points") and .mode.enum == ["horizontal", "vertical"]) and (.required | contains(["intent", "expected_revision", "operationId"]))] == [true])
EOF
expect "count-tool-tokens: --dry-run JSON survives a pipe, with enum, alternative-key and meta drafts" 0 "" -- sh -c "bun '$S/count-tool-tokens.ts' --dry-run | jq -e -f '$TMP/ctt.jq' >/dev/null"

# Value: protects=at the pin the sync reads the committed JSON (no extraction) and prints nothing, with the zero summary
# that scripts/test.sh --integration greps for; fails_when=the head-is-pin shortcut or the nothing-to-report guard is
# dropped; why_new=every sync case above runs with --head past the pin; seam=none (a CLI stub that always fails proves
# no extraction ran); no_claim=a real checkout at the real pin (scripts/test.sh --integration covers that).
D=$(scratch atpin)
"$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$HEAD3" --cli-bin "$CLI" --out "$D/docs/generated" >/dev/null 2>&1
jq --arg pin "$HEAD3" '.pin = $pin | .renames = {} | .pending = [] | .ui = {"baseline": $pin, "paths": ["crates/engine/src/cmd"]} | .units = [{"id":"solid.extrude","kind":"command","source":"crates/engine/src/cmd/features.rs:3","target":"docs/cad-api.md","status":"ported","lastReconciled":$pin,"workflowTag":"unresolved","notes":"reconciled at the pin"}]' "$ROOT/docs/solidcraft-port-ledger.json" > "$D/docs/solidcraft-port-ledger.json"
failing_cli
expect "sync: at the pin nothing is extracted, with a zero summary" 0 "checked 1 units at ${HEAD3:0:12}..${HEAD3:0:12}: 0 changed, 0 params-changed, 0 wording-only, 0 skipped, 0 pending" -- env NUOCAD_FAKE_CLI="$TMP/failing-cli" sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD3' > '$TMP/sync-pin.md'"
expect "sync: at the pin stdout is empty" 0 "" -- test ! -s "$TMP/sync-pin.md"

elif part 5; then
upstream_renames
upstream_rewords
catalogue_snapshots
# --- /ship adversarial review (Step 11) fixes ------------------------------------------------------------
# Value: protects=catalogue_diff treats a param turning optional or required as type-level and raises an event for a
# reworded params doc on a ported unit; fails_when=KEY_RE drops the `?` again or the wording-only event is removed;
# why_new=three reviewers reproduced `name?:` → `name:` and `mm` → `[x,y]` classed wording-only with no event;
# seam=none; no_claim=prose changes on units that are not ported (reported, no event).
for c in 'distance?: expr; sketch?: id@@params_changed@@params keys changed' 'distance: mm; sketch?: id@@wording_only@@params doc reworded'; do
  params=${c%%@@*}; rest=${c#*@@}; field=${rest%%@@*}; what=${rest#*@@}
  q="$CD/q-$field"; mkdir -p "$q"; cp "$CD/base/solidcraft-features.json" "$q/"
  jq --arg p "$params" '.commands |= map(if .id == "solid.extrude" then .params = $p else . end)' "$CD/base/solidcraft-commands.json" > "$q/solidcraft-commands.json"
  expect "catalogue_diff: solid.extrude params → '$params' is $field with an event" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/ledger.json' --base '$CD/base' --head '$q' --out-events '$q/events.json' >/dev/null 2>'$q/summary.json' && jq -e '.$field == 1' '$q/summary.json' >/dev/null && jq -e 'any(.[]; .unit == \"command:solid.extrude\" and (.what | test(\"$what\")))' '$q/events.json' >/dev/null"
done

# a renamed ported unit whose params doc is reworded with the same keys still raises the wording event
jq '.commands |= map(if .id == "solid.fillet" then .id = "solid.round" | .params = "edges: [refs]; radius: expr (an expression now)" else . end)' "$CD/base/solidcraft-commands.json" > "$CD/rw.json"
mkdir -p "$CD/rw"; mv "$CD/rw.json" "$CD/rw/solidcraft-commands.json"; cp "$CD/base/solidcraft-features.json" "$CD/rw/"
expect "catalogue_diff: a rename with a reworded params doc is an event for the tracked unit" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/rledger.json' --base '$CD/base' --head '$CD/rw' --out-events '$CD/rwevents.json' >/dev/null 2>/dev/null && jq -e 'any(.[]; .unit == \"command:solid.fillet\" and (.what | test(\"renamed upstream to solid.round; params doc reworded\")))' '$CD/rwevents.json' >/dev/null"
# Value: protects=the report prints a word diff of the params doc of a tracked id renamed per the ledger's renames map;
# fails_when=the "Renamed ported id" line is dropped or looks for only the new id in the ledger; why_new=the rename
# cases above read the events and the summary, never the report on stdout; seam=none; no_claim=a rename whose params doc is unchanged.
expect "catalogue_diff: a renamed ported id's changed params doc gets a word diff in the report" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/rledger.json' --base '$CD/base' --head '$CD/rh' 2>'$CD/rh-summary.json' | grep -qF -- '**Renamed ported id \`solid.fillet\` → \`solid.round\`, params words:** edges: [refs]; radius: {+expr; setback?:+} expr'"

# Value: protects=the extractor never runs a binary another revision left in the shared target dir: it removes it
# before building and requires cargo's exit status; NUOCAD_FAKE_CLI (the fixtures' hook) is refused with --publish;
# fails_when=the rm, the exit-status check or the publish guard is dropped; why_new=two reviewers: a failed build that
# printed "Finished" ran the stale CLI and labelled its registry with the new SHA; seam=stub cargo, rustup and rustc
# on PATH; no_claim=a real cargo build.
TC="$TMP/toolchain"; mkdir -p "$TC" "$TMP/target/debug"
printf '#!/bin/sh\necho "rustc 1.90.0 (fixture)"\n' > "$TC/rustc"; printf '#!/bin/sh\nexit 0\n' > "$TC/rustup"
cat > "$TC/cargo" <<'EOF'
#!/bin/sh
[ "$1" = build ] || exit 0
# FIXTURE_CARGO_BIN: a binary the build leaves behind even though it fails (only cargo's exit status tells).
[ -z "${FIXTURE_CARGO_BIN:-}" ] || cp "$FIXTURE_CARGO_BIN" "$CARGO_TARGET_DIR/debug/solidcraft-cli"
echo "    Finished dev [unoptimized] target(s) in 0.01s"
exit "${FIXTURE_CARGO_EXIT:-0}"
EOF
chmod +x "$TC/rustc" "$TC/rustup" "$TC/cargo"
stale() { cp "$CLI" "$TMP/target/debug/solidcraft-cli"; chmod +x "$TMP/target/debug/solidcraft-cli"; }
stale
expect "extract: a failed build that prints Finished and leaves a binary → E_BUILD" 3 "E_BUILD" -- env -u NUOCAD_FAKE_CLI PATH="$TC:$PATH" CARGO_TARGET_DIR="$TMP/target" FIXTURE_CARGO_EXIT=101 FIXTURE_CARGO_BIN="$CLI" "$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --out "$TMP/snap-stale1"
expect "extract: the same under --verbose (cargo's status through tee)" 3 "E_BUILD" -- env -u NUOCAD_FAKE_CLI PATH="$TC:$PATH" CARGO_TARGET_DIR="$TMP/target" FIXTURE_CARGO_EXIT=101 FIXTURE_CARGO_BIN="$CLI" BUILD_RC=0 "$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --out "$TMP/snap-stale1v" --verbose
expect "extract: an exported BUILD_RC is ignored" 0 "extracted" -- env NUOCAD_FAKE_CLI="$CLI" BUILD_RC=1 "$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --out "$TMP/snap-rc"
stale
expect "extract: a build that leaves no binary never runs the stale one → E_BUILD" 3 "E_BUILD" -- env -u NUOCAD_FAKE_CLI PATH="$TC:$PATH" CARGO_TARGET_DIR="$TMP/target" "$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --out "$TMP/snap-stale2"
D=$(scratch fakepublish)
expect "extract: NUOCAD_FAKE_CLI with --publish → E_PREREQ" 3 "NUOCAD_FAKE_CLI is set" -- env NUOCAD_FAKE_CLI="$CLI" "$D/scripts/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --publish
expect "extract: the refused publish wrote nothing" 0 "" -- diff -rq "$ROOT/docs/generated" "$D/docs/generated"

# Value: protects=validate-batch refuses what the runtime would refuse or drop (a fractional or negative revision, a
# non-object step or params, unknown keys); fails_when=an envelope check is removed or a null step throws again;
# why_new=Codex reviews reproduced each passing validation; seam=none; no_claim=none beyond protects.
for c in '.operationId = ("o" * 201)@@at most 200 characters' '.steps[0].intent = ("i" * 1001)@@at most 1000 characters' '.expected_revision = -1.5@@non-negative integer' '.steps[0].params = 42@@params must be an object' '.steps[0] = null@@must be an object {command' '.extra = 1@@unknown key extra' '.steps[0].note = "x"@@unknown key note'; do
  jq "${c%%@@*}" "$ROOT/spec/examples/plate.batch.json" > "$TMP/envelope.json"
  expect "validate-batch: ${c%%@@*} rejected" 1 "${c#*@@}" -- bun "$S/lib/validate-batch.ts" "$TMP/envelope.json"
done

# Value: protects=the TS tooling and the doc check run from a checkout whose path contains a space; fails_when=a script
# goes back to new URL(import.meta.url).pathname (it keeps %20 and every read fails); why_new=red team; seam=none;
# no_claim=other special characters.
D=$(scratch "with space")
expect "gen-catalogue: runs from a path with a space" 0 "" -- bun "$D/scripts/gen-catalogue.ts" --check
expect "check-port-docs: runs from a path with a space" 0 "all checks passed" -- "$D/scripts/check-port-docs.sh" --root "$D" --quiet

# Value: protects=the sync reports a unit whose source path is not at head (a typo, or moved upstream) and one whose
# lastReconciled is not an ancestor of head, instead of counting zero commits as unchanged; fails_when=either guard is
# dropped; why_new=Codex adversarial review; seam=a side commit made with commit-tree (HEAD does not move);
# no_claim=paths renamed upstream (reported as missing, not followed).
SIDE=$(git -C "$FAKE" commit-tree "$SHA^{tree}" -p "$SHA" -m "fixture: a side commit")
D=$(scratch srcmiss)
"$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$HEAD2" --cli-bin "$CLI" --out "$D/docs/generated" >/dev/null 2>&1
jq --arg pin "$HEAD2" --arg side "$SIDE" '.pin = $pin | .renames = {} | .pending = [] | .units = [
  {"id":"solid.extrude","kind":"command","source":"crates/engine/src/cmd/featurez.rs:3","target":"docs/cad-api.md","status":"ported","lastReconciled":$pin,"workflowTag":"unresolved","notes":"a typo in the source path"},
  {"id":"sketch.finish","kind":"command","source":"crates/engine/src/cmd/sketch.rs:4","target":"docs/cad-api.md","status":"ported","lastReconciled":$side,"workflowTag":"unresolved","notes":"reconciled on a side commit"}]' "$ROOT/docs/solidcraft-port-ledger.json" > "$D/docs/solidcraft-port-ledger.json"
expect "sync: a missing source path and a non-ancestor baseline both count as changed" 0 "2 changed" -- env NUOCAD_FAKE_CLI="$CLI" sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD3' > '$TMP/sync-miss.md'"
expect "sync: the missing source path is named" 0 "" -- grep -q 'source `crates/engine/src/cmd/featurez.rs` does not exist at' "$TMP/sync-miss.md"
expect "sync: the non-ancestor baseline is named" 0 "" -- grep -q "lastReconciled \`${SIDE:0:12}\` is not an ancestor of" "$TMP/sync-miss.md"

# Value: protects=the FeatureKind parser reads a one-line struct's and enum's members, and refuses a body that opens on
# a later line (a where clause) instead of reading it as empty; fails_when=the one-line branch or the refusal is
# removed; why_new=Codex adversarial review; seam=none; no_claim=other layouts (they fail with E_ENUM_PARSE).
printf 'pub enum FeatureKind {\n    A { e: Extent, d: Dir, g: G<f64> },\n}\npub struct Extent { pub d: Expr, pub dir: Dir }\npub enum Dir { Up { by: u8 }, Down }\npub struct G<T = f64> { pub v: T }\npub struct Unreached<T>\nwhere\n    T: Clone,\n{\n    pub x: T,\n}\n' > "$TMP/oneline.rs"
expect "parse_feature_kinds: one-line bodies (nested braces, generic defaults) keep their members; an unreached where clause is ignored" 0 "" -- sh -c "python3 -I '$S/lib/parse_feature_kinds.py' --file '$TMP/oneline.rs' | jq -e '(.types.Extent.fields | map(.name)) == [\"d\", \"dir\"] and (.types.Dir.variants | map(.name)) == [\"Up\", \"Down\"] and (.types.Dir.variants[0].fields | map(.name)) == [\"by\"] and (.types.G.fields | map(.name)) == [\"v\"]' >/dev/null"
# A newtype reached from FeatureKind (upstream's `pub struct ObjectRef(pub GeoRef);` in document.rs at 54dafd85) is a
# tuple struct whose member is its type, not a `name: Type` field list; fails_when=the struct branch reads a tuple
# struct's declaration line as fields (E_ENUM_PARSE "unexpected line in field list"); why_new=the 54dafd85 sync.
printf 'pub enum FeatureKind {\n    A { to: ObjectRef, w: Wrap },\n}\npub struct ObjectRef(pub GeoRef);\npub struct Wrap(\n    pub u8,\n    pub f64,\n);\npub struct GeoRef { pub id: u64 }\n' > "$TMP/newtype.rs"
expect "parse_feature_kinds: a tuple struct reached from FeatureKind keeps its member types" 0 "" -- sh -c "python3 -I '$S/lib/parse_feature_kinds.py' --file '$TMP/newtype.rs' | jq -e '.types.ObjectRef.kind == \"tuple-struct\" and (.types.ObjectRef.fields | map(.type)) == [\"GeoRef\"] and (.types.Wrap.fields | map(.type)) == [\"u8\", \"f64\"] and (.types.GeoRef.fields | map(.name)) == [\"id\"]' >/dev/null"
printf 'pub enum FeatureKind {\n    A { w: Wrap<u8> },\n}\npub struct Wrap<T>\nwhere\n    T: Clone,\n{\n    pub x: T,\n}\n' > "$TMP/where.rs"
expect "parse_feature_kinds: a body after a where clause → E_ENUM_PARSE" 1 "does not open its body on the declaration line" -- python3 -I "$S/lib/parse_feature_kinds.py" --file "$TMP/where.rs"

# --- sync report v2: keys, ordering, git-only sections, --keep, --no-catalogue, publish --from, ledger tool ------
# Value: protects=a `word:` inside parentheses is prose, not a params key, and "or items:" still is one; a ported id's
# changed params doc gets a word diff; out-of-scope ids collapse to one line; a ported command whose ledger source
# names another file than the registry is flagged; fails_when=keys() goes back to every `word:` (143 false
# params-changed at 22aa00d0), the word diff or the source check is dropped; why_new=the sync runs of 2026-10-25 and
# 2026-11-14 hand-diffed params docs and chased prose keys; seam=none; no_claim=a reply field after a sentence's ". " that reads like a key (sketch.edit's "false:").
q="$CD/prose"; mkdir -p "$q"; cp "$CD/base/solidcraft-features.json" "$q/"
jq '.commands |= map(if .id == "solid.extrude" then .params = "distance: expr (negative: inward); sketch?: id" else . end)' "$CD/base/solidcraft-commands.json" > "$q/b.json"
jq '.commands |= map(if .id == "solid.extrude" then .params = "distance: expr (positive: outward); sketch?: id" else . end)' "$CD/base/solidcraft-commands.json" > "$q/solidcraft-commands.json"
mkdir -p "$q/base"; mv "$q/b.json" "$q/base/solidcraft-commands.json"; cp "$CD/base/solidcraft-features.json" "$q/base/"
expect "catalogue_diff: a word: inside parentheses is wording, not a key" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/ledger.json' --base '$q/base' --head '$q' >'$q/out.md' 2>'$q/summary.json' && jq -e '.params_changed == 0 and .wording_only == 1' '$q/summary.json' >/dev/null"
expect "catalogue_diff: the ported id's reworded doc has a word diff" 0 "" -- grep -qF -- '[-(negative: inward);-]{+(positive: outward);+}' "$q/out.md"
q="$CD/orkey"; mkdir -p "$q"; cp "$CD/base/solidcraft-features.json" "$q/"
jq '.commands |= map(if .id == "solid.extrude" then .params = "distance: expr; sketch?: id; or items: [refs]" elif .id == "inspect.x" then .params = "a: b" else . end)' "$CD/base/solidcraft-commands.json" > "$q/solidcraft-commands.json"
expect "catalogue_diff: \"or items:\" is a key; the ported id comes with a word diff" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/ledger.json' --base '$CD/base' --head '$q' > '$q/out.md' 2>/dev/null && grep -q 'solid.extrude\` \*\*(ported)\*\*: +\[.items.\]' '$q/out.md' && grep -q '^  - words: .*{+id; or items: \[refs\]+}' '$q/out.md'"
expect "catalogue_diff: an out-of-scope id is collapsed to one line" 0 "" -- grep -q '^- out of scope (1): `inspect.x`$' "$q/out.md"
# Value: protects=an added id in a namespace no scope category covers is listed for a decision, and one under an
# excludePrefixes namespace is not; fails_when=the "needs a scope decision" section or classified() is dropped;
# why_new=scope by category (2026-12-04); seam=none; no_claim=check-port-docs (its own cases above).
q="$CD/unclassified"; mkdir -p "$q"; cp "$CD/base/solidcraft-features.json" "$q/"
jq '.commands += [{"id": "drawing.y", "label": "Y", "tab": "", "panel": "", "params": "a: b"}]' "$CD/base/solidcraft-commands.json" > "$q/solidcraft-commands.json"
expect "catalogue_diff: an added id in no scope category needs a decision" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/ledger.json' --base '$CD/base' --head '$q' 2>/dev/null > '$q/out.md'; grep -q '^\*\*Added ids that need a scope decision\*\*' '$q/out.md' && grep -qx -- '- \`drawing.y\`' '$q/out.md'"
jq '.scope.excludePrefixes = ["drawing."]' "$CD/ledger.json" > "$CD/exledger.json"
expect "catalogue_diff: an added id under excludePrefixes needs no decision" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/exledger.json' --base '$CD/base' --head '$q' 2>/dev/null > '$q/ex.md'; grep -q 'drawing.y' '$q/ex.md' && ! grep -q 'need a scope decision' '$q/ex.md'"
jq '.units[0].source = "crates/engine/src/cmd/other.rs:9"' "$CD/ledger.json" > "$CD/srcledger.json"
jq '.commands |= map(if .id == "solid.extrude" then .source = "crates/engine/src/cmd/features.rs:3" else . end)' "$CD/base/solidcraft-commands.json" > "$q/solidcraft-commands.json"
expect "catalogue_diff: a ledger source in another file than the registry's is flagged" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/srcledger.json' --base '$CD/base' --head '$q' 2>/dev/null | grep -q 'solid.extrude\`: ledger \`crates/engine/src/cmd/other.rs:9\`, registry \`crates/engine/src/cmd/features.rs:3\`'"

# Value: protects=a `name?:` is a key wherever it stands (after a sentence, inside parentheses) and a `name:` after a
# sentence's ". " starts a clause; an added id that the ledger already tracks is tagged ported; fails_when=keys() only
# looks at clause starts after `,` `;` `|` again (50 commands lost real keys at 22aa00d0, among them sketch.cancel's
# restore_marker? and sketch.dimension's scale_sketch?), or the added-ids list tags every id "in scope";
# why_new=the 0.42 sync's new keys would have read as wording-only; seam=none; no_claim=prose `word:` after a sentence.
for c in "distance: expr; sketch?: id. Refused when empty. flip?: bool@@flip?" \
         "distance: expr (inward; flip?: bool); sketch?: id@@flip?" \
         "distance: expr; sketch?: id; or {model_edge: [x,y,z]}@@model_edge" \
         "Extrude a profile. distance: expr; sketch?: id@@none"; do
  params=${c%@@*} want=${c#*@@}; q="$CD/key-$want"; mkdir -p "$q"; cp "$CD/base/solidcraft-features.json" "$q/"
  jq --arg p "$params" '.commands |= map(if .id == "solid.extrude" then .params = $p else . end)' "$CD/base/solidcraft-commands.json" > "$q/solidcraft-commands.json"
  if [ "$want" = none ]; then
    expect "catalogue_diff: a key after a sentence's \". \" is the same key ('$params')" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/ledger.json' --base '$CD/base' --head '$q' >/dev/null 2>'$q/summary.json' && jq -e '.params_changed == 0 and .wording_only == 1' '$q/summary.json' >/dev/null"
  else
    expect "catalogue_diff: '$want' in '$params' is a key" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/ledger.json' --base '$CD/base' --head '$q' 2>/dev/null | grep -qF \"solid.extrude\\\` **(ported)**: +['$want'] −[]\""
  fi
done
q="$CD/addported"; mkdir -p "$q"; cp "$CD/base/solidcraft-features.json" "$q/"
jq '.commands |= map(select(.id != "solid.extrude"))' "$CD/base/solidcraft-commands.json" > "$q/solidcraft-commands.json"
expect "catalogue_diff: an added id the ledger tracks is tagged ported" 0 "" -- sh -c "python3 -I '$S/lib/catalogue_diff.py' --ledger '$CD/ledger.json' --base '$q' --head '$CD/base' 2>/dev/null | grep -qF -- '- \`solid.extrude\` **(ported)**'"

elif part 6; then
upstream_renames
upstream_rewords
failing_cli
# Value: protects=the git-only sections (build inputs, design format, oracle cases, UI commits, ported units grouped
# per source file) print before the head-side build, so a failed or slow build still leaves them on stdout; --keep
# keeps the head snapshot, events.json and ui-commits.txt, and a second run at the same head reuses the snapshot;
# --no-catalogue skips the build; fails_when=a section is dropped, the sections wait for the build again, --keep
# stops keeping or reusing, or grouping goes back to one block per unit; why_new=every sync run waited minutes for
# the build, rebuilt the snapshot for --publish, and read the same sketch.rs commits under 22 units; seam=a stub
# CLI, and a failing one to prove nothing was built; no_claim=a real cargo build.
mkdir -p "$FAKE/tests/oracle/01-box" "$FAKE/tests/oracle/02-new" "$FAKE/crates/doc/src/format/v3" "$FAKE/crates/doc/src/format/pending"
printf '{"features": [{"op": "sketch"}, {"op": "extrude"}, {"op": "sketch"}]}\n' > "$FAKE/tests/oracle/01-box/recipe.json"
printf '{"features": [{"op": "fillet"}]}\n' > "$FAKE/tests/oracle/02-new/recipe.json"
printf '# lock\n[[package]]\nname = "nuocad-fixture"\nversion = "0.0.1"\n\n[[package]]\nname = "serde"\nversion = "1.0.1"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n' > "$FAKE/Cargo.lock"
printf 'fn main() {}\n' > "$FAKE/crates/doc/build.rs"
printf '// a format change\n' > "$FAKE/crates/doc/src/format/v3/a.rs"
printf '# pending\n' > "$FAKE/crates/doc/src/format/pending/README.md"
printf '// pending change\n' > "$FAKE/crates/doc/src/format/pending/b.rs"
git -C "$FAKE" add -A && git -C "$FAKE" commit -q -m "fixture: oracle cases, a crate, a build script, format folders"
HEAD4=$(git -C "$FAKE" rev-parse HEAD)
D=$(scratch syncv2)
"$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --cli-bin "$CLI" --out "$D/docs/generated" >/dev/null 2>&1
# The stub prints today's registry at every rev: give the pin side solid.extrude's params doc before "taper?".
jq '.commands |= map(if .id == "solid.extrude" then .params = "distance: expr; sketch?: id" else . end)' "$D/docs/generated/solidcraft-commands.json" > "$D/c.json" && mv "$D/c.json" "$D/docs/generated/solidcraft-commands.json"
jq --arg pin "$SHA" '.pin = $pin | .renames = {} | .pending = [] | .ui = {"baseline": $pin, "paths": ["crates/engine/src/cmd"]} | .units = [
  {"id":"solid.extrude","kind":"command","source":"crates/engine/src/cmd/features.rs:3","target":"docs/cad-api.md","status":"ported","lastReconciled":$pin,"workflowTag":"unresolved","notes":"fixture"},
  {"id":"solid.fillet","kind":"command","source":"crates/engine/src/cmd/features.rs:4","target":"docs/cad-api.md","status":"reconciled","lastReconciled":$pin,"workflowTag":"unresolved","notes":"fixture"},
  {"id":"sketch.finish","kind":"command","source":"crates/engine/src/cmd/sketch.rs:4","target":"docs/cad-api.md","status":"ported","lastReconciled":$pin,"workflowTag":"unresolved","notes":"fixture"},
  {"id":"tests/oracle/01-box","kind":"fixture","source":"tests/oracle/01-box/recipe.json","target":"docs/cad-api.md","status":"ported","lastReconciled":$pin,"workflowTag":"unresolved","notes":"fixture"}]' "$ROOT/docs/solidcraft-port-ledger.json" > "$D/docs/solidcraft-port-ledger.json"
expect "sync: the git-only sections are on stdout although the build fails" 1 "" -- env NUOCAD_FAKE_CLI="$TMP/failing-cli" sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD4' > '$TMP/v2-early.md'"
expect "sync: ...and the ported units were among them" 0 "" -- grep -q '^### Ported units against their own baseline' "$TMP/v2-early.md"
expect "sync: --keep keeps the head snapshot, the events and the UI commits" 0 "3 changed, 1 params-changed" -- env NUOCAD_FAKE_CLI="$CLI" sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD4' --keep '$TMP/keep' > '$TMP/v2.md' && test -f '$TMP/keep/head/manifest.json' && test -f '$TMP/keep/events.json' && test -s '$TMP/keep/ui-commits.txt'"
expect "sync: a second run at the same head reuses the kept snapshot" 0 "reusing the head-side snapshot" -- env NUOCAD_FAKE_CLI="$TMP/failing-cli" sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD4' --keep '$TMP/keep' >/dev/null"
cp -R "$TMP/keep" "$TMP/keep-cargo"; jq '.cli = "cargo build"' "$TMP/keep/head/manifest.json" > "$TMP/keep-cargo/head/manifest.json"
expect "sync: a kept snapshot from another CLI than this run's is not reused" 1 "extracting the head side" -- env NUOCAD_FAKE_CLI="$TMP/failing-cli" sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD4' --keep '$TMP/keep-cargo' >/dev/null"
expect "sync: two units on one source file share one entry" 0 "" -- grep -q "^- \`crates/engine/src/cmd/features.rs\` since \`${SHA:0:12}\`: \*\*1 commits\*\*; units \`command:solid.extrude\`, \`command:solid.fillet\`$" "$TMP/v2.md"
expect "sync: build inputs name the new crate and build script" 0 "" -- sh -c "grep -q 'new \`serde\` 1.0.1 (registry' '$TMP/v2.md' && grep -q 'A crates/doc/build.rs' '$TMP/v2.md'"
expect "sync: the design format is the last v<N> folder plus pending changes" 0 "" -- grep -q '`FORMAT` \*\*none → 4\*\*' "$TMP/v2.md"
expect "sync: oracle cases with their ops and NuoCAD's use" 0 "" -- sh -c "grep -q '^| \`01-box\` | added | sketch, extrude | \*\*yes\*\* |$' '$TMP/v2.md' && grep -q '^| \`02-new\` | added | fillet | no |$' '$TMP/v2.md'"
expect "sync: UI commits since ui.baseline" 0 "" -- grep -q 'commits touch .* files under `crates/engine/src/cmd` since `ui.baseline`' "$TMP/v2.md"
expect "sync: --no-catalogue builds nothing" 0 "catalogue not diffed" -- env NUOCAD_FAKE_CLI="$TMP/failing-cli" sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD4' --no-catalogue > /dev/null"
# Value: protects=a sync with no window, no changed unit and no event still reports the UI section when ui.baseline is
# off head's history, and --keep drops an earlier run's events.json; fails_when=the nothing-to-report test ignores the UI
# count again, or the keep directory keeps stale files; why_new=at the 0.42 pin the sync printed nothing over 1185
# untriaged UI commits; seam=none; no_claim=a positive UI count at head == pin (the fake repo has no commit before it).
cp "$D/docs/solidcraft-port-ledger.json" "$TMP/v2-ledger.saved"
UIOFF=$(git -C "$FAKE" commit-tree "$SHA^{tree}" -m "fixture: a UI baseline off head's history")
jq --arg b "$UIOFF" '.ui.baseline = $b' "$TMP/v2-ledger.saved" > "$D/docs/solidcraft-port-ledger.json"
mkdir -p "$TMP/keep-stale"; printf '[{"unit": "command:solid.extrude", "what": "stale", "seenAt": "%s"}]\n' "$SHA" > "$TMP/keep-stale/events.json"
expect "sync: an off-history ui.baseline is reported although nothing else moved" 0 "ui baseline unusable" -- sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$SHA' --no-catalogue --keep '$TMP/keep-stale' > '$TMP/uioff.md' && grep -q 'is not an ancestor of' '$TMP/uioff.md'"
expect "sync: --keep drops an earlier run's events.json" 0 "" -- test ! -e "$TMP/keep-stale/events.json"
cp "$TMP/v2-ledger.saved" "$D/docs/solidcraft-port-ledger.json"
# Value: protects=build inputs show a second version beside an existing crate and a same-version switch from crates.io to
# a git source with its URL; fails_when=crates are grouped by name again (a second version vanished, a source switch
# read "1.0.1 → 1.0.1"); why_new=the v2 case only adds a new crate; seam=none; no_claim=.cargo/config and [patch] entries.
git -C "$FAKE" worktree add -q -b crates "$TMP/fake-crates" "$HEAD4"
printf '# lock\n[[package]]\nname = "nuocad-fixture"\nversion = "0.0.1"\n\n[[package]]\nname = "serde"\nversion = "1.0.1"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n\n[[package]]\nname = "serde"\nversion = "2.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n' > "$TMP/fake-crates/Cargo.lock"
git -C "$TMP/fake-crates" commit -q -am "fixture: a second serde version"; CR1=$(git -C "$TMP/fake-crates" rev-parse HEAD)
printf '# lock\n[[package]]\nname = "nuocad-fixture"\nversion = "0.0.1"\n\n[[package]]\nname = "serde"\nversion = "1.0.1"\nsource = "git+https://example.invalid/serde#abc123"\n' > "$TMP/fake-crates/Cargo.lock"
git -C "$TMP/fake-crates" commit -q -am "fixture: serde from a git fork"; CR2=$(git -C "$TMP/fake-crates" rev-parse HEAD)
git -C "$FAKE" worktree remove --force "$TMP/fake-crates"
expect "sync: build inputs show a second version of a crate" 0 "" -- sh -c "python3 -I '$S/lib/sync_git_sections.py' --repo '$FAKE' --ledger '$D/docs/solidcraft-port-ledger.json' --since '$HEAD4' --head '$CR1' 2>/dev/null | grep -qF -- '- \`serde\` adds 2.0.0 (registry) beside its other versions'"
expect "sync: build inputs show a crate moving to a git source" 0 "" -- sh -c "python3 -I '$S/lib/sync_git_sections.py' --repo '$FAKE' --ledger '$D/docs/solidcraft-port-ledger.json' --since '$HEAD4' --head '$CR2' 2>/dev/null | grep -qF -- '- \`serde\` 1.0.1 (registry) → 1.0.1 (git+https://example.invalid/serde#abc123)'"
git clone -q "$FAKE" "$TMP/behind" && git -C "$TMP/behind" reset -q --hard HEAD~1
expect "sync: a checkout behind its upstream branch gets a note" 0 "is 1 commits behind" -- sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$TMP/behind' --no-catalogue > /dev/null"
# Value: protects=a crash of sync_git_sections.py stops the sync with E_PREREQ (exit 3) naming the git-only sections, the
# traceback on stderr; fails_when=the `if ! python3` guard or its cat of the traceback is dropped (set -e exits 1, no code);
# why_new=no sync case made the git-only sections crash; seam=none (a ledger ui block without paths: the sync never
# validates the ledger); no_claim=which other ledger shapes crash it.
cp "$D/docs/solidcraft-port-ledger.json" "$TMP/v2-ledger.saved"
jq 'del(.ui.paths)' "$TMP/v2-ledger.saved" > "$D/docs/solidcraft-port-ledger.json"
expect "sync: a crash in the git-only sections → E_PREREQ, exit 3" 3 "E_PREREQ: missing prerequisite: the git-only report sections" -- sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD4' --no-catalogue >'$TMP/gitcrash.md' 2>'$TMP/gitcrash.err'; rc=\$?; cat '$TMP/gitcrash.err' >&2; exit \$rc"
expect "sync: ...with the traceback on stderr and nothing on stdout" 0 "" -- sh -c "grep -q \"KeyError: 'paths'\" '$TMP/gitcrash.err' && test ! -s '$TMP/gitcrash.md'"
cp "$TMP/v2-ledger.saved" "$D/docs/solidcraft-port-ledger.json"

# Value: protects=extract --publish --from publishes a kept snapshot without building, and only one from a cargo build
# by this extractor version at the --rev asked for; fails_when=one of the three guards is dropped; why_new=each pin move
# built upstream three times; seam=the manifest's cli field edited to stand in for a cargo build; no_claim=a real build.
expect "extract: --publish --from refuses a stub snapshot" 3 "a snapshot from a cargo build" -- env -u NUOCAD_FAKE_CLI "$D/scripts/solidcraft-extract.sh" --publish --from "$TMP/keep/head" --rev "$HEAD4"
cp -R "$TMP/keep/head" "$TMP/built"; jq '.cli = "cargo build"' "$TMP/keep/head/manifest.json" > "$TMP/built/manifest.json"
expect "extract: --publish --from refuses a snapshot of another rev" 2 "E_PIN_MISSING" -- env -u NUOCAD_FAKE_CLI "$D/scripts/solidcraft-extract.sh" --publish --from "$TMP/built" --rev "$SHA"
jq '.extractorVersion = 1' "$TMP/built/manifest.json" > "$TMP/old-manifest.json"; cp -R "$TMP/built" "$TMP/old"; mv "$TMP/old-manifest.json" "$TMP/old/manifest.json"
expect "extract: --publish --from refuses an older extractor's snapshot" 3 "extractor version" -- env -u NUOCAD_FAKE_CLI "$D/scripts/solidcraft-extract.sh" --publish --from "$TMP/old" --rev "$HEAD4"
# Value: protects=--publish --from refuses a snapshot whose JSON is from another extraction than its manifest; fails_when=the
# per-file sha check is dropped; why_new=the guards above read the manifest only; seam=none; no_claim=a run interrupted
# mid-copy (the manifest is copied last, and check-port-docs compares the published SHAs).
cp -R "$TMP/built" "$TMP/mixed"; jq '.sha = "0000000000000000000000000000000000000000"' "$TMP/built/solidcraft-features.json" > "$TMP/mixed/solidcraft-features.json"
expect "extract: --publish --from refuses JSON from another extraction" 3 "solidcraft-features.json is not from the manifest's extraction" -- env -u NUOCAD_FAKE_CLI "$D/scripts/solidcraft-extract.sh" --publish --from "$TMP/mixed" --rev "$HEAD4"
# Value: protects=--publish --from checks every published file before copying any, so an incomplete snapshot leaves
# docs/generated/ untouched; fails_when=the presence check moves into the copy loop or is dropped (cp fails midway and
# publishes the first three files); why_new=the guards above all reject a complete snapshot; seam=none; no_claim=a
# snapshot with a file present but corrupt.
cp -R "$TMP/built" "$TMP/partial"; rm "$TMP/partial/solidcraft-features.md"; cp -R "$D/docs/generated" "$TMP/gen-before"
expect "extract: --publish --from refuses a snapshot missing a file and copies nothing" 3 "E_PREREQ: missing prerequisite: $TMP/partial/solidcraft-features.md" -- sh -c "env -u NUOCAD_FAKE_CLI '$D/scripts/solidcraft-extract.sh' --publish --from '$TMP/partial' --rev '$HEAD4'; rc=\$?; diff -rq '$TMP/gen-before' '$D/docs/generated' >&2 || exit 99; exit \$rc"
# Value: protects=--from is a usage error (exit 2) without --publish and together with --repo, and copies nothing;
# fails_when=either usage_fail in the --from branch is dropped (the built snapshot is then published); why_new=the --from
# cases above all pass --publish and no --repo; seam=none; no_claim=none beyond protects.
expect "extract: --from without --publish → usage, exit 2" 2 "--from works with --publish only" -- env -u NUOCAD_FAKE_CLI "$D/scripts/solidcraft-extract.sh" --from "$TMP/built" --rev "$HEAD4"
expect "extract: --from with --repo → usage, exit 2" 2 "--from takes no --repo" -- env -u NUOCAD_FAKE_CLI "$D/scripts/solidcraft-extract.sh" --publish --from "$TMP/built" --repo "$FAKE" --rev "$HEAD4"
expect "extract: ...neither wrote into docs/generated" 0 "" -- diff -rq "$TMP/gen-before" "$D/docs/generated"
expect "extract: --publish --from publishes a built snapshot without building" 0 "published" -- env -u NUOCAD_FAKE_CLI PATH="/usr/bin:/bin:$(dirname "$(command -v jq)")" "$D/scripts/solidcraft-extract.sh" --publish --from "$TMP/built" --rev "${HEAD4:0:12}"
expect "extract: the published manifest is the snapshot's" 0 "" -- sh -c "test \"\$(jq -r .sha '$D/docs/generated/manifest.json')\" = '$HEAD4'"

# Value: protects=the ledger tool refuses what the triage rules forbid (reconcile without a decision note or on a
# not_started row, advance over a changed source file, a short SHA) and writes the rest with the notes format, the
# pending dedupe and a fresh render; fails_when=a guard is dropped or a write skips the render; why_new=every sync run
# edited the ledger with throwaway Python; seam=none; no_claim=none beyond protects.
L="bun $D/scripts/ledger.ts"
expect "ledger: status lists the pin and the ported rows" 0 "" -- sh -c "$L status | grep -q '^pin $SHA' && $L status | grep -q 'command:sketch.finish'"
expect "ledger: reconcile needs a note" 2 "--note is required" -- $L reconcile solid.extrude --head "$HEAD4" --repo "$FAKE"
expect "ledger: a short SHA is refused" 2 "full 40-character SHA" -- $L reconcile solid.extrude --head "${HEAD4:0:12}" --note x
expect "ledger: advance refuses a unit whose source changed" 1 "1 commits touch crates/engine/src/cmd/features.rs" -- $L advance solid.extrude sketch.finish --head "$HEAD4" --repo "$FAKE"
cp "$D/docs/solidcraft-port-ledger.json" "$TMP/ledger.saved"
jq '(.units[] | select(.id == "tests/oracle/01-box")).source = "tests/oracle/01-boxx/recipe.json"' "$TMP/ledger.saved" > "$D/docs/solidcraft-port-ledger.json"
expect "ledger: advance refuses a unit whose source does not exist at head" 1 "source tests/oracle/01-boxx/recipe.json does not exist" -- $L advance tests/oracle/01-box --head "$HEAD4" --repo "$FAKE"
cp "$TMP/ledger.saved" "$D/docs/solidcraft-port-ledger.json"
# Value: protects=advance refuses a row whose lastReconciled is not an ancestor of --head and writes nothing;
# fails_when=the merge-base --is-ancestor guard is dropped (a side-branch baseline counts 0 commits and advances);
# why_new=the advance cases above only use baselines on the head's history; seam=none; no_claim=none beyond protects.
SIDE=$(git -C "$FAKE" commit-tree "$HEAD4^{tree}" -p "$SHA" -m "fixture: a side-branch baseline")
jq --arg s "$SIDE" '(.units[] | select(.id == "sketch.finish")).lastReconciled = $s' "$TMP/ledger.saved" > "$D/docs/solidcraft-port-ledger.json"
cp "$D/docs/solidcraft-port-ledger.json" "$TMP/ledger.side"
expect "ledger: advance refuses a baseline that is not an ancestor of head, nothing written" 1 "is not an ancestor of ${HEAD4:0:12}" -- sh -c "$L advance sketch.finish --head '$HEAD4' --repo '$FAKE'; rc=\$?; cmp -s '$TMP/ledger.side' '$D/docs/solidcraft-port-ledger.json' || exit 99; exit \$rc"
cp "$TMP/ledger.saved" "$D/docs/solidcraft-port-ledger.json"
expect "ledger: advance moves a unit whose source did not change" 0 "advanced 1 rows" -- $L advance sketch.finish --head "$HEAD4" --repo "$FAKE"
expect "ledger: reconcile records the decision, once for a row named twice" 0 "reconciled command:solid.extrude at" -- $L reconcile command:solid.extrude solid.extrude --head "$HEAD4" --repo "$FAKE" --note "decision: preserve"
expect "ledger: the row and the render carry it" 0 "" -- sh -c "jq -e --arg h '$HEAD4' '.units[] | select(.id == \"solid.extrude\") | .status == \"reconciled\" and .lastReconciled == \$h and (.notes | endswith(\"; ${HEAD4:0:12}: decision: preserve\")) and ([.notes | scan(\"decision: preserve\")] | length == 1)' '$D/docs/solidcraft-port-ledger.json' >/dev/null && grep -q '\`solid.extrude\` | command .* | reconciled | \`${HEAD4:0:12}\`' '$D/docs/solidcraft-port-ledger.md'"
# Value: protects=reconcile needs --repo and a --head that is a commit there, descending from the row's lastReconciled; a
# whitespace-only note is refused; fails_when=the head is written unchecked (a typo makes later syncs skip the row);
# why_new=reconcile took any 40-hex string; seam=none; no_claim=port's own head check (same helper).
expect "ledger: reconcile needs --repo" 2 "--repo is required" -- $L reconcile solid.extrude --head "$HEAD4" --note x
expect "ledger: a --head that is not a commit in --repo is refused" 1 "is not a commit in" -- $L reconcile solid.extrude --head 1234567890123456789012345678901234567890 --repo "$FAKE" --note x
expect "ledger: a --head off the row's history is refused" 1 "does not descend from its lastReconciled" -- $L reconcile solid.extrude --head "$SIDE" --repo "$FAKE" --note x
expect "ledger: a whitespace-only note is refused" 2 "--note is required" -- $L reconcile solid.extrude --head "$HEAD4" --repo "$FAKE" --note "   "
expect "ledger: pending add skips duplicates" 0 "added 0 pending events (1 already there)" -- sh -c "$L pending add '$TMP/keep/events.json' 2>/dev/null; $L pending add '$TMP/keep/events.json'"
# Value: protects=pending clear --match drops only the unit's events whose `what` contains the text; fails_when=the
# --match branch of the filter is lost and a narrow clear drops every pending event of the unit; why_new=the clear
# case below drops all of a unit's events; seam=none; no_claim=none beyond protects.
printf '[{"unit": "command:solid.extrude", "what": "zz-match-me: a second event", "seenAt": "%s"}]\n' "$HEAD4" > "$TMP/second-event.json"
expect "ledger: pending clear --match drops only the matching event" 0 "cleared 1 pending events of command:solid.extrude" -- sh -c "$L pending add '$TMP/second-event.json' 2>/dev/null && $L pending clear solid.extrude --match zz-match && jq -e '[.pending[] | select(.unit == \"command:solid.extrude\")] | length == 1 and all(.what | contains(\"zz-match\") | not)' '$D/docs/solidcraft-port-ledger.json' >/dev/null"
expect "ledger: pending clear drops a unit's events" 0 "cleared 1 pending events of command:solid.extrude" -- $L pending clear solid.extrude
# Value: protects=--match "" is refused (it matched every event), pending add refuses events for units the ledger has no
# row for and adds a duplicate within one file once, and a write waits for no one but refuses while another ledger.ts
# holds the lock, taking over a lock whose process is gone; fails_when=one of these guards is dropped; why_new=the
# adversarial review found each; seam=none; no_claim=the compare-before-rename check (no race is forced here).
expect "ledger: pending clear --match \"\" is refused" 2 "--match needs a non-empty text" -- $L pending clear solid.extrude --match ""
printf '[{"unit": "command:solid.nope", "what": "x", "seenAt": "%s"}]\n' "$HEAD4" > "$TMP/unknown-unit.json"
expect "ledger: pending add refuses an event for a unit with no row" 1 "names units the ledger has no row for: command:solid.nope" -- $L pending add "$TMP/unknown-unit.json"
printf '[{"unit": "command:sketch.finish", "what": "twice", "seenAt": "%s"}, {"unit": "command:sketch.finish", "what": "twice", "seenAt": "%s"}]\n' "$HEAD4" "$HEAD4" > "$TMP/twice.json"
expect "ledger: a duplicate within one events file is added once" 0 "added 1 pending events" -- $L pending add "$TMP/twice.json"
expect "ledger: ...and cleared" 0 "cleared 1 pending events of command:sketch.finish" -- $L pending clear sketch.finish
printf '%s' "$$" > "$D/docs/.solidcraft-port-ledger.lock"
expect "ledger: a write refuses while another ledger.ts holds the lock" 1 "is writing the ledger" -- $L set-ui-baseline "$HEAD4"
printf '%s' "$(sh -c 'echo $$')" > "$D/docs/.solidcraft-port-ledger.lock"
expect "ledger: a lock whose process is gone is taken over and released" 0 "ui.baseline set to" -- sh -c "$L set-ui-baseline '$HEAD4' && test ! -e '$D/docs/.solidcraft-port-ledger.lock'"
expect "ledger: port refuses a row that is already ported" 1 "is ported" -- $L port sketch.finish --head "$HEAD4" --repo "$FAKE" --target docs/cad-api.md --note x
# Value: protects=add makes a not_started fixture or skill row in gen-ledger-units' order (kind, then id), once, from a
# source that exists upstream, and nothing for a command or a missing source; fails_when=a guard is dropped or the row
# lands out of order (gen-ledger-units --check would then report the ledger stale); why_new=new oracle fixtures had no
# way into the ledger but a hand edit; seam=none; no_claim=none beyond protects.
expect "ledger: add refuses a command row" 2 "fixture and skill rows only" -- $L add command:solid.box --source crates/engine/src/cmd/features.rs --head "$HEAD4" --repo "$FAKE"
expect "ledger: add refuses a source missing upstream" 1 "does not exist at" -- $L add fixture:tests/oracle/03-zz --source tests/oracle/03-zz/expected.json --head "$HEAD4" --repo "$FAKE"
expect "ledger: add refuses a row that exists" 1 "already has a row" -- $L add fixture:tests/oracle/01-box --source crates/engine/src/cmd/features.rs --head "$HEAD4" --repo "$FAKE"
expect "ledger: add makes a not_started row in sorted order" 0 "added fixture:tests/oracle/03-zz (not_started)" -- $L add fixture:tests/oracle/03-zz --source crates/engine/src/cmd/features.rs --head "$HEAD4" --repo "$FAKE"
expect "ledger: ...in id order among the fixtures, and port then takes it" 0 "ported fixture:tests/oracle/03-zz" -- sh -c "jq -e '[.units[] | select(.kind == \"fixture\") | .id] | . == sort and index(\"tests/oracle/03-zz\") == index(\"tests/oracle/01-box\") + 1' '$D/docs/solidcraft-port-ledger.json' >/dev/null && $L port tests/oracle/03-zz --head '$HEAD4' --repo '$FAKE' --target docs/cad-api.md --note x"
# Value: protects=add takes one kind:id, and a skill row (the last kind in gen-ledger-units' order, none in the ledger
# yet) goes after every fixture; fails_when=the arity guard is dropped (the second id ignored) or the no-later-row case
# inserts at index -1 (before the last fixture); why_new=the rows above add fixtures between fixtures; seam=none;
# no_claim=none beyond protects.
expect "ledger: add refuses two kind:ids" 2 "add takes one kind:id" -- $L add fixture:tests/oracle/04-a fixture:tests/oracle/05-b --source crates/engine/src/cmd/features.rs --head "$HEAD4" --repo "$FAKE"
expect "ledger: add puts a skill row after every fixture" 0 "added skill:solidcraft-sync (not_started)" -- sh -c "$L add skill:solidcraft-sync --source crates/engine/src/cmd/features.rs --head '$HEAD4' --repo '$FAKE' && jq -e '.units[-1] == {id: \"solidcraft-sync\", kind: \"skill\", source: \"crates/engine/src/cmd/features.rs\", target: null, status: \"not_started\", lastReconciled: null, workflowTag: \"unresolved\", notes: \"\"} and .units[-2].kind == \"fixture\"' '$D/docs/solidcraft-port-ledger.json' >/dev/null"
expect "ledger: set-ui-baseline" 0 "ui.baseline set to ${HEAD4:0:12}" -- $L set-ui-baseline "$HEAD4"
printf '[{"unit": "command:solid.extrude", "what": "x", "seenAt": "%s", "since": "not-a-sha"}]\n' "$HEAD4" > "$TMP/bad-events.json"
cp "$D/docs/solidcraft-port-ledger.json" "$TMP/ledger.before"; cp "$D/docs/solidcraft-port-ledger.md" "$TMP/ledger-md.before"
expect "ledger: a write the schema rejects changes nothing" 1 "the ledger and its render are unchanged" -- $L pending add "$TMP/bad-events.json"
expect "ledger: ...the JSON and the render are as before, no temp file left" 0 "" -- sh -c "cmp -s '$TMP/ledger.before' '$D/docs/solidcraft-port-ledger.json' && cmp -s '$TMP/ledger-md.before' '$D/docs/solidcraft-port-ledger.md' && ! ls '$D/docs/' | grep -q '\.tmp\$'"
# Value: protects=pending add refuses an events file that is not an array of {unit, what, seenAt} (an object, no
# seenAt, a non-hex seenAt) and writes nothing; fails_when=the shape check is dropped or loosened; why_new=the bad-events
# case above passes the shape check and fails in the validator; seam=none; no_claim=events naming no ledger row.
for c in '{}' '[{"unit": "command:solid.extrude", "what": "x"}]' '[{"unit": "command:solid.extrude", "what": "x", "seenAt": "HEAD"}]'; do
  printf '%s\n' "$c" > "$TMP/shape-events.json"
  expect "ledger: pending add refuses $c, nothing written" 1 "is not an array of {unit, what, seenAt}" -- sh -c "$L pending add '$TMP/shape-events.json'; rc=\$?; cmp -s '$TMP/ledger.before' '$D/docs/solidcraft-port-ledger.json' && cmp -s '$TMP/ledger-md.before' '$D/docs/solidcraft-port-ledger.md' || exit 99; exit \$rc"
done

# Value: protects=reconcile refuses a not_started row even when it already names a target (the validator cannot catch
# that one); port makes a not_started row ported with target, head and a "<sha12>: note"; set-pin writes pin, date and
# version and re-renders; fails_when=reconcile's status guard is dropped, or port/set-pin stop writing a field;
# why_new=the ledger cases above never name a not_started row and never move the pin; seam=none; no_claim=port's
# target-exists guard (validate-ledger refuses that write too).
jq '.units += [{"id":"sketch.cancel","kind":"command","source":"crates/engine/src/cmd/sketch.rs:5","target":"docs/cad-api.md","status":"not_started","lastReconciled":null,"workflowTag":"unresolved","notes":""},
  {"id":"sketch.create","kind":"command","source":"crates/engine/src/cmd/sketch.rs:2","target":null,"status":"not_started","lastReconciled":null,"workflowTag":"unresolved","notes":""}]' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect "ledger: reconcile refuses a not_started row that already has a target" 1 "command:sketch.cancel is not_started" -- $L reconcile sketch.cancel --head "$HEAD4" --repo "$FAKE" --note x
expect "ledger: port makes a not_started row ported with target, head and note" 0 "ported command:sketch.create at ${HEAD4:0:12}" -- sh -c "$L port sketch.create --head '$HEAD4' --repo '$FAKE' --target 'docs/cad-api.md#sketch' --note 'first port' && jq -e --arg h '$HEAD4' '.units[] | select(.id == \"sketch.create\") | .status == \"ported\" and .target == \"docs/cad-api.md#sketch\" and .lastReconciled == \$h and .notes == \"${HEAD4:0:12}: first port\"' '$D/docs/solidcraft-port-ledger.json' >/dev/null"
expect "ledger: set-pin writes pin, date and version, and re-renders" 0 "pin set to ${HEAD4:0:12} (0.99.0, 2026-11-16)" -- sh -c "$L set-pin '$HEAD4' --date 2026-11-16 --version 0.99.0 && jq -e --arg h '$HEAD4' '.pin == \$h and .pinDate == \"2026-11-16\" and .pinVersion == \"0.99.0\"' '$D/docs/solidcraft-port-ledger.json' >/dev/null && grep -q \"^Pin: \\\`$HEAD4\\\` (2026-11-16)\" '$D/docs/solidcraft-port-ledger.md'"
# Value: protects=a unit spec naming no row, or a bare id two rows of different kinds share, is refused (fix: kind:id)
# and nothing is written; fails_when=find() drops either refusal (an unknown id then crashes, a shared id edits the first
# row); why_new=every ledger case above names one existing row; seam=none; no_claim=none beyond protects.
cp "$D/docs/solidcraft-port-ledger.json" "$TMP/ledger.find"
jq --arg h "$HEAD4" '.units += [{"id":"sketch.finish","kind":"fixture","source":"tests/oracle/01-box/recipe.json","target":"docs/cad-api.md","status":"ported","lastReconciled":$h,"workflowTag":"unresolved","notes":"fixture: shares an id"}]' "$TMP/ledger.find" > "$D/docs/solidcraft-port-ledger.json"
cp "$D/docs/solidcraft-port-ledger.json" "$TMP/ledger.find.before"; cp "$D/docs/solidcraft-port-ledger.md" "$TMP/ledger-md.find.before"
unchanged="cmp -s '$TMP/ledger.find.before' '$D/docs/solidcraft-port-ledger.json' && cmp -s '$TMP/ledger-md.find.before' '$D/docs/solidcraft-port-ledger.md'"
expect "ledger: a unit that names no row is refused, nothing written" 1 "no ledger row solid.nope" -- sh -c "$L reconcile solid.nope --head '$HEAD4' --repo '$FAKE' --note x; rc=\$?; $unchanged || exit 99; exit \$rc"
expect "ledger: a bare id two rows share is refused with kind:id as the fix, nothing written" 1 "sketch.finish names 2 rows (command:sketch.finish, fixture:sketch.finish)" -- sh -c "$L reconcile sketch.finish --head '$HEAD4' --repo '$FAKE' --note x 2>'$TMP/find.err'; rc=\$?; cat '$TMP/find.err' >&2; grep -q '^fix: name the row as kind:id\$' '$TMP/find.err' && $unchanged || exit 99; exit \$rc"
cp "$TMP/ledger.find" "$D/docs/solidcraft-port-ledger.json"

elif part 7; then
# Value: protects=the counts the docs quote at the pin (upstream commands, scope, variants, types, disabled, tools, the
# pin, ATTRIBUTION's generated rows) are checked against the snapshot, and a reworded sentence is reported, not
# skipped; fails_when=a fact or the not-found branch is dropped; why_new=two pin moves left stale counts that only a
# /ship docs audit caught; seam=none; no_claim=counts outside FACTS (the per-namespace scope breakdown).
# The pin's facts come from the committed snapshot and ledger, so these cases survive a pin move.
CMDS=$(jq -r '.commandCount' "$ROOT/docs/generated/manifest.json"); PINFULL=$(jq -r '.pin' "$ROOT/docs/solidcraft-port-ledger.json")
D=$(scratch pinfact); sed -i.bak "s/($CMDS rows at/(645 rows at/" "$D/docs/solidcraft-porting-guide.md" && rm -f "$D/docs/solidcraft-porting-guide.md.bak"
expect_later "check-port-docs: a stale count → E_STALE_PIN_FACT" 1 "says cmds 645" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch pinrepeat); printf '\nA repeated fact (645 rows at `%s`).\n' "$(jq -r '.pin[:8]' "$ROOT/docs/solidcraft-port-ledger.json")" >> "$D/docs/solidcraft-porting-guide.md"
expect_later "check-port-docs: a stale repeat of a correct count → E_STALE_PIN_FACT" 1 "says cmds 645" -- "$S/check-port-docs.sh" --root "$D" --quiet
expect "check-port-docs: --help prints the whole header" 0 "pin-dependent counts the docs quote" -- "$S/check-port-docs.sh" --help
# Value: protects=check-port-docs refuses published JSON at another SHA than its manifest, and a run where count-tool-tokens
# gives no tool count; fails_when=the per-file SHA compare or the empty-TOOLS check is dropped (the tools facts were
# skipped silently); why_new=the adversarial review found both; seam=none; no_claim=which count-tool-tokens failures occur.
D=$(scratch pinmixed); jq '.sha = "0000000000000000000000000000000000000000"' "$D/docs/generated/solidcraft-features.json" > "$D/f.json" && mv "$D/f.json" "$D/docs/generated/solidcraft-features.json"
expect_later "check-port-docs: JSON at another SHA than the manifest → E_MANIFEST" 1 "a mixed snapshot" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch notools); printf 'process.exit(1);\n' > "$D/scripts/count-tool-tokens.ts"
expect_later "check-port-docs: no tool count from count-tool-tokens → E_STALE_PIN_FACT" 1 "gave no tool count" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch pinattr); sed -i.bak "/^| \`docs\/generated\/solidcraft-features.json\`/s/$PINFULL/2741cd9a8b0b84b7d33001d8f9473198b5d53f73/" "$D/ATTRIBUTION.md" && rm -f "$D/ATTRIBUTION.md.bak"
expect_later "check-port-docs: an ATTRIBUTION row at an old pin → E_STALE_PIN_FACT" 1 "says pinfull 2741cd9a" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch pingone); sed -i.bak 's/same-file types at/same-file types as of/' "$D/docs/solidcraft-porting-guide.md" && rm -f "$D/docs/solidcraft-porting-guide.md.bak"
expect_later "check-port-docs: a reworded fact sentence is reported" 1 "pin fact not found" -- "$S/check-port-docs.sh" --root "$D" --quiet
# Value: protects=a crash in the pin facts check fails the run instead of reading as "pin facts: ok"; fails_when=the
# facts.err guard is dropped (the heredoc ends in `|| true`, so only stderr shows the traceback); why_new=the crash
# cases above put the bad byte in files other checks read; ATTRIBUTION.md is read by this check alone; seam=none;
# no_claim=a crash in count-tool-tokens --dry-run (its tools fact is then skipped).
D=$(scratch crash-facts); printf '\377\n' >> "$D/ATTRIBUTION.md"
expect_later "check-port-docs: a crash in the pin facts check alone fails the run" 1 "the pin facts check crashed" -- "$S/check-port-docs.sh" --root "$D" --quiet

# --- project files: the log loader's and the zip reader's refusals (construction replay step 1) ----------
# Value: protects=each refusal Open owes a file, with its stable code and exit 1, and a good log and project read;
# fails_when=a check in src/log/file.ts or src/project/container.ts goes or changes its code; why_new=the loader and
# the project file are new; seam=scripts/project.ts check; no_claim=replaying what loads (tests/project.test.ts).
P="$TMP/project"; mkdir -p "$P"
H='{"kind":"header","schema":1,"app":"NuoCAD","saved":"2026-11-18T10:00:00.000Z"}'
E0='{"index":0,"parent":-1,"revision":1,"entry":{"kind":"op","stepId":"S1","command":"sketch.create","params":{"plane":"XY"},"intent":"a sketch","operationId":"o1","at":"2026-11-18T10:00:00.000Z"}}'
E1='{"index":1,"parent":0,"revision":2,"entry":{"kind":"head","to":-1,"intent":"undo","operationId":"o2","at":"2026-11-18T10:00:01.000Z"}}'
printf '%s\n%s\n%s\n' "$H" "$E0" "$E1" > "$P/good.jsonl"
expect "project: a good log reads" 0 "schema 1, 2 entries (1 op, 1 head)" -- bun "$S/project.ts" check "$P/good.jsonl"
expect "project: no file is usage" 2 "usage:" -- bun "$S/project.ts" check
printf '%s\n' "$E0" > "$P/noheader.jsonl"
expect "project: no header → E_LOG_HEADER" 1 "E_LOG_HEADER" -- bun "$S/project.ts" check "$P/noheader.jsonl"
printf '%s\n%s\n' '{"kind":"header","schema":2}' "$E0" > "$P/newer.jsonl"
expect "project: a newer schema → E_LOG_SCHEMA_NEWER" 1 "E_LOG_SCHEMA_NEWER" -- bun "$S/project.ts" check "$P/newer.jsonl"
printf '%s\n%s\n' "$H" "$(printf '%s' "$E0" | sed 's/sketch.create/solid.not_a_command/')" > "$P/command.jsonl"
expect "project: an unknown command → E_LOG_UNKNOWN_COMMAND" 1 "E_LOG_UNKNOWN_COMMAND" -- bun "$S/project.ts" check "$P/command.jsonl"
printf '%s\n%s\n%s\n' "$H" "$E0" "$(printf '%s' "$E1" | sed 's/"to":-1/"to":1/')" > "$P/head.jsonl"
expect "project: a head past its own index → E_LOG_HEAD_TARGET" 1 "E_LOG_HEAD_TARGET" -- bun "$S/project.ts" check "$P/head.jsonl"
printf '%s\n%s\n' "$H" "$E1" > "$P/order.jsonl"
expect "project: a missing line → E_LOG_ORDER" 1 "E_LOG_ORDER" -- bun "$S/project.ts" check "$P/order.jsonl"
printf '%s\n%s\n%s\n' "$H" "$E0" "$(printf '%s' "$E1" | sed 's/"o2"/"o1"/')" > "$P/dup.jsonl"
expect "project: a repeated operationId → E_LOG_DUPLICATE_OPERATION" 1 "E_LOG_DUPLICATE_OPERATION" -- bun "$S/project.ts" check "$P/dup.jsonl"
printf '%s\n%s\n' "$H" '{"index":0}' > "$P/line.jsonl"
expect "project: a record without an entry → E_LOG_LINE" 1 "E_LOG_LINE" -- bun "$S/project.ts" check "$P/line.jsonl"
printf '%s\n%s\n' "$H" "$(printf '%s' "$E0" | sed 's/"kind":"op"/"kind":"branch"/')" > "$P/entry.jsonl"
expect "project: an unknown entry kind → E_LOG_ENTRY" 1 "E_LOG_ENTRY" -- bun "$S/project.ts" check "$P/entry.jsonl"
printf '%s\n%s\n%s' "$H" "$E0" '{"index":1,"par' > "$P/torn.jsonl"
# Value: protects=check reads a bare log as Open does (UTF-8 or refused); fails_when=the CLI decodes non-UTF-8 text the
# app refuses; why_new=/ship review (Red Team); seam=readDesignFile; no_claim=other encodings.
printf '\377\376%s\n' "$H" > "$P/latin.jsonl"
expect "project: a log that is not UTF-8 → E_PROJECT_FORMAT, as Open refuses it" 1 "E_PROJECT_FORMAT" -- bun "$S/project.ts" check "$P/latin.jsonl"
expect "project: a torn last line is dropped with a warning" 0 "dropped the last line" -- bun "$S/project.ts" check "$P/torn.jsonl"
# Zips written by Python's zipfile (another writer than the app's): a good one, then each refusal.
zipit() { # out, then name=content pairs; a content of @good is the good log
  python3 -I - "$@" <<'PY'
import sys, zipfile
out, *pairs = sys.argv[1:]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for p in pairs:
        name, _, content = p.partition("=")
        z.writestr(name, open(content[1:], "rb").read() if content.startswith("@") else content)
PY
}
M='manifest.json={"format":"nuocad-project/1"}'
zipit "$P/good.nuocad" "$M" "log.jsonl=@$P/good.jsonl" "sessions/a.jsonl={}"
expect "project: a good project reads" 0 "1 other files, 1 session tracks" -- bun "$S/project.ts" check "$P/good.nuocad"
zipit "$P/traversal.nuocad" "$M" "log.jsonl=@$P/good.jsonl" "../../evil.sh=echo"
expect "project: path traversal → E_PROJECT_PATH" 1 "E_PROJECT_PATH" -- bun "$S/project.ts" check "$P/traversal.nuocad"
zipit "$P/hash.nuocad" "$M" "log.jsonl=@$P/good.jsonl" "assets/0000000000000000000000000000000000000000000000000000000000000000.png=png"
expect "project: an asset that does not hash to its name → E_PROJECT_ASSET" 1 "E_PROJECT_ASSET" -- bun "$S/project.ts" check "$P/hash.nuocad"
zipit "$P/nolog.nuocad" "$M"
expect "project: no log → E_PROJECT_FORMAT" 1 "E_PROJECT_FORMAT" -- bun "$S/project.ts" check "$P/nolog.nuocad"
zipit "$P/newer.nuocad" 'manifest.json={"format":"nuocad-project/9"}' "log.jsonl=@$P/good.jsonl"
expect "project: a newer container → E_PROJECT_NEWER" 1 "E_PROJECT_NEWER" -- bun "$S/project.ts" check "$P/newer.nuocad"
zipit "$P/badlog.nuocad" "$M" "log.jsonl=@$P/head.jsonl"
expect "project: a project whose log is refused → the log's code" 1 "E_LOG_HEAD_TARGET" -- bun "$S/project.ts" check "$P/badlog.nuocad"
python3 -I - "$P/many.nuocad" "$P/good.jsonl" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("manifest.json", '{"format":"nuocad-project/1"}')
    z.writestr("log.jsonl", open(sys.argv[2], "rb").read())
    for i in range(10_000): z.writestr(f"x/{i}", b"")
PY
expect "project: more than 10,000 entries → E_PROJECT_BOUNDS" 1 "E_PROJECT_BOUNDS" -- bun "$S/project.ts" check "$P/many.nuocad"

# Value: protects=a calls file whose call does not do what it says is refused (it would record a session that tests
# nothing), and a recording whose golden no longer matches names its first entry; fails_when=record writes a log past a
# refused call or an unmet `refused`, or replay passes a moved golden; why_new=the session corpus is new; seam=scripts/
# project.ts record and replay; no_claim=the invariant checks (tests/sessions-recorded.ts).
printf '{"description":"x","calls":[{"intent":"finish nothing","call":{"op":"sketch.finish","params":{}}}]}\n' > "$P/bad.calls.json"
expect "project: a refused call in a calls file → E_RECORD_CALL" 1 "E_RECORD_CALL" -- bun "$S/project.ts" record "$P/bad.calls.json"
printf '{"description":"x","calls":[{"intent":"a sketch","refused":"Disabled","call":{"op":"sketch.create","params":{"plane":"XY"}}}]}\n' > "$P/unmet.calls.json"
expect "project: a call that lands where the file says refused → E_RECORD_CALL" 1 "landed; the file says it is refused" -- bun "$S/project.ts" record "$P/unmet.calls.json"
# Value: protects=a demo (a calls file with a title) shows only what works and captions every step, so `record` refuses
# one with a refused call or a call without `say`; fails_when=the recorder writes a demo that a viewer would see refuse
# a step or play without a caption; why_new=the demo corpus (demos/, owner 2026-12-13); seam=scripts/project.ts record,
# src/runtime/record.ts demoProblem; no_claim=the demo checks in tests/sessions.test.ts.
printf '{"title":"T","group":"G","order":1,"description":"x","calls":[{"intent":"a sketch","say":"s","refused":"Disabled","call":{"op":"sketch.create","params":{"plane":"XY"}}}]}\n' > "$P/demo-refused.calls.json"
expect "project: a demo with a refused call → E_RECORD_CALL" 1 "a demo shows only what works" -- bun "$S/project.ts" record "$P/demo-refused.calls.json"
printf '{"title":"T","group":"G","order":1,"description":"x","calls":[{"intent":"a sketch","call":{"op":"sketch.create","params":{"plane":"XY"}}}]}\n' > "$P/demo-silent.calls.json"
expect "project: a demo step without a caption → E_RECORD_CALL" 1 "a demo captions every step" -- bun "$S/project.ts" record "$P/demo-silent.calls.json"
cp "$ROOT/tests/sessions/plate.nuocad" "$P/plate.nuocad"
sed 's/"volume":19585\.[0-9]*/"volume":19000/' "$ROOT/tests/sessions/plate.golden.json" > "$P/plate.golden.json"
expect "project: a moved golden → E_REPLAY_DIFFERS naming the entry" 1 'entry 7 (op, "extrude 10 mm")' -- bun "$S/project.ts" replay "$P/plate.nuocad"
expect "project: the corpus's plate replays" 0 "all 10 entries build what they recorded" -- bun "$S/project.ts" replay "$ROOT/tests/sessions/plate.nuocad"
# Value: protects=`golden` writes <name>.golden.json beside the file, which `replay` then passes, and `replay` without a
# golden exits 2 naming the golden command; fails_when=goldenPath strips the wrong extension or a missing golden passes;
# why_new=the fixtures above replay existing goldens only; seam=none; no_claim=the fingerprint's tolerances.
cp "$ROOT/tests/sessions/trim-path.nuocad" "$P/fresh.nuocad"
expect "project: replay without a golden is usage, naming golden" 2 "project.ts golden" -- bun "$S/project.ts" replay "$P/fresh.nuocad"
expect "project: golden writes <name>.golden.json" 0 "wrote $P/fresh.golden.json: 12 fingerprints" -- bun "$S/project.ts" golden "$P/fresh.nuocad"
expect "project: replay passes against the golden just written" 0 "all 12 entries build what they recorded" -- bun "$S/project.ts" replay "$P/fresh.nuocad"

# Value: protects=`audio` adds a voice note to a project as an asset and an index line (a WAV's duration read from its
# header), and refuses a revision past the log, a file that is not audio, a bare log, and a missing --at or --duration;
# fails_when=a note lands at a revision the log does not have, or the CLI guesses a duration it cannot read;
# why_new=voice notes are new; seam=scripts/project.ts audio; no_claim=playing the clip (tests/audio.test.ts).
cp "$ROOT/tests/sessions/plate.nuocad" "$P/voiced.nuocad"
python3 -I - "$P/note.wav" <<'PY'
import sys, wave
with wave.open(sys.argv[1], "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000); w.writeframes(b"\0\0" * 12000)
PY
printf 'not audio' > "$P/note.txt"
printf 'ID3' > "$P/note.mp3"
expect "project: audio adds a WAV note, its duration read" 0 "added voice note v1 to $P/voiced.nuocad: 1.5 s at revision 3" -- bun "$S/project.ts" audio "$P/voiced.nuocad" "$P/note.wav" --at 3
expect "project: check counts the voice notes" 0 "1 voice notes" -- bun "$S/project.ts" check "$P/voiced.nuocad"
expect "project: audio past the log's revision → E_AUDIO" 1 "past the log's 10" -- bun "$S/project.ts" audio "$P/voiced.nuocad" "$P/note.wav" --at 11
expect "project: audio of a file that is not audio → E_AUDIO" 1 "not an audio file" -- bun "$S/project.ts" audio "$P/voiced.nuocad" "$P/note.txt" --at 1
expect "project: audio without --at is usage" 2 "needs --at" -- bun "$S/project.ts" audio "$P/voiced.nuocad" "$P/note.wav"
expect "project: an mp3 without --duration is usage" 2 "needs --duration" -- bun "$S/project.ts" audio "$P/voiced.nuocad" "$P/note.mp3" --at 1
expect "project: audio with an empty --at is usage" 2 "needs --at" -- bun "$S/project.ts" audio "$P/voiced.nuocad" "$P/note.wav" --at ""
expect "project: audio into a bare log is usage" 2 "is a bare log" -- bun "$S/project.ts" audio "$P/good.jsonl" "$P/note.wav" --at 0
# Value: protects=`check` prints the voice notes' warnings (a clip past the log, an index it cannot read) as it prints
# the log's; fails_when=check counts the notes it can read and says nothing about the rest; why_new=/ship final review
# (targeted reader); seam=none; no_claim=the app's own replay warnings.
cp "$ROOT/tests/sessions/plate.nuocad" "$P/newer-notes.nuocad"
python3 -I - "$P/newer-notes.nuocad" <<'PY'
import sys, zipfile
f = sys.argv[1]
with zipfile.ZipFile(f) as z:
    items = [(i, z.read(i.filename)) for i in z.infolist() if i.filename != "audio.jsonl"]
with zipfile.ZipFile(f, "w", zipfile.ZIP_DEFLATED) as z:
    for i, b in items:
        z.writestr(i, b)
    z.writestr("audio.jsonl", '{"kind":"audio","schema":99}\n')
PY
expect "project: check warns about a voice-note index it cannot read" 0 "warning: " -- bun "$S/project.ts" check "$P/newer-notes.nuocad"

# Value: protects=recording a demo writes its generated track into the project and its gallery picture beside it, keeps the voice notes added to it while
# the calls record the same log, and refuses to record a changed log over them (they are keyed to its revisions);
# fails_when=a re-record drops a demo's voice notes, or keeps them on a log whose steps moved; why_new=feature demos D2
# (the generated track); seam=scripts/project.ts record; no_claim=the track's events (tests/demo-track.test.ts).
printf '{"title":"T","group":"G","order":1,"description":"x","calls":[{"intent":"a sketch","say":"s","call":{"op":"sketch.create","params":{"plane":"XY"}}}]}\n' > "$P/demo-voiced.calls.json"
expect "project: record writes a demo's track and its picture" 0 "and $P/demo-voiced.png" -- bun "$S/project.ts" record "$P/demo-voiced.calls.json"
expect "project: a recorded demo holds its track" 0 "1 session tracks" -- bun "$S/project.ts" check "$P/demo-voiced.nuocad"
expect "project: audio onto a demo" 0 "added voice note" -- bun "$S/project.ts" audio "$P/demo-voiced.nuocad" "$P/note.wav" --at 1
expect "project: recording the same demo again keeps its voice notes" 0 "" -- bun "$S/project.ts" record "$P/demo-voiced.calls.json"
expect "project: the kept voice note is still there" 0 "1 voice notes" -- bun "$S/project.ts" check "$P/demo-voiced.nuocad"
printf '{"title":"T","group":"G","order":1,"description":"x","calls":[{"intent":"another sketch","say":"s","call":{"op":"sketch.create","params":{"plane":"YZ"}}}]}\n' > "$P/demo-voiced.calls.json"
expect "project: a changed demo log over voice notes → E_AUDIO" 1 "E_AUDIO" -- bun "$S/project.ts" record "$P/demo-voiced.calls.json"
# A calls file whose title went (no demo any more) records the same log: the voice notes stay, the demo track goes.
printf '{"description":"x","calls":[{"intent":"a sketch","say":"s","call":{"op":"sketch.create","params":{"plane":"XY"}}}]}\n' > "$P/demo-voiced.calls.json"
expect "project: a demo recorded again without its title keeps its voice notes" 0 "" -- bun "$S/project.ts" record "$P/demo-voiced.calls.json"
expect "project: ... and drops only its demo track" 0 "0 session tracks, 1 voice notes" -- bun "$S/project.ts" check "$P/demo-voiced.nuocad"
# Value: protects=a recording over a project file that cannot be read (truncated, corrupt) is written afresh with a
# warning, as record did before it kept files; fails_when=record exits with that file's read error and the only way out
# is deleting it by hand; why_new=/code-review of the feature demos (2026-12-16); seam=scripts/project.ts record
# previousProject; no_claim=which read error a corrupt file gives.
printf 'PK\003\004 truncated' > "$P/demo-voiced.nuocad"
expect "project: record over an unreadable project warns and writes it afresh" 0 "recording it afresh" -- bun "$S/project.ts" record "$P/demo-voiced.calls.json"
expect "project: ... which then reads" 0 "0 voice notes" -- bun "$S/project.ts" check "$P/demo-voiced.nuocad"

# Value: protects=`evidence` lists a project's export records and traces a file to the record and revision it came
# from (exit 0), says so for a file no record names (exit 1), and escapes control characters a crafted record carries;
# fails_when=the exit codes or the member search break, or a record's text reaches the terminal raw; why_new=/ship
# pre-landing review of mesh export (testing specialist, red team); seam=scripts/project.ts evidence;
# no_claim=how the app writes records (tests/evidence.test.ts, tests/ui-save-mesh.test.ts).
cp "$ROOT/tests/sessions/plate.nuocad" "$P/exported.nuocad"
printf 'solid x\nendsolid x\n' > "$P/part.stl"
printf 'solid y\nendsolid y\n' > "$P/other.stl"
python3 -I - "$P/exported.nuocad" "$P/part.stl" <<'PY'
import hashlib, json, sys, zipfile
f, stl = sys.argv[1], open(sys.argv[2], "rb").read()
rec = lambda i, name: json.dumps({"id": f"x{i}", "rev": 3, "at": "2026-12-17T00:00:00Z", "command": "file.save_mesh", "params": {"ascii": True}, "files": [{"name": name, "bytes": len(stl), "sha256": hashlib.sha256(stl).hexdigest()}]})
index = "\n".join([json.dumps({"kind": "evidence", "schema": 1}), rec(1, "part.stl"), rec(2, "evil\x1b[2Kname.stl")]) + "\n"
with zipfile.ZipFile(f, "a") as z:
    z.writestr("evidence.jsonl", index)
PY
expect "project: evidence lists the records" 0 "x1 rev 3 2026-12-17T00:00:00Z file.save_mesh" -- bun "$S/project.ts" evidence "$P/exported.nuocad"
expect "project: ... a record's control characters escaped" 0 'evil\\u001b\[2Kname.stl' -- bun "$S/project.ts" evidence "$P/exported.nuocad"
expect "project: evidence traces a file to its record and revision" 0 "x1, revision 3, file.save_mesh" -- bun "$S/project.ts" evidence "$P/exported.nuocad" "$P/part.stl"
expect "project: evidence of a file no record names exits 1" 1 "no record: not exported from this design" -- bun "$S/project.ts" evidence "$P/exported.nuocad" "$P/other.stl"
expect "project: evidence of a file it cannot read is usage" 2 "cannot read" -- bun "$S/project.ts" evidence "$P/exported.nuocad" "$P/missing.stl"
expect "project: evidence of a design without records says so" 0 "no export records" -- bun "$S/project.ts" evidence "$ROOT/tests/sessions/plate.nuocad"

elif part 8; then
# --- solidcraft-capture.py against a fake app (scripts/tests/fake-solidcraft-app.py; no cargo) --------------
# Value: protects=every shot action reaches the app as the control protocol request it names, a failing step exits 1
# with a failed-step still and capture.json, a crashed launch exits 3, the app gets its own folders and never the
# user's, --live and --keep-open leave a session that ctl and close drive and close quits; fails_when=an action is
# renamed or sends the wrong method, the token handshake or the exit codes break, or close leaves the app running;
# why_new=/ship coverage of the capture script; seam=scripts/solidcraft-capture.py with --app;
# no_claim=upstream's real app, its pictures, the cargo build (the skill's Look step checks those by eye).
# These cases hold the fake app to times (the shortest: a clip started and stopped within a second). They run beside the
# other parts all the same: 17 copies of this part at once passed beside a whole run, at a load of 154 on 18 processors.
CAP="$S/solidcraft-capture.py"
FAKE_APP="$HERE/fake-solidcraft-app.py"
C="$TMP/capture"
mkdir -p "$C"
export FAKE_APP_LOG="$C/app.jsonl"
# The apps' own folders (tempfile.mkdtemp) land here, so the fixtures can see that none are left behind.
OLD_TMPDIR=${TMPDIR:-}
export TMPDIR="$C/tmp"
mkdir -p "$TMPDIR"
cat > "$C/all.json" <<'EOF'
{"name": "all", "size": [64, 40], "start": "sample", "steps": [
  {"execute": "solid.box", "params": {"length": 1, "width": 1, "height": 1}},
  {"batch": [{"command": "solid.box", "params": {}}]},
  {"start": "solid.fillet"},
  {"click": "toolbar:solid.fillet"},
  {"click": {"world": [1, 2, 3]}, "double": true},
  {"drag": ["tab:MODEL", [10, 10]]},
  {"text": "3"}, {"key": "Enter"},
  {"camera": {"yaw": 0.5}},
  {"wait": 0.05}, {"settle": 5},
  {"still": "s.png"},
  {"render": "r.png", "width": 50, "height": 30},
  {"replay": {"seconds": 0.3, "orbit": 0.5, "hold": 0}},
  {"orbit": {"angle": 0.1, "seconds": 0.2}},
  {"control": "ui.set", "params": {"showGrid": false}}
]}
EOF
cat > "$C/check.py" <<'EOF'
import json, sys
what, path = sys.argv[1], sys.argv[2]
if what == "manifest":
    m = json.load(open(path))
    assert m["files"] == ["s.png", "r.png"] and m["failed"] is None and m["version"] == "0.0.0-fake", m
elif what == "crop":
    head = open(path, "rb").read(24)
    assert int.from_bytes(head[16:20], "big") == 64, head
elif what == "methods":
    ms = [json.loads(l).get("method") for l in open(path)]
    for m in ["engine.execute", "engine.batch", "ui.start", "ui.click", "ui.at", "ui.drag", "ui.text", "ui.key",
              "ui.camera", "ui.screenshot", "ui.render", "ui.set", "app.quit"]:
        assert m in ms, m
    assert "ui.agent_cursor" not in ms
elif what == "replay":
    rs = [json.loads(l)["params"]["params"] for l in open(path)
          if json.loads(l).get("params", {}).get("command") == "timeline.roll_to"]
    assert rs[1] == {"position": 0} and rs[-1] == {}, rs
elif what == "env":
    a = json.loads(open(path).readline())
    e = a["env"]
    assert "--sample" in a["argv"] and "solidcraft-app-" in e["SOLIDCRAFT_SETTINGS_DIR"], a
    assert e["SOLIDCRAFT_UPDATE_CHECK"] == "0" and e["SOLIDCRAFT_NO_TELEMETRY"] == "1", a
elif what == "failed":
    m = json.load(open(path))
    assert m["failed"]["index"] == 0 and m["files"] == ["failed-step-1.png"], m
elif what == "pid":
    print(json.load(open(path))["pid"])
EOF
expect "capture: --help exits 0" 0 "usage:" -- python3 "$CAP" --help
expect "capture: an unknown subcommand is usage" 2 "invalid choice" -- python3 "$CAP" bogus
expect "capture: a shot runs every action against the fake app" 0 "file(s) in" -- python3 "$CAP" shot "$C/all.json" --app "$FAKE_APP" --out "$C/all"
expect "capture: ... capture.json lists the stills and the render, no failure" 0 "" -- python3 -I "$C/check.py" manifest "$C/all/capture.json"
expect "capture: ... each action sent its method" 0 "" -- python3 -I "$C/check.py" methods "$FAKE_APP_LOG"
expect "capture: ... replay rolled the timeline to 0, then to the end" 0 "" -- python3 -I "$C/check.py" replay "$FAKE_APP_LOG"
expect "capture: ... the app got its own settings folder, update checks off, and --sample" 0 "" -- python3 -I "$C/check.py" env "$FAKE_APP_LOG"
printf '{"steps": [{"execute": "solid.box", "text": "x"}]}\n' > "$C/two.json"
expect "capture: a step with two actions fails" 1 "needs exactly one of" -- python3 "$CAP" shot "$C/two.json" --app "$FAKE_APP" --out "$C/two"
printf '{"steps": [{"batch": [{"command": "solid.box"}, {"command": "fail"}]}]}\n' > "$C/batch.json"
expect "capture: a failed batch step names its index" 1 "engine.batch failed at step 1 (fail)" -- python3 "$CAP" shot "$C/batch.json" --app "$FAKE_APP" --out "$C/batch"
expect "capture: ... and leaves a failed-step still and capture.json" 0 "" -- python3 -I "$C/check.py" failed "$C/batch/capture.json"
printf '{"steps": [{"click": "toolbar:nope"}]}\n' > "$C/handle.json"
expect "capture: a handle that is not drawn names similar ones" 1 "similar: \['toolbar:solid.fillet'\]" -- python3 "$CAP" shot "$C/handle.json" --app "$FAKE_APP" --out "$C/handle"
printf '{"steps": [{"execute": "fail"}]}\n' > "$C/exec.json"
expect "capture: a refused command fails the shot" 1 "the fake app refuses this command" -- python3 "$CAP" shot "$C/exec.json" --app "$FAKE_APP" --out "$C/exec"
printf '{"steps": [{"record": "stop"}]}\n' > "$C/stop.json"
expect "capture: record stop without a start fails" 1 'record "stop" without a "start"' -- python3 "$CAP" shot "$C/stop.json" --app "$FAKE_APP" --out "$C/stop"
# Review fixes (pass 1): --out only ever replaces a capture folder; shots are checked before any app
# starts; names stay inside the capture folder; a numeric settle limit holds; a clip cut short by a
# failed step still leaves capture.json; session.json is the user's alone; close signals only its app.
mkdir -p "$C/mine"
printf 'keep\n' > "$C/mine/keep.txt"
expect "capture: --out a folder that is not a capture is refused" 2 "refusing to overwrite" -- python3 "$CAP" shot "$C/all.json" --app "$FAKE_APP" --out "$C/mine"
expect "capture: ... and its files are kept" 0 "" -- test -f "$C/mine/keep.txt"
expect "capture: --out an earlier capture of the shot replaces it" 0 "file(s) in" -- python3 "$CAP" shot "$C/all.json" --app "$FAKE_APP" --out "$C/all"
printf '{"steps": [' > "$C/broken.json"
expect "capture: a shot that is not JSON is usage" 2 "is not JSON" -- python3 "$CAP" shot "$C/broken.json" --app "$FAKE_APP" --out "$C/broken"
printf '{"name": "nosteps"}\n' > "$C/nosteps.json"
expect "capture: a shot without steps is usage" 2 'needs "steps"' -- python3 "$CAP" shot "$C/nosteps.json" --app "$FAKE_APP" --out "$C/nosteps"
printf '{"name": "../evil", "steps": []}\n' > "$C/evil.json"
expect "capture: a shot name with a path in it is usage" 2 "must be letters, digits" -- python3 "$CAP" shot "$C/evil.json" --app "$FAKE_APP" --out "$C/evil"
expect "capture: a missing app binary is an environment error" 3 "No such file" -- python3 "$CAP" shot "$C/exec.json" --app "$C/no-such-app" --out "$C/noapp"
printf '{"size": [64, 40], "steps": [{"still": "../outside.png"}]}\n' > "$C/escape.json"
expect "capture: a still named outside the capture folder fails its step" 1 "leaves the capture folder" -- python3 "$CAP" shot "$C/escape.json" --app "$FAKE_APP" --out "$C/escape"
expect "capture: ... and writes nothing there" 0 "" -- test ! -e "$C/outside.png"
printf '{"size": [64, 40], "steps": [{"control": "fake.restless"}, {"settle": 1}]}\n' > "$C/restless.json"
expect "capture: settle 1 is a one-second limit, not the default" 1 "did not settle within 1 s" -- python3 "$CAP" shot "$C/restless.json" --app "$FAKE_APP" --out "$C/restless"
printf '{"size": [64, 40], "steps": [{"record": "start", "file": "c.mp4"}, {"execute": "fail"}]}\n' > "$C/recfail.json"
expect "capture: a step that fails while a clip records fails the shot" 1 "the fake app refuses this command" -- python3 "$CAP" shot "$C/recfail.json" --app "$FAKE_APP" --out "$C/recfail"
cat >> "$C/check.py" <<'EOF'
if what == "recfail":
    m = json.load(open(path))
    assert m["failed"]["index"] == 1, m
if what == "private":
    import os, stat
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600, oct(os.stat(path).st_mode)
EOF
expect "capture: ... capture.json names that step" 0 "" -- python3 -I "$C/check.py" recfail "$C/recfail/capture.json"
expect "capture: ... and no frames are left" 0 "" -- test ! -e "$C/recfail/.frames"
# close and a PID that is not the session's app (the system reuses PIDs): never signalled, its folder kept.
sleep 30 &
SLEEPER=$!
mkdir -p "$C/stale-session" "$C/not-an-app-folder"
printf '{"port": 9, "token": "x", "pid": %s, "exe": "%s", "work": "%s"}\n' "$SLEEPER" "$FAKE_APP" "$C/not-an-app-folder" > "$C/stale-session/session.json"
expect "capture: close of a session whose PID is another process exits 0" 0 "" -- python3 "$CAP" close "$C/stale-session"
expect "capture: ... and leaves that process running" 0 "" -- kill -0 "$SLEEPER"
expect "capture: ... and a work folder it did not make" 0 "" -- test -d "$C/not-an-app-folder"
kill "$SLEEPER" 2>/dev/null || true
wait "$SLEEPER" 2>/dev/null || true
# Review fixes (pass 2): a step that fails in any way still settles capture.json; the crop needs ffmpeg
# and says so without losing the still; a malformed step is a failed step, not a traceback; a clip
# that cannot be made leaves no frames; a replay whose roll fails stops its orbit.
cat >> "$C/check.py" <<'PYEOF'
if what == "noff":
    m = json.load(open(path))
    assert m["failed"]["index"] == 0 and "ffmpeg is missing" in m["failed"]["error"], m
if what == "rollfail":
    m = json.load(open(path))
    assert m["failed"]["index"] == 1 and "roll forward" in m["failed"]["error"], m
PYEOF
mkdir -p "$C/noffbin"
ln -sf "$(command -v python3)" "$C/noffbin/python3"
if PATH="$C/noffbin:/usr/bin:/bin" command -v ffmpeg >/dev/null; then
  printf '  skip capture: no-ffmpeg fixtures (ffmpeg in /usr/bin)\n' >&2
else
  printf '{"size": [64, 40], "steps": [{"still": "c.png", "crop": [0, 0, 32, 20]}]}\n' > "$C/noff.json"
  expect "capture: a crop without ffmpeg is an environment error" 3 "ffmpeg is missing" -- env PATH="$C/noffbin:/usr/bin:/bin" python3 "$CAP" shot "$C/noff.json" --app "$FAKE_APP" --out "$C/noff"
  expect "capture: ... the uncropped still keeps its name" 0 "" -- test -f "$C/noff/c.png"
  expect "capture: ... and capture.json names the step" 0 "" -- python3 -I "$C/check.py" noff "$C/noff/capture.json"
fi
printf '{"size": [64, 40], "steps": [{"wait": "abc"}]}\n' > "$C/malformed.json"
expect "capture: a malformed step fails its step, not with a traceback" 1 "malformed step" -- python3 "$CAP" shot "$C/malformed.json" --app "$FAKE_APP" --out "$C/malformed"
printf '{"size": [64, 40], "steps": [{"record": "start", "file": "c.mp4", "fps": 1}, {"record": "stop", "hold": 0}]}\n' > "$C/short.json"
expect "capture: a clip too short to make fails its step" 1 "fewer than two frames" -- python3 "$CAP" shot "$C/short.json" --app "$FAKE_APP" --out "$C/short"
expect "capture: ... and leaves no frames" 0 "" -- test ! -e "$C/short/.frames"
printf '{"size": [64, 40], "steps": [{"control": "fake.roll_fails"}, {"replay": {"seconds": 0.2, "orbit": 0.5, "hold": 0}}]}\n' > "$C/rollfail.json"
expect "capture: a replay whose roll fails fails its step" 1 "roll forward" -- python3 "$CAP" shot "$C/rollfail.json" --app "$FAKE_APP" --out "$C/rollfail"
expect "capture: ... and capture.json names the step" 0 "" -- python3 -I "$C/check.py" rollfail "$C/rollfail/capture.json"
expect "capture: an app that exits at launch is an environment error" 3 "the app exited (7)" -- env FAKE_APP_EXIT=1 python3 "$CAP" shot "$C/exec.json" --app "$FAKE_APP" --out "$C/crash"
expect "capture: ... no app folder is left behind by the shots so far" 0 "" -- sh -c "test -z \"\$(ls '$TMPDIR')\""
expect "capture: a revision the upstream checkout lacks is an environment error" 3 "is not a commit in" -- python3 "$CAP" build --repo "$FAKE" --rev deadbeef
printf '{"size": [64, 40], "steps": [{"execute": "solid.box"}]}\n' > "$C/live.json"
: > "$FAKE_APP_LOG"
expect "capture: --live leaves the app open" 0 "the app stays open" -- python3 "$CAP" shot "$C/live.json" --app "$FAKE_APP" --out "$C/live" --live 0
expect "capture: ... with the agent cursor on" 0 "" -- grep -q '"ui.agent_cursor"' "$FAKE_APP_LOG"
expect "capture: ... its session.json readable by the user alone" 0 "" -- python3 -I "$C/check.py" private "$C/live/session.json"
expect "capture: ... and a second run into its folder is refused while it is open" 2 "still open" -- python3 "$CAP" shot "$C/live.json" --app "$FAKE_APP" --out "$C/live"
expect "capture: ... ctl reaches the open app" 0 '"version": "0.0.0-fake"' -- python3 "$CAP" ctl "$C/live" control.capabilities
expect "capture: ... ctl passes an app's refusal on as exit 1" 1 "unknown method" -- python3 "$CAP" ctl "$C/live" ui.bogus '{}'
LIVE_PID=$(python3 -I "$C/check.py" pid "$C/live/session.json")
expect "capture: ... close quits it" 0 "" -- python3 "$CAP" close "$C/live"
expect "capture: ... and its process is gone" 0 "" -- sh -c "sleep 0.5; ! kill -0 $LIVE_PID 2>/dev/null"
expect "capture: ... and so are its folders" 0 "" -- sh -c "test -z \"\$(ls '$TMPDIR')\""
expect "capture: open prints a session folder" 0 "solidcraft-app-" -- python3 "$CAP" open --app "$FAKE_APP"
OPENED=$(ls -d "$TMPDIR"/solidcraft-app-*)
expect "capture: ... that close quits and removes" 0 "" -- sh -c "python3 '$CAP' close '$OPENED' && test ! -e '$OPENED'"
expect "capture: ctl without a session is an environment error" 3 "no session.json" -- python3 "$CAP" ctl "$C/live" ui.inspect
if command -v ffmpeg >/dev/null; then
  printf '{"size": [64, 40], "steps": [{"still": "c.png", "crop": [0, 0, 32, 20]}]}\n' > "$C/crop.json"
  expect "capture: a cropped still" 0 "file(s) in" -- python3 "$CAP" shot "$C/crop.json" --app "$FAKE_APP" --out "$C/crop"
  expect "capture: ... a crop is in points: half of the 128-pixel still is 64 pixels" 0 "" -- python3 -I "$C/check.py" crop "$C/crop/c.png"
  printf '{"size": [64, 40], "steps": [{"record": "start", "file": "c.mp4", "fps": 20}, {"wait": 0.4}, {"record": "stop", "gif_width": 32}]}\n' > "$C/rec.json"
  expect "capture: a clip is an MP4 and a GIF" 0 "c.gif" -- python3 "$CAP" shot "$C/rec.json" --app "$FAKE_APP" --out "$C/rec"
  expect "capture: ... the frames folder is gone afterwards" 0 "" -- test ! -e "$C/rec/.frames"
else
  printf '  skip capture: crop and clip fixtures (no ffmpeg)\n' >&2
fi
unset FAKE_APP_LOG
if [ -n "$OLD_TMPDIR" ]; then export TMPDIR="$OLD_TMPDIR"; else unset TMPDIR; fi

elif part 9; then
# --- whether a merge's files were checked already (scripts/checked-already.sh, which deploy.yml and kernel-occt.yml ask) -----
CA="$TMP/checked"; mkdir -p "$CA/repo/scripts/lib" "$CA/repo/kernel/build/module" "$CA/repo/kernel/build/sketch" "$CA/bin"
cp "$S/checked-already.sh" "$CA/repo/scripts/"; cp "$S/lib/errors.sh" "$CA/repo/scripts/lib/"
cg() { git -C "$CA/repo" -c user.name=t -c user.email=t@example.invalid "$@"; }
cg init -q && echo kernel/ > "$CA/repo/.gitignore" && cg add -A && cg commit -q -m main && echo change > "$CA/repo/a" && cg add -A && cg commit -q -m merged
for f in module/nuocad-kernel.js module/nuocad-kernel.wasm module/LICENCES.txt sketch/nuocad-sketch.wasm sketch/LICENCES.txt; do echo "$f" > "$CA/repo/kernel/build/$f"; done
CA_SHA=$(cg rev-parse HEAD)
"$CA/repo/scripts/checked-already.sh" --note HEAD > "$CA/same.txt"
"$CA/repo/scripts/checked-already.sh" --note HEAD^ > "$CA/files.txt"
"$CA/repo/scripts/checked-already.sh" --kernel --note HEAD > "$CA/tree.txt"
"$CA/repo/scripts/checked-already.sh" --kernel --note HEAD^ > "$CA/tree-before.txt"
sed 's/^[0-9a-f]*\(  .*kernel\.wasm\)$/0000\1/' "$CA/same.txt" > "$CA/kernel.txt"
sed 's/^[0-9a-f]*\(  .*sketch.LICENCES\.txt\)$/0000\1/' "$CA/same.txt" > "$CA/licences.txt"
# GitHub's answers: a merged pull request #7, the newest run of whose last commit passed and left the note $CA_NOTE. The
# workflow $CA_OF has such runs, any other none.
cat > "$CA/bin/gh" <<'EOF'
#!/usr/bin/env bash
if [ "$1 $2 $3" = "run download 5" ]; then cp "$CA/${CA_NOTE:-same}.txt" "${@: -1}/tested.txt" 2>/dev/null; exit; fi
case "$2" in
  */commits/"$CA_SHA"/pulls) j='[{"number":7,"merged_at":"x","merge_commit_sha":"'${CA_MERGE:-$CA_SHA}'","head":{"sha":"head7"}},{"number":8,"merged_at":null,"merge_commit_sha":"'$CA_SHA'","head":{"sha":"head8"}}]' ;;
  */"${CA_OF:-docs-check}".yml/runs\?head_sha=head7*) j='{"workflow_runs":['${CA_RUNS-'{"run_number":2,"conclusion":"'${CA_RUN:-success}'","id":5,"html_url":"u"},{"run_number":1,"conclusion":"success","id":4,"html_url":"u"}'}']}' ;;
  *) echo "gh: $2 (HTTP 404)" >&2; exit 1 ;;
esac
jq -r "$4" <<<"$j"
EOF
chmod +x "$CA/bin/gh"; export CA CA_SHA
checked() { env PATH="$CA/bin:$PATH" NUOCAD_CHECKED_WAIT=0 "$@" "$CA/repo/scripts/checked-already.sh" ${CA_ASK:-} "$CA_SHA"; }
refused() { checked "$@" | grep '^passed=false$' >&2; }
kernel_checked() { CA_ASK=--kernel checked CA_OF=kernel-occt CA_NOTE=tree "$@"; }
kernel_refused() { kernel_checked "$@" | grep '^passed=false$' >&2; }
# Value: protects=no version and no site is published from files whose checks did not run; fails_when=the script says
# passed=true although the checks ran on other files or another WebAssembly build, or did not pass; why_new=deploy.yml skips the
# checks on its word (2027-01-01); seam=gh; no_claim=what GitHub's API really answers.
expect "checked-already: the files that a pull request's newest run tested" 0 "^passed=true" -- checked
expect "checked-already: ... no pull request made the commit" 0 "not one merged pull request made" -- refused CA_MERGE=other
expect "checked-already: ... no run is known" 0 "no docs-check run of head7" -- refused CA_RUNS=
expect "checked-already: ... its newest run failed, and an older one passed" 0 "did not pass (failure)" -- refused CA_RUN=failure
expect "checked-already: ... the run left no note" 0 "what the run tested can't be read" -- refused CA_NOTE=none
expect "checked-already: ... it tested other files, for another branch or before main moved" 0 "^< files" -- refused CA_NOTE=files
expect "checked-already: ... it ran on another build of the kernel module" 0 "^< 0000 .*nuocad-kernel.wasm" -- refused CA_NOTE=kernel
expect "checked-already: ... it had other licence texts of the sketch solver" 0 "^< 0000 .*sketch/LICENCES.txt" -- refused CA_NOTE=licences
rm "$CA/repo/kernel/build/module/nuocad-kernel.wasm"
# Value: protects=the kernel module's checks run after a merge unless all of them passed on its pull request for the same files;
# fails_when=kernel-occt.yml is told passed=true by a run of other files, by one that failed or is not over, by one without a
# note (a job of it did not pass) or by the other checks' run; why_new=the owner allowed to skip them (2027-01-01); seam=gh;
# no_claim=as above, and that the workflow leaves the note only after every job (tests/shards.test.ts).
expect "checked-already --kernel: the files that a pull request's newest run tested, without a kernel module here" 0 "^passed=true" -- kernel_checked
expect "checked-already --kernel: ... it tested other files" 0 "^< files" -- kernel_refused CA_NOTE=tree-before
expect "checked-already --kernel: ... its newest run failed, and an older one passed" 0 "the kernel-occt run of head7 did not pass (failure)" -- kernel_refused CA_RUN=failure
expect "checked-already --kernel: ... its newest run is not over" 0 "did not pass (null)" -- kernel_refused CA_RUNS='{"run_number":2,"conclusion":null,"id":5,"html_url":"u"}'
expect "checked-already --kernel: ... the run left no note" 0 "what the run tested can't be read" -- kernel_refused CA_NOTE=none
expect "checked-already --kernel: ... only the other checks ran" 0 "no kernel-occt run of head7" -- kernel_refused CA_OF=docs-check
expect "checked-already --kernel: ... no pull request made the commit" 0 "not one merged pull request made" -- kernel_refused CA_MERGE=other
expect "checked-already: ... there is no kernel module here" 0 "nuocad-kernel.wasm is missing" -- refused
expect "checked-already: a note without it exits 3" 3 "nuocad-kernel.wasm is missing" -- "$CA/repo/scripts/checked-already.sh" --note HEAD
expect "checked-already: a short sha exits 2 with usage" 2 "not a full commit sha: abc" -- "$S/checked-already.sh" abc
expect "checked-already: --kernel alone exits 2 with usage" 2 "usage: scripts/checked-already.sh" -- "$S/checked-already.sh" --kernel
expect "checked-already: --help" 0 "no note to print" -- "$S/checked-already.sh" --help

# --- the release of nuocad.com (scripts/build-release.sh, docs/deploy.md) --------------------------------------------
expect "release: no arguments exit 2 with usage" 2 "usage: scripts/build-release.sh" -- "$S/build-release.sh"
expect "release: a short sha is refused" 2 "not a full commit sha: abc1234" -- "$S/build-release.sh" abc1234 "$TMP/r.tar.gz"
expect "release: an upper-case sha is refused" 2 "not a full commit sha" -- "$S/build-release.sh" 0123456789ABCDEF0123456789ABCDEF01234567 "$TMP/r.tar.gz"
expect "release: --help prints the tar's layout" 0 "public/" -- "$S/build-release.sh" --help
REL_SHA=0123456789abcdef0123456789abcdef01234567
KERNEL_ID=$(cat "$S/../kernel/build/module/nuocad-kernel.id")
# Value: protects=the tar lands where a relative <out.tar.gz> names it, as deploy.yml passes release.tar.gz;
# fails_when=OUT is no longer made absolute and tar -C writes it into the stage the trap deletes;
# why_new=the fixture passed an absolute path only; seam=none; no_claim=the upload itself.
expect "release: builds the app into one tar, at a path relative to the caller's folder as CI passes it" 0 "release $REL_SHA" -- sh -c "cd '$TMP' && '$S/build-release.sh' $REL_SHA release.tar.gz"
# Value: protects=the release carries favicon.ico at the site's root (docs/deploy.md), the icon of the legal pages, which
# link none; fails_when=src/ui/public/ moves or vite's root changes so the build no longer copies it; why_new=the
# release checks look only at what index.html loads; seam=none; no_claim=the icon's pixels or that browsers show it.
expect "release: ... holding public/ alone: the app, its notices, its legal pages, its favicon.ico and its hashed assets" 0 "" -- sh -c "tar -tzf '$TMP/release.tar.gz' > '$TMP/release.list' &&
  ! grep -v '^public/' '$TMP/release.list' && grep -qx 'public/index.html' '$TMP/release.list' &&
  grep -qx 'public/favicon.ico' '$TMP/release.list' &&
  grep -qx 'public/licences.txt' '$TMP/release.list' && ! grep -q '^public/sources/' '$TMP/release.list' &&
  grep -qx 'public/legal-notice/index.html' '$TMP/release.list' && grep -qx 'public/privacy/index.html' '$TMP/release.list' &&
  grep -q '^public/assets/nuocad-kernel-.*\\.wasm\$' '$TMP/release.list'"
# nuocad.com's host sends the .br file in place of the 23 MB one, so a wrong or missing copy is a broken or a slow start.
release_kernel_br() {
  mkdir "$TMP/release-br" && tar -xzf "$TMP/release.tar.gz" -C "$TMP/release-br" || return 1
  node -e '
    const { readFileSync, readdirSync } = require("node:fs");
    const dir = process.argv[1], names = readdirSync(dir), br = names.filter((name) => name.endsWith(".br"));
    if (br.length !== 1 || !/^nuocad-kernel-.*\.wasm\.br$/.test(br[0])) throw new Error("compressed files: " + br);
    const wasm = readFileSync(dir + "/" + br[0].slice(0, -3)), packed = readFileSync(dir + "/" + br[0]);
    if (!require("node:zlib").brotliDecompressSync(packed).equals(wasm)) throw new Error("other bytes than the .wasm");
    if (packed.length > 0.24 * wasm.length) throw new Error(packed.length + " bytes: not the highest level");
  ' "$TMP/release-br/public/assets"
}
expect "release: ... the kernel module also as a Brotli file of the same bytes, at the highest level" 0 "" -- release_kernel_br
# Value: protects=nuocad.com's Help menu offers its legal notice (Impressum) and privacy policy: its release sets them;
# fails_when=build-release.sh stops setting VITE_LEGAL_LINKS or main.tsx stops reading it, so the bundle drops both
# pages; why_new=ui-about.test.ts sets them itself; seam=none; no_claim=the pages' content or that the menu renders them.
# (test.sh's app build checks the other side: a plain build links neither.)
expect "release: ... whose app links nuocad.com's legal notice and privacy policy" 0 "" -- sh -c "mkdir '$TMP/release' &&
  tar -xzf '$TMP/release.tar.gz' -C '$TMP/release' &&
  grep -rqE 'legalNotice:./legal-notice/.,privacy:./privacy/.' '$TMP/release/public/assets'"
# Value: protects=nuocad.com's licences.txt carries the LGPL 2.1 section 6(c) written offer beside the source links,
# with the address to ask and the source release to name; fails_when=vite.config.ts stops reading VITE_LEGAL_LINKS for
# the offer, or the offer loses its terms (three years, the cost limit, the address); why_new=the offer is new (Erik,
# 2026-12-20); seam=none; no_claim=its legal sufficiency. (test.sh's app build checks that a plain build has none.)
release_offer() {
  f="$TMP/release/public/licences.txt"
  grep -qxF 'Written offer of source (LGPL 2.1, section 6(c))' "$f" && grep -qF 'at least three years' "$f" &&
    grep -qF 'no more' "$f" && grep -qF 'contact@unger.software' "$f" &&
    grep -qF "name the source releases kernel-$KERNEL_ID and $("$S/lgpl-sources.sh" tag)." "$f"
}
expect "release: ... whose licences.txt carries the written offer of source, for three years, at cost, by email" 0 "" -- release_offer
# Value: protects=nuocad.com's release shows visitors plain wording for what is not there yet (src/ui/unportedVisitor.ts),
# not the developer wording with ledger states and command ids; fails_when=main.tsx stops reading VITE_LEGAL_LINKS for
# it, or build-release.sh stops setting it; why_new=the visitor wording is new (Erik, 2026-12-20); seam=none;
# no_claim=each control shows it (tests/ui-unported.test.ts). (test.sh's app build checks a plain build bundles none.)
expect "release: ... whose app bundles the visitor wording for what is not there yet" 0 "" -- \
  grep -rqF "(formulas are not supported yet)" "$TMP/release/public/assets"
# Value: protects=production builds compile out dev-only unported UI placeholders (SHOW_UNPORTED = import.meta.env.DEV),
# so deployed visitors never see dead tabs, buttons, menus or disabled dialog controls; fails_when=SHOW_UNPORTED stops
# folding to false in vite build; why_new=compile-out strategy (Erik, 2026-12-21); seam=none; no_claim=runtime rendering.
expect "release: ... and compiles out dev-only unported UI placeholders" 0 "" -- \
  bash "$S/lib/check-unported-bundle.sh" "$TMP/release/public/assets"
# Value: protects=check-unported-bundle.sh fails non-zero when a dev-only sentinel leaks into a production JS bundle and
# ignores CSS files where .unported-field legitimately lives; fails_when=the sentinel regex or --exclude='*.css' breaks;
# why_new=check-unported-bundle.sh is new (2026-12-21); seam=none; no_claim=Vite DCE itself.
mkdir -p "$TMP/unported-css-only" "$TMP/unported-js-leak"
printf '.unported-field { display: inline-flex; }\n' > "$TMP/unported-css-only/index.css"
printf 'export const ok = true;\n' > "$TMP/unported-css-only/index.js"
expect "check-unported-bundle: ignores CSS selectors when JS assets are clean" 0 "" -- \
  bash "$S/lib/check-unported-bundle.sh" "$TMP/unported-css-only"
printf 'const tip = "Roll History Marker Here";\n' > "$TMP/unported-js-leak/index.js"
expect "check-unported-bundle: fails when a dev-only sentinel leaks into a JS asset" 1 "SHOW_UNPORTED" -- \
  bash "$S/lib/check-unported-bundle.sh" "$TMP/unported-js-leak"
mkdir -p "$TMP/unported-empty"
expect "check-unported-bundle: fails when the assets directory does not exist" 1 "assets directory not found" -- \
  bash "$S/lib/check-unported-bundle.sh" "$TMP/unported-missing-dir"
expect "check-unported-bundle: fails when no JS assets exist in the directory" 1 "no JS assets found" -- \
  bash "$S/lib/check-unported-bundle.sh" "$TMP/unported-empty"
# Value: protects=build-release.sh refuses a build the host would refuse or serve broken: a failed build, a missing
# notice or favicon.ico, notices without the source release, a page of site/ over the build's own, a link, a file loaded from outside
# assets/ (either quote) or missing from the build, an index.html with no script, a tar over 100 MB;
# fails_when=one of its checks goes or no longer fails the script; why_new=the real build passes every check, so no
# fixture reached their failures; seam=none (a stand-in bunx first on PATH); no_claim=that vite builds such output.
mkdir -p "$TMP/fakebin"
cat > "$TMP/fakebin/bunx" <<'EOF'
#!/bin/sh
# Stands in for `bunx vite build ... --outDir <dir>`: writes into <dir> the build $FAKE_BUILD names.
out= prev=
for a; do [ "$prev" = --outDir ] && out=$a; prev=$a; done
[ "$FAKE_BUILD" = fail ] && { echo "vite: the build failed" >&2; exit 1; }
mkdir -p "$out/assets"
echo '<script type="module" src="/assets/index-0a1b2c3d.js"></script><link rel="license" href="./licences.txt">' > "$out/index.html"
echo 'export {}' > "$out/assets/index-0a1b2c3d.js"
printf 'notices\nhttps://github.com/ungerik/NuoCAD/releases/tag/%s\nhttps://github.com/ungerik/NuoCAD/releases/tag/%s\nWritten offer of source (LGPL 2.1, section 6(c))\n... name the source releases %s and %s.\n' "$FAKE_TAG" "$FAKE_KERNEL" "$FAKE_KERNEL" "$FAKE_TAG" > "$out/licences.txt"
echo icon > "$out/favicon.ico"
echo callback > "$out/oauth-callback.html"
echo kernel > "$out/assets/nuocad-kernel-0a1b2c3d.wasm"
case "$FAKE_BUILD" in
  no-notices) rm "$out/licences.txt" ;;
  no-favicon) rm "$out/favicon.ico" ;;
  no-callback) rm "$out/oauth-callback.html" ;;
  no-release) echo notices > "$out/licences.txt" ;;
  no-kernel-release) printf 'notices\nhttps://github.com/ungerik/NuoCAD/releases/tag/%s\n' "$FAKE_TAG" > "$out/licences.txt" ;;
  no-offer) printf 'notices\nhttps://github.com/ungerik/NuoCAD/releases/tag/%s\nhttps://github.com/ungerik/NuoCAD/releases/tag/%s\n' "$FAKE_TAG" "$FAKE_KERNEL" > "$out/licences.txt" ;;
  link) ln -s index-0a1b2c3d.js "$out/assets/again.js" ;;
  outside) echo '<script src="https://cdn.example.invalid/x.js"></script>' >> "$out/index.html" ;;
  outside-single) echo "<script src='https://cdn.example.invalid/x.js'></script>" >> "$out/index.html" ;;
  missing) echo '<link rel="stylesheet" href="/assets/index-0a1b2c3d.css">' >> "$out/index.html" ;;
  no-script) echo '<link rel="license" href="./licences.txt">' > "$out/index.html" ;;
  no-kernel) rm "$out"/assets/*.wasm ;;
  huge) head -c 100000100 /dev/urandom > "$out/assets/huge-0a1b2c3d.bin" ;;
  clash) mkdir "$out/privacy" && echo 'the build' > "$out/privacy/index.html" ;;
esac
EOF
chmod +x "$TMP/fakebin/bunx"
fake_release() { env PATH="$TMP/fakebin:$PATH" FAKE_BUILD="$1" FAKE_TAG="$("$S/lgpl-sources.sh" tag)" FAKE_KERNEL="kernel-$KERNEL_ID" "$S/build-release.sh" "$REL_SHA" "$TMP/fake.tar.gz"; }
expect "release: the stand-in build passes every check" 0 "release $REL_SHA" -- fake_release ok
expect "release: a failed build fails the release" 1 "the build failed" -- fake_release fail
expect "release: a build without licences.txt is refused" 1 "public/licences.txt is missing" -- fake_release no-notices
expect "release: a build without favicon.ico is refused" 1 "public/favicon.ico is missing" -- fake_release no-favicon
expect "release: a build without the page a sign-in comes back to is refused" 1 "public/oauth-callback.html is missing" -- fake_release no-callback
expect "release: notices that do not link the source release are refused" 1 "does not link the source archives' release lgpl-sources-" -- fake_release no-release
expect "release: notices that do not link the kernel module's release are refused" 1 "does not link the kernel module's release kernel-$KERNEL_ID" -- fake_release no-kernel-release
expect "release: notices without the written offer of source are refused" 1 "does not carry the written offer of source for kernel-$KERNEL_ID and lgpl-sources-" -- fake_release no-offer
expect "release: a link in public/ is refused" 1 "holds something other than files and directories" -- fake_release link
expect "release: index.html loading a file from outside assets/ is refused" 1 "loads a file from outside the build's assets/" -- fake_release outside
expect "release: ... with a single-quoted URL too" 1 "loads a file from outside the build's assets/: https://cdn.example.invalid/x.js" -- fake_release outside-single
expect "release: index.html loading a file the build does not hold is refused" 1 "loads /assets/index-0a1b2c3d.css, which the build does not hold" -- fake_release missing
expect "release: index.html loading no script is refused" 1 "loads no script from the build's assets/" -- fake_release no-script
expect "release: a build without the kernel module's file is refused" 1 "public/assets/ does not hold one nuocad-kernel-" -- fake_release no-kernel
expect "release: a tar over the host's 100 MB is refused" 1 "the host takes at most 100 MB" -- fake_release huge
expect "release: a page of site/ that would replace a file of the build is refused" 1 "site/privacy would replace public/privacy of the build" -- fake_release clash
expect "sources: the release tag carries the hash of licenses/sources.txt" 0 "lgpl-sources-" -- "$S/lgpl-sources.sh" tag
expect "sources: verify refuses a folder without sources.txt" 1 "sources.txt is missing" -- "$S/lgpl-sources.sh" verify "$TMP"
mkdir -p "$TMP/lgpl" && printf 'not the archive' > "$TMP/lgpl/one.tar.gz" &&
  printf 'one %s https://example.invalid/one\n' "$(printf 'the archive' | shasum -a 256 | cut -c1-64)" > "$TMP/lgpl/sources.txt"
expect "sources: verify refuses an archive whose hash is not the pinned one" 1 "SHA-256 mismatch for one" -- "$S/lgpl-sources.sh" verify "$TMP/lgpl"
printf 'the archive' > "$TMP/lgpl/one.tar.gz"
expect "sources: verify takes the pinned archive" 0 "" -- "$S/lgpl-sources.sh" verify "$TMP/lgpl"
# Value: protects=verify checks the last archive of a sources.txt whose last line has no newline; fails_when=the read
# loop drops its last-line guard and that archive goes unchecked, so a wrong one ships; why_new=every other case ends
# its sources.txt with a newline; seam=none; no_claim=fetch over the network.
mkdir -p "$TMP/lgpl-nonl" && printf 'not the archive' > "$TMP/lgpl-nonl/one.tar.gz" &&
  printf 'one %s https://example.invalid/one' "$(printf 'the archive' | shasum -a 256 | cut -c1-64)" > "$TMP/lgpl-nonl/sources.txt"
expect "sources: verify checks the last archive when sources.txt does not end in a newline" 1 "SHA-256 mismatch for one" -- "$S/lgpl-sources.sh" verify "$TMP/lgpl-nonl"
printf 'x' > "$TMP/lgpl/extra.tar.gz"
expect "sources: verify refuses a file sources.txt does not name" 1 "does not name" -- "$S/lgpl-sources.sh" verify "$TMP/lgpl"
# Value: protects=verify fails when sources.txt pins no archive, so CI never publishes an empty source release;
# fails_when=the count check goes: an empty list beside only sources.txt passes the file-count check; why_new=no case had
# an empty list; seam=none; no_claim=fetch over the network.
mkdir -p "$TMP/lgpl-empty" && printf '\n' > "$TMP/lgpl-empty/sources.txt"
expect "sources: verify refuses a sources.txt that names no archive" 1 "names no archive" -- "$S/lgpl-sources.sh" verify "$TMP/lgpl-empty"
expect "sources: an unknown command exits 2 with usage" 2 "usage: scripts/lgpl-sources.sh" -- "$S/lgpl-sources.sh" bogus

elif part 10; then
# --- test.sh --affected: the vitest files a change can affect (scripts/affected-tests.ts, tests/affected.ts) ---------
# In a scratch copy with a history of its own: the lane sees what is committed, staged, changed and new, runs what it chose
# and fails with it, and never lets a run of everything, or of nothing, read as the other. The rules themselves are tested
# in tests/affected.test.ts.
D=$(scratch affected)
# A node_modules folder of its own, as vitest keeps its results there.
rm "$D/node_modules"; mkdir "$D/node_modules"; ln -s "$ROOT/node_modules/"* "$D/node_modules/"
cp "$ROOT/.gitignore" "$ROOT/VERSION" "$ROOT/bun.lock" "$ROOT/"tsconfig*.json "$ROOT/"vite*.config.ts "$ROOT/CLAUDE.md" "$ROOT/.gitattributes" "$ROOT/.ship-request.json" "$D/"
$COPY "$ROOT/licenses" "$ROOT/site" "$ROOT/parts" "$ROOT/.agents" "$ROOT/.claude-plugin" "$ROOT/.github" "$ROOT/.gstack" "$D/"
# Not the rest of .claude, where agents keep whole worktrees.
mkdir "$D/.claude"; $COPY "$ROOT/.claude/skills" "$D/.claude/"
# Nor what cargo built under kernel/, which is several GB.
git -C "$ROOT" ls-files -co --exclude-standard kernel | while read -r f; do [ ! -f "$ROOT/$f" ] || { mkdir -p "$D/${f%/*}" && cp "$ROOT/$f" "$D/$f"; }; done
# The kernel module and the sketch solver's file, which test.sh wants first: git ignores them here as it does there.
mkdir -p "$D/kernel/build"; $COPY "$ROOT/kernel/build/module" "$ROOT/kernel/build/sketch" "$D/kernel/build/"
ag() { git -C "$D" -c user.name=fixture -c user.email=fixture@example.invalid -c core.hooksPath=/dev/null "$@"; }
ag init -q -b main && ag add -A && ag commit -q -m "fixture: the base" && ag checkout -q -b work
affected() { "$D/scripts/test.sh" --affected --since main "$@"; }
# Keeps what the lane says, for the cases after it.
affected_list() { affected --list 2> "$TMP/affected.txt" || return; cat "$TMP/affected.txt"; }
affected_run() { affected > "$TMP/affected.txt" 2>&1 || return; cat "$TMP/affected.txt"; }
said() { grep -qxF -- "$1" "$TMP/affected.txt"; }
expect "test.sh --affected: nothing changed is no pass" 0 "NO TEST RAN: nothing differs from the merge base with main. This is no pass" -- affected
expect "test.sh --affected: unknown flag exits 2 with usage" 2 "usage: scripts/test.sh --affected" -- affected --no-such-flag
expect "test.sh --all --affected: usage, as --affected would skip the rest" 2 "--affected goes with no other lane or option" -- "$D/scripts/test.sh" --all --affected
expect "test.sh --affected: an unknown --since exits 2" 2 "no merge base of HEAD with no-such-ref" -- "$D/scripts/test.sh" --affected --since no-such-ref
ag mv docs/themes.md docs/themes-moved.md && ag commit -q -m "fixture: a renamed document"
printf '\n' >> "$D/tests/web.test.ts" && ag add tests/web.test.ts
printf '\n' >> "$D/plugins/nuocad/package.json"
printf 'import { expect, it } from "vitest";\nit("runs", () => expect(1).toBe(1));\n' > "$D/tests/new.test.ts"
expect "test.sh --affected --list: committed, staged, unstaged and new files, a renamed one twice" 0 "affected tests: 5 changed files" -- affected_list
expect "test.sh --affected --list: ... a test that changed" 0 "" -- said "  tests/web.test.ts  ← tests/web.test.ts"
expect "test.sh --affected --list: ... a new test" 0 "" -- said "  tests/new.test.ts  ← tests/new.test.ts"
expect "test.sh --affected --list: ... a test that reads a changed file by its path" 0 "" -- said "  tests/agent-plugin.test.ts  ← plugins/nuocad/package.json"
expect "test.sh --affected --list: ... what no test reads" 0 "" -- said "no test reads: docs/themes-moved.md, docs/themes.md"
expect "test.sh --affected --list: ... and that nothing ran" 0 "" -- said "--list: nothing ran"
ag reset -q --hard
expect "test.sh --affected: runs what it chose, and says that is not --all" 0 "test files passed. Before a pull request, scripts/test.sh --all" -- affected_run
expect "test.sh --affected: ... without the words of a passed --all" 1 "" -- grep -q "all stages passed" "$TMP/affected.txt"
printf 'import { expect, it } from "vitest";\nit("runs", () => expect(1).toBe(2));\n' > "$D/tests/new.test.ts"
expect "test.sh --affected: a chosen test that fails exits 1" 1 "expected 1 to be 2" -- affected
rm "$D/tests/new.test.ts"; printf 'const = ;\n' >> "$D/src/mcp/app/viewer/main.ts"
expect "test.sh --affected --list: a source of the live 3D view that does not build chooses the view's tests" 0 "" -- affected_list
expect "test.sh --affected --list: ... also the one that opens the page" 0 "" -- said "  tests/browser-live-view.test.ts  ← src/mcp/app/viewer/main.ts"
ag checkout -q -- src; printf 'x\n' > "$D/unheard-of.txt"
expect "test.sh --affected --list: a file nobody knows is the full suite" 0 "unheard-of.txt: no test imports it and no rule in tests/affected.ts names it" -- affected_list
expect "test.sh --affected --list: ... and says so" 0 "" -- grep -q "^FULL SUITE (" "$TMP/affected.txt"

elif part 11; then
# --- the kernel module's scripts: its name, fetching and publishing it (no cargo, Docker or network) -------------------
# In a small checkout with a history of its own. Nothing may reach GitHub from here: gh is a stand-in that writes down what
# it was asked, and the place the module is fetched from is a folder.
D="$TMP/kernel-checkout"; K="$D/scripts/kernel"
mkdir -p "$K" "$D/scripts/lib" "$D/kernel/ops/src" "$D/kernel/sketch" "$D/licenses" "$D/kernel/build/module" "$D/kernel/build/release"
for f in module-id fetch publish source-archive newest; do cp "$S/kernel/$f.sh" "$K/"; done
cp "$S/lib/errors.sh" "$S/lib/occt-release.sh" "$D/scripts/lib/"; cp "$S/occt-bump.sh" "$D/scripts/"
printf 'fn main() {}\n' > "$D/kernel/ops/src/lib.rs"; printf '[package]\n' > "$D/kernel/Cargo.toml"; echo text > "$D/kernel/README.md"
printf 'the library' > "$TMP/occt.tar.gz"
OCCT_SHA=$(shasum -a 256 "$TMP/occt.tar.gz" | cut -d' ' -f1)
printf 'other %s https://example.invalid/other\nocct %s https://example.invalid/occt\n' "$OCCT_SHA" "$OCCT_SHA" > "$D/licenses/sources.txt"
printf '/kernel/build/\n' > "$D/.gitignore"
kg() { git -C "$D" -c user.name=fixture -c user.email=fixture@example.invalid -c core.hooksPath=/dev/null "$@"; }
kg init -q -b main && kg add -A && kg commit -q -m "fixture: the base" && kg update-ref refs/remotes/origin/main HEAD
KID=$("$K/module-id.sh")

# The name: 16 hex digits that move with every source and OCCT's line, and with nothing else.
name_is() { [ "$("$K/module-id.sh")" = "$1" ]; }
moves() { cp "$D/$1" "$TMP/kept"; echo "// more" >> "$D/$1"; local now; now=$("$K/module-id.sh"); cp "$TMP/kept" "$D/$1"; [ "$now" != "$KID" ] && name_is "$KID"; }
expect "module-id: 16 hex digits" 0 "" -- sh -c "echo '$KID' | grep -qxE '[0-9a-f]{16}'"
expect "module-id: moves with a source" 0 "" -- moves kernel/ops/src/lib.rs
expect "module-id: moves with a manifest" 0 "" -- moves kernel/Cargo.toml
stays() {
  echo more >> "$D/kernel/README.md"; echo x > "$D/kernel/sketch/a.rs"
  printf 'other %s https://example.invalid/another\nocct %s https://example.invalid/occt\n' "$OCCT_SHA" "$OCCT_SHA" > "$D/licenses/sources.txt"
  local r=0; name_is "$KID" || r=1
  kg checkout -q -- . && rm "$D/kernel/sketch/a.rs"
  return $r
}
expect "module-id: stays with a text, the sketch solver's gate and another library's line" 0 "" -- stays
other_occt() { [ "$(NUOCAD_KERNEL_OCCT_SOURCE="$OCCT_SHA https://example.invalid/newer" "$K/module-id.sh")" != "$KID" ]; }
expect "module-id: another OCCT gives another name" 0 "" -- other_occt

# Whether the folder has this checkout's module.
expect "fetch: --check without a module says how to build it" 1 "build it with scripts/kernel/dev.sh" -- "$K/fetch.sh" --check
put() { echo "$1" > "$D/kernel/build/module/nuocad-kernel.id"; printf 'wasm %s' "$KID" > "$D/kernel/build/module/nuocad-kernel.wasm"; echo js > "$D/kernel/build/module/nuocad-kernel.js"; }
put 0123456789abcdef
expect "fetch: --check names the module of other sources" 1 "has module 0123456789abcdef, and not the kernel module of this checkout's sources, $KID" -- "$K/fetch.sh" --check
put "$KID-asan"
expect "fetch: --check takes a checked build of the same sources" 0 "" -- "$K/fetch.sh" --check
put "$KID"
expect "fetch: does nothing when the module is there" 0 "" -- env NUOCAD_KERNEL_RELEASES=file:///nowhere "$K/fetch.sh"

# Packing it. The source archive is a stand-in: source-archive.sh needs Docker, and kernel-source.yml runs it.
expect "publish: refuses a module without its symbols" 1 "nuocad-kernel.js.symbols is missing" -- "$K/publish.sh"
echo symbols > "$D/kernel/build/module/nuocad-kernel.js.symbols"; echo map > "$D/kernel/build/module/nuocad-kernel.wasm.map"
expect "publish: ... or without its list of licences" 1 "LICENCES.txt is missing" -- "$K/publish.sh"
printf 'module %s\nOpen CASCADE\nApache License\nnuocad-kernel-%s-source.tar.gz\n' "$KID" "$KID" > "$D/kernel/build/module/LICENCES.txt"
expect "publish: ... or whose list lacks the LGPL's text" 1 "GNU LESSER GENERAL PUBLIC LICENSE" -- "$K/publish.sh"
echo "GNU LESSER GENERAL PUBLIC LICENSE" >> "$D/kernel/build/module/LICENCES.txt"
echo "a notice from after the build" > "$D/kernel/NOTICE"
expect "publish: ... or was built before a notice was added" 1 "does not have all of kernel/NOTICE" -- "$K/publish.sh"
rm "$D/kernel/NOTICE"
A="nuocad-kernel-$KID-source"
OCCT_FILE=occt/occt-$(printf %s "$OCCT_SHA" | cut -c1-16).tar.gz
pack() { tar -czf "$D/kernel/build/release/$A.tar.gz" -C "$TMP/a" "$A"; }
archive() { # [<file to leave out>]
  rm -rf "$TMP/a"; mkdir -p "$TMP/a/$A/.cargo" "$TMP/a/$A/occt"; cp -R "$D/kernel" "$D/scripts" "$D/licenses" "$TMP/a/$A/"; rm -rf "$TMP/a/$A/kernel/build"
  for f in BUILDING.md TOOLCHAIN.txt .cargo/config.toml scripts/kernel/container.sh scripts/kernel/dev.sh licenses/LGPL-2.1.txt; do echo x > "$TMP/a/$A/$f"; done
  cp "$TMP/occt.tar.gz" "$TMP/a/$A/$OCCT_FILE"
  [ -z "${1:-}" ] || rm "$TMP/a/$A/$1"
  pack
}
archive kernel/ops/src/lib.rs
expect "publish: refuses a source archive that lacks a source" 1 "does not hold kernel/ops/src/lib.rs" -- "$K/publish.sh"
archive BUILDING.md
expect "publish: ... or how to build it" 1 "does not hold BUILDING.md" -- "$K/publish.sh"
archive; printf 'another library' > "$TMP/a/$A/$OCCT_FILE"; pack
expect "publish: ... or holds another OCCT than the pin" 1 "does not hold the OCCT of licenses/sources.txt" -- "$K/publish.sh"
archive; echo older > "$TMP/a/$A/scripts/kernel/newest.sh"; pack
expect "publish: ... or was made before a script changed that does not move the name" 1 "has another scripts/kernel/newest.sh than this checkout" -- "$K/publish.sh"
archive

# Uploading it: never by itself, never without the module's name, never from anywhere but main.
mkdir -p "$TMP/ghbin"
cat > "$TMP/ghbin/gh" <<'EOF'
#!/bin/sh
echo "gh $*" >> "$GH_ASKED"
[ "$1 $2" != "release view" ] || [ -n "${GH_HAS:-}" ]
EOF
chmod +x "$TMP/ghbin/gh"
export GH_ASKED="$TMP/gh.asked"; : > "$GH_ASKED"
publish() { env PATH="$TMP/ghbin:$PATH" "$K/publish.sh" "$@"; }
asked_nothing() { [ ! -s "$GH_ASKED" ]; }
expect "publish: without --publish it packs and uploads nothing" 0 "nothing was uploaded" -- publish
expect "publish: --publish alone is refused" 1 "with NUOCAD_KERNEL_PUBLISH=$KID" -- publish --publish
expect "publish: ... and with another module's name" 1 "with NUOCAD_KERNEL_PUBLISH=$KID" -- env NUOCAD_KERNEL_PUBLISH=0123456789abcdef PATH="$TMP/ghbin:$PATH" "$K/publish.sh" --publish
export NUOCAD_KERNEL_PUBLISH="$KID"
echo change > "$D/note.txt"
expect "publish: refuses a checkout with changes" 1 "changes that are not committed" -- publish --publish
kg add -A && kg commit -q -m "fixture: not on main"
expect "publish: refuses a commit that is not on main" 1 "not on origin/main" -- publish --publish
kg reset -q --hard origin/main
expect "publish: none of these asked GitHub for anything" 0 "" -- asked_nothing
expect "publish: with the module's name it makes the release" 0 "" -- publish --publish
made() { grep "^gh release create kernel-$KID " "$GH_ASKED" | grep "nuocad-kernel-$KID.tar.gz " | grep "nuocad-kernel-$KID-symbols.tar.gz " | grep "$A.tar.gz " | grep "SHA256SUMS " | grep -q -- "--latest=false"; }
expect "publish: ... with its four files, and not as the latest" 0 "" -- made
: > "$GH_ASKED"
expect "publish: a release that is there is left as it is" 0 "is published already" -- env GH_HAS=1 PATH="$TMP/ghbin:$PATH" "$K/publish.sh" --publish
expect "publish: ... and nothing is made" 1 "" -- grep -q "release create" "$GH_ASKED"
unset NUOCAD_KERNEL_PUBLISH

# Fetching what was packed.
export NUOCAD_KERNEL_RELEASES="file://$TMP/releases"
mkdir -p "$TMP/releases"; rm -rf "$D/kernel/build/module"
expect "fetch: a module that is not published says how to build it" 1 "build it with scripts/kernel/dev.sh" -- "$K/fetch.sh"
cp -R "$D/kernel/build/release" "$TMP/releases/kernel-$KID"
expect "fetch: takes the module of this checkout" 0 "kernel module $KID in" -- "$K/fetch.sh"
expect "fetch: ... which --check then finds" 0 "" -- "$K/fetch.sh" --check
whole() { [ -s "$D/kernel/build/module/LICENCES.txt" ] && [ ! -e "$D/kernel/build/module/nuocad-kernel.js.symbols" ] && [ -z "$(find "$D/kernel/build" -name 'fetch.*' -o -name '*.old')" ]; }
expect "fetch: ... with its licences, without the symbols, and leaves nothing else behind" 0 "" -- whole
expect "fetch: --symbols gets the symbols too" 0 "" -- sh -c "'$K/fetch.sh' --symbols && test -s '$D/kernel/build/module/nuocad-kernel.js.symbols'"
# A run that stops after it has taken the old folder away.
mkdir -p "$TMP/mvbin"
printf '#!/bin/sh\ncase $1 in */fetch.*/module) exit 1 ;; esac\nexec /bin/mv "$@"\n' > "$TMP/mvbin/mv"; chmod +x "$TMP/mvbin/mv"
echo older > "$D/kernel/build/module/nuocad-kernel.id"
expect "fetch: a run that stops halfway fails" 1 "" -- env PATH="$TMP/mvbin:$PATH" "$K/fetch.sh"
expect "fetch: ... and puts the old folder back" 0 "" -- grep -qx older "$D/kernel/build/module/nuocad-kernel.id"
# Another run that puts the module there, without its symbols, just before this one does.
printf '#!/bin/sh\ncase $1 in */fetch.*/module) mkdir "$2"; cp "$1"/* "$2/"; rm "$2"/*.symbols ;; esac\nexec /bin/mv "$@"\n' > "$TMP/mvbin/mv"
expect "fetch: two at a time lose no symbols" 0 "" -- env PATH="$TMP/mvbin:$PATH" "$K/fetch.sh" --symbols
two() { [ -s "$D/kernel/build/module/nuocad-kernel.js.symbols" ] && [ ! -e "$D/kernel/build/module/module" ]; }
expect "fetch: ... and leave one folder" 0 "" -- two
# Another run that brings the symbols while this one, which asks for none, is still loading.
cp -R "$D/kernel/build/module" "$TMP/with-symbols"; rm -rf "$D/kernel/build/module"
printf '#!/bin/sh\n[ -d "%s" ] || cp -R "%s" "%s"\nexec "%s" "$@"\n' "$D/kernel/build/module" "$TMP/with-symbols" "$D/kernel/build/module" "$(command -v curl)" > "$TMP/mvbin/curl"
rm "$TMP/mvbin/mv"; chmod +x "$TMP/mvbin/curl"
expect "fetch: a run without symbols leaves those of another" 0 "" -- env PATH="$TMP/mvbin:$PATH" "$K/fetch.sh"
expect "fetch: ... where they are" 0 "" -- two
rm -rf "$D/kernel/build/module"; echo more >> "$TMP/releases/kernel-$KID/nuocad-kernel-$KID.tar.gz"
expect "fetch: --source gets the archive that building it again takes" 0 "" -- sh -c "'$K/fetch.sh' --source '$TMP/their/sources' && cmp '$TMP/their/sources/nuocad-kernel-$KID-source.tar.gz' '$TMP/releases/kernel-$KID/nuocad-kernel-$KID-source.tar.gz' && test ! -e '$D/kernel/build/module'"
expect "fetch: refuses a file with another hash than the release says" 1 "SHA-256 mismatch for nuocad-kernel-$KID.tar.gz" -- "$K/fetch.sh"
expect "fetch: ... and puts nothing in the module's place" 1 "" -- test -e "$D/kernel/build/module"
unset NUOCAD_KERNEL_RELEASES
# Without Docker the newest release was never tried: that is no report that it does not compile.
mkdir -p "$TMP/nodocker"
printf '#!/bin/sh\necho 0123456789012345678901234567890123456789 refs/tags/V9_9_9\n' > "$TMP/nodocker/git"
printf '#!/bin/sh\nexit 1\n' > "$TMP/nodocker/docker"; chmod +x "$TMP/nodocker/git" "$TMP/nodocker/docker"
expect "newest: without a running Docker can't start" 3 "start Docker" -- env PATH="$TMP/nodocker:$PATH" "$K/newest.sh"
printf '#!/bin/sh\necho occt refs/tags/V8_0_1\necho 0123456789012345678901234567890123456789 refs/tags/V9_9_9\n' > "$TMP/nodocker/git"
expect "newest: the pin's own tag is not called the newest release" 0 "" -- sh -c "PATH='$TMP/nodocker:$PATH' '$K/newest.sh' V8_0_1 | grep -qx 'The pin is V8_0_1: nothing to compare.'"
printf '#!/bin/sh\necho occt refs/tags/V8_0_1\n' > "$TMP/nodocker/git"
bump() { env PATH="$TMP/nodocker:$PATH" "$D/scripts/occt-bump.sh" "$@"; }
pin_stays() { kg diff --quiet -- licenses/sources.txt; }
expect "occt-bump: nothing to move when the pin is the newest release" 0 "The pin is OCCT's newest release, V8_0_1: nothing to move." -- bump
expect "occt-bump: ... whose checks its tag asks for, which needs a running Docker" 3 "start Docker" -- bump V8_0_1
expect "occt-bump: a tag OCCT does not have can't start" 3 "OCCT has no tag V7_0_0" -- bump V7_0_0
expect "occt-bump: takes no OCCT but the pin's" 3 "the pin alone says what is built here" -- env NUOCAD_KERNEL_OCCT_SOURCE="$OCCT_SHA https://example.invalid/newer" "$D/scripts/occt-bump.sh"
expect "occt-bump: --help exits 0" 0 "scripts/occt-bump.sh" -- "$D/scripts/occt-bump.sh" --help
expect "occt-bump: unknown flag exits 2 with usage" 2 "usage: scripts/occt-bump.sh" -- "$D/scripts/occt-bump.sh" --no-such-flag
expect "occt-bump: none of these moved the pin" 0 "" -- pin_stays
# Stopped while it builds, it puts back the pin and the module that the container was writing.
mkdir -p "$TMP/bumped" "$D/kernel/build/module"
printf '#!/bin/sh\necho 0123456789012345678901234567890123456789 refs/tags/V9_9_9\n' > "$TMP/bumped/git.ls"
printf '#!/bin/sh\n[ "$1" = ls-remote ] && exec sh "%s"\nexec "%s" "$@"\n' "$TMP/bumped/git.ls" "$(command -v git)" > "$TMP/bumped/git"
printf '#!/bin/sh\nexit 0\n' > "$TMP/bumped/docker"
printf '#!/bin/sh\nwhile [ $# -gt 1 ]; do [ "$1" = -o ] && : > "$2"; shift; done\n' > "$TMP/bumped/curl"; chmod +x "$TMP/bumped"/*
DEV=$(cat "$K/dev.sh" 2>/dev/null || true)
printf '#!/bin/sh\nrm -f kernel/build/module/nuocad-kernel.id\nkill -TERM $PPID\n' > "$K/dev.sh"; chmod +x "$K/dev.sh"
echo before > "$D/kernel/build/module/nuocad-kernel.id"; echo wasm > "$D/kernel/build/module/nuocad-kernel.wasm"
expect "occt-bump: stopped while it builds" 143 "" -- env PATH="$TMP/bumped:$PATH" "$D/scripts/occt-bump.sh"
expect "occt-bump: ... puts the pin back" 0 "" -- pin_stays
expect "occt-bump: ... and the module" 0 "" -- grep -qx before "$D/kernel/build/module/nuocad-kernel.id"
rm -rf "$D/kernel/build/module" "$D/kernel/build/module-before"
if [ -n "$DEV" ]; then printf '%s\n' "$DEV" > "$K/dev.sh"; else rm "$K/dev.sh"; fi
expect "source-archive: refuses another OCCT than licenses/sources.txt has" 3 "NUOCAD_KERNEL_OCCT_SOURCE is set" -- env NUOCAD_KERNEL_OCCT_SOURCE="$OCCT_SHA https://example.invalid/newer" "$K/source-archive.sh"
for s in module-id fetch publish source-archive newest; do
  expect "$s.sh: --help exits 0" 0 "scripts/kernel/$s.sh" -- "$K/$s.sh" --help
  expect "$s.sh: unknown flag exits 2 with usage" 2 "usage: scripts/kernel/$s.sh" -- "$K/$s.sh" --no-such-flag
done
# A module is published by hand from main, after the merge, so nothing that runs by itself may name the script or its switch.
# (The kernel lane packs and checks the files, which uploads nothing.)
expect "publish: no workflow and no lane makes a release with it" 1 "" -- grep -rlE 'publish\.sh.*--publish|NUOCAD_KERNEL_PUBLISH' "$ROOT/.github" "$ROOT/package.json" "$S/test.sh" "$S/kernel/lane-occt.sh" "$S/kernel/dev.sh" "$S/kernel/newest.sh" "$S/kernel/source-archive.sh"
fi
settle_later
printf '  part %s of %s: %s passed, %s failed (%ss)\n' "$PART" "$PARTS" "$PASS" "$FAIL" "$SECONDS" >&2
[ $# -lt 3 ] || echo "$PASS $FAIL" > "$3.counts"
[ "$FAIL" -eq 0 ]

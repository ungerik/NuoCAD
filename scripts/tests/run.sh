#!/usr/bin/env bash
# Negative fixtures (plan §9): each case runs a script against a fake upstream checkout (fake-repo.sh)
# or a scratch copy of the repo's docs, and asserts an exit code and a substring of stderr. No cargo,
# no network. Prints one line per case; exit 1 when any case fails.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
S="$ROOT/scripts"
TMP=$(mktemp -d -t nuocad-fixtures)
trap 'rm -rf "$TMP"' EXIT INT TERM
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

# A scratch copy of the repo's docs, scripts and spec so checks that render or diff never touch the checkout.
scratch() {
  local d="$TMP/scratch-$1"
  mkdir -p "$d"
  cp -R "$ROOT/docs" "$ROOT/scripts" "$ROOT/spec" "$ROOT/src" "$ROOT/tests" "$d/"
  ln -s "$ROOT/node_modules" "$d/node_modules"
  cp "$ROOT/README.md" "$ROOT/package.json" "$d/"
  printf '%s' "$d"
}

FAKE="$TMP/fake"
CLI=$("$HERE/fake-repo.sh" "$FAKE")
SHA=$(git -C "$FAKE" rev-parse HEAD)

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
# E_WORKTREE_EXISTS: pre-register a worktree at the path the script will choose is not deterministic; simulate by
# locking the temp root read-only so `git worktree add` fails in the collision branch of the trap test below.
rm -f "$FAKE/README.fixture"
# kill -TERM during extraction: the trap must still remove the worktree
( printf 'dirty\n' >> "$FAKE/README.fixture"; "$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --cli-bin "$TMP/slow-cli" --out "$TMP/snap6" & echo $! > "$TMP/pid"; wait ) >/dev/null 2>&1 &
cat > "$TMP/slow-cli" <<'EOF'
#!/usr/bin/env bash
sleep 5; echo '[]'
EOF
chmod +x "$TMP/slow-cli"
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -f "$TMP/pid" ] && [ "$(git -C "$FAKE" worktree list | wc -l)" -gt 1 ] && break; sleep 0.3; done
if [ -f "$TMP/pid" ]; then kill -TERM "$(cat "$TMP/pid")" 2>/dev/null || true; fi
# bash runs a trapped signal's handler only after the foreground child (the 5 s stub) exits: wait for the process to go.
for _ in $(seq 1 40); do kill -0 "$(cat "$TMP/pid" 2>/dev/null || echo 0)" 2>/dev/null || break; sleep 0.25; done
rm -f "$FAKE/README.fixture"
expect "extract: TERM mid-run leaves no worktree" 0 "" -- sh -c "test \$(git -C '$FAKE' worktree list | wc -l) -eq 1"

# --- enum parser --------------------------------------------------------------------------------------
printf 'pub enum FeatureKind {\n    A {\n        x: u8,\n' > "$TMP/unbalanced.rs"
expect "parse_feature_kinds: E_ENUM_PARSE on an unbalanced brace" 1 "E_ENUM_PARSE" -- python3 -I "$S/lib/parse_feature_kinds.py" --file "$TMP/unbalanced.rs"
printf '#[weird]\npub enum FeatureKind {\n    A { x: u8 },\n}\n' > "$TMP/attr.rs"
expect "parse_feature_kinds: E_ENUM_PARSE on an unknown attribute" 1 "unknown attribute" -- python3 -I "$S/lib/parse_feature_kinds.py" --file "$TMP/attr.rs"

# --- D10 doc checks on scratch copies -----------------------------------------------------------------
D=$(scratch clean)
git -C "$ROOT" status --porcelain > "$TMP/status.before"
expect "check-port-docs: clean copy passes" 0 "all checks passed" -- "$S/check-port-docs.sh" --root "$D" --quiet
git -C "$ROOT" status --porcelain > "$TMP/status.after"
D=$(scratch typo); printf '\nThe command `sketch.rectangel.two_point` is wrong.\n' >> "$D/docs/cad-api.md"
expect "check-port-docs: namespace typo → E_UNKNOWN_ID with nearest" 1 'nearest: "sketch.rectangle.two_point"' -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch prefix); printf '\nAll of `sketch.constraint.*` and none of `sketch.nothing.*`.\n' >> "$D/docs/cad-api.md"
expect "check-port-docs: prefix rule passes a real prefix, fails a bogus one" 1 'no catalogue id has the prefix "sketch.nothing."' -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch allow); printf '\nUpstream names it `control.pending`.\n' >> "$D/docs/cad-api.md"
expect "check-port-docs: allowlisted upstream name passes" 0 "all checks passed" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch frag); printf '\nSee [the runbook](solidcraft-porting-guide.md#no-such-heading).\n' >> "$D/docs/cad-api.md"
expect "check-port-docs: broken #fragment → E_BROKEN_LINK" 1 "E_BROKEN_LINK" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch stale); printf '\nedited by hand\n' >> "$D/docs/generated/solidcraft-features.md"
expect "check-port-docs: hand-edited render → E_STALE_RENDER" 1 "E_STALE_RENDER" -- "$S/check-port-docs.sh" --root "$D" --quiet
expect "check-port-docs: never writes into the checkout" 0 "" -- diff -q "$TMP/status.before" "$TMP/status.after"
D=$(scratch dup); jq '.entries["sketch.finish"].toolName = "sketch_create" | .entries["sketch.finish"].authored = true' "$D/docs/cad-catalogue.overlay.json" > "$D/o.json" && mv "$D/o.json" "$D/docs/cad-catalogue.overlay.json"
expect "check-port-docs: duplicate toolName → E_OVERLAY" 1 "duplicate toolName" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch kinds); jq '.scope.featureKinds += ["Unicorn"]' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect "check-port-docs: featureKinds mismatch → E_FEATUREKINDS" 1 "E_FEATUREKINDS" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch manifest); jq '.pin = "0000000000000000000000000000000000000000"' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect "check-port-docs: pin ≠ manifest → E_MANIFEST" 1 "E_MANIFEST" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch discipline); jq '.units |= map(if .status == "ported" then .lastReconciled = null else . end)' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect "check-port-docs: ported row without lastReconciled → E_LEDGER_DISCIPLINE" 1 "E_LEDGER_DISCIPLINE" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch schema); jq '.units[0].status = "done"' "$D/docs/solidcraft-port-ledger.json" > "$D/l.json" && mv "$D/l.json" "$D/docs/solidcraft-port-ledger.json"
expect "check-port-docs: bad status → E_LEDGER_SCHEMA" 1 "E_LEDGER_SCHEMA" -- "$S/check-port-docs.sh" --root "$D" --quiet
D=$(scratch unanchored); printf '\nE_IMAGINARY|1|e_imaginary|made up %%s\n' > "$D/extra"; sed -i '' "s|^E_NETWORK|E_IMAGINARY\|1\|e_imaginary\|made up %s\nE_NETWORK|" "$D/scripts/lib/errors.sh" 2>/dev/null || python3 - "$D/scripts/lib/errors.sh" <<'PY'
import sys; p=sys.argv[1]; s=open(p).read(); s=s.replace("E_NETWORK|3|e_network|network error: %s", "E_IMAGINARY|1|e_imaginary|made up %s\nE_NETWORK|3|e_network|network error: %s"); open(p,'w').write(s)
PY
expect "check-port-docs: code without an anchor → E_CODE_UNANCHORED" 1 "E_CODE_UNANCHORED" -- "$S/check-port-docs.sh" --root "$D" --quiet

# --- batch validation ------------------------------------------------------------------------------------
jq '.steps[1].params.sketch = {"$ref": "#/steps/4/result/feature"}' "$ROOT/spec/examples/plate.batch.json" > "$TMP/fwd.json"
expect "validate-batch: forward \$ref rejected" 1 "forward reference" -- bun "$S/lib/validate-batch.ts" "$TMP/fwd.json"
jq '.steps += [{"command":"inspect.measure","params":{},"intent":"x"}]' "$ROOT/spec/examples/plate.batch.json" > "$TMP/ro.json"
expect "validate-batch: read-only step rejected" 1 "not batchable" -- bun "$S/lib/validate-batch.ts" "$TMP/ro.json"

# --- D12 redaction and dry run ----------------------------------------------------------------------------
expect "count-tool-tokens: --dry-run needs no key" 0 "dry run:" -- env -u ANTHROPIC_API_KEY bun "$S/count-tool-tokens.ts" --dry-run
expect "count-tool-tokens: E_NO_API_KEY without a key" 3 "E_NO_API_KEY" -- env -u ANTHROPIC_API_KEY bun "$S/count-tool-tokens.ts"
expect "count-tool-tokens: the key never appears in output" 3 "" -- sh -c "ANTHROPIC_API_KEY=sk-ant-FIXTURE-SECRET-123 bun '$S/count-tool-tokens.ts' --model no-such-model 2>&1 | grep -q FIXTURE-SECRET && exit 9; exit 3"

# --- D5 sync against the fake repo (renames entry, pending event visible) ----------------------------------
D=$(scratch sync)
"$S/solidcraft-extract.sh" --repo "$FAKE" --rev "$SHA" --cli-bin "$CLI" --out "$D/docs/generated" >/dev/null 2>&1
jq --arg pin "$SHA" '.pin = $pin | .renames = {"inspect.silhouette": "inspect.outline"} | .pending = [{"unit":"command:solid.extrude","what":"fixture event","seenAt":"abc1234"}] | .units = [{"id":"solid.extrude","kind":"command","source":"crates/engine/src/cmd/features.rs","target":"docs/cad-api.md","status":"ported","lastReconciled":$pin,"workflowTag":"unresolved","notes":"fixture"}]' "$ROOT/docs/solidcraft-port-ledger.json" > "$D/docs/solidcraft-port-ledger.json"
# upstream moves: rename inspect.silhouette → inspect.outline, add a key to solid.extrude's params, touch features.rs
sed -i.bak 's/inspect.silhouette/inspect.outline/' "$FAKE/bin/solidcraft-cli" "$FAKE/crates/engine/src/cmd/features.rs" && rm -f "$FAKE/bin/solidcraft-cli.bak" "$FAKE/crates/engine/src/cmd/features.rs.bak"
sed -i.bak 's/distance: expr; sketch?: id/distance: expr; taper?: angle; sketch?: id/' "$FAKE/bin/solidcraft-cli" && rm -f "$FAKE/bin/solidcraft-cli.bak"
git -C "$FAKE" commit -q -am "fixture: rename and a new key"
HEAD2=$(git -C "$FAKE" rev-parse HEAD)
expect "sync: reports the rename, the type-level change on a ported unit, and the pending event" 0 "checked 1 units at" -- env NUOCAD_FAKE_CLI="$CLI" sh -c "cd '$D' && scripts/solidcraft-sync.sh --repo '$FAKE' --head '$HEAD2' > '$TMP/sync.md'"
expect "sync: rename per renames map" 0 "" -- grep -q 'inspect.silhouette` → `inspect.outline' "$TMP/sync.md"
expect "sync: type-level params change on the ported unit" 0 "" -- grep -q 'solid.extrude` \*\*(ported)\*\*: +\[.taper' "$TMP/sync.md"
expect "sync: existing pending event stays visible" 0 "" -- grep -q 'fixture event' "$TMP/sync.md"
expect "sync: --render is the only writer" 0 "rendered" -- sh -c "cd '$D' && scripts/solidcraft-sync.sh --render"

printf '%s passed, %s failed\n' "$PASS" "$FAIL" >&2
[ "$FAIL" -eq 0 ]

#!/usr/bin/env bash
# Structural checks over the port docs (D10). Never writes into the checkout; renders into a temp dir
# and diffs. Exit 0 ok · 1 a check failed · 2 usage · 3 environment. Each failure is one line
# `<file>:<line>: … [E_…]` (or `E_…: …`), then `see:` and `fix:` lines at the end.
#
#   scripts/check-port-docs.sh [--root <dir>] [--quiet]
#
# Checks: command ids in D2/D3/D4 docs exist in the committed D8 JSON (grammar below, allowlist
# scripts/port-docs-allowlist.txt, `<prefix>.*` passes when a catalogue id has that prefix); relative
# links and #fragments in D1–D6, README and the plans index resolve; every file in docs/plans/ has a line in
# docs/plans/README.md; rendered markdown (generated tables, ledger,
# tool table) is fresh; the ledger validates (schema + discipline); the §9 companion table's keys equal
# the ledger's featureKinds; the overlay's keys equal the scope and every canonicalId is in the
# generated union and toolNames are unique; the manifest sha equals the ledger pin; every E_* code
# in errors.sh has an anchor in the guide and the TypeScript mirror agrees; the example batch validates; the
# pin-dependent counts the docs quote (FACTS) agree with the snapshot, ledger and overlay.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
QUIET=no
while [ $# -gt 0 ]; do
  case "$1" in
    --root) [ $# -ge 2 ] || { printf 'usage: scripts/check-port-docs.sh [--root <dir>] [--quiet]\n' >&2; exit 2; }; ROOT=$(cd "$2" && pwd); shift 2 ;;
    --quiet) QUIET=yes; shift ;;
    -h|--help) sed -n '2,/^[^#]/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'unknown argument: %s\nusage: scripts/check-port-docs.sh [--root <dir>] [--quiet]\n' "$1" >&2; exit 2 ;;
  esac
done
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"
# shellcheck source=lib/render.sh
. "$HERE/lib/render.sh"
need_tool jq "brew install jq (≥ 1.7)"
need_tool python3 "brew install python (≥ 3.11)"
need_tool bun "curl -fsSL https://bun.sh/install | bash (≥ 1.3)"

GEN="$ROOT/docs/generated"
LEDGER="$ROOT/docs/solidcraft-port-ledger.json"
GUIDE="$ROOT/docs/solidcraft-porting-guide.md"
OVERLAY="$ROOT/docs/cad-catalogue.overlay.json"
ALLOW="$ROOT/scripts/port-docs-allowlist.txt"
for f in "$GEN/solidcraft-commands.json" "$GEN/solidcraft-features.json" "$GEN/manifest.json" "$LEDGER" "$GUIDE" "$OVERLAY"; do
  [ -f "$f" ] || fail E_PREREQ "the port docs are incomplete; see the plan's steps" "$f"
done
TMP=$(mktemp -d "${TMPDIR:-/tmp}/check-port-docs.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
trap 'exit 143' INT TERM
FAILS=0
note() { [ "$QUIET" = yes ] || printf '%s\n' "$1" >&2; }
bad() { printf '%s\n' "$1" >&2; FAILS=$((FAILS + 1)); }

# ---- 1. command ids in the docs ------------------------------------------------------------------
jq -r '.commands[].id' "$GEN/solidcraft-commands.json" | sort > "$TMP/ids"
NAMESPACES=$(cut -d. -f1 "$TMP/ids" | sort -u | tr '\n' '|' | sed 's/|$//')
ID_DOCS="docs/solidcraft-porting-guide.md docs/cad-api.md docs/solidcraft-port-ledger.md spec/cad-api.ts"
# A crashing check (a traceback on stderr) exits 1 like one that found problems: stderr tells them apart.
python3 -I - "$ROOT" "$TMP/ids" "$ALLOW" "$NAMESPACES" $ID_DOCS <<'PY' > "$TMP/idcheck" 2> "$TMP/idcheck.err" || true
import re, sys, os, difflib
root, idsfile, allowfile, namespaces, *docs = sys.argv[1:]
ids = set(open(idsfile).read().split())
allow = {}
if os.path.exists(allowfile):
    for line in open(allowfile):
        line = line.split("#", 1)
        if line[0].strip(): allow[line[0].strip()] = True
ns = namespaces.split("|")
# grammar: starts after start-of-line, whitespace, backtick, ( " or ' (never after / or .), ns in set,
# segments [a-z0-9_]+, ends at a non-identifier boundary; a last segment that is a file extension is a file name.
# The prefix form is `<prefix>.*`, or a trailing `.` right before a backtick or `<` (`sketch.constraint.`,
# `construct.plane.<kind>`); any other full stop after an id ends the sentence.
pat = re.compile(r'(?:(?<=^)|(?<=[\s`("\']))(' + "|".join(map(re.escape, ns)) + r')((?:\.[a-z][a-z0-9_]*)+)(\.\*|\.(?=[`<]))?(?![A-Za-z0-9_])')
EXT = {"rs","md","json","ts","sh","toml","py","js","lock","yml"}
bad = 0
for doc in docs:
    p = os.path.join(root, doc)
    if not os.path.exists(p): continue
    for n, line in enumerate(open(p, encoding="utf-8"), 1):
        for m in pat.finditer(line):
            cid = m.group(1) + m.group(2)
            if cid.split(".")[-1] in EXT: continue
            if m.group(3):
                if not any(i.startswith(cid + ".") for i in ids):
                    print(f"{doc}:{n}: no catalogue id has the prefix \"{cid}.\" [E_UNKNOWN_ID]"); bad += 1
                continue
            if cid in ids or cid in allow: continue
            # camelCase method names never match the grammar; a `ops.` prefix is excluded by the ns set.
            near = difflib.get_close_matches(cid, ids, n=1)
            print(f"{doc}:{n}: unknown command id \"{cid}\" (nearest: \"{near[0] if near else ''}\") [E_UNKNOWN_ID]"); bad += 1
sys.exit(1 if bad else 0)
PY
if [ -s "$TMP/idcheck.err" ]; then cat "$TMP/idcheck.err" >&2; bad "the command id check crashed (traceback above) [E_PREREQ]"; fi
if [ -s "$TMP/idcheck" ]; then
  while IFS= read -r l; do bad "$l"; done < "$TMP/idcheck"
  note "fix: a typo → use the nearest id; upstream-only → add to scripts/port-docs-allowlist.txt; new upstream id → run scripts/solidcraft-sync.sh"
else
  note "ids: ok ($(wc -l < "$TMP/ids" | tr -d ' ') catalogue ids)"
fi

# ---- 2. relative links and fragments --------------------------------------------------------------
LINK_DOCS="docs/solidcraft-investigation.md docs/solidcraft-porting-guide.md docs/cad-api.md docs/solidcraft-port-ledger.md docs/design.md docs/mcp-tutorial.md README.md docs/plans/README.md"
python3 -I - "$ROOT" $LINK_DOCS <<'PY' > "$TMP/links" 2> "$TMP/links.err" || true
import re, sys, os
root, *docs = sys.argv[1:]
link = re.compile(r'\]\(([^)\s]+)\)')
def slugs(path):
    out = set()
    for line in open(path, encoding="utf-8"):
        if line.startswith("#"):
            text = line.lstrip("#").strip()
            # GitHub's slug: lower case, punctuation dropped except - and _, spaces become hyphens.
            text = re.sub(r"[`*]", "", text)
            s = re.sub(r"[^a-z0-9 _\-]", "", text.lower()).strip().replace(" ", "-")
            out.add(s)
    return out
bad = 0
for doc in docs:
    p = os.path.join(root, doc)
    if not os.path.exists(p): continue
    for n, line in enumerate(open(p, encoding="utf-8"), 1):
        for m in link.finditer(line):
            t = m.group(1)
            if re.match(r"^[a-z]+:", t) or t.startswith("mailto:"): continue
            target, _, frag = t.partition("#")
            tp = os.path.normpath(os.path.join(os.path.dirname(p), target)) if target else p
            if target and not os.path.exists(tp):
                print(f"{doc}:{n}: link target {t} does not exist [E_BROKEN_LINK]"); bad += 1; continue
            if frag and tp.endswith(".md"):
                if frag.lower() not in slugs(tp):
                    print(f"{doc}:{n}: link target {t} does not exist (no heading for #{frag}) [E_BROKEN_LINK]"); bad += 1
sys.exit(1 if bad else 0)
PY
if [ -s "$TMP/links.err" ]; then cat "$TMP/links.err" >&2; bad "the link check crashed (traceback above) [E_PREREQ]"; fi
if [ -s "$TMP/links" ]; then while IFS= read -r l; do bad "$l"; done < "$TMP/links"; else note "links: ok"; fi

# ---- 2b. every plan is in the plans index -------------------------------------------------------
for plan in "$ROOT"/docs/plans/*.md; do
  name=$(basename "$plan")
  [ "$name" = README.md ] && continue
  grep -qF "]($name)" "$ROOT/docs/plans/README.md" 2>/dev/null || bad "docs/plans/$name has no line in docs/plans/README.md: add one with what it covers and its status [E_BROKEN_LINK]"
done

# ---- 3. stale renders ------------------------------------------------------------------------------
mkdir -p "$TMP/render"
render_command_map "$GEN/solidcraft-commands.json" "$TMP/render/solidcraft-command-map.md"
render_features "$GEN/solidcraft-features.json" "$TMP/render/solidcraft-features.md"
render_ledger "$LEDGER" "$TMP/render/solidcraft-port-ledger.md"
for pair in "solidcraft-command-map.md|$GEN|scripts/solidcraft-extract.sh --render" "solidcraft-features.md|$GEN|scripts/solidcraft-extract.sh --render" "solidcraft-port-ledger.md|$ROOT/docs|scripts/solidcraft-sync.sh --render"; do
  name=${pair%%|*}; rest=${pair#*|}; dir=${rest%%|*}; cmd=${rest#*|}
  if [ ! -f "$dir/$name" ]; then bad "rendered file is missing: ${dir#"$ROOT"/}/$name [E_STALE_RENDER]"; note "fix: $cmd"; continue; fi
  if ! diff -u "$dir/$name" "$TMP/render/$name" > "$TMP/render/$name.diff"; then
    bad "rendered file is stale: ${dir#"$ROOT"/}/$name [E_STALE_RENDER]"
    [ "$QUIET" = yes ] || head -20 "$TMP/render/$name.diff" >&2
    note "fix: $cmd"
  fi
done
if (cd "$ROOT" && bun scripts/gen-catalogue.ts --check 2>"$TMP/gen.err"); then note "catalogue renders: ok"; else bad "catalogue outputs are stale: $(tr '\n' ' ' < "$TMP/gen.err") [E_STALE_RENDER]"; note "fix: bun scripts/gen-catalogue.ts"; fi
if (cd "$ROOT" && bun scripts/gen-ledger-units.ts --check 2>"$TMP/units.err"); then note "ledger rows: ok"; else bad "ledger rows are stale: $(tr '\n' ' ' < "$TMP/units.err") [E_STALE_RENDER]"; note "fix: bun scripts/gen-ledger-units.ts"; fi
if (cd "$ROOT" && bun scripts/gen-mcp-tutorial.ts --check 2>"$TMP/mcp-tut.err"); then note "mcp tutorial: ok"; else bad "mcp tutorial render is stale: $(tr '\n' ' ' < "$TMP/mcp-tut.err") [E_STALE_RENDER]"; note "fix: bun scripts/gen-mcp-tutorial.ts"; fi

# ---- 4. ledger schema and discipline --------------------------------------------------------------
if (cd "$ROOT" && bun scripts/lib/validate-ledger.ts "$LEDGER" --root "$ROOT" 2>"$TMP/ledger.err"); then note "ledger: ok"; else while IFS= read -r l; do bad "$l"; done < "$TMP/ledger.err"; fi

# ---- 5. §9 companion table keys == ledger featureKinds ------------------------------------------
awk '/^## 9\. Feature semantics/{f=1;next} /^## /{f=0} f && /^\| `[A-Z][A-Za-z0-9]*` \|/{gsub(/`/,"",$2); print $2}' "$GUIDE" | sort > "$TMP/table.kinds"
jq -r '.scope.featureKinds[]' "$LEDGER" | sort > "$TMP/ledger.kinds"
MISSING=$(comm -13 "$TMP/table.kinds" "$TMP/ledger.kinds" | tr '\n' ' ')
EXTRA=$(comm -23 "$TMP/table.kinds" "$TMP/ledger.kinds" | tr '\n' ' ')
if [ -n "$MISSING$EXTRA" ]; then bad "companion table and ledger featureKinds differ: missing [${MISSING% }], extra [${EXTRA% }] [E_FEATUREKINDS]"; else note "featureKinds: ok ($(wc -l < "$TMP/ledger.kinds" | tr -d ' '))"; fi
jq -r '.variants[].name' "$GEN/solidcraft-features.json" | sort > "$TMP/all.kinds"
NOTVAR=$(comm -23 "$TMP/ledger.kinds" "$TMP/all.kinds" | tr '\n' ' ')
[ -z "$NOTVAR" ] || bad "ledger featureKinds not variants at the pin: ${NOTVAR% } [E_FEATUREKINDS]"

# ---- 6. overlay structure ---------------------------------------------------------------------------
F0=$FAILS
# A scope entry that names no registry id (a typo, or an id removed upstream) silently shrinks the scope.
for id in $(jq -r '.scope.ids[], .scope.exclude[]' "$LEDGER"); do
  grep -qxF "$id" "$TMP/ids" || bad "ledger scope names \"$id\", which is not in the catalogue at the pin [E_UNKNOWN_ID]"
done
for p in $(jq -r '.scope.prefixes[]' "$LEDGER"); do
  grep -q "^$(printf '%s' "$p" | sed 's/\./\\./g')" "$TMP/ids" || bad "ledger scope prefix \"$p\" matches no catalogue id at the pin [E_UNKNOWN_ID]"
done
# Scope is by category: every upstream id is in (`prefixes`, `ids`) or out (`excludePrefixes`), so a namespace
# upstream adds needs a decision instead of falling out of scope unseen; every exclusion says why.
UNCL=$(jq -r --slurpfile l "$LEDGER" '($l[0].scope) as $s | .commands[].id | select(. as $id | (any($s.ids[]; . == $id) or any($s.prefixes[], ($s.excludePrefixes // [])[]; . as $p | $id | startswith($p))) | not)' "$GEN/solidcraft-commands.json" | sort -u | tr '\n' ' ')
[ -z "$UNCL" ] || bad "upstream ids in no scope category: ${UNCL% } [E_UNCLASSIFIED]"
[ -z "$UNCL" ] || note "fix: add the namespace to the ledger scope's prefixes (in scope) or to excludePrefixes with a reason (out of scope)"
NOREASON=$(jq -r '.scope as $s | ($s.exclude[], ($s.excludePrefixes // [])[]) | select(. as $k | ($s.reasons // {}) | has($k) | not)' "$LEDGER" | tr '\n' ' ')
[ -z "$NOREASON" ] || bad "ledger scope exclusions without a reason in scope.reasons: ${NOREASON% } [E_UNCLASSIFIED]"
jq -r '.entries | keys[]' "$OVERLAY" | sort > "$TMP/overlay.keys"
jq -r --slurpfile l "$LEDGER" '($l[0].scope) as $s | .commands[] | .id | select(. as $id | any($s.ids[]; . == $id) or any($s.prefixes[]; . as $p | $id | startswith($p))) | select(. as $id | any($s.exclude[]; . == $id) | not)' "$GEN/solidcraft-commands.json" | sort -u > "$TMP/scope.ids"
if ! diff -q "$TMP/overlay.keys" "$TMP/scope.ids" >/dev/null; then bad "catalogue overlay: keys differ from the scope: $(comm -3 "$TMP/overlay.keys" "$TMP/scope.ids" | tr -s '\t\n' ' ') [E_OVERLAY]"; note "fix: bun scripts/gen-catalogue.ts"; fi
DUP=$(jq -r '.entries[].toolName' "$OVERLAY" | sort | uniq -d | tr '\n' ' ')
[ -z "$DUP" ] || bad "catalogue overlay: duplicate toolName ${DUP% } [E_OVERLAY]"
if [ -f "$ROOT/spec/cad-catalogue.generated.ts" ]; then
  jq -r '.entries[].canonicalId' "$OVERLAY" | sort -u > "$TMP/canon"
  grep -o '^  | "[a-z0-9_.]*"' "$ROOT/spec/cad-catalogue.generated.ts" | sed 's/^  | "//;s/"$//' | sort -u > "$TMP/union"
  NOTIN=$(comm -23 "$TMP/canon" "$TMP/union" | tr '\n' ' ')
  [ -z "$NOTIN" ] || bad "catalogue overlay: canonicalId not in the generated union: ${NOTIN% } [E_OVERLAY]"
fi
[ "$FAILS" -gt "$F0" ] || note "overlay: ok"
if [ -f "$ROOT/spec/examples/plate.batch.json" ]; then
  if (cd "$ROOT" && bun scripts/lib/validate-batch.ts spec/examples/plate.batch.json --overlay "$OVERLAY" 2>"$TMP/batch.err"); then note "example batch: ok"; else while IFS= read -r l; do bad "$l [E_OVERLAY]"; done < "$TMP/batch.err"; fi
fi

# ---- 7. manifest ↔ pin ------------------------------------------------------------------------------
MSHA=$(jq -r '.sha // empty' "$GEN/manifest.json"); PIN=$(jq -r '.pin // empty' "$LEDGER")
F0=$FAILS
if [ "$MSHA" != "$PIN" ]; then bad "generated manifest ${MSHA:-none} does not match ledger pin ${PIN:-none} [E_MANIFEST]"; fi
for f in solidcraft-commands.json solidcraft-features.json; do
  JSHA=$(jq -r '.sha // empty' "$GEN/$f")
  [ "$JSHA" = "$MSHA" ] || bad "docs/generated/$f is at ${JSHA:-none}, its manifest at ${MSHA:-none}: a mixed snapshot [E_MANIFEST]"
done
if [ "$FAILS" -gt "$F0" ]; then note "fix: the move-the-pin runbook (guide §13.4)"; else note "manifest: ok"; fi

# ---- 8. pin facts: counts the docs quote at the pin agree with the snapshot, ledger and overlay ----------
TOOLS=$(cd "$ROOT" && bun scripts/count-tool-tokens.ts --dry-run 2>/dev/null | jq -r '.toolCount' 2>/dev/null || true)
case "$TOOLS" in ''|*[!0-9]*) bad "bun scripts/count-tool-tokens.ts --dry-run gave no tool count, so the docs' tools facts went unchecked [E_STALE_PIN_FACT]"; note "fix: run bun scripts/count-tool-tokens.ts --dry-run and fix what it reports"; TOOLS="" ;; esac
python3 -I - "$ROOT" "${TOOLS:-}" <<'PY' > "$TMP/facts" 2> "$TMP/facts.err" || true
import json, os, re, sys
root, tools = sys.argv[1], sys.argv[2]
load = lambda p: json.load(open(os.path.join(root, p), encoding="utf-8"))
manifest, ledger = load("docs/generated/manifest.json"), load("docs/solidcraft-port-ledger.json")
commands, features = load("docs/generated/solidcraft-commands.json")["commands"], load("docs/generated/solidcraft-features.json")
want = {"pin": ledger["pin"][:8], "pinfull": ledger["pin"], "cmds": str(manifest["commandCount"]),
        "scope": str(len(load("docs/cad-catalogue.overlay.json")["entries"])), "kinds": str(len(ledger["scope"]["featureKinds"])),
        "variants": str(manifest["featureCount"]), "types": str(len(features.get("types", {}))),
        "disabled": str(sum(1 for c in commands if c.get("enabled") is False)), "tools": tools}
# (file, pattern): every match's named groups must equal want[group], so a repeated count cannot go stale.
FACTS = [
    ("docs/solidcraft-porting-guide.md", r"(?P<scope>\d+) of upstream's (?P<cmds>\d+)\s+command ids at `(?P<pin>[0-9a-f]{8})`"),
    ("docs/solidcraft-porting-guide.md", r"and (?P<kinds>\d+) of its (?P<variants>\d+) `FeatureKind`\s+variants"),
    ("docs/solidcraft-porting-guide.md", r"command specs at the first pin, (?P<cmds>\d+) at (?P<pin>[0-9a-f]{8})\)"),
    ("docs/solidcraft-porting-guide.md", r"(?P<disabled>\d+) of (?P<cmds>\d+) false at `(?P<pin>[0-9a-f]{8})`"),
    ("docs/solidcraft-porting-guide.md", r"(?P<variants>\d+) variants and (?P<types>\d+) same-file types at `(?P<pin>[0-9a-f]{8})`"),
    ("docs/solidcraft-porting-guide.md", r"\((?P<cmds>\d+) rows at `(?P<pin>[0-9a-f]{8})`"),
    ("docs/cad-api.md", r"(?P<cmds>\d+) commands at the pin\)"),
    ("docs/cad-api.md", r"filtered by the ledger's `scope` block \((?P<scope>\d+) ids\)"),
    ("docs/cad-api.md", r"at the `(?P<pin>[0-9a-f]{8})` pin[^:]*: (?P<tools>\d+) tools \((?P<scope>\d+) catalogue"),
    ("ATTRIBUTION.md", r"^\| `docs/generated/[^\n]*?\| `(?P<pinfull>[0-9a-f]{40})`"),
    ("ATTRIBUTION.md", r"^\| `src/ui/(?:generated/|assets/icons/svg/|theme\.ts`)[^\n]*?\| `(?P<pinfull>[0-9a-f]{40})`"),
]
bad = 0
for doc, pattern in FACTS:
    text = open(os.path.join(root, doc), encoding="utf-8").read()
    matches = list(re.finditer(pattern, text, re.M))
    if not matches:
        print(f"{doc}: pin fact not found (/{pattern}/): the sentence changed; update it or FACTS in scripts/check-port-docs.sh [E_STALE_PIN_FACT]"); bad += 1
        continue
    for m in matches:
        line = text.count("\n", 0, m.start()) + 1
        for name, got in m.groupdict().items():
            if want[name] and got != want[name]:
                print(f"{doc}:{line}: says {name} {got}, the pin's snapshot, ledger or overlay say {want[name]} [E_STALE_PIN_FACT]"); bad += 1
# The guide's §1 table gives each namespace's ids in scope: every "`ns` N" cell must match the overlay.
guide = "docs/solidcraft-porting-guide.md"
text = open(os.path.join(root, guide), encoding="utf-8").read()
per_ns = {}
for entry in load("docs/cad-catalogue.overlay.json")["entries"].values():
    per_ns[entry["namespace"]] = per_ns.get(entry["namespace"], 0) + 1
table = re.search(r"^\| Category \| Namespaces \(ids in scope\) \|\n(?:\|.*\n)+", text, re.M)
if not table:
    print(f"{guide}: the §1 namespace table (| Category | Namespaces (ids in scope) |) is gone; update it or this check [E_STALE_PIN_FACT]"); bad += 1
else:
    seen = set()
    for m in re.finditer(r"`([a-z_]+)` (\d+)", table.group(0)):
        ns, got = m.group(1), int(m.group(2)); seen.add(ns)
        line = text.count("\n", 0, table.start() + m.start()) + 1
        if per_ns.get(ns, 0) != got:
            print(f"{guide}:{line}: the §1 table says `{ns}` {got}, the overlay has {per_ns.get(ns, 0)} ids in scope [E_STALE_PIN_FACT]"); bad += 1
    for ns in sorted(set(per_ns) - seen):
        print(f"{guide}: the §1 table has no row for `{ns}` ({per_ns[ns]} ids in scope) [E_STALE_PIN_FACT]"); bad += 1
sys.exit(1 if bad else 0)
PY
if [ -s "$TMP/facts.err" ]; then cat "$TMP/facts.err" >&2; bad "the pin facts check crashed (traceback above) [E_PREREQ]"; fi
if [ -s "$TMP/facts" ]; then
  while IFS= read -r l; do bad "$l"; done < "$TMP/facts"
  note "fix: update the sentence to the pin's numbers (guide §13.4 step 7)"
else
  note "pin facts: ok"
fi
# ---- 9. error codes: every code used by a script has an anchor; the TypeScript mirror agrees ------
F0=$FAILS
error_codes | sort > "$TMP/codes"
for code in $(cat "$TMP/codes"); do
  anchor=$(error_lookup "$code" anchor)
  grep -q "^#### $code\$" "$GUIDE" || bad "error code $code has no anchor in docs/solidcraft-porting-guide.md (#$anchor) [E_CODE_UNANCHORED]"
done
grep -rhoE '(^|[^A-Za-z0-9_])E_[A-Z][A-Z_]*' "$ROOT/scripts" --include='*.sh' --include='*.py' --include='*.ts' --exclude-dir=tests | sed 's/^[^E]//' | sort -u > "$TMP/used"
for code in $(comm -23 "$TMP/used" "$TMP/codes"); do
  case "$code" in E_INTERNAL|E_) continue ;; esac
  bad "error code $code is used by a script but not defined in scripts/lib/errors.sh [E_CODE_UNANCHORED]"
done
if [ -f "$ROOT/scripts/count-tool-tokens.ts" ]; then
  sed -n '/ERROR_CODES = \[/,/\] as const/p' "$ROOT/scripts/count-tool-tokens.ts" | grep -oE 'E_[A-Z_]+' | sort -u > "$TMP/mirror"
  if ! diff -q "$TMP/mirror" "$TMP/codes" >/dev/null; then bad "error code set in scripts/count-tool-tokens.ts differs from scripts/lib/errors.sh: $(comm -3 "$TMP/mirror" "$TMP/codes" | tr -s '\t\n' ' ') [E_CODE_UNANCHORED]"; fi
fi
[ "$FAILS" -gt "$F0" ] || note "error codes: ok ($(wc -l < "$TMP/codes" | tr -d ' '))"

if [ "$FAILS" -gt 0 ]; then
  printf 'see: docs/solidcraft-porting-guide.md#135-error-code-reference\nfix: address the %s finding(s) above; this script changed nothing\n' "$FAILS" >&2
  exit 1
fi
printf 'check-port-docs: all checks passed\n' >&2

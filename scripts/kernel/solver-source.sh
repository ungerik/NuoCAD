#!/usr/bin/env bash
# Puts upstream solidcraft's source where cargo builds the sketch solver from: kernel/build/solidcraft, at the commit
# kernel/sketch/Cargo.toml names, with the fixes of kernel/sketch/patches applied. Nothing of it is committed. It fetches
# that one commit, and of it the folders the solver needs (about 200 MB), when it is not there yet. It also has the solver
# take the crate solidcraft-kernel from kernel/sketch-curves, which stands in front of solidcraft's own.
# scripts/kernel/lane-sketch.sh runs it first; run it by hand before a cargo command in kernel/wasm-sketch.
# Exit 0 ok · 1 a patch does not apply, or the source was changed by hand · 2 usage · 3 environment.
#
#   scripts/kernel/solver-source.sh
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
# shellcheck source=scripts/lib/errors.sh
. "$ROOT/scripts/lib/errors.sh"

case "${1:-}" in
  "") ;;
  -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) usage_fail "usage: scripts/kernel/solver-source.sh" "unknown argument: $1" ;;
esac
need_tool git "brew install git (≥ 2.40)"

MANIFEST=$ROOT/kernel/sketch/Cargo.toml
PATCHES=$ROOT/kernel/sketch/patches
SOURCE=$ROOT/kernel/build/solidcraft
URL=$(sed -n 's/^solidcraft-sketch = .*git = "\([^"]*\)".*/\1/p' "$MANIFEST")
REV=$(sed -n 's/^solidcraft-sketch = .*rev = "\([0-9a-f]\{40\}\)".*/\1/p' "$MANIFEST")
[ -n "$URL" ] && [ -n "$REV" ] || { echo "kernel/sketch/Cargo.toml does not name solidcraft-sketch by git and a full rev" >&2; exit 1; }

# The crates, and what their build scripts read: crates/kernel-solidcore/package-inputs.txt, and that xtask is there.
FOLDERS="crates solidcore xtask tests/step-conformance tests/step-regressions"

# No setting of the user's, and none of a hook's repository, changes what is checked out. The repository is named: git
# looks for one it is not told of in the folders above, and would find NuoCAD's.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
upstream() { GIT_CONFIG_GLOBAL=/dev/null GIT_LFS_SKIP_SMUDGE=1 git -C "$SOURCE" --git-dir="$SOURCE/.git" --work-tree="$SOURCE" -c advice.detachedHead=false -c core.autocrlf=false "$@"; }

[ -n "$(ls -A "$SOURCE" 2>/dev/null)" ] || GIT_CONFIG_GLOBAL=/dev/null git init -q --template= "$SOURCE"
upstream rev-parse --git-dir >/dev/null 2>&1 || { echo "kernel/build/solidcraft is not a whole git repository: delete the folder" >&2; exit 1; }

# What was made last. MADE is there when the source is complete: which solver it is (kernel/sketch/build.rs reads that line),
# its folders, the patches and the tree. TREE is the source as this script left it, also where a patch did not apply: what differs
# from it was changed by hand, and stays.
MADE=$SOURCE/.git/nuocad-made
TREE=$SOURCE/.git/nuocad-tree
left() { upstream write-tree --missing-ok > "$TREE"; }
by_hand() {
  ! upstream diff --quiet || [ "$(upstream write-tree --missing-ok)" != "$(cat "$TREE")" ] || [ -n "$(upstream ls-files --others --exclude-standard)" ]
}
# Where solidcraft's workspace says to find the crate, from its root: ours instead of its own.
CURVES='solidcraft-kernel = { path = "../../sketch-curves"'
NAMES=
HASHES=
for p in "$PATCHES"/*.patch; do
  [ -f "$p" ] || continue
  name=${p##*/}
  NAMES="$NAMES${NAMES:+, }${name%.patch}"
  HASHES="$HASHES$name $(git hash-object --no-filters "$p")
"
done
WANTED="$REV${NAMES:+ with $NAMES}
$FOLDERS
$HASHES$CURVES"
if [ -f "$TREE" ]; then
  if by_hand; then
    echo "kernel/build/solidcraft was changed by hand, or a run was stopped while it wrote the files: make a patch of the change in kernel/sketch/patches (kernel/README.md), or delete the folder" >&2
    exit 1
  fi
  [ ! -f "$MADE" ] || [ "$(cat "$MADE")" != "$(echo "$WANTED"; cat "$TREE")" ] || exit 0
fi
rm -f "$MADE"

upstream config remote.origin.url "$URL"
# Without the variable git itself would fetch a commit that is missing, with all that came before it.
if ! GIT_NO_LAZY_FETCH=1 upstream cat-file -e "$REV^{commit}" 2>/dev/null; then
  echo "fetching solidcraft at $REV" >&2
  upstream fetch -q --depth 1 --filter=blob:none origin "$REV" || { echo "solidcraft cannot be fetched from $URL at $REV" >&2; exit 3; }
fi
# TREE stays what it was until the checkout is done: git fetches the files' contents before it writes any, so where that
# fails, what is changed by hand until the next run is still found.
[ -f "$TREE" ] || left
# shellcheck disable=SC2086 # one argument each
upstream sparse-checkout set --cone $FOLDERS || { echo "solidcraft cannot be checked out at $REV" >&2; exit 3; }
upstream checkout -q --force --detach "$REV" || { echo "solidcraft cannot be checked out at $REV" >&2; exit 3; }
left

for p in "$PATCHES"/*.patch; do
  [ -f "$p" ] || continue
  name=kernel/sketch/patches/${p##*/}
  if ! upstream apply --index --whitespace=nowarn "$p"; then
    if upstream apply --reverse --check "$p" 2>/dev/null; then
      echo "$name is in solidcraft at $REV already: delete it" >&2
    else
      echo "$name does not apply to solidcraft at $REV: if the issue it names is fixed there, delete it; else make it again (kernel/README.md)" >&2
    fi
    exit 1
  fi
  left
done
sed 's|^solidcraft-kernel = { path = "crates/kernel"|'"$CURVES"'|' "$SOURCE/Cargo.toml" > "$SOURCE/.git/nuocad-manifest"
cat "$SOURCE/.git/nuocad-manifest" > "$SOURCE/Cargo.toml"
grep -qF "$CURVES" "$SOURCE/Cargo.toml" || { echo "solidcraft's Cargo.toml at $REV names solidcraft-kernel in another way: change scripts/kernel/solver-source.sh" >&2; exit 1; }
upstream add Cargo.toml
left
{ echo "$WANTED"; cat "$TREE"; } > "$MADE"

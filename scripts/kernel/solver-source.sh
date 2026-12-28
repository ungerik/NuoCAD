#!/usr/bin/env bash
# Puts upstream solidcraft's source where cargo builds the sketch solver from: kernel/build/solidcraft, at the commit
# kernel/sketch/Cargo.toml names, with the fixes of kernel/sketch/patches applied. Nothing of it is committed. It fetches
# that one commit, and of it the folders the solver needs (about 200 MB), when it is not there yet.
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
  -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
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

# No setting of the user's, and none of a hook's repository, changes what is checked out.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
upstream() { GIT_CONFIG_GLOBAL=/dev/null GIT_LFS_SKIP_SMUDGE=1 git -C "$SOURCE" -c advice.detachedHead=false -c core.autocrlf=false "$@"; }

[ -d "$SOURCE/.git" ] || { mkdir -p "$SOURCE" && upstream init -q; }

# What was made last: the commit, its folders and the patches. The index holds the source as it was made, so what differs from it was
# changed by hand.
DONE=$SOURCE/.git/nuocad-made
WANTED=$(echo "$REV"; echo "$FOLDERS"; cd "$PATCHES" 2>/dev/null && for p in *.patch; do [ ! -f "$p" ] || echo "$p $(git hash-object --no-filters "$p")"; done)
if [ -f "$DONE" ]; then
  if ! upstream diff --quiet; then
    echo "kernel/build/solidcraft was changed by hand: make a patch of it in kernel/sketch/patches (kernel/README.md), or delete the folder" >&2
    exit 1
  fi
  [ "$(cat "$DONE")" != "$WANTED" ] || exit 0
  rm "$DONE"
fi

upstream config remote.origin.url "$URL"
if ! upstream cat-file -e "$REV^{commit}" 2>/dev/null; then
  echo "fetching solidcraft at $REV" >&2
  upstream fetch -q --depth 1 --filter=blob:none origin "$REV" || { echo "solidcraft cannot be fetched from $URL at $REV" >&2; exit 3; }
fi
# shellcheck disable=SC2086 # one argument each
upstream sparse-checkout set --cone $FOLDERS
upstream checkout -q --force --detach "$REV" || { echo "solidcraft cannot be checked out at $REV" >&2; exit 3; }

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
done
echo "$WANTED" > "$DONE"

#!/usr/bin/env bash
# Gets the sketch solver's WebAssembly file that this checkout's sources make, with its licences, into kernel/build/sketch,
# where the app, the tests and the package's build take it from. Does nothing when it is there. Else it downloads the file
# from the GitHub release sketch-solver-<name> of ungerik/NuoCAD, whose name is a hash of those sources; where there is none,
# as for sources that changed since the last one, it builds the file (sketch-build.sh), which needs cargo.
#
#   scripts/kernel/sketch-file.sh            gets the file (network, unless it is there)
#   scripts/kernel/sketch-file.sh --check    only says whether it is there
#   scripts/kernel/sketch-file.sh --id       prints the name: 16 hex digits
#   scripts/kernel/sketch-file.sh --files    the files that go into the name, one a line, from the repository's root
#   scripts/kernel/sketch-file.sh --pack     packs what is there into the files of a release, in kernel/build/sketch-release
#   NUOCAD_SKETCH_PUBLISH=<name> scripts/kernel/sketch-file.sh --publish
#                                            the same, then makes the release: from a commit on main only, and by hand
#
# NUOCAD_SKETCH_RELEASES names another place than GitHub, the folder sketch-solver-<name> in it (file:// for a test).
# The archive is checked against the release's SHA256SUMS: that finds a broken download. That a release holds what its name
# says rests on who may write to the repository, as for every release asset.
#
# Exit 0 it is there · 1 it is not, or does not check · 2 usage · 3 environment.
set -eu
export LC_ALL=C
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
# shellcheck source=scripts/lib/errors.sh
. "$ROOT/scripts/lib/errors.sh"
USAGE="usage: scripts/kernel/sketch-file.sh [--check | --id | --files | --pack | --publish]"
[ $# -le 1 ] || usage_fail "$USAGE"
cd "$ROOT"
FOLDER=kernel/build/sketch RELEASE=kernel/build/sketch-release
sums() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
no() { echo "$1" >&2; exit 1; }

# Everything the file is built from. solidcraft's source is named by its commit in kernel/sketch/Cargo.toml.
files() {
  find kernel/Cargo.toml kernel/api/Cargo.toml kernel/api/src kernel/rust-toolchain.toml kernel/sketch kernel/sketch-curves kernel/wasm-sketch \
    scripts/kernel/sketch-build.sh scripts/kernel/solver-source.sh scripts/kernel/sketch/licences.mjs \
    -name target -prune -o -type f ! -name .DS_Store -print | sort
}
id() { files | while read -r f; do sums "$f"; done | sums | cut -c1-16; }
is_there() { [ -s $FOLDER/nuocad-sketch.wasm ] && [ -s $FOLDER/LICENCES.txt ] && [ "$(cat $FOLDER/nuocad-sketch.id 2>/dev/null)" = "$ID" ]; }

case "${1:-}" in
  ""|--check|--pack|--publish) ID=$(id) ;;
  --id) id; exit 0 ;;
  --files) files; exit 0 ;;
  -h|--help) sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) usage_fail "$USAGE" ;;
esac

if [ $# -eq 0 ]; then
  ! is_there || exit 0
  need_tool curl "brew install curl"
  FROM=${NUOCAD_SKETCH_RELEASES:-https://github.com/ungerik/NuoCAD/releases/download}/sketch-solver-$ID
  NAME=nuocad-sketch-$ID.tar.gz
  mkdir -p kernel/build
  STAGE=$(mktemp -d "$ROOT/kernel/build/fetch.XXXXXX")
  trap 'rm -rf "$STAGE"' EXIT
  get() { curl -fsSL --retry 3 "$FROM/$1" -o "$STAGE/$1" 2>"$STAGE/curl.err"; }
  if ! get SHA256SUMS; then
    echo "no built sketch solver of this checkout's sources ($ID) at $FROM ($(tail -1 "$STAGE/curl.err"))" >&2
    command -v cargo >/dev/null 2>&1 ||
      no "building it takes Rust: install it from https://rustup.rs and run scripts/kernel/sketch-file.sh again. NuoCAD does not start without this file"
    echo "building it, which takes a few minutes" >&2
    "$HERE/sketch-build.sh"
    exit 0
  fi
  get "$NAME" || no "$FROM/$NAME can't be read: $(tail -1 "$STAGE/curl.err")"
  want=$(awk -v n="$NAME" '$2 == n { print $1 }' "$STAGE/SHA256SUMS") have=$(sums "$STAGE/$NAME" | cut -d' ' -f1)
  [ -n "$want" ] && [ "$want" = "$have" ] || no "SHA-256 mismatch for $NAME: expected ${want:-none in SHA256SUMS}, got $have"
  mkdir "$STAGE/file"
  tar -xzf "$STAGE/$NAME" -C "$STAGE/file" nuocad-sketch.wasm nuocad-sketch.id LICENCES.txt
  [ "$(cat "$STAGE/file/nuocad-sketch.id")" = "$ID" ] || no "$FROM holds another file than its name says"
  # The name last: a run that stops leaves no file under a name that is not its own.
  mkdir -p $FOLDER
  rm -f $FOLDER/nuocad-sketch.id
  mv "$STAGE/file/nuocad-sketch.wasm" "$STAGE/file/LICENCES.txt" $FOLDER/
  mv "$STAGE/file/nuocad-sketch.id" $FOLDER/
  echo "sketch solver $ID in $FOLDER" >&2
  exit 0
fi

is_there || no "$FOLDER $([ ! -s $FOLDER/nuocad-sketch.id ] || echo "has sketch solver $(cat $FOLDER/nuocad-sketch.id), and ")does not have the sketch solver of this checkout's sources, $ID: run scripts/kernel/sketch-file.sh"
[ "$1" != --check ] || exit 0

if [ "$1" = --publish ]; then
  [ "${NUOCAD_SKETCH_PUBLISH:-}" = "$ID" ] || no "--publish makes a public release: name the file that it is for with NUOCAD_SKETCH_PUBLISH=$ID"
  need_tool gh "brew install gh"
  [ -z "$(git status --porcelain)" ] || no "the checkout has changes that are not committed"
  COMMIT=$(git rev-parse HEAD)
  git merge-base --is-ancestor "$COMMIT" origin/main 2>/dev/null || no "$COMMIT is not on origin/main: the file is published from main only"
fi
# The file's own word for its name, and the list's.
grep -aq "$ID" $FOLDER/nuocad-sketch.wasm || no "nuocad-sketch.wasm does not say that it is $ID: build it again with scripts/kernel/sketch-build.sh"
for says in "sketch solver $ID" "solidcraft-sketch" "Apache License" "MIT License"; do
  grep -q "$says" $FOLDER/LICENCES.txt || no "$FOLDER/LICENCES.txt does not say \"$says\""
done
mkdir -p $RELEASE
# macOS's tar would add its own files.
COPYFILE_DISABLE=1 tar -czf "$RELEASE/nuocad-sketch-$ID.tar.gz" -C $FOLDER nuocad-sketch.id nuocad-sketch.wasm LICENCES.txt
(cd $RELEASE && sums "nuocad-sketch-$ID.tar.gz" > SHA256SUMS)
set -- "$1" "$RELEASE/nuocad-sketch-$ID.tar.gz" "$RELEASE/SHA256SUMS"
echo "release sketch-solver-$ID:" >&2
ls -l "$2" "$3" | awk '{ print "  " $5, $NF }' >&2
[ "$1" = --publish ] || { echo "nothing was uploaded" >&2; exit 0; }

if gh release view "sketch-solver-$ID" --repo ungerik/NuoCAD >/dev/null 2>&1; then
  echo "sketch-solver-$ID is published already: the same name is the same sources" >&2
  exit 0
fi
# Never the latest release: the install link points at that one.
gh release create "sketch-solver-$ID" "$2" "$3" --repo ungerik/NuoCAD --target "$COMMIT" --latest=false --title "Sketch solver $ID" --notes-file - <<NOTES
The WebAssembly file of NuoCAD's sketch solver, built from commit $COMMIT. NuoCAD's build fetches it; it is no version of NuoCAD.

It is solidcraft's Rust sketch solver behind NuoCAD's own requests. \`LICENCES.txt\` in the archive lists everything in it with its
licence and notices.
NOTES

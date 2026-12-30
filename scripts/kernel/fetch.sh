#!/usr/bin/env bash
# Gets the kernel module that this checkout's sources make, into kernel/build/module, without cargo or Docker: from the
# GitHub release kernel-<name> of ungerik/NuoCAD, whose name is a hash of those sources (module-id.sh). Does nothing when
# the folder has that module already, built or fetched. Sources that no release was made of are built by dev.sh.
#
#   scripts/kernel/fetch.sh                     gets the module (network, unless it is there)
#   scripts/kernel/fetch.sh --check [<folder>]  only says whether the folder has this checkout's module, or a checked
#                                               build of the same sources (default: kernel/build/module)
#   scripts/kernel/fetch.sh --symbols           gets its symbols file and source map too (symbols.ts reads them)
#   scripts/kernel/fetch.sh --source <folder>   gets into <folder> the archive that building it again takes, which goes
#                                               where the module goes (LGPL 2.1, section 6; docs/kernel-api.md)
#
# NUOCAD_KERNEL_RELEASES names another place than GitHub, the folder kernel-<name> in it (file:// for a test).
# The archive is checked against the release's SHA256SUMS: that finds a broken download. That a release holds what its name
# says rests on who may write to the repository, as for every release asset.
#
# Exit 0 it is there · 1 it is not, or does not check · 2 usage · 3 environment.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
# shellcheck source=../lib/errors.sh
. "$HERE/../lib/errors.sh"
USAGE="usage: scripts/kernel/fetch.sh [--symbols] | --check [<folder>] | --source <folder>"
SYMBOLS=0 CHECK=0 SOURCE= FOLDER=$ROOT/kernel/build/module
case "${1:-}" in
  "") [ $# -eq 0 ] || usage_fail "$USAGE" ;;
  --symbols) [ $# -eq 1 ] || usage_fail "$USAGE"; SYMBOLS=1 ;;
  --check) [ $# -le 2 ] || usage_fail "$USAGE"; CHECK=1; FOLDER=${2:-$FOLDER} ;;
  --source) [ $# -eq 2 ] && [ -n "$2" ] || usage_fail "$USAGE"; SOURCE=$2 ;;
  -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) usage_fail "$USAGE" ;;
esac

ID=$("$HERE/module-id.sh")
is_there() { HAS=$(cat "$FOLDER/nuocad-kernel.id" 2>/dev/null || true); [ -f "$FOLDER/nuocad-kernel.wasm" ] && [ -f "$FOLDER/nuocad-kernel.js" ] && case "$HAS" in "$ID") true ;; "$ID"-*) [ $CHECK = 1 ] ;; *) false ;; esac; }
if [ $CHECK = 1 ]; then
  is_there && exit 0
  echo "$FOLDER has ${HAS:+module $HAS, and }not the kernel module of this checkout's sources, $ID: get it with scripts/kernel/fetch.sh, or build it with scripts/kernel/dev.sh" >&2
  exit 1
fi
is_enough() { is_there && { [ $SYMBOLS = 0 ] || [ -f "$FOLDER/nuocad-kernel.js.symbols" ]; }; }
if [ -z "$SOURCE" ] && is_enough; then exit 0; fi

need_tool curl "brew install curl"
FROM=${NUOCAD_KERNEL_RELEASES:-https://github.com/ungerik/NuoCAD/releases/download}/kernel-$ID
mkdir -p "$ROOT/kernel/build"
STAGE=$(mktemp -d "$ROOT/kernel/build/fetch.XXXXXX")
# A run that stops between the two moves at the end puts the old folder back.
trap '[ -e "$FOLDER" ] || [ ! -d "$STAGE/old" ] || mv "$STAGE/old" "$FOLDER"; rm -rf "$STAGE"' EXIT
get() { curl -fsSL --retry 3 "$FROM/$1" -o "$STAGE/$1" 2>"$STAGE/curl.err"; }
if ! get SHA256SUMS; then
  echo "no kernel module of this checkout's sources ($ID) at $FROM ($(tail -1 "$STAGE/curl.err")): build it with scripts/kernel/dev.sh" >&2
  exit 1
fi
mkdir "$STAGE/module"
NAMES="nuocad-kernel-$ID.tar.gz"
[ $SYMBOLS = 0 ] || NAMES="$NAMES nuocad-kernel-$ID-symbols.tar.gz"
[ -z "$SOURCE" ] || NAMES="nuocad-kernel-$ID-source.tar.gz"
for name in $NAMES; do
  get "$name" || { echo "$FROM/$name can't be read: $(tail -1 "$STAGE/curl.err")" >&2; exit 1; }
  want=$(awk -v n="$name" '$2 == n { print $1 }' "$STAGE/SHA256SUMS")
  have=$(if command -v sha256sum >/dev/null 2>&1; then sha256sum "$STAGE/$name"; else shasum -a 256 "$STAGE/$name"; fi | cut -d' ' -f1)
  [ -n "$want" ] && [ "$want" = "$have" ] || { echo "SHA-256 mismatch for $name: expected ${want:-none in SHA256SUMS}, got $have" >&2; exit 1; }
  [ -n "$SOURCE" ] || tar -xzf "$STAGE/$name" -C "$STAGE/module"
done
if [ -n "$SOURCE" ]; then
  mkdir -p "$SOURCE"
  mv "$STAGE/$NAMES" "$SOURCE/"
  exit 0
fi
[ "$(cat "$STAGE/module/nuocad-kernel.id" 2>/dev/null)" = "$ID" ] || { echo "$FROM holds another module than its name says" >&2; exit 1; }
# Another run may have put it there meanwhile, and with the symbols.
if is_enough; then exit 0; fi
[ ! -d "$FOLDER" ] || mv "$FOLDER" "$STAGE/old"
mv "$STAGE/module" "$FOLDER"
# Where it did so only now, `mv` has put this one inside it: a third run may be tidying the same up.
if [ -d "$FOLDER/module" ]; then
  mv "$FOLDER/module/"* "$FOLDER/" 2>/dev/null || true
  rm -rf "$FOLDER/module"
fi
echo "kernel module $ID in $FOLDER" >&2

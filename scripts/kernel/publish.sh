#!/usr/bin/env bash
# Puts the kernel module of this checkout, built by scripts/kernel/dev.sh, into the files of its GitHub release
# kernel-<name> and checks them. No workflow publishes with it (scripts/kernel/lane-occt.sh runs it without --publish
# to pack and check); it uploads nothing unless asked twice. After every merge that changes the module it is
# run with --publish, without asking the owner first (docs/kernel-api.md, "Publishing a module").
#
#   scripts/kernel/publish.sh             packs into kernel/build/release, checks, and says what a release would hold
#   NUOCAD_KERNEL_PUBLISH=<name> scripts/kernel/publish.sh --publish
#                                         the same, then makes the release. <name> is the module's: 16 hex digits
#
# A release holds, all under the module's name:
#   nuocad-kernel-<name>.tar.gz           the module, its start function, and LICENCES.txt: the list of what is in it
#   nuocad-kernel-<name>-symbols.tar.gz   the symbols file and source map that make a crash's stack readable (symbols.ts)
#   nuocad-kernel-<name>-source.tar.gz    what building it again with a changed OCCT takes (source-archive.sh)
#   SHA256SUMS                            what fetch.sh checks a download against
#
# Exit 0 ok, or the release is there already · 1 a check failed · 2 usage · 3 environment.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
# shellcheck source=../lib/errors.sh
. "$HERE/../lib/errors.sh"
USAGE="usage: scripts/kernel/publish.sh [--publish]"
PUBLISH=0
case "${1:-}" in
  "") [ $# -eq 0 ] || usage_fail "$USAGE" ;;
  --publish) [ $# -eq 1 ] || usage_fail "$USAGE"; PUBLISH=1 ;;
  -h|--help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) usage_fail "$USAGE" ;;
esac
cd "$ROOT"
no() { echo "$1" >&2; exit 1; }
sums() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

ID=$("$HERE/module-id.sh")
MODULE=kernel/build/module OUT=kernel/build/release
if [ $PUBLISH = 1 ]; then
  [ "${NUOCAD_KERNEL_PUBLISH:-}" = "$ID" ] || no "--publish makes a public release: name the module that it is for with NUOCAD_KERNEL_PUBLISH=$ID"
  need_tool gh "brew install gh"
  [ -z "${NUOCAD_KERNEL_OCCT_SOURCE:-}" ] || no "NUOCAD_KERNEL_OCCT_SOURCE is set: a published module has the OCCT of licenses/sources.txt"
  [ -z "$(git status --porcelain)" ] || no "the checkout has changes that are not committed"
  COMMIT=$(git rev-parse HEAD)
  git merge-base --is-ancestor "$COMMIT" origin/main 2>/dev/null || no "$COMMIT is not on origin/main: a module is published from main only"
fi

"$HERE/fetch.sh" --check
[ "$(cat $MODULE/nuocad-kernel.id)" = "$ID" ] || no "$MODULE holds a checked build, which is not published"
for file in nuocad-kernel.js nuocad-kernel.wasm nuocad-kernel.js.symbols nuocad-kernel.wasm.map LICENCES.txt; do
  [ -s "$MODULE/$file" ] || no "$MODULE/$file is missing: scripts/kernel/dev.sh makes it"
done
# The module's own word for its name, and the list's.
LC_ALL=C grep -q "$ID" $MODULE/nuocad-kernel.wasm || no "nuocad-kernel.wasm does not say that it is module $ID"
for says in "module $ID" "nuocad-kernel-$ID-source.tar.gz" "GNU LESSER GENERAL PUBLIC LICENSE" "Open CASCADE" "Apache License"; do
  grep -q "$says" $MODULE/LICENCES.txt || no "$MODULE/LICENCES.txt does not say \"$says\""
done

# These texts are no part of the name, so the module can be older than they are.
for text in kernel/NOTICE kernel/LICENSE-MIT kernel/LICENSE-APACHE licenses/LGPL-2.1.txt licenses/OCCT-LGPL-exception.txt; do
  [ ! -f "$text" ] || [ -z "$(awk 'NR == FNR { has[$0] = 1; next } NF && !($0 in has)' $MODULE/LICENCES.txt "$text")" ] ||
    no "$MODULE/LICENCES.txt does not have all of $text: build the module again with scripts/kernel/dev.sh"
done

mkdir -p $OUT
SOURCE=nuocad-kernel-$ID-source
[ -f "$OUT/$SOURCE.tar.gz" ] || "$HERE/source-archive.sh"
read -r _ SHA _ <<LINE
$(grep '^occt ' licenses/sources.txt)
LINE
OCCT=$SOURCE/occt/occt-$(printf %s "$SHA" | cut -c1-16).tar.gz
tar -xzOf "$OUT/$SOURCE.tar.gz" "$OCCT" 2>/dev/null | sums | grep -q "^$SHA " || no "$OUT/$SOURCE.tar.gz does not hold the OCCT of licenses/sources.txt"
tar -tzf "$OUT/$SOURCE.tar.gz" > "$OUT/$SOURCE.list"
for file in BUILDING.md TOOLCHAIN.txt .cargo/config.toml scripts/kernel/container.sh scripts/kernel/dev.sh licenses/LGPL-2.1.txt $("$HERE/module-id.sh" --files); do
  grep -qx "$SOURCE/$file" "$OUT/$SOURCE.list" || no "$OUT/$SOURCE.tar.gz does not hold $file"
done
rm "$OUT/$SOURCE.list"
# The name moves with the module's sources only: an archive of the same name can have older texts and scripts.
HELD=$(mktemp -d); trap 'rm -rf "$HELD"' EXIT
tar -xzf "$OUT/$SOURCE.tar.gz" -C "$HELD" --exclude "$SOURCE/vendor" --exclude "$SOURCE/occt"
(cd "$HELD/$SOURCE" && find . -type f) | sed 's|^\./||' > "$HELD/files"
while read -r file; do
  own=$file; [ "$file" != BUILDING.md ] || own=kernel/BUILDING.md
  [ ! -f "$own" ] || cmp -s "$own" "$HELD/$SOURCE/$file" || no "$OUT/$SOURCE.tar.gz has another $own than this checkout: remove it, and it is made again"
done < "$HELD/files"

# macOS's tar would add its own files.
export COPYFILE_DISABLE=1
tar -czf "$OUT/nuocad-kernel-$ID.tar.gz" -C $MODULE nuocad-kernel.id nuocad-kernel.js nuocad-kernel.wasm LICENCES.txt
tar -czf "$OUT/nuocad-kernel-$ID-symbols.tar.gz" -C $MODULE nuocad-kernel.js.symbols nuocad-kernel.wasm.map
(cd $OUT && sums "nuocad-kernel-$ID.tar.gz" "nuocad-kernel-$ID-symbols.tar.gz" "$SOURCE.tar.gz" > SHA256SUMS)
set -- "$OUT/nuocad-kernel-$ID.tar.gz" "$OUT/nuocad-kernel-$ID-symbols.tar.gz" "$OUT/$SOURCE.tar.gz" "$OUT/SHA256SUMS"
echo "release kernel-$ID:" >&2
ls -l "$@" | awk '{ print "  " $5, $NF }' >&2
if [ $PUBLISH = 0 ]; then
  echo "nothing was uploaded" >&2
  exit 0
fi

if gh release view "kernel-$ID" --repo ungerik/NuoCAD >/dev/null 2>&1; then
  echo "kernel-$ID is published already: the same name is the same module" >&2
  exit 0
fi
# Never the latest release: the install link points at that one.
gh release create "kernel-$ID" "$@" --repo ungerik/NuoCAD --target "$COMMIT" --latest=false --title "Kernel module $ID" --notes-file - <<NOTES
NuoCAD's kernel module, built from commit $COMMIT. NuoCAD fetches it; it is no version of NuoCAD.

It contains Open CASCADE Technology, licensed under the GNU Lesser General Public License 2.1 with Open CASCADE's exception.
\`LICENCES.txt\` in the module's archive lists everything in it with its licence. \`$SOURCE.tar.gz\` holds what building it again
with a changed Open CASCADE Technology takes; its \`BUILDING.md\` says how.
NOTES

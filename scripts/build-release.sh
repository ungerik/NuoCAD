#!/usr/bin/env bash
# Builds the release of nuocad.com for one commit (docs/deploy.md): one gzipped tar holding
#
#   public/      the built app (vite build): index.html, licences.txt and the content-hashed files in assets/
#
# as ungerik/website's README ("Hosting other projects") asks of a static project. CI uploads it with
#   ssh deploy-nuocad@<server> release <sha> < release.tar.gz
#
#   scripts/build-release.sh <40-char commit sha> <out.tar.gz>
#
# Needs bun (with node_modules installed); no network. Exit 0 ok · 1 a build or check failed · 2 usage · 3 environment.
# The source archives of the LGPL libraries the app ships are not in the tar: licences.txt links them at the GitHub
# release scripts/lgpl-sources.sh names, which CI makes before the upload (docs/deploy.md).
#
# The static release is the first: the account server (docs/server.md on its branch) turns it into a service release
# by adding bin/server next to public/ and its checks below, nothing else.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"

USAGE="usage: scripts/build-release.sh <40-char commit sha> <out.tar.gz>"
case "${1:-}" in -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;; esac
[ $# -eq 2 ] || usage_fail "$USAGE"
SHA=$1 OUT=$2
printf '%s' "$SHA" | grep -Eq '^[0-9a-f]{40}$' || usage_fail "$USAGE" "not a full commit sha: $SHA"
need_tool bun "curl -fsSL https://bun.sh/install | bash (≥ 1.3)"
case "$OUT" in /*) ;; *) OUT="$PWD/$OUT" ;; esac

STAGE=$(mktemp -d "${TMPDIR:-/tmp}/nuocad-release.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT

(cd "$ROOT" && bunx vite build --logLevel error --outDir "$STAGE/public" --emptyOutDir)

# The checks the host would otherwise find at upload, or a visitor afterwards: the app and its notices are there, the
# notices linking the source archives' release; the tar holds only directories and plain files (the host refuses a
# link); and every file index.html loads is the build's own, below assets/ (the files cached for a year).
for file in index.html licences.txt; do
  [ -f "$STAGE/public/$file" ] || { echo "public/$file is missing" >&2; exit 1; }
done
tag=$("$HERE/lgpl-sources.sh" tag)
grep -q "/releases/tag/$tag\$" "$STAGE/public/licences.txt" || { echo "public/licences.txt does not link the source archives' release $tag" >&2; exit 1; }
other=$(find "$STAGE/public" ! -type f ! -type d)
[ -z "$other" ] || { echo "public/ holds something other than files and directories:" >&2; echo "$other" >&2; exit 1; }
if grep -Eo '(src|href)="[^"]*"' "$STAGE/public/index.html" | grep -Ev '"(/assets/[^"/]+|\./licences\.txt)"$' >&2; then
  echo "index.html loads a file from outside the build's assets/ (above)" >&2
  exit 1
fi

# COPYFILE_DISABLE: macOS's tar would add ._ files with extended attributes; Linux's ignores it.
COPYFILE_DISABLE=1 tar -C "$STAGE" -czf "$OUT" public
# The host takes at most 100 MB.
size=$(wc -c < "$OUT" | tr -d ' ')
[ "$size" -le 100000000 ] || { echo "$OUT is $size bytes, the host takes at most 100 MB" >&2; exit 1; }
printf 'release %s: %s (%s)\n' "$SHA" "$OUT" "$(du -h "$OUT" | cut -f1)" >&2

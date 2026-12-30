#!/usr/bin/env bash
# Builds the release of nuocad.com for one commit (docs/deploy.md): one gzipped tar holding
#
#   public/                 the built app (vite build): index.html, licences.txt, favicon.ico and the content-hashed
#                           files in assets/, the kernel module's 23 MB also as .wasm.br, which the host sends as it is
#   public/legal-notice/    nuocad.com's legal notice (Impressum) and privacy policy, copied from site/: pages
#   public/privacy/         of this site alone, so only its release holds them
#
# as ungerik/website's README ("Hosting other projects") asks of a static project. CI uploads it with
#   ssh deploy-nuocad@<server> release <sha> < release.tar.gz
#
#   scripts/build-release.sh <40-char commit sha> <out.tar.gz>
#
# Needs bun (with node_modules installed) and the kernel module and the sketch solver's file (scripts/kernel/fetch.sh,
# sketch-file.sh); no network. Exit 0 ok · 1 a build or check failed · 2 usage · 3 environment.
# The source archives of the LGPL libraries the app ships are not in the tar: licences.txt links them at the GitHub
# release scripts/lgpl-sources.sh names, which CI makes before the upload, and at the kernel module's own release, and
# carries nuocad.com's written offer of the same source (vite.config.ts sourceOffer, docs/deploy.md).
#
# The static release is the first: the account server (docs/server.md on its branch) turns it into a service release
# by adding bin/server next to public/ and its checks below, nothing else.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"

USAGE="usage: scripts/build-release.sh <40-char commit sha> <out.tar.gz>"
case "${1:-}" in -h|--help) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;; esac
[ $# -eq 2 ] || usage_fail "$USAGE"
SHA=$1 OUT=$2
printf '%s' "$SHA" | grep -Eq '^[0-9a-f]{40}$' || usage_fail "$USAGE" "not a full commit sha: $SHA"
need_tool bun "curl -fsSL https://bun.sh/install | bash (≥ 1.3)"
case "$OUT" in /*) ;; *) OUT="$PWD/$OUT" ;; esac

# The library versions the source archives are for: a release never ships other builds beside their links.
"$HERE/lgpl-sources.sh" installed

STAGE=$(mktemp -d "${TMPDIR:-/tmp}/nuocad-release.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT

# VITE_LEGAL_LINKS: in this release alone the Help menu links nuocad.com's legal notice and privacy policy, the app
# shows its visitor wording for what is not there yet (main.tsx), and licences.txt carries the offer of source
# (vite.config.ts).
(cd "$ROOT" && VITE_LEGAL_LINKS=nuocad.com bunx vite build --logLevel error --outDir "$STAGE/public" --emptyOutDir)
# The pages those links open; no page or file of site/ (dotfiles aside) replaces a file of the build.
for page in "$ROOT"/site/*; do
  [ ! -e "$STAGE/public/$(basename "$page")" ] || { echo "site/$(basename "$page") would replace public/$(basename "$page") of the build" >&2; exit 1; }
done
cp -R "$ROOT/site/." "$STAGE/public/"

# The checks the host would otherwise find at upload, or a visitor afterwards: the app, its notices, its favicon.ico (the
# legal pages link no icon), the page a sign-in comes back to and its legal pages are there, the notices linking the source archives' release and offering
# their source; the tar holds only directories and plain files (the host refuses a link); and every file index.html
# loads, with either quote or none, is the build's own and there: licences.txt or a file directly below assets/ (the
# files cached for a year), at least one of them a script.
for file in index.html licences.txt favicon.ico oauth-callback.html legal-notice/index.html privacy/index.html; do
  [ -f "$STAGE/public/$file" ] || { echo "public/$file is missing" >&2; exit 1; }
done
tag=$("$HERE/lgpl-sources.sh" tag)
grep -q "/releases/tag/$tag\$" "$STAGE/public/licences.txt" || { echo "public/licences.txt does not link the source archives' release $tag" >&2; exit 1; }
kernel=kernel-$(cat "$ROOT/kernel/build/module/nuocad-kernel.id")
grep -q "/releases/tag/$kernel\$" "$STAGE/public/licences.txt" || { echo "public/licences.txt does not link the kernel module's release $kernel" >&2; exit 1; }
grep -qxF "Written offer of source (LGPL 2.1, section 6(c))" "$STAGE/public/licences.txt" &&
  grep -qF "name the source releases $kernel and $tag." "$STAGE/public/licences.txt" ||
  { echo "public/licences.txt does not carry the written offer of source for $kernel and $tag" >&2; exit 1; }
other=$(find "$STAGE/public" ! -type f ! -type d)
[ -z "$other" ] || { echo "public/ holds something other than files and directories:" >&2; echo "$other" >&2; exit 1; }
refs=$(grep -Eio "(src|href)[[:space:]]*=[[:space:]]*(\"[^\"]*\"|'[^']*'|[^[:space:]>\"']+)" "$STAGE/public/index.html" |
  sed -E "s/^[^=]*=[[:space:]]*//; s/^[\"']//; s/[\"']\$//") || true
printf '%s\n' "$refs" | grep -q '^/assets/[^/]*\.js$' || { echo "index.html loads no script from the build's assets/" >&2; exit 1; }
while IFS= read -r ref; do
  case "$ref" in
    ./licences.txt) file=licences.txt ;;
    /assets/*/*) file= ;;
    /assets/?*) file=${ref#/} ;;
    *) file= ;;
  esac
  [ -n "$file" ] || { echo "index.html loads a file from outside the build's assets/: $ref" >&2; exit 1; }
  [ -f "$STAGE/public/$file" ] || { echo "index.html loads $ref, which the build does not hold" >&2; exit 1; }
done <<EOF
$refs
EOF

# The kernel module is most of what a first visit loads. Its Brotli copy is made here, at the highest level, because a server
# compressing it for each visitor has time for a low one only (5 MB instead of 7). Half a minute, the first time.
module=$(find "$STAGE/public/assets" -name 'nuocad-kernel-*.wasm')
[ -f "$module" ] || { echo "public/assets/ does not hold one nuocad-kernel-*.wasm (the kernel module)" >&2; exit 1; }
bun "$HERE/lib/brotli.ts" "$module"

# COPYFILE_DISABLE: macOS's tar would add ._ files with extended attributes; Linux's ignores it.
COPYFILE_DISABLE=1 tar -C "$STAGE" -czf "$OUT" public
# The host takes at most 100 MB.
size=$(wc -c < "$OUT" | tr -d ' ')
[ "$size" -le 100000000 ] || { echo "$OUT is $size bytes, the host takes at most 100 MB" >&2; exit 1; }
printf 'release %s: %s (%s)\n' "$SHA" "$OUT" "$(du -h "$OUT" | cut -f1)" >&2

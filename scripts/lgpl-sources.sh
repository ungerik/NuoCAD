#!/usr/bin/env bash
# The source archives of the LGPL libraries the browser app ships (licenses/sources.txt, NOTICE), as nuocad.com
# offers them, but the kernel module's own, which is at its release (scripts/kernel/publish.sh): the assets of one GitHub release of ungerik/NuoCAD per version of licenses/sources.txt, whose tag
# carries that file's hash, so it changes only when a library does. The app's licences.txt links to the release
# (vite.config.ts); .github/workflows/deploy.yml makes it before a release of nuocad.com goes up (docs/deploy.md).
#
#   scripts/lgpl-sources.sh tag            prints the release's tag: lgpl-sources-<first 12 hex of sha256(sources.txt)>
#   scripts/lgpl-sources.sh fetch <dir>    fetches and checks the archives into <dir> (network), with sources.txt
#   scripts/lgpl-sources.sh verify <dir>   checks the archives in <dir> against the sources.txt beside them
#   scripts/lgpl-sources.sh installed      checks that node_modules holds the library versions sources.txt is for
#
# Exit 0 ok · 1 a check failed · 2 usage · 3 environment.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"

USAGE="usage: scripts/lgpl-sources.sh tag | fetch <dir> | verify <dir> | installed"

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'; else shasum -a 256 "$1" | awk '{print $1}'; fi
}

# Every archive sources.txt names, in <dir>, with its pinned hash and nothing else beside them.
verify() {
  local dir=$1 count=0 name sha _ actual
  [ -f "$dir/sources.txt" ] || { echo "$dir/sources.txt is missing" >&2; return 1; }
  while read -r name sha _ || [ -n "${name:-}" ]; do
    [ -z "${name:-}" ] && continue
    [ -f "$dir/$name.tar.gz" ] || { echo "$dir/$name.tar.gz is missing" >&2; return 1; }
    actual=$(sha256_file "$dir/$name.tar.gz")
    [ "$actual" = "$sha" ] || { echo "SHA-256 mismatch for $name: expected $sha, got $actual" >&2; return 1; }
    count=$((count + 1))
  done < "$dir/sources.txt"
  [ "$count" -gt 0 ] || { echo "$dir/sources.txt names no archive" >&2; return 1; }
  [ "$(find "$dir" -type f | wc -l | tr -d ' ')" -eq $((count + 1)) ] || { echo "$dir holds files sources.txt does not name" >&2; return 1; }
}

# The npm package whose build the app ships, at the version licenses/sources.txt and NOTICE are for. A change of it
# requires checking its gitHead and transitive build inputs, then updating both files and this list.
installed() {
  (cd "$ROOT" && bun -e '
    for (const [name, version] of [["replicad-opencascadejs", "1.2.1"]]) {
      const actual = (await Bun.file(`node_modules/${name}/package.json`).json()).version;
      if (actual !== version) {
        console.error(`node_modules holds ${name} ${actual}: update NOTICE, licenses/sources.txt and scripts/lgpl-sources.sh for it`);
        process.exit(1);
      }
    }
  ')
}

case "${1:-}" in
  installed)
    [ $# -eq 1 ] || usage_fail "$USAGE"
    need_tool bun "curl -fsSL https://bun.sh/install | bash (≥ 1.3)"
    installed
    ;;
  tag)
    [ $# -eq 1 ] || usage_fail "$USAGE"
    printf 'lgpl-sources-%s\n' "$(sha256_file "$ROOT/licenses/sources.txt" | cut -c1-12)"
    ;;
  fetch)
    [ $# -eq 2 ] || usage_fail "$USAGE"
    need_tool curl "brew install curl"
    mkdir -p "$2"
    stage=$(mktemp -d "${TMPDIR:-/tmp}/nuocad-sources.XXXXXX")
    trap 'rm -rf "$stage"' EXIT
    "$HERE/app-sources.sh" "$stage"
    mv "$stage"/sources/*.tar.gz "$2/"
    cp "$ROOT/licenses/sources.txt" "$2/sources.txt"
    verify "$2"
    ;;
  verify)
    [ $# -eq 2 ] || usage_fail "$USAGE"
    verify "$2"
    ;;
  -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//' ;;
  *) usage_fail "$USAGE" ;;
esac

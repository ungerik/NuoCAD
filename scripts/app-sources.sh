#!/usr/bin/env bash
# Run after vite build: fetches the source archives of licenses/sources.txt into <app dir>/sources (default dist/app,
# where `bun run build:distribution` builds; scripts/build-release.sh passes its own). Keep the offline test build
# independent of source downloads.
#
#   scripts/app-sources.sh [<app dir>]
set -euo pipefail
app=${1:-dist/app}
case "$app" in /*) ;; *) app="$PWD/$app" ;; esac
cd "$(dirname "$0")/.."
# Changes to either npm package require checking its gitHead and transitive build inputs.
bun -e '
  for (const [name, version] of [["@salusoft89/planegcs", "1.3.0"], ["replicad-opencascadejs", "1.2.1"]]) {
    const actual = (await Bun.file(`node_modules/${name}/package.json`).json()).version;
    if (actual !== version) throw new Error(`Update NOTICE and licenses/sources.txt for ${name} ${actual}`);
  }
'
sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}
out="$app/sources"
mkdir -p "$out"
cleanup() { rm -f "$out"/*.tar.gz.part; }
trap cleanup EXIT
count=0
while read -r name expected_sha url extra || [ -n "${name:-}" ]; do
  [ -z "${name:-}" ] && continue
  if [ -z "${expected_sha:-}" ] || [ -z "${url:-}" ] || [ -n "${extra:-}" ]; then
    echo "Malformed line in licenses/sources.txt: $name" >&2
    exit 1
  fi
  part="$out/$name.tar.gz.part"
  echo "Fetching $name source" >&2
  curl -fsSL --retry 3 "$url" -o "$part"
  actual_sha=$(sha256_file "$part")
  if [ "$actual_sha" != "$expected_sha" ]; then
    echo "SHA-256 mismatch for $name: expected $expected_sha, got $actual_sha" >&2
    exit 1
  fi
  tar -tzf "$part" >/dev/null
  mv "$part" "$out/$name.tar.gz"
  count=$((count + 1))
done < licenses/sources.txt
if [ "$count" -eq 0 ]; then
  echo "licenses/sources.txt is empty" >&2
  exit 1
fi

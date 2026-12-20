#!/usr/bin/env bash
# Run after vite build. Keep the offline test build independent of source downloads.
set -euo pipefail
cd "$(dirname "$0")/.."
# Changes to either npm package require checking its gitHead and transitive build inputs.
bun -e '
  for (const [name, version] of [["@salusoft89/planegcs", "1.3.0"], ["replicad-opencascadejs", "1.2.1"]]) {
    const actual = (await Bun.file(`node_modules/${name}/package.json`).json()).version;
    if (actual !== version) throw new Error(`Update NOTICE and licenses/sources.txt for ${name} ${actual}`);
  }
'
out=dist/app/sources
mkdir -p "$out"
while read -r name url; do
  echo "Fetching $name source" >&2
  curl -fsSL --retry 3 "$url" -o "$out/$name.tar.gz.part"
  tar -tzf "$out/$name.tar.gz.part" >/dev/null
  mv "$out/$name.tar.gz.part" "$out/$name.tar.gz"
done < licenses/sources.txt

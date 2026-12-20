#!/usr/bin/env bash
# Writes the NuoCAD plugin's runtime manifest and lockfile (docs/plans/2026-12-20-agent-plugin.md, step G6):
# plugins/nuocad/package.json names what the launcher installs, plugins/nuocad/package-lock.json pins every package
# of it with an sha512 integrity. The launcher installs from them with `npm ci` the first time it runs.
#
#   scripts/plugin-runtime-lock.sh [<version>]
#
# <version> is a released NuoCAD version (default: package.json's). Its release tarball must exist: npm downloads it
# to compute the integrity. The MCP SDK, replicad, replicad-opencascadejs and planegcs are pinned to the versions this
# checkout has installed, so the plugin runs what the tests ran. Network. Exit 0 ok · 1 npm failed · 2 usage · 3 env.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
die() { printf 'plugin-runtime-lock: %s\n' "$2" >&2; exit "$1"; }

[ $# -le 1 ] || die 2 "usage: scripts/plugin-runtime-lock.sh [<version>]"
command -v jq >/dev/null || die 3 "missing prerequisite: jq (brew install jq)"
command -v npm >/dev/null || die 3 "missing prerequisite: npm (install Node.js ≥ 20)"
[ -d "$ROOT/node_modules" ] || die 3 "missing prerequisite: node_modules (run: bun install --frozen-lockfile)"

VERSION=${1:-$(jq -r .version "$ROOT/package.json")}
installed() { jq -r .version "$ROOT/node_modules/$1/package.json"; }

PLUGIN="$ROOT/plugins/nuocad"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

jq -n \
  --arg version "$VERSION" \
  --arg tarball "https://github.com/ungerik/NuoCAD/releases/download/v$VERSION/nuocad-$VERSION.tgz" \
  --arg sdk "$(installed @modelcontextprotocol/sdk)" \
  --arg planegcs "$(installed @salusoft89/planegcs)" \
  --arg replicad "$(installed replicad)" \
  --arg occt "$(installed replicad-opencascadejs)" \
  '{
    name: "nuocad-plugin-runtime",
    version: $version,
    private: true,
    description: "What the NuoCAD plugin runs: the launcher in bin/ installs these packages from package-lock.json with npm ci, once, into a cache folder outside the plugin (README.md, What it runs and fetches).",
    license: "BUSL-1.1",
    dependencies: {
      "@modelcontextprotocol/sdk": $sdk,
      "@salusoft89/planegcs": $planegcs,
      nuocad: $tarball,
      replicad: $replicad,
      "replicad-opencascadejs": $occt
    }
  }' > "$WORK/package.json"

(cd "$WORK" && npm install --package-lock-only --ignore-scripts --no-audit --no-fund --loglevel=error >&2) ||
  die 1 "npm could not lock the runtime; is v$VERSION released? npm downloads its tarball"

cp "$WORK/package.json" "$PLUGIN/package.json"
cp "$WORK/package-lock.json" "$PLUGIN/package-lock.json"
printf 'locked NuoCAD %s: %s packages\n' "$VERSION" "$(jq '.packages | length - 1' "$PLUGIN/package-lock.json")" >&2

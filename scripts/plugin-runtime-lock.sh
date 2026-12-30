#!/usr/bin/env bash
# Moves the NuoCAD plugin to a released NuoCAD version (docs/plans/2026-12-20-agent-plugin.md, step G6): writes
# plugins/nuocad/package.json, which names what the launcher installs, and plugins/nuocad/package-lock.json, which pins
# every package of it with an sha512 integrity, and sets that version in the plugin's three manifests and in
# .claude-plugin/marketplace.json. The launcher installs from the two files with `npm ci` the first time it runs.
#
# Run it after a release, in its own commit: the lockfile needs the release's tarball, which exists only once the
# release workflow has published it, so the plugin pins a released version at or below the VERSION file's (docs/release.md).
# NuoCAD brings its own kernel since the first release after 0.18.3; for an older one the script also names replicad and
# replicad-opencascadejs, at the versions this checkout has. npm locks what else a release asks for by itself.
# When the MCP SDK changes between releases, rerun this script with the version in plugins/nuocad/package.json and Node 20
# first on PATH (see tests/agent-plugin.test.ts), and update the SDK version in plugins/nuocad/README.md. With the first
# release without planegcs and replicad, take both out of that README and of the comment in
# plugins/nuocad/bin/nuocad-mcp.mjs.
#
#   scripts/plugin-runtime-lock.sh [<version>]
#
# <version> is a released NuoCAD version (default: the VERSION file's). Its release tarball must exist: npm downloads it
# to compute the integrity. The MCP SDK is pinned to the version this checkout has installed, so the plugin runs what the
# tests ran. Run it with Node 20 first on PATH, the oldest the plugin
# supports: npm picks package versions that run on the Node it runs on. Network. Exit 0 ok · 1 npm failed · 2 usage · 3 env.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
die() { printf 'plugin-runtime-lock: %s\n' "$2" >&2; exit "$1"; }

USAGE="usage: scripts/plugin-runtime-lock.sh [<version>]"
case "${1:-}" in
  -h|--help) printf '%s\n' "$USAGE"; exit 0 ;;
  -*) die 2 "$USAGE" ;;
esac
[ $# -le 1 ] || die 2 "$USAGE"
command -v jq >/dev/null || die 3 "missing prerequisite: jq (brew install jq)"
command -v npm >/dev/null || die 3 "missing prerequisite: npm (install Node.js ≥ 20)"
[ -d "$ROOT/node_modules" ] || die 3 "missing prerequisite: node_modules (run: bun install --frozen-lockfile)"

VERSION=${1:-$(cat "$ROOT/VERSION")}
# Up to 0.18.3 NuoCAD asked its host for the kernel it ran on, two packages of others.
case "$VERSION" in 0.[0-9].*|0.1[0-7].*|0.18.[0-3]) EARLIER=true ;; *) EARLIER=false ;; esac
installed() { jq -r .version "$ROOT/node_modules/$1/package.json"; }

# Read on their own, so that a package that is not installed ends the script here.
SDK=$(installed @modelcontextprotocol/sdk) REPLICAD='' OCCT=''
if [ "$EARLIER" = true ]; then REPLICAD=$(installed replicad); OCCT=$(installed replicad-opencascadejs); fi

PLUGIN="$ROOT/plugins/nuocad"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

jq -n \
  --arg version "$VERSION" \
  --arg tarball "https://github.com/ungerik/NuoCAD/releases/download/v$VERSION/nuocad-$VERSION.tgz" \
  --arg sdk "$SDK" \
  --argjson earlier "$EARLIER" \
  --arg replicad "$REPLICAD" \
  --arg occt "$OCCT" \
  '{
    name: "nuocad-plugin-runtime",
    version: $version,
    private: true,
    description: "What the NuoCAD plugin runs: the launcher in bin/ installs these packages from package-lock.json with npm ci, once, into a cache folder outside the plugin (README.md, What it runs and fetches).",
    license: "BUSL-1.1",
    dependencies: ({
      "@modelcontextprotocol/sdk": $sdk,
      nuocad: $tarball
    } + (if $earlier then { replicad: $replicad, "replicad-opencascadejs": $occt } else {} end))
  }' > "$WORK/package.json"

(cd "$WORK" && npm install --package-lock-only --ignore-scripts --no-audit --no-fund --loglevel=error >&2) ||
  die 1 "npm could not lock the runtime; is v$VERSION released? npm downloads its tarball"

cp "$WORK/package.json" "$PLUGIN/package.json"
cp "$WORK/package-lock.json" "$PLUGIN/package-lock.json"
for manifest in "$PLUGIN/.claude-plugin/plugin.json" "$PLUGIN/.codex-plugin/plugin.json" "$PLUGIN/.antigravity-plugin/plugin.json"; do
  # Two commands, not `jq … && mv …`: set -e does not stop the script for a failing jq on the left of &&.
  jq --arg v "$VERSION" '.version = $v' "$manifest" > "$WORK/m.json"
  mv "$WORK/m.json" "$manifest"
done
jq --arg v "$VERSION" '.plugins |= map(if .name == "nuocad" then .version = $v else . end)' \
  "$ROOT/.claude-plugin/marketplace.json" > "$WORK/m.json"
mv "$WORK/m.json" "$ROOT/.claude-plugin/marketplace.json"
printf 'locked NuoCAD %s: %s packages\n' "$VERSION" "$(jq '.packages | length - 1' "$PLUGIN/package-lock.json")" >&2

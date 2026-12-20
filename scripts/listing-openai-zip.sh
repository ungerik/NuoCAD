#!/usr/bin/env bash
# Builds the NuoCAD plugin as a ZIP for OpenAI's plugin directory, desktop only (docs/plans/2026-12-20-agent-plugin.md,
# step G6). Nothing is uploaded: the owner decided on 2026-12-20 to prepare every listing and list none for now, and
# OpenAI takes local MCP servers only from partners it has approved (listings/README.md).
#
#   scripts/listing-openai-zip.sh [<out.zip>]
#
# Default <out.zip>: dist/listings/nuocad-openai-desktop-<version>.zip. The ZIP holds the Codex manifest, marked
# desktop only (`requires_local_executor`) and given the listing URLs OpenAI's review asks for; an `.mcp.json` that
# starts the launcher with `${PLUGIN_ROOT}`; the skills, icon, README, PRIVACY.md and LICENSE; and the runtime the
# lockfile pins, installed with `npm ci --ignore-scripts` into runtime/node_modules, which the launcher runs instead of
# installing anything ("Include the server and its dependencies in the package"). The runtime is JavaScript and
# WebAssembly only, so one ZIP serves every platform. Network (npm). Exit 0 ok · 1 failed · 2 usage · 3 env.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
die() { printf 'listing-openai-zip: %s\n' "$2" >&2; exit "$1"; }

USAGE="usage: scripts/listing-openai-zip.sh [<out.zip>]"
case "${1:-}" in
  -h|--help) printf '%s\n' "$USAGE"; exit 0 ;;
  -*) die 2 "$USAGE" ;;
esac
[ $# -le 1 ] || die 2 "$USAGE"
for tool in git jq npm zip; do command -v "$tool" >/dev/null || die 3 "missing prerequisite: $tool"; done

PLUGIN="$ROOT/plugins/nuocad"
VERSION=$(jq -r .version "$PLUGIN/.codex-plugin/plugin.json")
OUT=${1:-"$ROOT/dist/listings/nuocad-openai-desktop-$VERSION.zip"}
case "$OUT" in /*) ;; *) OUT="$PWD/$OUT" ;; esac
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
STAGE="$WORK/nuocad"
mkdir -p "$STAGE"

# The plugin's own files, without the other harnesses' manifests and MCP configurations.
(cd "$PLUGIN" && git ls-files -z --cached . | xargs -0 tar cf -) | (cd "$STAGE" && tar xf -)
rm -rf "$STAGE/.claude-plugin" "$STAGE/.antigravity-plugin" "$STAGE/mcp_config.json" "$STAGE/codex.mcp.json"

BLOB=https://github.com/ungerik/NuoCAD/blob/main
jq --arg blob "$BLOB" '
  .requires_local_executor = true
  | .mcpServers = "./.mcp.json"
  | .interface.supportURL = "https://github.com/ungerik/NuoCAD/issues"
  | .interface.privacyPolicyURL = "\($blob)/plugins/nuocad/PRIVACY.md"
  | .interface.termsOfServiceURL = "\($blob)/LICENSE"' \
  "$PLUGIN/.codex-plugin/plugin.json" > "$STAGE/.codex-plugin/plugin.json"
jq -n '{mcpServers: {nuocad: {type: "stdio", command: "node", args: ["${PLUGIN_ROOT}/bin/nuocad-mcp.mjs"], cwd: "${PLUGIN_ROOT}"}}}' > "$STAGE/.mcp.json"

mkdir -p "$STAGE/runtime"
cp "$PLUGIN/package.json" "$PLUGIN/package-lock.json" "$STAGE/runtime/"
(cd "$STAGE/runtime" && npm ci --ignore-scripts --omit=dev --no-audit --no-fund --update-notifier=false --loglevel=error >&2) ||
  die 1 "npm ci failed in the staged runtime"
[ -f "$STAGE/runtime/node_modules/nuocad/dist/lib/nuocad-mcp.js" ] || die 1 "the staged runtime has no nuocad-mcp"
if find "$STAGE/runtime" -name '*.node' -o -name '*.dylib' -o -name '*.so' -o -name '*.dll' | grep -q .; then
  die 1 "the runtime holds a native binary; one ZIP would not serve every platform"
fi

mkdir -p "$(dirname "$OUT")"
rm -f "$OUT"
(cd "$STAGE" && zip -qr -X -9 "$OUT" .)
printf '%s: %s files, %s bytes\n' "$OUT" "$(unzip -Z1 "$OUT" | wc -l | tr -d ' ')" "$(wc -c < "$OUT" | tr -d ' ')" >&2

#!/usr/bin/env bash
# Verifies that a production Vite bundle's JS assets compiled out dev-only unported UI placeholders
# (SHOW_UNPORTED = import.meta.env.DEV in src/ui/unported.ts). Shared by scripts/test.sh and scripts/tests/run.sh.
#
#   scripts/lib/check-unported-bundle.sh <assets-dir>
set -eu

ASSETS=${1:?usage: scripts/lib/check-unported-bundle.sh <assets-dir>}
[ -d "$ASSETS" ] || { echo "assets directory not found: $ASSETS" >&2; exit 1; }
if [ -z "$(find "$ASSETS" -type f -name '*.js' -print -quit)" ]; then
  echo "no JS assets found in: $ASSETS" >&2
  exit 1
fi

SENTINELS='doctab home|Keyboard Shortcuts|Roll History Marker Here|Continuous orbit|Show agent cursor|unported-field'
rc=0
grep -rqE --include='*.js' "$SENTINELS" "$ASSETS" || rc=$?
if [ "$rc" -eq 0 ]; then
  echo "production bundle still contains dev-only unported UI placeholders (SHOW_UNPORTED): $ASSETS" >&2
  exit 1
elif [ "$rc" -gt 1 ]; then
  echo "failed to scan JS assets in: $ASSETS (grep exit $rc)" >&2
  exit "$rc"
fi

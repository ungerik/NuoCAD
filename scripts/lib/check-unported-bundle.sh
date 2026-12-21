#!/usr/bin/env bash
# Verifies that a production Vite bundle's JS assets compiled out dev-only unported UI placeholders
# (SHOW_UNPORTED = import.meta.env.DEV in src/ui/unported.ts). Shared by scripts/test.sh and scripts/tests/run.sh.
#
#   scripts/lib/check-unported-bundle.sh <assets-dir>
set -eu

ASSETS=${1:?usage: scripts/lib/check-unported-bundle.sh <assets-dir>}
SENTINELS='doctab home|Keyboard Shortcuts|Roll History Marker Here|Continuous orbit|Show agent cursor|unported-field'
if grep -rqE --exclude='*.css' "$SENTINELS" "$ASSETS"; then
  echo "production bundle still contains dev-only unported UI placeholders (SHOW_UNPORTED): $ASSETS" >&2
  exit 1
fi

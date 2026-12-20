#!/usr/bin/env bash
# Assembles NuoCAD's contribution to openai/community-plugins in a fresh clone and runs that repository's checks on
# it (docs/plans/2026-12-20-agent-plugin.md, step G6). Nothing is committed, pushed or submitted: the owner decided on
# 2026-12-20 to prepare every listing and list none for now.
#
#   scripts/listing-community-plugins.sh [--keep] [--ref <ref>]
#
# It clones openai/community-plugins at <ref> (default main) into a temporary folder, copies in plugins/nuocad/, the
# tests and workflow from listings/community-plugins/, adds the marketplace entry and the `test:nuocad` script from
# listings/community-plugins/additions.json, then runs `npm run validate:marketplace`,
# `npm run test:marketplace:runner` and `npm run test:nuocad` (which downloads the runtime; NUOCAD_OFFLINE=1 skips
# that part). --keep leaves the clone and prints its path. Network. Exit 0 ok · 1 a check failed · 2 usage · 3 env.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
die() { printf 'listing-community-plugins: %s\n' "$2" >&2; exit "$1"; }

KEEP=no REF=main
while [ $# -gt 0 ]; do
  case "$1" in
    --keep) KEEP=yes; shift ;;
    --ref) [ $# -ge 2 ] || die 2 "usage: scripts/listing-community-plugins.sh [--keep] [--ref <ref>]"; REF=$2; shift 2 ;;
    *) die 2 "usage: scripts/listing-community-plugins.sh [--keep] [--ref <ref>]" ;;
  esac
done
for tool in git jq node npm; do command -v "$tool" >/dev/null || die 3 "missing prerequisite: $tool"; done

KIT="$ROOT/listings/community-plugins"
WORK=$(mktemp -d)
DEST="$WORK/community-plugins"
[ "$KEEP" = yes ] || trap 'rm -rf "$WORK"' EXIT

git clone --quiet --depth 1 --branch "$REF" https://github.com/openai/community-plugins "$DEST" ||
  die 3 "could not clone openai/community-plugins at $REF"

mkdir -p "$DEST/plugins/nuocad" "$DEST/tests/nuocad" "$DEST/.github/workflows"
(cd "$ROOT/plugins/nuocad" && git ls-files -z --cached --others --exclude-standard . | xargs -0 tar cf -) | (cd "$DEST/plugins/nuocad" && tar xf -)
cp -R "$KIT/tests/nuocad/." "$DEST/tests/nuocad/"
cp "$KIT/.github/workflows/nuocad.yml" "$DEST/.github/workflows/nuocad.yml"

ADD="$KIT/additions.json"
jq --slurpfile add "$ADD" '.plugins |= (map(select(.name != "nuocad")) + [$add[0].marketplaceEntry])' \
  "$DEST/.agents/plugins/marketplace.json" > "$WORK/marketplace.json"
mv "$WORK/marketplace.json" "$DEST/.agents/plugins/marketplace.json"
jq --slurpfile add "$ADD" '.scripts += $add[0].packageScripts' "$DEST/package.json" > "$WORK/package.json"
mv "$WORK/package.json" "$DEST/package.json"

FAILED=0
for script in validate:marketplace test:marketplace:runner test:nuocad; do
  if (cd "$DEST" && npm run --silent "$script"); then printf '✓ npm run %s\n' "$script" >&2
  else printf '✗ npm run %s\n' "$script" >&2; FAILED=1; fi
done

printf '\nThe contribution as a diff against %s:\n' "$REF" >&2
(cd "$DEST" && git add -A && git -c core.pager=cat diff --cached --stat) >&2
printf '\nNot submitted. Before any pull request: the owner chooses the plugin folder'\''s licence (it is BUSL-1.1 here),\nand signs OpenAI'\''s CLA in the pull request (listings/README.md).\n' >&2
[ "$KEEP" = no ] || printf 'clone kept at %s\n' "$DEST" >&2
exit "$FAILED"

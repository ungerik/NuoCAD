#!/usr/bin/env bash
# Renders NuoCAD's logo (src/ui/assets/brand/logo.svg, the master) into the raster icons committed beside it:
#
#   src/ui/assets/brand/apple-touch-icon.png   180 px, the tile without its round corners (iOS rounds them itself)
#   src/ui/public/favicon.ico                  16, 32 and 48 px, at the site's root for pages that link no icon
#                                              (nuocad.com's legal pages) and browsers that ask for /favicon.ico
#   src/electron/resources/icon.png            1024 px, the desktop app's icon (electron-builder makes the macOS,
#                                              Windows and Linux icons from it): the tile at 824 px in the middle, as
#                                              macOS's icon grid has it
#
# Run it after changing the master; the app's index.html links the master itself as the favicon.
#
#   scripts/gen-brand-icons.sh
#
# Needs rsvg-convert (librsvg) and magick (ImageMagick 7). Exit 0 ok · 1 no tile to square or a failed render · 2 usage · 3 environment.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"

case "${1:-}" in -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;; esac
[ $# -eq 0 ] || usage_fail "usage: scripts/gen-brand-icons.sh"
need_tool rsvg-convert "brew install librsvg"
need_tool magick "brew install imagemagick"

BRAND="$ROOT/src/ui/assets/brand"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/nuocad-brand.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

# The square tile: the master with its full-size tile's corner radius taken off, and nothing else.
sed 's/\(<rect width="64" height="64"\) rx="[^"]*"/\1/' "$BRAND/logo.svg" > "$WORK/square.svg"
# cmp exits 1 when the files differ; 0 (nothing squared off) and 2 (cmp failed) both stop here.
squared=0; cmp -s "$BRAND/logo.svg" "$WORK/square.svg" || squared=$?
[ "$squared" -eq 1 ] || { printf '%s\n' "logo.svg has no 64x64 tile with a corner radius to square off" "fix: keep the master's first element <rect width=\"64\" height=\"64\" rx=\"...\"" >&2; exit 1; }
rsvg-convert -w 180 -h 180 "$WORK/square.svg" -o "$WORK/apple.png"
magick "$WORK/apple.png" -strip "$WORK/apple-touch-icon.png"

for size in 16 32 48; do rsvg-convert -w "$size" -h "$size" "$BRAND/logo.svg" -o "$WORK/$size.png"; done
magick "$WORK/16.png" "$WORK/32.png" "$WORK/48.png" "$WORK/favicon.ico"
rsvg-convert -w 824 -h 824 "$BRAND/logo.svg" -o "$WORK/824.png"
magick "$WORK/824.png" -background none -gravity center -extent 1024x1024 -strip "$WORK/icon.png"

# The icons go into place only once all are rendered, so a failed render leaves the committed ones as they were.
mkdir -p "$ROOT/src/electron/resources"
mv "$WORK/apple-touch-icon.png" "$BRAND/apple-touch-icon.png"
mv "$WORK/favicon.ico" "$ROOT/src/ui/public/favicon.ico"
mv "$WORK/icon.png" "$ROOT/src/electron/resources/icon.png"

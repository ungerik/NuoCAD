#!/usr/bin/env bash
# Builds the kernel module at OCCT's newest release beside the pinned one and reports what differs, so that a fix or a
# fault of OCCT's is seen before the pin moves. Changes no file of the repository and gives the module to nobody.
# Needs Docker, bun, node and the network; the first run at a release compiles OCCT.
#
#   scripts/kernel/newest.sh [<tag>]     the newest release, or that tag (V8_0_2)
#
# The report goes to standard output and to kernel/build/newest.md. A build that fails or answers that differ are what the
# report is for: exit 0. Exit 2 on wrong usage, 3 when it can't start (no network, no such tag, no Docker, bun or node).
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
# shellcheck source=../lib/errors.sh
. "$HERE/../lib/errors.sh"
cd "$ROOT"
case "${1:-}" in
  -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  -*) echo "usage: scripts/kernel/newest.sh [<tag>]" >&2; exit 2 ;;
esac
[ $# -le 1 ] || { echo "usage: scripts/kernel/newest.sh [<tag>]" >&2; exit 2; }
REPO=https://github.com/Open-Cascade-SAS/OCCT
TAGS=$(git ls-remote --tags "$REPO" 'V*') || { echo "$REPO can't be read" >&2; exit 3; }
TAG=${1:-$(printf '%s\n' "$TAGS" | sed -n 's|.*refs/tags/\(V[0-9]*_[0-9]*_[0-9]*\)$|\1|p' | sort -t_ -k1.2,1n -k2,2n -k3,3n | tail -1)}
# An annotated tag has the commit in a line of its own, ending in ^{}.
COMMIT=$(printf '%s\n' "$TAGS" | awk -v t="refs/tags/$TAG" '$2 == t "^{}" { c = $1 } $2 == t && !c { c = $1 } END { print c }')
[ -n "$COMMIT" ] || { echo "OCCT has no tag $TAG" >&2; exit 3; }

mkdir -p kernel/build
REPORT=kernel/build/newest.md FOLDER=kernel/build/module-newest
OUT=$(mktemp -d); trap 'rm -rf "$OUT"' EXIT
PIN=$(sed -n 's/^occt //p' licenses/sources.txt)
say() { printf '%s\n' "$@" >> "$OUT/report"; }
finish() { cp "$OUT/report" "$REPORT"; cat "$REPORT"; exit 0; }
fence() { say "" '```'; tail -n "$2" "$1" | cut -c1-300 >> "$OUT/report"; say '```'; }
say "# The kernel module at OCCT $TAG" "" "OCCT \`$COMMIT\`. The pin is \`${PIN##*/}\`."
case "$PIN" in *"$COMMIT") say "" "The pin is $TAG: nothing to compare."; finish ;; esac

need_tool docker "https://docs.docker.com/get-docker/"
docker info >/dev/null 2>&1 || fail E_PREREQ "start Docker" "a running Docker"
need_tool bun "https://bun.sh"
need_tool node "https://nodejs.org"
URL=https://codeload.github.com/Open-Cascade-SAS/OCCT/tar.gz/$COMMIT
curl -fsSL --retry 3 "$URL" -o "$OUT/occt.tar.gz" || { echo "$URL can't be read" >&2; exit 3; }
SHA=$(if command -v sha256sum >/dev/null 2>&1; then sha256sum "$OUT/occt.tar.gz"; else shasum -a 256 "$OUT/occt.tar.gz"; fi | cut -d' ' -f1)
export NUOCAD_KERNEL_OCCT_SOURCE="$SHA $URL"
# A patch that does not fit is a line of the report, and not the end of the build.
export NUOCAD_KERNEL_LEAVE_OUT=1
say "Module \`$("$HERE/module-id.sh")\`, archive SHA-256 \`$SHA\`."

say "" "## Build" ""
if ! scripts/kernel/container.sh cargo run -q -p xtask -- occt >"$OUT/occt.log" 2>&1; then
  say "OCCT does not compile:"; fence "$OUT/occt.log" 40; finish
fi
# Without a list every patch fits. A command that fails says nothing about them.
if ! LEFT=$(scripts/kernel/container.sh bash -c 'set -e; source=$(cargo run -q -p xtask -- source); [ ! -f "$source/left-out-patches" ] || cat "$source/left-out-patches"' 2>"$OUT/left.log"); then
  say "Which patches fit can't be told:"; fence "$OUT/left.log" 20
elif [ -n "$LEFT" ]; then
  say "These patches do not fit this OCCT and were left out. Either it has the fix, or the lines round it changed:" ""
  printf '%s\n' "$LEFT" | sed 's/^/- /' >> "$OUT/report"
else say "Every patch fits."; fi
if ! scripts/kernel/container.sh bash -c 'cargo run -q -p xtask -- module && mkdir -p build/module-newest && cp "$NUOCAD_KERNEL_OWN"/module-release/nuocad-kernel.* "$NUOCAD_KERNEL_OWN"/module-release/LICENCES.txt build/module-newest/' >"$OUT/module.log" 2>&1; then
  say "" "The shim or the crates do not build against it:"; fence "$OUT/module.log" 40; finish
fi
say "" "The module has $(wc -c < $FOLDER/nuocad-kernel.wasm | tr -d ' ') bytes."
export NUOCAD_KERNEL_MODULE=$FOLDER

say "" "## The module's own checks" ""
if bunx vitest run --config scripts/kernel/vitest.config.ts >"$OUT/checks.log" 2>&1; then say "All passed."; else say "Some failed:"; fence "$OUT/checks.log" 60; fi

say "" "## The frozen set beside today's adapter" "" "Today's adapter stays on the pinned OCCT, so a difference may be OCCT's."
bun scripts/kernel/compare.ts --second tests/kernel-gate/module.ts >"$OUT/compare.log" 2>"$OUT/compare.err" || true
# Node's warnings go to the errors' side; without a result, that side says why.
[ -s "$OUT/compare.log" ] || cp "$OUT/compare.err" "$OUT/compare.log"
fence "$OUT/compare.log" 120
finish

#!/usr/bin/env bash
# Moves the kernel to another release of OCCT: writes it into licenses/sources.txt, builds the kernel module from it, runs the
# kernel's lane, the recorded sessions and the BenchCAD cases, and compares the new module with the one before on the frozen
# set. Commits nothing. Needs Docker, bun, node and the network; the first run at a release compiles OCCT, and all of it
# takes an hour or more.
#
#   scripts/occt-bump.sh [<tag>]     to OCCT's newest release, or to that tag (V8_0_2)
#
# With the tag of the pin itself nothing moves and the same checks run. scripts/kernel/newest.sh looks at a release without
# moving the pin. Stopped or failed while it builds, it puts the pin and the module back. A release that needs a patch of
# kernel/occt/patches or the shim changed is built by changing them and running it again with the tag; the module compared
# with stays the one before, as long as the moved pin is not committed.
#
# The report goes to standard output and to kernel/build/occt-bump.md. It sorts what moved: nothing, names (the same geometry
# under other names or in another order), geometry within the tolerance, geometry beyond it. Anything but the first and third
# is for a person to accept: golden files are recorded again only with the reason in the commit (docs/kernel-api.md, "Moving
# to another release of OCCT").
#
# Exit 0 every check passed, and no name and no geometry beyond the tolerance moved; 1 otherwise, the pin left moved, or put
# back when the module can't be built; 2 on wrong usage; 3 when it can't start.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"
# shellcheck source=lib/occt-release.sh
. "$HERE/lib/occt-release.sh"
cd "$ROOT"
USAGE="usage: scripts/occt-bump.sh [<tag>]"
case "${1:-}" in
  -h|--help) sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  -*) usage_fail "$USAGE" ;;
esac
[ $# -le 1 ] || usage_fail "$USAGE"
[ -z "${NUOCAD_KERNEL_OCCT_SOURCE:-}${NUOCAD_KERNEL_LEAVE_OUT:-}" ] || { echo "NUOCAD_KERNEL_OCCT_SOURCE or NUOCAD_KERNEL_LEAVE_OUT is set: the pin alone says what is built here" >&2; exit 3; }
LIST=licenses/sources.txt
PIN=$(sed -n 's/^occt //p' "$LIST")
occt_release "${1:-}"
case "$PIN" in
  *"$COMMIT") if [ $# -eq 0 ]; then echo "The pin is OCCT's newest release, $TAG: nothing to move. 'scripts/occt-bump.sh $TAG' runs the checks on it."; exit 0; fi ;;
esac

need_tool docker "https://docs.docker.com/get-docker/"
docker info >/dev/null 2>&1 || fail E_PREREQ "start Docker" "a running Docker"
need_tool bun "https://bun.sh"
need_tool node "https://nodejs.org"
# What the new module is compared with. It need not be of the sources as they are: a patch may be changed for the release.
[ -f kernel/build/module/nuocad-kernel.id ] && [ -f kernel/build/module/nuocad-kernel.wasm ] || { echo "kernel/build/module has no kernel module to compare with: get it with scripts/kernel/fetch.sh" >&2; exit 3; }

mkdir -p kernel/build
REPORT=kernel/build/occt-bump.md BEFORE=kernel/build/module-before
OUT=$(mktemp -d) BUILDING=0
put_back() {
  cp "$OUT/sources.txt" "$LIST"
  # The container may have left a folder without its name.
  rm -rf kernel/build/module; cp -R "$OUT/module" kernel/build/module
  BUILDING=0
}
trap '[ $BUILDING = 0 ] || put_back; rm -rf "$OUT"' EXIT
trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
say() { printf '%s\n' "$@" >> "$OUT/report"; }
fence() { say "" '```'; tail -n "$2" "$1" | cut -c1-300 >> "$OUT/report"; say '```'; }
finish() { cp "$OUT/report" "$REPORT"; cat "$REPORT"; exit "$1"; }
step() { printf '\n== %s\n' "$1" >&2; }
# A pin that is moved and not committed is a move under way, whose first run has put the module before there.
if git diff --quiet HEAD -- "$LIST" || [ ! -f "$BEFORE/nuocad-kernel.id" ]; then rm -rf "$BEFORE"; cp -R kernel/build/module "$BEFORE"; fi
cp -R kernel/build/module "$OUT/module"

step "the source of OCCT $TAG"
occt_source "$OUT"
say "# OCCT $TAG in the kernel" "" "OCCT \`$COMMIT\`, archive SHA-256 \`${SOURCE%% *}\`. The pin before: \`${PIN##*/}\`."
cp "$LIST" "$OUT/sources.txt"
BUILDING=1
sed "s|^occt .*|occt $SOURCE|" "$OUT/sources.txt" > "$LIST"
FAILED=0
check() { # title, log, lines of it to show when it fails, command...
  local title=$1 log=$2 lines=$3; shift 3
  step "$title"
  say "" "## $title" ""
  if "$@" >"$log" 2>&1; then say "Passed."; else FAILED=1; say "Failed:"; fence "$log" "$lines"; return 1; fi
}

step "the kernel module, built from it"
say "" "## Build" ""
if ! scripts/kernel/dev.sh >"$OUT/build.log" 2>&1; then
  put_back
  say "It can't be built, a patch of \`kernel/occt/patches\` that does not fit included. The pin is put back:"; fence "$OUT/build.log" 60; finish 1
fi
BUILDING=0
say "Module \`$(cat kernel/build/module/nuocad-kernel.id)\`, $(wc -c < kernel/build/module/nuocad-kernel.wasm | tr -d ' ') bytes; before, \`$(cat $BEFORE/nuocad-kernel.id)\`, $(wc -c < $BEFORE/nuocad-kernel.wasm | tr -d ' ') bytes."

step "the new module beside the one before"
say "" "## What moved" ""
bun scripts/kernel/compare.ts --with "$BEFORE" --json "$OUT/compare.json" >"$OUT/compare.log" 2>"$OUT/compare.err" || true
if [ -s "$OUT/compare.json" ]; then
  bun scripts/kernel/moved.ts "$OUT/compare.json" >> "$OUT/report" || FAILED=1
else FAILED=1; say "The comparison did not run:"; fence "$OUT/compare.err" 40; fi

check "The kernel's lane" "$OUT/lane.log" 80 scripts/kernel/lane-occt.sh || true
check "The recorded sessions" "$OUT/sessions.log" 200 bunx vitest run --reporter=dot tests/sessions || true
check "The BenchCAD cases" "$OUT/bench.log" 60 scripts/test.sh --bench || true
check "The core BenchCAD cases" "$OUT/core.log" 60 scripts/test.sh --bench --core || true
say "" "The pin in \`$LIST\` is $TAG. Nothing is committed."
finish "$FAILED"

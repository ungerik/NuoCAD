#!/usr/bin/env bash
# Prints the name of the kernel module that this checkout's sources make: 16 hex digits of a hash over everything it is
# built from. Two modules of one name are the same code. The module says it (`build_info`), and its release, its source
# archive and its symbols file carry it. Reads files alone: no cargo, no container, no network.
#
#   scripts/kernel/module-id.sh             the name of the module that ships; a checked build adds its variant to it
#   scripts/kernel/module-id.sh --files     the files that go into it, one a line, from the repository's root
#
# In the hash: OCCT's line in licenses/sources.txt, and below kernel/ every source, manifest, lock file and patch, the
# toolchain's versions and its Dockerfile. The flags are in kernel/xtask, so they are in it too. Not in it: the sketch
# solver, which is a file of its own, texts, and what was built.
#
# NUOCAD_KERNEL_OCCT_SOURCE="<sha256> <url>" takes another OCCT than licenses/sources.txt has (scripts/kernel/newest.sh).
set -eu
export LC_ALL=C
cd "$(dirname "$0")/../.."
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

files() {
  find kernel \( -path kernel/target -o -path kernel/build -o -path kernel/gate-sketch -o -path kernel/sketch -o -path kernel/wasm-sketch \) -prune -o \
    -type f \( -name '*.rs' -o -name '*.toml' -o -name '*.lock' -o -name '*.h' -o -name '*.hxx' -o -name '*.cpp' -o -name '*.patch' -o -name Dockerfile -o -name emscripten-version \) -print | sort
}

case "${1:-}" in
  "") [ $# -eq 0 ] || { echo "usage: scripts/kernel/module-id.sh [--files]" >&2; exit 2; } ;;
  --files) files; exit 0 ;;
  -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) echo "usage: scripts/kernel/module-id.sh [--files]" >&2; exit 2 ;;
esac

occt=${NUOCAD_KERNEL_OCCT_SOURCE:-$(sed -n 's/^occt //p' licenses/sources.txt)}
[ -n "$occt" ] || { echo "licenses/sources.txt has no line 'occt'" >&2; exit 1; }
list=$(files | tr '\n' '\0' | xargs -0 bash -c 'if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi' hash)
printf 'occt %s\n%s\n' "$occt" "$list" | sha256 | cut -c1-16

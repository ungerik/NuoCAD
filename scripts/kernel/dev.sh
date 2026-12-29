#!/usr/bin/env bash
# Builds the kernel module and copies it to kernel/build: the one that would ship to `module`, where
# tests/kernel-gate/module.ts finds it, another variant to `module-<variant>`.
#
#   scripts/kernel/dev.sh              the module that would ship, and the build for tests (kernel/wasm/src/for_tests.rs)
#   scripts/kernel/dev.sh <variant>    one of them: release, assert, asan, ubsan (scripts/kernel/lane-occt.sh) or tests
set -eu
cd "$(dirname "$0")/../.."
[ $# -gt 0 ] || set -- release tests
for variant in "$@"; do
  to=kernel/build/module
  [ "$variant" = release ] || to=$to-$variant
  # On Linux a folder that the container makes is root's, and fetch.sh could not put another in its place.
  mkdir -p "$to"
  scripts/kernel/container.sh bash -c '
    set -e
    cargo run -q -p xtask -- module --variant "$1"
    from=$NUOCAD_KERNEL_OWN/module-$1 to=/repo/$2
    # The name goes first and comes last: a copy that stops leaves a folder that no one takes for this module.
    rm -f "$to/nuocad-kernel.id"
    for file in "$from"/nuocad-kernel.* "$from"/LICENCES.txt; do
      case $file in *.id) ;; *) cp "$file" "$to/" ;; esac
    done
    cp "$from/nuocad-kernel.id" "$to/"
  ' dev "$variant" "$to"
done

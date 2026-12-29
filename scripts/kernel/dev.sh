#!/usr/bin/env bash
# Builds the module that would ship and copies it to kernel/build/module, where tests/kernel-gate/module.ts finds it. A
# checked build comes from scripts/kernel/lane-occt.sh --checked <variant>.
#
#   scripts/kernel/dev.sh
set -eu
# On Linux a folder that the container makes is root's, and fetch.sh could not put another in its place.
mkdir -p "$(dirname "$0")/../../kernel/build/module"
"$(dirname "$0")/container.sh" bash -c '
  set -e
  cargo run -q -p xtask -- module
  from=$NUOCAD_KERNEL_OWN/module-release
  # The name goes first and comes last: a copy that stops leaves a folder that no one takes for this module.
  rm -f build/module/nuocad-kernel.id
  for file in "$from"/nuocad-kernel.* "$from"/LICENCES.txt; do
    case $file in *.id) ;; *) cp "$file" build/module/ ;; esac
  done
  cp "$from/nuocad-kernel.id" build/module/
'

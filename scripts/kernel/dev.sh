#!/usr/bin/env bash
# Builds the module that would ship and copies it to kernel/build/module, where tests/kernel-gate/module.ts finds it. A
# checked build comes from scripts/kernel/lane-occt.sh --checked <variant>.
#
#   scripts/kernel/dev.sh
set -eu
"$(dirname "$0")/container.sh" bash -c '
  set -e
  cargo run -q -p xtask -- module
  mkdir -p build/module
  cp "$NUOCAD_KERNEL_OWN"/module-release/nuocad-kernel.* "$NUOCAD_KERNEL_OWN"/module-release/LICENCES.txt build/module/
'

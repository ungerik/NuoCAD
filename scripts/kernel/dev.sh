#!/usr/bin/env bash
# Builds the kernel module and copies it to kernel/build/module, where tests/kernel-gate/module.ts finds it.
#
#   scripts/kernel/dev.sh [<xtask option>...]
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
"$ROOT/scripts/kernel/container.sh" bash -c '
  set -e
  cargo run -q -p xtask -- module "$@"
  mkdir -p build/module
  cp "$NUOCAD_KERNEL_BUILD"/module-release/nuocad-kernel.* build/module/
' module "$@"

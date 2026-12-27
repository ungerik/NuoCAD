#!/usr/bin/env bash
# Runs a command in the kernel's toolchain container (kernel/Dockerfile), in the folder kernel/ of this checkout.
#
#   scripts/kernel/container.sh cargo run -p xtask -- module
#
# What is built stays in the Docker volume nuocad-kernel-build, so OCCT is compiled once for all checkouts;
# NUOCAD_KERNEL_VOLUME names a folder or another volume. NUOCAD_KERNEL_DOCKER passes extra options to `docker run`.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
IMAGE=nuocad-kernel-toolchain:$(cat "$ROOT/kernel/Dockerfile" "$ROOT/kernel/rust-toolchain.toml" | shasum -a 256 | cut -c1-12)

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  docker build -q -t "$IMAGE" "$ROOT/kernel" >&2
fi
# shellcheck disable=SC2086 # the extra options are words
exec docker run --rm ${NUOCAD_KERNEL_DOCKER:-} \
  -v "$ROOT:/repo" -v "${NUOCAD_KERNEL_VOLUME:-nuocad-kernel-build}:/build" -w /repo/kernel \
  -e NUOCAD_KERNEL_BUILD=/build -e CARGO_TARGET_DIR=/build/target -e CARGO_HOME=/build/cargo -e NUOCAD_KERNEL_JOBS \
  "$IMAGE" "$@"

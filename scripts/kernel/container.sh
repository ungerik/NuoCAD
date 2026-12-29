#!/usr/bin/env bash
# Runs a command in the kernel's toolchain container (kernel/Dockerfile), in the folder kernel/ of this checkout.
#
#   scripts/kernel/container.sh cargo run -p xtask -- module
#
# What is built stays in the Docker volume nuocad-kernel-build. OCCT is compiled once for all checkouts; what is made from a
# checkout's own sources lies in a folder of that checkout, checkout-<hash of its path>, about 600 MB, which stays when the
# checkout is deleted. NUOCAD_KERNEL_VOLUME names a folder or another volume. NUOCAD_KERNEL_DOCKER passes extra options to
# `docker run`.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
IMAGE=nuocad-kernel-toolchain:$(cat "$ROOT/kernel/Dockerfile" "$ROOT/kernel/rust-toolchain.toml" | shasum -a 256 | cut -c1-12)

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  docker build -q -t "$IMAGE" "$ROOT/kernel" >&2
fi
# The container works as root. On Linux a folder that it makes is root's, and nobody else could write beside what is in it.
mkdir -p "$ROOT/kernel/build"
OWN=/build/checkout-$(printf %s "$ROOT" | shasum -a 256 | cut -c1-12)
# shellcheck disable=SC2086 # the extra options are words
exec docker run --rm ${NUOCAD_KERNEL_DOCKER:-} \
  -v "$ROOT:/repo" -v "${NUOCAD_KERNEL_VOLUME:-nuocad-kernel-build}:/build" -w /repo/kernel \
  -e NUOCAD_KERNEL_BUILD=/build -e "NUOCAD_KERNEL_OWN=$OWN" -e "CARGO_TARGET_DIR=$OWN/target" -e CARGO_HOME=/build/cargo -e NUOCAD_KERNEL_JOBS -e NUOCAD_KERNEL_OCCT_SOURCE -e NUOCAD_KERNEL_LEAVE_OUT \
  "$IMAGE" "$@"

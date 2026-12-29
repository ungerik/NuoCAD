#!/usr/bin/env bash
# The archive that goes with a published kernel module: all it takes to build the module again with a changed OCCT, which
# the LGPL asks for a file that has the library linked in (section 6). It holds OCCT's source as fetched, NuoCAD's patches,
# the kernel's sources, the crates of others, the build scripts and the versions of the toolchain, laid out as in this
# repository, with kernel/BUILDING.md on top. Needs Docker (container.sh), and the network once for OCCT and the crates.
#
#   scripts/kernel/source-archive.sh             makes kernel/build/release/nuocad-kernel-<name>-source.tar.gz
#   scripts/kernel/source-archive.sh --rebuild   makes it, then builds the module from it alone, without a network and with
#                                                one line of OCCT changed, and checks that it measures as the changed
#                                                line says. Compiles OCCT: minutes on many cores, 20 to 26 in CI
#
# Exit 0 ok · 1 a check failed · 2 usage · 3 environment.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
# shellcheck source=../lib/errors.sh
. "$HERE/../lib/errors.sh"
case "${1:-}" in
  ""|--rebuild) [ $# -le 1 ] || { echo "usage: scripts/kernel/source-archive.sh [--rebuild]" >&2; exit 2; } ;;
  -h|--help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) echo "usage: scripts/kernel/source-archive.sh [--rebuild]" >&2; exit 2 ;;
esac
cd "$ROOT"
# The archive's name would be that of a module with the other OCCT, and what it holds the one of licenses/sources.txt.
[ -z "${NUOCAD_KERNEL_OCCT_SOURCE:-}" ] || { echo "NUOCAD_KERNEL_OCCT_SOURCE is set: the archive has the OCCT of licenses/sources.txt" >&2; exit 3; }
need_tool docker "https://docs.docker.com/get-docker/"
ID=$("$HERE/module-id.sh")
NAME=nuocad-kernel-$ID-source
ARCHIVE=kernel/build/release/$NAME.tar.gz
mkdir -p kernel/build/release

if [ "${1:-}" = "" ]; then
  # What is hashed into the module's name, and the texts and scripts beside it.
  { "$HERE/module-id.sh" --files
    git ls-files -co --exclude-standard -- kernel/LICENSE-MIT kernel/LICENSE-APACHE kernel/NOTICE kernel/README.md kernel/BUILDING.md kernel/occt/patches/README.md kernel/geom/tests/meshes.json kernel/geom-solidcore/tests/sweep_vectors.json \
      src/kernel/generated src/kernel/client licenses/LGPL-2.1.txt licenses/OCCT-LGPL-exception.txt licenses/sources.txt \
      scripts/kernel/module-id.sh scripts/kernel/container.sh scripts/kernel/dev.sh
  } | sort -u > "kernel/build/release/$NAME.files"
  # The container has GNU tar and the crates. Same names, order and times give the same archive.
  "$HERE/container.sh" bash -c '
    set -euo pipefail
    name=$1; top=$(mktemp -d); trap "rm -rf \"$top\"" EXIT; out=$top/$name; mkdir -p "$out/occt" "$out/.cargo"
    tar -C /repo -cf - -T "/repo/kernel/build/release/$name.files" | tar -C "$out" -xf -
    mv "$out/kernel/BUILDING.md" "$out/BUILDING.md"
    read -r _ sha url < <(grep "^occt " /repo/licenses/sources.txt)
    occt=/build/occt-${sha:0:16}.tar.gz
    if [ ! -f "$occt" ]; then curl -fsSL --retry 3 "$url" -o "$occt.partial"; mv "$occt.partial" "$occt"; fi
    echo "$sha  $occt" | sha256sum -c --quiet
    cp "$occt" "$out/occt/"
    cd "$out/kernel"
    cargo vendor -q --locked ../vendor >/dev/null
    printf "[source.crates-io]\nreplace-with = \"vendored\"\n\n[source.vendored]\ndirectory = \"vendor\"\n" > "$out/.cargo/config.toml"
    { rustc --version; cargo --version; emcc --version | head -1; em++ --version | sed -n 2p; ninja --version | sed "s/^/ninja /"; cmake --version | head -1; } > "$out/TOOLCHAIN.txt"
    tar -C "$top" --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=u+rw,go+r,go-w -cf - "$name" | gzip -9n > "/repo/kernel/build/release/$name.tar.gz"
  ' archive "$NAME"
  rm -f "kernel/build/release/$NAME.files"
  # It has to give the module of this name.
  CHECK=$(mktemp -d); trap 'rm -rf "$CHECK"' EXIT
  tar -xzf "$ARCHIVE" -C "$CHECK"
  GIVES=$("$CHECK/$NAME/scripts/kernel/module-id.sh")
  [ "$GIVES" = "$ID" ] || { echo "the archive's sources make module $GIVES, not $ID" >&2; exit 1; }
  echo "$ARCHIVE" >&2
  exit 0
fi

# Always a new one: one of the same name can have older texts and scripts, which are no part of the name.
"$HERE/source-archive.sh"
# Below kernel/build, which Docker may read wherever the checkout lies.
AGAIN=$ROOT/kernel/build/again
# Through the container, as root made some of it.
clean() { [ ! -e "$AGAIN" ] || "$HERE/container.sh" rm -rf /repo/kernel/build/again; }
clean; mkdir -p "$AGAIN"
tar -xzf "$ARCHIVE" -C "$AGAIN"
cd "$AGAIN/$NAME"
# A volume of its own: nothing that this checkout built or fetched is in it. It stays for the next
# run; `docker volume rm nuocad-kernel-again` removes it.
export NUOCAD_KERNEL_VOLUME=${NUOCAD_KERNEL_AGAIN_VOLUME:-nuocad-kernel-again}
export NUOCAD_KERNEL_DOCKER="--network none"
cat > kernel/occt/patches/9999-changed.patch <<'PATCH'
--- a/src/ModelingData/TKGeomBase/GProp/GProp_GProps.cxx
+++ b/src/ModelingData/TKGeomBase/GProp/GProp_GProps.cxx
@@ -99,7 +99,7 @@
 
 double GProp_GProps::Mass() const
 {
-  return dim;
+  return 2.0 * dim;
 }
 
 gp_Pnt GProp_GProps::CentreOfMass() const
PATCH
echo "building module $(scripts/kernel/module-id.sh) from the archive, one line of OCCT changed, without a network" >&2
scripts/kernel/container.sh cargo run -q -p xtask -- occt
scripts/kernel/dev.sh release
cd "$ROOT"
NUOCAD_KERNEL_MODULE=$AGAIN/$NAME/kernel/build/module node --import tsx scripts/kernel/cube.ts 2000
clean

#!/bin/bash
# Builds bugs.cpp against an OpenCascade install and runs every case, each in its own process (one of them crashes).
#   scripts/opencascade-bugs/run.sh [<prefix>] [<scratch folder>]
# <prefix> holds include/opencascade and lib (default: Homebrew's opencascade). An install without the STEP libraries reads
# the elbows a run with them left in the same scratch folder.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
prefix=${1:-$(brew --prefix opencascade)}
scratch=${2:-$(mktemp -d)}
mkdir -p "$scratch"
include=$prefix/include/opencascade
[ -d "$include" ] || { echo "no OpenCascade headers in $include" >&2; exit 1; }
libs=(-lTKernel -lTKMath -lTKG2d -lTKG3d -lTKGeomBase -lTKBRep -lTKGeomAlgo -lTKTopAlgo -lTKPrim -lTKBO -lTKBool -lTKShHealing -lTKFillet -lTKOffset -lTKMesh)
flags=()
if ls "$prefix"/lib/libTKDESTEP.* > /dev/null 2>&1; then libs+=(-lTKXSBase -lTKDESTEP); else flags+=(-DNO_STEP); fi
bin=$scratch/bugs-$$
trap 'rm -f "$bin"' EXIT
"${CXX:-c++}" -std=c++17 -O1 -w ${flags[@]+"${flags[@]}"} -I"$include" "$here/bugs.cpp" -o "$bin" -L"$prefix/lib" -Wl,-rpath,"$prefix/lib" "${libs[@]}"
for c in cones elbows corner filling circles nurbs; do
  code=0
  { "$bin" "$c" "$scratch" || code=$?; } 2> /dev/null
  [ "$code" -eq 0 ] || echo "WRONG ended with exit code $code (139 is a crash)"
done

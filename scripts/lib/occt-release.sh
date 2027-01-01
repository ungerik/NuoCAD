#!/usr/bin/env bash
# Sourced: finds a release of OCCT's and its source archive, for scripts/kernel/newest.sh and scripts/occt-bump.sh.
# Exits 3 when it can't be had.

# occt_release [<tag>] → TAG and COMMIT of that tag, or of the newest release.
occt_release() {
  local repo=https://github.com/Open-Cascade-SAS/OCCT tags
  tags=$(git ls-remote --tags "$repo" 'V*') || { echo "$repo can't be read" >&2; exit 3; }
  TAG=${1:-$(printf '%s\n' "$tags" | sed -n 's|.*refs/tags/\(V[0-9]*_[0-9]*_[0-9]*\)$|\1|p' | sort -t_ -k1.2,1n -k2,2n -k3,3n | tail -1)}
  # An annotated tag has the commit in a line of its own, ending in ^{}.
  COMMIT=$(printf '%s\n' "$tags" | awk -v t="refs/tags/$TAG" '$2 == t "^{}" { c = $1 } $2 == t && !c { c = $1 } END { print c }')
  [ -n "$COMMIT" ] || { echo "OCCT has no tag $TAG" >&2; exit 3; }
}

# occt_source <folder> → SOURCE, "<sha256> <url>" of COMMIT's archive as licenses/sources.txt has it. Loads it into <folder>.
occt_source() {
  local url=https://codeload.github.com/Open-Cascade-SAS/OCCT/tar.gz/$COMMIT sha
  curl -fsSL --retry 3 "$url" -o "$1/occt.tar.gz" || { echo "$url can't be read" >&2; exit 3; }
  sha=$(if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1/occt.tar.gz"; else shasum -a 256 "$1/occt.tar.gz"; fi | cut -d' ' -f1)
  # shellcheck disable=SC2034 # read by who sources this
  SOURCE="$sha $url"
}

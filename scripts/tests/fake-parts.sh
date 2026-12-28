#!/usr/bin/env bash
# Stands in for run.sh to check scripts/lib/parts.sh: runs one part per word of $KINDS at the same time.
#   KINDS="ok fails" fake-parts.sh <dir>
# ok: 2 cases pass · fails: 1 passes, 1 fails · dies: ends before its counts · late: exits 4 after its counts ·
# empty: runs no case · hangs: waits on a child, and removes its folder when it is told to end, as run.sh does
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
read -ra kinds <<<"$KINDS"
if [ "$1" != --part ]; then
  # shellcheck source=../lib/parts.sh
  . "$HERE/../lib/parts.sh"
  trap 'stop_parts; exit 129' HUP
  trap 'stop_parts; exit 130' INT
  trap 'stop_parts; exit 143' TERM
  run_parts "$1" "${#kinds[@]}" 3 "$HERE/fake-parts.sh" || exit 1
  exit 0
fi
kind=${kinds[$(($2 - 1))]}
# Before the line that says it is there: the test ends the run as soon as it reads that.
[ "$kind" != hangs ] || { mkdir "$3/own"; trap 'trap "" HUP INT TERM; rm -rf "$3/own"' EXIT; trap 'exit 143' HUP INT TERM; }
echo "  part $2 $kind" >&2
case "$kind" in
  ok) sleep "0.$((9 - $2))"; echo "2 0" >"$3.counts" ;; # an earlier part ends later
  fails) echo "1 1" >"$3.counts"; exit 1 ;;
  dies) exit 3 ;;
  late) echo "1 0" >"$3.counts"; exit 4 ;;
  empty) echo "0 0" >"$3.counts" ;;
  hangs) sleep 60 ;;
esac

# shellcheck shell=bash
# Runs the parts of one check at the same time (scripts/tests/run.sh). Source it.
#
#   run_parts <dir> <count> <at once> command...
#
# starts `command... --part <i> <dir>/<i>` for i from 1 to <count>, at most <at once> at a time. A part prints its cases
# on stderr and, as the last thing it does, writes "<passed> <failed>" to <dir>/<i>.counts. The parts' output is printed
# whole and in their order, so it reads as one sequential run. A part that ends without its counts, or not with exit 0
# when no case failed, is a failure, and so is one that ran no case. Returns 1 when anything failed. The caller's HUP, INT
# and TERM traps call stop_parts.

PART_PIDS=()

# The processes below a process, the deepest first.
processes_below() {
  local p
  for p in $(pgrep -P "$1"); do processes_below "$p"; printf '%s\n' "$p"; done
}

# Ends the parts still running, with every process they started, and waits until each has cleaned up after itself. A
# part's shell handles the signal only when its running command ends, so that command gets the signal as well. (Ctrl-C
# does not reach a part: a shell script's background processes ignore it.)
stop_parts() {
  local pid below running
  # Only what still runs, as the system reuses the number of a part that ended; and again until none is left, as a part that
  # is just starting can miss the signal. A part ignores it while it cleans up (its EXIT trap).
  while running=$(jobs -rp) && [ -n "$running" ]; do
    for pid in $running; do
      below=$(processes_below "$pid")
      # shellcheck disable=SC2086
      kill -TERM "$pid" $below 2>/dev/null || true
    done
    sleep 0.3
  done
  wait
}

run_parts() {
  local dir=$1 count=$2 most=$3 i=0 rc counts passed=0 failed=0
  shift 3
  PART_PIDS=()
  while [ "$i" -lt "$count" ]; do
    while [ "$(jobs -rp | wc -l)" -ge "$most" ]; do sleep 0.1; done
    i=$((i + 1))
    mkdir -p "$dir/$i"
    "$@" --part "$i" "$dir/$i" >"$dir/$i.log" 2>&1 </dev/null &
    PART_PIDS+=($!)
  done
  i=0
  while [ "$i" -lt "$count" ]; do
    rc=0
    wait "${PART_PIDS[$i]}" || rc=$?
    i=$((i + 1))
    cat "$dir/$i.log" >&2
    if counts=$(cat "$dir/$i.counts" 2>/dev/null) && [[ $counts =~ ^[0-9]+\ [0-9]+$ ]]; then
      passed=$((passed + ${counts% *})) failed=$((failed + ${counts#* }))
      [ "$counts" != "0 0" ] || { failed=$((failed + 1)); printf '  FAIL part %s of %s ran no case\n' "$i" "$count" >&2; }
      [ "$rc" -eq 0 ] || [ "${counts#* }" -gt 0 ] || { failed=$((failed + 1)); printf '  FAIL part %s of %s: exit %s after its last case\n' "$i" "$count" "$rc" >&2; }
    else
      failed=$((failed + 1)); printf '  FAIL part %s of %s ended early, exit %s: the cases after the last one above did not run\n' "$i" "$count" "$rc" >&2
    fi
  done
  PART_PIDS=()
  printf '%s passed, %s failed\n' "$passed" "$failed" >&2
  [ "$failed" -eq 0 ]
}

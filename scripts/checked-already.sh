#!/usr/bin/env bash
# Says whether checks passed already for the files of a commit on main, on its pull request, so that the merge need not run
# them again: it mostly puts the very files on main that the pull request's last run tested. deploy.yml asks for the full
# checks (.github/workflows/checks.yml; docs/release.md, "What the merge does"), kernel-occt.yml for the kernel module's.
#
#   scripts/checked-already.sh [--kernel] <40-char commit sha>   prints passed=true or passed=false, and why on stderr
#   scripts/checked-already.sh [--kernel] --note <commit>        prints what checks of that commit run on here: a hash of all
#                                                                its files, and those of the WebAssembly files in kernel/build
#                                                                with their licences. With --kernel the first alone: those
#                                                                checks build the module they test from the commit's files
#
# The checks leave such a note with their run once all of them passed, as the artifact `tested`. passed=true says that the
# newest run of the pull request's last commit passed (of docs-check, with --kernel of kernel-occt), and that its note is the
# one of this commit here, to the byte. So it does not matter which branch that run was for, what main had then, or where its
# kernel module came from. Whatever can't be read counts as not passed: then the checks run.
#
# Needs git with the commit, gh with GH_REPO and, without --kernel, kernel/build/module and kernel/build/sketch.
# NUOCAD_CHECKED_WAIT is for the tests: the seconds between two looks for the pull request.
# Exit 0 answered · 2 usage · 3 environment, or no note to print.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"
USAGE="usage: scripts/checked-already.sh [--kernel] <40-char commit sha> | [--kernel] --note <commit>"
cd "$HERE/.."
WORKFLOW=docs-check
[ "${1:-}" != --kernel ] || { WORKFLOW=kernel-occt; shift; }

note() { # the commit
  local tree f
  tree=$(git rev-parse -q --verify "$1^{tree}") || { echo "git has no commit $1" >&2; return 1; }
  echo "files $tree"
  [ "$WORKFLOW" != kernel-occt ] || return 0
  for f in kernel/build/module/{nuocad-kernel.js,nuocad-kernel.wasm,LICENCES.txt} kernel/build/sketch/{nuocad-sketch.wasm,LICENCES.txt}; do
    [ -s "$f" ] || { echo "$f is missing" >&2; return 1; }
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "$f"; else shasum -a 256 "$f"; fi || return 1
  done
}

case "${1:-}" in
  -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  --note) [ $# -eq 2 ] || usage_fail "$USAGE"; note "$2" || exit 3; exit 0 ;;
esac
[ $# -eq 1 ] || usage_fail "$USAGE"
SHA=$1
printf '%s' "$SHA" | grep -Eq '^[0-9a-f]{40}$' || usage_fail "$USAGE" "not a full commit sha: $SHA"
need_tool gh "brew install gh"
REPO=${GH_REPO:-ungerik/NuoCAD}

no() { echo "the checks have to run: $1" >&2; echo "passed=false"; exit 0; }
ask() { gh api "$@" 2>/dev/null; }

TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
note "$SHA" > "$TMP/here.txt" || no "what they would run on here is not known"

# GitHub may know a moment late which pull request made the commit.
PULL=
for wait in 0 5 10; do
  sleep "${NUOCAD_CHECKED_WAIT:-$wait}"
  PULL=$(ask "repos/$REPO/commits/$SHA/pulls" --jq ".[] | select(.merged_at != null and .merge_commit_sha == \"$SHA\") | \"\(.number) \(.head.sha)\"") || PULL=
  [ -z "$PULL" ] || break
done
[ "$(printf '%s' "$PULL" | grep -c .)" = 1 ] || no "not one merged pull request made $SHA"
NUMBER=${PULL% *} HEAD=${PULL#* }

RUN=$(ask "repos/$REPO/actions/workflows/$WORKFLOW.yml/runs?head_sha=$HEAD&event=pull_request&per_page=50" \
  --jq '[.workflow_runs[]] | sort_by(.run_number) | last | select(. != null) | "\(.conclusion) \(.id) \(.html_url)"') || RUN=
[ -n "$RUN" ] || no "no $WORKFLOW run of $HEAD was found"
read -r CONCLUSION ID URL <<<"$RUN"
[ "$CONCLUSION" = success ] || no "the $WORKFLOW run of $HEAD did not pass ($CONCLUSION): $URL"
gh run download "$ID" --repo "$REPO" --name tested --dir "$TMP" >/dev/null 2>&1 && [ -s "$TMP/tested.txt" ] || no "the note of what the run tested can't be read: $URL"
cmp -s "$TMP/tested.txt" "$TMP/here.txt" || no "the checks of #$NUMBER ran on something else ($URL):
$(diff "$TMP/tested.txt" "$TMP/here.txt" || true)"

echo "the checks passed already for these files, on #$NUMBER: $URL" >&2
echo "passed=true"

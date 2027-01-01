#!/usr/bin/env bash
# Says whether the full checks (.github/workflows/checks.yml) passed already for the files of a commit on main, on its pull
# request. deploy.yml asks before it runs them again (docs/deploy.md): a merge mostly puts the very files on main that the
# pull request's last run tested.
#
#   scripts/checked-already.sh <40-char commit sha>      prints passed=true or passed=false, and why on stderr
#
# passed=true takes all of this:
#   - one merged pull request made the commit, its head has the commit's files, and holds all that main had before. So what
#     its run tested, the head merged into main as it was then, had these files as well;
#   - the newest docs-check run of that head passed;
#   - that run had the WebAssembly files that go to users. The kernel module comes out a few bytes different on another
#     machine (measured 2027-01-01 on three modules), so its release has to be older than the run, which else built one
#     itself (kernel-module.yml). The sketch solver's file comes out the same: the run's own is compared with the one in
#     kernel/build/sketch.
# Whatever can't be read counts as not passed: then the checks run.
#
# Needs git with the commit's parent there (fetch-depth: 2), the sketch solver's file (scripts/kernel/sketch-file.sh), and gh
# with GH_REPO. Exit 0 answered · 2 usage · 3 environment.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib/errors.sh
. "$HERE/lib/errors.sh"
USAGE="usage: scripts/checked-already.sh <40-char commit sha>"
case "${1:-}" in -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;; esac
[ $# -eq 1 ] || usage_fail "$USAGE"
SHA=$1
printf '%s' "$SHA" | grep -Eq '^[0-9a-f]{40}$' || usage_fail "$USAGE" "not a full commit sha: $SHA"
need_tool gh "brew install gh"
REPO=${GH_REPO:-ungerik/NuoCAD}
cd "$HERE/.."

no() { echo "the checks have to run: $1" >&2; echo "passed=false"; exit 0; }
ask() { gh api "$@" 2>/dev/null; }

TREE=$(git rev-parse -q --verify "$SHA^{tree}") || no "git has no commit $SHA"
BEFORE=$(git rev-parse -q --verify "$SHA^1^{commit}") || no "git has not the parent of $SHA"

# GitHub may know a moment late which pull request made the commit.
PULL=
for wait in 0 5 10; do
  sleep "${NUOCAD_CHECKED_WAIT:-$wait}"
  PULL=$(ask "repos/$REPO/commits/$SHA/pulls" --jq ".[] | select(.merged_at != null and .merge_commit_sha == \"$SHA\") | \"\(.number) \(.head.sha)\"") || PULL=
  [ -z "$PULL" ] || break
done
[ "$(printf '%s' "$PULL" | grep -c .)" = 1 ] || no "not one merged pull request made $SHA"
NUMBER=${PULL% *} HEAD=${PULL#* }

[ "$(ask "repos/$REPO/git/commits/$HEAD" --jq .tree.sha)" = "$TREE" ] || no "#$NUMBER's last commit $HEAD has other files than $SHA"
[ "$(ask "repos/$REPO/compare/$BEFORE...$HEAD" --jq .behind_by)" = 0 ] || no "#$NUMBER's last commit $HEAD lacks commits that main had"

RUN=$(ask "repos/$REPO/actions/workflows/docs-check.yml/runs?head_sha=$HEAD&event=pull_request&per_page=50" \
  --jq '[.workflow_runs[]] | sort_by(.run_number) | last | select(. != null) | "\(.conclusion) \(.created_at) \(.id) \(.html_url)"') || RUN=
[ -n "$RUN" ] || no "no docs-check run of $HEAD was found"
read -r CONCLUSION STARTED ID URL <<<"$RUN"
[ "$CONCLUSION" = success ] || no "the docs-check run of $HEAD did not pass ($CONCLUSION): $URL"

KERNEL=kernel-$("$HERE/kernel/module-id.sh")
AT=$(ask "repos/$REPO/releases/tags/$KERNEL" --jq .published_at) || AT=
[ -n "$AT" ] || no "$KERNEL is not published"
# Both as GitHub writes them, 2027-01-01T14:02:28Z, so the order of the texts is the order in time.
[[ "$AT" < "$STARTED" ]] || no "$KERNEL was published after the checks of #$NUMBER started, which ran on another build of it: $URL"

"$HERE/kernel/sketch-file.sh" --check 2>/dev/null || no "kernel/build/sketch has not the sketch solver's file of these sources"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
gh run download "$ID" --repo "$REPO" --name sketch-solver --dir "$TMP" >/dev/null 2>&1 || no "the sketch solver's file of the run can't be read: $URL"
cmp -s "$TMP/nuocad-sketch.wasm" kernel/build/sketch/nuocad-sketch.wasm || no "the checks of #$NUMBER ran on another file of the sketch solver: $URL"

echo "the checks passed already for these files, on #$NUMBER: $URL" >&2
echo "passed=true"

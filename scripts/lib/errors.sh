#!/usr/bin/env bash
# Single registry of the E_* error codes used by scripts/solidcraft-extract.sh,
# scripts/solidcraft-sync.sh and scripts/check-port-docs.sh (sourced), and mirrored
# as a TypeScript constant in scripts/count-tool-tokens.ts (diffed by check-port-docs.sh).
#
# Every code has an anchor in docs/solidcraft-porting-guide.md §13 ("Error code reference").
# Format of a failure on stderr:
#   <CODE>: <what>              (values involved, one line)
#   fix: <fix>                  (always the last line)
# Exit codes: 0 ok · 1 check failed or changes · 2 usage · 3 environment.
#
# bash 3.2 compatible: no associative arrays, no mapfile.


# code|exit|anchor|message template
# Templates use %s for the values the caller passes.
ERROR_TABLE='
E_PREREQ|3|e_prereq|missing prerequisite: %s
E_PIN_MISSING|2|e_pin_missing|no upstream pin: %s
E_TOOLCHAIN|3|e_toolchain|rustc %s installed, %s required by Cargo.toml at %s
E_ENUM_NOT_FOUND|1|e_enum_not_found|enum %s not found in %s
E_ENUM_PARSE|1|e_enum_parse|cannot parse %s: %s
E_CLI_SHAPE|1|e_cli_shape|unexpected registry shape: %s
E_COUNT_MISMATCH|1|e_count_mismatch|%s: expected %s, got %s
E_WORKTREE_EXISTS|3|e_worktree_exists|worktree path already registered: %s
E_BUILD|3|e_build|cargo build failed for %s at %s
E_UNKNOWN_ID|1|e_unknown_id|%s: unknown command id "%s" (nearest: "%s")
E_BROKEN_LINK|1|e_broken_link|%s: link target %s does not exist
E_STALE_RENDER|1|e_stale_render|rendered file is stale: %s
E_LEDGER_SCHEMA|1|e_ledger_schema|ledger invalid at %s: %s
E_FEATUREKINDS|1|e_featurekinds|companion table and ledger featureKinds differ: missing %s, extra %s
E_OVERLAY|1|e_overlay|catalogue overlay: %s
E_MANIFEST|1|e_manifest|generated manifest %s does not match ledger pin %s
E_LEDGER_DISCIPLINE|1|e_ledger_discipline|ledger row %s: %s
E_CODE_UNANCHORED|1|e_code_unanchored|error code %s has no anchor in %s
E_STALE_PIN_FACT|1|e_stale_pin_fact|%s: %s
E_UNCLASSIFIED|1|e_unclassified|%s
E_ASSET_MISSING|1|e_asset_missing|imported asset missing: %s
E_NO_API_KEY|3|e_no_api_key|ANTHROPIC_API_KEY is not set
E_AUTH|3|e_auth|authentication failed (request-id %s)
E_MODEL|2|e_model|model not found: %s (request-id %s)
E_RATE_LIMIT|3|e_rate_limit|rate limited after retries (request-id %s)
E_NETWORK|3|e_network|network error: %s
E_RECORD_CALL|1|e_record_call|%s: call %s did not do what the calls file says
E_RECORD_THUMBNAIL|1|e_record_thumbnail|%s: the gallery picture: %s
E_REPLAY_DIFFERS|1|e_replay_differs|%s: entry %s builds something else
E_AUDIO|1|e_audio|%s: the voice note was not added: %s
'

# error_lookup CODE FIELD  → prints the field (exit|anchor|template), fails when unknown.
error_lookup() {
  local code="$1" field="$2" line
  line=$(printf '%s\n' "$ERROR_TABLE" | grep "^${code}|" | head -1)
  [ -n "$line" ] || return 1
  case "$field" in
    exit) printf '%s\n' "$line" | cut -d'|' -f2 ;;
    anchor) printf '%s\n' "$line" | cut -d'|' -f3 ;;
    template) printf '%s\n' "$line" | cut -d'|' -f4- ;;
    *) return 1 ;;
  esac
}

# error_codes → every code, one per line (for check-port-docs.sh's anchor and mirror checks).
error_codes() {
  printf '%s\n' "$ERROR_TABLE" | grep '^E_' | cut -d'|' -f1
}

# fail CODE FIX VALUES...  → prints the formatted message and the fix, exits with the code's status.
# The fix is always the last line on stderr. Never prints secrets: callers pass values, not headers.
fail() {
  local code="$1" fix="$2"; shift 2
  local tmpl status
  tmpl=$(error_lookup "$code" template) || { printf 'E_INTERNAL: unknown error code %s\nfix: add it to scripts/lib/errors.sh\n' "$code" >&2; exit 3; }
  status=$(error_lookup "$code" exit)
  # shellcheck disable=SC2059
  printf "${code}: ${tmpl}\n" "$@" >&2
  printf 'see: docs/solidcraft-porting-guide.md#%s\n' "$(error_lookup "$code" anchor)" >&2
  printf 'fix: %s\n' "$fix" >&2
  exit "$status"
}

# usage_fail USAGE_TEXT [MESSAGE] → usage on stderr, exit 2.
usage_fail() {
  [ -n "${2:-}" ] && printf '%s\n' "$2" >&2
  printf '%s\n' "$1" >&2
  exit 2
}

# need_tool NAME INSTALL_HINT → E_PREREQ when NAME is not on PATH.
need_tool() {
  command -v "$1" >/dev/null 2>&1 || fail E_PREREQ "install it: $2" "$1"
}

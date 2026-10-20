---
name: solidcraft-sync
description: Weekly upstream triage for the solidcraft port. Use when asked to sync, reconcile or triage solidcraft, to move the pin, or after pulling ~/Projects/solidcraft. Runs scripts/solidcraft-sync.sh and walks the guide's §13.3 checklist; updates ledger rows in the same commit as any port.
---

# solidcraft sync

No logic lives here: the script does the comparing, this skill walks the decisions. The script
stays runnable without Claude (`scripts/solidcraft-sync.sh --help`).

## Steps

1. Run `scripts/solidcraft-sync.sh --repo ~/Projects/solidcraft` (add `--head <rev>` to compare a
   specific revision; the first run after upstream moved builds `solidcraft-cli` at the head, minutes).
   Read the stderr summary line first:
   `checked N units at <pin>..<head>: X changed, Y params-changed, W wording-only, Z skipped, P pending`.
   Exit 1 with zero units checked means no ported unit has a source; fix the ledger before triage.
2. For every item in the markdown, apply `docs/solidcraft-porting-guide.md` §13.3 in order:
   new command in scope → scope block; changed params on a ported id → a recorded compatibility
   decision (preserve, adapt, or document a breaking draft-contract change) in the row's `notes`;
   changed `FeatureKind` field → same; new oracle case → fixture with an attribution row; renamed
   id → `renames` entry; a semantic format bump → note on the affected variants.
3. Move the printed "new events" JSON into the ledger's `pending[]` unless the decision in step 2
   already clears them. Clearing an event means: the decision is in the row's `notes` and the code,
   schema or overlay reflects it.
4. For each unit you reconcile, set `lastReconciled` to the head commit's full SHA and `status` to
   `reconciled` (or keep `ported` if nothing changed). Never set it for a unit you did not look at.
5. Moving the pin, or porting units: follow §13.4 exactly and add a `CHANGELOG.md` entry with the
   solidcraft commit (full SHA) the iteration was ported from; pin, snapshot, catalogue, ledger,
   changelog and affected examples go in one commit.
6. Before committing: `bun scripts/gen-catalogue.ts`, `bun scripts/gen-ledger-units.ts`,
   `scripts/solidcraft-sync.sh --render`, then `scripts/test.sh` must pass.

## Rules

- A ported unit's ledger row changes in the same commit as its code.
- "No structural difference detected" is not "reconciled"; only a human-read diff is.
- Never re-run the sync with `--render` to silence a stale-render check without re-reading the diff.
- The script never runs `git fetch`; pull the checkout yourself and say which commit you pulled to.
  At a head other than the pin, the extractor runs `cargo fetch --locked` and builds upstream's CLI
  (third-party code, run with your rights; see the sandbox item in `TODOS.md`).

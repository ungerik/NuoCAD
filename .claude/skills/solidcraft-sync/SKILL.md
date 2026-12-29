---
name: solidcraft-sync
description: Upstream triage for the solidcraft port. Use when asked to sync, reconcile or triage solidcraft, to check what changed upstream, to move the pin, or after pulling ~/Projects/solidcraft. Runs scripts/solidcraft-sync.sh and walks the guide's §13.3 checklist; ledger edits go through scripts/ledger.ts, in the same commit as any port.
---

# solidcraft sync

The script compares; this skill walks the decisions. `docs/solidcraft-porting-guide.md` §13.2 describes the
report, §13.3 the checklist, §13.4 the pin move; `scripts/solidcraft-sync.sh --help` and
`bun scripts/ledger.ts --help` list the flags.

## Two kinds of run

- **Triage** ("what changed upstream?", "anything to port?"): steps 0–4, then the report. The repo stays
  untouched; the report ends with the offer to sync.
- **Sync** ("sync", "move the pin", "reconcile"): every step. It lands on the current branch. Asked during a
  `/ship` run, the sync gets its own commits, then the ship run resumes.

## Steps

0. **Pull.** `git -C ~/Projects/solidcraft fetch -q && git -C ~/Projects/solidcraft merge --ff-only -q`, then
   `bun install --frozen-lockfile` in a fresh workspace. Done when you can name the full SHA you pulled to.
1. **Roadmap.** `git -C ~/Projects/solidcraft diff <pin>..HEAD -- ROADMAP.md docs/roadmap-detail.md` (pin:
   `bun scripts/ledger.ts status`; guide §13.3 says what each file holds). Done when you can name each
   milestone and feature that moved and say whether it touches the scope (guide §1); an in-scope feature it
   names is a scope-block candidate for step 3.
2. **Run.** With `K=.context/sync-<head12>`: `mkdir -p $K && scripts/solidcraft-sync.sh --repo
   ~/Projects/solidcraft --keep $K > $K/report.md 2> $K/stderr.log`, in the background. The git-only
   sections reach `report.md` in seconds; the head-side build follows (minutes after upstream moved, reused by
   any later run at the same head). Read **Build inputs** while it builds: the build runs upstream's
   `build.rs` files and new crates with the user's rights, so a new build script, git-sourced crate or
   toolchain jump is a question for the user before you go on. When it exits, read the stderr summary line,
   then the catalogue diff. Done when every section of `report.md` is read. Exit 1 with zero units checked
   means no ported unit has a source: fix the ledger first.
3. **Decide.** Walk every item through §13.3 in order. A compatibility event gets the three choices
   (*preserve behaviour*, *adapt internally*, *document a breaking draft-contract change*) and one
   recommendation; a breaking change is the user's call. A ported unit's commits are read in the file's
   entry, once for all units under it. Done when every item has a decision worded for the row's `notes`, or
   is an open question in the report.
4. **UI.** When the report lists UI commits since `ui.baseline`, dispatch one subagent with the prompt
   below, then check two of its PORT verdicts against the upstream diff. Done when every commit sits in one
   bucket.
5. **Record** (sync). Through `bun scripts/ledger.ts`: `pending add $K/events.json`, then `pending clear` each
   event a decision settled; `reconcile <units> --head <sha> --repo ~/Projects/solidcraft --note "<decision>"`
   for every unit whose change you read; `advance <units> --head <sha> --repo ~/Projects/solidcraft` for the
   ported units the report did not list; `set-ui-baseline <sha>` after the UI ports. Done when `ledger.ts status` shows every ported row
   at the head and `pending` holds only open questions.
6. **Pin** (sync). Follow §13.4 exactly: it publishes `$K/head` with `--from` (no second build), sets the pin, updates
   the pin facts and adds the `CHANGELOG.md` entry with the full SHA. Set `rev` in `kernel/sketch/Cargo.toml` to that
   SHA, run `scripts/kernel/solver-source.sh` (it names a patch of `kernel/sketch/patches` that upstream has taken:
   delete the patch and its rows in `kernel/README.md` and `ATTRIBUTION.md`) and then
   `cargo update -p solidcraft-sketch` in `kernel/wasm-sketch/`. Upstream has to build with the Rust version in
   `kernel/rust-toolchain.toml`: when it asks for a later one, raise it together with `kernel/emscripten-version` and
   the base image in `kernel/Dockerfile`, as `docs/kernel-gate-km0.md` ("The toolchain") describes. The test in
   `tests/kernel-sketch-gate.test.ts` fails if the manifest names a different commit from the ledger. Run
   `scripts/kernel/lane-sketch.sh --solidcore` (needs cargo) from the repository root, or `scripts/test.sh --kernel` (which also
   needs Docker) when the toolchain moved; if its counts moved, look at each difference and write
   `scripts/kernel/sketch/expected.json` again (AGENTS.md, Testing). Commit the manifest, `Cargo.lock`, any deleted
   patch and its removed rows in `kernel/README.md` and `ATTRIBUTION.md`, any toolchain change and `expected.json` with
   the pin. Ports of upstream changes follow in their own commits, each with its test (guide §10) and its ledger rows.
7. **Verify** (sync). `scripts/test.sh` passes, and a fresh sync at the new pin reports 0 changed units.

## The report

The run's last message, in this order: the head (full SHA, version, commits since the pin); roadmap
milestones that moved; upstream architecture moves (a kernel, a crate split, a format redesign), one sentence
each with whether NuoCAD cares; changes to ported units with their decisions; new in-scope ids and oracle
cases; the UI buckets; open questions. It ends with the options: move the pin only; move the pin and port
the named changes; plan a larger slice in `docs/plans/`. Findings nobody acts on now go to a `TODOS.md`
section "Upstream changes found at `<head8>`".

## UI triage prompt

> Read-only: no edits, no `git checkout`/`restore`/`stash`. Upstream is `~/Projects/solidcraft`; the commits
> to triage are listed in `<K>/ui-commits.txt` (`ui.baseline` `<sha>` to `<head>`). NuoCAD's UI in `src/ui`
> is a React port of `crates/ui-egui`. Put every commit in one bucket: **PORT** (changes UI NuoCAD has:
> name the NuoCAD file and the change in measurable terms: sizes, colours, behaviour), **WAITS** (concerns a
> feature NuoCAD lacks: name the feature), **IRRELEVANT**. One line per commit with its short SHA, grouped by
> bucket.

## Rules

- A ported unit's ledger row changes in the same commit as its code.
- `reconciled` means a read upstream diff and a recorded decision; "no structural difference detected" is
  not one, and neither is an empty `advance`.
- A stale-render check is fixed by re-reading the diff, then `--render`.
- The script never fetches; the report names the commit you pulled to.

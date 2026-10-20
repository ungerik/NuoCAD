# Changelog

Every solidcraft port iteration names the upstream commit it was ported from (AGENTS.md), so a newer
solidcraft checkout can be compared against it: `scripts/solidcraft-sync.sh --repo ~/Projects/solidcraft`
lists what moved since the ledger pin, and the porting guide §13.3–13.4 says what to do with it.

## Unreleased: solidcraft port foundation (2026-10-19)

**solidcraft commit:** `f9342aa8b6346716f67b43a993e9026d3084142e` (2026-10-19, Cargo version 0.16.2), the
ledger pin.

Ported at this commit (ledger status `ported`, `lastReconciled` = this commit):

- commands `sketch.create`, `sketch.rectangle.two_point`, `sketch.finish`, `solid.extrude`, `solid.fillet`,
  `inspect.measure` (the pilot slice; their subsets are in the ledger notes)
- feature kinds `Sketch`, `Extrude`, `Fillet` (pilot subsets)
- oracle fixtures `tests/oracle/01-box`, `06-symmetric-extrude`, `07-fillet-all-edges`

Also in this iteration, all keyed to the same commit: the porting guide, the port ledger (167 in-scope
commands of 396, 35 feature kinds of 71), the registry and FeatureKind snapshot in `docs/generated/`, the
draft CAD interface (`spec/cad-api.ts`) and its catalogue overlay, the sync and doc-check tooling, and CI.
The pilot API carries the safeguards from the pre-merge reviews: bounded agent input (lengths, coordinates,
text), idempotent retries keyed on the whole request, SHA-256 memo keys, and a kernel that refuses every
build after a WebAssembly trap.

Still to port: every other in-scope ledger row (`not_started`). Open compatibility decision in the
ledger's `pending[]`: the symmetric-extent convention (the pilot applies the distance per side; upstream
now defaults to total distance).

Newer upstream: `3b4db52c10279251a068cfca5eb7447068bc28e7` (2026-10-19, still 0.16.2) is 22 commits past
the pin. A git-only check found no content change in the ported units: the one commit touching
`crates/engine/src/cmd/sketch.rs` rewords `sketch.drag`'s params doc, and `document.rs` and the three
oracle fixtures are unchanged. It is the next port iteration (`scripts/solidcraft-sync.sh`, then the
move-the-pin runbook, guide §13.4).

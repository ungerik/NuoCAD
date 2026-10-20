# Changelog

Every solidcraft port iteration names the upstream commit it was ported from (AGENTS.md), so a newer
solidcraft checkout can be compared against it: `scripts/solidcraft-sync.sh --repo ~/Projects/solidcraft`
lists what moved since the ledger pin, and the porting guide §13.3–13.4 says what to do with it.

## Unreleased: the CAD app, its UI ported from solidcraft (2026-10-20)

**solidcraft commit:** `e9b1a077d7e33420791791c651f2e293962a2da1` (the pin), whose `crates/ui-egui` the UI is
ported from (owner decision: port solidcraft's UI rather than design a new one; the guide's rule that the
React UI is written without reading egui code is replaced, guide §3 and §11).

`bun run dev` opens the app. It is React 19, react-three-fiber, three.js and zustand, as `docs/design.md`
names, with the CAD core in a Web Worker (`src/runtime`: OCCT and planegcs as separately loaded WASM).
- **Shell:** the app bar, the toolbar (DESIGN workspace card; SOLID and contextual SKETCH tabs; panels
  built from the registry in toolbar order with upstream's promoted buttons and full dropdowns), the browser
  tree, the command line, the timeline, the S box and the status chip. Upstream's dark and light themes come
  from `palettes.rs`, and its icons are vendored (`scripts/gen-ui-assets.ts`, ATTRIBUTION.md).
- **Viewport:** the orthographic orbit camera with Z up and the iso home view, the "fusion" mouse preset, the
  axis compass and navigation bar, the adaptive grid, the origin axes and planes, upstream's body shading
  and edge widths, hover and selection highlights, and picking (edges, then faces, then planes).
- **Commands working end to end:**
  - Create Sketch on an origin plane: the sketch faces the viewer, and the camera turns to look at it.
  - The 2-point rectangle: rubber band, snapping, Width/Height value boxes with typed and locked values, Tab
    and Enter.
  - Finish Sketch, which restores the camera.
  - Extrude (one side, reversed, symmetric) and Fillet (edges picked in the viewport), each with live preview
    in a docked dialog.
  - Measure for bodies.
  - Timeline double-click to edit an extrude or fillet (an `amend`, previewed live), Delete (a `retract`),
    and undo/redo.
- **Disabled, with the reason:** every in-scope command the core does not implement yet. Nothing in the port
  scope is hidden.

Core additions for the UI: the kernel seam's `tessellate()`, `PilotCadOps.displayBodies()`, `sketches()`,
`foldedSteps()` and `preview()` (a mutation run against a copy of the log, never an entry), and the
`Internal` error constructor. The ledger watches `crates/ui-egui/src`, `assets/styles/ui` and
`assets/icons/ui/design`, so the weekly sync reports upstream UI changes. `scripts/test.sh` gains an app
build stage.

## Unreleased: pin moved to e9b1a077 (2026-10-20)

**solidcraft commit:** `e9b1a077d7e33420791791c651f2e293962a2da1` (2026-10-20, Cargo version 0.16.2), the
new ledger pin, 139 commits past `f9342aa8` (it includes `3b4db52c`, the target the previous entry named).
No unit was newly ported; the pilot's units were re-read against this commit.

Reconciled at this commit (ledger status `reconciled`; each decision is in the row's `notes`):

- `solid.extrude`: upstream documents `distance2` as Two Sides (a second distance the other way from the
  first side, which may be through all or To Object). Preserve behaviour: the pilot keeps rejecting
  `distance2`, and the overlay's `rejectedModes` now says what it is.
- `solid.fillet`: the params doc changed only for `type: curvature`, which may now end on sloped faces.
  Preserve behaviour: the pilot ports constant radius only.
- feature kinds `Extrude` (a two-sided extrude now follows `direction`, with a format step for older
  designs) and `Sketch` (points placed by parameter expressions, a line-to-circle distance dimension):
  both changes lie outside the pilot subsets; milestone 1 ports the sketch ones.

Re-read and unchanged (status stays `ported`, `lastReconciled` moved to this commit): `sketch.create`,
`sketch.finish`, `sketch.rectangle.two_point`, `inspect.measure`, feature kind `Fillet`, and the fixtures
`tests/oracle/01-box`, `06-symmetric-extrude` and `07-fillet-all-edges`. The ledger's `source` for
`sketch.rectangle.two_point` named `sketch_create.rs`; the command lives in `sketch.rs`, so the sync now
watches the right file.

Catalogue: 396 → 401 commands. The 5 new ids (`assembly.bom`, `component.metadata`,
`component.metadata.set`, `component.relink`, `joint.sweep`) are out of scope; `assembly.` joins
`excludePrefixes`. The in-scope ids whose params changed (batched `parameters.change`, multi-feature
`timeline.suppress`/`timeline.delete`, expression-placed `sketch.point`, line-to-circle
`sketch.dimension`, loft guide rails, and others) are all `not_started`, so their units start from the
new docs. Feature kinds stay at 71; `Loft` gained `rails` and `rail_fit`. No oracle case changed.

Upstream build: `rust-version` stays 1.95; one new crate (`chardetng` 0.1.17, MIT OR Apache-2.0); a new
`crates/io/build.rs` only runs `git rev-parse HEAD`.

**Draft-contract break** (owner decision, clears the last `pending[]` event): with `extent: "symmetric"`,
`solid.extrude`'s `distance` is now the total thickness, split evenly about the sketch plane, as upstream's
default `total_distance`. The pilot read it per side before; a log written earlier builds half as thick, so
double the distance of those steps. `legacy_per_side` is not offered. Oracle case 06 now passes
`distance: 30` for its "15 mm each side", as upstream's recipe translator does. A symmetric `1e308` no longer
overflows to infinity; OCCT refuses it at once, and the kernel's guard against infinite lengths stays.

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

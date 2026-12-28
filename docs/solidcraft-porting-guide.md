# solidcraft porting guide

Deliverable D2 of `docs/plans/2026-10-18-solidcraft-port-plan.md`. Status: **complete for the
pilot scope, draft for the rest** (2026-10-19). The findings this guide rests on
(D1, a reading of upstream at the commit below) have been kept in the owner's private research
repository since 2026-12-28 (not public; ask the owner if you have no access). The guide can be
followed without them. The generated tables it links are in `docs/generated/` (D8); the ledger is
`docs/solidcraft-port-ledger.json` (D4); the interface is `spec/cad-api.ts` and `docs/cad-api.md`
(D3).

Written against solidcraft `f9342aa8b6346716f67b43a993e9026d3084142e` (2026-10-19, version 0.16.2):
receipts `path:line` and every count "at the pin" in this guide refer to that commit. The current
pin is the ledger's `pin`; `CHANGELOG.md` records each move.

Upstream's repository is https://github.com/tangency-labs/solidcraft; it was `bherbruck/solidcraft` before, and
GitHub redirects that address, so an older checkout still fetches. To switch one:
`git remote set-url origin git@github.com:tangency-labs/solidcraft.git`.

## 0. First ten minutes

Run these three commands from a clean checkout (bun ≥ 1.3, python3 ≥ 3.11, jq ≥ 1.7). The upstream extractor and the
sketch solver comparison in §13.4 (`scripts/kernel/lane-sketch.sh`) also need cargo with rustup (and Docker for
`scripts/test.sh --kernel` only when the toolchain moves).

```sh
bun install --frozen-lockfile
bun run check      # tsc over src/, spec/, tests/ and scripts/
bun run test       # vitest: twenty-six upstream oracle cases plus edge-case, replay, kernel, solver, sketch, runtime, UI and recorded-session tests
```

Direct links: the complete example on three surfaces (`docs/cad-api.md` §8, `spec/examples/plate.ts`,
`spec/examples/plate.batch.json`); a sample ledger row (§13.1); the error code reference (§13.5);
the move-the-pin runbook (§13.4); the companion feature table (§9); the command map
(`generated/solidcraft-command-map.md`).

Where to look first: `src/ops/cadops.ts` (the six pilot methods and the log verbs),
`tests/pilot.test.ts` (the oracle cases and the acceptance scenario, written as an agent would
call the ops), `src/kernel/replicad.ts` (the only file that knows OCCT), `src/sketch/planegcs.ts`
(the only file that loads the solver; `planegcs-ellipse.ts`, `planegcs-freeform.ts`, `planegcs-pattern.ts`,
`planegcs-mirror.ts` and `planegcs-arcs.ts` build its primitives for ellipses, splines, pattern relations, mirrored arcs
and arcs closing a cycle about one centre), `src/log/document.ts` (the append-only log).

**Cheat sheet, pilot subset** (solidcraft term → NuoCAD term):

| solidcraft | NuoCAD | Note |
|---|---|---|
| command `solid.extrude` | `ops.solid.extrude(params, meta)`; MCP tool `solid_extrude` | id grammar kept; method name camel-cases the part after the namespace |
| `Session::execute(id, params)` | `ops.execute(id, params, meta)` | `meta` = `intent`, `expected_revision`, `operationId`, required on every mutation |
| `Feature.id` (u64) | `stepId` (ULID string) | minted, never reused, position-independent |
| `Vec<Feature>` + undo snapshots | append-only log; `head` entries for undo | `revision` counts every append; `head` moves back on undo |
| rollback `marker` | **known mismatch**: a session-level evaluation cutoff, not a `head` move | upstream keeps amendments after the marker (`crates/engine/src/cmd/edit.rs:505-520`); a `head` move hides them |
| face name `F5:side:l1` | `(stepId, index, role)` with role `side:l1` | roles are the portable part; no geometric fallback |
| edge name `A|B~k` | role `<faceRole>|<faceRole>` (sorted) | the pilot's extrude names its 12 edges this way |
| lookup chain name → alias → nearest → stored point | exact role or **conflict** | an orphaned reference is a `conflict` with a `conflictKey`, answered by a `resolution` entry |
| `created: {points, curves, constraints, dimensions}` | same keys | returned by `sketch.rectangle.two_point` |
| radians internally, bare numbers read as degrees | degrees everywhere | the pilot has no angles yet; the rule stands |
| `direction: symmetric`, `convention: total_distance` (the default) | `extent: "symmetric"`, `distance` the total thickness | `legacy_per_side` is not offered; until 2026-10-20 the pilot read the distance per side (a recorded draft-contract break) |

## 1. Purpose, scope, and the one-sentence rule

**Port behaviour and data, not Rust.** solidcraft is the reference for *what* a basic CAD command
does, what it is called, what it takes and what it answers; NuoCAD re-implements that on its own
stack (TypeScript, replicad/OCCT, planegcs, an append-only log) and keeps tracking upstream as it
moves. No Rust is translated line by line; where maths or naming composition is adapted, §2 says
how it is recorded.

**Scope** is the ledger's `scope` block (`docs/solidcraft-port-ledger.json`), defined by category
(owner, 2026-12-04): a category is an upstream namespace, and every id in an in-scope namespace is in
scope, including the ones upstream adds later. That is 582 of upstream's 1247
command ids at `0b976da3` and 80 of its 115 `FeatureKind`
variants. In scope:

| Category | Namespaces (ids in scope) |
|---|---|
| Sketch: every primitive, construction lines, constraints, modify, 3D sketches, DXF/SVG/airfoil import and export | `sketch` 164 |
| Solid: every primitive and operation, alignment, bodies and faces | `solid` 50, `body` 8, `face` 1, `model` 7 |
| Surfaces: zero-thickness bodies, and `surface.thicken`, which makes a solid of one (owner, 2026-12-07) | `surface` 29 |
| Construction and parameters | `construct` 25, `parameters` 18, `expr` 1 |
| Components and occurrences (the base of assemblies and extensions) | `component` 40, `occurrence` 9 |
| Materials (physical: density and engineering cards) | `material` 8 |
| Mesh bodies | `mesh` 3 |
| Selection | `select` 12, `selection` 2 |
| History and workflow: timeline, folders, copy and paste, undo, repeat | `timeline` 27, `edit` 5 |
| View and browser: named views, fit, home, visibility, isolate | `view` 52, `browser` 19 |
| Inspect and analysis | `inspect` 44 |
| Intended contacts and the bill of materials, single ids from the otherwise excluded `assembly` namespace (owner, 2026-12-18: the clearance-requirements plan's Q1 takes upstream's saved contacts; 2026-12-20: plan step L5 takes `assembly.bom`) | `assembly` 4 |
| Files, recovery and part metadata | `file` 21, `doc` 5, `document` 7, `engine` 3 |
| Reference images on a plane, and tracing one into a sketch (owner, 2026-12-13); decals, images on a body's face (owner, 2026-12-14) | `canvas` 8 |
| Appearances: plain looks (a colour and an opacity) on bodies, faces and components, and their library (owner, 2026-12-20: extensions plan decisions 58 to 60; the `library.*` namespace and PBR finishes stay out) | `appearance` 10 |

Exceptions inside these namespaces sit in `scope.exclude`, each with its reason in `scope.reasons`:
freehand ink strokes, the render workspace's view commands, tabs (an open question), robot-model
exports, desktop slicers, file signing, PCB import, desktop file management, plugin import, the
two fastener analyses, and T-spline surfaces (`surface.tspline*`, freeform). Out of scope by design
(`scope.excludePrefixes`, each with a reason): freeform, sheet metal, plastics, frames and weldments, assembly
features and joints (after components), motion, explode, contact sets, configurations, drawings,
render, point clouds and scans, libraries and standard parts, generators
(pulley, shaft spline), notes, the built-in assistant's design notes, plugins, tabs, and window chrome. Every upstream namespace is in
one list or the other: `scripts/check-port-docs.sh` fails with `E_UNCLASSIFIED` on an id in
neither, so a new namespace upstream gets a decision instead of falling out of scope unseen. A
new area needs a note in `docs/design.md` and a scope-block change, never a quiet port.

**Order** (gate decision uc4c): a human-usable CAD app first, for human testing, before any AI
workflow; §16 has the roadmap. *(Amended 2026-12-20: decision 2 of `docs/plans/2026-12-20-agent-plugin.md` lifted
this gate for agent workflows so MCP/plugin work proceeds alongside the human-usable app.)*

**Who this is for**: an agent or a person porting one unit at a time. The unit of work is a ledger
row (a command id, a feature kind, a sketch module, a fixture or a skill); a port commit touches the
code, its tests, the ledger row and, if code was adapted, `ATTRIBUTION.md`, together.

## 2. Legal

### 2.1 Which licence NuoCAD takes solidcraft under

solidcraft is dual-licensed "MIT OR Apache-2.0" (`Cargo.toml:10` at the pin; `LICENSE-MIT`,
`LICENSE-APACHE`). NuoCAD takes it under the **MIT option**, because the MIT notice is all it asks
for, and MIT lets NuoCAD carry the code under its own licence (the Business Source License 1.1,
`LICENSE`) and under the commercial licences it sells; the design doc forbids strong-copyleft (AGPL) dependencies
but not permissive ones.

**`solidcore/` is not dual-licensed.** That directory, upstream's geometry kernel (the crates `cad-geom` and
`solidcore-*`), has its own `LICENSE`: Apache-2.0 alone, as a port of NVIDIA's SMLib and SM_API. There is no MIT option for
it. `crates/kernel-solidcore`, which calls it, is dual-licensed like the rest. What NuoCAD takes from `solidcore/` it takes
under Apache-2.0, which its section 4 allows in a work under other terms when the licence text travels along
(`licenses/Apache-2.0.txt`), changed files say that they were changed (the file header), and solidcore's `NOTICE` is
reproduced (`NOTICE`). *(Corrected 2026-12-27: this section said that the Apache option was never invoked, and several
headers named the MIT option for solidcore's code.)*

What that costs: keep solidcraft's copyright and permission notice with any substantial copy of
its code, and say where code was adapted. NuoCAD does both in two files that already exist:

- `NOTICE` reproduces the solidcraft MIT notice ("Copyright (c) 2026 SolidCraft contributors")
  verbatim, then solidcore's notice, and names what is not taken.
- `ATTRIBUTION.md` lists every adapted file with its upstream path and the upstream commit it was
  taken from; its table "Material from solidcore" lists what is under Apache-2.0.

### 2.2 What counts as "taken", and what does not

Three kinds of material move from solidcraft to NuoCAD, with different obligations:

| Kind | Examples | Obligation | Where recorded |
|---|---|---|---|
| **Data** | command ids, labels, tabs, panels, shortcuts, one-line params docs, `FeatureKind` names and fields, oracle recipes and expected values, goldens, crash replays | none beyond honesty; facts about a program are not the program. The notice is kept anyway because the generated files quote doc comments verbatim | `ATTRIBUTION.md` rows for `docs/generated/*` and for every fixture copied under `tests/` |
| **Behaviour re-implemented from reading** | the command → interface → tool mapping, reply shapes, the four failure outcomes, the role vocabulary of lineage names, batch rollback semantics, the hostile-params test pattern | none; this guide is the record of where the behaviour came from | the guide's section that specifies it, citing the upstream `path:line` from the investigation |
| **Code adapted verbatim or near-verbatim** | solver maths once the LM solver is ported as a second `SketchSolver`, the lineage-name composition rules if ported as code, the constructive seed, the redundancy analysis | the MIT notice travels with the file; the file carries a header comment naming the upstream path and commit; a row in `ATTRIBUTION.md` | `ATTRIBUTION.md` "Code and data adapted from SolidCraft", plus the file header |

A file header for adapted code reads:

```ts
// Adapted from solidcraft crates/sketch/src/redundancy.rs at f9342aa8b6346716f67b43a993e9026d3084142e
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
```

and one for code from upstream's `solidcore/` directory (§2.1), which also gets a row in "Material from solidcore":

```ts
// Ported from solidcraft's solidcore at 0b976da3 (Apache-2.0, rewritten here in TypeScript; see NOTICE and
// ATTRIBUTION.md): solidcore/crates/solidcore-kernel/src/geom/datum.rs.
```

The marker string `Adapted from solidcraft` is what the attribution checker (a `TODOS.md` item,
still open: the first adapted file, `src/sketch/curves.ts`, landed 2026-11-18 with the marker and its
`ATTRIBUTION.md` row, before any automated checker existed) greps for and
cross-checks against `ATTRIBUTION.md`.

### 2.3 solidcraft's own adapted material

solidcraft itself adapted code and assets from sibling projects and vendors third-party crates
(its `ATTRIBUTION.md`, 488 lines at the pin, sections "Code adapted from sibling projects",
"Vendored third-party code", "File-format crates", "FreeCAD and Rhino import library"). Rules:

- Before adapting a solidcraft file, check its path against solidcraft's `ATTRIBUTION.md`. If the
  file is listed there as adapted from CADCraft, GridCraft, VectorCraft or PhotoCraft, the
  original project's licence and notice apply as well; record the chain (NuoCAD ← solidcraft ←
  origin) in NuoCAD's `ATTRIBUTION.md` row.
- The vendored `truck-*` and `matext4cgmath` crates (Apache-2.0, RICOS) and the vendored
  `egui-wgpu` are never taken: NuoCAD's kernel is replicad/OCCT and its UI is React.
- `cadmpeg` (Apache-2.0), which solidcraft links for FreeCAD and Rhino file import, is not taken;
  FreeCAD and Rhino import are out of scope.

### 2.4 FreeCAD and the oracle numbers

solidcraft produces 21 of its 83 oracle `expected.json` files with FreeCAD run as a separate
program (`tools/freecad-oracle/run.sh`), never linked, and its agent rules forbid reading FreeCAD
or OpenCASCADE sources. NuoCAD copies those `expected.json` files as test data with their
`"source": "freecad 1.1.4"` field intact. The numbers are measurements, not code; FreeCAD's LGPL
does not attach to a volume in mm³. NuoCAD does not run, link or read FreeCAD either; its
reference values come from the copied files and from analytic cases.

### 2.5 The no-Autodesk-assets rule

solidcraft follows the Fusion idiom (tabs SOLID / SKETCH / SURFACE / SHEET METAL / PLASTIC,
panels CREATE / MODIFY / CONSTRUCT / INSPECT, command names Press Pull, Hole, Thread, Shell, Rib,
Boss, Lip, Snap Fit) under a mandatory policy: "no Autodesk iconography, images, artwork, fonts,
templates, materials or help text … Screenshots of Autodesk software are never committed"
(solidcraft `ATTRIBUTION.md:7-9`), widened in its agent rules to every commercial CAD product and
to driving Fusion, SolidWorks or Onshape to produce test data. NuoCAD inherits the idiom and the
policy as written in `ATTRIBUTION.md` and `NOTICE`. Idiom means names and arrangement; it never
means an asset.

### 2.6 What never to copy

- Icon artwork under upstream's brand licence (`LICENSE-BRAND`, since 2026-11-10: the masters in
  `crates/look/icons/design/svg` whose `ATTRIBUTION.md` row names it; its §3a needs the maintainers'
  written permission to use them in another program). `scripts/gen-ui-assets.ts` vendors only
  masters published under MIT OR Apache-2.0: the pin's where their row says so, else the copy from
  before the brand licence (§5 keeps earlier versions under their licences;
  `src/ui/assets/icons/SOURCE.md`). Where an in-scope command's master is left out, NuoCAD draws its
  own in `src/ui/assets/icons-nuocad`, without looking at the brand-licensed drawing (its README). Branding (`assets/branding`, `assets/icons/app`), screenshots
  (`docs/screenshots`). Fonts other than the IBM Plex faces upstream's UI renders with, which
  are under their own SIL Open Font License 1.1, not SolidCraft's (NuoCAD vendored them from
  `crates/look/fonts` until 2026-12-21; it now uses T3 Code's font stack with Inter, `NOTICE`), localisation files (`assets/locales/*.json`; the English labels in the registry are the command
  map, the catalogues are not needed), branding (`assets/branding`).
- Help text and descriptions that solidcraft itself took from elsewhere. If a doc comment or
  skill paragraph in solidcraft reads like a vendor's help page, do not reuse the wording; write
  NuoCAD's own.
- solidcraft's Agent Skills' *text*. The discipline (plan as numbers, batch per stage, measure
  after every stage, traps lists) is re-authored against NuoCAD's tools (§12); the files are not
  copied.
- Anything from `vendor/`.

### 2.7 Checklist for a port commit

1. The ledger row for the unit is updated in the same commit (`status`, `target`, `lastReconciled`).
2. If any code was adapted: file header per §2.2, a row in `ATTRIBUTION.md`, the chain per §2.3.
3. If any fixture was copied from `tests/oracle` or `tests/robustness`: a row in `ATTRIBUTION.md`
   naming the case folder and commit; `source` fields in `expected.json` left intact.
4. If the unit is a command: its entry in `docs/cad-catalogue.overlay.json` gets an authored `paramsSchema`
   (and `"authored": true`, which `gen-catalogue.ts` keeps) naming exactly the keys the command takes, with
   their types, units, ranges, defaults and which go together, each with a `description`, and a `summary` (one
   sentence): `describe_command` shows both to agents. Then `bun scripts/gen-catalogue.ts` re-renders
   `docs/generated/cad-tools.md` and `src/runtime/generated/command-docs.json`, and its `--check` fails while either is missing.
   A command defined in the registry (§4 rule 4) gets no authored schema: `gen-catalogue.ts` writes its entry from the
   definition (`"registry": true`, `"authored": false`). One implemented by hand whose params `src/ops` checks with the
   schema builder (`CODE_SCHEMAS` in `gen-catalogue.ts`: three `appearance.*` commands, the six that change materials and masses,
   the two that change intended contacts and the five that change the section view or saved sections) gets its
   `paramsSchema` from there and needs only the `summary`.
   `tests/params-schema.test.ts` fails a sketch command the ledger shows `ported` or `reconciled` without one,
   checks the schema's keys against the command's, and validates every call the recorded sessions and oracle
   cases make; `tests/hostile-params.test.ts` sends upstream's hostile values to every command with a schema. A
   sketch command also adds a call that lands to `SEEDS` in `tests/hostile-params.test.ts`, so the hostile
   values reach its own checks.
   `tests/command-docs.test.ts` fails a command with a param of no type or no explanation.
   `tests/command-docs-recorded.test.ts` sends a recorded call of every command implemented by hand again, one param
   changed at a time, and fails where the command takes what its schema excludes; a command no recorded log holds goes
   into `tests/command-docs-unrecorded.ts`, with calls of its own in `CASES` of `tests/command-docs.test.ts`.
5. No file from the §2.6 list.
6. If the unit is a feature solidcraft's design files hold, its converter in `src/solidcraft/features.ts`, so that opening a
   `.sc` file takes the feature over (`docs/plans/2026-12-28-solidcraft-files.md`).

## 3. Layer map

Rust crate → TypeScript home. The npm scope `@<org>` is a placeholder: no identifier carries the
product name while a rename is under consideration (gate uc5a). Line counts are at the pin.

| Upstream crate | Lines | NuoCAD | How |
|---|---|---|---|
| `geom` (vectors, planes, frames, meshes) | 14k | `@<org>/geom` | re-implemented; TypeScript has no `Vec3` to inherit, so a small module of tuples and frames (`src/geom/` today: types, vectors, frames, polygons) |
| `sketch` (model, constraints, LM solver, profiles, links, offsets, text) | 21.6k | `@<org>/sketch` | model and vocabulary ported (`src/sketch/model.ts`); solver behind the `SketchSolver` seam, planegcs first (`src/sketch/planegcs.ts`), the LM solver later as a second implementation (§8) |
| `kernel` (B-rep over truck) | 85k | `GeometryKernel` interface over replicad/OCCT (`src/kernel/replicad.ts`) | an adapter, not a port; upstream's free functions become the seam's methods (`docs/cad-api.md` §7) |
| `doc` (parameters, timeline, evaluation, naming) | 45k | NuoCAD log entries + replay (`src/log/document.ts`, `src/ops/replay.ts`) | a translation: features become `op` entries, amendments `amend`, deletion `retract`, undo of the last entry a `head` move; the rollback marker is a **known mismatch** (§0, §15); naming becomes roles on `(stepId, index, role)` (§6); evaluation becomes dependency-ordered replay with a memo (§7) |
| `io` (JSON designs, STEP/STL/3MF/OBJ/IGES/glTF, FreeCAD/Rhino) | 10.8k | OCCT readers/writers through replicad + own mesh writers; **imported assets are immutable**: an import op records the asset's content hash and the asset travels with the log in a container of log + blobs (upstream's design container does the same, `docs/design-container.md:17`); a missing asset is `E_ASSET_MISSING`, never a silent re-read of a path | FreeCAD/Rhino import, IGES, glTF export out of scope; glTF import came with mesh bodies (`src/mesh/read/`, 2026-12-20) |
| `engine/cmd/*` (396 command specs at the first pin, 1247 at 0b976da3) | 89k | `CadOps` interface + command catalogue (`spec/cad-api.ts`, `spec/cad-catalogue.generated.ts`, the overlay) | ids, params names, reply fields and preconditions ported as the contract; `run` bodies re-implemented per unit |
| `engine` (session, undo, selection, crash, control) | – | `src/ops/cadops.ts`; selection is UI state, not log state | undo snapshots → `head` entries; the control protocol's lessons → §12 |
| `mcp` (15 tools) | 2.8k | Generic MCP tools (`src/mcp/`, `nuocad/mcp`, `nuocad/mcp/server`, `nuocad-mcp`; `docs/cad-api.md` §6, `docs/library.md`) | built in stage 4 (`docs/plans/2026-11-22-mcp-library.md`): a small set of generic tools (`read`, `execute`, `batch`, `list_commands`, `describe_command`, `get_state`, `get_history`, `get_operation`, `amend`, `retract`, `resolve`, `file`, `external`, plus view/app tools `screenshot`, `view`, `show_design`, `user`, `ui`, `pending`, `cancel`, `running`) rather than one tool per catalogue entry |
| `ui-egui` (egui front end) | 97.7k | React UI in `src/ui` (React, react-three-fiber, three.js, zustand) over the CAD runtime worker (`src/runtime`) | **ported** (owner decision 2026-10-20): the egui source is read for layout, measurements, colours and interaction behaviour, which are re-implemented in React with `path:line` receipts in each component; no Rust is translated. Since the shell redesign (owner decision 2026-12-07) also `crates/ui-kit`, `crates/theme` and `crates/look`: theme tokens are generated from `crates/theme/src/palettes.rs` by `scripts/gen-theme-tokens.ts`; the icon masters are vendored by `scripts/gen-ui-assets.ts` (§11). Since 2026-12-21 (owner decision 1 of `docs/plans/2026-12-21-t3-ui-stack-and-themes.md`) the interface's styling, colours and typography follow T3 Code's Tailwind v4 and Base UI stack and its theme engine instead; layout, sizes, icons and interaction behaviour still come from upstream, and the CAD colours (`src/ui/theme.ts`) start from upstream's tokens: selection, axis and sketch colours stay upstream's unless a theme's `cad` section overrides them, while the viewport background and accents are tuned to the active theme (decision 2) |
| `render`, `gpu` | 11.9k | browser WebGL/WebGPU through the UI stack | not ported |
| tests (`tests/oracle`, action matrix, robustness, crash replays) | – | vitest fixtures (`tests/`) | recipes and expected values copied as data (§10) |
| `skills/` | – | re-authored Agent Skills against NuoCAD's tools (§12) | discipline kept, text rewritten |
| `xtask`, packaging, locales, vendor | – | – | not ported (§2.6) |

## 4. Command → interface → MCP mapping rules

1. **The id grammar is kept.** `<namespace>.<name>[.<variant>]`, every segment `[a-z0-9_]+`, is
   NuoCAD's canonical id. `upstreamId` and `canonicalId` are separate fields in the catalogue so a
   deliberate divergence is a mapping change, not a rename; they are equal today. The tooling still
   assumes equality (`check-port-docs.sh` checks `canonicalId` against the upstream union,
   `gen-catalogue.ts` derives `method` and `toolName` from the upstream id), so the first divergence
   also adds a canonical id union to the generator. Upstream's own registry is looser: since
   2026-11-21 (#19461) it holds two camelCase ids, `ui.appBarCustomize` and `ui.appBarReset`. The
   extractor accepts a camelCase segment after the namespace so the catalogue stays complete; such an
   id needs a lowercase canonical id before it can come into scope.
2. **Method = id camel-cased after the namespace.** `solid.extrude` → `ops.solid.extrude(params,
   meta)`; `sketch.rectangle.two_point` → `ops.sketch.rectangleTwoPoint`. One nested interface per
   upstream namespace with an in-scope id (twenty-seven in the catalogue; `docs/cad-api.md` §1). Ids without a typed
   method go through `ops.execute(id, params, meta)`; ids with one may still be called through it.
   A read-only command of the registry goes through `ops.read(id, params)` instead, without `meta`
   (`execute` refuses a read).
3. **MCP tools are generic over command ids (`docs/cad-api.md` §6).** Agents call `execute`, `read`, `batch`, `file`,
   or `external` with the dotted command id (`"solid.extrude"`, `"inspect.measure"`), plus dedicated view and app tools
   (`screenshot`, `view`, `show_design`, `user`, `ui`). The overlay still retains a legacy underscored `toolName`
   (`solid_extrude`, `sketch_rectangle_two_point`) per entry for `scripts/count-tool-tokens.ts`.
4. **Params keep upstream's names and become typed objects.** `p0`, `p1`, `distance`, `radius`,
   `edges`, `sketch`, `name`, `expected_revision`… Expression strings stay strings (`Expr = number |
   string`). The contract is the overlay's `paramsSchema`, which `describe_command` answers with; upstream's
   one-line `params` doc is documentation and the source of the draft schema until a unit authors the real one. A command
   defined in the registry (`src/ops/commands/`, one file per command: id, effects, params and result
   schemas, variants, and the function that answers it) has its schemas, `effects` and variants
   generated into the overlay from that definition (`"registry": true`); a new definition's params
   are validated against the schema and never by hand (the four stage 1 reads keep the checks they had,
   `ownChecks`, until stage 2). Port a new read into the registry; the mutating commands
   move there in stage 2 of `docs/plans/2026-11-21-agent-interface.md`.
5. **Replies keep upstream's field names** (`feature`, `name`, `created_bodies`, `changed_bodies`,
   `removed_bodies`, `created.{points, curves, constraints, dimensions}`) and add NuoCAD's
   `revision`, `head`, `operationId`, `faces[]`/`edges[]` by role, `evaluation`, `warnings[]`.
6. **Every mutation takes `intent`, `expected_revision` (required) and `operationId`.** Reads take
   nothing extra and append nothing.
7. **Preconditions are `Disabled` errors naming the command that satisfies them**, not booleans.
   Upstream's `enabled` snapshot in the registry (evaluated on an empty session, 320 of 1247 false at `0b976da3`)
   is never the contract.
8. **Effects are declared, not discovered.** `read-only | mutating | file-io | external` in the
   overlay; `batchable` = mutating minus history, cutoff, camera and lifecycle commands (`edit.*`,
   `view.*`, `file.new`, `timeline.roll_to|rollback|compute_all`); MCP annotations follow (`docs/cad-api.md` §6).
9. **Supported variants and rejected modes are stated per command** in the overlay, so a client
   learns `file.export` has no URDF and `solid.fillet` takes no point picks from the catalogue,
   not from an error.
10. **Selections are references, never points.** Upstream's `[x,y,z]` picks and `{body, index}`
    become `(stepId, index, role?)` (§6). A command whose upstream params are only picks gets a
    reference-taking shape in NuoCAD.
11. **NuoCAD's own commands** (ids upstream does not have; the first is `solid.engrave`, 2026-12-13; the first read is
    `sketch.sweep`, 2026-12-18) follow rules 1–6. The catalogue overlay and the UI's generated command list come from
    upstream's registry, so they cannot hold them. Mutating own commands not yet in the command registry (`solid.engrave`)
    are implemented as the other mutating commands are (`src/ops/cadops.ts` `KEYS`, `paramsError`, `execute`;
    `src/ops/replay.ts` `runStep`), with `src/ops/own-commands.ts` holding their toolbar label, tab, panel, icon
    (`src/ui/commands.ts` places them after the upstream command named, drawn in `src/ui/assets/icons-nuocad`), summary
    and params JSON Schema (`src/runtime/commands.ts`). Registry own commands (`sketch.sweep`) are defined in
    `src/ops/commands/` with `own: true` on `CommandDef` and publish their summary and params/result schemas straight
    from the registry; one with a place in the toolbar (`inspect.compare_designs`, 2026-12-25) also has an entry in
    `src/ops/own-commands.ts`, without a params schema. Every own command's id is listed in
    `scripts/port-docs-allowlist.txt` so the docs may name it; it has no ledger row and no `featureKinds` entry, and its
    tests fail if upstream's extracted command list later gains the id (the port then follows upstream's command instead).

## 5. Unit conventions

NuoCAD stores and exchanges **millimetres and degrees everywhere** (design.md; gate d4a), with no
radians exception, the camera included. solidcraft is mm and **radians internally**, reads bare
numbers in params as degrees, and returns some angles in radians. The adapters convert at the
boundary; nothing above the kernel adapter or the upstream-compatibility layer ever sees a radian.

Every angle-bearing parameter in scope at the pin [measured over the registry's params docs]:

| Command | Parameter(s) | Upstream unit | NuoCAD |
|---|---|---|---|
| `sketch.arc.center_point` | `sweep` | signed degrees | degrees |
| `sketch.polygon.inscribed`, `sketch.polygon.circumscribed` | `angle` | degrees | degrees |
| `sketch.text` | `angle` | degrees | degrees |
| `sketch.chamfer.distance_angle` | `angle` | degrees from `a` | degrees |
| `sketch.move` | `angle` | degrees | degrees |
| `sketch.pattern.circular` | `angle` (total, default 360) | degrees | degrees |
| `sketch.auto_constrain` | `angle_tolerance` (default 1) | degrees | degrees |
| `sketch.dimension` | `type: angle`, `value` | design units (bare number) | degrees |
| `solid.extrude` | `taper` | angle expr | degrees |
| `solid.revolve` | `angle` (default 360), `angle2` | expr, degrees | degrees |
| `solid.chamfer` | `angle` | expr | degrees |
| `solid.draft` | `angle` | expr | degrees |
| `solid.move` | `angle` | expr | degrees |
| `occurrence.move` | `angle`, `to.angle` | **radians** (a bare number, answered with `angle_note`) | degrees; `"0.5 rad"` still reads as radians |
| `solid.pattern.circular` | `angle` (default 360) | degrees | degrees |
| `solid.fillet` | `fit: taper` (a mode, no angle) | – | – |
| `construct.plane.at_angle` | `angle` | expr | degrees (a number or an expression) |
| `construct.plane.tangent` | `angle` (with `reference`, default 0) | expr | degrees (a number or an expression) |
| `view.apply` | `camera.yaw`, `camera.pitch`, `camera.fov` | **radians** (`view.apply` params doc) | degrees; the adapter converts |
| `view.navigate` | `degrees` (0..180, default 90) | degrees | degrees |
| `expr.evaluate` | result `value` for `kind: angle` | **radians** (`→ ok, value (mm/rad)`) | degrees in `ExpressionEvaluator.evaluate`'s result, with `unit: "deg"` |
| `parameters.change` | `unit: deg|rad` | either | `deg` only; `rad` is a rejected mode |
| `timeline.edit` | `set: {"angle": "90 deg"}` | expression with unit | degrees |

Lengths: mm on both sides; `parameters.change`'s `cm|m|in|ft` are rejected modes (conversion is
the client's). Dimensionless values pass through. The mm-N-MPa set for evaluations is design.md's.

## 6. Entity references

The vocabulary below is what the pilot settled; the open points are listed at the end of the section and in §15.

- A reference is `{ step, index?, role? }`. The pilot resolves by `role` when given, else by `index`.
  Roles are what survive a replay: indices are stable only for one build.
- **Roles an extrude exposes** (`src/kernel/replicad.ts`, `extrudeTopology`): faces `top` (the cap whose
  outward normal is the sketch normal), `bottom` (the cap facing the other way; a positive extent starts `bottom` on
  the sketch plane, a negative one `top`, a symmetric one neither), `side:<curveId>` (the wall
  grown from that profile curve); edges `<roleA>|<roleB>` with the two face roles sorted, so the
  vertical edge between `side:l1` and `side:l2` is `side:l1|side:l2` and a top rim edge is
  `side:l1|top`. Upstream's cap rule (`start|top|bottom` chosen by cap height,
  `crates/doc/src/lineage.rs:414-425`) is **not** adopted yet: the pilot has two cap roles. Decide
  when the extent variants (to-object, two-sided) are ported.
- **Corners** (2026-11-19, owner decision): an extrude names a vertex by the roles of the faces that meet there,
  sorted and joined with `|` as an edge's are, so the top corner between `side:l1` and `side:l2` is
  `side:l1|side:l2|top` (`Topology.vertices`); a fillet's and a boolean's corners are named the same way from their
  faces' roles (below).
- **Roles a surface extrude and a thicken expose** (2026-12-07, `GeometryKernel.extrudeSheet` and `thicken` in
  `src/kernel/types.ts`): a surface extrude's walls are `side:<curveId>`, an edge two walls share `<roleA>|<roleB>`, a
  closed wall's seam `seam:<role>`, and an open edge its wall's role with `bottom` (the start plane), `top` (the far plane)
  or `end` (a chain's end), sorted and joined with `|`; `#2`, `#3`… in position order where a role repeats (an
  ellipse's quarters are `side:e1` to `side:e1#4`). A thicken's skin on the side a surface face R's normal points to
  keeps R, the other skin is `opposite:R`, and the wall on an open edge E is `wall:E`. Since 2026-12-20 a reference
  takes these roles (below).
- **Roles the surface tools, revolve, sweep and loft expose** (2026-12-20, slices T1 to T5 of
  `docs/plans/2026-12-07-surfaces.md`; `src/kernel/types.ts`): a stitched face keeps its role qualified by the step
  that made it (`<step>:side:l1`); an offset face keeps the role of the face it is the offset of; a patch of sketch
  regions is `patch` (`patch#2`…) with edges `patch|side:<curveId>`; an edge an unstitch opens is `open:<face>` on each
  side, as is an open edge of an imported shell (`open:f1`, `open:f1#2`); a trim's cut edge is `trim:<face>`, an
  extension's strip `extend:<edge>`, an untrim's rebuilt edge `untrim:<face>`; a revolve's, sweep's or loft's faces are
  `side:<curveId>` (along a path of several curves numbered by position, `side:c1#2`), `start` and `end` (a
  `solid.sweep`'s also `mitre`, as a pipe's, since 2026-12-25), a full turn's
  seam edges `seam:<face>`, and a sheet's open edges `<face>|start`, `<face>|end` and `<face>|rim` (`rim#2`…); a ruled
  strip is `ruled(<edge>)`, a blend `blend`, a boundary patch `boundary` with edges `boundary|side:<curveId>` or
  `boundary|u1`, a surface fillet's round `blend(<a's face>|<b's face>)` and a surface chamfer's bevel
  `chamfer(<a's face>|<b's face>)`; a fair keeps every role. Faces and edges of these steps, and of a surface extrude
  and a thicken, are references as an extrude's are (`NAMED_STEPS` in `src/ops/cadops.ts`).
- **Reference geometry** (`sketch.project`, `sketch.intersect`, `sketch.include_3d`; `src/ops/links.ts`): a model
  source is an extrude's `{edge|face|vertex: {step, role}}` or any step's `{body: {step}}`, an earlier sketch's
  `{sketch, curve}` or `{sketch, point}`; the origin, its axes and planes need no step. A face, edge or corner whose
  role holds a number by position (`face:<k>`, `edge:<k>`, alone or inside another role, with any `#n`), which an amend
  of an earlier step moves, is refused (`BadParams`, 2026-11-21) as a source, as a sketch's face, as a fillet's edge and
  as a rebind of any of them. Upstream's point-in-space lookup is not ported. A source whose step left the path, whose
  role is gone, or which a step between its producer and the projection took off the body (a fillet that rounded the
  edge away; a live call is refused, saying so) makes the projecting step a `conflict` keyed `owner:producer:role` (a
  sketch curve's role is its curve id), answered by a rebind to the same kind of source or a retract, as a fillet's is.
  An amend of the step gives each link the id of the earlier link with the same source, so a later Break Link by id
  still finds its link. Geometry that no longer follows its source (made with `projection_link: false`, held by a
  `sketch.project` with `frozen: true`, or whose every link a later Break Link on the path frees) keeps what its step
  recorded when the source goes, with no conflict; should
  that Break Link not succeed on replay, the step is the conflict, skip or failure it would have been. A step that reads
  a body reads it as it stood at the step's own place in the log, even when replay runs the step later. A sketch on a
  face is `plane: {face: {step, role}}` on `sketch.create`, the same rule for its conflict: a face picked by index is
  recorded by its role, `flip` is refused (by the call and on replay), and an amend of the sketch's `plane` or `flip` is
  checked and tried as `sketch.redefine` is (the face on a body built before the sketch, every step of the sketch that
  built still building there).
- **Roles a boolean exposes** (2026-12-13; `solid.combine` and an extrude's join, cut or intersect;
  `GeometryKernel.boolean`): each result face keeps the role of the operand face it came from (OCCT's face history after
  `SimplifyResult`), as upstream's `F<feature>:<role>` keeps a face's first name through later booleans. Replay
  qualifies an operand's roles with its body's maker step, `<makerStep>:<role>` (a role already qualified stays: one
  that starts with a step id of the log and a colon, so a log written by hand with short ids works too), and names an
  extrude's tool faces by the body they land on and the extrude, `<makerStep>:<extrudeStep>:<role>`: a boss joined onto
  a plate has `<plate>:<boss>:top` and `<plate>:<boss>:side:c1` and `<plate>:top` for the plate's face around it, so no
  later boolean can give a tool face the name of one of the body's own (upstream `F<feature>:<role>`; NuoCAD adds the
  body, so a cut across two bodies names each pocket apart). Duplicate roles are numbered `#2`, `#3` by position, edges
  and corners named from the face roles as an extrude's are. A step that changed several bodies (a cut across two)
  exposes all their faces, edges and corners in one numbering, the primary body's first (`StepResult.bodies` gives each
  body's part and maker); a reference reaches the body whose part holds it. A body is known by its maker (the step that made it; a pattern's copy by the step and its place, below): a
  combine's `target` and `tools` and an extrude's `targets` are recorded by maker (`decided`), so renaming the body keeps
  them, and a body step's memo entry is keyed by makers, so a rename rebuilds nothing. Only an extrude that makes a body
  takes a `name` (New Body, or a join with nothing to join); Edit Extrude switching to New Body mints one, switching
  away drops it. A body a boolean consumed is gone: a fillet of its edges by its own steps fails naming the step that removed
  it; name the edges of the boolean's step instead. Faces, edges and corners of a `solid.combine` step are references
  as an extrude's are.
- **Roles a fillet exposes** (2026-12-13; `GeometryKernel.fillet` with `FilletNames`, from OCCT's
  `BRepFilletAPI_MakeFillet` history): a face the fillet trims or leaves keeps its role, a round is
  `<filletStep>:blend(<edgeRole>)` after the edge it replaced (upstream `F<feature>:blend(<edge>)`), and a corner patch
  where rounds meet is `<filletStep>:blend(<cornerRole>)` after its corner (upstream names it after one of the edges
  it joins, with the others as aliases; NuoCAD has no aliases). A face the history does not explain is `face:<k>`, which
  references refuse. The round's role is qualified by the fillet's step, so a later boolean keeps it as it is. Faces,
  edges and corners of a `solid.fillet` step are references as an extrude's are. Since 2026-12-23 OCCT's answer is checked
  (`filletedShape` in `src/kernel/replicad.ts`), because it reports success on a body with a hole dropped or with no
  volume: a hole or pocket the round runs over is taken out, the body rounded and the hole cut again, its names kept; what
  would lose a boss or run a round through something else fails, naming the edge. What is left of a round on top of an
  island in a pocket, and each piece of a pocket's face the round cuts in several, adds the faces it ends at to its name,
  `<role>@<faceRole>+<faceRole>`; where several pieces end at the same faces it is `<role>@face:<k>`, which references
  refuse (2026-12-24). **A split** (2026-12-25; `GeometryKernel.split`)
  names a face along its cut `<splitStep>:cut`: `cut(2)` by the second of several planes, `cut(<role>)` by that face of a
  body, `cut(<curveId>)` by a curve; every other face keeps its role, on whichever piece it is. The body split keeps its
  maker and is the split's body; every further piece is the body of a `solid.split_piece` step (NuoCAD's own), which is
  its maker and names its faces: a role there that already holds a step gets the piece's in front, as a copy's does, so
  the cut is `<pieceStep>:<splitStep>:cut`. The split records its pieces (`decided.pieces`) and finds them again in
  replay by their faces, their side of the cuts and their place. **A full round** (2026-12-25; `GeometryKernel.fullRound`) names its half round
  `<filletStep>:blend(<endRole>)` after the end it took the place of; every other face keeps its role. **A chamfer** (2026-12-22;
  `GeometryKernel.chamfer`, `BRepFilletAPI_MakeChamfer`) names its bevels and corner patches the same way (since
  2026-12-25 three bevels at a corner run to a point by default and leave no patch; `corner: chamfer` cuts one), and gives
  every edge of a picked edge's tangent chain a bevel named after that edge. **A shell** (2026-12-23;
  `GeometryKernel.shell`) names the inner side of a wall `<shellStep>:inner(<role>)` after its outer face (upstream
  `inner:<face>`), and the rim round an opening keeps the opened face's role, `#2`, `#3` where it falls into parts. Where the
  opened face runs smoothly into a wall, the strip that ends the wall is `<shellStep>:opening(<role>)`.
- **A construction plane exposes one role, `plane`** (2026-12-22; `src/ops/constructplane.ts`). A sketch's `plane` and
  another plane's `base` name it by its bare step id. When it is gone, the step that names it is a `conflict` keyed
  `owner:<plane step>:plane`, answered by another construction plane, a flat face or a retract. A plane measured from a face,
  edge or corner refers to it by step and role, as above, in its own component only. A construction axis exposes `axis` and
  a construction point `point` the same way (2026-12-27; `src/ops/construct.ts`): `{axis: <step id>}` and
  `{construct_point: <step id>}` name them, a conflict on one is answered by another of its kind. A revolve and a circular pattern name their axis, and a
  mirror its plane, the same way (`bodyDatum`, `src/ops/bodyMotion.ts`), in the step's own component only. A revolve reads
  the axis without its `reverse`, as upstream does.
- **Roles a move, a copy and a mirror expose** (2026-12-22; `src/ops/bodyMotion.ts`, `Replayer.runMotion`): a body moved
  in place keeps its identity (its maker step) and every name, as upstream's does. The step exposes the moved body's
  roles as they are, and the steps before it are read through the move: replay keeps each body's motions in log order,
  and a reference to an earlier step (`builtAt`) has its points, planes and axes carried by the motions made since that
  step and before the reading one, so a sketch on `{step: <extrude>, role: "top"}` lands on the face where it is now,
  and one made before the move stays where it was. A step that moves several bodies qualifies each one's roles by its
  maker, as a boolean's operands are. Which form a move gave a body's names when it landed holds when an amend changes its
  bodies: `decided.bare`, recorded only where the body list no longer says it, is the maker of the body whose names stay
  plain, or null for none. A picture placed on a face of the body, or on a plane offset from one, goes along with a move
  in place. A copy is a body made by the copying step (one step per copy): a role of the
  body's own stays (`top`), one that already holds a step is prefixed with the copy's (`<copyStep>:<makerStep>:<role>`),
  so joining a copy to its source never meets two faces of one name. `solid.mirror` with `combine` prefixes every role
  of the image with the mirror's step and joins the image as a boolean does. Bodies are recorded by maker (`decided.bodies`),
  a move's component placements as `decided.frames` (and a copy's as `decided.copy_frame`), so neither a rename nor
  a component moved later changes what the step did.
- **Roles a pattern's copies expose** (2026-12-25; `src/ops/bodyPattern.ts`, `Replayer.runPattern`): one step makes every
  copy, since its count may follow a parameter, so a copy's maker is not a step id but the step and the copy's place:
  `<step>~3` the third along direction 1, `<step>~3.2` the second along direction 2 beside it, `<step>~3~2` the third copy
  of the pattern's second body (`decided.numbers` keeps those numbers when the list changes). A copy's faces are
  `{step: <pattern>, role: "<step>~3:<role>"}`, so another count, spacing or skip moves no name to another copy; a copy
  that is gone makes the reference a conflict, and it resolves again when the copy is back. `makerStep(maker)`
  (`src/ops/roles.ts`) is the step of a maker: whatever looks a maker up among the steps goes through it. A joined group
  keeps the maker and the names of the first original in it, the copies' faces in it `<step>~3:<role>`.
  A pattern of features puts the feature's step in too: `<body maker>:<step>~3:<feature step>:<role>`.
- **A step as its bodies** (2026-12-25; `src/ops/featureBodies.ts`, `docs/plans/2026-12-25-step-bodies.md`): beside a
  list of bodies, `target_features`, `tool_features` and `body_features` list step ids, each standing for every body the
  step made or changed that stands where the listing step runs (upstream's features by number or name). They are worked
  out at each rebuild, not recorded. A deleted, failed or empty step is a warning, not a conflict, and a step with nothing
  left to take fails. Every tool with `targets` in the table of §9 takes `target_features`, except the basic solids; the
  hole and NuoCAD's own `solid.engrave` take `targets` but no `target_features`. Steps an owner generates later (an
  import's new part) are folded in before the first step that lists their owner (`src/log/stepOrder.ts`).
- **No geometric fallback, measured.** A reference whose role does not exist on the producer at
  call time is refused with `UnresolvedReference` and the list of roles that do exist (nothing is
  appended). A reference that stops resolving on replay (the producer was retracted, or an
  amendment removed the role) becomes a `conflict` on the owning step: `reason: "orphan"`,
  `conflictKey = owner:producer:role`, `phrase` = the owner's `intent`, `candidates` = the roles the
  producer exposes now. The step stays `conflict`, its body is not produced, `get_state` lists it,
  and every later mutation carries it as a warning until a `resolution` entry answers it. A producer
  that is still on the path but did not build (its own evaluation failed) orphans nothing: its
  dependents are `skipped` and come back when it is repaired. The same rules hold for `{all: step}`
  fillets, whose one reference is the producing step.
- **Resolutions are entries**: `{ rebind: ref }` or `{ retract: true }`, keyed by `conflictKey`,
  latest on the path wins. A rebind may name a producer that sits **later** on the path than the
  consumer (the repair "retract the extrude, extrude again, point the fillet at the new one"): the
  replayer defers a step until its declared producers have run (`Replayer.producersOf`). A step that reads or changes
  bodies also waits for earlier steps still waiting to change bodies or place another copy of a component, unless
  that would close a cycle (see the 2026-12-27 note in [Replay](design.md#replay)).
  A rebind of a projection, of a sketch's face or plane, or of what a construction plane is measured
  from is tried before it lands and refused when the step would fail or be skipped there (a sketch rebound onto a curved
  face; 2026-11-21, construction planes 2026-12-22). Since 2026-12-27 the same check applies to the references of
  construction axes and points, the construction axis of a revolve or circular pattern and the construction plane of
  a mirror. For these a replacement must come earlier in the history. An amend keeps a rebind as long as the step
  still holds the reference it answered (`holdsDatum` in `src/log/document.ts`), including a point in an average.
- Sketch entity ids are ported as-is: `p1`, `l1`, `c1`, `d1`, per-kind counters, never reused.

## 7. Behavioural invariants to port as rules

Invariants ported as rules, and how the pilot implements them. Beyond the four outcomes: commands never open dialogs (a programmatic call either runs or returns a typed refusal); a rejected call changes nothing; hostile parameters return errors and never throw (§10's pattern); replies are compact; `measure` after every stage is the skills' discipline (§12).

The four outcomes, as `tests/pilot.test.ts` exercises them:

| Outcome | What the pilot does | Next safe action |
|---|---|---|
| (a) **rejected command** | `UnknownCommand` (with the nearest id), `Disabled` (the precondition and the command that satisfies it), `BadParams` (JSON pointer, expected form), `UnresolvedReference` (candidate roles) are returned as values; **nothing is appended**, `revision` is unchanged | fix the arguments, retry |
| (b) **committed evaluation failure** | a fillet of 50 mm on a 10 mm box: the entry lands, the step is `failed` with `EvaluationFailed { sideEffects: "committed" }` carrying OCCT's message (`StdFail_NotDone: BRep_API: command not done`), `revision` advanced, the extrude's body is still there (partial geometry), dependents are skipped | `amend` the step (the test amends the radius to 2) or `retract` it |
| (c) **rolled-back batch** | not in the pilot (no `batch` yet) | – |
| (d) **unknown transport outcome** | every mutation carries a client `operationId`; a retry with the same id and request returns the committed result before any guard runs and appends nothing (the same id with a different request is `BadParams`); `getOperation(id)` answers `committed(revision)` or `unknown` | call `get_operation` before resending |

Also measured in the pilot, worth stating as rules:

- **The kernel instance survives its own failures.** replicad-opencascadejs 1.1.0 (OCCT, WASM
  exceptions on) throws a catchable `WebAssembly.Exception` for an impossible fillet and the next
  build on the same instance succeeds. The adapter turns the exception into `KernelFailure` with
  the OCCT message; no process boundary is needed for this failure class (design.md's SCAFFOLD
  question).
- **A WebAssembly trap is not an OCCT exception.** A `WebAssembly.RuntimeError` (signature mismatch,
  out-of-bounds access) may leave the shared heap corrupt: the /ship security review (2026-10-19)
  corrupted it with ~400 repeated traps until a plain box failed in another document. The adapter
  latches on the first trap and refuses every later build with a `KernelFailure` that says to restart
  the process (`tests/replicad.test.ts`), and replay caches failed builds so a trapping step does not
  run again on every append. Re-instantiating the module instead is open.
- **OCCT does not return on some in-range inputs.** An extrusion of about 1e-162 mm or of 2 × 1e308 mm
  spins forever. Lengths, radii and rectangle sides below 1e-6 mm are refused at the API, in replay
  and in the adapter (`MIN_LENGTH_MM`), and non-finite lengths in the adapter.
- **`expected_revision` is required and compared to `revision`, never to `head`.** A stale value is
  refused with `Conflict { currentRevision, changelog }` where the changelog lists the entries since
  the stale revision with their intents: the latest 20, with `omitted` counting the rest.
- **Reads are not entries.** `inspect.measure` and `get_state` take no `meta` and append nothing.
- **Undo and redo of design changes are `head` entries**: `revision` advances, `head` moves, the log never loses an
  entry. This includes changes to saved sections. Undo and redo of the section on show alone append no `head`
  entry and leave `revision` unchanged (`src/ops/sectionHistory.ts`). A redo after a new change is refused (`Disabled`).
- **Memo keys must include the producer's content hash.** The first pilot run missed it (the sketch's
  hash was recorded under the finish step's id, so an amended rectangle hit the extrude's memo);
  the test for "a parameter edit that replays" caught it. The rule: a consumer's key hashes the
  producer's *content*, recorded under the producer's step id.

## 8. Sketch model and solver seam

**Module map of `crates/sketch/src`** (21,598 lines, 40 files)
and what happens to each:

| Upstream module | Lines | NuoCAD |
|---|---|---|
| `model.rs` (SPoint, Curve, Constraint, Sketch) | 1,561 | **ported** (2026-10-20): `src/sketch/model.ts` has the origin point, lines, circles and arcs, upstream's id scheme (`p`, `l`/`c`/`a`, `<curve>.start|end|center`, `k`), 13 constraint kinds (`symmetric` since 2026-11-16) and 15 dimension kinds (the distances to a circle's edge, the arc length, `offset_distance` and `radius_gap`, all since 2026-11-18), the pattern relations `pattern_point` and `pattern_radius` (2026-11-18, the `pattern.rs` row), `connect`, `drop_implied_axes`, `scaled_for_first_dimension`, the sketch's `offsets` (since 2026-11-18, row `offset.rs` below); since 2026-11-18 splines (`s`, fit and control points, `periodic`; `src/sketch/spline.ts`), ellipses (`e`, `<curve>.center|major`; `src/sketch/ellipse.ts`) and `smooth` (Curvature); since 2026-11-19 the sketch's `links` (`SketchLink`) and the `link` each linked point and curve carries (row `link.rs` below); since 2026-12-20 the sketch's 3D curves (`wires`, `wireConstraints`) and its options (`view`: `three_d`, `hide_grid`; row `wire.rs` below); conics, point expressions and `param` (dimension values are numbers in the step) are not |
| `solver.rs`, `redundancy.rs`, `linalg.rs`, `union_find.rs` (LM on central-difference Jacobians per connected component, rank → DOF, redundancy) | 2,826 | **later**, as `PortedLmSolver`, a second `SketchSolver`; planegcs is first (gate uc2b). *2026-12-27: the owner decided to use upstream's solver directly, as Rust compiled to WebAssembly, instead of porting it (the kernel plan, `docs/plans/2026-12-27-occt-kernel-module.md`, "The sketch solver"); these four files have 8,040 lines at `0b976da3bc24`* |
| `construct.rs`, `loci.rs`, `decompose.rs` (constructive seed: points pinned by two loci placed exactly, cluster decomposition) | 2,767 | with the LM solver; planegcs has its own strategy |
| `profiles.rs`, `ends.rs`, `shape.rs` (closed-profile detection, loose ends) | 1,788 | **partly ported** (2026-10-20): `src/sketch/profiles.ts` traces the planar faces of curves meeting at their ends (holes, islands, T-joints at vertices); since 2026-11-17 it cuts lines, arcs and circles where they cross, touch or end on each other (1e-5 mm, upstream's crossing tolerance), drops bridges, orders tangent pieces at a corner by curvature, sums areas exactly, and picks profiles by curves (`profile_by_curves`) or by a point (`profile_at_point`); since 2026-11-18 (`src/sketch/profile-joins.ts`, at `578451de`) it joins curve ends 1e-4 mm apart and tangent ends up to 1e-3 mm apart that lie on each other's curves (#14256), a third end into a corner (#16566), contracts hairline piece pairs (#14520) and counts a loop drawn twice as one hole (#10521); `src/sketch/ends.ts` (2026-11-18) reports the open and untied ends that the open sketch marks; since 2026-11-18 it takes splines and ellipses as exact Bézier pieces, cut where they cross lines, circles, arcs, each other and themselves, the exact curve kept up to each crossing (#18415; `src/sketch/profiles-freeform.ts`) |
| `link.rs`, `link_loops.rs` (project / include / intersect / text links with face identity) | 1,417 | **partly ported** (2026-11-19): `src/sketch/link.ts` has `layout`, `add_link`, `break_link`, `prune_links`, `link_geometry_present`, `saved_halves` and `update_link` for a link whose shape is the same (it moves, ids kept), and rebuilds a link whose shape changed (`link_rebuild.rs`, 2026-11-19: each curve keeps the id of the nearest one of its kind); not ported: the closed-boundary identity analysis (`link_loops.rs`), lost links, conics, ellipses, splines, 3D wires and text |
| `offset.rs`, `offset_topology.rs`, `freeform_offset.rs` | 2,031 | **partly ported** (2026-11-18, solidcraft `578451de`, with `sketch.offset`): `src/sketch/offset.ts` has `offset.rs` for lines, arcs and circles (chains of at most 500 curves, sides, corners trimmed or extended, copies rebuilt from their sources after every solve and refused past the 1 km modelling range, release before Trim, Fillet and Chamfer) and `offset_topology.rs`'s convex topology of rounded outlines (corner arcs retired past their radius and revived under their ids); not ported: `freeform_offset.rs` (offsets of splines and ellipses are refused), `instances` above 1, `param`/`param2`, Break Offset Association (`TODOS.md`) |
| `pattern.rs` | 293 | **ported** (2026-11-18, at `578451de`): `src/sketch/pattern.ts`; its relations reach planegcs through `src/sketch/planegcs-pattern.ts`, and copies nothing else refers to are placed after the solve (planegcs's heap is fixed) |
| `dims.rs`, `thin.rs`, `wire.rs`, `periodic.rs`, `curves.rs`, `text.rs`, `fonts.rs` | 2,779 | `curves.rs` and `periodic.rs` **ported** (2026-11-18, `src/sketch/curves.ts`: fit, periodic and control splines, ellipses; not conics, NURBS knots or tangent handles); `wire.rs` **partly ported** (2026-12-20, `src/sketch/wire.ts` and `src/sketch/wireGeom.ts`, steps W1 and W2 of `docs/plans/2026-12-18-3d-sketches.md`: drawn 3D points, lines, arcs, fit and control point splines, their sampling and joints, and the exact records of curves moved off the plane; the 3D solver is the plan's W4); deferred: dimension placement, thin walls, conics, text |
| tests (229 in the crate, 304 in `crates/engine/src/cmd/sketch_*_tests.rs`) | ~5,000 | the corpus to port with each module, as vitest cases |

**The `SketchSolver` seam** (`spec/cad-api.ts`; pilot `src/sketch/solver.ts`): `solve(model) →
SolveReport { status, dof, redundant[], conflicting[], solver }` and `solveAfterValueEdit(model,
dimensionId)` (upstream's dimension continuation, `continuation_tests.rs`). Positions are updated
in place on success and left alone on failure. The pilot's report also carries `reason` when a solve meets every
constraint but would put a pattern copy outside the ±1,000,000 mm modelling range; an edit whose solve fails so is
refused (`src/ops/replay.ts`), since every later solve of the sketch would fail too. The report's `solver` name tags any oracle value
that depends on which solver produced it, because planegcs (DogLeg/LM/BFGS, FreeCAD's) and the LM
port converge differently on under-constrained sketches.

**What to port first**: the model and vocabulary; the DOF and redundancy report shape; the test
corpus. **What to port later**: residuals and the LM loop (`MAX_ITERS 500`, λ from 1e-3, `TOL
1e-9`, `ACCEPT 1e-6`), the constructive seed. **What to defer**: text, conics, 3D wires (splines and
ellipses came early, 2026-11-18, for step S1 of `docs/plans/2026-11-18-extensions-mesh-assemblies.md`).

**Mapping to planegcs** (`src/sketch/planegcs.ts`): point → `point {x, y, fixed}`; line → `line
{p1_id, p2_id}`; circle → `circle {c_id, radius}`; arc → `arc {c_id, start_id, end_id, …}` + `arc_rules` (since 2026-11-23 the arc closing a cycle of arcs about one centre, such as a broken circle's last piece, is held by `arc_rules` less its end's radius, which the cycle already holds: `src/sketch/planegcs-arcs.ts`);
horizontal/vertical → `horizontal_l`/`vertical_l` (`_pp` for points); coincident and concentric →
`p2p_coincident`; point on curve → `point_on_line_pl`/`point_on_circle`/`point_on_arc`; midpoint →
`p2p_symmetric_ppp`; symmetry about a line → `p2p_symmetric_ppl` (since 2026-11-22 a mirrored arc's end that its
centre and other end already place is held by the copy's sweep, equal to its original's, instead; `src/sketch/planegcs-mirror.ts`); parallel, perpendicular → `parallel`, `perpendicular_ll`; collinear → two
`point_on_line_pl`; equal → `equal_length`/`equal_radius_*`; tangent → `angle_via_point` at 0 or π where the
curves meet at an end (FreeCAD's endpoint tangency: `tangent_la` alone lets an arc collapse onto the line) or where a
line's or arc's end is held on the other curve (endpoint-to-curve tangency: `tangent_lc` there is degenerate with the
point-on-curve), else `tangent_lc`/`la`/`cc`/`ca`/`aa`; fix → `coordinate_x` + `coordinate_y`; distance and length →
`p2p_distance`; horizontal/vertical distance → `difference` of the coordinates (signed as drawn); point to
line → `p2l_distance`; line angle → `p2p_angle`; angle → `l2l_angle_ll` (`_pppp` reversed for the
supplement); radius, diameter → `circle_`/`arc_radius`/`diameter`; point to a circle's or arc's edge → the point on a
hidden ring about the centre (`point_on_circle`) whose radius differs from the circle's by the value, outward or inward
(`difference`), so the point keeps the side it was placed on (since 2026-11-22; `p2cdistance` reads `|d − r|` and let a
solve carry the point through the edge); line or circle to a circle's edge → `c2ldistance`, `c2cdistance` (a cutting
line's reach and crossing circles' overlap as the negative gap); arc length →
`arc_length`. Pattern radius → `equal_radius_cc` for two circles,
and for two ellipses their radii across held equal as Equal of two ellipses holds them (below); pattern point →
constraints spelled in planegcs's terms (`src/sketch/planegcs-pattern.ts`: a turn about the centre as `equal_length` of two
helper lines and `l2l_angle_pppp`, or near the centre as helper points with `point_on_line_ppp` and `difference`; an offset
as `difference`; a step along a live line as `p2p_distance` and `l2l_angle_pppp`). A copy enters the solve only as far as
something outside its pattern refers to it; the rest is placed from the seeds after it, each pattern after the patterns
whose copies seed or steer it (upstream places them in sketch order and then solves every relation; an edit that makes
patterns steer each other in a loop is refused), and a copy that would leave the modelling range fails the solve.
planegcs's heap is fixed: a solve past 600 unknowns in one connected group (a constraint naming lines joins their ends) or
2,000 in all is refused saying so, and an out-of-memory abort, also in the fallback below, replaces the solver module (a
replacement that fails to load is tried again by the next solve). A solve holding pattern copies that DogLeg fails tries
Levenberg–Marquardt when it has at most 150 points. Since 2026-11-18: an ellipse → planegcs's
`ellipse {c_id, focus1_id, radmin}` with a hidden focus, its major end held by `point_on_ellipse` and
`point_on_line_ppp` on the focal axis (or, when the radius across is the larger, `point_on_perp_bisector_ppp` of two
hidden foci; seeded at the shape the solve aims at, so a drag or a dimension across a circle neither stalls there nor
collapses the axis; a failed solve tries the other layout of up to eight ellipses the conflict reaches;
`src/sketch/planegcs-ellipse.ts`); point on an ellipse → `point_on_ellipse`; a line tangent to it → `tangent_le`; its
radius (the minor radius, upstream's) → `equal` on `radmin`, or `p2p_distance` from the major end to a focus (the drawn
major end is then planegcs's minor vertex, as far from each focus as the major radius); Equal of two ellipses (NuoCAD's:
upstream refuses it, and Mirror ties a copied ellipse with it) → those two terms equal, as `equal`, a `p2p_distance` to
`radmin`, or `equal_length` of two hidden lines. A drag that moves an ellipse's centre or major end holds its radius, and a dimension naming its centre (since 2026-11-23) moves an ellipse with its major axis line whole and one without it by its centre alone, its major end and radius held (one that also names its major end or an axis line's end measures its size: only the radius is held) (upstream's least-change solve keeps the size in its own variables; planegcs's focus encoding would reshape it). A spline's curve has no primitive (planegcs has no natural
cubic): its points are ordinary points and `model.ts` refuses constraints on the curve. Tangent with a control point
spline at a shared end → its next control point on the line (`point_on_line_pl`), the other spline's next control point
on its end leg (`point_on_line_ppp`), or the end leg as a hidden line held to an arc by `angle_via_point`; Tangent
with a fit point spline (not periodic) at a shared end (since 2026-11-23) → `p2p_angle` holding a line's direction, an
arc's radius at the end (square) or a control point spline's end leg at the spline's natural cubic end direction as the
solve starts, a pass that moved the spline followed by one with the spline's points held where it left them, then
turn passes with nothing held that hold the Tangent by `l2l_angle_pppp` between the spline's end chord and that vector,
its angle corrected by the secant of the Tangent's error, which either curve may meet (so a fixed line turns the
spline) and whose report is the sketch's own (at most 16; `solveFollowingFitEnds`; the freedom probes read the Tangent
by its chord angle too, `fitTurnAngles`), since the direction depends on every fit point and no planegcs primitive
expresses it; two fit point splines are refused; Curvature
(`smooth`) → `parallel` for two lines, `p2p_coincident` of the centres for two arcs, the spline's next two control points
on the line for a line and a control point spline (`src/sketch/planegcs-freeform.ts`). When DogLeg does not converge and nothing conflicts in a sketch without pattern copies and of at most
150 points, Levenberg-Marquardt and then BFGS try again, as FreeCAD's sketcher does, and their answer stands only when
DogLeg started from it converges (a sketch holding pattern copies takes the Levenberg–Marquardt retry above); a sketch with symmetry
lines is solved first with the lines' ends held (upstream's mirror-axis weight), never during a drag. A driven dimension is left out: planegcs
counts a non-driving constraint's value as a free parameter (one more degree of freedom). Determination per
point is measured by holding the point and comparing degrees of freedom, at the solved pose and again a short step
along the freedoms (a dimension at a turning point reads as rigid to first order, upstream #17842), since 2026-12-22 in
each connected group on its own, as upstream reads each component; `sketch.inspect`
reports it. A drag (`src/sketch/drag.ts`) passes its
targets as `SolveOptions.toward`, planegcs `temporary` constraints: FreeCAD's drag, solved as a least-squares subsystem
under the sketch's constraints, so they add no degree of freedom and never conflict. The wrapper is created per solve and
destroyed after (WASM memory). Measured: 8 ms module load, a small sketch solves in about 0.04 ms. Since 2026-12-22 a
sketch of 64 points or more solves only the connected groups (`src/sketch/groups.ts`) an edit reaches: the groups that
already stand solved, and that nothing holds or drags, go to planegcs as constants (they still count towards the 2,000
unknowns). A sketch with patterns, offsets, redundant constraints or a constraint among fixed geometry alone solves
whole.

## 9. Feature semantics

For each in-scope `FeatureKind` variant: its **fields and referenced types with serde defaults are
the generated table** `generated/solidcraft-features.md` (D8; 115 variants and 104 same-file types at `0b976da3`);
this companion table adds the commands that create it (the `crates/engine/src/cmd/*.rs` files that
construct the variant at the pin [measured by grep of `FeatureKind::<Kind> {`]), the kernel calls
it needs (upstream's `crates/kernel` functions, mapped to
the `GeometryKernel` seam), and the NuoCAD op entry it becomes. Keys equal the ledger's
`featureKinds`; `scripts/check-port-docs.sh` checks that (`E_FEATUREKINDS`).

| Variant | Created by (commands; upstream file) | Kernel calls (seam method) | NuoCAD op entry |
|---|---|---|---|
| `Sketch` | `sketch.create` … `sketch.finish`, `sketch.project`, `sketch.include_3d`, `sketch.intersect` (`sketch.rs`, `sketch_project.rs`, `edit.rs`) | none (solver) | `op sketch.create` plus child ops per entity command; solved at `sketch.finish` |
| `Extrude` | `solid.extrude`, `solid.press_pull` (`features.rs`, `edit.rs`) | `extrude`, `extrude_tapered` (`extrude`), `boolean` for join/cut/intersect | `op solid.extrude {sketch, distance, extent, direction, through_all, to, to_offset, distance2, through_all2, taper, taper2, operation, targets}` |
| `Revolve` | `solid.revolve` (`features.rs`) | `revolve`, `revolve_whole` (`revolveProfiles`: OCCT's `BRepPrimAPI_MakeRevol`, the axis read again on every replay) + `boolean` for join/cut/intersect | `op solid.revolve {sketch, profiles, axis, angle, angle2, direction: symmetric \| positive, to, operation, targets, touching, name}` (surfaces plan, slice T3) |
| `Fillet` | `solid.fillet` (`features.rs`) | `fillet`, `fillet_max`, `fillet_each` (`fillet`) | `op solid.fillet {edges: refs, radius, type}`, or `{type: full_round, faces: [side, end, side]}` (2026-12-25; `fullRound`, built directly since OCCT's fillet gives up at exactly half the width) |
| `Chamfer` | `solid.chamfer` (`features.rs`) | `chamfer` (`chamfer`) | `op solid.chamfer {edges: refs, distance, distance2 \| angle, flip, corner: mitre \| chamfer}`; `corner` since 2026-12-25; the first face (`distance`'s) faces up most (+Z), once per tangent chain, and the first by role where both lean alike (`src/kernel/chamferSides.ts`) |
| `Box` | `solid.box` (`features.rs`) | `box_solid` (`primitive`) + `boolean` | `op solid.box {length, width, height, corner \| center, operation, targets, touching, name}` (2026-12-23); face roles `+x`, `-x`, `+y`, `-y`, `+z`, `-z`; upstream's `turn` is `decided.turn`, written by Paste New |
| `Cylinder` | `solid.cylinder` (`features.rs`) | `cylinder` (`primitive`) + `boolean` | `op solid.cylinder {radius \| diameter, height, base, axis, operation, targets, touching, name}` (2026-12-23; `references` refused); face roles `side`, `bottom`, `top` |
| `Sphere` | `solid.sphere` (`features.rs`) | `sphere` (`primitive`) + `boolean` | `op solid.sphere {radius \| diameter, center, operation, targets, touching, name}` (2026-12-23); face role `side` |
| `Torus` | `solid.torus` (`features.rs`) | `torus` (`primitive`) + `boolean` | `op solid.torus {major, minor, center, operation, targets, touching, name}` (2026-12-23); face role `side` |
| `Combine` | `solid.combine` (`features.rs`) | `boolean` (`boolean`) | `op solid.combine {target, tools, tool_features, operation, keep_tools}` |
| `Pattern` | `solid.pattern.rectangular/circular/path` (`features.rs`) | `transform` per instance + `boolean`; replays the patterned features' kernel calls (upstream hashes the chain fingerprint for this reason, `eval.rs:993-1009`) | `op solid.pattern.rectangular {bodies, features or faces, dir1, count1, spacing1, distance1, …2, alignment, reversed, skip, join, body_names}`, `op solid.pattern.circular {bodies, features or faces, axis, count, angle, …}` (2026-12-25; K5 of the extensions plan: components and To Object refused, `solid.pattern.path` no command yet); one step makes every copy, each a body known by its place; `features` do the tools of earlier steps again (`Outcome.applied`, `Replayer.repeated`); `faces` cut or join a solid the kernel makes from them (`faceSetTool`) |
| `Mirror` | `solid.mirror` (`features.rs`) | `transform` (mirror matrix) + `boolean` | `op solid.mirror {bodies, plane, combine, name}` (2026-12-22; upstream's `features` refused; a typed plane's origin within 1e9 mm); each new body is a step of its own |
| `Hole` | `solid.hole` (`features.rs`, `schema/hole.rs`) | `revolve` tool + `boolean cut`; `modeled: true` cuts the thread's groove as `solid.thread` does (`screwSweep`, 2026-12-22) | `op solid.hole {position \| sketch+points, diameter \| clearance+fit+head \| thread, depth \| to, type: simple\|drilled\|counterbore\|countersink, …}`; face roles `bore`, `floor`, `tip`, `cbore`, `cbore:floor`, `csink`, `csink:wall`, `point:<id>:…` |
| `Thread` | `solid.thread` (`features.rs`) | none when cosmetic; modelled: `screwSweep` + `boolean cut` | `op solid.thread {face, designation, series, class, hand, starts, extent, length, offset, from, modeled, to_bottom, start_on_face}` (2026-12-22; `start_on_face` 2026-12-25); face roles `root`, `lower`, `upper` |
| `Loft` | `solid.loft` (`features.rs`) | `loft` (`loftProfiles`: OCCT's `BRepOffsetAPI_ThruSections`, ruled between two sections, smooth through more, a sketch point as an apex) + `boolean` | `op solid.loft {sections, operation, targets, touching, name}` (surfaces plan, slice T3) |
| `Sweep` | `solid.sweep`, `solid.pipe` via `Pipe` (`features.rs`) | `sweep`, `sweep_with`, `sweep_path` (`sweepPath`: OCCT's `BRepOffsetAPI_MakePipeShell` along a `SpacePath`; since 2026-12-25 upstream's own mitres, `src/kernel/mitre.ts`, at the corners OCCT gets wrong) | `op solid.sweep {sketch, profiles, path_sketch, path, orientation, operation, targets, name}` (2026-12-20, W9's first part of `docs/plans/2026-12-18-3d-sketches.md`); `twist` since 2026-12-23 (`src/kernel/twist.ts`: B-spline walls of the motion itself, not OCCT's pipe shell; refused round corners); `scale` and `rails` refused |
| `Shell` | `solid.shell` (`features.rs`) | `shell` (`shell`: OCCT's `BRepOffsetAPI_MakeThickSolid` with sharp corners, each result checked against the body) | `op solid.shell {faces, body, thickness, direction, tangent_chain}` (2026-12-23); faces by reference; a result in pieces stays one body with a warning |
| `Draft` | `solid.draft` (`features.rs`) | `draft` (`draft`) | `op solid.draft {faces: refs, angle, neutral, pull}` |
| `ConstructionPlane` | `construct.plane.*` (10 commands; `construct.rs`, `features.rs`) | none (geometry only) | `op construct.plane.<kind>`; exposes role `plane`. `offset` and `at_angle` ported 2026-12-22 (`src/ops/constructplane.ts`), their `reverse` 2026-12-25: references, never a frame; a sketch's `plane` is the plane's step id. The other eight, and `construct.plane` which finds the command from what is picked, 2026-12-27 (`src/ops/construct.ts`) |
| `ConstructionAxis` | `construct.axis.*` (5; `construct.rs`) | none | `op construct.axis.<kind>`; role `axis`. Ported 2026-12-27 (`src/ops/construct.ts`): references, never a line |
| `ConstructionPoint` | `construct.point.*` (7; `construct.rs`) | none | `op construct.point.<kind>`; role `point`. Ported 2026-12-27 (`src/ops/construct.ts`): references, never a position |
| `Split` | `solid.split_body` (`features.rs`) | `split_by_plane`, `split_body` (`split`) | `op solid.split_body {body, plane \| trim_planes, trim_piece \| tool, tool_plane, tool_sheet, tool_faces, tool_bodies \| sketch, line \| curves, extend; keep_name_at, body_names}`, and an `op solid.split_piece {split, name}` per further piece (2026-12-25; `split`, OCCT's `BRepAlgoAPI_Splitter`) |
| `SplitFace` | `solid.split_face` (`features.rs`) | `split_faces` (later seam method) | `op solid.split_face` |
| `Scale` | `solid.scale` (`features.rs`) | `transform` (scale matrix) | `op solid.scale {bodies, factor, center}` |
| `OffsetFace` | `solid.offset_face` (`features.rs`) | `offset_faces` (`offsetFaces`) | `op solid.offset_face {faces: refs, distance}` |
| `DeleteFace` | `face.delete` (`features.rs`) | `delete_faces` (later seam method) | `op face.delete {faces: refs, heal}` |
| `ReplaceFace` | `solid.replace_face` (`features_more.rs`) | `delete_faces` + `boolean` | `op solid.replace_face` |
| `Pipe` | `solid.pipe` (`features.rs`) | `sweep_path` with a circular section (`sweepPath`) | `op solid.pipe {path_sketch, path, diameter, wall, operation, targets, name}` (2026-12-20); face roles `start`, `end`, `side`, `inner`, and `mitre` for a part of a corner's plane no other stretch covers (2026-12-25) |
| `Rib` | `solid.rib`, `solid.web` (`features_more.rs`) | `triangles` and `where` to find the part, `extrude` of a thin profile, `draftFaces`, `boolean join` | `op solid.rib {sketch, curves, thickness, depth, direction, flip, symmetric, extend, draft, pull, operation, whole_curves, name}` (2026-12-25); face roles `side:<curve>`, `top`, `bottom`, along the normal `side:<curve>:left`, `side:<curve>:right`; `op solid.web` with the same params (2026-12-25), one wall per curve, each joined to the bodies it touches |
| `Coil` | `solid.coil` (`features_more.rs`) | `sweep_helix` (`screwSweep`: B-spline walls of the screw motion, `src/kernel/helix.ts`) + `boolean` | `op solid.coil {base, axis, reversed, sketch, profiles, diameter, section_size, section, section_position, revolutions, height, pitch, height_measure, start_angle, clockwise, end_cut, operation, targets, name}` (2026-12-22); face roles `start`, `end`, `side:<piece>` |
| `BoundaryFill` | `solid.boundary_fill` (`features_more.rs`) | `boolean` over cells | `op solid.boundary_fill {tools, cells}` |
| `Remove` | `solid.remove` (`features_more.rs`) | none | `op solid.remove {bodies, body_features}`; the body leaves the state, the step stays on the path |
| `Move` | `solid.move` (`features.rs`, `browser.rs`) | `transform` | `op solid.move {bodies, body_features, translate, axis, angle, origin \| about, matrix, tolerance, copy, name}` (2026-12-22); vectors in the world; each copy is a step of its own |
| `Import` | `file.insert_step`, `doc.open` on STEP (`file_import.rs`) | `step_import` (`readStep`: OCCT's STEP reader via replicad) | `op file.insert_step {path: "assets/<sha256>.step", name, up, body_index}`, owning one `op file.import_body {path, solid, name, up}` per body (step X2 of `docs/plans/2026-11-18-extensions-mesh-assemblies.md`, 2026-12-20); an assembly comes in as nested components, `component.create` per part, `occurrence.copy` per further placement and `file.import_body` with `frame: part` (that plan's "STEP assemblies (after A1)", 2026-12-20; `flatten: true` brings it in flat); face roles `f1`, `f2`… in the file's order, edges and corners by their faces; the asset is immutable and travels with the log (§3) |
| `MeshImport` | `file.insert_mesh`, `doc.open` on a mesh (`file_import.rs`) | mesh body (`src/kernel/meshbody.ts`; no kernel call: the file is read and welded in `src/mesh/`) | `op file.insert_mesh {path: "assets/<sha256>.<ext>", name, units, gap, up, source?}`, owning one `op file.import_mesh {path, mesh, name, units, gap, up}` per mesh (step M3 of `docs/plans/2026-11-18-extensions-mesh-assemblies.md`, 2026-12-20; `source` added in step E10, 2026-12-28, to record the original file when converted from `.blend`, multi-file or compressed glTF, or `.zip`); the file is read again on every replay (decision 42); a mesh body names no faces; `op mesh.convert {body, tolerance}` (`meshToSolid`, the faceted solid only, decision 44) makes it a solid, bound in its decision to the step that made the mesh |
| `Cone` | `solid.cone` (`features.rs`, `edit.rs`, `file.rs`) | not mapped yet (in scope since 2026-12-04) | `op solid.cone` |
| `Dome` | `solid.dome` (`features_more.rs`) | not mapped yet (in scope since 2026-12-04) | `op solid.dome` |
| `Emboss` | `solid.emboss` (`features.rs`, `features_more.rs`) | `extrude` of the placed profiles + `boolean join`/`cut` (no face); `faceSlab` (`faceSlab`, the picked flat face swept along its normal) + `extrude` prisms + `boolean intersect`/`cut`, then `boolean join`/`cut` (a face); `faceSurfaces` for the tangent-wall check | `op solid.emboss {sketch, profiles, depth, mode, targets, face: {step, role|index}, offset_x, offset_y, angle}`; flat faces (2026-12-13) and cylinder walls: `wrap` (the profiles on a `Geom_CylindricalSurface`) + `boolean join`/`cut`, or each profile's prism cut to the wall's ring; other curved faces refused as not ported (2026-12-14) |
| `Align` | `solid.align` (`features_more.rs`) | not mapped yet (in scope since 2026-12-04) | `op solid.align` |
| `TransformFace` | `solid.transform_face` (`features.rs`) | not mapped yet (in scope since 2026-12-04) | `op solid.transform_face` |
| `BoundingSolid` | `solid.bounding_solid` (`features.rs`, `envelopes.rs`) | not mapped yet (in scope since 2026-12-04) | `op solid.bounding_solid` |
| `Dogbone` | `solid.dogbone` (`dogbone.rs`, `features.rs`) | not mapped yet (in scope since 2026-12-04) | `op solid.dogbone` |
| `FingerJoint` | `solid.finger_joint` (`features.rs`) | not mapped yet (in scope since 2026-12-04) | `op solid.finger_joint` |
| `TabSlot` | `solid.tab_slot` (`tab_slot.rs`) | not mapped yet (in scope since 2026-12-04) | `op solid.tab_slot` |
| `CellGrid` | `solid.cell_grid` (`cell_grid.rs`) | not mapped yet (in scope since 2026-12-04) | `op solid.cell_grid` |
| `Repair` | `body.repair` (`browser.rs`) | not mapped yet (in scope since 2026-12-04) | `op body.repair` |
| `MeshConvert` | `mesh.convert` (`mesh.rs`, `mesh_convert.rs`) | `meshToSolid` (coplanar triangles merged into flat faces within the tolerance, sewn, made a solid) | `op mesh.convert {body, tolerance}`, the faceted solid only (decision 44 of `docs/plans/2026-11-18-extensions-mesh-assemblies.md`, 2026-12-20), bound in its decision to the step that made the mesh, or to the move that changed it last with the mesh's maker beside it (`decided.maker`, 2026-12-22), so it stays on that mesh when the move's bodies are edited or the move is retracted; face roles `f1`, `f2`…, edges and corners by their faces, as an imported body's; `method: reconstruct` and `repair` refused as not ported |
| `MeshReduce` | `mesh.reduce` (`mesh.rs`) | not mapped yet (in scope since 2026-12-04) | `op mesh.reduce` |
| `BodyTransfer` | `component.move_bodies`, `component.extract`, component paste and move commands (`component_transfer.rs`, `component_extract.rs`, `component_move_features.rs`, `clipboard.rs`) | step-level component transfer (`component.move_bodies`, `component.move_features` built in C1, 2026-12-18; `component.extract` not ported yet) | the step's component changes (extensions plan step C1, components) |
| `CapturePosition` | `component.capture_position` (`component.rs`) | not mapped yet (in scope since 2026-12-04) | `op component.capture_position` (extensions plan step A1, occurrences) |
| `Patch` | `surface.patch` (`surface.rs`) | `patchRegions` (sketch regions, a flat face each) and `patchEdges` (a closed loop of a body's edges: its plane where the loop lies in one, else OCCT's filling, `points` as constraints; since 2026-12-25 a rim of fewer than three corners and a crowned loop are a height field over the loop's plane, `src/kernel/heightFill.ts`) | `op surface.patch {sketch, profiles \| edges, continuity, points, crown, name}` (surfaces plan, slice T1) |
| `Stitch` | `surface.stitch` (`surface.rs`) | `stitch`: OCCT's `BRepBuilderAPI_Sewing`, a shell that closes made a solid by `ShapeFix_Solid` | `op surface.stitch {bodies, body_features, tolerance, allow_open, stays_surface, name}`: the first body keeps its name and maker (surfaces plan, slice T1) |
| `Thicken` | `surface.thicken` (`surface.rs`) | `thicken`: OCCT offset by join, a wall on each open edge (a plane where the edge and its offset lie in one, else a ruled loft), sewn and closed; not `MakeThickSolidBySimple`, which is wrong at a sharp crease | `op surface.thicken {bodies: [one], thickness, symmetric, operation, targets, name}`: the surface stays, the solid is a new body or is joined to, cut from or intersected with `targets` (surfaces plan, step S2); the entry records the step that made the surface (`decided.bodies`), so a rename keeps the thicken (owner, 2026-12-10; upstream reads the name); of a surface a later step changed in place (such as a move), that step and the surface's maker (`decided.maker`, 2026-12-22), so the thicken stays on it when the move's bodies are edited or the move is retracted |
| `SurfaceExtrude` | `surface.extrude` (`surface.rs`) | `extrudeSheet`: one OCCT prism per chain of curves, walls only, turned to face the curve's direction crossed with the normal | `op surface.extrude {sketch, curves, profiles, distance, extent, direction, name}` (surfaces plan, step S1) |
| `Unstitch` | `surface.unstitch` (`surface.rs`) | `unstitch`: each face taken out copied, a sheet per face, into one new body (decision "One body per step" of the surfaces plan) | `op surface.unstitch {body, faces, name}` (surfaces plan, slice T1) |
| `ReverseNormal` | `surface.reverse_normal` (`surface.rs`) | `reverseFaces` (a solid refused) | `op surface.reverse_normal {body, faces}` (surfaces plan, slice T1) |
| `SurfaceUntrim` | `surface.untrim` (`surface.rs`) | `untrim`: the face rebuilt on its surface from the loops it keeps (`ShapeFix_Face`) | `op surface.untrim {face, holes, outer, in_place, name}` (surfaces plan, slice T2) |
| `SurfaceRevolve` | `surface.revolve` (`surface.rs`) | `revolveSheet`: OCCT's `BRepPrimAPI_MakeRevol` on the curves, a face per curve | `op surface.revolve {sketch, curves, profiles, axis, angle, angle2, direction, faced, stays_surface, name}` (surfaces plan, slice T3) |
| `SurfaceSweep` | `surface.sweep` (`surface.rs`) | `sweepSheet`: OCCT's `BRepOffsetAPI_MakePipeShell`, as `solid.sweep` | `op surface.sweep {sketch, curves, profiles, path_sketch, path, orientation, scale, stays_surface, name}` (surfaces plan, slice T3) |
| `SurfaceLoft` | `surface.loft` (`surface.rs`) | `loftSheet`: OCCT's `BRepOffsetAPI_ThruSections` through one chain per section | `op surface.loft {sections, faced, stays_surface, name}` (surfaces plan, slice T3) |
| `SurfaceOffset` | `surface.offset` (`surface.rs`) | `offsetFaces`: the faces offset along their normals into a new body, or a solid between them and the copy | `op surface.offset {faces, distance, chain, tolerance, stays_surface, name}` (surfaces plan, slice T1) |
| `SurfaceMidsurface` | `surface.midsurface` (`surface.rs`) | not mapped yet (in scope since 2026-12-07) | `op surface.midsurface` |
| `SurfaceRuled` | `surface.ruled` (`surface.rs`) | `ruled`: a strip of rulings per edge, sewn and mitred at sharp corners; ring and cone strips lofted ruled (`ThruSections`) | `op surface.ruled {edges, distance, mode, angle, direction, face, flip, corners, stays_surface, name}` (surfaces plan, slice T4) |
| `SurfaceExtend` | `surface.extend` (`surface.rs`) | `extend`: the face grown in its parameter box, or a strip fitted to the surface's derivatives (tangent, curvature) or ruled at an angle (law); up to a body cut by it | `op surface.extend {edges, distance \| up_to, mode, angle, neighbours, stays_surface}` (surfaces plan, slice T2) |
| `SurfaceBlend` | `surface.blend` (`surface.rs`) | `blend`: OCCT's `BRepOffsetAPI_MakeFilling` over the loop of both chains, the faces beside them as supports, Hermite points across the gap; a flat loop beside flat faces its exact plane | `op surface.blend {from, to, continuity, seam, stitch, name}` (surfaces plan, slice T4; g2 against a face refused) |
| `SurfaceBoundary` | `surface.boundary` (`surface_boundary.rs`) | `boundaryLoop`: the loop's flat face, or a two-curve bridge crowned through OCCT's filling | `op surface.boundary {sketch, curves, continuity, crown, samples, name}` (surfaces plan, slice T4) |
| `SurfaceNetwork` | `surface.boundary` with `u` and `v` (`surface_boundary.rs`) | `boundaryNetwork`: the u-curves lofted (`ThruSections`), or with `v` the four outer curves filled through the inner ones | `op surface.boundary {u, v, name}` (surfaces plan, slice T4) |
| `SurfaceMatch` | `surface.match` (`surface_match.rs`) | `matchSurface`: upstream's search over 25 crownings of OCCT's filling, the one nearest the original kept | `op surface.match {body, faces, target, edges, order}` (surfaces plan, slice T5; order g1 only) |
| `SurfaceFair` | `surface.fair` (`surface.rs`) | `fairFaces`: upstream's thin-plate fairing (`src/kernel/fair.ts`) on the face's own B-spline poles, topology and roles kept | `op surface.fair {body, faces, strength, iterations, keep_edges, tolerance}` (surfaces plan, slice T5) |
| `SurfaceMorph` | `surface.morph` (`surface_morph.rs`) | not mapped yet (in scope since 2026-12-07) | `op surface.morph` |
| `SurfaceTrim` | `surface.trim` (`surface.rs`) | `trim`: OCCT's `BRepAlgoAPI_Splitter`, the pieces `keep` picks kept | `op surface.trim {body, keep, plane \| tool \| curves \| with, keep_with, stitch}` (surfaces plan, slice T2) |
| `SurfaceFillet` | `surface.fillet` (`surface.rs`) | `surfaceCorner` (a round): each side cut by the other (`BRepAlgoAPI_Splitter`), the kept pieces sewn, every seam rounded by `BRepFilletAPI_MakeFillet` | `op surface.fillet {a, b, radius, trim, name}` (surfaces plan, slice T4) |
| `SurfaceChamfer` | `surface.chamfer` (`surface.rs`) | `surfaceCorner` (a bevel), as the fillet, by `BRepFilletAPI_MakeChamfer` | `op surface.chamfer {a, b, distance, distance2 \| angle, flip, trim, name}` (surfaces plan, slice T4) |
| `LivingHinge` | `solid.living_hinge` (`living_hinge.rs`) | not mapped yet (in scope since 2026-12-18) | `op solid.living_hinge` |
| `SurfaceRebuild` | `surface.rebuild` (`net_edits.rs`) | not mapped yet (in scope since 2026-12-18) | `op surface.rebuild` |
| `PartingDraft` | `solid.parting_draft` (`parting_draft.rs`) | not mapped yet (in scope since 2026-12-25) | `op solid.parting_draft` |
| `SolidSweep` | `solid.solid_sweep` (`solid_sweep.rs`) | not mapped yet (in scope since 2026-12-25) | `op solid.solid_sweep` |
| `EditFace` | `surface.edit_face` (`edit_face.rs`) | not mapped yet (in scope since 2026-12-25) | `op surface.edit_face` |
| `SurfaceFromNet` | `surface.from_net` (`net_edits.rs`) | not mapped yet (in scope since 2026-12-25) | `op surface.from_net` |
| `SurfaceInset` | `surface.inset` (`surface.rs`) | not mapped yet (in scope since 2026-12-25) | `op surface.inset` |

Rules for every variant: the op entry's params are the command's params (never the variant's
internal fields: `edge_refs`, `face_names`, `participants` are replay state in NuoCAD, derived
from roles); a feature that fails on replay is `failed` with its error, later features keep
evaluating on the last good state (upstream `eval.rs:1343-1396`; NuoCAD §7 outcome b); suppression
(`timeline.suppress`) is an `amend {suppressed: true}` and skips the step like upstream
(`eval.rs:1232-1246`).

## 10. Tests

- **Oracle recipes as fixtures.** Copy `tests/oracle/<case>/recipe.json` and `expected.json` as
  data (a row in `ATTRIBUTION.md` per case or batch of cases, `source` fields kept). Translate the
  recipe to NuoCAD ops with upstream's own rules (`apps/solidcraft-cli/src/recipe.rs:8-163,286-605` at `578451de`:
  `parameters[]` → `parameters.change`; feature `op` → command, thirty ops known; sketch entities
  `line | circle | arc_three_point | arc_center_start_sweep | arc | point`; sixteen constraint types;
  each sketch ends with `sketch.dimension` steps then `sketch.finish`). The pilot wrote the three
  rectangle cases by hand (`tests/pilot.test.ts`); the translator landed 2026-11-18
  (`tests/oracle/translate.ts`, adapted at `578451de`, for parameters, sketches and extrudes) and is the
  gate for the other cases: copy a case into `tests/oracle/<case>/` and name it in `tests/oracle.test.ts`.
  Where NuoCAD names an input differently, the translator's `DIALECT` table rewrites it and names who
  closes the gap. Compare `volume_mm3`, `area_mm2`, `center_of_mass`, `bbox`, `faces` and
  `body_count` with `tolerance.rel` (default 1e-6; upstream's runner defaults to 1e-3) and
  `tolerance.abs_mm` from the case (default 1e-6 of the box's diagonal; `apps/solidcraft-cli/src/oracle.rs:140-170`).
- **FreeCAD-computed values are data.** 21 of 83 cases carry `"source": "freecad 1.1.4"`; reuse
  the numbers, keep the field, never run or read FreeCAD (§2.4).
- **The hostile-params pattern** (`crates/engine/src/tests.rs:992-1280` at `578451de`): for every in-scope command,
  for every key the schema names, for every hostile value (`null`, `±1e308`, `"1/0"`,
  `"((((((((((1"`, `[]`, `{}`), on a session with a box, an open sketch and a rectangle, send
  `{key: value}` and the bare value; the result must be a typed error, never a throw and never
  `Internal`. Written once over the catalogue (`tests/hostile-params.test.ts`, with upstream's 28 values):
  it runs for every command whose overlay entry has a `paramsSchema`, so a unit's schema brings its
  command under it. A refusal must commit nothing; a call that lands is undone. Each sketch command also
  has a seed, a call that lands, sent again with one key at a time hostile so the value reaches the
  command's own checks; a new sketch command adds its seed there.
- **The action-matrix idea as a ratchet**: every applicable command on every exposed face, edge
  and body of a corpus of designs, through the same ops the UI sends; a baseline JSON of passes;
  a run that fails something the baseline passed is a regression. Upstream is at 85.9% with faces
  at 60.9% (`docs/action-matrix.md:110-138`); NuoCAD starts its own baseline with the pilot corpus.
- **Crash report = replay fixture**: upstream bundles `design.solidcraft` + `replay.json`
  (`crates/engine/src/crash.rs:27-28`) and replays it (`crashes replay`). NuoCAD's equivalent is the
  log itself: a failing session's entry stream is the regression test, no separate design file.
- **Saved designs open again.** Open checks every loaded op (and every amend, merged onto its step) with the
  command's own live parameter check (`loadedParamsError` in `src/ops/cadops.ts`), and refuses a file that fails it
  (owner decision, 2026-11-18). A port that tightens that check (a key, a range, `MODEL_RANGE_MM`, a `MAX_*` bound)
  ships a log migration with it, so designs saved under the looser rule still open; the recorded sessions under
  `tests/sessions/` fail first when one is missing. The stricter checks of 2026-12-23 needed none: they are held
  against calls and amends only, outside `loadedParamsError` (`docs/cad-api.md` §1, "Commands implemented by hand").
- **A test before a port.** No unit's ledger row moves to `ported` without a vitest case that
  pins its behaviour against an oracle value or an upstream test's expectation (§14).
- **Amend and replay when a port changes what a step records.** A port that changes a step's params or
  its reply is tested twice more: the step amended (an earlier step changed under it), and the log
  replayed fresh. The 0.42 catch-up's review found a pivot that went stale after an amend, which neither
  the live path nor its own test reached.

## 11. UX command map

The React UI is ported from `crates/ui-egui` (owner decision 2026-10-20, replacing the earlier rule that it is written from this map without reading egui code): structure, sizes, colours and interaction patterns are read from the egui source and re-implemented in `src/ui`, and this map stays the command source. Since 2026-12-21 the interface's styling, colours and typography follow T3 Code's stack and theme engine (`docs/plans/2026-12-21-t3-ui-stack-and-themes.md`, decision 1); the CAD colours start from upstream's tokens, with the viewport background and accents tuned to the active theme (decision 2). Commands the core does not implement yet are shown disabled with the reason in local development (`bun run dev`, where `SHOW_UNPORTED` in `src/ui/unported.ts` is true), highlighted as unported placeholders, and left out of every production build (`docs/deploy.md`, "Unported placeholders and visitor wording"). `bun scripts/gen-ui-assets.ts --repo <solidcraft> --rev <sha>` re-vendors the icons (those published under MIT OR Apache-2.0, §2.6) and regenerates the toolbar's command list, and `bun scripts/gen-theme-tokens.ts --repo <solidcraft> --rev <sha>` the theme tokens; both run on every pin move since the owner decided on 2026-12-07 to follow upstream's redesigned shell (`docs/plans/2026-12-07-shell-redesign.md`). **The registry columns** (`label`,
`tab`, `panel`, `shortcut`, source line, params doc) are the generated table
`generated/solidcraft-command-map.md` (1247 rows at `0b976da3`; the in-scope rows are the ones the ledger's scope
selects). Tabs and panels at the first pin (f9342aa8; the generated map has the current ones): SOLID 90 (ASSEMBLE 18, CONFIGURE 2, CONSTRUCT 19, CREATE 23,
INSERT 3, INSPECT 3, MODIFY 20, POSITION 2), SKETCH 86 (CONSTRAINTS 15, CREATE 41, FINISH SKETCH 2,
INSERT 5, INSPECT 9, MODIFY 11, PATTERN 3), SURFACE 20, SHEET METAL 9, PLASTIC 6, RENDER 2, MESH 1;
182 commands are not on the toolbar. Twenty-two default shortcuts (`docs/book/src/guide/shortcuts.md`):
L R C D X O T P E Q F H M J I A, Ctrl+Z/Y/N/O/S, Delete; window keys S (command search), V (hide),
F2 (rename), F6 (fit), arrows (turn 15°, Shift a quarter turn), Esc (cancel, then clear selection).

**Workspaces and tabs.** One workspace (DESIGN) in scope; tabs SOLID, SKETCH (shown while a sketch
is open), and SURFACE (in scope since 2026-12-07; toolbar tab waits on shell-redesign stage 2), with SHEET METAL, PLASTIC, UTILITIES out of scope. Panels in the order the
registry lists them; commands in toolbar order (the registry's own order, `command_specs()`).
Panels are customisable upstream (drag a command onto a panel; layout saved); NuoCAD keeps the
default layout only.

**Interaction patterns** (prose, from `docs/book/src/guide/ui-tour.md`, `sketching.md` and the
`ui-egui` module headers at the pin):

- **Picking.** Click selects; Shift or Ctrl adds; drag makes a window or crossing box. A
  **selection filter** decides what a click may pick with no dialog open (sketch points and curves
  of the active sketch first, then vertices, edges, faces, planes, axes; `viewport.rs:1721-1733`).
  **Select Other**: hold the left button for half a second, or right-click › Select Other…, for a
  list of everything under the cursor, the active sketch first; hovering a row highlights it;
  clicking again on the same spot cycles (`select_other.rs:1-8`). NuoCAD has all of these since 2026-12-27
  (`docs/plans/2026-12-27-selection-tools.md`). In NuoCAD a pick resolves to a
  reference `(stepId, index, role)` through the roles the producing step exposes; the UI never
  stores a point. Upstream picks fast through `pick_index.rs` and a GPU pick buffer; NuoCAD tests only the triangles
  and edges near the pointer (`src/ui/viewport/pickMesh.ts`, 2026-12-22).
- **The dialog pattern.** A command's dialog docks on the right, collects values and selection
  inputs (geometry picked in the viewport, never typed), and runs its command on OK; it never
  changes the design itself; things selected before the command starts become its input
  (`dialogs.rs:1-3`). Drag handles and a value box in the viewport mirror the dialog's main value.
  NuoCAD: a dialog builds the params object of one op and calls it once with `intent` filled from
  the dialog's title or the user's note; the preview is the next item.
- **Live preview.** A command given `live: true` runs its `LiveRun` for one frame of a gesture and
  shows the result without evaluating the rest of the model (`crates/engine/src/cmd/mod.rs:94-114`;
  `lib.rs:270`). NuoCAD: a live preview is a replay of the path with the dialog's draft params
  substituted for the step, never an entry; the entry is appended on OK (design.md "Widget drags"
  and `expected_revision` keep a drag from writing sixty entries a second).
- **Timeline editing.** The bar at the bottom lists features in order with the rollback marker,
  errors and warnings (`timeline.rs:1`); double-click edits, dragging the marker rolls back,
  dragging a feature reorders; the left panel adds names, folders and drag-and-drop
  (`timeline_left.rs:1`). NuoCAD: double-click → `amend` (on a sketch, `sketch.edit`, which opens it again;
  2026-11-16); drag to reorder → `timeline.reorder`
  (an entry); the marker → the session-level evaluation cutoff of §0 (not an entry until §15
  decides); errors and conflicts come from `get_state`.
- **The browser.** The design as a tree (document, named views, origin, bodies, sketches,
  construction planes, axes and points); click selects, a double-click on a sketch edits it, right-click opens the
  item's menu, the eye hides (`browser.rs:1-6`). Hiding is UI state, saved with the design but not
  an undo step upstream (`document.rs:2403-2410`); NuoCAD keeps visibility out of the log too.
- **The S box.** S opens a fuzzy command search at the cursor over every command by name, id, tab
  and panel; recent first, pinned on top; Up/Down, Enter, Esc (`shortcut_box.rs:1-5`). NuoCAD:
  the same over the catalogue, which is why labels, tabs and panels are catalogue fields.
- **The marking menu.** Right-click opens a context list for the thing under the cursor; the
  optional radial menu adds eight commands around the cursor with Repeat at the top, a flick picks
  one (`context_menu.rs:1-6`); near an edge it opens inward (`ui-tour.md`). NuoCAD: the eight slots
  are a profile setting, the list is the catalogue filtered by what the reference under the cursor
  supports (`dependencies` in the overlay).
- **Navigation.** Wheel zooms at the cursor, middle pans, right-drag orbits; presets for other
  CAD packages; Shift snaps to standard views; the axis view's tips look along axes; Home frames
  the model (`navigation.rs:1-7`, `ui-tour.md`). NuoCAD: `view.navigate` and `view.apply` are the
  catalogue's view commands with degrees, not radians (§5).

## 12. MCP, control protocol and skills

**Keep from upstream's MCP** (`crates/mcp/src/`):

- Tool annotations that tell the whole truth (`readOnlyHint`/`destructiveHint`/`openWorldHint` by
  effect class; `idempotentHint` for reads), with a test that pins them.
- `batch` as one entry boundary with a named failing step (`failed {index, command, error}`),
  rollback by default.
- Compact replies: drop `bodies` when `created_bodies` is present, drop sketch keys that equal
  the `created` copy (`tools.rs:600-616`).
- Per-call file scope: file-io tools work inside an explicit allow-list of folders, never the
  working or home folder by default.
- `list_commands` as a real tool, and instructions and skills that name only real tools, checked
  by a test (`tests/agent-plugin.test.ts`, after upstream `crates/mcp/src/tests.rs:1173-1226`): NuoCAD's test loads
  every skill file, extracts backticked dotted identifiers outside code blocks, and checks each against the
  runtime's command list (plus explicit non-command allowlists); it refuses to pass unless more than 20 command names
  are checked.

**Keep from the control protocol** (`docs/control-protocol.md` and
`apps/solidcraft/src/control_server.rs`): a per-launch token, `0600` on disk, required on the first
request, constant-time compared; per-request `allow_paths`; a 60 s request timeout that answers
`{running: true}` and a `control.pending` call to fetch the late reply, with `busy` refused meanwhile
(per connection); **never re-send a `batch` after a transport error** (upstream's `Remote::call`
retries everything but `engine.batch` once, `backend.rs:153-189`); a 16 MiB line limit; requests
handled on the UI thread between frames (64 per frame) so a person and an agent never race.

**NuoCAD's recipe after a lost reply** (written into the skills too): call `get_operation(operationId)`;
`committed` → use the result; `unknown` → `get_state`, compare `revision` with the value before the
call, resend only if unchanged. For a batch, the same with the batch's `operationId`.

**What NuoCAD adds** (design.md, `docs/cad-api.md`): `intent` on every mutation; `expected_revision`;
`revision`/`head` stamps on every result; structured conflicts with a resolution path; `get_state`,
`get_history`, `get_operation`; Streamable HTTP on loopback (a browser tab through a local bridge, or
Electron's built-in listener) instead of stdio-only.

**Skills, re-authored.** Upstream's four skills teach: plan the part as numbers (parameters,
placement, every pick point, expected volume and bounding box); build in a few batches, one per
stage, risky steps alone; verify every stage with `measure` ("only a measure that matches the
computed values counts"); a traps list (XZ maps sketch y to −Z; picks snap; a cut that leaves the
volume unchanged has missed). NuoCAD keeps the discipline and rewrites the text against its own
tools: references by role instead of pick points; `get_state` instead of `inspect_design`; the
`operationId` recipe above; `intent` as a required sentence; the four failure outcomes (§7) and
what to do after each. The skill files are NuoCAD's, with no upstream text copied (§2.6).

## 13. Upstream tracking protocol

### 13.1 The ledger and a sample row

`docs/solidcraft-port-ledger.json` is the source of truth (schema
`docs/solidcraft-port-ledger.schema.json`, validated by `scripts/check-port-docs.sh`);
`docs/solidcraft-port-ledger.md` is rendered from it by `scripts/solidcraft-sync.sh --render` and
is stale if edited by hand. Top level: `schemaVersion`, `pin` (full SHA), `pinDate`, `pinVersion`
(the Cargo version of that commit, set with it by `ledger.ts set-pin`), `upstream` (the repository URL), `scope` (§1), `watch` (upstream
paths the sync reports commits for), `ui` (`baseline`: the upstream commit whose UI changes under
`paths` were last triaged; the UI moves on its own clock, since a pin move may leave its UI commits for later),
`renames` (old id → new id, hand-maintained: upstream keeps no alias table), `pending[]` (unresolved
compatibility events), `units[]`. Edit it with `bun scripts/ledger.ts` (`status`, `set-pin`,
`set-ui-baseline`, `reconcile`, `advance`, `port`, `add`, `pending add|clear`), which keeps the formatting,
appends notes as `<sha12>: <text>` and re-renders the markdown; `advance` moves `lastReconciled` only
for rows whose source file has no commit since, and refuses the others; `add` makes the `not_started` row of a
fixture or skill (the rows `gen-ledger-units.ts` does not generate) for `port` to fill. `reconcile`, `advance`, `port` and `add`
take `--repo <checkout>` and refuse a `--head` that is not a commit there (or, for `reconcile` and
`advance`, not a descendant of the row's `lastReconciled`). A write is validated and rendered under a lock and
refused when another run changed the ledger in the meantime; a refused or failed write changes nothing.

One unit, one row:

```json
{
  "id": "solid.extrude",
  "kind": "command",
  "source": "crates/engine/src/cmd/features.rs",
  "target": "src/ops/cadops.ts#solid.extrude",
  "status": "ported",
  "lastReconciled": "f9342aa8b6346716f67b43a993e9026d3084142e",
  "workflowTag": "unresolved",
  "notes": "pilot: distance and symmetric extents, positive/negative direction, single closed loop; taper, thin, to-object, join/cut/intersect not ported"
}
```

`kind` ∈ `command | featureKind | sketchModule | fixture | skill`; `status` ∈ `not_started | ported
| reconciled | dropped`; a `ported` or `reconciled` row must carry `lastReconciled` and an existing
`target`, a `dropped` row a note (`E_LEDGER_DISCIPLINE`). `workflowTag` ∈ `required | helpful |
unrelated | unresolved` for the rib workflow (§16). Rows for every in-scope id and feature kind are
generated `not_started` by `bun scripts/gen-ledger-units.ts` (existing rows kept, except that a `source` line in the
pin's file follows the pin; a source pointed at another file is left alone).

### 13.2 The pin and the sync script

The pin is the upstream commit the committed `docs/generated/` snapshot was extracted from;
`docs/generated/manifest.json` must agree (`E_MANIFEST`). `scripts/solidcraft-sync.sh --repo <path>
[--since <rev>] [--head <rev>] [--keep <dir>] [--no-catalogue] [--verbose]` (or `--render` alone, which takes no `--repo`) lists upstream commits and files per watched area from
`--since` (default the pin) to `--head` (default the checkout's HEAD), flags units whose `source`
path changed (one entry per source file and baseline, with every unit under it), diffs the catalogue between the pin's committed JSON and a head-side extraction into
a temp dir (ids and feature fields added or removed; a rename only when `renames` names it, else
remove plus add), and compares `params` docs tokenised (`name:` and `name?:` keys, the `?` included: a
type-level change) apart from wording; a wording-only change on a `ported | reconciled` unit is still an
event, because the prose carries units and conventions. Each `ported | reconciled` unit's `source` file
is compared against the unit's **own** `lastReconciled`, so advancing the global pin never hides an
outstanding change to that file (a change elsewhere, say in `eval.rs`, shows only in the watched-area
table); a `source` path that does not exist at head, or a `lastReconciled` head does not descend from,
is reported as changed rather than counted as zero commits. Params keys are every `name?:`, and a
`name:` that starts a clause outside `(...)` and `[...]` (after `,` `;` `|`, a sentence's `. `, or a
`{`, so an object's keys count), so prose such as `(positive: outward)` is wording; lists put
ported ids first with a word diff of their params doc, and flag a ported command whose ledger `source`
names another file than the registry. The git-only sections come first and print before any build:
watched areas, **build inputs** (`rust-version`, toolchain file, `build.rs` files, external crates in
`Cargo.lock`: what the extractor's `cargo fetch` and build will run with your rights), the **design file
format** (the last `crates/doc/src/format/v<N>/` folder, plus one while `pending/` holds changes),
**oracle cases** added, changed or removed (with their recipe ops and whether NuoCAD has the fixture),
**UI commits** since `ui.baseline`, and the ported units. `--no-catalogue` stops there, in seconds.
`--keep <dir>` keeps `head/` (the head-side snapshot, reused by a later run at the same head and
published by `solidcraft-extract.sh --publish --from <dir>/head`, so a pin move builds upstream once),
`events.json` (for `bun scripts/ledger.ts pending add`) and `ui-commits.txt`. A checkout behind its
upstream branch (as last fetched) gets a note on stderr. Unresolved events are persisted in
`pending[]` until a compatibility decision clears them. The head-side build removes the CLI binary a
previous revision left in the shared `CARGO_TARGET_DIR` and requires cargo's exit status, so a failed
build never runs a stale binary; `NUOCAD_FAKE_CLI` (the fixtures' stub hook) is refused with
`--publish`.

Output contract: stdout carries only the paste-ready markdown; stderr always one summary line
`checked N units at <pin>..<head>: X changed, Y params-changed, W wording-only, Z skipped, P pending, U ui commits`
(`X changed, catalogue not diffed, Z skipped, P pending, U ui commits` with `--no-catalogue`; `ui baseline
unusable` in place of `U ui commits` when `ui.baseline` is not in the checkout or not an ancestor of head)
plus diagnostics; exit 0 when the run completed (changes or not), 1 check failure, 2 usage, 3
environment; zero units checked is exit 1; "no structural difference detected" is never reported as
"reconciled". `--render` is the only mode that writes (the ledger markdown).

### 13.3 The weekly triage checklist

Start with upstream's roadmap diff, `git -C <path> diff <pin>..<head> -- ROADMAP.md docs/roadmap-detail.md`.
`docs/roadmap-detail.md` holds the milestone table and status: its diff names the milestones that moved.
`ROADMAP.md` is the short user page (what works today, each feature milestone's progress count): its diff names
the features that shipped or advanced. A feature either names inside the scope (§1) is a candidate for step 1
below.
Fixes to ported commands rarely reach the roadmap, so the script's report stays the authority on what
changed. Then run `/solidcraft-sync` (the Claude Code skill, `.claude/skills/solidcraft-sync/SKILL.md`)
or the script by hand, and for every reported item:

1. **New command?** Scope is by category (§1): a new id under an in-scope namespace is in scope
   already and gets a `not_started` row from `bun scripts/gen-ledger-units.ts`; the report lists it
   as "(in scope)". Take it out only when it belongs to an out-of-scope domain: add it to `exclude`
   with a reason in `scope.reasons`. A new namespace is listed under "needs a scope decision": add
   it to `prefixes` or to `excludePrefixes` with a reason (`check-port-docs.sh` fails with
   `E_UNCLASSIFIED` until it is classified).
2. **Changed params on a ported id?** A type-level change (a key appeared or vanished) is a
   compatibility event: decide *preserve behaviour* (NuoCAD keeps its contract, note it in the
   overlay's `rejectedModes`/`supportedVariants`), *adapt internally* (update the schema and the
   implementation, bump nothing public), or *document a breaking draft-contract change* (the overlay
   and `docs/cad-api.md` change; the example sequence still type-checks). Record the decision in
   the row's `notes` and clear the `pending[]` event.
3. **Changed `FeatureKind` field?** Same three choices for the op entry's params.
4. **New oracle case using in-scope commands?** Copy it as a fixture (§10) with an attribution row.
5. **Renamed id?** Add `old → new` to `renames`, rename the row's `id`, keep `upstreamId` history
   in `notes`.
6. **Format bump that changes semantics?** Upstream's `FORMAT` moves often (28 at the pin); only a
   change that alters what a feature *means* matters; note it against the affected variants. Check the change against the
   converter of design files (`src/solidcraft/`) and raise `SOLIDCRAFT_FORMAT` in `src/solidcraft/file.ts` once it reads the new format.
7. A ported unit's row is updated **in the same commit** as its code. **Status:** a row is
   `ported` until an upstream change to it after the port has been read; once one has, and its
   decision is in `notes` (preserve, adapt or a breaking change, "no change" included), it is
   `reconciled` (`bun scripts/ledger.ts reconcile <unit> --head <sha> --repo <checkout> --note
   "<decision>"`). A row whose source file had no commit is moved with `advance`, status unchanged.
8. **UI commits since `ui.baseline`?** The report lists them (all of them in `<keep>/ui-commits.txt`).
   Sort each into: ports a change to UI NuoCAD has; waits for a feature NuoCAD has not ported (a
   `TODOS.md` item); irrelevant. Port the first kind, list the second, then move `ui.baseline` to the
   head the triage read (`bun scripts/ledger.ts set-ui-baseline <sha>`). The skill's UI step has the
   read-only subagent prompt for this. The commits counted are those under the ledger's `ui` block paths: since 2026-12-07 upstream's
   shell lives in `crates/ui-kit` (ribbon, cards, toast, compass, history bar, browser tree, command search, start
   page), `crates/theme` (the tokens), `crates/look` (icons, IBM Plex fonts, themes), `crates/color/inputs` (the icon
   palette) and `crates/panel-layout` (docking) besides `crates/ui-egui/src`; `assets/styles/ui` is gone upstream.
   When upstream moves UI code to a new crate, add it to those paths.

Two things no script enforces, so the reviewer checks them in the ledger diff: a row never goes back
from `ported|reconciled` to `not_started` (drop it instead), and a `dropped` row is never revived (add a
new row). And a decided event recurs: the catalogue diff always runs from the pin, so an event that was
decided and cleared from `pending[]` is printed again under "New events" on every run until the pin moves
past it; the row's `notes` carry the decision, the reprint is expected.

### 13.4 Move-the-pin runbook

1. Read upstream's roadmap diff (`ROADMAP.md` and `docs/roadmap-detail.md`) between the pin and the
   new rev first (the milestones and features that moved, §13.3).
2. `scripts/solidcraft-sync.sh --repo <path> --head <new> --keep .context/sync-<new12>`; read its
   build inputs section **before** the build starts (toolchain, `rust-version`, `build.rs` files, new
   external crates: the extractor runs them), then the rest of the markdown.
3. For each changed parameter on a ported id: a recorded compatibility decision (13.3 step 2).
4. Unresolved events stay in `pending[]` (`bun scripts/ledger.ts pending add .context/sync-<new12>/events.json`,
   then `pending clear` the ones a decision settled); the pin can still move.
5. `scripts/solidcraft-extract.sh --publish --from .context/sync-<new12>/head --rev <new>` (no second
   build); `bun scripts/ledger.ts set-pin <new> --date <its date> --version <its Cargo version>`;
   `bun scripts/gen-catalogue.ts`; `bun scripts/gen-ledger-units.ts`; `bun scripts/gen-ui-assets.ts --repo <path>`
   and `bun scripts/gen-theme-tokens.ts --repo <path>` (the UI's icons, command list and theme tokens at the new
   pin, §11).
   Set `rev` for `solidcraft-sketch` in `kernel/sketch/Cargo.toml` to the new commit and run
   `scripts/kernel/solver-source.sh`, which fetches it and applies the fixes of `kernel/sketch/patches`. It names a
   patch that upstream has taken, which is then deleted with its row in `kernel/README.md` and in `ATTRIBUTION.md`, and
   one that does not apply any more. Then run `cargo update -p solidcraft-sketch` in `kernel/wasm-sketch/` to update
   `Cargo.lock`. The Rust version in `kernel/rust-toolchain.toml` is one for every crate of the kernel: if upstream asks
   for a later one at that commit, raise it together with `kernel/emscripten-version` and the base image in
   `kernel/Dockerfile`, as `docs/kernel-gate-km0.md` ("The toolchain") describes. The test in
   `tests/kernel-sketch-gate.test.ts` fails if the manifest names a different commit from the ledger.
6. Each ported unit: `reconcile` the ones whose change you read and decided, `advance` the ones the
   report did not list (13.3 step 7).
7. Update the pin facts: `scripts/check-port-docs.sh` (`E_STALE_PIN_FACT`) names every sentence that
   quotes a pin-dependent count (the guide's §1 scope sentence and generated-table counts,
   `docs/cad-api.md`'s registry, scope and token-budget figures) and every `ATTRIBUTION.md` row for
   `docs/generated/`; re-run `bun scripts/count-tool-tokens.ts --dry-run` for the token figures.
8. `scripts/test.sh` (D10 passes: manifest ↔ pin, ids, links, renders, schema, pin facts).
   Also run `scripts/kernel/lane-sketch.sh` (needs cargo) from the repository root to compare the new solver with
   PlaneGCS; run `scripts/test.sh --kernel` (which also needs Docker) only when the toolchain moved. If its counts
   moved, look at each difference, then write `scripts/kernel/sketch/expected.json` again (AGENTS.md, Testing).
9. Add a `CHANGELOG.md` entry naming the new pin's full SHA and the units ported or reconciled at it
   (AGENTS.md: every port iteration names its solidcraft commit).
10. Commit pin, snapshot, catalogue, ledger, changelog, the pin-fact docs and `ATTRIBUTION.md`, the regenerated UI
   assets (`src/ui/assets/icons`, `src/ui/generated`), any affected examples, any deleted patch in `kernel/sketch/patches`
   with its removed rows in `kernel/README.md` and `ATTRIBUTION.md`, and the changes to `Cargo.toml`, `Cargo.lock` and
   any toolchain files (`rust-toolchain.toml`, `emscripten-version`, `Dockerfile`) under `kernel/` (and `expected.json`,
   step 8) **together**.
   Ports of upstream changes go in their own commits after it.

### 13.5 Error code reference

Every code is defined once in `scripts/lib/errors.sh` (code → exit status → anchor → message
template), sourced by the bash scripts and mirrored as a constant in
`scripts/count-tool-tokens.ts`; `scripts/check-port-docs.sh` fails when a code is used without an
anchor here (`E_CODE_UNANCHORED`). A failure prints `CODE: what`, a `see:` line with the anchor,
and `fix:` on the last line. Exit codes: 1 check failed, 2 usage, 3 environment.

#### E_PREREQ
**What:** a required tool is missing (git ≥ 2.40, jq ≥ 1.7, python3 ≥ 3.11, bun ≥ 1.3, cargo and rustup for upstream builds, node ≥ 20 and npm for `scripts/package-check.sh`). **Fix:** the message names the install command. **Recovery:** install, rerun. Exit 3.

#### E_PIN_MISSING
**What:** no `--rev` and no `pin` in the ledger, or the revision is not in the checkout. **Fix:** pass `--rev`, create the ledger, or `git fetch` the checkout. Exit 2.

#### E_TOOLCHAIN
**What:** the rev's `rust-version` is newer than the installed `rustc`. **Fix:** `rustup toolchain install <ver> && rustup default <ver>` (named in the message). Exit 3.

#### E_ENUM_NOT_FOUND
**What:** `pub enum FeatureKind {` is not in the features file at the rev. **Fix:** `--features-file <path>`; if the enum moved or was renamed upstream, ask a human before changing the ledger. Exit 1.

#### E_ENUM_PARSE
**What:** the enum parser met an unbalanced brace, an unknown attribute or an unexpected line; the file and line are named. **Fix:** extend `scripts/lib/parse_feature_kinds.py` (the `syn`-based dumper is the recorded upgrade path). Exit 1.

#### E_CLI_SHAPE
**What:** `solidcraft-cli commands` did not print an array of `{id, label, params, …}`; the first unexpected shape is named. **Fix:** inspect the output by hand; update the extractor and this guide. Exit 1.

#### E_COUNT_MISMATCH
**What:** `--expect-commands` / `--expect-features` disagree with the extraction. **Fix:** run the sync, then update the expectation. Exit 1.

#### E_WORKTREE_EXISTS
**What:** the throwaway worktree path is already registered. **Fix:** `git -C <repo> worktree remove --force <path>; git -C <repo> worktree prune`. Exit 3.

#### E_BUILD
**What:** `cargo build --locked --offline -p <cli-package>` failed at the rev; the cargo tail is printed. **Fix:** `--cli-package` if the package was renamed at that rev (v0.1.x: `solvecraft-cli`), or install the rev's `rust-version`. Exit 3.

#### E_UNKNOWN_ID
**What:** a doc names a command id absent from the committed D8 JSON; the nearest id is given. **Fix:** a typo → use the nearest id; upstream-only → add to `scripts/port-docs-allowlist.txt`; a new upstream id → run `scripts/solidcraft-sync.sh`. Exit 1.

#### E_BROKEN_LINK
**What:** a relative link or `#fragment` in D2–D6 or `README.md` does not resolve. **Fix:** fix the path or the heading. Exit 1.

#### E_STALE_RENDER
**What:** a rendered file (`docs/generated/*.md`, `docs/solidcraft-port-ledger.md`, `docs/generated/cad-tools.md`) differs from a fresh render of its JSON; the diff and the re-render command are printed. **Fix:** run the command. Exit 1.

#### E_LEDGER_SCHEMA
**What:** the ledger JSON fails its schema; the row and JSON pointer are named. **Fix:** correct the row. Exit 1.

#### E_FEATUREKINDS
**What:** the §9 companion table's keys and the ledger's `featureKinds` differ; both set differences are printed. **Fix:** add or remove the row or the scope entry. Exit 1.

#### E_OVERLAY
**What:** the overlay's keys do not equal the scope, a `canonicalId` is not in the generated union, a `toolName` is duplicated, or a batch example fails validation. **Fix:** `bun scripts/gen-catalogue.ts`, or correct the authored entry or the batch. Exit 1.

#### E_MANIFEST
**What:** `docs/generated/manifest.json`'s `sha` is not the ledger's `pin`, or `solidcraft-commands.json` or `solidcraft-features.json` there carries another `sha` than the manifest (a mixed snapshot). **Fix:** the move-the-pin runbook (13.4), steps 5–10. Exit 1.

#### E_LEDGER_DISCIPLINE
**What:** a `ported | reconciled` row lacks `lastReconciled` or an existing `target`, or a `dropped` row has no note. **Fix:** complete the row in the same commit as the code. Exit 1.

#### E_CODE_UNANCHORED
**What:** a script uses an `E_*` code that has no heading in this section, or the TypeScript mirror disagrees with `errors.sh`. **Fix:** add the heading or regenerate the mirror. Exit 1.

#### E_STALE_PIN_FACT
**What:** a sentence in the docs that quotes a pin-dependent count (upstream's command count, the scope size, feature variants and same-file types, disabled commands, the tool count, the pin itself, and the pin in `ATTRIBUTION.md`'s `docs/generated/` rows) disagrees with the snapshot, ledger or overlay; or the sentence is gone. The checked sentences are the `FACTS` list in `scripts/check-port-docs.sh`. **Fix:** update the sentence (a pin move changes them all: §13.4 step 7); a reworded sentence needs its pattern in `FACTS` updated too. Exit 1.

#### E_UNCLASSIFIED
**What:** an upstream id at the pin belongs to no scope category (it is not under one of the ledger scope's `prefixes`, not in `ids`, and not under an `excludePrefixes` namespace), so it would fall out of scope without anyone deciding; or an `exclude` id or `excludePrefixes` namespace has no entry in `scope.reasons`. Usually upstream added a namespace. **Fix:** add the namespace to `prefixes` (in scope: its ids get `not_started` rows) or to `excludePrefixes` with a reason (out of scope); give every exclusion a reason. Exit 1.

#### E_ASSET_MISSING
**What:** an import op's asset (by content hash) is not in the log's container. **Fix:** restore the container; never re-read the original path silently. Exit 1.

#### E_NO_API_KEY
**What:** `scripts/count-tool-tokens.ts` needs `ANTHROPIC_API_KEY`. **Fix:** set it (never printed); or `--dry-run`. Exit 3, no retry.

#### E_AUTH
**What:** the API answered 401; the `request-id` is printed, never the key or any header. **Fix:** re-export the key. Exit 3, no retry.

#### E_MODEL
**What:** the API answered 404 for the model id. **Fix:** `--model <id>`. Exit 2.

#### E_RATE_LIMIT
**What:** 429 or 529 after the SDK's three retries with backoff. **Fix:** wait, rerun. Exit 3.

#### E_NETWORK
**What:** the request did not reach the API. **Fix:** check the connection or proxy. Exit 3.

#### E_RECORD_CALL
**What:** `scripts/project.ts record`: a call in a `tests/sessions/*.calls.json` file was refused, landed a failed step, or landed where the file says it is refused; the call's index and intent are named. **Fix:** correct the call or its `refused` code (`tests/sessions/README.md`). Exit 1. The loader's own codes (`E_LOG_*`, `E_PROJECT_*`) are listed in `src/log/file.ts` and `src/project/container.ts`.

#### E_RECORD_THUMBNAIL
**What:** `scripts/project.ts record`: a demo's calls recorded, but the log they wrote does not open again in a fresh runtime, so the gallery's picture (`src/runtime/thumbnail.ts`) cannot be drawn; nothing is written. **Fix:** the message names why the log does not open: a defect in the recorder or the loader, not in the calls file. Exit 1.

#### E_REPLAY_DIFFERS
**What:** `scripts/project.ts replay`: a recorded session builds something else than its golden file at the entry named, with its intent and what moved. **Fix:** fix the change that moved it, or, when the move is meant, write the golden again (`scripts/project.ts golden`) and say why in the commit. Exit 1.

#### E_AUDIO
**What:** `scripts/project.ts audio`: the voice note was not added to the project: its revision is past the log's, the file is not audio the app plays (webm, ogg, m4a, mp3, wav, aac, flac), or `addAudio` (`src/project/audio.ts`) refused it (an empty clip, a duration out of range, a taken id, an `audio.jsonl` this version cannot rewrite, 5,000 notes already, or a design that would grow too large to open). **Fix:** the revision the note belongs to is 0 to the log's entry count (`check` prints it); convert the clip to a type named; delete notes the design no longer needs (Preferences › Shortcuts › Voice Notes… in the app) when it is too large. Exit 1.

## 14. Known upstream problems not to inherit

Found when upstream was read at `f9342aa8`; filing them upstream is a `TODOS.md` item, which names
the files. What each means for a port:

1. **Descriptions that lie about the renderer** ("CPU render" for a GPU path): NuoCAD's tool
   descriptions are generated from the catalogue and tested against the implementation's declared
   effects, never hand-written in two places.
2. **A retry that may apply a mutation twice** (`Remote::call`): NuoCAD's `operationId` makes every
   retry idempotent; the recipe in §12 replaces upstream's "inspect the design before sending it
   again".
3. **Unvalidated command params**: the overlay's `paramsSchema` is the contract; `execute` refuses what it
   excludes (a registry command by the schema itself, one implemented by hand by its own checks, which the tests of
   §2.7 step 4 hold to it); `BadParams` names the JSON pointer.
4. **Stale skill text** (edge picks "no distance limit" while the code refuses far picks): skills
   are tested against the catalogue and the implementation; picks do not exist (references do).
5. **Two batch caps** (1,000 JSON-RPC messages vs 10,000 steps): one cap, declared in the overlay.
6. **Stale `NOTICE`, broken `LICENSE` link, two repository URLs**: `scripts/check-port-docs.sh`
   checks links; `ATTRIBUTION.md` and `NOTICE` are updated in the same commit as any port.
7. **`cmd.<dotted id>` vs `cmd.<underscored>` keys in the i18n tool**: NuoCAD's labels are catalogue
   fields, not catalogue-adjacent files.
8. **Whitespace runs in tool descriptions**: generated descriptions are normalised.
9. **An unreachable `control.pending` path from MCP**: NuoCAD has `get_operation`.

Quality floor to beat, not to inherit: action matrix 85.9% (faces 60.9%), robustness 53.8% clean. A
test before a port (§10) is how a bug stays upstream.

## 15. Unresolved feasibility questions and the acceptance scenario

**Reduced scenario, passed 2026-10-19** (`tests/pilot.test.ts`, "reduced §6.15 acceptance scenario"):
a downstream edge reference by role (the four vertical edges of an extrude, filleted r=5: 10 faces,
volume 40·30·20 − (4−π)·25·20 to 1e-9); a parameter edit that replays (the rectangle widened to 50
by `amend`; the role bindings survive, the extrude memo misses, the fillet memo misses, volume
50·30·20 − (4−π)·25·20); a conflict repair (the extrude retracted: the fillet is an `orphan`
conflict with the owner's intent as its phrase and no body; a new extrude; four `rebind`
resolutions; the fillet rebuilds on the new producer, 10 faces, volume 50·30·25 − (4−π)·25·25).
Plus: a committed evaluation failure repaired by amend; a stale `expected_revision`; an idempotent
retry; undo and redo as head entries.

**What the pilot measured against the feasibility questions:**

- *Do truck's oracle numbers survive on OCCT?* For the three pilot cases (box, symmetric extrude
  on XZ, box with every edge rounded r=3) volume, area, centre of mass, bounding box and **face
  count** match upstream's analytic `expected.json` to 1e-9 relative (26 faces for the rounded
  box: 6 planes, 12 quarter cylinders, 8 sphere octants, the same decomposition truck reports).
  The hard cases (fillets meeting at acute corners, blends over blends, shells) are untested.
- *Do roles survive?* `side:<curve>` and `<A>|<B>` edge roles survived a parameter edit and a
  producer swap without a geometric fallback. They are derived from the profile's curve ids and
  the sketch frame, not from OCCT sub-shape order, which is what makes them stable.
- *Marker versus head.* Not exercised; the mismatch stands as recorded in §0.
- *Solver.* planegcs (FreeCAD's solver, LGPL, WASM) solved the rectangle's horizontal/vertical
  constraints in under a millisecond after an 8 ms module load; the report carries `dof`,
  `redundant`, `conflicting` and the solver's name. Oracle values that depend on a solver are
  tagged `solver: "planegcs"` in the report; none of the three pilot cases depends on one.
- *Cost of the kernel in the agent loop.* OCCT loads in ≈80 ms (bun, Apple Silicon); the pilot's
  suite (`tests/pilot.test.ts`), with every replay rebuilding from the log, runs in ≈0.4 s. Replays are cheap enough that
  the pilot rebuilds the whole path on every mutation and relies on the memo only for correctness.

**Still open before the broad API is committed:** the `start|top|bottom` cap rule; the rollback-marker semantics; the exposure-policy eval (`TODOS.md`). (Immutable assets in `.nuocad` containers and linked STEP fallback copies landed 2026-11-18 and 2026-12-20; the names of copies, upstream's `@F<k>.<i>`, were settled with move and mirror 2026-12-22 and with patterns 2026-12-25, §6.)

**The full acceptance scenario** the first implementation must pass before the broad API is
committed (plan §6.15), measured by correct geometry, repair frequency, silent-error rate, latency
and model cost: a patterned feature with a downstream reference into one instance; a downstream
edge reference; a parameter edit; a conflict repair; undo; reload from the log (a fresh process
replays the entry stream to the same measures); a rollback with a later amendment (the
marker/head mismatch: upstream keeps the amendment, a `head` move would hide it, so NuoCAD needs
the session-level cutoff or a decision); an import whose original file is deleted before reload
(`E_ASSET_MISSING`, never a silent re-read). The cheat sheet's pairs (feature → op, marker → `head`,
snapshot undo → `head` move, face name → `role`) hide different state and identity semantics;
solidcraft's roles and oracle numbers come from truck while NuoCAD runs OCCT (different face
decomposition for blends over blends, different tolerances); "no geometric fallback" turns every
naming mismatch into a conflict, which is the point, and also the cost to measure.

## 16. Roadmap

Decided at the gate (uc4c): **a human-usable CAD app first, for human testing, before any AI
workflow such as the rib construction.** *(Amended 2026-12-20: decision 2 of `docs/plans/2026-12-20-agent-plugin.md`
lifted the gate for agent workflows while keeping the rib knowledge-library workflow after the core CAD milestones.)* The order follows the UX command map (§11), so a person
can sketch, build, edit the timeline and export by hand and find it trustworthy; the knowledge-driven
workflow comes after that milestone. Each in-scope command keeps a `workflowTag` for the rib
workflow (`parts/aircraft/rib.solid-sheet.md`; the file is empty today, so every tag is
`unresolved` until GATE-WRITE-ONE-UNIT lands or the owner approves a provisional workflow spec) as
ledger metadata, not as the order. Broader coverage stays in this guide as compatibility scope, not
as an implementation commitment.

| Milestone | Units (ledger rows) | Done when |
|---|---|---|
| 0. Pilot (done 2026-10-19) | `sketch.create`, `sketch.rectangle.two_point`, `sketch.finish`, `solid.extrude`, `solid.fillet`, `inspect.measure`; `Sketch`, `Extrude`, `Fillet` subsets; three oracle fixtures | `tests/pilot.test.ts` green |
| 1. Sketch by hand (its oracle and DOF checks pass since 2026-11-21) | the app shell ported from `ui-egui` (landed 2026-10-20 with the pilot commands' UI: create sketch, 2-point rectangle, finish, extrude and fillet with live preview, measure, timeline edits, undo/redo); the full sketch model and vocabulary (§8), `sketch.line`, circles, arcs, polygons, slots, `sketch.dimension`, the 13 `sketch.constraint.*`, trim/extend/offset/mirror/fillet/chamfer, `sketch.inspect`/`solve`, the recipe translator (§10); landed with it, ahead of their milestones: splines, ellipses and Curvature, sketch patterns, reference geometry (`sketch.project`, `intersect`, `include_3d`, `break_link`, `redefine`, a sketch on a face) and `sketch.export_dxf` | the 8 sketch-focused oracle cases pass (`tests/oracle.test.ts`) and DOF and redundancy are reported (`tests/sketch-dof.test.ts`), both since the eight sketch packages merged on 2026-11-21; a person draws a dimensioned profile in the React sketcher (the owner's check by hand). What the packages left ("where the merged features collide" and "what the parallel merges left") was closed on 2026-11-22 (`TODOS.md`, Completed); what that round left was fixed on 2026-11-23 but the UI half of sketch axes and model edges as operands, which stays in `TODOS.md`, "Sketch: what the 2026-11-22 round left" |
| 2. Solids by hand | `solid.revolve`, `loft`, `sweep`, primitives, `chamfer`, `shell`, `draft`, `hole`, `combine`, `mirror`, patterns, `split_body`, `press_pull`, `offset_face`, `face.delete`, `move`, `scale`, `remove`; `construct.*`; the `to`/`through_all` extents and join/cut/intersect; landed ahead of the rest: `combine`, `solid.emboss` (flat) and the extrude's join/cut/intersect (2026-12-13), `solid.emboss` (cylinder wall) and the extrude's taper, Through All, Two Sides and To Object (2026-12-14), `solid.hole` (2026-12-18), `solid.pipe` and `solid.sweep` along planar and 3D sketch curves (2026-12-20, W9's first part of `docs/plans/2026-12-18-3d-sketches.md`), `solid.revolve` and `solid.loft` with `surface.revolve`, `surface.sweep` and `surface.loft` (2026-12-20, slice T3 of `docs/plans/2026-12-07-surfaces.md`), `solid.remove` (2026-12-21), `solid.chamfer`, `solid.move`, `solid.mirror`, `solid.coil`, `solid.thread`, `construct.plane.offset` and `construct.plane.at_angle` (2026-12-22), `solid.shell`, `solid.sweep` twist, `solid.box`, `solid.cylinder`, `solid.sphere` and `solid.torus` (2026-12-23), and `solid.split_body`, `solid.pattern.rectangular` and `solid.pattern.circular` (2026-12-25), and the rest of `construct.*` (2026-12-27) | the 30 sketch+extrude(+fillet) oracle cases pass; the action-matrix ratchet runs on the pilot corpus |
| 3. Edit by hand | `parameters.*` + `expr.evaluate` with the `ExpressionEvaluator` seam (landed 2026-12-20, step P1); `timeline.*` (edit, redefine, reorder, suppress, delete, dependents, rollback with the §15 decision); undo/redo in the UI, the browser and the S box (landed) | a parameter edit replays in the UI with the §7 outcomes visible; conflicts are resolved in a dialog |
| 4. Files and views | STEP/STL/3MF/OBJ import and export, DXF of sketch profiles (landed 2026-11-21), immutable assets (§3, `.nuocad` container landed 2026-11-18), `view.*` (agent views V0–V11 landed 2026-12-19–23); export refused while any step is unbuildable (design.md); landed ahead of the rest: STL and 3MF export (`file.save_mesh`, 2026-12-16), STEP export and import (`file.export_step`, `file.insert_step`, 2026-12-20), and STL, OBJ, PLY, 3MF and glTF import as mesh bodies (`file.insert_mesh`, 2026-12-20) | round-trips measured against the oracle values |
| 5. Human testing milestone | everything above, a person's week with the app, bugs filed and fixed | the owner uses it for a real part |
| 6. Agent surface | the MCP server (`nuocad/mcp`, `nuocad-mcp`, `batch`, landed 2026-11-23), `nuocad-bridge` + agent views (V0–V11, 2026-12-19–23), the agent plugin and re-authored skills (`plugins/nuocad/`, §12, 2026-12-20), the token floor (D12), the exposure-policy eval (`TODOS.md`) | the example sequence runs over MCP from Claude Code and Codex |
| 7. The rib workflow | GATE-WRITE-ONE-UNIT, the knowledge unit, tags resolved | a knowledge unit changes an engineering decision on replay |

The milestones' order stands (owner, 2026-11-18). `docs/plans/2026-11-18-extensions-mesh-assemblies.md`
hangs NuoCAD's own work on them: spline curves, its step S1, landed 2026-11-18 with ellipses and Curvature; loft of
milestone 2 is what the first extension, Wingwright Studio's wing builder, waits for (K1; upstream's `solid.loft`
landed 2026-12-20, the point-list loft is still to come), and mirror, revolve and combine follow (K2, K3; combine
landed 2026-12-13, revolve 2026-12-20, mirror 2026-12-22); upstream's component tree and placements came in with its
steps C1 (2026-12-18) and A1 (2026-12-20), mirroring as upstream's `component.mirror` in place of the mirrored
placements first planned (its decision 46).

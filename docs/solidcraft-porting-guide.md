# solidcraft porting guide

Deliverable D2 of `docs/plans/2026-10-18-solidcraft-port-plan.md`. Status: **in progress**.
Section 2 (Legal) is written; the other sections are placeholders until their plan step lands
(§0 and §3–§8 with the bounded guide before the pilot slice, the rest after it). The findings this
guide rests on are in `docs/solidcraft-investigation.md`; the generated tables it links are in
`docs/generated/`; the ledger is `docs/solidcraft-port-ledger.json`.

Pin: solidcraft `f9342aa8b6346716f67b43a993e9026d3084142e` (2026-10-19, version 0.16.2).

## 0. First ten minutes

_Partial: the pilot's lessons are in; the cheat sheet and links fill in with plan step 4._

Three commands, from a clean checkout (bun ≥ 1.3, python3 ≥ 3.11, jq ≥ 1.7; cargo only for the
upstream extractor):

```sh
bun install --frozen-lockfile
bun run check      # tsc over src/, tests/ and (once written) spec/
bun run test       # vitest: the pilot slice against three upstream oracle cases, ≈0.5 s
```

Where to look first: `src/ops/cadops.ts` (the six pilot methods and the log verbs),
`tests/pilot.test.ts` (the oracle cases and the acceptance scenario, written as an agent would
call the ops), `src/kernel/replicad.ts` (the only file that knows OCCT), `src/sketch/planegcs.ts`
(the only file that knows the solver), `src/log/document.ts` (the append-only log).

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

## 1. Purpose, scope, and the one-sentence rule

_Pending (plan step 4)._ The rule: **port behaviour and data, not Rust.**

## 2. Legal

### 2.1 Which licence NuoCAD takes solidcraft under

solidcraft is dual-licensed "MIT OR Apache-2.0" (`Cargo.toml:10` at the pin; `LICENSE-MIT`,
`LICENSE-APACHE`). NuoCAD takes it under the **MIT option**, because NuoCAD is MIT and the design
doc forbids copyleft dependencies but not permissive ones. The Apache option is never invoked, so
its patent-grant and NOTICE-propagation clauses do not apply; the MIT notice is what travels.

What that costs: keep solidcraft's copyright and permission notice with any substantial copy of
its code, and say where code was adapted. NuoCAD does both in two files that already exist:

- `NOTICE` reproduces the solidcraft MIT notice ("Copyright (c) 2026 SolidCraft contributors")
  verbatim and names what is not taken.
- `ATTRIBUTION.md` lists every adapted file with its upstream path and the upstream commit it was
  taken from.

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

The marker string `Adapted from solidcraft` is what the attribution checker (a `TODOS.md` item;
it lands with the first ported file) greps for and cross-checks against `ATTRIBUTION.md`.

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

- Icons (`assets/icons`, drawn in code upstream but still assets), screenshots
  (`docs/screenshots`), fonts (`assets/fonts`, SIL OFL; NuoCAD's UI uses its own font choice),
  localisation files (`assets/locales/*.json`; the English labels in the registry are the command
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
4. No file from the §2.6 list.

## 3. Layer map

_Pending (plan step 4)._

## 4. Command → interface → MCP mapping rules

_Pending (plan step 4)._

## 5. Unit conventions

_Pending (plan step 4)._

## 6. Entity references

_Partial: what the pilot settled; the full vocabulary table comes with plan step 4._

- A reference is `{ step, index?, role? }`. The pilot resolves by `role` when given, else by `index`.
  Roles are what survive a replay: indices are stable only for one build.
- **Roles an extrude exposes** (`src/kernel/replicad.ts`, `extrudeTopology`): faces `top` (the cap at
  the far end of the extrusion), `bottom` (the cap on the sketch plane), `side:<curveId>` (the wall
  grown from that profile curve); edges `<roleA>|<roleB>` with the two face roles sorted, so the
  vertical edge between `side:l1` and `side:l2` is `side:l1|side:l2` and a top rim edge is
  `side:l1|top`. Upstream's cap rule (`start|top|bottom` chosen by cap height,
  `crates/doc/src/lineage.rs:414-425`) is **not** adopted yet: the pilot has two cap roles. Decide
  when the extent variants (to-object, two-sided) are ported.
- **A fillet's output is not addressed yet.** Its faces and edges get `face:<k>`, `edge:<k>` from
  `GeometryKernel.topology`, which is inspection-only. Upstream's `blend:<edge>` and `inner:<face>`
  roles are the next unit to port.
- **No geometric fallback, measured.** A reference whose role does not exist on the producer at
  call time is refused with `UnresolvedReference` and the list of roles that do exist (nothing is
  appended). A reference that stops resolving on replay (the producer was retracted, or an
  amendment removed the role) becomes a `conflict` on the owning step: `reason: "orphan"`,
  `conflictKey = owner:producer:role`, `phrase` = the owner's `intent`, `candidates` = the roles the
  producer exposes now. The step stays `conflict`, its body is not produced, `get_state` lists it,
  and every later mutation carries it as a warning until a `resolution` entry answers it.
- **Resolutions are entries**: `{ rebind: ref }` or `{ retract: true }`, keyed by `conflictKey`,
  latest on the path wins. A rebind may name a producer that sits **later** on the path than the
  consumer (the repair "retract the extrude, extrude again, point the fillet at the new one"): the
  replayer defers a step until its declared producers have run, so the dependency graph, not the
  log order, decides execution (design.md "Replay": each op declares the entity set it consumes;
  `Replayer.producersOf`).
- Sketch entity ids are ported as-is: `p1`, `l1`, `c1`, `d1`, per-kind counters, never reused.

## 7. Behavioural invariants to port as rules

_Partial: the pilot's four failure outcomes are implemented and tested; the rest comes with plan step 4._

The four outcomes, as `tests/pilot.test.ts` exercises them:

| Outcome | What the pilot does | Next safe action |
|---|---|---|
| (a) **rejected command** | `UnknownCommand` (with the nearest id), `Disabled` (the precondition and the command that satisfies it), `BadParams` (JSON pointer, expected form), `UnresolvedReference` (candidate roles) are returned as values; **nothing is appended**, `revision` is unchanged | fix the arguments, retry |
| (b) **committed evaluation failure** | a fillet of 50 mm on a 10 mm box: the entry lands, the step is `failed` with `EvaluationFailed { sideEffects: "committed" }` carrying OCCT's message (`StdFail_NotDone: BRep_API: command not done`), `revision` advanced, the extrude's body is still there (partial geometry), dependents are skipped | `amend` the step (the test amends the radius to 2) or `retract` it |
| (c) **rolled-back batch** | not in the pilot (no `batch` yet) | – |
| (d) **unknown transport outcome** | every mutation carries a client `operationId`; a retry with the same id returns the committed result and appends nothing; `getOperation(id)` answers `committed(revision)` or `unknown` | call `get_operation` before resending |

Also measured in the pilot, worth stating as rules:

- **The kernel instance survives its own failures.** replicad-opencascadejs 1.1.0 (OCCT, WASM
  exceptions on) throws a catchable `WebAssembly.Exception` for an impossible fillet and the next
  build on the same instance succeeds. The adapter turns the exception into `KernelFailure` with
  the OCCT message; no process boundary is needed for this failure class (design.md's SCAFFOLD
  question; traps such as `unreachable` remain untested).
- **`expected_revision` is required and compared to `revision`, never to `head`.** A stale value is
  refused with `Conflict { currentRevision, changelog }` where the changelog lists the entries since
  the stale revision with their intents.
- **Reads are not entries.** `inspect.measure` and `get_state` take no `meta` and append nothing.
- **Undo and redo are `head` entries**: `revision` advances, `head` moves, the log never loses an
  entry. A redo after a new append is refused (`Disabled`).
- **Memo keys must include the producer's content hash.** The first pilot run missed it (the sketch's
  hash was recorded under the finish step's id, so an amended rectangle hit the extrude's memo);
  the test for "a parameter edit that replays" caught it. The rule: a consumer's key hashes the
  producer's *content*, recorded under the producer's step id.

## 8. Sketch model and solver seam

_Pending (plan step 4)._

## 9. Feature semantics

_Pending (plan step 4)._ Fields column: `generated/solidcraft-features.md`.

## 10. Tests

_Pending (plan step 4)._

## 11. UX command map

_Pending (plan step 4)._ Registry columns: `generated/solidcraft-command-map.md`.

## 12. MCP, control protocol and skills

_Pending (plan step 4)._

## 13. Upstream tracking protocol

_Pending (plan step 4)._ The error code reference lives here; anchors `#e_prereq` … `#e_network`
are reserved for the codes in `scripts/lib/errors.sh`.

## 14. Known upstream problems not to inherit

_Pending (plan step 4)._ The list is `docs/solidcraft-investigation.md` §16.

## 15. Unresolved feasibility questions and the acceptance scenario

_Partial: the reduced scenario has run; the full scenario list comes with plan step 4._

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
- *Cost of the kernel in the agent loop.* OCCT loads in ≈80 ms (bun, Apple Silicon); the whole
  suite, with every replay rebuilding from the log, runs in ≈0.4 s. Replays are cheap enough that
  the pilot rebuilds the whole path on every mutation and relies on the memo only for correctness.

**Still open before the broad API is committed:** the `start|top|bottom` cap rule; roles for blend
faces; patterns and copies (`@F<k>.<i>` names); the rollback-marker semantics; imports whose
original file is deleted before reload; the exposure-policy eval (`TODOS.md`).

## 16. Roadmap

_Pending (plan step 4)._ Order decided at the gate (uc4c): a human-usable CAD app first, the rib
workflow after it.

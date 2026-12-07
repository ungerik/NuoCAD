<!-- /autoplan restore point: "/Users/erik/conductor/workspaces/NuoCAD/hanoi/.gstack/tmp/autoplan/ungerik-solidcraft-cad-abstraction-investigate-autoplan-restore-20261018-095751.md" -->
# Plan: port solidcraft's CAD user experience to NuoCAD by guide, not by hand

Date: 2026-10-18. Branch: `ungerik/solidcraft-cad-abstraction-investigate`.
Status: APPROVED 2026-10-19 at the /autoplan gate (gate_rev 2): uc1b, uc2b, uc3a, uc4c, uc5a, d1a–d6a, p1a.
Upstream: `~/Projects/solidcraft` at commit `f9342aa8` (2026-10-19, pulled on the owner's request during implementation; the review ran against `b685b730` of 2026-10-18), Cargo version 0.16.2.
Inputs: `docs/design.md` (approved 2026-07-31, last revised 2026-10-15), `docs/cad-landscape.md`,
and this session's read of solidcraft (licence, workspace, command engine, MCP, CLI, document
model, sketch solver, naming, tests, churn).

## URGENT, outside this plan

None.

## Implementation plan

### 1. Direction, and what changed

The owner's direction on 2026-10-18: port solidcraft's **complete basic CAD user experience**
(sketch → features → parametric timeline, with its sketch solver) to NuoCAD's web TypeScript
stack. NuoCAD is not a desktop app; it is a **repository of components that AI uses for CAD
workflows**. Every user-level CAD capability ("loft this", "chamfer here", "intersect those
sketch lines for a reference point") becomes a method on a **TypeScript interface** with our own
solvers behind it, swappable, and every interface method is also offered as an **MCP tool**.

solidcraft moves too fast for a one-off port (see §3), so the deliverable of this plan is a
**porting guide** plus the artefacts that make repeated porting mechanical. No application code is
ported in this plan beyond the pilot slice of step 3b. The guide is the contract under which
code is ported afterwards.

This revises three calls in `docs/design.md`, and the plan records them as owner decisions rather
than silently overriding the doc:

| design.md said | Now | Why |
|---|---|---|
| OP-LAYER is "*not* a port"; write a small op set (extrude, cut, hole, chamfer, offset) | OP-LAYER becomes a guided port of solidcraft's command vocabulary and semantics, scoped to basic CAD | The vocabulary exists, is MIT, is tested against 83 oracle cases, and is already agent-proven over MCP |
| v1 has no sketcher; constraints "later", via `@salusoft89/planegcs` (LGPL) | The sketch model, constraint vocabulary, DOF reporting and tests are in the port scope behind a `SketchSolver` seam; planegcs is the first implementation, solidcraft's own LM solver a later second one (gate decision uc2b, 2026-10-19) | The seam makes the solver swappable either way; design.md already accepts planegcs as LGPL WASM; the numerics (21k lines of Rust) are the one part with no agent-facing behaviour, so their port waits for a licence or behaviour gap |
| "Fillet and chamfer as a general op surface" is not v1 | Fillet, chamfer, shell, draft, hole, patterns, mirror, loft, sweep are in scope as interface methods; implementation order is the guide's roadmap, not this plan | "Complete basic CAD functionality" is the owner's stated scope |

Gate decisions of 2026-10-19 that shape the steps: a **blocking pilot slice** precedes the full
contract and the automation (uc1b); a **human-usable CAD app comes first**, for human testing,
before any AI workflow such as the rib construction (uc4c); the upstream relationship stays
continuous reconciliation (uc3a); the product name stays NuoCAD in prose with placeholder
identifiers (uc5a).

Unchanged: the append-only log, `intent` on every mutation, `expected_revision`, `(stepId, index,
role?)` entity ids, mm units, the knowledge library as the product, MIT licence, no AGPL.

### 2. What was found (summary; full report is deliverable D1)

- **Licence: usable.** `LICENSE-MIT` (Copyright (c) 2026 SolidCraft contributors) OR
  `LICENSE-APACHE`; `Cargo.toml` `license = "MIT OR Apache-2.0"`. The vendored truck crates are
  Apache-2.0 (not ported: kernel). Fonts are SIL OFL (not needed). FreeCAD is run as a separate
  program for oracle values only; nothing LGPL is linked. Obligations when taking code: keep the
  copyright and permission notice, and list adapted files (solidcraft itself keeps an
  `ATTRIBUTION.md` and `NOTICE`; NuoCAD will do the same).
- **One command surface.** 396 registered commands at `f9342aa8`, 1 of them planned [measured: `solidcraft-cli commands`, extracted by D8 on 2026-10-19; 393 at the review pin `b685b730`; a grep for literal ids undercounts because `inspect.silhouette` and `file.export_view_dxf` register through a `CMD` constant and `surface.fillet` through the `planned!` macro], each a `CommandSpec`
  with a dotted id `<area>.<thing>[.<variant>]`, JSON params, a prose params doc, `enabled`, and
  `run` (`crates/engine/src/cmd/mod.rs:97-120`). Toolbar, dialogs, scripts, CLI, control channel,
  browser `window.solidcraft`, and MCP all call `Session::execute(id, params)`
  (`crates/engine/src/lib.rs:662`). Programmatic calls never open dialogs.
- **Persistent form:** `enum FeatureKind` (71 variants [measured: grep of `crates/doc/src/document.rs:523-1566`], serde `tag = "type"`,
  `crates/doc/src/document.rs:523-1566`) inside `Feature {id, name, suppressed, body_names,
  param_names, edge_names, face_names, …}`; the timeline is a `Vec<Feature>` with a rollback
  `marker`. Evaluation is a linear replay with a chained fingerprint per feature and a
  content-addressed cache (`crates/doc/src/eval.rs:1188`). Undo is whole-document snapshots.
- **Kernel boundary:** no trait; `crates/kernel` exposes an opaque `Body` and free functions
  (`extrude`, `revolve`, `loft`, `sweep`, `boolean`, `fillet`, `chamfer`, `shell`, `draft`,
  `split_by_plane`, …) taking edges and faces as points; panics are caught by `guard`. Upstream
  is replacing truck with "solidcore" (#1597). The boundary is the right seam for NuoCAD's
  `GeometryKernel` interface over replicad/OCCT.
- **Sketch:** own model (`SPoint`, `CurveKind {Line, Circle, Arc, Ellipse, Spline, Conic}`, 33
  constraint kinds incl. dimensions, links for project/include/intersect/text) and own solver
  (Levenberg–Marquardt on finite-difference Jacobian, connected components, constructive seed,
  DOF and redundancy analysis; `crates/sketch/src/solver.rs:1-42`).
- **Naming:** lineage names from exact kernel history (`F5:side:l1`, `F2:top#[…]`, edges
  `A|B~k`), lookup by name → alias → nearest piece → stored point with a warning; unverified
  names are flagged (`docs/book/src/dev/naming.md`).
- **MCP:** 15 hand-written tools over stdio (`crates/mcp/src/tools.rs:62-282`): `execute`,
  `batch` (all-or-nothing via engine checkpoints), `list_commands`, `inspect_design`, `measure`,
  `body_topology`, `set_parameter`, `screenshot`, `export`, `undo`, `redo`, `new_design`,
  `open`, `save`, `crash_reports`. Annotations per tool, per-call file scope, two error layers
  (`-32602` vs `isError`), compact replies, no `structuredContent`, command params not
  schema-validated. No MCP in the browser; `window.solidcraft.execute` instead. Four Agent Skills
  (`skills/`) teach plan-as-numbers, batch, verify with `measure`; CI checks the skills name only
  real tools.
- **CLI:** `run`, `eval`, `script`, `snapshot`, `render`, `exec`, `commands`, `recipe`,
  `oracle`, `fuzz`, `mcp`, `crashes`, `licences`, `gpu`. Two JSON formats: command scripts
  (`{"commands":[{command, params}]}`) and oracle recipes (`{"features":[{op,…}]}` translated by
  `apps/solidcraft-cli/src/recipe.rs`). Tests worth taking as fixtures: 83 oracle cases
  (`tests/oracle/*/recipe.json` + `expected.json`; 83 case folders [measured: `ls tests/oracle`], 62 analytic and 21 FreeCAD per `docs/oracle.md`), action matrix
  (35,576 actions, ratchet baseline), robustness fuzz goldens, crash report = design + `replay.json`.
- **Scale and churn:** repo created 2026-10-07; 1,481 commits; ~380k lines of Rust in 13 crates
  (ui-egui 94k, engine 87k, kernel 85k, doc 44k, sketch 22k, mcp 2.8k). 100–250 commits per
  day; v0.1.0 on 10-09 and v0.10.0 on 10-14; design format at v26 plus pending files. Files
  touched in the last 7 days: ui-egui 1,845, engine 1,360, kernel 959, doc 804, sketch 211,
  mcp 86.
- **Fusion idiom.** Tabs SOLID / SKETCH / SHEET METAL / PLASTIC / ASSEMBLE; command names like
  Press Pull, Hole, Thread, Shell; a strict policy of no Autodesk assets or help text. NuoCAD
  inherits the idiom, and the policy.

### 3. Why a guide, not a port

- Hand-porting 380k lines once leaves NuoCAD frozen at `f9342aa8` while upstream lands ~1,000
  commits a week. The guide defines **port units** keyed by command id, feature kind, sketch
  module and test case, and a **ledger** that pins each unit to the upstream commit it was last
  reconciled with. A sync step then lists what moved per unit.
- The port is a **translation of a data model and semantics**, not of Rust. Rust-specific
  machinery (egui, wgpu, truck, serde migrations, crash hooks) is not ported; its *behaviour*
  (commands never open dialogs, failures leave the design unchanged, hostile params never crash)
  is ported as rules.

### 4. Scope

*(2026-12-04, owner: the scope is defined by category, not by a list of commands. A category is an
upstream namespace; every id in an in-scope namespace is in scope, including ids upstream adds
later, with named exceptions. In scope since: every sketch primitive (construction lines, 3D
sketches, DXF/SVG/airfoil import), every solid primitive and operation (cone, emboss, align, dome,
and the rest), selection, the workflow commands (repeat, fit, home, timeline folders, copy and
paste), components and occurrences, physical materials, mesh bodies, and part metadata: 469 of 1017
ids at `54dafd85`. Surfaces followed on 2026-12-07 (493 ids). The porting guide §1 has the category table; the
table below is the scope as first drawn, kept for the record.)*

**In scope for the guide (and later for code): "basic CAD"**

| Area | solidcraft families | Count (of 393, measured from the registry) |
|---|---|---|
| Sketch | `sketch.create/edit/finish`, lines, rectangles ×4, circles ×3, arcs ×2, polygons ×3, slots ×2, point, ellipse, spline, text (later), `sketch.dimension`, 13 `sketch.constraint.*`, `project`/`include`/`intersect`, `trim`/`extend`/`offset`/`mirror`/`fillet`/`chamfer`/`pattern.*`, `sketch.inspect`/`solve` | 63 of 105 |
| Solid | `extrude` (thin, taper, to-object), `revolve`, `loft`, `sweep`, `box`/`cylinder`/`sphere`/`torus`, `fillet` (constant, chord, variable), `chamfer`, `shell`, `draft`, `hole` ×4 kinds, `combine`, `mirror`, `pattern.rectangular/circular/path`, `split_body`, `split_face`, `press_pull`, `offset_face`, `delete_face` (`face.delete`), `replace_face`, `move`, `scale`, `remove` | 34 of 37 |
| Construction | `construct.plane.*` (8), `construct.axis.*`, `construct.point.*` | 19 of 19 |
| Parameters | `parameters.*`, `expr.evaluate` | 14 of 14 |
| Timeline | `timeline.inspect/edit/redefine/rollback/roll_to/reorder/suppress/delete/dependents/compute_all` | 12 of 21 |
| Inspect | `inspect.measure`, `model.faces/edges`, `inspect.section`, `inspect.interference` (later) | 8 of 19 |
| Files | STEP / STL / 3MF / OBJ import and export (via OCCT and our own mesh writers), DXF export of sketch profiles (`sketch.export_dxf`; design.md's success criteria name DXF); native document is NuoCAD's log | 7 of 13 |
| Edit, view | `edit.undo/redo/checkpoint/restore_checkpoint`, `view.apply/save/fit`, screenshot | 10 of 18 |

**167 of 396 commands** [measured 2026-10-19 by applying the ledger's `scope` block to D8's JSON;
the §4 rows carry the per-area counts]. Solid includes `face.delete` and `body.rename`; Files includes
`doc.open`; Edit, view includes `document.inspect` and `engine.commands`; `sketch.export_dxf` is counted
under Sketch. The guide states the rule
for everything else.

**Out of scope (named so nobody ports it by accident):** sheet metal (12), plastic (7), surfaces
(18), components and joints (33), motion, explode, configurations, contact sets, render jobs,
materials beyond a colour, canvases, libraries, mesh conversion, drawings, URDF, FreeCAD/Rhino
import, the egui UI code, the truck kernel and `crates/kernel`, `crates/gpu`, `crates/render`,
crash hooks, packaging, localisation files (the English labels are used as the command map).

### 5. Deliverables

| Id | File | What it is |
|---|---|---|
| D1 | `docs/solidcraft-investigation.md` | The findings with `file:line` evidence: licence, layering, command engine, feature model, sketch, naming, evaluation, MCP, control protocol and browser API, CLI, tests, skills, churn, the UX command map, inconsistencies found. Plus two pages added by the CEO voices: a **build-vs-wrap comparison** (WASM size of the non-UI crates, whether `kernel` separates from `gpu`/`render`, upstream appetite for a TypeScript binding, what NuoCAD's log, `intent` and `expected_revision` layer looks like wrapped around `Session::execute`, what is lost against OCCT), and a **competitive half-page** (who exposes CAD to agents today, what upstream will plausibly ship in 90 days, the three things NuoCAD does that none of them do; the first adopter and the outcome that earns adoption). Also the registry diff v0.2.0 → pin from step 1b (and why v0.1.0 is not the baseline) |
| D2 | `docs/solidcraft-porting-guide.md` | The guide. Sections listed in §6 |
| D3 | `spec/cad-api.ts`, `spec/examples/plate.ts`, `docs/cad-catalogue.overlay.json` + `docs/cad-api.md` | The TypeScript interface (types only, strict, compiles with `tsc --noEmit`) and its prose: namespaces, the solver and kernel seams, result and error types, and the **catalogue overlay**: one JSON entry per scope-block command keyed by `upstreamId` with `canonicalId`, `toolName` (tool names are looked up here, never parsed back into ids), `effects` (`read-only \| mutating \| file-io \| external`), `batchable`, `supportedVariants` and `rejectedModes` (so `file.export` without URDF, `file.insert_step` without FCStd/3dm or assembly structure, flattening or rejection stated), `dependencies`, and `paramsSchema`/`resultSchema` where authored. Typed methods are authored for the example path (`sketch.create`, `sketch.rectangle.two_point`, `sketch.finish`, `solid.extrude`, `solid.fillet`, `inspect.measure`, `parameters.change`); every other scope id gets a generated `CommandId` union member, the generic `execute`/`batch`, and `paramsSchema: null` until its port unit authors it (the ledger row records when). Upstream `params` prose and the `enabled` snapshot (a `Session::default()` state, not a precondition) are never treated as the contract. Errors extend one `ErrorBase { code, what, fix?, recovery, sideEffects: none | committed | unknown, context, traceId? }`: `UnknownCommand` (nearest id, pointer to `list_commands`), `Disabled` (the false precondition and the command that satisfies it), `BadParams` (JSON pointer, expected type, schema fragment), `Conflict` (`expectedRevision`, `currentRevision`, recovery "re-read with `get_state`, retry once"), `UnresolvedReference` (the reference tried and the candidate roles on that step), `KernelFailed` (operation, input summary, `sideEffects: none`, trace id), `EvaluationFailed` (`stepId`, `sideEffects: committed`, recovery `amend | retract`), `Internal` (correlation id, `sideEffects: unknown`, reconcile by `operationId`); every code has an anchor in `docs/cad-api.md`. Every mutation takes `intent`, `expected_revision` (required, as design.md decides) and a client-generated `operationId` (idempotency key; a retry reuses it; `get_operation(operationId)` returns `pending | committed(revision) | rejected(error) | unknown`). `batch` steps reference earlier results symbolically (`{"$ref": "#/steps/2/result/feature"}`), forward references are rejected at validation, and a batch may contain only `batchable` commands (no `external` or `file-io` effects): it evaluates in isolation, publishes at one boundary, and any step failure, evaluation failures included, aborts it with the failing step's index and command. One complete annotated example sequence across all three surfaces (create sketch → rectangle → finish → extrude → fillet → measure, with returned references, `operationId`s and `revision`/`head` propagation), labelled future-runtime: the TypeScript form is `spec/examples/plate.ts`, type-checked against the spec; the `batch` JSON form is validated against the overlay and the `$ref` rule by `scripts/test.sh`, not syntax-checked only. The client tool-subset mechanism is named in prose (`mcp-profiles.json`: profile → tool ids, selected per client; the server is not built here). The **token budget floor** measured by D12 is recorded with date, model id and fallback count next to the exposure decision |
| D4 | `docs/solidcraft-port-ledger.json` + `docs/solidcraft-port-ledger.md` | Pinned upstream commit; a machine-readable `scope` block (included command ids, prefix rules such as `sketch.constraint.*`, explicit exclusions, and a `featureKinds` list naming the in-scope `FeatureKind` variants) that decides membership for D4 generation, D10 and D12; a `status` enum per row (`not_started | ported | reconciled | dropped`); a `watch` list of upstream areas D5 reports on; a `pending[]` list of unresolved compatibility events; per row `lastReconciled` (full SHA) and `workflowTag` (`required|helpful|unrelated|unresolved`); validated by `docs/solidcraft-port-ledger.schema.json`; a hand-maintained `renames` map (old id → new id, filled during §6.13 triage); one row per port unit (command id, feature kind, sketch module, test fixture, skill): upstream path, NuoCAD target, status, last reconciled commit, notes. JSON is the source of truth; `scripts/solidcraft-sync.sh --render` writes the markdown from it, and D10 fails when the markdown is stale |
| D5 | `scripts/solidcraft-sync.sh --repo <path> [--since <rev>] [--head <rev>] [--render]` | Given the ledger's pinned commit and a solidcraft checkout (`--repo`; the pin side is extracted from a throwaway worktree; `--head` defaults to the checkout's HEAD), lists upstream commits and files per watched area from `--since` (default: the pin) to `--head`, flags ledger units whose upstream paths changed (a unit with `source: null` is skipped with a note), diffs D8's extracted catalogue between pin and head (ids and `FeatureKind` fields added or removed; a rename is reported only when the ledger's `renames` map names it, otherwise as remove plus add; upstream keeps no id-alias table), and for ids present on both sides compares `params` docs tokenised (`name:`/type words) separately from wording (a type-level change is a compatibility event; a wording change is counted apart). Each `ported|reconciled` unit is compared against its own `lastReconciled` commit, not the global pin; unresolved events are persisted in the ledger's `pending[]` until a compatibility decision clears them, so advancing the pin never hides them. Output contract: stdout carries only the paste-ready markdown; stderr always carries one summary line (`checked N units at <pin>..<head>: X changed, Y params-changed, W wording-only, Z skipped, P pending`) plus any diagnostics; exit 0 when the run completed (changes or not; the markdown is the signal), 1 check failure, 2 usage, 3 environment; zero units checked is exit 1. Head-side extraction goes to a temp dir through D8 `--out`; "no structural difference detected" is reported as such, never as "reconciled". When `--head` resolves to the pin it uses the committed JSON and builds nothing. The watched areas come from a `watch` list in the ledger JSON. With `--render` it rewrites D4's markdown from its JSON (the only mode that writes) |
| D6 | `docs/design.md` | A dated revision note (2026-10-18) recording the three changed calls in §1 and linking D2–D4; no other rewriting |
| D7 | `NOTICE` and `ATTRIBUTION.md` (NuoCAD) | Created with the solidcraft notice text and an empty table, so the first ported file has a place to be recorded |
| D8 | `scripts/solidcraft-extract.sh --repo <path> [--rev <sha>, default: the ledger pin] [--out <dir>, default a temp dir] [--publish] [--cli-package <name>, default `solidcraft-cli`] [--features-file <path>, default `crates/doc/src/document.rs`] [--features-md <path>] [--expect-commands N --expect-features N]` (extract; only `--publish` replaces the committed `docs/generated/`) or `--render` (re-render the markdown from the committed JSON, no checkout or build) → `docs/generated/solidcraft-commands.json`, `docs/generated/solidcraft-features.json`, `docs/generated/solidcraft-command-map.md`, `docs/generated/solidcraft-features.md` | Checks out `--rev` into a throwaway `git worktree add --detach` under `mktemp -d`, builds and runs `solidcraft-cli commands` there (the registry as JSON: id, label, tab, panel, shortcut, params, enabled; precondition `cargo build -p solidcraft-cli`, minutes), adds each id's source `file:line` by grep of the literal id or of a `const CMD: &str = "<id>"` line (`source: null` with a reason when neither matches, which D10 tolerates), and parses `crates/doc/src/document.rs` for every `FeatureKind` variant, its fields, and the transitive closure of referenced types in that file with their serde attributes and defaults (`E_ENUM_PARSE` on an unbalanced brace or an unknown attribute; a `syn`-based dumper is the recorded upgrade path). Each snapshot carries `manifest.json` (full SHA, extractor version, hashes of the source files read). The required toolchain is read from `workspace.package.rust-version` at `--rev`; the build runs `cargo build --locked --offline -p <cli-package>` after one audited fetch, with a shared `CARGO_TARGET_DIR` outside both repos. It also renders the two markdown tables that D2 links; `--render` alone redoes only that step from `docs/generated/*.json`. Failures are named with a stable code, the values involved and the fix on the last line: `E_TOOLCHAIN` (required vs installed `rustc`; fix `rustup toolchain install <ver>`), `E_ENUM_NOT_FOUND` (file and pattern searched; fix: pass `--features-file`, or ask a human if the enum moved), `E_CLI_SHAPE` (the first unexpected key), `E_COUNT_MISMATCH` (expected vs actual, only when `--expect-*` is given), `E_WORKTREE_EXISTS` (fix: `git -C <repo> worktree remove --force <path>`), `E_BUILD` (cargo tail, rev, fix: `--cli-package` or `rust-version`), `E_PREREQ` (shared). A trap runs `git worktree remove --force` and then `git worktree prune` on every exit, so no branch or stale metadata is left behind; the script is safe to re-run. D4's initial rows are generated from the JSON filtered by the ledger's `scope`; D5 diffs it; D10 re-renders markdown from the committed JSON and fails on a stale table |
| D9 | `.claude/skills/solidcraft-sync/SKILL.md` | A thin Claude Code skill with no logic of its own: run D5, walk the §6.13 triage checklist, update D4 rows in the same commit as any port. D5 stays runnable without Claude for the weekly triage. Agent-consumed instructions, so product rather than a process artefact |
| D10 | `scripts/check-port-docs.sh` | Extracts candidate ids from D2, D3 and D4 by the grammar `<ns>.<name>[.<variant>]` where every segment is `[a-z0-9_]+`, `<ns>` is in the catalogue's namespace set, the match starts after start-of-line, whitespace, a backtick, `(`, `"` or `'` (never after `/` or `.`), a last segment in `rs|md|json|ts|sh|toml|py` is rejected as a file name, and the match ends at a non-identifier boundary (so `docs/features.md`, `l1.end`, `window.solidcraft.execute`, `@<org>/geom` and camelCase method names such as `ops.sketch.rectangleTwoPoint` never match), treats a match followed by `.*` as a prefix pattern (passes when at least one catalogue id has that prefix), applies the allowlist `scripts/port-docs-allowlist.txt` (one `<id> # <reason>` per line; upstream control-channel names and NuoCAD-only canonical ids), and fails on an id absent from the committed D8 JSON with `<file>:<line>: unknown command id "<id>" (nearest: "<id2>") [E_UNKNOWN_ID]` followed by the three fixes (typo → use the nearest id; upstream-only → add to the allowlist; new upstream id → run `scripts/solidcraft-sync.sh`); checks relative links **and their fragments** in D1–D6 and `README.md` (`<file>:<line>: link target <path>#<anchor> does not exist [E_BROKEN_LINK]`); renders the generated tables and the ledger markdown into a temporary directory and diffs them against the checkout, printing the diff and the exact re-render command (`E_STALE_RENDER`); never writes into the checkout; validates the ledger JSON against `docs/solidcraft-port-ledger.schema.json` with `ajv` (`bun scripts/lib/validate-ledger.ts`; `E_LEDGER_SCHEMA`, row and JSON pointer named); checks the §6.9 companion-table keys against the ledger's `featureKinds` and prints both set differences (`E_FEATUREKINDS`); checks the structured sets directly: the overlay's keys equal the scope block, every `canonicalId` exists in `spec/cad-api.ts` or the generated union, `toolName`s are unique (`E_OVERLAY`); verifies `docs/generated/manifest.json` matches the ledger pin (`E_MANIFEST`); enforces ledger discipline (`ported|reconciled` rows carry a `lastReconciled` SHA and an existing `target`; `dropped` rows carry a note; `E_LEDGER_DISCIPLINE`); diffs the `E_*` code set in `scripts/lib/errors.sh` against D12's constant (`E_CODE_UNANCHORED`). Text scanning is supplementary; D1 is not id-checked. Exit codes as D5; every code is anchored in D2 §13 and defined once in `scripts/lib/errors.sh` (code → message template → anchor), which D5, D8 and D10 source and D12 mirrors as a TypeScript constant; D10 also fails when a code used by any script has no anchor (`E_CODE_UNANCHORED`). It never rebuilds solidcraft; JSON regeneration belongs to D5 |
| D11 | `TODOS.md` | Deferred items with context (pilot port, upstream issues, attribution checker); created during this review, later steps append |
| D13 | `README.md` | Three lines: what this repo is, start with D2 §0 → `docs/cad-api.md` → the ledger, and the three commands (`bun install --frozen-lockfile`, `scripts/test.sh`, open the ledger); the supported tool versions (bash ≥ 4 (no `mapfile` or associative arrays, so macOS 3.2 works too), git ≥ 2.40, jq ≥ 1.7, bun ≥ 1.3, python3 ≥ 3.11 for `scripts/lib/parse_feature_kinds.py`; cargo and rustup only for `--integration`, where the rev's `rust-version` is read and `E_TOOLCHAIN` names the `rustup` command); TypeScript 7.0.2 comes from the lockfile |
| D14 | `package.json` + `bun.lock` | The repo's first package manifest, kept minimal: `devDependencies` `typescript@7.0.2`, `@anthropic-ai/sdk` (D12), `ajv` (ledger schema validation in D10), `tsx` (fallback runner); scripts `check` (`tsc --noEmit --strict spec/cad-api.ts spec/examples/plate.ts`) and `test` (`scripts/test.sh`). D12 imports the SDK from here, which is why the manifest exists now rather than at SCAFFOLD; SCAFFOLD extends it |
| D12 | `scripts/count-tool-tokens.ts` (run as `bun scripts/count-tool-tokens.ts [--dry-run] [--model <id>]`; fallback `bun x tsx scripts/count-tool-tokens.ts`; depends on D14) | Uses the overlay's `paramsSchema` where authored and otherwise derives draft JSON Schemas from D8's `params` docs (string, number, array and object shapes; everything else `{}` with the doc as description, counted), builds the MCP tools array, and sends it to Anthropic's `messages.count_tokens` for `claude-opus-5-5` (default of `--model`; needs `ANTHROPIC_API_KEY`). `--dry-run` prints the tools array, the fallback count and exits 0 without a key. Errors, each with a code and the fix on the last line, never echoing the key or any request header at any verbosity: `E_NO_API_KEY` (set the variable; no retry), 401 `E_AUTH` (re-export the key; no retry), 404 `E_MODEL` (pass `--model`), 429/529 `E_RATE_LIMIT` (SDK retries ×3 with backoff, then exit 3), network `E_NETWORK`; every non-2xx prints the response `request-id`. The count is recorded in `docs/cad-api.md` as a floor with the date, model id and `N of M params fell back` |

### 6. The porting guide's contents (D2)

0. **First ten minutes** for a new contributor (the three commands, the tool versions they need, and direct links to the examples, the sample ledger row, the error reference and the pin-move runbook), and a one-page cheat sheet: solidcraft term → NuoCAD term (command → method → tool, `FeatureKind` → op entry, `Feature.id` → `stepId`, face name → `role`, radians → degrees; and two pairs marked **known mismatch**: upstream's rollback marker is an evaluation cutoff that keeps later amendments (`crates/engine/src/cmd/edit.rs:505`), while a NuoCAD `head` move hides them, so `timeline.rollback/roll_to` map to a session-level `evaluationCutoff`, not a `head` entry, until §6.15 decides; undo maps to a `head` move only for the last entry).
1. **Purpose, scope, and the one-sentence rule**: port behaviour and data, not Rust.
2. **Legal**: which licence NuoCAD takes solidcraft under (MIT), what the notice must contain,
   how to record adapted files in `ATTRIBUTION.md`, how to treat solidcraft's own adapted
   material (its `ATTRIBUTION.md`), the no-Autodesk-assets rule, what never to copy (icons,
   fonts, screenshots, help text that solidcraft itself took from elsewhere).
3. **Layer map** Rust → TypeScript (the npm scope `@<org>` is a placeholder: the owner is
   weighing a product rename, so no identifier in D2 or D3 carries the product name, and a rename
   is a search-and-replace, not an API change): `geom` → `@<org>/geom`; `sketch` →
   `@<org>/sketch`
   (model + solver); `kernel` → `GeometryKernel` interface over replicad/OCCT (adapter, not a
   port); `doc` → NuoCAD log entries + replay (translation, not a port: features become `op`
   entries; undo of the last entry becomes a `head` move; the rollback marker is a known
   mismatch, see §0 and §15);
   `engine/cmd/*` → `CadOps` interface + command catalogue; `mcp` → MCP tool generator;
   `ui-egui` → the UX command map only; `io` → OCCT readers/writers plus **immutable imported assets**: an import op records the asset's content hash and the asset travels with the log (a container of log + blobs, as upstream's design container does; `crates/doc/src/document.rs:1537` embeds STEP text for the same reason); a missing asset is `E_ASSET_MISSING`, never a silent re-read of a path; tests → vitest fixtures.
4. **Command → interface → MCP mapping rules**: id grammar kept (`solid.extrude` ↔
   `ops.solid.extrude(…)` ↔ MCP tool `solid_extrude`); params become typed objects with the
   same names; expression strings stay strings; replies keep solidcraft's field names
   (`feature`, `name`, `created_bodies`, `changed_bodies`, `removed_bodies`, `created.{points,
   curves,constraints,dimensions}`) plus NuoCAD's `revision`, `head`, `intent`, `operationId`;
   every mutation takes `intent`, `expected_revision` and `operationId`.
5. **Unit conventions**: solidcraft is mm and **radians** internally with bare numbers read as
   degrees in params; NuoCAD stores degrees. Table of every angle-bearing parameter and the
   conversion at the boundary. Degrees everywhere, the camera included (`yaw`, `pitch`, `fov` in degrees; the adapter
   converts), so NuoCAD has no radians exception.
6. **Entity references**: solidcraft's picks (`[x,y,z]`, `{body,index}`, names `F2:top`,
   sketch ids `l1`, `l1.end`) and NuoCAD's `(stepId, index, role?)`. The guide fixes the
   role vocabulary by adopting solidcraft's face roles (`side:<curve>`, `top`, `bottom`,
   `start`, `end`, `blend:<edge>`, `inner:<face>`, `+x`…) and edge naming (`A|B`), and states
   where NuoCAD is stricter (no geometric fallback; an unresolvable reference is a conflict).
   Sketch entity ids are ported as-is (`l1`, `c2`, `k3`, never reused).
7. **Behavioural invariants to port as rules**: never open dialogs; hostile parameters return
   errors, never throw; reply compaction; `measure` after every stage. Four failure outcomes
   are distinct and each names the next safe action: (a) a **rejected command** (validation or
   kernel refusal before commit) changes nothing and `revision` is unchanged: fix the arguments
   and retry; (b) a **committed evaluation failure** (a feature that fails during replay) is an
   appended op whose result carries `error`; `revision` advances, later features keep
   evaluating, and the fix is an `amend` or `retract` of that step; (c) a **rolled-back `batch`**
   names the failing step by index and command, restores the pre-batch state and leaves
   `revision` unchanged: fix that step and resend the batch; (d) an **unknown transport outcome**
   (no reply to a mutation) is reconciled before any retry: `get_state`, compare `revision`
   with the pre-call value, replay only if unchanged. The result and error types in D3 carry
   these distinctions; no extra tracing infrastructure is added.
8. **Sketch model and solver seam**: module map of `crates/sketch` (model, residuals, solver,
   redundancy, profiles, links, offsets), what to port first (model, constraint vocabulary, DOF
   and redundancy reporting, the test corpus; planegcs behind the `SketchSolver` seam), what to
   port later (residuals and the LM solver, as a second implementation), what to defer (text,
   splines, conics, 3D wires). Solver-dependent oracle values are tagged with the solver that
   produced them, because planegcs and the LM solver converge differently on under-constrained
   sketches.
9. **Feature semantics**: for each in-scope `FeatureKind`, its fields **and the referenced
   types** (`Extent`, `ProfileSel`, `PlaneRef`, `ThinWall`, … with serde defaults), the solidcraft
   command(s) that create it, the kernel calls it needs, and the NuoCAD op entry it becomes.
   The fields column is D8's generated `solidcraft-features.md`; the guide adds the kernel-call
   and op-entry columns in a companion table keyed by variant name, which D10 checks against the
   JSON.
10. **Tests**: port the oracle recipes as fixtures (`tests/oracle/*/recipe.json` +
    `expected.json`; the recipe → commands translation rules from `recipe.rs`), the hostile
    params test pattern, the action-matrix idea as a ratchet, crash report = replay fixture.
    FreeCAD-computed `expected.json` values are reused as data (numbers with their `source` field
    kept); FreeCAD itself is not run, linked or read.
11. **UX command map**: workspaces, ribbon tabs and panels, dialogs, the timeline bar,
    selection filter and keyboard shortcuts. The registry columns (`tab`, `panel`, `shortcut`,
    `label`) are D8's generated `solidcraft-command-map.md`; the guide adds the interaction
    patterns (picking, dialog pattern, live preview, timeline editing, S box, marking menu) as
    prose. The React UI is written from this map; no egui code is read for it.
12. **MCP, control protocol and skills**: what to keep from solidcraft's MCP (annotations, `batch`, compact
    replies, file scope, `list_commands`, instructions that name only real tools and are CI
    checked) and from its control protocol (a per-launch token, per-request `allow_paths`, a
    60 s request timeout with `control.pending` to fetch a late reply, a `busy` refusal while
    one is outstanding, never re-sending a `batch` after a transport error (NuoCAD's recipe
    instead: `get_state`, compare `revision` to the pre-batch value, replay only if unchanged;
    written into the skills too), a 16 MiB line
    limit, requests handled between UI frames so a person and an agent never race), what NuoCAD adds (`intent`, `expected_revision`, revision stamps, structured
    conflicts, `get_state`/`get_history`, Streamable HTTP on loopback), and how the four
    skills' *discipline* (plan as numbers, verify with measure, traps list) is re-authored.
13. **Upstream tracking protocol**: the ledger format with one complete sample row and the
    `scope` block, the pin, the sync script and its output contract, the weekly triage
    checklist (new command? changed params? changed `FeatureKind` field? new oracle case?
    renamed id? format bump that changes semantics?), the rule that a ported unit's ledger row
    is updated in the same commit as the code, a **move-the-pin runbook** (skim the `Cargo.lock` and `build.rs` diff → D8 at the new rev
    into a temp dir → D5 diff → for each changed parameter on a ported id a recorded
    compatibility decision: preserve behaviour, adapt internally, or document a breaking
    draft-contract change → unresolved events stay in the ledger's `pending[]` → `--publish`
    the new snapshot → D10; pin, catalogue, ledger and affected examples committed together;
    D5 compares every `ported|reconciled` unit against its **own** `lastReconciled` commit, so
    advancing the global pin never hides an outstanding change), and the **error
    code reference** (`E_*` codes of D5, D8, D10, D12 with what, fix and recovery), which the
    scripts link to by anchor.
14. **Known upstream problems not to inherit**: the five inconsistencies found: (1) the
    `screenshot` tool and control-channel header say "CPU render" while headless renders on the
    GPU (`crates/mcp/src/tools.rs:183`); (2) `Remote::call` retries a lost `engine.execute` once
    and may apply it twice (`crates/mcp/src/backend.rs:186-188`); (3) `execute`/`batch` params
    are not schema-validated; (4) the skills still say edge picks have no distance limit while
    `edge_points` now refuses far picks (`crates/engine/src/cmd/features.rs:963-975`); (5) two
    different batch caps, 1,000 JSON-RPC messages vs 10,000 `batch` steps; plus the action-matrix pass rate 85.9% with face actions at 60.9%,
    robustness runs 53.8% clean. The guide requires a test before a port, so a bug is not
    ported silently.
15. **Unresolved feasibility questions and the post-guide acceptance scenario**: the cheat
    sheet's pairs (feature → op, marker → `head`, snapshot undo → `head` move, face name →
    `role`) hide different state and identity semantics; solidcraft's roles and oracle numbers
    come from truck while NuoCAD runs OCCT (different face decomposition, blend envelopes and
    tolerances); NuoCAD's "no geometric fallback" turns every naming mismatch into a conflict.
    The guide lists these as open questions and specifies the acceptance scenario the first
    implementation must pass before the broad API is committed: a patterned feature, a
    downstream edge reference, a parameter edit, a conflict repair, undo, reload, a rollback
    with a later amendment (the marker/head mismatch), an import whose original file is deleted
    before reload; measured by
    correct geometry, repair frequency, silent-error rate, latency and model cost. D12's token
    count is secondary to that; an exposure-policy eval (ten recipes × two policies) is a
    TODOS follow-up.
16. **The roadmap: a human-usable CAD app first, then the knowledge-driven workflow** (gate
    decision uc4c, 2026-10-19): the guide's implementation roadmap is ordered so that a person
    can sketch, extrude, fillet, edit the timeline and export in the React UI and test it by
    hand before any AI workflow is built on it; the order follows the UX command map (§6.11):
    sketch → solid → construction → parameters → timeline → inspect → files. The rib workflow
    (`parts/aircraft/rib.solid-sheet.md`, the knowledge unit design.md names first; the file is
    empty today) comes after that milestone, with the success criterion that a knowledge unit
    changes an engineering decision, not merely that an extrusion succeeds. Each in-scope
    command keeps its `required|helpful|unrelated` tag for the rib workflow in the ledger as
    metadata (`unresolved` until GATE-WRITE-ONE-UNIT lands or the owner approves a provisional
    workflow spec), not as the roadmap order; broader coverage stays in the guide as
    compatibility scope, not as an implementation commitment.

### 7. The TypeScript interface (D3), decided shape

- **Catalogue-first.** One `CommandCatalogue` (id, `upstreamId`, namespace, params schema, result
  schema, annotations, doc) is the source of truth; `upstreamId` is the solidcraft id, kept
  separate from NuoCAD's canonical id so a later divergence is a mapping change, not a rename. In this plan the catalogue *type* lives in D3 and its
  *data* is D8's JSON filtered by the ledger's `scope`; the generator that turns it into code is
  OP-LAYER work, not this plan. The typed `CadOps` interface, the generic
  `execute(id, params)` / `batch(steps)` methods, the MCP tool list, and the docs are all
  derived from it. This mirrors solidcraft's single registry and removes the drift its prose
  params docs allow.
- **Namespaces as nested interfaces**, one per upstream namespace that has an in-scope id, so the
  id grammar is kept with no alias rule: `ops.sketch.*`, `ops.solid.*`, `ops.face.*`,
  `ops.construct.*`, `ops.parameters.*`, `ops.expr.*`, `ops.timeline.*`, `ops.inspect.*`,
  `ops.model.*`, `ops.file.*`, `ops.doc.*`, `ops.edit.*`, `ops.view.*`. Method names are the solidcraft id with dots after the namespace turned into
  camelCase (`sketch.rectangle.two_point` → `ops.sketch.rectangleTwoPoint`).
- **Seams**: `GeometryKernel` (extrude, revolve, loft, sweep, primitives, boolean, fillet,
  chamfer, shell, draft, offsetFaces, split, transform, section, measure, tessellate, topology
  with history), `SketchSolver` (solve, solveAfterValueEdit, dof/redundancy report),
  `ExpressionEvaluator`. Implementations: `ReplicadKernel`, `PlanegcsSolver`, later
  `PortedLmSolver`.
- **Angles** are degrees in every parameter and result, camera included; adapters convert to the kernel's radians.
- **Results**: a shared `OpResult` with `revision`, `head`, the solidcraft reply fields, and
  `warnings[]`; errors extend `ErrorBase` and are the eight types listed in D3 (`UnknownCommand`,
  `Disabled`, `BadParams`, `Conflict`, `UnresolvedReference`, `KernelFailed`, `EvaluationFailed`,
  `Internal`), never thrown across the MCP boundary; every mutation carries `intent`,
  `expected_revision` and `operationId`.
- **MCP exposure policy**: every catalogue entry in the basic set becomes a tool
  (`<namespace>_<name>`), generated with JSON Schema from the catalogue (so `inspect.measure` becomes `inspect_measure`
  and `view.screenshot` becomes `view_screenshot`; there are no separate alias tools); plus the
  non-catalogue tools `execute`, `batch`, `list_commands`, `get_state`, `get_history`. Clients that
  cannot hold ~160 tools get a configured subset plus `execute`. This is the taste decision
  for the gate (see §10).

### 8. Steps

1. **Write D1** (investigation) from this session's notes and the four exploration reports;
   every claim carries a path and line.
1b. **Write and run D8** against the pin with `--publish`; its command count must equal the
   `solidcraft-cli commands` registry length and the `docs/features.md` row count at the pin (396,
   1 planned; the page no longer states a total), and its feature count 71. Run D8 a second time into a temp dir at `v0.2.0` (the
   first tag after the 173-id rename `d10312b7`; `v0.1.0` still built `apps/solvecraft-cli`
   and had no `docs/features.md`, so a diff from it would measure one rename) with
   `--cli-package` and `--features-md` set for that rev, and report in D1 the ids added,
   removed and renamed since then: that number decides whether id-keyed tracking is viable.
   Then author the ledger's `scope` block (ids, prefix rules, exclusions, `featureKinds`) from
   the §4 table, so D3 and D12 can use it before step 5.
2. **Write D7** (`NOTICE`, `ATTRIBUTION.md`), **D13** (`README.md`), **D14** (`package.json`,
   `bun.lock` via `bun install`) and the legal section of D2.
3a. **Pilot slice** (gate decision uc1b; blocking): before the full contract, implement
   `sketch.create → sketch.rectangle.two_point → sketch.finish → solid.extrude → solid.fillet →
   inspect.measure` as `CadOps` methods over the `GeometryKernel` seam on replicad/OCCT, with
   planegcs behind `SketchSolver` for the rectangle's constraints, against three oracle recipes
   (`tests/oracle/*` cases that use only these commands). It must pass §6.15's scenario in
   reduced form: a downstream edge reference to the extrude's side face, a parameter edit that
   replays, a conflict repair. What the pilot teaches goes into D2 §0, §6, §7 and §15 before
   D3 is written; its code is the first ported unit and its ledger rows the first `ported`
   ones. The minimal package it needs (SCAFFOLD's `package.json` additions, vitest, replicad)
   is created here, not deferred.
3. **Write D3**: `spec/cad-api.ts` with the namespaces, the three seams, `ErrorBase` and the
   eight error types, `spec/examples/plate.ts`, the catalogue overlay, and `docs/cad-api.md`
   with the method → MCP tool table and the complete example sequence. Verify with `bun run check` (D14's pinned
   `tsc`).
4. **Write D2** sections 0–16; §6.9 and §6.11 link D8's rendered `docs/generated/*.md` tables
   instead of carrying hand-edited copies, so they cannot drift.
5. **Complete D4**: rows generated from D8's JSON through the `scope` block written in 1b, all
   `status: not_started`; write the exact counts back into the §4 table.
6. **Write D5** (lands with the first ported unit, the pilot of step 3a, per uc1b) and run it
   with `--head f9342aa8` to prove it prints nothing, then with `--since HEAD~50` to prove it
   prints the expected areas. **Write D9** wrapping it. Run D12.
6b. **Write D10** (also with the first ported unit) and run it; **append to D11** if later
   steps defer anything else.
7. **Amend D6** (`docs/design.md`) with the dated note.
8. **Cross-check**: every command id named in D2, D3 and D4 exists in D8's extracted registry at
   the pin; every MCP tool named in D3 maps to a method; links between D1–D6 resolve.

### 9. Verification

- `bun run check` (local `tsc` 7.0.2 from `bun.lock`) passes on `spec/cad-api.ts` and `spec/examples/plate.ts`.
- `scripts/test.sh` (unit set) needs no cargo; its only network use is the one-time `bun install --frozen-lockfile`, whose time is reported separately from the contributor clock; it checks prerequisites first and names the missing tool with its install command; every script answers `--help` with exit 0 and an unknown flag with exit 2 and the usage on stderr.
- `scripts/solidcraft-sync.sh --repo ~/Projects/solidcraft --head f9342aa8` prints nothing on stdout and `… 0 changed, 0 params-changed …` on stderr with exit 0;
  with `--since HEAD~50` it prints commits grouped by area (at 100–250 commits a day the
  `crates/engine/src/cmd` area is expected among them, not guaranteed).
- D10 (`scripts/check-port-docs.sh`) extracts ids by the grammar from D2–D4, checks them against
  the committed D8 JSON and exits non-zero on an unknown id, a broken link or fragment, a
  schema-invalid ledger or a stale rendered table, and leaves every repository file unchanged
  when it fails (verified by `git status --porcelain` before and after).
- D8's JSON has 396 command entries (1 planned; the two `const CMD` and the one `planned!`
  registration are indexed, so `source` is set on every id) and 71 feature variants at the pin,
  its `manifest.json` names the pin's full SHA, and its rendered markdown matches the JSON (D10
  re-renders from the committed JSON and diffs). [Done 2026-10-19: `scripts/solidcraft-extract.sh
  --repo ~/Projects/solidcraft --rev f9342aa8 --expect-commands 396 --expect-features 71 --publish`.]
- D12 runs and prints a count; `docs/cad-api.md` records it as a floor with date and model id;
  no third-party tokenizer is used.
- Markdown links in D1–D6 resolve (relative paths exist).
- `scripts/test.sh` runs the negative fixtures under `scripts/tests/` against a fake `--repo` (a
  tiny git repo with a stub `solidcraft-cli` printing a fixed registry): trap cleanup on
  `kill -TERM` during D8, `E_WORKTREE_EXISTS`, `source: null`, a `renames` entry, the `.*` prefix
  rule, a stale render, a broken `#fragment`, an allowlist line, `E_CODE_UNANCHORED`, D12
  redaction (the key string never appears in stderr at any verbosity), a namespace typo in a
  doc, a duplicate `toolName`, a pin advance with a `pending[]` event still visible, and the
  example `batch` JSON with a forward `$ref` rejected. No cargo and no network.
- After upstream moves, `scripts/solidcraft-sync.sh --repo ~/Projects/solidcraft --head HEAD`
  exercises the worktree-build path once (recorded in D1 with its wall time).
- D10 checks that the §6.9 companion table's keys equal the ledger's `featureKinds` list and that
  the list is a subset of D8's 71 variants; the command map lists every in-scope command with its
  tab and panel.

### 10. Decisions to surface at the gate

- **MCP exposure**: hybrid, one tool per interface method plus `execute`/`batch` for the long
  tail (recommended; typed schemas, agent-friendly names, matches "methods mapped to MCP tool
  offerings") vs. solidcraft's `execute`-only with a catalogue (fewer tools, no schema per op). Both are generated from the catalogue, so the
  policy can change later; the default matters for the first skills.
- **Sketch solver**: port solidcraft's LM solver (MIT, drops the LGPL dependency, same
  behaviour as the ported UX) vs. planegcs now (mature, LGPL WASM). The interface admits both;
  decided at the gate: planegcs first (uc2b).
- **Naming**: adopt solidcraft's role vocabulary inside NuoCAD's `(stepId, index, role?)`
  (recommended) vs. adopt lineage name strings wholesale (`F5:side:l1`). The first keeps
  NuoCAD's conflict semantics; the second would import solidcraft's geometric fallback.
- **Owner questions raised by both CEO voices** (not auto-decided; the plan text keeps the
  owner's direction until answered): guide-first as written vs. a bounded guide with a blocking
  pilot slice; "complete basic CAD" vs. a workflow-led first release; continuous upstream
  reconciliation vs. pinned reference with deliberate divergence vs. wrapping the WASM engine;
  and whether the possible rename and broader framing should precede locking the API.
- **Gate outcome (2026-10-19, gate_rev 2)**: uc1b pilot slice first; uc2b planegcs first;
  uc3a continuous reconciliation; uc4c a human-usable CAD app first, for human testing, before
  any AI workflow such as the rib construction (the owner's own option, neither voice's);
  uc5a keep NuoCAD prose and placeholder identifiers; d1a hybrid MCP exposure; d2a is
  superseded by uc2b; d3a role vocabulary; d4a degrees; d5a hand-edited ledger; d6a separate
  scripts; p1a approved as-is with these overrides.

### 11. Risks

- **Churn outruns the ledger.** Mitigation: units keyed by command id and feature kind, not by
  file; weekly sync; ids are the most stable thing upstream (`features.md` is generated from
  them); renames are recorded by hand in the ledger when triage finds one.
- **Porting bugs.** The action matrix shows face actions at 60.9%. Mitigation: a test fixture
  per unit before the port; the oracle suite is the acceptance bar.
- **Provenance of solidcraft's "clean-room" claim.** Mostly AI-written in 11 days. Mitigation:
  NuoCAD takes data (ids, param names, recipes, expected numbers) and its own re-implementation
  of behaviour; where code is adapted verbatim (solver maths, naming composition), the file is
  listed in `ATTRIBUTION.md` with its upstream path and commit.
- **Scope creep to "all 393".** Mitigation: the §4 table and the out-of-scope list; a new area
  needs a design.md note.
- **Scope is a feature category, not a release.** Both CEO voices. Mitigation (owner, uc4c):
  §6.16 orders the roadmap toward a human-usable CAD app and a human-testing milestone; the
  rib workflow follows it and every command keeps its tag for it in the ledger.
- **Kernel semantics differ.** Oracle numbers and lineage roles come from truck; NuoCAD runs
  OCCT. Mitigation: §6.15 names it an open question with an acceptance scenario; no role
  vocabulary is final until the first implementation measures what survives.
- **The upstream relationship itself is contested.** The plan assumes continuous
  reconciliation; one voice proposes a pinned reference with deliberate divergence, the other
  wrapping the WASM engine. Mitigation: D1's build-vs-wrap page and the v0.2.0 → pin registry
  diff give the gate numbers; the decision is the owner's.
- **A product rename is under consideration** (owner note, 2026-10-18: possibly `pushatoms.ai`,
  with a broader "AI-first software for physical products" framing). Mitigation: D2 and D3 use
  a placeholder npm scope and never put the product name in a type, method, tool or file name;
  D1 and D2 prose says "NuoCAD" and is renamed wholesale if the decision lands. The broader
  framing does not change this plan's scope and is raised at the gate, not decided here.
- **The TypeScript interface ossifies before SCAFFOLD exists.** Mitigation: D3 is types only
  and marked draft; the first implementation step (SCAFFOLD, then OP-LAYER) may amend it with a
  dated note.

### 12. Not in this plan

Porting code beyond the pilot slice of step 3a; SCAFFOLD beyond what the pilot needs; the React UI; the MCP server; the local bridge; assemblies; sheet
metal; surfaces. Deferred to `TODOS.md` (D11): filing the upstream inconsistencies as solidcraft issues; an attribution checker once
the first file is ported.

### 13. Effort

Human: about 3 weeks for D1–D14 at the required evidence level [estimated; the overlay, the
fixtures and the per-unit sync logic added by the Eng voices account for the extra half week]
plus about 3 days for the pilot slice of step 3a [estimated]; D8, D5, the fixtures and the
pilot are the parts with real debugging. CC + gstack: one long session for D1, D8, the bounded
D2 and the pilot, one for D3, D4, D5 and the fixtures, a short one for D6, D7, D9–D14 and
verification [estimated].


<!-- autoplan-accepted:ceo -->
- D1 investigation report with a `file:line` receipt per claim, including the UX command map, the five MCP inconsistencies found, the build-vs-wrap comparison, the competitive half-page and the v0.1.0 → pin registry diff; verified by D10's link check.
- D2 porting guide sections 0–16 as listed in §6 (15: feasibility questions and acceptance scenario; 16: workflow-ordered roadmap with `required|helpful|unrelated` tags), including control-protocol lessons; feature table and command map generated from D8; verified by D10 (ids; companion-table keys equal the ledger's `featureKinds`, a subset of the 71 variants; every in-scope command with tab and panel).
- D3 `spec/cad-api.ts` compiling under `tsc --noEmit --strict`, `docs/cad-api.md` with the method → MCP tool table, three side-by-side examples, and a token budget for the basic-set tool schemas measured with Anthropic's `messages.count_tokens` (model id recorded).
- D4 ledger as JSON (source of truth) plus markdown rendered by `solidcraft-sync.sh --render`, pinned to `f9342aa8`, one row per in-scope unit, all `not started`.
- D5 sync script (`--repo`, `--since`, `--head`, `--render`; pin side from a throwaway worktree; renames only from the ledger's `renames` map, else remove plus add): prints nothing with `--head f9342aa8`; prints grouped commits and the catalogue diff for `--since HEAD~50`; verified by running both.
- D8 extract script (`--repo`, `--rev`, throwaway worktree, `solidcraft-cli commands` as the source; `source: null` with a reason for ids registered through a constant; `--render` re-renders markdown from committed JSON without a build) producing commands and features JSON plus rendered markdown tables; counts equal the registry length (393, 1 planned) and 71 at the pin.
- D9 `/solidcraft-sync` skill with no logic of its own that runs D5 and walks the §6.13 checklist.
- D10 checker (segment grammar `[a-z0-9_]+` with boundary, allowlist `scripts/port-docs-allowlist.txt`, `featureKinds` check, no solidcraft build): unknown id, broken relative link, or a generated table or ledger markdown that is stale against its committed JSON exits non-zero; verified by running it on D1–D6.
- D11 `TODOS.md` with the three deferred items and context.
- D12 `scripts/count-tool-tokens.ts`: draft schemas from D8 `params` for the scope block's ids, `messages.count_tokens` for `claude-opus-5-5`, count recorded in `docs/cad-api.md` as a floor with date and model id.
- D4 ledger JSON carries a `scope` block (ids, prefix rules, exclusions, `featureKinds`), a `renames` map and a `status` enum (`not started | ported | reconciled | dropped`); the scope block is authored in step 1b and the §4 counts are replaced by exact counts after step 5.
- No identifier in D2 or D3 (type, method, tool, file, npm scope) carries the product name; the npm scope is a placeholder.
- D6 dated revision note in `docs/design.md` recording the three changed calls; no other rewriting.
- D7 `NOTICE` and `ATTRIBUTION.md` with the MIT notice text and an empty table.
- Units: degrees in NuoCAD parameters, the camera included; converted in adapters; every angle-bearing parameter listed in D2 §5.
- Entity references: solidcraft role vocabulary inside `(stepId, index, role?)`; no geometric fallback; sketch ids ported as-is; the vocabulary is provisional until the §6.15 acceptance scenario has run.
- The catalogue carries `upstreamId` separately from the canonical id; `sketch.export_dxf` is in file scope.
<!-- /autoplan-accepted:ceo -->

<!-- autoplan-accepted:dx -->
- D13 `README.md` with the three-line index, the three commands and the supported tool versions; TypeScript pinned to 7.0.2 via `npx -y -p typescript@7.0.2`.
- Every script (D5, D8, D10, D12) checks prerequisites first and names a missing tool with its install command; `--help` exits 0; an unknown flag exits 2 with the usage on stderr; exit codes 0 ok, 1 check failed or changes, 2 usage, 3 environment; stdout carries only the requested artefact, stderr the summary and diagnostics.
- Stable error codes with a fix on the last line and an anchor in D2 §13: D8 `E_TOOLCHAIN`, `E_ENUM_NOT_FOUND`, `E_CLI_SHAPE`, `E_COUNT_MISMATCH`, `E_WORKTREE_EXISTS`; D10 `E_UNKNOWN_ID` (nearest id, three fixes), `E_BROKEN_LINK` (fragments checked), `E_STALE_RENDER` (diff + re-render command), `E_LEDGER_SCHEMA`, `E_FEATUREKINDS` (both set differences); D12 `E_NO_API_KEY`, `E_AUTH`, `E_MODEL`, `E_RATE_LIMIT`, `E_NETWORK` with `request-id`; D5 `E_PIN_MISSING`, `E_PREREQ`.
- D8: `--rev` defaults to the ledger pin, `--features-file`, `--expect-commands/--expect-features` (used in step 1b and `scripts/test.sh`, not by D5); worktree trap and collision message; safe to re-run.
- D5: stderr summary line always; zero units checked is exit 1; head == pin short-circuits to committed JSON; `watch` list from the ledger; params-doc before/after for unchanged ids; `--render` is the only writing mode.
- D10: renders into a temporary directory and diffs (never writes into the checkout); `<prefix>.*` rule; allowlist format `<id> # <reason>` including NuoCAD-only ids; fragment links checked in D1–D6 and README; ledger validated against `docs/solidcraft-port-ledger.schema.json`.
- D12: runner named (`bun`, fallback `npx -y tsx`); `--dry-run`; `--model`; redaction (never the key, never request headers); fallback count printed and recorded.
- D4: `not_started`; `watch` list; schema file.
- D3: `ErrorBase` and seven error types with the listed fields; `toolName` per entry, names never parsed; `expected_revision` optional on single ops and required in `batch`; one complete annotated example sequence across the three surfaces, the TypeScript form type-checked (`spec/examples/plate.ts`), labelled future-runtime; tool-subset mechanism named (`mcp-profiles.json`).
- D2 §6.7 distinguishes rejected command, committed evaluation failure, rolled-back batch and unknown transport outcome, each with the next safe action; §6.12 carries the reconcile recipe; §13 carries the sample row, scope block, move-the-pin runbook with a compatibility decision per changed parameter, and the error code reference; §0 links directly to examples, sample row, error reference and runbook.
<!-- /autoplan-accepted:dx -->

<!-- autoplan-accepted:eng -->
- D14 `package.json` + `bun.lock` (typescript 7.0.2, `@anthropic-ai/sdk`, `ajv`, `tsx`); `bun run check` is the compiler invocation; supersedes the DX line naming `npx -y -p typescript@7.0.2` and the `npx -y tsx` fallback (now `bun x tsx`).
- `scripts/lib/errors.sh` is the single registry of `E_*` codes (sourced by D5, D8, D10; mirrored in D12 and diffed by D10); `E_PREREQ` applies to all four scripts; new codes `E_BUILD`, `E_ENUM_PARSE`, `E_OVERLAY`, `E_MANIFEST`, `E_LEDGER_DISCIPLINE`, `E_ASSET_MISSING`.
- D8: `--out` (temp dir default), `--publish` (the only write into `docs/generated/`), `--cli-package`, `--features-md`, `manifest.json` (full SHA, extractor version, source hashes), `rust-version` read at rev, `cargo build --locked --offline`, shared `CARGO_TARGET_DIR`, worktree `--detach` + `remove --force` + `prune`, transitive type closure with serde defaults.
- D5: per-unit baseline (`lastReconciled`), `pending[]` events persisted, tokenised params diff with a separate wording-only count, exit 0 on a completed run, head-side extraction into a temp dir, "no structural difference" ≠ "reconciled".
- D10: start boundary and file-extension rejection, structured overlay checks, manifest ↔ ledger, ledger discipline, code-set diff, fixtures runnable without cargo or network; text scanning supplementary.
- D3: catalogue overlay `docs/cad-catalogue.overlay.json` (canonicalId, toolName, effects, batchable, supportedVariants, rejectedModes, dependencies, schemas where authored); typed methods on the example path plus a generated `CommandId` union; `operationId` idempotency key and `get_operation`; `expected_revision` required on every mutation (design.md stands; supersedes the DX line making it optional); `EvaluationFailed` as the eighth error type with `sideEffects: committed`; batch rules (batchable effects only, symbolic `$ref` to earlier steps, forward refs rejected, isolated evaluation, one publication boundary, any step failure aborts); the example batch JSON validated against the overlay.
- D2: cheat sheet marks rollback-marker → head as a known mismatch (session `evaluationCutoff` candidate); imported assets immutable by content hash and packaged with the log; §6.9 covers referenced types; §6.13 runbook starts with the `Cargo.lock`/`build.rs` skim and keeps `pending[]`; §6.15 scenario adds the rollback-with-amendment and deleted-import cases; §6.16 workflow tags `unresolved` until the rib unit or an approved provisional spec exists.
- D4: `pending[]`, per-row `lastReconciled` and `workflowTag`.
- D13: bash ≥ 4 without `mapfile`, git ≥ 2.40, jq ≥ 1.7, python3 named for `parse_feature_kinds.py`.
- §9: negative fixtures under `scripts/tests/` with a fake `--repo`; a `--head HEAD` run after upstream moves; D1 reports the v0.2.0 → pin registry diff and the three constant-registered ids.
<!-- /autoplan-accepted:eng -->
## Review record


### CEO phase (Phase 1), 2026-10-18

<!-- autoplan-baseline-edits:ceo {"sourceSha256":"5e50be586e46d99ace41ecfb0bbf3e27e51b6144264b91d58768009d541925f8","replacements":[{"oldText":"- **One command surface.** 391 registered commands plus 1 planned [measured: `grep CommandSpec::new` over `crates/engine/src/cmd/`; `docs/features.md:3` says 393],","newText":"- **One command surface.** 393 registered commands, 1 of them planned [measured: `docs/features.md:3`, generated from the registry; a grep for literal ids finds 391 because `inspect.silhouette` and `file.export_view_dxf` register through a `CMD` constant],"},{"oldText":"| Area | solidcraft families | Count (of 393) |","newText":"| Area | solidcraft families | Count (of 393, measured from the registry) |"},{"oldText":"| D8 | `scripts/solidcraft-extract.sh` → `docs/generated/solidcraft-commands.json`, `docs/generated/solidcraft-features.json` | Reads the pinned solidcraft checkout and emits every command (id, label, tab, panel, shortcut, params doc, source `file:line`) and every `FeatureKind` variant with its fields. D2's feature table and command map and D4's initial rows are generated from these files; D5 diffs them |","newText":"| D8 | `scripts/solidcraft-extract.sh --repo <path> --rev <sha>` (extract) or `--render` (re-render the markdown from the committed JSON, no checkout or build) → `docs/generated/solidcraft-commands.json`, `docs/generated/solidcraft-features.json`, `docs/generated/solidcraft-command-map.md`, `docs/generated/solidcraft-features.md` | Checks out `--rev` into a throwaway `git worktree`, builds and runs `solidcraft-cli commands` there (the registry as JSON: id, label, tab, panel, shortcut, params, enabled; precondition `cargo build -p solidcraft-cli`, minutes), adds each id's source `file:line` by grep of the literal id or of a `const CMD: &str = \"<id>\"` line (`source: null` with a reason when neither matches, which D10 tolerates), and parses `crates/doc/src/document.rs` for every `FeatureKind` variant and its fields. It also renders the two markdown tables that D2 links; `--render` alone redoes only that step from `docs/generated/*.json`. D4's initial rows are generated from the JSON filtered by the ledger's `scope`; D5 diffs it; D10 re-renders markdown from the committed JSON and fails on a stale table |"},{"oldText":"1b. **Write and run D8** against the pin; check its counts against the measured ones (391 ids\n   plus 1 planned, 71 `FeatureKind` variants).","newText":"1b. **Write and run D8** against the pin; its command count must equal the `solidcraft-cli commands`\n   registry length and the `docs/features.md` header at the pin (393, 1 planned), and its feature\n   count 71. Run D8 a second time at `v0.1.0` and report in D1 the ids added, removed and\n   renamed between v0.1.0 and the pin: that number decides whether id-keyed tracking is viable.\n   Then author the ledger's `scope` block (ids, prefix rules, exclusions, `featureKinds`) from\n   the §4 table, so D3 and D12 can use it before step 5."},{"oldText":"- D8's JSON has 391 command entries plus 1 planned and 71 feature variants at the pin.","newText":"- D8's JSON has 393 command entries (1 planned) and 71 feature variants at the pin, and its\n  rendered markdown matches the JSON (D10 re-renders from the committed JSON and diffs)."},{"oldText":"8. **Cross-check**: every command id named in D2, D3 and D4 exists in solidcraft's registry at\n   the pin (grep of `CommandSpec::new(\"<id>\"` over `crates/engine/src/cmd/`); every MCP tool\n   named in D3 maps to a method; links between D1–D6 resolve.","newText":"8. **Cross-check**: every command id named in D2, D3 and D4 exists in D8's extracted registry at\n   the pin; every MCP tool named in D3 maps to a method; links between D1–D6 resolve."},{"oldText":"JSON is the source of truth that D5 reads; the markdown is rendered from it |","newText":"JSON is the source of truth; `scripts/solidcraft-sync.sh --render` writes the markdown from it, and D10 fails when the markdown is stale |"},{"oldText":"| D5 | `scripts/solidcraft-sync.sh` | Given the ledger's pinned commit and a solidcraft checkout, lists","newText":"| D5 | `scripts/solidcraft-sync.sh --repo <path> [--since <rev>] [--head <rev>] [--render]` | Given the ledger's pinned commit and a solidcraft checkout (`--repo`; the pin side is extracted from a throwaway worktree; `--head` defaults to the checkout's HEAD), lists"},{"oldText":"diffs D8's extracted catalogue between pin and head (ids and `FeatureKind` fields added, removed, renamed), and prints markdown ready to paste into a triage note |","newText":"diffs D8's extracted catalogue between pin and head (ids and `FeatureKind` fields added or removed; a rename is reported only when the ledger's `renames` map names it, otherwise as remove plus add; upstream keeps no id-alias table), prints markdown ready to paste into a triage note, and with `--render` rewrites D4's markdown from its JSON |"},{"oldText":"Camera stays radians as in solidcraft (documented exception) or\n   is converted; decided in D3.","newText":"Degrees everywhere, the camera included (`yaw`, `pitch`, `fov` in degrees; the adapter\n   converts), so NuoCAD has no radians exception."},{"oldText":"- **Results**: a shared `OpResult`","newText":"- **Angles** are degrees in every parameter and result, camera included; adapters convert to the kernel's radians.\n- **Results**: a shared `OpResult`"},{"oldText":"and a **measured token budget** of the generated tool schemas for the basic set, recorded next to the exposure decision |","newText":"and the **token budget floor** measured by D12, recorded with date and model id next to the exposure decision |"},{"oldText":"- The token budget in D3 is measured (schemas serialised and counted), not estimated.","newText":"- D12 runs and prints a count; `docs/cad-api.md` records it as a floor with date and model id;\n  no third-party tokenizer is used."},{"oldText":"- **Units at the boundary**: degrees in NuoCAD params, conversion in the adapter\n  (recommended; matches design.md) vs. radians like solidcraft.\n","newText":""},{"oldText":"14. **Known upstream problems not to inherit**: the inconsistencies found (stale tool\n    descriptions, retry double-apply risk on `engine.execute`, params not schema-validated,\n    edge-pick snapping notes), action-matrix pass rate","newText":"14. **Known upstream problems not to inherit**: the five inconsistencies found: (1) the\n    `screenshot` tool and control-channel header say \"CPU render\" while headless renders on the\n    GPU (`crates/mcp/src/tools.rs:183`); (2) `Remote::call` retries a lost `engine.execute` once\n    and may apply it twice (`crates/mcp/src/backend.rs:186-188`); (3) `execute`/`batch` params\n    are not schema-validated; (4) the skills still say edge picks have no distance limit while\n    `edge_points` now refuses far picks (`crates/engine/src/cmd/features.rs:963-975`); (5) two\n    different batch caps, 1,000 JSON-RPC messages vs 10,000 `batch` steps; plus the action-matrix pass rate"},{"oldText":"Human: about 2 weeks for D1–D7 at the required evidence level. CC + gstack: one long session\nfor D1–D5, a short one for D6–D7 and verification.","newText":"Human: about 2.5 weeks for D1–D12 at the required evidence level [estimated]; D8 and D5 are the\nonly parts with real debugging (worktree, cargo build, parsing). CC + gstack: one long session\nfor D1–D5 and D8, a short one for D6, D7, D9–D12 and verification [estimated]."},{"oldText":"What is **not** reused: FreeCAD-computed `expected.json` values are used as given (they are\n    numbers, not code), with the source field kept.","newText":"FreeCAD-computed `expected.json` values are reused as data (numbers with their `source` field\n    kept); FreeCAD itself is not run, linked or read."},{"oldText":"4. **Write D2** sections 0–14, generating the feature table (§6.9) and the command map\n   (§6.11) from D8's JSON and `en.json` rather than by hand.","newText":"4. **Write D2** sections 0–16; §6.9 and §6.11 link D8's rendered `docs/generated/*.md` tables\n   instead of carrying hand-edited copies, so they cannot drift."},{"oldText":"9. **Feature semantics**: for each in-scope `FeatureKind`, its fields, the solidcraft\n   command(s) that create it, the kernel calls it needs, and the NuoCAD op entry it becomes.\n   Generated from the enum, kept as a table with one row per kind.","newText":"9. **Feature semantics**: for each in-scope `FeatureKind`, its fields, the solidcraft\n   command(s) that create it, the kernel calls it needs, and the NuoCAD op entry it becomes.\n   The fields column is D8's generated `solidcraft-features.md`; the guide adds the kernel-call\n   and op-entry columns in a companion table keyed by variant name, which D10 checks against the\n   JSON."},{"oldText":"11. **UX command map**: workspaces, ribbon tabs and panels, dialogs, the timeline bar,\n    selection filter and keyboard shortcuts, as a table from solidcraft's registry (`tab`,\n    `panel`, `shortcut`, `label`) to NuoCAD UI components. The React UI is written from this\n    map; no egui code is read for it.","newText":"11. **UX command map**: workspaces, ribbon tabs and panels, dialogs, the timeline bar,\n    selection filter and keyboard shortcuts. The registry columns (`tab`, `panel`, `shortcut`,\n    `label`) are D8's generated `solidcraft-command-map.md`; the guide adds the interaction\n    patterns (picking, dialog pattern, live preview, timeline editing, S box, marking menu) as\n    prose. The React UI is written from this map; no egui code is read for it."},{"oldText":"| D11 | `TODOS.md` | Deferred items from this review with context (pilot port, upstream issues, attribution checker) |","newText":"| D11 | `TODOS.md` | Deferred items with context (pilot port, upstream issues, attribution checker); created during this review, later steps append |\n| D12 | `scripts/count-tool-tokens.ts` | Derives draft JSON Schemas for the in-scope commands from D8's `params` docs (string, number, array and object shapes; everything else `{}` with the doc as description), builds the MCP tools array, sends it to Anthropic's `messages.count_tokens` for `claude-opus-5-5` (the model id is a constant at the top of the script; needs `ANTHROPIC_API_KEY`), and prints the count. The draft schemas understate the final ones, so the number is recorded in `docs/cad-api.md` as a floor with the date and model id |"},{"oldText":"6b. **Write D10** and run it; **write D11** with the deferred items.","newText":"6b. **Write D10** and run it; **append to D11** if later steps defer anything else."},{"oldText":"| D9 | `.claude/skills/solidcraft-sync/SKILL.md` | A thin Claude Code skill: run D5, walk the §6.13 triage checklist, update D4 rows in the same commit as any port. Agent-consumed instructions, so product rather than a process artefact |","newText":"| D9 | `.claude/skills/solidcraft-sync/SKILL.md` | A thin Claude Code skill with no logic of its own: run D5, walk the §6.13 triage checklist, update D4 rows in the same commit as any port. D5 stays runnable without Claude for the weekly triage. Agent-consumed instructions, so product rather than a process artefact |"},{"oldText":"- `scripts/solidcraft-sync.sh --pin f9342aa8` prints no changes; with `--since HEAD~50` it\n  prints commits grouped by area and names at least the `crates/engine/src/cmd` area.","newText":"- `scripts/solidcraft-sync.sh --repo ~/Projects/solidcraft --head f9342aa8` prints no changes;\n  with `--since HEAD~50` it prints commits grouped by area (at 100–250 commits a day the\n  `crates/engine/src/cmd` area is expected among them, not guaranteed)."},{"oldText":"| D4 | `docs/solidcraft-port-ledger.json` + `docs/solidcraft-port-ledger.md` | Pinned upstream commit; one row per port unit","newText":"| D4 | `docs/solidcraft-port-ledger.json` + `docs/solidcraft-port-ledger.md` | Pinned upstream commit; a machine-readable `scope` block (included command ids, prefix rules such as `sketch.constraint.*`, explicit exclusions, and a `featureKinds` list naming the in-scope `FeatureKind` variants) that decides membership for D4 generation, D10 and D12; a `status` enum per row (`not started | ported | reconciled | dropped`); a hand-maintained `renames` map (old id → new id, filled during §6.13 triage); one row per port unit"},{"oldText":"Roughly **160 of 393 commands**. The guide states the rule for everything else.","newText":"Roughly **160 of 393 commands** [estimated]; the exact count is produced by applying the ledger's\n`scope` block to D8's JSON in step 5 and written back into this table. The guide states the rule\nfor everything else."},{"oldText":"file; weekly sync; ids are the most stable thing upstream (`features.md` is generated from\n  them and the compatibility doc shims renames).","newText":"file; weekly sync; ids are the most stable thing upstream (`features.md` is generated from\n  them); renames are recorded by hand in the ledger when triage finds one."},{"oldText":"- **MCP exposure**: one tool per interface method (recommended; typed schemas, agent-friendly\n  names, matches \"methods mapped to MCP tool offerings\") vs. solidcraft's `execute` with a\n  catalogue (fewer tools, no schema per op).","newText":"- **MCP exposure**: hybrid, one tool per interface method plus `execute`/`batch` for the long\n  tail (recommended; typed schemas, agent-friendly names, matches \"methods mapped to MCP tool\n  offerings\") vs. solidcraft's `execute`-only with a catalogue (fewer tools, no schema per op)."},{"oldText":"upstream commits and files per watched area since the pin,","newText":"upstream commits and files per watched area from `--since` (default: the pin) to `--head`,"},{"oldText":"6. **Write D5** and run it once against the pin to prove it prints nothing new, then against\n   `HEAD~50` to prove it prints the expected areas. **Write D9** wrapping it.","newText":"6. **Write D5** and run it with `--head f9342aa8` to prove it prints nothing, then with\n   `--since HEAD~50` to prove it prints the expected areas. **Write D9** wrapping it. Run D12."},{"oldText":"| D10 | `scripts/check-port-docs.sh` | Greps every backticked dotted command id in D2, D3 and D4 against D8's extracted catalogue and fails on an unknown id; checks relative links in D1–D6 |","newText":"| D10 | `scripts/check-port-docs.sh` | Extracts candidate ids from D2, D3 and D4 by the grammar `<ns>.<name>[.<variant>]` where every segment is `[a-z0-9_]+`, `<ns>` is in the catalogue's namespace set, and the match ends at a non-identifier boundary (so `docs/features.md`, `l1.end`, `window.solidcraft.execute`, `@<org>/geom` and camelCase method names such as `ops.sketch.rectangleTwoPoint` never match), applies the allowlist `scripts/port-docs-allowlist.txt` for upstream control-channel names such as `control.pending`, and fails on an id absent from the committed D8 JSON; checks relative links in D1–D6; runs `solidcraft-extract.sh --render` and `solidcraft-sync.sh --render` against the committed JSON and fails when the rendered files differ; checks the §6.9 companion-table keys against the ledger's `featureKinds`. It never rebuilds solidcraft; JSON regeneration belongs to D5 |"},{"oldText":"- D10 (`scripts/check-port-docs.sh`) greps every backticked dotted id in D2–D4 against D8's\n  catalogue and exits non-zero on an unknown id.","newText":"- D10 (`scripts/check-port-docs.sh`) extracts ids by the grammar from D2–D4, checks them against\n  the committed D8 JSON and exits non-zero on an unknown id or a stale rendered table."},{"oldText":"- **Catalogue-first.** One `CommandCatalogue` (id, namespace, params schema, result schema,\n  annotations, doc) is the source of truth.","newText":"- **Catalogue-first.** One `CommandCatalogue` (id, `upstreamId`, namespace, params schema, result\n  schema, annotations, doc) is the source of truth; `upstreamId` is the solidcraft id, kept\n  separate from NuoCAD's canonical id so a later divergence is a mapping change, not a rename. In this plan the catalogue *type* lives in D3 and its\n  *data* is D8's JSON filtered by the ledger's `scope`; the generator that turns it into code is\n  OP-LAYER work, not this plan."},{"oldText":"3. **Layer map** Rust → TypeScript: `geom` → `@nuocad/geom`; `sketch` → `@nuocad/sketch`","newText":"3. **Layer map** Rust → TypeScript (the npm scope `@<org>` is a placeholder: the owner is\n   weighing a product rename, so no identifier in D2 or D3 carries the product name, and a rename\n   is a search-and-replace, not an API change): `geom` → `@<org>/geom`; `sketch` →\n   `@<org>/sketch`"},{"oldText":"- **The TypeScript interface ossifies before SCAFFOLD exists.**","newText":"- **A product rename is under consideration** (owner note, 2026-10-18: possibly `pushatoms.ai`,\n  with a broader \"AI-first software for physical products\" framing). Mitigation: D2 and D3 use\n  a placeholder npm scope and never put the product name in a type, method, tool or file name;\n  D1 and D2 prose says \"NuoCAD\" and is renamed wholesale if the decision lands. The broader\n  framing does not change this plan's scope and is raised at the gate, not decided here.\n- **The TypeScript interface ossifies before SCAFFOLD exists.**"},{"oldText":"- Manual: the feature table has one row per in-scope `FeatureKind` variant (count matches the\n  enum at the pin); the command map lists every in-scope command with its tab and panel.","newText":"- D10 checks that the §6.9 companion table's keys equal the ledger's `featureKinds` list and that\n  the list is a subset of D8's 71 variants; the command map lists every in-scope command with its\n  tab and panel."},{"oldText":"- **Namespaces as nested interfaces**: `ops.sketch.*`, `ops.solid.*`, `ops.construct.*`,\n  `ops.parameters.*`, `ops.timeline.*`, `ops.inspect.*`, `ops.file.*`, `ops.edit.*`,\n  `ops.view.*`.","newText":"- **Namespaces as nested interfaces**, one per upstream namespace that has an in-scope id, so the\n  id grammar is kept with no alias rule: `ops.sketch.*`, `ops.solid.*`, `ops.face.*`,\n  `ops.construct.*`, `ops.parameters.*`, `ops.expr.*`, `ops.timeline.*`, `ops.inspect.*`,\n  `ops.model.*`, `ops.file.*`, `ops.doc.*`, `ops.edit.*`, `ops.view.*`."},{"oldText":"generated with JSON Schema from the catalogue; plus `execute`,\n  `batch`, `list_commands`, `get_state`, `get_history`, `measure`, `screenshot`. Clients that","newText":"generated with JSON Schema from the catalogue (so `inspect.measure` becomes `inspect_measure`\n  and `view.screenshot` becomes `view_screenshot`; there are no separate alias tools); plus the\n  non-catalogue tools `execute`, `batch`, `list_commands`, `get_state`, `get_history`. Clients that"},{"oldText":"flags ledger units whose upstream paths changed,","newText":"flags ledger units whose upstream paths changed (a unit with `source: null` is skipped with a note),"},{"oldText":"5. **Write D4** with the pin `f9342aa8` and the initial unit rows for the §4 scope, all\n   `status: not started`.","newText":"5. **Complete D4**: rows generated from D8's JSON through the `scope` block written in 1b, all\n   `status: not started`; write the exact counts back into the §4 table."},{"oldText":"| D1 | `docs/solidcraft-investigation.md` | The findings with `file:line` evidence: licence, layering, command engine, feature model, sketch, naming, evaluation, MCP, control protocol and browser API, CLI, tests, skills, churn, the UX command map, inconsistencies found |","newText":"| D1 | `docs/solidcraft-investigation.md` | The findings with `file:line` evidence: licence, layering, command engine, feature model, sketch, naming, evaluation, MCP, control protocol and browser API, CLI, tests, skills, churn, the UX command map, inconsistencies found. Plus two pages added by the CEO voices: a **build-vs-wrap comparison** (WASM size of the non-UI crates, whether `kernel` separates from `gpu`/`render`, upstream appetite for a TypeScript binding, what NuoCAD's log, `intent` and `expected_revision` layer looks like wrapped around `Session::execute`, what is lost against OCCT), and a **competitive half-page** (who exposes CAD to agents today, what upstream will plausibly ship in 90 days, the three things NuoCAD does that none of them do; the first adopter and the outcome that earns adoption). Also the registry diff v0.1.0 → pin from step 1b |"},{"oldText":"    robustness runs 53.8% clean. The guide requires a test before a port, so a bug is not\n    ported silently.","newText":"    robustness runs 53.8% clean. The guide requires a test before a port, so a bug is not\n    ported silently.\n15. **Unresolved feasibility questions and the post-guide acceptance scenario**: the cheat\n    sheet's pairs (feature → op, marker → `head`, snapshot undo → `head` move, face name →\n    `role`) hide different state and identity semantics; solidcraft's roles and oracle numbers\n    come from truck while NuoCAD runs OCCT (different face decomposition, blend envelopes and\n    tolerances); NuoCAD's \"no geometric fallback\" turns every naming mismatch into a conflict.\n    The guide lists these as open questions and specifies the acceptance scenario the first\n    implementation must pass before the broad API is committed: a patterned feature, a\n    downstream edge reference, a parameter edit, a conflict repair, undo, reload; measured by\n    correct geometry, repair frequency, silent-error rate, latency and model cost. D12's token\n    count is secondary to that; an exposure-policy eval (ten recipes × two policies) is a\n    TODOS follow-up.\n16. **The roadmap serves one knowledge-driven workflow**: the guide's implementation roadmap\n    is ordered by the rib workflow (`parts/aircraft/rib.solid-sheet.md`, the knowledge unit\n    design.md names first), with the success criterion that a knowledge unit changes an\n    engineering decision, not merely that an extrusion succeeds. Each in-scope command is\n    tagged `required`, `helpful` or `unrelated` for that workflow in the ledger; broader\n    coverage stays in the guide as compatibility scope, not as an implementation commitment."},{"oldText":"| Files | STEP / STL / 3MF / OBJ import and export (via OCCT and our own mesh writers); native document is NuoCAD's log | 6 |","newText":"| Files | STEP / STL / 3MF / OBJ import and export (via OCCT and our own mesh writers), DXF export of sketch profiles (`sketch.export_dxf`; design.md's success criteria name DXF); native document is NuoCAD's log | 7 |"},{"oldText":"- **Scope creep to \"all 393\".** Mitigation: the §4 table and the out-of-scope list; a new area\n  needs a design.md note.","newText":"- **Scope creep to \"all 393\".** Mitigation: the §4 table and the out-of-scope list; a new area\n  needs a design.md note.\n- **Scope is a feature category, not a release.** Both CEO voices. Mitigation: §6.16 orders the\n  roadmap by one workflow and tags every command for it; the gate asks whether the first\n  release should be workflow-led.\n- **Kernel semantics differ.** Oracle numbers and lineage roles come from truck; NuoCAD runs\n  OCCT. Mitigation: §6.15 names it an open question with an acceptance scenario; no role\n  vocabulary is final until the first implementation measures what survives.\n- **The upstream relationship itself is contested.** The plan assumes continuous\n  reconciliation; one voice proposes a pinned reference with deliberate divergence, the other\n  wrapping the WASM engine. Mitigation: D1's build-vs-wrap page and the v0.1.0 → pin registry\n  diff give the gate numbers; the decision is the owner's."},{"oldText":"- **Naming**: adopt solidcraft's role vocabulary inside NuoCAD's `(stepId, index, role?)`\n  (recommended) vs. adopt lineage name strings wholesale (`F5:side:l1`). The first keeps\n  NuoCAD's conflict semantics; the second would import solidcraft's geometric fallback.","newText":"- **Naming**: adopt solidcraft's role vocabulary inside NuoCAD's `(stepId, index, role?)`\n  (recommended) vs. adopt lineage name strings wholesale (`F5:side:l1`). The first keeps\n  NuoCAD's conflict semantics; the second would import solidcraft's geometric fallback.\n- **Owner questions raised by both CEO voices** (not auto-decided; the plan text keeps the\n  owner's direction until answered): guide-first as written vs. a bounded guide with a blocking\n  pilot slice; \"complete basic CAD\" vs. a workflow-led first release; continuous upstream\n  reconciliation vs. pinned reference with deliberate divergence vs. wrapping the WASM engine;\n  and whether the possible rename and broader framing should precede locking the API."}]} -->

Mode: SELECTIVE EXPANSION (autoplan override; auto-decided). Review depth: implementation-ready
for the documents and scripts this plan produces; strategy-only for the code port they govern.
Design doc: gstack's finder found none for this branch; `docs/design.md` (generated by
/office-hours on 2026-07-31, status APPROVED, revised to 2026-10-15) is used as the problem,
constraints and approach source. The /office-hours offer was skipped on that basis.

#### Pre-review system audit

- `git log`: five commits on `main`; this branch has no diff against `origin/main` yet.
- No stash, no TODO/FIXME markers, no `CLAUDE.md`, no `TODOS.md` in the repo.
- Files touched in 30 days: `docs/design.md` (3), `docs/cad-landscape.md` (1).
- Prior learnings loaded (project-scoped; cross-project off): `replicad-limits` and
  `wingwright-no-booleans` (both 2026-07-31). Applied below under 0B: Wingwright offers no
  boolean, selection or dependency-graph code to reuse, which is one more reason the op
  vocabulary comes from solidcraft rather than from Wingwright.
- Brain digests: none available yet.
- Taste calibration: `docs/design.md` and `docs/cad-landscape.md` are the reference style
  (dated notes, receipts per claim, measured numbers). Nothing in the repo to avoid yet.
- Landscape check (Aside not installed; WebSearch used, read-only): (1) solidcraft coverage
  matches the local read (dual licence, MCP, early maturity, formerly SolveCraft); (2) no
  standalone TypeScript constraint solver on OCCT WASM exists; JSketcher's solver is
  TypeScript but an app, `occt-kernel-wasm` has an unfinished `sketch-toolkit`; (3) MCP design
  guidance splits: narrow tools for predictability vs. an `execute`/code surface for very
  large APIs; a Fusion 360 MCP server ships about 80 per-operation tools. Three-layer
  synthesis: [Layer 1] CAD apps expose one command registry; [Layer 2] hybrids (typed core
  tools plus a script tool) are the common MCP answer; [Layer 3] a catalogue that generates
  both lets NuoCAD change the exposure policy without touching CAD code, so the choice is a
  default, not an architecture.
- Eureka (logged): `docs/design.md` open question 1 says "Nobody ships one tool per CAD
  operation"; the Fusion 360 MCP server (faust-machines) does, with about 80 tools. The
  claim is corrected in the premise table below.

#### Premise table (reality row: premise-table)

| # | Premise | Claim | Receipt | Verdict |
|---|---|---|---|---|
| P1 | Licence | solidcraft is MIT OR Apache-2.0 | `~/Projects/solidcraft/LICENSE-MIT:1-3`, `Cargo.toml:9` | pass |
| P2 | One registry | 391 commands + 1 planned, dotted ids, JSON params | `crates/engine/src/cmd/mod.rs:97-120`; grep count [measured] | pass |
| P3 | Shared entry | UI, CLI, control, browser API, MCP all call `Session::execute` | `crates/engine/src/lib.rs:662`; `crates/mcp/src/backend.rs:251-255`; `apps/solidcraft-web/src/api.rs:48-62` | pass |
| P4 | Feature model | `FeatureKind` 71 variants, timeline `Vec<Feature>` + marker | `crates/doc/src/document.rs:523-1566`, `:2334` | pass |
| P5 | Kernel seam | No trait; opaque `Body` + free functions; only kernel uses truck | `crates/kernel/src/lib.rs:5-8,145-207`; `xtask/src/layers.rs:37-60` | pass |
| P6 | Sketch solver | In-house LM with constructive seed, 21,569 lines in `crates/sketch` | `crates/sketch/src/solver.rs:1-42`; wc [measured] | pass |
| P7 | MCP | 15 hand-written tools over stdio; `execute`/`batch` generic | `crates/mcp/src/tools.rs:62-282`, `:375-437` | pass |
| P8 | Velocity | 100–250 commits/day; repo created 2026-10-07; 1,481 commits | `git log --since='14 days ago'` [measured] | pass |
| P9 | Tests | 83 oracle cases; action matrix 85.9%; robustness 53.8% clean | `ls tests/oracle` [measured]; `docs/action-matrix.md:99`; `docs/robustness.md:109-116` | pass |
| P10 | design.md calls being revised | OP-LAYER "not a port"; no sketcher v1; fillet/chamfer not general | `docs/design.md:1783-1790`, `:689-715`, `:1907-1909` | pass |
| P11 | MCP exposure precedent | "Nobody ships one tool per CAD operation" | `docs/design.md:1612-1616` vs. Fusion 360 MCP server with ~80 tools (web, 2026-10-18) | finding: claim corrected |
| P12 | Clean-room provenance | solidcraft states behaviour comes from public docs, no GPL read | `AGENTS.md:55-67` (self-declared) | unverified |
| P13 | FreeCAD numbers | `expected.json` values are data with a `source` field, not code | `tests/oracle/README.md`; `tools/freecad-oracle/README.md` | pass |

unverified=1 (P12). Consequence: the guide treats verbatim code adoption as attributed and
reviewable, and prefers re-implementation from the data model and tests.

#### Reality rows

REALITY: premise-table finding 13 premises, 1 unverified (P12), P11 corrected docs/plans/2026-10-18-solidcraft-port-plan.md:300
REALITY: already-done pass git log origin/main for D1–D11 paths and --grep solidcraft: no hits docs/design.md:1
REALITY: surface-check pass CLI names in the plan are solidcraft's (`solidcraft-cli commands/run/oracle/mcp`) per apps/solidcraft-cli/src/main.rs:39-72; `npx -y -p typescript tsc` probed below apps/solidcraft-cli/src/main.rs:39
REALITY: binding-decisions pass gstack-decision-search --scope branch --recent 50 returned nothing; design.md decisions listed in §1 are honoured or revised with a dated note docs/design.md:398
REALITY: numbers pass every count tagged [measured] with its command; effort figures tagged [estimated] docs/plans/2026-10-18-solidcraft-port-plan.md:60
REALITY: deferred-asks pass no linked issue; owner's three asks (licence check, porting guide, interface+MCP mapping, MCP/CLI lessons) each map to D1/D2/D3 docs/plans/2026-10-18-solidcraft-port-plan.md:12
REALITY: pr-count pass no .gstack/ship-policy.json; one PR for D1–D11 docs/plans/2026-10-18-solidcraft-port-plan.md:1

#### 0A Premise challenge

Real problem: NuoCAD has an approved document model and MCP contract but no CAD op
vocabulary, no sketcher and no code. Designing the vocabulary from scratch was budgeted as
OP-LAYER greenfield. solidcraft has a tested, agent-proven vocabulary under a licence NuoCAD
can take. The pain is "define 160 operations, their parameters, replies and failure rules
well enough that an AI can drive them", and the plan addresses it directly by adopting and
translating an existing answer. The proxy risk is a guide nobody follows: a document is not a
port. Mitigation accepted below: the tables are generated (D8), the ids are checked (D10),
and the first follow-up is a pilot slice (TODOS).

Do-nothing cost: OP-LAYER designed in isolation at the 16–20 FTE-week budget, with the
sketcher still cut from v1, while a MIT solver and solver tests sit next door.

#### 0B Existing code leverage

| Sub-problem | Existing | Reused? |
|---|---|---|
| Document log, ids, MCP contract (`intent`, `expected_revision`) | `docs/design.md` §Document Specification, §Local MCP | Yes, unchanged; the guide maps onto them |
| Landscape, licence map, "ideas worth taking" | `docs/cad-landscape.md:456-499`, `:1246-1275` | Yes; D1 cites rather than repeats |
| Op vocabulary, params, replies | solidcraft registry, `docs/features.md`, `en.json` (316 `cmd.*` labels) | Yes, as data via D8 |
| Feature semantics | `FeatureKind` + `docs/book/src/guide/features.md` | Yes, as data |
| Test fixtures | `tests/oracle/*` (83), `examples/regressions/*.json` | Yes, as fixtures |
| Agent guidance | `skills/solidcraft-*` (4), `docs/mcp.md`, `docs/control-protocol.md` | Discipline re-authored; traps list adapted |
| Boolean / selection / DAG code | Wingwright | No (prior learning: none exists there) |
| Kernel | truck via `crates/kernel` | No; replicad/OCCT behind `GeometryKernel` |

No rebuild is proposed; nothing in NuoCAD exists to refactor.

#### 0C Dream state

```
  CURRENT STATE                      THIS PLAN                          12-MONTH IDEAL
  design doc + landscape;   --->   contract: guide, catalogue-    --->  TS runtime with basic CAD ops,
  no code, no vocabulary,          first TS interface, MCP              ported LM sketcher, MCP tools
  sketcher cut from v1             mapping, ledger + sync, legal        generated from the catalogue,
                                   scaffolding; zero runtime            weekly upstream sync, knowledge
                                                                        library on top
```
Delta: moves toward the ideal by replacing vocabulary design with a tested vocabulary and by
putting the sketcher back in scope under MIT. It does not move the runtime; SCAFFOLD and the
pilot slice follow.

#### Decision ledger

| ID and owner | Contract and evidence | Current | Proposed | Status | Exact approval and scope |
|---|---|---|---|---|---|
| ROW-1 approach (CEO) | Owner asked for a porting guide before any code port; TS interface + MCP mapping | A) guide + interface + ledger + sync (D1–D11) | B) investigation + interface only; C) A + pilot slice | approved | Owner message 2026-10-18 ("develop a porting guide first"); autoplan P1 picks A; C violates the owner's ordering |
| ROW-2 MCP exposure (CEO) | design.md open Q1; web: hybrids common; Fusion MCP ships ~80 tools | Hybrid: one tool per basic-set method (generated) + `execute`, `batch`, `list_commands`, `get_state`, `get_history`, `measure`, `screenshot`; subset config for small clients | `execute`-only like solidcraft | approved (taste; gate item) | autoplan P1/P5; token budget measured in D3 before the first skill is written |
| ROW-3 sketch solver (CEO) | `crates/sketch` MIT, 21.6k lines; planegcs LGPL | Port LM solver first; `SketchSolver` admits planegcs later | planegcs first | approved (taste; gate item) | autoplan P1 |
| ROW-4 naming (CEO) | design.md `(stepId,index,role?)`; solidcraft roles `side:<curve>`, `top`, `blend:<edge>` | Adopt role vocabulary inside NuoCAD ids; no geometric fallback | Lineage strings wholesale | approved (taste; gate item) | autoplan P5 |
| ROW-5 units (CEO) | design.md Units: degrees; solidcraft radians internal | Degrees in NuoCAD params; convert in adapters; camera documented | Radians | approved | design.md:1341 already decided; P4 |
| ROW-6 cherry-picks (CEO) | 0G list below | 8 added, 3 deferred, 2 rejected | — | approved | autoplan P2/P3/P4 per item |

Approval readiness: PASS (ROW-1..ROW-6; authority: owner message for ROW-1, autoplan
principles for the rest; taste rows re-presented at the Phase 4 gate).

#### 0D decisions (auto)

- ROW-1: A. Completeness A=9/10 (everything the owner asked, no code), B=5/10, C=10/10 but
  outside the owner's ordering. Rejected: B, C.
- ROW-2: hybrid. Completeness hybrid=9/10 (typed schemas plus a long-tail escape hatch),
  execute-only=6/10 (no per-op schema; params unvalidated, the gap found in solidcraft).
  Close approaches → TASTE.
- ROW-3: port. Note: options differ in kind. Port keeps NuoCAD MIT-only and matches the
  ported UX; planegcs is mature but LGPL and a second behaviour. → TASTE.
- ROW-4: role vocabulary. Completeness 9/10 vs 7/10 (wholesale strings import the
  "unverified" geometric fallback NuoCAD forbids). → TASTE.
- ROW-5: degrees. Mechanical.

#### 0E Mode

SELECTIVE EXPANSION, auto-decided (autoplan override). Planned changed files: 13 [estimated:
D1–D11 plus `docs/design.md`], under the 15-file reduction threshold. Handoff line sent.

#### 0F/0G Cherry-picks (each auto-decided; P2 add when in blast radius and < 1 day CC; P3 defer; P4 reject duplicates)

| # | Proposal | Effort (human / CC) | Risk | Decision | Why |
|---|---|---|---|---|---|
| 1 | Generate the command map and feature table by script (D8) | M / S | low | ADDED | In radius; makes D2 regenerable and D5 diffable |
| 2 | Pilot-port one vertical slice under the guide | L / M | medium | DEFERRED (TODOS) | Owner: guide before code; needs SCAFFOLD |
| 3 | Thin `/solidcraft-sync` skill (D9) | S / S | low | ADDED | Agent-consumed instructions; < 5 files |
| 4 | Measure the MCP tool-schema token budget in D3 | S / S | low | ADDED | Decides ROW-2's default with a number |
| 5 | Adapt the four skills' traps list into D2 | — | — | REJECTED | Already §6.12 |
| 6 | File upstream inconsistencies as solidcraft issues | S / S | low | DEFERRED (TODOS) | Outward-facing; owner decides |
| 7 | Attribution checker script | S / S | low | DEFERRED (TODOS) | No ported file exists yet (P5) |
| 8 | Control-protocol lessons in D2 §12 | S / S | low | ADDED | Owner asked what to learn from MCP and CLI |
| 9 | Ledger as JSON + rendered markdown (D4) | S / S | low | ADDED | D5 needs a machine-readable ledger |
| 10 | Three side-by-side examples in D3 | S / S | low | ADDED | Delight; shows the mapping rules working |
| 11 | "First ten minutes" + cheat sheet (D2 §0) | S / S | low | ADDED | Delight; knowledge concentration risk |
| 12 | D10 id and link checker as a script, not a manual step | S / S | low | ADDED | Verification must be rerunnable |
| 13 | Headless render parity (`screenshot` returns image + renderer tag) | — | — | REJECTED | design.md MCP-READBACK already owns it |

10x ambition (recorded, not expanded): the catalogue makes NuoCAD's CAD surface a generated
artefact (interface, MCP tools, docs, test scaffolds, UI command map), so solidcraft becomes
a feed of vocabulary and test cases rather than code, and other kernels (replicad today,
solidcore if it lands) or front-ends plug into the same catalogue. Platform potential: high.

Delight scan: items 9–12 above plus a sync output that pastes straight into a triage note (D5).

#### 0I Temporal interrogation

```
  HOUR 1 (foundations):   the pin (f9342aa8), the layer map, the id grammar, D8's JSON shape
  HOUR 2-3 (core):        which of the 71 FeatureKind variants are in scope (the §4 table decides),
                          how `Extent`, `ProfileSel`, `PlaneRef`, picks become TS types
  HOUR 4-5 (integration): units per parameter (radians vs degrees), role vocabulary vs lineage
                          names, where `intent`/`expected_revision` sit in every signature
  HOUR 6+ (polish/tests): tsc strictness, D10 catching a typo'd id, token budget surprising
                          everyone, D5 on HEAD~50 printing something useful
```
Feasibility blockers: none for documents; the token budget may force ROW-2's default to a
subset (that is why it is measured). Effort: human ≈ 2 weeks [estimated]; CC+gstack ≈ 1 long
session + 1 short [estimated].

<!-- autoplan-accepted:ceo -->
- D1 investigation report with a `file:line` receipt per claim, including the UX command map, the five MCP inconsistencies found, the build-vs-wrap comparison, the competitive half-page and the v0.1.0 → pin registry diff; verified by D10's link check.
- D2 porting guide sections 0–16 as listed in §6 (15: feasibility questions and acceptance scenario; 16: workflow-ordered roadmap with `required|helpful|unrelated` tags), including control-protocol lessons; feature table and command map generated from D8; verified by D10 (ids; companion-table keys equal the ledger's `featureKinds`, a subset of the 71 variants; every in-scope command with tab and panel).
- D3 `spec/cad-api.ts` compiling under `tsc --noEmit --strict`, `docs/cad-api.md` with the method → MCP tool table, three side-by-side examples, and a token budget for the basic-set tool schemas measured with Anthropic's `messages.count_tokens` (model id recorded).
- D4 ledger as JSON (source of truth) plus markdown rendered by `solidcraft-sync.sh --render`, pinned to `f9342aa8`, one row per in-scope unit, all `not started`.
- D5 sync script (`--repo`, `--since`, `--head`, `--render`; pin side from a throwaway worktree; renames only from the ledger's `renames` map, else remove plus add): prints nothing with `--head f9342aa8`; prints grouped commits and the catalogue diff for `--since HEAD~50`; verified by running both.
- D8 extract script (`--repo`, `--rev`, throwaway worktree, `solidcraft-cli commands` as the source; `source: null` with a reason for ids registered through a constant; `--render` re-renders markdown from committed JSON without a build) producing commands and features JSON plus rendered markdown tables; counts equal the registry length (396, 1 planned) and 71 at the pin.
- D9 `/solidcraft-sync` skill with no logic of its own that runs D5 and walks the §6.13 checklist.
- D10 checker (segment grammar `[a-z0-9_]+` with boundary, allowlist `scripts/port-docs-allowlist.txt`, `featureKinds` check, no solidcraft build): unknown id, broken relative link, or a generated table or ledger markdown that is stale against its committed JSON exits non-zero; verified by running it on D1–D6.
- D11 `TODOS.md` with the three deferred items and context.
- D12 `scripts/count-tool-tokens.ts`: draft schemas from D8 `params` for the scope block's ids, `messages.count_tokens` for `claude-opus-5-5`, count recorded in `docs/cad-api.md` as a floor with date and model id.
- D4 ledger JSON carries a `scope` block (ids, prefix rules, exclusions, `featureKinds`), a `renames` map and a `status` enum (`not started | ported | reconciled | dropped`); the scope block is authored in step 1b and the §4 counts are replaced by exact counts after step 5.
- No identifier in D2 or D3 (type, method, tool, file, npm scope) carries the product name; the npm scope is a placeholder.
- D6 dated revision note in `docs/design.md` recording the three changed calls; no other rewriting.
- D7 `NOTICE` and `ATTRIBUTION.md` with the MIT notice text and an empty table.
- Units: degrees in NuoCAD parameters, the camera included; converted in adapters; every angle-bearing parameter listed in D2 §5.
- Entity references: solidcraft role vocabulary inside `(stepId, index, role?)`; no geometric fallback; sketch ids ported as-is; the vocabulary is provisional until the §6.15 acceptance scenario has run.
- The catalogue carries `upstreamId` separately from the canonical id; `sketch.export_dxf` is in file scope.
<!-- /autoplan-accepted:ceo -->

#### Spec Review Loop (0H) result

Three launches (the cap). Scores 6/10, 7/10, 7/10; FAIL each time on fixable items. Findings:
13 + 10 + 12 = 35, all applied to the working plan and recorded as baseline edits against the
Step 0 checkpoint. The 12 launch-3 fixes were verified by readback (`issues verified: 12 of 12`,
applied edits); `spec not re-verified` by a reviewer after launch 3. Document approval:
auto-decided A (autoplan). Metrics appended to `analytics/spec-review.jsonl`.

#### Step 0.5 Dual voices

**Claude CEO voice (native, in-host), input `ceo 88b9295c…`, completed.** Ten findings:

| # | Severity | Finding | Disposition (see Phase 4 gate) |
|---|---|---|---|
| N1 | Critical | Guide precedes practice; pilot slice deferred to TODOS. Fix: invert, build `sketch.rectangle.two_point → solid.extrude → solid.fillet → inspect.measure` over replicad first, write D2 §§4–7, 9 from it; defer D5, D9, D10 | Challenges the owner's ordering ("guide first"); USER CHALLENGE candidate pending Codex |
| N2 | Critical | "Wrap, don't port" never analysed: the non-UI crates already compile to WASM (`window.solidcraft.execute`); binding them behind the TS interface collapses the ledger to one version pin. Fix: one-page build-vs-wrap comparison in D1 (WASM size, kernel separability, upstream appetite, log layer around `Session::execute`), decided at the gate | Challenges the premise of a translation; USER CHALLENGE candidate pending Codex; D1 addition accepted regardless (P1) |
| N3 | High | Public API pinned 1:1 to an 11-day-old vocabulary. Fix: diff the registry v0.1.0 → pin in step 1b; treat solidcraft ids as the catalogue's `upstreamId`, not NuoCAD's canonical name | Accept the measurement and the `upstreamId` field (P1, in radius); the alias-grammar question stays as drafted until the measurement exists |
| N4 | High | Porting a 21k-line finite-difference LM solver to avoid LGPL is cost without a clear win; start with planegcs behind `SketchSolver`, port the model, vocabulary, DOF reporting and tests | Reverses ROW-3 (taste); already a gate item; recommendation at the gate updated to show this voice |
| N5 | High | No competitive section; the closest competitor is upstream itself. Fix: half a page in D1 on who exposes CAD to agents and NuoCAD's three differentiators | Accept (D1 addition, P1) |
| N6 | High | Oracle numbers and lineage roles come from truck; NuoCAD runs OCCT. Fix: add the risk; the pilot measures which tolerances and role names survive | Accept the risk row (P1); the measurement belongs to the pilot (TODOS) unless N1 is accepted at the gate |
| N7 | Medium | MCP exposure decided by token count, not task success. Fix: small eval, ten recipes × two policies | Defer: needs a runtime; recorded in TODOS as the follow-up to D12 |
| N8 | Medium | UX command map and Fusion idiom are off-thesis for an AI component repository. Fix: keep tab/panel/label as D8 data; drop the interaction-pattern prose and the React-UI commitment from D2 | Challenges the owner's "complete user experience" scope; USER CHALLENGE candidate pending Codex |
| N9 | Medium | Process weight out of proportion: D5, D9, D10 before any ported unit. Fix: ship D8 and a minimal D4; defer the rest to the first ported unit | Overlaps N1; same disposition |
| N10 | Medium | The rename/framing decision should precede locking the API | Already raised at the gate; accept the wording that a broader framing may change the first public interface |

Kept as-is by this voice: D1's evidence discipline, D7, D8's extract-from-registry approach,
the `scope` block, degrees-only angles, NuoCAD's conflict semantics, the §6.14 list.

**Codex CEO voice (outside, provider codex, model gpt-6-astra, plan-review tier frontier), completed, `OUTSIDE_STATUS: completed provider=codex host=claude`, `FINDINGS: P0`.** Eight findings:

| # | Severity | Finding | Disposition |
|---|---|---|---|
| C1 | Critical | The plan postpones the product (knowledge library) to build porting infrastructure; `parts/aircraft/rib.solid-sheet.md` is empty. Fix: keep guide-first, but make the roadmap serve one knowledge-driven workflow with the criterion that knowledge changes an engineering decision | Accepted as D2 §6.16 (P1) |
| C2 | High | "Complete basic CAD" is a feature category, not a release; DXF (design.md success criteria) is missing from file scope. Fix: classify commands `required|helpful|unrelated` for a named workflow | DXF added to §4 (P1); tags accepted in §6.16; the release-shape question is UC4 |
| C3 | High | The guide is a large investment before its assumptions can fail; the pilot is deferred. Fix: bounded first guide + blocking pilot milestone; owner-hour estimate with cuts | UC1 (with Claude N1); owner-hour repricing noted for the gate |
| C4 | High | Upstream velocity mistaken for an obligation to follow upstream; default to a pinned reference and deliberate divergence, cap reconciliation effort | UC3 (with Claude N2/N9, different remedy) |
| C5 | High | The hardest work (identity semantics, OCCT vs truck, stricter conflicts) is presented as terminology translation. Fix: list as unresolved feasibility questions with an acceptance scenario | Accepted as D2 §6.15 (P1) |
| C6 | High | Solver ownership chosen on an incomplete build-vs-reuse argument; design.md already accepts LGPL WASM; consider Rust/WASM boundary. Fix: decision matrix | UC2 (with Claude N4); matrix folded into D1's build-vs-wrap page |
| C7 | High | Competitive thesis assumes an unoccupied feature combination creates adoption; state the first adopter; decide whether pushatoms.ai changes the promise | Accepted into D1's competitive page (P1); framing is UC5 (owner) |
| C8 | Medium | Acceptance measures documentation consistency, not agent effectiveness. Fix: post-guide release gates (completed tasks, successful edits, silent-error rate, repair effort, latency, cost); exposure policies compared on tasks | Accepted into §6.15; exposure eval → TODOS |

Recommendation (verbatim): "Revise to a bounded, workflow-led guide with a mandatory post-guide feasibility gate because the current plan commits scarce capacity to broad CAD replication before validating the knowledge product or the portability assumptions."

**Consensus and User Challenges.** Both voices independently recommend changing the owner's
stated structure on four points, so none is auto-decided:

| UC | Owner said | Both voices recommend | Claude | Codex |
|---|---|---|---|---|
| UC1 | Porting guide first, no code before it | A bounded guide plus a blocking pilot slice (`sketch.rectangle.two_point → solid.extrude → solid.fillet → inspect.measure` over three oracle recipes) before the full contract and automation; defer D5, D9, D10 to the first ported unit | N1, N9 | C3 |
| UC2 | Our own solvers as the implementation | Start with planegcs (or Rust/WASM) behind `SketchSolver`; port solidcraft's sketch model, constraint vocabulary, DOF reporting and tests, not its numerics | N4 | C6 |
| UC3 | Track upstream continuously by ledger and weekly sync | Change the relationship: Claude proposes analysing a WASM wrap of the non-UI crates; Codex proposes a pinned reference with deliberate divergence and a capped reconciliation budget | N2 | C4 |
| UC4 | Complete basic CAD user experience, including the UX command map | A workflow-led first release (the rib), commands tagged for it; drop the React-UI commitment and interaction-pattern prose from the guide | N8 | C2 |
| UC5 | (owner note) possible rename to pushatoms.ai and broader framing | Decide the framing before locking the API; it may change the first public interface | N10 | C7 |

Single-voice items accepted as additive (no direction change): N3 (registry diff, `upstreamId`),
N5/C7 (competitive page), N6/C5 (feasibility questions), C8 (release gates), C2 (DXF).
Deferred: N7/C8's exposure-policy eval (needs a runtime) → TODOS.

```
CEO DUAL VOICES — CONSENSUS TABLE:
  Dimension                            Claude                Codex                 Consensus
  1. Premises valid?                    partly (N2, N6)       partly (C4, C5)       CONFIRMED: two premises unverified (translation-only, OCCT≈truck)
  2. Right problem to solve?            no as ordered (N1)    no as ordered (C1,C3) CONFIRMED: pilot/feasibility gate before the full guide → UC1
  3. Scope calibration correct?         no (N8, N9)           no (C2)               CONFIRMED: workflow-led release, lighter process → UC4
  4. Alternatives sufficiently explored? no (N2, N4)          no (C6)               CONFIRMED: wrap and planegcs under-analysed → UC2, UC3
  5. Competitive/market risks covered?  no (N5)               no (C7)               CONFIRMED: add the competitive page; first adopter unnamed
  6. 6-month trajectory sound?          at risk (N3, N10)     at risk (C4, C7)      CONFIRMED: API pinned to a young vocabulary; framing decision pending → UC5
CONFIRMED = completed subagent + outside; both completed this phase.
```

#### Current scope (published before Section 1)

Mode SELECTIVE EXPANSION (auto-decided). Governing rows: ROW-1 approach A (owner message);
ROW-2 hybrid MCP exposure (taste, gate); ROW-3 port LM solver first (taste, gate; both voices
now recommend the opposite, UC2); ROW-4 role vocabulary (taste, gate); ROW-5 degrees
(settled); ROW-6 cherry-picks: 9 added (D8, D9, D10, D11, D12, control-protocol lessons, JSON
ledger, side-by-side examples, first-ten-minutes and cheat sheet), 3 deferred to TODOS, 2
rejected as duplicates. Spec-review fixes (35) and the additive voice findings are accepted.
UC1–UC5 are pending for the owner at the gate; the Implementation plan keeps the owner's
direction until then.

#### Section 1: Architecture Review

The plan ships documents and five scripts; the architecture is the information flow between
them and the upstream checkout.

```
  ~/Projects/solidcraft (git, pinned f9342aa8)
        │  git worktree add (throwaway, --rev)      ┌──────────────────────────────┐
        ▼                                            │ docs/generated/              │
  D8 solidcraft-extract.sh ──cargo build──▶ solidcraft-cli commands ──▶ solidcraft-commands.json
        │                                            │ solidcraft-features.json     │
        └──parse crates/doc/src/document.rs ─────────▶ solidcraft-command-map.md    │
                                                     │ solidcraft-features.md       │
                                                     └──────────────┬───────────────┘
                 scope block + renames map + rows                   │ read-only
  D4 solidcraft-port-ledger.json ◀──(generated rows)────────────────┤
        │  --render                                                 │
        ▼                                                           ▼
  D5 solidcraft-sync.sh ──(pin JSON vs head JSON, git log by area)──▶ triage note (stdout)
  D9 SKILL.md ──runs──▶ D5                                          │
  D2 guide ──links──▶ generated/*.md      D3 spec/cad-api.ts + docs/cad-api.md ◀── D12 count
        ▲                                                           │
  D10 check-port-docs.sh ──(ids by grammar, links, re-render diff, featureKinds)── fails CI
```

- **Boundaries.** D8 is the only component that touches cargo and the Rust tree; everything
  downstream reads committed JSON. That boundary is what lets D10 run in CI without a Rust
  toolchain and is the reason the voices' "no rebuild in the checker" fix mattered.
- **Data flow, four paths (D8 as the representative new flow).** Happy: worktree → build →
  JSON with 393 ids → markdown. Nil: `--repo` missing or `--rev` unknown → `git rev-parse
  --verify` fails → exit 2 with the path and rev named, nothing written. Empty: the CLI prints
  an empty array (a broken build) → the count check fails → exit 1, no files overwritten
  (write to a temp file, move on success). Error: `cargo build` fails → exit 1 with the last 20
  lines of cargo output; the worktree is removed by a trap.
- **State machine (ledger row `status`).**
  ```
    not started ──port lands──▶ ported ──sync reconciles──▶ reconciled ──upstream change──▶ ported
         │                         │                              │
         └──────── dropped ◀───────┴──────────────────────────────┘
    invalid: reconciled → not started (a row is never un-ported; drop it instead); dropped → anything
    (re-add as a new row). D10 rejects a status outside the enum.
  ```
- **Coupling.** D10 and D5 couple to D8's JSON shape; D8 couples to upstream's layout
  (`crates/engine/src/cmd`, `crates/doc/src/document.rs`, the CLI's JSON fields). Justified
  for D10/D5 (one schema, documented in D8's header); the upstream coupling is the plan's
  whole premise and is isolated in two variables at the top of D8.
- **Scaling.** Not a concern: 393 entries, kilobytes of JSON; D8's cost is the cargo build.
- **Single points of failure.** The solidcraft checkout and the pin: a force-push upstream
  could orphan `f9342aa8`. Mitigation accepted (T6): D8 records the pin's tree hash and D1 the
  tag nearest the pin; if the commit vanishes, the generated JSON at the pin is already
  committed, so nothing is lost.
- **Security architecture.** No endpoints. D8 runs upstream build scripts (see Section 3).
  D12 sends generated tool schemas to Anthropic over the SDK with a key from the environment.
- **Production failure scenario.** Upstream renames `document.rs` or changes the CLI JSON
  field names → D8's parse yields 0 variants or missing fields → the count check fails loudly
  before any file is written. Handled.
- **Rollback.** Documents and scripts in one PR; `git revert` in a minute. Generated files are
  committed, so a bad regeneration is a visible diff, not a hidden state change.
- **Value test for artefacts about the work.** D10 (checker): consumed by CI and by whoever
  edits D2–D4; it changes behaviour by failing a PR on an unknown id or stale table; smallest
  version is one script; retires when the catalogue generator (OP-LAYER) subsumes it. D4
  (ledger): consumed by D5 and by triage; retires or shrinks to one pin if the owner chooses
  "pinned divergence" or "wrap" at UC3. D5/D9: consumed by the weekly triage; both voices
  note they have no consumer until the first unit is ported (UC1); they stay in scope by the
  owner's direction and are the first thing to cut if UC1 is accepted. D12: consumed once, by
  the exposure decision; retires after the exposure eval (TODOS).
- **Elegance / platform.** The catalogue-first shape means the same JSON feeds the interface,
  the tools, the docs and the UI map; that is the platform property worth keeping whatever the
  gate decides. Cherry-picks fit: none adds coupling beyond the JSON schema.

Decision gate: Analyze → the SPOF and the "no rebuild in D10" points are new; Resolve → both
are inside accepted scope and need no new choice (T6 adds the tree hash; D10 already reads
committed JSON after launch 3); Apply → plan matches. **2 issues found, both resolved.**

#### Section 2: Error & Rescue Map

```
  METHOD/CODEPATH                 | WHAT CAN GO WRONG                          | EXCEPTION CLASS (shell/TS)
  --------------------------------|--------------------------------------------|---------------------------
  D8 extract: worktree add        | repo missing; rev unknown; dirty worktree   | git exit≠0
  D8 extract: cargo build         | toolchain missing; build error; disk full  | cargo exit≠0
  D8 extract: solidcraft-cli cmds | not JSON; empty; missing fields            | jq parse error / count≠393
  D8 extract: parse document.rs   | enum moved; 0 or ≠71 variants              | count mismatch
  D8 extract: source grep         | id registered via constant                 | no match → source:null
  D8 --render                     | generated JSON missing or invalid          | jq parse error
  D5 sync                         | --since/--head not in repo; ledger JSON bad | git/jq exit≠0
  D5 sync: rename detection       | renames map names an id that no longer exists | lookup miss
  D10 check                       | grammar false positive; broken link; stale render; status outside enum | grep/diff exit≠0
  D12 count-tool-tokens           | no API key; 401; 429; 5xx; schema rejected (400) | Anthropic SDK typed errors
  D12 schema derivation           | params doc unparseable                     | fallback {} + warning
  tsc on spec/cad-api.ts          | type error                                 | tsc exit≠0

  EXCEPTION CLASS            | RESCUED? | RESCUE ACTION                                       | USER SEES
  ---------------------------|----------|-----------------------------------------------------|----------------------------------
  git exit≠0 (D8/D5)         | Y        | print the failing command and args; exit 2; trap removes worktree | "rev X not found in <repo>"
  cargo exit≠0               | Y        | tail -20 of cargo output; exit 1; nothing written    | the build error
  jq parse / count mismatch  | Y        | print expected vs actual; keep previous generated files (temp+mv) | "expected 393 ids, got N"
  source:null                | Y        | record reason field; D5/D10 skip with a note         | a note per such id
  renames lookup miss        | Y        | report as "stale rename entry" and continue          | one warning line
  D10 false positive         | Y        | allowlist file; message names file:line and the matched token | the token to allow or fix
  D10 stale render           | Y        | print the diff; exit 1                               | the diff
  status outside enum        | Y        | exit 1 naming the row                                | the row id
  SDK AuthenticationError    | Y        | exit 1: "set ANTHROPIC_API_KEY"                      | that line
  SDK RateLimitError         | Y        | retry up to 3× with backoff (SDK default max_retries) then exit 1 | the retry count
  SDK APIStatusError 400     | Y        | print the offending tool name from the error body; exit 1 | which tool's schema is invalid
  SDK APIConnectionError/5xx | Y        | SDK retries; then exit 1                             | "API unavailable"
  schema derivation fallback | Y        | `{}` with the doc as description; warning counted; the count is labelled a floor | "N tools used fallback schemas"
  tsc exit≠0                 | Y        | surface tsc output                                   | the type error
```
No catch-alls: each script uses `set -euo pipefail` and names the failing step; D12 catches
the SDK's typed error classes in a most-specific-first chain, never a bare `catch`. **14 error
paths mapped, 0 GAPS.** The two silent understatements (fallback schemas, remove+add instead
of rename) are labelled in their outputs by design.

#### Section 3: Security & Threat Model

| Threat | Likelihood | Impact | Mitigated? |
|---|---|---|---|
| D8 runs `cargo build` on upstream code, which executes upstream `build.rs` (e.g. `crates/doc/build.rs`) and proc-macros on the developer's machine | Med | High | Partly: the same exposure already exists whenever the owner builds solidcraft locally; the plan pins a reviewed commit and `deny.toml` restricts registries to crates.io. Accepted residual; noted in D2 §2 and the D8 header. No sandbox is added (out of scope) |
| D12 egress: tool schemas and upstream param prose leave the machine to Anthropic | Low | Low | Yes: only generated schemas, no secrets, no design data; key from `ANTHROPIC_API_KEY`, never logged or committed |
| Upstream prose (param docs, labels) flows into generated markdown and, later, into agent-facing tool descriptions: a prompt-injection channel from upstream | Low | Med | Yes for this plan: D2 §12 keeps the rule that descriptions name only real tools; D8 writes prose as data; the generator (later) must escape and must not interpret it. Recorded as a rule, not code, here |
| D9 skill passes arguments to D5 | Low | Med | Yes: the skill calls D5 with fixed flags; `--repo` comes from a config line, quoted; no user text reaches a shell |
| Path handling: `--repo` with spaces or `..`; worktree under `$TMPDIR` | Low | Low | Yes: all paths quoted; worktree created with `mktemp -d`; `git -C` used throughout |
| Ledger JSON edited by hand: injection into rendered markdown (a `|` or `<script>`) | Low | Low | Yes: renderer escapes pipes; markdown is not served as HTML by this repo |
| New dependencies | Low | Low | `@anthropic-ai/sdk` for D12 only (official SDK); bash, git, jq, bun or tsx already present |
| Data classification | — | — | No PII, no credentials in any deliverable; `TODOS.md` and docs are public-safe |
| Audit trail | — | — | git history; D4 rows carry the reconciling commit |

**9 items examined, 0 High-severity unmitigated; 1 accepted residual (upstream build scripts).**

#### Section 4: Data Flow & Interaction Edge Cases

```
  D8:  --repo/--rev ─▶ VALIDATE (rev-parse, worktree) ─▶ TRANSFORM (build, run CLI, parse enum, grep sources)
       ─▶ PERSIST (temp files → mv into docs/generated/) ─▶ OUTPUT (counts, path, tree hash)
       shadow: nil repo/rev → exit 2 before any write | empty CLI array → count check → exit 1, no mv
               cargo OOM/timeout → exit 1, trap cleans | duplicate ids in CLI output → fail (set -u on jq unique check)
               partial write → impossible (mv is atomic per file) | encoding → CLI output is UTF-8 JSON; labels may hold non-ASCII, preserved
  D5:  ledger.json + --repo [--since] [--head] ─▶ VALIDATE (jq schema, rev-parse both) ─▶ TRANSFORM (extract at pin if not cached,
       extract at head, diff ids/fields, git log --name-only by area) ─▶ OUTPUT markdown
       shadow: pin missing from repo → exit 2 naming the pin | identical pin and head → "no changes" | ledger `renames` entry stale → warning
               two D5 runs at once → each uses its own mktemp worktree; a JSON cache keyed by sha is written atomically
  D10: docs ─▶ VALIDATE (files exist) ─▶ TRANSFORM (extract ids by grammar, resolve links, re-render) ─▶ OUTPUT pass/fail list
       shadow: CRLF files → normalised before grep | id inside a fenced code block → still checked (intended) | allowlist missing → treated as empty
  D12: generated JSON + scope ─▶ VALIDATE (key present unless --dry-run) ─▶ TRANSFORM (derive schemas, build tools[]) ─▶ count_tokens ─▶ OUTPUT
       shadow: no key → --dry-run prints the array and exits 0 with "not counted" | 400 → names the tool | >1 MB tools array → refuse (sanity cap)
```
Async ordering: none; every script is sequential and single-process; the only shared mutable
state is `docs/generated/` and the ledger, written atomically (temp + mv) and reviewed in git.
Interaction edge cases (CLI tools, no UI):

```
  INTERACTION                       | EDGE CASE                         | HANDLED? | HOW
  run D8 twice                      | stale worktree from a crash       | Y        | `git worktree prune` at start; mktemp names
  run D5 without D8 output          | missing generated JSON            | Y        | extracts the pin side itself (cached)
  edit ledger by hand               | trailing comma / wrong status     | Y        | jq schema check names the row
  D10 on a doc that quotes an id in prose | false unknown id            | Y        | allowlist; grammar requires a known namespace
  D12 with a stale generated JSON   | counts a different scope          | Y        | prints the JSON's `rev` and the ledger's pin; warns on mismatch
  rename of the project             | identifiers carry "NuoCAD"        | Y        | accepted rule: none do; prose renamed wholesale
```
**6 edge cases mapped, 0 unhandled.**

#### Section 5: Code Quality Review

- **Organisation.** `scripts/` holds D5, D8, D10 (bash, `set -euo pipefail`, shellcheck-clean)
  and D12 (TypeScript, run with `bun` or `npx tsx`). The Rust enum parse in D8 is the one
  part that is awkward in bash; finding: do it in a small `python3 -I` helper under
  `scripts/lib/` (stdlib only) and call it from D8, keeping D8 the entry point. Accepted (T3).
- **Duplicated behaviour.** D5 `--render` (ledger markdown) and D8 `--render` (command map and
  feature tables) both render markdown from JSON. Finding: one renderer, `scripts/lib/render.sh`
  (or the same python helper), called by both, so D10 re-renders through a single code path.
  Accepted (T3).
- **Naming.** Deliverable names say what they do; `solidcraft-` prefixes keep upstream tooling
  distinct from NuoCAD's own future scripts. No product name in identifiers (accepted rule).
- **Error handling patterns.** Named failures, atomic writes, no catch-alls (Section 2).
- **Missing edge cases.** Covered in Section 4; `--since` and `--head` both validated.
- **Over-engineering.** D9 is deliberately logic-free. The voices' concern that D5/D9/D10
  predate any ported unit is a scope question (UC1), not a code-quality one.
- **Under-engineering.** D12's schema derivation from prose is heuristic by design and labelled
  a floor; acceptable for a one-time decision input.
- **Complexity.** D8's main function branches on `--render` vs extract, on cached vs fresh,
  and on three failure classes; keep it under five branches by splitting extract/render into
  functions. Noted for the implementer.

**2 issues found (enum parse in python helper; one shared renderer), both accepted into T3.**

#### Section 6: Test Review

```
  NEW THING                     | TEST TYPE    | HAPPY PATH                              | FAILURE PATH                           | EDGE CASE
  D8 extract                    | integration  | at pin: 393 ids, 71 variants, 2 source:null | bad --rev → exit 2, no files written | --rev v0.1.0: diff vs pin non-empty
  D8 --render                   | unit (shell) | renders from committed JSON; idempotent  | missing JSON → exit 1                  | label with `|` escaped
  D5 sync                       | integration  | --head f9342aa8 → "no changes"            | --repo wrong → exit 2                  | renames map entry → reported as rename
  D5 --render                   | unit         | ledger markdown idempotent               | invalid ledger JSON → row named        | status outside enum → exit 1
  D10 check                     | unit         | passes on D1–D6                           | fixture doc with `solid.extrudez` → exit 1 | `ops.sketch.rectangleTwoPoint` not matched; stale render detected
  D12 count                     | unit + live  | --dry-run prints tools[] and count of fallbacks | no key, no --dry-run → exit 1 with message | 400 names the tool
  spec/cad-api.ts               | compile      | tsc --strict passes                      | a deliberate type error fails          | —
  docs links                    | unit         | D10 passes                               | broken relative link → exit 1          | anchor links ignored
  TODOS/ATTRIBUTION/NOTICE      | manual       | present, non-empty                        | —                                      | —
```
Assertion check (requirement → assertion → wrong result rejected → `no_claim`):
- D8 counts: `assert ids == 393 && planned == 1 && variants == 71`; rejects a broken build or a
  moved enum; `no_claim=semantic correctness of params docs (counts only)`.
- D8 source grep: `assert count(source==null) == 2 at pin`; rejects a grep regression;
  `no_claim=none beyond protects`.
- D5 no-changes: `assert stdout == "no changes"` at `--head pin`; rejects a diff bug;
  `no_claim=rename detection beyond the map (remove+add by design)`.
- D10: fixture with one bogus id and one camelCase method → exactly one failure named;
  `no_claim=prose-quoted ids outside the grammar (allowlist by design)`.
- D12 dry-run: tools array length equals the scope's id count; `no_claim=final schema size
  (floor; fallback count printed)`.
- tsc: exit 0; `no_claim=runtime behaviour (types only)`.

Test harness: `scripts/test.sh` runs the unit checks (no cargo, no network) and, with
`--integration`, the D8/D5 runs against `~/Projects/solidcraft`; CI runs the unit set. Ambition
check: the Friday-2am test is D10 on main plus tsc; the hostile-QA test is a fixture doc full
of near-ids; the chaos test is killing D8 mid-build and re-running (worktree prune, temp+mv).
Pyramid: unit-heavy shell checks, two integration runs, no E2E (nothing to drive). Flakiness:
D5 `--since HEAD~50` depends on upstream history (wording already "expected"); D12 live needs a
key (skipped and reported when absent). No LLM prompt files are changed.

**Diagram produced; 1 gap: `scripts/test.sh` was not a deliverable. Accepted (T7, in radius).**

#### Section 7: Performance Review

No queries, indexes, pools or jobs. D8's cargo build is minutes once per pin; share
`CARGO_TARGET_DIR` with the owner's own solidcraft builds so the worktree build is incremental
(T3 notes it). D5 caches extracted JSON per sha under `.gstack/cache/` so the pin side is
built once. D10 and the renderers run in seconds. D12 sends one request under 100 KB. **1
issue (target-dir sharing), accepted into T3.**

#### Section 8: Observability & Debuggability

Scripts print a banner per step, the counts, the paths written and the pin/head shas; D5's
output *is* the triage note; D10 names each failure as `file:line: <token>`; D12 prints model
id, tool count, fallback count, bytes and tokens. Generated JSON carries `rev`, `treeHash`,
`extractedAt`, `extractor` version. Three weeks later a bad table is reconstructable from the
committed JSON and git history. Runbook: D2 §13 (triage checklist) and the scripts' `--help`.
No dashboards or alerts: nothing runs unattended. **0 gaps.**

#### Section 9: Deployment & Rollout

One PR with D1–D12; no migrations or flags. Generated files are committed so CI needs no Rust
toolchain. Finding: the repo has no CI; add `.github/workflows/docs-check.yml` running
`scripts/test.sh` (unit set: D10, tsc, renders) on pull requests. One file, in radius;
accepted (T8). Rollback: revert the PR. Post-merge check: D10 green on `main`; D5 `--head
f9342aa8` prints "no changes". **1 risk flagged (no CI), accepted.**

#### Section 10: Long-Term Trajectory

- Debt introduced: a hand-maintained `renames` map; generated files in git; D8's coupling to
  upstream file layout (two variables). Documentation debt is negative: D2 §0 exists for the
  new contributor.
- Path dependency: the public vocabulary pinned to upstream ids (voice N3); mitigated by
  `upstreamId` and the registry diff in step 1b. Reversibility **4/5**: everything is docs and
  scripts; the one sticky thing is the vocabulary, and UC1–UC4 keep it provisional.
- Ecosystem fit: bash + jq + TypeScript, matching the design doc's stack; no new runtime.
- The one-year question: obvious if the gate resolves UC1–UC5; the guide explains the why.
- What comes after: SCAFFOLD, the pilot slice (or a wrap spike), OP-LAYER generating code from
  the catalogue. The architecture supports all three because the catalogue is data.
- Retrospective on cherry-picks: D8 and the JSON ledger were right; D5/D9/D10 may have been
  accepted early (both voices), which is why UC1 is on the gate rather than hidden. Nothing
  rejected turned out load-bearing.
**Reversibility 4/5, 3 debt items.**

#### Section 11: Design & UX Review

SKIPPED (no UI scope): the plan changes no screens or components; the UX command map is data
about upstream, consumed by a later React UI that is outside this plan.

#### Outside voice (closing sequence item 1)

Completed in Step 0.5 above (Codex, gpt-6-astra, `OUTSIDE_STATUS: completed`); findings
integrated through the consensus table; review-log row written (`codex-plan-review`,
`issues_found`, `source: codex`, phase `ceo`).

#### TODO choices

All TODOs were decided in 0G and the voices (pilot slice, upstream issues, attribution
checker, exposure eval): four items, all in `TODOS.md`. None remain.

#### Approval readiness

PASS. Rows ROW-1 (owner message), ROW-2/3/4 (autoplan taste, gate), ROW-5 (design.md), ROW-6
(autoplan P2/P3/P4 per item), spec-review fixes 1–35 (autoplan P1/P5), voice additives (P1),
T1–T8 below (derived from accepted findings). UC1–UC5 are not approvals; they are the gate's
questions and the plan keeps the owner's direction until answered.

#### NOT in scope

Deferred (TODOS.md): pilot slice; upstream issues; attribution checker; exposure-policy eval.
Rejected: adapting the skills' traps list separately (duplicate of §6.12); headless render
parity (design.md MCP-READBACK owns it). Out-of-scope upstream families: sheet metal, plastic,
surfaces, components and joints, motion, explode, configurations, contact sets, render jobs,
materials beyond a colour, canvases, libraries, mesh conversion, drawings, URDF, FreeCAD/Rhino
import, the egui UI, truck and `crates/kernel`, gpu, render, crash hooks, packaging, locales.
Not in this plan at all: porting code, SCAFFOLD, the React UI, the MCP server, the bridge.

#### What already exists

See 0B: design.md (document spec, MCP contract, local MCP topology), cad-landscape.md
(solidcraft entry, licence map, ideas table), solidcraft's registry, `en.json`, oracle
fixtures, skills and docs, all reused as data; Wingwright not reused.

#### Dream state delta

See 0C. After this plan: the contract and the sync mechanism exist; the runtime does not.
If UC1 is accepted, the delta also includes one working slice over OCCT, which both voices
value more than the full guide.

#### Error & Rescue Registry

The Section 2 tables (14 codepaths, 14 rescued, 0 GAPS).

#### Failure Modes Registry

```
  CODEPATH              | FAILURE MODE                      | RESCUED? | TEST? | USER SEES?            | LOGGED?
  ----------------------|-----------------------------------|----------|-------|-----------------------|--------
  D8 extract            | build fails / rev missing         | Y        | Y     | error + step          | stdout
  D8 extract            | counts drift (≠393/≠71)           | Y        | Y     | expected vs actual    | stdout
  D8 extract            | id registered via constant        | Y        | Y     | source:null + reason  | JSON
  D8/D5 --render        | stale or invalid JSON             | Y        | Y     | diff / parse error    | stdout
  D5 sync               | pin or head not in repo           | Y        | Y     | named rev             | stdout
  D5 sync               | rename not in map                 | Y (by design) | Y | remove + add        | stdout
  D10 check             | false positive id                 | Y        | Y     | token + allowlist hint| stdout
  D10 check             | broken link / stale render        | Y        | Y     | path / diff           | stdout
  D12 count             | no key / 4xx / 5xx                | Y        | Y     | message / tool name   | stdout
  D12 count             | fallback schemas understate       | Y (labelled) | Y | "floor", fallback count | docs/cad-api.md
  tsc                   | type error                        | Y        | Y     | tsc output            | stdout
  upstream pin          | commit force-pushed away          | Y        | N     | D5 "pin not found"    | stdout
```
**12 rows, 0 CRITICAL GAPS** (the last row is rescued and visible; its test is the manual
check that the committed JSON at the pin exists, noted in T6).

#### Scope Expansion Decisions

Accepted: D8, D9, D10, D11, D12, control-protocol lessons, JSON ledger with scope and renames,
side-by-side examples, first-ten-minutes and cheat sheet, token budget (D12), voice additives
(D1 pages, §6.15, §6.16, DXF, `upstreamId`). Deferred: pilot slice, upstream issues,
attribution checker, exposure eval. Skipped: traps-list adaptation, render parity.

#### Diagrams

1. System architecture: Section 1. 2. Data flow with shadow paths: Section 4. 3. State
machine (ledger status): Section 1. 4. Error flow: Section 2. 5. Deployment sequence:
`PR → CI (scripts/test.sh: D10, tsc, renders) → review → merge → D10 on main`. 6. Rollback:
`bad merge? → git revert <sha> → CI green → done` (generated files revert with the commit).

#### Stale Diagram Audit

`docs/design.md:398` architecture diagram and `:632` dream-state table: still accurate; D6 adds
a dated note and changes neither. No diagram in this plan is stale.

## Implementation Tasks
Synthesized from this review's findings. Each task derives from a specific finding above.
Run with Claude Code or Codex; checkbox as you ship.

- [ ] **T1 (P1, human: ~3d / CC: ~45min)** — docs — Write D1 investigation with receipts, including the build-vs-wrap page, the competitive half-page and the v0.1.0 → pin registry diff
  - Surfaced by: Step 0 / dual voices N2, N5, C7, N3
  - Files: `docs/solidcraft-investigation.md`
  - Verify: every claim has a `file:line`; D10 link check passes
- [ ] **T2 (P1, human: ~2d / CC: ~30min)** — scripts — D8 `solidcraft-extract.sh` (+ python3 -I enum parser) with `--repo/--rev/--render`, temp+mv writes, tree hash, `source: null` handling
  - Surfaced by: Section 1 (SPOF, boundaries), Section 2, Section 5
  - Files: `scripts/solidcraft-extract.sh`, `scripts/lib/parse_feature_kinds.py`, `scripts/lib/render.sh`, `docs/generated/*`
  - Verify: at pin 393 ids / 1 planned / 71 variants / 2 `source:null`; `--render` idempotent; bad `--rev` exits 2 with nothing written
- [ ] **T3 (P1, human: ~1d / CC: ~20min)** — scripts — Shared renderer and target-dir sharing; D5 `--render` and D8 `--render` call `scripts/lib/render.sh`; `CARGO_TARGET_DIR` reused
  - Surfaced by: Section 5 (duplication), Section 7
  - Files: `scripts/lib/render.sh`, `scripts/solidcraft-sync.sh`, `scripts/solidcraft-extract.sh`
  - Verify: D10's re-render diff is empty after either script renders
- [ ] **T4 (P1, human: ~2d / CC: ~40min)** — spec — D3 `spec/cad-api.ts` (13 namespaces, three seams, `OpResult`, typed errors, `upstreamId`, degrees everywhere, no product name) and `docs/cad-api.md` with the tool table and three side-by-side examples
  - Surfaced by: §7 decisions, launch-3 B2, voice N3
  - Files: `spec/cad-api.ts`, `docs/cad-api.md`
  - Verify: `npx -y -p typescript tsc --noEmit --strict spec/cad-api.ts` exits 0
- [ ] **T5 (P1, human: ~4d / CC: ~60min)** — docs — D2 porting guide §0–§16 linking the generated tables; D4 ledger JSON with scope (ids, prefixes, exclusions, featureKinds), renames, status enum, workflow tags; rendered markdown
  - Surfaced by: §6, launch-2/3 findings, voices C1, C5
  - Files: `docs/solidcraft-porting-guide.md`, `docs/solidcraft-port-ledger.json`, `docs/solidcraft-port-ledger.md`
  - Verify: D10 passes; companion-table keys equal `featureKinds`; §4 counts written back
- [ ] **T6 (P2, human: ~1d / CC: ~20min)** — scripts — D5 `solidcraft-sync.sh` with `--repo/--since/--head/--render`, per-sha JSON cache, renames map, `source:null` tolerance, tree-hash record; D9 skill
  - Surfaced by: Section 1 (SPOF), Section 4, launch-3 N1
  - Files: `scripts/solidcraft-sync.sh`, `.claude/skills/solidcraft-sync/SKILL.md`
  - Verify: `--head f9342aa8` prints "no changes"; `--since HEAD~50` prints grouped commits
- [ ] **T7 (P2, human: ~1d / CC: ~20min)** — scripts — D10 `check-port-docs.sh` (segment grammar, allowlist file, links, re-render diff, featureKinds, status enum) and `scripts/test.sh` (unit set; `--integration` for D8/D5)
  - Surfaced by: Section 6 (harness gap), launch-3 N5/N7
  - Files: `scripts/check-port-docs.sh`, `scripts/port-docs-allowlist.txt`, `scripts/test.sh`
  - Verify: fixture with `solid.extrudez` fails; `ops.sketch.rectangleTwoPoint` passes; stale render fails
- [ ] **T8 (P2, human: ~2h / CC: ~10min)** — ci — `.github/workflows/docs-check.yml` running `scripts/test.sh` on pull requests
  - Surfaced by: Section 9 (no CI)
  - Files: `.github/workflows/docs-check.yml`
  - Verify: the workflow runs green on the PR
- [ ] **T9 (P2, human: ~3h / CC: ~15min)** — scripts — D12 `count-tool-tokens.ts` (`--dry-run`, draft schemas, `claude-opus-5-5` constant, typed SDK error chain) and the floor recorded in `docs/cad-api.md`
  - Surfaced by: launch-2 #2, launch-3 N6, Section 2
  - Files: `scripts/count-tool-tokens.ts`, `docs/cad-api.md`
  - Verify: `--dry-run` prints the array and fallback count; live run prints a token count
- [ ] **T10 (P2, human: ~1h / CC: ~10min)** — docs — D6 dated note in `docs/design.md`; D7 `NOTICE` and `ATTRIBUTION.md`; D11 already created
  - Surfaced by: §1 direction table, §6.2 legal
  - Files: `docs/design.md`, `NOTICE`, `ATTRIBUTION.md`
  - Verify: note present with date and links; D10 link check passes

_No new tasks from Section 8 (observability) or Section 11 (skipped)._

#### Completion Summary

```
  +====================================================================+
  |            MEGA PLAN REVIEW — COMPLETION SUMMARY                   |
  +====================================================================+
  | Mode selected        | SELECTIVE EXPANSION (auto-decided)          |
  | System Audit         | docs-only repo; no code, no CI; design doc  |
  |                      | approved 2026-07-31; 2 prior learnings used |
  | Step 0               | 6 ledger rows; 13 cherry-picks (9 add, 3   |
  |                      | defer, 2 reject); spec loop 3/3, 35 fixes   |
  | Section 1  (Arch)    | 2 issues found (both resolved)              |
  | Section 2  (Errors)  | 14 error paths mapped, 0 GAPS               |
  | Section 3  (Security)| 9 items, 0 High unmitigated, 1 residual     |
  | Section 4  (Data/UX) | 6 edge cases mapped, 0 unhandled            |
  | Section 5  (Quality) | 2 issues found (accepted, T3)               |
  | Section 6  (Tests)   | Diagram produced, 1 gap (T7)                |
  | Section 7  (Perf)    | 1 issue found (T3)                          |
  | Section 8  (Observ)  | 0 gaps found                                |
  | Section 9  (Deploy)  | 1 risk flagged (no CI → T8)                 |
  | Section 10 (Future)  | Reversibility: 4/5, debt items: 3           |
  | Section 11 (Design)  | SKIPPED (no UI scope)                       |
  +--------------------------------------------------------------------+
  | NOT in scope         | written (4 deferred, 2 rejected, families)  |
  | What already exists  | written                                     |
  | Dream state delta    | written                                     |
  | Error/rescue registry| 14 rows, 0 CRITICAL GAPS                    |
  | Failure modes        | 12 total, 0 CRITICAL GAPS                   |
  | TODOS.md updates     | 4 items (all added)                         |
  | Scope proposals      | 14 proposed, 10 accepted (EXP + SEL)        |
  | CEO plan             | written (~/.gstack/projects/NuoCAD/ceo-plans/2026-10-18-solidcraft-porting-guide.md) |
  | Outside voice        | codex (gpt-6-astra) completed; native completed |
  | Lake Score           | 3/3 recommendations chose complete option   |
  | Diagrams produced    | 6 (architecture, data flow, state, error,   |
  |                      | deployment, rollback)                       |
  | Stale diagrams found | 0                                           |
  | Unresolved decisions | 5 (UC1–UC5, owner questions at the gate)    |
  | Reality rows         | 7/7 rows (PLAN_REALITY complete), 1 unverified |
  +====================================================================+
```

#### Unresolved Decisions

UC1 guide-first vs bounded guide + blocking pilot; UC2 own LM solver vs planegcs/WASM first;
UC3 continuous reconciliation vs pinned divergence vs wrap; UC4 complete basic CAD vs
workflow-led release; UC5 rename and framing before locking the API. None defaulted; the plan
text keeps the owner's direction; all five are presented at the Phase 4 gate.

### Design phase (Phase 2), 2026-10-18

SKIPPED: no UI scope detected in Phase 0 (`uiRequired: false`; the plan changes no screens or
components). Not a completed review. Outside status: skipped; native: skipped.

### DX phase (Phase 2.5), 2026-10-18

Mode: DX POLISH (autoplan override). Product type (auto-detected, autoplan-confirmed): primary
**Library/SDK** (a TypeScript interface whose methods are also MCP tools), with a **Claude Code
Skill** (D9), **CLI scripts** (D5, D8, D10, D12) and **Documentation** (D1, D2). No prior DX
reviews on this project (`NO_PRIOR_DX_REVIEWS`); no brain digests. Two prior learnings were
loaded in Phase 1 and do not bear on DX.

#### 0A Developer persona (auto-selected, P6)

```
TARGET DEVELOPER PERSONA
========================
Who:       Primary: an AI coding agent (Claude Code or Codex) driving CAD through MCP tools; the
           plan and design.md name the agent as the primary user. Secondary (the persona that can
           use this plan's artefacts today): the solo contributor porting units from the guide,
           evenings and weekends.
Context:   Agent: handed "build this bracket" with a tool list and docs/cad-api.md. Contributor:
           clones the repo, wants to port one command without reading 380k lines of Rust.
Tolerance: Agent: one tool error without a fix line and it guesses; it cannot ask. Contributor:
           ten minutes to a green check or they close the tab.
Expects:   Agent: typed tool schemas, a measure tool, errors that say what to do next, stable ids.
           Contributor: a README, three commands that work, a table that says what to port next.
```

#### 0B Empathy narrative (first person; observed facts from the plan, predictions marked)

*Agent.* I am asked for a 40 × 30 × 20 plate with a 5 mm fillet. I list tools and see about 160
names such as `sketch_rectangle_two_point`, `solid_extrude`, `solid_fillet`, plus `execute`,
`batch`, `get_state`. The names are the solidcraft ids I may already know from its skills
(observed: plan §6.4). I open `docs/cad-api.md`; the first thing I find is the same recipe three
ways: solidcraft `batch` JSON, the TypeScript call, the MCP tool call (observed: D3). I call
`sketch_create` with `intent` and `expected_revision` because every mutating tool requires them
(observed: §6.4). The reply carries `revision`, `head` and `created.curves` (observed). When I pick
an edge with a point that is 3 mm off, I expect `BadParams` with the nearest edge and its point
(predicted: the plan requires agent-ready errors but has not written them). If I send a stale
`expected_revision` I get `Conflict` with the current state (observed: design.md). What I cannot
do yet is run any of this: the plan ships no runtime (observed), so my journey is designed, not
measured.

*Contributor.* I clone the repo. There is no `README.md` (observed: the repo has `docs/`,
`parts/`, `TODOS.md`, `.gitignore`). I find `docs/solidcraft-porting-guide.md` and its §0 "first
ten minutes" (planned, D2). It tells me to run `scripts/test.sh`; I need bash, git, jq and bun or
node, which nothing told me before I ran it (predicted friction). It passes. I open the ledger
markdown, pick a `not started` row, read its §9 line (fields, kernel calls, op entry), and know
what to write. When I mistype an id in the guide, D10 names the file, line and token and suggests
the allowlist (planned). When upstream moves, `scripts/solidcraft-sync.sh --since` prints a
triage note I can paste (planned).

#### 0C Competitive DX benchmark

Clock definition. Contributor clock: `git clone` → read D2 §0 → `scripts/test.sh` green → first
ledger row understood; fresh machine with git, bash, jq, bun present; cargo not needed for the
unit set. Agent clock (future): `claude mcp add` → first `batch` → `measure` reply; not
measurable in this plan. Research: Aside not installed; WebSearch returned general `claude mcp
add` guidance only, no CAD-specific onboarding times; `docs/cad-landscape.md` (2026-10-14) and
solidcraft's own docs supply the rest. Times are estimates unless marked.

| Tool | Start → result | Time + evidence type | DX choice | Source |
|---|---|---|---|---|
| solidcraft MCP | download binary → `claude mcp add solidcraft -- solidcraft-cli mcp` → 8-step `batch` → `measure` | ≈3–5 min, estimated from the documented session | `execute` + `batch` over 393 ids; four skills; compact replies; annotations | `~/Projects/solidcraft/docs/mcp.md` |
| Fusion 360 MCP server (faust-machines) | install add-in → ~80 per-operation tools, one op per call | unknown | per-op tools; batching banned | web, 2026-10-18 |
| Zoo MCP | API key → `execute_kcl` → measure | unknown | code-mode (KCL program) | `docs/cad-landscape.md:735` |
| brepjs + Claude Code skill | `npm i` → skill → run program → verification CLI | unknown | `run_program` + typed naming failures | `docs/cad-landscape.md:651` |
| **NuoCAD, contributor (this plan)** | clone → §0 → `scripts/test.sh` → ledger row | ≈8 min estimated before fixes; 4–5 min after (0F) | generated tables, checker with file:line, JSON ledger | plan D2 §0, D10 |
| **NuoCAD, agent (future runtime)** | `claude mcp add --transport http nuocad http://127.0.0.1:8765/mcp` → tools → `batch` → `measure` | not measurable yet; design target Competitive | hybrid: typed tools + `execute`/`batch` | `docs/design.md` Local MCP; plan §7 |

Limitation: only solidcraft's time is comparable to the agent clock, and it is estimated from
docs, not observed; the contributor clock has no peer with the same boundary.

**Target (auto-decided, P5 fewer steps): Competitive, 2–5 minutes** on the contributor clock,
reached by the 0F fixes below (README, prerequisite check with install hints, `--help` on every
script, §0 leading with three commands). The agent clock's target is recorded as Competitive
and measured by the exposure eval in `TODOS.md` once a runtime exists.

#### 0D Magical moment (auto-decided, P5 lowest-effort vehicle)

The moment: a recipe the developer already knows from solidcraft appears as a typed TypeScript
call and an MCP tool call with the same ids, side by side, and `scripts/test.sh` proves the
docs are consistent in one command. Vehicle: the three side-by-side examples already in D3 plus
a green `scripts/test.sh`, both existing capabilities. Out-of-scope opportunities (not added in
POLISH): a hosted playground; a `try` command that runs one recipe over replicad.

#### 0F Developer journey map (contributor persona; auto-decided per friction point)

```
STAGE           | DEVELOPER DOES                                   | FRICTION POINTS                                           | STATUS
----------------|--------------------------------------------------|-----------------------------------------------------------|--------
1. Discover     | lands on the repo                                 | no README.md; docs/ only (observed)                       | fixed: README.md pointing to design.md, guide §0, scripts/test.sh (T11, in radius)
2. Install      | needs bash, git, jq, bun or node, python3; cargo  | prerequisites unstated; first failure is a cryptic         | fixed: scripts/test.sh and every script check prerequisites first and print the
                | only for --integration                            | "jq: command not found"                                   | install command per missing tool (T12)
3. Hello world  | runs scripts/test.sh                              | none after 2; layered --help missing                       | fixed: every script has --help with one example per flag; non-interactive by default (T12)
4. Real usage   | ports a unit: §9 row → code → ledger row → D10    | ledger row edited by hand in JSON; format undocumented      | fixed: §13 shows a complete row and the status enum; a `--set` flag is an out-of-scope opportunity
5. Debug        | reads a D10 or D8 failure                         | messages name file:line but no stable code or doc anchor   | fixed: stable error codes (E_UNKNOWN_ID, E_STALE_RENDER, E_PIN_MISSING, E_COUNT_MISMATCH, E_NO_API_KEY, E_PREREQ) with anchors in §13 (T12)
6. Upgrade      | moves the pin after a triage                      | "move the pin" procedure not written                       | fixed: §13 "move the pin" runbook with exact commands and the order (D8 at new rev → diff → ledger → D10) (T13)
```

#### 0G First-time developer confusion report

```
FIRST-TIME DEVELOPER REPORT
============================
Persona: solo contributor (secondary persona; the agent persona cannot run anything yet)
Attempting: port one solidcraft command under the guide

CONFUSION LOG:
T+0:00  git clone; `ls` shows docs/, parts/, TODOS.md. No README. Opens docs/ and picks the
        longest file (design.md, 2,000 lines) by mistake.                      [addressed: T11 README]
T+0:30  Finds docs/solidcraft-porting-guide.md §0; it says run scripts/test.sh.
T+1:00  `scripts/test.sh` fails: "jq: command not found" from inside a pipeline.  [addressed: T12 prerequisite check]
T+1:30  Installs jq; reruns; green in seconds. Opens docs/solidcraft-port-ledger.md.
T+2:00  Picks `solid.chamfer`; the §9 companion row names the kernel call and the op entry;
        the generated features table gives the fields. Knows what to write.
T+3:00  Wants to mark the row `ported`; edits the JSON by hand; unsure of the field names.
                                                                                 [addressed: §13 example row]
T+3:30  Runs scripts/check-port-docs.sh; it fails on `solid.chamfr` in the guide with
        file:line and the token; fixes the typo.                                 [ok; error code added by T12]
T+4:00  Succeeded. Did not need to open the Rust tree.
```

#### DX decision ledger additions

| ID and owner | Contract and evidence | Current | Proposed | Status | Exact approval and scope |
|---|---|---|---|---|---|
| DX-1 README (DX) | repo has no README (observed) | none | `README.md` with three links and the three commands | approved | autoplan P2 (one file, in radius) |
| DX-2 prerequisites + `--help` + error codes (DX) | 0F stages 2, 3, 5 | scripts print shell errors | prerequisite check with install hints; `--help` per script; stable `E_*` codes with §13 anchors | approved | autoplan P1 (agent-ready error contract) |
| DX-3 ledger row example + move-the-pin runbook (DX) | 0F stages 4, 6 | §13 describes the protocol in prose | a complete example row, the status enum, and a step-by-step pin move | approved | autoplan P1 (docs inside accepted D2) |
| DX-4 ledger `--set` flag (DX) | 0F stage 4 | hand edit | `solidcraft-sync.sh --set <id> status=...` | declined (out of scope in POLISH) | listed as opportunity; TODOS not needed |

#### Step 0.5 DX dual voices

**Claude DX voice (native, in-host), input `dx aa7d6946…`, completed.** Scores before fixes:
Getting started 6, API/CLI 6, Errors 3 (CAP6-capped), Docs 7, Escape hatches 5. No CAP4. 25
findings; dispositions (all auto-decided under DX POLISH; none changes accepted scope):

| # | Sev | Finding (short) | Disposition |
|---|---|---|---|
| 1 | High CAP6:D10 unknown id:fix | message must carry file:line, the id, nearest id, and the three fixes (typo / allowlist / re-pin) with `E_UNKNOWN_ID` | accepted → D10 row + §13 (T12) |
| 2 | High CAP6:D10 stale table:fix | print the diff and the exact re-render command; same for links and `featureKinds` set differences | accepted (T12) |
| 3 | High CAP6:D8 build/parse:context, recovery | toolchain mismatch (required vs installed rustc, `rustup toolchain install`), enum moved (file + pattern, ask a human), CLI shape changed (first unexpected key); `--features-file` flag | accepted (T2) |
| 4 | High CAP6:worktree:recovery | trap removes the worktree; deterministic `$TMPDIR` path; collision error names `git -C <repo> worktree remove --force <path>`; both scripts safe to re-run | accepted (T2, T6); Phase 1 Section 4 already had the prune, now the message too |
| 5 | High CAP6:D12 API:recovery, trace | 401 no retry; 404 model constant; 429/529 retry ×3 with backoff; network; print `request-id` on every non-2xx | accepted (T9) |
| 6 | High D12 redaction | never echo the key; no request headers at any verbosity; no account ids in the recorded number | accepted (T9) |
| 7 | High D12 runner | name the runner and exact non-interactive command (`bun scripts/count-tool-tokens.ts`; fallback `npx -y tsx`) | accepted (T9, §9) |
| 8 | High CAP6:D3 typed errors:fields | `ErrorBase { code, what, fix?, recovery, sideEffects, context, traceId? }`; per-type fields as listed | accepted (T4) |
| 9 | High `Conflict` overloaded | separate `UnresolvedReference` with the reference tried and candidate roles | accepted (T4) |
| 10 | High transport reconcile recipe | after a transport error on `batch`: `get_state`, compare `revision` to the pre-batch value, replay only if unchanged | accepted (§6.12, skills) |
| 11 | Med `<prefix>.*` fails D10 | prefix pattern rule: "at least one id has this prefix" | accepted (T7) |
| 12 | Med D5 empty output ambiguous | stderr summary always (`checked N units at a..b: X changed, Y skipped`); stdout for markdown; non-zero when zero units checked; §9 criterion updated | accepted (T6, §9) |
| 13 | Med flag naming | `--rev` in both D5 and D8 (D5: `--since-rev`? no: keep `--since`/`--head` as revs but document; decision: D8 `--rev` default = ledger pin; D5 keeps `--since`/`--head`, both documented as revisions); `--render` means "render this script's outputs" in both | accepted: D8 default rev = pin; names kept, documented (T2, T6) |
| 14 | Med `not started` has a space | `not_started` | accepted (D4) |
| 15 | Med `expected_revision` optionality | optional on single ops (documented consequence: no conflict check), required in `batch` | accepted (§6.4, D3) |
| 16 | Med tool name → id not invertible | tool names looked up in the catalogue, never parsed; `toolName` field per entry | accepted (§6.4, D3) |
| 17 | Med `--help`, prerequisites, usage errors | shared usage block; `--help` exits 0; unknown flag exits 2 with usage on stderr; preflight names the missing tool and install command | accepted (already DX-2; T12) |
| 18 | Med ledger JSON has no schema | `docs/solidcraft-port-ledger.schema.json`; D10 validates; §13 shows a sample row and scope block | accepted (T5, T7) |
| 19 | Med count assertions belong to step 1b | `--expect-commands N --expect-features N` flags, used in 1b and by test.sh, not by D5 | accepted (T2) |
| 20 | Med D5 at head == pin should not rebuild | short-circuit to committed JSON | accepted (T6) |
| 21 | Med D12 `{}` fallback silent | print and record `N of M params fell back` next to the floor | accepted (T9) |
| 22 | Med tool-subset configuration surface | name the mechanism in D3 prose: a named profile in a JSON file (`mcp-profiles.json`: profile → tool ids), selected per client | accepted as docs text only (T4); no server built |
| 23 | Med escape hatches are script edits | `--model` (D12), `--features-file` (D8), `watch` list in the ledger JSON (D5) | accepted (T2, T6, T9) |
| 24 | Med allowlist format | one `<id> # <reason>` per line; NuoCAD-only canonical ids also allowed there | accepted (T7) |
| 25 | Med docs entry point | `README.md` (DX-1) carries the three-line index: guide §0 → `docs/cad-api.md` → ledger | accepted (T11) |

Kept as-is by this voice: channels on every surface, the two invariants (document unchanged;
batch names the failing step), the no-build `--render` paths, the three examples, generated
tables, `upstreamId`, degrees everywhere.

**Codex DX voice (outside, provider codex, model gpt-6-astra), completed, `OUTSIDE_STATUS: completed provider=codex host=claude`, `FINDINGS: P1`.** Seven findings:

| # | Sev | Finding | Disposition |
|---|---|---|---|
| C1 | High | Five-minute path not reproducible: unpinned `npx -y -p typescript`, no compiler bootstrap, "no network" promise | accepted: TypeScript pinned to 7.0.2; tool versions in README (D13); install time reported separately from the clock |
| C2 | High CAP6:spec/cad-api.ts:mutation-failure-recovery | "document unchanged" vs "feature failures stay on the timeline" conflict; revision behaviour and next safe action undefined per outcome | accepted: §6.7 rewritten into four outcomes (rejected / committed failure / rolled-back batch / unknown transport) with revision behaviour and next action; error types carry them |
| C3 | High | Magical moment can pass while examples are unusable (three isolated calls, placeholder imports) | accepted: one complete annotated sequence across three surfaces; TypeScript form is `spec/examples/plate.ts`, type-checked; JSON syntax-checked; labelled future-runtime |
| C4 | High | Pin upgrades can hide parameter changes to existing commands; `upstreamId` does not say what the NuoCAD method should do | accepted: D5 reports params-doc before/after for unchanged ids; pin-move runbook records a compatibility decision per affected method; pin, catalogue, ledger, examples committed together |
| C5 | Medium, titled CAP4:scripts/solidcraft-sync.sh:diagnostic-channel | diagnostics and the paste-ready report share stdout | accepted: stdout = artefact, stderr = summary + diagnostics, exit codes documented. Classification note: the contract's CAP4 conditions are secret leak, failure-as-success, unsafe fix, terminal block; a mixed stream is a channel item, so this is recorded as a High channel finding, not a CAP4 (same fix either way; both voices raised it: Claude #12) |
| C6 | Medium | D10 rewrites the checkout while checking | accepted: D10 renders into a temp dir and diffs; `--render` commands are the only writers; verified with `git status --porcelain` |
| C7 | Medium | Two-minute navigation depends on unchecked anchors; §0 lacks direct links | accepted: fragments checked by D10 in D1–D6 and README; §0 links to examples, sample row, error reference, runbook |

Recommendation (verbatim): "Revise before implementation because onboarding is not reproducible and the current checks can approve examples, recovery rules, and upgrade guidance that remain ambiguous to agents."

```
DX DUAL VOICES — CONSENSUS TABLE:
  Dimension                            Claude                       Codex                      Consensus
  1. Getting started < 5 min?           no as drafted (6/10)         no (unpinned compiler)     CONFIRMED gap → README, pinned tsc, prereq check
  2. API/CLI naming guessable?          mostly (6/10; flags, status) mostly (channel, flags)    CONFIRMED gap → flag defaults, not_started, stdout/stderr contract
  3. Error messages actionable?         no (3/10, CAP6 ×6)           no (CAP6 recovery; channel) CONFIRMED gap → ErrorBase, E_* codes, four outcomes, reconcile recipe
  4. Docs findable & complete?          7/10 (schema, sample row)    no (anchors, example completeness) CONFIRMED gap → schema, sample row, fragments, complete example
  5. Upgrade path safe?                 partly (#4 worktree, #20)    no (param changes hidden)  CONFIRMED gap → params diff, compatibility decision, runbook
  6. Dev environment friction-free?     partly (runner, prereqs)     no (bootstrap)             CONFIRMED gap → runner named, versions pinned, prereq check
CONFIRMED = native + outside agree; both completed this phase. No disagreements → no DX taste items; no scope changes proposed by both → no new User Challenges.
```

<!-- autoplan-baseline-edits:dx {"sourceSha256":"761dc12df10b969246c35c35ba1457a20f760e03146dbc9f2f93a1aa5837ea1a","replacements":[{"oldText":"| D3 | `spec/cad-api.ts` + `docs/cad-api.md` | The TypeScript interface (types only, strict, compiles with `tsc --noEmit`) and its prose: namespaces, methods, parameter and result types, the solver and kernel seams, the method → MCP tool mapping table, three side-by-side examples (solidcraft `batch` JSON ↔ TypeScript call ↔ MCP tool call) for `sketch.rectangle.two_point`, `solid.extrude` and `solid.fillet`, and the **token budget floor** measured by D12, recorded with date and model id next to the exposure decision |","newText":"| D3 | `spec/cad-api.ts`, `spec/examples/plate.ts` + `docs/cad-api.md` | The TypeScript interface (types only, strict, compiles with `tsc --noEmit`) and its prose: namespaces, methods, parameter and result types, the solver and kernel seams, the method → MCP tool mapping table with a `toolName` per catalogue entry (tool names are looked up in the catalogue, never parsed back into ids). Errors extend one `ErrorBase { code, what, fix?, recovery, sideEffects, context, traceId? }`: `UnknownCommand` (nearest id, pointer to `list_commands`), `Disabled` (the false precondition and the command that satisfies it), `BadParams` (JSON pointer, expected type, schema fragment), `Conflict` (`expectedRevision`, `currentRevision`, recovery \"re-read with `get_state`, retry once\"), `UnresolvedReference` (the reference tried and the candidate roles on that step), `KernelFailed` (operation, input summary, `sideEffects: none`, trace id), `Internal` (correlation id, `sideEffects: unknown`, reconcile via `get_history`); every code has an anchor in `docs/cad-api.md`. `expected_revision` is optional on single ops (documented consequence: no conflict check) and required in `batch`. One complete annotated example sequence across all three surfaces (create sketch → rectangle → finish → extrude → fillet → measure, with returned references and `revision`/`head` propagation), labelled future-runtime: the TypeScript form is `spec/examples/plate.ts`, type-checked against the spec; the `batch` JSON and MCP forms are syntax-checked. The client tool-subset mechanism is named in prose (`mcp-profiles.json`: profile → tool ids, selected per client; the server is not built here). The **token budget floor** measured by D12 is recorded with date, model id and fallback count next to the exposure decision |"},{"oldText":"7. **Behavioural invariants to port as rules**: never open dialogs; a failed command leaves the\n   document unchanged; hostile parameters return errors, never throw; `batch` is\n   all-or-nothing and names the failing step; feature failures stay on the timeline with an\n   error and later features keep evaluating; reply compaction; `measure` after every stage.","newText":"7. **Behavioural invariants to port as rules**: never open dialogs; hostile parameters return\n   errors, never throw; reply compaction; `measure` after every stage. Four failure outcomes\n   are distinct and each names the next safe action: (a) a **rejected command** (validation or\n   kernel refusal before commit) changes nothing and `revision` is unchanged: fix the arguments\n   and retry; (b) a **committed evaluation failure** (a feature that fails during replay) is an\n   appended op whose result carries `error`; `revision` advances, later features keep\n   evaluating, and the fix is an `amend` or `retract` of that step; (c) a **rolled-back `batch`**\n   names the failing step by index and command, restores the pre-batch state and leaves\n   `revision` unchanged: fix that step and resend the batch; (d) an **unknown transport outcome**\n   (no reply to a mutation) is reconciled before any retry: `get_state`, compare `revision`\n   with the pre-call value, replay only if unchanged. The result and error types in D3 carry\n   these distinctions; no extra tracing infrastructure is added."},{"oldText":"one is outstanding, never re-sending a `batch` after a transport error, a 16 MiB line\n    limit, requests handled between UI frames so a person and an agent never race), what NuoCAD adds","newText":"one is outstanding, never re-sending a `batch` after a transport error (NuoCAD's recipe\n    instead: `get_state`, compare `revision` to the pre-batch value, replay only if unchanged;\n    written into the skills too), a 16 MiB line\n    limit, requests handled between UI frames so a person and an agent never race), what NuoCAD adds"},{"oldText":"prints markdown ready to paste into a triage note, and with `--render` rewrites D4's markdown from its JSON |","newText":"and for ids present on both sides reports before/after `params` doc changes (a changed parameter is a compatibility event, not a file touch). Output contract: stdout carries only the paste-ready markdown; stderr always carries one summary line (`checked N units at <pin>..<head>: X changed, Y params-changed, Z skipped`) plus any diagnostics; exit 0 ok, 1 changes or check failures, 2 usage, 3 environment; zero units checked is exit 1. When `--head` resolves to the pin it uses the committed JSON and builds nothing. The watched areas come from a `watch` list in the ledger JSON. With `--render` it rewrites D4's markdown from its JSON (the only mode that writes) |"},{"oldText":"| D8 | `scripts/solidcraft-extract.sh --repo <path> --rev <sha>` (extract) or `--render` (re-render the markdown from the committed JSON, no checkout or build) →","newText":"| D8 | `scripts/solidcraft-extract.sh --repo <path> [--rev <sha>, default: the ledger pin] [--features-file <path>, default `crates/doc/src/document.rs`] [--expect-commands N --expect-features N]` (extract) or `--render` (re-render the markdown from the committed JSON, no checkout or build) →"},{"oldText":"It also renders the two markdown tables that D2 links; `--render` alone redoes only that step from `docs/generated/*.json`.","newText":"It also renders the two markdown tables that D2 links; `--render` alone redoes only that step from `docs/generated/*.json`. Failures are named with a stable code, the values involved and the fix on the last line: `E_TOOLCHAIN` (required vs installed `rustc`; fix `rustup toolchain install <ver>`), `E_ENUM_NOT_FOUND` (file and pattern searched; fix: pass `--features-file`, or ask a human if the enum moved), `E_CLI_SHAPE` (the first unexpected key), `E_COUNT_MISMATCH` (expected vs actual, only when `--expect-*` is given), `E_WORKTREE_EXISTS` (fix: `git -C <repo> worktree remove --force <path>`). A trap removes the worktree on every exit; the script is safe to re-run."},{"oldText":"applies the allowlist `scripts/port-docs-allowlist.txt` for upstream control-channel names such as `control.pending`, and fails on an id absent from the committed D8 JSON; checks relative links in D1–D6; runs `solidcraft-extract.sh --render` and `solidcraft-sync.sh --render` against the committed JSON and fails when the rendered files differ; checks the §6.9 companion-table keys against the ledger's `featureKinds`. It never rebuilds solidcraft; JSON regeneration belongs to D5 |","newText":"treats a match followed by `.*` as a prefix pattern (passes when at least one catalogue id has that prefix), applies the allowlist `scripts/port-docs-allowlist.txt` (one `<id> # <reason>` per line; upstream control-channel names and NuoCAD-only canonical ids), and fails on an id absent from the committed D8 JSON with `<file>:<line>: unknown command id \"<id>\" (nearest: \"<id2>\") [E_UNKNOWN_ID]` followed by the three fixes (typo → use the nearest id; upstream-only → add to the allowlist; new upstream id → run `scripts/solidcraft-sync.sh`); checks relative links **and their fragments** in D1–D6 and `README.md` (`<file>:<line>: link target <path>#<anchor> does not exist [E_BROKEN_LINK]`); renders the generated tables and the ledger markdown into a temporary directory and diffs them against the checkout, printing the diff and the exact re-render command (`E_STALE_RENDER`); never writes into the checkout; validates the ledger JSON against `docs/solidcraft-port-ledger.schema.json` (`E_LEDGER_SCHEMA`, row named); checks the §6.9 companion-table keys against the ledger's `featureKinds` and prints both set differences (`E_FEATUREKINDS`). Exit codes as D5; every code is anchored in D2 §13. It never rebuilds solidcraft; JSON regeneration belongs to D5 |"},{"oldText":"| D12 | `scripts/count-tool-tokens.ts` | Derives draft JSON Schemas for the in-scope commands from D8's `params` docs (string, number, array and object shapes; everything else `{}` with the doc as description), builds the MCP tools array, sends it to Anthropic's `messages.count_tokens` for `claude-opus-5-5` (the model id is a constant at the top of the script; needs `ANTHROPIC_API_KEY`), and prints the count. The draft schemas understate the final ones, so the number is recorded in `docs/cad-api.md` as a floor with the date and model id |","newText":"| D13 | `README.md` | Three lines: what this repo is, start with D2 §0 → `docs/cad-api.md` → the ledger, and the three commands; the supported tool versions (bash, git, jq, bun ≥ 1.x or node ≥ 22, python3 ≥ 3.11, TypeScript 7.0.2 pinned via `npx -y -p typescript@7.0.2`; cargo only for `--integration`) |\n| D12 | `scripts/count-tool-tokens.ts` (run as `bun scripts/count-tool-tokens.ts [--dry-run] [--model <id>]`; fallback `npx -y tsx scripts/count-tool-tokens.ts`) | Derives draft JSON Schemas for the scope block's commands from D8's `params` docs (string, number, array and object shapes; everything else `{}` with the doc as description, counted), builds the MCP tools array, and sends it to Anthropic's `messages.count_tokens` for `claude-opus-5-5` (default of `--model`; needs `ANTHROPIC_API_KEY`). `--dry-run` prints the tools array, the fallback count and exits 0 without a key. Errors, each with a code and the fix on the last line, never echoing the key or any request header at any verbosity: `E_NO_API_KEY` (set the variable; no retry), 401 `E_AUTH` (re-export the key; no retry), 404 `E_MODEL` (pass `--model`), 429/529 `E_RATE_LIMIT` (SDK retries ×3 with backoff, then exit 3), network `E_NETWORK`; every non-2xx prints the response `request-id`. The count is recorded in `docs/cad-api.md` as a floor with the date, model id and `N of M params fell back` |"},{"oldText":"a `status` enum per row (`not started | ported | reconciled | dropped`);","newText":"a `status` enum per row (`not_started | ported | reconciled | dropped`); a `watch` list of upstream areas D5 reports on; validated by `docs/solidcraft-port-ledger.schema.json`;"},{"oldText":"`status: not started`; write the exact counts back into the §4 table.","newText":"`status: not_started`; write the exact counts back into the §4 table."},{"oldText":"13. **Upstream tracking protocol**: the ledger format, the pin, the sync script, the weekly\n    triage checklist (new command? changed params? changed `FeatureKind` field? new oracle\n    case? renamed id? format bump that changes semantics?), and the rule that a ported unit's\n    ledger row is updated in the same commit as the code.","newText":"13. **Upstream tracking protocol**: the ledger format with one complete sample row and the\n    `scope` block, the pin, the sync script and its output contract, the weekly triage\n    checklist (new command? changed params? changed `FeatureKind` field? new oracle case?\n    renamed id? format bump that changes semantics?), the rule that a ported unit's ledger row\n    is updated in the same commit as the code, a **move-the-pin runbook** (D8 at the new rev →\n    D5 diff → for each changed parameter on a ported id a recorded compatibility decision:\n    preserve behaviour, adapt internally, or document a breaking draft-contract change → ledger\n    → D10; pin, catalogue, ledger and affected examples committed together), and the **error\n    code reference** (`E_*` codes of D5, D8, D10, D12 with what, fix and recovery), which the\n    scripts link to by anchor."},{"oldText":"0. **First ten minutes** for a new contributor, and a one-page cheat sheet:","newText":"0. **First ten minutes** for a new contributor (the three commands, the tool versions they need, and direct links to the examples, the sample ledger row, the error reference and the pin-move runbook), and a one-page cheat sheet:"},{"oldText":"- `tsc --noEmit --strict` passes on `spec/cad-api.ts`.","newText":"- `npx -y -p typescript@7.0.2 tsc --noEmit --strict spec/cad-api.ts spec/examples/plate.ts` passes (first run may fetch the pinned compiler once; the install time is reported separately from the contributor clock).\n- `scripts/test.sh` (unit set) needs no cargo and no network beyond that one-time fetch; it checks prerequisites first and names the missing tool with its install command; every script answers `--help` with exit 0 and an unknown flag with exit 2 and the usage on stderr."},{"oldText":"3. **Write D3**: `spec/cad-api.ts` with the namespaces, the three seams, result and error\n   types, and `docs/cad-api.md` with the method → MCP tool table. Verify with\n   `npx -y -p typescript tsc --noEmit --strict spec/cad-api.ts`.","newText":"3. **Write D3**: `spec/cad-api.ts` with the namespaces, the three seams, `ErrorBase` and the\n   seven error types, `spec/examples/plate.ts`, and `docs/cad-api.md` with the method → MCP\n   tool table and the complete example sequence. Verify with\n   `npx -y -p typescript@7.0.2 tsc --noEmit --strict spec/cad-api.ts spec/examples/plate.ts`."},{"oldText":"2. **Write D7** (`NOTICE`, `ATTRIBUTION.md`) and the legal section of D2.","newText":"2. **Write D7** (`NOTICE`, `ATTRIBUTION.md`), **D13** (`README.md`) and the legal section of D2."},{"oldText":"- `scripts/solidcraft-sync.sh --repo ~/Projects/solidcraft --head f9342aa8` prints no changes;","newText":"- `scripts/solidcraft-sync.sh --repo ~/Projects/solidcraft --head f9342aa8` prints nothing on stdout and `… 0 changed, 0 params-changed …` on stderr with exit 0;"},{"oldText":"- D10 (`scripts/check-port-docs.sh`) extracts ids by the grammar from D2–D4, checks them against\n  the committed D8 JSON and exits non-zero on an unknown id or a stale rendered table.","newText":"- D10 (`scripts/check-port-docs.sh`) extracts ids by the grammar from D2–D4, checks them against\n  the committed D8 JSON and exits non-zero on an unknown id, a broken link or fragment, a\n  schema-invalid ledger or a stale rendered table, and leaves every repository file unchanged\n  when it fails (verified by `git status --porcelain` before and after)."}]} -->

<!-- autoplan-accepted:dx -->
- D13 `README.md` with the three-line index, the three commands and the supported tool versions; TypeScript pinned to 7.0.2 via `npx -y -p typescript@7.0.2`.
- Every script (D5, D8, D10, D12) checks prerequisites first and names a missing tool with its install command; `--help` exits 0; an unknown flag exits 2 with the usage on stderr; exit codes 0 ok, 1 check failed or changes, 2 usage, 3 environment; stdout carries only the requested artefact, stderr the summary and diagnostics.
- Stable error codes with a fix on the last line and an anchor in D2 §13: D8 `E_TOOLCHAIN`, `E_ENUM_NOT_FOUND`, `E_CLI_SHAPE`, `E_COUNT_MISMATCH`, `E_WORKTREE_EXISTS`; D10 `E_UNKNOWN_ID` (nearest id, three fixes), `E_BROKEN_LINK` (fragments checked), `E_STALE_RENDER` (diff + re-render command), `E_LEDGER_SCHEMA`, `E_FEATUREKINDS` (both set differences); D12 `E_NO_API_KEY`, `E_AUTH`, `E_MODEL`, `E_RATE_LIMIT`, `E_NETWORK` with `request-id`; D5 `E_PIN_MISSING`, `E_PREREQ`.
- D8: `--rev` defaults to the ledger pin, `--features-file`, `--expect-commands/--expect-features` (used in step 1b and `scripts/test.sh`, not by D5); worktree trap and collision message; safe to re-run; builds in place when the checkout is clean and already at `--rev` (the shared `CARGO_TARGET_DIR` then serves both paths).
- D5: stderr summary line always; zero units checked is exit 1; head == pin short-circuits to committed JSON; `watch` list from the ledger; params-doc before/after for unchanged ids; `--render` is the only writing mode.
- D10: renders into a temporary directory and diffs (never writes into the checkout); `<prefix>.*` rule; allowlist format `<id> # <reason>` including NuoCAD-only ids; fragment links checked in D1–D6 and README; ledger validated against `docs/solidcraft-port-ledger.schema.json`.
- D12: runner named (`bun`, fallback `npx -y tsx`); `--dry-run`; `--model`; redaction (never the key, never request headers); fallback count printed and recorded.
- D4: `not_started`; `watch` list; schema file.
- D3: `ErrorBase` and seven error types with the listed fields; `toolName` per entry, names never parsed; `expected_revision` optional on single ops and required in `batch`; one complete annotated example sequence across the three surfaces, the TypeScript form type-checked (`spec/examples/plate.ts`), labelled future-runtime; tool-subset mechanism named (`mcp-profiles.json`).
- D2 §6.7 distinguishes rejected command, committed evaluation failure, rolled-back batch and unknown transport outcome, each with the next safe action; §6.12 carries the reconcile recipe; §13 carries the sample row, scope block, move-the-pin runbook with a compatibility decision per changed parameter, and the error code reference; §0 links directly to examples, sample row, error reference and runbook.
<!-- /autoplan-accepted:dx -->

#### DX passes 1–8 (DX POLISH; scores before → after the accepted fixes)

**Pass 1 Getting started: 5 → 8.** Before: no README, prerequisites unstated, unpinned compiler,
first failure a raw `jq: command not found`; contributor clock ≈ 8 min [estimated]. After:
`README.md` (D13) with the three commands and versions; `scripts/test.sh` checks prerequisites
and names the install command; TypeScript pinned; unit set needs no cargo; §0 links straight to
the examples, sample row, error reference and runbook. Ideal sequence: (1) `git clone … && cd`;
(2) `scripts/test.sh` (green in seconds; first run fetches the pinned compiler once); (3) open
`docs/solidcraft-port-ledger.md`, pick a row, read its §9 line. Three steps, under 5 minutes
[estimated]. Stripe test: yes, one terminal session, docs only to pick a row. Magical moment
delivered via the complete example sequence in `docs/cad-api.md` and the green check.

**Pass 2 API/CLI/SDK design: 6 → 8.** Before: `--rev` vs `--head` without defaults, `not
started` with a space, one `Conflict` for two recoveries, `expected_revision` optionality
unstated, tool name → id ambiguity. After: D8 `--rev` defaults to the pin; `not_started`;
`UnresolvedReference` split from `Conflict`; `expected_revision` optional on single ops and
required in `batch`; `toolName` looked up, never parsed; the id grammar is kept with 13
namespaces and no alias rule; typed `ErrorBase`. Residual: two scripts with different
revision flag names (`--rev` vs `--since`/`--head`), documented rather than unified, because
D5 needs two revisions. Agent ergonomics: non-interactive by default, `--json` not offered (the
scripts' artefacts are markdown and JSON files; recorded, not scored).

**Pass 3 Errors (agent-ready-v1): 3 → 7.** Before: channels right, almost every other item
unspecified for every introduced path (CAP6 ×6 from the native voice; no CAP4). After: every
introduced path has what, fix on the last line, recovery class, stable `E_*` code with a §13
anchor, context (versions, paths, env var names) and, for the remote D12 calls, the
`request-id`; redaction stated for D12; the four failure outcomes in §6.7; `ErrorBase` in D3.

```
ERROR PATH MATRIX (agent-ready-v1, after fixes)
Path                                  | Class       | what | fix  | recovery | code | context | trace | redaction | channel | Cap
D10 unknown id (CLI)                  | usage       | pass | pass | N/A      | pass | pass    | N/A   | pass      | pass    | none
D8 cargo build fails (CLI)            | environment | pass | pass | pass     | pass | pass    | N/A*  | pass      | pass    | none  (*cargo output is the trace)
D12 429/529 (CLI, remote)             | dependency  | pass | pass | pass     | pass | pass    | pass  | pass      | pass    | none
D3 Internal (SDK/MCP, unexpected)     | unexpected  | pass | N/A  | pass     | pass | pass    | pass  | pass      | pass    | none
```
Residual to 10: the messages are specified, not yet observed (no script exists); the score
reflects the specification. Permission model: scripts read a local checkout and write only
under `docs/generated/` and the ledger markdown via explicit `--render`; D8 builds upstream
code (Section 3 residual). Verbose mode: `--verbose` on D8/D5 prints the cargo/git commands.

**Pass 4 Documentation: 7 → 9.** Before: good architecture (generated tables, three examples,
link check) but no ledger schema, no sample row, anchors unchecked, examples isolated. After:
schema file, sample row and scope block in §13, fragment links checked, one complete annotated
example across three surfaces, type-checked. Findable in under 2 minutes: README → §0 → the
four direct links. Residual: no search beyond the browser's find; acceptable for a docs repo.

**Pass 5 Upgrade path: 5 → 8.** Before: moving the pin undocumented; parameter changes on
existing ids invisible; worktree leftovers. After: move-the-pin runbook with a compatibility
decision per changed parameter; D5 reports params-doc before/after; pin + catalogue + ledger +
examples committed together; worktree trap and collision message. Residual: no codemod (nothing
to transform yet); deprecations will live in `docs/cad-api.md` once the API exists.

**Pass 6 Dev environment: 6 → 8.** Before: runner for D12 unnamed, prerequisites implicit, CI
absent. After: `bun` named with `npx -y tsx` fallback; versions in README; `scripts/test.sh`
unit set runs in CI (T8) without cargo; `--dry-run` for D12; `--help` everywhere; cross-platform:
bash + jq + git + bun on macOS/Linux; Windows unverified (recorded as unknown, not a gap).

**Pass 7 Community: 6 → 6.** MIT licence, NOTICE and ATTRIBUTION planned, CONTRIBUTING absent
(the repo has one contributor); examples are real (oracle recipes); no community channel.
Nothing in POLISH scope changes this; recorded honestly.

**Pass 8 DX measurement: 4 → 6.** TTHW is estimated, not instrumented. Accepted (in scope, no
telemetry): `scripts/test.sh` prints its wall time and the first-run compiler fetch time
separately, so the contributor clock can be read off one run; the exposure eval in TODOS
measures the agent clock later. No analytics, no NPS; a boomerang `/devex-review` can time the
three commands against the 2–5 minute target. Residual: the agent clock is unmeasurable
until a runtime exists.

#### DX Review Scorecard

```
+====================================================================+
|              DX PLAN REVIEW — SCORECARD                             |
+====================================================================+
| Dimension            | Score  | Prior  | Trend  |
|----------------------|--------|--------|--------|
| Getting Started      |  8/10  |  5/10  | +3 ↑   |
| API/CLI/SDK          |  8/10  |  6/10  | +2 ↑   |
| Error Messages       |  7/10  |  3/10  | +4 ↑   |
| Documentation        |  9/10  |  7/10  | +2 ↑   |
| Upgrade Path         |  8/10  |  5/10  | +3 ↑   |
| Dev Environment      |  8/10  |  6/10  | +2 ↑   |
| Community            |  6/10  |  6/10  |  0 →   |
| DX Measurement       |  6/10  |  4/10  | +2 ↑   |
+--------------------------------------------------------------------+
| TTHW                 | ≈4 min est. | ≈8 min est. | ↑ (contributor clock)   |
| Competitive Rank     | Competitive (2–5 min), estimated; agent clock unmeasured |
| Magical Moment       | designed via the complete example sequence + green scripts/test.sh |
| Product Type         | Library/SDK + Claude Code Skill + CLI scripts + Docs |
| Mode                 | POLISH                                       |
| Overall DX           |  7.5/10 |  5.3/10 | +2.2 ↑  |
+====================================================================+
| DX PRINCIPLE COVERAGE                                               |
| Zero Friction      | covered (README, prereq check, pinned compiler)|
| Learn by Doing     | covered (complete example, test.sh)            |
| Fight Uncertainty  | covered (E_* codes, four outcomes, reconcile)  |
| Opinionated + Escape Hatches | covered (defaults + --rev/--model/--features-file/watch) |
| Code in Context    | covered (example sequence with references and revisions) |
| Magical Moments    | covered (side-by-side + green check)           |
| Agents Are Users   | covered (non-interactive, isError, typed errors)|
+====================================================================+
```
"Prior" is this review's pre-fix pass score (no earlier DX review exists). Community 6/10 is
below 8 and is not DX debt the plan can fix: it is a one-person repository today. TTHW target
is not blocking (< 10 min).

#### DX Implementation Checklist

```
DX IMPLEMENTATION CHECKLIST
============================
[ ] Time to hello world < 5 min on the contributor clock (README → scripts/test.sh → ledger row)
[ ] Installation is one command (none beyond clone; prerequisites checked and named)
[ ] First run produces meaningful output (test.sh green with timings)
[ ] Magical moment delivered via the complete example sequence + green check
[ ] Every error message meets the agent-ready error contract (E_* codes, fix on the last line, recovery, context)
[ ] API/CLI naming is guessable without docs (id grammar kept; flags documented; not_started)
[ ] Every parameter has a sensible default (--rev = pin; --model = claude-opus-5-5; --head = checkout HEAD)
[ ] Docs have copy-paste examples that actually work (spec/examples/plate.ts type-checks)
[ ] Examples show real use cases (plate with fillet, measured)
[ ] Upgrade path documented with migration guide (move-the-pin runbook)
[ ] Breaking changes have deprecation warnings + codemods (n/a until the API exists; compatibility decision recorded per change)
[ ] TypeScript types included (spec/cad-api.ts)
[ ] Works in CI/CD without special configuration (scripts/test.sh unit set; no cargo)
[ ] Free tier available, no credit card required (MIT, local)
[ ] Changelog exists and is maintained (not yet; starts with the first release)
[ ] Search works in documentation (browser find; no site)
[ ] Community channel exists and is monitored (not yet)
```

#### DX "NOT in scope"

A `--set` flag on D5 for ledger rows (hand edit + schema validation suffices in POLISH); a hosted
playground or `try` command (DX EXPANSION); `--json` output for the scripts (their artefacts are
files); telemetry for TTHW (test.sh prints its own timings instead); a CONTRIBUTING.md and a
community channel (one contributor today).

#### DX "What already exists"

solidcraft's `docs/mcp.md` tool table and typical session (the model for `docs/cad-api.md`),
its skills' traps list (the model for the error reference), its `--help`-style params docs
(the source of D8's `params`), design.md's MCP contract (the source of `Conflict` semantics).

## Implementation Tasks (DX)
Synthesized from this review's findings. Each task derives from a specific finding above.

- [ ] **T11 (P1, human: ~1h / CC: ~10min)** — docs — `README.md` (D13): three-line index, three commands, tool versions
  - Surfaced by: 0F stage 1, native #25, Codex C1
  - Files: `README.md`
  - Verify: D10 link check passes on it; the three commands run as written
- [ ] **T12 (P1, human: ~1d / CC: ~30min)** — scripts — Error contract across D5, D8, D10, D12: prerequisite check with install hints, `--help`, exit codes, stdout/stderr contract, `E_*` codes with §13 anchors, worktree trap and collision message
  - Surfaced by: Pass 3 (CAP6 ×6), native #1–7, #12, #17, Codex C2, C5
  - Files: `scripts/*.sh`, `scripts/count-tool-tokens.ts`, `docs/solidcraft-porting-guide.md` §13
  - Verify: `scripts/test.sh` fixture runs: missing tool → named with install command; unknown flag → exit 2 + usage on stderr; bogus id → `E_UNKNOWN_ID` with nearest id; D5 at pin → empty stdout, summary on stderr
- [ ] **T13 (P1, human: ~3h / CC: ~15min)** — docs — §13 sample ledger row + scope block, move-the-pin runbook with compatibility decision, error reference; `docs/solidcraft-port-ledger.schema.json`
  - Surfaced by: 0F stages 4 and 6, native #18, Codex C4
  - Files: `docs/solidcraft-porting-guide.md`, `docs/solidcraft-port-ledger.schema.json`
  - Verify: D10 validates the ledger against the schema; a row with `staus` fails with `E_LEDGER_SCHEMA`
- [ ] **T14 (P1, human: ~4h / CC: ~20min)** — spec — `ErrorBase` + seven error types, `toolName`, `expected_revision` optionality, `spec/examples/plate.ts` complete sequence, `mcp-profiles.json` named in prose
  - Surfaced by: native #8, #9, #15, #16, #22, Codex C2, C3
  - Files: `spec/cad-api.ts`, `spec/examples/plate.ts`, `docs/cad-api.md`
  - Verify: `npx -y -p typescript@7.0.2 tsc --noEmit --strict spec/cad-api.ts spec/examples/plate.ts` exits 0
- [ ] **T15 (P2, human: ~3h / CC: ~15min)** — scripts — D5 params-doc diff for unchanged ids, `watch` list from the ledger, short-circuit at head == pin, `--render` as the only writer
  - Surfaced by: native #12, #20, #23, Codex C4
  - Files: `scripts/solidcraft-sync.sh`, `docs/solidcraft-port-ledger.json`
  - Verify: a fixture with one changed params doc appears under "params-changed"; `--head <pin>` runs with no cargo
- [ ] **T16 (P2, human: ~2h / CC: ~10min)** — scripts — D10 renders into a temp dir, checks fragments, applies the `.*` prefix rule and the allowlist format
  - Surfaced by: native #11, #24, Codex C6, C7
  - Files: `scripts/check-port-docs.sh`, `scripts/port-docs-allowlist.txt`
  - Verify: `git status --porcelain` identical before and after a failing D10 run; `sketch.constraint.*` passes; `guide.md#missing` fails with `E_BROKEN_LINK`
- [ ] **T17 (P2, human: ~1h / CC: ~5min)** — scripts — D12 `--dry-run`, `--model`, error table with `request-id`, fallback count, redaction; `scripts/test.sh` prints wall time and compiler-fetch time separately
  - Surfaced by: native #5–7, #21, Pass 8
  - Files: `scripts/count-tool-tokens.ts`, `scripts/test.sh`
  - Verify: `--dry-run` without a key exits 0 and prints the fallback count; with a bad key exits 1 with `E_AUTH` and no key text in the output

_No new tasks from Pass 7 (community)._

### Eng phase (Phase 3), 2026-10-18

Mode: FULL_REVIEW (scope accepted as-is; autoplan: never reduce, P2). Report file: this plan.
Test framework: none in the repo (no `package.json` until D14, no test files, no `CLAUDE.md`);
the plan proposes `scripts/test.sh` (bash) plus `tsc` through D14, and vitest only at SCAFFOLD.

#### Scope Challenge

**A. Assess the target.**

| Sub-problem | What already solves it | Decision |
|---|---|---|
| Registry extraction | upstream `solidcraft-cli commands` (`apps/solidcraft-cli/src/main.rs:84`) and `cargo xtask features` (`xtask/src/main.rs`) | reuse the CLI output; do not parse Rust for commands |
| `FeatureKind` fields | no upstream exporter; the enum is the source (`crates/doc/src/document.rs:523-1566`) | small `python3 -I` parser in `scripts/lib/` (stdlib only) |
| Link and fragment check | third-party checkers (`lychee`, `markdown-link-check`) would add a dependency | ~40 lines of bash + awk (reuse ladder rung 2) |
| Ledger schema validation | `jq` cannot validate JSON Schema; `ajv` is already in design.md's stack list (`docs/design.md:97`) | `ajv` via D14 (**finding E1**, applied: the plan previously had no way to install D12's SDK either) |
| Token counting | official `@anthropic-ai/sdk` `messages.count_tokens` | reuse; D14 installs it |
| Throwaway checkout at a pin | `git worktree add --detach` + trap `remove --force` + `prune` [Layer 1, git manual; the Bitcoin Core `diffcheck.sh` pattern] | applied to D5/D8 rows (**finding E2**) |
| Markdown rendering from JSON | none in repo | one `scripts/lib/render.sh` (T3) |
| Error codes and anchors | none in repo | one `scripts/lib/errors.sh` sourced by three scripts, mirrored in D12 (**finding E3**, applied) |

Minimum changes: D1–D14 as accepted; nothing further deferrable without contradicting the owner's
direction (UC1 at the gate is where the owner may cut D5/D9/D10). Scope creep check: D14 is
forced by D12's import, not new scope.

Complexity check (planned work, counted once) [estimated]: files added or changed ≈ 28 (D1, D2,
D3 ×2, D4 ×3, D5, D6, D7 ×2, D8, D9, D10 + allowlist, D11, D12, D13, D14 ×2, `scripts/lib/` ×3,
`scripts/test.sh`, `.github/workflows/docs-check.yml`, `docs/generated/` ×4); new "services":
five scripts and one TypeScript file. The gate trips (8+ files).

Search check (Aside unavailable; WebSearch): worktree pattern above [Layer 1]; `ajv` for schema
validation [Layer 1]; official SDK for token counting [Layer 1]. No departures from standard
practice; no eureka.

TODOS cross-reference: four items, none blocks this plan; the pilot slice depends on it.
Completeness: tests per script with fixtures (Section 3). Distribution: in-repo scripts and
docs, no publishing; CI through T8; macOS and Linux; Windows unknown.

**B. Complexity selectors (auto-decided, autoplan).** No feature cuts proposed (P2: never
reduce). Structure question: `Original arrangement` (D5, D8, D10 as separate scripts sharing
`scripts/lib/{errors.sh,render.sh,parse_feature_kinds.py,validate-ledger.ts}`) vs `Smaller
arrangement` (one `scripts/solidcraft-port.sh` with `extract|sync|check|render` subcommands plus
the same lib; D12 stays TypeScript). Both keep every accepted feature, contract and fix.
Auto-decided: **Original arrangement** (P5 explicit: each tool keeps a focused `--help` and exit
contract that the DX phase accepted; the shared lib already removes the duplication; renaming
now would churn 40+ references). Close approaches → TASTE item d6 at the gate. Pending remedies
not decided here: none. Scope record: `feature answers: none proposed; structure: A (original,
auto); accepted scope: D1–D14 with the three Step 0 corrections; pending remedies: none`.

**C. Findings (Scope Challenge).**
1. [P1] (confidence 9/10) plan D12 row — D12 imports `@anthropic-ai/sdk` but nothing installs it; the plan had no package manifest. Accepted: D14 `package.json` + `bun.lock` (pinned `typescript@7.0.2`, `ajv`, `tsx`); `bun run check` replaces the `npx` compiler invocation; README updated. Supersedes the DX accepted line about `npx -y -p typescript@7.0.2`.
2. [P2] (confidence 8/10) plan D8 row — "throwaway worktree" without `--detach` leaves a branch; a plain directory delete leaves stale metadata (git manual). Accepted: `--detach` under `mktemp -d`; trap runs `remove --force` then `prune`.
3. [P2] (confidence 8/10) plan D5/D8/D10/D12 rows — fifteen `E_*` codes defined in four places would drift from the §13 anchors. Accepted: `scripts/lib/errors.sh` as the single registry, mirrored in D12; D10 fails on an unanchored code.
4. [P3] (confidence 9/10) plan §7 — the results bullet listed six error types while D3 lists seven. Accepted: factual correction.
Dispositions: 1–4 accepted (autoplan P1/P5; all inside accepted scope). Scope Challenge result: **scope accepted as-is**.

#### Reality rows (eng)

REALITY: premise-table pass 13 CEO premises carried (1 unverified: P12 clean-room); 3 new eng premises receipted: `solidcraft-cli commands` emits id/label/tab/panel/shortcut/params (apps/solidcraft-cli/src/main.rs:84, crates/engine/src/cmd/mod.rs:97-120); ajv is in the design stack (docs/design.md:97); worktree `--detach` exists (git worktree -h) apps/solidcraft-cli/src/main.rs:84
REALITY: already-done pass git log origin/main for D1–D14 paths and `--grep solidcraft`: no hits; the repo has no code docs/design.md:1
REALITY: surface-check pass bun 1.3.14 (`bun install --frozen-lockfile` in `bun install --help`), jq 1.7.1, git 2.54 (`git worktree add --detach`), python3 3.15, cargo 1.88, rustup 1.28 verified on this machine; `bun run check` and `bun x tsx` are standard bun forms docs/plans/2026-10-18-solidcraft-port-plan.md:131
REALITY: binding-decisions pass UC1–UC5 are pending owner questions, not decisions; the plan keeps the owner's direction; no overruled default reintroduced docs/plans/2026-10-18-solidcraft-port-plan.md:12
REALITY: numbers pass file count 28 [estimated], registry 393 and variants 71 [measured], effort [estimated]; no cited baseline needs re-measuring docs/plans/2026-10-18-solidcraft-port-plan.md:60
REALITY: deferred-asks pass no linked issue; the owner's four asks map to D1/D2/D3 and §6.12 docs/plans/2026-10-18-solidcraft-port-plan.md:12
REALITY: pr-count pass no .gstack/ship-policy.json; one PR for D1–D14 docs/plans/2026-10-18-solidcraft-port-plan.md:1

#### Step 0.5 Eng dual voices

**Claude Eng voice (native, in-host), input `eng 554d8337…`, completed; upstream facts checked at the pin.** 14 findings:

| # | Sev | Finding (short) | Disposition (autoplan) |
|---|---|---|---|
| N1 | High | Step 1b's `v0.1.0` extraction fails: the crate was `apps/solvecraft-cli` and `docs/features.md` did not exist; the 173-id rename (`d10312b7`) landed the same day, so a v0.1.0 diff measures one rename, not stability | accepted: D8 gains `--cli-package` and `--features-md` overrides and `E_BUILD`; the viability diff is taken from the first post-rename tag (`v0.2.0`) and says so |
| N2 | Med | Regex parsing of `FeatureKind` will silently miscount | accepted: parser fails `E_ENUM_PARSE` on unbalanced braces or unknown attributes; `--expect-features` enforced in 1b and `test.sh`; a `syn`-based dumper is recorded as the upgrade path |
| N3 | Med | D5 needs D8 at head without clobbering the committed pin JSON; no `--out` | accepted: D8 `--out <dir>`; D5 extracts head into `mktemp -d` |
| N4 | Med | D10 grammar false positives on `sketch.rs`, `edit.rs`…; no start boundary | accepted: start boundary rule, extension reject list, a non-id fixture file in `test.sh`; D1 is not id-checked (stated) |
| N5 | Med | Four body/acceptance contradictions: `not started` vs `not_started`; `npx -y tsx` vs `bun x tsx`; `npx typescript` vs lockfile; `E_PREREQ` only on D5; also three `const CMD` ids, not two | accepted: corrections applied; the eng accepted block supersedes the earlier wording; "391/two" corrected to "three constant-registered ids" |
| N6 | Med | No error type for a committed evaluation failure (§6.7 b) | accepted: `sideEffects` enum `none \| committed \| unknown`; `EvaluationFailed { stepId, recovery: amend\|retract }` added as the eighth type |
| N7 | Med | `expected_revision` optional on single ops deviates from design.md:460 and invites lost updates under parallel tool calls | accepted: revert to **required** on every mutation (design.md stands); DX's "optional on single ops" is superseded; `get_state` is the cheap first call |
| N8 | Med | Typed `CadOps` for ~160 methods cannot be derived from prose params; hidden hand-authoring | accepted: D3 types the example-path methods plus a generated `CommandId` union from the scope block and the generic `execute`/`batch`; remaining per-method types are produced per port unit (ledger records when); D12 is a measurement aid |
| N9 | Med | D5 params-change signal is noise at 100–250 commits/day; exit 1 conflates "moved" with "failed" | accepted: tokenised compare (`name:`/type words) vs wording-only count; exit 0 with summary when changes found, 1 check failure, 2 usage, 3 environment |
| N10 | Med | Weekly `cargo build` executes unreviewed upstream `build.rs`/proc-macros | accepted: `cargo build --locked --offline` after one audited fetch; shared `CARGO_TARGET_DIR` outside both repos; runbook step "skim `Cargo.lock`/`build.rs` diff before building"; `ajv` with `loadSchema` disabled |
| N11 | Low/Med | Environment facts: `rust-version = "1.95"` vs local 1.88 (read from `Cargo.toml` at rev); `tests/oracle` has a README entry; `--head HEAD` path untested while HEAD == pin; bash ≥ 4 unstated; python3 listed but unused; jq ≥ 1.7 | accepted: D8 reads `workspace.package.rust-version`; D4 generator filters `recipe.json` dirs; §9 adds a `--head HEAD` run once upstream moves; README states bash ≥ 4 (avoid `mapfile`), jq ≥ 1.7, python3 ≥ 3.11 for `parse_feature_kinds.py` |
| N12 | Med | No negative fixtures for the scripts; `errors.sh` mirror drifts | accepted: a fake `--repo` fixture (stub `solidcraft-cli` printing a fixed registry) under `scripts/tests/`; fixtures for trap-on-kill, worktree collision, `source: null`, renames, prefix rule, stale render, broken fragment, allowlist, `E_CODE_UNANCHORED`, D12 redaction; D10 diffs the shell and TypeScript code sets |
| N13 | Low | Three renderers, one truth | already T3 (`scripts/lib/render.sh`); restated in D10 row |
| N14 | Low | Ledger discipline unenforced | accepted: D10 checks `ported\|reconciled` rows have a SHA and an existing target path; `dropped` rows have a note |

Sound per this voice: catalogue-first with `upstreamId`; the four failure outcomes and the
reconcile recipe (upstream double-apply verified at `backend.rs:186-188`); worktree hygiene;
stdout/stderr contract; placeholder scope; honest §6.15.

**Codex Eng voice (outside, provider codex, model gpt-6-astra), completed, `OUTSIDE_STATUS: completed provider=codex host=claude`, `FINDINGS: P1`.** Twelve findings:

| # | Sev | Finding | Disposition (autoplan) |
|---|---|---|---|
| C1 | High | Revision comparison cannot resolve an unknown mutation outcome; optional `expected_revision` weakens design.md | accepted: `operationId` idempotency key on every mutation, `get_operation` lookup, retries reuse the key; `expected_revision` required again (with N7) |
| C2 | High | "All-or-nothing batch" has no transaction boundary (export then failing fillet) | accepted: `effects` classification in the overlay; only `batchable` commands in a batch; isolated evaluation, one publication boundary, any failure aborts |
| C3 | High | A preassembled batch cannot reference earlier results | accepted: symbolic `$ref` to earlier steps, forward refs rejected, example batch validated against the rule |
| C4 | High | Rollback marker ≠ head move (worked example; `edit.rs:505`) | accepted: cheat sheet marks the pair a known mismatch; `evaluationCutoff` session state as the candidate; added to the §6.15 scenario |
| C5 | High | No machine-readable catalogue exists among the deliverables; `enabled` is a session snapshot | accepted: `docs/cad-catalogue.overlay.json` keyed by `upstreamId`; D10 checks it structurally; D12 counts from it where authored (with N8) |
| C6 | High | Command-level scope imports excluded capabilities (URDF in `file.export`, FCStd/3dm and assemblies in `file.insert_step`) | accepted: `supportedVariants`/`rejectedModes` per command in the overlay; capability-level validation |
| C7 | High | File imports lack a durable replay contract | accepted: immutable assets by content hash packaged with the log; `E_ASSET_MISSING`; deleted-import case in the scenario |
| C8 | High | Advancing the pin can hide an unreconciled unit's change | accepted: per-unit `lastReconciled` baseline in D5; `pending[]` persisted; fixture for a pin advance with a pending event |
| C9 | Med | Structural extraction misses referenced-type and default changes | accepted: transitive type closure with serde defaults in D8; §6.9 covers referenced types; "no structural difference" ≠ "reconciled" |
| C10 | Med | Historical extraction overwrites the authoritative snapshot | accepted: `--out` default temp dir, `--publish` explicit, `manifest.json`, D10 manifest ↔ ledger check (with N3) |
| C11 | Med | D10 can pass while contracts are wrong | accepted: structured set checks (overlay keys, canonical ids, tool-name uniqueness), negative fixtures (with N4, N12) |
| C12 | Med | The workflow-led roadmap has no workflow spec (`rib.solid-sheet.md` is empty) | accepted: workflow tags `unresolved` until GATE-WRITE-ONE-UNIT or an approved provisional spec |

Recommendation (verbatim): "Revise before approval because the proposed contract leaves mutation recovery, batch atomicity, history translation and durable replay unresolved, while its verification can still report success."

```
ENG DUAL VOICES — CONSENSUS TABLE:
  Dimension                           Claude                                  Codex                                   Consensus
  1. Architecture sound?               gaps (N6 error model, N8 catalogue)     gaps (C1–C5 contracts, C7 imports)      CONFIRMED gaps → fixed in D3/D2 text; no disagreement
  2. Test coverage sufficient?         no (N12 negative fixtures)              no (C11 structural checks)              CONFIRMED gap → scripts/tests fixtures, overlay checks
  3. Performance risks addressed?      yes (cargo once; cache)                 not raised                              CONFIRMED (native) / N/A (outside silent) → recorded as native-only
  4. Security threats covered?         partly (N10 build scripts)              not raised                              native-only: mitigations accepted (--locked --offline, skim diff, ajv loadSchema off)
  5. Error paths handled?              partly (N5 E_PREREQ, N6)                partly (C1 unknown outcome)             CONFIRMED gap → operationId, EvaluationFailed, E_PREREQ shared
  6. Deployment risk manageable?       yes (docs/scripts; CI T8)               partly (C10 snapshot overwrite)         CONFIRMED gap → --out/--publish/manifest
CONFIRMED = native + outside agree. No DISAGREE rows; no scope change proposed by both voices → no new User Challenges. Single-voice items (N10 security, N11 environment) accepted on their own evidence.
```

<!-- autoplan-baseline-edits:eng {"sourceSha256":"fb5ff4ace492dc9d8c5630d08ea62055315df0e70a0feb7cfa7be7c8f916a1dc","replacements":[{"oldText":"| D3 | `spec/cad-api.ts`, `spec/examples/plate.ts` + `docs/cad-api.md` | The TypeScript interface (types only, strict, compiles with `tsc --noEmit`) and its prose: namespaces, methods, parameter and result types, the solver and kernel seams, the method → MCP tool mapping table with a `toolName` per catalogue entry (tool names are looked up in the catalogue, never parsed back into ids).","newText":"| D3 | `spec/cad-api.ts`, `spec/examples/plate.ts`, `docs/cad-catalogue.overlay.json` + `docs/cad-api.md` | The TypeScript interface (types only, strict, compiles with `tsc --noEmit`) and its prose: namespaces, the solver and kernel seams, result and error types, and the **catalogue overlay**: one JSON entry per scope-block command keyed by `upstreamId` with `canonicalId`, `toolName` (tool names are looked up here, never parsed back into ids), `effects` (`read-only \\| mutating \\| file-io \\| external`), `batchable`, `supportedVariants` and `rejectedModes` (so `file.export` without URDF, `file.insert_step` without FCStd/3dm or assembly structure, flattening or rejection stated), `dependencies`, and `paramsSchema`/`resultSchema` where authored. Typed methods are authored for the example path (`sketch.create`, `sketch.rectangle.two_point`, `sketch.finish`, `solid.extrude`, `solid.fillet`, `inspect.measure`, `parameters.change`); every other scope id gets a generated `CommandId` union member, the generic `execute`/`batch`, and `paramsSchema: null` until its port unit authors it (the ledger row records when). Upstream `params` prose and the `enabled` snapshot (a `Session::default()` state, not a precondition) are never treated as the contract."},{"oldText":"Errors extend one `ErrorBase { code, what, fix?, recovery, sideEffects, context, traceId? }`: `UnknownCommand` (nearest id, pointer to `list_commands`), `Disabled` (the false precondition and the command that satisfies it), `BadParams` (JSON pointer, expected type, schema fragment), `Conflict` (`expectedRevision`, `currentRevision`, recovery \"re-read with `get_state`, retry once\"), `UnresolvedReference` (the reference tried and the candidate roles on that step), `KernelFailed` (operation, input summary, `sideEffects: none`, trace id), `Internal` (correlation id, `sideEffects: unknown`, reconcile via `get_history`); every code has an anchor in `docs/cad-api.md`. `expected_revision` is optional on single ops (documented consequence: no conflict check) and required in `batch`.","newText":"Errors extend one `ErrorBase { code, what, fix?, recovery, sideEffects: none | committed | unknown, context, traceId? }`: `UnknownCommand` (nearest id, pointer to `list_commands`), `Disabled` (the false precondition and the command that satisfies it), `BadParams` (JSON pointer, expected type, schema fragment), `Conflict` (`expectedRevision`, `currentRevision`, recovery \"re-read with `get_state`, retry once\"), `UnresolvedReference` (the reference tried and the candidate roles on that step), `KernelFailed` (operation, input summary, `sideEffects: none`, trace id), `EvaluationFailed` (`stepId`, `sideEffects: committed`, recovery `amend | retract`), `Internal` (correlation id, `sideEffects: unknown`, reconcile by `operationId`); every code has an anchor in `docs/cad-api.md`. Every mutation takes `intent`, `expected_revision` (required, as design.md decides) and a client-generated `operationId` (idempotency key; a retry reuses it; `get_operation(operationId)` returns `pending | committed(revision) | rejected(error) | unknown`). `batch` steps reference earlier results symbolically (`{\"$ref\": \"#/steps/2/result/feature\"}`), forward references are rejected at validation, and a batch may contain only `batchable` commands (no `external` or `file-io` effects): it evaluates in isolation, publishes at one boundary, and any step failure, evaluation failures included, aborts it with the failing step's index and command."},{"oldText":"One complete annotated example sequence across all three surfaces (create sketch → rectangle → finish → extrude → fillet → measure, with returned references and `revision`/`head` propagation), labelled future-runtime: the TypeScript form is `spec/examples/plate.ts`, type-checked against the spec; the `batch` JSON and MCP forms are syntax-checked.","newText":"One complete annotated example sequence across all three surfaces (create sketch → rectangle → finish → extrude → fillet → measure, with returned references, `operationId`s and `revision`/`head` propagation), labelled future-runtime: the TypeScript form is `spec/examples/plate.ts`, type-checked against the spec; the `batch` JSON form is validated against the overlay and the `$ref` rule by `scripts/test.sh`, not syntax-checked only."},{"oldText":"`Feature.id` → `stepId`, face name → `role`, marker → `head`, snapshot undo → `head` move, radians → degrees).","newText":"`Feature.id` → `stepId`, face name → `role`, radians → degrees; and two pairs marked **known mismatch**: upstream's rollback marker is an evaluation cutoff that keeps later amendments (`crates/engine/src/cmd/edit.rs:505`), while a NuoCAD `head` move hides them, so `timeline.rollback/roll_to` map to a session-level `evaluationCutoff`, not a `head` entry, until §6.15 decides; undo maps to a `head` move only for the last entry)."},{"oldText":"`io` → OCCT readers/writers; tests → vitest fixtures.","newText":"`io` → OCCT readers/writers plus **immutable imported assets**: an import op records the asset's content hash and the asset travels with the log (a container of log + blobs, as upstream's design container does; `crates/doc/src/document.rs:1537` embeds STEP text for the same reason); a missing asset is `E_ASSET_MISSING`, never a silent re-read of a path; tests → vitest fixtures."},{"oldText":"a **move-the-pin runbook** (D8 at the new rev →\n    D5 diff → for each changed parameter on a ported id a recorded compatibility decision:\n    preserve behaviour, adapt internally, or document a breaking draft-contract change → ledger\n    → D10; pin, catalogue, ledger and affected examples committed together),","newText":"a **move-the-pin runbook** (skim the `Cargo.lock` and `build.rs` diff → D8 at the new rev\n    into a temp dir → D5 diff → for each changed parameter on a ported id a recorded\n    compatibility decision: preserve behaviour, adapt internally, or document a breaking\n    draft-contract change → unresolved events stay in the ledger's `pending[]` → `--publish`\n    the new snapshot → D10; pin, catalogue, ledger and affected examples committed together;\n    D5 compares every `ported|reconciled` unit against its **own** `lastReconciled` commit, so\n    advancing the global pin never hides an outstanding change),"},{"oldText":"9. **Feature semantics**: for each in-scope `FeatureKind`, its fields, the solidcraft\n   command(s) that create it, the kernel calls it needs, and the NuoCAD op entry it becomes.","newText":"9. **Feature semantics**: for each in-scope `FeatureKind`, its fields **and the referenced\n   types** (`Extent`, `ProfileSel`, `PlaneRef`, `ThinWall`, … with serde defaults), the solidcraft\n   command(s) that create it, the kernel calls it needs, and the NuoCAD op entry it becomes."},{"oldText":"16. **The roadmap serves one knowledge-driven workflow**: the guide's implementation roadmap\n    is ordered by the rib workflow (`parts/aircraft/rib.solid-sheet.md`, the knowledge unit\n    design.md names first),","newText":"16. **The roadmap serves one knowledge-driven workflow**: the guide's implementation roadmap\n    is ordered by the rib workflow (`parts/aircraft/rib.solid-sheet.md`, the knowledge unit\n    design.md names first; the file is empty today, so the `required|helpful|unrelated` tags\n    stay `unresolved` in the ledger until GATE-WRITE-ONE-UNIT lands or the owner approves a\n    provisional workflow spec),"},{"oldText":"| D8 | `scripts/solidcraft-extract.sh --repo <path> [--rev <sha>, default: the ledger pin] [--features-file <path>, default `crates/doc/src/document.rs`] [--expect-commands N --expect-features N]` (extract) or `--render`","newText":"| D8 | `scripts/solidcraft-extract.sh --repo <path> [--rev <sha>, default: the ledger pin] [--out <dir>, default a temp dir] [--publish] [--cli-package <name>, default `solidcraft-cli`] [--features-file <path>, default `crates/doc/src/document.rs`] [--features-md <path>] [--expect-commands N --expect-features N]` (extract; only `--publish` replaces the committed `docs/generated/`) or `--render`"},{"oldText":"and parses `crates/doc/src/document.rs` for every `FeatureKind` variant and its fields.","newText":"and parses `crates/doc/src/document.rs` for every `FeatureKind` variant, its fields, and the transitive closure of referenced types in that file with their serde attributes and defaults (`E_ENUM_PARSE` on an unbalanced brace or an unknown attribute; a `syn`-based dumper is the recorded upgrade path). Each snapshot carries `manifest.json` (full SHA, extractor version, hashes of the source files read). The required toolchain is read from `workspace.package.rust-version` at `--rev`; the build runs `cargo build --locked --offline -p <cli-package>` after one audited fetch, with a shared `CARGO_TARGET_DIR` outside both repos."},{"oldText":"`E_WORKTREE_EXISTS` (fix: `git -C <repo> worktree remove --force <path>`).","newText":"`E_WORKTREE_EXISTS` (fix: `git -C <repo> worktree remove --force <path>`), `E_BUILD` (cargo tail, rev, fix: `--cli-package` or `rust-version`), `E_PREREQ` (shared)."},{"oldText":"and for ids present on both sides reports before/after `params` doc changes (a changed parameter is a compatibility event, not a file touch). Output contract: stdout carries only the paste-ready markdown; stderr always carries one summary line (`checked N units at <pin>..<head>: X changed, Y params-changed, Z skipped`) plus any diagnostics; exit 0 ok, 1 changes or check failures, 2 usage, 3 environment; zero units checked is exit 1.","newText":"and for ids present on both sides compares `params` docs tokenised (`name:`/type words) separately from wording (a type-level change is a compatibility event; a wording change is counted apart). Each `ported|reconciled` unit is compared against its own `lastReconciled` commit, not the global pin; unresolved events are persisted in the ledger's `pending[]` until a compatibility decision clears them, so advancing the pin never hides them. Output contract: stdout carries only the paste-ready markdown; stderr always carries one summary line (`checked N units at <pin>..<head>: X changed, Y params-changed, W wording-only, Z skipped, P pending`) plus any diagnostics; exit 0 when the run completed (changes or not; the markdown is the signal), 1 check failure, 2 usage, 3 environment; zero units checked is exit 1. Head-side extraction goes to a temp dir through D8 `--out`; \"no structural difference detected\" is reported as such, never as \"reconciled\"."},{"oldText":"by the grammar `<ns>.<name>[.<variant>]` where every segment is `[a-z0-9_]+`, `<ns>` is in the catalogue's namespace set, and the match ends at a non-identifier boundary","newText":"by the grammar `<ns>.<name>[.<variant>]` where every segment is `[a-z0-9_]+`, `<ns>` is in the catalogue's namespace set, the match starts after start-of-line, whitespace, a backtick, `(`, `\"` or `'` (never after `/` or `.`), a last segment in `rs|md|json|ts|sh|toml|py` is rejected as a file name, and the match ends at a non-identifier boundary"},{"oldText":"checks the §6.9 companion-table keys against the ledger's `featureKinds` and prints both set differences (`E_FEATUREKINDS`).","newText":"checks the §6.9 companion-table keys against the ledger's `featureKinds` and prints both set differences (`E_FEATUREKINDS`); checks the structured sets directly: the overlay's keys equal the scope block, every `canonicalId` exists in `spec/cad-api.ts` or the generated union, `toolName`s are unique (`E_OVERLAY`); verifies `docs/generated/manifest.json` matches the ledger pin (`E_MANIFEST`); enforces ledger discipline (`ported|reconciled` rows carry a `lastReconciled` SHA and an existing `target`; `dropped` rows carry a note; `E_LEDGER_DISCIPLINE`); diffs the `E_*` code set in `scripts/lib/errors.sh` against D12's constant (`E_CODE_UNANCHORED`). Text scanning is supplementary; D1 is not id-checked."},{"oldText":"a `watch` list of upstream areas D5 reports on; validated by `docs/solidcraft-port-ledger.schema.json`;","newText":"a `watch` list of upstream areas D5 reports on; a `pending[]` list of unresolved compatibility events; per row `lastReconciled` (full SHA) and `workflowTag` (`required|helpful|unrelated|unresolved`); validated by `docs/solidcraft-port-ledger.schema.json`;"},{"oldText":"Derives draft JSON Schemas for the scope block's commands from D8's `params` docs (string, number, array and object shapes; everything else `{}` with the doc as description, counted),","newText":"Uses the overlay's `paramsSchema` where authored and otherwise derives draft JSON Schemas from D8's `params` docs (string, number, array and object shapes; everything else `{}` with the doc as description, counted),"},{"oldText":"- Markdown links in D1–D6 resolve (relative paths exist).","newText":"- Markdown links in D1–D6 resolve (relative paths exist).\n- `scripts/test.sh` runs the negative fixtures under `scripts/tests/` against a fake `--repo` (a\n  tiny git repo with a stub `solidcraft-cli` printing a fixed registry): trap cleanup on\n  `kill -TERM` during D8, `E_WORKTREE_EXISTS`, `source: null`, a `renames` entry, the `.*` prefix\n  rule, a stale render, a broken `#fragment`, an allowlist line, `E_CODE_UNANCHORED`, D12\n  redaction (the key string never appears in stderr at any verbosity), a namespace typo in a\n  doc, a duplicate `toolName`, a pin advance with a `pending[]` event still visible, and the\n  example `batch` JSON with a forward `$ref` rejected. No cargo and no network.\n- After upstream moves, `scripts/solidcraft-sync.sh --repo ~/Projects/solidcraft --head HEAD`\n  exercises the worktree-build path once (recorded in D1 with its wall time)."},{"oldText":"1b. **Write and run D8** against the pin; its command count must equal the `solidcraft-cli commands`\n   registry length and the `docs/features.md` header at the pin (393, 1 planned), and its feature\n   count 71. Run D8 a second time at `v0.1.0` and report in D1 the ids added, removed and\n   renamed between v0.1.0 and the pin: that number decides whether id-keyed tracking is viable.","newText":"1b. **Write and run D8** against the pin with `--publish`; its command count must equal the\n   `solidcraft-cli commands` registry length and the `docs/features.md` header at the pin (393,\n   1 planned), and its feature count 71. Run D8 a second time into a temp dir at `v0.2.0` (the\n   first tag after the 173-id rename `d10312b7`; `v0.1.0` still built `apps/solvecraft-cli`\n   and had no `docs/features.md`, so a diff from it would measure one rename) with\n   `--cli-package` and `--features-md` set for that rev, and report in D1 the ids added,\n   removed and renamed since then: that number decides whether id-keyed tracking is viable."},{"oldText":"- D8's JSON has 393 command entries (1 planned) and 71 feature variants at the pin, and its\n  rendered markdown matches the JSON (D10 re-renders from the committed JSON and diffs).","newText":"- D8's JSON has 393 command entries (1 planned; three of them registered through a `const CMD`,\n  so `source: null`) and 71 feature variants at the pin, its `manifest.json` names the pin's\n  full SHA, and its rendered markdown matches the JSON (D10 re-renders from the committed JSON\n  and diffs)."},{"oldText":"- **One command surface.** 393 registered commands, 1 of them planned [measured: `docs/features.md:3`, generated from the registry; a grep for literal ids finds 391 because `inspect.silhouette` and `file.export_view_dxf` register through a `CMD` constant],","newText":"- **One command surface.** 393 registered commands, 1 of them planned [measured: `docs/features.md:3`, generated from the registry; a grep for literal ids undercounts because `inspect.silhouette`, `file.export_view_dxf` and `component.paste_new` register through a `CMD` constant],"},{"oldText":"the supported tool versions (bash, git, jq, bun ≥ 1.3, python3 ≥ 3.11; cargo only for `--integration`); TypeScript 7.0.2 comes from the lockfile |","newText":"the supported tool versions (bash ≥ 4 (no `mapfile` or associative arrays, so macOS 3.2 works too), git ≥ 2.40, jq ≥ 1.7, bun ≥ 1.3, python3 ≥ 3.11 for `scripts/lib/parse_feature_kinds.py`; cargo and rustup only for `--integration`, where the rev's `rust-version` is read and `E_TOOLCHAIN` names the `rustup` command); TypeScript 7.0.2 comes from the lockfile |"},{"oldText":"a patterned feature, a\n    downstream edge reference, a parameter edit, a conflict repair, undo, reload;","newText":"a patterned feature, a\n    downstream edge reference, a parameter edit, a conflict repair, undo, reload, a rollback\n    with a later amendment (the marker/head mismatch), an import whose original file is deleted\n    before reload;"},{"oldText":"`doc` → NuoCAD log entries + replay (translation, not a port: features become `op`\n   entries; the rollback marker becomes `head`; undo snapshots become `head` moves);","newText":"`doc` → NuoCAD log entries + replay (translation, not a port: features become `op`\n   entries; undo of the last entry becomes a `head` move; the rollback marker is a known\n   mismatch, see §0 and §15);"},{"oldText":"`warnings[]`; errors extend `ErrorBase` and are the seven types listed in D3 (`UnknownCommand`,\n  `Disabled`, `BadParams`, `Conflict`, `UnresolvedReference`, `KernelFailed`, `Internal`), never\n  thrown across the MCP boundary.","newText":"`warnings[]`; errors extend `ErrorBase` and are the eight types listed in D3 (`UnknownCommand`,\n  `Disabled`, `BadParams`, `Conflict`, `UnresolvedReference`, `KernelFailed`, `EvaluationFailed`,\n  `Internal`), never thrown across the MCP boundary; every mutation carries `intent`,\n  `expected_revision` and `operationId`."},{"oldText":"3. **Write D3**: `spec/cad-api.ts` with the namespaces, the three seams, `ErrorBase` and the\n   seven error types, `spec/examples/plate.ts`, and `docs/cad-api.md` with the method → MCP\n   tool table and the complete example sequence.","newText":"3. **Write D3**: `spec/cad-api.ts` with the namespaces, the three seams, `ErrorBase` and the\n   eight error types, `spec/examples/plate.ts`, the catalogue overlay, and `docs/cad-api.md`\n   with the method → MCP tool table and the complete example sequence."},{"oldText":"Human: about 2.5 weeks for D1–D12 at the required evidence level [estimated]; D8 and D5 are the\nonly parts with real debugging (worktree, cargo build, parsing). CC + gstack: one long session\nfor D1–D5 and D8, a short one for D6, D7, D9–D12 and verification [estimated].","newText":"Human: about 3 weeks for D1–D14 at the required evidence level [estimated; the overlay, the\nfixtures and the per-unit sync logic added by the Eng voices account for the extra half week];\nD8, D5 and the fixtures are the parts with real debugging. CC + gstack: one long session for\nD1–D5, D8 and the fixtures, a short one for D6, D7, D9–D14 and verification [estimated]."},{"oldText":"Also the registry diff v0.1.0 → pin from step 1b |","newText":"Also the registry diff v0.2.0 → pin from step 1b (and why v0.1.0 is not the baseline) |"},{"oldText":"Mitigation: D1's build-vs-wrap page and the v0.1.0 → pin registry\n  diff give the gate numbers; the decision is the owner's.","newText":"Mitigation: D1's build-vs-wrap page and the v0.2.0 → pin registry\n  diff give the gate numbers; the decision is the owner's."},{"oldText":"(`feature`, `name`, `created_bodies`, `changed_bodies`, `removed_bodies`, `created.{points,\n   curves,constraints,dimensions}`) plus NuoCAD's `revision`, `head`, `intent`; every mutation\n   takes `intent` and `expected_revision`.","newText":"(`feature`, `name`, `created_bodies`, `changed_bodies`, `removed_bodies`, `created.{points,\n   curves,constraints,dimensions}`) plus NuoCAD's `revision`, `head`, `intent`, `operationId`;\n   every mutation takes `intent`, `expected_revision` and `operationId`."}]} -->

<!-- autoplan-accepted:eng -->
- D14 `package.json` + `bun.lock` (typescript 7.0.2, `@anthropic-ai/sdk`, `ajv`, `tsx`); `bun run check` is the compiler invocation; supersedes the DX line naming `npx -y -p typescript@7.0.2` and the `npx -y tsx` fallback (now `bun x tsx`).
- `scripts/lib/errors.sh` is the single registry of `E_*` codes (sourced by D5, D8, D10; mirrored in D12 and diffed by D10); `E_PREREQ` applies to all four scripts; new codes `E_BUILD`, `E_ENUM_PARSE`, `E_OVERLAY`, `E_MANIFEST`, `E_LEDGER_DISCIPLINE`, `E_ASSET_MISSING`.
- D8: `--out` (temp dir default), `--publish` (the only write into `docs/generated/`), `--cli-package`, `--features-md`, `manifest.json` (full SHA, extractor version, source hashes), `rust-version` read at rev, `cargo build --locked --offline`, shared `CARGO_TARGET_DIR`, worktree `--detach` + `remove --force` + `prune`, transitive type closure with serde defaults.
- D5: per-unit baseline (`lastReconciled`), `pending[]` events persisted, tokenised params diff with a separate wording-only count, exit 0 on a completed run, head-side extraction into a temp dir, "no structural difference" ≠ "reconciled".
- D10: start boundary and file-extension rejection, structured overlay checks, manifest ↔ ledger, ledger discipline, code-set diff, fixtures runnable without cargo or network; text scanning supplementary.
- D3: catalogue overlay `docs/cad-catalogue.overlay.json` (canonicalId, toolName, effects, batchable, supportedVariants, rejectedModes, dependencies, schemas where authored); typed methods on the example path plus a generated `CommandId` union; `operationId` idempotency key and `get_operation`; `expected_revision` required on every mutation (design.md stands; supersedes the DX line making it optional); `EvaluationFailed` as the eighth error type with `sideEffects: committed`; batch rules (batchable effects only, symbolic `$ref` to earlier steps, forward refs rejected, isolated evaluation, one publication boundary, any step failure aborts); the example batch JSON validated against the overlay.
- D2: cheat sheet marks rollback-marker → head as a known mismatch (session `evaluationCutoff` candidate); imported assets immutable by content hash and packaged with the log; §6.9 covers referenced types; §6.13 runbook starts with the `Cargo.lock`/`build.rs` skim and keeps `pending[]`; §6.15 scenario adds the rollback-with-amendment and deleted-import cases; §6.16 workflow tags `unresolved` until the rib unit or an approved provisional spec exists.
- D4: `pending[]`, per-row `lastReconciled` and `workflowTag`.
- D13: bash ≥ 4 without `mapfile`, git ≥ 2.40, jq ≥ 1.7, python3 named for `parse_feature_kinds.py`.
- §9: negative fixtures under `scripts/tests/` with a fake `--repo`; a `--head HEAD` run after upstream moves; D1 reports the v0.2.0 → pin registry diff and the three constant-registered ids.
<!-- /autoplan-accepted:eng -->

#### Section 1: Architecture review

```
  upstream checkout (git, pin f9342aa8)            NuoCAD repo (docs + scripts, D14 package.json)
  ────────────────────────────────────            ────────────────────────────────────────────────
  git worktree add --detach ─┐                     scripts/lib/{errors.sh,render.sh,parse_feature_kinds.py,validate-ledger.ts}
  cargo build --locked --offline -p solidcraft-cli │           ▲            ▲             ▲
  solidcraft-cli commands → JSON                   │           │ source     │ source       │ bun
  crates/doc/src/document.rs ──parse──┐            │     D8 extract ──┬── D5 sync ──┬── D10 check ──── D12 count ──▶ Anthropic count_tokens
                                      ▼            ▼           │        │           │        │
                            --out <tmp>  --publish ▶ docs/generated/{commands,features}.json + manifest.json + *.md
                                                               │        │           │
                                      ledger.json (scope, renames, watch, pending[], rows) ◀──┘ (--render writes ledger.md)
                                                               │                    │
                           docs/cad-catalogue.overlay.json ◀── D3 (spec/cad-api.ts, spec/examples/plate.ts, docs/cad-api.md)
                                                               │                    │
                           docs/solidcraft-porting-guide.md (links generated/*.md) ◀─ D10 (ids, links+fragments, renders, overlay sets, manifest, discipline, code sets)
                                                                                    │
                           scripts/test.sh (fixtures: fake --repo, stub CLI) ───────┘ ──▶ .github/workflows/docs-check.yml
```

- **Boundaries.** Only D8 touches cargo and the Rust tree; it writes only to a temp dir unless
  `--publish`. D5 and D10 read committed JSON; D10 never writes into the checkout; D12 is the
  only network caller besides the one-time `bun install`.
- **Coupling.** D5/D10 ↔ D8 JSON shape and `manifest.json` (documented in D8's header); D8 ↔
  upstream layout (`--cli-package`, `--features-file`, `--features-md` make the three coupling
  points flags); D3 overlay ↔ scope block (D10 checks set equality).
- **Single points of failure.** The pin commit (mitigated: committed snapshot + manifest with
  the full SHA); the shared `errors.sh` (mitigated: D10 diffs code sets and anchors).
- **Scaling.** Hundreds of entries; a cargo build once per rev; nothing else above seconds.
- **Security.** Weekly `cargo build` of upstream executes its build scripts (accepted residual,
  mitigated by `--locked --offline`, the pre-build `Cargo.lock`/`build.rs` skim in the runbook,
  and a shared target dir outside both repos); D12 egress is generated schemas only; `ajv`
  runs with `loadSchema` disabled; keys from env only.
- **Production failures per new path.** Upstream renames `document.rs` → `E_ENUM_NOT_FOUND`
  with `--features-file`; upstream changes the CLI JSON keys → `E_CLI_SHAPE`; a force-push
  removes the pin → `E_PIN_MISSING` while the committed snapshot stays usable; the count_tokens
  API rejects a schema → `E_MODEL`/400 naming the tool; a contributor runs D8 twice →
  `E_WORKTREE_EXISTS` with the removal command. All handled.
- **Distribution.** In-repo scripts and docs; no publishing; CI workflow T8 runs the unit set.

Findings: `[P2] (confidence 8/10) D3 row — the overlay is a second hand-maintained artefact next to
spec/cad-api.ts; drift between them is caught only by D10's set checks, not by types.` Disposition:
accepted as a known limit until OP-LAYER generates one from the other (recorded in §6.15; no
new choice). **1 issue found.**

#### Section 2: Code quality review

- Organisation: `scripts/` (bash entry points) + `scripts/lib/` (shared) + `scripts/tests/`
  (fixtures) + one TypeScript file; `spec/` for types; `docs/generated/` for snapshots.
- Shared code (rubric): three callers for `errors.sh` and two for `render.sh` are proposed
  callers in this plan (no existing first-party source); savings are the duplicated usage,
  prerequisite and error blocks (≈60 lines per script removed, ≈80 added once). Blast radius of
  a shared failure: every script prints a wrong message; covered by `scripts/tests`.
- Error handling: `set -euo pipefail`, named codes, atomic writes, no catch-alls (Phase 1 §2).
- Edge cases: `source: null`, `pending[]`, `--head == pin`, CRLF, kill during build (fixtures).
- Debt: the regex enum parser (upgrade path recorded), the hand-maintained overlay (above), the
  renames map. Fragility: upstream layout coupling, isolated behind flags.
- Diagrams: none in touched files besides this plan; design.md's are untouched.

Findings: `[P3] (confidence 7/10) D8 row — python3 enum parser is the only Python in the repo;
acceptable because stdlib-only and run with -I, but the version floor (3.11) should be the
lowest that works.` Disposition: accepted; README says 3.11 and `test.sh` checks it. **1 issue
found.**

#### Section 3: Test review

Framework detection: none in the repo; D14 adds `package.json`; the plan's harness is
`scripts/test.sh` (bash) with fixtures under `scripts/tests/` and `bun run check` for types.
No proposed code was read as prototype (none exists); the diagram is built from the plan.

```
CODE PATHS                                                         USER FLOWS
[+] scripts/solidcraft-extract.sh                                  [+] Contributor hello world
  ├── [GAP→fixture] args: --help/unknown flag/missing --repo         ├── [GAP→fixture] clone → bun install → test.sh green (CI T8)
  ├── [GAP→fixture] prereq check → E_PREREQ with install hint        ├── [GAP→manual]  open ledger, pick a row (D2 §0)
  ├── [GAP→integ]   worktree add --detach / E_WORKTREE_EXISTS         └── [GAP→fixture] typo'd id in guide → E_UNKNOWN_ID with nearest
  ├── [GAP→integ]   rust-version read / E_TOOLCHAIN                  [+] Weekly triage
  ├── [GAP→integ]   cargo build --locked --offline / E_BUILD           ├── [GAP→fixture] D5 at head==pin → empty stdout, summary, exit 0
  ├── [GAP→fixture] CLI JSON shape / E_CLI_SHAPE (stub CLI)            ├── [GAP→integ]   D5 --head HEAD after upstream moves
  ├── [GAP→fixture] enum parse / E_ENUM_PARSE / type closure           ├── [GAP→fixture] pending[] survives a pin advance
  ├── [GAP→fixture] source grep: literal / const CMD / null            └── [GAP→fixture] renames entry reported as rename
  ├── [GAP→fixture] --expect-* counts / E_COUNT_MISMATCH             [+] Agent (future runtime; types only here)
  ├── [GAP→fixture] --out temp vs --publish; manifest.json             ├── [★★ TESTED] spec/examples/plate.ts compiles (bun run check)
  └── [GAP→fixture] --render idempotent                               ├── [GAP→fixture] example batch JSON validates vs overlay; forward $ref rejected
[+] scripts/solidcraft-sync.sh                                        └── [GAP→later]   measured behaviour (pilot slice, TODOS)
  ├── [GAP→fixture] per-unit baseline vs global pin                 [+] Error states
  ├── [GAP→fixture] tokenised params diff vs wording-only             ├── [GAP→fixture] every E_* has a §13 anchor (E_CODE_UNANCHORED)
  ├── [GAP→fixture] stdout/stderr contract; exit 0/1/2/3              ├── [GAP→fixture] D12 redaction: key never in stderr
  └── [GAP→fixture] --render writes ledger.md only                    └── [GAP→fixture] D10 leaves the checkout unchanged on failure
[+] scripts/check-port-docs.sh
  ├── [GAP→fixture] grammar: start boundary, extension reject, .* prefix, allowlist
  ├── [GAP→fixture] links + fragments; stale render diff; schema (ajv); featureKinds; overlay sets; manifest; discipline; code sets
[+] scripts/count-tool-tokens.ts
  ├── [GAP→fixture] --dry-run (no key) → tools[] + fallback count, exit 0
  ├── [GAP→live]    count with key → number recorded
  └── [GAP→fixture] 401/404/429/network → E_AUTH/E_MODEL/E_RATE_LIMIT/E_NETWORK with request-id

COVERAGE (planned, pre-implementation): 1/37 paths tested (3%) | fixtures planned for 31 | integration 4 | manual 1 | live 1
QUALITY: ★★:1  |  GAPS: 36 (0 E2E, 0 eval; 4 need cargo (integration lane), 1 needs a key)
```
Legend: ★★★ behavior + edge + error | ★★ happy path | ★ smoke | [GAP→fixture] covered by scripts/tests without cargo or network | [GAP→integ] `scripts/test.sh --integration` | [GAP→live] needs `ANTHROPIC_API_KEY`.

Regression rule: no existing behaviour is at risk (the repo has no code); the one existing
artefact touched is `docs/design.md` (a dated note only; D10's link check covers it).
LLM/eval scope: no prompt files are changed; D12 calls `count_tokens` only; no eval suite applies.

Test value bar, representative cards (one per critical path and edge case is in the artifact):
- `Value: protects=D8 publishes only with --publish; fails_when=an extract without --publish touches docs/generated; why_new=no code exists; seam=none; no_claim=real cargo build (stub CLI in the fixture)`
- `Value: protects=D5 keeps a pending[] event visible after the pin advances; fails_when=the per-unit baseline is replaced by the global pin; why_new=none exists; seam=none; no_claim=real upstream history (fixture repo)`
- `Value: protects=D10 rejects a forward $ref in the example batch; fails_when=the validator accepts step N referencing step N+1; why_new=none; seam=none; no_claim=runtime batch execution (types and JSON only)`
- `Value: protects=D12 never prints the API key; fails_when=an SDK error object is logged raw; why_new=none; seam=none; no_claim=network behaviour (SDK error injected)`

Dispositions: all 36 gaps accepted as planned tests (fixtures T18, integration lane T18,
live run T9); none deferred. **Test review: diagram produced, 36 gaps identified, all planned.**

#### Section 4: Performance review

No databases or request paths. Cargo build minutes, once per rev, cached by a shared target
dir; D5 caches extracted JSON per SHA; D10 and renderers run in seconds on < 1 MB of inputs;
D12 sends one request under 100 KB. Scale: 393 commands, 71 variants, ≈160 scope ids, ≈30
ledger rows per area. **0 issues found.**

#### Failure modes (Eng)

```
  PATH                           | FAILURE                               | RESCUED | TEST      | USER SEES            | LOGGED
  D8 build at new rev            | toolchain / cargo error               | Y       | integ     | E_TOOLCHAIN/E_BUILD  | stderr
  D8 enum parse                  | enum moved / unbalanced               | Y       | fixture   | E_ENUM_NOT_FOUND/PARSE | stderr
  D8 --publish                   | overwrites with a different rev       | Y       | fixture   | manifest diff via D10| manifest
  D5 pin advance                 | hides an unreconciled change          | Y       | fixture   | pending[] in summary | ledger
  D5 params diff                 | noise from wording edits              | Y       | fixture   | separate W count     | stderr
  D10 structural checks          | overlay/scope drift, dup toolName     | Y       | fixture   | E_OVERLAY            | stderr
  D10 render diff                | whitespace-only drift                 | Y       | fixture   | diff + command       | stderr
  D12 API                        | 401/404/429/network                   | Y       | fixture   | E_* + request-id     | stderr
  D12 redaction                  | key in error output                   | Y       | fixture   | never                | —
  worktree cleanup               | killed mid-build                      | Y       | fixture   | prune on next run    | stderr
  upstream build scripts         | malicious build.rs                    | partial | manual    | runbook skim step    | —
```
**0 critical gaps** (every row has rescue or a visible error; the build-script row is an
accepted residual with a manual step, not silent).

#### Worktree parallelization strategy

| Step | Modules touched | Depends on |
|---|---|---|
| A. Extract + lib | `scripts/`, `scripts/lib/`, `docs/generated/` | — |
| B. Spec + overlay | `spec/`, `docs/cad-catalogue.overlay.json`, `docs/cad-api.md` | A (scope block) |
| C. Guide + ledger | `docs/solidcraft-porting-guide.md`, `docs/solidcraft-port-ledger.*`, README | A |
| D. Investigation | `docs/solidcraft-investigation.md` | A (registry diff) |
| E. Sync + checker + tests + CI | `scripts/`, `scripts/tests/`, `.github/` | A, B, C |
| F. Count + design note + legal | `scripts/count-tool-tokens.ts`, `docs/design.md`, `NOTICE`, `ATTRIBUTION.md` | B |

Parallel lanes: `Lane 1: A → E (shared scripts/)`; `Lane 2: B → F (spec/, docs/cad-*)`;
`Lane 3: C and D (docs/, after A)`. Execution order: launch A; then B, C, D in parallel; then
E and F. Conflict flags: `scripts/lib/errors.sh` is touched by A and E (sequence them);
`docs/solidcraft-porting-guide.md` §13 is touched by C and E's error reference (coordinate).
**3 lanes, 4 parallel steps / 2 sequential.**

## Implementation Tasks (Eng)
Synthesized from this review's findings. Each task derives from a specific finding above.

- [ ] **T18 (P1, human: ~2d / CC: ~45min)** — tests — `scripts/tests/` fixtures: fake `--repo` with stub `solidcraft-cli`, the 31 fixture paths in the Section 3 diagram, `scripts/test.sh --integration` lane for the 4 cargo paths
  - Surfaced by: Section 3; native N12; Codex C11
  - Files: `scripts/tests/*`, `scripts/test.sh`
  - Verify: `scripts/test.sh` green without cargo or network; `--integration` green with the real checkout
- [ ] **T19 (P1, human: ~1d / CC: ~30min)** — spec — Catalogue overlay `docs/cad-catalogue.overlay.json` (canonicalId, toolName, effects, batchable, supportedVariants, rejectedModes, dependencies, schemas for the example path), `operationId` + `get_operation`, `EvaluationFailed`, `sideEffects` enum, batch `$ref` rules in the spec and prose
  - Surfaced by: Codex C1–C3, C5, C6; native N6, N8
  - Files: `docs/cad-catalogue.overlay.json`, `spec/cad-api.ts`, `docs/cad-api.md`
  - Verify: `bun run check`; D10 overlay set checks pass; the example batch validates and a forward `$ref` fixture fails
- [ ] **T20 (P1, human: ~1d / CC: ~20min)** — scripts — D8 `--out/--publish/--cli-package/--features-md`, `manifest.json`, `rust-version` read, `--locked --offline`, type closure with serde defaults, `E_BUILD`/`E_ENUM_PARSE`
  - Surfaced by: native N1–N3, N11; Codex C9, C10
  - Files: `scripts/solidcraft-extract.sh`, `scripts/lib/parse_feature_kinds.py`
  - Verify: extract at the pin and at `v0.2.0` into temp dirs; manifest SHAs match; counts 393/71 at the pin
- [ ] **T21 (P1, human: ~1d / CC: ~20min)** — scripts — D5 per-unit baseline, `pending[]`, tokenised params diff, exit codes, head-side temp extraction
  - Surfaced by: Codex C8; native N9
  - Files: `scripts/solidcraft-sync.sh`, `docs/solidcraft-port-ledger.json`
  - Verify: pin-advance fixture keeps the pending event visible; wording-only change counted separately
- [ ] **T22 (P2, human: ~4h / CC: ~15min)** — scripts — D10 start boundary, extension reject, overlay/manifest/discipline/code-set checks
  - Surfaced by: native N4, N13, N14; Codex C11
  - Files: `scripts/check-port-docs.sh`
  - Verify: `sketch.rs` not matched; duplicate `toolName` fixture fails with `E_OVERLAY`
- [ ] **T23 (P2, human: ~3h / CC: ~15min)** — docs — Guide: rollback/head mismatch in the cheat sheet, immutable imported assets, referenced types in §9, runbook skim step and `pending[]`, §6.15 scenario cases, §6.16 tags `unresolved`; README versions
  - Surfaced by: Codex C4, C7, C9, C12; native N10, N11
  - Files: `docs/solidcraft-porting-guide.md`, `README.md`
  - Verify: D10 passes; the scenario lists the two new cases
- [ ] **T24 (P2, human: ~2h / CC: ~10min)** — build — D14 `package.json` + `bun.lock`; `bun run check`; `.github/workflows/docs-check.yml` runs `bun install --frozen-lockfile` then `scripts/test.sh`
  - Surfaced by: Scope Challenge finding 1; Section 1 distribution
  - Files: `package.json`, `bun.lock`, `.github/workflows/docs-check.yml`
  - Verify: CI green on the PR

_No new tasks from Section 4 (performance)._

#### Completion summary (Eng)

- Step 0: Scope Challenge — scope accepted as-is (structure: original arrangement, taste d6)
- Reality rows: 7/7 applicable rows emitted (`PLAN_REALITY: phase=eng rows=7/7 verdict=complete`), 1 unverified premise (P12 clean-room)
- Architecture Review: 1 issue found (overlay drift, accepted limit)
- Code Quality Review: 1 issue found (python floor, accepted)
- Test Review: diagram produced, 36 gaps identified, all planned (T18, T9)
- Performance Review: 0 issues found
- NOT in scope: written (Phase 1 section stands; Eng adds nothing deferred)
- What already exists: written (Phase 1 §0B plus the Scope Challenge table)
- TODOS.md updates: 0 new items proposed by Eng (4 collected from prior phases already in `TODOS.md`)
- Failure modes: 0 critical gaps flagged
- Unresolved decisions: 0 in this review (UC1–UC5 are owner questions from Phase 1, carried to the gate)
- Outside voice: codex (gpt-6-astra), completed, 12 findings, all accepted
- Parallelization: 3 lanes, 4 parallel / 2 sequential
- Lake Score: N/A (no Completeness-scored questions in Eng; all choices were mechanical or taste)

<!-- AUTONOMOUS DECISION LOG -->
### Phase 4: Final Approval Gate (2026-10-19)

Presented as a prose brief (Conductor session). Owner reply at gate_rev 1: all recommended
except uc4 (a human-usable CAD app first, for human testing, before any AI workflow) and
"keep NuoCAD prose" (uc5a, already the recommendation). The uc4 answer matched no listed
option, so it was added as uc4c in the owner's words at gate_rev 2 and the reply parsed as
`rec`: uc1b, uc2b, uc3a, uc4c, uc5a, d1a, d2a (superseded by uc2b), d3a, d4a, d5a, d6a, p1a.
All twelve decisions are `approved` in `.gstack/tmp/autoplan/decisions.jsonl`. The three
direction changes (uc1b, uc2b, uc4c) were applied to §1, §3, §6.8, §6.16, §7, §8, §10, §11,
§12 and §13 of the Implementation plan after the gate, as owner decisions, without an Eng
re-run: they change ordering and sequencing (a pilot before the contract, planegcs before the
LM port, the app before the rib workflow), not the contracts, scripts or fixtures the Eng
voices reviewed. The Eng re-run the B2 rule asks for is available on request.

## Decision Audit Trail

| # | Phase | Decision | Classification | Principle | Rationale | Rejected |
|---|-------|----------|----------------|-----------|-----------|----------|
| 1 | CEO | Use `docs/design.md` as the design doc; skip the /office-hours offer | Mechanical | P6 | An /office-hours doc exists in the repo; gstack's finder only looks in its own state dir | Run /office-hours again |
| 2 | CEO | Mode SELECTIVE EXPANSION | Mechanical | override | autoplan CEO override | other modes |
| 3 | CEO | ROW-1 approach A (guide + interface + ledger + sync) | Mechanical | P1 | Owner's stated ordering; most complete option inside it | B (report + interface), C (A + pilot) |
| 4 | CEO | ROW-2 hybrid MCP exposure | Taste → gate | P1, P5 | Typed schemas close solidcraft's unvalidated-params gap; `execute`/`batch` keep the long tail | execute-only |
| 5 | CEO | ROW-3 port solidcraft's LM solver first | Taste → gate | P1 | MIT, same behaviour as the ported UX, drops the LGPL dependency | planegcs first |
| 6 | CEO | ROW-4 role vocabulary inside NuoCAD ids | Taste → gate | P5 | Keeps "ask, don't guess"; roles are the portable part | lineage strings wholesale |
| 7 | CEO | ROW-5 degrees at the boundary | Mechanical | P4 | design.md already decided | radians |
| 8 | CEO | Add D8 extract script | Mechanical | P2 | In radius, S, makes tables regenerable | hand-written tables |
| 9 | CEO | Defer pilot slice to TODOS | Mechanical | P3 | Outside radius; owner ordering | add now |
| 10 | CEO | Add D9 thin sync skill | Mechanical | P2 | < 5 files, agent-consumed | follow-up |
| 11 | CEO | Add token-budget measurement to D3 | Mechanical | P1 | Decides ROW-2 with a number | estimate |
| 12 | CEO | Reject "adapt traps list" as duplicate | Mechanical | P4 | Already §6.12 | — |
| 13 | CEO | Defer upstream issues to TODOS | Mechanical | P3 | Outward-facing | file now |
| 14 | CEO | Defer attribution checker | Mechanical | P5 | No ported file yet | add now |
| 15 | CEO | Add control-protocol lessons to D2 §12 | Mechanical | P1 | Owner asked for MCP and CLI lessons | omit |
| 16 | CEO | Ledger JSON + rendered markdown | Mechanical | P2 | D5 needs machine-readable input | markdown only |
| 17 | CEO | Add three side-by-side examples, cheat sheet, first-ten-minutes | Mechanical | P2 | Delight items, S each | omit |
| 18 | CEO | Add D10 checker script and D11 TODOS.md | Mechanical | P1 | Verification must rerun; deferrals need a home | manual checks |
| 19 | CEO | Spec review launch 1: apply all 13 findings (registry count from `solidcraft-cli commands`, D4 renderer, camera degrees, `messages.count_tokens`, Units off the gate list, five inconsistencies enumerated, effort D1–D11, §6.10 wording, D5/D8 flags + worktree, rename detection, generated tables linked, TODOS.md exists, D9 no logic) | Mechanical | P1, P5 | Each is a factual correction or a completeness gap inside accepted scope | leave as drafted |
| 20 | CEO | Spec review launch 2: apply all 10 findings (scope block + renames map in the ledger JSON, D12 token-count script, `source: null` for constant-registered ids, hybrid wording in §10, D5 `--head`, D10 id grammar + allowlist and no solidcraft rebuild, catalogue type in D3 / data in D8) | Mechanical | P1, P5, P2 (D12 is S and in radius) | Each closes a gap the reviewer could show; D12 is the only new file | leave as drafted |
| 21 | CEO | Owner note mid-review (possible rename to pushatoms.ai, broader physical-products framing): keep product name out of every identifier in D2/D3; raise the framing at the gate, do not decide it | Mechanical (mitigation); framing → gate | P5, P6 | A rename must not become an API break; scope changes are the owner's call | rename now / ignore |
| 22 | CEO | Spec review launch 3 (cap): apply B1–B3 and N1–N9 (featureKinds + status enum in the scope block, `ops.face/expr/model/doc` namespaces, D8 `--render`, D5 tolerates `source: null`, no alias tools, effort D1–D12, segment grammar with boundary, model id constant, allowlist path, scope block authored in 1b, "expected" wording) | Mechanical | P1, P5 | All are line-level corrections inside accepted scope; no re-review at the cap, fixes verified by readback | leave as drafted |
| 23 | CEO | Dual voices: accept additive findings (D1 build-vs-wrap + competitive pages + registry diff, D2 §6.15 feasibility/acceptance scenario, §6.16 workflow-ordered roadmap, DXF in scope, `upstreamId`, four risk rows); queue UC1–UC5 for the gate; defer the exposure eval to TODOS | Mechanical (additive) + User Challenges (never auto-decided) | P1, P6 | Both voices agree on four structure changes to the owner's direction; the owner decides at the gate | auto-deciding the UCs |
| 24 | DX | Persona: AI agent primary, solo contributor secondary; product type Library/SDK + skill + scripts + docs; target Competitive on the contributor clock; magical moment = side-by-side examples + green test.sh; DX-1..DX-3 approved, DX-4 declined | Mechanical | P6, P5, P1 | Plan names the agent as primary user; fixes are in radius and small | DX EXPANSION vehicles |
| 25 | DX | Accept all 25 native and 7 Codex DX findings as plan-text fixes inside POLISH scope (error contract fields and codes, output contracts, pinned toolchain, README D13, complete example, four failure outcomes, params diff on pin move, temp-dir rendering, fragment links); Codex's CAP4 title reclassified as a channel finding | Mechanical | P1, P5 | Every item is a specification gap on a path the plan introduces; none adds a product surface | leave gaps for implementation |
| 26 | ENG | Scope Challenge: structure = original arrangement (separate scripts + shared lib) over one subcommand script; three corrections applied before the Eng checkpoint (D14 package manifest for the SDK/tsc/ajv, worktree `--detach` + prune, shared `errors.sh`); §7 error list fixed | Mechanical (corrections) + Taste d6 (structure) | P1, P5 | D12 could not run without a manifest; the rest are standard-practice corrections | subcommand script |
| 27 | ENG | Dual voices: accept all 14 native and 12 Codex findings as contract and tooling text inside accepted scope (idempotency key, batch boundary and $ref, overlay, capability-level scope, immutable imports, per-unit baseline + pending events, --out/--publish/manifest, structural D10 checks, negative fixtures, EvaluationFailed, expected_revision required again, rollback/head mismatch recorded, v0.2.0 diff) | Mechanical | P1, P5 | Every item is a gap in a contract the plan introduces; both voices converge on the structural ones | leave to implementation |
| 28 | ENG | Close-packet verification: align layer map, §7, step 3, effort (D1–D14, 3 weeks), D1 row and risk (v0.2.0) and §6.4 with the amended D3 contract | Mechanical | P5 | Internal consistency of the final plan | leave for implementation |
| 29 | GATE | Owner decisions at the Final Approval Gate: uc1b pilot slice before the contract, uc2b planegcs first, uc3a continuous reconciliation, uc4c human-usable app before any AI workflow (owner's own option), uc5a keep NuoCAD prose; d1a–d6a taken; applied to the Implementation plan as owner decisions | Owner (never auto-decided) | P6 | The owner holds the product context: human testing before AI workflows, pilot before paper | Eng re-run before applying |
| 30 | IMPL | D1 and D8 written 2026-10-19 against the new pin `f9342aa8` (owner pulled upstream to latest during implementation); registry 396 ids (393 at `b685b730`); the v0.2.0 → pin diff (1 rename, 84 added, 0 variants removed, 14 variants with additive fields) confirms id-keyed tracking; D8 resolves every id's source line, so the planned `source: null` tolerance in D10 stays as a rule but has no instance at the pin | Mechanical | P1 | Implementation fact, recorded for the ledger's scope step | – |
| 31 | IMPL | Step 1b tail and step 2 done 2026-10-19: ledger `scope` block (167 of 396 ids, 35 of 71 feature kinds) + JSON schema validated with ajv; D7 `NOTICE`/`ATTRIBUTION.md` (+ `LICENSE`), D13 `README.md`, D14 `package.json`/`bun.lock` (typescript 7.0.2, ajv 8.20.0, tsx 4.23.15, @anthropic-ai/sdk 0.135.0), D2 §2 Legal; §4 counts replaced by measured ones | Mechanical | P1 | Implementation fact | – |
| 32 | IMPL | Step 3a pilot slice done 2026-10-19: `src/` (kernel seam over replicad/OCCT, sketch model + planegcs behind `SketchSolver`, append-only log with `revision`/`head`/`operationId`, dependency-ordered replay with memo, typed errors, six `CadOps` methods + amend/retract/resolve/undo/redo/get_state/get_operation); `tests/pilot.test.ts`: oracle cases 01, 06, 07 to 1e-9 and the reduced §6.15 scenario (role-bound edges, parameter edit replays, orphan conflict repaired by rebind to a later producer, committed evaluation failure, stale revision, idempotent retry, undo/redo), 8/8 green in ≈0.4 s; lessons written into D2 §0, §6, §7, §15; first 12 ledger rows `ported`; two findings: memo keys must hash producer content under the producer's id, and replay must defer a consumer until its declared producers ran | Mechanical | P1 | Gate decision uc1b | – |
| 33 | IMPL | Steps 3–8 done 2026-10-19: D3 (spec, overlay with 7 authored schemas, generator, examples on three surfaces); D2 all sixteen sections; D4 205 rows (12 ported) + render; D5 sync with per-unit baselines, tokenised params diff, pending events; D9 skill; D12 counter (dry run only: no API key in the session; count pending); D10 checker with 13 error codes + `scripts/test.sh` + 35 negative fixtures over a fake checkout with a stub CLI (`--cli-bin` hook added to D8); CI workflow; D6 design.md note; cross-check = `scripts/test.sh --all` green. Deviations: D8 gained `--cli-bin`/`--out`-only fixture mode; the sync prints a report whenever the window has commits (nothing when nothing moved); the symmetric-extent convention (per side vs upstream's total) is a recorded pending compatibility decision in the overlay note | Mechanical | P1 | Plan steps executed; verification per §9 | – |

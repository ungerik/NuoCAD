# solidcraft investigation

Deliverable D1 of `docs/plans/2026-10-18-solidcraft-port-plan.md`. Written 2026-10-19 against
`~/Projects/solidcraft` at commit `f9342aa8b6346716f67b43a993e9026d3084142e` (2026-10-19
00:38 -0400, workspace version 0.16.2), which is the pin the ledger starts from. The review of
the plan ran against `b685b730` (2026-10-18); the owner pulled upstream to latest before
implementation began, so every receipt below was re-read at `f9342aa8`.

Every claim carries a receipt `path:line` relative to the solidcraft repo root, or the command
whose output it quotes. Numbers marked **[measured]** were produced by a command in this session;
**[stated]** quotes an upstream document; **[counted]** is my own count over the sources.
Nothing here was built except `solidcraft-cli` (for the registry extraction, §19).

The generated companions are `docs/generated/solidcraft-commands.json`,
`solidcraft-features.json`, `solidcraft-command-map.md`, `solidcraft-features.md` and
`manifest.json`, produced by `scripts/solidcraft-extract.sh` (deliverable D8).

## 1. Licence

- `LICENSE-MIT` opens "MIT License" with "Copyright (c) 2026 SolidCraft contributors"
  (`LICENSE-MIT:1,3`); `LICENSE-APACHE` is the Apache 2.0 text (`LICENSE-APACHE:1-2`). The
  workspace declares `license = "MIT OR Apache-2.0"` (`Cargo.toml:10`; not so the workspace in `solidcore/`, which is
  Apache-2.0 alone: porting guide §2.1, corrected 2026-12-27) and every crate inherits
  it (`crates/kernel/Cargo.toml:6`). Both licence texts were themselves taken from CADCraft
  (`ATTRIBUTION.md:427`).
- NuoCAD takes the code under the MIT option. Obligation: keep the copyright and permission
  notice with any substantial copy, and record adapted files. solidcraft's own practice is a
  33-line `NOTICE` (`NOTICE:2-4`) plus `ATTRIBUTION.md` (488 lines) whose `## Files` table every
  non-code asset must appear in, enforced by `cargo xtask assets` (`ATTRIBUTION.md:3-5`;
  `xtask/src/assets.rs:73-74`). NuoCAD's `NOTICE` and `ATTRIBUTION.md` (D7) mirror that.
- The kernel is the only crate that depends on truck (`crates/kernel/Cargo.toml:17-21`;
  `Cargo.toml:44-49`), five of whose crates are vendored and patched under `vendor/`
  (`Cargo.toml:139-144`; `ATTRIBUTION.md:467-475`), all Apache-2.0. Not ported: NuoCAD's kernel
  is replicad/OCCT.
- Fonts are SIL OFL 1.1 (`ATTRIBUTION.md:48-49`); not needed.
- FreeCAD is run as a separate program (`freecadcmd`) to produce oracle values and is never
  linked, vendored or read (`tools/freecad-oracle/README.md:9-17`; `tools/freecad-oracle/run.sh:42,46`;
  `CLAUDE.md:64-67`). FreeCAD *files* are read through cadmpeg, an Apache-2.0 crate, in native
  builds only (`ATTRIBUTION.md:451-459`). Nothing LGPL is linked anywhere in the workspace.
- The no-Autodesk-assets policy is mandatory and broad: "no Autodesk iconography, images, artwork,
  fonts, templates, materials or help text … Screenshots of Autodesk software are never committed"
  (`ATTRIBUTION.md:7-9`); the agent rules extend it to any commercial CAD product and forbid
  driving Fusion, SolidWorks or Onshape for test data (`CLAUDE.md:61-73`; `AGENTS.md:60`). NuoCAD
  inherits the idiom and the policy.
- Housekeeping upstream has not kept up: `NOTICE:13` says only truck-shapeops is vendored while
  five crates plus egui-wgpu are (`ATTRIBUTION.md:467-477`), and the README's licence badge links a
  `LICENSE` file that does not exist (`README.md:37`).

**Verdict: usable.** Data (ids, parameter names, recipes, expected numbers) carries no
obligation beyond honesty; adapted code (solver maths, naming composition) goes into
`ATTRIBUTION.md` with upstream path and commit.

## 2. Workspace layering

Thirteen crates, three apps and `xtask` (`Cargo.toml:3,5`), with a layer check in
`cargo xtask layers` that allows dependencies only on strictly lower layers
(`xtask/src/layers.rs:37-60,131-132`):

| Layer | Crate | Lines [measured, `wc -l` of `src/**/*.rs`] | Purpose (its `Cargo.toml:3`) |
|---|---|---|---|
| L0 | geom | 14,037 | vectors, planes, frames, meshes |
| L0 | space-mouse | 831 | 3D mouse HID |
| L1 | sketch | 21,598 | sketch model, constraints, LM solver, profiles |
| L1 | kernel | 85,353 | B-rep boundary over truck; no truck type in its API (`crates/kernel/src/lib.rs:5-8`) |
| L1 | render | 7,757 | CPU view math, headless picture description, small rasteriser; no GPU dependency |
| L2 | doc | 45,157 | parameters, timeline, incremental evaluation |
| L3 | io | 10,762 | JSON designs, STL/OBJ/STEP/IGES/3MF/glTF, FreeCAD/Rhino import |
| L4 | engine | 89,036 | session, command registry, undo/redo, selection |
| L5 | gpu | 4,117 | wgpu pipelines, offscreen capture |
| L5 | mcp | 2,829 | MCP server over stdio |
| L5 | ui-egui | 97,660 | egui + wgpu front end, "a thin shell over `Session`" (`crates/ui-egui/src/lib.rs:1-4`) |
| – | derive | 282 | `#[derive(Walk)]` proc macro |
| – | threedx-client | 301 | macOS 3DxWare client |
| app | solidcraft | 3,073 | desktop |
| app | solidcraft-cli | 2,585 | headless CLI, MCP host |
| app | solidcraft-web | 1,569 | browser (eframe, WebGPU with WebGL2 fallback) |
| vendored | truck-*, matext4cgmath, egui-wgpu | 31,588 | patched third-party |

Total in-repo Rust: about 385k lines [measured], plus 31.6k vendored.

Edges that matter for a port (`crates/*/Cargo.toml`, confirmed by `cargo tree --offline`):
`sketch → geom`; `kernel → geom` only; `doc → geom, sketch, kernel, render, derive`;
`io → geom, kernel, doc`; `engine → geom, sketch, kernel, doc, io, render`; `mcp → engine`
(gpu dev-only); `ui-egui → engine, gpu`. Neither `engine` nor `doc` depends on `gpu` or
`ui-egui`; both depend on `render`, which is CPU-only view math (`crates/render/src/lib.rs:1-3`).
So the non-UI stack `geom + sketch + kernel + render + doc + io + engine + mcp` is separable
from the UI, which §17 relies on.

## 3. Command engine

- `CommandSpec { id, label, tab, panel, icon, shortcut, params, enabled, run, undoable, live,
  reads_model, planned }` (`crates/engine/src/cmd/mod.rs:97-120`); `new(id, label, run)` defaults
  `enabled: always`, `undoable: true`, `reads_model: true`, `planned: None` (`:123-139`), builders
  `planned/live/doc_only/at/icon/key/params/enabled/noundo` (`:141-179`).
- `params` is a one-line documentation string, not a schema (`:107-108`). It is the only
  parameter contract agents see, and tests pin that the doc lists working keys
  (`crates/engine/src/tests.rs:3325-3360`).
- The registry is the concatenation of each module's `COMMANDS` slice "in toolbar order"
  (`:232-283`); lookup is exact, then case-insensitive (`:285-288`); ids are unique by test
  (`crates/engine/src/tests.rs:858-864`).
- **396 commands at the pin [measured, `solidcraft-cli commands | jq length`]**, 1 planned
  (`surface.fillet`, `planned!("surface.fillet", "Surface Fillet", "769")`,
  `crates/engine/src/cmd/surface.rs:83`; macro `mod.rs:12-21`). 393 are literal
  `CommandSpec::new("…")`, two register through `const CMD: &str` (`inspect.silhouette`,
  `crates/engine/src/cmd/silhouette.rs:11,15`; `file.export_view_dxf`, `view_dxf.rs:19-20`), one
  through the macro. A grep for `CommandSpec::new("` therefore undercounts by three; D8 takes the
  registry from the CLI and indexes all three forms, so every id has a source line in
  `solidcraft-commands.json` (manifest `sourceNullCount: 0`). `component.paste_new` also declares
  a `CMD` constant but registers with a literal (`component_clone.rs:10`; `component.rs:55`).
- `Session::execute(&mut self, id, params) -> Result<Value>` (`crates/engine/src/lib.rs:662`):
  unknown id → `UnknownCommand` (`:663`); `enabled` gate → `Disabled(id, why)` (`:670`); the
  command runs under `catch_unwind`, a panic becomes `Internal` (`:688-699`); the undo snapshot is
  pushed only when the command is undoable and the document changed (`:720-730`); on error the
  document is restored (`:739-747`). Toolbar, dialogs, scripts, CLI, control channel, browser
  API and MCP all end here (`crates/engine/Cargo.toml:3`; `CLAUDE.md:74-78`).
- `enabled: fn(&Session) -> Result<(), String>` (`mod.rs:95`); `info()` turns it into
  `enabled: bool` plus `disabled_reason` (`:186-199`). Stock predicates: `always`, `in_sketch`,
  `not_in_sketch` (`:218-230`). The CLI's `commands` output evaluates `enabled` against
  `Session::default()`, so 100 of 396 show `false` [measured] (every sketch-only command, for
  example): it is a snapshot of one state, not a precondition table.
- `CommandInfo` (the JSON the CLI prints) has `id, label, tab, panel, icon, shortcut, params,
  enabled, disabled_reason, planned` (`mod.rs:203-216`); `planned` is omitted unless set.
- Scripts: a JSON array of `{command, params}` or an object with `commands`
  (`crates/engine/src/lib.rs:961-995`); `id` is accepted for `command`; at most 100,000 steps.

## 4. Feature model

- `Feature { id: u64, name, suppressed, body_names, param_names, component, edge_refs,
  edge_names, face_names, participants, shell_piece_order, #[serde(flatten)] kind }`
  (`crates/doc/src/document.rs:2230-2269`).
- `pub enum FeatureKind` (`:523-1566`), `#[serde(tag = "type", rename_all = "snake_case")]`
  (`:522`), derives `Walk` (`:521`); **71 struct variants [measured by D8 and by hand]**, from
  `BodyTransfer` to `MeshImport`. The full list with fields, referenced types and serde defaults is
  `docs/generated/solidcraft-features.md`; 36 referenced types are defined in the same file, 19
  elsewhere (`AxisDef`, `BodyName`, `Expr`, `GeoRef`, `Mat`, `Plane`, `Sketch`, `SketchId`, `Vec3`, …);
  extractor version 1, which skipped the fields of one-line struct variants, found 35 and 17.
- `Document.features: Vec<Feature>` (`:2318,2335`) and `marker: Option<usize>`, "features at or
  after this index are rolled back (not evaluated)" (`:2336-2338`).
- Format: `pub const FORMAT: u32 = FORMATS.current()` (`crates/doc/src/format.rs:241`), computed
  as hand-written steps + 1 + folded dirs + (pending ? 1 : 0) (`:274-276`); at the pin that is
  21 + 1 + 5 (`v23`…`v27`) + 1 (three pending changes) = **28** [counted]. Formats 1→22 are
  hand-written JSON steps; everything after is one file per change under `src/format/v<N>/` or
  `pending/`, folded by `build.rs`; `Formats::upgrade` refuses newer files (`:226-234,292-320`).
  Twenty-seven format bumps in twelve days is the churn rate a port must plan for.
- Undo is whole-document snapshots behind `Arc` (`Snapshot { label, doc: Arc<Document>, … }`,
  `crates/engine/src/lib.rs:153-158`; `MAX_UNDO = 200`, `:336`; `doc_mut()` is `Arc::make_mut`,
  `:484-486`). `edit.undo`/`edit.redo` swap snapshots (`crates/engine/src/cmd/edit.rs:73-102`).
- Imported STEP is embedded as text in the feature: `Import { file, step: Arc<str>, components,
  skip }`, "The STEP text is kept in the design (it is the B-rep)" (`document.rs:1537-1553`); the
  design container moves it to a content-addressed `step_blob` (`docs/design-container.md:17`;
  `crates/io/src/design.rs:134,575`). This is the precedent for NuoCAD's immutable imported
  assets (guide §3).

## 5. Evaluation

- `Model::evaluate` replays `doc.features` in order, "reusing results up to the first changed
  feature" (`crates/doc/src/eval.rs:1193-1213`). Each feature's fingerprint hashes the previous
  fingerprint, the rolled-back flag, the length unit, the feature JSON and its referenced
  parameter values (`:775-793`); the chain advances every feature (`:1217-1218`); prefix reuse
  stops at the first mismatch (`:1219-1231`).
- A content-addressed cache keyed by the feature's own inputs, a context digest, the incoming
  state digest and the feature id (`:993-1009`; `EvalCache`, 4,096 entries or 64 MiB, FIFO,
  `:627-680`) restores results after the prefix breaks.
- Failure: every feature runs inside `kernel::guard` (`:1329-1334`); on `Err` the message goes to
  `FeatureResult.error`, the state is not advanced, and the loop continues on the last good state
  (`:1343-1396`). Later features keep evaluating. A parameter error fails the features that use it
  (`:1327-1330`).
- The rollback marker is an evaluation cutoff: `rolled_back = i >= marker`; such features are
  pushed `skipped: true` and carry the state through unchanged (`:1203,1214,1232-1246`).
  `timeline.rollback` and `timeline.roll_to` set `doc.marker` (`crates/engine/src/cmd/edit.rs:44-46,505-520`).
  Amendments after the marker survive. This is the **known mismatch** with a NuoCAD `head`
  move, which hides later entries (guide §0 and §15).

## 6. Sketch model and solver

- Model (`crates/sketch/src/model.rs`): `SPoint { id, pos, fixed, link }` (`:46-56`);
  `CurveKind` tagged, six variants `Line, Circle, Arc, Ellipse, Spline, Conic` (`:58-85`);
  `Curve { id, kind, construction, reversed, link, centerline, fixed, infinite }` (`:150-177`);
  `ConstraintKind` with **32 variants [counted]** (`:183-344`) of which 14 carry a value and are
  dimensions (`is_dimension = value().is_some()`, `:346-369`); `Constraint { id, kind, param,
  driven, text }` (`:527-542`); `Sketch { points, curves, constraints, patterns, links, offsets,
  freeform_offsets, wires, counters, view }` (`:578-604`); limits 20,000 points and 40,000
  constraints (`:7-8`). Links: `Project | Include | Intersect | Text` over fifteen source kinds
  (`crates/sketch/src/link.rs:22-76,190-208`).
- Solver (`crates/sketch/src/solver.rs`, 2,430 lines): unknowns are point coordinates and circle
  radii, residuals in mm, the system is "split into connected components and each is solved with
  a damped Gauss–Newton (Levenberg–Marquardt) iteration on a dense Jacobian built from local
  central differences", small steps preferred, "the rank of the Jacobian gives the remaining
  degrees of freedom" (`:1-14`). Constants `MAX_ITERS 500`, `MAX_COMPONENT_VARS 4000`,
  `TOL 1e-9`, `ACCEPT 1e-6` (`:27-43`); λ from 1e-3 with ×10, /3, ×4 and a 1e12 cap (`:934-1010`);
  union-find components (`:1888-1905`); DOF = n − rank (`:2046-2094`); `SolveReport { dof,
  point_determined, curve_determined, redundant, failing, folded }` (`:54-81`); redundancy in
  `redundancy.rs` (`:1-25`, triggered when rows exceed rank, `solver.rs:2095-2096`). A
  constructive seed places points pinned by two loci exactly before iterating
  (`crates/sketch/src/lib.rs:1-15`; `construct.rs:1-12`, citing Owen 1991 and Fudos & Hoffmann 1997).
- Size: 40 files, 21,598 lines [measured]; the solver proper (`solver.rs`, `redundancy.rs`,
  `linalg.rs`, `union_find.rs`, `construct.rs`, `loci.rs`, `decompose.rs`) is about 5,600 lines,
  the rest is model, links, offsets, profiles, text, fonts and tests. Tests: 229 `#[test]` in the
  crate [counted] plus 304 in `crates/engine/src/cmd/sketch_*_tests.rs` [counted], and eight
  solver-focused oracle cases (`tests/oracle/19-l-bracket-constrained`, `20-slot-constrained`,
  `25-…`, `26-…`, `27-…`, `64-sketch-tangent-arc-chain`, `65-sketch-gear-tooth`, `66-sketch-linkage`).
- Gate decision uc2b: planegcs goes behind `SketchSolver` first; the model, the 32 constraint
  kinds, the DOF/redundancy report shape and the test corpus are ported; the LM numerics come
  later as a second implementation. Solver-dependent oracle values are tagged with their solver.

## 7. Naming

- Lineage names compose exact kernel history (`docs/book/src/dev/naming.md:28-51`;
  `crates/doc/src/naming.rs:1-16`): built faces `F<feature>:side:<curve>`, caps
  `start|top|bottom|end` (`lineage.rs:245,334,381,414-425`), box sides `±x/±y/±z`
  (`naming.rs:612`), imported `face:<k>` (`lineage.rs:408-410`), copies `<name>@F<pattern>.<i>`,
  shell cavities `F<f>:inner:<name>`, blends `F<f>:blend:<edge>` (`history_names.rs:214,218`),
  pieces `F2:top#[F2:side:l4,F4:side:l4]` with `#1`, `#2` when indistinguishable
  (`naming.rs:248,485`), edges `<face A>|<face B>` with `~k` for several edges between the same
  faces (`naming.rs:697,701`; parser `name_lookup.rs:159`).
- Lookup: exact name → the one face answering to it (merged, or the named piece) → the piece
  nearest the reference point, reported `split` → nothing, so the feature uses its recorded
  geometry and warns "face `{n}` no longer exists; using the face at the picked point"
  (`naming.md:69-78`; `name_lookup.rs:294-329`; `eval.rs:1294-1321`). Holes follow their face
  along the hole axis instead (`eval.rs:1286-1312`).
- Unverified names (found by geometry, not history) are flagged: `Names::unverified`
  (`history_names.rs:40,48`), `exact` exposed in `model.faces`
  (`crates/engine/src/cmd/inspect.rs:300`), and `FaceHit::note` "was found by geometry, not exact
  history; check it" (`name_lookup.rs:204-214`).
- `edge_points` refuses far picks: accepted when `d <= size * 0.05 + 1e-3`, else "no edge at
  […]: the nearest edge is … mm away" (#783) (`crates/engine/src/cmd/features.rs:938-975`).
- NuoCAD takes the role vocabulary inside `(stepId, index, role?)` and drops the geometric
  fallback: an unresolvable reference is a conflict (gate d3a). The vocabulary is provisional
  until the acceptance scenario (plan §6.15, guide §15) has run on OCCT, whose face decomposition differs from
  truck's.

## 8. Kernel boundary

- No trait. `crates/kernel/src/lib.rs:147-211` re-exports free functions over an opaque `Body`
  whose fields are `pub(crate)` and which wraps `Arc<truck_modeling::Solid>` plus an optional
  `History` (`body.rs:15-53`). "No truck type appears in the public API, so the kernel can be
  replaced" (`lib.rs:1-11`).
- Operations (definition sites): `extrude` `build.rs:192`, `extrude_tapered :1233`, `revolve :340`,
  `loft :1723`, `sweep :2027`, primitives `:548-614`, `sweep_path` `sweep_path.rs:517`,
  `boolean(a, b, BoolOp) -> Result<Option<Body>>` `ops.rs:564`, `transform :1818`,
  `split_by_plane :1845`, `fillet` `blend.rs:1840` (`fillet_max :1929`, `fillet_each :1995`),
  `chamfer :2076`, `shell` `polyhedron.rs:194`, `draft :248`, `offset_faces :760`, `split_faces`
  `splitface.rs:1083`, `split_body :1240`, `delete_faces` `delete_face.rs:60`, `stitch`
  `surfaces.rs:597`, `thicken :817`, `trim :1103`, `step_import` `step_in/mod.rs:1140`,
  `step_export` `step.rs:98`. Edges and faces are passed as points, not handles.
- `guard<T>(what, f)` catches panics into `KernelError::Internal` (`lib.rs:228-260`;
  `KernelError { Invalid, Failed, TooLarge, Internal }`, `:213-226`); it appears 187 times in
  non-test kernel code [counted].
- Replacement: CONTRIBUTING says the kernel "is being replaced by solidcore" (#1597) and sends
  speed work there (`CONTRIBUTING.md:351`); `docs/mutation-testing.md:3-7` repeats it. No solidcore
  dependency, flag or adapter exists at the pin; `ROADMAP.md:610-636` still describes truck and
  cites an ADR that is not in the repo. The boundary is the seam NuoCAD's `GeometryKernel`
  interface mirrors over replicad/OCCT.

## 9. MCP

- Fifteen hand-written tools in `tool_definitions()` (`crates/mcp/src/tools.rs:62-282`):
  `list_commands`, `execute`, `batch`, `inspect_design`, `measure`, `body_topology`,
  `set_parameter`, `screenshot`, `export`, `crash_reports`, `undo`, `redo`, `new_design`, `open`,
  `save`. Effect classes `ReadOnly | Edits | Replaces | Files` map to fixed
  `(readOnlyHint, destructiveHint, openWorldHint)` triples (`:27-47`), with the comment that
  auto-approving clients "must not be told less than the truth (#205)"; `idempotentHint` equals
  `readOnlyHint` (`:53`); a test pins the annotations (`crates/mcp/src/tests.rs:1445-1462`).
- `batch`: fast path sends one `engine.batch` to the app when it fits `MAX_LINE` minus 64 KiB
  (`tools.rs:504-525`); fallback path takes `edit.checkpoint` (or records the undo depth), runs
  steps, and on failure `edit.restore_checkpoint` or repeated `edit.undo` (`:443-488`); failure
  reply names `failed {index, command, error}`, `rolled_back`, `undone` (`:543-553`);
  `rollback: false` disables it (`:500,526`); `MAX_BATCH = 10_000` steps (`:13,497-499`) while
  the JSON-RPC layer caps 1,000 messages per line (`server.rs:25-26,103`).
- Two error layers: JSON-RPC `-32602` for an unknown tool, a missing or unknown argument, a wrong
  type or an enum mismatch at the tool level (`server.rs:21,152-157`; `tools.rs:297-332`); engine
  failures are `isError: true` text results (`tools.rs:334-361`; `docs/mcp.md:186-188`).
- Command params are **not** schema-validated: `execute` declares `params: {"type": "object"}`
  (`tools.rs:91`), batch steps only `command: string, params: object` (`:110`), and
  `Session::execute` has no generic check (`crates/engine/src/lib.rs:662-692`).
- Compact replies (`verbose: false`): `bodies` dropped when `created_bodies` is present; sketch
  `points/curves/constraints/dimensions` dropped when equal to the `created` copy (`tools.rs:600-616`).
- File scope: every `tools/call` runs inside `vfs::scoped` over the recovery folder, a private
  `0o700` scratch folder and each `--allow-path`; never the working or home folder by default
  (`server.rs:40-59,158-161`; `lib.rs:24-68`; CLI `--allow-any-path`, `apps/solidcraft-cli/src/main.rs:505-521`).
- No `structuredContent`, no `outputSchema` anywhere [counted: zero matches]; results are text
  blocks, screenshots an image block plus text (`tools.rs:340,623-626`).
- Transport: newline-delimited JSON-RPC 2.0 over stdio, protocol `2025-06-18` plus two older
  (`server.rs:15-16,67-90`); resources `solidcraft://design` and `solidcraft://commands`
  (`:163-180`); `MAX_LINE = 16 MiB` shared with the control server (`crates/engine/src/lib.rs:45-46`),
  bridged replies up to 64 MiB (`backend.rs:31-32`), screenshots up to 32 MiB (`tools.rs:15`).
- Not in the browser: `solidcraft-web` depends on engine and ui-egui only
  (`apps/solidcraft-web/Cargo.toml:16-33`); "does not register WebMCP tools or expose a network
  listener" (`docs/browser-api.md:34-35`).

## 10. Control protocol and browser API

- Per-launch token: 32 random bytes hex (`apps/solidcraft/src/control_server.rs:25-30`), written
  `0600` under `<data>/control/<port>.token` (`crates/engine/src/control_auth.rs:13-21,49-71`),
  required on the first request, constant-time compared (`control_server.rs:206-215`), attached by
  `Remote` to every request because a restarted app has a new one (`crates/mcp/src/backend.rs:175-178`).
- `allow_paths` per request, stripped before dispatch, no list means unconfined
  (`crates/ui-egui/src/control.rs:183-193,229-240`; `docs/control-protocol.md:62-69`).
- Timeouts: 60 s, 3600 s for `engine.batch` or a "patient" connection (`control_server.rs:163-171,244`);
  on timeout `{"ok": false, "running": true, "error": "timeout: … ask control.pending"}` (`:250-256`);
  `control.pending` returns `{pending: null}`, `{…, done: false}` or `{…, done: true, reply}` once
  (`:225-234`); any other method meanwhile is refused `busy: true` and not queued (`:235-237`).
- `Remote::call` retries a lost request once on a fresh connection for every method except
  `engine.batch`, which is never resent (`backend.rs:153-162,183-189`); the MCP crate never sends
  `control.pending` [counted: zero matches], so a timed-out single command surfaces as an error
  the agent must reconcile by inspection. Guide §12 writes NuoCAD's recipe for this
  (`get_operation`, else `get_state`, compare `revision`, resend only if unchanged).
- Requests run on the UI thread between frames: at most 64 per frame, 256 held while a file loads
  (`crates/ui-egui/src/lib.rs:1287,1450-1484`); `engine.batch` runs inside one request, hence one
  frame (#743) (`control.rs:125-131`). A person and an agent never race.
- Browser: `window.solidcraft.{request, execute, commands, inspect}` returning Promises over the
  same `ControlRequest` channel (`apps/solidcraft-web/src/api.rs:44-130`); 256 pending calls,
  16 MiB params (`:12-13`); replies polled once per frame (`main.rs:416-420`). A MessagePort agent
  bridge is designed, not built (`docs/web-runtime.md:25,78,140`).

## 11. CLI

- Subcommands (`apps/solidcraft-cli/src/main.rs:77-124`): `run`, `eval|inspect`, `script`,
  `snapshot`, `render`, `exec`, `gpu`, `commands`, `recipe`, `oracle`, `fuzz`, `fuzz-one`, `mcp`,
  `crashes {list, show, replay, dir, clear}`, `icon`, `licences`, hidden `save-stress`,
  `bench-edit`, `bench-open`, `bench-agent`.
- `commands` runs `engine.commands` on a fresh session and pretty-prints the array (`:86-90`;
  `crates/engine/src/cmd/inspect.rs:313-315`). This is D8's source of truth.
- Two input formats: scripts `{"commands": [{command, params}]}` and oracle recipes
  `{"features": [{op, …}]}`, told apart in `load()` (`main.rs:149-167`); recipes are translated by
  `recipe::to_script` (`recipe.rs:288-568`), which knows 30 feature ops (`sketch`, `extrude`,
  `combine`, `revolve`, patterns, sheet-metal ops, `loft`, `sweep` incl. the helix → `solid.coil`
  case, `hole`, `mirror`, `fillet` with chord/variable/spline, `chamfer`, …), six sketch entity
  types and sixteen constraint types. Two paths skip translation (`run --results/--timings`,
  `:244-253`; the positional script with `--in`, `:286`).

## 12. Tests worth taking as fixtures

- **Oracle:** 83 case folders [measured], each `recipe.json` + `expected.json`
  (`tests/oracle/01-box/`), "83 / 83 cases pass; sources: 62 analytic, 21 freecad"
  (`docs/oracle.md:12` [stated], confirmed by grep); `expected.json` carries `source`, `method`,
  `body_count`, `volume_mm3`, `area_mm2`, `center_of_mass`, `bbox`, `faces` and optional
  tolerances (`apps/solidcraft-cli/src/oracle.rs:108-136`). FreeCAD values are reused as numbers
  with their `source` kept; FreeCAD is not run.
- **Action matrix:** every action on every face, edge, vertex and body of 104 designs through
  the desktop's commands (`docs/action-matrix.md:3-5`); "30567 of 35576 actions pass (85.9%)",
  faces 60.9%, `face.draft_neutral` lowest at 27.5% (`docs/action-matrix.md:110,120,138` [stated;
  the Results section is hand-maintained, the test only prints the count,
  `apps/solidcraft-cli/tests/action_matrix.rs:1067`]); baseline `tests/action_matrix/baseline.json`
  is a ratchet (`action_matrix.rs:70,1023-1097`).
- **Robustness:** `tests/robustness/goldens.json` seeds 0–95, 83 ok and 13 failed [counted]; the
  1000-seed fuzz table reports clean 49.8% → 53.8%, failed 36.3% → 27.1% (`docs/robustness.md:127-128`).
- **Crash reports:** `crashes/<time>-<signature>/` with `report.json`, `design.solidcraft`,
  `replay.json` (`crates/engine/src/crash.rs:27-28,974-978`); `solidcraft-cli crashes replay <id>`
  re-runs the commands and compares the panic signature (`apps/solidcraft-cli/src/crashes.rs:54-101`).
  Design + replay as the regression test is the pattern to keep.
- **Hostile params:** `hostile_params_never_panic` crosses every registered id (except file
  writers) with every documented key and every hostile value (null, ±1e308, `"1/0"`,
  `"((((((((((1"`, empty arrays and objects), on a session with a box, an open sketch and a
  rectangle, and fails on any `Internal` (`crates/engine/src/tests.rs:672-854`); the MCP level has
  `hostile_arguments_never_panic` (`crates/mcp/src/tests.rs:418-487`).

## 13. Agent Skills

- Four skills: `solidcraft-modeling` (new parts), `solidcraft-editing` (change an existing design
  through its `dN` parameters), `solidcraft-checking` (errors solidcraft does not report, regression
  tests, designs in git), `solidcraft-mechanisms` (components, joints, motion) (`skills/*/SKILL.md:2-3`;
  `skills/README.md:7-12`).
- The discipline (`skills/README.md:14-18`): plan the part as numbers (parameters, placement,
  every pick point, expected volume and bounding box, `solidcraft-modeling/SKILL.md:16-20`); one
  `batch` per stage, risky steps alone, `verbose: false` in large designs (`:23-29`); `measure {}`
  after every stage, "Only a `measure` that matches the computed values counts" (`:47-50,70`);
  trap and red-flag tables (`reference.md:14,76,144`; `SKILL.md:62-70`).
- CI: a Rust test, `skills_name_only_real_tools_and_commands`, includes all seven skill files
  with `include_str!`, extracts backticked `name {…}` calls and `"command":"id"` strings, and
  checks dotted names against `list_commands` and snake_case names against the tool list; it
  requires more than 30 names (`crates/mcp/src/tests.rs:1173-1212`); the server instructions get
  the same check (`:1214-1226`). NuoCAD re-authors the discipline against its own tools and keeps
  this test shape.

## 14. Localisation and the UX command map

- English labels, tabs and panels are `&'static str` literals in `CommandSpec`
  (`mod.rs:97-103`); the UI translates them in reverse through an English-text → message-id table
  built from `assets/locales/en.json` (`crates/ui-egui/src/i18n.rs:95-103`), with guard tests that
  every label, tab and panel is in the catalogue (`:296-328`). Sixteen locales exist (`:34-71`).
  The registry is the command map; `en.json` is not needed for it.
- Tabs and panels at the pin [measured from D8's JSON]: SOLID 90 (ASSEMBLE 18, CONFIGURE 2,
  CONSTRUCT 19, CREATE 23, INSERT 3, INSPECT 3, MODIFY 20, POSITION 2); SKETCH 86 (CONSTRAINTS 15,
  CREATE 41, FINISH SKETCH 2, INSERT 5, INSPECT 9, MODIFY 11, PATTERN 3); SURFACE 20 (CREATE 10,
  INSPECT 1, MODIFY 9); SHEET METAL 9; PLASTIC 6; RENDER 2; MESH 1; 182 commands are not on the
  toolbar (dialogs, scripts, agents). Twenty-two commands have shortcuts (`L R C D X O T P E F H Q
  M J I A`, `Ctrl+Z/Y/N/O/S`, `Delete`). The full table is `docs/generated/solidcraft-command-map.md`.
- Fusion idiom: tab names SOLID / SKETCH / SURFACE / SHEET METAL / PLASTIC, panels CREATE /
  MODIFY / CONSTRUCT / INSPECT / ASSEMBLE, command names Press Pull, Hole, Thread, Shell, Rib,
  Boss, Lip, Snap Fit; a strict no-Autodesk-assets policy (§1). NuoCAD inherits the idiom and the
  policy; the React UI is written from the command map, never from egui code.

## 15. Churn and release cadence

- Repository created 2026-10-07; 1,569 commits by 2026-10-19 00:38 [measured,
  `git rev-list --count HEAD`]. Commits per day [measured]: 71, 222, 59, 95, 132, 170, 213, 141,
  147, 112, 110, 90 (10-07 to 10-18), so 90–220 on a working day. Between the review pin
  `b685b730` (10-18) and `f9342aa8` (10-19): 88 commits, 275 files, +18,378 −1,942 lines.
- Tags: v0.1.0 (10-09) to v0.10.0 (10-14), then nightlies only (v0.15.0-nightly on 10-18) while
  `Cargo.toml:8` says 0.16.2 [measured, `git tag --sort=creatordate`].
- File touches in the last seven days [measured]: ui-egui 1,836, engine 1,304, kernel 925, doc
  783, locales 506, oracle 374, icons 352, sketch 184, cli 175, io 124, mcp 86.
- Upstream was mostly written by Claude agents merging their own PRs on green CI
  (`CONTRIBUTING.md` per `docs/cad-landscape.md` §2); PR numbers passed #2660.
- What this means: a one-off port freezes at a commit upstream leaves behind by a thousand
  commits a week. Ids are the most stable thing (396 at the pin, see §19 for the diff), feature
  kinds next (71 both at `b685b730` and `f9342aa8`), file paths and line numbers least. The ledger
  keys units by id and kind for that reason.

## 16. Inconsistencies found, not to inherit

1. The `screenshot` tool description says "Headless: a CPU render of the model"
   (`crates/mcp/src/tools.rs:183`), the backend doc says "CPU rasterizer" (`backend.rs:215`), and
   the control docs say "headless CPU render" (`crates/ui-egui/src/control.rs:22-23`); the code
   draws on a headless GPU through the installed renderer and falls back to the CPU only without an
   adapter (`backend.rs:291-292`; `apps/solidcraft-cli/src/main.rs:394-404,505-506`;
   `crates/gpu/src/capture.rs:265-298`). `docs/mcp.md:152` has it right.
2. `Remote::call` retries a lost `engine.execute` once on a fresh connection and may apply it
   twice (`crates/mcp/src/backend.rs:183-189`); `engine.batch` is exempt (`:153-162`).
3. `execute` and `batch` params are not schema-validated (§9).
4. The modeling skill says edge picks snap to the nearest edge with no distance limit
   (`skills/solidcraft-modeling/SKILL.md:40`; `reference.md:76`) while `edge_points` refuses picks
   farther than 5% of the body diagonal (`crates/engine/src/cmd/features.rs:971-975`).
5. Two batch caps: 1,000 JSON-RPC messages per line (`server.rs:25-26`) vs 10,000 `batch` steps
   (`tools.rs:13`).
6. `NOTICE:13` lists one vendored crate; six are vendored (`ATTRIBUTION.md:467-477`). The README
   licence badge links a missing `LICENSE` file (`README.md:37`).
7. Repository URLs disagree: `Cargo.toml:13` and the git remote say `bherbruck/solidcraft`;
   README badges and `CONTRIBUTING.md:351` say `tangency-labs/solidcraft`.
   (Settled: the repository moved to `tangency-labs/solidcraft`, and the old address redirects there; checked
   2026-12-25. Upstream's `Cargo.toml` still names the old one.)
8. `cargo xtask i18n --add-missing` writes keys as `cmd.<dotted id>` (`xtask/src/i18n.rs:179`)
   while every existing key uses underscores (`assets/locales/en.json:325,609`); unconfirmed by
   running it.
9. Several tool description strings carry runs of spaces where a `\` line continuation seems
   missing (`tools.rs:186,191,193`; `backend.rs:115`); clients receive them verbatim.
10. The MCP layer never sends `control.pending`, so the 60 s timeout path the control protocol
    designs for is unreachable from MCP (`§10`).

Plus the measured quality floor: action matrix 85.9% (faces 60.9%), robustness 53.8% clean. The
guide requires a test before a port so none of this is ported silently. Items 1–5 and 10 are
candidates for upstream issues (`TODOS.md`).

## 17. Build versus wrap

The CEO voices asked whether NuoCAD should wrap solidcraft's engine (compiled to WASM) instead
of porting its vocabulary onto replicad/OCCT. Facts at the pin:

- **Separability.** The non-UI stack (`geom, sketch, kernel, render, doc, io, engine, mcp`) is
  about 277k lines [measured, §2] with no dependency on `gpu` or `ui-egui` (§2). `cargo xtask wasm`
  type-checks all of it for `wasm32-unknown-unknown` (`xtask/src/main.rs:342-363`), and
  `solidcraft-web` ships the whole app in the browser with trunk (`apps/solidcraft-web/Trunk.toml:1`;
  `.github/workflows/pages.yml:59`). So an engine-only WASM build is plausible; nobody has built one.
- **Size.** No measured artefact size exists in the repo; the only figure is a comment, "a real
  build compiles ~30 MB of wasm" (`xtask/src/web_offline_test.rs:64`), for the whole app with
  `wasm-opt="z"` (`apps/solidcraft-web/index.html:22`). replicad-opencascadejs 1.1.0 is 22.9 MB
  (`docs/design.md`, measured 2026-10-14). An engine-only solidcraft build would be in the same
  band; both are a browser load cost of the same order.
- **What is lost against OCCT.** truck is a young B-rep kernel: fillets, chamfers, shell, sew/heal
  and tessellation are solidcraft's own code (`docs/cad-landscape.md` §2), the action matrix passes
  85.9% with face actions at 60.9% (§12), the robustness run is 53.8% clean, and upstream itself is
  replacing truck with solidcore (#1597, §8) with no adapter yet. OCCT has three decades of
  booleans, fillets and STEP. Wrapping takes on truck's failure rate now and a kernel swap later.
- **Upstream appetite for a binding.** None found: no TypeScript, `.d.ts`, tsify, pyo3 or napi
  anywhere [counted]; the closest things are `window.solidcraft` (`docs/browser-api.md:3-12`) and
  a WIT plugin design, "Rust first", not built (`docs/plugins.md:3-17,135`). The browser design note
  routes future agent access through a MessagePort bridge and a `craft-libs` platform that is not in
  any `Cargo.toml` (`docs/web-runtime.md:1-9,78`).
- **What NuoCAD's layer would look like wrapped around `Session::execute`.** `Session` owns the
  document, undo stack and evaluated model (`crates/engine/src/lib.rs:153-211`); every mutation
  returns the reply fields NuoCAD wants (`feature`, `created_bodies`, …) but the state lives in
  solidcraft's `Vec<Feature>` plus snapshot undo (§4), not in an append-only log. A wrapper would
  have to: record each `execute` as a NuoCAD `op` entry with `intent`, `expected_revision` and
  `operationId`; replay by re-executing commands against a fresh `Session` (deterministic, because
  programmatic calls never open dialogs, §3); map `revision` to the op count and `head` to the
  undo depth; translate the rollback marker into a session cutoff (§5); and convert every angle
  (solidcraft is radians internally with bare numbers read as degrees, `docs/design.md`
  units). Entity ids would be lineage strings, so NuoCAD's `(stepId, index, role?)` becomes a
  parse of `F5:side:l1`, and the geometric fallback (§7) cannot be switched off without patching
  upstream. The assertion and evaluation layer (`docs/design.md`, "Assertions + tier 0-1
  evaluations on every replay") would sit outside the kernel either way.
- **Cost of tracking.** Wrapping tracks binary compatibility: 27 format bumps in twelve days (§4),
  a kernel replacement in flight, and a web runtime moving to an external platform. Porting
  tracks vocabulary: ids and feature kinds, which §19 measures as the slowest-moving layer.

Reading: wrap is the faster first demo and the slower first product. The gate kept continuous
reconciliation by port (uc3a); this page is the evidence it asked for, and the §19 diff is the
number that decides whether id-keyed tracking holds.

## 18. Competitive half-page

Who exposes CAD to agents today (receipts in `docs/cad-landscape.md`, 2026-10-14 survey):

- **Typed command surface over MCP:** solidcraft (`execute`, `batch`, `measure` over 396
  commands, stdio only, desktop-bound); Fusion Compute MCP (one `execute` over ~7,000 API
  endpoints, cloud beta); PartMode (AGPL, browser, replicad, hosted MCP with typed operations);
  FreeCAD MCP (runs Python). Pattern 4 in the survey.
- **Text → code → CAD:** Zoo/KCL, Onshape FeatureScript MCP, CADAM, earthtojake/text-to-cad
  (build123d, MIT, 20k stars), brepjs (TypeScript over OCCT WASM, with a verification CLI and MCP),
  FluidCAD (MIT, JavaScript, bundled MCP and skills). Pattern 3.
- **Vendor copilots and chatbots** inside the host CAD (Fusion Assistant, SOLIDWORKS LEO/AURA,
  Creo, Siemens, Onshape Advisor): commodity help, little agent access.

What upstream will plausibly ship in 90 days, from its own documents: the solidcore kernel
swap (#1597), an in-browser agent session over a MessagePort bridge (`docs/web-runtime.md:78`),
WIT plugins (`docs/plugins.md`), an agent chat panel over MCP on a gated endpoint
(`ROADMAP.md:251-256`), and more of the Fusion feature list (sheet metal, plastics, joints,
motion, drawings are already past 100 commands outside basic CAD). It will not plausibly ship an
intent log, a knowledge library, or assertion-gated export; nothing in its roadmap or design notes
points there.

The three things NuoCAD does that none of these do: (1) the document is an append-only log of
resolved operations with the author's `intent`, replayable without a model, with `expected_revision`
refusing stale writes; (2) engineering knowledge as executable, assertion-checked units that choose
*which* part to build (the survey finds no shipping system holding knowledge that way); (3)
"ask, don't guess": an unresolvable reference is a conflict with a structured resolution path, not
a nearest-face guess (BenchCAD: ~64% of nominally successful LLM edits silently corrupt unrelated
features, a figure not found in the paper on 2026-12-21; solidcraft's own fallback marks such hits "unverified" and continues).

First adopter and the outcome that earns adoption: the owner's own aircraft-rib workflow
(`docs/design.md`, `parts/aircraft/rib.solid-sheet.md`), and before it, per the gate's uc4c, a
person using the CAD app by hand and finding it trustworthy. The adoption outcome is a knowledge
unit changing an engineering decision, measured on replay; a porting guide and a command
catalogue are the floor under that, not the product. The rename under consideration
(`pushatoms.ai`, "AI-first software for physical products") widens the promise beyond CAD; it does
not change what the CAD op interface looks like, which is why no identifier carries the name.

## 19. Registry diff v0.2.0 → f9342aa8, and the extraction runs

Filled from two D8 runs; see the end of this file.

### Extraction runs [measured]

| Run | Source tree | Build | Result |
|---|---|---|---|
| `f9342aa8` (pin) | in place (clean checkout at the pin) | cold `cargo build --locked -p solidcraft-cli`: 2 min 13 s wall, 23 min user, into a shared `CARGO_TARGET_DIR` | 396 commands, 1 planned, 0 without a source line; 71 variants, 35 same-file types, 17 external (36 and 19 with extractor version 2); `docs/features.md` 396 rows; rust-version 1.95 |
| `f9342aa8` again | in place | cached: 1.3 s wall | identical; published to `docs/generated/` |
| `v0.2.0` (`5affff30`, 2026-10-11, the first tag after the 173-id rename `d10312b7`; v0.1.x still built `apps/solvecraft-cli` and had no `docs/features.md`) | throwaway detached worktree, removed and pruned on exit (`git worktree list` shows only the checkout afterwards) | `cargo build --locked --offline -p solvecraft-cli`: 38 s wall, 5 min 41 s user (dependencies cached in the shared target dir) | 313 commands, 0 planned, 0 without a source line; 55 variants; rust-version 1.90 |

### Registry diff v0.2.0 → f9342aa8 [measured, `comm` and `jq` over the two snapshots]

| What | v0.2.0 | f9342aa8 | Diff |
|---|---|---|---|
| Command ids | 313 | 396 | 312 common, **1 removed**, **84 added** |
| Removed id | `SurfaceSculpt` (label "Boundary Fill", SOLID › CREATE, `crates/engine/src/cmd/features_more.rs:14` at v0.2.0) | now `solid.boundary_fill` | one rename, visible only as remove + add: upstream keeps no alias table, which is why the ledger has a hand-maintained `renames` map |
| Added ids by namespace | | | surface 14, render 10, timeline 8, sketch 8, motion 5, material 5, joint 5, component 5, view 4, inspect 4, diagnostics 4, library 3, document 3, file 2, solid 1, sheet 1, parameters 1, mesh 1 |
| Added ids in the basic namespaces | | | 28 of 84: `sketch.copy/cut/paste/drag_end/infinite/loose_ends(.tie)/rectangle.rounded`, `solid.boundary_fill`, `timeline.add/export_script/group/ungroup/rename_group/move_many/move_to_group/reorder_many`, `inspect.clearance/compare/continuity/silhouette`, `parameters.move`, `file.export_view_dxf/slicers`, `view.ambient_occlusion/apply/graphics_preset/navigate` |
| `params` doc changed, common ids | | | 77 of 312: **62 type-level** (a `name:` or `name?:` key appeared or vanished), 15 wording-only |
| Type-level changes in the basic namespaces | | | 43 of 211 common basic ids, almost all additive (`sketch.create +flip`; `sketch.dimension +axes, if_redundant, scale_sketch`; `sketch.text +font, italic, align, …`; the five `sketch.constraint.*` gained a `y` form; `sketch.constraint.coincident` lost `a`) |
| `label`/`tab`/`panel` changed | | | 6 of 312 |
| `FeatureKind` variants | 55 | 71 | **0 removed, 16 added** (`MeshConvert`, `ReverseNormal`, `SheetPerforate`, `Unstitch`, twelve `Surface*`) |
| Variants whose field set changed | | | 14 of 55, all additive: `Extrude +thin`; `Fillet +fit, corner`; `Hole +at`; `Sweep +orientation, twist, scale, rails, rail_fit`; `Split +sketch, line`; `Mirror +placements`; `Move +copy`; `Import +skip`; `DeleteFace +heal`; `Patch +crown, continuity, points`; `Rib +normal`; `SheetConvert +bends`; `SheetFlange +corner_relief_shape, corner_relief`; `SurfaceExtend +mode, up_to, neighbours` |

Reading, for the gate's question "is id-keyed tracking viable": over eight days and about 1,300
commits, one id was renamed and none removed; no feature variant was removed and no field was
removed from a variant. The vocabulary grew (84 ids, 16 variants) and parameters gained optional
keys. Ids and variant names are stable enough to key the ledger on; the work a sync run produces is
the additive params diff on ported ids (43 of 211 basic ids in this window, about five per day),
which is exactly what D5 reports per unit and the guide's §13.3 triage absorbs. The one rename shows why
renames are recorded by hand.

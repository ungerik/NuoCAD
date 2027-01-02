# The CAD interface and its MCP mapping

Deliverable D3 of `docs/plans/2026-10-18-solidcraft-port-plan.md`. Status: **draft** (the first
implementation step may amend it with a dated note). The types are `spec/cad-api.ts`; the
catalogue data is `spec/cad-catalogue.generated.ts` and `docs/cad-catalogue.overlay.json`, both
produced or kept by `scripts/gen-catalogue.ts`; the method → tool table is
`docs/generated/cad-tools.md`. The pilot in `src/` implements the example path against these shapes
(`tests/pilot.test.ts`).

## 1. Catalogue-first

One catalogue is the source of truth. Its *type* is `CatalogueEntry` in the generated file; its
*data* is upstream's registry (`docs/generated/solidcraft-commands.json`, 1289 commands at the pin)
filtered by the ledger's `scope` block (606 ids), with the overlay on top. From it are derived:

- the `CommandId` union and `COMMAND_CATALOGUE` constant (generated);
- the `CadOps` namespaces: twenty-nine in-scope namespaces in the catalogue (`sketch`,
  `solid`, `surface`, `face`, `body`, `model`, `construct`, `parameters`, `expr`, `timeline`, `edit`, `select`,
  `selection`, `browser`, `view`, `inspect`, `file`, `doc`, `document`, `engine`, `component`,
  `occurrence`, `joint`, `material`, `mesh`, `canvas`, `assembly`, `appearance`, `measurement`; since 2026-12-04 the scope is one rule per namespace, porting
  guide §1, since 2026-12-18 `assembly` adds its three `assembly.intended_contact.*` ids alone, and since 2026-12-20
  `assembly.bom` too, with the bill of materials; `appearance` since 2026-12-20, extensions plan AP1; `material` is
  implemented since 2026-12-27; `measurement`, new upstream at `ca999a7d`, has no command here yet; `joint` adds its
  five `joint.*` ids since 2027-01-01; draft
  `spec/cad-api.ts` still lists the earlier 25 namespaces without `assembly`, `appearance`, `measurement` and `joint`), method name = upstream id
  camel-cased after the namespace
  (`sketch.rectangle.two_point` → `ops.sketch.rectangleTwoPoint`);
- the legacy per-command `toolName` per entry (`sketch_rectangle_two_point`) kept in the overlay for token-floor
  accounting (§6); the live MCP server exposes generic tools (`read`, `execute`, `batch`, …) rather than one tool per
  catalogue entry;
- the generic `execute(id, params, meta)` for every id without a typed method. The overlay's `paramsSchema`
  describes its params (`null` until its port unit authors it; upstream's prose `params` doc is documentation,
  never the contract). A registry command's params are checked against its schema, those of one implemented by hand
  by `src/ops/cadops.ts` ("Commands implemented by hand" below);
- the generic `read(id, params)` for the read-only commands of the registry;
- `batch(steps)` for batchable commands only.

`upstreamId` and `canonicalId` are separate fields so a later divergence is a mapping change, not a
rename. They are equal for every entry today, and the tooling still assumes it: `check-port-docs.sh`
checks a `canonicalId` against the upstream id union, and `gen-catalogue.ts` derives `method` and
`toolName` from the upstream id. The first divergence therefore also adds a canonical id union to the
generator and points both at it.

**The command registry** (`src/ops/commands/`, since 2026-11-21; `docs/plans/2026-11-21-agent-interface.md`): a
command defined there holds its id, effects, params and result schemas (built with `src/ops/schema.ts`, each param
saying what it means: a length, a sketch, a body), variants and the function that answers it. Its overlay fields
(`paramsSchema`, `resultSchema`, `effects`, `supportedVariants`, `rejectedModes`) are generated from the definition by
`scripts/gen-catalogue.ts` and marked `"registry": true`; a hand edit makes `--check` fail. `read(id, params)`
takes absent params (`undefined` or `null`) as `{}` for every read, and validates a definition's params against that
schema (a refusal is `BadParams` at the JSON pointer of the bad value) and resolves its references (a sketch by step id or name, the open sketch when absent; an unknown one is
`UnresolvedReference` listing the sketches on the path) before it runs, unless the definition keeps the checks it had
(`ownChecks`). Stage 1 seeded the registry with four reads (`sketch.inspect`, `sketch.solve`, `inspect.measure`,
`sketch.export_dxf`), which keep theirs until stage 2 unifies the refusals: `sketch.inspect` and `sketch.solve`
are #23's (no sketch open is `Disabled`, an unknown one `BadParams` at `/sketch`). The registry (`src/ops/commands/index.ts`)
now holds 211 definitions (107 `read-only`, 9 `file-io`, and 95 `mutating`, backing 188 `"registry": true` overlay entries);
the remaining mutating commands move there in stage 2.

**Commands implemented by hand** (every mutating command the registry does not hold yet) have their `summary`,
`paramsSchema`, `resultSchema`, `supportedVariants` and `rejectedModes` in the overlay. `gen-catalogue.ts` writes them to
`src/runtime/generated/command-docs.json`, which `list_commands` and `describe_command` answer from (2026-12-23), and
`--check` fails while that file is stale or a command lacks a summary or a schema. The schema describes the call and
`src/ops/cadops.ts` checks it: `tests/command-docs.test.ts` and `tests/command-docs-recorded.test.ts` fail when the two
part. What a schema excludes is refused on a call, except a null some commands read as the key left out and a word
`sketch.dimension` takes in another letter case. A check newer than the designs already saved is held against calls and
amends only, never against a loaded log (`givenParams` in `src/ops/parameters.ts`, `dimensionWordError` in `cadops.ts`).

**NuoCAD's own commands** (`solid.engrave`, 2026-12-13; `requirement.clearance`, `requirement.no_overlap` and
`requirement.rationale`, 2026-12-18; `file.import_body`, the step `file.insert_step` makes per body,
`file.import_mesh`, the step `file.insert_mesh` makes per mesh, `component.mirror.body`, the step
`component.mirror` makes per body of an opposite-hand mirror, `solid.split_piece`, the step `solid.split_body` makes per
new body (2026-12-25), `component.apply_link_update`, the registry command
that matches and applies new copies of linked STEP files in one undo step (2026-12-20), and
`sketch.insert_geometry`, many points, curves and geometric constraints under given ids in one step (2026-12-28), and the sketch commands that
take as a parameter what upstream has a command for each of, `sketch.line_type`, `sketch.circle.tangent`, `sketch.slot.arc`,
`sketch.spline.edit` and `sketch.group.edit` (2027-01-01)): ids
upstream does not have are not in the overlay. Mutating own commands not yet
in the registry carry their sentence, params JSON Schema and toolbar place in `src/ops/own-commands.ts`;
`describe_command` shows them (the guide, §4 rule 11). NuoCAD's own reads (`inspect.edges`, `inspect.gap`, `requirement.list`,
`sketch.sweep`, 2026-12-18; `sketch.picture`, 2026-12-20; `inspect.compare_designs`, 2026-12-25; `sketch.solver_report`, 2026-12-28; `inspect.failure_report`, `edit.try`, `timeline.results`, `timeline.compare_saved`, `component.positions` and `sketch.section_deviation`, 2027-01-01) are registry definitions in `src/ops/commands/` (marked `own: true` on `CommandDef` for
`inspect.edges`, `sketch.sweep`, `sketch.picture`, `sketch.solver_report`, `inspect.failure_report`, `edit.try`, `timeline.results`, `timeline.compare_saved`, `component.positions`, `sketch.section_deviation`, `inspect.compare_designs`, `component.apply_link_update`, `component.apply_position`, `component.delete_position` and the file commands
`doc.link` and `doc.open_link`), listed in `scripts/port-docs-allowlist.txt` and published straight from the registry. `sketch.sweep`
drives one driving dimension of a 2D sketch through `[from, to]` on a copy, starting each sample from the previous
solution and refining near failures (for planar linkages such as four-bars and over-centre retracts); it checks the
sketch's constraints only and does not detect bodies colliding or 3D motion.

The overlay also records, per command, `effects` (`read-only | mutating | file-io | external`),
`batchable` (mutating, and not a history, cutoff, camera or document-lifecycle command: `edit.*`,
`view.*` except `view.frame`, `view.save` and `view.delete` which change the design and are batchable, `file.new`, `timeline.roll_to`, `timeline.compute_all`), `supportedVariants` and `rejectedModes` (what the port covers and what
it refuses, stated so a client never discovers it by trial: `file.export` without URDF,
`file.insert_step` without IGES, FreeCAD or Rhino files, `file.insert_mesh` without OpenUSD files, `mesh.convert`
without `method: reconstruct`, `solid.fillet` without point picks, `sketch.trim.path` without
`dry_run`), `dependencies`, and
the schemas.

## 2. Every mutation: `intent`, `expected_revision`, `operationId`

```ts
interface Meta { intent: string; expected_revision: number; operationId: string }
```

- `intent` is the author's sentence. It is stored with each log entry and is the phrase a conflict is
  resolved with. Required, non-empty, at most 1,000 characters (a warning quotes it cut to 120).
- `expected_revision` is required and compared with `revision`, the counter every append advances
  (including undo and redo of log entries). It is never compared with `head`, which moves backwards on undo. A
  stale value is refused with `Conflict` (before any other check that reads the document) carrying
  `currentRevision` and the changelog since the stale revision (`HistoryEntry` rows, the latest 20, with
  `omitted` counting older ones), so the client re-reads and retries in one round trip.
- `operationId` is a client-minted idempotency key of at most 200 characters, fresh per logical request
  (a UUID or ULID, never a counter that restarts with a session). A retry with the same id and the same
  request (command, params, `intent` and `expected_revision`, compared in canonical JSON, key order
  ignored) returns the committed result and appends nothing; the same id with anything else is
  `BadParams`. `get_operation(operationId)` answers `committed(revision, result?) | unknown` (draft `spec/cad-api.ts`
  also modelled `pending` and `rejected`),
  which is how an unknown transport outcome is reconciled before a resend. The runtime keeps the results
  of the latest 1,000 operationIds. An older id in the log answers `committed(revision)` without its result,
  and any resend of it is `BadParams`. A change to the section on show alone
  leaves no log entry, so its operationId becomes `unknown` once the runtime drops the result.
- On `execute`, `batch` and `amend`, the MCP tools also accept optional `expected_document` (the design id)
  and `expected_files` (what each file the call names held, in the order it names them). A call
  made for another design, or after a file it read was changed, is refused as `Conflict`. `edit.try`'s `apply`
  carries both, and `batch` and `amend` read files as `execute` does. A call resent after it landed whose file
  changed or is gone is refused as `Conflict` at `/operationId`.
- `file.revert_saved` is one undo step (recorded as a `head` entry carrying `from`), also inside a batch, where
  undo brings the state before it back; reverting to a revision inside one batch is refused, and `recover` after
  a revert within a batch goes back to before the whole batch.

Reads (`edit.try`, `sketch.inspect`, `sketch.solve`, `sketch.solver_report`, `sketch.section_deviation`, `sketch.sweep`, `sketch.drawing_bounds`, `sketch.picture`, `sketch.chain`, `sketch.loose_ends`, `sketch.references`, `sketch.constrainer`, `sketch.copy`, `inspect.measure`, `inspect.silhouette`, `inspect.compare_picture`, `inspect.failure_report`, `sketch.export_dxf`, `file.export_face_dxf`, `file.save_mesh`, `file.export_step`, `file.verify_export`, `file.stl_to_step`, `file.package`, `document.metadata`, `document.inspect`, `document.revision`, `document.certify_geometry`, `timeline.inspect`, `timeline.export_script`, `timeline.dependents`, `timeline.compute_all`, `timeline.roll_to`, `timeline.results`, `timeline.compare_saved`,
`browser.find`, `browser.show_hidden_at`, `view.navigate`, `view.normal_to`, `view.list`, `view.status_details`,
`model.faces`, `model.edges`, `model.select`, `model.threads`, `model.body_features`, `model.mesh`, `solid.loft.handles`,
`inspect.clearance`, `inspect.interference`, `inspect.gap`, `inspect.edges`, `inspect.distance_to_body`, `inspect.compare`, `inspect.compare_designs`, `inspect.parameter_variants`, `inspect.parameter_sweep`, `inspect.holes`, `inspect.hole_stacks`, `inspect.tolerance_stack`, `inspect.classify_points`, `inspect.face_kernel_info`, `inspect.continuity`, `inspect.minimum_radius`, `inspect.thickness`, `inspect.curvature_map`, `inspect.draft`, `inspect.accessibility`, `inspect.surface_types`, `inspect.overhang`, `inspect.colored_components`, `inspect.control_net`, `inspect.curvature_comb`, `inspect.free_occurrences`, `inspect.sweep_clearance`, `inspect.where_used`, `requirement.list`, `assembly.intended_contact.list`,
`component.list`, `component.links`, `component.copies`, `component.positions`, `component.properties`, `component.metadata`, `assembly.bom`, `occurrence.properties`, `joint.list`,
`inspect.section.list`, `inspect.section.measure`, `inspect.center_of_mass`, `material.list`, `material.inspect`, `material.properties.validate`, `material.properties.directional` (2026-12-27),
`parameters.list`, `parameters.users`, `parameters.graph`, `parameters.export`, `parameters.complete`, `expr.evaluate`,
and the appearance reads (`appearance.library`, `appearance.list`, `appearance.chain`, `appearance.copy`,
`appearance.pick_up`, `appearance.paint`, `appearance.favorite`; 2026-12-20) through `read(id, params)` or
their typed methods, and `get_state`, `get_history`, `get_operation`, `list_commands`) take no `Meta` and append
nothing; `execute` refuses a read with `BadParams` at `/`.

**[Section Analysis](plans/2026-12-27-section-view.md).** Use `execute` with `inspect.section` to cut the view
or `inspect.section.show` to show a saved cut. Both take the usual mutation metadata. Changing only the section
on show, undoing it or redoing it appends nothing and leaves `revision` and `head` unchanged. The design opens uncut.

- `inspect.section` with `save` keeps the plane made or moved under that name. Use `replace` with `save` to move
  one plane of a saved section and keep its other planes. `inspect.section.save` saves the whole section
  unless given a single `plane` id. Changes to saved sections, including `inspect.section.rename` and
  `inspect.section.delete`, are log entries. Deleting a section also removes its planes from the view.
- These five commands return their result in `OpResult.section_analysis`. `get_state` includes `section` for the
  current planes and `savedSections` for the named sections when present. Each saved section keeps the `step`
  of its first save through edits and renames.
- `read` with `inspect.section.list` returns the saved sections and `shown`, the name of the one on show exactly
  as saved, or `null`. `inspect.section.measure` measures a plane without changing the view. It reports each
  region's area, perimeter, centroid and hole count. It includes hidden bodies by default and lists bodies
  it cannot measure exactly in `unmeasured`.

The history marker is session state of the same kind: `timeline.rollback`, `timeline.step_back`, `timeline.step_forward`,
`timeline.roll_to_start` and `timeline.roll_to_end` move it, append nothing to the log and leave the revision as it is; each move is one undo step.
While the history is rolled back, `get_state` has `rolledBack` and every `OpResult` has `rolled_back`: `position`, `feature_count`, the
features on both sides of the marker and a note with the way to the end. New steps go in at the marker (`src/ops/marker.ts`,
`docs/plans/2027-01-01-agent-command-interfaces.md`, "Rolling the history back in the app").

## 3. Results and errors are values

`OpResult` keeps upstream's reply fields (`feature`, `name`, `created_bodies`, `changed_bodies`,
`removed_bodies`, `created.{points,curves,constraints,dimensions}`) and adds NuoCAD's stamps
(`revision`, `head`, `operationId`), what the step exposes for later references (`faces[]`,
`edges[]` with `index` and `role`), the step's `evaluation` (`status`, and for a committed failure
the `EvaluationFailed` error; for an orphaned binding the `conflict`), link-command results
(`link_update` with `{report, failed, warnings?}` from `component.apply_link_update` /
`DesignOps.component.applyLinkUpdate`, and `break_link` from `component.break_link`), `material`
(what a material, `body.mass` or `component.physical_override` call answers beside that), `taken[]` (for a step that
lists other steps in `target_features`, `tool_features` or `body_features`: each of them as `feature`, with the names of
the `bodies` taken from it), and `warnings[]` (open
conflicts and unbuildable steps elsewhere on the path, and every requirement that fails, conflicts or is unknown
(2026-12-18), at most 20 plus a line counting the rest;
`get_state` lists them all). An error repeats an input it refuses only clipped to 200 characters.

A registry command's `resultSchema` in the overlay is generated from its definition (§1), so the shape of a read's
reply is stated where its params are.

Every result of an entry that lands (an op, `amend`, `retract`, `resolve`, undo, redo, `sketch.cancel`) also carries,
when not empty, `changed` and `notices` (`src/ops/changed.ts`, `src/ops/notices.ts`; stage 1 of
`docs/plans/2026-11-21-agent-interface.md`). `changed` is a diff of the document before and after the entry:
per sketch the points it moved (from, to; largest move first), the circles and ellipses it resized (an ellipse's
minor radius), the ids it deleted, the constraints it made unasked (`inferred`: the ties and inferred constraints its
recorded decision lists), its degrees of freedom (`null` where the sketch does not solve, as `sketch.inspect` and
`sketch.solve` report it) and its profiles (count and area) before and after; per body created, changed or removed its
volume and face and edge counts; the other steps whose status changed; and the keys of the design properties whose
values differ (`metadata`, sorted, every key listed; 2026-12-17); per component the keys of its part properties whose
values differ (`part_properties`, a free property as `properties.<name>`; a component made or deleted is not listed;
2026-12-20); and the requirements whose status changed
(`requirements`: each with `before` and `after`, either absent for one that is new or gone; 2026-12-18). Every other
list stops at 20 rows: `moved`,
`resized`, each list of `deleted` and a notice's `entities` count the rest (`moved_omitted`, `resized_omitted`,
`deleted_omitted` for the three lists together, `entities_omitted`), and so do the report's own `sketches`, `bodies`,
`steps`, `part_properties` and `requirements` (`sketches_omitted`, `bodies_omitted`, `steps_omitted`,
`part_properties_omitted`, `requirements_omitted`; only the
bodies listed are measured). `notices` are
rules over that diff: `profiles_changed` (the regions changed although no curve was added or removed), `open_ends` and
`not_fully_constrained` on `sketch.finish`, `steps_broke` (a later step that built no longer does; it counts every such
step, past the 20 that `steps` lists), and `requirement_failed`, `requirement_unknown` and `requirement_conflict` (a
requirement, passing before or new, that now fails, cannot be checked, or names a body or face the design no longer
has; 2026-12-18). `component.paste_new` always carries `notices`, and adds one `retains_external` per reference its copy
keeps outside itself, in upstream's words (`PasteNewResult.notices`; `entities`: the copy's step and the step outside;
step PN2 of the extensions plan's Paste New of moved work, 2026-12-21), then one `folded` per body it holds as a snapshot from where a step outside changed it, its earlier steps folded in ("<body> copied as it was after <step>: its earlier features were folded into the copy", or "…: its earlier history was folded into a snapshot"; `entities`: the snapshot's import and the step outside; step PN4, 2026-12-21); an outside step it brings into the copy as the copy's own step (step PN5, 2026-12-21) adds none, and its bodies are not in `frozen_bodies`. A notice never refuses and never changes `evaluation.status`; a preview carries
neither field, and a retry repeats the first answer's. A change report that fails to compute is left out, and the
result's first warning says so; the entry has landed either way.

Errors extend `ErrorBase { code, what, fix?, recovery, sideEffects, context, traceId? }` and are
never thrown across the interface or the MCP boundary:

| Code | When | `sideEffects` | `context` |
|---|---|---|---|
| `UnknownCommand` | id not in the catalogue | none | `id`, `nearest` (pointer to `list_commands`) |
| `Disabled` | a precondition is false | none | `precondition`, `satisfiedBy` (the command that satisfies it); an export stopped by a requirement not met has `reason: "requirements_not_met"`, the `requirements` and `satisfiedBy: "proceed: true"` (2026-12-18) |
| `BadParams` | params fail the schema or a rule | none | `id`, `pointer` (JSON pointer), `expected`, `got`; a refused sketch edit has `reason` instead, and an over-constraining one `conflicting`: a row per constraint it conflicts with, as `sketch.inspect` shows them |
| `Conflict` | stale `expected_revision`, or `file.save` when another design is at `path` or the design on disk changed since it was opened or saved there without `overwrite: true` (also when an open or recovery call is declined or superseded while loading) | none | `expectedRevision`, `currentRevision`, `changelog`, optional `omitted` (when > 0) for a stale revision; `{}` for `file.save` |
| `UnresolvedReference` | a reference names no entity of that step, no sketch, no body or no step that built one at call time | none | `ref`, `step`, `candidates` (the roles, sketches, bodies or steps that exist; `fix` lists them only up to five; a body's name where a step belongs names the step that last built it) |
| `KernelFailed` | the kernel refused before anything was committed (a batch's dry run, a read), or a change would make an earlier join or Combine use up a body whose component was placed again since, or join it to a target placed less often (2026-12-23), or the kernel crashed on the call twice: it was started again and the design is as it was (2026-12-30) | none | `id`, optional `cause`, `crash` for how it crashed (`src/ops/errors.ts`; draft `spec/cad-api.ts` planned `operation`, `inputSummary`, `detail`, `traceId`) |
| `EvaluationFailed` | the step is unbuildable on replay (committed for a single op; rolled back inside a `batch`) | committed (none in a rolled-back `batch`) | `stepId`, `command`, `detail`; recovery `amend | retract` |
| `Stopped` | the call ran into the time limit its caller gave it (`limit_s`, §2), so it has not failed: with more time it may land (2027-01-01) | none | `id`, `limit_s`; the same call again gets further, because what was built before the limit is kept |
| `Internal` | anything else | unknown (or `none` for read/pre-commit MCP failures) | usually `detail` plus top-level `traceId` (`src/ops/errors.ts`; some MCP-layer failures omit them); reconcile by `operationId` |
| `Busy` | not now, because of something under way that ends soon: the user is moving the view while an agent's `view.apply`, `view.fit` or `view.home` targets it, the session's own earlier call answered `Running` and has not landed (a design change is not sent behind it) (2026-12-20), `view.highlight` timed out waiting for the tab or was superseded, or `user.ask`/`user.withdraw` hit another open request, a replay, a starting runtime, another design opening, or a Done already landing (2026-12-27) | none | recovery: call again in a moment; `pending` for the call still running |
| `Running` | the call outlasted its wait (60 s, an hour for `batch`) in `nuocad-bridge`'s relay and still runs in the tab: not a failure (2026-12-20); also `cancel`'s answer for a call that cannot be cancelled | none for a read, else unknown | `pending` (the call's id), `tool`; `cancellable: false` from `cancel` |
| `Unavailable` | a command is registered but this server runs nothing for it (an external or file-io command its host passed no handler for; NuoCAD's own, not upstream's) | none | `id`, `effects` |

The four failure outcomes and their next safe actions are in the guide, §7.

## 4. Entities: `(stepId, index, role?)`

A step exposes what it names. An extrude names its faces (`top`, `bottom`, `side:<curveId>`) and
its edges (`<roleA>|<roleB>`, sorted) and corners (`<roleA>|<roleB>|<roleC>`, sorted; 2026-11-19, which
reference geometry reads). A surface extrude and a thicken name theirs by role too (2026-12-07; the guide, §6), and
since 2026-12-20 a reference takes those roles and the roles of the surface tools, revolve, sweep and loft
(`NAMED_STEPS` in `src/ops/cadops.ts`; slices T1 to T5 of `docs/plans/2026-12-07-surfaces.md`). A boolean (`solid.combine`, or an extrude's join, cut or intersect; 2026-12-13) gives each
result face the role of the operand face it came from, qualified by the maker step of that face's body
(`<makerStep>:<role>`; an extrude's own faces `<makerStep>:<extrudeStep>:<role>`), and names edges and corners from
those roles (the guide, §6). A fillet (2026-12-13) keeps the roles of the faces it trims and names each round after
the edge it replaced, `<filletStep>:blend(<edgeRole>)`, and a corner patch after its corner,
`<filletStep>:blend(<cornerRole>)` (upstream `F<feature>:blend(<edge>)`); a full round (2026-12-25) is named after the
end face it replaced, `<filletStep>:blend(<endRole>)`; what is left of a round on top of an island
in a pocket is named after the faces of the island and the pocket that it ends at too,
`<filletStep>:blend(<edgeRole>)@<faceRole>+<faceRole>` (2026-12-24), and so is each piece where the round cuts a face of
a pocket in several, `<faceRole>@<faceRole>+<faceRole>`; pieces that end at the same faces hold a number by position
instead, `@face:<k>`; a chamfer (2026-12-22) names its bevels the same way. A role that holds a number by position
(`face:<k>` for a face the kernel's history did not explain, `edge:<k>` for an edge between other than two faces, as a
cylinder's seam), alone or inside another role, moves when an earlier step is amended, so a fillet, a projection
source, a sketch's face and a rebind of any of them refuse it (`BadParams`, 2026-11-21). References resolve by `role`
when given, else by `index`.
A reference that does not resolve at call time is refused (`UnresolvedReference`, with the roles
that exist). A reference that stops resolving on replay is a **conflict** on the owning step, with a
`conflictKey`, the owner's `intent` as `phrase` and the candidate roles; it is answered by
`resolve(conflictKey, { rebind } | { retract })`, an entry on the path. There is no geometric
fallback. An index is read when its step lands and recorded as what it named (an edge's role, a
profile's bounding curves where those name one region, as a profile point pick's are; a rebind by index
likewise), and a sketch edit records the ids it minted
(`p1`, `l1`, `k1`, never minted again) and the ties and constraints it inferred: a replay after an
earlier amend or retract applies the record instead of deciding again, so later steps keep what they
named. Trim, Break, Extend, the sketch fillet and chamfers and the rounded rectangle are the exception
(2026-11-16): they change and remove what is there, so they record no decision and cut again on every
replay from the sketch as it then stands, minting their ids past every id the steps before them recorded.
A trim along a path (`sketch.trim.path`, 2026-11-18) also records the drawn curves it trimmed, and fails on a
replay that would trim others. An edit of a sketch pattern (`sketch.pattern.rectangular` or `sketch.pattern.circular`
with `pattern`, 2026-11-18) records no decision either and runs again on every replay; a new pattern records its copies
and its pattern id, which an amend of its step keeps.
An engrave (`solid.engrave`, 2026-12-13) cuts as an extrude's cut does: the groove's faces are
`<makerStep>:<engraveStep>:<curveId>:<piece>`, the piece of the tool's section the face comes from (`wall:left` and
`wall:right` as the curve runs, `floor` for a V's flat tip, a ball's round or a flat end mill's bottom), and the faces
the tool's solid of revolution leaves where a curve starts, ends or turns a sharp corner are named by that place
(`l1.start:wall`, `l1.end:floor`; where two curves meet, the first one's end; `s1.p2:wall` at a sharp joint inside a
spline).
A hole (`solid.hole`, 2026-12-18) cuts through the kernel's `boolean("cut")` with a single revolved tool per hole
site: its faces are `<makerStep>:<holeStep>:<piece>` (`bore`, `floor`, `tip`, `cbore`, `cbore:floor`, `csink`,
`csink:wall`, `top`), or `<makerStep>:<holeStep>:point:<pointId>:<piece>` for multi-point sketch holes, so downstream
sketches (e.g. on a counterbore floor) and fillets (e.g. on a rim edge) follow stable roles.
A basic solid (2026-12-23) names its faces as upstream does: a box (`solid.box`) `+x`, `-x`, `+y`, `-y`, `+z` and `-z` by
the way each looks, a cylinder (`solid.cylinder`) and a cone (`solid.cone`, 2027-01-01) `side`, `bottom` (at its base) and `top`, a wedge (`solid.wedge`, 2027-01-01) a box's six, `+y` being the far face that has a size of its own (left out when drawn in to an edge, as is any side that closes to an edge), a sphere (`solid.sphere`) and a
torus (`solid.torus`) `side`. A round wall's seam is the edge `seam:side`, a torus's second one (round the tube)
`seam:side#2`; a sphere's poles are no edges. Each size is at least 0.00001 mm, so its
faces and edges can be told apart. As a join's or a cut's tool its faces are `<makerStep>:<step>:<role>`.
A corner cut (`solid.vertex_chamfer`, 2027-01-01) names its flat face `<step>:blend(<corner>)`, as a chamfer names its bevel by
the edge. `solid.offset_face` with `sides: "straight"` leaves the face its role and names each new wall `<step>:side(<edge>)` by
the edge it rises from. `solid.convert_blend` keeps the step, so a fillet's `<step>:blend(<edge>)` names the bevel it becomes.
A coil (`solid.coil`, 2026-12-22) names its faces `start`, `end` and `side:<piece of the section>` (a sketch's curve ids
when it winds a sketch's profile), one wall a turn (`#2`, `#3`… from the second turn on; a spline or an ellipse has
one for each of its Bézier pieces a turn, so with two or more pieces its `#2` is still in the first turn). A modelled thread (`solid.thread` with
`modeled: true`) cuts its groove as a hole does, so its faces are `<makerStep>:<threadStep>:root`, `:lower` and
`:upper`, numbered `#n` a turn, with `start<n>:` before them when it has several starts; a hole's own thread has `thread:` before them, after the hole's prefix. The wall
the groove leaves keeps its role. A cosmetic thread changes no geometry: `get_state`'s `threads` lists it,
on the body that has its wall now: when a body is joined to another, its threads are listed on that one (2026-12-25).

A rib (`solid.rib`, 2026-12-25) in its sketch's plane names the wall's flat faces `top` and `bottom` and the edge along
the curves `side:<curve id>`; with a depth, the far side is `side:<curve id> left edge` or `side:<curve id> right edge`, and
a symmetric wall has both. Along the sketch's normal the wall's two sides are
`side:<curve id>:left` and `side:<curve id>:right`, and the face at the sketch is `top` where the wall
grows against the normal, `bottom` where it grows along it. An end of the wall is
`side:<curve id> start edge` or `side:<curve id> end edge`, by the curve it lies on. With `extend`, what an arc or a
spline is run on by is `side:<curve id> start run-on` or `end run-on`. Along the normal, the point of a mitre beside an arc or a spline is
`side:<curve id>:left start mitre` and so on. Left, right, start and end are the curve's own, by the way it was drawn, so a
face keeps its name when the wall is flipped or a curve is added, or is reported lost. Where the part cuts a rib that is a
body of its own, the face has the name of the part's face with a curve after it: `@<curve id> start` or `@<curve id> end` at
an end of a wall along the normal, else `@<curve id>`, such as the foot's `<step>:+z@l1` (of several curves over it, the one
drawn first). A wall in several pieces names their flat faces the same way, `top@l1`. Joined to a part they are `<makerStep>:<ribStep>:<role>`. Its curves may be listed in any order.

A web (`solid.web`, 2026-12-25) is several such walls in one step, one along each of its curves, and names every face as a
rib's, always with its wall's curve: also the flat faces, `top@<curve id>` and `bottom@<curve id>`. So a wall added or
taken away leaves the names of the walls it doesn't touch alone. Where walls cross, their flat faces are one, named after
the first of them in `curves`; a face another wall cuts in two is numbered `#2`. Each wall joins the bodies it touches,
itself or through a wall it crosses: walls on two parts leave them two bodies, and walls that touch no part go to the first
one with a warning. With operation new all the walls are one body, also where they don't touch.

A move (`solid.move`, 2026-12-22) keeps the names of what it moves: `{step: <the extrude>, role: "top"}` still finds the
face where it now is, and so does `{step: <the move>, role: "top"}`; a move of several bodies names each one's faces by its
maker, `{step: <the move>, role: "<makerStep>:top"}`. A body keeps the form it had when the move landed, also when an
amend adds bodies to the move or takes some away. A copy (`solid.move` with `copy`, `solid.mirror`) is
a body of its own step and named by it, `{step: <the copy>, role: "top"}`; a name that already holds a step gets the
copy's in front (`<copyStep>:<makerStep>:<role>`), and so do the faces of an image joined to its own body
(`solid.mirror` with `combine`: `<mirrorStep>:<makerStep>:<role>`).
A pattern (`solid.pattern.rectangular`, `solid.pattern.circular`, `solid.pattern.path`) makes all its copies in one step, so each is named by
the step and its place: `{step: <the pattern>, role: "<patternStep>~3:top"}` is the third copy's top face, `~3.2` the copy
third along direction 1 and second along direction 2, `~3~2` the third copy of the pattern's second body. Another count or
spacing never moves a name to another copy.
With `faces` in place of `bodies` a pattern repeats the pocket, hole or boss of the picked faces on their own body, and no
body is made: the third copy's faces are `{step: <the pattern>, role: "<makerStep>:<patternStep>~3:<the face's own name>"}`,
where `<makerStep>` made the body.
With `features` a pattern does the named steps again at every place. On the body they changed a copy's faces carry the
feature's step too, `{step: <the pattern>, role: "<makerStep>:<patternStep>~3:<featureStep>:<the feature's own name>"}`; a
copy of a body that a feature made is named as in a pattern of bodies, `<patternStep>~3:top`.
A step that changes a finished body (2027-01-01: `solid.offset_face`, `solid.transform_face`, `solid.replace_face`,
`face.delete`, `solid.split_face`, `body.repair`, `solid.scale`, `solid.align`) keeps the names of its body and faces, as a
move does: `{step: <the step>, role: "+z"}` is the face where it is now, and a step that works on several bodies puts each
one's maker in front. The pieces of a split face are `+z`, `+z#2` and on, by where they lie; a hole that a repair closes
is `<repairStep>:patch`. A cell of `solid.boundary_fill` names its faces after the tools that bound it,
`<step>:cell<n>:<the tool's maker>:<the face's name>`, and `<step>:cell<n>:plane<k>` along a plane. These steps are listed
in `src/ops/bodySteps.ts` (`BODY_STEPS`), which says for each what it names, so renames, moves between components, Paste New
and the timeline treat them alike.
A step records the bodies it names by the steps that made them, so a rename leaves it alone, and an `amend` that gives a
recorded name again keeps that body, also after another body took the name; its `warnings` say so then. With
`current_names: true` an amend reads the body names in its params as the bodies are called now (2026-12-23): the app's
dialogs, which list a step's bodies under their present names, always send it. The same holds for the edges of a
`solid.fillet` or `solid.chamfer` (2026-12-30), which follow the edge that was picked when an edit cuts it in pieces and
numbers them anew (`src/ops/edgePlaces.ts`): a name the step recorded keeps its edge, with a warning where another edge has
that name now, and `current_names: true` reads the names as they are now. They are read so without it too where the list
holds a recorded name beside a new one its edge has now. A step in conflict about an edge takes that edge's name, sent either
way, as the answer: it means the edge that has the name now, and a warning says so; its other edges are read as above. One
that is not built for another reason, a size of 0 say, has asked nothing yet: an edge that is gone is asked for once the step
is repaired. Picks
an edit has merged into one edge are listed as that edge each, and count once when the list is sent back with others.
Where a command takes whole steps (`target_features`, `tool_features`, `body_features`, 2026-12-25), it lists them by step
id, and the bodies they stand for are worked out at each rebuild, not recorded: a listed step that is gone, failed or has
no bodies left is a warning, not a conflict, and with nothing left the step fails (`src/ops/featureBodies.ts`,
`docs/plans/2026-12-25-step-bodies.md`).
An imported body (`file.import_body`, the step `file.insert_step` makes per body of a STEP file, 2026-12-20) names its
faces `f1`, `f2`… in the file's order and its edges and corners by their faces (`f1|f3`); the file is a design asset
fixed by its hash, so the numbering moves only when the import is amended to another file. An import of a file with a
length or angle unit that OCCT cannot read by itself (an inch whose conversion factor is a complex instance, a foot
converted from an inch) records `complex_unit_factors: true` on `file.insert_step` and on each body's step (2026-12-30,
upstream #40672, `src/ops/stepUnits.ts`): its shapes and placements have the size the file states. Such an import without
it was made before and keeps its size, an inch read as 1 mm, on every replay and amend of the same file. `component.links`
marks a linked one `older_units`, and `component.update_links` gives it its real size, also where its file did not change,
unless `keep_units: true`; `component.relink` keeps the size. An import without a link gets its real size by an
amend of its `file.insert_step` with `complex_unit_factors: true`.
A mesh body (`file.import_mesh`, the step `file.insert_mesh` makes per mesh, 2026-12-20) names no faces, edges or
corners: a pick on it selects the body, and a step that needs a face refuses it until `mesh.convert` makes it a solid.
That solid (`mesh.convert`, 2026-12-20) names its flat faces `f1`, `f2`… and its edges and corners by their faces, as
an imported body does, so a sketch or a fillet can take them.
A mesh file holds at most 5 million triangles and 5 million points (upstream: 20 million; a V8 Map holds 2^24 entries,
and the import's edge checks keep one per triangle side) and places its objects or nodes at most a million times
(`src/mesh/read/types.ts`); past these, and on a malformed file, `file.insert_mesh` refuses at `/path` with the reason.
A file of another format is made into a `.glb` asset as it is inserted (2026-12-28; two runtime requests, `formats` and
`ConvertRequest` in `src/formats/convert.ts`): a Blender file, a glTF with files beside it or compressed (Draco,
meshopt), or a `.zip` of a model. Several limits apply. A `.zip` or an unpacked glTF expands to at most 1 GB
(`src/formats/convert.ts`, `src/formats/gltf.ts`). A compressed `.blend` expands to at most 2 GB
(`src/extensions/blender/file.ts`). In a Blender model, an object whose modifiers make it too large is subdivided less
on its own, smooth surfaces are subdivided less above 4.5 million triangles, and files above 5 million triangles are
refused (`src/extensions/blender/convert.ts`). Model images decode up to 8192 × 8192 pixels (2^26 pixels); larger
images and those with a damaged header are left out with a warning (`src/image/decode.ts`,
`src/extensions/blender/imageHeaders.ts`). Each file added as a mesh asset or read through MCP is capped at 256 MB
(`src/ops/assets.ts`, `src/mcp/files.ts`). The
app and the MCP server do it, and `source` on `file.insert_mesh` names the file it was. A mesh body carries its file's materials;
`appearance.list` with `body` lists them (`materials`) and says whether they show (`materials_shown`): a look the design
gives the body, its component or its material covers them.
A construction plane (`construct.plane.offset` and `construct.plane.at_angle`, built 2026-12-22, upstream `b01cd951`;
`src/ops/constructplane.ts`) is a plane at a distance from, or turned about an axis from, an origin plane, a construction
plane or a flat face; `construct.plane.offset` also takes a sketch's plane. Since 2026-12-25 `reverse: true` turns
either plane to face the other way in the same place, its x axis kept. The step holds those references, so
`sketch.create`'s and `sketch.redefine`'s `plane: "<step id or name>"` puts a sketch where the plane is now; the plane is recorded by its step id, so a rename leaves it alone. When the plane is gone, what names it
is a conflict, answered by another construction plane or a flat face. `component.list` gives a component's planes, axes
and points in `construction` (their names, or their count with `compact: true`).

Construction axes (`construct.axis.*`), points (`construct.point.*`) and the planes made from picked geometry (the other
`construct.plane.*`, all built 2026-12-27, upstream `0b976da3`; `src/ops/construct.ts`) are steps that hold references too.
They take references to earlier steps of the same component. Use `{face}`, `{edge}` or `{vertex}` with `{step, role}`
or `{step, index}` (recorded by role). A `{plane}`, `{axis}` or `{construct_point}` takes a step id or name. The origin's
planes are `XY`, `XZ`, `YZ` and its axes `X`, `Y`, `Z`. A sketch gives `{sketch, point}`, `{sketch, curve}` or `{sketch}`
(its plane). A fixed point is `{point: [x, y, z]}` and a plane can also be `{plane: {origin, normal}}`. Where a command takes a
point (`through` and `pivot` of the two older planes too), a round `{edge}`, a sphere's or torus's `{face}` and a
`{sketch, curve}` that is a circle or an arc stand for their centre. For `construct.plane.axis_point` that centre must
lie off the axis. To use a point on the rim instead, make one with `construct.point.along_path`.
The step records each reference by step id, so a rename leaves it alone. If you replace a missing reference with
`resolve`, an `amend` that keeps the original reference keeps its replacement too, even when you add a point to
`construct.point.average`.

`construct.plane.at_angle` takes the construction axis's step id or name directly as `axis`. Its `pivot` goes with
`direction_only: true`, which projects the axis's direction onto the base plane.
`solid.pattern.circular`, `solid.revolve` and `surface.revolve` take a construction axis as `axis` (recorded as
`{axis: <step id>}`) and `solid.mirror` a construction plane as `plane` (its step id), of the step's own component.
A revolve needs the axis in the sketch plane. If a sketch line has the same id as the axis's name, a bare name
selects the line. Give `axis: {axis: "Spindle"}` to choose the construction axis called Spindle. Reversing the axis
changes the direction of a circular pattern and leaves a revolve unchanged. A circular pattern, either revolve and
`solid.move` (with `about`) can also turn about the axis of a cylinder, cone or torus face.

`construct.plane`, `construct.axis` and `construct.point` take one to three `refs` in any order. They record the first
command that builds and return its id in `method`. If none builds, an unknown reference is reported before a missing
value. `with` holds the command's other parameters. For example, `construct.plane` with
`{refs: [{axis: "Z"}], with: {angle: 30}}` records a `construct.plane.at_angle` step. In `construct.plane` alone,
a `{face}` in `refs` may carry `at: [x, y, z]` to place a tangent plane where the face was picked.
Call `construct.point.average` directly with 2 to 1,000 entries in `points`. For `construct.point.along_path` and
`construct.plane.along_path`, `t` is the fraction of the path's length from the start (0) to the end (1). It defaults
to 0.5 and takes a number or a unitless expression.

The guide, §6, has the vocabulary and the open points (cap roles, blend faces).

## 5. Batch

`batch({ steps, intent, expected_revision, operationId? })` (MCP `batch` requires top-level `intent` and names each
step's command with `id`; `spec/examples/plate.batch.json` uses the earlier draft `command` + `$ref` shape):

- Only `batchable` commands (mutating; no `file-io`, no `external`, no reads, no undo/redo, rollback,
  camera or `file.new`).
- A step may reference an earlier step's result symbolically:
  `{"$ref": "#/steps/2/result/feature"}`; a forward reference is rejected at validation.
- The batch evaluates in isolation and publishes at one boundary: any step failure, evaluation
  failures included, aborts it with the failing step's `index` and `command`, `completed`,
  `rolled_back: true`, and `revision` unchanged.
- One `operationId` for the whole batch.

**Built 2026-11-23** (`DesignOps.batch`, the MCP `batch` tool): the rules above, with references written as in a
recorded session (`src/runtime/record.ts`, one resolver for both as stage 5 of the agent-interface plan has it): `"$2"`
is step 2's `feature`, `"$2.created.curves.0"` a value of its result, `"$2~3:top"` a name made of its step id, and `"${2.created.curves.0}"` a value inside a longer name. The `$ref` form of the example file below is not
accepted at run time. The batch's entries carry `unit` (its operationId), so one undo takes it back; each step may carry
its own `intent`.

`spec/examples/plate.batch.json` is the example in this form; `scripts/lib/validate-batch.ts`
checks it against the overlay and the `$ref` rule (`scripts/test.sh` runs it).

## 6. MCP exposure

**Generic tools over the command registry** (owner decision 2026-11-21, replacing gate decision d1a; built 2026-11-23
in `nuocad/mcp`, `nuocad/mcp/server` and `nuocad-mcp`; `docs/plans/2026-11-21-agent-interface.md` stage 4,
`docs/plans/2026-11-22-mcp-library.md`, `docs/library.md` "Agent tools"): the server exposes a compact set of generic
tools rather than one tool per catalogue entry:

- **Core design tools:** `read` (read-only commands), `execute` (mutating commands), `batch` (atomic sequence of
  batchable mutations), `list_commands`, `describe_command` (reads a command's exact JSON Schema and modes on demand, or
  emits TypeScript declarations with `as: "typescript"`),
  `get_state`, `get_history`, `get_operation`, `amend`, `retract`, `resolve`, plus host-supplied `file` and `external`
  tools.
- **Annotations** follow upstream's rule that auto-approving clients must not be told less than the truth:
  `readOnlyHint: true` for `read`, `list_commands`, `describe_command`, `get_state`, `get_history`, `get_operation`,
  `screenshot`, `show_design` and `design_scene`; `destructiveHint: false` for reversible in-document mutations
  (`execute`, `batch`, `amend`, `retract`, `resolve`); `destructiveHint: true` for `file` (host file I/O);
  `openWorldHint: true` for `external` and for `file` when the host serves `doc.open_link`.
- **Registry schemas:** a registry command's schemas (§1, `src/ops/commands/`) are generated into the overlay from its
  definition, and hand-implemented commands carry authored schemas compiled into `src/runtime/generated/command-docs.json`,
  so the schema `describe_command` returns and the check the runtime applies are kept in sync.
- *(Legacy note: the overlay still keeps a unique `toolName` such as `sketch_rectangle_two_point` per entry from the
  earlier d1a design, used by `scripts/count-tool-tokens.ts` below to measure the counterfactual per-command token floor.)*

**Token budget floor** (D12, `scripts/count-tool-tokens.ts`). Measured 2027-01-02 with `--dry-run`
at the `ca999a7d` pin (no API key was available in the implementation session): 612 tools (606 catalogue
+ 6 non-catalogue), 372 params schemas (authored, code or registry), 234 of 606 fell
back to a draft from the params doc (412 params were opaque and carry only a description; every draft
validates as JSON Schema), 1,190,977 bytes of serialised tool definitions (970,366 on 2026-12-30 with 255
params schemas, before the agents' commands; 940,183 on 2026-12-27 with 245
params schemas, before the pin moved; 853,671 on 2026-12-25 with 211 params
schemas, before `material.*` and the rest of `construct.*`; 849,999 earlier that day with 209 params
schemas, before `solid.rib` and `solid.web`; 843,127 before `solid.pattern.rectangular` and `solid.pattern.circular`; 837,027 before that, before `target_features`,
`tool_features` and `body_features`; 828,167 before that with 203 params
schemas, before Split Body, the full round, `inspect.distance_to_body`, `inspect.parameter_variants` and `inspect.parameter_sweep`; 820,625 before that, when the pin
moved, before the ports from it changed params and descriptions; 781,834 on 2026-12-24 at `b01cd951`, before
this pin's 17 new in-scope ids and its longer params docs; 767,853 earlier that day with 197 params
schemas, before Compare Bodies, Shell and the basic solids; 739,579 on 2026-12-23 with 189 params
schemas, before every command implemented by hand was described in full; 738,934 on 2026-12-22, before
`solid.sweep`'s twist; 725,370 on 2026-12-21 with 182 params
schemas, before the schemas of `solid.chamfer`, `solid.move`, `solid.mirror`, `solid.coil`, `solid.thread`, `construct.plane.offset` and
`construct.plane.at_angle` and the face-outline options of `sketch.create` and `sketch.project`; 717,518 on
2026-12-20 with 177 params schemas before linked STEP files A3a; 686,869 earlier that day, with 146 params
schemas, before the schemas of the surfaces plan's slices T1 to T5 and of the agent views' V5 to V10; 665,393 before that, with 128 params
schemas, before step P1's parameters and expressions landed; 659,025 before the occurrence
schemas (A1); 657,678 earlier that day before the mesh
import's schemas (`file.insert_mesh`, `file.stl_to_step`); 647,225 earlier that day before the
`appearance.*` commands came into scope; 643,460 on 2026-12-19, before the bill of
materials (`assembly.bom`, `component.metadata`, `component.metadata.set`), STEP export and import and the registry
schemas since; 641,844 on 2026-12-18 before `solid.hole`'s
authored schema; 637,288 earlier that day, before the clearance, interference and requirement schemas and upstream's
intended contacts came in; 637,816 before `engine.script_types` and `model.select` were classed read-only and
`file.export_face_dxf` file-io; 636,876 earlier that day, before the `sketch.dimension` `far` row schema; 635,826
at the pin move, before the b01cd951 ports' longer profiles and `inspect.measure` descriptions; 635,168 the same day
before the
`document.metadata*` schemas joined this pin; 619,044 at `0d753a90` with them; 617,425 on 2026-12-16 at `0d753a90`, before
this pin's 10 new in-scope ids and its longer params docs; 616,693 on 2026-12-14, before `surface.extrude`
and `surface.thicken` had authored schemas; 616,552 that day before emboss round a cylinder wall; 613,656 before the extrude extents (`through_all`, `to`, `distance2`, `taper`); 608,563 before `canvas.decal`
came into scope; 599,904 on 2026-12-13, before the later plan-scans ports' schemas; 598,927 that day before `canvas.to_sketch`
took `regions`, `resolution` and `keep_small_contours`; 582,980 at this pin before the
plan-scans branch brought `canvas.*` into scope and its SVG import and canvas schemas; 580,516 before the ports at this
pin: `all_bodies_touched`, the DXF layer-name rule and point merging; 525,263 at `54dafd85` with `canvas.*` in scope;
518,642 on 2026-12-07 at `54dafd85`, before `solid.combine`, `canvas.*` and this pin's 40 new in-scope ids; 482,521 on
2026-12-04 at the same pin, before
`surface.*` came into scope; 239,755 on 2026-12-01, before the scope became one rule per namespace and grew
from 189 to 469 ids; 228,796 on 2026-11-24 at
`578451de`, before upstream's params docs grew and five ids came into scope; 228,548 on 2026-11-23, before
`sketch.arc.tangent` and `sketch.constraint.tangent` named spline ends; 228,448 on 2026-11-22, before
`sketch.toggle_driven`'s `value` said what a negative distance does; 227,761 before the four registry
reads' schemas were generated from their definitions; 211,669 on 2026-11-21, before the sketch operand and
`sketch.dimension` orientation schemas grew; 169,857 on 2026-11-18 at the same pin with 7 authored, 168,236 at
`122f1135`, 142,962 at `2741cd9a`). The `messages.count_tokens`
figure for `claude-opus-5-5` is **not yet recorded**: run
`ANTHROPIC_API_KEY=… bun scripts/count-tool-tokens.ts --out docs/generated/tool-tokens.json` and
paste the `tokens` value here with its date. Expect the order of 50,000 input tokens for 228 KB of
JSON (the Nov 2026 size; proportionally higher at the current 970 KB) [estimated from the byte count, not measured]; the number is a floor because draft schemas
understate the authored ones.

**MCP-only tools, not catalogue rows** (`docs/plans/2026-12-18-agent-views.md`, "Ledger and upstream"; each follows
upstream at `b01cd951`):

- `screenshot` (built 2026-12-20, V2; upstream's tool in `crates/mcp/src/tools.rs`): a picture as image content, upstream's
  params and reply fields (`source`, `width`, `height`, `bytes`, `renderer`, `warning`), 960 × 600 by default and
  2048 pixels at most on the long side. A camera is given by its angles, or since 2026-12-25 by the point it looks from
  (`eye`, with `target` and an optional `up`), also in `view.render` and `view.apply`. Differs: angles in degrees;
  `source` is `"model"` (the agent's own canvas and
  camera, the default) or `"viewport"` (what the user sees, upstream's `"window"`); no `path`, the picture travels in
  the reply; `labels` tags bodies, faces, edges or sketch entities and answers a table of refs. `isolate`, `hide` and `opacity`
  (upstream #34022, built 2026-12-25) show some bodies alone, leave some out or fade them for that one picture, and
  `transparent: true` (#33939) leaves the background out; `rest` (`"hidden"`, `"transparent"`, `"wireframe"`, 2027-01-01)
  says how bodies outside `isolate` are drawn, `show_all: true` draws hidden bodies, sketches and construction geometry too,
  `style` picks one of upstream's six visual styles (`shaded_with_edges`, `shaded`, `wireframe`, `shaded_with_hidden_edges`,
  `shaded_with_sharp_edges`, `shaded_with_faint_tangents`), `reference` toggles construction `planes`, `axes`, `points` and
  `sketches` (all, none, or by id/name), and `analysis` / `paint` colour bodies, faces, lines and points for that picture
  alone, returning a `legend` in the reply. None of these can be combined with `source: "viewport"`, and `transparent` cannot
  be combined with `labels`. `section`
  (NuoCAD's own, built 2026-12-27) cuts that one picture open as `inspect.section` would (`{plane, offset?, at?, flip?, slice?,
  hatch?}`, a list of these, or a saved section's name), or `false` leaves out the section on show; not with
  `source: "viewport"`. With `labels: "bodies"`, a body entirely outside the cut can appear in `hidden` with
  `why: "cut away by the section"`. Differs: a body's
  own name means every place its component stands in (upstream: the first), and `hide` takes no sketches, planes or
  origin. In `src/mcp/view.ts`,
  answered by the tab (`src/ui/agent/view.ts`) or, in `nuocad-mcp` on a design of its own and in `nuocad-bridge`
  while no tab is linked, drawn in software (`src/view/headless.ts`).
- `selection.get` (built 2026-12-20, V3; upstream's command in `crates/engine/src/cmd/selection.rs`, a ledger row now
  ported). The `view` tool returns the selection, up to 64 items. In the app, `selection.get` also lists the open
  dialog's picks after the selected items, without duplicates. The app exposes the selection through `read`,
  the `nuocad://selection` resource with change events and a "Selected in NuoCAD right now" block on replies.
- `select.*` (built 2026-12-27; upstream's commands in `crates/engine/src/cmd/edit.rs`, ledger rows ported): commands of
  the `view` tool. `select.set` takes up to 10,000 `items` in the form `selection.get` returns. These include a finished
  sketch's regions, curves and points, a placement of a component and construction planes, axes and points.
  Use `add: true` to keep the selection. Rules include `select.all`, `select.clear`, `select.invert`, `select.boundary`,
  `select.edge_loop`, `select.parallel_edges`, `select.sharp_edges` and `select.same_look`. In the app these commands
  set the user's selection or fill the open dialog's input. Without the app, the design's agents share one selection.
  Only the app takes `select.mode` and `select.filter` (what a click picks) and `select.dimensions_on_click` (whether
  a click shows dimensions). `select.filter` sets the mode (`face`, `body` or `component`, which selects the innermost
  placement). It leaves filters alone. See the [selection tools plan](plans/2026-12-27-selection-tools.md).
- `inspect.edges` (NuoCAD's own read) takes a body by name and returns the faces beside each edge, the angle and
  direction of the turn between them, straight edges' endpoints and each face's edge loops. A mesh has empty lists.
- `view` (built 2026-12-20, V2 and V3; NuoCAD's own tool, `{id, params}`): `view.state`, `view.render` and
  `view.highlight` (NuoCAD's own), `view.apply`, `view.fit`, `view.home` and `view.pick` (upstream's commands, ledger
  rows ported; a move turns the agent's own camera, with `target: "user"` the user's view), and `selection.get`. They
  are not registry commands, so `list_commands` does not list them; the tool is not read-only, since a move with
  `target: "user"` changes the user's view. Pixel picks in a model picture follow its cut. A `view.pick` hit
  on a cut face gives the body, `section_cap: true` and the plane id in `section_plane`. It has no `face_ref`.
  With `through: true`, `view.pick` adds `under`. It lists every body, face, edge and corner under a pixel or along
  a ray, nearest body first (up to 20 of each kind per body). Hidden bodies count. The picture's cut still applies,
  and only cut faces of bodies shown in the picture hide faces behind them. Pass items from `under` to `select.set`.
- `compare_picture` (built 2026-12-20, V5; upstream's tool in `crates/mcp/src/tools.rs`): not a tool of its own but
  `read` of `inspect.compare_picture`, a registry command (ledger row ported) beside `inspect.silhouette`. `reference`
  names a canvas or an image asset; `nuocad-mcp`'s `read` on a design of its own takes a file path there and puts the file in the assets
  first, as `execute` does for `canvas.insert`. With `overlay: true` the overlay comes back as image content: `read`
  sends a read's `images` (PNGs in base64) as images, keeping their type and size in the JSON. Differs: no tool of its
  own (one tool fewer in every client's list); angles in degrees; `bodies` defaults to every body.
- `sketch.picture` (built 2026-12-20, V5; NuoCAD's own registry read, no upstream id): one sketch plane drawn square
  to it at a known mm per pixel, with the canvases on the plane, a mm grid, the curves and points and their ids; the
  picture through `read` as above.
- `sketch.solver_report` (2026-12-28; NuoCAD's own registry read, no upstream id): `{ crashes, what, file }`, the report file of
  the sketch solver's last crash since NuoCAD started: the sketch it was given, what it was doing and which build it is
  (`readReproduction` in `src/kernel/client/sketch.ts` reads it). The refusal of the edit that crashed it names this command, and
  the `file` tool writes it to a `path` (`.json`; no export record, as it is no export of the design). Help › Save Sketch Solver
  Report… is the app's. NuoCAD sends it nowhere.
- `inspect.failure_report` (2027-01-01; NuoCAD's own registry read, no upstream id): `{ failures, step, again, file }`, what the
  geometry kernel says of the change or read it refused last and of the design's failed steps, and the report file of one of
  them (`step`; by default the refused change). The error of each says the same in `context.kernel`: the kind (`refused`,
  `notBuilt`, `crashed` and so on, [kernel-api.md](kernel-api.md), "Failures"), the parts of the bodies at fault, and what was
  tried and checked; `get_state` gives the kind in a failed step's `kernel`. With `again` the file is one request to the kernel
  with its bodies, which fails again by itself ("Reproduction files" there). After a crash the bodies are gone, and the file
  (`nuocad-failure-report`) holds the design's log and files, the call that was tried and how the kernel crashed. The `file`
  tool writes it to a `path` (`.json`; no export record). In the app it is Help › Kernel Failure Report… and the same entry in
  the menu of a failed step. NuoCAD sends it nowhere.
- `agent_cursor`: not built (a later round of the plan).
- `ui` (built 2026-12-20, V8; NuoCAD's own tool after upstream's `ui.click`, `ui.drag`, `ui.key`, `ui.text` and
  `ui.intent` in `docs/control-protocol.md` "UI"): a person's input in the open tab as DOM events, one pointer event a
  frame, at `{x, y}`, `{world}` or `{sketch}` points; `ui.intent {command}` starts a command as its toolbar button does.
  `ui.click` with `hold: true` holds the left button long enough to open Select Other. It cannot be combined with
  `double: true`. A left-button `ui.drag` from empty space draws a selection box. The tool is off unless development
  mode or the user's "Let the agent use the mouse and keyboard" is on (`Disabled` otherwise), and `Unavailable`
  without a tab. Differs: no `ui.move`, `ui.scroll` or chord yet. `ui.intent` takes a command by name.
- `limit_s` (built 2027-01-01; NuoCAD's own): `execute`, `batch`, `amend`, `retract`, `resolve` and `read` take
  a time limit in seconds. A call past it is refused as `Stopped` and changes nothing. The kernel looks at the clock before
  each request and at some points inside one, never in a fillet, a sweep or a loft, so the answer can come later than the
  limit. Without it a call runs to its end. In the app a preview stops after 30 s, and OK still builds the change, without a limit.
- `pending`, `cancel`, `running` (built 2026-12-20, V7; upstream's tools in `docs/mcp.md`, its `control.pending`,
  `control.cancel` and `control.running`): answered by `nuocad-bridge`'s relay itself, after a call past its wait (60
  s, an hour for `batch`) answered the refusal `Running`. `cancel` answers `removed` or `cancellable: false`, never
  `stopped` yet; while a call is pending its session's design changes are refused `Busy`. In `src/mcp/longCalls.ts`
  and `src/bridge/relay.ts`. `nuocad-mcp` has no waits: it lists them only in auto mode, where a move to the tab
  must not change the names, and there they answer that nothing is pending (`localLongCallTools`).
- `file.save` (in `nuocad-mcp` and hosts using `nodeFileHandlers`; `overwrite` built 2026-12-30) compares the design on
  disk by content, not file times (a file's SHA-256, or the digests of a folder's records and session tracks, noting
  files named by `.nuocad-ignore`), and checks once more right before the first file is written or replaced. If another
  design is at `path` or another program changed it since this design was opened or saved there, the save returns
  `Conflict` and writes nothing unless `overwrite: true` is passed (a file read-only on disk is still refused with
  `BadParams`). A folder save that fails halfway (for example on a full disk) recognizes its own partial writes on the
  next try.
- `doc.open` of a solidcraft design (`.sc`, `.solidcraft` or its bare JSON; built 2026-12-28) converts it into a new
  design without a file, so `file.save` then needs a `path`. The answer's `converted` counts the features taken over
  and lists what was left out and what came out different, at most 100 entries of each (with `not_shown` when more
  remain). It returns `Conflict` when the open design changed during the conversion. Only `nuocad-mcp` serves it: in
  the app a person picks the file.
- `doc.recovery_list`, `doc.recover` and `doc.recovery_discard` (built 2026-12-30) reach the designs the app kept because
  it closed before they were saved ([autosave](plans/2026-12-21-file-storage.md), 2.7), through the `file` tool of the app's
  tab or window. `nuocad-mcp` keeps none and does not list them. `doc.recover` takes an `id` of the list and leaves the
  design unsaved. `doc.recovery_discard` takes an `id` or `all: true`. The app asks the user before unsaved changes are
  replaced or kept ones deleted, and a no returns `Conflict`.
- `doc.link` and `doc.open_link` (built 2026-12-27) make and open [design links](design-links.md) through the `file` tool.
  `doc.link` takes the open design without the user's session, or a demo name, and the link options. It returns
  `characters` and `left_out` (what the file omits). It returns short links as `link`. For design links over 500
  characters the app shows Copy Link (`shown`) or the server writes a page (`page`, normally `<design>.link.html`).
  Even an explicit `path` cannot overwrite the design's own file.
  `doc.open_link` returns `name`, `revision`, `warnings` and, when the same log builds differently, `differs`.
  The app reports the mode in `opened` and asks about unsaved changes. Declining or opening something else
  while the link loads returns `Conflict`. Headless `nuocad-mcp` refuses demos and opens an editable copy,
  honouring `name` and `at`. Save first. If the design changes during a download, the server returns `Conflict`
  and leaves it in place. Both hosts report unknown options in `left_out`. The headless server also lists
  `mode=view`, `mode=play`, `pace`, `step`, `speed`, `loop`, `paused`, `ui` and `cam` there when supplied.
  The desktop app and headless server fetch only from public HTTPS addresses. The browser tab fetches the
  file itself, even when `nuocad-mcp --no-fetch` relays to it in auto mode. Use `--headless --no-fetch` to
  disable both the relay and the server's own downloads.
- `show_design` and `design_scene` (built 2026-12-23, V11; NuoCAD's own, upstream has none): the live 3D view a client that
  shows MCP Apps draws in the chat. `show_design` (`{view?, refs?}`, read-only) is the agent's: its reply is a few lines
  of text, with the refs the view cannot frame named in it and in `structured.missing`, the bodies too large for one
  answer in `structured.omitted` (a sketch as `sketch <step id>`), `structured.shows_revision` instead of both while the
  open tab shows another one (it is behind, or plays a replay), `structured.unsaved: true` while
  a design no app shows (`nuocad-mcp`'s own, the bridge's without a tab) has changes no file holds (never for the open
  tab's, which its user saves; the view itself says it there too), and its `_meta.ui.resourceUri` names the page. `design_scene` (`{since?}`,
  read-only) is the page's own, listed to every client with `_meta.ui.visibility: ["app"]`, by which a client keeps it from
  the model: the meshes, looks, refs, sketches, planes, axes and points, what `view.highlight` lit, whether changes are unsaved, and
  `replaying: true` while the tab plays a replay. In
  `src/mcp/view.ts`; the scene in `src/view/scenePayload.ts`, the page in `src/mcp/app/viewer/`.
- `user` (built 2026-12-27, V12; NuoCAD's own, upstream has none; `{id, params}`): asks the user in the open app and tells
  what they did there. `Unavailable` without a linked tab or when Agent access is off.
  - `user.ask` `{prompt, pick?: {kinds?, min?, max?}, values?, wait_s?}` shows a card and waits (45 s default, 0–50 s;
    `prompt` 1–300 chars). `kinds` are those of `selection.get`, and `component` accepts a placed component (kind
    `occurrence`); `min` defaults to 1 (1–64), `max` is `min` to 64 (at most 64 picks even when `max` is omitted). Faces
    carry the ref a command takes (`{step, role}`), or `ref: null` when no command can name the face (another body has a
    face of the same name). `values` takes 1–8 entries, each `{parameter}` or `{step, param}`, with `label?` (at most 80
    chars), `min?`, `max?` and `by?` (the slider's step); `param` is `distance`, `translate/0`, a sketch dimension's
    `value`, or `dimensions/width` of a shape drawn at typed sizes. All are parameters, or all of one step; Done waits
    for edits under way, refuses a value that would break another step or move another asked value past its limit (saying
    why), lands them as one undo step, and answers what the design then holds (with an optional `note` up to 1,000 chars).
    Returns `Busy` if another session has an open request, a replay is playing, the runtime is starting, the user just
    pressed Done on this session's open request, another design opened while preparing, or a newer `user.ask` from this
    session took over; a session's newer `user.ask` withdraws its open one.
  - `user.answer` `{ask?, wait_s?}` waits on (45 s default, 0–50 s; the app keeps the last 16 settled requests). `state`
    is `waiting`, `answered` (`picked`, `values`, `note`), `declined`, `withdrawn` or `closed` (`why`). Until the session
    reads a settled request's answer, its other tool replies carry a note saying that the request was settled
    (`withUserAnswer`). `user.withdraw` `{ask?}` takes a request back (`Busy` while Done is landing values); withdrawing
    or replacing a request emits no event.
  - `user.events` `{kinds?, since?, wait_s?}`: `selection`, `change`, `design` and `answer`, oldest first, never what an
    agent did (including `ui`, `select.*` and `doc.open_link`). `wait_s` defaults to 0 (0–50 s). Returns up to 50 events
    per page with `cursor` (for the next read; omitting `since` continues from what the session read last, `""` starts
    from the oldest held), `truncated` (events before the page are gone, or the page reloaded), and `more` (more wait
    past this page). The app holds the latest 200 events; `selection` carries `count`, `kinds` (of all selected) and the
    first 64 `items`; `change` lists at most 32 values (`values_left_out` names the rest) and cuts long texts at 200 chars.
  - The feed is also the resource `nuocad://user/events` (`/{since}` after a cursor), with updates for a subscriber, and
    `nuocad-mcp` in auto mode offers it by the MCP Events extension (protocol revision 2026-07-28, cursor-based `check`
    over the app's feed) as `selection.changed`, `parameter.changed`, `design.changed`, `design.opened` and
    `request.answered` (states `answered`, `declined`, `closed`). Resuming from a cursor misses nothing the feed still
    holds, a gap is told as `truncated`, a subscription opened before a tab links hears from that time on, and a session
    that changed a design of its own (or runs with a design file or `--headless`) is refused a subscription with the
    reason. In `src/mcp/user.ts` and `events.ts`.
- A ref given to `view.fit`, `view.highlight` or `show_design` may be older than the last change of its body: it finds the
  same face, edge or corner as it is named now, every piece of a face since split, and nothing where the entity is gone or
  not certain, or where the step never gave that name (`src/view/names.ts`). Of a step that changed several bodies it may
  find one on each. What is lit keeps the meaning it had when it was lit, also when an earlier step is edited or deleted.
  It goes dark where nothing says any more which piece of a face it was, or whether that piece is still there, and on an
  imported body when its linked file is updated (its faces are named by their numbers in the file). It names a face, not
  a spot on it: of a piece that a cut or a join left, the whole face is lit once that step is deleted, though a later step
  may have taken away just that piece. For construction geometry, give `{plane}`, `{axis}` or `{construct_point}` with
  the step id or name. `selection.get` gives the step id of selected construction geometry. `view.pick` picks only on
  bodies. A body, construction plane, axis or point that `view.highlight` lit by name stays lit through a rename
  (`src/view/refs.ts` `heldRefs`).
  What is lit shows only in the design it was lit in (`Snapshot.design`), as another may have the same step ids.
  `view.highlight` answers `Busy` (call again) when the open tab does not show the caller's last change within 3 s, when a
  newer `view.highlight` came or the app opened another design while it waited for that, and when the tab plays a replay
  whose current step has none of the refs. With some of them there, it lights those and answers `replaying: true`:
  `missing` then speaks of the replay's step, not of the design.

## 7. Seams

- `Kernel` (`src/kernel/kernel.ts`; its operations in `src/kernel/operations.ts`): extrude, revolve, sweep, primitive (a box, cylinder, sphere or torus on a frame; 2026-12-23), boolean, split (a body cut by planes, faces, whole bodies or curves into its connected pieces, of which joinLumps makes the bodies wanted; 2026-12-25, in two calls since 2026-12-28), faceSetTool (the pocket, hole or boss that picked faces close in, as a solid to cut or join again elsewhere, which a pattern of `faces` builds on; 2026-12-25), fillet, a full round, chamfer, shell,
  offsetFaces, transform, section, sectionRegions (the exact regions a plane cuts from a body), sectionPieces (its section curves as exact pieces), measure,
  tessellate, topology, lumps, and the reads reference
  geometry, emboss and face tracking need (edgeCurve, edgePieces, edgesAt, edgeEnds, faceNearest, smoothFaces,
  faceInside, faceGeometry, faceSurfaces, facesShare, faceStays,
  facesAmong, facesAt, faceNormal, faceSlab, wrap, silhouette), holds (whether a point is in a body or on its faces), and meets (whether two bodies touch
  or overlap; 2026-12-13), distance (the shortest distance between two bodies, or chosen faces of each, with a closest
  point on each, optionally with the first body shifted; 2026-12-18), signedDistances (how far points lie from a closed
  solid's skin, negative inside its material, with the closest point and its face; 2026-12-25), memoryBytes
  (what the kernel's memory takes now, of OCCT's 4 GB: past 3 GB, `inspect.parameter_variants` and
  `inspect.parameter_sweep` stop with `KernelFailed` if it grew during the call; 2026-12-25), sweep (a closed section along a planar path, its up held on a fixed direction), sweepPath (a section with holes along a `SpacePath` of lines, arcs and rational Bézier pieces in space, perpendicular, parallel or held on a direction, which `solid.pipe` and `solid.sweep` build on; 2026-12-20), screwSweep (a closed section carried by a screw motion, which `solid.coil` and modelled threads build on; 2026-12-22), triangles (a body's own triangles in double precision), where (whether each of many points is in, on or outside a body) and draftFaces (chosen faces leaned about a plane; all three for `solid.rib` and `solid.web`, 2026-12-25) and revolve
(a section turned about an axis in its plane), which `solid.engrave` builds its tool from (2026-12-13), and for surface
bodies extrudeSheet, thicken and openEdges (2026-12-07; `measure` answers `closed`, and null volume and centre of mass
for a surface body), and readStep and writeStep (a STEP file's solids and surface bodies read, bodies written as named
solids of one product, by OCCT's STEP reader and writer; a mesh body read and written as AP242 tessellated geometry;
2026-12-20), with readStep's `part` frame (each body in its own part's frame), writeStepAssembly (an assembly, each
product written once and placed by its occurrences; 2026-12-20, the extensions plan's "STEP assemblies (after A1)"),
faceDescriptors (surface type, area, axis and radius per face, for matching imported faces across revisions; 2026-12-20),
and meshToSolid (a closed mesh body as a solid of flat faces; 2026-12-20), and for slices T1 to T5 of the surfaces plan
(2026-12-20) the surface tools stitch, unstitch, reverseFaces, offsetFaces (a surface body's faces), patchRegions,
patchEdges, trim, untrim, extend, ruled, blend, boundaryLoop, boundaryNetwork, surfaceCorner (surface fillet and
chamfer), matchSurface and fairFaces, and revolveProfiles, revolveSheet, sweepSheet, loftProfiles and
loftSheet (`loft` and `draft` remain in draft `spec/cad-api.ts` only). Lengths are in mm; the command API
  takes angles in degrees, while requests to the kernel take radians or degrees as typed in `kernel/api`
  and adapters convert. Names an operation gives are rules as data (`NameRule`: a text before the replaced name and one
  after it), never functions, and what a user should hear of a result is a `Notice` in its `notices` (2026-12-28).
  Implementation: `ModuleKernel` (`src/kernel/module.ts`), where every method is a request to NuoCAD's own kernel module
  ([kernel-api.md](kernel-api.md)).
- `SketchSolver` (`src/sketch/solver.ts`): `solve`, optional `determined` and `freedoms`, with `SolveReport { status, dof, redundant, conflicting,
  solver, reason? }` (`solveAfterValueEdit` remains in draft `spec/cad-api.ts` only). Implementation: `KernelSolver`
  (`src/sketch/kernel-solver.ts`), solidcraft's Rust solver behind the requests of `kernel/api` (planegcs until 2026-12-28).
- `ExpressionEvaluator`: `evaluate(expr, parameters)` in mm and degrees, `references(expr)` for the
  memo's input set. Implementation: `expressionEvaluator` (`src/ops/exprFields.ts`) over the ported expression language
  (`src/ops/expr.ts`, step P1 2026-12-20); the design evaluates through its parameter table, and replay's memo keys on
  the numbers a step's expressions come to.

## 8. The example sequence on three surfaces

The same six steps: sketch → rectangle → finish → extrude → fillet → measure, then a parameter edit.

**TypeScript** (`spec/examples/plate.ts`, type-checked against `spec/cad-api.ts`; live runtime in `src/ops/cadops.ts`
`DesignOps`): `buildPlate(ops)`. Each
call passes `meta`; `rect.created.curves` gives `l1…l4`; `plate.edges` gives the twelve edge roles,
of which the four `side:lN|side:lM` are bound into the fillet; `amend` widens the plate and the
bindings survive; a retry with the same `operationId` appends nothing; a stale revision is a
`Conflict`.

**Batch JSON** (`spec/examples/plate.batch.json`, validated): five batchable steps in the draft `command` + `$ref`
format to step 0 (the sketch) and step 3 (the extrude); `inspect.measure` is read-only and is called after the batch.
(At run time, MCP `batch` requires top-level `intent`, uses `id` instead of `command`, and uses `"$0"` / `"$3"`
symbolic references per §5.)

**MCP tool calls** (`nuocad/mcp`, generic tools):

```jsonc
// tools/call execute  {"id":"sketch.create","params":{"plane":"XY","name":"PlateSketch"},"intent":"sketch the plate outline","expected_revision":0,"operationId":"op-1"}
//   → {"feature":"01M5…","revision":1,"head":0,"created_bodies":[],"evaluation":{"status":"ok"}}
// tools/call execute  {"id":"sketch.rectangle.two_point","params":{"p0":[0,0],"p1":[40,30]},"intent":"a 40 by 30 plate","expected_revision":1,"operationId":"op-2"}
//   → {"feature":"01M6…","revision":2,"created":{"points":["p1","p2","p3","p4"],"curves":["l1","l2","l3","l4"],"constraints":["k1","k2","k3","k4","k5"],"dimensions":[]}}
// tools/call execute  {"id":"sketch.finish","params":{},"intent":"done with the outline","expected_revision":2,"operationId":"op-3"}
//   → {"feature":"01M7…","revision":3,"evaluation":{"status":"ok","sketch":{"status":"ok","dof":2,"solver":"solidcraft"}}}
// tools/call execute  {"id":"solid.extrude","params":{"distance":20,"name":"Plate"},"intent":"give the plate its thickness","expected_revision":3,"operationId":"op-4"}
//   → {"feature":"01M8…","revision":4,"name":"Plate","created_bodies":["Plate"],
//      "faces":[{"index":0,"role":"side:l1"},…,{"index":3,"role":"side:l4"},{"index":4,"role":"bottom"},{"index":5,"role":"top"}],
//      "edges":[{"index":0,"role":"bottom|side:l1"},…,{"index":4,"role":"side:l1|side:l2"},…]}
// tools/call execute  {"id":"solid.fillet","params":{"edges":[{"step":"01M8…","role":"side:l1|side:l2"},…],"radius":5},"intent":"round the vertical corners","expected_revision":4,"operationId":"op-5"}
//   → {"feature":"01M9…","revision":5,"changed_bodies":["Plate"],"evaluation":{"status":"ok"}}
// tools/call read     {"id":"inspect.measure","params":{"body":"Plate"}}
//   → {"revision":5,"value":{"bodies":[{"name":"Plate","measures":{"closed":true,"volume_mm3":23570.8,"area_mm2":…,"faces":10,…}}]}}
// tools/call amend    {"step_id":"01M6…","params":{"p1":[50,30]},"intent":"make the plate 50 wide","expected_revision":5,"operationId":"op-6"}
//   → {"revision":6,"head":5,…}  // widens the rectangle in place; the extrude and fillet rebuild automatically
```

Note `revision` advancing by one per mutation and `head` following the last entry; `read` (`inspect.measure`)
changes neither. (The five mutating build steps can also be sent in one `batch` call with top-level `intent`, `id`
per step, and `"$0"` / `"$3"` references; driving a size by a named parameter instead uses `parameters.add` /
`parameters.change` together with a `sketch.dimension` or expression field that references that parameter.)

## 9. What the pilot settled and what is still draft

Settled by `tests/pilot.test.ts`, `tests/cadops-edges.test.ts` and `tests/replay.test.ts`: the `Meta` triad, results as values, the error codes with their
`sideEffects` (originally six of eight in the pilot, now all 12 codes in §3's table including `Unavailable`, `Busy` and `Running`, with `KernelFailed` used across reads/exports and refused joins and `Internal` returned for unexpected defects; a kernel exception in a committed step is `EvaluationFailed`), strict params on the typed methods and on `amend` (an unknown key, an unknown
enum value, a non-number, a coordinate outside ±1,000,000 mm, a length or radius outside
0.000001–1,000,000 mm, or a rectangle side under 0.000001 mm is `BadParams`; a command implemented by hand keeps its own
checks, which the overlay's `paramsSchema` describes, §1), `amend` checked against the merged params (a
key set to `null` is removed, so an extrude's `direction` can give way to a symmetric extent; a body
name cannot be removed, and a fillet cannot be amended to build on itself), idempotent retries answered
before any guard (an `operationId` reused for another request is refused), the open sketch read from
the path (undo and retract reopen it), `sketch.cancel` taking the open sketch away as one retract of its
`sketch.create` that undo brings back, the sketch's own steps reported `retracted` with it (2026-10-25,
`tests/sketch.test.ts`), `sketch.drag` as one step that records no decision (one with a snap records only its snap's
constraints), so replay drags again from the sketch as it then stands, its reply naming how far the grab got
(`dragged: {reached, at}`; 2026-11-15, `tests/drag.test.ts`) and, given `constraint` (the snap it let go on, upstream
`sketch.drag_end`'s), what that snap added in the same step or why it was dropped with the drag kept (`dragged.snap`;
2026-11-16), `sketch.extend` growing one line or arc (`curve`, `at`) or two curves until they meet (`curves`, `at` one
point per curve), its reply naming the point at the stop (`moved`; 2026-11-17, `tests/sketch-modify.test.ts`), `sketch.trim.path` trimming every piece a path (`points`) crosses as one step that records no decision but the drawn curves it trimmed (`decided.trimmed`; curves an earlier Trim, Break, Extend, fillet, chamfer or rounded rectangle made are left out, as an earlier amend renumbers them), so a replay that would trim other drawn curves fails the step, its reply naming each trim, each removed piece and why crossings were passed over (`trimmed`, `removed`, `skipped`; `get_state` leaves the removed pieces out), and `sketch.break` at an end another curve meets separating the two (2026-11-18, `tests/sketch-modify.test.ts`), `sketch.pattern.rectangular` and `sketch.pattern.circular` making associative copies (500 instances at most) whose reply names the `pattern` and a circular pattern's `center` point, an expression string for a count, spacing or angle refused (`BadParams` naming the key; a pattern's values stay numbers, decision 49 of the extensions plan, 2026-12-20), a deleted or trimmed seed, copy or pattern relation ending the pattern and leaving the geometry, a pattern of one instance refused (a rectangular `count` × `count2` of 1, which upstream accepts and a recorded step still replays, or a circular `count` of 0; since 2026-12-25 a circular `count` of 1 keeps the original alone, `tests/sessions/sketch-pattern-count-one`), `sketch.move` of a copy without its seed refused (a copy moved with its seed goes along), and any change that would carry a copy past ±1,000,000 mm refused, naming the range (2026-11-18, review fixes 2026-11-21, `tests/sketch-pattern.test.ts`), `sketch.offset` making copies of a chain of lines and arcs (at most 500 curves), or of a circle, that follow their sources, each side driven by an `offset_distance` dimension and listed in the reply's `sides` (`sketch.toggle_driven` refuses that dimension: it always drives), an amend of `distance` or `distance2` moving the copies under their ids, and a source change or distance that would take a copy past ±1,000,000 mm refused; a trim that would take a whole offset source away is refused, and a trim along a path passes over that crossing (`skipped`) (2026-11-18, `tests/sketch-offset.test.ts`), `sketch.edit` opening a finished sketch as one step whose session its next finish closes, the extrudes on the sketch
waiting for that finish so they rebuild from it, and `sketch.cancel` in a session retracting the step that opened it
(2026-11-16, `tests/sketch-edit.test.ts`), `sketch.toggle_driven` with `driven: false` and a `value` (mm, or degrees for
an angle, or since 2026-12-20 an expression over the design's parameters; NuoCAD's, where upstream's dimension editor follows the switch with `parameters.change` in the same undo step; since 2026-12-27 `sketch` may name a finished sketch while none is open: it is opened, changed and finished as one undo step, `tests/sessions/finished-sketch-dimension`)
making a reference drive again at that value in one step, and setting the value of a dimension that already drives,
refused when the step makes it a reference, for a non-number, or for a size not above zero; a negative distance
(distance, horizontal, vertical, point to line) flips its free side to the other side of its reference at the magnitude,
which the dimension keeps, as upstream's `parameters.change` does (2026-11-23), an amend of the step reading its sign
from the side the point is on now (a positive value keeps it, a negative one turns it over), and is refused when both sides are fixed
(2026-11-18, 2026-11-21 and 2026-11-23, `tests/sketch-create.test.ts`, `tests/sketcher-ui.test.ts`), roles for an extrude's faces and edges, conflicts as entries
with a `conflictKey` for every reference kind (role, index, `{all}`), a rebind to a later producer
(a deferred step waits for its producers and, if it reads or changes bodies, for earlier steps still waiting to
change bodies or place another copy of a component, with the exceptions in [Replay](design.md#replay)),
dependents of an unbuilt step skipped rather than orphaned, committed evaluation failures (a fillet reference
to an edge an earlier fillet rounded away fails loudly), failed builds memoised like built ones, a kernel that starts
again after a WebAssembly trap (the change that crashed it is tried once more, then refused with nothing changed), undo as a head entry over every entry kind, and a symmetric extrude's
`distance` as the total thickness, split evenly about the sketch plane (upstream's default `total_distance`).

Shared agent operations (2027-01-01, `docs/plans/2027-01-01-shared-agent-operations.md`):

- `sketch.slot.arc` refuses a sweep whose round ends would meet (nearly a full turn).
- `sketch.copy` and `sketch.paste` carry a fit spline's tangent handles; `at` places the middle of the copied curves' box.
- `sketch.inspect` reports `world_plane` and each point's `world` coordinates in the whole design's coordinates, also for a
  sketch in a placed component.
- `file.save_mesh` with `objects: "component"` (3MF and GLB) makes two separate objects when two placed components share a
  name; `lay_on` warns when another part of the laid object then reaches below the print bed.
- `inspect.overhang` reports the lowest overhanging place in `at` of `lowest` (with its height above the plate in `height_mm`).
- `timeline.rename` can swap the names of two sketches or construction features in one call.
- `timeline.export_script` with `build_on: "include"` also takes any sketch whose named driven dimension a value reads.
  `timeline.paste` refuses steps that change the timeline itself, modified `targets` in a recipe from the same design (paste
  as exported, then change the copy's with `timeline.edit`), and ambiguous component names. Using `uses` with another imported
  file warns that face names (`f1`, `f2`, …) only count faces in one file. With `translate` (or when pasting into a component
  that stands elsewhere), sketches, basic solids, holes and what follows them go along with points and directions among their
  values, while bodies joined or cut may stay; refused are steps that take their shape from something not copied, sketches
  with 3D curves or tied to the design's origin, and—where the copy turns—bevels of two sizes. A copied sketch that no longer
  follows its face or plane is named in `warnings`.
- `component.break_link` keeps feature names given by `timeline.rename` and keeps the history of a linked design whose
  sketches moved after they were used. `component.extract` keeps those given names too, never takes a file that a link finds
  beside a moved design, returns `Conflict` on a stale call, and takes back a failed write only while the file on disk is
  still what it wrote. `component.apply_position` with `occurrences` naming a mirror alone refuses and names the placement
  it mirrors.

Draft-contract breaks, each an owner decision recorded in the ledger row's `notes`:

- 2027-01-01, solidcraft `ca999a7d` (following upstream; ledger rows `sketch.constraint.coincident`, `.tangent`, `.curvature`
  and `.concentric`, and `sketch.trim`): these take splines and ellipses where they refused them, and `sketch.solve` and
  `sketch.inspect` list in `inactive` the Curvature constraints whose curves no longer share an end. Two results change: a
  Tangent of a spline whose curves no longer share an end was left out of the solve and now holds, so they touch somewhere along
  them; and Trim of a curve that a spline cuts holds the new end on the spline, so the sketch has fewer degrees of freedom than
  before, except at a crossing with a spline or an ellipse that the trimmed line or arc is tangent to elsewhere (holding it there
  would move the touch to the cut and bend both).
- 2026-12-31 (the owner's decision: no backwards compatibility while NuoCAD is an alpha): a design saved by an earlier
  version is read by today's rules. A step no longer records which rules it was made under, so one saved before a rule
  changed can build another shape, or fail with its reason, where it kept its old result, and so can a step whose sketch or source is edited now, which gives
  what the same steps drawn anew give: the corners of a chamfer, a pipe
  and a sweep; the profiles an extrude takes by default and those where outlines touch; a match, a mutual trim and a patch;
  the start of a thread; the mass of a mirrored body; an offset plane whose lost base plane was answered with a face; the
  sign of an angle and the side of a distance that an amend turned over; a drag of a circle's edge and the copy of a
  rounded outline; the faces of an imported OBJ or PLY and the nodes of a glTF. An open design is repaired by an `amend`
  or by undo. One such record stays: a STEP import made before units like the converted inch were read keeps its size
  (`complex_unit_factors`, under "file.insert_step" above).
- 2026-12-30, solidcraft `ca999a7d` (following upstream #40156, #36298 and #39806; ledger rows `solid.split_body`,
  `surface.match` and `solid.mirror`): three defaults changed. Split Body without `keep_name_at`
  leaves the body's name on the largest piece, where the piece on the plane's front side had it. Surface Match keeps the
  sheet's other faces (`keep_other_faces: false` leaves the rebuilt face alone, as before). A mirrored copy of a body left
  out of the mass (`body.mass`, `include: false`) is left out too, where it counted.
- 2026-12-25, solidcraft `0b976da3` (following upstream #28499 and #33947; ledger row `parameters.change`): a
  parameter change that a sketch cannot take is refused and every value stays as it was, also in a batch and an
  import. A sketch cannot take a change that leaves its constraints in conflict, turns a length negative or shrinks a
  curve to a point. Before, the change landed with a warning: the dimension that no longer fitted was left out, and a
  negative length was drawn at its magnitude. Only a sketch whose own values the change moved refuses it. A solid step
  that the change breaks, or a sketch broken by geometry it follows, still lands with its step failed. A saved design
  with a sketch that is broken already opens and stays editable (`src/ops/sketchTakes.ts`,
  `tests/parameters-refused.test.ts`).
- 2026-12-25, solidcraft `0b976da3` (following upstream #35110 and #34854; ledger row `solid.chamfer`): where three
  chamfers meet at a corner they run on to a point (`corner: "mitre"`, the default; `"miter"` is an alias), where the
  corner was cut flat before. `corner: "chamfer"` cuts it flat, for chamfers of equal distances only. A corner the
  kernel cannot run to a point stays flat with a warning (`src/ops/chamfer.ts`, `tests/chamfer-corner.test.ts`).
- 2026-12-23 (NuoCAD's own rule, stricter than solidcraft `b01cd951`, which guards Combine alone; the owner's decision,
  recorded in `docs/plans/2026-11-18-extensions-mesh-assemblies.md` under "Combine" instead of the ledger): a join that
  would take a body it uses up out of other placements of its component, or of a component that holds it, fails with the
  reason; before, the body went from every placement without a word. A saved design that holds such a join opens with
  that step failed; an `amend` with other `targets` (for a Combine, `keep_tools: true`) repairs it.

- 2026-12-18, solidcraft `b01cd951` (following upstream 082ddf5740, e0e562c8c2, 3680647ea1 and c7ffca3d2a; the owner's
  decision to port all of `far`, breaks allowed): `sketch.dimension` of a point and a circle or arc with `type` or
  `orientation` horizontal or vertical measures along that axis, where it measured aligned whatever was asked; a
  slot's two caps asked for along x or y measure their centres, where they measured the gap between the edges; and
  `aligned` as `type` or `orientation` is the distance wherever the text lies. Replay reruns the step, so a saved
  design with such a dimension now holds the distance along the axis.

- 2026-12-30, solidcraft `ca999a7d` (following upstream #43338 and #41863): the copy `sketch.offset` made of a rounded
  outline follows it when it gets a corner, where the edit was refused or a drag stopped. An inside
  arc whose radius is no larger than the distance is left out of the copy, which meets there in a corner; an edit that
  gives it room again is refused.
- 2026-12-30, solidcraft `ca999a7d` (following upstream #37729): `solid.fillet` and `solid.chamfer` record how each picked
  edge lies (`decided.edge_places`: its midpoint and the faces at its ends), and so does an answer to a conflict of theirs.
  When an edit cuts that edge in more or fewer pieces, which numbers the pieces anew, the step stays on the piece picked,
  and where that can't be told it is a conflict that asks for the edge; it used to go to whichever piece had the name.
  A step without such a record (a log written by hand) takes the name, until its `edges` are picked again.
- 2026-12-30, solidcraft `ca999a7d` (following upstream #41105 and #41529): a step that picks `profiles` records each
  region's holes and the closed outlines beside it. When another curve comes to cut the region's outline, the step is
  built from the pieces inside it without those, and its warning says so, where it failed. A step
  without such a record fails, until its `profiles` are picked again.
- 2026-12-18, solidcraft `b01cd951` (following upstream `select_profiles` and `default_extrude_profiles`; the owner's
  decision to follow upstream): an extrude, emboss or surface extrude that names no profiles, or names `"all"`, takes
  the profiles of what was drawn: curves a Project or an Include made are left out (an Intersect's count as drawn), and
  count only when the drawn curves alone close nothing. A join over a projected outline and its inward offset so fills
  the centre where it built the rim before, and its reply (made or amended) says how to pick the rim (upstream
  1dd68b6210, 4ad76b754d, #32645). A sketch view's `material` marks the regions of the sketch that lie in what the default
  takes. A saved design whose default extrude read a projected outline builds differently.

- 2026-12-13, solidcraft `0d753a90` (following upstream #20489, refined by #24862; the owner's decision of 2026-12-13):
  a new point a drawing command places exactly on an existing point (`connect: true`, the default) is merged into it:
  the new curve is built on the existing point, and no Coincident ties them. Where either point is the origin, fixed
  (Fix), linked, or held by a pattern or an offset, a Coincident ties them as before. `sketch.constraint.coincident` on
  two points that curves are built on merges them once the solve holds, the older point staying where the solve put
  it: the reply's `merged` names it and `created` lists no constraint; a Coincident the sketch already holds
  (redundant), or one on a protected point, is added as before. A curve's own point merged away is still found by
  its role (`l2.start` names the point `l2` starts at), and Tangent at an end takes the curve its `<curve>.start` or
  `.end` names (upstream end_owner). The step records each merge (`merged`, `coincidentMerge` in its decision): a
  replay merges again where the point it joined is still there, ties it where a merge is no longer allowed, and keeps
  the step's own point where the point it joined is gone. A step recorded before keeps the Coincident it recorded.

- 2026-11-19, solidcraft `578451de` (following upstream 935fe72f8, #18281; the owner's decision of 2026-11-18):
  `sketch.constraint.coincident` on two lines makes them collinear (a `collinear` constraint; the second line moves
  onto the first one's line, the first staying) where it joined their closest end points before. Two lines a Collinear
  constraint already holds, and a line with a circle or arc, are refused (`BadParams`, nothing lands). A step recorded
  before replays the coincident constraint it recorded.

- 2026-11-18, solidcraft `578451de` (following upstream #17968): `sketch.create` refuses a `name` another sketch on the
  path already has, ASCII case ignored (`PlateSketch` and `platesketch` clash), and so does an `amend` that renames a
  sketch onto one (`BadParams` at `/name`, nothing lands). Both landed before, and `sketch.edit` by that name was then
  refused because the name matched more than one sketch. A name is free again once its sketch leaves the path (undo,
  Cancel Sketch, retract). The check runs when a step lands, never on replay, so a log written earlier with two
  sketches of one name still replays. A body may share a sketch's name, and `sketch.edit` still finds a sketch by its
  name with case matched exactly.

- 2026-11-17, solidcraft `122f1135` (following upstream `profiles.rs`): curves that cross, touch or end on each other's
  interior are cut there, and the regions they bound are profiles; such a sketch had none before (`profileError` named
  the crossing curves), so an extrude of it failed where it now builds. A `{curves}` pick matches the curves round a
  region as a set, pieces of a cut curve counting as the curve; where several regions match (both halves of a disc cut
  by a line), exact repeats decide, else the step fails and says to pick by a point. `profiles` also takes
  `{point: [x, y]}` (the innermost profile whose material holds the point), recorded by its curves when those name one
  region. A sketch view's profile carries `pick`, the pick that names it alone, and `material`, whether an extrude naming
  no profiles takes it.

- 2026-11-14, solidcraft `22aa00d0` (following upstream): the first length dimension of an unsized sketch
  (`sketch.dimension` with `scale_sketch`) scales a drawing that nothing ties to the origin about the middle of its
  points, so it keeps its place (#11043); a drawing tied to the origin (joined to it by a curve or a driving
  constraint, or whenever a driving constraint holds any point to the origin, as upstream's `tied_to_axes`), or
  `scale_about_origin: true`, still scales about the origin. NuoCAD deviates in one case: a first dimension measured from the origin also scales about the
  origin (upstream decides the pivot before the dimension exists, so it scales about the middle, or refuses the scale
  when linked axes check it, and the solve then distorts the drawing). The step records that the rule picked the pivot
  (`scaledAbout: "middle"`), and replay runs the rule again on the sketch as it stands; `scale_about_origin` and a
  dimension from the origin record none and replay about the origin, as decided. A lone circle's first radius or diameter scales nothing (#11438). `sketch.line` refuses ends closer than
  the connect distance (1e-6 mm, was 1e-9) as a zero-length line (#11595), and ends that would each be tied to the same
  existing point.

- 2026-10-25, solidcraft `2741cd9a` (following upstream): `solid.extrude` without `profiles` treats a loop inside
  another as its hole and a loop inside that hole as material again (#5172), and records the regions it took (since
  2026-11-16 it records `"nested"`, the rule itself, which replay runs again on the sketch as it stands, so it follows
  Edit Sketch). A repeated profile index, more picks than
  the sketch has profiles, an index it does not have, or a pick that is neither an index nor `{curves: [ids]}` is
  refused (`BadParams`, nothing lands; #5023) where the step landed failed. `sketch.constraint.midpoint` with a point picked before its line moves the point to the line's
  middle (#5011) where the line turned about its far end; a recorded step replays what it recorded.

- 2026-10-20, `solid.extrude`: with `extent: "symmetric"`, `distance` is the total thickness. The pilot read
  it per side before, so a log written earlier builds half as thick on replay; double the distance of
  those steps. Upstream's `legacy_per_side` is not offered.
- 2026-10-20, sketches (the sketch tools unit, aligning with upstream): constraint and dimension ids are `k1`…
  (they were `c1`…, which upstream gives circles); every sketch has the fixed point `origin`, and a point a
  command places exactly on an existing one is tied to it (`connect: true`), so a rectangle drawn from the
  origin now creates five constraints; a sketch edit that does not apply is refused (`BadParams`, nothing
  lands) instead of landing as a failed step, its `context` carrying the evaluator's `reason` and, for a
  dimension the sketch already determines, `cause: "determined"`; sketch edits, index picks and rebinds by
  index record what they decided when they land (§4), so an amend or retract of an earlier step lands and
  later steps keep what they named (a step on an entity that is gone fails loudly; a tie to it goes with
  it; a fix pins its points where they are then); fix and construction steps record the value they took
  (`fixed`, `value`); a value-only amend of a driving dimension, or of a dimensioned shape's typed values, keeps
  what it recorded (keys sent back unchanged, or with their default, change nothing), as does any amend that leaves what a
  driving dimension measures, and one of a reference is refused (a dimension step's
  lands when it sets `driven: false`); since 2026-12-24 an amended distance stays on the side it stands on, whatever it
  measures from then on, a negative value turns it over, and one with no place on that side is refused; an amend
  may not remove `fixed` or `value`; geometry steps report the sketch's solve (`evaluation.sketch`); a sketch with several closed loops extrudes (all profiles, or the `profiles`
  picked) where the pilot refused it.

Draft until their units are ported: every `paramsSchema: null` entry (currently 234 of 606 commands in the overlay;
372 have authored, code or registry schemas, including the ported sketch vocabulary authored 2026-11-18, and
`tests/params-schema.test.ts` holds each to the keys its command takes and to every call the recorded sessions and
oracle cases make), the cap-role
rule and blend-face roles (`parameters.*` and the `ExpressionEvaluator` were ported 2026-12-20, step P1). The extrude's `to`, `through_all`, `distance2`,
`through_all2`, `taper` and `taper2` were ported 2026-12-14 (CHANGELOG "Extrude extents"); `to2`, `from`, `to_next`
and the start offset stay refused.

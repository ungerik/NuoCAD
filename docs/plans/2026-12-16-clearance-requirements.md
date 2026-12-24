# Clearance, interference and requirements that survive replay

**Status:** decided 2026-12-16 (Q3 revised 2026-12-18); approved 2026-12-18. R0 (this plan, design.md), R1
(`inspect.clearance`), R1b (`inspect.gap`), R2 (`inspect.interference`), R3 (the `requirement` entry, its evaluation and
commands), R4 (the weakening guard; upstream's intended contacts), R5 (surfacing, the export warning) and R6 (the UI)
built 2026-12-18. Upstream reference: the ledger pin `0d753a90`; the Interference dialog and intended contacts follow
`b01cd9515700`.

The owner asked for two linked pieces of work:

1. Port `inspect.clearance` (`crates/engine/src/cmd/clearance.rs:28`) and `inspect.interference`
   (`crates/engine/src/cmd/interference.rs`, registered in `joints.rs:237`). Both are in scope (`inspect`, porting
   guide §1) and `not_started` in the ledger.
2. Make clearance requirements part of construction: a requirement is written into the log once, checked again on
   every replay, names the steps and face roles it measures, and either holds or fails loudly. It never goes stale
   silently.

## Where this came from

OpenAI's Physical Engineering plugin (its `SKILL.md`, `references/fit.md` and `references/tool-exchange.md`) builds
its verification on clearance and interference checks against an explicit limit: the minimum distance and the closest
points, the overlap solid kept as evidence, the gap checked even when the overlap volume is 0, missing evidence
counted as unknown, "never weaken limits or edit a checker to obtain a pass", "keep the failure", and a pass that
covers only the stated limits. It works on files: a frozen checker runs on new STEP exports by hand, and staleness is
traced through file hashes.

NuoCAD's log knows which step made which face, so the same contract can live inside construction instead of beside it.
design.md already has the pieces: the `requirement` entry (§Requirements), the inert rule, binding diff, and the note
in §Binding diff that cross-step interference is "assertions' job, not binding diff's".

## Decisions

- **Q1 (2026-12-16): a requirement is a `requirement` log entry**, not an op step and not a project-file side table.
  It carries a `stepId` so `amend`, `retract`, undo and conflict keys work on it unchanged. Upstream's intended-overlap
  declaration (`exclude_pairs` with a reason, kept for the session) becomes such an entry too: a deliberate departure,
  so the declaration survives a reload. *(Superseded 2026-12-18 for the declaration only: upstream solidcraft shipped
  intended contacts saved in the design, `assembly.intended_contact.add/remove/list` (#32248, at `b01cd951`), which
  meets the same aim. NuoCAD ports those, its sides bound by the steps that made the bodies, in place of a `contact`
  requirement: prefer upstream's names and shapes, keep references that survive renames.)*
- **Q2 (2026-12-16): limits are not weakened silently.** An amend that loosens a check, or the retraction of a failing
  requirement, is refused unless it carries `weaken: {reason}`. History marks a weakening made while the requirement
  was failing.
- **Q3 (2026-12-16, revised 2026-12-18): an export with a failing requirement warns and asks; it is not refused.**
  `fail`, `conflict` and `unknown` requirements make `file.save_mesh` and `sketch.export_dxf` stop before writing
  and ask whether to proceed; the app asks in a confirm dialog, an agent repeats the call with `proceed: true` after
  asking its user. The existing refusal while a step doesn't build (`exportGateError`) stays as it is (owner,
  2026-12-18).
- **Q4 (2026-12-16): v1 has face narrowing, allowances and directional gaps.** Statistical stacking (RSS) and sweeps
  through a joint's motion come later.

## What exists and is reused

- **Kernel**: `meets()` (`src/kernel/replicad.ts`) already runs `BRepExtrema_DistShapeShape`; `facesAt(body, point)`
  maps a point to face indices; `boolean("intersect", …)` gives an overlap solid and `measure()` its volume, area and
  bounding box. `PointOnShape1/2` (the closest points) must be checked in the OCCT build when R1 starts.
- **Face names**: `Topology.faces[i].role`, and booleans that name each face after the step it came from, so a closest
  pair reads as `{step, role}` on each side.
- **Body identity**: a body is known by its maker step (`ReplayState.makerOf`), so a rename keeps every operand.
- **Log**: `Entry` and `fold()` (`src/log/document.ts`); `amend` and `retract` in `src/ops/cadops.ts` take any
  stepId; conflicts use `conflictKey(owner, ref)` and resolutions.
- **Reporting**: notices (`src/ops/notices.ts`), the change report (`src/ops/changed.ts`, which has `metadata` since
  #50), `warnings` on mutation results.
- **Export**: `exportGateError` (`src/ops/dxfops.ts`) with its three callers (`cadops.ts` for DXF,
  `src/ops/commands/file.save_mesh.ts` for STL and 3MF, `src/ui/dxfExport.ts`), and the export evidence records
  (`src/project/evidence.ts`, `evidence.jsonl`: command, params, log revision, SHA-256).
- **Commands**: `defineCommand` for reads (as `inspect.measure`), `OWN_COMMANDS` for NuoCAD-only ids.

## Part 1: the inspect commands (port)

### `inspect.clearance` (a read)

Upstream's params with upstream's meaning: `bodies`, `against` and `pairs` choose what is checked; `clearance` (mm,
default 0); `min_volume` (mm³, default 0.01); `tolerance` (default 1e-6, a smaller gap counts as contact); `nearest`.
Upstream's result fields and units: `overlaps[{a, b, volume_mm3, area_mm2, bbox, center}]`,
`near[{a, b, distance_mm, from, to, overlap_mm3?, exact}]`, `nearest`, `unchecked` with `unchecked_count`,
`pairs_checked`, `pairs_reused`, `pairs_pruned`, `pairs_tested`, `ms` and `note`.

Refused by name, each with its reason: `skip_within` and `envelopes` (until components and occurrences), and
`ignore_thread_engagement` (NuoCAD has no library threads; `thread_engagements` and `thread_hand_mismatches` are
always `[]`). *(As built: all three are taken with upstream's meaning rather than refused; `skip_within` works as
upstream's since occurrences (the extensions plan's A1, 2026-12-20), and `envelopes` and `ignore_thread_engagement`
change nothing.)*

NuoCAD adds fields upstream's readers can ignore:

- `a_side` and `b_side` on each near pair and overlap: `{maker, faces: [{step, role}], at}`, the maker step of each
  body and the faces under the closest point (several at an edge or a vertex).
- `requirement` on each row: ready-to-pass params for `requirement.clearance`, the "make this a requirement" path.
  *(Not built: a row cannot know the prose a requirement needs, and `a`, `b` and the clearance are on the row already.
  The app's path is the Interference dialog's Make requirement.)*

Pairs are pruned by bounding boxes grown by the clearance, then measured exactly; overlaps are measured with
`intersect`. A pair cache keyed by the identity of the two bodies plus the settings stands in for upstream's
`PairCache` (bodies are immutable). Upstream's mesh pruning, thread pool and memory guard are not ported: a design
holds tens of bodies, not 20,000.

### `inspect.interference` (a read)

`bodies`, `against` (including `"*"`), `budget_s` and `exclude_pairs`. Result: `interferences[{…overlap, intent}]`,
`count`, `checked`, `unchecked`, `pairs_*`, `budget_exceeded`, `truncated`, `ms`. `a_part` and `b_part` are the root
component until components exist. *(Since A1, 2026-12-20: each names its body's component and the path of placements
it stands at.)* `exclude_pairs` stays a call-only filter (a reason is not kept: a read writes
nothing); a pair saved with `assembly.intended_contact.add` is "intended: declared (reason)", a pair a Combine takes
"intended: combined by <step>". `inspect.clearance` lists saved pairs apart, under `intended` (upstream #32248).

### Overlap evidence

With `evidence: true` (NuoCAD's) the overlap solid is drawn as a viewport overlay only: red, not a body, not in the
log, not selectable. "Keep the failure" is met by the log: replay is deterministic, so opening the failing revision
rebuilds the exact evidence, and no stored evidence file can go stale. *(Built 2026-12-18 on `inspect.clearance`: each
overlap, and each intended pair that overlaps, carries `evidence_mesh`, the shared volume's triangles at upstream's
chord of 0.2 % of its size; the app draws them red through the bodies, only while the design is at the revision they
were worked out for.)*

### `inspect.gap` (NuoCAD's own, a read)

The same measurement a requirement makes (below), for an agent or the dialog to try before writing one: `a`, `b`,
`along?`, faces on either side.

## Part 2: requirements in construction

### The entry

```ts
| ({ kind: "requirement"; stepId: string;   // minted like a step id
     prose: string;                         // the why, mandatory
     source?: string;                       // a knowledge-unit anchor, a drawing, "stated by <author>"
     check?: Check;                         // absent: inert design rationale
   } & EntryMeta)

type Operand = { body: string /* maker step id */; faces?: { step: string; role: string }[] };
type Along = { axis: "x" | "y" | "z" | "-x" | "-y" | "-z" | [number, number, number] }
           | { normal: { step: string; role: string } };          // a planar face's outward normal
type Check =
  | { check: "clearance"; a: Operand[]; b: Operand[]; min_mm: number; max_mm?: number; along?: Along;
      allowances?: { label: string; mm: number; source?: string }[] }
  | { check: "no_overlap"; a: Operand[]; b: Operand[] }
  | { check: "contact"; a: Operand[]; b: Operand[]; reason: string };
```

*(Built 2026-12-18 in a flatter form: `{kind: "requirement", stepId, check?: "clearance" | "no_overlap", params:
{prose, source?, a, b, a_faces?, b_faces?, along?, min_mm, max_mm?, allowances?}, decided?: {a, b, weakened?}}`, one
body per side by name in `params` and by maker step in `decided`, so an amend merges params as it does a step's. The
`contact` check is upstream's intended contact instead (Q1's note). The calls are `requirement.clearance`,
`requirement.no_overlap` and `requirement.rationale` (no check: inert).)*

`fold()` collects requirements into `Folded.requirements`, never into `steps`: a requirement builds no geometry and
has no timeline row. It is evaluated against the end of the path (the design at head), wherever it was appended,
because it states what the finished design must satisfy; an undo past it takes it off the path like any entry. The
typed `check` stands in for design.md's `evaluates: "<expr>"` until `expr.evaluate` exists; both forms coexist then.

### What is measured

- **Shortest 3D gap** (no `along`): the distance between the operand sets on the exact faces; with `faces`, only those.
- **Directional gap** (`along`): how far `a` can travel along the direction before it touches `b`, the plugin's "axial
  gap above the chip, not the sidewall". Conservative advancement on the B-rep: t₀ = 0, tₖ₊₁ = tₖ + dist(a + tₖ·dir, b),
  each step safe because no point of `a` moves further than the shortest gap; stop below 1e-6 mm. The search is bounded
  by the operands' boxes along the direction, and a walk that has not settled within 1024 steps (a long slide past `b`
  at a hair's distance) is `unknown`. *(Built 2026-12-18: the bisection on `meets()` first planned for grazing cases is
  left out, because once `a` has passed through `b` a contact test no longer brackets the first contact; the step cap
  takes its place.)* It reports t*, the contact points and their faces as `{step, role}`,
  with the shortest gap beside it. Nothing of `b` ahead of `a` gives `unknown`, never a pass. Bodies that already
  overlap fail as an overlap. A `normal` on a face that is not planar gives `unknown`; a lost face is a conflict.
- **Worst-case gap** = nominal − Σ allowances (how far the surfaces may move toward each other: print tolerance per
  side, a fit deviation, play). No ISO 286 tables: a fit comes in only as numbers with a `source`.
- **Pass** when `worst ≥ min_mm` (inclusive, epsilon 1e-6 mm) and, with a band, `nominal ≤ max_mm`. An overlap always
  fails `clearance` and `no_overlap`, even with `min_mm: 0`. *(Built 2026-12-18: a shared volume of at most 1e-9 ×
  the larger body's box diagonal cubed is contact, not an overlap, as inspect.interference's threshold, so a touching
  pair's numerical sliver does not fail.)* Every result states `measured: "shortest_3d" | "along"`
  and the direction it used.

### Statuses on replay

| On replay | Status |
|---|---|
| Evaluates and holds | `pass`, with the margin (`worst − min`), the closest faces and the revision |
| Evaluates and does not hold | `fail`, with the margin, the closest faces, the overlap volume if any |
| An operand's maker is gone (retracted, consumed by a combine, cut away), or a face operand's `{step, role}` no longer resolves | `conflict` (orphan): `conflictKey(requirementId, ref)`; a resolution rebinds the operand or retracts the requirement. *(Built 2026-12-18: the verdict says why and lists the roles the step has now; an amend that names the body now mends it, which is no loosening, or a retract takes it out.)* |
| The step has several faces of the operand's name (`side`, `side#2`), and which one was picked can't be told: another step cuts the face now, or one cuts it into more or fewer pieces, they lie another way round one another, or a face that told the one picked from the others is no longer beside it, or is beside it now and was beside the others | `conflict`: pick the face again. Two that traded names, as they do where rounding or a slight lean decides which comes first, are told apart, and the one picked is measured: `decided.picked` holds, for each step that numbered them, the step, how many they are, the mean direction from the face to the others, the names of the faces beside it that tell it from them and, where those tell nothing, whether it is the larger or the smaller. Not noticed is a body turned over before the cut whose faces of one name have the same faces beside them and nearly the same size, as the halves of a grooved ball: the requirement is measured from the other half (`TODOS.md`). A requirement saved without it (0.4.0 and before) has it read from the design as it stood when the face was sent (`recalled`, `src/ops/cadops.ts`); its next amend saves it. A strip is the one on its side of the cuts beside it: a cut moved across the place picked takes the requirement along, to what is left on that side. The steps count one by one, since a later turn or copy carries the names on whichever way round the faces come to lie. A linked file's update picks anew only the faces it matched *(built 2026-12-24)* |
| A face operand resolves but moved beyond tolerance (an array or param-driven face) | `suspect`, as binding diff defines it; body operands are orphan-only, because moving is what a clearance measures. *(Not built yet: a face that moved is measured where it is.)* |
| The step that builds an operand failed or was skipped | `unknown`, naming the step; never `pass`. *(Built: any step on the path that does not build makes every pass or fail `unknown`, as the design is then not what the log describes.)* |
| The kernel cannot measure (open body, mesh body) | `unknown`, with the reason |
| No `check` | `inert`, shown as inert, never as passing |

Every verdict carries what it covers: the limits as folded, the operand makers and their step hashes, the revision.
Evaluation runs after the steps, memoised on (the requirement as folded, the memo hash of each operand's building
step, the resolutions); like assertions it does not run per frame during a widget drag and settles on release.
Results go in `ReplayState.requirements`, beside `metadata`.

### Weakening (Q2)

An amend that lowers `min_mm`, raises `max_mm`, shrinks allowances, drops faces or operands, or turns a clearance into
a `contact`, is refused without `weaken: {reason}`; so is retracting a failing requirement. *(Built 2026-12-18: also
another direction, or a direction where the shortest gap was measured, and other bodies, except in place of a body the
design no longer has; a retract needs the reason while the requirement fails, conflicts or is unknown. The reasons
live in the requirement's `decided.weakened`, so undo takes one back with its amend.)* The reason is stored in
the entry; `requirement.list` with `history: true` shows each weakening, and "weakened while failing" when it was. A
design property step refuses every amend (#50); requirements go through the same per-kind amend hook in
`cadops.amend`.

### Surfacing

- **Mutation results**: notices `requirement_failed` (passing or new, fails now), `requirement_unknown`,
  `requirement_conflict`, naming the ids; `changed.requirements` lists status transitions; `warnings` lists every
  requirement that is not passing.
- **Reads**: `requirement.list` (prose, source, check, status, margin, closest faces, covers, history); `get_state`
  carries `requirements: {pass, fail, unknown, conflict, inert}`.
  *(Built 2026-12-18: `get_state` also carries `requirement_rows`, one flat row per requirement, for the app; the
  recorded sessions' fingerprint compares the counts.)*
- **UI**: a Requirements panel with status chips (a row highlights the two closest faces, shows the gap and the
  overlay); "Make requirement" on each clearance or interference row; a Clearance dialog in SOLID › INSPECT beside
  Measure; a failing count in the status bar that stays until it passes, never a toast. The interference UI also has a
  row in the UI port backlog (`2026-12-13-ui-port-backlog.md`, "Simulation and analysis").
  *(Built 2026-12-18, `src/ui/interference.ts`: the Clearance dialog is upstream's Interference dialog
  (`dialogs_assembly.rs` at `b01cd9515700`, SOLID › INSPECT, promoted beside Measure), which runs `inspect.clearance`:
  Bodies (all when none), Clearance, Compute, the groups too close, nearest, interferes, not checked and intended, Copy
  CSV, and Mark intended / Unmark; NuoCAD adds Make requirement (Minimum gap, defaulting to the clearance, and the
  requirement's prose) for the chosen pair. The panel is a Requirements folder in the browser, a status mark on each
  row; a click lights the two bodies and draws the gap between the closest points (green or red) and any shared
  volume; its menu removes a requirement, asking why when it is not met. The count sits beside the status line and
  names each requirement in its tooltip. No new recorded session: every command the UI calls is in the requirements
  and interference sessions.)*

### Export (Q3, revised)

`file.save_mesh` and `sketch.export_dxf` check requirements after `exportGateError`, which keeps refusing steps that
don't build. With any `fail`, `conflict` or `unknown` requirement and no `proceed: true`, nothing is written: the
result is `requirements_not_met`, listing each requirement's id, prose, status and margin, with a hint to ask the
user and repeat with `proceed: true`. The app shows the same list in a confirm dialog (Export anyway / Cancel). With
`proceed: true` the file is written, the result keeps the list as warnings, and the evidence record holds each
requirement at that revision (id, status, limits, nominal and worst gap, margin, measured kind) and
`requirements_unmet: [ids]`. `pass` and `inert` never warn. `file.save` is never checked: commit broken, ship
knowingly. *(Built 2026-12-18: the refusal is a `Disabled` error whose context has `reason: "requirements_not_met"`,
the `requirements` and `satisfiedBy: "proceed: true"`; with `proceed` the result names them in `requirements_unmet`
rather than in `warnings`, which a read result does not have. In the app, Export DXF asks with the browser's confirm
and Save as mesh lists them in its dialog, whose OK reads "Save anyway"; the evidence record keeps `get_state`'s rows
and the ids of those unmet.)*

### Design properties (#50)

`material` and `finish` stay free text and never set allowances: no manufacturing defaults. The requirement report and
evidence name the log revision and the human `revision` property when one is set. Requirements are not written into
3MF metadata (the extensions plan's design-properties table already says "don't": the log and the evidence record
carry them).

### Authoring paths

All end in one `requirement.clearance`, `.no_overlap` or `.rationale` call that appends the entry (an intended contact:
`assembly.intended_contact.add`): from the Interference dialog's Make requirement, from an agent's own call, and later
from a knowledge unit that carries a check template with `prose` and `source`.

### Occurrences (after components and occurrences, not built now)

An operand gains `occurrence` (an id, which survives renames); evaluation applies the occurrence's world transform,
and the memo key includes it. `skip_within` and `envelopes` come with components. `inspect.sweep_clearance` adds
`through: {joint, range}`, so a requirement holds over a motion ("clears at one angle, clips 18° later").
*(Built 2026-12-20 with the extensions plan's A1, in another form: the checks and the requirements measure every
placement of a body where it stands, a further one named by its occurrence path ("Block (Bracket:2)"); a requirement
still names a body and holds over every pair of its placements within one copy of the part both sit in, its verdict
the worst pair's. An operand naming one occurrence, `envelopes` and `inspect.sweep_clearance` are not built.)*

## Units

Each unit lands with its tests and, for a new command, a recorded session; `scripts/test.sh --all` passes before each
commit. CHANGELOG names the solidcraft commit `0d753a903ace19a2d8c0ddee6f98d845df70b223` for R1 and R2.

| Unit | What | Tests |
|---|---|---|
| **R0** | design.md and this plan | `scripts/test.sh --docs` |
| **R1** | Kernel `distance(a, b, faces?)` → `{distance, from, to}`, `facesAt` → roles; `inspect.clearance`; its ledger row | through `PilotCadOps`: two boxes 2 mm apart (2 ± 1e-6, faces named), overlapping boxes (volume oracle), contact (0), `pairs`/`against`, refused params; a session |
| **R1b** | Kernel `distance` with a `shift`, the directional gap, `inspect.gap` | a box above a box, axial gap 3 and sidewall gap 1 (along 3 ± 1e-6, shortest 1); a tilted direction; nothing ahead → unknown; grazing converges within the cap; a `normal` follows a rotated face; a session |
| **R2** | `inspect.interference`; its ledger row | overlap count and volume, `"*"`, exclusion; a session |
| **R3** | The entry, `fold()`, evaluation in replay, the statuses, `requirement.clearance`/`.no_overlap`/`.rationale`, `requirement.list` | pass → amend the extrude so it fails → notice; retract the operand's step → conflict → a resolution rebinds; failed producer → unknown; rename → still bound; undo past it; a session where a parameter edit breaks a requirement |
| **R4** | Weakening guard and history; upstream's intended contacts (`assembly.intended_contact.*`) feeding interference intent and clearance's `intended` | loosening without `weaken` refused; with it, history shows "weakened while failing" |
| **R5** | Notices, `changed`, `warnings`, `get_state`; the export warning and `proceed` for its three callers; requirements in the evidence record | each code; export without `proceed` writes nothing and lists them, with `proceed` writes and records `requirements_unmet` |
| **R6** | UI: Clearance dialog (upstream's Interference dialog), Requirements panel (a browser folder), "Make requirement", overlay, the not-met count, the export confirm dialog (R5) | `tests/ui-interference.test.ts`, `tests/clearance.test.ts` (evidence) |

## Verification

Oracle values from upstream's semantics: the distance between known boxes and cylinders, the overlap volume of two
offset cubes, with explicit tolerances. By hand in the app: two extrudes with a 0.5 mm requirement; drag the extrude
height until it fails; the panel turns red and stays red; undo and it passes; export asks before writing.

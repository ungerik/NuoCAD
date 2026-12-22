# Plan: BenchCAD's parts as test cases and as an agent benchmark

**Status:** proposed 2026-12-21 at the owner's request ("can we lift demo examples from benchcad.com, to be built as
benchmark but also as tests", then "write the plan"). Nothing built. The features BenchCAD's parts need are in `TODOS.md` (2026-12-21), each with the
records it lands with. Decision 1 (where the corpus lives) decided 2026-12-22; decisions 2 to 4 are open, at the end.

## Summary

- BenchCAD is a benchmark for programmatic CAD: a model gets an image, a drawing or an existing program and writes
  CadQuery, and the resulting STEP is scored against a reference. Its 1.0 data is CC-BY-4.0, so NuoCAD can lift parts
  of it into this public repository with attribution. Its 2.x data is evaluation-only and cannot be committed here.
- **Tests first.** A curated set of BenchCAD 1.0's edit records (an original part, an instruction, the edited part, both
  as STEP) becomes recorded sessions: a calls file builds the original with NuoCAD's commands, the case's edit follows
  as NuoCAD would make it (an amend, a new step, a retract), and a test holds both results to the reference STEP files
  exactly: a closed solid, volume, area, bounding box, and an IoU computed with booleans, not voxels.
- **The edit check NuoCAD can make and BenchCAD cannot.** After the edit, every later step's references still resolve,
  with no orphan or suspect row the case does not expect. BenchCAD grades an edit by the shape alone. NuoCAD's claim
  (P8, ask instead of guess; references bound by step id) is that an edit keeps what it did not touch, and this
  corpus is where that is measured on parts other people chose.
- **The benchmark next.** The same cases become the task set for the agent-interface plan's eval (stage 4: fixed
  modelling tasks scored against oracle values): an agent edits a part, or builds one from BenchCAD's four rendered
  views, through NuoCAD's MCP. Scored with BenchCAD's own normalised IoU as well as NuoCAD's exact checks, so a number
  can be set beside the same model writing CadQuery.
- **What the corpus says about porting.** Read 2026-12-21 over all 17,900 parts and 748 edit records: 68% of the
  parts and 63% of the edit records need nothing NuoCAD lacks. Solid chamfer blocks more parts (5,010, in 64 of 106
  families) than every other gap together; whole-part transforms (`solid.move`) block 103 of the 104 T2 edits. Each
  missing feature is a `TODOS.md` entry that names the BenchCAD records it lands with as tests ("What BenchCAD says
  NuoCAD still needs" below).

## Where this came from

- **`docs/cad-landscape.md` §5 "Research and benchmarks"** (2026-10-14): BenchCAD 1.0 in its table; "the field is
  converging on CadQuery or build123d code plus executable checks"; HF CADGenBench as the external benchmark NuoCAD
  could submit to ("Ideas worth taking", the row "Later: submit to an external benchmark"). The verification table
  there puts "reference suites against analytic and FreeCAD values" (solidcraft's oracle) one level below NuoCAD's
  assertions on replay; this corpus is such a reference suite, against parts NuoCAD did not design.
- **design.md premise 6** ("deterministic verification is mandatory"; renders alone cannot resolve dimensional error):
  why the tests compare measures and volumes, never pictures.
- **design.md P8 evidence** ("External evidence for premises that were argued rather than measured") and
  `cad-landscape.md` §0 point 4: both cite BenchCAD for "about 64% of nominally successful LLM edits silently corrupt
  unrelated features". **That figure could not be found** on 2026-12-21: not in the arXiv abstract (v1, v2), not in
  the paper's full text (v2 HTML), not on benchcad.com's 1.0 post. The nearest the paper has is a "non-target
  preservation" check on the region outside the edited feature (Appendix A and N) and, for one model, "on 49% of the
  failed records [it] rewrites the original byte-for-byte" (Table 16, F06). The four places that cite it now say so;
  B4 measures the rate on this corpus instead.
- **The agent-interface plan** (`2026-11-21-agent-interface.md`, "The eval"): "a fixed set of modelling tasks is run
  by an agent and scored against values the tests already hold … It is a paid run and gets a preregistered plan of
  its own first." B4 is that task set; its preregistered plan is still its own document.
- **The agent-plugin plan** (`2026-12-20-agent-plugin.md`, G6): the same eval, run with the plugin installed.
- **The plan-scans plan** (`2026-12-13-plan-scans.md`, P10, three views to a solid, planned only): BenchCAD's
  four-view images are inputs for that step's own tests once it is built.
- **Recorded sessions** (`tests/sessions/README.md`): calls files, golden files and the checks every recording gets;
  the corpus's constructions are recordings like any other.
- **References survive renames** (owner, 2026-12-10): references bind by step id. The preservation check (B2) is that
  rule applied to edits someone else wrote.

## What BenchCAD is (read 2026-12-21)

| | 1.0 (June 2026) | 2.0 / 2.1 (October 2026; on Kaggle Benchmarks from 2026-12-08) |
|---|---|---|
| Where | [paper](https://arxiv.org/abs/2605.10865), [code](https://github.com/BenchCAD/BenchCAD-main) (MIT), [data](https://huggingface.co/datasets/BenchCAD/BenchCAD) (CC-BY-4.0, 963 MB parquet) | [code](https://github.com/BenchCAD-org/benchcad-2-main), [Public](https://huggingface.co/datasets/BenchCAD/benchcad-2.0-public) and Core datasets, [terms](https://benchcad.com/access) |
| Tasks | image → CadQuery (17,900 parts, 106 families, 52 to ISO/DIN/EN/ASME/IEC standards); CodeEdit (748 pairs); QA (2,400 numeric questions over 200 parts) | six: part from a dimensioned drawing, part from four views, assembly from parts and a drawing, mechanism from views, parts and assembly, PCB to wiring graph |
| Answer | CadQuery code, executed to STEP | STEP files handed in from a sandbox (`submission/parts/<id>.step`) |
| Score | voxel IoU (64³ for edits); QA by ratio accuracy | `part_v1 = 0.8 · iou_term + 0.2 · topology`: each shape normalised to its own bounding box, voxel IoU at 128³ corrected for chance against a box, sphere or cylinder, topology as Betti numbers; 0 for a non-solid or empty answer |
| Use here | lift with attribution | evaluation only: no redistribution, no publishing of cases, renders or answers; Public scores are "not reportable"; Core needs a manual review |

A CodeEdit record carries `record_id`, `family`, `edit_type`, `instruction`, `iou` (the voxel IoU of the original
against the target), `orig_code`, `gt_code`, `orig_step`, `gt_step` and a category, T1 to T5 (the paper's Table 15):

| Category | What the edit is | Records | Example instruction |
|---|---|---|---|
| T1 literal_replace | one number the instruction names ("from X to Y") | 180 | ball_knob: "Increase the cylinder radius from 4.5 to 5.85." |
| T2 chain_transform | one whole-part rotate, mirror or array appended | 104 | "Rotate the entire part by 90 degrees about the X axis." |
| T3 relative_compute | a value derived from another (ratio, percentage) | 111 | |
| T4 feature_edit | one hole, slot, recess, chamfer, fillet or boss added or removed | 199 | ball_knob: "Drill a 6 diameter through-hole along the Z axis." |
| T5 geometry_rebuild | a restructure, or two or more features at once | 154 | "Replace the ramped arms and raised center with a single flat cross-shaped solid of uniform thickness." |

The image-to-code records (`code_gen`) carry the CadQuery code and four 128 px views but no STEP; a reference for one
of those has to be made by running its code. The edit records need nothing run: both STEP files are in the record.
That is why B1 starts from the edit records.

## What NuoCAD takes, and what it does not

- **Takes:** chosen 1.0 edit records (both STEP files, both programs, the instruction) and, later, chosen `code_gen`
  parts and QA items; the idea of a solid gate (no score without a closed solid), of a chance baseline, of
  normalising to the bounding box and of counting topology, for the benchmark (B4).
- **Does not take into the tests:** BenchCAD's continuous score. A test must fail on one wrong dimension, and a
  voxel IoU at 64³ or 128³, on shapes each scaled to their own bounding box, forgives exactly that. The tests use exact values with explicit tolerances, as every oracle test here does.
- **Does not take at all:** anything from 2.x into the repository. B5 runs 2.x locally, from a download outside the
  checkout.

## The corpus

```
tests/fixtures/benchcad/
  NOTICE.md                  attribution (CC-BY-4.0: title, authors, links, licence, what was changed)
  selection.md               every record looked at: kept, or dropped with the reason (a missing command, a size)
  <record_id>/
    case.json                family, standard, edit_type, category, instruction, BenchCAD's iou, edit_from
    orig.step, gt.step       BenchCAD's files, unchanged
    orig.py, gt.py           BenchCAD's CadQuery, unchanged, for whoever writes or checks the calls file
tests/sessions/benchcad-<record_id>.calls.json
                             builds orig; from call `edit_from` on, the edit (the core set; the optional cases'
                             are in tests/bench/sessions/, see "Run time")
tests/benchcad.test.ts       the checks below, one `describe` per case
tests/bench/score.ts         the comparison of two solids, shared by the tests and by B4
scripts/benchcad-lift.py     fetches the records named in selection.md and writes the folders (network; never in
                             a test lane)
```

The calls file lives with the other recordings, so each case also gets every recorded-session check (cold replay,
stepping back, undo all and redo, the file reads back unchanged) and its golden file. `case.json`'s `edit_from` is
the index of the first call of the edit; the test reads the design after the call before it as "the original".

**Choosing records.** A record is kept when NuoCAD's ported commands can build both parts (today: sketches with
constraints, dimensions and sketch patterns; extrude with its extents, revolve, sweep, loft, pipe, fillet, hole with
counterbores and countersinks, combine, remove) and its two STEP files together stay under 200 kB. On 2026-12-21 that
left 469 edit records in 90 families (T1 148, T3 94, T4 142, T5 85, T2 none), 388 of them under 200 kB (the median
pair is 77 kB). The families with the most: `cruciform` 11, `dovetail_slide` 10, `dog_bone`, `flat_link`,
`gusseted_bracket` and `keyhole_plate` 9 each, `rect_frame` 8, then `bevel_gear`, `circlip`, `eyebolt`,
`ratchet_sector`, `star_blank` (7), `ball_knob`, `bearing_retainer_cap`, `l_bracket`, `hinge`, `impeller`, `nozzle`
(6). B0 confirms each record by reading its code; each dropped record is a line in `selection.md` naming what it
waits for, and a record waiting for a feature moves to kept in the port unit that brings it (`TODOS.md`, "Features
BenchCAD's parts need").

**Attribution.** CC-BY-4.0 asks for the title, the authors, a link to the licence and a note of changes.
`NOTICE.md` gives BenchCAD's own citation (`benchcad2026`, "BenchCAD: A Comprehensive, Industry-Standard Benchmark for
Programmatic CAD"), the dataset URL and revision, and says the STEP and Python files are unchanged and the calls files
are NuoCAD's own constructions of the same parts. The repository's licence (BSL 1.1) does not cover these files;
`NOTICE.md` says so.

## What BenchCAD says NuoCAD still needs

Read 2026-12-21 from the CadQuery of every part (`code_gen`, 17,900) and edit record (`edit-bench`, 748, both
programs), fetched as text columns only (no images, no STEP). Method: the method names each program calls
(`.name(`), mapped to NuoCAD's core commands; a program counts against a gap when it calls a method NuoCAD cannot run.
Selectors and workplanes (`faces`, `edges`, `workplane`, `Vector`, `center`) map to sketches on faces and edge refs;
`transformed` to an explicit sketch frame. B0's lift script carries this count (`scripts/benchcad-lift.py gaps`), so
it is run again after each port and the table moves with it. Every command below is `not_started` in the ledger.

| Missing | CadQuery | Parts | Families (every part / some) | Edit records | `TODOS.md` priority |
|---|---|---|---|---|---|
| `solid.chamfer` | `chamfer` | 5,010 | 64 (5 / 59) | 159 (T4 48, T5 63) | P1 |
| `solid.move` (whole-part transforms) | `rotate`, `translate` of the result | 0 | – | 115 (T2 103) | P2 |
| `solid.coil`, `solid.thread` (a helix) | `makeHelix` and `sweep` | 405 | 4 (2 / 2) | 13 | P2 |
| `solid.shell` | `shell` | 330 | 2 (2 / 0) | 12 | P2 |
| `construct.plane.offset`, `.at_angle` | `transformed(offset, rotate)` | 8,283 | 62 | (agents use explicit frames; none blocked) | P2 |
| twist on `solid.sweep` | `twistExtrude` | 156 | 1 (1 / 0) | 6 | P3 |
| `solid.mirror` (K1 of the extensions plan) | `mirror` of the result | 0 | – | 3 | P3 |
| `solid.box`, `.cylinder`, `.sphere`, `.torus` | `box`, `cylinder`, `sphere`, `makeTorus` | 11,431 | 74 | (a sketch and an extrude or revolve do it; none blocked) | P3 |

A method name says nothing about its arguments. Those checked: `taper=` (311 parts), `both=True` (1,003, symmetric),
`revolve(180)` (545) and the hole types are ported; `sweep(isFrenet=True)` (986 parts, 7 families) against NuoCAD's
`orientation: "perpendicular"` on a helix is to be confirmed in B1. The edits add mostly cuts, cylinders, blind cuts
and slots (T4) and rotations (T2, 98 of 104).

## The checks

For each case, on the original and on the edited design:

1. **Solid gate.** `inspect.measure` answers one body, `closed`, with a volume above zero.
2. **Measures.** Volume and area within a relative 1e-6 of the reference STEP's, bounding box within 1e-4 mm. Both
   sides are OCCT, so the same geometry made two ways should agree far closer than that; B1 sets the tolerance from
   its first cases, and a case never gets a looser one without a line in its `case.json` saying why (as a
   requirement is never weakened silently, `2026-12-16-clearance-requirements.md`).
3. **Exact IoU.** `vol(A ∩ B) / (vol A + vol B − vol(A ∩ B))` with the kernel's boolean, at least 1 − 1e-6. Done in
   `tests/bench/score.ts` on the kernel's shapes, beside the recording, so the recorded design holds no reference
   body. The scorer is itself checked: its IoU of `orig.step` against `gt.step` must agree with the record's `iou`
   (BenchCAD's voxel value) within the voxel grid's error, which B1 measures and writes down.
4. **Topology.** Face and edge counts against the reference's. Reported, not failing, until B1 shows whether CadQuery
   and NuoCAD split seams the same way; then failing where they do.

On the edit alone:

5. **The edit is NuoCAD's own way of making it.** T1 is an `amend` of the dimension or parameter the instruction
   names, T3 an amend to an expression (`parameters`, P1 of the extensions plan), T4 adding a `solid.hole` or a cut
   extrude, or retracting the step that made the feature. Never a rebuild from scratch: a case whose edit cannot be
   made that way is a finding, written in `selection.md`.
6. **Preservation.** Replaying the edited log leaves no orphan and no suspect row, unless `case.json` lists the ones
   expected (removing a hole a later fillet used is meant to orphan that fillet's edge). Every role a picture's label
   table gave a face before the edit (`view.render` with `labels: "faces"`) still resolves after it, unless the face
   was the edit's target.

## Run time: a core set always, the rest on request

*(Decided 2026-12-22)* CI's check job takes 12 to 15 minutes of its 20, so the corpus is split:

- **Core:** at most 40 cases, in every run of `scripts/test.sh` and CI; at most 2 s per case and 60 s together,
  counted over all its checks. Their calls files live in `tests/sessions/`.
- **Optional:** every other case, run by `scripts/test.sh --bench` only: by hand, nightly, or for a change to the
  geometry code (`src/kernel/**`, `src/ops/replay.ts`). Their calls files live in a folder of their own
  (`tests/bench/sessions/`), because everything in `tests/sessions/` runs every time. B0 adds the lane.
- A port unit's BenchCAD cases go into the core while it has room, else into the optional set.

Measured 2026-12-22 on an Apple M5 Pro, on 348 of the 469 gap-free edit records: reading both STEP files, measuring
them and the exact IoU of check 3 took 0.13 s per record on average for the 284 that finished and are under 200 kB. A
second of test work on that machine costs about a second of CI's wall time (687 s against 654 s for the suite). How
long NuoCAD's own constructions of the parts take is not measured: 0.5 to 1.5 s per case is assumed from the 96
recorded sessions (median 0.44 s, mean 1.48 s over all their checks). On that assumption ten cases add 6 to 16 s to
CI, and all 388 records under 200 kB add 4 to 10 minutes. B1 replaces the assumption with measured times.

Two findings for B0 and B1:

- 18 of the 348 records did not finish within 10 s (bevel and helical gears, coil springs, a spline hub, a
  propeller, a cotter pin). All but the cotter pin (26 kB) are over the 200 kB limit. The kernel cannot be
  interrupted inside a boolean, so a time limit needs a process of its own.
- The intersection failed on 14 records (pipe elbows, a venturi, a clevis, a bellows, a cotter pin among them), and
  the exact IoU of `orig.step` against `gt.step` differed from the record's `iou` by more than 0.02 on 194 of 313.
  B1 finds out why (how BenchCAD places and scales the two shapes before it compares them is the first thing to
  check) before check 3's cross-check can hold.

## Steps

| Step | What | Depends on | State |
|---|---|---|---|
| B0 Lift | `scripts/benchcad-lift.py` (reads the text and STEP columns of the edit-bench parquet at a pinned dataset revision, writes the case folders; `gaps` prints the table above from the text columns alone), the optional lane `scripts/test.sh --bench`, `NOTICE.md`, `selection.md` with every record of the candidate families looked at, kept or dropped with its reason | decision 1 (decided) | planned; the gap count done once by hand 2026-12-21 (the table above, `TODOS.md`) |
| B1 Ten originals | ten kept records' originals built by calls files; `tests/bench/score.ts` and checks 1 to 4; the tolerances set and written down; the scorer checked against BenchCAD's `iou` | B0 | planned |
| B2 Their edits | the same ten records' edits (checks 5 and 6), at least two each of T1, T3 and T4, and a T4 removal that orphans a later step on purpose | B1 | planned |
| B3 More of the corpus | T2 and T5 records and the waiting families as each missing command is ported (the port unit that unlocks a family adds the records `TODOS.md` names for it); `code_gen` parts with references made by running their CadQuery once in the lift script; QA items as `expect` reads once `inspect.measure` takes `items` (lengths, diameters, distances; a later unit) | B2; the ports | planned |
| B4 The agent benchmark | the eval of the agent-interface plan on this corpus, by its own preregistered plan: tasks (edit a part by its instruction; build a part from its four views), scored by BenchCAD's normalised IoU so numbers compare, by checks 1 to 4, and by check 6 for the silent damage rate; the same model writing CadQuery in BenchCAD's harness on the same records as the baseline; tokens and rounds per task | B2; decision 4 | planned |
| B5 BenchCAD 2.x | an adapter that lets an agent drive `nuocad-mcp` inside BenchCAD 2.x's sandbox and hand in `file.export_step`'s files; run on the Public set from a download outside the checkout, results kept out of the repository | B4; decision 2 | planned |

Effort: B0 about a day (half of it reading records); B1 and B2 about two to three days for ten cases, most of it
writing the calls files from the CadQuery; B4 and B5 are scoped by their own plans.

## Agent parity

The tests' comparison (`tests/bench/score.ts`) is test code, not a command: no user feature in the UI compares a body
with a reference STEP today. Whether it should become one (an agent or a user asking "how far is my part from this
STEP") is decision 3. If it does, B4 must withhold it from the agent under test, since it answers the task.

## Decisions

1. **Where the corpus lives.** *(Decided 2026-12-22)* In this public repository: BenchCAD's files under
   `tests/fixtures/benchcad/` with an attribution notice (`NOTICE.md`), so the tests run offline, and the
   constructions of the core set as `tests/sessions/benchcad-*.calls.json`, so each gets the recorded-session checks and counts for
   the command coverage gate. Not taken: downloading the files when the tests run, or a folder of its own
   (`tests/benchcad/`) with its own replay checks.
2. **BenchCAD 2.x (B5).** The Public set needs its evaluation-only terms accepted with a Hugging Face account, which
   is the owner's; its scores may not be published. Core needs an application and manual review, and only its scores
   are reportable. Recommended: Public only, after B4, and Core only if a published number is wanted.
3. **A comparison command.** Recommended: not now. A read such as `inspect.compare` (volume of the difference, IoU,
   the faces that differ, against an imported body or STEP) would serve users checking a part against a supplier's
   STEP and agents checking their own work, but it is a feature with its own plan, and B4 would have to hide it.
4. **When B4's paid runs happen, and their budget.** BenchCAD 2.0's top runs cost about $11 per case; a 1.0 edit
   task should cost far less. Recommended: preregister after B2, run once with one model at one effort, then decide.

## Not decided here

- Submitting to HF CADGenBench: it grades STEP too, and the adapter of B5 is most of what it needs; its own plan.
- Using BenchCAD parts in `demos/`: a demo shows a feature group to a person, and these parts are chosen to test, not
  to teach. A demo may borrow one later with the same attribution.

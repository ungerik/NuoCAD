# Plan: BenchCAD's parts as test cases and as an agent benchmark

**Status:** proposed 2026-12-21 at the owner's request ("can we lift demo examples from benchcad.com, to be built as
benchmark but also as tests", then "write the plan"). **B0, B1 and B2 (the lift script, ten originals with the scorer,
their edits) are built, 2026-12-22**; how to add a case is in `tests/fixtures/benchcad/README.md`. B3 (more cases) goes on
with each port; B4 (the agent benchmark) is postponed and B5 (BenchCAD 2.x) dropped. The features BenchCAD's parts need
are in `TODOS.md` (2026-12-21), each with the records it lands with. All four decisions, at the end, were made
2026-12-22.

## Summary

- BenchCAD is a benchmark for programmatic CAD: a model gets an image, a drawing or an existing program and writes
  CadQuery, and the resulting STEP is scored against a reference. Its 1.0 data is CC-BY-4.0, so NuoCAD can lift parts
  of it into this public repository with attribution. Its 2.x data is evaluation-only and cannot be committed here.
- **Tests first.** A curated set of BenchCAD 1.0's edit records (an original part, an instruction, the edited part, both
  as STEP) becomes recorded sessions: a calls file builds the original with NuoCAD's commands, the case's edit follows
  as NuoCAD would make it (an amend, a new step, a retract), and a test holds both results to the reference STEP files
  exactly: a closed solid, volume, area, bounding box, and an IoU computed with booleans, not voxels.
- **The edit check NuoCAD can make and BenchCAD cannot.** After the edit, every later step's references still resolve,
  with no orphan the case does not expect. BenchCAD grades an edit by the shape alone. NuoCAD's claim
  (P8, ask instead of guess; references bound by step id) is that an edit keeps what it did not touch, and this
  corpus is where that is measured on parts other people chose.
- **The benchmark later** (step B4, postponed by decision 4). The same cases become the task set for the agent-interface plan's eval (stage 4: fixed
  modelling tasks scored against oracle values): an agent edits a part, or builds one from BenchCAD's four rendered
  views, through NuoCAD's MCP. Scored with BenchCAD's own normalised IoU as well as NuoCAD's exact checks, so a number
  can be set beside the same model writing CadQuery.
- **What the corpus says about porting.** Read 2026-12-21 over all 17,900 parts and 748 edit records: 68% of the
  parts and 63% of the edit records need nothing NuoCAD lacks. Solid chamfer blocks more parts (5,010, in 64 of 106
  families) than every other gap together; whole-part transforms (`solid.move`) block 103 of the 104 T2 edits. Each
  missing feature is a `TODOS.md` entry that names the BenchCAD records it lands with as tests ("What BenchCAD says
  NuoCAD still needs" below).

## Where this came from

- **The CAD landscape survey, §5 "Research and benchmarks"** (2026-10-14, kept outside this repository): BenchCAD 1.0 in its table; "the field is
  converging on CadQuery or build123d code plus executable checks"; HF CADGenBench as the external benchmark NuoCAD
  could submit to ("Ideas worth taking", the row "Later: submit to an external benchmark"). The verification table
  there puts "reference suites against analytic and FreeCAD values" (solidcraft's oracle) one level below NuoCAD's
  assertions on replay; this corpus is such a reference suite, against parts NuoCAD did not design.
- **design.md premise 6** ("deterministic verification is mandatory"; renders alone cannot resolve dimensional error):
  why the tests compare measures and volumes, never pictures.
- **design.md P8 evidence** ("External evidence for premises that were argued rather than measured") and
  the CAD landscape survey's summary, point 4: both cite BenchCAD for "about 64% of nominally successful LLM edits silently corrupt
  unrelated features". **That figure could not be found** on 2026-12-21: not in the arXiv abstract (v1, v2), not in
  the paper's full text (v2 HTML), not on benchcad.com's 1.0 post. The nearest the paper has is a "non-target
  preservation" check on the region outside the edited feature (Appendix A and N) and, for one model, "on 49% of the
  failed records [it] rewrites the original byte-for-byte" (Table 16, F06). The four places that cite it now say so;
  B4 would measure the rate on this corpus instead; it is postponed (decision 4).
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
- **Does not take at all:** anything from 2.x into the repository. B5, which would have run 2.x locally from a
  download outside the checkout, is dropped (decision 2).

## The corpus

```
tests/fixtures/benchcad/
  NOTICE.md                  attribution (CC-BY-4.0: title, authors, links, licence, what was changed)
  README.md                  how to add a case, and what NuoCAD's fields in case.json mean
  selection.md               all 748 records: kept, candidate, dropped with the reason, waiting for a command, too large
  <record_id>/
    case.json                family, standard, edit_type, category, instruction, BenchCAD's iou, edit_from, and what
                             the case expects (the faces a removal takes away, the steps that ask, a loosened check)
    orig.step, gt.step       BenchCAD's files, unchanged
    orig.py, gt.py           BenchCAD's CadQuery, unchanged, for whoever writes or checks the calls file
tests/sessions/benchcad-<record_id>.calls.json
                             builds orig; from call `edit_from` on, the edit (the core set; the optional cases'
                             are in tests/bench/sessions/, see "Run time")
tests/benchcad.test.ts       the core cases, the corpus's own consistency, the scorer's tests
tests/bench/score.ts         the comparison of two solids, shared by the tests and by B4
tests/bench/checks.ts        the checks below, one `describe` per case
tests/bench/run.ts           `scripts/test.sh --bench`: a process and a time limit of its own per case (case.ts)
scripts/benchcad-lift.py     downloads the edit records, lists and shows them, writes the folders and selection.md
                             (network; never in a test lane)
scripts/project-node.mjs     scripts/project.ts on Node, which the tests run on, for recording (see "What B1 found")
```

Each case has a calls file and a golden file. `scripts/test.sh --bench` runs all the recorded-session checks except
opening each sketch again and finishing it unchanged. Rebuilding the part once per sketch can exceed the time limit.
The regular suite runs that check on the core cases in `tests/sessions/`. The 11 optional cases in
`tests/bench/sessions/` were checked by hand on 2026-12-27.

`case.json`'s `edit_from` is the index of the first call of the edit. The test reads the design after the call before
it as "the original".

**Choosing records.** A record is kept when NuoCAD's ported commands can build both parts (today: sketches with
constraints, dimensions and sketch patterns; extrude with its extents, revolve, sweep, loft, pipe, fillet, hole with
counterbores and countersinks, combine, remove) and its two STEP files together stay under 200 kB (500 kB for a part with a screw
thread: owner, 2026-12-22; and for a twisted drill: owner, 2026-12-24). On 2026-12-21 that
left 469 edit records in 90 families (T1 148, T3 94, T4 142, T5 85, T2 none), 388 of them under 200 kB (the median
pair is 77 kB). The families with the most: `cruciform` 11, `dovetail_slide` 10, `dog_bone`, `flat_link`,
`gusseted_bracket` and `keyhole_plate` 9 each, `rect_frame` 8, then `bevel_gear`, `circlip`, `eyebolt`,
`ratchet_sector`, `star_blank` (7), `ball_knob`, `bearing_retainer_cap`, `l_bracket`, `hinge`, `impeller`, `nozzle`
(6). Whoever takes a record confirms it by reading its code (B0 lists them by method name only); each record is a line in
`selection.md` naming what it waits for, and a record waiting for a feature moves to kept in the port unit that brings it (`TODOS.md`, "Features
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
it is run again after each port and the table moves with it. Every command below was `not_started` in the ledger then; `solid.chamfer`,
`construct.plane.offset` and `construct.plane.at_angle` are ported since (2026-12-22), and twist on `solid.sweep` (2026-12-23).

| Missing | CadQuery | Parts | Families (every part / some) | Edit records | `TODOS.md` priority |
|---|---|---|---|---|---|
| `solid.chamfer` | `chamfer` | 5,010 | 64 (5 / 59) | 159 (T4 48, T5 63) | P1 |
| `solid.move` (whole-part transforms; ported 2026-12-22, with five records in the core) | `rotate`, `translate` of the result | 0 | – | 115 (T2 103) | P2 |
| `solid.coil`, `solid.thread` (a helix) | `makeHelix` and `sweep` | 405 | 4 (2 / 2) | 13 | P2 |
| `solid.shell` (ported 2026-12-23, with four records in the core) | `shell` | 330 | 2 (2 / 0) | 12 | P2 |
| `construct.plane.offset`, `.at_angle` | `transformed(offset, rotate)` | 8,283 | 62 | (agents use explicit frames; none blocked) | P2 |
| twist on `solid.sweep` (ported 2026-12-23, with two records in the optional set) | `twistExtrude` | 156 | 1 (1 / 0) | 6 | P3 |
| `solid.mirror` (K2 of the extensions plan; ported 2026-12-22, with its one record under 200 kB in the core) | `mirror` of the result | 0 | – | 3 | P3 |
| `solid.box`, `.cylinder`, `.sphere`, `.torus` (ported 2026-12-23: two core parts are built again from them and measure the same, `tests/basic-solids-benchcad.test.ts`) | `box`, `cylinder`, `sphere`, `makeTorus` | 11,431 | 74 | (a sketch and an extrude or revolve do it; none blocked) | P3 |

A method name says nothing about its arguments. Those checked: `taper=` (311 parts), `both=True` (1,003, symmetric),
`revolve(180)` (545) and the hole types are ported; `sweep(isFrenet=True)` (986 parts, 7 families) against NuoCAD's
`orientation: "perpendicular"`: the same on a planar path (B1, `t2med_pipe_elbow`, to 1e-13); on a helix it is
`solid.coil` with `end_cut: square` (2026-12-22, the torsion springs). `gaps` counts 121 edit records and 156 parts for `solid.move`, six more and 156 more than this table, because it
cannot tell that `twisted_drill`'s `translate` moves a tool and not the part. The edits add mostly cuts, cylinders, blind cuts
and slots (T4) and rotations (T2, 98 of 104).

## The checks

For each case, on the original and on the edited design:

1. **Solid gate.** `inspect.measure` answers one body, `closed`, with a volume above zero. An edit that copies the part
   beside itself without touching it leaves that body in as many separate solids as `case.json` says (`pieces`, 2026-12-22).
2. **Measures.** Volume and area within a relative 1e-6 of the reference STEP's, bounding box within 1e-4 mm. Both
   sides are OCCT, so the same geometry made two ways agrees far closer than that. *(Set by B1, 2026-12-22)* **1e-8
   relative and 1e-6 mm**: the 20 shapes of the first ten cases agree within 9e-12 and 1e-7 mm. A case never gets a
   looser one without a line in its `case.json` saying why (as a
   requirement is never weakened silently, `2026-12-16-clearance-requirements.md`).
3. **Exact IoU.** `vol(A ∩ B) / (vol A + vol B − vol(A ∩ B))` with the kernel's boolean, at least 1 − 1e-6. Done in
   `tests/bench/score.ts` on the kernel's shapes, beside the recording, so the recorded design holds no reference
   body. The kernel's booleans are not trusted alone: an IoU below 1 − 1e-6 needs two of the three booleans to agree
   and a grid of 200 × 200 lines through both shapes to confirm it within 0.02, else the check throws. The scorer is
   itself checked: BenchCAD's own measure, rebuilt in `score.ts`, must give the record's `iou` within 0.02 ("What B1
   found" says why that is not the exact IoU).
4. **Topology.** Face and edge counts equal the reference's. *(Failing since B1: CadQuery and NuoCAD split seams the
   same way on all 20 shapes.)*

On the edit alone:

5. **The edit is NuoCAD's own way of making it.** T1 is an `amend` of the dimension or parameter the instruction
   names, T3 an amend to an expression (`parameters`, P1 of the extensions plan), T4 adding a `solid.hole` or a cut
   extrude, or retracting the step that made the feature. Never a rebuild from scratch: a case whose edit cannot be
   made that way is a finding, written in `selection.md`. The test holds the part of this a program can see: a
   rebuilt part has new faces, so check 6 fails unless `case.json` lists the old ones as lost.
6. **Preservation.** Replaying the edited log leaves no orphan, unless `case.json` lists the ones expected (removing a
   hole a later fillet used is meant to orphan that fillet's edge). Every role a face had before the edit still resolves
   after it, unless `case.json` lists it as a face the edit takes away (`lost_faces`). A reference that resolves but
   moved is not caught by itself, only by the shape it leaves (checks 2 to 4): the suspect row that would name it is not
   built (`docs/design.md`, the table of conflict states), and joins this check when it is.

## Run time: a core set always, the rest on request

*(Decided 2026-12-22)* CI's check job, one job then, took 12 to 15 minutes of its 20, so the corpus is split:

- **Core:** at most 40 cases, in every run of `scripts/test.sh` and CI; at most 2 s per case and 60 s together,
  counted over all its checks. Their calls files live in `tests/sessions/`.
- **Optional:** every other case, run by `scripts/test.sh --bench` only: by hand, nightly, or for a change to the
  geometry code (`src/kernel/**`, `src/ops/replay.ts`). Their calls files live in a folder of their own
  (`tests/bench/sessions/`), because everything in `tests/sessions/` runs every time. B0 adds the lane.
- A port unit's BenchCAD cases go into the core while it has room, else into the optional set.

Measured 2026-12-22 on an Apple M5 Pro that other work kept busy (load average 20 to 50), over all of a case's checks,
the original's and the edit's and the recorded-session ones:

| | Cases | Seconds per case | Together |
|---|---|---|---|
| Core | 9 | 0.4 to 1.7, mean 0.9 | 8 |
| Optional | `t2med_pipe_elbow` | 2.5 | 2.5 |
| Optional | two torsion springs | 3.0 and 4.1 | 7.1 |
| Optional | two worm screws | 46.3 and 46.5 | 93 |
| Optional | two twisted drills (2026-12-24, load average 3) | 36.7 and 51.5 | 88 |

So the core at its 40 cases would add about 36 s of test work, inside its 60 s, and the 349 kept and candidate records
about 5 minutes, which is why they stay optional. `scripts/test.sh --bench --core` holds the core to its budget; it is
not part of `--all`, since a busy machine would fail it. The optional lane gives each case a process of its own and
stops it after 60 s (a busy machine needs `--limit 300` for the worm screws and the twisted drills: at a load average of 29 the drills took 124 and 160 s): the kernel cannot be interrupted inside a boolean, and 18 of 348 records (bevel and helical gears,
coil springs, a spline hub, a propeller, a cotter pin) did not finish one within 10 s.

## What B1 found

- **The record's `iou` is not an IoU of the two parts in place.** That is why the exact IoU of `orig.step` against
  `gt.step` differed from it by more than 0.02 on 194 of 313 records. BenchCAD's scoring code centres each shape, scales
  each **to its own** bounding box (longest side 1), and only then voxelises at 64³, counting every voxel the surface
  touches as solid. A part made 30% larger all over scores 1. `benchcadIou` in `tests/bench/score.ts` does the same,
  written from reading that code: over 116 records its median difference from the record is 0.0001, the 90th percentile
  0.004, and five differ by more than 0.02 (thin walls, where one voxel decides whether an inside fills). B4 can use it
  for numbers that compare; nothing else should.
- **OCCT's booleans can be wrong without failing.** On 14 records the intersection throws or answers 0 for parts that
  overlap (pipe elbows, a venturi, clevises, a torus link, bolt slots). Hence check 3's second opinion; on 334 others
  the grid agrees within 0.009. Where the pair is the same shape twice and the booleans still fail, the case compares
  sample points (`loosened`: `t2med_pipe_elbow` and the torsion springs). An intersection that hands back one of its operands would score 1,
  so an answer of one shape is held to a coarser grid too.
- **36 records whose code NuoCAD could run hold more than one solid** in a STEP file (every `ball_knob`: the shank
  touches the ball in a point), so they fail check 1 and are dropped.
- **BenchCAD's reference can contradict its instruction.** `mounting_angle_box_x_f130_compute` moves the six holes it
  says it keeps. Read both programs before choosing a record. So do 10 of the 11 records under 200 kB that add a
  `chamfer(a, b)` with two different distances (found with the port of `solid.chamfer`, 2026-12-22): CadQuery lays `a` on
  whichever face the kernel lists first, so some or all of their bevels are the wrong way round, and one bevels other
  edges. Compare the new vertices in `gt.step` with the instruction before choosing such a record.
- **The threads of BenchCAD's bolts and pan head screws are no screw threads** (found 2026-12-22, with the port of
  `solid.thread`). Their code sweeps the V along the helix with `isFrenet=False`, so it turns 20° about its path in every
  turn: measured in `t5hard_pan_head_screw_U_a`, the groove is 0.28 mm deep in the first turn, 0.03 mm in the ninth and
  0.28 mm again in the seventeenth. No screw motion makes that, so both records are dropped. The worm screws
  (`isFrenet=True`) are true screws; they are built by `solid.coil` from a sketch's profile
  (2026-12-22).
- **A bug in NuoCAD, fixed with this:** a circle extruded with a taper was refused once its radius × sin(taper) passed
  about 1 mm (a radius of 8 mm at 9°, of 100 mm at 1°), because its conical wall was taken for a cap (`extrudeTopology`).
  A tapered round hole in a larger profile was not refused: its wall got a cap's name.
- **CadQuery's tapered extrude is `distance · cos(taper)` high:** it measures the distance along the slanted wall.
- **Record on Node.** The last digit of some cosines differs between Bun and Node, so a polygon recorded by Bun fails its
  re-record check. `scripts/project-node.mjs` records on Node.
- **No silent damage in the ten edits.** Seven keep every named face; the three removals lose exactly the faces they
  remove, and one of them orphans a later sketch, which asks and is rebound. The faces each case expects are in its `case.json`.

## Steps

| Step | What | Depends on | State |
|---|---|---|---|
| B0 Lift | `scripts/benchcad-lift.py` (reads the text and STEP columns of the edit-bench parquet at a pinned dataset revision, writes the case folders; `gaps` prints the table above from the text columns alone), the optional lane `scripts/test.sh --bench`, `NOTICE.md`, `selection.md` with every record of the candidate families looked at, kept or dropped with its reason | decision 1 (decided) | **done 2026-12-22**; `selection.md` lists all 748 records, candidates by their method names, 39 dropped with a reason |
| B1 Ten originals | ten kept records' originals built by calls files; `tests/bench/score.ts` and checks 1 to 4; the tolerances set and written down; the scorer checked against BenchCAD's `iou` | B0 | **done 2026-12-22**: nine in the core, one optional |
| B2 Their edits | the same ten records' edits (checks 5 and 6), at least two each of T1, T3 and T4, and a T4 removal that orphans a later step on purpose | B1 | **done 2026-12-22**: T1 two, T3 four, T4 four |
| B3 More of the corpus | T2 and T5 records and the waiting families as each missing command is ported (the port unit that unlocks a family adds the records `TODOS.md` names for it); `code_gen` parts with references made by running their CadQuery once in the lift script; QA items as `expect` reads once `inspect.measure` takes `items` (lengths, diameters, distances; a later unit) | B2; the ports | open to every port unit; `solid.chamfer` added eight cases 2026-12-22 (four in the core), the offset construction plane three (all in the core), `solid.move` and `solid.mirror` six the same day (T2), `solid.coil` four (optional: two springs, two worm screws), twist on `solid.sweep` two on 2026-12-24 (optional: two drills) |
| B4 The agent benchmark | the eval of the agent-interface plan on this corpus, by its own preregistered plan: tasks (edit a part by its instruction; build a part from its four views), scored by BenchCAD's normalised IoU so numbers compare, by checks 1 to 4, and by check 6 for the silent damage rate; the same model writing CadQuery in BenchCAD's harness on the same records as the baseline; tokens and rounds per task | B2 | postponed (decision 4) |
| B5 BenchCAD 2.x | an adapter that lets an agent drive `nuocad-mcp` inside BenchCAD 2.x's sandbox and hand in `file.export_step`'s files; run on the Public set from a download outside the checkout, results kept out of the repository | B4 | dropped (decision 2) |

Effort: B0 about a day (half of it reading records); B1 and B2 about two to three days for ten cases, most of it
writing the calls files from the CadQuery; B4 and B5 are scoped by their own plans.

## Agent parity

The tests' comparison (`tests/bench/score.ts`) is test code, not a command. An agent or a user asking "how far is my
part from this STEP" imports the file and compares the two bodies: `inspect.compare` and SOLID › INSPECT › Compare Bodies
(decision 3, built 2026-12-22). B4, if it is taken up, must withhold that command from the agent under test, since it
answers the task.

## Decisions

1. **Where the corpus lives.** *(Decided 2026-12-22)* In this public repository: BenchCAD's files under
   `tests/fixtures/benchcad/` with an attribution notice (`NOTICE.md`), so the tests run offline, and the
   constructions of the core set as `tests/sessions/benchcad-*.calls.json`, so each gets the recorded-session checks and counts for
   the command coverage gate. Not taken: downloading the files when the tests run, or a folder of its own
   (`tests/benchcad/`) with its own replay checks.
2. **BenchCAD 2.x (B5).** *(Decided 2026-12-22)* No. BenchCAD 1.0 is the source of tests; nothing is run on 2.x and its
   terms are not accepted.
3. **A comparison command.** *(Decided 2026-12-22)* Yes, after `solid.chamfer` and `solid.move`: a port of upstream's
   `inspect.compare` (Compare Bodies; `crates/engine/src/cmd/compare.rs`), a port unit in a pull request of its own
   (built 2026-12-22; what it left out is in `TODOS.md`, "Compare Bodies"). It serves users checking a part against a supplier's STEP file, imported first, and
   agents checking their own work. After `solid.move`, because it compares two bodies where they stand and an imported
   part has to be lined up first.
4. **When B4's paid runs happen, and their budget.** *(Decided 2026-12-22)* Not part of this work: BenchCAD is a source
   of tests for now. B4 stays described here and is not scheduled; taking it up is a new decision.

## Not decided here

- Submitting to HF CADGenBench: it grades STEP too, and the adapter of B5 is most of what it needs; its own plan.
- Using BenchCAD parts in `demos/`: a demo shows a feature group to a person, and these parts are chosen to test, not
  to teach. A demo may borrow one later with the same attribution.

# The sketch solver gate (step KS0): upstream's Rust solver beside PlaneGCS

The report of step KS0 (the sketch solver's gate) of the [kernel module plan](plans/2026-12-27-occt-kernel-module.md),
section "KS0 in more detail", written for the owner's go or no-go on 2026-12-27. **The owner said go on 2026-12-28**
("What the owner decided").

**Since 2026-12-28 the Rust solver has PlaneGCS's place** (step KS3, the switch). This report stays as it was written: "today"
is the day of the gate, and the scripts and tests that compared the two solvers went with PlaneGCS. They are in the git
history at `6f648205`. What was built differently from what is said here is in the plan, "What was built (KS3)".

NuoCAD solves sketches with PlaneGCS today. The plan wants to put upstream solidcraft's own
solver in its place: the Rust crate `solidcraft-sketch`, compiled to WebAssembly as it is. This step ran that solver on
NuoCAD's tests and recorded sessions beside PlaneGCS. Nothing is switched.

"The Rust solver" below is upstream's solver at the commit NuoCAD's port follows (`0b976da3bc24`). "Upstream" is
solidcraft. A sketch is *fully constrained* when it has no degree of freedom left. *Held* points are those a command
keeps in place for one solve.

## Short answer

**Go, with the larger of the two builds (the one that contains upstream's geometry kernel, 1.62 MB compressed).** The
owner followed this report's recommendation on all six questions below. The Rust solver answers all 230 recordings, never
crashed, and is faster over the recorded sessions. No fully constrained sketch of a recording came out at another
answer. Where the two solvers disagree about freedoms or conflicts, PlaneGCS is wrong more often, except in sketches
with curvature continuity. Three lines of the bar are not met to the letter, each in a narrow case. A go also hands
three pieces of work to the later steps ("What a go leaves to do").

The bar is the plan's list of what this gate has to show for a go. It is the plan's proposal: the owner started the gate
without confirming or changing it.

| The bar (the plan's words, shortened) | Result | Numbers |
|---|---|---|
| Every test that does not depend on the solver passes, or its difference is explained by upstream's behaviour | **Met, except for four tests that wait for work on NuoCAD's side** | 9,337 of 9,405 tests pass on the Rust solver. The 66 that fail are listed with their causes under "The tests on the Rust solver". The four are under "What a go leaves to do" |
| Every solved sketch meets its own constraints within 0.000001 mm, at every entry that solves | **Not met for one constraint, met for all others** | Curvature continuity (Smooth) is missed by up to 0.00001 mm: 41 of 1,486 different solves of the recordings. The same holds when every solve builds on the Rust solver's own earlier ones. PlaneGCS misses on 17, by up to 5.5 mm |
| A fully constrained sketch comes out where it did | **Not met in three cases** | 8 solves of the recordings and 9 of the tests, all with curvature continuity, up to 0.00006 mm away (question 2). In the tests also a linkage pulled straight, 0.00017 mm away, and a line that ends on an ellipse it touches, 0.000016 mm away (question 6). None at another valid answer |
| No difference in status, degrees of freedom, redundant or conflicting constraints, what is determined, or free coordinates stays unexplained | **Met** | Section 3, "The same answers" |
| No recorded session ends at other bodies, except where explained and wanted | **Explained, and accepted by the owner** | 4 of 230. In all four the sketch is not fully constrained, and one also depends on the question about Equal |
| Constraints on free-form curves work in the build that would ship | **Met with upstream's kernel in the file, not met without it** | "Free-form curves". Two kinds are met less exactly than the tolerance: curvature continuity (question 2), and a tangent that touches a spline away from its ends, up to 0.0001 mm, which NuoCAD does not offer today |
| The recorded sessions' solves take at most twice as long | **Met** | 248 ms against 342 ms for all 2,334 solves: 0.73 times |
| No single solve of the timing set takes more than five times as long, unless under 20 ms | **Not met for two of the 43 compared** | An offset dimensioned on its copy: 114 ms against 15 ms (7.7 times). A chain of 50 lines with a distance that contradicts it: 22 ms against 0.8 ms before it is refused |

## What the owner decided

Answered on 2026-12-28, each as this report recommended. The questions stand as they were asked.

1. **Go or no-go.** A go means the Rust solver replaces PlaneGCS later (steps KS1, which puts solving into the kernel
   API, and KS3, which makes the switch). A no-go leaves PlaneGCS as it is. *Recommended: go.*
   **Answer: go.**
2. **May curvature continuity be met less exactly?** The Rust solver measures a curve's bend by a small finite step, so
   a spline that continues a line or an arc smoothly is off by up to 0.00001 mm, ten times the tolerance fixed before
   the run. Yes: these sketches move by up to 0.00006 mm and nobody can see it; NuoCAD's own golden files take 0.0001 mm
   for the same place. It has two more effects. In one test's trial solve, an extra constraint that such a sketch
   already meets is refused, because the bend is off by more than the solver accepts. And the solver reports one or two
   coordinates of such a spline as free that are held. No: upstream has to be asked for an exact formula, or its crate
   changed. *Recommended: yes,* and ask upstream too. **Answer: yes.**
3. **What does Equal mean for two ellipses?** In NuoCAD, Equal gives them the same radius across and leaves their long
   axes free. In upstream it makes both half-axes equal, which upstream changed on purpose (#24228). Upstream's meaning
   removes one more degree of freedom, and a saved sketch that gives equal ellipses different lengths then fails.
   Keeping NuoCAD's meaning needs a small addition beside upstream's solver. *Recommended: upstream's meaning,* because
   NuoCAD follows upstream elsewhere. **Answer: upstream's meaning.**
4. **Are two slow cases acceptable?** A dimension placed on the *copy* side of an offset with 56 lines takes 0.12 s
   instead of 0.015 s, and refusing a contradicting distance in a chain of 50 lines takes 0.022 s instead of about 0.001
   s, just past the 0.02 s that are free. Yes: every other case is within the bar, and nobody notices either wait after
   an edit. No: upstream has to split the offset's equations ("Size and speed"). *Recommended: yes,* and report the
   first upstream. **Answer: yes.**
5. **How is the solver's use of upstream's kernel paid for?** Free-form curves need it, and it makes the file four times
   as large: 1.62 MB compressed instead of 0.38 MB (PlaneGCS: 0.14 MB). Either NuoCAD ships the large file, or step KS3
   (the switch) first writes the dozen curve functions the solver calls, in NuoCAD's own Rust, and ships a file near the
   small size. The second was not tried. *Recommended: decide for the large file now, and try the second in KS3.*
   **Answer: yes, the large file now.**
6. **Are two fully constrained sketches accepted at a slightly other place?** In a test that turns a linkage until three
   lines are exactly straight, the Rust solver's joint is 0.00017 mm from PlaneGCS's. In another, a line ends on an
   ellipse that it touches, and its end is 0.000016 mm away. In both, every constraint is met by both solvers and the
   shape is the same ("The same answers"). *Recommended: yes.* **Answer: yes.**

The owner's earlier answer that a sketch which is not fully constrained may open with points elsewhere (decision 11 of
the plan, what happens to saved designs) covers the four recordings whose bodies change.

## What a go leaves to do

Four tests of ordinary edits fail on the Rust solver for a reason on NuoCAD's side, not because upstream decided
otherwise. PlaneGCS passes them today, so the switch (step KS3) has to wait until they pass:

- **A slot moved by a dimension** (`sketch-offset.test.ts` "lets an offset slot move…",
  `sketch-dimension-inputs.test.ts` "takes a text along…"). NuoCAD replays a sketch from where it was drawn; upstream
  solves from the last solved state and refuses to start so far away. KS1 (solving in the kernel API) has to hand the
  solved state over. What PlaneGCS answers here is a twisted slot, so the tests' values change too.
- **A line dragged by a point beside it** (`drag.test.ts`). The request has to carry the grabbed spot, which upstream's
  drag takes.
- **A pattern of 500 copies** (`sketch-pattern.test.ts`). NuoCAD's guard that leaves out copies nothing refers to is
  part of its PlaneGCS code, so the gate ran without it. With the guard put in front of the Rust solver in a trial, the
  test passes. The guard has to move out of the PlaneGCS code.

The switch should also check every solved sketch against its constraints and refuse one that misses them, with more room
for curvature continuity (question 2): both solvers can report success wrongly ("Weaknesses of the Rust solver", "Faults
found in today's solver"). Upstream would have to change three small things before a running solve can be stopped
reliably ("Stopping a solve").

**Done in step KS1 (sketches in the API), 2026-12-28:** the request carries the last solved state and the grabbed spot, the
guard for pattern copies stands in front of either solver (`src/sketch/pattern-copies.ts`), and the four tests pass on the
Rust solver. The two slots of "takes a text along…" are others now, which both solvers can turn over. With the guard,
nine solves of two recordings no longer differ, and `sketch-pattern` ends as the same design on both solvers
(`expected.json`). Checking every solved sketch against its constraints, and stopping a solve, are left to KS3 and to
upstream.

**Two faults fixed, 2026-12-28.** After the go the owner had the two faults of the solver that questions 2 and 4 are about
reported to solidcraft, and fixed here until solidcraft had the fixes, which it has since `ca999a7d` (2026-12-30). They
were patches in `kernel/sketch/patches`, applied when the solver is built ([kernel/README.md](../kernel/README.md)). The answers above stand, and everything else
in this report is as it was measured before the fixes. With them:

| | Before | With the fixes |
|---|---|---|
| Smooth (curvature continuity, question 2; [#43035](https://github.com/tangency-labs/solidcraft/issues/43035)) | Missed by up to 0.00001 mm, in 41 different solves of the recordings | No solve of the recordings misses any constraint by more than 0.000001 mm. In "Free-form curves" the largest miss of a bend is 7e-12 mm, and a bend has no extra allowance any more in the check |
| `demos/constraints`, which has these joins | 34 solves with a point elsewhere, and another design at the end | 11, and the same design at the end |
| `offset-held-56`, a length on an offset's copy (question 4; [#43036](https://github.com/tangency-labs/solidcraft/issues/43036)) | 114 ms, 7.7 times as long as PlaneGCS | 7 ms, 0.35 times (timed on a busy computer, PlaneGCS beside it: 21 ms) |

An offset whose distance is measured by a driven dimension is as slow as before. `stairs-50-conflict`, the other slow case
of question 4, is not touched. The solver still reports one coordinate of a smoothly joined spline as free that PlaneGCS
holds.

The project's tests ran on the Rust solver again: of the 66 in the table under "The tests on the Rust solver", 61 still
fail, for the causes it names. The four that waited for step KS1 pass, and so does one of the three in `spline`, whose
cause was the inexact curvature.

**Free-form curves, 2027-01-01.** NuoCAD offers what "Free-form curves" found the solver able to hold: a point on a spline, a
tangent away from the ends, and curvature continuity with a fit point spline. The 0.0001 mm by which the gate saw such a tangent
missed are gone: since `ca999a7d` upstream measures a free-form curve against a line or a circle exactly, and for two free-form
curves, which it still compares by polylines (up to 0.03 mm apart), NuoCAD names the touching point for the solver from the start
(`named_first` in `kernel/sketch/src/solve.rs`). The tolerance stays 0.000001 mm. Of 1,400 random sketches (35 pairs of curves, 40
times each) 1,383 solve, none in more than 0.3 s; the others are refused with a reason.

## What was built

What this section names is the gate as it was measured. Step KS1 replaced its crate by `kernel/sketch` and
`kernel/wasm-sketch`, its adapter by `src/sketch/kernel-solver.ts`, and `stopping.ts` by `requests.ts`, whose crash checks
stay; the numbers under "Stopping a solve" need the gate's own crate, which is in this file's history.

- `kernel/gate-sketch/`: a small Rust crate that fetches upstream's solver by commit and exports one call, a request and
  an answer as JSON. None of upstream's code is in this repository. `clock/` in it stands in for the crate `web-time`,
  because upstream's kernel otherwise needs JavaScript glue only to read a clock.
- `scripts/kernel/sketch/`: the adapter behind NuoCAD's `SketchSolver` interface (`rust-solver.ts`), the comparison, and
  the measurements.
- `scripts/test.sh --kernel` runs `scripts/kernel/lane-sketch.sh`, and `.github/workflows/kernel-sketch.yml` runs the
  same in CI: it builds both files, runs the stopping and free-form checks, replays all recordings on both solvers, and
  fails when one of these recordings differs in another way than `scripts/kernel/sketch/expected.json` holds: which
  recordings show which difference on how many inputs, which come out as another design and at how many entries, and how
  far constraints are missed. A recording that is new, or was recorded again since, is named and does not fail it. CI
  runs it only for changes to `src/sketch/` or to the gate, because it compiles upstream's kernel each time. Its
  first run in CI passed. `scripts/test.sh --all` still needs no cargo and no network.
- The lane does not repeat everything in this report. The project's tests on the Rust solver, and with both side by
  side, are run by hand ("The tests on the Rust solver"), and so are the times ("Size and speed").
- `tests/kernel-sketch-gate.test.ts` checks the gate's own measure of a constraint's error, with PlaneGCS alone, and
  that the crate is at the commit the port ledger names.

Three things in the gate are the gate's and not upstream's. The adapter ties a second Fix of one point to a helper
point. It holds an arc's radius with a radius constraint, because upstream's solver holds the radii of circles and
ellipses only. And it adds a helper circle for a gap of radii between circles whose centres may part, or that start with
equal radii.

## 1. The builds, and how the crate would be taken

| File | Raw, bytes | gzip | brotli | Build time here |
|---|---|---|---|---|
| Rust solver without upstream's kernel | 2,043,423 | 523,134 | 381,319 | 41 s |
| Rust solver with it | 8,217,010 | 2,335,009 | 1,615,982 | 11 to 13 min |
| PlaneGCS today | 484,003 | 174,322 | 136,626 | (a package) |

Both compile without a change to upstream's code, are pinned by `Cargo.lock` and `rust-toolchain.toml` (1.99.1), and ask
their host only whether to stop. Optimised for speed instead of size, the small file is 2,319,399 bytes and the slowest
solve is 12% faster; that is not worth it.

| Way to take the crate later | What it costs |
|---|---|
| A dependency by commit (what the gate does) | Nothing in the repository. The first fetch took 4 min 23 s and 2.9 GB of disk, because cargo downloads upstream's whole history. A move of the pin changes one line in `Cargo.toml`, the lock file, and the Rust version when upstream's changes |
| A copy at the pin, small build | 15 crates, 288,239 lines of Rust, 13.2 MB raw (the solver's crate alone is 85,229 lines) |
| A copy at the pin, with upstream's kernel | 36 crates, 3,081,930 lines, 193.4 MB raw |

*Recommended:* the dependency by commit. A copy of three million lines is not reviewable, and an update would be a large
diff every time. If the crate has to be changed, patch files in this repository do it: a script fetches the commit,
applies them, and cargo builds that folder. (Corrected on 2026-12-28, when step KS1 did so: this report first named a
fork that cargo fetches by commit. The script fetches about 200 MB, as it takes one commit and the folders the solver
needs.)

**A third way, not tried.** The planar solver reaches upstream's kernel through one trait (`Curves`) and about a dozen
functions: splitting a spline into Bézier pieces, a point on it, the nearest point, a fitted spline, and checks of its
input. NuoCAD's own Rust for these would avoid 21 crates and about 6 MB raw. It needs a change to upstream's crate, or a
stand-in for its kernel crate.

## 2. The mapping

All 33 kinds of constraint and all five kinds of curve of NuoCAD's sketch model reach the Rust solver.

| NuoCAD | Upstream | How |
|---|---|---|
| Horizontal, Vertical (of a line, of two points), Coincident, Point on curve, Midpoint, Parallel, Perpendicular, Collinear, Tangent, Concentric, Smooth, Symmetric | The same | Directly |
| Distance (straight, along x, along y), point to line, length, line angle, angle, radius, diameter, arc length | The same | Directly |
| Distances from a line, a point or a circle to a circle's near or far edge | The same (`circle_distance` is upstream's `CircleCircleDistance`) | Directly |
| Equal | The same name | Differs for two ellipses: question 3 above |
| Fix | Fix | NuoCAD's says where, upstream's holds the point where it is: the point is put there first. A second Fix of one point becomes a tie to a fixed helper point |
| `radius_gap` | None | Upstream's distance of two nested circles, which for one centre is the gap of the radii. Where the centres may part, or the radii start equal, a helper circle about the first one's centre stands in for the second. A gap of zero is Equal |
| Pattern copies (`pattern_point`, `pattern_radius`) | The same | Directly; NuoCAD places the copies exactly afterwards, as today |
| Offset distance | An offset's own distance | Handled by NuoCAD's offset code around the solve, as today. Upstream's offset arc shares its source's centre and NuoCAD's has its own |
| Line, circle, arc, ellipse, spline (fit, control point, periodic) | The same | Directly |

**Only upstream has:** a point along a curve, symmetry of two lines, a point where a 3D curve pierces the sketch, a
slot's overall length, a diameter measured across an axis, conic curves, splines with their own knots, weights or
handles, and infinite lines.

**What upstream's solves after an edit take that NuoCAD does not hand over:**

- *The values before the edit.* Not needed: upstream measures a missing value on the sketch as it stands, which is right
  when the sketch was solved before. The gate uses this solve for everything that holds and drags nothing.
- *The stored solved positions,* when linked geometry moved. `SketchSolver` has no place for them.
- *The whole sketch's solved state.* This one matters. NuoCAD replays a sketch step by step from the positions it was
  drawn at, and upstream starts from the last solved state. A slot moved by 2 mm solves from the solved state and is
  refused in a replay from the drawing (`sketch-offset.test.ts`, "lets an offset slot move").
- *The spot a drag grabbed.* A line dragged by a point beside it is dragged by its middle here.
- *A budget, a cancel token, and how much to analyse.* The gate proposed that KS1 (sketches in the API) carry the last
  two; KS1 carries neither, because upstream has no reliable stop ("Stopping a solve") and each request already answers
  only what the app asks for (`solveSketch`, `sketchDetermined`, `sketchFreedoms`).

**A drag that cannot be met** is upstream's other gap. Its solver walks a point or a line as near as the constraints
allow. A circle dragged by its edge while its radius is given just fails, where PlaneGCS answers with the nearest
position. NuoCAD's drag command takes both as "cannot move" (`drag.test.ts` passes except for the grabbed spot).

## 3. The same answers

Every input went to both solvers: all solves of the 230 recordings replayed entry by entry (2,334 solves, 1,486
different ones), and all solves of the test suite (78,349 solves, 17,174 different ones, the recordings the tests replay
among them). After every solve that holds and drags nothing, both also said which points and curves are determined and
which coordinates are free (1,298 and 1,294 different sketches of the recordings, 14,619 and 14,606 of the tests; these
numbers are for sketches of up to 100 points). Of the tests' 363 sketches with more points, up to 2,005, 360 were
compared in a run of their own, and none differs. A row counts different inputs. Among them are five that made PlaneGCS
throw, in tests of its size limits and of its memory running out, where there is no answer to compare.

| What differs | Recordings | Tests | Why |
|---|---|---|---|
| Status | 1 | 95 | Equal of two ellipses (question 3); an offset whose sources came out in a shape NuoCAD cannot build the copies for; lines shrunk to nothing by one solver and refused by the other; drags that cannot be met ("The mapping"); sweeps that only the Rust solver solves; curvature that only one of the two solves; two neighbouring points of a fit spline on one another, which the Rust solver refuses; twisted slots; a tangent to a circle whose centre lies on the line; the pattern of 500 copies; four solves that only the Rust solver manages (constraints given twice, Collinear with a held line, a Tangent of a fit spline); two inputs of a test that breaks PlaneGCS on purpose |
| Degrees of freedom | 14 | 46 | Equal of two ellipses; a distance of zero; poses where PlaneGCS counts wrong; patterns of arcs, where the Rust solver counts wrong |
| Redundant constraints | 79 | 572 | Which of several constraints that say the same is named (below) |
| Conflicting constraints | 24 | 412 | Which of the constraints in conflict are named (below) |
| Determined points and curves | 0 | 29 | Below |
| Free coordinates | 23 | 104 | Of the recordings' 23, 12 are curvature continuity and 11 are wrong in PlaneGCS. The tests' are below |
| Positions, fully constrained | 8 | 2, and 11 up to 0.00006 mm | Curvature continuity, and the special cases below |
| Positions, not fully constrained | 138 | 1,202 | Many answers are valid, and the plan accepts another (decision 11, what happens to saved designs) |
| A constraint missed by PlaneGCS | 17 | 19 | A fault in today's NuoCAD (end of this report) |
| A constraint missed by the Rust solver | 41 | 82 | Curvature continuity only, by at most 0.00001 mm |

**A distance of zero** makes two points one point, which takes two degrees of freedom. The Rust solver counts two and
PlaneGCS one. Upstream is right.

**What is determined and what is free.** To tell who is right, each coordinate that only one solver calls free was moved
by 0.05 mm and the sketch solved around it, with both solvers. The coordinate is free when either gives a sketch that
meets its constraints by NuoCAD's own measure. What the 29 and 104 sketches of the tests are:

- *A distance of zero:* 15 and 16. The Rust solver is right.
- *Curvature continuity:* 4 and 58. PlaneGCS is right in all but 2: the Rust solver's finite step reads a coordinate as
  free that is held.
- *Other sketches where the Rust solver is right:* 6 and 22. PlaneGCS calls coordinates free that are held, or the other
  way round.
- *Other sketches where PlaneGCS is right:* 1 and 8. Two circles whose centres are level (one of each), two patterns of
  arcs, four sketches that the Rust solver refuses to solve and so says nothing about, and an end of an arc that is as
  far to the side as it can be.
- *Sketches without a solution:* 3, all of what is determined. Each solver describes the place where it gave up.

**Which constraint is redundant.** `explain.ts` takes each constraint that only one solver names out of the sketch and
solves again. PlaneGCS names every constraint of which one equation follows from the others. Upstream names one only
when nothing of it adds anything, never names a Fix, and names one of a pair and not both. What only the Rust solver
names can always be taken out without freeing anything, by its own count. In 210 cases a constraint that only PlaneGCS
names (Collinear, Fix) does free something.

**Which constraints conflict.** Upstream names what is still violated where the solve ended. PlaneGCS names the
equations it found linked. Without the constraints the Rust solver names, the rest solves in all 412 cases. Without
PlaneGCS's, it does not in 253.

**Fully constrained sketches at another answer.** None in a recording. In the tests:

- `parameters-refused.test.ts`: PlaneGCS says the sketch is fully constrained, but one of its lines can turn about the
  origin. The Rust solver counts that degree of freedom and leaves the line where it was, 22 mm from PlaneGCS's place.
  Not a fully constrained sketch, so not the owner's call.
- `sketch-sweep.test.ts`: three lines pulled exactly straight. At that turning point a length error of 0.0000000007 mm
  is 0.00017 mm sideways. Both answers meet every constraint. **Accepted by the owner** (question 6).
- Two solves in `sketch-wider.test.ts` (a line's end on an ellipse it is tangent to) are 0.000016 mm apart for the same
  reason. **Also accepted** (question 6).

**Lines shrunk to nothing.** A line of no length is parallel to everything, so shrinking it "solves" two directions that
contradict each other. PlaneGCS did so in 36 of the tests' inputs and the Rust solver in 25; in the recordings neither
did. NuoCAD's commands check for it (`collapsed`) and refuse such an answer from either solver.

**Weaknesses of the Rust solver** found on the way, for a report to upstream:

- *A tangent between a line and a circle whose centre lies exactly on the line* is refused, although the circle only has
  to move aside. One millionth of a mm off the line, it solves. PlaneGCS solves both.
- *Patterns of arcs:* in 2 of 8 poses tried of one circular pattern of arcs, it counts one degree of freedom too few (8,
  not 9). Upstream works out these equations' derivatives by tiny steps, and the rounding grows with the coordinates
  until a redundant equation looks like a new one. Of 60 poses each it went wrong in none up to about 30 mm from the
  origin, in 4 at 100 mm and in 18 at 300 mm. It needs several copies of an arc that are all tied to something: of 140
  other sketches, scaled up to 30 times, none was affected. NuoCAD's guard that leaves unused copies out makes it rarer.
- *A radius that would have to pass through zero* is given back without its sign, and the sketch counts as solved. Two
  circles of radius 2 with a gap of 7 between their radii come out as 0.33 and 6.67, a gap of 6.33. PlaneGCS gives back
  -0.83 and 6.17, a radius that is no radius. No recording or test has such a sketch.
- *Its solve after an edit gives up early in WebAssembly* on large connected groups ("Size and speed").
- *Curvature continuity* by a finite step (question 2), and *a dimension on an offset's copy* is slow (question 4).

### The tests on the Rust solver

`KS0_MODE=rust bunx vitest run --config scripts/kernel/sketch/vitest.config.ts` runs the project's tests on the Rust
solver. With `KS0_MODE=beside KS0_OUT=<an existing folder>` PlaneGCS answers and the Rust solver gets a copy of every
input.

With the Rust solver in PlaneGCS's place, 9,337 of the 9,405 tests pass, 66 fail and 2 are skipped (with PlaneGCS the
same 2 are skipped and none fails). Every one was looked at:

| Tests | Why they fail |
|---|---|
| 14 in `planegcs`, `planegcs-restart`, `connected-groups` | They test PlaneGCS's own mechanisms: its memory running out, its retries, its groups. The plan asks to list such tests apart and not to run them on the other solver. They were run, because whole files are, and are counted here; the tests of the solver's name too |
| 4 in `cadops-edges`, `runtime`, `sketch-inspect`, `sketch-report` | They expect the solver to be called "planegcs" |
| 25 in the four files that replay recordings (`sessions-backwards`, `sessions-golden`, `sessions-rerecord`, `sessions-undo-runtime`), 1 in `late-kernel` | The recordings above. Seen again: the four with other bodies, `dimension-side-kept` (a distance of zero), and scripts that expect a refusal or a position of PlaneGCS's |
| 2 in `changed`, `sketch-report` | A radius reads 5.999999999999926 where the test wants exactly 6 |
| 7 in `changed`, `sketch-wider`, `sketch-dimension-inputs` | The sketch is not fully constrained and moves elsewhere. Some of the tests count how often NuoCAD's workaround for PlaneGCS was needed, and it never was |
| 1 in `sketch-dimension-inputs`, 1 in `sketch-dimension-far` | A distance of zero; two circles' centres exactly level, where upstream reads the distance along x as determined |
| 1 in `sketch-dimension-inputs`, 1 in `sketch-offset` | Slots: PlaneGCS's answer is twisted, and the replay does not start from the solved state |
| 2 in `sketch-refusal` | Upstream names no Fix among the conflicting constraints, so the message does not name the fixed lines |
| 1 in `ellipse` | Equal of two ellipses (question 3) |
| 1 in `drag` | The grabbed spot is not handed over |
| 1 in `hostile-params` | The tangent to a circle centred on the line |
| 1 in `sketch-pattern` | The pattern of 500 copies, all in the solve, because the gate runs without NuoCAD's guard |
| 3 in `spline` | Curvature by a finite step; a solve that only the Rust solver manages; another wording of a refusal |

## 4. Upstream's own values

NuoCAD's tests mark a value with the solver's name where PlaneGCS differs from upstream. The marked case is a 10 mm line
set to 6 mm. Upstream moves each end by 2 mm, and the Rust solver does exactly that. PlaneGCS moves them by 3.08 mm and
0.92 mm. `solver-behaviour.test.ts`, which follows upstream's own regressions, passes on the Rust solver with its solve
after an edit. With its plain solve one case fails (a circle jumps out of the angle between two lines,
#18631), so KS1 (solving in the API) must call the solve after an edit.

## 5. Free-form curves

`scripts/kernel/sketch/freeform.ts --check`. The errors are measured on the returned curve by NuoCAD's own code. The
check fails when a case that has a solution fails in the build with the kernel, or is missed by more than the tolerance;
at the gate, a tangent away from a curve's ends was allowed 0.001 mm and a bend 0.00002 mm (since step KS1 (sketches in
the API) and the curvature fix, a bend has no extra allowance any more, and the weighted spline is no longer in
`freeform.ts` because NuoCAD has none).

| | With upstream's kernel | Without it |
|---|---|---|
| A point on a fit, control point, periodic or weighted spline | On it, to 1e-13 mm | Fit, periodic and weighted splines fail |
| Tangent at a spline's end | To 1e-12 mm | **Reported solved but 9.5 mm off** (fit); control point splines work |
| Tangent to a line away from its ends | To between 1e-15 and 1e-4 mm, so past the tolerance: upstream measures it on a polyline of the curve. NuoCAD refuses this constraint today | **Reported solved but up to 1.7 mm off** (fit), 7.5 mm (weighted) |
| Curvature continuity (Smooth) | To 1e-6 mm, weighted 8e-6, and up to 1e-5 in the recordings (question 2) | **Reported solved but 9.5 mm off** (fit), 0.1 mm (weighted) |
| Periodic splines | Work | Every sketch with one fails |

So **only the build with upstream's kernel can ship**, unless NuoCAD writes those functions itself. That build also does
three things PlaneGCS cannot: a point on a spline, a tangent away from the ends, and curvature continuity with a fit
spline.

## 6. Size and speed

`node --import tsx scripts/kernel/sketch/timing.ts` takes these times. Both solvers on one machine (Apple M5 Pro, Node
24, the build with upstream's kernel), by the rules fixed before the run. The sizes are under "The builds". Its load was
12 when the run began and 5 at its end, on 18 cores.

**All solves of the recorded sessions:** PlaneGCS 342 ms, the Rust solver 248 ms, **0.73 times**; medians of five passes
that differ by less than 4%.

| Sketch | Unknowns | PlaneGCS, ms | Rust, ms | Rust / PlaneGCS | Bar |
|---|---|---|---|---|---|
| `stairs-50` | 100 | 0.79 | 0.52 | 0.67 |  |
| `stairs-150` | 300 | 8.79 | 1.11 | 0.13 |  |
| `stairs-290` | 580 | 49.60 | 1.90 | 0.04 |  |
| `stairs-150-shaken` | 300 | 9.30 | 0.99 | 0.11 |  |
| `wave-50` | 100 | 0.85 | 0.66 | 0.77 |  |
| `wave-150` | 300 | 11.90 | 1.95 | 0.16 |  |
| `wave-angles-50` | 100 | 2.44 | 0.47 | 0.19 |  |
| `wave-angles-150` | 300 | 63.14 | 1.31 | 0.02 |  |
| `rectangles-36` | 288 | 1.19 | 0.80 | 0.67 |  |
| `rectangles-225` | 1800 | 9.20 | 4.76 | 0.52 |  |
| `rectangles-60-shaken` | 480 | 6.27 | 1.40 | 0.22 |  |
| `redundant-9` | 72 | 1.32 | 0.40 | 0.30 |  |
| `redundant-45` | 360 | 68.14 | 1.87 | 0.03 |  |
| `redundant-strip-5` | 40 | 0.57 | 0.25 | 0.44 |  |
| `redundant-strip-20` | 160 | 15.35 | 1.10 | 0.07 |  |
| `offset-16` | 34 | 0.33 | 0.35 | 1.07 |  |
| `offset-held-16` | 34 | 1.30 | 5.53 | 4.27 |  |
| `offset-56` | 114 | 1.60 | 1.02 | 0.63 |  |
| `offset-held-56` | 114 | 14.82 | 114.44 | 7.72 | past the bar |
| `pattern-5x5` | 225 | 0.23 | 0.83 | 3.63 |  |
| `pattern-10x10` | 900 | 0.69 | 3.10 | 4.52 |  |
| `pattern-5x5-held` | 227 | 0.19 | 0.78 | 4.15 |  |
| `pattern-round-36` | 182 | 0.17 | 2.92 | 17.61 |  |
| `drawing-60` | 1080 | 1.97 | 1.09 | 0.55 |  |
| `drawing-12-fixed` | 216 | 0.86 | 0.32 | 0.37 |  |
| `meander-6` | 40 | 0.61 | 0.67 | 1.09 |  |
| `meander-24` | 148 | 13.03 | 4.43 | 0.34 |  |
| `meander-24-shaken` | 148 | 11.80 | 4.98 | 0.42 |  |
| `freeform` | 60 | 1.54 | 0.70 | 0.45 |  |
| `stairs-50-conflict` | 100 | 0.83 | 21.67 | 26.24 | past the bar |
| `wave-50-dragged` | 100 | 8.02 | 0.61 | 0.08 |  |
| `rectangles-36-dragged` | 288 | 1.19 | 0.72 | 0.61 |  |
| `meander-6-held` | 40 | 1.13 | 0.65 | 0.57 |  |
| `stairs-500` | 1000 | - | 2.90 | - |  |
| `stairs-1500` | 3000 | - | 9.13 | - |  |
| `rectangles-600` | 4800 | - | 12.95 | - |  |
| `sessions/sketch-draw 22` | 187 | 0.89 | 0.50 | 0.57 |  |
| `demos/sketch-editing 33` | 162 | 4.44 | 0.76 | 0.17 |  |
| `demos/shapes-and-curves 16` | 132 | 1.20 | 0.33 | 0.28 |  |
| `sessions/sketch-pattern 8` | 112 | 0.19 | 0.97 | 5.02 |  |
| `sessions/constraints-wider 46` | 100 | 1.00 | 0.23 | 0.23 |  |
| `sessions/canvas-trace 1` | 86 | 0.05 | 0.09 | 1.72 |  |
| `sessions/dimension-edits 15` | 63 | 0.39 | 0.26 | 0.67 |  |
| `sessions/splines 18` | 62 | 0.26 | 0.30 | 1.14 |  |
| `sessions/sketch-offset-shared 26` | 52 | 0.34 | 0.25 | 0.74 |  |
| `sessions/sketch-offset-modify 11` | 51 | 0.36 | 0.20 | 0.57 |  |

The two past the bar gave about the same in five earlier runs (115 to 122 ms, and 22 to 24 ms).

- `offset-held-56`: upstream gives the solver the whole offset as one block of equations that reads every unknown, so its
  sparse matrix is full. Laying it out (`Pattern::new`) takes about 70% of the time, and twice the lines take eight times
  as long. With the length on the source instead (`offset-56`) it takes 1 ms. (Corrected on 2026-12-28: this report first
  blamed the derivatives by small steps, which take about 3%. With one block for each line, tried in a scratch copy of
  upstream's `main`, 114 lines take 8 ms instead of 520.)
- `stairs-50-conflict`: upstream's solve after an edit walks to the new value in steps before it gives up. Its plain
  solve takes 7 ms.

Long chains and redundant constraints are up to 50 times faster. Patterns are slower by ratio and stay under 4 ms. A
lattice of 1,800 unknowns in one group takes about 1.2 s with upstream's plain solve; PlaneGCS refuses it. Upstream's
solve after an edit takes such a lattice with 800 unknowns and gives up at 1,152, for the reason below.

**Guards that can go with PlaneGCS:** the limit of 600 unknowns in one connected group and 2,000 in all (upstream
refuses above 4,000 in one group, as data and not as a crash); the second and third method tried on small sketches; the
two layouts of an ellipse's axes tried in turn; holding a mirror's axis; leaving solved groups out; the extra passes for
a fit spline's tangent; the reload after running out of memory. The Rust solver ran without all of them.

**Guards that stay:** pattern copies nothing refers to are left out of the solve. The Rust solver needs this for another
reason: its solve after an edit gives itself 256 billion units of work, and in WebAssembly, where numbers of that type
are 32 bits, only 4.3 billion. A pattern of 125 rectangles in one group then fails after a dimension is changed, while
upstream's desktop build solves 350 and its plain solve takes all 500. The trial solves that keep a line's or circle's
size when a constraint is added stay too, and so does the check for lines shrunk to nothing: both belong to the command.
The loop that moves offset copies after their sources stays as long as an offset arc has its own centre.

## 7. Stopping a solve

`node --import tsx scripts/kernel/sketch/stopping.ts` measured this, on both builds with the same result (the script went
with the gate's crate in step KS1 (sketches in the API); see "What was built"). "Runs on" is the time from the stop to
the answer. Two sketches were stopped: the offset with 56 lines and a length on its copy (0.12 s), and a lattice of
1,800 unknowns in one group (1.3 s).

| Case | Does it work in the build that would ship? | How long the solve runs on |
|---|---|---|
| A budget of work that runs out | **No, not one a caller can set.** The public budget limits only the preparation. A second public number, for numerical work, changed nothing on the offset, and made the lattice fail without ending it much sooner. The budget that stops iterations is private to upstream's crate and has a fixed size | - |
| A token that cancels after a chosen number of reads | **Yes with the plain solve. After an edit it stops the solve, but takes longer than letting it finish** | Plain: the answer comes after 43 to 64 ms of the offset's 118, and after about 100 ms of the lattice's 1,300. After an edit: 330 to 350 ms, for a solve that takes 119 |
| A stop from outside, while the solve runs | **In part.** Upstream's token is a flag and reads no clock. The gate lets the module's memory allocator ask the host, which needs no change upstream | Plain, while it iterates: stopped 9 of 9 times, ran on 32 to 36 ms (median). After an edit: stopped 9 of 9 times, ran on 322 ms. In the last reading of degrees of freedom and redundant constraints, which never looks at the token: 0 of 9 |

**Why a stop after an edit is slow.** Upstream takes a cancelled solve for one that failed. It then walks from the old
value to the new one, and halves its step each time that fails: six more runs (`continue_values` in
`crates/sketch/src/solver.rs`). This loop looks at its budget and not at the token, and each run works out all
derivatives once before it notices the stop. The app would call this solve for every edit.

So the API can promise neither a work budget nor a deadline on upstream's crate as it is. Three small changes upstream
would give both: a public budget for the iterations, a look at the token in that loop, and one in the last reading.
Until then only ending the instance, in a worker of its own, stops a solve at once.

## 8. A panic

A deliberate panic ends the instance with an error that carries the panic's message. A fresh instance answers the same
solve with the same result about 1 ms later. Loading the file takes 0.6 ms without and 2.6 ms with upstream's kernel,
and an idle instance holds 1.3 to 1.5 MB. No solve of a test or a recording panicked. A stop question that throws is
handled in the same way.

## 9. Designs that exist

Of 230 recordings (`tests/sessions/` and `demos/`), 195 solve a sketch.

| | How many | Which |
|---|---|---|
| End with other positions | 19 (22 at some entry); since KS1 (sketches in the API) and the fixes, `expected.json` lists 17 (21 at some entry) | `expected.json` lists them. At the gate one was a demo, `demos/constraints`, 0.00006 mm away (it now ends as the same design) |
| End with other bodies | 4, no demo | `ellipses` (volume 1062.8 to 986.2 mm³), `preferences-sketch` (685.6 to 700.0 mm³), `sketch-draw` (a corner 0.09 mm higher), `sweep-loft` (the elbow's volume 56.30 to 56.17 mm³) |

All four sketches have degrees of freedom left (18, 13, 81 and 5), so both results are valid. This is the count decision
11 of the plan (what happens to saved designs) asked for.

## 10. What it took

One agent, from the evening of 2026-12-27 into the night: about five hours, with the reviews and what they changed. The
plan's estimate was "CC M". Much of it was waiting: the build with upstream's kernel (11 to 13 minutes, three times) and
the test suite on both solvers (10 to 20 minutes for each full comparison). It added about 480 lines of Rust and 2,200
lines of TypeScript, tests and measurements included.

## Licences that travel with the built file

- Upstream's own crates, the solver included: MIT or Apache-2.0.
- Crates of upstream's solidcore workspace: **Apache-2.0 alone**. The small build holds ten of them (among them
  `cad-geom` and `cad-values`), the build with the kernel all of solidcore.
- solidcore's notice says it is a Rust port of SMLib as part of NVIDIA's USD BRep: "Copyright (c) 2020-2026, NVIDIA
  CORPORATION & AFFILIATES". It has to be reproduced (`NOTICE` in this repository already does).
- Third-party crates: MIT, Apache-2.0, Zlib and Unicode-3.0. The small build holds 51 packages, the large one 84.
  Nothing is LGPL or GPL. Step KS3 (the switch) publishes the generated list with the file.

## Faults found in today's solver

These are in NuoCAD now, whatever the decision. They are in [`TODOS.md`](../TODOS.md) and were not fixed here.

- **Crossing circles.** A distance between two crossing circles can be reported solved while it is 5.5 mm off
  (`constraints-wider`, from its 27th solve on).
- **Twisted slots.** Two tests accept a slot whose straight sides fold back into its round ends. The Rust solver
  recognises the fold and refuses.
- **A constraint reported as met that is not,** twice in the tests: an arc length of zero (2.8 mm off) and a mirrored
  pair of arcs (1.5 mm off).
- **Wrong degrees of freedom** in rare poses, for instance two arcs about one centre with their mirror images, or two
  lengths given to the same pair of points.

## What was installed on this machine

Nothing new. Cargo's download cache holds upstream's repository now (about 2.9 GB under `~/.cargo/git`, plus the
packages). The Rust version was already there.

## Remarks on the plan

- **"Stopping a solve"** says a solve request can carry a budget of work. With upstream's crate as it is, that budget
  stops nothing. It also leaves open whether a clock can stop a solve without a change upstream: in part (section 7).
- **The debug record** is to name which strategy ran ("What the Rust layer adds for sketches"). Upstream's report gives
  iterations, residual, failing and folded constraints and the largest group, but not which method ran.
- **The size.** The plan's 1.60 MB for the larger file holds (1.62 MB here, with the gate's JSON).
- **`radius_gap`,** which the plan lists as lacking a counterpart, maps onto upstream's distance of nested circles, with
  a helper circle where the centres may part.
- **The comparison to come** (steps KS1 to KS3, solving in the API to the switch): the lane's
  `scripts/kernel/sketch/expected.json` counts differences. It is written again (`summary.ts <dir> --write`) when a
  recording is recorded anew or added to the comparison.

## Changed after the first run

Reviews of this branch found faults in the gate itself. They were corrected, and every recording and test was compared
again. The tolerance and the timing set did not change. Neither did any count of the recordings.

- *Offset copies.* The measure fixed before the run compared an offset's distance with itself. Now each copy is measured
  against where NuoCAD puts it from its source, on the right side.
- *Lines shrunk to nothing* are a difference of their own. Before, they counted as meeting every direction.
- *The Rust solver on its own earlier results.* Before, its errors were measured only on inputs that PlaneGCS had
  produced.
- *What is determined and free* is now also compared after the tests' solves, not only after those of the recordings.
- *Free-form curves.* Directions and bends at a spline's end were measured by a small step, which showed misses of
  0.000005 mm that were not there. They are exact now. The check had allowed 0.001 mm for every case and says now which
  two may miss the tolerance.
- *Stopping* had been measured on the plain solve only, and not on the solve after an edit.
- *The adapter* answered a few rare requests in another way than PlaneGCS: dragging a circle that is projected from
  elsewhere, holding a point where its Fix does not put it, dragging beside held points and radii, and a gap of radii
  that is zero, that starts from equal circles, or whose centres part.
- *The check in the lane* let three kinds of wrong answer pass: an earlier solve of a recording with the same input as a
  later one, a position that is no number, and a held point that moved. No recording or test had one of them.
- *The times* were taken again on the last build.

## Fixed before the run

Committed before the first comparison (2026-12-27). At that commit the timing set had been solved by PlaneGCS alone, to
check that it is well formed, and no sketch had been given to upstream's solver.

**The tolerance: 0.000001 mm (1e-6 mm).** It holds for both questions the plan asks with it:

- A solved sketch meets its own constraints when none of them is missed by more. Upstream's solver accepts a solution at
  the same largest residual, and NuoCAD connects two points that are this close.
- A fully constrained sketch comes out where it did when no point and no radius lies farther from PlaneGCS's.

For a sketch whose largest coordinate is past 1 m, it is that coordinate divided by 10^9. How each kind of constraint's
error is measured in mm is `scripts/kernel/sketch/constraint-error.ts`: a direction that is off counts as the angle
times the length of the shorter curve, a curvature as how far the two curves part over that length. It reads positions
and radii only.

A point of a fully constrained sketch past the tolerance is listed under one of two names. *The same place, less
exactly* is up to 0.0001 mm away, which NuoCAD's golden files take for the same place. *Another place* is anything
farther. Neither is within the bar.

**What "fully constrained" means here.** PlaneGCS, the solver a design has today, solves the sketch and reports no
degree of freedom.

**The timing set.** 36 sketches built by `scripts/kernel/sketch/timing-set.ts`, the same every time, and ten solves of
the recorded sessions. Each is solved five times to warm up and then 15 times; its time is the median. The time is that
of a whole `SketchSolver.solve` call, with what the adapter does around the solver. The unknowns are two for each free
point and one for each circle's or ellipse's radius. Three of the 36 are past what PlaneGCS takes and stand outside the
bar.

| Sketch | What it is | Unknowns |
|---|---|---|
| `stairs-50` | 50 level and plumb lines end to end, every length given; the first length changed by 10% | 100 |
| `stairs-150` | 150 level and plumb lines end to end, every length given; the first length changed by 10% | 300 |
| `stairs-290` | 290 level and plumb lines end to end, every length given; the first length changed by 10% | 580 |
| `stairs-150-shaken` | the same 150 lines, every point moved off by up to 1 mm | 300 |
| `wave-50` | 50 lines end to end, only their lengths given; the middle length changed by 10% | 100 |
| `wave-150` | 150 lines end to end, only their lengths given; the middle length changed by 10% | 300 |
| `wave-angles-50` | 50 lines end to end, every length and corner angle given; the middle angle changed by 5% | 100 |
| `wave-angles-150` | 150 lines end to end, every length and corner angle given; the middle angle changed by 5% | 300 |
| `rectangles-36` | 36 separate dimensioned rectangles; one width changed by 10% | 288 |
| `rectangles-225` | 225 separate dimensioned rectangles; one width changed by 10% | 1800 |
| `rectangles-60-shaken` | 60 separate dimensioned rectangles, every point moved off by up to 1 mm | 480 |
| `redundant-9` | 9 separate rectangles, each held several times over; one width changed by 10% | 72 |
| `redundant-45` | 45 separate rectangles, each held several times over; one width changed by 10% | 360 |
| `redundant-strip-5` | 5 such rectangles joined in a strip, their heights given again and again; every point moved off by up to 0.5 mm | 40 |
| `redundant-strip-20` | 20 such rectangles joined in a strip, their heights given again and again; every point moved off by up to 0.5 mm | 160 |
| `offset-16` | a comb of 16 lines and its offset; one length changed by 4 mm | 34 |
| `offset-held-16` | the same with the length given on the offset's copy | 34 |
| `offset-56` | a comb of 56 lines and its offset; one length changed by 4 mm | 114 |
| `offset-held-56` | the same with the length given on the offset's copy | 114 |
| `pattern-5x5` | a circle and a triangle patterned 5 by 5; the seed moved 2 mm | 225 |
| `pattern-10x10` | a circle and a triangle patterned 10 by 10; the seed moved 2 mm | 900 |
| `pattern-5x5-held` | the 5 by 5 pattern with a point held at a distance from its last copy; the seed moved 2 mm | 227 |
| `pattern-round-36` | 36 copies round the origin, a line tied to the last; the seed 3 mm farther out | 182 |
| `drawing-60` | an imported SVG of 60 outlines (540 lines), one line given a length | 1080 |
| `drawing-12-fixed` | an imported SVG of 12 outlines (108 lines), every point fixed | 216 |
| `meander-6` | 6 half-round arcs and 7 lines in a meander, tangent at every joint; the radius changed by 10% | 40 |
| `meander-24` | 24 half-round arcs and 25 lines in a meander, tangent at every joint; the radius changed by 10% | 148 |
| `meander-24-shaken` | the same 24 arcs, every point moved off by up to 0.3 mm | 148 |
| `freeform` | four ellipses with a tangent line each, a control point and a fit point spline tangent to lines; one ellipse's radius changed by 10% | 60 |
| `stairs-50-conflict` | the 50 lines with a distance between their ends that contradicts them (it has no solution) | 100 |
| `wave-50-dragged` | 50 lines with their lengths given, the far end dragged 5 mm | 100 |
| `rectangles-36-dragged` | 36 dimensioned rectangles, one dragged 5 mm by a corner | 288 |
| `meander-6-held` | the 6 arcs with the first line held in place; the radius changed by 10% | 40 |
| `stairs-500` | 500 level and plumb lines end to end; the first length changed by 10%. Past PlaneGCS's size limit: the Rust solver alone, outside the bar | 1000 |
| `stairs-1500` | 1500 level and plumb lines end to end; the first length changed by 10%. Past PlaneGCS's size limit: the Rust solver alone, outside the bar | 3000 |
| `rectangles-600` | 600 separate dimensioned rectangles; one width changed by 10%. Past PlaneGCS's size limit: the Rust solver alone, outside the bar | 4800 |

The ten recorded solves were picked by a rule: every recording under `tests/sessions/` and `demos/` is replayed entry by
entry on PlaneGCS, its solve with the most unknowns is taken, and the ten largest of those are in the set.

| Recording | Which of its solves | Unknowns |
|---|---|---|
| `tests/sessions/sketch-draw` | 22 | 187 |
| `demos/sketch-editing` | 33 | 162 |
| `demos/shapes-and-curves` | 16 | 132 |
| `tests/sessions/sketch-pattern` | 8 | 112 |
| `tests/sessions/constraints-wider` | 46 | 100 |
| `tests/sessions/canvas-trace` | 1 | 86 |
| `tests/sessions/dimension-edits` | 15 | 63 |
| `tests/sessions/splines` | 18 | 62 |
| `tests/sessions/sketch-offset-shared` | 26 | 52 |
| `tests/sessions/sketch-offset-modify` | 11 | 51 |

**The total over the recorded sessions** is the time of every `SketchSolver.solve` call while all 230 recordings are
replayed entry by entry (2,334 calls on PlaneGCS).

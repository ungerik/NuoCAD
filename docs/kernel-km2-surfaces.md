# Surfaces in the kernel module

*Written before step KM4 (removing replicad, 2026-12-31). The adapter `src/kernel/replicad.ts` and the scripts and tests that
compared with it are gone; `git show 839f46ad3:<path>` shows a file as it was.*

The report of the sixth and last family of step KM2 (moving the operations from TypeScript to the module) of the
[kernel plan](plans/2026-12-27-occt-kernel-module.md): the 21 operations that make, cut, join and reshape surface bodies.
With this family the module has all 75 methods and step KM2 (moving the operations) is complete. The app still runs on
today's adapter, `src/kernel/replicad.ts`, until step KM3 (the switch).

Three words: **the module** is NuoCAD's own kernel, C++ OpenCascade (OCCT) behind a thin C++ layer and a Rust kernel in
`kernel/`. **Today's adapter** is the TypeScript that does the same work on replicad's build of OCCT. **A sheet** is a
surface body: faces without a volume.

## The result

All 21 operations are in the module and agree with today's adapter on every test and recorded session that uses them: no
answer of theirs differs in 3,855 calls.

`bun scripts/kernel/compare.ts --second tests/kernel-gate/module.ts --every-test` ran the whole test suite, 9,846 tests, on
both adapters side by side, with all six families in the module: 9,814 agree and 32 differ.

| Method | Calls | Refused by both | Numbers the same bit for bit | Largest difference, as a share of the tolerance |
|---|---|---|---|---|
| `extrudeSheet` | 638 | 0 | 100% | none |
| `revolveSheet` | 73 | 1 | 100% | none |
| `sweepSheet` | 41 | 2 | 100% | none |
| `loftSheet` | 59 | 1 | 100% | none |
| `stitch` | 187 | 0 | 99.8% | 0.2 billionths |
| `unstitch` | 87 | 2 | 99.8% | 0.1 billionths |
| `reverseFaces` | 36 | 0 | 98.8% | 0.1 billionths |
| `patchRegions` | 319 | 0 | 100% | none |
| `patchEdges` | 183 | 2 | 98.8% | 0.3 billionths |
| `trim` | 194 | 6 | 100% | none |
| `split` | 427 | 10 | 100% | none |
| `joinLumps` | 906 | 0 | 100% | none |
| `untrim` | 53 | 2 | 100% | none |
| `extend` | 175 | 1 | 100% | none |
| `ruled` | 65 | 1 | 100% | none |
| `blend` | 35 | 1 | 100% | none |
| `boundaryLoop` | 90 | 1 | 99.8% | 0.7 billionths |
| `boundaryNetwork` | 45 | 1 | 99.8% | 0.2 billionths |
| `surfaceCorner` | 119 | 11 | 99.8% | 0.2 billionths |
| `matchSurface` | 59 | 4 | 98.4% | 2.2 billionths |
| `fairFaces` | 64 | 2 | 98.2% | 0.2 billionths |

- **The gate's frozen set** of 2,406 tests agrees: 0 differ, three ways (plain, with unrelated memory allocated before each
  call, and checking that no operation changes a body it is given), and 195 checks of the module pass
  (`scripts/kernel/lane-occt.sh`). `scripts/test.sh --all` passed with 9,852 tests and 2 skipped.
- **32 tests differ, none of them in an operation of this family.**
  - 27 are booleans on a body with a modelled thread or a twisted sweep, where both adapters find the same rings of one
    round wall and number them otherwise (`bore#8` for `bore#9`). Rounding decides that order, and the sine of today's
    adapter and of the module differ in the last bit. The [report of the sweeps](kernel-km2-sweeps.md) shows the cause by
    experiment and asks the owner what to do about it.
  - 5 are texts of STEP files, `0` against `-0` in one direction: the five tests named in the
    [report of exchange and sections](kernel-km2-exchange-sections.md) ("The sign of a zero, lost when the comparison hands
    a body over").
- **Five calls of this family were left to today's adapter,** all refused as "not supported yet" by the module: one of
  `patchEdges`, one of `boundaryLoop`, one of `extend` and two of `blend`. The comparison does that with every refusal of
  this kind. Today's adapter refuses the five as well, in the same words.
- **145 bodies** were handed to the module as bytes for calls of this family, because it had not made them itself.
- **Refusals** are the same sentences. `tests/kernel-module/surfaces.check.ts` asks both adapters for 67 more that no test
  of the app reaches: no curves, a length that is no number, a curve past the modelling range, a face the body lacks, and
  two mistakes in one call.
- **Order and names:** faces, edges and corners come in the same order with the same names, each compared with the place it
  names.
- **Bodies that go in come out as they were.** The same file compares the bytes of every body before and after each of the
  21 operations. OCCT notes curves, tolerances and marks in what it works on, so the operations that would do so get copies.
  `NUOCAD_KERNEL_INPUTS=1` with `tests/kernel-gate/module-through-bytes.ts` asks the same on the app's own tests and found
  no changed body. Earlier checks found that `stitch` and `trim` left a mark ("this face was looked at") in a given surface
  that closes, which is mended and has a test. `matchSurface` had such a case that no test of the app reaches: where the
  rebuilt face holds one edge of a hole or a notch as it is and the others are drawn anew, joining them moved a corner of
  the given sheet. It joins copies now, and that has a test too. A review found a fourth case on bodies placed as a whole
  (below).

## What moved where

The operations are in `kernel/ops/src/sheets/`:

| Operations | Rust | From `src/kernel/replicad.ts` |
|---|---|---|
| `extrudeSheet`, `revolveSheet`, `sweepSheet`, `loftSheet` | `drawn.rs`, `drawn_names.rs` | the functions of these names, `sheetTopology` and the namings beside it |
| `stitch`, `unstitch`, `reverseFaces` | `join.rs` | the same, `closedShellsSolid`, `sewnSeams` |
| `trim`, `split`, `joinLumps` | `cut.rs`, `split.rs` | `trim`, `trimCutter`, `splitBy`, `splitShape`, `joinedLumps` |
| `untrim` | `untrim.rs` | the same |
| `extend` | `extend.rs`, `extend_meets.rs` | `extend`, `extendFace`, `taylorStrip`, `lawStrip`, `planarGrown`, `extensionMeets` |
| `patchRegions`, `patchEdges` | `patch.rs`, `fill.rs` | the same, `planarFill`, `heightFace`, `crownPoints` |
| `ruled`, `blend` | `ruled.rs`, `blend.rs` | `ruledSurface`, `blendSurface` |
| `boundaryLoop`, `boundaryNetwork` | `boundary.rs` | `boundaryLoopSurface`, `boundaryNetworkSurface` |
| `surfaceCorner` | `corner.rs` | `surfaceCornerShapes`, `seamGroups` |
| `matchSurface`, `fairFaces` | `matched.rs`, `fair.rs` | `matchSurfaceShapes`, `fairFaceShapes` |

`edges.rs` and `topology.rs` hold what several of them share: chains of picked edges, and the names a body's parts keep.
The calls into OCCT are in `kernel/occt/shim/sheets.cpp` and `fill.cpp`, written anew, and check the lengths of the grids
of points and lists of poles they read (`kernel/occt/src/fill.rs`, `fill.cpp`). The build for tests counts their objects:
none is left when the bodies are released (`tests/kernel-module/apart.check.ts`). `surfaceCorner` uses `chamfer.cpp` of the
family of rounds and walls for the bevel between two surfaces, and `extend` and `untrim` share `Working` in `walls.cpp`
with that family.

Geometry that needs no OCCT has Rust tests:

| Rust | From | Tests |
|---|---|---|
| `kernel/geom-solidcore/src/height.rs` | `src/kernel/heightFill.ts`, which follows solidcore | five of its own; the TypeScript had none by itself |
| `kernel/geom-solidcore/src/side.rs` | `src/kernel/matchSide.ts`, which follows solidcore | those of `matchSide` in `tests/surface-match.test.ts`, with the same inputs |
| `kernel/geom/src/fair.rs` | `src/kernel/fair.ts` | shared test vectors, `kernel/geom/vectors/fair.json`, and three of its own |
| `kernel/geom/src/profile.rs` | `arcSweep`, `sheetCurveLength`, `segmentTangent`, `wallSegment` | three of its own |

`heightFill.ts` and `matchSide.ts` are used by today's adapter alone, so they go with it at step KM4 (replicad is removed).
Only today's adapter calls `fairNet` in `src/kernel/fair.ts`; `src/kernel/module.ts` uses its `fairOptionsError` and the
commands (`src/ops/surfacetools.ts`) only `MAX_FAIR_ITERATIONS`. `tests/fair.test.ts` holds the TypeScript to the vectors
and a Rust test holds the Rust to them; `scripts/kernel/fair-vectors.ts` writes them again.

## What the reviews found

A second review of the whole change, a pass of an automatic code review and two re-checks of the fixes found and fixed four
more issues:

- **`extend` and `untrim` on a body placed as a whole** (as the parts of a STEP assembly are): `extend` wrote curves into
  the given body, so the body grew with each call (15.7, 19.5, 23.2 kB in the case tried). `extend` and `untrim` now work
  on a copy of the body on the same surfaces (`Working` in `kernel/occt/shim/walls.cpp`, shared with the rounds) and give
  the untouched parts back. Tested in `tests/kernel-module/surfaces.check.ts` ("leave a body that was placed as a whole as
  it was").
- **`unstitch` of two solids that share a face,** with every face picked on its own: refused in words of its own (below).
- **`extrudeSheet` with a taper:** takes no notice of a taper, as today's adapter does (no path of the app gives a sheet a
  taper).
- **Length checks into OCCT:** `kernel/occt/src/fill.rs` checks that the rows of a grid of points have one length before
  calling `nk_spline_loop_face` or `nk_grid_face`, and `nk_with_poles` (`kernel/occt/shim/fill.cpp`) checks that each face
  gets as many poles as its B-spline surface has.

## Where a face came from

The module's answers have a `history` that today's adapter lacks: which face came from which, and how surely.

- **The seven operations that draw a sheet from curves** (`extrudeSheet`, `revolveSheet`, `sweepSheet`, `loftSheet`,
  `patchRegions`, `boundaryLoop`, `boundaryNetwork`) say `inferred` for what they generated: names go by where a face lies.
  They change no body, so the rest is `exact` and empty.
- **The 14 operations on given bodies** say `unknown`. Most take several steps in OCCT and tell a face's origin by where it
  lies. The names they give are today's and are compared; only the list is missing. Nothing reads it yet, and filling
  it in is an improvement for after step KM3 (the switch).

## What differs, and why

All of these are for requests that no command of the app was found to make:

- **A surface match without target edges** is refused with "the picked target edges do not make one chain". Today's adapter
  runs into a `TypeError` there and passes its text on.
- **A face number that counts no face** (−1, 1.5) is refused before anything else is looked at, as the module's own numbers
  cannot be negative or broken. Where something else is wrong with the request too, today's adapter may name that first: a
  body of one face has nothing to unstitch, a closed body is not matched.
- **With two mistakes in one call, the module can name the other one first.** It happens only where one of the two is
  a number that is not finite, so no command of the app was found that makes such a call. Known cases: `extrudeSheet`
  and `revolveSheet` with a curve that is too short; `patchEdges`, `extend` and `ruled` with a picked edge that is not
  there; `extend` and `trim` of a solid up to or by a plane whose normal is not finite. The client refuses non-finite
  numbers before the request is written, since JSON cannot carry them, whereas those other checks need the body or the
  curve's length.
- **`unstitch` of two solids that share a face, with every face picked on its own** is refused in words of its own: "two
  parts of the body share a face, and a face on two surfaces has no one name: separate the parts first". Today's adapter
  walks every occurrence of a face (including the shared face twice) against its list of distinct faces, hits `undefined`,
  and fails with a JavaScript `TypeError`.
- **`extrudeSheet` with a taper:** neither adapter tapers a sheet, and no path of the app gives a sheet a taper. Because
  `src/kernel/module.ts` strips the taper before writing the request, a refusal from the module itself leaves the taper out
  of its `inputSummary`.
- **A free-form curve that lacks points or weights** is refused as such ("piece b has fewer weights than points"), as in the
  family of sweeps. Today's adapter fails there with a message of the layer between JavaScript and C++.

## Kept as it is, on purpose

Step KM2 (moving the operations) matches today's behaviour first. All that today's adapter refuses as "not supported yet"
the module refuses in the same words; `TODOS.md`, "Surfaces and thicken", lists it. The larger ones: a match or a fill that
keeps the curvature (g2) beside a face, a blend between closed chains, a crown on a patch through three or four curves, and
fairing a periodic face.

One limit came to light in the review and is not in that list: **a loop of four or more edges that run smoothly on, along
walls square to its plane** (the rim of a round tube drawn as four arcs, patched smoothly), is refused with "the loop's edge
could not be cut into sides to fill between". No cut is needed there: OCCT is asked for one all the same, and today's
adapter takes "nothing was cut" for a failure. The module refuses it as well. Whether OCCT fills such loops well has not
been tried.

## Tests that cannot run on the module

`tests/kernel-gate/test-kinds.ts` has one entry of this family: the tests of `matchSide` in `tests/surface-match.test.ts`.
Their replacement, the Rust tests of `side.rs`, is built. The originals stay until step KM4 (replicad is removed).

## What was left out of the comparison

- **Calls on bodies handed over from today's adapter** are compared: the body crosses as bytes with its names.
- **Tests that start a kernel of their own,** and the six named in `tests/kernel-gate/left-out.ts`, are not reached, as in
  step KM1 (the API). They run on the module after step KM3 (the switch).
- Nothing was left out because of this family.

## Size and work

In MB, compressed as a release is, measured by `scripts/kernel/size.ts` as [for the gate](kernel-gate-km0.md#size). All six
families, all 75 methods, are now in the module:

| | The gate | With solids alone | With all six families |
|---|---|---|---|
| Lines of TypeScript counted as translated, of 17,798 | 4,180 | 6,010 | 17,277 |
| The module with every OCCT class today's adapter uses | 4.59 | 4.76 | **5.23** |
| of it NuoCAD's own | 0.35 | 0.52 | 1.00 |
| Projected by `size.ts` | 5.15 to 5.72 | 5.21 to 5.78 | 5.25 to 5.26 |

The module is complete, so 5.23 MB is measured, not projected. Without the unused OCCT classes, NuoCAD's module with all 75
methods is **5.20 MB** compressed with brotli, against **4.85 MB** for today's module. `scripts/kernel/size.ts` counts
17,277 of 17,798 lines of TypeScript as translated and projects 5.25 to 5.26 MB (+8.4% to +8.6% above today's) over the
remaining lines it does not reach from the 75 methods. The owner decided on 2026-12-29 that 5 or 6 MB are fine and wants to
hear of the size when it reaches 10 MB. The gate's column rests on an older count of the lines, which left some out.

About 7,300 lines of Rust and C++ for the 21 operations, about 1,570 of them geometry that needs no OCCT.

## What it is built on

The surface operations share helpers with three other families of step KM2 (moving the operations), all now merged: turning
and carrying a section from the sweeps family, helical-wall area measures from solids and reads, and `chamfer.cpp` and
`Working` (`walls.cpp`) from rounds and walls.

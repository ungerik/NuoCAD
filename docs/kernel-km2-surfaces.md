# Surfaces in the kernel module

The report of one of the six families of step KM2 (the operations move from TypeScript to the module) of the
[kernel plan](plans/2026-12-27-occt-kernel-module.md): the 21 operations that make, cut, join and reshape surface bodies.
The app still runs on today's adapter, `src/kernel/replicad.ts`, until step KM3 (the switch).

Three words: **the module** is NuoCAD's own kernel, C++ OpenCascade (OCCT) behind a thin C++ layer and a Rust kernel in
`kernel/`. **Today's adapter** is the TypeScript that does the same work on replicad's build of OCCT. **A sheet** is a
surface body: faces without a volume.

## The result

All 21 operations are in the module and agree with today's adapter on every test and recorded session that uses them: no
answer of theirs differs in 3,855 calls.

`bun scripts/kernel/compare.ts --second tests/kernel-gate/module.ts --every-test` ran the whole test suite, 9,739 tests, on
both adapters side by side, with the families of solids and sweeps in the module too:

| Method | Calls | Refused by both | Numbers the same bit for bit | Largest difference, as a share of the tolerance |
|---|---|---|---|---|
| `extrudeSheet` | 638 | 0 | 100% | none |
| `revolveSheet` | 73 | 1 | 98.2% | none |
| `sweepSheet` | 41 | 2 | 98.7% | none |
| `loftSheet` | 59 | 1 | 100% | none |
| `stitch` | 187 | 0 | 99.8% | 0.2 billionths |
| `unstitch` | 87 | 2 | 99.8% | 0.1 billionths |
| `reverseFaces` | 36 | 0 | 98.8% | 0.1 billionths |
| `patchRegions` | 319 | 0 | 100% | none |
| `patchEdges` | 183 | 2 | 98.8% | 0.3 billionths |
| `trim` | 194 | 6 | 99.9% | none |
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

- **The gate's frozen set** of 2,406 tests agrees: 0 differ, also with unrelated memory allocated before each call, and no
  operation changes a body it is given (`scripts/kernel/lane-occt.sh`).
- **27 tests differ, none of them in an operation of this family.** All 27 are booleans on a body with a modelled thread or a
  twisted sweep, where both adapters find the same rings of one round wall and number them otherwise (`bore#8` for
  `bore#9`). Rounding decides that order, and the sine of today's adapter and of the module differ in the last bit. The
  [report of the sweeps](kernel-km2-sweeps.md) shows the cause by experiment and asks the owner what to do about it.
- **One test went over its time bound** on a busy computer: `tests/paste-new-moved.test.ts` bounds how long a check of about 30
  steps may take. It passed when that file ran alone.
- **Five calls were left to today's adapter,** all refused as "not supported yet" by the module: one of `patchEdges`, one of
  `boundaryLoop`, one of `extend` and two of `blend`. The comparison does that with every refusal of this kind. Today's
  adapter refuses the five as well, in the same words.
- **145 bodies** that the module cannot make yet were handed to it.
- **Refusals** are the same sentences. `tests/kernel-module/surfaces.check.ts` asks both adapters for 53 more that no test
  of the app reaches: no curves, a length that is no number, a curve past the modelling range, a face the body lacks.
- **Order and names:** faces, edges and corners come in the same order with the same names, each compared with the place it
  names.
- **Bodies that go in come out as they were.** The same file compares the bytes of every body before and after each of the
  21 operations. OCCT notes curves, tolerances and marks in what it works on, so the operations that would do so get copies.
  `NUOCAD_KERNEL_INPUTS=1` with `tests/kernel-gate/module-through-bytes.ts` asks the same on the app's own tests. It found
  that `stitch` and `trim` left a mark ("this face was looked at") in a given surface that closes, which is mended and has a test.
  `matchSurface` had such a case that no test of the app reaches: where the rebuilt face holds one edge of a hole or a notch
  as it is and the others are drawn anew, joining them moved a corner of the given sheet. It joins copies now, and that has
  a test too.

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
The calls into OCCT are in `kernel/occt/shim/sheets.cpp` and `fill.cpp`, written anew. The build for tests counts their
objects: none is left when the bodies are released (`tests/kernel-module/apart.check.ts`). `chamfer.cpp` beside them, for the
bevel between two surfaces, is the file of the family of rounds and walls, word for word.

Geometry that needs no OCCT has Rust tests:

| Rust | From | Tests |
|---|---|---|
| `kernel/geom-solidcore/src/height.rs` | `src/kernel/heightFill.ts`, which follows solidcore | four of its own; the TypeScript had none by itself |
| `kernel/geom-solidcore/src/side.rs` | `src/kernel/matchSide.ts`, which follows solidcore | those of `matchSide` in `tests/surface-match.test.ts`, with the same inputs |
| `kernel/geom/src/fair.rs` | `src/kernel/fair.ts` | shared test vectors, `kernel/geom/vectors/fair.json`, and three of its own |
| `kernel/geom/src/profile.rs` | `arcSweep`, `sheetCurveLength` | one of its own |

`heightFill.ts` and `matchSide.ts` are used by today's adapter alone, so they go with it at step KM4 (replicad is removed).
`fair.ts` stays, because the commands use it too. `tests/fair.test.ts` holds the TypeScript to the vectors and a Rust test
holds the Rust to them; `scripts/kernel/fair-vectors.ts` writes them again.

## Where a face came from

The module's answers have a `history` that today's adapter lacks: which face came from which, and how surely.

- **The seven operations that draw a sheet from curves** (`extrudeSheet`, `revolveSheet`, `sweepSheet`, `loftSheet`,
  `patchRegions`, `boundaryLoop`, `boundaryNetwork`) say `inferred` for what they generated: names go by where a face lies.
  They change no body, so the rest is `exact` and empty.
- **The 14 operations on given bodies** say `unknown`. Most take several steps in OCCT and tell a face's origin by where it
  lies. The names they give are today's and are compared; only the list is missing. Nothing reads it yet, and filling
  it in is an improvement for after step KM3 (the switch).

## What differs, and why

**Two sentences,** both for requests that no command of the app was found to make:

- **A surface match without target edges** is refused with "the picked target edges do not make one chain". Today's adapter
  runs into a TypeError there and passes its text on.
- **A face number that counts no face** (−1, 1.5) is refused before anything else is looked at, as the module's own numbers
  cannot be negative or broken. Where something else is wrong with the request too, today's adapter may name that first: a
  body of one face has nothing to unstitch, a closed body is not matched.

**A free-form curve that lacks points or weights** is refused as such ("piece b has fewer weights than points"), as in the
family of sweeps. Today's adapter fails there with a message of the layer between JavaScript and C++.

## Kept as it is, on purpose

Step KM2 matches today's behaviour first. All that today's adapter refuses as "not supported yet" the module refuses in the
same words; `TODOS.md`, "Surfaces and thicken", lists it. The larger ones: a match or a fill that keeps the curvature (g2) beside a
face, a blend between closed chains, a crown on a patch through three or four curves, and fairing a periodic face.

One limit came to light in the review and is not in that list: **a loop of four or more edges that run smoothly on, along
walls square to its plane** (the rim of a round tube drawn as four arcs, patched smoothly), is refused with "the loop's edge
could not be cut into sides to fill between". No cut is needed there: OCCT is asked for one all the same, and today's
adapter takes "nothing was cut" for a failure. The module refuses it as well. Whether OCCT fills such loops well has not
been tried.

## Tests that cannot run on the module

`tests/kernel-gate/test-kinds.ts` has one entry of this family: the tests of `matchSide` in `tests/surface-match.test.ts`.
Their replacement, the Rust tests of `side.rs`, is built. The originals stay until step KM4 (replicad is removed).

## What was left out of the comparison

- **Calls on bodies only today's adapter can make** are compared: the body is handed over as bytes with its names.
- **Tests that start a kernel of their own,** and the six named in `tests/kernel-gate/left-out.ts`, are not reached, as in
  step KM1 (the API). They run on the module after step KM3 (the switch).
- Nothing was left out because of this family.

## Size and work

In MB, compressed as a release is, measured by `scripts/kernel/size.ts` as [for the gate](kernel-gate-km0.md#size). This
branch holds the families of solids, sweeps and surfaces, 63 of the 75 methods, so the numbers are of the three together:

| | The gate | With solids alone | With solids, sweeps and surfaces |
|---|---|---|---|
| Lines of TypeScript translated, of about 17,800 | 4,180 | 6,076 | 14,370 |
| The module with every OCCT class today's adapter uses | 4.59 | 4.75 | 5.09 |
| of it NuoCAD's own | 0.35 | 0.51 | 0.85 |
| **Projected for all families** | 5.15 to 5.72 | 5.23 to 5.84 | **5.22 to 5.29** |

Today's module has 4.85, and the bound of +10% is 5.33. The projection is 7.7% to 9.2% above today, so it is **within the
bound**, for the first time by the plan's own method. Four fifths of the lines are translated now, so the range is narrow. The lines
of sweeps and surfaces added 0.34 MB for 8,294 lines, about 41 bytes a line; the bound holds as long as each of the 3,428 lines
that are left takes no more than 70. The projections of the first two columns rest on an older count of the lines, which
left some out (the gate's lines too).

About 6,800 lines of Rust and C++ for the 21 operations, 1,500 of them geometry that needs no OCCT.

## What it is built on

The branch contains two other families of step KM2, which were not merged yet when it was made: sweeps, whose turning and
carrying of a section three of the sheets use, and solids and reads, whose measure of a helical wall's area `split` uses.

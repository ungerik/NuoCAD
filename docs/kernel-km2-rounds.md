# Rounds and walls in the kernel module

*Written before step KM4 (removing replicad, 2026-12-31). The adapter `src/kernel/replicad.ts` and the scripts and tests that
compared with it are gone; `git show 839f46ad3:<path>` shows a file as it was.*

The report of one of the six families of step KM2 (the operations move from TypeScript to the module) of the
[kernel plan](plans/2026-12-27-occt-kernel-module.md): `fillet`, `fullRound`, `chamfer`, `shell`, `draftFaces`,
`offsetFaces` and `thicken`. The fillet was built for the gate, step KM0 ([kernel-gate-km0.md](kernel-gate-km0.md)); the
other six are new. The app still runs on today's adapter, `src/kernel/replicad.ts`, until step KM3 (the switch).

Two words: **the module** is NuoCAD's own kernel, C++ OpenCascade (OCCT) behind a thin C++ layer and a Rust kernel in
`kernel/`. **Today's adapter** is the TypeScript that does the same work on replicad's build of OCCT.

## The result

All seven operations are in the module and agree with today's adapter on every test and recorded session that uses them. No
result differs. No request or answer changed; two answers that were already written down, of `fullRound` and `shell`, are
now given.

`bun scripts/kernel/compare.ts --second tests/kernel-gate/module.ts --every-test` ran the whole test suite on both
adapters side by side, with the family of solids and reads in the module too: all 9,736 tests passed, and no result differed.
A second run of the suite with `NUOCAD_KERNEL_INPUTS=1` and `tests/kernel-gate/module-through-bytes.ts` compared the
bytes of every body before and after each operation: all 9,736 tests passed, and no operation changed a body it was given.

| Method | Calls | Refused by both | Numbers the same bit for bit | Largest difference, as a share of the tolerance |
|---|---|---|---|---|
| `fillet` | 1,346 | 133 | 99.953% | 1.8 billionths |
| `fullRound` | 57 | 7 | 100% | none |
| `chamfer` | 525 | 15 | 99.996% | 4.4 billionths |
| `shell` | 348 | 42 | 99.930% | 0.6 billionths |
| `draftFaces` | 169 | 2 | 100% | none |
| `offsetFaces` | 121 | 0 | 99.738% | 0.1 billionths |
| `thicken` | 253 | 8 | 100% | none |

No call of these seven operations was left to today's adapter. 778 bodies that the module cannot make yet were handed to it.

- **Refusals** are the same sentences. `tests/kernel-module/beside.check.ts` asks both adapters for 27 more, most of which
  no test of the app reaches (a length that is no number, a face the body lacks, a shell with every face open).
- **Order and names:** faces, edges and corners come in the same order with the same names, each compared with the place it
  names.

## What moved where

| Operation | Rust | From `src/kernel/replicad.ts` |
|---|---|---|
| `fullRound` | `kernel/ops/src/full_round.rs` | `fullRoundSection`, `fullRoundShape` |
| `chamfer` | `kernel/ops/src/chamfer.rs`, `chamfer/corners.rs` | `chamferedShape` and the corners where three bevels meet |
| `shell` | `kernel/ops/src/shell.rs`, `shell/` | `solidWalls`, `shellWays`, `checkedShell`, `shelledShape` |
| `draftFaces` | `kernel/ops/src/draft.rs` | `draftedFaces` |
| `offsetFaces` | `kernel/ops/src/offset.rs`, `skins.rs`, `collapse.rs` | `offsetFaces`, `offsetShell`, `carriedTopology`, `collapseError`, `trimLoopsUV` |
| `thicken` | `kernel/ops/src/thicken.rs`, `skins.rs`, `collapse.rs` | `thicken`, `thickShell`, `thickTopology` |

The calls into OCCT are in `kernel/occt/shim/chamfer.cpp` and `walls.cpp`, written anew. The geometry in crates
of its own has Rust tests; what lies between the calls into OCCT is tested through the built module, as all of `kernel/ops` is:

| Rust | From | Tests |
|---|---|---|
| `kernel/geom/src/shell_samples.rs` | `src/kernel/shellSamples.ts` | five of its own; the TypeScript had none by itself |
| `kernel/geom/src/curvature.rs` | `curvatureRadii`, `tightestNear`, `insideLoops` | five of its own |
| `kernel/geom/src/chain.rs` | the order of a chain of edges | three of its own |
| `kernel/geom-solidcore/src/chamfer_sides.rs` | `src/kernel/chamferSides.ts`, which follows solidcore | those of `firstFaces` in `tests/chamfer.test.ts`, with the same inputs |

`shellSamples.ts` and `chamferSides.ts` are used by today's adapter alone, so they go with it at step KM4 (replicad is
removed) and need no shared test vectors.

## Where a face came from

Every answer says for each face what it came from, and how surely:

- **`exact`,** from OCCT's own record: fillets, full rounds, chamfers and drafts.
- **`inferred`,** from where the face lies: shells, offsets and thickening, and a chamfer whose corners were run to a point.
  OCCT's record of an offset has gaps, and a wall may be built in one of several ways, so names go by place here, as they
  do today.

## What differs, and why

No test of the app hits these; each is an edge case or follows from the plan's rule that bodies do not change:

- **A draft of a face the body does not have** is refused as missing, "the body has no face 7". Today's adapter runs into
  a TypeError there and then says that the draft is too steep, which is wrong.
- **A negative or broken face number** (−1, 1.5) is refused with "no such face" by the four operations that take face
  numbers, before the module is asked, since its own numbers cannot be negative. Today's adapter says it in other words.
- **A draft with a non-finite angle, pull or neutral plane** is refused with "the angle, the pulls and the neutral plane
  must be finite", where today's adapter says the draft is too steep.
- **Two wrong values at once:** a number that is not finite is reported first, because non-finite numbers are refused before
  the module is asked. A `chamfer` with distance 0 and angle `NaN` names the angle (today's names the distance);
  `offsetFaces` with distance `1e8` and tolerance `NaN` names the tolerance (today's names the distance).
- **A mesh body with an empty face list, and the operation name on a mesh draft:** `offsetFaces` refuses a mesh body as no
  solid before looking at its face list, and `draftFaces` on a mesh body names the operation `draftFaces` where today's says
  `draft`.
- **A body that holds the same face twice** (one solid twice in one compound; no app operation makes one): `offsetFaces` and
  `shell` number each face once, as the body's topology does, where today's adapter counts every occurrence and can take
  another face than the one named.
- **A body given to an operation stays as it is,** where today's adapter writes into it. Some OCCT steps alter their input:
  a draft changes flags of the solid; making a wire, a face in the plane of a wire or a ruled wall raises tolerances of a
  body's edges and corners by a rounding step, and a ruled wall adds curves to its edges. The module drafts a copy, and
  thickening works on one copy of its surface (`Working` in `kernel/occt/src/walls.rs`) and puts the originals back where
  only rounding differs. In consequence, a sheet that needs ruled walls (its edges do not lie in one plane with their
  offsets, such as the arcs of a cone's side) shares fewer parts with its solid than today (sheet and solid of a half cone:
  39 different parts together, today 35), and a join of two solids thickened from one such sheet to either side can list its
  faces in another order. The plan's rule that bodies do not change was put first. Direct checks sit in
  `tests/kernel-module/inputs.check.ts`, and the module lane's unchanged-inputs check (`NUOCAD_KERNEL_INPUTS=1` with
  `tests/kernel-gate/module-through-bytes.ts`) now covers every method of the module (`MODULE_METHODS`) and bodies carried
  over from today's adapter.

## Kept as it is, on purpose

Step KM2 matches today's behaviour first. These wait until after step KM3 (the switch):

- **The limits of shells** in `TODOS.md`, "Shell: what the 2026-12-23 port left", all of them: what is refused, what is slow
  and the few plates on which OCCT traps.
- **A fallback of the shell that is never taken, and the same gap in chamfer:** `facesApart` was written to look another way
  when OCCT fails to measure between two faces about one axis. The distance it asks for answers "infinitely far" instead of
  failing, so that way is not gone, and a wall that came out too thin round one axis with its face could pass the check. A
  chamfer has the same gap: "infinitely far" counts as clear where it looks whether a bevel runs into another face, and a
  corner's point into another part (`TODOS.md`). The module does the same.
- **Two faces about one axis with one centre** (a cylinder inside another) offset together: the second is named and
  attributed after the first (`side#2`), as today; its origin follows the name (`TODOS.md`).
- **A mitred chamfer fails as a whole when OCCT throws while a corner is run to a point.** A corner that merely cannot be
  built stays flat, with a notice. Nobody has seen OCCT throw there; the review of this branch found it in the code.
- **A shell refuses a twisted sweep as it does a thread,** with the thread's sentence.

Two things are better already without a change of behaviour: OCCT's offsets are handed a deadline, so a shell that takes
minutes can be stopped in the module once a caller sets a limit (checked in `tests/kernel-module/deadline.check.ts`; none
sets one today); and the debug record tells a shell's ways apart (side, thickness, how the offset is asked and any detour)
and says which check a chamfer failed ("unsound", "another number of solids", "a face is lost", "a bevel runs into another
face"; checked in `tests/kernel-module/inputs.check.ts`).

## Bodies with helical walls

The walls of a thread or a twisted sweep need care of their own: OCCT measures them badly, and a boolean can lose material
there. The family of solids and reads ([kernel-km2-solids.md](kernel-km2-solids.md)) brought that care to the module, so a
fillet, a full round, a chamfer and a draft take such a body as today's adapter does. A shell refuses it, in today's words.

A helical wall itself cannot be thickened in either kernel: both read a radius of curvature of next to nothing off it, since
they look between the knots of its spline, and refuse with the same sentence (`TODOS.md`).
`tests/kernel-module/beside.check.ts` asks both kernels for all of these.

Nothing of this family is refused with "not supported yet". The gate's report lists a fillet's names that do more than put a
text before and after a name; step KM1 (the API) made the names a rule of exactly these two texts for both adapters, so
there is nothing left to refuse there.

## Tests that cannot run on the module

`tests/kernel-gate/test-kinds.ts` lists them. The originals stay until step KM4 (replicad is removed).

| Test | Its replacement |
|---|---|
| `tests/fillet-features.test.ts`: how often a fillet searches among holes and balls | bounds on the calls in the module's own record, `tests/kernel-module/rounds.check.ts` |
| the same file: a distance OCCT could not find | a Rust test of `told` in `kernel/geom/src/points.rs` |
| the same file: what OCCT objects are freed | none: the module's handles are Rust values, freed where they end |
| `tests/chamfer.test.ts`: `firstFaces` | the Rust tests of `chamfer_sides.rs` |

## The sign of a zero

A STEP file written after a fillet can show `0.` where today's shows `-0.`, in a few directions. The fillet does not make this
difference. OCCT's own binary format loses the sign of a zero in some directions when a body is read back, in today's build
as in the module's, and the comparison hands bodies over in that format. A fillet of the plate from
`tests/paste-new-moved.test.ts` showed it: from the body that was read back, both adapters give the same bytes. Once the app
runs on the module alone (step KM3, the switch) no body is handed over this way.

## What was left out of the comparison

- **Calls on bodies only today's adapter can make** are compared: the body is handed over as bytes with its names.
- **Tests that start a kernel of their own,** and the six named in `tests/kernel-gate/left-out.ts`, are not reached, as in
  step KM1 (the API). They run on the module after step KM3 (the switch).
- Nothing was left out because of this family.

## Size and work

In MB, compressed as a release is:

| | Raw | gzip | brotli |
|---|---|---|---|
| Today's module | 22.94 | 7.21 | 4.85 |
| NuoCAD's module before this family (step KM1, the API) | 17.60 | 5.90 | 4.08 |
| with this family alone | 19.98 | 6.56 | 4.50 |
| with this family and solids and reads | 20.23 | 6.61 | 4.58 |

This family adds 0.42 MB with brotli. Part of it is OCCT's own code for offsets, chamfers and drafts, which nothing linked
before and which the gate's projection counts apart. So this is no measure of a line of translated code, and the
projection for all families (5.15 to 5.72 MB, `docs/kernel-gate-km0.md`, "Size") was not made again.

About 3,700 lines of Rust and C++ for the six operations, plus about 800 more of geometry in crates of its own.

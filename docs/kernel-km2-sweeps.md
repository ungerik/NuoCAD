# The sweeps in NuoCAD's own kernel module

The report on one of the six families of step KM2 (moving the kernel's operations) of the
[kernel plan](plans/2026-12-27-occt-kernel-module.md). The plan replaces replicad, through which NuoCAD uses the C++ kernel
OpenCascade (OCCT) today, with a WebAssembly module built in this repository. This family is the operations that carry a
drawn shape along or round something:

| Method of `GeometryKernel` | What it makes |
|---|---|
| `sweep` | a profile carried along a path drawn in a plane |
| `sweepPath` | the same along a path in space, also twisted on the way or with mitred corners |
| `screwSweep` | a coil: a profile turned about an axis while it moves along it |
| `revolve`, `revolveProfiles` | a profile turned about an axis, by an angle or up to a point or plane |
| `loftProfiles` | a body between two or more profiles |
| `wrap` | a profile laid round a cylinder |

The app still runs on today's adapter, `src/kernel/replicad.ts`. Three words used throughout: **today's adapter** is that
file; **the module** is the new kernel; **a call agrees** when both give the same faces, edges and corners in the same order
with the same names, measures within the tolerances of `tests/kernel-gate/compare.ts`, or the same refusal word for word.

## The result

| What was asked | Result |
|---|---|
| Every operation of the family is in the module, with its names, refusals, checks and part of the debug record | Done: all seven are in `MODULE_METHODS` (`src/kernel/module.ts`) |
| It agrees with today's adapter on every test and recorded session that uses it | Yes: all 4,829 calls of the seven operations agree. After them, 39 of 9,123 booleans number the rings of a thread otherwise, in 27 of 9,845 tests (the first difference below) |
| The gate's frozen set still agrees | Yes: 2,406 tests, no difference |
| The geometry they need is tested in Rust, and held to the TypeScript that stays | Done: tests in `kernel/geom` and `kernel/geom-solidcore`, and 140 shared vectors |
| Every `sweeps` entry of `tests/kernel-gate/test-kinds.ts` has its replacement or its reason to go | Done: there is one ("The tests of today's adapter's inside", below) |

## What was compared

`bun scripts/kernel/compare.ts --second tests/kernel-gate/module.ts --every-test` runs the whole test suite on both kernels and
compares every call. A body that the module can't make yet is handed to it as bytes. What it found for this family on
2026-12-29, with solids, rounds and walls, exchange and sections (`main` at 0.18.1) merged in:

| Method | Calls | Of these refused, alike | Bodies | Numbers with the same bits |
|---|---|---|---|---|
| `sweep` | 709 | 2 | 707 | all |
| `sweepPath` | 796 | 39 | 757 | 99.7% |
| `screwSweep` | 342 | 19 | 323 | 99.4% |
| `revolve` | 2,431 | 1 | 2,430 | all |
| `revolveProfiles` | 273 | 14 | 259 | all |
| `loftProfiles` | 199 | 0 | 199 | all |
| `wrap` | 79 | 0 | 79 | 99.95% |

No number is off by more than a five-millionth of its tolerance. One more call of `revolveProfiles` was not compared there, since its refusal
("not supported yet: turning to a plane that does not hold the axis") reads as if the module lacked something. Asked by hand,
both kernels give the same sentence. Six more tests differ in the text of a STEP file, which comes from the family of exchange
and sections and is explained in [its report](kernel-km2-exchange-sections.md). The frozen set ran in the kernel's lane (`scripts/kernel/lane-occt.sh`), on a module built from
a clean checkout.

## Differences and their reasons

### The numbers of the rings that a thread leaves of one wall depend on the last bit of a sine

A modelled thread cuts a round wall into several rings. A boolean tells faces of one name apart by a number (`bore#4`,
`side:c1#7`), counted in the order of the faces' centres: by x, then by y, then by z, compared exactly. The centres of such
rings lie one above the other on the thread's axis. Along z they are far apart, but x comes first, and there they are equal
but for some 0.000000001 mm of rounding. So rounding decides the order, and with it the names.

The module computes sine and cosine with Emscripten's C library, today's adapter with the JavaScript engine. Both are right
to the last bit or the one beside it. Of 8,002 angles, 147 sines and 146 cosines came out one bit apart on Node 24. That is
enough to swap rings: in 27 tests, 39 booleans number them otherwise. 16 are in `tests/thread.test.ts`, 8 replay the
recorded session `demos/springs-and-threads.nuocad`, and one each is in `tests/ui-helix.test.ts`, `tests/sweep-twist.test.ts` and
`tests/cross-component-frames.test.ts`.

**The cause was shown by experiment.** The four functions of `Math` in Node were replaced by the module's own (Emscripten's,
compiled to a small WebAssembly file and loaded before the tests), so that both kernels have the same sine and nothing else
is changed. Then all 2,004 tests in the 11 files with those 27 agree, and all 69 coils that `tests/thread.test.ts` and
`tests/ui-helix.test.ts` make are the same bit for bit.

**It is a weakness of today's adapter, not of the module.** Today's names already depend on the computer. Node's sine on an
ARM Mac equals the textbook implementation (fdlibm) compiled with the processor's fused multiply-add for all 8,002 angles.
Without that instruction, as on x86-64, 38 sines and 49 cosines differ. Browsers bring further implementations. A design
that refers to `bore#4` can therefore find another ring there on another computer, today. The module gives the same bits
everywhere, as its sine is part of it. Imitating one engine was not done: it would match one computer and leave the names as
fragile as they are.

What remains is a question for the owner, below.

### A full turn's angles depend on the sign of zero

`docs/kernel-api.md` said that a request loses the sign of zero and that no operation tells `-0` from `0`. A revolve does. In
a thread's ring (`ringBody` in `src/ops/threadcut.ts`) the frame comes from cross products and holds `-0`. The middle of a
wall that goes all the way round lies at exactly 180° there, and the sign of a zero decides between +180° and −180°, so the
wall reads as reaching from 0° to 360° or from −360° to 0°. **Fixed in the client,** `src/kernel/client/crossing.ts`: a
request now keeps the sign. All 256 combinations of signs in such a frame agree with today's adapter, and a test holds one
of each kind (`tests/kernel-module/sweeps.check.ts`).

### Two angles that today's adapter leaves to chance

OCCT's class for sweeps (`BRepFill_PipeShell`) sets the two angles by which it recognises a corner only when a caller chooses
how corners are made. Today's `sweep` never does, so it works with whatever the memory held. The module always chooses, with
OCCT's own default. No call of the tests differs by it.

### Refusals that only the module gives

None of them can come from a drawing or a recorded session; they are for a caller that hands over broken numbers.

- **`loftProfiles`** refuses a number that is not finite ("the sections must be finite"), where today's adapter goes on and
  fails somewhere in OCCT. `sweep`, `revolve` and `revolveProfiles` look at the directions of the frame too, where today's
  adapter looks at its origin only.
- **A free-form curve with fewer weights than points** is refused as such ("piece b has fewer weights than points"). Today's
  adapter fails too, with a message of OCCT or of the layer between it and JavaScript. An empty list of weights for a piece of a path
  counts as none, where OCCT refuses it today.
- **A free-form curve with a part that has no points** is refused as such ("piece b has a part without points").
- **A path piece without points** "has no direction", where today's adapter ends in a `TypeError`.
- **Two faults at once** come in today's order, but for two. A twist that is not a number is refused right after the check
  that there is a path and a section, before any other. A curve that lacks points or weights is refused before anything is
  built, where today's adapter finds it only while it builds and so names some other faults first.

## What was left out, and why

- **The `solid` part of `pipeSweep`** in today's adapter is never reached and has no copy.
- **Sheets** (open surfaces swept, turned or lofted) belong to the surfaces family. The shared part they need is here and was
  handed over early: wires, paths, pipes, turns and lofts in `kernel/ops/src/wires.rs` and `kernel/ops/src/sweeps/`. What
  only sheets use was compiled here and marked so; the [surfaces family](kernel-km2-surfaces.md) now uses it, and the marks
  are gone.
- **A deadline inside a sweep or a loft.** OCCT's `BRepOffsetAPI_MakePipeShell` and `BRepOffsetAPI_ThruSections` take a sign to
  stop and ignore it, and its turn (`BRepPrimAPI_MakeRevol`) takes none. A deadline is therefore checked between the steps of
  these operations and not during one. Sewing, by which coils, twisted sweeps and wraps end, does take it.
- **Rust that no operation of the module calls yet.** Some shared geometry is asked by NuoCAD's commands and dialogs before
  the kernel is, not by the kernel: whether a path bends too tightly, runs into itself or comes back, whether a twist makes
  too many walls, where a taper would have closed (`folding_bend`, `runs_into_itself`, `comes_back`, `twist_walls_error`,
  `has_corner`, `built_past_closing`, and `inside_polygon` for the second of them). The plan moves it with the family, and
  only the shared vectors run it until something asks for it.

## Twisted bodies whose boolean was said to hang

`TODOS.md` ("3D sketches") records that joining, cutting or intersecting the same bar twisted in opposite hands hung for
minutes in 5 of 33 cases, for which today's adapter refuses such a pair above 270° together. The plan asked whether a
deadline serves instead (KM0's seventh measurement, the deadlines).

The trial: a module without that refusal, the same bar of 10 × 10 × 40 mm in eleven pairs of opposite twists, each joined, cut
and intersected, with a deadline of 5 s.

| Outcome | Of 33 |
|---|---|
| Refused, since the result had lost part of a body or was no valid solid (after 1.4 to 5.1 s) | 23 |
| Stopped at the deadline, at most 60 ms late | 8 |
| Built | 2 |
| Hung | 0 |

After every one of them the session went on. The eight that were stopped were then run again with a deadline of 150 s,
two at a time on a busy computer. **All eight ended by themselves,** after 22 to 61 s: four were built, four refused because
the result had lost part of a body. In seven of the eight, the 5 s had run out in NuoCAD's own check for lost parts
(`compare` in the debug record), after OCCT's boolean was done. So with enough time 6 of the 33 are built, and what looked
like a hang was a slow boolean with a slow check behind it.

**The refusal stays as it is,** as today's behaviour comes first. It gives its reason at once, where the same answer or a
body would take up to a minute. A deadline is a net below it: it stops pairs that the refusal does not foresee. Whether
those pairs should be tried under a deadline instead of refused is a question for after the switch (question 2).

## Decisions taken on the way

- **What the module knows of its faces' origin.** An answer says of each part of its history whether the kernel recorded it
  (`exact`) or it was told from the geometry (`inferred`). Walls of `sweep`, `sweepPath` and `screwSweep` are `exact`; those of
  `revolve`, `revolveProfiles`, `loftProfiles` and `wrap` are `inferred`, as they are found by a point on each face. No body
  goes in, so nothing is changed or deleted, which is `exact`.
- **Licences.** Two units follow upstream's `cad-geom`, which is under Apache-2.0 alone: paths in space
  (`src/kernel/spacePath.ts`) and the bend that folds a section (`foldingBend`). They are in `kernel/geom-solidcore`, the crate
  under that licence, which `kernel/geom` must never need. So `kernel/geom/src/path.rs` takes what it has to know of a path
  as functions handed to it, and `space_path.rs` hands them over.
- **NuoCAD's TypeScript was translated, not upstream's Rust taken,** as decided. No strong reason for the other way turned up.
- **One test was corrected.** A profile in `tests/revolve.test.ts` lacked its `area`, which the type requires. Today's adapter
  never reads it, the module's types do.
- **What the reviews found.** Two reviews of the branch found faults that no test of the set shows. The one that changed a
  body: a twisted sweep whose path crosses the profile's plane twice started at the wrong crossing (3,106 mm³ instead of
  1,632), as "the middle of the outline" had been taken for its centre of area and not for the mean of its points. A test
  holds it now. The others were about numbers that are none (NaN) and the sign of zero in a sort. A third found that a path
  with fewer weights than points made OCCT read past the end of the list, and that two faults at once were refused in
  another order than today. Both are mended and tested (`tests/kernel-module/sweeps.check.ts`).
- **A fault that both have is left:** a wrap that reaches more than 180° from the line where its sketch touches the wall can
  name a side wall after the wrong curve (`TODOS.md`, on the kernel plan).
- **Operations leave the bodies they are given alone.** The operations of this family take none. The gate's check of it went
  over the first 13 methods only and goes over all of the module's now (`tests/kernel-gate/module-through-bytes.ts` with
  `NUOCAD_KERNEL_INPUTS=1`). On this family's test files, `tests/thread.test.ts` among them, no operation changed a body.

## The tests of today's adapter's inside

`tests/kernel-gate/test-kinds.ts` names one for this family: a test in `tests/helix.test.ts` that no distance is searched
between two coils whose boxes lie apart. `tests/kernel-module/sweeps.check.ts` now asks the module the same, by its record of
its last calls. The original stays until step KM4 (removing replicad).

The plain geometry (`twist.ts`, `mitre.ts`, `helix.ts`, `spacePath.ts`, `taperclose.ts`) stays in TypeScript for the commands and dialogs that
use it. Shared vectors, 140 inputs with their outputs (`tests/kernel-sweep-vectors.test.ts`), hold the Rust copy to it.

## What it took

| | |
|---|---|
| Agent work | about 5 hours on 2026-12-29, from the start to the last comparison, waits for the shared computer among them. The operations themselves ran after half an hour |
| Code | about 5,200 lines of Rust, tests among them, and 230 of C++ |

Most of the time went into comparing, reviews and the rings' numbers.

## Questions for the owner

1. **Should the pieces of one wall be numbered in a way that rounding cannot change?** When a thread cuts a bore into several
   rings, they are named `bore`, `bore#2`, `bore#3` and so on, in the order of their centres' x, then y, then z. All of them
   lie on the bore's axis, so for an upright bore x and y are equal but for rounding, and rounding decides. A saved
   design that refers to such a ring, for example as the face a sketch lies on, can find a neighbouring ring after the switch
   to the new kernel (NuoCAD's own module in place of replicad), and can already do so today on a computer with another processor or browser.
   - **(a) After the switch to the new kernel, count an x or y that is equal to within a tolerance as equal,** so that the
     rings of an upright bore are numbered from bottom to top. The names then no longer depend on the computer. Designs
     saved before may once find another ring. *Recommended,* as a change of its own, checked by replaying the
     recorded sessions (`tests/sessions/`) and looking at every name that moves.
   - **(b) Leave it.** Nothing to do, but a reference to such a ring stays a matter of luck.
2. **Should a bar and the same bar twisted the other way, by more than 270° together, be tried instead of refused?** The
   270° are the two twists added: 180° one way and 100° the other are 280°. Today NuoCAD refuses at once to join, cut or intersect such a pair (a knurl, for example), since it was thought to hang the
   kernel for minutes.
   - **(a) Keep refusing.** The user reads at once what to change. *Recommended:* of 33 cases tried (eleven pairs, each
     joined, cut and intersected) only 6 were built, and the others are refused anyway, most of them after seconds.
   - **(b) Try them under a time limit, once the new kernel runs in the app.** With a limit of 5 s, 2 of
     the 33 would work; with one of a minute 6 would, 4 of them after 23 to 51 s on a busy computer. Most users would wait
     for a refusal.

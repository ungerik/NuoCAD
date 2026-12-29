# Step KM2, family a: solids and reads

A report on the first of the six families of step KM2 (moving the operations) of
[the kernel plan](plans/2026-12-27-occt-kernel-module.md): the 33 operations that make plain solids and read a body are now
in NuoCAD's own kernel module (`kernel/`: OpenCascade, short OCCT, behind a C++ shim and a Rust kernel). The app still runs on
today's adapter, `src/kernel/replicad.ts`; it changes over at step KM3 (the switch). No module is published.

Eleven of the 33 came with step KM0 (the kernel gate). This work moved the other 22: `lumps`, `faceSetTool`, `faceSlab`,
`triangles`, `edgeCurve`, `edgePieces`, `edgesAt`, `edgeEnds`, `edgeTopology`, `faceGeometry`, `faceDescriptors`, `facesAt`,
`facesAmong`, `faceInside`, `faceNormal`, `faceNearest`, `smoothFaces`, `holds`, `where`, `distance`, `signedDistances` and
`openEdges`.

## The result

| What was asked | Result |
|---|---|
| Every operation of the family is in the module, with its names, refusals, checks and part of the debug record | Done: all 33 are in `MODULE_METHODS` (`src/kernel/module.ts`) |
| It agrees with today's adapter on every test and recorded session that uses it | It does: 9,736 tests, 109,963 calls of the 33 operations, no difference. Six of the tests ran into a time limit on a busy computer and passed when they ran again alone. More than 99.5% of the numbers of each operation are the same to the last bit; the rest are apart by at most 7 hundred-millionths of what the comparison allows |
| The gate's frozen set still agrees | It does: 2,406 tests, no difference, and none either with unrelated memory allocated before each call |
| What the built operations refused as "not supported yet" | Nothing of this family is left ("What was refused before", below) |
| Every `solids` entry of `tests/kernel-gate/test-kinds.ts` has its replacement or its reason to go | Done ("The tests that cannot run on another kernel", below) |
| The size, measured again | Projected for the whole module: 5.21 to 5.78 MB compressed; by what the lines of this family really added, about 5.2. The owner wants to hear of it at 10 ("Size", below) |

## What was compared

- **Every test, call by call.** `bun scripts/kernel/compare.ts --second tests/kernel-gate/module.ts --every-test` runs the whole
  suite on both kernels. A body that the module cannot make yet is handed to it as bytes.
- **Every reading, on the bodies of all 209 recorded sessions** (`tests/kernel-module/reads.check.ts`). The commands ask
  some readings of few bodies, and no command calls `edgePieces`, so the tests alone would have compared five of the 22
  hardly at all. This check asks every reading of up to eight bodies of a recording, on up to 30 edges and 30 faces of
  each. It found the differences at a cone's tip, in `signedDistances` and in `faceSlab` that are listed below. Because the
  two kernels are known to differ there, it leaves out the edges without a curve at a cone's tip and a ball's pole, and
  `faceGeometry` of the faces that touch one (a test of its own holds the module there), as well as points as far from two
  faces and mesh bodies. `faceSlab` is compared on 40 plates that each adapter made itself (240 slabs), while `lumps` and
  `faceSetTool` are compared only where tests and recorded sessions call them. The lane runs it on one recording in eight;
  `NUOCAD_KERNEL_READS=<i>/<n>` takes other shares.
- **Whether an operation changes the bodies it is given.** The check (`NUOCAD_KERNEL_INPUTS=1` with
  `tests/kernel-gate/module-through-bytes.ts`) covered the gate's 13 methods; it covers all methods of the module now,
  and a body's first use as well. Run on 22 test files of this family's operations and of booleans on coils, sweeps and
  lofts, every test of which runs, it found one join (see below) and passes now.
- **The module alone** (`bunx vitest run --config scripts/kernel/vitest.config.ts`): every request once in the form of its type,
  in Node, Bun and a browser's worker, with the same answers to the last bit.
- **What is freed.** The build for tests counts the objects of the C++ side. After every operation has run, and a few have
  failed, the bodies are released, and none is left.

## Differences, each with its reason

None changes a part. In each of them the module does what today's adapter means to do.

| Where | Today's adapter | The module | Why |
|---|---|---|---|
| `edgePieces` and `edgesAt` at the pole of a ball | end the whole kernel (a WebAssembly trap) | leave out the edge that has no curve | OCCT is asked for a curve that is not there. No command was found that gets there: the pole's edge has no name that a command takes |
| `edgeCurve`, `edgePieces`, `edgesAt` and `faceGeometry` at the tip of a cone | answer, for some cones, an arc whose centre is `NaN` | leave that arc out | It is no arc, and in the module an answer that holds a number that is not finite is a failure, which would have refused the whole cone. For other cones rounding leaves the centre finite: then both answer an arc of no size |
| `signedDistances` of a point as far from two faces | names one of them, and another once the body was meshed | names the same one before and after | OCCT's order among equals follows the boxes round the faces, which a mesh stored in the body changes. The module stores no mesh in a body. The distance is the same |
| The wall of a round hole in a `faceSlab` | starts its angle at 0 or a turn before it | on a body handed over as bytes, sometimes the other | The same wall. On 240 slabs of bodies that each kernel made itself there is no difference |
| A join, cut or intersection whose merged walls go all the way round, as those of a round wire wound on a shaft | changes the body it was given | merges on surfaces of its own and leaves the body as it was | OCCT makes the spline surface under the merged faces periodic in place; the module gives those faces copies of their surfaces first. The results agree |
| Calls that no command makes: a face number that the body does not have | `smoothFaces`, `faceSetTool` and `facesAmong` (on a compound holding a solid twice) end in a JavaScript error's text | says "the body has no face N" (`facesAmong` names `4294967295` for a negative or broken number, and with wrong numbers for both bodies `distance` may name the other one first) | The module counts faces in whole numbers from 0 |

**Ten faults of the module** were found while building and reviewing this branch, and all are fixed:

- **Comparing against today's adapter found two.** The module accepted a wrong cut of two bars twisted in opposite hands,
  which today's adapter refuses: a mesh had each face once, so two solids that share a face had open meshes, and the check
  for lost material said nothing. And it moved a face by a matrix, which rounds, where today's adapter moves it by a vector.
- **An earlier review found a third:** `faceNearest` and `faceNormal` failed at the tip of a cone, where today's adapter
  answers a normal of zero. No recorded session asks for a normal there.
- **The sweeps' branch found a fourth:** a request lost the sign of zero, which today's adapter keeps and which can decide
  where the angles of a whole round wall start. It does not explain the `faceSlab` row above, where the walls still differ on
  bodies handed over as bytes.
- **A review of the whole branch before the pull request found six more,** each fixed with a test of its own: a fillet over
  helical walls lacked their tolerance and asked such a wall how far it reaches; `faceSetTool` could add faces in another
  order from run to run; `facesAmong` read another face of a compound that holds a solid twice; `openEdges` counted an edge
  that bounds no face; a face counted by `-0` was refused; and a call stopped at its deadline between two calls of OCCT did
  not say which operation it was.

## What was refused before

[The gate's report](kernel-gate-km0.md#what-the-slice-does-not-do) lists four inputs that the module refused as "not supported
yet":

- **A body with the walls of a helical or twisted sweep** is taken now: its volume and area, the booleans' tolerance for such
  walls, the refusal of two bars that turn against each other, and the check for material that a boolean lost or added
  (`kernel/ops/src/screws.rs`, `lost.rs`; `kernel/geom/src/doubts.rs` is the whole of `src/kernel/booleanCheck.ts`, and
  `windings.rs` beside it says how walls turn). The two in `kernel/geom` have tests in Rust.
- **A taper on two sides whose ends lie on one side of the start** is no gap. Today's adapter refuses it in the same words, and
  so does the module, now as an ordinary refusal that the comparison looks at. The same holds for a taper of a profile with
  a spline or an ellipse.
- **A rule for a fillet's names** belongs to the family of rounds and walls, and **a STEP body of triangles without surfaces** to
  the one for exchange.

## The tests that cannot run on another kernel

`tests/kernel-gate/test-kinds.ts` lists the test files that reach into today's adapter. The originals stay until step KM4
(removing replicad). For this family:

| Test file | What it does today | From now on |
|---|---|---|
| `sweep-loft`, `surface-fair` | a volume beside OCCT's own integration to 1e-12 | `tests/kernel-module/apart.check.ts` has the same parts, on the build for tests |
| `replicad` | how the kernel refuses every call after a trap | `tests/kernel-module/failures.check.ts` had it already |
| `tessellation` | an open face, two boxes joined at an edge, a speck and a boss far out, made by hand | `tests/kernel-module/beside.check.ts` asks for them through the interface. **The open face is still one that is handed over:** `patchRegions`, which makes a sheet, comes with the surfaces |
| `stl-export` | the same open face | a new test beside it, whose sheet a command makes |
| `primitives` | a handle of OCCT is freed | `apart.check.ts` counts them, for every operation |
| `sweep-twist` | where a boolean's result is in doubt | the same inputs in Rust, in `kernel/geom/src/doubts.rs` |

**The build for tests** is a second link of the same objects with two functions more, `kernel/build/module-tests`
([docs/kernel-api.md](kernel-api.md#the-build-for-tests)). It is never published, and the module that would ship has neither.

## Size

In MB, compressed as a release is, measured by `scripts/kernel/size.ts` as
[for the gate](kernel-gate-km0.md#size):

| | The gate | Before this family | With it |
|---|---|---|---|
| Lines of TypeScript translated, of about 17,800 | 4,180 | 4,465 | 6,010 |
| The module with every OCCT class today's adapter uses | 4.59 | 4.69 | 4.76 |
| of it NuoCAD's own | 0.35 | 0.45 | 0.52 |
| **Projected for all families** | 5.15 to 5.72 | about 5.21 to 6.02 | **5.21 to 5.78** |

Today's module has 4.85. **The size is no open question any more:** the gate's bound was 10% above today's, 5.33, which
lies inside the projection, and on 2026-12-29 the owner replaced it: 5 or 6 MB make no difference, and he wants to be
told when a projection comes to 10 MB. The projection spreads the whole of NuoCAD's part over the lines translated so
far, though the types of all requests are in it since step KM1 (the API) and hardly grow any more. What this family
really added is 236,000 bytes, about 61,000 of them compressed, for 1,545 lines: 40 bytes a line. (Compressed, it is
taken to shrink as well as all of NuoCAD's part does.) At that rate the whole module comes to about 5.2 MB. The families
still to come may be denser: lofts, sweeps and shells were not in this measurement.

`size.ts` now takes the list of methods from `MODULE_METHODS`, so that the branch of each family measures its own state. Its count
of translated lines is corrected too: it missed the adapter's private methods, such as most of the extrusion, and counted
functions of other files that only share a name. The gate's column has the numbers of its report, which were counted the old
way: about 280 lines too few, so its projection was a little too high.

## What it took

| | |
|---|---|
| Agent work | About five hours on 2026-12-29, the waiting for a computer shared with five other branches included |
| Code | about 2,900 lines of Rust and 490 of C++ for the 1,545 lines of TypeScript, tests of the Rust among them |

Most readings moved quickly. What took time was the boolean on twisted bodies, where the check for lost material depends on
how a shape is meshed, and telling a difference of the module from one of the handover or of today's adapter.

## Left for later

- **The arc of no size at some cones' tips** and **the corners of `triangles`,** which both kernels round to single precision though
  they answer doubles. Both are as today, and improvements wait until after step KM3 (the switch).
- **`extended_face`** (`kernel/ops/src/extended.rs`, a face continued past its edges) exists on the branch of the surfaces too.
  Whichever of the two is merged second drops one copy. The same holds for the shim's files for sheets and for splines.
- **Unused helpers kept for the next families:** functions of the shim for sheets, and `lift_curve` and `run_apart` in Rust,
  have no caller on this branch yet because the families that follow use them.
- **A corner's own notes of its place on a surface** (`BRep_TVertex`) keep the old surface where a merge made a face's surface
  periodic; nothing in the module reads them.
- **The open face** of `beside.check.ts` becomes a sheet of `patchRegions` once that is in the module.
- **A cone's seam has the same name as its tip** in today's adapter (`seam:side:<curve>`), and a reference finds the tip first, so
  a construction axis on the seam says "a later step changed it". The names stay as they are until after step KM3 (the switch).

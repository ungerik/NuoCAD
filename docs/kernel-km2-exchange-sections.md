# STEP files, meshes and sections in the kernel module

*Written before step KM4 (removing replicad, 2026-12-31). The adapter `src/kernel/replicad.ts` and the scripts and tests that
compared with it are gone; `git show 839f46ad3:<path>` shows a file as it was.*

The report of two of the six families of step KM2 (moving the operations) of the
[kernel plan](plans/2026-12-27-occt-kernel-module.md): **e. Exchange** (`readStep`, `writeStep`, `writeStepAssembly`,
`meshToSolid`) and **f. Sections and outlines** (`section`, `sectionRegions`, `silhouette`). They are now in NuoCAD's own
kernel module: OpenCascade (OCCT) behind a thin C++ layer (the shim) and a kernel in Rust. The app still runs on today's
adapter, `src/kernel/replicad.ts`, until step KM3 (the switch).

## The result

On the whole test suite and every recorded session, with the solids and the rounds of `main` at 0.17.2 merged in, the seven
methods agree with today's adapter on every number, to the last bit, and on every name and every refusal. What differs is
text in STEP files, for two explained reasons below: in five tests by the sign of a zero, and in some runs in a sixth test by
the order of an assembly's colours. The comparison was
`bun scripts/kernel/compare.ts --second tests/kernel-gate/module.ts --every-test`: 9,740 tests passed, and the 6 that failed
are these.

| Method | Calls compared | Refused by both | Differ |
|---|---|---|---|
| `readStep` | 643 | 3 | 0 |
| `writeStep` | 294 | 0 | 5, all by the sign of a zero |
| `writeStepAssembly` | 43 | 0 | 2, one by the sign of a zero and one by the order of the colours |
| `meshToSolid` | 79 | 2 | 0 |
| `section` | 86 | 0 | 0 |
| `sectionRegions` | 32 | 0 | 0 |
| `silhouette` | 15 | 0 | 0 |

How it is compared is in [kernel-gate-km0-measuring.md](kernel-gate-km0-measuring.md): every call of a test or a recorded
session runs on both kernels, and success or failure, the sentence of a failure, names, order and numbers have to agree.
STEP text is compared line by line, without its header (which holds the time) and without the running number OCCT gives a
placed part (`NEXT_ASSEMBLY_USAGE_OCCURRENCE`). Neither what is compared nor a tolerance was changed. (Since step KM3, the
switch, the blocks of colours in an assembly's file may come in any order: "The order of colours: what the owner decided",
below.)

## Two explained differences

### The sign of a zero, lost when the comparison hands a body over

In a few lines of files with a filleted part, the comparison finds `DIRECTION('',(1.,0.,0.))` from the module where today's
adapter writes `(1.,0.,-0.)`. The two say the same direction, and neither kernel is at fault.

Until every operation is in the module, the comparison gives it bodies that only today's adapter can make, as bytes in
OCCT's binary format (`BinTools`; `tests/kernel-gate/carried.ts`). Reading that format loses the sign of some zeros, in
today's build of OCCT as well. A later fillet carries the other zero into the directions it computes. Bodies are compared by
numbers, which take 0 and -0 for the same; the text of a file shows them apart.

Measured in the second test named below: of its 13 fillets, 12 differ in the text. Given the same bytes of the input body,
today's fillet and the module's write the same text in all 13. Parts that each kernel built by itself (a plate, a bore, a
rounded edge) give the same text. The cause was found in the work on rounds and walls. The difference goes when no body has
to be handed over, at step KM3 (the switch).

Five tests meet it: "folds the steps before an outside cut into the snapshot and rebinds the later ones" and "brings a hole
made from outside into the copy as its own step" in `tests/paste-new-moved.test.ts`, and the recorded sessions
`paste-new-frozen`, `paste-new-outside` and `step-colours` in `tests/sessions-rerecord.test.ts`.

### The order of colours in an assembly's file

`writeStepAssembly` writes the colours of an assembly's parts in an order that OCCT takes from the addresses of the shapes
in memory (`myMapCompMDGPR` in its `STEPCAFControl_Writer.cxx`, a table keyed by address, which it walks from end to end).
So the order changes from run to run, and with it the numbers of the entities that follow. The files say the same: the same
colours on the same faces.

It is so in today's adapter too. Asked 60 times for one and the same coloured assembly, today's adapter wrote two texts, 36
and 24 times. The module wrote the same two, 34 and 26 times.

One test meets it, "writes the looks into an assembly, a product per body and a flat file of every placement" in
`tests/step-colours.test.ts`. In about two of three runs of the comparison it reports two calls that differ; in the others
it passes. Run by itself on either kernel, the test passes always, as it reads what the file says.

## Differences on purpose

Three edge cases that no existing test hits, where the module is better or stricter than today's adapter:

- **`sectionRegions` with a normal of length zero:** today's adapter names the operation twice
  (`"sectionRegions: sectionRegions: the plane's normal must not be zero"`), whereas the module names it once.
- **`meshToSolid` of a closed mesh in which triangles of no area lie on each other:** today's adapter lets a JavaScript
  `TypeError` become the failure sentence, whereas the module says
  `"some triangles of the mesh enclose nothing: they have no area and lie on each other"`.
- **`readStep` of a file with a triangle that names a point its face has not:** today's adapter imports a wrong mesh without
  a word, whereas the module refuses (`"the file is broken: a triangle names a point that its face has not"`).

## What was left out

- **A STEP body that mixes faces with surfaces and faces of triangles alone** is refused by the module as "not supported
  yet", as before. Bodies made of triangles alone are read as mesh bodies now. No test and no recorded session has a mixed
  one, and what today's adapter makes of one was not tried.
- **The tests that no comparison can take,** by name in `NOT_COMPARED` (`tests/kernel-gate/left-out.ts`). None of them is
  about these two families.
- **Tests that start a kernel of their own,** as an embedding app does (`OWN_KERNEL` in the same file). They run on the
  module once the app does, at step KM3 (the switch). Among them are exports written by the MCP server; the same export
  commands are compared through `tests/step-export.test.ts` and others.

## Tests that reach into replicad

`tests/kernel-gate/test-kinds.ts` lists three files of these families, and each has its replacement. The originals stay on
today's adapter until step KM4 (removing replicad).

| File | What it reached for | What takes its place |
|---|---|---|
| `tests/step-import.test.ts` | an assembly written with OCCT's own document calls, as another CAD system would write it | the file is kept, `tests/fixtures/step/two_parts_placed.step`, and `tests/step-kernel-files.test.ts` reads it |
| `tests/step-import.test.ts` | a count of OCCT's comparisons of two shapes, at most one per solid | goes. It guards against a search that grows with the square of the number of solids. The module finds a solid's entity in a table by its address (`nk_step_entities`), so there is no search to count |
| `tests/mesh-step.test.ts` | a mesh through OCCT's own STEP writer, and the adapter's two functions between a mesh and a shape | the file is kept, `tests/fixtures/step/mesh_beside_solid.step`; meshes go through `writeStep` and back through `readStep` in `tests/step-kernel-files.test.ts`; its tests of `stepReal` and `meshStepText` go with `src/mesh/step.ts` at step KM4 (removing replicad), and `tests/kernel-module/exchange.check.ts` holds OCCT's mesh output to one form of zero |
| `tests/step-export.test.ts` | how a text that OCCT broke over two lines is joined | a Rust test of the same input, in `kernel/geom/src/step_text.rs` |

`tests/step-kernel-files.test.ts` reaches a kernel only through its interface, so it runs on either.

## Geometry that exists twice

`src/mesh/trimesh.ts` stays, because the importers use it. The same code in Rust is `kernel/geom/src/trimesh.rs` (joining
points, measuring) and `kernel/geom-solidcore/src/winding.rs` (turning triangles to agree, which follows solidcore and is
under Apache-2.0 alone). Both sides are held together by `kernel/geom/tests/meshes.json`: twelve meshes and what TypeScript
answers for them. `tests/kernel-vectors.test.ts` checks that TypeScript still answers so, and `vectors.rs` in both crates
that Rust answers the same, to the last bit (including the sign of a zero). The file covers the flat faces of
`src/mesh/facets.ts` too, which only today's adapter uses and which goes with it at step KM4 (removing replicad), along with
`src/mesh/step.ts`.

What a curve is (a line, a circle, a spline that is in fact one of them) was a part of `replicad.ts` and goes with it at
step KM4 (removing replicad); it is now `kernel/geom/src/curve.rs`, with Rust tests.

## Other checks

- **What a request is given stays as it was.** The check that operations leave their input bodies unchanged
  (`NUOCAD_KERNEL_INPUTS=1` with `tests/kernel-gate/module-through-bytes.ts`) covered only the 13 methods of step KM0 (the
  kernel gate) and now covers all of `MODULE_METHODS`. It found that writing a STEP file changed the bodies: OCCT's writer
  clears a note in each face (`checked`: the bounds of the face's parameters are up to date). The document gets copies of
  every part now, on the same surfaces and curves, and in 429 tests of STEP files, meshes and sections no body changes any
  more. A check in `tests/kernel-module/exchange.check.ts` keeps it so.
- **Memory.** 3,000 calls of each of the seven methods in one instance left no more memory in use than a run without any
  calls, within 0.6 MB. A leak of 8 KB a call, made on purpose, showed as 8 MB per 1,000 calls.
- **Colours.** Each of the 256 values of a colour's channel comes out as the same number in the file as from today's
  adapter.
- **Size.** By these two families alone the module grew from 17,603,118 to 18,616,662 bytes uncompressed: 0.44 MB for
  sections and outlines, 0.57 MB for exchange, which brings OCCT's writer for STEP documents.

## What it took

About four and a quarter hours by the clock for one agent, on 2026-12-29, of which the first 25 minutes brought both families
into the module. The rest went into tests, looking for the causes of the two differences, reviews, a cleanup and waiting
for the comparison, which takes 10 to 30 minutes on a machine shared with other work. It added about 2,000 lines to the
kernel: 460 of C++, 220 of safe Rust over it, 560 of operations and 740 of geometry, its tests included.

## The order of colours: what the owner decided

The colours of an assembly's STEP file come in an order that changes from run to run, in both kernels ("The order of colours
in an assembly's file", above), so the comparison reported one test now and then, although both files said the same. The owner
decided on 2026-12-29:

1. **The comparison takes the blocks of colours in any order.** Built with step KM3 (the switch), in
   `tests/kernel-gate/step-colours.ts`. A colour that is missing, added, changed or on another part is still a difference
   (`tests/kernel-gate-families.test.ts`), and so is every other line of the file.
2. **The module writes the colours in a fixed order** in a change of its own after step KM3 (the switch), so that two exports
   of an unchanged design are the same file. It takes a patch of OCCT's writer (`TODOS.md`).

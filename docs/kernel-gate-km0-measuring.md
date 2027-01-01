# How the kernel gate is measured

*Written before step KM4 (removing replicad, 2026-12-31). The harness compares two builds of the kernel module since then, not
the module with the adapter of replicad: `bun scripts/kernel/compare.ts` runs the module that ships beside the one in the
folder that `NUOCAD_KERNEL_MODULE` names, or beside itself on an instance of its own. The switch `KERNEL` is `second` or `both`,
and no longer `today` (`tests/kernel-gate/switch.ts`). `scripts/kernel/timing.ts` times the module, and another build of it with
`--second <file>`. The adapter, the list of OCCT classes it used and the tests of its inside are gone; `git show
839f46ad3:<path>` shows a file as it was. Fourteen tests of the set and two of those left out by name went with it and with the
rules for designs of older versions, so a run passes 2,392 tests. One test of the set has another name since 2027-01-01, as a body
moves between differently placed components now instead of being refused. The other tests, the rules of the comparison and what a new
method of `GeometryKernel` needs hold as they stand here.*

The report of the first piece of work on step KM0 (the kernel gate of the
[kernel plan](plans/2026-12-27-occt-kernel-module.md)): before NuoCAD writes its own kernel module in place of replicad,
a part of it, "the slice", is built and measured against today's adapter (`src/kernel/replicad.ts`). This piece of work
fixes how that is measured, apart from the slice and without having seen it. It builds nothing of the new module.

It leaves behind:

| What | Where |
|---|---|
| The slice's methods | `SLICE` in `tests/kernel-gate/methods.ts` |
| The frozen set of tests and recorded sessions | `tests/kernel-gate/frozen-set.json` |
| A harness that runs two adapters side by side | `tests/kernel-gate/`, `bun scripts/kernel/compare.ts` |
| A timing script | `node --import tsx scripts/kernel/timing.ts` |
| The OCCT classes today's adapter uses | `docs/kernel-gate-km0-occt-classes.md`, `scripts/kernel/occt-classes.cpp` (both removed since) |

An ordinary test run is unchanged: without the switches below, none of this is in the way, and `scripts/test.sh --all`
needs neither cargo nor a network.

## The slice's methods

Thirteen of the 74 methods of `GeometryKernel`:

- the seven the plan names: `primitive`, `extrude`, `boolean`, `fillet`, `tessellate`, `measure`, `topology`;
- three that the simplest recorded sessions need: `faceSurfaces`, `meets`, `transform`;
- three the plan names for single measurements: `facesShare` and `faceStays` (the ninth measurement, bodies as bytes)
  and `readStep` (one STEP file, for OCCT's STEP toolkit in the size projection).

A recorder round the kernel noted which methods every test and every recorded session calls. 6,592 tests share the
kernel of `tests/support.ts` and 4,149 of them call it; of 232 recordings (sessions and demos), 220 call it. Each row
adds one method to those above it and counts what then calls nothing else. The counts include the tests and sessions
added for step KM0 (the kernel gate), and are taken before fifteen tests were left out by name (below).

| With | Tests | Recorded sessions |
|---|---|---|
| the seven the plan names | 908 | 0 |
| `faceSurfaces` | 1,460 | 38 |
| `meets` | 1,704 | 45 |
| `transform` | 1,971 | 55 |
| `facesShare` | 1,974 | 55 |
| `faceStays` | 1,976 | 56 |
| `readStep` | 2,001 | 57 |

**`faceSurfaces` is the one the plan did not foresee.** The app reads it for every body it shows, so without it not one
recorded session runs. A module that lacks it would even pass unnoticed: `surfacesOf` in `src/runtime/runtime.ts`
takes any failure for "no surfaces". The harness reports such a call although the app swallows it.

**`lumps`, a candidate of the plan, is not in the slice.** It would add 67 tests and one session. The slice is the
smallest addition to the plan's methods that lets the simplest recorded sessions run and covers the plan's single
measurements (bodies as bytes and one STEP file). Each further method brings its own work into the slice for tests of a
feature of its own, and belongs to step KM2 (moving the remaining operations in six families): `edgesAt` (97 tests, 6
sessions), `chamfer` (120, 7), `sweepPath` (174, 5), `writeStep` (97, 2), `screwSweep` (49, 1), `revolveProfiles`
(34, 4), `split` (32, 2), `extrudeSheet` (27, 0), `distance` (22, 1), `meshToSolid` (16, 2), `faceDescriptors` (2, 2).

## The frozen set

Taken at commit `3b8cb00a9fc4eef5f76412a3a0a6531c1950a8d1` of `main`, plus the tests and sessions listed under "Added
for the gate". It holds **1,986 tests in 142 files and 57 recorded sessions**, each with the methods it calls. Every
method is covered by a test and by a session:

| Method | Tests | Recorded sessions |
|---|---|---|
| `primitive` | 521 | 10 |
| `extrude` | 1,471 | 50 |
| `boolean` | 438 | 17 |
| `fillet` | 234 | 5 |
| `tessellate` | 768 | 57 |
| `measure` | 1,971 | 57 |
| `topology` | 55 | 1 |
| `faceSurfaces` | 676 | 57 |
| `meets` | 330 | 13 |
| `transform` | 274 | 12 |
| `facesShare` | 5 | 1 |
| `faceStays` | 2 | 1 |
| `readStep` | 25 | 1 |

A session counts here once. The test files run each session through several checks (recorded under `checks` in
`tests/kernel-gate/frozen-set.json`), so a run of the set passes 2,406 tests. Of the 1,986 tests, 28 call nothing
themselves and are in the set because a hook of their file (`beforeAll`) calls the slice's methods to build what they
read; they compare nothing of their own.

**Added for the gate:**

- `tests/kernel-slice.test.ts`: `faceStays`, asked directly and through the command that measures a gap. No test
  reached it before without leaving the slice.
- The session `faces-lost` calls `facesShare`, `faceStays` and `topology`, which no session of the set did.
- The session `three-bodies-fillet` is what the plan's ninth measurement (bodies as bytes, on a real design) asks for:
  three bodies, a boolean between two of them, a fillet that names an edge of an earlier body, and a fillet that fails
  and is undone.

**Left out by name:** fifteen tests call only the slice's methods and still cannot be compared.
`tests/kernel-gate/left-out.ts` gives the reason for each. They were found by running today's adapter beside itself, so
none was left out because of the new module:

- four hand the kernel a body made by hand round a replicad shape (`stl-export`, `tessellation`);
- two reach into today's OCCT instance, one to count what is left in it and one to make it fail (`fillet-features`);
- the nine tests of `ui-datums` share a runtime that remembers results; whichever runs first calls `edgesAt`, which is
  outside the slice.

**The set is not to be written again.** `bun scripts/kernel/frozen-set.ts` runs the suite under the recorder and says
how it now differs from the set.

## Running two adapters side by side

```
bun scripts/kernel/compare.ts [--second <file>] [--alone] [--every-test] [--disturb] [--json <file>] [<test file>...]
```

It runs the frozen set and prints, for each method: the calls, how many both adapters refused, how many differ, the
numbers compared and how many of them are the same bit for bit, the largest difference as a share of its tolerance, and
the meshes compared. It exits 0 only when every member of the set that was asked for ran, was compared and passed, and
nothing differs. Otherwise it exits 1 and lists what went wrong: failed tests (`FAILED`), each with the call that
differs; members that did not run (`NOT RUN`); members that passed without the harness round their kernel
(`NOT COMPARED`); test files that did not start (`FILE FAILED`); and named files that hold no member of the set
(`NO TEST OF THE SET`). A session counts only when all of its checks ran, which is why
`tests/kernel-gate/frozen-set.json` holds each session's checks under `checks`. A run takes about a minute and a half.

- `--second <file>`: the second adapter. Without it, today's adapter runs beside itself, bundled so that it has an OCCT
  instance of its own (with `--alone`, on the instance the tests use).
- `--alone`: the second adapter in today's place, nothing compared. On the whole set this is expected to exit 1 because
  of the one test in `tests/step-import.test.ts` that reads replicad's shape directly (see "What it cannot see").
- `--disturb`: unrelated memory is allocated in both instances before every call, because OCCT orders some results by
  memory address.
- `--json <file>`: writes all of the above (tallies, every failure or missing-member list, and an overall `ok`) as JSON.
  Naming test files narrows the run to the set's members in those files.

- `--every-test`: every test and recorded session in place of the frozen set ("Every test, with bodies handed over"). It
  requires `--second` and does not go with `--alone`, and a run with no compared call or no passed test is no agreement.

All four scripts in `scripts/kernel/` (`compare.ts`, `frozen-set.ts`, `timing.ts`, `occt-classes.ts`) follow the same
command-line rules: `--help` exits 0, and an unknown flag or a flag without its value exits 2. The scripts ignore
`KERNEL*` switches left set in the shell.

Underneath are environment switches that `tests/support.ts` reads (`tests/kernel-gate/switch.ts` lists them). To run
one test file with both adapters:

```
KERNEL=both KERNEL_SET=frozen KERNEL_SECOND=tests/kernel-gate/module.ts bunx vitest run tests/booleans.test.ts
```

`KERNEL` is `today`, `second` or `both`. `KERNEL_SET=frozen` runs only the file's tests that belong to the frozen set
and skips the rest; without it (and without `--every-test`), the file's other tests also run and fail on methods outside
the slice. Setting
`KERNEL_SECOND`, `KERNEL_DISTURB` or `KERNEL_REPORT` without `KERNEL=second` or `both` is refused, so a run cannot pass
silently while comparing nothing, and `KERNEL_DISTURB` must be `1` or unset. Under `KERNEL=both`, a test gets today's
results in any case, so it goes on as if the second adapter were not there, and fails when it ends if any call differed.

### Every test, with bodies handed over

Added in step KM1 (the API) for step KM2 (moving the operations in six families). The frozen set holds only what the
slice's 13 methods can do alone. With `--every-test`, a test may call every method: what the second adapter does not have
runs on today's alone, and the bodies it makes are handed over when the second adapter needs one, as bytes in OCCT's own
binary format (`tests/kernel-gate/carried.ts`). So a method is compared on every call the tests have for it, as soon as it
is there and before the methods round it are.

- **What bodies share stays shared.** Two bodies can hold the same face, and `facesShare` and `faceStays` answer by it. Two
  tests of the frozen set answered differently when each body crossed by itself. Bodies of one call therefore cross
  together, in one compound, and before each call the number of distinct parts the operands have together is compared on
  both sides; where it differs, they are handed over again together.
- **What the second adapter refuses as "not supported yet"** is left to today's and counted, for a whole call as for one
  read of a result. Any other refusal is compared.
- **The report ends with a table by family**: how many methods were compared and on how many calls, how many calls were left
  to today's, how many bodies were handed over, how many reads of results were left out. A family is done when nothing of it
  is left.
- **Six tests are skipped,** each with its reason in `NOT_COMPARED` (`tests/kernel-gate/left-out.ts`): four hand the
  kernel a body made by hand, which only today's adapter can read, one counts the objects in today's OCCT instance, and one
  replaces functions of it.

On 2026-12-28 it compared 89,000 calls of the 13 methods in 9,500 tests, where the frozen set compares 26,000, and found
two faults of the slice that the set does not reach — an edge that no triangle of a face ran along had no line, and bodies
written as bytes lost what they shared when one was a part of another — and one of today's adapter (measuring a gap
changed the body it asked about; fixed in `faceBoolean` in `src/kernel/replicad.ts`). All three are fixed. **It does not
take the frozen set's place:** what the gate's go rests on is the set, and it is unchanged.

### Plugging in a second adapter

`--second` and `KERNEL_SECOND` name a TypeScript or JavaScript file, relative to the repository, that exports
`openAdapter` (types in `tests/kernel-gate/adapter.ts`). For a kernel module behind `src/kernel/module.ts`:

```ts
import { openModuleKernel } from "../../src/kernel/module.js"; // whatever that file exports
import type { SecondAdapter } from "./adapter.js";
import { SLICE } from "./methods.js";

export async function openAdapter(): Promise<SecondAdapter> {
  const module = await openModuleKernel();
  return {
    name: "the kernel module",
    methods: SLICE,
    kernel: module,                    // the slice's part of GeometryKernel
    disturb: () => module.disturb(),   // for --disturb: allocate and keep some memory in the module
    emptyCall: () => module.nothing(), // for the timing script: one call that does nothing in the module
  };
}
```

What the adapter has to do:

- **Loading.** Load the module inside `openAdapter()`, not at the top level while the file is imported; otherwise the
  timing script counts loading under "import the adapter's code" instead of "load the module".
- **Bodies.** A body is an object of the adapter's own with `__brand: "Body"`, as the interface declares it; the
  harness finds bodies by that. Whatever else is in it is the adapter's affair, and it gets the same object back. The
  harness keeps them in pairs, today's body and the second adapter's, wherever a body stands in an argument or a result.
- **Mesh bodies.** A body that `isMeshBody` (`src/kernel/meshbody.ts`) recognises comes from an imported mesh file. It
  is plain data and no adapter's. Both adapters get it as it is and must accept it.
- **Failures.** Throw the app's own `KernelFailure` imported from `src/kernel/types.ts`, with the same operation,
  sentence and input summary. The harness reports another class even with the same sentence, because the app checks the
  class (`instanceof KernelFailure`): for example, it tries a failed boolean again tool by tool only then.
- **Methods outside the slice** do not have to exist. Without `--every-test`, the harness stops such a call before the
  adapter sees it, with an error that names the method; it is reported even if the app catches it, and never answered by
  today's adapter. With `--every-test` (an adapter with `carrying`), such calls are left to today's adapter.
- **Files.** Some tests run with a browser environment, which cannot load a module from outside the repository. Built
  files belong inside it, for example under `node_modules/.cache/`.

Every method has its rule since step KM1, in one file for each family (`tests/kernel-gate/families/`), and its request in
`kernel/api`. An operation without one fails the type check (since step KM7, the app on the new API, a method here is an
operation, and a call a request to `Kernel` in `src/kernel/kernel.ts`). To take bodies over, an adapter has a `carrying`
(`tests/kernel-gate/adapter.ts`).

### What is compared

After every call, both adapters are also asked for the measures, the topology and the surfaces of every body it
returned, so a wrong body is found at the call that made it. Two results agree when:

- both succeed, or both fail with `KernelFailure` of `src/kernel/types.ts`, the same sentence and the same input
  summary;
- there are as many faces, edges and corners, in the same order;
- each has the same role in the same place: a face by its centre, its normal, its kind and its surface, an edge by its
  midpoint, a corner by its point;
- numbers agree within the golden files' tolerances (`TOLERANCES` in `src/ops/player.ts`): one part in a million, and
  0.0001 mm for a place;
- of a mesh (`Comparison.mesh` in `tests/kernel-gate/compare.ts`), both share the same purpose (`display` or `print`)
  and are well-formed (finite coordinates, valid indices, faces partitioning the triangles cleanly, plus one finite
  normal per vertex and valid edge lines for display meshes). Each face spans the same bounding box within twice the
  mesh tolerance (allowing for the mm tolerance and 32-bit rounding) and has the same facing direction and total area;
  a face that closes round, such as a pin or hole wall whose triangle vectors cancel out, is checked by which way it
  looks using the signed volume it encloses with the middle of its box. The number of triangles—and, for display meshes,
  the number of line pieces per edge—agrees within a tenth (at least 2), since both sides mesh with the same OCCT and
  far fewer triangles mean a coarser mesh than asked for. Print meshes match in open edges, and both kinds match in
  edges that two triangles run the same way. For display meshes, normals have length 1 and point to the side the
  triangle faces (with no extra wrong corners on flat faces, and up to 1% or 2 corners on curved ones); each edge's line
  follows the same path within tolerance and has the same total length, with no extra loose line points outside edges.
  Finally, the whole mesh encloses the same volume;
- of `triangles`, positions are `Float64Array` and compared in double precision.

A result that can't be read (numbers that are none, a triangle on a point that is not there, a missing field) is a
difference too, and never throws into the command that asked.

Counted and not required: how many numbers are the same bit for bit (including mesh coordinates, normals and lines), and
how many meshes have the same triangles.

### What it cannot see

- **Tests that start a kernel of their own.** Forty-six tests listed by name under `OWN_KERNEL` in
  `tests/kernel-gate/left-out.ts` (`library` 6, `mcp` 6, `mcp-design-links` 6, `mcp-export-paths` 20, `mcp-extensions`
  5, `mcp-server` 2, `compare-picture` 1) call only the slice's methods, but on a kernel started through
  `loadCadRuntime` or `loadParts` rather than `tests/support.ts`; the switches do not reach them. They ran on today's adapter
  until step KM3 (the switch) and run on the module since.
  One test of the frozen set runs in part on such a kernel (`tests/compare-designs.test.ts`, "nuocad-mcp > reads design
  files by their paths below its folder, and keeps none of them"). Tests that start a kernel in a process of their own
  were not seen and are in no list. Consequence for step KM0 (the kernel gate): these run on the new module only once
  the app itself uses it (step KM3, switching the app to the new module).
  `tests/kernel-gate/test-kinds.ts` lists, since step KM1, every file that measures an adapter itself or reaches past the
  interface, and what becomes of it. Besides those, files that start a kernel of their own through `loadCadRuntime`
  (`library`, `mcp`, `mcp-export-paths`, `mcp-design-links`, `mcp-extensions`, `mcp-server`, `formats`, `mesh-paint`,
  `compare-designs`, and the bridge and desktop-agent tests via `tests/bridge-support.ts`, among others) run on the new
  module only once the app uses it (step KM3); the rest run on any adapter.
- **Other triangles and normal directions on the right side.** Other triangulations of the same faces are counted, not
  reported as differences, as long as their triangle counts stay close. For display meshes, a normal on the wrong side
  or not of length 1 is reported; other variations in normal direction on the right side are not.
- **A narrow round wall turned over with its normals.** In a display mesh, a closed round wall whose radius is below
  about three times the mesh tolerance can be turned over together with its normals without tripping the box-middle
  volume check; in a print mesh the open edges expose it.
- **A changed input.** Nothing checks that an operation leaves the bodies it was given as they were, except where a
  later call shows it.
- **Results within the tolerance that lead to another decision later.** The harness finds that at the later call.
- **What follows a call that only one adapter refused.** The body it would have made is missing, so later calls on it
  run on today's adapter only. Each is reported as such.
- **A test on its own.** The set was recorded with whole files. Tests of a file may share a runtime, and one run alone
  may call more than the list says.

One test of the set reads replicad's shape inside a body: "file.insert_step names each solid an assembly places after
its own entity" in `tests/step-import.test.ts`. It passes with both adapters, whose results it gets from today's, and
fails with the second one alone, whatever that is.

### That the harness works

**Today's adapter beside itself** gives no difference on the whole set, once as it is and once with memory disturbed
before every call. The second copy runs on an OCCT instance of its own, and its bodies are objects that say nothing of
what is behind them.

Each run passed all 2,406 tests of the set with none differing: 25,640 calls, 138 refused by both with the same
sentence, 10,134 bodies, 9.9 million numbers (including mesh numbers) all the same bit for bit, and 2,692 meshes with
the same triangles.

**The second copy alone**, in today's place, passes the set except for the one `tests/step-import.test.ts` test named
above (so `--alone` exits 1).

**Adapters that are wrong on purpose** are each caught (`tests/kernel-gate.test.ts`): two roles swapped between like
faces of a symmetric part, a number moved between two faces that share a role, another order of faces, edges or corners,
a role on another surface with the same centre, a changed failure sentence (reason, input summary or operation), the
right sentence in a class other than `KernelFailure`, a one-sided failure, a measure outside the tolerance or `NaN`,
`null` for a number or a surface carrying another kind's name, mismatched `facesShare`, `meets`, solid counts or extra
fields, a body too many or too few, a result of another form (missing field, circular value or body without
`__brand: "Body"`), and a method outside the slice (even when the caller swallows the error). For meshes, the tests
cover an inverted mesh, any single face turned over, the round wall of a long pin or small hole turned over with its
normals, a missing face or triangle, a mesh off its body, one five times too coarse, `NaN` or out-of-range points, an
unwelded print mesh, a repeated triangle in place of its neighbour, normals on the wrong side (including on thin
triangles or a single corner of a flat face) or not of length 1, and edge lines that stray off path, are coarse, have a
gap or include loose points outside edges. Independent reviews found wrong meshes that passed at first, and each is now
a test. The same was tried under a full command and through `scripts/kernel/compare.ts`: an adapter that renames one
face after a fillet makes it exit 1 and name the call and the face.

## The timing script

```
node --import tsx scripts/kernel/timing.ts [--second <file>]... [--runs <n>] [--json <file>]
```

It times the steps of the table of 2026-11-21
([remote runtime findings](plans/2026-11-21-remote-runtime-findings.md), "Timings of the WASM kernel and solver") as an
agent's commands: a 40 × 30 mm rectangle with a hole extruded, every edge filleted at 2 mm, the body tessellated at
0.01 mm, and the extrude's distance changed. It also times importing the adapter, loading the module, and one call that
does nothing. `--second` may be given several times; without it, only today's adapter runs.

- Each adapter runs in a process of its own, and stopping waits for each process to exit, so none works beside another
  or profits from code another one warmed.
- The first run is cold. Ten warm ones follow (or `--runs <n>`), the adapters taking turns, so that a machine getting
  slower slows all of them. The medians count.
- An adapter loads once in a process, so a warm load is a load in a new process. A cold one cannot empty the operating
  system's file cache.
- Every run of every adapter is checked against today's first run, not only the last: volumes (before and after
  amending) within one part in a million, vertices, triangles and line pieces within 1%, one normal per vertex, and no
  call to a method the adapter lacks. It exits 1 otherwise, because differing work compares nothing.
- It prints the machine's load before and after, and warns when something else is running. It does not refuse to run.
- Known limit: it waits forever on an adapter whose `openAdapter()` never finishes.

The findings of November do not name the hole's size or the amended distance. A radius of 5 mm gives exactly the mesh
they record (4,848 vertices, 8,340 triangles), so the design is the same; amending the extrude from 10 mm to 12 mm is
this work's own choice.

Today's adapter, and the same adapter given as a second one, on an Apple M5 Pro under Node 24.22 (warm medians, in ms):

| Step | Cold | Warm | The same adapter once more, warm |
|---|---|---|---|
| Load the module | 84.0 | 80.1 | −2.6% |
| Extrude | 37.5 | 5.7 | +4.2% |
| Fillet every edge | 117.0 | 67.5 | −1.2% |
| Tessellate at 0.01 mm | 49.7 | 36.7 | −1.9% |
| Amend the extrude | 79.7 | 71.7 | +0.8% |
| An empty call | 0.035 | 0.00015 | +0.1% |

**These are no baseline for the gate.** Other work ran on the machine, as the script said. They show how much of a
difference is noise: up to 4% here, against the 10% that decision 4 (what the gate must show for a go) allows. The
extrude takes under 6 ms, so it needs a quiet machine most; `--runs 50` makes it steadier. Half an hour later the same
script gave times about 30% lower for every step, on both sides alike: only numbers of one run can be compared.

The script prints each step altogether and the part of it inside the adapter. Decision 4's bound ("no step more than 10%
slower") applies to the step altogether, because that is what the table of November leads with. The TypeScript around
the adapter is 1 to 4 ms of it.

## The OCCT classes today's adapter uses

`bun scripts/kernel/occt-classes.ts` reads `src/kernel/`, the source of replicad (its source maps carry it) and the
declarations of the bindings, and writes two files:

- `docs/kernel-gate-km0-occt-classes.md`: 87 classes the adapter names, 24 that only the
  replicad functions it calls name, and 27 whose objects come back from calls on those, plus 14 enumerations and 4 C++
  classes of the bindings' own build. With each class stand the constructors and methods called.
- `scripts/kernel/occt-classes.cpp`: one function, `nuocad_occt_classes`, never called itself, that makes those calls
  except for 23 left out (20 whose parameter types the bindings do not hold, and 3 left out by hand; listed at the end
  of the class list).

**It calls and does not only name,** because a class that is merely named links nothing: the linker takes code for the
functions a file refers to. The file compiles without an error against the headers of OCCT 8.0.1, the version today's
bindings are built from. Compiled with optimisation it refers to 583 functions of OCCT, and its classes lie in 20 of
OCCT's toolkits, STEP and hidden-line removal among them. That check was made once, by hand, with Apple's compiler. The
file was not linked, and not compiled with Emscripten: that is for the slice's piece of work.

**To link it:** compile it with the module's flags and give the object file to the linker directly. From a library it
has to be named (`-u nuocad_occt_classes`), because nothing refers to it. Then compare the module with it and without
it.

What the list leaves out, and where it holds too much:

- **C++ of the bindings' own build.** The adapter and replicad call four classes that are not OCCT's
  (`ReplicadMeshExtractor`, `ReplicadEdgeMeshExtractor`, `ReplicadShapeCaster`, `ReplicadShapeHasher`). The package
  holds them compiled only, so what they use can't be read. OCCT's mesher and the calls that read a triangulation are
  added to the C++ file by hand for them.
- **What OCCT's classes need of each other** is not listed. The linker follows it.
- **What only the new kernel will use,** such as the binary writer `BinTools` for bodies as bytes.
- **Calls left out of the C++ file (23).** Twenty have parameter types the bindings hold no class for, so JavaScript
  cannot make them; three (`TCollection_ExtendedString.SetValue`) are left out by hand because they are not called (the
  array classes have a method of that name, and its string parameter is a single character in C++). All 23 are listed at
  the end of the class list.
- **Too much, a little.** The source does not say of which class an object is, so a method counts for every class that
  has one of its name. The size measured is therefore rather too large than too small.
- **Changes since.** The files are as of this branch. A change to the adapter does not write them again; `--check` says
  whether they are up to date, and nothing runs it automatically.

## What was unclear in the plan

The plan was not changed. These are the points where it needed a reading:

1. **The slice's list** names `lumps` as a candidate and does not name `faceSurfaces`. The recorder says the opposite:
   see above.
2. **"Names every OCCT class"** ("The size projection") would add nothing to the module's size if taken by the word.
   The generated file calls them.
3. **"No step more than 10% slower"** (decision 4, what the gate must show for a go) does not say whether the whole
   step or only its share inside the adapter counts. The whole step is taken here, and both are printed.
4. **"Cold once"** cannot include reading the file from disk for the first time, which needs the system's cache emptied.
5. **The set's commit.** The set is taken at a commit of `main`, but two sessions and two tests had to be added to cover
   every method. They are on this branch, so the set runs from this pull request on.
6. **What agreeing means for meshes and for failures.** The plan defines agreement for faces, edges, corners, measures
   and failure sentences, but not for meshes, nor for the error class (`KernelFailure`) and input summary of a failure.
   The rules for these are this work's own (see "What is compared"), for the owner to confirm.
7. **Tests that start a kernel of their own.** Forty-six tests call only the slice's methods through `loadCadRuntime`
   or `loadParts` rather than the shared test kernel, and one test of the frozen set does so in part; they sit outside
   the harness (`OWN_KERNEL` in `tests/kernel-gate/left-out.ts`) and run on the new module only at step KM3 (switching
   the app to the new module).

## What it took

About one hour and ten minutes by the clock for the first version, on 2026-12-27 from 21:51 to about 23:00, plus four
minutes for an initial review. That includes waiting for test runs, of which the full suite takes 4 to 7 minutes and the
frozen set beside itself under 2, with no build time. Four further review rounds and their fixes came after the pull
request was opened and are not counted in those numbers; the plan's tenth measurement (what step KM0, the gate, took, as
the basis for estimating step KM2, moving the operations) needs the gate's cost, and this part of it is not measured
exactly.

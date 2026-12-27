# How the kernel gate is measured

The report of the first piece of work on step KM0, the gate of the
[kernel plan](plans/2026-12-27-occt-kernel-module.md): before NuoCAD writes its own kernel module in place of replicad, a
part of it, "the slice", is built and measured against today's adapter (`src/kernel/replicad.ts`). This piece of work
fixes how that is measured, apart from the slice and without having seen it. It builds nothing of the new module.

It leaves behind:

| What | Where |
|---|---|
| The slice's methods | `SLICE` in `tests/kernel-gate/methods.ts` |
| The frozen set of tests and recorded sessions | `tests/kernel-gate/frozen-set.json` |
| A harness that runs two adapters side by side | `tests/kernel-gate/`, `bun scripts/kernel/compare.ts` |
| A timing script | `node --import tsx scripts/kernel/timing.ts` |
| The OCCT classes today's adapter uses | [kernel-gate-km0-occt-classes.md](kernel-gate-km0-occt-classes.md), `scripts/kernel/occt-classes.cpp` |

An ordinary test run is unchanged: without the switches below, none of this is in the way, and `scripts/test.sh --all`
needs neither cargo nor a network.

## The slice's methods

Thirteen of the 74 methods of `GeometryKernel`:

- the seven the plan names: `primitive`, `extrude`, `boolean`, `fillet`, `tessellate`, `measure`, `topology`;
- three that the simplest recorded sessions need: `faceSurfaces`, `meets`, `transform`;
- three the plan names for single measurements: `facesShare` and `faceStays` (bodies as bytes) and `readStep` (one STEP
  file, for OCCT's STEP toolkit).

A recorder round the kernel noted which methods every test and every recorded session calls. 6,592 tests share the
kernel of `tests/support.ts` and 4,149 of them call it; of 232 recordings (sessions and demos), 220 call it. Each row
adds one method to those above it and counts what then calls nothing else. The counts include the tests and sessions
added for the gate, and are taken before fifteen tests were left out by name (below).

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

**`lumps`, a candidate of the plan, is not in the slice.** It would bring in 67 tests and one session. Others were left
out for the same reason, that no simple session needs them: `edgesAt` (97 tests, 6 sessions), `chamfer` (120, 7),
`sweepPath` (174, 5), `writeStep` (97, 2), `screwSweep` (49, 1), `revolveProfiles` (34, 4), `split` (32, 2),
`extrudeSheet` (27, 0), `distance` (22, 1), `meshToSolid` (16, 2), `faceDescriptors` (2, 2).

## The frozen set

Taken at commit `3b8cb00a9fc4eef5f76412a3a0a6531c1950a8d1` of `main`, plus the tests and sessions listed under "Added for
the gate". It holds **1,986 tests in 142 files and 57 recorded sessions**, each with the methods it calls. Every method
is covered by a test and by a session:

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

A session counts here once. The test files run each session through several checks, so a run of the set passes 2,406
tests.

**Added for the gate:**

- `tests/kernel-slice.test.ts`: `faceStays`, asked directly and through the command that measures a gap. No test
  reached it before without leaving the slice.
- The session `faces-lost` calls `facesShare`, `faceStays` and `topology`, which no session of the set did.
- The session `three-bodies-fillet` is the one the plan's ninth measurement (bodies as bytes, on a real design) asks for: three bodies, a boolean between two of them,
  a fillet that names an edge of an earlier body, and a fillet that fails and is undone.

**Left out by name:** fifteen tests call only the slice's methods and still cannot be compared. `tests/kernel-gate/left-out.ts`
gives the reason for each. They were found by running today's adapter beside itself, so none was left out because of
the new module:

- four hand the kernel a body made by hand round a replicad shape (`stl-export`, `tessellation`);
- two reach into today's OCCT instance, one to count what is left in it and one to make it fail (`fillet-features`);
- the tests of `ui-datums` share a runtime that remembers results. Whichever runs first calls `edgesAt`, which is not
  in the slice.

**The set is not to be written again.** `bun scripts/kernel/frozen-set.ts` runs the suite under the recorder and says how
it now differs from the set.

## Running two adapters side by side

```
bun scripts/kernel/compare.ts [--second <file>] [--alone] [--disturb] [--json <file>] [<test file>...]
```

It runs the frozen set and prints, for each method: the calls, how many both adapters refused, how many differ, the
numbers compared and how many of them are the same bit for bit, and the largest difference as a share of its tolerance.
Failed tests follow, each with the call that differs. It exits with 1 when a test fails, a result differs, or a member of
the set (with test files named: a member in those files) did not run or was not compared. A run takes about a minute and a half.

- `--second <file>`: the second adapter. Without it, today's adapter runs beside itself, on an OCCT instance of its own.
- `--alone`: the second adapter in today's place, nothing compared.
- `--disturb`: unrelated memory is allocated in both instances before every call, because OCCT orders some results by
  memory address.
- `--json <file>`: the same as data. Test files narrow the run.

Underneath are environment switches that `tests/support.ts` reads (`tests/kernel-gate/switch.ts` lists them). One test
file with both adapters:

```
KERNEL=both KERNEL_SECOND=tests/kernel-gate/module.ts bunx vitest run tests/booleans.test.ts
```

`KERNEL` is `today`, `second` or `both`. A test gets today's results in any case, so it goes on as if the second adapter
were not there, and fails when it ends if any call differed.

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

- **Bodies.** A body is an object of the adapter's own with `__brand: "Body"`, as the interface declares it; the harness
  finds bodies by that. Whatever else is in it is the adapter's affair, and it gets the same object back. The harness keeps them in pairs, today's
  body and the second adapter's, wherever a body stands in an argument or a result.
- **Mesh bodies.** A body that `isMeshBody` (`src/kernel/meshbody.ts`) recognises comes from an imported mesh file. It is
  plain data and no adapter's. Both adapters get it as it is and must accept it.
- **Failures.** It throws `KernelFailure` (`src/kernel/types.ts`) with the same operation, the same sentence and the same
  summary of the input. The app shows all three.
- **Methods outside the slice** do not have to exist. The harness stops such a call by itself, before the adapter sees it,
  with an error that names the method. It is reported even if the app catches it, and never answered by today's adapter.
- **Files.** Some tests run with a browser environment, which cannot load a module from outside the repository. Built
  files belong inside it, for example under `node_modules/.cache/`.

A method added to the slice later needs a rule in `RULES` (`tests/kernel-gate/compare.ts`). Without one the harness
refuses the call.

### What is compared

After every call, both adapters are also asked for the measures, the topology and the surfaces of every body it returned,
so a wrong body is found at the call that made it. Two results agree when:

- both succeed, or both fail with the same sentence and the same summary of the input;
- there are as many faces, edges and corners, in the same order;
- each has the same role in the same place: a face by its centre, its normal, its kind and its surface, an edge by its
  midpoint, a corner by its point;
- numbers agree within the golden files' tolerances (`TOLERANCES` in `src/ops/player.ts`): one part in a million, and
  0.0001 mm for a place;
- of a mesh, each face and each edge spans the same box within twice the tolerance it was asked with, each face's triangles
  face the same way with the same area, all together enclose the same volume, and their number is the same within a tenth.
  Both sides mesh with the same OCCT, so far fewer triangles mean a mesh coarser than was asked for.

A result that can't be read (numbers that are none, a triangle on a point that is not there, a missing field) is a
difference too, and never an error in the command that asked.

Counted and not required: how many numbers are the same bit for bit, and how many meshes have the same triangles.

### What it cannot see

- **Tests that start a kernel of their own** and do not use the one of `tests/support.ts`. Those that call
  only the slice's methods are listed under `OWN_KERNEL` in `tests/kernel-gate/left-out.ts`, as far as they start it in the
  tests' own process.
- **Other triangles for the same faces.** They are counted, not reported as a difference, as long as their number is about
  the same. So are other normals of a mesh.
- **A changed input.** Nothing checks that an operation leaves the bodies it was given as they were, except where a later
  call shows it.
- **Results within the tolerance that lead to another decision later.** The harness finds that at the later call.
- **What follows a call that only one adapter refused.** The body it would have made is missing, so later calls on it run
  on today's adapter only. Each is reported as such.
- **A test on its own.** The set was recorded with whole files. Tests of a file may share a runtime, and one run alone may
  call more than the list says.

One test of the set reads replicad's shape inside a body: "file.insert_step names each solid an assembly places after its
own entity" in `tests/step-import.test.ts`. It passes with both adapters, whose results it gets from today's, and fails
with the second one alone, whatever that is.

### That the harness works

**Today's adapter beside itself** gives no difference on the whole set, once as it is and once with memory disturbed
before every call. The second copy runs on an OCCT instance of its own, and its bodies are objects that say nothing of
what is behind them. Every number was the same bit for bit.

Each run passed all 2,406 tests of the set: 25,640 calls, 138 of them refused by both with the same sentence, 10,134
bodies and 9.9 million numbers compared, and 2,692 meshes with the same triangles.

**The second copy alone**, in today's place, passes the set but for the one test named above.

**Adapters that are wrong on purpose** are each caught (`tests/kernel-gate.test.ts`): two roles swapped between like faces
of a symmetric part, a number moved between two faces that share a role, a changed failure sentence, a measure outside the
tolerance, and another order of faces, edges or corners. The tests also cover a role on another surface with the same
centre, a failure where the other builds, a body too many or too few, a mesh with any one face turned over, one with
triangles missing, one off its body, one five times too coarse and one of no numbers, a result of another form, and a
method outside the slice. A review by an agent that had not seen the harness being written found that some of the wrong
meshes passed at first; the comparison of single faces came from it. The same was tried through the command above: an adapter that renames one
face after a fillet makes it exit with 1 and name the call and the face.

## The timing script

```
node --import tsx scripts/kernel/timing.ts [--second <file>]... [--runs <n>] [--json <file>]
```

It times the steps of the table of 2026-11-21
([remote runtime findings](plans/2026-11-21-remote-runtime-findings.md), "Timings of the WASM kernel and solver") as an
agent's commands: a 40 × 30 mm rectangle with a hole extruded, every edge filleted at 2 mm, the body tessellated at
0.01 mm, the extrude's distance changed. It also times loading and one call that does nothing. `--second` may be given
several times. Without it, only today's adapter runs.

- Each adapter has a process of its own, so that none profits from code another one warmed. Only one works at a time.
- The first run is cold. Ten warm ones follow, the adapters taking turns, so that a machine getting slower slows all of
  them. The medians count.
- An adapter loads once in a process, so a warm load is a load in a new process. A cold one cannot empty the operating
  system's file cache.
- It checks that all adapters built bodies of the same volume and meshes of the same size within 1%, and exits with 1 when
  they did not: their times would compare nothing.
- It prints the machine's load before and after, and says so when something else is running. It does not refuse to run.

The findings of November do not name the size of the hole. A radius of 5 mm gives exactly the mesh they record (4,848
vertices, 8,340 triangles), so the design is the same.

Today's adapter, and the same adapter given as a second one, on an Apple M5 Pro under Node 24.22 (warm medians, in ms):

| Step | Cold | Warm | The same adapter once more, warm |
|---|---|---|---|
| Load the module | 84.0 | 80.1 | −2.6% |
| Extrude | 37.5 | 5.7 | +4.2% |
| Fillet every edge | 117.0 | 67.5 | −1.2% |
| Tessellate at 0.01 mm | 49.7 | 36.7 | −1.9% |
| Amend the extrude | 79.7 | 71.7 | +0.8% |
| An empty call | 0.035 | 0.00015 | +0.1% |

**These are no baseline for the gate.** Other work ran on the machine, as the script said. They
show how much of a difference is noise: up to 4% here, against the 10% the gate allows. The extrude takes under 6 ms, so
it needs a quiet machine most; `--runs 50` makes it steadier. Half an hour later the same script gave times about 30%
lower for every step, on both sides alike: only numbers of one run can be compared.

The script prints each step altogether and the part of it inside the adapter. The gate's bound ("no step more than 10%
slower") applies to the step altogether, because that is what the table of November leads with. The TypeScript around the
adapter is 1 to 4 ms of it.

## The OCCT classes today's adapter uses

`bun scripts/kernel/occt-classes.ts` reads `src/kernel/`, the source of replicad (its source maps carry it) and the
declarations of the bindings, and writes two files:

- [kernel-gate-km0-occt-classes.md](kernel-gate-km0-occt-classes.md): 87 classes the adapter names, 24 that only the
  replicad functions it calls name, and 27 whose objects come back from calls on those. With each class stand the
  constructors and methods called.
- `scripts/kernel/occt-classes.cpp`: one function, `nuocad_occt_classes`, that makes each of those calls and is never
  called itself.

**It calls and does not only name,** because a class that is merely named links nothing: the linker takes code for the
functions a file refers to. The file compiles without an error against the headers of OCCT 8.0.1, the version today's
bindings are built from. Compiled with optimisation it refers to 583 functions of OCCT, and its classes lie in 20 of
OCCT's toolkits, STEP and hidden-line removal among them. That check was made once, by hand, with Apple's compiler. The
file was not linked, and not compiled with Emscripten: that is for the slice's piece of work.

**To link it:** compile it with the module's flags and give the object file to the linker directly. From a library it has to
be named (`-u nuocad_occt_classes`), because nothing refers to it. Then compare the module with it and without it.

What the list leaves out, and where it holds too much:

- **C++ of the bindings' own build.** The adapter and replicad call four classes that are not OCCT's
  (`ReplicadMeshExtractor`, `ReplicadEdgeMeshExtractor`, `ReplicadShapeCaster`, `ReplicadShapeHasher`). The package holds
  them compiled only, so what they use can't be read. OCCT's mesher and the calls that read a triangulation are added to
  the C++ file by hand for them.
- **What OCCT's classes need of each other** is not listed. The linker follows it.
- **What only the new kernel will use,** such as the binary writer `BinTools` for bodies as bytes.
- **Calls to parameters the bindings hold no class for.** They are listed at the end of the class list. JavaScript cannot
  make them.
- **Too much, a little.** The source does not say of which class an object is, so a method counts for every class that has
  one of its name. The size measured is therefore rather too large than too small.
- **Changes since.** The files are as of this branch. A change to the adapter does not write them again;
  `--check` says whether they are up to date.

## What was unclear in the plan

The plan was not changed. These are the points where it needed a reading:

1. **The slice's list** names `lumps` as a candidate and does not name `faceSurfaces`. The recorder says the opposite: see
   above.
2. **"Names every OCCT class"** ("The size projection") would add nothing to the module's size if taken by the word. The
   generated file calls them.
3. **"No step more than 10% slower"** (decision 4, what the gate must show) does not say whether the step or its share
   inside the adapter counts. The step is taken here, and both are printed.
4. **"Cold once"** cannot include reading the file from disk for the first time, which needs the system's cache emptied.
5. **The set's commit.** The set is taken at a commit of `main`, but two sessions and two tests had to be added to cover
   every method. They are on this branch, so the set runs from this pull request on.

## What it took

About one hour and ten minutes by the clock, on 2026-12-27 from 21:51 to about 23:00, by one agent working without a break,
and four minutes of a second one that reviewed the harness. That includes waiting for test runs, of which the full suite
takes 4 to 7 minutes and the frozen set beside itself under 2. The plan's tenth measurement (what the gate took) needs
this beside the hours of the slice. There was no build time.

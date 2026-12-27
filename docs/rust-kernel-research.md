# Findings: a Rust kernel for NuoCAD, by porting OpenCascade or by wrapping it

Written 2026-12-27 from `main` at `931f6cd2`, at the owner's request. Status: **findings**.

The owner's question was hypothetical: if OpenCascade (OCCT) were ported to Rust, with WebAssembly and derived
TypeScript interfaces as first-class targets, what could be fixed or enabled for NuoCAD and similar projects, what
could be broken up or integrated, what could be faster or more robust, and how could the API suit tool calls by
agents. Follow-up questions covered gaps in the kernel, Fornjot, and what the LGPL 2.1 allows.

The owner then chose a route (2026-12-27):

- Keep the original C++ OCCT, so that its bug fixes keep arriving.
- Wrap it in NuoCAD's own code, in this repository, with no third-party wrapper in between.
- Give it the best Rust and TypeScript API that can be built. That API does not mirror OCCT: it is high level, says
  what NuoCAD needs, and fills the gaps of the C++ with Rust code.
- Keep the option of replacing the C++ with a Rust port later.

The plan for that is [`plans/2026-12-27-occt-kernel-module.md`](plans/2026-12-27-occt-kernel-module.md).

**How this was made.** NuoCAD's code and docs were read at that commit. Three web research passes on 2026-12-27 read
primary sources (release notes, repositories, package files) on the toolchain, on existing wrappers and on OCCT
upstream; three READMEs were read directly afterwards. Nothing was built or benchmarked for this document. A figure
marked *published* was read from a published package or README on that day and not measured in this repository.

A review of this document on the same day found that it had missed upstream solidcraft's own Rust kernel, solidcore,
and the earlier research on its origin (`design.md`, "usd-brep: researched, not used for now"). The section "A Rust
port of an industrial kernel exists: solidcore" was added from upstream's checkout at the ledger pin `0b976da3bc24`.
"Crashes and retries" and "What a failure tells today" answer what the owner asked the same day.

## Summary

- **A line-by-line translation of OCCT to Rust would buy little.** The same algorithms fail on the same inputs, and
  Rust does not make floating-point geometry robust. The gains come from four design changes that OCCT cannot make in
  C++ without breaking its users: bodies as immutable values instead of pointers, history returned by every
  operation, the same bits on every platform, and failures as data instead of exceptions.
- **Most of the API gains need only a wrapper.** Generated TypeScript types, tool schemas, batches, structured
  errors and bodies named by ids come from a Rust layer over today's C++. Freedom from heap corruption, identical
  results everywhere and safe threads need the port. The table under "What needs the port" has each gain.
- **The wrapper's toolchain exists.** Rust's Emscripten target links C++ static libraries directly and uses native
  WebAssembly exceptions; one binding crate tests that target in its CI. Three public projects already put Rust or a
  purpose-built interface over OCCT and run in the browser. None is old or stable enough to depend on; all are
  permissively licensed and can be borrowed from.
- **A purpose-built module is not much smaller.** NuoCAD's current OCCT file is 4.85 MB compressed (*published*).
  Purpose-built wrappers lie between 3.0 and 4.6 MB. An earlier answer in this research blamed the generated
  bindings for the size; the published sizes do not support a large saving.
- **OCCT's history, cancelling and error reports are uneven.** Booleans give all three. Fillets, sweeps and lofts
  give partial history, ignore a cancel request and report little. A wrapper has to say per operation how much it
  knows.
- **OCCT orders some results by memory address.** Upstream confirms it in an open issue. A wrapper can hide it by
  ordering what it returns; it cannot remove it.
- **OCCT's vendor is building the same thing as a product.** On 2026-12-12 it published the interface, without the
  implementation, of a C interface with Rust and WebAssembly bindings, for non-commercial preview only. It confirms
  the shape and cannot be used. The same announcement names a CAD workspace with AI agents and a local MCP server.
- **A translation stays LGPL 2.1 for good.** The licence names translation into another language. A wrapper's own
  code can take any licence, as long as the module that contains OCCT stays a separately loaded, replaceable file.
- **Fornjot offers lessons and almost no code.** It ended after almost six years with no usable kernel.
- **A Rust port of an industrial kernel already exists, and it is not a port of OCCT.** solidcore, the kernel
  upstream solidcraft now builds on, is a Rust port of NVIDIA's SMLib under Apache-2.0, in safe Rust, built for plain
  WebAssembly. Its stated goals are the gains listed here for a port. How robust it is beside OCCT is not measured.
- **A crash need not stop the app.** Bodies kept as bytes outside the kernel let a fresh instance take over after a
  WebAssembly trap or a hang, and retry. That needs only the wrapper.
- **OCCT has real gaps** that NuoCAD already works around: rounds and shells that change a shape's structure,
  helical and mitred sweeps, surface filling, draft, results that are wrong without an error.

## Where NuoCAD stands

Measured in this repository at `931f6cd2`:

| What | Figure |
|---|---|
| The adapter, `src/kernel/replicad.ts`, the only file under `src/` that imports replicad (nine test files import it too, and seven call OCCT directly through `getOC()`) | 14,171 lines |
| Manual frees in it (`.delete()`) | 176 calls on 158 lines |
| The seam it implements, `GeometryKernel` in `src/kernel/types.ts` | 67 methods, and the optional `memoryBytes` |
| Functions and classes it imports from replicad | 21 |
| Distinct OCCT class names it calls directly, found by a pattern search (a lower bound) | about 90, in 39 OCCT packages |
| NuoCAD's own geometry beside it, written because OCCT could not do the job | 11 files in `src/kernel/` |

From `replicad-opencascadejs` 1.2.1 (OCCT 8.0.1), *measured* in `node_modules`: 302 bound classes, counted in its
TypeScript declarations (1.6 MB); `replicad_single.wasm` is 22.9 MB, 7.19 MB with gzip and 4.85 MB with brotli.

The stack is four layers, three of them maintained by hand: OCCT, its generated JavaScript bindings (Embind, the
Emscripten tool that exposes C++ classes to JavaScript), replicad, and NuoCAD's adapter.

What hurts today, each from the adapter or `TODOS.md`:

- **A trap condemns the kernel.** After a WebAssembly trap (an out-of-bounds access, a bad indirect call) the
  adapter refuses every later build (`refuseIfTrapped`), because the heap may be corrupt. `TODOS.md`: "One
  document's WebAssembly trap stops every document".
- **Some inputs never return.** OCCT does not return on a prism of 1e-162 mm, on 1e308 mm, on an infinite extrusion
  or a zero direction; the adapter refuses them up front. A boolean of two bodies twisted against each other hung for
  minutes in 5 of 33 pairs. The only way to stop a running call is to end the worker.
- **Wrong solids without an error.** Two bodies twisted about one axis give a wrong boolean result at every fuzzy
  value tried; `src/kernel/booleanCheck.ts` finds it from outside. A shell can leave a room solid;
  `src/kernel/shellSamples.ts` looks for it.
- **Names depend on position.** Faces and edges of a step are numbered in position order, so a difference in the
  last bits of a coordinate can rename them (`plans/2026-11-21-remote-runtime-findings.md`, "A native kernel").
- **A body is a pointer.** It lives in the WebAssembly heap and cannot cross a process boundary, which is why the
  kernel seam cannot be the process boundary (the same findings) and why the replay memo dies with the kernel
  (`design.md`, "Where the memo lives").
- **Handles leak.** OCCT temporaries are not freed on several error paths, and the `GeometryKernel` interface has no
  way to free a body.
- **The build binds only part of OCCT.** `src/ops/step.ts` writes STEP product data by editing OCCT's text, because
  no `StepBasic` product class is bound. `src/ops/stepAssembly.ts` reads the assembly structure itself, because no
  `STEPCAFControl_Reader` is bound. `src/mesh/step.ts` goes through STEP text, because no `BRep_Builder` is bound.
  IGES, normal projection and the modifier `surface.morph` needs are missing the same way.
- **Time.** Solid steps are kernel time (TypeScript adds 1 to 3 ms); sketch steps were TypeScript time when measured
  on 2026-11-21. Thicken of a surface revolved from a 3-point arc takes about 20 s.

## What a Rust port could change

A port only pays where it changes the design. Four changes carry nearly everything below.

1. **Bodies are immutable values.** Topology lives in arenas addressed by ids, with unchanged parts shared between
   versions. A step's result is a cheap snapshot: undo, a variant and an agent's "what if" cost almost nothing, and a
   body can be hashed, stored and sent.
2. **Every operation returns its history.** The type system forces each operation to say which input face, edge or
   vertex each output came from. An operation that cannot say so does not compile. Names then follow lineage, not
   position.
3. **The same bits everywhere.** WebAssembly arithmetic is deterministic. A kernel that avoids platform maths
   libraries and maps ordered by memory address gives identical results in the browser, on a server and natively.
4. **Failures are data.** An operation returns a typed error or a result. A failed operation cannot have written
   outside its own memory, so the instance stays usable.

### What could be fixed or enabled

- **One generated layer instead of three written by hand.** The Rust types are the single source of the TypeScript
  types, the JSON Schemas of the tools, the validators and the docs. Rust enums map onto the discriminated unions
  that `src/kernel/types.ts` writes by hand.
- **Runaway operations stop.** Loops count against a budget and say at which stage they ran out.
- **Bodies leave the kernel.** They can be cached across sessions, shared between workers and sent to a server.

### What could be broken up

- **The monolith into packages:** curve and surface maths, topology, one package per family of operations,
  tessellation, exchange. OCCT's viewer, its application framework and its own collection classes would not be
  ported.
- **STEP import into its own sandbox,** since it parses untrusted files.
- **Operations into visible stages.** A boolean becomes intersect, split, classify, keep and sew. A failure names
  the stage and the two faces; switching join to cut reuses the intersection.
- **Tolerance out of the shape.** OCCT stores a tolerance on every vertex, edge and face and widens it silently
  while healing. It becomes a requested input and a reported output.

### What could be integrated

- **The sketch solver and the plane geometry the UI shares** (`src/sketch/model.ts`, `modify.ts`, `profiles.ts`):
  one code base compiled into the kernel and into a small module for the UI thread.
- **Meshes and exact bodies** under one spatial index, so clearance and interference stop skipping mesh bodies.
- **Units and coordinate frames in the types.** A world point and a point in a component's frame become different
  types, in Rust and in the generated TypeScript.
- **Derivatives and guaranteed ranges.** With a generic number type the same code runs on numbers that carry
  derivatives or intervals: "how much does this clearance change per millimetre of that parameter". Speculative, and
  realistic only for planes, cylinders, cones and spheres.

### What could be faster

- **Rebuilds below the level of a step.** Pure functions over immutable inputs are cached by content hash per face;
  changing one radius recomputes and re-meshes only the faces around that edge.
- **Threads that are safe by construction.** Face-pair intersections and per-face tessellation are independent.
- **Variants that share data.**
- **Not sketches.** Their time was in TypeScript, not in the kernel.

### What could be more robust

- **Exact decisions where they are possible.** Wrong solids come from yes-or-no decisions made in rounded arithmetic
  that contradict each other. For analytic surfaces these can use exact or interval arithmetic, so the kernel knows
  when it is unsure and says where.
- **Validity in types:** a solid is closed and manifold by construction; an open body is another type.
- **OCCT as the test oracle** while porting, the way NuoCAD tests its solidcraft port against oracle values.

### An API shaped for tool calls by agents

- **One schema at every distance:** a command as data is the same as a kernel call, a worker message, a network
  request and an MCP tool.
- **Errors that carry the fix,** such as the largest radius that would work, and a query for the feasible range.
- **Dry runs and variants in one call,** returning the faces added, the volume change and the references that would
  break, without committing.
- **Answers sized for a context window:** a summary, a per-face table or full geometry; changes as diffs; stable
  ordering and rounding.
- **Provenance queries:** why a face exists and what depends on an edge.
- **A kernel in the agent's own sandbox** that starts in milliseconds and gives the result the user's browser will.

## What needs the port, and what a wrapper gives

A wrapper here means a Rust layer over the unchanged C++ OCCT, compiled into one WebAssembly module. The middle
column is corrected with what the research below found.

| Gain | A Rust layer over C++ OCCT | A port with a new design |
|---|---|---|
| Generated TypeScript types and JSON Schemas | Yes | Yes |
| Batches, dry runs, answers sized for an agent | Yes | Yes |
| No manual frees in TypeScript | Yes: bodies are ids in an arena the module owns | Yes |
| Any OCCT class reachable, not only the bound ones | Yes | Not applicable |
| Structured errors | Booleans: 41 typed alerts, 26 with the offending shape. Elsewhere a status enum, `IsDone()` or an exception | Yes |
| History of each operation | Complete for booleans and defeaturing; partial for fillets, shells, prisms, sweeps and lofts | Yes |
| Stopping a running operation | Booleans, meshing, shells by the join algorithm, STEP transfer. Fillets, chamfers, sweeps, lofts, prisms and revolves ignore it | Yes |
| Bodies that can be stored and sent | Yes, as bytes in OCCT's binary shape format; not as cheap shared versions | Yes |
| A panic or failure that leaves the instance usable | C++ exceptions and Rust panics, yes. A trap inside C++, no; a fresh instance can take over ("Crashes and retries" below) | Yes |
| The same bits on every platform | No. Run to run inside one WebAssembly build is likely but unproven | Yes |
| A much smaller file | No: about 3.0 to 4.6 MB compressed against 4.85 MB today | Unknown |
| Threads | Booleans and meshing have a parallel mode; whether it works with Rust on this target is unconfirmed | Yes |
| A native build of the same kernel for a server | Yes, the crate also builds natively | Yes |

### Crashes and retries

The owner asked on 2026-12-27 whether crashes of the C++ are handled gracefully, and whether the state can be saved
before a change so that the change can be retried.

- **Today.** A C++ exception is caught and the next build works (`design.md`, "Whether the kernel needs its own
  process at all"). A WebAssembly trap is contained and not recovered from: the adapter refuses every later build
  ("restart the process before building again"), and nothing restarts the kernel. The design is not lost, because it
  is the log, and the failed step lands nothing.
- **The same change crashes again in the same state,** because WebAssembly is deterministic. A fresh instance is not
  in the same state: its memory is laid out differently and nothing has leaked. Crashes that depend on memory
  addresses or on running out of memory can go away there.
- **What a wrapper can do.** Write every body once, when it is made, as bytes in OCCT's binary shape format, and
  keep the bytes outside the instance. After a trap, start a fresh instance from the compiled module, read back the
  bodies the next steps need, and retry: the same change once, then the operation's other ways, then a failed step
  with its reason. Ending the worker after a time limit becomes cheap in the same way, which stops the operations
  OCCT cannot cancel.
- **A copy of the whole WebAssembly memory,** taken before a change and put back after a trap, returns to exactly
  the state before, so the same change crashes again. It costs time and memory in proportion to the heap on every
  change. It adds nothing that the fresh instance does not give, and the plan leaves it out.
- **Not verified:** how long writing and reading a body takes, how large the bytes are, and whether a restored
  instance gives the same names. The plan's gate measures them.

### What a failure tells today

The owner asked on 2026-12-27 for good debug information in case something goes wrong.

- **A failure is three strings:** the operation, a detail and a summary of the input (`KernelFailure`,
  `src/kernel/types.ts`). The detail is OCCT's exception message where the bindings can read it
  (`getExceptionMessage`), else the JavaScript error's text (`explain`, `src/kernel/replicad.ts`).
- **A trap leaves its message only,** such as "unreachable". The adapter keeps that string and refuses later builds.
- **A trap's stack names no function.** *Measured* in `node_modules`: `replicad_single.wasm` and
  `replicad_multi.wasm` of `replicad-opencascadejs` 1.2.1 have no custom section, so no function names and no debug
  information.
- **Nothing records** which OCCT call failed, which attempts were made before it, or which build ran.
- **Nothing is sent anywhere:** "no telemetry, no analytics, no crash reports" (`plugins/nuocad/PRIVACY.md`).
- **What a wrapper can add** is in the plan, "Debug information": a debug record filled by every layer, a symbols
  file for every module, a checked build with sanitizers, a reproduction file, and tracing on request. None of it
  is verified by a build.

## Gaps in the kernel

Found in NuoCAD's own helpers and in `TODOS.md`, most valuable first. The plan orders what the Rust layer fills in
("What the Rust layer adds over OCCT"):

1. **Rounds and chamfers that change a shape's structure.** OCCT rounds an edge only while the round fits beside
   its neighbours and leaves out an edge it cannot round without a word. Full rounds and chamfered three-edge
   corners needed NuoCAD's own code. Curvature-continuous rounds are missing.
2. **Offsets and shells where faces vanish or collide.** NuoCAD's shell has about ten named refusals: a cone's tip,
   a wall as thick as a round's radius, crowded blind holes, a closed cavity, a modelled thread.
3. **Sweeps, helices and lofts.** NuoCAD builds its own walls for coils (`helix.ts`), twisted sweeps (`twist.ts`)
   and mitred corners (`mitre.ts`). OCCT's helical pipe is a few micrometres off and its booleans fail on it; its
   mitres leave invalid solids. Guide rails, scale laws and lofts that meet neighbours smoothly are missing.
4. **Surface filling, fairing and matching.** OCCT's fill leaves a one-edge rim by millimetres and dips on a square
   loop (`heightFill.ts`, `fair.ts`, `matchSide.ts`). Results that are exactly a plane or a cone come back as
   free-form surfaces.
5. **Draft and local face edits.** OCCT's draft fails without saying where (`taperclose.ts`). No general way to
   move or resize a face and re-trim its neighbours was found, which is the only way to edit an imported part.
6. **Operations that check their own result** (`booleanCheck.ts`, `shellSamples.ts`).
7. **Repair of imported files that reports what it changed.** The STEP reader can heal a body into another face
   count, and the face colours are lost.
8. **Meshes as full bodies.** Distance is measured between exact solids only; mesh repair, reduction and fitting
   primitives to a mesh are unported.
9. **Queries for checking a design.** Volume integration takes about 10 s per face on some sweeps; midsurfaces and
   silhouettes are open.
10. **Constraint solving.** OCCT has none. planegcs is a second module and runs out of memory far below its entity
    limit.

Not hit yet, from general knowledge of OCCT against commercial kernels and not checked against the OCCT 8 source:
recognising features on imported bodies, minimum wall thickness, undercuts and tool reach, sheet-metal unfolding,
lattice and implicit bodies, exchange formats (3MF, USD, Parasolid, ACIS), operations that know about patterns.

**Not gaps of the kernel** but of the build in use: IGES, normal projection, the modifier `surface.morph` needs,
curvature-continuous filling (it throws in this build), and the STEP and mesh detours listed under "Where NuoCAD
stands". A module NuoCAD builds itself lifts all of them.

**Where the helpers came from.** The helpers of items 3 to 5 are plain arithmetic ported from solidcraft's Rust
(`crates/kernel-solidcore`, its adapter over solidcore; MIT or Apache-2.0, taken under MIT). A kernel written in Rust
could link the originals, which brings solidcore with them ("A Rust port of an industrial kernel exists" below).

## Fornjot and other Rust kernels

Fornjot was a kernel written from scratch in Rust by one author. Read on 2026-12-27:

- It ended on 2026-06-19 after almost six years; the repository is archived.
- Its README says it is usable only for very simple models and "unsuited for real-world use cases". The main code
  had not been developed for over a year.
- The licence is Zero-Clause BSD, without conditions. There is little to take.
- The author estimated "another 2-3 years to put the foundation in place". He names a muddled scope (a generic
  kernel, not a focused tool), prototyping too late, and selling sponsors "a dream" in place of a product.
- Its site recommends next.BREP.io, whose licence asks for copyright assignment of modifications
  (`cad-landscape.md` lists it under "ideas only").

For a port, the lesson is scale. A port has what Fornjot lacked: a reference implementation, an oracle to test
against, and an app that sets the scope. None of that shrinks the work.

Other Rust kernels, *published* state on 2026-12-27:

| Kernel | Licence | State |
|---|---|---|
| truck | Apache-2.0 | Last release 0.6.0 on 2024-09-20; the main branch is active with one main author. Unreleased work lists "Fillet for a single edge". Booleans still fail on some inputs ("Some coplanar configurations still return `None`"). solidcraft built on it (`cad-landscape.md`) and has since replaced it with solidcore |
| solidcore | Apache-2.0 | A Rust port of NVIDIA's SMLib, in safe Rust, and the kernel of upstream solidcraft today. The next section has it |
| vcad | Apache-2.0 | Its README claims booleans, fillets, chamfers, shell, sweep, loft and STEP. One author; the product is now a Mac app and the web editor is retired. Robustness against OCCT is unknown |
| brepkit | AGPL-3.0 from 3.0.0 | Not usable (`design.md`, "No AGPL dependencies") |

## A Rust port of an industrial kernel exists: solidcore

The owner's question was what a port of a C++ kernel to Rust could give. One has been made, of another kernel.

**Where it comes from.** `design.md` ("usd-brep: researched, not used for now", 2026-10-13) looked at SMLib, the
NURBS B-rep kernel that NVIDIA published under Apache-2.0 in its usd-brep repository: about 970,000 lines of C++ with
a C-style API. Its answer to "as the kernel" was no, first of all because there is no WebAssembly build: "Adopting it
means an Emscripten port of ~970k lines and giving up replicad."

**What exists now,** read in upstream solidcraft's checkout at the ledger pin `0b976da3bc24` (2026-12-25):

- **solidcore** (`solidcore/` in solidcraft's repository, mirrored to `tangency-labs/solidcore`) is "a
  boundary-representation (B-rep) solid modeling kernel in safe Rust", "based on NVIDIA's SMLib". Its `NOTICE` calls
  it "a Rust port (a derivative work) of the SMLib and SM_API components of USD BRep", at v1.0.1. Licence:
  Apache-2.0.
- **Scope:** NURBS mathematics, B-rep topology, intersections, booleans, fillets and chamfers, offset and shell,
  sweeps and skins, primitives, healing and stitching, mass properties, with crates for STEP, tessellation and
  hidden lines. SMLib's OCCT translators, its USD integration and its Python bindings are out of scope.
- **Size:** 3,140 Rust files with 3.19 million lines, 2.61 million of them outside test files (*measured* with
  `wc`).
- **Stated goals:** "no `unsafe` in the kernel, no panics on bad input, deterministic results, no global state (one
  `Kernel` per thread), builds for `wasm32-unknown-unknown`, and exact or certified geometry".
- **Stated status:** "Every SMLib kernel module has a Rust counterpart", and "Integration remains in progress:
  deferred paths still limit coverage. The API is experimental (0.0.x)."
- **It is solidcraft's kernel.** NuoCAD's changelog recorded at the pin `54dafd85` that "solidcore, upstream's Rust
  port of NVIDIA's SMLib, is now the kernel on `main`". truck is no longer a dependency of upstream's kernel crate.
- **Upstream's kernel interface** (`crates/kernel-api`, 17,861 lines) is a contract crate: one `Backend` trait in
  families, the operations it covers, their inputs, and one typed error that every adapter maps its kernel's
  failures into. A router picks the adapter for each operation, and a build's kernels are chosen at compile time. It
  grew out of the boundary that `solidcraft-investigation.md` §8 ("Kernel boundary") described: an opaque body, no
  kernel type in the public API, panics caught into a typed error.

What follows from it:

- **Those goals are the gains this document lists for a port:** no undefined behaviour, no panics, the same
  results every time, no global state, a plain WebAssembly target without Emscripten.
- **The first reason of the 2026-10-13 answer is gone for the port:** it builds for WebAssembly. The other reasons
  stand until measured. `design.md` cites SMLib's own list of known issues: area and volume errors of up to about
  1.4% at default accuracy on faces trimmed by circles, and healing that reports success when it did nothing.
  Whether the port inherits them was not checked.
- **The licence is the opposite of OCCT's case.** A translation of OCCT stays LGPL 2.1. solidcore is Apache-2.0
  and may be linked into NuoCAD's own module.
- **NuoCAD's gap fillers came from there.** `twist.ts`, `mitre.ts`, `fair.ts`, `heightFill.ts`, `matchSide.ts` and
  `spacePath.ts` name files of `crates/kernel-solidcore` as their origin.
- **A later Rust kernel behind NuoCAD's API need not be a port of OCCT.** solidcore behind the same API, one family
  at a time, is the other candidate.
- **It does not change the choice for now.** NuoCAD's recorded sessions were made on OCCT, STEP exchange and three
  decades of fixes come with it, and solidcore calls its own API experimental. `solidcraft-investigation.md` §17
  ("Build versus wrap") decided against wrapping upstream's engine. Using its kernel library behind NuoCAD's own API
  is a different thing and was not looked at there.

## What the LGPL 2.1 allows

A reading of the texts in `licenses/LGPL-2.1.txt` and `licenses/OCCT-LGPL-exception.txt`. This is not legal advice.

| What you do | Allowed | Condition |
|---|---|---|
| Run OCCT on your own server | Yes | None. Running is unrestricted and there is no network clause |
| Ship OCCT unchanged to a browser or a desktop app | Yes | The licence text, a notice, and the source of the exact build |
| Change OCCT and ship it | Yes | The changed library stays LGPL 2.1, at no charge, with changed files marked and dated |
| Ship code under other terms together with it | Yes | The user must be able to swap in a modified library, and your terms must allow modification for their own use and reverse engineering to debug it (section 6) |
| Sell the product and keep your own code under your own terms | Yes | None |
| Relicense OCCT, or anything derived from it | No | Only the copyright holders can grant other terms |
| Merge it with closed code into one binary with no way to relink | No | Your part would have to be supplied as source or object files |
| Forbid users to modify or debug the library part | No | |

OCCT's exception lets compiled code that takes in material from OCCT's header files be distributed under terms of
your choice, with a prominent notice.

Upstream's own wording, read on 2026-12-27: "GNU Lesser General Public License version 2.1 as published by the Free
Software Foundation, with a special exception". No "or later" appears, so it is 2.1 only. The README adds that OCCT
"may be used under the terms of the Open CASCADE commercial license or a contractual agreement". Contributors sign an
agreement that gives OPEN CASCADE SAS joint ownership, so the company can grant other terms.

**For a Rust port:**

- **A translation is LGPL for good.** Section 0 defines a work based on the library as one "translated
  straightforwardly into another language".
- **The method decides the licence.** Translating the source, by hand or with a model, makes a derived work.
  Writing from published papers, with OCCT only run as an oracle, does not, because running the library is
  unrestricted. Work by a person or a model that has read the source is a grey area and is safest treated as derived.
- **Rust's linking works against section 6.** Rust links statically and copies generic code into the caller, and
  the header-file exception may not cover that. The safe shape is a separately loaded module with a data-only
  interface.

**For a wrapper:**

- The Rust layer and the C++ shim are NuoCAD's own code and can take any licence, where they are written against
  OCCT's API. Four classes the current build ships are C++ of `replicad-opencascadejs` itself, which is LGPL 2.1
  only: `ReplicadShapeHasher`, `ReplicadShapeCaster` and the two mesh extractors behind `.mesh()`. A translation of
  those stays LGPL; writing them anew from OCCT's API does not. Linked with OCCT into one
  WebAssembly file, that file is distributed under section 6: it stays a separately loaded, replaceable file, and
  what a user needs to rebuild it with a changed OCCT is available (the source of NuoCAD's part, or its object
  files).
- Two public wrappers do exactly this: their own code is MIT or Apache-2.0, the built module LGPL 2.1 with the
  exception.
- **One thing is new for NuoCAD.** Today NuoCAD's own code is JavaScript. `NOTICE` says that the app "bundles their
  JavaScript bindings in the worker and loads separate WebAssembly files", and that "NuoCAD's licence does not
  restrict" the right to modify the libraries and to reverse engineer for debugging. So NuoCAD's code already shares
  a bundle with the libraries' JavaScript bindings. New is NuoCAD's own compiled code, under the Business Source
  License, inside the same WebAssembly file as OCCT. Section 6 allows that under terms that permit
  modification for the user's own use and reverse engineering to debug it. Whether NuoCAD's licence, with the
  permission `NOTICE` already gives, meets that for every recipient is a question for a lawyer; it is the plan's
  first open decision.
- NuoCAD's other obligations (`deploy.md`, `licenses/sources.txt`) carry over unchanged in kind: the sources named
  change from replicad's build to NuoCAD's own.

## The toolchain for a wrapper

Read on 2026-12-27. Versions that day: Rust 1.101.0, Emscripten 7.0.5, wasm-bindgen 0.2.131, wasi-sdk 35.

| Question | Finding |
|---|---|
| Which Rust target | `wasm32-unknown-emscripten`: tier 2 with the full standard library; it needs Emscripten 4.0.0 or newer. rustc links by calling `emcc`, so C++ static libraries built with `em++` go in as ordinary archives |
| Exceptions | Native WebAssembly exceptions are the default since Rust 1.93 and the only mode since 1.98. C++ objects must be compiled with `-fwasm-exceptions`. Both toolchains still emit the older instruction set, which every current engine runs |
| Panics | `panic=unwind` is the target's default, so `catch_unwind` works for Rust panics on stable |
| C++ exceptions and Rust | A C++ exception must not reach Rust: unwinding into Rust through `extern "C"` is undefined behaviour. Every shim function catches everything |
| Matching versions | "Emscripten offers many different ABIs even for a single version… If the ABIs do not match, your code may exhibit undefined behaviour." Which Emscripten each Rust release was built with is unconfirmed; the documented safe route is building the standard library oneself, which needs nightly |
| `wasm32-unknown-unknown` | "There is no C/C++ toolchain for this target." One wrapper works around it with wasi-sdk's compiler |
| `wasm32-wasip1` and wasi-sdk | C++ exceptions exist since wasi-sdk 33 (2026-04-30), are off by default, need three flags and have a known problem with link-time optimisation |
| Binding crates | `cxx` 1.0.206 tests Emscripten in its CI since 2025-09-09; one open issue concerns C++ standard headers during the build. `bindgen` with a hand-written `extern "C"` shim works. `autocxx` was archived by Google on 2026-09-15 |
| wasm-bindgen on Emscripten | Released as `--target emscripten` since 0.2.115 (2026-03-27) and still marked experimental |
| TypeScript and JSON Schema from Rust types | `ts-rs` 12.0.1 writes unions that follow serde's tagging; `schemars` 1.2.3 writes JSON Schema 2020-12. `specta` is at a release candidate; `typeshare` handles only one tagging style |
| Bytes between Rust and TypeScript | Self-describing formats reuse the `ts-rs` types: JSON, MessagePack (`rmp-serde` with `msgpackr`), CBOR. No measurement across a WebAssembly boundary was found |
| Threads | They need cross-origin isolation and `-pthread` on every object. Whether Rust's prebuilt standard library works with them on this target is unconfirmed |
| Memory above 4 GB | Engines support it (Chrome 133, Firefox 134, Safari 27.3); Rust's 64-bit Emscripten target is tier 3 |
| Splitting a module | Emscripten's module splitting is "experimental" and loads synchronously. Dynamic linking: "static linking should still be preferred" |
| Bun | Not a listed Emscripten environment; Emscripten's CI tests it at one pinned version. NuoCAD already loads an Emscripten module under Bun |
| Component Model | Not practical: browsers do not run components, and Emscripten does not support them |

The realistic choice is Emscripten. It is also what NuoCAD's current OCCT file is built with.

## Existing wrappers

*Published* state on 2026-12-27. Sizes are the published `.wasm` file: raw, with gzip, with brotli.

| Project | Licence of its own code | OCCT | How it binds | WebAssembly | Size | Bodies, errors, history |
|---|---|---|---|---|---|---|
| cadrum | MIT | 8.0.2, prebuilt static | `cxx` over one hand-written shim (`ffi.cpp`, 95 KB) | One module for `wasm32-unknown-unknown`; the C++ built with wasi-sdk's compiler in the project's Docker image; then wasm-bindgen | Its demo: 12.09 / 4.31 / 3.05 MB | Rust values freed on drop; `Result` with an error enum; `iter_history` gives face pairs for the last operation only; ids are memory addresses. No TypeScript types. One maintainer, 45 releases since March 2026 |
| bherbruck/occt-rs | MIT or Apache-2.0 | 8.0.1 | A hand-written C interface with numeric handles | Rust on `wasm32-unknown-unknown` calling a separate Emscripten module | "about 24 MB, or 7.2 MB gzipped" | Operations return a shape with its history. A contract crate without FFI, a backend crate and a conformance test crate, so that the backend can be changed. Two commits (November 2026), one author |
| occt-wasm | MIT or Apache-2.0 | 8.0.1, the author's fork | A C++ facade bound with Embind, generated from a method list by a Rust tool | Emscripten, single-threaded | 21.5 / 6.85 / 4.64 MB | Bodies are numeric ids in an arena ("You do not call `.delete()` by hand"); thrown errors with a code; `*WithHistory` methods. TypeScript, not Rust. One maintainer |
| opencascade-rs | LGPL 2.1 | 7.8.1 | `cxx` over a hand-written header | None documented | | Values freed on drop. Its wrapper is LGPL, so it can be linked but not copied |
| Chili3d's `cpp/` | LGPL 3.0 | 8.0.1 | A hand-written Embind wrapper, 12 files, 337 KB | Emscripten, `-Oz -flto`, exception catching off | 10.68 / 4.57 / 3.48 MB | Result structs `{shape, isOk, error}` with ancestor pairs. Ideas only: the app around it is AGPL (`design.md`, "The 2D sketcher: build in phases, never fork Chili3d") |
| replicad-opencascadejs 1.2.1 | LGPL 2.1 | 8.0.1 | Generated Embind bindings for 302 classes | Emscripten, `-fwasm-exceptions -msimd128 -O3` | 22.9 / 7.19 / 4.85 MB | Embind objects freed by hand. In use today |

brepjs (Apache-2.0) has the nearest kernel interface in TypeScript: `KernelAdapter`, 15 sub-interfaces with about 164
methods, kernels registered by id, and a lint rule that forbids calling a raw handle outside `src/kernel/`.

What to take, as ideas and as code under their permissive licences: the crate layout of occt-rs (a contract, a
backend, conformance tests), cadrum's shim as a collection of OCCT recipes, occt-wasm's arena of ids. What not to
do: depend on any of them. Each has one maintainer, and the two closest are weeks old or change with every release.
The owner ruled a third-party wrapper out on 2026-12-27. All of them also mirror OCCT's operations; none says what an
application needs, which is the API the owner asked for.

## OCCT upstream

Read on 2026-12-27, against tag `V8_0_2` unless stated.

**Releases.** 8.0.0 on 2026-05-07, a hot patch 8.0.0p1 on 2026-06-17, 8.0.1 on 2026-07-30, 8.0.2 on 2026-11-22.
8.0.2 holds "selected fixes from the development branch after 8.0.1" and says that "public C++ interfaces and class
layouts of 8.0.1 are preserved". The only stated cadence is "maintenance releases occur once per quarter". The
milestone "Release 8.1" is due 2027-01-15. There is no long-lived branch for 8.0: a maintenance release is assembled
on a temporary branch and tagged.

**Building with Emscripten.** It is a listed platform ("Emscripten SDK 3.0 or newer") without documented steps and
without a CI job upstream. A helper script builds static libraries. All seven module switches can be turned off, but
the STEP toolkit needs the document framework, which in turn needs visualization toolkits. The core builds without
third-party libraries. OCCT cannot be built without exceptions, and its signal macros use `setjmp` on every compiler
but Microsoft's.

**History.** The documentation says "All topological API algorithms support the history". By algorithm:

| Algorithm | History |
|---|---|
| Booleans, splitter, defeaturing, unifying faces | Generated, modified and deleted |
| Fillet and chamfer | Deleted is wrong for edges and vertices through 8.0.2; the fix was merged upstream on 2026-12-19 |
| Offset and shell | Complete for the join algorithm; the simple algorithm never reports a deletion |
| Prism | Generated and deleted; no modified |
| Pipe shell, loft through sections | Generated only, plus the first and last shape |
| Sewing, shape healing | No common interface; through a separate reshaping context |

**Cancelling.** A progress indicator can ask for a break. Honoured: booleans and defeaturing, meshing, offsets by the
join algorithm, STEP transfer, shape files. Ignored: fillet, chamfer, loft, pipe, prism, revolve. Reading a STEP file
from disk takes no progress argument.

**Errors.** Booleans report through 41 alert classes, 26 of which carry the offending shape (a self-interfering
shape, an edge that is too small, a failed intersection). Other algorithms have a status enum of their own, or
`IsDone()`, or throw.

**Parallel modes.** Booleans and meshing have one, off by default, on OCCT's own thread pool or TBB. OCCT sets no
thread flag for Emscripten. No upstream statement was found on whether parallel results equal serial ones.

**Determinism.** A shape's hash is its memory address, so the order of a plain map follows the heap. Upstream's open
issue 1600 says the order "is decided by where the allocator put the shapes… differs between processes". A fix that
is to "keep offset results repeatable" was merged on 2026-12-20. There is no guarantee.

**Shapes as bytes.** `BinTools::Write` writes a shape with or without its triangulation. The format has four
versions, unchanged since 7.6.0; no long-term promise was found.

**BRepGraph,** new in 8.0, is a graph over shapes with typed ids. Its documentation says "Do not persist NodeId,
RefId, or RepId as durable external identifiers", and the hot patch already changed it. It is not something to build
on yet.

## Upstream's own answer: CascadeGeometryLight

On 2026-12-12 the vendor (it now signs as OCCT3D) published `Open-Cascade-SAS/Cascade-Geometry-Light`. Read
directly on 2026-12-27:

- It is "one steady C11 interface for CAD geometry, topology, modeling, exchange, and visualization - generated for
  ten languages", among them Rust and WebAssembly with TypeScript: 864 operations in 18 modules.
- Its design is the one this research arrives at: status codes and no exception across the boundary, "a single
  `Graph` handle" with faces and edges as "compact value IDs rather than heap objects", batched queries, immutable
  revisions, content hashing. It also lists a 2D sketch solver, hidden lines and feature recognition.
- The repository "contains interface files only and does not include compiled binaries or implementation source
  code". The product "is available to a limited number of organizations".
- The terms: "solely for non-commercial preview, API evaluation, and feedback. They may not be modified,
  redistributed, or used in production or commercial environments without proper licensing."
- The same page lists a C++ kernel "CascadeGeometry" (release pending) and "CascadeWorkspace", a "self-hosted CAD
  workspace with AI agents and local MCP server" (release pending).

What follows from it:

- **The shape is confirmed** by the people who know OCCT best.
- **It cannot be used or copied.** The files may not be modified or redistributed, and there is no binary.
- **The open-source OCCT may get less of the vendor's attention,** or the new kernel may become where fixes land
  first. That is a risk for any plan that relies on upstream's bug fixes, and it is not known.
- **CascadeWorkspace is a competitor** to NuoCAD's app. `cad-landscape.md` has it only as a note under "Kernels:
  OCCT, truck, Fornjot" that points here.

## What this means

- **Wrap now.** The gains that need only a wrapper are the ones NuoCAD feels daily: three hand-written layers,
  manual frees, classes that are not bound, errors without data, a kernel that cannot be stopped.
- **Make the API NuoCAD's, not OCCT's.** `GeometryKernel` already says what NuoCAD needs: profiles on frames,
  roles for faces and edges, refusals by name. Its 67 methods and the logic behind them are the starting point of the
  Rust API. The geometry NuoCAD wrote because OCCT has a gap (11 files, most of them ported from solidcraft's Rust)
  belongs in Rust beside it.
- **Put the seam where a port can take over.** All use of OCCT sits in one crate behind functions that carry no
  OCCT type. A later Rust implementation replaces one family of those functions at a time and is checked against the
  C++ one. It may be a port of OCCT's code, or solidcore behind the same API.
- **Recover from crashes in the wrapper.** Bodies kept as bytes outside the instance make a restart cheap and a
  retry possible.
- **Keep OCCT pinned and free of NuoCAD's own patches,** so that a new upstream release is a version bump and a test
  run. Today's build is not unmodified: opencascade.js applies nine patch scripts (`src/patches/patch_*.py` at its
  pinned commit `341fa789`), among them `patch_offset_mapsf_order.py` and `patch_geom2dgcc_tancengeo_index.py`,
  whose names say that they change results. A build of NuoCAD's own carries those that do until upstream has them.
- **Decide the port's method before its first line,** because the method decides its licence.
- **Do not expect a smaller download or identical bits from the wrapper.**

## Not measured, not verified

- Nothing was built. Whether Rust, the C++ shim and OCCT link into one module with today's stable toolchains, how
  large it is, how long a call takes and whether results equal the current build's are the plan's first step.
- The sizes, versions, dates and quotations in "The toolchain", "Existing wrappers" and "OCCT upstream" come from
  research passes that read the sources through summarising tools. The READMEs of CascadeGeometryLight, occt-rs and
  cadrum were read directly; the rest was not re-read.
- Which Emscripten version each Rust release's standard library was built with.
- Whether OCCT's parallel modes work, and give the same results, in a WebAssembly build with Rust in it.
- Whether results inside one WebAssembly build repeat exactly when the same operations run in another order or
  after other allocations.
- Whether the instance is in a clean state after an operation was cancelled.
- The gaps listed as "not hit yet" under "Gaps in the kernel".
- Whether a rewrite by a model that has seen OCCT's source is a derived work.
- What CascadeGeometryLight costs, who may have it, and what it means for the open-source OCCT.
- How robust solidcore is beside OCCT on NuoCAD's recorded sessions, how large it is as WebAssembly, and whether
  SMLib's known issues carry over to the port.
- What each of the nine patch scripts of today's OCCT build changes: their names were read, their contents were not.
- Everything under "Crashes and retries".

## Sources

NuoCAD, at `931f6cd2`: `src/kernel/` (the adapter, the seam and the helpers), `src/ops/step.ts`,
`src/ops/stepAssembly.ts`, `src/mesh/step.ts`, `src/runtime/load.ts`, `TODOS.md`, `design.md`, `cad-landscape.md`,
`plans/2026-11-21-remote-runtime-findings.md`, `solidcraft-investigation.md`, `licenses/`, `NOTICE`, `deploy.md`.

Upstream solidcraft, a local checkout at the ledger pin `0b976da3bc24`: `solidcore/README.md`, `solidcore/NOTICE`,
`ATTRIBUTION.md`, `CONTRIBUTING.md`, `crates/kernel-api/src/lib.rs`, `crates/kernel/Cargo.toml`.

The patches of today's OCCT build:
<https://github.com/taucad/opencascade.js/tree/341fa789f49ce73db76a0209d89ae518cc64a52d/src/patches>.

Rust and Emscripten:

- <https://doc.rust-lang.org/nightly/rustc/platform-support/wasm-unknown-emscripten.html>
- <https://doc.rust-lang.org/nightly/rustc/platform-support/wasm32-unknown-unknown.html>
- <https://github.com/rust-lang/rust/blob/main/RELEASES.md>
- <https://doc.rust-lang.org/nightly/reference/panic.html>
- <https://webassembly.org/features/>
- <https://github.com/WebAssembly/wasi-sdk/blob/main/CppExceptions.md>
- <https://github.com/dtolnay/cxx/pull/1632>, <https://github.com/dtolnay/cxx/issues/1710>
- <https://github.com/rust-lang/cc-rs/pull/1714>, <https://github.com/rust-lang/rust-bindgen/issues/1941>
- <https://github.com/wasm-bindgen/wasm-bindgen/blob/main/guide/src/reference/emscripten.md>
- <https://github.com/emscripten-core/emscripten/issues/21996>

Wrappers and kernels:

- <https://github.com/lzpel/cadrum>
- <https://github.com/bherbruck/occt-rs>
- <https://github.com/andymai/occt-wasm>, <https://github.com/andymai/brepjs/tree/main/src/kernel>
- <https://github.com/bschwind/opencascade-rs>
- <https://github.com/xiangechen/chili3d/tree/main/cpp>
- <https://github.com/sgenoud/replicad/tree/main/packages/replicad-opencascadejs>
- <https://github.com/taucad/opencascade.js>
- <https://github.com/ricosjp/truck>
- <https://github.com/hannobraun/fornjot>, <https://www.fornjot.app/blog/shutting-down-fornjot/>

OCCT:

- <https://github.com/Open-Cascade-SAS/OCCT/releases>, tag `V8_0_2`: `dox/introduction/introduction.md`,
  `dox/upgrade/upgrade.md`, `dox/user_guides/modeling_algos/modeling_algos.md`, `adm/scripts/wasm_build.sh`,
  `adm/cmake/occt_defs_flags.cmake`, `src/ModelingData/TKBRep/BRepGraph/README.md`, `.github/CLA.md`
- Issues 1036 (fillet history), 1600 (order by memory address), 439 (the WebGL sample) in
  <https://github.com/Open-Cascade-SAS/OCCT/issues>
- <https://github.com/Open-Cascade-SAS/Cascade-Geometry-Light>

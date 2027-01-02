# Plan: NuoCAD's own kernel module, OpenCascade behind a Rust and TypeScript API

Written 2026-12-27 from `main` at `931f6cd2`, at the owner's request ("plan the tightly wrapped C++ OCCT variant to
be implemented in this repo with the option to later replace the C++ version with a Rust port. But for now we want
the best possible Rust and TypeScript API with the original C++ to benefit from bugfixes there"; and, the same
day, "I meant no third part wrapper. the api should actually not tightly represent OCCT, but be more high level and
represent what NuoCAD needs and fill in the gaps to the C++ with Rust code"). Status: **the two gates are
started** (2026-12-27). Nothing is built yet. The owner answered the open decisions on the day the plan was
written ("What the owner answered on the open decisions"), first with "not now", and gave the word to start later
the same day. Step KM0 (the kernel's gate) and step KS0 (the sketch solver's gate) run side by side, and every
later step waits for its gate's go ("Steps", "What runs side by side"). Every numbered decision is answered; of
the points kept for the day the work starts, three are answered and three apply as the plan proposed them
("Asked on the day the work started"). The counts of NuoCAD's own code were taken again at `c7d1004c`; they move
with `main`, which added seven methods to `GeometryKernel` on that one day.

Revised the same day, six times: after a review found gaps in crash recovery, in the gate and in the licence's
timing; after an earlier research session on OCCT itself (2026-12-23), whose notes are not on `main`, was read;
after the owner decided that the sketch solver comes under the same API and, with a measurement in hand, that
upstream's Rust solver is used for it directly ("The sketch solver"); after a recheck of the revised plan, which
added the question of what a solver change does to designs that exist (decision 11); and after a review of the
plan with the owner's answers in it, which found these written less exactly than a record needs: how far the
kernel's licence reaches, what a crash does without recovery, in which order the tests move, and how each of the
two gates is measured; and after the owner answered three of the points kept for the day the work starts, and
started it.

**State on 2026-12-28:** both gates have their go. Step KM1 (the API) is built: [`../kernel-api.md`](../kernel-api.md) is
its result, and says how each point this plan left to it was decided. Where the two differ, that document holds. No module
is published. **State on 2026-12-29:** step KM2 (the operations) is built, all six families: solids and reads
([`../kernel-km2-solids.md`](../kernel-km2-solids.md)), rounds and walls
([`../kernel-km2-rounds.md`](../kernel-km2-rounds.md)), sweeps
([`../kernel-km2-sweeps.md`](../kernel-km2-sweeps.md)), surfaces
([`../kernel-km2-surfaces.md`](../kernel-km2-surfaces.md)), and exchange (STEP files and solids from meshes) with sections
and outlines ([`../kernel-km2-exchange-sections.md`](../kernel-km2-exchange-sections.md)). Step KM3 (the switch) is built too:
the app, the tests and the package run on the module ([`../kernel-km3-switch.md`](../kernel-km3-switch.md)).
**State on 2026-12-31:** step KM4 (removing replicad) is built ("KM4 as built", below).
**State on 2027-01-01:** step KM7 (the app on the new API) is built ("KM7 in more detail", "As built"), and so is step KM5
(following OCCT's releases): `scripts/occt-bump.sh`, and the first move of the pin, from 8.0.1 to 8.0.2 ("Following OCCT").

The research behind it is [`../rust-kernel-research.md`](../rust-kernel-research.md).

## What the owner decided with the request (2026-12-27)

1. **The original C++ OpenCascade (OCCT) stays,** so that upstream's bug fixes arrive with a version bump.
2. **NuoCAD wraps it itself, in this repository.** No third-party wrapper sits in between: not replicad, not
   opencascade.js, not one of the Rust wrappers the research found.
3. **The API does not mirror OCCT.** It is high level and says what NuoCAD needs. Where the C++ has a gap, Rust code
   fills it.
4. **Rust and TypeScript are both first-class.** The Rust API is the source; the TypeScript API is generated from
   it.
5. **The C++ can be replaced later** by a Rust kernel, without changing the API.
6. **Today's `GeometryKernel` interface may change** where that serves both sides: NuoCAD as the user, and the
   kernel with its API layers and the gaps it fills ("feel free to modify todays GeometryKernel interface").
7. **Good debug information when something goes wrong** ("we also should aim for good debug information in case
   something goes wrong"). The section "Debug information" says what that is.
8. **One API for solids and for sketches** ("use one api, wrap PlaneGCS's C++ ourselves, polyfill with rust what we
   need for the optimal api, then later replace everything with rust"). The sketch solver comes under the same API,
   Rust fills what the solver lacks, and in the end the solver is Rust as well.
9. **The sketch solver is upstream's Rust solver, used directly** ("use upstreams rust sketch solver directly in
   rust"). The owner decided this after upstream's solver had been measured as WebAssembly, in place of wrapping
   PlaneGCS's C++ first. PlaneGCS's C++ is not built in this repository.
10. **The kernel and the sketch solver may stay separate files** behind the one API ("having occt kernel and sketch
    solver separated is ok").

## What the owner answered on the open decisions (2026-12-27)

The numbers are those of "Open decisions", where each question stands with its options.

- **7, when this starts: first "not now", then the word to start, the same day.** The first answer was that the
  research and this plan stay as a record. Later on 2026-12-27 the owner asked for the plan to be merged and for
  the steps that can run side by side to be started. That is the decision's first option: both gates now, the
  rest decided with their numbers. What the solver gate (step KS0) must show was not confirmed with it ("Asked
  on the day the work started").
- **4, what the gate (step KM0) must show for a go: confirmed** as proposed.
- **1, the licence of NuoCAD's kernel code: MIT or Apache-2.0,** "compatible with OCCT upstream license". OCCT is
  under the LGPL 2.1 with Open CASCADE's exception. The plan reads the answer as both licences at the recipient's
  choice, the way upstream solidcraft licenses its own crates. That is the licence of what NuoCAD wrote itself:
  what the kernel takes over from solidcore stays under Apache-2.0 alone, and what it takes from replicad keeps
  its MIT notice ("Build, the test lanes and licences"). The archive that lets a recipient build the file again
  with a changed OCCT stays. On the day the work started the owner added two answers: the TypeScript types
  generated from the Rust API take the kernel's licence, and what follows solidcore sits in a crate of its own.
- **2, where built modules are kept: assets of GitHub releases** of this repository, named by a hash of what they
  were built from.
- **3, how embedding apps change over: nothing changes over.** "No app embeds nuocad today." Confirmed again
  on the day the work started.
- **6, asking OCCT's vendor about CascadeGeometryLight: no.** Its repository is watched (`TODOS.md`).
- **8, recovery from a crash by itself: no** (2026-12-27), **then yes** (2026-12-30: "we should be able to recover
  from kernel crashes"). It is built in a lighter way than step KM6: the design is built anew from its log, with no
  record of each body outside the kernel ("Crashes and recovery", "As built"). The two additions (trying another way
  after a crash, ending an operation that hangs) stay in `TODOS.md` as things to observe.
- **11, saved designs when the sketch solver changes: accepted,** because "nobody used the product for real work
  yet", so there are no designs to protect. Confirmed again on the day the work started.
- **5, upstream solidcraft's Rust where the kernel fills a gap: not taken.** NuoCAD's own TypeScript is
  translated as it is, and the C++ shim is written anew. The owner answered after the options were explained.
- **9, a Rust kernel measured on NuoCAD's own parts: yes, solidcore first,** after the gate's go and beside step
  KM1. It is step KR0 and waits for the gate's go. Each further kernel is asked for again. The plan embeds OCCT
  whatever the measurement says.

### Asked on the day the work started (2026-12-27)

Six points were kept for the day the work starts. That day came the same evening. The owner answered three with
the word to start:

- **The TypeScript types generated from the Rust API take the kernel's licence.** The plan had proposed the
  same for the hand-written client they are used through, and reads the answer as covering it. The adapter to
  `GeometryKernel` stays under the Business Source License, like the rest of `src/` ("Build, the test lanes and
  licences").
- **What follows solidcore gets a crate of its own,** so that the other crates can truly say "MIT OR
  Apache-2.0". The owner asked with it how unique the six files are, whether they could be written again as
  NuoCAD's own, and whether there is another way out of this corner. "The geometry that follows solidcore"
  answers that.
- **No app embeds NuoCAD, and nobody has made designs for real work.** Both still hold, so decisions 3 and 11
  stand.

Three were not answered. None holds a gate up: the first two matter when a gate's report is judged, which is
the owner's call in any case, and the third before step KM4.

- **What the solver gate (step KS0) must show for a go.** The plan's proposal ("KS0 in more detail") is the bar
  the gate's report is written against. A change to it is the owner's and is recorded with its date.
- **Whether the kernel gate's second result needs every method of the slice covered** by a test and a recorded
  session ("KM0 in more detail", "How the gate is measured"). The plan's proposal applies. It goes one step
  beyond the words the owner confirmed, and the owner can strike it.
- **The departure from premise 1 of `design.md`,** which counts a thin wrapper over replicad as success, while
  this plan removes replicad. The owner's request asks for exactly that ("no third part wrapper"), and the plan
  takes the departure as accepted with the word to start. Nothing is removed before step KM4, so an objection
  costs nothing until then.

### Answered with the start of step KM3 (2026-12-29)

The owner approved starting step KM3 (the switch) and answered what the reports of step KM2 (moving the operations) and of
the sketch solver had left open:

- **The order of colours in an assembly's STEP file:** the comparison of the two kernels ignores it, and nothing else of
  the colours. That the module writes a fixed order is a change of its own after step KM3 (`TODOS.md`;
  [`../kernel-km2-exchange-sections.md`](../kernel-km2-exchange-sections.md)).
- **The rings a modelled thread cuts out of a round wall** get their numbers from bottom to top, whatever rounding does. It
  is a change of its own after step KM3 (`TODOS.md`). Until then the 27 tests that differ for this reason count as explained
  ([`../kernel-km2-sweeps.md`](../kernel-km2-sweeps.md)).
- **Two identical bars twisted in opposite directions by more than 270° together** stay refused at once.
- **A sketch keeps refusing a dimension that would flip a rounded corner into its mirror image.**
- **The sketch solver keeps its small file:** 0.34 MB compressed, with NuoCAD's own curve functions
  (`kernel/sketch-curves`).
- **The module's size is no question below 10 MB compressed.** The owner is told when a projection reaches that.

Publishing the kernel module, the first ever, and merging the switch needed a further yes, which the owner gave on
2026-12-30. Each later module needs one of its own.

## Summary

- **What gets built.** One WebAssembly module, built in this repository from four things: OCCT, a thin C++ shim,
  NuoCAD's kernel in Rust, and generated TypeScript types. It replaces replicad and its OCCT build.
- **What the Rust kernel is.** Today's `GeometryKernel` (74 methods and the optional `memoryBytes`, in
  `src/kernel/types.ts`) already says what NuoCAD needs: profiles on frames, roles for faces and edges, refusals by
  name. The Rust API starts from it and changes it where both sides gain. The logic behind it moves from TypeScript
  to Rust: the adapter (`src/kernel/replicad.ts`, 14,436 lines) and the geometry NuoCAD wrote because OCCT has a gap
  (11 files in `src/kernel/`, 3,167 lines).
- **What it fixes.** Three hand-written layers become one. TypeScript frees nothing by hand. Any OCCT class is
  reachable, not only the 302 classes today's build binds. Failures carry data, with a debug record that says which
  OCCT call failed, what was tried and which build ran. Operations that OCCT lets a caller stop can be given a time
  limit. The same crates also build natively.
- **What it does not fix.** The download does not shrink much, a crash inside the C++ still ends the instance it
  happens in, and results are not guaranteed to be the same bits on every platform. Those need a Rust kernel. After a
  crash the kernel starts again by itself and the design is built anew ("Crashes and recovery", "As built"). An operation
  that hangs is not ended by this plan either; that needs the kernel in a worker of its own.
- **How a Rust kernel stays possible.** Every use of OCCT sits in one crate, behind Rust functions that carry no
  OCCT type. A Rust implementation can later replace one family of those functions at a time and be checked against
  the C++ one. It may be a port of OCCT's code (a third party published one in December 2026), upstream
  solidcraft's Rust kernel solidcore, or another Rust kernel (decision 9).
- **How upstream's fixes arrive.** OCCT is pinned by commit and hash, in the file that already pins it for the
  licence (`licenses/sources.txt`). NuoCAD's own fixes go upstream first; one it needs sooner is carried as a
  numbered patch until upstream has it. A bump is a script, a rebuild and the test suites, and CI builds the newest
  release beside the pinned one from step KM1 on.
- **Steps.** The two gates started on 2026-12-27 (decision 7), and every other step waits for its gate's go. KM0
  is a gate: one slice end to end, measured, with a go or no-go by
  the owner. KM1 writes the API and the changes to today's interface. KM2 moves the operations in six families,
  each checked against today's adapter call by call. KM3 switches. KM4 removes replicad. KM5 follows OCCT's
  releases. KM7 moves the app's own code onto the new API. KM6, a heavier recovery
  from a crash than the one built, is described and not
  planned (decision 8). KR0 measures a Rust kernel, solidcore first, on NuoCAD's own parts (decision 9). KS0, KS1
  and KS3 bring the sketch solver under the same API. What the module makes possible afterwards is listed and not
  planned.
- **The sketch solver comes under the same API, and it is upstream's Rust solver.** Solving a sketch becomes a
  request like any other, served by a small file of its own that loads first, as PlaneGCS does today. Upstream
  solidcraft's Rust solver compiles to WebAssembly unchanged and solved a test sketch (measured 2026-12-27), and
  the owner decided to use it directly. Step KS0 runs it on NuoCAD's sketch tests, KS1 makes solving a request of
  the API, and KS3 puts it in PlaneGCS's place. PlaneGCS's C++ is not built in this repository.
- **The regular test lane stays as it is:** `scripts/test.sh --all` needs no cargo and no network.

## What earlier research decided

| Source | What it settled | Here |
|---|---|---|
| `design.md`, "Constraints" | No AGPL dependencies. LGPL peers are fine as a separately loaded WebAssembly module; the browser distribution includes notices and sources | followed: the module stays a separately loaded, replaceable file. Decision 1 asks about NuoCAD's own code inside that file |
| `design.md`, "Premises", premise 1 | "The CAD runtime is table stakes." replicad already has the operations, and "If NuoCAD's geometry layer ends up a thin wrapper, that is success" | **departs in one respect:** no modelling is added, but replicad goes and the layer over OCCT becomes NuoCAD's own Rust and C++. The owner's request asks for it, and the plan takes the departure as accepted with the owner's word to start ("Asked on the day the work started") |
| `design.md`, "The 2026-10-14 landscape": "Do not write a kernel" (after Fornjot's shutdown) | NuoCAD does not write a kernel | followed: the C++ stays. A Rust implementation of a family ("Later") needs its own decision |
| `design.md`, "usd-brep: researched, not used for now" (2026-10-13) | NVIDIA's SMLib as the kernel: no. No WebAssembly build, "an Emscripten port of ~970k lines and giving up replicad", and measured errors of up to about 1.4% on faces trimmed by circles | followed for now. solidcore, a Rust port of that kernel that builds for WebAssembly, lifts the first reason. It is measured on NuoCAD's parts in step KR0 (decision 9, answered 2026-12-27), and the decision against using it stands |
| The reading of upstream solidcraft of 2026-10-19 (kept outside this repository), "Kernel boundary" | Upstream's kernel crate offers functions over an opaque body, with no kernel type in its API and panics caught into a typed error; "the seam NuoCAD's `GeometryKernel` interface mirrors" | the same shape, one level down: bodies as ids, no OCCT type in the API, a typed failure. Upstream's later contract crate (`crates/kernel-api`) is read in KM1 |
| The same reading, "Build versus wrap" | NuoCAD ports upstream's vocabulary; it does not wrap upstream's engine | unchanged: this plan wraps a kernel under NuoCAD's own operations, log and replay |
| `solidcraft-porting-guide.md` §1 and `README.md`, "Tracking SolidCraft's CAD Vocabulary" | "Port behaviour and data, not Rust" | followed for the kernel: NuoCAD's TypeScript is translated and upstream's Rust is not taken (decision 5, answered 2026-12-27). The sketch solver is the one exception, which the owner decided the same day |
| `design.md`, "Where the memo lives" | The replay memo lives with the kernel, volatile: "A kernel crash empties the memo. Replay after a crash is a full rebuild" | followed: after a crash the design is built anew ("Crashes and recovery"); step KM6, which would keep each body's bytes outside the kernel, is not built |
| `design.md`, "Whether the kernel needs its own process at all" (open; measured 2026-10-14) | An OCCT exception is catchable and the next build works; a trap ends the instance | KM0 repeats the measurement on the new module. After a trap a new instance starts in the same worker ("Crashes and recovery"); an operation that hangs stays open |
| `design.md`, "Assertion failure, and kernel failure, during replay" (proposed) | A step that throws is marked unbuildable; the entry lands | unchanged: a typed failure still marks the step unbuildable |
| `2026-11-21-remote-runtime-findings.md`, "A native kernel" | Two adapters "must then replay every log identically"; "The recorded sessions are the gate"; a native adapter is "written again in C++ against OCCT" | the same gate for KM2 and KM3. The adapter is written once more, in Rust, in a form that serves WebAssembly now and a native build later |
| `2026-11-21-remote-runtime-findings.md`, "Why the kernel seam is not the boundary" | `GeometryKernel` is synchronous and a body is a pointer | the seam stays synchronous inside the worker. Bodies become ids and requests become data, which removes the two obstacles named there; moving the boundary is not part of this plan |
| `2026-11-18-extensions-mesh-assemblies.md` and `library.md` | "Host and NuoCAD share one OCCT instance": both install the same replicad peers, so OCCT loads once | **departs** once replicad is gone from NuoCAD: a host then takes its geometry from NuoCAD's kernel API, not from the replicad peers. No app embeds NuoCAD today, so nothing changes over (decision 3, answered 2026-12-27) |
| `cad-api.md` §7, "Seams" | Documents `GeometryKernel` as the kernel seam | updated with every change KM1 makes to the interface, and at KM3 and KM7 |
| `AGENTS.md`, "Testing" | `scripts/test.sh --all`: "no cargo, no network". "a faster way must give the same answers (the golden sessions, and the old code beside the new one on recorded sketches)" | followed: the built module is fetched once like the packages; the old adapter runs beside the new one until KM4 |
| `CONTRIBUTING.md`, "Working on the code" | Adapted code gets a row in `ATTRIBUTION.md` and a header comment | followed for every unit translated from replicad or taken from upstream |
| `deploy.md`, `NOTICE`, `licenses/sources.txt` | The LGPL libraries' source is offered per release (LGPL 2.1 sections 6(c) and 6(d)) | followed; the sources named change at KM3 and KM4 |
| The CAD landscape survey, "Ideas worth taking, by step" | Mint entity ids from OCCT's own history; typed results when a reference is resolved | the API returns history and says how much of it is known. Using it for names is listed under "Later" |
| `design.md`, the port plan's departures from v1 | The sketcher's solver sits behind a seam, "with planegcs as the first implementation (gate decision uc2b) and solidcraft's own LM solver as a later second one" | kept, and changed in how: the second solver is upstream's Rust compiled as it is, not a port to TypeScript (the porting guide's `PortedLmSolver`), and it replaces PlaneGCS instead of standing beside it ("The sketch solver"; decided by the owner on 2026-12-27) |
| `design.md` *(Decided 2026-12-20, extensions plan decision 55)* | An imported body's faces are named in its STEP file's order | followed: the order the API defines keeps it ("What the Rust layer adds over OCCT") |
| A research session on OCCT itself, 2026-12-23: [`../opencascade-bugs.md`](../opencascade-bugs.md) and `scripts/opencascade-bugs/` | Its recommendation: contribute to OCCT in small steps, do not fork it and do not port it; carry a few patches in NuoCAD's own build for urgent bugs; test an existing Rust kernel behind NuoCAD's interface, solidcore first. The owner: "let's use 8.0.2". Open there: where a build of 8.0.2 is hosted, and whether five collected bugs are reported | followed: the C++ stays, fixes go upstream first and patches are carried by number ("Following OCCT"). Decision 9 is that test, and decision 2 answers the hosting. Four of the five bugs were reported 2027-01-02, the fifth is fixed upstream |
| Upstream solidcraft, `docs/kernel-support.md` and `vendor/occt-capi` | Upstream wrapped OCCT itself, natively, as an experiment behind its kernel interface: of its corpus of 185 designs, 182 pass on solidcore and 179 with OCCT taking the operations it covers | read in KM0 before the shim is written; it is read and not adapted: the shim is written anew (decision 5, answered 2026-12-27) |
| `rust-kernel-research.md` | What a wrapper gives and what needs a port; the toolchain; existing wrappers; OCCT upstream; solidcore; crashes and retries | the basis of this plan |

Two steps depart from an earlier section. Replicad goes (premise 1): the owner's request asks for it, and the
plan takes the departure as accepted with the word to start ("Asked on the day the work started"). And a host
no longer shares one OCCT load with NuoCAD through the replicad peers (the extensions plan); no app embeds
NuoCAD today, so nothing has to change over (decision 3). A third departure fell away: bodies stay inside the
kernel, because recovery from a crash builds the design anew ("Crashes and recovery").

## Architecture

```
 src/ops, src/runtime, tests            call GeometryKernel, in the shape KM1 gives it (until step KM7)
 ─────────────────────────────────────────────────────────────────────────────────────────────
 src/kernel/module.ts                   a thin adapter: one method, one request (TypeScript)
 src/kernel/generated/                  the types and schemas, generated from the Rust API
 ═══════════ one call: a request as data in, a result as data out, bulk data as buffers ═══════
 kernel/wasm    nuocad-kernel-wasm      the module's exported functions; sessions; catches panics
 kernel/ops     nuocad-kernel           the operations: what NuoCAD needs, with names, refusals, checks
 kernel/geom    nuocad-kernel-geom      NuoCAD's own geometry where OCCT has a gap; plain arithmetic
 kernel/geom-solidcore                  the geometry that follows upstream solidcore; Apache-2.0 alone
 kernel/occt    nuocad-kernel-occt      every use of OCCT: safe Rust functions over the shim
                  shim/nk.h, *.cpp      the C++ shim: extern "C", catches every exception
                  OCCT                  pinned, static libraries
 kernel/api     nuocad-kernel-api       the API as types only: requests, results, failures, history
```

Everything from `kernel/wasm` down is one `.wasm` file, loaded separately, as the OCCT file is today. The sketch
solver is a second, small file behind the same API, loaded first ("The sketch solver").

### The crates

| Crate | Holds | Depends on |
|---|---|---|
| `kernel/api` (`nuocad-kernel-api`) | The public API as types: each operation's request and result, failures, history, topology with roles, budgets. No code that builds anything, no OCCT. The TypeScript types and JSON Schemas are generated from it | serde, `ts-rs`, `schemars` |
| `kernel/geom` (`nuocad-kernel-geom`) | NuoCAD's own geometry and checks, as plain arithmetic. Of today's eleven gap-filling files, those that do not follow solidcore (`helix.ts`, `twist.ts` without one function, `mitre.ts`, `fair.ts`, `booleanCheck.ts`, `shellSamples.ts`) and two small helpers (`tessellation.ts`, `bezier.ts`). This is where further gaps of OCCT get filled. The vector and Bézier helpers that `geom-solidcore` shares with it are here too | `api` |
| `kernel/geom-solidcore` (`nuocad-kernel-geom-solidcore`) | The geometry that follows upstream solidcore, under Apache-2.0 alone with solidcore's notice (decided 2026-12-27): today `spacePath.ts`, `chamferSides.ts`, `heightFill.ts`, `matchSide.ts`, `taperclose.ts` and the function `foldingBend` of `twist.ts`. What a later port iteration takes from solidcore for the kernel goes here as well ("The geometry that follows solidcore"). It may use `geom` and never the other way round (settled in KM1): code under "MIT OR Apache-2.0" that needed this crate could not be used under MIT alone | `api`, `geom` |
| `kernel/occt` (`nuocad-kernel-occt`) | Every use of OCCT. The C++ shim, and safe Rust functions over it that take and return plain data and opaque shape handles. Not public: only `ops` uses it | OCCT, at build time |
| `kernel/ops` (`nuocad-kernel`) | The operations: an extrude that names its faces from the profile's curves, a fillet that refuses by name when a round does not fit, a boolean that checks its own result. Sessions and bodies | `api`, `geom`, `geom-solidcore`, `occt` |
| `kernel/wasm` (`nuocad-kernel-wasm`) | The exported functions, reading requests and writing results, and `catch_unwind` round every call | `ops` |

One more crate, `kernel/sketch` (`nuocad-kernel-sketch`), holds the sketch solver behind the same API: the solve
request, the report with NuoCAD's names, and what the solver lacks ("The sketch solver"). It depends on `api` and
on upstream's Rust solver, and not on `ops` or `occt`. Each file has an entry crate of its own: `kernel/wasm` for
the kernel, built with Emscripten, and `kernel/wasm-sketch` for the solver, built for `wasm32-unknown-unknown`.
They share the types of `api` and nothing else.

A build tool (`kernel/xtask`) fetches OCCT, builds the module, generates the TypeScript files and reports sizes.

### Where a Rust kernel could take over

- `kernel/occt` is the only crate that knows OCCT. Its Rust functions are the list of what NuoCAD needs from a
  B-rep kernel, grouped by family: booleans, rounds, offsets, sweeps, filling, exchange, tessellation, measuring,
  topology.
- **The build checks the seam.** `kernel/api` and `kernel/geom` compile and run their tests natively without OCCT,
  and `kernel/ops` sees a shape only as an opaque handle.
- **No trait over two implementations is written now.** A trait with one implementation is dead weight; the family
  that gets a second implementation gets its trait then.
- **How bodies pass between two kernels is not designed here.** OCCT's binary shape format serves only a kernel
  with OCCT's own data model, which a direct port has. STEP serves any kernel, and is slower and less exact;
  upstream's experiment below crosses that way and measures what it costs. It is the first question of that later
  plan.
- `kernel/geom` is already Rust without OCCT: the first part of any Rust kernel under this API.

**The candidates** for a Rust implementation of a family (the research, "Fornjot and other Rust kernels" and "A
Rust port of an industrial kernel exists: solidcore"). All of them are months old, and none is measured on NuoCAD's
parts yet; step KR0 measures solidcore first (decision 9):

| Candidate | What it is | Licence |
|---|---|---|
| OCCT-Rust | "A pure-Rust port of Open CASCADE Technology (OCCT) 8.0.2" in 39 crates, published by a third party in December 2026: the port the owner's request names, begun by others | LGPL 2.1 with OCCT's exception, as OCCT |
| solidcore | The kernel upstream solidcraft builds on: a Rust port of NVIDIA's SMLib | Apache-2.0 |
| springrep | A kernel written from scratch in safe Rust, without dependencies | MIT or Apache-2.0 |

**Upstream has built this seam already.** Its contract crate has one trait in families and a router that picks the
kernel for each operation (`crates/kernel-api`). Behind it sits an experimental OCCT backend: 1,126 lines of Rust
(`crates/kernel-solidcore/src/backend/occt.rs`) over a C interface of its own (`vendor/occt-capi`, about 1,200
lines of C++ and 400 of Rust). It is native only, bodies cross as STEP, and OCCT's history is not carried. That is
the construction of this plan's `kernel/occt` and shim, made by upstream to compare two kernels, under MIT or
Apache-2.0. KM0 reads it before the shim is written. Its code is not adapted: the shim is written anew
(decision 5).

## What the Rust layer adds over OCCT

The owner asked on 2026-12-27 what the Rust layer should fill in that OCCT lacks. Three groups, most valuable first
within each. The research has the evidence ("Gaps in the kernel", "OCCT upstream", "Earlier research on OCCT
itself").

**For every operation, as part of the API.** These shape the API, so KM1 designs them in. NuoCAD does most of them
today, one operation at a time, inside the adapter.

1. **History and stable names.** OCCT reports where faces and edges came from fully for booleans and partly, or
   wrongly, for fillets, shells, prisms, sweeps and lofts (the research's table by algorithm). The layer fills the
   rest by matching geometry, and marks each name as exact, inferred or unknown. A match that is ambiguous, as on a
   symmetric part, stays unknown.
2. **A defined order** of faces, edges and corners, and defined numbers where several share a role. OCCT orders
   some results by memory address.
3. **Results that check themselves:** a closed and valid solid, a plausible volume, walls as thick as asked. Today
   `booleanCheck.ts` and `shellSamples.ts` do this from outside, for two operations. One case still gets through:
   two revolved cones 10° apart intersect to "nothing left" without a warning (measured on 2026-12-23).
4. **Failures that say where.** A fillet that OCCT gives up on "names no edge" today. Checks before the call, or
   the parts tried one by one after a failure, name the edge or face at fault. Every failure also carries a debug
   record ("Debug information").
5. **Guards for inputs that hang, crash or mislead OCCT:** a prism of 1e-162 mm, a zero direction, bodies twisted
   against each other, and a body that crosses itself. Each is a refusal by name before OCCT is called. Seven
   BenchCAD pairs gave wrong booleans because one input crossed itself; the check NuoCAD runs on a body
   (`BRepCheck_Analyzer`) does not look for that.
6. **Time limits where OCCT can be stopped.** An operation OCCT will not stop stays without a limit. Recovery
   from a crash is built ("Crashes and recovery"; decision 8).
7. **One accuracy policy:** one tolerance for a design, and one fixed ladder of fuzzy values for booleans, where
   the adapter chooses per call today.
8. **Exact surfaces recognised.** A result that is exactly a plane or a cone and comes back as a free-form surface
   is turned back into the exact one.

**Parity comes first.** KM2 builds each of these only as far as today's adapter already does it, so that the two
adapters agree. What goes further (history filled by matching, exact surfaces recognised, one tolerance ladder, a
stricter boolean check) is switched on after KM3, one at a time. Each is measured on the recorded sessions first,
and one that changes an existing rule needs the owner's decision.

**The defined order of item 2 is today's rules written down, and they are four rules, not one** (`namedTopology`
in `src/kernel/replicad.ts`):

- The list of faces keeps the order in which the shape itself lists them. A face's place in that list is the
  index callers pass, so the list is not sorted.
- Faces that share a role are numbered `#2`, `#3` by where their centres lie, unless the operation gives another
  order.
- An edge is named by the roles of its two faces. Edges that share a name are numbered by where their midpoints
  lie, and the list of edges is then sorted by role. Corners are named and sorted the same way.
- An imported body's faces are named in the order of its STEP file (`design.md`, decided 2026-12-20).

Sorting every face by position would change indices, picks and the references of later steps. The Rust layer
keeps each rule as it is, and the harness of KM2 compares every role together with the geometry it names.

**Geometry NuoCAD already wrote,** which moves from TypeScript to Rust in KM2: coils, twisted sweeps, mitred
corners, surface filling by height field, fairing and matching, taper closing, full rounds, chamfered corners.

**New geometry, later.** Each is its own decision ("Later", "Further gaps filled in Rust"):

1. Rounds and chamfers that change a shape's structure: a round larger than its neighbours allow, a variable
   radius, rounds with continuous curvature.
2. Shells and offsets where faces vanish or collide.
3. Moving, resizing and deleting single faces with their neighbours trimmed again, which is the only way to edit an
   imported part.
4. Draft that says where it fails.
5. Import repair that reports what it changed and keeps colours.
6. Fast volume and mass: OCCT takes about 10 s per face on some sweeps.
7. Queries for checking a design: minimum wall thickness, undercuts, midsurfaces.
8. Mesh bodies as full bodies: distance to exact solids, repair, fitting primitives.

## The Rust API

A sketch. KM1 settles names and details, after reading upstream's `crates/kernel-api`.

```rust
// kernel/api: types only
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Request {
    Extrude(Extrude), Boolean(Boolean), Fillet(Fillet), // one variant per operation
    SolveSketch(SolveSketch),                           // sketches use the same call ("The sketch solver")
}

pub struct Extrude { pub profiles: Vec<Profile>, pub frame: Frame, pub extent: Extent }
pub struct Built { pub body: BodyId, pub topology: Topology }   // faces, edges and corners with their roles

pub struct BodyId { pub session: u32, pub serial: u64 }   // never reused; below 2^53, so that JSON carries it

pub struct Done<T> {
    pub value: T,
    pub history: History,        // per output: which input it came from, and whether that is exact, inferred or unknown
    pub notices: Vec<Notice>,    // what was built with a reservation: today's warnings, a check that could not run
    pub spent: Spent,            // time per stage, the accuracy reached, whether a deadline could be enforced
}

pub struct Failure {
    pub operation: String,       // the request's `op`
    pub kind: FailureKind,
    pub detail: String,          // the sentence NuoCAD shows today
    pub input: String,           // the input summary, as today
    pub debug: DebugRecord,      // for developers and agents: which call failed, what was tried, which build
}

pub enum FailureKind {
    Refused(Refusal),                        // NuoCAD's own refusals, by name
    NotBuilt(Vec<Alert>),                    // the kernel gave up; OCCT's alerts with the faces and edges at fault
    Stopped { stage: Stage, after_ms: u32 }, // the budget ran out and OCCT stopped
    Crashed { retried: bool },               // the instance trapped. The client writes it; false without step KM6
    OutOfMemory,                             // the C++ reported it; the instance is still usable
    Internal,                                // a Rust panic, caught
}

pub struct Budget { pub deadline_ms: Option<u32> }   // a duration from the start of the call

// kernel/ops
impl Session {
    pub fn run(&mut self, request: &Request, budget: &Budget) -> Result<Done<Response>, Failure>;
    pub fn release(&mut self, bodies: &[BodyId]);
    pub fn memory_bytes(&self) -> u64;       // today's optional `memoryBytes`
}
pub fn build_info() -> BuildInfo;            // the module's hash, OCCT's commit, the toolchain and the flags
```

The rules behind it:

- **It says what NuoCAD needs.** The requests come from today's `GeometryKernel` methods: `Profile`, `Frame`,
  `Extent`, roles such as `side:<curve id>`. No OCCT name appears in the API, in Rust or in TypeScript.
- **One request type and one result envelope.** Every operation is a variant of `Request`, told apart by its `op`
  field, with field names in camel case; `Session::run` is one `match` over it. A result is
  `{ ok: true, value, history, notices, spent }` or `{ ok: false, failure }`, and a failure's kind is a tagged
  union. The same value is a Rust call, an item of a batch, a message to a worker and a line in a test file. KM0
  passes one request and one response of each form through the generated types, end to end.
- **Bodies are ids in a session.** A session holds one design's bodies. TypeScript holds ids, not objects. An id is a
  number its session gives out once and never again, so a late release can never free another body. The session keeps
  the table from id to the instance's shape. A trap ends every id of its instance. Only step KM6, which is not
  planned, would fill the table again in a fresh instance so that callers keep the ids they hold.
- **A body never changes once made, and the kernel enforces it.** OCCT's booleans run in a mode that may change
  their inputs unless told otherwise, and meshing attaches triangles to a shape; today's adapter makes copies for
  that reason (`copyOfShape`). The kernel sets the non-destructive mode or copies, and the checked build compares
  every input's bytes before and after an operation, whether it built, failed or was stopped.
- **Freeing follows who holds a body, with a net.** The replay memo is not the only holder. A forked replayer
  shares every body with the one it came from (`Replayer.fork` in `src/ops/replay.ts`, for a look at another
  state of the design and for comparing two states), and caches keep placed copies, the bodies of a STEP file
  that was read and the tools made from picked faces (`placedBodies`, `stepReads`, `faceSets`). A memo entry that
  goes can leave its body in use elsewhere, so a memo that releases a body when it lets it go would free bodies
  that are still held. KM1 writes the model down: every holder; which session the bodies of a fork, a preview and
  a comparison belong to; when a body made inside one operation goes; and how holders are counted, so that a body
  is released when the last one lets it go. Closing a design releases its session. While `GeometryKernel` is the
  seam, the thin adapter also registers each `Body` object with a `FinalizationRegistry`, as replicad does for
  its wrappers today; that catches what the model misses and is not relied on, because a finalizer may run late
  or never. A long editing session is the test ("Tests"). **Built otherwise at step KM3 (the switch):** nothing is counted;
  the runtime walks what the design still reaches and frees the rest
  ([report](../kernel-km3-switch.md#freeing-bodies)).
- **A stop is not a result.** A step that was stopped has not failed. Replay does not record a stop as the step's
  result and does not keep it as a failed build, and replaying a saved design sets no deadline; otherwise what a
  design builds would depend on how fast the machine is. A deadline belongs to an interactive edit, whose step is
  then not committed.
- **A failure or a caught panic leaves the session as it was.** An operation computes first and publishes its
  bodies last. OCCT's objects are freed as Rust unwinds. `catch_unwind` catches a panic; it does not undo a
  half-finished change, so this order is what makes "the next call works" true.
- **A trap ends the instance, and the client says so.** This is the contract of the instance; what
  starts a new one stands above it ("Crashes and recovery", "As built"). An instance that trapped runs no code any more, so it cannot write its own failure. The
  TypeScript client catches the trap, marks the instance dead and builds the failure itself: `Crashed` with
  `retried: false`, the request, and what it can read of the debug record. From then on it answers every call for
  that instance without entering it: a request gets the same `Crashed`, and a release, the closing of a session
  and a finalizer do nothing. A panic while bodies are published is caught, but the session is then half changed:
  the instance answers `Internal` with a mark that it is unusable, and the client treats it as dead in the same
  way. A new instance has none of its ids. Ids that survive a restart belong to step KM6 and are not in the API as
  built. The sketch file has a rule of its
  own, because a solve keeps nothing ("The sketch solver").
- **Out of memory has two forms.** Where the C++ reports it, the shim catches it and the failure is `OutOfMemory`.
  An allocation that fails inside Rust ends the instance, which is a `Crashed` with the memory size in its debug
  record.
- **Results say how much is known.** History carries, for each of generated, modified and deleted, whether it is
  exact, inferred or unknown, because OCCT's history is complete for some operations and partial or wrong for
  others (the research, "OCCT upstream").
- **Failures are data, and keep today's sentences.** `KernelFailure` has an operation, a detail and an input
  summary; tests assert its sentences. `Failure` keeps the three and adds the kind and, where OCCT reports them,
  typed alerts with the faces and edges at fault. The debug record is a part of its own, which no sentence depends
  on ("Debug information").
- **A budget asks OCCT to stop; it is not a guarantee.** A deadline is a duration from the start of the call, read
  from a clock that never runs backwards, and all attempts of one operation share it. The shim's progress indicator
  compares it with the clock. OCCT looks at the indicator only at certain points of booleans, meshing, offsets by
  the join algorithm and STEP transfer, so it can stop late; fillets, chamfers, prisms, sweeps, lofts and revolves
  never look. The result says whether a stop could be asked for and how late it came. Nothing ends a hanging
  worker today, and this plan does not add that ("Crashes and recovery").
- **Bulk data is copied out.** A view into the module's memory becomes invalid when the memory grows. Buffers in a
  result (tessellations, STEP files, control nets) are copied into arrays JavaScript owns before the call returns.
- **What JSON cannot carry is named, not left to the generator.** KM0 passes one of each through the generated
  types, there and back:
  - *Integers of 64 bits.* `ts-rs` writes `bigint` for them, JSON has no form for one, and a JavaScript number is
    exact only up to 2^53 - 1. Ids and byte counts stay below that and are typed as numbers; a session refuses to
    give out a serial beyond it.
  - *Numbers that are not finite.* `JSON.stringify` writes `NaN` and infinity as `null`. Today's adapter refuses
    them by name (a fillet with a radius of `NaN` answers "finite", `tests/replicad.test.ts`), so the client
    checks every number before it writes the request and refuses with today's sentence.
  - *A value left out, against one that is `null`; a set,* which crosses as a sorted array; *a typed array,*
    which crosses as a buffer beside the text.
  - *A function.* `split` takes one: `group` is called inside the call with the pieces the cuts made and answers
    which of them become bodies, and replay's closure records what it decided (`src/ops/replay.ts`). It becomes
    two requests, one that cuts and answers with the pieces and one that makes bodies of the groups the caller
    picked, with the pieces in between as bodies of the session; or one request with the grouping rule as data.
    KM1 decides, and replay's three ways of grouping are its test. The naming rules are the other functions, and
    "Changes to today's interface" makes them data.
- **Order is defined by the API.** Faces, edges and corners are returned in an order the API defines, never in
  the order of a map keyed by memory addresses, and no id is derived from an address ("What the Rust layer adds
  over OCCT" has the rules).
- **Units as today.** Lengths are millimetres. Angles are degrees in most methods and radians in some (a chamfer's
  angle, a face's angular range, several surface operations). Each field's type says which, and KM1 decides whether
  to make them one.

### Changes to today's interface

The owner allowed them on 2026-12-27. KM1 decides each; these are the candidates found in `src/kernel/types.ts`:

| Today | Candidate change | What it gives |
|---|---|---|
| Edges are given by their midpoints (`edgeMidpoints`), faces by their index in the body's list of faces | Faces and edges are given by the ids of the body's own topology | No search by point. Whether a reference survives an edit is still decided by the step's naming rules, not by the id |
| Naming rules are functions passed in (`names.blend(<edge role>)`) | Naming rules are data | They can cross into the kernel, be recorded and be compared |
| `split` takes a function that groups the pieces its cuts made (`group`) | Two requests, or the grouping rule as data ("The Rust API", what JSON cannot carry) | The call crosses as data, and replay's record of the grouping no longer hangs on a closure |
| Each method has its own result shape (`warning?: string`, `pieces`, `radius`) | One result shape with notices | One way to read any result, for callers and for agents |
| A failure is thrown as `KernelFailure` | A failure is a value with its kind and the element at fault | A caller can react to the kind without reading the sentence |
| Many small reads (`topology`, `faceGeometry`, `faceSurfaces`, `faceDescriptors`, `faceNormal`, `edgeCurve`); `where` takes one point | One query that returns the parts asked for; `where` takes many points | Fewer crossings into the kernel |
| Solid and sheet variants are separate methods (`extrude` and `extrudeSheet`; the revolves, sweeps and lofts) | One operation with the kind of result as a field, where the variants differ in nothing else | Fewer operations to port, test and describe |
| `memoryBytes` is optional | The session always answers | The memory check cannot read 0 by accident |

KM1 decided each ([`../kernel-api.md`](../kernel-api.md#what-changed-in-geometrykernel-and-what-did-not)): naming rules as
data, `split` as two requests, notices, many points in `where` and a `memoryBytes` that always answers are made; the rest
stays, or waits for KM7.

How a change lands: on `main` first, over today's adapter, in a pull request of its own with its tests (KM1's five
changes came with the API in one pull request, landed over today's adapter with their tests). Both adapters then
implement the same interface, and the comparison of KM2 keeps working. A change that today's adapter cannot express,
such as a budget, waits for KM3.

## The TypeScript API

Generated from `kernel/api`, plus a small hand-written client. A sketch:

```ts
const kernel = await loadKernel({ wasm });           // compiles the module once; a worker passes the URL
const session = kernel.session();                    // one design's bodies
const r = session.run({ op: "extrude", profiles, frame, extent }, { deadlineMs: 2000 });
if (r.ok) {
  r.value.body;                                      // an id
  r.value.topology;                                  // faces and edges with roles
  r.history; r.notices;
} else if (r.failure.kind.type === "refused") {
  r.failure.detail;                                  // the sentence NuoCAD shows today
}
session.close();                                     // frees every body of the design
```

- **Types:** `ts-rs` writes one TypeScript type per Rust type; enums with data become discriminated unions.
  `schemars` writes a JSON Schema per request, used to check requests in tests and development builds.
- **`src/kernel/types.ts` keeps its names.** At `c7d1004c`, 250 files under `src/` and `tests/` import it by path
  (209 write `kernel/types.js`, 41 leave the ending out), and nine more beside it in `src/kernel/` import
  `./types.js`. The generated data types go to `src/kernel/generated/` and `types.ts` re-exports them. What
  cannot be generated stays hand-written there: the `GeometryKernel` interface, the `KernelFailure` class and six
  constants. Until KM4 a type-level test proves the generated types and the hand-written ones accept each other.
- **One interface stays between `src/ops` and the kernel** until KM7: `GeometryKernel`, in the shape KM1 gives it.
  Its new implementation, `src/kernel/module.ts`, is thin: each method builds one request and reads one result.
- **The new API is what callers get in the end.** KM3 exports it from the package (`nuocad/kernel`), so that an
  embedding app can move its own geometry onto it. KM7 moves `src/ops` onto sessions and requests, so that failures
  as data, time limits and debug records reach commands and agents.
- **Across the boundary:** a request and its result are JSON text; bulk data are byte buffers beside it. "The
  Rust API" lists what JSON cannot carry and what is done about each. KM0 measures the cost of a call.
  MessagePack is the fallback and changes no type.
- **Mesh bodies stay in TypeScript.** `src/kernel/meshbody.ts` is imported by nine source files outside
  `src/kernel/` and by two tests (at `c7d1004c`); the thin adapter keeps answering for mesh bodies itself, as the
  adapter does today. In the client a body is an id of an exact body or a mesh body object, and the client
  answers what concerns a mesh body without calling the module.

## The C++ shim

- **Thin.** A shim function is a recipe on OCCT objects: build this, explore that, read these values. Decisions,
  names, refusals and checks are Rust.
- **`extern "C"` only.** One header (`shim/nk.h`) with plain C types; the Rust declarations are generated from it.
  No C++ type crosses.
- **Every function catches everything.** A C++ exception that reaches Rust is undefined behaviour. Each function
  catches `Standard_Failure`, `std::exception` and everything else, and returns a status with a record of what
  failed.
- **Shapes are opaque handles** owned by the Rust session. Dropping the session frees them.
- **No callback into Rust.** The deadline is a number the shim's progress indicator compares with the clock.
- **Inputs are never changed.** Booleans run in OCCT's non-destructive mode, and what OCCT would alter (a shape
  that is meshed) is a copy.
- **Upstream's shim is read first.** solidcraft's `vendor/occt-capi` is a C interface over OCCT written for the
  same purpose, natively (the research, "Upstream's own OCCT backend").
- **Where the recipes come from.** From NuoCAD's adapter and from the replicad functions it imports (21 of them;
  replicad is MIT, so its code may be translated with attribution). Four classes of today's build are C++ of
  `replicad-opencascadejs` itself, which is LGPL 2.1 only: `ReplicadShapeHasher`, `ReplicadShapeCaster` and the two
  mesh extractors behind `.mesh()`. The shim does not translate them; it does their jobs anew from OCCT's API, so
  that the shim can carry the licence of decision 1 (MIT or Apache-2.0). A recipe translated from replicad keeps
  replicad's MIT notice with it.
- **Attribution.** Every translated unit gets its row in `ATTRIBUTION.md` and its header comment
  (`CONTRIBUTING.md`).

## Crashes and recovery

The owner asked on 2026-12-27 whether crashes of the C++ are handled gracefully, and whether a change can be
retried. The answer was no that day and yes on 2026-12-30 (decision 8).

### As built (2026-12-30)

A trap takes the instance and its bodies. The document, its log and its files are in the worker's JavaScript, which a
trap leaves alone, and the log says how each body is made. So nothing has to be kept twice:

- **The kernel starts again.** `ModuleKernel.restart()` opens a session on a new instance (`src/kernel/restarts.ts`).
  The compiled file is kept, so nothing is fetched or compiled again: it takes about 3 ms.
- **The design is built anew from its log** (`DesignOps.rebuild`), with a replayer that has built nothing, as when a
  file is opened. That costs what opening it costs: 40 cylinders 0.35 s with drawing them, a large design seconds. A
  record of each body (KM6 below) would save that time and hold every body twice, for a thing that happens seldom.
- **A change whose build crashed never lands** (`DesignOps.mutate`). The code above the kernel answers some failures
  with another way or an empty result, so whatever came out of a call the kernel crashed in is thrown away.
- **The request is run once more** (`CadRuntime.request`), as what ran before it can have been at fault. When it crashes
  again it is refused (`KernelFailed`), and the design is what it was. A preview, asked for again with every move of the
  mouse, gets no second try. A change that landed and crashed only as it was drawn is not run again, only drawn again.
- **What is asked meanwhile waits,** in order. Without a crash an answer is there at once, as before.
- **A design with a step that crashes still opens.** A step, a requirement or the drawing of a body that crashed the
  kernel twice with the same inputs is not run a third time: the step fails, the requirement is unknown, the body is
  drawn as nothing (`Crashes` in `restarts.ts`). It is counted while the page or process lives and is not saved, as a
  later version may build it.
- **Everyone else on the instance goes on.** Other designs, and other kernels of the same process, notice that the
  instance is gone at their next request and do the same.
- **The clients are told** (`kernel.restarted`): the app says "OpenCascade, which builds the solids, crashed and was
  started again. A step that crashes it each time is marked as failed" in its status line and refreshes the view;
  agents are told of the restart too (subscribed agents hear that the design changed, and a change that crashes twice
  returns a refusal). Whoever opens a file hears of it in the warnings of the answer.
- **When the kernel does not start again,** or after three crashes in a row that can be laid to no step, body or
  requirement, the design as it is then is given up: the kernel is not started again for merely showing it. Each
  further change, and opening or starting another design, tries once more. Until it works, changes are refused with
  "the design could not be built again after OpenCascade crashed", a retry of a change that landed still gets its
  answer, and the log can be read and saved.
- **Converting a solidcraft file** (`src/solidcraftImport/convert.ts`): a feature that crashes the kernel is tried once more
  on a fresh instance, and left out if it crashes again. If the conversion loses the kernel for good, the report names
  every feature, placement, look, material, property and canvas that is not in the result.
- **Not covered:** an operation that hangs, and the end of the whole worker. For the latter the unsaved copy is offered at
  the next start (`2026-12-21-file-storage.md`, 2.7).

`tests/kernel-recovery.test.ts` runs into real traps: one the module takes on request, and a shell that OCCT crashes on by
itself.

### Step KM6, the heavier design that was considered

What follows was written before, and is not built. It is kept because its records of the bodies would make a restart of a
large design faster, and because of its reasons. The gate still measures how a body crosses as
bytes, because KM2's harness carries bodies between the two adapters that way ("KM2 in more detail").

**Before 2026-12-30.** A C++ exception is caught and the next build works. A WebAssembly trap makes the adapter refuse every
later build until the app is reloaded (`refuseIfTrapped`). Nothing ends an operation that hangs. In the browser the
worker owns the whole runtime: the document, the log, the files it holds, the replay state, the solver and the
clients connected to it (`CadRuntime`, `src/runtime/answer.ts`). A client whose worker dies answers every waiting
and later request as failed (`src/runtime/client.ts`). In `nuocad-mcp` under Node or Bun the kernel runs in the
same process as everything else.

**Two failures, two answers.**

| Failure | What is lost | What this plan does |
|---|---|---|
| A trap inside the kernel | The WebAssembly instance: its memory can no longer be trusted. The worker's JavaScript is intact, with the runtime, the document and the log | A fresh instance replaces the dead one inside the same worker, or the same process ("As built") |
| An operation that hangs | Nothing, until someone ends the worker. Ending it ends the runtime with it | Not in KM6. It needs the kernel in a worker of its own under the runtime, and kernel calls that can wait across that boundary, which `GeometryKernel`'s synchronous calls cannot (the remote-runtime findings, "Why the kernel seam is not the boundary"). Decision 8 names it as an addition with a plan of its own |

**The recovery record.** For a fresh instance to carry on, every body is written once, when it is made, as a
record kept in the worker's JavaScript memory, outside the instance:

- the shape's bytes, in OCCT's binary shape format;
- what NuoCAD knows about the body and OCCT's bytes do not hold: its topology with the role of every face, edge
  and corner, the names they had before, and the faces a boolean merged (`FaceInfo` in `src/kernel/types.ts`).
  These already cross to TypeScript as values with every result;
- which entry of that topology is which face, edge or corner in the bytes;
- the body's id, and the record's format version.

Three things have to hold, and KM0 measures them on a real design, not on one body:

- **The order survives.** A body read back has its faces, edges and corners in the same order, so that the roles
  still point at the right ones. A fillet can name an edge of an earlier body, so earlier bodies are read back too.
- **Nothing depends on two bodies sharing parts.** Inside OCCT a boolean's result can share faces with its inputs.
  Bodies written one by one lose that. `facesShare` and `faceStays` compare faces of two bodies; whether any answer
  changes after a restore is measured.
- **The cost is bearable.** Every body the replay memo keeps exists twice, once in the instance and once as bytes.
  The time per body and the peak memory inside and outside the instance are measured.

**Callers keep their ids.** A restart replaces the instance for every design the worker has open, not only for
the one whose change crashed. Before any further request is served, every session's table is filled again from
its recovery records, so the replay memo and every other holder of an id carry on unchanged. A request that
arrives meanwhile waits. A body that cannot be read back is marked lost: its id is refused, the memo drops it, and
replay builds it again from the log. If reading back traps as well, the instance is replaced once more; after a
second failure the sessions are emptied and every design is rebuilt from its log, which is what a reload does
today.

**The retry is the same change, once, on the fresh instance.** The same change in the same state crashes again,
because WebAssembly computes the same result from the same state, apart from the few places its specification leaves
open (running out of memory among them). A fresh instance is not in the same state: its memory is laid out anew and
nothing has leaked, so a crash that came from the old instance's state does not come back. The result carries a
notice. If it crashes again, the step fails with the kind `Crashed`, and everything else keeps working. A trap while
bodies are read back ends the recovery for that change in the same way.

**Why no other way is tried by itself.** The owner asked for a retry "in a different way". Another tolerance or
another algorithm after a crash would build a body that reopening the design does not build: opening replays the
log on a fresh instance, where the first way may work and give other faces. A different way is therefore safe only
when the step records which way built it, so that every replay takes the same one. That changes what a step
records, and it is decision 8's first addition, with a design of its own.

**What stays as it is.** A step that cannot be built is committed as unbuildable when it is a single command and
rolled back inside a batch, and a refusal before the commit lands nothing (`docs/cad-api.md`, the table of failure
codes). Replay keeps a failed build so that it does not run again on every replay (`src/ops/replay.ts`); a step
that failed with `Crashed` is kept the same way.

**A copy of the whole WebAssembly memory,** put back after a trap, is not part of this plan. It returns to exactly
the state that crashed, and it costs time and memory on every change.

**What it means for `design.md`,** "Whether the kernel needs its own process at all": a trap no longer asks for one.
An operation that hangs still does.

## Debug information

The owner asked on 2026-12-27 for good debug information in case something goes wrong.

**Today** a failure carries three strings: the operation, OCCT's exception message and a summary of the input
(`KernelFailure`). A WebAssembly trap carries only the runtime's message, such as "unreachable" or "memory access
out of bounds". Its stack names no function: the two WebAssembly files of `replicad-opencascadejs` 1.2.1 hold no
function names and no debug information (measured: they have no custom section at all). Nothing says which OCCT
call failed, what was tried before it, or which build ran. One example of what that costs: a Thicken takes about
20 s in NuoCAD, the plain OCCT call takes 0.05 s (measured on 2026-12-23), and nothing shows where the time goes.

Nothing below is verified by a build; KM0 measures the parts named there.

**A failure has two parts: the sentence and the debug record.** `detail` stays the sentence a user reads and the
tests assert. A new field, `debug`, carries the rest as data, for developers and agents. No sentence depends on it.
Each layer adds what only it knows:

| Layer | What it adds to the debug record |
|---|---|
| The C++ shim | The shim function, the step of its recipe that failed, the class and message of OCCT's exception, and the algorithm's own status where OCCT has one, beside the alerts the failure's kind already carries |
| OCCT's messages | OCCT writes warnings to its messenger, which prints them to standard output by default. The shim collects them into the record of the operation that caused them |
| The Rust kernel | The stage of the operation; every attempt made (which tolerance, which fuzzy value, which algorithm) with its outcome; every check with its result; the time per stage; how many faces and edges went in and came out |
| A Rust panic | Its message and its place in the source, from the panic hook |
| A trap | The runtime's message and the stack, with function names (below) |
| The session | The size of the instance's memory and the number of live bodies at that moment |
| The build | The module's content hash, OCCT's commit, the kernel's version, the Rust and Emscripten versions and the build flags. `build_info` answers the same without a failure |

**The record has to outlive the crash.** The request is known to the caller before the call starts. What happens
inside is written as it happens into a fixed area of the instance's memory. After a trap no code of the instance
runs any more, but JavaScript can still read its memory, and takes the record from there (KM0 shows whether the
record is whole there). That memory belongs to an instance that has just failed, so nothing in it is taken on
trust: the area has a fixed place and length and a version, and every entry has its length and a check value. An
entry that fails its check is shown as unreadable and a record that ends in the middle as cut off, never as
fact. After a worker has been ended, only what the caller knew is left: the request and how long it ran.

**Stacks with names.** A trap's stack names its functions only if the module carries their names, or if a symbols
file exists for that exact module. The build writes a symbols file for every module: the function names and the
lines of the C++ and Rust source. It is kept beside the module under the same content hash, so a stack from any
module that ever shipped can be read back to source lines. KM0 measures what the function names alone add to the
shipped module; if that is little they ship too, and a stack is readable without the extra file. Emscripten has
both (`--profiling-funcs` keeps the names, `-gseparate-dwarf` writes the debug information to a file of its own).

**Checked builds of the same sources.** Beside the module that ships, the kernel lane builds checked ones, which
never ship. Emscripten refuses some checks together, so there are several:

- one with Emscripten's assertions, checked memory accesses and the stack overflow check;
- one with the address sanitizer;
- one with the sanitizer for undefined behaviour.

They instrument the C++: the shim and OCCT. Rust code is covered only as far as a stable compiler allows. The
kernel lane's tests run on them, and a reproduction runs on them first. They find many memory errors at the line
that causes them, not all. Whether OCCT builds and runs under them on this target is not known; KM0 tries it on the
slice. If it does not, the same crates and shim are checked in a native build against a native OCCT.

**A reproduction file, as good as the failure allows.** A failure can be saved as one file: the request, the
bodies it used as bytes, any file the request reads (a STEP file, an image), the debug record and the build's
identity. Two kinds of failure differ:

- **One that depends only on its inputs** fails the same way when the file is loaded into a fresh instance of the
  same module, because WebAssembly is deterministic. It runs as a test, on a checked build, or natively.
- **One that depends on what the session did before** may not fail on a fresh instance; that is the very reason a
  retry can work. It needs the session's requests in order, which tracing keeps (below).

After a C++ exception the instance is still usable and writes the bodies at that moment. After a trap it is not:
the file then holds the design's log and its files, which rebuild the bodies. Only with step KM6, which is not
planned, would the bytes already exist outside the instance.

**The file says whether it is complete.** A request names its operands by ids that mean something only in the
session that gave them out, so a fresh instance needs the operands themselves. After a trap they have to be
built again, and the design's log builds only what was committed. A body of a preview, of an edit that was
refused or of a batch that was rolled back, and a tool made for one operation, are in no log. To rebuild those,
the client has to know which request made each live body, back to requests that take only data. KM1 decides
whether the client always keeps that list or keeps it only while tracing is on; it costs memory for every live
body. Without it, the file after a trap names the operands it could not rebuild and is marked incomplete, and
nothing presents it as a reproduction.

**A report to OCCT's maintainers.** Their contribution guide asks for a minimal example in C++ or as a script for
their test tool. A shim function is a short C++ recipe, so the failing recipe with its bodies as shape files is
that example. The research session of 2026-12-23 did this by hand for five bugs and ran each natively on 7.9.3,
8.0.2 and the development branch, which also answers whether upstream has fixed it. Upstream solidcraft has the
same for its kernel: a failed operation is written as a "kernel case" that holds only the failing call and the
bodies it took, and replays on the kernel alone (`crates/kernel-api/src/kernel_case.rs`). KM1 reads it before the
file's format is named.

**Tracing on request.** A session option records every operation with its stages and times, every call into the
shim, and every request in order with the files it read. It is off by default and costs nothing then. It answers
"why did this take twenty seconds" and "which attempt built it", and its list of requests reproduces a failure that
depends on what the session did before.

**Nothing leaves the computer by itself.** NuoCAD sends no crash reports today (`plugins/nuocad/PRIVACY.md`: "no
telemetry, no analytics, no crash reports"), and this plan keeps that. A reproduction file contains the user's
geometry. It is a file the user or an agent saves and chooses to pass on.

**Who gets it, and when.** From KM2 on, the thin adapter puts the debug record on `KernelFailure`, so that tests,
logs and the kernel lane have it. KM7 brings it to commands: the UI shows the sentence, keeps the record behind it
and offers to save the reproduction file; an agent gets the record with the failed command's result and can save
the file too (`AGENTS.md`, "Agent parity"). The MCP debug window (`src/bridge/debug.ts`), which shows every call
agents made, is a candidate place to show a session's trace.

## Following OCCT

- **One pin for each build that is distributed.** The `occt` line of `licenses/sources.txt` names the archive of
  the OCCT inside replicad's build, by commit and SHA-256, for the licence. The kernel's build gets a line of its
  own and reads it, so what is built is what is offered as source. The line for replicad's build stays until step
  KM4 removes replicad: while both adapters are distributed, each keeps its exact source, also after the kernel's
  pin has moved. The 8.0.2 build of today's package, if it is published, gets a name and a hash of its own and a
  line of its own with its sources, flags and patches.
- **One identity for each built module.** A change to `kernel/` alone gives another module, and with it other
  material for building that module again, while OCCT's pin stays where it is. Today's source release is named
  by a hash of `licenses/sources.txt` (`lgpl-sources-<hash>`, `lgplSources` in `vite.config.ts`), which such a
  change does not move. A module's identity is therefore a hash over everything it was built from: OCCT's pin
  and the patches, the sources under `kernel/`, the lock file of the Rust crates, the versions of Rust and
  Emscripten, and the flags. The module, its source archive, its symbols file and its list of licences carry
  that one name, `build_info` answers with it, and the kernel's line in `licenses/sources.txt` names it, so that
  the source release moves when the kernel does. KM1 built this with the fetch script (`scripts/kernel/module-id.sh`),
  but for that line, which comes with the first published module: the deployment fetches every line of the file. The sketch file gets an
  identity of its own in the same way, from upstream's pin, `kernel/sketch`, the lock file and the version of
  Rust, so that a move of upstream's pin gives another solver file and leaves the kernel's module as it is.
- **The first build matches what `main` ships then,** in OCCT's commit and in the flags
  (`-O3 -msimd128 -fwasm-exceptions`), so that the old and the new adapter are compared on the same OCCT. Today
  that is 8.0.1 (`b8f597c6`). The owner said on 2026-12-23 to move to 8.0.2; a build of today's package on 8.0.2
  exists on the owner's machine; decision 2 gives it its place, an asset of a GitHub release, and it is not
  published yet.
  Other flags (`-Oz`, link-time optimisation) are tried after KM3, as changes of their own.
- **Today's build is patched.** opencascade.js applies nine patch scripts (`src/patches/patch_*.py` at its pinned
  commit `341fa789`). The research session of 2026-12-23 read them while building 8.0.2: two of the patched files
  changed in 8.0.2, and four patches answer real faults of OCCT: a crash when a meshed shape is converted to
  B-splines again (not reported upstream), the order of an offset's faces (an open pull request upstream), the unit
  of a material's density in STEP (reported upstream), and a circle construction that finds one circle of two
  (fixed on upstream's development branch). KM0 reads all nine. Those that change OCCT's results are
  carried as numbered patch files, each with the upstream issue it answers, and each goes when upstream has it.
- **Fixes go upstream first.** NuoCAD's own fix to OCCT is an issue and a small pull request to OCCT, which needs a
  contributor agreement signed by the owner. A fix NuoCAD needs sooner is carried as a numbered patch in the same
  way and goes when upstream has it. Four bugs were reported on 2027-01-02, with C++ cases and no fix of NuoCAD's own
  ([`../opencascade-bugs.md`](../opencascade-bugs.md)); what is sent is the owner's decision, not a step of this plan.
- **A bump is a procedure** (KM5): `scripts/occt-bump.sh` moves the pin, rebuilds, and runs the kernel's tests, the
  recorded sessions and the BenchCAD lane. Its report sorts what moved: nothing, names, geometry within tolerance,
  geometry beyond it. Golden files are recorded again only with the reason in the commit, as `AGENTS.md` asks. The
  2026-12-23 session did one bump by hand: on 8.0.2 one recorded session of all moved (`surface-tools`, by a fix to
  how a patch's error is reported), and no code had to change.
  *(Built 2027-01-01; [`../kernel-api.md`](../kernel-api.md), "Moving to another release of OCCT".)* The first look at 8.0.2
  renumbered like faces in 42 tests, because rounding had chosen between mirrored places. They are numbered by steps of
  10⁻⁵ mm since, and after that no name moved.
- **The pin is at 8.0.2** (2027-01-01, `83f9abe9`), accepted by the owner that day after seeing what moved. In the 25,488 calls
  of the frozen set no name differs and no geometry beyond the tolerance. One recorded session moved, `surface-tools`: a
  smooth patch between walls, tangent to them and crowned, lies up to 0.13 mm elsewhere (122.979 mm² before, 122.985 after) and is
  nearer to the symmetry of its rim (0.041 mm off before, 0.009 after).
- **Upstream's fixes are seen early.** From KM1 on, the kernel lane also builds the module at OCCT's newest release
  and reports the differences, without changing the pin. The pin first moves after KM3, when the two adapters no
  longer have to agree.
- **What upstream promises:** 8.0.2 says that "public C++ interfaces and class layouts of 8.0.1 are preserved", so
  the shim should compile unchanged across maintenance releases. 8.1 is due on 2027-01-15.
- **How long a build takes.** OCCT built for WebAssembly with today's class list took 73 minutes on a busy Mac
  (2026-12-23). Upstream's native build of the modelling and STEP toolkits takes about 8 minutes
  (`vendor/occt-capi/README.md`). KM0 measures the module's own.

## Build, the test lanes and licences

- **Toolchain.** Rust's `wasm32-unknown-emscripten` target, with Rust and Emscripten pinned in the repository
  (`kernel/rust-toolchain.toml`, a version file for Emscripten) and a container image that holds both. The two must
  match in version and in the flags that change the binary interface; a mismatch is undefined behaviour (the
  research, "The toolchain for a wrapper"). Rust's published standard library is built with whatever Emscripten was
  newest on that day, and which one is not written down per release. KM0 writes down the pair, the flags, and how it
  established that they match. If that cannot be established, the fallback is building the standard library, which
  needs a nightly compiler; decision 4 treats that as a no-go unless the owner accepts it.
- **The regular lane does not change.** `scripts/test.sh --all` uses a built module that was fetched once, like the
  packages. It fails with one clear line when the module for the checked-out kernel sources is missing.
- **A lane of its own.** `scripts/test.sh --kernel` builds the module and runs the Rust tests; it needs cargo and
  Emscripten, or the container. CI runs it when `kernel/` or the OCCT pin changes, and hands the built module to the
  other jobs of the same run.
- **Three rules for built modules,** which are kept as assets of GitHub releases (decision 2): a pull request that
  changes `kernel/` is tested against the module built from that change; what ships is what was tested; nothing needs
  cargo to run the regular lane.
- **The licence side starts with the first published module,** which is KM1, because modules are stored as
  release assets (decision 2). A published module is a distribution of OCCT, linked with NuoCAD's own code. A
  module that CI keeps where others can download it is published too, so KM0 keeps its module inside the jobs of
  one run and its report says how. What follows is a reading of the licences' texts and of this repository's
  files, not legal advice. From the first published module on:
  - **NuoCAD's own kernel code** carries MIT or Apache-2.0 at the recipient's choice (decision 1).
  - **What the kernel takes over from others keeps its licence,** and a translation into Rust does not change
    that. Six of the geometry files hold material from solidcore, which is under Apache-2.0 alone
    (`ATTRIBUTION.md`, "Material from solidcore": `spacePath.ts`, `chamferSides.ts`, `heightFill.ts`,
    `matchSide.ts`, `taperclose.ts`, and one function of `twist.ts`). Their Rust translations stay under
    Apache-2.0, with solidcore's notice and a note in each file that it was changed (section 4 of that licence);
    no recipient can take them under MIT. The shim's recipes that come from replicad keep replicad's MIT notice.
    Decided 2026-12-27: the six sit in a crate of their own, `kernel/geom-solidcore`, which says Apache-2.0, so
    that "MIT OR Apache-2.0" is true of every file in the other crates ("The geometry that follows solidcore"
    below).
  - **The repository has to say that `kernel/` is licensed apart,** and two licence texts in a folder do not say
    it. The root `LICENSE` puts all of NuoCAD under the Business Source License and excepts only "third-party
    material listed in NOTICE and ATTRIBUTION.md", which NuoCAD's own kernel is not. `package.json` declares
    `BUSL-1.1` and lists the files the package holds, without `kernel/`. Before the first module is published,
    the root `LICENSE` and `NOTICE` name `kernel/` as the owner's own code under other terms, and each crate's
    manifest states its licence.
  - **The generated TypeScript types take the kernel's licence** (decided 2026-12-27), so that another project
    can call the kernel from TypeScript. They are made from `kernel/api`. The plan reads the answer as covering
    the hand-written client of `nuocad/kernel` they are used through, which it had proposed together with them.
    The adapter to `GeometryKernel` stays under the Business Source License. `src/` is under that licence as a
    whole today, so KM1 puts the generated types and the client where their licence is plain: in a folder the
    root `LICENSE` names, with the licence in each file's header.
  - **Each published module has an archive beside it** with what a recipient needs to build the module again
    with a changed OCCT (LGPL 2.1, section 6): OCCT's source at the pin, the patches, NuoCAD's kernel sources or
    their object files, the build scripts and the toolchain versions. Open CASCADE's exception concerns what a
    program takes in from OCCT's header files; it does not lift section 6 for a file that links the library in.
    `scripts/lgpl-sources.sh` grows to make and check the archive, under the module's identity ("Following
    OCCT").
  - **The written offer grows with it.** nuocad.com's offer covers the source of the LGPL libraries and the
    scripts that build them (`sourceOffer` in `vite.config.ts`). For a file that links NuoCAD's code with OCCT,
    it also has to cover what linking the two again takes; the offer, `NOTICE` and `docs/deploy.md` then name
    that archive.
  - **The kernel lane proves it:** it builds the module from that archive with one line of OCCT changed. And it
    checks what is handed out, not only the repository: the release archive, the package's tarball, the desktop
    app and the agent plugin each hold the licence texts and notices for what is in them, and the link to the
    archive of the module they carry.
  - **Each published file comes with a list of what is in it:** every library and crate, its licence, its
    notices and the licence texts, and the notice the LGPL asks for (section 6). That holds from the first
    published module, not from the switch.
- **The sketch file has obligations of its own.** It holds no LGPL code, but upstream's crates are MIT or
  Apache-2.0 and the crates of its solidcore workspace are Apache-2.0, whose `NOTICE` credits NVIDIA. Both
  licences ask that their text and notices travel with the file, and Apache-2.0 asks that changed files say so. The
  same list is made for it before step KS3 publishes it. NuoCAD carries the Apache-2.0 text and solidcore's notice
  already (`licenses/Apache-2.0.txt`, `NOTICE`), since 2026-12-27 and for the solidcore code it rewrote in
  TypeScript; the sketch file is the first to hold solidcore's crates compiled.
- **At KM3 and KM4,** when what users get changes: `NOTICE`, the app's `licences.txt` and `licenses/sources.txt` name
  NuoCAD's own build of OCCT; replicad's and opencascade.js's source archives go at KM4. `scripts/lgpl-sources.sh`
  checks the installed packages by name and version (`replicad-opencascadejs 1.2.1` today) and changes with them.
- **How upstream reads the same licence.** Its OCCT experiment keeps OCCT in a library of its own, linked
  dynamically, "so it stays a separate, replaceable library", and says that OCCT "is never linked statically into a
  SolidCraft binary, and there is no wasm build of it" (`vendor/occt-capi/README.md`). This plan links statically
  into one file and answers section 6 with the archive above. Decision 1 had upstream's shape as its last option;
  the owner chose a permissive licence for NuoCAD's kernel code, in one file.

### The geometry that follows solidcore

The owner asked on 2026-12-27 how unique the six files are, whether they could be written again as NuoCAD's own,
and whether there is another way out of this corner of the licence. What was looked at, in upstream's checkout
at the pin `0b976da3`. It is a reading of the licences' texts and of upstream's file headers, not legal advice.

- **They are small and plain.** Five files of 880 lines together and one function of `twist.ts`: points and
  tangents along the pieces of a path, which face a chamfer's first distance runs along, a loop filled with a
  height field, which side of a face a surface match moves, and where a taper closes a profile. None calls
  OCCT.
- **Three already differ from upstream on purpose,** because OCCT differs from solidcore. The chamfer's side
  goes by a face's role where upstream goes by its kernel's order. The fill is "ported in method". The taper
  reads the closing off the profile where upstream reads it off the walls it builds.
- **None follows NVIDIA's code, as far as the headers say.** solidcore is under Apache-2.0 alone because it is
  a port of NVIDIA's SMLib, and by its own rule every ported file names its NVIDIA source in its header. The
  files the six follow name none: `path.rs` of the crate `cad-geom` (which "belongs to no kernel"),
  `chamfer_side.rs` (headed "Not upstream (solidcore's)"), `fill.rs` and `loop_dome.rs`, and `match_side` in
  `eval/surface.rs`. The sixth, the taper's walls, ports a change that solidcraft's authors made in their own
  fork of SMLib. The fill was published under "MIT OR Apache-2.0" in solidcraft's own crate
  (`crates/geom/src/fill.rs`, October 2026) before it moved into solidcore's workspace.
- **The list does not stay at six.** `ATTRIBUTION.md` names twenty units that follow solidcore, fourteen of
  them outside `src/kernel/`, and every port iteration can add to it.

What follows from it:

- **Writing them again is not taken.** It is possible, since they are small. But NuoCAD's rule is to match
  upstream, its tests hold these functions to upstream's values, and every change upstream makes to them would
  have to be written again the same way. The result drifts back to upstream's while following upstream gets
  harder with each file, and the port ledger keeps saying where it came from. Whether a rewrite by someone who
  has read the original is free of it at all is a lawyer's question.
- **A crate of its own is the ordinary answer, and it is decided.** A Rust project under "MIT OR Apache-2.0"
  with a dependency under Apache-2.0 alone is common, and `kernel/geom-solidcore` is that dependency. It costs
  a recipient one thing: whoever needs the MIT option for all of the kernel, to combine it with code under the
  GPL 2.0 alone for instance, cannot have it for this crate. Everyone else keeps one more notice. The crate is
  also the home for what later port iterations take from solidcore, so the corner has a place and does not
  spread.
- **Asking upstream could make the corner smaller, and is the owner's to do.** solidcraft's authors hold the
  rights in what the six follow, and license solidcraft itself under "MIT OR Apache-2.0". One question to them,
  whether `cad-geom` and their own additions in solidcore's workspace may be used under MIT as well, costs
  little and loses nothing. It cannot empty the crate for good: what a later iteration takes from a file that
  does port NVIDIA's code stays under Apache-2.0 whatever upstream answers. Kept in `TODOS.md`; no step waits
  for it.
- **Not taken: Apache-2.0 alone for the whole kernel.** It removes the corner by giving up the MIT option
  everywhere, which the owner asked for (decision 1).
- **Not taken: upstream's Rust files in place of the translations.** Following upstream would become a copy
  for these files. It is decision 5's second option, which the owner declined: four of the six sit on
  solidcore's own types, and three differ from upstream on purpose. For the two units that follow `cad-geom`,
  which uses no kernel's types, the question can come back where they are translated (step KM2, family c).

## The sketch solver

The owner asked on 2026-12-27 whether PlaneGCS, the sketch solver, should be wrapped in the same way as OCCT, and
decided the same day: "use one api, wrap PlaneGCS's C++ ourselves, polyfill with rust what we need for the optimal
api, then later replace everything with rust". The owner then asked how manageable the Rust solver is, and with
the measurement below decided: "use upstreams rust sketch solver directly in rust", and "having occt kernel and
sketch solver separated is ok".

### How the solver is used today

| | OCCT today | PlaneGCS today |
|---|---|---|
| The interface NuoCAD's code calls | `GeometryKernel`, 74 methods | `SketchSolver`, three methods (`src/sketch/solver.ts`) |
| What crosses | Objects that live in the kernel's memory and must be freed | Plain data: a sketch model in, a report out |
| State kept between calls | Every body | None: each solve builds its system and destroys it |
| After a crash | Every later build is refused until a reload (until 2026-12-30) | The solve that aborted fails, the module is replaced, and a later solve works; nothing is asked again by itself (`tests/planegcs-restart.test.ts`) |
| Size | 22.9 MB | 0.48 MB (0.14 MB with brotli) |
| When it loads | Late; solids wait for it | First; a design without bodies starts on it alone (`src/runtime/lateKernel.ts`) |
| The code that talks to it | One file of 14,436 lines | One file of 1,084 lines and six helpers of 961 |
| Who builds it | A third party (`replicad-opencascadejs`) | A third party (`@salusoft89/planegcs` 1.3.0: FreeCAD's solver, with about a dozen text replacements in its C++ and generated bindings) |

**What is wrong with it today** (`TODOS.md`):

- The third party's build has a fixed memory of about 22 MB and aborts past it. NuoCAD therefore refuses, before
  the solve, a connected group of more than 600 unknowns and a solve of more than 2,000 in all
  (`MAX_GROUP_UNKNOWNS`, `MAX_SOLVE_UNKNOWNS` in `src/sketch/planegcs.ts`); a sketch may hold 10,000 entities.
  Since 2026-12-22 the parts of a sketch that already stand solved go in as constants, so 225 separate rectangles
  solve in 28 ms; an older figure of about 1,800 entities no longer describes it. The check still counts those
  constants, and it counts unknowns, not equations, which is what the memory depends on; imported drawings have an
  estimate of their own (`src/sketch/drawing.ts`). More memory alone would not lift these guards: they are
  NuoCAD's, and change with the solver ("planegcs runs out of memory far below MAX_ENTITIES", "planegcs's size
  check does not count equations").
- It moves points differently from upstream's solver when a dimension changes ("What planegcs moves least differs
  from upstream's solver").
- What it lacks is spelled out in its own terms, in TypeScript: ellipses, patterns, mirrors, arcs that close a
  cycle, distances to a circle's far edge, tangency and curvature at a spline's end.

### What is decided (2026-12-27)

1. **One API.** Solving a sketch is a request of the kernel's API like any other: the same envelope (`Done`,
   `Failure`), failures as data, the debug record, a budget, generated TypeScript types and schemas, one package
   (`nuocad/kernel`), one build and test lane. A solved sketch's curves are the profiles an extrude takes, so
   sketches and solids share those types.
2. **The solver is upstream solidcraft's Rust solver, used directly.** It is compiled as it is, not ported to
   TypeScript and not reached through PlaneGCS. PlaneGCS's C++ is not built in this repository: today's package
   stays as it is until the Rust solver takes its place (step KS3), as the fallback and the comparison.
3. **Rust fills what the solver lacks** (the table below).
4. **The kernel and the solver are separate files** behind the one API.

**One API, two files.** One API is one set of types and one way to call. Two WebAssembly files sit behind it: a
small one for sketches, loaded first, and the large one for solids, loaded late, as today. In one file, sketching
would wait for a download of about 23 MB where half a megabyte is enough today, and a trap in either part would
end the other. The sketch file is plain Rust and needs no Emscripten; the kernel's file needs it for OCCT's C++.

The two files are linked, loaded and restarted apart, and each has its own memory:

- **Who decides which file answers:** the TypeScript client, by the request's `op`. A solve needs no session,
  because it keeps nothing between calls: the sketch goes in, and the solved sketch (positions and radii) comes
  back with the report.
- **A panic is a trap in the sketch file, and the file is loaded again.** Rust built for
  `wasm32-unknown-unknown` aborts on a panic by default. So there is no `Internal` failure there, and the
  kernel's promise that a caught panic leaves the session usable does not hold and does not need to: a solve
  keeps nothing. What follows is today's behaviour kept, as data (`PlanegcsSolver.guarded` in
  `src/sketch/planegcs.ts`), and it is not a retry:
  - the solve that trapped fails, with `Crashed` and `retried: false`;
  - the client loads a fresh instance, and a solve that arrives meanwhile is refused by name, as
    `SolverRestarting` is thrown today; replay does not keep that refusal as the step's result;
  - a load that fails leaves the solver marked broken, and the next solve tries the load again;
  - two traps in a row are two failures, each followed by a fresh instance;
  - the two other calls of `SketchSolver`, which answer what is determined and which coordinates are free, end
    the same way.

  Nothing is asked again by itself. A solve starts from nothing, so the same sketch traps the same way on a
  fresh instance, unlike a kernel whose earlier calls left something behind.
- **Readiness.** The worker starts both downloads together and says it is ready when the solver has loaded, as
  today (`src/runtime/worker.ts`). A design without bodies never waits for the kernel's file.

The envelope is one, and what its parts mean differs between the two files:

| | The kernel's file | The sketch file |
|---|---|---|
| A session | One design's bodies | None: a solve keeps nothing |
| `Internal`, a panic that was caught | Yes, and the session stays usable | Never: a panic is a trap |
| `Crashed`, which the client writes | The instance is dead; a new one starts and the design is built anew ("Crashes and recovery") | The file is loaded again and a later solve works |
| `OutOfMemory` | Where the C++ reports it | Never: an allocation that fails is a trap. A sketch that is too large is refused by name before the solve |
| `Stopped` and the budget | A deadline in time, for the operations OCCT lets a caller stop | A budget of work only, until KS0 shows more ("Stopping a solve"). KS1 gives `Budget` its field for work |

**The sketch model stays TypeScript.** `src/sketch/model.ts`, the editing commands and the profile search run in
the UI thread as well as in the worker. Only solving moves under the API.

### What the Rust layer adds for sketches

| Gap | Today | In Rust |
|---|---|---|
| NuoCAD's constraints in the solver's terms | `planegcs.ts` and its six helpers, 2,045 lines of TypeScript | Most of it goes: upstream's solver has ellipses, patterns, mirrors and distances to a far edge itself. What remains is a mapping between NuoCAD's sketch model and upstream's, with `radius_gap`, which upstream lacks, `circle_distance`, which looks like upstream's `CircleCircleDistance`, and links |
| What an edit hands the solver | The sketch and the points held for this solve | Upstream's solves after an edit also take the driving values from before the edit, the stored solved positions and the linked geometry (`solve_after_edit`, `solve_after_link_move`). NuoCAD's interface carries none of them. KS0 says what `SketchSolver` and replay must hand over |
| A sketch that is too large | A refusal before the solve by a check that does not count equations; past it, the module aborts | A refusal as data from a check that counts what the solver's memory depends on, and memory that grows |
| Which coordinate is free | `freedoms`, NuoCAD's addition to upstream's report, probed in TypeScript | In Rust, beside the solver's own analysis |
| What a report names | Hidden helper primitives carry tags so that no report names them | The report names NuoCAD's constraints only, by construction |
| A crash | The solve that aborted throws an error and the module is replaced; a solve that arrives while it loads gets `SolverRestarting`. The caller may ask again | The same, as data: `Crashed` with `retried: false`, then a refusal by name while the file loads ("One API, two files"). A sketch is small and its request holds all of it, so its reproduction file is always complete |
| A solve that takes too long | Nothing ends it; PlaneGCS offers a limit on iterations only | A budget of work, which upstream's solver counts (`Budget`), though some of its iterations are counted without being stopped. A stop from outside and a deadline in time are two further things, and neither is promised ("Stopping a solve", below) |
| Which strategy ran | DogLeg, then two more methods for sketches of at most 150 points, and an ellipse's two layouts in turn, decided in TypeScript | Upstream's solver decides, and the debug record names what it did |
| The same movement as upstream | Differs | Expected only when upstream's solves after an edit are called with what they take (the row above). KS0 shows whether it holds |

**Stopping a solve** is three things, and the request offers only what is shown to work:

- **A budget of work.** It is the same on every machine, so a saved design solves the same everywhere. This is
  what a solve request carries.
- **A token that is cancelled.** Upstream's solver reads a cancel token at every iteration and at every pivot of
  its linear solve (`crates/sketch/src/cancel.rs`). It reads it inside the running solve. A worker that is busy
  in that solve takes no message, so nothing outside can cancel the token, unless the worker shares memory with
  the page, which needs cross-origin isolation. Upstream's token that cancels after a chosen number of reads
  (`after_polls`) shows in a test that the solver gives way. It does not show that anything can make it.
- **A deadline in time.** Possible only if a read of the token can look at a clock, and whether that works
  without changing upstream's crate is not known. Until KS0 has shown it, a solve request takes no `deadline_ms`,
  and the API does not promise a time limit because the envelope has a field for one.

### The Rust solver exists and runs as WebAssembly (measured 2026-12-27)

Upstream solidcraft's solver is Rust: the crate `crates/sketch` (MIT or Apache-2.0), read and built at NuoCAD's pin
`0b976da3bc24`. The porting guide planned to port it to TypeScript "later, as `PortedLmSolver`". With a Rust
workspace in this repository it can be compiled as it is.

| Question | Result |
|---|---|
| Does it compile to WebAssembly unchanged? | Yes. `cargo check -p solidcraft-sketch --target wasm32-unknown-unknown` passes with upstream's kernel (the feature `solidcore`, 71 s) and without it (23 s). Upstream checks this itself (`cargo xtask wasm`) |
| Does it run? | Yes. A throwaway module with one exported function, built for release without upstream's kernel, has no imports and solved a sketch in Node: a slanted line asked to be horizontal, 10 mm long and 3 mm right of the origin came back so, in 4 iterations, with one degree of freedom left. 6 ms for the first solve, 0.04 ms for each of 200 more |
| How large is it? | 1.72 MB (0.37 MB with brotli) without upstream's kernel. 7.26 MB (1.60 MB) with it |
| How much code is it? | 14,146 lines in the thirteen files of the solver (`solver.rs` with 6,991, about 1,070 of them tests), in a crate of 85,145 lines with 1,008 tests under `src/` |
| How fast does upstream change it? | 102 commits touched those thirteen files from 2026-11-27 to 2026-12-27. `solver.rs` had 2,430 lines when NuoCAD first read it |
| Does it fit NuoCAD's sketches? | Partly known. By name, 31 of NuoCAD's 33 kinds of constraint are among upstream's 39; `circle_distance` looks like upstream's `CircleCircleDistance` and `radius_gap` has no counterpart. Points held for one solve, a point dragged toward a target, and the determined, redundant and failing constraints are in its interface. Its solves after an edit take more than NuoCAD's interface hands over ("What the Rust layer adds for sketches") |
| How large a sketch does it take? | 4,000 unknowns in one connected group (`MAX_COMPONENT_VARS`) |

What follows:

- **A port to TypeScript is not manageable.** It would follow code that changes almost three times a day.
- **Taking it as Rust is.** An update is a move of the pin NuoCAD already keeps for upstream, and a test run.
- **It needs upstream's kernel for free-form curves.** The solver asks the kernel for the nearest point on a
  spline and the direction there, and the crate's curve code reaches the kernel for fitted Bézier pieces,
  periodic splines and the conversion to NURBS (`solidcraft_kernel::curves`). Without the feature `solidcore` some
  of those calls refuse ("this build has no geometry kernel") and others answer with nothing or with a fallback
  value, which a caller can take for geometry. A test that looks for errors would miss that. Sketches with
  free-form curves therefore need the larger build, or those functions from NuoCAD's own Rust geometry, which
  means a change to the copy of upstream's crate whose size is not known until they are listed. Only a sketch
  without splines was run.
- **Its licences.** The crate is MIT or Apache-2.0. It builds on `cad-geom` and `cad-values` from upstream's
  solidcore workspace, which are Apache-2.0 alone. `NOTICE` reproduces solidcore's notice and
  `licenses/Apache-2.0.txt` holds the licence text since 2026-12-27 (#138), for the solidcore code NuoCAD rewrote
  in TypeScript. Step KS3 adds the crates the sketch file holds to `NOTICE` and `ATTRIBUTION.md`.
  The README's "porting behaviour and data, not Rust" no longer holds for the solver, and KS3 says so there.
- **Not measured:** NuoCAD's sketch tests and recorded sessions on it, its speed on large sketches beside
  PlaneGCS, and what of `SketchSolver` it lacks (`freedoms`, a radius dragged toward a target). Step KS0 measures
  these ("KS0 in more detail").

### What a solver change does to designs that exist

A saved design holds its log, and opening it replays the log: every sketch command is solved again by the solver
that is installed. Where a sketch is not fully constrained, another solver can find another valid answer: a hole
sits elsewhere, a profile changes, a later step refers to something that moved. Recording the golden files again
protects the tests. It does not protect a user's file. The same holds for every later move of upstream's pin,
because upstream changes its solver almost daily.

So step KS3 needs a rule for designs made before it, and pin moves need the same rule afterwards (decision 11).
The owner's rule, given on 2026-12-27, is to accept it: a design whose sketches are not fully constrained may
open with points elsewhere, and the release notes of step KS3 say so. Nobody has used NuoCAD for real work yet,
so there are no designs to protect. Step KS0 still reports how many of the recorded sessions and demo designs
come out with other positions or other bodies, as a measure of how much a move of the pin can change.

### Why PlaneGCS's C++ is not built here

The owner first said to wrap PlaneGCS's C++ in this repository, and decided against it once upstream's Rust solver
had been measured. What was weighed:

| | PlaneGCS's C++ first, then Rust | The Rust solver directly (decided) |
|---|---|---|
| A second C++ library | FreeCAD's PlaneGCS (about 450 KB of C++ in eleven files) with the Eigen and Boost headers, pinned, patched, built and offered as source. `licenses/sources.txt` pins the third party's copy of it today | None |
| Code moved to Rust and deleted later | The 2,045 lines that translate NuoCAD's constraints into PlaneGCS's terms | None |
| The size limits | The memory can grow with the C++ build; NuoCAD's guards still have to change | Upstream's limit of 4,000 unknowns in one group at KS3, when NuoCAD's guards change with it; until then today's limits stay |
| Positions in sketches that are not fully constrained | Stay until the Rust solver arrives | Change to upstream's at KS3; recorded sessions that moved are recorded again |
| The sketch file NuoCAD builds | Holds LGPL code until the Rust solver arrives, so it needs its source archive | Holds no LGPL code |

If step KS0 (the solver gate) shows that upstream's solver cannot serve NuoCAD's sketches, today's PlaneGCS package
stays as it is, and the question comes back to the owner with KS0's numbers.

## Steps

Started on 2026-12-27 with the two gates, KM0 for the kernel and KS0 for the sketch solver (decision 7). Every
other step waits for its gate's go, which is the owner's ("What runs side by side", below the tables).

Sizes are relative agent effort, as in the remote-runtime findings: S, M, L, XL. KM0's last measurement (what it
took) turns them into hours.

| Step | Builds | Needs | Size |
|---|---|---|---|
| **KM0 The gate** | The toolchain, proved in CI by the kernel lane's first job. One slice through every layer, with its names and refusals in Rust, its generated TypeScript types and the first form of the harness that runs both adapters. The measurements below. A report for the owner's go or no-go. How each result is measured is fixed by a piece of work of its own, apart from the slice. Its module is not published and stays inside CI's jobs | the owner's word to start (decision 7), given 2026-12-27 | L |
| **KM1 The API** (built 2026-12-28) | `kernel/api` complete, as types, the debug record among them. Who holds a body and when it is released, and how exact and mesh bodies sit side by side. What JSON cannot carry, each with its answer. The changes to today's interface, each decided, and those today's adapter can express landed on `main` over it. The generated TypeScript and schemas, and the type test against `src/kernel/types.ts`. `docs/kernel-api.md`. The harness for all methods, with paired bodies, and every test file sorted into one of three kinds with what it becomes ("KM2 in more detail"). The build and fetch scripts, which give each module one identity and write its symbols file, the checked builds and the source archive. What the repository's licence files say about `kernel/`, before the first module is published. The second build at OCCT's newest release, as a report | KM0 go | L |
| **KM2 The operations,** in six families (built 2026-12-29) | Per family: the shim's functions with their part of the debug record, the operations in Rust with names, refusals and checks, the geometry in `kernel/geom` they use, their tests. Done when both adapters agree on every test and recorded session that uses the family, and the family's tests that cannot run on another adapter have their replacement or their reason to go | KM1 | XL |
| **KM3 The switch** (built 2026-12-29, [report](../kernel-km3-switch.md)) | First, every test and recorded session runs on the module alone; the old adapter's own tests keep running on it until KM4. Then the new adapter is the default. The old one stays selectable until KM4. The package exports the kernel API (`nuocad/kernel`). Golden files recorded again only where a difference is explained. Everything that names the packages or starts the old kernel: `src/runtime/worker.ts`, `src/runtime/load.ts`, `src/lib/index.ts`, which exports `initReplicadKernel` to embedding apps, the scripts that start a kernel themselves (`scripts/bench.ts`, `scripts/bench-sketch-edit.ts`, `scripts/project.ts`), the release fixtures in `scripts/tests/run.sh`, which look for a file named `replicad_single-*.wasm` and its compressed copy, `vite.config.ts`, `scripts/package-check.sh`, the agent plugin's lock (`scripts/plugin-runtime-lock.sh`), `scripts/lgpl-sources.sh`, `NOTICE`, the licence files, `ATTRIBUTION.md`, the library's peer dependencies, `README.md`, `docs/library.md`, `docs/cad-api.md` §7, `docs/release.md`, `docs/desktop/explanation.md`, and `scripts/build-release.sh`, which fails today without replicad's OCCT file. Checked by the release build, an embedding host's bundle, the plugin's installation and a headless start, for each combination that is supported | all of KM2 | M |
| **KM4 Remove replicad** (built 2026-12-31, "KM4 as built") | The old adapter, the tests of its inside, `replicad` and `replicad-opencascadejs` go. `types.ts` holds no hand-written copy of a generated type. The TypeScript copies of geometry that nothing outside the kernel uses go; their tests moved to Rust in KM2 | KM3 | S |
| **KM5 Following OCCT** (built 2027-01-01) | `scripts/occt-bump.sh` and its report; the first move of the pin | KM3 | S |
| **KM6 Crash recovery,** built in a lighter way on 2026-12-30 ("Crashes and recovery", "As built") | The heavier design, not built. After a trap: recovery records outside the instance, a fresh instance inside the same worker or process, the same change retried once, a notice in the command's result for the UI and for MCP alike, and a reproduction file that holds the bodies' bytes ("Crashes and recovery"). Hangs are not part of it | the owner's yes, asked again; all of KM2; KM0's ninth measurement | L |
| **KM7 The app on the new API** (built 2027-01-01, "KM7 in more detail") | `src/ops` and `src/runtime` call sessions and requests. Failures as data, time limits, debug records and reproduction files reach commands, the UI and MCP tools; crash notices too where KM6 is built. The geometry kept twice ends for callers that run beside the kernel | KM4 | L |
| **KR0 A Rust kernel measured** (decision 9) | The gate's slice of the API served by solidcore, upstream solidcraft's Rust kernel at the pin, in OCCT's place, as a test-only module. It replays by itself every recorded session that uses only the slice and reads a named list of NuoCAD's STEP files; no body crosses between the two kernels ("KR0 in more detail"). A report: what passes, what differs and by how much, each kind of difference apart, the size raw and compressed, the speed beside OCCT on one machine, and what it took. Nothing of it ships and no other step waits for it. Each further kernel (OCCT-Rust, springrep) is asked for again. Its last detail is written on the day it starts | KM0 go; beside KM1 | L |

The sketch solver's steps ("The sketch solver"). KS0 needs no C++ and no Emscripten, so it can run beside KM0.
There is no KS2: it was the step that built PlaneGCS's C++ in this repository, dropped on 2026-12-27.

**The sketch steps stand without the kernel's.** KM0 decides the kernel's steps (KM1 to KM7 and KR0); KS0
decides the sketch steps. The two sides share three things, and whichever starts first builds them: the envelope
and the generator of the TypeScript types in `kernel/api`, the fetch script, and the publishing of a built file
as a release asset with its list of licences. If the kernel's steps are not started or end in a no-go, KS1
builds those for the sketch file alone, with cargo and without Emscripten or OCCT.

**Where the two solvers are compared.** Neither gate publishes its module, and the regular lane has no cargo.
From KS0 to KS3 the comparison of the two solvers therefore runs in the kernel lane (`scripts/test.sh --kernel`,
whose sketch part needs cargo only), in CI and for whoever has cargo. The regular lane keeps running PlaneGCS
alone. KS3 publishes the first solver file as a release asset, and from then on the regular lane fetches it once
like the kernel's module.

| Step | Builds | Needs | Size |
|---|---|---|---|
| **KS0 The solver gate** | Upstream's solver at the pin as a test-only module, fetched by commit, with nothing of it copied into this repository; an adapter that hands it NuoCAD's sketches through `SketchSolver`. The measurements of "KS0 in more detail", and a report for the owner's go or no-go. Its module is not published | the owner's word to start (decision 7), given 2026-12-27. What it must show is the plan's proposal until the owner changes it | M |
| **KS1 Sketches in the API** | The solve request, its report and the sketch's types in `kernel/api`, with the generated TypeScript. `SketchSolver` becomes an adapter over the request, as `src/kernel/module.ts` is for solids. The debug record and the reproduction file of a solve | KS0's go. `kernel/api` and the generator: from KM1 where the kernel's steps run, and built by KS1 for the sketch part alone where they do not | S |
| **KS3 The Rust solver** (built 2026-12-28, "What was built (KS3)") | Upstream's solver behind the same request, published as a release asset with its list of licences. Both solvers run side by side in the kernel lane until they agree or a difference is explained. Then the Rust one is the default, recorded sessions whose positions moved are recorded again with the reason, and PlaneGCS goes with its translation and with everything that names its package: the peer dependency an embedding app installs today, `initPlanegcsSolver`, which `src/lib/index.ts` exports and three scripts call (`scripts/bench.ts`, `scripts/bench-sketch-edit.ts`, `scripts/project.ts`), `NOTICE`, its line in `licenses/sources.txt`, `scripts/lgpl-sources.sh`, `scripts/package-check.sh`, the plugin's lock (`scripts/plugin-runtime-lock.sh`, which installs PlaneGCS by name) and the runtime's option for its file. The tests that stand on PlaneGCS's package (`tests/planegcs-restart.test.ts` replaces the package's own functions) get tests on the new file first: a trap on request, a second trap, a load that fails and a solve during the load. NuoCAD's size guards for sketches, the solver's and the drawing import's, change to upstream's limits and are tested. Checked by the release build, an embedding host's bundle, the plugin's installation and a headless start | KS0's go; KS1 | L |

**What was built (KS3), 2026-12-28.** The Rust solver solves every sketch, and PlaneGCS is gone with everything that named
it. Where the step came out differently from its row, or decided something:

- **The small file.** The curve functions the solver asks of upstream's geometry kernel are NuoCAD's own
  (`kernel/sketch-curves`), so the file holds no solidcore: 1.6 MB, 0.34 MB with Brotli, instead of 1.62 MB with it.
- **Getting the file.** `scripts/kernel/sketch-file.sh` names it by a hash of its sources, fetches it from the release of
  that name and builds it where there is none. The regular lane needs no published file for that: in CI one job builds it
  for the others (`.github/workflows/sketch-solver.yml`). Publishing is by hand, from `main`, after every merge that
  changes it.
- **Every solved sketch is held against its constraints** and refused, by name, where it misses one
  (`src/sketch/constraint-error.ts`): by more than 0.000001 mm, ten times that for Smooth (the owner's decision). In a sketch
  wider than a metre the measure grows with its extent, since the positions themselves are coarser there. That also
  decides about points some 600,000 mm from the origin: a smooth join 0.00001 mm off there is accepted.
- **A line tangent to an ellipse** gets a second, short solve in `kernel/sketch`: the solver measures the ellipse on a
  polyline of it, which left the two up to 0.0002 mm apart, more than the check above lets pass.
- **A Smooth whose curves no longer share an end** holds nothing, as before and as upstream has it, instead of failing every
  later solve. Since 2027-01-01 it is shown as inactive, and a spline's Tangent holds wherever the curves touch, as upstream's.
- **Crashes:** the sketch a crash happened on can be saved, by a user (Help › Save Sketch Solver Report) and by an agent
  (`sketch.solver_report`). A crash names the file and line in the crates' sources, and the saved sketch crashes a build
  with symbols the same way, so the release build keeps none. The debug record of a solve that merely fails is not kept:
  the design itself has everything that failed.
- **Size guards** are upstream's: 4,000 unknowns in one connected group, for a sketch and for a drawing that is imported.
- **The side-by-side comparison** of both solvers went with PlaneGCS. Its last results are the gate's report and what the
  recorded sessions' new golden files say.
- **Decided 2026-12-29:** a rounded corner that a dimension would flip into its mirror image stays refused, naming the
  corner's two tangents. Upstream runs the arc the other way then, which NuoCAD's arcs cannot say. The small file stays too.
- **Constraints on free-form curves** that the solver holds are offered since 2027-01-01; what is left is in `TODOS.md`.

**What runs side by side.** The owner asked on 2026-12-27 for the steps that can run in parallel to be started,
up to six at a time. From the start that is three pieces of work, because everything else waits for a gate. Six
fit once KM1 is done, with KM2's six families.

| When | Side by side | What the rest waits for |
|---|---|---|
| From the start | KM0's measuring: the frozen set, the harness that runs two adapters, the timing script and the list of OCCT classes, in TypeScript on today's adapter alone. KM0's toolchain and slice. KS0 | KM1 to KM7 and KR0 need KM0's go; KS1 and KS3 need KS0's |
| After KM0's go | KM1 and KR0 | KM2 needs KM1's API and harness |
| After KM1 | KM2's six families, one piece of work each | Each family is checked against today's adapter by itself. They meet in the shim and in the harness, which KM1 lays out in one file for each family |
| After all of KM2 | KM3; then KM4 and KM5; then KM7 | The switch is one change |
| After KS0's go | KS1, then KS3 | KS3 needs KS1's request |

Pieces of work that run side by side meet in `scripts/test.sh`, the CI workflow, `CHANGELOG.md` and this plan.
Each keeps its scripts in files of its own under `scripts/kernel/` and writes its report as a document of its
own: `docs/kernel-gate-km0-measuring.md`, `docs/kernel-gate-km0.md` and `docs/kernel-gate-ks0.md`. This plan is
changed for a result, not for progress.

### KS0 in more detail: what the solver gate measures

1. **It builds,** with and without upstream's kernel, pinned, in CI. Reported: both sizes, raw and compressed, and
   how the crate would be taken: a copy at the pin, or a dependency by commit.
2. **The mapping.** Every kind of constraint and curve of NuoCAD's sketch model against upstream's: which map
   directly, which need a translation, which are missing on either side. What upstream's solves after an edit
   take that `SketchSolver` and replay do not hand over.
3. **The same answers, compared where they can differ.** The golden files record a sketch's point and curve ids
   and its degrees of freedom, not its positions (`Fingerprint` in `src/ops/player.ts`), so they cannot show a
   moved point. On every test and recorded session that solves a sketch, at every entry that does, both solvers'
   results are compared: status, degrees of freedom, redundant and conflicting constraints, determined points and
   curves, free coordinates, solved positions and radii, residuals; and what is built from the sketch: the bodies'
   measures and names. Tests that exercise PlaneGCS's own primitives are listed apart and not run on the other
   solver.
4. **Upstream's own values.** Where NuoCAD's tests tag a value with the solver's name, whether upstream's solver
   meets upstream's value.
5. **Free-form curves,** in both builds: fit point, control point, periodic and weighted splines, by residuals and
   tangents, not only by whether an error comes back.
6. **Size and speed,** beside PlaneGCS on one machine: long connected chains, many separate groups, redundant
   constraints, offsets, patterns and an imported drawing. Which of NuoCAD's guards can go or move.
7. **Stopping,** three cases apart ("Stopping a solve"): a budget of work that runs out; a token made to cancel
   after a chosen number of reads; and a stop from outside the running solve, by a clock the token reads or by
   memory shared with the page. Reported for each: whether it works in the build that would ship, and how long
   the solve runs on.
8. **A panic.** A deliberate panic ends the instance; a fresh one answers the next solve.
9. **Designs that exist.** How many recorded sessions and demo designs come out with other positions, and how
   many with other bodies (decision 11).
10. **What it took.**

Proposed as required for a go. The owner started the gate on 2026-12-27 without confirming or changing them, so
they are the bar its report is written against. A change to them is the owner's and is recorded with its date.
The second and third were added after review, and the
fourth and the last made stricter: without them a sketch could break its constraints, a fully constrained one
could come out elsewhere, or one solve could be very slow, and the gate would still pass.

- Every test that does not depend on the solver passes, or its difference is explained by upstream's behaviour.
- Every solved sketch meets its own constraints. Each constraint's error is computed from the returned positions
  by NuoCAD's own code, not taken from the solver's residual, and lies within a tolerance fixed before the run.
  This is checked at every entry of a session that solves, not only at its end.
- A sketch that is fully constrained comes out where it did, within that tolerance. One that comes out at
  another valid answer (a mirror image, the other of two tangent circles) is listed, and each is the owner's
  call. Only a sketch that is not fully constrained may move without one (decision 11).
- No difference in status, degrees of freedom, redundant or conflicting constraints, determined points and
  curves, or free coordinates stays unexplained.
- No recorded session ends at other bodies, except where the difference is explained and wanted.
- Constraints on free-form curves work in the build that would ship.
- The sketch solves of the recorded sessions take, in total, at most twice as long as with PlaneGCS. No single
  solve of the timing set, which the report lists before the run (measurement 6), takes more than five times as
  long, unless it stays under 20 ms.

A no-go leaves today's PlaneGCS package as it is, and the question of the solver comes back to the owner with the
report.

### KM0 in more detail: what the gate measures

**The slice** is `primitive`, `extrude`, `boolean`, `fillet`, `tessellate`, `measure` and `topology`, plus what
replay calls around them for the simplest recorded sessions to run (`lumps`, `meets` and `transform` are the
candidates): about ten methods. `readStep` is linked for one file as well, because OCCT's STEP toolkit pulls in
toolkits the modelling core does not, and the size projection needs them.

1. **It builds.** OCCT, the shim and the Rust crates link into one module with pinned stable toolchains, in CI,
   from a clean checkout. Written down: the versions, the flags that change the binary interface, and how the
   match of Rust's standard library with the Emscripten version was established. The checked builds of the slice
   ("Debug information") build and run too, or what stops them is written down.
2. **It runs** under Node, under Bun and in a browser worker. One request and one response of each form pass
   through the generated TypeScript types: a success, each kind of failure, an optional value left out, and a
   tessellation whose buffers are still valid after the module's memory has grown.
3. **Failures.** A 50 mm fillet on a 10 mm box (the input `design.md` measured) returns a typed failure, a
   deliberate panic in Rust returns `Internal`, and after each the session holds exactly the bodies it held before
   and the next call works. What a trap in the C++ does is written down. For each of the three the debug record is
   shown; for the trap, the record as JavaScript reads it from the dead instance's memory, and the stack as the
   shipped module gives it and as the symbols file reads it back.
4. **Size:** raw, gzip and brotli (the settings of `docs/deploy.md`), of the slice and as a projection for all
   families ("How the gate is measured" says how), beside today's 22.9, 7.19 and 4.85 MB; and what function
   names add to each.
5. **Time,** side by side with today's adapter on one machine: loading, the steps of the 2026-11-21 table (extrude,
   fillet every edge, tessellate at 0.01 mm, amend) and an empty call across the boundary. Each is run cold once
   and warm ten times, and the median is reported.
6. **The same answers.** The slice runs beside today's adapter on every existing test and recorded session that
   uses only its methods; how many those are is part of the report. Recorded: whether values are bit-identical,
   whether faces and edges come in the same order, and whether that holds when unrelated memory is allocated before
   each call.
7. **A deadline.** A boolean that runs longer than its deadline (two plates with some hundred holes each) is asked
   to stop. Reported: how long after the deadline it stopped, over ten runs, and whether the session builds again
   afterwards. If the session is not usable after a stop, a stop would have to be handled as a trap is, with a
   fresh instance, which needs step KM6. KM6 is not planned (decision 8), so no budget is offered for that family.
   The pairs of twisted bodies whose boolean hung for minutes (`TODOS.md`, "3D sketches") need the sweeps and are
   tried in KM2's family c.
8. **Today's patches.** What each of opencascade.js's nine patch scripts changes, and which the build carries.
9. **Bodies as bytes, on a real design:** a session with at least three bodies, a boolean between two of them and a
   fillet that names an edge of an earlier body; if no recorded session the slice can replay has that, one is recorded
   for the gate. The slice takes in `facesShare` and `faceStays` for this measurement. Bodies are written with OCCT's
   binary writer (`BinTools`, which today's build binds as well) with the same format version on both sides, and
   compared directly: geometry, topology and roles. Reported: the time and the size per body; the peak memory inside
   and outside the instance; whether a body read back has its faces, edges and corners in the same order with the same
   roles; whether any answer of the slice changes when two bodies no longer share parts; whether an operation changes
   the bytes of its inputs. KM2's harness carries bodies between the adapters this way. A deliberate trap in the
   middle of the session, with a fresh instance that reads the bodies back, belonged to step KM6 and is not
   measured (decision 8).
10. **What it took:** hours of agent work and of build time, as the basis for KM2's estimate.

**How the gate is measured is fixed apart from the slice,** so that no result is reached by choosing what
counts. Since the gate started, the measuring is a piece of work of its own, made on today's adapter alone and
without sight of the slice: it freezes the set, writes the harness and the timing script, and its pull request
is the gate's first. The slice is written against it and may not change it. The six results the owner confirmed
(decision 4) stay as they are.

- **The set that is compared.** The tests and recorded sessions that use only the slice's methods are listed at
  the commit the gate starts from, and the list is frozen. One that is left out later is named with its reason.
  Each method of the slice has at least one test and one recorded session in the set; where none exists, one is
  recorded before the slice is written, as for measurement 9. Without that, the second result ("the slice
  agrees with today's adapter on every existing test and recorded session that uses only its methods") could
  pass on an almost empty set. It goes one step beyond the words the owner confirmed, and is the owner's to
  strike; the owner did not answer it with the word to start, so it applies ("Asked on the day the work
  started").
- **What agreeing means.** The same success or failure with the same sentence; every role on the same geometry;
  measures within the golden files' tolerances (one part in a million, 0.0001 mm). Values that are the same bit
  for bit are reported and not required.
- **The timing fixture.** One named machine with nothing else running; the designs of the 2026-11-21 table as a
  committed script; both adapters in one run, in the same order; cold once and warm ten times.
- **The size projection.** OCCT's share is measured, not projected: a second link of the module names every OCCT
  class today's adapter uses, in a generated C++ file that is never called, so that every toolkit the whole
  kernel needs is in the file. NuoCAD's share is projected from the slice, as bytes for each translated line
  over the lines still to translate, and reported as a range. A range that reaches across the bound of 10% is
  reported as not decided, which is the owner's call like a missed bound and never a pass. *(Changed by the
  owner, 2026-12-29: 5 or 6 MB make no difference. The size is still measured, and
  the owner is told when it comes to 10 MB.)*

**What a result changes.** Decision 4 holds the results that are needed for a go, which the owner confirmed on
2026-12-27. The others change the plan as follows:

| Result | What follows |
|---|---|
| No stable pair of toolchains, or the match cannot be shown | No go, unless the owner accepts a nightly compiler to build Rust's standard library |
| A body read back loses its order or its roles, answers change without shared parts, or the cost is too high | KM2's harness carries bodies between the adapters another way. Step KM6, were it taken up, could not be built as described |
| A stop comes far too late | No budget for that family of operations. Guards before the call stay |
| A stop leaves the session unusable | No budget for that family: a fresh instance after a stop needs step KM6, which is not planned |
| The checked builds do not build or run | The crates and the shim are checked in a native build instead |
| The debug record is not readable from a dead instance | After a trap the record holds only what the caller knew, as after a hang |
| Function names cost much | They stay in the symbols file only |

### KM2 in more detail: the six families

The methods of `GeometryKernel` at `c7d1004c`. KM1 may merge or split some ("Changes to today's interface").

| Family | Methods of `GeometryKernel` | Count |
|---|---|---|
| a. Solids and reads | `primitive`, `extrude`, `boolean`, `lumps`, `transform`, `faceSetTool`, `faceSlab`, `measure`, `topology`, `tessellate`, `triangles`, `edgeCurve`, `edgePieces`, `edgesAt`, `edgeEnds`, `edgeTopology`, `faceGeometry`, `faceSurfaces`, `faceDescriptors`, `facesAt`, `facesAmong`, `faceInside`, `faceNormal`, `faceNearest`, `smoothFaces`, `holds`, `where`, `meets`, `distance`, `signedDistances`, `facesShare`, `faceStays`, `openEdges` | 33 |
| b. Rounds and walls | `fillet`, `fullRound`, `chamfer`, `shell`, `draftFaces`, `offsetFaces`, `thicken` | 7 |
| c. Sweeps | `sweep`, `sweepPath`, `screwSweep`, `revolve`, `revolveProfiles`, `loftProfiles`, `wrap` | 7 |
| d. Surfaces | `extrudeSheet`, `revolveSheet`, `sweepSheet`, `loftSheet`, `stitch`, `unstitch`, `reverseFaces`, `patchRegions`, `patchEdges`, `trim`, `split`, `untrim`, `extend`, `ruled`, `blend`, `boundaryLoop`, `boundaryNetwork`, `surfaceCorner`, `matchSurface`, `fairFaces` | 20 |
| e. Exchange | `readStep`, `writeStep`, `writeStepAssembly`, `meshToSolid` | 4 |
| f. Sections and outlines | `section`, `sectionRegions`, `silhouette`; `sectionPieces` since 2027-01-01 | 3 |

The optional `memoryBytes` belongs to no family: it is the session's `memory_bytes`, in KM1.

How a family moves:

- **Both adapters run side by side.** An environment switch in `tests/support.ts` selects today's adapter, the
  module, or both. With both, every `GeometryKernel` call of a family that has moved runs on each and is compared:
  the same success or failure, the same failure sentence, the same faces, edges and corners in the same order,
  measures within the golden files' own tolerances (one part in a million, 0.0001 mm). A role is compared
  together with the geometry it names: a face's with its centre and its surface, an edge's with its midpoint, a
  corner's with its point. Two roles swapped between like faces of a symmetric part are found that way, and so
  is a number that moved between two faces that share a role.
- **Bodies are kept in pairs.** Most tests and sessions use several families. The harness keeps, for every body,
  today's adapter's object and the module's id. A call of a family that has not moved yet runs on today's adapter
  only, and its result is carried over to the module as bytes with its topology. Both adapters run the same OCCT, so
  its shape format is the same on both sides (today's build binds `BinTools`, OCCT's binary reader and writer; KM0's
  ninth measurement says whether order and roles survive the crossing). A session is therefore checked from the first
  family on, for the calls that have moved.
- **The report says what was covered.** For each family: the tests and sessions compared, those left out and why.
  Before the switch of KM3 every test and every session runs on the module alone, so the tests that cannot run
  on another adapter move first (below).
- **Today's adapter is the oracle.** A difference is a bug in the new code until it is shown to be a fault of the
  old one, and then it is recorded with its reason.
- **The app switches all at once,** at KM3. Until then the module runs only in tests.
- **The tests are of three kinds, and switching the adapter in `tests/support.ts` moves only the first.** KM1
  lists every test file under one of them; the figures are of `c7d1004c`.
  - *Tests of behaviour* call `GeometryKernel` or the commands as an agent would. They run on both adapters
    unchanged.
  - *Independent measures* check a result by another route than the kernel's own, on purpose: the volume by
    OCCT's Gauss–Kronrod integration in `tests/support.ts`, and tests that read a body's OCCT shape directly
    (seven files use `getOC` or a body's `.wrapped` shape). They move onto a test-only entry of the module that
    offers OCCT's measures apart from the kernel's operations, with their family in KM2, and their committed
    reference values stay.
  - *Tests of the old adapter's inside* cannot run on another adapter. Three files make bodies by hand round a
    replicad shape (`tests/tessellation.test.ts`, `tests/stl-export.test.ts`, `tests/replicad.test.ts`); the
    last also tests the latch after a trap, with a body whose every property throws and a fresh copy of the
    adapter's module. Three import TypeScript helpers that go at KM4 (`tests/chamfer.test.ts`,
    `tests/surface-match.test.ts`, `tests/sweep-twist.test.ts`). Each gets a test of the same promise on the
    module (a Rust test in `kernel/geom` for a helper, a trap on request for the latch, a request for an open or
    a pinched shape) or goes, with its reason in the family's report. The originals keep running on the old
    adapter until KM4.
- **Geometry that is also used outside the kernel exists twice for a while.** `twist.ts`, `mitre.ts`, `helix.ts`,
  `taperclose.ts`, `spacePath.ts`, `fair.ts`, `bezier.ts`, `tessellation.ts` and `src/mesh/trimesh.ts` are imported by
  `src/ops`, `src/ui`, `src/sketch` or `src/mesh` (to refuse early, to preview, to resolve a path, or to import meshes).
  Their TypeScript stays for those callers, and the Rust copy is held to it by shared test vectors: the same inputs, the
  same outputs. Step KM7 (moving the app onto the new API) ends the second copy for callers that run beside the kernel; a
  caller in the UI thread keeps its TypeScript. The files only the adapter uses (`booleanCheck.ts`, `shellSamples.ts`,
  `heightFill.ts`, `matchSide.ts`, `chamferSides.ts`, `src/mesh/facets.ts` and `src/mesh/step.ts`) go at step KM4
  (removing replicad).
- **`main` keeps moving.** A method added to `GeometryKernel` while KM2 runs is added in Rust in the same pull
  request once its family has moved, and joins the family's list otherwise. Once a family has moved, new geometry
  for it that fills a gap of OCCT is written in Rust, in `kernel/geom`.

### KM4 as built (2026-12-31)

- **What went:** the adapter `src/kernel/replicad.ts` with the setting that chose it (`?kernel=replicad`, `NUOCAD_KERNEL`,
  the package's entry `nuocad/replicad`), the packages `replicad` and `replicad-opencascadejs` with their source archives, and
  the TypeScript copies of geometry that only the adapter used (`booleanCheck.ts`, `chamferSides.ts`, `heightFill.ts`,
  `helix.ts`, `matchSide.ts`, and all of `fair.ts` but what a fairing may be asked for). `twist.ts`, `mitre.ts`, `spacePath.ts`,
  `sectionCurves.ts` and `taperclose.ts` stay, because commands ask them before the kernel is called, and shared vectors hold them to their Rust.
- **`types.ts`** takes its types from the generated ones. Five are still written by hand, because the app adds something to
  them ([`../kernel-api.md`](../kernel-api.md), "The generated files").
- **Tests:** what checked the adapter's inside went or asks the module now. The harness of the gate compares two builds of
  the module.
- **With it,** at the owner's word that no backwards compatibility is needed while NuoCAD is an alpha: the rules by which the
  kernel and the replay built a step of an older version as that version did ([`../cad-api.md`](../cad-api.md)).

### KM7 in more detail: the app on the new API

Written on 2027-01-01 against the code after step KM4 (removing replicad). Today about 280 calls in `src/` and 870 in
`tests/` use the methods of `GeometryKernel`. `ModuleKernel` turns each into a request and each failure into a thrown
`KernelFailure`. The step's error keeps the sentence; kind, debug record and request are dropped.

**What takes the place of `GeometryKernel`.** An interface `Kernel` with two ways to ask and no method for each operation:

- `run(request, budget?)` answers `{ ok: true, value, history, notices, spent }` or `{ ok: false, failure }`, as a session
  does.
- `take(request)` answers the value alone, and throws a `KernelFailure` that carries the failure and the request. The code that
  builds a step is hundreds of calls deep in functions that only go on when a call worked, so it uses `take`, and the one
  place that runs a step turns what was thrown into data. Code that acts on a failure uses `run`.

A request is the generated type with a `Body` where the API has a body's id. A `Body` becomes that id, as an object that is
freed when nothing holds it, so a request goes to the module as it is. Since ids count from the start again after a crash, a
kernel still checks that a body is its own.

What `ModuleKernel` does besides sending stays in TypeScript, in one table by operation: the name a user reads, the summary
of the input, the refusals of what JSON can't carry (their sentences unchanged), and the answers for mesh bodies.

**The moves.** Each ends with the tests green and is a commit of its own.

| Move | What | Shown by |
| --- | --- | --- |
| 1 | `Kernel` beside `GeometryKernel`, both on `ModuleKernel`; the table | the tests as they are; the frozen set, through either |
| 2 | `src/` asks by request. The calls were rewritten once by a script over the syntax tree | the recorded sessions; `scripts/bench.ts` beside `main` |
| 3 | `tests/` and the harness of the gate the same; `GeometryKernel` goes | the whole suite; every operation still needs a rule, or `bun run check` fails |
| 4 | Failures as data: a step that failed keeps the failure and its request; `evaluationFailed` and `kernelFailed` carry kind, parts at fault and debug record; a read command gives the report file; the UI shows the record and saves the file | tests through `DesignOps`, the runtime and MCP; a saved file fails the same way again; a recorded session |
| 5 | Time limits | a stopped edit leaves the design, its revision and its memos as they were |
| 6 | The second copy of shared geometry ends where the kernel is at hand | the same sentences for the same sweeps, coils and tapers; the vectors whose TypeScript is gone are held by Rust alone |

**Failures (move 4).** The report is one JSON file. After a failure that left the kernel running it holds the reproduction
file of [`../kernel-api.md`](../kernel-api.md). To be able to write that later, the failed step's memo keeps the request, and
with it the bodies the request names: most are held by earlier steps already. An edit that was refused is in no log, so the
last refused one is kept the same way, until the next. After a crash the bodies are gone: the file then holds the design with
its files, the call that was tried and the failure. Sessions are not traced, as a trace keeps every file and mesh.

**Time limits (move 5).** The rules are those under "The TypeScript API": a stop is not a result, and building a saved
design sets no deadline. So a stop is thrown as an error of its own, which the places that recover from a `KernelFailure` do
not catch. It ends the replay, is kept in no memo and lands nothing. OCCT looks at the deadline only at some points of a
boolean, a meshing and a STEP read, so a limit is the earliest moment a call can stop, not the latest. An agent may give a
limit with a call. In the app a preview stops after 30 seconds and says so; an edit the user confirmed has no limit.

**Shared geometry (move 6).** `mitre.ts`, `sectionCurves.ts`, `taperclose.ts` and the checks in `twist.ts` are asked only by
code that runs beside the kernel (`replay.ts`, `coil.ts`): the kernel answers instead, by requests whose Rust exists, and the
TypeScript goes. `spacePath.ts`, `bezier.ts` and `tessellation.ts` stay: sketches, the viewport and plain path arithmetic use
them without a kernel. This changes the module, so it is built with the new OCCT and published once.

**Edges by number** ([`../kernel-api.md`](../kernel-api.md) left this to KM7) stay out: a saved step names an edge by its
faces, and `namedOn` finds what is left of an edge of an earlier body by its midpoint, which a number can't.

**What is measured,** beside `main` on one machine, before the pull request: editing, opening and pointer times of
`scripts/bench.ts`; the time of a request that does nothing much (`measure` of a box), which both ways must match within the
noise; the kernel's memory after opening the largest recorded design. The recorded sessions must give the same answers without
a golden file being written again.

**As built (2027-01-01).** All six moves, in this order. What came out otherwise than planned or is worth knowing:

- **Move 6 added two requests:** `checkSweep` says where a path bends too tightly for its section and whether the sweep runs
  into itself, as numbers, and the sentences stay in `src/ops/replay.ts`; `checkTaper` says whether a tapered extrude builds
  on past where its profile closes. The second is asked on every replay of such an extrude, so its answer is kept by the
  sketch's content. How many walls a twist may make (`src/ops/sweptWalls.ts`) is a limit of the app and no geometry: it stays
  in TypeScript, and the Rust copy went.
- **Speed:** every measure of `scripts/bench.ts` is within the noise of `main` beside it on a quiet computer, and so is a request that does next to
  nothing (`measure` of a box: 149 µs on `main`, 148 µs here). Opening any recorded design leaves the kernel's memory at the
  100 MB it starts with.
- **Recorded sessions:** no golden file was written again for this step (one was for step KM5, following OCCT). One session is new, a kernel failure and its report.

### KR0 in more detail: how a Rust kernel is measured

Written with decision 9's answer and made more exact after review. Its last detail is settled on the day it
starts.

- **Each kernel replays whole sessions by itself.** KM2's harness carries a body from one adapter to the other
  in OCCT's binary shape format, which serves only a kernel with OCCT's data model. solidcore has another, so no
  body crosses. The same log is replayed from its first entry on OCCT and on solidcore, each alone, and the two
  are compared after every entry.
- **The inputs are the same and are named:** the recorded sessions the slice can replay, and a list of NuoCAD's
  STEP files fixed before the run.
- **A difference is not a failure by itself.** Another kernel may cut a surface into other faces, list them in
  another order, word a failure differently and choose other triangles, and still build the right part. The
  report keeps apart: the geometry (volume, area, centre of mass, bounding box, and how far the two results'
  surfaces lie from each other at sample points); the topology (how many faces and edges, and whether NuoCAD's
  roles can be given); what reading a STEP file loses; operations the kernel does not have; crashes; and
  operations that did not end in time.
- **The judge is not the candidate.** BenchCAD's scorer compares two bodies with the booleans of the kernel
  under test (`exactIou` in `tests/bench/score.ts`), so a wrong boolean and a wrong part look alike. Here both
  results are judged by one kernel, OCCT, after crossing as STEP, or by sample points alone. A part the
  candidate's STEP reader could not read is counted as that, not as a wrong part.
- **Which solidcore.** Upstream offers its kernel at two levels: the solidcore crates themselves, and
  solidcraft's own kernel crate over them (`crates/kernel`, behind the contract of `crates/kernel-api`), which
  adds upstream's operations. The report says which the adapter uses and why. A size is the size of that choice
  and an estimate until it is made.
- **It ships nothing.** "Not in this plan" excludes a Rust kernel in OCCT's place. This is a test-only module
  and a report, and no step waits for it.

## Later, made possible and not planned here

Each needs its own decision, and most need a plan of their own.

| What | What it gives | Depends on |
|---|---|---|
| What today's build could not bind | Reading a STEP assembly's structure and writing product data through OCCT, not through its text; IGES; normal projection; the modifier `surface.morph` needs | KM3 |
| The replay memo kept across reloads | The bodies' bytes of KM6 stored on disk, so that opening a design does not rebuild it | KM6, which is not planned |
| Names from history | Roles that follow lineage where OCCT's history is complete | KM3 |
| Records for a second kernel | Every call into `kernel/occt` during the recorded sessions, saved with its inputs and outputs: the test set a Rust implementation of a family is held to | KM3 |
| Threads | OCCT's parallel booleans and meshing. Needs cross-origin isolation; unconfirmed with Rust on this target | KM3 |
| A native build | The same crates for `nuocad-mcp` and a server, with threads. Results may differ from WebAssembly in the last bits | KM3 |
| Further gaps filled in Rust | The new geometry listed under "What the Rust layer adds over OCCT", in its order | KM4 |
| A faster recovery from a crash (step KM6) | The bodies read back from records kept outside the instance, in place of building the design anew as today ("Crashes and recovery") | crashes in designs that take long to build |
| Trying another way after a crash | Another tolerance or algorithm for a step whose build crashed, recorded in the step so that every replay takes the same way | KM6; a plan of its own |
| Ending an operation that hangs | The kernel in a worker of its own under the runtime, and kernel calls that can wait for it. The recovery records of KM6 let another instance carry on | KM6; decision 8's second addition |
| A Rust implementation of a family | The C++ replaced, one family at a time, by a port of OCCT's code (OCCT-Rust is one), by solidcore or by another Rust kernel. Departs from `design.md`, "Do not write a kernel" or "usd-brep: researched, not used for now", and its source decides its licence (the research, "What the LGPL 2.1 allows") | its own plan; step KR0 gives it numbers |

## Open decisions

Each is written to be read without the rest of this plan. The step that needs the answer is named. The owner
answered all of them on 2026-12-27, and each answer stands under its question. The questions and their options
are kept as they were asked, so a "recommended" there is what the plan proposed, not what was decided. What was
kept for the day the work starts, and what the owner answered on that day, is listed under "Asked on the day the
work started".

1. **Which licence does NuoCAD's kernel code get, and how is the built file shipped?** The kernel code is the Rust
   crates and the C++ shim in `kernel/`. It will be compiled into the same WebAssembly file as OCCT, which is
   under the LGPL 2.1. The crate over the sketch solver (`kernel/sketch`) is part of the question, although the
   sketch file is a separate one and holds no LGPL code. Today NuoCAD's own code is JavaScript, bundled with the
   libraries' JavaScript bindings beside separate WebAssembly files (`NOTICE`); NuoCAD's own compiled code inside
   the library's file is new. Whatever the licence, the LGPL asks that a recipient can build the file again with
   a changed OCCT, so each published file comes with an archive of what that takes ("Build, the test lanes and
   licences"). Needed before the first built module is published, which is step KM1 (the API and the build
   scripts) under decision 2's first option.
   - **(a) The Business Source License, like the rest of NuoCAD, with the permission `NOTICE` already gives**
     (modifying the library and reverse engineering to debug that). The kernel stays under NuoCAD's commercial
     terms. The LGPL allows a combined file under terms that permit modification for the user's own use; whether
     NuoCAD's licence does for every recipient is the question for the lawyer. *Recommended, with that check.*
   - **(b) MIT or Apache-2.0 for the kernel crates.** The licence question of (a) goes away, the archive stays.
     Other projects can adopt the kernel, which may bring attention. Competitors get NuoCAD's naming rules, checks
     and gap fillers.
   - **(c) Split:** the shim and the crates `kernel/occt`, `kernel/geom` and `kernel/api` permissive; `kernel/ops`
     (the operations with NuoCAD's names, refusals and checks) and `kernel/wasm` under the Business Source License.
     Others can reuse the generic part; the question of (a) remains for the rest.
   - **(d) Two files instead of one:** OCCT with the shim in one WebAssembly file, NuoCAD's Rust in a second that
     calls it. The library stays a file of its own that can be swapped without NuoCAD's code, which is how upstream
     solidcraft reads the licence for its own OCCT experiment. Every call from Rust into OCCT then crosses between
     two files, at a cost nobody has measured; KM0 measures it only if the owner wants this option kept open. It
     is a way to build, not a licence: each of the two files still needs one of the licences above.

   **Answered 2026-12-27: (b),** "keep it compatible with OCCT upstream license". The plan reads that as "MIT OR
   Apache-2.0" at the recipient's choice, the way upstream solidcraft licenses its own crates. Both permit what
   the LGPL 2.1 asks of a work combined with the library (section 6: modification for the recipient's own use,
   and reverse engineering to debug it), and the MIT option combines with any terms OCCT is used under. `kernel/`
   holds both texts, apart from the Business Source License of the rest of the repository. The crate over the
   sketch solver takes the same licence; the solver's own crates keep theirs. The lawyer's check that (a) needed
   is no condition any more; the archive stays.

   What the answer covers and what it leaves, found in review ("Build, the test lanes and licences"): it is the
   licence of what NuoCAD wrote itself. Material the kernel takes over from solidcore stays under Apache-2.0
   alone, so no recipient gets those six files under MIT, and material from replicad keeps its MIT notice. The
   root `LICENSE`, `NOTICE` and `package.json` put everything of NuoCAD's under the Business Source License
   today and have to name `kernel/` as licensed apart before a module is published. On the day the work started
   the owner answered the two points this had left: the generated TypeScript types take the kernel's licence,
   and what follows solidcore sits in a crate of its own ("The geometry that follows solidcore"). This is a
   reading of the licences' texts, not legal advice.
2. **Where are built kernel modules kept?** The module is a file of several megabytes built from `kernel/` with
   cargo and Emscripten, and the regular tests must run without either (`AGENTS.md`). Needed before KM1 (the first
   step whose tests use the module in the regular lane; step KM0, the gate, keeps its module inside CI). The same
   answer serves the OpenCascade 8.0.2 build of today's package, which the owner asked for on 2026-12-23 and which
   waits for a place to be hosted.
   - **(a) As assets of GitHub releases of this repository, named by a hash of what they were built from,** the
     way the LGPL source archives are (`lgpl-sources-<hash>`), and like them not marked as the latest release,
     because the install link points at the latest. CI builds a module when `kernel/` changes and publishes it when
     the change reaches `main`; a script fetches the one matching the checkout. A contributor who changes
     `kernel/` builds locally, or takes the module CI built for the pull request. *Recommended.*
   - **(b) In git** (with large file storage). No fetch step, but every kernel change adds megabytes to the
     repository for good.
   - **(c) As a package on npm.** Easier for people who use NuoCAD as a library; one more thing to publish with
     every kernel change.

   **Answered 2026-12-27: (a).** The OpenCascade 8.0.2 build of today's package gets its place the same way; it
   is not published yet. A module is named by a hash over everything it was built from, not by OCCT's pin alone
   ("Following OCCT").
3. **How do apps that embed NuoCAD change over?** The `nuocad` package names `replicad` and
   `replicad-opencascadejs` as peer dependencies; an embedding app installs them, and host and
   NuoCAD share one OCCT load that way (the extensions plan, `docs/library.md`). With the module they are replaced
   by NuoCAD's kernel. A host that keeps replicad for its own geometry then loads two OCCT builds, about 5 MB
   compressed more, until it moves that geometry onto NuoCAD's kernel API, which step KM3 (the switch) exports from
   the package. A host picks the old adapter with a setting when it starts NuoCAD, and then only replicad's OCCT
   loads. Needed before KM3.
   - **(a) One release offers both,** the module by default and replicad behind the setting, and the next release
     drops replicad (step KM4). *Recommended:* one release of overlap, then one kernel to maintain.
   - **(b) Both stay selectable until the embedding apps have moved** onto NuoCAD's kernel API, and KM4 waits for
     that. No host ever loads two OCCT builds; every kernel change is made twice until then.

   **Answered 2026-12-27: "no app embeds nuocad today",** so nothing has to change over. Step KM3 keeps the old
   adapter selectable until KM4 and no host is waited for. Wingwright Studio, which the extensions plan names as
   the first embedding app, does not embed NuoCAD yet. Should an app embed it on the replicad peers before KM3,
   the question comes back. Checked again on the day the work started: it still holds.
4. **What must the gate (step KM0) show for a go?** KM0 builds one slice of about ten methods and measures it
   against today's adapter ("KM0 in more detail" lists ten measurements and what each bad result changes). Needed
   before KM0 ends. Proposed as required for a go, each to confirm or change:
   - The module builds in CI with stable toolchains (no nightly compiler), and the match of Rust and Emscripten is
     shown, not assumed.
   - The slice agrees with today's adapter on every existing test and recorded session that uses only its methods.
   - One request and one response of each form pass through the generated TypeScript types.
   - A failed fillet and a caught panic leave the session with the bodies it had, and the next call works.
   - No step of the timing table is more than 10% slower: extrude, fillet every edge, tessellate at 0.01 mm and
     amend, as medians of ten warm runs on one machine, beside today's adapter.
   - The compressed size projected for all families is at most 10% above today's 4.85 MB (brotli).
     *(Changed by the owner, 2026-12-29: 5 or 6 MB make no difference. The size is measured on, and he is told when a
     projection comes to 10 MB.)*

   Missing one of the last two is the owner's call, not an automatic no.

   **Answered 2026-12-27: confirmed as proposed.** How each of the six is measured is fixed before the gate
   runs ("KM0 in more detail", "How the gate is measured"): the set compared, what agreeing means, the timing
   fixture and how the size is projected.
5. **May upstream solidcraft's Rust be taken where the kernel fills a gap?** NuoCAD's own geometry (coils, twisted
   sweeps, mitres, fairing, the height-field fill) was ported from solidcraft's Rust into TypeScript as "the rules,
   not the Rust", and adapted to OCCT on the way. It now goes back into Rust. The originals lie in two places with
   different licences: solidcraft's own crates (MIT or Apache-2.0) and the solidcore workspace inside it
   (Apache-2.0); the research lists each file ("Where the helpers came from"), and since 2026-12-27 `NOTICE` and
   `ATTRIBUTION.md` ("Material from solidcore") name the licence of each. Upstream also has a small C
   interface over OCCT of its own (`vendor/occt-capi`, MIT or Apache-2.0) that the shim could start from. Needed
   before step KM0 for the shim, and before the sweeps of step KM2 (family c) for the geometry. The sketch solver
   is not part of this question any more: the owner decided on 2026-12-27 that upstream's Rust solver is used as
   it is.
   - **(a) Translate NuoCAD's TypeScript as it is, and write the shim anew.** The results stay what they are today
     and the old adapter can check them. *Recommended for the first pass.*
   - **(b) Take upstream's Rust files where they fit,** each under its own licence with its notice. Syncing with
     upstream gets cheaper for those files, but they sit on solidcore's types, results change where NuoCAD's port
     departed from upstream, and the README's "porting behaviour and data, not Rust" no longer holds for the
     kernel.

   **Answered 2026-12-27: (a),** for the shim and for the geometry, after the owner had asked for the options to
   be explained. In short: (a) keeps NuoCAD's own code and changes only its language, so today's code can check
   the new one call by call. (b) would replace NuoCAD's code by upstream's, which saves writing and makes later
   syncing a copy, but gives other results where the two differ and brings solidcore's data types with it.
6. **Should OCCT's vendor be asked about CascadeGeometryLight?** In December 2026 the vendor published the
   interface, without the implementation, of its own C interface over a new kernel, with Rust and WebAssembly
   bindings, for non-commercial preview. Not needed by any step. Three answers would change this plan: whether the
   implementation will be open source, whether fixes keep reaching the open-source OCCT, and what a commercial
   licence costs.
   - **(a) Ask now,** beside the work. *Recommended.*
   - **(b) Do not ask,** and only watch the repository.

   **Answered 2026-12-27: (b).** The repository is watched (`TODOS.md`).
7. **When does this start?** Step KM0 (the gate) is large and decides everything after it. Step KS0 (the solver
   gate, which runs upstream's Rust sketch solver on NuoCAD's sketch tests) is smaller, needs no C++ toolchain and
   can run beside it or before it. Step KM2 (moving the
   operations) is very large and touches `src/kernel/`, which the solidcraft port changes every week. Starting also
   leaves premise 1 of `design.md` in one respect: it counts a thin wrapper over replicad as success, and this plan
   replaces replicad with NuoCAD's own Rust and C++.
   - **(a) Both gates now** (KM0 for the kernel, KS0 for the sketch solver), **the rest decided with their
     numbers.** *Recommended.*
   - **(b) The solver gate (KS0) now, the kernel gate (KM0) later.** The small step first; the sketch steps do not
     depend on the kernel's.
   - **(c) Both gates now, and KM2 only when the owner says the port has slowed enough** for `GeometryKernel` to
     hold still while it moves.
   - **(d) Not now:** the research and this plan stay as a record.

   The owner also confirms or changes what KS0 must show for a go ("KS0 in more detail"), as decision 4 does for
   KM0.

   **Answered 2026-12-27: (d), not now.** The research and this plan stay as a record, and no step starts until
   the owner says so. The answers to the other decisions hold for that day. What KS0 must show was not confirmed,
   and it is asked again then, as is the departure from premise 1. KM0 decides the kernel's steps only: the
   sketch steps stand without them ("Steps").

   **Changed later on 2026-12-27: the owner gave the word to start,** asking for the plan to be merged and for
   the steps that can run side by side to be started. That is (a): both gates now, the rest decided with their
   numbers. What KS0 must show was not confirmed with it, so the plan's proposal is the bar until the owner
   changes it, and the departure from premise 1 is taken as accepted ("Asked on the day the work started").
8. **Should the kernel recover from crashes by itself?** Today a crash inside OCCT (a WebAssembly trap) makes
   NuoCAD refuse every later build until the app is reloaded, for every open design. Step KM6 keeps a record of
   each body outside the kernel (its shape as bytes, with NuoCAD's names for its faces and edges), starts a fresh
   kernel inside the same worker after a crash, and retries the same change once. Every body then exists twice in
   memory; step KM0 measures that cost. This departs from `design.md`, "Where the memo lives", which keeps built
   bodies only inside the kernel. Needed before KM6.
   - **(a) Yes, as step KM6, after the operations have moved.** *Recommended.*
   - **(b) No.** A crash keeps needing a reload, as today. Reproduction files after a crash then hold the design's
     log, not the bodies.

   Two additions, each a yes or no of its own, and each a plan of its own if yes:
   - **Trying another way after a crash,** which the owner asked for. It is safe only if the step records which
     way built it, so that reopening the design builds the same body. That changes what a step records.
   - **Ending an operation that hangs.** Today nothing does. It needs the kernel in a worker of its own under the
     runtime, and kernel calls that can wait for it, which is a large change through `src/ops`.

   **Answered 2026-12-27: (b), no,** "but keep the other options as to observe in the todos". A crash keeps
   needing a reload. `TODOS.md` keeps three things in view: recovery by itself (step KM6), trying another way
   after a crash, and ending an operation that hangs.

   **Changed 2026-12-30: yes,** "we should be able to recover from kernel crashes". Built the same day, from the
   design's log in place of a record of each body ("Crashes and recovery", "As built"). The two additions stay to
   observe.
9. **Should a Rust kernel be measured on NuoCAD's own parts?** Three exist beside OCCT: solidcore (upstream
   solidcraft's kernel, a Rust port of NVIDIA's SMLib, Apache-2.0), springrep (written from scratch, MIT or
   Apache-2.0) and OCCT-Rust (a direct port of OCCT 8.0.2, LGPL). Others have measured them: of upstream's corpus of
   185 designs, 182 pass on solidcore and 179 with OCCT taking the operations upstream's experiment covers. A public
   benchmark, brep-bench, has figures for all of them. In its table as read on 2026-12-23 all three pass more cases
   than OCCT (606, 669 and 619 against 556). OCCT-Rust's own README reports another run, of 675 cases, in which it
   passes about as many as OCCT (561 against about 569). The two runs are not the same set of cases, the table's rows
   do not add up to the 705 cases it names, and the benchmark's author writes one of the kernels (the research,
   "Earlier research on OCCT itself"). Nobody has run them on NuoCAD's tests, recorded sessions and STEP files, or
   measured their size and speed as WebAssembly. Not needed by any step: the API and NuoCAD's own Rust code do not
   depend on the kernel below.
   - **(a) Yes, solidcore first, after the gate's go, beside step KM1.** A piece of work of about the gate's size
     for one kernel; each further kernel is asked for again. It tells how far
     away a Rust kernel is, and so how much to invest in the C++ side: in carrying patches, in crash recovery, in
     filling gaps in Rust. *Recommended.*
   - **(b) Later, when the work on OCCT shows a reason:** a family OCCT cannot be made to do, or fixes that stop
     arriving.
   - **(c) No.** OCCT only, as the request says.

   **Answered 2026-12-27: (a),** after the owner had asked what this means, since the plan embeds OCCT. It does,
   whatever the measurement says. The measurement finds out how well a Rust kernel does on NuoCAD's own parts: a
   number to have on the day the C++ side asks for more investment. It is step KR0, after the gate's go and
   beside step KM1, so it waits for the gate's go. No other step uses its result. The two kernels are
   not compared by KM2's harness: each replays whole sessions by itself ("KR0 in more detail").
10. **Answered on 2026-12-27, no longer open: how the sketch solver comes under the API.** The owner decided that
    upstream solidcraft's Rust sketch solver is used directly, in a file of its own beside the kernel's, and that
    PlaneGCS's C++ is not built in this repository ("The sketch solver"). The number is kept so that earlier
    references to decision 10 still find it.
11. **What happens to saved designs when the sketch solver changes?** Opening a design solves its sketches again
    with the installed solver. A sketch that is not fully constrained can come out differently under another
    solver, which can move a hole or change a later step. That happens once when upstream's Rust solver takes
    PlaneGCS's place (step KS3), and can happen again with every later move of upstream's pin. Step KS0 (the
    solver gate) counts how many recorded sessions and demo designs change. Needed before KS3.
    - **(a) Accept it.** A design whose sketches are not fully constrained may open with points elsewhere; the
      release notes say so. Nothing to build. It fits a product before its first stable version (0.12.0 on
      2026-12-27) with few saved designs, and gets more costly with every user.
    - **(b) Keep PlaneGCS for designs made with it.** A design records which solver built it, and PlaneGCS stays
      installed for as long as such designs are opened. No design changes at the switch. It does not answer later
      pin moves, and PlaneGCS with its translation is kept for years.
    - **(c) Save what was solved.** A design keeps each sketch's solved positions, and opening it uses them; only
      an edit solves again. It answers the switch and every later pin move. It changes what a design file holds
      and what replay does, and needs a plan of its own.

    *Recommended:* decide with KS0's count. If few designs change, (a) for the switch, and (c) as the lasting
    answer before NuoCAD has many users.

    **Answered 2026-12-27: (a), accept it:** "we don't have old designs because nobody used the product for real
    work yet". A note of the plan's, not the owner's: the answer rests on that, it was checked again on the day
    the work started and still holds, and (c) is the way to take on the day designs exist that must not move.
    What the owner accepted is that a sketch which is not fully constrained may move. A sketch that breaks its
    constraints, or a fully constrained one that comes out elsewhere, is not covered, and the solver gate looks
    for both ("KS0 in more detail").

## Risks

- **The toolchain pair.** Rust's standard library for this target is built against one Emscripten version, and
  which one is not documented per release; flags can change the binary interface inside one version. A mismatch is
  undefined behaviour. KM0 pins a pair and shows the match; the fallback is building the standard library, which
  needs a nightly compiler.
- **Size of the work.** About 17,800 lines of TypeScript become Rust: the adapter's 14,436 and 3,339 of geometry
  (the eleven gap-filling files and the two small helpers). About 90 OCCT classes get shim functions. The old
  adapter as an oracle, call by call, is what keeps this from being a rewrite on faith.
- **An interface that changes while it is ported.** Each change to `GeometryKernel` lands on `main` first, with
  its tests, before the family that uses it moves.
- **Different names, same geometry,** in two ways. OCCT orders some results by memory address, and the module
  allocates differently from today's bindings. And NuoCAD numbers faces, edges and corners that share a role by
  where they lie, so a difference in the last bits of a coordinate can swap two numbers (the remote-runtime
  findings). The recorded sessions are the check for both, and KM0 measures how often either happens. The golden
  files record counts of faces and edges, not every role, so the harness compares each role with the geometry it
  names.
- **What the layer adds can change results.** History filled by matching, one tolerance ladder and exact surfaces
  recognised all move geometry or names. They are held back until after KM3 and switched on one at a time ("What
  the Rust layer adds over OCCT").
- **Today's build is patched.** A build without the patches may not give today's answers; KM0 settles which to
  carry.
- **Two copies of shared geometry** until KM7 (built 2027-01-01); of sweeps, coils and tapers only `spacePath.ts` is left twice.
- **NuoCAD owns the C++ build.** Today replicad's maintainer builds OCCT. After KM3 an Emscripten or OCCT change
  that breaks the build is NuoCAD's to fix.
- **Upstream's direction.** One person wrote about four fifths of OCCT's commits of the last year, and the vendor
  is building a new kernel and a product over it (decision 6; the research, "Earlier research on OCCT itself"). If
  fixes stop reaching the open-source OCCT, the reason for keeping the C++ weakens and a Rust kernel's turn comes
  sooner.
- **A crash still ends its instance.** Each design on it is then built anew, which takes as long as opening it. A design
  that crashes the kernel often, and takes long to build, would be slow to work on ("Crashes and recovery").
- **The plan ages while the gates run.** `GeometryKernel` grew from 67 to 74 methods on the day this plan was
  written. KM0's measuring reads the counts, the family table and the gate's slice again at the commit it starts
  from. The two answers that rest on a fact of that day, that no app embeds NuoCAD and that no designs made for
  real work exist, were confirmed again on the day the work started.
- **A hang stays a hang.** Nothing in this plan ends an operation OCCT will not stop.
- **Bodies that change after all.** If an operation alters its inputs, a body the replay memo holds is no longer
  what its step built, and every later step builds on something else. The checked build looks for it; the
  shipped module does not.
- **A body released while something still holds it.** The memo, its forks and several caches hold the same
  bodies. A release by one of them while another still holds the body leaves an id that is refused: safe, since
  an id is never given out twice, and still a step that fails. The model of holders is KM1's, and the long
  session is its test.
- **The licence line runs through the code.** Material under Apache-2.0 alone sits among NuoCAD's own geometry.
  A translation that mixes the two in one file without saying so makes a crate's statement of its licence
  untrue ("Build, the test lanes and licences").
- **Symbols must be kept** for as long as a module is in use, or its stacks cannot be read. They are stored beside
  the module (decision 2).
- **The sketch solver follows upstream daily.** Upstream changes its solver almost three times a day. Taking it as
  it is ties NuoCAD's sketches to the pin's behaviour: a pin move can move positions, and the recorded sessions are
  the check. Its spline constraints need upstream's kernel or a small change to the copy, which every pin move
  must carry.
- **A solver change can move what users saved.** The owner accepted it (decision 11): no designs made for real
  work exist yet.
- **PlaneGCS's limits stay until KS3.** The fixed memory size and the different movement of points are not worked
  on in between.
- **The download may grow.** Rust's standard library and NuoCAD's kernel are added to OCCT, and OCCT's STEP toolkit
  needs toolkits beyond the modelling core. KM0's projection is the check.

## Tests

- **Rust:** `kernel/geom` is tested natively with `cargo test` (no OCCT, fast). `kernel/ops` is tested through the
  built module under Node.
- **Both adapters:** every `GeometryKernel` test and every recorded session, with bodies in pairs, as described
  under KM2.
- **Recorded sessions** (`tests/sessions/`) replay on the module to the committed golden files; this is the gate
  the remote-runtime findings named.
- **BenchCAD:** `scripts/test.sh --bench` on the module before KM3, as `AGENTS.md` asks for changes to
  `src/kernel/`.
- **Order under other allocations:** the sessions replayed with unrelated memory allocated before each call must
  give the same names.
- **Bodies do not change:** on the checked build, every operation's inputs have the same bytes afterwards, whether
  it built, failed or was stopped.
- **A session after a failure:** a failure injected after the first allocation, just before the bodies are
  published, and while the failure itself is built leaves the session with the bodies it had.
- **Recovery** (KM6, not planned; the tests it would bring): a test-only operation traps on request. The session's
  bodies are read back in a fresh instance and used by a boolean, by a fillet that names an edge of an earlier body,
  by a linked STEP import and by a tessellation; the recorded session it interrupted ends at the same golden file.
  After a recovery the design is saved, opened again, undone, redone and replayed from nothing, to the same golden
  file. Two designs are open during the trap, and the second carries on with the ids it held. A body released before
  the trap stays released. A retry that traps again, and a restore that traps, each end as described under "Crashes
  and recovery".
- **Long sessions:** with finalizers switched off, a long editing session (edits, undo and redo, previews, a
  comparison of two states, a forked replayer let go) has, after each further pass, the live bodies and the live
  allocations it had after its first. The instance's memory itself is not the measure: WebAssembly never gives
  memory back (`memoryBytes`: "it never shrinks"), so it is held to stop growing after the first pass.
- **A dead instance:** after the test-only trap, a request, a release, the closing of the session and a
  finalizer each return without entering the instance, and the request's failure is `Crashed` with
  `retried: false`.
- **What crosses as JSON:** there and back, the largest id, a number that is not finite (refused with today's
  sentence), a value left out against `null`, a set, and `split` in the form KM1 gives it, with replay's three
  ways of grouping.
- **Debug records:** a failed fillet's record names the shim function and OCCT's exception; the test-only trap
  gives a record read from the dead instance and a stack that the symbols file reads back to source lines; a saved
  reproduction file of a failure that depends only on its inputs fails the same way in a fresh instance, and one
  made to depend on an earlier call fails only with its trace.
- **The source archive:** the module is built again from its archive with one line of OCCT changed. The files
  that are handed out (the release archive, the package's tarball, the desktop app, the agent plugin) are
  checked for their licence texts, their notices and the link to the archive of the module inside.
- **Random inputs:** at most two such runs at a time, each with a time limit.
- **Types:** the generated TypeScript types and the hand-written ones accept each other until KM4.
- **Sketches:** every test and recorded session that solves a sketch runs on both solvers side by side from KS0
  to KS3, in the kernel lane, compared by positions and reports and not only by the golden files ("KS0 in more
  detail"). A design without bodies is ready before the kernel's file has loaded. NuoCAD's tests tag the values
  that depend on the solver with its name; KS0 reports whether upstream's solver meets upstream's own values
  there. Today's crash test (`tests/planegcs-restart.test.ts`) replaces functions of PlaneGCS's package, so it
  cannot test another solver. KS3 brings its own before PlaneGCS goes: a deliberate panic that fails its solve
  with `Crashed`, a later solve that works, a second panic, a load that fails, and a solve during the load.

## Agents

No step before KM7 adds or changes a command or a view tool, and the sketch solver's steps change no command
either, so nothing there is missing for agents (`AGENTS.md`, "Agent parity"). KM6, were it built, would add a
notice to the result of a command that was built after a kernel restart, for the UI and the MCP tools in the same
change, because both read the command's result. KM7 changes what a failed command
reports (the faces at fault, a time limit that ran out, the debug record), again for both in one change, through
the command registry. Saving a failure's reproduction file is offered to agents in that change too.

## Not in this plan

- A Rust port of OCCT, or of any family of it, and another Rust kernel in OCCT's place. Step KR0 measures one as
  a test-only module and ships nothing.
- New modelling features. Every step moves what exists.
- The sketch model, the editing commands and the profile search in `src/sketch`: they stay TypeScript. Only
  solving moves.
- A build of PlaneGCS's C++ in this repository (decided against on 2026-12-27).
- A kernel for meshes.
- A runtime on a server, a move of the process boundary, and with it ending an operation that hangs.
- A third-party wrapper, and CascadeGeometryLight.
- Trying another way after a crash (decided against on 2026-12-27; `TODOS.md` keeps it to observe).
- Reports and fixes sent to OCCT's maintainers.
- Sending failure reports to anyone automatically.

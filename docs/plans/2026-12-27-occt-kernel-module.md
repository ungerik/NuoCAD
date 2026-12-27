# Plan: NuoCAD's own kernel module, OpenCascade behind a Rust and TypeScript API

Written 2026-12-27 from `main` at `931f6cd2`, at the owner's request ("plan the tightly wrapped C++ OCCT variant to
be implemented in this repo with the option to later replace the C++ version with a Rust port. But for now we want
the best possible Rust and TypeScript API with the original C++ to benefit from bugfixes there"; and, the same
day, "I meant no third part wrapper. the api should actually not tightly represent OCCT, but be more high level and
represent what NuoCAD needs and fill in the gaps to the C++ with Rust code"). Status: **proposed**. Nothing is
built. Nine decisions are open for the owner ("Open decisions").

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

## Summary

- **What gets built.** One WebAssembly module, built in this repository from four things: OCCT, a thin C++ shim,
  NuoCAD's kernel in Rust, and generated TypeScript types. It replaces replicad and its OCCT build.
- **What the Rust kernel is.** Today's `GeometryKernel` (67 methods and the optional `memoryBytes`, in
  `src/kernel/types.ts`) already says what NuoCAD needs: profiles on frames, roles for faces and edges, refusals by
  name. The Rust API starts from it and changes it where both sides gain. The logic behind it moves from TypeScript
  to Rust: the adapter (`src/kernel/replicad.ts`, 14,171 lines) and the geometry NuoCAD wrote because OCCT has a gap
  (11 files in `src/kernel/`, 3,165 lines).
- **What it fixes.** Three hand-written layers become one. TypeScript frees nothing by hand. Any OCCT class is
  reachable, not only the 302 classes today's build binds. Failures carry data, with a debug record that says which
  OCCT call failed, what was tried and which build ran. Operations that OCCT lets a caller stop can be given a time
  limit. A crash inside the C++ no longer needs a reload: a fresh instance takes over and
  the change is retried (step KM6). The same crates also build natively.
- **What it does not fix.** The download does not shrink much, a crash inside the C++ still ends the instance it
  happens in, and results are not guaranteed to be the same bits on every platform. Those need a Rust kernel.
- **How a Rust kernel stays possible.** Every use of OCCT sits in one crate, behind Rust functions that carry no
  OCCT type. A Rust implementation can later replace one family of those functions at a time and be checked against
  the C++ one. It may be a port of OCCT's code, or upstream solidcraft's Rust kernel, solidcore (decision 9).
- **How upstream's fixes arrive.** OCCT is pinned by commit and hash, in the file that already pins it for the
  licence (`licenses/sources.txt`). NuoCAD adds no patches of its own. A bump is a script, a rebuild and the test
  suites, and CI builds the newest release beside the pinned one from step KM1 on.
- **Steps.** KM0 is a gate: one slice end to end, measured, with a go or no-go by the owner. KM1 writes the API
  and the changes to today's interface. KM2 moves the operations in six families, each checked against today's
  adapter call by call. KM3 switches. KM4 removes replicad. KM5 follows OCCT's releases. KM6 recovers from crashes.
  KM7 moves the app's own code onto the new API. What the module makes possible afterwards is listed and not planned.
- **The regular test lane stays as it is:** `scripts/test.sh --all` needs no cargo and no network.

## What earlier research decided

| Source | What it settled | Here |
|---|---|---|
| `design.md`, "Constraints" | No AGPL dependencies. LGPL peers are fine as a separately loaded WebAssembly module; the browser distribution includes notices and sources | followed: the module stays a separately loaded, replaceable file. Decision 1 asks about NuoCAD's own code inside that file |
| `design.md`, "Premises", premise 1 | "The CAD runtime is table stakes." replicad already has the operations, and "If NuoCAD's geometry layer ends up a thin wrapper, that is success" | **departs in one respect:** no modelling is added, but replicad goes and the layer over OCCT becomes NuoCAD's own Rust and C++. The owner's request asks for it; decision 7 confirms it |
| `design.md`, "The 2026-10-14 landscape": "Do not write a kernel" (after Fornjot's shutdown) | NuoCAD does not write a kernel | followed: the C++ stays. A Rust implementation of a family ("Later") needs its own decision |
| `design.md`, "usd-brep: researched, not used for now" (2026-10-13) | NVIDIA's SMLib as the kernel: no. No WebAssembly build, "an Emscripten port of ~970k lines and giving up replicad", and measured errors of up to about 1.4% on faces trimmed by circles | followed for now. solidcore, a Rust port of that kernel that builds for WebAssembly, lifts the first reason; decision 9 asks whether to measure it |
| `solidcraft-investigation.md` §8, "Kernel boundary" | Upstream's kernel crate offers functions over an opaque body, with no kernel type in its API and panics caught into a typed error; "the seam NuoCAD's `GeometryKernel` interface mirrors" | the same shape, one level down: bodies as ids, no OCCT type in the API, a typed failure. Upstream's later contract crate (`crates/kernel-api`) is read in KM1 |
| `solidcraft-investigation.md` §17, "Build versus wrap" | NuoCAD ports upstream's vocabulary; it does not wrap upstream's engine | unchanged: this plan wraps a kernel under NuoCAD's own operations, log and replay |
| `solidcraft-porting-guide.md` §1 and `README.md`, "Tracking SolidCraft's CAD Vocabulary" | "Port behaviour and data, not Rust" | followed by default; decision 5 asks whether upstream's Rust may be taken where a gap is filled |
| `design.md`, "Where the memo lives" | The replay memo lives with the kernel, volatile: "A kernel crash empties the memo. Replay after a crash is a full rebuild" | **departs** in step KM6, which keeps each body's bytes outside the kernel; decision 8 |
| `design.md`, "Whether the kernel needs its own process at all" (open; measured 2026-10-14) | An OCCT exception is catchable and the next build works; a trap ends the instance | KM0 repeats the measurement on the new module; KM6 is this plan's answer to the open question |
| `design.md`, "Assertion failure, and kernel failure, during replay" (proposed) | A step that throws is marked unbuildable; the entry lands | unchanged: a typed failure still marks the step unbuildable |
| `2026-11-21-remote-runtime-findings.md`, "A native kernel" | Two adapters "must then replay every log identically"; "The recorded sessions are the gate"; a native adapter is "written again in C++ against OCCT" | the same gate for KM2 and KM3. The adapter is written once more, in Rust, in a form that serves WebAssembly now and a native build later |
| `2026-11-21-remote-runtime-findings.md`, "Why the kernel seam is not the boundary" | `GeometryKernel` is synchronous and a body is a pointer | the seam stays synchronous inside the worker. Bodies become ids and requests become data, which removes the two obstacles named there; moving the boundary is not part of this plan |
| `2026-11-18-extensions-mesh-assemblies.md` and `library.md` | "Host and NuoCAD share one OCCT instance": both install the same replicad peers, so OCCT loads once | **departs** once replicad is gone from NuoCAD: a host that keeps replicad for its own geometry loads two OCCT builds; decision 3 |
| `cad-api.md` §7, "Seams" | Documents `GeometryKernel` as the kernel seam | updated with every change KM1 makes to the interface, and at KM3 and KM7 |
| `AGENTS.md`, "Testing" | `scripts/test.sh --all`: "no cargo, no network". "a faster way must give the same answers (the golden sessions, and the old code beside the new one on recorded sketches)" | followed: the built module is fetched once like the packages; the old adapter runs beside the new one until KM4 |
| `CONTRIBUTING.md`, "Working on the code" | Adapted code gets a row in `ATTRIBUTION.md` and a header comment | followed for every unit translated from replicad or taken from upstream |
| `deploy.md`, `NOTICE`, `licenses/sources.txt` | The LGPL libraries' source is offered per release (LGPL 2.1 sections 6(c) and 6(d)) | followed; the sources named change at KM3 and KM4 |
| `cad-landscape.md`, "Ideas worth taking, by step" | Mint entity ids from OCCT's own history; typed results when a reference is resolved | the API returns history and says how much of it is known. Using it for names is listed under "Later" |
| `rust-kernel-research.md` | What a wrapper gives and what needs a port; the toolchain; existing wrappers; OCCT upstream; solidcore; crashes and retries | the basis of this plan |

Three steps depart from an earlier section, and each is an open decision: replicad goes (premise 1; decision 7),
bodies are kept outside the kernel ("Where the memo lives"; decision 8), and a host no longer shares one OCCT load
with NuoCAD through the replicad peers (the extensions plan; decision 3).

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
 kernel/occt    nuocad-kernel-occt      every use of OCCT: safe Rust functions over the shim
                  shim/nk.h, *.cpp      the C++ shim: extern "C", catches every exception
                  OCCT                  pinned, static libraries
 kernel/api     nuocad-kernel-api       the API as types only: requests, results, failures, history
```

Everything from `kernel/wasm` down is one `.wasm` file, loaded separately, as the OCCT file is today.

### The five crates

| Crate | Holds | Depends on |
|---|---|---|
| `kernel/api` (`nuocad-kernel-api`) | The public API as types: each operation's request and result, failures, history, topology with roles, budgets. No code that builds anything, no OCCT. The TypeScript types and JSON Schemas are generated from it | serde, `ts-rs`, `schemars` |
| `kernel/geom` (`nuocad-kernel-geom`) | NuoCAD's own geometry and checks, as plain arithmetic. Today's eleven gap-filling files (`helix.ts`, `twist.ts`, `mitre.ts`, `fair.ts`, `heightFill.ts`, `taperclose.ts`, `matchSide.ts`, `chamferSides.ts`, `spacePath.ts`, `booleanCheck.ts`, `shellSamples.ts`) and two small helpers (`tessellation.ts`, `bezier.ts`). This is where further gaps of OCCT get filled | `api` |
| `kernel/occt` (`nuocad-kernel-occt`) | Every use of OCCT. The C++ shim, and safe Rust functions over it that take and return plain data and opaque shape handles. Not public: only `ops` uses it | OCCT, at build time |
| `kernel/ops` (`nuocad-kernel`) | The operations: an extrude that names its faces from the profile's curves, a fillet that refuses by name when a round does not fit, a boolean that checks its own result. Sessions and bodies | `api`, `geom`, `occt` |
| `kernel/wasm` (`nuocad-kernel-wasm`) | The exported functions, reading requests and writing results, and `catch_unwind` round every call | `ops` |

A build tool (`kernel/xtask`) fetches OCCT, builds the module, generates the TypeScript files and reports sizes.

### Where a Rust kernel could take over

- `kernel/occt` is the only crate that knows OCCT. Its Rust functions are the list of what NuoCAD needs from a
  B-rep kernel, grouped by family: booleans, rounds, offsets, sweeps, filling, exchange, tessellation, measuring,
  topology.
- **The build checks the seam.** `kernel/api` and `kernel/geom` compile and run their tests natively without OCCT,
  and `kernel/ops` sees a shape only as an opaque handle.
- **Two candidates** for a Rust implementation of a family: a port of OCCT's own code, which stays LGPL 2.1, or
  solidcore, upstream solidcraft's Rust kernel under Apache-2.0 (the research, "A Rust port of an industrial kernel
  exists: solidcore"). Upstream has the same arrangement one step further: a contract crate with one trait in
  families and a router that picks the kernel for each operation (`crates/kernel-api`).
- **No trait over two implementations is written now.** A trait with one implementation is dead weight; the family
  that gets a second implementation gets its trait then.
- **How bodies pass between two kernels is not designed here.** OCCT's binary shape format serves only a kernel
  with OCCT's own data model; STEP serves any kernel and is slower. It is the first question of that later plan.
- `kernel/geom` is already Rust without OCCT: the first part of any Rust kernel under this API.

## What the Rust layer adds over OCCT

The owner asked on 2026-12-27 what the Rust layer should fill in that OCCT lacks. Three groups, most valuable first
within each. The research has the evidence ("Gaps in the kernel", "OCCT upstream").

**For every operation, as part of the API.** These shape the API, so KM1 designs them in and KM2 builds them with
each family. NuoCAD does most of them today, one operation at a time, inside the adapter.

1. **Complete history and stable names.** OCCT reports where faces and edges came from fully only for booleans.
   The layer fills the rest by matching geometry, and marks every name it derived that way.
2. **A defined order** of faces and edges. OCCT orders some results by memory address.
3. **Results that check themselves:** a closed and valid solid, a plausible volume, walls as thick as asked. Today
   `booleanCheck.ts` and `shellSamples.ts` do this from outside, for two operations.
4. **Failures that say where.** A fillet that OCCT gives up on "names no edge" today. Checks before the call, or
   the parts tried one by one after a failure, name the edge or face at fault. Every failure also carries a debug
   record ("Debug information").
5. **Guards for inputs that hang or crash OCCT:** a prism of 1e-162 mm, a zero direction, bodies twisted against
   each other. Each is a refusal by name before OCCT is called.
6. **Time limits and crash recovery** for the operations OCCT cannot cancel (step KM6).
7. **One accuracy policy:** one tolerance for a design, and one fixed ladder of fuzzy values for booleans, where
   the adapter chooses per call today.
8. **Exact surfaces recognised.** A result that is exactly a plane or a cone and comes back as a free-form surface
   is turned back into the exact one.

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
7. Queries for checking a design: minimum wall thickness, undercuts, midsurfaces, silhouettes.
8. Mesh bodies as full bodies: distance to exact solids, repair, fitting primitives.

## The Rust API

A sketch. KM1 settles names and details, after reading upstream's `crates/kernel-api`.

```rust
// kernel/api: types only
pub trait Operation: Serialize + DeserializeOwned {
    const NAME: &'static str;
    type Output: Serialize + DeserializeOwned;
}

pub struct Extrude { pub profiles: Vec<Profile>, pub frame: Frame, pub extent: Extent }
impl Operation for Extrude { const NAME: &'static str = "extrude"; type Output = Built; }

pub struct Built { pub body: BodyId, pub topology: Topology }   // faces, edges and corners with their roles

pub struct Done<T> {
    pub value: T,
    pub history: History,        // which input face or edge each output came from, and how much of that is known
    pub notices: Vec<Notice>,    // what was built with a reservation: "built after a kernel restart" among them
    pub spent: Spent,            // time per stage, and the accuracy reached
}

pub struct Failure {
    pub operation: String,       // Operation::NAME
    pub kind: FailureKind,
    pub detail: String,          // the sentence NuoCAD shows today
    pub input: String,           // the input summary, as today
    pub debug: DebugRecord,      // for developers and agents: which call failed, what was tried, which build
}

pub enum FailureKind {
    Refused(Refusal),                        // NuoCAD's own refusals, by name
    NotBuilt(Vec<Alert>),                    // the kernel gave up; OCCT's alerts with the faces and edges at fault
    Stopped { stage: Stage, after_ms: u32 }, // the budget ran out
    Crashed { retried: bool },               // the instance trapped and was replaced (step KM6)
    OutOfMemory,
    Internal,                                // a Rust panic, caught
}

pub struct Budget { pub deadline_ms: Option<u32> }

// kernel/ops
impl Session {
    pub fn run<O: Operation>(&mut self, op: &O, budget: &Budget) -> Result<Done<O::Output>, Failure>;
    pub fn release(&mut self, bodies: &[BodyId]);
    pub fn memory_bytes(&self) -> u64;       // today's optional `memoryBytes`
}
pub fn build_info() -> BuildInfo;            // the module's hash, OCCT's commit, the toolchain and the flags
```

The rules behind it:

- **It says what NuoCAD needs.** The requests come from today's `GeometryKernel` methods: `Profile`, `Frame`,
  `Extent`, roles such as `side:<curve id>`. No OCCT name appears in the API, in Rust or in TypeScript.
- **Bodies are ids in a session.** A session holds one design's bodies. A body never changes once made. TypeScript
  holds numbers, not objects.
- **Freeing needs no call by hand.** While `GeometryKernel` is the seam, the thin adapter wraps each id in a `Body`
  object and registers it with a `FinalizationRegistry` that calls `release`; replicad frees its wrappers the same
  way today. Closing the session frees the rest. From KM7 on, callers release bodies in groups, by scope.
- **Every operation is a value.** A request is plain data, so the same value is a Rust call, an item of a batch, a
  message to a worker and a line in a test file.
- **Results say how much is known.** History carries a flag for each of generated, modified and deleted, because
  OCCT's history is complete for booleans and partial for fillets, shells, sweeps and lofts (the research, "OCCT
  upstream").
- **Failures are data, and keep today's sentences.** `KernelFailure` has an operation, a detail and an input
  summary; tests assert its sentences. `Failure` keeps the three and adds the kind and, where OCCT reports them,
  typed alerts with the faces and edges at fault. The debug record is a part of its own, which no sentence depends
  on ("Debug information").
- **A budget, where OCCT listens.** A deadline is checked inside OCCT's progress callback, in the shim. OCCT honours
  it in booleans, meshing, offsets by the join algorithm and STEP transfer; fillets, chamfers, prisms, sweeps, lofts
  and revolves ignore it. The result says whether a deadline could be enforced. For the rest, the worker's own time
  limit stays, and KM6 makes ending the worker cheap.
- **Order is defined by the API.** Faces and edges are returned in an order the API defines, never in the order of
  a map keyed by memory addresses, and no id is derived from an address.
- **Units as today:** millimetres and degrees at the boundary.

### Changes to today's interface

The owner allowed them on 2026-12-27. KM1 decides each; these are the candidates found in `src/kernel/types.ts`:

| Today | Candidate change | What it gives |
|---|---|---|
| Edges are given by their midpoints (`edgeMidpoints`), faces by their index in position order | Faces and edges are given by the ids of the body's own topology | A reference that survives a small move of the geometry, and no search by point |
| Naming rules are functions passed in (`names.blend(<edge role>)`) | Naming rules are data | They can cross into the kernel, be recorded and be compared |
| Each method has its own result shape (`warning?: string`, `pieces`, `radius`) | One result shape with notices | One way to read any result, for callers and for agents |
| A failure is thrown as `KernelFailure` | A failure is a value with its kind and the element at fault | A caller can react to the kind without reading the sentence |
| Many small reads (`topology`, `faceGeometry`, `faceSurfaces`, `faceDescriptors`, `faceNormal`, `edgeCurve`); `where` takes one point | One query that returns the parts asked for; `where` takes many points | Fewer crossings into the kernel |
| Solid and sheet variants are separate methods (`extrude` and `extrudeSheet`; the revolves, sweeps and lofts) | One operation with the kind of result as a field, where the variants differ in nothing else | Fewer operations to port, test and describe |
| `memoryBytes` is optional | The session always answers | The memory check cannot read 0 by accident |

How a change lands: on `main` first, over today's adapter, in a pull request of its own with its tests. Both
adapters then implement the same interface, and the comparison of KM2 keeps working. A change that today's adapter
cannot express (a budget, a crash notice) waits for KM3.

## The TypeScript API

Generated from `kernel/api`, plus a small hand-written client. A sketch:

```ts
const kernel = await loadKernel({ wasm });           // compiles the module once; a worker passes the URL
const session = kernel.session();                    // one design's bodies
const r = session.run({ op: "extrude", profiles, frame, extent }, { deadlineMs: 2000 });
if (r.ok) {
  r.value.body;                                      // a number
  r.value.topology;                                  // faces and edges with roles
  r.history; r.notices;
} else if (r.failure.kind.type === "refused") {
  r.failure.detail;                                  // the sentence NuoCAD shows today
}
session.close();                                     // frees every body of the design
```

- **Types:** `ts-rs` writes one TypeScript type per Rust type; enums with data become discriminated unions.
  `schemars` writes a JSON Schema per request, used to check requests in tests and development builds.
- **`src/kernel/types.ts` keeps its names.** 155 files import it. The generated data types go to
  `src/kernel/generated/` and `types.ts` re-exports them. What cannot be generated stays hand-written there: the
  `GeometryKernel` interface, the `KernelFailure` class and six constants. Until KM4 a type-level test proves the
  generated types and the hand-written ones accept each other.
- **One interface stays between `src/ops` and the kernel** until KM7: `GeometryKernel`, in the shape KM1 gives it.
  Its new implementation, `src/kernel/module.ts`, is thin: each method builds one request and reads one result.
- **The new API is what callers get in the end.** KM7 moves `src/ops` onto sessions and requests and exports the
  API from the package (`nuocad/kernel`), so that failures as data, time limits and crash notices reach commands,
  agents and embedding apps.
- **Across the boundary:** a request and its result are JSON text; bulk data (tessellations, STEP files, control
  nets) are byte buffers beside it. KM0 measures the cost of a call. MessagePack is the fallback and changes no type.
- **Mesh bodies stay in TypeScript.** `src/kernel/meshbody.ts` is imported by seven files outside the kernel; the
  thin adapter keeps answering for mesh bodies itself, as the adapter does today.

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
- **Where the recipes come from.** From NuoCAD's adapter and from the replicad functions it imports (21 of them;
  replicad is MIT, so its code may be translated with attribution). Four classes of today's build are C++ of
  `replicad-opencascadejs` itself, which is LGPL 2.1 only: `ReplicadShapeHasher`, `ReplicadShapeCaster` and the two
  mesh extractors behind `.mesh()`. The shim does not translate them; it does their jobs anew from OCCT's API, so
  that decision 1 stays open.
- **Attribution.** Every translated unit gets its row in `ATTRIBUTION.md` and its header comment
  (`CONTRIBUTING.md`).

## Crashes and recovery

The owner asked on 2026-12-27 whether crashes of the C++ are handled gracefully, and whether a change can be
retried. Today a WebAssembly trap makes the adapter refuse every later build until the app is reloaded
(`refuseIfTrapped`). Step KM6 changes that. Nothing below is verified by a build; KM0 measures the first part.

- **Every body is written once, as bytes, when it is made,** in OCCT's binary shape format, and the bytes are kept
  outside the instance, with the owner of the worker. A body never changes, so nothing is written twice.
- **After a trap the instance is thrown away.** A fresh one starts from the already compiled module and reads back
  only the bodies the next steps need. No full replay, and other designs lose nothing.
- **The retry has three stages.** First the same change once on the fresh instance: a crash that came from the old
  instance's state (memory addresses, leaked or exhausted memory) does not come back, and the result carries a
  notice. Then the operation's other ways, where it has any (another tolerance, another algorithm). Then a failed
  step with the kind `Crashed`, while everything else keeps working.
- **The same change in the same state crashes again,** because WebAssembly is deterministic. That is why the first
  stage runs on a fresh instance. It is also why a copy of the whole WebAssembly memory, put back after a trap, is
  not part of this plan: it returns to exactly the state that crashed, and it costs time and memory on every change.
- **Hangs end the same way.** A time limit in the worker's owner ends a worker that runs an operation OCCT cannot
  cancel; a fresh worker reads the bodies back.
- **A crash becomes a test case.** The bodies' bytes and the request reproduce it, for NuoCAD's tests or for a
  report to OCCT.
- **It answers two open items:** `design.md`, "Whether the kernel needs its own process at all", and `TODOS.md`,
  "One document's WebAssembly trap stops every document".

## Debug information

The owner asked on 2026-12-27 for good debug information in case something goes wrong.

**Today** a failure carries three strings: the operation, OCCT's exception message and a summary of the input
(`KernelFailure`). A WebAssembly trap carries only the runtime's message, such as "unreachable" or "memory access
out of bounds". Its stack names no function: the two WebAssembly files of `replicad-opencascadejs` 1.2.1 hold no
function names and no debug information (measured: they have no custom section at all). Nothing says which OCCT
call failed, what was tried before it, or which build ran.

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

**Stacks with names.** A trap's stack names its functions only if the module carries their names, or if a symbols
file exists for that exact module. The build writes a symbols file for every module: the function names and the
lines of the C++ and Rust source. It is kept beside the module under the same content hash, so a stack from any
module that ever shipped can be read back to source lines. KM0 measures what the function names alone add to the
shipped module; if that is little they ship too, and a stack is readable without the extra file. Emscripten offers
both (`--profiling-funcs` keeps the names, `-gseparate-dwarf` writes the debug information to a file of its own);
KM0 confirms that they do what is needed here.

**A checked build of the same sources.** Beside the module that ships, the kernel lane builds a second one with
Emscripten's assertions, checked memory accesses, the stack overflow check, the sanitizers for addresses and for
undefined behaviour, and full debug information. The kernel lane's tests run on it, and a reproduction runs on it
first. A memory error that passes silently in the shipped module, or traps much later, stops there at the line that
caused it. It is slower and larger and never ships. Whether OCCT builds and runs with the sanitizers on this target
is not known; KM0 tries it on the slice.

**A reproduction file.** A failure can be saved as one file: the request, the bodies it used as bytes, the debug
record and the build's identity. Loaded into a fresh instance of the same module it fails the same way, because
WebAssembly is deterministic. It runs as a test, on the checked build, or as the attachment of a report to OCCT.
After a C++ exception the instance is still usable and writes the bodies at that moment. After a trap it is not:
before KM6 the file then holds the design's log, which rebuilds the bodies, and from KM6 on the bytes already exist
outside the instance.

**Tracing on request.** A session option records every operation with its stages and times, every call into the
shim, and every request in order (bulk data by its hash). It is off by default and costs nothing then. It answers
"why did this take eight seconds" and "which attempt built it". Its list of requests also reproduces a failure that
depends on what the session did before, which a reproduction file alone cannot, because that starts on a fresh
instance.

**Nothing leaves the computer by itself.** NuoCAD sends no crash reports today (`plugins/nuocad/PRIVACY.md`: "no
telemetry, no analytics, no crash reports"), and this plan keeps that. A reproduction file contains the user's
geometry. It is a file the user or an agent saves and chooses to pass on.

**Who gets it, and when.** From KM2 on, the thin adapter puts the debug record on `KernelFailure`, so that tests,
logs and the kernel lane have it. KM7 brings it to commands: the UI shows the sentence, keeps the record behind it
and offers to save the reproduction file; an agent gets the record with the failed command's result and can save
the file too (`AGENTS.md`, "Agent parity"). The MCP debug window (`src/bridge/debug.ts`), which shows every call
agents made, is a candidate place to show a session's trace.

## Following OCCT

- **One pin.** The `occt` line of `licenses/sources.txt` already names OCCT's archive by commit and SHA-256 for the
  licence. The kernel build reads the same line, so what is built is what is offered as source.
- **The first build matches today's.** It uses today's commit (`b8f597c6`, OCCT 8.0.1) and today's flags
  (`-O3 -msimd128 -fwasm-exceptions`), so that the old and the new adapter are compared on the same OCCT. Other
  flags (`-Oz`, link-time optimisation) are tried after KM3, as changes of their own.
- **Today's build is patched.** opencascade.js applies nine patch scripts (`src/patches/patch_*.py` at its pinned
  commit `341fa789`), among them one for the order of offset results and one for an uninitialised index. KM0 reads
  them. Those that change OCCT's results are carried as numbered patch files, each with the upstream issue it
  answers, and each goes when upstream has it.
- **NuoCAD adds no patches of its own.** If one is unavoidable it is carried the same way.
- **A bump is a procedure** (KM5): `scripts/occt-bump.sh` moves the pin, rebuilds, and runs the kernel's tests, the
  recorded sessions and the BenchCAD lane. Its report sorts what moved: nothing, names, geometry within tolerance,
  geometry beyond it. Golden files are recorded again only with the reason in the commit, as `AGENTS.md` asks.
- **Upstream's fixes are seen early.** From KM1 on, the kernel lane also builds the module at OCCT's newest release
  and reports the differences. KM3 ships the newest pin that passes.
- **What upstream promises:** 8.0.2 says that "public C++ interfaces and class layouts of 8.0.1 are preserved", so
  the shim should compile unchanged across maintenance releases. 8.1 is due on 2027-01-15.

## Build, the test lanes and licences

- **Toolchain.** Rust's `wasm32-unknown-emscripten` target, with Rust and Emscripten pinned in the repository
  (`kernel/rust-toolchain.toml`, a version file for Emscripten) and a container image that holds both. The two must
  match: mismatched versions are undefined behaviour (the research, "The toolchain for a wrapper").
- **The regular lane does not change.** `scripts/test.sh --all` uses a built module that was fetched once, like the
  packages. It fails with one clear line when the module for the checked-out kernel sources is missing.
- **A lane of its own.** `scripts/test.sh --kernel` builds the module and runs the Rust tests; it needs cargo and
  Emscripten, or the container. CI runs it when `kernel/` or the OCCT pin changes, and hands the built module to the
  other jobs of the same run.
- **Three rules for built modules,** whatever decision 2 chooses: a pull request that changes `kernel/` is tested
  against the module built from that change; what ships is what was tested; nothing needs cargo to run the regular
  lane.
- **The licence side at KM3 and KM4:** `NOTICE`, the app's `licences.txt` and `licenses/sources.txt` name NuoCAD's
  own build of OCCT; replicad's and opencascade.js's source archives go at KM4. `scripts/lgpl-sources.sh` checks the
  installed packages by name and version (`replicad-opencascadejs 1.2.1` today) and changes with them.

## Steps

Sizes are relative agent effort, as in the remote-runtime findings.

| Step | Builds | Needs | Size |
|---|---|---|---|
| **KM0 The gate** | The toolchain, proved in CI by the kernel lane's first job. One slice through every layer, with its names and refusals in Rust, its generated TypeScript types and the first form of the harness that runs both adapters. The measurements below. A report for the owner's go or no-go | decisions 4 and 7 | M |
| **KM1 The API** | `kernel/api` complete, as types, the debug record among them. The changes to today's interface, each decided, and those today's adapter can express landed on `main` over it. The generated TypeScript and schemas, and the type test against `src/kernel/types.ts`. `docs/kernel-api.md`. The harness for all methods. The build and fetch scripts, which also write each module's symbols file and the checked build ("Debug information"). The second build at OCCT's newest release | KM0 go; decision 2 | L |
| **KM2 The operations,** in six families | Per family: the shim's functions with their part of the debug record, the operations in Rust with names, refusals and checks, the geometry in `kernel/geom` they use, their tests. Done when both adapters agree on every test and recorded session that uses the family | KM1; decisions 5 and 9 before family c | XL |
| **KM3 The switch** | The new adapter is the default. The old one stays selectable for one release. Golden files recorded again only where a difference is explained. Everything that names the packages: `src/runtime/worker.ts`, `vite.config.ts`, `scripts/package-check.sh`, the agent plugin's lock (`scripts/plugin-runtime-lock.sh`), `scripts/lgpl-sources.sh`, `NOTICE`, the licence files, `ATTRIBUTION.md`, the library's peer dependencies, `README.md`, `docs/library.md`, `docs/cad-api.md` §7, `docs/release.md`, `docs/desktop/explanation.md` | all of KM2; decisions 1 and 3 | M |
| **KM4 Remove replicad** | The old adapter, `replicad` and `replicad-opencascadejs` go. `types.ts` holds no hand-written copy of a generated type. The nine test files that use replicad or OCCT directly as an oracle move onto a test-only entry of the module. The TypeScript copies of geometry that nothing outside the kernel uses go | one release after KM3 | S |
| **KM5 Following OCCT** | `scripts/occt-bump.sh` and its report; the first bump, to the newest release | KM1 | S |
| **KM6 Crash recovery** | Bodies as bytes outside the instance, a fresh instance after a trap, the staged retry, the time limit that ends a hanging worker ("Crashes and recovery"). A reproduction file after a trap holds the bodies' bytes | KM3; decision 8 | M |
| **KM7 The app on the new API** | `src/ops` and `src/runtime` call sessions and requests. Failures as data, time limits, crash notices, debug records and reproduction files reach commands, the UI and MCP tools. The package exports the API (`nuocad/kernel`). The geometry kept twice ends for callers that run beside the kernel | KM4 | L |

### KM0 in more detail: what the gate measures

**The slice** is `primitive`, `extrude`, `boolean`, `fillet`, `tessellate`, `measure` and `topology`, plus what
replay calls around them for the simplest recorded sessions to run (`lumps`, `meets` and `transform` are the
candidates): about ten methods.

1. **It builds.** OCCT, the shim and the Rust crates link into one module with pinned stable toolchains, in CI, from
   a clean checkout. The versions are written down. The checked build of the slice ("Debug information") builds
   and runs too, or what stops it is written down.
2. **It runs** under Node, under Bun and in a browser worker, through the generated TypeScript types.
3. **Failures.** A 50 mm fillet on a 10 mm box (the input `design.md` measured) returns a typed failure and the next
   call works. A deliberate panic in Rust returns `Internal` and the next call works. What a trap in the C++ does is
   written down. For each of the three, the debug record is shown; for the trap, the stack as the shipped module
   gives it and as the symbols file reads it back.
4. **Size:** raw, gzip and brotli, of the slice and as a projection for all families, beside today's 22.9, 7.19 and
   4.85 MB; and what function names add to each.
5. **Time,** side by side with today's adapter on one machine: loading, the steps of the 2026-11-21 table (extrude,
   fillet every edge, tessellate at 0.01 mm, amend) and an empty call across the boundary.
6. **The same answers.** The slice runs beside today's adapter on every existing test and recorded session that
   uses only its methods; how many those are is part of the report. Recorded: whether values are bit-identical,
   whether faces and edges come in the same order, and whether that holds when unrelated memory is allocated before
   each call.
7. **A deadline.** A boolean that runs longer than its deadline (two plates with some hundred holes each) stops
   at the deadline, and the session builds again afterwards. If the session is not usable after a stop, that is
   written down and the budget is offered only with a fresh session. The pairs of twisted bodies whose boolean hung
   for minutes (`TODOS.md`, "3D sketches") need the sweeps and are tried in KM2's family c.
8. **Today's patches.** What each of opencascade.js's nine patch scripts changes, and which the build carries.
9. **Bodies as bytes.** A body is written and read back in a fresh instance: the time, the size, and whether its
   faces and edges come back in the same order with the same roles. After a deliberate trap, a fresh instance with
   the bodies read back builds the next step.
10. **What it took:** hours of agent work and of build time, as the basis for KM2's estimate.

### KM2 in more detail: the six families

The methods of `GeometryKernel` at `931f6cd2`. KM1 may merge or split some ("Changes to today's interface").

| Family | Methods of `GeometryKernel` | Count |
|---|---|---|
| a. Solids and reads | `primitive`, `extrude`, `boolean`, `lumps`, `transform`, `faceSetTool`, `faceSlab`, `measure`, `topology`, `tessellate`, `triangles`, `edgeCurve`, `faceGeometry`, `faceSurfaces`, `faceDescriptors`, `facesAt`, `facesAmong`, `faceInside`, `faceNormal`, `holds`, `where`, `meets`, `distance`, `signedDistances`, `facesShare`, `faceStays`, `openEdges` | 27 |
| b. Rounds and walls | `fillet`, `fullRound`, `chamfer`, `shell`, `draftFaces`, `offsetFaces`, `thicken` | 7 |
| c. Sweeps | `sweep`, `sweepPath`, `screwSweep`, `revolve`, `revolveProfiles`, `loftProfiles`, `wrap` | 7 |
| d. Surfaces | `extrudeSheet`, `revolveSheet`, `sweepSheet`, `loftSheet`, `stitch`, `unstitch`, `reverseFaces`, `patchRegions`, `patchEdges`, `trim`, `split`, `untrim`, `extend`, `ruled`, `blend`, `boundaryLoop`, `boundaryNetwork`, `surfaceCorner`, `matchSurface`, `fairFaces` | 20 |
| e. Exchange | `readStep`, `writeStep`, `writeStepAssembly`, `meshToSolid` | 4 |
| f. Sections and outlines | `section`, `silhouette` | 2 |

The optional `memoryBytes` belongs to no family: it is the session's `memory_bytes`, in KM1.

How a family moves:

- **Both adapters run side by side.** An environment switch in `tests/support.ts` selects today's adapter, the
  module, or both. With both, every `GeometryKernel` call runs on each and is compared: the same success or failure,
  the same failure sentence, the same faces and edges with the same roles in the same order, measures within the
  golden files' own tolerances (one part in a million, 0.0001 mm).
- **Today's adapter is the oracle.** A difference is a bug in the new code until it is shown to be a fault of the
  old one, and then it is recorded with its reason.
- **A body cannot pass from one kernel to the other,** so the app switches all at once, at KM3. Until then the
  module runs only in tests.
- **Geometry that is also used outside the kernel exists twice for a while.** `twist.ts`, `mitre.ts`, `helix.ts`,
  `taperclose.ts`, `spacePath.ts`, `fair.ts`, `bezier.ts` and `tessellation.ts` are imported by `src/ops`,
  `src/ui`, `src/sketch` or `src/mesh` (to refuse early, to preview, to resolve a path). Their TypeScript stays for
  those callers, and the Rust copy is held to it by shared test vectors: the same inputs, the same outputs. KM7 ends
  the second copy for callers that run beside the kernel; a caller in the UI thread keeps its TypeScript. The five
  files only the adapter uses (`booleanCheck.ts`, `shellSamples.ts`, `heightFill.ts`, `matchSide.ts`,
  `chamferSides.ts`) go at KM4.
- **`main` keeps moving.** A method added to `GeometryKernel` while KM2 runs is added in Rust in the same pull
  request once its family has moved, and joins the family's list otherwise. Once a family has moved, new geometry
  for it that fills a gap of OCCT is written in Rust, in `kernel/geom`.

## Later, made possible and not planned here

Each needs its own decision, and most need a plan of their own.

| What | What it gives | Depends on |
|---|---|---|
| What today's build could not bind | Reading a STEP assembly's structure and writing product data through OCCT, not through its text; IGES; normal projection; the modifier `surface.morph` needs | KM3 |
| The replay memo kept across reloads | The bodies' bytes of KM6 stored on disk, so that opening a design does not rebuild it | KM6 |
| Names from history | Roles that follow lineage where OCCT's history is complete | KM3 |
| Records for a second kernel | Every call into `kernel/occt` during the recorded sessions, saved with its inputs and outputs: the test set a Rust implementation of a family is held to | KM3 |
| Threads | OCCT's parallel booleans and meshing. Needs cross-origin isolation; unconfirmed with Rust on this target | KM3 |
| A native build | The same crates for `nuocad-mcp` and a server, with threads. Results may differ from WebAssembly in the last bits | KM3 |
| Further gaps filled in Rust | The new geometry listed under "What the Rust layer adds over OCCT", in its order | KM4 |
| A Rust implementation of a family | The C++ replaced, one family at a time, by a port of OCCT's code or by solidcore. Departs from `design.md`, "Do not write a kernel" or "usd-brep: researched, not used for now", and its source decides its licence (the research, "What the LGPL 2.1 allows") | its own plan; decision 9 gives it numbers |

## Open decisions

Each is written to be read without the rest of this plan. The step that needs the answer is named.

1. **Which licence does NuoCAD's kernel code get?** It is the Rust crates and the C++ shim in `kernel/`. They will
   be compiled into the same WebAssembly file as OCCT, which is under the LGPL 2.1. Today NuoCAD's own code is
   JavaScript, bundled with the libraries' JavaScript bindings beside separate WebAssembly files (`NOTICE`); NuoCAD's
   own compiled code inside the library's file is new. Needed before KM3 (the first time such a file ships).
   - **(a) The Business Source License, like the rest of NuoCAD, with the permission `NOTICE` already gives**
     (modifying the library and reverse engineering to debug that). The kernel stays under NuoCAD's commercial
     terms. The LGPL allows a combined file under terms that permit modification for the user's own use; a lawyer
     should confirm that NuoCAD's licence does for every recipient. *Recommended, with that check.*
   - **(b) MIT or Apache-2.0 for the kernel crates.** No legal question, and other projects can adopt the kernel,
     which may bring attention. Competitors get NuoCAD's naming rules, checks and gap fillers.
   - **(c) Split:** the shim, `kernel/occt` and `kernel/geom` permissive, `kernel/ops` under the Business Source
     License. Others can reuse the generic part; the question of (a) remains for `kernel/ops`.
2. **Where are built kernel modules kept?** The module is a file of several megabytes built from `kernel/` with
   cargo and Emscripten, and the regular tests must run without either. Needed before KM1 (the first step whose
   tests use the module in the regular lane; KM0 runs in the kernel's own lane).
   - **(a) As assets of GitHub releases of this repository, named by a hash of what they were built from,** the
     way the LGPL source archives are (`lgpl-sources-<hash>`), and like them not marked as the latest release,
     because the install link points at the latest. CI builds a module when `kernel/` changes and publishes it when
     the change reaches `main`; a script fetches the one matching the checkout. *Recommended.*
   - **(b) In git** (with large file storage). No fetch step, but every kernel change adds megabytes to the
     repository for good.
   - **(c) Built wherever tests run.** No stored binaries, but every machine and CI job needs cargo and
     Emscripten, a first build takes many minutes, and `AGENTS.md`'s "no cargo, no network" rule goes.
3. **How do apps that embed NuoCAD change over?** The `nuocad` package names `replicad` and
   `replicad-opencascadejs` as peer dependencies; an embedding app (Wingwright Studio) installs them, and host and
   NuoCAD share one OCCT load that way (the extensions plan, `docs/library.md`). With the module they are replaced
   by NuoCAD's kernel. A host that keeps replicad for its own geometry then loads two OCCT builds, about 5 MB
   compressed more, until it moves that geometry onto NuoCAD's kernel API (exported at KM7). Needed before KM3.
   - **(a) One release offers both,** the module by default and replicad behind a switch, and the next release
     drops replicad. *Recommended:* one release of overlap, then one kernel to maintain.
   - **(b) Both stay selectable until KM7,** when a host can move onto NuoCAD's kernel API. No host ever loads two
     OCCT builds; every kernel change is made twice until then.
4. **What must the gate (KM0) show for a go?** KM0 builds one slice of about ten methods and measures it against
   today's adapter. Needed before KM0 ends. Proposed thresholds, each to confirm or change:
   - The module builds in CI with stable toolchains (no nightly compiler).
   - The slice agrees with today's adapter on every existing test and recorded session that uses only its methods.
   - No step of the 2026-11-21 timing table is more than 10% slower.
   - The compressed size projected for all families is at most 10% above today's 4.85 MB.
   - A failed fillet and a caught panic leave the session usable.
5. **May upstream solidcraft's Rust be taken where the kernel fills a gap?** NuoCAD's own geometry (coils, twisted
   sweeps, mitres, fairing, the height-field fill) was ported from solidcraft's Rust (`crates/kernel-solidcore`)
   into TypeScript as "the rules, not the Rust", and adapted to OCCT on the way. It now goes back into Rust. Needed
   before KM2's family c (sweeps).
   - **(a) Translate NuoCAD's TypeScript as it is.** The results stay what they are today and the old adapter can
     check them. *Recommended for the first pass.*
   - **(b) Take upstream's Rust files (MIT) where they fit.** Syncing with upstream gets cheaper for those files,
     but they sit on solidcore's types, results change where NuoCAD's port departed from upstream, and the README's
     "porting behaviour and data, not Rust" no longer holds for the kernel.
6. **Should OCCT's vendor be asked about CascadeGeometryLight?** On 2026-12-12 the vendor published the interface,
   without the implementation, of its own C interface over a new kernel, with Rust and WebAssembly bindings, for
   non-commercial preview. Its terms, its price and what it means for the open-source OCCT are unknown. Not needed
   by any step.
   - **(a) Ask now,** beside the work. The answers bear on how far to rely on upstream's fixes. *Recommended.*
   - **(b) Do not ask,** and only watch the repository.
7. **When does this start?** KM0 is of medium size and decides everything after it. KM2 is very large and touches
   `src/kernel/`, which the solidcraft port changes weekly. Starting also leaves premise 1 of `design.md` in one
   respect: it counts a thin wrapper over replicad as success, and this plan replaces replicad with NuoCAD's own
   Rust and C++.
   - **(a) KM0 now, the rest decided with its numbers.** *Recommended.*
   - **(b) Everything after the port's current milestone,** so that `GeometryKernel` holds still while it moves.
   - **(c) Not now:** the research and this plan stay as a record.
8. **Should the kernel recover from crashes by itself?** Today a crash inside OCCT (a WebAssembly trap) makes
   NuoCAD refuse every later build until the app is reloaded, for every open design. Step KM6 keeps each body as
   bytes outside the kernel, starts a fresh kernel after a crash, and retries the change. That departs from
   `design.md`, "Where the memo lives", which keeps built bodies only inside the kernel. Needed before KM6.
   - **(a) Yes, as step KM6, after the switch.** Each body is written once more, at a cost in time and memory that
     the gate measures. *Recommended.*
   - **(b) Yes, and before the switch,** so that the first release on the new module already recovers. The switch
     comes later by the size of KM6.
   - **(c) No.** A crash keeps needing a reload, as today.
9. **Should upstream's Rust kernel, solidcore, be measured before the operations are moved?** solidcore is the
   kernel upstream solidcraft builds on today: a Rust port of NVIDIA's SMLib under Apache-2.0, in safe Rust, built
   for plain WebAssembly. It is the other candidate, beside a port of OCCT, for the Rust kernel that could later
   replace the C++. `design.md` decided against SMLib as the kernel on 2026-10-13, first of all for lack of a
   WebAssembly build. The measurement would build solidcore for WebAssembly and run the gate's slice on it: size,
   time, and its answers beside OCCT's on NuoCAD's tests. Needed before KM2.
   - **(a) Yes, beside KM1.** A piece of work of about the gate's size. It tells, before 17,500 lines are moved,
     whether that Rust kernel is years away or close. It changes nothing in what KM2 builds: the API and NuoCAD's
     own Rust code do not depend on the kernel below. *Recommended.*
   - **(b) No.** OCCT only, as the request says; solidcore stays a row under "Later".

## Risks

- **The toolchain pair.** Rust's standard library for this target is built against one Emscripten version, and
  which one is not documented per release. A mismatch is undefined behaviour. KM0 pins a pair that passes; the
  fallback is building the standard library, which needs a nightly compiler.
- **Size of the work.** About 17,500 lines of TypeScript become Rust: the adapter's 14,171 and 3,337 of geometry
  (the eleven gap-filling files and the two small helpers). About 90 OCCT classes get shim functions. The old
  adapter as an oracle, call by call, is what keeps this from being a rewrite on faith.
- **An interface that changes while it is ported.** Each change to `GeometryKernel` lands on `main` first, with
  its tests, before the family that uses it moves.
- **Different names, same geometry,** in two ways. OCCT orders some results by memory address, and the module
  allocates differently from today's bindings. And NuoCAD numbers a step's faces and edges in position order, so a
  difference in the last bits of a coordinate can rename them (the remote-runtime findings). The recorded sessions
  are the check for both, and KM0 measures how often either happens.
- **Today's build is patched,** and the patches were not read for this plan. One of them concerns the order of
  offset results. A build without them may not give today's answers; KM0 settles which to carry.
- **Two copies of shared geometry** until KM7.
- **NuoCAD owns the C++ build.** Today replicad's maintainer builds OCCT. After KM3 an Emscripten or OCCT change
  that breaks the build is NuoCAD's to fix.
- **Upstream's direction.** The vendor is building a new kernel and a product over it (decision 6). If fixes stop
  reaching the open-source OCCT, the reason for keeping the C++ weakens and a Rust kernel's turn comes sooner.
- **A crash still ends its instance.** KM6 makes the restart cheap; it does not prevent the crash, and none of it
  is verified before KM0's measurement. Reading a body back may change the order of its faces.
- **Symbols must be kept** for as long as a module is in use, or its stacks cannot be read. They are stored beside
  the module (decision 2).
- **The download may grow.** Rust's standard library and NuoCAD's kernel are added to OCCT, and OCCT's STEP toolkit
  needs toolkits beyond the modelling core. KM0's projection is the check.

## Tests

- **Rust:** `kernel/geom` is tested natively with `cargo test` (no OCCT, fast). `kernel/ops` is tested through the
  built module under Node.
- **Both adapters:** every `GeometryKernel` test and every recorded session, as described under KM2.
- **Recorded sessions** (`tests/sessions/`) replay on the module to the committed golden files; this is the gate
  the remote-runtime findings named.
- **BenchCAD:** `scripts/test.sh --bench` on the module before KM3, as `AGENTS.md` asks for changes to
  `src/kernel/`.
- **Order under other allocations:** the sessions replayed with unrelated memory allocated before each call must
  give the same names.
- **Recovery** (KM6): a test-only operation traps on request; the session's bodies are read back in a fresh
  instance, and the recorded session it interrupted ends at the same golden file.
- **Debug records:** a failed fillet's record names the shim function and OCCT's exception; the test-only trap
  gives a stack that the symbols file reads back to source lines; a saved reproduction file fails the same way in a
  fresh instance.
- **Random inputs:** at most two such runs at a time, each with a time limit.
- **Types:** the generated TypeScript types and the hand-written ones accept each other until KM4.

## Agents

No step up to KM6 adds or changes a command or a view tool, so nothing there is missing for agents (`AGENTS.md`,
"Agent parity"). A crash notice of KM6 is part of a command's result, which agents read as users do. KM7 changes
what a failed command reports (the faces at fault, a time limit that ran out, the debug record) for the UI and for
the MCP tools in the same change, through the command registry. Saving a failure's reproduction file is offered to
agents in that change too.

## Not in this plan

- A Rust port of OCCT, or of any family of it, and solidcore as a kernel.
- New modelling features. Every step moves what exists.
- The sketch solver: planegcs stays a module of its own.
- A kernel for meshes.
- A runtime on a server, or a move of the process boundary.
- A third-party wrapper, and CascadeGeometryLight.
- Sending failure reports to anyone automatically.

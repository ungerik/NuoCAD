# Plan: NuoCAD's own kernel module, OpenCascade behind a Rust and TypeScript API

Written 2026-12-27 from `main` at `931f6cd2`, at the owner's request ("plan the tightly wrapped C++ OCCT variant to
be implemented in this repo with the option to later replace the C++ version with a Rust port. But for now we want
the best possible Rust and TypeScript API with the original C++ to benefit from bugfixes there"; and, the same
day, "I meant no third part wrapper. the api should actually not tightly represent OCCT, but be more high level and
represent what NuoCAD needs and fill in the gaps to the C++ with Rust code"). Status: **proposed**. Nothing is
built. Ten decisions are open for the owner ("Open decisions").

Revised the same day, three times: after a review found gaps in crash recovery, in the gate and in the licence's
timing; after an earlier research session on OCCT itself (2026-12-23), whose notes are not on `main`, was read;
and after the owner decided that the sketch solver comes under the same API ("The sketch solver").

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
   NuoCAD builds what it wraps, Rust fills what the solver lacks, and in the end the solver is Rust as well. A
   measurement made after that decision leaves its order open (decision 10).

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
  the same change is retried (step KM6). The same crates also build natively.
- **What it does not fix.** The download does not shrink much, a crash inside the C++ still ends the instance it
  happens in, and results are not guaranteed to be the same bits on every platform. Those need a Rust kernel. An
  operation that hangs is not ended by this plan either; that needs the kernel in a worker of its own.
- **How a Rust kernel stays possible.** Every use of OCCT sits in one crate, behind Rust functions that carry no
  OCCT type. A Rust implementation can later replace one family of those functions at a time and be checked against
  the C++ one. It may be a port of OCCT's code (a third party published one in December 2026), upstream
  solidcraft's Rust kernel solidcore, or another Rust kernel (decision 9).
- **How upstream's fixes arrive.** OCCT is pinned by commit and hash, in the file that already pins it for the
  licence (`licenses/sources.txt`). NuoCAD's own fixes go upstream first; one it needs sooner is carried as a
  numbered patch until upstream has it. A bump is a script, a rebuild and the test suites, and CI builds the newest
  release beside the pinned one from step KM1 on.
- **Steps.** KM0 is a gate: one slice end to end, measured, with a go or no-go by the owner. KM1 writes the API
  and the changes to today's interface. KM2 moves the operations in six families, each checked against today's
  adapter call by call. KM3 switches. KM4 removes replicad. KM5 follows OCCT's releases. KM6 recovers from crashes.
  KM7 moves the app's own code onto the new API. KS0 to KS3 bring the sketch solver under the same API. What the
  module makes possible afterwards is listed and not planned.
- **The sketch solver comes under the same API.** Solving a sketch becomes a request like any other, served by a
  small file of its own that loads first, as PlaneGCS does today. Upstream solidcraft's Rust solver compiles to
  WebAssembly unchanged and solved a test sketch (measured 2026-12-27). Steps KS0 to KS3 cover it; decision 10
  asks whether PlaneGCS's C++ is still built in this repository first, as the owner said before that measurement,
  or whether the Rust solver takes its place directly.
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
| `design.md`, "Whether the kernel needs its own process at all" (open; measured 2026-10-14) | An OCCT exception is catchable and the next build works; a trap ends the instance | KM0 repeats the measurement on the new module; KM6 answers it for traps, with a fresh instance inside the same worker; an operation that hangs stays open |
| `design.md`, "Assertion failure, and kernel failure, during replay" (proposed) | A step that throws is marked unbuildable; the entry lands | unchanged: a typed failure still marks the step unbuildable |
| `2026-11-21-remote-runtime-findings.md`, "A native kernel" | Two adapters "must then replay every log identically"; "The recorded sessions are the gate"; a native adapter is "written again in C++ against OCCT" | the same gate for KM2 and KM3. The adapter is written once more, in Rust, in a form that serves WebAssembly now and a native build later |
| `2026-11-21-remote-runtime-findings.md`, "Why the kernel seam is not the boundary" | `GeometryKernel` is synchronous and a body is a pointer | the seam stays synchronous inside the worker. Bodies become ids and requests become data, which removes the two obstacles named there; moving the boundary is not part of this plan |
| `2026-11-18-extensions-mesh-assemblies.md` and `library.md` | "Host and NuoCAD share one OCCT instance": both install the same replicad peers, so OCCT loads once | **departs** once replicad is gone from NuoCAD: a host that keeps replicad for its own geometry loads two OCCT builds; decision 3 |
| `cad-api.md` §7, "Seams" | Documents `GeometryKernel` as the kernel seam | updated with every change KM1 makes to the interface, and at KM3 and KM7 |
| `AGENTS.md`, "Testing" | `scripts/test.sh --all`: "no cargo, no network". "a faster way must give the same answers (the golden sessions, and the old code beside the new one on recorded sketches)" | followed: the built module is fetched once like the packages; the old adapter runs beside the new one until KM4 |
| `CONTRIBUTING.md`, "Working on the code" | Adapted code gets a row in `ATTRIBUTION.md` and a header comment | followed for every unit translated from replicad or taken from upstream |
| `deploy.md`, `NOTICE`, `licenses/sources.txt` | The LGPL libraries' source is offered per release (LGPL 2.1 sections 6(c) and 6(d)) | followed; the sources named change at KM3 and KM4 |
| `cad-landscape.md`, "Ideas worth taking, by step" | Mint entity ids from OCCT's own history; typed results when a reference is resolved | the API returns history and says how much of it is known. Using it for names is listed under "Later" |
| `design.md`, the port plan's departures from v1 | The sketcher's solver sits behind a seam, "with planegcs as the first implementation (gate decision uc2b) and solidcraft's own LM solver as a later second one" | kept, and changed in how: the second solver is upstream's Rust compiled as it is, not a port to TypeScript (the porting guide's `PortedLmSolver`), and it replaces PlaneGCS instead of standing beside it ("The sketch solver"; decision 10) |
| `design.md` *(Decided 2026-12-20, extensions plan decision 55)* | An imported body's faces are named in its STEP file's order | followed: the order the API defines keeps it ("What the Rust layer adds over OCCT") |
| A research session on OCCT itself, 2026-12-23. Not on `main`: its notes are `docs/opencascade-bugs.md` and `scripts/opencascade-bugs/` on the local branch `research/opencascade-project-health` | Its recommendation: contribute to OCCT in small steps, do not fork it and do not port it; carry a few patches in NuoCAD's own build for urgent bugs; test an existing Rust kernel behind NuoCAD's interface, solidcore first. The owner: "let's use 8.0.2". Open there: where a build of 8.0.2 is hosted, and whether five collected bugs are reported | followed: the C++ stays, fixes go upstream first and patches are carried by number ("Following OCCT"). Decision 9 is that test, and decision 2 answers the hosting |
| Upstream solidcraft, `docs/kernel-support.md` and `vendor/occt-capi` | Upstream wrapped OCCT itself, natively, as an experiment behind its kernel interface: of its corpus of 185 designs, 182 pass on solidcore and 179 with OCCT taking the operations it covers | read in KM0 before the shim is written; decision 5 asks whether its code may be adapted |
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

Everything from `kernel/wasm` down is one `.wasm` file, loaded separately, as the OCCT file is today. The sketch
solver is a second, small file behind the same API, loaded first ("The sketch solver").

### The five crates

| Crate | Holds | Depends on |
|---|---|---|
| `kernel/api` (`nuocad-kernel-api`) | The public API as types: each operation's request and result, failures, history, topology with roles, budgets. No code that builds anything, no OCCT. The TypeScript types and JSON Schemas are generated from it | serde, `ts-rs`, `schemars` |
| `kernel/geom` (`nuocad-kernel-geom`) | NuoCAD's own geometry and checks, as plain arithmetic. Today's eleven gap-filling files (`helix.ts`, `twist.ts`, `mitre.ts`, `fair.ts`, `heightFill.ts`, `taperclose.ts`, `matchSide.ts`, `chamferSides.ts`, `spacePath.ts`, `booleanCheck.ts`, `shellSamples.ts`) and two small helpers (`tessellation.ts`, `bezier.ts`). This is where further gaps of OCCT get filled | `api` |
| `kernel/occt` (`nuocad-kernel-occt`) | Every use of OCCT. The C++ shim, and safe Rust functions over it that take and return plain data and opaque shape handles. Not public: only `ops` uses it | OCCT, at build time |
| `kernel/ops` (`nuocad-kernel`) | The operations: an extrude that names its faces from the profile's curves, a fillet that refuses by name when a round does not fit, a boolean that checks its own result. Sessions and bodies | `api`, `geom`, `occt` |
| `kernel/wasm` (`nuocad-kernel-wasm`) | The exported functions, reading requests and writing results, and `catch_unwind` round every call | `ops` |

A sixth crate, `kernel/sketch` (`nuocad-kernel-sketch`), holds the sketch solver behind the same API: the solve
request, the report with NuoCAD's names, and what the solver lacks ("The sketch solver"). It depends on `api` and
on the solver: upstream's Rust crate, or, under decision 10's first option, a seventh crate `kernel/planegcs` with a
C interface over PlaneGCS's C++. `kernel/wasm` builds the two files.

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
parts (decision 9):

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
Apache-2.0. KM0 reads it before the shim is written. Whether its code may be adapted is decision 5.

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
2. **A defined order** of faces and edges. OCCT orders some results by memory address.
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
6. **Time limits and crash recovery** for the operations OCCT cannot cancel (step KM6).
7. **One accuracy policy:** one tolerance for a design, and one fixed ladder of fuzzy values for booleans, where
   the adapter chooses per call today.
8. **Exact surfaces recognised.** A result that is exactly a plane or a cone and comes back as a free-form surface
   is turned back into the exact one.

**Parity comes first.** KM2 builds each of these only as far as today's adapter already does it, so that the two
adapters agree. What goes further (history filled by matching, exact surfaces recognised, one tolerance ladder, a
stricter boolean check) is switched on after KM3, one at a time. Each is measured on the recorded sessions first,
and one that changes an existing rule needs the owner's decision. The defined order of item 2 is today's order
written down: a step's faces and edges in position order, and an imported body's faces in the order of its STEP
file (`design.md`, decided 2026-12-20).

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

pub struct BodyId { pub session: u32, pub generation: u32, pub index: u32 }   // never reused across instances

pub struct Done<T> {
    pub value: T,
    pub history: History,        // per output: which input it came from, and whether that is exact, inferred or unknown
    pub notices: Vec<Notice>,    // what was built with a reservation: "built after a kernel restart" among them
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
    Crashed { retried: bool },               // the instance trapped and was replaced (step KM6)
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
- **Bodies are ids in a session.** A session holds one design's bodies. TypeScript holds ids, not objects. An id
  names its session and the instance's generation, so an id from an instance that has been replaced is refused and
  can never free a body of the new one.
- **A body never changes once made, and the kernel enforces it.** OCCT's booleans run in a mode that may change
  their inputs unless told otherwise, and meshing attaches triangles to a shape; today's adapter makes copies for
  that reason (`copyOfShape`). The kernel sets the non-destructive mode or copies, and the checked build compares
  every input's bytes before and after an operation, whether it built, failed or was stopped.
- **Freeing is by scope, with a net.** The replay memo releases a body when it lets it go, and closing a design
  releases its session. While `GeometryKernel` is the seam, the thin adapter also registers each `Body` object with
  a `FinalizationRegistry`, as replicad does for its wrappers today; that catches what the scopes miss and is not
  relied on, because a finalizer may run late or never. KM1 designs the scopes; a long editing session is the test.
- **A failure or a panic leaves the session as it was.** An operation computes first and publishes its bodies last.
  OCCT's objects are freed as Rust unwinds. A panic while publishing marks the session unusable, and it is replaced
  as after a trap. `catch_unwind` catches a panic; it does not undo a half-finished change, so this order is what
  makes "the next call works" true.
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
- **Order is defined by the API.** Faces and edges are returned in an order the API defines, never in the order of
  a map keyed by memory addresses, and no id is derived from an address.
- **Units as today.** Lengths are millimetres. Angles are degrees in most methods and radians in some (a chamfer's
  angle, a face's angular range, several surface operations). Each field's type says which, and KM1 decides whether
  to make them one.

### Changes to today's interface

The owner allowed them on 2026-12-27. KM1 decides each; these are the candidates found in `src/kernel/types.ts`:

| Today | Candidate change | What it gives |
|---|---|---|
| Edges are given by their midpoints (`edgeMidpoints`), faces by their index in position order | Faces and edges are given by the ids of the body's own topology | No search by point. Whether a reference survives an edit is still decided by the step's naming rules, not by the id |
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
- **`src/kernel/types.ts` keeps its names.** At `931f6cd2`, 194 files under `src/` and `tests/` import it by path,
  and nine more beside it in `src/kernel/`. The generated data types go to `src/kernel/generated/` and `types.ts`
  re-exports them. What cannot be generated stays hand-written there: the `GeometryKernel` interface, the
  `KernelFailure` class and six constants. Until KM4 a type-level test proves the generated types and the
  hand-written ones accept each other.
- **One interface stays between `src/ops` and the kernel** until KM7: `GeometryKernel`, in the shape KM1 gives it.
  Its new implementation, `src/kernel/module.ts`, is thin: each method builds one request and reads one result.
- **The new API is what callers get in the end.** KM3 exports it from the package (`nuocad/kernel`), so that an
  embedding app can move its own geometry onto it. KM7 moves `src/ops` onto sessions and requests, so that failures
  as data, time limits and crash notices reach commands and agents.
- **Across the boundary:** a request and its result are JSON text; bulk data are byte buffers beside it. KM0
  measures the cost of a call. MessagePack is the fallback and changes no type.
- **Mesh bodies stay in TypeScript.** `src/kernel/meshbody.ts` is imported by seven files outside the kernel; the
  thin adapter keeps answering for mesh bodies itself, as the adapter does today. In the client a body is an id of
  an exact body or a mesh body object, and the client answers what concerns a mesh body without calling the module.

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
  that decision 1 stays open.
- **Attribution.** Every translated unit gets its row in `ATTRIBUTION.md` and its header comment
  (`CONTRIBUTING.md`).

## Crashes and recovery

The owner asked on 2026-12-27 whether crashes of the C++ are handled gracefully, and whether a change can be
retried. Nothing below is verified by a build; KM0 measures the first part.

**Today.** A C++ exception is caught and the next build works. A WebAssembly trap makes the adapter refuse every
later build until the app is reloaded (`refuseIfTrapped`). Nothing ends an operation that hangs. In the browser the
worker owns the whole runtime: the document, the log, the files it holds, the replay state, the solver and the
clients connected to it (`CadRuntime`, `src/runtime/answer.ts`). A client whose worker dies answers every waiting
and later request as failed (`src/runtime/client.ts`). In `nuocad-mcp` under Node or Bun the kernel runs in the
same process as everything else.

**Two failures, two answers.**

| Failure | What is lost | What this plan does |
|---|---|---|
| A trap inside the kernel | The WebAssembly instance: its memory can no longer be trusted. The worker's JavaScript is intact, with the runtime, the document and the log | Step KM6: a fresh instance replaces the dead one inside the same worker, or the same process |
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

**The retry is the same change, once, on the fresh instance.** The same change in the same state crashes again,
because WebAssembly is deterministic. A fresh instance is not in the same state: its memory is laid out anew and
nothing has leaked, so a crash that came from the old instance's state does not come back. The result carries a
notice. If it crashes again, the step fails with the kind `Crashed`, and everything else keeps working. A trap
while bodies are read back ends the recovery for that change in the same way.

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

**It answers part of two open items:** `design.md`, "Whether the kernel needs its own process at all", and
`TODOS.md`, "One document's WebAssembly trap stops every document". Hangs stay open in both.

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
runs any more, but JavaScript can still read its memory, and takes the record from there (KM0 shows that the
record is whole there). After a worker has been
ended, only what the caller knew is left: the request and how long it ran.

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
before KM6 the file then holds the design's log and its files, which rebuild the bodies, and from KM6 on the bytes
already exist outside the instance.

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

- **One pin.** The `occt` line of `licenses/sources.txt` already names OCCT's archive by commit and SHA-256 for the
  licence. The kernel build reads the same line, so what is built is what is offered as source.
- **The first build matches what `main` ships then,** in OCCT's commit and in the flags
  (`-O3 -msimd128 -fwasm-exceptions`), so that the old and the new adapter are compared on the same OCCT. Today
  that is 8.0.1 (`b8f597c6`). The owner said on 2026-12-23 to move to 8.0.2; a build of today's package on 8.0.2
  exists on the owner's machine and waits for a place to be hosted, which decision 2 also answers. Other flags
  (`-Oz`, link-time optimisation) are tried after KM3, as changes of their own.
- **Today's build is patched.** opencascade.js applies nine patch scripts (`src/patches/patch_*.py` at its pinned
  commit `341fa789`). The research session of 2026-12-23 read them while building 8.0.2: two of the patched files
  changed in 8.0.2, and four patches answer real faults of OCCT: a crash when a meshed shape is converted to
  B-splines again (not reported upstream), the order of an offset's faces (an open pull request upstream), the unit
  of a material's density in STEP (reported upstream), and a circle construction that finds one circle of two
  (fixed on upstream's development branch). KM0 reads all nine. Those that change OCCT's results are
  carried as numbered patch files, each with the upstream issue it answers, and each goes when upstream has it.
- **Fixes go upstream first.** NuoCAD's own fix to OCCT is an issue and a small pull request to OCCT, which needs a
  contributor agreement signed by the owner. A fix NuoCAD needs sooner is carried as a numbered patch in the same
  way and goes when upstream has it. Five bugs with C++ cases are collected and not posted (the research, "Earlier
  research on OCCT itself"); what is sent is the owner's decision there, not a step of this plan.
- **A bump is a procedure** (KM5): `scripts/occt-bump.sh` moves the pin, rebuilds, and runs the kernel's tests, the
  recorded sessions and the BenchCAD lane. Its report sorts what moved: nothing, names, geometry within tolerance,
  geometry beyond it. Golden files are recorded again only with the reason in the commit, as `AGENTS.md` asks. The
  2026-12-23 session did one bump by hand: on 8.0.2 one recorded session of all moved (`surface-tools`, by a fix to
  how a patch's error is reported), and no code had to change.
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
- **Three rules for built modules,** whatever decision 2 chooses: a pull request that changes `kernel/` is tested
  against the module built from that change; what ships is what was tested; nothing needs cargo to run the regular
  lane.
- **The licence side starts with the first published module,** which is KM1 if decision 2 stores modules as
  release assets. A published module is a distribution of OCCT, linked with NuoCAD's own code. From then on:
  - decision 1 is answered;
  - each published module has an archive beside it with what a recipient needs to build the module again with a
    changed OCCT (LGPL 2.1, section 6): OCCT's source at the pin, the patches, NuoCAD's kernel sources or their
    object files, the build scripts and the toolchain versions. `scripts/lgpl-sources.sh` grows to make and check
    it;
  - the kernel lane proves it: it builds the module from that archive with one line of OCCT changed.
- **At KM3 and KM4:** `NOTICE`, the app's `licences.txt` and `licenses/sources.txt` name NuoCAD's own build of
  OCCT; replicad's and opencascade.js's source archives go at KM4. `scripts/lgpl-sources.sh` checks the installed
  packages by name and version (`replicad-opencascadejs 1.2.1` today) and changes with them.
- **How upstream reads the same licence.** Its OCCT experiment keeps OCCT in a library of its own, linked
  dynamically, "so it stays a separate, replaceable library", and says that OCCT "is never linked statically into a
  SolidCraft binary, and there is no wasm build of it" (`vendor/occt-capi/README.md`). This plan links statically
  into one file and answers section 6 with the archive above. Decision 1 has upstream's shape as its last option.

## The sketch solver

The owner asked on 2026-12-27 whether PlaneGCS, the sketch solver, should be wrapped in the same way as OCCT, and
decided the same day: "use one api, wrap PlaneGCS's C++ ourselves, polyfill with rust what we need for the optimal
api, then later replace everything with rust". The owner then asked how manageable the Rust solver is. The
measurement below answers that, and it puts one part of the decision in question: the order (decision 10).

### How the solver is used today

| | OCCT today | PlaneGCS today |
|---|---|---|
| The interface NuoCAD's code calls | `GeometryKernel`, 67 methods | `SketchSolver`, three methods (`src/sketch/solver.ts`) |
| What crosses | Objects that live in the kernel's memory and must be freed | Plain data: a sketch model in, a report out |
| State kept between calls | Every body | None: each solve builds its system and destroys it |
| After a crash | Every later build is refused until a reload | The module is replaced and the next solve works (`tests/planegcs-restart.test.ts`) |
| Size | 22.9 MB | 0.48 MB (0.14 MB with brotli) |
| When it loads | Late; solids wait for it | First; a design without bodies starts on it alone (`src/runtime/lateKernel.ts`) |
| The code that talks to it | One file of 14,171 lines | One file of 1,084 lines and six helpers of 961 |
| Who builds it | A third party (`replicad-opencascadejs`) | A third party (`@salusoft89/planegcs` 1.3.0: FreeCAD's solver, with about a dozen text replacements in its C++ and generated bindings) |

**What is wrong with it today** (`TODOS.md`):

- The third party's build has a fixed memory size. A solve aborts at about 1,800 entities, where NuoCAD allows
  10,000 ("planegcs runs out of memory far below MAX_ENTITIES"). NuoCAD refuses a connected group of more than 600
  unknowns before the solve (`MAX_GROUP_UNKNOWNS`), and that check does not count equations.
- It moves points differently from upstream's solver when a dimension changes ("What planegcs moves least differs
  from upstream's solver").
- What it lacks is spelled out in its own terms, in TypeScript: ellipses, patterns, mirrors, arcs that close a
  cycle, distances to a circle's far edge, tangency and curvature at a spline's end.

### What is decided (2026-12-27)

1. **One API.** Solving a sketch is a request of the kernel's API like any other: the same envelope (`Done`,
   `Failure`), failures as data, the debug record, a budget, generated TypeScript types and schemas, one package
   (`nuocad/kernel`), one build and test lane. A solved sketch's curves are the profiles an extrude takes, so
   sketches and solids share those types.
2. **NuoCAD builds what it wraps.** No third party's build sits between NuoCAD and the solver's source, as for
   OCCT.
3. **Rust fills what the solver lacks** (the table below).
4. **In the end the solver is Rust,** as the kernel is meant to be.

**One API is not one file.** One API is one set of types and one way to call. This plan keeps two WebAssembly
files behind it: a small one for sketches, loaded first, and the large one for solids, loaded late, as today. In
one file, sketching would wait for a download of about 23 MB where half a megabyte is enough today, and a trap in
either part would end the other. `Session` hides which file answers a request. This is the plan's reading of "one
api"; one file for both is possible at that cost, and is a change to this paragraph only.

**The sketch model stays TypeScript.** `src/sketch/model.ts`, the editing commands and the profile search run in
the UI thread as well as in the worker. Only solving moves under the API.

### What the Rust layer adds for sketches

| Gap | Today | In Rust |
|---|---|---|
| NuoCAD's constraints in the solver's terms | `planegcs.ts` and its six helpers, 2,045 lines of TypeScript | The same translation in Rust while PlaneGCS solves. None of it with upstream's solver, which has these constraints itself |
| A sketch that is too large | A refusal before the solve by a check that does not count equations; past it, the module aborts | A refusal as data from a check that counts what the solver's memory depends on, and memory that grows |
| Which coordinate is free | `freedoms`, NuoCAD's addition to upstream's report, probed in TypeScript | In Rust, beside the solver's own analysis |
| What a report names | Hidden helper primitives carry tags so that no report names them | The report names NuoCAD's constraints only, by construction |
| A crash | The module is replaced, the caller gets `SolverRestarting` and asks again | `Crashed { retried }` in the envelope, as for solids. A sketch is small, so its reproduction file is always complete |
| A solve that takes too long | Nothing ends it | A budget, where the solver can be stopped: upstream's takes one (`Budget`); PlaneGCS offers a limit on iterations only |
| Which strategy ran | DogLeg, then two more methods for sketches of at most 150 points, and an ellipse's two layouts in turn, decided in TypeScript | The order fixed in Rust and named in the debug record |
| The same movement as upstream | Differs | Only upstream's solver gives it |

### The Rust solver exists and runs as WebAssembly (measured 2026-12-27)

Upstream solidcraft's solver is Rust: the crate `crates/sketch` (MIT or Apache-2.0), read and built at NuoCAD's pin
`0b976da3bc24`. The porting guide planned to port it to TypeScript "later, as `PortedLmSolver`". With a Rust
workspace in this repository it can be compiled as it is.

| Question | Result |
|---|---|
| Does it compile to WebAssembly unchanged? | Yes. `cargo check -p solidcraft-sketch --target wasm32-unknown-unknown` passes with upstream's kernel (the feature `solidcore`, 71 s) and without it (23 s). Upstream checks this itself (`cargo xtask wasm`) |
| Does it run? | Yes. A throwaway module with one exported function, built for release without upstream's kernel, has no imports and solved a sketch in Node: a slanted line asked to be horizontal, 10 mm long and 3 mm right of the origin came back so, in 4 iterations, with one degree of freedom left. 6 ms for the first solve, 0.04 ms for each of 200 more |
| How large is it? | 1.72 MB (0.37 MB with brotli) without upstream's kernel. 7.26 MB (1.60 MB) with it |
| How much code is it? | About 13,000 lines for the solver (`solver.rs` with 6,991, and twelve files beside it), in a crate of 85,145 lines with 1,008 tests |
| How fast does upstream change it? | 83 commits touched the solver's main files in the 30 days to 2026-12-27. `solver.rs` had 2,430 lines when NuoCAD first read it |
| Does it fit NuoCAD's sketches? | By name, 31 of the 34 kinds of constraint in `src/sketch/model.ts` are among upstream's 39; NuoCAD's model is a port of upstream's. Points held for one solve, a point dragged toward a target, and the determined, redundant and failing constraints are in its interface |
| How large a sketch does it take? | 4,000 unknowns in one connected group (`MAX_COMPONENT_VARS`) |

What follows:

- **A port to TypeScript is not manageable.** It would follow code that changes almost three times a day.
- **Taking it as Rust is.** An update is a move of the pin NuoCAD already keeps for upstream, and a test run.
- **It needs upstream's kernel for one thing: splines.** In a handful of places the solver asks the kernel for
  the nearest point on a spline and the direction there (`solidcraft_kernel::curves`). Without the feature
  `solidcore` those calls answer "this build has no geometry kernel". Sketches with constraints on splines
  therefore need the larger build, or those few functions from NuoCAD's own Rust geometry, which needs a small
  change to the copy of upstream's crate. Only a sketch without splines was run.
- **Its licences.** The crate is MIT or Apache-2.0. It builds on `cad-geom` and `cad-values` from upstream's
  solidcore workspace, which are Apache-2.0. Taking the Rust itself is decision 5's second option, and the README's
  "porting behaviour and data, not Rust" then no longer holds for the solver.
- **Not measured:** NuoCAD's sketch tests and recorded sessions on it, its speed on large sketches beside
  PlaneGCS, and what of `SketchSolver` it lacks (`freedoms`, a radius dragged toward a target). Step KS0 measures
  these.

### The two orders (decision 10)

| | PlaneGCS's C++ first, then Rust | The Rust solver directly |
|---|---|---|
| What is built | Step KS2 (PlaneGCS built here), then step KS3 (the Rust solver) | Step KS3 only. Today's package stays until KS3 switches, as the fallback and the comparison |
| A second C++ library | FreeCAD's PlaneGCS (about 450 KB of C++ in eleven files) with the Eigen and Boost headers, pinned, patched, built and offered as source. `licenses/sources.txt` pins the third party's copy of it today | None |
| Code moved to Rust and deleted later | The 2,045 lines that translate NuoCAD's constraints into PlaneGCS's terms | None |
| The memory limit | Lifted at KS2 | Lifted at KS3 |
| Positions in sketches that are not fully constrained | Stay until KS3 | Change to upstream's at KS3; recorded sessions that moved are recorded again |
| The sketch file NuoCAD builds | Holds LGPL code until KS3, so it needs its source archive | Holds no LGPL code |
| Depends on | The kernel's Emscripten toolchain (step KM0) | Step KS0's result |

The owner said the first. This plan recommends the second, if step KS0 (the solver gate) shows that upstream's
solver passes NuoCAD's sketch tests: everything step KS2 builds is deleted by step KS3.

## Steps

Sizes are relative agent effort, as in the remote-runtime findings: S, M, L, XL. KM0's last measurement (what it
took) turns them into hours.

| Step | Builds | Needs | Size |
|---|---|---|---|
| **KM0 The gate** | The toolchain, proved in CI by the kernel lane's first job. One slice through every layer, with its names and refusals in Rust, its generated TypeScript types and the first form of the harness that runs both adapters. A fresh instance taking over after a trap, inside one worker. The measurements below. A report for the owner's go or no-go. Its module is not published | decisions 4 and 7; decision 5 if the shim starts from upstream's | L |
| **KM1 The API** | `kernel/api` complete, as types, the debug record among them. How bodies are released, and how exact and mesh bodies sit side by side. The changes to today's interface, each decided, and those today's adapter can express landed on `main` over it. The generated TypeScript and schemas, and the type test against `src/kernel/types.ts`. `docs/kernel-api.md`. The harness for all methods, with paired bodies. The build and fetch scripts, which also write each module's symbols file, the checked builds and the source archive. The second build at OCCT's newest release, as a report | KM0 go; decisions 1 and 2 | L |
| **KM2 The operations,** in six families | Per family: the shim's functions with their part of the debug record, the operations in Rust with names, refusals and checks, the geometry in `kernel/geom` they use, their tests. Done when both adapters agree on every test and recorded session that uses the family | KM1; decision 5 before family c | XL |
| **KM3 The switch** | The new adapter is the default. The old one stays selectable (decision 3 says how long). The package exports the kernel API (`nuocad/kernel`). Golden files recorded again only where a difference is explained. Everything that names the packages: `src/runtime/worker.ts`, `vite.config.ts`, `scripts/package-check.sh`, the agent plugin's lock (`scripts/plugin-runtime-lock.sh`), `scripts/lgpl-sources.sh`, `NOTICE`, the licence files, `ATTRIBUTION.md`, the library's peer dependencies, `README.md`, `docs/library.md`, `docs/cad-api.md` §7, `docs/release.md`, `docs/desktop/explanation.md` | all of KM2; decision 3 | M |
| **KM4 Remove replicad** | The old adapter, `replicad` and `replicad-opencascadejs` go. `types.ts` holds no hand-written copy of a generated type. The nine test files that use replicad or OCCT directly as an oracle move onto a test-only entry of the module, which keeps their measures apart from the kernel's own. The TypeScript copies of geometry that nothing outside the kernel uses go | KM3, and the wait decision 3 chooses | S |
| **KM5 Following OCCT** | `scripts/occt-bump.sh` and its report; the first move of the pin | KM3 | S |
| **KM6 Crash recovery** | After a trap: recovery records outside the instance, a fresh instance inside the same worker or process, the same change retried once, a notice in the command's result for the UI and for MCP alike, and a reproduction file that holds the bodies' bytes ("Crashes and recovery"). Hangs are not part of it | all of KM2; decision 8; KM0's ninth measurement | L |
| **KM7 The app on the new API** | `src/ops` and `src/runtime` call sessions and requests. Failures as data, time limits, debug records and reproduction files reach commands, the UI and MCP tools; crash notices too where KM6 is built. The geometry kept twice ends for callers that run beside the kernel | KM4 | L |

The sketch solver's steps ("The sketch solver"). KS0 needs no C++ and no Emscripten, so it can run beside KM0:

| Step | Builds | Needs | Size |
|---|---|---|---|
| **KS0 The solver gate** | Upstream's solver at the pin as a test-only module, fetched by commit, with nothing of it copied into this repository; an adapter that hands it NuoCAD's sketches through `SketchSolver`. NuoCAD's sketch tests and recorded sessions run on it beside PlaneGCS. A report: which pass, where positions differ and whether they then match upstream's own values, speed on the large sketches, size, which spline cases need upstream's kernel, what of `SketchSolver` it lacks, and how the crate would be taken (a copy at the pin, or a dependency by commit). Its module is not published | decision 7 | M |
| **KS1 Sketches in the API** | The solve request, its report and the sketch's types in `kernel/api`, with the generated TypeScript. `SketchSolver` becomes an adapter over the request, as `src/kernel/module.ts` is for solids. The debug record and the reproduction file of a solve | KM1, as a part of it | S |
| **KS2 PlaneGCS built here** | FreeCAD's PlaneGCS pinned in `licenses/sources.txt` and built by the kernel's lane, with a C interface of NuoCAD's own, memory that grows and its source archive. The translation of NuoCAD's constraints moved from TypeScript to Rust. The package `@salusoft89/planegcs` goes. Built only under decision 10's first option | KS1; KM0's toolchain; decisions 1 and 2; decision 10 | M |
| **KS3 The Rust solver** | Upstream's solver behind the same request. Both solvers run side by side in tests until they agree or a difference is explained. Then the Rust one is the default, recorded sessions whose positions moved are recorded again with the reason, and PlaneGCS goes with its translation and with everything that names its package: the peer dependency an embedding app installs today, `NOTICE`, its line in `licenses/sources.txt`, `scripts/lgpl-sources.sh`, `scripts/package-check.sh` and the runtime's option for its file | KS0's go; KS1; decisions 1 and 2; decision 5 for the solver | L |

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
   families, beside today's 22.9, 7.19 and 4.85 MB; and what function names add to each.
5. **Time,** side by side with today's adapter on one machine: loading, the steps of the 2026-11-21 table (extrude,
   fillet every edge, tessellate at 0.01 mm, amend) and an empty call across the boundary. Each is run cold once
   and warm ten times, and the median is reported.
6. **The same answers.** The slice runs beside today's adapter on every existing test and recorded session that
   uses only its methods; how many those are is part of the report. Recorded: whether values are bit-identical,
   whether faces and edges come in the same order, and whether that holds when unrelated memory is allocated before
   each call.
7. **A deadline.** A boolean that runs longer than its deadline (two plates with some hundred holes each) is asked
   to stop. Reported: how long after the deadline it stopped, over ten runs, and whether the session builds again
   afterwards. If the session is not usable after a stop, the budget is offered only with a fresh session. The
   pairs of twisted bodies whose boolean hung for minutes (`TODOS.md`, "3D sketches") need the sweeps and are tried
   in KM2's family c.
8. **Today's patches.** What each of opencascade.js's nine patch scripts changes, and which the build carries.
9. **Recovery records, on a real design:** the largest recorded session the slice can replay, with every body the
   replay memo keeps. Reported: the time and the size per body; the peak memory inside and outside the instance;
   whether a body read back has its faces, edges and corners in the same order with the same roles; whether any
   answer of the slice changes when two bodies no longer share parts; whether an operation changes the bytes of its
   inputs. Then a deliberate trap in the middle of the session: a fresh instance in the same worker reads the bodies
   back, and the session ends at its golden file.
10. **What it took:** hours of agent work and of build time, as the basis for KM2's estimate.

**What a result changes.** Decision 4 holds the results that are needed for a go. The others change the plan as
follows:

| Result | What follows |
|---|---|
| No stable pair of toolchains, or the match cannot be shown | No go, unless the owner accepts a nightly compiler to build Rust's standard library |
| A body read back loses its order or its roles, answers change without shared parts, or the cost is too high | KM6 is not built as described, and decision 8 is asked again with the numbers. KM2's harness then carries bodies between the adapters another way |
| A stop comes far too late, or leaves the session unusable | Budgets leave the API. Guards before the call stay |
| The checked builds do not build or run | The crates and the shim are checked in a native build instead |
| The debug record is not readable from a dead instance | After a trap the record holds only what the caller knew, as after a hang |
| Function names cost much | They stay in the symbols file only |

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
  module, or both. With both, every `GeometryKernel` call of a family that has moved runs on each and is compared:
  the same success or failure, the same failure sentence, the same faces and edges with the same roles in the same
  order, measures within the golden files' own tolerances (one part in a million, 0.0001 mm).
- **Bodies are kept in pairs.** Most tests and sessions use several families. The harness keeps, for every body,
  today's adapter's object and the module's id. A call of a family that has not moved yet runs on today's adapter
  only, and its result is carried over to the module as bytes with its topology. Both adapters run the same OCCT,
  so its shape format is the same on both sides (today's build binds `BRepTools`; KM0's ninth measurement says
  whether order and roles survive the crossing). A session is therefore checked from the first family on, for the
  calls that have moved.
- **The report says what was covered.** For each family: the tests and sessions compared, those left out and why.
  At KM3 every test and every session runs on the module alone.
- **Today's adapter is the oracle.** A difference is a bug in the new code until it is shown to be a fault of the
  old one, and then it is recorded with its reason.
- **The app switches all at once,** at KM3. Until then the module runs only in tests.
- **Independent checks stay independent.** Some tests measure a result by another route than the kernel's own, on
  purpose (the volume check in `tests/support.ts`). At KM4 they move onto a test-only entry of the module that
  offers OCCT's measures apart from the kernel's operations, and their committed reference values stay.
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
| Ending an operation that hangs | The kernel in a worker of its own under the runtime, and kernel calls that can wait for it. The recovery records of KM6 let another instance carry on | KM6; decision 8's second addition |
| A Rust implementation of a family | The C++ replaced, one family at a time, by a port of OCCT's code (OCCT-Rust is one), by solidcore or by another Rust kernel. Departs from `design.md`, "Do not write a kernel" or "usd-brep: researched, not used for now", and its source decides its licence (the research, "What the LGPL 2.1 allows") | its own plan; decision 9 gives it numbers |

## Open decisions

Each is written to be read without the rest of this plan. The step that needs the answer is named.

1. **Which licence does NuoCAD's kernel code get, and how is the built file shipped?** The kernel code is the Rust
   crates and the C++ shim in `kernel/`. It will be compiled into the same WebAssembly file as OCCT, which is
   under the LGPL 2.1. Today NuoCAD's own code is JavaScript, bundled with the libraries' JavaScript bindings beside
   separate WebAssembly files (`NOTICE`); NuoCAD's own compiled code inside the library's file is new. Whatever the
   licence, the LGPL asks that a recipient can build the file again with a changed OCCT, so each published file
   comes with an archive of what that takes ("Build, the test lanes and licences"). Needed before the first built
   module is published, which is step KM1 (the API and the build scripts) under decision 2's first option. A lawyer
   should confirm the choice.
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
     two files, at a cost nobody has measured; KM0 measures it only if the owner wants this option kept open.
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
3. **How do apps that embed NuoCAD change over?** The `nuocad` package names `replicad` and
   `replicad-opencascadejs` as peer dependencies; an embedding app (Wingwright Studio) installs them, and host and
   NuoCAD share one OCCT load that way (the extensions plan, `docs/library.md`). With the module they are replaced
   by NuoCAD's kernel. A host that keeps replicad for its own geometry then loads two OCCT builds, about 5 MB
   compressed more, until it moves that geometry onto NuoCAD's kernel API, which step KM3 (the switch) exports from
   the package. A host picks the old adapter with a setting when it starts NuoCAD, and then only replicad's OCCT
   loads. Needed before KM3.
   - **(a) One release offers both,** the module by default and replicad behind the setting, and the next release
     drops replicad (step KM4). *Recommended:* one release of overlap, then one kernel to maintain.
   - **(b) Both stay selectable until the embedding apps have moved** onto NuoCAD's kernel API, and KM4 waits for
     that. No host ever loads two OCCT builds; every kernel change is made twice until then.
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

   Missing one of the last two is the owner's call, not an automatic no.
5. **May upstream solidcraft's Rust be taken where the kernel fills a gap?** NuoCAD's own geometry (coils, twisted
   sweeps, mitres, fairing, the height-field fill) was ported from solidcraft's Rust into TypeScript as "the rules,
   not the Rust", and adapted to OCCT on the way. It now goes back into Rust. The originals lie in two places with
   different licences: solidcraft's own crates (MIT or Apache-2.0) and the solidcore workspace inside it
   (Apache-2.0); the research lists each file ("Where the helpers came from"). Upstream also has a small C
   interface over OCCT of its own (`vendor/occt-capi`, MIT or Apache-2.0) that the shim could start from. Needed
   before step KM0 for the shim, and before the sweeps of step KM2 (family c) for the geometry. The sketch solver
   is a case of its own: step KS3 (the Rust solver) takes upstream's solver as it is, which is option (b) for that
   crate whatever is chosen for the rest; it is needed before KS3.
   - **(a) Translate NuoCAD's TypeScript as it is, and write the shim anew.** The results stay what they are today
     and the old adapter can check them. *Recommended for the first pass.*
   - **(b) Take upstream's Rust files where they fit,** each under its own licence with its notice. Syncing with
     upstream gets cheaper for those files, but they sit on solidcore's types, results change where NuoCAD's port
     departed from upstream, and the README's "porting behaviour and data, not Rust" no longer holds for the
     kernel.
6. **Should OCCT's vendor be asked about CascadeGeometryLight?** In December 2026 the vendor published the
   interface, without the implementation, of its own C interface over a new kernel, with Rust and WebAssembly
   bindings, for non-commercial preview. Not needed by any step. Three answers would change this plan: whether the
   implementation will be open source, whether fixes keep reaching the open-source OCCT, and what a commercial
   licence costs.
   - **(a) Ask now,** beside the work. *Recommended.*
   - **(b) Do not ask,** and only watch the repository.
7. **When does this start?** Step KM0 (the gate) is large and decides everything after it. Step KS0 (the solver
   gate, which runs upstream's Rust sketch solver on NuoCAD's sketch tests) is smaller, needs no C++ toolchain and
   can run beside it or before it. Step KM2 (moving the
   operations) is very large and touches `src/kernel/`, which the solidcraft port changes every week. Starting also
   leaves premise 1 of `design.md` in one respect: it counts a thin wrapper over replicad as success, and this plan
   replaces replicad with NuoCAD's own Rust and C++.
   - **(a) KM0 now, the rest decided with its numbers.** *Recommended.*
   - **(b) KM0 now, and KM2 only when the owner says the port has slowed enough** for `GeometryKernel` to hold
     still while it moves.
   - **(c) Not now:** the research and this plan stay as a record.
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
9. **Should a Rust kernel be measured on NuoCAD's own parts?** Three exist beside OCCT: solidcore (upstream
   solidcraft's kernel, a Rust port of NVIDIA's SMLib, Apache-2.0), springrep (written from scratch, MIT or
   Apache-2.0) and OCCT-Rust (a direct port of OCCT 8.0.2, LGPL). Others have measured them: of upstream's
   corpus of 185 designs, 182 pass on solidcore and 179 with OCCT taking the operations upstream's experiment
   covers. A public benchmark, brep-bench, has figures for all of them: as read on 2026-12-23, solidcore and
   springrep pass more of its cases than OCCT and the direct port about as many, with the caution that the
   benchmark's author writes a kernel of his own. Nobody has run them on NuoCAD's tests, recorded sessions and STEP
   files, or measured their size and speed as WebAssembly. Not needed by any step: the API and NuoCAD's
   own Rust code do not depend on the kernel below.
   - **(a) Yes, after the gate's go, beside step KM1.** A piece of work of about the gate's size. It tells how far
     away a Rust kernel is, and so how much to invest in the C++ side: in carrying patches, in crash recovery, in
     filling gaps in Rust. *Recommended.*
   - **(b) Later, when the work on OCCT shows a reason:** a family OCCT cannot be made to do, or fixes that stop
     arriving.
   - **(c) No.** OCCT only, as the request says.
10. **Is PlaneGCS's C++ still built in this repository, or does the Rust solver take its place directly?** Decided
    on 2026-12-27: the sketch solver comes under the same API as the kernel, NuoCAD builds what it wraps, Rust
    fills what the solver lacks, and in the end the solver is Rust. The owner said to wrap PlaneGCS's C++ first.
    A measurement made afterwards, at the owner's question, showed that upstream solidcraft's Rust solver compiles
    to WebAssembly unchanged and solves a sketch there ("The sketch solver"). That makes the C++ step one whose
    whole result is deleted when the Rust solver arrives. Needed before step KS2 (PlaneGCS built here).
    - **(a) PlaneGCS's C++ first** (step KS2), **then the Rust solver** (step KS3). What the owner said. The fixed
      memory size is lifted sooner, and positions in sketches stay what the recorded sessions hold until KS3. It
      costs a second C++ library to pin, patch, build and offer as source, and about 2,000 lines of TypeScript
      moved to Rust that KS3 deletes.
    - **(b) The Rust solver directly** (step KS3); step KS2 is not built. Today's PlaneGCS package stays as it is
      until KS3 switches, as the fallback and the comparison. No second C++ library, and the sketch file holds no
      LGPL code. Positions in sketches that are not fully constrained change to upstream's, so recorded sessions
      that moved are recorded again. It rests on step KS0 (the solver gate) showing that upstream's solver passes
      NuoCAD's sketch tests, and it takes upstream's Rust as it is (decision 5). *Recommended, if KS0 passes.*
    - **(c) Decide after step KS0,** with its numbers. KS0 runs first under either answer.

## Risks

- **The toolchain pair.** Rust's standard library for this target is built against one Emscripten version, and
  which one is not documented per release; flags can change the binary interface inside one version. A mismatch is
  undefined behaviour. KM0 pins a pair and shows the match; the fallback is building the standard library, which
  needs a nightly compiler.
- **Size of the work.** About 17,500 lines of TypeScript become Rust: the adapter's 14,171 and 3,337 of geometry
  (the eleven gap-filling files and the two small helpers). About 90 OCCT classes get shim functions. The old
  adapter as an oracle, call by call, is what keeps this from being a rewrite on faith.
- **An interface that changes while it is ported.** Each change to `GeometryKernel` lands on `main` first, with
  its tests, before the family that uses it moves.
- **Different names, same geometry,** in two ways. OCCT orders some results by memory address, and the module
  allocates differently from today's bindings. And NuoCAD numbers a step's faces and edges in position order, so a
  difference in the last bits of a coordinate can rename them (the remote-runtime findings). The recorded sessions
  are the check for both, and KM0 measures how often either happens. The golden files record counts of faces and
  edges, not every role, so the harness compares roles itself.
- **What the layer adds can change results.** History filled by matching, one tolerance ladder and exact surfaces
  recognised all move geometry or names. They are held back until after KM3 and switched on one at a time ("What
  the Rust layer adds over OCCT").
- **Today's build is patched.** A build without the patches may not give today's answers; KM0 settles which to
  carry.
- **Two copies of shared geometry** until KM7.
- **NuoCAD owns the C++ build.** Today replicad's maintainer builds OCCT. After KM3 an Emscripten or OCCT change
  that breaks the build is NuoCAD's to fix.
- **Upstream's direction.** One person wrote about four fifths of OCCT's commits of the last year, and the vendor
  is building a new kernel and a product over it (decision 6; the research, "Earlier research on OCCT itself"). If
  fixes stop reaching the open-source OCCT, the reason for keeping the C++ weakens and a Rust kernel's turn comes
  sooner.
- **A crash still ends its instance.** KM6 makes the restart cheap; it does not prevent the crash, and none of it
  is verified before KM0's measurement. Reading a body back may change the order of its faces, and bodies no longer
  share parts. Every body is held twice.
- **A hang stays a hang.** Nothing in this plan ends an operation OCCT will not stop.
- **Bodies that change after all.** If an operation alters its inputs, a body's record no longer matches the body,
  and a restore gives other results. The checked build looks for it; the shipped module does not.
- **Symbols must be kept** for as long as a module is in use, or its stacks cannot be read. They are stored beside
  the module (decision 2).
- **The sketch solver follows upstream daily.** Upstream changes its solver almost three times a day. Taking it as
  it is ties NuoCAD's sketches to the pin's behaviour: a pin move can move positions, and the recorded sessions are
  the check. Its spline constraints need upstream's kernel or a small change to the copy, which every pin move
  must carry.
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
- **Recovery** (KM6): a test-only operation traps on request. The session's bodies are read back in a fresh
  instance and used by a boolean, by a fillet that names an edge of an earlier body, by a linked STEP import and by
  a tessellation; the recorded session it interrupted ends at the same golden file. After a recovery the design is
  saved, opened again, undone, redone and replayed from nothing, to the same golden file. An id from the dead
  instance is refused.
- **Long sessions:** a long editing session ends with the memory it began with, with finalizers switched off.
- **Debug records:** a failed fillet's record names the shim function and OCCT's exception; the test-only trap
  gives a record read from the dead instance and a stack that the symbols file reads back to source lines; a saved
  reproduction file of a failure that depends only on its inputs fails the same way in a fresh instance, and one
  made to depend on an earlier call fails only with its trace.
- **The source archive:** the module is built again from its archive with one line of OCCT changed.
- **Random inputs:** at most two such runs at a time, each with a time limit.
- **Types:** the generated TypeScript types and the hand-written ones accept each other until KM4.
- **Sketches:** every test and recorded session that solves a sketch runs on both solvers side by side from KS0
  on. NuoCAD's tests tag the values that depend on the solver with its name; KS0 reports whether upstream's solver
  meets upstream's own values there. Today's crash test (`tests/planegcs-restart.test.ts`) passes through the
  API's `Crashed` failure from KS1 on.

## Agents

No step before KM6 adds or changes a command or a view tool, and the sketch solver's steps change no command
either, so nothing there is missing for agents (`AGENTS.md`, "Agent parity"). KM6 adds a notice to the result of a
command that was built after a kernel restart; the UI and the MCP tools get it in the same change, because both
read the command's result. KM7 changes what a failed command
reports (the faces at fault, a time limit that ran out, the debug record), again for both in one change, through
the command registry. Saving a failure's reproduction file is offered to agents in that change too.

## Not in this plan

- A Rust port of OCCT, or of any family of it, and another Rust kernel in OCCT's place.
- New modelling features. Every step moves what exists.
- The sketch model, the editing commands and the profile search in `src/sketch`: they stay TypeScript. Only
  solving moves.
- A kernel for meshes.
- A runtime on a server, a move of the process boundary, and with it ending an operation that hangs.
- A third-party wrapper, and CascadeGeometryLight.
- Reports and fixes sent to OCCT's maintainers.
- Sending failure reports to anyone automatically.

# Plan: NuoCAD's own kernel module, OpenCascade behind a Rust and TypeScript API

Written 2026-12-27 from `main` at `931f6cd2`, at the owner's request ("plan the tightly wrapped C++ OCCT variant to
be implemented in this repo with the option to later replace the C++ version with a Rust port. But for now we want
the best possible Rust and TypeScript API with the original C++ to benefit from bugfixes there"; and, the same
day, "I meant no third part wrapper. the api should actually not tightly represent OCCT, but be more high level and
represent what NuoCAD needs and fill in the gaps to the C++ with Rust code"). Status: **proposed**. Nothing is
built. Seven decisions are open for the owner ("Open decisions").

The research behind it is [`../rust-kernel-research.md`](../rust-kernel-research.md).

## What the owner decided with the request (2026-12-27)

1. **The original C++ OpenCascade (OCCT) stays,** unmodified, so that upstream's bug fixes arrive with a version
   bump.
2. **NuoCAD wraps it itself, in this repository.** No third-party wrapper sits in between: not replicad, not
   opencascade.js, not one of the Rust wrappers the research found.
3. **The API does not mirror OCCT.** It is high level and says what NuoCAD needs. Where the C++ has a gap, Rust code
   fills it.
4. **Rust and TypeScript are both first-class.** The Rust API is the source; the TypeScript API is generated from
   it.
5. **The C++ can be replaced later** by a Rust port, without changing the API.

## Summary

- **What gets built.** One WebAssembly module, built in this repository from four things: unmodified OCCT, a thin
  C++ shim, NuoCAD's kernel in Rust, and generated TypeScript types. It replaces replicad and its OCCT build.
- **What the Rust kernel is.** Today's `GeometryKernel` (67 methods in `src/kernel/types.ts`) already says what
  NuoCAD needs: profiles on frames, roles for faces and edges, refusals by name. The Rust API starts from it. The
  logic behind it moves from TypeScript to Rust: the adapter (`src/kernel/replicad.ts`, 14,171 lines) and the
  geometry NuoCAD wrote because OCCT has a gap (11 files in `src/kernel/`, about 3,200 lines).
- **What it fixes.** Three hand-written layers become one. TypeScript frees nothing by hand. Any OCCT class is
  reachable, not only the 248 symbols of today's build. Failures carry data. Operations that OCCT lets a caller stop
  can be given a time limit. The same crates also build natively.
- **What it does not fix.** The download does not shrink much, a trap inside the C++ still ends the instance, and
  results are not guaranteed to be the same bits on every platform. Those need the port.
- **How the port stays possible.** Every use of OCCT sits in one crate, behind Rust functions that carry no OCCT
  type. A Rust implementation can later replace one family of those functions at a time and be checked against the
  C++ one.
- **How upstream's fixes arrive.** OCCT is pinned by commit and hash, in the file that already pins it for the
  licence (`licenses/sources.txt`). No patches. A bump is a script, a rebuild and the test suites.
- **Steps.** KM0 is a gate: one slice end to end, measured, with a go or no-go by the owner. KM1 writes the API.
  KM2 moves the operations in six families, each checked against today's adapter call by call. KM3 switches. KM4
  removes replicad. KM5 is the bump procedure. What the module makes possible afterwards is listed and not planned.
- **The regular test lane stays as it is:** `scripts/test.sh --all` needs no cargo and no network.

## What earlier research decided

| Source | What it settled | Here |
|---|---|---|
| `design.md`, "Constraints" | No AGPL dependencies. LGPL peers are fine as a separately loaded WebAssembly module; the browser distribution includes notices and sources | followed: the module stays a separately loaded, replaceable file. Decision 1 asks about NuoCAD's own code inside that file |
| `design.md`, "The 2026-10-14 landscape": "Do not write a kernel" (after Fornjot's shutdown) | NuoCAD does not write a kernel | followed: the C++ stays. A Rust implementation of an OCCT family (listed under "Later") would depart and needs its own decision |
| `README.md`, "Tracking SolidCraft's CAD Vocabulary" | "porting behaviour and data, not Rust" | followed by default; decision 5 asks whether upstream's Rust may be taken where a gap is filled |
| `design.md`, "Where the memo lives" | The replay memo lives with the kernel, volatile, and dies with it | unchanged in this plan |
| `design.md`, "Whether the kernel needs its own process at all" (open; measured 2026-10-14) | An OCCT exception is catchable and the next build works; a trap ends the instance | KM0 repeats the measurement on the new module |
| `design.md`, "Assertion failure, and kernel failure, during replay" (proposed) | A step that throws is marked unbuildable; the entry lands | unchanged: a typed failure still marks the step unbuildable |
| `2026-11-21-remote-runtime-findings.md`, "A native kernel" | Two adapters "must then replay every log identically"; "the recorded sessions are the gate"; a native adapter is "written again in C++ against OCCT" | the same gate for KM2 and KM3. The adapter is written once more, in Rust, in a form that serves WebAssembly now and a native build later |
| `2026-11-21-remote-runtime-findings.md`, "Why the kernel seam is not the boundary" | `GeometryKernel` is synchronous and a body is a pointer | the seam stays synchronous inside the worker. Bodies become ids and requests become data, which removes the two obstacles named there; moving the boundary is not part of this plan |
| `AGENTS.md`, "Testing" | `scripts/test.sh --all`: "no cargo, no network". "A faster way must give the same answers (the golden sessions, and the old code beside the new one on recorded sketches)" | followed: the built module is fetched once like the packages; the old adapter runs beside the new one until KM4 |
| `deploy.md`, `NOTICE`, `licenses/sources.txt` | The LGPL libraries' source is offered per release (LGPL 2.1 sections 6(c) and 6(d)) | followed; the sources named change at KM3 and KM4 |
| `cad-landscape.md`, "Ideas worth taking, by step" | Mint entity ids from OCCT's own history; typed results when a reference is resolved | the API returns history and says how much of it is known. Using it for names is listed under "Later" |
| `rust-kernel-research.md` | What a wrapper gives and what needs a port; the toolchain; existing wrappers; OCCT upstream | the basis of this plan |

No step up to KM5 departs from a decided section.

## Architecture

```
 src/ops, src/runtime, tests            call GeometryKernel, as today
 ─────────────────────────────────────────────────────────────────────────────────────────────
 src/kernel/module.ts                   a thin adapter: one method, one request (TypeScript)
 src/kernel/generated/                  the types and schemas, generated from the Rust API
 ═══════════ one call: a request as data in, a result as data out, bulk data as buffers ═══════
 kernel/wasm    nuocad-kernel-wasm      the module's exported functions; sessions; catches panics
 kernel/ops     nuocad-kernel           the operations: what NuoCAD needs, with names, refusals, checks
 kernel/geom    nuocad-kernel-geom      NuoCAD's own geometry where OCCT has a gap; plain arithmetic
 kernel/occt    nuocad-kernel-occt      every use of OCCT: safe Rust functions over the shim
                  shim/nk.h, *.cpp      the C++ shim: extern "C", catches every exception
                  OCCT                  unmodified, pinned, static libraries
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

### Where a Rust port would take over

- `kernel/occt` is the only crate that knows OCCT. Its Rust functions are the list of what NuoCAD needs from a
  B-rep kernel, grouped by family: booleans, rounds, offsets, sweeps, filling, exchange, tessellation, measuring,
  topology.
- A Rust implementation replaces one family's functions. Shapes pass between the two implementations in OCCT's
  binary shape format, which both can read and write.
- No trait over the two implementations is written now. A trait with one implementation is dead weight; the
  family that gets a second implementation gets its trait then.
- `kernel/geom` is already the port's first part: the geometry there is Rust and has no OCCT in it.

## The Rust API

A sketch. KM1 settles names and details.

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
    pub notices: Vec<Notice>,    // what was built with a reservation
    pub spent: Spent,            // time, and the accuracy reached
}

pub enum Failure {
    Refused  { operation: String, reason: Refusal, detail: String, input: String },   // NuoCAD's refusals, by name
    NotBuilt { operation: String, alerts: Vec<Alert>, detail: String, input: String }, // the kernel gave up
    Stopped  { operation: String, stage: String, after_ms: u32 },                      // the budget ran out
    OutOfMemory { operation: String },
    Internal { operation: String, detail: String },                                    // a panic, caught
}

pub struct Budget { pub deadline_ms: Option<u32> }

// kernel/ops
impl Session {
    pub fn run<O: Operation>(&mut self, op: &O, budget: &Budget) -> Result<Done<O::Output>, Failure>;
    pub fn release(&mut self, bodies: &[BodyId]);
}
```

The rules behind it:

- **It says what NuoCAD needs.** The requests are today's `GeometryKernel` methods: `Profile`, `Frame`, `Extent`,
  roles such as `side:<curve id>`. No OCCT name appears in the API, in Rust or in TypeScript.
- **Bodies are ids in a session.** A session holds one design's bodies. A body never changes once made. Bodies are
  freed together when the session closes, or in groups with `release`. TypeScript holds numbers, not objects.
- **Every operation is a value.** A request is plain data, so the same value is a Rust call, an item of a batch, a
  message to a worker and a line in a test file.
- **Results say how much is known.** History carries a flag for each of generated, modified and deleted, because
  OCCT's history is complete for booleans and partial for fillets, shells, sweeps and lofts (the research, "OCCT
  upstream").
- **Failures are data, and keep today's sentences.** `KernelFailure` has an operation, a detail and an input
  summary; tests assert its sentences. `Failure` keeps the three and adds the kind and, where OCCT reports them,
  typed alerts with the faces and edges at fault.
- **A budget, where OCCT listens.** A deadline is checked inside OCCT's progress callback, in the shim. OCCT honours
  it in booleans, meshing, offsets by the join algorithm and STEP transfer; fillets, chamfers, sweeps, lofts and
  revolves ignore it. The
  result says whether a deadline could be enforced, so the worker's own time limit stays for the rest.
- **Order is defined by the API.** Faces and edges are returned in an order the API defines, never in the order of
  a map keyed by memory addresses, and no id is derived from an address.
- **Units as today:** millimetres and degrees at the boundary.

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
} else if (r.failure.kind === "refused") {
  r.failure.detail;                                  // the sentence NuoCAD shows today
}
session.close();                                     // frees every body of the design
```

- **Types:** `ts-rs` writes one TypeScript type per Rust type; enums with data become discriminated unions.
  `schemars` writes a JSON Schema per request, used to check requests in tests and development builds.
- **`src/kernel/types.ts` keeps its names.** 155 files import it. The generated types go to `src/kernel/generated/`
  and `types.ts` re-exports them. Until KM4 a type-level test proves the generated types and the hand-written ones
  accept each other.
- **`GeometryKernel` stays the seam** that `src/ops` and `src/runtime` call. Its new implementation,
  `src/kernel/module.ts`, is thin: each method builds one request and reads one result.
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
- **Translated from where the logic is today.** The recipes come from NuoCAD's adapter and from the replicad
  functions it imports (21 of them; replicad is MIT, so its code may be translated with attribution).

## Following OCCT

- **One pin.** The `occt` line of `licenses/sources.txt` already names OCCT's archive by commit and SHA-256 for the
  licence. The kernel build reads the same line, so what is built is what is offered as source.
- **The first build uses today's commit** (`b8f597c6`, OCCT 8.0.1, the one replicad's build uses) and today's
  flags (`-O3 -msimd128 -fwasm-exceptions`), so that the old and the new adapter are compared on the same OCCT.
  Other flags (`-Oz`, link-time optimisation) are tried after KM3, as changes of their own.
- **No patches.** If one is unavoidable it is a numbered file with the upstream issue it answers, and it goes when
  upstream fixes the issue.
- **A bump is a procedure** (KM5): `scripts/occt-bump.sh` moves the pin, rebuilds, and runs the kernel's tests, the
  recorded sessions and the BenchCAD lane. Its report sorts what moved: nothing, names, geometry within tolerance,
  geometry beyond it. Golden files are recorded again only with the reason in the commit, as `AGENTS.md` asks.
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
- **The licence side at KM3:** `NOTICE`, the app's `licences.txt` and `licenses/sources.txt` name NuoCAD's own
  build of OCCT; replicad's and opencascade.js's source archives go at KM4. `scripts/lgpl-sources.sh` already
  handles a changed list.

## Steps

Sizes are relative agent effort, as in the remote-runtime findings.

| Step | Builds | Needs | Size |
|---|---|---|---|
| **KM0 The gate** | The toolchain, proved in CI. One slice through every layer: `primitive`, `extrude`, `boolean`, `fillet`, `tessellate`, `measure`, `topology`, with their names and refusals in Rust. The measurements below. A report for the owner's go or no-go | decisions 4 and 7 | M |
| **KM1 The API** | `kernel/api` complete for all 67 methods, as types. Generated TypeScript and schemas, and the type test against `src/kernel/types.ts`. `docs/kernel-api.md`. The harness that runs both adapters. The build and fetch scripts and the CI lane | KM0 go; decision 2 | M |
| **KM2 The operations,** in six families | Per family: the shim's functions, the operations in Rust with names, refusals and checks, the geometry in `kernel/geom` they use, their tests. Done when both adapters agree on every test and recorded session that uses the family | KM1; decision 5 before family c | XL |
| **KM3 The switch** | The new adapter is the default. The old one stays selectable for one release. Golden files recorded again only where a difference is explained. `NOTICE`, the licence files, the library's peer dependencies, `README.md`, `docs/library.md` | all of KM2; decisions 1 and 3 | M |
| **KM4 Remove replicad** | The old adapter, `replicad` and `replicad-opencascadejs` go. `types.ts` is only the generated types. The TypeScript copies of geometry that nothing outside the kernel uses go | one release after KM3 | S |
| **KM5 Following OCCT** | `scripts/occt-bump.sh` and its report; the first bump, from 8.0.1 to the newest release | KM3 | S |

### KM0 in more detail: what the gate measures

1. **It builds.** OCCT, the shim and the Rust crates link into one module with pinned stable toolchains, in CI, from
   a clean checkout. The versions are written down.
2. **It runs** under Node, under Bun and in a browser worker, through the generated TypeScript types.
3. **Failures.** A 50 mm fillet on a 10 mm box (the input `design.md` measured) returns a typed failure and the next
   call works. A deliberate panic in Rust returns `Internal` and the next call works. What a trap in the C++ does is
   written down.
4. **Size:** raw, gzip and brotli, of the slice and as a projection for all families, beside today's 22.9, 7.19 and
   4.85 MB.
5. **Time,** side by side with today's adapter on one machine: loading, the steps of the 2026-11-21 table (extrude,
   fillet every edge, tessellate at 0.01 mm, amend) and an empty call across the boundary.
6. **The same answers.** The slice's seven methods run beside today's adapter on every existing test and recorded
   session that uses only them. Recorded: whether values are bit-identical, whether faces and edges come in the same
   order, and whether that holds when unrelated memory is allocated before each call.
7. **A deadline.** A boolean that runs longer than its deadline (two plates with some hundred holes each) stops
   at the deadline, and the session builds again afterwards. If the session is not usable after a stop, that is
   written down and the budget is offered only with a fresh session. The pairs of twisted bodies whose boolean hung
   for minutes (`TODOS.md`, "3D sketches") need the sweeps and are tried in KM2's family c.
8. **What it took:** hours of agent work and of build time, as the basis for KM2's estimate.

### KM2 in more detail: the six families

| Family | Methods of `GeometryKernel` | Count |
|---|---|---|
| a. Solids and reads | `primitive`, `extrude`, `boolean`, `lumps`, `transform`, `faceSetTool`, `faceSlab`, `measure`, `topology`, `tessellate`, `triangles`, `edgeCurve`, `faceGeometry`, `faceSurfaces`, `faceDescriptors`, `facesAt`, `facesAmong`, `faceInside`, `faceNormal`, `holds`, `where`, `meets`, `distance`, `signedDistances`, `facesShare`, `faceStays`, `openEdges` | 27 |
| b. Rounds and walls | `fillet`, `fullRound`, `chamfer`, `shell`, `draftFaces`, `offsetFaces`, `thicken` | 7 |
| c. Sweeps | `sweep`, `sweepPath`, `screwSweep`, `revolve`, `revolveProfiles`, `loftProfiles`, `wrap` | 7 |
| d. Surfaces | `extrudeSheet`, `revolveSheet`, `sweepSheet`, `loftSheet`, `stitch`, `unstitch`, `reverseFaces`, `patchRegions`, `patchEdges`, `trim`, `split`, `untrim`, `extend`, `ruled`, `blend`, `boundaryLoop`, `boundaryNetwork`, `surfaceCorner`, `matchSurface`, `fairFaces` | 20 |
| e. Exchange | `readStep`, `writeStep`, `writeStepAssembly`, `meshToSolid` | 4 |
| f. Sections and outlines | `section`, `silhouette` | 2 |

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
  those callers. The Rust copy is held to it by shared test vectors: the same inputs, the same outputs. The five
  files only the adapter uses (`booleanCheck.ts`, `shellSamples.ts`, `heightFill.ts`, `matchSide.ts`,
  `chamferSides.ts`) go at KM4.
- **`main` keeps moving.** A method added to `GeometryKernel` while KM2 runs is added in Rust in the same pull
  request once its family has moved, and joins the family's list otherwise.

## Later, made possible and not planned here

Each needs its own decision, and most need a plan of their own.

| What | What it gives | Depends on |
|---|---|---|
| Typed failures and deadlines in the commands | A command's error names the faces at fault; a long boolean stops at a limit; both reach agents through the existing tools | KM3 |
| What today's build could not bind | Reading a STEP assembly's structure and writing product data through OCCT, not through its text; IGES; normal projection; the modifier `surface.morph` needs | KM3 |
| Bodies as bytes | The replay memo kept across reloads; a trapped instance replaced without a full replay; one instance per design (`TODOS.md`, "One document's WebAssembly trap stops every document"). Changes `design.md`, "Where the memo lives" | KM3 |
| Names from history | Roles that follow lineage where OCCT's history is complete | KM3 |
| Records for a port | Every call into `kernel/occt` during the recorded sessions, saved with its inputs and outputs: the test set a Rust implementation of a family is held to | KM3 |
| Threads | OCCT's parallel booleans and meshing. Needs cross-origin isolation; unconfirmed with Rust on this target | KM3 |
| A native build | The same crates for `nuocad-mcp` and a server, with threads. Results may differ from WebAssembly in the last bits | KM3 |
| Further gaps filled in Rust | The research's list: rounds and shells that change a shape's structure, draft, local face edits, repair that reports what it changed | KM4 |
| A Rust implementation of an OCCT family | The port itself, one family at a time. Departs from `design.md`, "Do not write a kernel", and its method decides its licence (the research, "What the LGPL 2.1 allows") | its own plan |

## Open decisions

Each is written to be read without the rest of this plan. The step that needs the answer is named.

1. **Which licence does NuoCAD's kernel code get?** It is the Rust crates and the C++ shim in `kernel/`. They will
   be compiled into the same WebAssembly file as OCCT, which is under the LGPL 2.1. Today NuoCAD's own code is
   JavaScript beside a separate OCCT file, so this is new. Needed before KM3 (the first time such a file ships).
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
     way the LGPL source archives are (`lgpl-sources-<hash>`). CI builds a module when `kernel/` changes and
     publishes it when the change reaches `main`; a script fetches the one matching the checkout. *Recommended.*
   - **(b) In git** (with large file storage). No fetch step, but every kernel change adds megabytes to the
     repository for good.
   - **(c) Built wherever tests run.** No stored binaries, but every machine and CI job needs cargo and
     Emscripten, a first build takes many minutes, and `AGENTS.md`'s "no cargo, no network" rule goes.
3. **How do apps that embed NuoCAD change over?** The `nuocad` package names `replicad` and
   `replicad-opencascadejs` as peer dependencies; an embedding app (Wingwright Studio) installs them. With the
   module they are replaced by NuoCAD's kernel package. Needed before KM3.
   - **(a) One release offers both,** the module by default and replicad behind a switch, and the next release
     drops replicad. *Recommended:* one release of overlap, then one kernel to maintain.
   - **(b) Both stay selectable for longer.** Embedders move when they like; every kernel change is made twice.
4. **What must the gate (KM0) show for a go?** KM0 builds one slice of seven methods and measures it against
   today's adapter. Needed before KM0 ends. Proposed thresholds, each to confirm or change:
   - The module builds in CI with stable toolchains (no nightly compiler).
   - The seven methods agree with today's adapter on every existing test and recorded session that uses only them.
   - No step of the 2026-11-21 timing table is more than 10% slower.
   - The compressed size projected for all families is at most 10% above today's 4.85 MB.
   - A failed fillet and a caught panic leave the session usable.
5. **May upstream solidcraft's Rust be taken where the kernel fills a gap?** NuoCAD's own geometry (coils, twisted
   sweeps, mitres, fairing, the height-field fill) was ported from solidcraft's Rust into TypeScript as "the rules,
   not the Rust", and adapted to OCCT on the way. It now goes back into Rust. Needed before KM2's family c (sweeps).
   - **(a) Translate NuoCAD's TypeScript as it is.** The results stay what they are today and the old adapter can
     check them. *Recommended for the first pass.*
   - **(b) Take upstream's Rust files (MIT) where they fit.** Syncing with upstream gets cheaper for those files,
     but results change where NuoCAD's port departed from upstream, and the README's "porting behaviour and data,
     not Rust" no longer holds for the kernel.
6. **Should OCCT's vendor be asked about CascadeGeometryLight?** On 2026-12-12 the vendor published the interface,
   without the implementation, of its own C interface over a new kernel, with Rust and WebAssembly bindings, for
   non-commercial preview. Its terms, its price and what it means for the open-source OCCT are unknown. Not needed
   by any step.
   - **(a) Ask now,** beside the work. The answers bear on how far to rely on upstream's fixes. *Recommended.*
   - **(b) Do not ask,** and only watch the repository.
7. **When does this start?** KM0 is of medium size and decides everything after it. KM2 is very large and touches
   `src/kernel/`, which the solidcraft port changes weekly.
   - **(a) KM0 now, the rest decided with its numbers.** *Recommended.*
   - **(b) Everything after the port's current milestone,** so that `GeometryKernel` holds still while it moves.
   - **(c) Not now:** the research and this plan stay as a record.

## Risks

- **The toolchain pair.** Rust's standard library for this target is built against one Emscripten version, and
  which one is not documented per release. A mismatch is undefined behaviour. KM0 pins a pair that passes; the
  fallback is building the standard library, which needs a nightly compiler.
- **Size of the work.** About 17,500 lines of TypeScript become Rust (the adapter's 14,171 and the geometry's
  3,337), and about 90 OCCT classes get shim functions. The old adapter as an oracle, call by call, is what keeps
  this from being a rewrite on faith.
- **Different names, same geometry,** in two ways. OCCT orders some results by memory address, and the module
  allocates differently from today's bindings. And NuoCAD numbers a step's faces and edges in position order, so a
  difference in the last bits of a coordinate can rename them (the remote-runtime findings). The recorded sessions
  are the check for both, and KM0 measures how often either happens.
- **Two copies of shared geometry** until their outside callers are served otherwise.
- **NuoCAD owns the C++ build.** Today replicad's maintainer builds OCCT. After KM3 an Emscripten or OCCT change
  that breaks the build is NuoCAD's to fix.
- **Upstream's direction.** The vendor is building a new kernel and a product over it (decision 6). If fixes stop
  reaching the open-source OCCT, the reason for keeping the C++ weakens and the port's turn comes sooner.
- **Traps stay fatal.** A trap inside OCCT still ends the instance. "Bodies as bytes" makes the recovery cheap; it
  does not prevent the trap.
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
- **Random inputs:** at most two such runs at a time, each with a time limit.
- **Types:** the generated TypeScript types and the hand-written ones accept each other until KM4.

## Agents

No step adds or changes a command, a view tool or anything a user can reach, so nothing here is missing for agents
(`AGENTS.md`, "Agent parity"). Typed failures and deadlines reach commands and MCP tools only with the first item
under "Later", which plans that side then.

## Not in this plan

- A Rust port of OCCT, or of any family of it.
- New modelling features. Every step moves what exists.
- The sketch solver: planegcs stays a module of its own.
- A kernel for meshes.
- A runtime on a server, or a move of the process boundary.
- A third-party wrapper, and CascadeGeometryLight.

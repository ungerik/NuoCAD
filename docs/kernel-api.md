# The kernel module's API

What NuoCAD's own geometry kernel (`kernel/`: OpenCascade behind a C++ shim and a Rust kernel, as one WebAssembly module)
is asked and what it answers. The types say most of it: they are written in Rust, in [`kernel/api`](../kernel/api/src/lib.rs),
and `cargo run -p xtask -- types` (run in `kernel/`) writes the TypeScript types and the JSON Schemas in
[`src/kernel/generated/`](../src/kernel/generated/api.ts) from them. This document says what types cannot.

[kernel-overview.md](kernel-overview.md) shows the layers and the API in two pictures.

It is step KM1 (the API) of [the kernel plan](plans/2026-12-27-occt-kernel-module.md). Since step KM3 (the switch,
[kernel-km3-switch.md](kernel-km3-switch.md)), the app, the desktop app, the MCP server, the package and the tests run on the
module, and step KM4 (removing replicad) took out the kernel before it. The types cover every operation, and since step KM2
(moving the operations) the module has all of the app's operations ([`src/kernel/operations.ts`](../src/kernel/operations.ts))
and the session's three. They were moved family by family, each with a report: [solids and reads](kernel-km2-solids.md),
[rounds and walls](kernel-km2-rounds.md), [exchange and sections](kernel-km2-exchange-sections.md),
[sweeps](kernel-km2-sweeps.md), [surfaces](kernel-km2-surfaces.md). Where "built" and "planned" differ below, "planned" is
not in the module yet. Sessions, deadlines, reproduction files and the debug area described here are the solids module's; the
sketch solver's are in [kernel/README.md](../kernel/README.md).

Contents: [Requests](#requests) · [Bodies](#bodies-who-holds-one-and-when-it-goes) ·
[Mesh bodies](#exact-bodies-and-mesh-bodies) · [JSON](#what-json-cannot-carry) · [Failures](#failures) ·
[Reproduction files](#reproduction-files) · [Changes to `GeometryKernel`](#what-changed-in-geometrykernel-and-what-did-not) ·
[The generated files](#the-generated-files) · [Where KM1 differs from the plan](#where-km1-differs-from-the-plan) ·
[One name for a module](#one-name-for-a-module) · [Publishing](#publishing-a-module) ·
[The build for tests](#the-build-for-tests) · [OCCT's newest release](#occts-newest-release) ·
[Moving to another release of OCCT](#moving-to-another-release-of-occt)

## Requests

A request is an object with the name of its operation in `op` and that operation's own fields. Every operation answers in one
envelope:

```ts
{ ok: true,  value, history, notices, spent }
{ ok: false, failure }
```

- `value` is what was asked for. `Answers[op]` is its type.
- `history` says which faces of the result came from which face of which input, and for what was generated, changed and
  deleted whether that is the kernel's own record (`exact`), read off the geometry (`inferred`) or not known (`unknown`).
- `notices` are what a user should hear of a result that was built all the same. What a caller acts on is a field of `value`,
  never a notice.
- `spent` is the time by stage, and with a deadline `spent.asked` is how often the kernel looked at it (`0` where it could
  not have stopped). How long a stopped request ran is `afterMs` of the failure kind `stopped`.

There are 96 operations. 93 are what the app asks for, and three are the session's own. `FAMILIES` in the generated file lists them. Each of
the eight operation families is one file in `kernel/api/src`, one in `kernel/ops/src/family` and one in
`tests/kernel-gate/families`, so that two of them can be moved in step KM2 at the same time without meeting in a file;
`session` has only `kernel/ops/src/family/session.rs`, and its request types live in `kernel/api/src/request.rs`.

| Family | Operations | What it holds |
|---|---|---|
| `solids` | 34 | solids from sizes and profiles, booleans, and everything that is read off a body |
| `rounds` | 7 | fillets, chamfers, shells, drafts and offsets |
| `sweeps` | 8 | revolves, lofts, sweeps and coils of closed sections |
| `surfaces` | 21 | surface bodies: made, joined, trimmed, extended, blended, matched |
| `exchange` | 4 | STEP files, and solids from meshes |
| `sections` | 4 | sections, exact section curve pieces (`sectionPieces`), their regions and silhouettes |
| `inspection` | 9 | exact measuring of a finished body: what its edges and faces are, its bends, how faces meet along an edge, what a ray strikes, where faces cross, curves laid onto faces, the exact surface and borders of a face |
| `edits` | 6 | a finished body changed: scaled, faces removed, moved or split, carried along a way (its swept volume), made sound |
| `session` | 3 | `writeBodies` and `readBodies` (bodies as bytes), `fail` (a failure on request, for tests) |

The app asks through `Kernel` ([`src/kernel/kernel.ts`](../src/kernel/kernel.ts)): `run(request, budget?)` answers the envelope
above, and `take(request)` the value alone, or throws a `KernelFailure` with the failure and the request in it. A request there
is the module's own with a `Body` in place of a body's id. [`src/kernel/operations.ts`](../src/kernel/operations.ts) has one
entry per operation: what it promises, the name a user reads, what is refused before the module is asked, and what a mesh body
answers. Nothing between the two rewrites a request by hand. An operation or input the module does not support yet is refused
with the kind `refused` and the refusal `unsupported`.

**Rules that hold for all of them.** Lengths are millimetres. An angle's type is `Degrees` or `Radians`, and the type says which one it is. Faces, edges
and corners come in an order the API defines — faces in the order in which OCCT's explorer first meets each one, and the
edges and corners of a body with names in the order of their roles (`by_role` in `kernel/ops/src/names.rs`) — never in the
order of a map keyed by addresses. A body is never changed: what an operation needs to change it does on a copy. No name of
OCCT's appears in the types.

**A deadline** (`Budget.deadlineMs`) is a duration from the start of the call. OCCT looks at the clock only at some points of
booleans, meshing, offsets, sewing (`nk_sewn` in `sheets.cpp`), the plane cuts of sections and STEP transfer, and never in
fillets, chamfers, prisms, sweeps, lofts and revolves; an outline can stop only between its stages. So a stop can come late
or not at all: `spent.asked` says how often the kernel looked (`0` where it could not have stopped), and for a stopped
request `afterMs` of the failure kind `stopped` says how long it ran. A stopped step has not failed: replay sets no
deadline by itself, or what a design builds would hang on how fast the machine is.

**A time limit for a whole call** ([`src/kernel/limits.ts`](../src/kernel/limits.ts)): `within(ms, f)` runs `f`, and every
request in it gets the time that is left as its deadline. One that is stopped, or would begin too late, throws a
`KernelStopped`. That is no `KernelFailure`, so the code that gets over a failure lets it through. `within` throws it too where
`f` got over it some other way, no step's memo is written after it, and a change that met it is taken back as one that crashed
the kernel is. `CadRuntime` sets a limit only where the request names one (`limitMs`): an agent may, with any call, and the app
does for a preview.

## Bodies: who holds one, and when it goes

**What a body is.** A module that was loaded is an *instance*: its memory holds everything. In it are *sessions*, each a set of
bodies. TypeScript has only a `BodyId`, `{session, serial}`. A session gives a serial once and never again, so an id kept too
long can name nothing, but never another body; one that names nothing is refused with the refusal `missing`. A `BodyId` is
valid only in the kernel instance that gave it, because session numbers restart in each instance. A serial stays below 2⁵³,
which a JavaScript number holds exactly.

**Which session a body belongs to.** One open design has one session, and everything built while it is open goes into it:

| Bodies of | Session | Why |
|---|---|---|
| the open design's replay | the design's | |
| another state of it: a fork (`Replayer.fork`), a trial of an edit, a preview, a prefix in the player, a run with other parameter values (`Replayer.aside`) | the same | they share most bodies with the open state, by the same memo entries; in a session of their own each would be built again |
| a design file read for a comparison (`src/ops/designState.ts`) | the same | it is replayed on a fork, and a body with the same history is the very same body |
| another design open beside it | its own | closing one must free its bodies whatever the other does |
| an extension's own work through the kernel | its own | the same |

A body goes from one session to another only as bytes (`writeBodies`, `readBodies`). Bodies written together keep the faces
they share. `readBodies` with `apart: true` refuses bytes that hold one body and no group (compound).

**Who holds a body.** These are today's holders, each with what ends its hold:

| Holder | Holds | Until |
|---|---|---|
| a memo entry of a replayer (`Replayer.memo`) | the bodies its step made | it is evicted (over 200 entries, and not used by the last replay), or its replayer goes |
| a replay's state (`ReplayState`: its bodies, those of earlier steps in `history`, STEP parts) | what the design looked like at a revision | the next state takes its place and no reader has it |
| a fork, and each state kept for a comparison (`DesignStates.kept`) | all it built and all it took from the replayer it came from | it is dropped |
| a STEP file that was read (`Replayer.stepReads`) | the bodies of the file | the least recently used goes, or its asset does |
| something derived and kept beside its source: a placed copy (`placedBodies`, limited per body in `placedBody` to as many places as it stands in now and 16 more) or the tool made from picked faces (`faceSets`) | the derived body | the *source* is released: it can't be asked for without it |
| a mirrored body (`this.mirrored` in `src/ops/replay.ts`, keyed by the mirrored body) | the *source* body | the mirrored body is released |
| a split between its two requests (`split`, `joinLumps`) | the pieces the cuts left | its step is built; `joinLumps` copies what it joins |
| a call that is running | its operands | it returns |

What the module makes on its way inside one operation belongs to no holder. It is freed when the operation returns, built,
failed or stopped; bodies are entered into the session last, so a failure leaves the session as it was.

**How it is known that nobody holds a body.** By looking, not by counting. `CadRuntime` looks between two requests, when no
call is running and no answer holds a body: `heldBodies` (`src/ops/held.ts`) walks from the open design, the replay and the
design converted last through everything they list, and asks each replayer it meets for what is kept beside a body it found
(the copies, tools and mirror sources of the table). The kernel then frees every other body that was made for this runtime
(`letGo` in `src/kernel/keeps.ts`). A look happens when a design was replaced, when the bodies are more than
twice what the last look left and 32, and when the kernel's memory grew by 64 MB. The plan had each holder count its holds instead. A hold that
is forgotten at one of the places in the table would then free a body that a later step reads, and a new holder would have
to know of the count; the walk finds a new holder by itself.

Two things follow for code that keeps a body:

- **It keeps it where the walk comes by,** in a field, a list, a `Map` or a `Set` of something the design reaches. A body that
  only a closure or a `WeakMap` has is freed; one kept beside its source is named in `Replayer.keptBeside`.
- **A body of a runtime's design is not kept outside of it** past the request that gave it, as an extension's module-level
  variable would. Such a body answers `missing` once it was freed. A host that wants a body of its own makes it with a kernel
  of its own (`initKernel`), or outside a runtime's requests: what no runtime asked for is left alone.

The recorded sessions free after every step (`tests/sessions-recorded.ts`), so a body that goes too early fails them, and
`tests/held-bodies.test.ts` has a long editing session with the finalizers switched off.

A solidcraft design is converted between the requests; its runtime takes over the bodies of the finished design (`takeOver`).

**The net below.** Bodies made outside a runtime's requests, by a test or a script, or on the way of such a conversion, are
freed by a `FinalizationRegistry` once JavaScript has cleaned up the object `Body`. Another registry closes the session (and
frees all of its bodies) when a `ModuleKernel` itself is collected, such as that of a runtime its host dropped without
closing; both registries are switched off with `finalizers: false`. A session opened directly with `loadKernel().open()` has
no such net and still needs its own `close()`. Finalizers are right in what they free and late in when, because the engine
does not see how much of the module's memory a small object stands for. `ModuleKernel.close()` frees everything at once.
`KernelSession.release` frees only bodies of its own session; `release` is final in the module, and one for a body that is
gone does nothing.

**After a crash.** A trap (WebAssembly's word for an illegal access or a stack that ran over) ends the instance and with it
every session and id. Releasing and closing then do nothing. No body survives. A kernel that knows where its module comes from (`initKernel`,
`initModuleKernel`, or `reload` given to `ModuleKernel`) starts again with `restart()`: a new instance and session, without
bodies. `initKernel` keeps the compiled file for the restart; `initModuleKernel` loads its source again. `crashed` says how it ended, `restarted` how often it began again, and a body from
before is refused as not of this kernel. Until then it refuses every call. Whoever keeps a design builds it anew:
`CadRuntime.request` does all of it, `DesignOps.rebuild` the last part (`src/kernel/restarts.ts`).

## Exact bodies and mesh bodies

A *mesh body* is triangles without surfaces, imported from an STL or a STEP file with tessellated geometry. It stays what it
is, a plain JavaScript object (`src/kernel/meshbody.ts`), and never gets an id. Three rules decide what happens to one:

1. **What a mesh can answer is answered in TypeScript** without entering the module: moving, measuring, drawing, an empty
   topology.
2. **What needs surfaces refuses it by name** ("… is a mesh body …"), in the client, before a request is written. So a request
   never holds a mesh where the types say `BodyId`.
3. **Where the two do meet, the type says so.** `StepBody` and `StepShape` in a STEP file are a `BodyId` or a `Mesh`;
   `meshToSolid` takes a `Mesh` and answers an exact body. A `Mesh` is corners in double precision and indices, as buffers.

`isMeshBody` tells them apart on this side, the shape of the value (`session` and `serial`, or `positions` and `indices`) on the
other. Mesh booleans are no part of the module.

## What JSON cannot carry

A request crosses as JSON with buffers beside it, and so does the answer (`src/kernel/client/jsonBuffers.ts`,
`kernel/api/src/buffer.rs` and `json.rs`). Each case where JSON would lose something has an answer:

| Case | On the way in | On the way out |
|---|---|---|
| A number that is not finite, which JSON writes as `null` | The client refuses the request and names the place: "every number must be finite, and `profiles.0.outer.segments.2.to.1` is not". One exception: the lists of midpoints by which edges are picked (`edges` and `holes`, `PICKED` in `src/kernel/client/jsonBuffers.ts`), where the operation itself answers that no edge is there; they cross as `null`. A single point (`at` of `edgeCurve`, `edgePieces`, `edgesAt` and a patch's edge) is refused like any other number | The answer becomes a failure of kind `notBuilt`, "the kernel measured something that is not a finite number", with the place in its debug record, and the bodies it had made are freed. A `null` in an answer therefore always means what its type says |
| Bulk numbers and files: `Float32Array`, `Float64Array`, `Uint32Array`, `Uint8Array` | Beside the text, which says `{"buffer": n}` where the n-th belongs. At any depth | The same. Every one is a copy that JavaScript owns: a view would end when the module's memory grows |
| Integers of 64 bits | None is asked for | Ids, counts and sizes stay below 2⁵³ and are numbers |
| The sign of zero | Kept by the client of the solids module: it writes `-0`, which `JSON.stringify` alone would write as `0`. Where a whole number belongs (`WHOLE` in `jsonBuffers.ts`) it writes `0`. A revolve tells them apart: in a frame, it decides whether a whole round wall's angles run from −360° to 0° or from 0° to 360°. The sketch solver's client still writes `0` | Kept |
| Half of a surrogate pair in a text, which is no Unicode | Replaced by U+FFFD. Only names of a STEP file can hold one | Cannot occur |
| A value left out against one that is `null` | Left out means the caller did not say; `null` is a value where the type has it | Every field is there; "none" is `null`. Fields that `GeometryKernel` leaves out are left out here too, so that both have one type |
| A set | As an array | As an array, in a defined order |
| A function | There is none: names are rules as data (`NameRule`), and splitting is two requests | |
| A `Body` object | Its `BodyId`, or a `Mesh` where the type allows one | The same |
| STEP text | | As bytes: it can be larger than the longest string an engine takes. The client decodes it |
| A field the module does not know | Ignored. The generated type catches it at compile time | |

## Failures

A failure is data. `operation`, `detail` and `input` make the sentence a user reads, word for word today's. `kind` is what a
caller branches on:

| Kind | Means | The instance |
|---|---|---|
| `refused` | not done with this input: `input` (no such value), `unsupported` (not yet), `missing` (no such body or part), `request` (can't be read), `restarting` (the sketch solver starts again after a crash: ask again) | goes on |
| `notBuilt` | the kernel gave up, or what it made is not the part; with OCCT's alerts and the faces and edges they name (`parts`), or a sketch's constraints that contradict each other (`constraints`) | goes on |
| `stopped` | the deadline passed | goes on |
| `outOfMemory` | the C++ side could not allocate | goes on |
| `internal` | a fault in the kernel's own code, caught | goes on, unless `unusable` |
| `crashed` | the instance trapped; the client writes this one | has ended |

`debug` is for developers and agents, and no sentence depends on it: the call into C++ that failed with OCCT's exception, the
stages with their times, every way that was tried and every check with its result, how many faces and edges each input had and
what was built last, OCCT's own messages, the memory, the number of live bodies and the module's name. After a trap it is read
from a fixed area of the dead instance's memory, where every entry has a check value; an entry that does not check is
reported as "being written" (`failed` in `src/kernel/client/instance.ts`).
`bun scripts/kernel/symbols.ts <module folder> < stack.txt` gives a trap's stack its function names and source lines.

In the app, code that goes on only when a call worked uses `take`, which throws a `KernelFailure` with the failure and the
request. The step that was being built keeps both (`src/ops/failures.ts`), and so does a change or read that was refused, until
the next one. An error says the kind, the parts and what was tried in `context.kernel`, without times and memory, so that the
same failure reads the same every time; `inspect.failure_report` gives the file ([cad-api.md](cad-api.md)).

## Reproduction files

`reproductionOf` (`src/kernel/client/reproduction.ts`) makes one JSON file of a failure: the request with its buffers, the
bodies it names as bytes, the failure and the module's name. It refuses a request that came after its session was closed,
whether the session was traced or not. `reproduce` runs it in a session of its own. It sets a request's deadline again only
where the request did not end in time: on a slower computer, one that did could be stopped.

- **A failure that hangs on its inputs alone** needs nothing else, and any session can write its file.
- **One that hangs on what the session did before** needs the requests before it, and so does any failure after a trap, when no
  body can be written any more. A session that was opened with `trace` keeps them. Tracing is off unless asked for: it holds on
  to every file and mesh the session was given.
- Without the trace the file says what it lacks (`missing`, `complete: false`), and `reproduce` refuses to run it rather than
  run something else.
- Because a file is written with `JSON.stringify`, it loses the sign of a zero, so a failure that hangs on `-0` may not
  repeat when it is run again.

A file holds the user's geometry. Nothing sends it anywhere.

## What changed in `GeometryKernel`, and what did not

`GeometryKernel` was the TypeScript interface with a method for each operation. Step KM7 (the app on the new API) took it
away on 2027-01-01. Before that, the owner allowed changes to it on 2026-12-27:

| Was | Is | Why |
|---|---|---|
| Naming functions (`blend: (role) => string`, a sweep's `wallRole`, a cut's `role`) | `NameRule`, `{before, after}`; a cut's role may also be one text or one per face of its tool | A module cannot call a function of its caller, and a recorded call can be read again. Every naming function there was put a text before and after |
| `split(source, cuts, group, sides)`, where `group` was called with the pieces | `split`, which answers the pieces, and `joinLumps`, which makes one body of some | The pieces are bodies of the session in between. The rule as data was the other way: replay has three ways of grouping, one of which asks what a person chose, and a fourth would have changed the module |
| `warning?: string` on a chamfer | `notices?: Notice[]`, a code and a sentence | One place for all of them. Facts a caller acts on (a sewing that stayed open) stay fields of their own |
| `memoryBytes?()` | required | Every kernel has a memory, and the limits built on it must not switch off unnoticed |
| `where(body, point)` | `where(body, points)` | Its caller asks for many; the body's solids and shells are looked up once |

Looked at and left:

| Candidate | Why not |
|---|---|
| Merging the many small reads (`edgesAt`, `faceInside`, `faceNearest`, …) into one | A crossing costs almost nothing (gate KM0 measured it), so it would only make each caller's code longer |
| `faceNormal` and `faceNearest` as one; `edgeCurve` and `edgePieces`; `revolve` and `revolveProfiles`; solids and sheets | Each pair answers in other forms or refuses other inputs. As one they would be a union every caller takes apart again |
| Edges by their number instead of by midpoint | The steps of a saved design name edges by role and look them up by place; numbers of one body mean nothing in the next. Looked at again in step KM7 (the app on the new API), and left |
| All angles in one unit | See "Rules that hold for all of them" |
| Failures as returned values | Built in step KM7 (the app on the new API): `run` answers the failure, `take` throws it with the value |

## The generated files

`cargo run -p xtask -- types` (run in `kernel/`) writes [`api.ts`](../src/kernel/generated/api.ts) and
[`api.schema.json`](../src/kernel/generated/api.schema.json); `--check` fails where they are out of date, and the kernel's lane
runs it. [`sketch.ts`](../src/kernel/generated/sketch.ts) and [`sketch.schema.json`](../src/kernel/generated/sketch.schema.json)
hold the requests of the sketch solver, which is a WebAssembly file of its own ([kernel/README.md](../kernel/README.md)); they
share the envelope and the failures. There a request is `#/$defs/SketchRequest` and its answer
`#/$defs/answered.SketchAnswers/properties/<op>`, and `tests/sketch-schema.test.ts` holds both against what NuoCAD asks and
the solver answers in recorded sessions. In `api.schema.json`, `Request` is the schema `#/$defs/Request`; the answer to `op` is `#/$defs/answered.Answers/properties/<op>`.
In the JSON Schema, `edges` and `holes` midpoints accept `null` for a number that is not finite, and `#/$defs/done` accepts
any `value`.

`src/kernel/types.ts` takes its types from the generated ones since step KM4 (removing replicad): `Held` puts a body where the
interface has a body's id, and lets nothing be changed. Five are written by hand, which `tests/kernel-api.test.ts` names: four
around STEP, because a body of a file may be a mesh, and the tessellation, because the app paints a body's triangles. The test
also checks a call of every method against the types and the schemas.

The generated files and the client in `src/kernel/client/` are under the kernel's licence, MIT or Apache-2.0 at your choice,
and use nothing else of NuoCAD (`tests/licences.test.ts`). `src/kernel/module.ts`, `kernel.ts`, `operations.ts` and `types.ts` connect them
to NuoCAD and are under its Business Source License.

## Where KM1 differs from the plan

Five points of [the kernel plan](plans/2026-12-27-occt-kernel-module.md) were built differently in step KM1 (the API):

- **History marks are per operation, not per name.** `History` marks `generated`, `modified` and `deleted` as `exact`,
  `inferred` or `unknown` for the operation as a whole, not on each individual face or edge name. Not added in step KM2
  (moving the operations); a later step can add per-name marks.
- **Accuracy reached is not in `Spent`.** Not added in step KM2 (moving the operations); a later step can add it.
- **Requests are checked against the JSON Schemas in tests only,** not in development builds: the Rust side deserialises
  every request into its typed structs and refuses a malformed request anyway (`refused`, `request`).
- **`SavedCall` holds no C++ shim calls and no times for a failed call.** Not added in step KM2 (moving the operations);
  a later step can add them.
- **Interface changes came with the API in one pull request.** The plan wanted each change to `GeometryKernel` in a pull
  request of its own first; KM1's five changes were made in pull request #150 over replicad's adapter with their tests.

## One name for a module

`scripts/kernel/module-id.sh` prints the name of the module that a checkout's sources make: 16 hex digits of a hash over OCCT's
line in `licenses/sources.txt` and over every source, manifest, lock file, patch and toolchain version below `kernel/` except
`kernel/sketch/`, `kernel/sketch-curves/` and `kernel/wasm-sketch/`, which build the separate sketch solver WebAssembly file. The flags are in
`kernel/xtask`, so they are in it too. It reads files only, and gives the same on a Mac and in the container. The module
answers with it (`KernelInstance.build.id` in TypeScript), and its folder has it in `nuocad-kernel.id`. A checked build adds
its variant (`…-asan`).

| Script | What it does |
|---|---|
| `scripts/kernel/dev.sh` | builds both of the following; `dev.sh release` or `dev.sh tests` builds one. The build for tests goes into `kernel/build/module-tests` ("The build for tests" below). The module goes into `kernel/build/module`: the two files of the module, its symbols file and source map, its name, and `LICENCES.txt` |
| `scripts/kernel/lane-occt.sh --checked assert\|asan\|ubsan` | builds and tests a checked build; it never ships. Without `--checked` the lane is that of the module that ships. `--part` and `--shard` run a part of either, as most of CI's jobs do. After a merge CI skips the lane when it passed on the pull request for the same files ([kernel-gate-km0.md](kernel-gate-km0.md), "In CI") |
| `scripts/kernel/fetch.sh` | gets the published module of this checkout's name, or says in one line that there is none and how to build it; if it stops halfway, it puts the old folder back |
| `scripts/kernel/fetch.sh --check` | says whether the folder has this checkout's module; the module's tests and the comparison ask it first, so they never test a stale one |
| `scripts/kernel/source-archive.sh` | makes the archive that building the module again takes (needs Docker, exiting 3 without it, and refuses `NUOCAD_KERNEL_OCCT_SOURCE`); with `--rebuild` it always makes the archive anew and proves that |
| `scripts/kernel/publish.sh` | packs a release and checks it; uploads only when asked twice |
| `scripts/kernel/newest.sh` | builds at OCCT's newest release and reports (needs Docker, exiting 3 without it) |
| `scripts/occt-bump.sh` | moves the pin to another release of OCCT, checks everything and reports ("Moving to another release of OCCT" below) |

No build links OCCT libraries that were built with a patch left out unless `NUOCAD_KERNEL_LEAVE_OUT=1` is set.

## Publishing a module

*(Owner, 2026-12-31.)* The module is a part of the product, so each new one is published: whoever merges a pull request that
changes it, agent or person, publishes it from `main` right after the merge, without asking. The same goes for the sketch
solver's file (`kernel/README.md`). The first module, `kernel-e4d82b63d0ca0ea5`, was published on 2026-12-30.

No workflow publishes with the publishing script (the kernel lane runs it without `--publish` to pack and check the release
files, uploading nothing, `scripts/kernel/lane-occt.sh`), and a test holds that.

- **Where:** a GitHub release `kernel-<name>` of this repository, never marked as the latest (the plan's decision 2). It holds
  the module with `LICENCES.txt`, the symbols, the source archive, and `SHA256SUMS`.
- **How:** on a clean checkout of a commit that is on `main`, with the module built by `scripts/kernel/dev.sh`, run
  `NUOCAD_KERNEL_PUBLISH=<name> scripts/kernel/publish.sh --publish`. It refuses without the variable, with another name in it,
  with uncommitted changes, and away from `main`. A name that is published already is the same module, and is left as it is.
- **What goes with it** (LGPL 2.1, section 6, as this repository reads it; no legal advice): `LICENCES.txt` lists every library
  and crate in the module with its licence, its notices and the licences' texts, and says that the recipient may change OCCT
  and build again. The source archive has OCCT's source, the patches, the kernel's sources, the crates of others, the build
  scripts and `BUILDING.md`. CI builds the module from that archive alone, without a network and with one line of OCCT changed,
  and sees the change in an answer (`.github/workflows/kernel-source.yml`). *(Owner, 2027-01-01.)* That takes about half an hour, so
  it runs after a merge, on `main`, and by hand, but not on pull requests. That the module cannot be built from the archive is therefore
  seen only after the merge.

**Who needs a published one.** Whatever goes to users: nuocad.com, the npm package, the desktop edition and the plugin's
runtime take only a published module, because they link its release as the place of OCCT's source (`licences.txt`, `NOTICE`).
The site has the source archive among its own too (`fetch.sh --source`). Tests need none: `kernel-module.yml` gets the
published module for a run or, where there is none, builds it once and hands it to the run's jobs in the cache.

So a pull request that changes the module is checked without publishing anything. After its merge the deployment waits up to 15
minutes for the module: publish it from `main` as above, at once. Later than that, the deployment has stopped at "the kernel
module of these sources is not published": publish it, then re-run the failed jobs.

The module comes out a few bytes different on another machine (three modules compared, 2027-01-01). So after such a merge the
deployment runs the full checks again, on the published one; after other merges it skips them when they passed on the pull
request for the same files and the same module.

The module has no line of its own in `licenses/sources.txt`. That file is in the source archive, so a line with the archive's
hash would change the archive it names. The app names the module's release by the module's name instead.

`fetch.sh` checks a download against the sums in the same release. That finds a broken file, not a forged one: the sum of a
built module can't stand in the sources that it is built from, so trust in it rests on who may write to the repository.

## The build for tests

`scripts/kernel/dev.sh` builds a second module from the same objects, `kernel/build/module-tests`, with two functions more
(`kernel/wasm/src/for_tests.rs`): a body's volume by OCCT's own integration, whichever way `measure` takes, and how many
objects of the C++ side are not freed. Tests that must not trust the operation they test ask it
(`tests/kernel-module/for-tests.ts`). The link leaves both out of the module that would ship, and `publish.sh` refuses a
build whose name is not the plain one. Because the crates are compiled once for both, its folder is named `…-tests` while
the module itself answers with the release's name and flags. Its functions keep their names in the file, so a stack of it
needs no symbols file; it has no source map, and the release's symbols file does not fit it even though the module's name is
the same. Only the release's lane runs the tests that need this build: checked builds and the build at OCCT's newest release
skip them.

## OCCT's newest release

`scripts/kernel/newest.sh` builds the module at OCCT's newest release, runs the module's own tests and the comparison with
the module at the pinned release, and writes `kernel/build/newest.md`. The pin does not move, and a patch that does not fit the newer source is
left out and named. `.github/workflows/kernel-newest.yml` runs it every Monday and by hand; differences are the report's
content and fail nothing.

## Moving to another release of OCCT

`scripts/occt-bump.sh` moves the pin to OCCT's newest release, or to the tag it is given, and commits nothing. It

1. writes the release's archive and SHA-256 into the `occt` line of `licenses/sources.txt` and builds the module. A patch of
   `kernel/occt/patches` that does not fit, or a shim that does not compile, puts the old pin and the old module back;
2. compares the new module with the one before on the frozen set (`scripts/kernel/compare.ts --with <folder>`);
3. runs the kernel's lane, the recorded sessions and both sets of BenchCAD cases.

Its report, `kernel/build/occt-bump.md`, sorts what moved:

| What moved | What it means | What to do |
|---|---|---|
| nothing | every answer is the same, or differs by rounding | accept the release |
| geometry within the tolerance | the same part, other digits | accept the release |
| names | the same faces or edges have other names or another order | find the rule that let OCCT's order or rounding decide, and make it decide by the part (below) |
| geometry beyond the tolerance | another part | the owner sees each case before the release is accepted |

Golden files are recorded again only for a move that was accepted, with the reason in the commit. The module is another one
afterwards, so it is published from `main` after the merge ("Publishing a module").

A release that needs a patch or the shim changed fails at step 1. Change them, then run the script again with the release's tag.
Stopped during the build, the script puts the pin and the module back too.

**Places are ordered by steps of 10⁻⁵ mm.** Faces that would share a name are numbered by where they lie (`side`, `side#2` and
so on). Two releases of OCCT put the same place down with other last digits, about 10⁻⁹ mm apart, and comparing these would
number the faces differently. So `by_place` (`kernel/geom/src/vec3.rs`) compares the steps the coordinates fall into, first x,
then y, then z, and the digits only where all three are equal. Before 2027-01-01 it compared digits alone: of two faces that
mirror each other in y or z, whose x differ by 10⁻¹⁶, rounding chose which was `#2`. The steps are cut off between round numbers, where no drawn
part lies.

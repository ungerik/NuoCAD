# What the kernel gate found

*Written before step KM4 (removing replicad, 2026-12-31). The adapter `src/kernel/replicad.ts` and the scripts and tests that
compared with it are gone; `git show 839f46ad3:<path>` shows a file as it was.*

The report of the second piece of work on step KM0, the gate of the
[kernel plan](plans/2026-12-27-occt-kernel-module.md). The plan replaces replicad, through which NuoCAD uses the C++ kernel
OpenCascade (OCCT) today, with a WebAssembly module built in this repository: OCCT behind a thin C++ layer (the shim) and a
kernel in Rust. Before that work starts, a part of it ("the slice", 13 of the kernel's 74 methods) was built end to end and
measured against today's adapter, `src/kernel/replicad.ts`. How it is measured was fixed apart from it, in
[kernel-gate-km0-measuring.md](kernel-gate-km0-measuring.md).

Four words used throughout: **the lane** is `scripts/kernel/lane-occt.sh`, which builds the module and checks it, and which CI runs
(`scripts/test.sh --kernel` runs it beside the sketch solver's).
A **recorded session** is a design's steps in a file with the answers they gave (`tests/sessions/`). A **session of the module** is
the set of bodies one caller holds in it. A **trap** is WebAssembly's word for a crash: the engine ends the module in the
middle of a call.

This report was written for the owner, who decides on go or no-go. **The owner said go on 2026-12-28,** with the sixth result below
(the size) open. Nothing of the next steps has begun. *(That was so on the day of the report; steps KM1, the API, and KM2,
moving the operations, are built since.)*

## The result

Decision 4 of the plan (what the gate must show for a go) names six results:

| # | Needed for a go | Result |
|---|---|---|
| 1 | The module builds in CI with stable toolchains, and the match of Rust and Emscripten is shown, not assumed | **Met.** Rust 1.101.0 with Emscripten 7.0.0, both stable releases. The match is read from the image Rust's own release was built in ("The toolchain") |
| 2 | The slice agrees with today's adapter on every existing test and recorded session that uses only its methods | **Met.** 2,406 of 2,406 tests, no result differs, also with memory disturbed before each call. Left out by name before the slice existed: fifteen tests. Not reached: 46 more that start a kernel of their own ("The same answers") |
| 3 | One request and one response of each form pass through the generated TypeScript types | **Met** ("It runs") |
| 4 | A failed fillet and a caught panic leave the session with the bodies it had, and the next call works | **Met** ("Failures") |
| 5 | No step of the timing table is more than 10% slower than today | **Met.** Every step is faster: extrude −39.5%, fillet −14.5%, tessellate −5.1%, amend −15.7% ("Time") |
| 6 | The compressed size projected for all families is at most 10% above today's 4.85 MB | **Not decided.** The projection is 5.15 to 5.72 MB, +6.3% to +17.9%; the bound of 5.33 MB lies inside it ("Size") |

**What the owner had to decide:** go or no-go, with the sixth result open. The answer was go. The plan makes a projection that reaches across the
bound the owner's call, like a missed bound and never a pass. What speaks for each side is under "Size".

The other measurements change the plan in one place:

| Measurement | What it found | Row of the plan's table "What a result changes" that applies |
|---|---|---|
| Bodies as bytes | A body read back keeps its order, its names and its measures. But two of the 2,406 tests answer otherwise when no two bodies share parts any more | "answers change without shared parts": step KM2's harness (which carries bodies between the two adapters while the operations are moved over) has to carry them another way. Step KM6 (recovery from a crash, not planned) could not be built as described |
| Deadline | A boolean stops 14 ms (median of ten) and at most 44 ms after its deadline, and the session goes on | none: such an operation can be given a time limit |
| Checked builds | All three build and run; what they had to leave out is under "Checked builds" | none |
| Debug record after a trap | Readable from the dead instance | none |
| Function names in the module | They add 0.21 MB compressed, 5% | "Function names cost much": they stay out of the module, in the **symbols file**, a list of the functions' names that the build writes beside it |

## The toolchain

**The pair is Rust 1.101.0 and Emscripten 7.0.0.** Both are pinned in `kernel/` (`rust-toolchain.toml`,
`emscripten-version`) and held by one container image, `kernel/Dockerfile`, whose base is pinned by its hash. No nightly
compiler is used, and Rust's standard library is the published one.

Rust's published standard library for this target contains no compiled C or C++, but it was made against the headers and
system interface of one Emscripten version, and the release does not say which. That is how it was found:

1. Rust 1.101.0 is commit `4fe83d837d4fb63f0c49e9bf5c74ea07cb8ced25` of 2026-12-22. The CI job that built the published
   library is "auto - dist-various-1" (run 51177582973, job 158063949086).
2. Its log says that it did not build its container image but took a stored one:
   `ghcr.io/rust-lang/rust-ci:9ee70784…9986` (manifest `sha256:6578f2fa…0248`).
3. The layer of that image that Rust's `install-emscripten.sh` wrote (`sha256:6f6bc2ec…841a`, created 2026-11-09) holds
   `emscripten-version.txt` with "7.0.0", and `.emsdk_version` names the release
   `6afbd83493d647051772d491124187d4e9a0cda9`, the one emsdk's tag 7.0.0 stands for.

So it was **not** the newest Emscripten of the day the release was built (7.0.5), which is what the plan and the research
assumed. A stored image can be weeks older than the release. The three steps have to be repeated for every Rust version
that is taken up, and are possible as long as the image is kept.

Two checks stand beside that:

- **What could still disagree is small.** All 26 libraries of the standard library for this target hold only what Rust's
  compiler wrote. What is left is the layouts and constants in Rust's `libc` crate, the signatures of the functions it
  calls, and the instruction set of the exceptions.
- **The build looks for a mismatch.** The linker reports a function that is declared with one signature and defined with
  another; the link treats that as an error (`--fatal-warnings`). The build tool also refuses any other `emcc` than the pinned one.

**The flags that change the binary interface** are the same for OCCT, the shim and the link: `-fwasm-exceptions` (C++ exceptions
as WebAssembly's own, in the older of the two instruction sets, which both compilers write), `-msimd128`, no threads. They
are those of today's module (`replicad-opencascadejs` 1.2.1, made with Emscripten 6.0.5), as are `-O3`, the memory settings and
mimalloc, so that the two are compared like with like. The new module differs in four: it has no file system, no undefined
symbols, exports 12 functions, and does without `EVAL_CTORS`. That setting runs start-up code while building. It saved neither
bytes nor load time here, and Emscripten's tool for it does not update the source map, so that every source line was wrong.

**OCCT** is 8.0.1 at the commit `licenses/sources.txt` names. The plan asks for a line of the kernel's own there; it would
name the same source, so the one line serves both until step KM5 (following OCCT's releases) moves one of them.

**In CI** (`.github/workflows/kernel-occt.yml`) four jobs started from a clean checkout: the module as it would ship, and three
checked builds. Compiling OCCT takes 20 to 26 min on the runners' cores; its static libraries are cached under a hash of the pin, the patches, the
flags, CMake's options and the Emscripten version. With the cache all four jobs were done after 41 minutes
([run 52188427144](https://github.com/ungerik/NuoCAD/actions/runs/52188427144), all green); the longest is the release job, which runs the
frozen set three times. Since 2027-01-01 there are nine jobs: the module as it would ship is checked by three, the build with the address sanitizer by
four (`lane-occt.sh --part`, `--shard`), and the other two builds by one each.

*(Owner, 2027-01-01.)* After a merge the workflow skips these checks when all of them passed on the pull request for exactly the
same files; where the files differ or the earlier result can't be read, they run. Once every job passed, the pull request's
run leaves the git tree of the files it tested as the artifact `tested`, and the run on `main` compares it with the merged commit's
(`scripts/checked-already.sh --kernel`). The modules the jobs check are built from those files, so their bytes are not compared.
A run on `main` that skips the checks still sees to it that `main`'s cache has OCCT's libraries of all three builds, and compiles those it
lacks: other pull requests can read only `main`'s cache and their own, and would each compile them after a change of OCCT.
Started by hand, the workflow always runs everything.

**The module is not published.** It is built inside each job and ends with it: none of the workflow's artifacts holds a module. Only
the cache does, which others can't read, beside OCCT's libraries. Locally it lies in `kernel/build/`, which git ignores. For the same reason
the release job measured the sizes itself, until 2026-12-29; since then `scripts/kernel/size.ts` does it by hand only.

### Today's nine patches

opencascade.js, which today's OCCT build comes from, changes OCCT with nine scripts. The build here carries five of them as
numbered patches (`kernel/occt/patches/`):

| Script | What it changes | Carried |
|---|---|---|
| `nurbsconvert_mesh_only_face` | A face that needs no conversion to B-splines keeps its surface when it already has triangles | yes, 0001. Without it a meshed body crashes the module at a later call |
| `offset_mapsf_order` | An offset lists its faces by the shapes' own order, not by their places in memory | yes, 0002: it changes the order of answers |
| `geom2dgcc_tancengeo_index` | A circle tangent to a line through a point is found on both sides | yes, 0003. Fixed in OCCT's development version |
| `stepcaf_material_density_unit` | A material's density is written to STEP with its unit | yes, 0004 |
| `standard_dump` | Leaves out code that writes objects as JSON | yes, 0005: OCCT's own switch for it does not compile everywhere |
| `strict_link_symbols` | Supplies functions that are referred to and defined nowhere | no: the shim defines the one that is needed (`mallinfo`), which also counts the memory |
| `noexcept_destructors` | Marks destructors, for size | no: size only |
| `stepcaf_dyntype` | Leaves out type checks, for size | no: size only |
| `using_statements` | Helps the generator of today's JavaScript bindings | no: there are no such bindings |

A sixth patch is NuoCAD's own: two files of OCCT include `<mutex>`, which Emscripten 7.0.0's C++ library no longer brings along.

### Checked builds

`scripts/kernel/lane-occt.sh --checked <assert|asan|ubsan>` builds the module with Emscripten's assertions, the address sanitizer
or the sanitizer for undefined behaviour, and runs the module's own checks (`tests/kernel-module/`) with it: all 18 with the
assertions, 17 with a sanitizer, which needs the memory that the check above 2 GB would take. With
assertions and with the sanitizer for undefined behaviour the frozen set runs too, and the bytes of every input are compared before and
after each operation: 2,406 tests pass on each, no result differs, and nothing is reported in OCCT, the shim or the crates. The address
sanitizer runs the module's own checks alone, for the set would take it hours.
What the three had to leave out, all because of OCCT:

- **Emscripten's `SAFE_HEAP` cannot be used,** and the sanitizer for undefined behaviour runs without its check of alignment.
  OCCT's block allocator (`NCollection_IncAllocator`) gives places that are multiples of 4 to types that ask for 8. WebAssembly
  allows it; both checks end the module at the first one. So the build with assertions does not check single memory accesses, as the
  plan wants it to. The address sanitizer does.
- The sanitizer also leaves out three kinds of report that OCCT causes by design: calls through mismatched handle types,
  virtual tables, and the null reference of an empty handle.
- **They have a file system,** which the shipped module does not: OCCT looks for files with its messages.
- **The address sanitizer needs another allocator** (dlmalloc) and is about 100 times slower on a boolean, so its deadline
  check uses smaller plates.

## It runs

`tests/kernel-module/` checks, on every run of the lane:

- **Every request once,** and each answer against the generated type: a success of each operation, the refusals for input,
  for a body that is not there, for something not supported yet and for a request that cannot be read, a failure of OCCT, a stop
  at a deadline, a caught panic, a crash, no memory left, and optional values given and left out. A check of the checker shows that it notices an answer of another form.
- **Buffers stay valid** after the module's memory has grown: they are copies.
- **Above 2 GB** of memory, where addresses are negative numbers to JavaScript.
- **Node, Bun and a module worker in Chrome** run the same series of operations and give the same text to the last bit. On a
  machine without Chrome that part is skipped; CI has it.

## Failures

After a 50 mm fillet on a 10 mm box, and after a deliberate panic in Rust, the session holds the bodies it held, with the
same bytes, and the next call works. A trap in the C++ ends the instance: every later call answers `crashed` without entering
the module, with the sentence today's adapter uses, and other instances go on. A panic in the few lines that put finished
bodies into the session would leave it half changed; it ends the instance as well.

**The fillet** fails with the kind `notBuilt`, OCCT's own words ("StdFail_NotDone: BRep_API: command not done"), the input
("radius 50 on all edges"), and a debug record:

```json
"call": { "function": "nk_fillet_shape", "step": "", "exception": "StdFail_NotDone", "message": "BRep_API: command not done" },
"stages": [{ "stage": "round", "ms": 40.1 }],
"attempts": [{ "what": "a round of 50 mm on 12 edge(s)", "outcome": "not built" }],
"memoryBytes": 104857600, "liveBodies": 1, "build": "c0f8c7b393a66f7a"
```

**The panic** fails with `internal`, `unusable: false` and where it happened:

```json
"detail": "a fault in the kernel's own code: asked to panic (ops/src/lib.rs:255)",
"panic": { "message": "asked to panic", "place": "ops/src/lib.rs:255" }
```

**The trap** fails with `crashed`. The record comes from the dead instance's memory, where the shim notes the running operation
and each call into the C++ in a fixed area:

```json
"detail": "unreachable",
"messages": ["begin fail", "last call into the C++ side: nk_trap"]
```

The stack as the shipped module gives it, and as `scripts/kernel/symbols.ts` reads it back with the symbols file and the source map,
which the build writes beside the module as well:

```
at wasm://wasm/0414f08e:wasm-function[19238]:0xe17749
at wasm://wasm/0414f08e:wasm-function[19236]:0xe0d421
at wasm://wasm/0414f08e:wasm-function[10712]:0x8377d0

at wasm://wasm/0414f08e:<nuocad_kernel::Session>::perform at kernel/occt/shim/debug.cpp:252 (wasm-function[19238]:0xe17749)
at wasm://wasm/0414f08e:<nuocad_kernel::Session>::run at kernel/ops/src/lib.rs:124 (wasm-function[19236]:0xe0d421)
at wasm://wasm/0414f08e:nuocad_run at kernel/wasm/src/lib.rs:133 (wasm-function[10712]:0x8377d0)
```

The optimizer had put the shim's function into its caller, so the stack does not name it. Its source line does, and so do the notes
in memory.

**Not in the record yet,** though the plan lists it: OCCT's own alerts and result codes, the numbers of faces and edges of the
bodies a call was given, and the request itself. JSON Schemas of the types are not generated either. All of it belongs to step KM1.

## Size

In MB, compressed as a release is (`scripts/lib/brotli.ts`), measured by `scripts/kernel/size.ts`:

| | Raw | gzip | brotli |
|---|---|---|---|
| Today's module | 22.94 | 7.21 | **4.85** |
| The slice's module | 17.12 | 5.72 | 4.00 |
| the same, with the functions' names in it | 19.13 | 6.04 | 4.21 |
| OCCT alone, with every class today's adapter uses | 19.42 | 6.22 | 4.24 |
| The slice with every such class | 20.71 | 6.70 | 4.59 |
| so NuoCAD's kernel adds | 1.29 | 0.48 | 0.35 |
| **Projected for all families** | 22.80 to 24.89 | 7.47 to 8.24 | **5.15 to 5.72** |

**The projection.** With every OCCT class today's adapter uses linked in, OCCT's whole share is measured. What is projected is
NuoCAD's own code: 4,180 of 17,762 lines of TypeScript are translated. They take 41.7 to 83.3 compressed bytes each. The low number
counts only the operations, their geometry and the shim. The high one counts everything the kernel adds, also what does not
grow with the operations, such as Rust's library and the code that reads and writes requests. For the remaining 13,582 lines
that gives **5.15 to 5.72 MB, +6.3% to +17.9% against today. The bound of +10% is 5.33 MB: not decided.**

What the owner can weigh:

- **For the lower half:** the high end takes Rust's library and the request code as if they came again with every line. They
  are in the slice already. The list of OCCT classes holds rather too much than too little.
- **For the upper half:** the lines still to come (lofts, sweeps, shells, coils) may be denser than those translated: three
  quarters of the TypeScript is not translated, and nothing is known of it. Kernel-only OCCT code such as the binary writer is in the slice, but
  other such uses may follow.
- **The bound is met** as long as a line takes no more than 55.0 compressed bytes.
- **Two levers were tried and do little.** Optimising the Rust code for size instead of speed gives 5.09 to 5.65 MB (+5.0% to
  +16.5%). A further pass of the WebAssembly optimizer, which today's build has, saves 0.05%. Neither is switched on.
- Step KM2 (moving the operations in six families) can measure this again after its first family, before most of the work is
  spent.

## Time

`scripts/kernel/timing.ts` builds the plate of the timing table of 2026-11-21 (every edge rounded at 2 mm) on today's adapter and on the
module, each in a process of its own, taking turns. The table gives milliseconds: warm is the median of ten runs. Apple M5 Pro, 18 cores,
macOS, Node 24.22.0. The load average was 1.8 before and 2.1 after; the script calls a run fit for a decision up to 2 and 4.

| Step | Today | Module | Warm, against today | Cold, today → module |
|---|---|---|---|---|
| Extrude | 3.9 | 2.3 | **−39.5%** | 23.6 → 25.3 |
| Fillet every edge | 45.6 | 38.9 | **−14.5%** | 80.4 → 72.9 |
| Tessellate at 0.01 mm | 24.8 | 23.5 | **−5.1%** | 35.9 → 34.9 |
| Amend the extrude | 48.2 | 40.7 | **−15.7%** | 54.4 → 46.4 |
| Load the module | 56.4 | 18.2 | −67.7% | 56.5 → 19.4 |
| Import the adapter's code | 29.4 | 0.9 | −97.0% | 29.7 → 4.9 |
| An empty call | 0.000103 | 0.000006 | −94.0% | 0.0142 → 0.0110 |

- **The bound of 10% goes by the first four rows, warm.** Both adapters build the same solid: 4,848 vertices, 8,340 triangles, the same volume.
- **It is no chance:** fifty runs of each step, with the timing script as it was before its last review, gave −40.3%, −14.0%, −7.3% and −15.3%. For those the processor was at least 82% idle, but the load
  average was above the script's limit, so they only support the table.
- **Cold,** the first extrude takes 1.7 ms longer than today; everything else is faster.
- **The empty call** reads a number that is already there. A real operation also writes its request and answer as JSON, which is in the four rows.

## The same answers

The frozen set is 1,986 tests and 57 recorded sessions, which a run passes as 2,406 tests:

| Run | Passed | Results that differ |
|---|---|---|
| Beside today's adapter | 2,406 | 0 |
| The same, with unrelated memory allocated before every call | 2,406 | 0 |
| The same, with the bytes of every input compared before and after each operation | 2,406 | 0; no operation changes its inputs |
| In today's place, nothing compared | 2,397 | nine tests look into today's OCCT or replicad themselves (below) |

- **Order:** faces, edges and corners come in the same order in every call.
- **Bits:** of 9.9 million numbers, those of the meshes among them, 99.92% to 100% are the same bit for bit, by method. The largest difference is 5.3 billionths of what the
  tolerance allows. The checks under "It runs" give the same bits in Node, Bun and Chrome.
- **Refusals:** 138 calls are refused by both, with the same sentence.
- **Meshes:** 2,619 of 2,692 have the same triangles. The other 73 have the same points and as many triangles, and cut some
  faces into other triangles between them.

| Method | Calls | Refused by both | Numbers the same bit for bit |
|---|---|---|---|
| `primitive` | 2,421 | 0 | 99.991% |
| `extrude` | 4,036 | 20 | 99.996% |
| `boolean` | 1,725 | 18 | 99.981% |
| `fillet` | 511 | 91 | 99.992% |
| `transform` | 1,520 | 0 | 99.972% |
| `measure` | 8,979 | 0 | 99.997% |
| `topology` | 183 | 0 | 100% |
| `tessellate` | 2,695 | 3 | 99.921% |
| `faceSurfaces` | 1,948 | 4 | 100% |
| `meets` | 1,540 | 0 | yes or no |
| `facesShare` | 25 | 0 | yes or no |
| `faceStays` | 7 | 2 | yes or no |
| `readStep` | 50 | 0 | 100% |

**Could not run:** fifteen tests that call only these methods were left out by the measuring before the slice was written.
`tests/kernel-gate/left-out.ts` names each with its reason. Four hand the kernel a body made by hand round a replicad shape
(`stl-export`, `tessellation`), two reach into today's OCCT instance (`fillet-features`), and those of `ui-datums` share a runtime
that calls `edgesAt`, a method outside the slice. No test and no session was left out because of the module.

**Not reached:** 46 more tests call only these methods, but on a kernel they start themselves (`OWN_KERNEL` in the same file), as a program
that embeds NuoCAD does. The harness cannot put another adapter there, so they ran on today's. They run on the module once the app uses it,
which is step KM3 (the switch).

**The harness became stricter after the slice was built:** the measuring's own reviews added checks, mostly of meshes. The module was not
changed for them. All numbers here are from the stricter one (commit `d5b98d4d` of the measuring's branch).

**Alone, nine tests fail** that pass beside today's adapter: four of `fillet-features` and four of `primitives` count the objects in
today's OCCT, and one of `step-import` reads replicad's shape. Step KM1 (the API step, which sorts the tests by kind) deals with
such tests.

**One test was unsteady** and is changed here: "Stop loads the page again without the link and its note" (`tests/ui-design-links.test.ts`)
sets a notice by hand that the app takes away when a design has finished building. With two kernels at work it sometimes was
gone before the test looked. The test now holds it until it has seen it.

### What had to be learned from OCCT to agree

- **A boolean works on copies.** OCCT changes the bodies it is given. Its own mode that does not lists the faces of the result
  in another order, so the shim copies the inputs, and puts parts that came through unchanged back as the originals: the order of
  faces depends on which parts two bodies share. The plan names either way ("sets the non-destructive mode or copies").
- **So does a fillet.** In 7 of 511 calls OCCT changed stored tolerances of the body it was given. Today's adapter lets that
  happen.
- **An exact copy matters.** OCCT's own copying function drops leftover curves from edges. With inputs cleaned that way, nine tests that
  expect a cut to be refused as wrong got the right body instead. So the known wrong cuts come from leftovers of
  earlier operations, and trying again on cleaned copies could repair some. That would be an improvement for after step KM3 (the
  switch); here the answers have to be the same.

## A deadline

Two plates with 324 holes each were joined, which takes 2.1 s, with ten deadlines spread over that time. `scripts/kernel/measure.ts --deadline`:

| Deadline | Stopped after | Late by | During |
|---|---|---|---|
| 107 ms | 112 ms | 5 ms | OCCT's intersection |
| 322 ms | 325 ms | 3 ms | OCCT's intersection |
| 536 ms | 541 ms | 5 ms | OCCT's intersection |
| 751 ms | 757 ms | 6 ms | OCCT's intersection |
| 965 ms | 981 ms | 16 ms | OCCT's intersection |
| 1,180 ms | 1,197 ms | 17 ms | OCCT's intersection |
| 1,395 ms | 1,439 ms | 44 ms | merging faces |
| 1,609 ms | 1,623 ms | 14 ms | naming the faces |
| 1,824 ms | 1,840 ms | 16 ms | naming the edges and corners |
| 2,038 ms | 2,040 ms | 2 ms | naming the edges and corners |

All ten stopped, 14 ms late in the middle and 44 ms at most. After each, a smaller join in the same session gave the same answer as before.
In an earlier run a stop during the merging came 149 ms late: that step is one long call into OCCT, which does not ask.

OCCT asks only inside its own long loops whether to stop, and its boolean does not ask in every phase. At first some stops came
more than a second late or never. The shim therefore checks the clock at the start of every call as well.

## Bodies as bytes

OCCT's binary writer and reader, on the seven bodies that the steps of the recorded session `three-bodies-fillet` made
(`scripts/kernel/measure.ts --bytes`; each time is the median of ten, averaged over the bodies):

| | |
|---|---|
| Size of a body | 4.4 kB on average, 7.8 kB the largest |
| Writing, reading | 0.04 ms, 0.05 ms |
| Faces, edges, corners, measures and surfaces after reading, in the same order and to the last bit | the same for 7 of 7 |
| Written once more, the same bytes | 5 of 7: compare what a body answers, not its bytes |
| The most memory the instance needed | 28.3 MB, no more with ten copies of each body than without |
| All seven held outside | 31.1 kB |
| A plate with 324 holes | 251.8 kB, written in 1.2 ms and read in 1.7 ms |

**Two tests change when every body goes through bytes** and is dropped before anything uses it, so that no two bodies share a part:

- "edits a combine, and needs two bodies" (`tests/ui-booleans.test.ts`): a join lists its faces in another order.
- "touches a face at a height single precision can't hold…" (`tests/ui-basic-solids.test.ts`): a cylinder's angles run from −2π
  to 0 instead of from 0 to 2π.

Both results are the same solid. But the order of faces is what steps refer to, so by the plan's table step KM2's harness has to
carry bodies another way. The nearest one to try: write all bodies of a session that share parts into one stream, as OCCT's writer
keeps shared parts shared inside a stream.

## What it took

| | |
|---|---|
| Agent work, the measuring | about 1 h 10 min, and 4 min of a reviewer (its own report) |
| Agent work, the slice | about 4 h until this report, by one agent, with the reviews, the builds and the tests |
| Until the first body was built by the module | 45 min |
| Until all tests of the set agreed | 1 h 25 min |
| Building OCCT once | 4.5 to 6.5 min on this machine (4,643 files); a sanitizer's up to 11 min |
| Building the module after a change to the Rust code | about 30 s |
| Code | 8,860 lines of Rust and 1,890 of C++, for 4,180 lines of TypeScript; 770 of the Rust are the build tool |

For an estimate of step KM2: the slice's 13 methods hold a quarter of the lines, and booleans and fillets are among them. Lofts, sweeps and
shells rest on parts of OCCT whose record of what became of each face has gaps, which the slice did not meet.

## What the slice does not do

- **Methods outside the slice** are not in `src/kernel/module.ts` at all: calling one is a TypeError. The comparison names each such call.
- **Inside it, four inputs are refused as "not supported yet":** a rule for a fillet's names that does more than put a text before and after a
  name, a body with the walls of a helical or twisted sweep, a taper on two
  sides whose ends lie on one side of the start, and a STEP body made of triangles without surfaces. No test of the set needs them. Their lines
  count as still to translate. *(Since step KM2's solids and reads the second is taken. The third is today's adapter's own
  refusal, in the same words, and was counted here by mistake: [kernel-km2-solids.md](kernel-km2-solids.md).)*
- **A result that is not a finite number** arrives in JavaScript as `null`, because JSON has no word for it. Today's adapter hands on `NaN`. No
  call of the set does either. Step KM1 (the API) should make it a failure.
- **A frame whose directions are not finite numbers** is refused in other words than today's, and `primitive` refuses one whose y direction is broken,
  which today's adapter does not look at.
- **`intersect` with several tools** is refused in the rare case that merging faces breaks the result. A single tool falls back to
  the unmerged result. Today's adapter has the same gap, and the translation keeps it.

## Points of the plan that were unclear

The plan was not changed. Where it needed a reading:

1. **The licences.** `kernel/` says "MIT OR Apache-2.0" (`geom-solidcore`: Apache-2.0 alone), as decided. The root `LICENSE`, `NOTICE` and
   `package.json` still put the whole repository under the Business Source License, and were left alone. Until step KM1 brings them
   together, the repository says two things about `kernel/`.
2. **How inputs stay unchanged.** The rules for the shim ask for OCCT's non-destructive mode, the section on bodies for that mode "or copies".
   Only copies give today's order (above).
3. **"Whatever Emscripten was newest on that day"**: it was not (above). The plan's section on the build can say how the version is
   found.
4. **A line of its own in `licenses/sources.txt`** for the kernel's OCCT: one line serves both (above).
5. **`geom-solidcore`** uses `geom` here, for its points and profiles. The plan has the dependency the other way
   round.
6. **Tessellating a mesh body** is JavaScript's own work in both adapters, so it moved from `src/kernel/replicad.ts` to
   `src/kernel/meshbody.ts`, where both call it. The plan names no change to today's adapter; this one changes no result.
7. **Today's module compressed with gzip** measures 7.21 MB with the settings used here; the plan says 7.19.

## What was installed on the machine

Nothing outside Docker. Left there: the images `emscripten/emsdk:7.0.0`, `nuocad-kernel-toolchain` (two tags) and `alpine`, and the
volume `nuocad-kernel-build` with the built OCCT, which the next build uses. `docker volume rm nuocad-kernel-build` removes it. In it each
checkout has a folder of its own of about 600 MB, which stays when the checkout is deleted. An empty folder
`~/.cache/nuocad-kernel` can go as well.

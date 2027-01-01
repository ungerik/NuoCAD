# NuoCAD's kernel

A Rust interface in front of the libraries NuoCAD computes with, with TypeScript types generated from the Rust ones. The
plan is [docs/plans/2026-12-27-occt-kernel-module.md](../docs/plans/2026-12-27-occt-kernel-module.md). The app
builds its solids and solves its sketches with it. What is here:

- **Solids:** OpenCascade (OCCT) as one WebAssembly module. The API is complete as types
  ([docs/kernel-api.md](../docs/kernel-api.md)). `src/kernel/operations.ts` lists the operations and says what each promises. How each
  was carried over from the TypeScript kernel before it: the first ones
  ([docs/kernel-gate-km0.md](../docs/kernel-gate-km0.md)), those for solids and for reading a body ([docs/kernel-km2-solids.md](../docs/kernel-km2-solids.md)), the rounds and walls
  ([docs/kernel-km2-rounds.md](../docs/kernel-km2-rounds.md)), sweeps, revolves and lofts
  ([docs/kernel-km2-sweeps.md](../docs/kernel-km2-sweeps.md)), those for STEP files, meshes and sections
  ([docs/kernel-km2-exchange-sections.md](../docs/kernel-km2-exchange-sections.md)), and those for surfaces
  ([docs/kernel-km2-surfaces.md](../docs/kernel-km2-surfaces.md)). Where their measured limits are explained:
  ["Where the limits come from"](#where-the-limits-come-from) below.
- **Sketches,** the plan's steps KS1 (sketches in the API) and KS3 (the switch from PlaneGCS): a sketch is solved by a
  request, which upstream solidcraft's Rust sketch solver answers. The app, the package `nuocad` and the desktop app run it.

Each is a WebAssembly file of its own, with one API ("One API, two files" in the plan), so that a crash of the sketch solver
cannot take the solids with it.

| Folder | What it holds |
|---|---|
| `api` | The requests, answers and failures. The TypeScript types in `src/kernel/generated/` are written from it |
| `geom` | Plain arithmetic: points, profiles, curves, meshes and their flat faces, how surfaces bend, samples of walls, chains of edges, coils, twisted sections, mitred corners, sketches laid round a wall, whether a loft crosses itself, the fairing of control points, and the text of a STEP file |
| `geom-solidcore` | Geometry that follows upstream's solidcore, under the Apache License alone: where a taper closes, the pieces of a path in space, bends too tight for a section, how a mesh's triangles are turned, which side a chamfer's first distance runs along, the fill of a closed loop, which side of a face a surface match moves |
| `occt` | The C interface to OCCT (`shim/`, C++), the Rust calls to it, and the patches OCCT is built with |
| `ops` | The operations: names, refusals and checks |
| `wasm` | What JavaScript calls; the other side is `src/kernel/client/` |
| `xtask` | The build tool |
| `sketch` | Answers the sketch requests with upstream's solver, which is fetched by commit |
| `sketch/patches` | NuoCAD's fixes to upstream's solver, one file per issue; not there while there are none ("Fixes to upstream's solver" below) |
| `sketch-curves` | The few curve functions the sketch solver needs of upstream's geometry kernel, in front of upstream's crate without that kernel |
| `wasm-sketch` | The WebAssembly file of the sketch solver, and its clock; the other side is `src/kernel/client/sketch.ts` |
| `build` | What is fetched and built, not in git: the module, and upstream's source with those fixes |

## Building the module for solids

It builds in a container that holds the pinned Rust and Emscripten toolchains (`kernel/Dockerfile`). On the host
you need Docker, Bun, Node and, for the browser-worker check, Chrome (skipped when absent; `CHROME` sets its path). The
first build needs the network once to fetch the container base and OpenCascade:

```
scripts/kernel/container.sh cargo run -p xtask -- occt                 # once, 4.5 to 6.5 min on a fast machine (20 to 26 in CI)
scripts/kernel/dev.sh                                                  # the release module, into kernel/build/module, and the build for tests
bunx vitest run --config scripts/kernel/vitest.config.ts               # its own checks
bun scripts/kernel/compare.ts --second tests/kernel-gate/module.ts     # another build against the one that ships, on the frozen set
bun scripts/kernel/compare.ts --second tests/kernel-gate/module.ts --every-test   # on every test
scripts/kernel/lane-occt.sh                                            # the release lane (crates, checks, comparisons)
scripts/kernel/lane-occt.sh --checked assert|asan|ubsan                # a checked build (also run in CI)
scripts/kernel/lane-occt.sh --checked asan --part checks --shard 1/4   # one of CI's jobs: a part of a lane, and a share of the checks
bun scripts/kernel/symbols.ts <module folder> < stack.txt              # turn a crash's stack into names and source lines
scripts/kernel/module-id.sh                                            # the name of the module these sources make
scripts/kernel/source-archive.sh                                       # what others need to build it again (--rebuild proves it)
scripts/kernel/newest.sh                                               # the same module at OCCT's newest release, and a report
scripts/occt-bump.sh                                                   # moves the pin to OCCT's newest release, checks it, and a report
```

`scripts/test.sh --kernel` runs that lane and the sketch solver's (below). Without `--checked` only the release build, with
the build for tests beside it, is built and checked. The release lane runs the frozen comparison set twice: with unrelated
memory allocated before each call (`--disturb`), and with `NUOCAD_KERNEL_INPUTS=1` through
`tests/kernel-gate/module-through-bytes.ts` to check that no operation changes the bodies it is given
(`module-through-bytes.ts` wraps every method in `METHODS`, so adding `--every-test` checks all operations across the
suite; direct cases sit in `tests/kernel-module/inputs.check.ts`). The three checked builds (assertions, address sanitizer and undefined behaviour
sanitizer) run with `scripts/kernel/lane-occt.sh --checked assert|asan|ubsan` and in CI
(`.github/workflows/kernel-occt.yml`); the builds with assertions and for undefined behaviour also run that unchanged-inputs
comparison on the frozen set. `bun scripts/kernel/symbols.ts <module folder>` reads a crash stack from standard input and turns its
WebAssembly function numbers into names and source lines using the symbols file and source map beside the module.

Build outputs live in the Docker volume `nuocad-kernel-build`. Compiled OCCT libraries are shared by all checkouts, while
each checkout has its own folder `checkout-<hash>` (about 600 MB) that stays in the volume when the checkout is deleted
(`docker volume rm nuocad-kernel-build` removes the whole volume).

## Where the limits come from

The operations were translated from the TypeScript kernel `src/kernel/replicad.ts`, which NuoCAD had up to version 0.21.0,
and give the answers it gave. Many of its limits (how near counts as the same point, how much volume a cut may lose, when
OCCT's answer is thrown away and another way tried) were measured, each on the parts that went wrong before. What each was
measured on is written beside it there, in functions of mostly the same names:

```
git show 839f46ad3:src/kernel/replicad.ts
```

Read that before you change a limit in `ops`, and write what you measure beside the limit here.

## Getting the sketch solver's file

`scripts/kernel/sketch-file.sh` puts it into `kernel/build/sketch`, where the app's build, the package's and the tests take
it from: the file, the list of everything in it with its licences (`LICENCES.txt`), and its name. **The name** is a hash of
the sources it is built from (`--files` lists them), so a checkout knows whether the file it has is its own: after a
change of one of them the tests and builds stop and say to run the script again. It downloads the file from the GitHub
release `sketch-solver-<name>`, and builds it where there is none.

**Publishing** such a release spares those who only work on the rest of NuoCAD the build. It is by hand, from a commit on
`main`, after every merge that changes the file and without asking first (*(Owner, 2026-12-31.)*):
`NUOCAD_SKETCH_PUBLISH=<name> scripts/kernel/sketch-file.sh --publish`. `--pack` makes the same files and uploads nothing. CI needs no release: one job builds the file for the others
(`.github/workflows/sketch-solver.yml`) and keeps it under its name.

## Building the sketch solver

`scripts/kernel/sketch-build.sh` does it. cargo alone is enough, without the container; rustup reads the version from
`rust-toolchain.toml`. `wasm-sketch`,
`sketch` and `sketch-curves` build only after `scripts/kernel/solver-source.sh` has put upstream's source into `build` (about 200 MB to fetch,
750 MB on disk). If `kernel/build/solidcraft` is not a whole git repository, the script refuses it and says to delete the
folder. The three crates are a workspace of their own, so that the other crates build without it. The build writes
`kernel/wasm-sketch/target/plain/wasm32-unknown-unknown/release/nuocad_kernel_wasm_sketch.wasm`.

Upstream's solver asks upstream's geometry kernel, solidcore, for a few things about splines. NuoCAD builds the file without
that kernel, which is 21 crates and three quarters of the file, and has those functions in `sketch-curves`:
`solver-source.sh` points upstream's workspace there. `lane-sketch.sh --solidcore` also builds the file with solidcore (into `target/solidcore`,
12 minutes the first time) and compares the two; run it when the port's pin moves, as upstream's solver may then ask for
another function, which refuses.

```
scripts/kernel/solver-source.sh                             # upstream's source with the fixes, before cargo in wasm-sketch
(cd kernel && cargo run -p xtask -- types)                  # write src/kernel/generated/ after a change to api
scripts/kernel/lane-sketch.sh --build-only                  # fmt, clippy and tests of NuoCAD's crates, and the WebAssembly file
node --import tsx scripts/kernel/sketch/requests.ts         # its answers, failures and crashes
node --import tsx scripts/kernel/sketch/reproduce.ts <file> # a saved failure again
scripts/kernel/lane-sketch.sh                               # all of it, and NuoCAD's tests of sketches
```

The release build has no symbols. A crash says the file and line of the panic in the crates' sources, and its
reproduction file fails the same way in a build with symbols (`strip = "none"` in `wasm-sketch/Cargo.toml`), so none are
kept.

## A sketch request

- **It holds everything its answer depends on.** Nothing is kept between two requests, so a failed request can always be
  saved as a file that fails the same way again (`SketchKernel.reproduction`, written with `writeReproduction` in
  `src/kernel/client/sketch.ts`, which keeps numbers that are none).
- **The last solved state** goes along where a sketch cannot be solved from where it stands (`solved`). NuoCAD replays a
  sketch from its drawing, and upstream's solver starts from the state it solved last.
- **A drag** names the spot where a line was grabbed (`toward.grabbed`).
- **There is no budget and no deadline.** Upstream's solver has none that ends a solve reliably, and a field that does
  nothing would promise one.
- **A failure** names the constraints of the request that are at fault, and carries what was tried. A crash is a failure
  too: `crashed`, not tried again. While a fresh instance starts, a request is refused as `restarting`.

## Fixes to upstream's solver

There are none at this pin. The two there were, a smooth join to a cubic spline and the time a dimension on an offset's copy
takes, came with solidcraft's own fixes ([#43035](https://github.com/tangency-labs/solidcraft/issues/43035),
[#43036](https://github.com/tangency-labs/solidcraft/issues/43036)); `scripts/kernel/sketch/requests.ts` still checks both.

A fix that cannot wait for a pin move goes into `sketch/patches`, one file per issue, with a row here that says what it changes
and when it goes.

`solver-source.sh` applies the patches in the order of their names to the commit that `sketch/Cargo.toml` names. A patch that
upstream has taken, or that does not apply any more, ends the build with its name. The file's name ends up in the debug
record's build (`SketchBuildInfo.solver`).

The script leaves the source with the patches staged in git, and never writes over a change made there by hand. In
`kernel/build/solidcraft`, after the change:

- **A new patch, or one that did not apply:** `git diff` is the whole of it. The patches before it are staged already.
- **A patch that applied and is to be changed:** `git diff HEAD -- <the files it changes>` is the whole of it, as long as no
  other patch changes the same files.

Write that into the file in `sketch/patches`, under a head that says why it is there and when it goes. Then run
`git checkout -- .` there, which takes the change back, and the script, which applies it from the patch.

## Licence

NuoCAD's own code here is under the MIT licence ([LICENSE-MIT](LICENSE-MIT)) or the Apache License 2.0
([LICENSE-APACHE](LICENSE-APACHE)), at your choice, and so are `src/kernel/generated/` and `src/kernel/client/`.
`geom-solidcore` is under the Apache License 2.0 alone. The files in `occt/patches` change OCCT and are under its licence
([README](occt/patches/README.md)). Any in `sketch/patches` change solidcraft's code and hold lines of it, which are under
the same two licences as NuoCAD's. What follows other projects is listed in [ATTRIBUTION.md](../ATTRIBUTION.md); their notices are in [NOTICE](NOTICE).

A module built from this contains OCCT (LGPL 2.1 with Open CASCADE's exception), and its folder has the list of all that is
in it, `LICENCES.txt`. Giving one to others has conditions, which
[docs/kernel-api.md](../docs/kernel-api.md#publishing-a-module) lists with the scripts that meet them.

A file built from `wasm-sketch` contains upstream solidcraft's sketch solver (MIT or Apache-2.0). Only with the feature
`solidcore`, which NuoCAD does not ship, does it contain solidcraft's geometry kernel (Apache-2.0). `LICENCES.txt` beside
the file lists every crate in it with its licence and notices (`scripts/kernel/sketch/licences.mjs`), and goes where the
file goes: into the app's `licences.txt`, the package and each release of the file.

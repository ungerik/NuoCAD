# NuoCAD's kernel

OpenCascade (OCCT) behind a Rust interface, as one WebAssembly module, with TypeScript types generated from the Rust ones.
The plan is [docs/plans/2026-12-27-occt-kernel-module.md](../docs/plans/2026-12-27-occt-kernel-module.md). What is here is
its first step, the gate: 13 of the operations, built to be measured against today's adapter
(`src/kernel/replicad.ts`). The app does not use it. What was measured is in
[docs/kernel-gate-km0.md](../docs/kernel-gate-km0.md).

| Folder | What it holds |
|---|---|
| `api` | The requests, answers and failures. The TypeScript types in `src/kernel/generated/` are written from it |
| `geom` | Plain arithmetic: points, profiles, meshes |
| `geom-solidcore` | Geometry that follows upstream's solidcore, under the Apache License alone |
| `occt` | The C interface to OCCT (`shim/`, C++), the Rust calls to it, and the patches OCCT is built with |
| `ops` | The operations: names, refusals and checks |
| `wasm` | What JavaScript calls; the other side is `src/kernel/client/` |
| `xtask` | The build tool |
| `gate-sketch` | Not part of this workspace: upstream's Rust sketch solver as a test build, for the sketch solver's gate ([docs/kernel-gate-ks0.md](../docs/kernel-gate-ks0.md)) |

Everything builds in a container that holds the pinned Rust and Emscripten toolchains (`kernel/Dockerfile`). On the host
you need Docker, Bun, Node and, for the browser-worker check, Chrome (skipped when absent; `CHROME` sets its path). The
first build needs the network once to fetch the container base and OpenCascade:

```
scripts/kernel/container.sh cargo run -p xtask -- occt                 # once, 4.5 to 6.5 min on a fast machine (20 to 26 in CI)
scripts/kernel/dev.sh                                                  # the release module, into kernel/build/module
bunx vitest run --config scripts/kernel/vitest.config.ts               # its own checks
bun scripts/kernel/compare.ts --second tests/kernel-gate/module.ts     # against today's adapter
scripts/kernel/lane-occt.sh                                            # the release lane (crates, checks, comparisons)
scripts/kernel/lane-occt.sh --checked assert|asan|ubsan                # a checked build (also run in CI)
bun scripts/kernel/symbols.ts <module folder> < stack.txt              # turn a crash's stack into names and source lines
```

`scripts/test.sh --kernel` runs that lane and the sketch solver's. Without `--checked` only the release build is built and
checked. The three checked builds (assertions, address sanitizer and undefined behaviour sanitizer) run with `scripts/kernel/lane-occt.sh --checked assert|asan|ubsan` and in CI
(`.github/workflows/kernel-occt.yml`); the builds with assertions and for undefined behaviour also run the frozen
comparison set. `bun scripts/kernel/symbols.ts <module folder>` reads a crash stack from standard input and turns its
WebAssembly function numbers into names and source lines using the symbols file and source map beside the module.

Build outputs live in the Docker volume `nuocad-kernel-build`. Compiled OCCT libraries are shared by all checkouts, while
each checkout has its own folder `checkout-<hash>` (about 600 MB) that stays in the volume when the checkout is deleted
(`docker volume rm nuocad-kernel-build` removes the whole volume).

## Licence

NuoCAD's own code here is under the MIT licence ([LICENSE-MIT](LICENSE-MIT)) or the Apache License 2.0
([LICENSE-APACHE](LICENSE-APACHE)), at your choice, and so are `src/kernel/generated/` and `src/kernel/client/`.
`geom-solidcore` is under the Apache License 2.0 alone. The files in `occt/patches` change OCCT and are under its licence
([README](occt/patches/README.md)). What follows other projects is listed in [ATTRIBUTION.md](../ATTRIBUTION.md); their notices are in [NOTICE](NOTICE).

A module built from this contains OCCT (LGPL 2.1 with Open CASCADE's exception). None is published yet: giving one to
others has conditions that the plan's step KM1 (the API step, which also brings the module's release) sees to.

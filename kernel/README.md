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

Everything runs in a container that holds the pinned Rust and Emscripten, so only Docker and Bun are needed:

```
scripts/kernel/container.sh cargo run -p xtask -- occt    # once, 7 minutes on 8 cores
scripts/kernel/dev.sh                                     # the module, into kernel/build/module
bunx vitest run --config scripts/kernel/vitest.config.ts  # its own checks
bun scripts/kernel/compare.ts --second tests/kernel-gate/module.ts   # against today's adapter
scripts/test.sh --kernel                                  # all of it, as CI does
```

## Licence

NuoCAD's own code here is under the MIT licence ([LICENSE-MIT](LICENSE-MIT)) or the Apache License 2.0
([LICENSE-APACHE](LICENSE-APACHE)), at your choice, and so are `src/kernel/generated/` and `src/kernel/client/`.
`geom-solidcore` is under the Apache License 2.0 alone. The files in `occt/patches` change OCCT and are under its licence
([README](occt/patches/README.md)). What follows other projects is listed in [ATTRIBUTION.md](../ATTRIBUTION.md); their notices are in [NOTICE](NOTICE).

A module built from this contains OCCT (LGPL 2.1 with Open CASCADE's exception). None is published yet: giving one to
others has conditions that the plan's step KM1 (the API step, which also brings the module's release) sees to.

# NuoCAD's kernel

A Rust interface in front of the libraries NuoCAD computes with, with TypeScript types generated from the Rust ones.
The plan is [docs/plans/2026-12-27-occt-kernel-module.md](../docs/plans/2026-12-27-occt-kernel-module.md). What is here is
its sketch part, step KS1 (sketches in the API): a sketch is solved by a request, which upstream solidcraft's Rust sketch
solver answers. The app does not use it yet and solves with PlaneGCS until step KS3 (the switch to the Rust solver).

| Folder | What it holds |
|---|---|
| `api` | The requests, answers and failures. The TypeScript types in `src/kernel/generated/` are written from it |
| `sketch` | Answers the sketch requests with upstream's solver, which cargo fetches by commit |
| `wasm-sketch` | The WebAssembly file of the sketch solver, and its clock; the other side is `src/kernel/client/sketch.ts` |
| `xtask` | Writes the TypeScript types |

A crash of the sketch solver cannot take the geometry kernel with it: each is a file of its own, with one API ("One API,
two files" in the plan).

cargo alone builds it; rustup reads the version from `rust-toolchain.toml`. The first build of the sketch solver fetches
about 3 GB, as upstream's whole repository is one git dependency. `wasm-sketch` and `sketch` are a workspace of their
own, so that building the other crates fetches none of it.

```
cd kernel && cargo run -p xtask -- types                    # write src/kernel/generated/ after a change to api
scripts/kernel/lane-sketch.sh --build-only                  # the sketch solver's file, with and without upstream's kernel
node --import tsx scripts/kernel/sketch/requests.ts         # its answers, failures and crashes
node --import tsx scripts/kernel/sketch/reproduce.ts <file> # a saved failure again
KS0_MODE=rust bunx vitest run --config scripts/kernel/sketch/vitest.config.ts <test files>  # NuoCAD's tests on it
scripts/test.sh --kernel                                    # all of it, and beside PlaneGCS on every recording
```

## A sketch request

- **It holds everything its answer depends on.** Nothing is kept between two requests, so a failed request can always be
  saved as a file that fails the same way again (`SketchKernel.reproduction`).
- **The last solved state** goes along where a sketch cannot be solved from where it stands (`solved`). NuoCAD replays a
  sketch from its drawing, and upstream's solver starts from the state it solved last.
- **A drag** names the spot where a line was grabbed (`toward.grabbed`).
- **There is no budget and no deadline.** Upstream's solver has none that ends a solve reliably, and a field that does
  nothing would promise one.
- **A failure** names the constraints of the request that are at fault, and carries what was tried. A crash is a failure
  too: `crashed`, not tried again. While a fresh instance starts, a request is refused as `restarting`.

## Licence

NuoCAD's own code here is under the MIT licence ([LICENSE-MIT](LICENSE-MIT)) or the Apache License 2.0
([LICENSE-APACHE](LICENSE-APACHE)), at your choice, and so are `src/kernel/generated/` and `src/kernel/client/`.

A file built from `wasm-sketch` contains upstream solidcraft's sketch solver (MIT or Apache-2.0) and, with the feature
`solidcore`, its geometry kernel (Apache-2.0). None is published: that is step KS3's, with the notices it needs.

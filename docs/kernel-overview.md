# Kernels and solver at a glance

Which kernels and which solver NuoCAD computes with, how they are layered, and what their API looks like. Since step KM3 (the
switch) of [the kernel plan](plans/2026-12-27-occt-kernel-module.md), solids are built by NuoCAD's own kernel module.

## The layers

![The app, AI agents and embedding programs ask the CAD runtime. Its GeometryKernel interface leads to nuocad-kernel.wasm, a Rust kernel over a C++ shim over OpenCascade; its SketchSolver interface leads to nuocad-sketch.wasm, solidcraft's Rust sketch solver.](kernel-layers.svg)

- **Solids and surfaces:** OpenCascade (OCCT) does most of the geometry. NuoCAD's Rust kernel in front of it names faces and
  edges, refuses, checks, and computes what OpenCascade lacks.
- **Sketches:** upstream solidcraft's Rust sketch solver.
- **Meshes:** NuoCAD's own TypeScript.
- **replicad,** the kernel before, can still be chosen until step KM4 (removing replicad). It has an OpenCascade of its own.

A program that embeds NuoCAD can also call the kernel without the runtime: `loadKernel` of `nuocad/kernel` gives it the client
in the picture ([library.md](library.md), "The kernel by itself").

## The API

![A request names its operation in op; its answer is a result with value, history, notices and spent, or a failure. Below, the operations by family and the six kinds of failure.](kernel-api.svg)

Both WebAssembly files take requests of this form. Today's app reaches them through the two TypeScript interfaces of the first
picture; step KM7 (the app on the new API) is to call requests directly.

## Where to read on

| Question | Where |
|---|---|
| The rules of the API: who frees a body, what JSON cannot carry, what each failure means | [kernel-api.md](kernel-api.md) |
| Building the two files, the folders of `kernel/` | [kernel/README.md](../kernel/README.md) |
| What the switch changed: speed, size, memory | [kernel-km3-switch.md](kernel-km3-switch.md) |
| Why OpenCascade and this solver | [rust-kernel-research.md](rust-kernel-research.md), [kernel-gate-ks0.md](kernel-gate-ks0.md) |

The pictures are SVG files written by hand: change their text in an editor. `tests/kernel-overview.test.ts` fails when an
operation, a kind of failure or a folder of `kernel/` is missing in them.

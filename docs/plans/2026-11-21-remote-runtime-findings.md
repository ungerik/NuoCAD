# Findings: the CAD runtime on a server, with the in-browser runtime kept

Written 2026-11-21 from the code at `2197985`. Status: findings only; nothing here is built or
decided. The subject is what it takes to run the CAD runtime (the document, the geometry kernel
and the sketch solver) on a server behind an API, while the runtime in the browser stays a second
supported mode, chosen per deployment. It also covers a native kernel on the server or in a
desktop edition.

**Note for the plan that follows:** whether NuoCAD is open-sourced is decided later. Nothing below
depends on that decision.

## Summary

- The API boundary already exists, at the level of CAD operations: the messages of
  `src/runtime/protocol.ts`. No new abstraction is needed, only a second transport and a host.
- The kernel seam (`GeometryKernel`, `SketchSolver`) is not a usable network boundary.
- The same TypeScript and WASM run under Node or Bun today (the test suite does it), so a server
  runtime needs no port.
- A native sketch solver would gain little: the solver is 6 to 16% of a sketch step. A native
  OpenCascade could gain on solid steps, at the cost of a second kernel adapter.
- Every package in use permits a hosted service; two are LGPL and carry obligations when their
  WASM files are distributed to a browser or a desktop app.

## The boundary that exists

The UI reaches the runtime only through `Request` and `Response` in `src/runtime/protocol.ts`:
`snapshot`, `mutate`, `preview`, `measure`, `log`, `open`, `new` and `replay.*`. The messages are
carried by the `Transport` interface (`src/runtime/client.ts:7`: `postMessage`, `onmessage`,
`onerror`), wrapped in an envelope with a request id. The Web Worker that implements it today is
created in one place, `src/ui/main.tsx:13`. `CadRuntime` (`src/runtime/runtime.ts`) answers every
request with a value and never throws.

The UI imports no kernel and no solver. From `src/ops`, `src/sketch`, `src/kernel` and `src/log`
it imports types, and the code listed under "Code the UI shares with the runtime".

## Why the kernel seam is not the boundary

- `GeometryKernel` (`src/kernel/types.ts`) and `SketchSolver` (`src/sketch/solver.ts`) are
  synchronous, and `PilotCadOps` calls them synchronously. A network hop there makes every
  operation above it asynchronous.
- A `Body` is a pointer into the WASM heap. It cannot cross a process boundary without
  serialising the shape.
- The replay memo holds those bodies and lives with the kernel (`docs/design.md`, "Where the memo
  lives").
- One CAD operation makes many kernel and solver calls (a sketch drag frame makes three solves),
  so the traffic would be several round trips per operation instead of one.

## What a server runtime takes

Sizes are relative agent effort.

| Work | What | Size |
|---|---|---|
| Transport | A WebSocket implementation of `Transport`. Meshes are `Float32Array` and `Uint32Array`, which JSON does not carry, so the wire format needs binary frames (or CBOR, MessagePack). Reconnect and resume: today a dead transport answers every request as `failed` with "reload the page" | S |
| Retry safety | The runtime mints the `operationId` of a UI mutation itself (`runtime.ts`, `operationId()`), so a retried request gets a new one. A lost answer is covered today only by `expectedRevision` (the retry is refused as stale). The client should send the id | S |
| Session host | One `CadRuntime` per open document. `handle()` is synchronous and a rebuild can take long, so each session needs its own worker thread or process; requests of one document must reach the same session. Idle sessions are evicted and rebuilt by replaying the log | M to L |
| Supervision | A watchdog with a time limit per request: OCCT does not return on some degenerate inputs (`MIN_LENGTH_MM` in `src/kernel/types.ts` exists for one). After a WebAssembly trap the old replicad adapter refuses every later build (`refuseIfTrapped`), so the host restarts the session and replays. *(Since 2026-12-30, NuoCAD's own kernel module restarts itself after a trap and rebuilds the design from its log; `TODOS.md` "One document's WebAssembly trap stops every document" is done, and only a hang still needs a watchdog.)* | M |
| Documents by id | `open` and `log` carry the whole log as a string. A server session opens a stored document by id; accounts, quotas and limits on request size come with it | M |
| Two builds | A local build (worker and WASM) and a remote build (WebSocket, no worker, no WASM), switched where the transport is created. A check on the remote build's output that it contains no `src/ops`, no `src/kernel`, no solver adapter and no `.wasm` | S |
| Shared code | See the next section | S |
| Agent access | With the runtime on a server, MCP is a server endpoint. The loopback bridge of `docs/design.md` ("Local MCP in browser and Electron") is needed only when the runtime is in the browser | S |
| Parity test | The recorded sessions (`tests/sessions/`) sent through the WebSocket transport must give the same logs byte for byte as in-process | S |

## Code the UI shares with the runtime

While a sketch tool is out, the UI draws feedback on every pointer move without asking the
runtime. For that it imports functions from the files the runtime uses, so what is previewed is
what lands:

| File | What the UI uses |
|---|---|
| `src/sketch/model.ts` | arc angles, the circle through three points, a curve's points, dimension values, `ORIGIN`, `MODEL_RANGE_MM` |
| `src/sketch/modify.ts` | which piece a trim removes, where an extend ends (`trimPiece`, `trimAlong`, `extendPreview`, `extendEndAt`) |
| `src/sketch/profiles.ts` | which closed region is under the pointer (`profileAtPoint`, `profileByCurves`, `pickKey`) |
| `src/ops/sketchops.ts` | polygon, slot and tangent-arc outlines (`polygonCorners`, `edgePolygon`, `tangentArcCentre`, ...) and input limits |
| `src/project/container.ts`, `src/project/audio.ts` | the project file and voice notes, which stay in the UI in both modes |

All of it is plane geometry in TypeScript. These files import only types from `src/kernel`; none
imports a WASM module, and `modify.ts` receives the solver as a function argument that the UI
never passes. They are ports of solidcraft code (`ATTRIBUTION.md`).

What is left to do is packaging: name these files as the part both sides share, and have the build
check stop anything else from following them into the remote build. One case to fix:
`src/ui/sketch/dims.ts` imports the constant `MODEL_RANGE_MM` from `src/ops/cadops.ts`, which may
pull that file into the UI bundle. Which modules land in the UI bundle today was read from
imports, not from a build.

## Design sections a server runtime changes

- `docs/design.md` "Process topology, revised 2026-10-15": the open UI owns the runtime, and the
  server "does not proxy MCP calls or run the CAD kernel". Runtime placement becomes a choice per
  deployment.
- `docs/design.md` "Local MCP in browser and Electron": the write protocol (the browser proposes
  an entry, the server compares and appends) is simpler when the server runs the runtime, because
  the server is then the only writer.
- `docs/design.md` "Where the memo lives": unchanged; the memo stays with the kernel, on
  whichever side the kernel runs.

## Timings of the WASM kernel and solver

Measured 2026-11-21 under Node 24.22 on an Apple M5 Pro with a throwaway script (not committed).
The script wrapped every kernel and solver method to add up the time inside them and drove
`PilotCadOps` as the tests do. Ranges are the first and a later run in the same process.

| Step | Total | In the kernel or solver | In TypeScript |
|---|---|---|---|
| Load OCCT (22.9 MB WASM) | 87 to 91 ms | | |
| Load planegcs (0.48 MB WASM) | 5 ms | | |
| Extrude a 40 × 30 rectangle with a hole | 5 to 32 ms | 4 to 30 ms | 1 to 3 ms |
| Fillet every edge of that body, 2 mm | 63 to 106 ms | 62 to 105 ms | 1 ms |
| Tessellate the filleted body at 0.01 mm | 40 to 54 ms | 40 to 54 ms | under 1 ms |
| Amend the extrude's distance (rebuilds the fillet) | 65 to 68 ms | 64 to 66 ms | 1 to 2 ms |
| One more rectangle in a sketch of 10 | 4 to 6 ms | 1 to 2 ms | 4 ms |
| One more rectangle in a sketch of 40 | 24 ms | 2 ms | 22 ms |
| One more rectangle in a sketch of 100 | 107 ms | 7 ms | 100 ms |
| One drag frame (`preview` of `sketch.drag`) in a sketch of 10 | 6 to 8 ms | 2 ms | 5 ms |
| One drag frame in a sketch of 40 | 30 ms | 5 ms | 25 ms |
| One drag frame in a sketch of 100 | 130 ms | 21 ms | 109 ms |

What the numbers say:

- **Solid steps are kernel time.** TypeScript adds 1 to 3 ms.
- **Sketch steps are TypeScript time**, and it grows with the sketch: building 100 rectangles
  took 4 s, 40 ms each on average. Every mutation folds and replays the whole log (`TODOS.md`
  "Incremental replay"). The solver is 6 to 16% of a step.
- **The mesh of the filleted box** is 4,848 vertices and 8,340 triangles, 227 KiB before
  compression. A `preview` answer carries the mesh of every body it changed.

## Latency and load

- **Per pointer move:** a sketch drag sends a `preview` on every move
  (`src/ui/sketch/drag.ts`), and a dialog does so while a value is dragged. The store keeps only
  the latest request (`runPreview` in `src/ui/store.ts`), so a slow link lowers the frame rate
  and does not queue up.
- **Per animation frame:** a replay grows an extrude or fillet with one `replay.grow` request per
  frame (`src/ui/replay.ts`), each answered with a mesh.
- **Round trip:** network time is added to the compute times above. Onshape, which runs its
  kernel and solver on servers and sends tessellations to the client, names this as the main
  cost of the design; its patent gives 250 ms for a drag at 125 ms each way.
- **Memory:** each session holds one OCCT instance. The compiled module (22.9 MB) can be shared
  by the workers of a process; the heap of an instance cannot. Heap size per session was not
  measured.
- **Offline:** a remote build does not work without a connection.

## A native kernel

*Note 2026-12-27:* [2026-12-27-occt-kernel-module.md](2026-12-27-occt-kernel-module.md) plans the adapter written
once more, in Rust over OCCT's C++, in a form that serves WebAssembly first and a native build later.

- **On a server, the WASM build is the starting point.** It needs no port, and the same log
  replays to the same result in the browser and on the server because both run the same code.
- **A native sketch solver** removes at most the solver's share of a sketch step (6 to 16%).
  Incremental replay removes far more and helps every mode.
- **A native OpenCascade** could shorten solid steps. Public numbers are anecdotal: forum reports
  put the WASM build at about 2 to 5 times native on booleans. Native also allows threads and a
  heap above the 4 GB of 32-bit WASM.
- **Its cost:** `src/kernel/replicad.ts` leans on replicad, which is JavaScript over the WASM
  bindings, so a native adapter is written again in C++ against OCCT and reached through a Node
  native add-on, built per operating system and CPU. Two adapters must then replay every log
  identically: face and edge roles are numbered in position order, so a difference in the last
  bits of a coordinate can rename them. The recorded sessions are the gate.
- **A threaded WASM build** ships in the package: the loader of `replicad_multi.wasm` references
  `SharedArrayBuffer` and pthreads, the one of `replicad_single.wasm` (in use) does not. It was
  not run.
- **In a desktop (Electron) edition** the renderer runs the same V8 as the browser, so the WASM
  timings above apply. A native kernel there has the cost above, plus signing and shipping the
  libraries.

## Licences of the packages

*(Update 2026-12-20: NuoCAD itself moved from MIT to the Business Source License 1.1 (`LICENSE`). Running or hosting NuoCAD for personal or internal use stays free, but offering it as a hosted service to third parties outside an organization requires a commercial licence.)*

`bun install --frozen-lockfile` installs 89 packages: 71 MIT, 6 Apache-2.0, 3 ISC, 3 BSD-3-Clause,
1 Unlicense, 2 MPL-2.0 and 2 LGPL. None is AGPL.

| Package | Licence | Hosted on a server | Distributed to a browser or desktop app |
|---|---|---|---|
| MIT, Apache-2.0, ISC, BSD and Unlicense packages (React, three, replicad, zustand, fflate, ...) | permissive | allowed | allowed; their notices ship with the app |
| `lightningcss` (2 packages) | MPL-2.0 | build tool, not part of the app | not shipped |
| `replicad-opencascadejs` 1.2.1 (OpenCascade) | LGPL-2.1-only | allowed, no obligation (nothing is distributed) | allowed, with the terms below |
| `@salusoft89/planegcs` 1.3.0 (FreeCAD's PlaneGCS) | LGPL-2.0-or-later | allowed, no obligation | allowed, with the terms below |
| Code ported from solidcraft | MIT (taken under that option) | allowed | allowed; the notice is in `NOTICE` |

When a WASM file of an LGPL library is distributed:

- the licence text and a notice that the library is used ship with the app;
- the library's source is offered, for the exact build shipped;
- the library's `.wasm` file stays separately loaded and replaceable (the browser app bundles
  their JavaScript bindings in the worker and loads separate `.wasm` files; replacing either
  library means installing compatible peer builds and running `bun run build` to regenerate the
  worker and WASM assets together, see `NOTICE`);
- the app's own terms allow a user to modify the library and to debug such modifications
  (LGPL section 6);
- NuoCAD's own code is not covered.

A change to either library itself (for example rebuilding planegcs with a growable heap,
`TODOS.md`) is published under the LGPL.

## Not measured, not verified

- Round-trip latency, heap per session and mesh sizes on designs larger than the box above.
- Which modules land in the UI bundle today (read from imports, not from a build).
- Whether `replicad_multi.wasm` runs under the runtime and what it gains.
- Third-party code compiled into the two WASM files and its licences.
- Where Onshape solves sketches today (its blog names the server for kernel, assembly solving
  and tessellation; the patent describes the trade-off).

## A first step

A spike that answers the open measurements: a Bun or Node WebSocket server that hosts one
`CadRuntime` per connection, the UI built with a WebSocket `Transport`, the recorded sessions
replayed through it for parity, and drag latency, mesh bytes per frame and heap per session
recorded on the example designs.

## Sources

- [How does Onshape really work](https://www.onshape.com/en/blog/how-does-onshape-really-work)
- [Onshape patent US10691844](https://patents.google.com/patent/US10691844)
- [Open CASCADE licence FAQ](https://dev.opencascade.org/resources/faq)
- [Open CASCADE Exception 1.0 (SPDX)](https://spdx.org/licenses/OCCT-exception-1.0.html)
- [OCCT forum: WebAssembly performance degradation](https://dev.opencascade.org/content/webassembly-performance-degradation)
- [OCCT forum: cutting many objects from one](https://dev.opencascade.org/content/what-best-approach-cutting-out-many-objects-one)

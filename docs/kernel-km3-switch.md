# Step KM3: the switch to NuoCAD's own kernel module

*Written before step KM4 (removing replicad, 2026-12-31). The adapter `src/kernel/replicad.ts` and the scripts and tests that
compared with it are gone; `git show 839f46ad3:<path>` shows a file as it was.*

Step KM3 of the [plan for NuoCAD's own kernel module](plans/2026-12-27-occt-kernel-module.md) made that module the kernel that
the app, the desktop app, the package, the MCP server and the tests run on. The module is OpenCascade (OCCT, in C++) behind
NuoCAD's kernel in Rust, one WebAssembly file built from [`kernel/`](../kernel/README.md). Before, they ran on replicad and its
build of OCCT, through the adapter `src/kernel/replicad.ts`. Built on 2026-12-29. This is what changed, what was compared,
and what a user notices.

## What changed

- **The module is the default everywhere.** `src/kernel/load-module.ts` finds and starts its file under Node, in a worker and
  from a built package; `src/runtime/load.ts` uses it.
- **The old kernel can still be chosen until step KM4 (removing replicad),** to tell whether a fault is the new kernel's:
  `?kernel=replicad` in the app's address, `NUOCAD_KERNEL=replicad` for the commands, `scripts/project.ts`, the measuring
  scripts and the desktop app, and `nuocad/replicad` for a program that embeds NuoCAD. The package no longer asks for
  `replicad` and `replicad-opencascadejs`; whoever chooses the old kernel installs them.
- **The package exports the kernel as `nuocad/kernel`** ([library.md](library.md), "The kernel by itself").
- **Tests run on the module.** `KERNEL=today` runs them on the old kernel, and `KERNEL=both` compares the two as before
  ([kernel-gate-km0-measuring.md](kernel-gate-km0-measuring.md)). The tests of the old adapter's inside keep running on it.
- **Bodies are freed when nothing of a design reaches them any more** ("Freeing bodies", below).
- **CI gets the module once per run:** the published one where there is one, and otherwise it builds it and hands it on to the
  other jobs through GitHub's cache, which is not public. A deploy and a release take a published module only, because they
  give it to others, and the LGPL asks for its source archive beside it ([kernel-api.md](kernel-api.md), "Publishing a
  module").

## What was compared

- **Every test ran on the module alone.** Of the 9,845 tests, 33 answered otherwise than on the old kernel when the module was
  complete. Each has a known reason: 27 of them hang on how rounding numbers the rings that a thread cuts out of a wall
  ([kernel-km2-sweeps.md](kernel-km2-sweeps.md)), which gets a rule of its own after this step; in five a STEP file has `0.`
  where replicad's has `-0.`; and in one the colours of an assembly's STEP file came in another order
  ([kernel-km2-exchange-sections.md](kernel-km2-exchange-sections.md)), which the comparison no longer counts. A comparison
  of every call in every test at the end of this step shows the other 32 and nothing else.
- **No recorded session was recorded again** to make it pass.
- **BenchCAD** (parts compared with reference STEP files): all cases pass. The two forms of the worm screw compare their place
  by sample points inside the part now, because the integral over its helical faces is less exact than the tolerance in
  either kernel.
- **Installing and starting:** the release build; the packed package in a folder of its own, type-checked, bundled by a host
  and started under Node, with and without the old kernel's packages; the MCP server started without a window from an
  installation as the agent plugin makes one, where it measured a design; the desktop app, from the checkout with either
  kernel and as a packaged macOS app with the module. Not tried: the packaged desktop app on Windows and Linux, which the
  release workflow builds but does not start.

## What a user notices

Measured on 2026-12-29 on one Apple Silicon Mac, `main` at `99b01fec5` beside this change, one after the other. "Old" is
replicad.

| | Old | New |
|---|---|---|
| The kernel's file as a browser downloads it (Brotli) | 4.85 MB | 5.20 MB (+7%) |
| First visit at 20 Mbit/s: first solid on screen | 3.53 s | 3.55–3.57 s |
| The same: the app answers to clicks | 1.45 s | 1.37–1.38 s |
| First visit at 200 Mbit/s: first solid | 447–466 ms | 433–449 ms |
| Later visits, from the browser's cache: first solid | 212–248 ms | 176–212 ms |
| Opening all 245 demos and recorded sessions, one after another | 38.1 s | 33.6 s (−12%) |
| Opening the components demo | 26.8 ms | 20.4 ms |
| Opening the solid-modeling demo | 336 ms | 209 ms |
| Changing a parameter | 28.2 ms | 24.7 ms |
| Preview of an extrusion among 24 bodies | 5.8 ms | 4.8 ms |
| The kernel's memory after opening all those designs | 516 MB | 100 MB |
| Memory of the whole process after that | 1,247 MB | 789 MB |

Editing a sketch and moving the pointer take as long as before; they don't use this kernel.

**What got slower:**

- **The first visit on a slow line,** by about 25 ms at 20 Mbit/s, as the file is 7% larger.
- **The demo `construction-planes`** opens in 98 ms instead of 80. Its three joins of bodies take 70 ms instead of 49, in the
  part of a join that compares the result with what went in. Of the 160 designs that take over 20 ms, it is one of two that
  are more than 10% slower; 111 are more than 10% faster.
- **The recorded session `sketch-pattern-count-one`** takes 22 to 23 ms instead of 20, in making the triangles for the screen.

Neither was changed here: every change to the kernel's sources makes another module, to be compared and published anew.

## Freeing bodies

The plan wanted to count who holds each body and to free it when the last holder lets go. What was built asks the other way
round. Between two requests, when the kernel holds twice as many bodies as the last look left (and more than 32), or 64 MB more
memory, the runtime walks everything the open design
can still reach (its bodies, what undo and redo keep, the replay's caches) and frees every other body that its requests
made (`tidy` in `src/runtime/runtime.ts`, `src/ops/held.ts`). A count goes wrong when one of the many
holders forgets to let go, or lets go twice. The walk has one place to be right, takes under half a millisecond on every
demo, and is tested by freeing after every step of every recorded session. Bodies that a program makes outside a design are
freed when it asks for it or when JavaScript collects them ([kernel-api.md](kernel-api.md)).

## Left for later

Each is in [`TODOS.md`](../TODOS.md): a fixed order for the colours in an assembly's STEP file, the rings of a thread
numbered from bottom to top, both decided by the owner for after this step, and what the reports of step KM2 (moving the
operations) left. Next is step KM4 (removing replicad).

// The browser app's runtime (worker.ts) on the kernel that NuoCAD's own module replaced: replicad with its build of OCCT.
// The page starts it for `?kernel=replicad` (src/ui/boot.ts), to tell whether a result is the new kernel's doing. It goes
// with replicad, at step KM4 of docs/plans/2026-12-27-occt-kernel-module.md.

import occt from "replicad-opencascadejs/wasm?url";
import { compileWasm } from "../kernel/client/compile.js";
import { initSketchSolver } from "../sketch/load-solver.js";
import { registerBundledExtensions } from "../extensions/index.js";
import { serveLoading } from "./answer.js";

registerBundledExtensions();
const solver = initSketchSolver();
const module = compileWasm(occt);
module.catch(() => undefined); // initReplicadKernel reports it
const kernel = import("../kernel/replicad.js").then((m) => m.initReplicadKernel({ module }));

void serveLoading({ kernel, solver });

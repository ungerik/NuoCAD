// The browser app's UI runtime: a dedicated Web Worker that loads OCCT and the sketch solver once and answers protocol requests,
// so a long rebuild never freezes the page. Vite bundles this file as a module worker and emits the two .wasm files.
//
// It says ready as soon as the sketch solver is there (answer.ts). Everything that belongs to OCCT, its .wasm and the
// code around it (replicad and src/kernel/replicad.ts, a chunk of its own), loads beside that and is waited for only by
// what needs a solid.

import occt from "replicad-opencascadejs/wasm?url";
import { compileWasm } from "../kernel/client/compile.js";
import { initSketchSolver } from "../sketch/load-solver.js";
import { registerBundledExtensions } from "../extensions/index.js";
import { serveLoading } from "./answer.js";
import type { GeometryKernel } from "../kernel/types.js";

registerBundledExtensions();
const solver = initSketchSolver();
// The .wasm is asked for now, not once the chunk that uses it has run: it is by far the largest download.
const module = compileWasm(occt);
module.catch(() => undefined); // initReplicadKernel reports it
const kernel: Promise<GeometryKernel> = import("../kernel/replicad.js").then((m) => m.initReplicadKernel({ module }));

void serveLoading({ kernel, solver });

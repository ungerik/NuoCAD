// The browser app's UI runtime: a dedicated Web Worker that loads the kernel module and the sketch solver once and answers
// protocol requests, so a long rebuild never freezes the page. Vite bundles this file as a module worker and emits the two
// .wasm files.
//
// It says ready as soon as the sketch solver is there (answer.ts). The kernel's .wasm and the code around it
// (src/kernel/load-module.ts, a chunk of its own) load beside that and are waited for only by what needs a solid.

import { compileWasm } from "../kernel/client/compile.js";
import { KERNEL_FILE } from "../kernel/module-file.js";
import { initSketchSolver } from "../sketch/load-solver.js";
import { registerBundledExtensions } from "../extensions/index.js";
import { serveLoading } from "./answer.js";

registerBundledExtensions();
const solver = initSketchSolver();
// The .wasm is asked for now, not once the chunk that uses it has run: it is by far the largest download.
const compiled = compileWasm(KERNEL_FILE);
compiled.catch(() => undefined); // initKernel reports it
const kernel = import("../kernel/load-module.js").then((m) => m.initKernel({ compiled }));

void serveLoading({ kernel, solver });

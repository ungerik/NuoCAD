// The package's worker entry (`nuocad/worker`): what a host's Web Worker module calls to serve the CAD runtime. The package
// holds the two .wasm files it needs, the kernel module's and the sketch solver's, and the host's bundler finds both:
//
//   import { serveRuntime } from "nuocad/worker";
//   void serveRuntime();

export { serveRuntime, type WorkerScope } from "../runtime/serve.js";
// An embedding app registers its extensions in the worker, before it serves the runtime.
export { registerExtension } from "../ops/commands/index.js";
export type { LoadOptions, WasmLocations } from "../runtime/load.js";

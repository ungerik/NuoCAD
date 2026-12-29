// The package's worker entry (`nuocad/worker`): what a host's Web Worker module calls to serve the CAD runtime. The
// host's bundler emits OCCT's .wasm file, whose URL the module passes, and by itself the sketch solver's, which this
// package holds:
//
//   import occt from "replicad-opencascadejs/wasm?url";
//   import { serveRuntime } from "nuocad/worker";
//   void serveRuntime({ occt });

export { serveRuntime, type WorkerScope } from "../runtime/serve.js";
// An embedding app registers its extensions in the worker, before it serves the runtime.
export { registerExtension } from "../ops/commands/index.js";
export type { WasmLocations } from "../runtime/load.js";

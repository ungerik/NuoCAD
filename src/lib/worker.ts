// The package's worker entry (`nuocad/worker`): what a host's Web Worker module calls to serve the CAD runtime. The
// host's bundler emits the two .wasm files of the peer packages and passes their URLs:
//
//   import occt from "replicad-opencascadejs/wasm?url";
//   import planegcs from "@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url";
//   import { serveRuntime } from "nuocad/worker";
//   void serveRuntime({ occt, planegcs });

export { serveRuntime, type WorkerScope } from "../runtime/serve.js";
// An embedding app registers its extensions in the worker, before it serves the runtime.
export { registerExtension } from "../ops/commands/index.js";
export type { WasmLocations } from "../runtime/load.js";

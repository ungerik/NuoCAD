// The package's core entry (`nuocad`): the CAD runtime without a DOM, for a host's worker, a server, a script or a
// test under Node or Bun. Nothing here imports React or the app. docs/library.md says how a host uses it.
//
// The surface is what an embedding app needs today (docs/plans/2026-11-18-extensions-mesh-assemblies.md step E1, the
// packaging step); the step registry and the extension SDK (E2, E3) widen it.

// The runtime: the document, kernel and solver behind one request/response protocol.
export { CadRuntime } from "../runtime/runtime.js";
export { loadCadRuntime, type WasmLocations } from "../runtime/load.js";
export { RuntimeClient, type Transport } from "../runtime/client.js";

// Extensions registered in this process (in a host's worker: before serving the runtime). nuocad/sdk defines them.
export { registerExtension, registeredExtensions } from "../ops/commands/index.js";

// The operations under the runtime, called directly (as tests and agents do).
export { COMMAND_IDS, loadableCommands, loadedParamsError, PilotCadOps, type CadOps, type Meta, type OpResult, type OpsOptions, type State } from "../ops/cadops.js";
export { initReplicadKernel } from "../kernel/replicad.js";
export { initPlanegcsSolver } from "../sketch/planegcs.js";

// Design files: the log (`log.jsonl`) and the project zip (`.nuocad`) around it.
export { LOG_SCHEMA, parseLog, serializeLog, type LogHeader, type LogParse, type LogRefusal, type ParsedLog } from "../log/file.js";
export {
  isZip,
  newProject,
  PROJECT_CODES,
  PROJECT_EXTENSION,
  PROJECT_FORMAT,
  readDesignFile,
  readProject,
  writeProject,
  type DesignRead,
  type Project,
  type ProjectRead,
  type ProjectRefusal,
} from "../project/container.js";

// Types the protocol and the results speak.
export type * from "./sdk.js";

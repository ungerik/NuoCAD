// The package's core entry (`nuocad`): the CAD runtime without a DOM, for a host's worker, a server, a script or a
// test under Node or Bun. Nothing here imports React or the app. docs/library.md says how a host uses it.
//
// The surface is what an embedding app needs today (docs/plans/2026-11-18-extensions-mesh-assemblies.md step E1, the
// packaging step); the step registry and the extension SDK (E2, E3) widen it.

// The runtime: the document, kernel and solver behind one request/response protocol.
export { CadRuntime } from "../runtime/runtime.js";
export { loadCadRuntime, type LoadOptions, type WasmLocations } from "../runtime/load.js";
export { RuntimeClient, type Transport } from "../runtime/client.js";

// Extensions registered in this process (in a host's worker: before serving the runtime). nuocad/sdk defines them.
export { registerExtension, registeredExtensions } from "../ops/commands/index.js";

// The operations under the runtime, called directly (as tests and agents do).
export { COMMAND_IDS, loadableCommands, loadedParamsError, PilotCadOps, type CadOps, type Meta, type OpResult, type OpsOptions, type State } from "../ops/cadops.js";
export { initKernel, type KernelSource } from "../kernel/load-module.js";
export { initSketchSolver } from "../sketch/load-solver.js";

// Design files: the log (`log.jsonl`), logical project tree, ignore rules, screenshots/preview, and the `.nuocad` zip.
export { LOG_SCHEMA, parseLog, serializeLog, type LogHeader, type LogParse, type LogRefusal, type ParsedLog } from "../log/file.js";
export {
  isZip,
  newProject,
  partLevel,
  PREVIEW_FILE,
  PROJECT_CODES,
  PROJECT_EXTENSION,
  PROJECT_FORMAT,
  readDesignFile,
  readProject,
  readZipEntry,
  readZipPreview,
  writeProject,
  ZIP_COMPRESSION_LEVEL,
  type DesignRead,
  type Project,
  type ProjectRead,
  type ProjectRefusal,
} from "../project/container.js";
export { diffEntries, entriesToProject, entryDigests, projectToEntries, type EntriesDiff } from "../project/tree.js";
export { encodeMaxPng, recompressPngMax } from "../project/png.js";
export { createIgnoreMatcher, DEFAULT_IGNORE_PATTERNS, isHiddenSystemPath, NUOCAD_IGNORE_FILE, parseIgnoreFile, type IgnoreMatcher } from "../project/ignore.js";
export {
  addScreenshot,
  applyAutoPreview,
  previewOf,
  removeScreenshot,
  SCREENSHOTS_INDEX,
  SCREENSHOTS_SCHEMA,
  screenshotsOf,
  setAutoPreview,
  setPreviewScreenshot,
  type AddScreenshotInput,
  type AddScreenshotResult,
  type PreviewMode,
  type ProjectScreenshot,
  type ScreenshotCamera,
  type ScreenshotSource,
  type ScreenshotsRead,
} from "../project/screenshots.js";
export * from "../storage/index.js";

// Types the protocol and the results speak.
export type * from "./sdk.js";

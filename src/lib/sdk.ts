// The package's SDK entry (`nuocad/sdk`): what code needs that talks to a NuoCAD runtime without loading one (an
// embedding app's UI, an extension, a remote client): the protocol's types, and how an extension defines its commands,
// with the schema builder NuoCAD's own commands use (step E2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md), so
// an extension's params are checked and described as NuoCAD's are. It loads no kernel and no DOM. Registering the
// extension is the runtime's: `registerExtension` from `nuocad` (or `nuocad/worker`, in the worker that serves it).

export { BUILDER_RESULT, defineCommand, type BuildContext, type CommandDef, type Effects, type ExtensionDef, type GeneratedStep, type ReadContext } from "../ops/registry.js";
export {
  angle,
  array,
  bodyRef,
  coordinate,
  count,
  describe,
  flag,
  integer,
  length,
  literal,
  nullable,
  number,
  openObject,
  object,
  oneOf,
  optional,
  point2,
  point3,
  sketchRef,
  string,
  text,
  toJsonSchema,
  tuple,
  union,
  validate,
  type Infer,
  type ObjectSchema,
  type Schema,
} from "../ops/schema.js";
// A file format an extension reads (decision 71 of that plan): its importer makes the file into a model as it is inserted.
export { ImportError, type FileImporter, type ImportInput, type ImportOutput } from "../formats/importer.js";
export type { GlbMesh, GlbNode, GlbScene } from "../formats/glb.js";
export { linearHex, linearOf, srgbByte, texturesOf, type MeshMaterial, type MeshTexture, type TextureWrap } from "../mesh/paint.js";
export { imageMime } from "../mesh/read/gltfFile.js";
export { beyondAFan } from "../mesh/read/polygon.js";
export { decodeImage, decodeModelImage, resizeTriangle as resizeImage, type Rgba8 } from "../image/decode.js";
export { encodePng } from "../project/png.js";
export { errorText } from "../util/error.js";
export type { BatchStep, OpResult, State } from "../ops/cadops.js";
export type { CommandDescription, CommandSummary, Connect, Pushed } from "../runtime/protocol.js";

export type { BodyView, Envelope, Hello, Mutation, OpCall, PickRef, PreviewSnapshot, ReplayEntry, Request, Response, Snapshot, StepParams } from "../runtime/protocol.js";
export type { ErrorBase, ErrorCode, Result, SideEffects } from "../ops/errors.js";
export type { History } from "../ops/player.js";
export type { DisplayTessellation, Measures, PrintTessellation, Tessellation, TessellationFor, TessellationPurpose, Vec3 } from "../kernel/types.js";
export type { EntityRef, ResolutionChoice } from "../log/document.js";
export type { SketchInspected } from "../sketch/inspect.js";
export type { Transport } from "../runtime/client.js";

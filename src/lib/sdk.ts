// The package's SDK entry (`nuocad/sdk`): types only, for code that talks to a NuoCAD runtime without loading one (an
// embedding app's UI, an extension, a remote client). The registration call for extensions comes with steps E2 and E3
// of docs/plans/2026-11-18-extensions-mesh-assemblies.md (the step registry and the builder contract).

export type { BodyView, Envelope, Hello, Mutation, OpCall, PickRef, PreviewSnapshot, ReplayEntry, Request, Response, Snapshot, StepParams } from "../runtime/protocol.js";
export type { ErrorBase, ErrorCode, Result, SideEffects } from "../ops/errors.js";
export type { History } from "../ops/player.js";
export type { DisplayTessellation, Measures, PrintTessellation, Tessellation, TessellationFor, TessellationPurpose, Vec3 } from "../kernel/types.js";
export type { EntityRef, ResolutionChoice } from "../log/document.js";
export type { SketchInspected } from "../sketch/inspect.js";
export type { Transport } from "../runtime/client.js";

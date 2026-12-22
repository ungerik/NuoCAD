// NuoCAD CAD interface, draft contract (plan D3). Types only: nothing here runs. The catalogue data it is
// derived from is spec/cad-catalogue.generated.ts (from docs/generated/solidcraft-commands.json filtered by
// the ledger scope) and docs/cad-catalogue.overlay.json (effects, tool names, schemas). The pilot in src/
// implements the example path against the same shapes; src/ converges to this file in OP-LAYER.
//
// Rules this file encodes (plan §6.4, §7; gate decisions d1a, d3a, d4a):
// - One namespace per upstream namespace with an in-scope id; method = upstream id camel-cased after
//   the namespace (`sketch.rectangle.two_point` → ops.sketch.rectangleTwoPoint).
// - Every mutation takes Meta { intent, expected_revision (required), operationId }.
// - Results and errors are values; nothing is thrown across the interface or the MCP boundary.
// - Angles are degrees everywhere; lengths are mm; the kernel adapters convert.
// - Entities are (stepId, index, role?); an unresolvable reference is a conflict, never a guess.
// - Every method is also an MCP tool (toolName in the overlay); plus execute, batch, list_commands,
//   get_state, get_history, get_operation outside the catalogue.
//
// Marked DRAFT: the first implementation step may amend it with a dated note (plan §11).

import type { CommandId } from "./cad-catalogue.generated.js";

export type { CommandId, CatalogueEntry, Effects } from "./cad-catalogue.generated.js";

// ---------------------------------------------------------------------------------------------------
// Scalars and references
// ---------------------------------------------------------------------------------------------------

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
/** A value that may be a number or an expression over parameters (`"2*t + 1"`), evaluated by ExpressionEvaluator. */
export type Expr = number | string;
/** Degrees, always. */
export type Degrees = Expr;
/** Millimetres, always. */
export type Millimetres = Expr;

export type PlaneName = "XY" | "XZ" | "YZ";
export interface PlaneFrame {
  readonly origin?: Vec3;
  readonly x_dir: Vec3;
  readonly y_dir: Vec3;
}
/** A flat face of a body built before the sketch: the step that built it and the face's role, or its index (recorded as
 *  its role). Upstream sketch_face.rs; the sketch follows the face when an earlier step moves it. */
export type FaceRef = { readonly step: string; readonly role: string } | { readonly step: string; readonly index: number };
export type PlaneRef = PlaneName | PlaneFrame | { readonly construction: string } | { readonly face: FaceRef };

/** `(stepId, index, role?)`: what an op exposed, addressed by the role the op declared for it. */
export interface EntityRef {
  readonly step: string;
  readonly index?: number;
  readonly role?: string;
}

// ---------------------------------------------------------------------------------------------------
// Meta, results, errors
// ---------------------------------------------------------------------------------------------------

export interface Meta {
  /** The author's sentence for this step (at most 1,000 characters); stored in the log, used to propose conflict resolutions. */
  readonly intent: string;
  /** Optimistic concurrency against `revision` (monotonic), never against `head`. Required. */
  readonly expected_revision: number;
  /** Client-minted idempotency key (at most 200 characters), fresh per logical request (a UUID or ULID). A retry with the
   *  same id and the same request (command, params, intent and expected_revision, in canonical JSON) returns the committed
   *  result and appends nothing; the same id with anything else is BadParams. */
  readonly operationId: string;
}

export type SideEffects = "none" | "committed" | "unknown";

export interface ErrorBase<Code extends ErrorCode = ErrorCode> {
  readonly code: Code;
  readonly what: string;
  readonly fix?: string;
  readonly recovery: string;
  readonly sideEffects: SideEffects;
  readonly context: Readonly<Record<string, unknown>>;
  readonly traceId?: string;
}

export type ErrorCode = "UnknownCommand" | "Disabled" | "BadParams" | "Conflict" | "UnresolvedReference" | "KernelFailed" | "EvaluationFailed" | "Internal" | "Unavailable";

export interface UnknownCommandError extends ErrorBase<"UnknownCommand"> { readonly context: { readonly id: string; readonly nearest: string | null }; readonly sideEffects: "none" }
export interface DisabledError extends ErrorBase<"Disabled"> { readonly context: { readonly id: string; readonly precondition: string; readonly satisfiedBy: string }; readonly sideEffects: "none" }
export interface BadParamsError extends ErrorBase<"BadParams"> { readonly context: { readonly id: string; readonly pointer: string; readonly expected: string; readonly got: unknown; readonly schema?: unknown }; readonly sideEffects: "none" }
/** `changelog` holds the latest 20 entries since the stale revision; `omitted` counts the older ones. */
export interface ConflictError extends ErrorBase<"Conflict"> { readonly context: { readonly expectedRevision: number; readonly currentRevision: number; readonly changelog: readonly HistoryEntry[]; readonly omitted?: number }; readonly sideEffects: "none" }
export interface UnresolvedReferenceError extends ErrorBase<"UnresolvedReference"> { readonly context: { readonly ref: EntityRef; readonly step: string; readonly candidates: readonly string[] }; readonly sideEffects: "none" }
export interface KernelFailedError extends ErrorBase<"KernelFailed"> { readonly context: { readonly operation: string; readonly inputSummary: string; readonly detail: string }; readonly sideEffects: "none"; readonly traceId: string }
export interface EvaluationFailedError extends ErrorBase<"EvaluationFailed"> { readonly context: { readonly stepId: string; readonly command: string; readonly detail: string }; readonly sideEffects: "committed" }
export interface InternalError extends ErrorBase<"Internal"> { readonly context: { readonly correlationId: string; readonly detail: string }; readonly sideEffects: "unknown"; readonly traceId: string }

export type CadError = UnknownCommandError | DisabledError | BadParamsError | ConflictError | UnresolvedReferenceError | KernelFailedError | EvaluationFailedError | InternalError;

export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: CadError };

export type StepStatus = "ok" | "failed" | "conflict" | "skipped" | "retracted";

export interface Conflict {
  readonly conflictKey: string;
  readonly ownerStep: string;
  readonly ref: EntityRef;
  /** The owner's intent, offered as the phrase to resolve with. */
  readonly phrase: string;
  readonly reason: "orphan" | "suspect";
  readonly candidates: readonly string[];
}

/** Shared result of every mutation: upstream's reply fields plus NuoCAD's stamps. */
export interface OpResult {
  readonly revision: number;
  readonly head: number;
  /** The step this entry created or changed. */
  readonly feature: string;
  readonly name?: string;
  readonly created_bodies: readonly string[];
  readonly changed_bodies: readonly string[];
  readonly removed_bodies: readonly string[];
  readonly created?: { readonly points: readonly string[]; readonly curves: readonly string[]; readonly constraints: readonly string[]; readonly dimensions: readonly string[] };
  /** What the step exposes for later references, by role: on every solid.* result, empty when the step did not build. */
  readonly faces?: readonly { readonly index: number; readonly role: string }[];
  readonly edges?: readonly { readonly index: number; readonly role: string }[];
  /** `reason` says why a step is `skipped` (which producer did not build). */
  readonly evaluation: { readonly status: StepStatus; readonly error?: EvaluationFailedError; readonly conflict?: Conflict; readonly sketch?: SolveReport; readonly reason?: string };
  /** Open conflicts and unbuilt steps elsewhere on the path: at most 20, then one line counting the rest. */
  readonly warnings: readonly string[];
  readonly operationId: string;
}

/** A surface body (one with open edges) is not `closed`: it encloses no volume, so `volume_mm3` and `center_of_mass` are
 *  null (upstream inspect.rs measure_sheet). */
export interface Measures {
  readonly closed: boolean;
  readonly volume_mm3: number | null;
  readonly area_mm2: number;
  readonly center_of_mass: Vec3 | null;
  readonly bbox: { readonly min: Vec3; readonly max: Vec3 };
  readonly faces: number;
  readonly edges: number;
}

export interface SolveReport {
  readonly status: "ok" | "failed";
  readonly dof: number;
  readonly redundant: readonly string[];
  readonly conflicting: readonly string[];
  readonly solver: string;
  /** Why a failed solve failed when no constraint conflicts: it would put a pattern copy outside the ±1,000,000 mm
   *  modelling range. An edit whose solve fails so is refused, since every later solve of the sketch would fail too. */
  readonly reason?: string;
}

// ---------------------------------------------------------------------------------------------------
// State and history
// ---------------------------------------------------------------------------------------------------

export interface StepState {
  readonly stepId: string;
  readonly command: CommandId | string;
  readonly intent: string;
  readonly status: StepStatus;
  readonly error?: string;
  readonly conflict?: Conflict;
  readonly bodyName?: string;
}

export interface State {
  readonly revision: number;
  readonly head: number;
  readonly steps: readonly StepState[];
  readonly bodies: readonly { readonly name: string; readonly step: string; readonly measures: Measures }[];
  readonly conflicts: readonly Conflict[];
  readonly activeSketch: string | null;
}

export type HistoryEntry =
  | { readonly revision: number; readonly kind: "op"; readonly stepId: string; readonly command: string; readonly intent: string }
  | { readonly revision: number; readonly kind: "amend" | "retract"; readonly stepId: string; readonly intent: string }
  | { readonly revision: number; readonly kind: "resolution"; readonly conflictKey: string; readonly intent: string }
  | { readonly revision: number; readonly kind: "head"; readonly to: number; readonly intent: string };

export type OperationStatus =
  | { readonly status: "pending" }
  /** `result` is absent once it is too old to keep (the pilot keeps the latest 1,000); the revision stays known. */
  | { readonly status: "committed"; readonly revision: number; readonly result?: OpResult }
  | { readonly status: "rejected"; readonly error: CadError }
  | { readonly status: "unknown" };

export type ResolutionChoice = { readonly rebind: EntityRef } | { readonly retract: true };

// ---------------------------------------------------------------------------------------------------
// Batch
// ---------------------------------------------------------------------------------------------------

/** A symbolic reference to an earlier step's result inside one batch: `{"$ref": "#/steps/2/result/feature"}`.
 *  Forward references are rejected at validation. */
export interface BatchRef {
  readonly $ref: `#/steps/${number}/result/${string}`;
}

export interface BatchStep {
  readonly command: CommandId;
  readonly params: Readonly<Record<string, unknown | BatchRef>>;
  readonly intent: string;
}

export interface BatchParams {
  readonly steps: readonly BatchStep[];
  /** One key for the whole batch; the batch is one entry boundary. */
  readonly operationId: string;
  readonly expected_revision: number;
}

export interface BatchResult {
  readonly revision: number;
  readonly head: number;
  readonly results: readonly OpResult[];
}

/** Any step failure, evaluation failures included, aborts the batch: nothing is published, revision unchanged. */
export interface BatchFailedError extends ErrorBase<"EvaluationFailed" | "BadParams" | "UnresolvedReference" | "KernelFailed"> {
  readonly context: { readonly failed: { readonly index: number; readonly command: string }; readonly completed: number; readonly rolled_back: true };
  readonly sideEffects: "none";
}

// ---------------------------------------------------------------------------------------------------
// Typed methods for the example path; every other in-scope id goes through execute()
// ---------------------------------------------------------------------------------------------------

/** `flip` turns the plane over (upstream flip_param): `true` about the plane's y axis when it points upward, else its x axis; or `"x"` / `"y"`;
 *  recorded as the axis it took. Refused on a face, which already faces out of the material. `project_edges` (default
 *  false) brings the outline of the face in, as a sketch.project step of its own in the same undo step. */
export interface SketchCreateParams { readonly plane: PlaneRef; readonly name?: string; readonly flip?: boolean | "x" | "y"; readonly project_edges?: boolean }
export interface SketchRectangleTwoPointParams { readonly p0: Vec2; readonly p1: Vec2; readonly sketch?: string }
export interface SketchFinishParams { readonly sketch?: string }
/** `distance` with `extent: "symmetric"` is the total thickness, split evenly about the sketch plane (upstream's
 *  `total_distance`; until 2026-10-20 the pilot read it per side). */
/** `profiles`: all (the default), or picks by index into the sketch's profile list, by the curves of a profile's outer
 *  loop (a curve cut into pieces names its pieces), or by a point inside the profile (the innermost one whose material
 *  holds it; the pick for one of two regions bounded by the same curves). */
export interface SolidExtrudeParams { readonly distance: Millimetres; readonly extent?: "distance" | "symmetric"; readonly direction?: "positive" | "negative"; readonly profiles?: "all" | readonly (number | { readonly curves: readonly string[] } | { readonly point: readonly [number, number] })[]; readonly sketch?: string; readonly name?: string }
/** `edges`: each edge once (a role and an index naming one edge count as a repeat), at most 1,000 references. */
export interface SolidFilletParams { readonly edges: readonly EntityRef[] | { readonly all: string }; readonly radius: Millimetres }
/** count_only answers body_count alone; limit (at least 1) and offset (at least 0) page the bodies (upstream 711a833fe1). */
export interface InspectMeasureParams { readonly body?: string; readonly count_only?: boolean; readonly limit?: number; readonly offset?: number }
export interface ParametersChangeParams { readonly name?: string; readonly expression?: Expr; readonly value?: Expr; readonly unit?: "mm" | "deg" | "" | "text"; readonly comment?: string; readonly favorite?: boolean; readonly new_name?: string; readonly delete?: string; readonly changes?: Readonly<Record<string, Expr>> }

/** Params of a typed method, else an open object (its contract is the overlay's paramsSchema, once authored). */
export type ParamsOf<Id extends CommandId> =
  Id extends "sketch.create" ? SketchCreateParams :
  Id extends "sketch.rectangle.two_point" ? SketchRectangleTwoPointParams :
  Id extends "sketch.finish" ? SketchFinishParams :
  Id extends "solid.extrude" ? SolidExtrudeParams :
  Id extends "solid.fillet" ? SolidFilletParams :
  Id extends "inspect.measure" ? InspectMeasureParams :
  Id extends "parameters.change" ? ParametersChangeParams :
  Readonly<Record<string, unknown>>;

type Mutation<P> = (params: P, meta: Meta) => Result<OpResult>;

/** Generic access for a namespace: typed where a method is authored, open otherwise. */
export type NamespaceOps<Ns extends string> = {
  readonly execute: <Id extends Extract<CommandId, `${Ns}.${string}`>>(id: Id, params: ParamsOf<Id>, meta: Meta) => Result<OpResult>;
};

export interface SketchOps extends NamespaceOps<"sketch"> {
  readonly create: Mutation<SketchCreateParams>;
  readonly rectangleTwoPoint: Mutation<SketchRectangleTwoPointParams>;
  readonly finish: Mutation<SketchFinishParams>;
}
export interface SolidOps extends NamespaceOps<"solid"> {
  readonly extrude: Mutation<SolidExtrudeParams>;
  readonly fillet: Mutation<SolidFilletParams>;
}
export interface InspectOps extends NamespaceOps<"inspect"> {
  readonly measure: {
    (params: InspectMeasureParams & { readonly count_only: true }): Result<{ readonly body_count: number }>;
    /** body_count: all matching bodies; offset and truncated come with limit or offset. */
    (params: InspectMeasureParams & { readonly count_only?: false }): Result<{ readonly body_count: number; readonly bodies: readonly { readonly name: string; readonly measures: Measures }[]; readonly offset?: number; readonly truncated?: boolean }>;
    /** A flag known only at run time: bodies comes only when it is false. */
    (params: InspectMeasureParams): Result<{ readonly body_count: number; readonly bodies?: readonly { readonly name: string; readonly measures: Measures }[]; readonly offset?: number; readonly truncated?: boolean }>;
  };
}
/** The 13 changes are each one step of the log; the reads are registry commands (src/ops/commands/parameters.ts). Other
 *  keys of each change are in the overlay's paramsSchema. */
export interface ParametersOps extends NamespaceOps<"parameters"> {
  readonly add: Mutation<Readonly<Record<string, unknown>>>;
  readonly change: Mutation<ParametersChangeParams>;
  readonly rename: Mutation<{ readonly name: string; readonly new_name: string }>;
  readonly delete: Mutation<{ readonly name: string }>;
  /** The design worked out with other expressions on a copy of the log, written nowhere (replay with values from outside). */
  readonly preview: (changes: Readonly<Record<string, Expr>>) => Result<unknown>;
}
export type FaceOps = NamespaceOps<"face">;
export type ConstructOps = NamespaceOps<"construct">;
export type ExprOps = NamespaceOps<"expr">;
export type TimelineOps = NamespaceOps<"timeline">;
export type ModelOps = NamespaceOps<"model">;
export type FileOps = NamespaceOps<"file">;
export type DocOps = NamespaceOps<"doc">;
export type EditOps = NamespaceOps<"edit">;
export type ViewOps = NamespaceOps<"view">;
export type BodyOps = NamespaceOps<"body">;
export type DocumentOps = NamespaceOps<"document">;
export type EngineOps = NamespaceOps<"engine">;
export type SurfaceOps = NamespaceOps<"surface">;
export type SelectOps = NamespaceOps<"select">;
export type SelectionOps = NamespaceOps<"selection">;
export type BrowserOps = NamespaceOps<"browser">;
export type ComponentOps = NamespaceOps<"component">;
export type OccurrenceOps = NamespaceOps<"occurrence">;
export type MaterialOps = NamespaceOps<"material">;
export type MeshOps = NamespaceOps<"mesh">;
export type CanvasOps = NamespaceOps<"canvas">;

export interface CadOps {
  readonly sketch: SketchOps;
  readonly solid: SolidOps;
  readonly face: FaceOps;
  readonly construct: ConstructOps;
  readonly parameters: ParametersOps;
  readonly expr: ExprOps;
  readonly timeline: TimelineOps;
  readonly inspect: InspectOps;
  readonly model: ModelOps;
  readonly file: FileOps;
  readonly doc: DocOps;
  readonly edit: EditOps;
  readonly view: ViewOps;
  readonly body: BodyOps;
  readonly document: DocumentOps;
  readonly engine: EngineOps;
  readonly surface: SurfaceOps;
  readonly select: SelectOps;
  readonly selection: SelectionOps;
  readonly browser: BrowserOps;
  readonly component: ComponentOps;
  readonly occurrence: OccurrenceOps;
  readonly material: MaterialOps;
  readonly mesh: MeshOps;
  readonly canvas: CanvasOps;

  /** The long tail: any in-scope id, validated against the overlay's paramsSchema. */
  execute<Id extends CommandId>(id: Id, params: ParamsOf<Id>, meta: Meta): Result<OpResult>;
  /** All-or-nothing: batchable commands only, evaluated in isolation, published at one boundary. */
  batch(params: BatchParams): Result<BatchResult>;

  /** Sets the given keys on the step's params; a key set to null is removed. Checked like the typed call on the merged params. */
  amend(stepId: string, params: Readonly<Record<string, unknown>>, meta: Meta): Result<OpResult>;
  retract(stepId: string, meta: Meta): Result<OpResult>;
  resolve(conflictKey: string, choice: ResolutionChoice, meta: Meta): Result<OpResult>;

  getState(): State;
  getHistory(since?: number): readonly HistoryEntry[];
  getOperation(operationId: string): OperationStatus;
  listCommands(): readonly { readonly id: CommandId; readonly method: string; readonly toolName: string }[];
}

// ---------------------------------------------------------------------------------------------------
// Seams
// ---------------------------------------------------------------------------------------------------

/** Opaque; only an adapter knows what is inside. */
export interface Body { readonly __brand: "Body" }

export interface Frame { readonly origin: Vec3; readonly xDir: Vec3; readonly yDir: Vec3; readonly normal: Vec3 }
export interface Topology {
  readonly faces: readonly { readonly index: number; readonly role: string; readonly center: Vec3; readonly normal: Vec3 }[];
  readonly edges: readonly { readonly index: number; readonly role: string; readonly midpoint: Vec3 }[];
}
/** `symmetric`: `distance` is the total thickness, split evenly about the sketch plane. */
export type Extent =
  | { readonly type: "distance"; readonly distance: number; readonly direction: "positive" | "negative" }
  | { readonly type: "symmetric"; readonly distance: number }
  | { readonly type: "to"; readonly target: Vec3; readonly offset?: number }
  | { readonly type: "through_all" };
export interface Profile { readonly loops: readonly { readonly points: readonly Vec2[]; readonly curveIds: readonly string[] }[] }
export type BooleanOp = "join" | "cut" | "intersect";

/** Every kernel method takes and returns degrees and mm; adapters convert to the kernel's radians. */
export interface GeometryKernel {
  extrude(profile: Profile, frame: Frame, extent: Extent, taperDeg?: number): { body: Body; topology: Topology };
  revolve(profile: Profile, frame: Frame, axis: { origin: Vec3; direction: Vec3 }, angleDeg: number): { body: Body; topology: Topology };
  loft(sections: readonly { profile: Profile; frame: Frame }[], ruled: boolean): { body: Body; topology: Topology };
  sweep(profile: Profile, frame: Frame, path: readonly Vec3[]): { body: Body; topology: Topology };
  primitive(kind: "box" | "cylinder" | "sphere" | "torus", params: Readonly<Record<string, number>>, frame: Frame): { body: Body; topology: Topology };
  boolean(a: Body, b: Body, op: BooleanOp): Body | null;
  fillet(body: Body, edgeMidpoints: readonly Vec3[] | "all", radius: number): Body;
  chamfer(body: Body, edgeMidpoints: readonly Vec3[], distance: number, distance2?: number): Body;
  shell(body: Body, openFaceCenters: readonly Vec3[], thickness: number): Body;
  draft(body: Body, faceCenters: readonly Vec3[], neutralPlane: Frame, angleDeg: number): Body;
  offsetFaces(body: Body, faceCenters: readonly Vec3[], distance: number): Body;
  split(body: Body, plane: Frame): readonly Body[];
  transform(body: Body, matrix: readonly number[]): Body;
  section(body: Body, plane: Frame): readonly { readonly points: readonly Vec3[] }[];
  measure(body: Body): Measures;
  /** `display`: triangles with normals and edge lines for the viewport; `print`: one closed mesh, refused unless
   *  closed (src/kernel/types.ts TessellationPurpose, step M1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md). */
  tessellate(body: Body, purpose: "display" | "print", tolerance?: number): { readonly purpose: "display" | "print"; readonly positions: Float32Array; readonly indices: Uint32Array };
  topology(body: Body): Topology;
}

export interface SketchSolver {
  solve(model: unknown): SolveReport;
  /** Continuation after one dimension changed: keeps the branch the user is on (upstream `solve_after_value_edit`). */
  solveAfterValueEdit(model: unknown, dimensionId: string): SolveReport;
}

export interface ExpressionEvaluator {
  /** Evaluates an expression over the design's parameters; units are mm and degrees. */
  evaluate(expr: Expr, parameters: Readonly<Record<string, number>>): Result<{ readonly value: number; readonly unit: "mm" | "deg" | "" }>;
  /** Parameters an expression references, for the memo's input set. */
  references(expr: Expr): readonly string[];
}

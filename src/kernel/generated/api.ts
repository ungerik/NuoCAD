// Written by `cargo run -p xtask -- types` from the crate kernel/api. Do not edit.
// SPDX-License-Identifier: MIT OR Apache-2.0
/* eslint-disable */

/**
 * What the kernel says is at fault, with the parts it names.
 */
export type Alert = { code: string, parts: ReadonlyArray<string>, };

export type AllEdges = "all";

/**
 * By `op`, the type of the answer's value. For TypeScript, whose client picks the type by the request.
 */
export type Answers = { primitive: Built, extrude: Built, boolean: BooleanResult, fillet: Built, tessellate: Tessellation, measure: Measures, topology: Topology, faceSurfaces: ReadonlyArray<FaceSurface>, meets: boolean, transform: BodyId, facesShare: Facing | null, faceStays: boolean, readStep: StepRead, writeBody: Bytes, readBody: BodyId, fail: boolean, };

/**
 * A body of a session. A session gives each id out once, so a late release never frees another body.
 */
export type BodyId = { session: number, 
/**
 * Below 2^53, so that JavaScript's numbers hold it exactly.
 */
serial: number, };

export type BooleanOperation = "join" | "cut" | "intersect";

/**
 * What a boolean leaves: no body where nothing is left.
 */
export type BooleanResult = { body: BodyId | null, 
/**
 * Each face under the name of the operand's face it came from.
 */
topology: Topology, 
/**
 * The solids in it.
 */
pieces: number, };

export type Bounds = { min: readonly [number, number, number], max: readonly [number, number, number], };

/**
 * How long a request may take, from the start of the call.
 */
export type Budget = { 
/**
 * OCCT is asked to stop then. It looks only at some points of a boolean, a meshing and a STEP read.
 */
deadlineMs?: number, };

/**
 * What this module was built from.
 */
export type BuildInfo = { 
/**
 * A hash over everything the module was built from.
 */
id: string, occt: string, kernel: string, rust: string, emscripten: string, flags: string, };

/**
 * A new body and its named parts.
 */
export type Built = { body: BodyId, topology: Topology, };

/**
 *A file's bytes.
 */
export type Bytes = Uint8Array;

/**
 * For developers and agents. No sentence depends on it.
 */
export type DebugRecord = { 
/**
 * The call into the C++ side that failed.
 */
call: FailedCall | null, 
/**
 * The panic that was caught.
 */
panic: Panic | null, stages: ReadonlyArray<StageTime>, 
/**
 * Every way that was tried, with what came of it.
 */
attempts: ReadonlyArray<Tried>, 
/**
 * Every check, with its result.
 */
checks: ReadonlyArray<Tried>, 
/**
 * What OCCT wrote to its messenger.
 */
messages: ReadonlyArray<string>, memoryBytes: number, 
/**
 * How many bodies the session holds. None where the instance has ended and cannot be asked.
 */
liveBodies: number | null, build: string, };

export type Direction = "positive" | "negative";

/**
 * What an operation made, where it came from and what it took.
 */
export type Done<T> = { value: T, history: History, 
/**
 * What was built with a reservation.
 */
notices: ReadonlyArray<Notice>, spent: Spent, };

/**
 * An edge of a body, named by the faces it joins.
 */
export type EdgeInfo = { index: number, role: string, of?: string, midpoint: readonly [number, number, number], };

/**
 * Edges by their midpoints, or every edge.
 */
export type EdgePick = AllEdges | ReadonlyArray<readonly [number, number, number]>;

/**
 * The points of one edge in `lines`, in the body's order of edges.
 */
export type EdgeRange = { start: number, count: number, midpoint: readonly [number, number, number], };

/**
 * How far a profile is extruded along its frame's normal.
 */
export type Extent = { "type": "distance", distance: number, direction: Direction, } | { "type": "symmetric", distance: number, } | { "type": "span", low: number, high: number, taper?: readonly [number, number], firstBelow?: boolean, };

/**
 * A face of a body with its name.
 */
export type FaceInfo = { 
/**
 * Its place in the body's order of faces.
 */
index: number, role: string, 
/**
 * The name it had before this operation numbered it among others of that name, or before a fillet named a piece
 * after the faces it ends at.
 */
of?: string, 
/**
 * The other faces a boolean merged into this one, by their names before it.
 */
also?: ReadonlyArray<string>, 
/**
 * Another face of this name was of more than one of the bodies this one is made of.
 */
mixed?: true, center: readonly [number, number, number], normal: readonly [number, number, number], };

export type FaceOrigin = { 
/**
 * The face of what was made.
 */
face: number, 
/**
 * The input body, counted from 0 in the order of the request.
 */
input: number, 
/**
 * The input's face.
 */
from: number, };

/**
 * The indices of one face's triangles, in the body's order of faces.
 */
export type FaceRange = { start: number, count: number, center: readonly [number, number, number], };

/**
 * The surface a face lies on.
 */
export type FaceSurface = { "kind": "plane", origin: readonly [number, number, number], normal: readonly [number, number, number], } | { "kind": "cylinder", origin: readonly [number, number, number], axis: readonly [number, number, number], radius: number, 
/**
 * Whether it bulges out of the material.
 */
convex: boolean, 
/**
 * From where to where along the axis the face reaches, from `origin`.
 */
along: readonly [number, number], xDir: readonly [number, number, number], 
/**
 * From where to where it reaches round the axis, in radians from `xDir`.
 */
angles: readonly [number, number], fullTurn: boolean, 
/**
 * Whether it is a rectangle in angle and height.
 */
rectangular: boolean, 
/**
 * Points along each of its holes.
 */
holes: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>>, } | { "kind": "other", type: string, marks: ReadonlyArray<readonly [number, number, number]>, sizes: ReadonlyArray<number>, };

export type Facing = "same" | "opposite";

export type FailHow = "panic" | "panicHalfway" | "trap";

export type FailedCall = { function: string, step: string, exception: string, message: string, };

/**
 * A failure as a value: the sentence NuoCAD shows, and apart from it what a developer or an agent needs.
 */
export type Failure = { 
/**
 * What failed: the request's `op`, or a basic solid's kind.
 */
operation: string, kind: FailureKind, 
/**
 * The sentence a user reads.
 */
detail: string, 
/**
 * What it was given, in short.
 */
input: string, debug: DebugRecord, };

export type FailureKind = { "type": "refused", refusal: Refusal, } | { "type": "notBuilt", alerts: ReadonlyArray<Alert>, } | { "type": "stopped", stage: string, afterMs: number, } | { "type": "crashed", retried: boolean, } | { "type": "outOfMemory" } | { "type": "internal", unusable: boolean, };

/**
 * How a fillet names its faces: the names of the body it rounds, and the rule for a face that a round made.
 */
export type FilletNames = { topology: Topology, blend: NameRule, };

/**
 *Numbers of 32 bits, which JavaScript gets as an array it owns.
 */
export type Floats = Float32Array;

/**
 * A plane with its axes: `xDir`, `yDir` and `normal` are unit vectors square to each other.
 */
export type Frame = { origin: readonly [number, number, number], xDir: readonly [number, number, number], yDir: readonly [number, number, number], normal: readonly [number, number, number], };

/**
 * Where the parts of what was made came from.
 */
export type History = { generated: Known, modified: Known, deleted: Known, 
/**
 * The faces that came from a face of an input. One that is not listed is new.
 */
faces: ReadonlyArray<FaceOrigin>, };

/**
 *Indices, which JavaScript gets as an array it owns.
 */
export type Indices = Uint32Array;

/**
 * How much is known of where parts came from.
 */
export type Known = "exact" | "inferred" | "unknown";

/**
 * A body's measures. A surface body encloses nothing: its volume and centre are null.
 */
export type Measures = { closed: boolean, volume_mm3: number | null, area_mm2: number, center_of_mass: readonly [number, number, number] | null, bbox: Bounds, faces: number, edges: number, };

/**
 * A naming rule as data: the name of what was replaced, between two texts.
 */
export type NameRule = { before: string, after: string, };

export type Notice = { code: string, detail: string, };

export type Panic = { message: string, place: string, };

export type PickedFaces = { body: BodyId, faces: ReadonlyArray<number>, };

/**
 * A basic solid by its sizes: a box's along the frame's x, y and normal.
 */
export type PrimitiveSolid = { "kind": "box", size: readonly [number, number, number], } | { "kind": "cylinder", radius: number, height: number, } | { "kind": "sphere", radius: number, } | { "kind": "torus", major: number, minor: number, };

/**
 * A closed region: an outer loop and the loops of its holes.
 */
export type Profile = { outer: ProfileLoop, holes: ReadonlyArray<ProfileLoop>, 
/**
 * Enclosed area in mm², the holes taken away.
 */
area: number, };

/**
 * A closed loop: its segments end to end, or a circle alone.
 */
export type ProfileLoop = { segments: ReadonlyArray<ProfileSegment>, };

/**
 * A piece of a profile's outline in the frame's coordinates; `curveId` names the sketch curve it came from.
 */
export type ProfileSegment = { "kind": "line", from: readonly [number, number], to: readonly [number, number], curveId: string, } | { "kind": "arc", from: readonly [number, number], to: readonly [number, number], center: readonly [number, number], mid: readonly [number, number], ccw: boolean, curveId: string, } | { "kind": "circle", center: readonly [number, number], r: number, curveId: string, cw?: boolean, } | { "kind": "bezier", from: readonly [number, number], to: readonly [number, number], pieces: ReadonlyArray<ReadonlyArray<readonly [number, number]>>, weights?: ReadonlyArray<ReadonlyArray<number>>, curveId: string, };

export type Purpose = "display" | "print";

export type Refusal = "input" | "unsupported" | "missing" | "request" | "restarting";

/**
 * One operation, told by its `op`.
 */
export type Request = { "op": "primitive", solid: PrimitiveSolid, frame: Frame, } | { "op": "extrude", profiles: ReadonlyArray<Profile>, frame: Frame, extent: Extent, } | { "op": "boolean", operation: BooleanOperation, target: RoledBody, tools: ReadonlyArray<RoledBody>, } | { "op": "fillet", body: BodyId, edges: EdgePick, radius: number, 
/**
 * How the faces are named; the body's own numbered names where it is left out.
 */
names?: FilletNames, 
/**
 * Per picked edge the earlier body its midpoint was read from, null for the body itself.
 */
namedOn?: ReadonlyArray<BodyId | null>, } | { "op": "tessellate", body: BodyId, purpose: Purpose, tolerance: number, } | { "op": "measure", body: BodyId, } | { "op": "topology", body: BodyId, } | { "op": "faceSurfaces", body: BodyId, } | { "op": "meets", a: BodyId, b: BodyId, } | { "op": "transform", body: BodyId, matrix: ReadonlyArray<number>, } | { "op": "facesShare", a: BodyId, face: number, b: BodyId, other: number, } | { "op": "faceStays", a: BodyId, face: number, b: BodyId, other: number, between: ReadonlyArray<PickedFaces>, } | { "op": "readStep", file: Bytes, up: StepUp, frame: StepFrame, } | { "op": "writeBody", body: BodyId, } | { "op": "readBody", file: Bytes, } | { "op": "fail", how: FailHow, };

/**
 * A body and the name of each of its faces, in its order of faces.
 */
export type RoledBody = { body: BodyId, faceRoles: ReadonlyArray<string>, };

/**
 * What an operation took.
 */
export type Spent = { ms: number, stages: ReadonlyArray<StageTime>, 
/**
 * How often the kernel looked at the deadline; 0 where it could not have stopped. Null without a deadline.
 */
asked: number | null, };

export type StageTime = { stage: string, ms: number, };

/**
 * Where a file's bodies are left: where the file places them, or each in its own part's frame.
 */
export type StepFrame = "file" | "part";

/**
 * The bodies of a STEP file: its solids, then the shells that lie in none.
 */
export type StepRead = { shapes: ReadonlyArray<StepShape>, 
/**
 * Faces and edges that lie in no body.
 */
leftOut: number, };

export type StepShape = { body: BodyId, topology: Topology, solid: boolean, 
/**
 * Whether the checker finds nothing wrong with it.
 */
valid: boolean, 
/**
 * The number (`#n`) of the entity it came from.
 */
entity: number | null, 
/**
 * Where the file places it, as three rows of four; null where it is left as it is.
 */
location: ReadonlyArray<number> | null, };

/**
 * The axis that points up in a file.
 */
export type StepUp = "z" | "y";

/**
 * A body's triangles.
 */
export type Tessellation = { "purpose": "display", 
/**
 * x, y and z per point.
 */
positions: Floats, normals: Floats, 
/**
 * Three points per triangle, counter-clockwise seen from outside.
 */
indices: Indices, faces: ReadonlyArray<FaceRange>, 
/**
 * Edges as pairs of points.
 */
lines: Floats, edges: ReadonlyArray<EdgeRange>, } | { "purpose": "print", positions: Floats, indices: Indices, faces: ReadonlyArray<FaceRange>, };

/**
 * The named parts of a body, each list in the order the API defines: faces as the body holds them, edges and corners by
 * name.
 */
export type Topology = { faces: ReadonlyArray<FaceInfo>, edges: ReadonlyArray<EdgeInfo>, 
/**
 * Left out of names recorded before corners had any.
 */
vertices?: ReadonlyArray<VertexInfo>, };

export type Tried = { what: string, outcome: string, };

/**
 * A corner of a body, named by the faces that meet there.
 */
export type VertexInfo = { index: number, role: string, of?: string, point: readonly [number, number, number], };

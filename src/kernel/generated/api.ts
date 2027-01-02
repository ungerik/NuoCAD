// Written by `cargo run -p xtask -- types` from the crate kernel/api. Do not edit.
// SPDX-License-Identifier: MIT OR Apache-2.0
/* eslint-disable */

/** The operations by family, each by its `op`. */
export const FAMILIES = {
  solids: ["primitive", "extrude", "checkTaper", "boolean", "lumps", "transform", "faceSetTool", "faceSlab", "measure", "topology", "tessellate", "triangles", "edgeCurve", "edgePieces", "edgesAt", "edgeEnds", "edgeTopology", "faceGeometry", "faceSurfaces", "faceDescriptors", "facesAt", "facesAmong", "faceInside", "faceNormal", "faceNearest", "smoothFaces", "holds", "where", "meets", "distance", "signedDistances", "facesShare", "faceStays", "openEdges"],
  rounds: ["fillet", "fullRound", "chamfer", "shell", "draftFaces", "offsetFaces", "thicken"],
  sweeps: ["sweep", "sweepPath", "checkSweep", "screwSweep", "revolve", "revolveProfiles", "loftProfiles", "wrap"],
  surfaces: ["extrudeSheet", "revolveSheet", "sweepSheet", "loftSheet", "stitch", "unstitch", "reverseFaces", "patchRegions", "patchEdges", "trim", "split", "joinLumps", "untrim", "extend", "ruled", "blend", "boundaryLoop", "boundaryNetwork", "surfaceCorner", "matchSurface", "fairFaces"],
  exchange: ["readStep", "writeStep", "writeStepAssembly", "meshToSolid"],
  sections: ["section", "sectionPieces", "sectionRegions", "silhouette"],
  inspection: ["edgeShapes", "faceForms", "sampleFaces", "faceNets", "tightest", "seams", "rays", "crossings", "projectOnto"],
  edits: ["scale", "removeFaces", "moveFaces", "splitFaces", "carryBody", "repair"],
  session: ["writeBodies", "readBodies", "fail"],
} as const;

/**
 * What the kernel says is at fault, with what it names: the parts of bodies, or the constraints of a sketch.
 */
export type Alert = { 
/**
 * The kernel's own word for it.
 */
code: string, 
/**
 * The parts of the inputs. One that the operation made on the way is in none and is not listed.
 */
parts: ReadonlyArray<PartAt>, 
/**
 * The constraints of the request's sketch, by their ids. Empty for a request about bodies.
 */
constraints: ReadonlyArray<string>, };

export type All = "all";

/**
 * By `op`, the type of the answer's value. For TypeScript, whose client picks the type by the request.
 */
export type Answers = { primitive: Built, extrude: Built, checkTaper: string | null, boolean: BooleanResult, lumps: ReadonlyArray<BodyId>, transform: BodyId, faceSetTool: FaceSetAnswer, faceSlab: Built, measure: Measures, topology: Topology, tessellate: Tessellation, triangles: ExactTriangles, edgeCurve: EdgeCurve | null, edgePieces: ReadonlyArray<SpacePiece> | null, edgesAt: ReadonlyArray<EdgeAt>, edgeEnds: ReadonlyArray<EdgeEnds>, edgeTopology: EdgeTopology, faceGeometry: FaceGeometry | null, faceSurfaces: ReadonlyArray<FaceSurface>, faceDescriptors: ReadonlyArray<FaceDescriptor>, facesAt: ReadonlyArray<number>, facesAmong: ReadonlyArray<FaceAmong>, faceInside: readonly [number, number, number] | null, faceNormal: readonly [number, number, number] | null, faceNearest: NearestPoint | null, smoothFaces: ReadonlyArray<number>, holds: boolean, where: ReadonlyArray<Place>, meets: boolean, distance: BodyDistance, signedDistances: ReadonlyArray<PointToSkin>, facesShare: Facing | null, faceStays: boolean, openEdges: number, fillet: Built, fullRound: FullRounded, chamfer: Built, shell: Shelled, draftFaces: Built, offsetFaces: Built, thicken: Built, sweep: Built, sweepPath: Built, checkSweep: SweepFlaws, screwSweep: Built, revolve: Built, revolveProfiles: Built, loftProfiles: Lofted, wrap: Built, extrudeSheet: Built, revolveSheet: Built, sweepSheet: Built, loftSheet: Built, stitch: Stitched, unstitch: Unstitched, reverseFaces: Built, patchRegions: Built, patchEdges: Built, trim: Built, split: SplitLumps, joinLumps: Built, untrim: Built, extend: Extended, ruled: Built, blend: Built, boundaryLoop: Built, boundaryNetwork: NetworkSurface, surfaceCorner: Built, matchSurface: Built, fairFaces: Faired, readStep: StepRead, writeStep: Bytes, writeStepAssembly: Bytes, meshToSolid: Built, section: ReadonlyArray<EdgeCurve>, sectionPieces: ReadonlyArray<ReadonlyArray<SpacePiece>>, sectionRegions: ReadonlyArray<SectionRegion>, silhouette: ReadonlyArray<EdgeCurve>, edgeShapes: ReadonlyArray<EdgeShape>, faceForms: ReadonlyArray<FaceForm>, sampleFaces: ReadonlyArray<ReadonlyArray<FaceSample>>, faceNets: ReadonlyArray<FaceNet>, tightest: TightestBends, seams: ReadonlyArray<Seam | null>, rays: ReadonlyArray<RayHit | null>, crossings: ReadonlyArray<ReadonlyArray<SpacePiece>>, projectOnto: ReadonlyArray<ReadonlyArray<SpacePiece>>, scale: BodyId, removeFaces: Built, moveFaces: Built, splitFaces: Built, carryBody: Built, repair: Repaired, writeBodies: Bytes, readBodies: ReadonlyArray<BodyId>, fail: boolean, };

/**
 * A question about the part of a body at a point.
 */
export type AtPoint = { body: BodyId, at: readonly [number, number, number], };

export type AtPoints = { body: BodyId, points: ReadonlyArray<readonly [number, number, number]>, };

/**
 * A point of an axis and the way it runs.
 */
export type Axis = { origin: readonly [number, number, number], direction: readonly [number, number, number], };

export type Blend = { from: BlendSide, to: BlendSide, };

export type BlendSide = { source: NamedBody, 
/**
 * By their midpoints.
 */
edges: ReadonlyArray<readonly [number, number, number]>, continuity: PatchContinuity, 
/**
 * The end of the chain nearer to this point is its start.
 */
seam: readonly [number, number, number] | null, };

export type BodyDistance = { distance: number, 
/**
 * The closest point on the first body, and on the second.
 */
from: readonly [number, number, number], to: readonly [number, number, number], 
/**
 * One solid lies inside the other: they overlap, at distance 0.
 */
inner: boolean, };

/**
 * A body of a session. A session gives each id out once, so a late release never frees another body.
 */
export type BodyId = { session: number, 
/**
 * Below 2^53, so that JavaScript's numbers hold it exactly.
 */
serial: number, };

export type BodyMotion = { "kind": "slide", along: readonly [number, number, number], } | { "kind": "turn", axis: Axis, angle: Degrees, };

export type Boolean = { operation: BooleanOperation, target: RoledBody, tools: ReadonlyArray<RoledBody>, };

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

export type BoundaryLoop = { frame: Frame, sides: ReadonlyArray<BoundarySide>, 
/**
 * How far the middle bows along the normal, between two curves.
 */
crown: number, };

export type BoundaryNetwork = { u: ReadonlyArray<NetworkCurve>, 
/**
 * Each crosses every curve of `u`; none lofts through those alone.
 */
v: ReadonlyArray<NetworkCurve>, };

export type BoundarySide = { chain: ReadonlyArray<ProfileSegment>, 
/**
 * What refusals call it.
 */
label: string, continuity: PatchContinuity, };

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

export type CarryBody = { source: NamedBody, by: BodyMotion, };

export type Chamfer = { body: BodyId, edges: EdgePick, size: ChamferSize, names?: FilletNames, 
/**
 * As a fillet's.
 */
namedOn?: ReadonlyArray<BodyId | null>, };

export type ChamferCorner = "mitre" | "chamfer";

/**
 * `distance` back from the edge along both faces, or along the first with `distance2` along the second, or with the bevel
 * at `angle` to the first.
 */
export type ChamferSize = { distance: number, distance2: number | null, angle: Radians | null, 
/**
 * The first face is the one that looks up most; with this, the other.
 */
flip: boolean, 
/**
 * Where all three edges of a corner are chamfered.
 */
corner: ChamferCorner, };

/**
 * A sweep to look at before it is built.
 */
export type CheckSweep = { section: SweepSection, path: SpacePath, orientation: SweepOrientation, };

/**
 * A tapered extrude to look at without building it.
 */
export type CheckTaper = { profiles: ReadonlyArray<Profile>, extent: Extent, };

export type CornerShape = { "kind": "fillet", radius: number, } | { "kind": "chamfer", distance: number, distance2: number | null, angle: Radians | null, flip: boolean, };

export type CornerSide = { source: NamedBody, 
/**
 * What refusals call the body.
 */
name: string, 
/**
 * A point on what is kept.
 */
keep: readonly [number, number, number], };

/**
 * Which of the two bodies are cut back and sewn to what is built.
 */
export type CornerTrim = "both" | "first" | "none";

export type Crossings = { a: PickedFaces, b: PickedFaces, };

export type CurveCount = { kind: CurveKind, count: number, };

export type CurveKind = "line" | "circle" | "ellipse" | "hyperbola" | "parabola" | "spline" | "other";

/**
 * The name of a face along a cut.
 */
export type CutRole = string | ReadonlyArray<string> | NameRule;

export type CylinderAxis = { origin: readonly [number, number, number], axis: readonly [number, number, number], radius: number, };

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
 * What each body it was given has, in the order of the request.
 */
given: ReadonlyArray<PartCount>, 
/**
 * The same of the last body it had built when it failed; null where it had built none.
 */
built: PartCount | null, 
/**
 * What OCCT wrote to its messenger.
 */
messages: ReadonlyArray<string>, memoryBytes: number, 
/**
 * How many bodies the session holds. None where the instance has ended and cannot be asked.
 */
liveBodies: number | null, build: string, };

/**
 * An angle in degrees.
 */
export type Degrees = number;

export type Direction = "positive" | "negative";

export type Distance = { a: BodyId, b: BodyId, 
/**
 * Only these faces of `a`; the whole body where it is left out.
 */
aFaces?: ReadonlyArray<number>, bFaces?: ReadonlyArray<number>, 
/**
 * Measures `a` as if it were moved by this.
 */
shift?: readonly [number, number, number], };

/**
 * What an operation made, where it came from and what it took.
 */
export type Done<T> = { value: T, history: History, 
/**
 * What was built with a reservation.
 */
notices: ReadonlyArray<Notice>, spent: Spent, };

/**
 *Numbers of 64 bits, which JavaScript gets as an array it owns.
 */
export type Doubles = Float64Array;

export type DraftFaces = { source: NamedBody, faces: ReadonlyArray<DraftedFace>, 
/**
 * Each face turns about the line where it meets this plane.
 */
neutral: Plane, 
/**
 * Positive leans in along each face's `pull`.
 */
angle: Degrees, };

export type DraftedFace = { index: number, pull: readonly [number, number, number], };

/**
 * An edge through a point.
 */
export type EdgeAt = { 
/**
 * Its midpoint.
 */
mid: readonly [number, number, number], curve: EdgeCurve, pieces: ReadonlyArray<SpacePiece>, 
/**
 * Whether it ends at the point.
 */
ends: boolean, 
/**
 * The way it runs there, where the point is an end or the midpoint.
 */
dir?: readonly [number, number, number], };

/**
 * A curve in space: exact for a line, a circle and an arc, points along any other.
 */
export type EdgeCurve = { "kind": "line", a: readonly [number, number, number], b: readonly [number, number, number], } | { "kind": "circle", center: readonly [number, number, number], normal: readonly [number, number, number], r: number, } | { "kind": "arc", center: readonly [number, number, number], normal: readonly [number, number, number], a: readonly [number, number, number], b: readonly [number, number, number], mid: readonly [number, number, number], } | { "kind": "other", 
/**
 * The kernel's word for its type.
 */
type: string, points: ReadonlyArray<readonly [number, number, number]>, };

/**
 * The two ends of an edge and the way its curve runs at each.
 */
export type EdgeEnds = { mid: readonly [number, number, number], start: readonly [number, number, number], startDir: readonly [number, number, number], end: readonly [number, number, number], endDir: readonly [number, number, number], };

export type EdgeFacts = { 
/**
 * The faces it bounds: one for an open edge, or for a seam its face uses twice.
 */
faces: ReadonlyArray<number>, 
/**
 * The ends of an exactly straight edge.
 */
line: readonly [readonly [number, number, number], readonly [number, number, number]] | null, 
/**
 * How far the two faces' outward normals turn across it at its sharpest point; null where it has not two faces.
 */
turn: Degrees | null, 
/**
 * Whether the material's corner there points outward; null where that cannot be told.
 */
convex: boolean | null, };

/**
 * An edge of a body, named by the faces it joins.
 */
export type EdgeInfo = { index: number, role: string, of?: string, midpoint: readonly [number, number, number], };

/**
 * Edges by their midpoints, or every edge.
 */
export type EdgePick = All | ReadonlyArray<readonly [number, number, number]>;

/**
 * The points of one edge in `lines`, in the body's order of edges.
 */
export type EdgeRange = { start: number, count: number, midpoint: readonly [number, number, number], };

/**
 * An edge: what curve it runs along and where.
 */
export type EdgeShape = { 
/**
 * Its place in the body's order of edges, which counts one without length (a cone's tip) that is left out here.
 */
index: number, kind: CurveKind, length: number, 
/**
 * Whether it ends where it starts.
 */
closed: boolean, start: readonly [number, number, number], end: readonly [number, number, number], 
/**
 * The point that names it to every other question.
 */
mid: readonly [number, number, number], 
/**
 * A circle's or an ellipse's.
 */
axis: Axis | null, 
/**
 * A circle's, or an ellipse's larger one.
 */
radius: number | null, 
/**
 * An ellipse's smaller one.
 */
minor: number | null, 
/**
 * How far its curve may lie from the faces' surfaces.
 */
tolerance: number, 
/**
 * The faces it bounds.
 */
faces: ReadonlyArray<number>, };

export type EdgeTopology = { edges: ReadonlyArray<EdgeFacts>, faces: ReadonlyArray<FaceLoops>, };

export type ExactTriangles = { positions: Doubles, indices: Indices, };

export type Extend = { source: NamedBody, 
/**
 * By their midpoints.
 */
edges: ReadonlyArray<readonly [number, number, number]>, mode: ExtendMode, limit: ExtendLimit, options: ExtendOptions, };

export type ExtendLimit = { "distance": number } | { "upTo": TrimTool } | { "bounds": true };

export type ExtendMode = "natural" | "tangent" | "curvature" | "law";

export type ExtendOptions = { 
/**
 * Of a `law` strip to the surface.
 */
angle: Radians, 
/**
 * The edges beside a moved one are lengthened to meet it.
 */
neighbours: boolean, solid: boolean, };

export type Extended = { body: BodyId, topology: Topology, 
/**
 * What an extension by a distance runs through, where it does.
 */
meets?: ExtensionMeets, };

export type ExtensionMeets = "own" | "unread" | "other";

/**
 * How far a profile is extruded along its frame's normal.
 */
export type Extent = { "type": "distance", distance: number, direction: Direction, } | { "type": "symmetric", distance: number, } | { "type": "span", low: number, high: number, taper?: readonly [Degrees, Degrees], firstBelow?: true, };

export type Extrude = { profiles: ReadonlyArray<Profile>, frame: Frame, extent: Extent, };

export type ExtrudeSheet = { chains: ReadonlyArray<ReadonlyArray<ProfileSegment>>, frame: Frame, extent: Extent, };

/**
 * One of several faces asked of together.
 */
export type FaceAmong = { 
/**
 * A point on it.
 */
inside: readonly [number, number, number], area: number, 
/**
 * Which of the others, by their place in the request, lie in its holes.
 */
round: ReadonlyArray<number>, 
/**
 * The body's faces it shares an edge with.
 */
beside: ReadonlyArray<number>, 
/**
 * The ways its surface's two parameters run at one place of them; zeros where one has none.
 */
axes: readonly [readonly [number, number, number], readonly [number, number, number]], };

/**
 * What tells a face again in another read of the same file.
 */
export type FaceDescriptor = { type: SurfaceKind, area: number, 
/**
 * Of a surface of revolution. Its direction has no sense of its own.
 */
axis?: Axis, 
/**
 * A cylinder's, a cone's where it is measured, a sphere's, a torus's larger one.
 */
radius?: number, };

/**
 * A face as the kernel holds it.
 */
export type FaceForm = { kind: FormKind, 
/**
 * Whether the face looks the other way than its surface does.
 */
reversed: boolean, area: number, tolerance: number, 
/**
 * The range of the surface's parameters that it takes up: along u, along v.
 */
domain: readonly [readonly [number, number], readonly [number, number]], 
/**
 * A point on the face itself, off its boundary, and which way the face looks there.
 */
at: readonly [number, number, number], normal: readonly [number, number, number], loops: number, 
/**
 * How many edges bound it, a seam once.
 */
edges: number, 
/**
 * Edges it uses twice: where its surface closes on itself.
 */
seams: number, vertices: number, curves: ReadonlyArray<CurveCount>, 
/**
 * A cylinder's, a cone's (from its tip, toward where it widens) or a torus's.
 */
axis: Axis | null, 
/**
 * A ball's.
 */
center: readonly [number, number, number] | null, 
/**
 * A cylinder's, a ball's, a torus's larger one.
 */
radius: number | null, 
/**
 * A torus's tube.
 */
minor: number | null, 
/**
 * Between a cone's axis and its side.
 */
halfAngle: Degrees | null, net: SurfaceNet | null, };

export type FaceGeometry = { 
/**
 * Its plane with the outward normal, where it is flat.
 */
plane: Plane | null, 
/**
 * The outer loop first.
 */
loops: ReadonlyArray<ReadonlyArray<EdgeCurve>>, };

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

export type FaceLoops = { flat: boolean, 
/**
 * The edges of each loop in the order they run round the face, the outer loop first. A seam stands in its loop twice.
 */
loops: ReadonlyArray<ReadonlyArray<number>>, };

/**
 * Where a face goes. The faces round it grow or shrink on their own surfaces to meet it there.
 */
export type FaceMove = { "kind": "offset", distance: number, } | { "kind": "motion", matrix: ReadonlyArray<number>, } | { "kind": "onto", plane: Plane, };

/**
 * A face's surface and borders in a form that says something of every point of them, for bounds. Nothing in it is fitted: a
 * surface or a border that has no such form comes without.
 */
export type FaceNet = { 
/**
 * The kind of its surface, or of the one that it is offset from.
 */
kind: FormKind, 
/**
 * Whether the face looks the other way than its surface does, whose normal is that along u × that along v.
 */
reversed: boolean, 
/**
 * The range of the parameters that the face takes up: along u, along v.
 */
domain: readonly [readonly [number, number], readonly [number, number]], 
/**
 * How far the face lies from the surface told here, along that surface's normal: of an offset surface.
 */
offset: number | null, 
/**
 * Of a plane, cylinder, cone, ball or torus.
 */
place: SurfacePlace | null, 
/**
 * Of a spline, a Bezier surface and a spline that is swept straight: the patches that the face's range overlaps.
 */
patches: ReadonlyArray<NetPatch>, borders: ReadonlyArray<NetBorder>, };

export type FaceNets = { body: BodyId, faces: FacePick, };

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
 * Faces by their place in the body's order, or every face.
 */
export type FacePick = All | ReadonlyArray<number>;

/**
 * The indices of one face's triangles, in the body's order of faces.
 */
export type FaceRange = { start: number, count: number, center: readonly [number, number, number], };

/**
 * A place on a face, and how the face bends there. A bend is 1 over its radius, positive where the face is hollow as seen
 * from outside and negative where it bulges.
 */
export type FaceSample = { at: readonly [number, number, number], normal: readonly [number, number, number], 
/**
 * The two principal bends, the larger number first.
 */
bends: readonly [number, number], };

export type FaceSet = { body: BodyId, faces: ReadonlyArray<number>, 
/**
 * The names of all the body's faces, in its order.
 */
roles: ReadonlyArray<string>, };

/**
 * The solids that picked faces close in, or why they close in none.
 */
export type FaceSetAnswer = FaceSetTool | FaceSetRefusal;

export type FaceSetRefusal = "open" | "empty" | "mixed";

export type FaceSetTool = { 
/**
 * One solid for each pocket, hole or boss. A face that closes it where it opens on the body's face `r` is `mouth(r)`.
 */
tools: ReadonlyArray<RoledBody>, 
/**
 * Whether it is material of the body, which a copy is joined to, and not space, which a copy is cut from.
 */
joins: boolean, 
/**
 * The faces that were not picked and that the solids need to close.
 */
added: ReadonlyArray<number>, };

export type FaceSlab = { body: BodyId, 
/**
 * A point on the face.
 */
at: readonly [number, number, number], 
/**
 * How far off the face the slab begins and ends, along its outward normal.
 */
from: number, to: number, };

export type FaceStays = { a: BodyId, face: number, b: BodyId, other: number, between: ReadonlyArray<PickedFaces>, };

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
 * From where to where it reaches round the axis, from `xDir`.
 */
angles: readonly [Radians, Radians], fullTurn: boolean, 
/**
 * Whether it is a rectangle in angle and height.
 */
rectangular: boolean, 
/**
 * Points along each of its holes.
 */
holes: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>>, } | { "kind": "other", type: string, marks: ReadonlyArray<readonly [number, number, number]>, sizes: ReadonlyArray<number>, };

export type FacesAt = { body: BodyId, at: readonly [number, number, number], 
/**
 * How near a face must be; a ten-thousandth of the body's size where it is left out, 1e-5 mm at least.
 */
within?: number, };

export type FacesShare = { a: BodyId, face: number, b: BodyId, other: number, };

export type Facing = "same" | "opposite";

export type Fail = { how: FailHow, 
/**
 * A body it asks the session for first.
 */
body?: BodyId, };

export type FailHow = "panic" | "panicHalfway" | "trap" | "notFinite";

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

export type FairFaces = { source: NamedBody, faces: FacePick, options: FairOptions, };

export type FairOptions = { 
/**
 * The fraction of each step that is taken, above 0 and at most 1.
 */
strength: number, iterations: number, 
/**
 * Keeps the tangents at the face's edges as well.
 */
keepEdges: boolean, 
/**
 * The farthest a control point may move.
 */
tolerance: number, };

export type FairReport = { energyBefore: number, energyAfter: number, steps: number, 
/**
 * The farthest a control point moved.
 */
movement: number, 
/**
 * The energy after each step.
 */
energyTrace: ReadonlyArray<number>, };

export type Faired = { body: BodyId, topology: Topology, report: FairReport, };

export type Fillet = { body: BodyId, edges: EdgePick, radius: number, 
/**
 * How the faces are named; the body's own numbered names where it is left out.
 */
names?: FilletNames, 
/**
 * Per picked edge the earlier body its midpoint was read from, null for the body itself.
 */
namedOn?: ReadonlyArray<BodyId | null>, };

/**
 * How a fillet names its faces: the names of the body it rounds, and the rule for a face that took the place of an edge, a
 * corner or a face.
 */
export type FilletNames = { topology: Topology, blend: NameRule, };

/**
 *Numbers of 32 bits, which JavaScript gets as an array it owns.
 */
export type Floats = Float32Array;

export type FormKind = "plane" | "cylinder" | "cone" | "sphere" | "torus" | "bezier" | "spline" | "revolution" | "extrusion" | "offset" | "other";

/**
 * A plane with its axes: `xDir`, `yDir` and `normal` are unit vectors square to each other.
 */
export type Frame = { origin: readonly [number, number, number], xDir: readonly [number, number, number], yDir: readonly [number, number, number], normal: readonly [number, number, number], };

export type FullRound = { body: BodyId, 
/**
 * One side, the end between them, the other side.
 */
faces: readonly [number, number, number], names?: FilletNames, };

export type FullRounded = { body: BodyId, topology: Topology, radius: number, };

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

export type JoinLumps = { lumps: ReadonlyArray<RoledBody>, 
/**
 * The split's `edges`.
 */
edges: SplitEdges, };

export type KeptOrientation = "perpendicular" | "parallel";

/**
 * How much is known of where parts came from.
 */
export type Known = "exact" | "inferred" | "unknown";

export type LaidCurves = { pieces: ReadonlyArray<SpacePiece>, 
/**
 * As in `projectOnto`.
 */
along?: readonly [number, number, number], };

export type LoftProfiles = { 
/**
 * Ruled between two, smooth through more.
 */
sections: ReadonlyArray<LoftSection>, };

export type LoftSection = { frame: Frame, profile: Profile, } | { point: readonly [number, number, number], };

export type LoftSheet = { 
/**
 * All open or all closed. Ruled between two, smooth through more.
 */
sections: ReadonlyArray<PlacedChain>, options: SheetOptions, };

export type Lofted = { body: BodyId, topology: Topology, 
/**
 * Flat walls of a smooth loft pass through each other, which OCCT takes for a valid body.
 */
crosses: boolean, };

export type MatchSurface = { source: NamedBody, face: number, target: NamedBody, 
/**
 * Edges of the target, by their midpoints.
 */
edges: ReadonlyArray<readonly [number, number, number]>, order: PatchContinuity, };

/**
 * A body's measures. A surface body encloses nothing: its volume and centre are null.
 */
export type Measures = { closed: boolean, volume_mm3: number | null, area_mm2: number, center_of_mass: readonly [number, number, number] | null, bbox: Bounds, faces: number, edges: number, };

export type Meets = { a: BodyId, b: BodyId, };

/**
 * Triangles. A mesh body is JavaScript's own and has no id: a request that needs one brings it along.
 */
export type Mesh = { 
/**
 * x, y and z per point.
 */
positions: Doubles, 
/**
 * Three points per triangle, counter-clockwise seen from outside.
 */
indices: Indices, };

export type MeshToSolid = { mesh: Mesh, tolerance: number, };

export type MoveFaces = { source: NamedBody, faces: ReadonlyArray<number>, by: FaceMove, };

/**
 * A naming rule as data: the name of what was replaced, between two texts.
 */
export type NameRule = { before: string, after: string, };

/**
 * A body with the names of its parts.
 */
export type NamedBody = { body: BodyId, topology: Topology, };

/**
 * An edge by its midpoint, with its name.
 */
export type NamedPoint = { at: readonly [number, number, number], role: string, };

/**
 * A question about a face near a place.
 */
export type NearFace = { body: BodyId, face: number, at: readonly [number, number, number], };

export type NearestPoint = { at: readonly [number, number, number], normal: readonly [number, number, number], };

/**
 * An edge in the parameters of a face: a closed surface's seam comes twice.
 */
export type NetBorder = { 
/**
 * By its place in the body's order.
 */
edge: number, 
/**
 * Empty: it has no exact form here, or is no curve.
 */
pieces: ReadonlyArray<NetPiece>, };

/**
 * One Bezier patch.
 */
export type NetPatch = { 
/**
 * The surface's parameters it spans.
 */
u: readonly [number, number], v: readonly [number, number], degree: readonly [number, number], 
/**
 * Its control points, those along v first.
 */
points: ReadonlyArray<readonly [number, number, number]>, 
/**
 * Empty: all alike.
 */
weights: ReadonlyArray<number>, };

/**
 * A piece of a border over a share of its edge, `from` to `to` of 0 to 1. The point of the surface at a share is the edge's
 * point there, within the edge's tolerance.
 */
export type NetPiece = { "kind": "bezier", from: number, to: number, points: ReadonlyArray<readonly [number, number]>, weights: ReadonlyArray<number>, } | { "kind": "round", from: number, to: number, center: readonly [number, number], x: readonly [number, number], y: readonly [number, number], start: number, end: number, };

export type NetworkCurve = { frame: Frame, chain: ReadonlyArray<ProfileSegment>, label: string, } | { point: readonly [number, number, number], label: string, };

export type NetworkSurface = { body: BodyId, topology: Topology, 
/**
 * Why it does not run along an outer curve, or null.
 */
off: string | null, };

export type Notice = { code: NoticeCode, 
/**
 * The sentence a user reads.
 */
detail: string, };

export type NoticeCode = "cornerFlat" | "unchecked";

/**
 * A question about one body.
 */
export type OfBody = { body: BodyId, };

/**
 * A question about one face.
 */
export type OfFace = { body: BodyId, face: number, };

/**
 * Faces of a body with its names.
 */
export type OfFaces = { source: NamedBody, faces: FacePick, };

export type OfTheseFaces = { body: BodyId, faces: ReadonlyArray<number>, };

export type OffsetFaces = { source: NamedBody, faces: ReadonlyArray<number>, 
/**
 * 0 copies them.
 */
distance: number, 
/**
 * How near two offsets must meet to be joined.
 */
tolerance: number, 
/**
 * Takes each face's smooth chain of faces with it.
 */
chain: boolean, 
/**
 * A result that closes becomes a solid.
 */
solid: boolean, };

export type Panic = { message: string, place: string, };

/**
 * A part of an input body.
 */
export type PartAt = { 
/**
 * The input body, counted from 0 in the order of the request; one it names twice counts once.
 */
input: number, kind: PartKind, 
/**
 * Its place among the input's distinct parts of that kind. For a face that is the topology's order.
 */
index: number, };

/**
 * How many distinct faces and edges a body has.
 */
export type PartCount = { faces: number, edges: number, };

export type PartKind = "face" | "edge" | "corner";

/**
 * How a surface meets the face beside it.
 */
export type PatchContinuity = "g0" | "g1" | "g2";

export type PatchEdge = { 
/**
 * Its midpoint.
 */
at: readonly [number, number, number], continuity: PatchContinuity, };

export type PatchEdges = { 
/**
 * The body the edges are looked for on first, and the others the loop may run across.
 */
sources: ReadonlyArray<NamedBody>, edges: ReadonlyArray<PatchEdge>, 
/**
 * Points the patch passes through.
 */
points: ReadonlyArray<readonly [number, number, number]>, 
/**
 * How much fuller the middle is, by the loop's size.
 */
crown: number, };

export type PatchRegions = { profiles: ReadonlyArray<Profile>, frame: Frame, };

export type PickedFaces = { body: BodyId, faces: ReadonlyArray<number>, };

export type Place = "in" | "on" | "out";

export type PlacedChain = { frame: Frame, chain: ReadonlyArray<ProfileSegment>, };

export type PlacedProduct = { product: number, 
/**
 * Three rows of four.
 */
placement: ReadonlyArray<number>, name: string, };

/**
 * An axis in a frame's plane, in the frame's coordinates.
 */
export type PlanarAxis = { origin: readonly [number, number], direction: readonly [number, number], };

/**
 * A path on a frame's plane, open or closed.
 */
export type PlanarPath = { frame: Frame, segments: ReadonlyArray<ProfileSegment>, };

/**
 * A point of a plane and the way it faces.
 */
export type Plane = { origin: readonly [number, number, number], normal: readonly [number, number, number], };

export type PointToSkin = { 
/**
 * Negative inside the material.
 */
distance: number, closest: readonly [number, number, number], 
/**
 * A face that holds `closest`.
 */
face: number, };

export type Primitive = { solid: PrimitiveSolid, frame: Frame, };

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

export type ProjectOnto = { pieces: ReadonlyArray<SpacePiece>, onto: PickedFaces, 
/**
 * The way the curves go until they meet the faces; each point by the shortest way, square to the faces, where it is left out.
 */
along?: readonly [number, number, number], };

export type Purpose = "display" | "print";

/**
 * An angle in radians.
 */
export type Radians = number;

export type Ray = { from: readonly [number, number, number], way: readonly [number, number, number], };

export type RayHit = { at: readonly [number, number, number], distance: number, face: number, };

export type Rays = { body: BodyId, rays: ReadonlyArray<Ray>, 
/**
 * Faces nearer than this to a ray's start are passed: the one it starts on.
 */
least: number, };

export type ReadBodies = { file: Bytes, 
/**
 * The bytes hold one compound, and what it is made of are the bodies: OCCT's own writer takes one shape, so another
 * program keeps the parts that several bodies share by putting them into one.
 */
apart?: boolean, };

export type ReadStep = { file: Bytes, up: StepUp, frame: StepFrame, };

export type Refusal = "input" | "unsupported" | "missing" | "request" | "restarting";

export type Repair = { source: NamedBody, 
/**
 * Open edges that lie this near to one another are sewn.
 */
gap: number, 
/**
 * Whether loops of open edges that are left are closed with a face.
 */
patchHoles: boolean, };

/**
 * What a repair found and what it left.
 */
export type RepairReport = { before: Soundness, after: Soundness, 
/**
 * Faces that the kernel's checker found a fault in, by their number before.
 */
faulty: ReadonlyArray<number>, 
/**
 * How many holes were closed with a face.
 */
patched: number, 
/**
 * The loops of open edges that are left, each by the middles of its edges.
 */
holes: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>>, };

export type Repaired = { body: BodyId, topology: Topology, report: RepairReport, };

/**
 * A request that failed, with everything it was given, as one JSON file. The client writes and reads it
 * (src/kernel/client/reproduction.ts). It holds the user's geometry.
 */
export type Reproduction = { 
/**
 * `nuocad-kernel-reproduction`.
 */
format: string, 
/**
 * 1.
 */
version: number, 
/**
 * The module it failed on.
 */
build: BuildInfo, 
/**
 * Everything the session was asked before, oldest first, where it was traced: for a failure that depends on it.
 */
before: ReadonlyArray<SavedCall>, 
/**
 * The bodies that were freed between the last of `before` and the request that failed.
 */
released: ReadonlyArray<BodyId>, 
/**
 * The request that failed.
 */
request: SavedRequest, 
/**
 * The deadline it had, in ms.
 */
deadlineMs: number | null, 
/**
 * The bodies the request names, where `before` is empty.
 */
bodies: SavedBodies, 
/**
 * Bodies that could not be saved: what the file lacks to fail again.
 */
missing: ReadonlyArray<BodyId>, 
/**
 * Whether nothing is missing.
 */
complete: boolean, failure: Failure, };

/**
 * One operation, told by its `op`.
 */
export type Request = { "op": "primitive" } & Primitive | { "op": "extrude" } & Extrude | { "op": "checkTaper" } & CheckTaper | { "op": "boolean" } & Boolean | { "op": "lumps" } & OfBody | { "op": "transform" } & Transform | { "op": "faceSetTool" } & FaceSet | { "op": "faceSlab" } & FaceSlab | { "op": "measure" } & OfBody | { "op": "topology" } & OfBody | { "op": "tessellate" } & Tessellate | { "op": "triangles" } & Triangles | { "op": "edgeCurve" } & AtPoint | { "op": "edgePieces" } & AtPoint | { "op": "edgesAt" } & AtPoint | { "op": "edgeEnds" } & OfBody | { "op": "edgeTopology" } & OfBody | { "op": "faceGeometry" } & AtPoint | { "op": "faceSurfaces" } & OfBody | { "op": "faceDescriptors" } & OfBody | { "op": "facesAt" } & FacesAt | { "op": "facesAmong" } & OfTheseFaces | { "op": "faceInside" } & OfFace | { "op": "faceNormal" } & NearFace | { "op": "faceNearest" } & NearFace | { "op": "smoothFaces" } & OfFace | { "op": "holds" } & AtPoint | { "op": "where" } & AtPoints | { "op": "meets" } & Meets | { "op": "distance" } & Distance | { "op": "signedDistances" } & AtPoints | { "op": "facesShare" } & FacesShare | { "op": "faceStays" } & FaceStays | { "op": "openEdges" } & OfBody | { "op": "fillet" } & Fillet | { "op": "fullRound" } & FullRound | { "op": "chamfer" } & Chamfer | { "op": "shell" } & Shell | { "op": "draftFaces" } & DraftFaces | { "op": "offsetFaces" } & OffsetFaces | { "op": "thicken" } & Thicken | { "op": "sweep" } & Sweep | { "op": "sweepPath" } & SweepPath | { "op": "checkSweep" } & CheckSweep | { "op": "screwSweep" } & ScrewSweep | { "op": "revolve" } & Revolve | { "op": "revolveProfiles" } & RevolveProfiles | { "op": "loftProfiles" } & LoftProfiles | { "op": "wrap" } & Wrap | { "op": "extrudeSheet" } & ExtrudeSheet | { "op": "revolveSheet" } & RevolveSheet | { "op": "sweepSheet" } & SweepSheet | { "op": "loftSheet" } & LoftSheet | { "op": "stitch" } & Stitch | { "op": "unstitch" } & OfFaces | { "op": "reverseFaces" } & OfFaces | { "op": "patchRegions" } & PatchRegions | { "op": "patchEdges" } & PatchEdges | { "op": "trim" } & Trim | { "op": "split" } & Split | { "op": "joinLumps" } & JoinLumps | { "op": "untrim" } & Untrim | { "op": "extend" } & Extend | { "op": "ruled" } & Ruled | { "op": "blend" } & Blend | { "op": "boundaryLoop" } & BoundaryLoop | { "op": "boundaryNetwork" } & BoundaryNetwork | { "op": "surfaceCorner" } & SurfaceCorner | { "op": "matchSurface" } & MatchSurface | { "op": "fairFaces" } & FairFaces | { "op": "readStep" } & ReadStep | { "op": "writeStep" } & WriteStep | { "op": "writeStepAssembly" } & WriteStepAssembly | { "op": "meshToSolid" } & MeshToSolid | { "op": "section" } & Section | { "op": "sectionPieces" } & SectionPieces | { "op": "sectionRegions" } & SectionRegions | { "op": "silhouette" } & Silhouette | { "op": "edgeShapes" } & OfBody | { "op": "faceForms" } & OfBody | { "op": "sampleFaces" } & SampleFaces | { "op": "faceNets" } & FaceNets | { "op": "tightest" } & Tightest | { "op": "seams" } & Seams | { "op": "rays" } & Rays | { "op": "crossings" } & Crossings | { "op": "projectOnto" } & ProjectOnto | { "op": "scale" } & Scale | { "op": "removeFaces" } & OfFaces | { "op": "moveFaces" } & MoveFaces | { "op": "splitFaces" } & SplitFaces | { "op": "carryBody" } & CarryBody | { "op": "repair" } & Repair | { "op": "writeBodies" } & WriteBodies | { "op": "readBodies" } & ReadBodies | { "op": "fail" } & Fail;

export type Revolve = { section: ProfileLoop, frame: Frame, axis: PlanarAxis, 
/**
 * Above 0 and at most 360, counter-clockwise about the axis.
 */
angle: Degrees, };

export type RevolveProfiles = { profiles: ReadonlyArray<Profile>, frame: Frame, axis: PlanarAxis, span: RevolveSpan, };

export type RevolveSheet = { chains: ReadonlyArray<ReadonlyArray<ProfileSegment>>, frame: Frame, axis: PlanarAxis, span: RevolveSpan, options: SheetOptions, };

/**
 * Where a turn runs. Its positive sense carries what is turned toward the frame's normal.
 */
export type RevolveSpan = { start: Degrees, sweep: Degrees, } | { toPoint: readonly [number, number, number], } | { toPlane: Plane, };

/**
 * A body and the name of each of its faces, in its order of faces.
 */
export type RoledBody = { body: BodyId, faceRoles: ReadonlyArray<string>, };

export type Ruled = { source: NamedBody, 
/**
 * By their midpoints.
 */
edges: ReadonlyArray<readonly [number, number, number]>, options: RuledOptions, };

export type RuledMode = { "kind": "normal" } | { "kind": "tangent" } | { "kind": "angle", angle: Radians, reference: readonly [number, number, number] | null, } | { "kind": "direction", direction: readonly [number, number, number], };

export type RuledOptions = { distance: number, mode: RuledMode, 
/**
 * The face the directions come from; null: the one beside the most picked edges.
 */
face: number | null, flip: boolean, solid: boolean, };

export type SampleFaces = { body: BodyId, faces: FacePick, 
/**
 * How many places to ask along each side of a face's parameters, 2 to 64.
 */
across: number, };

/**
 * Bodies in one stream, so that parts they share stay shared.
 */
export type SavedBodies = { 
/**
 * The ids the requests call them by, in the stream's order.
 */
ids: ReadonlyArray<BodyId>, 
/**
 * What `writeBodies` answers, as base64; empty where there is none.
 */
file: string, };

/**
 * A request that went before, and what came of it.
 */
export type SavedCall = { 
/**
 * The bodies that were freed since the request before it.
 */
released: ReadonlyArray<BodyId>, request: SavedRequest, deadlineMs: number | null, 
/**
 * The bodies it made, in the order they stand in its answer.
 */
made: ReadonlyArray<BodyId>, 
/**
 * Its times; null where it failed.
 */
spent: Spent | null, };

/**
 * A request as the module was given it: the text, and the buffers beside it as base64.
 */
export type SavedRequest = { 
/**
 * A `Request` whose arrays are the places of their buffers.
 */
json: unknown, buffers: ReadonlyArray<string>, };

export type Scale = { body: BodyId, 
/**
 * The point that stays where it is.
 */
about: readonly [number, number, number], 
/**
 * Along x, y and z, each above 0. Three that are the same keep every surface's kind.
 */
factors: readonly [number, number, number], };

export type ScrewSweep = { section: ProfileLoop, frame: Frame, axis: Axis, 
/**
 * How far it moves along the axis in one turn; negative for a left-handed screw.
 */
pitch: number, 
/**
 * Counter-clockwise about the axis.
 */
turns: number, };

/**
 * How two faces meet along the edge they share.
 */
export type Seam = { faces: readonly [number, number], length: number, stations: ReadonlyArray<SeamStation>, };

/**
 * One place along a seam. The bends are those of each face in the plane square to the edge, as 1 over their radius.
 */
export type SeamStation = { at: readonly [number, number, number], 
/**
 * From 0 to 1 along the edge.
 */
share: number, 
/**
 * How far the two faces' own points there lie apart.
 */
gap: number, 
/**
 * Between their normals.
 */
angle: Degrees, 
/**
 * Null where a face has no normal or no bend of its own there.
 */
bends: readonly [number, number] | null, 
/**
 * How fast each bend changes on the way across the seam, per mm, and how fast that change does.
 */
changes: readonly [number, number] | null, rates: readonly [number, number] | null, };

export type Seams = { body: BodyId, 
/**
 * By their middles.
 */
edges: ReadonlyArray<readonly [number, number, number]>, 
/**
 * How many places along each, its ends included, 3 to 257.
 */
samples: number, };

export type Section = { body: BodyId, frame: Frame, 
/**
 * Only the face that holds this point is cut.
 */
faceAt?: readonly [number, number, number], };

export type SectionPieces = { body: BodyId, plane: Plane, };

/**
 * One region of a section, its holes taken away.
 */
export type SectionRegion = { area_mm2: number, 
/**
 * Of the outer loop and the holes.
 */
perimeter_mm: number, centroid: readonly [number, number, number], holes: number, };

export type SectionRegions = { body: BodyId, plane: Plane, };

export type SheetOptions = { 
/**
 * Each face looks the way the curve's direction crossed with the frame's normal does; else as OCCT leaves it.
 */
faced: boolean, 
/**
 * A result that closes becomes a solid.
 */
solid: boolean, };

/**
 * As `SweepOrientation`, a direction written as it is.
 */
export type SheetOrientation = KeptOrientation | readonly [number, number, number];

export type Shell = { body: BodyId, 
/**
 * The faces left open; none leaves a closed cavity.
 */
open: ReadonlyArray<number>, options: ShellOptions, names?: ShellNames, };

export type ShellDirection = "inside" | "outside" | "both";

/**
 * How a shell names its faces: the names of the body it hollows, and from a face's name that of its wall's inner side and
 * of the side of the opening cut through it.
 */
export type ShellNames = { topology: Topology, inner: NameRule, opening: NameRule, };

export type ShellOptions = { thickness: number, direction: ShellDirection, 
/**
 * Opens every face an opened one runs smoothly into as well.
 */
tangentChain: boolean, };

export type Shelled = { body: BodyId, topology: Topology, 
/**
 * The solids in it, which a cavity can cut apart.
 */
pieces: number, };

export type Silhouette = { body: BodyId, frame: Frame, };

export type Soundness = { 
/**
 * Whether the kernel's checker finds nothing wrong.
 */
valid: boolean, closed: boolean, faces: number, 
/**
 * Edges that bound a face on one side only.
 */
open: number, 
/**
 * The largest tolerance of an edge.
 */
tolerance: number, volume: number | null, };

/**
 * A path in space: pieces end to end, open or closed.
 */
export type SpacePath = { pieces: ReadonlyArray<SpacePiece>, };

/**
 * A piece of a path in space, with the id of the curve it came from.
 */
export type SpacePiece = { "kind": "line", from: readonly [number, number, number], to: readonly [number, number, number], curveId: string, } | { "kind": "arc", center: readonly [number, number, number], x: readonly [number, number, number], y: readonly [number, number, number], radius: number, start: Degrees, end: Degrees, curveId: string, } | { "kind": "bezier", points: ReadonlyArray<readonly [number, number, number]>, weights?: ReadonlyArray<number>, curveId: string, };

/**
 * What an operation took.
 */
export type Spent = { ms: number, stages: ReadonlyArray<StageTime>, 
/**
 * How often the kernel looked at the deadline; 0 where it could not have stopped. Null without a deadline.
 */
asked: number | null, };

export type Split = { source: NamedBody, 
/**
 * One after another.
 */
cuts: ReadonlyArray<SplitCut>, 
/**
 * The keys (`SplitLump`) there may be: a cut that would make only others is not made there. Any where it is left out.
 */
sides?: ReadonlyArray<string>, };

export type SplitCut = { tool: SplitTool, role: CutRole, 
/**
 * The sentence a split is refused with whose cut goes through no piece the cuts before it left; null: it may miss.
 */
refusal: string | null, };

/**
 * The names a split gives a surface body's edges.
 */
export type SplitEdges = { 
/**
 * Those the cuts opened, then the body's own.
 */
named: ReadonlyArray<NamedPoint>, 
/**
 * How near a midpoint has to lie to be the one named, in mm: it goes by the size of the body that was split.
 */
within: number, };

export type SplitFaces = { source: NamedBody, faces: ReadonlyArray<number>, tools: ReadonlyArray<SplitTool>, 
/**
 * Curves that are laid onto the faces first and then cut them.
 */
laid?: LaidCurves, };

/**
 * One connected piece of a split body.
 */
export type SplitLump = { 
/**
 * The piece alone. It may share faces with the others.
 */
body: BodyId, faceRoles: ReadonlyArray<string>, 
/**
 * On which side of each cut it lies: `+` or `-` per cut.
 */
key: string, 
/**
 * Its volume, or a surface's area.
 */
size: number, center: readonly [number, number, number], };

/**
 * What the cuts of a split left.
 */
export type SplitLumps = { 
/**
 * How many connected pieces the body was in before.
 */
had: number, lumps: ReadonlyArray<SplitLump>, 
/**
 * For `joinLumps`, which names the edges of a surface body by them.
 */
edges: SplitEdges, };

export type SplitTool = { "kind": "plane", origin: readonly [number, number, number], normal: readonly [number, number, number], } | { "kind": "surface", body: BodyId, face: number, } | { "kind": "faces", body: BodyId, faces: FacePick, } | { "kind": "curves", chain: ReadonlyArray<ProfileSegment>, frame: Frame, extend: boolean, };

export type StageTime = { stage: string, ms: number, };

export type StepBody = { name: string, body: StepSource, look?: StepLook | null, 
/**
 * Looks of single faces.
 */
faces?: ReadonlyArray<readonly [number, StepLook]>, };

/**
 * Where a file's bodies are left: where the file places them, or each in its own part's frame.
 */
export type StepFrame = "file" | "part";

/**
 * A colour as `#rrggbb` (sRGB), and how far it covers: 0 is clear, 1 is solid.
 */
export type StepLook = { color: string, opacity: number, };

export type StepProduct = { name: string, bodies: ReadonlyArray<StepBody>, children: ReadonlyArray<PlacedProduct>, };

/**
 * The bodies of a STEP file: its solids, then the shells that lie in none.
 */
export type StepRead = { shapes: ReadonlyArray<StepShape>, 
/**
 * Faces and edges that lie in no body.
 */
leftOut: number, };

export type StepShape = { body: StepSource, topology: Topology, solid: boolean, 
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
 * A body of the session; or a mesh, which a file holds as triangles.
 */
export type StepSource = BodyId | Mesh;

/**
 * The axis that points up in a file.
 */
export type StepUp = "z" | "y";

export type Stitch = { parts: ReadonlyArray<NamedBody>, 
/**
 * How near two edges must be; 0 for one from the bodies' size.
 */
tolerance: number, 
/**
 * A result that closes stays a surface body.
 */
staysSurface: boolean, 
/**
 * Counts the edges that faces of two parts share.
 */
countSeams: boolean, };

export type Stitched = { body: BodyId, topology: Topology, 
/**
 * Its open edges.
 */
open: number, 
/**
 * The edges that faces of two parts share, where they were counted.
 */
seams: number | null, };

export type SurfaceCorner = { a: CornerSide, b: CornerSide, shape: CornerShape, trim: CornerTrim, };

export type SurfaceKind = "plane" | "cylinder" | "cone" | "sphere" | "torus" | "bspline" | "other";

/**
 * What a B-spline surface is made of, along u and along v.
 */
export type SurfaceNet = { degree: readonly [number, number], poles: readonly [number, number], 
/**
 * Distinct ones.
 */
knots: readonly [number, number], rational: boolean, periodic: boolean, };

/**
 * Where a round or flat surface is, with OCCT's own parameters: u turns about `axis` from `x` toward `y` or runs along `x` on a
 * plane; v runs along `y` on a plane, along the axis of a cylinder, along the side of a cone, and turns up from the middle on
 * a ball and a torus.
 */
export type SurfacePlace = { origin: readonly [number, number, number], x: readonly [number, number, number], y: readonly [number, number, number], axis: readonly [number, number, number], 
/**
 * A radius; a cone's at its origin and its half angle in radians; a torus's larger and smaller one.
 */
sizes: readonly [number, number], };

export type Sweep = { 
/**
 * In coordinates at the path's start: x along the path's tangent × `binormal`, y along `binormal`.
 */
section: ProfileLoop, path: PlanarPath, binormal: readonly [number, number, number], };

/**
 * What a sweep does to itself. Of a path with corners each run between them is looked at by itself: runs that meet or
 * cross are joined.
 */
export type SweepFlaws = { 
/**
 * Where the path bends too tightly for the section, which folds back through itself there: the worst place.
 */
bend: TightBend | null, 
/**
 * Whether its walls cross where the path comes back past them. Not looked at where it folds.
 */
intoItself: boolean, };

/**
 * How a section turns along its path.
 */
export type SweepOrientation = "perpendicular" | "parallel" | { "direction": readonly [number, number, number] };

export type SweepPath = { 
/**
 * Used where it lies.
 */
section: SweepSection, path: SpacePath, orientation: SweepOrientation, 
/**
 * How far the section turns about the path over its length, evenly along it.
 */
twist?: Degrees, };

/**
 * A closed region to sweep, in its frame's coordinates.
 */
export type SweepSection = { frame: Frame, outer: ProfileLoop, holes: ReadonlyArray<ProfileLoop>, 
/**
 * The name of the wall a curve grows, from the curve's id; `side:<curve id>` where it is left out.
 */
wallRole?: NameRule, };

export type SweepSheet = { chains: ReadonlyArray<ReadonlyArray<ProfileSegment>>, frame: Frame, path: PlanarPath, options: SweepSheetOptions, };

export type SweepSheetOptions = { orientation: SheetOrientation, 
/**
 * The curves' scale at the path's end, growing evenly along it; 1 where it is left out.
 */
scale?: number, 
/**
 * As in `SheetOptions`.
 */
faced: boolean, solid: boolean, };

export type Tessellate = { body: BodyId, purpose: Purpose, 
/**
 * How far the triangles may lie from the exact surface.
 */
tolerance: number, };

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

export type Thicken = { source: NamedBody, 
/**
 * Along the faces' normals; negative against them.
 */
thickness: number, 
/**
 * Half to each side.
 */
symmetric: boolean, };

export type TightBend = { at: readonly [number, number, number], 
/**
 * The path's radius of curvature there.
 */
radius: number, 
/**
 * How far the section reaches towards the inside of the bend, square to the path.
 */
reach: number, 
/**
 * The most it may reach: `radius` for a section square to the path, less for a tilted one.
 */
allowed: number, };

export type Tightest = { body: BodyId, faces: ReadonlyArray<number>, 
/**
 * By their middles.
 */
edges: ReadonlyArray<readonly [number, number, number]>, };

/**
 * The smallest radius something bends with, and a place where it does.
 */
export type TightestBend = { radius: number, at: readonly [number, number, number], };

/**
 * Per face and per edge that was asked for, in their order; null for one that does not bend.
 */
export type TightestBends = { faces: ReadonlyArray<TightestBend | null>, edges: ReadonlyArray<TightestBend | null>, };

/**
 * The named parts of a body, each list in the order the API defines: faces as the body holds them, edges and corners by
 * name.
 */
export type Topology = { faces: ReadonlyArray<FaceInfo>, edges: ReadonlyArray<EdgeInfo>, 
/**
 * Left out of names recorded before corners had any.
 */
vertices?: ReadonlyArray<VertexInfo>, };

export type Transform = { body: BodyId, 
/**
 * Three rows of four: a rigid placement or a reflection.
 */
matrix: ReadonlyArray<number>, };

export type Triangles = { body: BodyId, tolerance: number, };

export type Tried = { what: string, outcome: string, };

export type Trim = { source: NamedBody, tool: TrimTool, keep: TrimKeep, };

export type TrimKeep = { "side": readonly [number, number, number] } | { "regions": ReadonlyArray<readonly [number, number, number]> };

export type TrimTool = { "kind": "plane", origin: readonly [number, number, number], normal: readonly [number, number, number], } | { "kind": "sheet", body: BodyId, sides?: boolean, } | { "kind": "surface", body: BodyId, face: number, } | { "kind": "curves", chains: ReadonlyArray<ReadonlyArray<ProfileSegment>>, frame: Frame, along: readonly [number, number, number], };

export type Unstitched = { taken: Built, 
/**
 * What is left of the body; null where nothing is.
 */
rest: Built | null, };

export type Untrim = { source: NamedBody, face: number, 
/**
 * The holes to take away, each by a point on it, or every one.
 */
holes: EdgePick, 
/**
 * Also gives the face its surface's whole span.
 */
outer: boolean, 
/**
 * Replaces the face in the body; else it is a surface body alone.
 */
inPlace: boolean, };

/**
 * A corner of a body, named by the faces that meet there.
 */
export type VertexInfo = { index: number, role: string, of?: string, point: readonly [number, number, number], };

export type Wrap = { profiles: ReadonlyArray<Profile>, 
/**
 * A plane that touches the wall. Lengths across its line of contact become lengths along the wall.
 */
frame: Frame, wall: CylinderAxis, 
/**
 * The radii between which the solid lies.
 */
from: number, to: number, };

export type WriteBodies = { bodies: ReadonlyArray<BodyId>, };

export type WriteStep = { product: string, bodies: ReadonlyArray<StepBody>, };

export type WriteStepAssembly = { 
/**
 * Each is written once, however often it is placed.
 */
products: ReadonlyArray<StepProduct>, 
/**
 * The one the file is of, by its place in `products`.
 */
root: number, };

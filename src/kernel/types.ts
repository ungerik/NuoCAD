// The GeometryKernel seam (plan §7). The pilot slice exposes the four operations the slice needs;
// the full seam (revolve, loft, sweep, boolean, shell, draft, …) is authored with D3. No kernel
// type leaks through this interface: a Body is opaque to everything above the kernel adapter.

/** Lengths and rectangle sides below this are refused at every layer: OCCT never returns on an extrusion of ~1e-162 mm. */
export const MIN_LENGTH_MM = 1e-6;

export type Vec3 = readonly [number, number, number];
export type Vec2 = readonly [number, number];

/** A sketch plane as an explicit frame. Named planes follow upstream (guide §5):
 *  XY: x=(1,0,0) y=(0,1,0) n=(0,0,1); XZ: x=(1,0,0) y=(0,0,-1) n=(0,1,0); YZ: x=(0,1,0) y=(0,0,1) n=(1,0,0). */
export interface Frame {
  readonly origin: Vec3;
  readonly xDir: Vec3;
  readonly yDir: Vec3;
  readonly normal: Vec3;
}

/** A profile boundary piece in sketch coordinates; `curveId` names the sketch curve it came from. */
export type ProfileSegment =
  | { readonly kind: "line"; readonly from: Vec2; readonly to: Vec2; readonly curveId: string }
  /** `ccw`: the arc runs counter-clockwise from `from` to `to`; `mid` is a point on it halfway. */
  | { readonly kind: "arc"; readonly from: Vec2; readonly to: Vec2; readonly center: Vec2; readonly mid: Vec2; readonly ccw: boolean; readonly curveId: string }
  | { readonly kind: "circle"; readonly center: Vec2; readonly r: number; readonly curveId: string }
  /** A free-form piece (a spline's, between two cuts or whole): Bézier pieces end to end from `from` to `to`, each its
   *  control points, rational with `weights` per piece; one curve, one wall. A closed curve on its own has `from` = `to`. */
  | { readonly kind: "bezier"; readonly from: Vec2; readonly to: Vec2; readonly pieces: readonly (readonly Vec2[])[]; readonly weights?: readonly (readonly number[])[]; readonly curveId: string };

/** A closed loop: its segments end to end (a circle alone). */
export interface ProfileLoop {
  readonly segments: readonly ProfileSegment[];
}

/** A closed region of a sketch: an outer loop and the loops of its holes. */
export interface Profile {
  readonly outer: ProfileLoop;
  readonly holes: readonly ProfileLoop[];
  /** Enclosed area in mm² (holes subtracted). */
  readonly area: number;
}

/** `symmetric`: `distance` is the total thickness, split evenly about the sketch plane (upstream's total_distance). */
export type Extent =
  | { readonly type: "distance"; readonly distance: number; readonly direction: "positive" | "negative" }
  | { readonly type: "symmetric"; readonly distance: number };

/** Opaque kernel body. Only the kernel adapter knows what is inside. */
export interface Body {
  readonly __brand: "Body";
}

export interface FaceInfo {
  readonly index: number;
  readonly role: string;
  readonly center: Vec3;
  readonly normal: Vec3;
}

export interface EdgeInfo {
  readonly index: number;
  readonly role: string;
  readonly midpoint: Vec3;
}

/** A corner of a body. An extrude names it by the faces that meet there, sorted and joined with `|` (owner decision
 *  2026-11-19, following the edge rule): the corner of `side:l1`, `side:l2` and `top` is `side:l1|side:l2|top`. */
export interface VertexInfo {
  readonly index: number;
  readonly role: string;
  readonly point: Vec3;
}

export interface Topology {
  readonly faces: readonly FaceInfo[];
  readonly edges: readonly EdgeInfo[];
  /** Absent in topologies recorded before vertices were named. */
  readonly vertices?: readonly VertexInfo[];
}

/** A body edge (or a section or outline curve) in world coordinates: exact for lines, circles and arcs, any other curve as
 *  points along it with the kernel's name for its type. */
export type EdgeCurve =
  | { readonly kind: "line"; readonly a: Vec3; readonly b: Vec3 }
  /** `normal` follows the edge's own direction (counter-clockwise about it). */
  | { readonly kind: "circle"; readonly center: Vec3; readonly normal: Vec3; readonly r: number }
  /** Counter-clockwise about `normal` from `a` to `b`; `mid` lies on it halfway. */
  | { readonly kind: "arc"; readonly center: Vec3; readonly normal: Vec3; readonly a: Vec3; readonly b: Vec3; readonly mid: Vec3 }
  | { readonly kind: "other"; readonly type: string; readonly points: readonly Vec3[] };

/** A face of a body: its plane when it is flat (a point on it and its outward normal), and its boundary loops, the outer
 *  one first. */
export interface FaceGeometry {
  readonly plane: { readonly origin: Vec3; readonly normal: Vec3 } | null;
  readonly loops: readonly (readonly EdgeCurve[])[];
}

export interface Measures {
  readonly volume_mm3: number;
  readonly area_mm2: number;
  readonly center_of_mass: Vec3;
  readonly bbox: { readonly min: Vec3; readonly max: Vec3 };
  readonly faces: number;
  readonly edges: number;
}

/** What a tessellation is made for (decision 13 of docs/plans/2026-11-18-extensions-mesh-assemblies.md):
 *  - `display`: triangles with normals per vertex, edge lines and per-face ranges, for drawing and picking. Each face
 *    has vertices of its own, so a sharp edge stays sharp in the shading.
 *  - `print`: a closed triangle mesh for 3D print output, checked before it is returned: every point once, shared by
 *    the faces that meet there, every triangle facing out, none collapsed. */
export type TessellationPurpose = "display" | "print";

/** What every tessellation carries. `faces[k]` follows the body's own face order (the order `topology(body)`
 *  indexes); `center` is computed as the topology computes it, so a caller can map a picked triangle to a role. */
interface TessellationBase {
  /** xyz per vertex. */
  readonly positions: Float32Array;
  /** Three vertex indices per triangle, counter-clockwise seen from outside. */
  readonly indices: Uint32Array;
  /** Per face: the range of `indices` (start, count) its triangles occupy. */
  readonly faces: readonly { readonly start: number; readonly count: number; readonly center: Vec3 }[];
}

/** A body's triangles for drawing and picking. `edges[k]` follows the body's own edge order (the order
 *  `topology(body)` indexes); `midpoint` is computed as the topology computes it. */
export interface DisplayTessellation extends TessellationBase {
  readonly purpose: "display";
  /** xyz per vertex. */
  readonly normals: Float32Array;
  /** Edge polylines as segment pairs (xyz, xyz), ready for line-segment rendering. */
  readonly lines: Float32Array;
  /** Per edge: the range of points in `lines` (start, count) its segments occupy. */
  readonly edges: readonly { readonly start: number; readonly count: number; readonly midpoint: Vec3 }[];
}

/** A body's triangles as one closed mesh for print output. It has no normals or edge lines, so the type keeps it out
 *  of what the viewport draws. */
export interface PrintTessellation extends TessellationBase {
  readonly purpose: "print";
}

/** A body's triangles, made for one purpose; `purpose` tells the two apart. */
export type Tessellation = DisplayTessellation | PrintTessellation;

/** The tessellation `tessellate` returns for `P`. */
export type TessellationFor<P extends TessellationPurpose> = Extract<Tessellation, { readonly purpose: P }>;

export class KernelFailure extends Error {
  constructor(
    readonly operation: string,
    readonly detail: string,
    readonly inputSummary: string,
  ) {
    super(`${operation}: ${detail}`);
  }
}

export interface GeometryKernel {
  /** Extrude closed profiles on a frame into one body. Faces and edges of the result carry roles derived from the
   *  profiles' curve ids (`top`, `bottom`, `side:<curveId>`, edges `<faceRole>|<faceRole>`; a second cap or a
   *  wall split in two takes `#2`, `#3`… in position order). */
  extrude(profiles: readonly Profile[], frame: Frame, extent: Extent): { body: Body; topology: Topology };
  /** Constant-radius fillet on the edges whose midpoints are given (every edge when `edgeMidpoints` is "all"). */
  fillet(body: Body, edgeMidpoints: readonly Vec3[] | "all", radius: number): Body;
  measure(body: Body): Measures;
  /** Faces and edges of any body, roles unknown (`face:<k>`, `edge:<k>`), for inspection. */
  topology(body: Body): Topology;
  /** The body's triangles for `purpose`, within `tolerance` mm of the exact surface. A `print` tessellation that is
   *  not closed, is empty, or whose weld gap (src/kernel/tessellation.ts weldGap) passes `tolerance` is refused (a
   *  KernelFailure), never returned. */
  tessellate<P extends TessellationPurpose>(body: Body, purpose: P, tolerance?: number): TessellationFor<P>;
  /** The edge of `body` that passes through `at` (a point an edge's topology reported), as a curve; null when none does. */
  edgeCurve(body: Body, at: Vec3): EdgeCurve | null;
  /** A point on face `index` of `body` itself (its centre may lie in a hole), by which faceGeometry and section find
   *  it again; null when the body has no such face. Asked for only where a face is read, never for every face. */
  faceInside(body: Body, index: number): Vec3 | null;
  /** The face of `body` that holds `at` (a face's reported centre), as a plane and loops; null when none does. */
  faceGeometry(body: Body, at: Vec3): FaceGeometry | null;
  /** Where the plane of `frame` cuts `body` (only the face holding `faceAt`, when given): the section's curves. */
  section(body: Body, frame: Frame, faceAt?: Vec3): EdgeCurve[];
  /** The body's outline seen along the frame's normal: its visible edges and the rims of its curved faces, laid onto the
   *  frame's plane. */
  silhouette(body: Body, frame: Frame): EdgeCurve[];
}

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

export interface Topology {
  readonly faces: readonly FaceInfo[];
  readonly edges: readonly EdgeInfo[];
}

export interface Measures {
  readonly volume_mm3: number;
  readonly area_mm2: number;
  readonly center_of_mass: Vec3;
  readonly bbox: { readonly min: Vec3; readonly max: Vec3 };
  readonly faces: number;
  readonly edges: number;
}

/** A body's display mesh. `faces[k]` and `edges[k]` follow the body's own face and edge order (the order
 *  `topology(body)` indexes); `center` and `midpoint` are computed as the topology computes them, so a caller
 *  can map a picked triangle or segment to a role. */
export interface BodyMesh {
  /** xyz per vertex. */
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** Three vertex indices per triangle. */
  readonly indices: Uint32Array;
  /** Per face: the range of `indices` (start, count) its triangles occupy. */
  readonly faces: readonly { readonly start: number; readonly count: number; readonly center: Vec3 }[];
  /** Edge polylines as segment pairs (xyz, xyz), ready for line-segment rendering. */
  readonly lines: Float32Array;
  /** Per edge: the range of points in `lines` (start, count) its segments occupy. */
  readonly edges: readonly { readonly start: number; readonly count: number; readonly midpoint: Vec3 }[];
}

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
  /** Triangles and edge polylines for display, within `tolerance` mm of the exact surface. */
  tessellate(body: Body, tolerance?: number): BodyMesh;
}

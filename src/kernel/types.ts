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

/** A closed polyline profile in sketch coordinates; `curveIds` names the sketch curve each segment came from. */
export interface PolylineProfile {
  readonly points: readonly Vec2[];
  readonly curveIds: readonly string[];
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
  /** Extrude a closed profile on a frame. Faces and edges of the result carry roles derived from the
   *  profile's curve ids (`top`, `bottom`, `side:<curveId>`, edges `<faceRole>|<faceRole>`). */
  extrude(profile: PolylineProfile, frame: Frame, extent: Extent): { body: Body; topology: Topology };
  /** Constant-radius fillet on the edges whose midpoints are given (every edge when `edgeMidpoints` is "all"). */
  fillet(body: Body, edgeMidpoints: readonly Vec3[] | "all", radius: number): Body;
  measure(body: Body): Measures;
  /** Faces and edges of any body, roles unknown (`face:<k>`, `edge:<k>`), for inspection. */
  topology(body: Body): Topology;
}

// ReplicadKernel: the GeometryKernel seam over replicad / OCCT (WASM). This is the only file that
// imports replicad. Kernel exceptions (WebAssembly.Exception from OCCT) are caught here and turned
// into KernelFailure with the OCCT message; the instance stays usable afterwards (measured in the
// pilot: a 50 mm fillet on a 10 mm box throws StdFail_NotDone and the next build succeeds). A
// WebAssembly trap is different: it latches the adapter, and every later build is refused.
//
// The boolean names each result face after the operand face it came from, as solidcraft crates/doc/src/eval.rs
// (apply_traced_with) at 54dafd856a4ca349dfce7ece7446447405a3a761 names faces F<feature>:<role> (MIT OR Apache-2.0, taken
// under MIT; see NOTICE and ATTRIBUTION.md): the rule, not the Rust, over OCCT's own face history. faceSlab is the slab
// of solidcraft crates/feature-plastic/src/emboss.rs (emboss_project_pieces) at 0d753a903ace19a2d8c0ddee6f98d845df70b223
// (same licence): a flat face offset and thickened along its outward normal. The extrude's span and taper follow
// solidcraft crates/doc/src/eval.rs (the Extrude arm: each side of a two-way taper drafted from the start plane) and
// crates/kernel-solidcore/src/build.rs (the taper's bound and wording) at 0d753a903ace19a2d8c0ddee6f98d845df70b223 (same
// licence): the rules, not the Rust; the walls are drafted by OCCT's BRepOffsetAPI_DraftAngle.

import opencascade from "replicad-opencascadejs";
import {
  Edge,
  assembleWire,
  basicFaceExtrusion,
  cast,
  EdgeFinder,
  FaceFinder,
  getOC,
  HASH_CODE_MAX,
  makeCompound,
  makeProjectedEdges,
  ProjectionCamera,
  makeCircle,
  makeFace,
  makeLine,
  makeThreePointArc,
  measureArea,
  measureLength,
  measureShapeVolumeProperties,
  setOC,
  Vector,
  type Shape3D,
} from "replicad";
import { IDENTITY_MAT, MAX_PLACEMENT_DEPTH } from "../geom/placement.js";
import { homogeneous, homogeneousAt } from "./bezier.js";
import { pieceEnd, pieceLength, pieceNumbers, pieceStart, pieceTangent } from "./spacePath.js";
import { edgeDefects, weldGap, weldWithin } from "./tessellation.js";
import { isMeshBody, meshBody, refuseMesh } from "./meshbody.js";
import { displayMesh } from "../mesh/display.js";
import { mapMesh, measureMesh, orientMesh, weldMesh, type TriMesh } from "../mesh/trimesh.js";
import { planarFacets } from "../mesh/facets.js";
import { meshStepText } from "../mesh/step.js";
import {
  KernelFailure,
  MAX_TAPER_DEG,
  MIN_LENGTH_MM,
  type Body,
  type BooleanOperation,
  type BooleanResult,
  type BodyDistance,
  type RoledBody,
  type FilletNames,
  type EdgeCurve,
  type EdgeInfo,
  type FaceGeometry,
  type FaceDescriptor,
  type FaceSurface,
  type Extent,
  type FaceInfo,
  type CylinderAxis,
  type Frame,
  type GeometryKernel,
  type Measures,
  type StepBody,
  type StepLook,
  type StepRead,
  type StepFrame,
  type StepProduct,
  type StepShape,
  type StepUp,
  type Profile,
  type ProfileLoop,
  type ProfileSegment,
  type PlanarAxis,
  type PlanarPath,
  type SegmentChain,
  type SpacePath,
  type SpacePiece,
  type SweepOrientation,
  type SweepSection,
  type Tessellation,
  type TessellationFor,
  type TessellationPurpose,
  type Topology,
  type Vec2,
  type Vec3,
  type VertexInfo,
} from "./types.js";
import { errorText } from "../util/error.js";
import { add, cross, dot, sub } from "../geom/vec3.js";

interface ReplicadBody extends Body {
  readonly shape: Shape3D;
}

/** The OCCT shape of a B-rep body; a mesh body is refused (src/kernel/meshbody.ts). */
function brep(body: Body, op: string): Shape3D {
  if (isMeshBody(body)) refuseMesh(op, body);
  return (body as ReplicadBody).shape;
}

const EPS = 1e-6;
/** Far past any part (the ops layer stops at 1 km): OCCT's precision model assumes a bounded modelling range. */
const MODELLING_RANGE_MM = 1e7;

let ocReady: Promise<void> | null = null;
let oc: { getExceptionMessage?: (e: unknown) => unknown } | null = null;

/** Loads the OCCT module once per process (≈80 ms in bun for the 23 MB wasm, measured 2026-10-19). A browser
 *  bundle passes `locateFile` with the wasm URL its bundler emitted. */
export async function initReplicadKernel(options?: { locateFile?: (file: string) => string }): Promise<ReplicadKernel> {
  if (!ocReady) {
    ocReady = (async () => {
      // OCCT's STEP reader and writer print their progress and statistics to standard output (an MCP server's stdout
      // is its protocol stream): its stdout is dropped; its error stream stays.
      const instance = await opencascade({ ...options, print: () => {} } as never);
      setOC(instance);
      oc = instance as typeof oc;
    })();
  }
  await ocReady;
  return new ReplicadKernel();
}

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
function tuple(v: { x: number; y: number; z: number } | readonly number[]): Vec3 {
  if (Array.isArray(v)) return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0];
  const o = v as { x: number; y: number; z: number };
  return [o.x, o.y, o.z];
}

/** Distance in the sketch plane from `q` to a profile segment. */
function segmentDistance(s: ProfileSegment, q: readonly [number, number]): number {
  if (s.kind === "bezier") return Math.min(...bezierPolyline(s).map((p, i, all) => (i ? segmentDistance({ kind: "line", from: all[i - 1]!, to: p, curveId: s.curveId }, q) : Infinity)));
  if (s.kind === "line") {
    const d = [s.to[0] - s.from[0], s.to[1] - s.from[1]], len2 = d[0]! ** 2 + d[1]! ** 2;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((q[0] - s.from[0]) * d[0]! + (q[1] - s.from[1]) * d[1]!) / len2)) : 0;
    return Math.hypot(q[0] - s.from[0] - d[0]! * t, q[1] - s.from[1] - d[1]! * t);
  }
  const r = s.kind === "circle" ? s.r : Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]);
  const radial = Math.abs(Math.hypot(q[0] - s.center[0], q[1] - s.center[1]) - r);
  if (s.kind === "circle") return radial;
  // Off the arc's span: the nearer end.
  const ang = (p: readonly number[]) => Math.atan2(p[1]! - s.center[1], p[0]! - s.center[0]);
  const [a0, a1] = s.ccw ? [ang(s.from), ang(s.to)] : [ang(s.to), ang(s.from)];
  const span = (((a1 - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const off = (((ang(q) - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  if (off <= span) return radial;
  return Math.min(Math.hypot(q[0] - s.from[0], q[1] - s.from[1]), Math.hypot(q[0] - s.to[0], q[1] - s.to[1]));
}

/** A free-form segment's polyline (16 samples per Bézier piece), for distances and lengths. */
function bezierPolyline(s: ProfileSegment & { kind: "bezier" }): Vec2[] {
  const out: Vec2[] = [];
  s.pieces.forEach((pts, k) => {
    const h = homogeneous(pts, s.weights?.[k]);
    for (let i = k ? 1 : 0; i <= 16; i++) {
      const [x, y, w] = homogeneousAt(h, i / 16);
      out.push([x / w, y / w]);
    }
  });
  return out;
}

/** The angle an arc turns through from its start to its end, the way it runs: when the two coincide, a full turn if its
 *  middle lies away from them, else none. */
function arcSweep(s: ProfileSegment & { kind: "arc" }): number {
  const ang = (p: Vec2) => Math.atan2(p[1] - s.center[1], p[0] - s.center[0]);
  if (Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1]) < EPS) return Math.hypot(s.mid[0] - s.from[0], s.mid[1] - s.from[1]) < EPS ? 0 : 2 * Math.PI;
  const turn = s.ccw ? ang(s.to) - ang(s.from) : ang(s.from) - ang(s.to);
  return ((turn % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
}

/** The length of a sheet's curve: an arc's along the arc (extrudeSheet splits a nearly closed arc in halves, so its
 *  length, not its chord, says whether it grows a wall), else segmentLength. */
function sheetCurveLength(s: ProfileSegment): number {
  return s.kind === "arc" ? Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]) * arcSweep(s) : segmentLength(s);
}

/** The length of a segment's curve (a free-form one's polyline; an arc's chord, which the wrap's and the sweep's
 *  tiny-piece checks read: they build an arc from its three points, which fails for ends that nearly meet). */
function segmentLength(s: ProfileSegment): number {
  if (s.kind === "circle") return 2 * Math.PI * s.r;
  if (s.kind === "bezier") return bezierPolyline(s).reduce((sum, p, i, all) => sum + (i ? Math.hypot(p[0] - all[i - 1]![0], p[1] - all[i - 1]![1]) : 0), 0);
  return Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1]);
}

/** Set by the first WebAssembly trap: the module's heap may be corrupt, so no later build may use it. */
let trapped: string | null = null;

function refuseIfTrapped(operation: string): void {
  if (trapped) throw new KernelFailure(operation, `the OCCT module trapped earlier (${trapped}); restart the process before building again`, "module state");
}

function explain(operation: string, e: unknown, input: string): KernelFailure {
  // A trap (call_indirect mismatch, out-of-bounds access) is not an OCCT exception: the instance is suspect from here on.
  if (e instanceof WebAssembly.RuntimeError) trapped = e.message;
  let detail = errorText(e);
  try {
    const msg = oc?.getExceptionMessage?.(e);
    if (Array.isArray(msg)) detail = msg.map(String).join(": ");
  } catch {
    /* not an OCCT exception */
  }
  return new KernelFailure(operation, detail, input);
}

/** Frees `xs` on the way out of a failure: never on a trapped instance (its heap is suspect), and a failure to free
 *  never hides the failure being thrown, though a trap while freeing is latched as explain latches one. */
function freeAfterFailure(...xs: unknown[]): void {
  if (trapped) return;
  try {
    free(...xs);
  } catch (e) {
    latchTrap(e);
  }
}

/** Latches a trap as explain does, for a failure rethrown as it is. */
function latchTrap(e: unknown): void {
  if (e instanceof WebAssembly.RuntimeError) trapped = e.message;
}

/** A free-form segment as one OCCT edge: its Bézier pieces as one B-spline whose interior knots have the degree's
 *  multiplicity (exactly the pieces, joined end to end; rational with weights), so the curve grows one wall. Its first
 *  and last poles are `from` and `to`, where the wire's neighbours meet it. */
function bezierEdge(s: ProfileSegment & { kind: "bezier" }, world: (p: Vec2) => [number, number, number], from: Vec2, to: Vec2): Edge {
  return bsplineEdge(s, world, from, to, false)!;
}

/** The edges a surface extrude sweeps a free-form segment as. OCCT's offset (Thicken) refuses a face that is only C0
 *  inside, which a B-spline joined from Bézier pieces is by its knots however smoothly the pieces meet. So the joins
 *  are relaxed to C1 where the curve allows it exactly (a spline's pieces: one edge, one wall, as upstream); where it
 *  does not (an ellipse's rational quarters meet smoothly but not in their weights), each piece is an edge of its own,
 *  and its walls meet tangent to each other, which the offset takes as it takes a line running into an arc. */
function sheetEdges(s: ProfileSegment & { kind: "bezier" }, world: (p: Vec2) => [number, number, number], from: Vec2, to: Vec2): Edge[] {
  const smooth = bsplineEdge(s, world, from, to, true);
  if (smooth) return [smooth];
  let start = from;
  return s.pieces.map((piece, k) => {
    const end = k === s.pieces.length - 1 ? to : piece.at(-1)!;
    const one = { ...s, from: start, to: end, pieces: [piece], ...(s.weights ? { weights: [s.weights[k]!] } : {}) };
    const e = bezierEdge(one, world, start, end);
    start = end;
    return e;
  });
}

/** bezierEdge's B-spline; with `smooth`, its interior knots lowered to C1, or null when the curve is not C1 there. */
function bsplineEdge(s: ProfileSegment & { kind: "bezier" }, world: (p: Vec2) => [number, number, number], from: Vec2, to: Vec2, smooth: boolean): Edge | null {
  const o = getOC() as unknown as OcSpline;
  const degree = Math.max(...s.pieces.map((p) => p.length - 1));
  // Pieces of a lower degree are raised to the highest one (degree elevation), so one B-spline holds them all.
  const raised = s.pieces.map((p, k) => elevate(p, s.weights?.[k] ?? p.map(() => 1), degree));
  const poles: Vec2[] = [], weights: number[] = [];
  raised.forEach(([p, w], k) => p.forEach((q, i) => { if (k === 0 || i > 0) poles.push(q), weights.push(w[i]!); }));
  poles[0] = from, poles[poles.length - 1] = to;
  const n = raised.length;
  const pa = new o.NCollection_Array1_gp_Pnt(1, poles.length);
  poles.forEach((q, i) => {
    const g = new o.gp_Pnt(...world(q));
    pa.SetValue(i + 1, g);
    g.delete();
  });
  const ka = new o.NCollection_Array1_double(1, n + 1), ma = new o.NCollection_Array1_int(1, n + 1);
  for (let i = 0; i <= n; i++) ka.SetValue(i + 1, i), ma.SetValue(i + 1, i === 0 || i === n ? degree + 1 : degree);
  // The OCCT arrays and the builder are copied into the edge: freed here (the curve is held by the edge).
  const temp: { delete(): void }[] = [pa, ka, ma];
  let curve: unknown;
  if (s.weights) {
    const wa = new o.NCollection_Array1_double(1, weights.length);
    weights.forEach((w, i) => wa.SetValue(i + 1, w));
    temp.push(wa);
    curve = new o.Geom_BSplineCurve(pa, wa, ka, ma, degree, false, false);
  } else curve = new o.Geom_BSplineCurve(pa, ka, ma, degree, false);
  if (smooth && n > 1) {
    // Knot i joins piece i - 1 to piece i; removing one of its degree repeats keeps the curve exactly or fails.
    const c = curve as { RemoveKnot(index: number, mult: number, tol: number): boolean; delete(): void };
    let relaxed = degree > 1;
    for (let i = 2; relaxed && i <= n; i++) relaxed = c.RemoveKnot(i, degree - 1, SMOOTH_JOIN_MM);
    if (!relaxed) {
      for (const t of temp) t.delete();
      c.delete();
      return null;
    }
  }
  const maker = new o.BRepBuilderAPI_MakeEdge(curve);
  temp.push(maker);
  try {
    return new Edge(maker.Edge() as never);
  } finally {
    for (const t of temp) t.delete();
  }
}

/** A Bézier piece of degree `to` with the same curve (repeated degree elevation; homogeneous for a rational one). */
function elevate(p: readonly Vec2[], w: readonly number[], to: number): [Vec2[], number[]] {
  let h = p.map((q, i) => [q[0] * w[i]!, q[1] * w[i]!, w[i]!]);
  while (h.length - 1 < to) {
    const n = h.length - 1;
    h = Array.from({ length: n + 2 }, (_, i) => {
      const a = i / (n + 1);
      const prev = h[i - 1] ?? [0, 0, 0], cur = h[i] ?? [0, 0, 0];
      return [0, 1, 2].map((c) => a * prev[c]! + (1 - a) * cur[c]!);
    });
  }
  return [h.map((x) => [x[0]! / x[2]!, x[1]! / x[2]!] as Vec2), h.map((x) => x[2]!)];
}

/** How far a free-form sheet's curve may move when its joins are relaxed to C1 (sheetEdges): rounding only. */
const SMOOTH_JOIN_MM = 1e-9;

/** The OCCT classes bezierEdge builds with (replicad wraps none of them). */
interface OcSpline {
  NCollection_Array1_gp_Pnt: new (lo: number, hi: number) => { SetValue(i: number, v: unknown): void; delete(): void };
  NCollection_Array1_double: new (lo: number, hi: number) => { SetValue(i: number, v: number): void; delete(): void };
  NCollection_Array1_int: new (lo: number, hi: number) => { SetValue(i: number, v: number): void; delete(): void };
  gp_Pnt: new (x: number, y: number, z: number) => { delete(): void };
  Geom_BSplineCurve: new (...args: unknown[]) => unknown;
  BRepBuilderAPI_MakeEdge: new (c: unknown) => { Edge(): unknown; delete(): void };
}

/** Relative error OCCT's adaptive integration is run to on a body with a free-form face. */
const MEASURE_EPS = 1e-9;

/** Volume and centre of mass. OCCT's fixed-order Gauss integration is off by about 1e-5 of the volume over a spline's
 *  wall; a body with a free-form face is integrated by Gauss–Kronrod span by span instead (VolumePropertiesGK, exact to
 *  rounding on a spline's extrusion, measured 2026-11-18). Its surface area keeps the fixed-order integration: OCCT's
 *  adaptive SurfaceProperties wanders by 1e-3 over the same wall, and it has no Gauss–Kronrod surface variant.
 *  The wall a sweep leaves along a curve (BRepOffsetAPI_MakePipeShell) is a rational B-spline of degree 6 to 11 with
 *  its natural bounds: Gauss–Kronrod takes about 10 s a face to integrate it, and fixed order matches it to 1e-7 of the
 *  volume (measured 2026-12-20), so a body with a rational B-spline face is integrated by fixed order. A wrapped
 *  emboss's faces are non-rational B-splines trimmed by their outline, where fixed order is off by 1e-2 of the face's
 *  share: they keep Gauss–Kronrod. */
function volumeProperties(shape: Shape3D): { volume: number; centerOfMass: Vec3 } {
  const faces = shape.faces;
  const fixed = faces.every((f) => ANALYTIC_SURFACES.includes(f.geomType)) || faces.some(rationalSpline);
  free(...faces);
  if (fixed) {
    const props = measureShapeVolumeProperties(shape);
    return { volume: props.volume, centerOfMass: [...props.centerOfMass] as unknown as Vec3 };
  }
  const o = getOC() as unknown as OcProps;
  const props = new o.GProp_GProps();
  try {
    o.BRepGProp.VolumePropertiesGK(shape.wrapped, props, MEASURE_EPS, false, true, true, false, false);
    const c = props.CentreOfMass();
    try {
      return { volume: props.Mass(), centerOfMass: [c.X(), c.Y(), c.Z()] };
    } finally {
      c.delete();
    }
  } finally {
    props.delete();
  }
}

/** The surfaces OCCT's fixed-order integration measures exactly. */
const ANALYTIC_SURFACES: readonly string[] = ["PLANE", "CYLINDRE", "CONE", "SPHERE", "TORUS"];

/** Whether a face lies on a rational B-spline surface (a sweep's wall along a curve). */
function rationalSpline(f: ReplicadFace): boolean {
  if (f.geomType !== "BSPLINE_SURFACE") return false;
  const o = getOC() as unknown as OcRational;
  const adaptor = new o.BRepAdaptor_Surface(f.wrapped, true);
  try {
    return adaptor.IsURational() || adaptor.IsVRational();
  } finally {
    adaptor.delete();
  }
}

/** The OCCT surface adaptor rationalSpline reads (replicad wraps only the surface type). */
interface OcRational {
  BRepAdaptor_Surface: new (face: unknown, restriction: boolean) => { IsURational(): boolean; IsVRational(): boolean; delete(): void };
}

/** The OCCT property classes volumeProperties uses (replicad wraps only the fixed-order ones). */
interface OcProps {
  GProp_GProps: new () => { Mass(): number; CentreOfMass(): { X(): number; Y(): number; Z(): number; delete(): void }; Add(other: unknown, density: number): void; delete(): void };
  BRepGProp: {
    VolumePropertiesGK(s: unknown, p: unknown, eps: number, onlyClosed: boolean, isUseSpan: boolean, cgFlag: boolean, iFlag: boolean, skipShared: boolean): number;
    VolumeProperties(s: unknown, p: unknown, onlyClosed: boolean, skipShared: boolean, useTriangulation: boolean): void;
  };
}

export class ReplicadKernel implements GeometryKernel {
  extrude(profiles: readonly Profile[], frame: Frame, extent: Extent): { body: Body; topology: Topology } {
    refuseIfTrapped("extrude");
    const segments = profiles.flatMap((p) => [p.outer, ...p.holes]).flatMap((l) => l.segments);
    const summary = `${profiles.length} profile(s), ${segments.length} curves`;
    if (!profiles.length) throw new KernelFailure("extrude", "no profile to extrude", summary);
    for (const p of profiles) {
      const outer = p.outer.segments;
      if (outer.length < 3 && !outer.some((s) => s.kind !== "line")) throw new KernelFailure("extrude", "profile needs at least three points", `${outer.length} points`);
    }
    // A side below OCCT's tolerance collapses its wall: the solid would come out without it, or with two faces on one curve.
    const tiny = segments.find((s) => (s.kind === "circle" ? s.r : s.kind === "bezier" ? segmentLength(s) : Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1])) < MIN_LENGTH_MM);
    if (tiny) throw new KernelFailure("extrude", `profile side ${tiny.curveId} is shorter than ${MIN_LENGTH_MM} mm, so the extrusion would not have ${segments.length} walls and two caps`, summary);
    // Where the solid runs along the normal, from the plane: a symmetric extent is the total thickness, split evenly about
    // the plane (upstream's total_distance).
    const [low, high] = extent.type === "span" ? [extent.low, extent.high] : extent.type === "symmetric" ? [-extent.distance / 2, extent.distance / 2] : extent.direction === "negative" ? [-extent.distance, 0] : [0, extent.distance];
    const taper = extent.type === "span" && extent.taper ? extent.taper : null;
    let start = low;
    const length = high - low;
    if (!(length >= MIN_LENGTH_MM)) throw new KernelFailure("extrude", `extent must be at least ${MIN_LENGTH_MM} mm`, JSON.stringify(extent));
    // A side shorter than the least length is no side (OCCT does not return on a prism of ~1e-162 mm).
    const sides = taper && taper.some((t) => t !== 0) ? ([[low, taper[0]], [high, taper[1]]] as const).filter(([reach]) => Math.abs(reach) >= MIN_LENGTH_MM) : null;
    if (taper) {
      if (!taper.every((t) => Number.isFinite(t) && Math.abs(t) < MAX_TAPER_DEG)) throw new KernelFailure("extrude", "taper must be between −90° and 90°", JSON.stringify(extent));
      // Upstream: each side is drafted from the start plane, so both ends must not lie on one side of it.
      if (sides && (low > MIN_LENGTH_MM || high < -MIN_LENGTH_MM)) throw new KernelFailure("extrude", "not supported yet: a taper on two sides whose ends lie on one side of the start", JSON.stringify(extent));
      // OCCT's draft takes planes and cylinders (a line's wall and an arc's); upstream's tangent corner rule for a free
      // curve is not ported.
      const free = sides && segments.find((s) => s.kind === "bezier");
      if (free) throw new KernelFailure("extrude", `not supported yet: a taper of a profile with a spline or an ellipse (${free.curveId}); NuoCAD drafts walls of lines, arcs and circles`, summary);
    }
    if (sides) start = 0;
    const origin = add(frame.origin, frame.normal, start);
    // OCCT does not return on an infinite extrusion (an infinite distance, or an origin far out that the start
    // offset overflows): refuse before it is called. A huge finite one is OCCT's own fast failure.
    const coords = segments.flatMap((s) => (s.kind === "circle" ? [...s.center, s.r] : s.kind === "arc" ? [...s.from, ...s.to, ...s.mid] : s.kind === "bezier" ? [...s.from, ...s.to, ...s.pieces.flat(2), ...(s.weights?.flat() ?? [])] : [...s.from, ...s.to]));
    if (![length, ...origin, ...coords].every(Number.isFinite)) throw new KernelFailure("extrude", "extent, origin and profile must be finite", JSON.stringify(extent));
    // OCCT does not return on a prism of 1e308 mm either, nor on a zero direction: both are refused here.
    if ([length, ...origin, ...coords].some((x) => Math.abs(x) > MODELLING_RANGE_MM)) throw new KernelFailure("extrude", `extent, origin and profile must lie within ±${MODELLING_RANGE_MM} mm`, JSON.stringify(extent));
    if (!(Math.hypot(...frame.normal) > 0.5)) throw new KernelFailure("extrude", "the frame's normal must be a unit vector", JSON.stringify(frame.normal));
    let shape: Shape3D;
    try {
      // Faces are built from OCCT edges (a line, a three-point arc, a full circle per sketch curve), so each curve
      // grows exactly one wall; replicad's drawCircle would make a circle of two arcs and its wall of two faces.
      const world = (p: Vec2): [number, number, number] => add(add(origin, frame.xDir, p[0]), frame.yDir, p[1]) as [number, number, number];
      // A hole runs the other way round from its outer loop: an outline traced from outside already does, a circle
      // is turned by its axis.
      const wire = (loop: ProfileLoop, hole = false) => {
        const segs = loop.segments;
        const only = segs[0];
        const axis = frame.normal.map((x) => (hole ? -x : x)) as [number, number, number];
        if (segs.length === 1 && only?.kind === "circle") return assembleWire([makeCircle(only.r, world(only.center), axis)]);
        const first = segs[0];
        if (!first || first.kind === "circle") throw new KernelFailure("extrude", "a circle is a loop on its own", summary);
        let from = first.from;
        const edges = segs.map((s, i) => {
          if (s.kind === "circle") throw new KernelFailure("extrude", "a circle is a loop on its own", summary);
          // Consecutive pieces meet at one point, and the loop closes exactly at its start.
          const to = i === segs.length - 1 ? first.from : s.to;
          const e = s.kind === "arc" ? makeThreePointArc(world(from), world(s.mid), world(to)) : s.kind === "bezier" ? bezierEdge(s, world, from, to) : makeLine(world(from), world(to));
          from = to;
          return e;
        });
        return assembleWire(edges);
      };
      const along = (l: number) => new Vector([frame.normal[0] * l, frame.normal[1] * l, frame.normal[2] * l]);
      let solid: Shape3D | null = null;
      for (const p of profiles) {
        const face = () => makeFace(wire(p.outer), p.holes.map((h) => wire(h, true)));
        // Straight: one prism over the whole span. Tapered: each side drafted from the plane on its own, then joined
        // there (upstream extrude_tapered_between per side, joined per profile).
        const pieces = sides ? sides.map(([reach, deg]) => drafted(basicFaceExtrusion(face(), along(reach)) as unknown as Shape3D, origin, frame.normal, reach, deg)) : [basicFaceExtrusion(face(), along(length)) as unknown as Shape3D];
        for (const piece of pieces) solid = solid ? (solid.fuse(piece) as Shape3D) : piece;
      }
      shape = solid!;
      if (sides && (solidCount(shape.wrapped) < 1 || !validShape(shape))) throw new KernelFailure("extrude", TAPER_CLOSES, JSON.stringify(extent));
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      const failed = explain("extrude", e, `${summary}, extent ${JSON.stringify(extent)}`);
      // OCCT's draft fails without a word of why (Standard_NoSuchObject) when a wall leans past its neighbour.
      if (sides) throw new KernelFailure("extrude", `${TAPER_CLOSES} (${failed.detail})`, failed.inputSummary);
      throw failed;
    }
    const body: ReplicadBody = { __brand: "Body", shape };
    let topology: Topology;
    try {
      topology = this.extrudeTopology(shape, segments, frame, sides ? frame.origin : origin, sides ? [taper![0], taper![1]] : [0, 0]);
    } catch (e) {
      throw explain("extrude", e, `topology of ${summary}`);
    }
    // A profile below OCCT's tolerance collapses: a wall missing, or fewer faces than walls + caps for one simple profile.
    const roles = new Set(topology.faces.map((f) => f.role.replace(/#\d+$/, "")));
    const missing = segments.find((s) => !roles.has(`side:${s.curveId}`));
    // Two drafted sides that lean differently grow two walls per curve.
    const walls = sides && sides.length === 2 && Math.abs(sides[0]![1] + sides[1]![1]) > 1e-9 ? 2 : 1;
    const simple = profiles.length === 1 && !profiles[0]!.holes.length;
    if ((simple && topology.faces.length !== walls * segments.length + 2) || (simple && missing)) {
      throw new KernelFailure("extrude", `the extrusion has faces [${topology.faces.map((f) => f.role).join(", ")}], not ${segments.length} walls and two caps (a profile side below tolerance?)`, `${segments.length}-curve profile`);
    }
    return { body, topology };
  }

  /** Roles: `top` is the cap whose outward normal is +frame.normal, `bottom` the cap facing -frame.normal,
   *  `side:<curveId>` the wall grown from that profile curve (the curve a point on the face lies over). Edges:
   *  `<roleA>|<roleB>` of the two faces that share them, roles sorted. A role two faces would share is numbered
   *  `#2`, `#3`… after the first, in position order. Upstream's `start|top|bottom` cap rule is recorded as an open
   *  point in the guide (§6); the pilot uses two cap roles. A drafted wall (`taper`, degrees below and above `origin`'s
   *  plane) lies off its curve by its height times the taper's tangent: its curve is the one it lies that far from. */
  private extrudeTopology(shape: Shape3D, segments: readonly ProfileSegment[], frame: Frame, origin: Vec3, taper: readonly [number, number] = [0, 0]): Topology {
    const local = (p: Vec3): [number, number] => {
      const d: Vec3 = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
      return [dot(d, frame.xDir), dot(d, frame.yDir)];
    };
    const raw = shape.faces.map((f, index) => {
      const center = tuple(f.center), normal = tuple(f.normalAt());
      const along = dot(normal, frame.normal);
      let role: string;
      if (along > 1 - 1e-6) role = "top";
      else if (along < -1 + 1e-6) role = "bottom";
      else {
        const at = tuple(f.pointOnSurface(0.5, 0.5));
        const q = local(at);
        const h = dot([at[0] - origin[0], at[1] - origin[1], at[2] - origin[2]], frame.normal);
        const off = Math.abs(h * Math.tan(((h < 0 ? taper[0] : taper[1]) * Math.PI) / 180));
        let best = 0, bestD = Infinity;
        segments.forEach((s, i) => {
          const d = Math.abs(segmentDistance(s, q) - off);
          if (d < bestD) bestD = d, best = i;
        });
        role = `side:${segments[best]?.curveId ?? `s${best}`}`;
      }
      return { index, role, center, normal };
    });
    return namedTopology(shape, raw);
  }

  fillet(body: Body, edgeMidpoints: readonly Vec3[] | "all", radius: number, given?: FilletNames): { body: Body; topology: Topology } {
    refuseIfTrapped("fillet");
    const shape = brep(body, "fillet");
    if (!(radius >= MIN_LENGTH_MM) || !Number.isFinite(radius)) throw new KernelFailure("fillet", `radius must be finite and at least ${MIN_LENGTH_MM} mm`, `radius ${radius}`);
    const summary = `radius ${radius} on ${edgeMidpoints === "all" ? "all" : edgeMidpoints.length} edges`;
    try {
      // Every referenced edge must still be on the body: an earlier fillet may have rounded it away, and a
      // silent drop would build a different part than the one asked for.
      if (edgeMidpoints !== "all") {
        const missing = edgeMidpoints.findIndex((m) => new EdgeFinder().containsPoint([...m]).find(shape as never).length === 0);
        if (missing >= 0) throw new KernelFailure("fillet", `reference ${missing + 1} of ${edgeMidpoints.length} names an edge the body no longer has (rounded by an earlier fillet?)`, `edge at ${JSON.stringify(edgeMidpoints[missing])}`);
      }
      const picked =
        edgeMidpoints === "all"
          ? shape.edges
          : (new EdgeFinder().either(edgeMidpoints.map((m) => (f: EdgeFinder) => f.containsPoint([...m]))).find(shape as never) as unknown as Edge[]);
      const names: FilletNames = given ?? { topology: this.topology(body), blend: (replaced) => `blend(${replaced})` };
      const o = getOC() as unknown as OcFillet;
      // replicad's own fillet builder (filletShape), kept here for its history.
      const builder = new o.BRepFilletAPI_MakeFillet(shape.wrapped, o.ChFi3d_FilletShape.ChFi3d_Rational);
      const inputFaces = shape.faces;
      try {
        if (!picked.length) throw new KernelFailure("fillet", "no edge to round", summary);
        for (const e of picked) builder.Add(radius, e.wrapped);
        const made = cast(builder.Shape() as never) as unknown as Shape3D;
        const resultFaces = made.faces;
        try {
          const roles: (string | null)[] = resultFaces.map(() => null);
          const claim = (images: readonly OcShape[], role: string) => {
            for (const image of images) {
              const at = resultFaces.findIndex((r) => image.IsSame(r.wrapped));
              if (at >= 0 && roles[at] === null) roles[at] = role;
            }
          };
          // A face of the input keeps its role, trimmed or as it was.
          const inputRoles = new Map(names.topology.faces.map((f) => [f.index, f.role]));
          inputFaces.forEach((f, k) => {
            if (builder.IsDeleted(f.wrapped)) return;
            const modified = listed(builder.Modified(f.wrapped));
            claim(modified.length ? modified : [f.wrapped as unknown as OcShape], inputRoles.get(k) ?? `face:${k}`);
            free(...modified);
          });
          // A round is named after the edge it replaced (upstream `F<feature>:blend(<edge>)`).
          for (const e of picked) {
            const mid = tuple(e.pointAt(0.5));
            const edge = names.topology.edges.find((x) => dist(x.midpoint, mid) < EPS);
            const generated = listed(builder.Generated(e.wrapped));
            if (edge) claim(generated, names.blend(edge.role));
            free(...generated);
          }
          // A corner patch where rounds meet: after the corner it rounds (upstream names it after one of the edges).
          const raw = resultFaces.map((f, index) => {
            const center = tuple(f.center);
            let role = roles[index] ?? null;
            if (role === null) {
              // Only a face around a corner: anything else the history did not explain stays numbered.
              const corner = nearest(names.topology.vertices ?? [], center);
              role = corner && dist(corner.point, center) <= 2 * radius ? names.blend(corner.role) : `face:${index}`;
            }
            return { index, role: role as string, center, normal: tuple(f.normalAt()) };
          });
          return { body: { __brand: "Body", shape: made } as ReplicadBody, topology: namedTopology(made, raw) };
        } finally {
          free(...resultFaces);
        }
      } finally {
        free(...inputFaces, ...picked);
        builder.delete();
      }
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("fillet", e, summary);
    }
  }

  boolean(operation: BooleanOperation, target: RoledBody, tools: readonly RoledBody[]): BooleanResult {
    refuseIfTrapped("boolean");
    const summary = `${operation} of 1 target and ${tools.length} tool(s)`;
    if (operation !== "join" && operation !== "cut" && operation !== "intersect") throw new KernelFailure("boolean", `the operation must be join, cut or intersect, not ${JSON.stringify(operation)}`, summary);
    if (!tools.length) throw new KernelFailure("boolean", "no tool body to combine with", summary);
    const operands = [target, ...tools].map((x) => ({ shape: brep(x.body, "boolean"), roles: x.faceRoles }));
    try {
      // Only closed solids take part: a shell's faces would be dropped or swallowed without a word.
      const open = operands.findIndex((x) => solidCount(x.shape.wrapped) === 0);
      if (open >= 0) throw new KernelFailure("boolean", `${open === 0 ? "the target" : `tool ${open}`} is not a closed solid`, summary);
      const [t, ...rest] = operands as [(typeof operands)[number], ...typeof operands];
      let made: { shape: Shape3D; roles: (string | null)[] };
      if (operation === "intersect" && rest.length > 1) {
        // upstream intersection_tool_union: the tools act as one body.
        const [first, ...others] = rest as [(typeof rest)[number], ...typeof rest];
        const union = runBoolean("fuse", [first], others);
        try {
          made = runBoolean("common", [t], [{ shape: union.shape, roles: union.roles.map((r, k) => r ?? `face:${k}`) }]);
        } finally {
          free(union.shape);
        }
      } else made = runBoolean(operation === "join" ? "fuse" : operation === "cut" ? "cut" : "common", [t], rest);
      const pieces = solidCount(made.shape.wrapped);
      // The result is returned only as a body: an empty or invalid one is freed here.
      if (pieces === 0) {
        free(made.shape);
        return { body: null, topology: { faces: [], edges: [], vertices: [] }, pieces: 0 };
      }
      const check = new (getOC() as unknown as OcBoolean).BRepCheck_Analyzer(made.shape.wrapped, true);
      let valid: boolean;
      try {
        valid = check.IsValid();
      } finally {
        check.delete();
      }
      if (!valid) {
        free(made.shape);
        throw new KernelFailure("boolean", "the result is not a valid solid (the kernel could not resolve where the bodies meet)", summary);
      }
      const faces = made.shape.faces;
      let raw: { index: number; role: string; center: Vec3; normal: Vec3 }[];
      try {
        raw = faces.map((f, index) => ({ index, role: made.roles[index] ?? `face:${index}`, center: tuple(f.center), normal: tuple(f.normalAt()) }));
      } finally {
        free(...faces);
      }
      const body: ReplicadBody = { __brand: "Body", shape: made.shape };
      return { body, topology: namedTopology(made.shape, raw), pieces };
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("boolean", e, summary);
    }
  }

  transform(body: Body, m: readonly number[]): Body {
    refuseIfTrapped("transform");
    if (m.length !== 12 || !m.every(Number.isFinite)) throw new KernelFailure("transform", "the matrix must be 12 finite numbers", JSON.stringify(m));
    const o = getOC() as unknown as OcTransform;
    const trsf = new o.gp_Trsf();
    try {
      trsf.SetValues(m[0]!, m[1]!, m[2]!, m[3]!, m[4]!, m[5]!, m[6]!, m[7]!, m[8]!, m[9]!, m[10]!, m[11]!);
      const op = new o.BRepBuilderAPI_Transform((body as ReplicadBody).shape.wrapped, trsf, true, false);
      try {
        if (!op.IsDone()) throw new KernelFailure("transform", "the kernel could not move the body", "1 body");
        const shape = cast(op.Shape() as never) as unknown as Shape3D;
        const out: ReplicadBody = { __brand: "Body", shape };
        return out;
      } finally {
        op.delete();
      }
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("transform", e, "1 body");
    } finally {
      trsf.delete();
    }
  }

  meets(a: Body, b: Body): boolean {
    refuseIfTrapped("meets");
    const o = getOC() as unknown as OcBoolean;
    try {
      const d = new o.BRepExtrema_DistShapeShape(brep(a, "meets").wrapped, brep(b, "meets").wrapped);
      try {
        if (!d.IsDone()) throw new KernelFailure("meets", "the kernel could not measure the distance between the bodies", "two bodies");
        return d.InnerSolution() || d.Value() <= MIN_LENGTH_MM;
      } finally {
        d.delete();
      }
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("meets", e, "two bodies");
    }
  }

  distance(a: Body, b: Body, aFaces?: readonly number[], bFaces?: readonly number[], shift?: Vec3): BodyDistance {
    refuseIfTrapped("distance");
    const o = getOC() as unknown as OcBoolean;
    const summary = `two bodies${aFaces ? `, ${aFaces.length} face(s) of the first` : ""}${bFaces ? `, ${bFaces.length} face(s) of the second` : ""}${shift ? `, the first moved by ${JSON.stringify(shift)}` : ""}`;
    const made: unknown[] = [];
    try {
      // Only the faces asked for, as one compound: the rest of the body takes no part. A moved copy keeps the face order.
      const pick = (body: Body, faces: readonly number[] | undefined, which: string, by?: Vec3) => {
        let shape = brep(body, "distance");
        if (by) {
          shape = shape.clone().translate([by[0], by[1], by[2]]) as Shape3D;
          made.push(shape);
        }
        if (!faces) return shape.wrapped;
        const all = shape.faces;
        const bad = faces.find((k) => !Number.isInteger(k) || k < 0 || k >= all.length);
        if (bad !== undefined || !faces.length) {
          free(...all);
          throw new KernelFailure("distance", bad === undefined ? `no face of the ${which} body to measure from` : `the ${which} body has no face ${bad}`, summary);
        }
        const compound = makeCompound(faces.map((k) => all[k]!) as never);
        made.push(compound, ...all);
        return (compound as unknown as { wrapped: unknown }).wrapped;
      };
      const one = (x: unknown, y: unknown, whole: boolean): BodyDistance => {
        const d = new o.BRepExtrema_DistShapeShape(x, y);
        try {
          if (!d.IsDone() || d.NbSolution() < 1) throw new KernelFailure("distance", "the kernel could not measure the distance between the bodies", summary);
          const p1 = d.PointOnShape1(1), p2 = d.PointOnShape2(1);
          try {
            const inner = whole && d.InnerSolution();
            return { distance: inner ? 0 : d.Value(), from: [p1.X(), p1.Y(), p1.Z()], to: [p2.X(), p2.Y(), p2.Z()], inner };
          } finally {
            p1.delete(), p2.delete();
          }
        } finally {
          d.delete();
        }
      };
      const x = pick(a, aFaces, "first", shift), y = pick(b, bFaces, "second");
      if (aFaces || bFaces) return one(x, y, false);
      // OCCT tells one solid inside another (InnerSolution) only between two solids: a body a boolean left as a compound
      // (of one solid, as every cut and join answers, or of several after a disjoint join) would read the gap to its
      // nearest wall instead. So solid by solid, the nearest pair counting; a side without a solid (a sheet) as it is.
      const xs = explore(x as Occ, "TopAbs_SOLID"), ys = explore(y as Occ, "TopAbs_SOLID");
      try {
        let best: BodyDistance | undefined;
        for (const sx of xs.length ? xs : [x]) {
          for (const sy of ys.length ? ys : [y]) {
            const r = one(sx, sy, true);
            if (!best || r.distance < best.distance) best = r;
            if (best.inner) return best;
          }
        }
        return best!;
      } finally {
        freeAll(xs), freeAll(ys);
      }
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("distance", e, summary);
    } finally {
      free(...made);
    }
  }

  extrudeSheet(chains: readonly SegmentChain[], frame: Frame, extent: Extent): { body: Body; topology: Topology } {
    refuseIfTrapped("extrudeSheet");
    const segments = chains.flat();
    const summary = `${chains.length} chain(s), ${segments.length} curves`;
    if (!chains.length || chains.some((c) => !c.length)) throw new KernelFailure("extrudeSheet", "no curves to extrude", summary);
    // A curve below OCCT's tolerance collapses its wall: the sheet would come out without it.
    const tiny = segments.find((s) => sheetCurveLength(s) < MIN_LENGTH_MM);
    if (tiny) throw new KernelFailure("extrudeSheet", `curve ${tiny.curveId} is shorter than ${MIN_LENGTH_MM} mm, so it would grow no wall`, summary);
    const { start, length } = extentSpan(extent);
    if (!(length >= MIN_LENGTH_MM)) throw new KernelFailure("extrudeSheet", `extent must be at least ${MIN_LENGTH_MM} mm`, JSON.stringify(extent));
    const origin = add(frame.origin, frame.normal, start);
    // As extrude: OCCT does not return on an infinite or a far too long prism, nor on a zero direction.
    const coords = segments.flatMap(chainCoords);
    if (![length, ...origin, ...coords].every(Number.isFinite)) throw new KernelFailure("extrudeSheet", "extent, origin and curves must be finite", JSON.stringify(extent));
    if ([length, ...origin, ...coords].some((x) => Math.abs(x) > MODELLING_RANGE_MM)) throw new KernelFailure("extrudeSheet", `extent, origin and curves must lie within ±${MODELLING_RANGE_MM} mm`, JSON.stringify(extent));
    if (!(Math.hypot(...frame.normal) > 0.5)) throw new KernelFailure("extrudeSheet", "the frame's normal must be a unit vector", JSON.stringify(frame.normal));
    let shape: Shape3D;
    try {
      const world = (p: Vec2): [number, number, number] => add(add(origin, frame.xDir, p[0]), frame.yDir, p[1]) as [number, number, number];
      // One prism per chain, each turned to face the way upstream's walls face; several chains make one body.
      const sheets: Shape3D[] = [];
      try {
        for (const chain of chains) sheets.push(facingOut(prismOf(chainWire(chain, world, frame.normal, summary), frame.normal, length), chain, frame, origin));
        shape = sheets.length === 1 ? sheets[0]! : (makeCompound(sheets) as unknown as Shape3D);
      } catch (e) {
        latchTrap(e);
        freeAfterFailure(...sheets);
        throw e;
      }
      // A compound holds its own references to the sheets' shapes.
      if (sheets.length > 1) free(...sheets);
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("extrudeSheet", e, `${summary}, extent ${JSON.stringify(extent)}`);
    }
    // The sheet is freed on any way out but the one that returns it.
    let topology: Topology;
    try {
      topology = sheetTopology(shape, segments, frame, origin, length);
    } catch (e) {
      const failure = explain("extrudeSheet", e, `topology of ${summary}`);
      freeAfterFailure(shape);
      throw failure;
    }
    const roles = new Set(topology.faces.map((f) => f.role.replace(/#\d+$/, "")));
    const missing = segments.find((s) => !roles.has(`side:${s.curveId}`));
    if (missing) {
      freeAfterFailure(shape);
      throw new KernelFailure("extrudeSheet", `the sheet has faces [${topology.faces.map((f) => f.role).join(", ")}], none grown from curve ${missing.curveId} (a curve below tolerance?)`, summary);
    }
    const body: ReplicadBody = { __brand: "Body", shape };
    return { body, topology };
  }

  thicken(body: Body, thickness: number, symmetric: boolean, roles: Topology): { body: Body; topology: Topology } {
    refuseIfTrapped("thicken");
    const shape = brep(body, "thicken");
    const summary = `thickness ${thickness}${symmetric ? ", symmetric" : ""}`;
    if (!(Number.isFinite(thickness) && Math.abs(thickness) >= MIN_LENGTH_MM && Math.abs(thickness) <= MODELLING_RANGE_MM)) {
      throw new KernelFailure("thicken", `the thickness must be finite, at least ${MIN_LENGTH_MM} mm either way and within ±${MODELLING_RANGE_MM} mm`, summary);
    }
    let out: Shape3D;
    const made: (FacePoints & { role: string })[] = [];
    try {
      if (openEdgeCount(shape) === 0) throw new KernelFailure("thicken", "the body is closed: Thicken makes a solid of a surface body (one with open edges)", summary);
      const collapse = collapseError(shape, thickness, symmetric, roles);
      if (collapse) throw new KernelFailure("thicken", collapse, summary);
      // Each shell on its own (a profile's outer loop and its hole are two): each closes into a solid of its own.
      const shells = shellsOf(shape);
      // Every solid built is freed on any way out but the one that returns it (a compound holds its own references).
      const solids: Shape3D[] = [];
      try {
        try {
          for (const shell of shells) solids.push(thickShell(shell, thickness, symmetric, roles, made));
        } catch (e) {
          latchTrap(e);
          freeAfterFailure(...shells);
          throw e;
        }
        freeAll(shells);
        const overlap = solids.map(selfCrossError).find((x) => x !== null) ?? overlapError(solids);
        if (overlap) throw new KernelFailure("thicken", overlap, summary);
        if (solids.length === 1) out = solids[0]!;
        else {
          out = makeCompound(solids) as unknown as Shape3D;
          free(...solids);
        }
      } catch (e) {
        latchTrap(e);
        freeAfterFailure(...solids);
        throw e;
      }
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("thicken", e, summary);
    }
    // The solid is freed on any way out but the one that returns it.
    let topology: Topology;
    try {
      const open = openEdgeCount(out);
      const volume = volumeProperties(out).volume;
      if (open || !(volume > 0)) throw new KernelFailure("thicken", `the thickened body does not close (${open} open edges, volume ${volume.toPrecision(6)} mm³): its offset faces meet or cross each other; thicken by less`, summary);
      topology = thickTopology(out, made);
    } catch (e) {
      const failure = e instanceof KernelFailure ? e : explain("thicken", e, `topology of the ${summary} result`);
      freeAfterFailure(out);
      throw failure;
    }
    const result: ReplicadBody = { __brand: "Body", shape: out };
    return { body: result, topology };
  }

  openEdges(body: Body): number {
    refuseIfTrapped("openEdges");
    if (isMeshBody(body)) return body.defects.open + body.defects.overShared;
    const { shape } = body as ReplicadBody;
    try {
      return openEdgeCount(shape);
    } catch (e) {
      throw explain("openEdges", e, "open edges");
    }
  }

  // Measuring and reading topology run OCCT code too: a trap there latches like one in a build.
  measure(body: Body): Measures {
    refuseIfTrapped("measure");
    if (isMeshBody(body)) return measureMesh(body.mesh);
    const { shape } = body as ReplicadBody;
    try {
      // A surface body encloses nothing: no volume and no centre of mass (upstream measure_sheet leaves both out).
      const closed = openEdgeCount(shape) === 0;
      const props = closed ? volumeProperties(shape) : null;
      const [min, max] = shape.boundingBox.bounds;
      return {
        closed,
        volume_mm3: props ? props.volume : null,
        area_mm2: measureArea(shape),
        center_of_mass: props ? props.centerOfMass : null,
        bbox: { min: [...min] as unknown as Vec3, max: [...max] as unknown as Vec3 },
        faces: shape.faces.length,
        edges: shape.edges.length,
      };
    } catch (e) {
      throw explain("measure", e, "body measures");
    }
  }

  tessellate<P extends TessellationPurpose>(body: Body, purpose: P, tolerance = 0.01): TessellationFor<P> {
    refuseIfTrapped("tessellate");
    // Checked here as well as by the type: a plain-JS caller of the old tessellate(body, tolerance) would pass a number.
    if (purpose !== "display" && purpose !== "print") {
      throw new KernelFailure("tessellate", `the purpose must be "display" or "print", not ${JSON.stringify(purpose)}`, `purpose ${String(purpose)}`);
    }
    if (!(typeof tolerance === "number" && tolerance > 0 && Number.isFinite(tolerance))) {
      throw new KernelFailure("tessellate", `the tolerance must be a positive number of mm, not ${String(tolerance)}`, `${purpose}, tolerance ${String(tolerance)}`);
    }
    // A mesh body's display tessellation is its own triangles split at the creases; its print mesh is its triangles,
    // which must be closed.
    if (isMeshBody(body)) {
      if (purpose === "display") return displayMesh(body.mesh) as TessellationFor<P>;
      if (body.kind !== "body") {
        throw new KernelFailure("tessellate", `the body is a mesh surface (${body.defects.open} open edges, ${body.defects.overShared} edges run twice the same way): it encloses no volume, so it has no closed print mesh`, `print, tolerance ${tolerance}`);
      }
      const { positions, indices } = body.mesh;
      const { min, max } = measureMesh(body.mesh).bbox;
      const center: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
      const print: Tessellation = { purpose: "print", positions: Float32Array.from(positions), indices: Uint32Array.from(indices), faces: [{ start: 0, count: indices.length, center }] };
      return print as TessellationFor<P>;
    }
    const { shape } = body as ReplicadBody;
    if (purpose === "print") {
      // Checked before meshing, so the reason names the body's kind rather than the mesh's holes.
      let open: number;
      try {
        open = openEdgeCount(shape);
      } catch (e) {
        throw explain("tessellate", e, `${purpose}, tolerance ${tolerance}`);
      }
      if (open) throw new KernelFailure("tessellate", `the body is a surface body (${open} open edges): it encloses no volume, so it has no closed print mesh; Thicken makes a solid of it`, `print, tolerance ${tolerance}`);
    }
    let mesh: Tessellation;
    let gap = 0;
    try {
      // replicad tags each mesh group with its face's or edge's hash code; the topology order is shape.faces/edges.
      const faces = shape.faces;
      const faceAt = new Map(faces.map((f, k) => [f.hashCode, k]));
      const m = shape.mesh({ tolerance, angularTolerance: 0.3 });
      const faceRanges = faces.map((f) => ({ start: 0, count: 0, center: tuple(f.center) }));
      for (const g of m.faceGroups) {
        const k = faceAt.get(g.faceId);
        if (k !== undefined) faceRanges[k] = { ...faceRanges[k]!, start: g.start, count: g.count };
      }
      if (purpose === "print") {
        gap = weldGap(m.vertices, tolerance);
        mesh = { purpose: "print", ...weldWithin(m.vertices, m.triangles, faceRanges, gap) };
      } else {
        const edges = shape.edges;
        const edgeAt = new Map(edges.map((e, k) => [e.hashCode, k]));
        const em = shape.meshEdges({ tolerance, angularTolerance: 0.3 });
        const edgeRanges = edges.map((e) => ({ start: 0, count: 0, midpoint: tuple(e.pointAt(0.5)) }));
        for (const g of em.edgeGroups) {
          const k = edgeAt.get(g.edgeId);
          if (k !== undefined) edgeRanges[k] = { ...edgeRanges[k]!, start: g.start, count: g.count };
        }
        mesh = {
          purpose: "display",
          positions: Float32Array.from(m.vertices),
          normals: Float32Array.from(m.normals),
          indices: Uint32Array.from(m.triangles),
          faces: faceRanges,
          lines: Float32Array.from(em.lines),
          edges: edgeRanges,
        };
      }
    } catch (e) {
      throw explain("tessellate", e, `${purpose}, tolerance ${tolerance}`);
    }
    if (purpose === "print") {
      // Points closer than the gap become one: past the tolerance, features smaller than the gap would vanish unseen.
      if (gap > tolerance) {
        throw new KernelFailure("tessellate", `the body lies too far from the origin to print within ${tolerance} mm: its weld gap is ${gap.toPrecision(3)} mm; move it nearer the origin or ask for a coarser tolerance`, `print, tolerance ${tolerance}`);
      }
      // No triangles count no open edge, yet enclose nothing: a body far smaller than the weld gap welds to a point.
      if (!mesh.indices.length) {
        throw new KernelFailure("tessellate", "the print mesh is empty: welding left no triangles", `print, tolerance ${tolerance}`);
      }
      const { open, overShared } = edgeDefects(mesh.indices);
      if (open || overShared) {
        throw new KernelFailure("tessellate", `the print mesh is not closed: ${open} open edges, ${overShared} edges run twice the same way`, `print, tolerance ${tolerance}`);
      }
    }
    return mesh as TessellationFor<P>;
  }

  /** A closed mesh body rebuilt as a faceted solid (decision 44 of the extensions plan; upstream mesh.convert's standard
   *  method without its recognised cylinders): neighbouring triangles within `tolerance` mm of one plane joined into one
   *  flat face (src/mesh/facets.ts), the faces sewn within `tolerance` and closed into a solid. Refused for a mesh
   *  surface, for more than MAX_CONVERT_TRIANGLES triangles, and when the faces do not close. */
  meshToSolid(body: Body, tolerance: number): { body: Body; topology: Topology } {
    refuseIfTrapped("meshToSolid");
    if (!isMeshBody(body)) throw new KernelFailure("meshToSolid", "the body is not a mesh body", "a B-rep body");
    const triangles = body.mesh.indices.length / 3;
    const summary = `a mesh of ${triangles} triangles, tolerance ${tolerance} mm`;
    if (!(tolerance > 0 && tolerance <= 10)) throw new KernelFailure("meshToSolid", `the tolerance must be more than 0 and at most 10 mm, not ${tolerance}`, summary);
    if (body.kind !== "body") throw new KernelFailure("meshToSolid", `the mesh is not closed (${body.defects.open} open edges, ${body.defects.overShared} edges run twice the same way): only a closed mesh encloses a solid`, summary);
    if (triangles > MAX_CONVERT_TRIANGLES) throw new KernelFailure("meshToSolid", `the mesh has ${triangles} triangles, more than the ${MAX_CONVERT_TRIANGLES} a conversion takes`, summary);
    let shape: Shape3D;
    try {
      shape = facetedSolid(body.mesh, tolerance, summary);
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("meshToSolid", e, summary);
    }
    const open = openEdgeCount(shape);
    const volume = measureShapeVolumeProperties(shape).volume;
    if (open || !validShape(shape) || !(volume > 0)) {
      shape.delete();
      throw new KernelFailure("meshToSolid", open ? `the flat faces did not close into a solid: ${open} edges stayed open after sewing within ${tolerance} mm` : "the flat faces do not make a valid solid", summary);
    }
    // The solid holds what the mesh encloses, each face moved at most the tolerance: anything more lost or gained is a
    // shell that went (a void in no solid, shells that cross), never a conversion to report as done.
    const mesh = measureMesh(body.mesh);
    const enclosed = mesh.volume_mm3 ?? volume;
    if (Math.abs(volume - enclosed) > mesh.area_mm2 * tolerance + 1e-9 * enclosed) {
      shape.delete();
      throw new KernelFailure("meshToSolid", `the solid's volume (${volume.toFixed(3)} mm³) is not the mesh's (${enclosed.toFixed(3)} mm³): a shell of the mesh faces inward outside every other, or shells cross`, summary);
    }
    const result: ReplicadBody = { __brand: "Body", shape };
    // Named as an imported body's are (readStep): faces f1, f2… in the conversion's order, which the same mesh and
    // tolerance always give, and edges and corners by the faces that meet there, so later steps can take them.
    const raw = shape.faces.map((f, k) => ({ index: k, role: `f${k + 1}`, center: tuple(f.center), normal: tuple(f.normalAt()) }));
    return { body: result, topology: namedTopology(shape, raw) };
  }

  topology(body: Body): Topology {
    refuseIfTrapped("topology");
    // A mesh has no faces, edges or corners a step can name.
    if (isMeshBody(body)) return { faces: [], edges: [], vertices: [] };
    const { shape } = body as ReplicadBody;
    try {
      return {
        faces: shape.faces.map((f, index) => ({ index, role: `face:${index}`, center: tuple(f.center), normal: tuple(f.normalAt()) })),
        edges: shape.edges.map((e, index) => ({ index, role: `edge:${index}`, midpoint: tuple(e.pointAt(0.5)) })),
        vertices: cornersOf(shape).map((point, index) => ({ index, role: `vertex:${index}`, point })),
      };
    } catch (e) {
      throw explain("topology", e, "body topology");
    }
  }

  faceInside(body: Body, index: number): Vec3 | null {
    refuseIfTrapped("faceInside");
    const shape = brep(body, "faceInside");
    try {
      const faces = shape.faces;
      try {
        const face = faces[index];
        return face ? insidePoint(face) : null;
      } finally {
        free(...faces);
      }
    } catch (e) {
      throw explain("faceInside", e, `face ${index}`);
    }
  }

  edgeCurve(body: Body, at: Vec3): EdgeCurve | null {
    refuseIfTrapped("edgeCurve");
    const shape = brep(body, "edgeCurve");
    try {
      const found = new EdgeFinder().containsPoint([...at]).find(shape as never) as unknown as ReplicadEdge[];
      try {
        return found[0] ? curveOf(found[0]) : null;
      } finally {
        free(...found);
      }
    } catch (e) {
      throw explain("edgeCurve", e, `edge at ${JSON.stringify(at)}`);
    }
  }

  faceGeometry(body: Body, at: Vec3): FaceGeometry | null {
    refuseIfTrapped("faceGeometry");
    const shape = brep(body, "faceGeometry");
    try {
      const face = faceAt(shape, at);
      if (!face) return null;
      try {
        // Reading a wire frees the face it is read from (replicad), so the plane is read first and each wire from a copy.
        const plane = face.geomType === "PLANE" ? { origin: insidePoint(face), normal: tuple(face.normalAt()) } : null;
        const wires = [(face.clone() as ReplicadFace).outerWire(), ...(face.clone() as ReplicadFace).innerWires()];
        try {
          const loops = wires.map((w) => {
            const edges = w.edges;
            try {
              return edges.map((e) => curveOf(e as unknown as ReplicadEdge));
            } finally {
              free(...edges);
            }
          });
          return { plane, loops };
        } finally {
          free(...wires);
        }
      } finally {
        free(face);
      }
    } catch (e) {
      throw explain("faceGeometry", e, `face at ${JSON.stringify(at)}`);
    }
  }

  faceSurfaces(body: Body): FaceSurface[] {
    refuseIfTrapped("faceSurfaces");
    const shape = brep(body, "faceSurfaces");
    try {
      const faces = shape.faces;
      try {
        return faces.map((f) => surfaceOf(f));
      } finally {
        free(...faces);
      }
    } catch (e) {
      throw explain("faceSurfaces", e, "body faces");
    }
  }

  faceDescriptors(body: Body): FaceDescriptor[] {
    refuseIfTrapped("faceDescriptors");
    const shape = brep(body, "faceDescriptors");
    try {
      const faces = shape.faces;
      try {
        return faces.map((f) => descriptorOf(f));
      } finally {
        free(...faces);
      }
    } catch (e) {
      throw explain("faceDescriptors", e, "body faces");
    }
  }

  facesAt(body: Body, at: Vec3): number[] {
    refuseIfTrapped("facesAt");
    const shape = brep(body, "facesAt");
    try {
      // Upstream Body::size: the bounding box's diagonal, 1 for an empty or broken box.
      const [min, max] = shape.boundingBox.bounds;
      const diagonal = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
      const tolerance = Math.max((Number.isFinite(diagonal) && diagonal > 0 ? diagonal : 1) * 1e-4, 1e-5);
      const found = new FaceFinder().near([...at], tolerance).find(shape as never) as unknown as ReplicadFace[];
      const faces = shape.faces;
      try {
        return faces.flatMap((f, k) => (found.some((g) => g.isSame(f as never)) ? [k] : []));
      } finally {
        free(...faces, ...found);
      }
    } catch (e) {
      throw explain("facesAt", e, `faces at ${JSON.stringify(at)}`);
    }
  }

  faceSlab(body: Body, at: Vec3, from: number, to: number): { body: Body; topology: Topology } {
    refuseIfTrapped("faceSlab");
    const summary = `face at ${JSON.stringify(at)}, ${from} to ${to} mm`;
    if (![from, to, ...at].every(Number.isFinite) || [from, to, ...at].some((x) => Math.abs(x) > MODELLING_RANGE_MM)) throw new KernelFailure("faceSlab", `the offsets and the point must be finite and within ±${MODELLING_RANGE_MM} mm`, summary);
    if (!(to - from >= MIN_LENGTH_MM)) throw new KernelFailure("faceSlab", `the slab must be at least ${MIN_LENGTH_MM} mm thick`, summary);
    const shape = brep(body, "faceSlab");
    let made: Shape3D;
    let normal: Vec3;
    try {
      const face = faceAt(shape, at);
      if (!face) throw new KernelFailure("faceSlab", "no face of the body holds the point", summary);
      try {
        if (face.geomType !== "PLANE") throw new KernelFailure("faceSlab", `the face is ${face.geomType.toLowerCase()}, not flat`, summary);
        normal = unit(tuple(face.normalAt()));
        // The face moved off itself by `from`, then swept to `to`: a prism of its outline with its holes.
        const moved = face.clone().translate([normal[0] * from, normal[1] * from, normal[2] * from]) as unknown as ReplicadFace;
        try {
          const length = to - from;
          made = basicFaceExtrusion(moved as never, new Vector([normal[0] * length, normal[1] * length, normal[2] * length])) as unknown as Shape3D;
        } finally {
          free(moved);
        }
      } finally {
        free(face);
      }
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("faceSlab", e, summary);
    }
    try {
      const faces = made.faces;
      let raw: { index: number; role: string; center: Vec3; normal: Vec3 }[];
      try {
        let wall = 0;
        raw = faces.map((f, index) => {
          const n = tuple(f.normalAt());
          const along = dot(n, normal);
          const role = along > 1 - 1e-6 ? "top" : along < -1 + 1e-6 ? "bottom" : `wall:${wall++}`;
          return { index, role, center: tuple(f.center), normal: n };
        });
      } finally {
        free(...faces);
      }
      const slab: ReplicadBody = { __brand: "Body", shape: made };
      return { body: slab, topology: namedTopology(made, raw) };
    } catch (e) {
      throw explain("faceSlab", e, `topology of the slab, ${summary}`);
    }
  }

  wrap(profiles: readonly Profile[], frame: Frame, wall: CylinderAxis, from: number, to: number): { body: Body; topology: Topology } {
    refuseIfTrapped("wrap");
    const loops = profiles.flatMap((p) => [p.outer, ...p.holes]);
    const segments = loops.flatMap((l) => l.segments);
    const summary = `${profiles.length} profile(s), ${segments.length} curves, radius ${from} to ${to} mm round a wall of radius ${wall.radius} mm`;
    if (!profiles.length) throw new KernelFailure("wrap", "no profile to wrap", summary);
    const numbers = [from, to, wall.radius, ...wall.origin, ...wall.axis, ...frame.origin, ...frame.xDir, ...frame.yDir, ...frame.normal, ...segments.flatMap(segmentCoords)];
    if (!numbers.every(Number.isFinite) || numbers.some((x) => Math.abs(x) > MODELLING_RANGE_MM)) throw new KernelFailure("wrap", `the profiles, the frame and the wall must be finite and within ±${MODELLING_RANGE_MM} mm`, summary);
    if (!(wall.radius >= MIN_LENGTH_MM && from > 0 && to - from >= MIN_LENGTH_MM)) throw new KernelFailure("wrap", `the radii must run outward from above 0 by at least ${MIN_LENGTH_MM} mm, on a wall of at least ${MIN_LENGTH_MM} mm radius`, summary);
    const tiny = segments.find((g) => (g.kind === "circle" ? g.r : segmentLength(g)) < MIN_LENGTH_MM);
    if (tiny) throw new KernelFailure("wrap", `profile side ${tiny.curveId} is shorter than ${MIN_LENGTH_MM} mm`, summary);
    const map = wrapMap(frame, wall);
    // Each loop as rational Bézier pieces in the wall's (u, v), turned so an outline runs counter-clockwise there and a
    // hole clockwise: the face on the wall is then the inside of its outline.
    const placed = profiles.map((p) => ({ outer: wallLoop(p.outer, map, false), holes: p.holes.map((h) => wallLoop(h, map, true)) }));
    for (const p of placed) {
      const us = p.outer.flatMap((g) => g.pieces.flatMap((q) => q.pts.map((x) => x[0])));
      if (Math.max(...us) - Math.min(...us) >= 2 * Math.PI - 1e-9) throw new KernelFailure("wrap", "a profile reaches a whole turn round the wall", summary);
    }
    const o = getOC() as unknown as OcWrap;
    const temp: { delete(): void }[] = [];
    const keep = <T extends { delete(): void }>(x: T): T => (temp.push(x), x);
    let shape: Shape3D;
    try {
      const ax = keep(new o.gp_Ax3(keep(new o.gp_Pnt(...wall.origin)), keep(new o.gp_Dir(...wall.axis)), keep(new o.gp_Dir(...map.radial))));
      const surfaces = [from, to].map((rho) => keep(new o.Geom_CylindricalSurface(ax, rho)));
      const sewing = keep(new o.BRepBuilderAPI_Sewing(Math.max(1e-7, wall.radius * 1e-9), true, true, true, false));
      for (const p of placed) {
        const curves = [p.outer, ...p.holes].map((l) => l.map((g) => keep(bspline2d(o, g))));
        const wires = surfaces.map((surface) => curves.map((l) => edgeLoop(o, l, surface)));
        for (const [k, surface] of surfaces.entries()) {
          const [outer, ...holes] = wires[k]!;
          const maker = keep(new o.BRepBuilderAPI_MakeFace(surface, outer!, true));
          for (const h of holes) maker.Add(h);
          if (!maker.IsDone()) throw new KernelFailure("wrap", "a wrapped profile did not make a face on the wall", summary);
          sewing.Add(maker.Face());
        }
        // The side walls: each loop's curve on the one radius joined straight out to the same curve on the other.
        curves.forEach((_, l) => {
          const walls = keep(new o.BRepOffsetAPI_ThruSections(false, true, 1e-6));
          walls.AddWire(wires[0]![l]!);
          walls.AddWire(wires[1]![l]!);
          walls.Build(keep(new o.Message_ProgressRange()));
          if (!walls.IsDone()) throw new KernelFailure("wrap", "the side walls of a wrapped profile did not build", summary);
          sewing.Add(walls.Shape());
        });
      }
      sewing.Perform(keep(new o.Message_ProgressRange()));
      if (sewing.NbFreeEdges() > 0) throw new KernelFailure("wrap", "the wrapped profiles did not close into solids", summary);
      const sewed = sewing.SewedShape();
      // One shell per profile: each made a solid, turned to face out, and the solids joined.
      const shells: unknown[] = [];
      const explorer = keep(new o.TopExp_Explorer(sewed, o.TopAbs_ShapeEnum.TopAbs_SHELL, o.TopAbs_ShapeEnum.TopAbs_SHAPE));
      for (; explorer.More(); explorer.Next()) shells.push(o.TopoDS.Shell(explorer.Current()));
      if (shells.length !== profiles.length) throw new KernelFailure("wrap", `the wrapped profiles made ${shells.length} closed shells, not ${profiles.length}`, summary);
      let solid: Shape3D | null = null;
      for (const shell of shells) {
        const fix = keep(new o.ShapeFix_Solid());
        const piece = cast(fix.SolidFromShell(shell) as never) as unknown as Shape3D;
        solid = solid ? (solid.fuse(piece) as Shape3D) : piece;
      }
      shape = solid!;
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("wrap", e, summary);
    } finally {
      for (const t of temp.reverse()) t.delete();
    }
    if (!validShape(shape) || !(measureShapeVolumeProperties(shape).volume > 0)) throw new KernelFailure("wrap", "the wrapped profiles do not make a valid solid", summary);
    try {
      return { body: { __brand: "Body", shape } as ReplicadBody, topology: wrapTopology(shape, segments, map, wall, from, to) };
    } catch (e) {
      throw explain("wrap", e, `topology of ${summary}`);
    }
  }

  sweep(section: ProfileLoop, path: PlanarPath, binormal: Vec3): { body: Body; topology: Topology } {
    refuseIfTrapped("sweep");
    const summary = `a ${section.segments.length}-piece section along a ${path.segments.length}-piece path`;
    const segs = path.segments, frame = path.frame;
    if (!segs.length || !section.segments.length) throw new KernelFailure("sweep", "the path and the section need at least one piece each", summary);
    const numbers = [...binormal, ...frame.origin, ...segs.flatMap(segmentCoords), ...section.segments.flatMap(segmentCoords)];
    if (!numbers.every(Number.isFinite) || numbers.some((x) => Math.abs(x) > MODELLING_RANGE_MM)) throw new KernelFailure("sweep", `the path, the section and the binormal must be finite and within ±${MODELLING_RANGE_MM} mm`, summary);
    if (!(Math.hypot(...binormal) > 0.5)) throw new KernelFailure("sweep", "the binormal must be a unit vector", JSON.stringify(binormal));
    const tiny = [...segs, ...section.segments].find((s) => (s.kind === "circle" ? s.r : segmentLength(s)) < MIN_LENGTH_MM);
    if (tiny) throw new KernelFailure("sweep", `piece ${tiny.curveId} is shorter than ${MIN_LENGTH_MM} mm`, summary);
    const world = (p: Vec2): [number, number, number] => add(add(frame.origin, frame.xDir, p[0]), frame.yDir, p[1]) as [number, number, number];
    const o = getOC() as unknown as OcSweep;
    let shape: Shape3D;
    let raw: { index: number; role: string; center: Vec3; normal: Vec3 }[];
    try {
      // The section stands at the path's start, square to its tangent there.
      const { wire: spine, start, tangent } = pathWire(segs, world, frame.normal);
      let b = unit(binormal);
      b = unit(add(b, tangent, -dot(b, tangent)));
      if (!(Math.hypot(...b) > 0.5)) throw new KernelFailure("sweep", "the binormal runs along the path's tangent at its start", summary);
      const x = unit(cross(tangent, b));
      const at = (q: Vec2): [number, number, number] => add(add(start, x, q[0]), b, q[1]) as [number, number, number];
      const profile = loopWire(section, at, tangent);
      const builder = new o.BRepOffsetAPI_MakePipeShell(spine.wrapped);
      const dir = new o.gp_Dir(binormal[0], binormal[1], binormal[2]);
      try {
        builder.SetMode(dir);
        builder.Add(profile.wrapped, false, false);
        builder.Build();
        if (!builder.IsDone()) throw new KernelFailure("sweep", "the kernel could not sweep the section along the path", summary);
        if (!builder.MakeSolid()) throw new KernelFailure("sweep", "the sweep does not close into a solid", summary);
        shape = cast(builder.Shape() as never) as unknown as Shape3D;
        if (!validShape(shape)) {
          free(shape);
          throw new KernelFailure("sweep", "the sweep crosses itself: the path bends tighter than the section is wide, or runs across itself", summary);
        }
        // Each lateral face by the section piece it grew from (the builder's history); the caps by the builder's first and
        // last shapes.
        const faces = shape.faces;
        try {
          const roles: (string | null)[] = faces.map(() => null);
          const local = (p: Vec3): Vec2 => [dot(sub(p, start), x), dot(sub(p, start), b)];
          const edges = profile.edges;
          try {
            for (const e of edges) {
              const piece = nearestSegment(section.segments, local(tuple(e.pointAt(0.5))));
              for (const g of listed(builder.Generated(e.wrapped) as unknown as OcShapeList)) {
                const k = faces.findIndex((f) => g.IsSame(f.wrapped));
                if (k >= 0 && roles[k] === null) roles[k] = `side:${piece.curveId}`;
                g.delete?.();
              }
            }
          } finally {
            free(...edges);
          }
          const caps = [["start", builder.FirstShape()], ["end", builder.LastShape()]] as const;
          for (const [role, cap] of caps) {
            const k = faces.findIndex((f) => (cap as OcShape).IsSame(f.wrapped));
            if (k >= 0 && roles[k] === null) roles[k] = role;
            (cap as OcShape).delete?.();
          }
          raw = faces.map((f, index) => ({ index, role: roles[index] ?? `face:${index}`, center: tuple(f.center), normal: tuple(f.normalAt()) }));
        } finally {
          free(...faces);
        }
      } finally {
        dir.delete();
        builder.delete();
        free(spine, profile);
      }
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("sweep", e, summary);
    }
    try {
      return { body: { __brand: "Body", shape } as ReplicadBody, topology: namedTopology(shape, raw) };
    } catch (e) {
      throw explain("sweep", e, `topology of ${summary}`);
    }
  }

  sweepPath(section: SweepSection, path: SpacePath, orientation: SweepOrientation): { body: Body; topology: Topology } {
    refuseIfTrapped("sweep");
    const pieces = path.pieces, frame = section.frame;
    const loops = [section.outer, ...section.holes];
    const summary = `a ${section.outer.segments.length}-piece section${section.holes.length ? ` with ${section.holes.length} hole(s)` : ""} along a ${pieces.length}-piece path`;
    if (!pieces.length || pieces.length > MAX_PATH_PIECES) throw new KernelFailure("sweep", `the path needs 1…${MAX_PATH_PIECES} segments`, summary);
    if (loops.some((l) => !l.segments.length)) throw new KernelFailure("sweep", "every loop of the section needs at least one piece", summary);
    const direction = typeof orientation === "object" ? orientation.direction : null;
    const numbers = [...frame.origin, ...frame.xDir, ...frame.yDir, ...frame.normal, ...pieces.flatMap(pieceNumbers), ...loops.flatMap((l) => l.segments.flatMap(segmentCoords)), ...(direction ?? [])];
    if (!numbers.every(Number.isFinite) || numbers.some((x) => Math.abs(x) > MODELLING_RANGE_MM)) throw new KernelFailure("sweep", `the path and the section must be finite and within ±${MODELLING_RANGE_MM} mm`, summary);
    if (direction && !(Math.hypot(...direction) > 1e-9)) throw new KernelFailure("sweep", "the sweep orientation direction must be a finite, non-zero vector", JSON.stringify(direction));
    if (pieces.some((p) => !(pieceLength(p) >= MIN_LENGTH_MM))) throw new KernelFailure("sweep", "a path segment has no direction", summary);
    const tiny = loops.flatMap((l) => l.segments).find((s) => (s.kind === "circle" ? s.r : segmentLength(s)) < MIN_LENGTH_MM);
    if (tiny) throw new KernelFailure("sweep", `piece ${tiny.curveId} is shorter than ${MIN_LENGTH_MM} mm`, summary);
    const n = unit(frame.normal);
    const tangents = pieces.flatMap((p) => (p.kind === "line" ? [pieceTangent(p, 0)] : Array.from({ length: 17 }, (_, i) => pieceTangent(p, i / 16))));
    // Upstream's path checks (sweep_path.rs at b01cd951): what a mode cannot follow is refused in its own words.
    if (orientation === "parallel" && tangents.some((t) => Math.abs(dot(t, n)) < Math.sin((5 * Math.PI) / 180))) {
      throw new KernelFailure("sweep", "kept parallel, the profile would lie along the sweep path: the path must keep crossing the profile's plane (by 5 deg or more)", summary);
    }
    if (direction) {
      const d = unit(direction);
      if (tangents.some((t) => Math.hypot(...add(t, d, -dot(t, d))) < 1e-3)) throw new KernelFailure("sweep", "the sweep path runs along the orientation direction", summary);
    }
    const start = pieceStart(pieces[0]!);
    if (orientation !== "parallel" && Math.abs(dot(pieceTangent(pieces[0]!, 0), n)) < 1e-6 && Math.abs(dot(sub(start, frame.origin), n)) < 1e-6 * Math.max(1, ...frame.origin.map(Math.abs))) {
      throw new KernelFailure("sweep", "the profile lies along the path where the sweep starts (its plane holds the path's direction there), so carried along the path it would sweep no volume: draw the profile across the path", summary);
    }
    const closed = dist(pieceEnd(pieces[pieces.length - 1]!), start) < EPS;
    const world = (p: Vec2): [number, number, number] => add(add(frame.origin, frame.xDir, p[0]), frame.yDir, p[1]) as [number, number, number];
    const wallRole = section.wallRole ?? ((id: string) => `side:${id}`);
    const swept: RoledBody[] = [];
    try {
      for (const loop of loops) swept.push(this.sweepLoop(loop, world, n, pieces, closed, orientation, frame, wallRole, summary));
      let made: RoledBody = swept[0]!;
      if (swept.length > 1) {
        const cut = this.boolean("cut", swept[0]!, swept.slice(1));
        if (!cut.body || cut.pieces !== 1) {
          freeAfterFailure(cut.body ? (cut.body as ReplicadBody).shape : null);
          throw new KernelFailure("sweep", "the section's holes do not leave one solid: a hole reaches the outline", summary);
        }
        made = { body: cut.body, faceRoles: cut.topology.faces.map((f) => f.role) };
        free(...swept.map((s) => (s.body as ReplicadBody).shape));
        swept.length = 0;
        return { body: made.body, topology: cut.topology };
      }
      const shape = (made.body as ReplicadBody).shape;
      swept.length = 0;
      try {
        return { body: made.body, topology: namedTopology(shape, shape.faces.map((f, index) => {
          try {
            return { index, role: made.faceRoles[index] ?? `face:${index}`, center: tuple(f.center), normal: tuple(f.normalAt()) };
          } finally {
            f.delete();
          }
        })) };
      } catch (e) {
        throw explain("sweep", e, `topology of ${summary}`);
      }
    } catch (e) {
      freeAfterFailure(...swept.map((s) => (s.body as ReplicadBody).shape));
      if (e instanceof KernelFailure) throw e;
      throw explain("sweep", e, summary);
    }
  }

  /** One loop of a section swept along the path into a solid (sweepPath), its faces' roles in face order. */
  private sweepLoop(loop: ProfileLoop, world: (p: Vec2) => [number, number, number], normal: Vec3, pieces: readonly SpacePiece[], closed: boolean, orientation: SweepOrientation, frame: Frame, wallRole: (curveId: string) => string, summary: string): RoledBody {
    const o = getOC() as unknown as OcSweep;
    // Made inside the try, so a spine or section that will not build frees what was made before it.
    let spine: ReturnType<typeof assembleWire> | undefined, profile: ReturnType<typeof loopWire> | undefined, builder: InstanceType<OcSweep["BRepOffsetAPI_MakePipeShell"]> | undefined;
    const temp: { delete?: () => void }[] = [];
    try {
      const edges: ReturnType<typeof spaceEdge>[] = [];
      try {
        for (const p of pieces) edges.push(spaceEdge(p));
        spine = assembleWire(edges);
      } catch (e) {
        free(...edges);
        throw e;
      }
      profile = loopWire(loop, world, normal);
      builder = new o.BRepOffsetAPI_MakePipeShell(spine.wrapped);
      if (orientation === "perpendicular") builder.SetMode(false);
      else if (orientation === "parallel") {
        const pnt = new o.gp_Pnt(...frame.origin), dir = new o.gp_Dir(...normal), x = new o.gp_Dir(...frame.xDir);
        const ax = new o.gp_Ax2(pnt, dir, x);
        temp.push(pnt, dir, x, ax);
        builder.SetMode(ax);
      } else {
        const d = unit(orientation.direction);
        const dir = new o.gp_Dir(d[0], d[1], d[2]);
        temp.push(dir);
        builder.SetMode(dir);
      }
      // Upstream's corners are mitres: the walls run on to the plane that halves the corner.
      builder.SetTransitionMode(o.BRepBuilderAPI_TransitionMode.BRepBuilderAPI_RightCorner);
      builder.Add(profile.wrapped, false, false);
      builder.Build();
      if (!builder.IsDone()) throw new KernelFailure("sweep", "the kernel could not sweep the section along the path", summary);
      if (!builder.MakeSolid()) throw new KernelFailure("sweep", "the sweep does not close into a solid", summary);
      const shape = cast(builder.Shape() as never) as unknown as Shape3D;
      if (solidCount(shape.wrapped) !== 1 || !validShape(shape)) {
        free(shape);
        // OCCT's mitres (RightCorner) break down for a section slanted to the path along a path of several corners,
        // which upstream's own mitre assembly (smlib_sweeps.rs cornered) builds: said apart from a real crossing.
        const slanted = orientation !== "parallel" && pieces.length > 2 && Math.abs(dot(pieceTangent(pieces[0]!, 0), normal)) < 1 - 1e-9;
        throw new KernelFailure("sweep", slanted ? "the kernel could not mitre the corners of this path for a section drawn slanted to it (not ported yet: upstream's own mitre assembly); draw the section square to the path where it starts, or the path with fewer corners" : "the sweep crosses itself: the path bends tighter than the section is wide, or runs across itself", summary);
      }
      const props = measureShapeVolumeProperties(shape);
      const volume = props.volume;
      props.delete();
      // No volume against the walls' area too: a section carried flat along the path (or one far off it) closes a shell
      // of real area round nothing. A real solid's volume is far above 1e-9 of its area to the 3/2 (a tube of the
      // thinnest section along the longest path is still 1e-7 of it).
      if (!(Math.abs(volume) > Math.max(MIN_LENGTH_MM ** 3, 1e-9 * measureArea(shape) ** 1.5))) {
        free(shape);
        throw new KernelFailure("sweep", "the profile lies in the path's own plane, so carried along the path it would stay in that plane and sweep no volume: draw the profile across the path", summary);
      }
      // Each wall by the section piece it grew from (the builder's history); the caps by the builder's first and last
      // shapes, an open path's only.
      const faces = shape.faces;
      try {
        const roles: (string | null)[] = faces.map(() => null);
        const local = (p: Vec3): Vec2 => [dot(sub(p, frame.origin), frame.xDir), dot(sub(p, frame.origin), frame.yDir)];
        const edges = profile.edges;
        try {
          for (const e of edges) {
            const piece = nearestSegment(loop.segments, local(tuple(e.pointAt(0.5))));
            for (const g of listed(builder.Generated(e.wrapped) as unknown as OcShapeList)) {
              const k = faces.findIndex((f) => g.IsSame(f.wrapped));
              if (k >= 0 && roles[k] === null) roles[k] = wallRole(piece.curveId);
              g.delete?.();
            }
          }
        } finally {
          free(...edges);
        }
        if (!closed) {
          for (const [role, cap] of [["start", builder.FirstShape()], ["end", builder.LastShape()]] as const) {
            const k = faces.findIndex((f) => (cap as OcShape).IsSame(f.wrapped));
            if (k >= 0 && roles[k] === null) roles[k] = role;
            (cap as OcShape).delete?.();
          }
        }
        return { body: { __brand: "Body", shape } as ReplicadBody, faceRoles: roles.map((r, i) => r ?? `face:${i}`) };
      } finally {
        free(...faces);
      }
    } finally {
      free(...temp, builder, spine, profile);
    }
  }

  revolve(section: ProfileLoop, frame: Frame, axis: PlanarAxis, angle: number): { body: Body; topology: Topology } {
    refuseIfTrapped("revolve");
    const summary = `a ${section.segments.length}-piece section turned ${angle}°`;
    if (!section.segments.length) throw new KernelFailure("revolve", "the section needs at least one piece", summary);
    const numbers = [angle, ...frame.origin, ...axis.origin, ...axis.direction, ...section.segments.flatMap(segmentCoords)];
    if (!numbers.every(Number.isFinite) || numbers.some((v) => Math.abs(v) > MODELLING_RANGE_MM)) throw new KernelFailure("revolve", `the section, the axis and the angle must be finite and within ±${MODELLING_RANGE_MM} mm`, summary);
    if (!(angle > 0 && angle <= 360)) throw new KernelFailure("revolve", "the angle must be more than 0 and at most 360 degrees", summary);
    const len = Math.hypot(...axis.direction);
    if (!(len > 0)) throw new KernelFailure("revolve", "the axis needs a direction", summary);
    const along: Vec2 = [axis.direction[0] / len, axis.direction[1] / len];
    // Every point of the section on one side of the axis (a piece may lie on it).
    const sideOf = (q: Vec2) => (q[0] - axis.origin[0]) * -along[1] + (q[1] - axis.origin[1]) * along[0];
    const sides = section.segments.flatMap((s) => segmentSamples(s)).map(sideOf);
    const tol = 1e-9 * Math.max(1, ...section.segments.flatMap(segmentCoords).map(Math.abs));
    const side = Math.max(...sides) > tol ? 1 : -1;
    if (sides.some((d) => d * side < -tol)) throw new KernelFailure("revolve", "the section crosses the axis: it must lie on one side of it", summary);
    const world = (p: Vec2): [number, number, number] => add(add(frame.origin, frame.xDir, p[0]), frame.yDir, p[1]) as [number, number, number];
    const axisAt = world(axis.origin), axisDir = unit(add(scale3(frame.xDir, along[0]), frame.yDir, along[1]));
    const o = getOC() as unknown as OcSweep;
    let shape: Shape3D;
    let raw: { index: number; role: string; center: Vec3; normal: Vec3 }[];
    try {
      const face = makeFace(loopWire(section, world, frame.normal));
      const pnt = new o.gp_Pnt(...axisAt), dir = new o.gp_Dir(...axisDir);
      const ax = new o.gp_Ax1(pnt, dir);
      const builder = new o.BRepPrimAPI_MakeRevol(face.wrapped, ax, (angle * Math.PI) / 180, false);
      try {
        shape = cast(builder.Shape() as never) as unknown as Shape3D;
        if (solidCount(shape.wrapped) === 0 || !validShape(shape)) {
          free(shape);
          throw new KernelFailure("revolve", "the turned section is not a valid solid", summary);
        }
        const faces = shape.faces;
        try {
          const caps = angle < 360 ? ([["start", builder.FirstShape()], ["end", builder.LastShape()]] as const) : [];
          // A face turned from a section piece: one of its points turned back into the section's plane lies on that piece.
          const perp: Vec2 = [-along[1] * side, along[0] * side];
          const back = (p: Vec3): Vec2 => {
            const d = sub(p, axisAt), a = dot(d, axisDir), r = Math.hypot(...add(d, axisDir, -a));
            return [axis.origin[0] + along[0] * a + perp[0] * r, axis.origin[1] + along[1] * a + perp[1] * r];
          };
          const revolved = section.segments.filter((s) => segmentSamples(s).some((q) => Math.abs(sideOf(q)) > tol));
          const candidates = revolved.length ? revolved : section.segments;
          raw = faces.map((f, index) => {
            const cap = caps.find(([, c]) => (c as OcShape).IsSame(f.wrapped));
            let role: string;
            if (cap) {
              role = cap[0];
            } else {
              const inside = strictInsidePoint(f);
              const sample2d = inside ? back(inside) : revolvedFacePoint2d(f, back);
              role = `side:${nearestSegment(candidates, sample2d).curveId}`;
            }
            return { index, role, center: tuple(f.center), normal: tuple(f.normalAt()) };
          });
          for (const [, c] of caps) (c as OcShape).delete?.();
        } finally {
          free(...faces);
        }
      } finally {
        builder.delete();
        ax.delete(), pnt.delete(), dir.delete();
        free(face);
      }
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("revolve", e, summary);
    }
    try {
      return { body: { __brand: "Body", shape } as ReplicadBody, topology: namedTopology(shape, raw) };
    } catch (e) {
      throw explain("revolve", e, `topology of ${summary}`);
    }
  }

  section(body: Body, frame: Frame, at?: Vec3): EdgeCurve[] {
    refuseIfTrapped("section");
    const shape = brep(body, "section");
    try {
      let face: ReplicadFace | null = null;
      if (at) {
        face = faceAt(shape, at);
        if (!face) return [];
      }
      const target = (face ?? shape) as unknown as { wrapped: unknown };
      const occ = getOC() as unknown as OcSection;
      // Every OCCT object made here is freed here: the WASM heap is fixed (refuseIfTrapped).
      const origin = new occ.gp_Pnt(...frame.origin), normal = new occ.gp_Dir(...frame.normal);
      const plane = new occ.gp_Pln(origin, normal);
      const op = new occ.BRepAlgoAPI_Section(target.wrapped, plane, true);
      let out: { edges?: ReplicadEdge[]; delete?: () => void } | undefined;
      try {
        out = cast(op.Shape() as never) as unknown as { edges?: ReplicadEdge[]; delete?: () => void };
        const edges = out.edges ?? [];
        try {
          return edges.map(curveOf);
        } finally {
          for (const e of edges) (e as { delete?: () => void }).delete?.();
        }
      } finally {
        out?.delete?.();
        op.delete?.();
        plane.delete?.();
        normal.delete?.();
        origin.delete?.();
        (face as { delete?: () => void } | null)?.delete?.();
      }
    } catch (e) {
      throw explain("section", e, `plane through ${JSON.stringify(frame.origin)}`);
    }
  }

  silhouette(body: Body, frame: Frame): EdgeCurve[] {
    refuseIfTrapped("silhouette");
    const shape = brep(body, "silhouette");
    try {
      const camera = new ProjectionCamera([...frame.origin], [...frame.normal], [...frame.xDir]);
      try {
        const { visible, hidden } = makeProjectedEdges(shape as never, camera, false) as unknown as { visible: ReplicadEdge[]; hidden?: ReplicadEdge[] };
        try {
          // HLR answers in the camera's own plane coordinates (x along xDir, y along the camera's y): laid back onto the frame.
          const axis = camera.yAxis;
          const yAxis = tuple(axis);
          free(axis);
          const flip = dot(yAxis, frame.yDir) < 0 ? -1 : 1;
          const lift = (p: Vec3): Vec3 => add(add(frame.origin, frame.xDir, p[0]), frame.yDir, flip * p[1]);
          return visible.map(curveOf).map((c) => liftCurve(c, lift, flip < 0 ? -1 : 1, frame.normal));
        } finally {
          free(...visible, ...(hidden ?? []));
        }
      } finally {
        free(camera);
      }
    } catch (e) {
      throw explain("silhouette", e, `along ${JSON.stringify(frame.normal)}`);
    }
  }

  readStep(bytes: Uint8Array, up: StepUp, frame: StepFrame = "file"): StepRead {
    refuseIfTrapped("readStep");
    const summary = `STEP file of ${bytes.length} bytes, ${up} up${frame === "part" ? ", each in its part's frame" : ""}`;
    if (frame !== "file" && frame !== "part") throw new KernelFailure("readStep", `frame must be "file" or "part", not ${JSON.stringify(frame)}`, summary);
    if (!(bytes instanceof Uint8Array) || !bytes.length) throw new KernelFailure("readStep", "the file is empty", summary);
    if (up !== "z" && up !== "y") throw new KernelFailure("readStep", `up must be "z" or "y", not ${JSON.stringify(up)}`, summary);
    const o = occ();
    const file = scratchFile("step");
    const temp: Occ[] = [];
    const keep = <T extends Occ>(x: T): T => (temp.push(x), x);
    let whole: Occ | null = null;
    // Every handle this read made, freed on the way out however it ends: the explorer's always, the bodies' when the
    // read fails before it hands them over.
    const explored: Occ[] = [];
    const shapes: StepShape[] = [];
    let done = false;
    try {
      o.FS.writeFile(file, bytes);
      const reader = keep(new o.STEPControl_Reader());
      const status = reader.ReadFile(file);
      if (status !== o.IFSelect_ReturnStatus.IFSelect_RetDone) {
        throw new KernelFailure("readStep", "OCCT could not read the file as STEP (ISO 10303-21)", summary);
      }
      reader.TransferRoots(keep(new o.Message_ProgressRange()));
      whole = reader.OneShape();
      if (!whole || whole.IsNull()) throw new KernelFailure("readStep", "the file holds no shape OCCT can read", summary);
      const solids = exploreAvoiding(whole, "TopAbs_SOLID", null);
      explored.push(...solids);
      const shells = exploreAvoiding(whole, "TopAbs_SHELL", "TopAbs_SOLID");
      explored.push(...shells);
      const looseFaces = exploreAvoiding(whole, "TopAbs_FACE", "TopAbs_SHELL");
      explored.push(...looseFaces);
      const looseEdges = exploreAvoiding(whole, "TopAbs_EDGE", "TopAbs_FACE");
      explored.push(...looseEdges);
      const leftOut = looseFaces.length + looseEdges.length;
      // Each solid's and shell's entity in the file (#id), in the order solids then shells.
      const entities = stepEntities(reader, solids, shells, keep);
      const add = (handle: Occ, solid: boolean, entity: number | null, at: Occ) => {
        // Where the file places it: the location the explorer composed down the file's tree (an assembly's placements).
        const location = locationOf(at);
        // In its part's frame: the same shape with that location taken off (the part as its product defines it).
        const own = frame === "part" && location ? keep(at.Located(keep(new o.TopLoc_Location()))) : null;
        const placedHandle = own ? (handle === at ? own : keep(new o.ShapeFix_Solid()).SolidFromShell(o.TopoDS.Shell(own))) : handle;
        if (own && placedHandle !== own) temp.push(placedHandle);
        let shape = cast(placedHandle as never) as unknown as Shape3D;
        // A body of tessellated geometry (AP242 TESSELLATED_SOLID or SHELL: faces holding triangles and no surface, which
        // OCCT reads by default) comes in as a mesh body (step M5), its triangles joined where their points are equal.
        const tessellated = triangulatedMesh(shape);
        if (tessellated) {
          free(shape);
          const mesh = up === "y" && frame === "file" ? mapMesh(tessellated, (x, y, z) => [x, 0 - z, y]) : tessellated;
          const body = meshBody(mesh);
          shapes.push({ body, topology: { faces: [], edges: [], vertices: [] }, solid: body.kind === "body", valid: true, entity, location });
          return;
        }
        try {
          if (up === "y" && frame === "file") shape = turnYUp(shape);
          const faces = shape.faces;
          const raw = faces.map((f, k) => ({ index: k, role: `f${k + 1}`, center: tuple(f.center), normal: tuple(f.normalAt()) }));
          free(...faces);
          const topology = namedTopology(shape, raw);
          shapes.push({ body: { __brand: "Body", shape } as ReplicadBody, topology, solid, valid: validShape(shape), entity, location });
        } catch (e) {
          free(shape);
          throw e;
        }
      };
      solids.forEach((solid, k) => add(solid, true, entities[k] ?? null, solid));
      // A shell that closes is a solid the file did not say was one (some writers leave the solid out): made one, so it
      // has a volume, and numbered with the solids, before the open ones, which are surface bodies.
      const closed = shells.map((shell) => {
        const probe = cast(shell as never) as unknown as Shape3D;
        try {
          return openEdgeCount(probe) === 0;
        } finally {
          free(probe);
        }
      });
      shells.forEach((shell, j) => {
        if (!closed[j]) return;
        const fix = keep(new o.ShapeFix_Solid());
        add(keep(fix.SolidFromShell(o.TopoDS.Shell(shell))), true, entities[solids.length + j] ?? null, shell);
      });
      shells.forEach((shell, j) => {
        if (!closed[j]) add(shell, false, entities[solids.length + j] ?? null, shell);
      });
      if (!shapes.length) throw new KernelFailure("readStep", leftOut ? `the file holds no solid or shell, only ${leftOut} loose faces and edges` : "the file holds no solid or shell", summary);
      done = true;
      return { shapes, leftOut };
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw stepOutOfMemory(explain("readStep", e, summary), bytes.length);
    } finally {
      try {
        o.FS.unlink(file);
      } catch {
        /* never written */
      }
      // The explorer's handles: each body holds a cast of its own.
      freeAll(explored);
      if (!done) free(...shapes.flatMap((x) => (isMeshBody(x.body) ? [] : [(x.body as ReplicadBody).shape])));
      for (const t of temp.reverse()) t.delete();
      whole?.delete?.();
    }
  }

  writeStep(product: string, bodies: readonly StepBody[]): string {
    refuseIfTrapped("writeStep");
    const summary = `${bodies.length} bodies as ${JSON.stringify(product)}`;
    if (!bodies.length) throw new KernelFailure("writeStep", "no body to write", summary);
    return this.writeXcaf("writeStep", summary, (w) => {
      // One part (upstream's flat export): the bodies are its shape, each a named sub-shape.
      w.part(product, bodies);
    });
  }

  writeStepAssembly(products: readonly StepProduct[], root: number): string {
    refuseIfTrapped("writeStepAssembly");
    const summary = `an assembly of ${products.length} products`;
    if (!products[root]) throw new KernelFailure("writeStepAssembly", `no product ${root} to write`, summary);
    return this.writeXcaf("writeStepAssembly", summary, (w, o, tool, keep) => {
      // Each product once, however often it is placed: its label, or null when it holds nothing to write.
      const labels = new Map<number, Occ | null>();
      const label = (i: number, depth: number): Occ | null => {
        if (labels.has(i)) return labels.get(i)!;
        const p = products[i];
        if (!p || depth > MAX_PLACEMENT_DEPTH) throw new KernelFailure("writeStepAssembly", p ? `the assembly is more than ${MAX_PLACEMENT_DEPTH} levels deep, or holds itself` : `a product is placed that is not in the list (${i})`, summary);
        labels.set(i, null);
        const kids: { label: Occ; placement: readonly number[]; name: string }[] = [];
        for (const c of p.children) {
          const l = label(c.product, depth + 1);
          if (l) kids.push({ label: l, placement: c.placement, name: c.name });
        }
        let made: Occ | null = null;
        if (!kids.length) made = p.bodies.length ? w.part(p.name, p.bodies) : null;
        else {
          made = tool.NewShape();
          o.TDataStd_Name.Set(made, w.text(p.name));
          // An assembly's shape is its components': its own bodies are a part of its name, placed where it stands.
          if (p.bodies.length) w.place(made, w.part(p.name, p.bodies), IDENTITY_MAT, p.name);
          for (const k of kids) w.place(made, k.label, k.placement, k.name);
        }
        labels.set(i, made);
        return made;
      };
      if (!label(root, 0)) throw new KernelFailure("writeStepAssembly", "the assembly holds no body to write", summary);
      tool.UpdateAssemblies();
    });
  }

  /** An XCAF document built by `fill` and written as STEP (AP242, mm, names kept, the bodies' and faces' looks as
   *  colours, no layers): its text. */
  private writeXcaf(op: string, summary: string, fill: (w: XcafWriter, o: Occ, tool: Occ, keep: <T extends Occ>(x: T) => T) => void): string {
    const o = occ();
    const file = scratchFile("step");
    const temp: Occ[] = [];
    const keep = <T extends Occ>(x: T): T => (temp.push(x), x);
    const text = (t: string) => keep(new o.TCollection_ExtendedString(t, true));
    const copies: Shape3D[] = [];
    try {

      const doc = keep(new o.TDocStd_Document(text("XmlOcaf")));
      o.XCAFDoc_ShapeTool.SetAutoNaming(false);
      const tool = o.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
      // Two bodies may hold one shape (a STEP file imported twice shares the bodies the replayer read once): the second a
      // copy, so each is its own sub-shape and keeps its own name.
      const shapes: Occ[] = [];
      // Looks (extensions plan AP3; upstream step_out.rs export_body): a body's on each of its solids' or shells' labels, a
      // face's on the face's own label, as surface colours with their opacity. OCCT writes each as a STYLED_ITEM of the
      // solid or the ADVANCED_FACE (COLOUR_RGB, and SURFACE_STYLE_TRANSPARENT when see-through). The colour tool is made
      // for the first look, and the writer's colour mode is on only then.
      let colors: Occ | null = null;
      const paint = (label: Occ, l: StepLook) => {
        colors ??= o.XCAFDoc_DocumentTool.ColorTool(doc.Main());
        // OCCT's colours are linear RGB, and its writer turns them into sRGB for the file (measured 2026-12-20: 0x20/255 given
        // as is came out 0.389): the look's sRGB is made linear first, so the file holds the look's own values (upstream's).
        const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        const [r, g, bl] = [1, 3, 5].map((i) => linear(parseInt(l.color.slice(i, i + 2), 16) / 255)) as [number, number, number];
        colors.SetColor(label, keep(new o.Quantity_ColorRGBA(r, g, bl, Math.min(1, Math.max(0, l.opacity)))), o.XCAFDoc_ColorType.XCAFDoc_ColorSurf);
      };
      const w: XcafWriter = {
        text,
        part: (name, bodies) => {
          const builder = keep(new o.TopoDS_Builder());
          const compound = keep(new o.TopoDS_Compound());
          builder.MakeCompound(compound);
          const mine: Occ[] = [];
          // Each body's replicad shape (null for a mesh body), whose faces in topology order are the indices a face look names.
          const exact: (Shape3D | null)[] = [];
          for (const b of bodies) {
            // A mesh body goes in as tessellated geometry (step M5): a shape whose faces hold its triangles, which the
            // writer (write.step.tessellated 2, OCCT's default) writes as TESSELLATED_SOLID or TESSELLATED_SHELL beside
            // the B-reps.
            if (isMeshBody(b.body)) {
              const tessellated = meshShape(b.body.mesh, b.body.kind === "body");
              copies.push(tessellated);
              const t = tessellated.wrapped as unknown as Occ;
              shapes.push(t);
              mine.push(t);
              exact.push(null);
              continue;
            }
            const shape = (b.body as ReplicadBody).shape;
            const wrapped = shape.wrapped as unknown as Occ;
            if (!shapes.some((x) => x.IsSame(wrapped))) {
              shapes.push(wrapped);
              mine.push(wrapped);
              exact.push(shape);
              continue;
            }
            // replicad's clone() wraps the same shape again; a transform that copies (translate) makes new topology.
            const copy = shape.clone().translate([0, 0, 0]) as Shape3D;
            copies.push(copy);
            shapes.push(copy.wrapped as unknown as Occ);
            mine.push(copy.wrapped as unknown as Occ);
            exact.push(copy);
          }
          for (const x of mine) builder.Add(compound, x);
          // The compound is the part's shape, each body a named sub-shape, which OCCT writes as the name of its
          // MANIFOLD_SOLID_BREP or SHELL_BASED_SURFACE_MODEL.
          const top = tool.AddShape(compound, false, false);
          o.TDataStd_Name.Set(top, text(name));
          // A body whose shape is a compound (a fillet's or a boolean's answer) names each solid in it, or each shell when
          // it holds none: OCCT writes a name only on a solid's or shell's own entity, never on a compound's.
          bodies.forEach((b, k) => {
            const shape = mine[k]!;
            const kind = shape.ShapeType();
            const single = kind !== o.TopAbs_ShapeEnum.TopAbs_COMPOUND && kind !== o.TopAbs_ShapeEnum.TopAbs_COMPSOLID;
            let parts = single ? [shape] : exploreAvoiding(shape, "TopAbs_SOLID", null);
            if (!parts.length) parts = exploreAvoiding(shape, "TopAbs_SHELL", "TopAbs_SOLID");
            if (!single) temp.push(...parts);
            for (const part of parts.length ? parts : [shape]) {
              const label = tool.AddSubShape(top, part);
              if (!label.IsNull()) {
                o.TDataStd_Name.Set(label, text(b.name));
                if (b.look) paint(label, b.look);
              }
            }
            const own = exact[k];
            if (b.faces?.length && own) {
              // The body's faces in topology order (the index a look names), each a sub-shape of the part it lies in.
              const faces = own.faces;
              try {
                for (const [index, look] of b.faces) {
                  const face = faces[index];
                  if (!face) continue;
                  const label = tool.AddSubShape(top, face.wrapped as unknown as Occ);
                  if (!label.IsNull()) paint(label, look);
                }
              } finally {
                free(...faces);
              }
            }
          });
          return top;
        },
        place: (assembly, child, m, name) => {
          const trsf = keep(new o.gp_Trsf());
          trsf.SetValues(m[0]!, m[1]!, m[2]!, m[3]!, m[4]!, m[5]!, m[6]!, m[7]!, m[8]!, m[9]!, m[10]!, m[11]!);
          const placed = tool.AddComponent(assembly, child, keep(new o.TopLoc_Location(trsf)));
          if (placed.IsNull()) throw new KernelFailure(op, `OCCT would not place ${JSON.stringify(name)} in its assembly`, summary);
          o.TDataStd_Name.Set(placed, text(name));
        },
      };
      fill(w, o, tool, keep);
      const session = keep(new o.XSControl_WorkSession());
      const writer = keep(new o.STEPCAFControl_Writer(session, false));
      writer.SetNameMode(true);
      writer.SetColorMode(colors !== null);
      writer.SetLayerMode(false);
      // Set after the writer is made: making the first one sets the STEP controller's defaults (AP214, no sub-shape names).
      o.Interface_Static.SetIVal("write.step.schema", 5);
      o.Interface_Static.SetCVal("write.step.unit", "MM");
      o.Interface_Static.SetIVal("write.stepcaf.subshapes.name", 1);
      o.Interface_Static.SetIVal("write.surfacecurve.mode", 1);
      o.Interface_Static.SetIVal("write.precision.mode", 0);
      if (!writer.Perform(doc, file, keep(new o.Message_ProgressRange()))) throw new KernelFailure(op, "OCCT's STEP writer refused the bodies", summary);
      return new TextDecoder().decode(joinWrappedStrings(o.FS.readFile(file) as unknown as Uint8Array));
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain(op, e, summary);
    } finally {
      try {
        o.FS.unlink(file);
      } catch {
        /* never written */
      }
      for (const t of temp.reverse()) t.delete();
      free(...copies);
    }
  }
}

/** STEP text with every line break inside a string taken out. OCCT's writer breaks long lines wherever they reach its
 *  width, inside a string too and even inside one UTF-8 character, which then decodes as two U+FFFD; ISO 10303-21 reads a
 *  string's line breaks as nothing, so joining them at the byte level, before the text is decoded, loses nothing. */
export function joinWrappedStrings(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  let n = 0;
  let quoted = false;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    if (!quoted && b === 0x2f && bytes[i + 1] === 0x2a) {
      // A comment outside a string: copied whole, a quote in it no string.
      let j = i + 2;
      while (j < bytes.length && !(bytes[j] === 0x2a && bytes[j + 1] === 0x2f)) j++;
      const end = Math.min(j + 2, bytes.length);
      out.set(bytes.subarray(i, end), n);
      n += end - i;
      i = end - 1;
      continue;
    }
    if (b === 0x27) quoted = !quoted;
    else if (quoted && (b === 0x0a || b === 0x0d)) continue;
    out[n++] = b;
  }
  return out.subarray(0, n);
}

let scratchFiles = 0;
/** A file name in the WASM module's own file system, for OCCT's readers and writers that take a path. */
function scratchFile(ext: string): string {
  return `/nuocad-${++scratchFiles}.${ext}`;
}

/** The sub-shapes of `shape` of one type that lie in no sub-shape of type `avoid` (null: all of them), in explorer order. */
function exploreAvoiding(shape: Occ, type: "TopAbs_SOLID" | "TopAbs_SHELL" | "TopAbs_FACE" | "TopAbs_EDGE", avoid: "TopAbs_SOLID" | "TopAbs_SHELL" | "TopAbs_FACE" | null): Occ[] {
  const o = occ();
  const ex = new o.TopExp_Explorer(shape, o.TopAbs_ShapeEnum[type], o.TopAbs_ShapeEnum[avoid ?? "TopAbs_SHAPE"]);
  const out: Occ[] = [];
  try {
    for (; ex.More(); ex.Next()) out.push(ex.Current());
  } finally {
    ex.delete();
  }
  return out;
}

/** The STEP entities that hold names (a solid's, a surface model's, and AP242's tessellated solid's and shell's, which come
 *  in as mesh bodies): what they are called in the file. */
const NAMED_ENTITIES = new Set(["MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS", "SHELL_BASED_SURFACE_MODEL", "TESSELLATED_SOLID", "TESSELLATED_SHELL"]);

/**
 * The number (`#n`) of the STEP entity each solid, then each shell, came from, or null where none is found. OCCT's reader
 * keeps no names and no map from shape to entity that this build exposes, so each named entity is transferred once more
 * on its own: the reader answers with the shape it made for it the first time, the same TShape (IsPartner) as the one in
 * the file's whole shape. Names then pair with bodies by the entity, not by position (the file's numbers and OCCT's
 * traversal order are unrelated; a 2026-12-20 review found names swapped). The solids and shells are looked up by a hash
 * of their TShape (partnerHash), IsPartner deciding within a bucket: comparing each made shape with every solid not yet
 * named took N(N+1)/2 calls into WASM, 2,001,000 for a file of 2000 solids, and takes N now (measured 2026-12-20; what
 * remains is the transfer of each entity, linear in the file).
 */
/** A shape's location as a row-major 3×4 matrix in mm, or null when it has none. */
function locationOf(shape: Occ): readonly number[] | null {
  const loc = shape.Location();
  try {
    if (loc.IsIdentity()) return null;
    const t = loc.Transformation();
    try {
      const m: number[] = [];
      for (let r = 1; r <= 3; r++) for (let c = 1; c <= 4; c++) m.push(Number(t.Value(r, c)));
      return m;
    } finally {
      t.delete?.();
    }
  } finally {
    loc.delete?.();
  }
}

/** What writeXcaf's `fill` builds the document with: a part of named bodies (its label), and a label placed in an
 *  assembly under an instance name. */
interface XcafWriter {
  text(t: string): Occ;
  part(name: string, bodies: readonly StepBody[]): Occ;
  place(assembly: Occ, child: Occ, placement: readonly number[], name: string): void;
}

function stepEntities(reader: Occ, solids: readonly Occ[], shells: readonly Occ[], keep: <T extends Occ>(x: T) => T): (number | null)[] {
  const o = occ();
  const out: (number | null)[] = [...solids.map(() => null), ...shells.map(() => null)];
  // How many solids and shells have no entity yet: the scan stops at none.
  let open = out.length;
  const byHash = (shapes: readonly Occ[]) => {
    const at = new Map<number, number[]>();
    shapes.forEach((y, k) => {
      const h = partnerHash(y);
      const bucket = at.get(h);
      if (bucket) bucket.push(k);
      else at.set(h, [k]);
    });
    return at;
  };
  const solidAt = byHash(solids);
  const shellAt = byHash(shells);
  const model = reader.StepModel();
  const m = (typeof (model as unknown as { get?: unknown }).get === "function" ? (model as unknown as { get(): Occ }).get() : model) as Occ;
  try {
    const n = Number(m.NbEntities());
    for (let i = 1; i <= n && open > 0; i++) {
      const entity = m.Value(i);
      try {
        const type = String(m.TypeName(entity, true));
        if (!NAMED_ENTITIES.has(type)) continue;
        const before = Number(reader.NbShapes());
        if (!reader.TransferEntity(entity, keep(new o.Message_ProgressRange()))) continue;
        const after = Number(reader.NbShapes());
        if (after <= before) continue;
        const made = reader.Shape(after);
        try {
          const label = Number(m.IdentLabel(entity));
          // A tessellated solid may come in as a solid or as the shell of one (a mesh surface's shell is a shell): looked
          // for among both.
          const shell = type === "SHELL_BASED_SURFACE_MODEL" || type === "TESSELLATED_SHELL";
          const tessellated = type === "TESSELLATED_SOLID" || type === "TESSELLATED_SHELL";
          const lists: [Occ[], readonly Occ[], number][] = [];
          if (!shell || tessellated) lists.push([exploreAvoiding(made, "TopAbs_SOLID", null), solids, 0]);
          if (shell || tessellated) lists.push([exploreAvoiding(made, "TopAbs_SHELL", tessellated ? "TopAbs_SOLID" : null), shells, solids.length]);
          try {
            for (const [mine, ours, offset] of lists) {
              const at = ours === solids ? solidAt : shellAt;
              for (const x of mine) {
                for (const k of at.get(partnerHash(x)) ?? []) {
                  if (out[offset + k] === null && ours[k]!.IsPartner(x)) {
                    out[offset + k] = label;
                    open--;
                  }
                }
              }
            }
          } finally {
            for (const [mine] of lists) freeAll(mine);
          }
        } finally {
          made.delete();
        }
      } finally {
        entity.delete?.();
      }
    }
  } finally {
    model.delete?.();
  }
  return out;
}

/** A hash of a shape's TShape alone, the same for every partner (IsPartner: the same TShape wherever and however a
 *  shape places and orients it): the shape is hashed at no location and forward, as OCCT's hasher reads the location
 *  and may read the orientation too. Equal hashes are no proof; IsPartner decides. */
function partnerHash(shape: Occ): number {
  const o = occ();
  const origin = new o.TopLoc_Location();
  let placed: Occ | null = null;
  let bare: Occ | null = null;
  try {
    placed = shape.Located(origin, false) as Occ;
    bare = placed.Oriented(o.TopAbs_Orientation.TopAbs_FORWARD) as Occ;
    return Number(o.ReplicadShapeHasher.HashCode(bare, HASH_CODE_MAX));
  } finally {
    bare?.delete();
    placed?.delete();
    origin.delete();
  }
}

/** A read that ran out of memory (OCCT's Standard_OutOfMemory or a failed allocation; the WASM heap ends at 4 GiB) said
 *  so in words. Measured 2026-12-20: a 274 MB file of 15,800 solids read in 123 s with about 3 GB more memory at its
 *  peak, so a file under the 256 MiB cap reads unless it is denser than that or the design already fills the heap. */
function stepOutOfMemory(failure: KernelFailure, size: number): KernelFailure {
  if (!/OutOfMemory|bad_alloc|out of memory|Cannot enlarge memory|\bOOM\b/iu.test(failure.detail)) return failure;
  const mib = (size / 2 ** 20).toFixed(1);
  return new KernelFailure("readStep", `the file (${mib} MiB) needs more memory than the kernel has left (${failure.detail}); split it, or import it into a new design`, failure.inputSummary);
}

/** `shape` turned a quarter turn about X, so a file's Y axis becomes Z (upstream's `up: y`). */
function turnYUp(shape: Shape3D): Shape3D {
  return (shape as unknown as { rotate(angle: number, position: number[], direction: number[]): Shape3D }).rotate(90, [0, 0, 0], [1, 0, 0]);
}

/** The OCCT classes the section reads (replicad's own wrappers do not expose a plane section). */
interface OcSection {
  gp_Pnt: new (x: number, y: number, z: number) => { delete?: () => void };
  gp_Dir: new (x: number, y: number, z: number) => { delete?: () => void };
  gp_Pln: new (p: unknown, d: unknown) => { delete?: () => void };
  BRepAlgoAPI_Section: new (s: unknown, p: unknown, now: boolean) => { Shape(): unknown; delete?: () => void };
}

/** What curveOf reads of a replicad edge. */
interface ReplicadEdge {
  readonly geomType: string;
  readonly isClosed: boolean;
  readonly startPoint: { x: number; y: number; z: number };
  readonly endPoint: { x: number; y: number; z: number };
  pointAt(t: number): { x: number; y: number; z: number };
}

/** Samples of a curve the kernel does not name exactly. */
const OTHER_SAMPLES = 32;

function unit(a: Vec3): Vec3 {
  const l = Math.hypot(...a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
}

/** The centre of the circle through three points in space. */
function circumcenter(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ab = sub(b, a), ac = sub(c, a);
  const n = cross(ab, ac), n2 = dot(n, n);
  const t1 = cross(n, ab), t2 = cross(ac, n);
  const k1 = dot(ac, ac) / (2 * n2), k2 = dot(ab, ab) / (2 * n2);
  return [a[0] + t1[0] * k1 + t2[0] * k2, a[1] + t1[1] * k1 + t2[1] * k2, a[2] + t1[2] * k1 + t2[2] * k2];
}

/** A replicad edge as an EdgeCurve: a line by its ends, a circle by three of its points, an arc by its ends and middle. */
function curveOf(e: ReplicadEdge): EdgeCurve {
  const at = (t: number) => tuple(e.pointAt(t));
  if (e.geomType === "LINE") return { kind: "line", a: tuple(e.startPoint), b: tuple(e.endPoint) };
  if (e.geomType === "CIRCLE") {
    if (e.isClosed) {
      const p0 = at(0), p1 = at(1 / 3), p2 = at(2 / 3);
      const center = circumcenter(p0, p1, p2);
      return { kind: "circle", center, normal: unit(cross(sub(p0, center), sub(p1, center))), r: dist(center, p0) };
    }
    const a = tuple(e.startPoint), b = tuple(e.endPoint), mid = at(0.5), q = at(0.25);
    const center = circumcenter(a, q, mid);
    return { kind: "arc", center, normal: unit(cross(sub(a, center), sub(mid, center))), a, b, mid };
  }
  return { kind: "other", type: e.geomType, points: Array.from({ length: OTHER_SAMPLES + 1 }, (_, i) => at(i / OTHER_SAMPLES)) };
}

/** `c` with its points mapped by `lift`; a circle's or arc's normal turned onto `normal` (times `sign`). */
function liftCurve(c: EdgeCurve, lift: (p: Vec3) => Vec3, sign: number, normal: Vec3): EdgeCurve {
  const n = (m: Vec3): Vec3 => {
    const s = (m[2] >= 0 ? 1 : -1) * sign;
    return [normal[0] * s, normal[1] * s, normal[2] * s];
  };
  switch (c.kind) {
    case "line": return { kind: "line", a: lift(c.a), b: lift(c.b) };
    case "circle": return { kind: "circle", center: lift(c.center), normal: n(c.normal), r: c.r };
    case "arc": return { kind: "arc", center: lift(c.center), normal: n(c.normal), a: lift(c.a), b: lift(c.b), mid: lift(c.mid) };
    case "other": return { kind: "other", type: c.type, points: c.points.map(lift) };
  }
}

type ReplicadFace = Shape3D["faces"][number];

/** The OCCT surface adaptor faceSurfaces reads a cylinder with (replicad wraps only the surface type). */
interface OcSurface {
  BRepAdaptor_Surface: new (face: unknown, restriction: boolean) => {
    Cylinder(): { Position(): { Location(): OcXYZ; Direction(): OcXYZ; XDirection(): OcXYZ; delete(): void }; Radius(): number; delete(): void };
    FirstVParameter(): number;
    LastVParameter(): number;
    delete(): void;
  };
}
interface OcXYZ {
  X(): number;
  Y(): number;
  Z(): number;
  delete(): void;
}

/** The OCCT surface adaptor faceDescriptors reads a surface of revolution with. */
interface OcRevolution {
  BRepAdaptor_Surface: new (face: unknown, restriction: boolean) => {
    Cylinder(): { Position(): OcAxes; Radius(): number; delete(): void };
    Cone(): { Position(): OcAxes; RefRadius(): number; delete(): void };
    Sphere(): { Position(): OcAxes; Radius(): number; delete(): void };
    Torus(): { Position(): OcAxes; MajorRadius(): number; delete(): void };
    delete(): void;
  };
}
interface OcAxes {
  Location(): OcXYZ;
  Direction(): OcXYZ;
  delete(): void;
}

/** The surface types a FaceDescriptor names, by replicad's names for them. */
const DESCRIBED_TYPES: Readonly<Record<string, FaceDescriptor["type"]>> = { PLANE: "plane", CYLINDRE: "cylinder", CONE: "cone", SPHERE: "sphere", TORUS: "torus", BSPLINE_SURFACE: "bspline" };

/** A face as faceDescriptors describes it: its surface type, its area, and the axis and radius of a cylinder, cone or
 *  torus (a sphere's radius alone). */
function descriptorOf(f: ReplicadFace): FaceDescriptor {
  const type = DESCRIBED_TYPES[f.geomType] ?? "other";
  const area = measureArea(f as never);
  if (type !== "cylinder" && type !== "cone" && type !== "sphere" && type !== "torus") return { type, area };
  const o = getOC() as unknown as OcRevolution;
  const adaptor = new o.BRepAdaptor_Surface(f.wrapped, true);
  try {
    const surface = type === "cylinder" ? adaptor.Cylinder() : type === "cone" ? adaptor.Cone() : type === "sphere" ? adaptor.Sphere() : adaptor.Torus();
    const pos = surface.Position();
    const loc = pos.Location(), dir = pos.Direction();
    try {
      const radius = "Radius" in surface ? surface.Radius() : "RefRadius" in surface ? surface.RefRadius() : surface.MajorRadius();
      const origin: Vec3 = [loc.X(), loc.Y(), loc.Z()];
      return type === "sphere" ? { type, area, radius } : { type, area, radius, axis: { origin, direction: unit([dir.X(), dir.Y(), dir.Z()]) } };
    } finally {
      loc.delete(), dir.delete(), pos.delete(), surface.delete();
    }
  } finally {
    adaptor.delete();
  }
}

/** A face's surface (FaceSurface): a plane by its centre and outward normal, a cylinder by its axis, radius and side, the
 *  reach of the face along the axis (the face's own v range: a cylinder's v runs along its axis from its location) and
 *  round it (upstream emboss.rs wall_angles: the angles of the face's ends about the angle of its middle), and whether it
 *  is a rectangle in angle and height (rectangular_wall). */
function surfaceOf(f: ReplicadFace): FaceSurface {
  const type = f.geomType;
  if (type === "PLANE") return { kind: "plane", origin: tuple(f.center), normal: unit(tuple(f.normalAt())) };
  if (type !== "CYLINDRE") return { kind: "other", type };
  const o = getOC() as unknown as OcSurface;
  const adaptor = new o.BRepAdaptor_Surface(f.wrapped, true);
  try {
    const cyl = adaptor.Cylinder();
    const pos = cyl.Position();
    const loc = pos.Location(), dir = pos.Direction(), xd = pos.XDirection();
    try {
      const origin: Vec3 = [loc.X(), loc.Y(), loc.Z()];
      const axis = unit([dir.X(), dir.Y(), dir.Z()]);
      const xDir = unit([xd.X(), xd.Y(), xd.Z()]);
      const yDir = cross(axis, xDir);
      const radius = cyl.Radius();
      const v0 = adaptor.FirstVParameter(), v1 = adaptor.LastVParameter();
      // Which side the material is on: the outward normal at a point of the face points away from the axis on a convex wall.
      const p = tuple(f.pointOnSurface(0.5, 0.5));
      const n = tuple(f.normalAt(p as never));
      const h = dot(sub(p, origin), axis);
      const radial = sub(p, add(origin, axis, h));
      // How far round: the angle of the face's middle, and of its two ends either side of it (the face's u runs round the
      // axis, either way, from its location's x direction).
      const angleOf = (q: Vec3) => {
        const d = sub(q, origin);
        return Math.atan2(dot(d, yDir), dot(d, xDir));
      };
      const { uMin, uMax } = f.UVBounds;
      const fullTurn = uMax - uMin >= 2 * Math.PI - 1e-9;
      const mid = angleOf(p);
      let angles: [number, number];
      if (fullTurn) angles = [mid - Math.PI, mid + Math.PI];
      else {
        const fromMid = (q: Vec3) => {
          const d = (((angleOf(q) - mid) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
          return d > Math.PI ? d - 2 * Math.PI : d;
        };
        const [d0, d1] = [fromMid(tuple(f.pointOnSurface(0, 0.5))), fromMid(tuple(f.pointOnSurface(1, 0.5)))];
        angles = [mid + Math.min(d0, d1), mid + Math.max(d0, d1)];
      }
      return { kind: "cylinder", origin, axis, radius, convex: dot(n, radial) > 0, along: [Math.min(v0, v1), Math.max(v0, v1)], xDir, angles, fullTurn, ...wallBoundary(f) };
    } finally {
      loc.delete(), dir.delete(), xd.delete(), pos.delete(), cyl.delete();
    }
  } finally {
    adaptor.delete();
  }
}

/** Whether a cylinder's face is a rectangle in angle and height (upstream emboss.rs rectangular_wall): one loop of two
 *  circles round the axis (its rims) and two lines along it, or of its two rims and its seam (a face all the way round). */
function wallBoundary(f: ReplicadFace): { rectangular: boolean; holes: Vec3[][] } {
  // outerWire and innerWires delete the face they are asked of: each is asked of its own copy.
  const outer = (f.clone() as ReplicadFace).outerWire();
  const inner = (f.clone() as ReplicadFace).innerWires();
  try {
    const edges = outer.edges;
    let rectangular: boolean;
    try {
      const types = edges.map((e) => e.geomType);
      const circles = types.filter((t) => t === "CIRCLE").length, lines = types.filter((t) => t === "LINE").length;
      rectangular = circles === 2 && (lines === 2 || lines === 1) && circles + lines === types.length;
    } finally {
      free(...edges);
    }
    // Each hole as points along its edges: 16 along each, both ends included.
    const holes = inner.map((w) => {
      const es = w.edges;
      try {
        return es.flatMap((e) => Array.from({ length: 17 }, (_, i) => tuple(e.pointAt(i / 16))));
      } finally {
        free(...es);
      }
    });
    return { rectangular, holes };
  } finally {
    free(outer, ...inner);
  }
}

/** The numbers a segment is given by, for the finite-and-in-range checks. */
function segmentCoords(s: ProfileSegment): number[] {
  return s.kind === "circle" ? [...s.center, s.r] : s.kind === "arc" ? [...s.from, ...s.to, ...s.mid, ...s.center] : s.kind === "bezier" ? [...s.from, ...s.to, ...s.pieces.flat(2), ...(s.weights?.flat() ?? [])] : [...s.from, ...s.to];
}

/** Points along a segment: a line's ends, 32 along an arc or a circle, a free-form piece's polyline. */
function segmentSamples(s: ProfileSegment): Vec2[] {
  if (s.kind === "line") return [s.from, s.to];
  if (s.kind === "bezier") return bezierPolyline(s);
  const r = s.kind === "circle" ? s.r : Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]);
  const all = Array.from({ length: 32 }, (_, i) => [s.center[0] + r * Math.cos((i * Math.PI) / 16), s.center[1] + r * Math.sin((i * Math.PI) / 16)] as Vec2);
  return s.kind === "circle" ? all : [s.from, s.mid, s.to, ...all.filter((q) => segmentDistance(s, q) < 1e-9 * Math.max(1, r))];
}

/** The segment nearest to `q`, the first of equals. */
function nearestSegment(segs: readonly ProfileSegment[], q: Vec2): ProfileSegment {
  let best = segs[0]!, bestD = Infinity;
  for (const s of segs) {
    const d = segmentDistance(s, q);
    if (d < bestD) bestD = d, best = s;
  }
  return best;
}

function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

/** One OCCT edge for a segment that is not a whole circle, from `from` to `to` (where its neighbours meet it). */
function segmentEdge(s: Exclude<ProfileSegment, { kind: "circle" }>, world: (p: Vec2) => [number, number, number], from: Vec2, to: Vec2): Edge {
  return s.kind === "arc" ? makeThreePointArc(world(from), world(s.mid), world(to)) : s.kind === "bezier" ? bezierEdge(s, world, from, to) : makeLine(world(from), world(to));
}

/** Upstream's bound on a path's pieces (build.rs at b01cd951: "the path needs 1…1000 segments"). */
const MAX_PATH_PIECES = 1000;

/** One OCCT edge for a piece of a path in space: a line, an arc of its exact circle, a Bézier piece as a B-spline of one
 *  span (rational with weights). */
function spaceEdge(p: SpacePiece): Edge {
  if (p.kind === "line") return makeLine([...p.from] as [number, number, number], [...p.to] as [number, number, number]);
  const o = getOC() as unknown as OcSweep & OcSpline;
  if (p.kind === "arc") {
    const normal = cross(p.x, p.y);
    const pnt = new o.gp_Pnt(...p.center), dir = new o.gp_Dir(...normal), x = new o.gp_Dir(...p.x);
    const ax = new o.gp_Ax2(pnt, dir, x);
    const circ = new o.gp_Circ(ax, p.radius);
    const maker = new o.BRepBuilderAPI_MakeEdge(circ, (p.start * Math.PI) / 180, (p.end * Math.PI) / 180);
    try {
      return new Edge(maker.Edge() as never);
    } finally {
      free(maker, circ, ax, x, dir, pnt);
    }
  }
  const degree = p.points.length - 1;
  const pa = new o.NCollection_Array1_gp_Pnt(1, p.points.length);
  p.points.forEach((q, i) => {
    const g = new o.gp_Pnt(q[0], q[1], q[2]);
    pa.SetValue(i + 1, g);
    g.delete();
  });
  const ka = new o.NCollection_Array1_double(1, 2), ma = new o.NCollection_Array1_int(1, 2);
  ka.SetValue(1, 0), ka.SetValue(2, 1), ma.SetValue(1, degree + 1), ma.SetValue(2, degree + 1);
  const temp: { delete(): void }[] = [pa, ka, ma];
  let curve: unknown;
  if (p.weights) {
    const wa = new o.NCollection_Array1_double(1, p.weights.length);
    p.weights.forEach((w, i) => wa.SetValue(i + 1, w));
    temp.push(wa);
    curve = new o.Geom_BSplineCurve(pa, wa, ka, ma, degree, false, false);
  } else curve = new o.Geom_BSplineCurve(pa, ka, ma, degree, false);
  const maker = new o.BRepBuilderAPI_MakeEdge(curve);
  temp.push(maker);
  try {
    return new Edge(maker.Edge() as never);
  } finally {
    for (const t of temp) t.delete();
  }
}

/** A closed loop as one wire, each piece one edge (a circle alone about `normal`); the loop closes exactly at its start. */
function loopWire(loop: ProfileLoop, world: (p: Vec2) => [number, number, number], normal: Vec3): ReturnType<typeof assembleWire> {
  const segs = loop.segments;
  const first = segs[0]!;
  if (first.kind === "circle") {
    if (segs.length > 1) throw new KernelFailure("loop", "a circle is a loop on its own", `${segs.length} pieces`);
    return assembleWire([makeCircle(first.r, world(first.center), [...normal] as [number, number, number])]);
  }
  let from = first.from;
  return assembleWire(
    segs.map((s, i) => {
      if (s.kind === "circle") throw new KernelFailure("loop", "a circle is a loop on its own", `${segs.length} pieces`);
      const to = i === segs.length - 1 ? first.from : s.to;
      const e = segmentEdge(s, world, from, to);
      from = to;
      return e;
    }),
  );
}

/** A path as one wire (a circle alone about `normal`), with its start and the unit tangent there. Each piece starts where
 *  the one before it ends; a path whose end lies on its start closes there exactly. */
function pathWire(segs: readonly ProfileSegment[], world: (p: Vec2) => [number, number, number], normal: Vec3): { wire: ReturnType<typeof assembleWire>; start: Vec3; tangent: Vec3 } {
  const first = segs[0]!;
  if (first.kind === "circle") {
    if (segs.length > 1) throw new KernelFailure("sweep", "a circle is a path on its own", `${segs.length} pieces`);
    const e = makeCircle(first.r, world(first.center), [...normal] as [number, number, number]);
    const start = tuple(e.startPoint), tangent = unit(tuple(e.tangentAt(0)));
    return { wire: assembleWire([e]), start, tangent };
  }
  const last = segs[segs.length - 1]!;
  const closed = last.kind !== "circle" && Math.hypot(last.to[0] - first.from[0], last.to[1] - first.from[1]) < EPS;
  let from = first.from;
  const edges = segs.map((s, i) => {
    if (s.kind === "circle") throw new KernelFailure("sweep", "a circle is a path on its own", `${segs.length} pieces`);
    const to = i === segs.length - 1 && closed ? first.from : s.to;
    const e = segmentEdge(s, world, from, to);
    from = to;
    return e;
  });
  const start = tuple(edges[0]!.startPoint), tangent = unit(tuple(edges[0]!.tangentAt(0)));
  return { wire: assembleWire(edges), start, tangent };
}

/** What a taper that the kernel cannot build says (upstream refuses a taper that closes the profile). */
const TAPER_CLOSES = "the taper closes the profile before the far end; use a smaller taper or a shorter distance";

/**
 * A straight prism of one profile, from `origin`'s plane `reach` mm along `normal` (negative: against it), its walls
 * drafted by `deg` degrees from that plane (OCCT BRepOffsetAPI_DraftAngle, the neutral plane the profile's): positive
 * leans each wall outward, so the far end is larger and a hole's far end smaller. OCCT's own angle leans the other way.
 * The caps (faces square to the normal) stay as they are; 0 returns the prism.
 */
function drafted(prism: Shape3D, origin: Vec3, normal: Vec3, reach: number, deg: number): Shape3D {
  if (deg === 0) return prism;
  const o = getOC() as unknown as OcDraft;
  const way = reach < 0 ? -1 : 1;
  const dir = new o.gp_Dir(normal[0] * way, normal[1] * way, normal[2] * way);
  const pnt = new o.gp_Pnt(...origin);
  const pln = new o.gp_Pln(pnt, dir);
  const builder = new o.BRepOffsetAPI_DraftAngle(prism.wrapped);
  const faces = prism.faces;
  try {
    for (const f of faces) {
      if (Math.abs(dot(tuple(f.normalAt()), normal)) > 1 - 1e-9) continue;
      builder.Add(f.wrapped, dir, (-deg * Math.PI) / 180, pln, true);
      if (!builder.AddDone()) throw new KernelFailure("extrude", TAPER_CLOSES, `taper ${deg}°`);
    }
    const progress = new o.Message_ProgressRange();
    try {
      builder.Build(progress);
    } finally {
      progress.delete();
    }
    if (!builder.IsDone()) throw new KernelFailure("extrude", TAPER_CLOSES, `taper ${deg}°`);
    return cast(builder.ModifiedShape(prism.wrapped) as never) as unknown as Shape3D;
  } finally {
    free(...faces);
    builder.delete();
    pln.delete?.();
    pnt.delete?.();
    dir.delete?.();
  }
}

/** The OCCT classes a draft builds with (replicad's draftShape gives no way to tell a failure). */
interface OcDraft {
  gp_Pnt: new (x: number, y: number, z: number) => { delete?: () => void };
  gp_Dir: new (x: number, y: number, z: number) => { delete?: () => void };
  gp_Pln: new (p: unknown, d: unknown) => { delete?: () => void };
  Message_ProgressRange: new () => { delete(): void };
  BRepOffsetAPI_DraftAngle: new (s: unknown) => { Add(f: unknown, d: unknown, angle: number, pln: unknown, flag: boolean): void; AddDone(): boolean; Build(p: unknown): void; IsDone(): boolean; ModifiedShape(s: unknown): unknown; delete(): void };
}

/** How a wrap lays a sketch on a wall (GeometryKernel.wrap): the direction from the axis to the line the sketch's plane
 *  touches (`radial`), and the affine map from sketch coordinates to the wall's (u, v), u the angle round the axis from
 *  `radial` towards axis × radial (arc length over the radius), v the height along the axis from the wall's origin. */
interface WrapMap {
  readonly radial: Vec3;
  readonly tangent: Vec3;
  /** u = m[0] x + m[1] y + m[2], v = m[3] x + m[4] y + m[5]. */
  readonly m: readonly [number, number, number, number, number, number];
}

function wrapMap(frame: Frame, wall: CylinderAxis): WrapMap {
  const axis = unit(wall.axis);
  const off = sub(frame.origin, wall.origin);
  const radial = scale3(unit(frame.normal), dot(off, frame.normal) < 0 ? -1 : 1);
  const tangent = cross(axis, radial);
  const r = wall.radius;
  return { radial, tangent, m: [dot(frame.xDir, tangent) / r, dot(frame.yDir, tangent) / r, dot(off, tangent) / r, dot(frame.xDir, axis), dot(frame.yDir, axis), dot(off, axis)] };
}

/** A sketch curve as rational Bézier pieces of one degree, end to end (a line one piece, an arc or a circle quarter turns
 *  at most, a free-form piece its own pieces raised to one degree). */
interface WallCurve {
  readonly curveId: string;
  readonly degree: number;
  readonly pieces: readonly { readonly pts: readonly Vec2[]; readonly w: readonly number[] }[];
}

function curvePieces(g: ProfileSegment, from: Vec2, to: Vec2): WallCurve {
  if (g.kind === "line") return { curveId: g.curveId, degree: 1, pieces: [{ pts: [from, to], w: [1, 1] }] };
  if (g.kind === "bezier") {
    const degree = Math.max(...g.pieces.map((p) => p.length - 1));
    const pieces = g.pieces.map((p, k) => {
      const [pts, w] = elevate(p, g.weights?.[k] ?? p.map(() => 1), degree);
      return { pts, w };
    });
    const first = pieces[0]!, last = pieces[pieces.length - 1]!;
    pieces[0] = { pts: [from, ...first.pts.slice(1)], w: first.w };
    const lastPts = pieces.length === 1 ? pieces[0]!.pts : last.pts;
    pieces[pieces.length - 1] = { pts: [...lastPts.slice(0, -1), to], w: pieces[pieces.length - 1]!.w };
    return { curveId: g.curveId, degree, pieces };
  }
  const c = g.center;
  const r = g.kind === "circle" ? g.r : Math.hypot(from[0] - c[0], from[1] - c[1]);
  const a0 = Math.atan2(from[1] - c[1], from[0] - c[0]);
  let sweep: number;
  if (g.kind === "circle") sweep = 2 * Math.PI;
  else {
    const a1 = Math.atan2(to[1] - c[1], to[0] - c[0]);
    const turn = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
    sweep = g.ccw ? turn(a1 - a0) : -turn(a0 - a1);
  }
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const half = sweep / (2 * n);
  const at = (a: number, rr: number): Vec2 => [c[0] + rr * Math.cos(a), c[1] + rr * Math.sin(a)];
  const pieces = Array.from({ length: n }, (_, k) => {
    const t0 = a0 + (sweep * k) / n;
    return { pts: [k === 0 ? from : at(t0, r), at(t0 + half, r / Math.cos(half)), k === n - 1 ? to : at(t0 + 2 * half, r)], w: [1, Math.cos(half), 1] };
  });
  return { curveId: g.curveId, degree: 2, pieces };
}

/** A loop's curves in the wall's (u, v), counter-clockwise there for an outline and clockwise for a hole. */
function wallLoop(loop: ProfileLoop, map: WrapMap, hole: boolean): WallCurve[] {
  const segs = loop.segments;
  const first = segs[0]!;
  let from: Vec2 = first.kind === "circle" ? [first.center[0] + first.r, first.center[1]] : first.from;
  const start = from;
  const curves = segs.map((g, i) => {
    const to: Vec2 = g.kind === "circle" ? from : i === segs.length - 1 ? start : g.to;
    const c = curvePieces(g, from, to);
    from = to;
    return c;
  });
  const [a, b, cu, d, e, f] = map.m;
  const uv = (p: Vec2): Vec2 => [a * p[0] + b * p[1] + cu, d * p[0] + e * p[1] + f];
  let mapped = curves.map((c) => ({ ...c, pieces: c.pieces.map((q) => ({ pts: q.pts.map(uv), w: q.w })) }));
  // The loop's turning in (u, v), from points along each piece.
  let area = 0;
  let prev: Vec2 | null = null;
  for (const c of mapped) for (const q of c.pieces) {
    const h = homogeneous(q.pts, q.w);
    for (let i = 0; i <= 8; i++) {
      const [x, y, w] = homogeneousAt(h, i / 8);
      const p: Vec2 = [x / w, y / w];
      if (prev) area += prev[0] * p[1] - p[0] * prev[1];
      prev = p;
    }
  }
  if (area > 0 === hole) mapped = [...mapped].reverse().map((c) => ({ ...c, pieces: [...c.pieces].reverse().map((q) => ({ pts: [...q.pts].reverse(), w: [...q.w].reverse() })) }));
  return mapped;
}

/** A wall curve as one OCCT 2D B-spline (the caller frees it). */
function bspline2d(o: OcWrap, c: WallCurve): { delete(): void } {
  const poles: Vec2[] = [], weights: number[] = [];
  c.pieces.forEach((q, k) => q.pts.forEach((p, i) => { if (k === 0 || i > 0) poles.push(p), weights.push(q.w[i]!); }));
  const n = c.pieces.length;
  const pa = new o.NCollection_Array1_gp_Pnt2d(1, poles.length);
  const wa = new o.NCollection_Array1_double(1, weights.length);
  const ka = new o.NCollection_Array1_double(1, n + 1), ma = new o.NCollection_Array1_int(1, n + 1);
  try {
    poles.forEach((p, i) => {
      const g = new o.gp_Pnt2d(p[0], p[1]);
      pa.SetValue(i + 1, g);
      g.delete();
    });
    weights.forEach((w, i) => wa.SetValue(i + 1, w));
    for (let i = 0; i <= n; i++) ka.SetValue(i + 1, i), ma.SetValue(i + 1, i === 0 || i === n ? c.degree + 1 : c.degree);
    return weights.every((w) => w === 1) ? new o.Geom2d_BSplineCurve(pa, ka, ma, c.degree, false) : new o.Geom2d_BSplineCurve(pa, wa, ka, ma, c.degree, false);
  } finally {
    pa.delete(), wa.delete(), ka.delete(), ma.delete();
  }
}

/** A loop of 2D curves laid on `surface` as one wire, its 3D curves built. */
function edgeLoop(o: OcWrap, curves: readonly unknown[], surface: unknown): unknown {
  const wire = new o.BRepBuilderAPI_MakeWire();
  try {
    for (const c of curves) {
      const edge = new o.BRepBuilderAPI_MakeEdge(c, surface);
      try {
        wire.Add(edge.Edge());
      } finally {
        edge.delete();
      }
    }
    if (!wire.IsDone()) throw new KernelFailure("wrap", "a wrapped loop did not close", `${curves.length} curves`);
    const w = wire.Wire();
    o.BRepLib.BuildCurves3d(w);
    return w;
  } finally {
    wire.delete();
  }
}

/** The roles of a wrap's faces: `outer` and `inner` on the two radii, `side:<curveId>` for the wall over a curve (the
 *  curve nearest the point of the wall its middle unwraps to). */
function wrapTopology(shape: Shape3D, segments: readonly ProfileSegment[], map: WrapMap, wall: CylinderAxis, from: number, to: number): Topology {
  const axis = unit(wall.axis);
  const [a, b, c, d, e, f] = map.m;
  const det = a * e - b * d;
  const faces = shape.faces;
  try {
    const raw = faces.map((face, index) => {
      const p = tuple(face.pointOnSurface(0.5, 0.5));
      const w = sub(p, wall.origin);
      const h = dot(w, axis);
      const across = sub(w, scale3(axis, h));
      const rho = Math.hypot(...across);
      let role: string;
      if (Math.abs(rho - to) <= 1e-6 * Math.max(1, to)) role = "outer";
      else if (Math.abs(rho - from) <= 1e-6 * Math.max(1, from)) role = "inner";
      else {
        // Back to the sketch: the angle round from the line the sketch touches, and the height.
        const u = Math.atan2(dot(across, map.tangent), dot(across, map.radial)), v = h;
        const q: Vec2 = [(e * (u - c) - b * (v - f)) / det, (a * (v - f) - d * (u - c)) / det];
        role = `side:${nearestSegment(segments, q).curveId}`;
      }
      return { index, role, center: tuple(face.center), normal: tuple(face.normalAt()) };
    });
    return namedTopology(shape, raw);
  } finally {
    free(...faces);
  }
}

/** The OCCT classes a wrap builds with (replicad wraps none of them). */
interface OcWrap {
  gp_Pnt: new (x: number, y: number, z: number) => { delete(): void };
  gp_Dir: new (x: number, y: number, z: number) => { delete(): void };
  gp_Pnt2d: new (x: number, y: number) => { delete(): void };
  gp_Ax3: new (p: unknown, n: unknown, x: unknown) => { delete(): void };
  Geom_CylindricalSurface: new (ax: unknown, r: number) => { delete(): void };
  NCollection_Array1_gp_Pnt2d: new (lo: number, hi: number) => { SetValue(i: number, p: unknown): void; delete(): void };
  NCollection_Array1_double: new (lo: number, hi: number) => { SetValue(i: number, x: number): void; delete(): void };
  NCollection_Array1_int: new (lo: number, hi: number) => { SetValue(i: number, x: number): void; delete(): void };
  Geom2d_BSplineCurve: {
    new (poles: unknown, knots: unknown, mults: unknown, degree: number, periodic: boolean): { delete(): void };
    new (poles: unknown, weights: unknown, knots: unknown, mults: unknown, degree: number, periodic: boolean): { delete(): void };
  };
  BRepBuilderAPI_MakeEdge: new (c: unknown, s: unknown) => { Edge(): unknown; delete(): void };
  BRepBuilderAPI_MakeWire: new () => { Add(e: unknown): void; IsDone(): boolean; Wire(): unknown; delete(): void };
  BRepLib: { BuildCurves3d(s: unknown): boolean };
  BRepBuilderAPI_MakeFace: new (s: unknown, w: unknown, inside: boolean) => { Add(w: unknown): void; IsDone(): boolean; Face(): unknown; delete(): void };
  BRepOffsetAPI_ThruSections: new (solid: boolean, ruled: boolean, pres3d: number) => { AddWire(w: unknown): void; Build(p: unknown): void; IsDone(): boolean; Shape(): unknown; delete(): void };
  Message_ProgressRange: new () => { delete(): void };
  BRepBuilderAPI_Sewing: new (tol: number, o1: boolean, o2: boolean, o3: boolean, o4: boolean) => { Add(s: unknown): void; Perform(p: unknown): void; SewedShape(): unknown; NbFreeEdges(): number; delete(): void };
  TopExp_Explorer: new (s: unknown, find: unknown, avoid: unknown) => { More(): boolean; Next(): void; Current(): unknown; delete(): void };
  TopAbs_ShapeEnum: { TopAbs_SHELL: unknown; TopAbs_SHAPE: unknown };
  TopoDS: { Shell(s: unknown): unknown };
  ShapeFix_Solid: new () => { SolidFromShell(shell: unknown): unknown; delete(): void };
}

/** Whether OCCT's checker finds the shape valid (geometry included). */
function validShape(shape: Shape3D): boolean {
  const check = new (getOC() as unknown as OcBoolean).BRepCheck_Analyzer(shape.wrapped, true);
  try {
    return check.IsValid();
  } finally {
    check.delete();
  }
}

/** The OCCT classes sweep and revolve build with (replicad wraps neither the binormal mode nor the history). */
interface OcSweep {
  BRepOffsetAPI_MakePipeShell: new (spine: unknown) => {
    /** A gp_Dir: the binormal mode; a gp_Ax2: a fixed trihedron; a boolean: Frenet (true) or corrected Frenet (false). */
    SetMode(mode: unknown): void;
    SetTransitionMode(mode: unknown): void;
    Add(profile: unknown, withContact: boolean, withCorrection: boolean): void;
    Build(): void;
    IsDone(): boolean;
    MakeSolid(): boolean;
    Shape(): unknown;
    Generated(s: unknown): unknown;
    FirstShape(): unknown;
    LastShape(): unknown;
    delete(): void;
  };
  BRepPrimAPI_MakeRevol: new (s: unknown, axis: unknown, angle: number, copy: boolean) => { Shape(): unknown; FirstShape(): unknown; LastShape(): unknown; delete(): void };
  gp_Pnt: new (x: number, y: number, z: number) => { delete(): void };
  gp_Dir: new (x: number, y: number, z: number) => { delete(): void };
  gp_Ax1: new (p: unknown, d: unknown) => { delete(): void };
  gp_Ax2: new (p: unknown, n: unknown, x: unknown) => { delete(): void };
  gp_Circ: new (ax: unknown, r: number) => { delete(): void };
  BRepBuilderAPI_MakeEdge: new (...args: unknown[]) => { Edge(): unknown; delete(): void };
  BRepBuilderAPI_TransitionMode: { BRepBuilderAPI_RightCorner: unknown };
}

/** The face of `shape` that holds `at` (the caller frees it). */
function faceAt(shape: Shape3D, at: Vec3): ReplicadFace | null {
  const found = new FaceFinder().containsPoint([...at]).find(shape as never) as unknown as ReplicadFace[];
  free(...found.slice(1));
  return found[0] ?? null;
}

/** Frees replicad wrappers this code made now, not when the garbage collector gets to them: the WASM heap is fixed
 *  (refuseIfTrapped). */
function free(...xs: unknown[]): void {
  for (const x of xs) (x as { delete?: () => void } | null | undefined)?.delete?.();
}

/** A point verified to lie on face `f`, or null when every fixed UV sample misses (e.g. a narrow planar annulus). */
function strictInsidePoint(f: ReplicadFace): Vec3 | null {
  const samples: [number, number][] = [[0.5, 0.5], [0.25, 0.25], [0.75, 0.75], [0.25, 0.75], [0.75, 0.25], [0.1, 0.1], [0.9, 0.9], [0.1, 0.9], [0.9, 0.1], [0.5, 0.05], [0.05, 0.5], [0.5, 0.95], [0.95, 0.5]];
  for (const [u, v] of samples) {
    const p = tuple(f.pointOnSurface(u, v));
    // A finder run on a face frees it (replicad): it runs on a copy. What it finds is freed here.
    const found = new FaceFinder().containsPoint([...p]).find(f.clone() as never) as unknown[];
    free(...found);
    if (found.length) return p;
  }
  return null;
}

/** A 2D point in the revolved section plane for a face whose fixed UV samples missed (such as a narrow planar annulus
 *  `cbore:floor`): average the unique edge midpoints/endpoints mapped back into the section plane, which lands at the
 *  exact midpoint of the generating segment regardless of annulus width. */
function revolvedFacePoint2d(f: ReplicadFace, back: (p: Vec3) => Vec2): Vec2 {
  const edges = f.edges;
  try {
    const pts: Vec2[] = [];
    const addUnique = (q: Vec2) => {
      if (!pts.some((p) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6)) pts.push(q);
    };
    for (const e of edges) {
      addUnique(back(tuple(e.pointAt(0.5))));
      addUnique(back(tuple(e.startPoint)));
      addUnique(back(tuple(e.endPoint)));
    }
    if (pts.length) {
      let sx = 0, sy = 0;
      for (const [x, y] of pts) (sx += x), (sy += y);
      return [sx / pts.length, sy / pts.length];
    }
  } finally {
    free(...edges);
  }
  return back(tuple(f.center));
}

/** A point on face `f`: the middle of its parameter range, or the first of a few other samples that lies on the face
 *  (the middle of a plate with a hole lies in the hole). */
function insidePoint(f: ReplicadFace): Vec3 {
  return strictInsidePoint(f) ?? tuple(f.center);
}

/** The distinct corner points of a shape: its edges' ends. */
function cornersOf(shape: Shape3D): Vec3[] {
  const out: Vec3[] = [];
  const edges = shape.edges;
  try {
    for (const e of edges) {
      for (const p of [tuple(e.startPoint), tuple(e.endPoint)]) if (!out.some((q) => dist(p, q) < EPS)) out.push(p);
    }
  } finally {
    free(...edges);
  }
  return out;
}

/** Per face of `shape`, in face order, the middle and ends of each of its edges; the face and edge wrappers read are
 *  freed. One pass serves an extrude's edge roles and its corner roles. */
function faceEdgePoints(shape: Shape3D): { mid: Vec3; start: Vec3; end: Vec3 }[][] {
  const faces = shape.faces;
  try {
    return faces.map((f) => {
      const edges = f.edges;
      try {
        return edges.map((e) => ({ mid: tuple(e.pointAt(0.5)), start: tuple(e.startPoint), end: tuple(e.endPoint) }));
      } finally {
        free(...edges);
      }
    });
  } finally {
    free(...faces);
  }
}

/** An extrude's corners, each named by the roles of the faces that meet there (sorted, joined with `|`); a name two
 *  corners would share is numbered `#2`, `#3`… in position order, as faces are. `faceEnds` holds, per face, its edges'
 *  ends (faceEdgePoints). */
function vertexRoles(shape: Shape3D, faceEnds: readonly (readonly Vec3[])[], roleOf: (face: number) => string, extra?: (p: Vec3) => readonly string[]): VertexInfo[] {
  const raw = cornersOf(shape).map((point) => {
    const owners = [...faceEnds.flatMap((ends, fi) => (ends.some((q) => dist(q, point) < EPS) ? [roleOf(fi)] : [])), ...(extra?.(point) ?? [])].sort();
    return { role: owners.join("|"), point };
  });
  numberDuplicateRoles(raw, (a, b) => a.point[0] - b.point[0] || a.point[1] - b.point[1] || a.point[2] - b.point[2]);
  return raw.sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0)).map((v, index) => ({ index, role: v.role, point: v.point }));
}

/** Numbers items sharing a role (`#2`, `#3`…) in `order` order, skipping any `#n` another item already holds (a face
 *  split in an earlier boolean may already carry `#2` when its unnumbered sibling is split again). */
function numberDuplicateRoles<T extends { role: string }>(items: readonly T[], order: (a: T, b: T) => number): void {
  const byRole = new Map<string, T[]>();
  const used = new Set<string>();
  for (const item of items) {
    used.add(item.role);
    byRole.set(item.role, [...(byRole.get(item.role) ?? []), item]);
  }
  for (const group of byRole.values()) {
    if (group.length < 2) continue;
    group.sort(order);
    let n = 2;
    for (let k = 1; k < group.length; k++) {
      const base = group[k]!.role;
      while (used.has(`${base}#${n}`)) n++;
      const role = `${base}#${n++}`;
      group[k]!.role = role;
      used.add(role);
    }
  }
}

/** A topology from the roles of `shape`'s faces (`raw`, in face order): a role two faces share is numbered `#2`, `#3`…
 *  after the first in position order (two caps, a wall a fuse split, a face a cut left in two pieces); edges are named
 *  `<roleA>|<roleB>` by the two faces that hold them (roles sorted; `edge:<k>` for an edge of one face), sorted by role;
 *  corners by the faces that meet there (vertexRoles). `raw`'s roles are numbered in place. */
function namedTopology(shape: Shape3D, raw: { index: number; role: string; center: Vec3; normal: Vec3 }[]): Topology {
  numberDuplicateRoles(raw, (a, b) => a.center[0] - b.center[0] || a.center[1] - b.center[1] || a.center[2] - b.center[2]);
  const faces: FaceInfo[] = raw;
  const faceRoles = new Map(faces.map((f) => [f.index, f.role]));
  // Edge roles from the two faces that contain the edge (matched by a point on it).
  const faceEdges = faceEdgePoints(shape);
  const faceEdgeMids = faceEdges.map((es) => es.map((e) => e.mid));
  const edgesRaw = shape.edges.map((e) => tuple(e.pointAt(0.5)));
  const edges: { index: number; role: string; midpoint: Vec3 }[] = edgesRaw.map((midpoint, k) => {
    const owners: string[] = [];
    faceEdgeMids.forEach((mids, fi) => { if (mids.some((m) => dist(m, midpoint) < EPS)) owners.push(faceRoles.get(fi)!); });
    owners.sort();
    return { index: k, role: owners.length === 2 ? `${owners[0]}|${owners[1]}` : `edge:${k}`, midpoint };
  });
  // Two edges between the same two faces (a circle a seam cuts in two arcs): numbered in position order, as faces are.
  numberDuplicateRoles(edges, (a, b) => a.midpoint[0] - b.midpoint[0] || a.midpoint[1] - b.midpoint[1] || a.midpoint[2] - b.midpoint[2]);
  const sorted: EdgeInfo[] = edges.sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0)).map((e, index) => ({ ...e, index }));
  const faceEnds = faceEdges.map((es) => es.flatMap((e) => [e.start, e.end]));
  return { faces, edges: sorted, vertices: vertexRoles(shape, faceEnds, (fi) => faceRoles.get(fi)!) };
}

/** The OCCT classes a transform builds with. */
interface OcTransform {
  gp_Trsf: new () => { SetValues(...a: number[]): void; delete(): void };
  BRepBuilderAPI_Transform: new (s: unknown, t: unknown, copyGeom: boolean, copyMesh: boolean) => { IsDone(): boolean; Shape(): unknown; delete(): void };
}

/** The OCCT classes the boolean builds with (replicad wraps the operations, not their history). */
interface OcBoolean {
  BRepAlgoAPI_Fuse: new () => OcBooleanBuilder;
  BRepAlgoAPI_Cut: new () => OcBooleanBuilder;
  BRepAlgoAPI_Common: new () => OcBooleanBuilder;
  NCollection_List_TopoDS_Shape: new (from?: unknown) => OcShapeList;
  BRepCheck_Analyzer: new (s: unknown, geom?: boolean) => { IsValid(): boolean; delete(): void };
  BRepExtrema_DistShapeShape: new (a: unknown, b: unknown) => { IsDone(): boolean; Value(): number; InnerSolution(): boolean; NbSolution(): number; PointOnShape1(n: number): OcPnt; PointOnShape2(n: number): OcPnt; delete(): void };
  TopAbs_ShapeEnum: { TopAbs_SOLID: unknown };
  TopExp_Explorer: new (s: unknown, kind: unknown, avoid?: unknown) => { More(): boolean; Next(): void; delete(): void };
}
interface OcPnt {
  X(): number;
  Y(): number;
  Z(): number;
  delete(): void;
}
interface OcShapeList {
  Append(s: unknown): unknown;
  First(): OcShape;
  RemoveFirst(): void;
  Size(): number;
  delete(): void;
}
interface OcShape {
  IsSame(o: unknown): boolean;
  IsNull(): boolean;
  delete?: () => void;
}
interface OcBooleanBuilder {
  SetArguments(l: OcShapeList): void;
  SetTools(l: OcShapeList): void;
  SetRunParallel(f: boolean): void;
  Build(): void;
  HasErrors(): boolean;
  SimplifyResult(edges?: boolean, faces?: boolean, angular?: number): void;
  Modified(s: unknown): OcShapeList;
  IsDeleted(s: unknown): boolean;
  Shape(): unknown;
  delete(): void;
}

/** The OCCT fillet builder (replicad wraps the operation, not its history). */
interface OcFillet {
  BRepFilletAPI_MakeFillet: new (s: unknown, shape: unknown) => {
    Add(radius: number, edge: unknown): void;
    Shape(): unknown;
    Modified(s: unknown): OcShapeList;
    Generated(s: unknown): OcShapeList;
    IsDeleted(s: unknown): boolean;
    delete(): void;
  };
  ChFi3d_FilletShape: { ChFi3d_Rational: unknown };
}

/** The corner nearest `p`, if any. */
function nearest(corners: readonly { role: string; point: Vec3 }[], p: Vec3): { role: string; point: Vec3 } | undefined {
  let best: { role: string; point: Vec3 } | undefined;
  for (const c of corners) if (!best || dist(c.point, p) < dist(best.point, p)) best = c;
  return best;
}

/** Angular tolerance (radians) under which faces a boolean leaves side by side are merged (replicad's own). */
const UNIFY_ANGLE = 1e-3;

/** The solids in a shape. */
function solidCount(shape: unknown): number {
  const o = getOC() as unknown as OcBoolean;
  const ex = new o.TopExp_Explorer(shape, o.TopAbs_ShapeEnum.TopAbs_SOLID);
  let n = 0;
  try {
    for (; ex.More(); ex.Next()) n++;
  } finally {
    ex.delete();
  }
  return n;
}

/** The shapes of an OCCT list, read from a copy (the list a builder answers belongs to it). */
function listed(list: OcShapeList): OcShape[] {
  const o = getOC() as unknown as OcBoolean;
  const copy = new o.NCollection_List_TopoDS_Shape(list);
  const out: OcShape[] = [];
  try {
    while (copy.Size() > 0) {
      out.push(copy.First());
      copy.RemoveFirst();
    }
  } finally {
    copy.delete();
    list.delete();
  }
  return out;
}

/** One OCCT boolean of `args` with `tools`: the result and, for each of its faces, the role of the first operand face
 *  (arguments before tools, in order) it came from. */
function runBoolean(kind: "fuse" | "cut" | "common", args: readonly { shape: Shape3D; roles: readonly string[] }[], tools: readonly { shape: Shape3D; roles: readonly string[] }[]): { shape: Shape3D; roles: (string | null)[] } {
  const o = getOC() as unknown as OcBoolean;
  const builder = kind === "fuse" ? new o.BRepAlgoAPI_Fuse() : kind === "cut" ? new o.BRepAlgoAPI_Cut() : new o.BRepAlgoAPI_Common();
  const a = new o.NCollection_List_TopoDS_Shape(), t = new o.NCollection_List_TopoDS_Shape();
  try {
    for (const x of args) a.Append(x.shape.wrapped);
    for (const x of tools) t.Append(x.shape.wrapped);
    builder.SetArguments(a);
    builder.SetTools(t);
    // The WASM module runs one thread.
    builder.SetRunParallel(false);
    builder.Build();
    if (builder.HasErrors()) throw new Error(`the ${kind} did not build (OCCT reported errors)`);
    // Faces a boolean leaves side by side on one surface (a join's flush bottoms) become one; the builder's history
    // follows the merge.
    builder.SimplifyResult(true, true, UNIFY_ANGLE);
    const shape = cast(builder.Shape() as never) as unknown as Shape3D;
    const resultFaces = shape.faces;
    const roles: (string | null)[] = resultFaces.map(() => null);
    try {
      for (const operand of [...args, ...tools]) {
        const faces = operand.shape.faces;
        try {
          faces.forEach((f, k) => {
            const role = operand.roles[k] ?? `face:${k}`;
            if (builder.IsDeleted(f.wrapped)) return;
            const made = listed(builder.Modified(f.wrapped));
            // Not modified and not deleted: the face is in the result as it was.
            const images = made.length ? made : [f.wrapped as unknown as OcShape];
            for (const image of images) {
              const at = resultFaces.findIndex((r) => image.IsSame(r.wrapped));
              if (at >= 0 && roles[at] === null) roles[at] = role;
            }
            for (const m of made) m.delete?.();
          });
        } finally {
          free(...faces);
        }
      }
    } finally {
      free(...resultFaces);
    }
    return { shape, roles };
  } finally {
    a.delete();
    t.delete();
    builder.delete();
  }
}

// ---- Surface bodies: sheets, open edges and thicken ----

/** An OCCT object or class reached through the module itself: replicad wraps none of the offset, loft, sewing and
 *  shape-fix classes that thicken uses. Every member is callable or constructible and gives another such object; a
 *  number or boolean it returns is read with Number() or as a truth value, an enum value (an object, one per value) is
 *  compared with ===. */
type OccMember =
  | "Add" | "AddWire" | "Axis" | "Build" | "Current" | "Cylinder" | "Direction" | "Edge" | "Face" | "First" | "Generated"
  | "GetType" | "HashCode" | "Init" | "IsDone" | "IsSame" | "Location" | "Modified" | "More" | "Next" | "Perform"
  | "PerformByJoin" | "FixOrientation" | "Radius" | "RemoveFirst" | "Reversed" | "SewedShape" | "Shape" | "ShapeType" | "Shell" | "Size"
  | "Normal" | "Solid" | "UVBounds" | "Wire" | "X" | "Y" | "Z" | "delete" | "Append" | "SetArguments"
  | "BRep_Tool" | "BRepTools" | "BRepAlgoAPI_BuilderAlgo" | "NCollection_List_TopoDS_Shape" | "BRepGProp_Face" | "gp_Pnt" | "Degenerated" | "BRepAdaptor_Surface" | "BRepBuilderAPI_MakeSolid" | "BRepBuilderAPI_MakeWire" | "BRepBuilderAPI_Sewing"
  | "BRepOffsetAPI_MakeOffsetShape" | "BRepOffsetAPI_ThruSections" | "BRepPrimAPI_MakePrism" | "Message_ProgressRange"
  | "ReplicadShapeHasher" | "ShapeFix_Face" | "ShapeFix_Solid" | "BRepBuilderAPI_MakeFace" | "TopExp_Explorer" | "TopoDS" | "gp_Vec"
  | "BRepOffset_Mode" | "BRepOffset_Skin" | "GeomAbs_JoinType" | "GeomAbs_Intersection" | "GeomAbs_SurfaceType"
  | "GeomAbs_Cylinder" | "GeomAbs_Plane" | "TopAbs_ShapeEnum" | "TopAbs_FACE" | "TopAbs_EDGE" | "TopAbs_SHELL" | "TopAbs_SOLID" | "TopAbs_SHAPE" | "TopAbs_COMPOUND" | "TopAbs_COMPSOLID"
  | "FS" | "STEPControl_Reader" | "IFSelect_ReturnStatus" | "IFSelect_RetDone" | "ReadFile" | "TransferRoots" | "OneShape" | "StepModel" | "NbEntities" | "Value" | "TypeName" | "TransferEntity" | "NbShapes" | "IdentLabel" | "IsPartner" | "IsNull"
  | "TopLoc_Location" | "Located" | "Oriented" | "TopAbs_Orientation" | "TopAbs_FORWARD"
  | "SolidFromShell" | "TopoDS_Builder" | "TopoDS_Compound" | "MakeCompound" | "TDocStd_Document" | "TCollection_ExtendedString"
  | "XCAFDoc_ShapeTool" | "XCAFDoc_DocumentTool" | "ShapeTool" | "Main" | "SetAutoNaming" | "AddShape" | "AddSubShape" | "TDataStd_Name"
  | "Set" | "Interface_Static" | "SetIVal" | "SetCVal" | "XSControl_WorkSession" | "STEPCAFControl_Writer" | "SetNameMode" | "SetColorMode"
  | "SetLayerMode" | "writeFile" | "readFile" | "unlink" | "ColorTool" | "SetColor" | "Quantity_ColorRGBA" | "XCAFDoc_ColorType" | "XCAFDoc_ColorSurf"
  | "gp_Pln" | "gp_Dir"
  | "Triangulation" | "NbNodes" | "NbTriangles" | "Node" | "Triangle" | "Transformation" | "Transformed"
  | "TopLoc_Location" | "Orientation" | "TopAbs_Orientation" | "TopAbs_REVERSED" | "Surface" | "isNull"
  | "IsIdentity" | "Located" | "gp_Trsf" | "SetValues" | "NewShape" | "AddComponent" | "UpdateAssemblies";
type Occ = { readonly [K in OccMember]: Occ } & {
  (...args: unknown[]): Occ;
  new (...args: unknown[]): Occ;
};

function occ(): Occ {
  return getOC() as unknown as Occ;
}

/** The items of an OCCT list of shapes (emptied as it is read). */
function listItems(l: Occ): Occ[] {
  const out: Occ[] = [];
  for (; Number(l.Size()) > 0; l.RemoveFirst()) out.push(l.First());
  return out;
}

/** The sub-shapes of `shape` of one type (TopAbs_FACE, TopAbs_EDGE, TopAbs_SHELL, TopAbs_SOLID), in explorer order, repeats kept. */
function explore(shape: Occ, type: "TopAbs_FACE" | "TopAbs_EDGE" | "TopAbs_SHELL" | "TopAbs_SOLID"): Occ[] {
  const o = occ();
  const ex = new o.TopExp_Explorer(shape, o.TopAbs_ShapeEnum[type], o.TopAbs_ShapeEnum.TopAbs_SHAPE);
  const out: Occ[] = [];
  try {
    for (; ex.More(); ex.Next()) out.push(ex.Current());
  } finally {
    ex.delete();
  }
  return out;
}

/** The edges of `shape` that bound a face on one side only (upstream open_edge_count). A periodic face's seam is used
 *  twice by its face and is not open; a degenerated edge (a fillet corner's or a sphere's pole, a point in space) bounds
 *  nothing and is left out. */
function freeEdgeShapes(shape: Occ): Occ[] {
  const o = occ();
  const buckets = new Map<number, { edge: Occ; count: number }[]>();
  const order: { edge: Occ; count: number }[] = [];
  // Every handle explored here is freed but the free edges returned, which the caller frees (freeAll).
  for (const face of explore(shape, "TopAbs_FACE")) {
    for (const edge of explore(face, "TopAbs_EDGE")) {
      const e = o.TopoDS.Edge(edge);
      const degenerated = Boolean(o.BRep_Tool.Degenerated(e));
      e.delete();
      if (degenerated) {
        edge.delete();
        continue;
      }
      const h = Number(o.ReplicadShapeHasher.HashCode(edge, HASH_CODE_MAX));
      const bucket = buckets.get(h) ?? [];
      const seen = bucket.find((b) => b.edge.IsSame(edge));
      if (seen) {
        seen.count++;
        edge.delete();
      } else {
        const entry = { edge, count: 1 };
        bucket.push(entry), order.push(entry);
        buckets.set(h, bucket);
      }
    }
    face.delete();
  }
  const free: Occ[] = [];
  for (const e of order) {
    if (e.count === 1) free.push(e.edge);
    else e.edge.delete();
  }
  return free;
}

/** Frees OCCT handles this file explored or listed and holds no other reference to. */
function freeAll(handles: readonly Occ[]): void {
  for (const h of handles) h.delete();
}

function openEdgeCount(shape: Shape3D): number {
  const free = freeEdgeShapes(shape.wrapped as unknown as Occ);
  freeAll(free);
  return free.length;
}

/** The numbers each kind of coordinate a sheet's segment carries, for the finite and range checks (an arc's centre is
 *  left out: a nearly straight arc's lies far off, and the sheet is built from its three points). */
function chainCoords(s: ProfileSegment): number[] {
  if (s.kind === "circle") return [...s.center, s.r];
  if (s.kind === "arc") return [...s.from, ...s.to, ...s.mid];
  if (s.kind === "bezier") return [...s.from, ...s.to, ...s.pieces.flat(2), ...(s.weights?.flat() ?? [])];
  return [...s.from, ...s.to];
}

/** Where along the normal an extent starts and how far it runs (a symmetric one is centred on the plane). */
function extentSpan(extent: Extent): { start: number; length: number } {
  if (extent.type === "symmetric") return { start: -extent.distance / 2, length: extent.distance };
  if (extent.type === "span") return { start: extent.low, length: extent.high - extent.low };
  return { start: extent.direction === "negative" ? -extent.distance : 0, length: extent.distance };
}

/** A chain as one OCCT wire, each curve one edge (a circle alone one full circle about `axis`, or against it when it runs
 *  clockwise). Consecutive pieces
 *  meet at one point, and a chain whose end comes back to its start closes there exactly. */
function chainWire(chain: SegmentChain, world: (p: Vec2) => [number, number, number], axis: Vec3, summary: string) {
  const only = chain[0];
  if (!only) throw new KernelFailure("extrudeSheet", "an empty chain", summary);
  if (chain.length === 1 && only.kind === "circle") return assembleWire([makeCircle(only.r, world(only.center), only.cw ? [-axis[0], -axis[1], -axis[2]] : [...axis])]);
  // A circle inside a chain (another curve, picked before it, ends at its angle-0 point, where curveChains joins it)
  // runs round from that point and back as two half arcs, as upstream's circle segments do. Picked first, the circle
  // closes at once and is a chain of its own (upstream curve_chains alike).
  const startOf = (s: ProfileSegment): Vec2 => (s.kind === "circle" ? [s.center[0] + s.r, s.center[1]] : s.from);
  const endOf = (s: ProfileSegment): Vec2 => (s.kind === "circle" ? startOf(s) : s.to);
  const start = startOf(only), end = endOf(chain[chain.length - 1]!);
  const closed = Math.hypot(end[0] - start[0], end[1] - start[1]) < EPS;
  let from = start;
  const edges = chain.map((s, i) => {
    const to = closed && i === chain.length - 1 ? start : endOf(s);
    let e: Edge[];
    if (s.kind === "circle") {
      const [cx, cy] = s.center, up = s.cw ? -s.r : s.r;
      const far: Vec2 = [cx - s.r, cy];
      e = [makeThreePointArc(world(from), world([cx, cy + up]), world(far)), makeThreePointArc(world(far), world([cx, cy - up]), world(to))];
    } else if (s.kind === "arc") {
      // An arc whose ends meet (they close the chain) turns once round: two half arcs, as a circle in a chain, since
      // three points two of which coincide make no arc.
      if (Math.hypot(to[0] - from[0], to[1] - from[1]) < EPS) {
        const r = Math.hypot(from[0] - s.center[0], from[1] - s.center[1]), a0 = Math.atan2(from[1] - s.center[1], from[0] - s.center[0]);
        const at = (t: number): Vec2 => [s.center[0] + r * Math.cos(a0 + (s.ccw ? t : -t)), s.center[1] + r * Math.sin(a0 + (s.ccw ? t : -t))];
        e = [makeThreePointArc(world(from), world(at(Math.PI / 2)), world(at(Math.PI))), makeThreePointArc(world(at(Math.PI)), world(at((3 * Math.PI) / 2)), world(to))];
      } else e = [makeThreePointArc(world(from), world(s.mid), world(to))];
    }
    else if (s.kind === "bezier") e = sheetEdges(s, world, from, to);
    else e = [makeLine(world(from), world(to))];
    from = to;
    return e;
  });
  return assembleWire(edges.flat());
}

/** A wire swept straight along `normal` by `length`: its walls as one shell (no caps). */
function prismOf(wire: { wrapped: unknown; delete(): void }, normal: Vec3, length: number): Shape3D {
  const o = occ();
  const v = new o.gp_Vec(normal[0] * length, normal[1] * length, normal[2] * length);
  const maker = new o.BRepPrimAPI_MakePrism(wire.wrapped, v, false, true);
  let raw: Occ | null = null;
  try {
    // cast makes a handle of its own: the one Shape() returns, the maker and the wire are freed here.
    raw = maker.Shape();
    return cast(raw as never) as unknown as Shape3D;
  } finally {
    raw?.delete(), maker.delete(), v.delete(), wire.delete();
  }
}

/** The direction a segment runs at the sketch point `q` on (or near) it. */
function segmentTangent(s: ProfileSegment, q: Vec2): Vec2 {
  if (s.kind === "line") return [s.to[0] - s.from[0], s.to[1] - s.from[1]];
  if (s.kind === "arc" || s.kind === "circle") {
    const r = [q[0] - s.center[0], q[1] - s.center[1]] as const;
    const sign = (s.kind === "arc" && !s.ccw) || (s.kind === "circle" && s.cw) ? -1 : 1;
    return [-r[1] * sign, r[0] * sign];
  }
  const pts = bezierPolyline(s);
  let best = 0, bestD = Infinity;
  pts.forEach((p, i) => {
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < bestD) bestD = d, best = i;
  });
  const a = pts[Math.max(0, best - 1)]!, b = pts[Math.min(pts.length - 1, best + 1)]!;
  return [b[0] - a[0], b[1] - a[1]];
}

/** The segment of `segments` a wall through the sketch point `q` with normal `n` (in sketch coordinates) grew from: the
 *  nearest, and where curves cross at `q`, the one that runs square to `n` (a wall's normal is square to its curve). */
function wallSegment(segments: readonly ProfileSegment[], q: Vec2, n: Vec2): number {
  const d = segments.map((s) => segmentDistance(s, q));
  const near = Math.min(...d);
  let best = 0, bestSkew = Infinity;
  d.forEach((x, i) => {
    if (x > near + EPS) return;
    const t = segmentTangent(segments[i]!, q);
    const skew = Math.abs(t[0] * n[0] + t[1] * n[1]) / (Math.hypot(t[0], t[1]) || 1);
    if (skew < bestSkew) bestSkew = skew, best = i;
  });
  return best;
}

/** `sheet` turned, if it must be, so its faces face the way upstream's extrude_sheet walls do: the curve's direction
 *  crossed with the frame's normal (out of a profile traced counter-clockwise). OCCT's prism faces one wire one way
 *  and a full circle the other, so the first face is read and the whole shell turned when it faces wrong. */
function facingOut(sheet: Shape3D, chain: SegmentChain, frame: Frame, origin: Vec3): Shape3D {
  // The sheet is the caller's until this returns: freed here when reading its faces throws, or once reversed.
  let faces: Shape3D["faces"] = [];
  let outward: boolean;
  try {
    faces = sheet.faces;
    const f = faces[0]!;
    const p = tuple(f.pointOnSurface(0.5, 0.5));
    const n = tuple(f.normalAt(f.pointOnSurface(0.5, 0.5)));
    const d = sub(p, origin);
    const q: Vec2 = [dot(d, frame.xDir), dot(d, frame.yDir)];
    const t = segmentTangent(chain[wallSegment(chain, q, [dot(n, frame.xDir), dot(n, frame.yDir)])]!, q);
    const tangent = add([frame.xDir[0] * t[0], frame.xDir[1] * t[0], frame.xDir[2] * t[0]], frame.yDir, t[1]);
    outward = dot(n, cross(tangent, frame.normal)) >= 0;
  } catch (e) {
    // The caller (extrudeSheet) explains the failure; a trap is latched before anything is freed.
    latchTrap(e);
    freeAfterFailure(sheet, ...faces);
    throw e;
  }
  free(...faces);
  if (outward) return sheet;
  // cast makes a handle of its own: the reversed shape and the sheet go either way.
  let reversed: Occ | null = null;
  let out: Shape3D;
  try {
    reversed = (sheet.wrapped as unknown as Occ).Reversed();
    out = cast(reversed as never) as unknown as Shape3D;
  } catch (e) {
    latchTrap(e);
    freeAfterFailure(reversed, sheet);
    throw e;
  }
  free(reversed, sheet);
  return out;
}

/** Roles of an extruded sheet (GeometryKernel.extrudeSheet): `side:<curveId>` per wall; an edge two walls share
 *  `<roleA>|<roleB>`, a closed wall's seam `seam:<role>`; an open edge its wall's role with `bottom`, `top` or `end` by where
 *  it lies; a corner the roles of the walls that meet there and the kinds of the open edges that end there. */
function sheetTopology(shape: Shape3D, segments: readonly ProfileSegment[], frame: Frame, origin: Vec3, length: number): Topology {
  const local = (p: Vec3): Vec2 => {
    const d = sub(p, origin);
    return [dot(d, frame.xDir), dot(d, frame.yDir)];
  };
  const shapeFaces = shape.faces;
  const raw = shapeFaces.map((f, index) => {
    const p = f.pointOnSurface(0.5, 0.5), n = tuple(f.normalAt(p));
    const s = segments[wallSegment(segments, local(tuple(p)), [dot(n, frame.xDir), dot(n, frame.yDir)])]!;
    return { index, role: `side:${s.curveId}`, center: tuple(f.center), normal: tuple(f.normalAt()) };
  });
  free(...shapeFaces);
  numberRepeats(raw, (f) => f.center);
  const faceEdges = faceEdgePoints(shape);
  const kindAt = (p: Vec3): string => {
    const h = dot(sub(p, origin), frame.normal);
    return Math.abs(h) < 1e-6 * Math.max(1, length) ? "bottom" : Math.abs(h - length) < 1e-6 * Math.max(1, length) ? "top" : "end";
  };
  const freeEdges = freeEdgeShapes(shape.wrapped as unknown as Occ);
  const freeMids = freeEdges.map(edgeMid);
  freeAll(freeEdges);
  const shapeEdges = shape.edges;
  const freeEnds: { start: Vec3; end: Vec3; kind: string }[] = [];
  const edgesRaw = shapeEdges.map((e, k) => {
    const midpoint = tuple(e.pointAt(0.5));
    const owners: string[] = [];
    faceEdges.forEach((es, fi) => es.forEach((x) => { if (dist(x.mid, midpoint) < EPS) owners.push(raw[fi]!.role); }));
    let role: string;
    if (owners.length === 1 && freeMids.some((m) => dist(m, midpoint) < EPS)) {
      const kind = kindAt(midpoint);
      freeEnds.push({ start: tuple(e.startPoint), end: tuple(e.endPoint), kind });
      role = [owners[0]!, kind].sort().join("|");
    } else role = owners.length === 2 ? owners.sort().join("|") : owners.length === 1 ? `seam:${owners[0]}` : `edge:${k}`;
    return { index: k, role, midpoint };
  });
  free(...shapeEdges);
  numberRepeats(edgesRaw, (e) => e.midpoint);
  const edges: EdgeInfo[] = edgesRaw.sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0)).map((e, index) => ({ ...e, index }));
  const faceEnds = faceEdges.map((es) => es.flatMap((e) => [e.start, e.end]));
  const kinds = (p: Vec3) => [...new Set(freeEnds.filter((e) => dist(e.start, p) < EPS || dist(e.end, p) < EPS).map((e) => e.kind))];
  return { faces: raw, edges, vertices: vertexRoles(shape, faceEnds, (fi) => raw[fi]!.role, kinds) };
}

/** Items sharing a role numbered `#2`, `#3`… after the first, in position order (as extrudeTopology numbers faces). */
function numberRepeats<T extends { role: string }>(items: T[], at: (x: T) => Vec3): void {
  const byRole = new Map<string, T[]>();
  for (const x of items) byRole.set(x.role, [...(byRole.get(x.role) ?? []), x]);
  for (const group of byRole.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => at(a)[0] - at(b)[0] || at(a)[1] - at(b)[1] || at(a)[2] - at(b)[2]);
    group.forEach((x, k) => { if (k > 0) x.role = `${x.role}#${k + 1}`; });
  }
}

/** The shells of a sheet body, each its own replicad shape. */
function shellsOf(shape: Shape3D): Occ[] {
  return explore(shape.wrapped as unknown as Occ, "TopAbs_SHELL");
}

/** The role of the topology entry nearest `p` (a face's centre or an edge's midpoint), or null when none lies there. */
function roleNear<T extends { role: string }>(entries: readonly T[], at: (x: T) => Vec3, p: Vec3): string | null {
  let best: T | null = null, bestD = Infinity;
  for (const x of entries) {
    const d = dist(at(x), p);
    if (d < bestD) bestD = d, best = x;
  }
  return best && bestD < 1e-4 ? best.role : null;
}

/** Centre of mass of a face given as an OCCT shape. */
function faceCenter(face: Occ): Vec3 {
  const f = cast(face as never) as unknown as ReplicadFace;
  return tuple(f.center);
}

/** A face's centre and the point in the middle of its parameter range: together they tell apart faces whose centres
 *  coincide (a cylinder and its offset share their axis's middle). Sewing keeps both. */
function facePoints(face: Occ): FacePoints {
  const f = cast(face as never) as unknown as ReplicadFace;
  return { center: tuple(f.center), mid: tuple(f.pointOnSurface(0.5, 0.5)) };
}

interface FacePoints {
  readonly center: Vec3;
  readonly mid: Vec3;
}

/** The role recorded for the face of `made` whose centre and middle point lie nearest those of `at`. */
function madeRole(made: readonly (FacePoints & { role: string })[], at: FacePoints): string | null {
  let best: string | null = null, bestD = Infinity;
  for (const m of made) {
    const d = dist(m.center, at.center) + dist(m.mid, at.mid);
    if (d < bestD) bestD = d, best = m.role;
  }
  return bestD < 1e-4 ? best : null;
}

/** Midpoint of an edge given as an OCCT shape. */
function edgeMid(edge: Occ): Vec3 {
  const e = cast(edge as never) as unknown as ReplicadEdge;
  return tuple(e.pointAt(0.5));
}

/** Why thickening `shape` by `thickness` collapses one of its curved faces, or null. An offset toward a face's centre
 *  of curvature by its radius of curvature or more folds the face onto itself; OCCT would build a broken result rather
 *  than refuse. A cylinder's radius is exact; any other curved face (a spline's or an ellipse's wall) is sampled
 *  (curvatureRadii). */
function collapseError(shape: Shape3D, thickness: number, symmetric: boolean, roles: Topology): string | null {
  const o = occ();
  // Every explored face is freed, the ones after an early return too.
  const faces = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
  try {
    for (const face of faces) {
      const asFace = o.TopoDS.Face(face);
      const adaptor = new o.BRepAdaptor_Surface(asFace, true);
      let f: ReplicadFace | null = null;
      try {
        const type = adaptor.GetType();
        if (type === o.GeomAbs_SurfaceType.GeomAbs_Plane) continue;
        // The radius on each side of the face: `front` toward its normal (where a positive thickness grows), `back`.
        let front: number, back: number, exact: boolean;
        f = cast(face as never) as unknown as ReplicadFace;
        if (type === o.GeomAbs_SurfaceType.GeomAbs_Cylinder) {
          const cyl = adaptor.Cylinder();
          const r = Number(cyl.Radius());
          const ax = cyl.Axis(), loc = ax.Location(), dir = ax.Direction();
          const a: Vec3 = [Number(loc.X()), Number(loc.Y()), Number(loc.Z())], d: Vec3 = [Number(dir.X()), Number(dir.Y()), Number(dir.Z())];
          free(cyl, ax, loc, dir);
          const p = tuple(f.pointOnSurface(0.5, 0.5)), n = tuple(f.normalAt(f.pointOnSurface(0.5, 0.5)));
          const rel = sub(p, a), radial = unit(add(rel, d, -dot(rel, d)));
          const outward = dot(n, radial) > 0;
          [front, back, exact] = outward ? [Infinity, r, true] : [r, Infinity, true];
        } else {
          ({ front, back } = curvatureRadii(asFace));
          exact = false;
        }
        const t = Math.abs(thickness);
        const [reach, r] = symmetric ? [t / 2, Math.min(front, back)] : thickness > 0 ? [t, front] : [t, back];
        if (Number.isFinite(r) && reach >= r - EPS) {
          const role = roleNear(roles.faces, (x) => x.center, tuple(f.center)) ?? "a curved face";
          const radius = `${exact ? "" : "about "}${+r.toPrecision(exact ? 6 : 3)} mm`;
          return `thickening by ${thickness} mm${symmetric ? " (symmetric)" : ""} collapses ${role}: the offset reaches its radius of curvature (${radius}); thicken by less than ${radius}${symmetric ? " each way" : ""} toward its centre`;
        }
      } finally {
        free(f), adaptor.delete(), asFace.delete();
      }
    }
  } finally {
    freeAll(faces);
  }
  return null;
}

/** Why the solids thickened from a surface's shells cannot be one body, or null: two of them overlap (a profile's
 *  outer wall thickened inward into the wall of its hole), and a compound of them would count the shared material
 *  twice. Joining them waits for booleans, as operations other than `new` do. */
function overlapError(solids: readonly Shape3D[]): string | null {
  // Boxes first: shells far apart (a rib pattern's) need no boolean. OCCT's common of two solids that only share
  // their boxes is empty, not an error; a failure is thrown on to the thicken, which fails naming it.
  const boxes = solids.map((s) => {
    const box = s.boundingBox;
    try {
      return box.bounds;
    } finally {
      box.delete();
    }
  });
  const apart = (i: number, j: number) => [0, 1, 2].some((k) => boxes[i]![1][k]! < boxes[j]![0][k]! - EPS || boxes[j]![1][k]! < boxes[i]![0][k]! - EPS);
  for (let i = 0; i < solids.length; i++) {
    for (let j = i + 1; j < solids.length; j++) {
      if (apart(i, j)) continue;
      let common: Shape3D | null = null;
      let shared: number;
      try {
        common = solids[i]!.intersect(solids[j]!) as Shape3D;
        shared = volumeProperties(common).volume;
      } finally {
        free(common);
      }
      if (shared > EPS) {
        return `the thickened walls of the surface's shells ${i + 1} and ${j + 1} overlap by ${+shared.toPrecision(6)} mm³ (a profile's outline and its hole grown into each other); thicken by less, or the other way`;
      }
    }
  }
  return null;
}

/** Why a thickened solid cuts through itself, or null. Two walls of one open chain grown into each other (a hooked
 *  line thickened toward its hook) sew into a closed shell whose faces cross, and its volume counts the shared part
 *  twice; OCCT's general fuse of the solid's own faces splits a face only where another crosses it, as faces that
 *  just share an edge stay whole. */
function selfCrossError(solid: Shape3D): string | null {
  const o = occ();
  const faces = explore(solid.wrapped as unknown as Occ, "TopAbs_FACE");
  const list = new o.NCollection_List_TopoDS_Shape();
  const gf = new o.BRepAlgoAPI_BuilderAlgo();
  const range = new o.Message_ProgressRange();
  let result: Occ | null = null;
  try {
    for (const f of faces) list.Append(f);
    gf.SetArguments(list);
    gf.Build(range);
    if (!gf.IsDone()) throw new KernelFailure("thicken", "the check that the thickened walls do not cross each other failed", "general fuse of its faces");
    result = gf.Shape();
    const after = explore(result!, "TopAbs_FACE");
    freeAll(after);
    if (after.length > faces.length) return `the thickened walls run into each other (${after.length - faces.length} more faces where they cross or touch): a wall grows into another part of the same surface; thicken by less, or the other way`;
    return null;
  } finally {
    result?.delete();
    range.delete();
    gf.delete();
    list.delete();
    freeAll(faces);
  }
}

/** Samples per parameter direction for curvatureRadii, and its step as a fraction of the parameter range. */
const CURVATURE_SAMPLES = 16;
const CURVATURE_STEP = 1e-3;

/** The smallest radius of curvature of `face` on each side, sampled on a grid of its parameters: `front` where the
 *  centre of curvature lies along the face's normal, `back` where it lies behind. Two points a small step apart, each
 *  moved along its own normal by t, meet at t = the radius (t < 0: behind); normals that do not turn (a plane, a
 *  wall's straight direction) meet nowhere. Infinity where nothing curves that way. */
function curvatureRadii(face: Occ): { front: number; back: number } {
  const o = occ();
  const b = o.BRepTools.UVBounds(face, 0, 0, 0, 0) as unknown as { UMin: number; UMax: number; VMin: number; VMax: number };
  const props = new o.BRepGProp_Face(face, false);
  const P = new o.gp_Pnt(), N = new o.gp_Vec();
  const at = (u: number, v: number): { p: Vec3; n: Vec3 } | null => {
    props.Normal(u, v, P, N);
    const n: Vec3 = [Number(N.X()), Number(N.Y()), Number(N.Z())];
    const l = Math.hypot(...n);
    return l > 1e-12 ? { p: [Number(P.X()), Number(P.Y()), Number(P.Z())], n: [n[0] / l, n[1] / l, n[2] / l] } : null;
  };
  let front = Infinity, back = Infinity;
  try {
    const du = (b.UMax - b.UMin) * CURVATURE_STEP, dv = (b.VMax - b.VMin) * CURVATURE_STEP;
    for (let i = 0; i <= CURVATURE_SAMPLES; i++) {
      for (let j = 0; j <= CURVATURE_SAMPLES; j++) {
        // Stepping inward from the far edges, so every sample pair lies on the face.
        const u = b.UMin + ((b.UMax - b.UMin) * i) / CURVATURE_SAMPLES, v = b.VMin + ((b.VMax - b.VMin) * j) / CURVATURE_SAMPLES;
        const here = at(u, v);
        if (!here) continue;
        for (const [su, sv] of [[i < CURVATURE_SAMPLES ? du : -du, 0], [0, j < CURVATURE_SAMPLES ? dv : -dv]] as const) {
          const there = at(u + su, v + sv);
          if (!there) continue;
          const dp = sub(there.p, here.p), dn = sub(there.n, here.n);
          const turn = dot(dn, dn);
          if (turn < 1e-18) continue;
          const t = -dot(dp, dn) / turn;
          if (t > 0) front = Math.min(front, t);
          else if (t < 0) back = Math.min(back, -t);
        }
      }
    }
  } finally {
    props.delete(), P.delete(), N.delete();
  }
  return { front, back };
}

/** The offset of `shell` by `distance` along its faces' normals (OCCT's offset by join: neighbours stay joined, gaps
 *  across a sharp edge closed by intersection). */
function offsetShell(shell: Occ, distance: number): Occ {
  const o = occ();
  const mk = new o.BRepOffsetAPI_MakeOffsetShape();
  const range = new o.Message_ProgressRange();
  mk.PerformByJoin(shell, distance, 1e-7, o.BRepOffset_Mode.BRepOffset_Skin, false, false, o.GeomAbs_JoinType.GeomAbs_Intersection, false, range);
  range.delete();
  if (!mk.IsDone()) {
    mk.delete();
    throw new KernelFailure("thicken", `the offset of the surface by ${distance} mm failed`, `offset ${distance}`);
  }
  return mk;
}

/** The shapes of one type an offset made from `shape` (modified or generated from it). */
function offsetImages(mk: Occ, shape: Occ, type: "TopAbs_FACE" | "TopAbs_EDGE"): Occ[] {
  const o = occ();
  const out: Occ[] = [];
  for (const list of [mk.Modified(shape), mk.Generated(shape)]) {
    for (const x of listItems(list)) {
      if (x.ShapeType() === o.TopAbs_ShapeEnum[type]) out.push(x);
      else x.delete();
    }
    list.delete();
  }
  return out;
}

/** The wall from an open edge to its offset. A plane where the two lie in one, as every wall of an extruded sheet does
 *  (an exact plane keeps the body's measures on OCCT's exact integration: a B-spline wall would send them to the slow
 *  adaptive one, seconds for a circle's wall); else a ruled loft between them. OCCT objects made are pushed on `temps`. */
function wallBetween(edge: Occ, img: Occ, temps: Occ[]): Occ {
  const o = occ();
  const a = cast(edge as never) as unknown as ReplicadEdge, b = cast(img as never) as unknown as ReplicadEdge;
  temps.push(a as unknown as Occ, b as unknown as Occ);
  const wireOf = (...edges: unknown[]) => {
    const wire = assembleWire(edges as Edge[]);
    temps.push(wire as unknown as Occ);
    return wire.wrapped as unknown as Occ;
  };
  const line = (p: Vec3, q: Vec3) => {
    const e = makeLine([...p], [...q]);
    temps.push(e as unknown as Occ);
    return e;
  };
  let face: Occ | null = null;
  try {
    if (a.isClosed && b.isClosed) {
      // A closed edge and its offset bound an annulus: the longer is its outline, the other its hole.
      const [outer, inner] = measureLength(a as never) >= measureLength(b as never) ? [a, b] : [b, a];
      const maker = new o.BRepBuilderAPI_MakeFace(wireOf(outer), true);
      temps.push(maker);
      if (maker.IsDone()) {
        maker.Add(wireOf(inner));
        const unfixed = maker.Face();
        temps.push(unfixed);
        const fix = new o.ShapeFix_Face(unfixed);
        temps.push(fix);
        fix.FixOrientation();
        face = fix.Face();
      }
    } else if (!a.isClosed && !b.isClosed) {
      // Each end joined to the offset's end nearest it by a straight line.
      const p0 = tuple(a.startPoint), p1 = tuple(a.endPoint), q0 = tuple(b.startPoint), q1 = tuple(b.endPoint);
      const [qa, qb] = dist(p0, q0) + dist(p1, q1) <= dist(p0, q1) + dist(p1, q0) ? [q0, q1] : [q1, q0];
      const maker = new o.BRepBuilderAPI_MakeFace(wireOf(a, line(p1, qb), b, line(qa, p0)), true);
      temps.push(maker);
      if (maker.IsDone()) face = maker.Face();
    }
  } catch (e) {
    if (e instanceof WebAssembly.RuntimeError) throw e; // a trap: the thicken latches it (explain)
    face = null; // not one plane: lofted below
  }
  if (face) return face;
  const loft = new o.BRepOffsetAPI_ThruSections(false, true, 1e-6);
  const e1 = o.TopoDS.Edge(edge), e2 = o.TopoDS.Edge(img);
  const w1 = new o.BRepBuilderAPI_MakeWire(e1), w2 = new o.BRepBuilderAPI_MakeWire(e2);
  temps.push(loft, e1, e2, w1, w2);
  const r1 = w1.Wire(), r2 = w2.Wire();
  temps.push(r1, r2);
  loft.AddWire(r1);
  loft.AddWire(r2);
  const range = new o.Message_ProgressRange();
  loft.Build(range);
  range.delete();
  return loft.Shape();
}

/** The first edge among the shapes an offset made from `edge`; every image goes into `temps` to be freed. */
function offsetImage(mk: Occ, edge: Occ, temps: Occ[]): Occ | null {
  const images = offsetImages(mk, edge, "TopAbs_EDGE");
  temps.push(...images);
  return images[0] ?? null;
}

/** One shell thickened into a solid: the shell (or, symmetric, its offset by half the thickness back), its offset by
 *  the thickness, and a ruled wall from each open edge to that edge's offset, sewn and closed. Each face made is
 *  recorded in `made` with its role (GeometryKernel.thicken), found by its centre afterwards: sewing keeps faces. */
function thickShell(shell: Occ, thickness: number, symmetric: boolean, roles: Topology, made: (FacePoints & { role: string })[]): Shape3D {
  const o = occ();
  const temps: Occ[] = [];
  try {
    // A face of the source and an open edge of it, with their roles; a symmetric base is the source moved back by half.
    // Every handle explored or listed goes into temps, freed when the solid is built.
    const tracked = (xs: Occ[]) => (temps.push(...xs), xs);
    const sourceFaces = tracked(explore(shell, "TopAbs_FACE")).map((f) => ({ face: f, role: roleNear(roles.faces, (x) => x.center, faceCenter(f)) ?? "face" }));
    const sourceEdges = tracked(freeEdgeShapes(shell)).map((e) => ({ edge: e, role: roleNear(roles.edges, (x) => x.midpoint, edgeMid(e)) ?? "edge" }));
    let base = shell;
    let baseFaces = sourceFaces;
    let baseEdges = sourceEdges;
    let step = thickness;
    if (symmetric) {
      const back = offsetShell(shell, -thickness / 2);
      temps.push(back);
      base = back.Shape();
      temps.push(base);
      baseFaces = sourceFaces.flatMap(({ face, role }) => tracked(offsetImages(back, face, "TopAbs_FACE")).map((f) => ({ face: f, role })));
      baseEdges = sourceEdges.map(({ edge, role }) => {
        const img = offsetImage(back, edge, temps);
        if (!img) throw new KernelFailure("thicken", `the offset lost open edge ${role}`, `thickness ${thickness}, symmetric`);
        return { edge: img, role };
      });
    }
    const mk = offsetShell(base, step);
    temps.push(mk);
    const front = (r: string) => r, behind = (r: string) => `opposite:${r}`;
    // The skin on the side the normals point to keeps the face's role: the offset when it runs along them.
    const [offsetName, baseName] = thickness > 0 ? [front, behind] : [behind, front];
    for (const { face, role } of baseFaces) {
      made.push({ ...facePoints(face), role: baseName(role) });
      for (const f of tracked(offsetImages(mk, face, "TopAbs_FACE"))) made.push({ ...facePoints(f), role: offsetName(role) });
    }
    const sew = new o.BRepBuilderAPI_Sewing(1e-6, true, true, true, false);
    temps.push(sew);
    sew.Add(base);
    const offsetSkin = mk.Shape();
    temps.push(offsetSkin);
    sew.Add(offsetSkin);
    for (const { edge, role } of baseEdges) {
      const img = offsetImage(mk, edge, temps);
      if (!img) throw new KernelFailure("thicken", `the offset lost open edge ${role}`, `thickness ${thickness}`);
      const wall = wallBetween(edge, img, temps);
      temps.push(wall);
      for (const f of tracked(explore(wall, "TopAbs_FACE"))) made.push({ ...facePoints(f), role: `wall:${role}` });
      sew.Add(wall);
    }
    const range = new o.Message_ProgressRange();
    sew.Perform(range);
    range.delete();
    const sewn = sew.SewedShape();
    temps.push(sewn);
    if (sewn.ShapeType() !== o.TopAbs_ShapeEnum.TopAbs_SHELL) {
      throw new KernelFailure("thicken", "the skins and walls did not sew into one closed shell (the offset faces meet or cross?)", `thickness ${thickness}`);
    }
    const solid = new o.BRepBuilderAPI_MakeSolid();
    temps.push(solid);
    const sewnShell = o.TopoDS.Shell(sewn);
    temps.push(sewnShell);
    solid.Add(sewnShell);
    // Sewing leaves the shell facing either way: the fix turns the solid outward.
    const fix = new o.ShapeFix_Solid();
    temps.push(fix);
    const unfixed = solid.Solid();
    temps.push(unfixed);
    fix.Init(unfixed);
    const r2 = new o.Message_ProgressRange();
    fix.Perform(r2);
    r2.delete();
    // cast makes a handle of its own: the one Solid() returns is freed with the temps.
    const fixed = fix.Solid();
    temps.push(fixed);
    return cast(fixed as never) as unknown as Shape3D;
  } finally {
    for (const t of temps.reverse()) t.delete();
  }
}

/** Roles of a thickened body: each face by the face recorded at its centre (thickShell), edges by the two faces that
 *  share them, corners by the faces that meet there. */
function thickTopology(shape: Shape3D, made: readonly (FacePoints & { role: string })[]): Topology {
  const shapeFaces = shape.faces;
  const faces = shapeFaces.map((f, index) => {
    const center = tuple(f.center);
    return { index, role: madeRole(made, { center, mid: tuple(f.pointOnSurface(0.5, 0.5)) }) ?? `face:${index}`, center, normal: tuple(f.normalAt()) };
  });
  free(...shapeFaces);
  numberRepeats(faces, (f) => f.center);
  const faceEdges = faceEdgePoints(shape);
  const shapeEdges = shape.edges;
  const edgesRaw = shapeEdges.map((e, k) => {
    const midpoint = tuple(e.pointAt(0.5));
    const owners: string[] = [];
    faceEdges.forEach((es, fi) => es.forEach((x) => { if (dist(x.mid, midpoint) < EPS) owners.push(faces[fi]!.role); }));
    // A closed body has no open edge: an edge of one face is that face's seam.
    return { index: k, role: owners.length === 2 ? owners.sort().join("|") : owners.length === 1 ? `seam:${owners[0]}` : `edge:${k}`, midpoint };
  });
  free(...shapeEdges);
  numberRepeats(edgesRaw, (e) => e.midpoint);
  const edges: EdgeInfo[] = edgesRaw.sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0)).map((e, index) => ({ ...e, index }));
  const faceEnds = faceEdges.map((es) => es.flatMap((e) => [e.start, e.end]));
  return { faces, edges, vertices: vertexRoles(shape, faceEnds, (fi) => faces[fi]!.role) };
}

// ---- Mesh bodies as tessellated STEP geometry (plan step M5) ----

let meshScratchFiles = 0;

/** `mesh` as an OCCT shape whose one face holds the mesh as its triangulation and has no surface: a solid when `solid`
 *  (the mesh closes), else a shell. Made by reading the mesh's tessellated STEP text (src/mesh/step.ts), as no binding
 *  gives a face a triangulation directly; OCCT's STEP writer writes such a shape as TESSELLATED_SOLID or SHELL. */
export function meshShape(mesh: TriMesh, solid: boolean): Shape3D {
  const summary = `mesh of ${mesh.indices.length / 3} triangles`;
  const o = occ();
  const file = `/nuocad-mesh-${++meshScratchFiles}.step`;
  const temps: Occ[] = [];
  const keep = (x: Occ): Occ => (temps.push(x), x);
  try {
    o.FS.writeFile(file, new TextEncoder().encode(meshStepText(mesh, solid)));
    const reader = keep(new o.STEPControl_Reader());
    if (reader.ReadFile(file) !== o.IFSelect_ReturnStatus.IFSelect_RetDone) throw new KernelFailure("meshShape", "OCCT could not read the mesh's tessellated STEP text", summary);
    reader.TransferRoots(keep(new o.Message_ProgressRange()));
    const shape = reader.OneShape();
    if (!shape || shape.IsNull()) throw new KernelFailure("meshShape", "OCCT made no shape of the mesh's tessellated STEP text", summary);
    return cast(shape as never) as unknown as Shape3D;
  } catch (e) {
    if (e instanceof KernelFailure) throw e;
    throw explain("meshShape", e, summary);
  } finally {
    try {
      o.FS.unlink(file);
    } catch {
      /* never written */
    }
    for (const t of temps.reverse()) t.delete();
  }
}

/** Whether OCCT's `face` has a surface (a face read from tessellated STEP geometry has none, only a triangulation). */
function hasSurface(face: Occ): boolean {
  try {
    const surface = occ().BRep_Tool.Surface(face);
    try {
      return !!surface && !(surface.isNull?.() || surface.IsNull?.());
    } finally {
      surface?.delete?.();
    }
  } catch {
    return false;
  }
}

/** The triangles of `shape` when none of its faces has a surface and each has a triangulation (what OCCT reads of a STEP
 *  file's tessellated geometry), as one mesh: points placed by their faces' locations, a reversed face's triangles turned,
 *  only equal points joined (upstream's rule) and the sheets oriented as the source mostly is (orientMesh). Null when a
 *  face has a surface or no triangulation, or there are no faces. */
export function triangulatedMesh(shape: Shape3D): TriMesh | null {
  const o = occ();
  const faces = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
  const positions: number[] = [];
  const triangles: number[] = [];
  const temps: Occ[] = [];
  const keep = (x: Occ): Occ => (temps.push(x), x);
  try {
    if (!faces.length) return null;
    for (const raw of faces) {
      const face = keep(o.TopoDS.Face(raw));
      if (hasSurface(face)) return null;
      const location = keep(new o.TopLoc_Location());
      const tri = o.BRep_Tool.Triangulation(face, location, 0);
      if (!tri || tri.isNull?.() || tri.IsNull?.()) return null;
      keep(tri);
      const placed = keep(location.Transformation());
      const base = positions.length / 3;
      const nodes = Number(tri.NbNodes());
      for (let i = 1; i <= nodes; i++) {
        const p = keep(keep(tri.Node(i)).Transformed(placed));
        positions.push(Number(p.X()), Number(p.Y()), Number(p.Z()));
      }
      const reversed = face.Orientation() === o.TopAbs_Orientation.TopAbs_REVERSED;
      const count = Number(tri.NbTriangles());
      for (let t = 1; t <= count; t++) {
        const tr = keep(tri.Triangle(t));
        const a = base + Number(tr.Value(1)) - 1, b = base + Number(tr.Value(2)) - 1, c = base + Number(tr.Value(3)) - 1;
        if (reversed) triangles.push(a, c, b);
        else triangles.push(a, b, c);
      }
    }
  } finally {
    for (const t of temps.reverse()) t.delete?.();
    freeAll(faces);
  }
  const welded = weldMesh(Float64Array.from(positions), Uint32Array.from(triangles), 0);
  return orientMesh(welded).mesh;
}

// ---- Mesh bodies rebuilt as faceted solids ----

/** Most triangles mesh.convert takes (NuoCAD's: each flat face is an OCCT face, sewn with every other). */
export const MAX_CONVERT_TRIANGLES = 200_000;

/** The flat faces of `mesh` (planarFacets) as OCCT faces on their planes, sewn within `tolerance`, each closed shell
 *  made a solid facing out. A shell that faces out of its material (positive signed volume, as the oriented mesh's
 *  outer skins do) is a piece of the body; one that faces into itself (an inner skin round a void) is cut from it. */
function facetedSolid(mesh: TriMesh, tolerance: number, summary: string): Shape3D {
  const o = occ();
  const temps: Occ[] = [];
  const keep = (x: Occ): Occ => (temps.push(x), x);
  const made: Shape3D[] = [];
  let shells: Occ[] = [];
  let result: Shape3D | null = null;
  try {
    const sewing = keep(new o.BRepBuilderAPI_Sewing(tolerance, true, true, true, false));
    for (const f of planarFacets(mesh, tolerance)) {
      const wires = f.loops.map((loop) => assembleWire(loop.map((p, i) => makeLine(p as [number, number, number], loop[(i + 1) % loop.length] as [number, number, number]))));
      try {
        const plane = keep(new o.gp_Pln(keep(new o.gp_Pnt(...f.origin)), keep(new o.gp_Dir(...f.normal))));
        const maker = keep(new o.BRepBuilderAPI_MakeFace(plane, wires[0]!.wrapped, true));
        for (const hole of wires.slice(1)) maker.Add(hole.wrapped);
        if (!maker.IsDone()) throw new KernelFailure("meshToSolid", "a flat face of the mesh did not build", summary);
        const fix = keep(new o.ShapeFix_Face(keep(maker.Face())));
        fix.FixOrientation();
        sewing.Add(keep(fix.Face()));
      } finally {
        for (const w of wires) w.delete();
      }
    }
    const range = keep(new o.Message_ProgressRange());
    sewing.Perform(range);
    const sewn = keep(sewing.SewedShape());
    shells = explore(sewn, "TopAbs_SHELL");
    if (!shells.length) throw new KernelFailure("meshToSolid", "the flat faces did not sew into a shell", summary);
    const parts: { solid: Shape3D; facing: number }[] = [];
    for (const shell of shells) {
      const facing = measureShapeVolumeProperties({ wrapped: shell } as never).volume;
      const fix = keep(new o.ShapeFix_Solid());
      // cast makes a handle of its own: the one SolidFromShell returns is freed with the temps.
      const solid = cast(keep(fix.SolidFromShell(keep(o.TopoDS.Shell(shell)))) as never) as unknown as Shape3D;
      made.push(solid);
      parts.push({ solid, facing });
    }
    // Largest first: a shell inside another is smaller than it, so a cavity is cut before the solid inside it is added
    // again (an island in a void in a block). Disjoint shells do not touch, so their order does not matter.
    parts.sort((a, b) => Math.abs(b.facing) - Math.abs(a.facing));
    if (!(parts[0]!.facing > 0)) throw new KernelFailure("meshToSolid", "the largest shell of the mesh faces inward: there is no outer skin to make a solid of", summary);
    let solid = parts[0]!.solid;
    for (const p of parts.slice(1)) {
      solid = (p.facing > 0 ? solid.fuse(p.solid) : solid.cut(p.solid)) as Shape3D;
      made.push(solid);
    }
    // Each shell of the mesh is a shell of the solid: an outer skin, or the inner skin round a void. One that went (a
    // shell facing inward inside no other, which a cut leaves as it was; shells that cross, which a fuse joins) would
    // be geometry lost without a word.
    const kept = explore(solid.wrapped as unknown as Occ, "TopAbs_SHELL");
    const count = kept.length;
    freeAll(kept);
    if (count !== shells.length) throw new KernelFailure("meshToSolid", `the solid has ${count} of the mesh's ${shells.length} shells: a shell faces inward inside no other, or shells cross`, summary);
    result = solid;
    return solid;
  } finally {
    for (const s of made) if (s !== result) s.delete();
    freeAll(shells);
    for (const t of temps.reverse()) t.delete();
  }
}

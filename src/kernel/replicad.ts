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
  makeBSplineApproximation,
  measureArea,
  measureLength,
  measureShapeSurfaceProperties,
  measureShapeVolumeProperties,
  setOC,
  Vector,
  type Shape3D,
} from "replicad";
import { applyPoint, determinant, IDENTITY_MAT, MAX_PLACEMENT_DEPTH } from "../geom/placement.js";
import { homogeneous, homogeneousAt } from "./bezier.js";
import { screwCheck, screwFrame, screwPoint, screwWalls, sectionCurves, sectionPolygon, toScrew, type SectionCurve } from "./helix.js";
import { booleanDoubts, heldVolume, type Doubt, type Triangles } from "./booleanCheck.js";
import { mitreCut, mitredPath, mitresHold, type MitredPath } from "./mitre.js";
import { atPathStart, MAX_TWIST_DEG, sectionReach, turnsOntoItself, twistCrosses, twistedLoop, twistMotion, type TwistMotion } from "./twist.js";
import { pieceEnd, pieceLength, pieceNumbers, pieceStart, pieceTangent } from "./spacePath.js";
import { edgeDefects, weldGap, weldWithin } from "./tessellation.js";
import { BELOW, closingDepth, closingWords, distanceBelow, firstClosing, TAPER_CLOSES, TAPER_HINT, taperBelow } from "./taperclose.js";
import { isMeshBody, meshBody, refuseMesh, tessellateMesh } from "./meshbody.js";
import { mapMesh, measureMesh, orientMesh, weldMesh, type TriMesh } from "../mesh/trimesh.js";
import { planarFacets } from "../mesh/facets.js";
import { meshStepText } from "../mesh/step.js";
import { firstFaces } from "./chamferSides.js";
import { combinedReport, FairError, fairNet, fairOptionsError, type FairOptions, type FairReport } from "./fair.js";
import { heightFill, loopRise, rimCorners, type RimPoint } from "./heightFill.js";
import { matchSide, SIDE_SAMPLES, type MatchSideFailure } from "./matchSide.js";
import {
  KernelFailure,
  MAX_TAPER_DEG,
  MIN_LENGTH_MM,
  MIN_SOLID_MM,
  clearsAxis,
  MIN_SHELL_MM,
  nameBy,
  namedAs,
  OPEN_BODY,
  type Notice,
  type SplitEdges,
  type SplitLumps,
  type Body,
  type BooleanOperation,
  type BooleanResult,
  type BodyDistance,
  type PointToSkin,
  type RoledBody,
  type ChamferSize,
  type FilletNames,
  type ShellNames,
  type ShellOptions,
  type EdgeCurve,
  type EdgeFacts,
  type EdgeTopology,
  type EdgeInfo,
  type FaceGeometry,
  type FaceAmong,
  type FaceDescriptor,
  type FaceSetRefusal,
  type FaceSetTool,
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
  type NamedBody,
  type PatchEdge,
  type PatchContinuity,
  type RuledOptions,
  type BlendSide,
  type CornerShape,
  type CornerSide,
  type CornerTrim,
  type NetworkCurve,
  type ExtendLimit,
  type ExtendMode,
  type ExtendOptions,
  type SectionRegion,
  type StitchOptions,
  type TrimKeep,
  type SplitCut,
  type SplitLump,
  type TrimTool,
  type Profile,
  type ProfileLoop,
  type ProfileSegment,
  type PlanarAxis,
  type PlanarPath,
  type PrimitiveSolid,
  type RevolveSpan,
  type SweepOptions,
  type LoftSection,
  type SegmentChain,
  type SpacePath,
  type SpacePiece,
  type EdgeAt,
  type EdgeEnds,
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
import { hasRoom, measureTriangles, solidBehindWalls, type FaceTriangles } from "./shellSamples.js";
import { errorText } from "../util/error.js";
import { add, cross, dist3, dot, len3, sub } from "../geom/vec3.js";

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
let oc: { getExceptionMessage?: (e: unknown) => unknown; wasmMemory?: WebAssembly.Memory } | null = null;

/** How the OCCT module finds its .wasm: where it is (`locateFile`), or the module itself, compiled already or still
 *  compiling (`module`), so a worker can fetch it before this file's own code has loaded. */
export interface OcctSource {
  readonly locateFile?: (file: string) => string;
  readonly module?: Promise<WebAssembly.Module>;
}

/** Loads the OCCT module once per process (≈80 ms in bun for the 23 MB wasm, measured 2026-10-19). A browser
 *  bundle passes `locateFile` with the wasm URL its bundler emitted. */
export async function initReplicadKernel(options?: OcctSource): Promise<ReplicadKernel> {
  if (!ocReady) {
    ocReady = (async () => {
      // OCCT's STEP reader and writer print their progress and statistics to standard output (an MCP server's stdout
      // is its protocol stream): its stdout is dropped; its error stream stays.
      const { module, ...rest } = options ?? {};
      // Emscripten's instantiateWasm answers through a callback and hears of no failure: a module that does not compile
      // or instantiate rejects the load here instead of leaving it waiting.
      let instantiateFailed: (e: unknown) => void = () => undefined;
      const failed = new Promise<never>((_, reject) => (instantiateFailed = reject));
      const given = module && {
        instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance, m: WebAssembly.Module) => void) => {
          module.then(async (m) => done(await WebAssembly.instantiate(m, imports), m)).catch(instantiateFailed);
          return {};
        },
      };
      const instance = await Promise.race([failed, opencascade({ ...rest, ...given, print: () => {} } as never)]);
      setOC(instance as Parameters<typeof setOC>[0]);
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
  freeListAfterFailure(xs);
}

/** freeAfterFailure for a list that grows with the body: a call takes only so many arguments. */
function freeListAfterFailure(xs: readonly unknown[]): void {
  if (trapped) return;
  try {
    for (const x of xs) free(x);
  } catch (e) {
    latchTrap(e);
  }
}

/** `work` with a list for the handles it makes, which are freed after it. A trap while they are freed is thrown when all
 *  went well before: nothing more may run on that instance. After a failure it is latched, and the failure thrown. */
function withTemps<T>(work: (temps: Occ[]) => T): T {
  const temps: Occ[] = [];
  let out: T;
  try {
    out = work(temps);
  } catch (e) {
    latchTrap(e); // before the free: never on a trapped instance
    freeListAfterFailure(temps.reverse());
    throw e;
  }
  for (const x of temps.reverse()) free(x);
  return out;
}

/** Takes the answer out of the handles withTemps frees. */
function keepFrom(temps: Occ[], shape: Shape3D): void {
  temps.splice(temps.indexOf(shape as unknown as Occ), 1);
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

/** Relative error OCCT's Gauss–Kronrod integration is run to on a body with a free-form face. */
const MEASURE_EPS = 1e-9;

/** Volume and centre of mass. OCCT's fixed-order Gauss integration is off by about 1e-5 of the volume over a spline's
 *  wall; a body with a free-form face is integrated by Gauss–Kronrod span by span instead (VolumePropertiesGK, exact to
 *  rounding on a spline's extrusion, measured 2026-11-18). A wrapped emboss's faces are non-rational B-splines trimmed by
 *  their outline, where fixed order is off by 1e-2 of the face's share: they take Gauss–Kronrod.
 *  A smooth loft's walls are non-rational B-splines of one knot span each way with their natural bounds: Gauss–Kronrod
 *  takes one to several seconds for such a body, and fixed order matches it to rounding (untrimmedPatch), so such patches
 *  are integrated by fixed order, and beside other free-form faces (a smooth loft with a hole cut in one wall) only those
 *  by Gauss–Kronrod: 1e-15 of the volume off Gauss–Kronrod over the whole of the sweeping-and-lofting demo's loft with a
 *  rounded hole, in 80 ms instead of 2.3 s (measured 2026-12-22).
 *  Rational B-splines are the walls that a sweep leaves along a curve (BRepOffsetAPI_MakePipeShell, degree 6 by up to 11),
 *  a fillet's along a curved edge, the round ones of STEP files that write every surface as a spline, and those of a helical
 *  sweep (screwSweep) of a round section. Fixed order spreads one rule of at most 61 points over all the knot spans of such
 *  a wall and of the line that trims it: 1e-7 of the volume off over a sweep's whole wall, but 23 % over half a tube round a
 *  tight bend, 1e-3 over a helical wall and 9e-3 over a cylinder from a STEP file. Gauss–Kronrod is right, and takes up to
 *  10 s a face. OCCT's adaptive integration takes knot span by knot span and gets them, and the analytic faces they trim,
 *  right to 1e-7 in about the time of fixed order (measured 2026-12-30: closed forms, and Gauss–Kronrod on 80 sweeps, pipes
 *  and fillets, whole and trimmed), but for a helical wall cut along its length (1e-4, TODOS.md). It is off by up to 13 %
 *  over an extruded spline, so a body with such walls has its other free-form faces integrated apart, as in a body without
 *  them. */
function volumeProperties(shape: Shape3D): { volume: number; centerOfMass: Vec3 } {
  return withTemps((own) => {
    // Each as often as the shape holds it.
    const held = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
    own.push(...held);
    const faces = held.map((f) => cast(f as never) as unknown as ReplicadFace);
    own.push(...(faces as unknown as Occ[]));
    const { walls, within } = splineWalls(faces);
    const freeForm = faces.filter((f) => !walls.has(f) && !ANALYTIC_SURFACES.includes(f.geomType));
    const patches = freeForm.filter(untrimmedPatch);
    const rest = patches.length === freeForm.length ? "fixed" : "gauss-kronrod";
    if (!walls.size) {
      if (rest === "fixed") return volumeBy(rest, shape);
      if (!patches.length) return wholeByGaussKronrod(shape);
    } else if (!freeForm.length) return volumeBy("adaptive", shape, within);
    // What some of the faces add is the signed volume between them and a point, and both parts must take it from the same
    // one: OCCT takes it from the mean of a shape's vertices, so each part also holds those of the faces it leaves out.
    const apart = (of: readonly ReplicadFace[], method: "fixed" | "gauss-kronrod" | "adaptive") => withTemps((temps) => {
      const corners = faces.filter((f) => !of.includes(f)).flatMap((f) => explore(f.wrapped as unknown as Occ, "TopAbs_VERTEX"));
      temps.push(...corners);
      return volumeBy(method, { wrapped: compoundOf([...of.map((f) => f.wrapped as unknown as Occ), ...corners], temps) }, within);
    });
    const first = walls.size ? freeForm : patches, others = faces.filter((f) => !first.includes(f));
    const p = apart(first, walls.size ? rest : "fixed"), q = apart(others, walls.size ? "adaptive" : "gauss-kronrod"), volume = p.volume + q.volume;
    const mean = (k: 0 | 1 | 2) => (volume === 0 ? 0 : (p.centerOfMass[k] * p.volume + q.centerOfMass[k] * q.volume) / volume);
    return { volume, centerOfMass: [mean(0), mean(1), mean(2)] };
  });
}

/** The faces on helical and rational spline walls, and the relative error the adaptive integration takes for them. */
function splineWalls(faces: readonly ReplicadFace[]): { walls: ReadonlySet<ReplicadFace>; rational: boolean; within: number } {
  const screws = faces.filter(screwSurface), others = faces.filter((f) => !screws.includes(f) && rationalSpline(f)), rational = others.length > 0;
  return { walls: new Set([...screws, ...others]), rational, within: rational ? RATIONAL_MEASURE_EPS : SCREW_MEASURE_EPS };
}

/** The volume and centre of mass of a whole body by Gauss–Kronrod, the two integrated apart. OCCT refines a face until its
 *  volume and its three moments are each right to MEASURE_EPS of themselves, and takes the moments from the mean of the
 *  shape's vertices. In a body that lies evenly around that point a moment is zero, and no error is a small enough share of
 *  it: up to 10 s for a round section swept at a slant round a corner, or a rectangle swept round a circle. The volume alone
 *  takes milliseconds and comes out the same to the last bit; the moments are taken from a point a quarter of the body's
 *  diagonal to the side, where they are not zero. That moves the centre by less than 1e-6 mm, and by up to 3e-5 mm where the
 *  faces meet within the kernel's tolerance only, more the farther the point lies (measured 2026-12-25). */
function wholeByGaussKronrod(shape: Shape3D): { volume: number; centerOfMass: Vec3 } {
  const { BRepGProp, GProp_GProps } = getOC() as unknown as OcProps, o = occ();
  return withTemps((temps) => {
    const props = new GProp_GProps();
    temps.push(props as unknown as Occ);
    BRepGProp.VolumePropertiesGK(shape.wrapped, props, MEASURE_EPS, false, true, false, false, false);
    // One more vertex moves the mean of them all by its distance over their number.
    const whole = shape.wrapped as unknown as Occ, vertices = explore(whole, "TopAbs_VERTEX"), [min, max] = shape.boundingBox.bounds;
    temps.push(...vertices);
    const far = 0.25 * (vertices.length + 1) * Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    const at = new o.gp_Pnt((min[0] + max[0]) / 2 + 0.68 * far, (min[1] + max[1]) / 2 + 0.56 * far, (min[2] + max[2]) / 2 + 0.47 * far);
    const maker = new o.BRepBuilderAPI_MakeVertex(at), aside = maker.Vertex();
    temps.push(at, maker, aside);
    return { volume: props.Mass(), centerOfMass: volumeBy("gauss-kronrod", { wrapped: compoundOf([whole, aside], temps) }).centerOfMass };
  });
}

/** The volume and centre of mass of a shape, or what the faces of a compound add to them, by one of OCCT's integrations. */
function volumeBy(method: "fixed" | "gauss-kronrod" | "adaptive", shape: { readonly wrapped: unknown }, within = SCREW_MEASURE_EPS): { volume: number; centerOfMass: Vec3 } {
  const o = getOC() as unknown as OcProps;
  const props = new o.GProp_GProps();
  return withTemps((temps) => {
    temps.push(props as unknown as Occ);
    if (method === "fixed") o.BRepGProp.VolumeProperties(shape.wrapped, props, false, false, false);
    else if (method === "adaptive") o.BRepGProp.VolumeProperties(shape.wrapped, props, within, false, false);
    else o.BRepGProp.VolumePropertiesGK(shape.wrapped, props, MEASURE_EPS, false, true, true, false, false);
    const c = props.CentreOfMass();
    temps.push(c as unknown as Occ);
    return { volume: props.Mass(), centerOfMass: [c.X(), c.Y(), c.Z()] };
  });
}

/** Surface area. OCCT's adaptive integration wanders by 1e-3 over a spline's extrusion, and it has no Gauss–Kronrod one for
 *  areas, so the faces are integrated by fixed order. That is off by 1.6e-4 over a round section's helical wall and by 9 %
 *  over half a tube round a tight bend, so helical and rational walls are integrated adaptively, and beside a rational one
 *  the analytic faces too: over a cylinder that a tube trims fixed order is off by 2e-4. */
function surfaceArea(shape: Shape3D): number {
  // Each as often as the shape holds it, as measureArea of the whole counts it.
  const held = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE"), faces = held.map((f) => cast(f as never) as unknown as ReplicadFace);
  try {
    const { walls, rational, within } = splineWalls(faces);
    if (!walls.size) return measureArea(shape);
    const o = getOC() as unknown as OcProps;
    return faces.reduce((sum, f) => {
      if (!walls.has(f) && !(rational && ANALYTIC_SURFACES.includes(f.geomType))) return sum + measureArea(f);
      const props = new o.GProp_GProps();
      try {
        o.BRepGProp.SurfaceProperties(f.wrapped, props, within, false);
        return sum + props.Mass();
      } finally {
        props.delete();
      }
    }, 0);
  } finally {
    free(...faces);
    freeAll(held);
  }
}

/** Relative error of the adaptive integration over the walls of a helical sweep. */
const SCREW_MEASURE_EPS = 1e-7;
/** The same in a body with other rational walls. It also sets how many points OCCT takes across a knot span, where it refines
 *  no further: at 1e-7 too few for an arc of 120 degrees of degree 2, which left a STEP file's cylinder 2e-6 off. */
const RATIONAL_MEASURE_EPS = 1e-9;

/** Whether a face lies on a wall of screwSweep: a B-spline whose second direction is the screw motion's own (degree 5,
 *  every inner knot three times). OCCT's own sweeps, lofts and fits make none such. */
function screwSurface(f: ReplicadFace): boolean {
  if (f.geomType !== "BSPLINE_SURFACE") return false;
  const o = getOC() as unknown as OcRational;
  // Through the adaptor: a face a boolean merged lies on a trimmed surface, which wraps the B-spline.
  const adaptor = new o.BRepAdaptor_Surface(f.wrapped, true);
  return withTemps((temps) => {
    temps.push(adaptor as unknown as Occ);
    if (adaptor.VDegree() !== 5 || adaptor.NbVKnots() < 3) return false;
    const s = adaptor.BSpline();
    temps.push(s as unknown as Occ);
    for (let k = s.NbVKnots() - 1; k > 1; k--) if (s.VMultiplicity(k) !== 3) return false;
    return true;
  });
}

/** How near two surfaces count as one in a boolean on a helical sweep: a helical wall lies this close to the cylinder it
 *  stands for, and with no tolerance OCCT loses a groove whose inner wall lies on its bore. */
const SCREW_FUZZY_MM = 1e-5;

/** Whether a shape has a wall of screwSweep. */
function hasScrewWall(shape: Shape3D): boolean {
  const faces = shape.faces;
  return withTemps((temps) => {
    temps.push(...(faces as unknown as Occ[]));
    return faces.some(screwSurface);
  });
}

/** The most two bars of one reach may turn against each other about a shared axis (degrees). Past it OCCT mostly answers a
 *  wrong solid, and 5 of 33 such booleans had not come back after a minute, where nothing can stop them. Measured 2026-12-23
 *  over pairs of squares twisted by 80 to 1440 degrees; 32 pairs of unequal squares were all right. */
const MOST_AGAINST_DEG = 270;
const WOUND_AGAINST = "two bodies of the same reach twisted about one axis in opposite hands cross at too many edges for the kernel; make one of the two about 1% larger or smaller";

/** How a wall turns about a straight path: the axis, how far its two corners are from it, where they would be turned back to
 *  height 0 (from the axis, square to it), how far it turns (radians a mm along
 *  the axis, right-handed about it), from where to where along the axis there is any of it, and the angle it takes up from
 *  one corner to the other seen from the axis (radians, right-handed about it). */
interface Winding {
  readonly on: Vec3;
  readonly axis: Vec3;
  readonly reaches: readonly [number, number];
  readonly corners: readonly [Vec3, Vec3];
  readonly rate: number;
  readonly from: number;
  readonly to: number;
  readonly wide: number;
}

/** The steps the angle a wall takes up is summed in. */
const WALL_STEPS = 32;

/** Where a vertex is. */
function vertexPoint(v: Occ): Vec3 {
  return withTemps((temps) => {
    const o = occ(), vertex = o.TopoDS.Vertex(v), p = o.BRep_Tool.Pnt(vertex);
    temps.push(vertex, p);
    return [Number(p.X()), Number(p.Y()), Number(p.Z())];
  });
}

/** The windings of a shape's walls of screwSweep and of a twisted sweep along a straight path. */
function windings(shape: Shape3D): Winding[] {
  const o = getOC() as unknown as OcWall, faces = shape.faces, walls = faces.filter(screwSurface);
  const corners = walls.length ? explore(shape.wrapped as unknown as Occ, "TopAbs_VERTEX") : [];
  return withTemps((temps) => {
    temps.push(...(faces as unknown as Occ[]), ...corners);
    const ends = corners.map(vertexPoint);
    return walls.flatMap((f): Winding[] => withTemps((own) => {
      const wall = new o.BRepAdaptor_Surface(f.wrapped, false), left = new o.BRepAdaptor_Surface(f.wrapped, true);
      own.push(wall as unknown as Occ, left as unknown as Occ);
      const at = (u: number, v: number) => withTemps((point): Vec3 => {
        const p = wall.Value(u, v);
        point.push(p as unknown as Occ);
        return [p.X(), p.Y(), p.Z()];
      });
      // Two steps a span: a span turns by 30 degrees at the most.
      const n = 2 * (wall.NbVKnots() - 1), v0 = wall.FirstVParameter(), dv = (wall.LastVParameter() - v0) / n;
      const [a, b] = [wall.FirstUParameter(), wall.LastUParameter()].map((u) => Array.from({ length: n + 1 }, (_, i) => at(u, v0 + i * dv))) as [Vec3[], Vec3[]];
      // From one corner to the other, which only turns: its changes are square to the axis.
      const chord = a.map((p, i) => sub(b[i]!, p)), change = chord.slice(1).map((c, i) => sub(c, chord[i]!));
      const across = cross(change[0]!, change[1]!), size = Math.hypot(...across);
      if (!(size > 1e-12)) return [];
      let axis = scale3(across, 1 / size);
      if (dot(axis, sub(a[n]!, a[0]!)) < 0) axis = scale3(axis, -1);
      if (change.some((c) => Math.abs(dot(c, axis)) > 1e-6 * (1 + Math.hypot(...c)))) return [];
      const flat = (p: Vec3) => add(p, axis, -dot(p, axis)), angle = (p: Vec3, q: Vec3) => Math.atan2(dot(cross(p, q), axis), dot(p, q));
      // The point the corners turn about, from the step that turns most: along a curve drawn straight the steps differ.
      const steps = chord.slice(1).map((c, i) => angle(flat(chord[i]!), flat(c))), most = steps.reduce((k, t, i) => (Math.abs(t) > Math.abs(steps[k]!) ? i : k), 0);
      const p = flat(a[most]!), q = flat(a[most + 1]!), on = add(scale3(add(p, q), 0.5), cross(axis, sub(q, p)), 0.5 / Math.tan(steps[most]! / 2)), turn = steps.reduce((sum, t) => sum + t, 0);
      const [pa, pb] = [sub(flat(a[0]!), on), sub(flat(b[0]!), on)], u0 = wall.FirstUParameter(), du = (wall.LastUParameter() - u0) / WALL_STEPS;
      // Step by step: an arc can take up more than half a turn.
      const seen = Array.from({ length: WALL_STEPS + 1 }, (_, i) => sub(flat(at(u0 + i * du, v0)), on));
      const [low, high] = [dot(a[0]!, axis), dot(a[n]!, axis)];
      // A cut leaves the wall's surface whole: what is left of it, and no further than the body's own corners reach.
      const along = (v: number) => dot(at(u0, v), axis), heights = ends.map((e) => dot(e, axis));
      const from = Math.max(along(left.FirstVParameter()), Math.min(...heights)), to = Math.min(along(left.LastVParameter()), Math.max(...heights));
      const rate = turn / (high - low), back = (p: Vec3) => add(scale3(p, Math.cos(-rate * low)), cross(axis, p), Math.sin(-rate * low));
      return [{ on, axis, reaches: [Math.hypot(...pa), Math.hypot(...pb)], corners: [back(pa), back(pb)], rate, from, to, wide: seen.slice(1).reduce((sum, c, i) => sum + angle(seen[i]!, c), 0) }];
    }));
  });
}

/** Whether bodies have walls that go round one axis and turn about it in opposite hands, with corners at the same reach,
 *  further than the kernel's boolean gets through: any two of the bodies, over all of the axis they share, since a path in
 *  several pieces gives a wall for each. */
function woundAgainst(bodies: readonly (readonly Winding[])[]): boolean {
  const same = (x: Winding, y: Winding) => Math.abs(dot(x.axis, y.axis)) > 1 - 1e-9 && dist(x.on, y.on) <= 1e-3 * Math.max(...x.reaches);
  const known = new Map<Winding, boolean>();
  const round = (x: Winding, of: readonly Winding[]) => known.get(x) ?? (known.set(x, goesRound(x, of.filter((w) => same(x, w)))), known.get(x)!);
  // By axis, the stretches where two walls turn against each other, and how fast.
  const axes: { x: Winding; spans: { from: number; to: number; rate: number }[] }[] = [];
  bodies.forEach((xs, i) => bodies.slice(i + 1).forEach((ys) => {
    for (const x of xs) for (const y of ys) {
      // Seen the other way along the axis a turn keeps its hand.
      if (!(x.rate * y.rate < 0) || !same(x, y) || !x.reaches.some((p) => y.reaches.some((q) => Math.abs(p - q) <= 1e-3 * p))) continue;
      let on = axes.find((a) => same(x, a.x));
      if (!on) axes.push((on = { x, spans: [] }));
      const along = (w: Winding): [number, number] => (dot(w.axis, on.x.axis) > 0 ? [w.from, w.to] : [-w.to, -w.from]);
      const [[x0, x1], [y0, y1]] = [along(x), along(y)], from = Math.max(x0, y0), to = Math.min(x1, y1), rate = Math.abs(x.rate) + Math.abs(y.rate);
      // An outline of many walls has as many beside each other over one stretch.
      if (!(to > from) || on.spans.some((s) => s.from <= from + 1e-6 && s.to >= to - 1e-6 && s.rate >= rate * (1 - 1e-6))) continue;
      if (round(x, xs) && round(y, ys)) on.spans.push({ from, to, rate });
    }
  }));
  return axes.some(({ spans }) => {
    // At each height the fastest counts.
    const stops = spans.flatMap((s) => [s.from, s.to]).sort((p, q) => p - q);
    const turn = stops.slice(1).reduce((sum, to, k) => sum + (to - stops[k]!) * Math.max(0, ...spans.map((s) => (s.from < to && s.to > stops[k]! ? s.rate : 0))), 0);
    return turn > (MOST_AGAINST_DEG * Math.PI) / 180;
  });
}

/** Whether the outline a wall belongs to goes round the axis it turns about: a wire's or a flute's beside the axis takes up
 *  no angle in all. `walls` are the body's about that axis; those of one outline meet at their corners. */
function goesRound(x: Winding, walls: readonly Winding[]): boolean {
  const left = walls.filter((w) => w !== x && Math.abs(w.rate / x.rate - 1) < 1e-6), outline = [x];
  for (let i = 0; i < outline.length; i++) {
    const w = outline[i]!;
    for (let k = left.length - 1; k >= 0; k--) {
      if (left[k]!.corners.some((p) => w.corners.some((q) => dist(p, q) <= 1e-3 * Math.max(...x.reaches)))) outline.push(...left.splice(k, 1));
    }
  }
  return Math.abs(outline.reduce((sum, w) => sum + w.wide * Math.sign(dot(x.axis, w.axis)), 0)) > Math.PI;
}

/** The OCCT surface adaptor windings reads. */
interface OcWall {
  BRepAdaptor_Surface: new (face: unknown, restriction: boolean) => { FirstUParameter(): number; LastUParameter(): number; FirstVParameter(): number; LastVParameter(): number; NbVKnots(): number; Value(u: number, v: number): OcPnt; delete(): void };
}

/** The volumes and centres of mass measured: what one boolean made is measured as a body, and the next one changes it. */
const volumes = new WeakMap<Shape3D, ReturnType<typeof volumeProperties>>();
function volumePropertiesOf(shape: Shape3D): ReturnType<typeof volumeProperties> {
  const known = volumes.get(shape) ?? volumeProperties(shape);
  volumes.set(shape, known);
  return known;
}
const volumeOf = (shape: Shape3D): number => volumePropertiesOf(shape).volume;
/** How thick a body is: its volume by its area (mm). */
const thicknessOf = (shape: Shape3D): number => volumeOf(shape) / measureArea(shape);

/** What a boolean's volume says of its operands: that they overlap in part, that none meets another (`apart`), that one
 *  lies wholly in the other (`within`), or null where no such bodies leave it. OCCT can lose a body at a helical face, and
 *  now and then at any round wall, and answer a valid solid of the wrong size, with no error. `beyond`: how far past
 *  the bodies' limits, as a share of `all`, is out of the question. */
function saidByVolume(kind: "fuse" | "cut" | "common", args: readonly Shape3D[], tools: readonly Shape3D[], made: Shape3D, beyond: number, all = [...args, ...tools].reduce((x, y) => x + volumeOf(y), 0)): "overlap" | "apart" | "within" | null {
  const a = args.map(volumeOf), t = tools.map(volumeOf), sum = (v: readonly number[]) => v.reduce((x, y) => x + y, 0);
  const v = solidCount(made.wrapped) === 0 ? 0 : volumeOf(made);
  const [least, most] = kind === "fuse" ? [Math.max(...a, ...t), sum(a) + sum(t)] : kind === "cut" ? [sum(a) - sum(t), sum(a)] : [0, Math.min(sum(a), sum(t))];
  if (v < least - beyond * all || v > most + beyond * all) return null;
  const [apart, within] = kind === "fuse" ? [most, least] : kind === "cut" ? [most, 0] : [least, most];
  // Beyond a limit by less than that, a volume is as good as at it.
  const at = (limit: number) => (limit === most ? limit - v : v - limit) <= VOLUME_EXACT * all;
  return at(apart) ? "apart" : at(within) ? "within" : "overlap";
}

/** How exact OCCT's volumes are, as a share of the body's. On whole flat and round faces they are off by 4e-12, but
 *  where a curved cut trims a round wall (a hole across a shaft) by 5e-7, by 1e-4 at the worst of 1,000 random pairs, and
 *  by 1e-3 for a thin wall full of holes (2026-12-24): so a volume no such bodies can leave is one further out than
 *  IMPOSSIBLE, and one less far out is held against the bodies themselves. */
const VOLUME_EXACT = 1e-5, IMPOSSIBLE = 1e-2;
/** The least overlap wrongPlainBoolean calls a result wrong for, as a share of the most that can be left, and the fewest of
 *  the places asked that have to lie in it: well above what the volumes' own error can hide. */
const LEAST_WRONG = 1e-4, FEWEST_PLACES = 3;
/** The most volume a plain boolean's result can have, which its volume's error goes by: a huge tool says nothing of how much
 *  of a small body is left. */
function mostLeft(kind: "fuse" | "cut" | "common", target: Shape3D, tools: readonly Shape3D[]): number {
  const cut = volumeOf(target), others = tools.reduce((sum, x) => sum + volumeOf(x), 0);
  return kind === "fuse" ? cut + others : kind === "cut" ? cut : Math.min(cut, others);
}
/** How many places in a body tell whether it lies as the volume says (wrongPlainBoolean): OCCT's faults there are a quarter
 *  of it or more. And how many are looked at to find them, in its box or under its faces: a thin wall fills next to nothing
 *  of its box. Of those under its faces only the ones where the boxes overlap are looked at, which of a long tool are few:
 *  so many are spread over it to find them. */
const PLACES_INSIDE = 32, PLACES_ASKED = 300, PLACES_SPREAD = 3000;
/** The least share of its box a body has to fill for places spread over the box to be worth asking: a place takes the kernel
 *  10 ms and more where a body has hundreds of faces. */
const FILLED = 0.25;
/** How thick a body is made to ask it for places (its volume by its area, mm), if it is thinner: a place has to lie further
 *  than ON_WALL_MM from every wall. */
const ASKED_THICK_MM = 0.1;
/** How far along each side of the box the next place lies: numbers whose multiples fill a box evenly, in no row. */
const EVEN = [0.8191725133961645, 0.6710436067037893, 0.5497004779019703] as const, GOLDEN = 0.6180339887498949;

/** Whether a boolean of one body with others, all with none but flat, cylindrical, conical, spherical and toroidal faces,
 *  is a wrong solid. Measured 2026-12-24 over 45,000 cuts and joins of a cylinder by halves and quarters: 28 were, 24 of a
 *  volume that can't be, three that left the target whole and one that left it open. So the volume is held against the
 *  bodies' own, and where it says that they don't meet, or that one lies in the other, the smaller one is asked at places
 *  spread over where their boxes overlap. The volume takes OCCT seconds for free-form faces: a body with one is left out, and a
 *  fault smaller than LEAST_WRONG is not looked for. `apart`: the caller knows that no two of them overlap, so a volume that
 *  says so is believed. */
function wrongPlainBoolean(kind: "fuse" | "cut" | "common", target: Shape3D, tools: readonly Shape3D[], made: Shape3D, apart: boolean): boolean {
  if (![target, ...tools].every((s) => readAndFree(s.faces, (faces) => faces.every((f) => ANALYTIC_SURFACES.includes(f.geomType))))) return false;
  // Now and then a face is missing, and the kernel calls the open rest a valid solid.
  if (openEdgeCount(made) > 0) return true;
  const all = mostLeft(kind, target, tools), said = saidByVolume(kind, [target], tools, made, IMPOSSIBLE, all);
  // An inside out body has no volume to compare.
  if (said === null || said === "overlap" || !(all > 0)) return said === null;
  if (apart && said === "apart") return false;
  // Nothing left says that the tools cover the target, or that no two bodies meet, whatever their sizes: one place shows
  // that wrong.
  const nothing = solidCount(made.wrapped) === 0;
  const thinnest = Math.min(...[target, ...tools].map(thicknessOf));
  if (thinnest > 0 && thinnest < ASKED_THICK_MM) {
    // Asked of larger copies, whose places are the same ones.
    const by = ASKED_THICK_MM / thinnest, larger = [target, ...tools].map((x) => copyOfShape(x, by));
    return readAndFree(larger, ([t, ...rest]) => misplaced(kind, t!, rest, nothing, said));
  }
  return misplaced(kind, target, tools, nothing, said);
}

/** Whether the bodies themselves speak against what a boolean's volume says of them (saidByVolume): that they lie `apart`,
 *  or one `within` the other. `nothing`: the boolean left nothing. */
function misplaced(kind: "fuse" | "cut" | "common", target: Shape3D, tools: readonly Shape3D[], nothing: boolean, said: "apart" | "within"): boolean {
  const all = mostLeft(kind, target, tools), largest = [target, ...tools].reduce((x, y) => (volumeOf(y) > volumeOf(x) ? y : x));
  // Solid by solid: OCCT finds no point in a compound, which is what a boolean leaves.
  const solids = new Map([target, ...tools].map((x) => [x, explore(x.wrapped as unknown as Occ, "TopAbs_SOLID")]));
  const boxes = new Map<Shape3D, readonly [number, number][]>();
  const boxOf = (x: Shape3D) => {
    const [min, max] = boxes.has(x) ? [] : x.boundingBox.bounds;
    if (min && max) boxes.set(x, [0, 1, 2].map((k): [number, number] => [min[k]!, max[k]!]));
    return boxes.get(x)!;
  };
  /** Whether enough of the places of `a` in `box` lie in one of `others` too (`inside`), or in none of them: as many as make
   *  the overlap (or what is left over) more than the volume can have missed. */
  const much = (a: Shape3D, others: readonly Shape3D[], box: readonly [number, number][], inside: boolean) => {
    if (box.some(([lo, hi]) => !(hi - lo > 2 * ON_WALL_MM))) return false;
    const mine = [...solids.get(a)!], rest = others.flatMap((x) => solids.get(x)!), space = box.reduce((v, [lo, hi]) => v * (hi - lo), 1);
    let within = 0, found = 0;
    // `share`: of all places asked, the volume each stands for.
    const wrong = (p: Vec3, share: () => number) => {
      if (!insideAny(mine, p) || (within++, insideAny(rest, p)) !== inside) return false;
      if ([...mine, ...rest].some((x) => { const far = pointDistance(x, p); return far > 0 && far <= ON_WALL_MM; })) return false;
      return ++found >= (nothing ? 1 : Math.max(FEWEST_PLACES, (LEAST_WRONG * all) / share()));
    };
    const filled = volumeOf(a) / boxOf(a).reduce((v, [lo, hi]) => v * (hi - lo), 1) >= FILLED;
    for (let i = 0; filled && i < PLACES_ASKED && within < PLACES_INSIDE; i++) {
      if (wrong(box.map(([lo, hi], k) => lo + (hi - lo) * ((0.5 + (i + 1) * EVEN[k]!) % 1)) as unknown as Vec3, () => space / (i + 1))) return true;
    }
    if (within >= PLACES_INSIDE) return false;
    within = found = 0;
    let asked = 0;
    return underFaces(a, thicknessOf(a), (p, spread) => {
      if (box.some(([lo, hi], k) => p[k]! < lo || p[k]! > hi)) return null;
      return wrong(p, () => volumeOf(a) / spread) || (within >= PLACES_INSIDE || ++asked >= PLACES_ASKED ? false : null);
    }) ?? false;
  };
  /** Whether two bodies overlap: asked where their boxes do, first of the smaller one. */
  const meet = (x: Shape3D, y: Shape3D) => {
    const [a, b] = volumeOf(x) < volumeOf(y) ? [x, y] : [y, x], other = boxOf(b);
    return much(a, [b], boxOf(a).map(([lo, hi], k) => [Math.max(lo, other[k]![0]), Math.min(hi, other[k]![1])]), true);
  };
  try {
    if (nothing ? kind === "common" : said === "apart") return tools.some((t) => meet(t, target)) || (kind === "fuse" && tools.some((t, i) => tools.slice(i + 1).some((u) => meet(t, u))));
    // Within: a cut's target in its tools, an intersection's smaller side in the other, all that is joined in the largest.
    if (kind === "cut" || (kind === "common" && largest !== target)) return much(target, tools, boxOf(target), false);
    return [target, ...tools].some((x) => x !== largest && much(x, [largest], boxOf(x), false));
  } finally {
    freeAll([...solids.values()].flat());
  }
}

/** What `ask` answers first of places spread under the faces of a body, up to twice `thick` deep (its volume by its area:
 *  half a thin wall); null when it answers none of PLACES_SPREAD. In a thin body nearly all of them lie inside. `spread`: how
 *  many there were up to this one, all over the body. */
function underFaces(shape: Shape3D, thick: number, ask: (p: Vec3, spread: number) => boolean | null): boolean | null {
  const o = getOC() as unknown as OcSurface, temps: { delete(): void }[] = [];
  return readAndFree(shape.faces, (faces) => readAndFree(temps, () => {
    const areas = faces.map((f) => measureArea(f as never)), total = areas.reduce((sum, x) => sum + x, 0), known = new Map<number, { adaptor: SurfaceAdaptor; range: ReplicadFace["UVBounds"] }>();
    for (let i = 1; i <= PLACES_SPREAD; i++) {
      // Over all of the faces from the first places on: the asking ends when enough of them lay inside.
      let k = 0, left = ((i * GOLDEN) % 1) * total;
      while (k < faces.length - 1 && left >= areas[k]!) left -= areas[k++]!;
      let on = known.get(k);
      if (!on) known.set(k, (on = { adaptor: new o.BRepAdaptor_Surface(faces[k]!.wrapped, false), range: faces[k]!.UVBounds })), temps.push(on.adaptor);
      const [s, t, deep] = EVEN.map((x) => (0.5 + i * x) % 1) as [number, number, number], { uMin, uMax, vMin, vMax } = on.range;
      const at = surfacePoint(on.adaptor, uMin + s * (uMax - uMin), vMin + t * (vMax - vMin)), answer = ask(add(at, unit(tuple(faces[k]!.normalAt([...at] as never))), -2 * deep * thick), i);
      if (answer !== null) return answer;
    }
    return null;
  }));
}

/** The triangles compared (lostMaterial) lie off the bodies by at most CHECK_DEFLECTION of the smallest body's size, and
 *  are as fine as CHECK_TRIANGLES of them allow, down to CHECK_FINEST_MM, where the kernel's own edges are no truer. A body
 *  thinner than that shows (CHECK_ROUGHEST by its volume by area, a quarter of a square bar's width whatever its length)
 *  gets up to CHECK_MOST times as many. Finer is quicker over all: a point asked of a screw thread's solids takes the
 *  kernel a quarter of a second, and with 12,000 triangles a right thread had twenty times the doubts. */
const CHECK_DEFLECTION = 1e-3, CHECK_TRIANGLES = 48_000, CHECK_FINEST_MM = 2e-4, CHECK_ROUGHEST = 0.025, CHECK_MOST = 2;

/** The least share of a body that counts as lost: below it nothing is asked of the solids. Then the points asked in all, up
 *  to 250 ms each, which nothing can stop. Measured 2026-12-23 over 666 booleans of twisted and plain prisms, some long, nearly
 *  equal or beside a chip, their overlaps known from their slices: what passed was off by 0.05% of a body at the most, none of
 *  181 refused was right, and no point was found lost in a right one. */
const LEAST_LOST = 5e-4, CHECK_POINTS = 120;
/** How near a wall OCCT takes a point for one on it (0.001 mm), and a little more. */
const ON_WALL_MM = 1.2e-3;
/** How far off its volume a sound body's triangles are at most, by how far they lie off its walls and its area. Now and then
 *  OCCT's mesh of a helical wall has a fault: over 480 booleans the others came to 0.32, and those to 0.50 to 0.69. */
const MESH_FAULT = 0.4;
/** The thinnest body, by its volume by area, whose boolean can be told right from wrong: a strip 0.006 mm thick, a wire of
 *  0.012 mm. The kernel's own point search leaves 0.001 mm on either side of a wall open. */
const THINNEST_MM = 3e-3;
const TOO_THIN = "one of the bodies is too thin (a few thousandths of a millimetre) to join, cut or intersect with a helical or twisted one: the kernel loses parts that size unnoticed";
/** Of the cuts found to come out wrong, each came out right in one of these ways, and few with a slightly larger body. */
const WRONG_SOLID = "the kernel answered a wrong solid where the bodies meet; take the last steps in another order, or do this one in two halves";
const UNRESOLVED = "the result is not a valid solid (the kernel could not resolve where the bodies meet)";
const LOST_AT_HELIX = "the kernel lost part of a body at the helical or twisted faces; make one of the bodies a little larger or smaller, or move it a little sideways";

/** Whether a boolean of helical or twisted bodies has part of them wrong: where the triangles of throwaway copies disagree
 *  (booleanDoubts), the solids themselves are asked. Triangles left on the bodies would show in their boxes and pictures. */
function lostMaterial(kind: "fuse" | "cut" | "common", args: readonly Shape3D[], tools: readonly Shape3D[], made: Shape3D): boolean {
  // Solid by solid: beside a large solid of the same body a small one would not be looked at closely.
  const parts = [...args, ...tools].map((x) => explore(x.wrapped as unknown as Occ, "TopAbs_SOLID").map(castOwned));
  return withTemps((temps) => {
    temps.push(...(parts.flat() as unknown as Occ[]));
    return lostSolid(kind, parts.slice(0, args.length).flat(), parts.slice(args.length).flat(), parts.flatMap((p, i) => p.map(() => i)), made);
  });
}
/** A copy of a shape that shares nothing with it, its faces in the same order: what the kernel does to the one leaves the
 *  other as it is. `by`: how many times as large, seen from the origin. */
function copyOfShape(shape: Shape3D, by = 1): Shape3D {
  const o = getOC() as unknown as OcTransform, size = new o.gp_Trsf();
  if (by !== 1) size.SetValues(by, 0, 0, 0, 0, by, 0, 0, 0, 0, by, 0);
  const op = new o.BRepBuilderAPI_Transform(shape.wrapped, size, true, false);
  try {
    return castOwned(op.Shape());
  } finally {
    op.delete(), size.delete();
  }
}
/** lostMaterial of the bodies' solids: `body` says which body each is of. */
function lostSolid(kind: "fuse" | "cut" | "common", args: readonly Shape3D[], tools: readonly Shape3D[], body: readonly number[], made: Shape3D): boolean {
  const size = (s: Shape3D) => { const [min, max] = s.boundingBox.bounds; return Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]); };
  const triangles = (s: Shape3D, tolerance: number): Triangles => {
    if (solidCount(s.wrapped) === 0) return { points: [], corners: [] };
    return withTemps((temps) => {
      const copy = copyOfShape(s);
      temps.push(copy as unknown as Occ);
      const m = copy.mesh({ tolerance, angularTolerance: 0.3 });
      return { points: m.vertices, corners: m.triangles };
    });
  };
  const bodies = [...args, ...tools], own = bodies.map((s) => CHECK_DEFLECTION * size(s));
  let seen = bodies.map((s, i) => triangles(s, own[i]!));
  // A solid that no other body is near stays as it is, however small: it does not set how closely the others are looked at.
  const near = bodies.map((s, i) => bodies.some((t, j) => body[j] !== body[i] && !boxesApart(s.wrapped, t.wrapped, 0)));
  const least = (of: readonly number[]) => Math.min(...of.filter((_, i) => near[i] || !near.includes(true)));
  // How thick a solid is, whatever its length.
  const thin = least(bodies.map((s) => volumeBy("fixed", s).volume / measureArea(s))), coarse = least(own);
  if (!(thin > 0)) return true;
  if (thin < THINNEST_MM) throw new KernelFailure("boolean", TOO_THIN, `a ${kind} with a helical body`);
  // A wall curved one way takes about as many more triangles as they are finer, others fewer or more: so they are made finer
  // in steps, and counted again after each.
  const fits = (at: readonly number[]) => {
    const affordable = Math.max(CHECK_FINEST_MM, seen.reduce((n, m, i) => n + (at[i]! * m.corners.length) / 3, 0) / CHECK_TRIANGLES);
    return Math.max(affordable / CHECK_MOST, Math.min(coarse, affordable, CHECK_ROUGHEST * thin));
  };
  let step = coarse, finest = fits(own);
  while (3 * finest < step) {
    step = Math.max(finest, step / 3);
    seen = bodies.map((s) => triangles(s, step));
    finest = Math.min(step, fits(bodies.map(() => step)));
  }
  seen = bodies.map((s) => triangles(s, finest));
  // Shorter stretches are the triangles' own, or have their middle too near a wall to be asked about.
  const last = triangles(made, finest), looks = booleanDoubts(kind, seen.slice(0, args.length), seen.slice(args.length), last, Math.min(2 * ON_WALL_MM, 6 * finest));
  // Nothing is known of what no line met; a tiny solid that nothing is near can be too small for the mesh's own numbers.
  if (looks.some((l) => !(l.within > 0) && (l.of === null || near[l.of]))) return true;
  const doubted = looks.map((l) => ({ ...l, share: l.doubts.reduce((sum, d) => sum + d.length, 0) / l.within })).filter((l) => l.share > LEAST_LOST);
  if (!doubted.length) return false;
  const handles = (xs: readonly Shape3D[]) => xs.map((x) => x.wrapped as unknown as Occ), targets = handles(args), others = handles(tools);
  const result = explore(made.wrapped as unknown as Occ, "TopAbs_SOLID"), walls = explore(made.wrapped as unknown as Occ, "TopAbs_SHELL");
  const sound = Math.abs(heldVolume(last) - volumeProperties(made).volume) <= MESH_FAULT * finest * measureArea(made);
  /** Whether a place lies further from the result's walls than sound triangles do. */
  const apart = (p: Vec3) => sound && walls.every((x) => pointDistance(x, p) > 3 * finest);
  /** Whether the result is wrong at a doubt; null where that is too near a wall to say. */
  const wrong = ({ at: p, crossed }: Doubt): boolean | null => {
    // Where two bars' walls cross and OCCT does not split them, the result is a bow tie, one half of it inside out: its point
    // search calls that half outside, and only the triangles show it, unless they have a fault or merely lie off thin walls.
    if (crossed && sound) return apart(p);
    const a = insideAny(targets, p), stays = kind === "fuse" ? a || insideAny(others, p) : a && insideAny(others, p) === (kind === "common");
    if (stays === insideAny(result, p)) return false;
    // A point this near a wall counts as outside on either side of it: there the triangles' word stands that the result lacks
    // it, if they are finer. Not that it has too much: two bodies that share a round wall have a gap between their triangles.
    return ![...targets, ...others, ...result].some((x) => { const far = pointDistance(x, p); return far > 0 && far <= ON_WALL_MM; }) || (stays && apart(p)) || null;
  };
  return withTemps((temps) => {
    temps.push(...result, ...walls);
    return doubted.some(({ doubts, share }) => {
      // Spread evenly over the doubts' length, as many as it takes to tell the least loss from none.
      const count = Math.max(4, Math.min(Math.floor(CHECK_POINTS / doubted.length), Math.ceil((3 * share) / LEAST_LOST))), total = doubts.reduce((sum, d) => sum + d.length, 0);
      let k = 0, passed = 0, lost = 0, unknown = 0, asked = -1, w: boolean | null = false, found = 0;
      for (let i = 0; i < count; i++) {
        while (k + 1 < doubts.length && passed + doubts[k]!.length < ((i + 0.5) / count) * total) passed += doubts[k++]!.length;
        // A long one is met more than once, and asked once.
        if (asked !== k) w = wrong(doubts[(asked = k)]!), found += Number(w === true);
        lost += Number(w === true), unknown += Number(w === null);
        // One alone among several may be the kernel's own slip.
        if (found > Math.min(1, doubts.length - 1) && (share * lost) / (count - unknown) > LEAST_LOST) return true;
      }
      return false;
    });
  });
}

/** Whether a point lies inside one of some solids, by OCCT's own search on their exact faces. The one that holds it moves
 *  to the front of `solids`, since the next point is likely in it as well. */
function insideAny(solids: Occ[], p: Vec3): boolean {
  if (!solids.length) return false;
  return withTemps((temps) => {
    const o = occ(), pnt = new o.gp_Pnt(p[0], p[1], p[2]), mk = new o.BRepBuilderAPI_MakeVertex(pnt), v = mk.Vertex();
    temps.push(pnt, mk, v);
    // The search takes long over a helical wall, and the boxes tell most apart.
    const holder = solids.findIndex((s) => !boxesApart(v, s, 0) && withTemps((own) => {
      const d = new o.BRepExtrema_DistShapeShape(v, s);
      own.push(d);
      return Boolean((d as unknown as { InnerSolution(): boolean }).InnerSolution());
    }));
    if (holder > 0) solids.unshift(...solids.splice(holder, 1));
    return holder >= 0;
  });
}

/** The surfaces OCCT's fixed-order integration measures exactly, unless a spline's edge trims them. */
const ANALYTIC_SURFACES: readonly string[] = ["PLANE", "CYLINDRE", "CONE", "SPHERE", "TORUS"];

/** Whether a face lies on a rational B-spline surface (a sweep's wall along a curve, a fillet's along
 *  a curved edge, a round one of a STEP file that writes it as a spline). */
function rationalSpline(f: ReplicadFace): boolean {
  if (f.geomType !== "BSPLINE_SURFACE") return false;
  const o = getOC() as unknown as OcRational;
  const adaptor = new o.BRepAdaptor_Surface(f.wrapped, true);
  return withTemps((temps) => {
    temps.push(adaptor as unknown as Occ);
    return adaptor.IsURational() || adaptor.IsVRational();
  });
}

/** The highest degree, each way, of a patch untrimmedPatch hands to fixed order: OCCT's loft (ThruSections) builds walls
 *  of at most this degree. A faired patch of degree 14 was off by 8e-10 of its volume and 5e-6 mm in its centre. */
const PATCH_MAX_DEGREE = 8;

/** Whether OCCT's fixed-order integration measures a face to rounding: a single polynomial patch, a non-rational,
 *  non-periodic B-spline of one knot span each way and degree PATCH_MAX_DEGREE or less, bounded by its own four sides
 *  (one wire, every edge on a side of the parameter rectangle). Measured 2026-12-21 over the test suite's 52 bodies of
 *  such patches (smooth lofts, their amends and joins, sheets lofted and thickened): fixed order agrees with
 *  Gauss–Kronrod to 3e-15 of the volume and 2e-14 mm in the centre, in a thousandth of the time. Over several spans or
 *  a trimmed range it is off (a spline's extrusion, a wrapped emboss), and those faces keep Gauss–Kronrod. */
function untrimmedPatch(f: ReplicadFace): boolean {
  if (f.geomType !== "BSPLINE_SURFACE") return false;
  const o = getOC() as unknown as OcPatch;
  return withTemps((own) => {
    const temps = own as unknown as { delete(): void }[];
    const face = o.TopoDS.Face(f.wrapped);
    const loc = new o.TopLoc_Location();
    temps.push(face, loc);
    const s = o.BRep_Tool.Surface(face, loc);
    temps.push(s);
    // A face a boolean merged can lie on a trimmed surface, which has no knots to read and is no patch of its own sides.
    if (!s.NbUKnots) return false;
    if (s.IsURational() || s.IsVRational() || s.IsUPeriodic() || s.IsVPeriodic() || s.NbUKnots() !== 2 || s.NbVKnots() !== 2) return false;
    if (s.UDegree() > PATCH_MAX_DEGREE || s.VDegree() > PATCH_MAX_DEGREE) return false;
    const { U1, U2, V1, V2 } = s.Bounds(0, 0, 0, 0);
    const wires = explore(face as unknown as Occ, "TopAbs_WIRE");
    temps.push(...(wires as unknown as { delete(): void }[]));
    if (wires.length !== 1) return false;
    const edges = explore(face as unknown as Occ, "TopAbs_EDGE");
    temps.push(...(edges as unknown as { delete(): void }[]));
    const tol = 1e-9 * Math.max(U2 - U1, V2 - V1);
    for (const e of edges) {
      const edge = o.TopoDS.Edge(e);
      const curve = new o.BRepAdaptor_Curve2d(edge, face);
      temps.push(edge, curve);
      const first = curve.FirstParameter(), last = curve.LastParameter();
      // The sides every sample of the edge's curve in the face's parameters lies on: an edge inside the rectangle, or
      // one that leaves a side, has none in common.
      let sides = 0b1111;
      for (let k = 0; k <= 4; k++) {
        const q = curve.Value(first + ((last - first) * k) / 4);
        const u = q.X(), v = q.Y();
        q.delete();
        sides &= (Math.abs(u - U1) <= tol ? 1 : 0) | (Math.abs(u - U2) <= tol ? 2 : 0) | (Math.abs(v - V1) <= tol ? 4 : 0) | (Math.abs(v - V2) <= tol ? 8 : 0);
      }
      if (sides === 0) return false;
    }
    return true;
  });
}

/** The OCCT classes untrimmedPatch reads (replicad wraps only the surface type). */
interface OcPatch {
  TopoDS: { Face(s: unknown): { delete(): void }; Edge(s: unknown): { delete(): void } };
  TopLoc_Location: new () => { delete(): void };
  BRep_Tool: {
    Surface(face: unknown, loc: unknown): {
      IsURational(): boolean; IsVRational(): boolean; IsUPeriodic(): boolean; IsVPeriodic(): boolean; NbUKnots(): number; NbVKnots(): number; UDegree(): number; VDegree(): number;
      Bounds(u1: number, u2: number, v1: number, v2: number): { U1: number; U2: number; V1: number; V2: number };
      delete(): void;
    };
  };
  BRepAdaptor_Curve2d: new (edge: unknown, face: unknown) => { FirstParameter(): number; LastParameter(): number; Value(t: number): { X(): number; Y(): number; delete(): void }; delete(): void };
}

/** The OCCT surface adaptor rationalSpline reads (replicad wraps only the surface type). */
interface OcRational {
  BRepAdaptor_Surface: new (face: unknown, restriction: boolean) => { IsURational(): boolean; IsVRational(): boolean; VDegree(): number; NbVKnots(): number; BSpline(): { NbVKnots(): number; VMultiplicity(k: number): number; delete(): void }; delete(): void };
}

/** The OCCT property classes volumeProperties uses (replicad wraps only the fixed-order ones). */
interface OcProps {
  GProp_GProps: new () => { Mass(): number; CentreOfMass(): { X(): number; Y(): number; Z(): number; delete(): void }; Add(other: unknown, density: number): void; delete(): void };
  BRepGProp: {
    VolumePropertiesGK(s: unknown, p: unknown, eps: number, onlyClosed: boolean, isUseSpan: boolean, cgFlag: boolean, iFlag: boolean, skipShared: boolean): number;
    VolumeProperties(s: unknown, p: unknown, onlyClosed: boolean, skipShared: boolean, useTriangulation: boolean): void;
    /** Adaptive, to the relative error `eps`. */
    VolumeProperties(s: unknown, p: unknown, eps: number, onlyClosed: boolean, skipShared: boolean): number;
    SurfaceProperties(s: unknown, p: unknown, eps: number, skipShared: boolean): number;
  };
}

export class ReplicadKernel implements GeometryKernel {
  memoryBytes(): number {
    return oc?.wasmMemory?.buffer.byteLength ?? 0;
  }

  extrude(profiles: readonly Profile[], frame: Frame, extent: Extent): { body: Body; topology: Topology } {
    try {
      return this.extruded(profiles, frame, extent);
    } catch (e) {
      if (!(e instanceof KernelFailure && e.detail.startsWith(TAPER_CLOSES)) || trapped) throw e;
      const why = this.taperCloses(profiles, frame, extent);
      throw why ? new KernelFailure("extrude", `${TAPER_CLOSES}: ${why}`, e.inputSummary) : e;
    }
  }

  /** Where the taper of a refused extrude closes its profile, and a distance and a taper that build, each tried (upstream
   *  WallClosing); null when that can't be read off the profile. */
  private taperCloses(profiles: readonly Profile[], frame: Frame, extent: Extent): string | null {
    if (extent.type !== "span" || !extent.taper) return null;
    const below = { reach: extent.low, deg: extent.taper[0] }, above = { reach: extent.high, deg: extent.taper[1] };
    const builds = (reach: number, deg: number): boolean => {
      if (trapped) return false;
      try {
        const { body } = this.extruded(profiles, frame, { type: "span", low: Math.min(reach, 0), high: Math.max(reach, 0), taper: reach < 0 ? [deg, 0] : [0, deg] });
        (body as ReplicadBody).shape.delete();
        return true;
      } catch {
        return false;
      }
    };
    const sides = (extent.firstBelow ? [below, above] : [above, below]).filter((s) => Math.abs(s.reach) >= MIN_LENGTH_MM);
    const alike = sides.length === 2 && Math.abs(below.reach + above.reach) < 1e-9 && below.deg === above.deg;
    for (const [i, { reach, deg }] of sides.entries()) {
      const c = deg === 0 ? null : firstClosing(profiles, deg < 0);
      if (!c || closingDepth(c.offset, deg) >= Math.abs(reach) || builds(reach, deg)) continue;
      const distance = BELOW.map((share) => distanceBelow(c.offset, deg, share)).find((d) => d >= MIN_LENGTH_MM && builds(Math.sign(reach) * d, deg));
      // Where the closing read off the profile is not the first one, no distance short of it builds either.
      if (distance === undefined) return null;
      const taper = BELOW.map((share) => taperBelow(c.offset, reach, share)).find((t) => t > 0 && builds(reach, Math.sign(deg) * t));
      const which = alike ? " (for each side)" : sides.length === 2 ? ` (for the ${i ? "second" : "first"} side only)` : "";
      return closingWords(c, deg, distance, taper ?? null) + which;
    }
    return null;
  }

  /** extrude, with the bare refusal of a taper that closes the profile. */
  private extruded(profiles: readonly Profile[], frame: Frame, extent: Extent): { body: Body; topology: Topology } {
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
        for (const piece of pieces) solid = solid ? mergedBoolean("fuse", solid, piece, ["extrude", sides ? TAPER_CLOSES + TAPER_HINT : "the extruded profiles do not join into a valid solid", `${summary}, extent ${JSON.stringify(extent)}`]) : piece;
      }
      shape = solid!;
      if (sides && (solidCount(shape.wrapped) < 1 || !validShape(shape))) throw new KernelFailure("extrude", TAPER_CLOSES + TAPER_HINT, JSON.stringify(extent));
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      const failed = explain("extrude", e, `${summary}, extent ${JSON.stringify(extent)}`);
      // OCCT's draft fails without a word of why (Standard_NoSuchObject) when a wall leans past its neighbour.
      if (sides) throw new KernelFailure("extrude", `${TAPER_CLOSES}${TAPER_HINT} (${failed.detail})`, failed.inputSummary);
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
      // Only a flat face is a cap. A cone's normal comes with the length of its radius, not 1, so that of a circle's
      // drafted wall passes both limits from a radius × sin(taper) of about 1 mm on.
      const flat = f.geomType === "PLANE";
      if (flat && along > 1 - 1e-6) role = "top";
      else if (flat && along < -1 + 1e-6) role = "bottom";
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

  fillet(body: Body, edgeMidpoints: readonly Vec3[] | "all", radius: number, given?: FilletNames, namedOn?: readonly Body[]): { body: Body; topology: Topology } {
    refuseIfTrapped("fillet");
    const shape = brep(body, "fillet");
    if (!(radius >= MIN_LENGTH_MM) || !Number.isFinite(radius)) throw new KernelFailure("fillet", `radius must be finite and at least ${MIN_LENGTH_MM} mm`, `radius ${radius}`);
    const summary = `radius ${radius} on ${edgeMidpoints === "all" ? "all" : edgeMidpoints.length} edges`;
    try {
      refuseOpen("fillet", shape, summary);
      // Every referenced edge must still be on the body: an earlier fillet may have rounded it away, and a
      // silent drop would build a different part than the one asked for.
      const picked = edgeMidpoints === "all" ? shape.edges : namedEdges("fillet", shape, edgeMidpoints, earlierBodies("fillet", body, namedOn));
      const names: FilletNames = given ?? { topology: this.topology(body), blend: namedAs("blend") };
      const made = withTemps((temps) => {
        temps.push(...(picked as unknown as Occ[]));
        if (!picked.length) throw new KernelFailure("fillet", "no edge to round", summary);
        return filletedShape(shape, picked, edgeMidpoints === "all", radius, names, summary);
      });
      return { body: { __brand: "Body", shape: made.shape } as ReplicadBody, topology: made.topology };
    } catch (e) {
      latchTrap(e);
      if (e instanceof KernelFailure) throw e;
      throw explain("fillet", e, summary);
    }
  }

  fullRound(body: Body, faces: readonly [number, number, number], names?: FilletNames): { body: Body; topology: Topology; radius: number } {
    refuseIfTrapped("fullRound");
    const shape = brep(body, "fullRound"), summary = `faces ${faces.join(", ")}`;
    try {
      refuseOpen("fullRound", shape, summary);
      const made = fullRoundShape(shape, faces, names ?? { topology: this.topology(body), blend: namedAs("blend") });
      return { body: { __brand: "Body", shape: made.shape } as ReplicadBody, topology: made.topology, radius: made.radius };
    } catch (e) {
      latchTrap(e);
      if (e instanceof KernelFailure) throw e;
      throw explain("fullRound", e, summary);
    }
  }

  chamfer(body: Body, edgeMidpoints: readonly Vec3[] | "all", size: ChamferSize, names?: FilletNames, namedOn?: readonly Body[]): { body: Body; topology: Topology; notices?: readonly Notice[] } {
    refuseIfTrapped("chamfer");
    return chamferedShape(brep(body, "chamfer"), earlierBodies("chamfer", body, namedOn), edgeMidpoints, size, names ?? { topology: this.topology(body), blend: namedAs("blend") });
  }

  shell(body: Body, open: readonly number[], options: ShellOptions, names?: ShellNames): { body: Body; topology: Topology; pieces: number } {
    refuseIfTrapped("shell");
    return shelledShape(brep(body, "shell"), open, options, names ?? { topology: this.topology(body), inner: namedAs("inner"), opening: namedAs("opening") });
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
      let made: ReturnType<typeof runBoolean>;
      /** The names of the faces that several tools made one, before the target was intersected with them. */
      let several = new Set<string | null>();
      let valid: boolean | null = null;
      if (operation === "intersect" && rest.length > 1) {
        // upstream intersection_tool_union: the tools act as one body.
        const [first, ...others] = rest as [(typeof rest)[number], ...typeof rest];
        const union = runBoolean("fuse", [first], others);
        try {
          made = runBoolean("common", [t], [{ shape: union.shape, roles: union.roles.map((r, k) => r ?? `face:${k}`) }]);
          // Of a face the union made of several tools', the result may hold a part of any: none is noted as merged there,
          // and a face that has its name is marked (FaceInfo.mixed).
          several = new Set(union.roles.filter((_, i) => union.also[i]!.length));
          made.also = made.also.map((more) => more.filter((r) => !several.has(r)));
        } finally {
          free(union.shape);
        }
      } else {
        const kind = operation === "join" ? "fuse" : operation === "cut" ? "cut" : "common";
        made = runBoolean(kind, [t], rest);
        // Merging the faces that lie side by side breaks a sound result now and then (a wall of many short flat sides
        // joined to a block): it is kept with its faces unmerged.
        valid = solidCount(made.shape.wrapped) === 0 || validShape(made.shape);
        if (!valid) {
          free(made.shape);
          made = runBoolean(kind, [t], rest, false);
          valid = validShape(made.shape);
        }
      }
      const pieces = solidCount(made.shape.wrapped);
      // The result is returned only as a body: an empty or invalid one is freed here.
      if (pieces === 0) {
        free(made.shape);
        return { body: null, topology: { faces: [], edges: [], vertices: [] }, pieces: 0 };
      }
      if (!(valid ?? validShape(made.shape))) {
        free(made.shape);
        throw new KernelFailure("boolean", UNRESOLVED, summary);
      }
      const faces = made.shape.faces;
      let raw: { index: number; role: string; also?: string[]; mixed?: true; center: Vec3; normal: Vec3 }[];
      try {
        raw = faces.map((f, index) => ({ index, role: made.roles[index] ?? `face:${index}`, ...(made.also[index]!.length ? { also: made.also[index]! } : {}), ...(several.has(made.roles[index]!) ? { mixed: true as const } : {}), center: tuple(f.center), normal: tuple(f.normalAt()) }));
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

  faceSetTool(body: Body, faces: readonly number[], roles: readonly string[]): FaceSetTool | FaceSetRefusal {
    refuseIfTrapped("faceSetTool");
    try {
      return pickedTool(brep(body, "faceSetTool"), faces, roles);
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("faceSetTool", e, `${faces.length} faces`);
    }
  }

  lumps(body: Body): Body[] {
    refuseIfTrapped("lumps");
    if (isMeshBody(body)) return [body];
    const solids: Occ[] = [];
    try {
      solids.push(...explore((body as ReplicadBody).shape.wrapped as unknown as Occ, "TopAbs_SOLID"));
      const bodies = solids.map((x): ReplicadBody => ({ __brand: "Body", shape: cast(x as never) as unknown as Shape3D }));
      freeAll(solids);
      return bodies;
    } catch (e) {
      const failure = explain("lumps", e, "1 body");
      freeAfterFailure(...solids);
      throw failure;
    }
  }

  triangles(body: Body, tolerance: number): { readonly positions: Float64Array; readonly indices: Uint32Array } {
    refuseIfTrapped("tessellate");
    if (isMeshBody(body)) return { positions: Float64Array.from(body.mesh.positions), indices: Uint32Array.from(body.mesh.indices) };
    try {
      const m = (body as ReplicadBody).shape.mesh({ tolerance, angularTolerance: 0.3 });
      return { positions: Float64Array.from(m.vertices), indices: Uint32Array.from(m.triangles) };
    } catch (e) {
      throw explain("tessellate", e, `triangles, tolerance ${tolerance}`);
    }
  }

  where(body: Body, points: readonly Vec3[]): ("in" | "on" | "out")[] {
    refuseIfTrapped("where");
    const shape = brep(body, "where").wrapped as unknown as Occ;
    return withTemps((temps) => {
      const solids = explore(shape, "TopAbs_SOLID"), shells = explore(shape, "TopAbs_SHELL");
      temps.push(...solids, ...shells);
      if (!solids.length) throw new KernelFailure("where", "a surface body has no inside", "1 body");
      return points.map((p) => (shells.some((x) => pointDistance(x, p) <= EPS) ? "on" : solids.some((x) => pointDistance(x, p) <= EPS) ? "in" : "out"));
    });
  }

  draftFaces(body: Body, topology: Topology, faces: readonly { readonly index: number; readonly pull: Vec3 }[], neutral: { readonly origin: Vec3; readonly normal: Vec3 }, degrees: number): { body: Body; topology: Topology } {
    refuseIfTrapped("draft");
    return draftedFaces(brep(body, "draft"), topology, faces, neutral, degrees);
  }

  transform(body: Body, m: readonly number[]): Body {
    refuseIfTrapped("transform");
    if (m.length !== 12 || !m.every(Number.isFinite)) throw new KernelFailure("transform", "the matrix must be 12 finite numbers", JSON.stringify(m));
    if (isMeshBody(body)) return meshBody(mapMesh(body.mesh, (x, y, z) => applyPoint(m, [x, y, z]), determinant(m) < 0));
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
      const x = brep(a, "meets").wrapped as unknown as Occ, y = brep(b, "meets").wrapped as unknown as Occ;
      const touch = (p: unknown, q: unknown): boolean => {
        // The search takes seconds between two long helical bodies, whose boxes tell most apart.
        if (boxesApart(p, q, MIN_LENGTH_MM)) return false;
        const d = new o.BRepExtrema_DistShapeShape(p, q);
        try {
          if (!d.IsDone()) throw new KernelFailure("meets", "the kernel could not measure the distance between the bodies", "two bodies");
          return d.InnerSolution() || d.Value() <= MIN_LENGTH_MM;
        } finally {
          d.delete();
        }
      };
      // OCCT tells one solid inside another only between two solids, not in a compound a boolean left (see `distance`):
      // the solids are searched pair by pair, the whole shapes only when one of them has none (a surface body).
      const xs = explore(x, "TopAbs_SOLID"), ys = explore(y, "TopAbs_SOLID");
      try {
        return xs.length && ys.length ? xs.some((p) => ys.some((q) => touch(p, q))) : touch(x, y);
      } finally {
        freeAll(xs), freeAll(ys);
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

  signedDistances(body: Body, points: readonly Vec3[]): PointToSkin[] {
    refuseIfTrapped("signedDistances");
    const summary = `${points.length} point(s) and a body`;
    try {
      const shape = brep(body, "signedDistances");
      return withTemps((temps) => {
        const keep = (x: Occ): Occ => (temps.push(x), x);
        const whole = shape.wrapped as unknown as Occ;
        if (!explore(whole, "TopAbs_SOLID").map(keep).length) throw new KernelFailure("signedDistances", "the body is not a closed solid, so it has no inside", summary);
        const shells = explore(whole, "TopAbs_SHELL").map(keep);
        const { depth } = solidSides(shape, keep);
        return readAndFree(shape.faces, (faces) => {
          const skins = faces.map((f) => f.wrapped as unknown as Occ);
          return points.map((p) => {
            // The skin alone: inside the material the distance to the solid itself is 0.
            let closest: Vec3 | null = null;
            for (const shell of shells) {
              const foot = nearestOn(shell, p);
              if (foot && (!closest || dist(foot, p) < dist(closest, p))) closest = foot;
            }
            const face = closest ? faceHolding(skins, closest) : -1;
            if (!closest || face < 0) throw new KernelFailure("signedDistances", `the kernel could not measure the distance from ${pointText(p)}`, summary);
            const off = dist(closest, p);
            const deep = depth(p, off);
            return { distance: deep === 0 ? 0 : -Math.sign(deep) * off, closest, face };
          });
        });
      });
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("signedDistances", e, summary);
    }
  }

  facesShare(a: Body, i: number, b: Body, j: number): "same" | "opposite" | null {
    refuseIfTrapped("facesShare");
    const summary = `face ${i} of one body and face ${j} of another`;
    try {
      return readAndFree(brep(a, "facesShare").faces, (ours) => readAndFree(brep(b, "facesShare").faces, (theirs) => {
        const f = ours[i], g = theirs[j];
        if (!f || !g) throw new KernelFailure("facesShare", "no such face", summary);
        // Flat faces whose boxes lie apart have no part in common.
        if (f.geomType === "PLANE" && boxesApart(f.wrapped, g.wrapped, MIN_LENGTH_MM)) return null;
        const facing = (at: Vec3) => (dot(tuple(f.normalAt(at as never)), tuple(g.normalAt(at as never))) < 0 ? "opposite" : "same");
        return orByPoint(f, [[g]], () => onBoth(f, g, summary, (parts) => facing(insidePoint(parts[0]!))), facing);
      }));
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("facesShare", e, summary);
    }
  }

  faceStays(a: Body, i: number, b: Body, j: number, between: readonly { readonly body: Body; readonly faces: readonly number[] }[]): boolean {
    refuseIfTrapped("faceStays");
    const on = [{ body: b, faces: [j] as readonly number[] }, ...between];
    const summary = `face ${i} of one body on faces of ${on.length} others`;
    try {
      return readAndFree(brep(a, "faceStays").faces, (ours) => {
        const f = ours[i];
        if (!f) throw new KernelFailure("faceStays", "no such face", summary);
        const bodies = on.map((x) => brep(x.body, "faceStays").faces);
        return readAndFree(bodies.flat(), () => {
          const kept = on.map((x, n) => x.faces.map((k) => bodies[n]![k]));
          if (!kept.every((faces): faces is ReplicadFace[] => faces.every((g) => g !== undefined))) throw new KernelFailure("faceStays", "no such face", summary);
          /** Whether a part of `part` lies on the faces of every body from `n` on. */
          const stays = (part: ReplicadFace, n: number): true | null =>
            n === kept.length || kept[n]!.some((g) => onBoth(part, g, summary, (parts) => parts.some((p) => stays(p, n + 1)) || null)) || null;
          return orByPoint(f, kept, () => stays(f, 0), () => true) ?? false;
        });
      });
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("faceStays", e, summary);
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
      if (openEdgeCount(shape) === 0 && solidCount(shape.wrapped) > 0) throw new KernelFailure("thicken", "the body is a solid: Thicken makes a solid of a surface body", summary);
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

  stitch(parts: readonly NamedBody[], tolerance: number, options: StitchOptions = {}): { body: Body; topology: Topology; open: number; seams: number | null } {
    refuseIfTrapped("stitch");
    const summary = `${parts.length} bodies, tolerance ${tolerance}`;
    if (!parts.length) throw new KernelFailure("stitch", "nothing to stitch", summary);
    if (!(Number.isFinite(tolerance) && tolerance >= 0 && tolerance <= MODELLING_RANGE_MM)) throw new KernelFailure("stitch", "the tolerance must be a finite length of 0 or more", summary);
    // Upstream stitch: a tolerance that is not positive is the bodies' working tolerance, their size × 1e-6 + 1e-6.
    const size = Math.max(...parts.map((p) => bodySize((p.body as ReplicadBody).shape)));
    const tol = tolerance > 0 ? tolerance : size * 1e-6 + 1e-6;
    let out: Shape3D;
    const traces = parts.map((p) => tracesOf(p));
    try {
      const o = occ();
      const sew = new o.BRepBuilderAPI_Sewing(tol, true, true, true, false);
      let sewn: Occ;
      try {
        for (const p of parts) sew.Add((p.body as ReplicadBody).shape.wrapped);
        const range = new o.Message_ProgressRange();
        sew.Perform(range);
        range.delete();
        sewn = sew.SewedShape();
      } finally {
        sew.delete();
      }
      try {
        out = closedShellsSolid(sewn);
      } finally {
        sewn.delete();
      }
      if (options.staysSurface && solidCount(out.wrapped) > 0) {
        // The solid's shells without the solid, facing out as the solid's do (upstream surfaces.rs emptied).
        const solid = out;
        const temps: Occ[] = [];
        try {
          out = sheetOf(solid.wrapped as unknown as Occ, temps);
        } finally {
          for (const t of temps.reverse()) t.delete();
          free(solid);
        }
      }
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("stitch", e, summary);
    }
    try {
      const topology = carriedTopology(out, traces.flatMap((t) => t.faces), traces.flatMap((t) => t.edges), Math.max(tol * 2, 1e-5));
      const seams = options.countSeams ? sewnSeams(out, traces.map((t) => t.faces)) : null;
      return { body: { __brand: "Body", shape: out } as ReplicadBody, topology, open: openEdgeCount(out), seams };
    } catch (e) {
      freeAfterFailure(out);
      throw e instanceof KernelFailure ? e : explain("stitch", e, `topology of the ${summary} result`);
    }
  }

  unstitch(source: NamedBody, faces: readonly number[] | "all"): { taken: { body: Body; topology: Topology }; rest: { body: Body; topology: Topology } | null } {
    refuseIfTrapped("unstitch");
    const { shape } = source.body as ReplicadBody;
    const summary = faces === "all" ? "every face" : `faces ${faces.join(", ")}`;
    const made: Shape3D[] = [];
    const temps: Occ[] = [];
    try {
      const all = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
      temps.push(...all);
      if (all.length < 2) throw new KernelFailure("unstitch", "the body has one face: nothing to unstitch", summary);
      const chosen = pickedFaces(all.length, faces, "unstitch", summary);
      const trace = tracesOf(source);
      // Only an edge already open in the body keeps its name. An edge the unstitch opens (between a face taken and a face
      // left, or two faces taken) is named open:<face> on each side, so no edge name is on both bodies: a pick of the
      // rest's edge would otherwise land on the taken body, the first of the step's bodies holding that name.
      const sourceOpen = freeEdgeShapes(shape.wrapped as unknown as Occ);
      const openMids = sourceOpen.map(edgeMid);
      freeAll(sourceOpen);
      const carried = trace.edges.filter((e) => openMids.some((m) => dist(m, e.mid) < EPS));
      // Each face taken out a sheet of its own, the sheets one body.
      // A copy of each face, so the sheets share no edge: each has its own open boundary, as upstream's bodies do.
      const sheets = chosen.map((k) => {
        const face = copied(cast(all[k]! as never) as unknown as Shape3D);
        temps.push(face as unknown as Occ);
        const sheet = shellOf([face.wrapped as unknown as Occ]);
        temps.push(sheet as unknown as Occ);
        return sheet.wrapped as unknown as Occ;
      });
      const takenShape = cast(compoundOf(sheets, temps) as never) as unknown as Shape3D;
      made.push(takenShape);
      const taken = { body: { __brand: "Body", shape: takenShape } as ReplicadBody as Body, topology: carriedTopology(takenShape, chosen.map((k) => trace.faces[k]!), carried, 1e-6) };
      const left = all.map((_, k) => k).filter((k) => !chosen.includes(k));
      let rest: { body: Body; topology: Topology } | null = null;
      if (left.length) {
        const restShape = shellOf(left.map((k) => all[k]!));
        made.push(restShape);
        rest = { body: { __brand: "Body", shape: restShape } as ReplicadBody, topology: carriedTopology(restShape, left.map((k) => trace.faces[k]!), carried, 1e-6) };
      }
      return { taken, rest };
    } catch (e) {
      freeAfterFailure(...made);
      if (e instanceof KernelFailure) throw e;
      throw explain("unstitch", e, summary);
    } finally {
      for (const t of temps.reverse()) t.delete();
    }
  }

  reverseFaces(source: NamedBody, faces: readonly number[] | "all"): { body: Body; topology: Topology } {
    refuseIfTrapped("reverseFaces");
    const { shape } = source.body as ReplicadBody;
    const summary = faces === "all" ? "every face" : `faces ${faces.join(", ")}`;
    let out: Shape3D | null = null;
    try {
      if (solidCount(shape.wrapped) > 0) throw new KernelFailure("reverseFaces", "a solid's faces face out: unstitch it into surfaces first", summary);
      const all = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
      const turned: Occ[] = [];
      try {
        const chosen = pickedFaces(all.length, faces, "reverseFaces", summary);
        const list = all.map((f, k) => (chosen.includes(k) ? (turned.push(f.Reversed()), turned.at(-1)!) : f));
        out = shellOf(list);
      } finally {
        freeAll(turned);
        freeAll(all);
      }
      const trace = tracesOf(source);
      return { body: { __brand: "Body", shape: out } as ReplicadBody, topology: carriedTopology(out, trace.faces, trace.edges, 1e-6) };
    } catch (e) {
      freeAfterFailure(out);
      if (e instanceof KernelFailure) throw e;
      throw explain("reverseFaces", e, summary);
    }
  }

  offsetFaces(source: NamedBody, faces: readonly number[], distance: number, tolerance: number, chain: boolean, solid: boolean): { body: Body; topology: Topology } {
    refuseIfTrapped("offsetFaces");
    const { shape } = source.body as ReplicadBody;
    const summary = `faces ${faces.join(", ")}, distance ${distance}${chain ? ", chain" : ""}`;
    if (!(Number.isFinite(distance) && Math.abs(distance) <= MODELLING_RANGE_MM)) throw new KernelFailure("offsetFaces", `the distance must be finite and within ±${MODELLING_RANGE_MM} mm`, summary);
    if (!(Number.isFinite(tolerance) && tolerance > 0 && tolerance <= MODELLING_RANGE_MM)) throw new KernelFailure("offsetFaces", "the tolerance must be a length above 0", summary);
    if (!faces.length) throw new KernelFailure("offsetFaces", "no face to offset", summary);
    const temps: Occ[] = [];
    let out: Shape3D | null = null;
    try {
      const o = occ();
      const all = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
      temps.push(...all);
      let chosen = pickedFaces(all.length, faces, "offsetFaces", summary);
      if (chain) chosen = smoothChain(shape, all, chosen);
      const trace = tracesOf(source);
      const base = shellOf(chosen.map((k) => all[k]!));
      temps.push(base as unknown as Occ);
      const roles: Topology = { faces: chosen.map((k, i) => ({ index: i, role: trace.faces[k]!.role, center: trace.faces[k]!.center, normal: [0, 0, 1] })), edges: [] };
      const made: (FacePoints & { role: string })[] = [];
      if (Math.abs(distance) < MIN_LENGTH_MM) {
        // Upstream: an offset of 0 copies the faces.
        const copy = copied(base);
        out = solid ? closedShellsSolid(copy.wrapped as unknown as Occ) : copy;
        if (solid) free(copy);
        for (const k of chosen) made.push(trace.faces[k]!);
      } else {
        const collapse = collapseError(base, distance, false, roles, "offsetting");
        if (collapse) throw new KernelFailure("offsetFaces", collapse, summary);
        const shells = explore(base.wrapped as unknown as Occ, "TopAbs_SHELL");
        temps.push(...shells);
        const results: Occ[] = [];
        for (const shellShape of shells) {
          const mk = offsetShell(shellShape, distance, Math.min(tolerance, 1e-3), "offsetFaces");
          temps.push(mk);
          for (const f of explore(shellShape, "TopAbs_FACE")) {
            temps.push(f);
            const role = madeRole(trace.faces, facePoints(f)) ?? "face";
            for (const img of offsetImages(mk, f, "TopAbs_FACE")) (temps.push(img), made.push({ ...facePoints(img), role }));
          }
          const r = mk.Shape();
          temps.push(r);
          results.push(r);
        }
        out = solid ? closedShellsSolid(compoundOf(results, temps)) : cast(compoundOf(results, temps) as never) as unknown as Shape3D;
      }
      const topology = carriedTopology(out, made, [], Math.max(tolerance, 1e-5));
      const result = { body: { __brand: "Body", shape: out } as ReplicadBody, topology };
      out = null;
      return result;
    } catch (e) {
      freeAfterFailure(out);
      if (e instanceof KernelFailure) throw e;
      throw explain("offsetFaces", e, summary);
    } finally {
      for (const t of temps.reverse()) t.delete();
    }
  }

  patchRegions(profiles: readonly Profile[], frame: Frame): { body: Body; topology: Topology } {
    refuseIfTrapped("patchRegions");
    const segments = profiles.flatMap((p) => [p.outer, ...p.holes]).flatMap((l) => l.segments);
    const summary = `${profiles.length} regions, ${segments.length} curves`;
    if (!profiles.length) throw new KernelFailure("patchRegions", "no region to patch", summary);
    let out: Shape3D | null = null;
    const temps: Occ[] = [];
    try {
      const world = (p: Vec2): [number, number, number] => add(add(frame.origin, frame.xDir, p[0]), frame.yDir, p[1]) as [number, number, number];
      const back: Vec3 = [-frame.normal[0], -frame.normal[1], -frame.normal[2]];
      const sheets: Occ[] = [];
      const made: (FacePoints & { role: string })[] = [];
      for (const profile of profiles) {
        let face = makeFace(loopWire(profile.outer, world, frame.normal), profile.holes.map((h) => loopWire(h, world, back)));
        // The patch faces along the sketch's normal, as the region's cap on the sketch's plane does on an extrude's top.
        if (dot(tuple(face.normalAt()), frame.normal) < 0) {
          const turned = cast(face.wrapped.Reversed() as never) as unknown as typeof face;
          free(face);
          face = turned;
        }
        made.push({ center: tuple(face.center), mid: tuple(face.pointOnSurface(0.5, 0.5)), role: "patch" });
        const sheet = shellOf([face.wrapped as unknown as Occ]);
        free(face);
        temps.push(sheet as unknown as Occ);
        sheets.push(sheet.wrapped as unknown as Occ);
      }
      out = cast(compoundOf(sheets, temps) as never) as unknown as Shape3D;
      const local = (p: Vec3): Vec2 => {
        const d = sub(p, frame.origin);
        return [dot(d, frame.xDir), dot(d, frame.yDir)];
      };
      const edges = out.edges;
      const named = edges.map((e) => ({ mid: tuple(e.pointAt(0.5)), role: `patch|side:${nearestSegment(segments, local(tuple(e.pointAt(0.5)))).curveId}` }));
      free(...edges);
      const topology = carriedTopology(out, made, named, 1e-6);
      const result = { body: { __brand: "Body", shape: out } as ReplicadBody, topology };
      out = null;
      return result;
    } catch (e) {
      freeAfterFailure(out);
      if (e instanceof KernelFailure) throw e;
      throw explain("patchRegions", e, summary);
    } finally {
      for (const t of temps.reverse()) t.delete();
    }
  }

  patchEdges(sources: readonly NamedBody[], edges: readonly PatchEdge[], points: readonly Vec3[], crown: number, asSaved = false): { body: Body; topology: Topology } {
    refuseIfTrapped("patchEdges");
    const summary = `${edges.length} edges, ${points.length} points, crown ${crown}`;
    if (!edges.length) throw new KernelFailure("patchEdges", "no edge to patch", summary);
    if (!(Number.isFinite(crown) && crown >= -0.9 && crown <= 3)) throw new KernelFailure("patchEdges", "the crown must be between -0.9 and 3", summary);
    const temps: Occ[] = [];
    let out: Shape3D | null = null;
    try {
      // Each picked edge on the source it lies on, with the face beside it (for its role and a g1 or g2 constraint).
      const found = edges.map((pick) => {
        for (const s of sources) {
          const hit = edgeWithFace(s, pick.at, temps);
          if (hit) return { ...hit, continuity: pick.continuity };
        }
        throw new KernelFailure("patchEdges", `no edge of the bodies at (${pick.at.map((x) => +x.toPrecision(6)).join(", ")})`, summary);
      });
      for (let i = 0; i < found.length; i++) {
        for (let j = 0; j < i; j++) if (found[i]!.edge.IsSame(found[j]!.edge)) throw new KernelFailure("patchEdges", `the edge at (${edges[i]!.at.map((x) => +x.toPrecision(6)).join(", ")}) is picked twice`, summary);
      }
      const loop = closedLoop(found.map((f) => f.ends));
      if (!loop) throw new KernelFailure("patchEdges", "the edges do not form one closed loop: pick every edge round the opening, end to end", summary);
      const o = occ();
      // A loop in one plane, met at g0 with no points, is that plane exactly (upstream: whatever the crown).
      const flat = found.every((f) => f.continuity === "g0") && !points.length ? planarFill(loop.map((i) => found[i]!.edge), temps) : null;
      let faceShape: Occ;
      // A rim of one edge has no sides to span between, and a crown is one rise of the loop's own shape: both are a height
      // field over the loop's plane, where the loop has one.
      const chain = loop.map((i) => found[i]!);
      const rim = asSaved && found.length > 1 ? [] : rimOf(chain);
      const ring = found.length === 1 || (!asSaved && rimCorners(rim) < 3);
      const field = !flat && (ring || (crown !== 0 && !asSaved)) ? heightFace(chain, rim, points, crown, temps) : null;
      if (flat) faceShape = flat;
      else if (field) faceShape = field;
      else {
        // The crowned fill passes through the plain one's points moved by the bump instead of `points` (upstream moves the
        // whole fitted surface, the points with it: only the loop stays where it is).
        const sides = ring ? found.flatMap((f) => inPieces(f, Math.ceil(4 / found.length), temps, summary)) : found;
        const fill = (crowned: readonly Vec3[] | null): Occ => {
          const mk = new o.BRepOffsetAPI_MakeFilling(3, 15, 2, false, 1e-5, 1e-4, 1e-2, 0.1, 8, 9);
          temps.push(mk);
          for (const f of sides) {
            const e = o.TopoDS.Edge(f.edge);
            temps.push(e);
            if (f.continuity === "g0") mk.Add(e, o.GeomAbs_Shape.GeomAbs_C0, true);
            else {
              const support = o.TopoDS.Face(f.face);
              temps.push(support);
              mk.Add(e, support, faceFillOrder(f.continuity, "patchEdges", summary), true);
            }
          }
          for (const p of crowned ?? points) {
            const q = new o.gp_Pnt(p[0], p[1], p[2]);
            temps.push(q);
            mk.Add(q);
          }
          const range = new o.Message_ProgressRange();
          mk.Build(range);
          range.delete();
          if (!mk.IsDone()) throw new KernelFailure("patchEdges", "OCCT's filling could not span the loop", summary);
          const shape = mk.Shape();
          temps.push(shape);
          return shape;
        };
        faceShape = fill(null);
        // OCCT's filling says nothing when it runs wild between its sides and points: no fill reaches far past its loop,
        // and a crowned one no further past the plain one than the crown lifts it.
        const samples = chain.flatMap((f) => f.samples), size = extentOf(samples);
        const tame = (within: readonly Vec3[], past: number): Vec3[] => {
          if (asSaved) return [];
          const reach = reachOf(faceShape);
          const far = Math.max(...[0, 1, 2].map((k) => Math.max(Math.min(...within.map((p) => p[k]!)) - reach[0][k]!, reach[1][k]! - Math.max(...within.map((p) => p[k]!)))));
          if (far > past) throw new KernelFailure("patchEdges", `the fill runs ${+far.toPrecision(3)} mm past where it should end: patch the opening in parts, or change the continuity or the crown`, summary);
          return reach;
        };
        const plainReach = tame([...samples, ...points], 0.5 * size);
        if (crown !== 0) {
          faceShape = fill(crownPoints(faceShape, found.map((f) => f.samples), crown, asSaved ? null : loopRise(rim.map((r) => r.at))));
          tame([...samples, ...plainReach], (1.1 * Math.abs(crown) + 0.02) * size);
        }
      }
      const asFaces = explore(faceShape, "TopAbs_FACE");
      temps.push(...asFaces);
      if (asFaces.length !== 1) throw new KernelFailure("patchEdges", `the fill made ${asFaces.length} faces, not one`, summary);
      out = shellOf([asFaces[0]!]);
      const made = [{ ...facePoints(asFaces[0]!), role: "patch" }];
      const named = found.map((f) => ({ mid: f.mid, role: ["patch", f.faceRole].sort().join("|") }));
      const topology = carriedTopology(out, made, named, 1e-3);
      const result = { body: { __brand: "Body", shape: out } as ReplicadBody, topology };
      out = null;
      return result;
    } catch (e) {
      freeAfterFailure(out);
      if (e instanceof KernelFailure) throw e;
      throw explain("patchEdges", e, summary);
    } finally {
      for (const t of temps.reverse()) t.delete();
    }
  }

  ruled(source: NamedBody, edges: readonly Vec3[], options: RuledOptions): { body: Body; topology: Topology } {
    refuseIfTrapped("ruled");
    return ruledSurface(source, edges, options);
  }

  blend(from: BlendSide, to: BlendSide): { body: Body; topology: Topology } {
    refuseIfTrapped("blend");
    return blendSurface(from, to);
  }

  matchSurface(source: NamedBody, face: number, target: NamedBody, edges: readonly Vec3[], order: PatchContinuity, asSaved = false): { body: Body; topology: Topology } {
    refuseIfTrapped("match");
    return matchSurfaceShapes(source, face, target, edges, order, asSaved);
  }

  boundaryLoop(frame: Frame, sides: readonly { readonly chain: SegmentChain; readonly label: string; readonly continuity: PatchContinuity }[], crown: number): { body: Body; topology: Topology } {
    refuseIfTrapped("boundaryLoop");
    return boundaryLoopSurface(frame, sides, crown);
  }

  boundaryNetwork(u: readonly NetworkCurve[], v: readonly NetworkCurve[]): { body: Body; topology: Topology; off: string | null } {
    refuseIfTrapped("boundaryNetwork");
    return boundaryNetworkSurface(u, v);
  }

  surfaceCorner(a: CornerSide, b: CornerSide, shape: CornerShape, trim: CornerTrim): { body: Body; topology: Topology } {
    refuseIfTrapped(shape.kind === "fillet" ? "surfaceFillet" : "surfaceChamfer");
    return surfaceCornerShapes(a, b, shape, trim);
  }

  fairFaces(source: NamedBody, faces: readonly number[] | "all", options: FairOptions): { body: Body; topology: Topology; report: FairReport } {
    refuseIfTrapped("fair");
    const summary = `${faces === "all" ? "every face" : `faces ${faces.join(", ")}`}, strength ${options.strength}, ${options.iterations} step(s), tolerance ${options.tolerance}${options.keepEdges ? ", edges kept" : ""}`;
    const bad = fairOptionsError(options);
    if (bad) throw new KernelFailure("fair", bad, summary);
    return fairFaceShapes(source, faces, options, summary);
  }

  trim(source: NamedBody, tool: TrimTool, keep: TrimKeep): { body: Body; topology: Topology } {
    refuseIfTrapped("trim");
    const { shape } = source.body as ReplicadBody;
    const picks = "side" in keep ? [keep.side] : keep.regions;
    const summary = `${tool.kind} tool, keep ${JSON.stringify(picks)}`;
    if (!picks.length) throw new KernelFailure("trim", "no point to keep", summary);
    if (solidCount(shape.wrapped) > 0) throw new KernelFailure("trim", "Trim cuts surface bodies, and a solid's faces close it: unstitch it into surfaces first", summary);
    const temps: Occ[] = [];
    let out: Shape3D | null = null;
    try {
      const size = bodySize(shape);
      const tol = pickTolerance(size);
      const cutter = trimCutter(tool, shape, temps, summary);
      const cut = splitBy(shape.wrapped as unknown as Occ, cutter, temps, "trim", summary);
      // A body that closes parts space into its inside and its outside (upstream #36279). Its faces are the cut: OCCT counts
      // a point inside a solid as on it.
      const inside = tool.kind === "sheet" && tool.sides ? insideTest(cutter, temps) : null;
      if (cut.faces.length === cut.sourceFaces.length) throw new KernelFailure("trim", `the ${inside ? "cutting solid" : toolWord(tool)} does not cut the surface`, summary);
      const wall = inside ? compoundOf(explore(cutter, "TopAbs_FACE"), temps) : cutter;
      const pieceOf = cut.pieces;
      const kept = new Set<number>();
      if ("side" in keep && tool.kind === "plane") {
        const n = unit(tool.normal);
        const side = dot(sub(keep.side, tool.origin), n);
        if (Math.abs(side) < tol) throw new KernelFailure("trim", `pick inside the region to keep, not on the cut (${pointText(keep.side)} lies on the plane)`, summary);
        cut.faces.forEach((f, k) => {
          const at = dot(sub(insidePoint(cast(f as never) as unknown as ReplicadFace), tool.origin), n);
          if (Math.sign(at) === Math.sign(side)) kept.add(pieceOf[k]!);
        });
      } else if ("side" in keep && inside) {
        if (pointDistance(wall, keep.side) < tol) throw new KernelFailure("trim", `pick inside or outside the cutting solid, not on its boundary (${pointText(keep.side)} lies on it)`, summary);
        const side = inside(keep.side);
        cut.faces.forEach((f, k) => {
          if (inside(insidePoint(cast(f as never) as unknown as ReplicadFace)) === side) kept.add(pieceOf[k]!);
        });
      } else {
        for (const p of picks) {
          if (pointDistance(wall, p) < tol) throw new KernelFailure("trim", `pick inside the region to keep, not on the cut (${pointText(p)} lies on it)`, summary);
          const k = nearestFace(cut.faces, p, tol);
          if (k < 0) throw new KernelFailure("trim", `${pointText(p)} lies on no piece of the surface`, summary);
          kept.add(pieceOf[k]!);
        }
      }
      const keptFaces = cut.faces.flatMap((f, k) => (kept.has(pieceOf[k]!) ? [k] : []));
      if (!keptFaces.length) throw new KernelFailure("trim", "the points to keep lie on no side of the cut: nothing would be left", summary);
      if (keptFaces.length === cut.faces.length) throw new KernelFailure("trim", "every piece is kept: nothing is trimmed away", summary);
      out = shellOf(keptFaces.map((k) => cut.faces[k]!));
      const topology = cutTopology(out, source, cut, keptFaces, tol, "trim");
      const result = { body: { __brand: "Body", shape: out } as ReplicadBody as Body, topology };
      out = null;
      return result;
    } catch (e) {
      freeAfterFailure(out);
      if (e instanceof KernelFailure) throw e;
      throw explain("trim", e, summary);
    } finally {
      for (const t of temps.reverse()) t.delete();
    }
  }

  split(source: NamedBody, cuts: readonly SplitCut[], sides?: readonly string[]): SplitLumps {
    refuseIfTrapped("split");
    const shape = brep(source.body, "split"), summary = `${cuts.length} cut(s): ${cuts.map((c) => c.tool.kind).join(", ")}`;
    for (const { tool } of cuts) if ("body" in tool) brep(tool.body, "split");
    try {
      return splitShape(shape, source, cuts, sides, summary);
    } catch (e) {
      latchTrap(e);
      if (e instanceof KernelFailure) throw e;
      throw explain("split", e, summary);
    }
  }

  joinLumps(lumps: readonly RoledBody[], edges: SplitEdges): { body: Body; topology: Topology } {
    // Its failures are the split's: a user knows of no second operation.
    refuseIfTrapped("split");
    const summary = `${lumps.length} piece(s)`;
    try {
      return joinedLumps(lumps.map((l) => ({ shape: brep(l.body, "split"), roles: l.faceRoles })), edges, summary);
    } catch (e) {
      latchTrap(e);
      if (e instanceof KernelFailure) throw e;
      throw explain("split", e, summary);
    }
  }

  untrim(source: NamedBody, face: number, holes: readonly Vec3[] | "all", outer: boolean, inPlace: boolean): { body: Body; topology: Topology } {
    refuseIfTrapped("untrim");
    const { shape } = source.body as ReplicadBody;
    const summary = `face ${face}, holes ${holes === "all" ? "all" : JSON.stringify(holes)}${outer ? ", outer" : ""}${inPlace ? ", in place" : ""}`;
    const temps: Occ[] = [];
    let out: Shape3D | null = null;
    try {
      const o = occ();
      if (inPlace && solidCount(shape.wrapped) > 0) throw new KernelFailure("untrim", "a solid's face is copied out: in place untrims a surface body's face", summary);
      const all = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
      temps.push(...all);
      const picked = all[face];
      if (!picked) throw new KernelFailure("untrim", `the body has no face ${face} (it has ${all.length})`, summary);
      const reversed = picked.Orientation() === o.TopAbs_Orientation.TopAbs_REVERSED;
      const forward = picked.Oriented(o.TopAbs_Orientation.TopAbs_FORWARD);
      temps.push(forward);
      const f = o.TopoDS.Face(forward);
      temps.push(f);
      const outerWire = o.BRepTools.OuterWire(f);
      temps.push(outerWire);
      const wires = explore(f, "TopAbs_WIRE");
      temps.push(...wires);
      const inner = wires.filter((w) => !w.IsSame(outerWire));
      const tol = pickTolerance(bodySize(shape));
      let removed: Occ[];
      if (holes === "all") removed = inner;
      else {
        removed = [];
        for (const p of holes) {
          const w = inner.find((x) => pointDistance(x, p) < tol);
          if (!w) throw new KernelFailure("untrim", `${pointText(p)} lies on no hole of the face`, summary);
          if (!removed.includes(w)) removed.push(w);
        }
      }
      if (!outer && !removed.length) throw new KernelFailure("untrim", "nothing to untrim: the face has no holes (pick holes to remove or restore the outer boundary)", summary);
      const surface = o.BRep_Tool.Surface(f);
      temps.push(surface);
      let mk: Occ;
      if (outer) {
        const adaptor = new o.BRepAdaptor_Surface(f, true);
        temps.push(adaptor);
        const type = adaptor.GetType();
        const freeForm = type === o.GeomAbs_SurfaceType.GeomAbs_BSplineSurface || type === o.GeomAbs_SurfaceType.GeomAbs_BezierSurface;
        const uv = o.BRepTools.UVBounds(f, 0, 0, 0, 0) as unknown as { UMin: number; UMax: number; VMin: number; VMax: number };
        const own = surface.Bounds(0, 0, 0, 0) as unknown as { U1: number; U2: number; V1: number; V2: number };
        // Upstream: a free-form surface's own bounds, an analytic surface's span of the face.
        const [u1, u2, v1, v2] = freeForm ? [own.U1, own.U2, own.V1, own.V2] : [uv.UMin, uv.UMax, uv.VMin, uv.VMax];
        mk = new o.BRepBuilderAPI_MakeFace(surface, u1, u2, v1, v2, 1e-7);
      } else mk = new o.BRepBuilderAPI_MakeFace(surface, o.TopoDS.Wire(outerWire), true);
      temps.push(mk);
      for (const w of inner) if (!removed.includes(w)) mk.Add(o.TopoDS.Wire(w));
      if (!mk.IsDone()) throw new KernelFailure("untrim", "OCCT could not build the untrimmed face", summary);
      const unfixed = mk.Face();
      temps.push(unfixed);
      const fix = new o.ShapeFix_Face(unfixed);
      temps.push(fix);
      const range = new o.Message_ProgressRange();
      fix.Perform(range);
      range.delete();
      const fixed = fix.Face();
      temps.push(fixed);
      const made = reversed ? fixed.Reversed() : fixed;
      if (reversed) temps.push(made);
      const trace = tracesOf(source);
      const role = trace.faces[face]?.role ?? `face:${face}`;
      // The face alone has edges of its own (a copy); in place it keeps those it shares with its neighbours.
      if (inPlace) out = shellOf(all.map((g, k) => (k === face ? made : g)));
      else {
        const single = shellOf([made]);
        temps.push(single as unknown as Occ);
        out = copied(single);
      }
      const sourceEdges = uniqueEdges(shape.wrapped as unknown as Occ, temps);
      const edgeTraces: { mid: Vec3; role: string }[] = [...trace.edges];
      for (const e of explore(made, "TopAbs_EDGE")) {
        if (!sourceEdges.some((x) => x.IsSame(e))) edgeTraces.push({ mid: edgeMid(e), role: `untrim:${role}` });
        e.delete();
      }
      const faceTraces = all.map((g, k) => ({ ...facePoints(k === face ? made : g), role: k === face ? role : trace.faces[k]?.role ?? `face:${k}` }));
      const topology = carriedTopology(out, inPlace ? faceTraces : [faceTraces[face]!], edgeTraces, tol);
      const result = { body: { __brand: "Body", shape: out } as ReplicadBody as Body, topology };
      out = null;
      return result;
    } catch (e) {
      freeAfterFailure(out);
      if (e instanceof KernelFailure) throw e;
      throw explain("untrim", e, summary);
    } finally {
      for (const t of temps.reverse()) t.delete();
    }
  }

  extend(source: NamedBody, edges: readonly Vec3[], mode: ExtendMode, limit: ExtendLimit, options: ExtendOptions): { body: Body; topology: Topology; meets?: "own" | "unread" | "other" } {
    refuseIfTrapped("extend");
    const { shape } = source.body as ReplicadBody;
    const how = "distance" in limit ? `${limit.distance} mm` : "upTo" in limit ? `up to a ${limit.upTo.kind}` : "to the surface's bounds";
    const summary = `${edges.length} edge(s), ${mode}, ${how}`;
    if (!edges.length) throw new KernelFailure("extend", "no edge to extend", summary);
    if ("bounds" in limit && mode !== "natural") throw new KernelFailure("extend", "only a natural extension goes back to the surface's bounds", summary);
    if ("distance" in limit) {
      if (!(limit.distance > 0)) throw new KernelFailure("extend", "the extension distance must be positive", summary);
      if (!(limit.distance <= MAX_EXTENSION_MM)) throw new KernelFailure("extend", `the extension distance must be at most ${MAX_EXTENSION_MM} mm`, summary);
    }
    if (mode === "law" && !(Math.abs(options.angle) <= Math.PI / 2)) throw new KernelFailure("extend", "a law strip's angle must lie between -90 and 90 deg", summary);
    if (solidCount(shape.wrapped) > 0) throw new KernelFailure("extend", "a solid has no open edge to extend: Extend grows a surface body", summary);
    const temps: Occ[] = [];
    let out: Shape3D | null = null;
    try {
      const o = occ();
      const size = bodySize(shape), tol = pickTolerance(size);
      const faces = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
      temps.push(...faces);
      const free = freeEdgeShapes(shape.wrapped as unknown as Occ);
      temps.push(...free);
      const all = uniqueEdges(shape.wrapped as unknown as Occ, temps);
      const trace = tracesOf(source);
      const roleOf = (e: Occ): string => {
        const mid = edgeMid(e);
        let best = "edge", bestD = tol;
        for (const t of trace.edges) {
          const d = dist(t.mid, mid);
          if (d <= bestD) (bestD = d), (best = t.role);
        }
        return best;
      };
      const picks: Pick[] = [];
      for (const p of edges) {
        // An edge whose middle the point is goes before others that only touch it there (a wall that meets this one in a T).
        const near = free.map((e) => ({ e, d: pointDistance(e, p) })).filter(({ d }) => d <= tol).sort((x, y) => x.d - y.d).map(({ e }) => e);
        const edge = (near.length > 1 ? near.find((e) => dist(edgeMid(e), p) <= tol) : undefined) ?? near[0] ?? null;
        if (!edge) {
          const inner = all.some((e) => pointDistance(e, p) <= tol);
          throw new KernelFailure("extend", inner ? `the edge at ${pointText(p)} joins two faces: only an open edge (on the surface's boundary) extends` : `no edge at ${pointText(p)}`, summary);
        }
        if (picks.some((x) => x.edge.IsSame(edge!))) throw new KernelFailure("extend", `the edge at ${pointText(p)} is picked twice`, summary);
        const face = faces.findIndex((f) => explore(f, "TopAbs_EDGE").some((x) => { const same = x.IsSame(edge!); x.delete(); return same; }));
        picks.push({ edge, face, role: roleOf(edge) });
      }
      const cutter = "upTo" in limit ? trimCutter(limit.upTo, shape, temps, summary, "extend") : null;
      // A face grows as one face, cut where it meets what it goes up to: what already meets a face being extended would
      // cut the face itself (upstream cuts only the extension; a law strip is cut alone and goes on).
      if (cutter && "upTo" in limit && mode !== "law") {
        const word = ({ plane: "plane", sheet: "body", surface: "face's surface", curves: "sweep of the sketch curves" } as const)[limit.upTo.kind];
        for (const k of new Set(picks.map((p) => p.face))) {
          if (shapeDistance(cutter, faces[k]!) <= tol) {
            throw new KernelFailure("extend", `not supported yet: the ${word} it extends up to already meets the surface it extends (extend up to something past its edges, or as a law strip)`, summary);
          }
        }
      }
      const reach = "distance" in limit ? limit.distance : "upTo" in limit ? reachPast(shape, "upTo" in limit && limit.upTo.kind === "plane" ? limit.upTo.origin : centreOf(shape)) : 0;
      const replaced = new Map<number, Occ>();
      const strips: { face: Occ; role: string }[] = [];
      // Each extended face with the parts that continue it and could turn back on it.
      const grew: { k: number; pieces: Occ[] | null }[] = [];
      const ctx: ExtendContext = { temps, tol, summary, cutter, reach, limit, options, upToBody: "upTo" in limit && (limit.upTo.kind === "sheet") ? (limit.upTo.body as ReplicadBody) : null, bases: [...new Set(picks.map((p) => p.face))].map((k) => faces[k]!) };
      if (mode === "law") {
        for (const pk of picks) strips.push({ face: lawStrip(faces[pk.face]!, pk.edge, ctx), role: `extend:${pk.role}` });
      } else {
        for (const k of [...new Set(picks.map((p) => p.face))]) {
          const mine = picks.filter((p) => p.face === k);
          const grown = extendFace(faces[k]!, mine, mode, ctx);
          if (grown.face) replaced.set(k, grown.face);
          for (const st of grown.strips) strips.push(st);
          grew.push({ k, pieces: grown.pieces && [...grown.strips.map((x) => x.face), ...grown.pieces] });
        }
      }
      const finalFaces = faces.map((f, k) => replaced.get(k) ?? f);
      const sewTol = Math.max(tol * 0.1, 1e-6);
      const sew = new o.BRepBuilderAPI_Sewing(sewTol, true, true, true, false);
      temps.push(sew);
      for (const f of [...finalFaces, ...strips.map((x) => x.face)]) sew.Add(f);
      const range = new o.Message_ProgressRange();
      sew.Perform(range);
      range.delete();
      const sewn = sew.SewedShape();
      temps.push(sewn);
      out = options.solid ? closedShellsSolid(sewn) : sheetOf(sewn, temps);
      const faceTraces = [
        ...finalFaces.map((f, k) => ({ ...facePoints(f), role: trace.faces[k]?.role ?? `face:${k}` })),
        ...strips.map((x) => ({ ...facePoints(x.face), role: x.role })),
      ];
      const topology = carriedTopology(out, faceTraces, trace.edges, Math.max(tol, sewTol * 4));
      const meets = "distance" in limit ? extensionMeets(faces, finalFaces, grew, strips.map((x) => x.face), tol) : undefined;
      const result = { body: { __brand: "Body", shape: out } as ReplicadBody as Body, topology, ...(meets ? { meets } : {}) };
      out = null;
      return result;
    } catch (e) {
      freeAfterFailure(out);
      if (e instanceof KernelFailure) throw e;
      throw explain("extend", e, summary);
    } finally {
      for (const t of temps.reverse()) t.delete();
    }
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
      // A shell whose faces close but which is no solid (a surface revolve or offset that stays a surface, upstream
      // stays_surface) is a surface body too: Stitch makes a solid of it.
      const closed = openEdgeCount(shape) === 0 && solidCount(shape.wrapped) > 0;
      const props = closed ? volumePropertiesOf(shape) : null;
      const [min, max] = shape.boundingBox.bounds;
      return {
        closed,
        volume_mm3: props ? props.volume : null,
        area_mm2: surfaceArea(shape),
        center_of_mass: props ? props.centerOfMass : null,
        bbox: { min: [...min] as unknown as Vec3, max: [...max] as unknown as Vec3 },
        faces: shape.faces.length,
        edges: edgeCount(shape),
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
    if (isMeshBody(body)) return tessellateMesh(body, purpose, tolerance);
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
      return readAndFree(shape.faces, (faces) => (faces[index] ? insidePoint(faces[index]) : null));
    } catch (e) {
      throw explain("faceInside", e, `face ${index}`);
    }
  }

  facesAmong(body: Body, indices: readonly number[]): FaceAmong[] {
    refuseIfTrapped("facesAmong");
    const shape = brep(body, "facesAmong");
    const temps: Occ[] = [], summary = `faces ${indices.join(", ")}`;
    try {
      const o = occ(), all = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE"), keep = (x: Occ) => (temps.push(x), x);
      temps.push(...all);
      if (indices.some((k) => !all[k])) throw new KernelFailure("facesAmong", `the body has ${all.length} faces`, summary);
      const beside = all.map(() => new Set<number>());
      for (const { faces: at } of edgeOwners(all, temps)) for (const a of at) for (const b of at) if (a !== b) beside[a]!.add(b);
      return readAndFree(shape.faces, (faces) => {
        const inside = indices.map((k) => insidePoint(faces[k]!));
        return indices.map((k, i) => {
          const f = faces[k]!, others = (on: (p: Vec3) => boolean) => inside.flatMap((p, j) => (j !== i && on(p) ? [j] : []));
          let round: number[] = [];
          if (f.geomType === "TORUS") {
            // The two halves of a ring slit round about, or a piece of it and the rest, lie in no hole of one another.
            const box = f.boundingBox, [min, max] = box.bounds;
            box.delete();
            round = others((p) => p.every((x, d) => x >= min[d]! - ON_FACE_MM && x <= max[d]! + ON_FACE_MM));
          } else {
            const wires = explore(all[k]!, "TopAbs_WIRE");
            temps.push(...wires);
            if (wires.length > 1) {
              const face = keep(o.TopoDS.Face(all[k]!));
              const maker = keep(new o.BRepBuilderAPI_MakeFace(keep(o.BRep_Tool.Surface(face)), keep(o.TopoDS.Wire(keep(o.BRepTools.OuterWire(face)))), true));
              if (maker.IsDone()) {
                const whole = keep(maker.Face());
                round = others((p) => pointDistance(whole, p) <= ON_FACE_MM);
              }
            }
          }
          const surface = keep(new o.BRepAdaptor_Surface(f.wrapped, false)) as unknown as SurfaceAdaptor;
          const place = (a: number, b: number): Vec3 => { const p = surface.Value(a, b); try { return [p.X(), p.Y(), p.Z()]; } finally { p.delete(); } };
          const from = place(0, 0), axis = (to: Vec3): Vec3 => { const d = sub(to, from), long = Math.hypot(...d); return long > MIN_LENGTH_MM ? [d[0] / long, d[1] / long, d[2] / long] : [0, 0, 0]; };
          return { inside: inside[i]!, area: measureArea(f as never), round, axes: [axis(place(1, 0)), axis(place(0, 1))], beside: [...beside[k]!].sort((a, b) => a - b) };
        });
      });
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("facesAmong", e, summary);
    } finally {
      for (const t of temps.reverse()) t.delete();
    }
  }

  edgeTopology(body: Body): EdgeTopology {
    refuseIfTrapped("edgeTopology");
    if (isMeshBody(body)) return { edges: [], faces: [] };
    const shape = brep(body, "edgeTopology");
    try {
      return withTemps((temps) => edgeTopologyOf(shape.wrapped as unknown as Occ, temps));
    } catch (e) {
      throw explain("edgeTopology", e, "body edges");
    }
  }

  faceNormal(body: Body, index: number, at: Vec3): Vec3 | null {
    refuseIfTrapped("faceNormal");
    const shape = brep(body, "faceNormal");
    try {
      const faces = shape.faces;
      try {
        const face = faces[index];
        return face ? faceNormalNear(face.wrapped as unknown as Occ, at) : null;
      } finally {
        free(...faces);
      }
    } catch (e) {
      throw explain("faceNormal", e, `face ${index}`);
    }
  }

  edgeCurve(body: Body, at: Vec3): EdgeCurve | null {
    refuseIfTrapped("edgeCurve");
    const shape = brep(body, "edgeCurve");
    try {
      return readAndFree(new EdgeFinder().containsPoint([...at]).find(shape as never) as unknown as ReplicadEdge[], (found) => (found[0] ? curveOf(found[0]) : null));
    } catch (e) {
      throw explain("edgeCurve", e, `edge at ${JSON.stringify(at)}`);
    }
  }

  edgePieces(body: Body, at: Vec3): SpacePiece[] | null {
    refuseIfTrapped("edgePieces");
    const shape = brep(body, "edgePieces");
    try {
      return readAndFree(new EdgeFinder().containsPoint([...at]).find(shape as never) as unknown as ReplicadEdge[], (found) => (found[0] ? piecesOf(found[0]) : null));
    } catch (e) {
      throw explain("edgePieces", e, `edge at ${JSON.stringify(at)}`);
    }
  }

  edgesAt(body: Body, at: Vec3): EdgeAt[] {
    refuseIfTrapped("edgesAt");
    const shape = brep(body, "edgesAt");
    try {
      return readAndFree(new EdgeFinder().containsPoint([...at]).find(shape as never) as unknown as ReplicadEdge[], (found) =>
        found.map((e) => {
          const t = [0, 1, 0.5].find((t) => dist3(tuple(e.pointAt(t)), at) <= 1e-6);
          // A curve has no direction in a cusp.
          const dir = t === undefined ? null : tuple(e.tangentAt(t));
          return { mid: tuple(e.pointAt(0.5)), curve: curveOf(e), pieces: piecesOf(e), ends: t === 0 || t === 1, ...(dir && len3(dir) > 1e-9 ? { dir: unit(dir) } : {}) };
        }),
      );
    } catch (e) {
      throw explain("edgesAt", e, `edges at ${JSON.stringify(at)}`);
    }
  }

  edgeEnds(body: Body): EdgeEnds[] {
    refuseIfTrapped("edgeEnds");
    const shape = brep(body, "edgeEnds");
    try {
      return withTemps((temps) =>
        uniqueEdges(shape.wrapped as unknown as Occ, temps).flatMap((x): EdgeEnds[] => {
          // The tip of a cone or the pole of a sphere is an edge without a curve.
          const edge = occ().TopoDS.Edge(x);
          temps.push(edge);
          if (occ().BRep_Tool.Degenerated(edge)) return [];
          const e = cast(x as never) as unknown as ReplicadEdge;
          const dir = (t: number) => unit(tuple(e.tangentAt(t)));
          return [{ mid: tuple(e.pointAt(0.5)), start: tuple(e.pointAt(0)), startDir: dir(0), end: tuple(e.pointAt(1)), endDir: dir(1) }];
        }),
      );
    } catch (e) {
      throw explain("edgeEnds", e, "the body's edges");
    }
  }

  faceNearest(body: Body, index: number, at: Vec3): { readonly at: Vec3; readonly normal: Vec3 } | null {
    refuseIfTrapped("faceNearest");
    const shape = brep(body, "faceNearest");
    const temps: Occ[] = [];
    try {
      const faces = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
      temps.push(...faces);
      const face = faces[index], near = face && nearestOn(face, at);
      return near ? { at: near, normal: faceNormalNear(face, near) } : null;
    } catch (e) {
      throw explain("faceNearest", e, `face ${index}`);
    } finally {
      for (const t of temps.reverse()) t.delete();
    }
  }

  smoothFaces(body: Body, index: number): number[] {
    refuseIfTrapped("smoothFaces");
    const shape = brep(body, "smoothFaces");
    try {
      return smoothChain(shape, [], [index]);
    } catch (e) {
      throw explain("smoothFaces", e, `face ${index}`);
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
      return readAndFree(shape.faces, (faces) => faces.map((f) => surfaceOf(f)));
    } catch (e) {
      throw explain("faceSurfaces", e, "body faces");
    }
  }

  faceDescriptors(body: Body): FaceDescriptor[] {
    refuseIfTrapped("faceDescriptors");
    const shape = brep(body, "faceDescriptors");
    try {
      return readAndFree(shape.faces, (faces) => faces.map((f) => descriptorOf(f)));
    } catch (e) {
      throw explain("faceDescriptors", e, "body faces");
    }
  }

  facesAt(body: Body, at: Vec3, within?: number): number[] {
    refuseIfTrapped("facesAt");
    const shape = brep(body, "facesAt");
    try {
      let tolerance = within;
      if (tolerance === undefined) {
        // Upstream Body::size: the bounding box's diagonal, 1 for an empty or broken box.
        const [min, max] = shape.boundingBox.bounds;
        const diagonal = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
        tolerance = Math.max((Number.isFinite(diagonal) && diagonal > 0 ? diagonal : 1) * 1e-4, 1e-5);
      }
      const found = new FaceFinder().near([...at], tolerance).find(shape as never) as unknown as ReplicadFace[];
      return readAndFree(found, () => readAndFree(shape.faces, (faces) => faces.flatMap((f, k) => (found.some((g) => g.isSame(f as never)) ? [k] : []))));
    } catch (e) {
      throw explain("facesAt", e, `faces at ${JSON.stringify(at)}`);
    }
  }

  holds(body: Body, at: Vec3): boolean {
    if (this.facesAt(body, at, 1e-5).length) return true;
    const solids = explore(brep(body, "holds").wrapped as unknown as Occ, "TopAbs_SOLID");
    try {
      return insideAny(solids, at);
    } catch (e) {
      throw explain("holds", e, `a point at ${JSON.stringify(at)}`);
    } finally {
      freeAll(solids);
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
        solid = solid ? mergedBoolean("fuse", solid, piece, ["wrap", "the wrapped profiles do not make a valid solid", summary]) : piece;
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

  sweepPath(section: SweepSection, path: SpacePath, orientation: SweepOrientation, twist = 0, asSaved = false): { body: Body; topology: Topology } {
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
    const wallRole = wallNames(section);
    const turn = this.twistOf(section, pieces, orientation, twist, summary);
    // Round corners: OCCT's own mitres where they are right, so that a sweep keeps the faces it had, else upstream's way.
    const round = turn || asSaved ? null : mitredPath(pieces, orientation, frame, loops);
    if (typeof round === "string") throw new KernelFailure("sweep", round, summary);
    const swept: RoledBody[] = [];
    try {
      // In a twisted sweep a circle about the path is swept without the twist, but square to the path as the twisted loops
      // are: OCCT's sweep toward a direction leans the section where the path runs partly along it, and narrows it.
      const plain = turn && typeof orientation === "object" ? "perpendicular" : orientation;
      const plainLoop = (loop: ProfileLoop): RoledBody => {
        const byKernel = (transition: SweepTransition) => this.sweepLoop(loop, world, n, pieces, closed, plain, frame, wallRole, summary, transition);
        // At a corner into an arc OCCT's mitre crosses itself; without one a section that does not turn with the path is
        // carried round as it is, and so is a saved sweep's.
        return round ? byKernel("BRepBuilderAPI_RightCorner") : mitredOrTransformed(byKernel);
      };
      const holds = round !== null && mitresHold(round, section.outer);
      if (!round || holds) {
        try {
          for (const loop of loops) swept.push(turn && turn !== "round" && !turnsOntoItself(pieces, turn.frame, loop) ? this.twistLoop(loop, turn, summary) : plainLoop(loop));
        } catch (e) {
          if (!round || !(e instanceof KernelFailure) || trapped) throw e;
          free(...swept.map((s) => (s.body as ReplicadBody).shape));
          swept.length = 0;
        }
      }
      if (round && !swept.length) swept.push(this.mitredSolid(loops, round, holds, wallRole, summary));
      let made: RoledBody = swept[0]!;
      if (swept.length > 1) {
        const cut = this.boolean("cut", swept[0]!, swept.slice(1));
        if (!cut.body || cut.pieces !== 1) {
          freeAfterFailure(cut.body ? (cut.body as ReplicadBody).shape : null);
          throw new KernelFailure("sweep", "the section's holes do not leave one solid: a hole reaches the outline", summary);
        }
        if (turn && turn !== "round" && !holesCutOut(swept.map((s) => (s.body as ReplicadBody).shape), (cut.body as ReplicadBody).shape)) {
          freeAfterFailure((cut.body as ReplicadBody).shape);
          throw new KernelFailure("sweep", "the kernel could not cut the section's holes from the twisted sweep; change the twist or a hole a little", summary);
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

  /** A sweep's twist, checked: the motion of the section along the path, the section's frame at the path's start, and the
   *  role of each wall. Null without a twist (or one no point of the section would show), "round" where every loop is a
   *  circle about the path, which it turns onto itself. */
  private twistOf(section: SweepSection, pieces: readonly SpacePiece[], orientation: SweepOrientation, twist: number, summary: string): SweepTwist | "round" | null {
    if (twist === 0) return null;
    if (!(Math.abs(twist) <= MAX_TWIST_DEG)) throw new KernelFailure("sweep", `the sweep twist must be within four turns (${MAX_TWIST_DEG} deg)`, `${twist} deg`);
    const refuse = (error: string): never => { throw new KernelFailure("sweep", error, `${summary}, twisted ${twist} deg`); };
    const loops = [section.outer, ...section.holes], start = pieceStart(pieces[0]!);
    const middle = outlineMiddle(section.outer);
    const frame = atPathStart(pieces, orientation, section.frame, add(add(section.frame.origin, section.frame.xDir, middle[0]), section.frame.yDir, middle[1]));
    if (typeof frame === "string") return refuse(frame);
    const reach = sectionReach(loops, frame, start);
    if ((reach * Math.abs(twist) * Math.PI) / 180 < LEAST_TWIST_MM) return null;
    // Every loop a circle about the path: the twist changes nothing.
    const round = loops.every((l) => turnsOntoItself(pieces, frame, l));
    const motion = twistMotion(pieces, round && typeof orientation === "object" ? "perpendicular" : orientation, twist, reach);
    if (typeof motion === "string") return refuse(motion);
    const crosses = twistCrosses(motion, frame, section.outer);
    if (crosses) return refuse(crosses);
    if (round) return "round";
    return { motion, frame, roles: this.twistRoles(section, pieces, orientation, motion, frame) };
  }

  /** The role of each wall of a twisted sweep, by loop, then piece of the path, then section curve: the one the same wall
   *  has without the twist, so that a twist put on, changed or taken off renames no face. A curve that sweeps one wall
   *  gives it its own; several (a path of several pieces, a spline) take the names of the plain sweep's nearest. Where the
   *  plain sweep has one face over several pieces of the path (the flat sides round a bend in their plane), the twisted one
   *  has a face for each: the nearest keeps the name, and the others get numbers of their own along the path. */
  private twistRoles(section: SweepSection, pieces: readonly SpacePiece[], orientation: SweepOrientation, motion: TwistMotion, frame: Frame): Map<ProfileLoop, string[]> {
    const wallRole = wallNames(section);
    const loops = [section.outer, ...section.holes].map((loop) => {
      const made = twistedLoop(motion, frame, loop);
      return { loop, walls: typeof made === "string" ? [] : made.walls.map((w) => ({ base: wallRole(w.curve.curveId), center: w.center, role: "" })) };
    });
    const all = loops.flatMap((l) => l.walls), groups = new Map<string, typeof all>();
    for (const w of all) groups.set(w.base, [...(groups.get(w.base) ?? []), w]);
    if ([...groups.values()].some((g) => g.length > 1)) {
      // The plain sweep numbers its walls by its faces' centres, down to rounding where they tie: asked, not guessed.
      let plain: Topology | null = null;
      try {
        const made = this.sweepPath(section, { pieces }, orientation);
        plain = made.topology;
        free((made.body as ReplicadBody).shape);
      } catch (e) {
        // A trap leaves the module's heap in doubt: nothing more is built on it.
        if (!(e instanceof KernelFailure) || trapped) throw e;
      }
      for (const [base, group] of groups) {
        const faces = (plain?.faces ?? []).filter((f) => f.role === base || (f.role.startsWith(`${base}#`) && /^\d+$/.test(f.role.slice(base.length + 1))));
        // The nearest pairs first, along the path where two are as near: a wall the plain sweep has too is its own face's.
        const pairs = group.flatMap((w) => faces.map((f) => ({ w, f, far: Math.round(dist(f.center, w.center) * 1e5) }))).sort((a, b) => a.far - b.far), used = new Set<string>();
        for (const { w, f } of pairs) if (w.role === "" && !used.has(f.role)) used.add(w.role = f.role);
        let next = 1;
        for (const w of group) while (w.role === "") {
          const name = next === 1 ? base : `${base}#${next}`;
          if (!used.has(name)) used.add(w.role = name);
          next++;
        }
      }
    } else for (const w of all) w.role = w.base;
    return new Map(loops.map((l) => [l.loop, l.walls.map((w) => w.role)]));
  }

  /** One loop of a twisted sweep's section as a solid (sweepPath), its faces' roles in face order. */
  private twistLoop(loop: ProfileLoop, turn: SweepTwist, summary: string): RoledBody {
    const made = twistedLoop(turn.motion, turn.frame, loop), names = turn.roles.get(loop)!;
    if (typeof made === "string") throw new KernelFailure("sweep", made, summary);
    const { shape, roles } = sewnSolid("sweep", summary, { volume: made.volume, within: TWIST_VOLUME * made.volume, measure: (s) => volumeProperties(s).volume }, (o, keep, addFace) => {
      made.walls.forEach((w, i) => addFace(motionFace(o, "sweep", { role: names[i]!, poles: w.poles, curve: w.curve, motion: w.motion }, keep), names[i]!));
      if (!turn.motion.closed) for (const role of ["start", "end"] as const) addFace(movedCap(o, "sweep", loop, (p) => made.at(p, role), turn.frame.normal, role, summary, keep), role);
    });
    return { body: { __brand: "Body", shape } as ReplicadBody, faceRoles: roles };
  }

  screwSweep(section: ProfileLoop, frame: Frame, axis: { readonly origin: Vec3; readonly direction: Vec3 }, pitch: number, turns: number): { body: Body; topology: Topology } {
    refuseIfTrapped("coil");
    const summary = `a ${section.segments.length}-piece section, pitch ${pitch} mm, ${turns} turns`;
    const numbers = [...frame.origin, ...frame.xDir, ...frame.yDir, ...frame.normal, ...axis.origin, ...axis.direction, pitch, pitch * turns, ...section.segments.flatMap(segmentCoords)];
    if (!section.segments.length) throw new KernelFailure("coil", "the section needs at least one piece", summary);
    if (!numbers.every(Number.isFinite) || numbers.some((x) => Math.abs(x) > MODELLING_RANGE_MM)) throw new KernelFailure("coil", `the section, the axis and the height must be finite and within ±${MODELLING_RANGE_MM} mm`, summary);
    if (!(turns > 0 && turns <= MAX_SCREW_TURNS)) throw new KernelFailure("coil", `the turns must be more than 0 and at most ${MAX_SCREW_TURNS}`, summary);
    const tiny = section.segments.find((s) => (s.kind === "circle" ? s.r : segmentLength(s)) < MIN_LENGTH_MM);
    if (tiny) throw new KernelFailure("coil", `piece ${tiny.curveId} is shorter than ${MIN_LENGTH_MM} mm`, summary);
    const f = screwFrame(axis.origin, axis.direction);
    if (!f) throw new KernelFailure("coil", "the axis has no direction", summary);
    const place = (p: Vec2): Vec3 => add(add(frame.origin, frame.xDir, p[0]), frame.yDir, p[1]);
    const curves = sectionCurves(section);
    const checked = screwCheck(f, sectionPolygon(curves), place, frame.normal, pitch, turns);
    if ("error" in checked) throw new KernelFailure("coil", checked.error, summary);
    const { shape, roles } = sewnSolid("coil", summary, { volume: checked.volume, within: 0.01 * checked.volume, measure: (s) => measureShapeVolumeProperties(s).volume }, (o, keep, add1) => {
      for (const w of screwWalls(f, curves, place, pitch, turns)) add1(motionFace(o, "coil", { role: w.role, poles: w.poles, curve: w.curve, motion: w.motion }, keep), w.role);
      for (const [role, t] of [["start", 0], ["end", turns * 2 * Math.PI]] as const) {
        add1(movedCap(o, "coil", section, (p) => screwPoint(f, toScrew(f, place(p)), pitch, t), frame.normal, role, summary, keep), role);
      }
    });
    try {
      return { body: { __brand: "Body", shape } as ReplicadBody, topology: roledTopology(shape, roles) };
    } catch (e) {
      freeAfterFailure(shape);
      throw explain("coil", e, summary);
    }
  }

  /** A section, its outline first in `loops`, swept round the corners of a path as upstream does (smlib_sweeps.rs
   *  cornered): each run on its own, its holes cut, on past its corners and cut back to the planes that halve them, and the
   *  runs joined; where hollow runs pass through each other, their walls stay. A part of a mitre's plane that no other run
   *  covers is the face `mitre`. `apart`: the runs meet nowhere but at their corners (mitresHold). `seamAt`: the side of the
   *  turn a circle's seam runs along. */
  private mitredSolid(loops: readonly ProfileLoop[], path: MitredPath, apart: boolean, wallRole: (curveId: string) => string, summary: string, seamAt: "inside" | "outside" = "inside"): RoledBody {
    const made: RoledBody[] = [];
    const drop = (b: RoledBody) => void (made.splice(made.indexOf(b), 1), free((b.body as ReplicadBody).shape));
    /** A boolean of the parts, which it takes, its faces by the roles they had: numbered only once the sweep is whole. */
    const combined = (kind: "fuse" | "cut", target: RoledBody, tools: readonly RoledBody[]): RoledBody => {
      const given = (b: RoledBody) => ({ shape: (b.body as ReplicadBody).shape, roles: b.faceRoles });
      const { shape, roles } = runBoolean(kind, [given(target)], tools.map(given), true, apart && kind === "fuse");
      made.push({ body: { __brand: "Body", shape } as ReplicadBody, faceRoles: roles.map((r, i) => r ?? `face:${i}`) });
      const result = made.at(-1)!;
      for (const b of [target, ...tools]) drop(b);
      return result;
    };
    const keep = (b: RoledBody): RoledBody => (made.push(b), b);
    const unjoined = new KernelFailure("sweep", "the kernel could not join the sweep's parts at the corners of its path; make the profile narrower or the path's lines longer, or change either a little", summary);
    try {
      const runs = path.runs.map((run, i) => {
        const cuts = [path.mitres[i]!, path.mitres[i + 1]!].map((m, k) => m && mitreCut(run, m, k ? "end" : "start", loops[0]!));
        const first = run.pieces[0]!, last = run.pieces.at(-1)!, [before, after] = cuts.map((c) => c?.lead ?? 0) as [number, number];
        const from = pieceStart(first), to = pieceEnd(last), start = add(from, pieceTangent(first, 0), -before), end = add(to, pieceTangent(last, 1), after);
        const id = first.curveId;
        // Lines on one line run on as one; past anything else, also lines that bend too little for a corner, the lead is a
        // line of its own.
        const along = unit(sub(to, from)), straight = run.pieces.every((p) => p.kind === "line" && Math.hypot(...cross(sub(pieceEnd(p), from), along)) < EPS);
        const pieces: SpacePiece[] = straight ? [{ kind: "line", from: start, to: end, curveId: id }]
          : [...(before ? [{ kind: "line" as const, from: start, to: from, curveId: id }] : []), ...run.pieces, ...(after ? [{ kind: "line" as const, from: to, to: end, curveId: id }] : [])];
        const pose = run.poses[0]!, at: Frame = { ...pose, origin: add(pose.origin, pieceTangent(first, 0), -before) };
        const world = (p: Vec2): [number, number, number] => add(add(at.origin, at.xDir, p[0]), at.yDir, p[1]) as [number, number, number];
        // A tube's seam runs along the inside of the turn, where the mitres leave least of it: elsewhere OCCT fails to join
        // tubes that pass through each other, or not, as the path happens to lie in space. Only where the parts will not join
        // so does it run along the outside: a round section a degree or so off square, at a corner of a few degrees into an arc.
        const inside = path.mitres[i] ? cross(path.mitres[i]!.axis, pieceTangent(first, 0)) : cross(path.mitres[i + 1]!.axis, pieceTangent(last, 1)), there = path.mitres[i] ? pose : run.poses.at(-1)!;
        const side = seamAt === "inside" ? 1 : -1, seam = unit(add(scale3(pose.xDir, side * dot(inside, there.xDir)), pose.yDir, side * dot(inside, there.yDir)));
        // Only an open path's two ends are caps; every other end of a run lies in what its mitre cuts away.
        const caps = { start: i === 0 && !path.closed, end: i === path.runs.length - 1 && !path.closed };
        const swept = loops.map((loop) => {
          const bySweep = (transition: SweepTransition) => this.sweepLoop(loop, world, unit(at.normal), pieces, false, "perpendicular", at, wallRole, summary, transition, seam);
          let solid: RoledBody;
          try {
            solid = bySweep("BRepBuilderAPI_RightCorner");
          } catch (e) {
            // Lines that bend by less than a corner's turn: OCCT's mitres of them cross, and the section goes on as it is.
            if (!(e instanceof KernelFailure) || trapped || pieces.length < 2) throw e;
            solid = bySweep("BRepBuilderAPI_Transformed");
          }
          return keep({ ...solid, faceRoles: solid.faceRoles.map((r) => ((r === "start" || r === "end") && !caps[r] ? "mitre" : r)) });
        });
        let part = swept.length > 1 ? combined("cut", swept[0]!, swept.slice(1)) : swept[0]!;
        for (const cut of cuts) {
          if (!cut) continue;
          const box = this.primitive({ kind: "box", size: [...cut.size] }, cut.frame);
          part = combined("cut", part, [keep({ body: box.body, faceRoles: box.topology.faces.map(() => "mitre") })]);
          if (!solidCount((part.body as ReplicadBody).shape.wrapped)) throw new KernelFailure("sweep", `the corners of the path leave nothing of the sweep along its line at (${from.map((x) => Number(x.toFixed(3))).join(", ")}): the profile lies too far inside the turn; draw it nearer to the path, or that part of the path longer`, summary);
        }
        return part;
      });
      const whole = runs.length > 1 ? combined("fuse", runs[0]!, runs.slice(1)) : runs[0]!, shape = (whole.body as ReplicadBody).shape;
      if (solidCount(shape.wrapped) !== 1 || !validShape(shape)) throw unjoined;
      return whole;
    } catch (e) {
      freeAfterFailure(...made.map((b) => (b.body as ReplicadBody).shape));
      if (trapped || !(e === unjoined || (e instanceof KernelFailure && e.operation === "boolean"))) throw e;
      if (seamAt === "inside" && loops.some((l) => l.segments[0]!.kind === "circle")) return this.mitredSolid(loops, path, apart, wallRole, summary, "outside");
      throw unjoined;
    }
  }

  /** One loop of a section swept along the path into a solid (sweepPath), its faces' roles in face order. `seam`: the unit
   *  direction from a circle's middle to where it starts. */
  private sweepLoop(loop: ProfileLoop, world: (p: Vec2) => [number, number, number], normal: Vec3, pieces: readonly SpacePiece[], closed: boolean, orientation: SweepOrientation, frame: Frame, wallRole: (curveId: string) => string, summary: string, transition: SweepTransition = "BRepBuilderAPI_RightCorner", seam: Vec3 | null = null): RoledBody {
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
      const round = loop.segments[0]!;
      profile = seam && round.kind === "circle" ? assembleWire([spaceEdge({ kind: "arc", center: world(round.center), x: seam, y: cross(normal, seam), radius: round.r, start: 0, end: 360, curveId: round.curveId })]) : loopWire(loop, world, normal);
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
      // Upstream's corners are mitres: the walls run on to the plane that halves the corner (transformed only where
      // OCCT's mitre fails).
      builder.SetTransitionMode(o.BRepBuilderAPI_TransitionMode[transition]);
      builder.Add(profile.wrapped, false, false);
      builder.Build();
      if (!builder.IsDone()) throw new KernelFailure("sweep", "the kernel could not sweep the section along the path", summary);
      if (!builder.MakeSolid()) throw new KernelFailure("sweep", "the sweep does not close into a solid", summary);
      const shape = cast(builder.Shape() as never) as unknown as Shape3D;
      if (solidCount(shape.wrapped) !== 1 || !validShape(shape)) {
        free(shape);
        // OCCT's mitres (RightCorner) break down for a section slanted to the path along a path of several corners: said
        // apart from a real crossing. Only a sweep toward a direction ends here, the others go to mitredSolid.
        const slanted = orientation !== "parallel" && pieces.length > 2 && Math.abs(dot(pieceTangent(pieces[0]!, 0), normal)) < 1 - 1e-9;
        throw new KernelFailure("sweep", slanted ? "the kernel could not mitre the corners of this path for a section drawn slanted to it; draw the section square to the path where it starts, or let it turn with the path (orientation perpendicular)" : "the sweep crosses itself: the path bends tighter than the section is wide, or runs across itself", summary);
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

  primitive(solid: PrimitiveSolid, frame: Frame): { body: Body; topology: Topology } {
    refuseIfTrapped(solid.kind);
    const sizes = solid.kind === "box" ? solid.size : solid.kind === "cylinder" ? [solid.radius, solid.height] : solid.kind === "sphere" ? [solid.radius] : [solid.major, solid.minor];
    const summary = `${solid.kind} ${sizes.join(" × ")}`;
    if (![...sizes, ...frame.origin].every((x) => Number.isFinite(x) && Math.abs(x) <= MODELLING_RANGE_MM)) throw new KernelFailure(solid.kind, `the sizes and the place must be finite and within ±${MODELLING_RANGE_MM} mm`, summary);
    if (!sizes.every((x) => x >= MIN_SOLID_MM)) throw new KernelFailure(solid.kind, `each size must be at least ${MIN_SOLID_MM} mm`, summary);
    if (solid.kind === "torus" && !clearsAxis(solid.major, solid.minor)) throw new KernelFailure("torus", "major must be more than minor: a tube that reaches the axis crosses itself", summary);
    const o = getOC() as unknown as OcPrimitives;
    const temps: { delete(): void }[] = [];
    const keep = <T extends { delete(): void }>(x: T): T => (temps.push(x), x);
    let shape: Shape3D | null = null;
    try {
      const axes = keep(new o.gp_Ax2(keep(new o.gp_Pnt(...frame.origin)), keep(new o.gp_Dir(...frame.normal)), keep(new o.gp_Dir(...frame.xDir))));
      const maker = keep(
        solid.kind === "box" ? new o.BRepPrimAPI_MakeBox(axes, ...solid.size)
        : solid.kind === "cylinder" ? new o.BRepPrimAPI_MakeCylinder(axes, solid.radius, solid.height)
        : solid.kind === "sphere" ? new o.BRepPrimAPI_MakeSphere(axes, solid.radius)
        : new o.BRepPrimAPI_MakeTorus(axes, solid.major, solid.minor),
      );
      // cast makes a handle of its own: the one Shape() returns is freed here (as in prismOf).
      shape = cast(keep(maker.Shape() as { delete(): void }) as never) as unknown as Shape3D;
      if (solidCount(shape.wrapped) !== 1 || !validShape(shape)) throw new KernelFailure(solid.kind, "the kernel did not build a valid solid", summary);
      return { body: { __brand: "Body", shape } as ReplicadBody, topology: primitiveTopology(shape, solid, frame) };
    } catch (e) {
      latchTrap(e); // before the frees: never on a trapped instance
      freeAfterFailure(shape);
      if (e instanceof KernelFailure) throw e;
      throw explain(solid.kind, e, summary);
    } finally {
      freeAfterFailure(...temps.reverse());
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

  revolveProfiles(profiles: readonly Profile[], frame: Frame, axis: PlanarAxis, span: RevolveSpan): { body: Body; topology: Topology } {
    refuseIfTrapped("revolveProfiles");
    const segments = profiles.flatMap((p) => [p.outer, ...p.holes]).flatMap((l) => l.segments);
    const summary = `${profiles.length} profile(s), ${segments.length} curves, ${spanText(span)}`;
    if (!profiles.length) throw new KernelFailure("revolve", "no profile to revolve", summary);
    const turn = revolveTurn(segments, frame, axis, span, summary, () => profileCentre(profiles[0]!), "the profile crosses the revolve axis");
    const temps: Occ[] = [];
    let out: Shape3D | null = null;
    try {
      const o = occ();
      const world = (q: Vec2): [number, number, number] => add(add(frame.origin, frame.xDir, q[0]), frame.yDir, q[1]) as [number, number, number];
      const solids: Occ[] = [];
      for (const p of profiles) {
        const outer = loopWire(p.outer, world, frame.normal);
        const holes = p.holes.map((h) => loopWire(h, world, scale3(frame.normal, -1)));
        const face = makeFace(outer, holes);
        temps.push(face as unknown as Occ, outer as unknown as Occ, ...(holes as unknown as Occ[]));
        solids.push(revolvedShape(face.wrapped as unknown as Occ, turn, temps));
      }
      let shape = solids[0]!;
      if (solids.length > 1) {
        const joined = (a: Shape3D, x: Occ) => mergedBoolean("fuse", a, cast(x as never) as unknown as Shape3D, ["revolve", "the turned profile is not a valid solid", summary]);
        let acc = joined(cast(solids[0] as never) as unknown as Shape3D, solids[1]!);
        for (const x of solids.slice(2)) {
          const next = joined(acc, x);
          free(acc);
          acc = next;
        }
        temps.push(acc as unknown as Occ);
        shape = acc.wrapped as unknown as Occ;
      }
      out = copied(cast(shape as never) as unknown as Shape3D);
      if (solidCount(out.wrapped) === 0 || !validShape(out)) throw new KernelFailure("revolve", "the turned profile is not a valid solid", summary);
      void o;
      const raw = revolvedFaces(out, turn, segments, frame);
      const topology = seamsNamed(out, namedTopology(out, raw));
      const result = { body: { __brand: "Body", shape: out } as ReplicadBody as Body, topology };
      out = null;
      return result;
    } catch (e) {
      freeAfterFailure(out);
      if (e instanceof KernelFailure) throw e;
      throw explain("revolve", e, summary);
    } finally {
      for (const t of temps.reverse()) t.delete();
    }
  }

  revolveSheet(chains: readonly SegmentChain[], frame: Frame, axis: PlanarAxis, span: RevolveSpan, options: { faced: boolean; solid: boolean }): { body: Body; topology: Topology } {
    refuseIfTrapped("revolveSheet");
    const segments = chains.flat();
    const summary = `${chains.length} chain(s), ${segments.length} curves, ${spanText(span)}`;
    if (!chains.length || chains.some((c) => !c.length)) throw new KernelFailure("revolve", "no curves to revolve", summary);
    const tiny = segments.find((x) => sheetCurveLength(x) < MIN_LENGTH_MM);
    if (tiny) throw new KernelFailure("revolve", `curve ${tiny.curveId} is shorter than ${MIN_LENGTH_MM} mm, so it would turn no face`, summary);
    const temps: Occ[] = [];
    let out: Shape3D | null = null;
    try {
      const world = (q: Vec2): [number, number, number] => add(add(frame.origin, frame.xDir, q[0]), frame.yDir, q[1]) as [number, number, number];
      const sheets: Occ[] = [];
      const turns: Turn[] = [];
      for (const chain of chains) {
        // Each chain turns toward the sketch normal from its point farthest from the axis (upstream revolved_sheet).
        const turn = revolveTurn(chain, frame, axis, span, summary, () => farthestFrom(chain, axis), "the curves cross the revolve axis");
        const start = chainStart(chain), end = chainEnd(chain);
        if (Math.hypot(end[0] - start[0], end[1] - start[1]) <= 1e-6 && chain.flatMap((x) => segmentSamples(x)).some((q) => Math.abs(turn.side(q)) < 1e-7)) {
          throw new KernelFailure("revolve", "not supported yet: a closed curve touching the revolve axis", summary);
        }
        const wire = chainWire(chain, world, frame.normal, summary);
        temps.push(wire as unknown as Occ);
        let sheet = revolvedShape(wire.wrapped as unknown as Occ, turn, temps);
        if (options.faced && !facesOut(sheet, turn, chain, frame)) {
          sheet = sheet.Reversed();
          temps.push(sheet);
        }
        sheets.push(sheet);
        turns.push(turn);
      }
      const whole = sheets.length === 1 ? sheets[0]! : compoundOf(sheets, temps);
      out = options.solid ? closedShellsSolid(whole) : copied(cast(whole as never) as unknown as Shape3D);
      const topology = revolvedSheetTopology(out, turns, chains, frame);
      const result = { body: { __brand: "Body", shape: out } as ReplicadBody as Body, topology };
      out = null;
      return result;
    } catch (e) {
      freeAfterFailure(out);
      if (e instanceof KernelFailure) throw e;
      throw explain("revolve", e, summary);
    } finally {
      for (const t of temps.reverse()) t.delete();
    }
  }

  sweepSheet(chains: readonly SegmentChain[], frame: Frame, path: PlanarPath, options: SweepOptions & { faced: boolean; solid: boolean }): { body: Body; topology: Topology } {
    return mitredOrTransformed((transition) => this.sweepSheetWith(chains, frame, path, options, transition));
  }

  private sweepSheetWith(chains: readonly SegmentChain[], frame: Frame, path: PlanarPath, options: SweepOptions & { faced: boolean; solid: boolean }, transition: SweepTransition): { body: Body; topology: Topology } {
    refuseIfTrapped("sweepSheet");
    const segments = chains.flat();
    const summary = `${chains.length} chain(s), ${segments.length} curves, along a ${path.segments.length}-piece path`;
    if (!chains.length || chains.some((c) => !c.length)) throw new KernelFailure("sweep", "no curves to sweep", summary);
    const tiny = segments.find((x) => sheetCurveLength(x) < MIN_LENGTH_MM);
    if (tiny) throw new KernelFailure("sweep", `curve ${tiny.curveId} is shorter than ${MIN_LENGTH_MM} mm, so it would sweep no face`, summary);
    checkSweepInputs(segments, path, options, summary);
    const temps: Occ[] = [];
    let out: Shape3D | null = null;
    try {
      const world = (q: Vec2): [number, number, number] => add(add(frame.origin, frame.xDir, q[0]), frame.yDir, q[1]) as [number, number, number];
      const spine = sweepSpine(path, summary);
      temps.push(spine as unknown as Occ);
      const named: { face: Occ; role: string }[] = [];
      const drawn: Vec3[] = [];
      const sheets: Occ[] = [];
      for (const chain of chains) {
        const wire = chainWire(chain, world, frame.normal, summary);
        temps.push(wire as unknown as Occ);
        const made = pipeSweep(spine.wrapped as unknown as Occ, wire as unknown as ReplicadWireLike, chain, frame, options, false, summary, temps, transition);
        let sheet = made.shape;
        // Upstream faced: each wall faces the curve's direction crossed with the sketch's normal where it starts.
        if (options.faced && !sheetFacesOut(sheet, chain, frame)) {
          sheet = sheet.Reversed();
          temps.push(sheet);
        }
        named.push(...made.faces);
        drawn.push(...made.drawn);
        sheets.push(sheet);
      }
      const whole = sheets.length === 1 ? sheets[0]! : compoundOf(sheets, temps);
      out = options.solid ? closedShellsSolid(whole) : copied(cast(whole as never) as unknown as Shape3D);
      if (!validShape(out)) throw new KernelFailure("sweep", "the sweep crosses itself: the path bends tighter than the curves reach, or runs across itself", summary);
      const topology = sweptSheetTopology(out, rolesByPoint(out, named), drawn, frame, chains);
      const result = { body: { __brand: "Body", shape: out } as ReplicadBody as Body, topology };
      out = null;
      return result;
    } catch (e) {
      freeAfterFailure(out);
      if (e instanceof KernelFailure) throw e;
      throw explain("sweep", e, summary);
    } finally {
      for (const t of temps.reverse()) t.delete();
    }
  }

  loftProfiles(sections: readonly LoftSection[]): { body: Body; topology: Topology; crosses: boolean } {
    refuseIfTrapped("loftProfiles");
    const summary = `${sections.length} sections`;
    const loops = sections.filter((s): s is Extract<LoftSection, { profile: Profile }> => "profile" in s);
    if (sections.length < 2 || loops.length < 1) throw new KernelFailure("loft", "a loft needs two or more sections, one of them a profile", summary);
    const holes = loops[0]!.profile.holes.length;
    if (loops.some((s) => s.profile.holes.length !== holes)) throw new KernelFailure("loft", "every section needs the same number of holes", summary);
    if (holes && loops.length !== sections.length) throw new KernelFailure("loft", "a loft to a point takes sections without holes", summary);
    const temps: Occ[] = [];
    let out: Shape3D | null = null;
    try {
      // Upstream: ruled between two sections, smooth through three or more.
      const ruled = sections.length === 2;
      const through = (pick: (s: Extract<LoftSection, { profile: Profile }>) => ProfileLoop, reversed: boolean): { shape: Occ; mk: Occ; wires: { wire: Occ; loop: ProfileLoop; frame: Frame }[] } => {
        const o = occ();
        const mk = new o.BRepOffsetAPI_ThruSections(true, ruled, 1e-6);
        temps.push(mk);
        const wires: { wire: Occ; loop: ProfileLoop; frame: Frame }[] = [];
        for (const s of sections) {
          if ("point" in s) {
            const v = new o.BRepBuilderAPI_MakeVertex(new o.gp_Pnt(...s.point));
            temps.push(v);
            mk.AddVertex(v.Vertex());
            continue;
          }
          const world = (q: Vec2): [number, number, number] => add(add(s.frame.origin, s.frame.xDir, q[0]), s.frame.yDir, q[1]) as [number, number, number];
          const loop = pick(s);
          const wire = loopWire(loop, world, reversed ? scale3(s.frame.normal, -1) : s.frame.normal);
          temps.push(wire as unknown as Occ);
          wires.push({ wire: wire.wrapped as unknown as Occ, loop, frame: s.frame });
          mk.AddWire(wire.wrapped);
        }
        mk.CheckCompatibility(true);
        const progress = new o.Message_ProgressRange();
        temps.push(progress);
        mk.Build(progress);
        if (!mk.IsDone()) throw new KernelFailure("loft", "the kernel could not loft through the sections", summary);
        const shape = mk.Shape();
        temps.push(shape);
        return { shape, mk, wires };
      };
      const named: { face: Occ; role: string }[] = [];
      const nameFaces = (made: { shape: Occ; mk: Occ; wires: { wire: Occ; loop: ProfileLoop; frame: Frame }[] }, caps: boolean) => {
        const first = made.wires[0]!;
        const mk = made.mk;
        // Each wall by the curve of the first profile section it rises from (the builder's history).
        for (const e of explore(first.wire, "TopAbs_EDGE")) {
          temps.push(e);
          const mid = edgeMidpoint(e);
          const piece = nearestSegment(first.loop.segments, toFrame(first.frame, mid));
          const face = mk.GeneratedFace(e);
          if (face && !face.IsNull()) {
            temps.push(face);
            named.push({ face, role: `side:${piece.curveId}` });
          }
        }
        if (caps) {
          for (const f of explore(made.shape, "TopAbs_FACE")) {
            temps.push(f);
            if (surfaceKind(f) !== "plane") continue;
            const c = faceCentre(f);
            const at = sections.findIndex((s) => "frame" in s && Math.abs(dot(sub(c, s.frame.origin), s.frame.normal)) < 1e-7);
            if (at === 0) named.push({ face: f, role: "start" });
            else if (at === sections.length - 1) named.push({ face: f, role: "end" });
          }
        }
      };
      const outer = through((s) => s.profile.outer, false);
      nameFaces(outer, true);
      let acc = cast(outer.shape as never) as unknown as Shape3D;
      let crosses = !ruled && loftWallsCross(outer.shape, temps);
      for (let k = 0; k < holes; k++) {
        const hole = through((s) => s.profile.holes[k]!, true);
        nameFaces(hole, false);
        crosses ||= !ruled && loftWallsCross(hole.shape, temps);
        const next = mergedBoolean("cut", acc, cast(hole.shape as never) as unknown as Shape3D, ["loft", "the loft twists or crosses itself between the sections", summary]);
        temps.push(next as unknown as Occ);
        acc = next;
      }
      out = copied(acc);
      if (solidCount(out.wrapped) === 0 || !validShape(out)) throw new KernelFailure("loft", "the loft twists or crosses itself between the sections", summary);
      const topology = seamsNamed(out, namedTopology(out, rolesByPoint(out, named)));
      const result = { body: { __brand: "Body", shape: out } as ReplicadBody as Body, topology, crosses };
      out = null;
      return result;
    } catch (e) {
      freeAfterFailure(out);
      if (e instanceof KernelFailure) throw e;
      throw explain("loft", e, summary);
    } finally {
      for (const t of temps.reverse()) t.delete();
    }
  }

  loftSheet(sections: readonly { readonly frame: Frame; readonly chain: SegmentChain }[], options: { faced: boolean; solid: boolean }): { body: Body; topology: Topology } {
    refuseIfTrapped("loftSheet");
    const summary = `${sections.length} sections`;
    if (sections.length < 2) throw new KernelFailure("loft", "a loft needs two or more sections", summary);
    const closed = sections.map((s) => chainClosed(s.chain));
    if (closed.some((c) => c !== closed[0])) throw new KernelFailure("loft", "the sections must be all open or all closed", summary);
    const temps: Occ[] = [];
    let out: Shape3D | null = null;
    try {
      const o = occ();
      const mk = new o.BRepOffsetAPI_ThruSections(false, sections.length === 2, 1e-6);
      temps.push(mk);
      const wires: Occ[] = [];
      for (const s of sections) {
        const world = (q: Vec2): [number, number, number] => add(add(s.frame.origin, s.frame.xDir, q[0]), s.frame.yDir, q[1]) as [number, number, number];
        const wire = chainWire(s.chain, world, s.frame.normal, summary);
        temps.push(wire as unknown as Occ);
        wires.push(wire.wrapped as unknown as Occ);
        mk.AddWire(wire.wrapped);
      }
      mk.CheckCompatibility(true);
      const progress = new o.Message_ProgressRange();
      temps.push(progress);
      mk.Build(progress);
      if (!mk.IsDone()) throw new KernelFailure("loft", "the kernel could not loft through the sections", summary);
      let sheet: Occ = mk.Shape();
      temps.push(sheet);
      const first = sections[0]!;
      if (options.faced && !sheetFacesOut(sheet, first.chain, first.frame)) {
        sheet = sheet.Reversed();
        temps.push(sheet);
      }
      const named: { face: Occ; role: string }[] = [];
      for (const e of explore(wires[0]!, "TopAbs_EDGE")) {
        temps.push(e);
        const piece = nearestSegment(first.chain, toFrame(first.frame, edgeMidpoint(e)));
        const face = mk.GeneratedFace(e);
        if (face && !face.IsNull()) {
          temps.push(face);
          named.push({ face, role: `side:${piece.curveId}` });
        }
      }
      out = options.solid ? closedShellsSolid(sheet) : copied(cast(sheet as never) as unknown as Shape3D);
      const raw = rolesByPoint(out, named);
      const t = namedTopology(out, raw);
      const faceEdges = faceEdgePoints(out);
      // An open edge on the first or last section's plane is the loft's start or end; any other the rim an open
      // section's end draws, or a closed section's seam (namedTopology names a free edge `open:<face>`, a seam
      // `edge:<k>`: both are named here by where they lie).
      const edges = t.edges.map((e) => {
        if (!SHEET_EDGE_TO_NAME.test(e.role)) return e;
        const owner = raw.find((f) => faceEdges[f.index]?.some((x) => dist(x.mid, e.midpoint) < EPS))?.role ?? "loft";
        const on = (s: { frame: Frame }) => Math.abs(dot(sub(e.midpoint, s.frame.origin), s.frame.normal)) < 1e-7;
        if (on(sections[0]!)) return { ...e, role: `${owner}|start` };
        if (on(sections[sections.length - 1]!)) return { ...e, role: `${owner}|end` };
        return { ...e, role: closed[0] ? `seam:${owner}` : `${owner}|rim` };
      });
      numberDuplicateRoles(edges, byMidpoint);
      const topology = { ...t, edges: edges.sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0)).map((e, index) => ({ ...e, index })) };
      const result = { body: { __brand: "Body", shape: out } as ReplicadBody as Body, topology };
      out = null;
      return result;
    } catch (e) {
      freeAfterFailure(out);
      if (e instanceof KernelFailure) throw e;
      throw explain("loft", e, summary);
    } finally {
      for (const t of temps.reverse()) t.delete();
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

  sectionRegions(body: Body, plane: { readonly origin: Vec3; readonly normal: Vec3 }): SectionRegion[] {
    refuseIfTrapped("sectionRegions");
    const shape = brep(body, "sectionRegions");
    const normal = unit(plane.normal);
    try {
      // On a flat face the boolean below would find the face or miss it by a rounding: the plane is moved onto it.
      const near = this.faceSurfaces(body).flatMap((f) => (f.kind === "plane" && Math.abs(Math.abs(dot(f.normal, normal)) - 1) < 1e-12 ? [dot(sub(f.origin, plane.origin), normal)] : [])).filter((d) => Math.abs(d) <= MIN_LENGTH_MM);
      const origin = add(plane.origin, normal, near.length ? near.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)) : 0);
      const o = getOC() as unknown as OcBoolean;
      return withTemps((temps) => {
        const cutter = trimCutter({ kind: "plane", origin: footOf(shape, origin, normal), normal }, shape, temps, "a section plane", "sectionRegions");
        const args = new o.NCollection_List_TopoDS_Shape(), tools = new o.NCollection_List_TopoDS_Shape(), builder = new o.BRepAlgoAPI_Common();
        temps.push(args as unknown as Occ, tools as unknown as Occ, builder as unknown as Occ);
        args.Append(cutter), tools.Append(shape.wrapped);
        builder.SetArguments(args), builder.SetTools(tools);
        builder.SetRunParallel(false); // the WASM module runs one thread
        builder.Build();
        if (builder.HasErrors()) throw new Error("the plane and the body did not intersect (OCCT reported errors)");
        // Where the plane lies on a face beside more material, the two parts of the cut are one region.
        builder.SimplifyResult(true, true, 1e-9);
        const made = castOwned(builder.Shape());
        temps.push(made as unknown as Occ);
        return readAndFree(made.faces, (faces) => faces.map(regionOf).sort((a, b) => b.area_mm2 - a.area_mm2));
      });
    } catch (e) {
      throw explain("sectionRegions", e, `plane through ${JSON.stringify(plane.origin)}`);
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
    const copies: OcctShape[] = [];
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
  readonly length: number;
  readonly isClosed: boolean;
  readonly startPoint: { x: number; y: number; z: number };
  readonly endPoint: { x: number; y: number; z: number };
  pointAt(t: number): { x: number; y: number; z: number };
  tangentAt(t: number): { x: number; y: number; z: number };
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
  return (e.geomType === "BSPLINE_CURVE" && namedCurve(splinePoints(e))) || { kind: "other", type: e.geomType, points: Array.from({ length: OTHER_SAMPLES + 1 }, (_, i) => at(i / OTHER_SAMPLES)) };
}

/** An edge's exact pieces (edgePieces): a line, circle or arc as curveOf reads it, so an edge is one thing to every reader,
 *  and any other curve as the Bézier pieces of its B-spline between the edge's ends. */
function piecesOf(e: ReplicadEdge): SpacePiece[] {
  const c = curveOf(e), curveId = "edge";
  if (c.kind === "line") return [{ kind: "line", from: c.a, to: c.b, curveId }];
  if (c.kind === "circle" || c.kind === "arc") {
    const from = c.kind === "arc" ? c.a : tuple(e.pointAt(0)), radius = dist(from, c.center), x = unit(sub(from, c.center)), y = cross(c.normal, x);
    const to = c.kind === "arc" ? sub(c.b, c.center) : null;
    const end = to ? (((Math.atan2(dot(to, y), dot(to, x)) * 180) / Math.PI) + 360) % 360 : 360;
    return [{ kind: "arc", center: c.center, x, y, radius, start: 0, end, curveId }];
  }
  return withTemps((temps) => {
    const o = getOC() as unknown as OcSplineCurve;
    const keep = <T>(x: T): T => (temps.push(x as Occ), x);
    const edge = keep(occ().TopoDS.Edge((e as unknown as { wrapped: Occ }).wrapped));
    const { returnValue: curve, First, Last } = o.BRep_Tool.Curve(edge, 0, 0);
    keep(curve);
    const s = keep(o.GeomConvert.CurveToBSplineCurve(keep(new o.Geom_TrimmedCurve(curve, First, Last))));
    if (s.IsPeriodic()) s.SetNotPeriodic();
    // Every knot inside as often as the degree: each span's poles are then a Bézier piece's own points.
    const degree = s.Degree(), spans = s.NbKnots() - 1;
    s.IncreaseMultiplicity(1, spans + 1, degree);
    const pole = (i: number): Vec3 => readAndFree([s.Pole(i)], ([p]) => [p!.X(), p!.Y(), p!.Z()]);
    return Array.from({ length: spans }, (_, k): SpacePiece => {
      const own = Array.from({ length: degree + 1 }, (_, i) => k * degree + i + 1);
      return { kind: "bezier", points: own.map(pole), ...(s.IsRational() ? { weights: own.map((i) => s.Weight(i)) } : {}), curveId };
    });
  });
}

/** The OCCT classes piecesOf reads a curve with. */
interface OcSplineCurve {
  BRep_Tool: { Curve(edge: unknown, first: number, last: number): { returnValue: unknown; First: number; Last: number } };
  Geom_TrimmedCurve: new (curve: unknown, from: number, to: number) => unknown;
  GeomConvert: {
    CurveToBSplineCurve(curve: unknown): {
      IsPeriodic(): boolean; SetNotPeriodic(): void; Degree(): number; NbKnots(): number; IncreaseMultiplicity(from: number, to: number, m: number): void;
      Pole(i: number): { X(): number; Y(): number; Z(): number; delete(): void }; IsRational(): boolean; Weight(i: number): number;
    };
  };
}

/** Points along a B-spline edge, the way it runs: four times its degree in every span between its knots, which is more
 *  than a piece of that degree can have on a line or a circle without running along it. */
function splinePoints(e: ReplicadEdge): Vec3[] {
  const o = getOC() as unknown as OcSplineEdge;
  const adaptor = new o.BRepAdaptor_Curve((e as unknown as { wrapped: unknown }).wrapped);
  try {
    const s = adaptor.BSpline(), first = adaptor.FirstParameter(), last = adaptor.LastParameter();
    try {
      // A periodic spline's edge can run past its last knot.
      const knots = Array.from({ length: s.NbKnots() }, (_, i) => s.Knot(i + 1)), period = knots[knots.length - 1]! - knots[0]!;
      const least = 1e-9 * (last - first), inner = [-period, 0, period].flatMap((d) => knots.map((k) => k + d)).filter((k) => k > first + least && k < last - least).sort((a, b) => a - b);
      const stops = [first, ...inner.filter((k, i) => i === 0 || k - inner[i - 1]! > least), last];
      const n = 4 * s.Degree(), points: Vec3[] = [];
      const add1 = (u: number) => { const p = adaptor.Value(u); points.push([p.X(), p.Y(), p.Z()]); p.delete(); };
      for (let i = 0; i + 1 < stops.length; i++) for (let k = 0; k < n; k++) add1(stops[i]! + ((stops[i + 1]! - stops[i]!) * k) / n);
      add1(last);
      const from = tuple(e.pointAt(0)), on = tuple(e.pointAt(0.01));
      return dot(sub(on, from), sub(points[1]!, points[0]!)) < 0 ? points.reverse() : points;
    } finally {
      s.delete();
    }
  } finally {
    adaptor.delete();
  }
}

/** The OCCT classes splinePoints reads. */
interface OcSplineEdge {
  BRepAdaptor_Curve: new (edge: unknown) => {
    BSpline(): { NbKnots(): number; Knot(i: number): number; Degree(): number; delete(): void };
    FirstParameter(): number; LastParameter(): number;
    Value(u: number): { X(): number; Y(): number; Z(): number; delete(): void };
    delete(): void;
  };
}

/** How near the points of a spline have to lie to a line or a circle to be one: the caps of a coil and of a twisted sweep
 *  are sewn to their walls within this, and keep the walls' splines as their edges. */
const NAMED_CURVE_MM = 1e-6;

/** The line, circle or arc a spline runs along, by points in order along it, or null. */
function namedCurve(points: readonly Vec3[]): EdgeCurve | null {
  const a = points[0]!, b = points[points.length - 1]!, along = unit(sub(b, a)), closed = dist(a, b) < NAMED_CURVE_MM;
  if (!closed && points.every((p, i) => { const q = sub(p, a); return dist(q, scale3(along, dot(q, along))) < NAMED_CURVE_MM && (i === 0 || dot(sub(p, points[i - 1]!), along) > 0); })) return { kind: "line", a, b };
  const third = Math.floor(points.length / 3), p = points[third]!, q = points[2 * third]!;
  if (!(Math.hypot(...cross(sub(p, a), sub(q, a))) > 0)) return null;
  const center = circumcenter(a, p, q), r = dist(center, a), x = unit(sub(a, center)), normal = unit(cross(sub(p, a), sub(q, p))), y = cross(normal, x);
  if (!(r <= MODELLING_RANGE_MM)) return null;
  let turned = 0;
  for (let i = 1; i < points.length; i++) {
    const v = sub(points[i]!, center);
    if (Math.abs(dot(v, normal)) > NAMED_CURVE_MM || Math.abs(Math.hypot(...v) - r) > NAMED_CURVE_MM) return null;
    const angle = Math.atan2(dot(v, y), dot(v, x)), next = angle < -1e-9 || (closed && i === points.length - 1) ? angle + 2 * Math.PI : angle;
    if (!(next > turned)) return null;
    turned = next;
  }
  if (closed) return { kind: "circle", center, normal, r };
  return { kind: "arc", center, normal, a, b, mid: add(add(center, x, r * Math.cos(turned / 2)), y, r * Math.sin(turned / 2)) };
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
    FirstUParameter(): number;
    LastUParameter(): number;
    FirstVParameter(): number;
    LastVParameter(): number;
    Value(u: number, v: number): OcXYZ;
    delete(): void;
  };
}
type SurfaceAdaptor = InstanceType<OcSurface["BRepAdaptor_Surface"]>;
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
    Sphere(): { Position(): OcAxes; Radius(): number; delete(): void };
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
  if (type === "cone" || type === "torus") {
    const adaptor = new (getOC() as unknown as OcSurface).BRepAdaptor_Surface(f.wrapped, false);
    return readAndFree([adaptor], () => {
      // The circles at two places along a cone (its reference radius is the one at 0), or outermost and on top of a
      // torus's tube, where its radius is the major one.
      const [first, along] = [circleAt(adaptor, 0), circleAt(adaptor, type === "cone" ? 10 : Math.PI / 2)];
      return { type, area, radius: type === "cone" ? first.radius : along.radius, axis: { origin: first.center, direction: unit(sub(along.center, first.center)) } };
    });
  }
  const o = getOC() as unknown as OcRevolution;
  const adaptor = new o.BRepAdaptor_Surface(f.wrapped, true);
  return readAndFree([adaptor], () => {
    const surface = type === "cylinder" ? adaptor.Cylinder() : adaptor.Sphere();
    const pos = surface.Position();
    const loc = pos.Location(), dir = pos.Direction();
    return readAndFree<{ delete(): void }, FaceDescriptor>([loc, dir, pos, surface], () => {
      const radius = surface.Radius();
      const origin: Vec3 = [loc.X(), loc.Y(), loc.Z()];
      return type === "sphere" ? { type, area, radius } : { type, area, radius, axis: { origin, direction: unit([dir.X(), dir.Y(), dir.Z()]) } };
    });
  });
}

/** The circle a surface round an axis has at `v`: its centre, on the axis, its radius, and the way from the centre to where its
 *  turn starts. Read from three points a third of a turn apart: the kernel's build has no cone or torus to ask, and a cut can turn the place its turn starts at. */
function circleAt(adaptor: SurfaceAdaptor, v: number): { center: Vec3; radius: number; arm: Vec3 } {
  const from = adaptor.FirstUParameter();
  const [a, b, c] = [0, 1, 2].map((k) => surfacePoint(adaptor, from + (k * 2 * Math.PI) / 3, v)) as [Vec3, Vec3, Vec3];
  const center: Vec3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
  return { center, radius: dist(a, center), arm: sub(a, center) };
}

function surfacePoint(adaptor: SurfaceAdaptor, u: number, v: number): Vec3 {
  const p = adaptor.Value(u, v);
  return readAndFree([p], () => [p.X(), p.Y(), p.Z()]);
}

/** What tells the surface `f` is cut from (FaceSurface): two faces on one surface have the same, and a surface that only
 *  touches another has others. Read at places that hang on the surface alone (its own range, not the face's). */
function surfaceMarks(f: ReplicadFace, type: string): { marks: Vec3[]; sizes: number[] } {
  const o = getOC() as unknown as OcSurface;
  const adaptor = new o.BRepAdaptor_Surface(f.wrapped, false);
  return readAndFree([adaptor], () => {
    // A sphere's equator (its centre), a cone's circles at two heights, a torus's outer circle and one off its plane. A
    // cone's second circle can lie past its tip (a small chamfer): its radius is negative then, so the two still tell which
    // way the cone opens. Where the first circle is the tip itself, the face tells which side of it counts.
    const heights = type === "SPHERE" ? [0] : type === "CONE" ? [0, 10] : type === "TORUS" ? [0, 1] : null;
    if (heights) {
      const circles = heights.map((v) => circleAt(adaptor, v));
      const [first, second] = circles;
      const past = type === "CONE" && (first!.radius > 1e-7 ? dot(first!.arm, second!.arm) < 0 : adaptor.FirstVParameter() + adaptor.LastVParameter() < 0);
      return { marks: circles.map((c) => c.center), sizes: circles.map((c, i) => (i === 1 && past ? -c.radius : c.radius)) };
    }
    // A direction without an end (an extruded curve's length) is read from its own zero, in mm.
    const at = (t: number, first: number, last: number) => (Math.abs(first) < 1e50 && Math.abs(last) < 1e50 ? first + (last - first) * t : t * 10);
    const places = [[0.1, 0.3], [0.45, 0.8], [0.7, 0.15], [0.9, 0.6]] as const;
    return { marks: places.map(([s, t]) => surfacePoint(adaptor, at(s, adaptor.FirstUParameter(), adaptor.LastUParameter()), at(t, adaptor.FirstVParameter(), adaptor.LastVParameter()))), sizes: [] };
  });
}

/** A face's surface (FaceSurface): a plane by its centre and outward normal, a cylinder by its axis, radius and side, the
 *  reach of the face along the axis (the face's own v range: a cylinder's v runs along its axis from its location) and
 *  round it (upstream emboss.rs wall_angles: the angles of the face's ends about the angle of its middle), and whether it
 *  is a rectangle in angle and height (rectangular_wall). */
function surfaceOf(f: ReplicadFace): FaceSurface {
  const type = f.geomType;
  if (type === "PLANE") return { kind: "plane", origin: tuple(f.center), normal: unit(tuple(f.normalAt())) };
  if (type !== "CYLINDRE") return { kind: "other", type, ...surfaceMarks(f, type) };
  const o = getOC() as unknown as OcSurface;
  const adaptor = new o.BRepAdaptor_Surface(f.wrapped, true);
  return readAndFree([adaptor], () => {
    const cyl = adaptor.Cylinder();
    const pos = cyl.Position();
    const loc = pos.Location(), dir = pos.Direction(), xd = pos.XDirection();
    return readAndFree<{ delete(): void }, FaceSurface>([loc, dir, xd, pos, cyl], () => {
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
    });
  });
}

/** Whether a cylinder's face is a rectangle in angle and height (upstream emboss.rs rectangular_wall): one loop of two
 *  circles round the axis (its rims) and two lines along it, or of its two rims and its seam (a face all the way round). */
function wallBoundary(f: ReplicadFace): { rectangular: boolean; holes: Vec3[][] } {
  // outerWire and innerWires delete the face they are asked of: each is asked of its own copy.
  const outer = (f.clone() as ReplicadFace).outerWire();
  const inner = (f.clone() as ReplicadFace).innerWires();
  return readAndFree([outer, ...inner], () => {
    const types = readAndFree(outer.edges, (edges) => edges.map((e) => e.geomType));
    const circles = types.filter((t) => t === "CIRCLE").length, lines = types.filter((t) => t === "LINE").length;
    const rectangular = circles === 2 && (lines === 2 || lines === 1) && circles + lines === types.length;
    // Each hole as points along its edges: 16 along each, both ends included.
    const holes = inner.map((w) => readAndFree(w.edges, (es) => es.flatMap((e) => Array.from({ length: 17 }, (_, i) => tuple(e.pointAt(i / 16))))));
    return { rectangular, holes };
  });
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
      if (!builder.AddDone()) throw new KernelFailure("extrude", TAPER_CLOSES + TAPER_HINT, `taper ${deg}°`);
    }
    const progress = new o.Message_ProgressRange();
    try {
      builder.Build(progress);
    } finally {
      progress.delete();
    }
    if (!builder.IsDone()) throw new KernelFailure("extrude", TAPER_CLOSES + TAPER_HINT, `taper ${deg}°`);
    return cast(builder.ModifiedShape(prism.wrapped) as never) as unknown as Shape3D;
  } finally {
    free(...faces);
    builder.delete();
    pln.delete?.();
    pnt.delete?.();
    dir.delete?.();
  }
}

/** GeometryKernel.draftFaces (OCCT BRepOffsetAPI_DraftAngle, as `drafted`): positive leans each face in along its pull,
 *  OCCT's own sense. */
function draftedFaces(shape: Shape3D, topology: Topology, tilted: readonly { readonly index: number; readonly pull: Vec3 }[], neutral: { readonly origin: Vec3; readonly normal: Vec3 }, degrees: number): { body: Body; topology: Topology } {
  const CLOSES = "the draft is too steep for the wall: its sides would meet, or run past an edge between them; use a smaller angle or a thicker wall";
  const o = getOC() as unknown as OcDraft, summary = `${tilted.length} faces by ${degrees}°`;
  try {
    return withTemps((temps) => {
      const keep = <T>(x: T): T => (temps.push(x as Occ), x);
      const pln = keep(new o.gp_Pln(keep(new o.gp_Pnt(...neutral.origin)), keep(new o.gp_Dir(...neutral.normal))));
      const builder = keep(new o.BRepOffsetAPI_DraftAngle(shape.wrapped));
      const faces = shape.faces;
      temps.push(...(faces as unknown as Occ[]));
      for (const { index, pull } of tilted) {
        builder.Add(faces[index]!.wrapped, keep(new o.gp_Dir(...pull)), (degrees * Math.PI) / 180, pln, true);
        if (!builder.AddDone()) throw new KernelFailure("draft", CLOSES, summary);
      }
      builder.Build(keep(new o.Message_ProgressRange()));
      if (!builder.IsDone()) throw new KernelFailure("draft", CLOSES, summary);
      const out = cast(builder.ModifiedShape(shape.wrapped) as never) as unknown as Shape3D;
      if (solidCount(out.wrapped) !== solidCount(shape.wrapped) || !validShape(out)) throw new KernelFailure("draft", CLOSES, summary);
      // Each face took the place of one before it: it is found through the builder, whatever order OCCT lists them in.
      const roleOf = new Map(faces.map((f, k) => [(cast(builder.ModifiedShape(f.wrapped) as never) as unknown as { hashCode: number }).hashCode, topology.faces.find((x) => x.index === k)?.role]));
      const raw = out.faces.map((f, index): RawFace => ({ index, role: roleOf.get(f.hashCode) ?? `face:${index}`, center: tuple(f.center), normal: tuple(f.normalAt()) }));
      return { body: { __brand: "Body", shape: out } as ReplicadBody, topology: namedTopology(out, raw) };
    });
  } catch (e) {
    if (e instanceof KernelFailure) throw e;
    // OCCT's draft fails without a word of why when a face leans past its neighbour (Standard_NoSuchObject).
    throw new KernelFailure("draft", `${CLOSES} (${explain("draft", e, summary).detail})`, summary);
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
function validShape(shape: { readonly wrapped: unknown }): boolean {
  const check = new (getOC() as unknown as OcBoolean).BRepCheck_Analyzer(shape.wrapped, true);
  return withTemps((temps) => {
    temps.push(check as unknown as Occ);
    return check.IsValid();
  });
}

/** Most turns one helical sweep makes: a face per section piece and turn, and what a boolean on it costs, grow with them. */
export const MAX_SCREW_TURNS = 200;
/** How far apart the edges of a helical sweep's walls and caps may lie to be sewn: ten times the motion's own error on a
 *  section 50 mm off the axis. */
const SCREW_SEW_MM = 1e-5;

/** The least a twist moves a point of the section for it to count (mm): the kernel's own tolerance. */
const LEAST_TWIST_MM = 1e-7;
/** How far a twisted sweep's volume may be from its section's area carried along the path, as a share of it. */
const TWIST_VOLUME = 1e-5;

/** A sweep's twist as the kernel builds it (twistOf). */
interface SweepTwist {
  readonly motion: TwistMotion;
  readonly frame: Frame;
  /** The roles of each loop's walls, in the order twistedLoop lists them. */
  readonly roles: ReadonlyMap<ProfileLoop, readonly string[]>;
}

/** The middle of a loop's outline: the mean of points along it. */
function outlineMiddle(loop: ProfileLoop): Vec2 {
  const at = loop.segments.flatMap((s) => segmentSamples(s));
  return [at.reduce((m, p) => m + p[0], 0) / at.length, at.reduce((m, p) => m + p[1], 0) / at.length];
}

/** Whether a sweep with its holes cut out has the volume that leaves, `whole` first of `parts` and the holes after it. */
function holesCutOut(parts: readonly Shape3D[], made: Shape3D): boolean {
  const [whole, ...holes] = parts.map((s) => volumeProperties(s).volume) as [number, ...number[]];
  return Math.abs(volumeProperties(made).volume - (whole - holes.reduce((a, b) => a + b, 0))) <= TWIST_VOLUME * whole;
}

/** The OCCT classes a helical sweep builds with, beside the sewing's. */
interface OcScrew {
  NCollection_Array2_gp_Pnt: new (r0: number, r1: number, c0: number, c1: number) => { SetValue(r: number, c: number, v: unknown): void; delete(): void };
  NCollection_Array2_double: new (r0: number, r1: number, c0: number, c1: number) => { SetValue(r: number, c: number, v: number): void; delete(): void };
  NCollection_Array1_double: OcSpline["NCollection_Array1_double"];
  NCollection_Array1_int: OcSpline["NCollection_Array1_int"];
  gp_Pnt: OcSpline["gp_Pnt"];
  Geom_BSplineSurface: new (...args: unknown[]) => { delete?: () => void };
  BRepBuilderAPI_Sewing: new (tol: number, o1: boolean, o2: boolean, o3: boolean, o4: boolean) => { Add(s: unknown): void; Perform(p: unknown): void; SewedShape(): unknown; NbFreeEdges(): number; ModifiedSubShape(s: unknown): unknown; delete(): void };
  BRepBuilderAPI_MakeFace: new (of: unknown, tolOrPlane: number | boolean) => { IsDone(): boolean; Face(): unknown; delete(): void };
  BRepBuilderAPI_MakeSolid: new (shell: unknown) => { Solid(): unknown; delete(): void };
  BRepLib: { OrientClosedSolid(s: unknown): boolean };
  Message_ProgressRange: new () => { delete?: () => void };
}

/** What a wall is made of: a section curve carried by a motion, as its control net `poles[i][j]` by section pole and
 *  motion pole. */
interface MotionWall {
  readonly role: string;
  readonly poles: readonly (readonly Vec3[])[];
  readonly curve: SectionCurve;
  readonly motion: { readonly knots: readonly number[]; readonly mults: readonly number[]; readonly degree: number };
}

/** Holds an OCCT object until the shape it goes into is done. */
type Keep = <T extends { delete?: () => void }>(x: T) => T;

/** A wall of a helical or twisted sweep as an OCCT face over its whole B-spline surface. */
function motionFace(o: OcScrew, op: "coil" | "sweep", wall: MotionWall, keep: Keep): unknown {
  const { poles, curve, motion } = wall;
  const list = (a: { SetValue(i: number, v: number): void; delete(): void }, xs: readonly number[]) => (xs.forEach((x, i) => a.SetValue(i + 1, x)), keep(a));
  const rows = poles.length, cols = poles[0]!.length;
  const net = keep(new o.NCollection_Array2_gp_Pnt(1, rows, 1, cols));
  poles.forEach((row, i) =>
    row.forEach((q, j) => {
      const g = new o.gp_Pnt(q[0], q[1], q[2]);
      net.SetValue(i + 1, j + 1, g);
      g.delete();
    }),
  );
  const uk = list(new o.NCollection_Array1_double(1, curve.knots.length), curve.knots), vk = list(new o.NCollection_Array1_double(1, motion.knots.length), motion.knots);
  const um = list(new o.NCollection_Array1_int(1, curve.mults.length), curve.mults), vm = list(new o.NCollection_Array1_int(1, motion.mults.length), motion.mults);
  let surface: { delete?: () => void };
  if (curve.weights) {
    const weights = keep(new o.NCollection_Array2_double(1, rows, 1, cols));
    curve.weights.forEach((w, i) => { for (let j = 0; j < cols; j++) weights.SetValue(i + 1, j + 1, w); });
    surface = new o.Geom_BSplineSurface(net, weights, uk, vk, um, vm, curve.degree, motion.degree, false, false);
  } else surface = new o.Geom_BSplineSurface(net, uk, vk, um, vm, curve.degree, motion.degree, false, false);
  const maker = keep(new o.BRepBuilderAPI_MakeFace(keep(surface), 1e-7));
  if (!maker.IsDone()) throw new KernelFailure(op, `the kernel could not make the wall ${wall.role}`, `${rows} × ${cols} poles`);
  return keep(maker.Face() as { delete?: () => void });
}

/** The flat face over a section loop carried to `at`. */
function movedCap(o: OcScrew, op: "coil" | "sweep", section: ProfileLoop, at: (p: Vec2) => Vec3, normal: Vec3, role: string, summary: string, keep: Keep): unknown {
  const first = section.segments[0]!;
  let wire: ReturnType<typeof assembleWire>;
  if (first.kind === "circle") {
    // Its seam where the wall's is: at the section's x direction.
    const c = at(first.center), px = at([first.center[0] + first.r, first.center[1]]), py = at([first.center[0], first.center[1] + first.r]);
    wire = assembleWire([spaceEdge({ kind: "arc", center: c, x: unit(sub(px, c)), y: unit(sub(py, c)), radius: first.r, start: 0, end: 360, curveId: first.curveId })]);
  } else wire = loopWire(section, (p) => [...at(p)] as [number, number, number], normal);
  try {
    const maker = keep(new o.BRepBuilderAPI_MakeFace(wire.wrapped, true));
    if (!maker.IsDone()) throw new KernelFailure(op, `the kernel could not close the ${role} of the sweep`, summary);
    return keep(maker.Face() as { delete?: () => void });
  } finally {
    free(wire);
  }
}

/** The faces `build` adds, sewn into one solid, and their roles in the solid's face order. A solid that is open, invalid or
 *  off the volume expected of it is refused: OCCT reports none of these itself. */
function sewnSolid(op: "coil" | "sweep", summary: string, expected: { volume: number; within: number; measure: (s: Shape3D) => number }, build: (o: OcScrew, keep: Keep, addFace: (face: unknown, role: string) => void) => void): { shape: Shape3D; roles: string[] } {
  const o = getOC() as unknown as Omit<OcWrap, "BRepBuilderAPI_Sewing"> & OcScrew;
  const temp: { delete?: () => void }[] = [];
  const keep: Keep = (x) => (temp.push(x), x);
  let shape: Shape3D | null = null;
  try {
    const sew = keep(new o.BRepBuilderAPI_Sewing(SCREW_SEW_MM, true, true, true, false));
    const named: { face: unknown; role: string }[] = [];
    build(o, keep, (face, role) => {
      sew.Add(face);
      named.push({ face, role });
    });
    const progress = keep(new o.Message_ProgressRange());
    sew.Perform(progress);
    const sewn = keep(sew.SewedShape() as { delete?: () => void });
    const shells: unknown[] = [];
    const it = keep(new o.TopExp_Explorer(sewn, o.TopAbs_ShapeEnum.TopAbs_SHELL, o.TopAbs_ShapeEnum.TopAbs_SHAPE));
    for (; it.More(); it.Next()) shells.push(keep(it.Current() as { delete?: () => void }));
    if (shells.length !== 1 || sew.NbFreeEdges() > 0) throw new KernelFailure(op, "the walls of the sweep do not close into one solid", summary);
    const maker = keep(new o.BRepBuilderAPI_MakeSolid(keep(o.TopoDS.Shell(shells[0]) as { delete?: () => void })));
    const solid = keep(maker.Solid() as { delete?: () => void });
    o.BRepLib.OrientClosedSolid(solid);
    shape = cast(solid as never) as unknown as Shape3D;
    if (!validShape(shape) || !(Math.abs(expected.measure(shape) - expected.volume) <= expected.within)) throw new KernelFailure(op, "the kernel's sweep is not the solid the section turns", summary);
    const now = named.map(({ face, role }) => ({ face: keep(sew.ModifiedSubShape(face) as OcShape), role }));
    const faces = shape.faces;
    try {
      return { shape, roles: faces.map((g, index) => now.find((n) => n.face.IsSame(g.wrapped))?.role ?? `face:${index}`) };
    } finally {
      free(...faces);
    }
  } catch (e) {
    freeAfterFailure(shape);
    if (e instanceof KernelFailure) throw e;
    throw explain(op, e, summary);
  } finally {
    freeAfterFailure(...temp.reverse());
  }
}

/** A shape's topology from the roles of its faces, in face order. */
function roledTopology(shape: Shape3D, roles: readonly string[]): Topology {
  const faces = shape.faces;
  try {
    return namedTopology(shape, faces.map((f, index) => ({ index, role: roles[index] ?? `face:${index}`, center: tuple(f.center), normal: tuple(f.normalAt()) })));
  } finally {
    free(...faces);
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
  BRepBuilderAPI_TransitionMode: { BRepBuilderAPI_RightCorner: unknown; BRepBuilderAPI_Transformed: unknown };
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

/** Where a face is sampled, in parts of the range of its parameters. */
const FACE_SAMPLES: readonly (readonly [number, number])[] = [[0.5, 0.5], [0.25, 0.25], [0.75, 0.75], [0.25, 0.75], [0.75, 0.25], [0.1, 0.1], [0.9, 0.9], [0.1, 0.9], [0.9, 0.1], [0.5, 0.05], [0.05, 0.5], [0.5, 0.95], [0.95, 0.5]];

/** The point at (u, v), each from 0 to 1, of the range of a face's parameters, or null where that is off the face. */
function pointOnFace(f: ReplicadFace, u: number, v: number): Vec3 | null {
  const p = tuple(f.pointOnSurface(u, v));
  return pointDistance(f.wrapped as unknown as Occ, p) < EPS ? p : null;
}

/** A point verified to lie on face `f`, off its boundary, or null when every fixed UV sample misses (e.g. a narrow planar
 *  annulus). A sample on an edge (the middle of an L-shaped face's range is its inside corner) would name the faces
 *  that meet there too, and is passed over: it must be `clearOf` mm off every edge (default: a part of the face's size). */
function strictInsidePoint(f: ReplicadFace, clearOf?: number): Vec3 | null {
  return firstInside(f, function* () {
    for (const [u, v] of FACE_SAMPLES) yield tuple(f.pointOnSurface(u, v));
  }, clearOf);
}

/** The first of `points` that lies on face `f`, off its boundary: by a share of its size, or by `off`. */
function firstInside(f: ReplicadFace, points: (margin: () => number) => Iterable<Vec3>, off?: number): Vec3 | null {
  const edges: Occ[] = [];
  let margin: number | null = off ?? null;
  const marginOf = () => {
    if (margin === null) {
      const box = f.boundingBox;
      const [a, b] = box.bounds;
      box.delete();
      margin = Math.max(1e-6, dist(tuple(a), tuple(b)) * 1e-4);
    }
    return margin;
  };
  return readAndFree(edges, () => {
    for (const p of points(marginOf)) {
      // A finder run on a face frees it (replicad): it runs on a copy. What it finds is freed here.
      const found = new FaceFinder().containsPoint([...p]).find(f.clone() as never) as unknown[];
      free(...found);
      if (!found.length) continue;
      if (!edges.length) edges.push(...explore(f.wrapped as unknown as Occ, "TopAbs_EDGE"));
      const off = marginOf();
      if (edges.every((e) => pointDistance(e, p) > off)) return p;
    }
    return null;
  });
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

/** A point on a face too thin for strictInsidePoint (a cup's rim, a strip along a thread): its centre where that is on it,
 *  else a step in from the middle of one of its edges, halved until it lands on the face. Null when none does. */
function thinInsidePoint(f: ReplicadFace, off?: number): Vec3 | null {
  const flat = f.geomType === "PLANE";
  const adaptor = new (getOC() as unknown as OcSurface).BRepAdaptor_Surface(f.wrapped, false);
  // A step along a curved face leaves it: its foot on the surface counts.
  const onto = (p: Vec3): Vec3 => {
    if (flat) return p;
    const [u, v] = f.uvCoordinates([...p] as never) as [number, number];
    return surfacePoint(adaptor, u, v);
  };
  return readAndFree([adaptor], () => firstInside(f, function* (margin) {
    yield tuple(f.center);
    const starts = readAndFree(f.edges, (edges) => edges.map((e) => ({ at: tuple(e.pointAt(0.5)), along: tuple(e.tangentAt(0.5)), length: e.length })));
    for (const { at, along, length } of starts.sort((x, y) => y.length - x.length).slice(0, 8)) {
      const inward = unit(cross(tuple(f.normalAt([...at] as never)), along));
      for (let step = length / 2; step > margin(); step /= 2) yield onto(add(at, inward, step)), yield onto(add(at, inward, -step));
    }
  }, off));
}

/** A point on face `f`: the middle of its parameter range, or the first of a few other samples that lies on the face
 *  (the middle of a plate with a hole lies in the hole). A narrow ring, the rim of a shell, is missed by them all, and
 *  its centre lies in the opening or on whatever stands there: the point is then found from its edges. */
function insidePoint(f: ReplicadFace): Vec3 {
  const inside = strictInsidePoint(f);
  if (inside) return inside;
  const center = tuple(f.center), face = f.wrapped as unknown as Occ;
  return pointDistance(face, center) < EPS ? center : (spreadPoints(face, 1)[0] ?? (f.geomType === "PLANE" ? thinInsidePoint(f) : null) ?? center);
}

/** The distinct corner points of a shape: its edges' ends. */
function cornersOf(shape: Shape3D): Vec3[] {
  return withTemps((temps) => {
    const out: Vec3[] = [], found = new PointCells<Vec3>();
    const edges = edgesOf(shape);
    temps.push(...(edges as unknown as Occ[]));
    for (const e of edges) {
      for (const p of [tuple(e.startPoint), tuple(e.endPoint)]) {
        if (found.at(p).length) continue;
        out.push(p);
        found.add(p, p);
      }
    }
    return out;
  });
}

/** Points with a value each, found again by place: `at` gives the values of those within EPS of a point, in the order they
 *  were added. Naming a body's edges and corners compares every one with every face's; a grid of 40 walls has thousands. */
class PointCells<T> {
  /** Much wider than EPS, so a point is nearly always looked up in one cell. */
  private static readonly SIZE = 1e-2;
  private readonly cells = new Map<string, { point: Vec3; value: T; order: number }[]>();
  private count = 0;

  add(point: Vec3, value: T): void {
    const key = point.map((v) => Math.floor(v / PointCells.SIZE)).join();
    const cell = this.cells.get(key), item = { point, value, order: this.count++ };
    if (cell) cell.push(item);
    else this.cells.set(key, [item]);
  }

  at(point: Vec3): T[] {
    const [xs, ys, zs] = point.map((v) => [...new Set([Math.floor((v - EPS) / PointCells.SIZE), Math.floor((v + EPS) / PointCells.SIZE)])]) as [number[], number[], number[]];
    const near = xs.flatMap((x) => ys.flatMap((y) => zs.flatMap((z) => (this.cells.get(`${x},${y},${z}`) ?? []).filter((i) => dist(i.point, point) < EPS))));
    return near.sort((a, b) => a.order - b.order).map((i) => i.value);
  }
}

/** The faces with one of their `points` (per face, in face order) at a point, in face order. */
function facesByPoint(points: readonly (readonly Vec3[])[]): (at: Vec3) => number[] {
  const cells = new PointCells<number>();
  points.forEach((own, face) => own.forEach((p) => cells.add(p, face)));
  return (at) => [...new Set(cells.at(at))];
}

/** Per face of `shape`, in face order, the middle and ends of each of its edges; the face and edge wrappers read are
 *  freed. One pass serves an extrude's edge roles and its corner roles. */
function faceEdgePoints(shape: Shape3D): { mid: Vec3; start: Vec3; end: Vec3 }[][] {
  const faces = shape.faces;
  return withTemps((temps) => {
    temps.push(...(faces as unknown as Occ[]));
    return faces.map((f) => withTemps((own) => {
      const edges = f.edges;
      own.push(...(edges as unknown as Occ[]));
      return edges.map((e) => ({ mid: tuple(e.pointAt(0.5)), start: tuple(e.startPoint), end: tuple(e.endPoint) }));
    }));
  });
}

/** What `read` gives of `xs`, which are freed after it. A trap, while reading or freeing, is latched and ends the build:
 *  nothing is freed or read on a trapped instance (its heap is suspect), and no failure to free hides the trap. */
function readAndFree<T, R>(xs: T[], read: (xs: T[]) => R): R {
  let out: R;
  try {
    out = read(xs);
  } catch (e) {
    latchTrap(e);
    throw e;
  } finally {
    freeAfterFailure(...xs);
  }
  refuseIfTrapped("topology");
  return out;
}

/** An extrude's corners, each named by the roles of the faces that meet there (sorted, joined with `|`); a name two
 *  corners would share is numbered `#2`, `#3`… in position order, as faces are. `faceEnds` holds, per face, its edges'
 *  ends (faceEdgePoints). */
function vertexRoles(shape: Shape3D, faceEnds: readonly (readonly Vec3[])[], roleOf: (face: number) => string, extra?: (p: Vec3) => readonly string[]): VertexInfo[] {
  const facesAt = facesByPoint(faceEnds);
  const raw = cornersOf(shape).map((point): { role: string; of?: string; point: Vec3 } => {
    const owners = [...facesAt(point).map(roleOf), ...(extra?.(point) ?? [])].sort();
    return { role: owners.join("|"), point };
  });
  numberDuplicateRoles(raw, (a, b) => a.point[0] - b.point[0] || a.point[1] - b.point[1] || a.point[2] - b.point[2]);
  return raw.sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0)).map((v, index) => ({ index, ...v }));
}

/** Numbers items sharing a role (`#2`, `#3`…) in `order` order, skipping any `#n` another item already holds (a face
 *  split in an earlier boolean may already carry `#2` when its unnumbered sibling is split again), and notes the role each
 *  had (FaceInfo.of). */
function numberDuplicateRoles<T extends { role: string; of?: string }>(items: readonly T[], order: (a: T, b: T) => number): void {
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
      group[k]!.of = base;
      used.add(role);
    }
  }
}

/** A face before its role is numbered. */
type RawFace = { index: number; role: string; of?: string; center: Vec3; normal: Vec3 };

const byPosition = (a: { readonly center: Vec3 }, b: { readonly center: Vec3 }) => a.center[0] - b.center[0] || a.center[1] - b.center[1] || a.center[2] - b.center[2];

/** numberDuplicateRoles for faces, by where their centres lie unless `order` says otherwise. */
function numberFaces<T extends { role: string; of?: string; readonly center: Vec3 }>(faces: readonly T[], order: (a: T, b: T) => number = byPosition): void {
  numberDuplicateRoles(faces, order);
}

/** A topology from the roles of `shape`'s faces (`raw`, in face order): a role two faces share is numbered `#2`, `#3`…
 *  after the first in position order (two caps, a wall a fuse split, a face a cut left in two pieces); edges are named
 *  `<roleA>|<roleB>` by the two faces that hold them (roles sorted; `open:<face>` for an open edge of one face, `edge:<k>`
 *  for a seam), sorted by role;
 *  corners by the faces that meet there (vertexRoles). `raw`'s roles are numbered in place, in `order` where position
 *  order would not do. */
function namedTopology(shape: Shape3D, raw: RawFace[], order?: (a: RawFace, b: RawFace) => number): Topology {
  numberFaces(raw, order);
  const faces: FaceInfo[] = raw;
  const faceRoles = new Map(faces.map((f) => [f.index, f.role]));
  // Edge roles from the two faces that contain the edge (matched by a point on it).
  const faceEdges = faceEdgePoints(shape);
  const facesAt = facesByPoint(faceEdges.map((es) => es.map((e) => e.mid)));
  const edgesRaw = withTemps((temps) => {
    const edges = edgesOf(shape);
    temps.push(...(edges as unknown as Occ[]));
    return edges.map((e) => tuple(e.pointAt(0.5)));
  });
  // An edge of one face is open (an imported shell's rim: `open:<face>`, a role that survives an amend) or a seam the
  // face meets itself along (`edge:<k>`, as before); the free edges are looked up only when some edge has one face.
  let freeMids: Vec3[] | null = null;
  const isFree = (midpoint: Vec3): boolean => {
    if (!freeMids) {
      const free = freeEdgeShapes(shape.wrapped as unknown as Occ);
      freeMids = free.map(edgeMid);
      freeAll(free);
    }
    return freeMids.some((m) => dist(m, midpoint) < EPS);
  };
  const edges: { index: number; role: string; midpoint: Vec3 }[] = edgesRaw.map((midpoint, k) => {
    const owners = facesAt(midpoint).map((fi) => faceRoles.get(fi)!).sort();
    const role = owners.length === 2 ? `${owners[0]}|${owners[1]}` : owners.length === 1 && isFree(midpoint) ? `open:${owners[0]}` : `edge:${k}`;
    return { index: k, role, midpoint };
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

/** What removes edges that lie inside a face and bound nothing. */
interface OcInternals {
  BRepTools: { RemoveInternals(shape: unknown, force: boolean): void };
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
  SetFuzzyValue(mm: number): void;
  SetToFillHistory(f: boolean): void;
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
    /** The chain an edge is rounded with, from 1; 0 for an edge that was left out. */
    Contour(edge: unknown): unknown;
    NbContours(): number;
    NbEdges(contour: number): number;
    Edge(contour: number, k: number): unknown;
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
  return withTemps((temps) => {
    temps.push(ex as unknown as Occ);
    let n = 0;
    for (; ex.More(); ex.Next()) n++;
    return n;
  });
}

/** The shapes of an OCCT list, read from a copy (the list a builder answers belongs to it). */
function listed(list: OcShapeList): OcShape[] {
  const o = getOC() as unknown as OcBoolean;
  const copy = new o.NCollection_List_TopoDS_Shape(list);
  return withTemps((temps) => {
    temps.push(list as unknown as Occ, copy as unknown as Occ);
    const out: OcShape[] = [];
    while (copy.Size() > 0) {
      out.push(copy.First());
      copy.RemoveFirst();
    }
    return out;
  });
}

/** What a builder made as a body, the builder's own handle of it released: `cast` makes another one, and either keeps the
 *  whole shape in memory. */
function castOwned(made: unknown): Shape3D {
  return withTemps((temps) => {
    temps.push(made as Occ);
    return cast(made as never) as unknown as Shape3D;
  });
}

/** What `read` gives of the faces a boolean of face `f` with face `g` leaves; the handles made are freed. The kernel now and
 *  then changes what it is given, and the faces are the design's: it gets copies, made together, so that what the two faces
 *  share their copies share. */
function faceBoolean<R>(kind: "cut" | "common", f: ReplicadFace, g: ReplicadFace, read: (faces: ReplicadFace[]) => R): R {
  const o = getOC() as unknown as OcBoolean;
  return withTemps((temps) => {
    const both = copyOfShape({ wrapped: compoundOf([f.wrapped, g.wrapped] as unknown as Occ[], temps) } as unknown as Shape3D);
    temps.push(both as unknown as Occ);
    const copies = explore(both.wrapped as unknown as Occ, "TopAbs_FACE");
    const builder = kind === "cut" ? new o.BRepAlgoAPI_Cut() : new o.BRepAlgoAPI_Common();
    const args = new o.NCollection_List_TopoDS_Shape(), tools = new o.NCollection_List_TopoDS_Shape();
    temps.push(...copies, ...([args, tools, builder] as unknown as Occ[]));
    args.Append(copies[0]), tools.Append(copies[1]);
    builder.SetArguments(args), builder.SetTools(tools);
    // The WASM module runs one thread.
    builder.SetRunParallel(false);
    builder.Build();
    if (builder.HasErrors()) throw new Error(`the ${kind} of two faces did not build (OCCT reported errors)`);
    return readAndFree([castOwned(builder.Shape())], ([shape]) => readAndFree(shape!.faces, read));
  });
}

/** How near a curved face a point counts as on it, and how far inside another a point must be to tell the two apart: a
 *  wall a few thousandths of a millimetre wide has no point as far inside as firstInside asks for otherwise. */
const ON_FACE_MM = 2e-7, INSIDE_FACE_MM = 1e-6;

/** What `read` makes of the parts of `f` that lie on `g` (one or more), null when none do or it makes nothing of them. */
function onBoth<R>(f: ReplicadFace, g: ReplicadFace, summary: string, read: (parts: ReplicadFace[]) => R | null): R | null {
  const common = faceBoolean("common", f, g, (faces) => (faces.length ? read(faces) : null));
  // Flat faces are told by that alone. Of two closed faces (a torus's, a cone's) the kernel can miss that parts lie on
  // one another. It still cuts the one along the other's edges, so a part of the cut lies on the other face with all
  // its edges, or off it: an edge clearly off it tells, else a point inside the part.
  if (common !== null || f.geomType === "PLANE" || g.geomType === "PLANE") return common;
  // Two walls apart on one surface, however little.
  const apart = shapeDistance(f.wrapped as unknown as Occ, g.wrapped as unknown as Occ);
  if (apart > ON_FACE_MM && apart < Infinity) return null;
  const offBy = (at: Vec3) => pointDistance(g.wrapped as unknown as Occ, at);
  return faceBoolean("cut", f, g, (faces) => {
    let unsure = false;
    const on = faces.filter((x) => {
      // An edge can run beside its surface by the kernel's tolerance for it, never by this much.
      const edgesOff = readAndFree(x.edges, (edges) => edges.map((e) => offBy(tuple(e.pointAt(0.5)))));
      if (edgesOff.some((d) => d > 0.01 && d < Infinity)) return false;
      const at = strictInsidePoint(x) ?? thinInsidePoint(x) ?? strictInsidePoint(x, INSIDE_FACE_MM) ?? thinInsidePoint(x, INSIDE_FACE_MM);
      const off = at ? offBy(at) : Infinity;
      unsure ||= off === Infinity;
      return off <= ON_FACE_MM;
    });
    const found = on.length ? read(on) : null;
    if (found === null && unsure) throw new KernelFailure("facesShare", "the kernel finds no point inside a part of the face, or not where it lies", summary);
    return found;
  });
}

/** The points of a curved face pointOnAll tries at most, and the spans of either direction it takes, the widest first:
 *  enough for a dozen cuts along the surface's own directions. */
const MAX_FACE_POINTS = 600, MAX_FACE_SPANS = 60;

/** A point inside curved face `f` that lies on a face of each of `on`, or null when none of the points tried does. They lie
 *  between the corners of all these faces in the surface's own parameters, so a part bounded along those is not missed. */
function pointOnAll(f: ReplicadFace, on: readonly (readonly ReplicadFace[])[]): Vec3 | null {
  const turn = 2 * Math.PI, { uMin, uMax, vMin, vMax } = f.UVBounds;
  const us = [uMin, uMax], vs = [vMin, vMax];
  // An angle is found within one turn; the face's own range can start anywhere.
  const add = (to: number[], x: number, lo: number, hi: number, angle: boolean) => {
    for (const y of angle ? [x - turn, x, x + turn] : [x]) if (y > lo && y < hi) to.push(y);
  };
  const analytic = ANALYTIC_SURFACES.includes(f.geomType), torus = f.geomType === "TORUS";
  for (const face of new Set([f, ...on.flat()])) {
    for (const p of readAndFree(face.edges, (edges) => edges.flatMap((e) => [tuple(e.startPoint), tuple(e.pointAt(0.5)), tuple(e.endPoint)]))) {
      const [u, v] = f.uvCoordinates([...p] as never) as [number, number];
      add(us, u, uMin, uMax, analytic), add(vs, v, vMin, vMax, torus);
    }
  }
  const spans = (xs: number[]) => {
    xs.sort((a, b) => a - b);
    return xs.slice(1).map((x, i) => ({ at: xs[i]!, by: x - xs[i]! })).filter((x) => x.by > 1e-6).sort((a, b) => b.by - a.by).slice(0, MAX_FACE_SPANS);
  };
  const across = spans(us), along = spans(vs);
  const cells = across.flatMap((u) => along.map((v) => ({ u, v }))).sort((a, b) => b.u.by * b.v.by - a.u.by * a.v.by).slice(0, MAX_FACE_POINTS);
  const adaptor = new (getOC() as unknown as OcSurface).BRepAdaptor_Surface(f.wrapped, false);
  return readAndFree([adaptor], () => firstInside(f, function* () {
    for (const { u, v } of cells) {
      // Off the middle, where a slanted edge likes to pass.
      const p = surfacePoint(adaptor, u.at + 0.44 * u.by, v.at + 0.56 * v.by);
      if (on.every((faces) => faces.some((g) => pointDistance(g.wrapped as unknown as Occ, p) <= ON_FACE_MM))) yield p;
    }
  }, INSIDE_FACE_MM));
}

/** What `read` answers of face `f` and those of `on`. For a curved face it answers nothing of (null, or a failure), the
 *  kernel's booleans can have missed a part that lies on them all: a point on them shows one, and `at` answers for it. */
function orByPoint<R>(f: ReplicadFace, on: readonly (readonly ReplicadFace[])[], read: () => R | null, at: (p: Vec3) => R): R | null {
  let failed: unknown = null;
  try {
    const found = read();
    if (found !== null || f.geomType === "PLANE") return found;
  } catch (e) {
    latchTrap(e);
    if (trapped || f.geomType === "PLANE") throw e;
    failed = e;
  }
  const p = pointOnAll(f, on);
  if (p) return at(p);
  if (failed) throw failed;
  return null;
}

/** Whether a face has no edge at all. Merging the faces of a ring cut open and joined whole again leaves it so: OCCT makes
 *  no triangles for it, and a later cut of it can answer nothing. */
function edgeless(face: Occ): boolean {
  const o = occ(), edges = new o.TopExp_Explorer(face, o.TopAbs_ShapeEnum.TopAbs_EDGE, o.TopAbs_ShapeEnum.TopAbs_SHAPE);
  return readAndFree([edges], () => !edges.More());
}

/** `shape` with each solid that is one edgeless face made again with its seams, as a new ring has them, its faces in the
 *  same order; null when an edgeless face is one of several of its solid. */
function withSeams(shape: Occ): Shape3D | null {
  const o = occ(), temps: Occ[] = [];
  const keep = (x: Occ): Occ => (temps.push(x), x);
  return readAndFree(temps, () => {
    const solids: Occ[] = [];
    for (const solid of explore(shape, "TopAbs_SOLID").map(keep)) {
      const faces = explore(solid, "TopAbs_FACE").map(keep);
      if (!faces.some(edgeless)) {
        solids.push(solid);
        continue;
      }
      if (faces.length > 1) return null;
      const maker = keep(new o.BRepBuilderAPI_MakeFace(keep(o.BRep_Tool.Surface(keep(o.TopoDS.Face(faces[0]!)))), 1e-7));
      if (!maker.IsDone()) return null;
      const shell = keep(shellOf([keep(maker.Face())]) as unknown as Occ) as unknown as Shape3D;
      solids.push(keep(solidOfShell(shell.wrapped as unknown as Occ)));
    }
    return cast(compoundOf(solids, temps) as never) as unknown as Shape3D;
  });
}

/** Whether a shape has a face of a ring or a ball. Merging a boolean's faces changes such a face now and then in the body it
 *  came from: 2 to 5% of the joins of a ring, which the kernel then took for whole when it was cut, and no other surface's
 *  in 1,000 pairs (measured 2026-12-24). */
function hasRingOrBall(shape: Shape3D): boolean {
  return readAndFree(shape.faces, (faces) => faces.some((f) => f.geomType === "TORUS" || f.geomType === "SPHERE"));
}

/** Merges the faces and edges a built boolean left side by side on one surface into one (`faces`: false for the edges alone),
 *  or refuses its result as `invalid` says. OCCT reports no error for a boolean it could not resolve, and merging the faces
 *  of what it left then reads past an array, which ends the kernel for every later call, or takes minutes and more. */
function mergeBuilt(builder: OcBooleanBuilder, faces: boolean, invalid: ConstructorParameters<typeof KernelFailure>): void {
  const valid = withTemps((temps) => {
    const bare = builder.Shape() as Occ;
    temps.push(bare);
    return validShape({ wrapped: bare });
  });
  if (!valid) throw new KernelFailure(...invalid);
  builder.SimplifyResult(true, faces, UNIFY_ANGLE);
}

/** The boolean of two shapes a feature is made of, as replicad's own `fuse`, `cut` and `intersect` make it, but refused as
 *  `invalid` says where the kernel could not resolve it (mergeBuilt). */
function mergedBoolean(kind: "fuse" | "cut" | "common", a: Shape3D, b: Shape3D, invalid: ConstructorParameters<typeof KernelFailure>): Shape3D {
  const o = getOC() as unknown as OcBoolean;
  return withTemps((temps) => {
    const keep = <T>(x: T): T => (temps.push(x as Occ), x);
    const builder = keep(kind === "fuse" ? new o.BRepAlgoAPI_Fuse() : kind === "cut" ? new o.BRepAlgoAPI_Cut() : new o.BRepAlgoAPI_Common());
    const args = keep(new o.NCollection_List_TopoDS_Shape()), tools = keep(new o.NCollection_List_TopoDS_Shape());
    args.Append(a.wrapped);
    tools.Append(b.wrapped);
    builder.SetArguments(args);
    builder.SetTools(tools);
    builder.SetRunParallel(false);
    builder.Build();
    if (builder.HasErrors()) throw new KernelFailure(...invalid);
    mergeBuilt(builder, true, invalid);
    return castOwned(builder.Shape());
  });
}

/** One OCCT boolean of `args` with `tools`: the result and, for each of its faces, the role of the first operand face
 *  (arguments before tools, in order) it came from, and those of the others merged into it (FaceInfo.also). `merge`: whether
 *  faces side by side on one surface become one. `apart`: whether no two bodies are known to overlap (wrongPlainBoolean). */
function runBoolean(kind: "fuse" | "cut" | "common", args: readonly { shape: Shape3D; roles: readonly string[] }[], tools: readonly { shape: Shape3D; roles: readonly string[] }[], merge = true, apart = false): { shape: Shape3D; roles: (string | null)[]; also: string[][] } {
  const o = getOC() as unknown as OcBoolean;
  const builder = kind === "fuse" ? new o.BRepAlgoAPI_Fuse() : kind === "cut" ? new o.BRepAlgoAPI_Cut() : new o.BRepAlgoAPI_Common();
  const a = new o.NCollection_List_TopoDS_Shape(), t = new o.NCollection_List_TopoDS_Shape();
  // The bodies are the design's, and other steps read them: the kernel gets copies of those it would change.
  const copies = new Map<Shape3D, Shape3D>(), given = (x: Shape3D) => copies.get(x) ?? x;
  return withTemps((temps) => {
    temps.push(...([builder, t, a] as unknown as Occ[]));
    for (const { shape } of [...args, ...tools]) {
      if (copies.has(shape) || !hasRingOrBall(shape)) continue;
      const copy = copyOfShape(shape);
      copies.set(shape, copy), temps.push(copy as unknown as Occ);
    }
    for (const x of args) a.Append(given(x.shape).wrapped);
    for (const x of tools) t.Append(given(x.shape).wrapped);
    builder.SetArguments(a);
    builder.SetTools(t);
    // The WASM module runs one thread.
    builder.SetRunParallel(false);
    const helical = [...args, ...tools].some((x) => hasScrewWall(x.shape));
    if (helical) {
      builder.SetFuzzyValue(SCREW_FUZZY_MM);
      // All of them: the boolean crosses its tools with each other too.
      if (woundAgainst([...args, ...tools].map((x) => windings(x.shape)))) throw new KernelFailure("boolean", WOUND_AGAINST, `a ${kind} with a helical body`);
    }
    builder.Build();
    if (builder.HasErrors()) throw new Error(`the ${kind} did not build (OCCT reported errors)`);
    // Faces a boolean leaves side by side on one surface (a join's flush bottoms) become one; the builder's history
    // follows the merge.
    mergeBuilt(builder, merge, ["boolean", UNRESOLVED, `a ${kind}`]);
    const answer = builder.Shape() as Occ;
    let whole: Shape3D | null = null;
    if (merge) {
      const faces = explore(answer, "TopAbs_FACE");
      if (readAndFree(faces, () => faces.some(edgeless)) && !(whole = withSeams(answer))) {
        temps.push(answer);
        return runBoolean(kind, args, tools, false, apart);
      }
      if (whole) temps.push(whole as unknown as Occ);
    }
    // A helical body's end that is flush with a flat face leaves its edge inside that face, where it bounds nothing, and
    // the body would read as open. Removed in place: the faces stay the builder's own, so its history still finds them.
    if (helical) (o as unknown as OcInternals).BRepTools.RemoveInternals(answer, false);
    const shape = castOwned(answer);
    temps.push(shape as unknown as Occ);
    if (helical) {
      const [a, b] = [args, tools].map((side) => side.map((x) => x.shape)) as [Shape3D[], Shape3D[]];
      // The volume is not enough: see booleanCheck.ts.
      if (saidByVolume(kind, a, b, shape, VOLUME_EXACT) === null || lostMaterial(kind, a, b, shape)) throw new KernelFailure("boolean", LOST_AT_HELIX, `a ${kind} with a helical body`);
    } else if (args.length === 1 && wrongPlainBoolean(kind, args[0]!.shape, tools.map((x) => x.shape), whole ?? shape, apart)) {
      throw new KernelFailure("boolean", WRONG_SOLID, `a ${kind}`);
    }
    const resultFaces = shape.faces;
    temps.push(...(resultFaces as unknown as Occ[]));
    const roles: (string | null)[] = resultFaces.map(() => null), also: string[][] = resultFaces.map(() => []);
    for (const operand of [...args, ...tools]) {
      const faces = given(operand.shape).faces;
      temps.push(...(faces as unknown as Occ[]));
      faces.forEach((f, k) => {
        const role = operand.roles[k] ?? `face:${k}`;
        if (builder.IsDeleted(f.wrapped)) return;
        const made = listed(builder.Modified(f.wrapped));
        // Not modified and not deleted: the face is in the result as it was.
        const images = made.length ? made : [f.wrapped as unknown as OcShape];
        for (const image of images) {
          const at = resultFaces.findIndex((r) => image.IsSame(r.wrapped));
          if (at < 0) continue;
          if (roles[at] === null) roles[at] = role;
          else if (roles[at] !== role && !also[at]!.includes(role)) also[at]!.push(role);
        }
        for (const m of made) m.delete?.();
      });
    }
    keepFrom(temps, whole ?? shape);
    return { shape: whole ?? shape, roles, also };
  });
}

/** The faces of the part of `face` that lies inside a solid ("common") or outside it ("cut"), which the caller frees:
 *  runBoolean without names, which would list every face of the solid for each face asked about. */
function clippedFace(kind: "cut" | "common", face: Occ, solid: Shape3D, helical: boolean): Occ[] {
  return withTemps((temps) => {
    const o = getOC() as unknown as OcBoolean;
    const keep = <T>(x: T): T => (temps.push(x as Occ), x);
    const builder = keep(kind === "cut" ? new o.BRepAlgoAPI_Cut() : new o.BRepAlgoAPI_Common());
    const a = keep(new o.NCollection_List_TopoDS_Shape()), t = keep(new o.NCollection_List_TopoDS_Shape());
    a.Append(face);
    t.Append(solid.wrapped);
    builder.SetArguments(a);
    builder.SetTools(t);
    builder.SetRunParallel(false);
    builder.SetToFillHistory(false);
    if (helical) builder.SetFuzzyValue(SCREW_FUZZY_MM);
    builder.Build();
    if (builder.HasErrors()) throw new Error(`the ${kind} of a face did not build (OCCT reported errors)`);
    return explore(keep(builder.Shape()) as Occ, "TopAbs_FACE");
  });
}

// ---- Ruled surfaces (surfaces plan slice T4; upstream crates/kernel-solidcore/src/surface_ruled.rs) ----

/** The order edges (by their ends) run in along one chain, each edge forward or reversed, open or closed; null when they
 *  do not make one chain (a gap, or three edges at a vertex). */
function edgeChain(ends: readonly (readonly [Vec3, Vec3])[], tol: number): { order: { k: number; forward: boolean }[]; closed: boolean } | null {
  const n = ends.length;
  if (n === 1) return { order: [{ k: 0, forward: true }], closed: dist(ends[0]![0], ends[0]![1]) < tol };
  const meets = (p: Vec3) => ends.reduce((c, e) => c + (dist(e[0], p) < tol ? 1 : 0) + (dist(e[1], p) < tol ? 1 : 0), 0);
  for (const e of ends) if (meets(e[0]) > 2 || meets(e[1]) > 2) return null;
  // An open chain starts at the end no other edge meets.
  let start = { k: 0, forward: true };
  for (const [k, e] of ends.entries()) {
    if (meets(e[0]) === 1) { start = { k, forward: true }; break; }
    if (meets(e[1]) === 1) { start = { k, forward: false }; break; }
  }
  const order = [start];
  const used = new Set([start.k]);
  let at = start.forward ? ends[start.k]![1] : ends[start.k]![0];
  while (used.size < n) {
    const next = ends.findIndex((e, k) => !used.has(k) && (dist(e[0], at) < tol || dist(e[1], at) < tol));
    if (next < 0) return null;
    const forward = dist(ends[next]![0], at) < tol;
    order.push({ k: next, forward });
    used.add(next);
    at = forward ? ends[next]![1] : ends[next]![0];
  }
  const first = order[0]!;
  const begin = first.forward ? ends[first.k]![0] : ends[first.k]![1];
  return { order, closed: dist(at, begin) < tol };
}

/** The unit ruling where the edge runs along `t` (unit, chain direction), the face's normal is `n` and `out` (unit)
 *  points away from the face, square to the edge (upstream Field::ruling). */
function rulingAt(mode: RuledOptions["mode"], flip: boolean, t: Vec3, n: Vec3, out: Vec3, summary: string): Vec3 {
  let dir: Vec3;
  switch (mode.kind) {
    case "normal": dir = n; break;
    case "tangent": dir = out; break;
    case "direction": dir = unit(mode.direction); break;
    case "angle": {
      const r0 = mode.reference ? unit(mode.reference) : n;
      const r = unit(sub(r0, scale3(t, dot(r0, t))));
      if (Math.hypot(...r) < 0.5) throw new KernelFailure("ruled", "the reference direction runs along an edge", summary);
      let w = cross(t, r);
      if (dot(w, add(out, n, 1)) < 0) w = scale3(w, -1);
      dir = add(scale3(r, Math.cos(mode.angle)), w, Math.sin(mode.angle));
      break;
    }
  }
  if (flip) dir = scale3(dir, -1);
  if (Math.hypot(...cross(dir, t)) < 1e-6) throw new KernelFailure("ruled", "the strip would run along an edge: pick another direction", summary);
  return dir;
}


/** Where two lines (a point and a direction each) meet, or null when they are parallel or pass apart by more than `tol`. */
function lineMeet(a: Vec3, da: Vec3, b: Vec3, db: Vec3, tol: number): Vec3 | null {
  const w = sub(a, b);
  const aa = dot(da, da), bb = dot(db, db), ab = dot(da, db), aw = dot(da, w), bw = dot(db, w);
  const den = aa * bb - ab * ab;
  if (den < 1e-12 * aa * bb) return null;
  const s = (ab * bw - bb * aw) / den, u = (aa * bw - ab * aw) / den;
  const p = add(a, da, s), q = add(b, db, u);
  return dist(p, q) <= tol ? scale3(add(p, q, 1), 0.5) : null;
}

function ruledSurface(source: NamedBody, at: readonly Vec3[], options: RuledOptions): { body: Body; topology: Topology } {
  const { shape } = source.body as ReplicadBody;
  const d = options.distance;
  const summary = `${at.length} edges, distance ${d}, ${options.mode.kind}${options.flip ? ", flipped" : ""}`;
  if (!(Number.isFinite(d) && d > 0 && d < 1e6)) throw new KernelFailure("ruled", "the distance must be positive and finite", summary);
  if (!at.length) throw new KernelFailure("ruled", "pick the edges of a chain", summary);
  if (options.mode.kind === "angle" && !(Number.isFinite(options.mode.angle) && Math.abs(options.mode.angle) <= 2 * Math.PI)) throw new KernelFailure("ruled", "the angle must be finite, a full turn at most", summary);
  const temps: Occ[] = [];
  const wrappers: unknown[] = [];
  let out: Shape3D | null = null;
  try {
    const o = occ();
    const size = bodySize(shape);
    const tol = Math.max(1e-6, size * 1e-6);
    const faces = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
    temps.push(...faces);
    const faceW = faces.map((f) => cast(f as never) as unknown as ReplicadFace);
    wrappers.push(...faceW);
    const faceEdges = faces.map((f) => explore(f, "TopAbs_EDGE"));
    for (const es of faceEdges) temps.push(...es);
    const faceEdgeMids = faceEdges.map((es) => es.map(edgeMid));
    // Each picked edge, the faces beside it.
    const picked = at.map((p) => {
      let edge: Occ | null = null;
      const beside: number[] = [];
      faceEdgeMids.forEach((mids, k) => {
        const j = mids.findIndex((m) => dist(m, p) <= tol);
        if (j < 0) return;
        const e = faceEdges[k]![j]!;
        if (edge && !edge.IsSame(e)) return;
        edge ??= e;
        if (!beside.includes(k)) beside.push(k);
      });
      if (!edge) throw new KernelFailure("ruled", `no edge of the body at ${pointWord(p)}`, summary);
      const w = cast(edge as never) as unknown as ReplicadEdge;
      wrappers.push(w);
      return { edge: edge as Occ, beside, w, at: p };
    });
    for (let i = 0; i < picked.length; i++) for (let j = 0; j < i; j++) if (picked[i]!.edge.IsSame(picked[j]!.edge)) throw new KernelFailure("ruled", `the edge at ${pointWord(at[i]!)} is picked twice`, summary);
    const chain = edgeChain(picked.map((p) => [tuple(p.w.startPoint), tuple(p.w.endPoint)] as const), Math.max(tol, 1e-5));
    if (!chain) throw new KernelFailure("ruled", "the edges do not make one chain: pick edges that meet end to end", summary);
    const n = chain.order.length;
    const roleOf = (p: Vec3) => source.topology.edges.find((e) => dist(e.midpoint, p) <= Math.max(tol, 1e-5))?.role ?? "edge";
    const normal = (k: number, p: Vec3): Vec3 => {
      const v = faceW[k]!.normalAt([...p] as [number, number, number]);
      const r = unit(tuple(v));
      free(v);
      return r;
    };
    // Along each chain edge in the chain's direction: its point and unit tangent at u (0…1).
    const strips = chain.order.map(({ k, forward }) => {
      const p = picked[k]!;
      const s = (u: number) => (forward ? u : 1 - u);
      return {
        ...p,
        forward,
        point: (u: number) => { const v = p.w.pointAt(s(u)); const r = tuple(v); free(v); return r; },
        tangent: (u: number) => { const v = p.w.tangentAt(s(u)); const r = scale3(unit(tuple(v)), forward ? 1 : -1); free(v); return r; },
      };
    });
    // The face each edge takes its directions from (upstream planned): the picked face where it borders the edge; with
    // none beside the chain, the face beside the most edges; carried on to an edge without one from a neighbour across
    // the vertex they share, as the face whose normal there is nearest the neighbour's.
    let chosen: (number | null)[] = strips.map((s) => (options.face !== null && s.beside.includes(options.face) ? options.face : null));
    if (chosen.every((c) => c === null)) {
      const count = new Map<number, number>();
      for (const s of strips) for (const k of s.beside) count.set(k, (count.get(k) ?? 0) + 1);
      chosen = strips.map((s) => s.beside.reduce<number | null>((best, k) => (best === null || (count.get(k) ?? 0) > (count.get(best) ?? 0) || ((count.get(k) ?? 0) === (count.get(best) ?? 0) && k < best) ? k : best), null));
    }
    for (let round = 0; round < n; round++) {
      let changed = false;
      for (let j = 0; j < n; j++) {
        if (chosen[j] !== null) continue;
        const prev = j > 0 ? j - 1 : chain.closed ? n - 1 : -1, next = j + 1 < n ? j + 1 : chain.closed ? 0 : -1;
        for (const [k, u] of [[prev, 0], [next, 1]] as const) {
          if (k < 0 || chosen[k] === null) continue;
          const p = strips[j]!.point(u);
          const want = normal(chosen[k]!, p);
          const best = strips[j]!.beside.reduce<number | null>((b, f) => (b === null || dot(normal(f, p), want) > dot(normal(b, p), want) ? f : b), null);
          if (best !== null) { chosen[j] = best; changed = true; break; }
        }
      }
      if (!changed) break;
    }
    // Each edge's face and the side it lies on: `out` points away from it, square to the edge.
    const eps = Math.max(1e-4, size * 1e-4);
    const sides = strips.map((s, j) => {
      const f = chosen[j];
      if (f === null || f === undefined) throw new KernelFailure("ruled", `the edge at ${pointWord(s.at)} has no face beside it`, summary);
      const p = s.point(0.5), t = s.tangent(0.5), nn = normal(f, p);
      const b = unit(cross(t, nn));
      const inside = pointDistance(faces[f]!, add(p, b, eps)) < eps * 0.5;
      return { face: f, sign: inside ? -1 : 1 };
    });
    const rulingOf = (j: number, u: number): { p: Vec3; r: Vec3; t: Vec3 } => {
      const s = strips[j]!, side = sides[j]!;
      const p = s.point(u), t = s.tangent(u), nn = normal(side.face, p);
      const outDir = scale3(unit(cross(t, nn)), side.sign);
      return { p, r: rulingAt(options.mode, options.flip, t, nn, outDir, summary), t };
    };
    // Each strip sampled: a straight edge with one ruling all along is flat (its far edge a line), an arc whose rulings'
    // ends lie on a circle about its axis is exact (its far edge that circle), any other has a far curve of its own.
    type Plan = { kind: "flat" | "arc" | "free"; samples: { p: Vec3; r: Vec3; t: Vec3 }[]; farStart: Vec3; farEnd: Vec3 };
    const plans: Plan[] = strips.map((s, j) => {
      const line = s.w.geomType === "LINE";
      const count = line ? 2 : 16;
      const samples = Array.from({ length: count + 1 }, (_, i) => rulingOf(j, i / count));
      const r0 = samples[0]!.r;
      const constant = samples.every((x) => dist(unit(x.r), unit(r0)) < 1e-9);
      let kind: Plan["kind"] = line && constant ? "flat" : "free";
      if (s.w.geomType === "CIRCLE") {
        const c = curveOf(s.w as never);
        const center = c.kind === "circle" || c.kind === "arc" ? c.center : null, axis = c.kind === "circle" || c.kind === "arc" ? c.normal : null;
        if (center && axis) {
          const far = samples.map((x) => add(x.p, unit(x.r), d));
          const h = (q: Vec3) => dot(sub(q, center), axis), rad = (q: Vec3) => Math.hypot(...sub(sub(q, center), scale3(axis, h(q))));
          const ok = far.every((q) => Math.abs(h(q) - h(far[0]!)) < tol * 10 && Math.abs(rad(q) - rad(far[0]!)) < tol * 10) && rad(far[0]!) > tol * 10;
          if (ok) kind = "arc";
        }
      }
      const first = samples[0]!, last = samples.at(-1)!;
      return { kind, samples, farStart: add(first.p, unit(first.r), d), farEnd: add(last.p, unit(last.r), d) };
    });
    // Corners: where neighbours' rulings agree they share the side edge; a sharp corner between flat strips is mitred
    // (their far edges extended or cut back to meet).
    const corners = chain.closed ? n : n - 1;
    for (let j = 0; j < (n === 1 ? 0 : corners); j++) {
      const a = plans[j]!, b = plans[(j + 1) % n]!;
      const ra = unit(a.samples.at(-1)!.r), rb = unit(b.samples[0]!.r);
      if (dist(ra, rb) < 1e-7) continue;
      const v = a.samples.at(-1)!.p;
      if (a.kind !== "flat" || b.kind !== "flat") throw new KernelFailure("ruled", `not supported yet: mitring the corner at ${pointWord(v)}, where a curved edge's strip meets another with a different ruling`, summary);
      const meet = lineMeet(a.farEnd, a.samples[0]!.t, b.farStart, b.samples[0]!.t, Math.max(tol * 100, 1e-5));
      if (!meet) throw new KernelFailure("ruled", `the strips' far edges do not meet at the corner at ${pointWord(v)}`, summary);
      a.farEnd = meet;
      b.farStart = meet;
    }
    for (const [j, pl] of plans.entries()) {
      if (pl.kind === "flat" && dot(sub(pl.farEnd, pl.farStart), pl.samples[0]!.t) <= tol) throw new KernelFailure("ruled", `the strip on the edge at ${pointWord(strips[j]!.at)} is cut back to nothing by its corners`, summary);
    }
    // The strips, each on its own, then sewn along the side edges they share.
    const made: (FacePoints & { role: string })[] = [];
    const named: { mid: Vec3; role: string }[] = [];
    const sew = new o.BRepBuilderAPI_Sewing(Math.max(tol, 1e-6) * 10, true, true, true, false);
    temps.push(sew);
    for (const [j, pl] of plans.entries()) {
      const s = strips[j]!;
      const role = `ruled(${roleOf(s.at)})`;
      let faceShape: Occ;
      if (pl.kind === "flat") {
        const p0 = pl.samples[0]!.p, p1 = pl.samples.at(-1)!.p;
        const pts = [p0, p1, pl.farEnd, pl.farStart];
        const sidesOf = pts.map((p, i) => makeLine([...p] as [number, number, number], [...pts[(i + 1) % 4]!] as [number, number, number]));
        const wire = assembleWire(sidesOf);
        wrappers.push(wire);
        const mk = new o.BRepBuilderAPI_MakeFace(wire.wrapped, true);
        temps.push(mk);
        if (!mk.IsDone()) throw new KernelFailure("ruled", `the strip on the edge at ${pointWord(s.at)} is not flat`, summary);
        faceShape = mk.Face();
      } else {
        // In the edge's own direction: the edge itself and its far curve (an arc through the rulings' ends, else a
        // curve fitted through them), ruled.
        const own = pl.samples.map((x) => add(x.p, unit(x.r), d));
        const far = s.forward ? own : [...own].reverse();
        let farEdge: { wrapped: unknown };
        if (pl.kind === "arc" && s.w.isClosed) {
          const c = curveOf(s.w as never) as Extract<EdgeCurve, { kind: "circle" }>;
          const h = dot(sub(far[0]!, c.center), c.normal);
          const center = add(c.center, c.normal, h);
          const fw = rulingCircle(center, c.normal, dist(center, far[0]!), far[0]!, far[Math.floor(far.length / 4)]!);
          farEdge = fw;
        } else if (pl.kind === "arc") farEdge = makeThreePointArc([...far[0]!] as [number, number, number], [...far[Math.floor(far.length / 2)]!] as [number, number, number], [...far.at(-1)!] as [number, number, number]);
        else farEdge = makeBSplineApproximation(far.map((p) => [...p] as [number, number, number]), { tolerance: Math.max(1e-6, d * 1e-7), degMax: 5, degMin: 3, smoothing: null });
        wrappers.push(farEdge);
        const near = o.TopoDS.Edge(s.edge.Oriented(o.TopAbs_Orientation.TopAbs_FORWARD));
        temps.push(near);
        const loft = new o.BRepOffsetAPI_ThruSections(false, true, 1e-6);
        temps.push(loft);
        const w1 = new o.BRepBuilderAPI_MakeWire(near), w2 = new o.BRepBuilderAPI_MakeWire(farEdge.wrapped);
        temps.push(w1, w2);
        const r1 = w1.Wire(), r2 = w2.Wire();
        temps.push(r1, r2);
        loft.AddWire(r1);
        loft.AddWire(r2);
        const range = new o.Message_ProgressRange();
        loft.Build(range);
        range.delete();
        if (!loft.IsDone()) throw new KernelFailure("ruled", `OCCT could not rule the strip on the edge at ${pointWord(s.at)}`, summary);
        faceShape = loft.Shape();
      }
      temps.push(faceShape);
      for (const f of explore(faceShape, "TopAbs_FACE")) {
        temps.push(f);
        made.push({ ...facePoints(f), role });
      }
      named.push({ mid: s.at, role: roleOf(s.at) });
      sew.Add(faceShape);
    }
    const range = new o.Message_ProgressRange();
    sew.Perform(range);
    range.delete();
    const sewn = sew.SewedShape();
    temps.push(sewn);
    if (options.solid) out = closedShellsSolid(sewn);
    else {
      const all = explore(sewn, "TopAbs_FACE");
      temps.push(...all);
      out = shellOf(all);
    }
    if (!validShape(out)) throw new KernelFailure("ruled", "the strips make no valid surface (do they cross?)", summary);
    const topology = carriedTopology(out, made, named, Math.max(tol * 10, 1e-5));
    const result = { body: { __brand: "Body", shape: out } as ReplicadBody, topology };
    out = null;
    return result;
  } catch (e) {
    freeAfterFailure(out);
    if (e instanceof KernelFailure) throw e;
    throw explain("ruled", e, summary);
  } finally {
    free(...wrappers);
    for (const t of temps.reverse()) t.delete();
  }
}

/** A whole circle about `axis` through `start`, running the way `next` (a point a quarter round) says. */
function rulingCircle(center: Vec3, axis: Vec3, r: number, start: Vec3, next: Vec3): ReturnType<typeof makeCircle> {
  const turn = dot(cross(sub(start, center), sub(next, center)), axis) >= 0 ? axis : scale3(axis, -1);
  return makeCircle(r, [...center] as [number, number, number], [...turn] as [number, number, number]);
}

function pointWord(p: Vec3): string {
  return `(${p.map((x) => +x.toPrecision(6)).join(", ")})`;
}

/** As edgeWithFace, but of the faces beside the edge the one whose surface, continued across the edge, heads most
 *  toward `toward` (from the edge's middle, square to the edge in the face's tangent plane, away from the face). */
function edgeBeside(source: NamedBody, at: Vec3, toward: Vec3, temps: Occ[]): ReturnType<typeof edgeWithFace> {
  const first = edgeWithFace(source, at, temps);
  if (!first) return null;
  const { shape } = source.body as ReplicadBody;
  const tol = Math.max(1e-6, bodySize(shape) * 1e-6);
  const faces = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
  temps.push(...faces);
  const e = cast(first.edge as never) as unknown as ReplicadEdge;
  const t = unit(tuple(e.tangentAt(0.5)));
  free(e);
  const eps = Math.max(1e-4, bodySize(shape) * 1e-4);
  let best = first, bestScore = -Infinity;
  for (const [k, face] of faces.entries()) {
    const has = explore(face, "TopAbs_EDGE");
    const holds = has.some((x) => x.IsSame(first.edge));
    freeAll(has);
    if (!holds) continue;
    const f = cast(face as never) as unknown as ReplicadFace;
    const nv = f.normalAt([...first.mid] as [number, number, number]);
    const n = unit(tuple(nv));
    free(nv, f);
    let out = unit(cross(t, n));
    if (pointDistance(face, add(first.mid, out, eps)) < eps * 0.5) out = scale3(out, -1);
    const score = dot(out, unit(sub(toward, first.mid)));
    if (score > bestScore) (bestScore = score), (best = { ...first, face, faceRole: source.topology.faces.find((x) => x.index === k)?.role ?? `face:${k}` });
  }
  void tol;
  return best;
}

/** A blend's sheet between two open chains of edges (GeometryKernel.blend). `bulge` makes each end fuller (upstream's
 *  bridge crown: the cubic's tangent at that end is the gap × (1 + bulge)); `operation` names the failures (a match
 *  builds its surface here). */
function blendSurface(from: BlendSide, to: BlendSide, options: { readonly bulge?: readonly [number, number]; readonly operation?: string } = {}): { body: Body; topology: Topology } {
  const op = options.operation ?? "blend";
  const [bulgeA, bulgeB] = options.bulge ?? [0, 0];
  const summary = `${from.edges.length} + ${to.edges.length} edges, ${from.continuity}/${to.continuity}${bulgeA || bulgeB ? `, bulge ${bulgeA}/${bulgeB}` : ""}`;
  const temps: Occ[] = [];
  const wrappers: unknown[] = [];
  let out: Shape3D | null = null;
  try {
    const o = occ();
    const sides = [from, to].map((side, which) => {
      const word = which === 0 ? "from" : "to";
      if (!side.edges.length) throw new KernelFailure(op, `\`${word}\` names no edge`, summary);
      // The other chain's middle: where a solid's edge has two faces beside it, the blend leaves the one whose surface
      // runs on across the edge toward it (two box tops facing each other leave their tops).
      const other = (which === 0 ? to : from).edges;
      const toward: Vec3 = scale3(other.reduce((m, p) => add(m, p, 1), [0, 0, 0] as Vec3), 1 / Math.max(1, other.length));
      const found = side.edges.map((at) => {
        const hit = edgeBeside(side.source, at, toward, temps);
        if (!hit) throw new KernelFailure(op, `no edge of the \`${word}\` body at ${pointWord(at)}`, summary);
        return hit;
      });
      for (let i = 0; i < found.length; i++) for (let j = 0; j < i; j++) if (found[i]!.edge.IsSame(found[j]!.edge)) throw new KernelFailure(op, `the \`${word}\` edge at ${pointWord(side.edges[i]!)} is picked twice`, summary);
      const size = bodySize((side.source.body as ReplicadBody).shape);
      const chain = edgeChain(found.map((f) => f.ends), Math.max(1e-5, size * 1e-6));
      if (!chain) throw new KernelFailure(op, `the \`${word}\` edges do not make one chain: pick edges that meet end to end`, summary);
      if (chain.closed) throw new KernelFailure(op, `not supported yet: a closed \`${word}\` chain (a blend between two loops); blend open chains`, summary);
      const first = chain.order[0]!, last = chain.order.at(-1)!;
      let start = first.forward ? found[first.k]!.ends[0] : found[first.k]!.ends[1];
      let end = last.forward ? found[last.k]!.ends[1] : found[last.k]!.ends[0];
      // The chain's edges from its start to its end.
      let ordered = chain.order.map((x) => found[x.k]!);
      if (side.seam && dist(end, side.seam) < dist(start, side.seam)) ([start, end] = [end, start]), (ordered = ordered.reverse());
      return { found, ordered, start, end, continuity: side.continuity };
    });
    const [a, b] = sides as [(typeof sides)[number], (typeof sides)[number]];
    // Start to start: as the seams say, else the pairing whose joining lines are shorter (the blend does not twist).
    if (!(from.seam && to.seam) && dist(a.start, b.start) + dist(a.end, b.end) > dist(a.start, b.end) + dist(a.end, b.start)) ([b.start, b.end] = [b.end, b.start]), (b.ordered = b.ordered.reverse());
    const tol = 1e-6;
    const lines: Occ[] = [];
    for (const [p, q] of [[a.end, b.end], [b.start, a.start]] as const) {
      if (dist(p, q) <= tol) continue;
      const e = makeLine([...p] as [number, number, number], [...q] as [number, number, number]);
      wrappers.push(e);
      lines.push(e.wrapped as unknown as Occ);
    }
    if (dist(a.start, b.start) <= tol && dist(a.end, b.end) <= tol) throw new KernelFailure(op, "the two chains run along each other: nothing to span", summary);
    const all = [...a.found.map((f) => ({ ...f, continuity: a.continuity })), ...b.found.map((f) => ({ ...f, continuity: b.continuity }))];
    // A loop in one plane is that plane exactly when every face it meets above g0 lies in the plane too.
    const span = Math.max(dist(a.start, a.end), dist(b.start, b.end), dist(a.start, b.start));
    // Round the loop: `from` start to end, across, `to` end to start, back.
    const loop = [...a.ordered.map((f) => f.edge), ...(dist(a.end, b.end) > tol ? [lines[0]!] : []), ...[...b.ordered].reverse().map((f) => f.edge), ...(dist(b.start, a.start) > tol ? [lines.at(-1)!] : [])];
    let faceShape: Occ | null = planarFill(loop, temps);
    if (faceShape) {
      const plane = cast(faceShape as never) as unknown as ReplicadFace;
      wrappers.push(plane);
      const n = unit(tuple(plane.normalAt()));
      const flatAlong = (f: (typeof all)[number]) => {
        if (f.continuity === "g0") return true;
        const face = cast(f.face as never) as unknown as ReplicadFace;
        wrappers.push(face);
        return face.geomType === "PLANE" && Math.abs(dot(unit(tuple(face.normalAt())), n)) > 1 - 1e-9;
      };
      if (!all.every(flatAlong)) faceShape = null;
    }
    if (!faceShape) {
      const mk = new o.BRepOffsetAPI_MakeFilling(3, 15, 2, false, 1e-5, 1e-4, 1e-2, 0.1, 8, 9);
      temps.push(mk);
      // OCCT's filling holds each chain's tangent plane but not which way across it the blend leaves: it passes through
      // points of the cubic (Hermite) blend between stations paired along both chains, leaving each chain along the face
      // beside it continued across the edge (g0: straight toward the other chain), as long as the gap.
      const eps = Math.max(1e-4, span * 1e-4);
      const midOf = (side: typeof a) => scale3(side.found.reduce((m, f) => add(m, f.mid, 1), [0, 0, 0] as Vec3), 1 / side.found.length);
      const sampler = (side: typeof a) => {
        const towardOther = midOf(side === a ? b : a);
        let running = side.start;
        const segs = side.ordered.map((f) => {
          const w = cast(f.edge as never) as unknown as ReplicadEdge & { readonly length: number };
          wrappers.push(w);
          const forward = dist(f.ends[0], running) <= dist(f.ends[1], running);
          running = forward ? f.ends[1] : f.ends[0];
          const face = cast(f.face as never) as unknown as ReplicadFace;
          wrappers.push(face);
          return { w, forward, face, faceShape: f.face, length: w.length };
        });
        const total = segs.reduce((m, x) => m + x.length, 0);
        return (s: number): { p: Vec3; out: Vec3 } => {
          let left = s * total;
          let k = 0;
          while (k < segs.length - 1 && left > segs[k]!.length) left -= segs[k++]!.length;
          const seg = segs[k]!;
          const u = Math.min(1, Math.max(0, left / seg.length));
          const param = seg.forward ? u : 1 - u;
          const pv = seg.w.pointAt(param), tv = seg.w.tangentAt(param);
          const p = tuple(pv), t = scale3(unit(tuple(tv)), seg.forward ? 1 : -1);
          free(pv, tv);
          const nv = seg.face.normalAt([...p] as [number, number, number]);
          const n = unit(tuple(nv));
          free(nv);
          let out = unit(cross(t, n));
          // Off the face beside, away from it; on a seam the face lies both ways, and the side toward the other chain
          // is the one the surface continues on.
          const ahead = pointDistance(seg.faceShape, add(p, out, eps)) < eps * 0.5;
          const behind = ahead && pointDistance(seg.faceShape, add(p, out, -eps)) < eps * 0.5;
          if (behind ? dot(out, sub(towardOther, p)) < 0 : ahead) out = scale3(out, -1);
          return { p, out };
        };
      };
      const atA = sampler(a), atB = sampler(b);
      for (const s of [1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6]) {
        const pa = atA(s), pb = atB(s);
        const gap = dist(pa.p, pb.p);
        if (gap <= tol) continue;
        const across = unit(sub(pb.p, pa.p));
        const ta = scale3(a.continuity === "g0" ? across : pa.out, gap * (1 + bulgeA));
        const tb = scale3(b.continuity === "g0" ? scale3(across, -1) : pb.out, gap * (1 + bulgeB));
        for (const t of [0.25, 0.5, 0.75]) {
          const h00 = 2 * t ** 3 - 3 * t ** 2 + 1, h10 = t ** 3 - 2 * t ** 2 + t, h01 = -2 * t ** 3 + 3 * t ** 2, h11 = t ** 3 - t ** 2;
          // The cubic from a to b: leaving a along ta, arriving at b against tb (tb leaves b toward a).
          const q = add(add(add(scale3(pa.p, h00), ta, h10), pb.p, h01), tb, -h11);
          const g = new o.gp_Pnt(q[0], q[1], q[2]);
          temps.push(g);
          mk.Add(g);
        }
      }
      for (const f of all) {
        const e = o.TopoDS.Edge(f.edge);
        temps.push(e);
        if (f.continuity === "g0") mk.Add(e, o.GeomAbs_Shape.GeomAbs_C0, true);
        else {
          const support = o.TopoDS.Face(f.face);
          temps.push(support);
          mk.Add(e, support, faceFillOrder(f.continuity, op, summary), true);
        }
      }
      for (const l of lines) {
        const e = o.TopoDS.Edge(l);
        temps.push(e);
        mk.Add(e, o.GeomAbs_Shape.GeomAbs_C0, true);
      }
      const range = new o.Message_ProgressRange();
      mk.Build(range);
      range.delete();
      if (!mk.IsDone()) throw new KernelFailure(op, "OCCT's filling could not span the two chains", summary);
      faceShape = mk.Shape();
      temps.push(faceShape);
    }
    const asFaces = explore(faceShape, "TopAbs_FACE");
    temps.push(...asFaces);
    if (asFaces.length !== 1) throw new KernelFailure(op, `the fill made ${asFaces.length} faces, not one`, summary);
    out = shellOf([asFaces[0]!]);
    // Seams at opposite ends cross the joining lines: the fill folds onto itself.
    if (!(measureArea(out) > span * span * 1e-6)) throw new KernelFailure(op, "the blend folds onto itself: its joining lines cross (pick seams at the chains' matching ends)", summary);
    const made = [{ ...facePoints(asFaces[0]!), role: "blend" }];
    const named = all.map((f) => ({ mid: f.mid, role: ["blend", f.faceRole].sort().join("|") }));
    const topology = carriedTopology(out, made, named, 1e-3);
    const result = { body: { __brand: "Body", shape: out } as ReplicadBody, topology };
    out = null;
    return result;
  } catch (e) {
    freeAfterFailure(out);
    if (e instanceof KernelFailure) throw e;
    throw explain(op, e, summary);
  } finally {
    free(...wrappers);
    for (const t of temps.reverse()) t.delete();
  }
}

// ---- Surface match: a face rebuilt to meet another body's edges (surfaces plan slice T5) ----

/** The crowns a match tries at each end (upstream matchsurf CROWNS): the bridge's free knob. */
const MATCH_CROWNS = [-0.5, 0, 0.5, 1, 2] as const;
/** Samples each way of the grid a rebuilt face is compared with the original on (upstream GRID). */
const MATCH_GRID = 7;
/** Samples of each side of the face read to tell which one the chain runs along (upstream nearest_side). */
const MATCH_SIDE_SAMPLES = 17;
/** Two faces of the target part company at the chain when their normals differ by more than this (upstream SUPPLY_DEG). */
const MATCH_SUPPLY_DEG = 0.05;

/** What a match answers when no side of the face can be told to move. */
const MATCH_SIDE_REFUSALS: Readonly<Record<MatchSideFailure, string>> = {
  "no-length": "the picked chain has no length",
  "not-aligned": "no side of the face runs along the picked target edges: pick target edges aligned with the side to move",
  tie: "the picked target edges sit equally close to more than one side of the face: pick edges nearer the side to move",
};

/** GeometryKernel.matchSurface: upstream match_surface with OCCT's filling for the bridge core. The face's side that
 *  runs along the chain moves onto it (matchSide; `asSaved`: the side nearest it); the side opposite keeps its own edges
 *  and meets the face it was at g1; the crown pair whose surface strays least from the original surface (the RMS
 *  distance of a 7 × 7 grid of the made face) is kept, and the face's holes and the cuts into its other two sides are
 *  cut in it again (cutAgain; `asSaved`: they are lost). */
function matchSurfaceShapes(source: NamedBody, faceIndex: number, target: NamedBody, edges: readonly Vec3[], order: PatchContinuity, asSaved: boolean): { body: Body; topology: Topology } {
  const summary = `face ${faceIndex}, ${edges.length} target edge(s), ${order}`;
  const o = occ();
  const temps: Occ[] = [];
  const wrappers: unknown[] = [];
  let best: { stray: number; made: { body: Body; topology: Topology } } | null = null;
  try {
    const { shape } = source.body as ReplicadBody;
    if (solidCount(shape.wrapped) > 0) throw new KernelFailure("match", "match rebuilds a surface body: this one is closed", summary);
    if (order !== "g1" && order !== "g2") throw new KernelFailure("match", `a match holds g1 or g2 (got ${order})`, summary);
    const faces = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
    temps.push(...faces);
    const face = faces[faceIndex];
    if (!face) throw new KernelFailure("match", `the body has no face ${faceIndex}`, summary);
    const faceRole = source.topology.faces.find((f) => f.index === faceIndex)?.role ?? `face:${faceIndex}`;
    const asFace = o.TopoDS.Face(face);
    temps.push(asFace);
    const surface = o.BRep_Tool.Surface(asFace);
    temps.push(surface);
    const adaptor = new o.BRepAdaptor_Surface(asFace, false);
    temps.push(adaptor);
    const uv = o.BRepTools.UVBounds(asFace, 0, 0, 0, 0) as unknown as { UMin: number; UMax: number; VMin: number; VMax: number };
    const pointAt = (u: number, v: number): Vec3 => {
      const p = adaptor.Value(u, v);
      const out: Vec3 = [Number(p.X()), Number(p.Y()), Number(p.Z())];
      p.delete();
      return out;
    };
    type MatchSide = "u0" | "u1" | "v0" | "v1";
    const sideAt = (side: MatchSide, t: number): Vec3 => {
      const u = side === "u0" ? uv.UMin : side === "u1" ? uv.UMax : uv.UMin + (uv.UMax - uv.UMin) * t;
      const v = side === "v0" ? uv.VMin : side === "v1" ? uv.VMax : uv.VMin + (uv.VMax - uv.VMin) * t;
      return pointAt(u, v);
    };
    // The target's chain as each edge's samples.
    const size = Math.max(bodySize(shape), bodySize((target.body as ReplicadBody).shape));
    const chain = edges.map((at) => {
      const hit = edgeWithFace(target, at, temps);
      if (!hit) throw new KernelFailure("match", `no edge of the target at ${pointWord(at)}`, summary);
      return hit;
    });
    const chainDistance = (p: Vec3): number => {
      let bestD = Infinity;
      for (const c of chain)
        for (let k = 1; k < c.samples.length; k++) {
          const a = c.samples[k - 1]!, b = c.samples[k]!, d = sub(b, a), len2 = dot(d, d);
          const t = len2 > 1e-24 ? Math.min(1, Math.max(0, dot(sub(p, a), d) / len2)) : 0;
          bestD = Math.min(bestD, dist(p, add(a, d, t)));
        }
      return bestD;
    };
    const sides: MatchSide[] = ["u0", "u1", "v0", "v1"];
    const mean = (side: MatchSide) => Array.from({ length: MATCH_SIDE_SAMPLES }, (_, k) => chainDistance(sideAt(side, k / (MATCH_SIDE_SAMPLES - 1)))).reduce((m, d) => m + d, 0) / MATCH_SIDE_SAMPLES;
    const running = (): MatchSide => {
      const ends = edgeChain(chain.map((c) => c.ends), Math.max(1e-5, size * 1e-6));
      if (!ends) throw new KernelFailure("match", "the picked target edges do not make one chain: pick edges that meet end to end", summary);
      const line = ends.order.flatMap(({ k, forward }) => (forward ? chain[k]!.samples : [...chain[k]!.samples].reverse()));
      const steps = Array.from({ length: SIDE_SAMPLES }, (_, k) => k / (SIDE_SAMPLES - 1));
      const h = 1e-4;
      const found = matchSide(
        sides.map((side) => ({
          points: steps.map((t) => sideAt(side, t)),
          tangents: steps.map((t) => scale3(sub(sideAt(side, Math.min(1, t + h)), sideAt(side, Math.max(0, t - h))), 1 / (Math.min(1, t + h) - Math.max(0, t - h)))),
        })),
        line,
      );
      if (typeof found === "string") throw new KernelFailure("match", MATCH_SIDE_REFUSALS[found], summary);
      return sides[found]!;
    };
    const near = asSaved ? sides.reduce((a, b) => (mean(b) < mean(a) ? b : a)) : running();
    const far: MatchSide = ({ u0: "u1", u1: "u0", v0: "v1", v1: "v0" } as const)[near];
    // The far side's own edges: each face edge whose middle lies on the surface at that side's parameter.
    const isU = far === "u0" || far === "u1";
    const fixed = far === "u0" ? uv.UMin : far === "u1" ? uv.UMax : far === "v0" ? uv.VMin : uv.VMax;
    const band = Math.max(1e-12, isU ? uv.VMax - uv.VMin : uv.UMax - uv.UMin) * 1e-3;
    const farMids: Vec3[] = [];
    for (const edge of explore(asFace, "TopAbs_EDGE")) {
      temps.push(edge);
      const e = cast(edge as never) as unknown as ReplicadEdge;
      const mid = tuple(e.pointAt(0.5));
      free(e);
      const pnt = new o.gp_Pnt(mid[0], mid[1], mid[2]);
      temps.push(pnt);
      const proj = new o.GeomAPI_ProjectPointOnSurf(pnt, surface);
      temps.push(proj);
      if (!(Number(proj.NbPoints()) > 0) || Number(proj.LowerDistance()) > Math.max(1e-6, size * 1e-6)) continue;
      const at = proj.LowerDistanceParameters(0, 0) as unknown as { U: number; V: number };
      if (Math.abs((isU ? at.U : at.V) - fixed) <= band && !farMids.some((m) => dist(m, mid) < 1e-9)) farMids.push(mid);
    }
    if (!farMids.length) throw new KernelFailure("match", "the face has no edges along the boundary a match would keep", summary);
    const farMid = sideAt(far, 0.5);
    const chainMid = chain[Math.floor(chain.length / 2)]!.mid;
    if (chainDistance(farMid) <= Math.max(1e-6, size * 1e-6) || dist(farMid, chainMid) <= Math.max(1e-6, size * 1e-6)) throw new KernelFailure("match", "the far boundary sits on the picked chain: there is nothing to match", summary);
    const leave = unit(sub(farMid, chainMid));
    // How much of the order the target itself holds: the faces beside the chain whose tangent plane holds the leave
    // direction must agree there (upstream supply_order, by the normals: a seam between two of the target's own faces
    // that turn is g0, and no surface can be told to hold more than the target has).
    {
      const tFaces = explore((target.body as ReplicadBody).shape.wrapped as unknown as Occ, "TopAbs_FACE");
      temps.push(...tFaces);
      for (const c of chain) {
        const beside: { n: Vec3; score: number }[] = [];
        for (const tf of tFaces) {
          const has = explore(tf, "TopAbs_EDGE");
          const holds = has.some((x) => x.IsSame(c.edge));
          freeAll(has);
          if (!holds) continue;
          const f = cast(tf as never) as unknown as ReplicadFace;
          wrappers.push(f);
          const nv = f.normalAt([...c.mid] as [number, number, number]);
          const n = unit(tuple(nv));
          free(nv);
          const score = Math.hypot(...sub(leave, scale3(n, dot(leave, n))));
          if (score >= 0.2) beside.push({ n, score });
        }
        if (!beside.length) throw new KernelFailure("match", "no face of the target holds the picked edges in the direction the match leaves in: pick the chain of a face the surface can continue", summary);
        const top = Math.max(...beside.map((b) => b.score));
        const kept = beside.filter((b) => b.score >= 0.5 * top);
        const parted = kept.some((b) => (Math.acos(Math.min(1, Math.abs(dot(b.n, kept[0]!.n)))) * 180) / Math.PI > MATCH_SUPPLY_DEG);
        if (parted) throw new KernelFailure("match", `the target's own surfaces part company at the picked edges: they hold only g0 there, so a seam cannot hold ${order}`, summary);
      }
    }
    // The crown is the free knob: keep the one whose surface stays closest to the original.
    const stray = (made: { body: Body }): number => {
      const madeFaces = explore(((made.body as ReplicadBody).shape).wrapped as unknown as Occ, "TopAbs_FACE");
      temps.push(...madeFaces);
      const mf = o.TopoDS.Face(madeFaces[0]!);
      temps.push(mf);
      const ad = new o.BRepAdaptor_Surface(mf, false);
      temps.push(ad);
      const box = o.BRepTools.UVBounds(mf, 0, 0, 0, 0) as unknown as { UMin: number; UMax: number; VMin: number; VMax: number };
      let sum = 0, n = 0;
      for (let i = 0; i < MATCH_GRID; i++)
        for (let j = 0; j < MATCH_GRID; j++) {
          const q = ad.Value(box.UMin + ((box.UMax - box.UMin) * i) / (MATCH_GRID - 1), box.VMin + ((box.VMax - box.VMin) * j) / (MATCH_GRID - 1));
          const proj = new o.GeomAPI_ProjectPointOnSurf(q, surface);
          if (Number(proj.NbPoints()) > 0) {
            const d = Number(proj.LowerDistance());
            if (Number.isFinite(d)) (sum += d * d), n++;
          }
          proj.delete(), q.delete();
        }
      if (!n) throw new KernelFailure("match", "the original surface cannot be sampled", summary);
      return Math.sqrt(sum / n);
    };
    const near_: BlendSide = { source: target, edges, continuity: order, seam: null };
    const far_: BlendSide = { source, edges: farMids, continuity: "g1", seam: null };
    let lastFailure: unknown = null;
    for (const ca of MATCH_CROWNS)
      for (const cb of MATCH_CROWNS) {
        let made: { body: Body; topology: Topology };
        try {
          made = blendSurface(near_, far_, { bulge: [ca, cb], operation: "match" });
        } catch (e) {
          lastFailure = e;
          continue;
        }
        const d = stray(made);
        if (!best || d < best.stray) {
          if (best) free((best.made.body as ReplicadBody).shape);
          best = { stray: d, made };
        } else free((made.body as ReplicadBody).shape);
      }
    if (!best) throw lastFailure instanceof KernelFailure ? lastFailure : new KernelFailure("match", "no crown built a surface", summary);
    let out = (best.made.body as ReplicadBody).shape;
    const edgesKept: { mid: Vec3; role: string }[] = [];
    if (!asSaved) {
      const uvOf = (p: Vec3): [number, number] | null => surfaceFoot(surface, p, temps)?.uv ?? null;
      const cuts = faceCuts(asFace, farMids, (p, reach) => {
        const at = uvOf(p);
        if (!at) return [];
        // A closed direction's parameter counted from where the face starts.
        const from = (x: number, lo: number, periodic: boolean, period: () => number) => (periodic ? lo + ((((x - lo) % period()) + period()) % period()) : x);
        const u = from(at[0], uv.UMin - 1e-9, Boolean(surface.IsUPeriodic()), () => Number(surface.UPeriod()));
        const v = from(at[1], uv.VMin - 1e-9, Boolean(surface.IsVPeriodic()), () => Number(surface.VPeriod()));
        const q = pointAt(u, v);
        return sides.filter((s) => dist(q, s === "u0" ? pointAt(uv.UMin, v) : s === "u1" ? pointAt(uv.UMax, v) : s === "v0" ? pointAt(u, uv.VMin) : pointAt(u, uv.VMax)) <= reach);
      }, [near, far], size * 1e-6 + 1e-9, temps);
      if (cuts.holes.length || cuts.sides.length) {
        const whole = out.faces[0]!;
        wrappers.push(whole);
        const cut = cutAgain(whole.wrapped as unknown as Occ, cuts, farMids, chain.map((c) => c.mid), source, size, temps, summary);
        edgesKept.push(...cut.edges);
        const was = out;
        best = { ...best, made: { ...best.made, body: { __brand: "Body", shape: shellOf([cut.face]) } as ReplicadBody } };
        out = (best.made.body as ReplicadBody).shape;
        free(was);
      }
    }
    // The rebuilt face takes the target's own sense at the seam.
    const madeFace = out.faces[0]!;
    wrappers.push(madeFace);
    const seam = chain[0]!;
    const targetFace = cast(seam.face as never) as unknown as ReplicadFace;
    wrappers.push(targetFace);
    const mn = madeFace.normalAt([...seam.mid] as [number, number, number]), tn = targetFace.normalAt([...seam.mid] as [number, number, number]);
    const turn = dot(tuple(mn), tuple(tn)) < 0;
    free(mn, tn);
    if (turn) {
      const turned = (madeFace.wrapped as unknown as Occ).Reversed();
      temps.push(turned);
      const was = out;
      out = shellOf([turned]);
      free(was);
    }
    best = null;
    // The face is the body's face, rebuilt; the far side's edges keep their roles, the seam's are new.
    const only = out.faces[0]!;
    wrappers.push(only);
    const traces = tracesOf(source);
    const topology = carriedTopology(out, [{ ...facePoints(only.wrapped as unknown as Occ), role: faceRole }], [...edgesKept, ...traces.edges], 1e-3);
    return { body: { __brand: "Body", shape: out } as ReplicadBody, topology };
  } catch (e) {
    if (best) freeAfterFailure((best.made.body as ReplicadBody).shape);
    if (e instanceof KernelFailure) throw e;
    throw explain("match", e, summary);
  } finally {
    free(...wrappers);
    for (const t of temps.reverse()) t.delete();
  }
}

/** The point of `surface` square below `p` with its parameters, or null when `p` has none. */
function surfaceFoot(surface: Occ, p: Vec3, temps: Occ[]): { uv: [number, number]; at: Vec3 } | null {
  const o = occ();
  const pnt = new o.gp_Pnt(p[0], p[1], p[2]);
  const proj = new o.GeomAPI_ProjectPointOnSurf(pnt, surface);
  temps.push(pnt, proj);
  if (!(Number(proj.NbPoints()) > 0)) return null;
  const uv = proj.LowerDistanceParameters(0, 0) as unknown as { U: number; V: number };
  const near = proj.NearestPoint();
  temps.push(near);
  return { uv: [Number(uv.U), Number(uv.V)], at: [Number(near.X()), Number(near.Y()), Number(near.Z())] };
}

/** An edge of a face's loop, its ends in the order the loop runs. */
interface LoopEdge {
  readonly edge: Occ;
  readonly mid: Vec3;
  readonly start: Vec3;
  readonly end: Vec3;
}

/** What is cut out of a face: its holes, and the cuts into its sides between two corners (a notch), each as its edges. */
interface FaceCuts {
  readonly holes: LoopEdge[][];
  readonly sides: LoopEdge[][];
}

/** The holes of `face` and the cuts a match carries over (upstream side_trims): of the loop that holds the edges at
 *  `kept`, each run of edges whose middles lie on no side of the face's parameter rectangle and whose two ends lie on one
 *  side, clear of `ends` (the side that moves and the side opposite). Any other run belongs to the boundary the match
 *  replaces. `sidesAt` answers the sides a point drops onto within a reach. */
function faceCuts<S>(face: Occ, kept: readonly Vec3[], sidesAt: (p: Vec3, reach: number) => S[], ends: readonly S[], tol: number, temps: Occ[]): FaceCuts {
  const wires = explore(face, "TopAbs_WIRE");
  temps.push(...wires);
  const holes: LoopEdge[][] = [], sides: LoopEdge[][] = [];
  for (const wire of wires) {
    const found = explore(wire, "TopAbs_EDGE").map((edge) => {
      temps.push(edge);
      const e = cast(edge as never) as unknown as ReplicadEdge;
      try {
        return { edge, mid: tuple(e.pointAt(0.5)), ends: [tuple(e.startPoint), tuple(e.endPoint)] as [Vec3, Vec3] };
      } finally {
        free(e);
      }
    });
    const chain = edgeChain(found.map((f) => f.ends), Math.max(1e-5, tol));
    const loop: LoopEdge[] = (chain?.order ?? found.map((_, k) => ({ k, forward: true }))).map(({ k, forward }) => {
      const f = found[k]!;
      return { edge: f.edge, mid: f.mid, start: f.ends[forward ? 0 : 1], end: f.ends[forward ? 1 : 0] };
    });
    if (!loop.some((e) => kept.some((m) => dist(m, e.mid) < 1e-9))) {
      holes.push(loop);
      continue;
    }
    // A loop that cannot be followed (a seam run twice) has no cut to tell.
    if (!chain) continue;
    const isSide = loop.map((e) => sidesAt(e.mid, 2 * tol).length > 0);
    const first = isSide.indexOf(true);
    let run: LoopEdge[] = [];
    for (let k = 1; first >= 0 && k <= loop.length; k++) {
      const i = (first + k) % loop.length;
      if (!isSide[i]) {
        run.push(loop[i]!);
        continue;
      }
      if (run.length) {
        const [a, z] = [sidesAt(run[0]!.start, 2 * tol), sidesAt(run.at(-1)!.end, 2 * tol)];
        if (!ends.some((s) => a.includes(s) || z.includes(s)) && a.some((s) => z.includes(s))) sides.push(run);
      }
      run = [];
    }
  }
  return { holes, sides };
}

/** How far a side cut is run past the side it starts at. */
const SIDE_CUT_PAST_MM = 0.01;

/** `face`, which a match rebuilt between the edges at `kept` and those at `seam`, cut again along `cuts` of the face it
 *  was: every edge dropped square onto it, and the part along `kept` left. A hole that comes out no hole, or a side cut
 *  whose side no longer runs through its ends, is refused with the reason (upstream keep_holes and keep_side_trims).
 *  `edges` are the cut edges' middles with the roles the source's edges had. */
function cutAgain(face: Occ, cuts: FaceCuts, kept: readonly Vec3[], seam: readonly Vec3[], source: NamedBody, size: number, temps: Occ[], summary: string): { face: Occ; edges: { mid: Vec3; role: string }[] } {
  const o = occ();
  const refuse = (what: string, why: string) =>
    new KernelFailure("match", `${what} does not fit on the matched surface: ${why}. Remove it with Untrim before the match, or cut it again after it`, summary);
  const HOLE = "a hole of the face", SIDE = "a trim along a side of the face";
  const tol = Math.max(1e-5, size * 1e-6);
  const asFace = o.TopoDS.Face(face);
  temps.push(asFace);
  const surface = o.BRep_Tool.Surface(asFace);
  temps.push(surface);
  // The rebuilt sides: its edges on neither the kept chain nor the target's.
  const lateral = uniqueEdges(face, temps).filter((e) => ![...kept, ...seam].some((m) => pointDistance(e, m) <= tol));
  for (const run of cuts.sides) {
    const on = (p: Vec3) => lateral.filter((e) => pointDistance(e, p) <= tol);
    const [a, z] = [on(run[0]!.start), on(run.at(-1)!.end)];
    if (!a.some((e) => z.includes(e))) throw refuse(SIDE, "the rebuilt side no longer runs through its ends");
  }
  const roles = tracesOf(source).edges;
  const edges: { mid: Vec3; role: string }[] = [];
  // `past`: the ends of a side cut, run a little beyond the side they start or stop at, which the rebuilt surface holds
  // only to its own accuracy (the surface itself goes on beyond its sides).
  const dropped = (e: LoopEdge, what: string, past: readonly Vec3[]): Occ => {
    const w = cast(e.edge as never) as unknown as ReplicadEdge;
    let points: Vec3[];
    try {
      points = Array.from({ length: 65 }, (_, k) => tuple(w.pointAt(k / 64)));
    } finally {
      free(w);
    }
    const feet = points.map((p) => surfaceFoot(surface, p, temps));
    const role = roles.reduce<{ d: number; role: string | null }>((m, r) => (dist(r.mid, e.mid) < m.d ? { d: dist(r.mid, e.mid), role: r.role } : m), { d: 1e-6, role: null }).role;
    const middle = feet[32];
    if (role && middle) edges.push({ mid: middle.at, role });
    // An edge that lies on the rebuilt surface already is cut as it is.
    if (feet.every((f, k) => f && dist(f.at, points[k]!) <= 1e-7)) return e.edge;
    const uvs = feet.map((f) => {
      if (!f) throw refuse(what, "it lands beyond the surface");
      return f.uv;
    });
    const step = (i: number, j: number): [number, number] => {
      const k = SIDE_CUT_PAST_MM / Math.max(SIDE_CUT_PAST_MM, dist(feet[i]!.at, feet[j]!.at));
      return [uvs[i]![0] + (uvs[i]![0] - uvs[j]![0]) * k, uvs[i]![1] + (uvs[i]![1] - uvs[j]![1]) * k];
    };
    const starts = past.some((p) => dist(p, points[0]!) < 1e-9), stops = past.some((p) => dist(p, points[64]!) < 1e-9);
    const drawn = [...(starts ? [step(0, 1)] : []), ...uvs, ...(stops ? [step(64, 63)] : [])];
    const line = new o.NCollection_Array1_gp_Pnt2d(1, drawn.length);
    temps.push(line);
    drawn.forEach((uv, k) => {
      const p = new o.gp_Pnt2d(uv[0], uv[1]);
      line.SetValue(k + 1, p);
      p.delete();
    });
    // Init, for the constructor of five arguments is another one's.
    const fit = new o.Geom2dAPI_PointsToBSpline();
    temps.push(fit);
    fit.Init(line, 3, 8, o.GeomAbs_Shape.GeomAbs_C2, 1e-7);
    const mk = new o.BRepBuilderAPI_MakeEdge(fit.Curve(), surface);
    temps.push(mk);
    if (!mk.IsDone()) throw refuse(what, "it could not be dropped onto it");
    const made = mk.Edge();
    temps.push(made);
    o.BRepLib.BuildCurves3d(made);
    return made;
  };
  const cutBy = (from: Occ, loops: readonly LoopEdge[][], what: string, why: string): Occ => {
    const wiresOf = (f: Occ): number => {
      const wires = explore(f, "TopAbs_WIRE");
      freeAll(wires);
      return wires.length;
    };
    const want = wiresOf(from) + (what === HOLE ? loops.length : 0);
    const cut = splitBy(from, compoundOf(loops.map((l) => {
      const wire = new o.BRepBuilderAPI_MakeWire();
      temps.push(wire);
      for (const e of l) wire.Add(o.TopoDS.Edge(dropped(e, what, what === SIDE ? [l[0]!.start, l.at(-1)!.end] : [])));
      if (!wire.IsDone()) throw refuse(what, "dropped onto it, its edges do not meet");
      const w = wire.Wire();
      temps.push(w);
      return w;
    }), temps), temps, "match", summary, tol);
    const left = cut.faces.filter((f) => kept.every((m) => pointDistance(f, m) <= tol));
    // Every loop cuts a piece off, so there is one piece more than there are loops.
    if (left.length !== 1 || cut.faces.length <= loops.length || wiresOf(left[0]!) !== want) throw refuse(what, why);
    return left[0]!;
  };
  let out = face;
  if (cuts.holes.length) out = cutBy(out, cuts.holes, HOLE, "dropped onto it, it crosses the surface's boundary or another hole");
  if (cuts.sides.length) out = cutBy(out, cuts.sides, SIDE, "dropped onto it, it runs into a hole of the face or another trim");
  return { face: out, edges };
}

// ---- Boundary surfaces (surfaces plan slice T4; upstream crates/engine/src/cmd/surface_boundary.rs) ----

/** The world ends of a chain of segments (none a whole circle) on `frame`. */
function chainEnds(chain: SegmentChain, world: (p: Vec2) => [number, number, number]): [Vec3, Vec3] {
  const first = chain[0]!, last = chain.at(-1)!;
  if (first.kind === "circle" || last.kind === "circle") throw new KernelFailure("boundary", "a whole circle is closed: a boundary must be one side of the loop", "boundary");
  return [world(first.from), world(last.to)];
}

function boundaryLoopSurface(frame: Frame, sides: readonly { readonly chain: SegmentChain; readonly label: string; readonly continuity: PatchContinuity }[], crown: number): { body: Body; topology: Topology } {
  const summary = `${sides.length} curves, crown ${crown}`;
  if (sides.length < 2 || sides.length > 4) throw new KernelFailure("boundary", "a boundary patch runs through 2 to 4 curves", summary);
  if (!(Number.isFinite(crown) && crown >= -0.9 && crown <= 3)) throw new KernelFailure("boundary", "the crown must be between -0.9 and 3", summary);
  if (crown !== 0 && sides.length > 2) throw new KernelFailure("boundary", "not supported yet: a crown on a patch through three or four curves (it is the flat patch of its sides)", summary);
  const temps: Occ[] = [];
  const wrappers: unknown[] = [];
  let out: Shape3D | null = null;
  try {
    const o = occ();
    const world = (q: Vec2): [number, number, number] => add(add(frame.origin, frame.xDir, q[0]), frame.yDir, q[1]) as [number, number, number];
    const curves = sides.map((s) => {
      const ends = chainEnds(s.chain, world);
      if (dist(ends[0], ends[1]) < 1e-9) throw new KernelFailure("boundary", `curve ${s.label} is closed: a boundary must be one side of the loop`, summary);
      const wire = chainWire(s.chain, world, frame.normal, summary);
      wrappers.push(wire);
      const edges = explore(wire.wrapped as unknown as Occ, "TopAbs_EDGE");
      temps.push(...edges);
      return { ...s, ends, edges };
    });
    const loop: Occ[] = [];
    if (curves.length === 2) {
      // The two sides of a bridge, joined end to end the way that does not twist.
      const [a, b] = curves as [(typeof curves)[number], (typeof curves)[number]];
      let [b0, b1] = b.ends;
      if (dist(a.ends[0], b0) + dist(a.ends[1], b1) > dist(a.ends[0], b1) + dist(a.ends[1], b0)) [b0, b1] = [b1, b0];
      loop.push(...a.edges);
      if (dist(a.ends[1], b1) > 1e-9) {
        const l = makeLine([...a.ends[1]] as [number, number, number], [...b1] as [number, number, number]);
        wrappers.push(l);
        loop.push(l.wrapped as unknown as Occ);
      }
      loop.push(...b.edges);
      if (dist(b0, a.ends[0]) > 1e-9) {
        const l = makeLine([...b0] as [number, number, number], [...a.ends[0]] as [number, number, number]);
        wrappers.push(l);
        loop.push(l.wrapped as unknown as Occ);
      }
    } else {
      // Round the loop end to end, in the order given (each may run either way).
      const tol = Math.max(1e-6, Math.max(...curves.map((c) => dist(c.ends[0], c.ends[1]))) * 1e-4);
      for (let i = 0; i < curves.length; i++) {
        const c = curves[i]!, next = curves[(i + 1) % curves.length]!;
        const gap = Math.min(...c.ends.flatMap((p) => next.ends.map((q) => dist(p, q))));
        if (gap > tol) throw new KernelFailure("boundary", `curve ${c.label} ends ${+gap.toFixed(4)} mm from where ${next.label} starts: list the curves in loop order`, summary);
      }
      for (const c of curves) loop.push(...c.edges);
    }
    let face = planarFill(loop, temps, true);
    if (!face) throw new KernelFailure("boundary", "the curves do not close one flat loop: list them in loop order", summary);
    // Facing along the sketch's normal, as a patch of the sketch's regions does.
    const flat = cast(face as never) as unknown as ReplicadFace;
    wrappers.push(flat);
    if (dot(tuple(flat.normalAt()), frame.normal) < 0) {
      face = face.Reversed();
      temps.push(face);
    }
    if (crown !== 0) {
      // Leaving each curve along the sketch's plane (the flat face its support), the middle bowed by the crown.
      const mk = new o.BRepOffsetAPI_MakeFilling(3, 15, 2, false, 1e-5, 1e-4, 1e-2, 0.1, 8, 9);
      temps.push(mk);
      const support = o.TopoDS.Face(face);
      temps.push(support);
      const order = new Map(curves.flatMap((c) => c.edges.map((e) => [e, c.continuity] as const)));
      for (const e of loop) {
        const edge = o.TopoDS.Edge(e);
        temps.push(edge);
        const g = order.get(e) ?? "g0";
        if (g === "g0") mk.Add(edge, o.GeomAbs_Shape.GeomAbs_C0, true);
        else mk.Add(edge, support, faceFillOrder(g, "boundary", summary), true);
      }
      // Points along each curve: the crown's box is the loop's.
      const samples = curves.map((c) => c.edges.flatMap((e) => {
        const w = cast(e as never) as unknown as ReplicadEdge;
        const q = [0, 0.25, 0.5, 0.75, 1].map((t) => tuple(w.pointAt(t)));
        free(w);
        return q;
      }));
      for (const p of crownPoints(face, samples, crown)) {
        const g = new o.gp_Pnt(p[0], p[1], p[2]);
        temps.push(g);
        mk.Add(g);
      }
      const range = new o.Message_ProgressRange();
      mk.Build(range);
      range.delete();
      if (!mk.IsDone()) throw new KernelFailure("boundary", "OCCT's filling could not bow the patch", summary);
      const shape = mk.Shape();
      temps.push(shape);
      const faces = explore(shape, "TopAbs_FACE");
      temps.push(...faces);
      if (faces.length !== 1) throw new KernelFailure("boundary", `the fill made ${faces.length} faces, not one`, summary);
      face = faces[0]!;
    }
    out = shellOf([face]);
    const made = [{ ...facePoints(face), role: "boundary" }];
    const named = curves.flatMap((c) => c.edges.map((e) => ({ mid: edgeMid(e), role: `boundary|side:${c.label}` })));
    const topology = carriedTopology(out, made, named, 1e-3);
    const result = { body: { __brand: "Body", shape: out } as ReplicadBody, topology };
    out = null;
    return result;
  } catch (e) {
    freeAfterFailure(out);
    if (e instanceof KernelFailure) throw e;
    throw explain("boundary", e, summary);
  } finally {
    free(...wrappers);
    for (const t of temps.reverse()) t.delete();
  }
}

/** The most a network's crossing curves may miss each other by (upstream: 0.01 mm). */
const NETWORK_MISS_MM = 0.01;

/** The furthest a network's surface may lie off an outer curve (upstream: an edge tolerance of 1 mm, twice the gap), and
 *  the same as a share of the network's size, for a small one. */
const NETWORK_GAP_MM = 0.5;
const NETWORK_GAP_SHARE = 0.05;

/** The parameter in `[t0, t1]` where the distance `d` is least: golden-section search beside the nearest of 256 samples,
 *  or the sample itself where that is as near (upstream nearest_parameter). */
function nearestParameter(d: (t: number) => number, t0: number, t1: number): number {
  const samples = 256, at = (i: number) => t0 + ((t1 - t0) * i) / samples;
  let best = 0, bestD = Infinity;
  for (let i = 0; i <= samples; i++) {
    const di = d(at(i));
    if (di < bestD) (bestD = di), (best = i);
  }
  const g = (Math.sqrt(5) - 1) / 2;
  let lo = at(Math.max(best - 1, 0)), hi = at(Math.min(best + 1, samples));
  for (let i = 0; i < 80; i++) {
    const x = hi - g * (hi - lo), y = lo + g * (hi - lo);
    if (d(x) < d(y)) hi = y;
    else lo = x;
  }
  const t = (lo + hi) / 2;
  return bestD <= d(t) ? at(best) : t;
}

/** The points where the shapes `a` and `b` come nearest each other, on `a`. */
function meetingPoints(a: Occ, b: Occ): Vec3[] {
  return withTemps((temps) => {
    const d = new (occ().BRepExtrema_DistShapeShape)(a, b);
    temps.push(d);
    const out: Vec3[] = [];
    if (!d.IsDone()) return out;
    for (let k = 1; k <= Number(d.NbSolution()); k++) {
      const q = d.PointOnShape1(k);
      temps.push(q);
      out.push([Number(q.X()), Number(q.Y()), Number(q.Z())]);
    }
    return out;
  });
}

/** The part of a network curve, its `edges` end to end, between its crossings with the outer curves of the other
 *  direction (`ends`: each a wire or the point it has shrunk to): where the curve runs past one, the edge there is cut at
 *  the crossing and those beyond it are left out (upstream between_vertices, #40008). The edges as they are where it ends
 *  on both crossings, and for a closed curve. */
function betweenCrossings(wire: Occ, edges: readonly Occ[], ends: readonly { wire: Occ | null; point: Vec3 | null }[], temps: Occ[]): Occ[] {
  const o = occ();
  const curves = edges.map((edge) => {
    const e = o.TopoDS.Edge(edge);
    const held = o.BRep_Tool.Curve(e, 0, 0) as unknown as { returnValue: Occ; First: number; Last: number };
    temps.push(e, held.returnValue);
    const at = (t: number): Vec3 => {
      const q = held.returnValue.Value(t);
      try {
        return [Number(q.X()), Number(q.Y()), Number(q.Z())];
      } finally {
        q.delete();
      }
    };
    return { edge, curve: held.returnValue, t0: held.First, t1: held.Last, at, tips: [at(held.First), at(held.Last)] as [Vec3, Vec3] };
  });
  const n = curves.length;
  // Whether the curve runs edge `i` from its last parameter to its first: the end it shares with the edge beside it.
  const near = (p: Vec3, k: number) => Math.min(dist(p, curves[k]!.tips[0]), dist(p, curves[k]!.tips[1]));
  const backwards = curves.map(({ tips: [a, z] }, i) => (i + 1 < n ? near(a, i + 1) < near(z, i + 1) : i > 0 ? near(z, i - 1) < near(a, i - 1) : false));
  const start = curves[0]!.tips[backwards[0] ? 1 : 0], end = curves[n - 1]!.tips[backwards[n - 1] ? 0 : 1];
  if (dist(start, end) < 1e-6) return [...edges];
  // Where each crossing lies along the curve: the number of its edge and the share of it before.
  const places = ends.map((c) => {
    const points = c.point ? [c.point] : meetingPoints(wire, c.wire!);
    // Of several, the one nearest an end of the curve.
    const p = points.sort((a, b) => Math.min(dist(a, start), dist(a, end)) - Math.min(dist(b, start), dist(b, end)))[0];
    if (!p) return null;
    if (dist(p, start) <= 2 * NETWORK_MISS_MM) return 0;
    if (dist(p, end) <= 2 * NETWORK_MISS_MM) return n;
    let best = 0, bestD = Infinity;
    curves.forEach(({ at, t0, t1 }, i) => {
      const t = nearestParameter((x) => dist(at(x), p), t0, t1);
      const d = dist(at(t), p);
      if (d < bestD) (bestD = d), (best = i + (backwards[i] ? (t1 - t) / (t1 - t0) : (t - t0) / (t1 - t0)));
    });
    return best;
  });
  const [p, q] = places as [number | null, number | null];
  if (p === null || q === null || Math.abs(p - q) < 1e-9) return [...edges];
  const first = Math.min(p, q), last = Math.max(p, q);
  if (first === 0 && last === n) return [...edges];
  const out: Occ[] = [];
  curves.forEach(({ edge, curve, t0, t1 }, i) => {
    let a = Math.min(Math.max(first - i, 0), 1), z = Math.min(Math.max(last - i, 0), 1);
    // A sliver left beside a joint bounds nothing: the edge it runs on into does.
    if (z - a < 1e-6) return;
    if (a === 0 && z === 1) return void out.push(edge);
    if (backwards[i]) [a, z] = [1 - z, 1 - a];
    const mk = new o.BRepBuilderAPI_MakeEdge(curve, t0 + a * (t1 - t0), t0 + z * (t1 - t0));
    temps.push(mk);
    const cut = mk.Edge();
    temps.push(cut);
    out.push(cut);
  });
  return out;
}

function boundaryNetworkSurface(u: readonly NetworkCurve[], v: readonly NetworkCurve[]): { body: Body; topology: Topology; off: string | null } {
  const summary = `${u.length} u-curves, ${v.length} v-curves`;
  if (u.length < 2) throw new KernelFailure("boundary", "a network needs two or more u-curves", summary);
  if (v.length === 1) throw new KernelFailure("boundary", "a network needs two or more v-curves, or none", summary);
  const temps: Occ[] = [];
  const wrappers: unknown[] = [];
  let out: Shape3D | null = null;
  try {
    const o = occ();
    type Built = { label: string; wire: Occ | null; edges: Occ[]; point: Vec3 | null };
    const build = (c: NetworkCurve): Built => {
      if ("point" in c) return { label: c.label, wire: null, edges: [], point: [...c.point] as unknown as Vec3 };
      const world = (q: Vec2): [number, number, number] => add(add(c.frame.origin, c.frame.xDir, q[0]), c.frame.yDir, q[1]) as [number, number, number];
      const wire = chainWire(c.chain, world, c.frame.normal, summary);
      wrappers.push(wire);
      const edges = explore(wire.wrapped as unknown as Occ, "TopAbs_EDGE");
      temps.push(...edges);
      return { label: c.label, wire: wire.wrapped as unknown as Occ, edges, point: null };
    };
    const us = u.map(build), vs = v.map(build);
    // Every u-curve crosses every v-curve (a point lies on it).
    for (const a of us) {
      for (const b of vs) {
        let miss: number;
        if (a.point && b.point) miss = dist(a.point, b.point);
        else if (a.point) miss = pointDistance(b.wire!, a.point);
        else if (b.point) miss = pointDistance(a.wire!, b.point);
        else miss = shapeDistance(a.wire!, b.wire!);
        if (!(miss <= NETWORK_MISS_MM)) throw new KernelFailure("boundary", `${a.label} and ${b.label} miss each other by ${Number.isFinite(miss) ? +miss.toFixed(4) : "an unknown distance"} mm (at most ${NETWORK_MISS_MM}): every u-curve must cross every v-curve`, summary);
      }
    }
    let shape: Occ;
    const named: { mid: Vec3; role: string }[] = [];
    // Between u and v the surface spans the part of each curve between the outer ones it crosses, however far it runs past.
    if (vs.length) {
      const [uEnds, vEnds] = [[vs[0]!, vs.at(-1)!], [us[0]!, us.at(-1)!]];
      const cut = us.map((c) => (c.point ? c.edges : betweenCrossings(c.wire!, c.edges, uEnds, temps)));
      const cutV = vs.map((c) => (c.point ? c.edges : betweenCrossings(c.wire!, c.edges, vEnds, temps)));
      us.forEach((c, i) => (c.edges = cut[i]!));
      vs.forEach((c, i) => (c.edges = cutV[i]!));
    }
    if (!vs.length) {
      // u alone: lofted through, a point first or last an apex.
      const inner = us.slice(1, -1).find((c) => c.point);
      if (inner) throw new KernelFailure("boundary", `${inner.label} is a point: only the first or last u-curve may be one`, summary);
      const mk = new o.BRepOffsetAPI_ThruSections(false, us.length === 2, 1e-6);
      temps.push(mk);
      for (const c of us) {
        if (c.point) {
          const pv = new o.gp_Pnt(c.point[0], c.point[1], c.point[2]);
          const mv = new o.BRepBuilderAPI_MakeVertex(pv);
          temps.push(pv, mv);
          const vx = mv.Vertex();
          temps.push(vx);
          mk.AddVertex(vx);
        } else mk.AddWire(c.wire!);
      }
      mk.CheckCompatibility(true);
      const range = new o.Message_ProgressRange();
      mk.Build(range);
      range.delete();
      if (!mk.IsDone()) throw new KernelFailure("boundary", "OCCT could not loft through the u-curves", summary);
      shape = mk.Shape();
      temps.push(shape);
    } else {
      // The four outer curves bound it; the inner ones it passes through. A loop in one plane, every curve in it, is that
      // plane exactly.
      const outer = [us[0]!, vs.at(-1)!, us.at(-1)!, vs[0]!];
      const inner = [...us.slice(1, -1), ...vs.slice(1, -1)];
      const innerPoint = inner.find((c) => c.point);
      if (innerPoint) throw new KernelFailure("boundary", `${innerPoint.label} is a point: only an outer curve may collapse to one`, summary);
      const boundaryEdges = outer.flatMap((c) => c.edges);
      let flat: Occ | null = outer.some((c) => c.point) ? null : planarFill(boundaryEdges, temps, true);
      if (flat && inner.length) {
        const plane = cast(flat as never) as unknown as ReplicadFace;
        wrappers.push(plane);
        const n = unit(tuple(plane.normalAt())), c0 = tuple(plane.center);
        const off = inner.some((c) => c.edges.some((e) => [0, 0.25, 0.5, 0.75, 1].some((t) => {
          const w = cast(e as never) as unknown as ReplicadEdge;
          const q = tuple(w.pointAt(t));
          free(w);
          return Math.abs(dot(sub(q, c0), n)) > 1e-7;
        })));
        if (off) flat = null;
      }
      if (flat) shape = flat;
      else {
        const mk = new o.BRepOffsetAPI_MakeFilling(3, 15, 2, false, 1e-5, 1e-4, 1e-2, 0.1, 8, 9);
        temps.push(mk);
        for (const c of outer) {
          if (c.point) {
            const g = new o.gp_Pnt(c.point[0], c.point[1], c.point[2]);
            temps.push(g);
            mk.Add(g);
          }
          for (const e of c.edges) {
            const edge = o.TopoDS.Edge(e);
            temps.push(edge);
            mk.Add(edge, o.GeomAbs_Shape.GeomAbs_C0, true);
          }
        }
        for (const c of inner) {
          for (const e of c.edges) {
            const edge = o.TopoDS.Edge(e);
            temps.push(edge);
            mk.Add(edge, o.GeomAbs_Shape.GeomAbs_C0, false);
          }
        }
        const range = new o.Message_ProgressRange();
        mk.Build(range);
        range.delete();
        if (!mk.IsDone()) throw new KernelFailure("boundary", "OCCT's filling could not span the network", summary);
        shape = mk.Shape();
        temps.push(shape);
      }
    }
    for (const c of [...us, ...vs]) for (const e of c.edges) named.push({ mid: edgeMid(e), role: `boundary|${c.label}` });
    const faces = explore(shape, "TopAbs_FACE");
    temps.push(...faces);
    if (!faces.length) throw new KernelFailure("boundary", "the network made no face", summary);
    out = copied(shellOf(faces));
    const made = faces.map((f) => ({ ...facePoints(f), role: "boundary" }));
    const topology = carriedTopology(out, made, named, 1e-3);
    const off = vs.length ? offOuterCurve([us[0]!, us.at(-1)!, vs[0]!, vs.at(-1)!], out) : null;
    const result = { body: { __brand: "Body", shape: out } as ReplicadBody, topology, off };
    out = null;
    return result;
  } catch (e) {
    freeAfterFailure(out);
    if (e instanceof KernelFailure) throw e;
    throw explain("boundary", e, summary);
  } finally {
    free(...wrappers);
    for (const t of temps.reverse()) t.delete();
  }
}

/** Why a network's surface does not run along one of its outer curves, or null: its open edges lie further off the curve
 *  than NETWORK_GAP_MM or that share of its size (upstream refuses it by the curve's name). */
function offOuterCurve(outer: readonly { label: string; edges: readonly Occ[] }[], sheet: Shape3D): string | null {
  const most = Math.min(NETWORK_GAP_MM, NETWORK_GAP_SHARE * bodySize(sheet));
  const temps: Occ[] = freeEdgeShapes(sheet.wrapped as unknown as Occ);
  try {
    if (!temps.length) return null;
    const rim = compoundOf([...temps], temps);
    for (const { label, edges } of outer) {
      let gap = 0;
      for (const edge of edges) {
        const e = cast(edge as never) as unknown as ReplicadEdge;
        for (const t of [0, 0.25, 0.5, 0.75, 1]) gap = Math.max(gap, pointDistance(rim, tuple(e.pointAt(t))));
        free(e);
      }
      if (gap > most) return `${label}: the surface can't be built closely enough along it (it lies ${Number.isFinite(gap) ? `${+gap.toPrecision(3)} mm` : "too far"} off, at most ${+most.toPrecision(3)} mm)`;
    }
    return null;
  } finally {
    for (const t of temps.reverse()) t.delete();
  }
}

// ---- Surface fair: a B-spline face's interior control points moved to the least-bending shape ----

/** fairFaces: a copy of the body (BRepBuilderAPI_Transform with copied geometry, so the source's surfaces are never
 *  touched and the copy keeps its face and edge order), each picked face's B-spline surface faired in place through
 *  SetPole. The poles are the surface's own (in the face's location: fairing is unchanged by a rigid motion); a rational
 *  surface keeps its weights. The edges keep their curves: the boundary rows are held, so an edge on the surface's own
 *  boundary stays on it exactly, and a trimming edge inside the face stays within the movement, its tolerance raised
 *  to match (BRepLib.SameParameter). */
function fairFaceShapes(source: NamedBody, faces: readonly number[] | "all", options: FairOptions, summary: string): { body: Body; topology: Topology; report: FairReport } {
  const o = occ();
  const { shape } = source.body as ReplicadBody;
  const temps: Occ[] = [];
  let out: Shape3D | null = null;
  try {
    const trsf = new o.gp_Trsf();
    temps.push(trsf);
    const mk = new o.BRepBuilderAPI_Transform(shape.wrapped, trsf, true);
    temps.push(mk);
    const copy = mk.Shape();
    const all = explore(copy, "TopAbs_FACE");
    temps.push(...all);
    const chosen = pickedFaces(all.length, faces, "fair", summary);
    if (!chosen.length) throw new KernelFailure("fair", "the body has no faces to fair", summary);
    const reports: FairReport[] = [];
    let moved = false;
    const roleOf = new Map(source.topology.faces.map((f) => [f.index, f.role]));
    for (const k of chosen) {
      const face = `face \`${roleOf.get(k) ?? `face:${k}`}\``;
      const loc = new o.TopLoc_Location();
      temps.push(loc);
      const surface = o.BRep_Tool.Surface(o.TopoDS.Face(all[k]!), loc);
      temps.push(surface);
      if (!(surface instanceof (o.Geom_BSplineSurface as unknown as new () => unknown))) {
        throw new KernelFailure("fair", `${face} is not a B-spline face: a plane, cylinder, cone, sphere, torus or revolution has no control points to fair`, summary);
      }
      if (surface.IsUPeriodic() || surface.IsVPeriodic()) throw new KernelFailure("fair", `${face} is a periodic B-spline: fairing one is not supported yet`, summary);
      const cu = Number(surface.NbUPoles()), cv = Number(surface.NbVPoles());
      const knots = (seq: Occ): number[] => {
        temps.push(seq);
        const ks: number[] = [];
        for (let i = Number(seq.Lower()); i <= Number(seq.Upper()); i++) ks.push(Number(seq.Value(i)));
        return ks;
      };
      const points: Vec3[] = [];
      for (let j = 1; j <= cv; j++)
        for (let i = 1; i <= cu; i++) {
          const p = surface.Pole(i, j);
          points.push([Number(p.X()), Number(p.Y()), Number(p.Z())]);
          p.delete();
        }
      let faired: ReturnType<typeof fairNet>;
      try {
        faired = fairNet({ degree: [Number(surface.UDegree()), Number(surface.VDegree())], knots: [knots(surface.UKnotSequence()), knots(surface.VKnotSequence())], count: [cu, cv], points }, options);
      } catch (e) {
        if (e instanceof FairError) throw new KernelFailure("fair", `${face}: ${e.message}`, summary);
        throw e;
      }
      reports.push(faired.report);
      if (!faired.moved) continue;
      faired.points.forEach((p, at) => {
        const was = points[at]!;
        if (p[0] === was[0] && p[1] === was[1] && p[2] === was[2]) return;
        const pnt = new o.gp_Pnt(p[0], p[1], p[2]);
        surface.SetPole((at % cu) + 1, Math.floor(at / cu) + 1, pnt);
        pnt.delete();
        moved = true;
      });
    }
    if (moved) o.BRepLib.SameParameter(copy, 1e-7, true);
    out = cast(copy as never) as unknown as Shape3D;
    if (moved && !validShape(out)) throw new KernelFailure("fair", "the faired faces no longer meet their edges (OCCT rejects the result)", summary);
    const shapeFaces = out.faces;
    const topology: Topology = {
      faces: shapeFaces.map((f, index) => ({ index, role: roleOf.get(index) ?? `face:${index}`, center: tuple(f.center), normal: tuple(f.normalAt()) })),
      edges: source.topology.edges,
      ...(source.topology.vertices ? { vertices: source.topology.vertices } : {}),
    };
    free(...shapeFaces);
    return { body: { __brand: "Body", shape: out } as ReplicadBody, topology, report: combinedReport(reports) };
  } catch (e) {
    freeAfterFailure(out);
    if (e instanceof KernelFailure) throw e;
    throw explain("fair", e, summary);
  } finally {
    for (const t of temps.reverse()) t.delete();
  }
}

// ---- Fillet: a round on a solid's edges ----

/** What OCCT's fillet left, its faces named. */
interface Rounded {
  readonly shape: Shape3D;
  readonly topology: Topology;
  /** Per face of the input, the faces of `shape` it became (by index): none when it is gone. */
  readonly images: readonly (readonly number[])[];
  /** The faces of `shape` the round made, by index. */
  readonly made: ReadonlySet<number>;
  /** The input's edges that were rounded: the picked ones and those that run smoothly on from them. */
  readonly chain: readonly Occ[];
  /** Per face the round made along an edge, the edges of `chain` it came from (by index); a corner patch has none. Empty
   *  where holes were cut again after the round. */
  readonly from: ReadonlyMap<number, readonly number[]>;
}

/** OCCT's round of `radius` on `picked`, its result named from the builder's history and not checked. The handles of
 *  `chain` go into `temps`. */
function roundedEdges(shape: Shape3D, picked: readonly Edge[], all: boolean, radius: number, names: FilletNames, summary: string, temps: Occ[]): Rounded {
  return withTemps((own) => {
    const o = getOC() as unknown as OcFillet;
    // replicad's own fillet builder (filletShape), kept here for its history.
    const builder = new o.BRepFilletAPI_MakeFillet(shape.wrapped, o.ChFi3d_FilletShape.ChFi3d_Rational);
    own.push(builder as unknown as Occ);
    const inputFaces = shape.faces;
    own.push(...(inputFaces as unknown as Occ[]));
    for (const e of picked) builder.Add(radius, e.wrapped);
    // OCCT leaves out an edge it cannot round without a word: a picked one is refused by name.
    const left = all ? undefined : picked.find((e) => !(Number(builder.Contour(e.wrapped)) > 0));
    if (left) throw new KernelFailure("fillet", `${edgeName(names, tuple(left.pointAt(0.5)))} takes no fillet: its faces meet smoothly along it, or it is a seam of one face`, summary);
    const chain: Occ[] = [];
    for (let c = 1; c <= builder.NbContours(); c++) for (let i = 1; i <= builder.NbEdges(c); i++) chain.push(builder.Edge(c, i) as Occ);
    temps.push(...chain);
    const made = castOwned(builder.Shape());
    own.push(made as unknown as Occ);
    const resultFaces = made.faces;
    own.push(...(resultFaces as unknown as Occ[]));
    const roles: (string | null)[] = resultFaces.map(() => null);
    const indicesOf = (images: readonly OcShape[]) => images.map((image) => resultFaces.findIndex((r) => image.IsSame(r.wrapped))).filter((k) => k >= 0);
    const claim = (at: readonly number[], role: string) => {
      for (const k of at) roles[k] ??= role;
    };
    // A face of the input keeps its role, trimmed or as it was.
    const inputRoles = new Map(names.topology.faces.map((f) => [f.index, f.role]));
    const images = inputFaces.map((f, k) => {
      if (builder.IsDeleted(f.wrapped)) return [];
      const modified = listed(builder.Modified(f.wrapped));
      const at = indicesOf(modified.length ? modified : [f.wrapped as unknown as OcShape]);
      claim(at, inputRoles.get(k) ?? `face:${k}`);
      free(...modified);
      return at;
    });
    // A round is named after the edge it replaced (upstream `F<feature>:blend(<edge>)`).
    for (const e of picked) {
      const mid = tuple(e.pointAt(0.5));
      const edge = names.topology.edges.find((x) => dist(x.midpoint, mid) < EPS);
      const generated = listed(builder.Generated(e.wrapped));
      if (edge) claim(indicesOf(generated), nameBy(names.blend, edge.role));
      free(...generated);
    }
    // A corner patch where rounds meet: after the corner it rounds (upstream names it after one of the edges).
    const raw = resultFaces.map((f, index) => {
      const center = tuple(f.center);
      let role = roles[index] ?? null;
      if (role === null) {
        // Only a face around a corner: anything else the history did not explain stays numbered.
        const corner = nearest(names.topology.vertices ?? [], center);
        role = corner && dist(corner.point, center) <= 2 * radius ? nameBy(names.blend, corner.role) : `face:${index}`;
      }
      return { index, role: role as string, center, normal: tuple(f.normalAt()) };
    });
    const kept = new Set(images.flat());
    const from = new Map<number, number[]>();
    chain.forEach((e, i) => {
      const generated = listed(builder.Generated(e));
      for (const k of indicesOf(generated)) from.set(k, [...(from.get(k) ?? []), i]);
      free(...generated);
    });
    keepFrom(own, made);
    return { shape: made, topology: namedTopology(made, raw), images, made: new Set([...resultFaces.keys()].filter((k) => !kept.has(k))), chain, from };
  });
}

/** An edge in a message: its role, or where it is. */
function edgeName(names: FilletNames, mid: Vec3): string {
  return names.topology.edges.find((x) => dist(x.midpoint, mid) < EPS)?.role ?? `the edge at ${pointText(mid)} mm`;
}

/** Why OCCT's fillet is not the part: `unsound` when it is no closed solid, a round runs through another face, or a part of
 *  the body is cut off beside the round; `lost` when it is sound but a face of the input is gone that the round does not
 *  rightly take. */
type RoundFlaw = "unsound" | "lost";

/** What is wrong with a round, which OCCT calls done all the same: null when nothing is. */
function roundFlaw(input: Shape3D, rounded: Rounded): RoundFlaw | null {
  if (!soundRound(input, rounded)) return "unsound";
  const gone = [...rounded.images.keys()].filter((k) => !rounded.images[k]!.length);
  return withTemps((temps) => {
    const faces = explore(input.wrapped as unknown as Occ, "TopAbs_FACE");
    temps.push(...faces);
    const skin = { faces, owners: edgeOwners(faces, temps) };
    if (cutsPartOff(skin, rounded)) return "unsound";
    if (!gone.length) return null;
    const left = gone.filter((k) => !takenByRound(skin, k, rounded));
    return left.length && !notchesTaken(skin, left, rounded) ? "lost" : null;
  });
}

/** The faces of a body and which of them each of its edges joins. */
type Skin = { readonly faces: readonly Occ[]; readonly owners: readonly { readonly edge: Occ; readonly faces: readonly number[] }[] };

/** Whether a fillet left as many solids as it was given, closed, and no round of it runs through a face. */
function soundRound(input: Shape3D, { shape, images, made }: Rounded): boolean {
  return withTemps((temps) => {
    const faces = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
    temps.push(...faces);
    if (solidCount(shape.wrapped) !== solidCount(input.wrapped) || !soundFaces(input, shape, faces, images, temps)) return false;
    if ([...made].some((k) => inventedEdge(faces[k]!))) return false;
    return !newFaceCrosses(faces, new Set([...faces.keys()].filter((k) => !made.has(k))), onlyTouch);
  });
}

/** How far an edge may be off the faces it joins: this many mm, or this part of its length where that is more, but never
 *  more than the last. */
const EDGE_OFF_MM = 1e-3, EDGE_OFF_PART = 0.05, EDGE_OFF_MOST_MM = 0.1;

/** Whether an edge of `face` does not lie on the faces it joins. Where a round runs on into a boss at a corner of the body
 *  and OCCT finds no line in which the two meet, it makes one up and gives it a tolerance of several mm, which every other
 *  check then grants it. An edge that is one is exact to 1e-4 mm, in a few free-form cases to 1e-2. */
function inventedEdge(face: Occ): boolean {
  return withTemps((temps) => {
    const o = occ();
    const edges = explore(face, "TopAbs_EDGE");
    temps.push(...edges);
    return edges.some((shape) => {
      const e = o.TopoDS.Edge(shape);
      temps.push(e);
      const off = Number(o.BRep_Tool.Tolerance(e));
      return off > EDGE_OFF_MOST_MM || (off > EDGE_OFF_MM && off > EDGE_OFF_PART * (cast(shape as never) as unknown as ReplicadEdge).length);
    });
  });
}

/** Whether face `k` of the input, which is gone, is one the round rightly takes whole: a face beside a rounded edge as wide
 *  as the round reaches (the top of a pin rounded by its radius, the floor of a pocket). Then the face lies where the
 *  round took material away, or in what it put on where the edge is an inside one. */
function takenByRound({ faces, owners }: Skin, k: number, { shape: result, chain }: Rounded): boolean {
  return withTemps((temps) => {
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const beside = owners.filter((x) => x.faces.includes(k) && x.faces.length === 2 && chain.some((e) => x.edge.IsSame(e)));
    if (!beside.length) return false;
    const convex = beside.map((x) => isConvex(x.edge, faces[k]!, faces[x.faces.find((f) => f !== k)!]!));
    if (convex.some((c) => c !== convex[0])) return false;
    const inner = strictInsidePoint(cast(faces[k]! as never) as unknown as ReplicadFace, EPS);
    const points = outlinePoints(faces[k]!, keep);
    const { clear, inside } = solidSides(result, keep);
    return !!inner && [inner, ...points].every((p) => !clear(p) || inside(p) !== convex[0]);
  });
}

/** A distance (shapeDistance, pointDistance) that a check goes by: they answer Infinity when OCCT finds none, which would
 *  read as clear of everything. */
function told(distance: number): number {
  if (!Number.isFinite(distance)) throw new Error("the kernel could not tell how far two parts of the rounded body are apart");
  return distance;
}

/** Where a point lies to a solid's skin. */
interface SolidSides {
  /** How far it is off the skin, in mm. */
  readonly offSkin: (p: Vec3) => number;
  /** Whether that is farther than its inside is told apart to. */
  readonly clear: (p: Vec3) => boolean;
  /** For a point that is clear of the skin, whether it lies in the solid. */
  readonly inside: (p: Vec3) => boolean;
  /** How deep it lies in the solid, negative outside; told right next to the skin as well. `off`: offSkin(p), when the
   *  caller has it. */
  readonly depth: (p: Vec3, off?: number) => number;
}

function solidSides(solid: Shape3D, keep: (x: Occ) => Occ): SolidSides {
  const solids = explore(solid.wrapped as unknown as Occ, "TopAbs_SOLID").map(keep);
  const shells = explore(solid.wrapped as unknown as Occ, "TopAbs_SHELL").map(keep);
  const offSkin = (p: Vec3) => Math.min(...shells.map((x) => told(pointDistance(x, p))));
  const inside = (p: Vec3) => solids.some((x) => told(pointDistance(x, p)) < EPS);
  let faces: Occ[] | undefined;
  const depth = (p: Vec3, off = offSkin(p)): number => {
    if (off > 2 * INSIDE_TOLERANCE_MM) return inside(p) ? off : -off;
    if (off <= EPS) return 0;
    // Here OCCT counts a point outside as inside: the nearest face tells. Of several that meet nearest to the point, one
    // can lean over it; the one it stands farthest over or under tells.
    faces ??= explore(solid.wrapped as unknown as Occ, "TopAbs_FACE").map(keep);
    let over = 0;
    for (const face of faces) {
      if (told(pointDistance(face, p)) > off + EPS) continue;
      const foot = nearestOn(face, p);
      if (!foot) throw new Error("the kernel could not tell on which side of the rounded body a point lies");
      const height = dot([p[0] - foot[0], p[1] - foot[1], p[2] - foot[2]], faceNormalNear(face, foot));
      if (Math.abs(height) > Math.abs(over)) over = height;
    }
    return over > 0 ? -off : off;
  };
  return { offSkin, clear: (p) => offSkin(p) > 2 * INSIDE_TOLERANCE_MM, inside, depth };
}

/** On which side of a face something lies: `behind` it, where the material is, or `before` it. */
type FaceSide = "behind" | "before";

/** The wedges between the rounds of a fillet and the faces they run between: what the round takes away at an outer edge
 *  and puts on at an inside one. */
interface RoundWedges {
  /** On which side of face `k` of the input the points lie, `across` when on both or in it. `slack` is how exact the points
   *  are, here and below (edgeSlack). */
  readonly lie: (at: readonly Vec3[], k: number, slack?: number) => FaceSide | "across";
  /** Per round that a point lies straight over (under, for `before`), whether it is in the wedge there: on `side` of the
   *  faces the round runs between, and on the round's side of `ends`. */
  readonly over: (p: Vec3, side: FaceSide, ends: readonly number[], slack?: number) => boolean[];
  /** `over` with the faces each round ends at itself. */
  readonly overOwn: (p: Vec3, side: FaceSide, slack?: number) => boolean[];
  /** Whether a point can be in the wedge of the round nearest to it, straight over it or not: past a round's end that
   *  leans, or in a corner. */
  readonly nearest: (p: Vec3, side: FaceSide, slack?: number) => boolean;
  /** Whether a point past the end of a round is in the wedge that a straight edge it rounds ran on along: a tab there that
   *  was flush with both faces was a part of that edge. */
  readonly along: (p: Vec3, side: FaceSide, slack?: number) => boolean;
  /** The faces that the rounds nearest to some points run between and end at. */
  readonly boundsAt: (at: readonly Vec3[]) => number[];
}

/** The wedges of a fillet of the body with this skin; `now` are the faces of its result. */
function roundWedges({ faces, owners }: Skin, now: readonly Occ[], { images, made, chain, from }: Rounded, temps: Occ[]): RoundWedges {
  const keep = (x: Occ): Occ => (temps.push(x), x);
  const lie = (at: readonly Vec3[], k: number, slack = 0): FaceSide | "across" => {
    const heights = at.map((p) => heightOver(faces[k]!, p)).filter((h) => h !== null), off = LIE_TOLERANCE_MM + slack;
    if (heights.every((h) => Math.abs(h) < off)) return "across";
    return heights.every((h) => h < off) ? "behind" : heights.every((h) => h > -off) ? "before" : "across";
  };
  const meets = edgeOwners(now, temps).map((x) => x.faces);
  const next = (m: number) => [...new Set(meets.filter((f) => f.includes(m)).flat())].filter((f) => f !== m);
  // The faces each rounded edge joins, and whether it is an outer one.
  const edges = chain.map((e) => {
    const joins = owners.find((x) => x.edge.IsSame(e))?.faces ?? [];
    return { joins, convex: joins.length !== 2 || isConvex(e, faces[joins[0]!]!, faces[joins[1]!]!) };
  });
  const rounds = [...made].map((m) => {
    // A round runs between the faces of its edge, or of one of its edges where they run on smoothly. A corner patch lies
    // between the faces of all the rounds that meet in it; of any of them where outer and inside ones do.
    const own = from.get(m);
    const met = (own ?? next(m).flatMap((f) => from.get(f) ?? [])).map((i) => edges[i]!);
    const patch = !own && met.every((e) => e.convex === met[0]!.convex);
    const sides = patch ? [[...new Set(met.flatMap((e) => e.joins))]] : met.map((e) => e.joins);
    const at = outlinePoints(now[m]!, keep), exact = edgeSlack([now[m]!]);
    const beside = new Set(sides.flat());
    // The faces it ends at. One that it runs on past is none of them.
    const ends = next(m).flatMap((f) => [...images.keys()].filter((k) => !beside.has(k) && images[k]!.includes(f))).filter((k) => lie(at, k, exact) !== "across");
    const box = (cast(now[m]! as never) as unknown as ReplicadFace).boundingBox;
    const [min, max] = box.bounds as [Vec3, Vec3];
    box.delete();
    const straight = (own ?? []).map((i) => chain[i]!).filter((e) => (cast(e as never) as unknown as ReplicadEdge).geomType === "LINE");
    return { face: now[m]!, at, exact, lies: new Map<number, FaceSide | "across">(), sides, ends, straight, min, max };
  });
  type Round = (typeof rounds)[number];
  const signOf = (side: FaceSide) => (side === "behind" ? 1 : -1);
  // Past the stretch of a curved face that the round runs between, its surface carried on tells: a lug that runs out past the
  // end of an arc stands in front of that. A face the round ends at (one of `ends`) has all of the round on one side of it,
  // and the wedge with it.
  const within = ({ sides, at, exact, lies }: Round, p: Vec3, foot: Vec3, side: FaceSide, ends: readonly number[], slack: number): boolean => {
    if (!sides.some((ks) => ks.every((k) => signOf(side) * (heightOver(faces[k]!, p) ?? heightOver(faces[k]!, p, true) ?? 0) < LIE_TOLERANCE_MM + slack))) return false;
    return ends.every((k) => {
      const here = lie([p], k, slack), whole = lies.get(k) ?? lie(at, k, exact);
      lies.set(k, whole);
      if (here === "across") return true;
      if (whole !== "across") return here === whole;
      // A round along an arc can come round to the other side of the face: then the place under the point counts, or if
      // that is on the face itself, the nearest one that is not.
      const near = [foot, ...[...at].sort((a, b) => dist(a, foot) - dist(b, foot))].map((q) => lie([q], k, exact)).find((x) => x !== "across");
      return near === undefined || here === near;
    });
  };
  const answer = (round: Round, p: Vec3, side: FaceSide, ends: readonly number[], slack: number): boolean[] => {
    const foot = nearestOn(round.face, p);
    if (!foot) return [];
    const n = faceNormalNear(round.face, foot);
    const v: Vec3 = [p[0] - foot[0], p[1] - foot[1], p[2] - foot[2]];
    if (Math.hypot(...cross(v, n)) >= LIE_TOLERANCE_MM || signOf(side) * dot(v, n) <= -LIE_TOLERANCE_MM - slack) return [];
    return [within(round, p, foot, side, ends, slack)];
  };
  const answers = (p: Vec3, side: FaceSide, slack: number, endsOf: (round: Round) => readonly number[]) => rounds.flatMap((round) => answer(round, p, side, endsOf(round), slack));
  // The rounds nearest to a point, each with its nearest place, from the nearest box on: a round whose box is farther off than
  // the nearest place so far is not asked.
  const known = new Map<string, { round: Round; foot: Vec3 }[]>();
  const closest = (p: Vec3) => {
    const key = p.join(), before = known.get(key);
    if (before) return before;
    const off = ({ min, max }: Round) => Math.hypot(...p.map((x, i) => Math.max(min[i]! - x, 0, x - max[i]!)));
    const feet: { round: Round; foot: Vec3 }[] = [];
    let least = Infinity;
    for (const { round, away } of rounds.map((round) => ({ round, away: off(round) })).sort((a, b) => a.away - b.away)) {
      if (away > least + EPS) break;
      const foot = nearestOn(round.face, p);
      if (!foot) continue;
      feet.push({ round, foot });
      least = Math.min(least, dist(foot, p));
    }
    const nearest = feet.filter((x) => dist(x.foot, p) < least + EPS);
    known.set(key, nearest);
    return nearest;
  };
  // Moved along the edge to the middle of the round, a point is told as one straight over it.
  const along = (p: Vec3, side: FaceSide, slack = 0) => rounds.some((round) => round.straight.some((edge) => {
    const e = cast(edge as never) as unknown as ReplicadEdge;
    const foot = nearestOn(edge, p), middle = nearestOn(edge, [0, 1, 2].map((i) => (round.min[i]! + round.max[i]!) / 2) as unknown as Vec3);
    if (!foot || !middle || Math.abs(dot([p[0] - foot[0], p[1] - foot[1], p[2] - foot[2]], unit(tuple(e.tangentAt(0.5))))) >= LIE_TOLERANCE_MM + slack) return false;
    return answer(round, [p[0] + middle[0] - foot[0], p[1] + middle[1] - foot[1], p[2] + middle[2] - foot[2]], side, [], slack).includes(true);
  }));
  return {
    lie,
    along,
    boundsAt: (at) => [...new Set(at.flatMap((p) => closest(p).flatMap(({ round }) => [...round.sides.flat(), ...round.ends])))],
    over: (p, side, ends, slack = 0) => answers(p, side, slack, () => ends),
    overOwn: (p, side, slack = 0) => answers(p, side, slack, (round) => round.ends),
    nearest: (p, side, slack = 0) => closest(p).some(({ round, foot }) => within(round, p, foot, side, round.ends, slack)),
  };
}

/** Whether a fillet cut off, or filled up, a part of a face that it left the rest of, and that part does not lie in the
 *  wedge between the round and the faces it runs between: a boss that stands out over the round and reaches into a notch
 *  beside it keeps only what is in the notch. The faces that are gone whole are for notchesTaken to tell. */
function cutsPartOff({ faces, owners }: Skin, round: Rounded): boolean {
  const { shape: result, images, chain } = round;
  return withTemps((temps) => {
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const rounded = owners.filter((x) => chain.some((e) => x.edge.IsSame(e)));
    const beside = new Set(rounded.flatMap((x) => x.faces));
    const now = explore(result.wrapped as unknown as Occ, "TopAbs_FACE").map(keep);
    const changed = new Set([...faces.keys()].filter((k) => !beside.has(k) && images[k]!.length && !images[k]!.some((f) => now[f]!.IsSame(faces[k]!))));
    if (!changed.size) return false;
    const isLeft = edgeFinder(explore(result.wrapped as unknown as Occ, "TopAbs_EDGE").map(keep));
    const { overOwn, nearest, boundsAt } = roundWedges({ faces, owners }, now, round, temps);
    const places = [
      ...owners.filter((x) => x.faces.some((k) => changed.has(k)) && isLeft(x.edge) === undefined)
        .map((x) => ({ of: x.faces, faces: [], edges: [x], at: spread(edgePoints(x.edge)) })),
      ...[...changed].filter((k) => bulges(faces[k]!)).map((k) => ({
        of: [k], faces: [k], edges: [],
        at: spread(facePlaces(faces[k]!)).map(([u, v]) => pointOnFace(cast(faces[k]! as never) as unknown as ReplicadFace, u, v)).filter((p) => p !== null),
      })),
    ];
    // A place on what is left of its face was not cut off: most are, and which round is nearest to a place, and whether it
    // lies in the wedge there, takes the kernel far longer to tell. Of the hundreds along the edge where two surfaces meet
    // some do: a part between two of them stands out over the surfaces near it, and farthestPoints looks at all.
    const points = places.flatMap(({ of, faces: bulging, edges, at }) => {
      const cut = of.filter((k) => changed.has(k)), left = cut.flatMap((k) => images[k]!.map((f) => now[f]!));
      const slack = edgeSlack([...cut.map((k) => faces[k]!), ...left]);
      const isOff = (p: Vec3) => !left.some((f) => pointDistance(f, p) <= SKIN_TOLERANCE_MM + slack);
      const far = bulging.length || edgeParts(edges[0]!.edge) > STRAIGHT_PARTS ? farthestPoints(faces, bulging, edges, boundsAt(at)) : [];
      return distinctPoints([...at, ...far]).filter(isOff).map((p) => ({ p, slack }));
    });
    // Where the round ends in a groove, a place beside it is straight over no round, or over another one far below.
    const inWedge = (p: Vec3, side: FaceSide, slack: number) => nearest(p, side, slack) || overOwn(p, side, slack).includes(true);
    // Asked first for the side the first round is on: the solid itself takes the kernel long to ask where it has a thread.
    const [first] = rounded.filter((x) => x.faces.length === 2);
    const usual: FaceSide = first && !isConvex(first.edge, faces[first.faces[0]!]!, faces[first.faces[1]!]!) ? "before" : "behind";
    const { depth } = solidSides(result, keep);
    return points.some(({ p, slack }) => {
      if (inWedge(p, usual, slack)) return false;
      const deep = depth(p);
      if (Math.abs(deep) <= SKIN_TOLERANCE_MM + slack) return false;
      const side: FaceSide = deep < 0 ? "behind" : "before";
      return side === usual || !inWedge(p, side, slack);
    });
  });
}

/** Whether the faces `gone` of the input, none of which the round takes by itself (takenByRound), are notches, slots or
 *  holes that lie wholly in the material it takes away; at an inside edge, ribs that lie wholly in what it puts on. That is
 *  the wedge between the round and the two faces it runs between. Such a part lies behind every face beside a rounded edge
 *  that it ends on (a rib in front), straight over the round, on the round's side of the other faces it ends on, and every
 *  face of it lies outside the result (a rib's inside). A boss the round lost lies in front of the face it stood on; a tab
 *  on the end of the body, flush with its top, past the round's end. */
function notchesTaken({ faces, owners }: Skin, gone: readonly number[], rounded: Rounded): boolean {
  const { shape: result, chain } = rounded;
  return withTemps((temps) => {
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const beside = new Set(owners.filter((x) => chain.some((e) => x.edge.IsSame(e))).flatMap((x) => x.faces));
    if (gone.some((k) => beside.has(k))) return false;
    const { offSkin, depth } = solidSides(result, keep);
    const around = (face: Occ) => outlinePoints(face, keep);
    const now = explore(result.wrapped as unknown as Occ, "TopAbs_FACE").map(keep);
    const { lie, along, over, nearest } = roundWedges({ faces, owners }, now, rounded, temps);
    const helical = [...gone.map((k) => faces[k]!), ...now].some((f) => screwSurface(cast(f as never) as unknown as ReplicadFace));
    const left = new Set(gone);
    while (left.size) {
      // The faces that hang together, and the edges they end at on a face beside a rounded edge.
      const part = new Set([[...left][0]!]);
      for (const k of part) for (const x of owners) if (x.faces.includes(k)) for (const f of x.faces) if (left.has(f)) part.add(f);
      for (const k of part) left.delete(k);
      const bulging = [...part].filter((k) => bulges(faces[k]!));
      const neighbours = [...new Set(owners.flatMap(({ faces: [a, b] }) => (a === undefined || b === undefined || part.has(a) === part.has(b) ? [] : [part.has(a) ? b : a])))];
      const edges = owners.filter((x) => x.faces.some((k) => part.has(k)));
      const inside = (k: number, places: readonly (readonly [number, number])[]) =>
        places.map(([u, v]) => pointOnFace(cast(faces[k]! as never) as unknown as ReplicadFace, u, v)).filter((p) => p !== null);
      const fine = bulging.map((k) => facePlaces(faces[k]!)), alongEdges = edges.map((x) => edgePoints(x.edge));
      // Where the body's end leans over, the wedge reaches past the round there: a part behind all it ends on is no tab,
      // nor is a cavity that ends on nothing.
      const others = neighbours.filter((k) => !beside.has(k));
      // A point past the stretch of a curved one of them is behind it or not by what the nearest round runs between.
      const known = (p: Vec3) => neighbours.every((k) => heightOver(faces[k]!, p) !== null);
      const past = (p: Vec3, side: FaceSide) => (side === "before" ? -depth(p) : depth(p));
      const slack = edgeSlack([...part].map((k) => faces[k]!));
      /** The side of the faces beside a rounded edge that the points lie on, null when the round does not take them all. */
      const taken = (points: readonly Vec3[]): FaceSide | null => {
        // Behind such a face or in front of it with every point: a boss in a notch can stand out of it. A cavity that ends
        // on none lies in the material.
        const ends = neighbours.filter((k) => beside.has(k)).map((k) => lie(points, k, slack));
        const side = ends[0] ?? "behind";
        if (side === "across" || ends.some((x) => x !== side)) return null;
        const behindAll = (ends.length || !neighbours.length) && neighbours.every((k) => lie(points, k, slack) === side);
        // A rounded edge that ran on along the part ends at it; a tab beside that one is a feature of its own.
        const ranOn = points.some((p) => chain.some((e) => dist(nearestOn(e, p) ?? [Infinity, 0, 0], p) < LIE_TOLERANCE_MM));
        const inWedge = (p: Vec3) => over(p, side, others, slack).includes(true) || (ranOn && along(p, side, slack)) || (behindAll && (known(p) || nearest(p, side, slack)));
        return points.every((p) => inWedge(p) && past(p, side) <= SKIN_TOLERANCE_MM + slack) ? side : null;
      };
      // Where there are hundreds of places to look at, a few of them tell most parts that stay.
      const many = fine.some((x) => x.length > FACE_SAMPLES.length) || alongEdges.some((x) => x.length > MOST_PLACES);
      if (many && !taken([...alongEdges.flatMap((x) => spread(x)), ...bulging.flatMap((k) => inside(k, FACE_SAMPLES))])) return false;
      const inner = bulging.map((k, i) => inside(k, fine[i]!));
      if (inner.some((at) => !at.length)) return false;
      const farthest = farthestPoints(faces, [...part], edges, neighbours);
      const side = taken(distinctPoints([...alongEdges.flat(), ...inner.flat(), ...farthest]));
      if (!side) return false;
      if (bulging.some((k) => {
        const p = extremePoint(faces[k]!, (x) => past(x, side));
        return !p || past(p, side) > SKIN_TOLERANCE_MM + slack;
      })) return false;
      for (const k of part) {
        // What of the face is on the wrong side of the result's skin: none of it may be farther off than the skin is exact.
        const rest = clippedFace(side === "behind" ? "common" : "cut", faces[k]!, result, helical).map(keep);
        const at = rest.flatMap((f) => [strictInsidePoint(cast(f as never) as unknown as ReplicadFace), ...around(f)]).filter((p) => p !== null);
        if (distinctPoints(at).some((p) => offSkin(p) > SKIN_TOLERANCE_MM + slack)) return false;
      }
    }
    return true;
  });
}

/** Surfaces made of straight lines. */
const RULED_SURFACES: readonly string[] = ["PLANE", "CYLINDRE", "CONE", "EXTRUSION_SURFACE"];

/** Whether a face can bulge out between its edges, as half a ball does whose only edge lies flat on the body. */
function bulges(face: Occ): boolean {
  return !RULED_SURFACES.includes((cast(face as never) as unknown as ReplicadFace).geomType);
}

/** Into how many parts an edge is split to look at the places between them: a straight one, a curved one, and each span of
 *  a spline, whose curve can turn in every one of them. */
const STRAIGHT_PARTS = 4, CURVED_PARTS = 24, SPAN_PARTS = 12;

/** The most spans of a spline that are looked at one by one: the edge where two surfaces meet has hundreds, and so has a
 *  scanned surface. One with more gets as many places as this many spans, spread evenly. */
const MOST_SPANS = 40;

/** The most places on an edge or a face that the result is asked about one by one. */
const MOST_PLACES = 100;

/** Into how many parts an edge is split to look at the places between them. */
function edgeParts(edge: Occ): number {
  const { geomType } = cast(edge as never) as unknown as ReplicadEdge;
  if (geomType === "LINE") return STRAIGHT_PARTS;
  if (geomType !== "BSPLINE_CURVE") return CURVED_PARTS;
  return withTemps((temps) => {
    const o = occ();
    const e = o.TopoDS.Edge(edge);
    temps.push(e);
    const curve = new o.BRepAdaptor_Curve(e);
    temps.push(curve);
    return Math.max(CURVED_PARTS, SPAN_PARTS * Math.min(Number(curve.NbKnots()) - 1, MOST_SPANS));
  });
}

/** The most places along one range of a face's parameters that are looked at. */
const MOST_LINES = 4 * MOST_SPANS;

/** The places from 0 to 1 along each range of a face's parameters to look at it at: `parts` parts of it, and `perSpan` parts
 *  of each span of a spline, which can bulge out in every one of them. */
function parameterLines(face: Occ, parts: number, perSpan: number): [number[], number[]] {
  const f = cast(face as never) as unknown as ReplicadFace;
  const even = (n: number) => Array.from({ length: Math.min(n, MOST_LINES) + 1 }, (_, i) => i / Math.min(n, MOST_LINES));
  if (f.geomType !== "BSPLINE_SURFACE") {
    // A spline turned or drawn out: its edges have as many spans.
    const spans = [...RULED_SURFACES, "SPHERE", "TORUS"].includes(f.geomType) ? 1 : withTemps((temps) => {
      const edges = explore(face, "TopAbs_EDGE");
      temps.push(...edges);
      return Math.max(1, ...edges.map((e) => edgeParts(e) / SPAN_PARTS));
    });
    const lines = even(Math.max(parts, perSpan * spans));
    return [lines, lines];
  }
  return withTemps((temps) => {
    const o = occ();
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const spline = keep(keep(new o.BRepAdaptor_Surface(keep(o.TopoDS.Face(face)), true)).BSpline());
    const { uMin, uMax, vMin, vMax } = f.UVBounds;
    const lines = (count: number, knot: (k: number) => number, min: number, max: number) => {
      const ends = [0, ...Array.from({ length: count }, (_, i) => (knot(i + 1) - min) / (max - min)).filter((t) => t > EPS && t < 1 - EPS), 1];
      const each = Math.max(perSpan, Math.ceil(parts / (ends.length - 1)));
      if ((ends.length - 1) * each > MOST_LINES) return even(MOST_LINES);
      return [0, ...ends.slice(1).flatMap((end, i) => Array.from({ length: each }, (_, n) => ends[i]! + ((end - ends[i]!) * (n + 1)) / each))];
    };
    return [lines(Number(spline.NbUKnots()), (k) => Number(spline.UKnot(k)), uMin, uMax), lines(Number(spline.NbVKnots()), (k) => Number(spline.VKnot(k)), vMin, vMax)];
  });
}

/** Where a face that bulges out between its edges is looked at first: FACE_SAMPLES, and places in every span of one with
 *  several. */
function facePlaces(face: Occ): readonly (readonly [number, number])[] {
  const [us, vs] = parameterLines(face, 4, 2);
  return us.length > 5 || vs.length > 5 ? [...FACE_SAMPLES, ...us.flatMap((u) => vs.map((v) => [u, v] as const))] : FACE_SAMPLES;
}

/** Places along an edge, both its ends among them. */
function edgePoints(edge: Occ): Vec3[] {
  const e = cast(edge as never) as unknown as ReplicadEdge, parts = edgeParts(edge);
  return Array.from({ length: parts + 1 }, (_, i) => tuple(e.pointAt(i / parts)));
}

/** At most MOST_PLACES of some places, spread evenly over them. */
function spread<T>(places: readonly T[]): T[] {
  return places.filter((_, i) => i % Math.ceil(places.length / MOST_PLACES) === 0);
}

/** Places along the edges of a face, their handles for `keep`. */
function outlinePoints(face: Occ, keep: (x: Occ) => Occ): Vec3[] {
  return explore(face, "TopAbs_EDGE").flatMap((e) => edgePoints(keep(e)));
}

/** The places on a curved edge where `value` is greatest: from every place of edgeParts that is no lower than those beside
 *  it uphill in ever smaller steps. None on a straight edge, where an end is. */
function extremePointsOnEdge(edge: Occ, value: (p: Vec3) => number): Vec3[] {
  const e = cast(edge as never) as unknown as ReplicadEdge, parts = edgeParts(edge);
  if (parts === STRAIGHT_PARTS) return [];
  const at = (t: number) => {
    const p = tuple(e.pointAt(t));
    return { t, p, value: value(p) };
  };
  const places = Array.from({ length: parts + 1 }, (_, i) => at(i / parts));
  return places.filter((x, i) => x.value >= (places[i - 1]?.value ?? -Infinity) && x.value >= (places[i + 1]?.value ?? -Infinity) && x.value > -Infinity).map((top) => {
    let best = top;
    for (let step = 0.5 / parts; step > 1e-7; step /= 2) {
      for (const t of [best.t - step, best.t + step]) {
        const next = t < 0 || t > 1 ? best : at(t);
        if (next.value > best.value) best = next;
      }
    }
    return best.p;
  });
}

/** The places of some faces and edges of a skin that stand farthest over each of its surfaces `under`, and farthest below
 *  it: on a curved edge, or on a face that bulges out between its edges, such a place can lie between those that are looked
 *  at. What lies on a surface stands nowhere off it. */
function farthestPoints(skin: readonly Occ[], some: readonly number[], edges: Skin["owners"], under: readonly number[]): Vec3[] {
  const bulging = some.filter((k) => bulges(skin[k]!));
  return under.flatMap((k) => {
    // Most places are asked about for either side.
    const heights = new Map<string, number | null>();
    return [1, -1].flatMap((sign) => {
      const height = (p: Vec3) => {
        const key = p.join();
        if (!heights.has(key)) heights.set(key, heightOver(skin[k]!, p));
        return sign * (heights.get(key) ?? -Infinity * sign);
      };
      return [
        ...edges.filter((e) => !e.faces.includes(k)).flatMap((e) => extremePointsOnEdge(e.edge, height)),
        ...bulging.filter((f) => f !== k).map((f) => extremePoint(skin[f]!, height)).filter((p) => p !== null),
      ];
    });
  });
}

/** The place on a face where `value` is greatest, to a hundred-thousandth of the face: from the best sample uphill in ever smaller
 *  steps. Null when no sample lies on the face. */
function extremePoint(face: Occ, value: (p: Vec3) => number): Vec3 | null {
  const f = cast(face as never) as unknown as ReplicadFace;
  let best: { readonly u: number; readonly v: number; readonly p: Vec3; readonly value: number } | null = null;
  const better = (u: number, v: number): boolean => {
    if (u < 0 || u > 1 || v < 0 || v > 1) return false;
    const p = tuple(f.pointOnSurface(u, v)), here = value(p);
    if ((best && here <= best.value) || !pointOnFace(f, u, v)) return false;
    best = { u, v, p, value: here };
    return true;
  };
  for (const [u, v] of facePlaces(face)) better(u, v);
  for (let step = 0.125; best && step > 1e-5; step /= 2) {
    // A few steps of each size: more only where the last ones went uphill.
    for (let k = 0; k < 8; k++) {
      const { u, v }: { u: number; v: number } = best;
      if (![[step, 0], [-step, 0], [0, step], [0, -step]].some(([du, dv]) => better(u + du!, v + dv!))) break;
    }
  }
  return (best as { p: Vec3 } | null)?.p ?? null;
}

/** Each of `points` once: an edge is sampled with either of the faces it joins, a corner with every edge that ends there. */
function distinctPoints(points: readonly Vec3[]): Vec3[] {
  return [...new Map(points.map((p) => [pointText(p), p])).values()];
}

/** The planes of flat faces by their handle, null for a face that is not flat: a check asks for the same few planes
 *  thousands of times. */
const planes = new WeakMap<Occ, { readonly at: Vec3; readonly normal: Vec3 } | null>();

/** The plane a flat face lies on, its normal out of the material. */
function planeOf(face: Occ): { readonly at: Vec3; readonly normal: Vec3 } | null {
  let plane = planes.get(face);
  if (plane === undefined) {
    const f = cast(face as never) as unknown as ReplicadFace;
    const at = f.geomType === "PLANE" ? tuple(f.pointOnSurface(0.5, 0.5)) : null;
    plane = at && { at, normal: faceNormalNear(face, at) };
    planes.set(face, plane);
  }
  return plane;
}

/** How far a point lies in front of the surface a face lies on, negative behind it, where the material is. Null where a
 *  curved surface says nothing about it: the nearest point of the surface lies past the face's own stretch of it (the flat
 *  side a rounded corner runs into), or there is no single nearest one (on a cylinder's axis). With `beyond` the surface
 *  counts past that stretch as well. */
function heightOver(face: Occ, p: Vec3, beyond = false): number | null {
  const plane = planeOf(face);
  if (plane) return dot([p[0] - plane.at[0], p[1] - plane.at[1], p[2] - plane.at[2]], plane.normal);
  const f = cast(face as never) as unknown as ReplicadFace;
  const { uMin, uMax, vMin, vMax } = f.UVBounds;
  let uv: [number, number];
  try {
    uv = surfaceParameters(face, p);
  } catch (e) {
    if (e instanceof WebAssembly.RuntimeError || trapped) throw e;
    return null;
  }
  const within = (t: number, min: number, max: number) => [t - 2 * Math.PI, t, t + 2 * Math.PI].some((x) => x > min - 1e-6 && x < max + 1e-6);
  if (!beyond && !(within(uv[0], uMin, uMax) && within(uv[1], vMin, vMax))) return null;
  const { at: foot, normal } = surfaceAt(face, uv[0], uv[1]);
  return dot([p[0] - foot[0], p[1] - foot[1], p[2] - foot[2]], normal);
}

/** How near a solid's skin OCCT counts a point as on it (BRepExtrema_DistShapeShape's search for one inside a solid). */
const INSIDE_TOLERANCE_MM = 1e-3;

/** How far a point may lie past a face it is said to be behind, in mm: what the kernel's own places are exact to. */
const LIE_TOLERANCE_MM = EPS;

/** How exactly a boolean's cut follows a solid's skin, with room to spare: it leaves nothing at all of a rightly taken notch. */
const SKIN_TOLERANCE_MM = 1e-5;

/** The most that the kernel's own word for how far an edge lies off its faces is believed. */
const EDGE_SLACK_MOST_MM = 1e-2;

/** How far, by the kernel's own word, the edges of some faces can lie off the surfaces they join: next to nothing between
 *  flat and round faces, 1e-4 mm on a free-form one and now and then 1e-2. A place on such an edge is no more exact than that. */
function edgeSlack(faces: readonly Occ[]): number {
  return withTemps((temps) => {
    const o = occ();
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const off = faces.flatMap((f) => explore(f, "TopAbs_EDGE").map((e) => Number(o.BRep_Tool.Tolerance(keep(o.TopoDS.Edge(keep(e)))))));
    return Math.min(EDGE_SLACK_MOST_MM, Math.max(0, ...off));
  });
}

/** Whether the material's corner along the edge between two faces is an outer one. */
function isConvex(edge: Occ, a: Occ, b: Occ): boolean {
  const e = cast(edge as never) as unknown as ReplicadEdge;
  const at = tuple(e.pointAt(0.5));
  const side = unit(cross(faceNormalNear(b, at), unit(tuple(e.tangentAt(0.5)))));
  const off = (k: number) => pointDistance(b, [at[0] + k * side[0], at[1] + k * side[1], at[2] + k * side[2]]);
  // Which way b runs from the edge: behind a at an outer corner.
  return dot(side, faceNormalNear(a, at)) * (off(1e-3) <= off(-1e-3) ? 1 : -1) < 0;
}

/** Whether a fillet's result is a closed solid whose faces OCCT's checker finds sound, but for two things it calls invalid
 *  that are no fault of the fillet: a face that was so before it, and a face whose outline only touches itself (a round
 *  that ends just where a hole beside it begins). */
function soundFaces(input: Shape3D, shape: Shape3D, faces: readonly Occ[], images: readonly (readonly number[])[], temps: Occ[]): boolean {
  // OCCT's checker calls a solid with a face missing valid.
  const open = freeEdgeShapes(shape.wrapped as unknown as Occ);
  temps.push(...open);
  if (open.length) return false;
  if (validShape(shape)) return true;
  const o = occ();
  const invalid = (of: Shape3D, fs: readonly Occ[]): number[] => {
    const check = new o.BRepCheck_Analyzer(of.wrapped, true);
    temps.push(check);
    return [...fs.keys()].filter((k) => !check.IsValid(fs[k]!));
  };
  const inputFaces = explore(input.wrapped as unknown as Occ, "TopAbs_FACE");
  temps.push(...inputFaces);
  const before = validShape(input) ? null : new Set(invalid(input, inputFaces).flatMap((k) => images[k]!));
  const now = invalid(shape, faces).filter((k) => !before?.has(k));
  if (!now.length && !before) return false;
  return now.every((k) => outlineOnlyTouches(faces[k]!, temps));
}

/** Whether the edges of a face touch somewhere but at their ends, and cross or overlap nowhere. */
function outlineOnlyTouches(face: Occ, temps: Occ[]): boolean {
  const o = occ();
  const edges = explore(face, "TopAbs_EDGE").map((edge) => {
    const box = new o.Bnd_Box();
    o.BRepBndLib.Add(edge, box, false);
    temps.push(edge, box);
    return { edge, box };
  });
  let touches = false;
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const a = edges[i]!, b = edges[j]!;
      if (a.edge.IsSame(b.edge) || a.box.IsOut(b.box) || told(shapeDistance(a.edge, b.edge)) >= EPS) continue;
      const points = touchPoints(a.edge, b.edge, true);
      if (points === null) return false;
      // Two edges that only follow each other share a corner and touch nowhere: that is no reason for an invalid face.
      if (points > 0) touches = true;
    }
  }
  return touches;
}

/** Where on an edge a point lies, from 0 at its start to 1 at its end as `pointAt` takes it, or null off the edge. */
function edgeParameter(edge: Occ, p: Vec3): number | null {
  const e = cast(edge as never) as unknown as ReplicadEdge;
  if (dist(tuple(e.startPoint), p) < EPS) return 0;
  if (dist(tuple(e.endPoint), p) < EPS) return 1;
  return withTemps((temps) => {
    const o = occ();
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const d = keep(new o.BRepExtrema_DistShapeShape(edge, keep(keep(new o.BRepBuilderAPI_MakeVertex(keep(new o.gp_Pnt(...p)))).Vertex())));
    if (!d.IsDone() || !(Number(d.Value()) < EPS)) return null;
    const curve = keep(new o.BRepAdaptor_Curve(keep(o.TopoDS.Edge(edge))));
    const first = Number(curve.FirstParameter()), last = Number(curve.LastParameter());
    return (Number(d.ParOnEdgeS1(1).t) - first) / (last - first);
  });
}

/** The sine of the angle under which two curves that meet can count as running the same way there. */
const TOUCH_SINE = 0.01;

/** How far two curves that touch may overlap, in mm. A true touch measures below 1e-12; this leaves room for a design whose
 *  numbers are rounded. */
const TOUCH_DEPTH_MM = EPS;

/** The shortest way from a point where two curves meet at which their distance still tells an overlap, in mm. */
const OVERLAP_STEP_MM = 0.01;

/** How far on, in parts of the edge, two curves that touch are looked at to have parted. */
const PART_STEPS = [0.02, 0.04, 0.08, 0.16, 0.32];

/** Two places nearer to each other are one to OCCT (Precision::Confusion), in mm. */
const SAME_POINT_MM = 1e-7;

/** The place `t` of an edge, from 0 to 1, a closed edge running on past its start; null past an end. */
function onEdge(e: ReplicadEdge, t: number): number | null {
  if (e.isClosed) return t - Math.floor(t);
  return t < 0 || t > 1 ? null : t;
}

/** Whether two faces that meet do so only where they touch (touchPoints), and neither runs through the other between
 *  those places: the wall of a bore that is wider in its middle than at its ends. */
function onlyTouch(a: Occ, b: Occ): boolean {
  return touchPoints(a, b, false) !== null && !([[a, b], [b, a]] as const).some(([x, y]) => reachesPast(x, y, 1) && reachesPast(x, y, -1));
}

/** Into how many parts each range of a face's parameters is cut to look for the places nearest to passing another face, and
 *  each span of a spline surface at least. */
const REACH_GRID = 12, REACH_SPAN = 4;

/** How many of these places are followed uphill, and one more for each span of the surface. */
const REACH_STARTS = 4;

/** Whether a place on `face` lies in front of `other` (`sign` 1) or behind it (−1), straight over it, by more than two
 *  faces that touch may overlap. */
function reachesPast(face: Occ, other: Occ, sign: 1 | -1): boolean {
  const f = cast(face as never) as unknown as ReplicadFace;
  const over = (u: number, v: number): number => {
    if (u < 0 || u > 1 || v < 0 || v > 1) return -Infinity;
    const p = tuple(f.pointOnSurface(u, v));
    const foot = nearestOn(other, p);
    if (!foot) throw new Error("the kernel could not tell how two faces of the rounded body lie to each other");
    const n = faceNormalNear(other, foot);
    const off: Vec3 = [p[0] - foot[0], p[1] - foot[1], p[2] - foot[2]];
    return Math.hypot(...cross(off, n)) < LIE_TOLERANCE_MM ? sign * dot(off, n) : -Infinity;
  };
  const past = (value: number, u: number, v: number) => value > TOUCH_DEPTH_MM && pointOnFace(f, u, v) !== null;
  const [us, vs] = parameterLines(face, REACH_GRID, REACH_SPAN);
  const size = us.length;
  const grid: number[] = [];
  for (const v of vs) {
    for (const u of us) {
      const here = over(u, v);
      if (past(here, u, v)) return true;
      grid.push(here);
    }
  }
  const around = (k: number) => [-1, 0, 1].flatMap((dv) => [-1, 0, 1].map((du) => [(k % size) + du, Math.floor(k / size) + dv] as const))
    .filter(([i, j]) => i >= 0 && i < size && j >= 0 && j < vs.length).map(([i, j]) => grid[j * size + i]!);
  const tops = [...grid.keys()].filter((k) => grid[k]! > -Infinity && around(k).every((x) => x <= grid[k]!)).sort((a, b) => grid[b]! - grid[a]!);
  const gap = (lines: readonly number[], i: number) => Math.max((lines[i + 1] ?? 0) - lines[i]!, lines[i]! - (lines[i - 1] ?? 1));
  return tops.slice(0, REACH_STARTS + Math.max(size, vs.length) - REACH_GRID - 1).some((k) => {
    const i = k % size, j = Math.floor(k / size);
    let u = us[i]!, v = vs[j]!, best = grid[k]!;
    for (let step = 0.5; step > 1e-4; step /= 2) {
      const du = step * gap(us, i), dv = step * gap(vs, j);
      // A few steps of each size: more only where the last ones went uphill.
      for (let n = 0; n < 8; n++) {
        let moved = false;
        for (const [a, b] of [[du, 0], [-du, 0], [0, dv], [0, -dv]] as const) {
          const here = over(u + a, v + b);
          if (here <= best) continue;
          [u, v, best, moved] = [u + a, v + b, here, true];
          if (past(best, u, v)) return true;
        }
        if (!moved) break;
      }
    }
    return false;
  });
}

/** How deep the curves of two edges overlap that meet at parameter `t` of the first, running nearly the same way there.
 *  From how far the first is off the second a short way before and after that point: by the angle between them once to the
 *  one side and once to the other, by their curvature both times to the same. Two large curves cross at a tiny angle and
 *  still overlap by much. */
function overlapDepth({ e, t }: { readonly e: ReplicadEdge; readonly t: number }, other: Occ): number {
  const theirs = cast(other as never) as unknown as ReplicadEdge;
  const off = (t: number): Vec3 | null => {
    const at = onEdge(e, t);
    if (at === null) return null;
    const p = tuple(e.pointAt(at));
    const foot = nearestOn(other, p);
    const along = foot && edgeParameter(other, foot);
    // Past the end of the other edge its nearest point is that end, and says nothing.
    return !foot || along === null || (!theirs.isClosed && (along <= 0 || along >= 1)) ? null : [p[0] - foot[0], p[1] - foot[1], p[2] - foot[2]];
  };
  // A short way on the shorter of the two, so that neither turns far on it.
  let step = 0.02 * Math.min(1, theirs.length / e.length);
  let before = off(t - step), after = off(t + step);
  // Near an end of either edge both sides are there only a shorter way off.
  while ((!before || !after) && step * e.length > 2 * OVERLAP_STEP_MM) {
    step /= 2;
    [before, after] = [off(t - step), off(t + step)];
  }
  const depth = (angle: number, curve: number) => angle ** 2 / (4 * Math.max(Math.abs(curve), 1e-12));
  const signed = (v: Vec3, as: Vec3) => Math.hypot(...v) * Math.sign(dot(as, v));
  if (before && after) {
    const a = signed(before, before), b = signed(after, before);
    return depth((a - b) / 2, (a + b) / 2);
  }
  // At the very end there is only one side: the same from one step and two steps that way.
  for (const way of [step, -step]) {
    const one = off(t + way), two = off(t + 2 * way);
    if (!one || !two) continue;
    const a = signed(one, one), b = signed(two, one);
    return depth((4 * a - b) / 2, (b - 2 * a) / 2);
  }
  // Too short to tell, or both end here: no touch that is known to be one.
  return Infinity;
}

/** An edge and a place on it, from 0 to 1. */
interface EdgePlace {
  readonly shape: Occ;
  readonly e: ReplicadEdge;
  readonly t: number;
}

/** Whether a corner, where the edges `ends` of one shape end, only touches the edge `along` of `other`: none of them runs
 *  on along that edge, nor, where `other` is a face, over it. */
function cornerTouches(ends: readonly EdgePlace[], along: EdgePlace, p: Vec3, other: Occ, isFace: boolean): boolean {
  const u = unit(tuple(along.e.tangentAt(along.t)));
  const ways = ends.map(({ e, t }) => scale3(unit(tuple(e.tangentAt(t))), t === 0 ? 1 : -1));
  if (ways.some((d) => Math.hypot(...cross(d, u)) <= TOUCH_SINE)) return false;
  if (!isFace) return true;
  const n = faceNormalNear(other, p), side = unit(cross(n, u));
  const off = (k: number) => told(pointDistance(other, add(p, side, k)));
  const onto = off(1e-3) <= off(-1e-3) ? 1 : -1;
  return ways.every((d) => Math.abs(dot(d, n)) > TOUCH_SINE || onto * dot(d, side) < 0);
}

/** At how many points two edges or faces that meet touch, or null when they meet in another way: they touch where an edge of
 *  one meets an edge of the other at a single point, both running the same way there, or where a corner of one lies on an
 *  edge of the other (cornerTouches). With `ends`, for edges, corners the two share are passed over. */
function touchPoints(a: Occ, b: Occ, ends: boolean): number | null {
  const o = occ();
  return withTemps((temps) => {
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const d = keep(new o.BRepExtrema_DistShapeShape(a, b));
    if (!d.IsDone()) return null;
    const [as, bs] = [a, b].map((x) => explore(x, "TopAbs_EDGE").map(keep)) as [Occ[], Occ[]];
    let points = 0;
    const faces = !ends;
    const [av, bv] = ends ? [a, b].map((x) => explore(x, "TopAbs_VERTEX").map(keep)) as [Occ[], Occ[]] : [[], []];
    const corners = av.filter((v) => bv.some((w) => w.IsSame(v)));
    for (let n = 1; n <= Number(d.NbSolution()); n++) {
      const at = keep(d.PointOnShape1(n));
      const p: Vec3 = [Number(at.X()), Number(at.Y()), Number(at.Z())];
      if (corners.some((v) => told(pointDistance(v, p)) < EPS)) continue;
      const through = (edges: readonly Occ[]): EdgePlace[] => edges.flatMap((shape) => {
        const t = edgeParameter(shape, p);
        return t === null ? [] : [{ shape, e: cast(shape as never) as unknown as ReplicadEdge, t }];
      });
      const ours = through(as), theirs = through(bs);
      const touch = ours.some((x) => theirs.some((y) => {
        const [u, v] = [x, y].map(({ e, t }) => unit(tuple(e.tangentAt(t)))) as [Vec3, Vec3];
        if (Math.hypot(...cross(u, v)) > TOUCH_SINE || overlapDepth(x, y.shape) > TOUCH_DEPTH_MM) return false;
        // At a point, not along a stretch: to either side they part, two curves of nearly the same radius only farther on.
        return [-1, 1].every((way) => onEdge(x.e, x.t + way * PART_STEPS[0]!) === null || PART_STEPS.some((step) => {
          const t = onEdge(x.e, x.t + way * step);
          return t !== null && told(pointDistance(y.shape, tuple(x.e.pointAt(t)))) >= SAME_POINT_MM;
        }));
      }));
      const isEnd = ({ e, t }: EdgePlace) => !e.isClosed && (t === 0 || t === 1);
      const corner = () => ([[ours, theirs, b], [theirs, ours, a]] as const).some(([ends, [along, ...more], other]) =>
        ends.length > 0 && ends.every(isEnd) && along !== undefined && !more.length && !isEnd(along) && cornerTouches(ends, along, p, other, faces));
      if (!touch && !corner()) return null;
      points++;
    }
    return points;
  });
}

/** A hole, pocket or boss of a body as a solid of its own: the faces that stand inside an opening of another face, and a
 *  cap on each such opening. */
interface Feature {
  readonly shape: Shape3D;
  /** Per face of `shape` its role, CAP for a cap. */
  readonly roles: readonly string[];
  /** The body's faces it is made of, by index. */
  readonly faces: ReadonlySet<number>;
  /** Whether it is a cavity (a hole or pocket), not a boss. */
  readonly cavity: boolean;
}

/** The role of a cap while a fillet is built. No step can give a face this one. */
const CAP = "\0cap";

/** Which of `edges` an edge is, by index, or undefined. */
function edgeFinder(edges: readonly Occ[]): (e: Occ) => number | undefined {
  const o = occ();
  const hashOf = (e: Occ) => Number(o.ReplicadShapeHasher.HashCode(e, HASH_CODE_MAX));
  const buckets = new Map<number, number[]>();
  edges.forEach((e, k) => {
    const h = hashOf(e);
    buckets.set(h, [...(buckets.get(h) ?? []), k]);
  });
  return (e) => buckets.get(hashOf(e))?.find((k) => edges[k]!.IsSame(e));
}

/** The holes, pockets and bosses of `shape` whose opening on a face OCCT's fillet dropped, or null when one of them does
 *  not stand clear of the rounded edges (or of the faces beside them). Their shapes go into `temps`. */
function droppedFeatures(shape: Shape3D, rounded: Rounded, roleOf: (face: number) => string, temps: Occ[]): Feature[] | null {
  const o = occ();
  const keep = (x: Occ): Occ => (temps.push(x), x);
  const listOf = (of: Occ, type: "TopAbs_FACE" | "TopAbs_EDGE" | "TopAbs_WIRE"): Occ[] => explore(of, type).map(keep);
  const faces = listOf(shape.wrapped as unknown as Occ, "TopAbs_FACE");
  const result = listOf(rounded.shape.wrapped as unknown as Occ, "TopAbs_FACE");
  const owners = edgeOwners(faces, temps);
  const indexOf = edgeFinder(owners.map((x) => x.edge));
  const edgesOf = (of: Occ): number[] => listOf(of, "TopAbs_EDGE").map((e) => indexOf(e)).filter((k) => k !== undefined);

  // The openings: every wire of a face but its outer one.
  type Opening = { readonly face: number; readonly wire: Occ; readonly edges: readonly number[] };
  const openings: Opening[] = [];
  const openingAt = new Map<number, Opening>();
  faces.forEach((f, face) => {
    const wires = listOf(f, "TopAbs_WIRE");
    if (wires.length < 2) return;
    const outer = keep(o.BRepTools.OuterWire(keep(o.TopoDS.Face(f))));
    for (const wire of wires) {
      if (wire.IsSame(outer)) continue;
      const opening = { face, wire, edges: edgesOf(wire) };
      openings.push(opening);
      for (const e of opening.edges) openingAt.set(e, opening);
    }
  });
  const rounds = new Set(rounded.chain.map(indexOf));
  const beside = new Set([...rounds].flatMap((k) => (k === undefined ? [] : owners[k]!.faces)));
  // Whether an edge of a face is still on what became of it, looked up once for a face: it can have hundreds of openings.
  const finders = new Map<number, (e: Occ) => boolean>();
  const isLeft = (face: number, images: readonly Occ[]): ((e: Occ) => boolean) => {
    const known = finders.get(face);
    if (known) return known;
    const find = edgeFinder(images.flatMap((f) => listOf(f, "TopAbs_EDGE")));
    const left = (e: Occ) => find(e) !== undefined;
    finders.set(face, left);
    return left;
  };
  const dropped = openings.filter(({ face, edges }) => {
    if (edges.some((k) => rounds.has(k))) return false;
    const images = rounded.images[face]!.map((k) => result[k]!);
    if (images.some((f) => f.IsSame(faces[face]!))) return false;
    const left = isLeft(face, images);
    return !edges.some((k) => left(owners[k]!.edge));
  });

  const features: Feature[] = [];
  for (const from of dropped) {
    const start = from.edges.flatMap((k) => owners[k]!.faces.filter((f) => f !== from.face));
    if (features.some((x) => start.some((f) => x.faces.has(f)))) continue;
    // From the opening's walls on over every edge that is not an opening of the face beyond it.
    const own = new Set(start);
    const mouths = new Set([from]);
    for (const f of own) {
      for (const k of edgesOf(faces[f]!)) {
        for (const next of owners[k]!.faces) {
          const opening = openingAt.get(k);
          if (opening?.face === next) mouths.add(opening);
          else own.add(next);
        }
      }
    }
    if ([...own].some((f) => beside.has(f))) return null;
    const feature = featureSolid(faces, own, [...mouths].filter((m) => !own.has(m.face)), roleOf, temps);
    if (!feature) return null;
    features.push(feature);
  }
  // A boss on the floor of a pocket that went with it is part of the pocket.
  return features.filter((x) => !features.some((y) => y.faces.size > x.faces.size && [...x.faces].every((f) => y.faces.has(f))));
}

/** The faces `own` of a body closed by a cap on each of the openings they stand in, or null when they do not close.
 *  `capOf`: the role of the cap on a face. */
function featureSolid(faces: readonly Occ[], own: ReadonlySet<number>, mouths: readonly { readonly face: number; readonly wire: Occ }[], roleOf: (face: number) => string, temps: Occ[], capOf: (face: number) => string = () => CAP): Feature | null {
  const o = occ();
  const keep = (x: Occ): Occ => (temps.push(x), x);
  const sewing = keep(new o.BRepBuilderAPI_Sewing(1e-6, true, true, true, false));
  const parts: { face: Occ; role: string }[] = [...own].map((k) => ({ face: faces[k]!, role: roleOf(k) }));
  for (const { face, wire } of mouths) {
    const maker = keep(new o.BRepBuilderAPI_MakeFace(keep(o.BRep_Tool.Surface(keep(o.TopoDS.Face(faces[face]!)))), keep(o.TopoDS.Wire(wire)), true));
    if (!maker.IsDone()) return null;
    parts.push({ face: keep(maker.Face()), role: capOf(face) });
  }
  for (const p of parts) sewing.Add(p.face);
  sewing.Perform(keep(new o.Message_ProgressRange()));
  const shells = explore(keep(sewing.SewedShape()), "TopAbs_SHELL").map(keep);
  if (shells.length !== 1 || Number(sewing.NbFreeEdges()) > 0) return null;
  const solid = keep(keep(new o.BRepBuilderAPI_MakeSolid(keep(o.TopoDS.Shell(shells[0]!)))).Solid());
  o.BRepLib.OrientClosedSolid(solid);
  // cast makes a handle of its own.
  const shape = cast(solid as never) as unknown as Shape3D;
  keep(shape as unknown as Occ);
  const now = parts.map((p) => ({ face: keep(sewing.ModifiedSubShape(p.face)), role: p.role }));
  const faced = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE").map(keep);
  const roles = faced.map((f) => now.find((p) => p.face.IsSame(f))?.role);
  // A point on one of the faces. Any face will do, so a shallow wall that no sample hits passes the question on.
  let from = 0, at: Vec3 | null = null;
  while (from < own.size && !(at = strictInsidePoint(cast(parts[from]!.face as never) as unknown as ReplicadFace, EPS))) from++;
  if (!at || !validShape(shape) || roles.some((r) => r === undefined)) return null;
  // Out of the solid is out of a boss's material, and into the material round a cavity.
  const skin = faced.find((f) => f.IsSame(now[from]!.face))!;
  const cavity = dot(faceNormalNear(parts[from]!.face, at), faceNormalNear(skin, at)) < 0;
  return { shape, roles: roles as string[], faces: own, cavity };
}

// ---- The pocket, hole or boss that picked faces stand for (a pattern of faces) ----

/** The faces of a body and what lies beside them, as pickedTool walks them. */
interface FaceNet {
  readonly faces: readonly Occ[];
  /** Each edge of the body with the faces it is an edge of. */
  readonly owners: readonly { readonly edge: Occ; readonly faces: readonly number[] }[];
  /** The edges of a face, by index. */
  readonly edgesOf: (face: number) => readonly number[];
  /** The hole in face `face` that edge `edge` is part of, or undefined for an edge of its outline. */
  readonly opening: (face: number, edge: number) => FaceOpening | undefined;
}
interface FaceOpening {
  readonly face: number;
  readonly wire: Occ;
  readonly edges: readonly number[];
}

function faceNet(shape: Shape3D, temps: Occ[]): FaceNet {
  const o = occ();
  const keep = (x: Occ): Occ => (temps.push(x), x);
  const faces = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE").map(keep);
  const owners = edgeOwners(faces, temps);
  const indexOf = edgeFinder(owners.map((x) => x.edge));
  const edges = (of: Occ): number[] => [...new Set(explore(of, "TopAbs_EDGE").map(keep).map((e) => indexOf(e)).filter((k) => k !== undefined))];
  const known = new Map<number, { edges: readonly number[]; openings: ReadonlyMap<number, FaceOpening> }>();
  const read = (face: number) => {
    const before = known.get(face);
    if (before) return before;
    const wires = explore(faces[face]!, "TopAbs_WIRE").map(keep), openings = new Map<number, FaceOpening>();
    if (wires.length > 1) {
      const outer = keep(o.BRepTools.OuterWire(keep(o.TopoDS.Face(faces[face]!))));
      for (const wire of wires) {
        if (wire.IsSame(outer)) continue;
        const opening = { face, wire, edges: edges(wire) };
        for (const e of opening.edges) openings.set(e, opening);
      }
    }
    const made = { edges: edges(faces[face]!), openings };
    known.set(face, made);
    return made;
  };
  return { faces, owners, edgesOf: (face) => read(face).edges, opening: (face, edge) => read(face).openings.get(edge) };
}

/** The share of a tool's volume by which its overlap with the body may miss what it must be. */
const TOOL_VOLUME = 1e-4;

/** GeometryKernel.faceSetTool of one solid. */
function pickedTool(shape: Shape3D, picked: readonly number[], roles: readonly string[]): FaceSetTool | FaceSetRefusal {
  return withTemps((temps): FaceSetTool | FaceSetRefusal => {
    const net = faceNet(shape, temps);
    const chosen = withSameSurface(shape, net, picked, temps);
    const roleOf = (face: number) => roles[face] ?? `face:${face}`, capOf = (face: number) => `mouth(${roleOf(face)})`;
    let refused: FaceSetRefusal = "open";
    // What a solid must be to stand for its faces: all of it space beside the body, or all of it the body's material.
    const checked = (x: Feature | null): Feature | null => {
      if (!x) return null;
      const volume = Math.abs(volumeOf(x.shape));
      if (!(volume > Math.max(1e-9 * Math.abs(volumeOf(shape)), 1e-9))) {
        refused = "empty";
        return null;
      }
      let shared: number;
      try {
        const both = runBoolean("common", [{ shape, roles }], [x]).shape;
        temps.push(both as unknown as Occ);
        shared = solidCount(both.wrapped) === 0 ? 0 : volumeOf(both);
      } catch (e) {
        if (trapped) throw e;
        shared = NaN;
      }
      if (Math.abs(shared - (x.cavity ? 0 : volume)) <= TOOL_VOLUME * volume) return x;
      refused = "mixed";
      return null;
    };
    const found: Feature[] = [];
    for (const part of joinedFaces(net, chosen)) {
      const capped = (own: ReadonlySet<number>): Feature | null => {
        const mouths = openingsRound(net, own);
        return mouths && checked(featureSolid(net.faces, own, mouths, roleOf, temps, capOf));
      };
      const cells = (own: ReadonlySet<number>) => cellFeature(shape, net, own, own === part, roleOf, capOf, temps);
      // The picked faces themselves.
      let one = capped(part), behind: ReadonlySet<number> | null = null;
      if (!one && !openingsRound(net, part)) {
        const made = cells(part);
        if (made && "behind" in made) behind = made.behind;
        else one = checked(made);
      }
      // Then more: the whole pocket, hole or boss they belong to; or, where its opening is no hole in one face (it runs
      // over the seam of a round wall, or out at a side), the faces whose surfaces closed them from the wrong side.
      if (!one) {
        const was: FaceSetRefusal = refused, grown = grownFaces(net, part);
        one = grown && capped(grown);
        // All of a closed shell with nothing to open on: a hollow inside the body is one to copy, a separate piece of the
        // body is no boss.
        if (one && !one.cavity && !openingsRound(net, one.faces)?.length) one = null;
        for (let own = part; !one && behind && own.size + behind.size < net.faces.length; ) {
          own = new Set([...own, ...behind]);
          behind = null;
          one = capped(own);
          const made = one ?? cells(own);
          if (made && "behind" in made) behind = made.behind;
          else one ??= checked(made);
        }
        // The refusal is about the faces that were picked.
        if (!one) return was;
      }
      found.push(one);
    }
    // Two picked faces of one pocket that do not meet both grew to all of it.
    const features = found.filter((x, k) => !found.some((y, m) => m !== k && (y.faces.size > x.faces.size || (y.faces.size === x.faces.size && m < k)) && [...x.faces].every((f) => y.faces.has(f))));
    const [first] = features;
    if (!first) return refused;
    if (features.some((x) => x.cavity !== first.cavity)) return "mixed";
    const used = new Set(features.flatMap((x) => [...x.faces]));
    return {
      tools: features.map((x) => {
        keepFrom(temps, x.shape);
        return { body: { __brand: "Body", shape: x.shape } as ReplicadBody, faceRoles: x.roles };
      }),
      joins: !first.cavity,
      added: [...used].filter((f) => !chosen.has(f)).sort((a, b) => a - b),
    };
  });
}

/** `picked` with the faces beside them that lie on the same surface: a round wall a file brings in two halves is one. */
function withSameSurface(shape: Shape3D, net: FaceNet, picked: readonly number[], temps: Occ[]): Set<number> {
  const all = shape.faces;
  temps.push(...(all as unknown as Occ[]));
  const body: ReplicadBody = { __brand: "Body", shape };
  const reach = reachPast(shape, centreOf(shape)), surfaces = new Map<number, Occ>();
  const surface = (k: number): Occ => {
    let s = surfaces.get(k);
    if (!s) surfaces.set(k, (s = extendedFace(body, k, all[k]!.geomType === "CONE" ? 0 : reach, temps, "picked faces", "faceSetTool")));
    return s;
  };
  const chosen = new Set(picked);
  for (const k of chosen) {
    const kind = all[k]!.geomType;
    if (kind === "BSPLINE_SURFACE" || kind === "BEZIER_SURFACE") continue;
    for (const e of net.edgesOf(k)) {
      for (const next of net.owners[e]!.faces) {
        if (chosen.has(next) || all[next]!.geomType !== kind) continue;
        const at = insidePoint(all[next]!);
        if (pointDistance(surface(k), at) < EPS && dot(faceNormalNear(net.faces[next]!, at), faceNormalNear(surface(k), at)) * dot(faceNormalNear(net.faces[k]!, at), faceNormalNear(surface(k), at)) > 0.99) chosen.add(next);
      }
    }
  }
  return chosen;
}

/** `chosen` in groups that hang together over the edges they share. */
function joinedFaces(net: FaceNet, chosen: ReadonlySet<number>): Set<number>[] {
  const left = new Set(chosen), out: Set<number>[] = [];
  for (const first of chosen) {
    if (!left.delete(first)) continue;
    const group = new Set([first]);
    for (const f of group) for (const e of net.edgesOf(f)) for (const next of net.owners[e]!.faces) if (left.delete(next)) group.add(next);
    out.push(group);
  }
  return out;
}

/** The holes in the faces round `own` that `own` stands in, or null when it runs out over some other edge, or fills only
 *  part of a hole. */
function openingsRound(net: FaceNet, own: ReadonlySet<number>): FaceOpening[] | null {
  const mouths = new Set<FaceOpening>();
  for (const f of own) {
    for (const e of net.edgesOf(f)) {
      for (const next of net.owners[e]!.faces) {
        if (own.has(next)) continue;
        const opening = net.opening(next, e);
        if (!opening || !opening.edges.every((k) => net.owners[k]!.faces.some((x) => own.has(x)))) return null;
        mouths.add(opening);
      }
    }
  }
  return [...mouths];
}

/** `own` and every face reached from it without passing out through a hole in a face: the whole pocket, hole or boss it
 *  belongs to. Null when that is the whole body, or no more than `own`. */
function grownFaces(net: FaceNet, own: ReadonlySet<number>): Set<number> | null {
  const all = new Set(own);
  for (const f of all) for (const e of net.edgesOf(f)) for (const next of net.owners[e]!.faces) if (!net.opening(next, e)) all.add(next);
  return all.size === own.size || all.size === net.faces.length ? null : all;
}

/** The solid that the faces `own` close in with the surfaces of the faces beside them, extended: a slot that runs out at
 *  the sides of a plate, a notch in its corner. Null when that leaves it open; `behind`: the faces whose surfaces close it
 *  from the wrong side, their own material on the far side (the floor of a hole whose wall was picked). `flush`: a face
 *  beside them may lose a part to it, as the side of a plate does to a boss level with it. */
function cellFeature(shape: Shape3D, net: FaceNet, own: ReadonlySet<number>, flush: boolean, roleOf: (face: number) => string, capOf: (face: number) => string, temps: Occ[]): Feature | { readonly behind: ReadonlySet<number> } | null {
  const o = occ();
  const keep = (x: Occ): Occ => (temps.push(x), x);
  const walls = [...own], beside = [...new Set(walls.flatMap((f) => net.edgesOf(f).flatMap((e) => net.owners[e]!.faces.filter((x) => !own.has(x)))))];
  if (!beside.length) return null;
  const picked = cast(compoundOf(walls.map((f) => net.faces[f]!), temps) as never) as unknown as Shape3D;
  keep(picked as unknown as Occ);
  // Room round the faces that the solid must stay within, and surfaces that reach past it on every side.
  const middle = centreOf(picked), half = reachPast(picked, middle) / 2;
  const all = shape.faces;
  temps.push(...(all as unknown as Occ[]));
  const body: ReplicadBody = { __brand: "Body", shape };
  const surfaces = beside.map((face) => ({ face, surface: extendedFace(body, face, all[face]!.geomType === "CONE" ? 0 : 8 * half, temps, "picked faces", "faceSetTool") }));
  const corner = keep(new o.gp_Pnt(middle[0] - half, middle[1] - half, middle[2] - half));
  const axes = keep(new o.gp_Ax2(corner, keep(new o.gp_Dir(0, 0, 1)), keep(new o.gp_Dir(1, 0, 0))));
  const room = keep(new (getOC() as unknown as OcPrimitives).BRepPrimAPI_MakeBox(axes, 2 * half, 2 * half, 2 * half) as unknown as Occ);
  const args = keep(new o.NCollection_List_TopoDS_Shape()), tools = keep(new o.NCollection_List_TopoDS_Shape());
  args.Append(keep(room.Shape()));
  for (const f of walls) tools.Append(net.faces[f]!);
  for (const s of surfaces) tools.Append(s.surface);
  const splitter = keep(new o.BRepAlgoAPI_Splitter());
  splitter.SetArguments(args), splitter.SetTools(tools);
  splitter.Build(keep(new o.Message_ProgressRange()));
  if (!splitter.IsDone()) return null;

  // The cells beside the picked faces, on their open side (a recess) and on their material side (a boss). A face of a cell
  // lies on a picked face, on a neighbour's surface, or on the room's side, where the cell is open.
  type Cell = { readonly shape: Shape3D; readonly roles: string[] };
  // `over`: how much of a face beside the picked ones the cells take with them, where it closes them from the wrong side.
  type Side = { readonly cells: Cell[]; area: number; readonly behind: Set<number>; readonly over: Map<number, number> };
  const side = (): Side => ({ cells: [], area: 0, behind: new Set(), over: new Map() });
  const sides = new Map<boolean, Side>([[true, side()], [false, side()]]);
  for (const solid of explore(keep(splitter.Shape()), "TopAbs_SOLID").map(keep)) {
    const cell = cast(solid as never) as unknown as Shape3D;
    keep(cell as unknown as Occ);
    const faces = cell.faces;
    temps.push(...(faces as unknown as Occ[]));
    const areas = new Map([[true, 0], [false, 0]]), cellRoles: string[] = [], outward: { face: number; same: boolean; on: number }[] = [];
    let open = false;
    for (const f of faces) {
      const at = insidePoint(f), out = faceNormalNear(f.wrapped as unknown as Occ, at);
      const wall = walls.find((k) => pointDistance(net.faces[k]!, at) < EPS);
      if (wall !== undefined) {
        const recess = dot(faceNormalNear(net.faces[wall]!, at), out) < 0;
        areas.set(recess, areas.get(recess)! + measureArea(f));
        cellRoles.push(roleOf(wall));
        continue;
      }
      const next = surfaces.find((s) => pointDistance(s.surface, at) < EPS);
      if (!next) {
        open = true;
        break;
      }
      outward.push({ face: next.face, same: dot(faceNormalNear(net.faces[next.face]!, at), out) > 0, on: pointDistance(net.faces[next.face]!, at) < EPS ? measureArea(f) : 0 });
      cellRoles.push(capOf(next.face));
    }
    // A picked face beside an open cell is missing from the area below.
    if (open) continue;
    for (const [recess, side] of sides) {
      const area = areas.get(recess)!;
      if (!(area > 0)) continue;
      // Filled, a recess ends where its neighbours' surfaces do, facing as they face; a boss taken off likewise.
      // The other way round is right only (`flush`) on a part of the face itself, of which more is left.
      for (const x of outward) {
        if (x.same === recess) continue;
        if (flush && x.on > 0) side.over.set(x.face, (side.over.get(x.face) ?? 0) + x.on);
        else side.behind.add(x.face);
      }
      side.area += area;
      side.cells.push({ shape: cell, roles: cellRoles });
    }
  }
  const whole = walls.reduce((sum, f) => sum + measureArea(all[f]!), 0);
  let wrong: ReadonlySet<number> | null = null;
  for (const [recess, { cells, area, behind, over }] of sides) {
    if (!cells.length || Math.abs(area - whole) > 1e-6 * whole) continue;
    for (const [face, taken] of over) if (taken > (1 - 1e-6) * measureArea(all[face]!)) behind.add(face);
    if (behind.size) {
      wrong ??= behind;
      continue;
    }
    const [first, ...others] = cells as [Cell, ...Cell[]];
    const made = others.length ? runBoolean("fuse", [first], others) : { shape: cast(first.shape.wrapped as never) as unknown as Shape3D, roles: first.roles };
    temps.push(made.shape as unknown as Occ);
    if (solidCount(made.shape.wrapped) !== 1 || !validShape(made.shape)) continue;
    return { shape: made.shape, roles: made.roles.map((r, k) => r ?? `face:${k}`), faces: own, cavity: recess };
  }
  return wrong && { behind: wrong };
}

/** The fillet built round the features OCCT dropped: `shape` without them is rounded and each hole and pocket cut out of
 *  it again, so it opens on the round. `plain`, OCCT's own answer, when none of them is left: they lie wholly in the
 *  material the round takes away or puts on. Otherwise null, or the feature in the way: a boss that would stand on the
 *  round, or an opening the round covers. */
function roundedAroundFeatures(shape: Shape3D, picked: readonly Edge[], all: boolean, radius: number, names: FilletNames, summary: string, plain: Rounded, flaw: RoundFlaw): Rounded | { inTheWay: Feature } | null {
  return withTemps((temps) => {
    const inputRoles = new Map(names.topology.faces.map((f) => [f.index, f.role]));
    const roles = plain.images.map((_, k) => inputRoles.get(k) ?? `face:${k}`);
    const features = droppedFeatures(shape, plain, (k) => roles[k]!, temps);
    if (!features?.length) return null;
    const cavities = features.filter((x) => x.cavity), bosses = features.filter((x) => !x.cavity);

    // The body without the features: every other face must still have its name. A boss whose hole reaches below its foot
    // is no solid that can be taken off; the round still drops it.
    const stuck = bosses[0] ? { inTheWay: bosses[0] } : null;
    let bare: { shape: Shape3D; roles: readonly (string | null)[] } = { shape, roles };
    for (const [kind, tools] of [["fuse", cavities], ["cut", bosses]] as const) {
      if (!tools.length) continue;
      try {
        bare = runBoolean(kind, [{ shape: bare.shape, roles: bare.roles as readonly string[] }], tools);
      } catch (e) {
        // A cut or join refused as wrong: these features do not come off (as such a boss does not).
        if (e instanceof KernelFailure && !trapped) return stuck;
        throw e;
      }
      temps.push(bare.shape as unknown as Occ);
      if (bare.roles.includes(null)) return stuck;
    }
    const others = roles.filter((_, k) => !features.some((x) => x.faces.has(k)));
    if (bare.roles.includes(CAP) || others.some((r) => !bare.roles.includes(r))) return stuck;

    // Rounded, its faces named as the fillet's always are.
    const edges = bare.shape.edges;
    temps.push(...(edges as unknown as Occ[]));
    const again = picked.map((e) => {
      const mid = tuple(e.pointAt(0.5));
      return edges.find((x) => dist(tuple(x.pointAt(0.5)), mid) < EPS);
    });
    if (again.includes(undefined)) return null;
    const faces = names.topology.faces.length ? bare.roles.map((role, index) => ({ ...names.topology.faces[0]!, index, role: role as string })) : [];
    // A corner patch is named after the nearest corner: not one of a hole that is not there.
    const corners = cornersOf(bare.shape);
    const vertices = names.topology.vertices?.filter((v) => corners.some((p) => dist(p, v.point) < EPS));
    const topology: Topology = { ...names.topology, faces, ...(vertices ? { vertices } : {}) };
    const rounded = roundedEdges(bare.shape, again as Edge[], all, radius, { ...names, topology }, summary, temps);
    temps.push(rounded.shape as unknown as Occ);
    if (roundFlaw(bare.shape, rounded)) return null;
    // Whether a feature has a place inside a solid (1) or outside it (-1): OCCT's cut misses some that only just have one,
    // and a ball that stands well out of the round now and then.
    const reaches = (x: Feature, solid: Shape3D, side: 1 | -1, of: (role: string) => boolean = () => true) => {
      const keep = (h: Occ): Occ => (temps.push(h), h);
      const { depth } = solidSides(solid, keep);
      const past = (p: Vec3) => side * depth(p);
      const faces = explore(x.shape.wrapped as unknown as Occ, "TopAbs_FACE").map(keep).filter((_, k) => x.roles[k] !== CAP && of(x.roles[k]!));
      return faces.some((face) => {
        if (outlinePoints(face, keep).some((p) => past(p) > SKIN_TOLERANCE_MM)) return true;
        // Each such question of a helical wall takes the kernel a quarter of a second.
        if (screwSurface(cast(face as never) as unknown as ReplicadFace)) return false;
        const most = extremePoint(face, past);
        return most ? past(most) > SKIN_TOLERANCE_MM : bulges(face);
      });
    };
    for (const boss of bosses) {
      const left = runBoolean("cut", [boss], [{ shape: rounded.shape, roles: [] }]);
      temps.push(left.shape as unknown as Occ);
      if (solidCount(left.shape.wrapped) > 0 || reaches(boss, rounded.shape, -1)) return { inTheWay: boss };
    }
    if (!cavities.length) return flaw === "lost" ? plain : null;

    // The cavities again. A face the round made is told from the body's by a mark, whatever its name.
    const mark = "\0round:";
    const marked = rounded.topology.faces.map((f) => (rounded.made.has(f.index) ? mark + f.role : f.role));
    const cut = runBoolean("cut", [{ shape: rounded.shape, roles: marked }], cavities.map((x, i) => ({ shape: x.shape, roles: x.roles.map((r) => (r === CAP ? CAP + i : r)) })));
    temps.push(cut.shape as unknown as Occ);
    const covered = cavities.find((_, i) => cut.roles.includes(CAP + i));
    if (covered) return { inTheWay: covered };
    if (cut.roles.includes(null) || marked.some((r) => !cut.roles.includes(r))) return null;
    const cutRoles = cut.roles as string[];
    // A face of a cavity that is not there lies outside the round: or OCCT's cut missed it, as it does where the round only
    // just opens a dimple.
    if (cavities.some((x) => reaches(x, cut.shape, 1, (role) => !cutRoles.includes(role)))) return null;
    if (flaw === "lost" && !cavities.some((x) => x.roles.some((r) => cutRoles.includes(r)))) return plain;
    const resultFaces = cut.shape.faces;
    temps.push(...(resultFaces as unknown as Occ[]));
    const made = new Set([...resultFaces.keys()].filter((k) => cutRoles[k]!.startsWith(mark)));
    const raw = resultFaces.map((f, index): RawFace => {
      const role = cutRoles[index]!.replace(mark, "");
      return { index, role: made.has(index) && role.startsWith("face:") ? `face:${index}` : role, center: tuple(f.center), normal: tuple(f.normalAt()) };
    });
    const images = roles.map((role) => [...resultFaces.keys()].filter((k) => cutRoles[k] === role));
    // A cavity can leave a round in pieces: what is left of it among the cavity's walls alone, on the top of an island in a
    // pocket. The round can leave a face of a cavity in pieces too, as the floor of a pocket that goes round a corner. Each is
    // named after all the faces it ends at besides. That is told from the piece itself, not from the others there are, so it
    // never takes the name of one that goes. Of the round's other pieces, those that rounding alone tells apart lie level.
    const around = faceEdgePoints(cut.shape);
    const walls = new Set(cavities.flatMap((x) => x.roles.filter((r) => r !== CAP)));
    const beside = (k: number) => [...resultFaces.keys()].filter((j) => j !== k && around[j]!.some((o) => around[k]!.some((e) => dist(o.mid, e.mid) < EPS)));
    const pieces = new Map<number, string>();
    for (const left = new Set(made); left.size; ) {
      const piece = new Set([[...left][0]!]), ends = new Set<string>();
      for (const k of piece) for (const j of beside(k)) made.has(j) ? piece.add(j) : ends.add(cutRoles[j]!);
      for (const k of piece) left.delete(k);
      if ([...ends].every((r) => walls.has(r))) for (const k of piece) pieces.set(k, [...ends].sort().join("+"));
    }
    for (const role of walls) {
      const all = [...resultFaces.keys()].filter((k) => cutRoles[k] === role);
      if (all.length > 1) for (const k of all) pieces.set(k, [...new Set(beside(k).filter((j) => !made.has(j)).map((j) => cutRoles[j]!))].filter((r) => r !== role).sort().join("+"));
    }
    // Pieces that end at the same faces, as those along one curved wall do, cannot be told apart: a number, which no
    // reference takes, stands for the faces.
    const named = [...pieces].map(([k, ends]) => ({ k, role: `${raw[k]!.role}@${ends}`, ends }));
    for (const { k, role, ends } of named) {
      const face = raw[k]!;
      face.of = face.role;
      face.role = ends && named.filter((x) => x.role === role).length === 1 ? role : `${face.role}@face:${k}`;
    }
    const level = (a: number, b: number) => (Math.abs(a - b) < SKIN_TOLERANCE_MM ? 0 : a - b);
    const order = (a: RawFace, b: RawFace) => level(a.center[0], b.center[0]) || level(a.center[1], b.center[1]) || level(a.center[2], b.center[2]);
    const out: Rounded = { shape: cut.shape, topology: namedTopology(cut.shape, raw, order), images, made, chain: plain.chain, from: new Map() };
    if (!soundRound(shape, out)) return null;
    keepFrom(temps, cut.shape);
    return out;
  });
}

/** The most halves of the picked edges a fillet tries to name the one that does not fit: enough for one edge among 256. */
const MAX_HALVES_TRIED = 16;

/** fillet: OCCT's round of `picked`, and where that is not the part (it can lose a hole or boss the round runs over, or run
 *  through one, and call itself done), the round built around what it lost. A KernelFailure naming the edge when neither is. */
function filletedShape(shape: Shape3D, picked: readonly Edge[], all: boolean, radius: number, names: FilletNames, summary: string): Rounded {
  const attempt = (edges: readonly Edge[]): Rounded | { inTheWay: Feature } | null => withTemps((temps) => {
    const plain = roundedEdges(shape, edges, all, radius, names, summary, temps);
    temps.push(plain.shape as unknown as Occ);
    const flaw = roundFlaw(shape, plain);
    let answer: Rounded | { inTheWay: Feature } | null = null;
    try {
      answer = flaw ? roundedAroundFeatures(shape, edges, all, radius, names, summary, plain, flaw) : plain;
    } catch (e) {
      // The way around did not build: the round is refused for what is wrong with OCCT's. Not after a trap, be it one that
      // the clean-up after another failure ran into.
      if (e instanceof WebAssembly.RuntimeError || trapped) throw e;
    }
    if (answer === plain) keepFrom(temps, plain.shape);
    return answer;
  });
  let answer = attempt(picked);
  if (answer && "shape" in answer) return answer;
  // Which edge does not fit: halves of the picked ones, as long as one of them does not fit either.
  let tries = MAX_HALVES_TRIED;
  const culprit = (edges: readonly Edge[]): Edge | undefined => {
    if (edges.length === 1) return edges[0];
    const middle = Math.ceil(edges.length / 2);
    for (const half of [edges.slice(0, middle), edges.slice(middle)]) {
      if (tries-- <= 0) return undefined;
      let got: typeof answer = null;
      try {
        got = attempt(half);
      } catch (err) {
        if (err instanceof WebAssembly.RuntimeError || trapped) throw err;
        // An edge of {all} that takes no round.
        if (all && half.length === 1) continue;
      }
      if (got && "shape" in got) {
        free(got.shape);
        continue;
      }
      const found = culprit(half);
      if (!found) continue;
      // What is in the way of all the rounds together need not be at this edge.
      if (half.length === 1) answer = got;
      return found;
    }
    return undefined;
  };
  const bad = culprit(picked);
  const amount = `${radius} mm`;
  if (!bad) {
    const few = "make them smaller or round fewer edges";
    throw new KernelFailure("fillet", tries < 0 ? `the rounds of ${amount} do not fit: one of them runs into another part of the body, or they run into each other; ${few}` : `the rounds of ${amount} do not fit together: they run into each other; ${few}`, summary);
  }
  const where = `a round of ${amount} does not fit at ${edgeName(names, tuple(bad.pointAt(0.5)))}`;
  if (answer && "inTheWay" in answer) {
    const { cavity, roles } = answer.inTheWay;
    throw new KernelFailure("fillet", `${where}: it runs over ${cavity ? "a hole or pocket" : "a boss"} (${roles.find((r) => r !== CAP)}), which would be lost; make it smaller, or make the ${cavity ? "hole or pocket" : "boss"} after the fillet`, summary);
  }
  throw new KernelFailure("fillet", `${where}: it needs more room than the faces beside the edge have, or runs into another part of the body; make it smaller`, summary);
}

// ---- Full round: the end between two parallel sides made one half round ----

const FULL_ROUND_PICKS = "a full round needs three distinct flat faces of one solid in order: a side, the end to round and the parallel side";
const FULL_ROUND_PRISM = "a full round needs a four-edged end between parallel sides, with flat caps square to the two edges to round";
const FULL_ROUND_LEAVES = "the full round must replace the whole end and leave both sides";
/** How far from parallel the two sides may be, and from square the caps: as a sine. */
const FULL_ROUND_ANGLE = 1e-9;

/** The section of a full round, seen along the two edges it takes away: `at` is the axis of the round, on the middle plane
 *  of the sides; `across` runs from the first side to the second and `up` out of the end, at a right angle to it. `end` is
 *  the end's normal and `corners` how far over the axis it meets either side. */
interface FullRoundSection {
  readonly at: Vec3;
  readonly across: Vec3;
  readonly up: Vec3;
  readonly end: Vec3;
  readonly corners: readonly [number, number];
  readonly radius: number;
  /** How far the end reaches along its edges, measured from `at`. */
  readonly along: readonly [number, number];
}

/** Where a round tangent to all three faces lies (upstream eval_full_round.rs `section`): the end may slope between the
 *  sides, its two other neighbours are flat and square to the edges it takes away. */
function fullRoundSection(faces: readonly Occ[], [first, end, last]: readonly [number, number, number]): FullRoundSection {
  const refuse = (what: string): never => {
    throw new KernelFailure("fullRound", what, `faces ${first}, ${end} and ${last}`);
  };
  if (new Set([first, end, last]).size < 3 || [first, end, last].some((k) => !faces[k])) refuse(FULL_ROUND_PICKS);
  const [a, m, b] = [first, end, last].map((k) => planeOf(faces[k]!));
  if (!a || !m || !b) return refuse(FULL_ROUND_PICKS);
  return withTemps((temps) => {
    const wires = explore(faces[end]!, "TopAbs_WIRE");
    temps.push(...wires);
    const ring = edgeOwners(faces, temps).filter((x) => x.faces.includes(end));
    if (wires.length !== 1 || ring.length !== 4) refuse(FULL_ROUND_PRISM);
    const besides = ring.map((x) => {
      const e = cast(x.edge as never) as unknown as ReplicadEdge;
      return { by: x.faces.find((k) => k !== end) ?? -1, straight: e.geomType === "LINE", from: tuple(e.startPoint), to: tuple(e.endPoint) };
    });
    const sides = [first, last].map((k) => besides.filter((x) => x.by === k));
    const caps = besides.filter((x) => x.by !== first && x.by !== last);
    if (besides.some((x) => !x.straight) || sides.some((x) => x.length !== 1) || caps.length !== 2 || caps[0]!.by === caps[1]!.by) refuse(FULL_ROUND_PRISM);
    const [near, far] = [sides[0]![0]!, sides[1]![0]!];
    const edge = unit([near.to[0] - near.from[0], near.to[1] - near.from[1], near.to[2] - near.from[2]]);
    const slant = (x: Vec3, y: Vec3) => Math.hypot(...cross(x, y));
    if (slant(a.normal, b.normal) > FULL_ROUND_ANGLE || slant(unit([far.to[0] - far.from[0], far.to[1] - far.from[1], far.to[2] - far.from[2]]), edge) > FULL_ROUND_ANGLE) refuse(FULL_ROUND_PRISM);
    if (caps.some((x) => x.by < 0 || slant(planeOf(faces[x.by]!)?.normal ?? a.normal, edge) > FULL_ROUND_ANGLE)) refuse(FULL_ROUND_PRISM);
    const across = b.normal, width = dot(across, [b.at[0] - a.at[0], b.at[1] - a.at[1], b.at[2] - a.at[2]]);
    // Sides that face each other are the walls of a slot, whose bottom a round would fill instead of taking it away.
    if (dot(a.normal, b.normal) > 0 || width <= 0) refuse(FULL_ROUND_LEAVES);
    const radius = width / 2, lean = dot(m.normal, across);
    const up = unit([m.normal[0] - lean * across[0], m.normal[1] - lean * across[1], m.normal[2] - lean * across[2]]);
    const rise = dot(m.normal, up);
    // From a corner of the end to the middle plane and along the end's slope, then back in by the radius.
    const over = dot(across, [near.from[0] - a.at[0], near.from[1] - a.at[1], near.from[2] - a.at[2]]);
    const middle = add(near.from, across, radius - over);
    const at = add(add(middle, up, -((radius - over) * lean) / rise), up, -radius / rise);
    const reach = [near.from, near.to, far.from, far.to].map((p) => dot(edge, [p[0] - at[0], p[1] - at[1], p[2] - at[2]]));
    // The section is drawn on a plane whose normal is `across` x `up`: `along` is measured that way.
    const turned = dot(cross(across, up), edge) > 0 ? reach : reach.map((x) => -x);
    return { at, across, up, end: m.normal, corners: [(radius + radius * lean) / rise, (radius - radius * lean) / rise], radius, along: [Math.min(...turned), Math.max(...turned)] };
  });
}

/** The end `picks[1]` of a solid made a half round between the parallel sides picks[0] and picks[2] (upstream full_round):
 *  what lies past a cylinder tangent to all three is cut away, in two wedges that meet where it touches the end. OCCT's own
 *  fillet of the end's two edges gives up at just this radius, where nothing of the end is left between the rounds
 *  (StdFail_NotDone, measured 2026-12-25). A hole the round runs over stays, open on the round. */
function fullRoundShape(shape: Shape3D, picks: readonly [number, number, number], names: FilletNames): { shape: Shape3D; topology: Topology; radius: number } {
  const ROUND = "\0round", CUT = "\0cut";
  return withTemps((temps) => {
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const s = fullRoundSection(explore(shape.wrapped as unknown as Occ, "TopAbs_FACE").map(keep), picks);
    if (!(s.radius >= MIN_LENGTH_MM)) throw new KernelFailure("fullRound", `the sides are ${2 * s.radius} mm apart, too close for a round`, `radius ${s.radius}`);
    const r = s.radius, normal = cross(s.across, s.up);
    const world = (x: number, y: number) => add(add(add(s.at, s.across, x), s.up, y), normal, s.along[0]) as [number, number, number];
    const touch: Vec2 = [r * dot(s.end, s.across), r * dot(s.end, s.up)];
    const wedge = (side: -1 | 1): { shape: Shape3D; roles: string[] } => {
      const halfway = Math.hypot(side * r + touch[0], touch[1]);
      const mid = world(((side * r + touch[0]) * r) / halfway, (touch[1] * r) / halfway);
      const start = world(side * r, 0), corner = world(side * r, s.corners[side < 0 ? 0 : 1]), end = world(...touch);
      const outline = assembleWire([makeLine(start, corner), makeLine(corner, end), makeThreePointArc(end, mid, start)]);
      const length = s.along[1] - s.along[0];
      const solid = basicFaceExtrusion(makeFace(outline), new Vector([normal[0] * length, normal[1] * length, normal[2] * length])) as unknown as Shape3D;
      temps.push(solid as unknown as Occ);
      const walls = solid.faces;
      temps.push(...(walls as unknown as Occ[]));
      return { shape: solid, roles: walls.map((f) => (f.geomType === "PLANE" ? CUT : ROUND)) };
    };
    const roles = [...names.topology.faces].sort((x, y) => x.index - y.index).map((f) => f.role);
    const made = runBoolean("cut", [{ shape, roles: roles.map((_, k) => String(k)) }], [wedge(-1), wedge(1)]);
    temps.push(made.shape as unknown as Occ);
    // A flat face of a wedge that is left is a wall where a side ended before the round reached it.
    const cutInto = made.roles.some((role, k) => role === null || role === CUT || made.also[k]!.includes(CUT));
    const has = (k: number) => made.roles.some((role, i) => role === String(k) || made.also[i]!.includes(String(k)));
    if (cutInto || has(picks[1]) || !has(picks[0]) || !has(picks[2]) || !made.roles.includes(ROUND) || solidCount(made.shape.wrapped) !== solidCount(shape.wrapped)) throw new KernelFailure("fullRound", FULL_ROUND_LEAVES, `radius ${r}`);
    if (!validShape(made.shape)) throw new KernelFailure("fullRound", "the kernel could not build this round (the result is not a valid solid)", `radius ${r}`);
    const faces = made.shape.faces;
    temps.push(...(faces as unknown as Occ[]));
    const nameOf = (role: string) => (role === ROUND ? nameBy(names.blend, roles[picks[1]]!) : roles[Number(role)]!);
    const raw = faces.map((f, index): RawFace => ({ index, role: nameOf(made.roles[index]!), ...(made.also[index]!.length ? { also: made.also[index]!.map(nameOf) } : {}), center: tuple(f.center), normal: tuple(f.normalAt()) }));
    const topology = namedTopology(made.shape, raw);
    keepFrom(temps, made.shape);
    return { shape: made.shape, topology, radius: r };
  });
}

// ---- Chamfer: a flat bevel on a solid's edges ----

/** The most chains tried one by one to name the one a chamfer does not fit. */
const MAX_CHAINS_TRIED = 50;

/** The middle of the stretch two edges run along together, and which way they run there: one is what a later step left of
 *  the other, or grew it into. However short, the stretch ends where one of the edges does. Null for edges that only
 *  cross, touch or end on each other. */
function sharedStretch(a: Occ, b: Occ): { at: Vec3; along: Vec3 } | null {
  if (shapeDistance(a, b) >= EPS) return null;
  const [ea, eb] = [a, b].map((e) => cast(e as never) as unknown as ReplicadEdge) as [ReplicadEdge, ReplicadEdge];
  const at = (e: ReplicadEdge, t: number) => tuple(e.pointAt(t));
  const shared: { e: ReplicadEdge; other: Occ; end: 0 | 1; p: Vec3 }[] = [];
  for (const [e, other] of [[ea, b], [eb, a]] as const) {
    for (const end of [0, 1] as const) {
      const p = at(e, end);
      if (pointDistance(other, p) < EPS) shared.push({ e, other, end, p });
    }
  }
  const closed = ea.isClosed && eb.isClosed;
  if (!closed && !shared.some((x) => dist(x.p, shared[0]!.p) >= EPS)) return null;
  for (const { e, other, end, p } of shared) {
    const inward = (part: number) => Math.abs(end - part);
    const on = (part: number) => pointDistance(other, at(e, inward(part))) < EPS;
    // How far from this end the edge stays on the other one: all of it, or up to where it leaves (found by halving).
    let far = 1;
    const off = [1, 0.75, 0.5, 0.25].filter((part) => !on(part));
    if (off.length) {
      let near = 0;
      far = Math.min(...off);
      while ((far - near) * e.length > EPS / 10) {
        const half = (near + far) / 2;
        if (on(half)) near = half;
        else far = half;
      }
      far = near;
    }
    const stop = at(e, inward(far));
    const whole = closed && far === 1;
    if (!whole && !shared.some((x) => dist(x.p, p) >= EPS && dist(x.p, stop) < 10 * EPS)) continue;
    if (!on(far / 2)) continue;
    return { at: at(e, inward(far / 2)), along: unit(tuple(e.tangentAt(inward(far / 2)))) };
  }
  return null;
}

/** Whether edge `b` is edge `a` or a piece of it, or the longer edge it is part of now: they run along each other, and the
 *  two faces beside each lie the same way there. A corner a later step built on the old edge's line is another edge. */
function sameCorner(a: { readonly edge: Occ; readonly beside: readonly Occ[] }, b: { readonly edge: Occ; readonly beside: readonly Occ[] }): boolean {
  if (a.beside.length !== b.beside.length) return false;
  const shared = sharedStretch(a.edge, b.edge);
  if (!shared) return false;
  // Each face by its normal and by the way it runs from the edge (the side of the edge a point just off it is on).
  const lay = (face: Occ): { normal: Vec3; away: Vec3 } => {
    const normal = faceNormalNear(face, shared.at);
    const side = unit(cross(normal, shared.along));
    const off = (k: number) => pointDistance(face, [shared.at[0] + k * side[0], shared.at[1] + k * side[1], shared.at[2] + k * side[2]]);
    return { normal, away: off(1e-3) <= off(-1e-3) ? side : [-side[0], -side[1], -side[2]] };
  };
  const [as, bs] = [a.beside.map(lay), b.beside.map(lay)];
  const alike = (x: { normal: Vec3; away: Vec3 }, y: { normal: Vec3; away: Vec3 }) => dot(x.normal, y.normal) > 0 && dot(x.away, y.away) > 0;
  return as.every((x, k) => alike(x, bs[k]!)) || as.every((x, k) => alike(x, bs[bs.length - 1 - k]!));
}

/** A solid's edges are what a fillet and a chamfer take: an open surface comes back open, and with a face too many. */
function refuseOpen(operation: string, shape: Shape3D, summary: string): void {
  if (solidCount(shape.wrapped) === 0) throw new KernelFailure(operation, OPEN_BODY, summary);
}

/** The shapes of the bodies edges are named on, null where that is `body` itself. */
function earlierBodies(operation: string, body: Body, namedOn: readonly Body[] | undefined): (Shape3D | null)[] {
  return (namedOn ?? []).map((b) => (b === body ? null : brep(b, operation)));
}

/** The edges (by index in `owners`) that are now what each named edge was: midpoint `i` is of an edge of `namedOn[i]`, the
 *  body as an earlier step made it (none: of the body itself). The edge as it was, else every piece a later step left of
 *  it, or the longer edge it is part of now. A place on the old edge is not enough: another edge may cross it there, or
 *  run on along it in the corner of a new block. */
function edgesNow(operation: string, faces: readonly Occ[], owners: readonly { edge: Occ; faces: number[] }[], midpoints: readonly Vec3[], namedOn: readonly (Shape3D | null | undefined)[], temps: Occ[]): number[] {
  type Corner = { readonly edge: Occ; readonly beside: readonly Occ[]; readonly mid: Vec3 };
  const cornersOf = (fs: readonly Occ[], edges: readonly { edge: Occ; faces: number[] }[]): Corner[] => edges.map((x) => ({ edge: x.edge, beside: x.faces.map((f) => fs[f]!), mid: edgeMid(x.edge) }));
  const now = cornersOf(faces, owners);
  const earlier = new Map<Shape3D, Corner[]>();
  const cornersBefore = (body: Shape3D): Corner[] => {
    let out = earlier.get(body);
    if (!out) {
      const fs = explore(body.wrapped as unknown as Occ, "TopAbs_FACE");
      temps.push(...fs);
      earlier.set(body, (out = cornersOf(fs, edgeOwners(fs, temps))));
    }
    return out;
  };
  const lengthOf = (e: Occ) => (cast(e as never) as unknown as ReplicadEdge).length;
  const picked: number[] = [];
  midpoints.forEach((m, i) => {
    const whole = now.findIndex((x) => dist(x.mid, m) < EPS);
    const body = namedOn[i];
    const was = body ? cornersBefore(body).find((x) => dist(x.mid, m) < EPS) : undefined;
    const kept = whole >= 0 && (!was || (Math.abs(lengthOf(was.edge) - lengthOf(now[whole]!.edge)) < EPS && sameCorner(was, now[whole]!)));
    const at = kept ? [whole] : was ? now.flatMap((x, k) => (sameCorner(was, x) ? [k] : [])) : [];
    if (!at.length) throw new KernelFailure(operation, `reference ${i + 1} of ${midpoints.length} names an edge the body no longer has (cut away by an earlier fillet or chamfer?)`, `edge at ${JSON.stringify(m)}`);
    for (const k of at) if (!picked.includes(k)) picked.push(k);
  });
  return picked;
}

/** `edgesNow` on a shape, as edges of their own (the caller frees them). */
function namedEdges(operation: string, shape: Shape3D, midpoints: readonly Vec3[], namedOn: readonly (Shape3D | null)[]): Edge[] {
  return withTemps((temps) => {
    const faces = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
    temps.push(...faces);
    const owners = edgeOwners(faces, temps);
    return edgesNow(operation, faces, owners, midpoints, namedOn, temps).map((k) => cast(occ().TopoDS.Edge(owners[k]!.edge) as never) as unknown as Edge);
  });
}

/** Whether the bounding boxes of two shapes are more than `gap` apart. The boxes hold their shapes with room to spare. */
function boxesApart(a: unknown, b: unknown, gap: number): boolean {
  const o = occ();
  const p = new o.Bnd_Box(), q = new o.Bnd_Box();
  return withTemps((temps) => {
    temps.push(p, q);
    o.BRepBndLib.Add(a, p, false);
    o.BRepBndLib.Add(b, q, false);
    p.Enlarge(gap);
    return Boolean(p.IsOut(q));
  });
}

/** Whether a face of `faces` that is not in `old` touches a face it shares no corner with: a bevel that runs into a hole or
 *  a pocket behind it, which OCCT leaves crossing (a chamfer trims only the faces beside its edges and at their ends). */
function newFaceCrosses(faces: readonly Occ[], old: ReadonlySet<number>, allowed?: (a: Occ, b: Occ) => boolean): boolean {
  const o = occ();
  return withTemps((temps) => {
    const boxes = faces.map((f) => {
      const box = new o.Bnd_Box();
      temps.push(box);
      o.BRepBndLib.Add(f, box, false);
      return box;
    });
    const corners = new Map<number, Occ[]>();
    const cornersOf = (k: number): Occ[] => {
      let c = corners.get(k);
      if (!c) corners.set(k, (c = explore(faces[k]!, "TopAbs_VERTEX"))), temps.push(...c);
      return c;
    };
    for (let k = 0; k < faces.length; k++) {
      if (old.has(k)) continue;
      for (let j = 0; j < faces.length; j++) {
        if (j === k || (!old.has(j) && j < k) || boxes[k]!.IsOut(boxes[j]!)) continue;
        if (cornersOf(k).some((v) => cornersOf(j).some((w) => v.IsSame(w)))) continue;
        const apart = shapeDistance(faces[k]!, faces[j]!);
        if ((allowed ? told(apart) : apart) < EPS && !allowed?.(faces[k]!, faces[j]!)) return true;
      }
    }
    return false;
  });
}

// ---- The corner where three chamfers meet: run to a point (upstream's `corner: mitre`) ----

/** What a chamfer says of corners it leaves cut flat though it was asked to run them to a point. */
const flatCorners = (at: readonly string[]): string =>
  `${at.length === 1 ? `the corner ${at[0]!} stays` : `${at.length} corners (${at.slice(0, 3).join(", ")}${at.length > 3 ? ", …" : ""}) stay`} cut flat: the chamfers cannot be run on to a point there, because a curved side is in the way or another part of the body is`;

/** One corner of the input where all three edges are chamfered, on the chamfered body as OCCT leaves it: cut off by a flat
 *  `patch`. Faces by their index on that body; bevel `i` runs between the sides `i` and `i + 1`. */
interface FlatCorner {
  readonly at: string;
  readonly patch: number;
  readonly bevels: readonly [number, number, number];
  readonly sides: readonly [number, number, number];
}

/** What turns a flat corner into a pointed one: the material between the patch and the point where the bevels meet. An
 *  outer corner lacks it (`fuse`); an inner one, or one of both kinds of edge, has it too much (`cut`). */
interface CornerPlug {
  readonly kind: "fuse" | "cut";
  readonly shape: Shape3D;
  readonly volume: number;
}

/** The point three planes share, or null when two of them are (nearly) parallel. */
function planesMeet(planes: readonly { readonly at: Vec3; readonly normal: Vec3 }[]): Vec3 | null {
  const [a, b, c] = planes as [{ at: Vec3; normal: Vec3 }, { at: Vec3; normal: Vec3 }, { at: Vec3; normal: Vec3 }];
  const [bc, ca, ab] = [cross(b.normal, c.normal), cross(c.normal, a.normal), cross(a.normal, b.normal)];
  const det = dot(a.normal, bc);
  if (Math.abs(det) < 1e-9) return null;
  const [da, db, dc] = [dot(a.at, a.normal), dot(b.at, b.normal), dot(c.at, c.normal)];
  return [0, 1, 2].map((k) => (da * bc[k]! + db * ca[k]! + dc * ab[k]!) / det) as unknown as Vec3;
}

/** A solid with these flat faces, each a loop of points; null when they do not close. */
function polyhedron(loops: readonly (readonly Vec3[])[], temps: Occ[]): Shape3D | null {
  const o = occ();
  const keep = (x: Occ): Occ => (temps.push(x), x);
  const sewing = keep(new o.BRepBuilderAPI_Sewing(EPS, true, true, true, false));
  for (const loop of loops) {
    const sides = loop.map((p, k) => makeLine([...p], [...loop[(k + 1) % loop.length]!]));
    temps.push(...(sides as unknown as Occ[]));
    const wire = assembleWire(sides);
    temps.push(wire as unknown as Occ);
    const face = keep(new o.BRepBuilderAPI_MakeFace(wire.wrapped, true));
    if (!face.IsDone()) return null;
    sewing.Add(keep(face.Face()));
  }
  sewing.Perform(keep(new o.Message_ProgressRange()));
  const shells = explore(keep(sewing.SewedShape()), "TopAbs_SHELL").map(keep);
  if (shells.length !== 1 || Number(sewing.NbFreeEdges()) > 0) return null;
  const solid = keep(keep(new o.BRepBuilderAPI_MakeSolid(keep(o.TopoDS.Shell(shells[0]!)))).Solid());
  o.BRepLib.OrientClosedSolid(solid);
  const shape = cast(solid as never) as unknown as Shape3D;
  temps.push(shape as unknown as Occ);
  return validShape(shape) ? shape : null;
}

/** The plug of a corner between flat faces, from the points where its planes meet: each side with its two bevels (the end
 *  of the bevels' rails), and the three bevels. A patch that is not flat (four corners, where outer and inner edges with
 *  two distances meet) is taken as the middle plane of its outline, and the plug reaches a little past it. */
function flatPlug(shape: Shape3D, faces: readonly Occ[], corner: FlatCorner, temps: Occ[]): CornerPlug | null {
  const rest = [...corner.bevels, ...corner.sides].map((k) => planeOf(faces[k]!));
  if (rest.some((p) => !p)) return null;
  const planes = rest as { at: Vec3; normal: Vec3 }[];
  const [bevels, sides] = [planes.slice(0, 3), planes.slice(3)];
  const on = (p: Vec3, plane: { at: Vec3; normal: Vec3 }) => Math.abs(dot(plane.normal, p) - dot(plane.normal, plane.at)) < 10 * EPS;
  const point = planesMeet(bevels);
  // Side i lies between the bevels i - 1 and i.
  const rails = sides.map((s, i) => planesMeet([s, bevels[(i + 2) % 3]!, bevels[i]!]));
  if (!point || rails.some((p) => !p)) return null;
  const edges = explore(faces[corner.patch]!, "TopAbs_EDGE");
  temps.push(...edges);
  const ends = edges.map((e) => {
    const r = cast(e as never) as unknown as ReplicadEdge;
    return [tuple(r.startPoint), tuple(r.endPoint)] as [Vec3, Vec3];
  });
  const chain = edgeChain(ends, EPS);
  if (!chain?.closed) return null;
  const outline = chain.order.map(({ k, forward }) => ends[k]![forward ? 0 : 1]);
  const flat = planeOf(faces[corner.patch]!);
  const patch = flat ?? middlePlane(outline, faces[corner.patch]!);
  if (!patch) return null;
  const over = (p: Vec3) => dot(patch.normal, p) - dot(patch.normal, patch.at);
  const warp = flat ? 0 : Math.max(...outline.map((p) => Math.abs(over(p))));
  const loops: Vec3[][] = [];
  for (const [i, p] of outline.entries()) {
    const q = outline[(i + 1) % outline.length]!;
    const bevel = bevels.findIndex((b) => on(p, b) && on(q, b));
    const side = sides.findIndex((s) => on(p, s) && on(q, s));
    const railOf = (x: Vec3) => [bevel, (bevel + 1) % 3].find((k) => on(x, sides[k]!));
    let loop: Vec3[];
    if (side >= 0) loop = [p, rails[side]!, q];
    else {
      const [a, b] = bevel < 0 ? [undefined, undefined] : [railOf(p), railOf(q)];
      if (a === undefined || b === undefined || a === b) return null;
      loop = [p, rails[a]!, point, rails[b]!, q];
    }
    loops.push(loop.filter((x, k) => k === 0 || dist(x, loop[k - 1]!) > 10 * EPS));
  }
  // Every corner of the plug on one side of the patch, or on it.
  const heights = [point, ...(rails as Vec3[])].map(over);
  const outward = heights[0]! > 0;
  const kind = outward ? "fuse" : "cut";
  if (Math.abs(heights[0]!) < warp + 10 * EPS || heights.some((h) => (outward ? h < -warp - 10 * EPS : h > warp + 10 * EPS))) return null;
  if (flat) {
    const plug = polyhedron([outline, ...loops], temps);
    return plug && { kind, shape: plug, volume: volumeOf(plug) };
  }
  // A warped patch is closed over by a low tent on its far side: in the body for what is added, in the open for what goes.
  const wide = Math.max(...outline.map((p) => dist(p, patch.at)));
  const reach = (outward ? -1 : 1) * Math.max(4 * warp, wide / 10);
  const top = patch.at.map((x, k) => x + reach * patch.normal[k]!) as unknown as Vec3;
  const plug = polyhedron([...outline.map((p, i) => [p, outline[(i + 1) % outline.length]!, top]), ...loops], temps);
  if (!plug) return null;
  const shared = shape.intersect(plug);
  temps.push(shared as unknown as Occ);
  return { kind, shape: plug, volume: outward ? volumeOf(plug) - volumeOf(shared) : volumeOf(shared) };
}

/** The plane through the middle of a loop that is nearly flat, facing as the face it bounds does. */
function middlePlane(loop: readonly Vec3[], face: Occ): { readonly at: Vec3; readonly normal: Vec3 } | null {
  const at = [0, 1, 2].map((k) => loop.reduce((x, p) => x + p[k]!, 0) / loop.length) as unknown as Vec3;
  const from = (p: Vec3) => [0, 1, 2].map((k) => p[k]! - at[k]!) as unknown as Vec3;
  const sum = loop.reduce<Vec3>((n, p, i) => {
    const c = cross(from(p), from(loop[(i + 1) % loop.length]!));
    return [n[0] + c[0], n[1] + c[1], n[2] + c[2]];
  }, [0, 0, 0]);
  const size = Math.hypot(...sum);
  if (size < EPS * EPS) return null;
  const facing = dot(faceNormalNear(face, at), sum) < 0 ? -size : size;
  return { at, normal: sum.map((x) => x / facing) as unknown as Vec3 };
}

/** The plug of a corner with a curved side or bevel: a block round the patch cut up by the patch and by the bevels' own
 *  surfaces run on, of which it is the one piece that does not reach the outside of the block. */
function curvedPlug(faces: readonly Occ[], corner: FlatCorner, temps: Occ[]): CornerPlug | null {
  const o = occ();
  const keep = (x: Occ): Occ => (temps.push(x), x);
  const patch = faces[corner.patch]!;
  const [lo, hi] = (cast(patch as never) as unknown as ReplicadFace).boundingBox.bounds as [Vec3, Vec3];
  const reach = 2 * dist(lo, hi);
  const [from, to] = [lo.map((x) => x - reach), hi.map((x) => x + reach)] as unknown as [Vec3, Vec3];
  const axes = keep(new o.gp_Ax2(keep(new o.gp_Pnt(...from)), keep(new o.gp_Dir(0, 0, 1)), keep(new o.gp_Dir(1, 0, 0))));
  const block = keep(keep(new o.BRepPrimAPI_MakeBox(axes, to[0] - from[0], to[1] - from[1], to[2] - from[2])).Shape());
  const grown = corner.bevels.map((k) => {
    const f = cast(faces[k]! as never) as unknown as ReplicadFace;
    if (!["PLANE", "CYLINDRE", "CONE"].includes(f.geomType)) return null;
    const flat = f.geomType === "PLANE";
    const { uMin, uMax, vMin, vMax } = f.UVBounds;
    const [u1, u2] = flat ? [uMin - 2 * reach, uMax + 2 * reach] : [0, 2 * Math.PI];
    const maker = keep(new o.BRepBuilderAPI_MakeFace(keep(o.BRep_Tool.Surface(keep(o.TopoDS.Face(faces[k]!)))), u1, u2, vMin - 2 * reach, vMax + 2 * reach, 1e-7));
    return maker.IsDone() ? keep(maker.Face()) : null;
  });
  if (grown.some((f) => !f)) return null;
  const splitter = keep(new o.BRepAlgoAPI_Splitter());
  const args = keep(new o.NCollection_List_TopoDS_Shape()), tools = keep(new o.NCollection_List_TopoDS_Shape());
  args.Append(block);
  for (const f of [patch, ...(grown as Occ[])]) tools.Append(f);
  splitter.SetArguments(args), splitter.SetTools(tools);
  splitter.Build(keep(new o.Message_ProgressRange()));
  if (!splitter.IsDone()) return null;
  const inPatch = strictInsidePoint(cast(patch as never) as unknown as ReplicadFace, EPS);
  if (!inPatch) return null;
  const inner = explore(keep(splitter.Shape()), "TopAbs_SOLID").map(keep).filter((s) => {
    const [a, b] = (cast(s as never) as unknown as Shape3D).boundingBox.bounds as [Vec3, Vec3];
    return a.every((x, k) => x > from[k]! + 1e-3 && b[k]! < to[k]! - 1e-3) && pointDistance(s, inPatch) < EPS;
  });
  if (inner.length !== 1) return null;
  const shape = cast(inner[0]! as never) as unknown as Shape3D;
  temps.push(shape as unknown as Occ);
  const { volume, centerOfMass } = volumePropertiesOf(shape);
  const height = heightOver(patch, centerOfMass, true);
  if (!validShape(shape) || !(volume > 0) || height === null || Math.abs(height) < EPS) return null;
  return { kind: height > 0 ? "fuse" : "cut", shape, volume };
}

/** `shape` with the plugs added or cut away, and the bevels grown by it one face again; the faces that were side by side on
 *  one surface before stay so. The role of each face, null for one that came from nowhere. */
function plugged(shape: Shape3D, roles: readonly (string | null)[], plugs: readonly CornerPlug[], temps: Occ[]): { shape: Shape3D; roles: (string | null)[] } | null {
  const o = occ();
  const keep = (x: Occ): Occ => (temps.push(x), x);
  let now = shape.wrapped as unknown as Occ;
  for (const kind of ["fuse", "cut"] as const) {
    const some = plugs.filter((p) => p.kind === kind);
    if (!some.length) continue;
    const builder = keep(kind === "fuse" ? new o.BRepAlgoAPI_Fuse() : new o.BRepAlgoAPI_Cut());
    const args = keep(new o.NCollection_List_TopoDS_Shape()), tools = keep(new o.NCollection_List_TopoDS_Shape());
    args.Append(now);
    for (const p of some) tools.Append(p.shape.wrapped);
    builder.SetArguments(args), builder.SetTools(tools);
    builder.SetRunParallel(false);
    builder.Build(keep(new o.Message_ProgressRange()));
    if (builder.HasErrors()) return null;
    now = keep(builder.Shape());
  }
  // Only what a plug brought or touched merges: every other edge and corner of the body stays as it is.
  const unify = keep(new o.ShapeUpgrade_UnifySameDomain(now, true, true, false));
  unify.SetLinearTolerance(EPS);
  unify.SetAngularTolerance(UNIFY_ANGLE);
  const near = (p: Vec3) => plugs.some((x) => pointDistance(x.shape.wrapped as unknown as Occ, p) < 10 * EPS);
  for (const e of explore(now, "TopAbs_EDGE").map(keep)) if (!near(edgeMid(e))) unify.KeepShape(e);
  for (const v of explore(now, "TopAbs_VERTEX").map(keep)) {
    const p = keep(o.BRep_Tool.Pnt(keep(o.TopoDS.Vertex(v))));
    if (!near([Number(p.X()), Number(p.Y()), Number(p.Z())])) unify.KeepShape(v);
  }
  unify.Build();
  const solids = explore(keep(unify.Shape()), "TopAbs_SOLID").map(keep);
  const made = solids.length === 1 && solidCount(shape.wrapped) === 1 ? cast(solids[0]! as never) as unknown as Shape3D : cast(keep(unify.Shape()) as never) as unknown as Shape3D;
  temps.push(made as unknown as Occ);
  const before = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE").map(keep);
  const after = explore(made.wrapped as unknown as Occ, "TopAbs_FACE").map(keep);
  // A face the plugs changed is the one of before whose inside it holds, or, where they cut that place away, the one that
  // holds its inside.
  const held = new Map<number, Vec3 | null>();
  const inside = (k: number) => {
    if (!held.has(k)) held.set(k, strictInsidePoint(cast(before[k]! as never) as unknown as ReplicadFace, EPS));
    return held.get(k)!;
  };
  const taken = new Set<number>();
  const from = after.map((f) => {
    const k = before.findIndex((b) => b.IsSame(f));
    if (k >= 0) taken.add(k);
    return k;
  });
  const match = (holds: (b: number, j: number) => boolean) => {
    for (const j of after.keys()) {
      if (from[j]! >= 0) continue;
      from[j] = before.findIndex((_, b) => !taken.has(b) && holds(b, j));
      if (from[j]! >= 0) taken.add(from[j]!);
    }
  };
  match((b, j) => inside(b) !== null && pointDistance(after[j]!, inside(b)!) < EPS);
  match((b, j) => {
    const p = strictInsidePoint(cast(after[j]! as never) as unknown as ReplicadFace, EPS);
    return p !== null && pointDistance(before[b]!, p) < EPS;
  });
  return { shape: made, roles: from.map((k) => (k < 0 ? null : (roles[k] ?? null))) };
}

/** A chamfered body with its flat corners run to a point, and the corners that stay flat because their point would lie past
 *  another part of the body, or on a surface the kernel does not run on. Null when no corner changed. The caller frees the
 *  new shape. */
function mitred(shape: Shape3D, roles: readonly (string | null)[], corners: readonly FlatCorner[]): { made: { shape: Shape3D; roles: (string | null)[] } | null; flat: string[] } {
  return withTemps((temps) => {
    const faces = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
    temps.push(...faces);
    const plugs = corners.map((c): CornerPlug | null => {
      const plug = [...c.bevels, ...c.sides].includes(-1) ? null : (flatPlug(shape, faces, c, temps) ?? curvedPlug(faces, c, temps));
      if (!plug) return null;
      const own = new Set([c.patch, ...c.bevels, ...c.sides]);
      const solid = plug.shape.wrapped as unknown as Occ;
      return faces.some((f, k) => !own.has(k) && !boxesApart(f, solid, 10 * EPS) && shapeDistance(f, solid) < 10 * EPS) ? null : plug;
    });
    // Two points that run into each other: neither corner has the room.
    const clear = plugs.map((p, i) => p && !plugs.some((q, j) => q && i !== j && !boxesApart(p.shape.wrapped, q.shape.wrapped, 10 * EPS) && shapeDistance(p.shape.wrapped as unknown as Occ, q.shape.wrapped as unknown as Occ) < 10 * EPS) ? p : null);
    const all = corners.map((c) => c.at);
    const some = clear.filter((p): p is CornerPlug => p !== null);
    if (!some.length) return { made: null, flat: all };
    const made = plugged(shape, roles, some, temps);
    const before = volumeOf(shape);
    const wanted = some.reduce((v, p) => v + (p.kind === "fuse" ? p.volume : -p.volume), before);
    const fits =
      made && validShape(made.shape) && solidCount(made.shape.wrapped) === solidCount(shape.wrapped) && made.roles.length === roles.length - some.length &&
      made.roles.every((r) => r !== null) && Math.abs(volumeOf(made.shape) - wanted) < 1e-9 * before + EPS;
    if (!fits) return { made: null, flat: all };
    keepFrom(temps, made.shape);
    return { made, flat: corners.filter((_, i) => !clear[i]).map((c) => c.at) };
  });
}

/** chamfer (upstream chamfer and chamfer_sides, crates/kernel-solidcore/src/blend.rs at b01cd951): BRepFilletAPI_MakeChamfer
 *  on the edges at the given points, each with its tangent chain, and the result's faces named from its history. The
 *  point `i` is the middle of an edge of `namedOn[i]`, the body as an earlier step made it (none: of `shape` itself). */
function chamferedShape(shape: Shape3D, namedOn: readonly (Shape3D | null | undefined)[], edgeMidpoints: readonly Vec3[] | "all", size: ChamferSize, names: FilletNames): { body: Body; topology: Topology; notices?: readonly Notice[] } {
  const o = occ();
  const operation = "chamfer";
  const { distance, distance2, angle } = size;
  const summary = `distance ${distance}${distance2 !== null ? ` and ${distance2}` : ""}${angle !== null ? ` at ${(angle * 180) / Math.PI}°` : ""} on ${edgeMidpoints === "all" ? "all" : edgeMidpoints.length} edges`;
  for (const d of distance2 === null ? [distance] : [distance, distance2])
    if (!(Number.isFinite(d) && d >= MIN_LENGTH_MM)) throw new KernelFailure(operation, `a distance must be finite and at least ${MIN_LENGTH_MM} mm`, summary);
  if (angle !== null && !(angle > 0 && angle < Math.PI)) throw new KernelFailure(operation, "the angle must be more than 0° and less than 180°", summary);
  if (distance2 !== null && angle !== null) throw new KernelFailure(operation, "the second side is set by a distance or an angle, not both", summary);
  refuseOpen(operation, shape, summary);
  const temps: Occ[] = [];
  let made: Shape3D | null = null;
  try {
    const source = shape.wrapped as unknown as Occ;
    const inputFaces = explore(source, "TopAbs_FACE");
    temps.push(...inputFaces);
    const roles = new Map(names.topology.faces.map((f) => [f.index, f.role]));
    const roleOf = (k: number) => roles.get(k) ?? `face:${k}`;
    const owners = edgeOwners(inputFaces, temps);
    const mids = owners.map((x) => edgeMid(x.edge));
    const edgeRole = (k: number) => names.topology.edges.find((x) => dist(x.midpoint, mids[k]!) < EPS)?.role;
    const edgeText = (k: number) => edgeRole(k) ?? `the edge at ${pointText(mids[k]!)} mm`;

    const picked: number[] = [];
    if (edgeMidpoints === "all") {
      // In the order of their names: the body's own order moves when an earlier step is amended.
      picked.push(...owners.keys());
      picked.sort((a, b) => (edgeText(a) < edgeText(b) ? -1 : 1));
    } else {
      picked.push(...edgesNow(operation, inputFaces, owners, edgeMidpoints, namedOn, temps));
    }
    const chamferer = (): Occ => {
      const b = new o.BRepFilletAPI_MakeChamfer(source);
      temps.push(b);
      return b;
    };
    const asEdge = (k: number): Occ => {
      const e = o.TopoDS.Edge(owners[k]!.edge);
      temps.push(e);
      return e;
    };
    // The chains: an equal chamfer finds them, each picked edge with the edges that run smoothly on from it. OCCT leaves
    // out an edge it cannot chamfer without a word (or throws when it is the first), so each is looked up after.
    const finder = chamferer();
    const taken: number[] = [];
    for (const k of picked) {
      const e = asEdge(k);
      try {
        if (owners[k]!.faces.length === 2) finder.Add(distance, e);
      } catch (err) {
        if (err instanceof WebAssembly.RuntimeError) throw err;
      }
      if (Number(finder.Contour(e)) > 0) taken.push(k);
      else if (edgeMidpoints !== "all") throw new KernelFailure(operation, `${edgeText(k)} takes no chamfer: it is ${owners[k]!.faces.length === 2 ? "an edge its two faces meet smoothly along" : "a seam of one face, not an edge between two"}`, summary);
    }
    if (!taken.length) throw new KernelFailure(operation, "no edge to chamfer", summary);
    const chains: number[][] = [];
    for (let c = 1; c <= Number(finder.NbContours()); c++) {
      const chain: number[] = [];
      for (let i = 1; i <= Number(finder.NbEdges(c)); i++) {
        const e = finder.Edge(c, i);
        temps.push(e);
        const k = owners.findIndex((x) => x.edge.IsSame(e));
        if (k >= 0) chain.push(k);
      }
      chains.push(chain);
    }
    // Which face the first distance is along, once per chain: OCCT carries it round the chain.
    const equal = distance2 === null && angle === null;
    const sides = equal
      ? null
      : firstFaces(
          chains.map((chain) => chain.map((k) => {
            const [a, b] = owners[k]!.faces as [number, number];
            return { faces: [a, b] as const, up: [faceNormalNear(inputFaces[a]!, mids[k]!)[2], faceNormalNear(inputFaces[b]!, mids[k]!)[2]] as const, picked: picked.includes(k) };
          })),
          size.flip,
          roleOf,
        );
    /** Whether every face of the input is still on the result, trimmed or as it was (a chamfer only trims faces), and no
     *  bevel runs into one of them. */
    const fitsFaces = (builder: Occ, result: Shape3D): boolean => {
      const own: Occ[] = [];
      try {
        const left = explore(result.wrapped as unknown as Occ, "TopAbs_FACE");
        own.push(...left);
        const old = new Set<number>();
        const kept = inputFaces.every((f) => {
          if (builder.IsDeleted(f)) return false;
          const list = builder.Modified(f);
          own.push(list);
          const items = listItems(list);
          own.push(...items);
          const now = (items.length ? items : [f]).map((x) => left.findIndex((r) => r.IsSame(x))).filter((k) => k >= 0);
          for (const k of now) old.add(k);
          return now.length > 0;
        });
        return kept && !newFaceCrosses(left, old);
      } finally {
        freeAfterFailure(...own);
      }
    };
    const build = (which: readonly number[]): { builder: Occ; result: Shape3D } | null => {
      const builder = chamferer();
      for (const c of which) {
        if (!sides) {
          builder.Add(distance, asEdge(chains[c]![0]!));
          continue;
        }
        const face = o.TopoDS.Face(inputFaces[sides[c]!.face]!);
        temps.push(face);
        const e = asEdge(chains[c]![sides[c]!.edge]!);
        if (angle !== null) builder.AddDA(distance, angle, e, face);
        else builder.Add(distance, distance2, e, face);
      }
      const range = new o.Message_ProgressRange();
      try {
        builder.Build(range);
      } finally {
        range.delete();
      }
      if (!builder.IsDone()) return null;
      const result = cast(builder.Shape() as never) as unknown as Shape3D;
      // An oversized chamfer can come back "done" with faces that cross each other, or without the hole or boss whose
      // outline on a face beside the edge it ran over whole, or with its bevel through a hole from another side.
      if (validShape(result) && solidCount(result.wrapped) === solidCount(shape.wrapped) && fitsFaces(builder, result)) return { builder, result };
      free(result);
      return null;
    };
    const tried = (which: readonly number[]) => {
      try {
        return build(which);
      } catch (e) {
        if (e instanceof WebAssembly.RuntimeError) throw e;
        return null;
      }
    };
    const every = chains.map((_, c) => c);
    const built = tried(every);
    if (!built) {
      const fits = (c: number) => {
        const alone = tried([c]);
        if (alone) free(alone.result);
        return alone !== null;
      };
      const bad = chains.length === 1 ? 0 : every.slice(0, MAX_CHAINS_TRIED).find((c) => !fits(c));
      const amount = distance2 !== null ? `${distance} × ${distance2} mm` : angle !== null ? `${distance} mm at ${Number(((angle * 180) / Math.PI).toFixed(6))}°` : `${distance} mm`;
      if (bad !== undefined) throw new KernelFailure(operation, `a chamfer of ${amount} does not fit at ${edgeText(chains[bad]!.find((k) => picked.includes(k)) ?? chains[bad]![0]!)}: it needs more room than the faces beside the edge have, or runs into another part of the body; make it smaller${angle !== null ? " or its angle less steep" : ""}`, summary);
      throw new KernelFailure(operation, every.length > MAX_CHAINS_TRIED ? `the chamfers of ${amount} do not fit: one of them needs more room than the faces beside it have or runs into another part of the body, or they run into each other; make them smaller or chamfer fewer edges` : `the chamfers of ${amount} do not fit together: they run into each other; make them smaller or chamfer fewer edges`, summary);
    }
    made = built.result;
    const { builder } = built;
    const resultFaces = explore(made.wrapped as unknown as Occ, "TopAbs_FACE");
    temps.push(...resultFaces);
    const resultRoles: (string | null)[] = resultFaces.map(() => null);
    const claim = (images: readonly Occ[], role: string) => {
      for (const image of images) {
        const at = resultFaces.findIndex((r) => r.IsSame(image));
        if (at >= 0 && resultRoles[at] === null) resultRoles[at] = role;
      }
    };
    const images = (l: Occ): Occ[] => {
      temps.push(l);
      const out = listItems(l);
      temps.push(...out);
      return out;
    };
    // A face of the input keeps its role, trimmed or as it was.
    inputFaces.forEach((f, k) => {
      if (builder.IsDeleted(f)) return;
      const modified = images(builder.Modified(f));
      claim(modified.length ? modified : [f], roleOf(k));
    });
    // A bevel is named after the edge it replaced, picked or of its chain, and the patch where bevels meet after its corner.
    for (const k of chains.flat()) {
      const role = edgeRole(k);
      if (role !== undefined) claim(images(builder.Generated(owners[k]!.edge)), nameBy(names.blend, role));
    }
    for (const k of chains.flat()) {
      const ends = explore(owners[k]!.edge, "TopAbs_VERTEX");
      temps.push(...ends);
      for (const v of ends) {
        const vertex = o.TopoDS.Vertex(v);
        const p = o.BRep_Tool.Pnt(vertex);
        temps.push(vertex, p);
        const at: Vec3 = [Number(p.X()), Number(p.Y()), Number(p.Z())];
        const corner = names.topology.vertices?.find((x) => dist(x.point, at) < EPS);
        if (corner) claim(images(builder.Generated(v)), nameBy(names.blend, corner.role));
      }
    }
    let named: readonly { face: Occ; role: string }[] = resultFaces.map((face, k) => ({ face, role: resultRoles[k] ?? `face:${k}` }));
    let warning: string | undefined;
    if (size.corner === "mitre") {
      const chained = new Set(chains.flat());
      const faceOf = (list: readonly Occ[], beside?: number): number => {
        const at = list.map((x) => resultFaces.findIndex((r) => r.IsSame(x))).filter((k) => k >= 0 && (beside === undefined || shapeDistance(resultFaces[k]!, resultFaces[beside]!) < EPS));
        return at.length === 1 ? at[0]! : -1;
      };
      const corners: { vertex: Occ; edges: number[] }[] = [];
      for (const [k, owner] of owners.entries()) {
        const ends = explore(owner.edge, "TopAbs_VERTEX");
        temps.push(...ends);
        for (const v of ends) {
          const corner = corners.find((x) => x.vertex.IsSame(v));
          if (!corner) corners.push({ vertex: v, edges: [k] });
          else if (!corner.edges.includes(k)) corner.edges.push(k);
        }
      }
      const cut: FlatCorner[] = [];
      for (const { vertex, edges } of corners) {
        // Upstream: every edge at the corner is chamfered. Four or more it closes with the flat cut whatever is asked.
        if (edges.length !== 3 || !edges.every((k) => chained.has(k))) continue;
        const patch = faceOf(images(builder.Generated(vertex)));
        if (patch < 0) continue;
        const [a, b, c] = edges.map((k) => owners[k]!.faces) as [number[], number[], number[]];
        const shared = [[c, a], [a, b], [b, c]].map(([x, y]) => x!.find((f) => y!.includes(f)));
        const bevels = edges.map((k) => faceOf(images(builder.Generated(owners[k]!.edge)), patch));
        const sides = shared.map((f) => {
          if (f === undefined) return -1;
          const modified = images(builder.Modified(inputFaces[f]!));
          return faceOf(modified.length ? modified : [inputFaces[f]!], patch);
        });
        const p = o.BRep_Tool.Pnt(o.TopoDS.Vertex(vertex));
        const point: Vec3 = [Number(p.X()), Number(p.Y()), Number(p.Z())];
        temps.push(p);
        const at = names.topology.vertices?.find((x) => dist(x.point, point) < EPS)?.role ?? `at ${pointText(point)} mm`;
        cut.push({ at, patch, bevels: bevels as [number, number, number], sides: sides as [number, number, number] });
      }
      if (cut.length) {
        const { made: pointed, flat } = mitred(made, named.map((x) => x.role), cut);
        if (pointed) {
          free(made);
          made = pointed.shape;
          const faces = explore(made.wrapped as unknown as Occ, "TopAbs_FACE");
          temps.push(...faces);
          named = faces.map((face, k) => ({ face, role: pointed.roles[k]! }));
        }
        if (flat.length) warning = flatCorners(flat);
      }
    }
    const raw = named.map(({ face, role }, index) => {
      const r = cast(face as never) as unknown as ReplicadFace;
      return { index, role, center: tuple(r.center), normal: tuple(r.normalAt()) };
    });
    const out = { body: { __brand: "Body", shape: made } as ReplicadBody as Body, topology: namedTopology(made, raw), ...(warning ? { notices: [{ code: "cornerFlat" as const, detail: warning }] } : {}) };
    made = null;
    return out;
  } catch (e) {
    latchTrap(e); // before the free: never on a trapped instance
    if (made) freeAfterFailure(made);
    if (e instanceof KernelFailure) throw e;
    throw explain(operation, e, summary);
  } finally {
    if (!trapped) for (const t of temps.reverse()) t.delete();
  }
}

// ---- Shell: a solid hollowed out, leaving walls (upstream kernel::shell and eval.rs's Shell arm at b01cd951) ----

/** How far a point of a shell may lie from where its wall puts it. */
const SHELL_TOL = 1e-4;
/** Samples a side of a face's parameter range is tried at, for the points a shell is checked below. */
const SHELL_GRID = [0.5, 0.17, 0.83, 0.34, 0.66] as const;
/** The most points one face is checked below. */
const SHELL_SAMPLES = 9;

/** One solid being shelled: its faces, which of them are opened, and what the check reads of them, worked out once. */
interface ShellSource {
  readonly solid: Shape3D;
  readonly faces: readonly Occ[];
  /** The faces' indices in the body. */
  readonly index: readonly number[];
  /** Positions in `faces`. */
  readonly open: readonly number[];
  readonly walls: readonly number[];
  readonly wallShape: Occ;
  /** By fixed order, as a shell made of it is measured: what that gets wrong of the walls both have. */
  readonly volume: number;
  /** Its bounding box's diagonal. */
  readonly size: number;
  readonly areas: readonly number[];
  /** Points off the boundary of each face, with the outward normal there. */
  samples(face: number): readonly { at: Vec3; normal: Vec3 }[];
  /** The edges two faces share, and the pairs of faces that run smoothly into each other along one. */
  readonly edges: readonly { edge: Occ; faces: readonly [number, number] }[];
  readonly pairs: readonly (readonly [number, number])[];
  /** The faces' triangles, for walls of `t`. */
  triangles(t: number): readonly FaceTriangles[];
}

/** The triangles of each of a shape's faces, no farther from them than `tolerance`: of a copy, as meshing leaves its
 *  triangles on the shape. */
function faceTriangles(shape: Shape3D, tolerance: number): FaceTriangles[] {
  const copy = copied(shape), faces = copy.faces;
  try {
    const at = new Map(faces.map((f, k) => [f.hashCode, k]));
    const { vertices, triangles, faceGroups } = copy.mesh({ tolerance, angularTolerance: 0.2 });
    const out = faces.map(() => new Float64Array(0));
    for (const { faceId, start, count } of faceGroups) {
      const k = at.get(faceId);
      if (k !== undefined) out[k] = Float64Array.from({ length: count * 3 }, (_, i) => vertices[3 * triangles[start + Math.floor(i / 3)]! + (i % 3)]!);
    }
    return out;
  } catch (e) {
    latchTrap(e); // before the free
    throw e;
  } finally {
    freeAfterFailure(...faces, copy);
  }
}

/** How far the triangles a shell of `t` is checked on may lie from its faces, on a body of `size`. Not finer for walls
 *  much thinner than the body: the triangles of a round grow without end then, and the check with them (a rounded 40 mm
 *  box took 108 s at 0.01 mm). */
const shellMeshTolerance = (t: number, size: number): number => Math.max(t / 100, size * 2e-5);

/** What a face of one side's walls is: a face of the body the wall stands on (`wall`), what is left of an opened face
 *  or, on walls grown outward, their end beside it (`rim`), the wall's far side (`offset`), or the side of an opening cut
 *  straight out where the opened face runs smoothly into a wall (`opening`). `face` is a position in ShellSource.faces. */
interface ShellFace {
  readonly kind: "wall" | "rim" | "offset" | "opening";
  readonly face: number;
}

/** A shell of one solid, each of its faces explained. */
interface ShellPart {
  readonly shape: Shape3D;
  readonly faces: readonly ShellFace[];
}

/** An offset exactly as deep as a round's radius, or to where two walls' far sides coincide, leaves nothing there, or two
 *  faces in one place, and OCCT fails on it. One that goes farther, by these parts of the thickness, and back does not. */
const SHELL_DETOURS = [0.1, 0.5] as const;

/** How near (mm) the walls' thickness is to a round's radius where OCCT's plain offset can fail on what is left of its far
 *  side: seen up to 0.0005 mm. */
const SHELL_NEAR_ROUND = 0.002;

/** From how many crowdedHoles on a cavity is not made on its own: one fewer than OCCT was seen to trap on. */
const SHELL_CROWD = 3;

type ShellOffset = readonly [join: "GeomAbs_Intersection" | "GeomAbs_Arc", intersection: boolean];
/** How OCCT's offset is asked, in the order tried: its faces meet at their intersections, sharp, as upstream's do. The
 *  second finds the cavity of a wall thicker than a round, whose inner side is gone. The last rounds what it grows apart
 *  at a corner, which the check refuses; where nothing grows apart it answers bodies the others do not (a loop of rounds
 *  whose corners are sharp). */
const SHELL_OFFSETS: readonly ShellOffset[] = [["GeomAbs_Intersection", false], ["GeomAbs_Intersection", true], ["GeomAbs_Arc", true]];

/** How far a point lies from the whole surface a face is on, past the face's own edges. */
function surfaceDistance(face: Occ, p: Vec3): number {
  const o = occ();
  const asFace = o.TopoDS.Face(face);
  const loc = new o.TopLoc_Location();
  const surface = o.BRep_Tool.Surface(asFace, loc);
  const pnt = new o.gp_Pnt(p[0], p[1], p[2]);
  const placed = loc.Transformation(), trsf = placed.Inverted();
  const local = pnt.Transformed(trsf);
  const project = new o.GeomAPI_ProjectPointOnSurf(local, surface);
  try {
    return Number(project.NbPoints()) > 0 ? Number(project.LowerDistance()) : Infinity;
  } finally {
    free(project, local, trsf, placed, pnt, surface, loc, asFace);
  }
}

/** Whether an edge is only a point in space, as at a cone's tip. */
function isDegenerated(edge: Occ): boolean {
  const o = occ(), asEdge = o.TopoDS.Edge(edge);
  try {
    return Boolean(o.BRep_Tool.Degenerated(asEdge));
  } finally {
    asEdge.delete();
  }
}

interface FaceBox {
  readonly low: Vec3;
  readonly high: Vec3;
}

/** The box round a face. */
function boxOf(face: Occ): FaceBox {
  const box = (cast(face as never) as unknown as ReplicadFace).boundingBox;
  try {
    const [low, high] = box.bounds;
    return { low: tuple(low), high: tuple(high) };
  } finally {
    box.delete();
  }
}

/** How far apart two boxes lie, 0 where they meet: what is in them is at least as far apart. */
const boxGap = (a: FaceBox, b: FaceBox): number => Math.hypot(...[0, 1, 2].map((i) => Math.max(0, a.low[i]! - b.high[i]!, b.low[i]! - a.high[i]!)));

/** Points of a face off its boundary, up to `most`, spread over it: from a grid of its parameters, or, on a face a grid
 *  misses (the rim of a shell), a little in from the middles of its edges: on a rim far narrower than long, by parts of its
 *  width. */
function spreadPoints(face: Occ, most: number): Vec3[] {
  const f = cast(face as never) as unknown as ReplicadFace;
  const edges = explore(face, "TopAbs_EDGE");
  const temps: Occ[] = [...edges];
  try {
    const margin = Math.max(1e-6, bodySize(f as unknown as Shape3D) * 1e-4);
    const outline = compoundOf(edges, temps);
    const out: Vec3[] = [];
    const take = (p: Vec3, off = margin) => {
      if (pointDistance(face, p) < SHELL_TOL / 10 && pointDistance(outline, p) > off) out.push(p);
    };
    for (const i of SHELL_GRID) for (const j of SHELL_GRID) if (out.length < most) take(tuple(f.pointOnSurface(i, j)));
    if (out.length) return out;
    // A band is about as wide as twice its area over its outline.
    const width = (2 * measureArea(f as never)) / edges.reduce((sum, e) => sum + (cast(e as never) as unknown as ReplicadEdge).length, 0);
    const steps = [100 * margin, 10 * margin, 2 * margin, 0.2 * margin, width / 4, width / 40];
    for (const e of edges) {
      if (isDegenerated(e)) continue;
      const edge = cast(e as never) as unknown as ReplicadEdge;
      const mid = tuple(edge.pointAt(0.5)), across = unit(cross(tuple(edge.tangentAt(0.5)), faceNormalNear(face, mid)));
      for (const step of steps) for (const side of [1, -1]) if (out.length < most) take(add(mid, across, side * step), Math.min(margin, step / 2));
    }
    return out;
  } catch (e) {
    latchTrap(e); // before the free
    throw e;
  } finally {
    freeAfterFailure(...temps);
  }
}

/** The boolean of two shapes whose faces need no names. */
function plainBoolean(kind: "fuse" | "cut", a: Shape3D, b: Shape3D): Shape3D {
  return runBoolean(kind, [{ shape: a, roles: [] }], [{ shape: b, roles: [] }]).shape;
}

/** The closed offset of a solid by `distance` (inward when negative), and what became of each face in `follow`. Null when
 *  OCCT answers nothing, or nothing a boolean could take. */
function closedOffset(solid: Shape3D, distance: number, [join, intersection]: ShellOffset, follow: readonly Occ[], temps: Occ[]): { shape: Shape3D; images: Occ[][] } | null {
  const o = occ();
  const mk = new o.BRepOffsetAPI_MakeOffsetShape();
  const range = new o.Message_ProgressRange();
  temps.push(mk, range);
  mk.PerformByJoin(solid.wrapped, distance, 1e-7, o.BRepOffset_Mode.BRepOffset_Skin, intersection, false, o.GeomAbs_JoinType[join], false, range);
  if (!mk.IsDone()) return null;
  const made = mk.Shape();
  temps.push(made);
  if (made.IsNull()) return null;
  const shape = closedShellsSolid(made);
  temps.push(shape as unknown as Occ);
  if (solidCount(shape.wrapped) === 0 || !validShape(shape) || !(volumeBy("fixed", shape).volume > 0)) return null;
  // The far side of a round of just this radius: a face without an area.
  const own = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
  temps.push(...own);
  if (own.some((f) => !(measureArea(cast(f as never) as never) > SHELL_TOL * SHELL_TOL))) return null;
  const images = follow.map((f) => {
    const out = offsetImages(mk, f, "TopAbs_FACE");
    temps.push(...out);
    return out;
  });
  return { shape, images };
}

/** The closed offset of a solid inward by `t`, nowhere nearer to the solid's faces than that, or null. With `past`, the way
 *  round a round of just that radius, whose far side is a line OCCT cannot build: offset too far, where the round is
 *  gone, and back, its neighbours meeting sharp. */
function insetOf(solid: Shape3D, t: number, how: ShellOffset, past: number, follow: readonly Occ[], temps: Occ[]): { shape: Shape3D; images: Occ[][] } | null {
  let out = closedOffset(solid, -t * (1 + past), how, follow, temps);
  if (out && past > 0) {
    const far = out, back = closedOffset(far.shape, t * past, how, far.images.flat(), temps);
    let at = 0;
    out = back && { shape: back.shape, images: far.images.map((x) => back.images.slice(at, (at += x.length)).flat()) };
  }
  if (!out) return null;
  const faces = [out.shape, solid].map((s) => explore(s.wrapped as unknown as Occ, "TopAbs_FACE"));
  temps.push(...faces.flat());
  return facesApart(faces[0]!, faces[1]!, temps) < t - shellSlack(t) ? null : out;
}

/** How far apart two sets of faces lie. OCCT throws on two spheres or cylinders about one centre or axis, which are as far
 *  apart everywhere: each pair is then measured on its own, and one it throws on between points of the two. */
function facesApart(a: readonly Occ[], b: readonly Occ[], temps: Occ[]): number {
  const measured = (x: Occ, y: Occ): number | null => {
    try {
      return shapeDistance(x, y);
    } catch (e) {
      if (e instanceof WebAssembly.RuntimeError) throw e;
      return null;
    }
  };
  const whole = measured(compoundOf(a, temps), compoundOf(b, temps));
  if (whole !== null) return whole;
  const between = (x: Occ, y: Occ) => Math.min(...[[x, y], [y, x]].flatMap(([from, to]) => spreadPoints(from!, SHELL_SAMPLES).map((p) => pointDistance(to!, p))));
  if (a.length === 1 && b.length === 1) return between(a[0]!, b[0]!);
  const boxed = (faces: readonly Occ[]) => faces.map((face) => ({ face, box: boxOf(face) }));
  const boxedB = boxed(b);
  // The pairs whose boxes lie nearest first: most of the others are then farther apart than what is found already.
  const pairs = boxed(a).flatMap((x) => boxedB.map((y) => ({ x: x.face, y: y.face, atLeast: boxGap(x.box, y.box) })));
  let least = Infinity;
  for (const { x, y, atLeast } of pairs.sort((p, q) => p.atLeast - q.atLeast)) {
    if (atLeast >= least) break;
    least = Math.min(least, measured(x, y) ?? between(x, y));
  }
  return least;
}

/** Whether two solids share a point, one wholly inside the other included. */
function solidsMeet(a: Shape3D, b: Shape3D, temps: Occ[]): boolean {
  const faces = [a, b].map((s) => explore(s.wrapped as unknown as Occ, "TopAbs_FACE"));
  temps.push(...faces.flat());
  if (facesApart(faces[0]!, faces[1]!, temps) < SHELL_TOL) return true;
  const within = (inner: readonly Occ[], outer: Shape3D) => spreadPoints(inner[0]!, 1).some((p) => insideAny([outer.wrapped as unknown as Occ], p));
  return within(faces[0]!, b) || within(faces[1]!, a);
}

/** How much nearer than `t` a wall's other side may be measured. */
function shellSlack(t: number): number {
  return Math.max(SHELL_TOL, 1e-5 * t);
}

/** A face swept straight along `along`. */
function sweptFace(face: Occ, along: Vec3, temps: Occ[]): Shape3D {
  const o = occ();
  const v = new o.gp_Vec(along[0], along[1], along[2]);
  const mk = new o.BRepPrimAPI_MakePrism(face, v, false, true);
  const range = new o.Message_ProgressRange();
  temps.push(v, mk, range);
  mk.Build(range);
  // cast makes a handle of its own.
  const raw = mk.Shape(), prism = cast(raw as never) as unknown as Shape3D;
  temps.push(raw, prism as unknown as Occ);
  return prism;
}

/** `base` joined to the faces swept straight along `along`. */
function sweptOn(base: Shape3D, faces: readonly { face: Occ; along: Vec3 }[], temps: Occ[]): Shape3D {
  return faces.reduce((out, { face, along }) => {
    const joined = plainBoolean("fuse", out, sweptFace(face, along, temps));
    temps.push(joined as unknown as Occ);
    return joined;
  }, base);
}

/** Runs one way of building a shell: null where OCCT answers nothing or throws, but a trap is thrown on. What the way
 *  allocates is freed, all but what it returns. */
function attempt(build: (temps: Occ[]) => Shape3D | null): Shape3D | null {
  const temps: Occ[] = [];
  let made: Shape3D | null = null;
  try {
    return (made = build(temps));
  } catch (e) {
    latchTrap(e); // before the free: never on a trapped instance
    if (trapped) throw e;
    return null;
  } finally {
    const kept = made as unknown;
    freeAfterFailure(...temps.filter((t) => t !== kept).reverse());
  }
}

/** One way of building a side's walls. */
interface ShellWay {
  readonly build: (temps: Occ[]) => Shape3D | null;
  /** Whether the way itself has checked the cavity's distance from the walls, closed, before it was opened. */
  readonly inset: boolean;
}

/** The ways one side of a solid's walls is built, tried in order until one passes checkedShell: OCCT's thick solid, which
 *  opens a face itself, then the cavity (or the grown body) made apart and cut. `side` is −1 for walls inside the body, 1
 *  for walls grown out of it; `smooth`: an opened face runs smoothly into a wall; `pasts`: by how much more than `t`, as
 *  parts of it, an offset into the body goes before it comes back (SHELL_DETOURS), 0 for straight there. OCCT traps on some
 *  offsets that have no answer, and its module is lost then, so a way is left out where it cannot be right: the cavity where
 *  the holes are `crowded` (crowdedHoles). What only a later way needs to know is worked out when it is its turn: mostly the
 *  first one is right. */
function* shellWays(src: ShellSource, t: number, side: 1 | -1, smooth: boolean, pasts: readonly number[], crowded: () => boolean): Generator<ShellWay, void> {
  const o = occ();
  const flat = src.open.every((k) => surfaceKind(src.faces[k]!) === "plane");
  const outward = src.open.map((k) => src.samples(k)[0]?.normal ?? faceNormalNear(src.faces[k]!, faceCenter(src.faces[k]!)));
  /** The solid and its opened faces, copied: an offset that fails can leave the shape it was given changed. */
  const own = (temps: Occ[]): { solid: Shape3D; open: Occ[] } => {
    const solid = copied(src.solid);
    const faces = explore(solid.wrapped as unknown as Occ, "TopAbs_FACE");
    temps.push(solid as unknown as Occ, ...faces);
    return { solid, open: src.open.map((k) => faces[k]!) };
  };
  const way = (inset: boolean, build: ShellWay["build"]): ShellWay => ({ build, inset });
  // On a free-form wall each way takes seconds, and the others fail where the first does.
  const offsets = src.walls.some((k) => surfaceKind(src.faces[k]!) === "free") ? SHELL_OFFSETS.slice(0, 1) : SHELL_OFFSETS;
  // A flat opened face that runs smoothly into a wall comes back from OCCT's own operation without a cavity.
  if (src.open.length && pasts.includes(0) && !(side === -1 && flat && smooth)) {
    for (const [join, intersection] of offsets) yield way(false, (temps) => {
      const { solid, open } = own(temps);
      const list = new o.NCollection_List_TopoDS_Shape();
      const mk = new o.BRepOffsetAPI_MakeThickSolid();
      const range = new o.Message_ProgressRange();
      temps.push(list, mk, range);
      for (const f of open) list.Append(f);
      mk.MakeThickSolidByJoin(solid.wrapped, list, side * t, 1e-7, o.BRepOffset_Mode.BRepOffset_Skin, intersection, false, o.GeomAbs_JoinType[join], false, range);
      if (!mk.IsDone()) return null;
      const made = mk.Shape();
      temps.push(made);
      return made.IsNull() ? null : (cast(made as never) as unknown as Shape3D);
    });
  }
  if (!flat || (side === -1 && crowded())) return;
  // Far sides that run into each other need their faces' intersections worked out; without, OCCT finds none, or traps.
  const apart = () => (offsets.length > 1 && !meetingWalls(src, t).next().done ? offsets.slice(1) : offsets);
  if (side === -1) {
    const straight = pasts.includes(0) ? apart() : offsets;
    for (const past of pasts) {
      const hows = past ? offsets.slice(1) : straight;
      // An offset too deep for the body has no answer to come back from.
      if (past && !roomBehind(src, src.walls, t * (1 + past))) continue;
      // The whole body's inset, the open faces' own insets carried straight out: where the closed body has room for one.
      if (!src.open.length || roomBehind(src, src.faces.map((_, k) => k), t * (1 + past))) for (const how of hows) yield way(true, (temps) => {
        const { solid, open } = own(temps);
        const cavity = insetOf(solid, t, how, past, open, temps);
        if (!cavity || cavity.images.some((x) => !x.length)) return null;
        const opened = sweptOn(cavity.shape, cavity.images.flatMap((x, k) => x.map((face) => ({ face, along: scale3(outward[k]!, 2 * t + 1) }))), temps);
        return plainBoolean("cut", solid, opened);
      });
      // The body carried on straight past its open faces, so that a hole or a step close to one is offset whole.
      if (src.open.length && !smooth) for (const how of hows) yield way(true, (temps) => {
        const { solid, open } = own(temps);
        const longer = sweptOn(solid, open.map((face, k) => ({ face, along: scale3(outward[k]!, 3 * t + 1) })), temps);
        const pieces = explore(longer.wrapped as unknown as Occ, "TopAbs_SOLID");
        temps.push(...pieces);
        if (pieces.length !== 1) return null;
        const cavity = insetOf(cast(pieces[0]! as never) as unknown as Shape3D, t, how, past, [], temps);
        return cavity && plainBoolean("cut", solid, cavity.shape);
      });
    }
    return;
  }
  // The grown body less the body, cut off at each opened face's plane, which nothing of the body may reach past.
  const reach = 2 * (bodySize(src.solid) + 4 * t + 1);
  const at = src.open.map((k) => src.samples(k)[0]?.at ?? null);
  if (at.some((p, k) => p === null || pastPlane(src.solid, p, outward[k]!))) return;
  for (const how of apart()) yield way(false, (temps) => {
    const { solid } = own(temps);
    const grown = closedOffset(solid, t, how, [], temps);
    if (!grown) return null;
    let out = plainBoolean("cut", grown.shape, solid);
    at.forEach((p, k) => {
      temps.push(out as unknown as Occ);
      const n = outward[k]!, u = unit(Math.abs(n[2]) < 0.9 ? cross(n, [0, 0, 1]) : cross(n, [1, 0, 0])), v = cross(n, u);
      const corner = (i: number, j: number): Vec3 => add(add(p!, u, i * reach), v, j * reach);
      const edges = [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]].map(([i, j, l, m]) => makeLine([...corner(i!, j!)], [...corner(l!, m!)]));
      const wire = assembleWire(edges), face = makeFace(wire);
      temps.push(...(edges as unknown as Occ[]), wire as unknown as Occ, face as unknown as Occ);
      out = plainBoolean("cut", out, sweptFace(face.wrapped as unknown as Occ, scale3(n, reach), temps));
    });
    return out;
  });
}

/** Whether some point inside a solid lies farther than `t` from all of the faces `from` (hasRoom), each point the
 *  triangles offer measured on the shapes. */
function roomBehind(src: ShellSource, from: readonly number[], t: number): boolean {
  const own = [src.solid.wrapped as unknown as Occ], temps: Occ[] = [];
  const flat = src.faces.every((f) => surfaceKind(f) === "plane");
  const wall = from.length === src.walls.length ? src.wallShape : compoundOf(from.map((k) => src.faces[k]!), temps);
  try {
    return hasRoom(src.triangles(t), from, t, SHELL_TOL * 10, flat ? 0 : 2 * shellMeshTolerance(t, src.size), (q) => pointDistance(wall, q) > t + SHELL_TOL && insideAny(own, q));
  } catch (e) {
    latchTrap(e); // before the free
    throw e;
  } finally {
    freeAfterFailure(...temps.reverse());
  }
}

/** The pairs of walls without a common edge that lie nearer to each other than two thicknesses, so that their far sides may
 *  meet. */
function* meetingWalls(src: ShellSource, t: number): Generator<readonly [number, number]> {
  const beside = new Set(src.edges.flatMap(({ faces: [a, b] }) => [`${a},${b}`, `${b},${a}`]));
  const boxes = src.walls.map((k) => ({ k, box: boxOf(src.faces[k]!) }));
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
    if (beside.has(`${a.k},${b.k}`) || boxGap(a.box, b.box) >= 2 * t) continue;
    if (facesApart([src.faces[a.k]!], [src.faces[b.k]!], []) < 2 * t) yield [a.k, b.k];
  }
}

/** The round holes with a flat bottom whose walls run into another wall, by the face round each. A cavity between three of
 *  them OCCT never finds, and between four its offset traps on one body in four; between through holes or pockets it
 *  does. */
function crowdedHoles(src: ShellSource, t: number): number[] {
  const next = new Map<number, Set<number>>();
  for (const { faces: [a, b] } of src.edges) for (const [k, m] of [[a, b], [b, a]] as const) if (k !== m) next.set(k, (next.get(k) ?? new Set()).add(m));
  const holes = new Map(src.walls.flatMap((k) => {
    if (surfaceKind(src.faces[k]!) === "plane" || roundRadius(src.faces[k]!, 1) === Infinity) return [];
    const bottom = [...(next.get(k) ?? [])].find((m) => surfaceKind(src.faces[m]!) === "plane" && next.get(m)!.size === 1);
    return bottom === undefined ? [] : [[k, bottom] as const];
  }));
  if (holes.size < SHELL_CROWD) return [];
  // What lies behind a hole's bottom does not count: the cavity goes round the hole.
  const level = (k: number, m: number) => surfaceKind(src.faces[m]!) === "plane" && Math.abs(dot(faceNormalNear(src.faces[k]!, faceCenter(src.faces[k]!)), faceNormalNear(src.faces[m]!, faceCenter(src.faces[m]!)))) > 1 - 1e-6;
  const crowded = new Set<number>();
  for (const [a, b] of meetingWalls(src, t)) for (const [k, m] of [[a, b], [b, a]] as const) if (holes.has(k) && !level(holes.get(k)!, m)) crowded.add(k);
  return [...crowded];
}

/** Two walls whose far sides only just touch at a thickness of `t`, or null: over the whole of the first (`whole`, as of a
 *  bore and the cylinder round it), or else only somewhere, as along a line. */
function wallsTouch(src: ShellSource, t: number, side: 1 | -1): { walls: readonly [number, number]; whole: boolean } | null {
  let somewhere: readonly [number, number] | null = null;
  for (const k of src.walls) {
    const touched = src.samples(k).map(({ at, normal }) => {
      const q = add(at, normal, side * t);
      return src.walls.find((m) => m !== k && Math.abs(pointDistance(src.faces[m]!, q) - t) < SHELL_TOL && dot(normal, faceNormalNear(src.faces[m]!, q)) < 0);
    });
    const other = touched.find((m) => m !== undefined);
    if (other === undefined) continue;
    if (touched.every((m) => m === other)) return { walls: [k, other], whole: true };
    somewhere ??= [k, other];
  }
  return somewhere && { walls: somewhere, whole: false };
}

/** Whether a corner of a shape, or the middle of an edge of it, lies past the plane through `p` with normal `n`. */
function pastPlane(shape: Shape3D, p: Vec3, n: Vec3): boolean {
  const edges = shape.edges;
  try {
    return edges.some((e) => [0, 0.25, 0.5, 0.75, 1].some((s) => dot(sub(tuple(e.pointAt(s)), p), n) > SHELL_TOL));
  } finally {
    free(...edges);
  }
}

/** What each face of a solid's walls is, read from where it lies, or null when one is nothing a shell has: OCCT answers
 *  walls that cross or bulge, with success. The walls go `t` to one side of the body's faces (`side`: −1 into the body). */
function shellFaces(src: ShellSource, result: readonly Occ[], t: number, side: 1 | -1, smooth: ReadonlySet<number>): ShellFace[] | null {
  const facing = (k: number, q: Vec3, n: Vec3) => dot(n, faceNormalNear(src.faces[k]!, q));
  const on = (k: number, q: Vec3) => pointDistance(src.faces[k]!, q) < SHELL_TOL;
  const onSurface = (k: number, q: Vec3) => surfaceDistance(src.faces[k]!, q) < SHELL_TOL;
  /** The nearest to `q` of the faces, the first of two as near. */
  const nearestOf = (ks: readonly number[], q: Vec3): number | undefined => {
    if (ks.length < 2) return ks[0];
    return ks.map((k) => ({ k, d: pointDistance(src.faces[k]!, q) })).sort((x, y) => x.d - y.d || x.k - y.k)[0]!.k;
  };
  const out: ShellFace[] = [];
  for (const face of result) {
    const p = spreadPoints(face, 1)[0];
    if (!p) return null;
    const n = faceNormalNear(face, p);
    // The far side of a wall stands off it by the thickness, the wall's material between them.
    const foot = add(p, n, -t);
    const find = (): ShellFace | null => {
      const wall = src.walls.find((k) => on(k, p) && -side * facing(k, p, n) > 1 - SHELL_TOL);
      if (wall !== undefined) return { kind: "wall", face: wall };
      const left = src.open.find((k) => on(k, p) && facing(k, p, n) > 1 - SHELL_TOL);
      if (left !== undefined) return { kind: "rim", face: left };
      const across = src.walls.find((k) => on(k, foot) && side * facing(k, foot, n) > 1 - SHELL_TOL);
      if (across !== undefined) return { kind: "offset", face: across };
      // Past the edges of the face it goes with, on the surface that face is part of.
      const end = side === 1 ? nearestOf(src.open.filter((k) => facing(k, p, n) > 1 - SHELL_TOL && onSurface(k, p)), p) : undefined;
      if (end !== undefined) return { kind: "rim", face: end };
      const past = nearestOf(src.walls.filter((k) => onSurface(k, foot) && Math.abs(surfaceDistance(src.faces[k]!, p) - t) < SHELL_TOL), foot);
      if (past !== undefined) return { kind: "offset", face: past };
      // An opening has a side of its own only where the opened face runs smoothly into a wall.
      const opening = side === -1 ? nearestOf(src.open.filter((k) => smooth.has(k) && Math.abs(facing(k, p, n)) < SHELL_TOL), p) : undefined;
      return opening === undefined ? null : { kind: "opening", face: opening };
    };
    const found = find();
    if (!found) return null;
    out.push(found);
  }
  return out;
}

/** The shell of one side of a solid's walls when it is what a shell is, each face explained; null when it is not. Checked
 *  against what the word means, not against how OCCT made it: every face of the body that stays is there whole, the
 *  other side of the walls is nowhere nearer to them than the thickness, and what lies deeper than the thickness is
 *  gone. `inset`: the cavity's distance from the walls was checked before it was opened. */
function checkedShell(src: ShellSource, made: Shape3D, t: number, side: 1 | -1, smooth: ReadonlySet<number>, inset: boolean): ShellPart | null {
  const temps: Occ[] = [];
  try {
    const solids = explore(made.wrapped as unknown as Occ, "TopAbs_SOLID");
    temps.push(...solids);
    if (!solids.length || !validShape(made)) return null;
    // The fixed-order integral: the adaptive one can run forever on a face an offset left without an area.
    const { volume } = volumeBy("fixed", made);
    if (!(volume > 0) || (side === -1 && !(volume < src.volume * (1 - 1e-9)))) return null;
    const faces = explore(made.wrapped as unknown as Occ, "TopAbs_FACE");
    temps.push(...faces);
    const areas = faces.map((f) => measureArea(cast(f as never) as never));
    if (areas.some((a) => !(a > SHELL_TOL * SHELL_TOL))) return null;
    // Walls that touch along a line share an edge four faces meet at: such a body encloses no volume (measure).
    if (openEdgeCount(made) > 0) return null;
    const said = shellFaces(src, faces, t, side, smooth);
    if (!said) return null;
    // The walls whole: neither a hole's lost nor one cut short.
    const left = src.faces.map(() => 0);
    said.forEach((s, k) => { if (s.kind === "wall" || s.kind === "rim") left[s.face]! += areas[k]!; });
    const near = (a: number, b: number) => Math.abs(a - b) <= 1e-4 * b + SHELL_TOL;
    if (!src.walls.every((k) => near(left[k]!, src.areas[k]!))) return null;
    // An opened face that is still whole was not opened. A flat one's area is exact, and a slit in it may be tiny.
    const whole = (k: number) => (surfaceKind(src.faces[k]!) === "plane" ? src.areas[k]! - left[k]! < 1e-9 * src.areas[k]! + SHELL_TOL * SHELL_TOL : near(left[k]!, src.areas[k]!));
    if (side === -1 && src.open.some(whole)) return null;
    const others = faces.filter((_, k) => said[k]!.kind === "offset");
    if (!others.length) return null;
    // An opening cut straight out beside a round it runs into comes nearer to it than that, down to nothing at its end.
    if (!(inset && smooth.size) && facesApart(others, src.walls.map((k) => src.faces[k]!), temps) < t - shellSlack(t)) return null;
    // It comes nearer to no other wall: beside one that leans, straight out would cut into it.
    const straight = faces.filter((_, k) => said[k]!.kind === "opening");
    const rounds = new Set(smooth);
    for (const k of rounds) for (const [a, b] of src.pairs) if (a === k) rounds.add(b); else if (b === k) rounds.add(a);
    const beside = src.walls.filter((k) => !rounds.has(k)).map((k) => src.faces[k]!);
    if (straight.length && beside.length && facesApart(straight, beside, temps) < t - shellSlack(t)) return null;
    const own = [src.solid.wrapped as unknown as Occ];
    const step = Math.max(SHELL_TOL * 10, 1e-3 * t);
    const wall = (at: Vec3): boolean => pointDistance(src.wallShape, at) > t + step / 2;
    // Where two walls turn away from each other, their far sides meet sharp, farther from the edge between them than the
    // thickness; beside an opened face that leans, a wall's far side runs on past the wall's own edge. Only there, right
    // beside that edge, may the walls be thicker.
    const sharp = (at: Vec3): boolean => src.edges.some(({ edge, faces: [a, b] }) => {
      const walls = [a, b].filter((k) => src.walls.includes(k));
      if (!walls.length || pointDistance(edge, at) > 10 * t) return false;
      const mid = edgeMid(edge), turn = dot(faceNormalNear(src.faces[a]!, mid), faceNormalNear(src.faces[b]!, mid));
      const corner = walls.length === 2 ? 2 / Math.sqrt(Math.max(0, (1 + turn) / 2)) : 1.5 / Math.sqrt(Math.max(0, 1 - turn * turn));
      return pointDistance(edge, at) <= corner * t && walls.every((k) => {
        const d = surfaceDistance(src.faces[k]!, at);
        return d < t + step / 2 || d === Infinity;
      });
    });
    /** Whether the shell holds a point it should not: deeper than the walls are thick. */
    const leftSolid = (q: Vec3): boolean => insideAny(own, q) === (side === -1) && wall(q) && insideAny(solids, q) && !sharp(q);
    for (let k = 0; k < src.faces.length; k++) {
      const opened = src.open.includes(k);
      for (const { at, normal } of src.samples(k)) {
        const q = add(at, normal, side * (opened ? step : t + step));
        if (opened && side === 1 ? insideAny(solids, q) : leftSolid(q)) return null;
      }
    }
    // Every face as large as its triangles, and the body as they enclose it: OCCT can cut a face along the wrong edges and
    // call it valid, and its area and the body's volume are then another shape's.
    const fine = shellMeshTolerance(t, src.size), meshed = faceTriangles(made, fine), told = meshed.map(measureTriangles);
    // Triangles cut the corners of a round outline, by their tolerance along its length, and flatten a bent face.
    const off = (k: number) => {
      const edges = explore(faces[k]!, "TopAbs_EDGE");
      temps.push(...edges);
      const outline = edges.reduce((sum, e) => sum + (cast(e as never) as unknown as ReplicadEdge).length, 0);
      return outline * fine + areas[k]! * (surfaceKind(faces[k]!) === "plane" ? 1e-6 : 0.03) + SHELL_TOL;
    };
    if (told.some((m, k) => Math.abs(m.area - areas[k]!) > off(k))) return null;
    const enclosed = told.reduce((sum, m) => sum + m.volume, 0), skin = areas.reduce((sum, a) => sum + a, 0);
    if (Math.abs(enclosed - volume) > skin * fine + 1e-4 * volume) return null;
    // The same all over the walls: a room OCCT left solid is a sound body in itself, and may lie between those points.
    const flat = src.walls.every((k) => surfaceKind(src.faces[k]!) === "plane"), more = flat ? t * 0.01 : 5 * fine;
    if (solidBehindWalls(src.triangles(t), src.walls, meshed, side, t, more).some(leftSolid)) return null;
    return { shape: made, faces: said };
  } catch (e) {
    latchTrap(e); // before the free
    if (trapped) throw e;
    return null;
  } finally {
    freeAfterFailure(...temps);
  }
}

/** The pairs of faces that run smoothly into each other: along an edge they share their normals agree at its middle. */
function smoothPairs(faces: readonly Occ[], edges: ShellSource["edges"]): (readonly [number, number])[] {
  return edges.flatMap(({ edge, faces: [a, b] }) => {
    const mid = edgeMid(edge);
    return dot(faceNormalNear(faces[a]!, mid), faceNormalNear(faces[b]!, mid)) > Math.cos(1e-3) ? [[a, b] as const] : [];
  });
}

/** The radius of a face that is a round bent toward `side`: a cylinder's, a sphere's, or the small one of a torus (a
 *  filleted rim). Infinity for any other face. Read from how its normal turns: this OCCT build has no gp_Torus. */
function roundRadius(face: Occ, side: 1 | -1): number {
  const f = cast(face as never) as unknown as ReplicadFace;
  const type = f.geomType;
  if (type !== "CYLINDRE" && type !== "SPHERE" && type !== "TORUS") return Infinity;
  // Two points of the round's own circle, at most half a turn apart.
  const [p, q] = [0.25, 0.75].map((x) => tuple(type === "CYLINDRE" ? f.pointOnSurface(x, 0.5) : f.pointOnSurface(0.5, x))) as [Vec3, Vec3];
  const across = sub(q, p), turn = (-side * dot(sub(faceNormalNear(face, q), faceNormalNear(face, p)), across)) / dot(across, across);
  return turn > 0 ? 1 / turn : Infinity;
}

/** Whether a face's surface is pieced together without a common derivative across its joints, which OCCT refuses to
 *  offset. A spline through more than two fitted points sweeps one. */
function isKinked(face: Occ): boolean {
  const o = occ();
  const asFace = o.TopoDS.Face(face), adaptor = new o.BRepAdaptor_Surface(asFace, true);
  try {
    const sharp = o.GeomAbs_Shape.GeomAbs_C0;
    return adaptor.UContinuity() === sharp || adaptor.VContinuity() === sharp;
  } finally {
    freeAll([adaptor, asFace]);
  }
}

/** Whether a face is a cone that runs to its point (a drilled hole's bottom). */
function hasTip(face: Occ): boolean {
  if ((cast(face as never) as unknown as ReplicadFace).geomType !== "CONE") return false;
  const edges = explore(face, "TopAbs_EDGE");
  try {
    return edges.some(isDegenerated);
  } finally {
    freeAll(edges);
  }
}

/** Whether a face is the pointed bottom of a hole (hasTip), the body all round it: OCCT cannot offset it to either side,
 *  and takes minutes to find out. A body's own point, as a solid cone's, it can. */
function isDrilledTip(src: ShellSource, k: number): boolean {
  if (!hasTip(src.faces[k]!)) return false;
  // Seen from the body's side, such a face rises from its tangent plane, and a body's own point falls away from it.
  const [p, ...others] = src.samples(k);
  return p !== undefined && others.reduce((sum, q) => sum + dot(sub(q.at, p.at), p.normal), 0) > 0;
}

/** A cone and a flat face beside it, along its axis, whose walls of `t` into the body would pinch the cavity off: at an end
 *  the cone's far side is nearer to its axis than the flat face's, as at the waist of a part turned by less than a full
 *  turn. OCCT's offset does not come back from many of these (14 minutes and more), and nothing can stop it. */
function pinchedCone(src: ShellSource, t: number): readonly [cone: number, flat: number] | null {
  for (const k of src.walls) {
    const face = cast(src.faces[k]! as never) as unknown as ReplicadFace;
    if (face.geomType !== "CONE") continue;
    // Its axis, from the normals round it at one height, which meet on it: this OCCT build has no gp_Cone.
    const at = [0.1, 0.5, 0.9].map((u) => tuple(face.pointOnSurface(u, 0.5))) as [Vec3, Vec3, Vec3], [n0, n1, n2] = at.map((p) => faceNormalNear(src.faces[k]!, p)) as [Vec3, Vec3, Vec3];
    const turn = sub(n1, n0), axis = { origin: add(at[0], n0, -dot(sub(at[1], at[0]), turn) / dot(turn, turn)), direction: unit(cross(turn, sub(n2, n0))) };
    const beside = src.edges.flatMap(({ edge, faces: [a, b] }) => (a === b || (a !== k && b !== k) ? [] : [{ m: a === k ? b : a, p: edgeMid(edge) }]));
    const along = ({ m, p }: (typeof beside)[number]) => surfaceKind(src.faces[m]!) === "plane" && Math.abs(dot(faceNormalNear(src.faces[m]!, p), axis.direction)) < 1e-6;
    // How far from the axis the far side ends, where it meets its neighbour's.
    const ends = beside.filter((x) => !along(x)).map(({ m, p }) => {
      const own = faceNormalNear(src.faces[k]!, p), next = faceNormalNear(src.faces[m]!, p), s = -t / (1 + dot(own, next));
      const v = sub(add(add(p, own, s), next, s), axis.origin);
      return Math.hypot(...add(v, axis.direction, -dot(v, axis.direction)));
    });
    const least = Math.min(...ends);
    const flat = beside.filter(along).find(({ m, p }) => t + dot(sub(axis.origin, p), faceNormalNear(src.faces[m]!, p)) > least);
    if (flat) return [k, flat.m];
  }
  return null;
}

/** Walls of `t` on one side of a solid, by the first way that makes them right; a KernelFailure that says why none does. */
function solidWalls(src: ShellSource, t: number, side: 1 | -1, roleOf: (face: number) => string, whole: number, temps: Occ[], summary: string): ShellPart {
  const operation = "shell";
  const isOpen = (k: number) => src.open.includes(k);
  const tangent = src.pairs.filter(([a, b]) => isOpen(a) !== isOpen(b)).map(([a, b]) => (isOpen(a) ? { open: a, wall: b } : { open: b, wall: a }));
  const smooth = new Set(tangent.map((x) => x.open));
  const size = `${Number(t.toPrecision(6))} mm`, half = whole !== t ? ` (half of the ${Number(whole.toPrecision(6))} mm, on each side of the faces)` : "";
  const text = (k: number) => roleOf(src.index[k]!);
  // Known before anything is built: on each, OCCT can take minutes, or trap.
  const pointed = src.walls.find((k) => isDrilledTip(src, k));
  if (pointed !== undefined) throw new KernelFailure(operation, `the kernel cannot build the wall round the point of the cone ${text(pointed)}; shell the body before it (a drilled hole's flat bottom, tip_angle 180, can stay)`, summary);
  if (side === -1 && !roomBehind(src, src.walls, t)) throw new KernelFailure(operation, `walls of ${size}${half} leave nothing to hollow out: they fill the body, which is nowhere thick enough for two of them and a cavity between; make them thinner`, summary);
  const pinched = side === -1 ? pinchedCone(src, t) : null;
  if (pinched) throw new KernelFailure(operation, `the kernel cannot build walls of ${size}${half} on the cone ${text(pinched[0])} beside the flat face ${text(pinched[1])}: where the cone is narrow they close the hollow off; make them thinner, or shell the body as a full turn and cut it after`, summary);
  const gap = (k: number) => Math.abs(roundRadius(src.faces[k]!, side) - t), least = Math.min(...src.walls.map(gap));
  let crowd: number[] | null = null;
  const holes = () => (crowd ??= side === -1 ? crowdedHoles(src, t) : []), crowded = () => holes().length >= SHELL_CROWD;
  const built = (pasts: readonly number[]): ShellPart | null => {
    for (const way of shellWays(src, t, side, smooth.size > 0, pasts, crowded)) {
      const made = attempt(way.build);
      if (!made) continue;
      const part = checkedShell(src, made, t, side, smooth, way.inset);
      if (part) {
        temps.push(made as unknown as Occ);
        return part;
      }
      freeAfterFailure(made);
    }
    return null;
  };
  const free = src.walls.some((k) => surfaceKind(src.faces[k]!) === "free");
  const pasts = free || least > SHELL_NEAR_ROUND ? [0] : least > SHELL_TOL ? [0, ...SHELL_DETOURS] : SHELL_DETOURS;
  const straight = built(pasts);
  if (straight) return straight;
  const touching = least > SHELL_NEAR_ROUND ? wallsTouch(src, t, side) : null;
  const detour = touching?.whole && side === -1 && !free ? built(SHELL_DETOURS) : null;
  if (detour) return detour;
  // The cause, from the body: OCCT answers none.
  const round = src.walls.find((k) => gap(k) <= SHELL_NEAR_ROUND);
  if (round !== undefined) throw new KernelFailure(operation, `walls of ${size}${half} are as thick as the radius of ${text(round)}, whose far side shrinks to a line the kernel cannot build; make them a little thinner or thicker, or change the round`, summary);
  const kinked = src.walls.find((k) => isKinked(src.faces[k]!));
  if (kinked !== undefined) throw new KernelFailure(operation, `the kernel cannot build the wall on ${text(kinked)}, a face whose curvature jumps along it, as a spline's through fitted points does; draw it with control points (sketch.spline.control_point), arcs or lines`, summary);
  const tip = src.walls.find((k) => hasTip(src.faces[k]!));
  if (tip !== undefined) throw new KernelFailure(operation, `the kernel cannot build the wall round the point of the cone ${text(tip)}; shell the body before it`, summary);
  if (tangent[0]) throw new KernelFailure(operation, `the opened face ${text(tangent[0].open)} runs smoothly into ${text(tangent[0].wall)}, and walls of ${size}${half} cannot be cut off there; open the faces it runs into as well (tangent_chain), ${side === 1 ? "grow the walls inward (direction inside), " : ""}or shell the body before that round`, summary);
  if (src.open.some((k) => surfaceKind(src.faces[k]!) !== "plane")) throw new KernelFailure(operation, `the kernel cannot open ${src.open.filter((k) => surfaceKind(src.faces[k]!) !== "plane").map(text).join(", ")} between walls of ${size}${half}: a curved face opens only where the walls beside it meet it at an edge and go on past it; open a flat face instead, or cut the opening after the shell`, summary);
  if (side === -1) for (const k of src.open) {
    if (src.samples(k).every(({ at, normal }) => pointDistance(src.wallShape, add(at, normal, -SHELL_TOL * 10)) < t))
      throw new KernelFailure(operation, `the opened face ${text(k)} is too narrow to open between walls of ${size}${half}: they close over it; make them thinner or open a wider face`, summary);
  }
  if (touching) throw new KernelFailure(operation, `walls of ${size}${half} on ${text(touching.walls[0])} and ${text(touching.walls[1])} would only just touch, along a line or a face the kernel cannot build; make them a little thinner or thicker`, summary);
  if (crowded()) throw new KernelFailure(operation, `walls of ${size}${half} round ${holes().length} blind holes run into each other or into other walls, where the kernel cannot build a cavity (${holes().map(text).join(", ")}); make them thinner, or shell the body before those holes`, summary);
  const shells = shellsOf(src.solid);
  temps.push(...shells);
  if (shells.length > 1) throw new KernelFailure(operation, `the kernel cannot build walls of ${size}${half} on a body with a closed cavity inside; open the cavity first (a shell that made it: name a face to open), or shell the body before the cavity is made`, summary);
  throw new KernelFailure(operation, `the kernel cannot build walls of ${size}${half} on this body: somewhere they run into each other, or are thicker than a round or a narrow part has room for; make them thinner, or shell the body before its rounds and holes`, summary);
}

/** The order the pieces of one face are numbered in, the same at every thickness. The rims an opened face leaves (`opened`,
 *  by role), one round its outline and one round each hole in it, may have one centre, which leaves nothing to order
 *  them by but the last digits: they go by the first of the face's own edges on each, in the face's order of them, which
 *  neither the thickness nor a turn of the body changes. Other pieces go by their centres, equal up to rounding taken as equal, then the larger first. */
function shellPieceOrder<T extends { index: number; role: string; center: Vec3 }>(raw: readonly T[], faces: readonly Occ[], opened: ReadonlyMap<string, Occ>, temps: Occ[]): (a: T, b: T) => number {
  // Cut off between round numbers, where no drawn part has its centre.
  const cell = (x: number) => Math.floor(x / 1e-5 + 0.3183);
  const byPlace = (p: Vec3, q: Vec3) => cell(p[0]) - cell(q[0]) || cell(p[1]) - cell(q[1]) || cell(p[2]) - cell(q[2]);
  const shared = new Set(raw.map((f) => f.role).filter((role, k, all) => all.indexOf(role) !== k));
  const keys = new Map<T, { edge: number; size: number }>();
  const edgesOf = new Map([...shared].map((role) => {
    const face = opened.get(role), edges = face ? explore(face, "TopAbs_EDGE") : [];
    temps.push(...edges);
    return [role, edges.map(edgeMid)] as const;
  }));
  for (const f of raw) {
    if (!shared.has(f.role)) continue;
    const edge = edgesOf.get(f.role)!.findIndex((p) => pointDistance(faces[f.index]!, p) < SHELL_TOL);
    keys.set(f, { edge: edge < 0 ? Infinity : edge, size: bodySize(cast(faces[f.index]! as never) as unknown as Shape3D) });
  }
  return (a, b) => {
    const x = keys.get(a)!, y = keys.get(b)!;
    return (x.edge === y.edge ? 0 : x.edge - y.edge) || byPlace(a.center, b.center) || cell(y.size) - cell(x.size);
  };
}

/** shell (upstream kernel::shell, offset_faces and eval.rs's Shell arm at b01cd951): the body hollowed out, `open` (face
 *  indices) opened. A body in several pieces is hollowed in those the opened faces are on, in all when none is opened. */
function shelledShape(shape: Shape3D, open: readonly number[], options: ShellOptions, names: ShellNames): { body: Body; topology: Topology; pieces: number } {
  const o = occ();
  const operation = "shell";
  const { thickness, direction, tangentChain } = options;
  const summary = `walls of ${thickness} mm ${direction}, ${open.length === 1 ? "1 opened face" : `${open.length} opened faces`}`;
  if (!(Number.isFinite(thickness) && thickness >= MIN_SHELL_MM)) throw new KernelFailure(operation, `the thickness must be finite and at least ${MIN_SHELL_MM} mm`, summary);
  refuseOpen(operation, shape, summary);
  if (hasScrewWall(shape)) throw new KernelFailure(operation, "the body has a modeled thread or coil, whose faces the kernel cannot offset; shell it before the thread is cut", summary);
  const temps: Occ[] = [];
  let made: Shape3D | null = null;
  try {
    const inputFaces = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
    temps.push(...inputFaces);
    const roles = new Map(names.topology.faces.map((f) => [f.index, f.role]));
    const roleOf = (k: number) => roles.get(k) ?? `face:${k}`;
    const picked = open.length ? pickedFaces(inputFaces.length, open, operation, summary) : [];
    if (picked.length === inputFaces.length) throw new KernelFailure(operation, "opening every face leaves no walls: open fewer faces, or none for a closed hollow body", summary);
    const opened = tangentChain && picked.length ? smoothChain(shape, inputFaces, picked) : picked;
    if (opened.length === inputFaces.length) throw new KernelFailure(operation, "tangent_chain opens every face of this body, leaving no walls: turn it off to open only the picked faces", summary);
    const solids = explore(shape.wrapped as unknown as Occ, "TopAbs_SOLID");
    temps.push(...solids);
    const parts: { shape: Shape3D; roles: string[] }[] = [];
    solids.forEach((solid) => {
      const faces = explore(solid, "TopAbs_FACE");
      temps.push(...faces);
      const index = faces.map((f) => inputFaces.findIndex((x) => x.IsSame(f)));
      const own = [...faces.keys()];
      const openHere = own.filter((k) => opened.includes(index[k]!)), walls = own.filter((k) => !openHere.includes(k));
      const asShape = cast(solid as never) as unknown as Shape3D;
      if (picked.length && !openHere.length) return void parts.push({ shape: asShape, roles: index.map(roleOf) });
      if (!walls.length) throw new KernelFailure(operation, "opening every face of a piece of the body leaves it no walls: open fewer faces", summary);
      const seen = new Map<number, { at: Vec3; normal: Vec3 }[]>(), meshed = new Map<number, FaceTriangles[]>();
      const edges = edgeOwners(faces, temps).flatMap(({ edge, faces: [a, b, ...more] }) => (b === undefined || more.length ? [] : [{ edge, faces: [a!, b] as const }]));
      const size = bodySize(asShape);
      const src: ShellSource = {
        edges, pairs: smoothPairs(faces, edges),
        triangles: (t) => {
          let m = meshed.get(t);
          if (!m) meshed.set(t, (m = faceTriangles(asShape, shellMeshTolerance(t, size))));
          return m;
        },
        solid: asShape, faces, index, open: openHere, walls,
        wallShape: compoundOf(walls.map((k) => faces[k]!), temps),
        volume: volumeBy("fixed", asShape).volume,
        size,
        areas: faces.map((f) => measureArea(cast(f as never) as never)),
        samples: (k) => {
          let s = seen.get(k);
          if (!s) seen.set(k, (s = spreadPoints(faces[k]!, SHELL_SAMPLES).map((at) => ({ at, normal: faceNormalNear(faces[k]!, at) }))));
          return s;
        },
      };
      /** The walls of `t` to one side, each face named. */
      const side = (t: number, s: 1 | -1) => {
        const part = solidWalls(src, t, s, roleOf, thickness, temps, summary);
        return {
          shape: part.shape,
          roles: part.faces.map(({ kind, face }) => {
            const role = roleOf(index[face]!);
            return kind === "rim" ? role : kind === "opening" ? nameBy(names.opening, role) : (kind === "offset") === (s === 1) ? role : nameBy(names.inner, role);
          }),
        };
      };
      if (direction !== "both") return void parts.push(side(thickness, direction === "outside" ? 1 : -1));
      // Half to each side: the two walls meet all over the body's own faces, which end up inside the joined one.
      const grown = side(thickness / 2, 1), cavity = side(thickness / 2, -1);
      const joined = runBoolean("fuse", [grown], [cavity]);
      temps.push(joined.shape as unknown as Occ);
      const [whole, sum] = [volumeProperties(joined.shape).volume, volumeProperties(grown.shape).volume + volumeProperties(cavity.shape).volume];
      if (!validShape(joined.shape) || openEdgeCount(joined.shape) > 0 || Math.abs(whole - sum) > 1e-6 * sum || joined.roles.includes(null)) throw new KernelFailure(operation, `the kernel cannot join the ${thickness / 2} mm walls inside and outside the body's faces; use direction inside or outside`, summary);
      parts.push({ shape: joined.shape, roles: joined.roles as string[] });
    });
    // The pieces of a body are shelled each on its own: walls grown outward must not run into another piece.
    if (direction !== "inside" && parts.some((a, i) => parts.slice(i + 1).some((b) => solidsMeet(a.shape, b.shape, temps))))
      throw new KernelFailure(operation, `the body is in ${parts.length} pieces, and walls of ${thickness} mm grown ${direction === "both" ? "to both sides" : "outward"} on one run into another; use direction inside, make them thinner, or shell the pieces as bodies of their own`, summary);
    made = cast(compoundOf(parts.map((p) => p.shape.wrapped as unknown as Occ), temps) as never) as unknown as Shape3D;
    const resultFaces = explore(made.wrapped as unknown as Occ, "TopAbs_FACE");
    temps.push(...resultFaces);
    const said = parts.flatMap((p) => p.roles);
    if (said.length !== resultFaces.length) throw new KernelFailure(operation, "the walls do not carry the faces they were built with", summary);
    const raw = resultFaces.map((f, index) => {
      const r = cast(f as never) as unknown as ReplicadFace;
      return { index, role: said[index]!, center: tuple(r.center), normal: tuple(r.normalAt()) };
    });
    numberDuplicateRoles(raw, shellPieceOrder(raw, resultFaces, new Map(opened.map((k) => [roleOf(k), inputFaces[k]!])), temps));
    const out = { body: { __brand: "Body", shape: made } as ReplicadBody as Body, topology: namedTopology(made, raw), pieces: solidCount(made.wrapped) };
    made = null;
    return out;
  } catch (e) {
    latchTrap(e); // before the free: never on a trapped instance
    if (made) freeAfterFailure(made);
    if (e instanceof KernelFailure) throw e;
    throw explain(operation, e, summary);
  } finally {
    if (!trapped) for (const t of temps.reverse()) t.delete();
  }
}

// ---- Surface fillet and chamfer: a round or bevel where two bodies meet ----

/** The faces of `shape` beside each of its distinct edges: for each edge, the indices (in `faces`) of the faces that
 *  hold it. Handles go into `temps`. */
function edgeOwners(faces: readonly Occ[], temps: Occ[]): { edge: Occ; faces: number[] }[] {
  const o = occ();
  const out: { edge: Occ; faces: number[] }[] = [];
  const buckets = new Map<number, { edge: Occ; faces: number[] }[]>();
  faces.forEach((face, k) => {
    for (const e of explore(face, "TopAbs_EDGE")) {
      const h = Number(o.ReplicadShapeHasher.HashCode(e, HASH_CODE_MAX));
      const bucket = buckets.get(h) ?? [];
      const same = bucket.find((b) => b.edge.IsSame(e));
      if (same) {
        if (!same.faces.includes(k)) same.faces.push(k);
        e.delete();
        continue;
      }
      const entry = { edge: e, faces: [k] };
      bucket.push(entry), buckets.set(h, bucket), out.push(entry), temps.push(e);
    }
  });
  return out;
}

/** Points along an edge between two faces that are not both flat where their normals are compared (between flat ones they
 *  are the same all along). */
const TURN_STATIONS = 9;

/** How the edges and faces of `shape` hang together (EdgeTopology); handles go into `temps`. */
function edgeTopologyOf(shape: Occ, temps: Occ[]): EdgeTopology {
  const o = occ(), keep = (x: Occ): Occ => (temps.push(x), x);
  const edges = distinctEdges(shape), faces = explore(shape, "TopAbs_FACE");
  temps.push(...edges, ...faces);
  const buckets = new Map<number, number[]>(), hash = (e: Occ) => Number(o.ReplicadShapeHasher.HashCode(e, HASH_CODE_MAX));
  edges.forEach((e, k) => {
    const h = hash(e), at = buckets.get(h);
    if (at) at.push(k);
    else buckets.set(h, [k]);
  });
  const indexOf = (e: Occ): number => buckets.get(hash(e))?.find((k) => edges[k]!.IsSame(e)) ?? -1;
  /** Per edge, the faces it bounds, each with whether the edge runs forward along that face's outline. */
  const uses = edges.map((): { face: number; forward: boolean }[] => []);
  const planes: (Vec3 | null)[] = [];
  const outlines = faces.map((f, k) => {
    planes.push(surfaceKind(f) === "plane" ? unit(tuple((cast(f as never) as unknown as ReplicadFace).normalAt())) : null);
    const outer = keep(o.BRepTools.OuterWire(keep(o.TopoDS.Face(f)))), wires = explore(f, "TopAbs_WIRE");
    temps.push(...wires);
    const loops = wires.map((w) => {
      const run = explore(w, "TopAbs_EDGE");
      temps.push(...run);
      const loop = run.flatMap((e) => {
        if (isDegenerated(e)) return [];
        const edge = indexOf(e), forward = e.Orientation() === o.TopAbs_Orientation.TopAbs_FORWARD;
        uses[edge]!.push({ face: k, forward });
        const ends = explore(e, "TopAbs_VERTEX");
        temps.push(...ends);
        // The explorer turns an edge's corners with the edge: the forward one is where the outline comes in.
        const from = ends.find((v) => v.Orientation() === o.TopAbs_Orientation.TopAbs_FORWARD), to = ends.find((v) => v !== from);
        return [{ edge, from: from ?? null, to: to ?? null }];
      });
      return { outer: Boolean(w.IsSame(outer)), edges: inOrder(loop) };
    });
    return { flat: planes[k] !== null, loops: [...loops.filter((l) => l.outer), ...loops.filter((l) => !l.outer)].map((l) => l.edges).filter((l) => l.length > 0) };
  });
  const facts = edges.map((edge, k): EdgeFacts => {
    const at = uses[k]!, beside = [...new Set(at.map((u) => u.face))];
    if (!at.length) return { faces: [], line: null, turn: null, convex: null };
    const e = cast(edge as never) as unknown as ReplicadEdge;
    const line = e.geomType === "LINE" ? ([tuple(e.startPoint), tuple(e.endPoint)] as const) : null;
    if (at.length !== 2 || beside.length !== 2) return { faces: beside, line, turn: null, convex: null };
    const [a, b] = beside as [number, number], forward = at[0]!.forward;
    const stations = planes[a] && planes[b] ? [0.5] : Array.from({ length: TURN_STATIONS }, (_, i) => (i + 0.5) / TURN_STATIONS);
    let turn = -1, side = 0;
    for (const t of stations) {
      const p = tuple(e.pointAt(t)), na = planes[a] ?? faceNormalNear(faces[a]!, p), nb = planes[b] ?? faceNormalNear(faces[b]!, p);
      const across = cross(na, nb), angle = (Math.atan2(Math.hypot(...across), dot(na, nb)) * 180) / Math.PI;
      if (!(angle > turn)) continue;
      turn = angle;
      // Seen from outside, a face lies to the left of its outline: `b` facing away from that side is an outer corner.
      const along = unit(tuple(e.tangentAt(t)));
      side = dot(nb, cross(na, along)) * (forward ? 1 : -1);
    }
    return { faces: beside, line, turn: turn < 0 ? null : turn, convex: turn < 0 || Math.abs(side) < 1e-6 ? null : side < 0 };
  });
  return { edges: facts, faces: outlines };
}

/** The edges of one outline in the order they run round it (the explorer gives them as they were added). Where several
 *  go on from a corner, a closed one there comes first (a cylinder wall's rim before its seam). */
function inOrder(run: readonly { readonly edge: number; readonly from: Occ | null; readonly to: Occ | null }[]): number[] {
  const left = [...run], out: number[] = [];
  const meets = (a: Occ | null, b: Occ | null) => a !== null && b !== null && Boolean(a.IsSame(b));
  let end: Occ | null = null;
  while (left.length) {
    const on = left.flatMap((e, i) => (meets(end, e.from) ? [i] : []));
    const next = on.find((i) => meets(left[i]!.from, left[i]!.to)) ?? on.find((i) => left[i]!.edge !== out.at(-1)) ?? on[0] ?? 0;
    const [e] = left.splice(next, 1);
    out.push(e!.edge);
    end = e!.to ?? e!.from;
  }
  return out;
}

/** The unit normal of a face at the point on it nearest `at`, turned the way the face faces. A cone's comes from OCCT with
 *  the length of its radius, so normals compared with each other must be made unit first. */
function faceNormalNear(face: Occ, at: Vec3): Vec3 {
  return surfaceAt(face, ...surfaceParameters(face, at)).normal;
}

/** The point of a face's surface at these of its own parameters, and the unit normal there, turned the way the face faces. */
function surfaceAt(face: Occ, u: number, v: number): { readonly at: Vec3; readonly normal: Vec3 } {
  return withTemps((temps) => {
    const o = occ();
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const p = keep(new o.gp_Pnt()), n = keep(new o.gp_Vec());
    keep(new o.BRepGProp_Face(keep(o.TopoDS.Face(face)), false)).Normal(u, v, p, n);
    const [at, normal] = [p, n].map((x): Vec3 => [Number(x.X()), Number(x.Y()), Number(x.Z())]) as [Vec3, Vec3];
    return { at, normal: unit(normal) };
  });
}

/** The parameters of the point of a face's surface nearest `p`: replicad's uvCoordinates, which frees what it searches
 *  with only when the garbage collector next runs. For a free-form surface that is some 17 MB a call, and a check that asks
 *  for a few hundred points would fill the kernel's 4 GB before it returns. */
function surfaceParameters(face: Occ, p: Vec3): [number, number] {
  return withTemps((temps) => {
    const o = occ();
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const surface = keep(o.BRep_Tool.Surface(keep(o.TopoDS.Face(face))));
    const { U, V } = keep(new o.GeomAPI_ProjectPointOnSurf(keep(new o.gp_Pnt(...p)), surface, o.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad)).LowerDistanceParameters(0, 0) as unknown as { U: number; V: number };
    return [U, V];
  });
}

/** Seam edges joined end to end, as groups of their indices (upstream: a seam is a chain of edges between the two). */
function seamGroups(edges: readonly Occ[], tol: number): number[][] {
  const ends = edges.map((e) => {
    const r = cast(e as never) as unknown as ReplicadEdge;
    return [tuple(r.startPoint), tuple(r.endPoint)] as [Vec3, Vec3];
  });
  const group = edges.map((_, k) => k);
  const root = (k: number): number => (group[k] === k ? k : (group[k] = root(group[k]!)));
  for (let i = 0; i < edges.length; i++)
    for (let j = i + 1; j < edges.length; j++)
      if (ends[i]!.some((p) => ends[j]!.some((q) => dist(p, q) < tol))) group[root(j)] = root(i);
  const out = new Map<number, number[]>();
  edges.forEach((_, k) => out.set(root(k), [...(out.get(root(k)) ?? []), k]));
  return [...out.values()];
}

/** surfaceCorner (upstream surface_fillet and surface_chamfer, crates/engine/src/cmd/surface.rs at b01cd951): each side
 *  cut by the other, the kept pieces sewn, the seam rounded (BRepFilletAPI_MakeFillet) or bevelled (MakeChamfer) on the
 *  sewn shell, and the result taken apart as `trim` asks. */
function surfaceCornerShapes(a: CornerSide, b: CornerSide, corner: CornerShape, trim: CornerTrim): { body: Body; topology: Topology } {
  const o = occ();
  const operation = corner.kind === "fillet" ? "surfaceFillet" : "surfaceChamfer";
  const what = corner.kind === "fillet" ? "round" : "bevel";
  const size = corner.kind === "fillet" ? corner.radius : corner.distance;
  const summary = `${corner.kind} ${size} mm between ${a.name} and ${b.name}, trim ${trim}`;
  if (!(Number.isFinite(size) && size >= MIN_LENGTH_MM)) throw new KernelFailure(operation, `the ${corner.kind === "fillet" ? "radius" : "distance"} must be finite and at least ${MIN_LENGTH_MM} mm`, summary);
  const sides = [a, b] as const;
  const shapes = sides.map((s) => (s.source.body as ReplicadBody).shape);
  const solid = shapes.map((sh) => solidCount(sh.wrapped) > 0);
  if (solid[0] && solid[1]) throw new KernelFailure(operation, `${a.name} and ${b.name} are both solids: one of them must be a surface`, summary);
  const tol = pickTolerance(Math.max(...shapes.map(bodySize)));
  const temps: Occ[] = [];
  const made: Shape3D[] = [];
  try {
    // Each side as a sheet with its faces' roles: a surface whole, a solid its face at the point.
    const sheets: Occ[] = [];
    const roles: string[][] = [];
    sides.forEach((s, i) => {
      const faces = explore(shapes[i]!.wrapped as unknown as Occ, "TopAbs_FACE");
      temps.push(...faces);
      const roleOf = (k: number) => s.source.topology.faces.find((f) => f.index === k)?.role ?? `face:${k}`;
      if (solid[i]) {
        const k = nearestFace(faces, s.keep, tol);
        if (k < 0) throw new KernelFailure(operation, `${pointText(s.keep)} lies on no face of the solid ${s.name}`, summary);
        sheets.push(faces[k]!), roles.push([roleOf(k)]);
      } else {
        if (pointDistance(shapes[i]!.wrapped as unknown as Occ, s.keep) > tol) throw new KernelFailure(operation, `${pointText(s.keep)} lies on no face of ${s.name}`, summary);
        sheets.push(shapes[i]!.wrapped as unknown as Occ), roles.push(faces.map((_, k) => roleOf(k)));
      }
    });
    // Each cut by the other, and the piece at its point kept.
    const kept: { face: Occ; side: number; role: string }[] = [];
    sides.forEach((s, i) => {
      const other = sheets[1 - i]!;
      if (pointDistance(other, s.keep) < tol) throw new KernelFailure(operation, `pick ${s.name}'s point away from ${sides[1 - i]!.name}: ${pointText(s.keep)} lies where they meet`, summary);
      const cut = splitBy(sheets[i]!, other, temps, operation, summary);
      const k = nearestFace(cut.faces, s.keep, tol);
      if (k < 0) throw new KernelFailure(operation, `${pointText(s.keep)} lies on no face of ${s.name}`, summary);
      const piece = cut.pieces[k]!;
      if (cut.cutEdges.length && new Set(cut.pieces).size === 1) throw new KernelFailure(operation, `${sides[1 - i]!.name} ends inside ${s.name} without cutting it through: extend it to ${s.name}'s edge, or trim ${s.name} first`, summary);
      cut.faces.forEach((f, j) => { if (cut.pieces[j] === piece) kept.push({ face: f, side: i, role: roles[i]![cut.from[j]!] ?? `face:${j}` }); });
    });
    // The kept pieces sewn: the seam is where a face of one side meets a face of the other.
    const sew = new o.BRepBuilderAPI_Sewing(tol, true, true, true, false);
    temps.push(sew);
    for (const k of kept) sew.Add(k.face);
    const range = new o.Message_ProgressRange();
    sew.Perform(range);
    range.delete();
    const sewn = sew.SewedShape();
    temps.push(sewn);
    const sewnFaces = explore(sewn, "TopAbs_FACE");
    temps.push(...sewnFaces);
    const origin = sewnFaces.map((f) => {
      const p = insidePoint(cast(f as never) as unknown as ReplicadFace);
      let best = -1, bestD = tol * 10;
      kept.forEach((k, j) => {
        const d = pointDistance(k.face, p);
        if (d < bestD) (bestD = d), (best = j);
      });
      if (best < 0) throw new KernelFailure(operation, "OCCT lost a face sewing the two surfaces", summary);
      return kept[best]!;
    });
    const seams = edgeOwners(sewnFaces, temps).filter((e) => e.faces.length === 2 && origin[e.faces[0]!]!.side !== origin[e.faces[1]!]!.side);
    if (!seams.length) throw new KernelFailure(operation, `${a.name} and ${b.name} do not meet: nothing to ${corner.kind === "fillet" ? "round" : "bevel"}`, summary);
    const sideFace = (e: { faces: number[] }, side: number) => e.faces.find((f) => origin[f]!.side === side)!;
    // A bevel's reference surface at each seam: the face whose normal points most up (+Z; flip: most down), one surface
    // along a whole seam.
    const reference: number[] = seams.map(() => 0);
    if (corner.kind === "chamfer" && (corner.distance2 !== null || corner.angle !== null)) {
      seams.forEach((e, k) => {
        const mid = edgeMid(e.edge);
        const z = [0, 1].map((side) => faceNormalNear(sewnFaces[sideFace(e, side)]!, mid)[2]);
        reference[k] = (corner.flip ? z[1]! < z[0]! : z[1]! > z[0]!) ? 1 : 0;
      });
      for (const g of seamGroups(seams.map((e) => e.edge), tol)) {
        // A seam between one face of each keeps one reference along it; across several faces each edge must agree.
        if (new Set(g.map((k) => [...seams[k]!.faces].sort().join(","))).size === 1) {
          for (const k of g) reference[k] = reference[g[0]!]!;
          continue;
        }
        const off = g.find((k) => reference[k] !== reference[g[0]!]);
        if (off !== undefined) {
          const at = edgeMid(seams[off]!.edge);
          throw new KernelFailure(operation, `the reference surface (the one whose normal points most ${corner.flip ? "down" : "up"}) changes along the seam through ${pointText(at)} mm: give \`distance\` alone`, summary);
        }
      }
    }
    const build = (picked: readonly number[]): { builder: Occ; result: Occ } => {
      const builder =
        corner.kind === "fillet" ? new o.BRepFilletAPI_MakeFillet(sewn, o.ChFi3d_FilletShape.ChFi3d_Rational) : new o.BRepFilletAPI_MakeChamfer(sewn);
      temps.push(builder);
      for (const k of picked) {
        const e = o.TopoDS.Edge(seams[k]!.edge);
        temps.push(e);
        if (corner.kind === "fillet") builder.Add(corner.radius, e);
        else if (corner.distance2 === null && corner.angle === null) builder.Add(corner.distance, e);
        else {
          const ref = o.TopoDS.Face(sewnFaces[sideFace(seams[k]!, reference[k]!)]!);
          temps.push(ref);
          if (corner.angle !== null) builder.AddDA(corner.distance, corner.angle, e, ref);
          else builder.Add(corner.distance, corner.distance2, e, ref);
        }
      }
      const r = new o.Message_ProgressRange();
      try {
        builder.Build(r);
      } finally {
        r.delete();
      }
      if (!builder.IsDone()) return { builder, result: null as unknown as Occ };
      const result = builder.Shape();
      temps.push(result);
      return { builder, result };
    };
    const all = seams.map((_, k) => k);
    let built: { builder: Occ; result: Occ };
    try {
      built = build(all);
    } catch {
      built = { builder: null as unknown as Occ, result: null as unknown as Occ };
    }
    if (!built.result) {
      // Name the seam that does not take it: the first that fails on its own.
      const bad = seamGroups(seams.map((e) => e.edge), tol).find((g) => {
        try {
          return !build(g).result;
        } catch {
          return true;
        }
      });
      const at = edgeMid(seams[(bad ?? all)[0]!]!.edge);
      throw new KernelFailure(operation, `the ${what} of ${size} mm does not fit the seam through ${pointText(at)} mm: make it ${corner.kind === "fillet" ? "smaller" : "narrower"}`, summary);
    }
    const { builder, result } = built;
    const resultFaces = explore(result, "TopAbs_FACE");
    temps.push(...resultFaces);
    // Each face of the result: a piece of a side (its role), or a round of a seam.
    const info: ({ side: number; role: string } | null)[] = resultFaces.map(() => null);
    const claim = (images: readonly Occ[], x: { side: number; role: string }) => {
      for (const image of images) {
        const at = resultFaces.findIndex((r) => r.IsSame(image));
        if (at >= 0 && info[at] === null) info[at] = x;
      }
    };
    sewnFaces.forEach((f, k) => {
      if (builder.IsDeleted(f)) return;
      const l = builder.Modified(f);
      temps.push(l);
      const images = listItems(l);
      temps.push(...images);
      claim(images.length ? images : [f], { side: origin[k]!.side, role: origin[k]!.role });
    });
    seams.forEach((e) => {
      const l = builder.Generated(e.edge);
      temps.push(l);
      const images = listItems(l);
      temps.push(...images);
      claim(images, { side: -1, role: `${corner.kind === "fillet" ? "blend" : "chamfer"}(${origin[sideFace(e, 0)]!.role}|${origin[sideFace(e, 1)]!.role})` });
    });
    // A corner patch where rounds meet is a round too, after the seam nearest it.
    resultFaces.forEach((f, k) => {
      if (info[k] !== null) return;
      const p = insidePoint(cast(f as never) as unknown as ReplicadFace);
      let best = 0, bestD = Infinity;
      seams.forEach((e, j) => {
        const d = pointDistance(e.edge, p);
        if (d < bestD) (bestD = d), (best = j);
      });
      const e = seams[best]!;
      info[k] = { side: -1, role: `${corner.kind === "fillet" ? "blend" : "chamfer"}(${origin[sideFace(e, 0)]!.role}|${origin[sideFace(e, 1)]!.role})` };
    });
    // What comes back: both sides and the rounds, one side (the first, or the surface beside a solid) and the rounds, or
    // the rounds alone.
    const keepSide = trim === "none" ? null : solid[0] ? 1 : solid[1] ? 0 : trim === "first" ? 0 : -2;
    const chosen = resultFaces.flatMap((f, k) => (info[k]!.side === -1 || keepSide === -2 || info[k]!.side === keepSide ? [k] : []));
    // Several rounds that do not meet are one body with the pieces inside (one body per step).
    const whole = shellOf(chosen.map((k) => resultFaces[k]!));
    made.push(whole);
    if (!validShape(whole)) throw new KernelFailure(operation, `OCCT built an invalid ${what}: the surfaces may meet at too sharp an angle, or the ${what} runs off an edge`, summary);
    // A point that the round cut away picked nothing that is left.
    sides.forEach((s, i) => {
      if (solid[i] || (keepSide !== -2 && keepSide !== i)) return;
      if (pointDistance(whole.wrapped as unknown as Occ, s.keep) > tol) throw new KernelFailure(operation, `the ${what} cuts away ${s.name}'s point ${pointText(s.keep)}: pick a point further from the seam`, summary);
    });
    const faces = explore(whole.wrapped as unknown as Occ, "TopAbs_FACE");
    temps.push(...faces);
    const raw = faces.map((f, index) => {
      const k = resultFaces.findIndex((r) => r.IsSame(f));
      const r = cast(f as never) as unknown as ReplicadFace;
      const center = tuple(r.center), normal = tuple(r.normalAt());
      return { index, role: k >= 0 ? info[k]!.role : `face:${index}`, center, normal };
    });
    const out = { body: { __brand: "Body", shape: whole } as ReplicadBody as Body, topology: namedTopology(whole, raw) };
    made.length = 0;
    return out;
  } catch (e) {
    freeAfterFailure(...made);
    if (e instanceof KernelFailure) throw e;
    throw explain(operation, e, summary);
  } finally {
    for (const t of temps.reverse()) t.delete();
  }
}

// ---- Surface bodies: sheets, open edges and thicken ----

/** An OCCT object or class reached through the module itself: replicad wraps none of the offset, loft, sewing and
 *  shape-fix classes that thicken uses. Every member is callable or constructible and gives another such object; a
 *  number or boolean it returns is read with Number() or as a truth value, an enum value (an object, one per value) is
 *  compared with ===. */
type OccMember =
  | "Add" | "AddWire" | "Axis" | "Build" | "Current" | "Cylinder" | "Direction" | "Edge" | "Face" | "First" | "Generated" | "Tolerance"
  | "GetType" | "HashCode" | "Init" | "IsDone" | "IsSame" | "Location" | "Modified" | "More" | "Next" | "Perform"
  | "PerformByJoin" | "FixOrientation" | "Radius" | "RemoveFirst" | "Reversed" | "SewedShape" | "Shape" | "ShapeType" | "Shell" | "Size"
  | "Normal" | "Solid" | "UVBounds" | "Wire" | "X" | "Y" | "Z" | "delete" | "Append" | "SetArguments"
  | "BRep_Tool" | "BRepTools" | "BRepAlgoAPI_BuilderAlgo" | "NCollection_List_TopoDS_Shape" | "BRepGProp_Face" | "gp_Pnt" | "Degenerated" | "BRepAdaptor_Surface" | "BRepBuilderAPI_MakeSolid" | "BRepBuilderAPI_MakeWire" | "BRepBuilderAPI_Sewing"
  | "BRepOffsetAPI_MakeOffsetShape" | "BRepOffsetAPI_ThruSections" | "BRepPrimAPI_MakePrism" | "Message_ProgressRange"
  | "ReplicadShapeHasher" | "ShapeFix_Face" | "ShapeFix_Solid" | "BRepBuilderAPI_MakeFace" | "TopExp_Explorer" | "TopoDS" | "gp_Vec"
  | "BRepOffset_Mode" | "BRepOffset_Skin" | "GeomAbs_JoinType" | "GeomAbs_Intersection" | "GeomAbs_SurfaceType"
  | "GeomAbs_Cylinder" | "GeomAbs_Plane" | "TopAbs_ShapeEnum" | "TopAbs_FACE" | "TopAbs_EDGE" | "TopAbs_SHELL" | "TopAbs_SOLID" | "TopAbs_SHAPE"
  | "TopAbs_COMPOUND" | "TopAbs_COMPSOLID" | "FS" | "STEPControl_Reader" | "IFSelect_ReturnStatus" | "IFSelect_RetDone" | "ReadFile" | "TransferRoots"
  | "OneShape" | "StepModel" | "NbEntities" | "Value" | "TypeName" | "NbSolution" | "TransferEntity" | "NbShapes" | "IdentLabel" | "IsPartner" | "IsNull"
  | "TopLoc_Location" | "Located" | "Oriented" | "TopAbs_Orientation" | "TopAbs_FORWARD" | "SolidFromShell" | "TopoDS_Builder" | "TopoDS_Compound"
  | "MakeCompound" | "TDocStd_Document" | "TCollection_ExtendedString" | "XCAFDoc_ShapeTool" | "XCAFDoc_DocumentTool" | "ShapeTool" | "Main"
  | "SetAutoNaming" | "AddShape" | "AddSubShape" | "TDataStd_Name" | "Set" | "Interface_Static" | "SetIVal" | "SetCVal" | "XSControl_WorkSession"
  | "STEPCAFControl_Writer" | "SetNameMode" | "SetColorMode" | "SetLayerMode" | "writeFile" | "readFile" | "unlink" | "ColorTool" | "SetColor"
  | "Quantity_ColorRGBA" | "XCAFDoc_ColorType" | "XCAFDoc_ColorSurf" | "gp_Pln" | "gp_Dir" | "Triangulation" | "NbNodes" | "NbTriangles" | "Node"
  | "Triangle" | "Transformation" | "Transformed" | "Orientation" | "TopAbs_REVERSED" | "Surface" | "isNull" | "IsIdentity" | "gp_Trsf" | "SetValues"
  | "NewShape" | "AddComponent" | "UpdateAssemblies" | "TopoDS_Shell" | "MakeShell" | "BRepOffsetAPI_MakeFilling" | "GeomAbs_Shape" | "GeomAbs_C0" | "GeomAbs_C2"
  | "GeomAbs_G1" | "GeomAbs_G2" | "G0Error" | "BRepBuilderAPI_MakeFace" | "Vertex" | "Pnt" | "BRepBuilderAPI_Transform" | "ModifiedShape"
  | "GeomAPI_ProjectPointOnSurf" | "Extrema_ExtAlgo" | "Extrema_ExtAlgo_Grad" | "NbPoints" | "NearestPoint" | "LowerDistanceParameters" | "Get" | "IsUPeriodic" | "IsVPeriodic"
  | "BRepBuilderAPI_MakeEdge" | "TopAbs_VERTEX" | "BRepBuilderAPI_MakeVertex" | "BRepExtrema_DistShapeShape" | "Bounds" | "UPeriod" | "VPeriod"
  | "BRepAlgoAPI_Splitter" | "SetTools" | "OuterWire" | "TopAbs_WIRE" | "ShapeUpgrade_UnifySameDomain" | "AllowInternalEdges" | "Surface_1" | "D1"
  | "D2" | "gp_Pnt2d" | "Geom2d_Line" | "gp_Dir2d" | "gp_Lin2d" | "Geom2dAPI_PointsToBSpline" | "Curve" | "NCollection_Array1_gp_Pnt2d"
  | "NCollection_Array1_gp_Pnt" | "NCollection_Array2_gp_Pnt" | "SetValue" | "GeomAPI_PointsToBSplineSurface" | "GeomAPI_PointsToBSpline"
  | "Interpolate" | "IsUClosed" | "IsVClosed" | "BRepLib" | "BRepBndLib" | "Bnd_Box" | "Enlarge" | "IsOut" | "BuildCurves3d" | "NbKnots" | "BSpline" | "NbUKnots" | "UKnot" | "NbVKnots" | "VKnot" | "EvalD0" | "EvalD1" | "EvalD2" | "D1U" | "D1V" | "D2U" | "D2V" | "UIso"
  | "VIso" | "FirstParameter" | "LastParameter" | "BRepBuilderAPI_MakePolygon" | "Close" | "Edge_1" | "GeomAbs_BSplineSurface"
  | "GeomAbs_BezierSurface" | "gp_Ax1" | "SetRotation" | "BRepPrimAPI_MakeRevol" | "BRepOffsetAPI_MakePipeShell" | "SetTransitionMode"
  | "BRepBuilderAPI_TransitionMode" | "BRepBuilderAPI_RightCorner" | "BRepBuilderAPI_Transformed" | "SetMode" | "gp_Ax2" | "Law_Linear" | "SetLaw"
  | "MakeSolid" | "FirstShape" | "LastShape" | "AddVertex" | "CheckCompatibility" | "GeneratedFace" | "ShapeType" | "BRepFilletAPI_MakeFillet"
  | "BRepFilletAPI_MakeChamfer" | "ChFi3d_FilletShape" | "ChFi3d_Rational" | "IsDeleted" | "AddDA" | "Geom_BSplineSurface" | "NbUPoles" | "NbVPoles"
  | "NbContours" | "Contour" | "NbEdges" | "UDegree" | "VDegree" | "UKnotSequence" | "VKnotSequence" | "Pole" | "SetPole" | "Lower" | "Upper" | "SameParameter" | "LowerDistance"
  | "InnerSolution" | "Inverted" | "GeomAbs_Arc" | "BRepOffsetAPI_MakeThickSolid" | "MakeThickSolidByJoin" | "GeomAbs_Cone" | "GeomAbs_Sphere" | "GeomAbs_Torus" | "UContinuity" | "VContinuity"
  | "NbFreeEdges" | "ModifiedSubShape" | "OrientClosedSolid" | "BRepCheck_Analyzer" | "IsValid" | "NbSolution" | "PointOnShape1" | "ParOnEdgeS1" | "t" | "BRepAdaptor_Curve"
  | "BRepPrimAPI_MakeBox" | "BRepAlgoAPI_Fuse" | "BRepAlgoAPI_Cut" | "SetRunParallel" | "HasErrors" | "SetLinearTolerance" | "SetAngularTolerance" | "KeepShape";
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
function explore(shape: Occ, type: "TopAbs_FACE" | "TopAbs_EDGE" | "TopAbs_WIRE" | "TopAbs_SHELL" | "TopAbs_SOLID" | "TopAbs_VERTEX"): Occ[] {
  const o = occ();
  const ex = new o.TopExp_Explorer(shape, o.TopAbs_ShapeEnum[type], o.TopAbs_ShapeEnum.TopAbs_SHAPE);
  return withTemps((temps) => {
    temps.push(ex);
    const out: Occ[] = [];
    for (; ex.More(); ex.Next()) out.push(ex.Current());
    return out;
  });
}

/** The distinct edges of `shape`, in the order they are explored, for the caller to free: replicad's own `edges` in a
 *  time that grows with their number and not with its square (it compares each edge with every earlier one). */
function distinctEdges(shape: Occ): Occ[] {
  const o = occ();
  const buckets = new Map<number, Occ[]>(), out: Occ[] = [];
  for (const edge of explore(shape, "TopAbs_EDGE")) {
    const h = Number(o.ReplicadShapeHasher.HashCode(edge, HASH_CODE_MAX));
    const bucket = buckets.get(h);
    if (bucket?.some((e) => e.IsSame(edge))) {
      edge.delete();
      continue;
    }
    if (bucket) bucket.push(edge);
    else buckets.set(h, [edge]);
    out.push(edge);
  }
  return out;
}

/** The same edges as replicad's `shape.edges` gives (distinctEdges). */
function edgesOf(shape: Shape3D): Edge[] {
  const found = distinctEdges(shape.wrapped as unknown as Occ);
  const edges = found.map((e) => new Edge(occ().TopoDS.Edge(e) as never));
  freeAll(found);
  return edges;
}

function edgeCount(shape: Shape3D): number {
  const found = distinctEdges(shape.wrapped as unknown as Occ);
  freeAll(found);
  return found.length;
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

/** A revolve's turn in world terms (GeometryKernel.revolveProfiles, revolveSheet): the axis through `at` along the unit
 *  `axis` (the sense that carries the profile toward the sketch normal), `radial` the unit direction from the axis to the
 *  profile in the sketch plane, `start` and `sweep` in radians (sweep > 0: `axis` itself may be turned round for a
 *  negative one), and the sketch-plane reading of the axis. */
interface Turn {
  readonly at: Vec3;
  readonly axis: Vec3;
  readonly radial: Vec3;
  readonly start: number;
  readonly sweep: number;
  readonly origin2: Vec2;
  readonly dir2: Vec2;
  /** Which side of the axis a sketch point lies on, signed (0: on it). */
  readonly side: (q: Vec2) => number;
}

/** The point of a segment farthest to one side of a line: `side` is how far a point lies across it, `n` the unit direction
 *  across, `sign` which way. */
function farthestAcross(s: ProfileSegment, side: (q: Vec2) => number, n: Vec2, sign: 1 | -1): Vec2 {
  const best = (points: readonly Vec2[]) => points.reduce((a, q) => (sign * side(q) > sign * side(a) ? q : a));
  if (s.kind === "line") return best([s.from, s.to]);
  if (s.kind !== "bezier") {
    const r = s.kind === "circle" ? s.r : Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]);
    const far: Vec2 = [s.center[0] + sign * r * n[0], s.center[1] + sign * r * n[1]];
    return s.kind === "circle" || segmentDistance(s, far) < 1e-9 * Math.max(1, r) ? far : best([s.from, s.to]);
  }
  return best(s.pieces.map((pts, k) => {
    const h = homogeneous(pts, s.weights?.[k]);
    const at = (t: number): Vec2 => { const [x, y, w] = homogeneousAt(h, t); return [x / w, y / w]; };
    const off = (t: number) => sign * side(at(t)), N = 32;
    let i = 0;
    for (let j = 1; j <= N; j++) if (off(j / N) > off(i / N)) i = j;
    let a = Math.max(0, i - 1) / N, b = Math.min(N, i + 1) / N;
    for (let step = 0; step < 60; step++) {
      const u = a + (b - a) / 3, v = b - (b - a) / 3;
      if (off(u) < off(v)) a = u;
      else b = v;
    }
    return best([at(i / N), at((a + b) / 2)]);
  }));
}

/** How far a profile reaches past the revolve axis and near which point of the sketch, for a refusal (upstream
 *  crossing_words, #36303): on the side it reaches less far, as moving it that far clears the axis. */
function pastAxis(segments: readonly ProfileSegment[], side: (q: Vec2) => number, n: Vec2): string {
  const reach = ([1, -1] as const).map((sign) => {
    const near = segments.map((s) => farthestAcross(s, side, n, sign)).reduce((a, q) => (sign * side(q) > sign * side(a) ? q : a));
    return { past: Math.abs(side(near)), near };
  }).reduce((a, b) => (b.past < a.past ? b : a));
  const show = (x: number) => String(+x.toFixed(8) || 0);
  return `it reaches ${reach.past < 1e-6 ? "under 0.000001" : show(reach.past)} mm past it, near (${reach.near.map((x) => (Math.abs(x) < 5e-7 ? "0" : show(x))).join(", ")})`;
}

/** The turn a revolve of `segments` makes (GeometryKernel.revolveProfiles), checked: finite, an angle in range, the
 *  segments on one side of the axis. `centre` gives the point whose side fixes the sense. */
function revolveTurn(segments: readonly ProfileSegment[], frame: Frame, axis: PlanarAxis, span: RevolveSpan, summary: string, centre: () => Vec2, crossing: string): Turn {
  const spanNumbers = "toPoint" in span ? span.toPoint : "toPlane" in span ? [...span.toPlane.origin, ...span.toPlane.normal] : [span.start, span.sweep];
  const coords = [...spanNumbers, ...frame.origin, ...axis.origin, ...axis.direction, ...segments.flatMap(segmentCoords)];
  if (!coords.every(Number.isFinite) || coords.some((v) => Math.abs(v) > MODELLING_RANGE_MM)) throw new KernelFailure("revolve", `the profile, the axis and the angles must be finite and within ±${MODELLING_RANGE_MM} mm`, summary);
  if ("sweep" in span) {
    if (!(Math.abs(span.sweep) > 1e-6 && Math.abs(span.sweep) <= 360 + 1e-9)) throw new KernelFailure("revolve", "the size of the revolve angle must be more than 0 and at most 360°; a negative angle turns the other way", summary);
    if (!(Math.abs(span.start) <= 360 + 1e-9)) throw new KernelFailure("revolve", "the revolve's start must be at most a full turn", summary);
  }
  const len = Math.hypot(...axis.direction);
  if (!(len > 0)) throw new KernelFailure("revolve", "revolve axis has no direction", summary);
  const d: Vec2 = [axis.direction[0] / len, axis.direction[1] / len];
  const side = (q: Vec2) => d[0] * (q[1] - axis.origin[1]) - d[1] * (q[0] - axis.origin[0]);
  const sides = segments.flatMap((x) => segmentSamples(x)).map(side);
  const tol = 1e-7 * Math.max(1, ...segments.flatMap(segmentCoords).map(Math.abs));
  if (sides.some((x) => x > tol) && sides.some((x) => x < -tol)) throw new KernelFailure("revolve", `${crossing}: ${pastAxis(segments, side, [-d[1], d[0]])}`, summary);
  if (!sides.some((x) => Math.abs(x) > tol)) throw new KernelFailure("revolve", "the profile lies on the revolve axis", summary);
  const c = centre();
  const sign = side(c) !== 0 ? Math.sign(side(c)) : Math.sign(sides.find((x) => Math.abs(x) > tol)!);
  const world2 = (v: Vec2): Vec3 => add(scale3(frame.xDir, v[0]), frame.yDir, v[1]);
  const along = unit(world2(d));
  // Toward the profile, square to the axis in the sketch plane: d turned a quarter, to the profile's side.
  const radial = unit(world2([-d[1] * sign, d[0] * sign]));
  const k = dot(cross(along, radial), frame.normal) < 0 ? scale3(along, -1) : along;
  const at = add(add(frame.origin, frame.xDir, axis.origin[0]), frame.yDir, axis.origin[1]);
  const [start, sweep] = "sweep" in span ? [(span.start * Math.PI) / 180, (span.sweep * Math.PI) / 180] : [0, sweepTo(span, at, k, radial, summary)];
  // A negative sweep turns the other way: the same span run from its far end.
  return sweep < 0 ? { at, axis: k, radial, start: start + sweep, sweep: -sweep, origin2: axis.origin, dir2: d, side } : { at, axis: k, radial, start, sweep, origin2: axis.origin, dir2: d, side };
}

function spanText(span: RevolveSpan): string {
  return "sweep" in span ? `from ${span.start}° through ${span.sweep}°` : "toPoint" in span ? `to ${pointText(span.toPoint)}` : "to a plane";
}

/** How far a revolve turns to reach its target (upstream revolve_extent_for_handle and revolve_to_plane_point): a
 *  point's angle round the axis from the profile (a full turn where that is none), or the first half of a plane through
 *  the axis the profile meets. A point on the axis, and a plane that does not hold the axis, are refused. */
function sweepTo(span: { toPoint: Vec3 } | { toPlane: { origin: Vec3; normal: Vec3 } }, at: Vec3, k: Vec3, radial: Vec3, summary: string): number {
  const flat = (v: Vec3) => add(v, k, -dot(v, k));
  const angleOf = (v: Vec3) => {
    const a = Math.atan2(dot(cross(radial, v), k), dot(radial, v));
    return a <= 1e-9 ? a + 2 * Math.PI : a;
  };
  if ("toPoint" in span) {
    const v = flat(sub(span.toPoint, at));
    if (Math.hypot(...v) < 1e-9) throw new KernelFailure("revolve", "the revolve target lies on the axis; pick a point away from the axis", summary);
    return angleOf(v);
  }
  const n = unit(span.toPlane.normal);
  const holds = Math.abs(dot(n, k)) < 1e-9 && Math.abs(dot(sub(at, span.toPlane.origin), n)) < 1e-6 * Math.max(1, Math.hypot(...at));
  if (!holds) throw new KernelFailure("revolve", "not supported yet: turning to a plane that does not hold the axis (the solid ending in it); pick a plane through the axis or a point", summary);
  const w = cross(n, k);
  return Math.min(angleOf(w), angleOf(scale3(w, -1)));
}

/** The mean of a profile's outer samples: the point whose side of the axis fixes a solid revolve's sense (upstream
 *  canonical_revolve_axis reads the region's centroid). */
function profileCentre(p: Profile): Vec2 {
  const pts = p.outer.segments.flatMap((x) => segmentSamples(x));
  return [pts.reduce((a, q) => a + q[0], 0) / pts.length, pts.reduce((a, q) => a + q[1], 0) / pts.length];
}

/** The sample of a chain farthest from the axis. */
function farthestFrom(chain: SegmentChain, axis: PlanarAxis): Vec2 {
  const len = Math.hypot(...axis.direction) || 1;
  const d: Vec2 = [axis.direction[0] / len, axis.direction[1] / len];
  let best: Vec2 = [0, 0], far = -1;
  for (const q of chain.flatMap((x) => segmentSamples(x))) {
    const h = Math.abs(d[0] * (q[1] - axis.origin[1]) - d[1] * (q[0] - axis.origin[0]));
    if (h > far) (far = h), (best = q);
  }
  return best;
}

function chainStart(chain: SegmentChain): Vec2 {
  const s = chain[0]!;
  return s.kind === "circle" ? [s.center[0] + s.r, s.center[1]] : s.from;
}

function chainEnd(chain: SegmentChain): Vec2 {
  const s = chain[chain.length - 1]!;
  return s.kind === "circle" ? [s.center[0] + s.r, s.center[1]] : s.to;
}

/** `v` turned `angle` radians about the unit axis `k` (Rodrigues). */
function rotatedVec(v: Vec3, k: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle), s = Math.sin(angle);
  return add(add(scale3(v, c), cross(k, v), s), k, dot(k, v) * (1 - c));
}

/** `shape` turned to the turn's start and revolved through its sweep (OCCT BRepPrimAPI_MakeRevol). */
function revolvedShape(shape: Occ, turn: Turn, temps: Occ[]): Occ {
  const o = occ();
  const pnt = new o.gp_Pnt(...turn.at), dir = new o.gp_Dir(...turn.axis);
  const ax = new o.gp_Ax1(pnt, dir);
  temps.push(pnt, dir, ax);
  let from = shape;
  if (Math.abs(turn.start) > 1e-12) {
    const trsf = new o.gp_Trsf();
    temps.push(trsf);
    trsf.SetRotation(ax, turn.start);
    const mk = new o.BRepBuilderAPI_Transform(shape, trsf, true);
    temps.push(mk);
    from = mk.Shape();
    temps.push(from);
  }
  const full = Math.abs(turn.sweep - 2 * Math.PI) < 1e-9;
  const mk = full ? new o.BRepPrimAPI_MakeRevol(from, ax, false) : new o.BRepPrimAPI_MakeRevol(from, ax, turn.sweep, false);
  temps.push(mk);
  const made = mk.Shape();
  temps.push(made);
  return made;
}

/** How far round the turn a point lies from the sketch half-plane the profile lies in, in [0, 2π). */
function turnAngle(p: Vec3, turn: Turn): number {
  const d = sub(p, turn.at);
  const flat = add(d, turn.axis, -dot(d, turn.axis));
  const a = Math.atan2(dot(cross(turn.radial, flat), turn.axis), dot(turn.radial, flat));
  return a < 0 ? a + 2 * Math.PI : a;
}

/** A point turned back about the axis into the sketch plane, in sketch coordinates. */
function turnedBack(p: Vec3, turn: Turn, frame: Frame): Vec2 {
  const d = sub(p, turn.at);
  const along = dot(d, turn.axis);
  const r = Math.hypot(...add(d, turn.axis, -along));
  const q = add(add(turn.at, turn.axis, along), turn.radial, r);
  const e = sub(q, frame.origin);
  return [dot(e, frame.xDir), dot(e, frame.yDir)];
}

/** Whether an angle (in [0, 2π)) lies at `target` round the circle, within a small tolerance. */
function atAngle(a: number, target: number): boolean {
  const t = ((target % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const d = Math.abs(a - t);
  return Math.min(d, 2 * Math.PI - d) < 1e-6;
}

/** A revolved solid's faces named: a flat face in the half-plane where the turn starts or ends is `start` or `end`, any
 *  other the profile piece it turned from (`side:<curveId>`). */
function revolvedFaces(shape: Shape3D, turn: Turn, segments: readonly ProfileSegment[], frame: Frame): { index: number; role: string; center: Vec3; normal: Vec3 }[] {
  const full = Math.abs(turn.sweep - 2 * Math.PI) < 1e-9;
  const faces = shape.faces;
  try {
    const turned = segments.filter((x) => segmentSamples(x).some((q) => Math.abs(turn.side(q)) > 1e-7));
    const candidates = turned.length ? turned : segments;
    return faces.map((f, index) => {
      const inside = strictInsidePoint(f);
      const normal = tuple(f.normalAt());
      let role: string | null = null;
      if (!full && inside && surfaceKind(f.wrapped as unknown as Occ) === "plane" && Math.abs(dot(normal, turn.axis)) < 1e-6) {
        const a = turnAngle(inside, turn);
        if (atAngle(a, turn.start)) role = "start";
        else if (atAngle(a, turn.start + turn.sweep)) role = "end";
      }
      if (!role) {
        const q = inside ? turnedBack(inside, turn, frame) : revolvedFacePoint2d(f, (p) => turnedBack(p, turn, frame));
        role = `side:${nearestSegment(candidates, q).curveId}`;
      }
      return { index, role, center: tuple(f.center), normal };
    });
  } finally {
    free(...faces);
  }
}

// ---- Sweep and loft (docs/plans/2026-12-07-surfaces.md slice T3; upstream solid.sweep, solid.loft, surface.sweep,
// surface.loft at b01cd951, re-implemented on OCCT's BRepOffsetAPI_MakePipeShell and BRepOffsetAPI_ThruSections).

/** How MakePipeShell carries the profile round a corner of the path. */
type SweepTransition = "BRepBuilderAPI_RightCorner" | "BRepBuilderAPI_Transformed";

/** A sweep built with its corners mitred (upstream's), and where that crosses itself built again with the profile
 *  carried round each corner as transformed: OCCT's mitre fails at a corner into an arc or a spline (a path whose
 *  tangency a drag broke), which upstream mitres. */
function mitredOrTransformed<T>(build: (transition: SweepTransition) => T): T {
  try {
    return build("BRepBuilderAPI_RightCorner");
  } catch (e) {
    if (!(e instanceof KernelFailure) || !/crosses itself/.test(e.message)) throw e;
    return build("BRepBuilderAPI_Transformed");
  }
}

/** A replicad wire as the sweep helpers take it. */
type ReplicadWireLike = { readonly wrapped: unknown };

/** A point of the world in a frame's plane coordinates. */
function toFrame(frame: Frame, p: Vec3): Vec2 {
  const d = sub(p, frame.origin);
  return [dot(d, frame.xDir), dot(d, frame.yDir)];
}

/** The point halfway along an edge. */
function edgeMidpoint(e: Occ): Vec3 {
  const edge = cast(e as never) as unknown as ReplicadEdge;
  try {
    return tuple(edge.pointAt(0.5));
  } finally {
    free(edge);
  }
}

/** The centre of a face (its centre of mass). */
function faceCentre(f: Occ): Vec3 {
  const face = cast(f as never) as unknown as ReplicadFace;
  try {
    return tuple(face.center);
  } finally {
    free(face);
  }
}

/** Whether a chain of segments ends where it starts. */
function chainClosed(chain: SegmentChain): boolean {
  const first = chain[0], last = chain[chain.length - 1];
  if (!first || !last) return false;
  if (first.kind === "circle") return chain.length === 1;
  const end = last.kind === "circle" ? last.center : last.to;
  return Math.hypot(end[0] - first.from[0], end[1] - first.from[1]) < EPS;
}

/** A sweep's inputs, checked: finite and within the modelling range, a scale within upstream's 0.01…100, a direction. */
function checkSweepInputs(segments: readonly ProfileSegment[], path: PlanarPath, options: SweepOptions, summary: string): void {
  if (!path.segments.length) throw new KernelFailure("sweep", "the path needs at least one curve", summary);
  const numbers = [...path.frame.origin, ...path.segments.flatMap(segmentCoords), ...segments.flatMap(segmentCoords), ...(Array.isArray(options.orientation) ? options.orientation : [])];
  if (!numbers.every(Number.isFinite) || numbers.some((x) => Math.abs(x) > MODELLING_RANGE_MM)) throw new KernelFailure("sweep", `the path and the profile must be finite and within ±${MODELLING_RANGE_MM} mm`, summary);
  const tiny = path.segments.find((s) => (s.kind === "circle" ? s.r : segmentLength(s)) < MIN_LENGTH_MM);
  if (tiny) throw new KernelFailure("sweep", `path curve ${tiny.curveId} is shorter than ${MIN_LENGTH_MM} mm`, summary);
  if (Array.isArray(options.orientation) && !(Math.hypot(...options.orientation) > 1e-9)) throw new KernelFailure("sweep", "the orientation direction has no length", summary);
  if (options.scale !== undefined && !(options.scale >= 0.01 && options.scale <= 100)) throw new KernelFailure("sweep", "the end scale must be within 0.01…100", summary);
}

/** A sweep's path as one wire in the world. */
function sweepSpine(path: PlanarPath, _summary: string): ReturnType<typeof assembleWire> {
  const f = path.frame;
  const world = (p: Vec2): [number, number, number] => add(add(f.origin, f.xDir, p[0]), f.yDir, p[1]) as [number, number, number];
  return pathWire(path.segments, world, f.normal).wire;
}

/** One wire swept along `spine` (OCCT MakePipeShell): square to the path and turning with it (corrected Frenet),
 *  parallel as drawn (a fixed trihedron), or square to it with a fixed binormal; sharp corners mitred; `scale` a linear
 *  law to the end. Its faces by the profile curve each grew from (the builder's history), a solid's caps `start` and
 *  `end`, and the midpoints of the edges its end points drew along the path. */
function pipeSweep(spine: Occ, wire: ReplicadWireLike, segments: readonly ProfileSegment[], frame: Frame, options: SweepOptions, solid: boolean, summary: string, temps: Occ[], transition: SweepTransition): { shape: Occ; faces: { face: Occ; role: string }[]; drawn: Vec3[] } {
  const o = occ();
  const b = new o.BRepOffsetAPI_MakePipeShell(spine);
  temps.push(b);
  b.SetTransitionMode(o.BRepBuilderAPI_TransitionMode[transition]);
  if (options.orientation === "perpendicular") b.SetMode(false);
  else if (options.orientation === "parallel") {
    const ax = new o.gp_Ax2();
    temps.push(ax);
    b.SetMode(ax);
  } else {
    const d = new o.gp_Dir(...options.orientation);
    temps.push(d);
    b.SetMode(d);
  }
  if (options.scale !== undefined && Math.abs(options.scale - 1) > 1e-12) {
    const law = new o.Law_Linear();
    temps.push(law);
    law.Set(0, 1, 1, options.scale);
    b.SetLaw(wire.wrapped, law, false, false);
  } else b.Add(wire.wrapped, false, false);
  b.Build();
  if (!b.IsDone()) throw new KernelFailure("sweep", "the kernel could not sweep the profile along the path", summary);
  if (solid && !b.MakeSolid()) throw new KernelFailure("sweep", "the sweep does not close into a solid", summary);
  const shape = b.Shape();
  temps.push(shape);
  const faces: { face: Occ; role: string }[] = [];
  for (const e of explore(wire.wrapped as Occ, "TopAbs_EDGE")) {
    temps.push(e);
    const piece = nearestSegment(segments, toFrame(frame, edgeMidpoint(e)));
    for (const g of listed(b.Generated(e) as unknown as OcShapeList)) {
      temps.push(g as unknown as Occ);
      faces.push({ face: g as unknown as Occ, role: `side:${piece.curveId}` });
    }
  }
  if (solid) {
    const first = b.FirstShape(), last = b.LastShape();
    temps.push(first, last);
    for (const [cap, role] of [[first, "start"], [last, "end"]] as const) {
      for (const f of explore(cap, "TopAbs_FACE")) {
        temps.push(f);
        faces.push({ face: f, role });
      }
    }
  }
  const drawn: Vec3[] = [];
  const vertices = explore(wire.wrapped as Occ, "TopAbs_VERTEX" as never);
  temps.push(...vertices);
  for (const v of vertices) {
    for (const g of listed(b.Generated(v) as unknown as OcShapeList)) {
      temps.push(g as unknown as Occ);
      // What a profile's vertex sweeps along the path is an edge.
      try {
        drawn.push(edgeMidpoint(g as unknown as Occ));
      } catch {
        // not an edge
      }
    }
  }
  return { shape, faces, drawn };
}

/** Each face of `shape` with the role of the named face it lies on (a point inside it within 1e-6 mm), else positional. */
function rolesByPoint(shape: Shape3D, named: readonly { face: Occ; role: string }[]): { index: number; role: string; center: Vec3; normal: Vec3 }[] {
  const faces = shape.faces;
  try {
    const list = named.map((n) => n.face);
    return faces.map((f, index) => {
      const p = strictInsidePoint(f) ?? tuple(f.center);
      const k = nearestFace(list, p, 1e-6);
      return { index, role: k >= 0 ? named[k]!.role : `face:${index}`, center: tuple(f.center), normal: tuple(f.normalAt()) };
    });
  } finally {
    free(...faces);
  }
}

/**
 * Whether the flat walls of a smooth loft pass through each other between its sections (upstream refuse_crossing_walls,
 * #34280, #37433, #37707, #38139). The walls are patches of one spline surface, u along the outline and v from the first
 * section to the last, so the outline at 33 stations of v is read as each wall's points in order. Two straight walls
 * that cross there away from their ends are two parts of the outline with a point in common, so a loft whose walls stay
 * apart is never found. That misses walls standing side by side, which change places without crossing at a station: a
 * wall that always runs along one line and turns end for end between two stations, with the walls beside it leaving it
 * to the same side, has passed them through each other (to opposite sides it is a step, which may).
 */
function loftWallsCross(shape: Occ, temps: Occ[]): boolean {
  const o = occ(), near = 1e-6, stations = 33, points = 9;
  const walls: { from: number; rows: Vec3[][] }[] = [];
  for (const f of explore(shape, "TopAbs_FACE")) {
    temps.push(f);
    const face = o.TopoDS.Face(f), adaptor = new o.BRepAdaptor_Surface(face, false);
    temps.push(face, adaptor);
    if (adaptor.GetType() !== o.GeomAbs_SurfaceType.GeomAbs_BSplineSurface) continue; // a cap
    const uv = o.BRepTools.UVBounds(face, 0, 0, 0, 0) as unknown as { UMin: number; UMax: number; VMin: number; VMax: number };
    const at = (u: number, v: number): Vec3 => {
      const q = adaptor.Value(u, v) as unknown as OcXYZ, p: Vec3 = [q.X(), q.Y(), q.Z()];
      q.delete();
      return p;
    };
    walls.push({ from: uv.UMin, rows: Array.from({ length: stations }, (_, k) => Array.from({ length: points }, (_x, i) => at(uv.UMin + ((uv.UMax - uv.UMin) * i) / (points - 1), uv.VMin + ((uv.VMax - uv.VMin) * k) / (stations - 1)))) });
  }
  walls.sort((a, b) => a.from - b.from);
  /** How far `p` lies off the line through `a` along the unit direction `d`, as an offset. */
  const off = (p: Vec3, a: Vec3, d: Vec3): Vec3 => {
    const w = sub(p, a);
    return add(w, d, -dot(w, d));
  };
  const length = (a: Vec3) => Math.sqrt(dot(a, a));
  const segments = walls.map(({ rows }) => rows.map((row): readonly [Vec3, Vec3, Vec3, number] | null => {
    const [a, b] = [row[0]!, row.at(-1)!], n = dist(a, b);
    if (n <= near) return null;
    const d = unit(sub(b, a));
    return row.every((p) => length(off(p, a, d)) <= near) ? [a, b, d, n] : null;
  }));
  const meet = ([a, , d, n]: readonly [Vec3, Vec3, Vec3, number], [b, , e, m]: readonly [Vec3, Vec3, Vec3, number]): boolean => {
    const x = cross(d, e), apart = dot(x, x);
    if (apart <= 1e-18) return false;
    const gap = sub(a, b), s = dot(cross(e, gap), x) / apart, t = dot(cross(d, gap), x) / apart;
    return s > near && s < n - near && t > near && t < m - near && dist(add(a, d, s), add(b, e, t)) <= near;
  };
  // Every pair for an outline of few walls; for a long one (lettering) those with one wall between them, where they cross first,
  // round the seam too (the last wall but one with the first, the last with the second).
  const long = walls.length > 64;
  for (let k = 0; k < stations; k++) {
    for (let i = 0; i < walls.length; i++) {
      for (let j = i + 2; j < (long ? i + 3 : walls.length); j++) {
        const [a, b] = [segments[i]![k], segments[j % walls.length]![k]];
        if (a && b && meet(a, b)) return true;
      }
    }
  }
  return walls.some(({ rows }, i) => {
    const longest = segments[i]!.reduce<readonly [Vec3, Vec3, Vec3, number] | null>((best, s) => (s && (!best || s[3] > best[3]) ? s : best), null);
    if (!longest) return false;
    const d = longest[2], flat = 1e-8 * Math.max(1, longest[3]);
    if (!rows.every((row) => row.every((p) => length(off(p, row[0]!, d)) <= flat))) return false;
    const leaves = (row: readonly Vec3[]) => row.map((p) => off(p, row[0]!, d)).find((w) => length(w) > near);
    const sameSide = (k: number): boolean => {
      const before = walls.at(i - 1)!.rows[k]!, after = walls[(i + 1) % walls.length]!.rows[k]!;
      if (dist(before.at(-1)!, rows[k]![0]!) > near || dist(after[0]!, rows[k]!.at(-1)!) > near) return false;
      const [p, q] = [leaves([...before].reverse()), leaves(after)];
      return p !== undefined && q !== undefined && dot(p, q) > 0;
    };
    let last: { k: number; forward: boolean } | null = null;
    for (let k = 0; k < stations; k++) {
      const width = dot(sub(rows[k]!.at(-1)!, rows[k]![0]!), d);
      if (Math.abs(width) <= near) continue;
      const forward = width > 0;
      if (last && last.forward !== forward && sameSide(last.k) && sameSide(k)) return true;
      last = { k, forward };
    }
    return false;
  });
}

/** Whether a swept or lofted sheet faces as Surface Extrude's would where its profile lies (the curve's direction crossed
 *  with the sketch's normal), read on the face through the first curve's middle. */
function sheetFacesOut(sheet: Occ, chain: SegmentChain, frame: Frame): boolean {
  const shape = cast(sheet as never) as unknown as Shape3D;
  const faces = shape.faces;
  try {
    const s = chain[0]!;
    const q: Vec2 = s.kind === "circle" ? [s.center[0] + s.r, s.center[1]] : s.kind === "arc" ? s.mid : s.kind === "line" ? [(s.from[0] + s.to[0]) / 2, (s.from[1] + s.to[1]) / 2] : s.from;
    const p = add(add(frame.origin, frame.xDir, q[0]), frame.yDir, q[1]);
    const t = segmentTangent(s, q);
    const want = cross(add(scale3(frame.xDir, t[0]), frame.yDir, t[1]), frame.normal);
    const k = nearestFace(faces.map((f) => f.wrapped as unknown as Occ), p, 1e-5);
    const f = faces[k >= 0 ? k : 0]!;
    return dot(tuple(f.normalAt([p[0], p[1], p[2]])), want) >= 0;
  } finally {
    free(...faces, shape);
  }
}

/** The edges of a swept or lofted sheet that its own pass names by where they lie: a free edge (`open:<face>`, as
 *  namedTopology names it, with any `#n` it numbered) and a seam (`edge:<k>`). */
const SHEET_EDGE_TO_NAME = /^(edge:\d+|open:.+)$/;

/** Edges in position order, for numbering two that end with one role (a strip's two rims). */
const byMidpoint = (a: { midpoint: Vec3 }, b: { midpoint: Vec3 }): number => a.midpoint[0] - b.midpoint[0] || a.midpoint[1] - b.midpoint[1] || a.midpoint[2] - b.midpoint[2];

/** Roles of a swept sheet: its faces as rolesByPoint named them; an edge two faces share `<a>|<b>`; an open edge its
 *  face's role with `start` (the profile itself), `rim` (drawn along the path by an open chain's end) or `end`, and a
 *  closed chain's seam `seam:<face>`. */
function sweptSheetTopology(shape: Shape3D, raw: { index: number; role: string; center: Vec3; normal: Vec3 }[], drawn: readonly Vec3[], frame: Frame, chains: readonly SegmentChain[]): Topology {
  const t = namedTopology(shape, raw);
  const faceEdges = faceEdgePoints(shape);
  const closed = chains.every(chainClosed);
  const segments = chains.flat();
  const edges = t.edges.map((e) => {
    if (!SHEET_EDGE_TO_NAME.test(e.role)) return e;
    const owner = t.faces.find((f) => faceEdges[f.index]?.some((x) => dist(x.mid, e.midpoint) < EPS))?.role ?? "sweep";
    if (drawn.some((d) => dist(d, e.midpoint) < 1e-6)) return { ...e, role: closed ? `seam:${owner}` : `${owner}|rim` };
    const onProfile = Math.abs(dot(sub(e.midpoint, frame.origin), frame.normal)) < 1e-7 && segments.some((s) => segmentDistance(s, toFrame(frame, e.midpoint)) < 1e-6);
    return { ...e, role: `${owner}|${onProfile ? "start" : "end"}` };
  });
  numberDuplicateRoles(edges, byMidpoint);
  const sorted = edges.sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0)).map((e, index) => ({ ...e, index }));
  return { ...t, edges: sorted };
}

/** A topology whose edges on one face only (a closed face's seam, which namedTopology numbers by position) named
 *  `seam:<face role>` instead. */
function seamsNamed(shape: Shape3D, t: Topology): Topology {
  const faceEdges = faceEdgePoints(shape);
  const edges = t.edges.map((e) => {
    if (!/^edge:\d+$/.test(e.role)) return e;
    const owners = t.faces.filter((f) => faceEdges[f.index]?.some((x) => dist(x.mid, e.midpoint) < EPS));
    return owners.length === 1 ? { ...e, role: `seam:${owners[0]!.role}` } : e;
  });
  const sorted = edges.sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0)).map((e, index) => ({ ...e, index }));
  return { ...t, edges: sorted };
}

/** The OCCT classes the basic solids build with. */
interface OcPrimitives {
  gp_Pnt: new (x: number, y: number, z: number) => { delete(): void };
  gp_Dir: new (x: number, y: number, z: number) => { delete(): void };
  gp_Ax2: new (at: unknown, normal: unknown, x: unknown) => { delete(): void };
  BRepPrimAPI_MakeBox: new (axes: unknown, dx: number, dy: number, dz: number) => { Shape(): unknown; delete(): void };
  BRepPrimAPI_MakeCylinder: new (axes: unknown, r: number, h: number) => { Shape(): unknown; delete(): void };
  BRepPrimAPI_MakeSphere: new (axes: unknown, r: number) => { Shape(): unknown; delete(): void };
  BRepPrimAPI_MakeTorus: new (axes: unknown, r1: number, r2: number) => { Shape(): unknown; delete(): void };
}

/** Roles of a basic solid (GeometryKernel.primitive), by where its faces look on `frame` and never by position, so they
 *  hold whatever its size and place. The points a sphere's face closes to at its poles are no edges to name. */
function primitiveTopology(shape: Shape3D, solid: PrimitiveSolid, frame: Frame): Topology {
  const raw = readAndFree(shape.faces, (faces) => faces.map((f, index) => {
    const center = tuple(f.center), normal = tuple(f.normalAt());
    const along = [dot(normal, frame.xDir), dot(normal, frame.yDir), dot(normal, frame.normal)];
    const k = along.findIndex((a) => Math.abs(a) > 0.5);
    const flat = f.geomType === "PLANE";
    const role = !flat ? "side" : solid.kind === "box" ? `${along[k]! > 0 ? "+" : "-"}${"xyz"[k]}` : along[2]! > 0 ? "top" : "bottom";
    return { index, role, center, normal };
  }));
  const t = seamsNamed(shape, namedTopology(shape, raw));
  if (solid.kind !== "sphere" && solid.kind !== "torus") return t;
  // A torus's seams: the circle about its axis, whose middle lies farthest out, then the one round the tube.
  const out = (e: EdgeInfo) => dist(e.midpoint, frame.origin);
  const poles = solid.kind === "sphere" ? [1, -1].map((s) => add(frame.origin, frame.normal, s * solid.radius)) : [];
  const seams = t.edges.filter((e) => !poles.some((p) => dist(p, e.midpoint) < EPS)).sort((a, b) => out(b) - out(a));
  // A sphere's poles by their place on the axis, the lower first: their X and Y differ by rounding alone, which changes with
  // the place. The rule for every other corner (vertexRoles) compares it all the same, as saved designs hold its names.
  const up = (v: VertexInfo) => dot(sub(v.point, frame.origin), frame.normal);
  const vertices = [...(t.vertices ?? [])].sort((a, b) => up(a) - up(b)).map((v, index) => ({ ...v, index, role: index ? `side#${index + 1}` : "side" }));
  return { ...t, vertices, edges: seams.map((e, index) => ({ ...e, index, role: index ? `seam:side#${index + 1}` : "seam:side" })) };
}

/** Whether a revolved chain's faces face as Surface Extrude's would (the curve's direction crossed with the sketch
 *  normal, turned round with the face): read on its first face. */
function facesOut(sheet: Occ, turn: Turn, chain: SegmentChain, frame: Frame): boolean {
  const shape = cast(sheet as never) as unknown as Shape3D;
  const faces = shape.faces;
  try {
    const f = faces[0]!;
    const p = tuple(f.pointOnSurface(0.5, 0.5));
    const n = tuple(f.normalAt(f.pointOnSurface(0.5, 0.5)));
    const q = turnedBack(p, turn, frame);
    const t = segmentTangent(nearestSegment(chain, q), q);
    const t3 = add(scale3(frame.xDir, t[0]), frame.yDir, t[1]);
    const want = rotatedVec(cross(t3, frame.normal), turn.axis, turnAngle(p, turn));
    return dot(n, want) >= 0;
  } finally {
    free(...faces, shape);
  }
}

/** Roles of a revolved sheet (GeometryKernel.revolveSheet): `side:<curveId>` per face (the chain it turned from by its
 *  turn); an edge two faces share `<a>|<b>`, a closed face's seam `seam:<role>`; an open edge its face's role with
 *  `start`, `end` (where the turn starts and ends) or `rim` (a circle a chain's end turned). */
function revolvedSheetTopology(shape: Shape3D, turns: readonly Turn[], chains: readonly SegmentChain[], frame: Frame): Topology {
  const segments = chains.flat();
  const turnOf = (q: Vec2, p: Vec3): Turn => {
    // The chain whose turn brings `p` back nearest one of its pieces.
    let best = 0, bestD = Infinity;
    turns.forEach((t, k) => {
      const back = turnedBack(p, t, frame);
      const d = Math.min(...chains[k]!.map((x) => segmentDistance(x, back)));
      if (d < bestD) (bestD = d), (best = k);
    });
    void q;
    return turns[best]!;
  };
  const shapeFaces = shape.faces;
  const raw = shapeFaces.map((f, index) => {
    const inside = strictInsidePoint(f) ?? tuple(f.pointOnSurface(0.5, 0.5));
    const t = turnOf([0, 0], inside);
    const q = turnedBack(inside, t, frame);
    return { index, role: `side:${nearestSegment(segments, q).curveId}`, center: tuple(f.center), normal: tuple(f.normalAt()) };
  });
  free(...shapeFaces);
  numberRepeats(raw, (f) => f.center);
  const faceEdges = faceEdgePoints(shape);
  const kindAt = (p: Vec3): string => {
    const t = turnOf([0, 0], p);
    if (Math.abs(t.sweep - 2 * Math.PI) > 1e-9) {
      const a = turnAngle(p, t);
      if (atAngle(a, t.start)) return "start";
      if (atAngle(a, t.start + t.sweep)) return "end";
    }
    return "rim";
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
    } else role = owners.length === 2 && owners[0] !== owners[1] ? owners.sort().join("|") : owners.length >= 1 ? `seam:${owners[0]}` : `edge:${k}`;
    return { index: k, role, midpoint };
  });
  free(...shapeEdges);
  numberRepeats(edgesRaw, (e) => e.midpoint);
  const edges: EdgeInfo[] = edgesRaw.sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0)).map((e, index) => ({ ...e, index }));
  const faceEnds = faceEdges.map((es) => es.flatMap((e) => [e.start, e.end]));
  const kinds = (p: Vec3) => [...new Set(freeEnds.filter((e) => dist(e.start, p) < EPS || dist(e.end, p) < EPS).map((e) => e.kind))];
  return { faces: raw, edges, vertices: vertexRoles(shape, faceEnds, (fi) => raw[fi]!.role, kinds) };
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

/** Items sharing a role numbered `#2`, `#3`… after the first, in position order (as extrudeTopology numbers faces), each
 *  with the role it had (FaceInfo.of). */
function numberRepeats<T extends { role: string; of?: string }>(items: T[], at: (x: T) => Vec3): void {
  const byRole = new Map<string, T[]>();
  for (const x of items) byRole.set(x.role, [...(byRole.get(x.role) ?? []), x]);
  for (const group of byRole.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => at(a)[0] - at(b)[0] || at(a)[1] - at(b)[1] || at(a)[2] - at(b)[2]);
    group.forEach((x, k) => { if (k > 0) (x.of = x.role), (x.role = `${x.role}#${k + 1}`); });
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
function collapseError(shape: Shape3D, thickness: number, symmetric: boolean, roles: Topology, verb: "thickening" | "offsetting" = "thickening"): string | null {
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
        // Where the face is tightest on a side, for the message: a cylinder is as tight everywhere.
        let tightest: (side: "front" | "back") => { r: number; p: Vec3 } | null;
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
          tightest = () => ({ r, p });
        } else {
          // A sample of the surface beyond the face's trim (a fill's or an imported face's UV box reaches past its
          // boundary) does not count: only the face is offset. A periodic surface's loops cross its seam in UV, so
          // its samples all count, as before.
          const trim = adaptor.IsUPeriodic() || adaptor.IsVPeriodic() ? null : trimLoopsUV(f);
          ({ front, back, tightest } = curvatureRadii(asFace, trim ? (u, v) => insideLoops(trim, u, v) : undefined));
          exact = false;
        }
        const t = Math.abs(thickness);
        const [reach, r] = symmetric ? [t / 2, Math.min(front, back)] : thickness > 0 ? [t, front] : [t, back];
        if (Number.isFinite(r) && reach >= r - EPS) {
          const role = roleNear(roles.faces, (x) => x.center, tuple(f.center)) ?? "a curved face";
          // The point that sets the limit is named, as upstream's refusal names it (#33983).
          const least = tightest(symmetric ? (front < back ? "front" : "back") : thickness > 0 ? "front" : "back");
          const radius = `${exact ? "" : "about "}${+Math.min(r, least?.r ?? r).toPrecision(exact ? 6 : 3)} mm`;
          const where = least ? ` at (${least.p.map((x) => +x.toFixed(4) + 0).join(", ")})` : "";
          return `${verb} by ${thickness} mm${symmetric ? " (symmetric)" : ""} collapses ${role}: the ${verb === "thickening" ? "wall" : "offset"} reaches the face's radius of curvature (${radius})${where}, so the face's offset would fold there; on that side ${verb === "thickening" ? "the wall must be thinner" : "the distance must be less"} than ${radius}${symmetric ? " each way" : ""}`;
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
        common = mergedBoolean("common", solids[i]!, solids[j]!, ["thicken", UNRESOLVED, `shells ${i + 1} and ${j + 1}`]);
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

/** The loops that trim `f`, each as a polygon in the face's parameters: every edge sampled along its 3D curve and
 *  projected onto the surface, each edge turned to run on from the one before. */
function trimLoopsUV(f: ReplicadFace): [number, number][][] {
  const wires = [(f.clone() as ReplicadFace).outerWire(), ...(f.clone() as ReplicadFace).innerWires()];
  try {
    return wires.map((w) => {
      const edges = w.edges;
      try {
        const loop: Vec3[] = [];
        for (const e of edges) {
          const pts: Vec3[] = [];
          for (let i = 0; i <= TRIM_SAMPLES; i++) pts.push(tuple((e as unknown as ReplicadEdge).pointAt(i / TRIM_SAMPLES)));
          const last = loop.at(-1);
          if (last && dist(last, pts[0]!) > dist(last, pts.at(-1)!)) pts.reverse();
          loop.push(...pts);
        }
        return loop.map((p) => f.uvCoordinates([...p] as [number, number, number]) as [number, number]);
      } finally {
        free(...edges);
      }
    });
  } finally {
    free(...wires);
  }
}

/** Edge samples per edge for trimLoopsUV. */
const TRIM_SAMPLES = 16;

/** Whether (u, v) lies inside the loops (even-odd: inside the outer, outside every hole), or on one: within a hundredth
 *  of the loops' extent, more than the sampled polygon's chord error, less than curvatureRadii's sample spacing (a face's
 *  own boundary is sampled where its UV box meets it, and an ellipse's wall is tightest at its halves' seam). */
function insideLoops(loops: readonly (readonly [number, number][])[], u: number, v: number): boolean {
  const all = loops.flat();
  const us = all.map((q) => q[0]), vs = all.map((q) => q[1]);
  const tol = 1e-2 * Math.hypot(Math.max(...us) - Math.min(...us), Math.max(...vs) - Math.min(...vs));
  for (const loop of loops) {
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const [ui, vi] = loop[i]!, [uj, vj] = loop[j]!;
      const du = uj - ui, dv = vj - vi, len = du * du + dv * dv;
      const k = len > 0 ? Math.max(0, Math.min(1, ((u - ui) * du + (v - vi) * dv) / len)) : 0;
      if (Math.hypot(u - ui - k * du, v - vi - k * dv) <= tol) return true;
    }
  }
  let inside = false;
  for (const loop of loops) {
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const [ui, vi] = loop[i]!, [uj, vj] = loop[j]!;
      if (vi > v !== vj > v && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) inside = !inside;
    }
  }
  return inside;
}

/** Samples per parameter direction for curvatureRadii, and its step as a fraction of the parameter range. */
const CURVATURE_SAMPLES = 16;
const CURVATURE_STEP = 1e-3;

/** The smallest radius of curvature of `face` on each side, sampled on a grid of its parameters: `front` where the
 *  centre of curvature lies along the face's normal, `back` where it lies behind. Two points a small step apart, each
 *  moved along its own normal by t, meet at t = the radius (t < 0: behind); normals that do not turn (a plane, a
 *  wall's straight direction) meet nowhere. Infinity where nothing curves that way. A sample whose parameters `onFace`
 *  says are off the face (the surface past the face's trim, which its UV box takes in) does not count. `tightest` looks
 *  round a side's least sample for the point the face is tightest at: for a message, the radii above decide. */
function curvatureRadii(face: Occ, onFace: (u: number, v: number) => boolean = () => true): { front: number; back: number; tightest: (side: "front" | "back") => { r: number; p: Vec3 } | null } {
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
  // Every sample's radius with the point it was read at; each side's least is the first whose point is on the face.
  const fronts: { r: number; u: number; v: number }[] = [], backs: { r: number; u: number; v: number }[] = [];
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
          if (t > 0) fronts.push({ r: t, u, v });
          else if (t < 0) backs.push({ r: -t, u, v });
        }
      }
    }
  } finally {
    props.delete(), P.delete(), N.delete();
  }
  const least = (list: readonly { r: number; u: number; v: number }[]) => list.reduce((m, x) => (x.r < m.r && onFace(x.u, x.v) ? x : m), { r: Infinity, u: NaN, v: NaN });
  const front = least(fronts), back = least(backs);
  return { front: front.r, back: back.r, tightest: (side) => tightestNear(face, side === "front" ? front : back, side, onFace) };
}

/** The point of `face` near `start` (a sample of curvatureRadii) where it is tightest on `side`, and its radius there: a
 *  walk to the tighter of the neighbours a step away in either parameter, the step halved where none is. */
function tightestNear(face: Occ, start: { r: number; u: number; v: number }, side: "front" | "back", onFace: (u: number, v: number) => boolean): { r: number; p: Vec3 } | null {
  if (!Number.isFinite(start.r)) return null;
  const o = occ();
  const b = o.BRepTools.UVBounds(face, 0, 0, 0, 0) as unknown as { UMin: number; UMax: number; VMin: number; VMax: number };
  const props = new o.BRepGProp_Face(face, false);
  const P = new o.gp_Pnt(), N = new o.gp_Vec();
  const at = (u: number, v: number): { p: Vec3; n: Vec3 } => {
    props.Normal(u, v, P, N);
    const n: Vec3 = [Number(N.X()), Number(N.Y()), Number(N.Z())], l = Math.hypot(...n);
    return { p: [Number(P.X()), Number(P.Y()), Number(P.Z())], n: [n[0] / l, n[1] / l, n[2] / l] };
  };
  const du = b.UMax - b.UMin, dv = b.VMax - b.VMin;
  // Read across the point, so the radius is the point's own; at the face's edge from the edge inward.
  const radius = (u: number, v: number): number => {
    let r = Infinity;
    for (const [su, sv] of [[(du * CURVATURE_STEP) / 2, 0], [0, (dv * CURVATURE_STEP) / 2]] as const) {
      const a = at(Math.max(b.UMin, u - su), Math.max(b.VMin, v - sv)), c = at(Math.min(b.UMax, u + su), Math.min(b.VMax, v + sv));
      const dn = sub(c.n, a.n), turn = dot(dn, dn), t = turn < 1e-18 ? NaN : -dot(sub(c.p, a.p), dn) / turn;
      if (side === "front" ? t > 0 : t < 0) r = Math.min(r, Math.abs(t));
    }
    return r;
  };
  try {
    let here = { u: start.u, v: start.v, r: radius(start.u, start.v) };
    for (let step = 1 / CURVATURE_SAMPLES, k = 0; step > 1e-5 && k < 200; k++) {
      let next = here;
      for (const [a, c] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const u = Math.min(b.UMax, Math.max(b.UMin, here.u + a * step * du)), v = Math.min(b.VMax, Math.max(b.VMin, here.v + c * step * dv));
        const r = onFace(u, v) ? radius(u, v) : Infinity;
        if (r < next.r * (1 - 1e-9)) next = { u, v, r };
      }
      if (next === here) step /= 2;
      here = next;
    }
    return Number.isFinite(here.r) ? { r: here.r, p: at(here.u, here.v).p } : null;
  } finally {
    props.delete(), P.delete(), N.delete();
  }
}

/** The offset of `shell` by `distance` along its faces' normals (OCCT's offset by join: neighbours stay joined, gaps
 *  across a sharp edge closed by intersection). */
function offsetShell(shell: Occ, distance: number, tolerance = 1e-7, operation = "thicken"): Occ {
  const o = occ();
  const mk = new o.BRepOffsetAPI_MakeOffsetShape();
  const range = new o.Message_ProgressRange();
  mk.PerformByJoin(shell, distance, tolerance, o.BRepOffset_Mode.BRepOffset_Skin, false, false, o.GeomAbs_JoinType.GeomAbs_Intersection, false, range);
  range.delete();
  if (!mk.IsDone()) {
    mk.delete();
    throw new KernelFailure(operation, `the offset of the surface by ${distance} mm failed`, `offset ${distance}`);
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
 *  (an exact plane keeps the body's measures on OCCT's exact integration: a B-spline wall would send them to a slower
 *  one); else a ruled loft between them. OCCT objects made are pushed on `temps`. */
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
    if (!baseEdges.length) return hollowSolid(base, offsetSkin, thickness);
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

/** What an exported function here says of a replicad shape. The package's declarations reach this file (src/lib/index.ts
 *  exports initReplicadKernel), so an exported signature that named replicad's own type would make every host that checks
 *  its libraries check replicad's declarations too, which need the `esnext.disposable` lib and the package manifold-3d. */
export interface OcctShape {
  readonly wrapped: { ShapeType(): unknown };
  delete(): void;
}

/** `mesh` as an OCCT shape whose one face holds the mesh as its triangulation and has no surface: a solid when `solid`
 *  (the mesh closes), else a shell. Made by reading the mesh's tessellated STEP text (src/mesh/step.ts), as no binding
 *  gives a face a triangulation directly; OCCT's STEP writer writes such a shape as TESSELLATED_SOLID or SHELL. */
export function meshShape(mesh: TriMesh, solid: boolean): OcctShape {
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
export function triangulatedMesh(shape: OcctShape): TriMesh | null {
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
      solid = mergedBoolean(p.facing > 0 ? "fuse" : "cut", solid, p.solid, ["meshToSolid", "the shells of the mesh do not join into a valid solid", summary]);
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

// --- Surface tools (docs/plans/2026-12-07-surfaces.md, slice T1): stitch, unstitch, reverse, offset and patch. The rules
// follow solidcraft crates/kernel-solidcore/src/surfaces.rs (stitch, unstitch, reverse_faces, patch_region, patch_edges)
// and crates/kernel-solidcore/src/surface_offset.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0, taken
// under MIT; see NOTICE and ATTRIBUTION.md): the rules and the wording, not the Rust; the geometry is OCCT's (sewing,
// offset by join, MakeFilling), not upstream's SMLib.

/** A shape's size: its bounding box's diagonal (upstream Body::size). */
function bodySize(shape: Shape3D): number {
  const box = shape.boundingBox;
  try {
    const [a, b] = box.bounds;
    return dist(tuple(a), tuple(b));
  } finally {
    box.delete();
  }
}

/** Where each face (in face order) and each edge of a named body lies, with its role. */
function tracesOf(part: NamedBody): { faces: (FacePoints & { role: string })[]; edges: { mid: Vec3; role: string }[] } {
  const { shape } = part.body as ReplicadBody;
  const roleOf = new Map(part.topology.faces.map((f) => [f.index, f.role]));
  const faces = shape.faces;
  try {
    return {
      faces: faces.map((f, k) => ({ center: tuple(f.center), mid: tuple(f.pointOnSurface(0.5, 0.5)), role: roleOf.get(k) ?? `face:${k}` })),
      edges: part.topology.edges.map((e) => ({ mid: e.midpoint, role: e.role })),
    };
  } finally {
    free(...faces);
  }
}

/** The faces a surface tool picked, by index in face order (every face for "all"): each once, each on the body. */
function pickedFaces(count: number, faces: readonly number[] | "all", operation: string, summary: string): number[] {
  if (faces === "all") return Array.from({ length: count }, (_, k) => k);
  const out: number[] = [];
  for (const k of faces) {
    if (!(Number.isInteger(k) && k >= 0 && k < count)) throw new KernelFailure(operation, `the body has no face ${k} (it has ${count})`, summary);
    if (!out.includes(k)) out.push(k);
  }
  if (!out.length) throw new KernelFailure(operation, "no face picked", summary);
  return out;
}

/** Faces (OCCT handles, which stay the caller's) put together as they lie: each set of faces joined through shared edges
 *  one shell, several shells a compound. The faces keep their own orientation and edges: nothing is sewn. */
function shellOf(faces: readonly Occ[]): Shape3D {
  const o = occ();
  // Faces joined through an edge they share (the same edge, not a copy of it) fall in one group.
  const group = faces.map((_, k) => k);
  const root = (k: number): number => (group[k] === k ? k : (group[k] = root(group[k]!)));
  const seen = new Map<number, { edge: Occ; face: number }[]>();
  const held: Occ[] = [];
  try {
    faces.forEach((face, k) => {
      for (const edge of explore(face, "TopAbs_EDGE")) {
        const h = Number(o.ReplicadShapeHasher.HashCode(edge, HASH_CODE_MAX));
        const bucket = seen.get(h) ?? [];
        const same = bucket.find((b) => b.edge.IsSame(edge));
        if (same) {
          group[root(k)] = root(same.face);
          edge.delete();
        } else {
          bucket.push({ edge, face: k });
          held.push(edge);
          seen.set(h, bucket);
        }
      }
    });
  } finally {
    freeAll(held);
  }
  const builder = new o.TopoDS_Builder();
  const shells: Occ[] = [];
  try {
    const roots = [...new Set(faces.map((_, k) => root(k)))];
    for (const r of roots) {
      const shell = new o.TopoDS_Shell();
      builder.MakeShell(shell);
      faces.forEach((f, k) => { if (root(k) === r) builder.Add(shell, f); });
      shells.push(shell);
    }
    if (shells.length === 1) return cast(shells[0]! as never) as unknown as Shape3D;
    const compound = new o.TopoDS_Compound();
    builder.MakeCompound(compound);
    for (const s of shells) builder.Add(compound, s);
    try {
      return cast(compound as never) as unknown as Shape3D;
    } finally {
      compound.delete();
    }
  } finally {
    freeAll(shells);
    builder.delete();
  }
}

/** Shapes (the caller's handles) in one compound; the compound goes into `temps`. */
function compoundOf(shapes: readonly Occ[], temps: Occ[]): Occ {
  const o = occ();
  if (shapes.length === 1) return shapes[0]!;
  const builder = new o.TopoDS_Builder();
  const compound = new o.TopoDS_Compound();
  temps.push(builder, compound);
  builder.MakeCompound(compound);
  for (const s of shapes) builder.Add(compound, s);
  return compound;
}

/** A copy of a shape with topology of its own. */
function copied(shape: Shape3D): Shape3D {
  const o = occ();
  const trsf = new o.gp_Trsf();
  const mk = new o.BRepBuilderAPI_Transform(shape.wrapped, trsf, true);
  let raw: Occ | null = null;
  try {
    // cast makes a handle of its own.
    raw = mk.Shape();
    return cast(raw as never) as unknown as Shape3D;
  } finally {
    raw?.delete();
    mk.delete();
    trsf.delete();
  }
}

/** How many edges of a stitch's result a face of one part shares with a face of another (upstream sewn_seams); `parts`:
 *  the faces of each part before the stitch. */
function sewnSeams(sewn: Shape3D, parts: readonly (readonly (FacePoints & { role: string })[])[]): number {
  const made = parts.flatMap((faces, k) => faces.map((f) => ({ ...f, role: String(k) })));
  const faces = explore(sewn.wrapped as unknown as Occ, "TopAbs_FACE");
  const seen: { edge: Occ; parts: Set<string | null> }[] = [];
  try {
    for (const face of faces) {
      const part = madeRole(made, facePoints(face));
      for (const edge of explore(face, "TopAbs_EDGE")) {
        const known = seen.find((s) => s.edge.IsSame(edge));
        if (known) known.parts.add(part), edge.delete();
        else seen.push({ edge, parts: new Set([part]) });
      }
    }
    return seen.filter((s) => s.parts.size > 1).length;
  } finally {
    freeAll(seen.map((s) => s.edge));
    freeAll(faces);
  }
}

/** The solid between two closed skins, one inside the other: the larger one's shell, and the smaller one's turned in. */
function hollowSolid(a: Occ, b: Occ, thickness: number): Shape3D {
  const o = occ();
  const temps: Occ[] = [];
  try {
    const skins = [a, b].map((skin) => {
      const shells = explore(skin, "TopAbs_SHELL");
      temps.push(...shells);
      if (shells.length !== 1) throw new KernelFailure("thicken", "the offset skin did not come out as one closed shell (its faces meet or cross?)", `thickness ${thickness}`);
      const solid = solidOfShell(shells[0]!);
      temps.push(solid);
      const outward = explore(solid, "TopAbs_SHELL");
      temps.push(...outward);
      const wrapped = cast(solid as never) as unknown as Shape3D;
      try {
        return { shell: outward[0]!, volume: volumeProperties(wrapped).volume };
      } finally {
        free(wrapped);
      }
    }).sort((x, y) => y.volume - x.volume);
    const mk = new o.BRepBuilderAPI_MakeSolid();
    temps.push(mk);
    const inner = skins[1]!.shell.Reversed();
    temps.push(inner);
    for (const shell of [skins[0]!.shell, inner]) {
      const s = o.TopoDS.Shell(shell);
      temps.push(s);
      mk.Add(s);
    }
    const solid = mk.Solid();
    temps.push(solid);
    return cast(solid as never) as unknown as Shape3D;
  } finally {
    for (const t of temps.reverse()) t.delete();
  }
}

/** A solid made of a closed shell (sewn or built), turned outward. */
function solidOfShell(shell: Occ): Occ {
  const o = occ();
  const temps: Occ[] = [];
  try {
    const solid = new o.BRepBuilderAPI_MakeSolid();
    temps.push(solid);
    const asShell = o.TopoDS.Shell(shell);
    temps.push(asShell);
    solid.Add(asShell);
    const fix = new o.ShapeFix_Solid();
    temps.push(fix);
    const unfixed = solid.Solid();
    temps.push(unfixed);
    fix.Init(unfixed);
    const range = new o.Message_ProgressRange();
    fix.Perform(range);
    range.delete();
    return fix.Solid();
  } finally {
    for (const t of temps.reverse()) t.delete();
  }
}

/** What sewing or an offset made, each shell that closes a solid (upstream: "a solid when the faces close up") and each
 *  open shell left a surface; a face no shell holds becomes a shell of its own. One piece alone, several a compound. */
function closedShellsSolid(shape: Occ): Shape3D {
  const o = occ();
  const temps: Occ[] = [];
  try {
    const solids = explore(shape, "TopAbs_SOLID");
    temps.push(...solids);
    const shells = explore(shape, "TopAbs_SHELL");
    temps.push(...shells);
    const pieces: Occ[] = [...solids];
    // A shell inside a solid already is that solid's.
    const inSolid = (s: Occ) => solids.some((solid) => explore(solid, "TopAbs_SHELL").some((x) => { const same = x.IsSame(s); x.delete(); return same; }));
    for (const shell of shells) {
      if (inSolid(shell)) continue;
      const open = freeEdgeShapes(shell);
      const closed = open.length === 0;
      freeAll(open);
      if (closed) {
        const solid = solidOfShell(shell);
        temps.push(solid);
        pieces.push(solid);
      } else pieces.push(shell);
    }
    // A face sewing left on its own (one face sewn to nothing comes back as the face).
    const loose: Occ[] = [];
    const ex = new o.TopExp_Explorer(shape, o.TopAbs_ShapeEnum.TopAbs_FACE, o.TopAbs_ShapeEnum.TopAbs_SHELL);
    try {
      for (; ex.More(); ex.Next()) loose.push(ex.Current());
    } finally {
      ex.delete();
    }
    temps.push(...loose);
    for (const f of loose) {
      const shell = shellOf([f]);
      temps.push(shell as unknown as Occ);
      pieces.push(shell.wrapped as unknown as Occ);
    }
    if (!pieces.length) throw new KernelFailure("stitch", "the result holds no face", "stitch");
    return cast(compoundOf(pieces, temps) as never) as unknown as Shape3D;
  } finally {
    for (const t of temps.reverse()) t.delete();
  }
}

/** The faces of `all` the picked ones' smooth chains run over: each neighbour that meets a face of the chain tangent along
 *  an edge they share (their normals at the edge's middle within 1e-3 rad) joins it (upstream smooth_chain). */
function smoothChain(shape: Shape3D, all: readonly Occ[], chosen: readonly number[]): number[] {
  const out = [...chosen];
  const faces = shape.faces;
  try {
    const edgeMids = faces.map((f) => {
      const es = f.edges;
      try {
        return es.map((e) => tuple(e.pointAt(0.5)));
      } finally {
        free(...es);
      }
    });
    for (let i = 0; i < out.length; i++) {
      const a = out[i]!;
      for (let b = 0; b < faces.length; b++) {
        if (out.includes(b)) continue;
        const shared = edgeMids[a]!.find((m) => edgeMids[b]!.some((q) => dist(m, q) < EPS));
        if (!shared) continue;
        const na = unit(tuple(faces[a]!.normalAt([...shared] as [number, number, number]))), nb = unit(tuple(faces[b]!.normalAt([...shared] as [number, number, number])));
        if (dot(na, nb) > Math.cos(1e-3)) out.push(b);
      }
    }
  } finally {
    free(...faces);
  }
  void all;
  return out;
}

/** A topology for a surface tool's result: each face by the source face at the same place (`faces`: centre and middle
 *  point), else `face:<k>`; each edge by the two faces that share it, a seam `seam:<face>`, an open edge by the source
 *  edge at the same place (`edges`) or else `open:<face>`; corners by the faces that meet there. Repeats are numbered
 *  `#2`, `#3`… in position order. */
function carriedTopology(shape: Shape3D, faces: readonly (FacePoints & { role: string })[], edges: readonly { mid: Vec3; role: string }[], tol: number): Topology {
  const shapeFaces = shape.faces;
  const raw = shapeFaces.map((f, index) => {
    const center = tuple(f.center), mid = tuple(f.pointOnSurface(0.5, 0.5));
    let best: string | null = null, bestD = Infinity;
    for (const m of faces) {
      // A turned face keeps its centre; its middle may move in its parameters.
      const d = dist(m.center, center) + Math.min(dist(m.mid, mid), dist(m.center, center) < tol ? 0 : Infinity);
      if (d < bestD) (bestD = d), (best = m.role);
    }
    return { index, role: bestD < tol * 2 ? best! : `face:${index}`, center, normal: tuple(f.normalAt()) };
  });
  free(...shapeFaces);
  numberFaces(raw);
  const faceEdges = faceEdgePoints(shape);
  const freeEdges = freeEdgeShapes(shape.wrapped as unknown as Occ);
  const freeMids = freeEdges.map(edgeMid);
  freeAll(freeEdges);
  const shapeEdges = shape.edges;
  const edgesRaw = shapeEdges.map((e, k) => {
    const midpoint = tuple(e.pointAt(0.5));
    const owners: string[] = [];
    faceEdges.forEach((es, fi) => es.forEach((x) => { if (dist(x.mid, midpoint) < EPS) owners.push(raw[fi]!.role); }));
    let role: string;
    if (owners.length === 2) role = owners.sort().join("|");
    else if (owners.length === 1 && freeMids.some((m) => dist(m, midpoint) < EPS)) {
      let best: string | null = null, bestD = Infinity;
      for (const x of edges) {
        const d = dist(x.mid, midpoint);
        if (d < bestD) (bestD = d), (best = x.role);
      }
      role = bestD < tol ? best! : `open:${owners[0]}`;
    } else role = owners.length === 1 ? `seam:${owners[0]}` : `edge:${k}`;
    return { index: k, role, midpoint };
  });
  free(...shapeEdges);
  numberDuplicateRoles(edgesRaw, (a, b) => a.midpoint[0] - b.midpoint[0] || a.midpoint[1] - b.midpoint[1] || a.midpoint[2] - b.midpoint[2]);
  const sorted: EdgeInfo[] = edgesRaw.sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0)).map((e, index) => ({ ...e, index }));
  const faceEnds = faceEdges.map((es) => es.flatMap((e) => [e.start, e.end]));
  return { faces: raw, edges: sorted, vertices: vertexRoles(shape, faceEnds, (fi) => raw[fi]!.role) };
}

/** The edge of a named body whose middle lies at `at` (within its size × 1e-6), with the face beside it (the first that
 *  holds it), that face's role, its ends and points along it; OCCT handles go into `temps`. Null when none lies there. */
/** OCCT's filling order for a side held against the face beside it. A g2 side is refused by name: this OCCT build's
 *  BRepFill_CurveConstraint reads the GeomAbs_Shape as a whole-number order 0…2 and throws on GeomAbs_G2 (whose value
 *  is 3), and GeomAbs_C1 (value 2) sneaks the curvature order past it but leaves the seam up to 0.02 mm off the edge
 *  (probed 2026-12-20 against a 10 mm cylinder's wall): no better than refusing. */
function faceFillOrder(g: PatchContinuity, op: string, summary: string): Occ {
  if (g !== "g1") throw new KernelFailure(op, `not supported yet: ${g} against a face (this OCCT build's filling holds the tangent plane along a face's edge, not its curvature): use g1`, summary);
  return occ().GeomAbs_Shape.GeomAbs_G1;
}

function edgeWithFace(source: NamedBody, at: Vec3, temps: Occ[]): { edge: Occ; face: Occ; faceRole: string; mid: Vec3; ends: [Vec3, Vec3]; samples: Vec3[] } | null {
  const { shape } = source.body as ReplicadBody;
  const tol = Math.max(1e-6, bodySize(shape) * 1e-6);
  const faces = explore(shape.wrapped as unknown as Occ, "TopAbs_FACE");
  temps.push(...faces);
  for (const [k, face] of faces.entries()) {
    for (const edge of explore(face, "TopAbs_EDGE")) {
      const e = cast(edge as never) as unknown as ReplicadEdge;
      const mid = tuple(e.pointAt(0.5));
      if (dist(mid, at) <= tol) {
        temps.push(edge);
        const result = {
          edge,
          face,
          faceRole: source.topology.faces.find((f) => f.index === k)?.role ?? `face:${k}`,
          mid,
          ends: [tuple(e.startPoint), tuple(e.endPoint)] as [Vec3, Vec3],
          samples: Array.from({ length: 9 }, (_, i) => tuple(e.pointAt(i / 8))),
        };
        free(e);
        return result;
      }
      free(e);
      edge.delete();
    }
  }
  return null;
}

/** The order the edges (by their ends) run in round one closed loop, or null when they do not close one. */
function closedLoop(ends: readonly (readonly [Vec3, Vec3])[]): number[] | null {
  const tol = 1e-4;
  if (ends.length === 1) return dist(ends[0]![0], ends[0]![1]) < tol ? [0] : null;
  const order = [0];
  let at = ends[0]![1];
  const used = new Set([0]);
  while (used.size < ends.length) {
    const next = ends.findIndex((e, k) => !used.has(k) && (dist(e[0], at) < tol || dist(e[1], at) < tol));
    if (next < 0) return null;
    const e = ends[next]!;
    at = dist(e[0], at) < tol ? e[1] : e[0];
    used.add(next);
    order.push(next);
  }
  return dist(at, ends[0]![0]) < tol ? order : null;
}

/** The plane a loop of edges lies in, filled: one flat face, or null when the loop is not planar. `valid` also refuses
 *  a face OCCT's checker finds broken (a boundary patch's loop that still does not close); a blend reads a folded loop's
 *  face itself, by its area. */
function planarFill(edges: readonly Occ[], temps: Occ[], valid = false): Occ | null {
  const o = occ();
  const wire = new o.BRepBuilderAPI_MakeWire();
  temps.push(wire);
  // Added end to end: MakeWire skips an edge that does not meet the wire so far, and the next one that does sets it done
  // again, so a side of several edges given against the loop would leave a hole in it (the final review of the surfaces
  // slices: a two-curve boundary 262.5 mm² for 250, an edge short).
  for (const e of chainedEdges(edges)) {
    const edge = o.TopoDS.Edge(e);
    temps.push(edge);
    wire.Add(edge);
  }
  if (!wire.IsDone()) return null;
  const w = wire.Wire();
  temps.push(w);
  const face = new o.BRepBuilderAPI_MakeFace(w, true);
  temps.push(face);
  if (!face.IsDone()) return null;
  const f = face.Face();
  temps.push(f);
  if (!valid) return f;
  // A loop that still does not close makes no face: an open wire's fill is no valid face.
  const check = cast(f as never) as unknown as Shape3D;
  try {
    return validShape(check) ? f : null;
  } finally {
    free(check as never);
  }
}

/** `edges` in the order they meet end to end, each next the one whose end lies nearest the chain's free end, from the
 *  first; the way each runs is MakeWire's to settle. */
function chainedEdges(edges: readonly Occ[]): Occ[] {
  const ends = edges.map((e) => {
    const w = cast(e as never) as unknown as ReplicadEdge;
    try {
      return [tuple(w.pointAt(0)), tuple(w.pointAt(1))] as const;
    } finally {
      free(w);
    }
  });
  if (edges.length < 3) return [...edges];
  const left = edges.map((_, k) => k).slice(1);
  const order = [0];
  let at = ends[0]![1];
  while (left.length) {
    let best = 0, bestD = Infinity, bestFar: Vec3 = at;
    left.forEach((k, i) => {
      const [p, q] = ends[k]!;
      const dp = dist(p, at), dq = dist(q, at);
      if (Math.min(dp, dq) < bestD) (bestD = Math.min(dp, dq)), (best = i), (bestFar = dp <= dq ? q : p);
    });
    order.push(left.splice(best, 1)[0]!);
    at = bestFar;
  }
  return order.map((k) => edges[k]!);
}

/** Points round a loop of edges given end to end, dense enough to fill between, with the normals of the faces beside it
 *  where they are to be met. */
function rimOf(chain: readonly { edge: Occ; face: Occ; continuity: PatchContinuity; ends: [Vec3, Vec3] }[]): RimPoint[] {
  const count = Math.max(32, Math.ceil(192 / chain.length));
  let end = chain.length > 1 ? chain[0]!.ends.reduce((m, p) => (sharedEnd(p, chain[1]!.ends) < sharedEnd(m, chain[1]!.ends) ? m : p)) : chain[0]!.ends[0];
  return chain.flatMap(({ edge, face, continuity, ends }, side) => {
    const e = cast(edge as never) as unknown as ReplicadEdge, f = cast(face as never) as unknown as ReplicadFace;
    try {
      const forward = dist(ends[0], end) <= dist(ends[1], end);
      end = forward ? ends[1] : ends[0];
      return Array.from({ length: count }, (_, k): RimPoint => {
        const at = tuple(e.pointAt(forward ? k / count : 1 - k / count));
        return { at, normal: continuity === "g0" ? null : tuple(f.normalAt([...at])), side };
      });
    } finally {
      free(e, f);
    }
  });
}

const sharedEnd = (p: Vec3, ends: readonly Vec3[]) => Math.min(...ends.map((q) => dist(p, q)));

/** The diagonal of the points' box. */
function extentOf(points: readonly Vec3[]): number {
  return Math.hypot(...[0, 1, 2].map((k) => Math.max(...points.map((p) => p[k]!)) - Math.min(...points.map((p) => p[k]!))));
}

/** The corners of a shape's box. */
function reachOf(shape: Occ): [Vec3, Vec3] {
  const s = cast(shape as never) as unknown as Shape3D, box = s.boundingBox;
  try {
    return box.bounds.map(tuple) as [Vec3, Vec3];
  } finally {
    box.delete();
    free(s);
  }
}

/** The furthest off its loop, and off the faces beside it (rad), a height field may lie. */
const FIELD_GAP_MM = 1e-3;
const FIELD_LEAN = (0.5 * Math.PI) / 180;

/** The loop of `chain`'s edges filled by a height field over its plane (heightFill.ts) and trimmed to the edges, or null
 *  where none meets them closely. */
function heightFace(chain: readonly { edge: Occ; continuity: PatchContinuity }[], rim: readonly RimPoint[], points: readonly Vec3[], crown: number, temps: Occ[]): Occ | null {
  if (chain.some((f) => f.continuity !== "g0" && f.continuity !== "g1")) return null;
  const fill = heightFill(rim, points, crown);
  if (!fill || fill.gap > FIELD_GAP_MM || fill.lean > FIELD_LEAN) return null;
  const o = occ() as unknown as OcScrew, all = occ();
  const keep = <T>(x: T): T => (temps.push(x as unknown as Occ), x);
  const [rows, cols] = [fill.poles.length, fill.poles[0]!.length];
  const net = keep(new o.NCollection_Array2_gp_Pnt(1, rows, 1, cols));
  fill.poles.forEach((row, i) => row.forEach((p, j) => {
    const q = new o.gp_Pnt(p[0], p[1], p[2]);
    net.SetValue(i + 1, j + 1, q);
    q.delete();
  }));
  const [uk, vk] = fill.knots.map((knots) => {
    const a = keep(new o.NCollection_Array1_double(1, knots.length));
    knots.forEach((x, i) => a.SetValue(i + 1, x));
    return a;
  });
  const [um, vm] = fill.knots.map((knots) => {
    const a = keep(new o.NCollection_Array1_int(1, knots.length));
    knots.forEach((_, i) => a.SetValue(i + 1, i === 0 || i === knots.length - 1 ? fill.degree + 1 : 1));
    return a;
  });
  const surface = keep(new o.Geom_BSplineSurface(net, uk, vk, um, vm, fill.degree, fill.degree, false, false));
  // Edges of its own: fixing the face sets their tolerance, and the body's stay as they are.
  const wire = keep(new all.BRepBuilderAPI_MakeWire());
  for (const { edge } of chain) {
    const held = all.BRep_Tool.Curve(keep(all.TopoDS.Edge(edge)), 0, 0) as unknown as { returnValue: Occ; First: number; Last: number };
    wire.Add(keep(keep(new all.BRepBuilderAPI_MakeEdge(keep(held.returnValue), held.First, held.Last)).Edge()));
  }
  if (!wire.IsDone()) return null;
  // The loop bounds the inside only one way round, and MakeFace can't tell which: its edges have no parameters on the
  // surface yet. The other way round the checker refuses the face.
  const round = keep(wire.Wire());
  for (const w of [round, keep(all.TopoDS.Wire(keep(round.Reversed())))]) {
    const mk = keep(new all.BRepBuilderAPI_MakeFace(surface, w, false));
    if (!mk.IsDone()) return null;
    const fix = keep(new all.ShapeFix_Face(keep(mk.Face())));
    const range = keep(new all.Message_ProgressRange());
    fix.Perform(range);
    const face = keep(fix.Face());
    if (keep(new all.BRepCheck_Analyzer(face, true)).IsValid()) return face;
  }
  return null;
}

/** A side of a loop to fill, cut into `count` pieces of equal length in its parameter, each on its own piece of the face
 *  beside it (upstream fills a loop of fewer than three corners as a ring; OCCT's filling builds its first surface from
 *  the sides and runs wild on fewer than four). */
function inPieces<S extends { edge: Occ; face: Occ }>(side: S, count: number, temps: Occ[], summary: string): S[] {
  const o = occ();
  const e = cast(side.edge as never) as unknown as ReplicadEdge;
  const at = Array.from({ length: count - 1 }, (_, k) => tuple(e.pointAt((k + 1) / count)));
  free(e);
  const cutters = at.map((p) => {
    const q = new o.gp_Pnt(p[0], p[1], p[2]), mk = new o.BRepBuilderAPI_MakeVertex(q), v = mk.Vertex();
    temps.push(q, mk, v);
    return v;
  });
  const cut = splitBy(side.face, compoundOf(cutters, temps), temps, "patchEdges", summary);
  const images = cut.sourceEdges.find((x) => x.edge.IsSame(side.edge))?.images ?? [];
  if (cut.faces.length !== 1 || images.length !== count) throw new KernelFailure("patchEdges", "the loop's edge could not be cut into sides to fill between", `${summary}: ${images.length} pieces`);
  return images.map((edge) => ({ ...side, edge, face: cut.faces[0]! }));
}

/** Points a crowned fill passes through (upstream fill_loop's crown): on a 5 × 5 grid over the loop's box in the plane
 *  square to the plain fill's normal (`s`, `t` the box's coordinates scaled to 0…1, `size` its diagonal), the plain fill's
 *  point there moved along that normal by crown × size × 16 s(1−s) t(1−t), which is nothing on the box's boundary. A grid
 *  point off the face (outside the loop) is left out. OCCT's filling then passes through them, the loop held. With `rise`
 *  (the loop's own, heightFill.ts) the move is crown × size × that instead of the box's bump. */
function crownPoints(plain: Occ, loops: readonly (readonly Vec3[])[], crown: number, rise: ((p: Vec3) => number) | null = null): Vec3[] {
  const f = cast(plain as never) as unknown as ReplicadFace;
  try {
    const all = loops.flat();
    // The bump's direction is the loop's normal turned so that its largest component is positive (upstream loop_frame:
    // the frame is counter-clockwise), whichever way the fill faces: a positive crown on a loop in XY rises along +z.
    const m = unit(tuple(f.normalAt()));
    const largest = m.reduce((a, x) => (Math.abs(x) > Math.abs(a) ? x : a), 0);
    const n: Vec3 = largest < 0 ? [-m[0], -m[1], -m[2]] : m;
    const c: Vec3 = [0, 1, 2].map((i) => all.reduce((m, p) => m + p[i]!, 0) / all.length) as unknown as Vec3;
    const helper: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const a = unit(cross(n, helper)), b = cross(n, a);
    const ca = all.map((p) => dot(sub(p, c), a)), cb = all.map((p) => dot(sub(p, c), b));
    const [a0, a1, b0, b1] = [Math.min(...ca), Math.max(...ca), Math.min(...cb), Math.max(...cb)];
    const size = Math.hypot(a1 - a0, b1 - b0);
    const { uMin, uMax, vMin, vMax } = f.UVBounds;
    const out: Vec3[] = [];
    for (let i = 1; i <= 5; i++) {
      for (let j = 1; j <= 5; j++) {
        const s = i / 6, t = j / 6;
        const onPlane = add(add(c, a, a0 + s * (a1 - a0)), b, b0 + t * (b1 - b0));
        const [u, v] = f.uvCoordinates([...onPlane] as [number, number, number]);
        const p = f.pointOnSurface((u - uMin) / (uMax - uMin), (v - vMin) / (vMax - vMin));
        const q = tuple(p);
        free(p);
        const found = new FaceFinder().containsPoint([...q]).find(f.clone() as never) as unknown[];
        const on = found.length > 0;
        free(...found);
        // Multiplied in this order: OCCT's filling turns a last digit of a point into another approximation, and a step
        // recorded before keeps the digits of its shape.
        if (on) out.push(add(q, n, rise ? crown * size * rise(q) : crown * size * 16 * s * (1 - s) * t * (1 - t)));
      }
    }
    if (!out.length) throw new KernelFailure("patchEdges", "not supported yet: crowning a patch whose loop the fill cannot keep clear", `crown ${crown}`);
    return out;
  } finally {
    free(f);
  }
}

/** The tolerance a picked point is matched within: the body's size × 1e-4, at least 1e-5 mm (upstream pick tolerance,
 *  as facesAt). */
function pickTolerance(size: number): number {
  return Math.max((Number.isFinite(size) && size > 0 ? size : 1) * 1e-4, 1e-5);
}

function pointText(p: Vec3): string {
  return `[${p.map((x) => Number(x.toFixed(6))).join(", ")}]`;
}

/** Whether a point lies inside `body`, a solid or a surface that closes; null when it is neither. */
function insideTest(body: Occ, temps: Occ[]): ((p: Vec3) => boolean) | null {
  const solids = explore(body, "TopAbs_SOLID");
  temps.push(...solids);
  if (!solids.length) {
    const open = freeEdgeShapes(body);
    freeAll(open);
    if (open.length) return null;
    const shells = explore(body, "TopAbs_SHELL");
    solids.push(...shells.map(solidOfShell));
    temps.push(...shells, ...solids);
  }
  return solids.length ? (p) => insideAny(solids, p) : null;
}

function toolWord(tool: TrimTool): string {
  return tool.kind === "plane" ? "plane" : tool.kind === "sheet" ? "cutting sheet" : tool.kind === "surface" ? "tool face's surface" : "sketch's curves";
}

/** How far a point lies from a shape (OCCT BRepExtrema); infinite when OCCT finds no answer. */
function pointDistance(shape: Occ, p: Vec3): number {
  return withTemps((temps) => {
    const o = occ();
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const d = keep(new o.BRepExtrema_DistShapeShape(keep(keep(new o.BRepBuilderAPI_MakeVertex(keep(new o.gp_Pnt(...p)))).Vertex()), shape));
    return d.IsDone() ? Number(d.Value()) : Infinity;
  });
}

/** The point of `shape` nearest to `p`, or null when OCCT finds none. */
function nearestOn(shape: Occ, p: Vec3): Vec3 | null {
  return withTemps((temps) => {
    const o = occ();
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const d = keep(new o.BRepExtrema_DistShapeShape(shape, keep(keep(new o.BRepBuilderAPI_MakeVertex(keep(new o.gp_Pnt(...p)))).Vertex())));
    if (!d.IsDone()) return null;
    const at = keep(d.PointOnShape1(1));
    return [Number(at.X()), Number(at.Y()), Number(at.Z())];
  });
}

/** How far apart two shapes lie (OCCT BRepExtrema); infinite when OCCT finds no answer. */
function shapeDistance(a: Occ, b: Occ): number {
  const d = new (occ().BRepExtrema_DistShapeShape)(a, b);
  return withTemps((temps) => {
    temps.push(d);
    // Of two walls round one axis it can find no nearest points, and its value throws then.
    return d.IsDone() && Number(d.NbSolution()) > 0 ? Number(d.Value()) : Infinity;
  });
}

/** The index of the face of `faces` that holds `p`, a point of their skin (within its edges' tolerance), or −1. */
function faceHolding(faces: readonly Occ[], p: Vec3): number {
  return withTemps((temps) => {
    const o = occ();
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const v = keep(keep(new o.BRepBuilderAPI_MakeVertex(keep(new o.gp_Pnt(...p)))).Vertex());
    // The boxes tell most faces apart, and measuring to each takes long on a body of many.
    let best = -1, bestD = EDGE_SLACK_MOST_MM;
    for (const [k, f] of faces.entries()) {
      if (boxesApart(v, f, EDGE_SLACK_MOST_MM)) continue;
      const d = pointDistance(f, p);
      if (d < bestD) (bestD = d), (best = k);
      if (d <= EPS) break;
    }
    return best;
  });
}

/** The index of the face of `faces` nearest `p` within `tol`, or −1. */
function nearestFace(faces: readonly Occ[], p: Vec3, tol: number): number {
  let best = -1, bestD = tol;
  faces.forEach((f, k) => {
    const d = pointDistance(f, p);
    if (d <= bestD) (bestD = d), (best = k);
  });
  return best;
}

/** The point of the plane through `origin` nearest the middle of the body: a plane named by a far point is cut near it. */
function footOf(shape: Shape3D, origin: Vec3, normal: Vec3): Vec3 {
  const centre = centreOf(shape);
  return add(centre, normal, dot(sub(origin, centre), normal));
}

/** A flat face as a region of a section (SectionRegion). */
function regionOf(face: ReplicadFace): SectionRegion {
  const props = measureShapeSurfaceProperties(face as never);
  try {
    const c = props.centerOfMass as unknown as [number, number, number];
    const perimeter = readAndFree(face.edges, (edges) => edges.reduce((sum, e) => sum + measureLength(e as never), 0));
    const wires = explore(face.wrapped as unknown as Occ, "TopAbs_WIRE");
    try {
      return { area_mm2: props.area, perimeter_mm: perimeter, centroid: [c[0], c[1], c[2]], holes: wires.length - 1 };
    } finally {
      freeAll(wires);
    }
  } finally {
    props.delete();
  }
}

/** How far past a body (and a point it is cut near) a cutting plane or surface has to reach to cross all of it. */
function reachPast(shape: Shape3D, at: Vec3): number {
  const box = shape.boundingBox;
  try {
    const [a, b] = box.bounds;
    const centre: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    return 4 * (dist(tuple(a), tuple(b)) + dist(centre, at)) + 10;
  } finally {
    box.delete();
  }
}

/** The OCCT shape a trim cuts with (TrimTool); what it makes goes into `temps`. */
function trimCutter(tool: TrimTool, sheet: Shape3D, temps: Occ[], summary: string, operation = "trim"): Occ {
  const o = occ();
  switch (tool.kind) {
    case "plane": {
      const n = unit(tool.normal);
      if (!(Math.hypot(...n) > 0.5)) throw new KernelFailure(operation, "the plane's normal must not be zero", summary);
      const r = reachPast(sheet, tool.origin);
      const pnt = new o.gp_Pnt(...tool.origin), dir = new o.gp_Dir(...n);
      const pln = new o.gp_Pln(pnt, dir);
      const mk = new o.BRepBuilderAPI_MakeFace(pln, -r, r, -r, r);
      temps.push(pnt, dir, pln, mk);
      const face = mk.Face();
      temps.push(face);
      return face;
    }
    case "sheet":
      return (tool.body as ReplicadBody).shape.wrapped as unknown as Occ;
    case "surface":
      return extendedFace(tool.body as ReplicadBody, tool.face, reachPast(sheet, centreOf((tool.body as ReplicadBody).shape)), temps, summary, operation);
    case "curves": {
      const along = unit(tool.along);
      if (!(Math.hypot(...along) > 0.5)) throw new KernelFailure(operation, "the direction the curves are swept along must not be zero", summary);
      const r = reachPast(sheet, tool.frame.origin);
      const start = add(tool.frame.origin, along, -r);
      const world = (p: Vec2): [number, number, number] => add(add(start, tool.frame.xDir, p[0]), tool.frame.yDir, p[1]) as [number, number, number];
      const sheets = tool.chains.map((chain) => {
        const prism = prismOf(chainWire(chain, world, tool.frame.normal, summary), along, 2 * r);
        temps.push(prism as unknown as Occ);
        return prism.wrapped as unknown as Occ;
      });
      return compoundOf(sheets, temps);
    }
  }
}

function centreOf(shape: Shape3D): Vec3 {
  const box = shape.boundingBox;
  try {
    const [a, b] = box.bounds;
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  } finally {
    box.delete();
  }
}

/** Face `index` of a body as its whole surface (upstream "a face, its surface extended"): a periodic direction a whole
 *  period from where the face starts, an unbounded one `reach` past the face both ways, a bounded one (a free-form
 *  surface's) to its own bounds. */
function extendedFace(body: ReplicadBody, index: number, reach: number, temps: Occ[], summary: string, operation = "trim"): Occ {
  const o = occ();
  const faces = explore(body.shape.wrapped as unknown as Occ, "TopAbs_FACE");
  temps.push(...faces);
  const face = faces[index];
  if (!face) throw new KernelFailure(operation, `the tool body has no face ${index}`, summary);
  const asFace = o.TopoDS.Face(face);
  temps.push(asFace);
  const surface = o.BRep_Tool.Surface(asFace);
  temps.push(surface);
  const own = surface.Bounds(0, 0, 0, 0) as unknown as { U1: number; U2: number; V1: number; V2: number };
  const uv = o.BRepTools.UVBounds(asFace, 0, 0, 0, 0) as unknown as { UMin: number; UMax: number; VMin: number; VMax: number };
  const span = (periodic: boolean, period: () => number, first: number, last: number, lo: number, hi: number): [number, number] => {
    if (periodic) return [lo, lo + period()];
    const bounded = (x: number) => Number.isFinite(x) && Math.abs(x) < 1e50;
    return [bounded(first) ? first : lo - reach, bounded(last) ? last : hi + reach];
  };
  const [u1, u2] = span(Boolean(surface.IsUPeriodic()), () => Number(surface.UPeriod()), own.U1, own.U2, uv.UMin, uv.UMax);
  const [v1, v2] = span(Boolean(surface.IsVPeriodic()), () => Number(surface.VPeriod()), own.V1, own.V2, uv.VMin, uv.VMax);
  const mk = new o.BRepBuilderAPI_MakeFace(surface, u1, u2, v1, v2, 1e-7);
  temps.push(mk);
  if (!mk.IsDone()) throw new KernelFailure(operation, "the tool face's surface could not be extended", summary);
  const made = mk.Face();
  temps.push(made);
  return made;
}

/** A shape split by a cutter (OCCT BRepAlgoAPI_Splitter): the faces of the result, the source's faces and edges with the
 *  images each became, which source face each result face comes from, and the pieces the result falls into — faces
 *  joined through an edge they share that does not lie on the cutter. Handles go into `temps`. */
interface Cut {
  readonly faces: Occ[];
  readonly sourceFaces: Occ[];
  readonly from: number[];
  readonly pieces: number[];
  readonly cutEdges: Occ[];
  readonly sourceEdges: { edge: Occ; images: Occ[] }[];
}

function splitBy(shape: Occ, cutter: Occ, temps: Occ[], operation: string, summary: string, fuzzy = 0): Cut {
  const o = occ();
  const sp = new o.BRepAlgoAPI_Splitter();
  temps.push(sp);
  const args = new o.NCollection_List_TopoDS_Shape(), tools = new o.NCollection_List_TopoDS_Shape();
  temps.push(args, tools);
  args.Append(shape), tools.Append(cutter);
  sp.SetArguments(args), sp.SetTools(tools);
  if (fuzzy > 0) (sp as unknown as { SetFuzzyValue(mm: number): void }).SetFuzzyValue(fuzzy);
  const range = new o.Message_ProgressRange();
  sp.Build(range);
  range.delete();
  if (!sp.IsDone()) throw new KernelFailure(operation, "OCCT could not cut the surface", summary);
  const result = sp.Shape();
  temps.push(result);
  const sourceFaces = explore(shape, "TopAbs_FACE");
  temps.push(...sourceFaces);
  const images = sourceFaces.map((f) => {
    const l = sp.Modified(f);
    temps.push(l);
    const items = listItems(l);
    temps.push(...items);
    return items;
  });
  const faces = explore(result, "TopAbs_FACE");
  temps.push(...faces);
  const from = faces.map((f) => sourceFaces.findIndex((s, k) => s.IsSame(f) || images[k]!.some((m) => m.IsSame(f))));
  const sourceEdges = uniqueEdges(shape, temps).map((edge) => {
    const l = sp.Modified(edge);
    temps.push(l);
    const items = listItems(l);
    temps.push(...items);
    return { edge, images: items };
  });
  // An edge of the result no source edge became lies along the cut.
  const resultEdges = uniqueEdges(result, temps);
  const cutEdges = resultEdges.filter((e) => !sourceEdges.some((s) => s.edge.IsSame(e) || s.images.some((m) => m.IsSame(e))));
  const pieces = faces.map((_, k) => k);
  const root = (k: number): number => (pieces[k] === k ? k : (pieces[k] = root(pieces[k]!)));
  const owners = new Map<Occ, number[]>();
  faces.forEach((f, k) => {
    for (const e of explore(f, "TopAbs_EDGE")) {
      const same = resultEdges.find((r) => r.IsSame(e));
      e.delete();
      if (!same) continue;
      owners.set(same, [...(owners.get(same) ?? []), k]);
    }
  });
  for (const [edge, ks] of owners) {
    if (cutEdges.includes(edge)) continue;
    for (const k of ks.slice(1)) pieces[root(k)] = root(ks[0]!);
  }
  return { faces, sourceFaces, from, pieces: faces.map((_, k) => root(k)), cutEdges, sourceEdges };
}

/** The distinct edges of a shape (each once, however many faces share it); handles go into `temps`. */
function uniqueEdges(shape: Occ, temps: Occ[]): Occ[] {
  const o = occ();
  const out: Occ[] = [];
  const buckets = new Map<number, Occ[]>();
  for (const e of explore(shape, "TopAbs_EDGE")) {
    const h = Number(o.ReplicadShapeHasher.HashCode(e, HASH_CODE_MAX));
    const bucket = buckets.get(h) ?? [];
    if (bucket.some((b) => b.IsSame(e))) {
      e.delete();
      continue;
    }
    bucket.push(e), buckets.set(h, bucket), out.push(e), temps.push(e);
  }
  return out;
}

/** The roles of what a cut kept: each face the role of the source face it is a piece of, each edge a source edge became
 *  that edge's role, and an edge along the cut `<word>:<its face's role>` (named by its two faces where both are kept). */
function cutTopology(out: Shape3D, source: NamedBody, cut: Cut, keptFaces: readonly number[], tol: number, word: string): Topology {
  const trace = tracesOf(source);
  const faceTraces = keptFaces.map((k) => ({ ...facePoints(cut.faces[k]!), role: trace.faces[cut.from[k]!]?.role ?? `face:${k}` }));
  const edgeRole = (e: Occ): string | null => {
    const s = cut.sourceEdges.find((x) => x.edge.IsSame(e) || x.images.some((m) => m.IsSame(e)));
    if (!s) return null;
    const mid = edgeMid(s.edge);
    let best: string | null = null, bestD = Infinity;
    for (const t of trace.edges) {
      const d = dist(t.mid, mid);
      if (d < bestD) (bestD = d), (best = t.role);
    }
    return bestD < tol ? best : null;
  };
  const edgeTraces: { mid: Vec3; role: string }[] = [];
  for (const k of keptFaces) {
    for (const e of explore(cut.faces[k]!, "TopAbs_EDGE")) {
      const role = cut.cutEdges.some((c) => c.IsSame(e)) ? `${word}:${trace.faces[cut.from[k]!]?.role ?? `face:${k}`}` : edgeRole(e);
      if (role) edgeTraces.push({ mid: edgeMid(e), role });
      e.delete();
    }
  }
  return carriedTopology(out, faceTraces, edgeTraces, tol);
}

// ---- Split body: one body cut apart into several ----

/** A cell of a split: what lies on one side of every cut so far, a connected piece (a solid, or faces of a sheet) each. */
interface SplitCell {
  readonly key: string;
  readonly pieces: readonly { readonly shape: Occ; readonly roles: readonly string[] }[];
}

/** A cut's faces as OCCT shapes and which way each looks at a point on it: the unit normal turned to the first side. */
interface Cutter {
  readonly shape: Occ;
  readonly faces: readonly Occ[];
  readonly toFirst: (face: number, at: Vec3) => Vec3;
  readonly role: (face: number, at: Vec3) => string;
  /** Whether a point is on the first side, for a piece the cut does not touch. */
  readonly onFirst: (at: Vec3) => boolean;
}

/** The chain with each open end carried on by `reach` along its tangent: a straight end is made longer, a line off any
 *  other is `<curve>.start` or `<curve>.end`. */
function extendedChain(chain: SegmentChain, reach: number): SegmentChain {
  const first = chain[0]!, last = chain.at(-1)!;
  if (first.kind === "circle" || last.kind === "circle" || Math.hypot(first.from[0] - last.to[0], first.from[1] - last.to[1]) < EPS) return chain;
  const out = [...chain];
  const past = (s: ProfileSegment, end: boolean): Vec2 => {
    const at = s.kind === "circle" ? s.center : end ? s.to : s.from;
    let d = segmentTangent(s, at);
    if (s.kind === "bezier") {
      const poles = end ? [...s.pieces.at(-1)!].reverse() : [...s.pieces[0]!];
      const next = poles.find((q) => Math.hypot(q[0] - poles[0]![0], q[1] - poles[0]![1]) > EPS) ?? poles[0]!;
      d = end ? [poles[0]![0] - next[0], poles[0]![1] - next[1]] : [next[0] - poles[0]![0], next[1] - poles[0]![1]];
    }
    const l = Math.hypot(...d) || 1, by = end ? reach : -reach;
    return [at[0] + (d[0] / l) * by, at[1] + (d[1] / l) * by];
  };
  const [from, to] = [past(first, false), past(last, true)];
  if (last.kind === "line") out[out.length - 1] = { ...last, to };
  else out.push({ kind: "line", from: last.to, to, curveId: `${last.curveId}.end` });
  const head = out[0]!;
  if (head.kind === "line") out[0] = { ...head, from };
  else out.unshift({ kind: "line", from, to: first.from, curveId: `${first.curveId}.start` });
  return out;
}

/** The name of the wall a curve of `section` grows. */
const wallNames = ({ wallRole = { before: "side:", after: "" } }: SweepSection) => (curveId: string): string => nameBy(wallRole, curveId);

/** The name of a face along `cut`, by the face of the tool body or the curve it lies on. */
const cutRole = ({ role }: SplitCut, face: number, curve = ""): string => (typeof role === "string" ? role : "before" in role ? nameBy(role, curve) : (role[face] ?? `face:${face}`));

/** The cutter of one cut through `body`. */
function splitCutter(cut: SplitCut, body: Shape3D, temps: Occ[], summary: string): Cutter {
  const { tool } = cut;
  const keep = (x: Occ): Occ => (temps.push(x), x);
  const facesOf = (shape: Occ) => explore(shape, "TopAbs_FACE").map(keep);
  const normalAt = (face: Occ, at: Vec3): Vec3 => tuple((cast(face as never) as unknown as ReplicadFace).normalAt([...at] as [number, number, number]));
  // A piece the cut does not touch: by the nearest point of the cutter and which way it looks there.
  const nearestSide = (faces: readonly Occ[], toFirst: Cutter["toFirst"]) => (p: Vec3): boolean => {
    let best = Infinity, first = false;
    faces.forEach((f, k) => {
      const q = nearestOn(f, p), d = q ? dist(q, p) : Infinity;
      if (q && d < best) (best = d), (first = dot(sub(p, q), toFirst(k, q)) > 0);
    });
    return first;
  };
  switch (tool.kind) {
    case "plane": {
      const n = unit(tool.normal), face = trimCutter(tool, body, temps, summary, "split");
      return { shape: face, faces: [face], toFirst: () => n, role: () => cutRole(cut, 0), onFirst: (p) => dot(sub(p, tool.origin), n) > 0 };
    }
    case "surface": {
      const face = trimCutter(tool, body, temps, summary, "split");
      // The surface made whole looks along its own normal; the face it is of may be turned over.
      const picked = facesOf((tool.body as ReplicadBody).shape.wrapped as unknown as Occ)[tool.face]!, o = occ();
      const turned = picked.Orientation() === o.TopAbs_Orientation.TopAbs_REVERSED ? 1 : -1;
      const faces = [face], toFirst = (k: number, p: Vec3) => scale3(normalAt(faces[k]!, p), turned);
      return { shape: face, faces, toFirst, role: () => cutRole(cut, tool.face), onFirst: nearestSide(faces, toFirst) };
    }
    case "faces": {
      const all = facesOf((tool.body as ReplicadBody).shape.wrapped as unknown as Occ);
      const of = tool.faces === "all" ? all.map((_, k) => k) : [...tool.faces];
      if (!of.length || of.some((k) => !all[k])) throw new KernelFailure("split", "the tool body has no such face", summary);
      const faces = of.map((k) => all[k]!), toFirst = (k: number, p: Vec3) => scale3(normalAt(faces[k]!, p), -1);
      const inside = tool.faces === "all" ? insideTest((tool.body as ReplicadBody).shape.wrapped as unknown as Occ, temps) : null;
      return { shape: compoundOf(faces, temps), faces, toFirst, role: (k) => cutRole(cut, of[k]!), onFirst: inside ?? nearestSide(faces, toFirst) };
    }
    case "curves": {
      const { frame } = tool, along = unit(frame.normal);
      const chain = tool.extend ? extendedChain(tool.chain, reachPast(body, frame.origin)) : tool.chain;
      const shape = trimCutter({ kind: "curves", chains: [chain], frame, along }, body, temps, summary, "split");
      const faces = facesOf(shape);
      const flat = (v: Vec3): Vec2 => [dot(v, frame.xDir), dot(v, frame.yDir)];
      const segmentAt = (k: number, p: Vec3) => chain[wallSegment(chain, flat(sub(p, frame.origin)), flat(normalAt(faces[k]!, p)))]!;
      const toFirst = (k: number, p: Vec3): Vec3 => {
        const t = segmentTangent(segmentAt(k, p), flat(sub(p, frame.origin)));
        const run = add(scale3(frame.xDir, t[0]), frame.yDir, t[1]), n = normalAt(faces[k]!, p);
        return dot(cross(run, along), n) >= 0 ? n : scale3(n, -1);
      };
      return { shape, faces, toFirst, role: (k, p) => cutRole(cut, k, segmentAt(k, p).curveId), onFirst: nearestSide(faces, toFirst) };
    }
  }
}

/** Shapes by identity (the same face, whatever handle holds it). */
class ShapeIndex<T> {
  private readonly buckets = new Map<number, { shape: Occ; value: T }[]>();
  private readonly o = occ();
  private hash(s: Occ): number {
    return Number(this.o.ReplicadShapeHasher.HashCode(s, HASH_CODE_MAX));
  }
  set(shape: Occ, value: T): void {
    const h = this.hash(shape), b = this.buckets.get(h) ?? [];
    b.push({ shape, value });
    this.buckets.set(h, b);
  }
  get(shape: Occ): T | undefined {
    return this.buckets.get(this.hash(shape))?.find((x) => x.shape.IsSame(shape))?.value;
  }
}

/** How much smaller or larger all pieces together may be than what they were cut from, as a share of it. */
const SPLIT_SIZE = 1e-6;

/** Split Body: `shape` cut by each of `cuts` in turn (GeometryKernel.split). OCCT's splitter cuts every piece at once and
 *  tells which face came from which; a piece lies on the side its cut faces look away from. */
function splitShape(shape: Shape3D, source: NamedBody, cuts: readonly SplitCut[], sides: readonly string[] | undefined, summary: string): SplitLumps {
  const solid = solidCount(shape.wrapped) > 0, o = occ();
  return withTemps((temps) => {
    const keep = (x: Occ): Occ => (temps.push(x), x);
    const facesOf = (s: Occ) => explore(s, "TopAbs_FACE").map(keep);
    // Of each piece once: measuring a free-form one can take seconds.
    const sizes = new Map<Occ, { size: number; center: Vec3 }>();
    const sizeOf = (s: Occ) => {
      const known = sizes.get(s);
      if (known) return known;
      const piece = keep(cast(s as never) as unknown as Occ) as unknown as Shape3D, m = solid ? volumeProperties(piece) : null;
      const found = m ? { size: m.volume, center: m.centerOfMass } : { size: surfaceArea(piece), center: centreOf(piece) };
      sizes.set(s, found);
      return found;
    };
    const helical = hasScrewWall(shape);
    const roleOf = new Map(source.topology.faces.map((f) => [f.index, f.role]));
    // The body's own pieces: its solids, or the sheets of a surface body.
    const own = new ShapeIndex<string>();
    facesOf(shape.wrapped as unknown as Occ).forEach((f, k) => own.set(f, roleOf.get(k) ?? `face:${k}`));
    const pieceOf = (s: Occ, role: (f: Occ) => string) => ({ shape: s, roles: facesOf(s).map(role) });
    const sheetShape = (faces: readonly Occ[]): Occ => {
      const made = shellOf(faces);
      temps.push(made as unknown as Occ);
      return made.wrapped as unknown as Occ;
    };
    const connected = (s: Occ): Occ[] => explore(solid ? s : sheetShape(facesOf(s)), solid ? "TopAbs_SOLID" : "TopAbs_SHELL").map(keep);
    const start = connected(shape.wrapped as unknown as Occ).map((s) => pieceOf(s, (f) => own.get(f) ?? "face:0"));
    let cells: SplitCell[] = [{ key: "", pieces: start }];
    /** Of a surface body, the edges the cuts opened, each named after its face. */
    const opened: { mid: Vec3; role: string }[] = [];
    /** What a surface body's cell falls into along the cut: faces joined through an edge that does not lie on it. */
    const sheetsOf = (cell: SplitCell, cutter: Cutter, cut: SplitCut) => {
      const by = splitBy(compoundOf(cell.pieces.map((p) => p.shape), temps), cutter.shape, temps, "split", summary), roles = cell.pieces.flatMap((p) => p.roles);
      const onCut = new ShapeIndex<Set<number>>();
      for (const e of by.cutEdges) onCut.set(e, new Set());
      by.faces.forEach((f, k) => {
        for (const e of explore(f, "TopAbs_EDGE").map(keep)) {
          const beside = onCut.get(e);
          if (!beside) continue;
          // The same piece on both sides: the cut ends inside it.
          if (beside.has(by.pieces[k]!)) throw new KernelFailure("split", cut.refusal ?? "the cut ends inside the body", summary);
          beside.add(by.pieces[k]!);
          opened.push({ mid: edgeMid(e), role: `cut:${roles[by.from[k]!] ?? `face:${k}`}` });
        }
      });
      return [...new Set(by.pieces)].map((g) => {
        const own = by.faces.flatMap((_, k) => (by.pieces[k] === g ? [k] : []));
        return { shape: sheetShape(own.map((k) => by.faces[k]!)), roles: own.map((k) => roles[by.from[k]!] ?? `face:${k}`) };
      });
    };
    const farSide = (faces: readonly Occ[], cutter: Cutter, cut: SplitCut): boolean => {
      // No face of the piece lies along the cut: any point of it off the cut tells the side.
      let far: Vec3 | null = null, farBy = -1;
      for (const f of faces.slice(0, 50)) {
        const p = insidePoint(cast(f as never) as unknown as ReplicadFace), d = pointDistance(cutter.shape, p);
        if (d > farBy) (farBy = d), (far = p);
        if (farBy > size * 0.05) break;
      }
      if (!far || farBy < tol * 1e-2) throw new KernelFailure("split", cut.refusal ?? "the cut runs along the body's own faces", summary);
      return cutter.onFirst(far);
    };
    const size = bodySize(shape), tol = pickTolerance(size);
    cuts.forEach((cut, n) => {
      const cutter = splitCutter(cut, shape, temps, summary);
      let through = false;
      const next: SplitCell[] = [];
      for (const cell of cells) {
        const may = (side: "+" | "-") => !sides || sides.some((k) => k.startsWith(cell.key + side));
        if (sides && may("+") !== may("-")) {
          next.push({ ...cell, key: cell.key + (may("+") ? "+" : "-") });
          through = true;
          continue;
        }
        const first: SplitCell["pieces"][number][] = [], second: SplitCell["pieces"][number][] = [];
        if (!solid) for (const p of sheetsOf(cell, cutter, cut)) (farSide(facesOf(p.shape), cutter, cut) ? first : second).push(p);
        else {
          const sp = keep(new o.BRepAlgoAPI_Splitter());
          const args = keep(new o.NCollection_List_TopoDS_Shape()), tools = keep(new o.NCollection_List_TopoDS_Shape());
          for (const p of cell.pieces) args.Append(p.shape);
          tools.Append(cutter.shape);
          sp.SetArguments(args), sp.SetTools(tools);
          if (helical) (sp as unknown as { SetFuzzyValue(mm: number): void }).SetFuzzyValue(SCREW_FUZZY_MM);
          const range = new o.Message_ProgressRange();
          sp.Build(range);
          range.delete();
          if (!sp.IsDone()) throw new KernelFailure("split", "OCCT could not cut the body", summary);
          const result = keep(sp.Shape());
          const images = (f: Occ): Occ[] => {
            const items = listItems(keep(sp.Modified(f))).map(keep);
            return items.length ? items : [f];
          };
          const came = new ShapeIndex<string>(), along = new ShapeIndex<number>();
          for (const p of cell.pieces) facesOf(p.shape).forEach((f, k) => images(f).forEach((m) => came.set(m, p.roles[k]!)));
          cutter.faces.forEach((f, k) => images(f).forEach((m) => along.set(m, k)));
          const made = connected(result);
          for (const s of made) {
            let side: boolean | null = null;
            const once = new ShapeIndex<true>();
            const faces = facesOf(s);
            const roles = faces.map((f) => {
              const from = came.get(f);
              if (from !== undefined) return from;
              const at = along.get(f);
              if (at === undefined) throw new KernelFailure("split", "OCCT made a face neither the body nor the tool has", summary);
              // A face of the tool with the same piece on both sides ends inside it.
              if (once.get(f)) throw new KernelFailure("split", cut.refusal ?? "the cut ends inside the body", summary);
              once.set(f, true);
              const face = cast(f as never) as unknown as ReplicadFace, p = insidePoint(face);
              side ??= dot(tuple(face.normalAt([...p] as [number, number, number])), cutter.toFirst(at, p)) < 0;
              return cutter.role(at, p);
            });
            (side ?? farSide(faces, cutter, cut) ? first : second).push({ shape: s, roles });
          }
        }
        const [was, now] = [cell.pieces, [...first, ...second]].map((ps) => ps.reduce((sum, p) => sum + sizeOf(p.shape).size, 0)) as [number, number];
        if (!(Math.abs(was - now) <= SPLIT_SIZE * was)) throw new KernelFailure("split", "the kernel lost part of the body in the cut", `${summary}: ${was} before, ${now} after`);
        if (first.length) next.push({ key: `${cell.key}+`, pieces: first });
        if (second.length) next.push({ key: `${cell.key}-`, pieces: second });
        through ||= first.length > 0 && second.length > 0;
      }
      if (cut.refusal !== null && !through) throw new KernelFailure("split", cut.refusal, `${summary}: cut ${n + 1} leaves every piece on one side`);
      cells = next;
    });
    const all = cells.flatMap((c) => c.pieces.map((p) => ({ ...p, key: c.key })));
    const lumps: SplitLump[] = [];
    try {
      for (const p of all) {
        const s = cast(p.shape as never) as unknown as Shape3D;
        const lump = { body: { __brand: "Body", shape: s } as ReplicadBody as Body, faceRoles: p.roles, key: p.key };
        lumps.push({ ...lump, size: 0, center: [0, 0, 0] });
        lumps[lumps.length - 1] = { ...lump, ...sizeOf(p.shape) };
      }
    } catch (e) {
      for (const l of lumps) freeAfterFailure((l.body as ReplicadBody).shape);
      throw e;
    }
    const named = solid ? [] : [...opened.map((e) => ({ at: e.mid, role: e.role })), ...source.topology.edges.map((e) => ({ at: e.midpoint, role: e.role }))];
    return { had: start.length, lumps, edges: { named, within: tol } };
  });
}

/** Pieces of a split as one body with names of its own (GeometryKernel.joinLumps). */
function joinedLumps(lumps: readonly { readonly shape: Shape3D; readonly roles: readonly string[] }[], edges: SplitEdges, summary: string): { body: Body; topology: Topology } {
  if (!lumps.length) throw new KernelFailure("split", "an empty piece", summary);
  return withTemps((temps) => {
    // A copy, so the pieces share no face or edge with each other or the body they were cut from.
    const joined = cast(compoundOf(lumps.map((p) => p.shape.wrapped as unknown as Occ), temps) as never) as unknown as Shape3D;
    const made = copyOfShape(joined);
    try {
      if (!validShape(made)) throw new KernelFailure("split", "a piece is not a valid shape (the kernel could not resolve the cut)", summary);
      const faces = made.faces, roles = lumps.flatMap((p) => p.roles);
      temps.push(...(faces as unknown as Occ[]));
      if (faces.length !== roles.length) throw new KernelFailure("split", "the kernel lost a face of a piece", summary);
      const topology = solidCount(made.wrapped) > 0
        ? namedTopology(made, faces.map((f, index): RawFace => ({ index, role: roles[index]!, center: tuple(f.center), normal: tuple(f.normalAt()) })))
        : carriedTopology(made, faces.map((f, k) => ({ center: tuple(f.center), mid: tuple(f.pointOnSurface(0.5, 0.5)), role: roles[k]! })), edges.named.map((e) => ({ mid: e.at, role: e.role })), edges.within);
      return { body: { __brand: "Body", shape: made } as ReplicadBody as Body, topology };
    } catch (e) {
      freeAfterFailure(made);
      throw e;
    }
  });
}

/** Upstream's limit on an extension's distance. */
const MAX_EXTENSION_MM = 1_000_000;

interface Pick {
  readonly edge: Occ;
  readonly face: number;
  readonly role: string;
}

interface ExtendContext {
  readonly temps: Occ[];
  readonly tol: number;
  readonly summary: string;
  /** What an extension up to a tool stops at; null for a distance or the bounds. */
  readonly cutter: Occ | null;
  /** How far an extension goes before it is cut: the distance, or far enough to cross the tool. */
  readonly reach: number;
  readonly limit: ExtendLimit;
  readonly options: ExtendOptions;
  /** The whole body an extension stops at, when it is one. */
  readonly upToBody: ReplicadBody | null;
  /** The faces being extended: a face of the body an extension goes up to stops it only where its surface, extended,
   *  passes these by. */
  readonly bases: readonly Occ[];
}

/** Sewn faces as a surface body: one shell as it is, several a compound of shells. */
function sheetOf(sewn: Occ, temps: Occ[]): Shape3D {
  const o = occ();
  const shells = explore(sewn, "TopAbs_SHELL");
  temps.push(...shells);
  // A face sewing left on its own comes back loose, outside every shell (a body of two separate sheets, one of them
  // extended): it stays, a sheet of its own, as in closedShellsSolid.
  const loose: Occ[] = [];
  const ex = new o.TopExp_Explorer(sewn, o.TopAbs_ShapeEnum.TopAbs_FACE, o.TopAbs_ShapeEnum.TopAbs_SHELL);
  try {
    for (; ex.More(); ex.Next()) loose.push(ex.Current());
  } finally {
    ex.delete();
  }
  temps.push(...loose);
  if (!shells.length) return shellOf(loose);
  const pieces = [...shells];
  for (const f of loose) {
    const shell = shellOf([f]);
    temps.push(shell as unknown as Occ);
    pieces.push(shell.wrapped as unknown as Occ);
  }
  return cast(compoundOf(pieces, temps) as never) as unknown as Shape3D;
}

type Side = "u-" | "u+" | "v-" | "v+";

/** The face's parameter box (BRepTools UVBounds). */
function uvBox(face: Occ): { UMin: number; UMax: number; VMin: number; VMax: number } {
  const o = occ();
  const f = o.TopoDS.Face(face);
  try {
    return o.BRepTools.UVBounds(f, 0, 0, 0, 0) as unknown as { UMin: number; UMax: number; VMin: number; VMax: number };
  } finally {
    f.delete();
  }
}

/** Where along its face an edge lies in the face's parameters: its points' (u, v), a periodic u or v brought into the
 *  face's box. */
function edgeUV(face: Occ, edge: Occ, count = 9): [number, number][] {
  const f = cast(face as never) as unknown as ReplicadFace;
  const e = cast(edge as never) as unknown as ReplicadEdge;
  const o = occ();
  const asFace = o.TopoDS.Face(face);
  const surface = o.BRep_Tool.Surface(asFace);
  const box = uvBox(face);
  try {
    const wrap = (x: number, periodic: boolean, period: () => number, lo: number) => {
      if (!periodic) return x;
      const p = period();
      while (x < lo - 1e-7 * p) x += p;
      while (x > lo + p + 1e-7 * p) x -= p;
      return x;
    };
    const up = Boolean(surface.IsUPeriodic()), vp = Boolean(surface.IsVPeriodic());
    return Array.from({ length: count }, (_, i) => {
      const [u, v] = f.uvCoordinates([...tuple(e.pointAt(i / (count - 1)))] as [number, number, number]);
      return [wrap(u, up, () => Number(surface.UPeriod()), box.UMin), wrap(v, vp, () => Number(surface.VPeriod()), box.VMin)] as [number, number];
    });
  } finally {
    surface.delete(), asFace.delete();
  }
}

/** Which side of its face's parameter box an edge runs along, or null for a trimmed edge (one not along a parameter
 *  line at the box's side). */
function uvSide(face: Occ, edge: Occ): Side | null {
  const box = uvBox(face);
  const uv = edgeUV(face, edge);
  const eu = 1e-6 * Math.max(1, box.UMax - box.UMin), ev = 1e-6 * Math.max(1, box.VMax - box.VMin);
  // The whole side, end to end: an edge along part of it (a trapezoid's short side) is a trimmed edge, as upstream
  // reads it (surface_extend.rs); grown as a side it would grow the whole side.
  // A closed edge (a cylinder's rim) runs round the period, whose samples the box brings back to its start.
  const ce = cast(edge as never) as unknown as ReplicadEdge;
  const closed = dist(tuple(ce.pointAt(0)), tuple(ce.pointAt(1))) < 1e-6;
  free(ce);
  const spans = (w: number[], lo: number, hi: number, e: number) => closed || (Math.min(...w) - lo < e && hi - Math.max(...w) < e);
  const us = uv.map(([u]) => u), vs = uv.map(([, v]) => v);
  if (us.every((u) => Math.abs(u - box.UMin) < eu) && spans(vs, box.VMin, box.VMax, ev)) return "u-";
  if (us.every((u) => Math.abs(u - box.UMax) < eu) && spans(vs, box.VMin, box.VMax, ev)) return "u+";
  if (vs.every((v) => Math.abs(v - box.VMin) < ev) && spans(us, box.UMin, box.UMax, eu)) return "v-";
  if (vs.every((v) => Math.abs(v - box.VMax) < ev) && spans(us, box.UMin, box.UMax, eu)) return "v+";
  return null;
}

/** A face's surface type, read through OCCT's adaptor. */
function surfaceKind(face: Occ): "plane" | "free" | "analytic" {
  const o = occ();
  const f = o.TopoDS.Face(face);
  const adaptor = new o.BRepAdaptor_Surface(f, true);
  try {
    const type = adaptor.GetType();
    if (type === o.GeomAbs_SurfaceType.GeomAbs_Plane) return "plane";
    if (type === o.GeomAbs_SurfaceType.GeomAbs_BSplineSurface || type === o.GeomAbs_SurfaceType.GeomAbs_BezierSurface) return "free";
    return "analytic";
  } finally {
    adaptor.delete(), f.delete();
  }
}

/** Whether a face's surface could pass through itself when it is continued: a free-form one, or a free curve extruded or
 *  revolved. A plane, cylinder, cone, sphere or torus never does (upstream runs_back_through_nothing). */
function canTurnBack(face: Occ): boolean {
  return withTemps((temps) => {
    const o = occ(), f = o.TopoDS.Face(face), adaptor = new o.BRepAdaptor_Surface(f, true), type = adaptor.GetType(), t = o.GeomAbs_SurfaceType;
    temps.push(f, adaptor);
    return ![t.GeomAbs_Plane, t.GeomAbs_Cylinder, t.GeomAbs_Cone, t.GeomAbs_Sphere, t.GeomAbs_Torus].includes(type);
  });
}

const vec = (v: Occ): Vec3 => [Number(v.X()), Number(v.Y()), Number(v.Z())];

/** The surface's derivatives at (u, v): the point, the first and second along u and along v. */
function derivatives(surface: Occ, u: number, v: number): { p: Vec3; du: Vec3; dv: Vec3; duu: Vec3; dvv: Vec3 } {
  const r = surface.EvalD2(u, v) as unknown as { Point: Occ; D1U: Occ; D1V: Occ; D2U: Occ; D2V: Occ; D2UV: Occ };
  try {
    return { p: vec(r.Point), du: vec(r.D1U), dv: vec(r.D1V), duu: vec(r.D2U), dvv: vec(r.D2V) };
  } finally {
    for (const x of [r.Point, r.D1U, r.D1V, r.D2U, r.D2V, r.D2UV]) (x as unknown as { delete?: () => void }).delete?.();
  }
}

/** How far in the face's parameter to go along `side`'s outward direction for `length` mm across the surface, measured
 *  at the edge's middle: exact for the analytic surfaces OCCT parameterises by length or angle. */
function paramStep(surface: Occ, side: Side, u: number, v: number, length: number): number {
  const d = derivatives(surface, u, v);
  const speed = Math.hypot(...(side[0] === "u" ? d.du : d.dv));
  return length / Math.max(speed, 1e-12);
}

/** A face grown past its picked edges (natural, tangent or curvature): the face itself made bigger where its surface
 *  goes on (an analytic surface, or a free-form one inside its own bounds), else strips of their own continuing it. */
function extendFace(face: Occ, picks: readonly Pick[], mode: ExtendMode, ctx: ExtendContext): { face: Occ | null; strips: { face: Occ; role: string }[]; pieces: Occ[] | null } {
  const o = occ();
  const { temps, summary } = ctx;
  const kind = surfaceKind(face);
  const sides = picks.map((p) => uvSide(face, p.edge));
  if (sides.some((x) => x === null)) {
    if (kind === "plane") return { ...planarGrown(face, picks, ctx), pieces: [] };
    if ("bounds" in ctx.limit) throw new KernelFailure("extend", "not supported yet: taking a trimmed edge (one not along its surface's parameter lines) back to its surface's bounds", summary);
    throw new KernelFailure("extend", `not supported yet: extending a trimmed edge of a curved face (one not along its surface's parameter lines) in mode ${mode}; mode law builds a strip off any edge`, summary);
  }
  const asFace = o.TopoDS.Face(face);
  temps.push(asFace);
  const surface = o.BRep_Tool.Surface(asFace);
  temps.push(surface);
  const box = uvBox(face);
  const own = surface.Bounds(0, 0, 0, 0) as unknown as { U1: number; U2: number; V1: number; V2: number };
  const grow = { "u-": 0, "u+": 0, "v-": 0, "v+": 0 } as Record<Side, number>;
  const strips: { face: Occ; role: string }[] = [];
  const growing = mode === "natural" || kind === "plane";
  for (const [i, pk] of picks.entries()) {
    const side = sides[i]!;
    const uv = edgeUV(face, pk.edge, 3)[1]!;
    if ("bounds" in ctx.limit) {
      if (kind !== "free") throw new KernelFailure("extend", "the edge lies at its surface's bounds already (an analytic surface's bounds are its face's span)", summary);
      const to = { "u-": own.U1, "u+": own.U2, "v-": own.V1, "v+": own.V2 }[side];
      const at = { "u-": box.UMin, "u+": box.UMax, "v-": box.VMin, "v+": box.VMax }[side];
      if (Math.abs(to - at) < 1e-9) throw new KernelFailure("extend", "the edge lies at its surface's bounds already", summary);
      grow[side] = Math.abs(to - at);
      continue;
    }
    if (growing) {
      let step = paramStep(surface, side, uv[0], uv[1], ctx.reach);
      const periodic = side[0] === "u" ? Boolean(surface.IsUPeriodic()) : Boolean(surface.IsVPeriodic());
      if (periodic) {
        const period = Number(side[0] === "u" ? surface.UPeriod() : surface.VPeriod());
        const span = side[0] === "u" ? box.UMax - box.UMin : box.VMax - box.VMin;
        const room = period - span - grow[otherSide(side)];
        if ("distance" in ctx.limit && step >= room) throw new KernelFailure("extend", `cannot be extended ${ctx.reach} mm: the surface would run round onto itself`, summary);
        step = Math.min(step, room * (1 - 1e-6));
      } else if (kind === "free") {
        const bound = { "u-": own.U1, "u+": own.U2, "v-": own.V1, "v+": own.V2 }[side];
        const at = { "u-": box.UMin, "u+": box.UMax, "v-": box.VMin, "v+": box.VMax }[side];
        if (step > Math.abs(bound - at) + 1e-12) {
          // Past a free-form surface's own bounds: its end span continued as a strip of its own.
          strips.push({ face: taylorStrip(face, surface, pk, side, 3, ctx), role: `extend:${pk.role}` });
          continue;
        }
      }
      grow[side] = Math.max(grow[side], step);
    } else strips.push({ face: taylorStrip(face, surface, pk, side, mode === "tangent" ? 1 : 2, ctx), role: `extend:${pk.role}` });
  }
  if (!Object.values(grow).some((x) => x > 0)) return { face: null, strips, pieces: [] };
  const grown = grownFace(face, surface, box, grow, ctx);
  const pieces = "distance" in ctx.limit && canTurnBack(face) ? partsBeyond(surface, box, grow, ctx) : [];
  return { pieces, face: ctx.cutter ? keptPieceWith(grown, ctx, insidePoint(cast(face as never) as unknown as ReplicadFace), picks) : grown, strips };
}

/** The parts of a surface between a face's box and that box grown by `grow`, each drawn through points of it (OCCT meets
 *  no face with a surface past the end of the curve it was extruded from), or null when one cannot be drawn. */
function partsBeyond(surface: Occ, box: { UMin: number; UMax: number; VMin: number; VMax: number }, grow: Record<Side, number>, ctx: ExtendContext): Occ[] | null {
  const [u1, u2, v1, v2] = [box.UMin - grow["u-"], box.UMax + grow["u+"], box.VMin - grow["v-"], box.VMax + grow["v+"]];
  const spans = ([[u1, box.UMin, v1, v2], [box.UMax, u2, v1, v2], [u1, u2, v1, box.VMin], [u1, u2, box.VMax, v2]] as const).filter(([a, b, c, d]) => b - a > 1e-9 && d - c > 1e-9);
  const at = (k: number, lo: number, hi: number) => lo + ((hi - lo) * k) / 16;
  return readOr(null, () => spans.map(([a, b, c, d]) => gridFace(Array.from({ length: 17 }, (_, i) => Array.from({ length: 17 }, (_, j) => derivatives(surface, at(i, a, b), at(j, c, d)).p)), ctx)));
}

/** What a check that must not end the work reads, or `otherwise` where OCCT refuses it (a trap still ends it). */
function readOr<T>(otherwise: T, read: () => T): T {
  try {
    return read();
  } catch (e) {
    if (e instanceof WebAssembly.RuntimeError) throw e;
    return otherwise;
  }
}

/** The cosine of the least angle between two faces that cross (upstream CROSSING_COS, 1°): nearer parallel they touch, as
 *  a continuation does along the edge it leaves. */
const CROSSING_COS = Math.cos(Math.PI / 180);

/** Whether an extension runs through the body it extends: back through a face it extends ("own", upstream
 *  runs_back_through_nothing, #34728, #35483, #35135), through another face ("other"), or in a way that could not be
 *  read ("unread"). `was` are the body's faces before, `now` after, `strips` the new faces beside them, `grew` each
 *  extended face with the parts that continue it. */
function extensionMeets(was: readonly Occ[], now: readonly Occ[], grew: readonly { k: number; pieces: readonly Occ[] | null }[], strips: readonly Occ[], tol: number): "own" | "unread" | "other" | undefined {
  let unread = grew.some((g) => !g.pieces);
  for (const { k, pieces } of grew)
    for (const piece of pieces ?? []) {
      const found = readOr(null, () => facesCross(piece, was[k]!, tol));
      if (found) return "own";
      if (found === null) unread = true;
    }
  if (unread) return "unread";
  // The extended faces as they are now, and the strips, against every other face, past what they were.
  for (const { k, pieces } of grew)
    for (const [j, f] of now.entries()) {
      if (j === k) continue;
      const parts = [...(now[k] === was[k] ? [] : [now[k]!]), ...(pieces ?? []).filter((p) => strips.includes(p))];
      if (parts.some((p) => readOr(null, () => facesCross(p, f, tol, [was[k]!, was[j]!])))) return "other";
    }
  return undefined;
}

/** Whether two faces pass through each other: some point of the curves where they meet lies on both, clear of every edge
 *  of `b` (and with `past`, of `a`, and off the first of `past` or the second), with their normals there more than 1°
 *  apart. Null when OCCT cannot tell where they meet. */
function facesCross(a: Occ, b: Occ, tol: number, past?: readonly [Occ, Occ]): boolean | null {
  if (boxesApart(a, b, tol)) return false;
  return withTemps((temps) => {
    const o = occ();
    const section = new (o as unknown as { BRepAlgoAPI_Section: new (...args: unknown[]) => Occ }).BRepAlgoAPI_Section(a, b, true);
    temps.push(section);
    if (!section.IsDone()) return null;
    const lines = section.Shape();
    temps.push(lines);
    const met = explore(lines, "TopAbs_EDGE");
    temps.push(...met);
    const edges = [b, ...(past ? [a] : [])].map((f) => ({ edges: uniqueEdges(f, temps), clear: Math.max(100 * tol, 1e-3 * middleExtent(f)) }));
    for (const line of met) {
      const e = cast(line as never) as unknown as ReplicadEdge;
      let points: Vec3[];
      try {
        points = Array.from({ length: 7 }, (_, k) => tuple(e.pointAt((k + 1) / 8)));
      } finally {
        free(e);
      }
      for (const p of points) {
        if (edges.some(({ edges, clear }) => edges.some((x) => pointDistance(x, p) <= clear))) continue;
        // What met before the extension is not its doing.
        if (past && past.every((f) => pointDistance(f, p) <= 100 * tol)) continue;
        const n = normalWithin(a, p, temps), m = normalWithin(b, p, temps);
        if (n && m && Math.abs(dot(n, m)) < CROSSING_COS) return true;
      }
    }
    return false;
  });
}

/** The middle one of the three sides of a shape's bounding box: how wide a face is, however flat. */
function middleExtent(shape: Occ): number {
  const s = cast(shape as never) as unknown as Shape3D;
  try {
    const box = s.boundingBox;
    try {
      const [lo, hi] = box.bounds;
      return [0, 1, 2].map((k) => hi[k]! - lo[k]!).sort((x, y) => x - y)[1]!;
    } finally {
      box.delete();
    }
  } finally {
    free(s);
  }
}

/** A face's unit normal at the point of its own span nearest `p`: the surface may pass through `p` again outside it. */
function normalWithin(face: Occ, p: Vec3, temps: Occ[]): Vec3 | null {
  const o = occ();
  const asFace = o.TopoDS.Face(face), box = uvBox(face);
  temps.push(asFace);
  const surface = o.BRep_Tool.Surface(asFace), at = new o.gp_Pnt(p[0], p[1], p[2]);
  temps.push(surface, at);
  const foot = new o.GeomAPI_ProjectPointOnSurf(at, surface, box.UMin, box.UMax, box.VMin, box.VMax);
  temps.push(foot);
  if (!(Number(foot.NbPoints()) > 0)) return null;
  const { U, V } = foot.LowerDistanceParameters(0, 0) as unknown as { U: number; V: number };
  const d = derivatives(surface, Number(U), Number(V)), n = cross(d.du, d.dv);
  return Math.hypot(...n) > 0 ? unit(n) : null;
}

function otherSide(side: Side): Side {
  return ({ "u-": "u+", "u+": "u-", "v-": "v+", "v+": "v-" } as const)[side];
}

/** The face's own surface over a box `grow` bigger on each side: the face remade over the bigger box when its boundary is
 *  the box's (four sides, no hole), else the face with a strip of the same surface added on each growing side and the
 *  two merged into one face (OCCT ShapeUpgrade_UnifySameDomain). */
function grownFace(face: Occ, surface: Occ, box: { UMin: number; UMax: number; VMin: number; VMax: number }, grow: Record<Side, number>, ctx: ExtendContext): Occ {
  const o = occ();
  const { temps, summary } = ctx;
  const orient = face.Orientation();
  const wires = explore(face, "TopAbs_WIRE");
  temps.push(...wires);
  const edges = uniqueEdges(face, temps);
  const boxed = wires.length === 1 && edges.every((e) => uvSide(face, e) !== null);
  const make = (u1: number, u2: number, v1: number, v2: number): Occ => {
    const mk = new o.BRepBuilderAPI_MakeFace(surface, u1, u2, v1, v2, 1e-7);
    temps.push(mk);
    if (!mk.IsDone()) throw new KernelFailure("extend", "OCCT could not continue the surface", summary);
    const f = mk.Face();
    temps.push(f);
    const oriented = f.Oriented(orient);
    temps.push(oriented);
    return oriented;
  };
  const u1 = box.UMin - grow["u-"], u2 = box.UMax + grow["u+"], v1 = box.VMin - grow["v-"], v2 = box.VMax + grow["v+"];
  if (boxed) return make(u1, u2, v1, v2);
  const parts: Occ[] = [face];
  if (grow["u-"]) parts.push(make(u1, box.UMin, box.VMin, box.VMax));
  if (grow["u+"]) parts.push(make(box.UMax, u2, box.VMin, box.VMax));
  if (grow["v-"]) parts.push(make(box.UMin, box.UMax, v1, box.VMin));
  if (grow["v+"]) parts.push(make(box.UMin, box.UMax, box.VMax, v2));
  return mergedFaces(parts, ctx);
}

/** Faces of one surface sewn and merged into one face. */
function mergedFaces(parts: readonly Occ[], ctx: ExtendContext): Occ {
  const o = occ();
  const { temps, summary } = ctx;
  const sew = new o.BRepBuilderAPI_Sewing(Math.max(ctx.tol * 0.1, 1e-6), true, true, true, false);
  temps.push(sew);
  for (const p of parts) sew.Add(p);
  const range = new o.Message_ProgressRange();
  sew.Perform(range);
  range.delete();
  const sewn = sew.SewedShape();
  temps.push(sewn);
  const unify = new o.ShapeUpgrade_UnifySameDomain(sewn, true, true, false);
  temps.push(unify);
  unify.Build();
  const merged = unify.Shape();
  temps.push(merged);
  const faces = explore(merged, "TopAbs_FACE");
  temps.push(...faces);
  if (faces.length !== 1) throw new KernelFailure("extend", `the extension did not merge with its face (${faces.length} faces)`, summary);
  return faces[0]!;
}

/** The piece of `grown` (cut by the tool an extension goes up to) that holds `inside`; refused when the tool does not cut
 *  it. Up to a whole body that stops only part of the extension, the extension stops on the surface of the body's face
 *  it meets first, extended (upstream #31077). */
function keptPieceWith(grown: Occ, ctx: ExtendContext, inside: Vec3, picks: readonly Pick[]): Occ {
  const { temps, summary, tol } = ctx;
  const never = () => new KernelFailure("extend", "the extension never meets what it goes up to", summary);
  const cutOnce = (cutter: Occ): Occ | null => {
    const cut = splitBy(grown, cutter, temps, "extend", summary);
    if (cut.faces.length < 2) return null;
    const k = nearestFace(cut.faces, inside, tol);
    if (k < 0) throw new KernelFailure("extend", "the extension lost its face where it was cut", summary);
    const piece = cut.faces.filter((_, j) => cut.pieces[j] === cut.pieces[k]);
    return piece.length === 1 ? piece[0]! : mergedFaces(piece, ctx);
  };
  const first = cutOnce(ctx.cutter!);
  if (!ctx.upToBody) {
    if (!first) throw never();
    return first;
  }
  // Does the body stop all of it? The kept piece reaches no farther than the body where it does.
  if (first && Math.max(...picks.map((p) => maxDistanceFrom(first, edgeMid(p.edge)))) < ctx.reach * 0.75) return first;
  // It stops part of it, or only slits it: the face of the body the extension meets first (nearest the picked edges)
  // stops it, its surface extended.
  const targetFaces = explore(ctx.upToBody.shape.wrapped as unknown as Occ, "TopAbs_FACE");
  temps.push(...targetFaces);
  // A face whose surface, extended, cuts the surface itself (a side the extension runs along) is left out (upstream
  // stopping_faces).
  const met = targetFaces
    .map((f, k) => ({ k, touches: shapeDistance(f, grown) <= tol, d: Math.min(...picks.map((p) => shapeDistance(f, p.edge))) }))
    .filter((x) => x.touches)
    .sort((a, b) => a.d - b.d);
  if (!met.length) throw never();
  for (const { k } of met) {
    const surface = extendedFace(ctx.upToBody, k, ctx.reach, temps, summary, "extend");
    if (ctx.bases.some((b) => shapeDistance(surface, b) <= tol)) continue;
    const piece = cutOnce(surface);
    if (piece) return piece;
  }
  throw new KernelFailure("extend", `the surface of each face of the body it extends up to that the extension meets first, extended, cuts the surface itself: extend up to a face that passes it by instead`, summary);
}

/** The greatest distance from `p` to a face's corners and edge middles: how far the face reaches from it. */
function maxDistanceFrom(face: Occ, p: Vec3): number {
  let far = 0;
  for (const e of explore(face, "TopAbs_EDGE")) {
    const x = cast(e as never) as unknown as ReplicadEdge;
    for (const t of [0, 0.5, 1]) far = Math.max(far, dist(tuple(x.pointAt(t)), p));
    e.delete();
  }
  return far;
}

/** The face's normal at `p` (turned with the face). */
function normalOf(face: Occ, p: Vec3): Vec3 {
  const f = cast(face as never) as unknown as ReplicadFace;
  const n = f.normalAt([...p] as [number, number, number]);
  try {
    return unit(tuple(n));
  } finally {
    free(n);
  }
}

/** `strip` turned, where need be, to face the way `face` faces at `p` (a point of both), or along `way`. */
function facingWith(strip: Occ, face: Occ, p: Vec3, temps: Occ[], way: Vec3 = normalOf(face, p)): Occ {
  if (dot(normalOf(strip, p), way) >= 0) return strip;
  const turned = strip.Reversed();
  temps.push(turned);
  return turned;
}

/** A B-spline face through a grid of points (rows across the strip, columns along it), OCCT's cubic interpolation. */
function gridFace(rows: readonly (readonly Vec3[])[], ctx: ExtendContext): Occ {
  const o = occ();
  const { temps, summary } = ctx;
  const grid = new o.NCollection_Array2_gp_Pnt(1, rows.length, 1, rows[0]!.length);
  temps.push(grid);
  rows.forEach((row, i) => row.forEach((p, j) => {
    const pnt = new o.gp_Pnt(p[0], p[1], p[2]);
    grid.SetValue(i + 1, j + 1, pnt);
    pnt.delete();
  }));
  const fit = new o.GeomAPI_PointsToBSplineSurface();
  temps.push(fit);
  fit.Interpolate(grid, false);
  if (!fit.IsDone()) throw new KernelFailure("extend", "OCCT could not fit the extension's surface", summary);
  const surface = fit.Surface();
  temps.push(surface);
  const mk = new o.BRepBuilderAPI_MakeFace(surface, 1e-7);
  temps.push(mk);
  if (!mk.IsDone()) throw new KernelFailure("extend", "OCCT could not make the extension's face", summary);
  const face = mk.Face();
  temps.push(face);
  return face;
}

/** The flat face from the segment `a`–`b` out along `d` by the extension's reach. */
function quadFace(a: Vec3, b: Vec3, d: Vec3, ctx: ExtendContext): Occ {
  const t = (p: Vec3) => [...p] as [number, number, number];
  const c = add(b, d, ctx.reach), e = add(a, d, ctx.reach);
  const sides = [makeLine(t(a), t(b)), makeLine(t(b), t(c)), makeLine(t(c), t(e)), makeLine(t(e), t(a))];
  const wire = assembleWire(sides);
  const face = makeFace(wire);
  wire.delete();
  for (const x of sides) x.delete();
  // The wrapper goes into temps: its delete also stops replicad's collector deleting the face again.
  ctx.temps.push(face as unknown as Occ);
  return face.wrapped as unknown as Occ;
}

/** The parameter step whose run across the surface, along `d1 + h d2` from the edge, is `length` mm. */
function stepForLength(d1: Vec3, d2: Vec3, length: number): number {
  const run = (h: number): number => {
    const n = 64;
    let sum = 0;
    for (let i = 0; i <= n; i++) {
      const x = (h * i) / n, w = i === 0 || i === n ? 1 : i % 2 ? 4 : 2;
      sum += w * Math.hypot(d1[0] + x * d2[0], d1[1] + x * d2[1], d1[2] + x * d2[2]);
    }
    return (sum * h) / (3 * n);
  };
  let hi = length / Math.max(Math.hypot(...d1), 1e-12);
  while (run(hi) < length) hi *= 2;
  let lo = 0;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (run(mid) < length) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The face's surface continued past an edge along a side of its parameter box as a strip of its own: each point of
 *  the edge carried on along the surface's parameter line by its Taylor series to `order` (1 the tangent, G1; 2 the
 *  curvature too, G2), so far that the run across the strip's middle is the extension's length. */
function taylorStrip(face: Occ, surface: Occ, pk: Pick, side: Side, order: number, ctx: ExtendContext): Occ {
  const across = side[0] === "u";
  const sign = side[1] === "-" ? -1 : 1;
  const box = uvBox(face);
  const fixed = { "u-": box.UMin, "u+": box.UMax, "v-": box.VMin, "v+": box.VMax }[side];
  const along = edgeUV(face, pk.edge, 17).map(([u, v]) => (across ? v : u)).sort((a, b) => a - b);
  const columns = 17;
  // A closed edge (a cylinder's rim) runs the face's whole box: its first and last samples are one point and one
  // parameter, so the samples' extremes would leave out the last of the 16 spans between them.
  const e = cast(pk.edge as never) as unknown as ReplicadEdge;
  const closedEdge = dist(tuple(e.pointAt(0)), tuple(e.pointAt(1))) <= ctx.tol;
  free(e);
  const [lo, hi] = closedEdge ? (across ? [box.VMin, box.VMax] : [box.UMin, box.UMax]) : [along[0]!, along[along.length - 1]!];
  const at = (w: number) => (across ? derivatives(surface, fixed, w) : derivatives(surface, w, fixed));
  const mid = at((lo + hi) / 2);
  const first = (d: ReturnType<typeof derivatives>): Vec3 => scale3(across ? d.du : d.dv, sign);
  const second = (d: ReturnType<typeof derivatives>): Vec3 => (order >= 2 ? (across ? d.duu : d.dvv) : [0, 0, 0]);
  const h = stepForLength(first(mid), second(mid), ctx.reach);
  const rowsAt = [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1];
  const ds = Array.from({ length: columns }, (_, j) => at(lo + ((hi - lo) * j) / (columns - 1)));
  const rows = rowsAt.map((t) => ds.map((d) => add(add(d.p, first(d), t * h), second(d), (t * h) ** 2 / 2)));
  const strip = facingWith(gridFace(rows, ctx), face, mid.p, ctx.temps);
  if (!ctx.cutter) return strip;
  const near = add(add(mid.p, first(mid), h * 1e-3), second(mid), (h * 1e-3) ** 2 / 2);
  return keptPieceWith(strip, ctx, near, [pk]);
}

/** A ruled strip off an edge (upstream law extension): each point of the edge carried straight on, square to the edge,
 *  at `angle` to the face's tangent plane (positive toward the side its normal points to; ±90°: square to the face),
 *  `reach` far. */
function lawStrip(face: Occ, edge: Occ, ctx: ExtendContext): Occ {
  const e = cast(edge as never) as unknown as ReplicadEdge;
  const count = 17;
  const points = Array.from({ length: count }, (_, i) => tuple(e.pointAt(i / (count - 1))));
  const tangents = Array.from({ length: count }, (_, i) => {
    const t = e.tangentAt(i / (count - 1));
    try {
      return unit(tuple(t));
    } finally {
      free(t);
    }
  });
  const normals = points.map((p) => normalOf(face, p));
  const m = Math.floor(count / 2);
  // Which way is out: a step off the edge's middle that stays on the face (off it by no more than the surface bends)
  // points in.
  const side = unit(cross(normals[m]!, tangents[m]!));
  const step = ctx.tol * 50;
  const out = pointDistance(face, add(points[m]!, side, step)) < step / 2 ? -1 : 1;
  const [ca, sa] = [Math.cos(ctx.options.angle), Math.sin(ctx.options.angle)];
  const dirs = points.map((_, i) => unit(add(scale3(unit(cross(normals[i]!, tangents[i]!)), out * ca), normals[i]!, sa)));
  // Off a straight edge of a plane the strip is a plane too: built flat it measures exactly.
  const straight = surfaceKind(face) === "plane" && tangents.every((t) => dot(t, tangents[0]!) > 1 - 1e-12) && points.every((p) => Math.hypot(...cross(sub(p, points[0]!), tangents[0]!)) <= ctx.tol * 1e-3);
  const rows = [0, 1 / 3, 2 / 3, 1].map((t) => points.map((p, i) => add(p, dirs[i]!, t * ctx.reach)));
  // The face's normal turned with the strip: at ±90° the strip stands square to it, and only the turned one says which
  // way the strip faces.
  const way = add(scale3(normals[m]!, ca), side, -out * sa);
  const strip = facingWith(straight ? quadFace(points[0]!, points[count - 1]!, dirs[0]!, ctx) : gridFace(rows, ctx), face, points[m]!, ctx.temps, way);
  if (!ctx.cutter) return strip;
  return keptPieceWith(strip, ctx, add(points[m]!, dirs[m]!, ctx.reach * 1e-3), [{ edge, face: -1, role: "" }]);
}

/** A planar face grown past trimmed edges: with `neighbours` and straight edges all round, the picked edges moved out
 *  and the edges beside them lengthened (or shortened) to meet them, the face remade on the new outline with its holes;
 *  otherwise a strip with sides square to each picked edge, merged into the face. */
function planarGrown(face: Occ, picks: readonly Pick[], ctx: ExtendContext): { face: Occ | null; strips: { face: Occ; role: string }[] } {
  const o = occ();
  const { temps, summary, tol } = ctx;
  if ("bounds" in ctx.limit) throw new KernelFailure("extend", "a plane has no bounds of its own to go back to: give a distance", summary);
  const f = cast(face as never) as unknown as ReplicadFace;
  const n = unit(tuple(f.normalAt()));
  const outerWire = o.BRepTools.OuterWire(o.TopoDS.Face(face));
  temps.push(outerWire);
  const loopEdges = explore(outerWire, "TopAbs_EDGE");
  temps.push(...loopEdges);
  const lines = loopEdges.map((x) => cast(x as never) as unknown as ReplicadEdge);
  const straight = lines.every((x) => x.geomType === "LINE");
  const pickedIndex = picks.map((p) => loopEdges.findIndex((x) => x.IsSame(p.edge)));
  const outward = (a: Vec3, b: Vec3): Vec3 => {
    const d = unit(sub(b, a)), c = unit(cross(d, n));
    const m: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    return pointDistance(face, add(m, c, tol * 50)) < tol ? scale3(c, -1) : c;
  };
  if (ctx.options.neighbours && straight && pickedIndex.every((k) => k >= 0)) {
    // The loop's corners in order round it.
    const ends = lines.map((x) => [tuple(x.startPoint), tuple(x.endPoint)] as [Vec3, Vec3]);
    const order = closedLoop(ends);
    if (!order) throw new KernelFailure("extend", "the face's outline is not one closed loop", summary);
    const corners: Vec3[] = [];
    let at = dist(ends[order[0]!]![0], ends[order[order.length - 1]!]![0]) < 1e-4 || dist(ends[order[0]!]![0], ends[order[order.length - 1]!]![1]) < 1e-4 ? ends[order[0]!]![0] : ends[order[0]!]![1];
    for (const k of order) {
      corners.push(at);
      at = dist(ends[k]![0], at) < 1e-4 ? ends[k]![1] : ends[k]![0];
    }
    const count = order.length;
    const shifted = order.map((k, i) => {
      const a = corners[i]!, b = corners[(i + 1) % count]!;
      const move = pickedIndex.includes(k) ? ctx.reach : 0;
      const off = scale3(outward(a, b), move);
      return { a: add(a, off, 1), d: unit(sub(b, a)) };
    });
    const meet = (p: { a: Vec3; d: Vec3 }, q: { a: Vec3; d: Vec3 }): Vec3 => {
      // p.a + s p.d = q.a + t q.d, in the plane.
      const c = cross(p.d, q.d);
      const cc = dot(c, c);
      if (cc < 1e-18) return q.a;
      const s = dot(cross(sub(q.a, p.a), q.d), c) / cc;
      return add(p.a, p.d, s);
    };
    const outline = shifted.map((line, i) => meet(shifted[(i + count - 1) % count]!, line));
    const wire = assembleWire(outline.map((p, i) => makeLine([...p] as [number, number, number], [...outline[(i + 1) % count]!] as [number, number, number])));
    temps.push(wire as unknown as Occ);
    const mk = new o.BRepBuilderAPI_MakeFace(wire.wrapped, true);
    temps.push(mk);
    for (const w of explore(face, "TopAbs_WIRE")) {
      temps.push(w);
      if (!w.IsSame(outerWire)) mk.Add(o.TopoDS.Wire(w));
    }
    if (!mk.IsDone()) throw new KernelFailure("extend", "OCCT could not make the grown face", summary);
    const made = mk.Face();
    temps.push(made);
    const inside = insidePoint(f);
    let grown = facingWith(made, face, inside, temps);
    if (ctx.cutter) grown = keptPieceWith(grown, ctx, inside, picks);
    return { face: grown, strips: [] };
  }
  // Sides square to each picked edge: a rectangle off a straight edge (merged into the face), a law strip off a curve.
  const parts: Occ[] = [face];
  const strips: { face: Occ; role: string }[] = [];
  for (const pk of picks) {
    const x = cast(pk.edge as never) as unknown as ReplicadEdge;
    if (x.geomType !== "LINE") {
      strips.push({ face: lawStrip(face, pk.edge, { ...ctx, options: { ...ctx.options, angle: 0 } }), role: `extend:${pk.role}` });
      continue;
    }
    const a = tuple(x.startPoint), b = tuple(x.endPoint);
    const off = scale3(outward(a, b), ctx.reach);
    const wire = assembleWire([makeLine([...a] as never, [...b] as never), makeLine([...b] as never, [...add(b, off, 1)] as never), makeLine([...add(b, off, 1)] as never, [...add(a, off, 1)] as never), makeLine([...add(a, off, 1)] as never, [...a] as never)]);
    temps.push(wire as unknown as Occ);
    const mk = new o.BRepBuilderAPI_MakeFace(wire.wrapped, true);
    temps.push(mk);
    const rect = mk.Face();
    temps.push(rect);
    let piece = facingWith(rect, face, add(a, off, 0.5), temps);
    if (ctx.cutter) piece = keptPieceWith(piece, ctx, add(add(a, sub(b, a), 0.5), unit(off), tol * 10), [pk]);
    parts.push(piece);
  }
  return { face: parts.length > 1 ? mergedFaces(parts, ctx) : null, strips };
}

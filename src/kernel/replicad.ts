// ReplicadKernel: the GeometryKernel seam over replicad / OCCT (WASM). This is the only file that
// imports replicad. Kernel exceptions (WebAssembly.Exception from OCCT) are caught here and turned
// into KernelFailure with the OCCT message; the instance stays usable afterwards (measured in the
// pilot: a 50 mm fillet on a 10 mm box throws StdFail_NotDone and the next build succeeds). A
// WebAssembly trap is different: it latches the adapter, and every later build is refused.

import opencascade from "replicad-opencascadejs";
import {
  Edge,
  getOC,
  assembleWire,
  basicFaceExtrusion,
  EdgeFinder,
  makeCircle,
  makeFace,
  makeLine,
  makeThreePointArc,
  measureArea,
  measureShapeVolumeProperties,
  setOC,
  Vector,
  type Shape3D,
} from "replicad";
import {
  KernelFailure,
  MIN_LENGTH_MM,
  type Body,
  type BodyMesh,
  type EdgeInfo,
  type Extent,
  type FaceInfo,
  type Frame,
  type GeometryKernel,
  type Measures,
  type Profile,
  type ProfileLoop,
  type ProfileSegment,
  type Topology,
  type Vec2,
  type Vec3,
} from "./types.js";

interface ReplicadBody extends Body {
  readonly shape: Shape3D;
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
      const instance = await (options ? opencascade(options as never) : opencascade());
      setOC(instance);
      oc = instance as typeof oc;
    })();
  }
  await ocReady;
  return new ReplicadKernel();
}

function add(a: Vec3, b: Vec3, s = 1): Vec3 {
  return [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]];
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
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
    const w = s.weights?.[k] ?? pts.map(() => 1);
    for (let i = k ? 1 : 0; i <= 16; i++) {
      const t = i / 16;
      let v = pts.map((p, j) => [p[0] * w[j]!, p[1] * w[j]!, w[j]!]);
      while (v.length > 1) v = v.slice(1).map((b, j) => b.map((x, c) => v[j]![c]! * (1 - t) + x * t));
      out.push([v[0]![0]! / v[0]![2]!, v[0]![1]! / v[0]![2]!]);
    }
  });
  return out;
}

/** The length of a segment's curve (a free-form one's polyline). */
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
  let detail = e instanceof Error ? e.message : String(e);
  try {
    const msg = oc?.getExceptionMessage?.(e);
    if (Array.isArray(msg)) detail = msg.map(String).join(": ");
  } catch {
    /* not an OCCT exception */
  }
  return new KernelFailure(operation, detail, input);
}

/** A free-form segment as one OCCT edge: its Bézier pieces as one B-spline whose interior knots have the degree's
 *  multiplicity (exactly the pieces, joined end to end; rational with weights), so the curve grows one wall. Its first
 *  and last poles are `from` and `to`, where the wire's neighbours meet it. */
function bezierEdge(s: ProfileSegment & { kind: "bezier" }, world: (p: Vec2) => [number, number, number], from: Vec2, to: Vec2): Edge {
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

/** Whether a body has a face that is not a plane, cylinder, cone, sphere or torus (a spline's wall). */
function freeForm(shape: Shape3D): boolean {
  return shape.faces.some((f) => !["PLANE", "CYLINDRE", "CONE", "SPHERE", "TORUS"].includes(f.geomType));
}

/** Volume and centre of mass. OCCT's fixed-order Gauss integration is off by about 1e-5 of the volume over a spline's
 *  wall; a body with a free-form face is integrated by Gauss–Kronrod span by span instead (VolumePropertiesGK, exact to
 *  rounding on a spline's extrusion, measured 2026-11-18). Its surface area keeps the fixed-order integration: OCCT's
 *  adaptive SurfaceProperties wanders by 1e-3 over the same wall, and it has no Gauss–Kronrod surface variant. */
function volumeProperties(shape: Shape3D): { volume: number; centerOfMass: Vec3 } {
  if (!freeForm(shape)) {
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

/** The OCCT property classes volumeProperties uses (replicad wraps only the fixed-order ones). */
interface OcProps {
  GProp_GProps: new () => { Mass(): number; CentreOfMass(): { X(): number; Y(): number; Z(): number; delete(): void }; delete(): void };
  BRepGProp: {
    VolumePropertiesGK(s: unknown, p: unknown, eps: number, onlyClosed: boolean, isUseSpan: boolean, cgFlag: boolean, iFlag: boolean, skipShared: boolean): number;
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
    // Distance along the normal to start from, and the length to extrude: the plane carries the offset.
    let start = 0;
    let length = extent.distance;
    // A symmetric extent is the total thickness, split evenly about the plane (upstream's total_distance).
    if (extent.type === "symmetric") start = -extent.distance / 2, length = extent.distance;
    else if (extent.direction === "negative") start = -extent.distance;
    if (!(length >= MIN_LENGTH_MM)) throw new KernelFailure("extrude", `extent must be at least ${MIN_LENGTH_MM} mm`, JSON.stringify(extent));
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
      const toward = new Vector([frame.normal[0] * length, frame.normal[1] * length, frame.normal[2] * length]);
      let solid: Shape3D | null = null;
      for (const p of profiles) {
        const piece = basicFaceExtrusion(makeFace(wire(p.outer), p.holes.map((h) => wire(h, true))), toward) as unknown as Shape3D;
        solid = solid ? (solid.fuse(piece) as Shape3D) : piece;
      }
      shape = solid!;
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("extrude", e, `${summary}, extent ${JSON.stringify(extent)}`);
    }
    const body: ReplicadBody = { __brand: "Body", shape };
    let topology: Topology;
    try {
      topology = this.extrudeTopology(shape, segments, frame, origin);
    } catch (e) {
      throw explain("extrude", e, `topology of ${summary}`);
    }
    // A profile below OCCT's tolerance collapses: a wall missing, or fewer faces than walls + caps for one simple profile.
    const roles = new Set(topology.faces.map((f) => f.role.replace(/#\d+$/, "")));
    const missing = segments.find((s) => !roles.has(`side:${s.curveId}`));
    const simple = profiles.length === 1 && !profiles[0]!.holes.length;
    if ((simple && topology.faces.length !== segments.length + 2) || (simple && missing)) {
      throw new KernelFailure("extrude", `the extrusion has faces [${topology.faces.map((f) => f.role).join(", ")}], not ${segments.length} walls and two caps (a profile side below tolerance?)`, `${segments.length}-curve profile`);
    }
    return { body, topology };
  }

  /** Roles: `top` is the cap whose outward normal is +frame.normal, `bottom` the cap facing -frame.normal,
   *  `side:<curveId>` the wall grown from that profile curve (the curve a point on the face lies over). Edges:
   *  `<roleA>|<roleB>` of the two faces that share them, roles sorted. A role two faces would share is numbered
   *  `#2`, `#3`… after the first, in position order. Upstream's `start|top|bottom` cap rule is recorded as an open
   *  point in the guide (§6); the pilot uses two cap roles. */
  private extrudeTopology(shape: Shape3D, segments: readonly ProfileSegment[], frame: Frame, origin: Vec3): Topology {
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
        const q = local(tuple(f.pointOnSurface(0.5, 0.5)));
        let best = 0, bestD = Infinity;
        segments.forEach((s, i) => {
          const d = segmentDistance(s, q);
          if (d < bestD) bestD = d, best = i;
        });
        role = `side:${segments[best]?.curveId ?? `s${best}`}`;
      }
      return { index, role, center, normal };
    });
    // Two faces with one role (two caps, a wall split by a fuse): numbered in position order.
    const byRole = new Map<string, typeof raw>();
    for (const f of raw) byRole.set(f.role, [...(byRole.get(f.role) ?? []), f]);
    for (const group of byRole.values()) {
      if (group.length < 2) continue;
      group.sort((a, b) => a.center[0] - b.center[0] || a.center[1] - b.center[1] || a.center[2] - b.center[2]);
      group.forEach((f, k) => { if (k > 0) f.role = `${f.role}#${k + 1}`; });
    }
    const faces: FaceInfo[] = raw;
    const faceRoles = new Map(faces.map((f) => [f.index, f.role]));
    // Edge roles from the two faces that contain the edge (matched by a point on it).
    const faceEdgeMids = shape.faces.map((f) => f.edges.map((e) => tuple(e.pointAt(0.5))));
    const edgesRaw = shape.edges.map((e) => tuple(e.pointAt(0.5)));
    const edges: EdgeInfo[] = edgesRaw
      .map((midpoint, k) => {
        const owners: string[] = [];
        faceEdgeMids.forEach((mids, fi) => { if (mids.some((m) => dist(m, midpoint) < EPS)) owners.push(faceRoles.get(fi)!); });
        owners.sort();
        return { index: k, role: owners.length === 2 ? `${owners[0]}|${owners[1]}` : `edge:${k}`, midpoint };
      })
      .sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0))
      .map((e, index) => ({ ...e, index }));
    return { faces, edges };
  }

  fillet(body: Body, edgeMidpoints: readonly Vec3[] | "all", radius: number): Body {
    refuseIfTrapped("fillet");
    const { shape } = body as ReplicadBody;
    if (!(radius >= MIN_LENGTH_MM) || !Number.isFinite(radius)) throw new KernelFailure("fillet", `radius must be finite and at least ${MIN_LENGTH_MM} mm`, `radius ${radius}`);
    try {
      // Every referenced edge must still be on the body: an earlier fillet may have rounded it away, and a
      // silent drop would build a different part than the one asked for.
      if (edgeMidpoints !== "all") {
        const missing = edgeMidpoints.findIndex((m) => new EdgeFinder().containsPoint([...m]).find(shape as never).length === 0);
        if (missing >= 0) throw new KernelFailure("fillet", `reference ${missing + 1} of ${edgeMidpoints.length} names an edge the body no longer has (rounded by an earlier fillet?)`, `edge at ${JSON.stringify(edgeMidpoints[missing])}`);
      }
      const filtered =
        edgeMidpoints === "all"
          ? shape.fillet(radius)
          : shape.fillet(radius, (e) => e.either(edgeMidpoints.map((m) => (f: typeof e) => f.containsPoint([...m]))));
      // replicad types the result as any shape; a fillet of a solid is a solid.
      const result: ReplicadBody = { __brand: "Body", shape: filtered as unknown as Shape3D };
      return result;
    } catch (e) {
      if (e instanceof KernelFailure) throw e;
      throw explain("fillet", e, `radius ${radius} on ${edgeMidpoints === "all" ? "all" : edgeMidpoints.length} edges`);
    }
  }

  // Measuring and reading topology run OCCT code too: a trap there latches like one in a build.
  measure(body: Body): Measures {
    refuseIfTrapped("measure");
    const { shape } = body as ReplicadBody;
    try {
      const props = volumeProperties(shape);
      const [min, max] = shape.boundingBox.bounds;
      return {
        volume_mm3: props.volume,
        area_mm2: measureArea(shape),
        center_of_mass: props.centerOfMass,
        bbox: { min: [...min] as unknown as Vec3, max: [...max] as unknown as Vec3 },
        faces: shape.faces.length,
        edges: shape.edges.length,
      };
    } catch (e) {
      throw explain("measure", e, "body measures");
    }
  }

  tessellate(body: Body, tolerance = 0.01): BodyMesh {
    refuseIfTrapped("tessellate");
    const { shape } = body as ReplicadBody;
    try {
      // replicad tags each mesh group with its face's or edge's hash code; the topology order is shape.faces/edges.
      const faces = shape.faces, edges = shape.edges;
      const faceAt = new Map(faces.map((f, k) => [f.hashCode, k]));
      const edgeAt = new Map(edges.map((e, k) => [e.hashCode, k]));
      const m = shape.mesh({ tolerance, angularTolerance: 0.3 });
      const em = shape.meshEdges({ tolerance, angularTolerance: 0.3 });
      const faceRanges = faces.map((f) => ({ start: 0, count: 0, center: tuple(f.center) }));
      for (const g of m.faceGroups) {
        const k = faceAt.get(g.faceId);
        if (k !== undefined) faceRanges[k] = { ...faceRanges[k]!, start: g.start, count: g.count };
      }
      const edgeRanges = edges.map((e) => ({ start: 0, count: 0, midpoint: tuple(e.pointAt(0.5)) }));
      for (const g of em.edgeGroups) {
        const k = edgeAt.get(g.edgeId);
        if (k !== undefined) edgeRanges[k] = { ...edgeRanges[k]!, start: g.start, count: g.count };
      }
      return {
        positions: Float32Array.from(m.vertices),
        normals: Float32Array.from(m.normals),
        indices: Uint32Array.from(m.triangles),
        faces: faceRanges,
        lines: Float32Array.from(em.lines),
        edges: edgeRanges,
      };
    } catch (e) {
      throw explain("tessellate", e, `tolerance ${tolerance}`);
    }
  }

  topology(body: Body): Topology {
    refuseIfTrapped("topology");
    const { shape } = body as ReplicadBody;
    try {
      return {
        faces: shape.faces.map((f, index) => ({ index, role: `face:${index}`, center: tuple(f.center), normal: tuple(f.normalAt()) })),
        edges: shape.edges.map((e, index) => ({ index, role: `edge:${index}`, midpoint: tuple(e.pointAt(0.5)) })),
      };
    } catch (e) {
      throw explain("topology", e, "body topology");
    }
  }
}

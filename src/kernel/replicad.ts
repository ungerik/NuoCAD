// ReplicadKernel: the GeometryKernel seam over replicad / OCCT (WASM). This is the only file that
// imports replicad. Kernel exceptions (WebAssembly.Exception from OCCT) are caught here and turned
// into KernelFailure with the OCCT message; the instance stays usable afterwards (measured in the
// pilot: a 50 mm fillet on a 10 mm box throws StdFail_NotDone and the next build succeeds). A
// WebAssembly trap is different: it latches the adapter, and every later build is refused.

import opencascade from "replicad-opencascadejs";
import {
  draw,
  EdgeFinder,
  measureArea,
  measureShapeVolumeProperties,
  Plane,
  setOC,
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
  type PolylineProfile,
  type Topology,
  type Vec3,
} from "./types.js";

interface ReplicadBody extends Body {
  readonly shape: Shape3D;
}

const EPS = 1e-6;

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

export class ReplicadKernel implements GeometryKernel {
  extrude(profile: PolylineProfile, frame: Frame, extent: Extent): { body: Body; topology: Topology } {
    refuseIfTrapped("extrude");
    const n = profile.points.length;
    if (n < 3) throw new KernelFailure("extrude", "profile needs at least three points", `${n} points`);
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
    if (![length, ...origin, ...profile.points.flat()].every(Number.isFinite)) throw new KernelFailure("extrude", "extent, origin and profile must be finite", JSON.stringify(extent));
    let shape: Shape3D;
    try {
      // replicad's Plane allocates OCCT objects, so it is built inside the trap handling; it derives
      // yDir = normal × xDir, and our frames are right-handed with the same rule.
      const plane = new Plane(origin as unknown as [number, number, number], [...frame.xDir], [...frame.normal]);
      let pen = draw().movePointerTo([profile.points[0]![0], profile.points[0]![1]]);
      for (let i = 1; i < n; i++) pen = pen.lineTo([profile.points[i]![0], profile.points[i]![1]]);
      // replicad types the extrusion as any shape; a closed profile extruded is a solid.
      shape = pen.close().sketchOnPlane(plane).extrude(length) as unknown as Shape3D;
    } catch (e) {
      throw explain("extrude", e, `${n}-point profile, extent ${JSON.stringify(extent)}`);
    }
    const body: ReplicadBody = { __brand: "Body", shape };
    let topology: Topology;
    try {
      topology = this.extrudeTopology(shape, profile, frame, origin, length);
    } catch (e) {
      throw explain("extrude", e, `topology of a ${n}-point profile extrusion`);
    }
    // A profile below OCCT's tolerance collapses: fewer faces than walls + caps, or one role on two faces.
    const roles = topology.faces.map((f) => f.role);
    if (roles.length !== n + 2 || new Set(roles).size !== roles.length) {
      throw new KernelFailure("extrude", `the extrusion has faces [${roles.join(", ")}], not ${n} walls and two caps (a profile side below tolerance?)`, `${n}-point profile`);
    }
    return { body, topology };
  }

  /** Roles: `top` is the cap whose outward normal is +frame.normal, `bottom` the cap facing -frame.normal,
   *  `side:<curveId>` the wall grown from that profile segment. Edges: `<roleA>|<roleB>` of the two faces
   *  that share them, roles sorted. Upstream's `start|top|bottom` cap rule is recorded as an open point in
   *  the guide (§6); the pilot uses two cap roles. */
  private extrudeTopology(shape: Shape3D, profile: PolylineProfile, frame: Frame, origin: Vec3, length: number): Topology {
    const n = profile.points.length;
    const toWorld = (p: readonly [number, number], h: number): Vec3 =>
      add(add(add(origin, frame.xDir, p[0]), frame.yDir, p[1]), frame.normal, h);
    const segMid: Vec3[] = [];
    for (let i = 0; i < n; i++) {
      const a = profile.points[i]!, b = profile.points[(i + 1) % n]!;
      segMid.push(toWorld([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], length / 2));
    }
    const faceRoles = new Map<number, string>();
    const faces: FaceInfo[] = shape.faces.map((f, index) => {
      const center = tuple(f.center), normal = tuple(f.normalAt());
      const along = dot(normal, frame.normal);
      let role: string;
      if (along > 1 - 1e-6) role = "top";
      else if (along < -1 + 1e-6) role = "bottom";
      else {
        let best = 0, bestD = Infinity;
        segMid.forEach((m, i) => { const d = dist(m, center); if (d < bestD) bestD = d, best = i; });
        role = `side:${profile.curveIds[best] ?? `s${best}`}`;
      }
      faceRoles.set(index, role);
      return { index, role, center, normal };
    });
    // Edge roles from the two faces that contain the edge (matched by midpoint).
    const faceEdgeMids = shape.faces.map((f) => f.edges.map((e) => tuple(e.boundingBox.center)));
    const edgesRaw = shape.edges.map((e) => tuple(e.boundingBox.center));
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
      const props = measureShapeVolumeProperties(shape);
      const [min, max] = shape.boundingBox.bounds;
      return {
        volume_mm3: props.volume,
        area_mm2: measureArea(shape),
        center_of_mass: [...props.centerOfMass] as unknown as Vec3,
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
      const edgeRanges = edges.map((e) => ({ start: 0, count: 0, midpoint: tuple(e.boundingBox.center) }));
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
        edges: shape.edges.map((e, index) => ({ index, role: `edge:${index}`, midpoint: tuple(e.boundingBox.center) })),
      };
    } catch (e) {
      throw explain("topology", e, "body topology");
    }
  }
}

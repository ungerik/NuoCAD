// Surface bodies: refusals no test of the app reaches, in the same words as today's adapter's, and what only the module
// says: how it found an answer, and that it leaves the bodies it is given as they are.

import { getOC } from "replicad";
import { describe, expect, it } from "vitest";
import type { NamedBody, Request } from "../../src/kernel/generated/api.js";
import type { ModuleMethod } from "../../src/kernel/module.js";
import { initReplicadKernel } from "../../src/kernel/replicad.js";
import { KernelFailure, type Body, type Frame, type GeometryKernel, type Profile, type SegmentChain, type Topology, type Vec2, type Vec3 } from "../../src/kernel/types.js";
import { bytesOf } from "../kernel-gate/carried.js";
import { at, everyOperation, FLAT, plate } from "./exercise.js";
import { failureOf, openModule, stepFile } from "./module.js";

type Slice = Pick<GeometryKernel, ModuleMethod>;
interface Part { readonly body: Body; readonly topology: Topology }
const line = (from: Vec2, to: Vec2, curveId = "l"): SegmentChain => [{ kind: "line", from, to, curveId }];
const up = (distance: number) => ({ type: "distance", distance, direction: "positive" }) as const;
/** A body of today's adapter lying somewhere else as a whole, with its faces where they were in it. */
function placed(body: Body, at: Vec3): Body {
  const o = getOC(), move = new o.gp_Trsf(), way = new o.gp_Vec(...at);
  move.SetTranslation(way);
  const place = new o.TopLoc_Location(move);
  const { shape } = body as unknown as { shape: { wrapped: { Moved(to: unknown, scaled: boolean): unknown } } };
  try {
    return { shape: { wrapped: shape.wrapped.Moved(place, false) } } as unknown as Body;
  } finally {
    for (const x of [place, way, move]) x.delete();
  }
}
/** A tube whose rim is a circle in four arcs. */
const TUBE = [0, 1, 2, 3].map((q) => {
  const on = (a: number): Vec2 => [10 * Math.cos(a), 10 * Math.sin(a)], a = (q * Math.PI) / 2;
  return { kind: "arc", from: on(a), to: q === 3 ? on(0) : on(a + Math.PI / 2), center: [0, 0], mid: on(a + Math.PI / 4), ccw: true, curveId: `a${q}` } as const;
});
const wallOf = (k: Slice): Part => k.extrudeSheet([line([0, 0], [20, 0])], FLAT, up(10));
const TOP: Vec3 = [10, 0, 10], AXIS = { origin: [0, 0], direction: [0, 1] } as const, SHEET = { faced: true, solid: false } as const;
const AHEAD = { orientation: "perpendicular", ...SHEET } as const, HOW = { angle: 0, neighbours: true, solid: false } as const;
const PATH = { frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] }, segments: line([0, 0], [0, 20], "p") } as const;

const RULED = { distance: 5, face: null, flip: false, solid: false } as const;
const SIDES = [0, 10, 20].map((y) => ({ chain: line([0, y], [20, y]), label: `s${y}`, continuity: "g0" }) as const);

describe("surfaces beside today's adapter", () => {
  const refusals: readonly ((k: Slice, wall: Part) => unknown)[] = [
    (k) => k.extrudeSheet([], FLAT, up(10)),
    (k) => k.extrudeSheet([[]], FLAT, up(10)),
    (k) => k.extrudeSheet([line([0, 0], [1e-9, 0])], FLAT, up(10)),
    (k) => k.extrudeSheet([line([0, 0], [20, 0])], FLAT, up(0)),
    (k) => k.extrudeSheet([line([0, 0], [20, 0])], FLAT, up(Number.NaN)),
    (k) => k.extrudeSheet([line([0, 0], [20, 0])], FLAT, up(Infinity)),
    (k) => k.extrudeSheet([line([0, 0], [Number.NaN, 0])], FLAT, up(10)),
    (k) => k.extrudeSheet([line([0, 0], [1e9, 0])], FLAT, up(10)),
    (k) => k.extrudeSheet([line([0, 0], [20, 0])], { ...FLAT, normal: [0, 0, 0] }, up(10)),
    (k) => k.revolveSheet([], FLAT, AXIS, { start: 0, sweep: 90 }, SHEET),
    (k) => k.revolveSheet([line([5, 0], [5, 1e-9])], FLAT, AXIS, { start: 0, sweep: 90 }, SHEET),
    (k) => k.revolveSheet([line([5, 0], [8, 10])], FLAT, AXIS, { start: 0, sweep: 0 }, SHEET),
    (k) => k.revolveSheet([line([-5, 0], [8, 10])], FLAT, AXIS, { start: 0, sweep: 90 }, SHEET),
    (k) => k.revolveSheet([line([0, 0], [0, 10])], FLAT, AXIS, { start: 0, sweep: 90 }, SHEET),
    (k) => k.revolveSheet([[{ kind: "circle", center: [5, 0], r: 5, curveId: "c" }]], FLAT, AXIS, { start: 0, sweep: 90 }, SHEET),
    (k) => k.sweepSheet([], FLAT, PATH, AHEAD),
    (k) => k.sweepSheet([line([0, 0], [20, 0])], FLAT, { ...PATH, segments: [] }, AHEAD),
    (k) => k.sweepSheet([line([0, 0], [20, 0])], FLAT, PATH, { ...AHEAD, scale: 0.001 }),
    (k) => k.sweepSheet([line([0, 0], [20, 0])], FLAT, PATH, { ...AHEAD, orientation: [0, 0, 0] }),
    (k) => k.loftSheet([{ frame: FLAT, chain: line([0, 0], [20, 0]) }], SHEET),
    (k) => k.loftSheet([{ frame: FLAT, chain: line([0, 0], [20, 0]) }, { frame: at([0, 0, 10]), chain: [{ kind: "circle", center: [5, 0], r: 5, curveId: "c" }] }], SHEET),
    (k, wall) => k.extend(wall, [], "natural", { distance: 5 }, HOW),
    (k, wall) => k.extend(wall, [TOP], "tangent", { bounds: true }, HOW),
    (k, wall) => k.extend(wall, [TOP], "natural", { distance: -5 }, HOW),
    (k, wall) => k.extend(wall, [TOP], "natural", { distance: 2_000_000 }, HOW),
    (k, wall) => k.extend(wall, [TOP], "law", { distance: 5 }, { ...HOW, angle: 2 }),
    (k, wall) => k.extend(wall, [TOP, TOP], "natural", { distance: 5 }, HOW),
    (k, wall) => k.extend(wall, [[10, 7, 10]], "natural", { distance: 5 }, HOW),
    (k, wall) => k.extend(wall, [TOP], "natural", { bounds: true }, HOW),
    (k, wall) => k.extend(wall, [TOP], "natural", { upTo: { kind: "plane", origin: [0, 0, -5], normal: [0, 0, 1] } }, HOW),
    (k, wall) => k.extend(wall, [TOP], "natural", { upTo: { kind: "plane", origin: [0, 0, 5], normal: [0, 0, 1] } }, HOW),
    (k, wall) => k.trim(wall, { kind: "plane", origin: [0, 0, 20], normal: [0, 0, 1] }, { side: [0, 0, 1] }),
    (k, wall) => k.trim(wall, { kind: "plane", origin: [0, 0, 5], normal: [0, 0, 0] }, { side: [0, 0, 1] }),
    (k, wall) => k.unstitch(wall, [0]),
    (k, wall) => k.reverseFaces(wall, [3]),
    (k, wall) => k.extend(wall, [[Number.NaN, 0, 10]], "natural", { distance: 5 }, HOW),
    (k, wall) => k.extend(wall, [], "law", { distance: 5 }, { ...HOW, angle: Number.NaN }),
    (k, wall) => k.extend(wall, [TOP], "law", { distance: 5 }, { ...HOW, angle: Number.NaN }),
    // Two mistakes at once: the first that today's adapter looks for is named.
    (k) => k.extrudeSheet([], FLAT, up(Number.NaN)),
    (k) => k.revolveSheet([[]], FLAT, AXIS, { start: Number.NaN, sweep: 90 }, SHEET),
    (k) => k.sweepSheet([], { ...FLAT, origin: [Number.NaN, 0, 0] }, PATH, AHEAD),
    (k) => k.sweepSheet([line([0, 0], [Number.NaN, 0])], FLAT, { ...PATH, segments: [] }, AHEAD),
    (k) => k.loftSheet([{ frame: FLAT, chain: line([0, 0], [Number.NaN, 0]) }], SHEET),
    (k) => k.patchRegions([], { ...FLAT, origin: [Number.NaN, 0, 0] }),
    (k) => k.boundaryLoop({ ...FLAT, origin: [Number.NaN, 0, 0] }, [], 0),
    (k) => k.boundaryNetwork([], [{ frame: { ...FLAT, origin: [Number.NaN, 0, 0] }, chain: line([0, 0], [20, 0]), label: "v" }]),
    (k) => k.stitch([], Number.NaN),
    (k, wall) => k.patchEdges([wall], [], [], Number.NaN),
    (k, wall) => k.extend(wall, [], "natural", { distance: Number.NaN }, HOW),
    (k, wall) => k.extend(wall, [TOP], "law", { distance: -5 }, { ...HOW, angle: Number.NaN }),
    (k) => k.boundaryLoop(FLAT, [], Number.NaN),
    (k) => k.extrudeSheet([line([0, 0], [Number.NaN, 0])], FLAT, up(0)),
    (k, wall) => k.patchEdges([wall], [{ at: TOP, continuity: "g0" }], [[Number.NaN, 0, 0]], 5),
    (k) => k.boundaryLoop({ ...FLAT, origin: [Number.NaN, 0, 0] }, SIDES.slice(0, 2), 5),
    (k) => k.boundaryLoop({ ...FLAT, origin: [Number.NaN, 0, 0] }, SIDES, 1),
    (k, wall) => k.ruled(wall, [], { ...RULED, mode: { kind: "direction", direction: [Number.NaN, 0, 0] } }),
    (k, wall) => k.ruled(wall, [TOP], { ...RULED, distance: -5, mode: { kind: "direction", direction: [Number.NaN, 0, 0] } }),
    (k, wall) => k.ruled(wall, [TOP], { ...RULED, distance: -5, mode: { kind: "angle", angle: Number.NaN, reference: null } }),
    (k, wall) => k.ruled(wall, [TOP], { ...RULED, mode: { kind: "angle", angle: 7, reference: [Number.NaN, 0, 0] } }),
    // The sweep of the curves refuses, under the name of the operation that sweeps them.
    (k, wall) => k.trim(wall, { kind: "curves", chains: [[]], frame: FLAT, along: [0, 0, 1] }, { side: [0, 0, 1] }),
    // Four edges that run smoothly on, along walls square to the plane they lie in: no height field, and no side to cut.
    (k) => {
      const tube = k.extrudeSheet([TUBE], FLAT, up(10));
      return k.patchEdges([tube], tube.topology.edges.filter((e) => e.midpoint[2] > 9.9).map((e) => ({ at: e.midpoint, continuity: "g1" })), [], 0);
    },
    // Numbers that count no face, which the module's own cannot be.
    (k, wall) => k.reverseFaces(wall, [-1]),
    (k, wall) => k.untrim(wall, 1.5, [], true, true),
    (k, wall) => k.matchSurface(wall, -1, wall, [TOP], "g1"),
    (k, wall) => k.fairFaces(wall, [-1], { strength: 0.5, iterations: 2, keepEdges: true, tolerance: 0.1 }),
    (k, wall) => k.trim(wall, { kind: "surface", body: wall.body, face: -1 }, { side: [0, 0, 1] }),
    (k, wall) => k.split(wall, [{ tool: { kind: "faces", body: wall.body, faces: [-1] }, role: "cut", refusal: null }]),
  ];

  it("are refused in the same words", async () => {
    const kernels: readonly Slice[] = [await initReplicadKernel(), await openModule()];
    for (const ask of refusals) {
      const [today, module] = kernels.map((k) => {
        const wall = wallOf(k);
        try {
          ask(k, wall);
        } catch (e) {
          if (e instanceof KernelFailure) return e.message;
          throw e;
        }
        return null;
      });
      expect(module, ask.toString()).toBe(today);
      expect(module, ask.toString()).toBeTypeOf("string");
    }
  });
});

describe("the module's surfaces", () => {
  it("take no notice of an angle that only a law strip has", async () => {
    for (const k of [await initReplicadKernel(), await openModule()] as readonly Slice[]) {
      const { body } = k.extend(wallOf(k), [TOP], "natural", { distance: 5 }, { ...HOW, angle: Number.NaN });
      expect(k.measure(body).area_mm2).toBeCloseTo(300, 6);
    }
  });

  it("draw a curve whose last piece has no weights of its own", async () => {
    // The pieces meet in a corner, so each grows a wall.
    const pieces: Vec2[][] = [[[0, 0], [5, 5], [10, 0]], [[10, 0], [15, 5], [20, 0]]];
    for (const k of [await initReplicadKernel(), await openModule()] as readonly Slice[]) {
      const [short, full] = [[[1, 1, 1]], [[1, 1, 1], [1, 1, 1]]].map((weights) => k.extrudeSheet([[{ kind: "bezier", from: [0, 0], to: [20, 0], pieces, weights, curveId: "b" }]], FLAT, up(10)));
      expect(short!.topology).toEqual(full!.topology);
      expect(short!.topology.faces.length).toBe(2);
    }
  });

  it("are refused after a crash under the names today's adapter gives them", async () => {
    const kernel = await openModule(), wall = wallOf(kernel), side = { source: wall, name: "a", keep: [0, 0, 0] } as const;
    failureOf(kernel, { op: "fail", how: "trap" });
    const calls: Record<string, () => unknown> = {
      match: () => kernel.matchSurface(wall, 0, wall, [TOP], "g1"),
      fair: () => kernel.fairFaces(wall, "all", { strength: 0.5, iterations: 2, keepEdges: true, tolerance: 0.1 }),
      surfaceFillet: () => kernel.surfaceCorner(side, side, { kind: "fillet", radius: 1 }, "both"),
      surfaceChamfer: () => kernel.surfaceCorner(side, side, { kind: "chamfer", distance: 1, distance2: null, angle: null, flip: false }, "both"),
      boundaryLoop: () => kernel.boundaryLoop(FLAT, [], 0),
      boundaryNetwork: () => kernel.boundaryNetwork([], []),
      revolveSheet: () => kernel.revolveSheet([], FLAT, AXIS, { start: 0, sweep: 90 }, SHEET),
      sweepSheet: () => kernel.sweepSheet([], FLAT, PATH, AHEAD),
      loftSheet: () => kernel.loftSheet([], SHEET),
      split: () => kernel.joinLumps([], { source: [], cuts: [] } as never),
    };
    for (const [name, call] of Object.entries(calls)) expect(call, name).toThrow(expect.objectContaining({ operation: name, inputSummary: "module state" }));
  });

  it("say that a drawn sheet's names were read off the geometry, and that no body went in", async () => {
    const r = (await openModule()).request({ op: "extrudeSheet", chains: [line([0, 0], [20, 0])], frame: FLAT, extent: up(10) });
    expect(r.ok && r.history).toEqual({ generated: "inferred", modified: "exact", deleted: "exact", faces: [] });
  });

  it("leave stages, ways and checks in the record of a failure", async () => {
    const f = failureOf(await openModule(), {
      op: "sweepSheet", chains: [line([0, 0], [20, 0])], frame: FLAT, options: AHEAD,
      // A half turn of 1 mm for a line of 20 mm.
      path: { frame: PATH.frame, segments: [...line([0, 0], [0, 20], "p"), { kind: "arc", from: [0, 20], mid: [1, 21], to: [2, 20], center: [1, 20], ccw: false, curveId: "q" }, ...line([2, 20], [2, 0], "r")] },
    } as Request);
    expect(f).toMatchObject({ operation: "sweep", kind: { type: "notBuilt" }, detail: expect.stringContaining("the sweep crosses itself") });
    expect(f.debug.attempts).toEqual([{ what: "mitred corners", outcome: "the sweep crosses itself" }]);
    expect(f.debug.checks.at(-1)).toEqual({ what: "the swept sheet is valid", outcome: "failed" });
    expect(f.debug.stages.map((x) => x.stage)).toContain("sweep");
  });

  it("match a face whose hole keeps one edge and has the others drawn anew, and leave the body as it was", async () => {
    const hole = [[5, 14], [10, 14], [10, 10], [5, 10]] as const;
    const profile: Profile = { ...plate(20, 20, []), holes: [{ segments: hole.map((from, i) => ({ kind: "line", from, to: hole[(i + 1) % 4]!, curveId: `h${i}` })) }] };
    // The target's near edge crosses z = 0 at y = 10, so the matched face is twisted and holds only the
    // hole's edge on that line. A wire joins the other three, which are drawn anew, to its corners.
    const [c, d] = [Math.cos(0.3), Math.sin(0.3)];
    const tilted: Frame = { origin: [25, 0, (-10 * d) / c], xDir: [0, c, d], yDir: [0, -d, c], normal: [1, 0, 0] };
    const found = [];
    for (const k of [await initReplicadKernel(), await openModule()]) {
      const sheet = k.patchRegions([profile], FLAT), target = k.extrudeSheet([line([0, 0], [20 / c, 0])], tilted, up(10));
      const seam: Vec3 = [25, 10, 0];
      const bytes = () => ("instance" in k ? Buffer.from(k.writeBodies([sheet.body])).toString("base64") : "");
      const before = bytes(), { body, topology } = k.matchSurface(sheet, 0, target, [seam], "g1");
      expect(bytes()).toBe(before);
      found.push({ topology, area: k.measure(body).area_mm2 });
    }
    expect(found[1]!.topology.edges.map((e) => e.role)).toEqual(found[0]!.topology.edges.map((e) => e.role));
    expect(found[1]!.area).toBeCloseTo(found[0]!.area!, 9);
  });

  it("take no notice of a taper, which a sheet has none of", async () => {
    for (const k of [await initReplicadKernel(), await openModule()]) {
      const { body } = k.extrudeSheet([line([0, 0], [20, 0])], FLAT, { type: "span", low: 0, high: 10, taper: [Number.NaN, 0] });
      expect(k.measure(body).area_mm2).toBeCloseTo(200, 9);
    }
  });

  it("refuse a cut along a curve without points, and to take apart two solids that share a face", async () => {
    const k = await openModule(), wall = wallOf(k);
    const bare = [{ kind: "bezier", curveId: "b", from: [10, -1], to: [10, 1], pieces: [] }] as const;
    expect(() => k.split(wall, [{ tool: { kind: "curves", chain: bare, frame: FLAT, extend: true }, role: "cut", refusal: null }])).toThrow(/^extrudeSheet: piece b has a part without points/);
    // A box cut in two, its halves one body with the cut's face in both.
    const today = await initReplicadKernel(), box = today.primitive({ kind: "box", size: [20, 20, 10] }, FLAT);
    const { lumps } = today.split(box, [{ tool: { kind: "plane", origin: [0, 0, 5], normal: [0, 0, 1] }, role: "cut", refusal: null }]);
    const o = getOC(), builder = new o.TopoDS_Builder(), wrapped = new o.TopoDS_Compound();
    builder.MakeCompound(wrapped);
    for (const { body } of lumps) builder.Add(wrapped, (body as unknown as { shape: { wrapped: never } }).shape.wrapped);
    const both = { body: k.readBodies(bytesOf([{ shape: { wrapped } } as unknown as Body]))[0]!, topology: { faces: [], edges: [] } };
    for (const x of [wrapped, builder]) x.delete();
    expect(k.faceDescriptors(both.body).length).toBe(11);
    expect(() => k.unstitch(both, "all")).toThrow(/^unstitch: two parts of the body share a face/);
  });

  // As the parts of a STEP assembly lie: OCCT finds no curves on a round face there for its edges, and adds some where it
  // repairs the face or joins it to another.
  it("leave a body that was placed as a whole as it was", async () => {
    const today = await initReplicadKernel(), k = await openModule();
    const roled = ({ body, topology }: Part, name: string) => ({ body, faceRoles: topology.faces.map((f) => name + f.role) });
    const drill = today.primitive({ kind: "cylinder", radius: 3, height: 15 }, { origin: [0, 0, 20], xDir: [0, 0, 1], yDir: [1, 0, 0], normal: [0, 1, 0] });
    const drilled = today.boolean("cut", roled(today.primitive({ kind: "cylinder", radius: 10, height: 40 }, FLAT), "rod:"), [roled(drill, "hole:")]);
    const moved = ([x, y, z]: Vec3): Vec3 => [x + 5, y + 6, z + 7];
    const topology: Topology = { faces: drilled.topology.faces, edges: drilled.topology.edges.map((e) => ({ ...e, midpoint: moved(e.midpoint) })) };
    const sides = topology.faces.filter((f) => f.role.endsWith(":side")).map((f) => f.index);
    // The rod's wall with the hole's, which they share an edge with: open at both ends of the rod.
    const { taken } = k.unstitch({ body: k.readBodies(bytesOf([placed(drilled.body!, moved([0, 0, 0]))]))[0]!, topology }, sides);
    const walls = k.stitch([taken], 0, { staysSurface: true }), edges = walls.topology.edges;
    const bytes = () => Buffer.from(k.writeBodies([walls.body])).toString("base64");
    const before = bytes(), rod = walls.topology.faces.find((f) => f.role === "rod:side")!.index;
    const rim = edges.find((e) => Math.abs(e.midpoint[2] - 47) < 1e-6)!.midpoint, hole = edges.find((e) => e.role.includes("rod:side") && e.role.includes("hole:side"))!.midpoint;
    const open = k.openEdges(walls.body), area = (body: Body) => k.measure(body).area_mm2!;
    const longer = k.extend(walls, [rim], "natural", { distance: 4 }, HOW);
    expect(bytes()).toBe(before);
    expect(area(longer.body) - area(walls.body)).toBeCloseTo(2 * Math.PI * 10 * 4, 6);
    // The walls are still joined where the hole starts.
    expect(k.openEdges(longer.body)).toBe(open);
    const plane = { kind: "plane", origin: [5, 6, 40], normal: [0, 0, 1] } as const;
    const target = k.extrudeSheet([[{ kind: "circle", center: [5, 6], r: 10, curveId: "c" }]], at([0, 0, 50]), up(5));
    const asks: Record<string, () => unknown> = {
      "untrim in place": () => k.untrim(walls, rod, [hole], false, true),
      untrim: () => k.untrim(walls, rod, [hole], false, false),
      stitch: () => k.stitch([walls, target], 0.01),
      unstitch: () => k.unstitch(walls, [rod]),
      reverseFaces: () => k.reverseFaces(walls, [rod]),
      trim: () => k.trim(walls, plane, { side: [5, 6, 0] }),
      split: () => k.split(walls, [{ tool: plane, role: "cut", refusal: null }]),
      patchEdges: () => k.patchEdges([walls], [{ at: rim, continuity: "g1" }], [], 0.2),
      "extend as a strip": () => k.extend(walls, [rim], "law", { distance: 4 }, { ...HOW, angle: 0.3 }),
      "extend up to a plane": () => k.extend(walls, [rim], "natural", { upTo: { ...plane, origin: [5, 6, 52] } }, HOW),
      ruled: () => k.ruled(walls, [rim], { distance: 3, mode: { kind: "tangent" }, face: null, flip: false, solid: false }),
    };
    for (const [name, ask] of Object.entries(asks)) {
      ask();
      expect(bytes(), name).toBe(before);
    }
  });

  it("leave every body they are given as it was", async () => {
    const kernel = await openModule();
    const written = (bodies: readonly unknown[]): string => {
      const r = kernel.request({ op: "writeBodies", bodies } as Request);
      if (!r.ok) throw new Error(r.failure.detail);
      return Buffer.from(r.value as Uint8Array).toString("base64");
    };
    /** Every body a request names. */
    const named = (x: unknown): unknown[] => {
      if (typeof x !== "object" || x === null || ArrayBuffer.isView(x)) return [];
      if ("session" in x && "serial" in x) return [x];
      return Object.values(x).flatMap(named);
    };
    const changed: string[] = [], seen = new Set<string>(), run = kernel.request.bind(kernel);
    const watched = Object.create(kernel, {
      request: { value: (request: Request) => {
        const bodies = named(request), before = bodies.length ? written(bodies) : "", answer = run(request);
        if (bodies.length) seen.add(request.op);
        if (bodies.length && written(bodies) !== before) changed.push(request.op);
        return answer;
      } },
    }) as typeof kernel;
    everyOperation(watched, stepFile());
    // A surface that closes is made a solid of on the way, as a part to stitch and as a tool to trim with.
    const drawn = (request: Request) => {
      const r = watched.request(request);
      if (!r.ok) throw new Error(r.failure.detail);
      return r.value as NamedBody;
    };
    const outline = [...line([0, 0], [5, 0], "floor"), ...line([5, 0], [5, 10], "wall"), ...line([5, 10], [0, 10], "lid")];
    const can = () => drawn({ op: "revolveSheet", chains: [outline], frame: PATH.frame, axis: AXIS, span: { start: 0, sweep: 360 }, options: SHEET });
    const plane = drawn({ op: "extrudeSheet", chains: [line([-20, 3], [20, 3])], frame: { ...FLAT, origin: [0, -3, 5], normal: [0, 1, 0], yDir: [0, 0, 1] }, extent: up(6) });
    drawn({ op: "stitch", parts: [can()], tolerance: 0, staysSurface: false, countSeams: false });
    drawn({ op: "stitch", parts: [can()], tolerance: 0, staysSurface: true, countSeams: false });
    drawn({ op: "trim", source: plane, tool: { kind: "sheet", body: can().body, sides: true }, keep: { side: [0, 0, 5] } });
    expect(changed).toEqual([]);
    for (const op of ["stitch", "unstitch", "reverseFaces", "patchEdges", "trim", "split", "joinLumps", "untrim", "extend", "ruled", "blend", "surfaceCorner", "matchSurface", "fairFaces"]) expect(seen).toContain(op);
  });
});

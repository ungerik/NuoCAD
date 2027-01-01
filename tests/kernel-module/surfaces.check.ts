// Surface bodies: refusals no test of the app reaches, in the words written down here, how the module found an answer, and
// that it leaves the bodies it is given as they are.

import { describe, expect, it } from "vitest";
import type { NamedBody, Request } from "../../src/kernel/generated/api.js";
import type { Kernel } from "../../src/kernel/kernel.js";
import type { Body, Frame, Profile, SegmentChain, Topology, Vec2, Vec3 } from "../../src/kernel/types.js";
import { at, everyOperation, FLAT, plate } from "./exercise.js";
import { failureOf, openModule, refusalOf, savedBody, stepFile } from "./module.js";

type Slice = Pick<Kernel, "take">;
interface Part { readonly body: Body; readonly topology: Topology }
const line = (from: Vec2, to: Vec2, curveId = "l"): SegmentChain => [{ kind: "line", from, to, curveId }];
const up = (distance: number) => ({ type: "distance", distance, direction: "positive" }) as const;
/** A tube whose rim is a circle in four arcs. */
const TUBE = [0, 1, 2, 3].map((q) => {
  const on = (a: number): Vec2 => [10 * Math.cos(a), 10 * Math.sin(a)], a = (q * Math.PI) / 2;
  return { kind: "arc", from: on(a), to: q === 3 ? on(0) : on(a + Math.PI / 2), center: [0, 0], mid: on(a + Math.PI / 4), ccw: true, curveId: `a${q}` } as const;
});
const wallOf = (k: Slice): Part => k.take({ op: "extrudeSheet", chains: [line([0, 0], [20, 0])], frame: FLAT, extent: up(10) });
const TOP: Vec3 = [10, 0, 10], AXIS = { origin: [0, 0], direction: [0, 1] } as const, SHEET = { faced: true, solid: false } as const;
const AHEAD = { orientation: "perpendicular", ...SHEET } as const, HOW = { angle: 0, neighbours: true, solid: false } as const;
const PATH = { frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] }, segments: line([0, 0], [0, 20], "p") } as const;

const RULED = { distance: 5, face: null, flip: false, solid: false } as const;
const SIDES = [0, 10, 20].map((y) => ({ chain: line([0, y], [20, y]), label: `s${y}`, continuity: "g0" }) as const);

describe("surfaces that cannot be made", () => {
  const refusals: readonly (readonly [string, (k: Slice, wall: Part) => unknown])[] = [
    ["extrudeSheet: no curves to extrude", (k) => k.take({ op: "extrudeSheet", chains: [], frame: FLAT, extent: up(10) })],
    ["extrudeSheet: no curves to extrude", (k) => k.take({ op: "extrudeSheet", chains: [[]], frame: FLAT, extent: up(10) })],
    ["extrudeSheet: curve l is shorter than 0.000001 mm, so it would grow no wall", (k) => k.take({ op: "extrudeSheet", chains: [line([0, 0], [1e-9, 0])], frame: FLAT, extent: up(10) })],
    ["extrudeSheet: extent must be at least 0.000001 mm", (k) => k.take({ op: "extrudeSheet", chains: [line([0, 0], [20, 0])], frame: FLAT, extent: up(0) })],
    ["extrudeSheet: extent must be at least 0.000001 mm", (k) => k.take({ op: "extrudeSheet", chains: [line([0, 0], [20, 0])], frame: FLAT, extent: up(Number.NaN) })],
    ["extrudeSheet: extent, origin and curves must be finite", (k) => k.take({ op: "extrudeSheet", chains: [line([0, 0], [20, 0])], frame: FLAT, extent: up(Infinity) })],
    ["extrudeSheet: extent, origin and curves must be finite", (k) => k.take({ op: "extrudeSheet", chains: [line([0, 0], [Number.NaN, 0])], frame: FLAT, extent: up(10) })],
    ["extrudeSheet: extent, origin and curves must lie within ±10000000 mm", (k) => k.take({ op: "extrudeSheet", chains: [line([0, 0], [1e9, 0])], frame: FLAT, extent: up(10) })],
    ["extrudeSheet: the frame's normal must be a unit vector", (k) => k.take({ op: "extrudeSheet", chains: [line([0, 0], [20, 0])], frame: { ...FLAT, normal: [0, 0, 0] }, extent: up(10) })],
    ["revolve: no curves to revolve", (k) => k.take({ op: "revolveSheet", chains: [], frame: FLAT, axis: AXIS, span: { start: 0, sweep: 90 }, options: SHEET })],
    ["revolve: curve l is shorter than 0.000001 mm, so it would turn no face", (k) => k.take({ op: "revolveSheet", chains: [line([5, 0], [5, 1e-9])], frame: FLAT, axis: AXIS, span: { start: 0, sweep: 90 }, options: SHEET })],
    ["revolve: the size of the revolve angle must be more than 0 and at most 360°; a negative angle turns the other way", (k) => k.take({ op: "revolveSheet", chains: [line([5, 0], [8, 10])], frame: FLAT, axis: AXIS, span: { start: 0, sweep: 0 }, options: SHEET })],
    ["revolve: the curves cross the revolve axis: it reaches 5 mm past it, near (-5, 0)", (k) => k.take({ op: "revolveSheet", chains: [line([-5, 0], [8, 10])], frame: FLAT, axis: AXIS, span: { start: 0, sweep: 90 }, options: SHEET })],
    ["revolve: the profile lies on the revolve axis", (k) => k.take({ op: "revolveSheet", chains: [line([0, 0], [0, 10])], frame: FLAT, axis: AXIS, span: { start: 0, sweep: 90 }, options: SHEET })],
    ["revolve: not supported yet: a closed curve touching the revolve axis", (k) => k.take({ op: "revolveSheet", chains: [[{ kind: "circle", center: [5, 0], r: 5, curveId: "c" }]], frame: FLAT, axis: AXIS, span: { start: 0, sweep: 90 }, options: SHEET })],
    ["sweep: no curves to sweep", (k) => k.take({ op: "sweepSheet", chains: [], frame: FLAT, path: PATH, options: AHEAD })],
    ["sweep: the path needs at least one curve", (k) => k.take({ op: "sweepSheet", chains: [line([0, 0], [20, 0])], frame: FLAT, path: { ...PATH, segments: [] }, options: AHEAD })],
    ["sweep: the end scale must be within 0.01…100", (k) => k.take({ op: "sweepSheet", chains: [line([0, 0], [20, 0])], frame: FLAT, path: PATH, options: { ...AHEAD, scale: 0.001 } })],
    ["sweep: the orientation direction has no length", (k) => k.take({ op: "sweepSheet", chains: [line([0, 0], [20, 0])], frame: FLAT, path: PATH, options: { ...AHEAD, orientation: [0, 0, 0] } })],
    ["loft: a loft needs two or more sections", (k) => k.take({ op: "loftSheet", sections: [{ frame: FLAT, chain: line([0, 0], [20, 0]) }], options: SHEET })],
    ["loft: the sections must be all open or all closed", (k) => k.take({ op: "loftSheet", sections: [{ frame: FLAT, chain: line([0, 0], [20, 0]) }, { frame: at([0, 0, 10]), chain: [{ kind: "circle", center: [5, 0], r: 5, curveId: "c" }] }], options: SHEET })],
    ["extend: no edge to extend", (k, wall) => k.take({ op: "extend", source: wall, edges: [], mode: "natural", limit: { distance: 5 }, options: HOW })],
    ["extend: only a natural extension goes back to the surface's bounds", (k, wall) => k.take({ op: "extend", source: wall, edges: [TOP], mode: "tangent", limit: { bounds: true }, options: HOW })],
    ["extend: the extension distance must be positive", (k, wall) => k.take({ op: "extend", source: wall, edges: [TOP], mode: "natural", limit: { distance: -5 }, options: HOW })],
    ["extend: the extension distance must be at most 1000000 mm", (k, wall) => k.take({ op: "extend", source: wall, edges: [TOP], mode: "natural", limit: { distance: 2_000_000 }, options: HOW })],
    ["extend: a law strip's angle must lie between -90 and 90 deg", (k, wall) => k.take({ op: "extend", source: wall, edges: [TOP], mode: "law", limit: { distance: 5 }, options: { ...HOW, angle: 2 } })],
    ["extend: the edge at [10, 0, 10] is picked twice", (k, wall) => k.take({ op: "extend", source: wall, edges: [TOP, TOP], mode: "natural", limit: { distance: 5 }, options: HOW })],
    ["extend: no edge at [10, 7, 10]", (k, wall) => k.take({ op: "extend", source: wall, edges: [[10, 7, 10]], mode: "natural", limit: { distance: 5 }, options: HOW })],
    ["extend: the edge lies at its surface's bounds already (an analytic surface's bounds are its face's span)", (k, wall) => k.take({ op: "extend", source: wall, edges: [TOP], mode: "natural", limit: { bounds: true }, options: HOW })],
    ["extend: the extension never meets what it goes up to", (k, wall) => k.take({ op: "extend", source: wall, edges: [TOP], mode: "natural", limit: { upTo: { kind: "plane", origin: [0, 0, -5], normal: [0, 0, 1] } }, options: HOW })],
    ["extend: not supported yet: the plane it extends up to already meets the surface it extends (extend up to something past its edges, or as a law strip)", (k, wall) => k.take({ op: "extend", source: wall, edges: [TOP], mode: "natural", limit: { upTo: { kind: "plane", origin: [0, 0, 5], normal: [0, 0, 1] } }, options: HOW })],
    ["trim: the plane does not cut the surface", (k, wall) => k.take({ op: "trim", source: wall, tool: { kind: "plane", origin: [0, 0, 20], normal: [0, 0, 1] }, keep: { side: [0, 0, 1] } })],
    ["trim: the plane's normal must not be zero", (k, wall) => k.take({ op: "trim", source: wall, tool: { kind: "plane", origin: [0, 0, 5], normal: [0, 0, 0] }, keep: { side: [0, 0, 1] } })],
    ["unstitch: the body has one face: nothing to unstitch", (k, wall) => k.take({ op: "unstitch", source: wall, faces: [0] })],
    ["reverseFaces: the body has no face 3 (it has 1)", (k, wall) => k.take({ op: "reverseFaces", source: wall, faces: [3] })],
    ["extend: no edge at [NaN, 0, 10]", (k, wall) => k.take({ op: "extend", source: wall, edges: [[Number.NaN, 0, 10]], mode: "natural", limit: { distance: 5 }, options: HOW })],
    ["extend: no edge to extend", (k, wall) => k.take({ op: "extend", source: wall, edges: [], mode: "law", limit: { distance: 5 }, options: { ...HOW, angle: Number.NaN } })],
    ["extend: a law strip's angle must lie between -90 and 90 deg", (k, wall) => k.take({ op: "extend", source: wall, edges: [TOP], mode: "law", limit: { distance: 5 }, options: { ...HOW, angle: Number.NaN } })],
    // Two mistakes at once: the first that is looked for is named.
    ["extrudeSheet: no curves to extrude", (k) => k.take({ op: "extrudeSheet", chains: [], frame: FLAT, extent: up(Number.NaN) })],
    ["revolve: no curves to revolve", (k) => k.take({ op: "revolveSheet", chains: [[]], frame: FLAT, axis: AXIS, span: { start: Number.NaN, sweep: 90 }, options: SHEET })],
    ["sweep: no curves to sweep", (k) => k.take({ op: "sweepSheet", chains: [], frame: { ...FLAT, origin: [Number.NaN, 0, 0] }, path: PATH, options: AHEAD })],
    ["sweep: the path needs at least one curve", (k) => k.take({ op: "sweepSheet", chains: [line([0, 0], [Number.NaN, 0])], frame: FLAT, path: { ...PATH, segments: [] }, options: AHEAD })],
    ["loft: a loft needs two or more sections", (k) => k.take({ op: "loftSheet", sections: [{ frame: FLAT, chain: line([0, 0], [Number.NaN, 0]) }], options: SHEET })],
    ["patchRegions: no region to patch", (k) => k.take({ op: "patchRegions", profiles: [], frame: { ...FLAT, origin: [Number.NaN, 0, 0] } })],
    ["boundary: a boundary patch runs through 2 to 4 curves", (k) => k.take({ op: "boundaryLoop", frame: { ...FLAT, origin: [Number.NaN, 0, 0] }, sides: [], crown: 0 })],
    ["boundary: a network needs two or more u-curves", (k) => k.take({ op: "boundaryNetwork", u: [], v: [{ frame: { ...FLAT, origin: [Number.NaN, 0, 0] }, chain: line([0, 0], [20, 0]), label: "v" }] })],
    ["stitch: nothing to stitch", (k) => k.take({ op: "stitch", parts: [], tolerance: Number.NaN, staysSurface: false, countSeams: false })],
    ["patchEdges: no edge to patch", (k, wall) => k.take({ op: "patchEdges", sources: [wall], edges: [], points: [], crown: Number.NaN })],
    ["extend: no edge to extend", (k, wall) => k.take({ op: "extend", source: wall, edges: [], mode: "natural", limit: { distance: Number.NaN }, options: HOW })],
    ["extend: the extension distance must be positive", (k, wall) => k.take({ op: "extend", source: wall, edges: [TOP], mode: "law", limit: { distance: -5 }, options: { ...HOW, angle: Number.NaN } })],
    ["boundary: a boundary patch runs through 2 to 4 curves", (k) => k.take({ op: "boundaryLoop", frame: FLAT, sides: [], crown: Number.NaN })],
    ["extrudeSheet: extent must be at least 0.000001 mm", (k) => k.take({ op: "extrudeSheet", chains: [line([0, 0], [Number.NaN, 0])], frame: FLAT, extent: up(0) })],
    ["patchEdges: the crown must be between -0.9 and 3", (k, wall) => k.take({ op: "patchEdges", sources: [wall], edges: [{ at: TOP, continuity: "g0" }], points: [[Number.NaN, 0, 0]], crown: 5 })],
    ["boundary: the crown must be between -0.9 and 3", (k) => k.take({ op: "boundaryLoop", frame: { ...FLAT, origin: [Number.NaN, 0, 0] }, sides: SIDES.slice(0, 2), crown: 5 })],
    ["boundary: not supported yet: a crown on a patch through three or four curves (it is the flat patch of its sides)", (k) => k.take({ op: "boundaryLoop", frame: { ...FLAT, origin: [Number.NaN, 0, 0] }, sides: SIDES, crown: 1 })],
    ["ruled: pick the edges of a chain", (k, wall) => k.take({ op: "ruled", source: wall, edges: [], options: { ...RULED, mode: { kind: "direction", direction: [Number.NaN, 0, 0] } } })],
    ["ruled: the distance must be positive and finite", (k, wall) => k.take({ op: "ruled", source: wall, edges: [TOP], options: { ...RULED, distance: -5, mode: { kind: "direction", direction: [Number.NaN, 0, 0] } } })],
    ["ruled: the distance must be positive and finite", (k, wall) => k.take({ op: "ruled", source: wall, edges: [TOP], options: { ...RULED, distance: -5, mode: { kind: "angle", angle: Number.NaN, reference: null } } })],
    ["ruled: the angle must be finite, a full turn at most", (k, wall) => k.take({ op: "ruled", source: wall, edges: [TOP], options: { ...RULED, mode: { kind: "angle", angle: 7, reference: [Number.NaN, 0, 0] } } })],
    // The sweep of the curves refuses, under the name of the operation that sweeps them.
    ["extrudeSheet: an empty chain", (k, wall) => k.take({ op: "trim", source: wall, tool: { kind: "curves", chains: [[]], frame: FLAT, along: [0, 0, 1] }, keep: { side: [0, 0, 1] } })],
    // Four edges that run smoothly on, along walls square to the plane they lie in: no height field, and no side to cut.
    ["patchEdges: the loop's edge could not be cut into sides to fill between", (k) => {
      const tube = k.take({ op: "extrudeSheet", chains: [TUBE], frame: FLAT, extent: up(10) });
      return k.take({ op: "patchEdges", sources: [tube], edges: tube.topology.edges.filter((e) => e.midpoint[2] > 9.9).map((e) => ({ at: e.midpoint, continuity: "g1" })), points: [], crown: 0 });
    }],
    // Numbers that count no face, which the module's own cannot be.
    ["reverseFaces: the body has no face -1 (it has 1)", (k, wall) => k.take({ op: "reverseFaces", source: wall, faces: [-1] })],
    ["untrim: the body has no face 1.5 (it has 1)", (k, wall) => k.take({ op: "untrim", source: wall, face: 1.5, holes: [], outer: true, inPlace: true })],
    ["match: the body has no face -1", (k, wall) => k.take({ op: "matchSurface", source: wall, face: -1, target: wall, edges: [TOP], order: "g1" })],
    ["fair: the body has no face -1 (it has 1)", (k, wall) => k.take({ op: "fairFaces", source: wall, faces: [-1], options: { strength: 0.5, iterations: 2, keepEdges: true, tolerance: 0.1 } })],
    ["trim: the tool body has no face -1", (k, wall) => k.take({ op: "trim", source: wall, tool: { kind: "surface", body: wall.body, face: -1 }, keep: { side: [0, 0, 1] } })],
    ["split: the tool body has no such face", (k, wall) => k.take({ op: "split", source: wall, cuts: [{ tool: { kind: "faces", body: wall.body, faces: [-1] }, role: "cut", refusal: null }] })],
  ];

  it("are refused", async () => {
    const k = await openModule();
    for (const [words, ask] of refusals) expect(refusalOf(() => ask(k, wallOf(k))), ask.toString()).toBe(words);
  });
});

describe("the module's surfaces", () => {
  it("take no notice of an angle that only a law strip has", async () => {
    const k = await openModule(), { body } = k.take({ op: "extend", source: wallOf(k), edges: [TOP], mode: "natural", limit: { distance: 5 }, options: { ...HOW, angle: Number.NaN } });
    expect(k.take({ op: "measure", body }).area_mm2).toBeCloseTo(300, 6);
  });

  it("draw a curve whose last piece has no weights of its own", async () => {
    // The pieces meet in a corner, so each grows a wall.
    const pieces: Vec2[][] = [[[0, 0], [5, 5], [10, 0]], [[10, 0], [15, 5], [20, 0]]];
    const k = await openModule();
    const [short, full] = [[[1, 1, 1]], [[1, 1, 1], [1, 1, 1]]].map((weights) => k.take({ op: "extrudeSheet", chains: [[{ kind: "bezier", from: [0, 0], to: [20, 0], pieces, weights, curveId: "b" }]], frame: FLAT, extent: up(10) }));
    expect(short!.topology).toEqual(full!.topology);
    expect(short!.topology.faces.length).toBe(2);
  });

  it("are refused after a crash under the names the app knows them by", async () => {
    const kernel = await openModule(), wall = wallOf(kernel), side = { source: wall, name: "a", keep: [0, 0, 0] } as const;
    failureOf(kernel, { op: "fail", how: "trap" });
    const calls: readonly (readonly [string, () => unknown])[] = [
      ["match", () => kernel.take({ op: "matchSurface", source: wall, face: 0, target: wall, edges: [TOP], order: "g1" })],
      ["fair", () => kernel.take({ op: "fairFaces", source: wall, faces: "all", options: { strength: 0.5, iterations: 2, keepEdges: true, tolerance: 0.1 } })],
      ["surfaceFillet", () => kernel.take({ op: "surfaceCorner", a: side, b: side, shape: { kind: "fillet", radius: 1 }, trim: "both" })],
      ["surfaceChamfer", () => kernel.take({ op: "surfaceCorner", a: side, b: side, shape: { kind: "chamfer", distance: 1, distance2: null, angle: null, flip: false }, trim: "both" })],
      ["boundary", () => kernel.take({ op: "boundaryLoop", frame: FLAT, sides: [], crown: 0 })],
      ["boundary", () => kernel.take({ op: "boundaryNetwork", u: [], v: [] })],
      ["revolve", () => kernel.take({ op: "revolveSheet", chains: [], frame: FLAT, axis: AXIS, span: { start: 0, sweep: 90 }, options: SHEET })],
      ["sweep", () => kernel.take({ op: "sweepSheet", chains: [], frame: FLAT, path: PATH, options: AHEAD })],
      ["loft", () => kernel.take({ op: "loftSheet", sections: [], options: SHEET })],
      ["split", () => kernel.take({ op: "joinLumps", lumps: [], edges: { source: [], cuts: [] } as never })],
    ];
    for (const [name, call] of calls) expect(call, name).toThrow(expect.objectContaining({ operation: name, inputSummary: "module state" }));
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
    const k = await openModule(), sheet = k.take({ op: "patchRegions", profiles: [profile], frame: FLAT }), target = k.take({ op: "extrudeSheet", chains: [line([0, 0], [20 / c, 0])], frame: tilted, extent: up(10) });
    const seam: Vec3 = [25, 10, 0], bytes = () => Buffer.from(k.writeBodies([sheet.body])).toString("base64");
    const before = bytes(), { body, topology } = k.take({ op: "matchSurface", source: sheet, face: 0, target, edges: [seam], order: "g1" });
    expect(bytes()).toBe(before);
    expect(topology.edges.map((e) => e.role)).toEqual(["open:patch", "open:patch#2", "open:patch#3", "open:patch#4", "open:patch#5", "open:patch#6", "patch|side:h2", "patch|side:l3"]);
    expect(k.take({ op: "measure", body }).area_mm2).toBeCloseTo(491.798194, 6);
  });

  it("take no notice of a taper, which a sheet has none of", async () => {
    const k = await openModule(), { body } = k.take({ op: "extrudeSheet", chains: [line([0, 0], [20, 0])], frame: FLAT, extent: { type: "span", low: 0, high: 10, taper: [Number.NaN, 0] } });
    expect(k.take({ op: "measure", body }).area_mm2).toBeCloseTo(200, 9);
  });

  it("refuse a cut along a curve without points, and to take apart two solids that share a face", async () => {
    const k = await openModule(), wall = wallOf(k);
    const bare = [{ kind: "bezier", curveId: "b", from: [10, -1], to: [10, 1], pieces: [] }] as const;
    expect(() => k.take({ op: "split", source: wall, cuts: [{ tool: { kind: "curves", chain: bare, frame: FLAT, extend: true }, role: "cut", refusal: null }] })).toThrow(/^extrudeSheet: piece b has a part without points/);
    // A box cut in two, its halves one body with the cut's face in both.
    const both = { body: savedBody(k, "halves_with_one_face"), topology: { faces: [], edges: [] } };
    expect(k.take({ op: "faceDescriptors", body: both.body }).length).toBe(11);
    expect(() => k.take({ op: "unstitch", source: both, faces: "all" })).toThrow(/^unstitch: two parts of the body share a face/);
  });

  // As the parts of a STEP assembly lie: OCCT finds no curves on a round face there for its edges, and adds some where it
  // repairs the face or joins it to another.
  it("leave a body that was placed as a whole as it was", async () => {
    // A rod drilled across, moved as a whole by (5, 6, 7).
    const k = await openModule(), body = savedBody(k, "placed_drilled_rod"), named = k.take({ op: "topology", body });
    const roles = ["rod:side", "rod:bottom", "rod:top", "hole:side", "hole:bottom"];
    const edges: Record<string, Vec3> = {
      "edge:0": [15, 6, 27], "edge:4": [5, 11, 30], "hole:bottom|hole:side": [5, 6, 24], "hole:side|rod:side": [4.124147144537893, 15.961570255196772, 24.130700136162446],
      "rod:bottom|rod:side": [-5, 6, 7], "rod:side|rod:top": [-5, 6, 47],
    };
    const topology: Topology = { faces: named.faces.map((f, i) => ({ ...f, role: roles[i]! })), edges: Object.entries(edges).map(([role, midpoint], index) => ({ index, role, midpoint })) };
    // The rod's wall with the hole's, which they share an edge with: open at both ends of the rod.
    const { taken } = k.take({ op: "unstitch", source: { body, topology }, faces: [0, 3] });
    const walls = k.take({ op: "stitch", parts: [taken], tolerance: 0, countSeams: false, staysSurface: true });
    const bytes = () => Buffer.from(k.writeBodies([walls.body])).toString("base64");
    const before = bytes(), rod = walls.topology.faces.find((f) => f.role === "rod:side")!.index;
    const rim = walls.topology.edges.find((e) => Math.abs(e.midpoint[2] - 47) < 1e-6)!.midpoint, hole = walls.topology.edges.find((e) => e.role.includes("rod:side") && e.role.includes("hole:side"))!.midpoint;
    const open = k.take({ op: "openEdges", body: walls.body }), area = (body: Body) => k.take({ op: "measure", body }).area_mm2!;
    const longer = k.take({ op: "extend", source: walls, edges: [rim], mode: "natural", limit: { distance: 4 }, options: HOW });
    expect(bytes()).toBe(before);
    expect(area(longer.body) - area(walls.body)).toBeCloseTo(2 * Math.PI * 10 * 4, 6);
    // The walls are still joined where the hole starts.
    expect(k.take({ op: "openEdges", body: longer.body })).toBe(open);
    const plane = { kind: "plane", origin: [5, 6, 40], normal: [0, 0, 1] } as const;
    const target = k.take({ op: "extrudeSheet", chains: [[{ kind: "circle", center: [5, 6], r: 10, curveId: "c" }]], frame: at([0, 0, 50]), extent: up(5) });
    const asks: Record<string, () => unknown> = {
      "untrim in place": () => k.take({ op: "untrim", source: walls, face: rod, holes: [hole], outer: false, inPlace: true }),
      untrim: () => k.take({ op: "untrim", source: walls, face: rod, holes: [hole], outer: false, inPlace: false }),
      stitch: () => k.take({ op: "stitch", parts: [walls, target], tolerance: 0.01, staysSurface: false, countSeams: false }),
      unstitch: () => k.take({ op: "unstitch", source: walls, faces: [rod] }),
      reverseFaces: () => k.take({ op: "reverseFaces", source: walls, faces: [rod] }),
      trim: () => k.take({ op: "trim", source: walls, tool: plane, keep: { side: [5, 6, 0] } }),
      split: () => k.take({ op: "split", source: walls, cuts: [{ tool: plane, role: "cut", refusal: null }] }),
      patchEdges: () => k.take({ op: "patchEdges", sources: [walls], edges: [{ at: rim, continuity: "g1" }], points: [], crown: 0.2 }),
      "extend as a strip": () => k.take({ op: "extend", source: walls, edges: [rim], mode: "law", limit: { distance: 4 }, options: { ...HOW, angle: 0.3 } }),
      "extend up to a plane": () => k.take({ op: "extend", source: walls, edges: [rim], mode: "natural", limit: { upTo: { ...plane, origin: [5, 6, 52] } }, options: HOW }),
      ruled: () => k.take({ op: "ruled", source: walls, edges: [rim], options: { distance: 3, mode: { kind: "tangent" }, face: null, flip: false, solid: false } }),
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

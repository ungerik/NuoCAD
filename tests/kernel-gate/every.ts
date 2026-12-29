// One call of every method of GeometryKernel, or a few where a method takes more than one form of an argument, each of a
// kind the app makes. The requests of NuoCAD's kernel module are checked with them (tests/kernel-api.test.ts), the
// harness's rules (tests/kernel-gate-families.test.ts), and in the kernel's lane the module (tests/kernel-module/). A new
// method of the interface gets its call here, or those tests fail.

import { meshBody } from "../../src/kernel/meshbody.js";
import type { Method } from "../../src/kernel/requests.js";
import { namedAs, type Frame, type GeometryKernel, type NamedBody, type Profile, type ProfileLoop, type ProfileSegment, type RoledBody, type Topology, type Vec2, type Vec3 } from "../../src/kernel/types.js";

export interface Call {
  readonly method: Method;
  readonly args: readonly unknown[];
  readonly result: unknown;
}

const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
const XZ: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
const at = (origin: Vec3, frame = XY): Frame => ({ ...frame, origin });
const line = (from: Vec2, to: Vec2, curveId: string): ProfileSegment => ({ kind: "line", from, to, curveId });
const rectangle = (x: number, y: number, w: number, h: number): ProfileLoop => {
  const corners: Vec2[] = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  return { segments: corners.map((c, i) => line(c, corners[(i + 1) % 4]!, `l${i}`)) };
};
const circle = (x: number, y: number, r: number, curveId = "c"): ProfileLoop => ({ segments: [{ kind: "circle", center: [x, y], r, curveId }] });
const region = (outer: ProfileLoop, area: number, holes: readonly ProfileLoop[] = []): Profile => ({ outer, holes, area });

const roled = (x: NamedBody): RoledBody => ({ body: x.body, faceRoles: x.topology.faces.map((f) => f.role) });
/** The middle of the edge between the faces of two roles, in either order. */
const edge = (t: Topology, a: string, b: string): Vec3 => t.edges.find((e) => e.role === `${a}|${b}` || e.role === `${b}|${a}`)!.midpoint;
/** The middle of the edge whose midpoint `is` picks. */
const edgeAt = (t: Topology, is: (p: Vec3) => boolean): Vec3 => t.edges.find((e) => is(e.midpoint))!.midpoint;
const face = (t: Topology, role: string): number => t.faces.find((f) => f.role === role)!.index;

export function everyCall(kernel: GeometryKernel, stepFile: Uint8Array): Call[] {
  const calls: Call[] = [];
  const call = <M extends Method>(method: M, ...args: Parameters<GeometryKernel[M]>): ReturnType<GeometryKernel[M]> => {
    const result = (kernel[method] as (...a: unknown[]) => unknown)(...args);
    calls.push({ method, args, result });
    return result as ReturnType<GeometryKernel[M]>;
  };

  // Solids
  const box = call("primitive", { kind: "box", size: [30, 20, 10] }, XY), { body, topology } = box;
  const pin = call("primitive", { kind: "cylinder", radius: 4, height: 30 }, at([15, 10, -5]));
  call("primitive", { kind: "sphere", radius: 3 }, XY);
  call("primitive", { kind: "torus", major: 8, minor: 2 }, XY);
  call("extrude", [region(rectangle(0, 0, 40, 30), 1200 - Math.PI * 25, [circle(20, 15, 5)])], XY, { type: "distance", distance: 10, direction: "positive" });
  call("extrude", [region(circle(0, 0, 5), 25 * Math.PI)], XY, { type: "span", low: -2, high: 8 });
  const cut = call("boolean", "cut", roled(box), [roled(pin)]), holed: NamedBody = { body: cut.body!, topology: cut.topology };
  call("lumps", holed.body);
  const moved = call("transform", body, [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 40]);
  const wall = holed.topology.faces.find((f) => f.role === "side")?.index ?? holed.topology.faces.findIndex((f) => Math.hypot(f.center[0] - 15, f.center[1] - 10) < 1e-6 && Math.abs(f.normal[2]) < 0.5);
  call("faceSetTool", holed.body, [wall], holed.topology.faces.map((f) => f.role));
  call("faceSetTool", body, [0], topology.faces.map((f) => f.role));
  call("faceSlab", body, [5, 5, 10], 0, 3);

  // What is read off a body
  call("measure", holed.body);
  call("topology", holed.body);
  call("tessellate", holed.body, "display", 0.1);
  call("tessellate", holed.body, "print", 0.1);
  call("triangles", holed.body, 0.1);
  const upright = edge(topology, "+x", "+y"), rim: Vec3 = edgeAt(holed.topology, (p) => Math.abs(Math.hypot(p[0] - 15, p[1] - 10) - 4) < 1e-6 && Math.abs(p[2] - 10) < 1e-6);
  call("edgeCurve", holed.body, rim);
  call("edgeCurve", body, [1, 1, 1]);
  call("edgePieces", holed.body, rim);
  call("edgesAt", body, upright);
  call("edgeEnds", holed.body);
  call("edgeTopology", holed.body);
  call("faceGeometry", holed.body, [3, 3, 10]);
  call("faceSurfaces", holed.body);
  call("faceDescriptors", holed.body);
  call("facesAt", body, upright);
  call("facesAt", body, [30.01, 5, 5], 0.05);
  call("facesAmong", holed.body, [0, 1, wall]);
  call("faceInside", holed.body, 0);
  call("faceNormal", body, face(topology, "+z"), [5, 5, 12]);
  call("faceNearest", body, face(topology, "+z"), [5, 5, 12]);
  const softened = call("fillet", body, [upright], 3, { topology, blend: namedAs("round") }, [body]);
  call("smoothFaces", softened.body, face(softened.topology, "+x"));
  call("holds", body, [1, 1, 1]);
  call("where", body, [[1, 1, 1], [0, 5, 5], [-5, 0, 0]]);
  call("meets", body, pin.body);
  call("distance", body, moved);
  call("distance", body, moved, [face(topology, "+z")], [0, 1], [0, 0, 3]);
  call("signedDistances", body, [[1, 5, 5], [-5, 5, 5]]);
  call("facesShare", holed.body, face(holed.topology, "+x"), body, face(topology, "+x"));
  call("faceStays", holed.body, face(holed.topology, "+x"), body, face(topology, "+x"), [{ body: holed.body, faces: [face(holed.topology, "+x")] }]);
  call("openEdges", body);

  // Rounds and walls
  call("fillet", body, "all", 1);
  call("fullRound", body, [face(topology, "+z"), face(topology, "+x"), face(topology, "-z")], { topology, blend: namedAs("round") });
  call("chamfer", body, [upright], { distance: 2, distance2: null, angle: null, flip: false, corner: "mitre" }, { topology, blend: namedAs("bevel") });
  call("chamfer", body, "all", { distance: 1, distance2: 2, angle: null, flip: true, corner: "chamfer" });
  call("shell", body, [face(topology, "+z")], { thickness: 2, direction: "inside", tangentChain: true }, { topology, inner: namedAs("inner"), opening: namedAs("opening") });
  call("draftFaces", body, topology, [{ index: face(topology, "+x"), pull: [0, 0, 1] }], { origin: [0, 0, 0], normal: [0, 0, 1] }, 5);
  call("offsetFaces", box, [face(topology, "+z")], 2, 0.01, false, false);

  // Sweeps
  const square = rectangle(-1, -1, 2, 2);
  call("sweep", square, { frame: XY, segments: [line([0, 0], [30, 0], "p")] }, [0, 0, 1]);
  call("sweepPath", { frame: at([0, 0, 0]), outer: circle(0, 0, 3, "side"), holes: [circle(0, 0, 2, "inner")], wallRole: { before: "", after: "" } }, { pieces: [{ kind: "line", from: [0, 0, 0], to: [0, 0, 20], curveId: "a" }, { kind: "arc", center: [10, 0, 20], x: [-1, 0, 0], y: [0, 0, 1], radius: 10, start: 0, end: 90, curveId: "b" }] }, "perpendicular");
  call("sweepPath", { frame: XY, outer: square, holes: [] }, { pieces: [{ kind: "line", from: [0, 0, 0], to: [0, 0, 20], curveId: "a" }] }, { direction: [1, 0, 0] }, 45, false);
  call("screwSweep", circle(20, 0, 2), XZ, { origin: [0, 0, 0], direction: [0, 0, 1] }, 8, 1.5);
  const axis = { origin: [0, 0] as Vec2, direction: [0, 1] as Vec2 }, off = region(rectangle(5, 0, 4, 6), 24);
  call("revolve", off.outer, XZ, axis, 90);
  call("revolveProfiles", [off], XZ, axis, { start: 10, sweep: 120 });
  call("revolveProfiles", [off], XZ, axis, { toPoint: [0, 9, 3] });
  call("loftProfiles", [{ frame: XY, profile: region(rectangle(0, 0, 10, 10), 100) }, { frame: at([0, 0, 15]), profile: region(rectangle(2, 2, 6, 6), 36) }]);
  call("loftProfiles", [{ frame: XY, profile: region(circle(0, 0, 5), 25 * Math.PI) }, { point: [0, 0, 12] }]);
  call("wrap", [region(rectangle(-2, -2, 4, 4), 16)], { origin: [10, 0, 10], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] }, { origin: [0, 0, 0], axis: [0, 0, 1], radius: 10 }, 9, 11);

  // Surface bodies
  const wire = [line([0, 0], [20, 0], "s1"), line([20, 0], [20, 15], "s2")];
  const sheet = call("extrudeSheet", [wire], XY, { type: "distance", distance: 10, direction: "positive" });
  call("revolveSheet", [[line([5, 0], [5, 8], "r")]], XZ, axis, { start: 0, sweep: 90 }, { faced: true, solid: false });
  call("sweepSheet", [[line([-2, 0], [2, 0], "w")]], { origin: [0, 0, 0], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] }, { frame: XY, segments: [line([0, 0], [30, 0], "p")] }, { orientation: "perpendicular", scale: 1.5, faced: true, solid: false });
  call("loftSheet", [{ frame: XY, chain: [line([0, 0], [10, 0], "a")] }, { frame: at([0, 5, 10]), chain: [line([0, 0], [10, 0], "b")] }], { faced: true, solid: false });
  call("thicken", sheet.body, 2, false, sheet.topology);
  const flat = call("patchRegions", [region(rectangle(0, 0, 20, 15), 300)], XY);
  call("stitch", [flat, sheet], 0.01, { countSeams: true });
  call("unstitch", box, [face(topology, "+z")]);
  call("reverseFaces", flat, "all");
  const top = call("unstitch", box, [0]).rest!;
  const open = [...top.topology.edges].filter((e) => Math.abs(e.midpoint[0] - topology.faces[0]!.center[0]) < 1e-6);
  call("patchEdges", [top], open.map((e) => ({ at: e.midpoint, continuity: "g0" as const })), [], 0);
  call("trim", flat, { kind: "plane", origin: [10, 0, 0], normal: [1, 0, 0] }, { side: [5, 5, 0] });
  call("trim", flat, { kind: "curves", chains: [[line([5, -5], [5, 20], "t")]], frame: XY, along: [0, 0, 1] }, { regions: [[1, 1, 0]] });
  const halves = call("split", box, [{ tool: { kind: "plane", origin: [10, 0, 0], normal: [1, 0, 0] }, role: "cut", refusal: null }]);
  call("joinLumps", [halves.lumps[0]!], halves.edges);
  const knife = call("extrudeSheet", [[line([10, -5], [10, 25], "k")]], at([0, 0, -5]), { type: "distance", distance: 20, direction: "positive" });
  call("split", box, [{ tool: { kind: "faces", body: knife.body, faces: "all" }, role: ["cut(k)"], refusal: "the tool does not cut it" }], ["+", "-"]);
  const pierced = call("patchRegions", [region(rectangle(0, 0, 20, 15), 300 - 9 * Math.PI, [circle(10, 7, 3)])], XY);
  call("untrim", pierced, 0, [edgeAt(pierced.topology, (p) => Math.abs(Math.hypot(p[0] - 10, p[1] - 7) - 3) < 1e-6)], false, true);
  const right = edgeAt(flat.topology, (p) => Math.abs(p[0] - 20) < 1e-6);
  call("extend", flat, [right], "natural", { distance: 5 }, { angle: 0, neighbours: false, solid: false });
  call("ruled", flat, [right], { distance: 6, mode: { kind: "normal" }, face: null, flip: false, solid: false });
  const other = call("patchRegions", [region(rectangle(30, 0, 20, 15), 300)], at([0, 0, 5]));
  const left = edgeAt(other.topology, (p) => Math.abs(p[0] - 30) < 1e-6);
  call("blend", { source: flat, edges: [right], continuity: "g1", seam: null }, { source: other, edges: [left], continuity: "g1", seam: null });
  call("boundaryLoop", XY, rectangle(0, 0, 10, 8).segments.map((s, i) => ({ chain: [s], label: `side ${i + 1}`, continuity: "g0" as const })), 0);
  const u = (y: number, z: number, label: string) => ({ frame: at([0, y, z], XZ), chain: [line([0, 0], [20, 0], label)], label });
  const YZ: Frame = { origin: [0, 0, 0], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] };
  const v = (x: number, label: string) => ({ frame: at([x, 0, 0], YZ), chain: [line([0, 0], [10, 4], label)], label });
  call("boundaryNetwork", [u(0, 0, "u1"), u(10, 4, "u2")], [v(0, "v1"), v(20, "v2")]);
  const floor = call("patchRegions", [region(rectangle(-20, -20, 40, 40), 1600)], XY);
  const upwards = call("patchRegions", [region(rectangle(-20, -20, 40, 40), 1600)], YZ);
  call("surfaceCorner", { source: floor, name: "Floor", keep: [10, 0, 0] }, { source: upwards, name: "Wall", keep: [0, 0, 10] }, { kind: "fillet", radius: 3 }, "both");
  call("matchSurface", flat, 0, other, [left], "g1");
  const curved = call("loftSheet", [0, 10, 20].map((z, i) => ({ frame: at([0, i === 1 ? 3 : 0, z]), chain: [{ kind: "bezier" as const, from: [0, 0] as Vec2, to: [20, 0] as Vec2, pieces: [[[0, 0], [7, 4 + i], [13, -4], [20, 0]] as Vec2[]], curveId: "b" }] })), { faced: true, solid: false });
  call("fairFaces", curved, "all", { strength: 0.5, iterations: 3, keepEdges: true, tolerance: 1 });

  // Files
  call("readStep", stepFile, "z", "part");
  call("writeStep", "Part", [{ name: "Block", body, look: { color: "#ff8800", opacity: 1 }, faces: [[0, { color: "#0000ff", opacity: 0.5 }]] }]);
  call("writeStepAssembly", [{ name: "Whole", bodies: [], children: [{ product: 1, placement: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0], name: "Block 1" }] }, { name: "Block", bodies: [{ name: "Block", body }], children: [] }], 0);
  const tetrahedron = meshBody({ positions: Float64Array.from([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
  call("meshToSolid", tetrahedron, 0.01);

  // Sections
  call("section", holed.body, at([0, 0, 5]));
  call("section", holed.body, at([0, 0, 5]), [30, 10, 5]);
  call("sectionRegions", holed.body, { origin: [0, 10, 0], normal: [0, 1, 0] });
  call("silhouette", holed.body, XZ);
  return calls;
}

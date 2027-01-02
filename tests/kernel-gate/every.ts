// One request of every operation, or a few where one takes more than one form of a field, each of a kind the app makes. The requests of NuoCAD's kernel module are checked with them (tests/kernel-api.test.ts), the
// harness's rules (tests/kernel-gate-families.test.ts), and in the kernel's lane the module (tests/kernel-module/). A new
// operation gets its request here, or those tests fail.

import { meshBody } from "../../src/kernel/meshbody.js";
import type { AnswerOf, Kernel, KernelRequest } from "../../src/kernel/kernel.js";
import { namedAs, type Frame, type NamedBody, type Profile, type ProfileLoop, type ProfileSegment, type RoledBody, type Topology, type Vec2, type Vec3 } from "../../src/kernel/types.js";

export interface Call {
  readonly request: KernelRequest;
  readonly answer: unknown;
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

export function everyCall(kernel: Kernel, stepFile: Uint8Array): Call[] {
  const calls: Call[] = [];
  const call = <const R extends KernelRequest>(request: R): AnswerOf<R> => {
    const answer = kernel.take(request);
    calls.push({ request, answer });
    return answer;
  };

  // Solids
  const box = call({ op: "primitive", solid: { kind: "box", size: [30, 20, 10] }, frame: XY }), { body, topology } = box;
  const pin = call({ op: "primitive", solid: { kind: "cylinder", radius: 4, height: 30 }, frame: at([15, 10, -5]) });
  call({ op: "primitive", solid: { kind: "sphere", radius: 3 }, frame: XY });
  call({ op: "primitive", solid: { kind: "torus", major: 8, minor: 2 }, frame: XY });
  call({ op: "extrude", profiles: [region(rectangle(0, 0, 40, 30), 1200 - Math.PI * 25, [circle(20, 15, 5)])], frame: XY, extent: { type: "distance", distance: 10, direction: "positive" } });
  call({ op: "extrude", profiles: [region(circle(0, 0, 5), 25 * Math.PI)], frame: XY, extent: { type: "span", low: -2, high: 8 } });
  call({ op: "checkTaper", profiles: [region(circle(0, 0, 5), 25 * Math.PI)], extent: { type: "span", low: 0, high: 12, taper: [0, -30] } });
  const cut = call({ op: "boolean", operation: "cut", target: roled(box), tools: [roled(pin)] }), holed: NamedBody = { body: cut.body!, topology: cut.topology };
  call({ op: "lumps", body: holed.body });
  const moved = call({ op: "transform", body, matrix: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 40] });
  const wall = holed.topology.faces.find((f) => f.role === "side")?.index ?? holed.topology.faces.findIndex((f) => Math.hypot(f.center[0] - 15, f.center[1] - 10) < 1e-6 && Math.abs(f.normal[2]) < 0.5);
  call({ op: "faceSetTool", body: holed.body, faces: [wall], roles: holed.topology.faces.map((f) => f.role) });
  call({ op: "faceSetTool", body, faces: [0], roles: topology.faces.map((f) => f.role) });
  call({ op: "faceSlab", body, at: [5, 5, 10], from: 0, to: 3 });

  // What is read off a body
  call({ op: "measure", body: holed.body });
  call({ op: "topology", body: holed.body });
  call({ op: "tessellate", body: holed.body, purpose: "display", tolerance: 0.1 });
  call({ op: "tessellate", body: holed.body, purpose: "print", tolerance: 0.1 });
  call({ op: "triangles", body: holed.body, tolerance: 0.1 });
  const upright = edge(topology, "+x", "+y"), rim: Vec3 = edgeAt(holed.topology, (p) => Math.abs(Math.hypot(p[0] - 15, p[1] - 10) - 4) < 1e-6 && Math.abs(p[2] - 10) < 1e-6);
  call({ op: "edgeCurve", body: holed.body, at: rim });
  call({ op: "edgeCurve", body, at: [1, 1, 1] });
  call({ op: "edgePieces", body: holed.body, at: rim });
  call({ op: "edgesAt", body, at: upright });
  call({ op: "edgeEnds", body: holed.body });
  call({ op: "edgeTopology", body: holed.body });
  call({ op: "faceGeometry", body: holed.body, at: [3, 3, 10] });
  call({ op: "faceSurfaces", body: holed.body });
  call({ op: "faceDescriptors", body: holed.body });
  call({ op: "facesAt", body, at: upright });
  call({ op: "facesAt", body, at: [30.01, 5, 5], within: 0.05 });
  call({ op: "facesAmong", body: holed.body, faces: [0, 1, wall] });
  call({ op: "faceInside", body: holed.body, face: 0 });
  call({ op: "faceNormal", body, face: face(topology, "+z"), at: [5, 5, 12] });
  call({ op: "faceNearest", body, face: face(topology, "+z"), at: [5, 5, 12] });
  const softened = call({ op: "fillet", body, edges: [upright], radius: 3, names: { topology, blend: namedAs("round") }, namedOn: [body] });
  call({ op: "smoothFaces", body: softened.body, face: face(softened.topology, "+x") });
  call({ op: "holds", body, at: [1, 1, 1] });
  call({ op: "where", body, points: [[1, 1, 1], [0, 5, 5], [-5, 0, 0]] });
  call({ op: "meets", a: body, b: pin.body });
  call({ op: "distance", a: body, b: moved });
  call({ op: "distance", a: body, b: moved, aFaces: [face(topology, "+z")], bFaces: [0, 1], shift: [0, 0, 3] });
  call({ op: "signedDistances", body, points: [[1, 5, 5], [-5, 5, 5]] });
  call({ op: "facesShare", a: holed.body, face: face(holed.topology, "+x"), b: body, other: face(topology, "+x") });
  call({ op: "faceStays", a: holed.body, face: face(holed.topology, "+x"), b: body, other: face(topology, "+x"), between: [{ body: holed.body, faces: [face(holed.topology, "+x")] }] });
  call({ op: "openEdges", body });

  // Rounds and walls
  call({ op: "fillet", body, edges: "all", radius: 1 });
  call({ op: "fullRound", body, faces: [face(topology, "+z"), face(topology, "+x"), face(topology, "-z")], names: { topology, blend: namedAs("round") } });
  call({ op: "chamfer", body, edges: [upright], size: { distance: 2, distance2: null, angle: null, flip: false, corner: "mitre" }, names: { topology, blend: namedAs("bevel") } });
  call({ op: "chamfer", body, edges: "all", size: { distance: 1, distance2: 2, angle: null, flip: true, corner: "chamfer" } });
  call({ op: "shell", body, open: [face(topology, "+z")], options: { thickness: 2, direction: "inside", tangentChain: true }, names: { topology, inner: namedAs("inner"), opening: namedAs("opening") } });
  call({ op: "draftFaces", source: { body, topology }, faces: [{ index: face(topology, "+x"), pull: [0, 0, 1] }], neutral: { origin: [0, 0, 0], normal: [0, 0, 1] }, angle: 5 });
  call({ op: "offsetFaces", source: box, faces: [face(topology, "+z")], distance: 2, tolerance: 0.01, chain: false, solid: false });

  // Sweeps
  const square = rectangle(-1, -1, 2, 2);
  call({ op: "sweep", section: square, path: { frame: XY, segments: [line([0, 0], [30, 0], "p")] }, binormal: [0, 0, 1] });
  call({ op: "sweepPath", section: { frame: at([0, 0, 0]), outer: circle(0, 0, 3, "side"), holes: [circle(0, 0, 2, "inner")], wallRole: { before: "", after: "" } }, path: { pieces: [{ kind: "line", from: [0, 0, 0], to: [0, 0, 20], curveId: "a" }, { kind: "arc", center: [10, 0, 20], x: [-1, 0, 0], y: [0, 0, 1], radius: 10, start: 0, end: 90, curveId: "b" }] }, orientation: "perpendicular" });
  call({ op: "sweepPath", section: { frame: XY, outer: square, holes: [] }, path: { pieces: [{ kind: "line", from: [0, 0, 0], to: [0, 0, 20], curveId: "a" }] }, orientation: { direction: [1, 0, 0] }, twist: 45 });
  call({ op: "checkSweep", section: { frame: XY, outer: circle(0, 0, 3, "side"), holes: [] }, path: { pieces: [{ kind: "line", from: [0, 0, 0], to: [0, 0, 20], curveId: "a" }, { kind: "arc", center: [2, 0, 20], x: [-1, 0, 0], y: [0, 0, 1], radius: 2, start: 0, end: 90, curveId: "b" }] }, orientation: "perpendicular" });
  call({ op: "screwSweep", section: circle(20, 0, 2), frame: XZ, axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, pitch: 8, turns: 1.5 });
  const axis = { origin: [0, 0] as Vec2, direction: [0, 1] as Vec2 }, off = region(rectangle(5, 0, 4, 6), 24);
  call({ op: "revolve", section: off.outer, frame: XZ, axis, angle: 90 });
  call({ op: "revolveProfiles", profiles: [off], frame: XZ, axis, span: { start: 10, sweep: 120 } });
  call({ op: "revolveProfiles", profiles: [off], frame: XZ, axis, span: { toPoint: [0, 9, 3] } });
  call({ op: "loftProfiles", sections: [{ frame: XY, profile: region(rectangle(0, 0, 10, 10), 100) }, { frame: at([0, 0, 15]), profile: region(rectangle(2, 2, 6, 6), 36) }] });
  call({ op: "loftProfiles", sections: [{ frame: XY, profile: region(circle(0, 0, 5), 25 * Math.PI) }, { point: [0, 0, 12] }] });
  call({ op: "wrap", profiles: [region(rectangle(-2, -2, 4, 4), 16)], frame: { origin: [10, 0, 10], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] }, wall: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 10 }, from: 9, to: 11 });

  // Surface bodies
  const wire = [line([0, 0], [20, 0], "s1"), line([20, 0], [20, 15], "s2")];
  const sheet = call({ op: "extrudeSheet", chains: [wire], frame: XY, extent: { type: "distance", distance: 10, direction: "positive" } });
  call({ op: "revolveSheet", chains: [[line([5, 0], [5, 8], "r")]], frame: XZ, axis, span: { start: 0, sweep: 90 }, options: { faced: true, solid: false } });
  call({ op: "sweepSheet", chains: [[line([-2, 0], [2, 0], "w")]], frame: { origin: [0, 0, 0], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] }, path: { frame: XY, segments: [line([0, 0], [30, 0], "p")] }, options: { orientation: "perpendicular", scale: 1.5, faced: true, solid: false } });
  call({ op: "loftSheet", sections: [{ frame: XY, chain: [line([0, 0], [10, 0], "a")] }, { frame: at([0, 5, 10]), chain: [line([0, 0], [10, 0], "b")] }], options: { faced: true, solid: false } });
  call({ op: "thicken", source: { body: sheet.body, topology: sheet.topology }, thickness: 2, symmetric: false });
  const flat = call({ op: "patchRegions", profiles: [region(rectangle(0, 0, 20, 15), 300)], frame: XY });
  call({ op: "stitch", parts: [flat, sheet], tolerance: 0.01, staysSurface: false, countSeams: true });
  call({ op: "unstitch", source: box, faces: [face(topology, "+z")] });
  call({ op: "reverseFaces", source: flat, faces: "all" });
  const top = call({ op: "unstitch", source: box, faces: [0] }).rest!;
  const open = [...top.topology.edges].filter((e) => Math.abs(e.midpoint[0] - topology.faces[0]!.center[0]) < 1e-6);
  call({ op: "patchEdges", sources: [top], edges: open.map((e) => ({ at: e.midpoint, continuity: "g0" as const })), points: [], crown: 0 });
  call({ op: "trim", source: flat, tool: { kind: "plane", origin: [10, 0, 0], normal: [1, 0, 0] }, keep: { side: [5, 5, 0] } });
  call({ op: "trim", source: flat, tool: { kind: "curves", chains: [[line([5, -5], [5, 20], "t")]], frame: XY, along: [0, 0, 1] }, keep: { regions: [[1, 1, 0]] } });
  const halves = call({ op: "split", source: box, cuts: [{ tool: { kind: "plane", origin: [10, 0, 0], normal: [1, 0, 0] }, role: "cut", refusal: null }] });
  call({ op: "joinLumps", lumps: [{ body: halves.lumps[0]!.body, faceRoles: halves.lumps[0]!.faceRoles }], edges: halves.edges });
  const knife = call({ op: "extrudeSheet", chains: [[line([10, -5], [10, 25], "k")]], frame: at([0, 0, -5]), extent: { type: "distance", distance: 20, direction: "positive" } });
  call({ op: "split", source: box, cuts: [{ tool: { kind: "faces", body: knife.body, faces: "all" }, role: ["cut(k)"], refusal: "the tool does not cut it" }], sides: ["+", "-"] });
  const pierced = call({ op: "patchRegions", profiles: [region(rectangle(0, 0, 20, 15), 300 - 9 * Math.PI, [circle(10, 7, 3)])], frame: XY });
  call({ op: "untrim", source: pierced, face: 0, holes: [edgeAt(pierced.topology, (p) => Math.abs(Math.hypot(p[0] - 10, p[1] - 7) - 3) < 1e-6)], outer: false, inPlace: true });
  const right = edgeAt(flat.topology, (p) => Math.abs(p[0] - 20) < 1e-6);
  call({ op: "extend", source: flat, edges: [right], mode: "natural", limit: { distance: 5 }, options: { angle: 0, neighbours: false, solid: false } });
  call({ op: "ruled", source: flat, edges: [right], options: { distance: 6, mode: { kind: "normal" }, face: null, flip: false, solid: false } });
  const other = call({ op: "patchRegions", profiles: [region(rectangle(30, 0, 20, 15), 300)], frame: at([0, 0, 5]) });
  const left = edgeAt(other.topology, (p) => Math.abs(p[0] - 30) < 1e-6);
  call({ op: "blend", from: { source: flat, edges: [right], continuity: "g1", seam: null }, to: { source: other, edges: [left], continuity: "g1", seam: null } });
  call({ op: "boundaryLoop", frame: XY, sides: rectangle(0, 0, 10, 8).segments.map((s, i) => ({ chain: [s], label: `side ${i + 1}`, continuity: "g0" as const })), crown: 0 });
  const u = (y: number, z: number, label: string) => ({ frame: at([0, y, z], XZ), chain: [line([0, 0], [20, 0], label)], label });
  const YZ: Frame = { origin: [0, 0, 0], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] };
  const v = (x: number, label: string) => ({ frame: at([x, 0, 0], YZ), chain: [line([0, 0], [10, 4], label)], label });
  call({ op: "boundaryNetwork", u: [u(0, 0, "u1"), u(10, 4, "u2")], v: [v(0, "v1"), v(20, "v2")] });
  const floor = call({ op: "patchRegions", profiles: [region(rectangle(-20, -20, 40, 40), 1600)], frame: XY });
  const upwards = call({ op: "patchRegions", profiles: [region(rectangle(-20, -20, 40, 40), 1600)], frame: YZ });
  call({ op: "surfaceCorner", a: { source: floor, name: "Floor", keep: [10, 0, 0] }, b: { source: upwards, name: "Wall", keep: [0, 0, 10] }, shape: { kind: "fillet", radius: 3 }, trim: "both" });
  call({ op: "matchSurface", source: flat, face: 0, target: other, edges: [left], order: "g1" });
  const curved = call({ op: "loftSheet", sections: [0, 10, 20].map((z, i) => ({ frame: at([0, i === 1 ? 3 : 0, z]), chain: [{ kind: "bezier" as const, from: [0, 0] as Vec2, to: [20, 0] as Vec2, pieces: [[[0, 0], [7, 4 + i], [13, -4], [20, 0]] as Vec2[]], curveId: "b" }] })), options: { faced: true, solid: false } });
  call({ op: "fairFaces", source: curved, faces: "all", options: { strength: 0.5, iterations: 3, keepEdges: true, tolerance: 1 } });

  // Files
  call({ op: "readStep", file: stepFile, up: "z", frame: "part" });
  call({ op: "writeStep", product: "Part", bodies: [{ name: "Block", body, look: { color: "#ff8800", opacity: 1 }, faces: [[0, { color: "#0000ff", opacity: 0.5 }]] }] });
  call({ op: "writeStepAssembly", products: [{ name: "Whole", bodies: [], children: [{ product: 1, placement: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0], name: "Block 1" }] }, { name: "Block", bodies: [{ name: "Block", body }], children: [] }], root: 0 });
  const tetrahedron = meshBody({ positions: Float64Array.from([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) });
  call({ op: "meshToSolid", mesh: tetrahedron.mesh, tolerance: 0.01 });

  // Sections
  call({ op: "section", body: holed.body, frame: at([0, 0, 5]) });
  call({ op: "section", body: holed.body, frame: at([0, 0, 5]), faceAt: [30, 10, 5] });
  call({ op: "sectionPieces", body: holed.body, plane: { origin: [0, 0, 5], normal: [0, 0.6, 0.8] } });
  call({ op: "sectionRegions", body: holed.body, plane: { origin: [0, 10, 0], normal: [0, 1, 0] } });
  call({ op: "silhouette", body: holed.body, frame: XZ });

  // Exact measuring
  call({ op: "edgeShapes", body: holed.body });
  call({ op: "faceForms", body: holed.body });
  call({ op: "faceForms", body: curved.body });
  call({ op: "sampleFaces", body: curved.body, faces: "all", across: 4 });
  call({ op: "faceNets", body: curved.body, faces: "all" });
  call({ op: "tightest", body: holed.body, faces: [0, wall], edges: [rim] });
  const arris = edgeAt(softened.topology, (p) => Math.abs(p[2] - 5) < 1e-6 && Math.abs(p[0] - 30) < 1e-6 && p[1] > 10);
  call({ op: "seams", body: softened.body, edges: [arris], samples: 3 });
  call({ op: "rays", body, rays: [{ from: [5, 5, 10], way: [0, 0, -1] }, { from: [5, 5, 20], way: [0, 0, 1] }], least: 1e-3 });
  call({ op: "crossings", a: { body, faces: [face(topology, "+z")] }, b: { body: knife.body, faces: [0] } });
  call({ op: "projectOnto", pieces: [{ kind: "line", from: [5, 5, 30], to: [20, 5, 30], curveId: "p" }], onto: { body, faces: [face(topology, "+z")] }, along: [0, 0, -1] });
  call({ op: "projectOnto", pieces: [{ kind: "line", from: [5, 5, 12], to: [20, 5, 12], curveId: "p" }], onto: { body, faces: [face(topology, "+z")] } });

  // Changing a finished body
  call({ op: "scale", body, about: [0, 0, 0], factors: [2, 2, 2] });
  call({ op: "scale", body: pin.body, about: [0, 0, 0], factors: [1, 2, 1] });
  call({ op: "removeFaces", source: holed, faces: [wall] });
  call({ op: "moveFaces", source: box, faces: [face(topology, "+z")], by: { kind: "offset", distance: 2 } });
  call({ op: "moveFaces", source: box, faces: [face(topology, "+x")], by: { kind: "onto", plane: { origin: [25, 0, 0], normal: [1, 0, 0.1] } } });
  call({ op: "moveFaces", source: box, faces: [face(topology, "+y")], by: { kind: "motion", matrix: [1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1, 0] } });
  call({ op: "splitFaces", source: box, faces: [face(topology, "+z")], tools: [{ kind: "plane", origin: [10, 0, 0], normal: [1, 0, 0] }] });
  call({ op: "splitFaces", source: box, faces: [face(topology, "+z")], tools: [{ kind: "curves", chain: [line([0, 5], [10, 5], "s")], frame: XY, extend: true }] });
  call({ op: "splitFaces", source: box, faces: [face(topology, "+z")], tools: [], laid: { pieces: [{ kind: "line", from: [-5, 5, 30], to: [40, 9, 30], curveId: "l" }], along: [0, 0, -1] } });
  call({ op: "carryBody", source: pin, by: { kind: "slide", along: [20, 0, 0] } });
  call({ op: "carryBody", source: box, by: { kind: "turn", axis: { origin: [40, 0, 0], direction: [0, 0, 1] }, angle: 90 } });
  call({ op: "repair", source: top, gap: 0.1, patchHoles: true });
  return calls;
}

// The same small design in any runtime: Node, Bun and a browser's worker (runtimes.check.ts). Every operation of the
// module's interface runs once, and one of them fails. What comes back is compared as text, so to the last bit.

import type { StartModule } from "../../src/kernel/client/instance.js";
import { initModuleKernel, type ModuleKernel } from "../../src/kernel/module.js";
import type { Answers, Profile, Request, RoledBody, Topology } from "../../src/kernel/generated/api.js";
import type { Body, Frame, Vec3 } from "../../src/kernel/types.js";

export const FLAT: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
export const at = (origin: Vec3): Frame => ({ ...FLAT, origin });

/** A rectangle with round holes. */
export function plate(width: number, depth: number, holes: readonly (readonly [x: number, y: number, r: number])[]): Profile {
  const corners = [[0, 0], [width, 0], [width, depth], [0, depth]] as const;
  return {
    outer: { segments: corners.map((from, i) => ({ kind: "line", from, to: corners[(i + 1) % 4]!, curveId: `l${i}` })) },
    holes: holes.map(([x, y, r], i) => ({ segments: [{ kind: "circle", center: [x, y], r, curveId: `c${i}` }] })),
    area: width * depth - holes.reduce((a, [, , r]) => a + Math.PI * r * r, 0),
  };
}

export type Op = keyof Answers;
export interface Step { readonly op: Op; readonly result: ReturnType<ModuleKernel["request"]> }

/** One request of each operation but the deliberate failures, with its answer. The requests are typed as they are. */
export function everyOperation(kernel: ModuleKernel, stepFile: Uint8Array): Step[] {
  const steps: Step[] = [];
  const ask = <R extends Request>(request: R): Answers[R["op"]] => {
    const result = kernel.request(request);
    steps.push({ op: request.op, result });
    if (!result.ok) throw new Error(`${request.op}: ${result.failure.detail}`);
    return result.value;
  };
  const roled = ({ body, topology }: { body: RoledBody["body"]; topology: Topology }): RoledBody => ({ body, faceRoles: topology.faces.map((f) => f.role) });
  const block = ask({ op: "primitive", solid: { kind: "box", size: [30, 20, 10] }, frame: FLAT });
  const pin = ask({ op: "primitive", solid: { kind: "cylinder", radius: 4, height: 30 }, frame: at([15, 10, -5]) });
  ask({ op: "primitive", solid: { kind: "sphere", radius: 3 }, frame: FLAT });
  ask({ op: "primitive", solid: { kind: "torus", major: 8, minor: 2 }, frame: FLAT });
  ask({ op: "extrude", profiles: [plate(40, 30, [[20, 15, 5]])], frame: FLAT, extent: { type: "distance", distance: 10, direction: "positive" } });
  const cut = ask({ op: "boolean", operation: "cut", target: roled(block), tools: [roled(pin)] });
  const body = cut.body!;
  const upright = cut.topology.edges.find((e) => e.role === "+x|+y")!;
  // One optional value given, one left out.
  ask({ op: "fillet", body, edges: [upright.midpoint], radius: 2, namedOn: [block.body] });
  ask({ op: "fillet", body, edges: "all", radius: 1, names: { topology: cut.topology, blend: { before: "round:", after: "" } } });
  const byRole = (t: Topology, role: string) => t.faces.find((f) => f.role === role)!;
  const [front, , end] = ["-y", "+y", "+x"].map((role) => byRole(block.topology, role).index);
  ask({ op: "chamfer", body, edges: [upright.midpoint], size: { distance: 1, distance2: 2, angle: null, flip: false, corner: "chamfer" }, namedOn: [block.body] });
  ask({ op: "fullRound", body: block.body, faces: [front!, end!, byRole(block.topology, "+y").index] });
  const hollow = ask({ op: "shell", body: block.body, open: [byRole(block.topology, "+z").index], options: { thickness: 1, direction: "inside", tangentChain: false } });
  ask({ op: "draftFaces", source: block, faces: [{ index: end!, pull: [0, 0, 1] }], neutral: { origin: [0, 0, 0], normal: [0, 0, 1] }, angle: 5 });
  const sheet = ask({ op: "offsetFaces", source: hollow, faces: [hollow.topology.faces[0]!.index], distance: 2, tolerance: 1e-4, chain: false, solid: false });
  ask({ op: "thicken", source: sheet, thickness: 1.5, symmetric: true });
  ask({ op: "tessellate", body, purpose: "display", tolerance: 0.1 });
  ask({ op: "tessellate", body, purpose: "print", tolerance: 0.1 });
  ask({ op: "measure", body });
  ask({ op: "topology", body });
  ask({ op: "faceSurfaces", body });
  ask({ op: "meets", a: body, b: pin.body });
  ask({ op: "transform", body, matrix: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0] });
  const top = (t: Topology) => t.faces.find((f) => f.normal[2] > 0.99)!.index;
  ask({ op: "facesShare", a: body, face: top(cut.topology), b: block.body, other: top(block.topology) });
  ask({ op: "faceStays", a: body, face: top(cut.topology), b: block.body, other: top(block.topology), between: [] });
  ask({ op: "lumps", body });
  // The hole's wall alone: with its two mouths closed, the space of the hole.
  const wall = cut.topology.faces.find((f) => f.role === "side")!.index;
  ask({ op: "faceSetTool", body, faces: [wall], roles: cut.topology.faces.map((f) => f.role) });
  ask({ op: "faceSlab", body, at: [3, 3, 10], from: 0, to: 2 });
  ask({ op: "triangles", body, tolerance: 0.1 });
  const rim: Vec3 = [19, 10, 10];
  ask({ op: "edgeCurve", body, at: upright.midpoint });
  ask({ op: "edgePieces", body, at: rim });
  ask({ op: "edgesAt", body, at: rim });
  ask({ op: "edgeEnds", body });
  ask({ op: "edgeTopology", body });
  ask({ op: "faceGeometry", body, at: [3, 3, 10] });
  ask({ op: "faceDescriptors", body });
  ask({ op: "facesAt", body, at: upright.midpoint });
  ask({ op: "facesAt", body, at: [30.01, 5, 5], within: 0.05 });
  ask({ op: "facesAmong", body, faces: [0, 1, 2] });
  ask({ op: "faceInside", body, face: 0 });
  ask({ op: "faceNormal", body, face: 0, at: [5, 5, 12] });
  ask({ op: "faceNearest", body, face: 0, at: [5, 5, 12] });
  ask({ op: "smoothFaces", body, face: 0 });
  ask({ op: "holds", body, at: [1, 1, 1] });
  ask({ op: "where", body, points: [[1, 1, 1], [0, 5, 5], [-5, 0, 0]] });
  ask({ op: "distance", a: body, b: pin.body });
  ask({ op: "distance", a: body, b: pin.body, aFaces: [0], bFaces: [0], shift: [0, 0, 3] });
  ask({ op: "signedDistances", body, points: [[1, 5, 5], [-5, 5, 5]] });
  ask({ op: "openEdges", body });
  const across: Frame = { origin: [0, 0, 0], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] }, axis = { origin: [0, 0], direction: [0, 1] } as const;
  const disc = (x: number, r: number) => ({ segments: [{ kind: "circle", center: [x, 0], r, curveId: "c" }] }) as const;
  const square = plate(4, 4, []), line = (from: Vec3, to: Vec3) => ({ kind: "line", from, to, curveId: "p" }) as const;
  ask({ op: "sweep", section: square.outer, path: { frame: FLAT, segments: [{ kind: "line", from: [0, 0], to: [30, 0], curveId: "p" }] }, binormal: [0, 0, 1] });
  // Round a corner, and twisted.
  ask({ op: "sweepPath", section: { frame: FLAT, outer: square.outer, holes: [] }, path: { pieces: [line([0, 0, 0], [0, 0, 20]), line([0, 0, 20], [20, 0, 20])] }, orientation: "perpendicular" });
  ask({ op: "sweepPath", section: { frame: FLAT, outer: square.outer, holes: [] }, path: { pieces: [line([2, 2, 0], [2, 2, 20])] }, orientation: "perpendicular", twist: 90 });
  ask({ op: "screwSweep", section: disc(20, 2), frame: across, axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, pitch: 8, turns: 1.5 });
  ask({ op: "revolve", section: disc(20, 2), frame: across, axis, angle: 90 });
  ask({ op: "revolveProfiles", profiles: [{ outer: disc(20, 2), holes: [disc(20, 1)], area: 3 * Math.PI }], frame: across, axis, span: { start: 10, sweep: 120 } });
  ask({ op: "loftProfiles", sections: [{ frame: FLAT, profile: square }, { frame: at([1, 1, 15]), profile: plate(2, 2, []) }] });
  ask({ op: "loftProfiles", sections: [{ frame: FLAT, profile: square }, { point: [2, 2, 12] }] });
  ask({ op: "wrap", profiles: [square], frame: { ...across, origin: [10, 0, 10] }, wall: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 10 }, from: 9, to: 11 });
  ask({ op: "readStep", file: stepFile, up: "z", frame: "part" });
  const painted = { color: "#ff8800", opacity: 0.5 };
  const tetrahedron = { positions: Float64Array.from([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]), indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]) };
  ask({ op: "writeStep", product: "Part", bodies: [{ name: "Bohrung ⌀8", body, look: painted, faces: [[0, painted]] }, { name: "Mesh", body: tetrahedron }] });
  const block1 = { product: 1, placement: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0], name: "Block 1" };
  ask({ op: "writeStepAssembly", products: [{ name: "Whole", bodies: [], children: [block1] }, { name: "Block", bodies: [{ name: "Block", body: block.body }], children: [] }], root: 0 });
  ask({ op: "meshToSolid", mesh: tetrahedron, tolerance: 0.01 });
  ask({ op: "section", body, frame: at([0, 0, 5]) });
  ask({ op: "sectionRegions", body, plane: { origin: [0, 10, 0], normal: [0, 1, 0] } });
  ask({ op: "silhouette", body, frame: FLAT });
  const bytes = ask({ op: "writeBodies", bodies: [body, block.body] });
  ask({ op: "readBodies", file: bytes });
  return steps;
}

/** A STEP file from its data on: its header holds the time it was written. */
const written = (file: Uint8Array): string => new TextDecoder().decode(file).replace(/^.*?(?=DATA;)/s, "");

/** What `everyOperation` answered and one failure said, without what differs from run to run: times and memory. */
export async function exercise(start: StartModule, stepFile: Uint8Array, wasm?: WebAssembly.Module): Promise<string> {
  const kernel = await initModuleKernel(start, wasm ? { module: wasm } : {});
  const steps = everyOperation(kernel, stepFile).map(({ op, result }) => {
    if (!result.ok) throw new Error(op);
    const { value, history } = result;
    return { op, value: op.startsWith("writeStep") ? written(value as Uint8Array) : value, history };
  });
  const cube: { body: Body } = kernel.primitive({ kind: "box", size: [10, 10, 10] }, FLAT);
  let said = "";
  try {
    kernel.fillet(cube.body, "all", 50);
  } catch (e) {
    said = (e as Error).message;
  }
  const words = (_: string, v: unknown) => (v instanceof Float32Array || v instanceof Float64Array || v instanceof Uint32Array || v instanceof Uint8Array ? [...v] : v);
  return JSON.stringify({ build: kernel.instance.build.id, steps, said }, words);
}

// Cases the frozen set does not hold, on today's adapter and on the module: the names and the refusals have to be the same.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { makeCompound, makeLine, type Shape3D } from "replicad";
import { initReplicadKernel } from "../../src/kernel/replicad.js";
import { KernelFailure, type Body, type FaceSetTool, type GeometryKernel, type ProfileLoop, type RoledBody, type Topology, type Vec2, type Vec3 } from "../../src/kernel/types.js";
import { meshBody } from "../../src/kernel/meshbody.js";
import type { ModuleMethod } from "../../src/kernel/module.js";
import { at, FLAT, plate } from "./exercise.js";
import { PilotCadOps } from "../../src/ops/cadops.js";
import type { ReplayState } from "../../src/ops/replay.js";
import { bytesOf } from "../kernel-gate/carried.js";
import { meta, must, solver } from "../support.js";
import { openModule } from "./module.js";

type Slice = Pick<GeometryKernel, ModuleMethod>;
const own = await openModule();
const replicad = await initReplicadKernel(), kernels: readonly Slice[] = [replicad, own];
/** A body of today's adapter on each of the two. */
const handed = (body: Body): readonly Body[] => [body, own.readBodies(bytesOf([body]), { apart: true })[0]!];

const roled = ({ body, topology }: { body: RoledBody["body"]; topology: Topology }, prefix = ""): RoledBody => ({ body, faceRoles: topology.faces.map((f) => `${prefix}${f.role}`) });
/** What `f` answers on both, or the sentence it ends in. */
const both = (f: (kernel: Slice) => unknown) => kernels.map((k) => {
  try {
    return f(k);
  } catch (e) {
    if (!(e instanceof KernelFailure)) throw e;
    return e.message;
  }
});

describe("beside today's adapter", () => {
  it.each(["join", "cut", "intersect"] as const)("names the faces of a %s of two bodies that share a part of a ring", (operation) => {
    const [today, module] = both((k) => {
      const ring = k.primitive({ kind: "torus", major: 20, minor: 5 }, FLAT), block = k.primitive({ kind: "box", size: [60, 30, 4] }, at([-30, 0, -2]));
      const joined = k.boolean("join", roled(ring), [roled(block, "block:")]);
      const whole = { body: joined.body!, topology: joined.topology };
      // The round leaves the ring's faces as they are, so the two bodies have them in common.
      const corner = whole.topology.edges.find((e) => Math.abs(Math.abs(e.midpoint[0]) - 30) < 1e-6 && Math.abs(e.midpoint[1] - 30) < 1e-6 && Math.abs(e.midpoint[2]) < 1e-6)!;
      const rounded = k.fillet(whole.body, [corner.midpoint], 3);
      const { topology, pieces } = k.boolean(operation, roled(rounded, "a:"), [roled(whole, "b:")]);
      return { pieces, names: topology.faces.map((f) => [f.role, f.also ?? []]) };
    });
    expect(module).toEqual(today);
  });

  it("refuses a midpoint that is no place, and a face that is none, in the same words", () => {
    const asked: ((k: Slice, box: RoledBody["body"]) => unknown)[] = [
      (k, box) => k.fillet(box, [[Number.NaN, 0, 5]], 1).topology,
      (k, box) => k.fillet(box, [[0, 0, 5], [Infinity, 0, 5]], 1).topology,
      (k, box) => k.facesShare(box, -1, box, 0),
      (k, box) => k.facesShare(box, 0, box, 1.5),
      (k, box) => k.faceStays(box, 0, box, 6, []),
      (k, box) => k.faceStays(box, 0, box, 0, [{ body: box, faces: [Number.NaN] }]),
      (k, box) => k.boolean("cut", { body: box, faceRoles: [] }, []),
      (k) => k.readStep(new Uint8Array(), "z"),
      // Two things wrong: the same one is named.
      (k) => k.boolean("cut", { body: meshBody({ positions: [], indices: [] } as never), faceRoles: [] }, []),
      (k) => k.readStep(new Uint8Array(), "x" as never),
      (k) => k.faceSlab(meshBody({ positions: [], indices: [] } as never), [0, 0, 0], 0, 0),
      (k) => k.faceSlab(meshBody({ positions: [], indices: [] } as never), [2e7, 0, 0], 0, 0),
      (k, box) => k.faceSlab(box, [2e7, 0, 0], 0, 0),
      (k, box) => k.faceSlab(box, [0, 0, 0], 0, 0),
      (k) => k.holds(meshBody({ positions: [], indices: [] } as never), [0, 0, 0]),
    ];
    for (const ask of asked) {
      const [today, module] = both((k) => ask(k, k.primitive({ kind: "box", size: [10, 10, 10] }, FLAT).body));
      expect(module, ask.toString()).toEqual(today);
      expect(module).toBeTypeOf("string");
    }
  });

  // A box of 40 × 30 × 20 on each, its faces in the order the kernel has them.
  const box = (k: Slice) => k.primitive({ kind: "box", size: [40, 30, 20] }, FLAT);
  type Box = ReturnType<typeof box>;
  const face = ({ topology }: Box, role: string) => topology.faces.find((f) => f.role === role)!.index;
  const size = { distance: 2, distance2: null, angle: null, flip: false, corner: "mitre" } as const;
  const walls = { thickness: 2, direction: "inside", tangentChain: false } as const;
  const level = { origin: [0, 0, 0], normal: [0, 0, 1] } as const;
  const all = (b: Box) => b.topology.faces.map((f) => f.index);
  const sheet = (k: Slice, b: Box) => k.offsetFaces(b, [face(b, "+z")], 1, 1e-4, false, false);

  it.each<[string, (k: Slice, b: Box) => unknown]>([
    ["a chamfer of no edge", (k, b) => k.chamfer(b.body, [], size)],
    ["a chamfer where no edge is", (k, b) => k.chamfer(b.body, [[1, 1, 1]], size)],
    ["a chamfer of no length", (k, b) => k.chamfer(b.body, "all", { ...size, distance: 0 })],
    ["a chamfer whose length is no number", (k, b) => k.chamfer(b.body, "all", { ...size, distance: NaN })],
    ["a chamfer whose second length is no number", (k, b) => k.chamfer(b.body, "all", { ...size, distance2: Infinity })],
    ["a chamfer at half a turn", (k, b) => k.chamfer(b.body, "all", { ...size, angle: Math.PI })],
    ["a chamfer at an angle that is no number", (k, b) => k.chamfer(b.body, "all", { ...size, angle: NaN })],
    ["a chamfer larger than the body", (k, b) => k.chamfer(b.body, "all", { ...size, distance: 25 })],
    ["a full round of one face three times", (k, b) => k.fullRound(b.body, [0, 0, 0])],
    ["a full round of a face the body lacks", (k, b) => k.fullRound(b.body, [0, 1, 99])],
    ["a shell with every face open", (k, b) => k.shell(b.body, all(b), walls)],
    ["a shell of a face the body lacks", (k, b) => k.shell(b.body, [7], walls)],
    ["a shell without a thickness", (k, b) => k.shell(b.body, [], { ...walls, thickness: 0 })],
    ["a shell whose thickness is no number", (k, b) => k.shell(b.body, [], { ...walls, thickness: NaN })],
    ["a shell that fills the body", (k, b) => k.shell(b.body, [], { ...walls, thickness: 10 })],
    ["a shell of a sheet", (k, b) => k.shell(sheet(k, b).body, [], walls)],
    ["a draft too steep", (k, b) => k.draftFaces(b.body, b.topology, [{ index: face(b, "+x"), pull: [0, 0, 1] }], level, 89.9)],
    ["a draft of a face square to its pull", (k, b) => k.draftFaces(b.body, b.topology, [{ index: face(b, "+z"), pull: [0, 0, 1] }], level, 5)],
    ["an offset of no face", (k, b) => k.offsetFaces(b, [], 1, 1e-4, false, false)],
    ["an offset of a face the body lacks", (k, b) => k.offsetFaces(b, [6], 1, 1e-4, false, false)],
    ["an offset by what is no number", (k, b) => k.offsetFaces(b, [0], NaN, 1e-4, false, false)],
    ["an offset too far", (k, b) => k.offsetFaces(b, [0], 1e8, 1e-4, false, false)],
    ["an offset without a tolerance", (k, b) => k.offsetFaces(b, [0], 1, 0, false, false)],
    ["an offset that folds a round", (k) => {
      const pin = k.primitive({ kind: "cylinder", radius: 3, height: 10 }, FLAT);
      return k.offsetFaces(pin, [pin.topology.faces.find((f) => f.role === "side")!.index], -3, 1e-4, false, false);
    }],
    ["a solid thickened", (k, b) => k.thicken(b.body, 1, false, b.topology)],
    ["a sheet thickened by nothing", (k, b) => {
      const s = sheet(k, b);
      return k.thicken(s.body, 0, false, s.topology);
    }],
    ["a sheet thickened by what is no number", (k, b) => {
      const s = sheet(k, b);
      return k.thicken(s.body, Infinity, true, s.topology);
    }],
  ])("refuses %s in the same words", (_, ask) => {
    const [today, module] = both((k) => ask(k, box(k)));
    expect(module).toEqual(today);
    expect(module).toBeTypeOf("string");
  });

  it("offsets by nothing and by a distance, open and closed, with the same names", () => {
    const [today, module] = both((k) => {
      const b = box(k);
      return [0, 2, -2].flatMap((distance) => [true, false].map((solid) => k.offsetFaces(b, all(b), distance, 1e-4, true, solid).topology.faces.map((f) => [f.role, f.center])));
    });
    expect(module).toEqual(today);
    expect(module).toHaveLength(6);
  });
});

describe("measure", () => {
  // The wall is a rational spline, so the faces are integrated one by one.
  it("counts the faces of a cylinder twice where a body holds it twice", () => {
    const step = fs.readFileSync(path.resolve(import.meta.dirname, "../fixtures/step/spline_cylinder.step"));
    const { shape } = replicad.readStep(step, "z").shapes[0]!.body as unknown as { shape: Shape3D };
    const twice = handed({ __brand: "Body", shape: makeCompound([shape.clone(), shape.clone()]) } as unknown as Body);
    for (const m of kernels.map((k, i) => k.measure(twice[i]!))) {
      expect(m.volume_mm3! / (2 * 6000 * Math.PI)).toBeCloseTo(1, 6);
      expect(m.area_mm2 / (2 * 1400 * Math.PI)).toBeCloseTo(1, 6);
    }
  });
});

describe("a face", () => {
  it("counted by −0 is the first", () => {
    const asked: ((k: Slice, box: Body, zero: number) => unknown)[] = [
      (k, box, zero) => k.faceInside(box, zero),
      (k, box, zero) => k.facesAmong(box, [zero, 1]),
      (k, box, zero) => k.smoothFaces(box, zero),
      (k, box, zero) => k.distance(box, box, [zero], [zero]),
      (k, box, zero) => k.facesShare(box, zero, box, zero),
      (k, box, zero) => k.faceStays(box, zero, box, zero, [{ body: box, faces: [zero] }]),
      (k, box, zero) => k.faceSetTool(box, [zero], []),
    ];
    for (const ask of asked) {
      const [today, module] = both((k) => ask(k, k.primitive({ kind: "box", size: [10, 10, 10] }, FLAT).body, -0));
      // As JSON: today's adapter answers with the −0 it was given.
      expect(JSON.parse(JSON.stringify(module)), ask.toString()).toEqual(JSON.parse(JSON.stringify(today)));
      expect(ask(own, own.primitive({ kind: "box", size: [10, 10, 10] }, FLAT).body, 0)).toEqual(module);
    }
  });

  it("of a compound that holds a solid twice is the one it counts, and a loose edge bounds none", () => {
    const shapeOf = (size: Vec3, corner: Vec3) => (replicad.primitive({ kind: "box", size }, at(corner)).body as unknown as { shape: Shape3D }).shape;
    const small = shapeOf([1, 1, 1], [0, 0, 0]), large = shapeOf([2, 2, 2], [5, 0, 0]);
    const compound = (...parts: unknown[]) => handed({ __brand: "Body", shape: makeCompound(parts as never) } as unknown as Body);
    const [twice, over] = compound(small.clone(), small.clone(), large.clone()) as [Body, Body];
    expect(own.facesAmong(over, [0, 6, 11])).toEqual(replicad.facesAmong(twice, [0, 6, 11]));
    expect(own.facesAmong(over, [6])[0]!.area).toBeCloseTo(4, 9);
    const loose = compound(small.clone(), makeLine([5, 0, 0], [6, 0, 0]));
    expect(kernels.map((k, i) => k.openEdges(loose[i]!))).toEqual([0, 0]);
  });

  it("beside the back walls of a groove in a corner is added in the same order every time", () => {
    const grooves = () => both((k) => {
      const plate = k.primitive({ kind: "box", size: [40, 40, 10] }, FLAT), groove = k.primitive({ kind: "box", size: [20, 20, 2] }, at([30, 30, 4]));
      const { body, topology } = k.boolean("cut", roled(plate), [roled(groove, "g:")]), roles = topology.faces.map((f) => f.role);
      const { tools, joins, added } = k.faceSetTool(body!, [roles.indexOf("g:-x"), roles.indexOf("g:-y")], roles) as FaceSetTool;
      return { joins, added, faces: tools.map((t) => t.faceRoles) };
    });
    for (let i = 0; i < 4; i++) {
      const [today, module] = grooves() as { added: number[] }[];
      expect(module).toEqual(today);
      expect(module!.added).toHaveLength(2);
    }
  });
});

// A twisted bar has the walls of a helical sweep, which no recorded part has beside a round.
describe("a round over helical walls", () => {
  const corners: Vec2[] = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
  const square: ProfileLoop = { segments: corners.map((from, i) => ({ kind: "line", from, to: corners[(i + 1) % 4]!, curveId: `c${i}` })) };
  it.each([["a notch it takes whole", "cut", 18.5, 3], ["a hole that reaches past it", "cut", 14, 7], ["a boss", "join", 18.5, 3]] as const)("does with %s what today's adapter does", { timeout: 600_000 }, (_, operation, low, length) => {
    const from: Vec3 = [20, 2, low];
    const bar = replicad.sweepPath({ frame: at(from), outer: square, holes: [] }, { pieces: [{ kind: "line", from, to: [20, 2, low + length], curveId: "p" }] }, "perpendicular", 300);
    const made = replicad.boolean(operation, roled(replicad.primitive({ kind: "box", size: [40, 40, 20] }, FLAT)), [roled(bar, "bar:")]);
    const bodies = handed(made.body!);
    const [today, module] = both((k) => {
      const { body, topology } = k.fillet(bodies[kernels.indexOf(k)]!, [[20, 0, 20]], 8, { topology: made.topology, blend: { before: "round:", after: "" } });
      return { roles: topology.faces.map((f) => f.role).sort(), volume: k.measure(body).volume_mm3!.toFixed(6) };
    });
    expect(module).toEqual(today);
    if (operation === "join") expect(module).toMatch(/runs over a boss \(bar:/);
    else expect((module as { roles: string[] }).roles.some((r) => r.startsWith("bar:"))).toBe(low === 14);
  });
});

// No recorded part has such walls where these operations measure or join, and they were refused before the module took them.
describe("a body with helical walls", () => {
  const corners: Vec2[] = [[-2, -2], [2, -2], [2, 2], [-2, 2]];
  const square: ProfileLoop = { segments: corners.map((from, i) => ({ kind: "line", from, to: corners[(i + 1) % 4]!, curveId: `c${i}` })) };
  const from: Vec3 = [20, 10, -1];
  const bar = replicad.sweepPath({ frame: at(from), outer: square, holes: [] }, { pieces: [{ kind: "line", from, to: [20, 10, 13], curveId: "p" }] }, "perpendicular", 60);
  const bored = replicad.boolean("cut", roled(replicad.primitive({ kind: "box", size: [40, 20, 12] }, FLAT)), [roled(bar, "bar:")]);
  const bodies = handed(bored.body!), names = bored.topology.faces.map((f) => f.role);
  const face = (role: string) => names.indexOf(role);
  const said = (k: Slice, made: { body: Body; topology: Topology }) => ({ names: made.topology.faces.map((f) => f.role), volume: k.measure(made.body).volume_mm3!.toFixed(5) });

  it.each<[string, (k: Slice, body: Body) => { body: Body; topology: Topology }]>([
    ["bevelled with mitred corners", (k, body) => k.chamfer(body, bored.topology.edges.filter((e) => e.midpoint[0] < 1e-6).map((e) => e.midpoint), { distance: 1, distance2: null, angle: null, flip: false, corner: "mitre" })],
    ["rounded over one end", (k, body) => k.fullRound(body, [face("-y"), face("+x"), face("+y")])],
    ["with a wall leaned", (k, body) => k.draftFaces(body, bored.topology, [{ index: face("+x"), pull: [0, 0, 1] }], { origin: [0, 0, 0], normal: [0, 0, 1] }, 5)],
  ])("is %s as today", (_, make) => {
    const [today, module] = both((k) => said(k, make(k, bodies[kernels.indexOf(k)]!)));
    expect(module).toEqual(today);
    expect(module).toHaveProperty("volume");
  });

  // The thickening reads a radius of next to nothing off such a wall, on both.
  it.each<[string, RegExp, (k: Slice, body: Body) => unknown]>([
    ["hollowed", /has a modeled thread or coil/, (k, body) => k.shell(body, [face("+z")], { thickness: 1, direction: "inside", tangentChain: false }).topology],
    ["thickened from one of them", /collapses bar:side/, (k, body) => {
      const sheet = k.offsetFaces({ body, topology: bored.topology }, [names.findIndex((n) => n.startsWith("bar:side"))], 0, 1e-4, false, false);
      return k.thicken(sheet.body, 0.5, false, sheet.topology).topology;
    }],
  ])("is refused being %s in today's words", (_, why, make) => {
    const [today, module] = both((k) => make(k, bodies[kernels.indexOf(k)]!));
    expect(module).toMatch(why);
    expect(module).toBe(today);
  });
});

// Merged, the walls of a round wire go round, and OCCT makes the surface they lie on periodic, which is the wire's own.
describe("a join that merges a coil's walls", () => {
  it("leaves the coil as it was", () => {
    const ops = new PilotCadOps(replicad, solver);
    must(ops.sketch.create({ plane: { origin: [0, 0, -5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a plane")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 19 }, meta(ops, "a shaft")));
    must(ops.solid.coil({ base: [0, 0, 1], diameter: 20, section_size: 2, revolutions: 3, pitch: 3 }, meta(ops, "a wire")));
    const bodies = [...(ops as unknown as { state: ReplayState }).state.bodies.values()].map((b) => b.body);
    const [shaft, wire] = own.readBodies(bytesOf(bodies), { apart: true });
    const bytes = () => [shaft!, wire!].map((b) => Buffer.from(own.writeBodies([b])).toString("base64")), before = bytes();
    const join = (k: Slice, [to, from]: readonly Body[]) => k.boolean("join", { body: to!, faceRoles: [] }, [{ body: from!, faceRoles: [] }]).topology.faces.length;
    expect(join(own, [shaft!, wire!])).toBe(join(replicad, bodies));
    expect(bytes()).toEqual(before);
  });
});

// What tests/tessellation.test.ts and tests/stl-export.test.ts make by hand round a replicad shape, asked for through the
// interface: those tests go with today's adapter (tests/kernel-gate/test-kinds.ts).
describe("a mesh for printing", () => {
  const box = (k: Slice, min: Vec3, max: Vec3) => k.primitive({ kind: "box", size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] }, at(min));
  const joined = (k: Slice, a: ReturnType<Slice["primitive"]>, b: ReturnType<Slice["primitive"]>) => k.boolean("join", roled(a), [roled(b, "b:")]).body!;

  it("is refused for two boxes joined at an edge, whose faces meet four at it", () => {
    const [today, module] = both((k) => k.tessellate(joined(k, box(k, [0, 0, 0], [10, 10, 10]), box(k, [10, 10, 0], [20, 20, 10])), "print"));
    expect(module).toMatch(/not closed: 0 open edges, 2 edges run twice the same way/);
    expect(module).toBe(today);
  });

  it("is refused for a sheet, which has a mesh for display", () => {
    const sheet = (k: Slice) => k.patchRegions([plate(10, 10, [])], FLAT).body;
    expect(both((k) => k.tessellate(sheet(k), "display").indices.length)).toEqual([6, 6]);
    const [today, module] = both((k) => k.tessellate(sheet(k), "print"));
    expect(module).toMatch(/^tessellate: the body is a surface body \(4 open edges\).*Thicken/);
    expect(module).toBe(today);
  });

  it("is refused for a speck that welding leaves empty", () => {
    const speck = (k: Slice) => k.primitive({ kind: "box", size: [1e-4, 1e-4, 1e-4] }, at([1000, 0, 0])).body;
    expect(both((k) => k.tessellate(speck(k), "display").indices.length)).toEqual([36, 36]);
    const [today, module] = both((k) => k.tessellate(speck(k), "print"));
    expect(module).toMatch(/the print mesh is empty/);
    expect(module).toBe(today);
  });

  it("keeps a low boss 10 m out, and is refused 100 m out", () => {
    const bossed = (k: Slice, x: number) => joined(k, box(k, [x, 0, 0], [x + 100, 100, 10]), box(k, [x + 40, 40, 10], [x + 60, 60, 10.3]));
    for (const x of [0, 1e4]) expect(both((k) => { const m = k.tessellate(bossed(k, x), "print"); return [m.positions.length / 3, m.indices.length]; })).toEqual([[16, 84], [16, 84]]);
    const [today, module] = both((k) => k.tessellate(bossed(k, 1e5), "print"));
    expect(module).toMatch(/too far from the origin to print within 0.01 mm/);
    expect(module).toBe(today);
  });
});

// Cases that no recorded part holds: the names, the numbers and the words of the refusals, written down here.

import { describe, expect, it } from "vitest";
import type { Body, FaceSetTool, ProfileLoop, Topology, Vec2, Vec3 } from "../../src/kernel/types.js";
import { meshBody } from "../../src/kernel/meshbody.js";
import { at, FLAT, plate, roled } from "./exercise.js";
import { DesignOps } from "../../src/ops/cadops.js";
import type { ReplayState } from "../../src/ops/replay.js";
import { meta, must, solver } from "../support.js";
import { openModule, refusalOf, savedBody } from "./module.js";

const k = await openModule();

describe("answers and refusals", () => {
  it.each([
    ["join", { pieces: 1, names: ["a:face:4 and b:block:+z#2", "a:face:10 and b:block:+y", "a:face:7 and b:block:-z#2", "a:face:8 and b:block:+x", "a:face:1 and b:block:-y#3", "a:face:0 and b:side", "a:face:6 and b:block:-z", "a:face:5 and b:block:+z", "a:face:2 and b:block:-y#2", "a:face:3 and b:block:-y", "a:face:9 and b:block:-x"] }],
    ["cut", { pieces: 0, names: [] }],
    ["intersect", { pieces: 1, names: ["a:face:4 and b:block:+z#2", "a:face:10 and b:block:+y", "a:blend(edge:27)", "a:face:9 and b:block:-x", "a:face:8 and b:block:+x", "a:face:3 and b:block:-y", "a:face:1 and b:block:-y#3", "a:face:0 and b:side", "a:face:7 and b:block:-z#2", "a:face:2 and b:block:-y#2", "a:face:5 and b:block:+z", "a:face:6 and b:block:-z"] }],
  ] as const)("names the faces of a %s of two bodies that share a part of a ring", (operation, names) => {
    const ring = k.take({ op: "primitive", solid: { kind: "torus", major: 20, minor: 5 }, frame: FLAT }), block = k.take({ op: "primitive", solid: { kind: "box", size: [60, 30, 4] }, frame: at([-30, 0, -2]) });
    const joined = k.take({ op: "boolean", operation: "join", target: roled(ring), tools: [roled(block, "block:")] });
    const whole = { body: joined.body!, topology: joined.topology };
    // The round leaves the ring's faces as they are, so the two bodies have them in common.
    const corner = whole.topology.edges.find((e) => Math.abs(Math.abs(e.midpoint[0]) - 30) < 1e-6 && Math.abs(e.midpoint[1] - 30) < 1e-6 && Math.abs(e.midpoint[2]) < 1e-6)!;
    const rounded = k.take({ op: "fillet", body: whole.body, edges: [corner.midpoint], radius: 3 });
    const { topology, pieces } = k.take({ op: "boolean", operation, target: roled(rounded, "a:"), tools: [roled(whole, "b:")] });
    expect({ pieces, names: topology.faces.map((f) => [f.role, ...(f.also ?? [])].join(" and ")) }).toEqual(names);
  });

  it("refuses a midpoint that is no place, and a face that is none", () => {
    const noMesh = meshBody({ positions: [], indices: [] } as never);
    const asked: readonly (readonly [string, (box: Body) => unknown])[] = [
      ["fillet: reference 1 of 1 names an edge the body no longer has (cut away by an earlier fillet or chamfer?)", (box) => k.take({ op: "fillet", body: box, edges: [[Number.NaN, 0, 5]], radius: 1 }).topology],
      ["fillet: reference 2 of 2 names an edge the body no longer has (cut away by an earlier fillet or chamfer?)", (box) => k.take({ op: "fillet", body: box, edges: [[0, 0, 5], [Infinity, 0, 5]], radius: 1 }).topology],
      ["facesShare: no such face", (box) => k.take({ op: "facesShare", a: box, face: -1, b: box, other: 0 })],
      ["facesShare: no such face", (box) => k.take({ op: "facesShare", a: box, face: 0, b: box, other: 1.5 })],
      ["faceStays: no such face", (box) => k.take({ op: "faceStays", a: box, face: 0, b: box, other: 6, between: [] })],
      ["faceStays: no such face", (box) => k.take({ op: "faceStays", a: box, face: 0, b: box, other: 0, between: [{ body: box, faces: [Number.NaN] }] })],
      ["boolean: no tool body to combine with", (box) => k.take({ op: "boolean", operation: "cut", target: { body: box, faceRoles: [] }, tools: [] })],
      ["readStep: the file is empty", () => k.take({ op: "readStep", file: new Uint8Array(), up: "z", frame: "file" })],
      // Two things wrong: the first is named.
      ["boolean: no tool body to combine with", () => k.take({ op: "boolean", operation: "cut", target: { body: noMesh, faceRoles: [] }, tools: [] })],
      ["readStep: the file is empty", () => k.take({ op: "readStep", file: new Uint8Array(), up: "x" as never, frame: "file" })],
      ["faceSlab: the slab must be at least 0.000001 mm thick", () => k.take({ op: "faceSlab", body: noMesh, at: [0, 0, 0], from: 0, to: 0 })],
      ["faceSlab: the offsets and the point must be finite and within ±10000000 mm", () => k.take({ op: "faceSlab", body: noMesh, at: [2e7, 0, 0], from: 0, to: 0 })],
      ["faceSlab: the offsets and the point must be finite and within ±10000000 mm", (box) => k.take({ op: "faceSlab", body: box, at: [2e7, 0, 0], from: 0, to: 0 })],
      ["faceSlab: the slab must be at least 0.000001 mm thick", (box) => k.take({ op: "faceSlab", body: box, at: [0, 0, 0], from: 0, to: 0 })],
      ["facesAt: facesAt needs a solid body; mesh bodies can only be moved, measured and exported", () => k.take({ op: "holds", body: noMesh, at: [0, 0, 0] })],
    ];
    for (const [words, ask] of asked) expect(refusalOf(() => ask(k.take({ op: "primitive", solid: { kind: "box", size: [10, 10, 10] }, frame: FLAT }).body)), ask.toString()).toBe(words);
  });

  const box = () => k.take({ op: "primitive", solid: { kind: "box", size: [40, 30, 20] }, frame: FLAT });
  type Box = ReturnType<typeof box>;
  const face = ({ topology }: Box, role: string) => topology.faces.find((f) => f.role === role)!.index;
  const size = { distance: 2, distance2: null, angle: null, flip: false, corner: "mitre" } as const;
  const walls = { thickness: 2, direction: "inside", tangentChain: false } as const;
  const level = { origin: [0, 0, 0], normal: [0, 0, 1] } as const;
  const all = (b: Box) => b.topology.faces.map((f) => f.index);
  const sheet = (b: Box) => k.take({ op: "offsetFaces", source: b, faces: [face(b, "+z")], distance: 1, tolerance: 1e-4, chain: false, solid: false });

  it.each<[string, string, (b: Box) => unknown]>([
    ["a chamfer of no edge", "chamfer: no edge to chamfer", (b) => k.take({ op: "chamfer", body: b.body, edges: [], size })],
    ["a chamfer where no edge is", "chamfer: reference 1 of 1 names an edge the body no longer has (cut away by an earlier fillet or chamfer?)", (b) => k.take({ op: "chamfer", body: b.body, edges: [[1, 1, 1]], size })],
    ["a chamfer of no length", "chamfer: a distance must be finite and at least 0.000001 mm", (b) => k.take({ op: "chamfer", body: b.body, edges: "all", size: { ...size, distance: 0 } })],
    ["a chamfer whose length is no number", "chamfer: a distance must be finite and at least 0.000001 mm", (b) => k.take({ op: "chamfer", body: b.body, edges: "all", size: { ...size, distance: NaN } })],
    ["a chamfer whose second length is no number", "chamfer: a distance must be finite and at least 0.000001 mm", (b) => k.take({ op: "chamfer", body: b.body, edges: "all", size: { ...size, distance2: Infinity } })],
    ["a chamfer at half a turn", "chamfer: the angle must be more than 0° and less than 180°", (b) => k.take({ op: "chamfer", body: b.body, edges: "all", size: { ...size, angle: Math.PI } })],
    ["a chamfer at an angle that is no number", "chamfer: the angle must be more than 0° and less than 180°", (b) => k.take({ op: "chamfer", body: b.body, edges: "all", size: { ...size, angle: NaN } })],
    ["a chamfer larger than the body", "chamfer: a chamfer of 25 mm does not fit at edge:1: it needs more room than the faces beside the edge have, or runs into another part of the body; make it smaller", (b) => k.take({ op: "chamfer", body: b.body, edges: "all", size: { ...size, distance: 25 } })],
    ["a full round of one face three times", "fullRound: a full round needs three distinct flat faces of one solid in order: a side, the end to round and the parallel side", (b) => k.take({ op: "fullRound", body: b.body, faces: [0, 0, 0] })],
    ["a full round of a face the body lacks", "fullRound: a full round needs three distinct flat faces of one solid in order: a side, the end to round and the parallel side", (b) => k.take({ op: "fullRound", body: b.body, faces: [0, 1, 99] })],
    ["a shell with every face open", "shell: opening every face leaves no walls: open fewer faces, or none for a closed hollow body", (b) => k.take({ op: "shell", body: b.body, open: all(b), options: walls })],
    ["a shell of a face the body lacks", "shell: the body has no face 7 (it has 6)", (b) => k.take({ op: "shell", body: b.body, open: [7], options: walls })],
    ["a shell without a thickness", "shell: the thickness must be finite and at least 0.001 mm", (b) => k.take({ op: "shell", body: b.body, open: [], options: { ...walls, thickness: 0 } })],
    ["a shell whose thickness is no number", "shell: the thickness must be finite and at least 0.001 mm", (b) => k.take({ op: "shell", body: b.body, open: [], options: { ...walls, thickness: NaN } })],
    ["a shell that fills the body", "shell: walls of 10 mm leave nothing to hollow out: they fill the body, which is nowhere thick enough for two of them and a cavity between; make them thinner", (b) => k.take({ op: "shell", body: b.body, open: [], options: { ...walls, thickness: 10 } })],
    ["a shell of a sheet", "shell: the body is a surface body (open edges), not a solid: thicken it first", (b) => k.take({ op: "shell", body: sheet(b).body, open: [], options: walls })],
    ["a draft too steep", "draft: the draft is too steep for the wall: its sides would meet, or run past an edge between them; use a smaller angle or a thicker wall", (b) => k.take({ op: "draftFaces", source: { body: b.body, topology: b.topology }, faces: [{ index: face(b, "+x"), pull: [0, 0, 1] }], neutral: level, angle: 89.9 })],
    ["a draft of a face square to its pull", "draft: the draft is too steep for the wall: its sides would meet, or run past an edge between them; use a smaller angle or a thicker wall", (b) => k.take({ op: "draftFaces", source: { body: b.body, topology: b.topology }, faces: [{ index: face(b, "+z"), pull: [0, 0, 1] }], neutral: level, angle: 5 })],
    ["an offset of no face", "offsetFaces: no face to offset", (b) => k.take({ op: "offsetFaces", source: b, faces: [], distance: 1, tolerance: 1e-4, chain: false, solid: false })],
    ["an offset of a face the body lacks", "offsetFaces: the body has no face 6 (it has 6)", (b) => k.take({ op: "offsetFaces", source: b, faces: [6], distance: 1, tolerance: 1e-4, chain: false, solid: false })],
    ["an offset by what is no number", "offsetFaces: the distance must be finite and within ±10000000 mm", (b) => k.take({ op: "offsetFaces", source: b, faces: [0], distance: NaN, tolerance: 1e-4, chain: false, solid: false })],
    ["an offset too far", "offsetFaces: the distance must be finite and within ±10000000 mm", (b) => k.take({ op: "offsetFaces", source: b, faces: [0], distance: 1e8, tolerance: 1e-4, chain: false, solid: false })],
    ["an offset without a tolerance", "offsetFaces: the tolerance must be a length above 0", (b) => k.take({ op: "offsetFaces", source: b, faces: [0], distance: 1, tolerance: 0, chain: false, solid: false })],
    ["an offset that folds a round", "offsetFaces: offsetting by -3 mm collapses side: the offset reaches the face's radius of curvature (3 mm) at (-3, 0, 5), so the face's offset would fold there; on that side the distance must be less than 3 mm", () => {
      const pin = k.take({ op: "primitive", solid: { kind: "cylinder", radius: 3, height: 10 }, frame: FLAT });
      return k.take({ op: "offsetFaces", source: pin, faces: [pin.topology.faces.find((f) => f.role === "side")!.index], distance: -3, tolerance: 1e-4, chain: false, solid: false });
    }],
    ["a solid thickened", "thicken: the body is a solid: Thicken makes a solid of a surface body", (b) => k.take({ op: "thicken", source: { body: b.body, topology: b.topology }, thickness: 1, symmetric: false })],
    ["a sheet thickened by nothing", "thicken: the thickness must be finite, at least 0.000001 mm either way and within ±10000000 mm", (b) => {
      const s = sheet(b);
      return k.take({ op: "thicken", source: { body: s.body, topology: s.topology }, thickness: 0, symmetric: false });
    }],
    ["a sheet thickened by what is no number", "thicken: the thickness must be finite, at least 0.000001 mm either way and within ±10000000 mm", (b) => {
      const s = sheet(b);
      return k.take({ op: "thicken", source: { body: s.body, topology: s.topology }, thickness: Infinity, symmetric: true });
    }],
  ])("refuses %s", (_, words, ask) => {
    expect(refusalOf(() => ask(box()))).toBe(words);
  });

  it("offsets by nothing and by a distance, open and closed, with the names of the faces", () => {
    for (const distance of [0, 2, -2]) for (const solid of [true, false]) {
      const b = box(), { faces } = k.take({ op: "offsetFaces", source: b, faces: all(b), distance, tolerance: 1e-4, chain: true, solid }).topology;
      const out = { "-x": [-distance, 15, 10], "+x": [40 + distance, 15, 10], "-y": [20, -distance, 10], "+y": [20, 30 + distance, 10], "-z": [20, 15, -distance], "+z": [20, 15, 20 + distance] } as Record<string, Vec3>;
      expect(faces.map((f) => f.role).sort()).toEqual(Object.keys(out).sort());
      for (const f of faces) expect(Math.hypot(...f.center.map((x, i) => x - out[f.role]![i]!)), f.role).toBeLessThan(1e-9);
    }
  });
});

describe("measure", () => {
  // The wall is a rational spline, so the faces are integrated one by one.
  it("counts the faces of a cylinder twice where a body holds it twice", () => {
    const m = k.take({ op: "measure", body: savedBody(k, "spline_cylinder_twice") });
    expect(m.volume_mm3! / (2 * 6000 * Math.PI)).toBeCloseTo(1, 6);
    expect(m.area_mm2 / (2 * 1400 * Math.PI)).toBeCloseTo(1, 6);
  });
});

describe("a face", () => {
  it("counted by −0 is the first", () => {
    const asked: ((box: Body, zero: number) => unknown)[] = [
      (box, zero) => k.take({ op: "faceInside", body: box, face: zero }),
      (box, zero) => k.take({ op: "facesAmong", body: box, faces: [zero, 1] }),
      (box, zero) => k.take({ op: "smoothFaces", body: box, face: zero }),
      (box, zero) => k.take({ op: "distance", a: box, b: box, aFaces: [zero], bFaces: [zero] }),
      (box, zero) => k.take({ op: "facesShare", a: box, face: zero, b: box, other: zero }),
      (box, zero) => k.take({ op: "faceStays", a: box, face: zero, b: box, other: zero, between: [{ body: box, faces: [zero] }] }),
      (box, zero) => k.take({ op: "faceSetTool", body: box, faces: [zero], roles: [] }),
    ];
    for (const ask of asked) {
      const [counted, first] = [-0, 0].map((zero) => ask(k.take({ op: "primitive", solid: { kind: "box", size: [10, 10, 10] }, frame: FLAT }).body, zero));
      expect(counted, ask.toString()).toEqual(first);
    }
  });

  it("of a compound that holds a solid twice is the one it counts, and a loose edge bounds none", () => {
    const body = savedBody(k, "cube_twice_and_another");
    expect(k.take({ op: "facesAmong", body, faces: [0, 6, 11] }).map((f) => Math.round(f.area * 1e9) / 1e9)).toEqual([1, 4, 4]);
    expect(k.take({ op: "openEdges", body })).toBe(0);
    expect(k.take({ op: "openEdges", body: savedBody(k, "box_and_loose_edge") })).toBe(0);
  });

  it("beside the back walls of a groove in a corner is added in the same order every time", () => {
    for (let i = 0; i < 4; i++) {
      const plate = k.take({ op: "primitive", solid: { kind: "box", size: [40, 40, 10] }, frame: FLAT }), groove = k.take({ op: "primitive", solid: { kind: "box", size: [20, 20, 2] }, frame: at([30, 30, 4]) });
      const { body, topology } = k.take({ op: "boolean", operation: "cut", target: roled(plate), tools: [roled(groove, "g:")] }), roles = topology.faces.map((f) => f.role);
      const { tools, joins, added } = k.take({ op: "faceSetTool", body: body!, faces: [roles.indexOf("g:-x"), roles.indexOf("g:-y")], roles }) as FaceSetTool;
      expect({ joins, added, faces: tools.map((t) => t.faceRoles) }).toEqual({ joins: false, added: [6, 8], faces: [["mouth(+y)", "mouth(+x)", "g:+z", "g:-x", "g:-z", "g:-y"]] });
    }
  });
});

// A twisted bar has the walls of a helical sweep, which no recorded part has beside a round.
describe("a round over helical walls", () => {
  const corners: Vec2[] = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
  const square: ProfileLoop = { segments: corners.map((from, i) => ({ kind: "line", from, to: corners[(i + 1) % 4]!, curveId: `c${i}` })) };
  /** A block with a twisted bar cut into it or joined to it at one edge. */
  const beside = (operation: "cut" | "join", low: number, length: number) => {
    const from: Vec3 = [20, 2, low];
    const bar = k.take({ op: "sweepPath", section: { frame: at(from), outer: square, holes: [] }, path: { pieces: [{ kind: "line", from, to: [20, 2, low + length], curveId: "p" }] }, orientation: "perpendicular", twist: 300 });
    return k.take({ op: "boolean", operation, target: roled(k.take({ op: "primitive", solid: { kind: "box", size: [40, 40, 20] }, frame: FLAT })), tools: [roled(bar, "bar:")] });
  };
  it.each([["a notch it takes whole", "cut", 18.5, 3, { roles: ["+x", "+y", "+z", "-x", "-y", "-z", "round:+z|-y"], volume: "31450.619298" }], ["a hole that reaches past it", "cut", 14, 7, { roles: ["+x", "+y", "+z", "-x", "-y", "-z", "bar:side:c0", "bar:side:c1", "bar:side:c2", "bar:side:c3", "bar:start", "round:+z|-y"], volume: "31447.343147" }]] as const)("goes over %s", { timeout: 600_000 }, (_, operation, low, length, answer) => {
    const made = beside(operation, low, length), { body, topology } = k.take({ op: "fillet", body: made.body!, edges: [[20, 0, 20]], radius: 8, names: { topology: made.topology, blend: { before: "round:", after: "" } } });
    expect({ roles: topology.faces.map((f) => f.role).sort(), volume: k.take({ op: "measure", body }).volume_mm3!.toFixed(6) }).toEqual(answer);
    expect(topology.faces.some((f) => f.role.startsWith("bar:"))).toBe(low === 14);
  });

  it("is refused over a boss", { timeout: 600_000 }, () => {
    const made = beside("join", 18.5, 3);
    expect(refusalOf(() => k.take({ op: "fillet", body: made.body!, edges: [[20, 0, 20]], radius: 8, names: { topology: made.topology, blend: { before: "round:", after: "" } } }))).toBe("fillet: a round of 8 mm does not fit at +z|-y: it runs over a boss (bar:side:c1), which would be lost; make it smaller, or make the boss after the fillet");
  });
});

// No recorded part has such walls where these operations measure or join.
describe("a body with helical walls", () => {
  const corners: Vec2[] = [[-2, -2], [2, -2], [2, 2], [-2, 2]];
  const square: ProfileLoop = { segments: corners.map((from, i) => ({ kind: "line", from, to: corners[(i + 1) % 4]!, curveId: `c${i}` })) };
  const from: Vec3 = [20, 10, -1];
  const bar = k.take({ op: "sweepPath", section: { frame: at(from), outer: square, holes: [] }, path: { pieces: [{ kind: "line", from, to: [20, 10, 13], curveId: "p" }] }, orientation: "perpendicular", twist: 60 });
  const bored = k.take({ op: "boolean", operation: "cut", target: roled(k.take({ op: "primitive", solid: { kind: "box", size: [40, 20, 12] }, frame: FLAT })), tools: [roled(bar, "bar:")] });
  const body = bored.body!, names = bored.topology.faces.map((f) => f.role);
  const face = (role: string) => names.indexOf(role);
  const said = (made: { body: Body; topology: Topology }) => ({ names: made.topology.faces.map((f) => f.role), volume: k.take({ op: "measure", body: made.body }).volume_mm3!.toFixed(5) });

  it.each<[string, { readonly names: readonly string[]; readonly volume: string }, () => { body: Body; topology: Topology }]>([
    ["bevelled with mitred corners", { names: ["face:0", "blend(edge:2)", "blend(edge:3)", "blend(edge:1)", "blend(edge:0)", "face:3", "face:4", "face:2", "face:1", "face:5", "face:6", "face:7", "face:8", "face:9"], volume: "9377.33333" }, () => k.take({ op: "chamfer", body, edges: bored.topology.edges.filter((e) => e.midpoint[0] < 1e-6).map((e) => e.midpoint), size: { distance: 1, distance2: null, angle: null, flip: false, corner: "mitre" } })],
    ["rounded over one end", { names: ["face:0", "face:4", "face:7", "face:8", "face:9", "face:6", "blend(face:5)", "face:3", "face:2", "face:1"], volume: "8892.95559" }, () => k.take({ op: "fullRound", body, faces: [face("-y"), face("+x"), face("+y")] })],
    ["with a wall leaned", { names: ["-x", "-y", "+z", "+y", "-z", "+x", "bar:side:c1", "bar:side:c2", "bar:side:c3", "bar:side:c0"], volume: "9282.01632" }, () => k.take({ op: "draftFaces", source: { body, topology: bored.topology }, faces: [{ index: face("+x"), pull: [0, 0, 1] }], neutral: { origin: [0, 0, 0], normal: [0, 0, 1] }, angle: 5 })],
  ])("is %s", (_, answer, make) => {
    expect(said(make())).toEqual(answer);
  });

  // The thickening reads a radius of next to nothing off such a wall.
  it.each<[string, string, () => unknown]>([
    ["hollowed", "shell: the body has a modeled thread or coil, whose faces the kernel cannot offset; shell it before the thread is cut", () => k.take({ op: "shell", body, open: [face("+z")], options: { thickness: 1, direction: "inside", tangentChain: false } }).topology],
    ["thickened from one of them", "thicken: thickening by 0.5 mm collapses bar:side:c1: the wall reaches the face's radius of curvature (about 1.13e-14 mm) at (21.7916, 11.1238, 2.0632), so the face's offset would fold there; on that side the wall must be thinner than about 1.13e-14 mm", () => {
      const sheet = k.take({ op: "offsetFaces", source: { body, topology: bored.topology }, faces: [names.findIndex((n) => n.startsWith("bar:side"))], distance: 0, tolerance: 1e-4, chain: false, solid: false });
      return k.take({ op: "thicken", source: { body: sheet.body, topology: sheet.topology }, thickness: 0.5, symmetric: false }).topology;
    }],
  ])("is refused being %s", (_, words, make) => {
    expect(refusalOf(make)).toBe(words);
  });
});

// Merged, the walls of a round wire go round, and OCCT makes the surface they lie on periodic, which is the wire's own.
describe("a join that merges a coil's walls", () => {
  it("leaves the coil as it was", () => {
    const ops = new DesignOps(k, solver);
    must(ops.sketch.create({ plane: { origin: [0, 0, -5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a plane")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 19 }, meta(ops, "a shaft")));
    must(ops.solid.coil({ base: [0, 0, 1], diameter: 20, section_size: 2, revolutions: 3, pitch: 3 }, meta(ops, "a wire")));
    const [shaft, wire] = [...(ops as unknown as { state: ReplayState }).state.bodies.values()].map((b) => b.body);
    const bytes = () => [shaft!, wire!].map((b) => Buffer.from(k.writeBodies([b])).toString("base64")), before = bytes();
    expect(k.take({ op: "boolean", operation: "join", target: { body: shaft!, faceRoles: [] }, tools: [{ body: wire!, faceRoles: [] }] }).topology.faces.length).toBe(11);
    expect(bytes()).toEqual(before);
  });
});

describe("a mesh for printing", () => {
  const box = (min: Vec3, max: Vec3) => k.take({ op: "primitive", solid: { kind: "box", size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] }, frame: at(min) });
  const joined = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) => k.take({ op: "boolean", operation: "join", target: roled(a), tools: [roled(b, "b:")] }).body!;

  it("is refused for two boxes joined at an edge, whose faces meet four at it", () => {
    expect(refusalOf(() => k.take({ op: "tessellate", body: joined(box([0, 0, 0], [10, 10, 10]), box([10, 10, 0], [20, 20, 10])), purpose: "print", tolerance: 0.01 }))).toBe("tessellate: the print mesh is not closed: 0 open edges, 2 edges run twice the same way");
  });

  it("is refused for a sheet, which has a mesh for display", () => {
    const sheet = k.take({ op: "patchRegions", profiles: [plate(10, 10, [])], frame: FLAT }).body;
    expect(k.take({ op: "tessellate", body: sheet, purpose: "display", tolerance: 0.01 }).indices.length).toBe(6);
    expect(refusalOf(() => k.take({ op: "tessellate", body: sheet, purpose: "print", tolerance: 0.01 }))).toBe("tessellate: the body is a surface body (4 open edges): it encloses no volume, so it has no closed print mesh; Thicken makes a solid of it");
  });

  it("is refused for a speck that welding leaves empty", () => {
    const speck = k.take({ op: "primitive", solid: { kind: "box", size: [1e-4, 1e-4, 1e-4] }, frame: at([1000, 0, 0]) }).body;
    expect(k.take({ op: "tessellate", body: speck, purpose: "display", tolerance: 0.01 }).indices.length).toBe(36);
    expect(refusalOf(() => k.take({ op: "tessellate", body: speck, purpose: "print", tolerance: 0.01 }))).toBe("tessellate: the print mesh is empty: welding left no triangles");
  });

  it("keeps a low boss 10 m out, and is refused 100 m out", () => {
    const bossed = (x: number) => joined(box([x, 0, 0], [x + 100, 100, 10]), box([x + 40, 40, 10], [x + 60, 60, 10.3]));
    for (const x of [0, 1e4]) {
      const m = k.take({ op: "tessellate", body: bossed(x), purpose: "print", tolerance: 0.01 });
      expect([m.positions.length / 3, m.indices.length]).toEqual([16, 84]);
    }
    expect(refusalOf(() => k.take({ op: "tessellate", body: bossed(1e5), purpose: "print", tolerance: 0.01 }))).toBe("tessellate: the body lies too far from the origin to print within 0.01 mm: its weld gap is 0.0477 mm; move it nearer the origin or ask for a coarser tolerance");
  });
});

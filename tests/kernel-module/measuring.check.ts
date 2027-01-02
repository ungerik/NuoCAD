// Exact measuring and changing of bodies, each against what geometry says it is: numbers worked out by hand, never read off
// the module.

import { describe, expect, it } from "vitest";
import type { Kernel } from "../../src/kernel/kernel.js";
import type { NamedBody, Topology, Vec2, Vec3 } from "../../src/kernel/types.js";
import { namedAs } from "../../src/kernel/types.js";
import { at, FLAT } from "./exercise.js";
import { openModule, refusalOf } from "./module.js";

const k: Kernel = await openModule();
const box = (x: number, y: number, z: number, origin: Vec3 = [0, 0, 0]): NamedBody => k.take({ op: "primitive", solid: { kind: "box", size: [x, y, z] }, frame: at(origin) });
const cylinder = (radius: number, height: number, origin: Vec3 = [0, 0, 0]): NamedBody => k.take({ op: "primitive", solid: { kind: "cylinder", radius, height }, frame: at(origin) });
const face = (t: Topology, role: string): number => t.faces.find((f) => f.role === role)!.index;
const edge = (t: Topology, a: string, b: string): Vec3 => t.edges.find((e) => e.role === `${a}|${b}` || e.role === `${b}|${a}`)!.midpoint;
const roled = (x: NamedBody) => ({ body: x.body, faceRoles: x.topology.faces.map((f) => f.role) });
const volume = (x: NamedBody): number => k.take({ op: "measure", body: x.body }).volume_mm3!;
const combined = (operation: "cut" | "join", a: NamedBody, b: NamedBody): NamedBody => {
  const made = k.take({ op: "boolean", operation, target: roled(a), tools: [roled(b)] });
  return { body: made.body!, topology: made.topology };
};
const named = (x: NamedBody) => x.topology.faces.map((f) => f.role).sort();
const rename = (x: NamedBody, from: string, to: string): NamedBody => ({ body: x.body, topology: { ...x.topology, faces: x.topology.faces.map((f) => (f.role === from ? { ...f, role: to } : f)) } });

const block = box(40, 30, 10);
const pin = rename(rename(rename(cylinder(5, 20, [20, 15, -5]), "side", "hole"), "top", "pin top"), "bottom", "pin bottom");
const drilled = combined("cut", block, pin);

/** A cone cut off: 6 wide at the bottom, 3 at the top, 4 high. */
const blunt = (): NamedBody => k.take({ op: "revolveProfiles", profiles: [{ outer: { segments: ([[0, 0], [6, 0], [3, 4], [0, 4]] as Vec2[]).map((p, i, all) => ({ kind: "line" as const, from: p, to: all[(i + 1) % 4]!, curveId: `c${i}` })) }, holes: [], area: 18 }], frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] }, axis: { origin: [0, 0], direction: [0, 1] }, span: { start: 0, sweep: 360 } });

describe("edges and faces as they are", () => {
  it("tells a box's edges and a hole's rims", () => {
    const edges = k.take({ op: "edgeShapes", body: drilled.body });
    expect(edges.filter((e) => e.kind === "line").map((e) => e.length).sort((a, b) => a - b)).toEqual([10, 10, 10, 10, 10, 30, 30, 30, 30, 40, 40, 40, 40].map((x) => expect.closeTo(x, 9)));
    const rims = edges.filter((e) => e.kind === "circle");
    expect(rims.map((e) => [e.radius, e.closed, e.length, e.axis!.origin.slice(0, 2)])).toEqual([0, 1].map(() => [expect.closeTo(5, 9), true, expect.closeTo(10 * Math.PI, 9), [expect.closeTo(20, 9), expect.closeTo(15, 9)]]));
    expect(rims.every((e) => e.faces.length === 2)).toBe(true);
  });
  it("tells a round face's sizes", () => {
    const forms = k.take({ op: "faceForms", body: drilled.body }), hole = forms[face(drilled.topology, "hole")]!, top = forms[face(drilled.topology, "+z")]!;
    expect(hole).toMatchObject({ kind: "cylinder", radius: expect.closeTo(5, 9), loops: 1, edges: 3, seams: 1, vertices: 2, area: expect.closeTo(100 * Math.PI, 6), curves: [{ kind: "circle", count: 2 }, { kind: "line", count: 1 }] });
    expect(hole.normal[2]).toBeCloseTo(0, 9);
    // The hole's wall looks at its axis.
    expect(hole.normal[0] * (20 - hole.at[0]) + hole.normal[1] * (15 - hole.at[1])).toBeCloseTo(5, 6);
    expect(top).toMatchObject({ kind: "plane", loops: 2, edges: 5, seams: 0, axis: null, net: null, area: expect.closeTo(1200 - 25 * Math.PI, 6) });
  });
  it("tells how far a face runs where a slant cuts it", () => {
    // The slant z = 24 + x/2 meets the wall of a post of radius 5 at most 26.5 up.
    const r = Math.sqrt(5), along: Vec3 = [2 / r, 0, 1 / r], up: Vec3 = [-1 / r, 0, 2 / r];
    const above = k.take({ op: "primitive", solid: { kind: "box", size: [40, 40, 40] }, frame: { origin: [-20 * along[0], -20, 24 - 20 * along[2]], xDir: along, yDir: [0, 1, 0], normal: up } });
    const post = combined("cut", cylinder(5, 40), rename(above, "-z", "slant"));
    const wall = k.take({ op: "faceForms", body: post.body }).find((f) => f.kind === "cylinder")!;
    const [low, high] = [...wall.domain[1]!].sort((a, b) => a - b);
    expect(high! - low!).toBeCloseTo(26.5, 6);
  });
  it("tells a cone's tip, a ball and a ring", () => {
    const cone = blunt();
    const side = k.take({ op: "faceForms", body: cone.body }).find((f) => f.kind === "cone")!;
    expect(side.axis!.origin.map((x) => Math.round(x * 1e6) / 1e6 + 0)).toEqual([0, 0, 8]);
    expect(side.axis!.direction[2]).toBeCloseTo(-1, 9);
    expect(side.halfAngle).toBeCloseTo((Math.atan(3 / 4) * 180) / Math.PI, 9);
    const ball = k.take({ op: "primitive", solid: { kind: "sphere", radius: 7 }, frame: at([1, 2, 3]) });
    expect(k.take({ op: "faceForms", body: ball.body })[0]).toMatchObject({ kind: "sphere", center: [1, 2, 3].map((x) => expect.closeTo(x, 9)), radius: 7 });
    const ring = k.take({ op: "primitive", solid: { kind: "torus", major: 20, minor: 4 }, frame: at([0, 0, 0]) });
    expect(k.take({ op: "faceForms", body: ring.body })[0]).toMatchObject({ kind: "torus", radius: 20, minor: 4 });
    const tight = k.take({ op: "tightest", body: ring.body, faces: [0], edges: [] }).faces[0]!;
    expect(tight.radius).toBeCloseTo(4, 9);
  });
});

describe("bends, seams and rays", () => {
  it("tells which way a round face bends", () => {
    const hole = face(drilled.topology, "hole");
    const [inside] = k.take({ op: "sampleFaces", body: drilled.body, faces: [hole], across: 3 }), outside = k.take({ op: "sampleFaces", body: pin.body, faces: [face(pin.topology, "hole")], across: 3 })[0]!;
    for (const s of inside!) expect(s.bends).toEqual([expect.closeTo(0.2, 9), expect.closeTo(0, 9)]);
    for (const s of outside) expect(s.bends).toEqual([expect.closeTo(0, 9), expect.closeTo(-0.2, 9)]);
  });
  it("gives a face's surface and borders without fitting anything", () => {
    const nets = k.take({ op: "faceNets", body: drilled.body, faces: "all" }), edges = k.take({ op: "edgeShapes", body: drilled.body }), hole = nets[face(drilled.topology, "hole")]!, top = nets[face(drilled.topology, "+z")]!;
    expect(hole).toMatchObject({ kind: "cylinder", reversed: true, offset: null, patches: [], place: { sizes: [expect.closeTo(5, 12), 0] } });
    expect(hole.place!.origin.slice(0, 2)).toEqual([expect.closeTo(20, 9), expect.closeTo(15, 9)]);
    expect(top).toMatchObject({ kind: "plane", reversed: false });
    // The surface at the middle of a border is the middle of its edge, on both faces of every edge.
    const place = ({ place: p }: typeof hole, u: number, v: number): Vec3 => [0, 1, 2].map((c) => (p!.sizes[0] ? p!.origin[c]! + p!.sizes[0] * (p!.x[c]! * Math.cos(u) + p!.y[c]! * Math.sin(u)) + p!.axis[c]! * v : p!.origin[c]! + p!.x[c]! * u + p!.y[c]! * v)) as unknown as Vec3;
    let looked = 0;
    for (const net of nets) for (const b of net.borders) for (const p of b.pieces) {
      if (p.from !== 0 || p.to !== 1) continue;
      const half = (p.kind === "round" ? p.start + p.end : 0) / 2, uv = p.kind === "round" ? [0, 1].map((c) => p.center[c]! + p.x[c]! * Math.cos(half) + p.y[c]! * Math.sin(half)) : p.points.length === 2 ? [0, 1].map((c) => (p.points[0]![c]! + p.points[1]![c]!) / 2) : null;
      if (!uv) continue;
      expect(place(net, uv[0]!, uv[1]!)).toEqual(edges[b.edge]!.mid.map((x) => expect.closeTo(x, 6)));
      looked++;
    }
    expect(looked).toBeGreaterThanOrEqual(28);
    // A ball's own patches there are none of: its place says all. A swept spline comes as patches with their weights.
    const wave = k.take({ op: "fillet", body: combined("join", cylinder(10, 60), rename(rename(rename(k.take({ op: "primitive", solid: { kind: "cylinder", radius: 6, height: 30 }, frame: { origin: [0, 0, 30], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] } }), "side", "arm"), "top", "arm top"), "bottom", "arm bottom")).body, edges: "all", radius: 0.5 });
    const free = k.take({ op: "faceNets", body: wave.body, faces: "all" }).filter((n) => n.patches.length);
    expect(free.length).toBeGreaterThan(0);
    for (const n of free) for (const p of n.patches) expect(p.points).toHaveLength((p.degree[0]! + 1) * (p.degree[1]! + 1));
  });
  it("finds an ellipse's tightest place, and none on a straight edge", () => {
    // A cylinder cut at 45° has an ellipse of 5 by 5√2 for its rim: its tightest radius is b²/a.
    const cut = k.take({ op: "trim", source: k.take({ op: "unstitch", source: cylinder(5, 30), faces: [face(cylinder(5, 30).topology, "side")] }).taken, tool: { kind: "plane", origin: [0, 0, 15], normal: [1, 0, 1] }, keep: { side: [0, 5, 1] } });
    const rim = k.take({ op: "edgeShapes", body: cut.body }).find((e) => e.length > 32 && e.kind !== "line")!;
    const tight = k.take({ op: "tightest", body: cut.body, faces: [], edges: [rim.mid] }).edges[0]!;
    expect(tight.radius).toBeCloseTo(25 / (5 * Math.SQRT2), 4);
    expect(k.take({ op: "tightest", body: block.body, faces: [0], edges: [edge(block.topology, "+x", "+y")] })).toEqual({ faces: [null], edges: [null] });
  });
  it("reads how a round runs into the faces beside it, and a sharp edge", () => {
    const at = edge(block.topology, "+x", "+y");
    const round = k.take({ op: "fillet", body: block.body, edges: [at], radius: 4, names: { topology: block.topology, blend: namedAs("round") }, namedOn: [block.body] });
    const seam = round.topology.edges.find((e) => Math.abs(e.midpoint[0] - 40) < 1e-6 && Math.abs(e.midpoint[1] - 26) < 1e-6 && Math.abs(e.midpoint[2] - 5) < 1e-6)!.midpoint;
    const [smooth, sharp] = k.take({ op: "seams", body: round.body, edges: [seam, edge(round.topology, "+x", "+z")], samples: 5 });
    for (const s of smooth!.stations) {
      expect(s.gap).toBeCloseTo(0, 6);
      expect(s.angle).toBeCloseTo(0, 6);
      expect([...s.bends!].sort((a, b) => a - b)).toEqual([expect.closeTo(-0.25, 6), expect.closeTo(0, 6)]);
      for (const c of [...s.changes!, ...s.rates!]) expect(c).toBeCloseTo(0, 3);
    }
    expect(sharp!.stations.every((s) => Math.abs(s.angle - 90) < 1e-6)).toBe(true);
  });
  it("sends rays through a plate and past it", () => {
    const hits = k.take({ op: "rays", body: drilled.body, rays: [{ from: [5, 5, 10], way: [0, 0, -2] }, { from: [20, 15, 20], way: [0, 0, -1] }, { from: [20, 15, 5], way: [1, 0, 0] }], least: 1e-3 });
    expect(hits[0]).toMatchObject({ distance: expect.closeTo(10, 9), face: face(drilled.topology, "-z") });
    expect(hits[1]).toBeNull();
    expect(hits[2]).toMatchObject({ distance: expect.closeTo(5, 9), face: face(drilled.topology, "hole") });
  });
});

describe("curves on faces", () => {
  it("finds where a tube and a plate meet", () => {
    const met = k.take({ op: "crossings", a: { body: block.body, faces: [face(block.topology, "+z")] }, b: { body: pin.body, faces: [face(pin.topology, "hole")] } });
    expect(met.flat().every((p) => p.kind === "arc" && Math.abs(p.radius - 5) < 1e-6 && Math.abs(p.center[2] - 10) < 1e-6)).toBe(true);
    expect(k.take({ op: "crossings", a: { body: block.body, faces: [face(block.topology, "+z")] }, b: { body: block.body, faces: [face(block.topology, "-z")] } })).toEqual([]);
  });
  it("lays a line onto a cylinder along a direction and square to it", () => {
    const post = cylinder(10, 40), side = face(post.topology, "side"), pieces = [{ kind: "line", from: [20, -5, 10], to: [20, 5, 30], curveId: "l" }] as const;
    const along = k.take({ op: "projectOnto", pieces, onto: { body: post.body, faces: [side] }, along: [-1, 0, 0] });
    // Once on the near side of the post, in two pieces as it crosses the wall's seam, and once on the far side.
    expect(along.length).toBe(3);
    const square = k.take({ op: "projectOnto", pieces, onto: { body: post.body, faces: [side] } });
    expect(square.length).toBe(2);
    for (const run of [...along, ...square]) for (const p of run) if (p.kind === "bezier") for (const end of [p.points[0]!, p.points.at(-1)!]) expect(Math.hypot(end[0], end[1])).toBeCloseTo(10, 4);
  });
});

describe("changing a finished body", () => {
  it("scales it alike and unlike", () => {
    const even = k.take({ op: "scale", body: drilled.body, about: [0, 0, 0], factors: [2, 2, 2] });
    expect(k.take({ op: "measure", body: even }).volume_mm3).toBeCloseTo(8 * volume(drilled), 4);
    expect(k.take({ op: "faceForms", body: even }).filter((f) => f.kind === "cylinder").map((f) => f.radius)).toEqual([expect.closeTo(10, 9)]);
    const uneven = k.take({ op: "scale", body: drilled.body, about: [20, 15, 0], factors: [1, 2, 0.5] });
    expect(k.take({ op: "measure", body: uneven }).volume_mm3! / volume(drilled)).toBeCloseTo(1, 4);
    expect(refusalOf(() => k.take({ op: "scale", body: block.body, about: [0, 0, 0], factors: [1, 0, 1] }))).toMatch(/every factor must be above 0/);
  });
  it("takes a hole, a round and a pocket away", () => {
    const filled = k.take({ op: "removeFaces", source: drilled, faces: [face(drilled.topology, "hole")] });
    expect(volume(filled)).toBeCloseTo(12000, 6);
    expect(named(filled)).toEqual(["+x", "+y", "+z", "-x", "-y", "-z"]);
    const at = edge(block.topology, "+x", "+y"), round = k.take({ op: "fillet", body: block.body, edges: [at], radius: 4, names: { topology: block.topology, blend: namedAs("round") }, namedOn: [block.body] });
    const blend = round.topology.faces.find((f) => f.role.startsWith("round"))!;
    const square = k.take({ op: "removeFaces", source: round, faces: [blend.index] });
    expect(volume(square)).toBeCloseTo(12000, 6);
    expect(refusalOf(() => k.take({ op: "removeFaces", source: block, faces: [face(block.topology, "+z")] }))).toMatch(/do not close the gap/);
  });
  it("moves flat faces in and out, and leans them", () => {
    const top = [face(drilled.topology, "+z")], own = volume(drilled), plan = 1200 - 25 * Math.PI;
    const up = k.take({ op: "moveFaces", source: drilled, faces: top, by: { kind: "offset", distance: 3 } });
    expect(volume(up)).toBeCloseTo(own + 3 * plan, 5);
    expect(named(up)).toEqual(named(drilled));
    const down = k.take({ op: "moveFaces", source: drilled, faces: top, by: { kind: "offset", distance: -4 } });
    expect(volume(down)).toBeCloseTo(own - 4 * plan, 5);
    expect(named(down)).toEqual(named(drilled));
    // Turned about the line x = 20 on top: as much is added as taken.
    const s = 0.1, c = Math.sqrt(1 - s * s);
    const leaned = k.take({ op: "moveFaces", source: drilled, faces: top, by: { kind: "motion", matrix: [c, 0, s, 20 - 20 * c - 10 * s, 0, 1, 0, 0, -s, 0, c, 10 + 20 * s - 10 * c] } });
    expect(volume(leaned)).toBeCloseTo(own, 4);
    expect(named(leaned)).toEqual(named(drilled));
    const onto = k.take({ op: "moveFaces", source: drilled, faces: top, by: { kind: "onto", plane: { origin: [0, 0, 25], normal: [0, 0, 1] } } });
    expect(volume(onto)).toBeCloseTo(own * 2.5, 4);
    expect(refusalOf(() => k.take({ op: "moveFaces", source: drilled, faces: top, by: { kind: "offset", distance: -10 } }))).toBeTruthy();
    // Slid along itself it stays; upright about the line y = 15 in it, it only crosses where it was.
    const slid = k.take({ op: "moveFaces", source: block, faces: top, by: { kind: "motion", matrix: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0] } });
    expect(volume(slid)).toBeCloseTo(volume(block), 6);
    for (const source of [block, drilled]) expect(refusalOf(() => k.take({ op: "moveFaces", source, faces: [face(source.topology, "+z")], by: { kind: "motion", matrix: [1, 0, 0, 0, 0, 0, -1, 25, 0, 1, 0, -5] } }))).toMatch(/do not reach its new place/);
  });
  it("widens and narrows a hole, and moves it", () => {
    const wall = [face(drilled.topology, "hole")];
    const narrow = k.take({ op: "moveFaces", source: drilled, faces: wall, by: { kind: "offset", distance: 2 } });
    expect(volume(narrow)).toBeCloseTo(12000 - 90 * Math.PI, 5);
    const wide = k.take({ op: "moveFaces", source: drilled, faces: wall, by: { kind: "offset", distance: -2 } });
    expect(volume(wide)).toBeCloseTo(12000 - 490 * Math.PI, 5);
    expect(named(wide)).toEqual(named(drilled));
    const shifted = k.take({ op: "moveFaces", source: drilled, faces: wall, by: { kind: "motion", matrix: [1, 0, 0, 3, 0, 1, 0, 0, 0, 0, 1, 0] } });
    expect(volume(shifted)).toBeCloseTo(volume(drilled), 5);
    expect(k.take({ op: "faceForms", body: shifted.body }).filter((f) => f.kind === "cylinder").map((f) => f.axis!.origin[0])).toEqual([expect.closeTo(23, 6)]);
    expect(refusalOf(() => k.take({ op: "moveFaces", source: drilled, faces: wall, by: { kind: "offset", distance: 6 } }))).toBeTruthy();
  });
  it("moves two faces at once, and refuses one beside a round", () => {
    const grown = k.take({ op: "moveFaces", source: block, faces: [face(block.topology, "+x"), face(block.topology, "+y")], by: { kind: "offset", distance: 5 } });
    expect(volume(grown)).toBeCloseTo(45 * 35 * 10, 5);
    const round = k.take({ op: "fillet", body: block.body, edges: [edge(block.topology, "+x", "+y")], radius: 4, names: { topology: block.topology, blend: namedAs("round") }, namedOn: [block.body] });
    expect(refusalOf(() => k.take({ op: "moveFaces", source: round, faces: [face(round.topology, "+x")], by: { kind: "offset", distance: 5 } }))).toMatch(/runs smoothly into/);
  });
  it("splits faces and keeps the body", () => {
    const halves = k.take({ op: "splitFaces", source: drilled, faces: [face(drilled.topology, "+z")], tools: [{ kind: "plane", origin: [8, 0, 0], normal: [1, 0, 0] }] });
    expect(volume(halves)).toBeCloseTo(volume(drilled), 6);
    expect(named(halves)).toEqual([...named(drilled), "+z#2"].sort());
    const forms = k.take({ op: "faceForms", body: halves.body }).filter((f) => f.kind === "plane" && Math.abs(f.normal[2] - 1) < 1e-9).map((f) => f.area).sort((a, b) => a - b);
    expect(forms).toEqual([expect.closeTo(240, 6), expect.closeTo(960 - 25 * Math.PI, 6)]);
    const ringed = k.take({ op: "splitFaces", source: block, faces: [face(block.topology, "+z")], tools: [{ kind: "curves", chain: [{ kind: "circle", center: [10, 10], r: 3, curveId: "c" }], frame: FLAT, extend: false }] });
    expect(ringed.topology.faces.length).toBe(7);
    const wall = k.take({ op: "splitFaces", source: pin, faces: [face(pin.topology, "hole")], tools: [{ kind: "plane", origin: [0, 0, 5], normal: [0, 0, 1] }] });
    expect(wall.topology.faces.length).toBe(4);
    expect(refusalOf(() => k.take({ op: "splitFaces", source: block, faces: [face(block.topology, "+z")], tools: [{ kind: "plane", origin: [0, 0, 5], normal: [0, 0, 1] }] }))).toMatch(/does not cross/);
  });
  it("splits a face along curves laid onto it", () => {
    const post = cylinder(10, 40), made = k.take({ op: "splitFaces", source: post, faces: [face(post.topology, "side")], tools: [], laid: { pieces: [{ kind: "arc", center: [0, 20, 20], x: [1, 0, 0], y: [0, 0, 1], radius: 5, start: 0, end: 360, curveId: "c" }], along: [0, -1, 0] } });
    // A round patch on the near side, and one on the far side.
    expect(named(made)).toEqual(["bottom", "side", "side#2", "side#3", "top"]);
    // Within what measuring such a patch, whose border is a curve fitted to the wall, allows: 2 parts in 100 000.
    expect(Math.abs(volume(made) / (4000 * Math.PI) - 1)).toBeLessThan(5e-5);
  });
  const ball = () => k.take({ op: "primitive", solid: { kind: "sphere", radius: 2 }, frame: at([20, 0, 0]) });
  it("carries bodies along a slide", () => {
    const slot = k.take({ op: "carryBody", source: cylinder(3, 20), by: { kind: "slide", along: [30, 0, 0] } });
    expect(volume(slot)).toBeCloseTo(20 * (180 + 9 * Math.PI), 5);
    const lean = k.take({ op: "carryBody", source: box(10, 10, 10), by: { kind: "slide", along: [5, 7, 3] } });
    // A block slid: itself and a slab off each of the three faces that lead.
    expect(volume(lean)).toBeCloseTo(1000 + 100 * (5 + 7 + 3), 5);
    const tube = k.take({ op: "carryBody", source: ball(), by: { kind: "slide", along: [0, 3, 4] } });
    expect(volume(tube)).toBeCloseTo(4 * Math.PI * 5 + (32 * Math.PI) / 3, 4);
  });
  it("carries bodies round a turn", () => {
    const ring = k.take({ op: "carryBody", source: ball(), by: { kind: "turn", axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, angle: 90 } });
    expect(volume(ring)).toBeCloseTo((2 * Math.PI ** 2 * 20 * 4) / 4 + (32 * Math.PI) / 3, 3);
    // A post off the axis sweeps a sector of a ring and its own two half rounds.
    const arch = k.take({ op: "carryBody", source: cylinder(3, 10, [20, 0, 0]), by: { kind: "turn", axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, angle: -90 } });
    expect(volume(arch)).toBeCloseTo(10 * ((Math.PI / 4) * (23 * 23 - 17 * 17) + 9 * Math.PI), 4);
    // A block turned round a corner of its own: a quarter disc of its diagonal and the block's two halves beside it.
    const swung = k.take({ op: "carryBody", source: box(10, 10, 5), by: { kind: "turn", axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, angle: 90 } });
    expect(volume(swung)).toBeCloseTo(5 * ((Math.PI / 4) * 200 + 100), 4);
  });
  it("carries a leaning cone and a ring along a slide, and a cone round its own axis", () => {
    // What a body without hollows sweeps on a slide: itself, and half of what its whole skin shows to the way.
    const [a, b, n] = [10, 4, 200000], around = Array.from({ length: n }, (_, i) => Math.abs(0.8 * a * Math.cos((2 * Math.PI * i) / n) + 0.6 * b)).reduce((x, y) => x + y, 0) / n;
    const cone = blunt(), leaning = k.take({ op: "carryBody", source: cone, by: { kind: "slide", along: [a, 0, b] } });
    expect(volume(leaning)).toBeCloseTo(volume(cone) + (Math.PI * (9 + 36) * b + 45 * Math.PI * around) / 2, 3);
    // Turned about its own axis a body sweeps nothing but itself.
    expect(volume(k.take({ op: "carryBody", source: cone, by: { kind: "turn", axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, angle: 50 } }))).toBeCloseTo(volume(cone), 6);
    const donut = k.take({ op: "primitive", solid: { kind: "torus", major: 20, minor: 4 }, frame: at([0, 0, 0]) });
    const lifted = k.take({ op: "carryBody", source: donut, by: { kind: "slide", along: [0, 0, 6] } });
    expect(volume(lifted)).toBeCloseTo(2 * Math.PI ** 2 * 20 * 16 + 6 * Math.PI * (24 * 24 - 16 * 16), 3);
  });
  it("carries a cutter with a rounded rim along a line and along an arc", () => {
    // A cutter with a rounded rim: what it shows to its way, times how far it goes, along a line and along an arc.
    const plain = cylinder(3, 10), rim = k.take({ op: "fillet", body: plain.body, edges: [edge(plain.topology, "bottom", "side")], radius: 1 }), shown = 60 - 2 * (1 - Math.PI / 4);
    expect(volume(k.take({ op: "carryBody", source: rim, by: { kind: "slide", along: [0, 7, 0] } }))).toBeCloseTo(volume(rim) + 7 * shown, 4);
    expect(volume(k.take({ op: "carryBody", source: rim, by: { kind: "turn", axis: { origin: [10, 0, 0], direction: [0, 0, 1] }, angle: 90 } }))).toBeCloseTo(volume(rim) + 5 * Math.PI * shown, 3);
  });
  it("closes an open box, and has nothing to do on a sound one", () => {
    const open = k.take({ op: "unstitch", source: block, faces: [face(block.topology, "+z")] }).rest!;
    const closed = k.take({ op: "repair", source: open, gap: 0.1, patchHoles: true });
    expect(closed.report).toMatchObject({ before: { closed: false, open: 4, faces: 5 }, after: { closed: true, valid: true, open: 0, faces: 6, volume: expect.closeTo(12000, 6) }, patched: 1, holes: [] });
    expect(closed.topology.faces.map((f) => f.role).sort()).toEqual(["+x", "+y", "-x", "-y", "-z", "patch"]);
    expect(refusalOf(() => k.take({ op: "repair", source: block, gap: 0.1, patchHoles: true }))).toMatch(/nothing to repair/);
  });
});

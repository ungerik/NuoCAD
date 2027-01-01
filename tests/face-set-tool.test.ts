// the kernel's faceSetTool: the pocket, hole or boss that picked faces of a solid close in, as a solid of its own
// (upstream solidcraft 0b976da3bc24, crates/kernel/src/modelling.rs face_set_tool). The volumes are those of upstream's
// CLI at that commit for a pattern of the same faces; where NuoCAD takes more picks than upstream, the test says so.

import { describe, expect, it } from "vitest";
import type { Body, FaceSetTool, ProfileSegment, Vec2, Vec3 } from "../src/kernel/types.js";
import { kernel } from "./support.js";

type Solid = ["box", Vec3, Vec3] | ["cylinder", number, number, Vec3];

const solid = (s: Solid) => {
  const corner = s[0] === "box" ? s[2] : s[3];
  const frame = { origin: corner, xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } as const;
  return kernel.take({ op: "primitive", solid: s[0] === "box" ? { kind: "box", size: s[1] } : { kind: "cylinder", radius: s[1], height: s[2] }, frame });
};
const roled = ({ body, topology }: ReturnType<typeof solid>) => ({ body, faceRoles: topology.faces.map((f) => f.role) });

/** A 120 x 120 x 10 plate (144000 mm³) with these solids cut out of it or joined to it, in order. */
function plate(...changes: ["cut" | "join", Solid][]): Body {
  let made = solid(["box", [120, 120, 10], [-60, -60, 0]]);
  for (const [operation, s] of changes) {
    const { body, topology } = kernel.take({ op: "boolean", operation, target: roled(made), tools: [roled(solid(s))] });
    made = { body: body!, topology };
  }
  return made.body;
}

/** The tool of the faces at `points`. */
function picked(body: Body, points: Vec3[]) {
  const roles = kernel.take({ op: "topology", body }).faces.map((f) => f.role);
  const faces = points.map((p) => {
    const at = kernel.take({ op: "facesAt", body, at: p });
    expect(at.length, `the pick at ${JSON.stringify(p)}`).toBe(1);
    return at[0]!;
  });
  return kernel.take({ op: "faceSetTool", body, faces, roles });
}

function tool(body: Body, points: Vec3[]): FaceSetTool & { volume: number } {
  const t = picked(body, points);
  if (typeof t === "string") throw new Error(`refused: ${t}`);
  for (const x of t.tools) {
    const faces = kernel.take({ op: "topology", body: x.body }).faces;
    expect(x.faceRoles.length).toBe(faces.length);
  }
  return { ...t, volume: t.tools.reduce((v, x) => v + kernel.take({ op: "measure", body: x.body }).volume_mm3!, 0) };
}

const POCKET: ["cut", Solid] = ["cut", ["box", [20, 10, 4], [30, -5, 6]]];
const floor: Vec3 = [40, 0, 6], left: Vec3 = [30, 0, 8], right: Vec3 = [50, 0, 8], front: Vec3 = [40, -5, 8], back: Vec3 = [40, 5, 8];

describe("the tool of picked faces", () => {
  it("is the space of a pocket", () => {
    const t = tool(plate(POCKET), [floor, left, right, front, back]);
    expect(t).toMatchObject({ joins: false, added: [] });
    expect(t.volume).toBeCloseTo(800, 6);
    expect(t.tools[0]!.faceRoles.filter((r) => r.startsWith("mouth("))).toHaveLength(1);
  });

  it("is the material of a boss", () => {
    const t = tool(plate(["join", ["box", [10, 10, 5], [35, -5, 10]]]), [[40, 0, 15], [35, 0, 12.5], [45, 0, 12.5], [40, -5, 12.5], [40, 5, 12.5]]);
    expect(t).toMatchObject({ joins: true, added: [] });
    expect(t.volume).toBeCloseTo(500, 6);
  });

  it("grows from one face to the pocket it is in and says how many faces it took", () => {
    const body = plate(POCKET);
    for (const [picks, added] of [[[floor], 4], [[left], 4], [[floor, left, right], 2], [[left, right], 3]] as [Vec3[], number][]) {
      const t = tool(body, picks);
      expect(t.added, JSON.stringify(picks)).toHaveLength(added);
      expect(t.tools).toHaveLength(1);
      expect(t.volume).toBeCloseTo(800, 6);
    }
  });

  it("closes a slot that runs out at the sides and a notch in a corner on the surfaces beside them", () => {
    const open = tool(plate(["cut", ["box", [20, 10, 4], [40, -5, 6]]]), [[50, 0, 6], [50, -5, 8], [50, 5, 8], [40, 0, 8]]);
    expect(open).toMatchObject({ joins: false, added: [] });
    expect(open.volume).toBeCloseTo(800, 6);
    const across = tool(plate(["cut", ["box", [120, 10, 4], [-60, -5, 6]]]), [[0, 0, 6], [0, -5, 8], [0, 5, 8]]);
    expect(across.volume).toBeCloseTo(4800, 6);
    const notch = tool(plate(["cut", ["box", [20, 20, 4], [40, -60, 6]]]), [[50, -50, 6], [40, -50, 8], [50, -40, 8]]);
    expect(notch.volume).toBeCloseTo(1600, 6);
  });

  it("is the hole of a wall, through, blind or below a counterbore", () => {
    const through = tool(plate(["cut", ["cylinder", 3, 10, [40, 0, 0]]]), [[43, 0, 5]]);
    expect(through.added).toEqual([]);
    expect(through.volume).toBeCloseTo(90 * Math.PI, 6);
    const blind = tool(plate(["cut", ["cylinder", 3, 4, [40, 0, 6]]]), [[43, 0, 8]]);
    expect(blind.added).toHaveLength(1);
    expect(blind.volume).toBeCloseTo(36 * Math.PI, 6);
    const stepped = plate(["cut", ["cylinder", 3, 10, [40, 0, 0]]], ["cut", ["cylinder", 6, 4, [40, 0, 6]]]);
    const small = tool(stepped, [[43, 0, 3]]);
    expect(small.added).toEqual([]);
    expect(small.volume).toBeCloseTo(54 * Math.PI, 6);
    const both = tool(stepped, [[46, 0, 8], [43, 0, 3]]);
    expect(both.added).toHaveLength(1);
    expect(both.tools).toHaveLength(1);
    expect(both.volume).toBeCloseTo(198 * Math.PI, 6);
    // Upstream refuses the wide wall alone; it is of the whole hole.
    const wide = tool(stepped, [[46, 0, 8]]);
    expect(wide.added).toHaveLength(2);
    expect(wide.volume).toBeCloseTo(198 * Math.PI, 6);
  });

  it("takes a boss that stands in the pocket along (upstream refuses these picks)", () => {
    const body = plate(POCKET, ["join", ["box", [4, 4, 2], [38, -2, 6]]]);
    for (const [picks, added] of [[[[31, 0, 6]], 9], [[[31, 0, 6], left, right, front, back], 5]] as [Vec3[], number][]) {
      const t = tool(body, picks);
      expect(t.added).toHaveLength(added);
      expect(t.volume).toBeCloseTo(768, 6);
    }
  });

  it("is one solid for each hole that was picked", () => {
    const t = tool(plate(["cut", ["cylinder", 3, 10, [40, 0, 0]]], ["cut", ["cylinder", 2, 10, [-40, 0, 0]]]), [[43, 0, 5], [-38, 0, 5]]);
    expect(t.tools).toHaveLength(2);
    expect(t.volume).toBeCloseTo(130 * Math.PI, 6);
  });

  it("is the material of a boss flush with the sides of the plate, all its own faces picked", () => {
    const t = tool(plate(["join", ["box", [10, 10, 5], [50, 50, 10]]]), [[55, 55, 15], [50, 55, 12.5], [55, 50, 12.5]]);
    expect(t).toMatchObject({ joins: true, added: [] });
    expect(t.volume).toBeCloseTo(500, 6);
  });

  it("takes no separate piece of a body for a boss, and a hollow inside one for a recess", () => {
    expect(picked(plate(["join", ["box", [10, 10, 10], [80, 0, 0]]]), [[85, 5, 10]])).toBe("open");
    const hollow = tool(plate(["cut", ["box", [4, 4, 4], [0, 0, 3]]]), [[2, 2, 3]]);
    expect(hollow.joins).toBe(false);
    expect(hollow.added).toHaveLength(5);
    expect(hollow.volume).toBeCloseTo(64, 6);
  });

  it("refuses faces that close nothing, and a recess with a raised shape", () => {
    expect(picked(plate(), [[0, 0, 10]])).toBe("open");
    expect(picked(plate(POCKET), [[0, 0, 10]])).toBe("open");
    expect(picked(plate(["cut", ["box", [120, 10, 4], [-60, -5, 6]]]), [[0, 0, 6]])).toBe("open");
    const boss: ["join", Solid] = ["join", ["box", [10, 10, 5], [-45, -5, 10]]];
    expect(picked(plate(POCKET, boss), [floor, [-40, 0, 15]])).toBe("mixed");
    const bored = plate(["join", ["cylinder", 6, 5, [40, 0, 10]]], ["cut", ["cylinder", 3, 15, [40, 0, 0]]]);
    expect(picked(bored, [[46, 0, 12], [44.5, 0, 15], [43, 0, 5]])).toBe("mixed");
    expect(picked(bored, [[46, 0, 12]])).toBe("open");
    expect(tool(bored, [[43, 0, 5]]).volume).toBeCloseTo(135 * Math.PI, 6);
  });

  /** What a cut took out of `before`, which is what the tool of the cut's faces must hold. */
  const taken = (before: Body, after: Body) => kernel.take({ op: "measure", body: before }).volume_mm3! - kernel.take({ op: "measure", body: after }).volume_mm3!;
  const rodOf = (): ReturnType<typeof solid> => solid(["cylinder", 20, 60, [0, 0, 0]]);
  const cut = (from: ReturnType<typeof solid>, tool: ReturnType<typeof solid>): Body => kernel.take({ op: "boolean", operation: "cut", target: roled(from), tools: [roled(tool)] }).body!;

  it("closes a hole in a round wall on that wall, and a keyway that runs out at the end", () => {
    const rod = rodOf();
    const drill = kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 3, height: 30 }, frame: { origin: [0, 0, 10], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] } });
    const drilled = cut(rod, drill), hole = tool(drilled, [[10, 0, 13]]);
    expect(hole.added).toHaveLength(1);
    // Upstream's CLI: three such holes leave 73706.548 mm³ of the rod.
    expect(kernel.take({ op: "measure", body: rod.body }).volume_mm3! - 3 * hole.volume).toBeCloseTo(73706.548, 2);

    const keyed = cut(rod, solid(["box", [20, 6, 25], [15, -3, 40]]));
    const key = tool(keyed, [[15, 0, 50], [18, -3, 50], [18, 3, 50], [17, 0, 40]]);
    expect(key).toMatchObject({ joins: false, added: [] });
    expect(key.volume).toBeCloseTo(taken(rod.body, keyed), 0);
  });

  it("takes the chamfer of a hole's rim along with its wall, and copies the chamfer alone", () => {
    const base = solid(["box", [120, 120, 10], [-60, -60, 0]]);
    const bored = kernel.take({ op: "boolean", operation: "cut", target: roled(base), tools: [roled(solid(["cylinder", 3, 10, [40, 0, 0]]))] });
    const rim = bored.topology.edges.find((e) => Math.abs(e.midpoint[2] - 10) < 1e-6 && Math.hypot(e.midpoint[0] - 40, e.midpoint[1]) < 3.01)!;
    const { body } = kernel.take({ op: "chamfer", body: bored.body!, edges: [rim.midpoint], size: { distance: 1, distance2: null, angle: null, flip: false, corner: "chamfer" } });
    const whole = taken(base.body, body), ring = whole - 90 * Math.PI;
    const wall = tool(body, [[43, 0, 5]]);
    expect(wall.added).toHaveLength(1);
    expect(wall.volume).toBeCloseTo(whole, 5);
    expect(tool(body, [[43, 0, 5], [43.5, 0, 9.5]])).toMatchObject({ added: [] });
    const alone = tool(body, [[43.5, 0, 9.5]]);
    expect(alone).toMatchObject({ joins: false, added: [] });
    expect(alone.volume).toBeCloseTo(ring, 5);
  });

  it("takes the rounds at the bottom of a pocket along", () => {
    const base = solid(["box", [120, 120, 10], [-60, -60, 0]]);
    const pocket = kernel.take({ op: "boolean", operation: "cut", target: roled(base), tools: [roled(solid(["box", [20, 10, 4], [30, -5, 6]]))] });
    const edges = pocket.topology.edges.filter((e) => Math.abs(e.midpoint[2] - 6) < 1e-6);
    expect(edges).toHaveLength(4);
    const { body } = kernel.take({ op: "fillet", body: pocket.body!, edges: edges.map((e) => e.midpoint), radius: 1 });
    const t = tool(body, [[40, 0, 6]]);
    expect(t.added.length).toBeGreaterThanOrEqual(8);
    expect(t.volume).toBeCloseTo(taken(base.body, body), 5);
  });

  it("counts a round wall in two halves, as files bring them in, as one pick", () => {
    const line = (from: Vec2, to: Vec2, curveId: string): ProfileSegment => ({ kind: "line", from, to, curveId });
    const half = (from: Vec2, to: Vec2, mid: Vec2, curveId: string): ProfileSegment => ({ kind: "arc", from, to, center: [40, 0], mid, ccw: false, curveId });
    const { body } = kernel.take({ op: "extrude", profiles: [{
      outer: { segments: [line([-60, -60], [60, -60], "a"), line([60, -60], [60, 60], "b"), line([60, 60], [-60, 60], "c"), line([-60, 60], [-60, -60], "d")] },
      holes: [{ segments: [half([43, 0], [37, 0], [40, -3], "e"), half([37, 0], [43, 0], [40, 3], "f")] }],
      area: 14400 - 9 * Math.PI,
    }], frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, extent: { type: "distance", distance: 10, direction: "positive" } });
    expect(kernel.take({ op: "topology", body }).faces).toHaveLength(8);
    expect(kernel.take({ op: "measure", body }).volume_mm3!).toBeCloseTo(144000 - 90 * Math.PI, 2);
    const t = tool(body, [[40, 3, 5]]);
    expect(t.added).toEqual([]);
    expect(t.volume).toBeCloseTo(90 * Math.PI, 5);
  });
});

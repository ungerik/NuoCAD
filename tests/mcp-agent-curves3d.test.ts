// Moves of 3D curves' points and blends between 3D curves through the agents' own tools
// (docs/plans/2027-01-01-shared-agent-operations.md). Expected values are upstream's
// (crates/engine/src/cmd/sketch_3d_frame_tests.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd) or worked out by hand.

import { beforeEach, describe, expect, it } from "vitest";
import { agentClient, type AgentClient, type Said } from "./agent-client.js";
import { expectClose } from "./support.js";

let a: AgentClient, sk: string;
beforeEach(async () => {
  a = agentClient();
  sk = (await a.run("sketch.create", { plane: "XY", name: "Path" }))["feature"] as string;
  await a.run("sketch.options", { sketch_3d: true });
});
const look = async () => (await a.read("sketch.inspect", { sketch: sk })) as Said;
const wire = async (id: string) => (await look())["wires"].find((w: Said) => w["id"] === id) as Said;
const draw = async (command: string, params: Said) => ((await a.run(command, params))["created"] as Said)["wires"] as string[];
const line = async (...points: number[][]) => (await draw("sketch.line3d", { points }))[0]!;
const blend = async (from: string, to: string, more: Said = {}) => (await a.run("sketch.blend_curve", { a: from, b: to, ...more })) as Said;
const near = (got: readonly number[], want: readonly number[], tol = 1e-9) => want.forEach((v, k) => expectClose(got[k]!, v, tol));
const sub = (p: number[], q: number[]) => p.map((v, i) => v - q[i]!), scaled = (p: number[], k: number) => p.map((v) => v * k), dot = (p: number[], q: number[]) => p.reduce((s, v, i) => s + v * q[i]!, 0);

/** The unit tangent and the curvature vector of a Bézier curve at its first control point (reversed for the last). */
const bend = (p: number[][]) => {
  const n = p.length - 1, d1 = scaled(sub(p[1]!, p[0]!), n), d2 = scaled(sub(sub(p[2]!, p[1]!), sub(p[1]!, p[0]!)), n * (n - 1));
  const speed = Math.sqrt(dot(d1, d1)), t = scaled(d1, 1 / speed);
  return { t, k: scaled(sub(d2, scaled(t, dot(d2, t))), 1 / speed ** 2) };
};

describe("sketch.move3d: sketch.move_points on 3D curves", () => {
  it("moves a point of a 3D curve to a place and by a distance, with the end joined to it", async () => {
    const [w1, w2] = await draw("sketch.line3d", { points: [[0, 0, 0], [10, 0, 0], [10, 0, 10]] });
    const r = (await a.run("sketch.move_points", { moves: [{ point: `${w1}.end`, to: [12, 3, 4] }] })) as Said;
    expect(r["moved"]).toEqual([{ point: `${w1}.1`, to: [12, 3, 4], at: [12, 3, 4], reached: true }]);
    near((await wire(w1!))["end"], [12, 3, 4]);
    near((await wire(w2!))["start"], [12, 3, 4]);
    near((await wire(w2!))["end"], [10, 0, 10]);
    await a.run("sketch.move_points", { moves: [{ near: [10, 0, 10.05], by: [0, 0, 5] }, { point: `${w1}.0`, by: [-1, 0, 0] }] });
    near((await wire(w2!))["end"], [10, 0, 15]);
    near((await wire(w1!))["start"], [-1, 0, 0]);
    await a.run("edit.undo", {});
    near((await wire(w2!))["end"], [10, 0, 10]);
  });

  it("bends an arc and a spline by one of their points", async () => {
    const [arc] = await draw("sketch.arc3d", { start: [10, 0, 0], through: [0, 10, 0], end: [-10, 0, 0] });
    await a.run("sketch.move_points", { moves: [{ point: `${arc}.through`, to: [0, 5, 0] }] });
    // Through (±10, 0) and (0, 5): r = (10² + 5²) / (2·5).
    expectClose((await wire(arc!))["arc"].radius, 12.5, 1e-9);
    const refused = await a.refused("sketch.move_points", { moves: [{ point: `${arc}.through`, to: [0, 0, 0] }] });
    expect(JSON.stringify(refused)).toMatch(/no longer make an arc/);
    const [ctrl] = await draw("sketch.spline3d.control_point", { points: [[0, 0, 20], [5, 5, 20], [10, 0, 25], [15, 0, 20]] });
    await a.run("sketch.move_points", { moves: [{ point: `${ctrl}.2`, by: [0, 0, 5] }] });
    near((await wire(ctrl!))["control"].points[2], [10, 0, 30]);
  });

  it("keeps the 3D constraints, and says when they cannot hold a point where it was to go", async () => {
    const w = await line([0, 0, 0], [10, 0, 0]);
    await a.run("sketch.constraint.along_axis", { line: w, axis: "x" });
    const r = (await a.run("sketch.move_points", { moves: [{ point: `${w}.end`, to: [14, 2, 3] }] })) as Said;
    expect(r["moved"][0].reached).toBe(true);
    near((await wire(w))["start"], [(await wire(w))["start"][0], 2, 3], 1e-6);
    near((await wire(w))["end"], [14, 2, 3]);
    // Two places the line cannot both reach: it goes between them, and the answer says that neither was reached.
    const both = (await a.run("sketch.move_points", { moves: [{ point: `${w}.end`, to: [14, 2, 3] }, { point: `${w}.start`, to: [0, 5, 3] }] })) as Said;
    expect(both["moved"].map((x: Said) => x["reached"])).toEqual([false, false]);
    expectClose((await wire(w))["start"][1], 3.5, 1e-6);
    expectClose((await wire(w))["end"][1], 3.5, 1e-6);
  });

  it("keeps points on the plane apart from points in space", async () => {
    await a.run("sketch.line", { points: [[0, 0], [10, 0]] });
    const w = await line([0, 0, 5], [10, 0, 5]);
    expect(JSON.stringify(await a.refused("sketch.move_points", { moves: [{ point: "l1.end", to: [10, 0, 4] }] }))).toMatch(/sketch\.move with `z`/);
    expect(JSON.stringify(await a.refused("sketch.move_points", { moves: [{ point: `${w}.end`, to: [10, 0] }] }))).toMatch(/\[x, ?y, ?z\]|3 numbers|point/);
    expect(JSON.stringify(await a.refused("sketch.move_points", { moves: [{ point: `${w}.end`, to: [1, 2, 3], by: [0, 0, 1] }] }))).toMatch(/either `to` or `by`/);
    expect(JSON.stringify(await a.refused("sketch.move_points", { moves: [{ point: `${w}.middle`, to: [1, 2, 3] }] }))).toMatch(/no drawn point/);
    // Upstream's lift of a point on the plane: its curve becomes a 3D curve, bent at that point.
    await a.run("sketch.move", { entities: ["l1.end"], z: 4 });
    const lifted = (await look())["wires"].at(-1);
    near(lifted["start"], [0, 0, 0]);
    near(lifted["end"], [10, 0, 4]);
    expect((await look())["curves"]).toHaveLength(0);
  });

  it("takes places in the design's coordinates in a component that was moved", async () => {
    await a.run("sketch.finish", {});
    const c = (await a.run("component.create", { name: "Arm" })) as Said;
    await a.run("occurrence.move", { occurrence: "Arm:1", translate: [100, 0, 0], axis: [0, 0, 1], angle: 90, move_grounded: true, capture: true });
    await a.run("component.activate", { component: c["component"] });
    sk = (await a.run("sketch.create", { plane: "XY", name: "In arm" }))["feature"] as string;
    await a.run("sketch.options", { sketch_3d: true });
    const w = await line([100, 0, 0], [100, 20, 0]);
    const r = (await a.run("sketch.move_points", { moves: [{ near: [100, 20, 0], by: [0, 0, 7] }, { point: `${w}.start`, to: [90, 0, 0] }] })) as Said;
    near(r["moved"][0].at, [100, 20, 7]);
    near(r["moved"][1].at, [90, 0, 0]);
  });
});

describe("sketch.blend_curve3d: sketch.blend_curve between 3D curves", () => {
  it("joins two drawn ends with the tangent cubic, which follows them", async () => {
    // 15 mm apart (10² + 10² + 5² = 225): each inner control point is 5 mm from its end.
    const w1 = await line([0, 0, 0], [10, 0, 0]), w2 = await line([20, 10, 5], [20, 10, 25]);
    const r = await blend(`${w1}.end`, `${w2}.start`), id = r["curve"] as string;
    const made = await wire(id);
    expect(made["control"].degree).toBe(3);
    ([[10, 0, 0], [15, 0, 0], [20, 10, 0], [20, 10, 5]]).forEach((p, i) => near(made["control"].points[i], p));
    expect(made["blend"]).toEqual({ a: `${w1}.end`, b: `${w2}.start`, continuity: "g1", follows: true });
    expect((await look())["wire_constraints"]).toHaveLength(2);
    await a.run("sketch.move_points", { moves: [{ point: `${w1}.end`, by: [0, 0, 2] }] });
    const now = (await wire(id))["control"].points as number[][];
    near(now[0]!, [10, 0, 2]);
    const t = bend(now).t, l = Math.sqrt(104);
    near(t, [10 / l, 0, 2 / l]);
    await a.run("edit.undo", {});
    await a.run("edit.undo", {});
    expect((await look())["wires"]).toHaveLength(2);
  });

  it("is made again when the step that drew one of its curves is amended", async () => {
    const w1 = await line([0, 0, 0], [10, 0, 0]), drawn = (await a.run("sketch.line3d", { points: [[20, 10, 5], [20, 10, 25]] })) as Said;
    const id = (await blend(`${w1}.end`, `${drawn["created"].wires[0]}.start`, { continuity: "g3" }))["curve"] as string;
    const step = (await a.read("timeline.inspect", { features: [sk] }))["features"][0].steps.filter((x: Said) => x["command"] === "sketch.line3d")[1].step;
    await a.run("timeline.edit", { edits: [{ feature: step, set: { points: [[20, 10, 8], [20, 10, 25]] } }] });
    const now = (await wire(id))["control"].points as number[][];
    near(now.at(-1)!, [20, 10, 8]);
    near(bend([...now].reverse()).t, [0, 0, -1]);
    expect((await wire(id))["blend"].follows).toBe(true);
  });

  it("g2 meets the curvature of a line and an arc, and follows the arc", async () => {
    // The arc's middle lies 3 above its chord of half-length √50: R = (50 + 9) / 6, about (25, 10, 8 − R).
    const w1 = await line([0, 0, 0], [10, 0, 0]), arc = (await draw("sketch.arc3d", { start: [20, 5, 5], through: [25, 10, 8], end: [30, 15, 5] }))[0]!;
    const id = (await blend(`${w1}.end`, `${arc}.start`, { continuity: "g2" }))["curve"] as string;
    const check = async (radius: number, top: number) => {
      const c = (await wire(id))["control"];
      expect([c.degree, c.points.length]).toEqual([5, 6]);
      near(bend(c.points).t, [1, 0, 0]);
      near(bend(c.points).k, [0, 0, 0]);
      near(bend([...c.points].reverse()).k, scaled(sub([25, 10, top - radius], [20, 5, 5]), 1 / radius ** 2));
    };
    await check(59 / 6, 8);
    await a.run("sketch.move_points", { moves: [{ point: `${arc}.through`, to: [25, 10, 10] }] });
    await check(7.5, 10);
    // Its inner control points are the curves' to set.
    expect(JSON.stringify(await a.refused("sketch.move_points", { moves: [{ point: `${id}.2`, by: [0, 0, 1] }] }))).toMatch(/follows its curves/);
    expect(JSON.stringify(await a.refused("sketch.move", { entities: [`${id}@2`], spatial: { translate: [0, 0, 1] } }))).toMatch(/follows its curves/);
    // Without one of its curves it keeps its shape, and its points are its own.
    const shape = (await wire(id))["control"];
    await a.run("sketch.delete", { entities: [arc] });
    expect((await wire(id))["control"]).toEqual(shape);
    expect((await wire(id))["blend"]).toBeUndefined();
    await a.run("sketch.move_points", { moves: [{ point: `${id}.2`, by: [0, 0, 1] }] });
  });

  it("g3 and g4 share the next derivatives too, whatever the curve's own parameter", async () => {
    // A helix has no planar curvature, a circle has: its third derivative along the arc length is −T/R².
    const arc = (await draw("sketch.arc3d", { start: [10, 0, 0], through: [0, 10, 0], end: [-10, 0, 0] }))[0]!, w = await line([-10, -30, 20], [-10, -60, 20]);
    for (const [continuity, degree] of [["g3", 7], ["g4", 9]] as const) {
      const id = (await blend(`${arc}.end`, `${w}.start`, { continuity }))["curve"] as string, p = (await wire(id))["control"].points as number[][];
      expect(p).toHaveLength(degree + 1);
      near(bend(p).t, [0, -1, 0]);
      near(bend(p).k, [0.1, 0, 0]);
      const l = Math.sqrt(900 + 400), d3 = scaled(p[0]!.map((_, i) => p[3]![i]! - 3 * p[2]![i]! + 3 * p[1]![i]! - p[0]![i]!), degree * (degree - 1) * (degree - 2));
      near(scaled(d3, 1 / l ** 3), [0, 1 / 100, 0], 1e-9);
      await a.run("sketch.delete", { entities: [id] });
    }
  });

  it("joins a drawn end to a curve that follows the design, and stays on it when that moves", async () => {
    await a.run("sketch.finish", {});
    await a.run("parameters.add", { name: "h", expression: "10 mm" });
    await a.run("solid.box", { length: 40, width: 20, height: "h", name: "Base" });
    sk = (await a.run("sketch.create", { plane: "XY", name: "Rail" }))["feature"] as string;
    await a.run("sketch.options", { sketch_3d: true });
    // The edge in front at the top: where the front face and the top face cross.
    const faces = (await a.read("model.faces", { body: "Base" }))["faces"] as Said[], facing = (n: number[]) => faces.find((f) => n.every((v, i) => Math.abs(f["plane_normal"][i] - v) < 1e-9))!["face"];
    await a.run("sketch.intersection_curve", { a: { face: facing([0, -1, 0]) }, b: { face: facing([0, 0, 1]) } });
    const edge = (await look())["wires"][0] as Said, far = edge["start"][0] > 39 ? "start" : "end";
    near(edge[far], [40, 0, 10]);
    const w = await line([60, 30, 40], [60, 30, 20]), reach = Math.sqrt(1400) / 3;
    const id = (await blend(`${w}.end`, `${edge["id"]}.${far}`))["curve"] as string;
    ([[60, 30, 20], [60, 30, 20 - reach], [40 + reach, 0, 10], [40, 0, 10]]).forEach(async (p, i) => near((await wire(id))["control"].points[i], p));
    await a.run("sketch.finish", {});
    await a.run("parameters.change", { name: "h", expression: "25 mm" });
    const now = (await wire(id))["control"].points as number[][];
    near(now[0]!, [60, 30, 20]);
    near(now[3]!, [40, 0, 25]);
    expectClose(now[2]![2]!, 25, 1e-9);
    expect((await wire(id))["blend"].follows).toBe(true);
    // And a pipe runs along the three of them.
    await a.run("solid.pipe", { path: [edge["id"], id, w], path_sketch: sk, diameter: 2, name: "Rail pipe" });
    expect((await a.measure("Rail pipe"))["volume_mm3"]).toBeGreaterThan(Math.PI * 60);
  });

  it("refuses what has no two ends apart", async () => {
    const [w1, w2] = await draw("sketch.line3d", { points: [[0, 0, 0], [10, 0, 0], [10, 0, 10]] }), [q] = await draw("sketch.point3d", { point: [5, 5, 5] });
    await a.run("sketch.line", { points: [[0, 20], [10, 20]] });
    const before = await look();
    for (const [p, why] of [
      [{ a: w1, b: `${w2}.end` }, /`a` must be an end of a 3D curve/],
      [{ a: `${w1}.middle`, b: `${w2}.end` }, /`a` must be an end of a 3D curve/],
      [{ a: `${w1}.start`, b: `${q}.end` }, /`b` must be an end of a 3D curve/],
      [{ a: `${w1}.start`, b: "l1.end" }, /`b` must be an end of a 3D curve/],
      [{ a: `${w1}.end`, b: `${w2}.start` }, /same place/],
      [{ a: `${w1}.start`, b: `${w1}.start` }, /same place/],
      [{ a: `${w1}.start`, b: `${w2}.end`, construction: true }, /never construction/],
    ] as const) expect(JSON.stringify(await a.refused("sketch.blend_curve", p as Said)), JSON.stringify(p)).toMatch(why);
    expect(await look()).toEqual(before);
    await blend(`${w2}.end`, `${w1}.start`);
  });
});

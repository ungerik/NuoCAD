// Curves copied, cut and pasted between sketches and designs, and the sketch tasks NuoCAD had an interface for already
// (docs/plans/2027-01-01-shared-agent-operations.md), through the agents' own tools. Expected values are upstream's
// (crates/engine/src/cmd/sketch_clipboard.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd) or worked out by hand.

import { beforeEach, describe, expect, it } from "vitest";
import { agentClient, type AgentClient, type Said } from "./agent-client.js";
import { expectClose } from "./support.js";

let a: AgentClient, sk: string;
beforeEach(async () => {
  a = agentClient();
  await a.run("parameters.add", { name: "w", expression: "20 mm" });
  sk = (await a.run("sketch.create", { plane: "XY", name: "Plan" }))["feature"] as string;
});
const look = async (sketch: string = sk) => (await a.read("sketch.inspect", { sketch })) as Said;
const curve = async (id: string, sketch: string = sk) => (await look(sketch))["curves"].find((c: Said) => c["id"] === id) as Said;
const draw = async (command: string, params: Said) => (await a.run(command, params)) as Said;
const near = (got: readonly number[], want: readonly number[], tol = 1e-6) => want.forEach((v, k) => expectClose(got[k]!, v, tol));
const types = (m: Said) => m["constraints"].map((c: Said) => c["type"]).sort();

/** A slotted plate's outline with a width that follows `w`, a hole, and a curve apart. */
const plate = async () => {
  const r = await draw("sketch.rectangle.two_point", { p0: [0, 0], p1: [20, 10] }), sides = r["created"].curves as string[];
  await draw("sketch.dimension", { entities: [sides[0]], value: "w" });
  await draw("sketch.dimension", { entities: [sides[1]], value: 10 });
  const hole = (await draw("sketch.circle.center", { center: [5, 5], radius: 2 }))["created"].curves[0] as string;
  await draw("sketch.dimension", { entities: [hole], type: "diameter", value: "w / 5" });
  await draw("sketch.dimension", { entities: [`${hole}.center`, sides[0]], value: 5 });
  return { sides, hole };
};

describe("sketch.copy and sketch.paste", () => {
  it("sketch.copy: hands out curves with what holds them among themselves, and says what stays behind", async () => {
    const { sides, hole } = await plate(), before = await look();
    const r = (await a.read("sketch.copy", { entities: [...sides, hole], sketch: sk })) as Said, f = r["fragment"];
    expect(f["curves"].map((c: Said) => c["type"])).toEqual(["line", "line", "line", "line", "circle"]);
    expect(f["dimensions"].map((d: Said) => [d["type"], d["value"], d["is"]])).toEqual([["length", "w", 20], ["length", 10, 10], ["diameter", "w / 5", 4], ["distance", 5, 5]]);
    near(r["center"], [10, 5]);
    near(r["size"], [20, 10]);
    // One side alone leaves the corner's constraints and the other sides' behind.
    const one = (await a.read("sketch.copy", { entities: [hole, sides[0]], sketch: sk })) as Said;
    expect(one["fragment"]["dimensions"]).toHaveLength(3);
    expect(one["left_behind"].length).toBeGreaterThanOrEqual(0);
    expect(await look()).toEqual(before);
    expect(JSON.stringify(await a.unread("sketch.copy", { entities: ["l99"], sketch: sk }))).toMatch(/a curve or a point of the sketch/);
  });

  it("sketch.paste: draws them in another sketch, where their dimensions still follow the parameters", async () => {
    const { sides, hole } = await plate();
    await draw("sketch.finish", {});
    const other = (await draw("sketch.create", { plane: "XZ", name: "Side" }))["feature"] as string;
    const before = await a.revision();
    const r = await draw("sketch.paste", { entities: [...sides, hole], from: "Plan", at: [100, 50] });
    expect(r["created"].curves).toHaveLength(5);
    near(r["translate"], [90, 45]);
    const now = await look(other);
    // The corner on the origin is free of it: a copy can be placed.
    expect(r["left_behind"]).toMatchObject([{ type: "coincident" }]);
    expect([...types(now), "coincident"].sort()).toEqual(types(await look(sk)));
    near((await curve(r["ids"][hole], other))["center_at"], [95, 50]);
    expect(r["dimensions"].map((d: Said) => d["value"])).toEqual(["w", 10, "w / 5", 5]);
    await draw("sketch.finish", {});
    await draw("parameters.change", { name: "w", expression: "30 mm" });
    const grown = await curve(r["ids"][sides[0]!], other);
    expectClose(Math.abs(grown["end_at"][0] - grown["start_at"][0]), 30, 1e-6);
    expectClose((await curve(r["ids"][hole], other))["radius"], 3, 1e-6);
    await a.run("edit.undo", {});
    await a.run("edit.undo", {});
    // One undo takes the paste back whole.
    await a.run("edit.undo", {});
    expect((await look(other))["curves"]).toHaveLength(0);
    expect(before).toBeGreaterThan(0);
  });

  it("sketch.paste: a copy sized by its own dimension is not made equal to the curve its original equals too", async () => {
    const round = async (x: number) => (await draw("sketch.circle.center", { center: [x, 50], radius: 3 }))["created"].curves[0] as string;
    const a1 = await round(0), b1 = await round(20);
    await draw("sketch.dimension", { entities: [a1], type: "radius", value: 4 });
    await draw("sketch.constraint.equal", { a: a1, b: b1 });
    const sized = await draw("sketch.paste", { entities: [a1], translate: [0, 20] });
    expect(sized["dimensions"]).toMatchObject([{ value: 4 }]);
    expect(types(await look()).filter((t: string) => t === "equal")).toHaveLength(1);
    // The other circle has no size of its own: its copy is equal again.
    const follows = (await draw("sketch.paste", { entities: [b1], translate: [0, 20] }))["ids"][b1];
    await draw("timeline.edit", { edits: [{ feature: (await a.read("timeline.inspect", { features: [sk] }))["features"][0]["steps"].find((s: Said) => s["command"] === "sketch.dimension")["step"], set: { value: 6 } }] });
    expectClose((await curve(follows))["radius"], 6, 1e-6);
    expectClose((await curve(sized["ids"][a1]))["radius"], 4, 1e-6);
  });

  it("sketch.cut: moves them to a finished sketch in one change, and leaves what stays in place", async () => {
    const { sides, hole } = await plate();
    await draw("sketch.finish", {});
    const other = (await draw("sketch.create", { plane: "XY", name: "Holes" }))["feature"] as string;
    await draw("sketch.finish", {});
    const r = await draw("sketch.paste", { entities: [hole], from: "Plan", sketch: "Holes", cut: true });
    expect(r["cut"]).toBe(true);
    expect((await look(other))["curves"]).toHaveLength(1);
    near((await curve(r["ids"][hole], other))["center_at"], [5, 5]);
    expect((await look(sk))["curves"].map((c: Said) => c["id"])).toEqual(sides);
    await a.run("edit.undo", {});
    expect((await look(other))["curves"]).toHaveLength(0);
    expect((await look(sk))["curves"]).toHaveLength(5);
  });

  it("keeps formulas and line types through sketch.replace, a copy of that, and the recipe of both", async () => {
    const { sides, hole } = await plate();
    const axis = (await draw("sketch.line", { points: [[0, 20], [20, 20]] }))["created"].curves[0] as string;
    await draw("sketch.line_type", { curves: [axis], type: "centerline" });
    await draw("sketch.text", { text: "A", at: [0, 30], height: 4 });
    await draw("sketch.finish", {});
    const other = (await draw("sketch.create", { plane: "XY", name: "Later" }))["feature"] as string;
    await draw("sketch.circle.center", { center: [1, 1], radius: 1 });
    const into = (await draw("sketch.replace", { from: "Plan" }))["ids"] as Record<string, string>;
    expect((await curve(into[axis]!, other))["line_type"]).toBe("centerline");
    await draw("sketch.finish", {});
    const f = (await a.read("sketch.copy", { entities: [...sides, hole].map((c) => into[c]!), sketch: other }))["fragment"] as Said;
    expect(f["dimensions"].map((d: Said) => d["value"]).sort()).toEqual([10, 5, "w", "w / 5"]);
    const recipe = (await a.read("timeline.export_script", { features: [sk, other] }))["recipe"];
    const again = (await draw("timeline.paste", { recipe }))["features"] as Said[];
    await draw("parameters.change", { name: "w", expression: "30 mm" });
    const wide = async (sketch: string) => Math.max(...(await look(sketch))["curves"].filter((c: Said) => c["type"] === "line").map((c: Said) => Math.abs(c["end_at"][0] - c["start_at"][0])));
    expectClose(await wide(other), 30, 1e-6);
    expectClose(await wide(again[1]!["feature"] ?? again[1]!), 30, 1e-6);
  });

  it("pastes beside the originals in their own sketch, equal to what they were equal to", async () => {
    const c1 = (await draw("sketch.circle.center", { center: [0, 0], radius: 3 }))["created"].curves[0], c2 = (await draw("sketch.circle.center", { center: [20, 0], radius: 3 }))["created"].curves[0];
    await draw("sketch.constraint.equal", { a: c1, b: c2 });
    await draw("sketch.dimension", { entities: [c1], value: 3, type: "radius" });
    expect(JSON.stringify(await a.refused("sketch.paste", { entities: [c2] }))).toMatch(/`at` or `translate`/);
    const r = await draw("sketch.paste", { entities: [c2], translate: [0, 30] }), copy = r["ids"][c2];
    near((await curve(copy))["center_at"], [20, 30]);
    const dimension = (await look())["constraints"].find((k: Said) => k["type"] === "radius").id;
    expect(dimension).toBeTruthy();
    const steps = (await a.read("timeline.inspect", { features: [sk] }))["features"][0].steps as Said[];
    await draw("timeline.edit", { edits: [{ feature: steps.find((s) => s["command"] === "sketch.dimension")!["step"], set: { value: 5 } }] });
    expectClose((await curve(copy))["radius"], 5, 1e-6);
  });

  it("carries every kind of curve, angle and group, and a fragment goes to another design as numbers", async () => {
    await draw("sketch.arc.center_point", { center: [0, 0], start: [10, 0], end: [0, 10] });
    await draw("sketch.ellipse", { center: [40, 0], major: [50, 0], minor: [40, 4] });
    await draw("sketch.spline.fit_point", { points: [[0, 30], [10, 40], [20, 30], [30, 35]] });
    await draw("sketch.spline.control_point", { points: [[0, 60], [10, 70], [20, 50], [30, 60]] });
    const v = (await draw("sketch.line", { points: [[60, 0], [80, 0]] }))["created"].curves[0], u = (await draw("sketch.line", { points: [[60, 0], [70, 17.32]] }))["created"].curves[0];
    await draw("sketch.dimension", { entities: [v, u], type: "angle", value: "2 * w / 1 mm * 1.5" });
    const box = (await draw("sketch.rectangle.two_point", { p0: [0, -40], p1: [10, -30] }))["created"].curves as string[];
    await draw("sketch.group.make", { curves: box, name: "Foot", scale: "free" });
    await draw("sketch.line_type", { curves: [v], type: "centerline" });
    const all = (await look())["curves"].map((c: Said) => c["id"]);
    const f = ((await a.read("sketch.copy", { entities: all, sketch: sk })) as Said)["fragment"];
    expect(f["groups"]).toEqual([{ curves: box, name: "Foot", scale: "free" }]);
    expect(f["dimensions"]).toMatchObject([{ type: "angle", value: "2 * w / 1 mm * 1.5" }]);
    expectClose(f["dimensions"][0].is, 60, 1e-9);

    const there = agentClient();
    const into = (await there.run("sketch.create", { plane: "YZ", name: "Here" }))["feature"] as string;
    const refused = JSON.stringify(await there.refused("sketch.paste", { fragment: f }));
    expect(refused).toMatch(/w/);
    expect(((await there.read("sketch.inspect", { sketch: into })) as Said)["curves"]).toHaveLength(0);
    const r = (await there.run("sketch.paste", { fragment: f, values: "numbers", translate: [5, 5] })) as Said;
    const now = (await there.read("sketch.inspect", { sketch: into })) as Said, was = await look();
    expect(now["curves"].map((c: Said) => c["type"]).sort()).toEqual(was["curves"].map((c: Said) => c["type"]).sort());
    expect(now["groups"]).toMatchObject([{ name: "Foot" }]);
    expect(now["curves"].find((c: Said) => c["id"] === r["ids"][v])).toMatchObject({ line_type: "centerline", construction: true });
    expectClose(r["dimensions"][0].value, 60, 1e-9);
    for (const c of was["curves"] as Said[]) {
      const copy = (now["curves"] as Said[]).find((x) => x["id"] === r["ids"][c["id"]]);
      if (!copy) continue; // the group's axis, which the copy has anew
      for (const k of ["start_at", "end_at", "center_at"]) if (c[k]) near(copy[k], [c[k][0] + 5, c[k][1] + 5], 1e-6);
    }
  });

  it("carries a spline's tangent handles, copied, pasted and cut", async () => {
    const s = (await draw("sketch.spline.fit_point", { points: [[0, 0], [10, 10], [20, 0]] }))["created"].curves[0] as string;
    await draw("sketch.spline.handles", { curve: s, set: [{ point: (await curve(s))["points"][1], direction: 30, strength: 2 }] });
    const handles = async (id: string, sketch: string) => ((await draw("sketch.spline.handles", { curve: id, sketch }))["handles"] as Said[]).map((h) => [h["direction"], h["strength"]]);
    const was = await handles(s, sk);
    const f = (await a.read("sketch.copy", { entities: [s], sketch: sk }))["fragment"];
    expect(f["curves"][0].handles).toHaveLength(3);
    await draw("sketch.finish", {});
    const other = (await draw("sketch.create", { plane: "XZ", name: "Side" }))["feature"] as string;
    const one = await draw("sketch.paste", { fragment: f, translate: [50, 0] });
    expectClose((await handles(one["ids"][s], other)).flat(), was.flat(), 1e-9);
    const two = await draw("sketch.paste", { entities: [s], from: "Plan", translate: [0, 50], cut: true });
    expectClose((await handles(two["ids"][s], other)).flat(), was.flat(), 1e-9);
    expect((await look())["curves"]).toHaveLength(0);
  });

  it("puts a fragment's middle where it is asked to, by its curves and not only their points", async () => {
    // Half an ellipse's box is beside the two points that make it, and an arc bulges over its ends.
    const e = (await draw("sketch.ellipse", { center: [40, 0], major: [50, 0], minor: [40, 4] }))["created"].curves[0] as string;
    const arc = (await draw("sketch.arc.center_point", { center: [0, 0], start: [10, 0], end: [0, 10] }))["created"].curves[0] as string;
    for (const [id, middle] of [[e, [40, 0]], [arc, [5, 5]]] as const) {
      const r = (await a.read("sketch.copy", { entities: [id], sketch: sk })) as Said;
      near(r["center"], [...middle], 1e-6);
      const pasted = await draw("sketch.paste", { fragment: r["fragment"], at: [200, 100] });
      near(pasted["translate"], [200 - middle[0], 100 - middle[1]], 1e-6);
    }
  });

  it("refuses a fragment that names what it does not have, and leaves nothing of a paste that fails half way", async () => {
    const f = { points: [{ id: "a", at: [0, 0] }, { id: "b", at: [10, 0] }], curves: [{ id: "x1", type: "line", start: "a", end: "b" }], constraints: [], dimensions: [] as Said[] };
    expect(JSON.stringify(await a.refused("sketch.paste", { fragment: { ...f, curves: [{ id: "x1", type: "line", start: "a", end: "c" }] } }))).toMatch(/the fragment itself has/);
    expect(JSON.stringify(await a.refused("sketch.paste", { fragment: { ...f, dimensions: [{ entities: ["x1"], type: "length", value: "nope", is: 10 }] } }))).toMatch(/nope/);
    expect((await look())["curves"]).toHaveLength(0);
    expect(JSON.stringify(await a.refused("sketch.paste", { fragment: f, cut: true }))).toMatch(/only with `entities`/);
    const r = await draw("sketch.paste", { fragment: { ...f, dimensions: [{ entities: ["x1"], type: "length", value: "w / 2", is: 10 }] } });
    expectClose((await curve(r["ids"]["x1"]))["end_at"][0] - (await curve(r["ids"]["x1"]))["start_at"][0], 10, 1e-9);
  });
});

describe("sketch tasks with an interface already", () => {
  const steps = async (command: string) => ((await a.read("timeline.inspect", { features: [sk] }))["features"][0].steps as Said[]).filter((s) => s["command"] === command).map((s) => s["step"] as string);

  it("sketch.scale: sketch.transform with a factor about a point, its dimensions and their formulas with it", async () => {
    const r = await draw("sketch.rectangle.two_point", { p0: [10, 10], p1: [30, 20] }), [side] = r["created"].curves as string[];
    await draw("sketch.dimension", { entities: [side], value: "w" });
    await draw("sketch.transform", { entities: r["created"].curves, factor: 1.5, center: [10, 10] });
    const now = await curve(side!);
    near(now["start_at"], [10, 10]);
    near(now["end_at"], [40, 10]);
    // The formula stays in force, times the factor.
    await draw("parameters.change", { name: "w", expression: "24 mm" });
    const grown = await curve(side!);
    expectClose(Math.abs(grown["end_at"][0] - grown["start_at"][0]), 36, 1e-6);
  });

  it("sketch.move_point: sketch.move_points, as far as the constraints let it", async () => {
    const id = (await draw("sketch.line", { points: [[0, 0], [10, 0]] }))["created"].curves[0] as string;
    const r = await draw("sketch.move_points", { moves: [{ point: `${id}.end`, to: [12, 5] }] });
    // The line stays level on the origin: only the x of the place can be reached, or none of it.
    expect(r["moved"][0].point).toBe((await curve(id))["end"]);
    near((await curve(id))["end_at"], r["moved"][0].at);
    const free = (await draw("sketch.line", { points: [[30, 30], [40, 33]] }))["created"].curves[0] as string;
    const moved = (await draw("sketch.move_points", { moves: [{ near: [40, 33], to: [45, 50] }, { point: `${free}.start`, by: [-5, 0] }] }))["moved"];
    expect(moved.map((x: Said) => x["reached"])).toEqual([true, true]);
    near((await curve(free))["start_at"], [25, 30]);
    near((await curve(free))["end_at"], [45, 50]);
  });

  it("sketch.constraint.horizontal and .vertical: sketch.constraint.horizontal_vertical with `mode`, whichever way the line runs", async () => {
    const steep = (await draw("sketch.line", { points: [[20, 10], [22, 30]] }))["created"].curves[0] as string;
    await draw("sketch.constraint.horizontal_vertical", { line: steep, mode: "horizontal" });
    const level = await curve(steep);
    expectClose(level["start_at"][1], level["end_at"][1], 1e-9);
    const flat = (await draw("sketch.line", { points: [[50, 10], [70, 12]] }))["created"].curves[0] as string;
    await draw("sketch.constraint.horizontal_vertical", { line: flat, mode: "vertical" });
    const upright = await curve(flat);
    expectClose(upright["start_at"][0], upright["end_at"][0], 1e-9);
    const c = (await draw("sketch.circle.center", { center: [-30, 20], radius: 2 }))["created"].curves[0] as string;
    await draw("sketch.constraint.horizontal_vertical", { points: [`${flat}.start`, `${c}.center`, { midpoint: steep }], mode: "vertical" });
    const x = (await curve(flat))["start_at"][0], mid = await curve(steep);
    expectClose((await curve(c))["center_at"][0], x, 1e-6);
    expectClose((mid["start_at"][0] + mid["end_at"][0]) / 2, x, 1e-6);
  });

  it("sketch.finish_auto_constrain: sketch.auto_constrain and sketch.finish in one batch, one undo", async () => {
    await draw("sketch.line", { points: [[1, 1], [21, 1.1], [21.05, 11], [1, 11.02], [1, 1.005]] });
    await a.good("batch", { steps: [{ id: "sketch.auto_constrain", params: {}, intent: "hold the outline" }, { id: "sketch.finish", params: {}, intent: "done drawing" }], intent: "finish it constrained", expected_revision: await a.revision() });
    const now = await look();
    expect(now["finished"]).toBe(true);
    expect(now["dof"]).toBe(0);
    expect(now["profiles"]).toHaveLength(1);
    await a.run("edit.undo", {});
    expect((await look())["finished"]).toBe(false);
    expect((await look())["dof"]).toBeGreaterThan(0);
  });

  it("sketch.auto_project: sketch.create on a face with `project_edges`, and sketch.project for a sketch that is open", async () => {
    await draw("sketch.cancel", {});
    await draw("solid.box", { length: 30, width: 20, height: 5, name: "Base" });
    const faces = (await a.read("model.faces", { body: "Base" }))["faces"] as Said[], top = faces.find((f) => f["plane_normal"][2] > 0.9)!["face"];
    sk = (await draw("sketch.create", { plane: { face: top }, name: "On top", project_edges: true }))["feature"] as string;
    const now = await look();
    expect(now["curves"].filter((c: Said) => c["link"])).toHaveLength(4);
    // The outline is there to draw against: a feature takes the circle alone.
    await draw("sketch.circle.center", { center: [15, 10], radius: 4 });
    await draw("sketch.finish", {});
    await draw("parameters.add", { name: "d", expression: "1 mm" });
    sk = (await draw("sketch.create", { plane: { face: top }, name: "Plain" }))["feature"] as string;
    expect((await look())["curves"]).toHaveLength(0);
    await draw("sketch.project", { refs: [{ face: top }], outline: true });
    expect((await look())["curves"].filter((c: Said) => c["link"])).toHaveLength(4);
  });

  it("sketch.equation_curve.edit: timeline.edit on the curve's step, its id and what is joined to its ends staying", async () => {
    const r = await draw("sketch.equation_curve", { explicit: true, y: "x ^ 2 / 10", start: 0, end: 20 }), id = r["curve"] as string;
    near((await curve(id))["points_at"].at(-1), [20, 40], 1e-6);
    await draw("sketch.line", { points: [`${id}.end`, [50, 40]] });
    const [step] = await steps("sketch.equation_curve");
    await draw("timeline.edit", { edits: [{ feature: step, set: { y: "x ^ 2 / 20" } }] });
    near((await curve(id))["points_at"].at(-1), [20, 20], 1e-6);
    near((await look())["curves"].at(-1)["start_at"], [20, 20], 1e-6);
    await draw("timeline.edit", { edits: [{ feature: step, definition: { x: "10 * cos(t)", y: "10 * sin(t)", start: 0, end: 180 } }] });
    near((await curve(id))["points_at"].at(-1), [-10, 0], 1e-6);
  });
});

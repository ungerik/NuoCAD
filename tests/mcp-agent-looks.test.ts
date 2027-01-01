// What agents look with, through the MCP tools (docs/plans/2027-01-01-shared-agent-operations.md): cameras in steps,
// pictures that draw the model another way, and analyses that answer in numbers and colour one picture. Looking changes nothing.

import { expect, it } from "vitest";
import { agentClient, type AgentClient, type Said } from "./agent-client.js";
import { expectClose } from "./support.js";

/** To three places: the views along the design's top stand a hair off it. */
const dir = (v: readonly number[]) => v.map((x) => Math.round(x * 1e3) / 1e3 + 0);
const SMALL = { width: 320, height: 240, grid: false, axes: false };

/** A block under a block, in two components, with a plane. */
async function parts(): Promise<AgentClient> {
  const a = agentClient();
  for (const [name, z] of [["Base", 0], ["Lid", 30]] as const) {
    await a.run("component.create", { name, parent: "root" });
    await a.run("solid.box", { corner: [0, 0, z], length: 40, width: 30, height: 10, name });
  }
  await a.run("component.activate", { component: "root" });
  return a;
}

it("stands where upstream's ViewCube and arrow keys would lead, step by step, and moves no view", async () => {
  const a = await parts(), log = await a.log(), before = (await a.good("view", { id: "view.state" }))["agent"];
  const looks = { front: [0, 1, 0], back: [0, -1, 0], left: [1, 0, 0], right: [-1, 0, 0], top: [0, 0, -1], bottom: [0, 0, 1] };
  for (const [view, way] of Object.entries(looks)) {
    const r = await a.read("view.navigate", { steps: [{ view }] });
    expect(dir(r["looks"]), view).toEqual(way);
    expect(r["level"], view).toBe(true);
  }
  const iso = await a.read("view.navigate", { steps: [{ view: "isometric" }] });
  const third = Math.round(1e3 / Math.sqrt(3)) / 1e3;
  expect(dir(iso["looks"]).map(Math.abs)).toEqual([third, third, third]);
  // Four quarter turns come back; the front seen from one to the left is the left view.
  const four = await a.read("view.navigate", { steps: [{ view: "front" }, ...Array(4).fill({ turn: "left" })] });
  expect(dir(four["looks"])).toEqual(looks.front);
  const one = await a.read("view.navigate", { steps: [{ view: "front" }, { turn: "left" }] });
  expect(dir(one["looks"])).toEqual(looks.left);
  // Rolled, then level again; a place held while the view turns; perspective at the same distance.
  const rolled = await a.read("view.navigate", { steps: [{ view: "front" }, { turn: "clockwise", degrees: 30 }] });
  expect(rolled["level"]).toBe(false);
  const level = await a.read("view.navigate", { camera: rolled["camera"], steps: [{ level: true }] });
  expect(level).toMatchObject({ level: true, up: [0, 0, 1] });
  expect(dir(level["looks"])).toEqual(looks.front);
  const held = await a.read("view.navigate", { steps: [{ view: "front" }, { target: [0, 0, 0] }, { turn: "left", degrees: 90, pivot: [40, 0, 0] }] });
  // The pivot was 40 to the right of the middle of the picture, and is so still.
  const shift = [0, 1, 2].map((k) => ([40, 0, 0][k]! - held["camera"].target[k]));
  expectClose(shift.reduce((n, v, k) => n + v * held["right"][k], 0), 40);
  const persp = await a.read("view.navigate", { steps: [{ distance: 200 }, { fov: 35 }] });
  expect(persp["camera"]).toMatchObject({ distance: 200, fov: 35 });
  expectClose(persp["height_mm"], 2 * 200 * Math.tan((35 / 2) * Math.PI / 180), 1e-3);
  expect((await a.read("view.navigate", { camera: persp["camera"], steps: [{ fov: 0 }] }))["camera"].fov).toBeUndefined();

  // It is what screenshot takes; the session's own camera has not moved before that.
  expect((await a.good("view", { id: "view.state" }))["agent"]).toEqual(before);
  const shot = await a.good("screenshot", { camera: iso["camera"] });
  expect(shot["camera"]).toMatchObject({ distance: expect.closeTo(iso["camera"].distance, 3) });
  expect(await a.log()).toBe(log);

  expect((await a.unread("view.navigate", { steps: [{ turn: "around", degrees: 10 }] }))["context"].pointer).toBe("/steps/0/degrees");
  expect((await a.unread("view.navigate", { steps: [{ view: "front" }, { target: { body: "Nothing" } }] }))["context"]).toMatchObject({ step: 1 });
  expect((await a.unread("view.navigate", { saved: "Nothing", steps: [{ level: true }] }))["context"].pointer).toBe("/saved");
});

it("draws one picture in another style, with its surroundings faint, and leaves the design as it was", async () => {
  const a = await parts();
  const log = await a.log(), base = { ...SMALL, view: "iso", labels: "none" };
  const count = (p: Said, q: Said) => { let n = 0; for (let i = 0; i < p["rgba"].length; i += 4) if (p["rgba"][i] !== q["rgba"][i] || p["rgba"][i + 1] !== q["rgba"][i + 1] || p["rgba"][i + 2] !== q["rgba"][i + 2]) n++; return n; };
  const plain = await a.picture(base), wire = await a.picture({ ...base, style: "wireframe" }), shaded = await a.picture({ ...base, style: "shaded" });
  expect(count(plain, await a.picture({ ...base, style: "shaded_with_edges" }))).toBe(0);
  expect(count(plain, wire)).toBeGreaterThan(5000);
  expect(count(plain, shaded)).toBeGreaterThan(200);
  expect(count(shaded, wire)).toBeGreaterThan(5000);

  const alone = await a.picture({ ...base, isolate: ["Base"], rest: "hidden" }), ghost = await a.picture({ ...base, isolate: ["Base"], rest: "transparent" }), lines = await a.picture({ ...base, isolate: ["Base"], rest: "wireframe" });
  expect(count(alone, ghost)).toBeGreaterThan(2000);
  expect(count(alone, lines)).toBeGreaterThan(100);
  expect(count(alone, lines)).toBeLessThan(count(alone, ghost));
  // Also where the style itself draws no edges.
  const bare = await a.picture({ ...base, style: "shaded", isolate: ["Base"], rest: "hidden" }), lined = await a.picture({ ...base, style: "shaded", isolate: ["Base"], rest: "wireframe" });
  expect(count(bare, lined)).toBeGreaterThan(100);
  // A body drawn as lines covers nothing: what is behind it is labelled all the same.
  const down = await a.good("screenshot", { ...SMALL, view: "top", labels: "bodies", isolate: ["Base"], rest: "wireframe" });
  expect(down["labelled"].map((l: Said) => l["body"])).toContain("Base");

  // The same view again, without the options: nothing stayed.
  expect(count(plain, await a.picture(base))).toBe(0);
  expect(await a.log()).toBe(log);
  expect((await a.bad("screenshot", { ...base, rest: "wireframe" }))["context"].pointer).toBe("/rest");
  expect((await a.bad("screenshot", { ...base, style: "x-ray" }))["context"].pointer).toBe("/style");
});

it("shows the planes, axes, points and sketches one picture asks for, and all that is hidden", async () => {
  const a = await parts();
  await a.run("construct.plane.offset", { base: "XY", offset: 60, name: "High" });
  await a.run("construct.point", { refs: [{ point: [60, 60, 0] }], with: { name: "Mark" } });
  await a.run("construct.axis", { refs: [{ point: [70, 0, 0] }, { point: [70, 0, 40] }], with: { name: "Post" } });
  const sketch = (await a.run("sketch.create", { plane: "XY", name: "Outline" }))["feature"];
  await a.run("sketch.circle.center", { center: [80, 0], diameter: 30 });
  await a.run("sketch.finish", {});
  const log = await a.log(), base = { ...SMALL, camera: { target: [40, 10, 30], yaw: 45, pitch: 30, distance: 260 }, labels: "none" };
  const same = (p: Said, q: Said) => Buffer.compare(Buffer.from(p["rgba"]), Buffer.from(q["rgba"])) === 0;
  const plain = await a.picture(base), none = await a.picture({ ...base, reference: { planes: false, sketches: false } });
  expect(same(plain, none)).toBe(false);
  expect(same(plain, await a.picture({ ...base, reference: { planes: ["High"], sketches: [sketch] } }))).toBe(true);
  expect(same(none, await a.picture({ ...base, reference: { planes: false, sketches: ["Outline"] } }))).toBe(false);
  // Points and axes, all of them or by name.
  for (const [kind, name] of [["points", "Mark"], ["axes", "Post"]] as const) {
    expect(same(plain, await a.picture({ ...base, reference: { [kind]: false } })), kind).toBe(false);
    expect(same(plain, await a.picture({ ...base, reference: { [kind]: [name] } })), kind).toBe(true);
  }
  expect(same(plain, await a.picture({ ...base, show_all: true }))).toBe(true);
  expect(same(plain, await a.picture(base))).toBe(true);
  expect(await a.log()).toBe(log);
  // A sketch that a feature used is not drawn any more, but with everything there is.
  await a.run("solid.extrude", { sketch, distance: 5, name: "Disc" });
  const used = await a.picture(base), all = await a.picture({ ...base, show_all: true });
  expect(same(used, all)).toBe(false);
  expect(same(used, await a.picture({ ...base, reference: { sketches: [sketch] } }))).toBe(false);
  expect((await a.bad("screenshot", { ...base, reference: { planes: ["Low"] } }))).toMatchObject({ code: "UnresolvedReference", recovery: expect.stringContaining("High") });
  expect((await a.bad("screenshot", { ...base, reference: { lights: true } }))["context"].pointer).toBe("/reference/lights");
});

it("tells the sorts of surfaces and the components by colours that a picture can take", async () => {
  const a = await parts();
  await a.run("solid.cylinder", { diameter: 10, height: 10, base: [20, 15, 0], operation: "cut", targets: ["Base"] });
  const log = await a.log(), sorts = await a.read("inspect.surface_types", { types: ["cylinder"] });
  expect(sorts["types"]).toMatchObject([{ type: "plane", count: 12 }, { type: "cylinder", count: 1, faces: [{ body: "Base" }] }]);
  expectClose(sorts["types"][1].area_mm2, Math.PI * 10 * 10, 1e-6);
  expect(sorts["types"][0].faces).toBeUndefined();
  const shot = await a.picture({ ...SMALL, view: "iso", labels: "none", analysis: "inspect.surface_types" });
  expect(shot["legend"]).toEqual(sorts["types"].map((t: Said) => ({ color: t["color"], means: t["type"] })));
  expect(shot.near(sorts["types"][0].color)).toBeGreaterThan(3000);

  const own = await a.read("inspect.colored_components");
  expect(own["components"].map((c: Said) => [c["name"], c["bodies"]])).toEqual([["Base", ["Base"]], ["Lid", ["Lid"]]]);
  const parted = await a.picture({ ...SMALL, view: "iso", labels: "none", analysis: { id: "inspect.colored_components" } });
  for (const c of own["components"]) expect(parted.near(c["color"]), c["name"]).toBeGreaterThan(500);
  const mine = await a.picture({ ...SMALL, view: "iso", labels: "none", paint: [{ color: "#ff00ff", bodies: ["Lid"], means: "the lid" }] });
  expect(mine["legend"]).toEqual([{ color: "#ff00ff", means: "the lid" }]);
  expect(mine.near("#ff00ff")).toBeGreaterThan(1000);
  expect(await a.log()).toBe(log);

  expect((await a.bad("screenshot", { analysis: "model.measure" }))["context"].pointer).toBe("/analysis");
  expect((await a.bad("screenshot", { analysis: { id: "inspect.overhang", params: { angle: 100 } } }))["context"].pointer).toBe("/analysis/params/angle");
  expect((await a.bad("screenshot", { paint: [{ color: "#ff00ff", bodies: ["Nothing"] }] }))["code"]).toBe("UnresolvedReference");
  expect((await a.bad("screenshot", { paint: [{ color: "pink" }] }))["context"].pointer).toBe("/paint/0/color");
  expect((await a.unread("inspect.colored_components", { components: ["Base", "Nothing"] }))["context"].pointer).toBe("/components/1");
});

it("measures what a print has to hold up, flat, round and the other way up", async () => {
  const a = await parts(), stacked = await a.read("inspect.overhang");
  expect(stacked).toMatchObject({ passes: false, limit_deg: 45, lowest: { height_mm: 30 }, faces: [{ body: "Lid", area_mm2: expect.closeTo(1200, 6), share: 1, steepest_deg: 90, exact: true }], on_plate: [{ body: "Base" }], unproven: [] });
  expect(await a.read("inspect.overhang", { each_on_plate: true })).toMatchObject({ passes: true, total_area_mm2: 0, on_plate: [{}, {}] });
  const shot = await a.good("screenshot", { ...SMALL, view: "bottom", analysis: { id: "inspect.overhang" } });
  expect(shot["legend"][0].means).toMatch(/45°/);

  const b = agentClient();
  await b.run("solid.sphere", { center: [0, 0, 10], diameter: 20, name: "Ball" });
  const ball = await b.read("inspect.overhang", { angle: 30 }), cap = 2 * Math.PI * 100 * (1 - Math.sin(Math.PI / 6));
  expect(ball["passes"]).toBe(false);
  expect(Math.abs(ball["total_area_mm2"] / cap - 1)).toBeLessThan(5e-3);
  expect(ball["steepest"].deg).toBeGreaterThan(89);
  // The roof of a tunnel is steepest at its crown and lowest where it starts to lean too far: that place is the one said.
  const t = agentClient();
  await t.run("solid.box", { corner: [-10, 0, 0], length: 20, width: 30, height: 20, name: "Block" });
  await t.run("solid.cylinder", { diameter: 10, height: 30, base: [0, 0, 10], axis: [0, 1, 0], operation: "cut", targets: ["Block"] });
  const roof = (await t.read("inspect.overhang"))["lowest"];
  expectClose(roof.height_mm, 10 + 5 * Math.SQRT1_2, 0.2);
  expectClose(roof.at[2], roof.height_mm, 1e-9);
  // Nothing of a cylinder on its end leans; lying down it does.
  const c = agentClient();
  await c.run("solid.cylinder", { diameter: 10, height: 30, base: [0, 0, 0], name: "Pin" });
  expect(await c.read("inspect.overhang", { angle: 1 })).toMatchObject({ passes: true, unproven: [] });
  const lying = await c.read("inspect.overhang", { direction: [1, 0, 0] });
  expectClose(lying["total_area_mm2"] / (30 * 10 * Math.PI / 4), 1, 5e-3);
  expect((await c.unread("inspect.overhang", { angle: -1 }))["context"].pointer).toBe("/angle");
  expect((await c.unread("inspect.overhang", { bodies: ["Nothing"] }))["context"].pointer).toBe("/bodies/0");
});

it("reads the net of a spline face and how curves bend", async () => {
  const a = agentClient();
  const sketch = (await a.run("sketch.create", { plane: "XZ" }))["feature"];
  const curve = (await a.run("sketch.spline.control_point", { points: [[0, 0], [10, 8], [20, -8], [30, 0]] }))["created"].curves[0];
  await a.run("sketch.finish", {});
  await a.run("surface.extrude", { sketch, curves: [curve], distance: 20, name: "Sheet" });
  const log = await a.log(), face = (await a.read("model.faces", { body: "Sheet" }))["faces"][0]["face"];
  const net = (await a.read("inspect.control_net", { faces: [face] }))["nets"][0];
  expect(net).toMatchObject({ count: { u: 4, v: 2 }, degree: { u: 3, v: 1 }, rational: false, knots: { u: [0, 0, 0, 0, 1, 1, 1, 1] } });
  // The sketch's own control points, along both borders.
  const sign = Math.sign(net["points"][1][0][2]);
  for (const j of [0, 1]) expectClose(net["points"].map((r: number[][]) => [r[j]![0]!, r[j]![2]!]).flat(), [0, 0, 10, 8 * sign, 20, -8 * sign, 30, 0], 1e-9);
  expectClose(net["shortest_leg_mm"], Math.hypot(10, 8), 1e-9);

  // A Bezier's bend at its start: 2/3 of the area its first two legs span over the cube of the first.
  const start = (2 / 3) * 240 / Math.hypot(10, 8) ** 3;
  const combs = (await a.read("inspect.curvature_comb", { curves: [curve], sketch, density: 41 }))["combs"];
  expect(combs).toMatchObject([{ item: "curve", turns_over: 1 }]);
  expectClose(Math.abs(combs[0].places[0][1]), start, 1e-9);
  const over = (await a.read("inspect.curvature_comb", { faces: [face], count: 1, density: 41 }))["combs"];
  expect(over.map((c: Said) => c["turns_over"])).toEqual([1, 0]);
  expectClose(Math.abs(over[0].places[0][1]), start, 1e-6);
  const shot = await a.good("screenshot", { ...SMALL, view: "iso", analysis: { id: "inspect.control_net", params: { faces: [face] } } });
  expect(shot["legend"]).toHaveLength(1);
  expect(await a.log()).toBe(log);

  // A line that runs into an arc: tangent, and the bend jumps by the arc's.
  const b = agentClient();
  const slot = (await b.run("sketch.create", { plane: "XY" }))["feature"];
  const line = (await b.run("sketch.line", { points: [[-30, 0], [0, 0]] }))["created"].curves[0];
  const arc = (await b.run("sketch.arc.center_point", { center: [0, 20], start: [0, 0], sweep: 90 }))["created"].curves[0];
  const met = await b.read("inspect.curvature_comb", { curves: [line, arc], sketch: slot, places: false });
  expect(met["combs"]).toMatchObject([{ max_curvature_per_mm: 0, min_radius_mm: null }, { min_radius_mm: expect.closeTo(20, 9), turns_over: 0, swells: 0 }]);
  expect(met["combs"][0].places).toBeUndefined();
  expect(met["joins"]).toMatchObject([{ items: [0, 1], angle_deg: expect.closeTo(0, 6), curvature_jump_per_mm: expect.closeTo(1 / 20, 9) }]);
  expect((await b.unread("inspect.curvature_comb", {}))["code"]).toBe("BadParams");
  expect((await b.unread("inspect.curvature_comb", { curves: ["none"], sketch: slot }))["context"].pointer).toBe("/curves/0");
  await b.run("sketch.finish", {});
  await b.run("solid.box", { corner: [0, 0, 0], length: 5, width: 5, height: 5, name: "Box" });
  const flat = (await b.read("model.faces", { body: "Box" }))["faces"][0]["face"];
  expect((await b.unread("inspect.control_net", { faces: [flat] }))["context"].pointer).toBe("/faces/0");
});

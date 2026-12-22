// What later steps, other components and the design's records make of a solid.move or solid.mirror step when the design is
// edited after it: bodies added to a move or taken from it, components moved, looks, threads and pictures on moved bodies,
// and the values at the edges of what the two commands take.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { MAX_ID_CHARS } from "../src/log/document.js";
import { weldMesh } from "../src/mesh/trimesh.js";
import { uniqueBodyName } from "../src/ops/bodyMotion.js";
import { loadableCommands, loadedParamsError, PilotCadOps } from "../src/ops/cadops.js";
import { stlBinary } from "../src/ops/stl.js";
import type { Vec3 } from "../src/kernel/types.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const fresh = () => new PilotCadOps(kernel, solver);
const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
const stepOf = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!;
const roleOf = (ops: PilotCadOps, step: string, normal: Vec3) => stepOf(ops, step).topology!.faces.find((f) => f.normal.every((v, i) => Math.abs(v - normal[i]!) < 1e-6))!.role;
const statuses = (ops: PilotCadOps) => [...new Set(ops.getState().steps.map((s) => s.status))];

function expectBox(ops: PilotCadOps, name: string, min: Vec3, max: Vec3): void {
  const m = ops.getState().bodies.find((b) => b.name === name)!.measures;
  expectClose(m.bbox.min, min, 1e-6);
  expectClose(m.bbox.max, max, 1e-6);
}

/** The design built again from its log as a file holds it, which must be the design as it stands. */
function expectReopens(ops: PilotCadOps): void {
  const parsed = parseLog(serializeLog(ops.entries(), "2026-12-22T00:00:00.000Z"), loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  const cold = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry), { assets: ops.assets });
  expect(cold.getState().steps.map((s) => [s.stepId, s.status])).toEqual(ops.getState().steps.map((s) => [s.stepId, s.status]));
  expect(cold.getState().bodies).toEqual(ops.getState().bodies);
}

/** A 4 mm square boss, 5 mm high, joined to `body` on a face it names. */
function boss(ops: PilotCadOps, face: { step: string; role: string }, body: string): string {
  must(ops.sketch.create({ plane: { face } }, meta(ops, "on the face")));
  must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [9, 9] }, meta(ops, "a boss")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: 5, operation: "join", targets: [body] }, meta(ops, "raise it"))).feature;
}

/** Two surface bodies 20 mm wide and 10 mm high in the XZ plane, SheetA at x 0 and SheetB at x 100. */
function sheets(ops: PilotCadOps): void {
  for (const [name, x] of [["SheetA", 0], ["SheetB", 100]] as const) {
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[x, 0], [x + 20, 0]] }, meta(ops, "a line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.surface.extrude({ curves: ["l1"], distance: 10, name }, meta(ops, name)));
  }
}

/** Closed mesh cubes imported at the given x, each in the component its import makes; moved into the root component. */
function meshCubes(ops: PilotCadOps, ...cubes: readonly (readonly [name: string, x: number, size: number])[]): void {
  for (const [name, x, size] of cubes) {
    const corner = (i: number) => [(i & 1 ? size : 0) + x, i & 2 ? size : 0, i & 4 ? size : 0];
    const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    const points = quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d].flatMap((i) => corner(i!)));
    const { asset } = must(ops.addAsset(stlBinary([weldMesh(points, Array.from({ length: points.length / 3 }, (_, i) => i), 0)], name).bytes));
    run(ops, "file.insert_mesh", { path: asset, name, units: "mm", gap: 0 });
  }
  run(ops, "component.move_bodies", { bodies: cubes.map(([name]) => name), component: "root" });
  run(ops, "component.activate", { component: "root" });
}

describe("a move whose bodies are edited", () => {
  it("keeps the names its faces had, so the steps on them stay when a body is added or taken away", () => {
    const ops = fresh();
    box(ops, { name: "A" });
    box(ops, { name: "B", p0: [100, 0], p1: [120, 20] });
    const one = run(ops, "solid.move", { bodies: ["A"], translate: [0, 0, 10] });
    boss(ops, { step: one.feature, role: "top" }, "A");
    must(ops.amend(one.feature, { bodies: ["B", "A"] }, meta(ops, "B too")));
    expect(statuses(ops)).toEqual(["ok"]);
    expectBox(ops, "A", [0, 0, 10], [40, 30, 35]);
    expectBox(ops, "B", [100, 0, 10], [120, 20, 30]);
    expectReopens(ops);
    must(ops.amend(one.feature, { bodies: ["A"] }, meta(ops, "A alone again")));
    expect(statuses(ops)).toEqual(["ok"]);
    // B alone: the boss is on a face of A, which the move no longer names, and not on B's.
    must(ops.amend(one.feature, { bodies: ["B"] }, meta(ops, "B alone")));
    expect(ops.getState().conflicts.map((c) => c.ref)).toEqual([{ step: one.feature, role: "top" }]);
  });

  it("keeps the names of a move of several when one is left, in a pasted copy too", () => {
    const ops = fresh();
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    const a = box(ops, { name: "A" }).extrude;
    box(ops, { name: "B", p0: [100, 0], p1: [120, 20] });
    const both = run(ops, "solid.move", { bodies: ["A", "B"], translate: [0, 0, 10] });
    boss(ops, { step: both.feature, role: `${a.feature}:top` }, "A");
    must(ops.amend(both.feature, { bodies: ["A"] }, meta(ops, "A alone")));
    expect(statuses(ops)).toEqual(["ok"]);
    expectBox(ops, "A", [0, 0, 10], [40, 30, 35]);
    expectBox(ops, "B", [100, 0, 0], [120, 20, 20]);
    run(ops, "component.paste_new", { component: part, translate: [0, 200, 0] });
    expect(statuses(ops)).toEqual(["ok"]);
    expectReopens(ops);
  });

  it("leaves a thicken on the surface it was made of, and a taken-back move too", () => {
    const ops = fresh();
    sheets(ops);
    const m = run(ops, "solid.move", { bodies: ["SheetA", "SheetB"], translate: [0, 0, 5] });
    must(ops.surface.thicken({ bodies: ["SheetB"], thickness: 2, symmetric: true, name: "Plate" }, meta(ops, "a plate")));
    must(ops.amend(m.feature, { bodies: ["SheetA"] }, meta(ops, "A alone")));
    expectBox(ops, "Plate", [100, -1, 0], [120, 1, 10]);
    expectReopens(ops);
    must(ops.retract(m.feature, meta(ops, "no move")));
    expect(stepOf(ops, m.feature)?.status).not.toBe("ok");
    expectBox(ops, "Plate", [100, -1, 0], [120, 1, 10]);
  });

  it("leaves a thicken of a body moved alone on that body", () => {
    const ops = fresh();
    sheets(ops);
    const m = run(ops, "solid.move", { bodies: ["SheetA"], translate: [0, 0, 5] });
    must(ops.surface.thicken({ bodies: ["SheetA"], thickness: 2, symmetric: true, name: "Plate" }, meta(ops, "a plate")));
    must(ops.amend(m.feature, { bodies: ["SheetB"] }, meta(ops, "the other sheet")));
    expectBox(ops, "Plate", [0, -1, 0], [20, 1, 10]);
    expectReopens(ops);
  });

  it("a thicken given the other moved surface follows it", () => {
    const ops = fresh();
    sheets(ops);
    run(ops, "solid.move", { bodies: ["SheetA", "SheetB"], translate: [0, 0, 5] });
    const t = must(ops.surface.thicken({ bodies: ["SheetB"], thickness: 2, symmetric: true, name: "Plate" }, meta(ops, "a plate")));
    must(ops.amend(t.feature, { thickness: 4 }, meta(ops, "thicker")));
    expectBox(ops, "Plate", [100, -2, 5], [120, 2, 15]);
    must(ops.amend(t.feature, { bodies: ["SheetA"] }, meta(ops, "the other sheet")));
    expectBox(ops, "Plate", [0, -2, 5], [20, 2, 15]);
    expectReopens(ops);
  });

  it("a conversion given the other moved mesh converts that one", () => {
    const ops = fresh();
    meshCubes(ops, ["Small", 0, 10], ["Large", 50, 30]);
    const m = run(ops, "solid.move", { bodies: ["Small", "Large"], translate: [0, 0, 5] });
    const c = run(ops, "mesh.convert", { body: "Small" });
    // A cube is 12 triangles as a mesh and 6 flat faces as a solid.
    const faces = () => ops.getState().bodies.map((b) => [b.name, b.measures.faces]);
    expect(faces()).toEqual([["Small", 6], ["Large", 12]]);
    must(ops.amend(c.feature, { body: "Large" }, meta(ops, "the large one")));
    expect(faces()).toEqual([["Small", 12], ["Large", 6]]);
    expectBox(ops, "Large", [50, 0, 5], [80, 30, 35]);
    expect(ops.getState().bodies.find((b) => b.name === "Large")!.measures.volume_mm3).toBeCloseTo(27000, 4);
    expectReopens(ops);
    must(ops.retract(m.feature, meta(ops, "no move")));
    expect(faces()).toEqual([["Small", 12], ["Large", 6]]);
    expectBox(ops, "Large", [50, 0, 0], [80, 30, 30]);
  });

  it("takes a new axis line or mirror face picked on the body as it is after the step", () => {
    const ops = fresh();
    const a = box(ops, { name: "A" }).extrude;
    const edge = stepOf(ops, a.feature).topology!.edges.find((e) => e.midpoint[0] === 40 && e.midpoint[1] === 30)!.role;
    const m = run(ops, "solid.move", { bodies: ["A"], axis: [0, 0, 1], angle: 180 });
    must(ops.amend(m.feature, { about: { edge: { step: m.feature, role: edge } } }, meta(ops, "about its corner")));
    expect(ops.entries().at(-1)!.entry).toMatchObject({ kind: "amend", params: { about: { edge: { step: a.feature, role: edge } } } });
    expectBox(ops, "A", [40, 30, 0], [80, 60, 20]);
    must(ops.undo(meta(ops, "back")));
    must(ops.undo(meta(ops, "back")));

    const i = run(ops, "solid.mirror", { bodies: ["A"], plane: "YZ", combine: true });
    const right = `${a.feature}:${roleOf(ops, a.feature, [1, 0, 0])}`;
    must(ops.amend(i.feature, { plane: { face: { step: i.feature, role: right } } }, meta(ops, "in its right face")));
    expectBox(ops, "A", [0, 0, 0], [80, 30, 20]);
    // A face only the image has is none the body had before the step.
    const image = stepOf(ops, i.feature).topology!.faces.find((f) => f.role.startsWith(`${i.feature}:`))!.role;
    expect(refused(ops.amend(i.feature, { plane: { face: { step: i.feature, role: image } } }, meta(ops, "in the image's")), "BadParams").what).toContain("built before step");
    expectReopens(ops);
  });
});

describe("a moved or mirrored body beside its components", () => {
  const placed = (x: number) => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0];
  /** A component placed at x, active from here on; its id. */
  const part = (ops: PilotCadOps, name: string, x = 0) => must(ops.component.create({ name, transform: placed(x) as never }, meta(ops, name))).component!;
  const root = (ops: PilotCadOps) => run(ops, "component.activate", { component: "root" });
  const shift = (ops: PilotCadOps, component: string) => run(ops, "occurrence.move", { occurrence: component, translate: [50, 0, 0], move_grounded: true });

  it("an image, a copy and a body added on an edit stay where they were made when the component read moves", () => {
    const mirrored = fresh();
    const source = part(mirrored, "Source", 100);
    const inner = box(mirrored, { name: "Inner" }).extrude;
    root(mirrored);
    part(mirrored, "Own");
    box(mirrored, { name: "Own", p1: [10, 10] });
    run(mirrored, "solid.mirror", { bodies: ["Own"], plane: { face: { step: inner.feature, role: roleOf(mirrored, inner.feature, [-1, 0, 0]) } }, name: "Across" });
    shift(mirrored, source);
    expectBox(mirrored, "Across", [190, 0, 0], [200, 10, 20]);

    const copied = fresh();
    const holder = part(copied, "Holder", 100);
    box(copied);
    root(copied);
    run(copied, "solid.move", { bodies: ["Box"], translate: [0, 0, 30], copy: true, name: "Copy" });
    shift(copied, holder);
    expectBox(copied, "Copy", [100, 0, 30], [140, 30, 50]);

    // Turned about the design's Z axis: each body by where its component stood when it was named.
    const turned = fresh();
    const both = part(turned, "Both", 100);
    box(turned, { name: "A" });
    box(turned, { name: "B", p0: [0, 50], p1: [10, 60] });
    const m = run(turned, "solid.move", { bodies: ["A"], origin: [0, 0, 0], angle: 180 });
    expectBox(turned, "A", [-240, -30, 0], [-200, 0, 20]);
    shift(turned, both);
    must(turned.amend(m.feature, { bodies: ["A", "B"] }, meta(turned, "B too")));
    expectBox(turned, "A", [-240, -30, 0], [-200, 0, 20]);
    expectBox(turned, "B", [-310, -60, 0], [-300, -50, 20]);
    expectReopens(turned);
  });

  it("turns about a line of another, turned component, and about the one it is given instead", () => {
    const ops = fresh();
    must(ops.component.create({ name: "Frame", transform: [0, -1, 0, 100, 1, 0, 0, 0, 0, 0, 1, 0] }, meta(ops, "a quarter turn, 100 mm along X")));
    const hinge = box(ops, { name: "Hinge" }).extrude;
    root(ops);
    const spare = box(ops, { name: "Spare", p0: [300, 0], p1: [310, 10] }).extrude;
    box(ops, { name: "Lid", p1: [10, 10], distance: 5 });
    const upright = (step: string, x: number) => ({ step, role: stepOf(ops, step).topology!.edges.find((e) => /^side:.*\|side:/.test(e.role) && Math.abs(e.midpoint[0] - x) < 1e-6 && Math.abs(e.midpoint[1]) < 1e-6)!.role });
    const about = (edge: { step: string; role: string }) => run(ops, "solid.move", { bodies: ["Lid"], about: { edge }, axis: [0, 0, 1], angle: 180 });
    about(upright(hinge.feature, 0));
    expectBox(ops, "Lid", [190, -10, 0], [200, 0, 5]);
    must(ops.undo(meta(ops, "back")));
    const m = about(upright(spare.feature, 300));
    expectBox(ops, "Lid", [590, -10, 0], [600, 0, 5]);
    must(ops.retract(spare.feature, meta(ops, "the spare is gone")));
    const conflict = ops.getState().conflicts.find((c) => c.ownerStep === m.feature)!;
    must(ops.resolve(conflict.conflictKey, { rebind: upright(hinge.feature, 0) }, meta(ops, "the hinge")));
    expectBox(ops, "Lid", [190, -10, 0], [200, 0, 5]);
    expectReopens(ops);
  });

  it("goes along when component.move_bodies puts it into another component", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    run(ops, "solid.move", { bodies: ["Box"], translate: [0, 0, 10] });
    const target = part(ops, "Target");
    root(ops);
    run(ops, "component.move_bodies", { bodies: ["Box"], component: target });
    const before = ops.getState().bodies[0]!.measures.bbox;
    boss(ops, { step: extrude.feature, role: "top" }, "Box");
    expect(statuses(ops)).toEqual(["ok"]);
    expect(ops.getState().bodies[0]!.measures.bbox.max[2]).toBeCloseTo(before.max[2] + 5, 6);
    expectReopens(ops);
  });

  it("a mirror whose face is gone can be dropped", () => {
    const ops = fresh();
    const wall = box(ops, { name: "Wall", p0: [100, 0], p1: [110, 10] }).extrude;
    box(ops);
    run(ops, "solid.mirror", { bodies: ["Box"], plane: { face: { step: wall.feature, role: roleOf(ops, wall.feature, [-1, 0, 0]) } }, name: "Image" });
    must(ops.retract(wall.feature, meta(ops, "no wall")));
    must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { retract: true }, meta(ops, "no image")));
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Box"]);
    expect(ops.getState().conflicts).toEqual([]);
    expectReopens(ops);
  });
});

describe("what a moved body carries", () => {
  /** The looks on `name`'s faces: each face's middle and its look. */
  const painted = (ops: PilotCadOps, name: string) => {
    const d = ops.displayBodies().find((b) => b.name === name)!;
    return d.looks!.faces.map(([i, look]) => [d.topology!.faces.find((f) => f.index === i)!.center.map((v) => Math.round(v * 10) / 10), look.name]);
  };

  it("a look given after the move to a face named by the body's maker is on the face where it is", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    run(ops, "solid.move", { bodies: ["Box"], translate: [100, 0, 50] });
    run(ops, "appearance.assign", { faces: [{ step: extrude.feature, role: "top" }], appearance: "Copper" });
    expect(painted(ops, "Box")).toEqual([[[120, 15, 70], "Copper"]]);
  });

  it("a painted face split after the move is painted on both sides, on a copy and an image too", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    run(ops, "appearance.assign", { faces: [{ step: extrude.feature, role: "bottom" }], appearance: "Copper" });
    run(ops, "solid.move", { bodies: ["Box"], translate: [100, 0, 0] });
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a slot")));
    must(ops.sketch.rectangleTwoPoint({ p0: [110, -10], p1: [115, 60] }, meta(ops, "right across")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 200, extent: "symmetric", operation: "cut", targets: ["Box"] }, meta(ops, "cut it in two")));
    run(ops, "solid.move", { bodies: ["Box"], translate: [0, 0, 80], copy: true, name: "Copy" });
    run(ops, "solid.mirror", { bodies: ["Box"], plane: "YZ", name: "Image" });
    for (const name of ["Box", "Copy", "Image"]) expect(painted(ops, name)).toHaveLength(2);
  });

  it("a thread mirrored onto itself is listed once", () => {
    const ops = fresh();
    box(ops);
    must(ops.solid.hole({ position: [20, 15, 20], direction: [0, 0, -1], depth: 10, thread: "M6x1", series: "iso_metric_coarse", targets: ["Box"] }, meta(ops, "a tapped hole")));
    for (let k = 0; k < 3; k++) {
      run(ops, "solid.mirror", { bodies: ["Box"], plane: "YZ", combine: true });
      expect(ops.getState().threads!.map((t) => [t.axis_point[0], t.hand])).toEqual([[20, "right"], [-20, "left"]]);
    }
    expectReopens(ops);
  });

  it("a picture on a face goes with the body", () => {
    const ops = fresh();
    box(ops);
    // The first 26 bytes of a PNG of 4 × 4 pixels: as much as a canvas reads when it lands.
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4, 0, 0, 0, 4, 8, 6, 0, 0, 0, 0, 0, 0, 0]);
    const { asset } = must(ops.addAsset(png));
    run(ops, "canvas.decal", { path: asset, face: [20, 15, 20], width: 10 });
    const middle = () => {
      const c = ops.getState().canvases[0]!.corners;
      return [0, 1, 2].map((i) => c.reduce((sum, p) => sum + p[i]!, 0) / 4);
    };
    expectClose(middle(), [20, 15, 20], 1e-6);
    run(ops, "solid.move", { bodies: ["Box"], translate: [0, 0, 50] });
    expectClose(middle(), [20, 15, 70], 1e-6);
    run(ops, "solid.move", { bodies: ["Box"], axis: [1, 0, 0], angle: 90 });
    expectClose(middle(), [20, -70, 15], 1e-6);
    expectReopens(ops);
  });
});

describe("the edges of what solid.move and solid.mirror take", () => {
  it("defines a parameter inside a distance, on the call and on an edit", () => {
    const ops = fresh();
    box(ops);
    const m = run(ops, "solid.move", { bodies: ["Box"], translate: ["gap = 10 mm", 0, "gap * 2"] });
    expect(m.defined).toEqual(["gap"]);
    expectBox(ops, "Box", [10, 0, 20], [50, 30, 40]);
    run(ops, "parameters.change", { name: "gap", expression: "5 mm" });
    expectBox(ops, "Box", [5, 0, 10], [45, 30, 30]);
    must(ops.amend(m.feature, { translate: [0, "side = 7 mm", 0] }, meta(ops, "sideways")));
    expectBox(ops, "Box", [0, 7, 0], [40, 37, 20]);
    expectReopens(ops);
  });

  it("refuses a matrix, a distance or a plane out of range, and an axis line said twice", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
    const edge = { step: extrude.feature, role: "side:l1|side:l2" };
    const turn = { axis: [0, 0, 1], angle: 3 };
    const no = (id: string, params: Record<string, unknown>, why: RegExp) => expect(refused(ops.execute(id, { bodies: ["Box"], ...params }, meta(ops, "refused")), "BadParams").what).toMatch(why);
    no("solid.move", { matrix: identity.slice(1) }, /12 numbers/);
    no("solid.move", { matrix: identity, tolerance: 1 }, /at most/);
    no("solid.move", { matrix: [1, 0, 0, 2e9, 0, 1, 0, 0, 0, 0, 1, 0] }, /1e9/);
    no("solid.move", { translate: [2e9, 0, 0] }, /1e9/);
    no("solid.move", { about: { edge }, ...turn, origin: [0, 0, 0] }, /absent with about/);
    no("solid.move", { about: { edge, face: edge }, ...turn }, /about/);
    no("solid.mirror", { plane: { origin: [1e300, 0, 0], normal: [1, 0, 0] } }, /1e9/);
  });

  it("turns by whole turns more than a rotation in radians can count, and stays rigid", () => {
    const ops = fresh();
    box(ops);
    run(ops, "solid.move", { bodies: ["Box"], angle: 237600000000000000 }); // 660,000,000,000,000 whole turns
    expectBox(ops, "Box", [0, 0, 0], [40, 30, 20]);
    run(ops, "solid.move", { bodies: ["Box"], angle: 360 * 1e6 + 90 });
    expectBox(ops, "Box", [-30, 0, 0], [0, 40, 20]);
  });

  it("names a copy of a body with the longest name so that the design opens again", () => {
    const ops = fresh();
    const name = "n".repeat(MAX_ID_CHARS);
    box(ops, { name });
    run(ops, "solid.move", { bodies: [name], translate: [100, 0, 0], copy: true });
    run(ops, "solid.mirror", { bodies: [name], plane: "YZ" });
    const names = ops.getState().bodies.map((b) => b.name);
    expect(names.slice(1)).toEqual([2, 3].map((k) => `${"n".repeat(MAX_ID_CHARS - 4)} (${k})`));
    expectReopens(ops);
    // A character of two code units is kept or dropped whole.
    const wide = "😀".repeat(MAX_ID_CHARS / 2);
    expect(uniqueBodyName(`x${wide.slice(0, -1)}`.slice(0, MAX_ID_CHARS), (n) => !n.endsWith("(2)"))).toMatch(/^x(😀)+ \(2\)$/u);
  });
});

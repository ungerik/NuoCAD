// sketch.group.open: a group's contents edited in place, as one step (docs/plans/2027-01-01-agent-command-interfaces.md). All
// outside stays where it is, what ties the group to it is kept, and the group closes on its new shape.

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type P = Record<string, any>;
type Said = Pick<OpResult, "created" | "feature"> & P;
const ID = "sketch.group.open";
const run = (ops: DesignOps, id: string, params: P = {}): Said => must(ops.execute(id, params, meta(ops, id))) as Said;
const no = (ops: DesignOps, params: P) => {
  const before = JSON.stringify(ops.entries()), e = refused(ops.execute(ID, params, meta(ops, ID)), "BadParams");
  expect(JSON.stringify(ops.entries())).toBe(before);
  return e;
};
const read = (ops: DesignOps, id: string, params: P = {}) => must(ops.read(id, params)) as P;
const shown = (ops: DesignOps) => read(ops, "sketch.inspect", { sketch: "S" });
const curve = (ops: DesignOps, id: string) => shown(ops)["curves"].find((c: P) => c["id"] === id) as P;
const at = (ops: DesignOps, id: string) => shown(ops)["points"].find((q: P) => q["id"] === id)?.at as [number, number];
const length = (ops: DesignOps, id: string) => { const c = curve(ops, id); return Math.hypot(c["end_at"][0] - c["start_at"][0], c["end_at"][1] - c["start_at"][1]); };
const group = (ops: DesignOps) => shown(ops)["groups"][0] as P;
const replays = (ops: DesignOps) => expect(shown(reopened(ops))).toEqual(shown(ops));
const e = (command: string, params: P) => ({ command, params });

/** A 20 × 10 rectangle l1 to l4 with its width and height, a group of it, and the wall w beside it that its origin is 15 mm from. */
function tab(scale: "fixed" | "free" = "fixed") {
  const ops = new DesignOps(kernel, solver);
  run(ops, "sketch.create", { plane: "XY", name: "S" });
  run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [20, 10] });
  const width = run(ops, "sketch.dimension", { entities: ["l1"], type: "length", value: 20 }).created!.dimensions![0]!;
  const height = run(ops, "sketch.dimension", { entities: ["l2"], type: "length", value: 10 }).created!.dimensions![0]!;
  const wall = run(ops, "sketch.line", { points: [[-15, -20], [-15, 30]], connect: false }).created!.curves[0]!;
  const made = run(ops, "sketch.group.make", { curves: ["l1", "l2", "l3", "l4"], origin: "l1.start", name: "Tab", scale });
  const tie = run(ops, "sketch.dimension", { entities: [made["origin"], wall], type: "distance", value: 15 }).created!.dimensions![0]!;
  return { ops, width, height, wall, tie, grp: made["group"] as string, axis: made["axis"] as string, origin: made["origin"] as string, held: made["held"] as string[] };
}

describe(ID, () => {
  it("changes the group's shape in one step, and everything outside stays", () => {
    const t = tab(), { ops } = t, before = shown(ops), log = ops.entries().length;
    const r = run(ops, ID, { group: t.grp, edits: [
      e("sketch.delete", { entities: [t.width] }),
      e("sketch.dimension", { entities: ["l1"], type: "length", value: 30 }),
      e("sketch.circle.center", { center: [10, 5], radius: 2 }),
      e("sketch.dimension", { entities: ["$2.created.curves.0"], type: "diameter", value: 5 }),
    ] });
    expect(ops.entries().length).toBe(log + 1);
    expect(r).toMatchObject({ group: t.grp, axis: t.axis, removed: [], converted: [], dropped: [{ id: t.width }] });
    expect(r["added"]).toEqual([r["edits"][2].created.curves[0]]);
    expect(r["curves"]).toEqual(["l1", "l2", "l3", "l4", ...r["added"]]);
    expectClose([length(ops, "l1"), length(ops, "l2"), curve(ops, r["added"][0])["radius"]], [30, 10, 2.5], 1e-6);
    expect(r["moved"].mm).toBeCloseTo(10, 6);
    const now = shown(ops);
    for (const id of [t.wall, t.axis]) expect(now["curves"].find((c: P) => c["id"] === id)).toEqual(before["curves"].find((c: P) => c["id"] === id));
    expect(now["constraints"].find((c: P) => c["id"] === t.tie)).toEqual(before["constraints"].find((c: P) => c["id"] === t.tie));
    expect(now["dof"]).toBe(before["dof"]);
    // Closed, it keeps the new shape while it moves.
    expect(refused(ops.execute("sketch.trim", { curve: "l1", at: [5, 0] }, meta(ops, "no")), "BadParams").what).toMatch(/part of group Tab/);
    run(ops, "sketch.transform", { entities: ["l1"], angle: 40, center: at(ops, t.origin) });
    expectClose([length(ops, "l1"), length(ops, "l2")], [30, 10], 1e-6);
    replays(ops);
    must(ops.undo(meta(ops, "undo"))), must(ops.undo(meta(ops, "undo")));
    expect(shown(ops)).toEqual(before);
  });

  it("holds the directions of a turned group to its axis, and asks before it drops what no longer holds", () => {
    const { ops, grp, origin, axis } = tab();
    run(ops, "sketch.transform", { entities: ["l1"], angle: 30, center: at(ops, origin) });
    const r = run(ops, ID, { group: grp, edits: [e("sketch.fillet", { point: "l1.end", radius: 2 })] });
    expect(r["converted"].map((c: P) => `${c["was"]}>${c["now"]}`).sort()).toEqual(["Horizontal>Parallel", "Horizontal>Parallel", "Vertical>Perpendicular", "Vertical>Perpendicular"]);
    expect(r["added"]).toHaveLength(1);
    expect(curve(ops, r["added"][0])).toMatchObject({ type: "arc" });
    const c = curve(ops, "l1"), x = curve(ops, axis), way = (k: P) => Math.atan2(k["end_at"][1] - k["start_at"][1], k["end_at"][0] - k["start_at"][0]);
    expectClose(Math.sin(way(c) - way(x)), 0, 1e-9);
    replays(ops);

    const b = new DesignOps(kernel, solver);
    run(b, "sketch.create", { plane: "XY", name: "S" });
    run(b, "sketch.line", { points: [[0, 0], [10, 6]] });
    const wide = run(b, "sketch.dimension", { entities: ["l1"], type: "distance", orientation: "horizontal", value: 10 }).created!.dimensions![0]!;
    const g = run(b, "sketch.group.make", { curves: ["l1"] })["group"];
    run(b, "sketch.transform", { entities: ["l1"], angle: 30 });
    const edits = [e("sketch.circle.center", { center: [3, 3], radius: 1 })];
    expect(no(b, { group: g, edits }).what).toMatch(new RegExp(`\`${wide}\`.*broken: "drop"`));
    expect(run(b, ID, { group: g, edits, broken: "drop" })["dropped"]).toMatchObject([{ id: wide }]);
    replays(b);
  });

  it("leaves nothing of a call that would reach outside, and says which edit would", () => {
    const { ops, grp, wall, tie, axis, origin } = tab();
    expect(no(ops, { group: grp, edits: [e("sketch.construction", { curves: ["l1"], value: true }), e("sketch.delete", { entities: [wall] })] }).what).toMatch(new RegExp(`edits\\[1\\].*\`${wall}\` is outside group Tab and would go`));
    expect(no(ops, { group: grp, edits: [e("sketch.move_points", { moves: [{ point: `${wall}.end`, to: [-15, 50] }] })] }).what).toMatch(/outside/);
    expect(no(ops, { group: grp, edits: [e("sketch.delete", { entities: [axis] })] }).what).toMatch(/outside/);
    expect(no(ops, { group: grp, edits: [e("sketch.dimension", { entities: [wall], type: "length", value: 70 })] }).what).toMatch(/edits\[0\]/);
    expect(no(ops, { group: grp, edits: [e("sketch.delete", { entities: ["l1", "l2", "l3", "l4"] })] }).what).toMatch(/Coincident.*would be lost/);
    const lone = run(ops, "sketch.circle.center", { center: [60, 0], radius: 5 }).created!.curves[0]!, ring = run(ops, "sketch.group.make", { curves: [lone] })["group"];
    expect(no(ops, { group: ring, edits: [e("sketch.delete", { entities: [lone] })] }).what).toMatch(/without a curve/);
    expect(no(ops, { group: grp, edits: [e("sketch.dimension", { entities: ["l1"], type: "length", value: 25 })] }).what).toMatch(/edits\[0\].*(conflicts with|over-constrain)/);
    expect(no(ops, { group: grp, edits: [e("sketch.dimension", { entities: ["l3"], type: "length", value: 20 })] }).what).toMatch(/already determined/);
    expect(no(ops, { group: "grp9", edits: [e("sketch.delete", { entities: ["l1"] })] }).what).toMatch(/unknown sketch group.*grp1/);
    expect(no(ops, { group: grp, edits: [e("sketch.delete", { entities: ["$1.created.curves.0"] })] }).what).toMatch(/edits\[0\].*not an earlier call/);
    // Named by its id, the tie may go.
    expect(run(ops, ID, { group: grp, edits: [e("sketch.delete", { entities: [tie] })] })["dropped"]).toMatchObject([{ id: tie }]);
    expect(shown(ops)["constraints"].some((c: P) => c["id"] === tie)).toBe(false);
    void origin;
  });

  it("keeps a constraint from outside on a curve an edit would cut away", () => {
    const { ops, grp, wall } = tab();
    const p = run(ops, "sketch.line", { points: ["l2.start", [40, 0]], connect: false }).created!.curves[0]!;
    // The line outside starts on the group's corner: the corner stays where it is for it.
    expect(no(ops, { group: grp, edits: [e("sketch.move_points", { moves: [{ point: "l2.start", to: [22, 0] }] })] }).what).toMatch(new RegExp(`edits\\[0\\].*shared with \`${p}\``));
    const along = run(ops, "sketch.constraint.parallel", { a: wall, b: "l4" }).created!.constraints[0]!;
    expect(no(ops, { group: grp, edits: [e("sketch.delete", { entities: ["l4"] })] }).what).toMatch(new RegExp(`\`${along}\`.*would be lost`));
  });

  it("checks each edit's params where it stands in the call", () => {
    const { ops, grp } = tab();
    const pointer = (edits: P[]) => no(ops, { group: grp, edits }).context?.["pointer"];
    expect(pointer([e("sketch.offset", { curves: ["l1"], distance: 2 })])).toBe("/edits/0/command");
    expect(pointer([e("sketch.point", { point: [1, 1] }), e("sketch.circle.center", { center: [1, 1], radius: -2 })])).toBe("/edits/1/params/radius");
    expect(pointer([e("sketch.construction", { curves: ["l1"] })])).toBe("/edits/0/params/value");
    expect(pointer([e("sketch.toggle_diameter", { constraint: "d1" })])).toBe("/edits/0/params/diameter");
    expect(pointer([e("sketch.line", { points: [[0, 0], [1, 1]], sketch: "S" })])).toBe("/edits/0/params/sketch");
    expect(pointer([e("sketch.dimension", { entities: ["l1"], type: "girth", value: 3 })])).toBe("/edits/0/params/type");
    expect(pointer([])).toBe("/edits");
  });

  it("rebuilds the shape when a parameter or an earlier step changes", () => {
    const { ops, grp, width } = tab();
    run(ops, "parameters.add", { name: "bore", expression: "4 mm" });
    const r = run(ops, ID, { group: grp, edits: [
      e("sketch.circle.center", { center: [10, 5], radius: 2 }),
      e("sketch.dimension", { entities: ["$0.created.curves.0"], type: "diameter", value: "bore" }),
      e("sketch.line", { points: ["l1.start", "l2.end"], construction: true }),
      e("sketch.constraint.midpoint", { point: "$0.created.points.0", line: "$2.created.curves.0" }),
    ] });
    const hole = r["added"][0] as string;
    expectClose(curve(ops, hole)["radius"], 2, 1e-9);
    run(ops, "parameters.change", { name: "bore", expression: "6 mm" });
    expectClose(curve(ops, hole)["radius"], 3, 1e-6);
    const step = ops.getState().steps.find((s) => s.command === "sketch.dimension")!.stepId;
    must(ops.amend(step, { value: 32 }, meta(ops, "wider")));
    expectClose(length(ops, "l1"), 32, 1e-6);
    const a = curve(ops, "l1")["start_at"], b = curve(ops, "l2")["end_at"], middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    expectClose(at(ops, r["edits"][0].created.points[0]), middle, 1e-6);
    void width;
    replays(ops);
  });

  it("opens a group that grew at its size now", () => {
    const { ops, grp, axis, width } = tab("free");
    run(ops, "sketch.transform", { entities: ["l1"], factor: 2, center: [0, 0] });
    expectClose(length(ops, "l1"), 40, 1e-6);
    const r = run(ops, ID, { group: grp, edits: [e("sketch.chamfer.equal_distance", { point: "l2.end", distance: 3 })] });
    expect(r["dropped"].filter((d: P) => d["id"] === width)).toEqual([]);
    expectClose(length(ops, r["added"][0]), 3 * Math.SQRT2, 1e-6);
    const now = length(ops, axis);
    run(ops, "sketch.dimension", { entities: [axis], type: "length", value: now / 2 });
    expectClose([length(ops, "l1"), length(ops, r["added"][0])], [20, 1.5 * Math.SQRT2], 1e-6);
    replays(ops);
  });

  it("works on a finished sketch, and the body on it follows", () => {
    const { ops, grp } = tab();
    run(ops, "sketch.finish");
    run(ops, "solid.extrude", { distance: 1, name: "Plate" });
    const volume = () => read(ops, "inspect.measure", { body: "Plate" })["bodies"][0].measures.volume_mm3 as number;
    expectClose(volume(), 200, 1e-6);
    run(ops, ID, { sketch: "S", group: grp, edits: [e("sketch.circle.center", { center: [10, 5], radius: 2 })] });
    expect(ops.getState().steps.at(-1)).toBeDefined();
    expectClose(volume(), 200 - 4 * Math.PI, 1e-5);
  });

  it("takes patterns, splines with handles and a second group in the sketch", () => {
    const { ops, grp } = tab();
    run(ops, "sketch.circle.center", { center: [100, 0], radius: 5 });
    const other = run(ops, "sketch.group.make", { curves: ["c1"], name: "Other" })["group"];
    const r = run(ops, ID, { group: grp, edits: [
      e("sketch.circle.center", { center: [4, 5], radius: 1 }),
      e("sketch.pattern.rectangular", { entities: ["$0.created.curves.0"], count: 3, spacing: 5 }),
      e("sketch.spline.fit_point", { points: [[3, 2], [8, 3], [16, 2]] }),
      e("sketch.spline.handles", { curve: "$2.created.curves.0", set: [{ point: "$2.created.points.0", direction: 45 }] }),
    ] });
    expect(r["added"]).toHaveLength(3 + 1 + 3);
    expect(shown(ops)["groups"].map((g: P) => g["id"])).toEqual([grp, other]);
    expect(no(ops, { group: grp, edits: [e("sketch.move", { entities: ["c1"], translate: [1, 0] })] }).what).toMatch(/edits\[0\]/);
    const was = r["added"].map((id: string) => curve(ops, id));
    run(ops, "sketch.move", { entities: ["l1"], translate: [0, 7] });
    r["added"].forEach((id: string, i: number) => { const c = curve(ops, id); const p = (k: P) => (k["center_at"] ?? k["start_at"] ?? k["points_at"][0]) as [number, number]; expectClose(p(c), [p(was[i])[0], p(was[i])[1] + 7], 1e-6); });
    expect(group(ops)["curves"]).toEqual(r["curves"]);
    replays(ops);
  });
});

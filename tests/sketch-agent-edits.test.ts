// The sketch edits and reads made for agents (src/ops/commands/sketchAgentEdits.ts, sketchAgentReads.ts): what each chooses,
// what it answers for, that a repeated or a tried call changes nothing, and that a replay gives the same sketch again. The
// numbers are worked out by hand.

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type P = Record<string, any>;
type V = [number, number];
type Said = Pick<OpResult, "created" | "feature"> & P;
const run = (ops: DesignOps, id: string, params: P = {}): Said => must(ops.execute(id, params, meta(ops, id))) as Said;
const no = (ops: DesignOps, id: string, params: P) => {
  const before = JSON.stringify(ops.entries());
  const e = refused(ops.execute(id, params, meta(ops, id)), "BadParams");
  expect(JSON.stringify(ops.entries())).toBe(before);
  return e;
};
const read = (ops: DesignOps, id: string, params: P = {}) => must(ops.read(id, params)) as P;
const sketching = (): DesignOps => {
  const ops = new DesignOps(kernel, solver);
  run(ops, "sketch.create", { plane: "XY", name: "S" });
  return ops;
};
const inspect = (ops: DesignOps, sketch?: string) => read(ops, "sketch.inspect", sketch ? { sketch } : {}) as { dof: number; points: { id: string; at: V }[]; curves: P[]; constraints: P[] };
const at = (ops: DesignOps, id: string): V => inspect(ops).points.find((q) => q.id === id)!.at;
const line = (ops: DesignOps, ...points: unknown[]): string[] => run(ops, "sketch.line", { points, connect: false }).created!.curves;
const row = (ops: DesignOps, id: string, sketch?: string) => inspect(ops, sketch).constraints.find((c) => c["id"] === id)!;
/** The call changes nothing and makes no step. */
const still = (ops: DesignOps, id: string, params: P) => {
  const before = JSON.stringify(ops.entries()), r = run(ops, id, params);
  expect(JSON.stringify(ops.entries())).toBe(before);
  expect(r.feature).toBe("");
  return r;
};
/** Replayed from its log, the sketch is the same to the last digit. */
const replays = (ops: DesignOps, sketch?: string) => expect(inspect(reopened(ops), sketch)).toEqual(inspect(ops, sketch));

describe("sketch.toggle_diameter", () => {
  /** A hole of `bore` across, and a slot as wide as the same parameter. */
  const bored = () => {
    const ops = sketching();
    run(ops, "parameters.change", { name: "bore", expression: "20" });
    const [c] = run(ops, "sketch.circle.center", { center: [0, 0], radius: 10 }).created!.curves as [string];
    const [l] = line(ops, [40, 0], [60, 0]) as [string];
    const d = run(ops, "sketch.dimension", { entities: [c], value: "bore" }).created!.dimensions[0]!, w = run(ops, "sketch.dimension", { entities: [l], value: "bore" }).created!.dimensions[0]!;
    return { ops, c, l, d, w };
  };

  it("shows the radius, moves nothing, and goes on following its expression, which others keep", () => {
    const { ops, d, w } = bored(), before = inspect(ops);
    expect(row(ops, d)).toMatchObject({ type: "diameter", value: 20 });
    expect(run(ops, "sketch.toggle_diameter", { constraint: d, diameter: false })).toMatchObject({ constraint: d, diameter: false, value: 10, changed: true, scaled_by: 0.5 });
    const now = inspect(ops);
    expect(now.points).toEqual(before.points);
    expect(now.curves).toEqual(before.curves);
    expect(now.dof).toBe(before.dof);
    expect(row(ops, d)).toMatchObject({ type: "radius", value: 10, scaled_by: 0.5 });
    expect(row(ops, w)).toMatchObject({ type: "length", value: 20 });
    run(ops, "parameters.change", { name: "bore", expression: "30" });
    expect(row(ops, d)["value"]).toBe(15);
    expect(row(ops, w)["value"]).toBe(30);
    expectClose(inspect(ops).curves[0]!["radius"], 15, 1e-9);
    replays(ops);
  });

  it("changes nothing when it shows that already, in an open and in a finished sketch", () => {
    const { ops, d } = bored();
    expect(still(ops, "sketch.toggle_diameter", { constraint: d, diameter: true })).toMatchObject({ diameter: true, value: 20, changed: false, scaled_by: 1 });
    run(ops, "sketch.toggle_diameter", { constraint: d, diameter: false });
    still(ops, "sketch.toggle_diameter", { constraint: d, diameter: false });
    run(ops, "sketch.finish");
    expect(still(ops, "sketch.toggle_diameter", { constraint: d, diameter: false, sketch: "S" })).toMatchObject({ value: 10, changed: false });
    // There and back again is as it was.
    expect(run(ops, "sketch.toggle_diameter", { constraint: d, diameter: true, sketch: "S" })).toMatchObject({ value: 20, scaled_by: 1 });
    expect(row(ops, d, "S")).not.toHaveProperty("scaled_by");
    must(ops.undo(meta(ops, "undo")));
    expect(row(ops, d, "S")).toMatchObject({ type: "radius", value: 10 });
  });

  it("takes an amend of the dimension's own step in the convention that step was made with", () => {
    const { ops } = bored(), sized = run(ops, "sketch.circle.center", { center: [0, 50], radius: 4, connect: false }).created!.curves, dimension = run(ops, "sketch.dimension", { entities: sized, value: 8 });
    const d = dimension.created!.dimensions[0]!;
    run(ops, "sketch.toggle_diameter", { constraint: d, diameter: false });
    must(ops.amend(dimension.feature, { value: 50 }, meta(ops, "amend")));
    expect(row(ops, d)).toMatchObject({ type: "radius", value: 25 });
  });

  it("shows a turned part's distances from its axis as diameters, which drive", () => {
    const ops = sketching();
    const [axis] = run(ops, "sketch.line", { points: [[0, 0], [0, 40]], construction: true, connect: false }).created!.curves as [string];
    run(ops, "sketch.constraint.fix", { entities: [axis], fixed: true });
    const rim = run(ops, "sketch.point", { point: [5, 10], connect: false }).created!.points[0]!;
    const d = run(ops, "sketch.dimension", { entities: [rim, axis], type: "distance" }).created!.dimensions[0]!;
    expect(run(ops, "sketch.toggle_diameter", { constraint: d, diameter: true })).toMatchObject({ value: 10, diameter: true });
    expect(row(ops, d)).toMatchObject({ type: "point_line_distance", name: "Diameter", across: true, value: 10 });
    expectClose(at(ops, rim)[0], 5, 1e-9);
    run(ops, "sketch.toggle_driven", { constraint: d, driven: false, value: 30 });
    expectClose(at(ops, rim)[0], 15, 1e-9);
    // To the other side, at the diameter given.
    run(ops, "sketch.toggle_driven", { constraint: d, driven: false, value: -24 });
    expectClose(at(ops, rim)[0], -12, 1e-9);
    replays(ops);
    expect(run(ops, "sketch.toggle_diameter", { constraint: d, diameter: false })).toMatchObject({ value: 12 });
    expectClose(at(ops, rim)[0], -12, 1e-9);
  });

  it("halves a tolerance with the value, and refuses a fit and a dimension with no such choice", () => {
    const { ops, d, w } = bored();
    run(ops, "sketch.dimension_tolerance", { dimension: d, tolerance: { plus: 0.2, minus: 0.1 } });
    run(ops, "sketch.toggle_diameter", { constraint: d, diameter: false });
    expect(row(ops, d)["tolerance"]).toEqual({ plus: 0.1, minus: 0.05 });
    run(ops, "sketch.toggle_diameter", { constraint: d, diameter: true });
    run(ops, "sketch.dimension_tolerance", { dimension: d, tolerance: { fit: "H7" } });
    expect(no(ops, "sketch.toggle_diameter", { constraint: d, diameter: false }).what).toMatch(/fit H7/);
    expect(no(ops, "sketch.toggle_diameter", { constraint: w, diameter: true }).what).toMatch(/no dimension that shows a radius or a diameter/);
    no(ops, "sketch.toggle_diameter", { constraint: d });
  });
});

describe("sketch.loose_ends.tie", () => {
  /** Two lines that meet at [10, 0] by position only, and a third whose end lies on the second. */
  const loose = () => {
    const ops = sketching();
    const [a] = line(ops, [0, 0], [10, 0]) as [string], [b] = line(ops, [10, 0], [10, 20]) as [string], [c] = line(ops, [10, 8], [30, 8]) as [string];
    return { ops, a, b, c };
  };

  it("ties what touches, takes the freedom it says, and has nothing to do the second time", () => {
    const { ops, a, b, c } = loose();
    const r = run(ops, "sketch.loose_ends.tie");
    expect(r["tied"]).toEqual([
      { point: `${b}.start`, to: { point: `${a}.end` }, gap: 0, constraint: expect.any(String), removes: 2, moved: 0 },
      { point: `${c}.start`, to: { curve: b }, gap: 0, constraint: expect.any(String), removes: 1, moved: 0 },
    ]);
    expect(r).toMatchObject({ left: [], dof_before: 12, dof: 9 });
    expect(read(ops, "sketch.loose_ends")["untied"]).toEqual([]);
    expect(still(ops, "sketch.loose_ends.tie", {})).toMatchObject({ tied: [], left: [] });
    replays(ops);
    // A tie goes with the curve it held.
    run(ops, "sketch.delete", { entities: [c] });
    expect(read(ops, "sketch.solve")).toMatchObject({ status: "solved" });
  });

  it("leaves a contact that is to stay one, by either of its curves", () => {
    const { ops, a, b, c } = loose();
    const r = run(ops, "sketch.loose_ends.tie", { leave: [c] });
    expect(r["tied"]).toHaveLength(1);
    expect(r["left"]).toEqual([{ point: `${c}.start`, to: { curve: b }, gap: 0, why: "asked" }]);
    // Only the contact that was left is loose still.
    expect(read(ops, "sketch.loose_ends")["untied"]).toMatchObject([{ point: `${c}.start` }]);
    expect(still(ops, "sketch.loose_ends.tie", { leave: [b] })["left"]).toMatchObject([{ why: "asked" }]);
    expect(no(ops, "sketch.loose_ends.tie", { points: [`${a}.start`] }).what).toMatch(/touches no other curve/);
  });

  it("closes a gap within what is given, and names what keeps one open", () => {
    const ops = sketching();
    const [a] = line(ops, [0, 0], [10, 0]) as [string], [b] = line(ops, [10.3, 0], [10.3, 20]) as [string];
    still(ops, "sketch.loose_ends.tie", {});
    const fixed = run(ops, "sketch.constraint.fix", { entities: [a, b], fixed: true }).created!.constraints;
    const held = still(ops, "sketch.loose_ends.tie", { within: 0.5 })["left"][0];
    expect(held).toMatchObject({ why: "conflict" });
    expectClose(held.gap, 0.3, 1e-9);
    expect(held.conflicting.length).toBeGreaterThan(0);
    expect(fixed).toEqual(expect.arrayContaining(held.conflicting));
    run(ops, "sketch.constraint.fix", { entities: [b], fixed: false });
    expect(still(ops, "sketch.loose_ends.tie", { within: 0.5, max_move: 0.1 })["left"]).toMatchObject([{ why: "moves", moved: expect.closeTo(0.3, 6) }]);
    const r = run(ops, "sketch.loose_ends.tie", { within: 0.5 });
    expect(r["tied"]).toMatchObject([{ moved: expect.closeTo(0.3, 6) }]);
    expectClose(at(ops, `${b}.start`)[0], 10, 1e-6);
    replays(ops);
  });
});

describe("sketch.auto_constrain_from_datum", () => {
  /** A plate 60 by 40 drawn a hair off, its corner at [5, 5], with a bore. */
  const plate = () => {
    const ops = sketching();
    const sides = run(ops, "sketch.line", { points: [[5, 5], [65, 5.2], [65, 45], [5, 45]], closed: true, connect: false }).created!.curves;
    const [bore] = run(ops, "sketch.circle.center", { center: [35, 25], radius: 8, connect: false }).created!.curves as [string];
    return { ops, sides, bore };
  };

  it("places the sketch from the point named, shown first by a trial that changes nothing", () => {
    const { ops, sides, bore } = plate(), call = { datum: `${sides[0]}.start` }, before = ops.entries().length;
    const tried = read(ops, "edit.try", { id: "sketch.auto_constrain_from_datum", params: call });
    expect(tried).toMatchObject({ would: "land", result: { datum: `${sides[0]}.start`, dof: 0, stopped: "determined" } });
    expect(ops.entries().length).toBe(before);
    const r = run(ops, "sketch.auto_constrain_from_datum", call);
    // The sketch's origin is placed from the corner as every other point, which places the corner too.
    expect(r).toMatchObject({ dof: 0, conflicts: [] });
    const types = r["added"].map((x: P) => x["type"]);
    expect(types.slice(0, 5)).toEqual(["horizontal", "vertical", "horizontal", "vertical", "diameter"]);
    expect(types).not.toContain("length");
    const centre = r["added"].filter((x: P) => x["entities"].includes(`${bore}.center`));
    expect(centre.map((x: P) => [x["type"], x["value"]])).toEqual([["distance_x", expect.closeTo(30, 6)], ["distance_y", expect.closeTo(19.9, 6)]]);
    expect(r["dof_before"] - r["dof"]).toBe(r["added"].reduce((n: number, x: P) => n + x["removes"], 0));
    expect(r["moved"]).toBeGreaterThan(0.05);
    replays(ops);
    still(ops, "sketch.auto_constrain_from_datum", call);
  });

  it("from the origin leaves nothing free, and takes only what it is asked for", () => {
    const { ops } = plate();
    const first = run(ops, "sketch.auto_constrain_from_datum", { datum: "origin", include: ["direction"] });
    expect(new Set(first["added"].map((x: P) => x["type"]))).toEqual(new Set(["horizontal", "vertical"]));
    expect(run(ops, "sketch.auto_constrain_from_datum", { datum: "origin" })).toMatchObject({ dof: 0, stopped: "determined" });
  });

  it("names what keeps a line that is nearly level from being level", () => {
    const ops = sketching(), [l] = line(ops, [0, 0], [50, 0.4]) as [string];
    const fixed = run(ops, "sketch.constraint.fix", { entities: [l], fixed: true }).created!.constraints;
    line(ops, [0, 30], [20, 50]);
    const r = still(ops, "sketch.auto_constrain_from_datum", { datum: "origin", include: ["direction"] });
    expect(r["conflicts"]).toMatchObject([{ type: "horizontal", entities: [l] }]);
    expect(fixed).toEqual(expect.arrayContaining(r["conflicts"][0].conflicting));
    no(ops, "sketch.auto_constrain_from_datum", {});
    expect(no(ops, "sketch.auto_constrain_from_datum", { datum: "l99.start" }).what).toMatch(/unknown point/);
  });
});

describe("sketch.constrainer", () => {
  const options = (ops: DesignOps, ...entities: string[]) => read(ops, "sketch.constrainer", { entities })["options"] as P[];

  it("ranks what two lines could take by how near the drawing is, and adds nothing", () => {
    const ops = sketching(), [a] = line(ops, [0, 0], [40, 0]) as [string], [b] = line(ops, [0, 10], [30, 11]) as [string];
    const before = JSON.stringify(ops.entries()), found = options(ops, a, b);
    expect(JSON.stringify(ops.entries())).toBe(before);
    expect(found[0]).toMatchObject({ call: { id: "sketch.constraint.parallel", params: { a, b } }, effect: "adds", removes: 1 });
    expectClose(found[0]!["angle"], (Math.atan2(1, 30) * 180) / Math.PI, 1e-9);
    const adds = found.filter((o) => o["effect"] === "adds").map((o) => o["residual"]);
    expect(adds).toEqual([...adds].sort((x, y) => x - y));
    expect(found.map((o) => o["type"])).toEqual(expect.arrayContaining(["parallel", "perpendicular", "collinear", "equal", "coincident"]));
    // The first is sent as it is, and does what it said.
    const chosen = found[0]!, dof = inspect(ops).dof;
    run(ops, chosen["call"].id, chosen["call"].params);
    expect(inspect(ops).dof).toBe(dof - chosen["removes"]);
    expect(options(ops, a, b).find((o) => o["type"] === "parallel")).toMatchObject({ effect: "redundant", removes: 0 });
  });

  it("puts what the sketch cannot take last, with what is in the way", () => {
    const ops = sketching(), [a] = line(ops, [0, 0], [40, 0]) as [string], [b] = line(ops, [0, 10], [40, 30]) as [string];
    const turn = run(ops, "sketch.dimension", { entities: [a, b], type: "angle" }).created!.dimensions[0]!;
    const found = options(ops, a, b), parallel = found.find((o) => o["type"] === "parallel")!;
    expect(parallel).toMatchObject({ effect: "conflict" });
    expect(parallel["conflicting"]).toEqual([turn]);
    expect(found.findIndex((o) => o["effect"] === "conflict")).toBeGreaterThanOrEqual(found.filter((o) => o["effect"] === "adds").length);
  });

  it("offers a point and a circle their own, one line its direction, and refuses a circle alone", () => {
    const ops = sketching(), [c] = run(ops, "sketch.circle.center", { center: [0, 0], radius: 10, connect: false }).created!.curves as [string];
    const q = run(ops, "sketch.point", { point: [1, 0], connect: false }).created!.points[0]!, [l] = line(ops, [20, 0], [20.5, 30]) as [string];
    expect(options(ops, q, c)[0]).toMatchObject({ type: "coincident", residual: expect.closeTo(1, 6), call: { params: { a: q, b: `${c}.center` } } });
    expect(options(ops, l).map((o) => o["type"])).toEqual(["vertical", "horizontal"]);
    expect(options(ops, l, c).map((o) => o["type"])).toEqual(expect.arrayContaining(["tangent", "point_on_curve"]));
    expect(refused(ops.read("sketch.constrainer", { entities: [c] }), "BadParams").what).toMatch(/alone takes no constraint/);
    refused(ops.read("sketch.constrainer", { entities: [c, "l77"] }), "BadParams");
  });
});

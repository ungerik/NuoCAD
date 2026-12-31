// solid.split_body (upstream FeatureKind::Split, at 0b976da3): a body cut into separate bodies by a plane, several planes, a
// face, whole bodies or sketch curves; which piece keeps the body's name, what the new ones are called, and that each stays
// the piece it was through a rename, an edit before the split and an edit of it. The expected sizes, orders, names and
// refusals are upstream's (crates/engine/tests/unit/schema/split_tests.rs, and its CLI run on the same steps).

import { describe, expect, it } from "vitest";
import type { EntityRef } from "../src/log/document.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { SolidSplitBodyParams } from "../src/ops/splitbody.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

type V3 = [number, number, number];
const newOps = () => new PilotCadOps(kernel, solver);
const run = (ops: PilotCadOps, command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command)));
const split = (ops: PilotCadOps, params: Partial<SolidSplitBodyParams>) => ops.solid.splitBody({ body: "B", ...params }, meta(ops, "split it"));
const amend = (ops: PilotCadOps, step: string, params: Record<string, unknown>) => ops.amend(step, params, meta(ops, "change it"));
const block = (ops: PilotCadOps, name: string, corner: V3, [length, width, height]: V3) => run(ops, "solid.box", { corner, length, width, height, name }).feature;
const measured = (ops: PilotCadOps, body: string) => must(ops.inspect.measure({ body })).bodies[0]!.measures;
const volume = (ops: PilotCadOps, body: string) => measured(ops, body).volume_mm3!;
const names = (ops: PilotCadOps) => must(ops.inspect.measure({})).bodies.map((b) => b.name);
/** The volumes of the bodies the split touched: the body, then the new ones in their order. */
const volumes = (ops: PilotCadOps, r: ReturnType<typeof split>) => {
  const v = must(r);
  return [...v.changed_bodies, ...v.created_bodies].map((n) => volume(ops, n));
};
const near = (got: readonly number[], want: readonly number[], digits = 3) => {
  expect(got.length).toBe(want.length);
  got.forEach((x, i) => expect(x).toBeCloseTo(want[i]!, digits));
};
const stepOf = (ops: PilotCadOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)!;
const pieceOf = (ops: PilotCadOps, name: string) => ops.foldedSteps().find((s) => s.command === "solid.split_piece" && !s.retracted && s.params["name"] === name)!.stepId;
const cold = (ops: PilotCadOps) => PilotCadOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry));
const said = (r: ReturnType<typeof split>, text: string | RegExp) => {
  expect(r.ok).toBe(false);
  if (!r.ok) expect(`${r.error.what} ${JSON.stringify(r.error.context)}`).toMatch(text);
};
/** Every body's name, volume and centre. */
const all = (ops: PilotCadOps) => must(ops.inspect.measure({})).bodies.map((b) => [b.name, b.measures.volume_mm3!.toFixed(4), b.measures.center_of_mass!.map((x) => (Math.round(x * 1e4) / 1e4 || 0)).join()]).sort(([a], [b]) => (a! < b! ? -1 : 1));

/** A 40 × 30 × 20 box, B, on the origin. */
function boxed(): { ops: PilotCadOps; base: string } {
  const ops = newOps();
  return { ops, base: block(ops, "B", [0, 0, 0], [40, 30, 20]) };
}
/** A finished sketch on XY of what `edits` draw; its step, and its curves. */
function sketched(ops: PilotCadOps, ...edits: [string, Record<string, unknown>][]): { sketch: string; curves: string[] } {
  const sketch = run(ops, "sketch.create", { plane: "XY" }).feature;
  const curves = edits.flatMap(([command, params]) => run(ops, command, params).created!.curves);
  run(ops, "sketch.finish", {});
  return { sketch, curves };
}
const x10 = { origin: [10, 0, 0] as V3, normal: [1, 0, 0] as V3 };
const y20 = { origin: [0, 20, 0] as V3, normal: [0, 1, 0] as V3 };

describe("solid.split_body by a plane", () => {
  it("leaves the larger piece under the body's name and makes a body of the other", () => {
    const { ops } = boxed();
    const r = must(split(ops, { plane: x10 }));
    expect([r.name, r.changed_bodies, r.created_bodies, r.removed_bodies]).toEqual(["B", ["B"], ["B (1)"], []]);
    near([volume(ops, "B"), volume(ops, "B (1)")], [18000, 6000]);
    expect(measured(ops, "B").center_of_mass![0]).toBeCloseTo(25, 6);
    // One undo takes the split and its new body back.
    must(ops.undo(meta(ops, "back")));
    expect(all(ops)).toEqual([["B", "24000.0000", "20,15,10"]]);
  });

  it.each([
    ["XY", [18000, 6000]],
    ["XZ", [16000, 8000]],
    ["YZ", [18000, 6000]],
    [{ x_dir: [0, 1, 0], y_dir: [1, 0, 0] }, [18000, 6000]],
  ] as const)("reads the plane %j", (plane, want) => {
    const ops = newOps();
    block(ops, "B", [-10, -10, -5], [40, 30, 20]);
    near(volumes(ops, split(ops, { plane: plane as SolidSplitBodyParams["plane"] & object })), want);
  });

  it("takes a construction plane by its name and a flat face by its step and role", () => {
    const { ops } = boxed();
    const plane = run(ops, "construct.plane.offset", { base: "YZ", offset: 10, name: "Cut" }).feature;
    const r = must(split(ops, { plane: "Cut" }));
    expect(ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["plane"]).toBe(plane);
    near([volume(ops, "B"), volume(ops, "B (1)")], [18000, 6000]);
    // The split follows the plane.
    must(amend(ops, plane, { offset: 30 }));
    near([volume(ops, "B"), volume(ops, "B (1)")], [6000, 18000]);
    // Turned round, it cuts at the same place: each body stays the piece it was.
    must(amend(ops, plane, { reverse: true }));
    near([volume(ops, "B"), volume(ops, "B (1)")], [6000, 18000]);
    const tool = block(ops, "T", [-5, 10, 25], [50, 5, 5]);
    near(volumes(ops, split(ops, { plane: { face: { step: tool, role: "+y" } } })), [3000, 3000]);
  });

  it("refuses a plane that passes the body by, and lands nothing", () => {
    const { ops } = boxed();
    const revision = ops.revision;
    said(split(ops, { plane: { origin: [40, 0, 0], normal: [1, 0, 0] } }), "the splitting plane does not cut `B`: the whole body is on one side of it, so there is nothing to split off");
    expect(ops.revision).toBe(revision);
  });

  it("makes a body of each lump on a side the plane divides", () => {
    const ops = newOps();
    sketched(ops, ["sketch.line", { points: [[0, 0], [40, 0], [40, 30], [30, 30], [30, 10], [10, 10], [10, 30], [0, 30]], closed: true }]);
    run(ops, "solid.extrude", { distance: 10, name: "B" });
    const r = split(ops, { plane: y20 });
    near(volumes(ops, r), [6000, 1000, 1000]);
    expect(must(r).created_bodies).toEqual(["B (1)", "B (2)"]);
  });
});

describe("solid.split_body by several planes", () => {
  it("makes a body of each cell, in upstream's order, and says how to name each", () => {
    const { ops } = boxed();
    const r = must(split(ops, { trim_planes: [x10, y20] }));
    near([volume(ops, "B"), ...r.created_bodies.map((n) => volume(ops, n))], [12000, 6000, 2000, 4000]);
    expect(r.pieces!.map((p) => [p.body, ...p.sides])).toEqual([["B", true, false], ["B (1)", true, true], ["B (2)", false, true], ["B (3)", false, false]]);
  });

  it("keeps one piece alone, by its sides and, among several, by a point in it", () => {
    const { ops } = boxed();
    const r = must(split(ops, { trim_planes: [x10, y20], trim_piece: { sides: [true, false] } }));
    expect([r.changed_bodies, r.created_bodies]).toEqual([["B"], []]);
    near([volume(ops, "B")], [12000]);
    expect(names(ops)).toEqual(["B"]);
    // An edit back to every piece makes bodies of them again.
    near(volumes(ops, amend(ops, r.feature, { trim_piece: null })), [12000, 6000, 2000, 4000]);
    near(volumes(ops, amend(ops, r.feature, { trim_piece: { sides: [false, true] } })), [2000]);
    expect(names(ops)).toEqual(["B"]);

    const u = newOps();
    sketched(u, ["sketch.line", { points: [[0, 0], [40, 0], [40, 30], [30, 30], [30, 10], [10, 10], [10, 30], [0, 30]], closed: true }]);
    run(u, "solid.extrude", { distance: 10, name: "B" });
    said(split(u, { trim_planes: [y20], trim_piece: { sides: [true] } }), "the selected trim piece can no longer be identified");
    must(split(u, { trim_planes: [y20], trim_piece: { sides: [true], at: [35, 25, 5] } }));
    expect(measured(u, "B").center_of_mass![0]).toBeCloseTo(35, 6);
  });

  it("refuses planes that do not split the body, and pieces it cannot name", () => {
    const { ops } = boxed();
    const miss = { origin: [90, 0, 0] as V3, normal: [1, 0, 0] as V3 };
    said(split(ops, { trim_planes: [miss] }), "the trimming planes do not split the body");
    said(split(ops, { trim_planes: [x10], trim_piece: { sides: [true, false] } }), "`trim_piece.sides` needs one side per trim plane");
    said(split(ops, { plane: x10, trim_piece: { sides: [true] } }), "`trim_piece` needs `trim_planes`");
    said(split(ops, { plane: x10, trim_planes: [x10] }), "`trim_planes` takes the place of the other splitting tools");
    said(split(ops, { trim_planes: [x10], trim_piece: { sides: [true] }, keep_name_at: [1, 1, 1] }), "choose either keep_name_at for a split or trim_piece to retain just one piece");
    // One of them may miss.
    near(volumes(ops, split(ops, { trim_planes: [miss, x10] })), [18000, 6000]);
  });
});

describe("solid.split_body by faces and bodies", () => {
  it("extends a face, or takes its plane", () => {
    for (const [role, params, want] of [
      ["-y", {}, [16000, 8000]],
      ["+y", {}, [12000, 12000]],
      ["+y", { tool_plane: true }, [12000, 12000]],
    ] as const) {
      const { ops } = boxed();
      const tool = block(ops, "T", [-5, 10, 25], [50, 5, 5]);
      const r = split(ops, { tool: { step: tool, role }, ...params });
      near(volumes(ops, r), role === "-y" ? [16000, 8000] : want);
      // The face's side behind it comes first; its plane's facing side does.
      const y = measured(ops, "B").center_of_mass![1];
      expect(y).toBeCloseTo(role === "-y" ? 20 : "tool_plane" in params ? 22.5 : 7.5, 5);
    }
  });

  it("extends a cylinder's wall", () => {
    const { ops } = boxed();
    const tool = run(ops, "solid.cylinder", { diameter: 16, height: 10, base: [20, 15, 30], name: "T" }).feature;
    const wall = stepOf(ops, tool).topology!.faces.find((f) => f.role.startsWith("side"))!.role;
    near(volumes(ops, split(ops, { tool: { step: tool, role: wall } })), [19978.7614, 4021.2386], 3);
  });

  it("cuts along the faces of a whole body, and of several", () => {
    const { ops } = boxed();
    block(ops, "P", [10, 10, -5], [10, 10, 15]);
    const r = split(ops, { tool: { body: "P" } });
    near(volumes(ops, r), [1000, 23000]);
    expect([measured(ops, "B").faces, measured(ops, "B (1)").faces]).toEqual([6, 11]);
    expect(volume(ops, "P")).toBeCloseTo(1500, 6);

    const two = boxed().ops;
    block(two, "P", [10, 10, -5], [10, 10, 15]);
    block(two, "Q", [15, 10, -5], [10, 10, 15]);
    const s = must(split(two, { tool: { body: "P" }, tool_bodies: ["Q"] }));
    // Each tool cuts every piece: where both are, where only the first is, only the second, and the rest.
    near(["B", ...s.created_bodies].map((n) => volume(two, n)), [500, 500, 500, 22500]);
    near(["B", ...s.created_bodies].map((n) => measured(two, n).center_of_mass![0]).slice(0, 3), [17.5, 12.5, 22.5], 5);
  });

  it("cuts along a sheet's faces as they are, or extended", () => {
    const sheet = () => {
      const ops = newOps();
      block(ops, "B", [0, 0, 5], [10, 10, 10]);
      const { sketch, curves } = sketched(ops, ["sketch.line", { points: [[-3, 5], [5, 5], [13, 9]] }]);
      return { ops, step: run(ops, "surface.extrude", { sketch, curves, distance: 20, name: "Sheet" }).feature, roles: curves.map((c) => `side:${c}`) };
    };
    const a = sheet();
    near([...volumes(a.ops, split(a.ops, { tool: { step: a.step, role: a.roles[0]! } }))].sort(), [500, 500]);
    const b = sheet();
    near([...volumes(b.ops, split(b.ops, { tool: { step: b.step, role: b.roles[0]! }, tool_sheet: "faces", tool_faces: [{ step: b.step, role: b.roles[1]! }] }))].sort(), [437.5, 562.5]);
    const c = sheet();
    near([...volumes(c.ops, split(c.ops, { tool: { body: "Sheet" } }))].sort(), [437.5, 562.5]);
    const d = sheet();
    said(split(d.ops, { tool: { step: d.step, role: d.roles[0]! }, tool_sheet: "faces" }), "the tool faces do not cut the body through");
  });

  it("splits a surface body by a plane", () => {
    const ops = newOps();
    const { sketch } = sketched(ops, ["sketch.rectangle.two_point", { p0: [0, 0], p1: [20, 20] }]);
    run(ops, "surface.patch", { sketch, name: "B" });
    must(split(ops, { plane: { origin: [5, 0, 0], normal: [1, 0, 0] } }));
    near([measured(ops, "B").area_mm2, measured(ops, "B (1)").area_mm2], [300, 100]);
    said(split(ops, { trim_planes: [x10] }), "trimming with planes requires a solid body");
  });

  it("refuses a tool that is not one", () => {
    const { ops, base } = boxed();
    block(ops, "Far", [90, 0, 0], [5, 5, 5]);
    said(split(ops, { tool: { body: "Far" } }), "`Far` does not cut `B` through");
    said(split(ops, { tool: { body: "B" } }), "`B` cannot split itself");
    said(split(ops, { tool: { body: "Far" }, tool_bodies: ["Far"] }), "`Far` is a splitting tool twice");
    said(split(ops, { tool: { body: "Nobody" } }), "a body of the design");
    said(split(ops, { tool: { step: base, role: "+x" } }), "the tool does not split the body");
    said(split(ops, { plane: x10, tool: { body: "Far" } }), "a split has one tool");
    said(split(ops, {}), "what to split by");
  });
});

describe("solid.split_body by sketch curves", () => {
  it.each([
    ["a line up", ["sketch.line", { points: [[10, -5], [10, 35]] }], [18000, 6000], 25],
    ["a line down", ["sketch.line", { points: [[10, 35], [10, -5]] }], [18000, 6000], 25],
    ["a circle, outside first", ["sketch.circle.center", { center: [20, 15], radius: 5 }], [22429.2037, 1570.7963], 20],
    ["an arc", ["sketch.arc.three_point", { start: [10, 10], through: [15, 15], end: [20, 10] }], [21214.6018, 2785.3982], null],
  ] as const)("cuts along %s", (_what, edit, want, x) => {
    const { ops } = boxed();
    const { sketch, curves } = sketched(ops, edit as unknown as [string, Record<string, unknown>]);
    near(volumes(ops, split(ops, { sketch, curves })), want);
    if (x !== null) expect(measured(ops, "B").center_of_mass![0]).toBeCloseTo(x, 5);
  });

  it("cuts along a chain carried on past its ends, and names each cut face after its curve", () => {
    const { ops } = boxed();
    const { sketch, curves } = sketched(ops, ["sketch.line", { points: [[10, 5], [10, 10], [20, 20]] }]);
    const r = must(split(ops, { sketch, curves }));
    near([volume(ops, "B"), volume(ops, "B (1)")], [14000, 10000]);
    near([measured(ops, "B").area_mm2, measured(ops, "B (1)").area_mm2], [3565.685, 3165.685]);
    expect(r.faces!.map((f) => f.role).filter((x) => x.includes("cut")).sort()).toEqual(curves.map((c) => `${r.feature}:cut(${c})`).sort());
    said(split(boxed().ops, { sketch, curves }), /sketch/);
  });

  it("refuses curves that do not cut through, or do not meet", () => {
    const { ops } = boxed();
    const short = sketched(ops, ["sketch.line", { points: [[10, 5], [10, 10]] }]);
    said(split(ops, { sketch: short.sketch, line: short.curves[0]!, extend: false }), "the sketch curves do not cut `B` through");
    const apart = sketched(ops, ["sketch.line", { points: [[10, 5], [10, 10]] }], ["sketch.line", { points: [[20, 5], [20, 10]] }]);
    said(split(ops, { sketch: apart.sketch, curves: apart.curves }), "the sketch curves must join end to end into one chain");
    said(split(ops, { sketch: short.sketch }), "the sketch tool needs a curve");
    said(split(ops, { line: short.curves[0]! }), "a sketch curve tool needs its sketch");
    const beside = sketched(ops, ["sketch.line", { points: [[90, 5], [90, 10]] }]);
    said(split(ops, { sketch: beside.sketch, line: beside.curves[0]! }), "the plane through the sketch line does not cut `B`");
  });
});

describe("which piece keeps the name", () => {
  const x30 = { origin: [30, 0, 0] as V3, normal: [1, 0, 0] as V3 };

  it("is the largest, wherever the plane faces, and stays it (upstream #40156)", () => {
    const { ops, base } = boxed();
    const r = split(ops, { plane: x30 });
    near(volumes(ops, r), [18000, 6000]);
    // A shorter box leaves the other piece the larger one: the name stays where it is.
    must(amend(ops, base, { length: 34 }));
    must(amend(ops, must(r).feature, { plane: { origin: [8, 0, 0], normal: [1, 0, 0] } }));
    near([volume(ops, "B"), volume(ops, "B (1)")], [4800, 15600]);
    expect(all(cold(ops))).toEqual(all(ops));
  });

  it("is the first of two as large as each other", () => {
    for (const x of [1, -1]) {
      const { ops } = boxed();
      must(split(ops, { plane: { origin: [20, 0, 0], normal: [x, 0, 0] } }));
      expect(measured(ops, "B").center_of_mass![0]).toBeCloseTo(20 + 10 * x, 6);
    }
  });

  it("is the largest of several, the others following in order", () => {
    const { ops } = boxed();
    // Cells of 10 and 30 by 20 and 10: the sides are ++, +-, -+ and --.
    near(volumes(ops, split(ops, { trim_planes: [{ ...x10, normal: [-1, 0, 0] }, y20] })), [12000, 2000, 4000, 6000]);
  });

  it("is the part inside a whole solid that cuts, however small", () => {
    const { ops } = boxed();
    block(ops, "Tool", [35, -5, -5], [20, 40, 40]);
    near(volumes(ops, split(ops, { tool: { body: "Tool" } })), [3000, 21000]);
  });

  it("is the one keep_name_at is in", () => {
    const { ops } = boxed();
    near(volumes(ops, split(ops, { plane: x10, keep_name_at: [2, 15, 10] })), [6000, 18000]);
    const other = boxed().ops;
    said(split(other, { plane: x10, keep_name_at: [90, 0, 0] }), "keep_name_at is outside every split piece; choose a point on the piece that should keep the name");
    said(split(other, { plane: x10, keep_name_at: [10, 15, 10] }), "keep_name_at lies on more than one split piece; choose a point on only one piece");
  });

  it("names the new bodies as asked, or after the body", () => {
    const { ops } = boxed();
    expect(must(split(ops, { trim_planes: [x10, y20], body_names: ["L", "B"] })).created_bodies).toEqual(["L", "B (2)", "B (3)"]);
    const taken = boxed().ops;
    block(taken, "B (1)", [90, 0, 0], [5, 5, 5]);
    expect(must(split(taken, { plane: x10 })).created_bodies).toEqual(["B (1)'"]);
  });
});

describe("a split's pieces stay the bodies they were", () => {
  /** B split at x = 10 and y = 20 into four, "Low" a hole in the piece called B (3). */
  function four() {
    const { ops, base } = boxed();
    const cut = must(split(ops, { trim_planes: [x10, y20], keep_name_at: [30, 25, 10] })).feature;
    return { ops, base, cut, piece: (name: string) => pieceOf(ops, name) };
  }
  const role = (ops: PilotCadOps, step: string, r: string): EntityRef => ({ step, role: stepOf(ops, step).topology!.faces.find((f) => f.role === r)!.role });

  it("through renames of every body", () => {
    const { ops, base, piece } = four();
    const third = piece("B (3)");
    must(ops.solid.fillet({ edges: { all: third } as never, radius: 1 }, meta(ops, "round a piece")));
    const before = all(ops).map((x) => x.slice(1)).sort();
    must(amend(ops, base, { name: "Plate" }));
    must(amend(ops, third, { name: "Corner" }));
    expect(names(ops).sort()).toEqual(["B (1)", "B (2)", "Corner", "Plate"]);
    expect(all(ops).map((x) => x.slice(1)).sort()).toEqual(before);
    expect(all(cold(ops))).toEqual(all(ops));
    // A name a body has is not taken twice.
    expect(refused(amend(ops, third, { name: "Plate" }), "BadParams").what).toMatch("a name no other body uses");
  });

  it("through an edit before the split that changes their sizes and their order", () => {
    const { ops, base, piece } = four();
    const third = piece("B (3)"), first = piece("B (1)");
    must(amend(ops, base, { length: 12 }));
    near(["B", "B (1)", "B (2)", "B (3)"].map((n) => volume(ops, n)), [400, 800, 2000, 4000]);
    expect([piece("B (3)"), piece("B (1)")]).toEqual([third, first]);
    // The body lies past one plane now: the pieces that are gone fail, and the others stay what they were.
    must(amend(ops, base, { corner: [0, 20, 0], width: 10 }));
    expect(all(ops).map((x) => x.slice(0, 2))).toEqual([["B", "400.0000"], ["B (2)", "2000.0000"]]);
    expect([stepOf(ops, first).status, stepOf(ops, third).status]).toEqual(["failed", "failed"]);
    expect(stepOf(ops, third).error).toMatch("the split does not make this piece any more");
    // Without the piece that has its name the split fails, and the body stands whole.
    must(amend(ops, base, { corner: [0, 0, 0], width: 15 }));
    expect(ops.getState().steps.find((s) => s.command === "solid.split_body")!.error).toMatch("the piece that keeps the name `B` is no longer there");
    expect(names(ops)).toEqual(["B"]);
    must(amend(ops, base, { length: 40, width: 30 }));
    near(["B", "B (1)", "B (2)", "B (3)"].map((n) => volume(ops, n)), [6000, 12000, 2000, 4000]);
  });

  it("through an edit of the split, a new piece taking a new body", () => {
    const { ops } = boxed();
    const r = must(split(ops, { trim_planes: [x10] }));
    const low = pieceOf(ops, "B (1)");
    must(amend(ops, low, { name: "Low" }));
    const more = must(amend(ops, r.feature, { trim_planes: [x10, { origin: [30, 0, 0], normal: [1, 0, 0] }] }));
    expect(more.created_bodies).toHaveLength(1);
    expect(measured(ops, "Low").center_of_mass![0]).toBeCloseTo(5, 6);
    expect(pieceOf(ops, "Low")).toBe(low);
    // Back to one plane: the body made for the middle goes, the others stay.
    must(amend(ops, r.feature, { trim_planes: [x10] }));
    expect(all(ops).map((x) => x.slice(0, 2))).toEqual([["B", "18000.0000"], ["Low", "6000.0000"]]);
    expect(all(cold(ops))).toEqual(all(ops));
    must(ops.undo(meta(ops, "back")));
    expect(names(ops)).toHaveLength(3);
  });

  it("when the plane is turned round, and the name moved by keep_name_at", () => {
    const { ops } = boxed();
    const r = must(split(ops, { plane: x10 }));
    must(amend(ops, r.feature, { plane: { origin: [10, 0, 0], normal: [-1, 0, 0] } }));
    near([volume(ops, "B"), volume(ops, "B (1)")], [18000, 6000]);
    must(amend(ops, r.feature, { keep_name_at: [2, 15, 10] }));
    near([volume(ops, "B"), volume(ops, "B (1)")], [6000, 18000]);
    // The point was used once: an edit that takes the piece away from it leaves the name on it.
    must(amend(ops, r.feature, { plane: { origin: [1, 0, 0], normal: [-1, 0, 0] } }));
    near([volume(ops, "B"), volume(ops, "B (1)")], [600, 23400]);
  });

  it("goes when an edit keeps one piece alone, its name free again", () => {
    const { ops, cut, piece } = four();
    const low = piece("B (3)");
    const one = must(amend(ops, cut, { keep_name_at: null, trim_piece: { sides: [true, false] } }));
    expect([one.warnings, names(ops), stepOf(ops, low).status]).toEqual([[], ["B"], "retracted"]);
    expect(must(amend(ops, cut, { trim_piece: null })).created_bodies).toEqual(["B (1)", "B (2)", "B (3)"]);
    expect(all(cold(ops))).toEqual(all(ops));
  });

  it("goes with the split when that is taken back, not on its own", () => {
    const { ops, cut, piece } = four();
    const low = piece("B (3)");
    expect(refused(ops.retract(low, meta(ops, "alone")), "Disabled").what).toMatch("goes with the split");
    must(ops.retract(cut, meta(ops, "no split")));
    expect(all(ops)).toEqual([["B", "24000.0000", "20,15,10"]]);
    expect(stepOf(ops, low).status).toBe("retracted");
    // Its names are free again.
    expect(must(split(ops, { plane: x10 })).created_bodies).toEqual(["B (1)"]);
  });

  it("keeps the faces' names, and a later step on a piece's face", () => {
    const { ops, base } = boxed();
    const r = must(split(ops, { plane: x10 }));
    const low = pieceOf(ops, "B (1)");
    expect(stepOf(ops, low).topology!.faces.map((f) => f.role).sort()).toEqual(["+y", "+z", "-x", "-y", "-z", `${low}:${r.feature}:cut`].sort());
    must(ops.sketch.create({ plane: { face: role(ops, low, "+z") } }, meta(ops, "on the piece")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 2 }, meta(ops, "a pin")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, operation: "join", targets: ["B (1)"] }, meta(ops, "a pin")));
    const pin = Math.PI * 4 * 5;
    near([volume(ops, "B"), volume(ops, "B (1)")], [18000, 6000 + pin]);
    must(amend(ops, base, { height: 30, name: "Block" }));
    near([volume(ops, "Block"), volume(ops, "B (1)")], [27000, 9000 + pin]);
  });

  it("previews as it lands, and leaves no trace of the preview", () => {
    const { ops } = boxed();
    const revision = ops.revision;
    const r = must(ops.preview((m) => ops.solid.splitBody({ body: "B", trim_planes: [x10, y20] }, m))).result;
    expect(r.pieces).toHaveLength(4);
    expect(ops.revision).toBe(revision);
    expect(names(ops)).toEqual(["B"]);
  });
});

describe("what a split names stays what it named", () => {
  it("its tool body through a rename, and an edit under the new names", () => {
    const { ops } = boxed();
    const p = block(ops, "P", [10, 10, -5], [10, 10, 15]);
    const q = block(ops, "Q", [30, 10, -5], [5, 10, 15]);
    const r = must(split(ops, { tool: { body: "P" }, tool_bodies: ["Q"] }));
    near(["B", ...r.created_bodies].map((n) => volume(ops, n)), [1000, 500, 22500]);
    must(amend(ops, p, { name: "Post" }));
    block(ops, "P", [0, 0, 50], [1, 1, 1]);
    must(amend(ops, q, { width: 20 }));
    near(["B", ...r.created_bodies].map((n) => volume(ops, n)), [1000, 1000, 22000]);
    expect(ops.foldedSteps().find((s) => s.stepId === r.feature)!.bodyNames).toEqual({ target: "B", tools: ["Post", "Q"] });
    // Without its first tool, by the name the body has now.
    must(ops.amend(r.feature, { tool: { body: "Post" }, tool_bodies: null }, meta(ops, "one tool"), { current_names: true }));
    near([volume(ops, "B"), volume(ops, r.created_bodies.at(-1)!)], [1000, 23000]);
    expect(refused(amend(ops, r.feature, { tool: { body: "P" } }), "BadParams").what).toMatch(/P/);
  });

  it("says its tool body's name of now when it no longer cuts", () => {
    const { ops } = boxed();
    const p = block(ops, "P", [10, 10, 0], [5, 5, 20]);
    const r = must(split(ops, { tool: { body: "P" } }));
    must(amend(ops, p, { corner: [100, 0, 0] }));
    expect(stepOf(ops, r.feature).error).toContain("`P` does not cut `B` through");
    must(amend(ops, p, { name: "Post" }));
    expect(stepOf(ops, r.feature).error).toContain("`Post` does not cut `B` through");
  });

  it("asks where a face it cut by is when the step that made it is taken back", () => {
    const { ops } = boxed();
    const tool = block(ops, "T", [10, -5, 25], [5, 50, 5]), other = block(ops, "U", [20, -5, 25], [5, 50, 5]);
    // The order of the log: both tools before the split.
    const r = must(split(ops, { tool: { step: tool, role: "-x" }, tool_plane: true }));
    near([volume(ops, "B"), volume(ops, "B (1)")], [18000, 6000]);
    must(ops.retract(tool, meta(ops, "no tool")));
    const [c] = ops.getState().conflicts;
    expect(c).toMatchObject({ ownerStep: r.feature, ref: { step: tool, role: "-x" } });
    expect(names(ops)).toEqual(["B", "U"]);
    must(ops.resolve(c!.conflictKey, { rebind: { step: other, role: "-x" } }, meta(ops, "the other one")));
    near([volume(ops, "B"), volume(ops, "B (1)")], [12000, 12000]);
    expect(all(cold(ops))).toEqual(all(ops));
  });

  it("asks which plane when a construction plane it cut by is taken back", () => {
    const { ops } = boxed();
    const [a, b] = [10, 30].map((offset) => run(ops, "construct.plane.offset", { base: "YZ", offset }).feature);
    must(split(ops, { trim_planes: [{ origin: [0, 20, 0], normal: [0, 1, 0] }, a!] }));
    must(ops.retract(a!, meta(ops, "no plane")));
    const [c] = ops.getState().conflicts;
    must(ops.resolve(c!.conflictKey, { rebind: { step: b!, role: "plane" } }, meta(ops, "the other one")));
    near(["B", "B (1)", "B (2)", "B (3)"].map((n) => volume(ops, n)), [4000, 2000, 6000, 12000]);
  });

  it("is pasted with its pieces in a copy of the component", () => {
    const ops = newOps();
    const part = run(ops, "component.create", { name: "Part", activate: true }).feature;
    const base = block(ops, "B", [0, 0, 0], [40, 30, 20]);
    must(split(ops, { plane: x10 }));
    run(ops, "component.activate", { component: "root" });
    run(ops, "occurrence.copy", { component: part });
    run(ops, "component.paste_new", { component: part, translate: [0, 100, 0] });
    expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
    const got = all(ops);
    expect(got.map((x) => x[1]).sort()).toEqual(["18000.0000", "18000.0000", "6000.0000", "6000.0000"]);
    // Each copy's pieces are its own.
    must(amend(ops, base, { height: 10 }));
    expect(all(ops).map((x) => x[1]).sort()).toEqual(["18000.0000", "3000.0000", "6000.0000", "9000.0000"]);
  });
});

describe("a split of a split, and what comes after", () => {
  it("splits a piece again, joins the pieces back and removes one", () => {
    const { ops, base } = boxed();
    must(split(ops, { plane: x10 }));
    const r = must(ops.solid.splitBody({ body: "B (1)", plane: y20 }, meta(ops, "again")));
    expect([r.changed_bodies, r.created_bodies]).toEqual([["B (1)"], ["B (1) (1)"]]);
    near(["B", "B (1)", "B (1) (1)"].map((n) => volume(ops, n)), [18000, 4000, 2000]);
    must(ops.solid.combine({ target: "B", tools: ["B (1)"], operation: "join" }, meta(ops, "back together")));
    must(ops.solid.remove({ bodies: ["B (1) (1)"] }, meta(ops, "drop it")));
    near([volume(ops, "B")], [22000]);
    must(amend(ops, base, { height: 10 }));
    near([volume(ops, "B")], [11000]);
    expect(names(ops)).toEqual(["B"]);
    expect(all(cold(ops))).toEqual(all(ops));
  });
});

describe("what the pieces take over", () => {
  it("a thread, on the piece its bore is in", () => {
    const { ops } = boxed();
    run(ops, "solid.hole", { position: [5, 5, 20], thread: "M4", depth: 10 });
    must(split(ops, { plane: x10 }));
    expect(ops.getState().threads!.map((t) => t.body)).toEqual(["B (1)"]);
  });

  it("the body's look and the looks of its faces", () => {
    const { ops, base } = boxed();
    run(ops, "appearance.assign", { bodies: ["B"], color: "#ff0000" });
    run(ops, "appearance.assign", { faces: [{ step: base, role: "+z" }], color: "#00ff00" });
    must(split(ops, { plane: x10 }));
    for (const name of ["B", "B (1)"]) {
      const shown = ops.displayBodies().find((b) => b.name === name)!;
      const top = shown.topology!.faces.find((f) => f.role === "+z")!.index;
      expect(shown.looks!.body!.color).toMatch(/ff0000/i);
      expect(shown.looks!.faces.map(([k, l]) => [k, l.color.toLowerCase()])).toEqual([[top, "#00ff00"]]);
    }
  });
});

// Trim, Break and Extend, ported from solidcraft's crates/engine/src/cmd/sketch_modify.rs (remove_piece, break_cmd,
// grow_line), called through PilotCadOps as an agent would. Each closed result is extruded to check that it makes the
// profile expected.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { crossings, onBounded, shapeOf, trimPiece } from "../src/sketch/modify.js";
import { addCircle, addLine, addPoint, emptySketch } from "../src/sketch/model.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const pos = (ops: PilotCadOps, id: string) => view(ops).points.find((p) => p.id === id)!.pos;
const curve = (ops: PilotCadOps, id: string) => view(ops).curves.find((c) => c.id === id);

describe("curve geometry", () => {
  it("finds crossings of lines and circles, and a touch within the tolerance", () => {
    const m = emptySketch();
    const l = addLine(m, addPoint(m, [-10, 0]).id, addPoint(m, [10, 0]).id);
    const c = addCircle(m, { pos: [0, 0] }, 5);
    const t = addCircle(m, { pos: [0, 5 + 1e-8] }, 5 + 1e-8 - 1e-9);
    expect(crossings(shapeOf(m, l), shapeOf(m, c)).map((q) => q.map((x) => Math.round(x * 1e9) / 1e9))).toEqual([[-5, 0], [5, 0]]);
    expect(crossings(shapeOf(m, l), shapeOf(m, t))).toHaveLength(1); // tangent within rounding noise
    expect(onBounded(shapeOf(m, l), [11, 0])).toBeNull();
    expect(onBounded(shapeOf(m, l), [10, 0])).toBeCloseTo(1, 12);
  });
});

describe("sketch.trim", () => {
  it("removes the piece of a line between the crossings around the click, holding the new ends on the cutters", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a long line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]] }, meta(ops, "a cutter")));
    must(ops.sketch.line({ points: [[20, -5], [20, 5]] }, meta(ops, "another cutter")));
    must(ops.sketch.trim({ curve: "l1", at: [15, 0] }, meta(ops, "cut out the middle")));
    const v = view(ops);
    const lines = v.curves.filter((c) => c.type === "line").map((c) => c.id);
    expect(lines).toEqual(["l1", "l2", "l3", "l5"]); // l1 keeps its id; the split made l4 (the middle, removed) and l5
    expectClose(pos(ops, (curve(ops, "l1") as { end: string }).end), [10, 0], 1e-6);
    expectClose(pos(ops, (curve(ops, "l5") as { start: string }).start), [20, 0], 1e-6);
    const kinds = v.constraints.map((c) => c.kind.kind);
    expect(kinds.filter((k) => k === "point_on_curve")).toHaveLength(2); // each new end held on its cutter
    expect(kinds).toContain("collinear"); // the two pieces stay one line
    expect(v.report.status).toBe("ok");
  });

  it("removes a curve nothing crosses, and the end piece of a line up to the first crossing", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]] }, meta(ops, "a cutter")));
    must(ops.sketch.circleCenter({ center: [50, 50], radius: 3 }, meta(ops, "a lone circle")));
    must(ops.sketch.trim({ curve: "c1", at: [53, 50] }, meta(ops, "away with it")));
    expect(curve(ops, "c1")).toBeUndefined();
    must(ops.sketch.trim({ curve: "l1", at: [25, 0] }, meta(ops, "the right end")));
    expectClose(pos(ops, (curve(ops, "l1") as { end: string }).end), [10, 0], 1e-6);
    expect(view(ops).curves.filter((c) => c.type === "line")).toHaveLength(2);
  });

  it("trims a rectangle's corner off a circle: a keyhole profile that extrudes", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a disc")));
    must(ops.sketch.rectangleTwoPoint({ p0: [-4, 5], p1: [4, 20] }, meta(ops, "a tab")));
    // The rectangle's bottom side crosses inside the circle; trim the circle's arc inside the tab and the tab's bottom.
    must(ops.sketch.trim({ curve: "c1", at: [0, 10] }, meta(ops, "open the circle under the tab")));
    expect(curve(ops, "c1")!.type).toBe("arc");
    must(ops.sketch.trim({ curve: "l1", at: [0, 5] }, meta(ops, "the tab's bottom: nothing crosses it, so it goes")));
    expect(curve(ops, "l1")).toBeUndefined();
    must(ops.sketch.trim({ curve: "l2", at: [4, 6] }, meta(ops, "the right side inside the disc")));
    must(ops.sketch.trim({ curve: "l4", at: [-4, 6] }, meta(ops, "the left side inside the disc")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1 }, meta(ops, "1 mm")));
    const yc = Math.sqrt(100 - 16);
    const segment = 100 * Math.acos(yc / 10) - 4 * yc; // the circle's cap above the chord at y = yc
    const area = Math.PI * 100 - segment + 8 * (20 - yc);
    expectClose(ops.getState().bodies[0]!.measures.volume_mm3, area, 1e-6);
  });

  it("previews the piece it removes, and replays after an earlier amend", () => {
    const ops = open();
    const first = must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]] }, meta(ops, "a cutter")));
    const m = { points: view(ops).points.map((p) => ({ ...p, pos: [...p.pos] as [number, number] })), curves: [...view(ops).curves], constraints: [...view(ops).constraints], counters: {} } as never;
    const piece = trimPiece(m, "l1", [25, 0]);
    expectClose(piece[0]!, [10, 0], 1e-9);
    expectClose(piece.at(-1)!, [30, 0], 1e-9);
    must(ops.sketch.trim({ curve: "l1", at: [25, 0] }, meta(ops, "the right end")));
    must(ops.amend(first.feature!, { points: [[0, 0], [40, 0]] }, meta(ops, "longer")));
    expectClose(pos(ops, (curve(ops, "l1") as { end: string }).end), [10, 0], 1e-6); // trimmed again from the new line
  });
});

describe("sketch.break", () => {
  it("splits a line at the crossings around the click into collinear pieces", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]] }, meta(ops, "a cutter")));
    must(ops.sketch.break({ curve: "l1", at: [5, 0] }, meta(ops, "break at the cutter")));
    const lines = view(ops).curves.filter((c) => c.type === "line");
    expect(lines).toHaveLength(3);
    expect(view(ops).constraints.some((c) => c.kind.kind === "collinear")).toBe(true);
    must(ops.sketch.line({ points: [[50, 50], [60, 50]] }, meta(ops, "a lone line")));
    expect(refused(ops.sketch.break({ curve: "l4", at: [55, 50] }, meta(ops, "nothing crosses it")), "BadParams").what).toContain("nothing to break");
  });

  it("splits at given points, and a circle at two into arcs", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
    must(ops.sketch.break({ curve: "c1", points: [[10, 0], [-10, 0]] }, meta(ops, "halves")));
    const arcs = view(ops).curves.filter((c) => c.type === "arc");
    expect(arcs).toHaveLength(2);
    expect(view(ops).report.status).toBe("ok");
    expect(refused(ops.sketch.break({ curve: "c1", at: [0, 0], points: [[1, 1]] }, meta(ops, "both")), "BadParams"));
  });
});

describe("sketch.extend", () => {
  it("runs a line's nearer end on to the nearest curve and holds it there", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a short line")));
    must(ops.sketch.line({ points: [[20, -5], [20, 5]] }, meta(ops, "a wall")));
    must(ops.sketch.line({ points: [[30, -5], [30, 5]] }, meta(ops, "a far wall")));
    must(ops.sketch.extend({ curve: "l1", at: [9, 0] }, meta(ops, "to the wall")));
    expectClose(pos(ops, "l1.end"), [20, 0], 1e-6);
    expect(view(ops).constraints.some((c) => c.kind.kind === "point_on_curve" && c.kind.point === "l1.end" && c.kind.curve === "l2")).toBe(true);
    expect(refused(ops.sketch.extend({ curve: "l3", at: [30, 5] }, meta(ops, "into nothing")), "BadParams").what).toContain("nothing to extend to");
  });

  it("refuses an end shared with another curve, and arcs", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0], [10, 10]] }, meta(ops, "a corner")));
    must(ops.sketch.line({ points: [[20, -5], [20, 5]] }, meta(ops, "a wall")));
    expect(refused(ops.sketch.extend({ curve: "l1", at: [9, 0] }, meta(ops, "the corner end")), "BadParams").what).toContain("shared");
    must(ops.sketch.arcThreePoint({ start: [40, 0], end: [50, 0], through: [45, 5] }, meta(ops, "an arc")));
    expect(refused(ops.sketch.extend({ curve: "a1", at: [50, 0] }, meta(ops, "the arc")), "BadParams").what).toContain("only lines");
  });
});

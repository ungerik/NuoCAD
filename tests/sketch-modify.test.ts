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

  // Value: protects=a curve's own point name follows the curve after a split: `l1.end` is l1's end at the cut, not a
  // literal point handed to the last piece; fails_when=splitAt leaves the point named `l1.end` on another piece, so a
  // constraint on `l1.end` ties the wrong end; why_new=/code-review found the stray name; seam=resolvePoint;
  // no_claim=names recorded in older logs.
  it("renames the cut curve's own end point that moves to another piece", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[1, 0], [30, 0]] }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[10, -5], [10, 5]] }, meta(ops, "a cutter")));
    must(ops.sketch.break({ curve: "l1", at: [5, 0] }, meta(ops, "break at the cutter")));
    const v = view(ops);
    expect(v.points.some((p) => p.id === "l1.end")).toBe(false);
    const piece = v.curves.find((c) => c.id === "l3") as { end: string };
    expectClose(pos(ops, piece.end), [30, 0], 1e-9);
    must(ops.sketch.point({ point: [10, 8] }, meta(ops, "a point")));
    const pt = view(ops).points.at(-1)!.id;
    must(ops.sketch.constraintCoincident({ a: "l1.end", b: pt }, meta(ops, "l1's end, at the cut")));
    const k = view(ops).constraints.at(-1)!.kind as { a: string; b: string };
    expect(k.a).toBe((curve(ops, "l1") as { end: string }).end);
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

describe("sketch.fillet", () => {
  const rectArea = (w: number, h: number, r: number) => w * h - (4 - Math.PI) * r * r;
  const volume = (ops: PilotCadOps) => {
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1 }, meta(ops, "1 mm")));
    return ops.getState().bodies[0]!.measures.volume_mm3;
  };

  it("rounds a rectangle's corner by its point: tangent arc, lines cut back, one radius dimension", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [10, 10], p1: [50, 30] }, meta(ops, "a plate")));
    must(ops.sketch.fillet({ point: "p3", radius: 5 }, meta(ops, "round the top right")));
    const v = view(ops);
    const arc = v.curves.find((c) => c.type === "arc")!;
    expectClose(pos(ops, (arc as { center: string }).center), [45, 25], 1e-6);
    expect(v.constraints.filter((c) => c.kind.kind === "tangent")).toHaveLength(2);
    expect(v.constraints.filter((c) => c.kind.kind === "radius").map((c) => (c.kind as { value: number }).value)).toEqual([5]);
    expect(v.points.some((p) => p.id === "p3")).toBe(false); // nothing measured to the sharp corner, so it went
    expect(v.report.status).toBe("ok");
    expectClose(volume(ops), 40 * 20 - (1 - Math.PI / 4) * 25, 1e-6);
  });

  it("rounds several corners alike: the first arc dimensioned, the rest equal to it", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [10, 10], p1: [50, 30] }, meta(ops, "a plate")));
    must(ops.sketch.fillet({ points: ["p1", "p2", "p3", "p4"], radius: 4 }, meta(ops, "round them all")));
    const v = view(ops);
    expect(v.constraints.filter((c) => c.kind.kind === "radius")).toHaveLength(1);
    expect(v.constraints.filter((c) => c.kind.kind === "equal")).toHaveLength(3);
    expectClose(volume(ops), rectArea(40, 20, 4), 1e-6);
  });

  it("keeps a corner something measures to as a virtual corner on both lines, and welds lines drawn apart", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a")));
    must(ops.sketch.line({ points: [[20, 0], [20, 20]] }, meta(ops, "b, tied to a's end")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 20 }, meta(ops, "a is 20 long")));
    must(ops.sketch.fillet({ a: "l1", b: "l2", radius: 3 }, meta(ops, "round the corner")));
    const v = view(ops);
    expect(v.points.some((p) => p.id.startsWith("corner"))).toBe(true); // l1.end, measured to, became a virtual corner
    expect(v.constraints.filter((c) => c.kind.kind === "point_on_curve")).toHaveLength(2);
    expect(v.constraints.some((c) => c.kind.kind === "distance" && (c.kind as { value: number }).value === 20)).toBe(true);
    expect(v.report.status).toBe("ok");
  });

  // Value: protects=upstream weld_corner (#7507): a dimension measuring to the second line's end holds the welded
  // corner, not an orphan point; fails_when=cornerOf drops only the coincidence and leaves the dimension on a point no
  // curve uses; why_new=/code-review found the orphaned constraints; seam=none; no_claim=welding arcs (not ported).
  it("moves what held the second line's end onto the welded corner", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[5, 0], [20, 0]] }, meta(ops, "a")));
    must(ops.sketch.line({ points: [[20, 0], [20, 20]] }, meta(ops, "b, tied to a's end")));
    expect(view(ops).constraints.some((c) => c.kind.kind === "coincident")).toBe(true);
    must(ops.sketch.dimension({ entities: ["origin", "l2.start"], value: 20 }, meta(ops, "the corner 20 from the origin")));
    must(ops.sketch.fillet({ a: "l1", b: "l2", radius: 3 }, meta(ops, "round the corner")));
    const v = view(ops);
    expect(v.points.some((p) => p.id === "l2.start")).toBe(false); // welded away
    const d = v.constraints.find((c) => c.kind.kind === "distance")!.kind as { a: string; b: string };
    const corner = d.a === "origin" ? d.b : d.a;
    // The dimension now measures to the virtual corner, which both lines hold.
    expect(v.constraints.filter((c) => c.kind.kind === "point_on_curve" && c.kind.point === corner).map((c) => (c.kind as { curve: string }).curve).sort()).toEqual(["l1", "l2"]);
    expectClose(pos(ops, corner), [20, 0], 1e-6);
    expect(v.report.status).toBe("ok");
  });

  it("refuses a radius too large for the corner and parallel lines", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "a square")));
    expect(refused(ops.sketch.fillet({ point: "p1", radius: 20 }, meta(ops, "too large")), "BadParams").what).toContain("too large");
    must(ops.sketch.line({ points: [[20, 0], [30, 0], [40, 0]] }, meta(ops, "a straight run")));
    expect(refused(ops.sketch.fillet({ point: "l5.end", radius: 1 }, meta(ops, "no corner")), "BadParams").what).toContain("parallel");
  });
});

describe("sketch chamfers", () => {
  const plate = () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "a plate")));
    return ops;
  };
  const area = (ops: PilotCadOps) => {
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1 }, meta(ops, "1 mm")));
    return ops.getState().bodies[0]!.measures.volume_mm3;
  };

  it("cuts a corner equally, by two distances, and by a distance and an angle", () => {
    let ops = plate();
    must(ops.sketch.chamferEqualDistance({ point: "p3", distance: 4 }, meta(ops, "4 mm")));
    expectClose(area(ops), 800 - 8, 1e-6);
    ops = plate();
    must(ops.sketch.chamferTwoDistance({ a: "l2", b: "l3", distance: 6, distance2: 2 }, meta(ops, "6 by 2")));
    expectClose(pos(ops, (view(ops).curves.at(-1) as { start: string }).start), [40, 14], 1e-6); // 6 back along the right side
    expectClose(area(ops), 800 - 6, 1e-6);
    ops = plate();
    must(ops.sketch.chamferDistanceAngle({ a: "l2", b: "l3", distance: 5, angle: 45 }, meta(ops, "5 at 45°")));
    expectClose(area(ops), 800 - 12.5, 1e-6);
  });

  it("refuses a corner listed twice and an angle that misses the other line", () => {
    const ops = plate();
    expect(refused(ops.sketch.chamferEqualDistance({ points: ["p3", { a: "l2", b: "l3" }], distance: 2 }, meta(ops, "twice")), "BadParams").what).toContain("twice");
    expect(refused(ops.sketch.chamferDistanceAngle({ point: "p3", distance: 2, angle: 95 }, meta(ops, "too steep")), "BadParams").what).toContain("does not meet");
  });
});

describe("sketch.rectangle.rounded", () => {
  it("draws a rectangle with four equal rounded corners and a centre point", () => {
    const ops = open();
    must(ops.sketch.rectangleRounded({ p0: [0, 0], p1: [40, 20], radius: 5 }, meta(ops, "a rounded plate")));
    const v = view(ops);
    expect(v.curves.filter((c) => c.type === "arc" && !c.construction)).toHaveLength(4);
    expect(v.curves.filter((c) => c.type === "line" && c.construction)).toHaveLength(1); // the diagonal
    expect(v.constraints.filter((c) => c.kind.kind === "radius")).toHaveLength(1);
    const centre = v.constraints.find((c) => c.kind.kind === "midpoint")!.kind as { point: string };
    expectClose(pos(ops, centre.point), [20, 10], 1e-6);
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1 }, meta(ops, "1 mm")));
    expectClose(ops.getState().bodies[0]!.measures.volume_mm3, 800 - (4 - Math.PI) * 25, 1e-6);
    expect(refused(new PilotCadOps(kernel, solver).sketch.rectangleRounded({ p0: [0, 0], p1: [10, 10], radius: 5 }, { intent: "x", expected_revision: 0, operationId: "rr" }), "Disabled"));
  });

  it("refuses a radius of half the shorter side or more", () => {
    const ops = open();
    expect(refused(ops.sketch.rectangleRounded({ p0: [0, 0], p1: [40, 10], radius: 5 }, meta(ops, "too round")), "BadParams").what).toContain("less than half");
  });
});

describe("sketch.mirror", () => {
  it("copies entities across a line, each copied point held symmetric, a point on the line shared", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, -20], [0, 20]], construction: true }, meta(ops, "a mirror line")));
    must(ops.sketch.line({ points: [[0, 10], [15, 10], [15, -10], [0, -10]] }, meta(ops, "half an outline, ending on the line")));
    must(ops.sketch.circleCenter({ center: [8, 0], radius: 3 }, meta(ops, "a hole")));
    const r = must(ops.sketch.mirror({ entities: ["l2", "l3", "l4", "c1"], line: "l1" }, meta(ops, "the other half")));
    expect(r.created!.curves).toHaveLength(4);
    const v = view(ops);
    expect(v.constraints.filter((c) => c.kind.kind === "symmetric")).toHaveLength(3); // two corners and the circle's centre
    expect(v.constraints.some((c) => c.kind.kind === "equal" && c.kind.a === "c1")).toBe(true);
    expect(v.report.status).toBe("ok");
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 1 }, meta(ops, "1 mm")));
    expectClose(ops.getState().bodies[0]!.measures.volume_mm3, 30 * 20 - 2 * Math.PI * 9, 1e-6);
  });

  it("follows the original when it changes, and refuses the sketch axes", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, -20], [0, 20]] }, meta(ops, "a mirror line")));
    must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "hold it")));
    must(ops.sketch.point({ point: [5, 5] }, meta(ops, "a point")));
    must(ops.sketch.mirror({ entities: ["p1"], line: "l1" }, meta(ops, "its mirror image")));
    must(ops.sketch.drag({ entity: "p1", to: [7, 2] }, meta(ops, "move the original")));
    expectClose(pos(ops, "p2"), [-7, 2], 1e-6);
    expect(refused(ops.sketch.mirror({ entities: ["p1"], line: "y" }, meta(ops, "the y axis")), "BadParams").what).toContain("axes");
  });
});

describe("sketch.move", () => {
  it("moves and turns entities, letting go of the origin and turning axis constraints at quarter turns", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "a plate on the origin")));
    must(ops.sketch.move({ entities: ["l1", "l2", "l3", "l4"], angle: 90, center: [0, 0], translate: [5, 0] }, meta(ops, "turn it upright")));
    const v = view(ops);
    expectClose(pos(ops, "p3"), [-5, 20], 1e-6); // (20, 10) turned to (-10, 20), moved by (5, 0)
    expect(v.constraints.some((c) => c.kind.kind === "coincident")).toBe(false); // the origin let go
    expect(v.constraints.find((c) => c.kind.kind !== "fix" && "curve" in c.kind && c.kind.curve === "l1")!.kind.kind).toBe("vertical");
    expect(v.report.status).toBe("ok");
    must(ops.sketch.move({ entities: ["l1", "l2", "l3", "l4"], angle: 30 }, meta(ops, "turn it a little")));
    expect(view(ops).constraints.filter((c) => c.kind.kind === "horizontal" || c.kind.kind === "vertical")).toHaveLength(0);
  });

  it("copies with copy: true and leaves the original; refuses fixed points and a move of nothing", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [10, 10], radius: 2 }, meta(ops, "a hole")));
    const r = must(ops.sketch.move({ entities: ["c1"], translate: [10, 0], copy: true }, meta(ops, "another hole")));
    expect(r.created!.curves).toEqual(["c2"]);
    expectClose(pos(ops, "c1.center"), [10, 10], 1e-9);
    expectClose(pos(ops, (view(ops).curves[1] as { center: string }).center), [20, 10], 1e-9);
    must(ops.sketch.constraintFix({ entity: "c1" }, meta(ops, "hold the first")));
    expect(refused(ops.sketch.move({ entities: ["c1"], translate: [1, 0] }, meta(ops, "move it")), "BadParams").what).toContain("fixed");
    refused(ops.sketch.move({ entities: ["c2"] }, meta(ops, "nowhere")), "BadParams");
  });
});

describe("sketch modify refusals", () => {
  // Generated by /ship coverage audit.
  // Value: protects=break, extend, fillet and chamfer refuse bad picks with BadParams and no side effects;
  // fails_when=a guard in modify.ts is dropped or its message changes meaning; why_new=these refusal branches had no
  // test; seam=none; no_claim=UI presentation of the refusals
  it("refuses a break where the curve is already broken and an extend of an end held by a constraint", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "a line")));
    must(ops.sketch.break({ curve: "l1", points: [[10, 0]] }, meta(ops, "break once")));
    // A cut inside the line but within BREAK_GAP of its end (the earlier break) is no new break.
    expect(refused(ops.sketch.break({ curve: "l1", points: [[10 - 5e-7, 0]] }, meta(ops, "at the break again")), "BadParams").what).toContain("already broken");
    must(ops.sketch.line({ points: [[50, 0], [60, 0]] }, meta(ops, "a short line")));
    must(ops.sketch.line({ points: [[70, -5], [70, 5]] }, meta(ops, "a wall")));
    must(ops.sketch.point({ point: [80, 20] }, meta(ops, "a point")));
    const short = view(ops).curves.filter((c) => c.type === "line").at(-2)!.id;
    const pt = view(ops).points.at(-1)!.id;
    must(ops.sketch.constraintCoincident({ a: `${short}.end`, b: pt }, meta(ops, "hold the end")));
    expect(refused(ops.sketch.extend({ curve: short, at: [59, 0] }, meta(ops, "held end")), "BadParams").what).toContain("held to another point");
  });

  it("refuses a fillet of one line with itself", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a")));
    must(ops.sketch.line({ points: [[20, 5], [20, 15]] }, meta(ops, "b")));
    expect(refused(ops.sketch.fillet({ a: "l1", b: "l1", radius: 1 }, meta(ops, "same")), "BadParams").what).toContain("distinct");
  });

  // Value: protects=upstream grow_line's held ends: an end a point-on-curve holds, or one the line's own length
  // dimension holds, stays where it is rather than being moved and pinned against the constraint; fails_when=extendLine
  // checks only coincident and fix, or skips the test solve, so the edit lands and the sketch stops solving;
  // why_new=/code-review found the moved held ends; seam=the solver passed through applySketchEdit; no_claim=upstream's
  // new-line fallback from a held end (not ported).
  it("refuses an extend of an end a point-on-curve or the line's own length holds", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[1, 0], [10, 0]] }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[20, -5], [20, 5]] }, meta(ops, "a wall")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 9 }, meta(ops, "9 long")));
    expect(refused(ops.sketch.extend({ curve: "l1", at: [9, 0] }, meta(ops, "past its length")), "BadParams").what).toContain("do not let that end move");
    expectClose(pos(ops, "l1.end"), [10, 0], 1e-6);
    expect(view(ops).report.status).toBe("ok");
    must(ops.sketch.line({ points: [[50, 0], [60, 0]] }, meta(ops, "another line")));
    must(ops.sketch.line({ points: [[70, -5], [70, 5]] }, meta(ops, "another wall")));
    must(ops.sketch.line({ points: [[60, -10], [60, 10]] }, meta(ops, "a guide through its end")));
    must(ops.sketch.constraintCoincident({ a: "l3.end", b: "l5" }, meta(ops, "the end on the guide")));
    expect(refused(ops.sketch.extend({ curve: "l3", at: [59, 0] }, meta(ops, "off the guide")), "BadParams").what).toContain("held to another point");
  });

  it("validates chamfer and fillet params before evaluating", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "a plate")));
    expect(refused(ops.sketch.chamferTwoDistance({ point: "p3", distance: 2 } as never, meta(ops, "no distance2")), "BadParams").what).toContain("/distance2");
    expect(refused(ops.sketch.chamferDistanceAngle({ point: "p3", distance: 2, angle: 180 }, meta(ops, "flat")), "BadParams").what).toContain("/angle");
    expect(refused(ops.sketch.fillet({ point: "p3", a: "l2", b: "l3", radius: 1 } as never, meta(ops, "both corner forms")), "BadParams").what).toContain("/point");
    expect(refused(ops.sketch.fillet({ points: [], radius: 1 } as never, meta(ops, "empty corners")), "BadParams").what).toContain("/points");
    expect(view(ops).curves).toHaveLength(4);
  });
});

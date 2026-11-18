// Wider inputs to the ported sketch commands (TODOS.md "Wider inputs to ported sketch commands"), each pinned to the
// upstream test it ports (crates/engine/src/cmd/sketch_constraints_tests.rs at 578451de unless named), called through
// PilotCadOps as an agent would.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;

function pos(ops: PilotCadOps, id: string): readonly [number, number] {
  const v = view(ops);
  const c = v.curves.find((x) => id.startsWith(`${x.id}.`));
  const role = c ? id.slice(c.id.length + 1) : null;
  const pid = c && role ? (c as unknown as Record<string, string>)[role === "start" && c.type === "arc" && c.reversed ? "end" : role === "end" && c.type === "arc" && c.reversed ? "start" : role]! : id;
  const p = v.points.find((x) => x.id === pid);
  if (!p) throw new Error(`no point ${id}`);
  return p.pos;
}

const near = (a: readonly [number, number], b: readonly [number, number], tol = 1e-6) => Math.hypot(a[0] - b[0], a[1] - b[1]) < tol;

function onCurve(ops: PilotCadOps, point: string, curve: string): boolean {
  return view(ops).constraints.some((k) => k.kind.kind === "point_on_curve" && k.kind.point === point && k.kind.curve === curve);
}

describe("a point at the crossing of two curves, \"x:<a>+<b>:x,y\" (#15387)", () => {
  // Value: protects=a line drawn from a crossing stays on both curves when one changes; fails_when=the start is a free
  // point, sits on one curve only, or jumps to the lower crossing; why_new=the reference is new; seam=pointArg's "x:"
  // branch; no_claim=the UI's intersection snap (package 7 sends this reference).
  it("starts a line at the crossing of two circles and keeps it on both (drawing_at_a_curve_crossing_keeps_the_point_on_both)", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "circle a")));
    must(ops.sketch.circleCenter({ center: [10, 0], radius: 10 }, meta(ops, "circle b")));
    const hi: [number, number] = [5, 5 * Math.sqrt(3)];
    const r = must(ops.sketch.line({ points: [`x:c1+c2:${hi[0]},${hi[1]}`, [40, 10]], infer: false, connect: false }, meta(ops, "from the upper crossing")));
    const line = r.created!.curves[0]!;
    const start = view(ops).curves.find((c) => c.id === line)! as { start: string };
    expect(near(pos(ops, start.start), hi)).toBe(true);
    expect(onCurve(ops, start.start, "c1") && onCurve(ops, start.start, "c2")).toBe(true);
    must(ops.sketch.dimension({ entities: ["c1"], type: "diameter", value: 24 }, meta(ops, "grow circle a")));
    const st = pos(ops, start.start);
    const c2 = pos(ops, "c2.center"), r2 = (view(ops).curves.find((c) => c.id === "c2") as { r: number }).r;
    expect(Math.hypot(st[0], st[1])).toBeCloseTo(12, 5);
    expect(Math.hypot(st[0] - c2[0], st[1] - c2[1])).toBeCloseTo(r2, 5); // still on circle b, whatever it became
    expect(st[1]).toBeGreaterThan(0);
  });

  // Value: protects=sketch.point at a crossing is held on both lines, and slides with them; fails_when=the point stays
  // where the lines crossed before; why_new=the reference is new; seam=sketch.point's snap branch; no_claim=arcs.
  it("places a point at the crossing of two lines that follows them (a_point_at_a_curve_crossing_is_held_on_both)", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 20]], infer: false }, meta(ops, "line a")));
    must(ops.sketch.line({ points: [[0, 20], [20, 0]], infer: false, connect: false }, meta(ops, "line b")));
    const r = must(ops.sketch.point({ point: "x:l1+l2:10.2,9.8" }, meta(ops, "the crossing")));
    const p = r.created!.points[0]!;
    expect(near(pos(ops, p), [10, 10], 1e-9)).toBe(true);
    expect(onCurve(ops, p, "l1") && onCurve(ops, p, "l2")).toBe(true);
    // Move one line's end: the point stays on both lines at their new crossing.
    must(ops.sketch.constraintFix({ entity: "l2" }, meta(ops, "hold line b")));
    must(ops.sketch.drag({ entity: "l1.end", to: [20, 10] }, meta(ops, "lower line a's end")));
    expect(near(pos(ops, "l1.end"), [20, 10], 1e-6)).toBe(true);
    expect(near(pos(ops, p), [40 / 3, 20 / 3], 1e-6)).toBe(true);
  });

  // Value: protects=a malformed or impossible reference is a typed refusal and changes nothing; fails_when=one of
  // upstream's hostile forms lands or throws; why_new=the reference is new; seam=parseCrossing, placeCrossing.
  it("refuses hostile references (drawing_at_a_curve_crossing_refuses_hostile_arguments)", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]], infer: false }, meta(ops, "a")));
    must(ops.sketch.line({ points: [[0, 10], [10, 10]], infer: false, connect: false }, meta(ops, "b")));
    const rev = ops.getState().revision;
    for (const bad of ["x:", "x:l1:1,1", "x:l1+l1:5,0", "x:l1+l2:nan,0", "x:l1+l2:1,2,3", "x:missing+also:0,0", "x:l1+l2:5,5", `x:${"z".repeat(200)}+l2:0,0`]) {
      const r = ops.sketch.line({ points: [bad, [1, 1]] }, meta(ops, `hostile ${bad.slice(0, 20)}`));
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(["BadParams", "SketchRefused", "EvaluationFailed"]).toContain(r.error.code);
      refused(ops.sketch.point({ point: bad }, meta(ops, "hostile point")), r.ok ? "BadParams" : r.error.code);
    }
    expect(ops.getState().revision).toBe(rev);
  });

  // Value: protects=the step records the crossing point and its holds, so a replay after an earlier amend keeps the ids
  // and the point stays on both curves; fails_when=the amend renumbers or drops the point; why_new=a new reference the
  // step records (§10 amend and replay); seam=SketchDecision; no_claim=a crossing that the amend removes.
  it("keeps the crossing point when an earlier step is amended, and replays fresh", () => {
    const ops = open();
    const a = must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "circle a")));
    must(ops.sketch.circleCenter({ center: [10, 0], radius: 10 }, meta(ops, "circle b")));
    const r = must(ops.sketch.point({ point: "x:c1+c2:5,8" }, meta(ops, "the upper crossing")));
    const p = r.created!.points[0]!;
    must(ops.amend(a.feature, { center: [0, 0], radius: 12 }, meta(ops, "a larger circle a")));
    // Nothing sizes the circles, so the solve may resize them; the point stays on both.
    const st = pos(ops, p);
    const radius = (id: string) => (view(ops).curves.find((c) => c.id === id) as { r: number }).r;
    const c2 = pos(ops, "c2.center");
    expect(Math.hypot(st[0], st[1])).toBeCloseTo(radius("c1"), 5);
    expect(Math.hypot(st[0] - c2[0], st[1] - c2[1])).toBeCloseTo(radius("c2"), 5);
    expect(onCurve(ops, p, "c1") && onCurve(ops, p, "c2")).toBe(true);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    const again = fresh.sketches().at(-1)!.points.find((x) => x.id === p)!.pos;
    expect(near(again, st, 1e-6)).toBe(true);
  });
});

describe("sketch.constraint.polygon", () => {
  const lengths = (ops: PilotCadOps, ids: readonly string[]) =>
    ids.map((id) => {
      const l = view(ops).curves.find((c) => c.id === id) as { start: string; end: string };
      const a = pos(ops, l.start), b = pos(ops, l.end);
      return Math.hypot(b[0] - a[0], b[1] - a[1]);
    });

  // Value: protects=a rough quadrilateral becomes regular: equal sides, every corner on one construction circle;
  // fails_when=a side differs, a corner is off the circle, or the circle is not construction; why_new=the command is
  // new; seam=constrainPolygon; no_claim=which way the solve turns the square (upstream does not pin it either).
  it("makes a rough quadrilateral regular (curvature_polygon_arc_length_linear_diameter, the polygon part)", () => {
    const ops = open();
    const q = must(ops.sketch.line({ points: [[100, 0], [111, 1], [110, 9], [99, 10]], closed: true }, meta(ops, "a rough quadrilateral")));
    const lines = q.created!.curves;
    const r = must(ops.sketch.constraintPolygon({ lines: [...lines] }, meta(ops, "make it regular")));
    const ls = lengths(ops, lines);
    for (const x of ls) expect(x).toBeCloseTo(ls[0]!, 6);
    const circle = view(ops).curves.find((c) => c.type === "circle")! as { id: string; center: string; r: number; construction: boolean };
    expect(circle.construction).toBe(true);
    expect(r.created!.curves).toEqual([circle.id]);
    const c = pos(ops, circle.center);
    for (const id of lines) {
      const l = view(ops).curves.find((x) => x.id === id) as { start: string };
      const p = pos(ops, l.start);
      expect(Math.hypot(p[0] - c[0], p[1] - c[1])).toBeCloseTo(circle.r, 6);
    }
    // A square: the diagonal is side × √2.
    expect(2 * circle.r).toBeCloseTo(ls[0]! * Math.SQRT2, 6);
  });

  // Value: protects=lines tied by coincident constraints (NuoCAD's connect) count one corner per tie, and a triangle
  // of separately drawn lines becomes equilateral; fails_when=tied ends count twice (refused as open) or every tied
  // end goes on the circle (redundant); why_new=NuoCAD ties ends where upstream shares a point; seam=coincidentGroups.
  it("takes lines joined by ties, one hold per corner", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]], infer: false, connect: false }, meta(ops, "side 1")));
    must(ops.sketch.line({ points: ["l1.end", [6, 9]], infer: false }, meta(ops, "side 2")));
    must(ops.sketch.line({ points: ["l2.end", "l1.start"], infer: false }, meta(ops, "side 3")));
    const before = view(ops).constraints.length;
    must(ops.sketch.constraintPolygon({ lines: ["l1", "l2", "l3"] }, meta(ops, "equilateral")));
    expect(view(ops).constraints.length - before).toBe(2 + 3);
    const ls = lengths(ops, ["l1", "l2", "l3"]);
    for (const x of ls) expect(x).toBeCloseTo(ls[0]!, 6);
    expect(must(ops.sketch.inspect({})).redundant).toEqual([]);
  });

  // Value: protects=upstream's refusals (too few or many lines, a non-line, an open chain, a repeat) as typed errors
  // that change nothing; fails_when=one lands; why_new=the command is new; seam=paramsError and constrainPolygon.
  it("refuses what is not a closed chain of lines", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0], [10, 10], [0, 10]], infer: false }, meta(ops, "an open chain")));
    must(ops.sketch.arcThreePoint({ start: [20, 0], end: [30, 0], through: [25, 4] }, meta(ops, "an arc")));
    const rev = ops.getState().revision;
    refused(ops.sketch.constraintPolygon({ lines: ["l1", "l2"] }, meta(ops, "two lines")), "BadParams");
    refused(ops.sketch.constraintPolygon({ lines: ["l1", "l2", "l3"] }, meta(ops, "open")), "BadParams");
    refused(ops.sketch.constraintPolygon({ lines: ["l1", "l2", "a1"] }, meta(ops, "an arc")), "BadParams");
    refused(ops.sketch.constraintPolygon({ lines: ["l1", "l1", "l2"] }, meta(ops, "a repeat")), "BadParams");
    refused(ops.sketch.constraintPolygon({ lines: Array.from({ length: 201 }, () => "l1") }, meta(ops, "too many")), "BadParams");
    refused(ops.sketch.constraintPolygon({ lines: "l1" as unknown as string[] }, meta(ops, "not a list")), "BadParams");
    expect(ops.getState().revision).toBe(rev);
  });

  // Value: protects=the step records its circle and constraints, so an amend of the drawing keeps their ids and the
  // polygon stays regular, and a fresh replay agrees; fails_when=the amend renumbers the circle or drops the holds;
  // why_new=a new step kind (§10 amend and replay); seam=SketchDecision; no_claim=an amend that removes a side.
  it("stays regular when the drawing is amended, and replays fresh", () => {
    const ops = open();
    const q = must(ops.sketch.line({ points: [[0, 0], [12, 1], [11, 9], [-1, 10]], closed: true }, meta(ops, "a rough quadrilateral")));
    must(ops.sketch.constraintPolygon({ lines: [...q.created!.curves] }, meta(ops, "regular")));
    const ids = view(ops).constraints.map((c) => c.id);
    must(ops.amend(q.feature, { points: [[0, 0], [20, 2], [19, 18], [-2, 19]], closed: true }, meta(ops, "a larger outline")));
    expect(view(ops).constraints.map((c) => c.id)).toEqual(ids);
    const ls = lengths(ops, q.created!.curves);
    for (const x of ls) expect(x).toBeCloseTo(ls[0]!, 6);
    expect(ls[0]!).toBeGreaterThan(15);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.sketches().at(-1)!.points).toEqual(view(ops).points);
  });
});

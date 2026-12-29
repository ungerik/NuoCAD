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
  // branch; no_claim=the UI's crossing snap that sends it (snap.ts crossingNear, tests/ui-sketch-collisions.test.ts).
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

  // Generated by the /ship coverage audit (the merge of #21 splines and ellipses moved crossings to shape.ts).
  // Value: protects=a crossing of a line and an ellipse places a point held on both that follows the ellipse's radius;
  // a crossing with a spline is a typed refusal; fails_when=the crossing search skips ellipses ("do not meet"), or the
  // point stays where the old ellipse was; why_new=the tests above cross lines and circles only; seam=none;
  // no_claim=a tilted ellipse, or an ellipse crossing another free curve (shape.ts's own tests).
  it("places a point where a line crosses an ellipse and keeps it there as the ellipse changes", () => {
    const ops = open();
    must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.line({ points: [[-20, 2], [20, 2]], infer: false, connect: false }, meta(ops, "a level line through it")));
    must(ops.sketch.constraintFix({ entities: ["e1", "l1"] }, meta(ops, "hold both")));
    const p = must(ops.sketch.point({ point: "x:l1+e1:9,2" }, meta(ops, "the right crossing"))).created!.points[0]!;
    // (x/10)² + (2/4)² = 1: x = 10·√0.75 on the right.
    expect(near(pos(ops, p), [10 * Math.sqrt(0.75), 2], 1e-6)).toBe(true);
    expect(onCurve(ops, p, "l1") && onCurve(ops, p, "e1")).toBe(true);
    must(ops.sketch.dimension({ entities: ["e1"], type: "radius", value: 3 }, meta(ops, "a narrower ellipse")));
    // (x/10)² + (2/3)² = 1 now.
    expect(near(pos(ops, p), [10 * Math.sqrt(1 - 4 / 9), 2], 1e-6)).toBe(true);
    // A spline's curve takes no point-on-curve (spline.ts splineRefusal), so its crossing is refused, not placed loose.
    must(ops.sketch.splineControlPoint({ points: [[-5, -10], [0, 20], [5, -10]] }, meta(ops, "a spline across the line")));
    const rev = ops.getState().revision;
    expect(refused(ops.sketch.point({ point: "x:l1+s1:0,2" }, meta(ops, "a spline crossing")), "BadParams").what).toContain("spline");
    expect(ops.getState().revision).toBe(rev);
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

  // Value: protects=only one closed loop of lines is made regular; fails_when=a triangle with a line hanging off a corner
  // (as many corners as lines) lands and collapses the drawing (the /ship adversarial finding); why_new=the refusals above
  // have fewer corners than lines or more; seam=constrainPolygon's chain check.
  it("refuses lines that are not one loop, though they have as many corners as lines", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0], [5, 8]], closed: true }, meta(ops, "a triangle")));
    must(ops.sketch.line({ points: [[10, 0], [20, 3]], infer: true }, meta(ops, "a line off its corner")));
    const rev = ops.getState().revision;
    expect(refused(ops.sketch.constraintPolygon({ lines: ["l1", "l2", "l3", "l4"] }, meta(ops, "triangle and tail")), "BadParams").what).toContain("closed chain");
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

describe("Concentric with a circle or arc and a point (#10487)", () => {
  // Value: protects=the centre goes to the point, either pick order, circle or arc, the origin or a fixed point, the
  // radius kept, one step; fails_when=the point moves instead, the radius changes, or a two-point pair lands;
  // why_new=the wider input is new; seam=concentricPoint; no_claim=a projected model vertex (package 4).
  it("centres a circle or arc on a point in either order (concentric_centres_a_circle_or_arc_on_a_point_in_either_order)", () => {
    for (const arc of [false, true]) {
      for (const origin of [false, true]) {
        for (const reverse of [false, true]) {
          const ops = open();
          const made = arc
            ? must(ops.sketch.arcCenterPoint({ center: [20, 10], start: [25, 10], end: [20, 15] }, meta(ops, "an arc")))
            : must(ops.sketch.circleCenter({ center: [20, 10], radius: 5 }, meta(ops, "a circle")));
          const curve = made.created!.curves[0]!;
          let point = "origin", expected: [number, number] = [0, 0];
          if (!origin) {
            point = must(ops.sketch.point({ point: [-7, 4] }, meta(ops, "a target"))).created!.points[0]!;
            must(ops.sketch.constraintFix({ entity: point }, meta(ops, "hold it")));
            expected = [-7, 4];
          }
          const rev = ops.getState().revision;
          must(ops.sketch.constraintConcentric(reverse ? { a: point, b: curve } : { a: curve, b: point }, meta(ops, "centre it")));
          expect(ops.getState().revision).toBe(rev + 1);
          const what = `arc=${arc} origin=${origin} reverse=${reverse}`;
          expect(near(pos(ops, `${curve}.center`), expected), what).toBe(true);
          const c = view(ops).curves.find((x) => x.id === curve)!;
          const r = c.type === "circle" ? c.r : Math.hypot(...([0, 1].map((i) => pos(ops, `${curve}.start`)[i]! - pos(ops, `${curve}.center`)[i]!) as [number, number]));
          expect(r, what).toBeCloseTo(5, 6);
          expect(view(ops).constraints.at(-1)!.kind.kind, what).toBe("coincident");
        }
      }
    }
  });

  // Value: protects=pairs that are not one round curve and one point stay refused and change nothing;
  // fails_when=one lands; why_new=the widened operand check; seam=concentricPoint and curveRef.
  // Extended by the /ship coverage audit: an ellipse and a point stay refused as upstream's c_concentric (circle or arc
  // only); fails_when=concentricPoint takes any curve with a centre again and the ellipse's centre lands on the point.
  it("refuses other pairs without changing the sketch (concentric_rejects_invalid_point_pairs_without_changing_the_sketch)", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [20, 10], radius: 5 }, meta(ops, "circle")));
    must(ops.sketch.line({ points: [[10, 10], [20, 20]], connect: false }, meta(ops, "line")));
    must(ops.sketch.ellipse({ center: [40, 40], major: [50, 40], minor_radius: 4, axes: false }, meta(ops, "ellipse")));
    const rev = ops.getState().revision;
    for (const [a, b] of [["l1", "origin"], ["origin", "l1"], ["origin", "c1.center"], ["c1", "c1.center"], ["c1", "missing"], ["e1", "origin"], ["origin", "e1"]] as const) {
      const r = ops.sketch.constraintConcentric({ a, b }, meta(ops, `${a} ${b}`));
      expect(r.ok, `${a}, ${b}`).toBe(false);
    }
    expect(ops.getState().revision).toBe(rev);
  });
});

describe("Tangent from a line's or arc's end point (#12092, #13356)", () => {
  const lineAndCircle = () => {
    const ops = open();
    must(ops.sketch.line({ points: [[5, 3], [45, 3]] }, meta(ops, "a line")));
    must(ops.sketch.circleCenter({ center: [20, 18], radius: 5 }, meta(ops, "a circle")));
    return ops;
  };
  const circleOf = (ops: PilotCadOps) => JSON.stringify([pos(ops, "c1.center"), (view(ops).curves.find((c) => c.id === "c1") as { r: number }).r]);

  // Value: protects=the end goes onto the circle and the line turns tangent there about its far end, in one step, the
  // circle unmoved, in either pick order; fails_when=the circle moves or resizes, the far end moves, or only one of the
  // two constraints lands; why_new=the wider input is new; seam=tangentAtEnd's far-end hold; no_claim=arcs as the
  // round curve (the same branch).
  it("puts a line's end on the circle and makes it tangent there (tangent_at_a_lines_end_puts_the_end_on_the_circle)", () => {
    for (const [a, b] of [["c1", "l1.end"], ["l1.end", "c1"]] as const) {
      const ops = lineAndCircle();
      const circle = circleOf(ops);
      const rev = ops.getState().revision;
      const r = must(ops.sketch.constraintTangent({ a, b }, meta(ops, "tangent at the end")));
      expect(r.created!.constraints.length, `${a}, ${b}`).toBe(2);
      expect(ops.getState().revision).toBe(rev + 1);
      const s = pos(ops, "l1.start"), e = pos(ops, "l1.end"), c = pos(ops, "c1.center");
      expect(Math.hypot(e[0] - c[0], e[1] - c[1])).toBeCloseTo(5, 6);
      const line = Math.abs((e[0] - s[0]) * (c[1] - s[1]) - (e[1] - s[1]) * (c[0] - s[0])) / Math.hypot(e[0] - s[0], e[1] - s[1]);
      expect(line).toBeCloseTo(5, 6);
      expect(circleOf(ops), `${a}, ${b}: the circle moved`).toBe(circle);
      expect(near(s, [5, 3], 1e-9), `${a}, ${b}: the far end moved`).toBe(true);
    }
    // A point that ends no curve names no curve to be tangent: the refusal says what to pick.
    const ops = lineAndCircle();
    expect(refused(ops.sketch.constraintTangent({ a: "l1", b: "c1.center" }, meta(ops, "a centre")), "BadParams").what).toContain("end");
  });

  // Value: protects=at a joint (the end already tied to the arc's end) only the tangent is added and the joint holds;
  // with the end and the arc the line stays, with two ends the first pick stays; fails_when=a second coincidence is
  // added, the joint opens, or the wrong curve moves; why_new=the wider input; seam=alreadyHeld and the joint holds.
  it("adds only the tangent at a joint (tangent_at_a_joint_adds_only_the_tangent)", () => {
    for (const [a, b, stays] of [["l1.end", "a1", "l1"], ["a1", "l1.end", "l1"], ["l1.end", "a1.start", "l1"], ["a1.start", "l1.end", "a1"]] as const) {
      const ops = open();
      must(ops.sketch.line({ points: [[2, 3], [12, 3]] }, meta(ops, "a line")));
      must(ops.sketch.arcCenterPoint({ center: [16, 9], start: [12, 3], sweep: 90 }, meta(ops, "an arc from its end, tied there")));
      const joints = view(ops).constraints.length;
      const ids = stays === "l1" ? ["l1.start", "l1.end"] : ["a1.center", "a1.start", "a1.end"];
      const kept = ids.map((id) => pos(ops, id));
      const r = must(ops.sketch.constraintTangent({ a, b }, meta(ops, "tangent at the joint")));
      const what = `${a}, ${b}`;
      expect(ids.every((id, i) => near(pos(ops, id), kept[i]!, 1e-9)), `${what}: ${stays} moved`).toBe(true);
      expect(r.created!.constraints.length, what).toBe(1);
      expect(view(ops).constraints.length, what).toBe(joints + 1);
      const p = pos(ops, "l1.start"), q = pos(ops, "l1.end"), c = pos(ops, "a1.center"), st = pos(ops, "a1.start");
      expect(near(q, st, 1e-6), `${what}: the joint came apart`).toBe(true);
      const radius = Math.hypot(st[0] - c[0], st[1] - c[1]);
      expect(Math.abs((q[0] - p[0]) * (c[1] - p[1]) - (q[1] - p[1]) * (c[0] - p[0])) / Math.hypot(q[0] - p[0], q[1] - p[1]), what).toBeCloseTo(radius, 6);
    }
  });

  // Value: protects=what already holds moves nothing; with both curves fixed the tangent adds no rank and is kept and
  // reported redundant; fails_when=something moves, or the fixed case is refused; why_new=#13356; seam=replay's
  // redundancy check on the step's primary constraint; no_claim=if_redundant: "refuse" (not ported for constraints).
  it("is redundant at an end that already holds (tangent_at_an_end_that_already_holds_is_redundant)", () => {
    const touching = (fixed: boolean) => {
      const ops = open();
      must(ops.sketch.line({ points: [[5, 3], [20, 3]] }, meta(ops, "a line")));
      must(ops.sketch.circleCenter({ center: [20, 8], radius: 5 }, meta(ops, "a circle touching its end")));
      if (fixed) must(ops.sketch.constraintFix({ entities: ["l1", "c1"], fixed: true }, meta(ops, "hold both")));
      return ops;
    };
    for (const [a, b] of [["l1.end", "c1"], ["c1", "l1.end"]] as const) {
      let ops = touching(false);
      const before = JSON.stringify(view(ops).points);
      let r = must(ops.sketch.constraintTangent({ a, b }, meta(ops, "tangent")));
      expect(JSON.stringify(view(ops).points), `${a}, ${b}: something moved`).toBe(before);
      expect(r.evaluation.sketch!.redundant, `${a}, ${b}: free, so not redundant`).not.toContain(r.created!.constraints.at(-1));
      ops = touching(true);
      r = must(ops.sketch.constraintTangent({ a, b }, meta(ops, "tangent")));
      expect(r.created!.constraints.length).toBe(2);
      expect(r.evaluation.sketch!.redundant.length, `${a}, ${b}`).toBeGreaterThan(0);
    }
  });

  // Generated by the /ship coverage audit (the merge of #21 splines and ellipses: endedBy takes lines and arcs only,
  // alreadyHeld reads a spline's ends through curveEnds, endOnCurve leaves an ellipse to the solver's tangent_le).
  // Value: protects=a line's end goes onto an ellipse and turns tangent there, the ellipse and the far end unmoved; an
  // arc's end tied to a control point spline's end adds only the tangent; a spline's own end is no operand, an untied
  // end on a spline a typed refusal; fails_when=the joint with the spline is not seen (a point-on-spline is refused),
  // the ellipse moves, or the touch is not tangent; why_new=the tests above use circles and arcs only; seam=none;
  // no_claim=a tilted ellipse, or a fit point spline (refused by spline.ts before this branch).
  it("takes an ellipse as the curve and a spline at a joint, and refuses a spline's end", () => {
    for (const [a, b] of [["l1.start", "e1"], ["e1", "l1.start"]] as const) {
      const ops = open();
      must(ops.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
      must(ops.sketch.line({ points: [[11, 1], [20, 10]], infer: false, connect: false }, meta(ops, "a line near it")));
      const ellipse = JSON.stringify([pos(ops, "e1.center"), pos(ops, "e1.major"), (view(ops).curves.find((c) => c.id === "e1") as { r: number }).r]);
      const r = must(ops.sketch.constraintTangent({ a, b }, meta(ops, "tangent at the line's start")));
      const what = `${a}, ${b}`;
      expect(r.created!.constraints.length, what).toBe(2);
      expect(JSON.stringify([pos(ops, "e1.center"), pos(ops, "e1.major"), (view(ops).curves.find((c) => c.id === "e1") as { r: number }).r]), `${what}: the ellipse moved`).toBe(ellipse);
      expect(near(pos(ops, "l1.end"), [20, 10], 1e-9), `${what}: the far end moved`).toBe(true);
      const [x, y] = pos(ops, "l1.start"), e = pos(ops, "l1.end");
      expect((x / 10) ** 2 + (y / 4) ** 2, `${what}: the end is off the ellipse`).toBeCloseTo(1, 6);
      // Tangent there: the line runs square to the ellipse's normal (x/a², y/b²), to within the solver's convergence on
      // tangent_le (the cosine reads about 5e-6).
      const [nx, ny] = [x / 100, y / 16], [dx, dy] = [e[0] - x, e[1] - y];
      expect((nx * dx + ny * dy) / (Math.hypot(nx, ny) * Math.hypot(dx, dy)), what).toBeCloseTo(0, 4);
    }
    const ops = open();
    must(ops.sketch.splineControlPoint({ points: [[0, 0], [5, 5], [10, 0]] }, meta(ops, "a control point spline")));
    must(ops.sketch.arcCenterPoint({ center: [15, 0], start: [10, 0], end: [15, 5] }, meta(ops, "an arc from its end, tied there")));
    const rev = ops.getState().revision;
    // The spline's own end ends no line or arc: the refusal says what to pick.
    expect(refused(ops.sketch.constraintTangent({ a: "s1.end", b: "a1" }, meta(ops, "the spline's end")), "BadParams").what).toContain("not the end of one curve");
    expect(ops.getState().revision).toBe(rev);
    const r = must(ops.sketch.constraintTangent({ a: "a1.start", b: "s1" }, meta(ops, "tangent at the joint")));
    expect(r.created!.constraints.length).toBe(1);
    expect(view(ops).constraints.find((k) => k.id === r.created!.constraints[0])!.kind).toMatchObject({ kind: "tangent", a: "a1", b: "s1" });
    // A spline's points are listed by id (s1.start, s1.p1, s1.end): pos() reads a curve's named roles only.
    const splinePoint = (id: string) => view(ops).points.find((q) => q.id === id)!.pos;
    const joint = pos(ops, "a1.start"), c = pos(ops, "a1.center"), leg = splinePoint("s1.p1");
    expect(near(joint, splinePoint("s1.end"), 1e-6), "the joint came apart").toBe(true);
    // The spline's end leg runs along the arc's tangent there: square to the arc's radius.
    const rad = [joint[0] - c[0], joint[1] - c[1]], dl = [leg[0] - joint[0], leg[1] - joint[1]];
    expect((rad[0]! * dl[0]! + rad[1]! * dl[1]!) / (Math.hypot(rad[0]!, rad[1]!) * Math.hypot(dl[0]!, dl[1]!))).toBeCloseTo(0, 6);
    // An arc's end not on the spline would need a point held on the spline's curve, which a spline does not take.
    const apart = open();
    must(apart.sketch.splineControlPoint({ points: [[0, 0], [5, 5], [10, 0]] }, meta(apart, "a control point spline")));
    must(apart.sketch.arcCenterPoint({ center: [16, 0], start: [11, 0], end: [16, 5], connect: false }, meta(apart, "an arc apart from it")));
    const before = apart.getState().revision;
    expect(refused(apart.sketch.constraintTangent({ a: "a1.start", b: "s1" }, meta(apart, "tangent from the arc's end")), "BadParams").what).toContain("spline");
    expect(apart.getState().revision).toBe(before);
  });
});

describe("Coincident with a line's middle, {midpoint: line} (#10311)", () => {
  const lineMid = (ops: PilotCadOps, id: string): [number, number] => {
    const l = view(ops).curves.find((c) => c.id === id) as { start: string; end: string };
    const a = pos(ops, l.start), b = pos(ops, l.end);
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  };

  // Value: protects=the middle goes onto the other line or onto the point, first or second pick, through a point tied
  // there by a Midpoint constraint, in one step; fails_when=the refusal of a non-string operand stays, or the middle does
  // not move there; why_new=the wider input; seam=the coincident case's middle(); no_claim=the context menu.
  it("takes a line's middle either way round (coincident_takes_a_line_midpoint_either_way_round)", () => {
    for (const other of ["l2", "target"] as const) {
      for (const reverse of [false, true]) {
        const ops = open();
        must(ops.sketch.line({ points: [[10, 10], [30, 20]], infer: false, connect: false }, meta(ops, "l1")));
        must(ops.sketch.line({ points: [[0, 40], [60, 40]], infer: false, connect: false }, meta(ops, "l2")));
        const target = must(ops.sketch.point({ point: [24, 50] }, meta(ops, "target"))).created!.points[0]!;
        must(ops.sketch.constraintFix({ entities: ["l2", target], fixed: true }, meta(ops, "hold them")));
        const o = other === "l2" ? "l2" : target;
        const middle = { midpoint: "l1" };
        const rev = ops.getState().revision;
        const r = must(ops.sketch.constraintCoincident(reverse ? { a: o, b: middle } : { a: middle, b: o }, meta(ops, "the middle there")));
        const what = `${other} ${reverse}`;
        expect(r.created!.points.length, what).toBe(1);
        expect(ops.getState().revision).toBe(rev + 1);
        const mid = lineMid(ops, "l1");
        if (other === "l2") expect(mid[1], what).toBeCloseTo(40, 6);
        else expect(near(mid, [24, 50]), what).toBe(true);
        expect(view(ops).constraints.some((c) => c.kind.kind === "midpoint")).toBe(true);
      }
    }
  });

  // Value: protects=a middle Coincident cannot take is refused and changes nothing; fails_when=one lands; why_new=the
  // wider input; seam=middle() and the same-point check.
  it("refuses a middle it cannot take (coincident_refuses_a_midpoint_it_cannot_take_atomically)", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 10], [30, 20]], infer: false, connect: false }, meta(ops, "l1")));
    must(ops.sketch.circleCenter({ center: [40, 50], radius: 3 }, meta(ops, "c1")));
    const tied = must(ops.sketch.point({ point: "mid:l1" }, meta(ops, "a point at the middle"))).created!.points[0]!;
    const rev = ops.getState().revision;
    for (const [a, b] of [[{ midpoint: "c1" }, "origin"], [{ midpoint: "missing" }, "origin"], [{ midpoint: "l1" }, { midpoint: "l1" }], [{ midpoint: "l1" }, tied], [{ midpoint: "l1", x: 1 }, "origin"], [{ midpoint: 3 }, "origin"]] as const) {
      const r = ops.sketch.constraintCoincident({ a, b } as never, meta(ops, "refused"));
      expect(r.ok, JSON.stringify([a, b])).toBe(false);
    }
    expect(ops.getState().revision).toBe(rev);
  });
});

describe("dimensions to a circle's edge and an arc's length (#4064, #1803, #754)", () => {
  /** A circle of radius `r` at `centre`, its diameter dimensioned, its centre fixed when `fixed`; its id. */
  const circle = (ops: PilotCadOps, centre: [number, number], r: number, fixed: boolean): string => {
    const id = must(ops.sketch.circleCenter({ center: centre, radius: r }, meta(ops, "a circle"))).created!.curves[0]!;
    if (fixed) must(ops.sketch.constraintFix({ entity: `${id}.center` }, meta(ops, "hold its centre")));
    must(ops.sketch.dimension({ entities: [id], type: "diameter", value: 2 * r }, meta(ops, "size it")));
    return id;
  };
  const circleAndPoint = (at: [number, number]) => {
    const ops = open();
    circle(ops, [20, 15], 5, true);
    const pt = must(ops.sketch.point({ point: at }, meta(ops, "a point"))).created!.points[0]!;
    must(ops.sketch.constraintHorizontalVertical({ points: ["c1.center", pt], mode: "horizontal" }, meta(ops, "level with the centre")));
    return { ops, pt };
  };
  const twoCircles = (ra: number, x: number, rb: number) => {
    const ops = open();
    circle(ops, [10, 10], ra, true);
    circle(ops, [10 + x, 10], rb, false);
    must(ops.sketch.constraintHorizontalVertical({ points: ["c1.center", "c2.center"], mode: "horizontal" }, meta(ops, "level")));
    return ops;
  };
  const value = (r: { created?: { constraints: readonly string[]; dimensions: readonly string[] } }, ops: PilotCadOps) => {
    const c = view(ops).constraints.find((k) => k.id === (r.created!.dimensions.at(-1) ?? r.created!.constraints.at(-1)))!;
    return { kind: c.kind.kind, value: (c.kind as { value: number }).value };
  };

  // Value: protects=a point and a circle measure to its edge and drive that gap, either order; an amend of the value
  // moves the point; fails_when=the centre distance is measured, or the point lands on the wrong side; why_new=#4064 is
  // new; seam=edgeDimension and the solver's p2cdistance.
  it("measures a point to the edge (a_point_and_a_circle_dimension_to_its_edge)", () => {
    let { ops, pt } = circleAndPoint([32, 15]);
    const r = must(ops.sketch.dimension({ entities: [pt, "c1"] }, meta(ops, "the gap")));
    expect(value(r, ops)).toEqual({ kind: "point_circle_distance", value: 7 });
    must(ops.amend(r.feature, { entities: [pt, "c1"], value: 3 }, meta(ops, "a gap of 3")));
    expect(near(pos(ops, pt), [28, 15], 1e-7)).toBe(true);
    ({ ops, pt } = circleAndPoint([32, 15]));
    must(ops.sketch.dimension({ entities: ["c1", pt], value: 4 }, meta(ops, "a gap of 4")));
    expect(near(pos(ops, pt), [29, 15], 1e-7)).toBe(true);
  });

  // Value: protects=a point inside measures how far within the edge it lies and stays inside; fails_when=it jumps
  // outside; why_new=#4064; seam=the inside flag.
  it("measures a point inside how far within the edge (a_point_inside_the_circle_dimensions_how_far_within_the_edge_it_lies)", () => {
    const { ops, pt } = circleAndPoint([22, 15]);
    const r = must(ops.sketch.dimension({ entities: [pt, "c1"] }, meta(ops, "how far inside")));
    expect(value(r, ops)).toEqual({ kind: "point_circle_distance", value: 3 });
    must(ops.amend(r.feature, { entities: [pt, "c1"], value: 1 }, meta(ops, "1 within")));
    expect(near(pos(ops, pt), [24, 15], 1e-7)).toBe(true);
  });

  // Value: protects=the circle's own centre is refused with upstream's hint; why_new=#4064; seam=edgeDimension.
  it("refuses the circle's own centre (the_circles_own_centre_is_refused)", () => {
    const { ops } = circleAndPoint([32, 15]);
    for (const entities of [["c1.center", "c1"], ["c1", "c1.center"]]) {
      expect(refused(ops.sketch.dimension({ entities }, meta(ops, "the centre")), "BadParams").what).toContain("own centre");
    }
  });

  // Value: protects=two circles measure the gap between their edges, how far they overlap, the narrowest gap when
  // nested, each kept through a value change; fails_when=crossing circles jump apart or nested ones escape;
  // why_new=#4064; seam=the circles field and the solver's c2cdistance's sign.
  it("measures two circles' gap, overlap and narrowest gap (two_circles_…, crossing_and_nested_circles_…)", () => {
    let ops = twoCircles(5, 20, 3);
    let r = must(ops.sketch.dimension({ entities: ["c1", "c2"] }, meta(ops, "the gap")));
    expect(value(r, ops)).toEqual({ kind: "circle_distance", value: 12 });
    must(ops.amend(r.feature, { entities: ["c1", "c2"], value: 4 }, meta(ops, "4 apart")));
    expect(near(pos(ops, "c2.center"), [22, 10], 1e-7)).toBe(true);
    ops = twoCircles(5, 6, 3);
    r = must(ops.sketch.dimension({ entities: ["c2", "c1"] }, meta(ops, "the overlap")));
    expect(value(r, ops)).toEqual({ kind: "circle_distance", value: 2 });
    must(ops.amend(r.feature, { entities: ["c2", "c1"], value: 1 }, meta(ops, "overlap 1")));
    expect(near(pos(ops, "c2.center"), [17, 10], 1e-7)).toBe(true);
    ops = twoCircles(10, 4, 3);
    r = must(ops.sketch.dimension({ entities: ["c1", "c2"] }, meta(ops, "the narrowest gap")));
    expect(value(r, ops)).toEqual({ kind: "circle_distance", value: 3 });
    must(ops.amend(r.feature, { entities: ["c1", "c2"], value: 1 }, meta(ops, "1 at the narrowest")));
    expect(near(pos(ops, "c2.center"), [16, 10], 1e-7)).toBe(true);
  });

  // Value: protects=a line and a circle measure from the line to the edge, and a cutting line how far the edge reaches
  // past it (#1803, refused before); fails_when=the centre distance is measured or the cut flips to a gap; why_new=the
  // refusal is lifted; seam=the solver's c2ldistance's sign.
  it("measures a line to the edge, and how far past a cutting line", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[-20, 0], [20, 0]] }, meta(ops, "a rail")));
    must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "hold it")));
    circle(ops, [0, 10], 5, false);
    must(ops.sketch.constraintHorizontalVertical({ points: ["origin", "c1.center"], mode: "vertical" }, meta(ops, "above the origin")));
    const r = must(ops.sketch.dimension({ entities: ["l1", "c1"], value: 3 }, meta(ops, "a gap of 3")));
    expect(value(r, ops)).toEqual({ kind: "line_circle_distance", value: 3 });
    expect(near(pos(ops, "c1.center"), [0, 8], 1e-7)).toBe(true);
    must(ops.amend(r.feature, { entities: ["l1", "c1"], value: 0 }, meta(ops, "tangent")));
    expect(near(pos(ops, "c1.center"), [0, 5], 1e-7)).toBe(true);
    const cut = open();
    must(cut.sketch.line({ points: [[-20, 0], [20, 0]] }, meta(cut, "a rail")));
    must(cut.sketch.constraintFix({ entity: "l1" }, meta(cut, "hold it")));
    circle(cut, [0, 2], 5, false);
    must(cut.sketch.constraintHorizontalVertical({ points: ["origin", "c1.center"], mode: "vertical" }, meta(cut, "above the origin")));
    const rc = must(cut.sketch.dimension({ entities: ["c1", "l1"], value: 1 }, meta(cut, "reaching 1 past")));
    expect(view(cut).constraints.find((k) => k.id === (rc.created!.dimensions.at(-1) ?? rc.created!.constraints.at(-1)))!.kind).toMatchObject({ kind: "line_circle_distance", inside: true });
    expect(near(pos(cut, "c1.center"), [0, 4], 1e-7)).toBe(true);
  });

  // Value: protects=an arc and one of its end points (or type arc_length on the arc) measure its length, and a value
  // drives it; fails_when=the end point's distance to the edge (0) is measured instead; why_new=#754 is new;
  // seam=edgeDimension's arc-end rule and the solver's arc_length.
  it("measures an arc's length from one of its end points, or with type arc_length", () => {
    const ops = open();
    const a = must(ops.sketch.arcCenterPoint({ center: [0, 50], start: [10, 50], end: [0, 60] }, meta(ops, "a quarter arc"))).created!.curves[0]!;
    const r = must(ops.sketch.dimension({ entities: [a, `${a}.end`] }, meta(ops, "its length")));
    expect(value(r, ops).kind).toBe("arc_length");
    expect(value(r, ops).value).toBeCloseTo(5 * Math.PI, 9);
    must(ops.amend(r.feature, { entities: [a, `${a}.end`], value: 20 }, meta(ops, "20 long")));
    const c = pos(ops, `${a}.center`), s = pos(ops, `${a}.start`), e = pos(ops, `${a}.end`);
    const rad = Math.hypot(s[0] - c[0], s[1] - c[1]);
    let sweep = Math.atan2(e[1] - c[1], e[0] - c[0]) - Math.atan2(s[1] - c[1], s[0] - c[0]);
    while (sweep <= 0) sweep += 2 * Math.PI;
    expect(rad * sweep).toBeCloseTo(20, 6);
    const o = open();
    const b = must(o.sketch.arcCenterPoint({ center: [0, 0], start: [4, 0], end: [0, 4] }, meta(o, "an arc"))).created!.curves[0]!;
    const rb = must(o.sketch.dimension({ entities: [b], type: "arc_length" }, meta(o, "its length")));
    expect(value(rb, o).value).toBeCloseTo(2 * Math.PI, 9);
    must(o.sketch.line({ points: [[10, 10], [20, 10]] }, meta(o, "a line")));
    refused(o.sketch.dimension({ entities: ["l1"], type: "arc_length" }, meta(o, "a line's arc length")), "BadParams");
  });

  // Value: protects=Trim and Break release an arc's length dimension from the piece that keeps the arc's id, as upstream's
  // release_extent drops ArcLength, so the kept piece stays where the cut put it; fails_when=the dimension stays on the
  // shorter piece and the solve stretches it back to the old length, moving and resizing the arc while the step reports ok
  // (the /ship pass-4 Red Team finding); why_new=arc_length is new on this branch and no test cut a dimensioned arc;
  // seam=none (sketch.trim and sketch.break through PilotCadOps); no_claim=which piece keeps the id.
  it("drops an arc's length dimension when Trim or Break cuts the arc", () => {
    for (const cut of ["trim", "break"] as const) {
      const ops = open();
      must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [-10, 0] }, meta(ops, "a half circle")));
      must(ops.sketch.line({ points: [[0, -20], [0, 20]], infer: false, connect: false }, meta(ops, "a line through its middle")));
      must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "hold the line")));
      must(ops.sketch.dimension({ entities: ["a1"], type: "arc_length", value: 10 * Math.PI }, meta(ops, "its length")));
      if (cut === "trim") must(ops.sketch.trim({ curve: "a1", at: [-7.07, 7.07] }, meta(ops, "trim the left quarter")));
      else must(ops.sketch.break({ curve: "a1", points: [[0, 10]] }, meta(ops, "break it at the top")));
      expect(view(ops).constraints.filter((k) => k.kind.kind === "arc_length"), cut).toEqual([]);
      // Every arc left keeps radius 10 about the origin, its ends where the cut and the drawing put them.
      for (const c of view(ops).curves.filter((x) => x.type === "arc")) {
        const ctr = pos(ops, `${c.id}.center`), s = pos(ops, `${c.id}.start`), e = pos(ops, `${c.id}.end`);
        expect(near(ctr, [0, 0], 1e-6), `${cut} ${c.id} centre`).toBe(true);
        for (const p of [s, e]) expect(Math.sqrt(p[0] ** 2 + p[1] ** 2), `${cut} ${c.id} radius`).toBeCloseTo(10, 6);
        for (const p of [s, e]) expect([[10, 0], [0, 10], [-10, 0]].some((q) => near(p, q as [number, number], 1e-6)), `${cut} ${c.id} end ${p}`).toBe(true);
      }
    }
  });

  // Value: protects=a slot's two caps dimension centre to centre, the slot's length (upstream #7464), and a new value
  // stretches the slot, while two arcs that are no slot measure between their edges; fails_when=slotCaps stops finding
  // the two tangent sides through NuoCAD's coincident ties, so the caps read as a 20 mm edge gap; why_new=the slot rule
  // of edgeDimension runs in no other test; seam=none (sketch.dimension through PilotCadOps); no_claim=an overall slot.
  it("measures a slot's caps centre to centre (#7464)", () => {
    const ops = open();
    must(ops.sketch.slotCenterToCenter({ p0: [0, 20], p1: [30, 20], width: 10 }, meta(ops, "a slot")));
    const caps = view(ops).curves.filter((c) => c.type === "arc").map((c) => c.id);
    expect(caps).toHaveLength(2);
    const r = must(ops.sketch.dimension({ entities: caps }, meta(ops, "its length")));
    expect(value(r, ops)).toEqual({ kind: "distance", value: 30 });
    expect(view(ops).constraints.find((k) => k.id === r.created!.dimensions[0])!.kind).toMatchObject({ a: `${caps[0]}.center`, b: `${caps[1]}.center` });
    must(ops.amend(r.feature, { entities: caps, value: 40 }, meta(ops, "a longer slot")));
    const a = pos(ops, `${caps[0]}.center`), b = pos(ops, `${caps[1]}.center`);
    expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(40, 6);
    // Two arcs with no sides between them: the gap between their edges.
    const o = open();
    const a1 = must(o.sketch.arcCenterPoint({ center: [0, 0], start: [5, 0], end: [0, 5] }, meta(o, "an arc"))).created!.curves[0]!;
    const a2 = must(o.sketch.arcCenterPoint({ center: [30, 0], start: [35, 0], end: [30, 5], connect: false }, meta(o, "another"))).created!.curves[0]!;
    expect(value(must(o.sketch.dimension({ entities: [a1, a2] }, meta(o, "between them"))), o)).toEqual({ kind: "circle_distance", value: 20 });
  });

  // Value: protects=a reference (driven) dimension to a circle's edge, between edges, from a line to an edge and along an
  // arc follows the geometry when an earlier step is amended; fails_when=measureDimension's new cases read the centre
  // distance, drop the radius, or measure the arc's chord, so the reference shows a stale or wrong value; why_new=every
  // test above drives these kinds, none reads them back as references (refreshDriven → measureDimension, which the
  // canvas's dimension text also uses); seam=none; no_claim=a reference whose point crosses the edge after it lands.
  it("keeps reference dimensions to edges and along arcs measured as the drawing changes", () => {
    const ops = open();
    circle(ops, [20, 15], 5, true);
    const pt = must(ops.sketch.point({ point: [32, 15] }, meta(ops, "a point")));
    const c2 = must(ops.sketch.circleCenter({ center: [40, 15], radius: 3 }, meta(ops, "a second circle")));
    must(ops.sketch.line({ points: [[-20, 0], [60, 0]], infer: false, connect: false }, meta(ops, "a rail")));
    must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "hold the rail")));
    const arc = must(ops.sketch.arcCenterPoint({ center: [0, 50], start: [10, 50], end: [0, 60], connect: false }, meta(ops, "a quarter arc")));
    const ref = (entities: string[], type?: "arc_length") => must(ops.sketch.dimension({ entities, driven: true, ...(type ? { type } : {}) }, meta(ops, "a reference"))).created!.dimensions[0]!;
    const refs = { point: ref([pt.created!.points[0]!, "c1"]), circles: ref(["c1", "c2"]), line: ref(["l1", "c1"]), arc: ref(["a1"], "arc_length") };
    const read = () => Object.fromEntries(Object.entries(refs).map(([k, id]) => [k, (view(ops).constraints.find((c) => c.id === id)!.kind as { value: number }).value]));
    const before = read();
    expect(before["point"]).toBeCloseTo(7, 9);
    expect(before["circles"]).toBeCloseTo(12, 9);
    expect(before["line"]).toBeCloseTo(10, 9);
    expect(before["arc"]).toBeCloseTo(5 * Math.PI, 9);
    must(ops.amend(pt.feature, { point: [40, 15] }, meta(ops, "the point further out")));
    must(ops.amend(c2.feature, { center: [50, 15], radius: 3 }, meta(ops, "the second circle further out")));
    must(ops.amend(arc.feature, { center: [0, 50], start: [10, 50], end: [-10, 50], connect: false }, meta(ops, "a half arc")));
    const after = read();
    expect(after["point"]).toBeCloseTo(15, 6);
    expect(after["circles"]).toBeCloseTo(22, 6);
    expect(after["line"]).toBeCloseTo(10, 6);
    expect(after["arc"]).toBeCloseTo(10 * Math.PI, 6);
  });
});

describe("negative distance dimensions flip to the other side (#17503)", () => {
  // Value: protects=a negative horizontal, vertical or plain distance puts the free point on the other side of its
  // reference at the magnitude, the dimension storing the magnitude; a length or radius stays refused; fails_when=the
  // point stays on its side, the stored value is negative, or a length takes a negative value; why_new=#17503 is new;
  // seam=flipForNegative in the dimension edit; no_claim=the sketch axes as reference (not ported yet).
  it("flips the free point (negative_distance_dimension_flips_to_the_opposite_side)", () => {
    const cases = [
      { type: "horizontal" as const, at: [15, 0] as [number, number], value: -10, want: [-10, 0] as [number, number], kind: "distance_x" },
      { type: "vertical" as const, at: [0, 15] as [number, number], value: -12, want: [0, -12] as [number, number], kind: "distance_y" },
      { type: undefined, at: [15, 0] as [number, number], value: -10, want: [-10, 0] as [number, number], kind: "distance" },
    ];
    for (const c of cases) {
      const ops = open();
      const p = must(ops.sketch.point({ point: c.at }, meta(ops, "a point"))).created!.points[0]!;
      const r = must(ops.sketch.dimension({ entities: ["origin", p], value: c.value, ...(c.type ? { type: c.type } : {}) }, meta(ops, "a negative distance")));
      expect(near(pos(ops, p), c.want, 1e-6), c.kind).toBe(true);
      const k = view(ops).constraints.find((x) => x.id === r.created!.dimensions[0])!.kind as { kind: string; value: number };
      expect([k.kind, k.value], c.kind).toEqual([c.kind, -c.value]);
    }
    // A point and a line: across the line.
    const ops = open();
    must(ops.sketch.line({ points: [[0, -20], [0, 20]] }, meta(ops, "a vertical line")));
    must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "hold it")));
    const p = must(ops.sketch.point({ point: [15, 5] }, meta(ops, "a point"))).created!.points[0]!;
    must(ops.sketch.dimension({ entities: ["l1", p], value: -8 }, meta(ops, "8 across the line")));
    expect(pos(ops, p)[0]).toBeCloseTo(-8, 6);
    // Intrinsic sizes still refuse negative values.
    const o = open();
    must(o.sketch.line({ points: [[0, 0], [10, 5]] }, meta(o, "a line")));
    must(o.sketch.circleCenter({ center: [30, 0], radius: 5 }, meta(o, "a circle")));
    refused(o.sketch.dimension({ entities: ["l1"], value: -10 }, meta(o, "a negative length")), "BadParams");
    refused(o.sketch.dimension({ entities: ["c1"], value: -5 }, meta(o, "a negative radius")), "BadParams");
  });

  // Value: protects=the flip holds when an earlier step is amended and on a fresh replay (the step records it), and an
  // amend of the value works from the side the point is on now, as upstream's value edits do (3f1b48944's
  // parameters_tests): a positive value keeps a flipped point flipped (what the click-to-edit box sends, showing the
  // magnitude), a negative one flips it back; fails_when=a replay places the point on the drawn side again, or a positive
  // edit of a flipped dimension jumps the point back (the /ship review and QA finding); why_new=a new decision field (§10
  // amend and replay); seam=SketchDecision.flip, applyDecision, amendDecision; no_claim=an amend that also changes the
  // entities (decided afresh from the drawing).
  it("keeps the flip on amend and replay, and a value edit flips from the side the point is on", () => {
    const ops = open();
    const made = must(ops.sketch.point({ point: [15, 0] }, meta(ops, "a point")));
    const p = made.created!.points[0]!;
    const r = must(ops.sketch.dimension({ entities: ["origin", p], type: "horizontal", value: -10 }, meta(ops, "flip it")));
    expect(pos(ops, p)[0]).toBeCloseTo(-10, 6);
    must(ops.amend(made.feature, { point: [20, 3] }, meta(ops, "draw the point elsewhere")));
    expect(pos(ops, p)[0]).toBeCloseTo(-10, 6);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.sketches().at(-1)!.points.find((x) => x.id === p)!.pos[0]).toBeCloseTo(-10, 6);
    // -10 typed again turns it over, back to the drawn side: the dimension holds the magnitude, as upstream's parameter
    // does ("10 mm" after the flip), so a negative value always flips from where the point is.
    must(ops.amend(r.feature, { value: -10 }, meta(ops, "-10 again: back to the drawn side")));
    expect(pos(ops, p)[0]).toBeCloseTo(10, 6);
    must(ops.amend(r.feature, { value: 7 }, meta(ops, "a new magnitude: the side stays")));
    expect(pos(ops, p)[0]).toBeCloseTo(7, 6);
    must(ops.amend(r.feature, { value: -4 }, meta(ops, "negative: flips")));
    expect(pos(ops, p)[0]).toBeCloseTo(-4, 6);
    must(ops.amend(r.feature, { value: 6 }, meta(ops, "positive: stays flipped")));
    expect(pos(ops, p)[0]).toBeCloseTo(-6, 6);
    const again = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(again.sketches().at(-1)!.points.find((x) => x.id === p)!.pos[0]).toBeCloseTo(-6, 6);
  });

  // Value: protects=the side a value edit left survives a later amend of another key, which decides the step afresh from
  // its params; fails_when=the params keep the typed sign while the decision keeps the side (a flipped step amended to 6
  // holds +6), so an amend of text_at alone puts the point back on the other side (the /ship pass-2 Red Team finding);
  // why_new=the test above amends only the value; seam=PilotCadOps.amend's recorded params; no_claim=an amend of the
  // entities (a new measurement, decided from the drawing).
  it("keeps the side a value edit left when a later amend changes another key", () => {
    const ops = open();
    const p = must(ops.sketch.point({ point: [15, 0] }, meta(ops, "a point"))).created!.points[0]!;
    const r = must(ops.sketch.dimension({ entities: ["origin", p], type: "horizontal", value: -10 }, meta(ops, "flip it")));
    must(ops.amend(r.feature, { value: 7 }, meta(ops, "a new magnitude: the side stays")));
    must(ops.amend(r.feature, { text_at: [3, 5] }, meta(ops, "move the text")));
    expect(pos(ops, p)[0]).toBeCloseTo(-7, 6);
    must(ops.amend(r.feature, { value: -10 }, meta(ops, "back to the drawn side")));
    must(ops.amend(r.feature, { text_at: [4, 6] }, meta(ops, "move the text again")));
    expect(pos(ops, p)[0]).toBeCloseTo(10, 6);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.sketches().at(-1)!.points.find((x) => x.id === p)!.pos[0]).toBeCloseTo(10, 6);
  });

  // Value: protects=a value amend reads its sign from the side the point is on now whether or not another key changes
  // with it, so an agent sending the value with the text place gets the same side; fails_when=an amend of value and
  // text_at together is decided afresh with the typed sign read against the geometry before the step, landing on the
  // mirror side (the /ship pass-4 adversarial finding); why_new=the tests above send the value alone; seam=PilotCadOps.amend's
  // recorded params; no_claim=an amend of the entities (a new measurement, decided from the drawing).
  it("puts a negative value amend on the same side with or without a text move", () => {
    const x = (withText: boolean, value: number) => {
      const ops = open();
      const p = must(ops.sketch.point({ point: [5, 5] }, meta(ops, "a point"))).created!.points[0]!;
      const r = must(ops.sketch.dimension({ entities: ["origin", p], type: "horizontal", value: -10 }, meta(ops, "flipped: x = -10")));
      must(ops.amend(r.feature, { value, ...(withText ? { text_at: [3, 9] } : {}) }, meta(ops, "a new value")));
      const live = pos(ops, p)[0];
      const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
      return [live, fresh.sketches().at(-1)!.points.find((q) => q.id === p)!.pos[0]];
    };
    for (const v of [-15, 15]) {
      const [alone, aloneReplayed] = x(false, v), [moved, movedReplayed] = x(true, v);
      expect(alone, `${v} alone`).toBeCloseTo(v < 0 ? 15 : -15, 6);
      expect(moved, `${v} with the text`).toBeCloseTo(alone!, 6);
      expect(aloneReplayed).toBeCloseTo(alone!, 6);
      expect(movedReplayed).toBeCloseTo(alone!, 6);
    }
  });

  // Value: protects=an amend that changes what the dimension reads (its type, or an auto reading's text moved so it reads
  // the other way) decides its side from the drawing, as the first placement does, not from the old reading's flip;
  // fails_when=the old horizontal flip is carried onto the new vertical reading, so a positive value lands below the
  // origin and a negative one above (the /ship fix-check finding on the sign fix); why_new=the test above keeps one
  // reading; seam=PilotCadOps.amend's recorded params; no_claim=which side an auto reading picks for a text exactly on
  // the diagonal.
  it("reads a new direction's side from the drawing when the amend changes the reading", () => {
    const y = (amend: Record<string, unknown>) => {
      const ops = open();
      const p = must(ops.sketch.point({ point: [5, 5] }, meta(ops, "a point above the origin"))).created!.points[0]!;
      const r = must(ops.sketch.dimension({ entities: ["origin", p], value: -10, text_at: [2.5, 10] }, meta(ops, "read horizontally, flipped left")));
      expect(pos(ops, p)[0]).toBeCloseTo(-10, 6);
      must(ops.amend(r.feature, amend, meta(ops, "read vertically now")));
      const live = pos(ops, p)[1];
      const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
      expect(fresh.sketches().at(-1)!.points.find((q) => q.id === p)!.pos[1]).toBeCloseTo(live, 6);
      return live;
    };
    expect(y({ value: 15, text_at: [10, 2.5] })).toBeCloseTo(15, 6); // the text moved beside: vertical, positive keeps it above
    expect(y({ value: -15, type: "vertical" })).toBeCloseTo(-15, 6); // vertical, negative flips it below
    expect(y({ value: 15, type: "vertical" })).toBeCloseTo(15, 6);
  });

  // Value: protects=a negative first dimension scales the drawing by its magnitude and then flips, like a positive one
  // scales it, live and on replay; fails_when=the scale factor is taken after the flip (always 1), so only one corner
  // moves (the /ship Red Team finding); why_new=the other flip tests send no scale_sketch; seam=none.
  it("scales the drawing by a negative first dimension's magnitude, then flips", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [50, 20] }, meta(ops, "a 50 by 20 rectangle from the origin")));
    must(ops.sketch.dimension({ entities: ["origin", "l1.end"], type: "horizontal", value: -10, scale_sketch: true }, meta(ops, "first: -10")));
    const w = (o: PilotCadOps) => Math.abs(pos(o, "l1.end")[0] - pos(o, "l1.start")[0]);
    const h = (o: PilotCadOps) => Math.abs(pos(o, "l2.end")[1] - pos(o, "l2.start")[1]);
    expect(pos(ops, "l1.end")[0]).toBeCloseTo(-10, 6);
    expect(w(ops)).toBeCloseTo(10, 6);
    expect(h(ops)).toBeCloseTo(4, 6); // scaled by 10/50 like a +10 would, not left at 20
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.sketches().at(-1)!.points).toEqual(view(ops).points);
  });

  // Value: protects=a negative value with if_redundant: "driven" between two held points becomes a reference as a positive
  // one does, instead of being refused by the flip; fails_when=the flip throws before the redundancy fallback (the /ship
  // Red Team finding), or the reference keeps a flip that moves a point on replay; why_new=no test combined the two;
  // seam=drivenDecision.
  it("places a negative distance between held points as a reference with if_redundant: driven", () => {
    const ops = open();
    const p = must(ops.sketch.point({ point: [15, 0] }, meta(ops, "a point"))).created!.points[0]!;
    must(ops.sketch.constraintFix({ entity: p, fixed: true }, meta(ops, "hold it")));
    const r = must(ops.sketch.dimension({ entities: ["origin", p], type: "horizontal", value: -15, if_redundant: "driven" }, meta(ops, "-15, a reference if held")));
    const c = view(ops).constraints.find((x) => x.id === r.created!.dimensions[0])!;
    expect(c.driven).toBe(true);
    expect(pos(ops, p)).toEqual([15, 0]);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.sketches().at(-1)!.points.find((x) => x.id === p)!.pos).toEqual([15, 0]);
    expect(refused(ops.sketch.dimension({ entities: ["origin", p], type: "horizontal", value: -15 }, meta(ops, "-15, driving")), "BadParams").what).toContain("neither side can move");
  });

  // Value: protects=when the second entity is held, a negative distance moves the first across it instead (plain and
  // vertical), a held point moves the line across it, and with both sides held the edit is refused and changes nothing;
  // fails_when=flipForNegative only ever moves `b` (the held point is moved or the edit is refused), the line stays on
  // the point's side, or the both-held case lands; why_new=the tests above always flip a free second point from the
  // origin, so the `a`, line-shift and both-held branches of flipForNegative run in no test; seam=none (sketch.dimension
  // through PilotCadOps); no_claim=which side the solve would pick without the flip.
  it("moves the side that is free: the first point, or the line, and refuses when both are held", () => {
    for (const c of [
      { type: "distance" as const, p: [15, 0] as [number, number], q: [5, 0] as [number, number], value: -10, want: [-5, 0] as [number, number] },
      { type: "vertical" as const, p: [0, 15] as [number, number], q: [0, 5] as [number, number], value: -12, want: [0, -7] as [number, number] },
    ]) {
      const ops = open();
      const p = must(ops.sketch.point({ point: c.p }, meta(ops, "a free point"))).created!.points[0]!;
      const q = must(ops.sketch.point({ point: c.q }, meta(ops, "a held point"))).created!.points[0]!;
      must(ops.sketch.constraintFix({ entity: q }, meta(ops, "hold it")));
      must(ops.sketch.dimension({ entities: [p, q], type: c.type, value: c.value }, meta(ops, "the free point across the held one")));
      expect(near(pos(ops, p), c.want, 1e-6), c.type).toBe(true);
      expect(near(pos(ops, q), c.q, 1e-12), `${c.type}: the held point moved`).toBe(true);
    }
    // A held point and a free line: the line moves across the point, square to itself.
    const ops = open();
    must(ops.sketch.line({ points: [[0, -20], [0, 20]], infer: false, connect: false }, meta(ops, "a vertical line")));
    const p = must(ops.sketch.point({ point: [15, 5] }, meta(ops, "a point"))).created!.points[0]!;
    must(ops.sketch.constraintFix({ entity: p }, meta(ops, "hold the point")));
    must(ops.sketch.dimension({ entities: ["l1", p], value: -8 }, meta(ops, "the line 8 past the point")));
    expect(near(pos(ops, "l1.start"), [23, -20], 1e-6) && near(pos(ops, "l1.end"), [23, 20], 1e-6)).toBe(true);
    expect(near(pos(ops, p), [15, 5], 1e-12)).toBe(true);
    // Both held: nothing can flip.
    const o = open();
    const h = must(o.sketch.point({ point: [15, 0] }, meta(o, "a point"))).created!.points[0]!;
    must(o.sketch.constraintFix({ entity: h }, meta(o, "hold it")));
    const rev = o.getState().revision;
    expect(refused(o.sketch.dimension({ entities: ["origin", h], value: -10 }, meta(o, "flip a held point")), "BadParams").what).toContain("neither side can move");
    expect(o.getState().revision).toBe(rev);
  });

  // Value: protects=a point tied to a held one by a coincident constraint counts as held when a negative distance picks
  // the side to move (NuoCAD ties drawn ends to the origin where upstream shares the point); fails_when=flipForNegative
  // moves the tied end, the solve pulls it back and the line it measures to rotates instead of moving across (the /ship
  // adversarial finding); why_new=the tests above hold points with Fix only; seam=flipForNegative's movable check.
  it("treats a point tied to the origin as held, and moves the free side", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[5, -10], [5, 10]], infer: false, connect: false }, meta(ops, "a vertical line")));
    must(ops.sketch.line({ points: [[0, 0], [-3, 3]], infer: true }, meta(ops, "a line from the origin")));
    expect(view(ops).constraints.some((c) => c.kind.kind === "coincident")).toBe(true);
    must(ops.sketch.dimension({ entities: ["l1", "l2.start"], value: -5 }, meta(ops, "the vertical line 5 past the origin")));
    expect(near(pos(ops, "l2.start"), [0, 0], 1e-9)).toBe(true);
    expect(near(pos(ops, "l1.start"), [-5, -10], 1e-6) && near(pos(ops, "l1.end"), [-5, 10], 1e-6), `${pos(ops, "l1.start")} ${pos(ops, "l1.end")}`).toBe(true);
    // A free point measured to a line end tied to the origin moves across it, straight through.
    const o = open();
    must(o.sketch.line({ points: [[0, 0], [0, 10]], infer: true }, meta(o, "a line up from the origin")));
    const p = must(o.sketch.point({ point: [10, 5] }, meta(o, "a point"))).created!.points[0]!;
    must(o.sketch.dimension({ entities: ["l1.start", p], value: -10 }, meta(o, "10 the other way")));
    const want: [number, number] = [-10 * 10 / Math.sqrt(125), -10 * 5 / Math.sqrt(125)];
    expect(near(pos(o, p), want, 1e-6), `${pos(o, p)}`).toBe(true);
    expect(near(pos(o, "l1.start"), [0, 0], 1e-9)).toBe(true);
  });
});

describe("first-dimension scaling moves dimension texts too", () => {
  // Value: protects=a text placed before the first length dimension scales about the same pivot as the drawing, so it
  // keeps its place relative to what it measures (upstream scaled_for_first_dimension), live and on replay;
  // fails_when=the text stays where it was while the drawing doubles; why_new=the TODOS.md gap at 22aa00d0;
  // seam=scaledForFirstDimension's textAt and applyDecision.
  it("scales an angle's text about the drawing's middle", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[10, 10], [30, 10], [10, 20]], connect: false }, meta(ops, "two lines from a corner")));
    must(ops.sketch.dimension({ entities: ["l1", "l2"], type: "angle", text_at: [26, 14] }, meta(ops, "their angle, text placed")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 40, scale_sketch: true }, meta(ops, "first length: double it")));
    // The drawing's box is (10..30, 10..20): its middle (20, 15) stays; the text at (26, 14) goes to (32, 13).
    const angle = view(ops).constraints.find((c) => c.kind.kind === "angle")!;
    expect(near(angle.textAt!, [32, 13], 1e-9)).toBe(true);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(near(fresh.sketches().at(-1)!.constraints.find((c) => c.kind.kind === "angle")!.textAt!, [32, 13], 1e-9)).toBe(true);
  });
});

describe("clockwise arcs keep <id>.start where the drawing started", () => {
  const rolePos = (ops: PilotCadOps, ref: string) => pos(ops, ref);

  // Value: protects=a clockwise three-point arc's `a1.start` names the point the user started at, and `a1.end` the
  // end, also when a later step names them (a dimension); fails_when=`a1.start` resolves to the point minted under that
  // id at the other end; why_new=TODOS.md P2 "Name a clockwise three-point arc's own points by role"; seam=the three-point
  // arc's addArcReversed; no_claim=logs recorded before, which replay their recorded ids.
  it("names a clockwise three-point arc's ends by the order they were drawn", () => {
    const ops = open();
    const r = must(ops.sketch.arcThreePoint({ start: [0, 0], end: [10, 0], through: [5, 5] }, meta(ops, "clockwise over the top")));
    const a = r.created!.curves[0]!;
    const arc = view(ops).curves.find((c) => c.id === a) as { reversed: boolean };
    expect(arc.reversed).toBe(true);
    const ids = ops.sketches().at(-1)!.points.map((p) => p.id);
    expect(ids).toContain(`${a}.start`);
    expect(near(view(ops).points.find((p) => p.id === `${a}.start`)!.pos, [0, 0])).toBe(true);
    // Resolved through a later step: the length dimension from the origin to `a1.start` measures 0 (it is the origin's
    // place), to `a1.end` 10.
    const d = must(ops.sketch.dimension({ entities: ["origin", `${a}.end`], type: "horizontal" }, meta(ops, "to the end")));
    const k = view(ops).constraints.find((c) => c.id === d.created!.dimensions[0])!.kind as { value: number };
    expect(k.value).toBeCloseTo(10, 9);
    expect(near(rolePos(ops, `${a}.start`), [0, 0])).toBe(true);
  });

  // Value: protects=a centre-point arc with clockwise: true runs clockwise from start to end, stored reversed with
  // `<id>.start` at the start and the end projected onto the start's circle (upstream #6645); clockwise with sweep is
  // refused; fails_when=the arc runs counter-clockwise, or the start moves; why_new=the key was refused before;
  // seam=the centre-point arc's clockwise branch.
  it("draws a centre-point arc clockwise with clockwise: true (#6645)", () => {
    const ops = open();
    const r = must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, 5], clockwise: true }, meta(ops, "the long way round")));
    const a = r.created!.curves[0]!;
    const arc = view(ops).curves.find((c) => c.id === a) as { reversed: boolean };
    expect(arc.reversed).toBe(true);
    expect(near(rolePos(ops, `${a}.start`), [10, 0])).toBe(true);
    expect(near(rolePos(ops, `${a}.end`), [0, 10])).toBe(true);
    expect(view(ops).points.find((p) => p.id === `${a}.start`)!.pos).toEqual([10, 0]);
    // Clockwise from (10, 0) to (0, 10): three quarters of the circle, through (0, -10).
    const ops2 = open();
    must(ops2.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, 5], clockwise: true }, meta(ops2, "clockwise")));
    must(ops2.sketch.dimension({ entities: ["a1"], type: "arc_length" }, meta(ops2, "its length")));
    const len = (view(ops2).constraints.at(-1)!.kind as { value: number }).value;
    expect(len).toBeCloseTo(10 * 1.5 * Math.PI, 9);
    const o = open();
    refused(o.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], sweep: -90, clockwise: true }, meta(o, "both")), "BadParams");
    refused(o.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, 5], clockwise: "yes" as unknown as boolean }, meta(o, "not a flag")), "BadParams");
  });
});

describe("Symmetry moves what can move (#1796, #4030)", () => {
  // Value: protects=a free symmetry line between two fixed lines is centred between them, keeping its length, the
  // fixed lines' ends paired by mirror image though they run opposite ways; fails_when=it is refused as neither entity
  // moving, or the line turns or stretches; why_new=52e496d0 #1796; seam=the symmetry holds and replay's fallback solve.
  it("centres a line between two fixed lines (symmetry_pairs_the_ends_of_fixed_lines_drawn_the_opposite_way)", () => {
    const ops = open();
    const left = must(ops.sketch.line({ points: [[0, 0], [0, 20]] }, meta(ops, "left"))).created!.curves[0]!;
    const right = must(ops.sketch.line({ points: [[10, 20], [10, 0]], connect: false }, meta(ops, "right, drawn down"))).created!.curves[0]!;
    const mid = must(ops.sketch.line({ points: [[3, 2], [3, 18]], construction: true, connect: false }, meta(ops, "a construction line between"))).created!.curves[0]!;
    must(ops.sketch.constraintFix({ entities: [left, right] }, meta(ops, "hold both sides")));
    must(ops.sketch.constraintSymmetry({ a: left, b: right, line: mid }, meta(ops, "centre the line")));
    for (const end of [`${mid}.start`, `${mid}.end`]) expect(pos(ops, end)[0], end).toBeCloseTo(5, 7);
    expect(pos(ops, `${mid}.end`)[1] - pos(ops, `${mid}.start`)[1]).toBeCloseTo(16, 7);
  });

  // Value: protects=free lines mirror end to end by mirror image (a line drawn either way round, a V, lines end to end
  // along the axis); fails_when=b flips or crosses; why_new=the pairing #1796 relies on; seam=symmetry()'s crossed test.
  it("pairs ends by their mirror images (symmetry_pairs_ends_by_their_mirror_images)", () => {
    const cases: [[number, number][], [number, number][], [number, number][], [number, number][]][] = [
      [[[0, 0], [0, 20]], [[10, 21], [10, 1]], [[5, -5], [5, 30]], [[10, 20], [10, 0]]],
      [[[0, 0], [4, 10]], [[10, 1], [6, 9]], [[5, -5], [5, 30]], [[10, 0], [6, 10]]],
      [[[0, 0], [10, 0]], [[29, 1], [21, -1]], [[15, -5], [15, 5]], [[30, 0], [20, 0]]],
    ];
    for (const [a, b, axis, want] of cases) {
      const ops = open();
      const la = must(ops.sketch.line({ points: a, connect: false }, meta(ops, "a"))).created!.curves[0]!;
      const lb = must(ops.sketch.line({ points: b, connect: false }, meta(ops, "b"))).created!.curves[0]!;
      const m = must(ops.sketch.line({ points: axis, construction: true, connect: false }, meta(ops, "the axis"))).created!.curves[0]!;
      must(ops.sketch.constraintFix({ entities: [la, m] }, meta(ops, "hold a and the axis")));
      must(ops.sketch.constraintSymmetry({ a: la, b: lb, line: m }, meta(ops, "mirror")));
      expect(near(pos(ops, `${lb}.start`), want[0]!, 1e-6), JSON.stringify(b)).toBe(true);
      expect(near(pos(ops, `${lb}.end`), want[1]!, 1e-6), JSON.stringify(b)).toBe(true);
    }
  });

  // Value: protects=a rectangle whose width is dimensioned slides sideways onto the axis, keeping its 42 mm width;
  // fails_when=it is refused because neither side moves alone; why_new=a5f9ff45 #4030; seam=replay's plain solve after
  // the held tries; no_claim=the sketch's own y axis as the line (a fixed line on it stands in; sketch-axes.test.ts takes the axis).
  it("slides a dimensioned rectangle onto the axis (symmetry_slides_a_rectangle_whose_width_is_dimensioned)", () => {
    const ops = open();
    const r = must(ops.sketch.rectangleTwoPoint({ p0: [-19, -16], p1: [23, 10], construction: true }, meta(ops, "a rectangle")));
    const sides = r.created!.curves;
    must(ops.sketch.dimension({ entities: [sides[0]!], value: 42 }, meta(ops, "its width")));
    const axis = must(ops.sketch.line({ points: [[0, -40], [0, 40]], construction: true, connect: false }, meta(ops, "an axis on y"))).created!.curves[0]!;
    must(ops.sketch.constraintFix({ entity: axis }, meta(ops, "hold the axis")));
    must(ops.sketch.constraintSymmetry({ a: sides[3]!, b: sides[1]!, line: axis }, meta(ops, "centre it on the axis")));
    const l = pos(ops, `${sides[3]}.start`), rr = pos(ops, `${sides[1]}.start`);
    expect(rr[0] - l[0]).toBeCloseTo(42, 6);
    expect(l[0]).toBeCloseTo(-21, 6);
    for (const s of [sides[3]!, sides[1]!]) expect(Math.abs(pos(ops, `${s}.end`)[1] - pos(ops, `${s}.start`)[1]), s).toBeCloseTo(26, 3);
  });
});

describe("recorded values are the same in every JavaScript engine", () => {
  // Value: protects=AutoConstrain's arc radius and a point-to-edge dimension of an arc record sqrt-based values, the same
  // in bun (which records sessions) and node (which re-records them in the tests); fails_when=either goes through
  // Math.hypot again, whose last bit differs between engines (for an arc of radius vector (0.5, 0.9) node's hypot reads
  // ...87002 and sqrt ...87), so a recorded session using them fails CI's re-record check (the /ship pass-4 adversarial
  // finding); why_new=the other tests compare to 6 places; seam=none; no_claim=other engines' bits.
  it("records an arc's radius and its edge distance with sqrt, not Math.hypot", () => {
    const r = Math.sqrt(0.5 ** 2 + 0.9 ** 2);
    expect(r).not.toBe(Math.hypot(0.5, 0.9)); // the pair this test relies on differs in this engine
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [0.5, 0.9], end: [-1, 0.3] }, meta(ops, "a small arc")));
    must(ops.sketch.constraintFix({ entity: "a1.center" }, meta(ops, "hold its centre")));
    must(ops.sketch.autoConstrain({}, meta(ops, "constrain it")));
    const radius = view(ops).constraints.find((k) => k.kind.kind === "radius")!.kind as { value: number };
    expect(radius.value).toBe(r);
    const o = open();
    must(o.sketch.arcCenterPoint({ center: [0, 0], start: [0.5, 0.9], end: [-1, 0.3] }, meta(o, "a small arc")));
    const p = must(o.sketch.point({ point: [3, 0] }, meta(o, "a point outside"))).created!.points[0]!;
    const d = must(o.sketch.dimension({ entities: [p, "a1"] }, meta(o, "the point to the edge")));
    const k = view(o).constraints.find((x) => x.id === d.created!.dimensions[0])!.kind as { kind: string; value: number };
    expect(k.kind).toBe("point_circle_distance");
    expect(k.value).toBe(3 - r);
  });
});

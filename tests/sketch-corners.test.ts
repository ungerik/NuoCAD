// Trim at a tangent point, and fillets and chamfers of the corners sketch.fillet and the chamfers took no corner from
// before: lines that share no end, a radius that uses up a whole line, and corners with an arc. Ported from solidcraft's
// crates/engine/src/cmd/sketch_modify.rs (cut_points, meet_lines, fillet_corner, round_corner) at 578451de, against its
// sketch_modify_tests.rs and sketch_corner_tests.rs, called through PilotCadOps as an agent would.

import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/kernel/types.js";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { meetLines, weldCorner } from "../src/sketch/corners.js";
import { addArc, addConstraint, addLineAt, emptySketch, type SketchCurve, type SketchModel } from "../src/sketch/model.js";
import { findProfiles } from "../src/sketch/profiles.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const pos = (ops: PilotCadOps, id: string) => view(ops).points.find((p) => p.id === id)!.pos;
const curve = (ops: PilotCadOps, id: string) => view(ops).curves.find((c) => c.id === id);

describe("sketch.trim at a tangent point", () => {
  // Value: protects=upstream trim_cuts_a_line_at_its_tangent_point_on_a_circle (#5074): lines the solver made tangent to
  // a circle touch it within rounding noise, and each is trimmed back to its tangent point, the belt shape and two
  // parallel lines alike; fails_when=the touch is not a cut (trim deletes the whole line); why_new=TODOS at 2741cd9a
  // (c0da9fe8); seam=solver; no_claim=none.
  it("cuts a line at its tangent point on a circle (#5074)", () => {
    const belt = [[[30, 0], [-8, 12], [-7, 12.5]], [[30, 0], [-8, -12], [-7, -12.5]]] as const;
    const parallel = [[[-20, 11], [20, 11], [-15, 10]], [[-20, -11], [20, -11], [-15, -10]]] as const;
    for (const [name, lines] of [["belt", belt], ["parallel", parallel]] as const) {
      const ops = open();
      must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
      for (const [a, b] of lines) must(ops.sketch.line({ points: [[...a], [...b]], connect: false, infer: false }, meta(ops, "a line")));
      must(ops.sketch.constraintTangent({ a: "l1", b: "c1" }, meta(ops, "l1 tangent")));
      must(ops.sketch.constraintTangent({ a: "l2", b: "c1" }, meta(ops, "l2 tangent")));
      for (const [line, [, , at]] of [["l1", lines[0]], ["l2", lines[1]]] as const) {
        must(ops.sketch.trim({ curve: line, at: [...at] }, meta(ops, `trim ${line} past its tangent point`)));
        expect(curve(ops, line), `${name}: ${line} is trimmed, not deleted`).toBeDefined();
        const c = curve(ops, "c1") as { center: string; r: number };
        const ctr = pos(ops, c.center), l = curve(ops, line) as { start: string; end: string };
        const touches = [l.start, l.end].some((e) => Math.abs(Math.hypot(pos(ops, e)[0] - ctr[0], pos(ops, e)[1] - ctr[1]) - c.r) < 1e-6);
        expect(touches, `${name}: ${line} ends at its tangent point`).toBe(true);
      }
      expect(view(ops).curves, `${name}: the circle and both lines stay`).toHaveLength(3);
    }
  });
});

/** The open sketch's profiles' areas, exactly (profiles.ts), smallest first. */
function areas(ops: PilotCadOps): number[] {
  const v = view(ops);
  const m = { points: v.points.map((p) => ({ ...p, pos: [...p.pos] as Vec2 })), curves: [...v.curves], constraints: [...v.constraints], counters: {} } as unknown as SketchModel;
  return findProfiles(m).profiles.map((p) => p.area).sort((a, b) => a - b);
}
const near = (q: Vec2, x: number, y: number) => Math.hypot(q[0] - x, q[1] - y) < 1e-6;
const lineEnds = (ops: PilotCadOps, id: string): [Vec2, Vec2] => {
  const c = curve(ops, id) as { type: string; start: string; end: string };
  expect(c.type, id).toBe("line");
  return [pos(ops, c.start), pos(ops, c.end)];
};
const arcs = (ops: PilotCadOps) => view(ops).curves.filter((c): c is Extract<SketchCurve, { type: "arc" }> => c.type === "arc");
const radiusOf = (ops: PilotCadOps, a: Extract<SketchCurve, { type: "arc" }>) => Math.hypot(pos(ops, a.start)[0] - pos(ops, a.center)[0], pos(ops, a.start)[1] - pos(ops, a.center)[1]);
const created = (r: OpResult) => r.created?.curves ?? [];
const solvedOk = (ops: PilotCadOps) => view(ops).report.status === "ok";

describe("sketch.fillet and the chamfers of two lines that share no end", () => {
  // Value: protects=upstream a_fillet_or_chamfer_brings_two_separate_lines_to_where_they_meet: lines stopping short of
  // each other, or crossing with a short piece past the corner, are brought to where they meet and rounded or cut there,
  // nothing left past the corner; Undo brings the two lines back; refused for parallel lines, an end held by a third line
  // and a dimensioned length, changing nothing; fails_when=a corner of two separate lines is refused (NuoCAD before this
  // port) or the wrong end moves; why_new=TODOS "Continue the UI port" (1); seam=solver; no_claim=expression-placed ends.
  it("brings two separate lines to where they meet, then rounds or cuts the corner", () => {
    const lines = (ops: PilotCadOps, a: [Vec2, Vec2], b: [Vec2, Vec2]) => [a, b].map((pts) => created(must(ops.sketch.line({ points: pts, connect: false }, meta(ops, "a line"))))[0]!) as [string, string];
    for (const [a, b] of [[[[0, 0], [10, 0]], [[20, 5], [20, 20]]], [[[0, 0], [24, 0]], [[20, -4], [20, 20]]]] as [[Vec2, Vec2], [Vec2, Vec2]][]) {
      const ops = open();
      const [la, lb] = lines(ops, a, b);
      const r = must(ops.sketch.fillet({ a: la, b: lb, radius: 3 }, meta(ops, "round where they meet")));
      expect(solvedOk(ops)).toBe(true);
      const arc = curve(ops, created(r)[0]!) as Extract<SketchCurve, { type: "arc" }>;
      expect(near(pos(ops, arc.center), 17, 3), `${pos(ops, arc.center)}`).toBe(true);
      const [a0, a1] = lineEnds(ops, la), [b0, b1] = lineEnds(ops, lb);
      expect(near(a0, 0, 0) && near(a1, 17, 0), `${la}: ${a0} ${a1}`).toBe(true);
      expect(near(b0, 20, 3) && near(b1, 20, 20), `${lb}: ${b0} ${b1}`).toBe(true);
      expect(view(ops).curves, "the two lines and the arc, nothing left past the corner").toHaveLength(3);
      expect(view(ops).points.some((q) => near(q.pos, 24, 0) || near(q.pos, 20, -4) || near(q.pos, 20, 0))).toBe(false);
    }
    // A chamfer the same way.
    const ops = open();
    const [la, lb] = lines(ops, [[0, 0], [10, 0]], [[20, 5], [20, 20]]);
    must(ops.sketch.chamferEqualDistance({ a: la, b: lb, distance: 4 }, meta(ops, "cut where they meet")));
    expect(solvedOk(ops)).toBe(true);
    expect(near(lineEnds(ops, la)[1], 16, 0) && near(lineEnds(ops, lb)[0], 20, 4)).toBe(true);
    must(ops.undo(meta(ops, "undo")));
    expect(view(ops).curves, "undo brings back the two separate lines").toHaveLength(2);

    // Refused: parallel lines, an end joined to a third line, a dimensioned length.
    const s = open();
    const [pa, pb] = lines(s, [[0, 0], [10, 0]], [[0, 5], [10, 5]]);
    const [ha, hb] = lines(s, [[0, 20], [10, 20]], [[20, 25], [20, 40]]);
    must(s.sketch.line({ points: [`${ha}.end`, [10, 30]], connect: false }, meta(s, "a third line from its end")));
    const [da, db] = lines(s, [[0, 50], [10, 50]], [[20, 55], [20, 70]]);
    must(s.sketch.dimension({ entities: [da], value: 10 }, meta(s, "its length")));
    const before = JSON.stringify(view(s));
    for (const [x, y, why] of [[pa, pb, "parallel"], [ha, hb, "held by other geometry"], [da, db, "length is held"]] as const) {
      expect(refused(s.sketch.fillet({ a: x, b: y, radius: 2 }, meta(s, "a fillet")), "BadParams").what).toContain(why);
    }
    expect(JSON.stringify(view(s)), "refusals change nothing").toBe(before);
  });

  // Value: protects=upstream fillet_of_lines_that_already_meet_needs_no_end_to_move: two lines drawn to one place without
  // a shared point are rounded though their meeting ends are fixed or their lengths dimensioned (nothing moves); what held
  // them stays; fails_when=the held ends refuse the corner, or the merge drops a fix or a length; why_new=the meet_lines
  // port; seam=solver; no_claim=none.
  it("rounds two lines that already meet without moving an end, keeping what held them", () => {
    for (const hold of ["fixed", "length", "both"]) {
      const ops = open();
      const a = created(must(ops.sketch.line({ points: [[0, 0], [40, 0]], connect: false, infer: false }, meta(ops, "a"))))[0]!;
      const b = created(must(ops.sketch.line({ points: [[40, 0], [40, 50]], connect: false, infer: false }, meta(ops, "b"))))[0]!;
      if (hold !== "length") must(ops.sketch.constraintFix({ entities: [`${a}.end`] }, meta(ops, "fix the corner")));
      if (hold !== "fixed") {
        must(ops.sketch.dimension({ entities: [a], type: "length", value: 40 }, meta(ops, "a's length")));
        must(ops.sketch.dimension({ entities: [b], type: "length", value: 50 }, meta(ops, "b's length")));
      }
      must(ops.sketch.fillet({ a, b, radius: 5 }, meta(ops, "round it")));
      const kinds = view(ops).constraints.map((k) => k.kind.kind);
      expect(kinds.filter((k) => k === "length" || k === "distance"), hold).toHaveLength(hold === "fixed" ? 0 : 2);
      expect(kinds.filter((k) => k === "fix"), hold).toHaveLength(hold === "length" ? 0 : 1);
      const [arc] = arcs(ops);
      expect(arcs(ops), hold).toHaveLength(1);
      const ends = [pos(ops, arc!.start), pos(ops, arc!.end)];
      for (const [x, y] of [[35, 0], [40, 5]]) expect(ends.some((e) => near(e, x!, y!)), `${hold}: ${ends}`).toBe(true);
    }
  });

  // Value: protects=upstream fillet_meeting_at_the_origin_keeps_the_origin_shared (#11523): a line brought to meet one
  // ending at the origin keeps the origin as the corner, so a third line ending there still shares it; fails_when=the
  // origin is merged away or a second point is left on it; why_new=the meet_lines port; seam=none; no_claim=none.
  it("keeps the origin as the corner when a line is brought to meet one ending there", () => {
    const ops = open();
    const a = created(must(ops.sketch.line({ points: [[20, 0], [5, 0]], connect: false, infer: false }, meta(ops, "a"))))[0]!;
    const b = created(must(ops.sketch.line({ points: ["origin", [0, 30]], connect: false, infer: false }, meta(ops, "b"))))[0]!;
    const c = created(must(ops.sketch.line({ points: ["origin", [-20, -20]], connect: false, infer: false }, meta(ops, "c"))))[0]!;
    must(ops.sketch.fillet({ a, b, radius: 2 }, meta(ops, "round it")));
    expect((curve(ops, c) as { start: string }).start, "the third line still starts at the origin").toBe("origin");
    expect(view(ops).points.filter((q) => q.id !== "origin" && Math.hypot(...q.pos) < 1e-9), "no other point sits on the origin").toHaveLength(0);
  });
});

describe("sketch.fillet with a radius that uses up a whole line", () => {
  // Value: protects=upstream fillets_of_half_a_side_meet_and_the_side_goes (#2500): filleting all four corners of a
  // rectangle with half its short side takes the short sides away, the arcs meeting; a square becomes a disc; in one call
  // the arcs keep one radius and equal constraints; a radius past the line's length is still refused; fails_when=the second
  // corner of a side is refused (NuoCAD before this port) or leaves a stub; why_new=TODOS "Continue the UI port" (1);
  // seam=solver; no_claim=none.
  it("takes a side away when two fillets use all of it", () => {
    for (const [w, h, area] of [[20, 10, 100 + Math.PI * 25], [10, 10, Math.PI * 25]] as const) {
      const ops = open();
      const l = created(must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [w, h] }, meta(ops, "a rectangle"))));
      for (let k = 0; k < 4; k++) must(ops.sketch.fillet({ a: l[k]!, b: l[(k + 1) % 4]!, radius: 5 }, meta(ops, `corner ${k}`)));
      expect(solvedOk(ops), `${w} x ${h}`).toBe(true);
      const drawn = view(ops).curves.filter((c) => !c.construction);
      expect([drawn.filter((c) => c.type === "line").length, arcs(ops).length], `${w} x ${h}`).toEqual([w > h ? 2 : 0, 4]);
      const a = areas(ops);
      expect(a, `${w} x ${h}`).toHaveLength(1);
      expectClose(a[0]!, area, 1e-6);
    }
    // All four corners in one call.
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "a rectangle")));
    const f = must(ops.sketch.fillet({ points: ["l1.start", "l1.end", "l2.end", "l3.end"], radius: 5 }, meta(ops, "all four")));
    expect(created(f).filter((id) => id.startsWith("a"))).toHaveLength(4);
    expect(solvedOk(ops)).toBe(true);
    const a = areas(ops);
    expect(a).toHaveLength(1);
    expectClose(a[0]!, 100 + Math.PI * 25, 1e-6);
    expect(view(ops).constraints.filter((k) => k.kind.kind === "equal").length, "the arcs stay equal to the first").toBeGreaterThanOrEqual(3);
    // A radius past the line's length is still refused.
    const s = open();
    const r = created(must(s.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(s, "a rectangle"))));
    must(s.sketch.fillet({ a: r[0]!, b: r[1]!, radius: 5 }, meta(s, "one corner")));
    refused(s.sketch.fillet({ a: r[1]!, b: r[2]!, radius: 5.1 }, meta(s, "too large")), "BadParams");
  });
});

describe("sketch.fillet with a radius that uses up a line it cannot continue from", () => {
  // Value: protects=a radius that uses up a whole line takes the line away only where the curve beyond it leaves along
  // that line's direction (the arc ends tangent to it there); else it is refused as too large, as before #2500 and
  // without moving anything; fails_when=the arc is held tangent to a curve that turns away there (an L's last side swung
  // round, a right triangle left unsolvable); why_new=/ship review round 2 (adversarial, blocking); seam=none;
  // no_claim=the curve beyond being an arc (the rectangle cases cover it).
  it("refuses a radius that uses up a line whose next curve turns away", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 20], [0, 0], [10, 0], [10, 5]], infer: false }, meta(ops, "an L with a short leg")));
    const before = JSON.stringify(view(ops));
    expect(refused(ops.sketch.fillet({ point: "l1.end", radius: 10 }, meta(ops, "round the corner with the bottom's length")), "BadParams").what).toContain("too large");
    expect(JSON.stringify(view(ops))).toBe(before);

    // The same L drawn in two calls: its last side starts on a point of its own, held by a coincident constraint.
    const two = open();
    must(two.sketch.line({ points: [[0, 20], [0, 0], [10, 0]], infer: false }, meta(two, "an L")));
    must(two.sketch.line({ points: [[10, 0], [10, 5]], infer: false }, meta(two, "its short leg, drawn on")));
    const kept = JSON.stringify(view(two));
    refused(two.sketch.fillet({ point: "l1.end", radius: 10 }, meta(two, "round the corner with the bottom's length")), "BadParams");
    expect(JSON.stringify(view(two))).toBe(kept);

    const tri = open();
    const t = created(must(tri.sketch.line({ points: [[0, 0], [10, 0], [0, 10]], closed: true, infer: false }, meta(tri, "a right triangle"))));
    const status = view(tri).report.status;
    refused(tri.sketch.fillet({ a: t[2]!, b: t[0]!, radius: 10 }, meta(tri, "a radius the legs' length")), "BadParams");
    expect(view(tri).report.status).toBe(status);
  });
});

describe("sketch.fillet of a corner with an arc", () => {
  // Value: protects=upstream fillet_a_line_and_an_arc: a line into a quarter arc meeting at a sharp corner is rounded by
  // an arc of the radius tangent to the line and outside the arc's circle; fails_when=a corner with an arc is refused
  // (NuoCAD before this port) or the round sits on the wrong side; why_new=TODOS "Continue the UI port" (1);
  // seam=solver; no_claim=none.
  it("rounds where a line meets an arc", () => {
    const ops = open();
    const l = created(must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a line"))))[0]!;
    must(ops.sketch.arcCenterPoint({ center: [30, 0], start: `${l}.end`, end: [30, -10] }, meta(ops, "a quarter arc")));
    const f = must(ops.sketch.fillet({ point: `${l}.end`, radius: 2 }, meta(ops, "round the corner")));
    const arc = curve(ops, created(f).find((id) => id.startsWith("a"))!) as Extract<SketchCurve, { type: "arc" }>;
    expectClose(radiusOf(ops, arc), 2, 1e-7);
    const c = pos(ops, arc.center);
    expect(Math.abs(Math.abs(c[1]) - 2), `${c}`).toBeLessThan(1e-6);
    expect(Math.abs(Math.hypot(c[0] - 30, c[1]) - 12), `${c}`).toBeLessThan(1e-6);
  });

  // Value: protects=upstream fillet_a_line_and_an_arc_drawn_to_meet_at_a_point (#1208) and
  // fillet_coincident_line_and_arc_selection_order: a line and an arc whose ends are two points held by a coincident
  // constraint are rounded by point and by naming the curves either way round, the fillet tangent to the line and outside
  // the R10 arc, both cut back to it, no coincident pair left at the old corner; with either end fixed the sharp corner
  // stays a virtual corner where it was, and Undo restores the sketch; fails_when=the corner is not welded first (refused)
  // or the fixed corner moves; why_new=the round_corner and weld_corner ports; seam=solver; no_claim=none.
  it("rounds a line and an arc drawn to meet at a point, by point or by the curves in either order", () => {
    const want: Vec2 = [50 - Math.sqrt(160), 3];
    for (const how of [{ point: "l1.end" }, { a: "l1", b: "a1" }, { a: "a1", b: "l1" }]) {
      for (const held of [null, "l1.end", "a1.end"]) {
        const ops = open();
        must(ops.sketch.line({ points: [[0, 0], [40, 0]] }, meta(ops, "a line")));
        must(ops.sketch.arcCenterPoint({ center: [50, 0], start: [60, 0], end: [40, 0] }, meta(ops, "a half arc")));
        if (held) must(ops.sketch.constraintFix({ entity: held }, meta(ops, "fix the corner")));
        const before = JSON.stringify(view(ops).curves);
        const f = must(ops.sketch.fillet({ ...how, radius: 3 }, meta(ops, "round the corner")));
        const name = `${JSON.stringify(how)} held ${held}`;
        const arc = curve(ops, created(f).find((id) => id.startsWith("a"))!) as Extract<SketchCurve, { type: "arc" }>;
        expectClose(radiusOf(ops, arc), 3, 1e-7);
        expect(near(pos(ops, arc.center), ...want), `${name}: ${pos(ops, arc.center)}`).toBe(true);
        expect(near(lineEnds(ops, "l1")[1], want[0], 0), name).toBe(true);
        const onArc: Vec2 = [50 + (want[0] - 50) * (10 / 13), want[1] * (10 / 13)];
        const a1 = curve(ops, "a1") as Extract<SketchCurve, { type: "arc" }>;
        expect([a1.start, a1.end].some((q) => near(pos(ops, q), ...onArc)), name).toBe(true);
        expect(solvedOk(ops), name).toBe(true);
        if (held) {
          const fixed = view(ops).constraints.find((k) => k.kind.kind === "fix")!;
          const p = (fixed.kind as { point: string }).point;
          expect(near(pos(ops, p), 40, 0), `${name}: the fixed corner stays`).toBe(true);
          must(ops.undo(meta(ops, "undo")));
          expect(JSON.stringify(view(ops).curves), name).toBe(before);
        } else {
          // No coincident pair is left at the old corner, only the line's start on the origin.
          const coincident = view(ops).constraints.filter((k) => k.kind.kind === "coincident").map((k) => k.kind as { a: string; b: string });
          expect(coincident.length === 1 && [coincident[0]!.a, coincident[0]!.b].includes("origin"), `${name}: ${JSON.stringify(coincident)}`).toBe(true);
        }
      }
    }
  });

  // Value: protects=round_corner's two-arc case: a sharp notch where two R10 arcs centred at (±6, 0) meet at (0, 8) is
  // rounded by an R2 arc outside both circles, centred at (0, √108) and touching them at (±1, 5√3), by point and by the
  // curves; fails_when=a corner of two arcs is refused (only line-and-arc handled) or an inner offset circle is picked
  // (the round lands inside an arc); why_new=only line-and-arc corners were rounded in tests; seam=solver; no_claim=an
  // upstream oracle (none at 578451de: the values are the geometry's own).
  it("rounds where two arcs meet", () => {
    for (const how of [{ point: "a1.end" }, { a: "a2", b: "a1" }]) {
      const ops = open();
      must(ops.sketch.arcCenterPoint({ center: [6, 0], start: [16, 0], end: [0, 8] }, meta(ops, "the right arc, up to the notch")));
      must(ops.sketch.arcCenterPoint({ center: [-6, 0], start: "a1.end", end: [-16, 0] }, meta(ops, "the left arc, from the notch")));
      const f = must(ops.sketch.fillet({ ...how, radius: 2 }, meta(ops, "round the notch")));
      const name = JSON.stringify(how);
      expect(solvedOk(ops), name).toBe(true);
      const arc = curve(ops, created(f).find((id) => id.startsWith("a"))!) as Extract<SketchCurve, { type: "arc" }>;
      expectClose(radiusOf(ops, arc), 2, 1e-7);
      expect(near(pos(ops, arc.center), 0, Math.sqrt(108)), `${name}: ${pos(ops, arc.center)}`).toBe(true);
      const ends = [pos(ops, arc.start), pos(ops, arc.end)];
      for (const x of [-1, 1]) expect(ends.some((e) => near(e, x, 5 * Math.sqrt(3))), `${name}: ${ends}`).toBe(true);
      for (const [id, c] of [["a1", [6, 0]], ["a2", [-6, 0]]] as const) {
        const a = curve(ops, id) as Extract<SketchCurve, { type: "arc" }>;
        expect(near(pos(ops, a.center), c[0], c[1]), `${name}: ${id} keeps its centre`).toBe(true);
        expect([a.start, a.end].some((q) => near(pos(ops, q), c[0] > 0 ? 1 : -1, 5 * Math.sqrt(3))), `${name}: ${id} is cut back to the round`).toBe(true);
      }
    }
  });

  // Value: protects=upstream a_fillet_that_would_use_up_an_arc_is_refused and
  // a_fillet_where_a_line_runs_on_smoothly_from_an_arc_is_refused: a round whose tangent point would be the arc's far end,
  // and a line running on along an arc's tangent (off by 1e-7 rad), are refused and change nothing; fails_when=an arc of
  // no length is left; why_new=the round_corner port; seam=none; no_claim=none.
  it("refuses a round that would use up an arc or where a line runs on smoothly", () => {
    const ops = open();
    const through: Vec2 = [15 - 2.5 * Math.SQRT2, 5 - 2.5 * Math.SQRT2];
    const a = created(must(ops.sketch.arcThreePoint({ start: [10, 5], end: [15, 0], through }, meta(ops, "an arc"))))[0]!;
    const l = created(must(ops.sketch.line({ points: [`${a}.end`, [-35, 0]], infer: false }, meta(ops, "a line"))))[0]!;
    const n = view(ops).curves.length;
    expect(refused(ops.sketch.fillet({ a, b: l, radius: 5 }, meta(ops, "too large")), "BadParams").what).toContain("does not fit");
    expect(view(ops).curves).toHaveLength(n);

    const s = open();
    const h = 0.5 * Math.SQRT2;
    const b = created(must(s.sketch.arcThreePoint({ start: [1, 0], end: [0, 1], through: [h, h] }, meta(s, "an arc"))))[0]!;
    const m = created(must(s.sketch.line({ points: [`${b}.end`, [-10, 1.000001]], infer: false }, meta(s, "on along its tangent"))))[0]!;
    const k = view(s).curves.length;
    const why = refused(s.sketch.fillet({ a: b, b: m, radius: 5 }, meta(s, "no corner")), "BadParams").what;
    expect(why.includes("smoothly") || why.includes("does not fit"), why).toBe(true);
    expect(view(s).curves).toHaveLength(k);
  });
});

describe("sketch.fillet and the chamfers: corners from the code review", () => {
  // Value: protects=a fillet of a line–arc corner where a construction line (a diagonal) also ends is rounded between
  // the drawn line and the arc, the construction line left as it was; fails_when=the two lines there are taken as the
  // corner (the visible line rounded into an invisible diagonal, upstream corner() picks them too); why_new=/code-review
  // finding 1 (2026-11-21, reproduced); seam=solver; no_claim=two drawn lines and a drawn arc at one point (still the
  // lines' corner, as upstream).
  it("rounds a line–arc corner, not the construction line ending there too", () => {
    const ops = open();
    const l = created(must(ops.sketch.line({ points: [[-10, 0], [0, 0]], infer: false }, meta(ops, "a line"))))[0]!;
    const a = created(must(ops.sketch.arcCenterPoint({ center: [10, 0], start: `${l}.end`, end: [10, -10] }, meta(ops, "an arc from its end"))))[0]!;
    const d = created(must(ops.sketch.line({ points: [`${l}.end`, [5, 5]], construction: true, infer: false }, meta(ops, "a construction diagonal"))))[0]!;
    const diagonal = JSON.stringify(curve(ops, d));
    const f = must(ops.sketch.fillet({ point: `${l}.end`, radius: 2 }, meta(ops, "round the line–arc corner")));
    const arc = created(f).find((id) => id !== l && id !== a && id !== d && curve(ops, id)?.type === "arc")!;
    const tangents = view(ops).constraints.flatMap((k) => (k.kind.kind === "tangent" && (k.kind.a === arc || k.kind.b === arc) ? [k.kind.a === arc ? k.kind.b : k.kind.a] : []));
    expect(tangents.sort()).toEqual([a, l].sort());
    expect(JSON.stringify(curve(ops, d)), "the construction line is untouched").toBe(diagonal);
  });

  // Upstream a_fillet_rounds_a_corner_standing_a_hair_off_an_edge_that_runs_past_it (#35217), its half with the edge
  // broken at the corner: a square stands on a plate whose top edge lies 5e-6 mm off the square's corner. Both ends there
  // are held by the rest of their shapes, and the corner is one corner all the same.
  it("rounds a corner whose two ends stand a hair apart", () => {
    const ops = open();
    const off = 5e-6;
    const left = created(must(ops.sketch.rectangleCenter({ center: [0, 0], corner: [17, 17] }, meta(ops, "a square"))))[3]!;
    const top = created(must(ops.sketch.rectangleTwoPoint({ p0: [-45, -21], p1: [35, -17 - off] }, meta(ops, "a plate"))))[2]!;
    must(ops.sketch.break({ curve: top, points: [[-17, -17 - off]] }, meta(ops, "the plate's edge broken at the corner")));
    const before = view(ops).points.length;
    must(ops.sketch.fillet({ a: top, b: left, radius: 2 }, meta(ops, "round the corner")));
    expect(solvedOk(ops)).toBe(true);
    const arc = arcs(ops)[0]!, c = pos(ops, arc.center);
    expectClose(radiusOf(ops, arc), 2, 1e-7);
    expect(Math.hypot(c[0] + 15, c[1] + 15), "the arc's centre").toBeLessThan(1e-4);
    // The two ends are one point now, the plate's edge past the corner still ends there, and the arc adds three.
    expect(view(ops).points).toHaveLength(before - 1 + 3);
    const atCorner = (q: Vec2, x: number) => Math.hypot(q[0] - x, q[1] + 17) < 1e-4;
    const kept = view(ops).curves.filter((k) => k.type === "line").map((k) => lineEnds(ops, k.id)).filter((e) => e.some((q) => atCorner(q, -45)) && e.some((q) => atCorner(q, -17)));
    expect(kept, "the plate's edge from the corner to its far corner").toHaveLength(1);
  });

  // The same tolerance as profiles use for touching ends (1e-5 mm): two fixed ends cannot become one, and ends further
  // apart than that are two ends, as before.
  it("leaves ends apart that can't be one point", () => {
    const m = emptySketch();
    const a = addLineAt(m, { pos: [0, 0] }, { pos: [10, 0] }), b = addLineAt(m, { pos: [10, 5e-5] }, { pos: [10, 10] });
    for (const id of [a.end, b.start]) m.points = m.points.map((q) => (q.id === id ? { ...q, fixed: true } : q));
    expect(() => meetLines(m, { a: a.id, b: b.id })).toThrow(/doesn't reach the other line/);
    m.points = m.points.map((q) => (q.id === b.start ? { ...q, pos: [10, 5e-6] } : q));
    expect(() => meetLines(m, { a: a.id, b: b.id })).toThrow(/doesn't reach the other line/);
    m.points = m.points.map((q) => (q.id === a.end ? { ...q, fixed: false } : q));
    meetLines(m, { a: a.id, b: b.id });
    expect(m.points.some((q) => q.id === a.end), "the free end goes, the fixed one stays").toBe(false);
  });

  // Value: protects=two nearly parallel lines whose meeting point lies outside the model range (±1e6 mm per coordinate,
  // which extend and drag keep to) are refused, changing nothing; fails_when=meetLines moves an end kilometres out (up
  // to upstream's 1e7 mm from the origin) and a later DXF export fails on it; why_new=/code-review finding 2; seam=none;
  // no_claim=none.
  it("refuses two lines that meet outside the model range", () => {
    const ops = open();
    const [la, lb] = ([[[0, 0], [10, 0]], [[20, 1], [30, 1 + 2e-6]]] as Vec2[][]).map((pts) => created(must(ops.sketch.line({ points: pts, connect: false, infer: false }, meta(ops, "a line"))))[0]!);
    const before = JSON.stringify(view(ops));
    expect(refused(ops.sketch.fillet({ a: la!, b: lb!, radius: 1 }, meta(ops, "meet 5 km away")), "BadParams").what).toContain("model range");
    expect(JSON.stringify(view(ops))).toBe(before);
  });

  // Value: protects=a fillet that needs all but a sliver (within upstream's 1e-7·(1+len) tolerance, more than 1e-9 mm
  // short) of a line whose next curve turns away is cut as before #2500, leaving the sliver; fails_when=the widened
  // used-up-line tolerance refuses it as too large; why_new=/code-review finding 5; seam=solver; no_claim=none.
  it("leaves a sliver of a line the radius nearly uses up, where the next curve turns away", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 2000], [0, 0], [1000, 0], [1000, 500]], infer: false }, meta(ops, "a long L with a hook")));
    must(ops.sketch.fillet({ point: "l1.end", radius: 999.99995 }, meta(ops, "a radius just short of the bottom's length")));
    const [a, b] = lineEnds(ops, "l2");
    expectClose(Math.hypot(b[0] - a[0], b[1] - a[1]), 5e-5, 1e-6);
  });
});

describe("weldCorner", () => {
  // Value: protects=welding a corner's coincident partner into it says a constraint the merge makes identical once
  // (both ends held on one line), as meetLines does; fails_when=the weld leaves two identical point-on-curve
  // constraints, which the solver reports as redundant; why_new=/code-review finding 7 (one weldPoint for the three
  // welds); seam=none; no_claim=the fix flag (weldPoint copies it, covered by the meetLines case above).
  it("says once a constraint the weld makes identical", () => {
    const m = emptySketch();
    const l = addLineAt(m, { pos: [0, 0] }, { pos: [10, 0] });
    const a = addArc(m, { pos: [20, 0] }, { pos: [10, 0] }, { pos: [20, -10] });
    const wall = addLineAt(m, { pos: [10, -5] }, { pos: [10, 5] });
    addConstraint(m, { kind: "coincident", a: l.end, b: a.start });
    addConstraint(m, { kind: "point_on_curve", point: l.end, curve: wall.id });
    addConstraint(m, { kind: "point_on_curve", point: a.start, curve: wall.id });
    weldCorner(m, { point: l.end });
    expect(m.points.some((q) => q.id === a.start), "the partner point is gone").toBe(false);
    const kinds = m.constraints.map((k) => JSON.stringify(k.kind));
    expect(kinds).toEqual([JSON.stringify({ kind: "point_on_curve", point: l.end, curve: wall.id })]);
  });
});

// Upstream #37297 and #35437: the sketches and the wording of its sketch_modify_tests.rs and sketch_corner_tests.rs.
describe("a refused corner of sketch.fillet and the chamfers says why", () => {
  const cuts = (ops: PilotCadOps) => [
    (corner: object) => ops.sketch.fillet({ ...corner, radius: 2 } as Parameters<typeof ops.sketch.fillet>[0], meta(ops, "round it")),
    (corner: object) => ops.sketch.chamferEqualDistance({ ...corner, distance: 2 } as Parameters<typeof ops.sketch.chamferEqualDistance>[0], meta(ops, "cut it")),
  ];

  it("a_fillet_refusal_names_the_lines_at_the_corner_and_the_hidden_one", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 0], [30, 20]], infer: false }, meta(ops, "a corner on the right")));
    must(ops.sketch.line({ points: ["l1.start", [0, 20]], infer: false }, meta(ops, "the left side")));
    must(ops.sketch.line({ points: ["l1.start", [12, 0]], infer: false }, meta(ops, "a line over the first")));
    const before = ops.getState().revision;
    for (const cut of cuts(ops)) {
      const e = refused(cut({ point: "l1.start" }), "BadParams").what;
      expect(e).toContain("exactly two lines");
      expect(e).toContain("3 lines meet at `l1.start`: `l1`, `l3`, `l4`; `l4` lies on `l1`");
    }
    expect(refused(cuts(ops)[0]!({ points: ["l1.end", "l1.start"] }), "BadParams").what).toContain("3 lines meet at `l1.start`");
    expect(ops.getState().revision).toBe(before);
    must(ops.sketch.delete({ entities: ["l4"] }, meta(ops, "without the hidden line")));
    must(cuts(ops)[0]!({ point: "l1.start" }));

    // Three lines that all show: none is said to lie on another.
    const three = open();
    must(three.sketch.line({ points: [[0, 0], [50, 0], [50, 30]], infer: false }, meta(three, "a corner")));
    must(three.sketch.line({ points: ["l1.end", [80, 0]], infer: false }, meta(three, "straight on")));
    const e = refused(cuts(three)[0]!({ point: "l1.end" }), "BadParams").what;
    expect(e).toContain("3 lines meet at");
    expect(e).not.toContain("lies on");
  });

  it("a_fillet_refusal_names_the_end_that_is_not_tied_to_the_corner", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 0]], infer: false, connect: false }, meta(ops, "one side")));
    must(ops.sketch.line({ points: [[0, 0], [0, 20]], infer: false, connect: false }, meta(ops, "the other, not tied to it")));
    for (const cut of cuts(ops)) {
      const e = refused(cut({ point: "l1.start" }), "BadParams").what;
      expect(e).toContain("only `l1` ends at `l1.start`: `l2` ends at the same place but isn't tied to it (add a Coincident constraint first)");
    }
    // What the refusal says to do rounds the corner.
    must(ops.sketch.constraintCoincident({ a: "l1.start", b: "l2.start" }, meta(ops, "tied")));
    must(cuts(ops)[0]!({ point: "l1.start" }));
  });

  it("a_corner_given_by_a_missing_or_repeated_curve_says_so", () => {
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "a square")));
    const before = ops.getState().revision;
    for (const cut of cuts(ops)) {
      for (const corner of [{ a: "l1", b: "l99" }, { a: "l99", b: "l2" }, { points: [{ a: "l1", b: "l2" }, { a: "l3", b: "l99" }] }]) {
        expect(refused(cut(corner), "BadParams").what).toContain("unknown curve `l99`");
      }
      const e = refused(cut({ a: "l1", b: "l1" }), "BadParams").what;
      expect(e).toContain("two different curves");
      expect(e).not.toContain("parallel");
    }
    expect(ops.getState().revision).toBe(before);
    must(cuts(ops)[0]!({ a: "l1", b: "l2" }));
  });
});

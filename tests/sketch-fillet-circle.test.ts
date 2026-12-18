// Fillet of a whole circle and a line at their crossing, `at` picking the side of the circle kept (upstream cafbfa4851,
// f39ef9d5b1, 6e83f1dac2, f8c263a280 at b01cd9515700), against upstream's fillet_circle_and_radial_line,
// fillet_circle_and_radial_line_keeps_picked_side, fillet_patterned_circle_and_radial_line_round_trips and the three
// refusals in crates/engine/src/cmd/sketch_modify_tests.rs, called through PilotCadOps as an agent would.
//
// The oracle (upstream's comments): a circle of radius 10 about the origin, a line along +x crossing it at (10, 0), a
// fillet of radius 2 outside the circle: its centre C has |C| = 12 and Cy = ±2, so Cx = √140; it touches the circle at
// C·10/12 and the line at (Cx, 0); the contact angle α = asin(2/12). The circle keeps a sweep of 2π − α, the fillet
// sweeps π/2 − α.

import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/kernel/types.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import { replayLog } from "../src/ops/player.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

const X = Math.sqrt(140);
const ALPHA = Math.asin(2 / 12);
const TAU = 2 * Math.PI;

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const pos = (ops: PilotCadOps, id: string): Vec2 => view(ops).points.find((p) => p.id === id)!.pos as Vec2;
type Drawn = { id: string; type: string; start: string; end: string; center: string; r?: number; reversed?: boolean };
const curve = (ops: PilotCadOps, id: string) => view(ops).curves.find((c) => c.id === id) as Drawn | undefined;

/** An arc's centre, radius, start angle in [0, 2π) and anticlockwise sweep, from its points. */
function arcOf(ops: PilotCadOps, id: string): { c: Vec2; r: number; start: number; sweep: number } {
  const a = curve(ops, id)!;
  expect(a.type, id).toBe("arc");
  const c = pos(ops, a.center), s = pos(ops, a.reversed ? a.end : a.start), e = pos(ops, a.reversed ? a.start : a.end);
  const ang = (q: Vec2) => (Math.atan2(q[1] - c[1], q[0] - c[0]) + TAU) % TAU;
  const sweep = (ang(e) - ang(s) + TAU) % TAU;
  return { c, r: Math.hypot(s[0] - c[0], s[1] - c[1]), start: ang(s), sweep: sweep < 1e-12 ? TAU : sweep };
}
const ends = (ops: PilotCadOps, id: string): Vec2[] => [pos(ops, curve(ops, id)!.start), pos(ops, curve(ops, id)!.end)];
const touches = (qs: Vec2[], q: Vec2) => Math.min(...qs.map((p) => Math.hypot(p[0] - q[0], p[1] - q[1])));
const angleGap = (a: number, b: number) => Math.min((a - b + TAU) % TAU, (b - a + TAU) % TAU);

describe("sketch.fillet of a whole circle and a line", () => {
  // Value: protects=upstream fillet_circle_and_radial_line: the circle opens into an arc at the line's one crossing on
  // both curves (x = 10; x = −10 is off the segment), the line loses its piece inside the circle, and the round touches
  // both outside; undo brings the circle back; fails_when=the crossing off the segment is taken, the circle stays whole
  // (refused as before this port), or the round goes inside; why_new=cafbfa4851, 6e83f1dac2; seam=none.
  it("rounds a circle and a radial line at their crossing (upstream fillet_circle_and_radial_line)", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
    must(ops.sketch.line({ points: [[5, 0], [20, 0]] }, meta(ops, "a line from inside it")));
    const f = must(ops.sketch.fillet({ a: "c1", b: "l1", radius: 2 }, meta(ops, "round where they cross")));
    const fillet = f.created!.curves[0]!;
    const arc = arcOf(ops, fillet);
    expectClose(arc.c, [X, 2], 1e-6);
    expectClose(arc.r, 2, 1e-7);
    expect(curve(ops, "c1")!.type).toBe("arc");
    const onCircle: Vec2 = [(X * 10) / 12, 20 / 12], onLine: Vec2 = [X, 0];
    for (const [id, q] of [["c1", onCircle], ["l1", onLine], [fillet, onCircle], [fillet, onLine]] as const) expect(touches(ends(ops, id), q), id).toBeLessThan(1e-6);
    must(ops.undo(meta(ops, "back to the circle")));
    expect(curve(ops, "c1")!.type).toBe("circle");
  });

  // Value: protects=upstream fillet_circle_and_radial_line_keeps_picked_side: `at` on the upper or lower half keeps that
  // side, whichever curve is `a`, for a line from inside the circle and one starting on it; the kept arc starts at α
  // (upper) or 0 (lower) and sweeps 2π − α; fails_when=the side is taken from the curve order or the arc runs the wrong
  // way round; why_new=f39ef9d5b1, f8c263a280; seam=none; no_claim=`end` (not ported: two crossings on the segment).
  it("keeps the side `at` picks, in either curve order (upstream fillet_circle_and_radial_line_keeps_picked_side)", () => {
    for (const sign of [1, -1]) {
      for (const reverse of [false, true]) {
        for (const lineStart of [5, 10]) {
          const label = `at y ${sign * 10}, ${reverse ? "line first" : "circle first"}, line from x ${lineStart}`;
          const ops = open();
          must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
          must(ops.sketch.line({ points: [[lineStart, 0], [20, 0]] }, meta(ops, "a line")));
          const [a, b] = reverse ? ["l1", "c1"] : ["c1", "l1"];
          const f = must(ops.sketch.fillet({ a, b, at: [0, sign * 10], radius: 2 }, meta(ops, "round, keeping the picked side")));
          const fillet = arcOf(ops, f.created!.curves[0]!);
          expectClose(fillet.c, [X, sign * 2], 1e-6);
          expect(Math.abs(fillet.sweep - (Math.PI / 2 - ALPHA)), label).toBeLessThan(1e-6);
          const kept = arcOf(ops, "c1");
          expect(angleGap(kept.start, sign > 0 ? ALPHA : 0), label).toBeLessThan(1e-6);
          expect(Math.abs(kept.sweep - (TAU - ALPHA)), label).toBeLessThan(1e-6);
          must(ops.undo(meta(ops, "back to the circle")));
          expect(curve(ops, "c1")!.type, label).toBe("circle");
          expect(curve(ops, "c1")!.r, label).toBeCloseTo(10, 9);
        }
      }
    }
  });

  // Value: protects=upstream fillet_patterned_circle_and_radial_line_round_trips: a pattern copy opened into an arc
  // loses its pattern radius relation (the pattern goes, as upstream's release_pattern_radius retires it), and the
  // design replays from its log the same; fails_when=the relation is kept on an arc (the sketch stops solving) or the
  // replay differs; why_new=f8c263a280; seam=none.
  it("opens a pattern copy, releasing its pattern, and replays the same (upstream ..._round_trips)", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [-40, 0], radius: 10 }, meta(ops, "the seed")));
    const copy = must(ops.sketch.patternRectangular({ entities: ["c1"], count: 2, spacing: 40 }, meta(ops, "a copy at the origin"))).created!.curves[0]!;
    expectClose(pos(ops, curve(ops, copy)!.center), [0, 0], 1e-9);
    const line = must(ops.sketch.line({ points: [[5, 0], [20, 0]] }, meta(ops, "a line"))).created!.curves[0]!;
    const f = must(ops.sketch.fillet({ a: copy, b: line, radius: 2 }, meta(ops, "round the copy")));
    const check = (o: PilotCadOps) => {
      expect(curve(o, copy)!.type).toBe("arc");
      expect(view(o).constraints.some((k) => k.kind.kind === "pattern_radius")).toBe(false);
      expectClose(arcOf(o, f.created!.curves[0]!).c, [X, 2], 1e-6);
    };
    check(ops);
    expect(ops.getState().steps.at(-1)!.status).toBe("ok");
    must(ops.sketch.finish({}, meta(ops, "done")));
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.every((s) => s.status === "ok")).toBe(true);
    must(fresh.sketch.edit({ sketch: fresh.getState().steps[0]!.stepId }, meta(fresh, "open it to look")));
    check(fresh);
  });

  // Value: protects=upstream's three refusals: a line that does not reach the circle (both carrier crossings off the
  // segment), a tangent line and a circle with an arc, each leaving the circle whole; fails_when=a refusal is lost or
  // the circle is left opened; why_new=cafbfa4851, f39ef9d5b1; seam=none.
  it("refuses a line that does not reach the circle, a tangent line and a circle with an arc", () => {
    const cases: [string, (ops: PilotCadOps) => string, string][] = [
      ["a line off the circle", (o) => (must(o.sketch.line({ points: [[15, 0], [20, 0]] }, meta(o, "a line"))), "l1"), "do not meet"],
      ["a tangent line", (o) => (must(o.sketch.line({ points: [[-20, 10], [20, 10]] }, meta(o, "a line"))), "l1"), "line is tangent to the circle"],
      ["an arc", (o) => (must(o.sketch.arcCenterPoint({ center: [10, 0], start: [15, 0], end: [5, 0], connect: false }, meta(o, "an arc"))), "a1"), "not supported yet: filleting a circle and an arc"],
    ];
    for (const [name, draw, words] of cases) {
      const ops = open();
      must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
      const other = draw(ops);
      for (const [a, b] of [["c1", other], [other, "c1"]] as const) {
        const e = refused(ops.sketch.fillet({ a, b, radius: 2 }, meta(ops, `round ${name}`)), "BadParams");
        expect(e.what, name).toContain(words);
        expect(curve(ops, "c1")!.type, name).toBe("circle");
      }
    }
  });

  // Value: protects=a line that runs on through the circle (no end at the crossing) is cut there keeping the piece that
  // holds it (upstream choose_keep_first: the attached end's side, though it is the shorter); fails_when=the shorter
  // piece goes whatever holds the line, or a held end is moved off what holds it; why_new=the cases above draw lines
  // that end at the crossing or whose cut-off piece is free, so endAttached never ran; seam=none; no_claim=NuoCAD's two
  // refusals (the next test) and upstream's T-junction.
  it("cuts a line running through the circle on its free side", () => {
    // The line l2 from (11, 0) to (-5, 0) crosses the circle at (10, 0) (its other crossing, x = -10, is off it); a
    // lead-in l1 from (11, -5) holds its start. Upstream's rule without the lead-in would cut away the 1 mm outside.
    const held = open();
    must(held.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(held, "a circle")));
    must(held.sketch.line({ points: [[11, -5], [11, 0], [-5, 0]] }, meta(held, "a lead-in and a line into the circle")));
    const f = must(held.sketch.fillet({ a: "c1", b: "l2", radius: 0.5 }, meta(held, "round where they cross")));
    // The free 15 mm inside goes; the held 1 mm outside stays, its start where the lead-in holds it.
    const kept = ends(held, "l2");
    expect(touches(kept, [11, 0]), "the held start stays").toBeLessThan(1e-9);
    expect(Math.min(...kept.map((q) => q[0])), "nothing inside the circle").toBeGreaterThan(10 - 1e-6);
    expect(touches(ends(held, "l1"), [11, 0]), "the lead-in still meets the line").toBeLessThan(1e-9);
    expect(curve(held, "c1")!.type).toBe("arc");
    // Oracle as above with r = 0.5: the round's centre at (√110, ±0.5), outside the circle.
    const round = arcOf(held, f.created!.curves[0]!);
    expectClose(round.r, 0.5, 1e-7);
    expectClose(Math.abs(round.c[0] - Math.sqrt(110)) + Math.abs(Math.abs(round.c[1]) - 0.5), 0, 1e-6);
  });

  // Value: protects=NuoCAD's two refusals while upstream's T-junction (#28556) is not ported: a line crossing the circle
  // whose end that would move to the crossing holds other geometry, and one whose length is held, each leaving the
  // circle whole and the line where it was; fails_when=a guard in openCircleCorner is lost and the fillet moves a held
  // end or changes a held length; why_new=the refusals above are upstream's, these two had no test; seam=none;
  // no_claim=which end moves when neither is held (the round tests above).
  it("refuses a line held past the circle, and one whose length is held", () => {
    const cases: [string, (ops: PilotCadOps) => string, string][] = [
      // Both ends joined to legs: the start, nearer the crossing, is the end that would move.
      ["a line joined at both ends", (o) => (must(o.sketch.line({ points: [[5, -8], [5, 0], [20, 0], [20, -8]], infer: false }, meta(o, "a line between two legs"))), "l2"), "runs on past the circle to geometry that holds it"],
      ["a line of held length", (o) => {
        must(o.sketch.line({ points: [[5, 0], [20, 0]], infer: false }, meta(o, "a line")));
        must(o.sketch.dimension({ entities: ["l1"], value: 15 }, meta(o, "its length")));
        return "l1";
      }, "its length is held"],
    ];
    for (const [name, draw, words] of cases) {
      const ops = open();
      must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
      const line = draw(ops);
      const before = ends(ops, line);
      const e = refused(ops.sketch.fillet({ a: "c1", b: line, radius: 2 }, meta(ops, `round ${name}`)), "BadParams");
      expect(e.what, name).toContain(words);
      expect(curve(ops, "c1")!.type, name).toBe("circle");
      expect(ends(ops, line), name).toEqual(before);
    }
  });

  // Value: protects=`at` is checked as [x, y] in range; fails_when=a bad `at` reaches the edit and throws; why_new=new
  // key; seam=none.
  it("refuses an `at` that is not [x, y]", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
    must(ops.sketch.line({ points: [[5, 0], [20, 0]] }, meta(ops, "a line")));
    expect(refused(ops.sketch.fillet({ a: "c1", b: "l1", radius: 2, at: [0] as unknown as [number, number] }, meta(ops, "a bad at")), "BadParams").context["pointer"]).toBe("/at");
  });
});

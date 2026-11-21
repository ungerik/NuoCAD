// Loose ends of a sketch's profile curves (src/sketch/ends.ts), against upstream's crates/sketch/src/ends_tests.rs at
// 578451de, sketch for sketch.

import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/kernel/types.js";
import { looseEnds } from "../src/sketch/ends.js";
import { addArc, addCircle, addConstraint, addEllipse, addLine, addLineAt, addPoint, addSpline, emptySketch, type SketchLine, type SketchModel } from "../src/sketch/model.js";
import { findProfiles } from "../src/sketch/profiles.js";

const at = (pos: Vec2) => ({ pos });
const corners: Vec2[] = [[0, 0], [10, 0], [10, 10], [0, 10]];

/** A closed polyline whose corners are each one shared point. */
function sharedSquare(m: SketchModel): SketchLine[] {
  const pts = corners.map((p) => addPoint(m, p).id);
  return pts.map((p, i) => addLine(m, p, pts[(i + 1) % 4]!));
}

/** A square drawn as four separate lines: every corner is two points at one place. */
function looseSquare(m: SketchModel): SketchLine[] {
  return corners.map((p, i) => addLineAt(m, at(p), at(corners[(i + 1) % 4]!)));
}

describe("loose ends", () => {
  // Value: protects=upstream ends_tests.rs (all eight cases): shared corners and coincident ones are tied; corners
  // together by position only are untied, each reported once; a gap is two open ends; an end on another curve is untied
  // until held there; construction lines and circles have none; a lone line has two open ends; three ends meeting by
  // position are one place, two of them tied to the third; fails_when=an end is misclassified or reported twice;
  // why_new=TODOS "Upstream changes found at 2741cd9a" (loose-end markers); seam=none; no_claim=free-form curves.
  it("ties shared corners", () => {
    const m = emptySketch();
    sharedSquare(m);
    expect(looseEnds(m)).toEqual({ open: [], untied: [] });
  });

  it("reports corners together by position only as untied, each once", () => {
    const m = emptySketch();
    looseSquare(m);
    expect(findProfiles(m).profiles).toHaveLength(1); // the square closes: profiles are read from positions
    const r = looseEnds(m);
    expect(r.open).toEqual([]);
    expect(r.untied).toHaveLength(4);
    expect(r.untied.every((u) => "point" in u.touches)).toBe(true);
  });

  it("ties corners held by coincident constraints", () => {
    const m = emptySketch();
    const lines = looseSquare(m);
    for (let i = 0; i < 4; i++) addConstraint(m, { kind: "coincident", a: lines[i]!.end, b: lines[(i + 1) % 4]!.start });
    expect(looseEnds(m)).toEqual({ open: [], untied: [] });
  });

  it("reports a gap as two open ends", () => {
    const m = emptySketch();
    const a = addPoint(m, [0, 0]).id, b = addPoint(m, [10, 0]).id, c = addPoint(m, [10, 10]).id;
    addLine(m, a, b);
    addLine(m, b, c);
    // The closing line stops 0.01 mm short of the start.
    const d = addPoint(m, [0, 0.01]).id;
    addLine(m, c, d);
    expect(findProfiles(m).profiles).toHaveLength(0);
    const r = looseEnds(m);
    expect(r.open.map((e) => e.point)).toEqual([a, d]);
    expect(r.untied).toEqual([]);
  });

  it("reports an end on another curve as untied until it is held there", () => {
    const m = emptySketch();
    sharedSquare(m);
    // A divider from the bottom side's middle to the top side's middle, by position only.
    const l = addLineAt(m, at([5, 0]), at([5, 10]));
    expect(findProfiles(m).profiles).toHaveLength(2);
    const r = looseEnds(m);
    expect(r.untied).toHaveLength(2);
    expect(r.untied.every((u) => u.curve === l.id && "curve" in u.touches)).toBe(true);
    for (const u of r.untied) if ("curve" in u.touches) addConstraint(m, { kind: "point_on_curve", point: u.point, curve: u.touches.curve });
    expect(looseEnds(m)).toEqual({ open: [], untied: [] });
  });

  it("finds no loose ends on construction lines and circles", () => {
    const m = emptySketch();
    addLineAt(m, at([0, 0]), at([10, 0])).construction = true;
    addCircle(m, at([20, 0]), 3);
    expect(looseEnds(m)).toEqual({ open: [], untied: [] });
  });

  it("reports a lone line's two open ends", () => {
    const m = emptySketch();
    const l = addLineAt(m, at([0, 0]), at([10, 0]));
    expect(looseEnds(m).open.map((e) => e.point)).toEqual([l.start, l.end]);
  });

  it("makes three ends meeting by position one place, two tied to the third", () => {
    const m = emptySketch();
    for (const to of [[0, 0], [20, 0], [10, 10]] as Vec2[]) addLineAt(m, at(to), at([10, 0]));
    const r = looseEnds(m);
    expect(r.untied).toHaveLength(2);
    const anchor = (r.untied[0]!.touches as { point: string }).point;
    expect(r.untied.every((u) => "point" in u.touches && u.touches.point === anchor && u.point !== anchor)).toBe(true);
    for (const u of r.untied) addConstraint(m, { kind: "coincident", a: u.point, b: anchor });
    expect(looseEnds(m).untied).toEqual([]);
  });

  // Value: protects=the arc branch of an end's touch (ends.ts curveDistance, after upstream ends.rs): a line ending on a quarter arc's span is
  // untied (it touches the arc) until held there, while one ending on the arc's circle outside its sweep is open, as are
  // the arc's own free ends; fails_when=an arc is measured as its whole circle (the outside end reads untied) or its sweep
  // is taken the wrong way round; why_new=the upstream cases are all lines; seam=none; no_claim=none beyond protects.
  it("reports an end on an arc's span as untied, and one on its circle past the sweep as open", () => {
    const m = emptySketch();
    const arc = addArc(m, at([0, 0]), at([10, 0]), at([0, 10]));
    const h = 10 * Math.SQRT1_2;
    const onSpan = addLineAt(m, at([20, 20]), at([h, h]));
    const pastSweep = addLineAt(m, at([-20, 0]), at([-10, 0]));
    const r = looseEnds(m);
    expect(r.untied).toEqual([{ point: onSpan.end, curve: onSpan.id, touches: { curve: arc.id } }]);
    expect(new Set(r.open.map((e) => e.point))).toEqual(new Set([arc.start, arc.end, onSpan.start, pastSweep.start, pastSweep.end]));
    addConstraint(m, { kind: "point_on_curve", point: onSpan.end, curve: arc.id });
    expect(looseEnds(m).untied).toEqual([]);
  });

  // Value: protects=loose ends agree with profile finding, which joins ends up to 1e-4 mm apart: a square whose last
  // end stops 5e-5 mm short of its first corner closes, so that end is untied (a diamond), not open (a ring telling the
  // person no profile runs through it); fails_when=end-to-end touches go back to the 1e-5 mm span tolerance;
  // why_new=/ship review pass 1 (Red Team); seam=none; no_claim=the 1e-3 mm tangent joins (marked open still).
  it("marks an end that profile finding joins as untied, not open", () => {
    const m = emptySketch();
    const a = addPoint(m, [0, 0]).id, b = addPoint(m, [10, 0]).id, c = addPoint(m, [10, 10]).id, d = addPoint(m, [0, 10]).id;
    addLine(m, a, b);
    addLine(m, b, c);
    addLine(m, c, d);
    const last = addLineAt(m, at([0, 10]), at([0, 5e-5]));
    addConstraint(m, { kind: "coincident", a: d, b: last.start });
    expect(findProfiles(m).profiles).toHaveLength(1);
    const r = looseEnds(m);
    expect(r.open).toEqual([]);
    expect(r.untied.map((u) => u.point)).toContain(last.end);
    // A lone line 5e-5 mm long is a hairline profile finding drops: its two ends stay open.
    const hair = emptySketch();
    const h = addLineAt(hair, at([0, 0]), at([5e-5, 0]));
    expect(looseEnds(hair).open.map((e) => e.point)).toEqual([h.start, h.end]);
  });

  // Value: protects=loose ends follow profile finding's own joins: a square whose closing end stops 5e-5 mm above its
  // first corner with a stray end 5e-5 mm below it is a tie, so profile finding joins neither and finds no profile; both
  // ends are marked open (rings), not untied (diamonds that say the loop closes); and a line meeting an arc's end on its
  // tangent 4e-4 mm off, each end on the other's carrier, is joined by profile finding and so untied, not open;
  // fails_when=loose ends judge end-to-end touches by a distance of their own; why_new=/ship review pass 2 (Codex outside
  // voice, native adversarial #1); seam=none; no_claim=none beyond protects.
  it("marks ends open or untied as profile finding joins them, ties and tangent joins included", () => {
    const m = emptySketch();
    const a = addPoint(m, [0, 0]).id, b = addPoint(m, [10, 0]).id, c = addPoint(m, [10, 10]).id, d = addPoint(m, [0, 10]).id;
    addLine(m, a, b);
    addLine(m, b, c);
    addLine(m, c, d);
    const closing = addLineAt(m, at([0, 10]), at([0, 5e-5]));
    addConstraint(m, { kind: "coincident", a: d, b: closing.start });
    const stray = addLineAt(m, at([-5, -5]), at([0, -5e-5]));
    expect(findProfiles(m).profiles).toHaveLength(0);
    const r = looseEnds(m);
    expect(r.open.map((e) => e.point)).toEqual(expect.arrayContaining([closing.end, stray.end]));
    expect(r.untied.map((u) => u.point)).not.toContain(closing.end);

    // A tangent join: a line along y = 0 into a quarter arc about (10, 5), the arc starting 4e-4 mm round its circle.
    const t = emptySketch();
    const line = addLineAt(t, at([0, 0]), at([10, 0]));
    const phi = 4e-4 / 5;
    const s = addPoint(t, [10 + 5 * Math.sin(phi), 5 - 5 * Math.cos(phi)]).id, e = addPoint(t, [15, 5]).id;
    addArc(t, at([10, 5]), { pos: [10 + 5 * Math.sin(phi), 5 - 5 * Math.cos(phi)], ref: s }, { pos: [15, 5], ref: e });
    const u = looseEnds(t);
    expect(u.open.map((x) => x.point)).not.toContain(line.end);
    expect(u.open.map((x) => x.point)).not.toContain(s);
    // One untied place, reported once: the arc's start tied to the line's end.
    expect(u.untied.find((x) => x.point === s)?.touches).toEqual({ point: line.end });
  });

  // Value: protects=a model given a new points list of the same length (an edit's immutable update) is looked up afresh:
  // the moved end is reported where it is now; fails_when=the per-model point cache, invalidated only by a size change,
  // answers from the old positions; why_new=/code-review finding 6; seam=none; no_claim=points edited in place in the
  // same list (their objects are the cache's, so the move shows).
  it("reads points moved by an immutable update", () => {
    const m = emptySketch();
    const [a, b] = [addLineAt(m, at([0, 0]), at([10, 0])), addLineAt(m, at([10, 0]), at([10, 10]))];
    expect(looseEnds(m).untied.map((e) => e.point)).toEqual([b.start]);
    m.points = m.points.map((q) => (q.id === b.start ? { ...q, pos: [10, 3] as Vec2 } : q));
    const r = looseEnds(m);
    expect(r.untied).toEqual([]);
    expect(r.open.map((e) => e.point).sort()).toEqual([a.start, a.end, b.start, b.end].sort());
  });
});

describe("loose ends of splines and ellipses", () => {
  // Value: protects=an open spline's ends are marked as a line's are, and a closed curve has none; fails_when=the markers
  // read a spline's `start`/`end` (it has none) or skip splines, so an open spline outline shows no warning;
  // why_new=#22's markers met #21's splines and ellipses in the rebase; seam=none.
  it("marks an open spline's ends, an end touching a line by position as untied, and nothing on closed curves", () => {
    const m = emptySketch();
    const s = addSpline(m, [at([0, 0]), at([5, 4]), at([10, 0])], false, 3, false);
    expect(looseEnds(m).open.map((e) => e.point).sort()).toEqual([s.points[0]!, s.points.at(-1)!].sort());
    // A line from the spline's last point, by position only: that end is untied, the spline's start stays open.
    const l = addLineAt(m, at([10, 0]), at([10, 10]));
    const r = looseEnds(m);
    expect(r.open.map((e) => e.point).sort()).toEqual([s.points[0]!, l.end].sort());
    // One marker per place (as for corners above), at either end there.
    expect(r.untied).toHaveLength(1);
    expect([s.points.at(-1)!, l.start]).toContain(r.untied[0]!.point);
    const closed = emptySketch();
    const first = addPoint(closed, [0, 0]);
    const ref = { pos: first.pos, ref: first.id };
    addSpline(closed, [ref, at([5, 4]), at([10, 0]), ref], false, 3, true);
    addEllipse(closed, at([30, 0]), at([40, 0]), 4);
    expect(looseEnds(closed)).toEqual({ open: [], untied: [] });
  });
});

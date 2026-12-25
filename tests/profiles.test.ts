// Profile finding where curves cross (src/sketch/profiles.ts), against upstream's crates/sketch/src/tests.rs at 122f1135:
// profiles_split_at_crossings_and_touch_points, solver_tangencies_split_profiles, and the #755 / near-corner cases
// (profiles_line_passing_next_to_a_junction_splits_the_loop, profiles_crossing_next_to_a_corner_keeps_the_corner,
// profiles_crossing_next_to_a_stray_end_still_splits, profiles_crossing_next_to_an_overshooting_end_keeps_the_corner_beside_it).
// The expected areas and their tolerances are upstream's. Upstream places the tangent circles with its solver; these
// sketches place them at the exact tangent positions, nudged off them by solver-sized noise.

import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/kernel/types.js";
import { addArc, addCircle, addLine, addLineAt, addPoint, emptySketch, type SketchModel } from "../src/sketch/model.js";
import { findProfiles, loopPolyline, MAX_PIECES, namingPicks, outerCurves, profileAtPoint, profileByCurves } from "../src/sketch/profiles.js";
import { expectClose } from "./support.js";

const at = (pos: Vec2) => ({ pos });

/** `run`'s result, failing when it used more than `boundMs` of this process's CPU time (user and system). */
function withinCpu<T>(run: () => T, boundMs: number, what: string): T {
  const start = process.cpuUsage();
  const result = run();
  const used = process.cpuUsage(start);
  const ms = (used.user + used.system) / 1000;
  expect(ms, `${what}: ${ms.toFixed(0)} ms of CPU`).toBeLessThan(boundMs);
  return result;
}
const line = (m: SketchModel, a: Vec2, b: Vec2) => addLineAt(m, at(a), at(b));
/** A closed polygon of lines through `pts`, its corners shared. */
function polygon(m: SketchModel, pts: readonly Vec2[]): string[] {
  const ids = pts.map((p) => addPoint(m, p).id);
  return ids.map((p, k) => addLine(m, p, ids[(k + 1) % ids.length]!).id);
}
const areas = (m: SketchModel) => findProfiles(m).profiles.map((p) => p.area).sort((a, b) => a - b);

/** The area of the convex hull of two circles (upstream's formula): the band between their outer tangents and the discs. */
function hull(r1: number, r2: number, d: number): number {
  const alpha = Math.asin((r1 - r2) / d), tangent = Math.sqrt(d * d - (r1 - r2) ** 2);
  return r1 * r1 * (Math.PI / 2 + alpha) + r2 * r2 * (Math.PI / 2 - alpha) + (r1 + r2) * tangent;
}

/** The outer tangents of circles r1 at the origin and r2 at (d, 0), the second one moved `noise` mm off along its
 *  normal (outward for the first line, inward for the second: rounding either side of exact), each running from
 *  `before` mm ahead of its first tangent point to `past` mm past its second. */
function tangents(m: SketchModel, r1: number, r2: number, d: number, before: number, past: number, noise: number): string[] {
  const s = (r1 - r2) / d, c = Math.sqrt(1 - s * s);
  return [1, -1].map((side, k) => {
    const n: Vec2 = [s, side * c], off = k ? -noise : noise;
    const p1: Vec2 = [r1 * n[0] + off * n[0], r1 * n[1] + off * n[1]], p2: Vec2 = [d + r2 * n[0] + off * n[0], r2 * n[1] + off * n[1]];
    const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), u: Vec2 = [(p2[0] - p1[0]) / len, (p2[1] - p1[1]) / len];
    return line(m, [p1[0] - u[0] * before, p1[1] - u[1] * before], [p2[0] + u[0] * past, p2[1] + u[1] * past]).id;
  });
}

describe("profiles where curves cross", () => {
  // Value: protects=upstream profiles_split_at_crossings_and_touch_points: a line across a circle cuts it into two half
  // discs, and a belt of two circles whose tangent lines end on them is the two discs and the band between; fails_when=
  // crossing curves are refused (NuoCAD before this port) or a circle cut at its crossings loses a piece; why_new=the
  // profiles.rs port; seam=none; no_claim=free-form curves (NuoCAD has none).
  it("cuts a circle crossed by a line into two half discs and closes a belt", () => {
    const m = emptySketch();
    addCircle(m, at([0, 0]), 10);
    line(m, [-15, 0], [15, 0]);
    const halves = areas(m);
    expect(halves).toHaveLength(2);
    for (const a of halves) expectClose(a, Math.PI * 50, 1e-6);

    const b = emptySketch();
    addCircle(b, at([0, 0]), 20);
    addCircle(b, at([50, 0]), 10);
    tangents(b, 20, 10, 50, 0, 0, 0); // ends exactly on the circles
    const belt = areas(b);
    expect(belt).toHaveLength(3); // two discs and the band between them
    expectClose(belt.reduce((s, a) => s + a, 0), hull(20, 10, 50), 1e-6 * hull(20, 10, 50));
  });

  // Value: protects=upstream near_overlaps_that_are_not_one_path_keep_their_regions (its whole-circle cases at d 1e-3 and
  // 1e-4): two whole circles that cross are cut into a lens and two crescents of exact area, each bounded by arcs (no
  // whole-circle loop); fails_when=meetPoints' circle-circle branch places its two points off either circle (the cuts
  // are dropped and both discs stay whole, overlapping) or loses precision for a nearly coincident pair; why_new=only the
  // 2,000-circle crowd (its error) and tangent circles exercised two circles crossing, no region's area; seam=none;
  // no_claim=circles closer than the merge tolerance (upstream merges them into one disc, NuoCAD keeps two).
  it("cuts two crossing circles into a lens and two crescents", () => {
    const r = 10;
    for (const d of [10, 1e-3, 1e-4]) {
      const m = emptySketch();
      addCircle(m, at([0, 0]), r);
      addCircle(m, at([d, 0]), r);
      const found = findProfiles(m).profiles;
      const lens = 2 * r * r * Math.acos(d / (2 * r)) - (d / 2) * Math.sqrt(4 * r * r - d * d);
      const crescent = Math.PI * r * r - lens;
      const want = [lens, crescent, crescent].sort((a, b) => a - b);
      expect(found, `d ${d}`).toHaveLength(3);
      found.map((p) => p.area).sort((a, b) => a - b).forEach((a, k) => expectClose(a, want[k]!, 1e-9));
      for (const p of found) expect(p.outer.segments.every((x) => x.kind === "arc"), `d ${d}`).toBe(true);
    }
  });

  // Value: protects=upstream solver_tangencies_split_profiles: lines tangent to two circles, a solver's rounding either
  // side of exact, still cut them, and lines running past their tangent points close the band; a square's side tangent
  // to a circle closes the square off from the disc; fails_when=a touch is taken as no contact (the band stays open),
  // as two crossings a hair apart (slivers), or a lone touch cuts the circle; why_new=the profiles.rs port; seam=none.
  it("cuts curves where they touch, with a solver's rounding either side", () => {
    for (const [r1, r2, d] of [[15, 8, 40], [20, 10, 50], [7.3, 7.3, 21.1]] as const) {
      for (const noise of [1e-9, -1e-9]) {
        const b = emptySketch();
        addCircle(b, at([0, 0]), r1);
        addCircle(b, at([d, 0]), r2);
        tangents(b, r1, r2, d, 2, 5, noise);
        const got = areas(b);
        expect(got, `r ${r1}, ${r2}`).toHaveLength(3);
        expectClose(got.reduce((s, a) => s + a, 0), hull(r1, r2, d), 1e-6 * hull(r1, r2, d));
      }
    }
    const disc = Math.PI * 3.7 * 3.7;
    for (const [inside, cy] of [[true, 6.3], [false, 13.7]] as const) {
      for (const noise of [1e-9, -1e-9]) {
        const s = emptySketch();
        polygon(s, [[0, 0], [10, 0], [10, 10], [0, 10]]);
        addCircle(s, at([5, cy + noise]), 3.7);
        const got = areas(s);
        const want = (inside ? [disc, 100 - disc] : [disc, 100]).sort((a, b) => a - b);
        expect(got, `inside ${inside}`).toHaveLength(2);
        got.forEach((a, k) => expectClose(a, want[k]!, 1e-6));
      }
    }
  });

  // Value: protects=upstream #755 and the near-corner cases: a line passing 2e-5 mm beside a junction still cuts the loop;
  // a crossing 2e-5 mm beside a corner keeps the corner; an end 1e-5 mm off a line ends on it, beside a crossing 1e-3 mm
  // away; fails_when=a crossing beside a vertex is merged into it (the loop is not cut, or loses its corner) or an end
  // that close is left dangling; why_new=the profiles.rs port; seam=none; no_claim=upstream's 1e-4 mm end-to-end joins.
  it("keeps crossings and corners a hair apart", () => {
    const j = emptySketch();
    const o: Vec2 = [0, 0];
    const right = addArc(j, at(o), at([0, -1]), at([0, 1]));
    const left = addArc(j, at([-5, 0]), at([-5, 1]), at([-5, -1]));
    addLine(j, right.end, left.start);
    addLine(j, left.end, right.start);
    const d = 2e-5, top: Vec2 = [2 * Math.cos(Math.PI / 2 + d), 2 * Math.sin(Math.PI / 2 + d)];
    line(j, o, top);
    line(j, o, [0, -2]);
    addArc(j, at(o), at([0, -2]), at(top));
    const slot = areas(j);
    // The right half disc, the band round it out to radius 2, and the rest of the slot.
    expect(slot).toHaveLength(3);
    [Math.PI / 2, (Math.PI / 2) * 3, 10 + Math.PI / 2].forEach((w, k) => expectClose(slot[k]!, w, 1e-3));

    const corner = emptySketch();
    const [a, b, c, e] = ([[1, 0], [2, 0], [2, 1], [1, 1]] as const).map((p) => addPoint(corner, p).id) as [string, string, string, string];
    line(corner, [0, 0], [3, 0]); // the square's base is part of a longer line, which its sides end on
    addLine(corner, b, c), addLine(corner, c, e), addLine(corner, e, a);
    line(corner, [1 - 2e-5, -0.5], [1 - 2e-5, 0.5]); // hanging across the long line beside the corner
    expect(areas(corner)).toHaveLength(1);
    expectClose(areas(corner)[0]!, 1, 1e-9);

    const stray = emptySketch();
    polygon(stray, [[0, -1], [1, -1], [1, 1], [0, 1]]);
    line(stray, [-1, 0], [2, 0]);
    line(stray, [0.00099998, 0.0000099], [0.3, 0.6]); // ends on the long line 1e-3 from its crossing
    expect(areas(stray)).toHaveLength(2);
    for (const x of areas(stray)) expectClose(x, 1, 1e-9);

    // A side that stops 5e-6 mm short of the line it stands on ends on it: the carriers' crossing is that end, so the
    // square keeps four sides, with no sliver piece between the crossing and the end.
    const short = emptySketch();
    const sp = ([[10, 5e-6], [10, 10], [0, 10], [0, 0]] as const).map((q) => addPoint(short, q).id);
    for (let k = 0; k + 1 < sp.length; k++) addLine(short, sp[k]!, sp[k + 1]!);
    line(short, [0, 0], [12, 0]).id; // the bottom, overshooting the corner
    const sq = findProfiles(short).profiles;
    expect(sq).toHaveLength(1);
    expect(sq[0]!.outer.segments).toHaveLength(4);
    expectClose(sq[0]!.area, 100, 1e-4);

    const over = emptySketch();
    line(over, [-2e-5, 0], [3, 0]);
    line(over, [0, -0.5], [0, 0.5]);
    const x = 0.00099999;
    const p = ([[x, 0.0000099], [x, 1], [2, 1], [2, 0]] as const).map((q) => addPoint(over, q).id);
    for (let k = 0; k + 1 < p.length; k++) addLine(over, p[k]!, p[k + 1]!);
    expect(areas(over)).toHaveLength(1);
    expectClose(areas(over)[0]!, 2 - x, 1e-4);
  });

  // Value: protects=a rectangle crossed by a circle is cut into the nine regions they bound, each exact (the polylines
  // would be 0.2% off), and a line bridging a ring to the rectangle round it bounds nothing; fails_when=a piece is lost
  // or traced twice, areas come from polylines again, or the bridge joins the ring to the rectangle as one outline
  // (no hole); why_new=the profiles.rs port; seam=none.
  it("cuts a square and a circle into their nine regions and drops a bridge", () => {
    const m = emptySketch();
    polygon(m, [[0, 0], [10, 0], [10, 10], [0, 10]]);
    addCircle(m, at([5, 5]), 6);
    const cap = 36 * Math.acos(5 / 6) - 5 * Math.sqrt(11); // the disc beyond one side
    const lens = 36 * Math.PI - 4 * cap, corner = (100 - lens) / 4;
    const got = areas(m);
    expect(got).toHaveLength(9);
    [cap, cap, cap, cap, corner, corner, corner, corner, lens].sort((a, b) => a - b).forEach((w, k) => expectClose(got[k]!, w, 1e-9));

    const ring = emptySketch();
    polygon(ring, [[0, 0], [40, 0], [40, 30], [0, 30]]);
    addCircle(ring, at([20, 15]), 5);
    // Through the disc, halving it, and on to the rectangle's side: the piece from the circle to the side bridges them.
    line(ring, [10, 15], [40, 15]);
    const found = findProfiles(ring).profiles;
    expect(found.map((p) => p.area)).toEqual([1200 - 25 * Math.PI, 12.5 * Math.PI, 12.5 * Math.PI].map((a) => expect.closeTo(a, 9)));
    expect(found[0]!.holes).toHaveLength(1); // the plate keeps the disc as its hole
    expect(found[0]!.outer.segments.map((x) => x.curveId)).toEqual(["l1", "l2", "l3", "l4"]);
  });

  // Value: protects=circles that only touch stay whole loops, also when dropping one touching circle's cuts leaves
  // another met at one point (a snowman), when the pieces of a circle cut twice close again round it after its other
  // cut dangled away (the circle must not land inside another loop as a circle segment, which the kernel refuses), and
  // when a hole touches its plate on the side where an outline's first point lies; fails_when=findProfiles throws on the
  // snowman, an outer loop carries a circle segment, or a touching circle is not its plate's hole; why_new=/code-review
  // findings 1, 2 and 4 (2026-11-17); seam=none.
  it("keeps circles that only touch whole, as loops and as holes", () => {
    const snow = emptySketch();
    addCircle(snow, at([0, 0]), 10);
    addCircle(snow, at([15, 0]), 5);
    addCircle(snow, at([-15, 0]), 5);
    const balls = findProfiles(snow);
    expect(balls.error).toBeUndefined();
    expect(balls.profiles.map((p) => p.area)).toEqual([100 * Math.PI, 25 * Math.PI, 25 * Math.PI].map((a) => expect.closeTo(a, 9)));

    const tangent = emptySketch();
    polygon(tangent, [[-20, -10], [20, -10], [20, 30], [-20, 30]]);
    addCircle(tangent, at([0, 0]), 10); // on the bottom side
    line(tangent, [0, 10], [0, 20]); // from the circle's top, dangling
    const plate = findProfiles(tangent).profiles;
    expect(plate.map((p) => p.area)).toEqual([1600 - 100 * Math.PI, 100 * Math.PI].map((a) => expect.closeTo(a, 9)));
    expect(plate[0]!.holes).toHaveLength(1);
    for (const p of plate) for (const l of [p.outer, ...p.holes]) expect(l.segments.length === 1 || l.segments.every((x) => x.kind !== "circle")).toBe(true);
    expect(plate[0]!.outer.segments.map((x) => x.curveId).sort()).toEqual(["l1", "l2", "l3", "l4"]); // the bottom side whole again

    for (const x of [15, -15]) {
      const side = emptySketch();
      polygon(side, [[-20, -10], [20, -10], [20, 10], [-20, 10]]);
      addCircle(side, at([x, 0]), 5); // touching the right side, or the left
      const found = findProfiles(side).profiles;
      expect(found.map((p) => p.area), `x ${x}`).toEqual([800 - 25 * Math.PI, 25 * Math.PI].map((a) => expect.closeTo(a, 9)));
      expect(found[0]!.holes, `x ${x}`).toHaveLength(1);
    }
  });

  // Value: protects=pieces leaving a corner along one tangent are ordered by their curvature (upstream leave_same_way):
  // two circles touching inside each other at a corner that also cuts them elsewhere keep the crescent between them
  // and the inner disc apart; fails_when=pieces are ordered by their first chord, which a short piece of the larger
  // circle can turn further than a long piece of the smaller (faces merged or crossed); why_new=/code-review finding 5
  // (2026-11-17); seam=none.
  it("orders pieces leaving a corner along one tangent by their curvature", () => {
    for (const r2 of [6, 9, 9.7]) { // the small circle clear of the line at x = -9.5
      const m = emptySketch();
      addCircle(m, at([0, 0]), 10);
      const c: Vec2 = [10 - r2, 0];
      addCircle(m, at(c), r2); // touching the big one inside, at (10, 0)
      // A chord of the small circle from just beside the touch point, so its piece there is short and the big circle's
      // (cut only far away, by a line across its left side) is long: their first chords turn the wrong way round.
      const p = (a: number): Vec2 => [c[0] + r2 * Math.cos(a), c[1] + r2 * Math.sin(a)];
      line(m, p(0.05), p(Math.PI));
      line(m, [-9.5, -5], [-9.5, 5]);
      const got = findProfiles(m).profiles;
      // The cap left of the line, the crescent between the circles and the small disc's two pieces tile the big disc.
      expect(got, `r2 ${r2}`).toHaveLength(4);
      expectClose(got.reduce((sum, q) => sum + q.area, 0), 100 * Math.PI, 1e-6);
    }
  });

  // Value: protects=pieces leaving a vertex along one tangent are ordered by their bend in every direction, whichever way
  // solver noise tilts the line: no fixed angle splits a tie (atan2's ±π seam at -x, or a seam moved just past it);
  // fails_when=the tie-break compares angles across a fixed cut, so a line and a circle's piece land at opposite ends of
  // the vertex's order and regions are lost without an error; why_new=pre-landing red team (2026-11-17) reproduced 2
  // profiles for 4 at dy -1e-12 unrotated, then again with the sketch turned 1e-6 rad after the first fix; seam=none.
  it("keeps every region where a line and a circle touch, in any direction and with any noise", () => {
    for (const phi of [0, 1e-6, 0.999999e-6, 1.000001e-6, -1e-6, Math.PI / 2, Math.PI, Math.PI + 1e-6, 1, -2]) {
      const rot = ([x, y]: Vec2): Vec2 => [x * Math.cos(phi) - y * Math.sin(phi), x * Math.sin(phi) + y * Math.cos(phi)];
      for (const dy of [0, 1e-12, -1e-12, 1e-9, -1e-9, -1e-7]) {
        const m = emptySketch();
        polygon(m, ([[-20, -15], [20, -15], [20, 10], [-20, 10 + dy]] as Vec2[]).map(rot)); // its top edge touches the circle
        addCircle(m, at([0, 0]), 10);
        line(m, rot([0, -15]), rot([0, 10])); // up through the circle to the touch point
        const a = areas(m);
        expect(a, `phi ${phi} dy ${dy}`).toHaveLength(4);
        expectClose(a.reduce((s, x) => s + x, 0), 40 * 25 + 20 * dy, 1e-6);
        // Four pieces along one tangent at the origin: the line both ways, a circle above and one below touching it.
        const n = emptySketch();
        polygon(n, ([[-20, -20], [20, -20], [20, 20], [-20, 20]] as Vec2[]).map(rot));
        line(n, rot([-20, 0]), rot([20, dy]));
        line(n, rot([0, -20]), rot([0, 20]));
        addCircle(n, at(rot([0, 10])), 10);
        addCircle(n, at(rot([0, -5])), 5);
        const b = areas(n);
        expect(b, `four tangent pieces, phi ${phi} dy ${dy}`).toHaveLength(8);
        expectClose(b.reduce((s, x) => s + x, 0), 1600, 1e-6);
      }
    }
  });

  // Value: protects=lines leaving one vertex a hair apart (chained within TANGENT_ANGLE of each other, the ends of the
  // chain not) keep their geometric order whatever their ids; fails_when=the tolerance comparator is non-transitive, so
  // curve ids reorder nearly parallel rays and regions merge (Codex review 2026-11-17: 2 profiles for 4 with ids z, a,
  // m); why_new=the tie-break only had pieces of equal bend in mind; seam=none.
  it("orders lines leaving a vertex a hair apart by direction, whatever their ids", () => {
    for (const ids of [["z", "a", "m"], ["a", "m", "z"], ["m", "z", "a"]]) {
      const m = emptySketch();
      polygon(m, [[0, -10], [10000, -10], [10000, 10], [0, 10]]);
      const o = addPoint(m, [0, 0]).id;
      // Three rays from the left side's midpoint to the right side, 0.75e-6 rad apart (7.5 mm apart there, far beyond the
      // end tolerance): neighbours tie at the left, the outer two do not.
      [0, 0.75e-6, 1.5e-6].forEach((a, k) => {
        const end = addPoint(m, [10000, 10000 * Math.tan(a)]).id;
        const l = addLine(m, o, end);
        const curve = m.curves.find((c) => c.id === l.id)!;
        (curve as { id: string }).id = ids[k]!;
      });
      expect(findProfiles(m).profiles, `ids ${ids.join(",")}`).toHaveLength(4);
    }
  });

  // Value: protects=an arc whose two ends are one point is a whole circle: alone it is a disc, crossed by a line it is
  // cut into two halves from wherever it starts; fails_when=a tied arc is kept as an arc from its end to itself (no
  // piece, the disc is lost) or its pieces ignore its start angle; why_new=the old loop branch for tied arcs was replaced
  // by the carrier's sweep; seam=none.
  it("takes an arc whose ends are tied for a whole circle", () => {
    const m = emptySketch();
    const s = addPoint(m, [0, 10]);
    addArc(m, at([0, 0]), { pos: s.pos, ref: s.id }, { pos: s.pos, ref: s.id }); // starts and ends at the top
    const disc = findProfiles(m).profiles;
    expect(disc).toHaveLength(1);
    expectClose(disc[0]!.area, 100 * Math.PI, 1e-9);
    expect(disc[0]!.outer.segments.map((x) => x.kind)).toEqual(["circle"]);
    line(m, [-15, 3], [15, 3]);
    const halves = areas(m);
    const cap = 100 * Math.acos(0.3) - 3 * Math.sqrt(91); // the disc above y = 3
    expect(halves).toHaveLength(2);
    [cap, 100 * Math.PI - cap].forEach((w, k) => expectClose(halves[k]!, w, 1e-9));
  });

  // Value: protects=a circle's pieces that a pruned spoke cut are joined again across the circle's start angle (rejoined's
  // full-turn shift): a disc halved by a diameter, with a dangling spoke crossing its rim at, before or after angle 0,
  // keeps two exact half discs, each one arc and the diameter; fails_when=the second piece's angles are not carried past
  // the full turn (the joined arc runs backwards: wrong area) or the pieces are not joined (three segments);
  // why_new=no test cut a circle's rim with a dangling curve across its start angle (rejoined only ran without the
  // shift); seam=none.
  it("joins a circle's pieces again across its start angle where a dangling spoke cut it", () => {
    for (const deg of [30, 0, -30]) {
      const m = emptySketch();
      const disc = addCircle(m, at([0, 0]), 10).id;
      const diameter = line(m, [0, -15], [0, 15]).id;
      const t = (deg * Math.PI) / 180;
      line(m, [5 * Math.cos(t), 5 * Math.sin(t)], [15 * Math.cos(t), 15 * Math.sin(t)]); // crosses the rim, both ends free
      const halves = findProfiles(m).profiles;
      expect(halves, `${deg}°`).toHaveLength(2);
      for (const p of halves) {
        expectClose(p.area, 50 * Math.PI, 1e-9);
        expect(outerCurves(p).sort(), `${deg}°`).toEqual([disc, diameter].sort());
      }
    }
  });

  // Value: protects=tracing stays bounded by what crossings cost, not only by curve pairs: a 150 x 150 grid of crossing
  // lines (22,201 regions) traces in under 6 s of CPU time, and a grid whose pieces pass upstream's MAX_EDGES
  // cap (50,000) reports that it is too large instead of holding the worker, while many curves through one point are
  // not; fails_when=the component union-find walks its chains again (~15 s for this grid), the cap is not checked (a
  // 640 x 640 grid took 5 s and 1.4 GB), or the early bound counts shared ends, repeated meetings or touches a circle
  // drops (a 400-spoke fan, and 317 stacked lines over 317 circles, were refused), or never counts circles' cuts;
  // why_new=/ship review passes 1 and 2 (specialists, Red Team, QA); seam=none; no_claim=the exact cap.
  // The four cases are four tests, each with the whole 5 s: run alone they take 0.6 s (the 150 grid), 0.8 s (the grids
  // past the cap), 0.3 s (fan and wheel) and 0.6 s (stacked lines and the crowd of circles), but as one test their 2.3 s
  // reached 4.5-7 s while the rest of the suite ran beside it (2026-11-21), and timed out. Split, the 150 grid alone
  // still took 3.6 s of clock time for 1.2 s of CPU at a load average of 40 (other workspaces' suites), so each trace
  // is bounded by the CPU time it uses, which other processes cannot inflate; the 60 s timeouts only catch a hang.
  const grid = (n: number) => {
    const m = emptySketch();
    for (let i = 0; i < n; i++) {
      line(m, [-1, i + 0.5], [n + 1, i + 0.5]);
      line(m, [i + 0.5, -1], [i + 0.5, n + 1]);
    }
    return m;
  };

  it("traces a large crossing grid quickly", () => {
    const big = withinCpu(() => findProfiles(grid(150)), 6_000, "the 150 x 150 grid");
    expect(big.error).toBeUndefined();
    expect(big.profiles).toHaveLength(149 * 149);
    // gstack-timing-ok: a CPU bound ~5x above the fixed run (1.2 s under load) and ~2.5x below the unfixed one (15-18 s).
  }, 60_000);

  it("refuses a grid past the piece cap", () => {
    for (const n of [160, 640]) {
      const m = grid(n);
      const past = withinCpu(() => findProfiles(m), 3_000, `the ${n} x ${n} grid`);
      expect(past.profiles).toEqual([]);
      expect(past.error).toContain(`more than ${MAX_PIECES} pieces`);
    }
    // gstack-timing-ok: the refusal uses ~0.7 s of CPU under load; unchecked, the 640 grid took 5 s and 1.4 GB.
  }, 60_000);

  it("counts many curves through one place as few pieces", () => {
    // 400 spokes sharing their centre point, and 400 diameters crossing at the centre, each cut the circle into 400 or
    // 800 sectors.
    const fan = emptySketch();
    const hub = addPoint(fan, [0, 0]).id;
    addCircle(fan, { pos: [0, 0], ref: hub }, 100);
    for (let i = 0; i < 400; i++) addLine(fan, hub, addPoint(fan, [100 * Math.cos((2 * Math.PI * (i + 0.5)) / 400), 100 * Math.sin((2 * Math.PI * (i + 0.5)) / 400)]).id);
    expect(findProfiles(fan).profiles).toHaveLength(400);
    const wheel = emptySketch();
    addCircle(wheel, at([0, 0]), 10);
    for (let i = 0; i < 400; i++) {
      const t = (Math.PI * (i + 0.5)) / 400;
      line(wheel, [10 * Math.cos(t), 10 * Math.sin(t)], [-10 * Math.cos(t), -10 * Math.sin(t)]);
    }
    expect(findProfiles(wheel).profiles).toHaveLength(800);
  }, 60_000);

  it("counts circles' cuts toward the cap, but not touches that keep a circle whole", () => {
    // Touches a circle keeps whole do not count: 317 copies of one line, each touching 317 separate circles once, leave
    // the 317 discs (the early stop once counted the 100,489 touches and refused the sketch).
    const stacked = emptySketch();
    for (let i = 0; i < 317; i++) addCircle(stacked, at([3 * i, 0]), 1);
    for (let i = 0; i < 317; i++) line(stacked, [-1, 1], [3 * 317, 1]);
    expect(findProfiles(stacked).profiles).toHaveLength(317);
    // Circles that do cut one another still count: 2,000 circles all crossing one another stop early, not after
    // millions of cuts.
    const crowd = emptySketch();
    for (let i = 0; i < 2000; i++) addCircle(crowd, at([Math.cos(i), Math.sin(i)]), 10);
    expect(withinCpu(() => findProfiles(crowd), 3_000, "2,000 crossing circles").error).toContain(`more than ${MAX_PIECES} pieces`);
    // gstack-timing-ok: the early stop uses ~0.5 s of CPU under load, not the millions of cuts it once counted.
  }, 60_000);

  // Value: protects=upstream profile_by_curves and profile_at_point: a {curves} pick matches by the set of curves, pieces
  // included; where several regions match, exact repeats decide, else the pick is ambiguous; a point names the innermost
  // region holding it; each profile's own pick is its curves where they are unique, else a point inside it; fails_when=
  // a pick names a region by guessing among several, or a point in a hole names the region round it; why_new=the
  // profiles.rs port (point picks); seam=none.
  it("names regions by their curves where unique and by a point otherwise", () => {
    const m = emptySketch();
    const c = addCircle(m, at([0, 0]), 10).id;
    const l = line(m, [-15, 0], [15, 0]).id;
    const found = findProfiles(m).profiles;
    const outers = found.map(outerCurves);
    expect(profileByCurves(outers, [c, l])).toEqual({ several: 2 });
    expect(profileByCurves(outers, [c])).toEqual({ missing: true });
    const shapes = found.map((p) => ({ outer: loopPolyline(p.outer), holes: p.holes.map(loopPolyline), area: p.area }));
    const up = profileAtPoint(shapes, [0, 5]), down = profileAtPoint(shapes, [0, -5]);
    expect(new Set([up, down])).toEqual(new Set([0, 1]));
    expect(profileAtPoint(shapes, [20, 0])).toBe(-1);
    const picks = namingPicks(found);
    picks.forEach((p, i) => {
      expect("point" in p).toBe(true);
      expect(profileAtPoint(shapes, (p as { point: Vec2 }).point)).toBe(i);
    });

    // A band crossed twice by the circle: the middle region has the circle twice, so exact repeats name it.
    const band = emptySketch();
    const bc = addCircle(band, at([0, 0]), 10).id;
    const [b1, b2] = [line(band, [-15, 3], [15, 3]).id, line(band, [-15, -3], [15, -3]).id];
    const bands = findProfiles(band).profiles;
    const middle = bands.findIndex((p) => outerCurves(p).filter((x) => x === bc).length === 2);
    expect(profileByCurves(bands.map(outerCurves), [bc, b1, bc, b2])).toEqual({ index: middle });
    expect(namingPicks(bands)[middle]).toEqual({ curves: outerCurves(bands[middle]!) });

    // Value: protects=upstream profile_by_curves' tie-break: where two regions have the same set of curves, the one whose
    // loop has exactly the listed pieces wins; fails_when=the exact-pieces filter is dropped or compares sets (both
    // picks below come back {several: 2}, and namingPicks hands both regions a point); why_new=the band above matches
    // one region by its set, so the tie-break never ran; seam=none.
    // Two chords that meet beyond the disc: the band inside it (the circle twice) and the wedge outside (the circle once)
    // are both bounded by the circle and the two chords.
    const wedge = emptySketch();
    const wc = addCircle(wedge, at([0, 0]), 10).id;
    const [w1, w2] = [line(wedge, [-15, 4], [25, 0]).id, line(wedge, [-15, -4], [25, 0]).id];
    const wf = findProfiles(wedge).profiles;
    const wo = wf.map(outerCurves);
    const ws = wf.map((p) => ({ outer: loopPolyline(p.outer), holes: p.holes.map(loopPolyline), area: p.area }));
    const inner = profileAtPoint(ws, [0, 0]), outer = profileAtPoint(ws, [20, 0]);
    expect([inner, outer].every((i) => i >= 0) && inner !== outer).toBe(true);
    expect(profileByCurves(wo, [wc, w1, w2])).toEqual({ index: outer });
    expect(profileByCurves(wo, [w2, wc, w1, wc])).toEqual({ index: inner });
    expect([namingPicks(wf)[inner], namingPicks(wf)[outer]]).toEqual([{ curves: wo[inner] }, { curves: wo[outer] }]);

    // A disc inside a plate: a point in the disc names the disc, not the plate round it.
    const plate = emptySketch();
    polygon(plate, [[0, 0], [40, 0], [40, 30], [0, 30]]);
    addCircle(plate, at([20, 15]), 5);
    const pp = findProfiles(plate).profiles;
    const ps = pp.map((p) => ({ outer: loopPolyline(p.outer), holes: p.holes.map(loopPolyline), area: p.area }));
    expect(pp[profileAtPoint(ps, [20, 15])]!.holes).toHaveLength(0);
    expect(pp[profileAtPoint(ps, [2, 2])]!.holes).toHaveLength(1);
    expect(namingPicks(pp).every((p) => "curves" in p)).toBe(true);
  });
});

// Upstream #38069. A second line on a side that starts a hair from where a circle touches it cuts the side and the circle
// both there, and at the touch: the two pieces between are one, or the walk round the disc finds no way through.
describe("a circle touching a side that has a second line on it", () => {
  type Drawn = readonly ["line", Vec2, Vec2] | readonly ["circle", Vec2, number];
  const rectangleWith = (lo: Vec2, hi: Vec2, drawn: readonly Drawn[]): SketchModel => {
    const m = emptySketch();
    polygon(m, [lo, [hi[0], lo[1]], hi, [lo[0], hi[1]]]);
    for (const d of drawn) d[0] === "line" ? line(m, d[1], d[2]) : addCircle(m, at(d[1]), d[2]);
    return m;
  };
  /** The regions at these points have these areas. */
  const areasAt = (m: SketchModel, want: readonly (readonly [Vec2, number])[], what: string) => {
    const found = findProfiles(m).profiles;
    const shapes = found.map((p) => ({ outer: loopPolyline(p.outer), holes: p.holes.map(loopPolyline), area: p.area }));
    for (const [p, area] of want) expect(Math.abs((found[profileAtPoint(shapes, p)]?.area ?? NaN) - area), `${what}, at ${p.join(", ")}`).toBeLessThan(1e-4);
  };

  // The cap over the line is under 3e-8 mm², and pieces that join up to 3e-6 mm apart change an area by up to 7e-5 mm².
  it("keeps the disc wherever the second line starts (a_line_ending_where_a_circle_touches_a_side_keeps_the_disc)", () => {
    const disc = Math.PI * 16;
    for (const rise of [3e-6, 1e-6, 0, -3e-6]) {
      for (const start of [10, 10.0015, 9.998, 10.004]) {
        const circle: Drawn = ["circle", [10, 16 + rise], 4], second: Drawn = ["line", [start, 20], [40, 20]];
        for (const drawn of [[circle, second], [second, circle]]) {
          areasAt(rectangleWith([0, 0], [40, 20], drawn), [[[10, 13], disc], [[30, 5], 800 - disc]], `rise ${rise}, start ${start}, ${drawn[0]![0]} first`);
        }
      }
    }
  });

  // By hand, with half the disc h = pi r² / 2. Upstream misses the left half disc in both, NuoCAD finds it.
  it("keeps the regions beside a line down from the touch (a_second_line_starting_before_a_touch_keeps_the_region_beside_the_circle)", () => {
    const cases = [
      { lo: [0, 0], hi: [6.711, 2.2], touch: 5.900222482760112, r: 0.3422, y: 1.8578, start: 5.89954953470425, left: 12.79654789, right: 1.59976897 },
      { lo: [-222.44740646058426, -178.90402351922955], hi: [-216.94740646058426, -173.30402351922956], touch: -220.6371239522649, r: 0.9302, y: -174.23422351922954, start: -220.63806191371893, left: 8.7784159, right: 19.30325181 },
    ] as const;
    for (const c of cases) {
      const down: Drawn = ["line", [c.touch, c.hi[1]], [c.touch, c.lo[1]]], second: Drawn = ["line", [c.start, c.hi[1]], c.hi], circle: Drawn = ["circle", [c.touch, c.y], c.r];
      const half = (Math.PI * c.r * c.r) / 2;
      for (const drawn of [[down, second, circle], [second, circle, down], [second, down, circle]]) {
        const m = rectangleWith(c.lo, c.hi, drawn);
        areasAt(m, [[[c.lo[0] + 0.1, c.lo[1] + 0.1], c.left], [[c.hi[0] - 0.1, c.lo[1] + 0.1], c.right], [[c.touch + c.r / 2, c.y], half], [[c.touch - c.r / 2, c.y], half]], `r ${c.r}`);
      }
    }
  });

  // Joining the pieces here would run the plate into the disc, so they stay apart: the plate less the disc is
  // 6.6 x 3.1 - pi x 0.7121². The disc is not found, upstream neither.
  it("keeps the plate where joining would lose it (two_lines_starting_beside_a_touch_keep_the_plate_around_the_disc)", () => {
    const circle: Drawn = ["circle", [2.3612530231031177, 2.3878999381447366], 0.7121];
    const first: Drawn = ["line", [2.3606011143124768, 3.099999928051718], [6.6, 3.099999954742438]], second: Drawn = ["line", [2.3595725346672554, 3.1], [2.3683740355847154, 3.1]];
    for (const drawn of [[circle, first, second], [first, second, circle]]) areasAt(rectangleWith([0, 0], [6.6, 3.1], drawn), [[[5, 1], 6.6 * 3.1 - Math.PI * 0.7121 ** 2]], drawn[0]![0]);
  });

  it("settles each touch on its own (a_touch_that_would_lose_a_region_leaves_the_other_touch_its_disc)", () => {
    const left: Drawn[] = [["line", [10, 20], [15, 20]], ["circle", [10, 16.000003], 4]];
    const right: Drawn[] = [["line", [30, 20], [30, 0]], ["line", [29.9993, 20], [35, 20]], ["circle", [30, 16], 4]];
    for (const drawn of [[...left, ...right], [...right, ...left]]) {
      areasAt(rectangleWith([0, 0], [40, 20], drawn), [[[10, 13], 16 * Math.PI], [[20, 5], 600 - 24 * Math.PI], [[38, 5], 200 - 8 * Math.PI]], drawn[0]![0]);
    }
  });

  // It leaves the line at one end and comes back at the other. (Its area is short: the line and the arc are cut at the
  // foot of the arc's top, which lies within the cutting tolerance of both.)
  it("keeps a flat arc over its chord as a region (a_flat_arc_over_its_chord_stays_a_region)", () => {
    const rise = 8e-6;
    for (const half of [0.5, 2]) {
      const m = emptySketch(), r = (half * half + rise * rise) / (2 * rise);
      const a = addPoint(m, [-half, 0]), b = addPoint(m, [half, 0]);
      addLine(m, a.id, b.id);
      addArc(m, at([0, rise - r]), { pos: b.pos, ref: b.id }, { pos: a.pos, ref: a.id });
      const found = findProfiles(m);
      expect(found.profiles, `half ${half}`).toHaveLength(1);
      expect(found.touches).toBeUndefined();
    }
  });
});

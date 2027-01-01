// Profile finding where curve ends nearly meet (src/sketch/profiles.ts), against upstream's crates/sketch/src/tests.rs at
// 578451de: the end-to-end joins (ENDPOINT_JOIN_TOL, 1e-4 mm), tangent joins held by point-on-curve constraints (#14256),
// and the fixes found at 22aa00d0, 122f1135 and since (#15560, #16566, #17479, #16607, #14520, #10521, #12612, #18214).
// Each sketch is upstream's test sketch, point for point; the expected areas and tolerances are upstream's.

import { describe, expect, it } from "vitest";
import type { Profile, ProfileLoop, Vec2 } from "../src/kernel/types.js";
import { addArc, addCircle, addLine, addLineAt, addPoint, emptySketch, pointById, type SketchModel } from "../src/sketch/model.js";
import { findProfiles, outerCurves } from "../src/sketch/profiles.js";
import { expectClose, kernel } from "./support.js";

const at = (pos: Vec2) => ({ pos });
/** Upstream's add_point: a point of its own. */
const pt = (m: SketchModel, x: number, y: number) => addPoint(m, [x, y]).id;
/** Upstream's add_line_pts: a line between existing points. */
const linePts = (m: SketchModel, a: string, b: string) => addLine(m, a, b).id;
/** Upstream's add_arc(centre, start, end, [None, start?, end?]): counter-clockwise from start to end, each end an existing
 *  point or a new one at the position given. */
function arc(m: SketchModel, c: Vec2, s: Vec2 | string, e: Vec2 | string): string {
  const end = (x: Vec2 | string) => (typeof x === "string" ? { pos: pointById(m, x).pos, ref: x } : { pos: x, ref: addPoint(m, x).id });
  return addArc(m, at(c), end(s), end(e)).id;
}

/** Whether every segment of a loop starts where the one before it ends, within `tol`. */
function closed(loop: ProfileLoop, tol: number): boolean {
  const segs = loop.segments;
  if (segs.length === 1 && segs[0]!.kind === "circle") return true;
  return segs.every((s, i) => {
    const next = segs[(i + 1) % segs.length]!;
    if (s.kind === "circle" || next.kind === "circle") return false;
    return Math.hypot(s.to[0] - next.from[0], s.to[1] - next.from[1]) <= tol;
  });
}
const allClosed = (ps: readonly Profile[], tol: number) => ps.every((p) => closed(p.outer, tol) && p.holes.every((h) => closed(h, tol)));
const summary = (ps: readonly Profile[]) => ps.map((p) => `${outerCurves(p).join(",")}: ${p.area}`).join("; ");

/** Upstream tangent_joint_end_plate: the end plate of #14256, an outline whose 25 mm arc meets a horizontal and a vertical
 *  line tangentially, each joint held by two point-on-curve constraints instead of one shared point, the solver leaving
 *  the arc's ends 5e-5 mm and 2.25e-4 mm from the lines' ends. The horizontal line is raised by `lift`. */
function tangentJointEndPlate(lift: number): SketchModel {
  const m = emptySketch();
  const kneeX = Math.sqrt(50 ** 2 - 11.125 ** 2);
  const topLeft = pt(m, -14, 90), topRight = pt(m, 14, 90), shoulder = pt(m, 14, 48), knee = pt(m, kneeX, 11.125);
  const rightTop = pt(m, 90, 11.125), rightBottom = pt(m, 90, -11.125), stepBottom = pt(m, 25, -11.125), stepTop = pt(m, 25, 0);
  const arcStart = pt(m, 24.999999999949498, 5.025035674136865e-5), arcEnd = pt(m, 0.0002252128472149822, 24.999999999324313);
  const ledgeRight = pt(m, 0, 25 + lift), ledgeLeft = pt(m, -14, 25 + lift);
  linePts(m, topLeft, topRight);
  linePts(m, topRight, shoulder);
  arc(m, [0, 0], knee, shoulder);
  linePts(m, rightTop, knee);
  linePts(m, rightBottom, rightTop);
  linePts(m, stepBottom, rightBottom);
  linePts(m, stepTop, stepBottom);
  arc(m, [0, 0], arcStart, arcEnd);
  linePts(m, ledgeLeft, ledgeRight);
  linePts(m, topLeft, ledgeLeft);
  return m;
}

/** The ring of upstream's cap tests: sides from y = `bottom` to 0, corners of radius 6, top line at y = 6. Returns the
 *  ring's points and curves. */
function ring(m: SketchModel, bottom: number) {
  const bl = pt(m, 0, bottom), left = pt(m, 0, 0), leftTop = pt(m, 6, 6);
  const rightTop = pt(m, 94, 6), right = pt(m, 100, 0), br = pt(m, 100, bottom);
  const side = linePts(m, bl, left);
  const corner = arc(m, [6, 0], leftTop, left);
  const top = linePts(m, leftTop, rightTop);
  arc(m, [94, 0], right, rightTop);
  linePts(m, right, br);
  linePts(m, br, bl);
  return { left, right, leftTop, rightTop, side, corner, top };
}

describe("profiles whose curve ends nearly meet", () => {
  // Value: protects=upstream profiles_join_line_and_arc_ends_that_lie_on_each_other_at_a_tangent_joint (#14256): ends
  // up to 1e-3 mm apart join when each lies on the other curve's line or circle, so the end plate is one closed profile
  // of its ten curves; fails_when=only coincident ends join (the outline stays open and Extrude cannot pick it) or ends
  // join however far off each other's carrier they lie (a 2.5e-4 mm gap 1e-5 mm off the circle would close); why_new=
  // guide §8 listed the 1e-4 mm and tangent joins as not ported; seam=none; no_claim=the solver's own residual.
  it("joins a line's and an arc's ends that lie on each other at a tangent joint (#14256)", () => {
    const ps = findProfiles(tangentJointEndPlate(0)).profiles;
    expect(ps, summary(ps)).toHaveLength(1);
    expect(closed(ps[0]!.outer, 1e-9)).toBe(true);
    expect(outerCurves(ps[0]!)).toHaveLength(10);
    // The polygon through the corners, plus the segment the 50 mm arc adds, less the quarter disc's segment the 25 mm
    // arc takes away.
    const kneeX = Math.sqrt(50 ** 2 - 11.125 ** 2);
    const corners: Vec2[] = [[25, -11.125], [90, -11.125], [90, 11.125], [kneeX, 11.125], [14, 48], [14, 90], [-14, 90], [-14, 25], [0, 25], [25, 0]];
    const polygon = corners.reduce((s, [x0, y0], i) => {
      const [x1, y1] = corners[(i + 1) % corners.length]!;
      return s + x0 * y1 - x1 * y0;
    }, 0) / 2;
    const segment = (r: number, sweep: number) => ((r * r) / 2) * (sweep - Math.sin(sweep));
    const area = polygon + segment(50, Math.atan2(48, 14) - Math.atan2(11.125, kneeX)) - segment(25, Math.PI / 2);
    expectClose(ps[0]!.area, area, 1e-6 / area);
    // Raised 1e-5 mm, the line's end is off the arc's circle and the arc's end off the line: the 2.5e-4 mm gap is a real
    // one and the outline stays open.
    expect(findProfiles(tangentJointEndPlate(1e-5)).profiles).toHaveLength(0);
  });

  // Value: protects=upstream profiles_join_unconstrained_nearby_line_arc_endpoints (ENDPOINT_JOIN_TOL): a line's and
  // an arc's ends 4e-5 mm apart, tied by no constraint, are one corner of the slot; fails_when=ends join only within
  // 1e-6 mm (the slot stays open); why_new=guide §8 listed the 1e-4 mm joins as not ported; seam=none; no_claim=none.
  it("joins a line's and an arc's ends 4e-5 mm apart", () => {
    const m = emptySketch();
    const bottomLeft = pt(m, 0, 0), bottomRight = pt(m, 20, 0);
    const arcStart = pt(m, 20.00004, 5 - Math.sqrt(25 - 0.00004 ** 2)), topRight = pt(m, 20, 10), topLeft = pt(m, 0, 10);
    linePts(m, bottomLeft, bottomRight);
    arc(m, [20, 5], arcStart, topRight);
    linePts(m, topRight, topLeft);
    arc(m, [0, 5], topLeft, bottomLeft);
    void bottomRight;
    const ps = findProfiles(m).profiles;
    expect(ps, summary(ps)).toHaveLength(1);
    expect(closed(ps[0]!.outer, 1e-6)).toBe(true);
    expect(Math.abs(ps[0]!.area - (200 + Math.PI * 25))).toBeLessThan(1e-6);
  });

  // Value: protects=the join's bounds: two lines' ends join within 1e-4 mm whichever way they miss, and lines never join
  // as touching curves, so a 2e-4 mm gap stays open; fails_when=ends join only within 1e-6 mm, or lines join up to the
  // tangent tolerance; why_new=guide §8; seam=none; no_claim=none.
  it("joins two lines' ends within 1e-4 mm and leaves a 2e-4 mm gap open", () => {
    for (const [gap, want] of [[5e-5, 1], [2e-4, 0]] as const) {
      const m = emptySketch();
      const a = pt(m, 0, 0), b = pt(m, 20, 0), c = pt(m, 20, 10), d = pt(m, 0, 10);
      linePts(m, a, b);
      linePts(m, b, c);
      linePts(m, c, d);
      // The left side's top end misses the top side's end along the top side (it lies on the top side's line).
      linePts(m, pt(m, -gap, 10), a);
      void d;
      const ps = findProfiles(m).profiles;
      expect(ps, `gap ${gap}: ${summary(ps)}`).toHaveLength(want);
      if (want) {
        expect(Math.abs(ps[0]!.area - 200)).toBeLessThan(1e-3);
        expect(allClosed(ps, 1e-9)).toBe(true);
      }
    }
  });

  // Value: protects=upstream a_cap_whose_arcs_leave_a_ring_along_its_sides_closes_a_profile (#15560): a cap's arc and
  // the ring's corner arc leave the ring's side along one tangent apart only by round-off, and the cap's other arc ends a
  // hair short of its top line's end; the band between cap and ring closes either way round; fails_when=round-off picks
  // the turn at the shared corner, or the short arc's end cuts the line into a piece from the corner to itself;
  // why_new=TODOS "Profile detection fixes" at 22aa00d0; seam=none; no_claim=none.
  it("closes a band whose cap arcs leave a ring along its sides (#15560)", () => {
    for (const lift of [1e-6, -1e-6]) {
      const m = emptySketch();
      const r = ring(m, -100);
      const capLeft = pt(m, 15, 15), capRight = pt(m, 85, 15);
      const capArc = arc(m, [15, lift], capLeft, r.left);
      linePts(m, capRight, capLeft);
      const short: Vec2 = [85 + 2e-5, Math.sqrt(225 - 4e-10)];
      arc(m, [85, 0], r.right, short);
      const ps = findProfiles(m).profiles;
      const band = ps.find((p) => outerCurves(p).includes(capArc));
      expect(band, `lift ${lift}: ${summary(ps)}`).toBeDefined();
      // The cap less the ring's rounded top: 70 x 15 + two quarter discs of 15 - (88 x 6 + two of 6).
      const want = 70 * 15 + (Math.PI * 225) / 2 - (88 * 6 + (Math.PI * 36) / 2);
      expect(Math.abs(band!.area - want), `lift ${lift}`).toBeLessThan(1e-3);
      expect(allClosed(ps, 1e-6), `lift ${lift}`).toBe(true);
    }
  });

  // Value: protects=upstream tangent_corner_arcs_keep_their_shared_corner (#16607): two corner arcs leaving their shared
  // corner along one tangent, 1e-10 of round-off apart there, keep the corner where the sketch's points are; fails_when=
  // the corner moves to the circles' intersection (4.5e-5 mm along the tangent); why_new=TODOS at 122f1135; seam=none;
  // no_claim=none.
  it("keeps the corner where two tangent arcs meet (#16607)", () => {
    const g = 1e-10;
    const m = emptySketch();
    const bigTop = pt(m, 15, 15), smallTop = pt(m, 6, 6 + g), rightLow = pt(m, 30, 6 + g), rightHigh = pt(m, 30, 15);
    arc(m, [15, 0], bigTop, [0, 0]);
    arc(m, [6, 0], smallTop, [-g, 0]);
    linePts(m, smallTop, rightLow);
    linePts(m, rightLow, rightHigh);
    linePts(m, rightHigh, bigTop);
    const ps = findProfiles(m).profiles;
    const band = ps.find((p) => outerCurves(p).length === 5);
    expect(band, summary(ps)).toBeDefined();
    const starts = band!.outer.segments.map((s) => (s.kind === "circle" ? s.center : s.from));
    const corner = starts.reduce((a, b) => (b[0] < a[0] ? b : a));
    expect(Math.abs(corner[0])).toBeLessThan(1e-9);
    expect(Math.abs(corner[1])).toBeLessThan(1e-9);
    expect(closed(band!.outer, 1e-9)).toBe(true);
  });

  // Value: protects=upstream two_caps_leaving_one_line_along_its_direction_each_close_a_profile (#16566): three curve
  // ends a few 1e-5 mm apart at a line's end (the line and two caps' arcs) are one corner, and the arc leaving 7e-6 rad off
  // the line still turns by its curvature; fails_when=only mutually nearest ends join (the third cuts the others a hair
  // from the corner) or tangents only within 1e-6 rad are ordered by curvature; why_new=TODOS at 122f1135; seam=none;
  // no_claim=none.
  it("closes the regions under two caps leaving one line (#16566)", () => {
    for (const tilt of [0, 1e-7, 5e-6]) {
      const m = emptySketch();
      const r = ring(m, -50);
      // The caps' top line at y = 15. On the right it runs 1.8e-4 mm past the narrow arc's end, which lies on it, and the
      // wide arc ends 1e-5 mm short of the line's end.
      const topLeft = pt(m, 15, 15), topRight = pt(m, 85 + 1.8e-4, 15);
      linePts(m, topRight, topLeft);
      const wideRight = pt(m, 85 + 1.7e-4, 14.999999999036667);
      arc(m, [85, 0], r.right, wideRight);
      const narrowRight = pt(m, 85, 15);
      arc(m, [85, 6], r.rightTop, narrowRight);
      // The wide arc on the left: its centre `d` right of and below the round one, its tangent at the line's end `tilt`
      // down from the line; it starts at a point of its own on the line's end.
      const d = tilt * 15;
      const wideStart = pt(m, 15, 15);
      arc(m, [15 + d, -d], wideStart, r.left);
      // The narrow arc on the left starts 2e-5 mm past the line's end, on its line.
      const narrowStart = pt(m, 15 - 2e-5, 15), narrowEnd = pt(m, 6 - 2e-5, 6);
      const narrow = arc(m, [15 - 2e-5, 6], narrowStart, narrowEnd);
      const ps = findProfiles(m).profiles;
      const under = ps.find((p) => outerCurves(p).includes(r.top) && outerCurves(p).includes(narrow));
      expect(under, `tilt ${tilt}: ${summary(ps)}`).toBeDefined();
      // 70 x 9 and two quarter discs of radius 9 (the line past the narrow arc adds nothing).
      expect(Math.abs(under!.area - (70 * 9 + (Math.PI * 81) / 2)), `tilt ${tilt}`).toBeLessThan(1e-3);
      // The ring, the region under the narrow cap and the two slivers between the caps.
      expect(ps, `tilt ${tilt}: ${summary(ps)}`).toHaveLength(4);
      expect(allClosed(ps, 1e-6), `tilt ${tilt}`).toBe(true);
    }
  });

  // Value: protects=upstream circle_touching_two_caps_corner_closes_the_regions_there (#17479): a circle touching a cap's
  // arc and top line where they meet, its left point the ring's corner; the regions left of it and its two halves close;
  // fails_when=the corner's three ends do not join, or the circle's touch there is not a cut; why_new=TODOS at 122f1135;
  // seam=none; no_claim=none.
  it("closes the regions where a circle touches the corner of a cap (#17479)", () => {
    for (const [e, tilt] of [[0, 0], [8e-5, 0], [8e-5, 5.5e-6]] as const) {
      const m = emptySketch();
      const r = ring(m, -50);
      const topLeft = pt(m, 15, 15), topRight = pt(m, 85, 15);
      linePts(m, topRight, topLeft);
      const d = tilt * 15;
      const cap = arc(m, [15 + d, -d], topLeft, r.left);
      arc(m, [85, 0], r.right, topRight);
      const radius = 9 - e;
      const circle = addCircle(m, at([15, 6 + e]), radius).id;
      const ps = findProfiles(m).profiles;
      const has = (p: Profile, ids: string[]) => ids.every((id) => outerCurves(p).includes(id));
      expect(ps.some((p) => has(p, [cap, r.corner, circle])), `e ${e} tilt ${tilt}: ${summary(ps)}`).toBe(true);
      const halves = ps.filter((p) => outerCurves(p).every((c) => c === r.top || c === circle) && has(p, [r.top, circle])).map((p) => p.area);
      expect(halves, `e ${e} tilt ${tilt}: ${summary(ps)}`).toHaveLength(2);
      const above = radius * radius * Math.acos(-e / radius) + e * Math.sqrt(radius * radius - e * e);
      expect(halves.some((a) => Math.abs(a - above) < 1e-3), `e ${e} tilt ${tilt}: ${halves}`).toBe(true);
      expect(ps, `e ${e} tilt ${tilt}: ${summary(ps)}`).toHaveLength(5);
      expect(allClosed(ps, 1e-6), `e ${e} tilt ${tilt}`).toBe(true);
    }
  });

  // Value: protects=upstream profiles_ignore_near_zero_arcs_left_by_a_split_at_a_touching_line (#14520): arcs of 3e-5 and
  // 1e-5 mm beside a corner where a line touches the circle are a point, not a hairline face that hides the profile;
  // fails_when=the short pieces stay edges; why_new=TODOS at 22aa00d0; seam=none; no_claim=none.
  it("treats pieces shorter than the join tolerance beside each other as a point (#14520)", () => {
    const m = emptySketch();
    const bottomLeft = pt(m, -0.6213203435596425, -1.5), bottomRight = pt(m, 0.6213203435596425, -1.5);
    const right = pt(m, 1.0606601717798214, -1.0606601717798212), corner = pt(m, -1.0606821956789731, -1.060638147870911);
    const sliver = pt(m, -1.0606633888849604, -1.0606569546649243), sliverEnd = pt(m, -1.060656954688482, -1.0606633888614028);
    linePts(m, bottomLeft, bottomRight);
    linePts(m, bottomRight, right);
    linePts(m, bottomLeft, corner);
    arc(m, [0, 0], right, corner);
    arc(m, [0, 0], corner, sliver);
    arc(m, [0, 0], sliver, sliverEnd);
    // The 270-degree sector and the polygon from the centre through the four line ends.
    const ps = findProfiles(m).profiles;
    expect(ps, summary(ps)).toHaveLength(1);
    expectClose(ps[0]!.area, 0.75 * Math.PI * 1.5 * 1.5 + 1.8639610306789276, 1e-6);
  });

  // Value: protects=a corner whose ends are joined closes whichever line overshoots: upstream's
  // profiles_keep_a_lone_short_piece_open (#14520 review) leaves upstream's square open, but only because the left side
  // starts where it overshoots; drawn the other way round (or with the top side overshooting) upstream closes it, with
  // the stub in its outline (probed against upstream at 578451de). NuoCAD joins the ends and closes it both ways;
  // fails_when=an overshoot within the join distance opens the corner, or the outcome depends on the lines' direction;
  // why_new=the 1e-4 mm joins; seam=none; no_claim=upstream's result for its own square (a recorded deviation).
  it("closes a corner a line overshoots within the join distance, whichever way it is drawn", () => {
    // Upstream's square: its top-left ends miss by 3e-5 mm, the left side running past the top side's end.
    const m = emptySketch();
    const bottomLeft = pt(m, 0, 0), bottomRight = pt(m, 10, 0), rightBottom = pt(m, 10.00005, 0), topRight = pt(m, 10, 10);
    const topLeft = pt(m, 0, 10), leftTop = pt(m, 0, 10.00003), leftBottom = pt(m, 0, 0.00004);
    linePts(m, bottomLeft, bottomRight);
    linePts(m, rightBottom, topRight);
    linePts(m, topRight, topLeft);
    linePts(m, leftTop, leftBottom);
    for (const [name, sk] of [["upstream's square", m], ["left side upward", overshoot(false)], ["left side downward", overshoot(true)]] as const) {
      const ps = findProfiles(sk).profiles;
      expect(ps, `${name}: ${summary(ps)}`).toHaveLength(1);
      expect(Math.abs(ps[0]!.area - 100), name).toBeLessThan(1e-3);
      expect(allClosed(ps, 1e-9), name).toBe(true);
    }
  });

  // Value: protects=upstream a_circle_drawn_twice_is_one_hole (#10521): two circles on top of each other inside a ring are
  // one hole of it, so the ring keeps the disc less that hole once; fails_when=each copy is a hole (the ring loses a
  // second disc); why_new=TODOS at 22aa00d0; seam=none; no_claim=none.
  it("counts a circle drawn twice as one hole (#10521)", () => {
    for (const twin of [1.6, 1.6 + 8.9e-11, 1.6 - 8.9e-11]) {
      const m = emptySketch();
      const inner = addCircle(m, at([0, 0]), 1.6).id;
      const copy = addCircle(m, at([0, 0]), twin).id;
      const middle = addCircle(m, at([0, 0]), 3.25).id;
      const outer = addCircle(m, at([0, 0]), 4).id;
      const ps = findProfiles(m).profiles;
      const disc = (r: number) => Math.PI * r * r;
      const of = (c: string) => ps.find((p) => outerCurves(p).length === 1 && outerCurves(p)[0] === c);
      expectClose(of(inner)!.area, disc(1.6), 1e-6);
      expectClose(of(copy)!.area, disc(1.6), 1e-6);
      expect(of(middle)!.holes, `radius ${twin}`).toHaveLength(1);
      expectClose(of(middle)!.area, disc(3.25) - disc(1.6), 1e-6);
      expectClose(of(outer)!.area, disc(4) - disc(3.25), 1e-6);
    }
  });

  // Value: protects=upstream a_spline_ending_where_two_lines_cross_a_circle_does_not_stop_the_cut (#18214), its circle
  // and two lines, the spline drawn as lines that end on the circle 3e-5 mm from where each line crosses it: the circle's
  // inside is still the two sectors the issue reports; fails_when=a third curve's end beside a crossing stops the two
  // curves cutting each other there (the disc stays whole, 13.5918); why_new=upstream bf19b96d1 since the pin; seam=none;
  // no_claim=the spline itself (package 1 ports splines).
  it("cuts a circle where two lines cross it beside a third curve's ends (#18214)", () => {
    const m = emptySketch();
    const r = 2.08;
    addCircle(m, at([0, 0]), r);
    const ends: Vec2[] = [[-2.3016510816076967, 1.5428434089881773], [1.440261156344587, 2.367194814046595]];
    for (const e of ends) line(m, [0, 0], e);
    // The band's ends: on the circle 3e-5 mm round from each crossing, out radially, and round the bottom.
    const [p, q] = ends.map((e, k) => {
      const t = Math.atan2(e[1], e[0]) + (k ? -1 : 1) * (3e-5 / r);
      return [Math.cos(t), Math.sin(t)] as Vec2;
    }) as [Vec2, Vec2];
    const path: Vec2[] = [[p[0] * r, p[1] * r], [p[0] * 6, p[1] * 6], [-6, -8], [8, -8], [q[0] * 6, q[1] * 6], [q[0] * r, q[1] * r]];
    for (let k = 0; k + 1 < path.length; k++) line(m, path[k]!, path[k + 1]!);
    const areas = findProfiles(m).profiles.map((x) => x.area);
    expect(areas, `${areas}`).toHaveLength(3);
    for (const want of [3.3029, 10.2889]) expect(areas.some((a) => Math.abs(a - want) < 1e-4), `no sector of ${want}: ${areas}`).toBe(true);
  });

  // Value: protects=upstream regions_sharing_an_arc_whose_tangent_end_is_split_merge_without_a_slit (#12612), as NuoCAD
  // extrudes: two regions either side of an arc that ends where it touches a line tangentially, 5e-5 mm off it as a solve
  // leaves it, extruded together are one block with no slit; fails_when=the corner's ends stay apart (the arc dangles and
  // the corner region is lost) or the fused body keeps the arc's wall; why_new=TODOS at 22aa00d0; seam=kernel;
  // no_claim=upstream's merge_regions (NuoCAD fuses the extruded profiles in the kernel instead).
  it("extrudes two regions either side of an arc split at its tangent end as one block (#12612)", () => {
    const delta = 5e-6; // radians on r 10: 5e-5 mm
    const m = emptySketch();
    // A square whose left and bottom sides end where a quarter circle about its corner meets them; the arc ends 5e-5 mm
    // round from the bottom sides' shared end.
    const o = pt(m, 0, 0), mid = pt(m, 10, 0), x = pt(m, 20, 0), xy = pt(m, 20, 20), y = pt(m, 0, 20), up = pt(m, 0, 10);
    polygonPts(m, [o, mid, x, xy, y, up]);
    arc(m, [0, 0], [10 * Math.cos(delta), 10 * Math.sin(delta)], up);
    const ps = findProfiles(m).profiles;
    expect(ps, summary(ps)).toHaveLength(2);
    // The corner moves to the arc's end, 5e-5 mm above the bottom side: upstream's 1e-3 mm².
    expect(Math.abs(ps.reduce((s, p) => s + p.area, 0) - 400)).toBeLessThan(1e-3);
    const frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } as const;
    const { body } = kernel.take({ op: "extrude", profiles: ps, frame, extent: { type: "distance", distance: 5, direction: "positive" } });
    expect(Math.abs(kernel.take({ op: "measure", body }).volume_mm3! - 2000)).toBeLessThan(5e-3);
  });

  // Value: protects=profile finding never throws on a fan of lines whose inner ends are spread under the join distance
  // (they join, hairline pieces contract, and a line's pieces can come back to one vertex); fails_when=a contracted line
  // reaches rejoined as a closed loop (TypeError on its missing circle, found by the /ship adversarial bind pass, 12 of
  // 299 fans; the first five of them here); why_new=the joins are new on this branch and main never crashed here; seam=none; no_claim=the fans' regions.
  it("finds the profiles of fans whose inner ends are spread under the join distance without throwing", () => {
    // The fans that threw before the fix (of 2 to 300 lines), and a few that never did.
    for (const n of [2, 3, 12, 107, 111, 157, 191, 194]) {
      const m = emptySketch();
      for (let i = 0; i < n; i++) {
        const t = (2 * Math.PI * i) / n, j = (5e-5 * ((i * 7919) % 97)) / 97;
        line(m, [100 + j * Math.cos(t * 3), 100 + j * Math.sin(t * 3)], [100 + 50 * Math.cos(t), 100 + 50 * Math.sin(t)]);
      }
      expect(() => findProfiles(m), `n ${n}`).not.toThrow();
    }
  });
});

/** A 10 mm square whose left side runs 3e-5 mm past the top side's end, drawn downward or upward. */
function overshoot(down: boolean): SketchModel {
  const m = emptySketch();
  const bl = pt(m, 0, 0), br = pt(m, 10, 0), tr = pt(m, 10, 10), tl = pt(m, 0, 10), over = pt(m, 0, 10.00003);
  linePts(m, bl, br);
  linePts(m, br, tr);
  linePts(m, tr, tl);
  if (down) linePts(m, over, bl);
  else linePts(m, bl, over);
  return m;
}

function line(m: SketchModel, a: Vec2, b: Vec2): string {
  return addLineAt(m, at(a), at(b)).id;
}

function polygonPts(m: SketchModel, ids: readonly string[]): string[] {
  return ids.map((p, k) => addLine(m, p, ids[(k + 1) % ids.length]!).id);
}

// An ellipse (model.ts SketchEllipse: centre, major end, radius across) as planegcs solves it: planegcs's own ellipse,
// given by its centre, a focus and its minor radius, with the model's major end held on the curve and on the axis
// through the centre and the focus. planegcs's internal alignment of a point to an axis end left a degree of freedom over
// and let the focus fall onto the centre when the end moved (measured with 1.3.0, 2026-11-18); these two ordinary
// constraints hold it at five degrees of freedom. When the radius across is the larger one, the major end the user drew
// is planegcs's minor vertex: it is held on the perpendicular bisector of the two foci instead. Hidden primitives are
// tagged `#<ellipse>.<role>`, so a report names none of them.

import type { Vec2 } from "../kernel/types.js";
import { len } from "./curves.js";
import { pointById, type SketchEllipse, type SketchModel } from "./model.js";

type Primitive = Record<string, unknown> & { id: string; type: string };

const hidden = (e: SketchEllipse, role: string) => `#${e.id}.${role}`;

/** Per ellipse id, whether the end the model calls major is planegcs's major vertex: the radius across is not the larger
 *  one. A layout holds that order through a solve (each one's major radius is never below its minor), so the solver
 *  chooses it from what the solve aims at and tries the other one when a solve fails (planegcs.ts). */
export type EllipseLayouts = ReadonlyMap<string, boolean>;

/** What a solve aims ellipse `e` at: its radius across `r` (a driving radius dimension's, a drag target's; else what it
 *  has now) and its major half-axis `a` (where drag targets put its centre and major end; else what it has now). Its
 *  layout and its seeds follow from it. */
export interface EllipseAim {
  readonly r: number;
  readonly a: number;
}

/** An ellipse's layout for what a solve aims it at. An aim within a millionth of a circle takes the major layout, which
 *  seeds a circle as one: the other layout seeds a radius across that is not past the half-axis a tenth past it, and with
 *  nothing pulling it back, a near-circle (a minor point snapped onto the circle, r an ulp past a) kept that 10%. */
export function layoutFor(aim: EllipseAim): boolean {
  return aim.r <= aim.a * (1 + 1e-6);
}

/** The major half-axis's unit direction and length; +x for an axis of no length (degenerateCurve refuses that state,
 *  but no NaN reaches planegcs on the way). */
function axisOf(m: SketchModel, e: SketchEllipse): { c: Vec2; ux: Vec2; a: number } {
  const c = pointById(m, e.center).pos, mj = pointById(m, e.major).pos;
  const a = len(mj[0] - c[0], mj[1] - c[1]);
  return { c, a, ux: a > 1e-12 ? [(mj[0] - c[0]) / a, (mj[1] - c[1]) / a] : [1, 0] };
}

/** The primitives of ellipse `e` in layout `major`, seeded at the shape `aim` asks for: its focus (and the second one when
 *  the drawn major end is planegcs's minor vertex), the ellipse, and what holds the major end. Seeded at its shape now, a
 *  solve across a circle (its radius across its half-axis) stalled at the circle or collapsed its major axis onto the
 *  centre. */
export function ellipsePrims(m: SketchModel, e: SketchEllipse, major: boolean, aim: EllipseAim): Primitive[] {
  const { c, ux } = axisOf(m, e), a = Math.max(aim.a, 1e-9), r = aim.r;
  const on = { id: hidden(e, "on"), type: "point_on_ellipse", p_id: e.major, e_id: e.id };
  if (major) {
    // Aimed at a circle (to a millionth): seeded as one, its focus a hair off the centre so the axis through them has a
    // direction; nothing else holds planegcs's minor radius, so a circle nothing pulls keeps what it is seeded with. Aimed
    // the other way: a tenth inside the axis, so the focus starts well off the centre (near it, it barely moves the
    // curve, and a solve out of a near-circle stalls) and points held on the curve start near it.
    const circle = Math.abs(r - a) <= a * 1e-6;
    const minor = circle || r < a * (1 - 1e-6) ? r : a / 1.1;
    const f = circle ? a * 1e-4 : Math.sqrt(a * a - minor * minor);
    return [
      { id: hidden(e, "f"), type: "point", x: c[0] + ux[0] * f, y: c[1] + ux[1] * f, fixed: false },
      { id: e.id, type: "ellipse", c_id: e.center, focus1_id: hidden(e, "f"), radmin: minor },
      on,
      { id: hidden(e, "axis"), type: "point_on_line_ppp", p_id: e.major, lp1_id: e.center, lp2_id: hidden(e, "f") },
    ];
  }
  // The radius across is planegcs's major radius: past the half-axis (a tenth past it when aimed no further).
  const big = r > a * (1 + 1e-6) ? r : 1.1 * a;
  const f = Math.sqrt(big * big - a * a), vy: Vec2 = [-ux[1], ux[0]];
  return [
    { id: hidden(e, "f"), type: "point", x: c[0] + vy[0] * f, y: c[1] + vy[1] * f, fixed: false },
    { id: hidden(e, "g"), type: "point", x: c[0] - vy[0] * f, y: c[1] - vy[1] * f, fixed: false },
    { id: e.id, type: "ellipse", c_id: e.center, focus1_id: hidden(e, "f"), radmin: a },
    { id: hidden(e, "foci"), type: "p2p_symmetric_ppp", p1_id: hidden(e, "f"), p2_id: hidden(e, "g"), p_id: e.center },
    on,
    { id: hidden(e, "axis"), type: "point_on_perp_bisector_ppp", p_id: e.major, lp1_id: hidden(e, "f"), lp2_id: hidden(e, "g") },
  ];
}

/** Holds the ellipse's radius across at `r` (a radius dimension, a hold, a drag target): planegcs's minor radius in the
 *  major layout, else the distance from the major end to a focus (`tag` names the constraint). The drawn major end is
 *  then planegcs's minor vertex, as far from each focus as planegcs's major radius: a distance that stays one as the
 *  focus nears the centre, where a hidden vertex held on the line through them let a solve collapse the ellipse into a
 *  circle. */
export function ellipseRadiusPrims(e: SketchEllipse, major: boolean, tag: string, r: number, flags: { driving?: boolean; temporary?: boolean }): Primitive[] {
  if (major) return [{ id: tag, type: "equal", param1: { o_id: e.id, prop: "radmin" }, param2: r, ...flags }];
  return [{ id: tag, type: "p2p_distance", p1_id: e.major, p2_id: hidden(e, "f"), distance: r, ...flags }];
}

/** Holds the radii across ellipses `a` and `b` equal (Equal; Mirror ties a copied ellipse to its original so), whatever
 *  layout each is in (ellipseRadiusPrims): two planegcs minor radii are one equal; a minor radius is the other's
 *  distance from its major end to its focus; two such distances are two hidden lines of equal length. `tag` names the
 *  constraint. */
export function ellipseEqualPrims(a: SketchEllipse, aMajor: boolean, b: SketchEllipse, bMajor: boolean, tag: string, driving: boolean): Primitive[] {
  const radmin = (e: SketchEllipse) => ({ o_id: e.id, prop: "radmin" });
  if (aMajor && bMajor) return [{ id: tag, type: "equal", param1: radmin(a), param2: radmin(b), driving }];
  if (aMajor !== bMajor) {
    const [held, free] = aMajor ? [a, b] : [b, a];
    return [{ id: tag, type: "p2p_distance", p1_id: free.major, p2_id: hidden(free, "f"), distance: radmin(held), driving }];
  }
  return [
    { id: `${tag}#a`, type: "line", p1_id: a.major, p2_id: hidden(a, "f") },
    { id: `${tag}#b`, type: "line", p1_id: b.major, p2_id: hidden(b, "f") },
    { id: tag, type: "equal_length", l1_id: `${tag}#a`, l2_id: `${tag}#b`, driving },
  ];
}

/** The radius across ellipse `e` after a solve in layout `major`, from what planegcs solved (its minor radius, or the
 *  major radius its focus and minor radius give). */
export function solvedEllipseRadius(m: SketchModel, e: SketchEllipse, major: boolean, solved: ReadonlyMap<string, Primitive>): number {
  const radmin = solved.get(e.id)?.["radmin"] as number;
  if (major) return radmin;
  const f = solved.get(hidden(e, "f")), c = solved.get(e.center) ?? { x: pointById(m, e.center).pos[0], y: pointById(m, e.center).pos[1] };
  const fx = (f?.["x"] as number) - (c["x"] as number), fy = (f?.["y"] as number) - (c["y"] as number);
  return Math.sqrt(radmin * radmin + fx * fx + fy * fy);
}

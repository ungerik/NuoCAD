// An ellipse (model.ts SketchEllipse: centre, major end, radius across) as planegcs solves it: planegcs's own ellipse,
// given by its centre, a focus and its minor radius, with the model's major end held on the curve and on the axis
// through the centre and the focus. planegcs's internal alignment of a point to an axis end left a degree of freedom over
// and let the focus fall onto the centre when the end moved (measured with 1.3.0, 2026-11-18); these two ordinary
// constraints hold it at five degrees of freedom. When the radius across is the larger one, the major end the user drew
// is planegcs's minor vertex: it is held on the perpendicular bisector of the two foci instead. Hidden primitives are
// tagged `#<ellipse>.<role>`, so a report names none of them.

import type { Vec2 } from "../kernel/types.js";
import { pointById, type SketchEllipse, type SketchModel } from "./model.js";

/** The length of (x, y) as `Math.sqrt` rounds it: `Math.hypot` may differ by an ulp between JavaScript engines, and
 *  these values seed the solver, whose result a recorded step keeps to the last bit. */
const len = (x: number, y: number): number => Math.sqrt(x * x + y * y);

type Primitive = Record<string, unknown> & { id: string; type: string };

const hidden = (e: SketchEllipse, role: string) => `#${e.id}.${role}`;

/** Per ellipse id, whether the end the model calls major is planegcs's major vertex: the radius across is not the larger
 *  one. A layout holds that order through a solve (each one's major radius is never below its minor), so the solver
 *  chooses it from what the solve aims at and tries the other one when a solve fails (planegcs.ts). */
export type EllipseLayouts = ReadonlyMap<string, boolean>;

/** An ellipse's layout for a radius across `r` and a major half-axis `a` (by default, what the model has now). */
export function layoutFor(m: SketchModel, e: SketchEllipse, r = e.r, a?: number): boolean {
  const c = pointById(m, e.center).pos, mj = pointById(m, e.major).pos;
  return r <= (a ?? len(mj[0] - c[0], mj[1] - c[1]));
}

/** The major half-axis's unit direction and length; +x for an axis of no length (degenerateEllipse refuses that state,
 *  but no NaN reaches planegcs on the way). */
function axisOf(m: SketchModel, e: SketchEllipse): { c: Vec2; ux: Vec2; a: number } {
  const c = pointById(m, e.center).pos, mj = pointById(m, e.major).pos;
  const a = len(mj[0] - c[0], mj[1] - c[1]);
  return { c, a, ux: a > 1e-12 ? [(mj[0] - c[0]) / a, (mj[1] - c[1]) / a] : [1, 0] };
}

/** The radius across as the minor layout seeds it: planegcs's major radius, so past the half-axis `a` (twice it when the
 *  ellipse has the other order now). */
function across(e: SketchEllipse, a: number): number {
  return e.r > a * (1 + 1e-6) ? e.r : Math.max(2 * a, 1e-9);
}

/** The primitives of ellipse `e` in layout `major`: its focus (and the second one when the drawn major end is planegcs's
 *  minor vertex), the ellipse, and what holds the major end. */
export function ellipsePrims(m: SketchModel, e: SketchEllipse, major: boolean): Primitive[] {
  const { c, ux, a } = axisOf(m, e);
  const on = { id: hidden(e, "on"), type: "point_on_ellipse", p_id: e.major, e_id: e.id };
  // Seeds consistent with the layout, whatever order the axes have now (the solve moves them to the target): a circle's
  // focus is its centre, so it is kept a hair off it and the axis through them has a direction.
  if (major) {
    // Now the other order: half the axis, so the focus starts well off the centre (a near-circle seed failed to solve).
    const minor = e.r < a * (1 - 1e-6) ? e.r : a / 2;
    const f = Math.sqrt(a * a - minor * minor);
    return [
      { id: hidden(e, "f"), type: "point", x: c[0] + ux[0] * f, y: c[1] + ux[1] * f, fixed: false },
      { id: e.id, type: "ellipse", c_id: e.center, focus1_id: hidden(e, "f"), radmin: minor },
      on,
      { id: hidden(e, "axis"), type: "point_on_line_ppp", p_id: e.major, lp1_id: e.center, lp2_id: hidden(e, "f") },
    ];
  }
  const big = across(e, a);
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
 *  major layout, else the distance from the centre to a hidden major vertex. `tag` names the constraint; extra
 *  primitives take `<tag>#<n>`. */
export function ellipseRadiusPrims(m: SketchModel, e: SketchEllipse, major: boolean, tag: string, r: number, flags: { driving?: boolean; temporary?: boolean }): Primitive[] {
  if (major) return [{ id: tag, type: "equal", param1: { o_id: e.id, prop: "radmin" }, param2: r, ...flags }];
  const { c, ux, a } = axisOf(m, e), vy: Vec2 = [-ux[1], ux[0]], big = across(e, a);
  const v = `${tag}#v`;
  return [
    { id: v, type: "point", x: c[0] + vy[0] * big, y: c[1] + vy[1] * big, fixed: false },
    { id: `${tag}#1`, type: "point_on_ellipse", p_id: v, e_id: e.id },
    { id: `${tag}#2`, type: "point_on_line_ppp", p_id: v, lp1_id: e.center, lp2_id: hidden(e, "f") },
    { id: tag, type: "p2p_distance", p1_id: e.center, p2_id: v, distance: r, ...flags },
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

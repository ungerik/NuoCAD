// Tangency and curvature continuity (upstream Smooth) as planegcs holds them exactly, where a control point spline is in
// them through its end legs (spline.ts endLeg): a clamped B-spline leaves its end along its first leg, and its curvature
// there is zero exactly when its next control point lies on that line too. Upstream's own solver holds every pair by a
// residual over the sampled curve; planegcs has no such constraint, so model.ts (splineRefusal, smoothRefusal) admits
// only the pairs below. The constraint's id tags its first primitive; more take `<id>#<n>`, hidden ones `#<id>.<role>`.
// A fit point spline's end direction depends on every fit point (spline.ts fitEndDirection), which no planegcs primitive
// expresses: a Tangent to it holds the other curve at the direction the solve starts from, and planegcs.ts solves again
// while that direction moves (solveFollowingFitEnds below).

import type { Vec2 } from "../kernel/types.js";
import { curveById, pointById, type SketchArc, type SketchConstraint, type SketchCurve, type SketchModel, type SketchSpline } from "./model.js";
import { endLeg, fitEndDirection, sharedEnd } from "./spline.js";
import { restoreSolveState, saveSolveState } from "./offset.js";

type Primitive = Record<string, unknown> & { id: string; type: string };

const at = (m: SketchModel, id: string): Vec2 => pointById(m, id).pos;

/** An arc's counter-clockwise direction at its point `p`, as planegcs parametrises it. */
function arcDirection(m: SketchModel, a: SketchArc, p: string): Vec2 {
  const c = at(m, a.center), q = at(m, p);
  return [-(q[1] - c[1]), q[0] - c[0]];
}

/** 0 or π, whichever the angle from `u` to `v` is nearer. */
function nearestStraight(u: Vec2, v: Vec2): number {
  return Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])) > Math.PI / 2 ? Math.PI : 0;
}

/** The angle among `base + k·π` nearest `now` (radians). */
function nearestTurn(base: number, now: number): number {
  const k = Math.round((now - base) / Math.PI);
  return base + k * Math.PI;
}

const angleOf = (v: Vec2): number => Math.atan2(v[1], v[0]);

/** The fit point spline of a Tangent and the other curve, with the ends they share; null when neither is a fit point
 *  spline or no end is shared. */
function fitTangent(m: SketchModel, c: SketchConstraint): { fit: SketchSpline; fitEnd: string; other: SketchCurve; otherEnd: string } | null {
  if (c.kind.kind !== "tangent") return null;
  const a = curveById(m, c.kind.a), b = curveById(m, c.kind.b);
  const isFit = (x: SketchCurve): x is SketchSpline => x.type === "spline" && !x.control;
  if (!isFit(a) && !isFit(b)) return null;
  const shared = sharedEnd(m, a, b);
  if (!shared) return null;
  return isFit(a) ? { fit: a, fitEnd: shared.a, other: b, otherEnd: shared.b } : { fit: b as SketchSpline, fitEnd: shared.b, other: a, otherEnd: shared.a };
}

/** The vector of the other curve that the fit spline's direction holds, from its points: a line's own direction, an arc's
 *  radius at the shared end (square to its direction there), a control point spline's end leg. */
function heldVector(m: SketchModel, other: SketchCurve, otherEnd: string): { from: string; to: string; square: boolean } {
  if (other.type === "line") return { from: other.start, to: other.end, square: false };
  if (other.type === "arc") return { from: other.center, to: otherEnd, square: true };
  if (other.type === "spline" && other.control) {
    const leg = endLeg(other, otherEnd);
    return { from: leg.end, to: leg.next, square: false };
  }
  throw new RangeError("a fit point spline is held tangent to a line, an arc or a control point spline");
}

/** The vector between two points (from `from` to `to`). */
const vectorOf = (m: SketchModel, from: string, to: string): Vec2 => [at(m, to)[0] - at(m, from)[0], at(m, to)[1] - at(m, from)[1]];

/** The spline's chord at its shared end: from that end to its next fit point. */
function endChord(t: FitTangent): { from: string; to: string } {
  const pts = t.fit.points;
  return t.fitEnd === pts[0] ? { from: pts[0]!, to: pts[1]! } : { from: pts.at(-1)!, to: pts.at(-2)! };
}

/** Where a turn pass stands on a fit point spline Tangent: `x`, the angle from the spline's end chord to the other
 *  curve's held vector; `want`, the angle that would put the other curve along the spline's end direction (the chord's
 *  angle to that direction, plus a quarter turn for an arc's radius), nearest `x`. The Tangent holds when they agree. */
function turnReading(m: SketchModel, t: FitTangent): { x: number; want: number } | null {
  const dir = fitEndDirection(m, t.fit, t.fitEnd);
  if (!dir) return null;
  const v = heldVector(m, t.other, t.otherEnd), chord = endChord(t);
  const c = angleOf(vectorOf(m, chord.from, chord.to));
  const d = angleOf(vectorOf(m, v.from, v.to)) - c;
  const x = Math.atan2(Math.sin(d), Math.cos(d));
  return { x, want: nearestTurn(angleOf(dir) - c + (v.square ? Math.PI / 2 : 0), x) };
}

/** Tangent with a fit point spline at the end they share. Ordinarily the other curve's held vector at the spline's
 *  direction there as the solve starts (or square to it for an arc), along or against it as it stands now. In a turn
 *  pass (`turn` names the constraint: solveFollowingFitEnds, when the other curve cannot turn alone) the angle between
 *  the spline's end chord and that vector instead, so the spline turns its end too, as upstream's residual over the
 *  curve moves both. */
function fitTangentPrims(m: SketchModel, c: SketchConstraint, driving: boolean, turn?: ReadonlyMap<string, number>): Primitive[] {
  const t = fitTangent(m, c);
  if (!t) return [];
  const v = heldVector(m, t.other, t.otherEnd);
  const angle = turn?.get(c.id);
  if (angle !== undefined) {
    const chord = endChord(t);
    return [{ id: c.id, type: "l2l_angle_pppp", l1p1_id: chord.from, l1p2_id: chord.to, l2p1_id: v.from, l2p2_id: v.to, angle, driving }];
  }
  const dir = fitEndDirection(m, t.fit, t.fitEnd);
  if (!dir) return [];
  const now = angleOf(vectorOf(m, v.from, v.to));
  return [{ id: c.id, type: "p2p_angle", p1_id: v.from, p2_id: v.to, angle: nearestTurn(angleOf(dir) + (v.square ? Math.PI / 2 : 0), now), driving }];
}

type FitTangent = NonNullable<ReturnType<typeof fitTangent>>;

/** The sketch's driving Tangents to a fit point spline, each with its spline and other curve. */
function fitTangents(m: SketchModel): { id: string; t: FitTangent }[] {
  return m.constraints.flatMap((c) => {
    const t = c.driven ? null : fitTangent(m, c);
    return t ? [{ id: c.id, t }] : [];
  });
}

/** Whether the sketch holds a Tangent to a fit point spline (the solve then follows its direction). */
export function hasFitTangents(m: SketchModel): boolean {
  return m.constraints.some((c) => !c.driven && fitTangent(m, c) !== null);
}

/** One pass of solveFollowingFitEnds: points held where they are (`hold`), and the fit point spline Tangents held by
 *  their end chord at these angles (`turn`, fitTangentPrims). */
export interface FitPass {
  readonly hold: readonly string[];
  readonly turn: ReadonlyMap<string, number>;
}

export const FREE_PASS: FitPass = { hold: [], turn: new Map() };

/** Each fit point spline Tangent's chord angle as the sketch stands (turnReading's `x`): the systems that only read the
 *  sketch (its degrees of freedom, what is determined) hold the Tangent so, an equation in both curves, where the
 *  direction a solve starts from would hold only the other curve (redundant beside whatever determines that curve). */
export function fitTurnAngles(m: SketchModel): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const { id, t } of fitTangents(m)) {
    const reading = turnReading(m, t);
    if (reading) out.set(id, reading.x);
  }
  return out;
}

/** Most turn passes a fit point spline Tangent's solve takes, and how far (radians) its direction may still be off the
 *  other curve when it ends. */
const FIT_TANGENT_PASSES = 16;
const FIT_TANGENT_TOL = 1e-10;
/** How much a turn of a fit point spline's end chord may turn its end direction, per radian, for a turn pass to trust
 *  the secant it reads. */
const FIT_TURN_FACTORS = [0.2, 5] as const;
/** How far (radians) a turn pass's Tangent may stay off once the solver stops moving it: planegcs meets the chord angle
 *  to about 1e-10 to 3e-10 here. */
const FIT_TURN_FLOOR = 1e-9;

/**
 * Solves `m` with `solve` until every fit point spline Tangent holds (a fit point dragged, a dimension on one moves the
 * spline's end direction, which no planegcs primitive follows).
 *
 * The first pass solves as asked, holding the direction the spline starts from (fitTangentPrims); when it moved the
 * spline, a held pass keeps the spline's points where it left them so only the other curves turn to its new direction
 * (left free, the spline's end moved to meet the held direction and turned it back the other way, pass after pass).
 * Either may fail where the other curve cannot turn (fixed, or determined), and then writes nothing.
 *
 * Turn passes follow, nothing held: each holds a Tangent by the angle between the spline's end chord and the other
 * curve, which either may meet, as upstream's residual over the curve moves both, and corrects that angle by the secant
 * of the Tangent's remaining error until it holds. Where the passes before brought it home, one turn pass confirms it
 * and gives the report: its degrees of freedom and redundant constraints are the sketch's own, the Tangent one equation
 * in both curves. A pass that fails, or a solve that does not settle, leaves the sketch as it was (its points, curves,
 * driven values, offsets and counters) and fails, with the first pass's report when that already failed.
 */
export function solveFollowingFitEnds<R extends { status: "ok" | "failed"; conflicting: readonly string[]; dof: number; redundant: readonly string[] }>(m: SketchModel, solve: (pass: FitPass) => R): R {
  const tangents = fitTangents(m);
  if (!tangents.length) return solve(FREE_PASS);
  const before = { state: saveSolveState(m), constraints: m.constraints, shapes: structuredClone({ points: m.points, curves: m.curves }) };
  const restore = () => {
    restoreSolveState(m, before.state);
    m.points = before.shapes.points;
    m.curves = before.shapes.curves;
    m.constraints = before.constraints;
  };
  const directions = () => tangents.map(({ t }) => fitEndDirection(m, t.fit, t.fitEnd));
  // Whether a direction moved past the tolerance (or turned over) between two readings.
  const moved = (a: (Vec2 | null)[], b: (Vec2 | null)[]) =>
    a.some((u, i) => {
      const v = b[i];
      return !u || !v ? u !== v : Math.abs(u[0] * v[1] - u[1] * v[0]) > FIT_TANGENT_TOL || u[0] * v[0] + u[1] * v[1] < 0;
    });
  const start = directions();
  const first = solve(FREE_PASS);
  if (first.status === "ok" && moved(start, directions())) solve({ hold: [...new Set(tangents.flatMap(({ t }) => t.fit.points))], turn: FREE_PASS.turn });
  const failed = (r: R): R => {
    restore();
    return first.status !== "ok" ? first : r;
  };
  // Turn passes: each Tangent's chord angle set where the secant of its miss says (the plain step, the miss itself,
  // without an earlier pass to take a slope from).
  const last = new Map<string, { x: number; miss: number }>();
  let r: R | null = null;
  for (let pass = 0; pass < FIT_TANGENT_PASSES; pass++) {
    const angles = new Map<string, number>();
    let done = true;
    for (const { id, t } of tangents) {
      const reading = turnReading(m, t);
      if (!reading) return failed({ ...(r ?? first), status: "failed", dof: -1, redundant: [], conflicting: [id] });
      const miss = reading.want - reading.x;
      const prev = last.get(id);
      // Home: within the tolerance, or within planegcs's own precision (FIT_TURN_FLOOR) once a pass no longer moves the
      // chord (its constraint already met as closely as the solver meets one).
      const stalled = prev !== undefined && Math.abs(reading.x - prev.x) <= 1e-12;
      if (Math.abs(miss) > (stalled ? FIT_TURN_FLOOR : FIT_TANGENT_TOL)) done = false;
      // The miss is the Tangent's own error: turning the chord by an angle turns the spline's end by some factor of it,
      // which the secant reads from the last two passes. A slope no turn of the chord gives (a factor outside
      // FIT_TURN_FACTORS: a drag's target moved the spline between the passes) takes the plain step.
      const slope = prev && Math.abs(miss - prev.miss) > 1e-15 ? (reading.x - prev.x) / (miss - prev.miss) : -1;
      const step = -slope >= 1 / FIT_TURN_FACTORS[1] && -slope <= 1 / FIT_TURN_FACTORS[0] ? -miss * slope : miss;
      angles.set(id, reading.x + step);
      last.set(id, { x: reading.x, miss });
    }
    // A turn pass, nothing held, brought every Tangent home: its report stands.
    if (done && r) return r;
    r = solve({ hold: [], turn: angles });
    if (r.status !== "ok") return failed(r);
  }
  return failed({ ...(r ?? first), status: "failed", dof: -1, redundant: [], conflicting: tangents.map(({ id }) => id) });
}

/** Tangent with a control point spline at the end they share, or with a fit point spline (fitTangentPrims). */
export function splineTangentPrims(m: SketchModel, c: SketchConstraint & { kind: { kind: "tangent" } }, driving: boolean, turn?: ReadonlyMap<string, number>): Primitive[] {
  const a = curveById(m, c.kind.a), b = curveById(m, c.kind.b);
  if ((a.type === "spline" && !a.control) || (b.type === "spline" && !b.control)) return fitTangentPrims(m, c, driving, turn);
  const shared = sharedEnd(m, a, b);
  // An end no longer shared (an edit moved it, or let go of the tie) holds nothing: the constraint is inert rather than
  // failing every later solve of the sketch, as planegcs.ts's line-and-arc tangency falls back to whole-curve tangency.
  if (!shared) return [];
  const [s, o, sEnd, oEnd] = a.type === "spline" ? [a, b, shared.a, shared.b] : [b as SketchSpline, a, shared.b, shared.a];
  const leg = endLeg(s, sEnd);
  if (o.type === "line") return [{ id: c.id, type: "point_on_line_pl", p_id: leg.next, l_id: o.id, driving }];
  if (o.type === "spline") {
    const other = endLeg(o, oEnd);
    return [{ id: c.id, type: "point_on_line_ppp", p_id: other.next, lp1_id: leg.end, lp2_id: leg.next, driving }];
  }
  if (o.type !== "arc") throw new RangeError("a control point spline is held tangent to a line, an arc or another control point spline");
  // The leg as a hidden line, tangent to the arc where they meet (FreeCAD's endpoint tangency, as planegcs.ts sharedEnd).
  const legLine = `#${c.id}.leg`;
  const u: Vec2 = [at(m, leg.next)[0] - at(m, leg.end)[0], at(m, leg.next)[1] - at(m, leg.end)[1]];
  return [
    { id: legLine, type: "line", p1_id: leg.end, p2_id: leg.next },
    { id: c.id, type: "angle_via_point", crv1_id: legLine, crv2_id: o.id, p_id: oEnd, angle: nearestStraight(u, arcDirection(m, o, oEnd)), driving },
  ];
}

/** Curvature continuity (upstream Smooth) of the pairs smoothRefusal admits. */
export function smoothPrims(m: SketchModel, c: SketchConstraint & { kind: { kind: "smooth" } }, driving: boolean): Primitive[] {
  const a = curveById(m, c.kind.a), b = curveById(m, c.kind.b);
  const shared = sharedEnd(m, a, b);
  if (!shared) return [];
  // Two lines meeting at an end: parallel there is collinear, and neither bends.
  if (a.type === "line" && b.type === "line") return [{ id: c.id, type: "parallel", l1_id: a.id, l2_id: b.id, driving }];
  // Two arcs through one point with one centre: one circle there, tangent with equal curvature (not an S).
  if (a.type === "arc" && b.type === "arc") return [{ id: c.id, type: "p2p_coincident", p1_id: a.center, p2_id: b.center, driving }];
  const [l, s, sEnd] = lineAndSpline(a, b, shared);
  const leg = endLeg(s, sEnd);
  return [
    { id: c.id, type: "point_on_line_pl", p_id: leg.next, l_id: l.id, driving },
    ...(leg.after ? [{ id: `${c.id}#2`, type: "point_on_line_pl", p_id: leg.after, l_id: l.id, driving }] : []),
  ];
}

function lineAndSpline(a: SketchCurve, b: SketchCurve, shared: { a: string; b: string }): [SketchCurve, SketchSpline, string] {
  if (a.type === "line" && b.type === "spline" && b.control) return [a, b, shared.b];
  if (b.type === "line" && a.type === "spline" && a.control) return [b, a, shared.a];
  throw new RangeError("curvature continuity holds two lines, two arcs, or a line and a control point spline");
}

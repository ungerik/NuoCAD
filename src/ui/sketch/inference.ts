// Drawing-time inference for the Line tool, ported from ui-egui inference.rs (upstream #4326 and the snaps before it):
// while the next point is placed the cursor snaps to directions and places taken from the existing geometry, tangent
// to a circle or arc, through the centre of one, parallel or perpendicular to a line, or on a line's extension. A
// dashed guide and a label ("T", "Ctr", "//", "⊥", "Ext") show it, and placing the point adds the matching constraint
// when the sketch does not already have it (upstream's `if_redundant: "refuse"`, here a dry run first). snap.ts calls
// these in upstream's order (sketch_tools.rs refine_snap): tangent and through-centre before "on the curve", the
// line inferences after horizontal and vertical.
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import type { OpCall } from "../../runtime/protocol";
import type { P2, SnapCurve } from "./snap";

export type InferenceKind = "parallel" | "perpendicular" | "extension" | "tangent" | "center";

export interface Inference {
  readonly kind: InferenceKind;
  readonly curve: string;
  readonly at: P2;
  /** How far the cursor was moved to `at` (sketch units). */
  readonly dist: number;
  /** The dashed guide (sketch coordinates). */
  readonly guide: readonly [P2, P2];
  /** The new end point's argument: "<id>.center" on the centre, "on:<id>:x,y" on the circle; none for a free point. */
  readonly arg?: string;
}

export const INFERENCE_LABEL: Readonly<Record<InferenceKind, string>> = { parallel: "//", perpendicular: "⊥", extension: "Ext", tangent: "T", center: "Ctr" };

const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const norm = (v: P2): P2 | null => {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-12 && Number.isFinite(l) ? [v[0] / l, v[1] / l] : null;
};

/** Whether `q` lies on the curve: anywhere on a circle, within an arc's counter-clockwise span. */
function onCurve(c: SnapCurve, q: P2): boolean {
  if (c.type !== "arc" || !c.center || c.a0 === undefined || c.a1 === undefined) return true;
  let t = Math.atan2(q[1] - c.center[1], q[0] - c.center[0]);
  while (t < c.a0 - 1e-9) t += 2 * Math.PI;
  return t <= c.a1 + 1e-9;
}

/** The distance from `q` to a circle or arc (to its nearer end off an arc's span). */
function curveDist(c: SnapCurve, q: P2): number {
  if (!c.center || c.r === undefined) return Infinity;
  if (onCurve(c, q)) return Math.abs(dist(q, c.center) - c.r);
  const end = (a: number): P2 => [c.center![0] + c.r! * Math.cos(a), c.center![1] + c.r! * Math.sin(a)];
  return Math.min(dist(q, end(c.a0!)), dist(q, end(c.a1!)));
}

const round = (c: SnapCurve) => (c.type === "circle" || c.type === "arc") && c.center !== undefined && c.r !== undefined;

/** Tangent from the previous point `prev` to a circle or arc, when the cursor `lp` is near the tangent point (within
 *  `tol`); standing on the curve, its tangent there when the cursor is near that direction (#12179). */
export function tangent(curves: readonly SnapCurve[], prev: P2, lp: P2, tol: number): Inference | null {
  let best: Inference | null = null;
  for (const c of curves) {
    if (c.construction || !round(c)) continue;
    const o = c.center!, r = c.r!;
    const d = dist(prev, o);
    if (Math.abs(d - r) <= 1e-6 * Math.max(r, 1)) {
      const n = norm([prev[0] - o[0], prev[1] - o[1]]);
      if (!n || !onCurve(c, prev)) continue;
      const dir: P2 = [-n[1], n[0]];
      const along = (lp[0] - prev[0]) * dir[0] + (lp[1] - prev[1]) * dir[1];
      const at: P2 = [prev[0] + dir[0] * along, prev[1] + dir[1] * along];
      const e = dist(at, lp);
      if (Math.abs(along) > tol && e < tol && (!best || e < best.dist)) best = { kind: "tangent", curve: c.id, at, dist: e, guide: [prev, at] };
      continue;
    }
    if (d <= r + 1e-9) continue;
    const base = Math.atan2(prev[1] - o[1], prev[0] - o[0]), half = Math.acos(r / d);
    for (const s of [-1, 1]) {
      const t: P2 = [o[0] + r * Math.cos(base + s * half), o[1] + r * Math.sin(base + s * half)];
      const e = dist(t, lp);
      if (onCurve(c, t) && e < tol && (!best || e < best.dist)) best = { kind: "tangent", curve: c.id, at: t, dist: e, guide: [prev, t] };
    }
  }
  return best;
}

/** The line from `prev` passes near the centre of a circle or arc (within `tol`): the point lands on that radial line,
 *  on the rim past the centre (a diameter), on the centre point itself, or on the radial line past it. A chord that
 *  misses the centre, or stops before reaching it, is left alone. Construction circles count. */
export function throughCenter(curves: readonly SnapCurve[], prev: P2, lp: P2, tol: number): Inference | null {
  let best: Inference | null = null;
  for (const c of curves) {
    if (!round(c) || !(c.r! > 1e-9)) continue;
    const o = c.center!, r = c.r!;
    const dir = norm([o[0] - prev[0], o[1] - prev[1]]);
    if (!dir) continue;
    const v: P2 = [lp[0] - prev[0], lp[1] - prev[1]];
    if (Math.abs(v[0] * dir[1] - v[1] * dir[0]) > tol) continue;
    const along = v[0] * dir[0] + v[1] * dir[1];
    if (along < tol) continue;
    const d = dist(prev, o);
    const past = along + tol >= d;
    const far: P2 = [prev[0] + dir[0] * (d + r), prev[1] + dir[1] * (d + r)];
    const rim = curveDist(c, lp) < tol * 0.8 && onCurve(c, far) && past && dist(far, lp) <= tol;
    const atCentre = dist(lp, o) <= tol;
    let at: P2, arg: string | undefined;
    if (rim && (!atCentre || dist(far, lp) <= dist(lp, o))) [at, arg] = [far, `on:${c.id}:${far[0]},${far[1]}`];
    else if (atCentre) [at, arg] = [o, `${c.id}.center`];
    else if (past) {
      const q: P2 = [prev[0] + dir[0] * along, prev[1] + dir[1] * along];
      [at, arg] = dist(q, o) <= tol ? [o, `${c.id}.center`] : [q, undefined];
    } else continue;
    if (dist(at, prev) < 1e-6) continue;
    const e = dist(at, lp);
    if (e <= tol && (!best || e < best.dist)) best = { kind: "center", curve: c.id, at, dist: e, guide: [prev, at], ...(arg ? { arg } : {}) };
  }
  return best;
}

/** Parallel or perpendicular to a slanted line (axis directions are the H/V snaps'), or on a line's extension beyond
 *  its ends; construction lines left out. */
export function lines(curves: readonly SnapCurve[], prev: P2, lp: P2, tol: number): Inference | null {
  let best: Inference | null = null;
  const offer = (i: Inference) => {
    if (!best || i.dist < best.dist) best = i;
  };
  const v: P2 = [lp[0] - prev[0], lp[1] - prev[1]];
  if (Math.hypot(v[0], v[1]) < tol * 2) return null;
  for (const c of curves) {
    if (c.construction || c.type !== "line" || !c.a || !c.b) continue;
    const [a, b] = [c.a, c.b];
    const dir = norm([b[0] - a[0], b[1] - a[1]]);
    if (!dir) continue;
    const axis = Math.abs(dir[0]) < 1e-9 || Math.abs(dir[1]) < 1e-9;
    const touches = dist(a, prev) < 1e-9 || dist(b, prev) < 1e-9;
    for (const [kind, d] of [["parallel", dir], ["perpendicular", [-dir[1], dir[0]]]] as const) {
      if (axis || (kind === "parallel" && touches)) continue;
      const t = v[0] * d[0] + v[1] * d[1];
      const at: P2 = [prev[0] + d[0] * t, prev[1] + d[1] * t];
      const e = dist(at, lp);
      const ext = Math.sign(t) * tol * 6;
      if (e < tol) offer({ kind, curve: c.id, at, dist: e, guide: [[prev[0] - d[0] * ext, prev[1] - d[1] * ext], [at[0] + d[0] * ext, at[1] + d[1] * ext]] });
    }
    const s = (lp[0] - a[0]) * dir[0] + (lp[1] - a[1]) * dir[1];
    const len = dist(a, b);
    if (s < -tol || s > len + tol) {
      const at: P2 = [a[0] + dir[0] * s, a[1] + dir[1] * s];
      const e = dist(at, lp);
      if (e < tol * 0.8 && !touches) offer({ kind: "extension", curve: c.id, at, dist: e * 0.9, guide: [s < 0 ? a : b, at] });
    }
  }
  return best;
}

/** The constraint a line `line` drawn to an inferred end adds (inference.rs commit); none when its end already lies on
 *  the centre point it snapped to. */
export function inferenceConstraint(i: Inference, line: string): OpCall | null {
  if (i.kind === "center" && i.arg?.endsWith(".center")) return null;
  const params =
    i.kind === "extension" ? { a: `${line}.end`, b: i.curve }
    : i.kind === "center" ? { a: `${i.curve}.center`, b: line }
    : { a: i.curve, b: line };
  const command = i.kind === "extension" || i.kind === "center" ? "sketch.constraint.coincident" : `sketch.constraint.${i.kind}`;
  return { op: "sketch.edit", command, params } as OpCall;
}

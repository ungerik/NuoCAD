// sketch.loose_ends.tie: each end that only lies on another curve tied to it, tried with the solver before it is written.
// Follows solidcraft's loose_ends_tie in crates/engine/src/cmd/sketch_ends.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd
// (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md), which ties every one of them alike.

import type { Vec2 } from "../kernel/types.js";
import { curveDistance, END_TOL, looseEnds, type EndTouch } from "./ends.js";
import { addConstraint, curveById, curvePoints, dist, endsOf, pointById, resolvePoint, type SketchModel } from "./model.js";
import { adopt, tryChange, type Judge } from "./tries.js";

export interface TieOptions {
  /** The ends to tie, by point; absent: every one. */
  readonly points?: readonly string[];
  /** Points and curves whose contacts stay as they are. */
  readonly leave?: readonly string[];
  /** Ties ends up to this far from another curve as well, in mm. */
  readonly within?: number;
  /** How far anything may move for one tie, in mm. */
  readonly maxMove?: number;
}

export interface Tie {
  readonly point: string;
  readonly to: EndTouch;
  /** How far apart they were, in mm. */
  readonly gap: number;
  readonly constraint: string;
  readonly removes: number;
  /** The farthest anything moved for it, in mm. */
  readonly moved: number;
}

/** An end left as it is, with why: it was `asked` for, the tie is in `conflict` with other constraints, is kept by them
 *  already (`redundant`), or `moves` more than it may. */
export interface LeftEnd {
  readonly point: string;
  readonly to: EndTouch;
  readonly gap: number;
  readonly why: "asked" | "conflict" | "redundant" | "moves";
  readonly detail?: string;
  readonly conflicting?: readonly string[];
  readonly moved?: number;
}

export interface TiedEnds {
  readonly tied: readonly Tie[];
  readonly left: readonly LeftEnd[];
  /** Ends that still touch nothing, by point. */
  readonly open: readonly string[];
  readonly dof_before: number;
  readonly dof: number;
}

/** The least a tie may move anything, and how many times its gap. */
const LEAST_MOVE = 1e-3, MOVE_PER_GAP = 10;

export function tieLooseEnds(m: SketchModel, options: TieOptions, judge: Judge): TiedEnds {
  const { within } = options;
  const start = judge.solve(m);
  if (start.status !== "ok") throw new RangeError(`the sketch does not solve as it is (${start.conflicting.join(", ") || start.reason || "its constraints conflict"}): no tie can be judged`);
  const before = start.dof;
  let dof = before;
  const named = (ids: readonly string[], key: string) => new Set(ids.map((id) => {
    const point = resolvePoint(m, id);
    if (point !== null) return point;
    if (key === "leave" && m.curves.some((c) => c.id === id)) return id;
    throw new RangeError(`${key}: no ${key === "leave" ? "point or curve" : "point"} \`${id}\` in this sketch`);
  }));
  const only = options.points && named(options.points, "points"), leave = named(options.leave ?? [], "leave");
  const found = looseEnds(m);
  const at = (id: string): Vec2 => pointById(m, id).pos;
  type Contact = { readonly point: string; readonly curve: string; readonly to: EndTouch };
  const contacts: Contact[] = found.untied.map(({ point, curve, touches }) => ({ point, curve, to: touches }));
  if (within !== undefined) for (const { point, curve } of found.open) {
    const to = nearest(m, point, curve, within);
    // Two open ends near each other are one contact.
    if (to && !contacts.some((c) => "point" in to && c.point === to.point && "point" in c.to && c.to.point === point)) contacts.push({ point, curve, to });
  }
  if (only) for (const id of only) if (!contacts.some((c) => c.point === id || ("point" in c.to && c.to.point === id))) {
    throw new RangeError(found.open.some((e) => e.point === id) ? `\`${id}\` touches no other curve${within === undefined ? ": give `within` to tie ends that lie apart" : ` within ${within} mm`}` : `\`${id}\` is no loose end: nothing touches it, or it is tied already`);
  }
  const tied: Tie[] = [], left: LeftEnd[] = [];
  const keeps = (c: Contact) => leave.has(c.point) || leave.has(c.curve) || ("point" in c.to ? leave.has(c.to.point) || m.curves.some((x) => leave.has(x.id) && curvePoints(x).includes((c.to as { point: string }).point)) : leave.has(c.to.curve));
  for (const c of contacts) {
    if (only && !only.has(c.point) && !("point" in c.to && only.has(c.to.point))) continue;
    const gap = "point" in c.to ? dist(at(c.point), at(c.to.point)) : curveDistance(m, curveById(m, c.to.curve), at(c.point));
    const row = { point: c.point, to: c.to, gap };
    if (keeps(c)) {
      left.push({ ...row, why: "asked" });
      continue;
    }
    let constraint = "";
    const t = tryChange(m, dof, judge, (copy) => {
      constraint = addConstraint(copy, "point" in c.to ? { kind: "coincident", a: c.to.point, b: c.point } : { kind: "point_on_curve", point: c.point, curve: c.to.curve }).id;
    });
    const most = options.maxMove ?? Math.max(LEAST_MOVE, MOVE_PER_GAP * gap);
    if (t.effect === "conflict") left.push({ ...row, why: "conflict", detail: t.reason!, conflicting: t.conflicting! });
    else if (t.effect === "redundant") left.push({ ...row, why: "redundant", detail: "other constraints keep them together" });
    else if (t.moved > most) left.push({ ...row, why: "moves", moved: t.moved, detail: `\`${t.mover}\` would move ${Number(t.moved.toPrecision(3))} mm, more than ${Number(most.toPrecision(3))} mm` });
    else {
      adopt(m, t.model!);
      dof = t.dof!;
      tied.push({ ...row, constraint, removes: t.removes, moved: t.moved });
    }
  }
  return { tied, left, open: looseEnds(m).open.map((e) => e.point), dof_before: before, dof };
}

/** What the end `point` of `curve` is nearest to, at most `within` away: another curve's end first, then a curve between its
 *  ends; null when nothing is. */
function nearest(m: SketchModel, point: string, curve: string, within: number): EndTouch | null {
  const at = pointById(m, point).pos, others = m.curves.filter((c) => !c.construction);
  let best: { to: EndTouch; d: number } | null = null;
  for (const c of others) for (const q of endsOf(c)) {
    if (q === point) continue;
    const d = dist(pointById(m, q).pos, at);
    // A curve's own other end closes it on itself; of a line that leaves nothing.
    if (c.id === curve && c.type === "line") continue;
    if (d <= within && (!best || d < best.d)) best = { to: { point: q }, d };
  }
  if (best) return best.to;
  for (const c of others) {
    if (c.id === curve) continue;
    const d = curveDistance(m, c, at);
    if (d <= within && (!best || d < best.d)) best = { to: { curve: c.id }, d };
  }
  return best === null ? null : (best as { to: EndTouch }).to;
}

/** The gap below which an end counts as touching (ends.ts), which the command's docs name. */
export const TOUCH_MM = END_TOL;

// Why a constraint is refused, in words (upstream crates/engine/src/cmd/sketch.rs fixed_in_conflict and collinear_refusal,
// #36218 and #36223, read at 0b976da3). A refusal lists the ids of the constraints in the way; these say what else a
// person looks for: a curve held by Fix, and what keeps two lines off one line.

import { CURVE_NAMES } from "./modify.js";
import { coincidentGroups, constraintName, constraintRefs, curvePoints, endsOf, type ConstraintKind, type SketchConstraint, type SketchCurve, type SketchModel } from "./model.js";

const quoted = (id: string) => `\`${id}\``;
const listed = (words: readonly string[]) => (words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** The curves the Fix constraints among `ks` hold where they are, and the points they hold of curves that are not held
 *  whole. NuoCAD's Fix is a constraint on each point of a curve (upstream's a flag of the curve), so a curve is fixed when
 *  every point of it is. */
function fixedBy(m: SketchModel, ks: readonly SketchConstraint[]): { curves: SketchCurve[]; points: string[] } {
  const pinned = new Set(m.constraints.flatMap((k) => (k.kind.kind === "fix" ? [k.kind.point] : [])));
  const curves: SketchCurve[] = [], points: string[] = [], said = new Set<string>();
  for (const k of ks) {
    if (k.kind.kind !== "fix" || said.has(k.kind.point)) continue;
    const point = k.kind.point;
    const whole = m.curves.find((c) => curvePoints(c).includes(point) && curvePoints(c).every((q) => pinned.has(q)));
    if (whole) curves.push(whole);
    else points.push(point);
    for (const q of whole ? curvePoints(whole) : [point]) said.add(q);
  }
  return { curves, points };
}

/** The fixed curves and points among the constraints `ids`, to follow a refusal that lists those; empty where none is. */
export function fixedInTheWay(m: SketchModel, ids: readonly string[]): string {
  const { curves, points } = fixedBy(m, m.constraints.filter((k) => ids.includes(k.id)));
  const held = [...curves.map((c) => `${quoted(c.id)} (${CURVE_NAMES[c.type]})`), ...points.map((q) => `${quoted(q)} (a point)`)];
  if (!held.length) return "";
  return held.length === 1 ? `; ${held[0]} is fixed, so it cannot move: Fix/Unfix releases it` : `; ${listed(held)} are fixed, so they cannot move: Fix/Unfix releases them`;
}

/** What a constraint does to its entities, for a sentence; null for the kinds with no short wording, which a refusal
 *  still names by type (upstream in_plain_words). */
function inPlainWords(k: ConstraintKind): string | null {
  switch (k.kind) {
    case "horizontal": return `${quoted(k.curve)} is horizontal`;
    case "vertical": return `${quoted(k.curve)} is vertical`;
    case "parallel": return `${quoted(k.a)} and ${quoted(k.b)} are parallel`;
    case "perpendicular": return `${quoted(k.a)} and ${quoted(k.b)} are perpendicular`;
    case "coincident": return `${quoted(k.a)} and ${quoted(k.b)} are joined`;
    case "point_on_curve": return `${quoted(k.point)} is held on ${quoted(k.curve)}`;
    case "point_along": return `${quoted(k.point)} divides ${quoted(k.curve)}`;
    case "angle": return `the angle between ${quoted(k.a)} and ${quoted(k.b)} is dimensioned`;
    case "line_angle": return `the angle of ${quoted(k.curve)} is dimensioned`;
    case "point_line_distance": return `the distance from ${quoted(k.point)} to ${quoted(k.curve)} is dimensioned`;
    default: return null;
  }
}

const named = (k: SketchConstraint) => {
  const { points, curves } = constraintRefs(k.kind);
  return `${k.id} (${constraintName(k.kind)} on ${listed([...points, ...curves].map(quoted))})`;
};

/** Why the Collinear `added` is refused by the sketch `m` it was added to, before the constraints it conflicts with.
 *  Constraints that hold the two lines square to each other rule it out by themselves and are the ones named, else the
 *  `conflicting` ones. Null for another kind of constraint, or when nothing can be named. */
export function collinearRefusal(m: SketchModel, added: ConstraintKind | undefined, conflicting: readonly string[]): string | null {
  if (added?.kind !== "collinear") return null;
  const { a, b } = added;
  const lineA = m.curves.find((c) => c.id === a), lineB = m.curves.find((c) => c.id === b);
  if (!lineA || !lineB) return null;
  const held = (f: (k: ConstraintKind) => boolean) => m.constraints.find((k) => !k.driven && f(k.kind));
  const along = (kind: "horizontal" | "vertical", line: string) => held((k) => k.kind === kind && k.curve === line);
  const square = held((k) => k.kind === "perpendicular" && ((k.a === a && k.b === b) || (k.a === b && k.b === a)));
  const pair = [[along("horizontal", a), along("vertical", b)], [along("vertical", a), along("horizontal", b)]].find((p): p is [SketchConstraint, SketchConstraint] => p.every((k) => k !== undefined));
  const ks = square ? [square] : (pair ?? m.constraints.filter((k) => conflicting.includes(k.id)));
  if (!ks.length) return null;
  const { curves, points } = fixedBy(m, ks);
  const reasons = [...new Set([...ks.flatMap((k) => inPlainWords(k.kind) ?? []), ...curves.map((c) => `${quoted(c.id)} is fixed`), ...points.map((q) => `${quoted(q)} is fixed`)])];
  const groups = coincidentGroups(m), root = (q: string) => groups.get(q) ?? q;
  if (endsOf(lineA).some((p) => endsOf(lineB).some((q) => root(p) === root(q)))) reasons.push("they meet at a corner");
  return `that conflicts with the sketch: ${quoted(a)} and ${quoted(b)} cannot lie on one line while ${listed(reasons) || "the sketch holds them apart"}; it conflicts with ${ks.map(named).join(", ")}`;
}

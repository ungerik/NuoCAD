// Which copies of a sketch's patterns a solve reads, whichever solver runs it. Copies are fully determined by their seeds,
// so a copy enters a solve only as far as something outside its pattern refers to it; the rest is placed afterwards
// (pattern.ts followPatternSeeds, upstream's own pre-placement). A pattern of many copies nothing refers to so costs a solve
// no more than its seeds, and stays within what a solver takes at once.

import { constraintRefs, curvePoints, MODEL_RANGE_MM, type SketchModel } from "./model.js";
import { groupsOf, heldByGroups } from "./groups.js";
import { followPatternSeeds, patternsOf } from "./pattern.js";

/** The copies of a sketch's patterns, told apart for one solve. */
export interface CopiesInSolve {
  /** The ids a solve leaves out: copy points, copy curves and their relations that nothing outside the pattern refers to. */
  readonly out: ReadonlySet<string>;
  /** The copy points and copy curves in the solve. */
  readonly included: ReadonlySet<string>;
  /** Every id something outside the patterns names. */
  readonly named: ReadonlySet<string>;
  /** A copy arc (or any copy curve) → its seed. */
  readonly seedOf: ReadonlyMap<string, string>;
}

/**
 * The copies a solve of `m` reads and those it leaves out. A copy comes in only as far as something outside its pattern
 * refers to it: a constraint or curve naming a copy point brings that point and its relation; one naming a copy curve
 * brings the curve, its points and relations (a circle's radius relation too); a relation in the solve brings the copies it
 * is steered by (another pattern's copy as a centre or direction). `also`: what this solve names beside the sketch, as a
 * drag's targets. What a solve only holds is not among them: its seeds hold a copy, so a hold on a copy left out is dropped
 * rather than bring it in (Extend holds every point of the sketch). Null for a sketch without patterns.
 */
export function copiesInSolve(m: SketchModel, also: Iterable<string> = []): CopiesInSolve | null {
  const patterns = patternsOf(m);
  if (!patterns.length) return null;
  const curves = new Map(m.curves.map((c) => [c.id, c]));
  const constraints = new Map(m.constraints.map((c) => [c.id, c]));
  const copyCurves = new Set<string>(), copyPoints = new Set<string>(), relations = new Set<string>();
  const relationOf = new Map<string, string[]>(); // a copy point or copy circle → the relations that hold it
  const seedOf = new Map<string, string>();
  for (const p of patterns) {
    const seedCurves = p.entities.filter((id) => curves.has(id));
    for (const inst of p.instances) {
      inst.curves.forEach((id, i) => {
        copyCurves.add(id);
        if (seedCurves[i] !== undefined) seedOf.set(id, seedCurves[i]!);
      });
      for (const [, q] of inst.points) copyPoints.add(q);
      for (const id of inst.constraints) {
        relations.add(id);
        const k = constraints.get(id)?.kind;
        const held = k?.kind === "pattern_point" ? k.q : k?.kind === "pattern_radius" ? k.b : undefined;
        if (held !== undefined) relationOf.set(held, [...(relationOf.get(held) ?? []), id]);
      }
    }
  }
  const included = new Set<string>();
  const queue: string[] = [];
  const bring = (id: string) => {
    if ((!copyCurves.has(id) && !copyPoints.has(id)) || included.has(id)) return;
    included.add(id);
    queue.push(id);
  };
  const named = new Set<string>();
  const name = (id: string) => {
    named.add(id);
    bring(id);
  };
  for (const c of m.constraints) {
    if (relations.has(c.id)) continue;
    const r = constraintRefs(c.kind);
    for (const id of [...r.points, ...r.curves]) name(id);
  }
  for (const c of m.curves) if (!copyCurves.has(c.id)) for (const q of curvePoints(c)) name(q);
  for (const id of also) name(id);
  const held = heldByGroups(m);
  for (const g of groupsOf(m)) for (const id of [...g.curves, ...g.points.map(([p]) => p), g.axis]) name(id);
  const inRelations = new Set<string>();
  while (queue.length) {
    const id = queue.pop()!;
    const c = curves.get(id);
    if (c) for (const q of curvePoints(c)) bring(q);
    for (const r of relationOf.get(id) ?? []) {
      if (held.has(r)) continue;
      // A circle's radius relation comes with the circle only; a point's relation with the point.
      const k = constraints.get(r)?.kind;
      if (k?.kind === "pattern_radius" && !curves.has(id)) continue;
      if (inRelations.has(r)) continue;
      inRelations.add(r);
      if (k) for (const x of [...constraintRefs(k).points, ...constraintRefs(k).curves]) bring(x);
    }
  }
  const out = new Set<string>();
  for (const id of [...copyCurves, ...copyPoints]) if (!included.has(id)) out.add(id);
  for (const id of relations) if (!inRelations.has(id)) out.add(id);
  return { out, included, named, seedOf };
}

/** A solve's reason for failing when a pattern copy it places would leave the modelling range. */
export const COPY_OUT_OF_RANGE = `the change would carry a pattern copy out of range (±${MODEL_RANGE_MM} mm): move or resize less, or edit the pattern`;

/**
 * Puts a solve's answer into `m` (`write`) and places the copies after their seeds. Copies must stay in the modelling range
 * (pattern.ts updatePattern checks a new pattern's): an answer that would put one out of it leaves the model as it was and
 * says so. What the solver itself moves is the caller's to judge (a drag refuses geometry it carries out of range).
 */
export function writeSolved(m: SketchModel, write: () => void): typeof COPY_OUT_OF_RANGE | null {
  // The copies are what the pattern relations hold, not what a (possibly hand-written) record lists.
  const copies = new Set(m.constraints.flatMap((c) => (c.kind.kind === "pattern_point" ? [c.kind.q] : [])));
  const points = m.points.map((p) => p.pos), radii = m.curves.map((c) => (c.type === "circle" || c.type === "ellipse" ? c.r : 0));
  write();
  followPatternSeeds(m);
  if (!copies.size || m.points.every((p) => !copies.has(p.id) || p.pos.every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM))) return null;
  m.points.forEach((p, i) => (p.pos = points[i]!));
  m.curves.forEach((c, i) => {
    if (c.type === "circle" || c.type === "ellipse") c.r = radii[i]!;
  });
  return COPY_OUT_OF_RANGE;
}

// Arcs about one centre that meet in a closed chain, in the planegcs solve. planegcs holds each arc by its rules
// (arc_rules: the start and the end at the arc's radius from its centre, at its start and end angles), so every arc
// says its two ends lie equally far from the centre. Arcs about one centre whose ends meet in a cycle (a circle broken
// in two, the pieces sharing both ends) say one of those things once too often: around the cycle the last equality
// follows from the others. planegcs's diagnosis then finds the rules dependent, and once a Mirror doubles the cycle
// (the copies about their own centre) it judged them conflicting after a Move, so the step landed failed although the
// solve met every constraint. The arc closing each cycle is held by three of its four rules instead: its end's distance
// from the centre, which the rest of the cycle already holds, is left out. The geometry and the degrees of freedom are
// the same; only the duplicate equation goes.

import { curveById, type SketchArc, type SketchModel } from "./model.js";

/** The arcs whose end radius the solve leaves out, one per independent cycle: arcs grouped by their centre (one point,
 *  or points held together by a Coincident or a Concentric the solve keeps), their ends joined the same way. `kept` says
 *  whether the solve holds a constraint; arcs in `out` (pattern copies placed after the solve) are left alone. */
export function cycleClosingArcs(m: SketchModel, out: ReadonlySet<string>, kept: (constraintId: string) => boolean): Set<string> {
  const closing = new Set<string>();
  const arcs = m.curves.filter((c): c is SketchArc => c.type === "arc" && !out.has(c.id));
  if (arcs.length < 2) return closing;
  const parent = new Map<string, string>();
  const find = (p: string): string => {
    let r = p;
    while (parent.has(r)) r = parent.get(r)!;
    // Path compression: every point on the way now names the root.
    for (let q = p; q !== r; ) {
      const next = parent.get(q)!;
      parent.set(q, r);
      q = next;
    }
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  // Points the solve holds together, as p2p_coincident (planegcs.ts constraintPrims: Coincident, and Concentric of the
  // centres).
  for (const k of m.constraints) {
    if (k.driven || out.has(k.id) || !kept(k.id)) continue;
    if (k.kind.kind === "coincident") union(k.kind.a, k.kind.b);
    else if (k.kind.kind === "concentric") {
      const a = curveById(m, k.kind.a), b = curveById(m, k.kind.b);
      if ((a.type === "arc" || a.type === "circle") && (b.type === "arc" || b.type === "circle")) union(a.center, b.center);
    }
  }
  const centreOf = new Map(arcs.map((a) => [a.id, find(a.center)] as const));
  const pointOf = new Map(arcs.flatMap((a) => [a.start, a.end]).map((p) => [p, find(p)] as const));
  // Per centre, the arcs as edges between their ends' classes: an arc whose ends are already joined closes a cycle.
  const chains = new Map<string, string>();
  const findChain = (p: string): string => {
    let r = p;
    while (chains.has(r)) r = chains.get(r)!;
    return r;
  };
  for (const a of arcs) {
    const s = findChain(`${centreOf.get(a.id)}|${pointOf.get(a.start)}`), e = findChain(`${centreOf.get(a.id)}|${pointOf.get(a.end)}`);
    if (s === e) closing.add(a.id);
    else chains.set(s, e);
  }
  return closing;
}

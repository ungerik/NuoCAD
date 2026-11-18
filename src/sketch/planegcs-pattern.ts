// Sketch patterns in the planegcs solve (planegcs.ts calls these). Upstream holds a copy to its seed with one residual
// (solver.rs PatternPoint); planegcs has no such constraint, so each is spelled out in planegcs's own terms, all of them
// smooth where the copy, the seed and the centre meet (a spoke from the centre):
//   - a turn about the centre by a fixed angle is linear: q − c = R(p − c). planegcs scales a value only through a line
//     of fixed slope (`point_on_line_ppp` through fixed points (0, 0) and (1, k) holds y = k·x; its `proportional` would be
//     merged as an equality when both values are unknowns), so four helper points carry cos·u, sin·v, sin·u and cos·v of
//     u, v = p − c, and `difference` constraints add them up;
//   - a fixed offset is two `difference` constraints;
//   - a move along a live line is a step of fixed length at a fixed angle to it (`p2p_distance`, `l2l_angle_pppp`).
// Helper points start where the relation puts them and add as many equations as unknowns, so the degrees of freedom are
// the sketch's own; their constraints are tagged `<constraint>#<n>`, so a report names the pattern relation.
//
// planegcs's WebAssembly heap is fixed (about 22 MB): one connected group of a few hundred points already exhausts it, and
// a pattern joins all its copies into one group. Copies are fully determined by their seeds, so a copy that nothing but
// its own pattern relations refers to is left out of the solve and placed afterwards (pattern.ts followPatternSeeds,
// upstream's own pre-placement). An instance comes into the solve whole when any constraint, curve, hold or drag names
// one of its copies.

import type { Vec2 } from "../kernel/types.js";
import { constraintRefs, curveById, curvePoints, lineEnds, pointById, type ConstraintKind, type SketchConstraint, type SketchModel } from "./model.js";
import { cosSin, patternMove, patternsOf } from "./pattern.js";

type Primitive = Record<string, unknown> & { id: string; type: string };

/** How a solve treats the sketch's patterns: the ids it leaves out (copy points, copy curves and their relations of
 *  every instance nothing outside it refers to), the extra primitives it keeps, and the copy arc points held by their
 *  angle alone (patternPrims). */
export interface PatternPlan {
  readonly out: ReadonlySet<string>;
  readonly extra: readonly Primitive[];
  /** A copy point → the seed arc's centre and the copy arc's centre: one end of each copied arc in the solve. planegcs
   *  keeps an arc's ends at one radius from its centre itself (arc_rules), so a full relation on all three of its points
   *  would hold it one equation too many: a false redundancy, and a conflict once a turn's rounding makes the extra
   *  equation disagree. That end is held only by its angle about the centre, which the radius completes. */
  readonly relaxed: ReadonlyMap<string, { readonly seedCenter: string; readonly copyCenter: string }>;
}

/** The plan for a solve with `extra` (holds, drag targets, probes): a copy a drag or probe names is in the solve; a hold
 *  pins nothing a copy needs (its seeds hold it), so a hold on a copy left out is dropped rather than bring its instance
 *  in (Extend holds every point of the sketch). */
export function patternPlan(m: SketchModel, extra: readonly Primitive[]): PatternPlan {
  const patterns = patternsOf(m);
  if (!patterns.length) return { out: new Set(), extra, relaxed: new Map() };
  // Each copy point, copy curve and relation → its instance.
  const owner = new Map<string, number>();
  const entities: string[][] = [];
  const arcs: { seed: string; copy: string; n: number }[] = [];
  for (const p of patterns) {
    const seedCurves = p.entities.filter((id) => m.curves.some((c) => c.id === id));
    for (const inst of p.instances) {
      const n = entities.length;
      const ids = [...inst.curves, ...inst.points.map(([, q]) => q), ...inst.constraints];
      for (const id of ids) owner.set(id, n);
      entities.push(ids);
      inst.curves.forEach((copy, i) => {
        const seed = seedCurves[i];
        if (seed !== undefined) arcs.push({ seed, copy, n });
      });
    }
  }
  const touched = new Set<number>();
  const touch = (id: string, from?: number) => {
    const n = owner.get(id);
    if (n !== undefined && n !== from) touched.add(n);
  };
  for (const c of m.constraints) {
    const from = owner.get(c.id);
    const r = constraintRefs(c.kind);
    for (const id of r.points) touch(id, from);
    for (const id of r.curves) touch(id, from);
  }
  for (const c of m.curves) {
    const from = owner.get(c.id);
    for (const q of curvePoints(c)) touch(q, from);
  }
  const refs = (x: Primitive) => Object.entries(x).flatMap(([key, v]) => (key.endsWith("_id") && typeof v === "string" ? [v] : []));
  const isHold = (x: Primitive) => x.id.startsWith("#hold.");
  for (const x of extra) if (!isHold(x)) for (const id of refs(x)) touch(id);
  for (const q of m.points) if (q.fixed) touch(q.id);
  const out = new Set<string>();
  entities.forEach((ids, n) => {
    if (!touched.has(n)) for (const id of ids) out.add(id);
  });
  // Each copied arc in the solve holds one end by its angle alone, a different end for every arc: a matching of arcs to
  // ends (Kuhn's augmenting paths), so arcs chained end to end, in whatever order they were drawn, each get one. Ends no
  // other constraint names are tried first (a tie pulling on an end held that loosely converges poorly from afar).
  const named = new Set(m.constraints.flatMap((c) => (owner.has(c.id) ? [] : constraintRefs(c.kind).points)));
  const candidates: { seedCenter: string; copyCenter: string; ends: string[] }[] = [];
  for (const { seed, copy, n } of arcs) {
    if (!touched.has(n)) continue;
    const s = m.curves.find((c) => c.id === seed), c = m.curves.find((x) => x.id === copy);
    if (s?.type !== "arc" || c?.type !== "arc") continue;
    candidates.push({ seedCenter: s.center, copyCenter: c.center, ends: [c.start, c.end].sort((a, b) => Number(named.has(a)) - Number(named.has(b))) });
  }
  const holder = new Map<string, number>();
  const augment = (k: number, seen: Set<string>): boolean => {
    for (const q of candidates[k]!.ends) {
      if (seen.has(q)) continue;
      seen.add(q);
      const other = holder.get(q);
      if (other === undefined || augment(other, seen)) {
        holder.set(q, k);
        return true;
      }
    }
    return false;
  };
  candidates.forEach((_, k) => augment(k, new Set()));
  const relaxed = new Map<string, { seedCenter: string; copyCenter: string }>();
  for (const [q, k] of holder) relaxed.set(q, { seedCenter: candidates[k]!.seedCenter, copyCenter: candidates[k]!.copyCenter });
  return { out, extra: extra.filter((x) => !(isHold(x) && refs(x).some((id) => out.has(id)))), relaxed };
}

/** The planegcs primitives of a pattern relation in the solve. */
export function patternPrims(m: SketchModel, c: SketchConstraint, relaxed: PatternPlan["relaxed"] = new Map()): Primitive[] {
  const k = c.kind;
  const driving = !c.driven;
  if (k.kind === "pattern_radius") return [{ id: c.id, type: "equal_radius_cc", c1_id: k.a, c2_id: k.b, driving }];
  if (k.kind !== "pattern_point") throw new RangeError(`${c.id} is not a pattern relation`);
  // A copied arc's end: its direction from the copy's centre is the seed end's, turned by the relation's angle (a move
  // keeps directions); the copy arc's own rules put it at the radius.
  const arc = relaxed.get(k.q);
  if (arc) return [{ id: c.id, type: "l2l_angle_pppp", l1p1_id: arc.seedCenter, l1p2_id: k.p, l2p1_id: arc.copyCenter, l2p2_id: k.q, angle: k.angle, driving }];
  const out: Primitive[] = [];
  let n = 0;
  const tag = () => `${c.id}#${++n}`;
  const o = (id: string, prop: "x" | "y") => ({ o_id: id, prop });
  const point = (id: string, at: Vec2, fixed = false) => out.push({ id, type: "point", x: at[0], y: at[1], fixed });
  const diff = (a: string, ap: "x" | "y", b: string, bp: "x" | "y", d: { o_id: string; prop: "x" | "y" } | number) => out.push({ id: tag(), type: "difference", param1: o(a, ap), param2: o(b, bp), difference: d, driving });
  const steps = stepsOf(m, k);
  const target = pointById(m, k.q).pos;
  if (!steps.length) return [{ id: c.id, type: "p2p_coincident", p1_id: k.p, p2_id: k.q, driving }];
  let cur = k.p, at = pointById(m, k.p).pos;
  steps.forEach((s, i) => {
    const last = i === steps.length - 1;
    const to = s.apply(at);
    const next = last ? k.q : `${c.id}#h${i}`;
    if (!last) point(next, to);
    if (s.type === "offset") {
      diff(cur, "x", next, "x", s.by[0]);
      diff(cur, "y", next, "y", s.by[1]);
    } else if (s.type === "line") {
      const l = curveById(m, s.line);
      if (l.type !== "line") throw new RangeError(`pattern direction ${s.line} is not a line`);
      out.push({ id: tag(), type: "p2p_distance", p1_id: cur, p2_id: next, distance: Math.hypot(s.by[0], s.by[1]), driving });
      out.push({ id: tag(), type: "l2l_angle_pppp", l1p1_id: l.start, l1p2_id: l.end, l2p1_id: cur, l2p2_id: next, angle: Math.atan2(s.by[1], s.by[0]), driving });
    } else {
      // q − c = R(p − c), with u, v = p − c: S1 = (u, cos·u), S2 = (v, sin·v), S3 = (u, sin·u), S4 = (v, cos·v), W = q − c.
      const ctr = s.center, cpos = pointById(m, ctr).pos, [cos, sin] = cosSin(s.angle);
      const u = at[0] - cpos[0], v = at[1] - cpos[1];
      const h = (name: string) => `${c.id}#${name}${i}`;
      point(h("O"), [0, 0], true);
      point(h("Kc"), [1, cos], true);
      point(h("Ks"), [1, sin], true);
      const scaled = (name: string, of: "x" | "y", value: number, k: number, slope: string) => {
        point(h(name), [value, k * value]);
        diff(ctr, of, cur, of, o(h(name), "x"));
        out.push({ id: tag(), type: "point_on_line_ppp", p_id: h(name), lp1_id: h("O"), lp2_id: h(slope), driving });
      };
      scaled("S1", "x", u, cos, "Kc");
      scaled("S2", "y", v, sin, "Ks");
      scaled("S3", "x", u, sin, "Ks");
      scaled("S4", "y", v, cos, "Kc");
      point(h("W"), [to[0] - cpos[0], to[1] - cpos[1]]);
      diff(ctr, "x", next, "x", o(h("W"), "x"));
      diff(ctr, "y", next, "y", o(h("W"), "y"));
      diff(h("S2"), "y", h("S1"), "y", o(h("W"), "x")); // cos·u − sin·v = W.x
      diff(h("S4"), "y", h("W"), "y", o(h("S3"), "y")); // W.y − cos·v = sin·u
    }
    cur = next;
    at = last ? target : to;
  });
  return out;
}

type Step =
  | { readonly type: "turn"; readonly center: string; readonly angle: number; readonly apply: (q: Vec2) => Vec2 }
  | { readonly type: "offset"; readonly by: Vec2; readonly apply: (q: Vec2) => Vec2 }
  | { readonly type: "line"; readonly line: string; readonly by: Vec2; readonly apply: (q: Vec2) => Vec2 };

/** A pattern relation as the moves it makes in turn, each with where it takes a point now; none that moves nothing. */
function stepsOf(m: SketchModel, k: Extract<ConstraintKind, { kind: "pattern_point" }>): Step[] {
  const steps: Step[] = [];
  const [cos, sin] = cosSin(k.angle);
  if (k.center !== null && Math.abs(sin) + Math.abs(1 - cos) > 1e-15) {
    const c = pointById(m, k.center).pos;
    steps.push({ type: "turn", center: k.center, angle: k.angle, apply: (q) => [c[0] + (q[0] - c[0]) * cos - (q[1] - c[1]) * sin, c[1] + (q[0] - c[0]) * sin + (q[1] - c[1]) * cos] });
  }
  if (k.offset[0] !== 0 || k.offset[1] !== 0) steps.push({ type: "offset", by: k.offset, apply: (q) => [q[0] + k.offset[0], q[1] + k.offset[1]] });
  for (const d of k.directions) {
    if (!d || (d[1][0] === 0 && d[1][1] === 0)) continue;
    const [line, by] = d;
    const mv = patternMove(m, [0, 0], [d]);
    lineEnds(m, curveById(m, line));
    steps.push({ type: "line", line, by, apply: (q) => [q[0] + mv[0], q[1] + mv[1]] });
  }
  return steps;
}

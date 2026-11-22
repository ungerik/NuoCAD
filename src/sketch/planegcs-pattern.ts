// Sketch patterns in the planegcs solve (planegcs.ts calls these). Upstream holds a copy to its seed with one residual
// (solver.rs PatternPoint); planegcs has no such constraint, so each is spelled out in planegcs's own terms:
//   - a turn about the centre by a fixed angle: as far from the centre as the seed, at the turn's angle from the seed's
//     direction (`equal_length` of two helper lines, `l2l_angle_pppp`), which adds no unknowns. Near the centre, where
//     that angle is undefined, it is linear instead: q − c = R(p − c). planegcs scales a value only through a line of
//     fixed slope (`point_on_line_ppp` through fixed points (0, 0) and (1, k) holds y = k·x; its `proportional` would be
//     merged as an equality when both values are unknowns), so four helper points carry cos·u, sin·v, sin·u and cos·v of
//     u, v = p − c, and `difference` constraints add them up;
//   - a fixed offset is two `difference` constraints;
//   - a move along a live line is a step of fixed length at a fixed angle to it (`p2p_distance`, `l2l_angle_pppp`).
// Helper points start where the relation puts them and add as many equations as unknowns, so the degrees of freedom are
// the sketch's own; their constraints are tagged `<constraint>#<n>`, so a report names the pattern relation.
//
// planegcs's WebAssembly heap is fixed (about 22 MB, planegcs.ts MAX_GROUP_UNKNOWNS), and a pattern joins its copies to
// its seeds. Copies are fully determined by their seeds, so a copy enters the solve only as far as something outside its
// pattern refers to it (patternPlan); the rest is placed afterwards (pattern.ts followPatternSeeds, upstream's own
// pre-placement).

import type { Vec2 } from "../kernel/types.js";
import { constraintRefs, curveById, curvePoints, lineEnds, pointById, type ConstraintKind, type SketchConstraint, type SketchModel } from "./model.js";
import { cosSin, patternMove, patternsOf } from "./pattern.js";

type Primitive = Record<string, unknown> & { id: string; type: string };

/** A seed point nearer its pattern's centre than this (mm) is turned by the linear form (the angle form is singular
 *  there). */
const TURN_LINEAR_BELOW = 1e-3;

/** How a solve treats the sketch's patterns: the ids it leaves out (copy points, copy curves and their relations nothing
 *  outside the pattern refers to), the extra primitives it keeps, and the copy arc points held by their angle alone
 *  (patternPrims). */
export interface PatternPlan {
  readonly out: ReadonlySet<string>;
  readonly extra: readonly Primitive[];
  /** A copy point → the seed arc's centre and the copy arc's centre. planegcs keeps an arc's ends at one radius from its
   *  centre itself (arc_rules), so full relations on every point of the copied arcs about one centre would hold them as
   *  many equations too many as the arcs' ends are on that circle less one per chain: a false redundancy, and a conflict
   *  once rounding makes the extra equations disagree. Those ends are held only by their angle about the centre, which
   *  the radius completes. */
  readonly relaxed: ReadonlyMap<string, { readonly seedCenter: string; readonly copyCenter: string }>;
}

/**
 * The plan for a solve with `extra` (holds, drag targets, probes). A copy comes into the solve only as far as something
 * outside its pattern refers to it: a constraint or curve naming a copy point brings that point and its relation; one
 * naming a copy curve brings the curve, its points and relations (a circle's radius relation too); a relation in the
 * solve brings the copies it is steered by (another pattern's copy as a centre or direction). Everything else is placed
 * after the solve (pattern.ts followPatternSeeds). A drag target or probe on a copy brings it in; a hold pins nothing a
 * copy needs (its seeds hold it), so a hold on a copy left out is dropped rather than bring it in (Extend holds every
 * point of the sketch).
 */
export function patternPlan(m: SketchModel, extra: readonly Primitive[]): PatternPlan {
  const patterns = patternsOf(m);
  if (!patterns.length) return { out: new Set(), extra, relaxed: new Map() };
  const curves = new Map(m.curves.map((c) => [c.id, c]));
  const constraints = new Map(m.constraints.map((c) => [c.id, c]));
  const copyCurves = new Set<string>(), copyPoints = new Set<string>(), relations = new Set<string>();
  const relationOf = new Map<string, string[]>(); // a copy point or copy circle → the relations that hold it
  const seedArcOf = new Map<string, string>(); // a copy arc → its seed arc
  for (const p of patterns) {
    const seedCurves = p.entities.filter((id) => curves.has(id));
    for (const inst of p.instances) {
      inst.curves.forEach((id, i) => {
        copyCurves.add(id);
        if (seedCurves[i] !== undefined) seedArcOf.set(id, seedCurves[i]!);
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
  const isCopy = (id: string) => copyCurves.has(id) || copyPoints.has(id);
  const included = new Set<string>();
  const queue: string[] = [];
  const bring = (id: string) => {
    if (!isCopy(id) || included.has(id)) return;
    included.add(id);
    queue.push(id);
  };
  const named = new Set<string>();
  for (const c of m.constraints) {
    if (relations.has(c.id)) continue;
    const r = constraintRefs(c.kind);
    for (const id of [...r.points, ...r.curves]) {
      named.add(id);
      bring(id);
    }
  }
  for (const c of m.curves) {
    if (copyCurves.has(c.id)) continue;
    for (const q of curvePoints(c)) {
      named.add(q);
      bring(q);
    }
  }
  // What a primitive names: its `_id` keys, a parameter of an object (`{o_id, prop}`: an ellipse's radius across), and the
  // ellipse behind one of its hidden points (`#e2.f`, planegcs-ellipse.ts hidden), so a probe of a copy ellipse's radius
  // brings the copy in as a circle's does.
  const owner = (id: string) => /^#(.+)\.[^.]+$/.exec(id)?.[1] ?? id;
  const refs = (x: Primitive) =>
    Object.entries(x).flatMap(([key, v]) => {
      if (key.endsWith("_id") && typeof v === "string") return [owner(v)];
      const o = v !== null && typeof v === "object" ? (v as { o_id?: unknown }).o_id : undefined;
      return typeof o === "string" ? [o] : [];
    });
  const isHold = (x: Primitive) => x.id.startsWith("#hold.");
  for (const x of extra) {
    if (isHold(x)) continue;
    for (const id of refs(x)) {
      named.add(id);
      bring(id);
    }
  }
  const inRelations = new Set<string>();
  while (queue.length) {
    const id = queue.pop()!;
    const c = curves.get(id);
    if (c) for (const q of curvePoints(c)) bring(q);
    for (const r of relationOf.get(id) ?? []) {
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
  return { out, extra: extra.filter((x) => !(isHold(x) && refs(x).some((id) => out.has(id)))), relaxed: relaxArcEnds(m, [...included].filter((id) => curves.get(id)?.type === "arc"), seedArcOf, named) };
}

/**
 * Which copied arc ends are held by their angle alone. The arcs in the solve about one copy centre keep every end they
 * chain together on one circle: a chain of v ends carries v − 1 equations of its own, so v − 1 of its ends take the
 * angle alone and one keeps its full relation. An end shared by arcs about two centres (a lens) belongs to both chains
 * and is relaxed for one of them at most: a matching of the chains' places to ends (Kuhn's augmenting paths). Ends nothing
 * else names are relaxed first (a tie pulling on an end held that loosely converges poorly from afar).
 */
function relaxArcEnds(m: SketchModel, arcs: readonly string[], seedArcOf: ReadonlyMap<string, string>, named: ReadonlySet<string>): Map<string, { seedCenter: string; copyCenter: string }> {
  const curve = (id: string) => m.curves.find((c) => c.id === id);
  // Chains: the ends of the arcs about one copy centre, joined by the arcs.
  const parent = new Map<string, string>();
  const find = (q: string): string => {
    let r = q;
    while (parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  const chains = new Map<string, { seedCenter: string; copyCenter: string; ends: Set<string> }>();
  for (const id of arcs) {
    const c = curve(id), s = curve(seedArcOf.get(id) ?? "");
    if (c?.type !== "arc" || s?.type !== "arc") continue;
    const ka = `${c.center}|${c.start}`, kb = `${c.center}|${c.end}`;
    for (const k of [ka, kb]) if (!parent.has(k)) parent.set(k, k);
    parent.set(find(ka), find(kb));
  }
  for (const id of arcs) {
    const c = curve(id), s = curve(seedArcOf.get(id) ?? "");
    if (c?.type !== "arc" || s?.type !== "arc") continue;
    const root = find(`${c.center}|${c.start}`);
    const chain = chains.get(root) ?? { seedCenter: s.center, copyCenter: c.center, ends: new Set<string>() };
    chain.ends.add(c.start).add(c.end);
    chains.set(root, chain);
  }
  // One place per end of a chain but one.
  const places: { seedCenter: string; copyCenter: string; ends: string[] }[] = [];
  for (const chain of chains.values()) {
    const ends = [...chain.ends].sort((a, b) => Number(named.has(a)) - Number(named.has(b)));
    for (let i = 1; i < ends.length; i++) places.push({ seedCenter: chain.seedCenter, copyCenter: chain.copyCenter, ends });
  }
  const holder = new Map<string, number>();
  const augment = (k: number, seen: Set<string>): boolean => {
    for (const q of places[k]!.ends) {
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
  places.forEach((_, k) => augment(k, new Set()));
  const relaxed = new Map<string, { seedCenter: string; copyCenter: string }>();
  for (const [q, k] of holder) relaxed.set(q, { seedCenter: places[k]!.seedCenter, copyCenter: places[k]!.copyCenter });
  return relaxed;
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
      out.push({ id: tag(), type: "p2p_distance", p1_id: cur, p2_id: next, distance: Math.sqrt(s.by[0] * s.by[0] + s.by[1] * s.by[1]), driving });
      out.push({ id: tag(), type: "l2l_angle_pppp", l1p1_id: l.start, l1p2_id: l.end, l2p1_id: cur, l2p2_id: next, angle: Math.atan2(s.by[1], s.by[0]), driving });
    } else if (Math.sqrt((at[0] - pointById(m, s.center).pos[0]) ** 2 + (at[1] - pointById(m, s.center).pos[1]) ** 2) > TURN_LINEAR_BELOW) {
      // Away from the centre: as far from it as the seed, at the turn's angle from the seed's direction. No unknowns of its
      // own (two helper lines), so a solve with many copies in it stays within planegcs's heap.
      const lp = `${c.id}#lp${i}`, lq = `${c.id}#lq${i}`;
      out.push({ id: lp, type: "line", p1_id: s.center, p2_id: cur }, { id: lq, type: "line", p1_id: s.center, p2_id: next });
      out.push({ id: tag(), type: "equal_length", l1_id: lp, l2_id: lq, driving });
      out.push({ id: tag(), type: "l2l_angle_pppp", l1p1_id: s.center, l1p2_id: cur, l2p1_id: s.center, l2p2_id: next, angle: s.angle, driving });
    } else {
      // At the centre the angle is undefined: q − c = R(p − c) as linear equations, smooth where seed, copy and centre
      // meet. With u, v = p − c: S1 = (u, cos·u), S2 = (v, sin·v), S3 = (u, sin·u), S4 = (v, cos·v), W = q − c.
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

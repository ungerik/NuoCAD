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
// pattern refers to it (pattern-copies.ts).

import type { Vec2 } from "../kernel/types.js";
import { curveById, lineEnds, pointById, type ConstraintKind, type SketchConstraint, type SketchModel } from "./model.js";
import { cosSin, patternMove } from "./pattern.js";
import { copiesInSolve } from "./pattern-copies.js";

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

/** The plan for a solve with `extra` (holds, drag targets, probes): the copies nothing refers to are left out
 *  (pattern-copies.ts). A drag target or probe on a copy brings it in; a hold on a copy left out is dropped. */
export function patternPlan(m: SketchModel, extra: readonly Primitive[]): PatternPlan {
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
  const copies = copiesInSolve(m, extra.flatMap((x) => (isHold(x) ? [] : refs(x))));
  if (!copies) return { out: new Set(), extra, relaxed: new Map() };
  const { out, included, named, seedOf } = copies, arcs = new Set(m.curves.flatMap((c) => (c.type === "arc" ? [c.id] : [])));
  return { out, extra: extra.filter((x) => !(isHold(x) && refs(x).some((id) => out.has(id)))), relaxed: relaxArcEnds(m, [...included].filter((id) => arcs.has(id)), seedOf, named) };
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

// The connected groups of a sketch: the parts its constraints and curves join, each a sketch of its own that solves, and is
// determined or free, whatever the others do (upstream's solver works per connected component too). A solve leaves out the
// groups that already stand solved, and what the constraints determine is read per group (planegcs.ts), so an edit costs
// the groups it touches rather than the whole sketch.

import { constraintRefs, curvePoints, isDimension, type SketchConstraint, type SketchModel } from "./model.js";
import { offsetSolveTerms } from "./offset.js";
import { patternsOf } from "./pattern.js";

/** A sketch in its connected groups. */
export interface Connected {
  /** Each group in sketch order, with the fixed geometry it refers to (which joins nothing: any number of groups may be
   *  held against the origin or a projected line). The points, curves and constraints are the sketch's own objects. */
  readonly groups: readonly SketchModel[];
  /** Constraints among fixed geometry alone (between two projected points), which are in no group on their own account. */
  readonly fixed: readonly SketchConstraint[];
}

/**
 * `m` in its connected groups. A driven dimension measures and constrains nothing, so it joins nothing and is in no group.
 * A pattern or an offset joins everything it lists and is in its group. A fixed point, and a curve of fixed points alone,
 * that no group refers to is in none.
 */
export function connectedGroups(m: SketchModel): Connected {
  const points = new Map(m.points.map((p, i) => [p.id, { it: p, i }]));
  const curves = new Map(m.curves.map((c, i) => [c.id, { it: c, i }]));
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while (parent.get(r) !== r) r = parent.get(r)!;
    while (parent.get(a) !== r) {
      const next = parent.get(a)!;
      parent.set(a, r);
      a = next;
    }
    return r;
  };
  // What can move: the free points, the copies of an offset that the solve moves with its sources though the offset marks
  // them fixed, and the curves with an unknown of their own (a radius, an arc's angles).
  const { freed } = offsetSolveTerms(m);
  for (const p of m.points) if (!p.fixed || freed.has(p.id)) parent.set(p.id, p.id);
  for (const c of m.curves) if (c.type !== "line" && c.type !== "spline") parent.set(c.id, c.id);

  /** What `ids` name: the ids of points, and of curves with their own points beside them. */
  const reach = (ids: readonly string[]): Reach => {
    const r: Reach = { points: [], curves: [] };
    for (const id of ids) {
      if (points.has(id)) r.points.push(id);
      const c = curves.get(id)?.it;
      if (!c) continue;
      r.curves.push(id);
      for (const p of curvePoints(c)) if (points.has(p)) r.points.push(p);
    }
    return r;
  };
  /** Joins what can move of `r`; one of them, or null when all of it is fixed. */
  const join = (r: Reach): string | null => {
    let first: string | null = null;
    for (const list of [r.points, r.curves]) {
      for (const id of list) {
        if (!parent.has(id)) continue;
        if (first === null) first = id;
        else {
          const a = find(first), b = find(id);
          if (a !== b) parent.set(b, a);
        }
      }
    }
    return first;
  };

  const ties: { at: string | null; reach: Reach; constraint?: SketchConstraint; pattern?: Patterns[number]; offset?: Offsets[number] }[] = [];
  const tie = (ids: readonly string[], of: Omit<(typeof ties)[number], "at" | "reach"> = {}) => {
    const r = reach(ids);
    ties.push({ at: join(r), reach: r, ...of });
  };
  for (const p of m.points) tie([p.id]);
  for (const c of m.curves) tie([c.id]);
  for (const c of m.constraints) {
    if (c.driven && isDimension(c.kind)) continue;
    const refs = constraintRefs(c.kind);
    tie([...refs.points, ...refs.curves], { constraint: c });
  }
  for (const p of patternsOf(m)) {
    const steered = p.kind.type === "circular" ? [p.kind.center] : [p.kind.direction, p.kind.direction2].filter((id) => id !== null);
    tie([...p.entities, ...steered, ...p.instances.flatMap((i) => [...i.curves, ...i.points.flat()])], { pattern: p });
  }
  for (const o of m.offsets ?? []) tie([...o.sources.map((s) => s.curve), ...o.outputs, ...(o.roles ?? []).flatMap((r) => [r.output, r.start, r.end])], { offset: o });

  const groups = new Map<string, Group>();
  const still: { reach: Reach; constraint: SketchConstraint }[] = [];
  for (const t of ties) {
    if (t.at === null) {
      if (t.constraint) still.push({ reach: t.reach, constraint: t.constraint });
      continue;
    }
    const root = find(t.at);
    let g = groups.get(root);
    if (!g) groups.set(root, (g = { points: new Set(), curves: new Set(), constraints: [], patterns: [], offsets: [] }));
    for (const p of t.reach.points) g.points.add(p);
    for (const c of t.reach.curves) g.curves.add(c);
    if (t.constraint) g.constraints.push(t.constraint);
    if (t.pattern) g.patterns.push(t.pattern);
    if (t.offset) g.offsets.push(t.offset);
  }
  // A constraint among fixed geometry (a fixed point on a projected line) says how a group's own constraints on that
  // geometry are read: it goes with every group that refers to all of it.
  for (const g of still.length ? groups.values() : []) {
    const beside = still.filter((t) => t.reach.points.every((p) => g.points.has(p)) && t.reach.curves.every((c) => g.curves.has(c)));
    if (beside.length) g.constraints = m.constraints.filter((c) => g.constraints.includes(c) || beside.some((t) => t.constraint === c));
  }
  /** The sketch's own objects, in its order. */
  const inOrder = <T>(ids: ReadonlySet<string>, of: ReadonlyMap<string, { it: T; i: number }>): T[] => [...ids].map((id) => of.get(id)!).sort((a, b) => a.i - b.i).map((x) => x.it);
  return {
    groups: [...groups.values()].map((g) => ({
      points: inOrder(g.points, points),
      curves: inOrder(g.curves, curves),
      constraints: g.constraints,
      counters: m.counters,
      ...(g.patterns.length ? { patterns: g.patterns } : {}),
      ...(g.offsets.length ? { offsets: g.offsets } : {}),
    })),
    fixed: still.map((t) => t.constraint),
  };
}

type Patterns = NonNullable<SketchModel["patterns"]>;
type Offsets = NonNullable<SketchModel["offsets"]>;

interface Reach {
  readonly points: string[];
  readonly curves: string[];
}

interface Group {
  readonly points: Set<string>;
  readonly curves: Set<string>;
  constraints: SketchConstraint[];
  readonly patterns: Patterns;
  readonly offsets: Offsets;
}

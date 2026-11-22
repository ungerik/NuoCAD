// Mirrored arcs in the planegcs solve. Upstream's mirror (crates/engine/src/cmd/sketch_modify.rs mirror) holds every
// copied point symmetric to its original about the mirror line: an arc's centre and both its ends. planegcs keeps an
// arc's ends at one radius from its centre itself (arc_rules), so once the centre and one end are mirrored the other end
// has one freedom left (its angle) and its Symmetric holds two: one equation too many. planegcs named it redundant, and a
// solve that moved the arc (a Move of it) could fail on the near-duplicate equation. The sketch keeps upstream's
// constraints; the solve holds that end by the arc's sweep instead, the copy's equal to its original's (a reflection
// keeps the sweep and turns the direction over), which is the one equation the end needs.

import { pointById, type SketchArc, type SketchModel } from "./model.js";

/** A planegcs primitive as the solver builds them. */
type Primitive = { id: string; type: string; [k: string]: unknown };

/** The Symmetric constraints whose end the solve holds by its arc's sweep instead, each with what replaces it. Arcs in
 *  `out` (pattern copies placed after the solve) are left alone. */
export function mirroredArcEnds(m: SketchModel, out: ReadonlySet<string>): Map<string, Primitive[]> {
  const relaxed = new Map<string, Primitive[]>();
  const sym = m.constraints.filter((k): k is typeof k & { kind: { kind: "symmetric" } } => k.kind.kind === "symmetric" && !k.driven);
  if (!sym.length) return relaxed;
  /** The Symmetric holding `p` and `q` about `l`, by id. */
  const byPair = new Map<string, string>();
  for (const k of sym) {
    byPair.set(`${k.kind.a}|${k.kind.b}|${k.kind.curve}`, k.id);
    byPair.set(`${k.kind.b}|${k.kind.a}|${k.kind.curve}`, k.id);
  }
  /** How `q` is the image of `p` about `l`: the same point (on the line), a Symmetric (its id), or not at all (null). */
  const imageOf = (p: string, q: string, l: string): string | true | null => (p === q ? true : (byPair.get(`${p}|${q}|${l}`) ?? null));
  const arcs = m.curves.filter((c): c is SketchArc => c.type === "arc" && !out.has(c.id));
  const index = new Map(arcs.map((a, i) => [a.id, i] as const));
  const byPoint = new Map<string, SketchArc[]>();
  for (const a of arcs) for (const q of new Set([a.start, a.end, a.center])) byPoint.set(q, [...(byPoint.get(q) ?? []), a]);
  const symsOf = new Map<string, (typeof sym)[number][]>();
  for (const k of sym) for (const q of [k.kind.a, k.kind.b]) symsOf.set(q, [...(symsOf.get(q) ?? []), k]);
  // Pairs: a copy (the later arc) and its original, mirrored about one line. A reflection runs an arc the other way
  // round, so the copy, stored anticlockwise, starts at the image of the original's end. A point on the line is its own
  // image: the original's and the copy's are one point.
  const pairs: { seed: SketchArc; copy: SketchArc; ends: [string, string | true][] }[] = [];
  const paired = new Set<string>();
  for (const copy of arcs) {
    for (const k of new Set([copy.start, copy.end, copy.center].flatMap((q) => symsOf.get(q) ?? []))) {
      const l = k.kind.curve;
      for (const seed of [...(byPoint.get(k.kind.a) ?? []), ...(byPoint.get(k.kind.b) ?? [])]) {
        if (seed === copy || index.get(seed.id)! > index.get(copy.id)!) continue;
        const centre = imageOf(seed.center, copy.center, l), start = imageOf(seed.end, copy.start, l), end = imageOf(seed.start, copy.end, l);
        if (centre === null || start === null || end === null) continue;
        if (paired.has(`${seed.id}|${copy.id}`)) continue;
        paired.add(`${seed.id}|${copy.id}`);
        pairs.push({ seed, copy, ends: [[copy.start, start], [copy.end, end]] });
      }
    }
  }
  // The copies about one centre that share ends hold them on one circle: a chain of v ends has v − 1 to spare, so each
  // end but one is held by a sweep, walking the chain from an end that is held otherwise (on the line, or already
  // relaxed for another centre) where it has one.
  const done = new Set<string>(); // ends held by a sweep
  const byCentre = new Map<string, typeof pairs>();
  for (const x of pairs) byCentre.set(x.copy.center, [...(byCentre.get(x.copy.center) ?? []), x]);
  for (const group of byCentre.values()) {
    const left = [...group];
    while (left.length) {
      // One chain: the pairs reached from the first one left through shared ends.
      const chain = [left.shift()!];
      for (let grew = true; grew; ) {
        grew = false;
        for (let i = left.length - 1; i >= 0; i--) {
          const ends = new Set(chain.flatMap((x) => [x.copy.start, x.copy.end]));
          if (ends.has(left[i]!.copy.start) || ends.has(left[i]!.copy.end)) {
            chain.push(...left.splice(i, 1));
            grew = true;
          }
        }
      }
      const symOf = new Map(chain.flatMap((x) => x.ends.filter((e): e is [string, string] => e[1] !== true)));
      const ends = [...new Set(chain.flatMap((x) => [x.copy.start, x.copy.end]))];
      const known = new Set([ends.find((e) => !symOf.has(e) || done.has(e)) ?? ends[0]!]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const x of chain) {
          const [s, e] = [x.copy.start, x.copy.end];
          if (known.has(s) === known.has(e)) continue;
          const w = known.has(s) ? e : s;
          known.add(w);
          grew = true;
          const k = symOf.get(w);
          if (k === undefined || done.has(w) || relaxed.has(k)) continue;
          done.add(w);
          relaxed.set(k, sweepPrims(m, k, x.seed, x.copy));
        }
      }
    }
  }
  return relaxed;
}

/** The copy's sweep held equal to its original's, through a radius of its own (`<k>#sweep`, a free parameter): the two
 *  arcs' end angle less start angle, each equal to it. */
function sweepPrims(m: SketchModel, k: string, seed: SketchArc, copy: SketchArc): Primitive[] {
  const sweep = `${k}#sweep`;
  // As curvePrims (planegcs.ts) starts the original's angles: its end angle past its start angle, by at most a turn.
  const c = pointById(m, seed.center).pos;
  const angle = (q: string) => Math.atan2(pointById(m, q).pos[1] - c[1], pointById(m, q).pos[0] - c[0]);
  let swept = angle(seed.end) - angle(seed.start);
  while (swept <= 0) swept += 2 * Math.PI;
  const angles = (a: string) => ({ param1: { o_id: a, prop: "start_angle" }, param2: { o_id: a, prop: "end_angle" } });
  return [
    { id: sweep, type: "circle", c_id: copy.center, radius: swept },
    { id: `${k}#1`, type: "difference", ...angles(seed.id), difference: { o_id: sweep, prop: "radius" } },
    { id: `${k}#2`, type: "difference", ...angles(copy.id), difference: { o_id: sweep, prop: "radius" } },
  ];
}

// inspect.clearance (upstream crates/engine/src/cmd/clearance.rs and crates/engine/src/schema/clearance.rs at
// 0d753a903ace19a2d8c0ddee6f98d845df70b223; behaviour re-implemented from reading, see ATTRIBUTION.md): in one
// call, which bodies overlap and by how much, which come closer than a clearance and where, and each body's nearest
// neighbours. Its parameters, defaults, refusals and result fields are upstream's.
//
// Where NuoCAD differs:
// - Every pair whose boxes, grown by half the clearance each, meet is measured on the exact faces (src/ops/clearance.ts);
//   upstream first rules pairs out by their display meshes. Nothing is measured on a mesh, so `exact` is never false.
// - Bodies are checked as the world shows them (worldBodies, step A1): a component's body once per place, moved there,
//   a further place named "Block (Bracket:2)" as upstream's world names; `skip_within` is upstream's. NuoCAD has no
//   envelopes, library threads or mesh bodies yet: `envelopes` and `ignore_thread_engagement` change nothing,
//   `thread_engagements` and `thread_hand_mismatches` are always empty, and no mesh body is listed as unchecked.
// - A body that names none is UnresolvedReference listing the bodies (upstream: "no solid body `n`").
// - Each near pair and overlap carries `a_side` and `b_side` (NuoCAD's): the body's maker step and the faces at the
//   closest point, by the step that last built the body and their roles, so a requirement can name them
//   (docs/plans/2026-12-16-clearance-requirements.md).

import { KernelFailure, type Body } from "../../kernel/types.js";
import { badParams, fail, ok, unresolvedReference } from "../errors.js";
import { boxDistance, boxesMeet, measurePair, sideOf, type PairOutcome } from "../clearance.js";
import { skipKeepsPair, worldBodies, worldState } from "../worldBodies.js";
import { contactInfo, declaredContact } from "../requirements.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { array, flag, integer, nullable, number, object, oneOf, optional, point3, string, text, tuple, type Infer, type Schema } from "../schema.js";

const ID = "inspect.clearance";
/** Upstream's limits (schema/clearance.rs). */
export const MAX_CLEARANCE = 1e6;
export const MAX_NEAREST = 1000;
export const MAX_PAIR_LIST = 100_000;

/** The note of a call that leaves no pair to check, whatever left it out (one body alone in `bodies` has its own). */
const NOTHING_CHECKED = "no pair of solid bodies was left to check, so nothing was checked for overlap or clearance: fewer than two solid bodies are in play, or `bodies`, `against`, `pairs` or `skip_within` leave none; empty `overlaps` and `near` do not mean the bodies are clear";

/** A number from `min` to `max` (the schema builder has no ranged number). */
export function between(min: number, max: number, description: string): Schema<number> {
  const base = number(description);
  const expected = `a number from ${min} to ${max}`;
  return { ...base, check: (v, at) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? null : { pointer: at, expected, got: v }), json: () => ({ ...base.json(), minimum: min, maximum: max }) };
}

/** Free keys, each a list: `nearest` by body name. */
function byBody<T>(item: Schema<T>, description: string): Schema<Record<string, T[]>> {
  const list = array(item);
  return {
    kind: "object",
    optional: false,
    description,
    check: (v, at) => {
      if (v === null || typeof v !== "object" || Array.isArray(v)) return { pointer: at, expected: "an object", got: v };
      for (const [k, x] of Object.entries(v)) {
        const f = list.check(x, `${at}/${k}`);
        if (f) return f;
      }
      return null;
    },
    json: () => ({ type: "object", "x-kind": "object", additionalProperties: list.json(), description }),
  };
}

const names = (description: string) => optional(nullable(array(text(), { max: 20_000 }, description)));

const params = object({
  bodies: names("the bodies to check, by name (default: every body but those in `against`)"),
  against: names("only pairs with one body in `bodies` and the other here"),
  pairs: optional(nullable(array(tuple([text(), text()]), { max: MAX_PAIR_LIST }, "exactly these pairs, [[body_a, body_b], …], not with `bodies` or `against`; a body paired with itself is refused, a pair listed twice or in both orders is checked once"))),
  clearance: optional(nullable(between(0, MAX_CLEARANCE, "mm (default 0): report pairs closer than this"))),
  min_volume: optional(nullable(between(0, Number.MAX_VALUE, "mm³ (default 0.01): smaller overlaps count as contact"))),
  tolerance: optional(nullable(between(0, 1, "mm (default 1e-6): a gap below it is contact, 0"))),
  nearest: optional(nullable(between(0, MAX_NEAREST, "n: each body of `bodies` gets its n nearest others"))),
  skip_within: optional(nullable(oneOf(["occurrence", "component"], "pairs of bodies of one placement (occurrence), or of one component placed in the design and what it holds (component), are skipped"))),
  envelopes: optional(nullable(flag("component envelopes checked instead of the bodies inside them; NuoCAD has no component envelopes yet, so it changes nothing"))),
  ignore_thread_engagement: optional(nullable(flag("leave a threaded part seated in a tapped hole of its own thread out of overlaps and near; NuoCAD has no library threads yet, so it changes nothing"))),
  evidence: optional(nullable(flag("NuoCAD's: each overlap (and each intended pair that overlaps) carries `evidence_mesh`, the shared volume's triangles, for a view to draw in red"))),
});

const side = object({
  maker: string("the step that made the body: its identity through renames"),
  faces: array(object({ step: string("the step that last built the body"), role: string("the face's role in that step's topology") }), {}, "the faces at the point (two or three at an edge or a corner; none for an overlap's centre, inside both bodies)"),
  at: point3("the point"),
});
const box = object({ min: point3(), max: point3() });
const evidenceMesh = optional(object({ positions: array(number(), {}, "xyz per vertex, mm"), indices: array(integer(), {}, "three vertex indices per triangle") }, "with `evidence`: the shared volume's triangles"));
const overlap = object({
  a: string(),
  b: string(),
  volume_mm3: number(),
  area_mm2: number("the shared part's surface area"),
  bbox: box,
  center: point3("the shared part's centre of mass"),
  a_side: side,
  b_side: side,
  evidence_mesh: evidenceMesh,
});
const near = object({
  a: string(),
  b: string(),
  distance_mm: number(),
  from: point3("the closest point on a"),
  to: point3("the closest point on b"),
  overlap_mm3: optional(number("a contact's shared volume below min_volume")),
  a_side: side,
  b_side: side,
});
const unchecked = object({ a: string(), b: nullable(string()), reason: string(), distance_mm: optional(number("the distance, when it could be measured")) });

const savedSide = object({ body: string("the body as the saved contact names it now") });
const intended = object({
  a: string(),
  b: string(),
  reason: string("why the two are meant to meet, as saved"),
  volume_mm3: optional(number("the volume they share, when they overlap")),
  distance_mm: optional(number("how far apart they are, when they do not overlap (0 in contact)")),
  saved: optional(object({ a: savedSide, b: savedSide }, "the saved contact's two sides: pass them to assembly.intended_contact.remove")),
  evidence_mesh: evidenceMesh,
});

const result = object({
  overlaps: array(overlap),
  near: array(near, {}, "nearest first"),
  intended: optional(array(intended, {}, "pairs that overlap or are closer than `clearance` but are saved as intended contacts (assembly.intended_contact.add): left out of overlaps and near; absent when there are none")),
  thread_engagements: array(object({}), { max: 0 }, "always empty: NuoCAD has no library threads"),
  thread_hand_mismatches: array(object({}), { max: 0 }, "always empty: NuoCAD has no library threads"),
  nearest: byBody(object({ body: string(), distance_mm: number() }), "by body: its nearest others, nearest first (0 for a pair that overlaps); pairs in unchecked are left out"),
  unchecked: array(unchecked, {}, "pairs whose overlap or distance could not be worked out, with the reason"),
  unchecked_count: integer("non-zero: the check is incomplete"),
  bodies: integer("the bodies checked"),
  pairs_checked: integer(),
  pairs_reused: integer("of those, measured by an earlier call: neither body changed since"),
  pairs_pruned: integer("ruled out by their boxes"),
  pairs_tested: integer(),
  truncated: flag(),
  ms: number(),
  elapsed_ms: number(),
  note: optional(string("the call makes no pair, so nothing was checked: one body in `bodies` and no `against`, fewer than two solid bodies, or `bodies`, `against`, `pairs` or `skip_within` leave none")),
  param_warnings: array(string()),
});

export type ClearanceParams = Infer<typeof params>;
export type ClearanceResult = Infer<typeof result>;

/** The pair keys a measure reads (Replayer.pairKnown): an earlier call measured the pair when its distance is cached. */
const DISTANCE_KEY = `distance\u0000${JSON.stringify([null, null])}`;

/** How much further apart than the bodies their boxes may read, at most: a body's box is worked out to its exact faces'
 *  extremes numerically (OCCT's AddOptimal). */
const BOX_MARGIN_MM = 1e-4;

/** inspect.clearance over a document: the selection rules, then each pair's measure (shared with requirements). */
export function clearance(p: ClearanceParams, doc: ReadContext) {
  const started = performance.now();
  const gap = p.clearance ?? 0;
  const minVolume = p.min_volume ?? 0.01;
  const tolerance = p.tolerance ?? 1e-6;
  const nearestCount = Math.floor(p.nearest ?? 0);
  // Every body where the world shows it: a component placed twice brings its bodies twice.
  const world = worldBodies(doc.state, doc.replayer);
  const ws = worldState(doc.state, doc.replayer, world);
  const all = [...world.keys()];
  const index = new Map(all.map((n, i) => [n, i]));
  const named = (key: "bodies" | "against") => {
    const list = p[key] ?? [];
    const out: number[] = [];
    for (let k = 0; k < list.length; k++) {
      const i = index.get(list[k]!);
      if (i === undefined) return fail({ ...unresolvedReference(list[k], list[k]!, all, "bodies"), context: { pointer: `/${key}/${k}`, ref: list[k], candidates: all } });
      if (!out.includes(i)) out.push(i);
    }
    return ok(out);
  };
  const givenPairs = p.pairs != null;
  if (givenPairs && (p.bodies != null || p.against != null)) return fail(badParams(ID, "/pairs", "absent when `bodies` or `against` is given: `pairs` lists exactly the pairs to check", p.pairs));
  const againstR = p.against != null ? named("against") : ok(null);
  if (!againstR.ok) return againstR;
  const against = againstR.value;
  let pairSet: Set<string> | null = null;
  if (givenPairs) {
    pairSet = new Set();
    for (let k = 0; k < p.pairs!.length; k++) {
      const [a, b] = p.pairs![k]!;
      if (a === b) return fail(badParams(ID, `/pairs/${k}`, `two different bodies: \`${a}\` is not checked against itself`, p.pairs![k]));
      for (const [n, at] of [[a, 0], [b, 1]] as const) if (!index.has(n)) return fail({ ...unresolvedReference(n, n, all, "bodies"), context: { pointer: `/pairs/${k}/${at}`, ref: n, candidates: all } });
      const i = index.get(a)!, j = index.get(b)!;
      pairSet.add(`${Math.min(i, j)},${Math.max(i, j)}`);
    }
  }
  let subjects: number[];
  if (pairSet) subjects = [...new Set([...pairSet].flatMap((k) => k.split(",").map(Number)))].sort((x, y) => x - y);
  else if (p.bodies == null) subjects = all.map((_, i) => i).filter((i) => !against?.includes(i));
  else {
    const r = named("bodies");
    if (!r.ok) return r;
    subjects = r.value;
  }
  const isSubject = new Set(subjects);
  const isAgainst = new Set(against ?? []);
  const allowed = (i: number, j: number) => {
    if (i === j) return false;
    if (!skipKeepsPair(p.skip_within, world.get(all[i]!)!.path, world.get(all[j]!)!.path)) return false;
    if (pairSet && !pairSet.has(`${Math.min(i, j)},${Math.max(i, j)}`)) return false;
    return against === null ? isSubject.has(i) && isSubject.has(j) : (isSubject.has(i) && isAgainst.has(j)) || (isSubject.has(j) && isAgainst.has(i));
  };
  const bodyOf = (i: number) => world.get(all[i]!)!.body;
  const boxOf = (i: number) => doc.replayer.measure(bodyOf(i)).bbox;
  // Every allowed pair once, in the design's order; those whose grown boxes meet are measured.
  const pairs: [number, number][] = [];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) if (allowed(i, j)) pairs.push([i, j]);
  const close = pairs.filter(([i, j]) => boxesMeet(boxOf(i), boxOf(j), gap / 2 + tolerance));
  const reused = close.filter(([i, j]) => doc.replayer.pairKnown(bodyOf(i), bodyOf(j), DISTANCE_KEY)).length;
  const outcomes = close.map(([i, j]) => measurePair(doc.replayer, bodyOf(i), bodyOf(j), minVolume, tolerance));

  const name = (i: number) => all[i]!;
  // The shared volume's triangles, when asked: a kernel that cannot mesh it leaves the overlap without them.
  const evidenceOf = (a: Body, b: Body) => {
    try {
      return doc.replayer.overlapMesh(a, b);
    } catch (e) {
      if (e instanceof KernelFailure) return null;
      throw e;
    }
  };
  const overlaps: Infer<typeof overlap>[] = [];
  const nearList: Infer<typeof near>[] = [];
  const uncheckedList: Infer<typeof unchecked>[] = [];
  const known = new Map<string, number>();
  const failed = new Set<string>();
  close.forEach(([i, j], k) => {
    const r: PairOutcome = outcomes[k]!;
    const key = `${i},${j}`;
    if (r.unchecked) {
      uncheckedList.push({ a: name(i), b: name(j), reason: r.unchecked, ...(r.distance ? { distance_mm: r.distance.distance } : {}) });
      failed.add(key);
      return;
    }
    if (r.overlap && !r.distance) {
      const o = r.overlap;
      const mesh = p.evidence ? evidenceOf(bodyOf(i), bodyOf(j)) : null;
      overlaps.push({ a: name(i), b: name(j), volume_mm3: o.volume_mm3, area_mm2: o.area_mm2, bbox: o.bbox, center: o.center, a_side: sideOf(ws, doc.replayer, name(i), o.center, false), b_side: sideOf(ws, doc.replayer, name(j), o.center, false), ...(mesh ? { evidence_mesh: mesh } : {}) });
      known.set(key, 0);
      return;
    }
    const d = r.distance!;
    known.set(key, d.distance);
    if (d.distance < gap) {
      nearList.push({ a: name(i), b: name(j), distance_mm: d.distance, from: d.from, to: d.to, ...(r.overlap ? { overlap_mm3: r.overlap.volume_mm3 } : {}), a_side: sideOf(ws, doc.replayer, name(i), d.from), b_side: sideOf(ws, doc.replayer, name(j), d.to) });
    }
  });
  nearList.sort((x, y) => x.distance_mm - y.distance_mm);
  // Pairs saved as intended contacts (upstream #32248) are listed apart, not as clashes or near misses.
  const intendedList: Infer<typeof intended>[] = [];
  const apart = <T extends { a: string; b: string }>(list: T[], row: (x: T) => { volume_mm3?: number; distance_mm?: number }): T[] =>
    list.filter((x) => {
      const c = declaredContact(doc.state, x.a, x.b);
      if (!c) return true;
      const info = contactInfo(doc.state, c);
      intendedList.push({ a: x.a, b: x.b, reason: c.reason, ...row(x), saved: { a: { body: info.a.body }, b: { body: info.b.body } } });
      return false;
    });
  const overlapsLeft = apart(overlaps, (o) => ({ volume_mm3: o.volume_mm3, ...(o.evidence_mesh ? { evidence_mesh: o.evidence_mesh } : {}) }));
  const nearLeft = apart(nearList, (n) => ({ distance_mm: n.distance_mm }));

  // Each subject's nearest others: pairs already measured as they came out, the rest measured now.
  // By a Map: a body may be named __proto__, which an object literal's assignment would take as its prototype.
  const nearestRows = new Map<string, { body: string; distance_mm: number }[]>();
  if (nearestCount > 0) {
    for (const i of subjects) {
      const rows: { body: string; distance_mm: number }[] = [];
      // The others by how close their boxes come, which no measure can be below (a distance below the tolerance measures
      // 0): once the count is filled, a body whose box is further away than the last of them is not measured. Every pair
      // would otherwise cost an exact distance.
      const others = all.flatMap((_, j) => {
        if (!allowed(i, j)) return [];
        const apart = boxDistance(boxOf(i), boxOf(j)) - BOX_MARGIN_MM;
        return [{ j, atLeast: apart < tolerance ? 0 : apart }];
      });
      others.sort((x, y) => x.atLeast - y.atLeast || x.j - y.j);
      let last = Infinity; // the distance of the nearestCount-th nearest so far
      const found: number[] = [];
      for (const { j, atLeast } of others) {
        if (atLeast > last) break;
        const key = `${Math.min(i, j)},${Math.max(i, j)}`;
        if (failed.has(key)) continue;
        let d = known.get(key);
        if (d === undefined) {
          const [x, y] = i < j ? [i, j] : [j, i];
          const r = measurePair(doc.replayer, bodyOf(x), bodyOf(y), minVolume, tolerance);
          if (r.unchecked) {
            // A pair measured only for the nearest list is still a pair not checked: listed, as the others are.
            uncheckedList.push({ a: name(x), b: name(y), reason: r.unchecked, ...(r.distance ? { distance_mm: r.distance.distance } : {}) });
            failed.add(key);
            continue;
          }
          d = r.overlap && !r.distance ? 0 : r.distance!.distance;
          known.set(key, d);
        }
        rows.push({ body: name(j), distance_mm: d });
        found.push(d);
        found.sort((x, y) => x - y);
        last = found[nearestCount - 1] ?? Infinity;
      }
      rows.sort((x, y) => x.distance_mm - y.distance_mm || index.get(x.body)! - index.get(y.body)!);
      nearestRows.set(name(i), rows.slice(0, nearestCount));
    }
  }

  const nearest = Object.fromEntries(nearestRows);
  const alone = !pairSet && against === null && subjects.length === 1 && p.bodies != null;
  const ms = performance.now() - started;
  return ok({
    overlaps: overlapsLeft,
    near: nearLeft,
    ...(intendedList.length ? { intended: intendedList } : {}),
    thread_engagements: [] as Record<string, never>[],
    thread_hand_mismatches: [] as Record<string, never>[],
    nearest,
    unchecked: uncheckedList,
    unchecked_count: uncheckedList.length,
    bodies: subjects.length,
    pairs_checked: close.length,
    pairs_reused: reused,
    pairs_pruned: pairs.length - close.length,
    pairs_tested: close.length,
    truncated: false,
    ms,
    elapsed_ms: ms,
    // Any other call that left no pair says so too: its empty lists are no more "clear" (upstream #34511).
    ...(alone ? { note: "one body in `bodies` and no `against` makes no pair, so nothing was checked for overlap or clearance: name a second body, or give the others in `against`" } : pairs.length === 0 ? { note: NOTHING_CHECKED } : {}),
    param_warnings: [] as string[],
  });
}

export const inspectClearance = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "Which bodies overlap and by how much, which come closer than a clearance and where (the closest points and the faces there), and each body's nearest neighbours, measured on the exact faces.",
  params,
  result,
  supported: [
    "bodies, against, pairs (which pairs are checked)",
    "clearance (mm), min_volume (mm³), tolerance (mm), nearest (n)",
    "every placement of a component's bodies, by world name (\"Block (Bracket:2)\" for a further place), and skip_within",
    "envelopes, ignore_thread_engagement (taken; no envelopes, no threads yet)",
    "a_side and b_side on each near pair and overlap (NuoCAD's): the maker step and the faces at the closest point",
    "evidence (NuoCAD's): the shared volume's triangles on each overlap, for a view to draw",
  ],
  rejected: ["mesh bodies (none exist in NuoCAD yet)", "review (a saved clash check to compare with, upstream #40765 at ca999a7d371d)"],
  read: (p, doc) => clearance(p, doc),
});

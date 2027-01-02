// inspect.free_occurrences and inspect.sweep_clearance (upstream crates/engine/src/cmd/free_occurrences.rs and
// sweep_clearance.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): which placed parts nothing holds, and what a part meets on its way along a line.
//
// Where NuoCAD differs: it has no contact sets and no library of standard parts. So only a mirrored placement follows
// another, no fastener is told apart, and a sweep goes along a direction, never a joint (occurrence.drag moves a part by
// its joints). Nothing is placed anew for a sweep: the kernel measures a pair
// with one body shifted, and only a pair that touches is put there to see what volume it shares.

import { applyDir, IDENTITY_MAT, invertRigid, type Mat34 } from "../../geom/placement.js";
import { add, dot, len3, scale, sub } from "../../geom/vec3.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import type { Body, Vec3 } from "../../kernel/types.js";
import { MAX_ID_CHARS, ROOT_COMPONENT } from "../../log/document.js";
import { boxDistance, measurePair } from "../clearance.js";
import { exactBody, measured, plain, worldOf } from "../entities.js";
import { badParams, fail, ok, unresolvedReference, type ErrorBase } from "../errors.js";
import { componentInstances, mirrorSpecOf, occurrenceName, resolveOccurrence, samePath, type MirrorSpec } from "../occurrences.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { assemblyOf, jointScene, jointsNow, MAX_MOVING } from "../joints/model.js";
import { freedoms } from "../joints/solve.js";
import { declaredContact } from "../requirements.js";
import { array, flag, integer, nullable, number, object, oneOf, optional, point3, string, text, tuple, union } from "../schema.js";
import { between, clearance, MAX_CLEARANCE } from "./inspect.clearance.js";
import { MAX_WORLD_NAME } from "./inspect.compare.js";

/** A distance at or below this is contact (mm). */
const TOUCHING = 1e-6;
/** A shared volume below this is contact, as inspect.clearance takes it (mm³). */
const MIN_VOLUME = 0.01;

const componentName = (doc: ReadContext) => (c: string) => doc.state.components.get(c)?.name ?? c;
const nameOf = (doc: ReadContext, id: string): string => {
  const o = doc.state.occurrences.get(id);
  return o ? occurrenceName(componentName(doc)(o.component), o.number) : id;
};
const occurrenceAt = (doc: ReadContext, id: string, pointer: string, value: string): { readonly id: string } | { readonly error: ErrorBase } => {
  const r = resolveOccurrence(doc.state.occurrences, componentName(doc), value);
  return "id" in r ? r : { error: badParams(id, pointer, `an occurrence by id or name, as component.list gives them: ${r.error}`, value) };
};
/** What each mirrored placement follows. */
const mirrorsOf = (doc: ReadContext): Map<string, MirrorSpec> =>
  new Map(doc.folded.steps.flatMap((s) => { const m = doc.state.occurrences.has(s.stepId) ? mirrorSpecOf(s.params) : null; return m && doc.state.occurrences.has(m.of) ? [[s.stepId, m] as const] : []; }));
/** The first placement of the component occurrence `id` stands in; null for one in the design itself. */
const holderOf = (doc: ReadContext, id: string): string | null => {
  const parent = doc.state.occurrences.get(id)?.parent;
  return parent === undefined || parent === ROOT_COMPONENT ? null : ([...doc.state.occurrences.values()].find((o) => o.component === parent)?.id ?? null);
};

/* ------------------------------------------------- inspect.free_occurrences ------------------------------------------------ */

export const inspectFreeOccurrences = defineCommand({
  id: "inspect.free_occurrences",
  effects: "read-only",
  summary: "Which parts placed in the design nothing holds: each occurrence that is neither grounded nor held by its joints, with the ways it can still go, the nearest other part and whether they touch, and the mirrored ones that follow another.",
  params: object({ occurrences: optional(array(text(MAX_ID_CHARS), { max: 1000 }, "only these placements, by id or name (default: every one in the design itself)")) }),
  result: object({
    occurrences: array(
      object({
        occurrence: string("its id"),
        name: string("its name, `<component>:<n>`"),
        dof: integer(`the ways it can still go where it stands: 6 for one nothing holds, fewer for one that joints guide, 0 for one that waits for another part of its chain to move, as at a dead centre; -1: not worked out, as more than ${MAX_MOVING} parts hang together`),
        joints: array(string(), {}, "the joints at it, by id: joint.list says what they hold"),
        nearest_neighbor: nullable(object({ occurrence: nullable(string(), "its id; null: a body of the design itself"), name: string("the occurrence, or that body"), body: string("the body of it that is nearest"), distance_mm: number(), touching: flag() }), "null: there is no other body"),
      }),
      {},
      "the free ones, in the order placed",
    ),
    driven: array(object({ occurrence: string(), name: string(), follows: string("the occurrence it mirrors"), follows_name: string(), by: oneOf(["mirror"]) }), {}, "free only as the one they follow is: moving that one moves them"),
    summary: object({ free: integer() }),
    unchecked_count: integer("mesh bodies and pairs that could not be measured: above 0, a nearer neighbour may be missing"),
  }),
  supported: ["every occurrence placed in the design itself; what a component holds inside moves with it"],
  rejected: ["fasteners (upstream's `is_fastener`, `unseated_fastener`): NuoCAD has no library of standard parts"],
  read: (p, doc) => measured("inspect.free_occurrences", () => {
    const ID = "inspect.free_occurrences", { occurrences } = doc.state, only = new Set<string>();
    for (const [k, v] of (p.occurrences ?? []).entries()) {
      const at = occurrenceAt(doc, ID, `/occurrences/${k}`, v);
      if ("error" in at) return fail(at.error);
      only.add(at.id);
    }
    const mirrors = mirrorsOf(doc);
    const scene = doc.folded.joints?.size ? jointScene(doc, worldOf(doc)) : null, joints = scene ? jointsNow(scene) : [], chain = scene && assemblyOf(scene, ROOT_COMPONENT, joints);
    const each = chain && chain.m.held.filter((x) => !x).length <= MAX_MOVING ? freedoms(chain.m).each : null;
    const dofOf = (id: string): number => { const g = chain?.group.get(id); return !g ? 6 : g.body < 0 || chain!.m.held[g.body] ? 0 : (each?.[g.body] ?? -1); };
    // A part that can't go where it stands is held only when nothing of its chain can: at a dead centre the crank still turns.
    const fixed = (id: string): boolean => dofOf(id) === 0 && !(chain!.group.get(id)!.body >= 0 && !chain!.m.held[chain!.group.get(id)!.body] && freedoms(assemblyOf(scene!, ROOT_COMPONENT, joints, new Set(), id).m).all > 0);
    const jointsAt = (id: string): string[] => [...(doc.folded.joints?.values() ?? [])].filter((j) => j.component === ROOT_COMPONENT && (j.a.path[0] === id || j.b.path[0] === id)).map((j) => j.id);
    const held = (id: string): boolean => { const up = holderOf(doc, id); return up === null ? occurrences.get(id)!.grounded || fixed(id) : held(up); };
    // A mirrored placement is as free as what it follows, however many mirrors lie between.
    const source = (id: string): string => { const seen = new Set<string>(); let at = id; while (mirrors.has(at) && !seen.has(at)) { seen.add(at); at = mirrors.get(at)!.of; } return at; };
    const loose = [...occurrences.values()].filter((o) => o.parent === ROOT_COMPONENT && !o.grounded && (mirrors.has(o.id) || !fixed(o.id)) && !held(source(o.id)) && (!p.occurrences || only.has(o.id)));
    const free = loose.filter((o) => !mirrors.has(o.id)), freeIds = new Set(free.map((o) => o.id));
    const world = worldOf(doc), owner = (body: string) => world.bodies.get(body)!.path[0] ?? null;
    const names = [...world.bodies.values()].filter((b) => !isMeshBody(b.body)).map((b) => b.name), subjects = names.filter((n) => freeIds.has(owner(n) ?? ""));
    const nearest = new Map<string, { body: string; distance_mm: number }>();
    let unchecked = 0;
    if (subjects.length) {
      const r = clearance({ bodies: subjects, against: names, nearest: 1, skip_within: "component" }, doc);
      if (!r.ok) return r;
      unchecked = world.bodies.size - names.length + r.value.unchecked_count;
      for (const n of subjects) {
        const row = r.value.nearest[n]?.[0], of = owner(n)!;
        if (row && !(row.distance_mm >= (nearest.get(of)?.distance_mm ?? Infinity))) nearest.set(of, row);
      }
    }
    return ok({
      occurrences: free.map((o) => {
        const n = nearest.get(o.id), at = n && owner(n.body);
        return { occurrence: o.id, name: nameOf(doc, o.id), dof: dofOf(o.id), joints: jointsAt(o.id), nearest_neighbor: n ? { occurrence: at ?? null, name: at ? nameOf(doc, at) : n.body, body: n.body, distance_mm: n.distance_mm, touching: n.distance_mm <= TOUCHING } : null };
      }),
      driven: loose.filter((o) => mirrors.has(o.id)).map((o) => { const of = mirrors.get(o.id)!.of; return { occurrence: o.id, name: nameOf(doc, o.id), follows: of, follows_name: nameOf(doc, of), by: "mirror" as const }; }),
      summary: { free: free.length },
      unchecked_count: unchecked,
    });
  }),
});

/* ------------------------------------------------- inspect.sweep_clearance ------------------------------------------------- */

const SWEEP = "inspect.sweep_clearance";
const MAX_TRAVEL = 1e6, MAX_STEPS = 1000, MAX_PAIRS = 10_000, MAX_MEASUREMENTS = 200_000, MAX_IGNORED = 1000, BISECTIONS = 60;
/** What a body's box may be off by, in culling (mm). */
const BOX_SLACK = 1e-4;

const bodyOrPlace = (what: string) => text(MAX_WORLD_NAME, what);
const sweepParams = object({
  occurrence: text(MAX_ID_CHARS, "the placement that moves, by id or name; a grounded one too"),
  direction: point3("the way it goes, [x, y, z] in the design's space, any length above 0"),
  from: between(-MAX_TRAVEL, MAX_TRAVEL, "where the travel begins: mm along `direction` from where it stands"),
  to: between(-MAX_TRAVEL, MAX_TRAVEL, "where it ends, mm; may be below `from`"),
  step: between(0, 2 * MAX_TRAVEL, "mm between the positions tried, above 0; at most 1000 positions, the last is `to`"),
  bodies: optional(array(bodyOrPlace("a body, or an occurrence inside it"), { min: 1, max: 1000 }, "only these of its bodies are checked; the others still move along (default: all)")),
  against: optional(array(bodyOrPlace("a body or an occurrence"), { min: 1, max: 1000 }, "what they are checked against (default: every other body)")),
  clearance: optional(between(0, MAX_CLEARANCE, "mm (default 0: only an overlap is contact): bodies nearer than this are in contact too")),
  contact_tolerance: optional(between(0, MAX_TRAVEL, "mm, above 0: halves the last step before each first contact until it is known this closely")),
  ignore_after_contact: optional(array(union([bodyOrPlace("a body or an occurrence"), tuple([bodyOrPlace("one"), bodyOrPlace("the other")])], "a body or occurrence, or a pair [a, b] of them", "a body or occurrence, or a pair [a, b]"), { max: MAX_IGNORED }, "pairs not followed past their first contact: with one of these, or between these two")),
});
const sweepPair = object({
  a: string("the body that moves"),
  b: string("the other"),
  min_clearance: nullable(number(), "the least distance at any position tried, mm: 0 when they touch or overlap; null: none could be measured"),
  at: nullable(number(), "the first position where that is"),
  from: optional(point3("the nearest point on a there; absent when they overlap")),
  to: optional(point3("the nearest point on b there")),
  overlap_intervals: array(tuple([number(), number()]), {}, "runs of positions in contact, [first, last], in the order of travel"),
  first_contact: nullable(number(), "the first position in contact; null: never at the positions tried"),
  unchecked_steps: integer("positions where the pair could not be measured"),
});
const sweepResult = object({
  pairs: array(sweepPair, {}, "the nearest first"),
  not_checked: optional(array(string(), {}, "bodies that move along but `bodies` left out")),
  intended: optional(array(object({ a: string(), b: string(), reason: string() }), {}, "pairs saved as intended contacts (assembly.intended_contact.add): not tested")),
  unchecked: optional(array(string(), {}, "mesh bodies, which cannot be measured")),
  steps: integer("positions tried"),
  pairs_tested: integer(),
  pairs_culled: integer("left out: their boxes stay farther apart than the clearance over the whole travel"),
  measurements: integer("distances measured"),
  refinement_truncated: optional(flag("contact_tolerance was not reached for every pair")),
  elapsed_ms: number(),
  sampling: string("what the sweep can miss"),
});

interface Row {
  readonly a: string;
  readonly b: string;
  /** How the pair moves against each other per mm of travel, and how `b` itself moves. */
  readonly way: Vec3;
  readonly bWay: Vec3;
  readonly ignored: boolean;
  min: { value: number; at: number; from?: Vec3; to?: Vec3 } | null;
  readonly runs: [number, number][];
  open: boolean;
  first: number | null;
  before: number | null;
  clear: number | null;
  unchecked: number;
  done: boolean;
}

export const inspectSweepClearance = defineCommand({
  id: SWEEP,
  effects: "read-only",
  summary: "What a placed part meets on its way along a straight line: at each position its distance to every other body, where they come nearest, where they overlap and where they first touch. Moves nothing.",
  params: sweepParams,
  result: sweepResult,
  supported: ["a translation of any occurrence, with what mirrors it", "a clearance, contact refined to a tolerance, pairs left alone after their first contact"],
  rejected: ["`joint`: a part slides along a `direction` and does not turn; occurrence.drag moves it by its joints, inspect.interference looks there", "mesh bodies: listed as unchecked", "a proof that nothing touches between two positions: `step` sets how close they are"],
  check: (p) => {
    if (!(len3(p.direction) > 1e-12)) return badParams(SWEEP, "/direction", "a direction that is not zero", p.direction);
    if (!(p.step > 0)) return badParams(SWEEP, "/step", "mm above 0", p.step);
    if (p.contact_tolerance !== undefined && !(p.contact_tolerance > 0)) return badParams(SWEEP, "/contact_tolerance", "mm above 0", p.contact_tolerance);
    return positions(p.from, p.to, p.step).length > MAX_STEPS ? badParams(SWEEP, "/step", `at most ${MAX_STEPS} positions: a longer step, or \`from\` and \`to\` nearer to each other`, p.step) : null;
  },
  read: (p, doc) => measured(SWEEP, () => {
    const started = performance.now(), world = worldOf(doc), rp = doc.replayer, { occurrences } = doc.state;
    const moved = occurrenceAt(doc, SWEEP, "/occurrence", p.occurrence);
    if ("error" in moved) return fail(moved.error);
    const ways = waysOf(doc, moved.id, scale(p.direction, 1 / len3(p.direction)));
    const exact = [...world.bodies.values()].filter((b) => !isMeshBody(b.body)).map((b) => b.name), pathOf = (n: string) => world.bodies.get(n)!.path;
    const whole = exact.filter((n) => pathOf(n).includes(moved.id));
    if (!whole.length) return fail(badParams(SWEEP, "/occurrence", "an occurrence that holds an exact body", p.occurrence));
    /** A body, or all those of an occurrence. */
    const meant = (token: string, pointer: string): { readonly names: string[] } | { readonly error: ErrorBase } => {
      if (world.bodies.has(token)) { const b = exactBody(SWEEP, world, token, pointer); return "error" in b ? b : { names: [token] }; }
      const at = resolveOccurrence(occurrences, componentName(doc), token);
      if ("error" in at) return { error: { ...unresolvedReference(token, token, exact, "bodies"), context: { pointer, ref: token, candidates: [...exact, ...[...occurrences.keys()].map((id) => nameOf(doc, id))] } } };
      const names = exact.filter((n) => pathOf(n).includes(at.id));
      return names.length ? { names } : { error: badParams(SWEEP, pointer, "a body, or an occurrence that holds an exact one", token) };
    };
    const list = (tokens: readonly string[], key: string) => {
      const out = new Set<string>();
      for (const [k, t] of tokens.entries()) {
        const m = meant(t, `/${key}/${k}`);
        if ("error" in m) return m;
        if (key === "bodies" && !m.names.some((n) => whole.includes(n))) return { error: badParams(SWEEP, `/${key}/${k}`, `a body of the occurrence that moves: ${whole.join(", ")}`, t) };
        for (const n of m.names) out.add(n);
      }
      return { names: exact.filter((n) => out.has(n)) };
    };
    const chosen = p.bodies ? list(p.bodies, "bodies") : { names: whole };
    if ("error" in chosen) return fail(chosen.error);
    const others = p.against ? list(p.against, "against") : { names: exact };
    if ("error" in others) return fail(others.error);
    const moving = whole.filter((n) => chosen.names.includes(n)), against = others.names.filter((n) => !whole.includes(n));
    const ignored: [Set<string>, Set<string> | null][] = [];
    for (const [k, entry] of (p.ignore_after_contact ?? []).entries()) {
      const sides = [];
      for (const [i, token] of (typeof entry === "string" ? [entry] : entry).entries()) {
        const m = meant(token, `/ignore_after_contact/${k}${typeof entry === "string" ? "" : `/${i}`}`);
        if ("error" in m) return fail(m.error);
        sides.push(new Set(m.names));
      }
      ignored.push([sides[0]!, sides[1] ?? null]);
    }
    const ignores = (a: string, b: string) => ignored.some(([x, y]) => (y ? (x.has(a) && y.has(b)) || (x.has(b) && y.has(a)) : x.has(a) || x.has(b)));

    const at = positions(p.from, p.to, p.step), limit = p.clearance ?? 0;
    const body = (n: string) => world.bodies.get(n)!.body, box = (n: string) => rp.measure(body(n)).bbox;
    const swept = (n: string, way: Vec3) => {
      const { min, max } = box(n), ends = [p.from, p.to].map((x) => scale(way, x));
      return { min: [0, 1, 2].map((c) => min[c]! + Math.min(ends[0]![c]!, ends[1]![c]!)) as unknown as Vec3, max: [0, 1, 2].map((c) => max[c]! + Math.max(ends[0]![c]!, ends[1]![c]!)) as unknown as Vec3 };
    };
    const rows: Row[] = [], intended: { a: string; b: string; reason: string }[] = [];
    let culled = 0;
    for (const a of moving) {
      for (const b of against) {
        const said = declaredContact(world.state, a, b);
        if (said) { intended.push({ a, b, reason: said.reason }); continue; }
        const bWay = ways(pathOf(b)), way = sub(ways(pathOf(a)), bWay);
        if (boxDistance(swept(a, way), box(b)) > limit + BOX_SLACK) { culled++; continue; }
        rows.push({ a, b, way, bWay, ignored: ignores(a, b), min: null, runs: [], open: false, first: null, before: null, clear: null, unchecked: 0, done: false });
      }
    }
    if (rows.length > MAX_PAIRS || rows.length * at.length > MAX_MEASUREMENTS) return fail(badParams(SWEEP, rows.length > MAX_PAIRS ? "/against" : "/step", `at most ${MAX_PAIRS} pairs and ${MAX_MEASUREMENTS} measurements, where this is ${rows.length} pairs at ${at.length} positions: name fewer bodies in \`against\` or \`bodies\`, or take a longer step`, p.step));

    let measurements = 0;
    /** The pair at position `x`: its distance (0 and no points for an overlap), or null when it cannot be measured. */
    const look = (r: Row, x: number): { distance: number; contact: boolean; from?: Vec3; to?: Vec3 } | null => {
      measurements++;
      const A = body(r.a), B = body(r.b), shift = scale(r.way, x);
      const o = measurePair({
        distanceBetween: () => rp.ask({ op: "distance", a: A, b: B, shift }),
        measure: (m: Body) => rp.measure(m),
        overlapOf: () => rp.overlapOf(len3(shift) ? rp.ask({ op: "transform", body: A, matrix: [1, 0, 0, shift[0], 0, 1, 0, shift[1], 0, 0, 1, shift[2]] as Mat34 }) : A, B),
      }, A, B, MIN_VOLUME, TOUCHING);
      if (o.unchecked !== null) return null;
      if (!o.distance) return { distance: 0, contact: true };
      const back = scale(r.bWay, x), { distance, from, to } = o.distance;
      return { distance, contact: distance < limit, from: plain(add(from, back)), to: plain(add(to, back)) };
    };
    for (const x of at) {
      for (const r of rows) {
        if (r.done) continue;
        // Boxes farther apart than the nearest yet, and than the clearance, have nothing to tell.
        if (r.min) {
          const { min, max } = box(r.a), by = scale(r.way, x);
          if (boxDistance({ min: add(min, by), max: add(max, by) }, box(r.b)) > Math.max(limit, r.min.value) + BOX_SLACK) { r.open = false; r.clear = x; continue; }
        }
        const seen = look(r, x);
        if (!seen) { r.unchecked++; r.open = false; r.clear = null; continue; }
        if (!r.min || seen.distance < r.min.value) r.min = { value: seen.distance, at: x, ...(seen.from ? { from: seen.from, to: seen.to! } : {}) };
        if (!seen.contact) { r.open = false; r.clear = x; continue; }
        if (r.open) r.runs.at(-1)![1] = x;
        else r.runs.push([x, x]);
        r.open = true;
        if (r.first === null) { r.first = x; r.before = r.clear; r.done = r.ignored; }
      }
    }
    let truncated = false;
    if (p.contact_tolerance !== undefined) {
      for (const r of rows) {
        if (r.first === null || r.before === null) continue;
        let [clear, met] = [r.before, r.first], k = 0;
        for (; Math.abs(met - clear) > p.contact_tolerance && k < BISECTIONS && measurements < MAX_MEASUREMENTS; k++) {
          const mid = (clear + met) / 2, seen = look(r, mid);
          if (!seen) break;
          if (seen.contact) met = mid;
          else clear = mid;
        }
        truncated ||= Math.abs(met - clear) > p.contact_tolerance;
        r.first = (clear + met) / 2;
      }
    }
    const left = whole.filter((n) => !moving.includes(n)), meshes = [...world.bodies.values()].filter((b) => isMeshBody(b.body)).map((b) => b.name);
    const far = at.length > 1 ? Math.max(...at.slice(1).map((x, k) => Math.abs(x - at[k]!))) : 0;
    return ok({
      pairs: rows
        .map((r) => ({ a: r.a, b: r.b, min_clearance: r.min?.value ?? null, at: r.min?.at ?? null, ...(r.min?.from ? { from: r.min.from, to: r.min.to! } : {}), overlap_intervals: r.runs, first_contact: r.first, unchecked_steps: r.unchecked }))
        .sort((x, y) => (x.min_clearance ?? Infinity) - (y.min_clearance ?? Infinity) || 0),
      ...(left.length ? { not_checked: left } : {}),
      ...(intended.length ? { intended } : {}),
      ...(meshes.length ? { unchecked: meshes } : {}),
      steps: at.length,
      pairs_tested: rows.length,
      pairs_culled: culled,
      measurements,
      ...(truncated ? { refinement_truncated: true } : {}),
      elapsed_ms: performance.now() - started,
      sampling: `measured at ${at.length} position${at.length === 1 ? "" : "s"}${far ? `, at most ${Number(far.toPrecision(6))} mm apart` : ""}: a contact between two of them is not ruled out`,
    });
  }),
});

/** The positions tried: from, from ± step, …, and `to`; one more than MAX_STEPS at most, for a call that asks too many. */
function positions(from: number, to: number, step: number): number[] {
  const whole = Math.min(Math.floor(Math.abs(to - from) / step + 1e-9), MAX_STEPS), sign = to >= from ? 1 : -1;
  const out = Array.from({ length: whole + 1 }, (_, k) => from + sign * step * k);
  if (Math.abs(to - out.at(-1)!) > 1e-9) out.push(to);
  else out[whole] = to;
  return out;
}

/** How a body at a path moves per mm when occurrence `id` slides along `way`: with it in each place it stands (turned as
 *  that place is), reflected with a placement that mirrors it, and not at all elsewhere. */
function waysOf(doc: ReadContext, id: string, way: Vec3): (path: readonly string[]) => Vec3 {
  const { occurrences } = doc.state, mirrors = mirrorsOf(doc), still: Vec3 = [0, 0, 0];
  const holders = componentInstances(occurrences).get(occurrences.get(id)!.parent) ?? [], first = holders[0]?.world ?? IDENTITY_MAT;
  const inHolder = applyDir(invertRigid(first), way);
  const follow = (at: string, seen: ReadonlySet<string>): Vec3 | null => {
    if (at === id) return way;
    if (seen.has(at)) return null;
    const next = new Set(seen).add(at), spec = mirrors.get(at), source = spec && follow(spec.of, next);
    if (source) {
      const n = scale(spec.plane.normal, 1 / len3(spec.plane.normal));
      return sub(source, scale(n, 2 * dot(source, n)));
    }
    const up = holderOf(doc, at);
    return up === null ? null : follow(up, next);
  };
  return (path) => {
    for (let k = path.length - 1; k >= 0; k--) {
      if (path[k] === id) {
        const holder = holders.find((h) => samePath(h.path, path.slice(0, k)));
        return !holder || holder === holders[0] ? way : applyDir(holder.world, inHolder);
      }
      const spec = mirrors.get(path[k]!), led = spec && follow(path[k]!, new Set());
      if (led) return led;
    }
    return still;
  };
}

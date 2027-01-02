// What the later features of a design name, before and after a sketch they build on is given other contents
// (sketch.replace). A feature that still builds may build on something else: a side face `side:l3` is whatever line goes by
// `l3`, and a sketch that swaps two ids swaps two faces without an error. So every reference is looked up on both sides and
// compared by where it is: it stays, it moves, it is lost, or its old place now goes by another name ("rebound").

import type { EntityRef } from "../../log/document.js";
import type { SketchModel } from "../../sketch/model.js";
import { middleOf, SAME_PLACE } from "../../sketch/replace.js";
import { interiorPointOf, profileAtPoint } from "../../sketch/profiles.js";
import { profileViewParts } from "../views.js";
import { heldRefs } from "../sources.js";
import { givenProfiles, profileSketches, selectProfiles, type Replayer, type ReplayState } from "../replay.js";
import { makerStep, roleParts } from "../roles.js";
import { isSketchEdit } from "../sketchops.js";
import { featuresOf, groupOf } from "../timeline.js";
import { array, integer, nullable, number, object, oneOf, optional, string, type Infer } from "../schema.js";
import type { Side } from "./impact.js";

/** Rows one answer holds; the rest are counted. */
const MAX_ROWS = 50;

const place = array(number(), {}, "where: [x, y, z] of a face, an edge or a corner in its component, [x, y] of a curve or a point in its sketch; mm");
export const rebindingShape = object({
  checked: integer("how many references of later features were compared, before and after"),
  same: integer("how many of them are where they were"),
  changed: array(object({
    step: string("the step that holds the reference, or the parameter that reads the dimension"),
    feature: string("the feature it belongs to, by its name in the timeline"),
    reference: string("what it names, as the step has it"),
    change: oneOf(["moved", "rebound", "lost"], "moved: the same thing, elsewhere; rebound: it names something else now, as its old place goes by another name or it is a curve of another kind that the call did not map; lost: nothing goes by it"),
    was: optional(place),
    is: optional(place),
    moved_mm: optional(number()),
    instead: optional(string("rebound: what its old place goes by now")),
    regions: optional(object({ was: integer(), is: integer(), area_was_mm2: number(), area_is_mm2: nullable(number()) }, "of the regions a feature builds from: how many and how large")),
  }), {}, "the references that are not where they were, the worst first"),
  changed_omitted: optional(integer("how many more there are than listed")),
  unchecked: array(object({ step: string(), feature: string(), names: array(string(), {}, "what it names of the sketch"), why: string() }), {}, "features that name the sketch and were not built before the change (suppressed, or failing already), so that there was nothing to compare"),
});
export type Rebinding = Infer<typeof rebindingShape>;
type Row = Rebinding["changed"][number];

interface Place { readonly index: number; readonly kind: "face" | "edge" | "corner"; readonly role: string; readonly at: readonly [number, number, number] }

const TOL = SAME_PLACE;
const apart = (a: readonly number[], b: readonly number[]) => Math.sqrt(a.reduce((s, x, i) => s + (x - b[i]!) ** 2, 0));

/** How near to an old place something else has come to have taken it, as a part of how far what was named there has gone. */
const TOOK = 0.1;

/** What stands at the old place `at` of something that went `gone` from there: what is exactly there, or else what came much
 *  nearer to it than that and was not there before. */
function successor(at: readonly number[], gone: number, now: readonly { readonly key: string; readonly at: readonly number[] }[], before: (key: string) => readonly number[] | undefined): string | undefined {
  const near = now.map((x) => ({ key: x.key, d: apart(x.at, at) })).filter((x) => x.d <= Math.max(TOL, TOOK * gone)).sort((a, b) => a.d - b.d);
  return near.find((x) => {
    const was = before(x.key);
    return x.d <= TOL || was === undefined || apart(was, at) > 2 * TOOK * gone;
  })?.key;
}

/** What a step built, by name: its faces, edges and corners with where they are. */
function placesOf(state: ReplayState): (step: string) => readonly Place[] {
  const steps = new Map(state.steps.map((s) => [s.stepId, s])), held = new Map<string, readonly Place[]>();
  return (id) => {
    let out = held.get(id);
    if (!out) {
      const s = steps.get(id), t = s?.status === "ok" ? s.topology : undefined;
      out = t ? [
        ...t.faces.flatMap((f) => [f.role, ...(f.also ?? [])].map((role): Place => ({ index: f.index, kind: "face", role, at: f.center }))),
        ...t.edges.map((e): Place => ({ index: e.index, kind: "edge", role: e.role, at: e.midpoint })),
        ...(t.vertices ?? []).map((v): Place => ({ index: v.index, kind: "corner", role: v.role, at: v.point })),
      ] : [];
      held.set(id, out);
    }
    return out;
  };
}

/** Keys whose texts are names a person gave, never a curve of a sketch. */
const NAMES: ReadonlySet<string> = new Set(["name", "body", "bodies", "target", "targets", "tools", "operation", "step", "feature", "features"]);

/** The curves and points of `sketch` that the params of a step name, of `ids`. */
function sketchNames(params: Readonly<Record<string, unknown>>, sketch: string, ids: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown, inside: boolean, depth: number): void => {
    if (depth > 8) return;
    if (typeof v === "string") return void (inside && ids.has(v) && out.add(v));
    if (v === null || typeof v !== "object") return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, inside, depth + 1));
    const o = v as Record<string, unknown>, own = typeof o["sketch"] === "string" ? o["sketch"] === sketch : inside;
    for (const [k, x] of Object.entries(o)) if (!NAMES.has(k) && k !== "sketch" && k !== "path_sketch") walk(x, k === "path" && typeof o["path_sketch"] === "string" ? o["path_sketch"] === sketch : own, depth + 1);
  };
  walk(params, false, 0);
  return out;
}

/** The ids of `sketch` a reference's role is made of: `side:l3` of a feature that builds from it, alone or within the name
 *  of an edge, a corner or a round. */
function curvesInRole(ref: EntityRef, sketch: string, side: Side, ids: ReadonlySet<string>): string[] {
  if (ref.role === undefined) return [];
  const steps = new Map(side.folded.steps.map((s) => [s.stepId, s]));
  const buildsFrom = (id: string): boolean => {
    for (let at: string | undefined = makerStep(id), n = 0; at !== undefined && n < 32; n++) {
      const s = steps.get(at);
      if (!s) return false;
      if (profileSketches(s.command, s.params).includes(sketch) || s.params["sketch"] === sketch) return true;
      const maker = side.state.makerOf.get(at);
      if (maker === undefined || makerStep(maker) === at) return false;
      at = makerStep(maker);
    }
    return false;
  };
  return roleParts(ref.role).flatMap((part) => {
    const words = part.split(/[^A-Za-z0-9.]+/), owner = words.find((w) => steps.has(w)) ?? ref.step;
    return buildsFrom(owner) ? words.filter((w) => ids.has(w)) : [];
  });
}

const idsOf = (m: SketchModel) => new Set([...m.curves.map((c) => c.id), ...m.points.map((p) => p.id)].filter((id) => id !== "origin"));

/** What of `sketch` a step names, by its params, the faces it refers to and the regions it builds from. */
function namesIn(side: Side, sketch: string, ids: ReadonlySet<string>, s: { readonly stepId: string; readonly command: string; readonly params: Record<string, unknown>; readonly decided?: Readonly<Record<string, unknown>> | undefined }): Set<string> {
  const names = new Set([...sketchNames(s.params, sketch, ids), ...heldRefs(s).flatMap((r) => curvesInRole(r, sketch, side, ids))]);
  const regions = s.command !== "requirement" && profileSketches(s.command, s.params).some((id) => id === sketch) ? givenProfiles(s as never) : undefined;
  for (const pick of Array.isArray(regions) ? regions : []) for (const c of (pick as { curves?: unknown } | null)?.curves as unknown[] | undefined ?? []) if (typeof c === "string" && ids.has(c)) names.add(c);
  return names;
}

/** The steps whose references a change of `sketch` can move: all that built but the sketch's own edits. */
function holders(side: Side, sketch: string) {
  const built = new Set(side.state.steps.filter((s) => s.status === "ok").map((s) => s.stepId));
  return [
    ...side.folded.steps.filter((s) => s.stepId !== sketch && built.has(s.stepId) && !(s.params["sketch"] === sketch && (isSketchEdit(s.command) || s.command.startsWith("sketch.")))),
    ...(side.folded.requirements ?? []).filter((r) => !side.folded.retracted.has(r.stepId)).map((r) => ({ stepId: r.stepId, command: "requirement", params: r.params, decided: r.decided })),
  ];
}

/** The curves and points of `sketch` that later features name, each with the steps that do: what a replacement has to find
 *  a successor for. A point that only ends a curve is not among them. */
export function namedOf(side: Side, sketch: string): Map<string, string[]> {
  const model = side.state.sketches.get(sketch)!.model, ids = idsOf(model), out = new Map<string, string[]>();
  for (const s of holders(side, sketch)) {
    for (const id of namesIn(side, sketch, ids, s)) out.set(id, [...(out.get(id) ?? []), s.stepId]);
  }
  return out;
}

/**
 * The references of every later feature, compared. `told`: the ids of the sketch the call itself said the successor of,
 * which are never "rebound": what goes by them is what was asked for.
 */
export function rebindingOf(before: Side, after: Side, sketch: string, told: ReadonlySet<string>, replayer: Pick<Replayer, "profiles">): Rebinding {
  const feature = new Map<string, string>();
  for (const f of featuresOf(before.state, before.folded)) for (const s of groupOf(before.folded, f.id)) feature.set(s, f.name);
  const was = placesOf(before.state), is = placesOf(after.state), now = new Map(after.folded.steps.map((s) => [s.stepId, s]));
  const old = before.state.sketches.get(sketch)!, next = after.state.sketches.get(sketch);
  const ids = idsOf(old.model), rows: Row[] = [];
  let checked = 0;
  const add = (step: string, reference: string, row: Omit<Row, "step" | "feature" | "reference"> | null) => {
    checked++;
    if (row) rows.push({ step, feature: feature.get(step) ?? step, reference, ...row });
  };
  const wasAt = new Map(old.model.points.map((p) => [p.id, p.pos])), isAt = new Map((next?.model.points ?? []).map((p) => [p.id, p.pos]));
  const inSketch = (m: SketchModel | undefined, at: typeof wasAt, id: string) => {
    const c = m?.curves.find((x) => x.id === id), p = at.get(id);
    return c ? { kind: c.type as string, at: middleOf(c, at) } : p ? { kind: "point", at: p } : null;
  };
  for (const s of holders(before, sketch)) {
    for (const ref of heldRefs(s)) {
      // A pick by index is an edge, by its place in the body's order.
      const find = (of: readonly Place[]) => of.find((x) => (ref.role === undefined ? x.kind === "edge" && x.index === ref.index : x.role === ref.role));
      const a = find(was(ref.step));
      if (!a) continue;
      const b = find(is(ref.step)), text = `${a.kind} ${ref.role ?? `#${ref.index}`} of ${feature.get(ref.step) ?? ref.step}`;
      if (!b || b.kind !== a.kind) add(s.stepId, text, { change: "lost", was: [...a.at] });
      else if (apart(a.at, b.at) <= TOL) add(s.stepId, text, null);
      else {
        const there = successor(a.at, apart(a.at, b.at), is(ref.step).flatMap((x) => (x.kind === a.kind && x.role !== b.role && x.index !== b.index ? [{ key: x.role, at: x.at }] : [])), (role) => was(ref.step).find((x) => x.kind === a.kind && x.role === role)?.at);
        const asked = there !== undefined && curvesInRole(ref, sketch, before, ids).some((id) => told.has(id));
        add(s.stepId, text, { change: there && !asked ? "rebound" : "moved", was: [...a.at], is: [...b.at], moved_mm: apart(a.at, b.at), ...(there && !asked ? { instead: there } : {}) });
      }
    }
    for (const id of sketchNames(s.params, sketch, ids)) {
      const a = inSketch(old.model, wasAt, id)!, b = inSketch(next?.model, isAt, id);
      if (!b) { add(s.stepId, `${a.kind} ${id}`, { change: "lost", was: [...a.at] }); continue; }
      const gone = apart(a.at, b.at), other = gone > TOL ? successor(a.at, gone, [...(a.kind === "point" ? isAt.keys() : (next?.model.curves ?? []).map((c) => c.id))].flatMap((x) => (x !== id ? [{ key: x, at: inSketch(next!.model, isAt, x)!.at }] : [])), (x) => inSketch(old.model, wasAt, x)?.at) : undefined;
      const rebound = !told.has(id) && (b.kind !== a.kind || other !== undefined);
      add(s.stepId, `${a.kind} ${id}`, gone <= TOL && !rebound ? null : { change: rebound ? "rebound" : "moved", was: [...a.at], is: [...b.at], moved_mm: gone, ...(rebound ? { instead: b.kind !== a.kind ? `${id} is a ${b.kind} now` : other! } : {}) });
    }
    if (s.command === "requirement" || !next) continue;
    profileSketches(s.command, s.params).forEach((id, i) => {
      if (id !== sketch) return;
      const taken = (side: typeof old, step: typeof s | undefined) => {
        const found = replayer.profiles(side as never);
        try {
          const sel = givenProfiles(step as never, i), picked = selectProfiles(side.model, found, sel).map((p) => found.profiles.indexOf(p));
          return { sel, picked, shapes: profileViewParts(found, side.model).shapes, area: picked.reduce((a, k) => a + found.profiles[k]!.area, 0) };
        } catch {
          return null;
        }
      };
      const a = taken(old, s), b = taken(next, now.get(s.stepId) as typeof s | undefined);
      if (!a) return;
      const regions = { was: a.picked.length, is: b?.picked.length ?? 0, area_was_mm2: a.area, area_is_mm2: b?.area ?? null };
      if (!b) return add(s.stepId, "its regions", { change: "lost", regions });
      // A place inside each region it took: it is the same region where that place is taken again.
      const places = a.picked.map((k) => interiorPointOf(a.shapes, k)).filter((q) => q !== null);
      const there = places.map((q) => profileAtPoint(b.shapes, q)), stays = there.some((k) => b.picked.includes(k));
      if (stays && a.picked.length === b.picked.length && Math.abs(a.area - b.area) <= 1e-6 * Math.max(1, a.area)) return add(s.stepId, "its regions", null);
      const rebound = Array.isArray(a.sel) && !stays && there.some((k) => k >= 0) && !a.sel.some((x) => ((x as { curves?: string[] } | null)?.curves ?? []).some((c) => told.has(c)));
      add(s.stepId, "its regions", { change: rebound ? "rebound" : "moved", regions });
    });
  }
  // A parameter that reads a dimension of the sketch.
  for (const d of before.state.parameters.driven) {
    if (d.sketch !== sketch) continue;
    const a = old.model.constraints.find((k) => k.id === d.constraint), b = next?.model.constraints.find((k) => k.id === d.constraint);
    if (!a) continue;
    checked++;
    const change = !b || !("value" in b.kind) ? "lost" : b.kind.kind !== a.kind.kind && !told.has(d.constraint) ? "rebound" : null;
    if (change) rows.push({ step: d.name, feature: d.name, reference: `dimension ${d.constraint}`, change });
  }
  // A suppressed feature, or one that fails already, has nothing to compare: it is named, so that no one takes it for checked.
  const status = new Map(before.state.steps.map((s) => [s.stepId, s])), unchecked: Rebinding["unchecked"] = [];
  for (const s of before.folded.steps) {
    const off = before.folded.suppressed?.has(s.stepId) === true, r = status.get(s.stepId);
    if (s.stepId === sketch || (before.folded.retracted.has(s.stepId) && !off) || (r?.status === "ok" && !off) || before.state.deletedSteps.has(s.stepId) || (s.params["sketch"] === sketch && s.command.startsWith("sketch."))) continue;
    const names = [...namesIn(before, sketch, ids, s)];
    if (names.length || profileSketches(s.command, s.params).includes(sketch)) unchecked.push({ step: s.stepId, feature: feature.get(s.stepId) ?? s.stepId, names: names.slice(0, 20), why: off ? "suppressed" : (r?.error ?? "not built") });
  }
  const rank = { rebound: 0, lost: 1, moved: 2 } as const;
  rows.sort((x, y) => rank[x.change] - rank[y.change]);
  return { checked, same: checked - rows.length, changed: rows.slice(0, MAX_ROWS), ...(rows.length > MAX_ROWS ? { changed_omitted: rows.length - MAX_ROWS } : {}), unchecked: unchecked.slice(0, MAX_ROWS) };
}

/** Whether a later feature lost what it named, or names something else now. */
export const reboundIn = (r: Rebinding): boolean => r.changed.some((x) => x.change !== "moved");

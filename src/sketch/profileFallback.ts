// A picked region whose outline another curve cuts now (upstream crates/doc/src/profile_refs.rs, fallback_loop's first
// step, picked_holes and outlines_beside; #40937, #41528). A step that picks a region records the curves of its outline.
// When a hole of the region is moved over that outline, or a circle beside it grows into it, no profile is bounded by
// exactly those curves any more. The region is then the pieces inside the outline, without the holes it had and without
// what lay beside it: the step records both with its pick, and this finds the pieces.

import type { SketchCurve, SketchModel } from "./model.js";
import { findProfiles, inside, interiorPoint, loopPolyline, outerCurves, profileByCurves, type Profile } from "./profiles.js";
import type { Vec2 } from "../kernel/types.js";

/** A picked region as a step records it: the curves of its outline, those of each hole it had (none: an empty list, which
 *  still says that the step may be built from pieces), and the closed outlines that lay beside it. */
export interface KeptPick {
  readonly curves: readonly string[];
  readonly holes: readonly (readonly string[])[];
  readonly beside?: readonly (readonly string[])[];
}

/** The most holes or outlines kept with a pick, curves in one of them, and curves in all (upstream MAX_MODEL_WHOLE_HOLES,
 *  MAX_SIDED_LOOP_CURVES, MAX_SIDED_CURVES). */
const MAX_OUTLINES = 1024, MAX_LOOP_CURVES = 512, MAX_CURVES = 65_536;
/** The most profiles of a sketch the pieces are looked for in (upstream). */
const MAX_PROFILES = 10_000;

const setKey = (ids: Iterable<string>): string => [...new Set(ids)].sort().join("\u0000");
const probeOf = (p: Profile): Vec2 | null => interiorPoint(loopPolyline(p.outer), p.holes.map(loopPolyline));

/** Whether a recorded pick may be built from pieces: a step saved before they were recorded has no `holes`, and fails as it did. */
export function isKeptPick(x: unknown): x is KeptPick {
  if (x === null || typeof x !== "object") return false;
  const { curves, holes, beside } = x as { curves?: unknown; holes?: unknown; beside?: unknown };
  const ids = (v: unknown) => Array.isArray(v) && v.every((c) => typeof c === "string");
  const lists = (v: unknown) => Array.isArray(v) && v.length <= MAX_OUTLINES && v.every((l) => ids(l) && (l as string[]).length > 0 && (l as string[]).length <= MAX_LOOP_CURVES);
  return ids(curves) && lists(holes) && (beside === undefined || lists(beside));
}

/** The profiles `ids` alone bound: those of the sketch with every other curve construction geometry (upstream
 *  alone_sketch). Null when one of them is not drawn any more. */
function alone(m: SketchModel, drawn: ReadonlyMap<string, SketchCurve>, ids: readonly string[]): readonly Profile[] | null {
  const curves: SketchCurve[] = [];
  for (const id of ids) {
    const c = drawn.get(id);
    if (!c) return null;
    curves.push(c);
  }
  return findProfiles({ ...m, curves }).profiles;
}

const drawnCurves = (m: SketchModel): Map<string, SketchCurve> => new Map(m.curves.filter((c) => !c.construction).map((c) => [c.id, c]));
const isAnalytic = (c: SketchCurve | undefined): boolean => c !== undefined && (c.type === "line" || c.type === "arc" || c.type === "circle");

/**
 * What a step records with each region it picks (upstream picked_holes and outlines_beside): its outline, its holes, and
 * the closed outlines beside all of them: the other profiles' outlines and each closed curve alone, but not one that holds
 * a picked region or is its outline (a change there keeps its pieces), not one with a curve of a hole, not one that shares
 * a curve with every picked outline (no pick could use it), and not projected reference curves, which cut no pick. More than
 * the limits of either are left out: a pick is never refused for them.
 */
export function keptPicks(m: SketchModel, found: readonly Profile[], picked: readonly Profile[]): KeptPick[] {
  let left = MAX_CURVES;
  let holes: string[][][] = picked.map((p) => {
    const sets = new Map(p.holes.map((h) => [setKey(h.segments.map((s) => s.curveId)), [...new Set(h.segments.map((s) => s.curveId))].sort()]));
    return [...sets.values()].sort((a, b) => (a.join() < b.join() ? -1 : 1));
  });
  if (holes.some((hs) => hs.length > MAX_OUTLINES || hs.some((h) => h.length > MAX_LOOP_CURVES || (left -= h.length) < 0))) holes = picked.map(() => []);
  const beside = outlinesBeside(m, found, picked);
  // Each pick has its own copy.
  const kept = beside.reduce((n, o) => n + o.length, 0) * picked.length <= MAX_CURVES ? beside : [];
  return picked.map((p, i) => ({ curves: outerCurves(p), holes: holes[i]!, ...(kept.length ? { beside: kept } : {}) }));
}

function outlinesBeside(m: SketchModel, found: readonly Profile[], picked: readonly Profile[]): string[][] {
  if (!picked.length || found.length > MAX_PROFILES) return [];
  const sections = new Set((m.links ?? []).filter((l) => l.kind === "intersect").map((l) => l.id));
  const drawn = new Map([...drawnCurves(m)].filter(([, c]) => c.link === undefined || sections.has(c.link)));
  const own = picked.map((p) => new Set(outerCurves(p)));
  const ofHoles = new Set(picked.flatMap((p) => p.holes.flatMap((h) => h.segments.map((s) => s.curveId))));
  const probes = picked.map(probeOf);
  const candidates = new Map<string, string[]>();
  const add = (ids: Iterable<string>) => candidates.set(setKey(ids), [...new Set(ids)].sort());
  const taken = new Set(picked);
  for (const p of found) if (!taken.has(p)) add(outerCurves(p));
  for (const c of drawn.values()) if (c.type === "circle" || c.type === "ellipse" || (c.type === "spline" && c.periodic)) add([c.id]);
  const out: string[][] = [];
  let curves = 0;
  const apart = [...candidates].filter(([, ids]) => ids.length <= MAX_LOOP_CURVES && !ids.some((id) => ofHoles.has(id)) && !own.every((o) => ids.some((id) => o.has(id))));
  // Too many to keep: none is looked at, which would take seconds.
  if (apart.length > MAX_OUTLINES) return [];
  for (const [, ids] of apart.sort(([a], [b]) => (a < b ? -1 : 1))) {
    const loops = alone(m, drawn, ids);
    if (!loops?.length) continue;
    const rings = loops.map((p) => loopPolyline(p.outer));
    if (probes.some((q) => q !== null && rings.some((r) => inside(q, r)))) continue;
    if ((curves += ids.length) > MAX_CURVES) return [];
    out.push(ids);
  }
  return out;
}

const quoted = (ids: readonly string[]): string => ids.map((id) => `\`${id}\``).join(", ");

/**
 * The profiles that make up a picked region whose outline no profile has any more (upstream fallback_loop's first step):
 * its curves are all drawn and close one region on their own, and other curves cut it. The pieces inside that join up
 * with those curves are taken (an island inside stays a hole), without those in a hole the region had, then without those
 * in an outline beside it. `note` says so with the sketch's name. Null when the curves alone bound no such region.
 *
 * Upstream's second step, the profile that shares at least half of the curves, is left out: it can take another region.
 * `outlines`: the outlines of all the picks of the step, as setKey names them: what is picked too is no hole of another.
 */
export function regionPieces(m: SketchModel, found: readonly Profile[], pick: KeptPick, outlines: ReadonlySet<string>): { pieces: number[]; note: (sketch: string) => string } | null {
  const drawn = drawnCurves(m);
  // A curve listed for each of its pieces is one curve here; for free-form curves the pieces count, so those are not guessed.
  const curves = [...new Set(pick.curves)];
  const analytic = curves.every((id) => isAnalytic(drawn.get(id)));
  if (!curves.length || curves.length > MAX_LOOP_CURVES || found.length > MAX_PROFILES) return null;
  if (!analytic && (curves.length !== pick.curves.length || curves.some((id) => m.offsets?.some((o) => o.outputs.includes(id))))) return null;
  const loops = alone(m, drawn, curves);
  if (!loops) return null;
  const hit = profileByCurves(loops.map(outerCurves), curves);
  if (!("index" in hit)) return null;
  const outline = loopPolyline(loops[hit.index]!.outer);
  const probes = new Map<number, Vec2>();
  found.forEach((p, i) => {
    const q = probeOf(p);
    if (q && inside(q, outline)) probes.set(i, q);
  });
  const own = new Set(curves);
  let pieces = joined(found, [...probes.keys()], own);
  if (!pieces.length) return null;
  const usable = (list: readonly (readonly string[])[]) => list.filter((ids) => !ids.some((id) => own.has(id)) && !outlines.has(setKey(ids)));
  /** `pieces` without those in one of `list`, each of whose curves are drawn; all of them when that would leave none. */
  const without = (list: readonly (readonly string[])[]): (readonly string[])[] => {
    // Only an outline with a curve on a piece's outline can hold a piece.
    const on = new Set(pieces.flatMap((i) => outerCurves(found[i]!)));
    const out = new Set<number>(), by: (readonly string[])[] = [];
    for (const ids of list) {
      if (!ids.some((id) => on.has(id))) continue;
      const rings = (alone(m, drawn, ids) ?? []).map((p) => loopPolyline(p.outer));
      const before = out.size;
      for (const i of pieces) if (rings.some((r) => inside(probes.get(i)!, r))) out.add(i);
      if (out.size > before) by.push(ids);
    }
    if (out.size >= pieces.length) return [];
    pieces = pieces.filter((i) => !out.has(i));
    return by;
  };
  const holes = without(usable(pick.holes));
  const beside = without(usable(pick.beside ?? []));
  const n = pieces.length;
  return { pieces, note: (sketch) => `the profile of ${sketch} bounded by ${quoted(curves)} is cut by another curve now; using the ${n} ${n === 1 ? "piece" : "pieces"} inside it (islands inside it stay holes)${holesNote(holes)}${besideNote(beside)}` };
}

/** Those of the profiles `at` whose outline has a curve of `own`, or a curve of the outline of one taken (upstream
 *  joined_pieces): an island touches none of the curves around it, so it stays out. */
function joined(found: readonly Profile[], at: readonly number[], own: ReadonlySet<string>): number[] {
  const left = new Map(at.map((i) => [i, outerCurves(found[i]!)]));
  const reached = new Set(own);
  const taken: number[] = [];
  for (let grew = true; grew; ) {
    grew = false;
    for (const [i, ids] of left) {
      if (!ids.some((id) => reached.has(id))) continue;
      left.delete(i);
      taken.push(i);
      ids.forEach((id) => reached.add(id));
      grew = true;
    }
  }
  return taken.sort((a, b) => a - b);
}

function holesNote(holes: readonly (readonly string[])[]): string {
  const ids = holes.flat();
  if (!holes.length) return "";
  if (holes.length === 1) return `; the hole of ${quoted(ids)} stays out`;
  return ids.length > 12 ? `; ${holes.length} holes stay out` : `; the holes of ${quoted(ids)} stay out`;
}

function besideNote(outlines: readonly (readonly string[])[]): string {
  const ids = outlines.flat();
  if (!outlines.length) return "";
  return ids.length > 12 ? `; what is inside ${outlines.length} outlines beside it stays out` : `; what is inside ${quoted(ids)} stays out`;
}

/** The outlines the picks of a step name, for regionPieces. */
export const pickedOutlines = (picks: readonly unknown[]): Set<string> =>
  new Set(picks.flatMap((x) => (x !== null && typeof x === "object" && Array.isArray((x as KeptPick).curves) ? [setKey((x as KeptPick).curves)] : [])));

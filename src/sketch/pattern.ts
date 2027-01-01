// Associative sketch patterns, ported from solidcraft's crates/sketch/src/pattern.rs (PatternAlignment, SketchPatternKind,
// PatternInstance, SketchPattern, update_pattern, follow_pattern_seeds, prune_patterns, linear_displacement). A pattern
// copies its seed entities into instances; each copied point is held to its seed by a `pattern_point` constraint (turned
// about a centre, moved by an offset and along live sketch lines) and each copied circle's or ellipse's radius by `pattern_radius`, so
// the copies follow the seeds, the centre and the direction lines through the solver. Slot zero is always the original.
// Editing a pattern keeps the ids of the instances that survive (their slot index is their identity); deleting a seed, an
// instance or one of its relations ends the association and leaves the geometry (prunePatterns).

import type { Vec2 } from "../kernel/types.js";
import { addConstraint, constraintRefs, curveById, curvePoints, lineEnds, MAX_ENTITIES, MODEL_RANGE_MM, pointById, resolvePoint, type ConstraintKind, type PatternDirection, type SketchModel } from "./model.js";
import { heldByGroups } from "./groups.js";
import { copyThrough } from "./transform.js";

/** Placement relative to the original along a direction: `right` puts the copies after it, `left` before it, `center`
 *  balances them on both sides (upstream PatternAlignment; `right` is the default). */
export type PatternAlignment = "left" | "center" | "right";
export const PATTERN_ALIGNMENTS: readonly PatternAlignment[] = ["left", "center", "right"];

/** The most instances one pattern makes, the original included (upstream MAX_COPIES). */
export const MAX_PATTERN_INSTANCES = 500;

/** A pattern's settings (upstream SketchPatternKind). `angle` is the total angle in degrees, as the command takes it; the
 *  `pattern_point` constraints hold each instance's share in radians. */
export type SketchPatternKind =
  | { readonly type: "circular"; readonly center: string; readonly count: number; readonly angle: number; readonly alignment: PatternAlignment; readonly reversed: boolean }
  | {
      readonly type: "rectangular";
      /** The first direction as a unit vector, used when `direction` names no line. */
      readonly dir: Vec2;
      /** The second direction as a unit vector; null: square to the first. */
      readonly dir2: Vec2 | null;
      /** Sketch lines whose directions the copies follow (live references); null: the vectors. */
      readonly direction: string | null;
      readonly direction2: string | null;
      readonly count: number;
      readonly spacing: number;
      readonly count2: number;
      readonly spacing2: number;
      readonly alignment: PatternAlignment;
      readonly alignment2: PatternAlignment;
      readonly reversed: boolean;
      readonly reversed2: boolean;
    };

/** One copy of the seeds (upstream PatternInstance): its slot, its curves in seed order, each seed point with its copy,
 *  and the relations that hold it. */
export interface PatternInstance {
  readonly index: readonly [number, number];
  readonly curves: readonly string[];
  readonly points: readonly (readonly [string, string])[];
  readonly constraints: readonly string[];
}

export interface SketchPattern {
  readonly id: string;
  /** The seed curves and points: curves first, each list in sketch order. */
  readonly entities: readonly string[];
  readonly kind: SketchPatternKind;
  readonly instances: readonly PatternInstance[];
}

/** Upstream PatternAlignment::multiplier: how many spacings (or angle steps) slot `index` lies from the original. Centre
 *  alternates sides, so a grown count keeps the ids of the copies already there. */
export function alignmentMultiplier(a: PatternAlignment, index: number, reversed: boolean): number {
  const v = a === "left" ? -index : a === "right" ? index : index % 2 === 0 ? -(index / 2) : Math.ceil(index / 2);
  const r = reversed ? -v : v;
  return r === 0 ? 0 : r; // never -0, so a recorded offset reads back the same
}

/** The instances a pattern of these settings holds: total count, the original included. */
export function instanceCount(kind: SketchPatternKind): number {
  return kind.type === "circular" ? kind.count : kind.count * kind.count2;
}

export function patternsOf(m: SketchModel): SketchPattern[] {
  return m.patterns ?? [];
}

/** The settings' own limits (upstream update_pattern's checks); a RangeError names the first one broken. */
export function checkPatternKind(kind: SketchPatternKind): void {
  // A recorded kind comes from a log that may be written by hand: its shape is checked before its values.
  const k = kind as unknown as Record<string, unknown>;
  const flags = (...keys: string[]) => keys.every((x) => typeof k[x] === "boolean");
  const aligned = (...keys: string[]) => keys.every((x) => PATTERN_ALIGNMENTS.includes(k[x] as PatternAlignment));
  const vec = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number");
  const shaped =
    kind !== null && typeof kind === "object" &&
    (kind.type === "circular"
      ? typeof k["center"] === "string" && aligned("alignment") && flags("reversed")
      : kind.type === "rectangular" &&
        vec(k["dir"]) && (k["dir2"] === null || vec(k["dir2"])) && [k["direction"], k["direction2"]].every((d) => d === null || typeof d === "string") &&
        aligned("alignment", "alignment2") && flags("reversed", "reversed2"));
  if (!shaped) throw new RangeError("the pattern settings are malformed");
  const count = (n: number) => {
    if (!(Number.isInteger(n) && n >= 1 && n <= MAX_PATTERN_INSTANCES)) throw new RangeError(`pattern count must be a positive integer from 1 to ${MAX_PATTERN_INSTANCES}`);
  };
  if (kind.type === "circular") {
    count(kind.count);
    if (!(Number.isFinite(kind.angle) && Math.abs(kind.angle) > 1e-9 && Math.abs(kind.angle) <= 360)) throw new RangeError("pattern angle must be nonzero and at most 360 degrees");
    return;
  }
  count(kind.count);
  count(kind.count2);
  if (kind.count * kind.count2 > MAX_PATTERN_INSTANCES) throw new RangeError(`pattern counts must make at most ${MAX_PATTERN_INSTANCES} instances total`);
  if (![kind.spacing, kind.spacing2].every((v) => Number.isFinite(v) && Math.abs(v) <= MODEL_RANGE_MM)) throw new RangeError("pattern spacing must be finite and in range");
  const unit = (d: Vec2) => d.every((x) => Number.isFinite(x)) && Math.abs(Math.sqrt(d[0] * d[0] + d[1] * d[1]) - 1) < 1e-6;
  if (!unit(kind.dir) || (kind.dir2 !== null && !unit(kind.dir2))) throw new RangeError("pattern directions must be unit vectors");
}

/** Each instance's slot and turn (radians), the original's slot left out, in the order instances are made. */
function slots(kind: SketchPatternKind): { index: [number, number]; angle: number }[] {
  if (kind.type === "circular") {
    const full = Math.abs(Math.abs(kind.angle) - 360) < 1e-9;
    const step = kind.angle / (full ? kind.count : Math.max(kind.count, 2) - 1);
    const out: { index: [number, number]; angle: number }[] = [];
    for (let i = 1; i < kind.count; i++) out.push({ index: [i, 0], angle: ((step * alignmentMultiplier(kind.alignment, i, kind.reversed)) * Math.PI) / 180 });
    return out;
  }
  const out: { index: [number, number]; angle: number }[] = [];
  for (let i = 0; i < kind.count; i++) for (let j = 0; j < kind.count2; j++) if (i !== 0 || j !== 0) out.push({ index: [i, j], angle: 0 });
  return out;
}

/** Upstream linear_displacement: slot [i, j]'s move as a fixed offset (the vectors) and moves along and across live
 *  lines. A second direction that is neither a vector nor a line is square to the first, so it follows the first line. */
function linearDisplacement(m: SketchModel, kind: SketchPatternKind, [i, j]: readonly [number, number]): { offset: Vec2; directions: PatternDirection[] } {
  if (kind.type === "circular") return { offset: [0, 0], directions: [null, null] };
  const d1 = kind.spacing * alignmentMultiplier(kind.alignment, i, kind.reversed);
  const d2 = kind.spacing2 * alignmentMultiplier(kind.alignment2, j, kind.reversed2);
  const square = kind.dir2 === null && kind.direction2 === null;
  let offset: Vec2 = [0, 0];
  const directions: PatternDirection[] = [null, null];
  const line = (id: string | null) => (id !== null && m.curves.some((c) => c.id === id && c.type === "line") ? id : null);
  const l1 = line(kind.direction), l2 = line(kind.direction2);
  if (l1 !== null) directions[0] = [l1, [d1, square ? d2 : 0]];
  else {
    offset = [kind.dir[0] * d1, kind.dir[1] * d1];
    if (square) offset = [offset[0] - kind.dir[1] * d2, offset[1] + kind.dir[0] * d2];
  }
  if (l2 !== null) directions[1] = [l2, [d2, 0]];
  else if (kind.dir2 !== null) offset = [offset[0] + kind.dir2[0] * d2, offset[1] + kind.dir2[1] * d2];
  return { offset, directions };
}

/**
 * cos and sin of `x` (radians) from IEEE additions and multiplications alone: a reduction to the nearest quarter turn and
 * fdlibm's kernel polynomials (__kernel_cos, __kernel_sin), within about an ulp of Math.cos and Math.sin. Math.cos and
 * Math.sin differ in the last bit between JavaScript engines (V8, JavaScriptCore), and a pattern step records where it
 * placed each copy (sketchops.ts SketchDecision), so a log recorded under one engine must record the same under another
 * (tests/sessions: a recording is made again and compared byte for byte). The coefficients are fdlibm's (k_sin.c, k_cos.c):
 * Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved. Developed at SunSoft, a Sun Microsystems, Inc.
 * business. Permission to use, copy, modify, and distribute this software is freely granted, provided that this notice
 * is preserved.
 */
export function cosSin(x: number): [number, number] {
  if (!Number.isFinite(x)) return [NaN, NaN];
  const k = Math.round(x * (2 / Math.PI));
  // Cody–Waite: π/2 split in two, so k·(π/2) is subtracted with no rounding for the turns a pattern takes.
  const r = x - k * 1.5707963267341256 - k * 6.077100506506192e-11;
  const z = r * r;
  const sin = r + z * r * (-1.66666666666666324348e-1 + z * (8.33333333332248946124e-3 + z * (-1.98412698298579493134e-4 + z * (2.75573137070700676789e-6 + z * (-2.50507602534068634195e-8 + z * 1.58969099521155010221e-10)))));
  const c = z * (4.16666666666666019037e-2 + z * (-1.38888888888741095749e-3 + z * (2.48015872894767294178e-5 + z * (-2.75573143513906633035e-7 + z * (2.08757232129817482790e-9 + z * -1.13596475577881948265e-11)))));
  let cos: number;
  if (Math.abs(r) < 0.3) cos = 1 - (0.5 * z - z * c);
  else {
    const qx = Math.abs(r) > 0.78125 ? 0.28125 : 0.25 * z;
    cos = 1 - qx - (0.5 * z - qx - z * c);
  }
  switch (((k % 4) + 4) % 4) {
    case 0: return [cos, sin];
    case 1: return [-sin, cos];
    case 2: return [-cos, -sin];
    default: return [sin, -cos];
  }
}

/** A line's unit direction from its start to its end; null for one of no length. */
export function lineUnit(m: SketchModel, id: string): Vec2 | null {
  const [a, b] = lineEnds(m, curveById(m, id));
  // Math.sqrt, not Math.hypot: copies placed from it are recorded, and hypot differs between JavaScript engines.
  const len = Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2);
  return len > 1e-12 ? [(b[0] - a[0]) / len, (b[1] - a[1]) / len] : null;
}

/** The whole move a pattern_point's offset and directions make, with its lines as they are now. */
export function patternMove(m: SketchModel, offset: Vec2, directions: readonly PatternDirection[]): Vec2 {
  let [x, y] = offset;
  for (const d of directions) {
    if (!d) continue;
    const u = lineUnit(m, d[0]) ?? [0, 0];
    x += u[0] * d[1][0] - u[1] * d[1][1];
    y += u[1] * d[1][0] + u[0] * d[1][1];
  }
  return [x, y];
}

/** Where a pattern_point puts its copy, from its seed, centre and lines as they are now. */
export function patternImage(m: SketchModel, k: Extract<ConstraintKind, { kind: "pattern_point" }>, seed: Vec2 = pointById(m, k.p).pos): Vec2 {
  const c = k.center === null ? [0, 0] : pointById(m, k.center).pos;
  const d = [seed[0] - c[0]!, seed[1] - c[1]!];
  const [cos, sin] = cosSin(k.angle);
  const mv = patternMove(m, k.offset, k.directions);
  return [c[0]! + d[0]! * cos - d[1]! * sin + mv[0], c[1]! + d[0]! * sin + d[1]! * cos + mv[1]];
}

/** Checks a pattern relation (model.ts validate): distinct points, lines for directions, finite settings, circles for a
 *  radius. */
export function validatePatternConstraint(m: SketchModel, k: Extract<ConstraintKind, { kind: "pattern_point" | "pattern_radius" }>): void {
  if (k.kind === "pattern_radius") {
    const ta = curveById(m, k.a).type, tb = curveById(m, k.b).type;
    if (!((ta === "circle" || ta === "ellipse") && ta === tb)) throw new RangeError("a pattern radius relation needs two circles or two ellipses");
    if (k.a === k.b) throw new RangeError("choose two distinct curves");
    return;
  }
  if (k.p === k.q) throw new RangeError("a pattern copy must be another point than its seed");
  const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MODEL_RANGE_MM;
  if (!(typeof k.angle === "number" && Number.isFinite(k.angle) && Math.abs(k.angle) <= 2 * Math.PI + 1e-9)) throw new RangeError("a pattern relation's angle must be finite");
  if (!(Array.isArray(k.offset) && k.offset.length === 2 && k.offset.every(finite))) throw new RangeError("a pattern relation's offset must be [x, y] in range");
  if (!(Array.isArray(k.directions) && k.directions.length <= 2)) throw new RangeError("a pattern relation has at most two directions");
  for (const d of k.directions) {
    if (d === null) continue;
    if (!(Array.isArray(d) && d.length === 2 && typeof d[0] === "string" && Array.isArray(d[1]) && d[1].length === 2 && d[1].every(finite))) throw new RangeError("a pattern direction must be [line, [along, across]]");
    if (curveById(m, d[0]).type !== "line") throw new RangeError(`pattern direction ${d[0]} must be a line`);
  }
}

/**
 * Upstream update_pattern: the pattern at `index` rebuilt for `kind`. Instances whose slot is gone are removed (their
 * curves, the points nothing else uses, their relations); kept ones move to their new place under their ids, their
 * relations updated; new slots get fresh copies of the seeds. The copies are then placed exactly where their seeds put
 * them (followPatternSeeds).
 */
export function updatePattern(m: SketchModel, index: number, kind: SketchPatternKind): void {
  checkPatternKind(kind);
  const patterns = patternsOf(m);
  const old = patterns[index];
  if (!old) throw new RangeError("missing sketch pattern");
  const wanted = slots(kind);
  const sameSlot = (a: readonly [number, number], b: readonly [number, number]) => a[0] === b[0] && a[1] === b[1];
  const kept: PatternInstance[] = [];
  for (const inst of old.instances) {
    if (wanted.some((s) => sameSlot(s.index, inst.index))) kept.push(inst);
    else removeInstance(m, inst);
  }
  if (kind.type === "rectangular") {
    for (const id of [kind.direction, kind.direction2]) if (id !== null && !m.curves.some((c) => c.id === id)) throw new RangeError("the direction belongs to an instance removed by this edit");
  } else if (!resolvePoint(m, kind.center)) throw new RangeError("the center belongs to an instance removed by this edit");
  const center = kind.type === "circular" ? resolvePoint(m, kind.center) : null;
  const seedCurves = old.entities.filter((id) => m.curves.some((c) => c.id === id));
  const seedPoints = old.entities.filter((id) => !m.curves.some((c) => c.id === id)).map((id) => resolvePoint(m, id) ?? id);
  const instances: PatternInstance[] = [];
  for (const s of wanted) {
    const { offset, directions } = linearDisplacement(m, kind, s.index);
    const relation = (p: string, q: string): ConstraintKind => ({ kind: "pattern_point", p, q, center, angle: s.angle, offset, directions });
    const at = kept.find((inst) => sameSlot(inst.index, s.index));
    if (at) {
      m.constraints = m.constraints.map((c) => (at.constraints.includes(c.id) && c.kind.kind === "pattern_point" ? { ...c, kind: relation(c.kind.p, c.kind.q) } : c));
      instances.push(at);
      continue;
    }
    const image = (q: Vec2) => patternImage(m, relation("", "") as Extract<ConstraintKind, { kind: "pattern_point" }>, q);
    const { made, map } = copyThrough(m, seedCurves, seedPoints, image, false, () => false, 1);
    const cons: string[] = [];
    for (const [p, q] of map) cons.push(addConstraint(m, relation(p, q)).id);
    seedCurves.forEach((a, i) => {
      // A copied circle's or ellipse's radius across follows its seed's (upstream PatternRadius: circles and ellipses).
      const t = curveById(m, a).type;
      if (t === "circle" || t === "ellipse") cons.push(addConstraint(m, { kind: "pattern_radius", a, b: made[i]! }).id);
    });
    instances.push({ index: [s.index[0], s.index[1]], curves: made, points: [...map].map(([p, q]) => [p, q] as const), constraints: cons });
  }
  m.patterns = patterns.map((p, i) => (i === index ? { ...old, kind, instances } : p));
  followPatternSeeds(m);
  for (const inst of instances) {
    for (const [, q] of inst.points) {
      const pos = pointById(m, q).pos;
      if (!pos.every((x) => Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM)) throw new RangeError("pattern point is out of range");
    }
  }
}

/** An instance's relations, curves and the points no remaining curve uses, removed. */
export function removeInstance(m: SketchModel, inst: PatternInstance): void {
  const cons = new Set(inst.constraints), curves = new Set(inst.curves);
  m.constraints = m.constraints.filter((c) => !cons.has(c.id));
  m.curves = m.curves.filter((c) => !curves.has(c.id));
  const used = new Set(m.curves.flatMap(curvePoints));
  const gone = new Set(inst.points.map(([, q]) => q).filter((q) => !used.has(q)));
  m.points = m.points.filter((q) => !gone.has(q.id));
  // A constraint that held a removed copy goes with it, as a delete takes it.
  m.constraints = m.constraints.filter((c) => {
    const r = constraintRefs(c.kind);
    return !r.points.some((q) => gone.has(q)) && !r.curves.some((x) => curves.has(x));
  });
}

/**
 * The patterns in the order their copies are placed: each after every pattern whose copies it reads (its seeds and their
 * points, its centre, its direction lines and their ends), else in sketch order; `cyclic` names a pattern that reads, through
 * other patterns, its own copies (an edit can steer an earlier pattern by a later one's copy, so sketch order alone is
 * not enough). Upstream places copies in sketch order (follow_pattern_seeds) and then solves every pattern relation
 * together; here a solve leaves out the copies nothing else names (pattern-copies.ts), so they are placed in this order.
 */
export function patternOrder(m: SketchModel): { order: SketchPattern[]; cyclic: SketchPattern | null } {
  const patterns = patternsOf(m);
  if (patterns.length < 2) return { order: patterns, cyclic: null };
  const curves = new Map(m.curves.map((c) => [c.id, c]));
  const owner = new Map<string, number>(); // a copy curve or point → the pattern that makes it
  patterns.forEach((p, i) => {
    for (const inst of p.instances) for (const id of [...inst.curves, ...inst.points.map(([, q]) => q)]) owner.set(id, i);
  });
  const reads = (p: SketchPattern): string[] => {
    const steering = p.kind.type === "circular" ? [p.kind.center] : [p.kind.direction, p.kind.direction2].filter((d): d is string => d !== null);
    return [...p.entities, ...steering].flatMap((id) => {
      const c = curves.get(id);
      return c ? [id, ...curvePoints(c)] : [id];
    });
  };
  const deps = patterns.map((p, i) => [...new Set(reads(p).map((id) => owner.get(id)).filter((j): j is number => j !== undefined && j !== i))]);
  const state = new Array<0 | 1 | 2>(patterns.length).fill(0); // unvisited, on the path, placed
  const order: SketchPattern[] = [];
  let cyclic: SketchPattern | null = null;
  const visit = (i: number) => {
    if (state[i] === 2) return;
    if (state[i] === 1) {
      cyclic ??= patterns[i]!;
      return;
    }
    state[i] = 1;
    for (const j of deps[i]!) visit(j);
    state[i] = 2;
    order.push(patterns[i]!);
  };
  patterns.forEach((_, i) => visit(i));
  return { order, cyclic };
}

/**
 * Upstream follow_pattern_seeds: every copy placed where its seed, centre and lines put it, and every copied circle given
 * its seed's radius, each pattern after the patterns whose copies it reads (patternOrder). Run after a pattern is built,
 * after a move of seed geometry and after every solve, for the copies the solve left out (pattern-copies.ts).
 */
export function followPatternSeeds(m: SketchModel): void {
  const patterns = patternsOf(m);
  if (!patterns.length) return;
  const byId = new Map(m.constraints.map((c) => [c.id, c]));
  const points = new Map(m.points.map((q) => [q.id, q]));
  const curves = new Map(m.curves.map((c) => [c.id, c]));
  // The copies in a group are where the group has them.
  const held = heldByGroups(m);
  for (const pattern of patternOrder(m).order) {
    for (const inst of pattern.instances) {
      for (const id of inst.constraints) {
        if (held.has(id)) continue;
        const k = byId.get(id)?.kind;
        if (k?.kind === "pattern_point") {
          const q = points.get(k.q), seed = points.get(k.p);
          if (!q || !seed || (k.center !== null && !points.has(k.center)) || k.directions.some((d) => d && !curves.has(d[0]))) continue;
          if (!q.fixed) q.pos = patternImage(m, k, seed.pos);
        } else if (k?.kind === "pattern_radius") {
          const a = curves.get(k.a), b = curves.get(k.b);
          if ((a?.type === "circle" || a?.type === "ellipse") && b?.type === a.type) b.r = a.r;
        }
      }
    }
  }
}

/**
 * Upstream prune_patterns: a pattern whose seed, centre, direction line, copy or relation is gone is no longer a pattern.
 * Its record and its remaining relations go; the geometry stays as ordinary geometry, so nothing stale can bring a deleted
 * copy back. Run before every solve (as upstream's solve does), which covers Delete, Trim and every other removal.
 */
export function prunePatterns(m: SketchModel): void {
  const patterns = m.patterns;
  if (!patterns?.length) return;
  const curves = new Set(m.curves.map((c) => c.id)), points = new Set(m.points.map((q) => q.id)), cons = new Set(m.constraints.map((c) => c.id));
  const broken = (p: SketchPattern) =>
    p.entities.some((id) => !curves.has(id) && !points.has(id)) ||
    (p.kind.type === "circular" ? !points.has(p.kind.center) : [p.kind.direction, p.kind.direction2].some((id) => id !== null && !curves.has(id))) ||
    p.instances.some((i) => i.curves.some((id) => !curves.has(id)) || i.points.some(([a, b]) => !points.has(a) || !points.has(b)) || i.constraints.some((id) => !cons.has(id)));
  const retired = patterns.filter(broken);
  if (!retired.length) return;
  const drop = new Set(retired.flatMap((p) => p.instances.flatMap((i) => i.constraints)));
  m.constraints = m.constraints.filter((c) => !drop.has(c.id));
  const left = patterns.filter((p) => !retired.includes(p));
  if (left.length) m.patterns = left;
  else delete m.patterns;
}

/** A pattern record as a step recorded it (sketchops.ts SketchDecision), checked against the sketch it is placed in. */
export function placePattern(m: SketchModel, p: SketchPattern): void {
  const ok = p !== null && typeof p === "object" && typeof p.id === "string" && /^pat\d+$/.test(p.id) && Array.isArray(p.entities) && p.entities.length > 0 && Array.isArray(p.instances) && p.kind !== null && typeof p.kind === "object";
  if (!ok) throw new RangeError("the recorded sketch pattern is malformed");
  const patterns = patternsOf(m);
  // A log written by hand is bounded: the sketch's own geometry already was as it was placed (model.ts checkSize), so
  // the patterns are counted on their own, and one record's lists together stay under the same bound.
  if (patterns.length >= MAX_ENTITIES) throw new RangeError(`a sketch holds at most ${MAX_ENTITIES} patterns`);
  if (patterns.some((x) => x.id === p.id)) throw new RangeError(`sketch pattern ${p.id} exists`);
  checkPatternKind(p.kind);
  if (p.instances.length !== instanceCount(p.kind) - 1) throw new RangeError("the recorded sketch pattern is incomplete");
  const lists = (i: PatternInstance) => Array.isArray(i?.curves) && Array.isArray(i.points) && Array.isArray(i.constraints);
  if (!p.instances.every(lists)) throw new RangeError(`the recorded sketch pattern ${p.id} has an instance that is not there`);
  const size = p.entities.length + p.instances.reduce((n, i) => n + i.curves.length + i.points.length + i.constraints.length, 0);
  if (size > MAX_ENTITIES) throw new RangeError(`the recorded sketch pattern ${p.id} names more than ${MAX_ENTITIES} entities`);
  const geometry = new Set([...m.curves.map((c) => c.id), ...m.points.map((q) => q.id)]);
  const relations = new Set(m.constraints.flatMap((c) => (c.kind.kind === "pattern_point" || c.kind.kind === "pattern_radius" ? [c.id] : [])));
  const has = (id: unknown) => typeof id === "string" && geometry.has(id);
  if (!p.entities.every(has)) throw new RangeError(`the recorded sketch pattern ${p.id} names a seed that is not there`);
  // Each copy and relation belongs to one instance of one pattern, and is nobody's seed, centre or direction: an edit
  // removes an instance's curves, points and relations.
  const steering = (x: SketchPattern) => (x.kind.type === "circular" ? [x.kind.center] : [x.kind.direction, x.kind.direction2].filter((d): d is string => d !== null));
  const claimed = new Set<string>([
    ...p.entities,
    ...patterns.flatMap((x) => [...x.entities, ...steering(x), ...x.instances.flatMap((i) => [...i.curves, ...i.points.map(([, q]) => q), ...i.constraints])]),
  ]);
  const own = new Set<string>();
  for (const i of p.instances) {
    if (!(i.curves.every(has) && i.points.every((x: unknown) => Array.isArray(x) && has(x[0]) && has(x[1])) && i.constraints.every((id: unknown) => typeof id === "string" && relations.has(id)))) {
      throw new RangeError(`the recorded sketch pattern ${p.id} has an instance that is not there`);
    }
    for (const id of [...i.curves, ...i.points.map(([, q]: readonly [string, string]) => q), ...i.constraints]) {
      if (claimed.has(id)) throw new RangeError(`the recorded sketch pattern ${p.id} claims ${id}, a seed, a steering entity or another instance's part`);
      claimed.add(id);
      own.add(id);
    }
  }
  // Each instance holds one slot of the settings, once (an edit keeps or removes instances by slot).
  const wanted = new Set(slots(p.kind).map((s) => `${s.index[0]},${s.index[1]}`));
  const seen = new Set<string>();
  for (const i of p.instances) {
    const at = Array.isArray(i.index) && i.index.length === 2 && i.index.every((x: unknown) => Number.isInteger(x)) ? `${i.index[0]},${i.index[1]}` : null;
    if (at === null || !wanted.has(at) || seen.has(at)) throw new RangeError(`the recorded sketch pattern ${p.id} has an instance in no slot of its settings, or two in one`);
    seen.add(at);
  }
  // Its centre is a point and its directions are lines of the sketch, as the command checks.
  const k = p.kind;
  if (k.type === "circular" ? !m.points.some((q) => q.id === k.center) : [k.direction, k.direction2].some((d) => d !== null && !m.curves.some((c) => c.id === d && c.type === "line"))) {
    throw new RangeError(`the recorded sketch pattern ${p.id} is steered by what is not a point or line of the sketch`);
  }
  // As the command refuses (sketchpattern.ts applyPattern): a copy cannot steer its own pattern.
  if (steering(p).some((x) => own.has(x))) throw new RangeError(`the recorded sketch pattern ${p.id} is steered by one of its own copies`);
  const before = m.patterns;
  m.patterns = [...patternsOf(m), structuredClone(p)];
  if (patternOrder(m).cyclic) {
    if (before) m.patterns = before;
    else delete m.patterns;
    throw new RangeError(`the recorded sketch pattern ${p.id} copies or is steered by its own copies through another pattern`);
  }
}

// sketch.pattern.rectangular and sketch.pattern.circular, ported from solidcraft's crates/engine/src/cmd/sketch_pattern.rs
// (run, count, direction_ref): associative copies of sketch entities, a new pattern or, with `pattern`, an edit of one
// (omitted settings keep the pattern's; the instances that keep their slot keep their ids; a changed seed list rebuilds
// every copy). Counts, spacings and the angle are numbers: parameter expressions are not ported, and an expression
// string is refused. The pattern model and its rules are in ../sketch/pattern.ts.

import type { Vec2 } from "../kernel/types.js";
import { addPoint, curveById, MODEL_RANGE_MM, pointById, resolvePoint, type SketchModel } from "../sketch/model.js";
import { checkPatternKind, lineUnit, MAX_PATTERN_INSTANCES, PATTERN_ALIGNMENTS, patternsOf, removeInstance, updatePattern, type PatternAlignment, type SketchPattern, type SketchPatternKind } from "../sketch/pattern.js";
import { entitiesOf } from "../sketch/transform.js";

export type PatternCommand = "sketch.pattern.rectangular" | "sketch.pattern.circular";

/** The keys each pattern command takes (`sketch` names the open sketch). */
export const PATTERN_KEYS = {
  "sketch.pattern.rectangular": ["entities", "pattern", "count", "spacing", "count2", "spacing2", "dir", "dir2", "direction", "direction2", "alignment", "alignment2", "reversed", "reversed2", "sketch"],
  "sketch.pattern.circular": ["entities", "pattern", "center", "count", "angle", "alignment", "reversed", "sketch"],
} as const;

export function isPatternCommand(command: string): command is PatternCommand {
  return command === "sketch.pattern.rectangular" || command === "sketch.pattern.circular";
}

/** An edit of an existing pattern (`pattern` given): it changes what is there, so it records no decision and runs again on
 *  every replay (sketchops.ts decides), as Trim does. */
export function isPatternEdit(command: string, p: Record<string, unknown>): boolean {
  return isPatternCommand(command) && p["pattern"] !== undefined;
}

/** What a pattern command made: the pattern, a circular pattern's centre point, the copies of the seed curves and the
 *  relations (upstream PatternResult). */
export interface PatternMade {
  readonly pattern: string;
  readonly center?: string;
}

const EXPRESSIONS = "a number (parameter expressions are not ported yet)";

/** The shape of a pattern command's params, before any sketch is read (cadops paramsError): a typed refusal names the key. */
export function patternParamsError(command: PatternCommand, p: Record<string, unknown>): { path: string; expected: string } | null {
  const has = (k: string) => p[k] !== undefined;
  const num = (k: string, expected: string) => (has(k) && !(typeof p[k] === "number" && Number.isFinite(p[k] as number)) ? { path: `/${k}`, expected: typeof p[k] === "string" ? `${expected}: ${EXPRESSIONS}` : expected } : null);
  const count = (k: string, min: number) =>
    has(k) && !(typeof p[k] === "number" && Number.isInteger(p[k]) && (p[k] as number) >= min && (p[k] as number) <= MAX_PATTERN_INSTANCES)
      ? { path: `/${k}`, expected: `a whole number from ${min} to ${MAX_PATTERN_INSTANCES}${typeof p[k] === "string" ? ` (${EXPRESSIONS})` : ""}` }
      : null;
  const vec = (k: string, nullable: boolean) => {
    const v = p[k];
    if (!has(k) || (nullable && v === null)) return null;
    const ok = Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM) && Math.sqrt(v[0] * v[0] + v[1] * v[1]) > 1e-12;
    return ok ? null : { path: `/${k}`, expected: `a finite nonzero [x, y] vector${nullable ? " or null" : ""}` };
  };
  const ref = (k: string, nullable: boolean) => (has(k) && !((nullable && p[k] === null) || (typeof p[k] === "string" && (p[k] as string).length > 0)) ? { path: `/${k}`, expected: nullable ? "a sketch line id or null" : "a sketch id" } : null);
  const align = (k: string) => (has(k) && !PATTERN_ALIGNMENTS.includes(p[k] as PatternAlignment) ? { path: `/${k}`, expected: "left, center or right" } : null);
  const flag = (k: string) => (has(k) && typeof p[k] !== "boolean" ? { path: `/${k}`, expected: "true or false" } : null);
  const e = p["entities"];
  if (has("entities") && !(Array.isArray(e) && e.length > 0 && e.length <= 10_000 && e.every((x) => typeof x === "string" && x.length > 0))) return { path: "/entities", expected: "a non-empty list of sketch curve or point ids" };
  if (!has("pattern") && !has("entities")) return { path: "/entities", expected: "the sketch curves or points to copy (or `pattern`, the id of a pattern to edit)" };
  // A circular pattern takes 2 to 500 (its catalogue entry and dialog): one instance would be the original alone.
  const shared = ref("pattern", false) ?? count("count", command === "sketch.pattern.circular" ? 2 : 1) ?? align("alignment") ?? flag("reversed");
  if (shared) return shared;
  if (command === "sketch.pattern.circular") {
    const c = p["center"];
    if (!has("pattern") && !has("center")) return { path: "/center", expected: "[x, y] or a point id: the point the copies turn about" };
    if (has("center") && !(typeof c === "string" ? c.length > 0 : Array.isArray(c) && c.length === 2 && c.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM))) return { path: "/center", expected: `[x, y] in mm within ±${MODEL_RANGE_MM}, or a point id` };
    const a = num("angle", "the total angle in degrees, nonzero and at most 360");
    if (a) return a;
    if (has("angle") && !(Math.abs(p["angle"] as number) > 1e-9 && Math.abs(p["angle"] as number) <= 360)) return { path: "/angle", expected: "the total angle in degrees, nonzero and at most 360" };
    return null;
  }
  if (!has("pattern") && !has("spacing")) return { path: "/spacing", expected: "the distance between instances in mm" };
  const spacing = (k: string) => num(k, "a distance in mm") ?? (has(k) && Math.abs(p[k] as number) > MODEL_RANGE_MM ? { path: `/${k}`, expected: `a distance within ±${MODEL_RANGE_MM} mm` } : null);
  const rect = spacing("spacing") ?? count("count2", 1) ?? spacing("spacing2") ?? vec("dir", false) ?? vec("dir2", true) ?? ref("direction", true) ?? ref("direction2", true) ?? align("alignment2") ?? flag("reversed2");
  if (rect) return rect;
  const n1 = typeof p["count"] === "number" ? p["count"] : 1, n2 = typeof p["count2"] === "number" ? p["count2"] : 1;
  if (has("count") && has("count2") && n1 * n2 > MAX_PATTERN_INSTANCES) return { path: "/count2", expected: `count × count2 at most ${MAX_PATTERN_INSTANCES} instances` };
  return null;
}

/** The settings an edit leaves out, from the pattern it edits (upstream run's defaults). */
function withDefaults(old: SketchPattern, p: Record<string, unknown>): Record<string, unknown> {
  const k = old.kind;
  const defaults: Record<string, unknown> =
    k.type === "circular"
      ? { entities: old.entities, center: k.center, count: k.count, angle: k.angle, alignment: k.alignment, reversed: k.reversed }
      : { entities: old.entities, dir: k.dir, dir2: k.dir2, direction: k.direction, direction2: k.direction2, count: k.count, spacing: k.spacing, count2: k.count2, spacing2: k.spacing2, alignment: k.alignment, alignment2: k.alignment2, reversed: k.reversed, reversed2: k.reversed2 };
  const out: Record<string, unknown> = { ...p };
  for (const [key, v] of Object.entries(defaults)) if (out[key] === undefined) out[key] = structuredClone(v);
  return out;
}

const unit = (v: unknown, what: string): Vec2 => {
  if (!(Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x)))) throw new RangeError(`\`${what}\` must be a finite nonzero vector`);
  // Math.sqrt, not Math.hypot: the result is recorded, and hypot differs in the last bit between JavaScript engines.
  const len = Math.sqrt(v[0] * v[0] + v[1] * v[1]);
  if (!(len > 1e-12) || !Number.isFinite(len)) throw new RangeError(`\`${what}\` must be a finite nonzero vector`);
  return [v[0] / len, v[1] / len];
};

/** Upstream direction_ref: a live direction must be a sketch line of some length. */
function directionRef(m: SketchModel, v: unknown, key: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "string" && m.curves.some((c) => c.id === v && c.type === "line") && lineUnit(m, v)) return v;
  throw new RangeError(`\`${key}\` must reference a nondegenerate sketch line`);
}

function count(v: unknown, key: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new RangeError(`\`${key}\` must be ${EXPRESSIONS}`);
  if (!(Number.isInteger(v) && v >= 1 && v <= MAX_PATTERN_INSTANCES)) throw new RangeError(`\`${key}\` must be a positive integer from 1 to ${MAX_PATTERN_INSTANCES}`);
  return v;
}

function alignment(v: unknown, key: string): PatternAlignment {
  if (v === undefined) return "right";
  if (!PATTERN_ALIGNMENTS.includes(v as PatternAlignment)) throw new RangeError(`\`${key}\` must be left, center or right`);
  return v as PatternAlignment;
}

function flag(v: unknown, key: string): boolean {
  if (v === undefined) return false;
  if (typeof v !== "boolean") throw new RangeError(`\`${key}\` must be true or false`);
  return v;
}

/**
 * Upstream sketch_pattern::run on the open sketch's model, in place: a new pattern of `entities`, or the pattern `pattern`
 * edited. A circular pattern's `center` is a point (an id) or a position, where a new point is placed so it can be
 * constrained like any other. Throws RangeError with upstream's wording; the caller restores the model then.
 */
export function applyPattern(command: PatternCommand, params: Record<string, unknown>, m: SketchModel): PatternMade {
  const circular = command === "sketch.pattern.circular";
  const patterns = patternsOf(m);
  const editing = typeof params["pattern"] === "string" ? params["pattern"] : null;
  const oldIndex = editing === null ? -1 : patterns.findIndex((x) => x.id === editing);
  if (editing !== null && oldIndex < 0) throw new RangeError("unknown sketch pattern");
  const old = oldIndex >= 0 ? patterns[oldIndex]! : null;
  if (old && circular !== (old.kind.type === "circular")) throw new RangeError("use the existing pattern's type");
  const p = old ? withDefaults(old, params) : params;
  if (!Array.isArray(p["entities"])) throw new RangeError("entities must list sketch curves or points");
  const { curves, points } = entitiesOf(m, p["entities"].map((id, i) => {
    if (typeof id !== "string" || !id) throw new RangeError(`entities[${i}] must be an id`);
    return id;
  }));
  // Curves first, then points, each in sketch order (upstream sorts by index).
  const order = <T extends { id: string }>(xs: readonly T[], ids: readonly string[]) => xs.filter((x) => ids.includes(x.id)).map((x) => x.id);
  const entityIds = [...order(m.curves, curves), ...order(m.points, points)];
  if (old) {
    const same = entityIds.length === old.entities.length && entityIds.every((id, i) => id === old.entities[i]);
    if (!same) {
      // A changed seed list (#10649) rebuilds every copy; a copy cannot seed the pattern that makes it.
      if (old.instances.some((i) => entityIds.some((id) => i.curves.includes(id) || i.points.some(([, q]) => q === id)))) throw new RangeError("a pattern cannot copy its own copies");
      for (const inst of old.instances) removeInstance(m, inst);
    }
    const stale = old.instances.some((i) => i.curves.some((id) => !m.curves.some((c) => c.id === id)) || i.points.some(([a, b]) => !resolvePoint(m, a) || !resolvePoint(m, b)) || i.constraints.some((id) => !m.constraints.some((c) => c.id === id)));
    if (same && stale) throw new RangeError("the pattern has deleted geometry or relations; undo the deletion before editing it");
  }
  if (p["count"] === undefined) throw new RangeError("`count` is required: the number of instances, the original included");
  const n = count(p["count"], "count");
  if (circular && n < 2) throw new RangeError("`count` must be a whole number from 2 to 500");
  let kind: SketchPatternKind;
  let center: string | undefined;
  if (circular) {
    const total = p["angle"] === undefined ? 360 : p["angle"];
    if (typeof total !== "number" || !Number.isFinite(total)) throw new RangeError(`\`angle\` must be ${EXPRESSIONS}`);
    if (!(Math.abs(total) > 1e-9 && Math.abs(total) <= 360)) throw new RangeError("`angle` must be nonzero and at most 360 degrees");
    const c = p["center"];
    if (typeof c === "string") {
      const id = resolvePoint(m, c);
      if (!id) throw new RangeError("unknown pattern center point");
      center = id;
    } else if (Array.isArray(c) && c.length === 2 && c.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM)) {
      // A centre placed in empty space is a real point that can then be made coincident with a circle centre or dimensioned.
      center = addPoint(m, [c[0], c[1]]).id;
    } else if (c === undefined) throw new RangeError("missing `center`");
    else throw new RangeError("`center` must be [x,y] or a point ref");
    kind = { type: "circular", center, count: n, angle: total, alignment: alignment(p["alignment"], "alignment"), reversed: flag(p["reversed"], "reversed") };
  } else {
    const spacing = p["spacing"];
    if (typeof spacing !== "number" || !Number.isFinite(spacing)) throw new RangeError(`\`spacing\` must be ${EXPRESSIONS}`);
    const count2 = p["count2"] === undefined ? 1 : count(p["count2"], "count2");
    const spacing2 = p["spacing2"] === undefined ? spacing : p["spacing2"];
    if (typeof spacing2 !== "number" || !Number.isFinite(spacing2)) throw new RangeError(`\`spacing2\` must be ${EXPRESSIONS}`);
    if (n * count2 > MAX_PATTERN_INSTANCES) throw new RangeError("too many copies");
    kind = {
      type: "rectangular",
      dir: p["dir"] === undefined ? [1, 0] : unit(p["dir"], "dir"),
      dir2: p["dir2"] === undefined || p["dir2"] === null ? null : unit(p["dir2"], "dir2"),
      direction: directionRef(m, p["direction"], "direction"),
      direction2: directionRef(m, p["direction2"], "direction2"),
      count: n,
      spacing,
      count2,
      spacing2,
      alignment: alignment(p["alignment"], "alignment"),
      alignment2: alignment(p["alignment2"], "alignment2"),
      reversed: flag(p["reversed"], "reversed"),
      reversed2: flag(p["reversed2"], "reversed2"),
    };
  }
  checkPatternKind(kind);
  if (old) {
    // A copy cannot steer its own pattern: it would move the line or point it is placed from.
    const copies = new Set(old.instances.flatMap((i) => [...i.curves, ...i.points.map(([, q]) => q)]));
    const steers = kind.type === "circular" ? [kind.center] : [kind.direction, kind.direction2];
    if (steers.some((x) => x !== null && copies.has(x))) throw new RangeError("a pattern's direction or centre cannot be one of its own copies");
  }
  const id = old ? old.id : freshPatternId(m);
  // Removing old copies can retire a later pattern seeded by one, so the edited pattern's place is looked up again.
  const now = patternsOf(m).filter((x) => x.id !== id);
  const at = Math.min(oldIndex >= 0 ? oldIndex : now.length, now.length);
  const changed = old ? entityIds.length !== old.entities.length || entityIds.some((e, i) => e !== old.entities[i]) : true;
  const record: SketchPattern = { id, entities: entityIds, kind, instances: old && !changed ? old.instances : [] };
  m.patterns = [...now.slice(0, at), record, ...now.slice(at)];
  updatePattern(m, at, kind);
  if (center !== undefined) pointById(m, center);
  for (const d of [kind.type === "rectangular" ? kind.direction : null, kind.type === "rectangular" ? kind.direction2 : null]) if (d !== null) curveById(m, d);
  return { pattern: id, ...(center !== undefined && circular ? { center } : {}) };
}

/** A new pattern id, `pat1`… (upstream fresh("pat")), never one a pattern of this sketch had. */
function freshPatternId(m: SketchModel): string {
  const taken = new Set(patternsOf(m).map((x) => x.id));
  for (let n = (m.counters["pat"] ?? 0) + 1; ; n++) {
    if (!Number.isSafeInteger(n)) throw new RangeError("the pat id counter is out of range");
    if (!taken.has(`pat${n}`)) {
      m.counters["pat"] = n;
      return `pat${n}`;
    }
  }
}

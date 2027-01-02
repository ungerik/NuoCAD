// solid.pattern.rectangular, solid.pattern.circular and solid.pattern.path: what their params mean as the places of the copies, and how a copy
// is known by its place.
//
// Ported from solidcraft at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): crates/engine/src/cmd/features.rs (rectangular_pattern_input, circular_pattern_input, pattern_direction,
// spacing_list, finish_pattern), crates/engine/src/params.rs (pattern_skip) and crates/doc/src/eval.rs (PatternRow,
// pattern_row, pattern_transforms, pattern_total_extent): behaviour, not the Rust.
//
// - One step makes every copy, as its counts may follow parameters. A copy is known by the step and its place
//   (patternMaker), never by its number in a list, so a changed count, spacing or skip leaves the other copies as they were.
// - Along a path the places are worked out in pathPattern.ts, from the path and where what is copied sits on it.
// - Directions and axes are vectors of the world, as solid.move's; a step in a placed component keeps the placement it was
//   made in (`decided.frame`), so its copies move with the component.

import { BODY_STEPS } from "./bodySteps.js";
import { MAX_ID_CHARS, type EntityRef } from "../log/document.js";
import type { Vec3 } from "../kernel/types.js";
import { applyDir, applyPoint, IDENTITY_MAT, invertRigid, translationMat, type Mat34 } from "../geom/placement.js";
import { alignmentMultiplier, PATTERN_ALIGNMENTS, type PatternAlignment } from "../sketch/pattern.js";
import type { Expr } from "./cadops.js";
import { copiesBody, turnedBy } from "./bodyMotion.js";
import { isFullRound } from "./fullRound.js";
import { parseRevolveAxis } from "./revolve.js";
import { MAX_SURFACE_REFS, parseFaceRefs } from "./surfacetools.js";
import { isEdgeRef } from "./edgeRefs.js";
import { PLACE_MARK } from "./roles.js";
import { pathPatternError, wayCopies, type PatternWay } from "./pathPattern.js";

export type SolidPatternCommand = "solid.pattern.rectangular" | "solid.pattern.circular" | "solid.pattern.path";

/** The commands of this file. */
export const SOLID_PATTERNS: ReadonlySet<string> = new Set<SolidPatternCommand>(["solid.pattern.rectangular", "solid.pattern.circular", "solid.pattern.path"]);

export function isSolidPattern(command: string): command is SolidPatternCommand {
  return SOLID_PATTERNS.has(command);
}

/** The patterns with a dialog: one along a path is made by agents, and has none yet. */
export type DialogPatternCommand = Exclude<SolidPatternCommand, "solid.pattern.path">;
export const hasPatternDialog = (command: string): command is DialogPatternCommand => isSolidPattern(command) && command !== "solid.pattern.path";

/** The most instances of a pattern, the original included: each copy is a body or a tool of its own (upstream takes 10,000). */
export const MAX_SOLID_INSTANCES = 1000;

/** How a direction's copies are set (upstream PatternDistance). */
export type PatternDistance = "count_spacing" | "count_extent" | "spacing_extent" | "count_list" | "count_total";
const DISTANCES: readonly unknown[] = ["count_spacing", "count_extent", "spacing_extent", "count_list", "count_total"];

/** One skipped copy: its instance number (2 is the first copy) or its place [[0, along direction 1, along direction 2]],
 *  counted from 0, as upstream saves it. */
export type PatternSkip = number | readonly (readonly [number, number, number])[];

interface PatternObjects {
  bodies?: string[];
  /** Instead of bodies: faces of a pocket, a hole or a boss of one body, which is cut from it, or joined to it, again at
   *  each place. */
  faces?: EntityRef[];
  /** Instead of bodies: steps (by id, as recorded), each done again at each place: a boss, a cut, a hole, a rounding, or
   *  a step that made a body. */
  features?: string[];
  /** Join the bodies and their copies where they touch or overlap (default false: each copy is a body of its own). */
  join?: boolean;
  /** Names for the copies, in the order of their numbers; "" for the name a copy gets by itself. */
  body_names?: string[];
  skip?: PatternSkip[];
}

/** solid.pattern.rectangular's params (upstream PatternRectangularParams, its ported part). */
export interface PatternRectangularParams extends PatternObjects {
  dir1: Vec3;
  count1?: Expr;
  spacing1?: Expr;
  dir2?: Vec3;
  count2?: Expr;
  spacing2?: Expr;
  alignment?: PatternAlignment;
  alignment2?: PatternAlignment;
  reversed?: boolean;
  reversed2?: boolean;
  distance1?: PatternDistance;
  distance2?: PatternDistance;
  extent1?: Expr;
  extent2?: Expr;
  copy_at_end1?: boolean;
  copy_at_end2?: boolean;
  spacing_list1?: Expr[];
  spacing_list2?: Expr[];
}

/** solid.pattern.circular's params (upstream PatternCircularParams, its ported part). */
export interface PatternCircularParams extends PatternObjects {
  /** A text is X, Y or Z, or a construction axis by its step id or name, as `{ axis }` is. */
  axis: string | { axis: string } | { origin: Vec3; dir: Vec3 } | { sketch: string; curve: string } | { edge: EntityRef } | { face: EntityRef };
  count: Expr;
  angle?: Expr;
  alignment?: PatternAlignment;
  reversed?: boolean;
}

/** solid.pattern.path's params (upstream path_pattern_input). */
export interface PatternPathParams extends Omit<PatternObjects, "faces"> {
  /** The sketch whose curves `path` names, in order; or the edges of a body, in order, in their place. */
  path_sketch?: string;
  path?: string[];
  path_edges?: EntityRef[];
  count: Expr;
  /** One of the three: between neighbours, from the first to the last, or spread over what is left of the path. */
  spacing?: Expr;
  distance?: Expr;
  even_spacing?: boolean;
  /** Where the original sits along the path; default the place nearest its middle. */
  start?: Expr;
  start_fraction?: Expr;
  orientation?: "identical" | "path";
  spacing_measured?: "along_path" | "straight";
  flip?: boolean;
}

const OBJECT_KEYS = ["bodies", "faces", "features", "join", "body_names", "skip"] as const;
const DIRECTION_KEYS = ["dir", "count", "spacing", "distance", "extent", "copy_at_end", "spacing_list"] as const;
export const SOLID_PATTERN_KEYS: Readonly<Record<SolidPatternCommand, readonly string[]>> = {
  "solid.pattern.rectangular": [...OBJECT_KEYS, ...DIRECTION_KEYS.map((k) => `${k}1`), ...DIRECTION_KEYS.map((k) => `${k}2`), "alignment", "alignment2", "reversed", "reversed2"],
  "solid.pattern.circular": [...OBJECT_KEYS, "axis", "count", "angle", "alignment", "reversed"],
  "solid.pattern.path": [...OBJECT_KEYS.filter((k) => k !== "faces"), "path_sketch", "path", "path_edges", "count", "spacing", "distance", "even_spacing", "start", "start_fraction", "orientation", "spacing_measured", "flip"],
};

const COMMON_LEFT_OUT: Readonly<Record<string, string>> = {
  components: "absent: patterns of components are not ported; place a component again with occurrence.copy",
  occurrences: "absent: patterns of placements are not ported; place a component again with occurrence.copy",
  skip_members: "absent: leaving out one of several objects of a copy is not ported; `skip` leaves out whole copies",
  name: "absent: a pattern names its copies after their bodies (`body_names` gives them other names)",
  body_name: "absent: give the copies' names in `body_names`",
  body_name_template: "absent: naming the copies by a template is not ported; give their names in `body_names`",
  body_name_start: "absent: naming the copies by a template is not ported; give their names in `body_names`",
};
const TO_OBJECT = "absent: a pattern that ends at an object is not ported; give the extent";
/** Upstream's params these commands leave out, refused by name (cadops.ts NOT_PORTED_KEYS; `TODOS.md` lists them). */
export const PATTERN_LEFT_OUT: Readonly<Record<SolidPatternCommand, Readonly<Record<string, string>>>> = {
  "solid.pattern.rectangular": { ...COMMON_LEFT_OUT, reference1: TO_OBJECT, offset1: TO_OBJECT, reference2: TO_OBJECT, offset2: TO_OBJECT },
  "solid.pattern.circular": COMMON_LEFT_OUT,
  "solid.pattern.path": { ...COMMON_LEFT_OUT, faces: "absent: a pattern along a path copies features or bodies", path_body: "absent: `path_edges` names the edges by their steps, which say what body they are of" },
};

// A copy's place.

/** Where a copy stands in its pattern, counted from 0: `[along direction 1, along direction 2]`; a ring has one row. The
 *  original is [0, 0]. */
export type PatternPlace = readonly [number, number];

/** What tells a copy from the others, whatever the counts are: `3` for the third along direction 1, `3.2` for the second
 *  along direction 2 beside it. */
export const placeName = ([i, j]: PatternPlace): string => (j === 0 ? `${i + 1}` : `${i + 1}.${j + 1}`);

/** The maker of the copy a pattern step made at `place` of its source body `source` (its number in `decided.numbers`; the
 *  first needs none): which body it is, as a step's id is of a body that is the step's only one. */
export const patternMaker = (step: string, place: PatternPlace, source = 1): string => `${step}${PLACE_MARK}${placeName(place)}${source === 1 ? "" : `${PLACE_MARK}${source}`}`;

/** One copy of a pattern: its number (2 is the first copy), its place, and what carries the original there. */
export interface PatternSlot {
  readonly number: number;
  readonly place: PatternPlace;
  readonly m: Mat34;
  /** The copy comes to lie on the original, all the way round a closed path. */
  readonly again?: true;
}

// Upstream's PatternRow.

/** One direction of a rectangular pattern, worked out from its distance type. */
interface PatternRow {
  /** How many, the original included. */
  readonly count: number;
  /** The step between neighbours (with a spacing list, its first gap). */
  readonly step: number;
  /** Copy at the end: the length the row spans, its last gap shorter than `step`. */
  readonly end?: number;
  /** A spacing list's gaps going out from the original, used in turn and from the start again. */
  readonly gaps?: readonly number[];
}

/** Each one's offset along the direction in slot order, the original's (zero) first (upstream PatternRow::offsets). */
function rowOffsets({ count, step, end, gaps }: PatternRow, alignment: PatternAlignment, reversed: boolean): number[] {
  const at = Array.from({ length: count }, (_, i) => alignmentMultiplier(alignment, i, reversed));
  if (gaps?.length) {
    const reach = [0];
    for (let i = 0; i + 1 < count; i++) reach.push(reach[i]! + gaps[i % gaps.length]!);
    return at.map((m) => reach[Math.abs(m)]! * Math.sign(m));
  }
  const out = at.map((m) => step * m);
  if (end === undefined || count < 2) return out;
  if (alignment === "center") {
    const outer = Math.max(...at.map(Math.abs));
    return out.map((x, i) => (Math.abs(at[i]!) === outer ? (end / 2) * Math.sign(at[i]!) : x));
  }
  const others = out.slice(0, -1);
  out[count - 1] = at[count - 1]! >= 0 ? Math.min(...others) + end : Math.max(...others) - end;
  return out;
}

/** What is wrong with one param: [pointer, what it must be, the value given]. */
export type PatternProblem = readonly [string, string, unknown];
class Refused extends Error {
  constructor(readonly problem: PatternProblem) {
    super(problem[1]);
  }
}
const refuse = (key: string, expected: string, value: unknown): never => {
  throw new Refused([`/${key}`, expected, value]);
};

const isVec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) < 1e9);
const COUNT = `a whole number from 1 to ${MAX_SOLID_INSTANCES}, or an expression that comes to one: how many, the original included`;

function countOf(p: Readonly<Record<string, unknown>>, key: string): number {
  const n = p[key];
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MAX_SOLID_INSTANCES ? n : refuse(key, COUNT, n);
}

/** Direction `k` (1 or 2) of a rectangular pattern (upstream pattern_row), or null for a second direction that is left out:
 *  one without a `dir2`, or by count and spacing (or total length) without both. `width`: how much of a total length the
 *  objects take up along the direction; null where only the params are checked. */
function rowOf(p: Readonly<Record<string, unknown>>, k: 1 | 2, alignment: PatternAlignment, width: ((dir: Vec3) => number) | null): PatternRow | null {
  const key = (what: string) => `${what}${k}`, given = (what: string) => p[key(what)];
  const distance = (given("distance") ?? "count_spacing") as PatternDistance;
  if (!DISTANCES.includes(distance)) refuse(key("distance"), "count_spacing, count_extent, spacing_extent, count_list or count_total", distance);
  const end = given("copy_at_end");
  if (end !== undefined && typeof end !== "boolean") refuse(key("copy_at_end"), "true or false", end);
  const list = given("spacing_list");
  if (list !== undefined && !(Array.isArray(list) && list.length <= MAX_SOLID_INSTANCES && list.every((x) => typeof x === "number" && Number.isFinite(x)))) refuse(key("spacing_list"), `a list of at most ${MAX_SOLID_INSTANCES} spacings, each a number or an expression`, list);
  if (k === 2) {
    if (p["dir2"] === undefined) return null;
    if (distance === "count_spacing" && (given("count") === undefined || given("spacing") === undefined)) return null;
    if (distance === "count_total" && (given("count") === undefined || given("extent") === undefined)) return null;
  }
  // Of a value this distance type does not use too: another type may, after an amend.
  for (const what of ["count", "spacing", "extent"]) if (given(what) !== undefined && typeof given(what) !== "number") refuse(key(what), "a number or an expression", given(what));
  const positive = (what: string): number => {
    const v = given(what);
    return typeof v === "number" && v > 0 && v < 1e9 ? v : refuse(key(what), `a length in mm: the pattern's ${what} must be greater than zero`, v);
  };
  const { count, step, last, gaps } = ((): { count: number; step: number; last?: number; gaps?: number[] } => {
    switch (distance) {
      case "count_spacing": {
        const n = countOf(p, key("count")), v = given("spacing");
        if (!(typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e9)) return refuse(key("spacing"), "a length in mm: the step between neighbours", v);
        if (n > 1 && v === 0) return refuse(key("spacing"), `a length that is not zero: every copy would sit on the original (a negative ${key("spacing")} runs the other way)`, v);
        return { count: n, step: v };
      }
      case "count_extent": {
        const n = countOf(p, key("count")), extent = positive("extent");
        return { count: n, step: n > 1 ? extent / (n - 1) : 0 };
      }
      case "count_total": {
        const n = countOf(p, key("count")), total = positive("extent");
        const travel = total - (width ? width(p[key("dir")] as Vec3) : 0);
        if (width && (travel < 0 || (n === 1 && Math.abs(travel) > 1e-9))) return refuse(key("extent"), "a total length that fits the width of what is copied (and equals it for one instance)", total);
        return { count: n, step: n > 1 ? travel / (n - 1) : 0 };
      }
      case "spacing_extent": {
        const by = positive("spacing"), extent = positive("extent");
        const sides = alignment === "center" ? 2 : 1, reach = extent / sides;
        // Float noise such as 0.1 + 0.2 must not lose the copy at the extent's end.
        const tol = 1e-9 * Math.max(extent, 1);
        if (by > reach + tol) return refuse(key("spacing"), `at most ${sides === 2 ? "half its extent" : "its extent"}: the pattern's spacing (${by} mm) is longer than ${sides === 2 ? "half its extent" : "its extent"} (${extent} mm)`, by);
        const fit = Math.floor((reach + tol) / by);
        if (!Number.isFinite(fit) || fit * sides >= MAX_SOLID_INSTANCES) return refuse(key("spacing"), `a spacing that gives at most ${MAX_SOLID_INSTANCES} instances: the pattern count must be 1…${MAX_SOLID_INSTANCES}`, by);
        return end === true && reach - fit * by > tol ? { count: (fit + 1) * sides + 1, step: by, last: extent } : { count: fit * sides + 1, step: by };
      }
      case "count_list": {
        const n = countOf(p, key("count"));
        if (!Array.isArray(list) || !list.length) return refuse(key("spacing_list"), "a list of at least one spacing", list);
        const bad = list.findIndex((x: number) => !(x > 0 && x < 1e9));
        if (bad >= 0) return refuse(`${key("spacing_list")}/${bad}`, `a length in mm: the pattern's spacing list: spacing ${bad + 1} must be greater than zero`, list[bad]);
        return { count: n, step: list[0] as number, gaps: list as number[] };
      }
    }
  })();
  return { count, step, ...(last === undefined ? {} : { end: last }), ...(gaps ? { gaps } : {}) };
}

function alignmentOf(p: Readonly<Record<string, unknown>>, key: "alignment" | "alignment2"): PatternAlignment {
  const a = p[key] ?? "right";
  return PATTERN_ALIGNMENTS.includes(a as PatternAlignment) ? (a as PatternAlignment) : refuse(key, "left, center or right", a);
}
function reversedOf(p: Readonly<Record<string, unknown>>, key: "reversed" | "reversed2"): boolean {
  const r = p[key] ?? false;
  return typeof r === "boolean" ? r : refuse(key, "true or false", r);
}

/** What a pattern's places are taken from besides its params. */
export interface PatternSpace {
  /** Where the step's component stood in the world when the step was made; null for the identity. */
  readonly frame: Mat34 | null;
  /** The line a ring turns about where the axis names something of the model or a sketch, in the component's coordinates. */
  readonly line?: { readonly origin: Vec3; readonly dir: Vec3 };
  /** The path solid.pattern.path follows. */
  readonly way?: PatternWay;
  /** How wide what is copied is along a direction of the component. */
  readonly width: (dir: Vec3) => number;
}

/** The counts and offsets a pattern's params give, before any place is worked out: throws Refused. */
function rows(command: SolidPatternCommand, p: Readonly<Record<string, unknown>>, width: ((dir: Vec3) => number) | null): { along1: number[]; along2: number[] } {
  if (command === "solid.pattern.circular") {
    const n = countOf(p, "count"), angle = p["angle"] ?? 360;
    if (!(typeof angle === "number" && Number.isFinite(angle) && Math.abs(angle) <= 360 * MAX_SOLID_INSTANCES)) refuse("angle", "a number of degrees, or an expression: the angle the copies span", angle);
    const full = Math.abs(Math.abs(angle as number) - 360) < 1e-7;
    const step = full ? (angle as number) / n : n > 1 ? (angle as number) / (n - 1) : 0;
    return { along1: rowOffsets({ count: n, step }, alignmentOf(p, "alignment"), reversedOf(p, "reversed")), along2: [0] };
  }
  // Along a path the places hang on the path, and are worked out in patternSlots.
  if (command === "solid.pattern.path") return { along1: Array.from({ length: countOf(p, "count") }, (_, i) => i), along2: [0] };
  for (const k of ["dir1", "dir2"]) {
    if (k === "dir2" && p[k] === undefined) continue;
    const d = p[k];
    if (!isVec(d)) refuse(k, "[x, y, z]", d);
    if (!(Math.hypot(...(d as Vec3)) > 1e-12)) refuse(k, `a direction [x, y, z]: the ${k === "dir1" ? "first" : "second"} pattern direction must be non-zero and finite`, d);
  }
  const a1 = alignmentOf(p, "alignment"), a2 = alignmentOf(p, "alignment2"), r1 = reversedOf(p, "reversed"), r2 = reversedOf(p, "reversed2");
  const row1 = rowOf(p, 1, a1, width)!, row2 = rowOf(p, 2, a2, width) ?? { count: 1, step: 0 };
  if (row1.count * row2.count > MAX_SOLID_INSTANCES) refuse(row2.count > 1 ? "count2" : "count1", `counts of at most ${MAX_SOLID_INSTANCES} instances together: too many pattern instances`, p[row2.count > 1 ? "count2" : "count1"]);
  return { along1: rowOffsets(row1, a1, r1), along2: rowOffsets(row2, a2, r2) };
}

/** Every copy a pattern makes, the skipped ones left out, in the order of their numbers; what carries the original to
 *  each is in the coordinates of the step's component. Or what is wrong with the params. */
export function patternSlots(command: SolidPatternCommand, p: Readonly<Record<string, unknown>>, space: PatternSpace): PatternSlot[] | PatternProblem {
  try {
    const back = space.frame ? invertRigid(space.frame) : IDENTITY_MAT;
    const inward = (d: Vec3): Vec3 => {
      const v = applyDir(back, d), len = Math.hypot(...v);
      return [v[0] / len, v[1] / len, v[2] / len];
    };
    const { along1, along2 } = rows(command, p, (dir) => space.width(inward(dir)));
    let to: (a: number, b: number) => Mat34, over: (i: number) => boolean = () => false;
    if (command === "solid.pattern.path") {
      const copies = space.way ? wayCopies(p, along1.length, space.way) : ([pathKey(p), "a path", null] as PatternProblem);
      if (isProblem(copies)) return copies;
      to = (a) => (a === 0 ? IDENTITY_MAT : copies[a - 1]!.m);
      over = (i) => i > 0 && copies[i - 1]!.again;
    } else if (command === "solid.pattern.circular") {
      const own = parseRevolveAxis(p["axis"]);
      const line = space.line ?? (own?.kind === "world" ? { origin: applyPoint(back, [0, 0, 0]), dir: applyDir(back, own.axis === "X" ? [1, 0, 0] : own.axis === "Y" ? [0, 1, 0] : [0, 0, 1]) } : own?.kind === "line3" ? { origin: applyPoint(back, own.origin), dir: applyDir(back, own.dir) } : null);
      if (!line) return ["/axis", AXIS_WORDS, p["axis"]];
      // Whole turns off first: the angle in radians of a great many of them is too coarse for a rotation.
      to = (a) => (a % 360 === 0 ? IDENTITY_MAT : turnedBy(line.dir, a % 360, line.origin));
    } else {
      const d1 = inward(p["dir1"] as Vec3), d2 = isVec(p["dir2"]) ? inward(p["dir2"]) : ([0, 0, 0] as Vec3);
      to = (a, b) => translationMat([d1[0] * a + d2[0] * b, d1[1] * a + d2[1] * b, d1[2] * a + d2[2] * b]);
    }
    const skipped = new Set(skipPlaces(p["skip"], along2.length).map(placeName));
    const out: PatternSlot[] = [];
    along1.forEach((a, i) => along2.forEach((b, j) => {
      const place: PatternPlace = [i, j];
      if (i + j > 0 && !skipped.has(placeName(place))) out.push({ number: i * along2.length + j + 1, place, m: to(a, b), ...(over(i) ? { again: true as const } : {}) });
    }));
    return out;
  } catch (e) {
    if (e instanceof Refused) return e.problem;
    throw e;
  }
}

const isProblem = (x: readonly unknown[] | PatternProblem): x is PatternProblem => typeof x[0] === "string";
/** The param a pattern's path is given by. */
const pathKey = (p: Readonly<Record<string, unknown>>): string => (p["path_edges"] === undefined ? "/path" : "/path_edges");

// Skipped copies.

const SKIP_WORDS = "a list of instance numbers, such as [2, 5]: whole numbers from 2 up (instance 1 is the original and always stays)";

/** The places `skip` names in a pattern of `columns` along direction 2: a number counts along direction 2 first. */
function skipPlaces(skip: unknown, columns: number): PatternPlace[] {
  return (Array.isArray(skip) ? (skip as PatternSkip[]) : []).map((s) => (typeof s === "number" ? [Math.floor((s - 1) / columns), (s - 1) % columns] : [s[0]![1], s[0]![2]]));
}

/** `skip` with every instance number as its place, as upstream saves it, so another count keeps the copies that are left
 *  out: each once, in order. */
export function skipAsPlaces(command: SolidPatternCommand, p: Readonly<Record<string, unknown>>): PatternSkip[] | undefined {
  if (!Array.isArray(p["skip"]) || !p["skip"].length) return undefined;
  const places = new Map(skipPlaces(p["skip"], columnsOf(command, p)).map((x) => [placeName(x), x]));
  return [...places.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([i, j]) => [[0, i, j]]);
}

/** How many instances direction 2 has (1 without one, and where the params are wrong). */
function columnsOf(command: SolidPatternCommand, p: Readonly<Record<string, unknown>>): number {
  try {
    return rows(command, p, null).along2.length;
  } catch {
    return 1;
  }
}

function skipError(v: unknown): PatternProblem | null {
  if (v === undefined) return null;
  if (!Array.isArray(v) || v.length > MAX_SOLID_INSTANCES) return ["/skip", SKIP_WORDS, v];
  const whole = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0 && x < MAX_SOLID_INSTANCES;
  const bad = v.findIndex((s) => !(typeof s === "number" ? whole(s - 1) && s >= 2 : Array.isArray(s) && s.length === 1 && Array.isArray(s[0]) && s[0].length === 3 && s[0][0] === 0 && whole(s[0][1]) && whole(s[0][2]) && s[0][1] + s[0][2] > 0));
  return bad < 0 ? null : [`/skip/${bad}`, "a whole instance number from 2 up, or a saved place [[0, along direction 1, along direction 2]]", v[bad]];
}

// The checks that need no document.

export const AXIS_WORDS = "the axis to turn about: X, Y, Z, {origin, dir}, {sketch, curve} (a line), {edge: {step, role}} (a straight or circular edge), {face: {step, role}} (a round face) or a construction axis by its step id or name ({axis: id})";

/** `p` with a bare text as a ring's axis read as a construction axis's step id or name, as upstream reads it. */
export function withNamedAxis(command: string, p: Record<string, unknown>): Record<string, unknown> {
  const text = command === "solid.pattern.circular" ? p["axis"] : undefined;
  return typeof text === "string" && !["X", "Y", "Z"].includes(text) ? { ...p, axis: { axis: text } } : p;
}

/** The sketch a pattern stands on: the one its path is in, or the one a ring's axis is a line of. */
export function patternSketchId(command: string, p: Readonly<Record<string, unknown>>): string | undefined {
  return command === "solid.pattern.path" ? (typeof p["path_sketch"] === "string" ? p["path_sketch"] : undefined) : patternSketch(command, p)?.sketch;
}

/** The sketch a ring's axis is a line of. */
export function patternSketch(command: string, p: Readonly<Record<string, unknown>>): { sketch: string; curve: string } | null {
  const a = command === "solid.pattern.circular" ? parseRevolveAxis(p["axis"]) : null;
  return a?.kind === "other" ? a : null;
}

/** The picked faces a pattern copies, or null for one of bodies. */
export const patternFaces = (p: Readonly<Record<string, unknown>>): EntityRef[] | null => (p["faces"] === undefined ? null : parseFaceRefs(p["faces"]));

/** The most features one pattern copies. */
const MAX_FEATURES = 100;

/** The steps a pattern copies, or null for one of bodies or faces. */
export const patternFeatures = (p: Readonly<Record<string, unknown>>): string[] | null => (Array.isArray(p["features"]) && p["features"].every((x) => typeof x === "string") ? (p["features"] as string[]) : null);

/** Steps a pattern of features has nothing of its own to repeat for, by what the refusal calls them. */
const NO_FEATURE = /^(sketch|component|occurrence|construct|canvas|parameters|appearance|requirement|joint)\./;

/** Why a pattern cannot copy feature `name`, a step of `command` (upstream copy_refusal), or null. */
export function featureRefusal(name: string, command: string, p: Readonly<Record<string, unknown>>): string | null {
  if (command.startsWith("sketch.")) return `\`${name}\` is a sketch: pattern the feature made from it`;
  if (isSolidPattern(command)) {
    if (p["faces"] !== undefined) return `\`${name}\` is a pattern of faces, which cannot be copied again yet: pattern the same faces with the second layout`;
    return p["bodies"] === undefined ? null : `\`${name}\` is a pattern of bodies: give the bodies and its copies in \`bodies\` instead`;
  }
  if (p["operation"] === "intersect") return `\`${name}\` is an intersect, which cannot be patterned yet`;
  if (isFullRound(command, p)) return `\`${name}\` is a full round, which needs its three faces at each end: pattern the finished body, or its \`faces\`, instead`;
  return NO_FEATURE.test(command) || BODY_STEPS.has(command) || command === "solid.thread" || command === "solid.shell" || command === "solid.remove" || ((command === "solid.move" || command === "solid.mirror") && !copiesBody(command, p)) ? `\`${name}\` cannot be patterned yet` : null;
}

/** What is wrong with the features of a pattern and what goes with them. */
function featuresError(p: Readonly<Record<string, unknown>>): PatternProblem | null {
  const v = p["features"];
  if (v === undefined) return null;
  if (!Array.isArray(v) || !v.length || v.length > MAX_FEATURES || !v.every((x) => typeof x === "string" && x.trim() !== "" && x.length <= MAX_ID_CHARS)) return ["/features", `a list of 1 to ${MAX_FEATURES} features, by step id or name: the steps that made what is copied`, v];
  for (const k of ["bodies", "faces"]) if (p[k] !== undefined) return ["/features", `absent: give \`features\` or \`${k}\`, not both: make one pattern for each`, v];
  return null;
}

/** What is wrong with the faces of a pattern and what goes with them (upstream face_pattern). */
function facesError(p: Readonly<Record<string, unknown>>): PatternProblem | null {
  if (p["faces"] === undefined) return null;
  const faces = parseFaceRefs(p["faces"]);
  if (!faces || faces.length > MAX_SURFACE_REFS) return ["/faces", `a list of 1 to ${MAX_SURFACE_REFS} faces {step, role} or {step, index} of one body: the walls of a pocket, a hole or a boss`, p["faces"]];
  if (p["bodies"] !== undefined) return ["/faces", "absent: give `faces`, or `bodies`, not both: make one pattern for each", p["faces"]];
  for (const key of ["join", "body_names"]) if (p[key] !== undefined && p[key] !== false) return [`/${key}`, `absent: \`${key}\` is for copied bodies: a pattern of faces changes one body and makes none`, p[key]];
  return p["skip"] === undefined || (Array.isArray(p["skip"]) && !p["skip"].length) ? null : ["/skip", "absent: skipping instances is available for features and bodies", p["skip"]];
}

/** The most curves or edges one path has (upstream: 1…1000). */
const MAX_PATH = 1000;

/** What is wrong with the curves or the edges a pattern's path is made of. */
function pathListError(p: Readonly<Record<string, unknown>>): PatternProblem | null {
  const edges = p["path_edges"], name = (x: unknown) => typeof x === "string" && x.length > 0 && x.length <= MAX_ID_CHARS;
  if (edges !== undefined) return patternEdges(p) ? null : ["/path_edges", `a list of 1 to ${MAX_PATH} edges {step, role} or {step, index} of one body, in order, each once`, edges];
  if (!name(p["path_sketch"])) return ["/path_sketch", "the sketch the path is in, by its step id or its name", p["path_sketch"]];
  const path = p["path"];
  return Array.isArray(path) && path.length >= 1 && path.length <= MAX_PATH && path.every(name) ? null : ["/path", `a list of 1 to ${MAX_PATH} curve ids of path_sketch, in order`, path];
}

/** The edges a pattern's path runs along, or null where it is a sketch's or the list is wrong. */
export function patternEdges(p: Readonly<Record<string, unknown>>): EntityRef[] | null {
  const list = p["path_edges"];
  return Array.isArray(list) && list.length >= 1 && list.length <= MAX_PATH && list.every(isEdgeRef) && new Set(list.map((r) => `${r.step} ${r.role ?? r.index}`)).size === list.length ? (list as EntityRef[]) : null;
}

/** What is wrong with a pattern's params (what it copies apart) by the checks that need no document. Expressions have been
 *  read by then (exprFields.ts). */
export function solidPatternError(command: SolidPatternCommand, p: Readonly<Record<string, unknown>>): PatternProblem | null {
  const objects = featuresError(p) ?? facesError(p);
  if (objects) return objects;
  if (p["join"] !== undefined && typeof p["join"] !== "boolean") return ["/join", "true or false", p["join"]];
  if (command === "solid.pattern.circular") {
    const a = parseRevolveAxis(p["axis"]);
    if (!a || a.kind === "line" || a.kind === "sketch") return ["/axis", AXIS_WORDS, p["axis"]];
    if (a.kind === "line3" && ![...a.origin, ...a.dir].every((x) => Math.abs(x) < 1e9)) return ["/axis", "an axis whose origin is within 1e9 mm", p["axis"]];
  }
  if (command === "solid.pattern.path") {
    const wrong = pathPatternError(p) ?? pathListError(p);
    if (wrong) return wrong;
  }
  const skip = skipError(p["skip"]);
  if (skip) return skip;
  try {
    rows(command, p, null);
    return null;
  } catch (e) {
    if (e instanceof Refused) return e.problem;
    throw e;
  }
}

// What a pattern recorded when it landed.

/** What an entry of a pattern records (cadops.ts patternDecision): the makers of the bodies it copies; their numbers in the
 *  copies' makers, or those of the features (which its params name by step id), where they are not 1, 2, 3… (`numbers`: one
 *  taken out of the list leaves the others theirs); and where the step's component stood in the world, when not at the
 *  origin (`frame`). A pattern that names its copies records the grid the names are for (`grid`). */
export interface PatternDecision {
  bodies?: string[];
  numbers?: number[];
  /** The highest number given so far, where its body has left the list: no other body takes it. */
  last?: number;
  frame?: Mat34;
  /** How many instances it had along each direction when `body_names` were given: a parameter may change that later, and
   *  each name stays with its copy. */
  grid?: PatternGrid;
}

/** The instances of a pattern along direction 1 and along direction 2 (1 for a ring or a single row). */
export type PatternGrid = readonly [number, number];

/** The number of each body a pattern copies in its copies' makers. */
export function sourceNumbers(decided: Readonly<Record<string, unknown>> | undefined, count: number): number[] {
  const s = decided?.["numbers"];
  return Array.isArray(s) && s.length === count && s.every((x) => Number.isInteger(x) && x >= 1) && new Set(s).size === count ? (s as number[]) : Array.from({ length: count }, (_, i) => i + 1);
}

/** The body (its maker) that the copy `maker` of a pattern step is of, or undefined for no copy of that step. */
export function patternSource(step: { readonly stepId: string; readonly params: Readonly<Record<string, unknown>>; readonly decided?: Readonly<Record<string, unknown>> }, maker: string): string | undefined {
  // The body a feature made is known by the feature's step.
  const [id, place, source] = maker.split(PLACE_MARK), bodies = patternFeatures(step.params) ?? step.decided?.["bodies"];
  if (id !== step.stepId || place === undefined || !Array.isArray(bodies)) return undefined;
  const found: unknown = bodies[sourceNumbers(step.decided, bodies.length).indexOf(source === undefined ? 1 : Number(source))];
  return typeof found === "string" ? found : undefined;
}

/** How many instances a pattern has along each direction (one and one where its params are wrong: the step fails on them). */
export function patternGrid(command: SolidPatternCommand, p: Readonly<Record<string, unknown>>): PatternGrid {
  try {
    const { along1, along2 } = rows(command, p, null);
    return [along1.length, along2.length];
  } catch {
    return [1, 1];
  }
}

/** The grid a pattern's `body_names` were given for, as it recorded it; `now` where it recorded none. */
const namedGrid = (decided: Readonly<Record<string, unknown>> | undefined, now: PatternGrid): PatternGrid => {
  const g = decided?.["grid"];
  return Array.isArray(g) && g.length === 2 && g.every((x) => Number.isInteger(x) && x >= 1) && g[0] * g[1] <= MAX_SOLID_INSTANCES ? (g as unknown as PatternGrid) : now;
};

/** How many copies of each source a grid has, and where each is among them, the skipped ones counted (`body_names` lists
 *  the copies body by body in this order): -1 for a place the grid does not have. */
export function patternIndex([n, columns]: PatternGrid): { readonly count: number; readonly at: (place: PatternPlace) => number; readonly place: (index: number) => PatternPlace } {
  return { count: n * columns - 1, at: ([i, j]) => (i < n && j < columns ? i * columns + j - 1 : -1), place: (k) => [Math.floor((k + 1) / columns), (k + 1) % columns] };
}

/** A pattern step as its `body_names` are read: with the grid it recorded for them. */
type PatternNamed = { readonly params: Readonly<Record<string, unknown>>; readonly decided?: Readonly<Record<string, unknown>> };

/** Whether the names of a pattern step are recorded anew when its params become `now`: other names, other bodies or
 *  features, or another number of copies. */
export function renamesCopies(command: SolidPatternCommand, was: PatternNamed, now: Readonly<Record<string, unknown>>): boolean {
  if (was.params["body_names"] === undefined && now["body_names"] === undefined) return false;
  const read = (p: Readonly<Record<string, unknown>>) => JSON.stringify([p["body_names"] ?? [], copiedList(p), patternGrid(command, p)]);
  return read(was.params) !== read(now);
}

/** What a pattern's copies are named by: its bodies, or its features. */
const copiedList = (p: Readonly<Record<string, unknown>>): unknown[] => [p["bodies"], p["features"]].find(Array.isArray) ?? [];

/** What is wrong with `body_names`: one name for each copy at most, "" for the name it gets by itself. `anyCount`: the names
 *  of a step that landed, which another value of a parameter may leave with fewer copies than names (namesByPlace). */
export function patternNamesError(command: SolidPatternCommand, p: Readonly<Record<string, unknown>>, anyCount = false): PatternProblem | null {
  const names = p["body_names"];
  if (names === undefined) return null;
  const most = (anyCount ? MAX_SOLID_INSTANCES : patternIndex(patternGrid(command, p)).count) * copiedList(p).length;
  if (!Array.isArray(names) || names.length > most || !names.every((n) => typeof n === "string" && n.length <= MAX_ID_CHARS)) return ["/body_names", `a list of at most ${most} names, one for each copy ("" for the name it gets by itself${p["features"] === undefined ? "" : ", or for a feature that makes no body"})`, names];
  const again = names.findIndex((n, i) => n.trim() !== "" && names.indexOf(n) < i);
  return again < 0 ? null : [`/body_names/${again}`, "a name no other copy has", names[again]];
}

/** The names the step `was` gives its copies, in the order `now` lists them: each copy by its body and its place in the
 *  grid the names were given for. A copy `now` does not have loses its name. */
export function namesByPlace(command: SolidPatternCommand, was: PatternNamed, now: Readonly<Record<string, unknown>>): string[] {
  const grid = patternGrid(command, now), names = Array.isArray(was.params["body_names"]) ? (was.params["body_names"] as string[]) : [];
  const from = patternIndex(namedGrid(was.decided, patternGrid(command, was.params))), to = patternIndex(grid);
  const bodies = copiedList(was.params), left = copiedList(now);
  const out: string[] = Array.from({ length: left.length * to.count }, () => "");
  names.forEach((n, i) => {
    const body = left.indexOf(bodies[Math.floor(i / from.count)]), k = to.at(from.place(i % from.count));
    if (n && body >= 0 && k >= 0) out[body * to.count + k] = n;
  });
  while (out.length && !out.at(-1)) out.pop();
  return out;
}

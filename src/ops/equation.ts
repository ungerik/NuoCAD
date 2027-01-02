// Equation curves: the points of a sketch curve worked out from formulas over the design's parameters. Ported from
// solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): crates/doc/src/sketch_equation.rs.
//
// The formulas are worked out at evenly spaced values of the curve's variable, and a fit point spline goes through those
// points: as many as keep it within the tolerance of the formulas. How near it stays is measured at up to 4,000 places
// between them, spread so that a wave in step with the points is not passed over; upstream also bounds the formulas over
// whole stretches, so a bump narrower than about a thousandth of the curve can be missed here.

import type { Vec2, Vec3 } from "../kernel/types.js";
import { fitBeziersMode, MAX_SPLINE_POINTS, type Cubic } from "../sketch/curves.js";
import { MODEL_RANGE_MM } from "../sketch/model.js";
import { bezierDistance, bezierDistance3, FIT_TOLERANCE } from "../sketch/toleranceFit.js";
import { fitBeziers } from "../sketch/wireGeom.js";
import { describe as describeValue, evaluate, evaluateAs, kindOf, references, renameReferences, valueOfKind, type Lookup, type Value } from "./expr.js";

/** Longest formula an equation curve takes, in characters. */
export const MAX_FORMULA = 1024;
export const COORDINATES = ["cartesian", "cylindrical", "spherical"] as const;
export type Coordinates = (typeof COORDINATES)[number];
/** The widest range of the variable, the points a fit starts from, and how often it raises them before it gives up. */
const MAX_RANGE = 1e6;
const FIRST_COUNT = 9;
const MAX_ROUNDS = 12;
/** The most places the spline is compared with the formulas at. */
const MAX_PLACES = 4000;
/** How far beside a place where a formula has no value it is asked instead, as a share of the stretch between two points. */
const BESIDE = 1e-6;

/** A formula with the values of the parameters it reads, so that it can be worked out away from the design. */
export interface BoundFormula {
  readonly formula: string;
  readonly values: Readonly<Record<string, Value>>;
}

/** The formula fields of a sketch.equation_curve step, each with the variable it has (null: none, a range's end). */
export function formulaFields(p: Readonly<Record<string, unknown>>): { key: string; variable: string | null }[] {
  const variable = p["explicit"] === true ? "x" : "t";
  return [...["x", "y", "z"].map((key) => ({ key, variable })), { key: "start", variable: null }, { key: "end", variable: null }];
}

/** The parameters a formula reads: every name in it but its variable. */
export const formulaReads = (formula: string, variable: string | null): string[] => references(formula).filter((n) => n !== variable);

/** The formula with the values its parameters have now, or why it cannot be read. */
export function bindFormula(formula: string, variable: string | null, lookup: Lookup): { ok: true; value: BoundFormula } | { ok: false; error: string } {
  const values: Record<string, Value> = {};
  for (const name of [...new Set(formulaReads(formula, variable))].sort()) {
    const v = lookup(name);
    if ("error" in v) return { ok: false, error: v.error };
    values[name] = v;
  }
  return { ok: true, value: { formula, values } };
}

/** `rename` on a formula's text, its own variable left alone. */
export function renameFormula(text: string, variable: string | null, rename: (text: string) => string): string {
  if (variable === null) return rename(text);
  const aside = "curve_variable_kept_aside";
  return renameReferences(rename(renameReferences(text, (n) => (n === variable ? aside : null))), (n) => (n === aside ? variable : null));
}

/** An equation curve as a step gives it, its expressions bound to the parameters' values. */
export interface Equation {
  readonly x?: number | BoundFormula;
  readonly y: number | BoundFormula;
  readonly z?: number | BoundFormula;
  readonly start: number | BoundFormula;
  readonly end: number | BoundFormula;
  readonly coordinates: Coordinates;
  readonly tolerance: number;
  readonly unit: "number" | "range";
}

/** The curve's points in order (a closed one's last is its first again) and how far its spline strays from the formulas. */
export interface EquationFit {
  readonly points: Vec3[];
  readonly closed: boolean;
  readonly deviation: number;
}

/** What each coordinate's formula gives, in order, and which of them are angles. */
const NAMES: Readonly<Record<Coordinates, readonly [string, string, string]>> = { cartesian: ["x", "y", "z"], cylindrical: ["rho", "phi", "z"], spherical: ["r", "theta", "phi"] };
const ANGLES: Readonly<Record<Coordinates, readonly [boolean, boolean, boolean]>> = { cartesian: [false, false, false], cylindrical: [false, true, false], spherical: [false, true, true] };
const radians = (d: number) => (d * Math.PI) / 180;
/** A number short enough for a message. */
const short = (v: number) => String(Number(v.toFixed(6)));

/** The equation of a step's params, with every key's rule checked. */
export function equationOf(p: Readonly<Record<string, unknown>>): Equation {
  const given = (key: string) => p[key] as number | BoundFormula | undefined;
  const coordinates = (p["coordinates"] as Coordinates | undefined) ?? "cartesian", x = given("x"), z = given("z");
  const range = (key: string) => {
    const v = given(key);
    if (v === undefined) throw new RangeError(`${key} is missing: where the variable's range ${key === "start" ? "starts" : "ends"}`);
    return v;
  };
  if (p["y"] === undefined) throw new RangeError("y is missing: the second formula");
  return { ...(x !== undefined ? { x } : {}), y: given("y")!, ...(z !== undefined ? { z } : {}), start: range("start"), end: range("end"), coordinates, tolerance: typeof p["tolerance"] === "number" ? p["tolerance"] : FIT_TOLERANCE.default, unit: p["variable_unit"] === "range" ? "range" : "number" };
}

const refuse = (why: string): never => {
  throw new RangeError(why);
};

/** One end of the range as a number: a length in mm, an angle in radians. */
function rangeEnd(f: number | BoundFormula, name: string): { at: number; kind: "length" | "angle" | "unitless" } {
  if (typeof f === "number") return { at: f, kind: "unitless" };
  const r = evaluate(f.formula, (n) => f.values[n] ?? { error: `unknown parameter \`${n}\`` });
  if (!r.ok) return refuse(`${name}: ${r.error}`);
  const kind = kindOf(r.value);
  if (kind !== "length" && kind !== "angle" && kind !== "unitless") return refuse(`${name}: expected a number, an angle or a length, got ${describeValue(r.value)}`);
  return { at: kind === "angle" ? radians(r.value.value) : r.value.value, kind };
}

function rangeOf(eq: Equation): [number, number] {
  const a = rangeEnd(eq.start, "start"), b = rangeEnd(eq.end, "end");
  const kinds = [a.kind, b.kind];
  if (eq.unit === "range" && !(kinds.includes("length") && kinds.every((k) => k === "length" || k === "unitless"))) refuse("with the variable in its range's unit, start and end must both be lengths, or one a length and the other a plain number");
  if (Math.abs(b.at - a.at) <= 1e-12 * Math.max(Math.abs(a.at), Math.abs(b.at), 1)) refuse("the start and the end of the range must differ");
  if (Math.abs(b.at - a.at) > MAX_RANGE) refuse(`the range is wider than ${MAX_RANGE}`);
  return [a.at, b.at];
}

/** `v` to the nearest picometre (1e-9 mm). The points are recorded, and Math.sin, Math.exp and the like differ in
 *  the last digit between JavaScript engines and processors: rounded, they come out the same on all of them. */
const settled = (v: number): number => Math.round(v * 1e9) / 1e9 + 0;

/** The curve's point where its variable is `at`, in mm. */
function pointAt(eq: Equation, at: number): Vec3 {
  const variable = eq.x === undefined ? "x" : "t", value: Value = eq.unit === "range" ? valueOfKind("length", at) : valueOfKind("unitless", at);
  const one = (f: number | BoundFormula, i: 0 | 1 | 2): number => {
    const angle = ANGLES[eq.coordinates][i], name = NAMES[eq.coordinates][i];
    const r = typeof f === "number" ? ({ ok: true, value: f } as const) : evaluateAs(f.formula, angle ? "angle" : "length", (n) => (n === variable ? value : (f.values[n] ?? { error: `unknown parameter \`${n}\`` })));
    if (!r.ok) return refuse(`at ${variable} = ${short(at)}: ${name}: ${r.error}`);
    if (!(Number.isFinite(r.value) && Math.abs(r.value) < MODEL_RANGE_MM)) return refuse(`at ${variable} = ${short(at)}: ${name}: the curve goes out of range`);
    return angle ? radians(r.value) : r.value;
  };
  const a = eq.x === undefined ? at : one(eq.x, 0), b = one(eq.y, 1), c = eq.z === undefined ? 0 : one(eq.z, 2);
  if (Math.abs(a) >= MODEL_RANGE_MM) refuse(`at x = ${short(at)}: the curve goes out of range`);
  if (eq.coordinates === "cylindrical") return [settled(a * Math.cos(b)), settled(a * Math.sin(b)), settled(c)];
  // How high, and how far from the z axis; then where about it.
  if (eq.coordinates === "spherical") return [settled(a * Math.sin(b) * Math.cos(c)), settled(a * Math.sin(b) * Math.sin(c)), settled(a * Math.cos(b))];
  return [settled(a), settled(b), settled(c)];
}

const apart = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

/** The larger side of the points' box. */
function extent(points: readonly Vec3[]): number {
  return Math.max(...([0, 1, 2] as const).map((i) => points.reduce((m, p) => Math.max(m, p[i]), -Infinity) - points.reduce((m, p) => Math.min(m, p[i]), Infinity)));
}

/** The distance from a point of the formulas to piece `i` of the spline through `points`. */
function splineOf(points: readonly Vec3[], spatial: boolean, closed: boolean): (i: number, q: Vec3) => number {
  if (!spatial) {
    const pieces: Cubic[] = fitBeziersMode(points.map((p): Vec2 => [p[0], p[1]]), closed);
    return (i, q) => bezierDistance(pieces[i]!, [q[0], q[1]]);
  }
  // Two points: a straight curve, its one piece the line between them.
  const pieces = points.length === 2 ? [[points[0]!, points[0]!, points[1]!, points[1]!]] : fitBeziers(points);
  if (!pieces) return refuse("the 3D curve's spline is not finite");
  return (i, q) => bezierDistance3(pieces[i] as [Vec3, Vec3, Vec3, Vec3], q);
}

/** The curve through `count` evenly spaced values of the variable. `closed`: whether it closes, or absent to see whether it
 *  ends where it starts. `places`: how many places its spline is compared with the formulas at. */
export function sampleEquation(eq: Equation, count: number, closed?: boolean, places = 0): EquationFit {
  const [a, b] = rangeOf(eq), points = Array.from({ length: count }, (_, i) => pointAt(eq, a + (b - a) * (i / (count - 1))));
  const size = extent(points), closes = count >= 4 && (closed ?? apart(points[0]!, points[count - 1]!) <= 1e-7 * Math.max(size, 1));
  if (size <= 1e-9) refuse("the formulas give the same point all along the range");
  if (closes) points[count - 1] = points[0]!;
  for (let i = 1; i < count; i++) if (apart(points[i - 1]!, points[i]!) <= 1e-9 * Math.max(size, 1)) refuse("the curve stands still between two of its points: narrow the range");
  const spans = count - 1, step = (b - a) / spans;
  let deviation = 0;
  if (places > 0) {
    const distance = splineOf(points, eq.z !== undefined, closes), each = Math.min(200, Math.max(5, Math.floor(places / spans)));
    const at = (i: number, k: number): Vec3 => {
      try {
        return pointAt(eq, a + step * (i + k));
      } catch (undefined_) {
        // No value at one place alone (`sin(x rad) / x` at 0): the nearer side that has one.
        for (const s of [BESIDE, -BESIDE]) {
          try {
            return pointAt(eq, a + step * (i + k + s));
          } catch {
            // The other side, or the refusal of the place itself.
          }
        }
        throw undefined_;
      }
    };
    for (let i = 0; i < spans; i++) {
      // Evenly spread places that fall elsewhere in each span.
      for (let k = 0; k < each; k++) deviation = Math.max(deviation, distance(i, at(i, ((k + 1) * 0.6180339887498949 + i * 0.41421356237309515) % 1)));
      if (deviation > eq.tolerance) break;
    }
  }
  return { points, closed: closes, deviation };
}

/** Curves placed again lately, by what they were made of: a replay asks for the same one every time. */
const placedAgain = new Map<string, EquationFit>();
const MAX_PLACED = 64;

/** The curve of a step made with `count` points (a closed one's last is its first), with the parameters as they are now. It
 *  closes only where it still ends where it starts; one that was open stays open. `each`: how many stretches lie between two
 *  of the recorded points, more than one where those no longer keep its spline within the tolerance (upstream keeps a plane
 *  curve's points whatever they miss), always a multiple of `parts`, the stretches whose points a step names. Refused where
 *  no number of them does. */
export function placeEquationAgain(eq: Equation, count: number, closed: boolean, parts = 1): EquationFit & { readonly each: number } {
  const key = JSON.stringify([eq, count, closed]), at = (each: number): EquationFit => {
    const k = `${each} ${key}`, known = placedAgain.get(k), fit = known ?? sampleEquation(eq, (count - 1) * each + 1, closed ? undefined : false, MAX_PLACES);
    placedAgain.delete(k);
    placedAgain.set(k, fit);
    if (placedAgain.size > MAX_PLACED) placedAgain.delete(placedAgain.keys().next().value!);
    return fit;
  };
  let strays = Infinity;
  // Twice as many each time, and at last as many as a spline may have.
  const most = Math.floor((MAX_SPLINE_POINTS - 1) / (count - 1) / parts);
  for (let k = 1; k <= most; k = k < most ? Math.min(2 * k, most) : most + 1) {
    const fit = at(k * parts);
    if (fit.deviation <= eq.tolerance) return { ...fit, each: k * parts };
    strays = fit.deviation;
  }
  if (strays === Infinity) return refuse("steps name more points between its own than a spline may have: amend the step, which fits its points anew");
  return refuse(`with the parameters as they are, the curve strays ${short(strays)} mm from its formulas, more than its tolerance of ${short(eq.tolerance)} mm: amend the step, which fits its points anew, or raise the tolerance`);
}

/** The 3D curve of a step made with `count` points, with the parameters as they are now: the same number while they keep its
 *  spline within the tolerance, or while one of them is named by its place (`held`); else fitted anew (upstream
 *  apply_equation_values). */
export function placeEquationAgain3(eq: Equation, count: number, held: boolean): Vec3[] {
  const key = JSON.stringify([eq, count, held]), known = placedAgain.get(key);
  let fit = known ?? sampleEquation(eq, count, undefined, held ? 0 : MAX_PLACES);
  if (fit.deviation > eq.tolerance) fit = fitEquation(eq);
  placedAgain.delete(key);
  placedAgain.set(key, fit);
  if (placedAgain.size > MAX_PLACED) placedAgain.delete(placedAgain.keys().next().value!);
  return fit.points;
}

/** The curve through as few points as keep its spline within the tolerance of the formulas. */
export function fitEquation(eq: Equation): EquationFit {
  let count = FIRST_COUNT;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const fit = sampleEquation(eq, count, undefined, MAX_PLACES);
    if (fit.deviation <= eq.tolerance) return fit;
    if (count >= MAX_SPLINE_POINTS) refuse(`even ${MAX_SPLINE_POINTS} points stray ${short(fit.deviation)} mm from the formulas, more than the tolerance of ${short(eq.tolerance)} mm: raise the tolerance or narrow the range`);
    // A cubic fit's error falls with the fourth power of the spacing: a little past what that asks for.
    const next = Math.ceil(count * Math.max((fit.deviation / eq.tolerance) ** 0.25 * 1.2, 1.5));
    count = Math.min(MAX_SPLINE_POINTS, Number.isFinite(next) ? next : MAX_SPLINE_POINTS);
  }
  return refuse("the equation curve's points could not be fitted");
}

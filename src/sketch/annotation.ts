// What a dimension says beside its value (upstream crates/sketch/src/tolerance.rs, RFC 0025): a tolerance or an ISO 286 fit,
// whether it is auxiliary or exact, and how many features it counts. It drives nothing: the sketch solves the same.

/** Deviations from the value (`plus` above, `minus` below), absolute limits, or an ISO fit code; in mm, or radians for an
 *  angle. */
export type DimensionTolerance = { readonly plus: number; readonly minus: number } | { readonly upper: number; readonly lower: number } | { readonly fit: string };

/** A normal dimension, an auxiliary (reference) one shown in parentheses, or an exact (theoretically exact) one shown in
 *  brackets, as a box reads in text. */
export const DIMENSION_ROLES = ["normal", "auxiliary", "exact"] as const;
export type DimensionRole = (typeof DIMENSION_ROLES)[number];

/** What a dimension carries beside its value; a key it has not is absent. */
export interface Annotation {
  readonly tolerance?: DimensionTolerance;
  readonly role?: Exclude<DimensionRole, "normal">;
  readonly count?: number;
}

/** The largest deviation and limit (mm or radians), and the most features one dimension counts. */
const MAX_DEVIATION = 1e6;
const MAX_LIMIT = 1e9;
export const MAX_FEATURE_COUNT = 10_000;

const FIT = /^(?:A|B|C|CD|D|E|EF|F|FG|G|H|J|JS|K|M|N|P|R|S|T|U|V|X|Y|Z|ZA|ZB|ZC)(?:01|0|[1-9]|1[0-8])$/;

/** Whether `code` is an ISO 286 fit code: a permitted letter code in one case, and grade 01, 0 or 1 to 18. */
export function isFitCode(code: string): boolean {
  const letters = code.slice(0, 4).replace(/\d+$/, "");
  return code.length <= 4 && (letters === letters.toUpperCase() || letters === letters.toLowerCase()) && FIT.test(code.toUpperCase());
}

/** What is wrong with an annotation of a dimension (`angle`: one that measures an angle): the key and the reason, or null
 *  (upstream check_annotation). */
export function annotationProblem(a: Annotation, angle: boolean): { key: "tolerance" | "count"; why: string } | null {
  const t = a.tolerance;
  if (t) {
    const bad = (why: string) => ({ key: "tolerance" as const, why });
    if (a.role) return bad("an auxiliary or exact dimension takes no tolerance");
    if ("fit" in t) {
      if (angle) return bad("an angle dimension cannot have an ISO fit code");
      if (!isFitCode(t.fit)) return bad("fit class must have a permitted all-upper-case or all-lower-case letter code and grade 01, 0 or 1–18");
    } else if ("upper" in t) {
      if (![t.upper, t.lower].every((v) => Number.isFinite(v) && Math.abs(v) <= MAX_LIMIT)) return bad(`tolerance limits must be at most ${MAX_LIMIT} in magnitude`);
      if (t.upper <= t.lower) return bad("upper limit must be greater than lower limit");
    } else {
      if (![t.plus, t.minus].every((v) => Number.isFinite(v) && Math.abs(v) <= MAX_DEVIATION)) return bad(`a deviation must be at most ${MAX_DEVIATION} in magnitude`);
      if (t.plus <= -t.minus) return bad("upper deviation (+plus) must be greater than lower deviation (-minus); for symmetric ±d use {plus: d, minus: d}");
    }
  }
  if (a.count !== undefined && !(Number.isInteger(a.count) && a.count >= 2 && a.count <= MAX_FEATURE_COUNT)) return { key: "count", why: `a dimension counts 2 to ${MAX_FEATURE_COUNT} features` };
  return null;
}

/** A tolerance with every size turned by `f` (mm or radians to what is shown, or back); a fit stays. */
export function scaledTolerance(t: DimensionTolerance, f: (v: number) => number): DimensionTolerance {
  return "fit" in t ? { fit: t.fit } : "upper" in t ? { upper: f(t.upper), lower: f(t.lower) } : { plus: f(t.plus), minus: f(t.minus) };
}

/** The annotation as a read shows it: mm or degrees, and a key only where the dimension carries something. */
export function annotationRow(a: Annotation, angle: boolean): { tolerance?: DimensionTolerance; role?: "auxiliary" | "exact"; count?: number } {
  return {
    ...(a.tolerance ? { tolerance: angle ? scaledTolerance(a.tolerance, (v) => (v * 180) / Math.PI) : a.tolerance } : {}),
    ...(a.role ? { role: a.role } : {}),
    ...(a.count !== undefined ? { count: a.count } : {}),
  };
}

/** What follows a dimension's value (upstream DimensionTolerance::suffix): ` ±0.05`, ` +0.1/−0.05`, ` (20.1/19.9)`, ` H7`.
 *  `shown` turns a stored size into the shown one; at most four decimals. */
export function toleranceSuffix(t: DimensionTolerance, shown: (v: number) => number = (v) => v): string {
  const n = (v: number) => {
    const r = Math.round(shown(v) * 1e4) / 1e4;
    return r < 0 ? `−${-r}` : `${r === 0 ? 0 : r}`;
  };
  if ("fit" in t) return ` ${t.fit}`;
  if ("upper" in t) return ` (${n(t.upper)}/${n(t.lower)})`;
  if (t.plus === t.minus) return ` ±${n(t.plus)}`;
  const signed = (v: number) => (n(Math.abs(v)) === "0" ? "0" : `${v < 0 ? "−" : "+"}${n(Math.abs(v))}`);
  return ` ${signed(t.plus)}/${signed(-t.minus)}`;
}

/** A dimension's text with its annotation: `4× 20 mm ±0.05`, `(20 mm)`, `[20 mm]`. */
export function annotated(text: string, a: Annotation, shown?: (v: number) => number): string {
  const value = a.role === "auxiliary" ? `(${text})` : a.role === "exact" ? `[${text}]` : text;
  return `${a.count !== undefined ? `${a.count}× ` : ""}${value}${a.tolerance ? toleranceSuffix(a.tolerance, shown) : ""}`;
}

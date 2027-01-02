// A sketch of a solidcraft document as NuoCAD draws it (docs/plans/2026-12-28-solidcraft-files.md): its points, curves and
// geometric constraints for sketch.insert_geometry, and each dimension for a sketch.dimension of its own. Upstream's
// curves and constraints name points and curves by their place in the lists (crates/sketch/src/model.rs at 0b976da3);
// here they are named by id, as NuoCAD's are. A pure translation: ./convert.ts runs the commands.

import type { InsertedConstraint, InsertedCurve } from "../sketch/insertGeometry.js";
import type { Vec2 } from "../kernel/types.js";
import { isObject, objects, text, type Json } from "./file.js";
import { isSet } from "./reads.js";

export interface SketchDimension {
  /** The sketch.dimension params without its value. */
  readonly params: Readonly<Record<string, unknown>>;
  /** What drives it: a parameter's name, whose expression the caller finds, else the value it holds (mm or degrees). */
  readonly param?: string;
  readonly value: number;
  readonly driven: boolean;
  /** The value may be negative (a line's angle); any other is a size, and its sign only turned a side over upstream. */
  readonly signed: boolean;
  readonly label: string;
}

interface DrawnPoint {
  readonly id: string;
  readonly at: Vec2;
  /** Held in place by itself, without a constraint. */
  readonly fixed?: true;
}

export interface DrawnSketch {
  /** Every point but the origin and every curve, those that belong to a link apart. */
  readonly points: readonly DrawnPoint[];
  readonly curves: readonly (InsertedCurve & { readonly id: string })[];
  readonly constraints: readonly InsertedConstraint[];
  readonly dimensions: readonly SketchDimension[];
  readonly links: readonly SketchSource[];
  /** What could not be taken over, in a reader's words. */
  readonly notes: readonly string[];
}

/** Geometry the sketch takes from the model, another sketch or its own axes, as upstream drew it when it was saved. */
export interface SketchSource {
  readonly id: string;
  readonly kind: string;
  readonly source: Json;
  readonly name?: string;
  /** Made by itself from the face the sketch lies on, there to draw against. */
  readonly outline: boolean;
  readonly points: readonly { id: string; at: Vec2 }[];
  readonly curves: readonly (InsertedCurve & { readonly id: string })[];
}

/** What a sketch holds that draws curves of its own again when something changes. */
const FOLLOWS: Readonly<Record<string, string>> = { patterns: "sketch pattern", offsets: "sketch offset", freeform_offsets: "free-form offset", freeform_chain_offsets: "free-form offset", equations: "equation curve" };
/** What of a sketch is taken over, or is only solidcraft's own bookkeeping. */
const TAKEN = new Set(["points", "curves", "constraints", "links", "wires", "plane_translation", "counters", "next_id", "view", "wires_joined", "frame"]);

const DEG = 180 / Math.PI;
/** How many points a curve NuoCAD has no form for is followed through. */
const FOLLOW_POINTS = 25;

const vec2 = (v: unknown): Vec2 | null => (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? [v[0] as number, v[1] as number] : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** A curve's points at even steps of its parameter: a conic arc (a rational quadratic over its ends and apex) or a
 *  B-spline with knots and weights of its own (de Boor, on homogeneous coordinates). */
function conicPoints(a: Vec2, apex: Vec2, b: Vec2, rho: number): Vec2[] {
  const w = rho / (1 - rho);
  return Array.from({ length: FOLLOW_POINTS }, (_, i) => {
    const t = i / (FOLLOW_POINTS - 1), p = (1 - t) ** 2, q = 2 * w * t * (1 - t), r = t * t, n = p + q + r;
    return [(p * a[0] + q * apex[0] + r * b[0]) / n, (p * a[1] + q * apex[1] + r * b[1]) / n];
  });
}

function nurbsPoints(ctrl: readonly Vec2[], degree: number, knots: readonly number[], weights: readonly number[]): Vec2[] {
  const lo = knots[degree]!, hi = knots[ctrl.length]!;
  const count = Math.min(200, Math.max(FOLLOW_POINTS, 4 * ctrl.length));
  return Array.from({ length: count }, (_, i) => {
    const t = lo + ((hi - lo) * i) / (count - 1);
    let k = degree;
    while (k < ctrl.length - 1 && t >= knots[k + 1]!) k++;
    const d = Array.from({ length: degree + 1 }, (_, j) => {
      const c = ctrl[k - degree + j]!, w = weights[k - degree + j]!;
      return [c[0] * w, c[1] * w, w];
    });
    for (let r = 1; r <= degree; r++) {
      for (let j = degree; j >= r; j--) {
        const from = knots[k - degree + j]!, to = knots[k + 1 + j - r]!, f = to > from ? (t - from) / (to - from) : 0;
        d[j] = d[j]!.map((x, n) => (1 - f) * d[j - 1]![n]! + f * x);
      }
    }
    const [x, y, w] = d[degree]!;
    return [x! / w!, y! / w!];
  });
}

/** Whether the knots are those NuoCAD gives a control point spline: clamped at both ends and even between, all weights
 *  equal. */
function isUniform(n: number, degree: number, knots: readonly number[], weights: readonly number[]): boolean {
  const spans = n - degree, lo = knots[0]!, hi = knots[knots.length - 1]!;
  return weights.every((w) => Math.abs(w - weights[0]!) < 1e-9 * Math.abs(weights[0]!)) && knots.every((k, i) => Math.abs((k - lo) / (hi - lo) - Math.min(1, Math.max(0, (i - degree) / spans))) < 1e-9);
}

export function drawnSketch(sketch: Json): DrawnSketch {
  const notes: string[] = [];
  const rawPoints = objects(sketch["points"]), rawCurves = objects(sketch["curves"]);
  const pointId = (i: unknown): string | null => (typeof i === "number" ? (i === 0 ? "origin" : (text(rawPoints[i]?.["id"]) ?? null)) : null);
  const curveId = (i: unknown): string | null => (typeof i === "number" ? (text(rawCurves[i]?.["id"]) ?? null) : null);
  const at = (i: unknown): Vec2 | null => (typeof i === "number" ? vec2(rawPoints[i]?.["pos"]) : null);

  const points: DrawnPoint[] = [], curves: (InsertedCurve & { id: string })[] = [];
  const linked = new Map<string, { points: DrawnPoint[]; curves: (InsertedCurve & { id: string })[] }>();
  const placeOf = (link: unknown) => {
    const id = text(link);
    if (id === undefined) return { points, curves };
    let into = linked.get(id);
    if (!into) linked.set(id, (into = { points: [], curves: [] }));
    return into;
  };
  let bound = 0;
  rawPoints.forEach((q, i) => {
    const id = pointId(i), pos = vec2(q["pos"]);
    if (i === 0 || id === null || !pos) return;
    if (Array.isArray(q["exprs"]) && q["exprs"].some((e) => e !== null)) bound++;
    placeOf(q["link"]).points.push({ id, at: pos, ...(q["fixed"] === true && text(q["link"]) === undefined ? { fixed: true as const } : {}) });
  });
  if (bound) notes.push(`${bound} point${bound === 1 ? "" : "s"} placed by expressions: kept where they were, no longer following the parameters`);

  const missing = new Set<string>();
  /** Curves that are no more in the form constraints on them held (a conic, a spline with its own knots). */
  const reshaped = new Set<string>();
  rawCurves.forEach((c, i) => {
    const id = curveId(i), into = placeOf(c["link"]);
    if (id === null) return;
    const construction = c["construction"] === true ? { construction: true } : {};
    const p = (k: string) => pointId(c[k]);
    /** The curve as a spline through `through`, its first and last points the curve's own. */
    const follow = (through: readonly Vec2[], start: string, end: string) => {
      const inner = through.slice(1, -1).map((q, j) => ({ id: `${id}.f${j + 1}`, at: q }));
      into.points.push(...inner);
      into.curves.push({ id, type: "spline", points: [start, ...inner.map((q) => q.id), end], ...construction });
      reshaped.add(id);
    };
    switch (c["type"]) {
      case "line": {
        const start = p("a"), end = p("b");
        if (start === null || end === null || start === end) break;
        const kind = c["infinite"] === true ? "infinite" : c["centerline"] === true ? "centerline" : undefined;
        into.curves.push({ id, type: "line", start, end, ...construction, ...(kind ? { construction: true, line_type: kind } : {}) });
        return;
      }
      case "circle": {
        const center = p("c"), radius = num(c["r"]);
        if (center === null || radius === null) break;
        into.curves.push({ id, type: "circle", center, radius, ...construction });
        return;
      }
      case "arc": {
        const center = p("c"), start = p("a"), end = p("b");
        if (center === null || start === null || end === null) break;
        into.curves.push({ id, type: "arc", center, start, end, ...(c["reversed"] === true ? { reversed: true } : {}), ...construction });
        return;
      }
      case "ellipse": {
        const center = p("c"), major = p("m"), minor = num(c["r"]);
        if (center === null || major === null || minor === null) break;
        into.curves.push({ id, type: "ellipse", center, major, minor_radius: minor, ...construction });
        return;
      }
      case "conic": {
        const [start, end] = [p("a"), p("b")], [a, b, apex] = [at(c["a"]), at(c["b"]), at(c["apex"])], rho = num(c["rho"]);
        if (start === null || end === null || !a || !b || !apex || rho === null || rho <= 0 || rho >= 1) break;
        follow(conicPoints(a, apex, b, rho), start, end);
        notes.push(`conic curve ${id}: drawn as a spline through ${FOLLOW_POINTS} points of it`);
        return;
      }
      case "spline": {
        const pts = Array.isArray(c["pts"]) ? c["pts"] : [], ids = pts.map(pointId), pos = pts.map(at);
        if (ids.length < 2 || ids.some((x) => x === null) || pos.some((x) => x === null)) break;
        const degree = num(c["degree"]) ?? 3, control = c["control"] === true, periodic = c["periodic"] === true;
        if (control && (!Number.isInteger(degree) || degree < 1 || degree >= ids.length)) break;
        const n = isObject(c["nurbs"]) ? c["nurbs"] : null;
        if (control && n) {
          const list = (v: unknown) => (Array.isArray(v) && v.every((x) => num(x) !== null) ? (v as number[]) : []);
          const knots = list(n["knots"]), given = list(n["weights"]), weights = given.length ? given : ids.map(() => 1);
          if (periodic || knots.length !== ids.length + degree + 1 || weights.length !== ids.length || weights.some((w) => !(w > 0))) break;
          if (!isUniform(ids.length, degree, knots, weights)) {
            follow(nurbsPoints(pos as Vec2[], degree, knots, weights), ids[0]!, ids[ids.length - 1]!);
            notes.push(`spline ${id} has knots or weights of its own: drawn as a spline through points of it`);
            return;
          }
        }
        const given = Array.isArray(c["handles"]) ? c["handles"].map(pointId) : [], needs = periodic ? ids.length - 1 : ids.length;
        const handles = !control && given.length === needs && given.every((h) => h !== null && !ids.includes(h)) && new Set(given).size === needs ? { handles: given as string[] } : {};
        if (!("handles" in handles) && (isObject(c["handles"]) || given.length)) notes.push(`spline ${id} has tangent handles that don't fit its points: drawn through the same points without them, so its shape differs`);
        into.curves.push({ id, type: "spline", points: ids as string[], ...(control ? { control: true, degree } : {}), ...(periodic ? { periodic: true } : {}), ...handles, ...construction });
        return;
      }
    }
    missing.add(id);
    notes.push(`curve ${id} (${text(c["type"]) ?? "of an unknown type"}) could not be drawn`);
  });

  const constraints: InsertedConstraint[] = [], dimensions: SketchDimension[] = [];
  const dropped = new Map<string, number>();
  for (const k of objects(sketch["constraints"])) {
    const type = text(k["type"]) ?? "unknown", label = text(k["id"]) ?? type;
    const p = pointId(k["p"]), q = pointId(k["q"]), l = curveId(k["l"]), c = curveId(k["c"]), a = curveId(k["a"]), b = curveId(k["b"]);
    const drop = () => dropped.set(type, (dropped.get(type) ?? 0) + 1);
    if ([l, c, a, b].some((x) => x !== null && missing.has(x))) {
      drop();
      continue;
    }
    const add = (x: Record<string, string | null>) => (Object.values(x).some((v) => v === null) ? drop() : constraints.push({ type, ...x } as InsertedConstraint));
    const dimension = (entities: (string | null)[], params: Record<string, unknown>, o: { signed?: boolean; angle?: boolean } = {}) => {
      const value = num(k["value"]);
      if (entities.some((x) => x === null) || value === null) return drop();
      const param = text(k["param"]);
      dimensions.push({ params: { entities, ...params }, ...(param !== undefined ? { param } : {}), value: o.angle ? value * DEG : value, driven: k["driven"] === true, signed: o.signed === true, label });
    };
    const axis = text(k["axis"]);
    const along = axis === "horizontal" ? { type: "distance_x" } : axis === "vertical" ? { type: "distance_y" } : { type: "distance" };
    switch (type) {
      case "horizontal":
      case "vertical": add({ curve: l }); break;
      case "horizontal_points":
      case "vertical_points":
      case "coincident": add({ a: p, b: q }); break;
      case "point_on_curve": add({ point: p, curve: c }); break;
      case "midpoint": add({ point: p, curve: l }); break;
      case "parallel":
      case "perpendicular":
      case "collinear":
      case "equal":
      case "concentric": add({ a, b }); break;
      case "tangent":
      case "smooth":
        // The spline drawn in a conic's place runs through points of its own and holds no tangency.
        if ([a, b].some((x) => x !== null && reshaped.has(x))) drop();
        else add({ a, b });
        break;
      case "symmetric": add({ a: p, b: q, curve: l }); break;
      case "fix": add({ point: p }); break;
      case "distance": dimension([p, q], { type: "aligned" }); break;
      case "distance_x":
      case "distance_y": dimension([p, q], { type }); break;
      case "point_line_distance": dimension([p, l], { type: "distance" }); break;
      case "line_circle_distance": dimension([l, c], { type: "distance", ...(k["far"] === true ? { far: [c] } : {}) }); break;
      case "point_circle_distance": dimension([p, c], { ...along, ...(k["far"] === true ? { far: [c] } : {}) }); break;
      case "circle_circle_distance": {
        const far = k["circles"] === "overall" ? [a, b] : k["circles"] === "far_a" ? [a] : k["circles"] === "far_b" ? [b] : [];
        dimension([a, b], { ...along, ...(far.length ? { far } : {}) });
        break;
      }
      case "length": dimension([l], { type }); break;
      case "radius":
      case "diameter": dimension([c], { type }); break;
      case "arc_length": dimension([c ?? a], { type }); break;
      case "angle": dimension([a, b], { type }, { angle: true }); break;
      case "line_angle": dimension([l], { type: "angle" }, { angle: true, signed: true }); break;
      default: drop();
    }
  }
  for (const [type, n] of dropped) notes.push(`${n} ${type.replaceAll("_", " ")} constraint${n === 1 ? "" : "s"} left out: the geometry stays where it was`);
  for (const [key, what] of Object.entries(FOLLOWS)) {
    const n = objects(sketch[key]).length;
    if (n) notes.push(`${n} ${what}${n === 1 ? "" : "s"}: what it made is drawn, but no longer follows what it was made from`);
  }
  for (const [key, v] of Object.entries(sketch)) {
    if (!TAKEN.has(key) && !Object.hasOwn(FOLLOWS, key) && isSet(v)) notes.push(`its ${key.replaceAll("_", " ")} are left out`);
  }

  const sources = new Map(objects(sketch["links"]).map((x) => [text(x["id"]) ?? "", x]));
  const links = [...linked].map(([id, g]): SketchSource => {
    const l = sources.get(id), source = isObject(l?.["source"]) ? l["source"] : {};
    const name = text(l?.["face_name"]) ?? text(l?.["edge_name"]) ?? text(l?.["vertex_name"]);
    return { id, kind: text(l?.["kind"]) ?? "project", source, ...(name !== undefined ? { name } : {}), outline: l?.["auto_face"] === true, ...g };
  });
  return { points, curves, constraints, dimensions, links, notes };
}

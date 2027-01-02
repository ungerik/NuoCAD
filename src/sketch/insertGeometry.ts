// sketch.insert_geometry (NuoCAD's own, no upstream id): many points, curves and geometric constraints into an open
// sketch in one step, under the ids given or minted ones. A design read from another CAD file (src/solidcraftImport/) brings
// its sketches in with it, so their curves keep the ids later steps name them by, and an agent draws a whole outline with
// its constraints in one call. Dimensions stay steps of their own (sketch.dimension), so each can be edited.

import type { Vec2 } from "../kernel/types.js";
import { checkSpline, splinePieces } from "./spline.js";
import { splineById } from "./splineHandles.js";
import {
  addArc, addCircle, addConstraint, addEllipse, addLine, addPoint, addSpline, curveById, idTaken, MAX_ENTITIES, MODEL_RANGE_MM, ORIGIN, pointById,
  type ConstraintKind, type LineKind, type PointArg, type SketchLine, type SketchModel,
} from "./model.js";

export const INSERT_GEOMETRY_KEYS = ["points", "curves", "constraints", "sketch"] as const;

/** What each geometric constraint names: `p` a point id, `c` a curve id. */
const CONSTRAINTS = {
  horizontal: { curve: "c" },
  vertical: { curve: "c" },
  horizontal_points: { a: "p", b: "p" },
  vertical_points: { a: "p", b: "p" },
  coincident: { a: "p", b: "p" },
  point_on_curve: { point: "p", curve: "c" },
  midpoint: { point: "p", curve: "c" },
  parallel: { a: "c", b: "c" },
  perpendicular: { a: "c", b: "c" },
  collinear: { a: "c", b: "c" },
  tangent: { a: "c", b: "c" },
  equal: { a: "c", b: "c" },
  concentric: { a: "c", b: "c" },
  smooth: { a: "c", b: "c" },
  symmetric: { a: "p", b: "p", curve: "c" },
  fix: { point: "p" },
} as const satisfies Record<string, Readonly<Record<string, "p" | "c">>>;

export type InsertedConstraintType = keyof typeof CONSTRAINTS;
export const INSERTED_CONSTRAINT_TYPES = Object.keys(CONSTRAINTS) as InsertedConstraintType[];

/** `fixed`: it never moves and is no unknown of the solver's, so an outline larger than the solver takes can still be
 *  drawn (a `fix` constraint holds a point the solver still counts). */
export interface InsertedPoint { readonly id?: string; readonly at: Vec2; readonly fixed?: boolean }
export type InsertedCurve = { readonly id?: string; readonly construction?: boolean } & (
  | { readonly type: "line"; readonly start: string; readonly end: string; readonly line_type?: LineKind }
  | { readonly type: "circle"; readonly center: string; readonly radius: number }
  /** Counter-clockwise from `start` to `end`. */
  | { readonly type: "arc"; readonly center: string; readonly start: string; readonly end: string; readonly reversed?: boolean }
  | { readonly type: "ellipse"; readonly center: string; readonly major: string; readonly minor_radius: number }
  | { readonly type: "spline"; readonly points: readonly string[]; readonly control?: boolean; readonly degree?: number; readonly periodic?: boolean; readonly handles?: readonly string[]; readonly weights?: readonly number[] }
);
export interface InsertedConstraint { readonly type: InsertedConstraintType; readonly a?: string; readonly b?: string; readonly point?: string; readonly curve?: string }

export interface InsertGeometryParams {
  readonly points?: readonly InsertedPoint[];
  readonly curves?: readonly InsertedCurve[];
  readonly constraints?: readonly InsertedConstraint[];
  readonly sketch?: string;
}

/** An id a caller may give: a letter, then letters, digits, `_`, `-` and `.`. `x` and `y` are the sketch's axes and `mid:`,
 *  `on:` and `x:` start references by position, so none of them can be one. */
const ID = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
export const usableId = (id: unknown): id is string => typeof id === "string" && ID.test(id) && id !== ORIGIN && id.toLowerCase() !== "x" && id.toLowerCase() !== "y";

const CURVE_KEYS: Readonly<Record<InsertedCurve["type"], readonly string[]>> = {
  line: ["start", "end", "line_type"],
  circle: ["center", "radius"],
  arc: ["center", "start", "end", "reversed"],
  ellipse: ["center", "major", "minor_radius"],
  spline: ["points", "control", "degree", "periodic", "handles", "weights"],
};

type Bad = readonly [path: string, expected: string, value: unknown];

/** What is wrong with the params beyond their keys: where, what is expected and the value. Whether an id exists is the
 *  sketch's to say (insertGeometry). */
export function insertGeometryError(p: Record<string, unknown>): Bad | null {
  const lists = ["points", "curves", "constraints"] as const;
  let n = 0;
  for (const k of lists) {
    const v = p[k];
    if (v === undefined) continue;
    if (!Array.isArray(v)) return [`/${k}`, "a list", v];
    n += v.length;
  }
  if (n === 0) return ["/", "at least one point, curve or constraint", undefined];
  if (n > MAX_ENTITIES) return ["/", `at most ${MAX_ENTITIES} points, curves and constraints together`, n];
  const given = new Set<string>();
  const ref = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 200;
  const entry = (v: unknown, path: string, keys: readonly string[]): Bad | null => {
    if (v === null || typeof v !== "object" || Array.isArray(v)) return [path, "an object", v];
    const extra = Object.keys(v).find((k) => !keys.includes(k));
    return extra === undefined ? null : [`${path}/${extra.slice(0, 64)}`, `absent: it takes ${keys.join(", ")}`, (v as Record<string, unknown>)[extra]];
  };
  const newId = (id: unknown, path: string): Bad | null => {
    if (id === undefined) return null;
    if (!usableId(id)) return [`${path}/id`, "a letter, then at most 63 letters, digits, _, - or . (not x, y or origin)", id];
    if (given.has(id)) return [`${path}/id`, "an id given once", id];
    given.add(id);
    return null;
  };
  for (const [i, v] of ((p["points"] ?? []) as unknown[]).entries()) {
    const path = `/points/${i}`;
    const bad = entry(v, path, ["id", "at", "fixed"]) ?? newId((v as InsertedPoint).id, path);
    if (bad) return bad;
    const at = (v as InsertedPoint).at as unknown;
    if (!(Array.isArray(at) && at.length === 2 && at.every((x) => typeof x === "number" && Math.abs(x) <= MODEL_RANGE_MM))) return [`${path}/at`, `[x, y] in mm within ±${MODEL_RANGE_MM}`, at];
    const fixed = (v as InsertedPoint).fixed as unknown;
    if (fixed !== undefined && typeof fixed !== "boolean") return [`${path}/fixed`, "true or false", fixed];
  }
  for (const [i, v] of ((p["curves"] ?? []) as unknown[]).entries()) {
    const path = `/curves/${i}`;
    if (v === null || typeof v !== "object" || Array.isArray(v)) return [path, "an object", v];
    const c = v as Record<string, unknown>;
    if (typeof c["type"] !== "string" || !Object.hasOwn(CURVE_KEYS, c["type"])) return [`${path}/type`, Object.keys(CURVE_KEYS).join(", "), c["type"]];
    const keys = CURVE_KEYS[c["type"] as InsertedCurve["type"]];
    const bad = entry(v, path, ["type", "id", "construction", ...keys]) ?? newId(c["id"], path);
    if (bad) return bad;
    for (const k of ["start", "end", "center", "major"]) if (keys.includes(k) && !ref(c[k])) return [`${path}/${k}`, "a point's id", c[k]];
    for (const k of ["radius", "minor_radius"]) if (keys.includes(k) && !(typeof c[k] === "number" && c[k] > 0 && c[k] <= MODEL_RANGE_MM)) return [`${path}/${k}`, `mm above 0, at most ${MODEL_RANGE_MM}`, c[k]];
    for (const k of ["construction", "reversed", "control", "periodic"]) if (c[k] !== undefined && typeof c[k] !== "boolean") return [`${path}/${k}`, "true or false", c[k]];
    if (c["line_type"] !== undefined && c["line_type"] !== "centerline" && c["line_type"] !== "infinite") return [`${path}/line_type`, "centerline or infinite", c["line_type"]];
    if (c["type"] === "spline") {
      if (!(Array.isArray(c["points"]) && c["points"].length >= 2 && c["points"].length <= MAX_ENTITIES && c["points"].every(ref))) return [`${path}/points`, "2 or more point ids", c["points"]];
      if (c["degree"] !== undefined && !(Number.isInteger(c["degree"]) && (c["degree"] as number) >= 1)) return [`${path}/degree`, "a whole number, 1 or more", c["degree"]];
      if (c["handles"] !== undefined && !(Array.isArray(c["handles"]) && c["handles"].length <= MAX_ENTITIES && c["handles"].every(ref))) return [`${path}/handles`, "point ids, one for each fit point but the last of a periodic spline", c["handles"]];
      const w = c["weights"];
      if (w !== undefined && !(c["control"] === true && c["periodic"] !== true && Array.isArray(w) && w.length === c["points"].length && w.every((x) => typeof x === "number" && x > 0 && Number.isFinite(x)))) return [`${path}/weights`, "with control: a number above 0 for each point", w];
    }
  }
  for (const [i, v] of ((p["constraints"] ?? []) as unknown[]).entries()) {
    const path = `/constraints/${i}`;
    if (v === null || typeof v !== "object" || Array.isArray(v)) return [path, "an object", v];
    const c = v as Record<string, unknown>;
    if (typeof c["type"] !== "string" || !Object.hasOwn(CONSTRAINTS, c["type"])) return [`${path}/type`, `${INSERTED_CONSTRAINT_TYPES.join(", ")} (a dimension is a sketch.dimension of its own)`, c["type"]];
    const keys = Object.keys(CONSTRAINTS[c["type"] as InsertedConstraintType]);
    const bad = entry(v, path, ["type", ...keys]);
    if (bad) return bad;
    for (const k of keys) if (!ref(c[k])) return [`${path}/${k}`, "a point's or curve's id", c[k]];
  }
  return null;
}

/** An id's counter moved past it, so `l7` given and later deleted is never minted for another line. */
function reserve(m: SketchModel, id: string): void {
  const n = /^([a-z]+)([1-9][0-9]{0,8})$/.exec(id);
  if (n) m.counters[n[1]!] = Math.max(m.counters[n[1]!] ?? 0, Number(n[2]));
}

/** Makes `handles` the tangent handles of the fit spline `id`. */
function giveHandles(m: SketchModel, id: string, handles: readonly string[]): void {
  const s = { ...splineById(m, id), handles: [...handles] };
  for (const h of handles) pointById(m, h);
  checkSpline(m, s);
  splinePieces(m, s);
  m.curves = m.curves.map((c) => (c.id === id ? s : c));
}

/** Adds the points, then the curves on them or on points the sketch has, then the constraints. */
export function insertGeometry(m: SketchModel, p: InsertGeometryParams): void {
  const given = [...(p.points ?? []), ...(p.curves ?? [])].flatMap((x) => (x.id === undefined ? [] : [x.id]));
  const taken = given.find((id) => idTaken(m, id));
  if (taken !== undefined) throw new RangeError(`the sketch already has \`${taken}\`: give another id, or none to have one made`);
  for (const id of given) reserve(m, id);
  for (const q of p.points ?? []) addPoint(m, q.at, q.id, q.fixed === true);
  const at = (id: string): PointArg => ({ ref: id, pos: pointById(m, id).pos });
  for (const c of p.curves ?? []) {
    let made: string;
    switch (c.type) {
      case "line": made = addLine(m, c.start, c.end, false, c.id).id; break;
      case "circle": made = addCircle(m, at(c.center), c.radius, c.id).id; break;
      case "arc": {
        if (new Set([c.center, c.start, c.end]).size < 3) throw new RangeError("an arc needs three points: its center and two different ends");
        made = addArc(m, at(c.center), at(c.start), at(c.end), c.reversed === true, c.id).id;
        break;
      }
      case "ellipse": {
        if (c.center === c.major) throw new RangeError("an ellipse needs two points: its center and the end of its major axis");
        made = addEllipse(m, at(c.center), at(c.major), c.minor_radius, c.id).id;
        break;
      }
      case "spline": made = addSpline(m, c.points.map(at), c.control === true, c.degree ?? 3, c.periodic === true, c.id, c.weights).id; if (c.handles) giveHandles(m, made, c.handles); break;
    }
    if (c.construction === true) curveById(m, made).construction = true;
    if (c.type === "line" && c.line_type) {
      const l = curveById(m, made) as SketchLine;
      l.construction = true;
      l.lineType = c.line_type;
    }
  }
  for (const c of p.constraints ?? []) {
    const { type, ...refs } = c;
    addConstraint(m, (type === "fix" ? { kind: "fix", point: c.point!, at: [...pointById(m, c.point!).pos] } : { kind: type, ...refs }) as ConstraintKind);
  }
}

const id = (description: string) => ({ type: "string", minLength: 1, maxLength: 200, description });
const newId = { type: "string", pattern: ID.source, description: "its id, one the sketch does not have; default the next free one" };
const flag = (description: string) => ({ type: "boolean", description });
const radius = (description: string) => ({ type: "number", exclusiveMinimum: 0, maximum: MODEL_RANGE_MM, description });
const curve = (type: InsertedCurve["type"], properties: Record<string, unknown>, required: readonly string[]) => ({
  type: "object",
  properties: { type: { const: type }, id: newId, construction: flag("construction geometry, which bounds no profile"), ...properties },
  required: ["type", ...required],
  additionalProperties: false,
});

/** The params' JSON Schema, as describe_command shows it (own-commands.ts); insertGeometryError checks them. */
export const INSERT_GEOMETRY_SCHEMA = {
  type: "object",
  properties: {
    points: {
      type: "array",
      maxItems: MAX_ENTITIES,
      description: "New points, for the curves and constraints of this call to name",
      items: {
        type: "object",
        properties: { id: newId, at: { type: "array", items: { type: "number", minimum: -MODEL_RANGE_MM, maximum: MODEL_RANGE_MM }, minItems: 2, maxItems: 2, description: "[x, y] in mm on the sketch's plane" }, fixed: flag("true: it never moves, and the solver has nothing to find for it, so an outline of more points than the solver takes can be drawn. To hold a point so that it can be let go, use the fix constraint") },
        required: ["at"],
        additionalProperties: false,
      },
    },
    curves: {
      type: "array",
      maxItems: MAX_ENTITIES,
      description: "New curves on points named by id: this call's, the sketch's own, or origin. Curves that share a point are joined there",
      items: {
        oneOf: [
          curve("line", { start: id("a point's id"), end: id("a point's id"), line_type: { enum: ["centerline", "infinite"], description: "a centerline, or a line that runs on past both its points without end; both are construction geometry" } }, ["start", "end"]),
          curve("circle", { center: id("a point's id"), radius: radius("mm") }, ["center", "radius"]),
          curve("arc", { center: id("a point's id"), start: id("a point's id"), end: id("a point's id: the arc runs counter-clockwise from start to end"), reversed: flag("drawn clockwise: <id>.start then names end") }, ["center", "start", "end"]),
          curve("ellipse", { center: id("a point's id"), major: id("the id of the point at the end of its major axis"), minor_radius: radius("mm across the major axis") }, ["center", "major", "minor_radius"]),
          curve("spline", { points: { type: "array", minItems: 2, maxItems: MAX_ENTITIES, items: id("a point's id") }, control: flag("true: the points are control points; false (the default): the spline runs through them"), degree: { type: "integer", minimum: 1, description: "with control: the degree, default 3" }, periodic: flag("a closed, smooth spline through its points"), weights: { type: "array", items: { type: "number", exclusiveMinimum: 0 }, maxItems: MAX_ENTITIES, description: "with control: one weight for each point, which makes the curve rational Bézier pieces of its degree, end to end, as sketch.inspect lists it" } }, ["points"]),
        ],
      },
    },
    constraints: {
      type: "array",
      maxItems: MAX_ENTITIES,
      description: "Geometric constraints between points and curves by id; a dimension is a sketch.dimension of its own",
      items: {
        oneOf: INSERTED_CONSTRAINT_TYPES.map((type) => ({
          type: "object",
          properties: { type: { const: type }, ...Object.fromEntries(Object.entries(CONSTRAINTS[type]).map(([k, of]) => [k, id(of === "p" ? "a point's id" : "a curve's id")])) },
          required: ["type", ...Object.keys(CONSTRAINTS[type])],
          additionalProperties: false,
        })),
      },
    },
    sketch: id("the open sketch's sketch.create step id; default the open sketch"),
  },
  additionalProperties: false,
} as const;

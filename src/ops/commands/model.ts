// model.faces, model.edges, model.select, model.threads, model.body_features and model.mesh (upstream
// crates/engine/src/cmd/inspect.rs, model_select.rs, body_features.rs and plugin.rs with their schemas at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the faces,
// edges, threads and features of the bodies as they stand, for an agent to find what a command is to work on.
//
// Where NuoCAD differs: a face or edge is named by a reference {step, role}, which every command takes, where upstream gives
// one persistent name; it is null where no name leads to it alone. Features are named by step id. NuoCAD's history has no
// marker, so `at` takes any feature that is not suppressed.

import type { FaceForm } from "../../kernel/generated/api.js";
import type { Body, DisplayTessellation, Vec3 } from "../../kernel/types.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import { dot as dot3, len3 as length3, unit3 } from "../../geom/vec3.js";
import { applyDir, applyPoint } from "../../geom/placement.js";
import { MAX_ID_CHARS } from "../../log/document.js";
import { centreOf, CURVE_WORDS, curveWord, edgeRows, exactBody, faceRows, featureOfStep, measured, plain, stateAfter, SURFACE_WORDS, surfaceWord, worldOf, type EdgeRow, type Ref, type World, unknownBody } from "../entities.js";
import { badParams, fail, ok, type ErrorBase, type Result } from "../errors.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { array, flag, integer, nullable, number, object, oneOf, optional, point3, string, text, tuple, type Infer } from "../schema.js";
import { makerStep } from "../roles.js";
import { featureByKey, featuresOf, groupOf } from "../timeline.js";
import { MAX_WORLD_NAME } from "./inspect.compare.js";

const bodyName = text(MAX_WORLD_NAME, "the body, by name (a further place of a component's body by its world name, \"Block (Bracket:2)\")");
const atFeature = optional(text(MAX_ID_CHARS, "a feature, by step id or name: the body as it was right after it; default as it is now"));
export const ref = object({ step: string("the step that built the body"), role: string("its name on that step") });
const line = object({ origin: point3("a point on the axis"), axis: point3("its direction, unit long"), radius: number("mm") });

export const faceShape = {
  cylinder: optional(line),
  cone: optional(object({ apex: point3("the tip"), axis: point3("from the tip toward where it widens, unit long"), half_angle_deg: number("between the axis and the side") })),
  sphere: optional(object({ center: point3(), radius: number("mm") })),
  torus: optional(object({ center: point3(), axis: point3("unit long"), major: number("from the centre to the middle of the tube, mm"), minor: number("the tube's radius, mm") })),
};

/** The sizes of an analytic surface as the replies give them. */
export function sizesOf(f: FaceForm): { cylinder?: Infer<typeof line>; cone?: { apex: Vec3; axis: Vec3; half_angle_deg: number }; sphere?: { center: Vec3; radius: number }; torus?: { center: Vec3; axis: Vec3; major: number; minor: number } } {
  const axis = f.axis && plain(f.axis.direction);
  switch (f.kind) {
    case "cylinder": return { cylinder: { origin: f.axis!.origin, axis: axis!, radius: f.radius! } };
    case "cone": return { cone: { apex: f.axis!.origin, axis: axis!, half_angle_deg: f.halfAngle! } };
    case "sphere": return { sphere: { center: f.center!, radius: f.radius! } };
    case "torus": return { torus: { center: f.axis!.origin, axis: axis!, major: f.radius!, minor: f.minor! } };
    default: return {};
  }
}

/** The world a listing reads, now or after a feature, and the body in it. */
function listed(doc: ReadContext, id: string, p: { body: string; at?: string }): { readonly world: World; readonly name: string } | { readonly error: ErrorBase } {
  const then = p.at === undefined ? null : stateAfter(doc, id, p.at);
  if (then && "error" in then) return then;
  const world = worldOf(doc, then?.state), b = exactBody(id, world, p.body);
  return "error" in b ? b : { world, name: p.body };
}

export const modelFaces = defineCommand({
  id: "model.faces",
  effects: "read-only",
  summary: "Every face of a body with the reference commands take for it, its exact area and size, and a point on it; as it is, or as it was right after a feature.",
  params: object({ body: bodyName, at: atFeature }),
  result: object({
    body: string("the body's name"),
    faces: array(
      object({
        index: integer("its place in the body's order of faces"),
        face: nullable(ref, "the reference a command takes; null: no name leads to it alone"),
        made_by: nullable(string(), "the step that made it"),
        surface_type: oneOf(SURFACE_WORDS, "what surface it lies on"),
        area: number("mm²"),
        centroid: point3("the middle of its area, not always on the face (a hole's wall has it on the axis)"),
        point: point3("a point on the face, off its border: picks it"),
        plane_normal: nullable(point3(), "a flat face's outward normal"),
        ...faceShape,
      }),
      {},
      "the faces in the body's order",
    ),
  }),
  supported: ["body (a further place of a component's body by its world name)", "at (a feature by step id or name)"],
  rejected: ["a mesh body: it has no exact faces", "the history marker (NuoCAD has none)"],
  read: (p, doc) => measured("model.faces", () => {
    const at = listed(doc, "model.faces", p);
    if ("error" in at) return fail(at.error);
    const b = at.world.bodies.get(at.name)!, centres = doc.replayer.ask({ op: "topology", body: b.own }).faces;
    return ok({
      body: at.name,
      faces: faceRows(doc, at.world, at.name).map(({ index, ref: face, madeBy, form }) => ({
        index,
        face,
        made_by: madeBy,
        surface_type: surfaceWord(form.kind),
        area: form.area,
        centroid: centreOf(b, centres[index]!.center),
        point: form.at,
        plane_normal: form.kind === "plane" ? plain(form.normal) : null,
        ...sizesOf(form),
      })),
    });
  }),
});

export const modelEdges = defineCommand({
  id: "model.edges",
  effects: "read-only",
  summary: "Every edge of a body with the reference commands take for it, its curve, exact length and ends; as it is, or as it was right after a feature.",
  params: object({ body: bodyName, at: atFeature }),
  result: object({
    body: string("the body's name"),
    edges: array(
      object({
        index: integer("its place in the body's order of edges, as inspect.edges counts them"),
        edge: nullable(ref, "the reference a command takes; null: no name leads to it"),
        curve: oneOf(CURVE_WORDS, "what curve it runs along"),
        mid: point3("its middle, which lies on it"),
        length: number("mm"),
        start: nullable(point3(), "null for a closed edge"),
        end: nullable(point3(), "null for a closed edge"),
        circle: optional(object({ center: point3(), axis: point3("unit long"), radius: number("mm") })),
        faces: array(integer(), {}, "the faces beside it, by index"),
      }),
      {},
      "the edges in the body's order",
    ),
  }),
  supported: ["body (a further place of a component's body by its world name)", "at (a feature by step id or name)"],
  rejected: ["a mesh body: it has no exact edges", "the history marker (NuoCAD has none)"],
  read: (p, doc) => measured("model.edges", () => {
    const at = listed(doc, "model.edges", p);
    if ("error" in at) return fail(at.error);
    return ok({
      body: at.name,
      edges: edgeRows(doc, at.world, at.name).map(({ index, ref: edge, shape: e }) => ({
        index,
        edge,
        curve: curveWord(e.kind),
        mid: e.mid,
        length: e.length,
        start: e.closed ? null : e.start,
        end: e.closed ? null : e.end,
        ...(e.kind === "circle" ? { circle: { center: e.axis!.origin, axis: plain(e.axis!.direction), radius: e.radius! } } : {}),
        faces: [...new Set(e.faces)],
      })),
    });
  }),
});

const range = (what: string) => optional(object({ min: optional(number("at least")), max: optional(number("at most")) }, what));
const direction = (what: string) => optional(point3(what));
const selectParams = object({
  kind: oneOf(["face", "edge"], "what to find"),
  body: optional(bodyName),
  type: optional(oneOf([...new Set([...SURFACE_WORDS, ...CURVE_WORDS])], "plane, cylinder, cone, sphere, torus, spline, other for faces; line, circle, ellipse, polyline, spline, other for edges")),
  normal: direction("faces: flat ones that face this way"),
  axis: direction("faces: cylinders and cones about this direction; edges: straight ones along it, circles about it; either sense"),
  furthest: direction("keeps what reaches furthest this way; of faces that tie, those that face it: [0, 0, 1] gives a box's top, not its sides"),
  feature: optional(text(MAX_ID_CHARS, "the faces a feature made, or the edges of those faces, by step id or name")),
  area: range("faces, in mm²"),
  length: range("edges, in mm"),
  adjacent_to: optional(array(ref, { min: 1, max: 100 }, "faces that share an edge with each of these; edges that bound each of them")),
  angle_tolerance: optional(number("how far from `normal` and `axis` still counts, in degrees from 0 to 90; default 0.5")),
  mode: optional(oneOf(["all", "one"], "one: refused unless exactly one matches, naming the candidates; default all")),
});
type SelectParams = Infer<typeof selectParams>;

/** How far something reaches along a direction: its furthest and its nearest point, a place where it is furthest, and how
 *  far off the numbers may be. */
interface Reach { far: number; near: number; at: Vec3; slack: number }
interface Found { body: string; ref: Ref | null; index: number; point: Vec3; type: string; size: number; normal: Vec3 | null; axis: Vec3 | null; madeBy: string[]; reach: Reach | null }

const ID = "model.select";
/** Reaches closer than this are one: bodies are exact to less. */
const SAME_REACH = 1e-5;
/** How far the places along a free curve may lie from it (mm). */
const CHORD = 1e-3;

/** How far an edge reaches: a line and a circle in closed form, any other curve at places along it. */
function reachOf(e: EdgeRow["shape"], d: Vec3, along: (e: EdgeRow["shape"]) => readonly Vec3[]): Reach {
  let points: readonly Vec3[] = [e.start, e.end], slack = 0;
  if (e.kind === "circle") {
    const { origin: c, direction: n } = e.axis!, flat = d.map((x, k) => x - dot3(d, n) * n[k]!) as unknown as Vec3, l = length3(flat);
    if (l > 1e-9) {
      const at = (s: number) => c.map((x, k) => x + (s * e.radius! * flat[k]!) / l) as unknown as Vec3;
      points = [...points, e.mid, ...[at(1), at(-1)].filter((p) => e.closed || onArc(e, p))];
    }
  } else if (e.kind !== "line") {
    points = [e.start, e.mid, e.end, ...along(e)];
    slack = CHORD;
  }
  const on = points.map((p) => dot3(p, d)), far = Math.max(...on), near = Math.min(...on);
  return { far, near, at: points[on.indexOf(far)]!, slack: far - near <= SAME_REACH ? 0 : slack };
}

/** Whether a point of an arc's circle lies on the arc: on the same side of its chord as its middle. */
function onArc(e: EdgeRow["shape"], p: Vec3): boolean {
  const n = e.axis!.direction, chord: Vec3 = [e.end[0] - e.start[0], e.end[1] - e.start[1], e.end[2] - e.start[2]];
  const out: Vec3 = [chord[1] * n[2] - chord[2] * n[1], chord[2] * n[0] - chord[0] * n[2], chord[0] * n[1] - chord[1] * n[0]];
  const side = (q: Vec3) => dot3([q[0] - e.start[0], q[1] - e.start[1], q[2] - e.start[2]], out);
  return side(p) * side(e.mid) >= 0;
}

/** The places along an edge as the body is drawn, CHORD fine; the body is drawn when the first is asked for. */
function drawnAlong(rp: ReadContext["replayer"], body: Body): (e: EdgeRow["shape"]) => Vec3[] {
  let mesh: DisplayTessellation | undefined;
  return (e) => {
    mesh ??= rp.drawnMesh(body, CHORD);
    const at = mesh.edges.find((x) => length3([x.midpoint[0] - e.mid[0], x.midpoint[1] - e.mid[1], x.midpoint[2] - e.mid[2]]) < 1e-6), lines = mesh.lines;
    return at ? Array.from({ length: at.count }, (_, k): Vec3 => [lines[3 * (at.start + k)]!, lines[3 * (at.start + k) + 1]!, lines[3 * (at.start + k) + 2]!]) : [];
  };
}

const turn = (a: Vec3, b: Vec3): number => (Math.acos(Math.max(-1, Math.min(1, dot3(a, b) / (length3(a) * length3(b))))) * 180) / Math.PI;
const num = (x: number): string => String(Number(x.toFixed(4)) + 0);
const at3 = (v: Vec3): string => `[${v.map(num).join(", ")}]`;

/** The query's own mistakes, which the schema does not see. */
function queryError(p: SelectParams): ErrorBase | null {
  const face = p.kind === "face", wrong = (key: string, what: string, got: unknown) => badParams(ID, `/${key}`, what, got);
  if (!face && p.normal) return wrong("normal", "`normal` is for faces; for edges give `axis`, the way they run", p.normal);
  if (!face && p.area) return wrong("area", "`area` is for faces; for edges give `length`", p.area);
  if (face && p.length) return wrong("length", "`length` is for edges; for faces give `area`", p.length);
  const words: readonly string[] = face ? SURFACE_WORDS : CURVE_WORDS;
  if (p.type !== undefined && !words.includes(p.type)) return wrong("type", `${face ? "a face" : "an edge"} is never that; one of ${words.join(", ")}`, p.type);
  for (const key of ["normal", "axis", "furthest"] as const) if (p[key] && !(length3(p[key]) > 1e-9)) return wrong(key, "a direction that is not zero", p[key]);
  for (const key of ["area", "length"] as const) {
    const r = p[key];
    if (r && ((r.min ?? 0) < 0 || (r.max ?? 0) < 0 || (r.min ?? 0) > (r.max ?? Infinity))) return wrong(key, "`min` and `max` not negative, and `min` not above `max`", r);
  }
  if (p.angle_tolerance !== undefined && !(p.angle_tolerance >= 0 && p.angle_tolerance <= 90)) return wrong("angle_tolerance", "degrees from 0 to 90", p.angle_tolerance);
  return null;
}

/** Of `found`, those that reach as far as the best by `value`, within what the numbers may be off. */
function greatest(found: readonly Found[], value: (r: Reach) => number): Found[] {
  const top = Math.max(...found.map((f) => value(f.reach!))), slack = Math.max(0, ...found.map((f) => f.reach!.slack));
  return found.filter((f) => top - value(f.reach!) <= 2 * slack + SAME_REACH);
}

function select(p: SelectParams, doc: ReadContext): Result<Infer<typeof selectResult>> {
  const wrong = queryError(p);
  if (wrong) return fail(wrong);
  const world = worldOf(doc), rp = doc.replayer;
  if (p.body !== undefined) {
    const b = exactBody(ID, world, p.body);
    if ("error" in b) return fail(b.error);
  }
  const features = featuresOf(doc.state, doc.folded);
  let of: ReadonlySet<string> | null = null;
  if (p.feature !== undefined) {
    const f = featureByKey(features, doc.folded, p.feature);
    if ("error" in f) return fail(badParams(ID, "/feature", `a feature of the timeline, by its step id or its name: ${f.error}`, p.feature));
    of = groupOf(doc.folded, f.id);
  }
  const names = p.body !== undefined ? [p.body] : [...world.bodies.values()].filter((b) => !isMeshBody(b.body)).map((b) => b.name);
  const tolerance = p.angle_tolerance ?? 0.5;
  const points = (v: Vec3 | null, d: Vec3 | undefined, either: boolean) => !d || (v !== null && (either ? Math.min(turn(v, d), 180 - turn(v, d)) : turn(v, d)) <= tolerance);
  const sized = (x: number, r: { min?: number; max?: number } | undefined) => x >= (r?.min ?? 0) && x <= (r?.max ?? Infinity);
  const d = p.furthest && unit3(p.furthest);
  let found: Found[] = [], adjacent = p.adjacent_to === undefined;
  for (const name of names) {
    const body = world.bodies.get(name)!.body, faces = faceRows(doc, world, name);
    const edges = p.kind === "edge" || d || p.adjacent_to ? edgeRows(doc, world, name) : [];
    const reaches = new Map<number, Reach>(), places = drawnAlong(rp, body);
    const reach = (k: number) => reaches.get(k) ?? reaches.set(k, reachOf(edges[k]!.shape, d!, places)).get(k)!;
    let around: number[] | null = null;
    if (p.adjacent_to) {
      const at = p.adjacent_to.map((r) => rp.faceIndexOn(world.state, name, r));
      if (at.some((x) => "error" in x)) continue;
      adjacent = true;
      around = at.map((x) => (x as { index: number }).index);
    }
    if (p.kind === "face") {
      for (const f of faces) {
        const type = surfaceWord(f.form.kind), normal = type === "plane" ? plain(f.form.normal) : null, axis = type === "cylinder" || type === "cone" ? plain(f.form.axis!.direction) : null;
        if ((p.type && p.type !== type) || !points(normal, p.normal, false) || !points(axis, p.axis, true) || (of && !(f.madeBy !== null && of.has(f.madeBy))) || !sized(f.form.area, p.area)) continue;
        const mine = edges.flatMap((e, k) => (e.shape.faces.includes(f.index) ? [k] : []));
        if (around && !around.every((g) => g !== f.index && mine.some((k) => edges[k]!.shape.faces.includes(g)))) continue;
        let far: Reach | null = null;
        if (d) {
          const who = `${f.ref?.role ?? `face ${f.index}`} on ${name}`;
          if (type !== "plane" && type !== "cylinder" && type !== "cone") return fail(badParams(ID, "/furthest", `measures a face on its edges, which holds for planes, cylinders and cones only; ${who} is a ${type}: add \`type\` to leave it out`, p.furthest));
          if (!mine.length) return fail(badParams(ID, "/furthest", `${who} has no edges to measure`, p.furthest));
          const all = mine.map(reach), best = all.reduce((a, b) => (b.far > a.far ? b : a));
          far = { far: best.far, at: best.at, near: Math.min(...all.map((r) => r.near)), slack: Math.max(...all.map((r) => r.slack)) };
        }
        found.push({ body: name, ref: f.ref, index: f.index, point: f.form.at, type, size: f.form.area, normal, axis, madeBy: f.madeBy === null ? [] : [f.madeBy], reach: far });
      }
    } else {
      for (const [k, { shape: e, ref: edge, index }] of edges.entries()) {
        const type = curveWord(e.kind);
        const axis = type === "line" ? unit3([e.end[0] - e.start[0], e.end[1] - e.start[1], e.end[2] - e.start[2]]) : type === "circle" ? plain(e.axis!.direction) : null;
        if ((p.type && p.type !== type) || !points(axis, p.axis, true) || !sized(e.length, p.length) || (around && !around.every((g) => e.faces.includes(g)))) continue;
        const madeBy = [...new Set(e.faces.flatMap((g) => faces[g]!.madeBy ?? []))];
        if (of && !madeBy.some((s) => of.has(s))) continue;
        found.push({ body: name, ref: edge, index, point: e.mid, type, size: e.length, normal: null, axis: axis && plain(axis), madeBy, reach: d ? reach(k) : null });
      }
    }
  }
  if (!adjacent) return fail(badParams(ID, "/adjacent_to", `faces of ${p.body ?? "one body"}, each as model.faces names it: no body has all of them`, p.adjacent_to));
  if (d && found.length) {
    found = greatest(found, (r) => r.far);
    if (p.kind === "edge") found = greatest(found, (r) => r.near);
    else {
      const facing = found.filter((f) => points(f.normal ?? rp.ask({ op: "faceNormal", body: world.bodies.get(f.body)!.body, face: f.index, at: f.reach!.at }), d, false));
      if (facing.length) found = facing;
    }
  }
  const nameOf = featureOfStep(doc);
  const makers = (f: Found) => [...new Map(f.madeBy.map((s) => { const x = nameOf(s); return [x.id, x] as const; })).values()];
  if (p.mode === "one" && found.length !== 1) {
    const where = p.body ?? "any exact body";
    if (!found.length) return fail(badParams(ID, "", `no ${p.kind} of ${where} matches, and \`mode: one\` needs exactly one`, 0));
    const told = (f: Found) => `${f.ref ? JSON.stringify(f.ref) : `${p.kind} ${f.index}`} on ${f.body} (${[f.type, `at ${at3(f.point)}`, ...(f.normal ? [`normal ${at3(f.normal)}`] : []), ...(f.axis ? [`axis ${at3(f.axis)}`] : []), `${p.kind === "face" ? "area" : "length"} ${num(f.size)}`, ...(f.madeBy.length ? [`made by ${makers(f).map((m) => m.name).join(", ")}`] : [])].join(", ")})`;
    return fail({ ...badParams(ID, "", `${found.length} ${p.kind}s match and \`mode: one\` needs exactly one; tell them apart with another filter: ${found.slice(0, 20).map(told).join("; ")}${found.length > 20 ? `; and ${found.length - 20} more` : ""}`, found.length), context: { pointer: "", candidates: found.slice(0, 20).map((f) => f.ref) } });
  }
  return ok({
    kind: p.kind,
    count: found.length,
    matches: found.map((f) => ({
      body: f.body,
      ref: f.ref,
      index: f.index,
      point: f.point,
      type: f.type,
      ...(p.kind === "face" ? { area: f.size } : { length: f.size }),
      ...(f.normal ? { normal: f.normal } : {}),
      ...(f.axis ? { axis: f.axis } : {}),
      ...(f.reach ? { reach: f.reach.far, reach_nearest: f.reach.near, reach_slack: f.reach.slack } : {}),
      made_by: makers(f),
    })),
  });
}

const feature = object({ id: string("its step id"), name: string("its name in the timeline") });
const selectResult = object({
  kind: oneOf(["face", "edge"], "what was looked for"),
  count: integer("how many match"),
  matches: array(
    object({
      body: string("the body it is on"),
      ref: nullable(ref, "the reference a command takes; null: no name leads to it alone"),
      index: integer("its place in the body's order"),
      point: point3("a point on it: picks it"),
      type: string("its surface or its curve"),
      area: optional(number("a face's, mm²")),
      length: optional(number("an edge's, mm")),
      normal: optional(point3("a flat face's, outward")),
      axis: optional(point3("of a cylinder, a cone or a circle, or the way a straight edge runs")),
      reach: optional(number("with furthest: how far it reaches that way, mm")),
      reach_nearest: optional(number("where its nearest point lies that way, mm")),
      reach_slack: optional(number("how far the two may be off: 0 for lines and circles, more for curves that are sampled")),
      made_by: array(feature, {}, "the features that made it; of an edge, its faces"),
    }),
    {},
    "the matches, body by body in the body's order",
  ),
});

export const modelSelect = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "Finds faces or edges by what they are: surface or curve, direction, size, what made them, what they touch, or which reaches furthest; with the references commands take.",
  params: selectParams,
  result: selectResult,
  supported: ["every filter must hold; `furthest` applies last", "mode one: exactly one match, or a refusal that names the candidates"],
  rejected: ["a mesh body: it has no faces or edges", "`furthest` for faces on balls, rings and free surfaces (leave them out with `type`)"],
  read: (p, doc) => measured(ID, () => select(p, doc)),
});

export const modelThreads = defineCommand({
  id: "model.threads",
  effects: "read-only",
  summary: "The threads of the design as built, cosmetic and modelled, in timeline order, where the world shows them.",
  params: object({}),
  result: object({
    threads: array(
      object({
        feature: string("the step that made it"),
        body: string("the body it is on"),
        designation: string("its size, \"M8\" or \"M8x1\""),
        major_diameter: number("mm"),
        radius: number("of the round wall it runs on, mm"),
        pitch: number("mm"),
        internal: flag("in a hole; false: on a shaft"),
        series: string("the thread's family"),
        class: optional(string("its tolerance class")),
        hand: oneOf(["right", "left"], "which way it winds"),
        starts: integer("threads side by side"),
        modeled: flag("its groove is cut into the body; false: cosmetic, the wall is smooth"),
        axis_point: point3("where its axis starts"),
        axis: point3("its direction, unit long"),
        start: number("where the thread begins along the axis from axis_point, mm"),
        end: number("where it ends, mm"),
      }),
      {},
      "one row a thread and place of its body",
    ),
  }),
  supported: ["tapped holes and solid.thread, a part's threads once per place it stands in"],
  rejected: ["threads of a suppressed feature: they are not there"],
  read: (_p, doc) => {
    const order = new Map(doc.folded.steps.map((s, k) => [s.stepId, k])), { bodies } = worldOf(doc);
    const rows = doc.state.threads.flatMap((t) =>
      [...bodies.values()].filter((b) => b.maker === t.maker).map((b) => ({
        feature: t.step,
        body: b.name,
        designation: t.designation,
        major_diameter: t.major_diameter,
        radius: t.drill_diameter / 2,
        pitch: t.pitch,
        internal: t.internal,
        series: t.series,
        ...(t.class === undefined ? {} : { class: t.class }),
        hand: t.hand,
        starts: t.starts ?? 1,
        modeled: t.modeled ?? false,
        axis_point: applyPoint(b.world, t.axis_point),
        axis: plain(applyDir(b.world, t.axis)),
        start: t.start,
        end: t.end,
      })),
    );
    return ok({ threads: rows.sort((a, b) => order.get(a.feature)! - order.get(b.feature)!) });
  },
});

export const modelBodyFeatures = defineCommand({
  id: "model.body_features",
  effects: "read-only",
  summary: "Which features made each body: the one that created it, every later one that changed it, and those of the bodies that went into it, in timeline order.",
  params: object({ body: optional(text(MAX_WORLD_NAME, "one body, by name; a further place means the body it shows; default every body")) }),
  result: object({ bodies: array(object({ body: string("its name"), features: array(feature, {}, "in timeline order") }), {}, "one entry a body") }),
  supported: ["body", "a body a combine used up gives its features to the one it went into, a split piece has those of the body it was cut from"],
  rejected: [],
  read: (p, doc) => {
    const { state, folded } = doc, world = worldOf(doc);
    if (p.body !== undefined && !world.bodies.has(p.body)) return fail(unknownBody(world, p.body));
    const features = featuresOf(state, folded), order = new Map(features.map((f, k) => [f.id, k]));
    const featureOf = new Map(features.flatMap((f) => [...groupOf(folded, f.id)].map((s) => [s, f] as const)));
    // By maker: the steps that gave its body a shape, those of the bodies a step of these used up for it, and for a piece
    // those of the body it was cut from, up to the cut.
    const place = new Map(folded.steps.map((s, k) => [s.stepId, k]));
    const made = (maker: string, until: number, seen: Set<string>): string[] => {
      if (seen.has(maker)) return [];
      seen.add(maker);
      const own = (state.history.get(maker) ?? []).filter((e) => e.body !== null && e.order <= until).map((e) => e.by);
      const gone = [...state.consumedBy].filter(([, by]) => own.includes(by) || (state.makerOf.get(by) === maker && (place.get(by) ?? Infinity) <= until)).flatMap(([m]) => made(m, until, seen));
      const cut = state.splitOf.get(makerStep(maker));
      const parent = cut === undefined ? [] : [...state.history].filter(([m, events]) => m !== maker && events.some((e) => e.order === cut)).flatMap(([m]) => made(m, cut, seen));
      return [...own, ...gone, ...parent];
    };
    const rows = [...state.bodies].map(([name, b]) => {
      const ids = new Set(made(b.maker, Infinity, new Set()).flatMap((s) => featureOf.get(s)?.id ?? []));
      return { name, features: features.filter((f) => ids.has(f.id)).sort((x, y) => order.get(x.id)! - order.get(y.id)!).map((f) => ({ id: f.id, name: f.name })) };
    });
    const only = p.body === undefined ? null : world.bodies.get(p.body)!;
    return ok({ bodies: rows.filter((r) => !only || r.name === only.source).map((r) => ({ body: only?.name ?? r.name, features: r.features })) });
  },
});

/** Upstream's limits (cmd/plugin.rs). */
const MAX_VERTICES = 8192, MAX_TRIANGLES = 16384;

export const modelMesh = defineCommand({
  id: "model.mesh",
  effects: "read-only",
  summary: "A body's surface as triangles with shared corners, in its component's own space: a small copy of the shape for a calculation.",
  params: object({ body: text(MAX_WORLD_NAME, "the body, by name"), tolerance: optional(number("how far the triangles may lie from the body, in mm, above 0; default 0.05")) }),
  result: object({
    body: string("the body's name"),
    tolerance: number("how far the triangles may lie from the body, mm"),
    closed: flag("whether it encloses a volume"),
    vertices: array(tuple([number(), number(), number()]), {}, "the corners, mm"),
    triangles: array(tuple([integer(), integer(), integer()]), {}, "three corners each, counter-clockwise seen from outside"),
  }),
  supported: ["exact and mesh bodies", `at most ${MAX_VERTICES} corners and ${MAX_TRIANGLES} triangles`],
  rejected: ["a mesh past those limits: give a coarser tolerance, or export the body (file.save_mesh)"],
  check: (p) => (p.tolerance === undefined || p.tolerance > 0 ? null : badParams("model.mesh", "/tolerance", "a length in mm above 0", p.tolerance)),
  read: (p, doc) => measured("model.mesh", () => {
    const world = worldOf(doc), b = world.bodies.get(p.body);
    if (!b) return fail(unknownBody(world, p.body));
    const tolerance = p.tolerance ?? 0.05, { closed } = doc.replayer.measure(b.own);
    const { positions, indices } = closed ? doc.replayer.printMesh(b.own, tolerance) : doc.replayer.drawnMesh(b.own, tolerance);
    const places = new Map<string, number>(), vertices: [number, number, number][] = [], at: number[] = [];
    for (let k = 0; k < positions.length; k += 3) {
      const v: [number, number, number] = [positions[k]! + 0, positions[k + 1]! + 0, positions[k + 2]! + 0], key = v.join();
      let i = places.get(key);
      if (i === undefined) places.set(key, (i = vertices.push(v) - 1));
      at.push(i);
    }
    const triangles: [number, number, number][] = [];
    for (let k = 0; k < indices.length; k += 3) {
      const t: [number, number, number] = [at[indices[k]!]!, at[indices[k + 1]!]!, at[indices[k + 2]!]!];
      if (t[0] !== t[1] && t[1] !== t[2] && t[2] !== t[0]) triangles.push(t);
    }
    if (vertices.length > MAX_VERTICES || triangles.length > MAX_TRIANGLES) return fail(badParams("model.mesh", "/tolerance", `a tolerance that gives at most ${MAX_VERTICES} corners and ${MAX_TRIANGLES} triangles: this one gives ${vertices.length} and ${triangles.length}`, tolerance));
    return ok({ body: p.body, tolerance, closed, vertices, triangles });
  }, "give a coarser tolerance"),
});

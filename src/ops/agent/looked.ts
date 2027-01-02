// What a call of the view and analysis commands for agents points at: a face, an edge, a body, a sketch, construction
// geometry or a placement, named outright, never by what is selected. `lookAt` finds it where the world shows it, and
// `printOf` keeps enough of its shape to say later whether it is still the same, has moved or has changed (view.save).

import { boxOf, grow, type Box } from "../../geom/box.js";
import { IDENTITY_FRAME } from "../../geom/frame.js";
import { applyDir, applyPoint, IDENTITY_MAT, invertRigid, mulMat, placeFrame, type Mat34 } from "../../geom/placement.js";
import { add, cross, dot, scale, sub, unit } from "../../geom/vec3.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import { piecePoint } from "../../kernel/spacePath.js";
import type { Body, Vec3 } from "../../kernel/types.js";
import { MAX_ID_CHARS, ROOT_COMPONENT } from "../../log/document.js";
import { edgeRows, faceRows, findEntity, plain, unknownBody, type Ref, type Scene, type World } from "../entities.js";
import { badParams, unresolvedReference, type ErrorBase } from "../errors.js";
import { componentInstances, componentWorld, pathWorld, placementLabel, componentNameOf } from "../occurrences.js";
import { array, integer, object, optional, text, union, type Infer } from "../schema.js";
import { NAMED_FRAMES } from "../sketchplane.js";
import { pathCurves } from "../spacePath.js";

const key = (what: string) => text(MAX_ID_CHARS, what);
const path = optional(array(key("an occurrence id"), { min: 1, max: 64 }, "in this placement: occurrence ids from the design down; default its component's first"));

/** A target by what names it: what survives edits, renames and another order of bodies. */
export const TARGET_WORDS = "{step, role, body?} (a face or edge), {body}, {body, face: index}, {body, edge: index}, {sketch}, {plane}, {axis}, {point} or {occurrence: [ids]}";
export const targetOf = (what: string) => union(
  [
    object({ step: key("the step that built the body"), role: text(4000, "the face's or edge's name on that step"), body: optional(key("the body it is on, where several have it (a further place of a component's body by its world name)")) }),
    object({ body: key("a body, by its world name"), face: integer("a face's place in the body's order: it does not survive edits") }),
    object({ body: key("a body, by its world name"), edge: integer("an edge's place in the body's order: it does not survive edits") }),
    object({ body: key("a body, by its world name") }),
    object({ sketch: key("a sketch, by step id or name"), path }),
    object({ plane: key("XY, XZ, YZ, or a construction plane by step id or name"), path }),
    object({ axis: key("X, Y, Z, or a construction axis by step id or name"), path }),
    object({ point: key("a construction point by step id or name"), path }),
    object({ occurrence: array(key("an occurrence id"), { min: 1, max: 64 }, "a placement: occurrence ids from the design down") }),
  ],
  TARGET_WORDS,
  what,
);
export const targetSchema = targetOf("what it is of");
export type Target = Infer<typeof targetSchema>;

export type LookedKind = "face" | "edge" | "body" | "sketch" | "plane" | "axis" | "point" | "occurrence";

/** What a target is where the world shows it. */
export interface Looked {
  readonly kind: LookedKind;
  /** As a later call names it: by step id, never by a name that a rename takes away. */
  readonly ref: Target;
  readonly label: string;
  /** The world body, and the place in its order, of a face or an edge. */
  readonly body?: string;
  readonly index?: number;
  /** What the surface or curve is, in model.faces' and model.edges' words. */
  readonly shape?: string;
  /** Its middle: of a round face or a circle the middle of it, of a sketch the middle of its geometry. */
  readonly at: Vec3;
  /** Which way it looks or runs, unit long: a flat face's outward normal, a plane's or sketch's normal, a circle's or an
   *  axis' direction. Null for what has none (a curved face, a body). */
  readonly way: Vec3 | null;
  /** The axis of a round face, as the kernel happens to hold it: `at` lies on it. */
  readonly axis?: Vec3;
  /** Whether the sign of `way` says something (a face's outside, a plane's front) or is as the kernel happens to hold it. */
  readonly sided: boolean;
  /** What is up on it by its own frame (a sketch's and a plane's Y). */
  readonly up: Vec3 | null;
  readonly box: Box;
  /** Where its component stands. */
  readonly world: Mat34;
  /** Sizes that an edit of it changes and a move does not. */
  readonly sizes: readonly number[];
}

export type Missed = { readonly error: ErrorBase };
const missed = (error: ErrorBase): Missed => ({ error });

/** One of construction things or sketches by id, or by a name that only one has. */
function byKey<T extends { readonly name?: string | null }>(id: string, what: string, pointer: string, k: string, all: ReadonlyMap<string, T>, nameOf: (id: string, x: T) => string | null): { readonly id: string; readonly it: T } | Missed {
  const own = all.get(k);
  if (own) return { id: k, it: own };
  const named = [...all].filter(([i, x]) => nameOf(i, x) === k);
  if (named.length === 1) return { id: named[0]![0], it: named[0]![1] };
  if (named.length > 1) return missed(badParams(id, pointer, `one ${what}: ${named.length} are called that (ids ${named.map(([i]) => i).join(", ")}): give the id`, k));
  const there = [...all].map(([i, x]) => nameOf(i, x) ?? i).slice(0, 50);
  return missed({ ...unresolvedReference(k, k, there), what: `no ${what} ${JSON.stringify(k)} (${there.join(", ") || "there is none"})`, context: { pointer, ref: k, candidates: there } });
}

/** Points that say how far an edge reaches. */
const edgePoints = (doc: Pick<Scene, "replayer">, body: Body, mid: Vec3): Vec3[] => (doc.replayer.ask({ op: "edgePieces", body, at: mid }) ?? []).flatMap((p) => Array.from({ length: 17 }, (_, k) => piecePoint(p, k / 16)));

/** The box of a face: of its edges and of places spread over it. */
export function faceBox(doc: Pick<Scene, "replayer">, body: Body, face: number): Box {
  const edges = doc.replayer.ask({ op: "edgeShapes", body }).filter((e) => e.faces.includes(face));
  const over = doc.replayer.ask({ op: "sampleFaces", body, faces: [face], across: 9 }).flat().map((s) => s.at);
  return boxOf([...over, ...edges.flatMap((e) => edgePoints(doc, body, e.mid))])!;
}

const middle = (b: Box): Vec3 => scale(add(b.min, b.max), 0.5);

/** Three directions no design is laid out along. */
const SPREAD: readonly Vec3[] = [[0.719, 0.433, 0.671], [-0.587, 0.809, 0.311], [0.353, -0.617, 0.863]];

/** Numbers that say how `points` lie to one another, in the axes of what stands at `world`: the same wherever all of them
 *  are moved to together and in whatever order they come, others once some of them lie elsewhere. Sizes alone miss that:
 *  a face of 10 × 10 mm and one of 20 × 5 have the same area and as many edges. First how far they spread, along each axis
 *  and across two, then waves as long as they spread, which tell apart what is as wide. All in mm. */
function patternOf(points: readonly Vec3[], world: Mat34): number[] {
  if (!points.length) return [];
  const n = points.length, back = invertRigid(world), all = points.map((p) => applyPoint(back, p)), mean = scale(all.reduce((a, b) => add(a, b), [0, 0, 0] as Vec3), 1 / n), own = all.map((p) => sub(p, mean));
  const size = Math.sqrt(own.reduce((s, p) => s + dot(p, p), 0) / n);
  if (size < 1e-9) return [size];
  const sum = (f: (p: Vec3) => number) => (own.reduce((s, p) => s + f(p), 0) / n) * size;
  const pairs = [[0, 0], [1, 1], [2, 2], [0, 1], [1, 2], [2, 0]] as const;
  return [size, ...pairs.map(([i, j]) => sum((p) => (p[i] / size) * (p[j] / size))), ...SPREAD.map((d) => sum((p) => {
    const at = dot(d, p) / size + 0.3;
    return Math.abs(at - Math.floor(at) - 0.5);
  }))];
}

/** Places that tell one body from another of its size: a mesh's corners, else the middles of its faces and edges. */
function marksOf(doc: Pick<Scene, "replayer">, body: Body): Vec3[] {
  if (isMeshBody(body)) {
    const at = body.mesh.positions;
    return Array.from({ length: Math.floor(at.length / 3) }, (_, i): Vec3 => [at[3 * i]!, at[3 * i + 1]!, at[3 * i + 2]!]);
  }
  return [...doc.replayer.ask({ op: "topology", body }).faces.map((f) => f.center), ...doc.replayer.ask({ op: "edgeShapes", body }).map((e) => e.mid)];
}

/** Finds `t` in the world, or says what is wrong with it at `pointer` of a call of `id`. */
export function lookAt(doc: Scene, world: World, id: string, t: Target, pointer: string): Looked | Missed {
  const { state, replayer: rp } = doc;
  const placed = (component: string, p: readonly string[] | undefined): { readonly world: Mat34; readonly at: { path?: string[] } } | Missed => {
    if (!p) return { world: componentWorld(state.occurrences, component), at: {} };
    const w = pathWorld(state.occurrences, component, p);
    return "error" in w ? missed(badParams(id, `${pointer}/path`, w.error, p)) : { world: w.world, at: { path: [...p] } };
  };
  if ("step" in t || "face" in t || "edge" in t) {
    if (t.body !== undefined && !world.bodies.has(t.body)) return missed(unknownBody(world, t.body, `${pointer}/body`));
    const mesh = t.body !== undefined && isMeshBody(world.bodies.get(t.body)!.body);
    if (mesh) return missed(badParams(id, `${pointer}/body`, "an exact body: a mesh body has no faces or edges to name", t.body));
    const want = "step" in t ? { step: t.step, role: t.role } : "face" in t ? { body: t.body, index: t.face } : { body: t.body, index: t.edge };
    let kind: "face" | "edge" = "edge" in t ? "edge" : "face";
    let at = findEntity(doc, world, id, kind, want, pointer, t.body);
    if ("error" in at && "step" in t) {
      const other = findEntity(doc, world, id, "edge", want, pointer, t.body);
      if (!("error" in other)) (kind = "edge"), (at = other);
      else return missed({ ...badParams(id, pointer, `a face as model.faces or an edge as model.edges names it now${t.body !== undefined ? ` on ${t.body}` : ""}`, { step: t.step, role: t.role }) });
    }
    if ("error" in at) return at;
    const b = world.bodies.get(at.body)!;
    const name = (r: Ref | null): Target => (r ? { step: r.step, role: r.role, body: at.body } : kind === "face" ? { body: at.body, face: at.index } : { body: at.body, edge: at.index });
    if (kind === "face") {
      const row = faceRows(doc, world, at.body)[at.index]!, f = row.form, box = faceBox(doc, b.body, at.index);
      const flat = f.kind === "plane", centre = applyPoint(b.world, rp.ask({ op: "topology", body: b.own }).faces[at.index]!.center);
      return { kind: "face", ref: name(row.ref), label: `face ${at.index} of ${at.body}`, body: at.body, index: at.index, shape: f.kind, at: centre, way: flat ? plain(f.normal) : null, ...(f.axis ? { axis: plain(unit(f.axis.direction)) } : {}), sided: flat, up: null, box, world: b.world, sizes: [f.area, f.loops, f.edges, f.radius ?? 0, f.minor ?? 0, f.halfAngle ?? 0, ...patternOf(rp.ask({ op: "edgeShapes", body: b.body }).filter((e) => e.faces.includes(at.index)).flatMap((e) => edgePoints(doc, b.body, e.mid)), b.world)] };
    }
    const row = edgeRows(doc, world, at.body).find((e) => e.index === at.index)!, e = row.shape, points = edgePoints(doc, b.body, e.mid), box = boxOf([e.start, e.end, e.mid, ...points])!;
    const along = e.kind === "line" ? unit(sub(e.end, e.start)) : e.axis ? unit(e.axis.direction) : null;
    return { kind: "edge", ref: name(row.ref), label: `edge ${at.index} of ${at.body}`, body: at.body, index: at.index, shape: e.kind, at: e.axis ? e.axis.origin : e.mid, way: along && plain(along), sided: false, up: null, box, world: b.world, sizes: [e.length, e.radius ?? 0, e.minor ?? 0, ...patternOf(points, b.world)] };
  }
  if ("body" in t) {
    const b = world.bodies.get(t.body);
    if (!b) return missed(unknownBody(world, t.body, `${pointer}/body`));
    const m = rp.measure(b.own), here = rp.measurePlaced(b.own, b.world);
    return { kind: "body", ref: { body: t.body }, label: t.body, body: t.body, at: middle(here.bbox), way: null, sided: false, up: null, box: here.bbox, world: b.world, sizes: [m.volume_mm3 ?? 0, m.area_mm2, m.faces, m.edges, ...patternOf(marksOf(doc, b.own), IDENTITY_MAT)] };
  }
  if ("sketch" in t) {
    const names = new Map(doc.folded.steps.map((s) => [s.stepId, typeof s.params["name"] === "string" ? s.params["name"] : null]));
    const hit = byKey(id, "sketch", `${pointer}/sketch`, t.sketch, state.sketches as ReadonlyMap<string, { readonly name?: string }>, (i) => names.get(i) ?? null);
    if ("error" in hit) return hit;
    const s = state.sketches.get(hit.id)!, w = placed(s.component, t.path);
    if ("error" in w) return w;
    const frame = placeFrame(w.world, s.frame), ids = [...s.model.curves, ...(s.model.wires ?? [])].map((c) => c.id);
    const points = ids.flatMap((c) => {
      const read = pathCurves(s.model, frame, placeFrame(w.world, IDENTITY_FRAME), [c]);
      return typeof read === "string" ? [] : read[0]!.pieces.flatMap((p) => Array.from({ length: 17 }, (_, k) => piecePoint(p, k / 16)));
    });
    const box = boxOf(points) ?? { min: frame.origin, max: frame.origin };
    return { kind: "sketch", ref: { sketch: hit.id, ...w.at }, label: names.get(hit.id) ?? hit.id, at: points.length ? middle(box) : frame.origin, way: plain(frame.normal), sided: true, up: plain(frame.yDir), box, world: w.world, sizes: [ids.length, ...patternOf(points, w.world)] };
  }
  if ("plane" in t) {
    const origin = NAMED_FRAMES[t.plane.toUpperCase()];
    const hit = origin ? null : byKey(id, "construction plane", `${pointer}/plane`, t.plane, state.planes, (_, x) => x.name);
    if (hit && "error" in hit) return hit;
    const w = placed(hit?.it.component ?? ROOT_COMPONENT, t.path);
    if ("error" in w) return w;
    const f = placeFrame(w.world, origin ?? hit!.it.frame), outline = hit?.it.outline?.map((p) => applyPoint(w.world, p)) ?? [];
    const box = boxOf(outline) ?? { min: f.origin, max: f.origin };
    return { kind: "plane", ref: { plane: hit?.id ?? t.plane.toUpperCase(), ...w.at }, label: hit?.it.name ?? t.plane.toUpperCase(), at: outline.length ? middle(box) : f.origin, way: plain(f.normal), sided: true, up: plain(f.yDir), box, world: w.world, sizes: [] };
  }
  if ("axis" in t) {
    const k = ["X", "Y", "Z"].indexOf(t.axis.toUpperCase());
    const hit = k >= 0 ? null : byKey(id, "construction axis", `${pointer}/axis`, t.axis, state.axes, (_, x) => x.name);
    if (hit && "error" in hit) return hit;
    const w = placed(hit?.it.component ?? ROOT_COMPONENT, t.path);
    if ("error" in w) return w;
    const at = hit ? applyPoint(w.world, hit.it.origin) : ([0, 0, 0] as const), way = hit ? applyDir(w.world, hit.it.dir) : ([0, 1, 2].map((i) => (i === k ? 1 : 0)) as unknown as Vec3);
    return { kind: "axis", ref: { axis: hit?.id ?? t.axis.toUpperCase(), ...w.at }, label: hit?.it.name ?? t.axis.toUpperCase(), at, way: plain(way), sided: false, up: null, box: { min: at, max: at }, world: w.world, sizes: [] };
  }
  if ("point" in t) {
    const hit = byKey(id, "construction point", `${pointer}/point`, t.point, state.points, (_, x) => x.name);
    if ("error" in hit) return hit;
    const w = placed(hit.it.component, t.path);
    if ("error" in w) return w;
    const at = applyPoint(w.world, hit.it.at);
    return { kind: "point", ref: { point: hit.id, ...w.at }, label: hit.it.name, at, way: null, sided: false, up: null, box: { min: at, max: at }, world: w.world, sizes: [] };
  }
  const ids = t.occurrence, last = state.occurrences.get(ids.at(-1)!);
  const w = last ? pathWorld(state.occurrences, last.component, ids) : { error: `no occurrence ${ids.at(-1)}` };
  if ("error" in w) return missed(badParams(id, `${pointer}/occurrence`, `a placement: ${w.error}`, ids));
  const inside = [...world.bodies.values()].filter((b) => ids.every((x, k) => b.path[k] === x));
  const box = inside.map((b) => rp.measurePlaced(b.own, b.world).bbox).reduce<Box | null>((a, b) => grow(a, b), null) ?? { min: applyPoint(w.world, [0, 0, 0]), max: applyPoint(w.world, [0, 0, 0]) };
  const own = inside.map((b) => rp.measure(b.own)), marks = inside.flatMap((b) => marksOf(doc, b.own).map((p) => applyPoint(b.world, p)));
  return { kind: "occurrence", ref: { occurrence: [...ids] }, label: placementLabel(state.occurrences, (c) => componentNameOf(state, c), ids), at: middle(box), way: null, sided: false, up: null, box, world: w.world, sizes: [inside.length, own.reduce((n, m) => n + (m.volume_mm3 ?? 0), 0), own.reduce((n, m) => n + m.area_mm2, 0), ...patternOf(marks, w.world)] };
}

/** The placements of the component a construction or sketch belongs to, for the matches of browser.find. */
export const placesOf = (doc: Pick<Scene, "state">, component: string): readonly { readonly path: readonly string[]; readonly world: Mat34 }[] =>
  component === ROOT_COMPONENT ? [{ path: [], world: IDENTITY_MAT }] : (componentInstances(doc.state.occurrences).get(component) ?? []);

/** What a saved view keeps of a target: its shape and place, in its component's own coordinates, and where that stood. */
export interface Print {
  readonly kind: LookedKind;
  readonly shape?: string;
  readonly sizes: readonly number[];
  readonly at: Vec3;
  readonly way: Vec3 | null;
  readonly world: Mat34;
}

const digits = (v: number): number => Number(v.toPrecision(12)) + 0;

export function printOf(l: Looked): Print {
  const back = invertRigid(l.world), tidy = (v: Vec3): Vec3 => v.map((x) => Math.round(x * 1e9) / 1e9 + 0) as unknown as Vec3;
  return { kind: l.kind, ...(l.shape !== undefined ? { shape: l.shape } : {}), sizes: l.sizes.map(digits), at: tidy(applyPoint(back, l.at)), way: l.way && tidy(applyDir(back, l.way)), world: l.world.map(digits) };
}

/** How a target stands to what was kept of it. `moved`: the same shape elsewhere, and `by` is the rigid move. */
export type Standing = { readonly status: "same" } | { readonly status: "moved"; readonly by: Mat34 } | { readonly status: "changed"; readonly what: string };

const SIZE = 1e-6, PLACE = 1e-5, TURN = 1e-8;

export function standingOf(was: Print, l: Looked): Standing {
  const now = printOf(l), off = (a: number, b: number) => Math.abs(a - b) > SIZE * Math.max(1, Math.abs(a), Math.abs(b));
  if (was.kind !== now.kind || was.shape !== now.shape) return { status: "changed", what: `it was a ${was.shape ?? was.kind} and is a ${now.shape ?? now.kind}` };
  if (was.sizes.length !== now.sizes.length || was.sizes.some((v, i) => off(v, now.sizes[i]!))) return { status: "changed", what: "its size or shape is another" };
  if ((was.way === null) !== (now.way === null)) return { status: "changed", what: "it no longer looks one way" };
  // An edge's direction may come back the other way round: only what has a side can have turned over.
  const turn = was.way && now.way ? (l.sided ? dot(was.way, now.way) : Math.abs(dot(was.way, now.way))) : 1;
  if (1 - turn > TURN) return { status: "changed", what: "it looks another way" };
  // Its component's move, after the shift it made in its component: a rigid move as long as the shape is the same.
  const shift = sub(now.at, was.at), moved = mulMat(mulMat(now.world, [1, 0, 0, shift[0], 0, 1, 0, shift[1], 0, 0, 1, shift[2]]), invertRigid(was.world));
  return near(moved, IDENTITY_MAT) ? { status: "same" } : { status: "moved", by: moved };
}

/** Whether two placements are the same to what a view shows: turns to 1e-8, places to 1e-5 mm. */
export const near = (a: Mat34, b: Mat34): boolean => a.every((v, i) => Math.abs(v - b[i]!) <= (i % 4 === 3 ? PLACE : TURN * 10));

/** A direction square to `way` that is nearest to one of `wanted`, the first that is not along it. */
export function upFor(way: Vec3, wanted: readonly { readonly way: Vec3; readonly from: string }[]): { readonly up: Vec3; readonly from: string } {
  for (const w of wanted) {
    const flat = sub(w.way, scale(way, dot(w.way, way)));
    if (dot(flat, flat) > 1e-12) return { up: plain(unit(flat)), from: w.from };
  }
  const any: Vec3 = Math.abs(way[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  return { up: plain(unit(cross(cross(way, any), way))), from: "any direction square to the view" };
}

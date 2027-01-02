// sketch.copy and sketch.paste: curves of a sketch as data, and as new curves of this or another sketch. Ported from
// crates/engine/src/cmd/sketch_clipboard.rs of solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0,
// taken under MIT; see NOTICE and ATTRIBUTION.md): what lies wholly among the copied curves comes along, a fix and what
// reaches outside stays behind, and an Equal to a curve that was not copied holds again in the same sketch.
//
// Upstream keeps what was copied in a clipboard of the session. Here it is a value the read hands out, so a call says all it
// does, two agents don't take each other's copies, and a fragment can be changed on its way or go to another design. It lands
// as the steps a person would make: one sketch.insert_geometry, a sketch.dimension for each dimension with the expression it
// had, a sketch.group.make for each group.

import { annotationRow, DIMENSION_ROLES } from "../../sketch/annotation.js";
import { curvePolyline } from "../../sketch/geom.js";
import { groupsOf, type GroupScale } from "../../sketch/groups.js";
import { insertGeometry, INSERTED_CONSTRAINT_TYPES, type InsertedConstraint, type InsertedConstraintType, type InsertedCurve, type InsertedPoint } from "../../sketch/insertGeometry.js";
import { constraintRefs, curvePoints, emptySketch, fresh, isAngle, isDimension, ORIGIN, pointById, resolvePoint, type LinearAxis, type SketchConstraint, type SketchCurve, type SketchModel } from "../../sketch/model.js";
import type { Vec2 } from "../../kernel/types.js";
import type { Folded } from "../../log/document.js";
import type { Meta, OpResult, SketchView } from "../cadops.js";
import { badParams, disabled, fail, ok, type Result } from "../errors.js";
import type { ReplayState } from "../replay.js";
import { primaryOf, sketchDecision } from "../sketchops.js";
import { withContext, type AgentHost } from "./host.js";

/** A dimension of a fragment: sketch.dimension's own values, over the fragment's points and curves. */
export interface CopiedDimension {
  readonly entities: readonly string[];
  readonly type: string;
  /** What sets it: the expression as it was written, or the number (mm, or degrees of an angle). */
  readonly value: string | number;
  /** What it comes to, in mm or degrees. */
  readonly is: number;
  readonly driven?: boolean;
  readonly reading?: "direct" | "supplement";
  readonly far?: readonly string[];
  readonly text_at?: Vec2;
  readonly annotation?: { readonly tolerance?: unknown; readonly role?: (typeof DIMENSION_ROLES)[number]; readonly count?: number };
}

export interface Fragment {
  /** The sketch it was copied from, by step id. */
  readonly sketch?: string;
  readonly points: readonly (InsertedPoint & { readonly id: string })[];
  readonly curves: readonly (InsertedCurve & { readonly id: string })[];
  readonly constraints: readonly InsertedConstraint[];
  readonly dimensions: readonly CopiedDimension[];
  readonly groups?: readonly { readonly curves: readonly string[]; readonly name?: string; readonly scale?: GroupScale }[];
  /** Curves equal to one that was not copied, which hold again in the sketch they came from. */
  readonly equal_outside?: readonly { readonly curve: string; readonly outside: string }[];
}

export interface Copied {
  readonly fragment: Fragment;
  /** The middle of the box around what was copied, and the box's sides, in mm. */
  readonly center: Vec2;
  readonly size: Vec2;
  /** What held or made the copied curves and does not come along. */
  readonly left_behind: readonly { readonly id: string; readonly type: string; readonly why: string }[];
}

const DEG = 180 / Math.PI;
const INSERTED = new Set<string>(INSERTED_CONSTRAINT_TYPES);

/** sketch.dimension's values for a dimension that stands already, its value apart; null for an offset's distance. */
function dimensionSaid(k: SketchConstraint["kind"]): Pick<CopiedDimension, "entities" | "type" | "reading" | "far"> | null {
  const along = (axis: LinearAxis | undefined) => (axis === "horizontal" ? "distance_x" : axis === "vertical" ? "distance_y" : "distance");
  switch (k.kind) {
    case "distance": return { entities: [k.a, k.b], type: "aligned" };
    case "distance_x":
    case "distance_y": return { entities: [k.a, k.b], type: k.kind };
    case "point_line_distance": return { entities: [k.point, k.curve], type: "distance" };
    case "line_circle_distance": return { entities: [k.a, k.b], type: "distance", ...(k.far ? { far: [k.b] } : {}) };
    case "point_circle_distance": return { entities: [k.point, k.curve], type: along(k.axis), ...(k.far ? { far: [k.curve] } : {}) };
    case "circle_distance": {
      const far = k.circles === "overall" ? [k.a, k.b] : k.circles === "far_a" ? [k.a] : k.circles === "far_b" ? [k.b] : [];
      return { entities: [k.a, k.b], type: along(k.axis), ...(far.length ? { far } : {}) };
    }
    case "length":
    case "radius":
    case "diameter":
    case "arc_length": return { entities: [k.curve], type: k.kind };
    case "line_angle": return { entities: [k.curve], type: "angle" };
    case "angle": return { entities: [k.a, k.b], type: "angle", reading: k.flip ? "supplement" : "direct" };
    default: return null;
  }
}

/** A curve as sketch.insert_geometry takes it. */
function said(c: SketchCurve): InsertedCurve & { readonly id: string } {
  const own = { id: c.id, ...(c.construction ? { construction: true } : {}) };
  switch (c.type) {
    case "line": return { ...own, type: "line", start: c.start, end: c.end, ...(c.lineType ? { line_type: c.lineType } : {}) };
    case "circle": return { ...own, type: "circle", center: c.center, radius: c.r };
    case "arc": return { ...own, type: "arc", center: c.center, start: c.start, end: c.end, ...(c.reversed ? { reversed: true } : {}) };
    case "ellipse": return { ...own, type: "ellipse", center: c.center, major: c.major, minor_radius: c.r };
    case "spline": return { ...own, type: "spline", points: [...c.points], ...(c.control ? { control: true, degree: c.degree } : {}), ...(c.periodic ? { periodic: true } : {}), ...(c.weights ? { weights: [...c.weights] } : {}), ...(c.handles ? { handles: [...c.handles] } : {}) };
  }
}

/** The expression that sets each dimension of a sketch whose value was last given as one, by the dimension's id. */
export function writtenValues(stored: Folded, sketch: string): Map<string, string> {
  const texts = new Map<string, string>();
  for (const s of stored.steps) {
    if (s.params["sketch"] !== sketch || stored.retracted.has(s.stepId)) continue;
    const value = s.params["value"];
    const set = (id: unknown, text: unknown) => { if (typeof id === "string") typeof text === "string" ? texts.set(id, text) : texts.delete(id); };
    if (s.command === "sketch.dimension") set(primaryOf(sketchDecision(s))?.id, value);
    else if (s.command === "sketch.toggle_driven") value !== undefined && set(s.params["constraint"], value);
    else if (s.command === "sketch.replace") {
      texts.clear();
      const ids = sketchDecision(s)?.replaced?.ids ?? {};
      for (const v of (s.params["values"] ?? []) as { dimension: string; length?: unknown; angle?: unknown }[]) set(ids[v.dimension], v.length ?? v.angle);
    }
  }
  return texts;
}

/** The curves and points `entities` of a sketch as a fragment (upstream clip_of). */
export function copied(id: string, state: ReplayState, stored: Folded, sketch: string, entities: readonly string[], pointer = "/entities"): Result<Copied> {
  const m = state.sketches.get(sketch)!.model, curves = new Set<string>(), lone = new Set<string>();
  for (const [i, e] of entities.entries()) {
    const point = m.curves.some((c) => c.id === e) ? null : resolvePoint(m, e);
    if (m.curves.some((c) => c.id === e)) curves.add(e);
    else if (point === null || point === ORIGIN) return fail(badParams(id, `${pointer}/${i}`, point === null ? "a curve or a point of the sketch, by id (3D curves are copied with sketch.move `copy`)" : "a curve or a point: the origin is every sketch's own", e));
    else lone.add(point);
  }
  // A group copied whole is made again from its curves, with an axis of its own.
  const groups = groupsOf(m).filter((g) => g.curves.length > 0 && g.curves.every((c) => curves.has(c)));
  const axes = new Set(groups.map((g) => g.axis));
  const kept = m.curves.filter((c) => curves.has(c.id) && !axes.has(c.id));
  if (!kept.length && !lone.size) return fail(badParams(id, pointer, "curves or points beside a group's axis", entities));
  const points = new Set([...kept.flatMap(curvePoints), ...lone].filter((q) => q !== ORIGIN));
  const has = new Set([...points, ...kept.map((c) => c.id)]);
  // A curve drawn on the origin gets a point of its own there, as upstream's clipboard gives it.
  const onOrigin = kept.some((c) => curvePoints(c).includes(ORIGIN)), stand = onOrigin ? fresh(structuredClone(m), "p") : ORIGIN;
  const put = (x: string) => (x === ORIGIN ? stand : x);

  const constraints: InsertedConstraint[] = [], dimensions: CopiedDimension[] = [], outside: { curve: string; outside: string }[] = [], left: { id: string; type: string; why: string }[] = [];
  const values = writtenValues(stored, sketch);
  for (const k of m.constraints) {
    const refs = constraintRefs(k.kind), all = [...refs.points, ...refs.curves], among = all.filter((x) => has.has(x));
    if (!among.length) continue;
    const leave = (why: string) => void left.push({ id: k.id, type: k.kind.kind, why });
    if (among.length < all.length) {
      if (k.kind.kind === "equal") outside.push(has.has(k.kind.a) ? { curve: k.kind.a, outside: k.kind.b } : { curve: k.kind.b, outside: k.kind.a });
      if (!all.some((x) => axes.has(x))) leave(k.kind.kind === "equal" ? "it holds again only in this sketch" : "it reaches outside what was copied");
    } else if (k.kind.kind === "fix") leave("a copy is free to move");
    else if (isDimension(k.kind)) {
      const d = dimensionSaid(k.kind);
      if (!d || !("value" in k.kind)) {
        leave("the copies of an offset are plain curves: offset the copies again (sketch.offset) to have them follow");
        continue;
      }
      const angle = isAngle(k.kind), is = k.kind.value * (angle ? DEG : 1), set = values.get(k.id), note = annotationRow(k, angle);
      const value = k.driven || set === undefined ? is : k.scaled !== undefined && k.scaled !== 1 ? `(${set}) * ${k.scaled}` : set;
      dimensions.push({ ...d, value, is, ...(k.driven ? { driven: true } : {}), ...(k.textAt ? { text_at: [k.textAt[0], k.textAt[1]] } : {}), ...(Object.keys(note).length ? { annotation: note } : {}) });
    } else if (INSERTED.has(k.kind.kind)) {
      const { kind, ...of } = k.kind;
      constraints.push({ type: kind as InsertedConstraintType, ...of } as InsertedConstraint);
    } else leave(k.kind.kind === "point_along" ? "it is a share of a curve's length: divide the copy again (sketch.point.divide)" : "the copies of a pattern are plain curves");
  }

  // A curve sized here already, by a dimension on it or on a curve it equals here, would be sized twice by an outside one.
  const sized = new Set(dimensions.flatMap((d) => (!d.driven && d.entities.length === 1 && d.type !== "angle" ? [d.entities[0]!] : [])));
  for (let more = sized.size > 0; more; ) {
    const size = sized.size;
    for (const c of constraints) if (c.type === "equal" && (sized.has(c.a!) || sized.has(c.b!))) sized.add(c.a!).add(c.b!);
    more = sized.size > size;
  }
  const again = outside.filter((e) => !sized.has(e.curve));

  const at = [...points].map((q) => pointById(m, q).pos), { lo, hi } = boxOf(m, kept, onOrigin ? [...at, [0, 0]] : at);
  return ok({
    fragment: {
      sketch,
      points: [...(onOrigin ? [{ id: stand, at: [0, 0] as Vec2 }] : []), ...[...points].map((q, i) => ({ id: q, at: [at[i]![0], at[i]![1]] as Vec2 }))],
      curves: kept.map(said).map((c) => renamed(c, put)),
      constraints,
      dimensions,
      ...(groups.length ? { groups: groups.map((g) => ({ curves: [...g.curves], ...(g.name !== undefined ? { name: g.name } : {}), scale: g.scale })) } : {}),
      ...(again.length ? { equal_outside: again } : {}),
    },
    center: [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2],
    size: [hi[0]! - lo[0]!, hi[1]! - lo[1]!],
    left_behind: left,
  });
}

/** The box around curves and points, in the sketch's coordinates. */
function boxOf(m: SketchModel, curves: readonly SketchCurve[], points: readonly Vec2[]): { lo: number[]; hi: number[] } {
  const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  const meet = (q: readonly number[]) => [0, 1].forEach((i) => { (lo[i] = Math.min(lo[i]!, q[i]!)), (hi[i] = Math.max(hi[i]!, q[i]!)); });
  points.forEach(meet);
  for (const c of curves) if (c.type !== "line" || c.lineType !== "infinite") curvePolyline(m as unknown as SketchView, c).forEach(meet);
  return { lo, hi };
}

/** A curve of a fragment on points of other names. */
function renamed<C extends InsertedCurve>(c: C, to: (id: string) => string): C {
  switch (c.type) {
    case "line": return { ...c, start: to(c.start), end: to(c.end) };
    case "circle": return { ...c, center: to(c.center) };
    case "arc": return { ...c, center: to(c.center), start: to(c.start), end: to(c.end) };
    case "ellipse": return { ...c, center: to(c.center), major: to(c.major) };
    case "spline": return { ...c, points: c.points.map(to), ...(c.handles ? { handles: c.handles.map(to) } : {}) };
    default: return c;
  }
}

export interface PasteSketchParams {
  readonly entities?: readonly string[];
  readonly from?: string;
  readonly cut?: boolean;
  readonly fragment?: Fragment;
  readonly at?: Vec2;
  readonly translate?: Vec2;
  readonly values?: "expressions" | "numbers";
  readonly sketch?: string;
}

const PREFIX: Readonly<Record<InsertedCurve["type"], string>> = { line: "l", circle: "c", arc: "a", ellipse: "e", spline: "s" };

/** Draws a fragment, or a copy of curves of a sketch, in a sketch; with `cut` the originals go. */
export function pasteSketch(h: AgentHost, p: PasteSketchParams, meta: Meta): Result<OpResult> {
  const id = "sketch.paste", { state, folded } = h.now();
  const names = new Map(folded.steps.filter((s) => state.sketches.has(s.stepId)).map((s) => [s.stepId, folded.labels?.get(s.stepId) ?? (s.params["name"] as string | undefined) ?? s.stepId] as const));
  const find = (key: string | undefined, pointer: string): Result<string> => {
    const found = key === undefined ? state.openSketch : state.sketches.has(key) ? key : [...names].find(([, name]) => name === key)?.[0];
    return found ? ok(found) : fail(key === undefined ? disabled(id, "no sketch is being edited", "`sketch`, or sketch.create first") : badParams(id, pointer, `a sketch of the design, by step id or name (${[...names.values()].slice(0, 20).join(", ") || "it has none"})`, key));
  };
  const into = find(p.sketch, "/sketch");
  if (!into.ok) return into;
  let fragment = p.fragment, source: string | undefined, left: Copied["left_behind"] = [];
  if (p.entities) {
    const from = find(p.from ?? into.value, "/from");
    if (!from.ok) return from;
    source = from.value;
    if (source === into.value && !p.at && !p.translate) return fail(badParams(id, "/translate", "`at` or `translate`: in the sketch they come from the copies would lie on the originals", undefined));
    const c = copied(id, state, h.stored(), source, p.entities);
    if (!c.ok) return c;
    ({ fragment } = c.value), (left = c.value.left_behind);
  }
  const f = fragment!;
  const target = state.sketches.get(into.value)!.model;

  // Names of this sketch's own for all it brings.
  const scratch = structuredClone(target), ids: Record<string, string> = {};
  for (const q of f.points) ids[q.id] = fresh(scratch, "p");
  for (const c of f.curves) ids[c.id] = fresh(scratch, PREFIX[c.type]);
  const stranger = [...f.curves.flatMap((c) => insertedPoints(c)), ...f.constraints.flatMap((k) => Object.entries(k).flatMap(([key, v]) => (key === "type" ? [] : [v as string]))), ...f.dimensions.flatMap((d) => [...d.entities, ...(d.far ?? [])]), ...(f.groups ?? []).flatMap((g) => g.curves)].find((x) => !Object.hasOwn(ids, x));
  if (stranger !== undefined) return fail(badParams(id, "/fragment", "points and curves the fragment itself has: everything in it names them by their ids", stranger));
  const to = (x: string) => ids[x]!;
  const curves = f.curves.map((c) => ({ ...renamed(c, to), id: to(c.id) }));
  const center = p.at ? middleOf(f.points.map((q) => ({ id: to(q.id), at: q.at })), curves) : [0, 0];
  const by: Vec2 = p.at ? [p.at[0] - center[0]!, p.at[1] - center[1]!] : (p.translate ?? [0, 0]);
  const moved = (q: Vec2): Vec2 => [q[0] + by[0], q[1] + by[1]];
  const points = f.points.map((q) => ({ id: to(q.id), at: moved(q.at) }));
  const constraints = f.constraints.map((k) => Object.fromEntries(Object.entries(k).map(([key, v]) => [key, key === "type" ? v : to(v as string)])));
  const same = f.sketch === into.value && p.cut !== true;
  for (const e of same ? (f.equal_outside ?? []) : []) if (target.curves.some((c) => c.id === e.outside) && Object.hasOwn(ids, e.curve)) constraints.push({ type: "equal", a: to(e.curve), b: e.outside });

  return h.unit(meta, (next) => {
    const sketch = { sketch: into.value };
    const all: OpResult[] = [];
    const run = (command: string, params: Record<string, unknown>, pointer: string): Result<OpResult> | null => {
      const r = h.execute(command, params, next());
      if (!r.ok) return fail(withContext(r.error, { command, pointer_in_fragment: pointer }));
      all.push(r.value);
      return null;
    };
    // A finished sketch is opened for its part and finished again, and the one that was being edited is so at the end.
    const open = (sketch: string | null): Result<OpResult> | null => {
      const now = h.now().state.openSketch;
      if (now === sketch) return null;
      return (now ? run("sketch.finish", {}, "") : null) ?? (sketch ? run("sketch.edit", { sketch }, "") : null);
    };
    // The originals go first, so that what they held is free.
    const gone = (p.cut === true ? (open(source!) ?? run("sketch.delete", { entities: cutOf(state.sketches.get(source!)!.model, p.entities!), sketch: source }, "/curves")) : null) ?? open(into.value);
    if (gone) return gone;
    const drawn = run("sketch.insert_geometry", { ...(points.length ? { points } : {}), ...(curves.length ? { curves } : {}), ...(constraints.length ? { constraints } : {}), ...sketch }, "/curves");
    if (drawn) return drawn;
    const dimensions: { id: string; value: string | number; driven: boolean }[] = [];
    for (const [i, d] of f.dimensions.entries()) {
      const value = p.values === "numbers" ? d.is : d.value;
      const bad = run("sketch.dimension", { entities: d.entities.map(to), type: d.type, ...(d.driven ? { driven: true } : { value, scale_sketch: false }), ...(d.reading ? { reading: d.reading } : {}), ...(d.far ? { far: d.far.map(to) } : {}), ...(d.text_at ? { text_at: moved(d.text_at) } : {}), ...sketch }, `/dimensions/${i}`);
      if (bad) return bad;
      const k = all.at(-1)!.created?.dimensions[0];
      if (k === undefined) continue;
      dimensions.push({ id: k, value, driven: d.driven === true });
      const noted = d.annotation ? run("sketch.dimension_tolerance", { dimension: k, ...d.annotation, ...sketch }, `/dimensions/${i}/annotation`) : null;
      if (noted) return noted;
    }
    const groups: string[] = [];
    for (const [i, g] of (f.groups ?? []).entries()) {
      const bad = run("sketch.group.make", { curves: g.curves.map(to), ...(g.name !== undefined ? { name: g.name } : {}), ...(g.scale ? { scale: g.scale } : {}), ...sketch }, `/groups/${i}`);
      if (bad) return bad;
      groups.push((all.at(-1) as unknown as { group: string }).group);
    }
    const shut = open(state.openSketch);
    if (shut) return shut;
    const r = h.reply(meta, state, into.value), made = all.flatMap((x) => (x.created ? [x.created] : []));
    const created = { points: made.flatMap((x) => x.points), curves: made.flatMap((x) => x.curves), constraints: made.flatMap((x) => x.constraints), dimensions: made.flatMap((x) => x.dimensions) };
    const warnings = [...new Set([...(r.warnings ?? []), ...all.flatMap((x) => x.warnings ?? [])])];
    return ok({ ...r, ...(warnings.length ? { warnings } : {}), created, sketch: into.value, ids, translate: by, dimensions, groups, left_behind: left, cut: p.cut === true } as unknown as OpResult);
  });
}

/** What a cut takes out: the curves, and the points named by themselves that no other curve is drawn on. */
function cutOf(m: SketchModel, entities: readonly string[]): string[] {
  const curves = entities.filter((e) => m.curves.some((c) => c.id === e)), rest = new Set(m.curves.filter((c) => !curves.includes(c.id)).flatMap(curvePoints));
  const points = entities.flatMap((e) => (curves.includes(e) ? [] : [resolvePoint(m, e)!])).filter((q) => !rest.has(q) && !m.curves.some((c) => curves.includes(c.id) && curvePoints(c).includes(q)));
  return [...curves, ...new Set(points)];
}

const insertedPoints = (c: InsertedCurve): readonly string[] => (c.type === "line" ? [c.start, c.end] : c.type === "arc" ? [c.center, c.start, c.end] : c.type === "circle" ? [c.center] : c.type === "ellipse" ? [c.center, c.major] : [...c.points, ...(c.handles ?? [])]);

/** The middle of a fragment's box, as sketch.copy answers it. One that cannot be drawn goes by its points: drawing it says
 *  what is wrong. */
function middleOf(points: readonly (InsertedPoint & { readonly id: string })[], curves: readonly InsertedCurve[]): Vec2 {
  const at = points.map((q) => q.at), m = emptySketch();
  let box = boxOf(m, [], at);
  try {
    insertGeometry(m, { points, curves });
    box = boxOf(m, m.curves, at);
  } catch {
    // As above.
  }
  return [(box.lo[0]! + box.hi[0]!) / 2, (box.lo[1]! + box.hi[1]!) / 2];
}

// The select commands (docs/plans/2026-12-27-selection-tools.md; upstream crates/engine/src/cmd/edit.rs select_set,
// select_all, select_invert, select_boundary, select_edge_loop, select_parallel_edges, select_sharp_edges and
// select_same_look at 0b976da3): what each makes of the selection it finds. Pure, with no DOM and no store: the tab runs
// them on the user's selection (src/ui/select.ts), and a runtime with no tab on one the agent keeps (headless.ts). None
// is a step of the design or of its undo history. A refusal leaves the selection as it was. What the rules need of a
// body's edges and faces comes from the kernel (inspect.edges).

import { cross, dot, sub } from "../geom/vec3.js";
import type { Vec3 } from "../kernel/types.js";
import type { EdgesResult } from "../ops/commands/inspect.edges.js";
import type { BodyView, Snapshot } from "../runtime/protocol.js";
import { curvePoints, ORIGIN } from "../sketch/model.js";
import { pickKey, type ProfilePick } from "../sketch/profiles.js";
import type { Sel } from "./sel.js";
import { isRecord } from "../util/json.js";
import { placeExists } from "./places.js";
import { resolveRef } from "./refs.js";
import { SelectRefused, type SelectRule } from "./selectNames.js";
import type { ViewScene } from "./scene.js";
import { hasPart } from "./sketchNames.js";

/** The most items a selection lists (upstream MAX_SELECTION). */
export const MAX_SELECTION = 10_000;
/** Faces whose normals turn by no more than this across an edge meet smoothly: it is never sharp (upstream TANGENT_DEG). */
const TANGENT_DEG = 1;
/** The angle Select Sharp Edges takes when none is given (upstream SHARP_DEG). */
export const SHARP_DEG = 30;
/** Straight edges this close in direction are parallel (upstream cad_geom PARALLEL_ANGLE), in degrees. */
const PARALLEL_DEG = 0.01;

export interface SelectContext {
  readonly scene: ViewScene & { readonly snapshot: Snapshot };
  readonly selection: readonly Sel[];
  /** How a body's edges and faces hang together (the inspect.edges read). */
  readonly edges: (body: string) => Promise<EdgesResult>;
}

export interface Selected {
  readonly selection: readonly Sel[];
  /** What the command answers beside `selected`. */
  readonly reply: Readonly<Record<string, unknown>>;
}

/** An item's key: two items with one key are the same. */
export const selKey = (x: Sel): string => JSON.stringify(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)));

/** `items` added to `had`, each once. */
function joined(had: readonly Sel[], items: readonly Sel[]): Sel[] {
  const out = new Map(had.map((x) => [selKey(x), x]));
  for (const x of items) if (!out.has(selKey(x))) out.set(selKey(x), x);
  return [...out.values()];
}

/** What Select All selects in `snap`, with `hidden` the bodies hidden in the browser. */
export function selectAllItems(snap: Pick<Snapshot, "sketches" | "state" | "bodies">, hidden: ReadonlySet<string>): Sel[] {
  const sk = snap.sketches.find((k) => k.stepId === snap.state.activeSketch);
  if (sk) {
    const own = sk.curves.filter((c) => c.link === undefined);
    const onCurve = new Set(own.flatMap(curvePoints));
    const lone = sk.points.filter((p) => p.link === undefined && !p.text && p.id !== ORIGIN && !onCurve.has(p.id));
    return [...own.map((c): Sel => ({ kind: "skcurve", id: c.id })), ...lone.map((p): Sel => ({ kind: "skpoint", id: p.id }))];
  }
  return snap.bodies.filter((b) => b.placement === undefined && !hidden.has(b.name)).map((b): Sel => ({ kind: "body", body: b.name }));
}

/** Runs one of SELECT_RULES. */
export async function runSelect(id: SelectRule, params: Readonly<Record<string, unknown>>, ctx: SelectContext): Promise<Selected> {
  switch (id) {
    case "select.set": {
      only(params, "select.set", ["items", "add"]);
      const items = params["items"] ?? [];
      if (!Array.isArray(items)) throw new SelectRefused("items must be a list", "/params/items");
      if (items.length > MAX_SELECTION) throw new SelectRefused("too many items", "/params/items");
      const add = flagOf(params, "add");
      const named = items.flatMap((x, i) => selectionItem(x, `/params/items/${i}`, ctx));
      return { selection: joined(add ? ctx.selection : [], named), reply: {} };
    }
    case "select.clear":
      only(params, "select.clear", []);
      return { selection: [], reply: {} };
    case "select.all": {
      only(params, "select.all", []);
      const all = selectAllItems(ctx.scene.snapshot, ctx.scene.hiddenBodies);
      if (all.length > MAX_SELECTION && all[0]!.kind !== "body") throw new SelectRefused("too many items");
      return { selection: all, reply: {} };
    }
    case "select.invert":
      only(params, "select.invert", []);
      return { selection: inverted(ctx), reply: {} };
    case "select.boundary":
      return boundary(params, ctx);
    case "select.edge_loop":
      return edgeLoop(params, ctx);
    case "select.parallel_edges":
      return parallelEdges(params, ctx);
    case "select.sharp_edges":
      return sharpEdges(params, ctx);
    case "select.same_look":
      return { selection: sameLook(params, ctx), reply: {} };
  }
}

// ---- parameters ----

function only(p: Readonly<Record<string, unknown>>, id: string, keys: readonly string[]): void {
  const extra = Object.keys(p).find((k) => !keys.includes(k));
  if (extra !== undefined) throw new SelectRefused(keys.length ? `unknown field \`${extra}\`, expected ${keys.map((k) => `\`${k}\``).join(", ")}` : `${id} takes no parameters`, `/params/${extra}`);
}

function flagOf(p: Readonly<Record<string, unknown>>, k: string): boolean {
  const v = p[k] ?? false;
  if (typeof v !== "boolean") throw new SelectRefused(`\`${k}\` must be true or false`, `/params/${k}`);
  return v;
}

function nameOf(p: Readonly<Record<string, unknown>>, k: string): string | null {
  const v = p[k] ?? null;
  if (v !== null && (typeof v !== "string" || v === "")) throw new SelectRefused(`\`${k}\` must be a body's name`, `/params/${k}`);
  return v;
}

const isIndex = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

function indexOf(p: Readonly<Record<string, unknown>>, k: string): number | null {
  const v = p[k] ?? null;
  if (v !== null && !isIndex(v)) throw new SelectRefused(`\`${k}\` must be an index, 0 or above`, `/params/${k}`);
  return v;
}

/** The body called `name` at its first place. */
function bodyNamed(name: string, ctx: SelectContext, pointer: string, what = `no body \`${name}\``): BodyView {
  const b = ctx.scene.snapshot.bodies.find((x) => x.name === name && x.placement === undefined);
  if (!b) throw new SelectRefused(what, pointer);
  return b;
}

const edgeItem = (body: string) => (index: number): Sel => ({ kind: "edge", body, index });

// ---- select.set's items ----

const PLANES = ["XY", "XZ", "YZ"], AXES = ["X", "Y", "Z"];

/** {sketch, curve | point}, as a command's ref names a part of a finished sketch, or {sketch, id}, as a picture's label
 *  names one (labels.ts). */
function partRef(x: Readonly<Record<string, unknown>>, sketches: Snapshot["sketches"]): Record<string, unknown> | null {
  if (typeof x["sketch"] === "string" && typeof x["id"] === "string") {
    const point = sketches.find((k) => k.stepId === x["sketch"])?.points.some((p) => p.id === x["id"]);
    return { type: `external_sketch_${point ? "point" : "curve"}`, sketch: x["sketch"], id: x["id"] };
  }
  const kind = (["curve", "point"] as const).find((k) => typeof x[k] === "string");
  return kind && typeof x["sketch"] === "string" ? { type: `external_sketch_${kind}`, sketch: x["sketch"], id: x[kind] } : null;
}

/** What one of select.set's items names: in upstream's form ({type, body, index | point}, {type: "body", name}, {type:
 *  "feature" | "sketch_curve" | …, id}, {type: "profile", sketch, index}, {type: "occurrence", path}), as selection.get
 *  lists it ({kind, …}), or a reference as the commands take it (a body's name, {step, role}, {sketch}, {sketch, curve |
 *  point}). A reference two bodies answer to names both. */
function selectionItem(x: unknown, at: string, ctx: SelectContext): Sel[] {
  const snap = ctx.scene.snapshot;
  const type = isRecord(x) ? (x["type"] ?? x["kind"]) : undefined;
  if (!isRecord(x) || typeof type !== "string") {
    const part = isRecord(x) ? partRef(x, snap.sketches) : null;
    if (part) return selectionItem(part, at, ctx);
    const found = resolveRef(x, ctx.scene);
    if (!found.length) throw new SelectRefused(typeof x === "string" ? `no body \`${x}\`` : "the reference names nothing in the design now", at);
    return found.map((f): Sel => (f.kind === "sketch" ? { kind: "sketch", step: f.step } : f));
  }
  const text = (k: string): string => {
    const v = x[k];
    if (typeof v !== "string" || v === "") throw new SelectRefused(`a ${type} needs \`${k}\``, `${at}/${k}`);
    return v;
  };
  const known = <T extends Sel>(is: boolean, sel: T, what: string): Sel[] => {
    if (!is) throw new SelectRefused(what, at);
    return [sel];
  };
  const open = snap.sketches.find((k) => k.stepId === snap.state.activeSketch);
  const finishedPart = (curve: boolean): Sel[] => {
    const step = text("sketch"), key = text("id"), k = snap.sketches.find((s) => s.stepId === step);
    if (!k) throw new SelectRefused(`no sketch \`${step}\``, `${at}/sketch`);
    const sel: Sel = k === open ? { kind: curve ? "skcurve" : "skpoint", id: key } : { kind: curve ? "excurve" : "expoint", sketch: step, id: key };
    return known(hasPart(k, curve ? "curve" : "point", key), sel, `sketch \`${step}\` has no ${curve ? "curve" : "point"} \`${key}\``);
  };
  switch (type) {
    case "body": {
      const name = typeof x["name"] === "string" ? x["name"] : text("body");
      return [{ kind: "body", body: bodyNamed(name, ctx, at).name }];
    }
    case "face":
    case "edge":
    case "vertex": {
      const b = bodyNamed(text("body"), ctx, `${at}/body`);
      const missing = () => new SelectRefused(`no ${type} of \`${b.name}\` at the given index or point`, at);
      const count = (type === "face" ? b.faces : type === "edge" ? b.edges : (b.vertices ?? [])).length;
      const index = x["index"], point = x["point"], ref = x["ref"];
      if (isRecord(ref)) {
        // As selection.get gave it: by its reference, for a change since may have numbered another so.
        const found = resolveRef({ [type]: ref }, ctx.scene).flatMap((f) => (f.kind === type && f.body === b.name ? [f] : []));
        const [sel] = found.length > 1 ? found.filter((f) => f.index === index) : found;
        if (!sel) throw new SelectRefused(`the ${type} of \`${b.name}\` this names is gone: select it anew`, at);
        return [sel];
      }
      if (index !== undefined && index !== null) {
        if (!isIndex(index) || index >= count) throw missing();
        return [{ kind: type, body: b.name, index }];
      }
      if (!(Array.isArray(point) && point.length === 3 && point.every((v) => typeof v === "number" && Number.isFinite(v)))) throw new SelectRefused(`a ${type} needs an index or a finite point`, at);
      const near = nearest(b, type, point as unknown as Vec3, ctx.scene);
      if (near === null) throw missing();
      return [{ kind: type, body: b.name, index: near }];
    }
    case "feature":
    case "sketch": {
      const step = typeof x["step"] === "string" ? x["step"] : text("id");
      return known(type === "sketch" ? snap.sketches.some((k) => k.stepId === step) : snap.steps.some((s) => s.stepId === step && !s.retracted), { kind: type, step }, `no ${type} \`${step}\``);
    }
    case "occurrence": {
      const path = x["path"];
      if (!Array.isArray(path) || !path.length || !path.every((id) => typeof id === "string")) throw new SelectRefused("an occurrence needs `path`, the occurrence ids from the top down", `${at}/path`);
      return known(placeExists(path as string[], snap), { kind: "occurrence", path: path as string[] }, `no component stands at \`${path.join("/")}\``);
    }
    case "profile": {
      const step = text("sketch"), index = x["index"], k = snap.sketches.find((s) => s.stepId === step);
      if (!k) throw new SelectRefused(`no sketch \`${step}\``, `${at}/sketch`);
      const given = x["profile"];
      if (given !== undefined && given !== null) {
        if (!isRecord(given) || !(Array.isArray(given["curves"]) || Array.isArray(given["point"]))) throw new SelectRefused("a profile's `profile` is {curves} or {point}, as selection.get gives it", `${at}/profile`);
        // As selection.get gave it: by its curves, for the sketch may have changed its list since.
        const key = pickKey(given as unknown as ProfilePick), now = k.profiles.findIndex((p) => pickKey(p.pick) === key);
        return known(now >= 0, { kind: "region", sketch: step, index: now }, `the profile of sketch \`${step}\` this names is gone: select it anew`);
      }
      if (!isIndex(index)) throw new SelectRefused("a profile needs its index in the sketch, 0 or above", `${at}/index`);
      return known(index < k.profiles.length, { kind: "region", sketch: step, index }, `sketch \`${step}\` has no profile ${index}: it has ${k.profiles.length}`);
    }
    case "external_sketch_curve":
    case "external_sketch_point":
      return finishedPart(type === "external_sketch_curve");
    case "sketch_curve":
    case "sketch_point":
    case "sketch_constraint":
    case "sketch_midpoint": {
      if (typeof x["sketch"] === "string" && x["sketch"] !== open?.stepId && (type === "sketch_curve" || type === "sketch_point")) return finishedPart(type === "sketch_curve");
      const key = text("id");
      if (!open) throw new SelectRefused("no sketch is open", at);
      const kind = ({ sketch_curve: "skcurve", sketch_point: "skpoint", sketch_constraint: "skcons", sketch_midpoint: "skmid" } as const)[type];
      const there = kind === "skpoint" ? hasPart(open, "point", key) : kind === "skcurve" ? hasPart(open, "curve", key) : kind === "skcons" ? open.constraints.some((c) => c.id === key) : open.curves.some((c) => c.id === key && c.type === "line");
      return known(there, { kind, id: key }, `the open sketch has no ${type.slice(7)} \`${key}\``);
    }
    // Of the origin by name, or construction geometry by its step id or name.
    case "plane":
    case "axis":
    case "point":
    case "construction_point": {
      const kind = type === "plane" ? "cplane" : type === "axis" ? "caxis" : "cpoint";
      const made = (kind === "cplane" ? snap.planes : kind === "caxis" ? snap.axes : snap.points) ?? [], what = type.replace("_", " ");
      const step = x["step"];
      if (typeof step === "string") return known(made.some((p) => p.id === step), { kind, step }, `no ${what} \`${step}\``);
      const name = text("name");
      if (type === "plane" && PLANES.includes(name)) return [{ kind: "plane", name: name as "XY" }];
      if (type === "axis" && AXES.includes(name)) return [{ kind: "axis", name: name as "X" }];
      const found = made.find((p) => p.id === name) ?? made.find((p) => p.name === name);
      return known(found !== undefined, { kind, step: found?.id ?? name }, `no ${what} \`${name}\``);
    }
    case "origin":
      return [{ kind: "origin" }];
    case "canvas": {
      const key = text("id");
      return known(snap.state.canvases?.some((c) => c.id === key) ?? false, { kind: "canvas", id: key }, `no canvas \`${key}\``);
    }
    case "joint": {
      const key = text("id");
      return known((snap.state.joints ?? []).some((j) => j.id === key), { kind: "joint", id: key }, `no joint \`${key}\`: joint.list gives the ids`);
    }
    case "component": {
      const key = text("id");
      return known(key === "root" || (snap.state.components ?? []).some((c) => c.id === key), { kind: "component", id: key }, `no component \`${key}\``);
    }
    default:
      throw new SelectRefused(`unknown item type \`${type}\``, at);
  }
}

function toSegment(p: Vec3, a: Vec3, b: Vec3): number {
  const u = sub(b, a), w = sub(p, a), uu = dot(u, u), t = uu > 0 ? Math.max(0, Math.min(1, dot(w, u) / uu)) : 0;
  return Math.hypot(w[0] - u[0] * t, w[1] - u[1] * t, w[2] - u[2] * t);
}

function toTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const n = cross(sub(b, a), sub(c, a)), long = Math.hypot(...n);
  const inside = long > 0 && [[a, b], [b, c], [c, a]].every(([s, e]) => dot(cross(sub(e!, s!), sub(p, s!)), n) >= 0);
  return inside ? Math.abs(dot(sub(p, a), n)) / long : Math.min(toSegment(p, a, b), toSegment(p, b, c), toSegment(p, c, a));
}

/** The face, edge or corner of `b` at `p`, by index: the nearest within a pick's reach, two thousandths of the body's size
 *  (upstream's edge_chord; the display mesh stands in for the exact curves and faces), or null. */
function nearest(b: BodyView, kind: "face" | "edge" | "vertex", p: Vec3, scene: ViewScene): number | null {
  const mesh = scene.meshes.get(b.meshId);
  const box = scene.snapshot?.state.bodies.find((x) => x.name === b.name)?.measures.bbox;
  const reach = Math.max((box ? Math.hypot(...sub(box.max, box.min)) : 1) * 2e-3, 1e-3);
  let best = reach, at: number | null = null;
  const consider = (index: number, d: number) => {
    if (d < best || (at === null && d <= best)) (best = d), (at = index);
  };
  if (kind === "vertex") (b.vertices ?? []).forEach((v, k) => consider(k, Math.hypot(...sub(v.point, p))));
  else if (mesh && kind === "face") {
    const v = (i: number): Vec3 => [mesh.positions[3 * i]!, mesh.positions[3 * i + 1]!, mesh.positions[3 * i + 2]!];
    mesh.faces.forEach((f, k) => {
      for (let i = f.start; i + 2 < f.start + f.count; i += 3) consider(k, toTriangle(p, v(mesh.indices[i]!), v(mesh.indices[i + 1]!), v(mesh.indices[i + 2]!)));
    });
  } else if (mesh) {
    const v = (i: number): Vec3 => [mesh.lines[3 * i]!, mesh.lines[3 * i + 1]!, mesh.lines[3 * i + 2]!];
    mesh.edges.forEach((e, k) => {
      for (let i = e.start; i + 1 < e.start + e.count; i += 2) consider(k, toSegment(p, v(i), v(i + 1)));
    });
  }
  return at;
}

// ---- the rules ----

/** Invert Selection (#18107): faces and edges swap for the others of their bodies, bodies for the other shown bodies; a
 *  body selected with faces or edges of it is where they invert; other items stay. */
function inverted(ctx: SelectContext): Sel[] {
  const picked = { face: new Map<string, Set<number>>(), edge: new Map<string, Set<number>>() };
  const bodies = new Set<string>(), kept: Sel[] = [];
  for (const x of ctx.selection) {
    if (x.kind === "face" || x.kind === "edge") picked[x.kind].set(x.body, (picked[x.kind].get(x.body) ?? new Set()).add(x.index));
    else if (x.kind === "body") bodies.add(x.body);
    else kept.push(x);
  }
  const invertedIn = (name: string) => picked.face.has(name) || picked.edge.has(name);
  for (const b of [...bodies]) if (invertedIn(b)) bodies.delete(b);
  if (!picked.face.size && !picked.edge.size && !bodies.size) throw new SelectRefused("select faces, edges or bodies to invert");
  const out = [...kept], firsts = ctx.scene.snapshot.bodies.filter((b) => b.placement === undefined);
  const push = (x: Sel) => {
    if (out.length >= MAX_SELECTION) throw new SelectRefused("too many items");
    out.push(x);
  };
  for (const kind of ["face", "edge"] as const) {
    for (const [name, had] of [...picked[kind]].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const b = firsts.find((x) => x.name === name);
      (kind === "face" ? b?.faces : b?.edges)?.forEach((_, index) => !had.has(index) && push({ kind, body: name, index }));
    }
  }
  if (bodies.size) for (const b of firsts) if (!bodies.has(b.name) && !invertedIn(b.name) && !ctx.scene.hiddenBodies.has(b.name)) push({ kind: "body", body: b.name });
  return out;
}

/** The last selected item `pick` answers for. */
function lastOf<T>(ctx: SelectContext, pick: (x: Sel) => T | null): T | null {
  for (let i = ctx.selection.length - 1; i >= 0; i--) {
    const v = pick(ctx.selection[i]!);
    if (v !== null) return v;
  }
  return null;
}

/** Select Boundary (#18098): the edges that bound one face of a set, or a body's free edges. */
async function boundary(p: Readonly<Record<string, unknown>>, ctx: SelectContext): Promise<Selected> {
  only(p, "select.boundary", ["body", "faces", "holes", "add"]);
  const add = flagOf(p, "add"), holes = flagOf(p, "holes"), given = p["faces"] ?? null;
  if (given !== null && !(Array.isArray(given) && given.every(isIndex))) throw new SelectRefused("`faces` must be a list of face indices", "/params/faces");
  let name = nameOf(p, "body"), faces = given as number[] | null;
  if (name === null) {
    if (faces) throw new SelectRefused("give body with faces", "/params/body");
    const picked = ctx.selection.flatMap((x) => (x.kind === "face" ? [x] : []));
    if (picked.some((x) => x.body !== picked[0]!.body)) throw new SelectRefused("select faces of one body");
    if (picked.length) (name = picked[0]!.body), (faces = picked.map((x) => x.index));
    else name = lastOf(ctx, (x) => (x.kind === "body" ? x.body : null));
    if (name === null) throw new SelectRefused("select faces or a body, or give body");
  }
  const b = bodyNamed(name, ctx, "/params/body");
  if (b.mesh) throw new SelectRefused(`\`${name}\` is a mesh body: it has no edge topology`, "/params/body");
  const topo = await ctx.edges(name);
  if (faces && !faces.length) throw new SelectRefused("faces is empty", "/params/faces");
  const outside = faces?.find((f) => f >= topo.faces.length);
  if (outside !== undefined) throw new SelectRefused(`no face ${outside} of \`${name}\``, "/params/faces");
  const set = [...new Set(faces ?? topo.faces.keys())].sort((x, y) => x - y);
  const { walks, isHole } = boundaryWalks(topo, set);
  if (!walks.length) throw new SelectRefused(faces ? `the faces of \`${name}\` have no boundary` : `\`${name}\` has no free edges`);
  const kept = !faces || holes ? walks : walks.filter((w) => !isHole(w));
  if (!kept.length) throw new SelectRefused(`the faces of \`${name}\` are bounded by holes only: give holes: true`);
  const edges = kept.flat();
  return { selection: capped(joined(add ? ctx.selection : [], edges.map(edgeItem(name)))), reply: { body: name, edges, loops: kept.length, holes_left: walks.length - kept.length } };
}

function capped(items: Sel[]): Sel[] {
  if (items.length > MAX_SELECTION) throw new SelectRefused("too many items");
  return items;
}

type Use = { readonly face: number; readonly loop: number; readonly at: number };

/** The closed walks round a face set (upstream boundary_walks): each edge with one use in the set is followed by the next
 *  round its face's loop, crossing edges inside the set to the face on their other side, so two loops that only meet in a
 *  corner are two walks. `isHole`: a walk made only of inner loops' edges. */
export function boundaryWalks(topo: Pick<EdgesResult, "faces">, set: readonly number[]): { walks: number[][]; isHole: (walk: readonly number[]) => boolean } {
  const uses = new Map<number, Use[]>();
  for (const face of set) topo.faces[face]!.loops.forEach((l, loop) => l.forEach((e, at) => uses.set(e, [...(uses.get(e) ?? []), { face, loop, at }])));
  const loopOf = (u: Use) => topo.faces[u.face]!.loops[u.loop]!;
  const next = (u: Use): Use => ({ ...u, at: (u.at + 1) % loopOf(u).length });
  const same = (a: Use, b: Use) => a.face === b.face && a.loop === b.loop && a.at === b.at;
  const limit = [...uses.values()].reduce((n, u) => n + u.length, 1);
  const seen = new Set<number>(), walks: number[][] = [];
  for (const [start, u] of [...uses].sort(([a], [b]) => a - b)) {
    if (u.length !== 1 || seen.has(start)) continue;
    const walk: number[] = [];
    let at = u[0]!;
    for (let i = 0; i < limit; i++) {
      const edge = loopOf(at)[at.at]!;
      if (seen.has(edge)) break;
      seen.add(edge), walk.push(edge);
      let n = next(at);
      for (let k = 0; k < limit; k++) {
        const both = uses.get(loopOf(n)[n.at]!)!;
        if (both.length !== 2) break;
        n = next(same(both[0]!, n) ? both[1]! : both[0]!);
      }
      // An edge three or more faces of the set use ends the walk.
      if (uses.get(loopOf(n)[n.at]!)!.length !== 1) break;
      at = n;
    }
    walks.push(walk);
  }
  return { walks, isHole: (walk) => walk.every((e) => uses.get(e)![0]!.loop > 0) };
}

/** Select Edge Loop (#18094): the loop of one of an edge's faces that holds it. */
async function edgeLoop(p: Readonly<Record<string, unknown>>, ctx: SelectContext): Promise<Selected> {
  only(p, "select.edge_loop", ["body", "edge", "face", "add"]);
  const add = flagOf(p, "add"), face = indexOf(p, "face");
  let name = nameOf(p, "body"), edge = indexOf(p, "edge");
  if ((name === null) !== (edge === null)) throw new SelectRefused("give body and edge together");
  if (name === null || edge === null) {
    const last = lastOf(ctx, (x) => (x.kind === "edge" ? x : null));
    if (!last) throw new SelectRefused("select an edge, or give body and edge");
    (name = last.body), (edge = last.index);
  }
  if (bodyNamed(name, ctx, "/params/body").mesh) throw new SelectRefused(`\`${name}\` is a mesh body: it has no edge loops`, "/params/body");
  const topo = await ctx.edges(name), wanted = edge;
  if (wanted >= topo.edges.length) throw new SelectRefused(`no edge ${wanted} of \`${name}\``, "/params/edge");
  const loops = topo.faces.flatMap((f, k) => {
    const loop = f.loops.find((l) => l.includes(wanted));
    return loop ? [{ face: k, loop, flat: f.flat, several: f.loops.length > 1 }] : [];
  });
  if (!loops.length) throw new SelectRefused(`edge ${wanted} of \`${name}\` bounds no face`);
  const chosen = face !== null ? loops.find((l) => l.face === face) : [...loops].sort((a, b) => Number(b.flat) - Number(a.flat) || Number(b.several) - Number(a.several) || a.face - b.face)[0];
  if (!chosen) throw new SelectRefused(`face ${face} of \`${name}\` is not one of edge ${wanted}'s faces`, "/params/face");
  const edges = [...new Set(chosen.loop)];
  return { selection: capped(joined(add ? ctx.selection : [], edges.map(edgeItem(name)))), reply: { face: chosen.face, edges } };
}

/** Select Parallel Edges (#18096): the body's straight edges that run along one, itself among them. */
async function parallelEdges(p: Readonly<Record<string, unknown>>, ctx: SelectContext): Promise<Selected> {
  only(p, "select.parallel_edges", ["body", "edge"]);
  const body = nameOf(p, "body"), edge = indexOf(p, "edge");
  const last = lastOf(ctx, (x) => (x.kind === "edge" && (body === null || x.body === body) ? x : null));
  if (edge === null && !last) throw new SelectRefused("select a straight edge, or name a `body` and an `edge`");
  const name = body !== null && edge !== null ? body : last?.body;
  if (name === undefined) throw new SelectRefused("name the `body` the edge is on", "/params/body");
  const index = edge ?? last!.index;
  if (bodyNamed(name, ctx, "/params/body").mesh) throw new SelectRefused(`\`${name}\` is a mesh body: parallel edges are found on solid bodies`, "/params/body");
  const { edges } = await ctx.edges(name);
  if (index >= edges.length) throw new SelectRefused(`\`${name}\` has no edge ${index}`, "/params/edge");
  const line = edges[index]!.line;
  if (!line) throw new SelectRefused(`edge ${index} of \`${name}\` is not straight`, "/params/edge");
  const along = sub(line[1], line[0]), most = Math.sin((PARALLEL_DEG * Math.PI) / 180);
  const found = edges.flatMap((e, k) => {
    if (!e.line) return [];
    const d = sub(e.line[1], e.line[0]);
    return Math.hypot(...cross(d, along)) <= most * Math.hypot(...d) * Math.hypot(...along) ? [k] : [];
  });
  return { selection: capped(found.map(edgeItem(name))), reply: {} };
}

/** Select Sharp Edges (#18105): the edges of solids across which the faces' normals turn by more than an angle. */
async function sharpEdges(p: Readonly<Record<string, unknown>>, ctx: SelectContext): Promise<Selected> {
  only(p, "select.sharp_edges", ["angle_deg", "body", "add", "convexity"]);
  const angle = p["angle_deg"] ?? SHARP_DEG, add = flagOf(p, "add"), body = nameOf(p, "body"), convexity = p["convexity"] ?? "any";
  if (typeof angle !== "number" || !(angle >= TANGENT_DEG && angle <= 179)) throw new SelectRefused("`angle_deg` must be 1…179 degrees", "/params/angle_deg");
  if (convexity !== "any" && convexity !== "convex" && convexity !== "concave") throw new SelectRefused("`convexity` must be convex, concave or any", "/params/convexity");
  const { snapshot, hiddenBodies } = ctx.scene;
  const bodies = body !== null ? [bodyNamed(body, ctx, "/params/body")] : snapshot.bodies.filter((b) => b.placement === undefined && !b.mesh && !hiddenBodies.has(b.name));
  if (body !== null && bodies[0]!.mesh) throw new SelectRefused(`\`${body}\` is a mesh body: sharp edges are found on solid bodies`, "/params/body");
  const items: Sel[] = [], unclassified: { body: string; edge: number }[] = [];
  for (const b of bodies) {
    const topo = await ctx.edges(b.name);
    if (!topo.closed) {
      if (body !== null) throw new SelectRefused(`\`${body}\` is a surface body: sharp edges are found on solid bodies`, "/params/body");
      continue;
    }
    topo.edges.forEach((e, k) => {
      // A right angle measured as 90.00000000000001 is no more than 90.
      if (e.turn_deg === null || !(e.turn_deg > angle + 1e-9) || e.turn_deg <= TANGENT_DEG) return;
      if (convexity !== "any") {
        if (e.convex === null) return void unclassified.push({ body: b.name, edge: k });
        if (e.convex !== (convexity === "convex")) return;
      }
      items.push(edgeItem(b.name)(k));
      if (items.length > MAX_SELECTION) throw new SelectRefused("more than 10,000 sharp edges: name a `body` or raise `angle_deg`");
    });
  }
  return { selection: joined(add ? ctx.selection : [], items), reply: unclassified.length ? { unclassified } : {} };
}

/** Select Same Look: the bodies that show the look of a body, or of one face of it. */
function sameLook(p: Readonly<Record<string, unknown>>, ctx: SelectContext): Sel[] {
  only(p, "select.same_look", ["body", "face"]);
  const given = nameOf(p, "body"), last = ctx.selection.at(-1);
  const name = given ?? (last?.kind === "body" || last?.kind === "face" ? last.body : null);
  if (name === null) throw new SelectRefused("select an object or face");
  const b = bodyNamed(name, ctx, "/params/body", "unknown object");
  const face = indexOf(p, "face") ?? (given === null && last?.kind === "face" ? last.index : null);
  if (face !== null && face >= b.faces.length) throw new SelectRefused("unknown face", "/params/face");
  const key = (look: unknown) => JSON.stringify(look ?? null);
  const look = key(b.looks?.faces.find(([k]) => k === face)?.[1] ?? b.looks?.body);
  /** The looks a body shows: its own unless every face has one, and its faces'. */
  const shows = (x: BodyView) => {
    const own = x.looks?.faces ?? [];
    return own.some(([, l]) => key(l) === look) || ((own.length < x.faces.length || !own.length) && key(x.looks?.body) === look);
  };
  const items = ctx.scene.snapshot.bodies.filter((x) => x.placement === undefined && shows(x)).map((x): Sel => ({ kind: "body", body: x.name }));
  if (items.length > MAX_SELECTION) throw new SelectRefused("too many objects");
  return items;
}

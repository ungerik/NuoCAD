// What the conversion of a solidcraft document keeps while it runs (docs/plans/2026-12-28-solidcraft-files.md): the step
// each feature became, the bodies, sketches and components by upstream's names and numbers, and how its expressions,
// planes and picks read in NuoCAD. ./convert.ts drives it and ./features.ts has one converter per kind of feature.
//
// Every step runs through PilotCadOps as a batch of one, so a step that is refused or does not build leaves nothing.

import { framePoint, IDENTITY_FRAME } from "../geom/frame.js";
import { applyDir, applyPoint, IDENTITY_MAT, invertRigid, isIdentityMat, mulMat, rigidPlacement, type Mat34 } from "../geom/placement.js";
import type { Frame, Vec3 } from "../geom/types.js";
import type { GeometryKernel } from "../kernel/types.js";
import { MAX_INTENT_CHARS } from "../log/document.js";
import { builtDesign, type OpResult, type PilotCadOps } from "../ops/cadops.js";
import { isObject, objects, strings, text, type Json, type SolidcraftFile } from "./file.js";
import { Picks, type PickRef } from "./picks.js";

export const ROOT = "root";

/** How the sketch solver (src/sketch/planegcs.ts) says that it ran out of memory, and that it does not take a sketch. */
const SOLVER_GONE = /sketch solver ran out of memory/, TOO_LARGE = /unknowns \(point coordinates and radii\)/;

/** A sketch is too large for the solver, which may have run out of memory on it and need a moment to start again. */
export class SolverGone extends Error {}

/** A feature that cannot be converted, and why, in a reader's words. */
export class LeftOut extends Error {}

export interface SketchMade {
  readonly step: string;
  readonly frame: Frame;
  /** NuoCAD's id of each upstream point and curve; one that is missing here was not drawn. */
  readonly ids: ReadonlyMap<string, string>;
}

/** NuoCAD's origin planes, whose axes are upstream's since format 6. */
const ORIGIN_FRAMES: Readonly<Record<string, Frame>> = {
  XY: IDENTITY_FRAME,
  XZ: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, -1], normal: [0, 1, 0] },
  YZ: { origin: [0, 0, 0], xDir: [0, 1, 0], yDir: [0, 0, 1], normal: [1, 0, 0] },
};
const PLANE_NAMES: Readonly<Record<string, string>> = { XY: "XY", TOP: "XY", XZ: "XZ", FRONT: "XZ", YZ: "YZ", RIGHT: "YZ" };

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const vec3 = (v: unknown): Vec3 | null => (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? [v[0] as number, v[1] as number, v[2] as number] : null);

export function frameFrom(plane: unknown): Frame | null {
  if (!isObject(plane)) return null;
  const origin = vec3(plane["origin"]), xDir = vec3(plane["x_dir"]), yDir = vec3(plane["y_dir"]);
  return origin && xDir && yDir ? { origin, xDir, yDir, normal: cross(xDir, yDir) } : null;
}
export const planeOfFrame = (f: Frame): { origin: Vec3; x_dir: Vec3; y_dir: Vec3 } => ({ origin: f.origin, x_dir: f.xDir, y_dir: f.yDir });

const near = (a: Vec3, b: Vec3, tolerance: number) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tolerance;
export const sameFrame = (a: Frame, b: Frame): boolean => near(a.origin, b.origin, 1e-5) && near(a.xDir, b.xDir, 1e-7) && near(a.yDir, b.yDir, 1e-7);

/** Upstream's matrices list columns, the translation last; NuoCAD's are rows of a 3×4. Null for one that is no rigid
 *  motion. */
export function matrixOf(columns: unknown): Mat34 | null {
  if (!Array.isArray(columns) || columns.length !== 4 || !columns.every((c) => Array.isArray(c) && c.length === 4)) return null;
  const c = columns as unknown[][];
  return rigidPlacement([0, 1, 2].flatMap((r) => [0, 1, 2, 3].map((k) => c[k]![r])), 1e-6);
}

export type Expression = number | string;

export class Context {
  readonly document: Json;
  readonly picks: Picks;
  /** The steps each feature became, by its id: none for a feature that is not there. */
  readonly steps = new Map<number, string[]>();
  readonly sketches = new Map<number, SketchMade>();
  /** Each upstream body's maker here: a body keeps it when it is renamed or changed. */
  readonly makers = new Map<string, string>();
  readonly components = new Map<number, string>([[0, ROOT]]);
  readonly features: readonly Json[];
  /** Upstream sketches too large for NuoCAD's solver, by feature id: they are drawn without what would have to be solved. */
  readonly unsolved = new Set<number>();
  /** How many pieces each body was in after the last step looked at, by the step that made the body; one where absent. */
  readonly pieces = new Map<string, number>();
  private readonly changes = new Map<string, Set<string>>();
  /** The parameters upstream keeps for the dimensions of its features (`d1`, `d2`…), whose expressions stand where they are
   *  used here. */
  private readonly own = new Map<string, string>();
  private operations = 0;
  /** The feature being converted. */
  current: Json = {};

  constructor(readonly file: SolidcraftFile, readonly ops: PilotCadOps, readonly kernel: GeometryKernel) {
    this.document = file.document;
    this.features = objects(file.document["features"]);
    this.picks = new Picks(kernel, ops, (f) => this.steps.get(f) ?? []);
    for (const p of objects(file.document["params"])) {
      const name = text(p["name"]);
      if (p["model"] === true && name !== undefined) this.own.set(name, String(p["expr"] ?? "0"));
    }
  }

  // Reporting.

  /** Notes that the feature being converted differs from upstream's, and how. */
  note(what: string, feature: Json = this.current): void {
    const name = nameOf(feature);
    const list = this.changes.get(name) ?? new Set();
    this.changes.set(name, list.add(what));
  }
  get changed(): { feature: string; what: string }[] {
    return [...this.changes].flatMap(([feature, list]) => [...list].map((what) => ({ feature, what })));
  }

  // Running steps.

  /** Runs a step, or throws LeftOut with the command's own reason. */
  run(command: string, params: Record<string, unknown>): OpResult {
    this.ops.setActiveComponent(this.component);
    const intent = `From solidcraft: ${nameOf(this.current)}`.slice(0, MAX_INTENT_CHARS);
    const r = this.ops.batch([{ command, params, intent }], { intent, expected_revision: this.ops.revision, operationId: `solidcraft-${++this.operations}` });
    if (!r.ok && (SOLVER_GONE.test(r.error.what) || (TOO_LARGE.test(r.error.what) && !this.unsolved.has(Number(this.current["id"]))))) throw new SolverGone();
    if (!r.ok) throw new LeftOut(r.error.what.replace(/^batch step 0 \([^)]*\): /, "").replace(/^step \S+ \([^)]*\) (?:is unbuildable|cannot be built): /, ""));
    this.done++;
    if (r.value.feature) {
      const id = this.current["id"];
      if (typeof id === "number") this.steps.set(id, [...(this.steps.get(id) ?? []), r.value.feature]);
      this.picks.known.add(r.value.feature);
    }
    return r.value;
  }

  /** A file of the design's in the new document's assets: its name for a step's `path`. */
  asset(bytes: Uint8Array): string {
    const r = this.ops.addAsset(bytes);
    if (!r.ok) throw new LeftOut(r.error.what);
    this.added.push(r.value.asset);
    return r.value.asset;
  }
  private readonly added: string[] = [];
  /** Lets go of the assets added: those no step names leave the document. */
  letGoOfAssets(): void {
    for (const a of this.added.splice(0)) this.ops.dropAsset(a);
  }

  /** How many steps stand. */
  private done = 0;
  /** Where the design stands now, for `backTo`. */
  get mark(): number {
    return this.done;
  }
  /** Takes back the last step; false when that is refused. */
  undo(): boolean {
    const r = this.ops.undo({ intent: "From solidcraft: taken back", expected_revision: this.ops.revision, operationId: `solidcraft-${++this.operations}` });
    if (!r.ok && SOLVER_GONE.test(r.error.what)) throw new SolverGone();
    if (r.ok) this.done--;
    return r.ok;
  }
  /** Takes back the steps of the current feature made since `mark`. */
  backTo(mark: number): void {
    while (this.done > mark && this.undo());
    const id = Number(this.current["id"]);
    this.steps.delete(id);
    this.sketches.delete(id);
    this.changes.delete(nameOf(this.current));
  }

  /** Runs a step, or gives its reason. */
  attempt(command: string, params: Record<string, unknown>): OpResult | string {
    try {
      return this.run(command, params);
    } catch (e) {
      if (e instanceof LeftOut) return e.message;
      throw e;
    }
  }

  /** Runs a step that makes bodies and takes their upstream names down, in order. */
  make(command: string, params: Record<string, unknown>, names: readonly (string | undefined)[] = this.bodyNames): OpResult {
    const named = names[0] !== undefined ? { ...params, name: names[0] } : params;
    let r = this.attempt(command, named);
    // The name may be one NuoCAD refuses or has given already: the body matters more.
    if (typeof r === "string" && names[0] !== undefined && /name/i.test(r)) r = this.attempt(command, params);
    if (typeof r === "string") throw new LeftOut(r);
    this.madeBodies(r, names);
    return r;
  }

  madeBodies(r: OpResult, names: readonly (string | undefined)[] = this.bodyNames): void {
    const bodies = builtDesign(this.ops).bodies;
    r.created_bodies.forEach((name, i) => {
      const maker = bodies.get(name)?.maker;
      if (maker !== undefined) this.makers.set(names[i] ?? name, maker);
    });
  }

  /** The names upstream gave the bodies the feature made; undefined for one it did not record. */
  get bodyNames(): (string | undefined)[] {
    const names = this.current["body_names"];
    return Array.isArray(names) ? names.map(text) : [];
  }

  // Components.

  get component(): string {
    return this.componentOf(this.current["component"]);
  }
  componentOf(id: unknown): string {
    return this.components.get(typeof id === "number" ? id : 0) ?? ROOT;
  }
  /** The first placement of the current feature's component, which its coordinates are read through. */
  get placement(): Mat34 {
    return this.component === ROOT ? IDENTITY_MAT : (this.ops.displayPlacements().first.get(this.component) ?? IDENTITY_MAT);
  }
  toWorld(p: Vec3): Vec3 {
    return applyPoint(this.placement, p);
  }
  dirToWorld(d: Vec3): Vec3 {
    return applyDir(this.placement, d);
  }
  get placed(): boolean {
    return !isIdentityMat(this.placement, 1e-12);
  }

  // Bodies.

  /** NuoCAD's name of an upstream body. */
  body(name: unknown): string {
    const found = typeof name === "string" ? this.findBody(name) : undefined;
    if (found === undefined) throw new LeftOut(`it uses the body ${JSON.stringify(name)}, which is not in the design`);
    return found;
  }
  findBody(name: string): string | undefined {
    const maker = this.makers.get(name);
    if (maker === undefined) return undefined;
    const bodies = builtDesign(this.ops).bodies;
    // Most bodies keep the name they were made with.
    if (bodies.get(name)?.maker === maker) return name;
    for (const [n, b] of bodies) if (b.maker === maker) return n;
    return undefined;
  }
  bodies(names: unknown): string[] {
    return [...new Set(strings(names).map((n) => this.body(n)))];
  }
  /** The steps of the features `ids`, for a command that takes the bodies of whole steps. */
  stepsOf(ids: unknown): string[] {
    return (Array.isArray(ids) ? ids : []).flatMap((id) => {
      const steps = this.steps.get(this.featureId(id) ?? -1);
      if (!steps?.length) throw new LeftOut(`it uses the feature ${this.describe(id)}, which is not in the design`);
      return steps.slice(-1);
    });
  }

  /** A feature by its id, or by its name as documents before format 40 write it. */
  featureId(v: unknown): number | undefined {
    if (typeof v === "number") return v;
    if (typeof v !== "string") return undefined;
    const by = (match: (name: string) => boolean) => this.features.find((f) => typeof f["name"] === "string" && match(f["name"]))?.["id"];
    const id = by((n) => n === v) ?? (/^\d+$/.test(v) ? Number(v) : by((n) => n.toLowerCase() === v.toLowerCase()));
    return typeof id === "number" ? id : undefined;
  }
  private describe(id: unknown): string {
    const f = this.features.find((x) => x["id"] === this.featureId(id));
    return f ? JSON.stringify(nameOf(f)) : String(id);
  }

  /** What a feature applies its shape to: `operation`, and the bodies where it does not make one of its own. */
  operation(): Record<string, unknown> {
    const x = this.current, op = text(x["operation"]) ?? "new_body";
    if (op === "new_body" || op === "new") return { operation: "new" };
    const targets = strings(x["targets"]), features = Array.isArray(x["target_features"]) ? x["target_features"] : [], participants = strings(x["participants"]);
    // Upstream makes a join that touches nothing a body of its own, and records its name.
    if (op === "join" && this.bodyNames.some((n) => n !== undefined && !this.makers.has(n))) return { operation: "new" };
    if (targets.length) return { operation: op, targets: this.bodies(targets) };
    if (features.length) return { operation: op, target_features: this.stepsOf(features) };
    if (participants.length && participants[0] !== "*") return { operation: op, targets: this.bodies(participants) };
    if (participants[0] === "*" || this.components.size === 1) return { operation: op, ...(op === "join" ? this.ownBodies("join") : {}) };
    return { operation: op, ...this.ownBodies(op) };
  }
  private ownBodies(op: string): Record<string, unknown> {
    const own = [...builtDesign(this.ops).bodies].filter(([, b]) => b.component === this.component && this.kernel.openEdges(b.body) === 0).map(([n]) => n);
    if (own.length) return { targets: own };
    if (op === "join") return { operation: "new" };
    throw new LeftOut("its component has no solid body it could apply to");
  }

  // Values.

  /** An upstream expression as a NuoCAD parameter: a plain number, or the expression with the parameters it reads. */
  expr(v: unknown): Expression {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v !== "string") throw new LeftOut("a value of it is missing");
    const e = v.trim().replace(/^=\s*/, "");
    if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(e)) return Number(e);
    return this.inlined(e, 0);
  }
  private inlined(e: string, depth: number): string {
    if (depth > 20) throw new LeftOut(`its value ${JSON.stringify(e.slice(0, 60))} reads itself`);
    return e.replace(/[\p{L}_][\p{L}\p{N}_.]*/gu, (name) => {
      const own = this.own.get(name);
      return own === undefined ? name : `(${this.inlined(own.trim().replace(/^=\s*/, ""), depth + 1)})`;
    });
  }
  /** The expression of the parameter upstream keeps for a dimension, or the name of a parameter of the design. */
  parameter(name: string): Expression {
    return this.own.has(name) ? this.expr(this.own.get(name)) : name;
  }

  /** What an expression comes to now, in mm or degrees. */
  num(v: unknown): number {
    const e = this.expr(v);
    if (typeof e === "number") return e;
    const r = this.ops.read("expr.evaluate", { expression: e });
    const value = r.ok ? (r.value as { readonly value?: unknown }).value : undefined;
    if (typeof value !== "number" || !Number.isFinite(value)) throw new LeftOut(`its value ${JSON.stringify(e.slice(0, 80))} cannot be worked out`);
    return value;
  }
  /** `num` for a parameter of a command that takes no expression: says so where the value followed a parameter. */
  fixed(v: unknown, what: string): number {
    const e = this.expr(v), n = this.num(v);
    if (typeof e === "string" && /[\p{L}_][\p{L}\p{N}_]*/u.test(e.replace(/\b(?:mm|cm|m|in|ft|deg|rad)\b/g, ""))) this.note(`its ${what} is the number ${round(n)}, no longer the expression ${e}`);
    return n;
  }
  negated(v: unknown): Expression {
    const e = this.expr(v);
    return typeof e === "number" ? -e : `-(${e})`;
  }
  sum(a: unknown, b: unknown): Expression {
    const x = this.expr(a), y = this.expr(b);
    return typeof x === "number" && typeof y === "number" ? x + y : `(${x}) + (${y})`;
  }
  times(a: unknown, k: number): Expression {
    const x = this.expr(a);
    return typeof x === "number" ? x * k : `(${x}) * ${k}`;
  }
  point(v: unknown): Expression[] {
    if (!Array.isArray(v) || v.length !== 3) throw new LeftOut("a point of it is missing");
    return v.map((c) => this.expr(c));
  }
  /** A point or direction of the feature as numbers. */
  numbers(v: unknown): Vec3 {
    if (!Array.isArray(v) || v.length !== 3) throw new LeftOut("a point of it is missing");
    return v.map((c) => this.num(c)) as unknown as Vec3;
  }

  // Picks.

  face(at: unknown, name?: unknown, body?: unknown): PickRef {
    return this.pick("face", at, name, body);
  }
  edge(at: unknown, name?: unknown, body?: unknown): PickRef {
    return this.pick("edge", at, name, body);
  }
  vertex(at: unknown, body?: unknown): PickRef {
    return this.pick("vertex", at, undefined, body);
  }
  private pick(kind: "face" | "edge" | "vertex", at: unknown, name: unknown, body: unknown): PickRef {
    const p = vec3(at);
    const hit = p && this.picks[kind](p, { component: this.component, name: text(name), body: typeof body === "string" ? this.findBody(body) : undefined });
    if (!hit) throw new LeftOut(`the ${kind === "vertex" ? "corner" : kind} it uses${p ? ` at ${p.map(round).join(", ")}` : ""} is not on the model`);
    return hit.ref;
  }
  /** The faces at a feature's `faces`, with their names from `face_names`. */
  faces(list: unknown = this.current["faces"], names: unknown = this.current["face_names"], body: unknown = this.current["body"]): PickRef[] {
    return unique((Array.isArray(list) ? list : []).map((p, i) => this.face(p, Array.isArray(names) ? names[i] : undefined, body)));
  }

  // Planes, axes and points.

  /** A plane's axes in the feature's component, where they can be told without building it. */
  frameOf(ref: unknown): Frame | null {
    if (!isObject(ref)) return null;
    switch (ref["type"]) {
      case "origin":
      case "datum": {
        const name = this.originName(ref["name"] ?? ref["plane"]);
        if (name === undefined) return null;
        return name === "XZ" && this.file.format < 6 ? { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] } : ORIGIN_FRAMES[name]!;
      }
      case "custom":
      case "face": return frameFrom(ref["plane"]);
      case "offset": {
        const base = this.frameOf(ref["base"]);
        return base && { ...base, origin: framePoint(base, [0, 0, this.num(ref["distance"])]) };
      }
      case "flipped": {
        const base = this.frameOf(ref["base"]);
        return base && turned(base, ref["about_y"] === true);
      }
      case "construction": {
        const step = this.steps.get(this.featureId(ref["feature"] ?? ref["name"]) ?? -1)?.at(-1);
        return (step !== undefined && builtDesign(this.ops).planes.get(step)?.frame) || null;
      }
      case "sketch": return this.sketches.get(Number(ref["sketch"]))?.frame ?? null;
    }
    return null;
  }
  private originName(v: unknown): string | undefined {
    return typeof v === "string" ? PLANE_NAMES[v.toUpperCase()] : undefined;
  }

  /** A plane as sketch.create, solid.mirror and solid.split_body take one: by reference where NuoCAD has the same thing,
   *  else by its axes. */
  plane(ref: unknown): string | Record<string, unknown> {
    if (isObject(ref)) {
      const frame = this.frameOf(ref);
      if (ref["type"] === "origin" && frame === ORIGIN_FRAMES[this.originName(ref["name"]) ?? ""]) return this.originName(ref["name"])!;
      if (ref["type"] === "construction") {
        const step = this.steps.get(this.featureId(ref["feature"] ?? ref["name"]) ?? -1)?.at(-1);
        if (step !== undefined && builtDesign(this.ops).planes.has(step)) return step;
        throw new LeftOut("the construction plane it uses is not in the design");
      }
      if (ref["type"] === "face") {
        try {
          return { face: this.face(ref["at"], ref["name"]) };
        } catch (e) {
          if (!(e instanceof LeftOut) || !frame) throw e;
          this.note("the face it lies on was not found: it stays at the place it had");
        }
      }
      if (frame) return planeOfFrame(frame);
    }
    throw new LeftOut(`NuoCAD cannot place it: its plane is of the kind ${JSON.stringify(isObject(ref) ? ref["type"] : ref)}`);
  }

  /** An upstream reference to geometry as the construct commands take one. */
  geometry(ref: unknown): Record<string, unknown> {
    if (!isObject(ref)) throw new LeftOut("a reference of it is missing");
    switch (ref["type"]) {
      case "point": return { point: vec3(ref["p"]) ?? this.numbers(ref["p"]) };
      case "origin": return { point: [0, 0, 0] };
      case "vertex": return { vertex: this.vertex(ref["at"]) };
      case "edge": return { edge: this.edge(ref["at"], ref["name"]) };
      case "face": return { face: this.face(ref["at"], ref["name"], ref["body"]) };
      case "world": return { axis: String(ref["axis"]).toUpperCase() };
      case "axis": return { axis: this.stepOf(ref["feature"]) };
      case "construct_point": return { construct_point: this.stepOf(ref["feature"]) };
      case "sketch_plane": return { sketch: this.sketch(ref["sketch"]).step };
      case "sketch_point": return { sketch: this.sketch(ref["sketch"]).step, point: this.sketchId(ref["sketch"], ref["point"]) };
      case "sketch_curve": return { sketch: this.sketch(ref["sketch"]).step, curve: this.sketchId(ref["sketch"], ref["curve"]) };
      case "plane": {
        const plane = this.plane(ref["plane"]);
        if (typeof plane === "string") return { plane };
        if ("face" in plane) return plane;
        const f = this.frameOf(ref["plane"])!;
        return { plane: { origin: f.origin, normal: f.normal } };
      }
    }
    throw new LeftOut(`NuoCAD has no reference of the kind ${JSON.stringify(ref["type"])}`);
  }
  stepOf(feature: unknown): string {
    const step = this.steps.get(this.featureId(feature) ?? -1)?.at(-1);
    if (step === undefined) throw new LeftOut(`it uses the feature ${this.describe(feature)}, which is not in the design`);
    return step;
  }

  /** What a turn runs about, as solid.revolve and solid.pattern.circular take an axis. */
  axis(ref: unknown, sketch: unknown): unknown {
    if (!isObject(ref)) throw new LeftOut("its axis is missing");
    switch (ref["type"]) {
      case "sketch_line": {
        const of = ref["sketch"] ?? sketch, curve = this.sketchId(of, ref["curve"]);
        return of === sketch ? curve : { sketch: this.sketch(of).step, curve };
      }
      case "sketch_axis": return String(ref["axis"]).toLowerCase();
      case "world": return String(ref["axis"]).toUpperCase();
      case "line": return { origin: this.numbers(ref["origin"]), dir: this.numbers(ref["dir"]) };
      case "construction": return { axis: this.stepOf(ref["feature"]) };
      case "model": return this.geometry(ref["geo"]);
    }
    throw new LeftOut(`NuoCAD has no axis of the kind ${JSON.stringify(ref["type"])}`);
  }

  // Sketches.

  sketch(id: unknown): SketchMade {
    const s = this.sketches.get(Number(id));
    if (!s) throw new LeftOut(`it uses the sketch ${this.describe(id)}, which is not in the design`);
    return s;
  }
  sketchId(sketch: unknown, id: unknown): string {
    const found = this.sketch(sketch).ids.get(String(id));
    if (found === undefined) throw new LeftOut(`it uses ${String(id)} of the sketch ${this.describe(sketch)}, which could not be drawn`);
    return found;
  }

  /** A feature's profiles as NuoCAD's `profiles`; absent for its default. */
  profiles(sel: unknown, sketch: unknown): Record<string, unknown> {
    if (!isObject(sel)) return {};
    const curves = (ids: unknown) => ({ curves: [...new Set(strings(ids).map((c) => this.sketchId(sketch, c)))] });
    switch (sel["type"]) {
      case "all": return { profiles: "all" };
      case "drawn_material":
      case "drawn_material_filled": return {};
      case "indices": return { profiles: sel["indices"] };
      case "points": return { profiles: (Array.isArray(sel["points"]) ? sel["points"] : []).map((point: unknown) => ({ point })) };
      case "curves": return { profiles: (Array.isArray(sel["loops"]) ? sel["loops"] : []).map(curves) };
      case "whole_boundaries": return { profiles: objects(sel["profiles"]).map((p) => curves(p["outer"])) };
      case "sided_curves": return { profiles: (Array.isArray(sel["loops"]) ? sel["loops"] : []).map((l: unknown) => curves(objects(l).map((s) => s["curve"]))) };
    }
    throw new LeftOut(`NuoCAD cannot pick profiles as it does (${String(sel["type"]).replaceAll("_", " ")})`);
  }

  /** A motion given in the feature's component, in the world. */
  motionToWorld(m: Mat34): Mat34 {
    return mulMat(mulMat(this.placement, m), invertRigid(this.placement));
  }
}

/** A plane turned over about its own x axis, or its y axis. */
export const turned = (f: Frame, aboutY: boolean): Frame => {
  const neg = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
  return { origin: f.origin, xDir: aboutY ? neg(f.xDir) : f.xDir, yDir: aboutY ? f.yDir : neg(f.yDir), normal: neg(f.normal) };
};

export const nameOf = (f: Json): string => text(f["name"]) ?? `${text(f["type"]) ?? "feature"} ${String(f["id"] ?? "")}`.trim();
export const round = (n: number): string => String(Number(n.toFixed(4)));
export const unique = (refs: readonly PickRef[]): PickRef[] => refs.filter((r, i) => refs.findIndex((q) => q.step === r.step && q.role === r.role) === i);

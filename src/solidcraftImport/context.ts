// What the conversion of a solidcraft document keeps while it runs (docs/plans/2026-12-28-solidcraft-files.md): the step
// each feature became, the bodies, sketches and components by upstream's names and numbers, and how its expressions,
// planes and picks read in NuoCAD. ./convert.ts drives it and ./features.ts has one converter per kind of feature.
//
// Every step runs through DesignOps as a batch of one, so a step that is refused or does not build leaves nothing.

import { framePoint, IDENTITY_FRAME } from "../geom/frame.js";
import { applyDir, applyPoint, IDENTITY_MAT, invertRigid, isIdentityMat, mulMat, rigidPlacement, type Mat34 } from "../geom/placement.js";
import type { Frame, Vec3 } from "../geom/types.js";
import type { Kernel } from "../kernel/kernel.js";
import { MAX_INTENT_CHARS } from "../log/document.js";
import { unitInfo } from "../ops/expr.js";
import { builtDesign, type DesignOps, type OpResult } from "../ops/cadops.js";
import { makerStep } from "../ops/roles.js";
import { isObject, objects, strings, text, type Json, type SolidcraftFile } from "./file.js";
import { Picks, type PickRef } from "./picks.js";
import { Reads } from "./reads.js";

export const ROOT = "root";

/** How the sketch solver says that it crashed (src/sketch/kernel-solver.ts) or is starting again after that
 *  (src/kernel/client/sketch.ts), and that a sketch is too large for it (kernel/sketch/src/fault.rs). Whole sentences that end
 *  a refusal: a name of the file's that holds one stands in quotes there. */
const SOLVER_GONE = /the sketch solver crashed (?:\(.*to report the fault|and is starting again; try the step again)$/s;
const TOO_LARGE = /the sketch joins \d+ unknowns \(point coordinates and radii\) in one connected group.*of its patterns$/s;

/** The solver crashed on this or on an earlier sketch (DesignOps.solverCrashes tells which), and may need a moment to
 *  start again. */
export class SolverGone extends Error {}
/** The solver does not take a sketch of this size. */
export class TooLarge extends SolverGone {}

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
/** What a value is: solidcraft reads the bare numbers of a length's expression in the design's unit, and those of an
 *  angle or a count as they are. */
export type Reading = "length" | "plain";

const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
/** The longest expression a value may become once the parameters of dimensions are written out in it. */
const MAX_EXPRESSION = 4096;

export class Context {
  readonly document: Json;
  readonly picks: Picks;
  /** The steps each feature became, by its id: none for a feature that is not there. */
  readonly steps = new Map<number, string[]>();
  readonly sketches = new Map<number, SketchMade>();
  /** Each upstream body's maker here: a body keeps it when it is renamed or changed. */
  readonly makers = new Map<string, string>();
  readonly components = new Map<number, string>([[0, ROOT]]);
  /** The features, which remember what is read of them. */
  readonly features: readonly Json[];
  readonly reads = new Reads();
  /** Upstream sketches NuoCAD's solver does not take, and why: they are drawn without what would have to be
   *  solved. */
  readonly unsolved = new Map<Json, string>();
  /** How many pieces each body was in after the last step looked at, by the step that made the body; one where absent. */
  readonly pieces = new Map<string, number>();
  private readonly changes = new Map<string, Set<string>>();
  /** The parameters upstream keeps for the dimensions of its features (`d1`, `d2`…), whose expressions stand where they are
   *  used here. */
  private readonly own = new Map<string, { readonly expression: string; readonly unit: string }>();
  /** Their expressions once written out. */
  private readonly written = new Map<string, string>();
  /** The unit of the design's lengths. */
  private readonly unit: string;
  /** The steps that only parted a body in pieces. */
  readonly parting = new Set<string>();
  private operations = 0;
  /** The feature being converted. */
  current: Json = {};

  constructor(readonly file: SolidcraftFile, readonly ops: DesignOps, readonly kernel: Kernel) {
    this.document = file.document;
    this.features = objects(file.document["features"]).map((f) => this.reads.watch(f));
    const unit = text(file.document["units"])?.trim() ?? "mm";
    this.unit = unitInfo(unit)?.kind === "length" ? unit : "mm";
    this.picks = new Picks(kernel, ops, (f) => this.steps.get(f) ?? []);
    for (const p of objects(file.document["params"])) {
      const name = text(p["name"]);
      if (p["model"] === true && name !== undefined) this.own.set(name, { expression: bare(String(p["expr"] ?? "0")), unit: text(p["unit"])?.trim() ?? "" });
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
  run(command: string, given: Record<string, unknown>, component = this.component): OpResult {
    this.ops.setActiveComponent(component);
    // What comes straight out of the file goes on as it is, not as the copy that remembers what was read.
    const params = Object.fromEntries(Object.entries(given).map(([key, v]) => [key, this.reads.raw(v)]));
    const intent = `From solidcraft: ${nameOf(this.current)}`.slice(0, MAX_INTENT_CHARS);
    const r = this.ops.batch([{ command, params, intent }], { intent, expected_revision: this.ops.revision, operationId: `solidcraft-${++this.operations}` });
    if (!r.ok && this.ops.solverCrashes > 0 && SOLVER_GONE.test(r.error.what)) throw new SolverGone(r.error.what);
    if (!r.ok && TOO_LARGE.test(r.error.what) && !this.unsolved.has(this.current)) throw new TooLarge(r.error.what);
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
    if (!r.ok && this.ops.solverCrashes > 0 && SOLVER_GONE.test(r.error.what)) throw new SolverGone(r.error.what);
    if (r.ok) this.done--;
    return r.ok;
  }
  /** Takes back the last step, one of the current feature, so that it can be run in another way. */
  takeBack(): boolean {
    if (!this.undo()) return false;
    this.steps.get(Number(this.current["id"]))?.pop();
    return true;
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
  attempt(command: string, params: Record<string, unknown>, component = this.component): OpResult | string {
    try {
      return this.run(command, params, component);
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
  /** The steps of the features `ids`, for a command that takes the bodies of whole steps: a feature that became several
   *  has each that made a body. */
  stepsOf(ids: unknown): string[] {
    const makers = new Set([...builtDesign(this.ops).bodies.values()].map((b) => makerStep(b.maker)));
    return (Array.isArray(ids) ? ids : []).flatMap((id) => {
      const steps = this.stepsOfFeature(id), made = steps.filter((s) => makers.has(s));
      return made.length ? made : steps.slice(-1);
    });
  }
  /** Every step a feature became. */
  stepsOfFeature(id: unknown): readonly string[] {
    const steps = this.steps.get(this.featureId(id) ?? -1);
    if (!steps?.length) throw new LeftOut(`it uses the feature ${this.describe(id)}, which is not in the design`);
    return steps;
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
    // A body of its own has no use for them.
    for (const key of ["targets", "target_features", "participants"]) void x[key];
    if (op === "new_body" || op === "new") return { operation: "new" };
    const targets = strings(x["targets"]), features = Array.isArray(x["target_features"]) ? x["target_features"] : [], participants = strings(x["participants"]);
    // Upstream makes a join that touches nothing a body of its own, and records its name.
    if (op === "join" && this.bodyNames.some((n) => n !== undefined && !this.makers.has(n))) return { operation: "new" };
    if (targets.length) return { operation: op, targets: this.bodies(targets) };
    if (features.length) return { operation: op, target_features: this.stepsOf(features) };
    if (participants.length && participants[0] !== "*") return { operation: op, targets: this.participants(participants) };
    if (participants[0] === "*" || this.components.size === 1) return { operation: op, ...(op === "join" ? this.ownBodies("join") : {}) };
    return { operation: op, ...this.ownBodies(op) };
  }
  /** The bodies `participants` names: by name, or `*component:<id>` for every solid body of that component. */
  participants(names: readonly string[]): string[] {
    const part = names.length === 1 ? /^\*component:(\d+)$/.exec(names[0]!) : null;
    if (!part) return this.bodies(names);
    const component = this.components.get(Number(part[1])), own = component === undefined ? [] : this.solidsOf(component);
    if (!own.length) throw new LeftOut("the component it applies to has no solid body");
    return own;
  }
  /** The solid bodies of a component, as the file has them: a body it moved there counts already, though it is moved at the
   *  end of the conversion only. */
  private solidsOf(component: string): string[] {
    const moved = this.movedBodies();
    return [...builtDesign(this.ops).bodies].filter(([n, b]) => (moved.get(n) ?? b.component) === component && this.kernel.take({ op: "openEdges", body: b.body }) === 0).map(([n]) => n);
  }
  /** The bodies that belong to a component other than by their feature's, by NuoCAD's names, and that component: as a
   *  feature put them, else as the file records it. */
  movedBodies(): Map<string, string> {
    const moved = new Map<string, string>(), records = this.document["body_components"], recorded = new Map<string, string>();
    for (const [name, id] of Object.entries(isObject(records) ? records : {})) {
      const maker = this.makers.get(name), to = typeof id === "number" ? this.components.get(id) : undefined;
      if (maker !== undefined && to !== undefined) recorded.set(maker, to);
    }
    if (!recorded.size && !this.putIn.size) return moved;
    for (const [name, { maker }] of builtDesign(this.ops).bodies) {
      const to = this.putIn.get(maker) ?? recorded.get(maker);
      if (to !== undefined) moved.set(name, to);
    }
    return moved;
  }
  /** Where the file has a body that its record alone puts in another component (movedBodies): from the coordinates it was
   *  made in to those of that component (upstream's `body_offsets`; without one, the same). Null where a feature put it
   *  there, which keeps it where it stands, as component.move_bodies does; a word where the offset is not a placement. */
  offsetOf(body: string): Mat34 | null | "no placement" {
    const maker = builtDesign(this.ops).bodies.get(body)?.maker;
    if (maker === undefined || this.putIn.has(maker)) return null;
    const offsets = this.document["body_offsets"];
    const name = Object.keys(isObject(offsets) ? offsets : {}).find((n) => this.makers.get(n) === maker);
    return name === undefined ? IDENTITY_MAT : (matrixOf((offsets as Json)[name]) ?? "no placement");
  }
  /** The component a feature put a body in, by the step that made the body: it wins over the file's record. */
  private readonly putIn = new Map<string, string>();
  put(bodies: readonly string[], component: string): void {
    const built = builtDesign(this.ops).bodies;
    for (const n of bodies) {
      const maker = built.get(n)?.maker;
      if (maker !== undefined) this.putIn.set(maker, component);
    }
  }
  /** Leaves the pieces a step parted from `whole` in the component `whole` belongs to, as upstream does. */
  putWith(whole: string, pieces: readonly string[]): void {
    const owner = this.movedBodies().get(whole) ?? builtDesign(this.ops).bodies.get(whole)?.component;
    if (owner !== undefined) this.put(pieces, owner);
  }
  /** Whether a body belongs to a component placed elsewhere than the one it stands in here. */
  strays(body: string): boolean {
    const stands = builtDesign(this.ops).bodies.get(body)?.component, belongs = this.movedBodies().get(body);
    if (stands === undefined || belongs === undefined || belongs === stands) return false;
    const { first } = this.ops.displayPlacements(), at = (id: string) => first.get(id) ?? IDENTITY_MAT;
    return !isIdentityMat(mulMat(invertRigid(at(stands)), at(belongs)), 1e-9);
  }
  private ownBodies(op: string): Record<string, unknown> {
    const own = this.solidsOf(this.component);
    if (own.length) return { targets: own };
    if (op === "join") return { operation: "new" };
    throw new LeftOut("its component has no solid body it could apply to");
  }

  // Values.

  /** An upstream expression as a NuoCAD parameter: a plain number, or the expression with the parameters it reads. */
  expr(v: unknown, reading: Reading = "length"): Expression {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v !== "string") throw new LeftOut("a value of it is missing");
    const e = bare(v);
    if (NUMBER.test(e)) return Number(e);
    const written = this.inlined(e);
    return reading === "plain" || this.unit === "mm" ? written : this.readIn(written, this.unit);
  }
  /** `e`, whose bare numbers are in `unit`, for NuoCAD, which reads them in mm (degrees): the same where that makes no
   *  difference, else the number it comes to. */
  readIn(e: string, unit: string, feature?: Json): Expression {
    const own = unitInfo(unit)?.kind === "angle" ? "deg" : "mm";
    const there = this.evaluated(e, unit), here = this.evaluated(e, own);
    if (there === undefined || here === undefined || Math.abs(there - here) <= 1e-9 * Math.max(1, Math.abs(there))) return e;
    this.note(`its value ${JSON.stringify(e.slice(0, 80))} is the number ${round(there)}, no longer the expression: the numbers in it are in ${unit}`, feature);
    return there;
  }
  private evaluated(expression: string, unit?: string): number | undefined {
    const r = this.ops.read("expr.evaluate", { expression, ...(unit !== undefined ? { unit } : {}) });
    const value = r.ok ? (r.value as { readonly value?: unknown }).value : undefined;
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  }
  /** `e` with the parameters of dimensions written out. */
  private inlined(e: string, reading: readonly string[] = []): string {
    const written = e.replace(/[\p{L}_][\p{L}\p{N}_.]*/gu, (name) => (this.own.has(name) ? `(${this.writtenOut(name, reading)})` : name));
    if (written.length > MAX_EXPRESSION) throw new LeftOut(`its value ${JSON.stringify(e.slice(0, 60))} is too long once the dimensions it reads are written out`);
    return written;
  }
  private writtenOut(name: string, reading: readonly string[]): string {
    const had = this.written.get(name);
    if (had !== undefined) return had;
    if (reading.includes(name)) throw new LeftOut(`its value reads the dimension ${name}, which reads itself`);
    const { expression, unit } = this.own.get(name)!, info = unitInfo(unit);
    // Where every number is in mm anyway, the unit says nothing.
    const says = (info?.kind === "length" || info?.kind === "angle") && (this.unit !== "mm" || (unit !== "mm" && unit !== "deg"));
    let e = NUMBER.test(expression) ? expression : this.inlined(expression, [...reading, name]);
    if (says && NUMBER.test(e)) e = `${e} ${unit}`;
    else if (says) {
      const first = this.readIn(e, unit), second = typeof first === "string" ? this.readIn(e, this.unit) : 0;
      if (typeof first === "number") e = `${first} ${info.kind === "angle" ? "deg" : "mm"}`;
      else if (typeof second === "number") e = `${this.evaluated(e, unit)!} ${info.kind === "angle" ? "deg" : "mm"}`;
    }
    this.written.set(name, e);
    return e;
  }
  /** The expression of the parameter upstream keeps for a dimension, or the name of a parameter of the design. */
  parameter(name: string): Expression {
    if (!this.own.has(name)) return name;
    const e = this.writtenOut(name, []);
    return NUMBER.test(e) ? Number(e) : e;
  }

  /** What an expression comes to now, in mm or degrees. */
  num(v: unknown, reading?: Reading): number {
    const e = this.expr(v, reading);
    if (typeof e === "number") return e;
    const value = this.evaluated(e);
    if (value === undefined) throw new LeftOut(`its value ${JSON.stringify(e.slice(0, 80))} cannot be worked out`);
    return value;
  }
  /** Whether a value of the file is an expression that something else can change. */
  varies(v: unknown): boolean {
    const e = typeof v === "string" ? this.expr(v, "plain") : 0;
    return typeof e === "string" && /[\p{L}_][\p{L}\p{N}_]*/u.test(e.replace(/(?<![\p{L}_])(?:mm|cm|m|in|ft|deg|rad)\b/gu, ""));
  }
  /** `num` for a parameter of a command that takes no expression: says so where the value followed a parameter. */
  fixed(v: unknown, what: string, reading?: Reading): number {
    const e = this.expr(v, reading), n = this.num(v, reading);
    if (this.varies(e)) this.note(`its ${what} is the number ${round(n)}, no longer the expression ${e}`);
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
  point(v: unknown, reading?: Reading): Expression[] {
    if (!Array.isArray(v) || v.length !== 3) throw new LeftOut("a point of it is missing");
    return v.map((c) => this.expr(c, reading));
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
    if (typeof body === "string" && this.findBody(body) === undefined) throw new LeftOut(`the ${kind === "vertex" ? "corner" : kind} it uses is on the body ${JSON.stringify(body)}, which is not in the design`);
    const hit = p && this.picks[kind](p, { component: this.component, name: text(name), body: typeof body === "string" ? this.findBody(body) : undefined });
    if (!hit) throw new LeftOut(`the ${kind === "vertex" ? "corner" : kind} it uses${p ? ` at ${p.map(round).join(", ")}` : ""} is not on the model`);
    if (hit.off !== undefined) this.note(`nothing is at the ${kind === "vertex" ? "corner" : kind} it uses at ${p.map(round).join(", ")}: the nearest one, ${hit.off < 0.01 ? hit.off.toFixed(4) : hit.off.toFixed(2)} mm away, is taken`);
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
      if (frame) {
        this.noteStill(ref);
        return planeOfFrame(frame);
      }
    }
    throw new LeftOut(`NuoCAD cannot place it: its plane is of the kind ${JSON.stringify(isObject(ref) ? ref["type"] : ref)}`);
  }

  /** Notes what a plane given by its axes followed upstream and follows no longer. */
  private noteStill(ref: Json): void {
    if (ref["type"] === "offset") this.fixed(ref["distance"], "distance from the plane it is measured from");
    const base = ref["base"];
    if (!isObject(base)) return;
    if (["face", "construction", "sketch"].includes(String(base["type"]))) this.note(`its plane stays where it was, no longer at its place from the ${base["type"] === "construction" ? "construction plane" : String(base["type"])} it was laid by`);
    this.noteStill(base);
  }

  /** An upstream reference to geometry as the construct commands take one. */
  geometry(ref: unknown): Record<string, unknown> {
    if (!isObject(ref)) throw new LeftOut("a reference of it is missing");
    switch (ref["type"]) {
      case "point": return { point: vec3(ref["p"]) ?? this.numbers(ref["p"]) };
      case "origin": return { point: [0, 0, 0] };
      case "vertex":
        // The edges it lies between, by name: the corner is found by its place.
        void ref["edges"];
        return { vertex: this.vertex(ref["at"]) };
      case "edge": return { edge: this.edge(ref["at"], ref["name"]) };
      case "face": return { face: this.face(ref["at"], ref["name"], ref["body"]) };
      case "world": return { axis: worldAxis(ref["axis"]) };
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
      case "world": return worldAxis(ref["axis"]);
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
      case "mixed": {
        const picks = objects(sel["picks"]).map((p) => this.profiles(p, sketch)["profiles"]);
        if (!picks.every(Array.isArray)) break;
        return { profiles: picks.flat() };
      }
      case "sided_curves": return { profiles: (Array.isArray(sel["loops"]) ? sel["loops"] : []).map((l: unknown) => curves(objects(l).map((s) => s["curve"]))) };
    }
    throw new LeftOut(`NuoCAD cannot pick profiles as it does (${String(sel["type"]).replaceAll("_", " ")})`);
  }

  /** A motion given in the feature's component, in the world. */
  motionToWorld(m: Mat34): Mat34 {
    return mulMat(mulMat(this.placement, m), invertRigid(this.placement));
  }
}

/** An expression without the `=` some builds wrote before it. */
const bare = (e: string): string => e.trim().replace(/^=\s*/, "");

/** An axis of the design by its letter. */
export function worldAxis(v: unknown): "X" | "Y" | "Z" {
  const name = String(v).toUpperCase();
  if (name !== "X" && name !== "Y" && name !== "Z") throw new LeftOut(`the design has no axis ${JSON.stringify(v)}`);
  return name;
}

/** A plane turned over about its own x axis, or its y axis. */
export const turned = (f: Frame, aboutY: boolean): Frame => {
  const neg = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
  return { origin: f.origin, xDir: aboutY ? neg(f.xDir) : f.xDir, yDir: aboutY ? f.yDir : neg(f.yDir), normal: neg(f.normal) };
};

export const nameOf = (f: Json): string => text(f["name"]) ?? `${text(f["type"]) ?? "feature"} ${typeof f["id"] === "object" ? "" : String(f["id"] ?? "")}`.trim();
export const round = (n: number): string => String(Number(n.toFixed(4)));
export const unique = (refs: readonly PickRef[]): PickRef[] => refs.filter((r, i) => refs.findIndex((q) => q.step === r.step && q.role === r.role) === i);

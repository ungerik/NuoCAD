// NuoCAD's own kernel module behind the GeometryKernel seam (step KM0, the gate, of
// docs/plans/2026-12-27-occt-kernel-module.md): the slice of 13 methods the gate compares with today's adapter
// (replicad.ts). A method outside it is not here, so a call of one fails at once; step KM2 adds them, family by family.
// Which request a method is, and what it returns of the answer, is in requests.ts.
//
// The operations, their names, refusals and checks are in the module (kernel/ops). Here are only what JavaScript has and
// the module has not: a body as an object that is freed when nothing holds it, mesh bodies, which are JavaScript's own
// (meshbody.ts), and the refusals of what JSON cannot carry: a number that is not finite, a word the types do not have.

import { applyPoint, determinant } from "../geom/placement.js";
import { mapMesh, measureMesh, type TriMesh } from "../mesh/trimesh.js";
import { KernelInstance, type AnswerTo, type KernelSession, type ModuleSource, type StartModule } from "./client/instance.js";
import type { BodyId, Budget, Notice, Request } from "./generated/api.js";
import { isMeshBody, meshBody, refuseMesh, tessellateMesh } from "./meshbody.js";
import { REQUESTS, type Bodies, type Method } from "./requests.js";
import {
  KernelFailure, MIN_LENGTH_MM, MIN_SHELL_MM,
  type Body, type BooleanOperation, type BooleanResult, type ChamferSize, type Extent, type FaceSurface, type FilletNames, type Frame, type GeometryKernel, type Measures, type NamedBody,
  type PrimitiveSolid, type Profile, type RoledBody, type ShellNames, type ShellOptions, type StepFrame, type StepRead, type StepUp, type TessellationFor, type TessellationPurpose, type Topology, type Vec3,
} from "./types.js";

/** The methods the module has. */
export const MODULE_METHODS = ["primitive", "extrude", "boolean", "fillet", "chamfer", "fullRound", "shell", "draftFaces", "offsetFaces", "thicken", "tessellate", "measure", "topology", "faceSurfaces", "meets", "transform", "facesShare", "faceStays", "readStep"] as const satisfies readonly Method[];
export type ModuleMethod = (typeof MODULE_METHODS)[number];

const MODELLING_RANGE_MM = 1e7;

/** A method and its request, which names the bodies already: whatever is wrong with one of them has been said. */
interface Asked<M extends Method> { readonly method: M; readonly request: Request }

export class ModuleKernel implements Pick<GeometryKernel, ModuleMethod | "memoryBytes"> {
  private readonly session: KernelSession;
  /** What the module calls each body. The body itself says nothing of it. */
  private readonly ids = new WeakMap<Body, BodyId>();
  private readonly gone: FinalizationRegistry<BodyId>;

  /** `trace` as KernelInstance.open has it. */
  constructor(readonly instance: KernelInstance, options: { readonly trace?: boolean } = {}) {
    const session = (this.session = instance.open(options));
    this.gone = new FinalizationRegistry((id) => session.release(id));
  }

  memoryBytes(): number {
    return this.instance.memoryBytes;
  }

  primitive(solid: PrimitiveSolid, frame: Frame): { body: Body; topology: Topology } {
    const sizes = solid.kind === "box" ? solid.size : solid.kind === "cylinder" ? [solid.radius, solid.height] : solid.kind === "sphere" ? [solid.radius] : [solid.major, solid.minor];
    const summary = `${solid.kind} ${sizes.join(" × ")}`;
    this.finite([...sizes, ...frame.origin, ...frame.xDir, ...frame.normal], solid.kind, `the sizes and the place must be finite and within ±${MODELLING_RANGE_MM} mm`, () => summary);
    return this.run(this.ask("primitive", solid, frame), summary, solid.kind);
  }

  extrude(profiles: readonly Profile[], frame: Frame, extent: Extent): { body: Body; topology: Topology } {
    const input = () => JSON.stringify(extent);
    if (extent.type === "span" ? !(extent.high - extent.low >= MIN_LENGTH_MM) : Number.isNaN(extent.distance)) this.refuse("extrude", `extent must be at least ${MIN_LENGTH_MM} mm`, input());
    if (extent.type === "span" && extent.taper) this.finite(extent.taper, "extrude", "taper must be between −90° and 90°", input);
    const lengths = extent.type === "span" ? [extent.low, extent.high] : [extent.distance];
    const drawn = profiles.flatMap((p) => [p.outer, ...p.holes]).flatMap((l) => l.segments).flatMap((s) => Object.values(s).flat(3) as unknown[]);
    this.finite([...lengths, ...frame.origin, ...frame.xDir, ...frame.yDir, ...frame.normal, ...drawn], "extrude", "extent, origin and profile must be finite", input);
    const curves = profiles.reduce((n, p) => [p.outer, ...p.holes].reduce((m, l) => m + l.segments.length, n), 0);
    return this.run(this.ask("extrude", profiles, frame, extent), `${profiles.length} profile(s), ${curves} curves`);
  }

  boolean(operation: BooleanOperation, target: RoledBody, tools: readonly RoledBody[]): BooleanResult {
    const summary = `${operation} of 1 target and ${tools.length} tool(s)`;
    if (operation !== "join" && operation !== "cut" && operation !== "intersect") this.refuse("boolean", `the operation must be join, cut or intersect, not ${JSON.stringify(operation)}`, summary);
    // Before anything is said of the target, as today's adapter does.
    if (!tools.length) this.refuse("boolean", "no tool body to combine with", summary);
    return this.run(this.ask("boolean", operation, target, tools), summary);
  }

  fillet(body: Body, edges: readonly Vec3[] | "all", radius: number, names?: FilletNames, namedOn?: readonly Body[]): { body: Body; topology: Topology } {
    const asked = this.ask("fillet", body, edges, radius, names, namedOn);
    this.finite([radius], "fillet", `radius must be finite and at least ${MIN_LENGTH_MM} mm`, () => `radius ${radius}`);
    return this.run(asked, `radius ${radius} on ${edges === "all" ? "all" : edges.length} edges`);
  }

  chamfer(body: Body, edges: readonly Vec3[] | "all", size: ChamferSize, names?: FilletNames, namedOn?: readonly Body[]): { body: Body; topology: Topology; notices?: readonly Notice[] } {
    const asked = this.ask("chamfer", body, edges, size, names, namedOn);
    const { distance, distance2, angle } = size;
    const summary = `distance ${distance}${distance2 !== null ? ` and ${distance2}` : ""}${angle !== null ? ` at ${(angle * 180) / Math.PI}°` : ""} on ${edges === "all" ? "all" : edges.length} edges`;
    this.finite([distance, distance2], "chamfer", `a distance must be finite and at least ${MIN_LENGTH_MM} mm`, () => summary);
    this.finite([angle], "chamfer", "the angle must be more than 0° and less than 180°", () => summary);
    return this.run(asked, summary);
  }

  fullRound(body: Body, faces: readonly [number, number, number], names?: FilletNames): { body: Body; topology: Topology; radius: number } {
    const asked = this.ask("fullRound", body, faces, names), summary = `faces ${faces.join(", ")}`;
    this.places(faces, "fullRound", summary);
    return this.run(asked, summary);
  }

  shell(body: Body, open: readonly number[], options: ShellOptions, names?: ShellNames): { body: Body; topology: Topology; pieces: number } {
    const asked = this.ask("shell", body, open, options, names), { thickness, direction } = options;
    const summary = `walls of ${thickness} mm ${direction}, ${open.length === 1 ? "1 opened face" : `${open.length} opened faces`}`;
    this.finite([thickness], "shell", `the thickness must be finite and at least ${MIN_SHELL_MM} mm`, () => summary);
    this.places(open, "shell", summary);
    return this.run(asked, summary);
  }

  draftFaces(body: Body, topology: Topology, faces: readonly { readonly index: number; readonly pull: Vec3 }[], neutral: { readonly origin: Vec3; readonly normal: Vec3 }, degrees: number): { body: Body; topology: Topology } {
    const asked = this.ask("draftFaces", body, topology, faces, neutral, degrees), summary = `${faces.length} faces by ${degrees}°`;
    this.places(faces.map((x) => x.index), "draft", summary);
    this.finite([degrees, ...faces.flatMap((x) => x.pull), ...neutral.origin, ...neutral.normal], "draft", "the angle, the pulls and the neutral plane must be finite", () => summary);
    return this.run(asked, summary, "draft");
  }

  offsetFaces(source: NamedBody, faces: readonly number[], distance: number, tolerance: number, chain: boolean, solid: boolean): { body: Body; topology: Topology } {
    const asked = this.ask("offsetFaces", source, faces, distance, tolerance, chain, solid);
    const summary = `faces ${faces.join(", ")}, distance ${distance}${chain ? ", chain" : ""}`;
    this.finite([distance], "offsetFaces", `the distance must be finite and within ±${MODELLING_RANGE_MM} mm`, () => summary);
    this.finite([tolerance], "offsetFaces", "the tolerance must be a length above 0", () => summary);
    this.places(faces, "offsetFaces", summary);
    return this.run(asked, summary);
  }

  thicken(body: Body, thickness: number, symmetric: boolean, roles: Topology): { body: Body; topology: Topology } {
    const asked = this.ask("thicken", body, thickness, symmetric, roles), summary = `thickness ${thickness}${symmetric ? ", symmetric" : ""}`;
    this.finite([thickness], "thicken", `the thickness must be finite, at least ${MIN_LENGTH_MM} mm either way and within ±${MODELLING_RANGE_MM} mm`, () => summary);
    return this.run(asked, summary);
  }

  tessellate<P extends TessellationPurpose>(body: Body, purpose: P, tolerance = 0.01): TessellationFor<P> {
    this.alive("tessellate");
    if (purpose !== "display" && purpose !== "print") this.refuse("tessellate", `the purpose must be "display" or "print", not ${JSON.stringify(purpose)}`, `purpose ${String(purpose)}`);
    const input = `${purpose}, tolerance ${String(tolerance)}`;
    if (!(typeof tolerance === "number" && tolerance > 0 && Number.isFinite(tolerance))) this.refuse("tessellate", `the tolerance must be a positive number of mm, not ${String(tolerance)}`, input);
    if (isMeshBody(body)) return tessellateMesh(body, purpose, tolerance);
    return this.run(this.ask("tessellate", body, purpose, tolerance), input) as TessellationFor<P>;
  }

  measure(body: Body): Measures {
    this.alive("measure");
    if (isMeshBody(body)) return measureMesh(body.mesh);
    return this.run(this.ask("measure", body), "body measures");
  }

  topology(body: Body): Topology {
    this.alive("topology");
    // A mesh has no faces, edges or corners a step can name.
    if (isMeshBody(body)) return { faces: [], edges: [], vertices: [] };
    return this.run(this.ask("topology", body), "body topology");
  }

  faceSurfaces(body: Body): FaceSurface[] {
    return this.run(this.ask("faceSurfaces", body), "body faces");
  }

  meets(a: Body, b: Body): boolean {
    return this.run(this.ask("meets", a, b), "two bodies");
  }

  transform(body: Body, m: readonly number[]): Body {
    this.alive("transform");
    if (m.length !== 12 || !m.every(Number.isFinite)) this.refuse("transform", "the matrix must be 12 finite numbers", JSON.stringify(m));
    if (isMeshBody(body)) return meshBody(mapMesh(body.mesh, (x, y, z) => applyPoint(m, [x, y, z]), determinant(m) < 0));
    return this.run(this.ask("transform", body, m), "1 body");
  }

  facesShare(a: Body, i: number, b: Body, j: number): "same" | "opposite" | null {
    const asked = this.ask("facesShare", a, i, b, j), summary = `face ${i} of one body and face ${j} of another`;
    this.places([i, j], "facesShare", summary);
    return this.run(asked, summary);
  }

  faceStays(a: Body, i: number, b: Body, j: number, between: readonly { readonly body: Body; readonly faces: readonly number[] }[]): boolean {
    const asked = this.ask("faceStays", a, i, b, j, between), summary = `face ${i} of one body on faces of ${between.length + 1} others`;
    this.places([i, j, ...between.flatMap((x) => x.faces)], "faceStays", summary);
    return this.run(asked, summary);
  }

  readStep(bytes: Uint8Array, up: StepUp, frame: StepFrame = "file"): StepRead {
    this.alive("readStep");
    const summary = `STEP file of ${bytes.length} bytes, ${up} up${frame === "part" ? ", each in its part's frame" : ""}`;
    if (frame !== "file" && frame !== "part") this.refuse("readStep", `frame must be "file" or "part", not ${JSON.stringify(frame)}`, summary);
    if (!(bytes instanceof Uint8Array) || !bytes.length) this.refuse("readStep", "the file is empty", summary);
    if (up !== "z" && up !== "y") this.refuse("readStep", `up must be "z" or "y", not ${JSON.stringify(up)}`, summary);
    return this.run(this.ask("readStep", bytes, up, frame), summary);
  }

  /** Bodies as bytes that `readBodies` takes, also in another instance of the same module. Parts they share stay shared. */
  writeBodies(bodies: readonly Body[]): Uint8Array {
    return this.told({ op: "writeBodies", bodies: bodies.map((x) => this.id("writeBodies", x)) }, `${bodies.length} bodies`);
  }

  /** `apart`: the bytes hold one compound, and its parts are the bodies. */
  readBodies(bytes: Uint8Array, { apart = false } = {}): Body[] {
    return this.told({ op: "readBodies", file: bytes, ...(apart ? { apart } : {}) }, `${bytes.length} bytes`).map((id) => this.body(id));
  }

  /** Runs a request as it is, for what the seam has no method for: a deadline, the answer's history and times. */
  request<R extends Request>(request: R, budget?: Budget) {
    return this.session.run(request, budget);
  }

  /** What the module calls a body, for `request`. */
  idOf(body: Body): BodyId {
    return this.id("request", body);
  }

  private ask<M extends ModuleMethod>(method: M, ...args: Parameters<GeometryKernel[M]>): Asked<M> {
    return { method, request: REQUESTS[method].request(this.bodies(method), ...args) };
  }

  /** `input` and `operation` are what a crash in the call names; the module names them itself in any other failure. */
  private run<M extends ModuleMethod>({ method, request }: Asked<M>, input: string, operation: string = method): ReturnType<GeometryKernel[M]> {
    // That the answer is this request's is what the table's own type says; it is lost where the method is a variable.
    const { value, notices } = this.done(request, input, operation);
    return REQUESTS[method].answer(this.bodies(method), value as never, notices);
  }

  private told<R extends Request>(request: R, input: string): AnswerTo<R> {
    return this.done(request, input, request.op).value;
  }

  private done<R extends Request>(request: R, input: string, operation: string): { readonly value: AnswerTo<R>; readonly notices: readonly Notice[] } {
    const r = this.session.run(request, {}, input);
    if (r.ok) return r;
    const f = r.failure;
    // A crash is known by its request alone; the caller's name for it goes into the record too.
    const known = f.kind.type === "crashed" ? { ...f, operation } : f;
    throw new KernelFailure(known.operation, known.detail, known.input, known);
  }

  private bodies(operation: string): Bodies {
    return {
      id: (body) => this.id(operation, body),
      body: (id) => this.body(id),
      mesh: (body) => (isMeshBody(body) ? body.mesh : null),
      meshBody: (mesh: TriMesh) => meshBody(mesh),
    };
  }

  private body(id: BodyId): Body {
    const body: Body = Object.freeze({ __brand: "Body" as const });
    this.ids.set(body, id);
    this.gone.register(body, id);
    return body;
  }

  private id(operation: string, body: Body): BodyId {
    this.alive(operation);
    if (isMeshBody(body)) refuseMesh(operation, body);
    const id = this.ids.get(body);
    if (!id) throw new KernelFailure(operation, "the body is not of this kernel", "1 body");
    return id;
  }

  /** A crashed instance refuses everything, before anything else is said of a call. */
  private alive(operation: string): void {
    const crash = this.instance.crash;
    if (crash) this.refuse(operation, `the OCCT module trapped earlier (${crash.message}); restart the process before building again`, "module state");
  }

  private refuse(operation: string, detail: string, input: string): never {
    throw new KernelFailure(operation, detail, input);
  }

  /** Refuses what counts no face: a negative number or a broken one, which the module's own numbers cannot be. */
  private places(faces: readonly number[], operation: string, input: string): void {
    if (faces.some((k) => !Number.isInteger(k) || k < 0 || k >= 2 ** 32)) this.refuse(operation, "no such face", input);
  }

  private finite(numbers: readonly unknown[], operation: string, detail: string, input: () => string): void {
    this.alive(operation);
    if (numbers.some((x) => typeof x === "number" && !Number.isFinite(x))) this.refuse(operation, detail, input());
  }
}

export async function initModuleKernel(start: StartModule, source?: ModuleSource, options?: { readonly trace?: boolean }): Promise<ModuleKernel> {
  return new ModuleKernel(await KernelInstance.load(start, source), options);
}

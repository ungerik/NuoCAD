// NuoCAD's own kernel module behind the GeometryKernel seam (step KM0, the gate, of
// docs/plans/2026-12-27-occt-kernel-module.md): the slice of 13 methods the gate compares with today's adapter
// (replicad.ts). A method outside it is not here, so a call of one fails at once.
//
// The operations, their names, refusals and checks are in the module (kernel/ops). Here are only what JavaScript has and
// the module has not: a body as an object that is freed when nothing holds it, mesh bodies, which are JavaScript's own
// (meshbody.ts), and the refusals of what JSON cannot carry: a number that is not finite, a word the types do not have.

import { applyPoint, determinant } from "../geom/placement.js";
import { mapMesh, measureMesh } from "../mesh/trimesh.js";
import { KernelInstance, type AnswerTo, type KernelSession, type ModuleSource, type StartModule } from "./client/instance.js";
import type { BodyId, Budget, Failure, NameRule, Request } from "./generated/api.js";
import { isMeshBody, meshBody, refuseMesh, tessellateMesh } from "./meshbody.js";
import {
  KernelFailure, MIN_LENGTH_MM,
  type Body, type BooleanOperation, type BooleanResult, type Extent, type FaceSurface, type FilletNames, type Frame, type GeometryKernel, type Measures,
  type PrimitiveSolid, type Profile, type RoledBody, type StepFrame, type StepRead, type StepUp, type TessellationFor, type TessellationPurpose, type Topology, type Vec3,
} from "./types.js";

/** The methods the module has. */
export type ModuleMethod = "primitive" | "extrude" | "boolean" | "fillet" | "tessellate" | "measure" | "topology" | "faceSurfaces" | "meets" | "transform" | "facesShare" | "faceStays" | "readStep";

const MODELLING_RANGE_MM = 1e7;

/** What the module said of each failure beside its sentence. */
const told = new WeakMap<KernelFailure, Failure>();

/** Everything the module said of a failure: its kind and its debug record. Undefined for one that came from elsewhere. */
export const failureBehind = (e: unknown): Failure | undefined => (e instanceof KernelFailure ? told.get(e) : undefined);

function thrown(f: Failure): KernelFailure {
  const e = new KernelFailure(f.operation, f.detail, f.input);
  told.set(e, f);
  return e;
}

export class ModuleKernel implements Pick<GeometryKernel, ModuleMethod | "memoryBytes"> {
  private readonly session: KernelSession;
  /** What the module calls each body. The body itself says nothing of it. */
  private readonly ids = new WeakMap<Body, BodyId>();
  private readonly gone: FinalizationRegistry<BodyId>;

  constructor(readonly instance: KernelInstance) {
    const session = (this.session = instance.open());
    this.gone = new FinalizationRegistry((id) => session.release(id));
  }

  memoryBytes(): number {
    return this.instance.memoryBytes;
  }

  primitive(solid: PrimitiveSolid, frame: Frame): { body: Body; topology: Topology } {
    const sizes = solid.kind === "box" ? solid.size : solid.kind === "cylinder" ? [solid.radius, solid.height] : solid.kind === "sphere" ? [solid.radius] : [solid.major, solid.minor];
    const summary = `${solid.kind} ${sizes.join(" × ")}`;
    this.finite([...sizes, ...frame.origin, ...frame.xDir, ...frame.normal], solid.kind, `the sizes and the place must be finite and within ±${MODELLING_RANGE_MM} mm`, () => summary);
    return this.built(this.run({ op: "primitive", solid, frame }, summary, solid.kind));
  }

  extrude(profiles: readonly Profile[], frame: Frame, extent: Extent): { body: Body; topology: Topology } {
    const input = () => JSON.stringify(extent);
    if (extent.type === "span" ? !(extent.high - extent.low >= MIN_LENGTH_MM) : Number.isNaN(extent.distance)) this.refuse("extrude", `extent must be at least ${MIN_LENGTH_MM} mm`, input());
    if (extent.type === "span" && extent.taper) this.finite(extent.taper, "extrude", "taper must be between −90° and 90°", input);
    const lengths = extent.type === "span" ? [extent.low, extent.high] : [extent.distance];
    const drawn = profiles.flatMap((p) => [p.outer, ...p.holes]).flatMap((l) => l.segments).flatMap((s) => Object.values(s).flat(3) as unknown[]);
    this.finite([...lengths, ...frame.origin, ...frame.xDir, ...frame.yDir, ...frame.normal, ...drawn], "extrude", "extent, origin and profile must be finite", input);
    const curves = profiles.reduce((n, p) => [p.outer, ...p.holes].reduce((m, l) => m + l.segments.length, n), 0);
    return this.built(this.run({ op: "extrude", profiles, frame, extent }, `${profiles.length} profile(s), ${curves} curves`));
  }

  boolean(operation: BooleanOperation, target: RoledBody, tools: readonly RoledBody[]): BooleanResult {
    const summary = `${operation} of 1 target and ${tools.length} tool(s)`;
    if (operation !== "join" && operation !== "cut" && operation !== "intersect") this.refuse("boolean", `the operation must be join, cut or intersect, not ${JSON.stringify(operation)}`, summary);
    // Before anything is said of the target, as today's adapter does.
    if (!tools.length) this.refuse("boolean", "no tool body to combine with", summary);
    const roled = (x: RoledBody) => ({ body: this.id("boolean", x.body), faceRoles: x.faceRoles });
    const { body, topology, pieces } = this.run({ op: "boolean", operation, target: roled(target), tools: tools.map(roled) }, summary);
    return { body: body && this.body(body), topology, pieces };
  }

  fillet(body: Body, edges: readonly Vec3[] | "all", radius: number, names?: FilletNames, namedOn?: readonly Body[]): { body: Body; topology: Topology } {
    const id = this.id("fillet", body);
    this.finite([radius], "fillet", `radius must be finite and at least ${MIN_LENGTH_MM} mm`, () => `radius ${radius}`);
    const request: Request & { op: "fillet" } = {
      op: "fillet", body: id, edges, radius,
      ...(names ? { names: { topology: names.topology, blend: ruleOf(names.blend) } } : {}),
      ...(namedOn ? { namedOn: namedOn.map((x) => (x === body ? null : this.id("fillet", x))) } : {}),
    };
    return this.built(this.run(request, `radius ${radius} on ${edges === "all" ? "all" : edges.length} edges`));
  }

  tessellate<P extends TessellationPurpose>(body: Body, purpose: P, tolerance = 0.01): TessellationFor<P> {
    this.alive("tessellate");
    if (purpose !== "display" && purpose !== "print") this.refuse("tessellate", `the purpose must be "display" or "print", not ${JSON.stringify(purpose)}`, `purpose ${String(purpose)}`);
    const input = `${purpose}, tolerance ${String(tolerance)}`;
    if (!(typeof tolerance === "number" && tolerance > 0 && Number.isFinite(tolerance))) this.refuse("tessellate", `the tolerance must be a positive number of mm, not ${String(tolerance)}`, input);
    if (isMeshBody(body)) return tessellateMesh(body, purpose, tolerance);
    return this.run({ op: "tessellate", body: this.id("tessellate", body), purpose, tolerance }, input) as TessellationFor<P>;
  }

  measure(body: Body): Measures {
    this.alive("measure");
    if (isMeshBody(body)) return measureMesh(body.mesh);
    return this.run({ op: "measure", body: this.id("measure", body) }, "body measures");
  }

  topology(body: Body): Topology {
    this.alive("topology");
    // A mesh has no faces, edges or corners a step can name.
    if (isMeshBody(body)) return { faces: [], edges: [], vertices: [] };
    return this.run({ op: "topology", body: this.id("topology", body) }, "body topology");
  }

  faceSurfaces(body: Body): FaceSurface[] {
    return [...this.run({ op: "faceSurfaces", body: this.id("faceSurfaces", body) }, "body faces")];
  }

  meets(a: Body, b: Body): boolean {
    return this.run({ op: "meets", a: this.id("meets", a), b: this.id("meets", b) }, "two bodies");
  }

  transform(body: Body, m: readonly number[]): Body {
    this.alive("transform");
    if (m.length !== 12 || !m.every(Number.isFinite)) this.refuse("transform", "the matrix must be 12 finite numbers", JSON.stringify(m));
    if (isMeshBody(body)) return meshBody(mapMesh(body.mesh, (x, y, z) => applyPoint(m, [x, y, z]), determinant(m) < 0));
    return this.body(this.run({ op: "transform", body: this.id("transform", body), matrix: m }, "1 body"));
  }

  facesShare(a: Body, i: number, b: Body, j: number): "same" | "opposite" | null {
    const summary = `face ${i} of one body and face ${j} of another`, request: Request = { op: "facesShare", a: this.id("facesShare", a), face: i, b: this.id("facesShare", b), other: j };
    this.places([i, j], "facesShare", summary);
    return this.run(request, summary) as "same" | "opposite" | null;
  }

  faceStays(a: Body, i: number, b: Body, j: number, between: readonly { readonly body: Body; readonly faces: readonly number[] }[]): boolean {
    const id = (x: Body) => this.id("faceStays", x);
    const request: Request = { op: "faceStays", a: id(a), face: i, b: id(b), other: j, between: between.map((x) => ({ body: id(x.body), faces: x.faces })) };
    const summary = `face ${i} of one body on faces of ${between.length + 1} others`;
    this.places([i, j, ...between.flatMap((x) => x.faces)], "faceStays", summary);
    return this.run(request, summary) as boolean;
  }

  readStep(bytes: Uint8Array, up: StepUp, frame: StepFrame = "file"): StepRead {
    this.alive("readStep");
    const summary = `STEP file of ${bytes.length} bytes, ${up} up${frame === "part" ? ", each in its part's frame" : ""}`;
    if (frame !== "file" && frame !== "part") this.refuse("readStep", `frame must be "file" or "part", not ${JSON.stringify(frame)}`, summary);
    if (!(bytes instanceof Uint8Array) || !bytes.length) this.refuse("readStep", "the file is empty", summary);
    if (up !== "z" && up !== "y") this.refuse("readStep", `up must be "z" or "y", not ${JSON.stringify(up)}`, summary);
    const { shapes, leftOut } = this.run({ op: "readStep", file: bytes, up, frame }, summary);
    return { shapes: shapes.map((s) => ({ ...s, body: this.body(s.body) })), leftOut };
  }

  /** A body as bytes that `readBody` takes, also in another instance of the same module. */
  writeBody(body: Body): Uint8Array {
    return this.run({ op: "writeBody", body: this.id("writeBody", body) }, "1 body");
  }

  readBody(bytes: Uint8Array): Body {
    return this.body(this.run({ op: "readBody", file: bytes }, `${bytes.length} bytes`));
  }

  /** Runs a request as it is, for what the seam has no method for: a deadline, the answer's history and times. */
  request<R extends Request>(request: R, budget?: Budget) {
    return this.session.run(request, budget);
  }

  /** What the module calls a body, for `request`. */
  idOf(body: Body): BodyId {
    return this.id("request", body);
  }

  /** `input` and `operation` are what a crash in the call names; the module names them itself in any other failure. */
  private run<R extends Request>(request: R, input: string, operation: string = request.op): AnswerTo<R> {
    const r = this.session.run(request, {}, input);
    if (r.ok) return r.value;
    throw thrown(r.failure.kind.type === "crashed" ? { ...r.failure, operation } : r.failure);
  }

  private built({ body, topology }: { readonly body: BodyId; readonly topology: Topology }): { body: Body; topology: Topology } {
    return { body: this.body(body), topology };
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

/** A naming function as the two texts it puts round a name: the only kind of rule the module knows. */
function ruleOf(rule: (replaced: string) => string): NameRule {
  const mark = "\0", parts = rule(mark).split(mark);
  if (parts.length !== 2) throw new KernelFailure("fillet", "not supported yet: a naming rule that does more than put a text before and after a name", "names");
  return { before: parts[0]!, after: parts[1]! };
}

export async function initModuleKernel(start: StartModule, source?: ModuleSource): Promise<ModuleKernel> {
  return new ModuleKernel(await KernelInstance.load(start, source));
}

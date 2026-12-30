// NuoCAD's own kernel module behind the GeometryKernel seam: the kernel the app, the package and the tests run on since step
// KM3 (the switch) of docs/plans/2026-12-27-occt-kernel-module.md. The gate compares its methods with those of the kernel
// before it (replicad.ts), until that one goes.
// Which request a method is, and what it returns of the answer, is in requests.ts.
//
// The operations, their names, refusals and checks are in the module (kernel/ops). Here are only what JavaScript has and
// the module has not: a body as an object that is freed when nothing holds it, mesh bodies, which are JavaScript's own
// (meshbody.ts), and the refusals of what JSON cannot carry: a number that is not finite, a word the types do not have.

import type { BodyLedger, KeepsBodies } from "./keeps.js";
import type { Restarts } from "./restarts.js";
import { applyPoint, determinant } from "../geom/placement.js";
import { mapMesh, measureMesh, type TriMesh } from "../mesh/trimesh.js";
import { KernelInstance, type AnswerTo, type KernelSession, type ModuleSource, type StartModule } from "./client/instance.js";
import type { BodyId, Budget, Notice, Request } from "./generated/api.js";
import { fairOptionsError, type FairOptions, type FairReport } from "./fair.js";
import { isMeshBody, meshBody, refuseMesh, tessellateMesh } from "./meshbody.js";
import { REQUESTS, type Bodies, type Method } from "./requests.js";
import { pieceNumbers } from "./spacePath.js";
import { MAX_TWIST_DEG } from "./twist.js";
import {
  KernelFailure, MIN_LENGTH_MM, MIN_SHELL_MM,
  type BlendSide, type Body, type BodyDistance, type BooleanOperation, type BooleanResult, type ChamferSize, type CornerShape, type CornerSide,
  type CornerTrim, type CylinderAxis, type EdgeAt, type EdgeCurve, type EdgeEnds, type EdgeTopology, type ExtendLimit, type ExtendMode,
  type ExtendOptions, type Extent, type FaceAmong, type FaceDescriptor, type FaceGeometry, type FaceSetRefusal, type FaceSetTool, type FaceSurface,
  type FilletNames, type Frame, type GeometryKernel, type LoftSection, type Measures, type NamedBody, type NetworkCurve, type PatchContinuity,
  type PatchEdge, type PlanarAxis, type PlanarPath, type PointToSkin, type PrimitiveSolid, type Profile, type ProfileLoop, type ProfileSegment,
  type RevolveSpan, type RoledBody, type RuledOptions, type SectionRegion, type SegmentChain, type ShellNames, type ShellOptions, type SpacePath,
  type SpacePiece, type SplitCut, type SplitEdges, type SplitLumps, type StepBody, type StepFrame, type StepProduct, type StepRead, type StepUp,
  type StitchOptions, type SweepOptions, type SweepOrientation, type SweepSection, type TessellationFor, type TessellationPurpose, type Topology,
  type TrimKeep, type TrimTool, type Vec3,
} from "./types.js";

/** The methods the module has. */
export const MODULE_METHODS = [
  "primitive", "extrude", "boolean", "fillet", "chamfer", "fullRound", "shell", "draftFaces", "offsetFaces", "thicken",
  "tessellate", "measure", "topology", "faceSurfaces", "meets", "transform", "facesShare", "faceStays", "readStep",
  "extrudeSheet", "revolveSheet", "sweepSheet", "loftSheet", "stitch", "unstitch", "reverseFaces", "patchRegions", "patchEdges", "trim", "split", "joinLumps", "untrim", "extend",
  "ruled", "blend", "matchSurface", "boundaryLoop", "boundaryNetwork", "surfaceCorner", "fairFaces",
  "lumps", "faceSetTool", "faceSlab", "triangles", "edgeCurve", "edgePieces", "edgesAt", "edgeEnds", "edgeTopology", "faceGeometry", "faceDescriptors", "facesAt", "facesAmong", "faceInside",
  "faceNormal", "faceNearest", "smoothFaces", "holds", "where", "distance", "signedDistances", "openEdges",
  "sweep", "sweepPath", "screwSweep", "revolve", "revolveProfiles", "loftProfiles", "wrap",
  "writeStep", "writeStepAssembly", "meshToSolid", "section", "sectionRegions", "silhouette",
] as const satisfies readonly Method[];
export type ModuleMethod = (typeof MODULE_METHODS)[number];

const MODELLING_RANGE_MM = 1e7;
/** Most pieces of a path (MAX_PIECES in kernel/ops/src/sweeps/path.rs). */
const MAX_PATH_PIECES = 1000;

/** Whether a number can count a face: the module's own numbers go from 0 to 2³² − 1. */
const isPlace = (k: number): boolean => Number.isInteger(k) && k >= 0 && k < 2 ** 32;
/** Whether there is nothing to draw, or a chain of nothing. */
const isEmpty = (chains: readonly SegmentChain[]): boolean => !chains.length || chains.some((c) => !c.length);
/** What a patch may bulge by, and the sentence for anything else. */
const isCrown = (crown: number): boolean => crown >= -0.9 && crown <= 3;
const CROWN_RANGE = "the crown must be between -0.9 and 3";
const facesWord = (faces: readonly number[] | "all"): string => (faces === "all" ? "every face" : `faces ${faces.join(", ")}`);
const frameNumbers = (f: Frame): readonly number[] => [...f.origin, ...f.xDir, ...f.yDir, ...f.normal];
const segmentNumbers = (s: ProfileSegment): readonly unknown[] => Object.values(s).flat(3) as unknown[];
const spanNumbers = (span: RevolveSpan): readonly number[] => ("toPoint" in span ? span.toPoint : "toPlane" in span ? [...span.toPlane.origin, ...span.toPlane.normal] : [span.start, span.sweep]);
/** How far a revolve turns, as its refusals say it (span_text in kernel/ops/src/sweeps/turn.rs). */
const spanText = (span: RevolveSpan): string =>
  "sweep" in span ? `from ${span.start}° through ${span.sweep}°` : "toPoint" in span ? `to [${span.toPoint.map((x) => Number(x.toFixed(6))).join(", ")}]` : "to a plane";

const profileSegments = (profiles: readonly Profile[]): readonly ProfileSegment[] => profiles.flatMap((p) => [p.outer, ...p.holes]).flatMap((l) => l.segments);
/** The last number that the module's own can be, for one that counts no face: no body has that many. */
const NO_FACE = 2 ** 32 - 1;
// Adding 0 makes -0 a 0, which is the only one of the two that is a whole number to the module.
const place = (face: number): number => (Number.isInteger(face) && face >= 0 && face < NO_FACE ? face + 0 : NO_FACE);

/** A method and its request, which names the bodies already: whatever is wrong with one of them has been said. */
interface Asked<M extends Method> { readonly method: M; readonly request: Request }

/** Closes the session of a kernel that nobody has any more, as that of a runtime a host dropped. The kernel's bodies went with
 *  it, and so did its own registry (`gone`), which then frees none of them; this one outlives every kernel. */
const dropped = new FinalizationRegistry<KernelSession>((session) => session.close());

/** How a kernel is made. */
export interface ModuleKernelOptions {
  /** As KernelInstance.open has it. */
  readonly trace?: boolean;
  /** False: only letGo and close free a body, and only close the session. */
  readonly finalizers?: boolean;
  /** Gives an instance that runs, to start again on after a crash; without it a crash is the end of the kernel. */
  readonly reload?: () => Promise<KernelInstance>;
}

export class ModuleKernel implements Pick<GeometryKernel, ModuleMethod | "memoryBytes">, KeepsBodies, Restarts {
  private running!: KernelInstance;
  private session!: KernelSession;
  /** What the module calls each body. The body itself says nothing of it. */
  private ids = new WeakMap<Body, BodyId>();
  /** The bodies of the instance that runs: a ledger from before a restart lists numbers that others have now. */
  private own = new WeakSet<BodyId>();
  /** The net below letGo, for bodies that no holder was named for. Null where a test has it switched off. */
  private gone: FinalizationRegistry<{ readonly id: BodyId; readonly ledger: BodyLedger | null }> | null = null;
  /** Whose bodies are being made. */
  private maker: BodyLedger | null = null;
  private starts = 0;
  private starting: Promise<void> | null = null;

  constructor(instance: KernelInstance, private readonly options: ModuleKernelOptions = {}) {
    this.begin(instance);
  }

  /** Starts on `instance`, without bodies. What an instance before it had is left with it: its session, its numbers, and the
   *  finalizers of its bodies, all of which would keep its memory. */
  private begin(instance: KernelInstance): void {
    if (this.session) dropped.unregister(this.session);
    const session = instance.open(this.options);
    this.running = instance;
    this.session = session;
    this.ids = new WeakMap();
    this.own = new WeakSet();
    this.gone = this.options.finalizers === false ? null : new FinalizationRegistry(({ id, ledger }) => {
      ledger?.live.delete(id.serial);
      session.release(id);
    });
    if (this.gone) dropped.register(this, session, session);
  }

  get instance(): KernelInstance {
    return this.running;
  }

  get crashed(): string | null {
    return this.running.crash?.message ?? null;
  }

  get restarted(): number {
    return this.starts;
  }

  restart(): Promise<void> {
    if (this.crashed === null) return Promise.resolve();
    const { reload } = this.options;
    if (!reload) return Promise.reject(new Error("this kernel has no way to start again"));
    return (this.starting ??= reload().then((instance) => {
      this.begin(instance);
      this.starts++;
    }).finally(() => (this.starting = null)));
  }

  ledger(): BodyLedger {
    return { live: new Map() };
  }

  madeFor<T>(ledger: BodyLedger, f: () => T): T {
    const before = this.maker;
    this.maker = ledger;
    try {
      return f();
    } finally {
      this.maker = before;
    }
  }

  takeOver(ledger: BodyLedger, bodies: ReadonlySet<Body>): void {
    for (const body of bodies) {
      const id = this.ids.get(body);
      if (id) ledger.live.set(id.serial, id);
    }
  }

  letGo(ledger: BodyLedger, held: ReadonlySet<Body>): number {
    const kept = new Set<number>();
    for (const body of held) {
      const id = this.ids.get(body);
      if (id) kept.add(id.serial);
    }
    const before = ledger.live.size;
    for (const [serial, id] of ledger.live) {
      if (kept.has(serial)) continue;
      ledger.live.delete(serial);
      if (this.own.has(id)) this.session.release(id);
    }
    return before - ledger.live.size;
  }

  /** Ends the kernel: every body of it is freed, whoever has it. */
  close(): void {
    this.session.close();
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
    const drawn = profileSegments(profiles).flatMap(segmentNumbers);
    this.finite([...lengths, ...frameNumbers(frame), ...drawn], "extrude", "extent, origin and profile must be finite", input);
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

  lumps(body: Body): Body[] {
    this.alive("lumps");
    if (isMeshBody(body)) return [body];
    return this.run(this.ask("lumps", body), "1 body");
  }

  faceSetTool(body: Body, faces: readonly number[], roles: readonly string[]): FaceSetTool | FaceSetRefusal {
    const asked = this.ask("faceSetTool", body, faces, roles), summary = `${faces.length} faces`;
    this.countFaces(faces, "faceSetTool", "the body", summary);
    return this.run(asked, summary);
  }

  faceSlab(body: Body, at: Vec3, from: number, to: number): { body: Body; topology: Topology } {
    const summary = `face at ${JSON.stringify(at)}, ${from} to ${to} mm`;
    this.finite([from, to, ...at], "faceSlab", `the offsets and the point must be finite and within ±${MODELLING_RANGE_MM} mm`, () => summary);
    // The module never sees a mesh: what is wrong with the numbers is said here, before anything is said of the body.
    if (isMeshBody(body)) {
      if ([from, to, ...at].some((x) => Math.abs(x) > MODELLING_RANGE_MM)) this.refuse("faceSlab", `the offsets and the point must be finite and within ±${MODELLING_RANGE_MM} mm`, summary);
      if (!(to - from >= MIN_LENGTH_MM)) this.refuse("faceSlab", `the slab must be at least ${MIN_LENGTH_MM} mm thick`, summary);
    }
    return this.run(this.ask("faceSlab", body, at, from, to), summary);
  }

  triangles(body: Body, tolerance: number): { readonly positions: Float64Array; readonly indices: Uint32Array } {
    this.alive("tessellate");
    if (isMeshBody(body)) return { positions: Float64Array.from(body.mesh.positions), indices: Uint32Array.from(body.mesh.indices) };
    return this.run(this.ask("triangles", body, tolerance), `triangles, tolerance ${tolerance}`, "tessellate");
  }

  edgeCurve(body: Body, at: Vec3): EdgeCurve | null {
    return this.run(this.ask("edgeCurve", body, at), `edge at ${JSON.stringify(at)}`);
  }

  edgePieces(body: Body, at: Vec3): SpacePiece[] | null {
    return this.run(this.ask("edgePieces", body, at), `edge at ${JSON.stringify(at)}`);
  }

  edgesAt(body: Body, at: Vec3): EdgeAt[] {
    return this.run(this.ask("edgesAt", body, at), `edges at ${JSON.stringify(at)}`);
  }

  edgeEnds(body: Body): EdgeEnds[] {
    return this.run(this.ask("edgeEnds", body), "the body's edges");
  }

  edgeTopology(body: Body): EdgeTopology {
    this.alive("edgeTopology");
    if (isMeshBody(body)) return { edges: [], faces: [] };
    return this.run(this.ask("edgeTopology", body), "body edges");
  }

  faceGeometry(body: Body, at: Vec3): FaceGeometry | null {
    return this.run(this.ask("faceGeometry", body, at), `face at ${JSON.stringify(at)}`);
  }

  faceDescriptors(body: Body): FaceDescriptor[] {
    return this.run(this.ask("faceDescriptors", body), "body faces");
  }

  facesAt(body: Body, at: Vec3, within?: number): number[] {
    return this.run(this.ask("facesAt", body, at, within), `faces at ${JSON.stringify(at)}`);
  }

  facesAmong(body: Body, indices: readonly number[]): FaceAmong[] {
    return this.run(this.ask("facesAmong", body, indices.map(place)), `faces ${indices.join(", ")}`);
  }

  faceInside(body: Body, index: number): Vec3 | null {
    return this.run(this.ask("faceInside", body, place(index)), `face ${index}`);
  }

  faceNormal(body: Body, index: number, at: Vec3): Vec3 | null {
    return this.run(this.ask("faceNormal", body, place(index), at), `face ${index}`);
  }

  faceNearest(body: Body, index: number, at: Vec3): { readonly at: Vec3; readonly normal: Vec3 } | null {
    return this.run(this.ask("faceNearest", body, place(index), at), `face ${index}`);
  }

  smoothFaces(body: Body, index: number): number[] {
    const asked = this.ask("smoothFaces", body, index);
    this.countFaces([index], "smoothFaces", "the body", `face ${index}`);
    return this.run(asked, `face ${index}`);
  }

  holds(body: Body, at: Vec3): boolean {
    // As today's adapter, which asks for the faces at the point first.
    if (isMeshBody(body)) this.id("facesAt", body);
    return this.run(this.ask("holds", body, at), `a point at ${JSON.stringify(at)}`);
  }

  where(body: Body, points: readonly Vec3[]): ("in" | "on" | "out")[] {
    return this.run(this.ask("where", body, points), "1 body");
  }

  distance(a: Body, b: Body, aFaces?: readonly number[], bFaces?: readonly number[], shift?: Vec3): BodyDistance {
    const summary = `two bodies${aFaces ? `, ${aFaces.length} face(s) of the first` : ""}${bFaces ? `, ${bFaces.length} face(s) of the second` : ""}${shift ? `, the first moved by ${JSON.stringify(shift)}` : ""}`;
    const asked = this.ask("distance", a, b, aFaces, bFaces, shift);
    this.countFaces(aFaces ?? [], "distance", "the first body", summary);
    this.countFaces(bFaces ?? [], "distance", "the second body", summary);
    return this.run(asked, summary);
  }

  signedDistances(body: Body, points: readonly Vec3[]): PointToSkin[] {
    return this.run(this.ask("signedDistances", body, points), `${points.length} point(s) and a body`);
  }

  openEdges(body: Body): number {
    this.alive("openEdges");
    if (isMeshBody(body)) return body.defects.open + body.defects.overShared;
    return this.run(this.ask("openEdges", body), "open edges");
  }

  readStep(bytes: Uint8Array, up: StepUp, frame: StepFrame = "file"): StepRead {
    this.alive("readStep");
    const summary = `STEP file of ${bytes.length} bytes, ${up} up${frame === "part" ? ", each in its part's frame" : ""}`;
    if (frame !== "file" && frame !== "part") this.refuse("readStep", `frame must be "file" or "part", not ${JSON.stringify(frame)}`, summary);
    if (!(bytes instanceof Uint8Array) || !bytes.length) this.refuse("readStep", "the file is empty", summary);
    if (up !== "z" && up !== "y") this.refuse("readStep", `up must be "z" or "y", not ${JSON.stringify(up)}`, summary);
    return this.run(this.ask("readStep", bytes, up, frame), summary);
  }

  stitch(parts: readonly NamedBody[], tolerance: number, options: StitchOptions = {}): { body: Body; topology: Topology; open: number; seams: number | null } {
    const asked = this.ask("stitch", parts, tolerance, options), summary = `${parts.length} bodies, tolerance ${tolerance}`;
    if (!parts.length) this.refuse("stitch", "nothing to stitch", summary);
    this.finite([tolerance], "stitch", "the tolerance must be a finite length of 0 or more", () => summary);
    return this.run(asked, summary);
  }

  unstitch(source: NamedBody, faces: readonly number[] | "all"): { taken: { body: Body; topology: Topology }; rest: { body: Body; topology: Topology } | null } {
    const asked = this.ask("unstitch", source, faces), summary = facesWord(faces);
    this.picked(source.body, faces, "unstitch", summary);
    return this.run(asked, summary);
  }

  reverseFaces(source: NamedBody, faces: readonly number[] | "all"): { body: Body; topology: Topology } {
    const asked = this.ask("reverseFaces", source, faces), summary = facesWord(faces);
    this.picked(source.body, faces, "reverseFaces", summary);
    return this.run(asked, summary);
  }

  extrudeSheet(chains: readonly SegmentChain[], frame: Frame, extent: Extent): { body: Body; topology: Topology } {
    const input = () => JSON.stringify(extent), segments = chains.flat();
    const summary = `${chains.length} chain(s), ${segments.length} curves`;
    this.alive("extrudeSheet");
    if (isEmpty(chains)) this.refuse("extrudeSheet", "no curves to extrude", summary);
    // A sheet has no taper, and today's adapter takes no notice of one.
    const untapered: Extent = extent.type === "span" ? { type: "span", low: extent.low, high: extent.high } : extent;
    const lengths = extent.type === "span" ? [extent.low, extent.high] : [extent.distance];
    this.finite([...lengths, ...frameNumbers(frame), ...segments.flatMap(segmentNumbers)], "extrudeSheet", "extent, origin and curves must be finite", input, {
      [`extent must be at least ${MIN_LENGTH_MM} mm`]: !((extent.type === "span" ? extent.high - extent.low : extent.distance) >= MIN_LENGTH_MM),
    });
    return this.run(this.ask("extrudeSheet", chains, frame, untapered), summary);
  }

  revolveSheet(chains: readonly SegmentChain[], frame: Frame, axis: PlanarAxis, span: RevolveSpan, options: { faced: boolean; solid: boolean }): { body: Body; topology: Topology } {
    this.alive("revolveSheet");
    const segments = chains.flat(), summary = `${chains.length} chain(s), ${segments.length} curves, ${spanText(span)}`;
    this.finite([...spanNumbers(span), ...frameNumbers(frame), ...axis.origin, ...axis.direction, ...segments.flatMap(segmentNumbers)], "revolve", `the profile, the axis and the angles must be finite and within ±${MODELLING_RANGE_MM} mm`, () => summary, { "no curves to revolve": isEmpty(chains) });
    return this.run(this.ask("revolveSheet", chains, frame, axis, span, options), summary, "revolve");
  }

  sweepSheet(chains: readonly SegmentChain[], frame: Frame, path: PlanarPath, options: SweepOptions & { faced: boolean; solid: boolean }): { body: Body; topology: Topology } {
    this.alive("sweepSheet");
    const segments = chains.flat(), summary = `${chains.length} chain(s), ${segments.length} curves, along a ${path.segments.length}-piece path`;
    const toward = typeof options.orientation === "string" ? [] : options.orientation;
    this.finite([...frameNumbers(path.frame), ...frameNumbers(frame), ...[...path.segments, ...segments].flatMap(segmentNumbers), ...toward], "sweep", `the path and the profile must be finite and within ±${MODELLING_RANGE_MM} mm`, () => summary, {
      "no curves to sweep": isEmpty(chains),
      "the path needs at least one curve": !path.segments.length,
    });
    if (options.scale !== undefined) this.finite([options.scale], "sweep", "the end scale must be within 0.01…100", () => summary);
    return this.run(this.ask("sweepSheet", chains, frame, path, options), summary, "sweep");
  }

  loftSheet(sections: readonly { readonly frame: Frame; readonly chain: SegmentChain }[], options: { faced: boolean; solid: boolean }): { body: Body; topology: Topology } {
    this.alive("loftSheet");
    const summary = `${sections.length} sections`;
    this.finite(sections.flatMap((s) => [...frameNumbers(s.frame), ...s.chain.flatMap(segmentNumbers)]), "loft", "the sections must be finite", () => summary, { "a loft needs two or more sections": sections.length < 2 });
    return this.run(this.ask("loftSheet", sections, options), summary, "loft");
  }

  patchRegions(profiles: readonly Profile[], frame: Frame): { body: Body; topology: Topology } {
    const segments = profiles.flatMap((p) => [p.outer, ...p.holes]).flatMap((l) => l.segments), summary = `${profiles.length} regions, ${segments.length} curves`;
    this.finite([...frameNumbers(frame), ...segments.flatMap(segmentNumbers)], "patchRegions", "the regions and their plane must be finite", () => summary, { "no region to patch": !profiles.length });
    return this.run(this.ask("patchRegions", profiles, frame), summary);
  }

  trim(source: NamedBody, tool: TrimTool, keep: TrimKeep): { body: Body; topology: Topology } {
    const picks = "side" in keep ? [keep.side] : keep.regions, summary = `${tool.kind} tool, keep ${JSON.stringify(picks)}`;
    const asked = this.ask("trim", source, tool, keep);
    if (picks.length) this.tool(tool, "trim", summary);
    this.finite(picks.flat(), "trim", "the points to keep must be finite", () => summary);
    return this.run(asked, summary);
  }

  split(source: NamedBody, cuts: readonly SplitCut[], sides?: readonly string[]): SplitLumps {
    const asked = this.ask("split", source, cuts, sides), summary = `${cuts.length} cut(s): ${cuts.map((c) => c.tool.kind).join(", ")}`;
    for (const { tool } of cuts) {
      if (tool.kind === "faces") {
        if (tool.faces !== "all" && tool.faces.some((k) => !isPlace(k))) this.refuse("split", "the tool body has no such face", summary);
      } else this.tool(tool.kind === "curves" ? { kind: "curves", chains: [tool.chain], frame: tool.frame, along: tool.frame.normal } : tool, "split", summary);
    }
    return this.run(asked, summary);
  }

  joinLumps(lumps: readonly RoledBody[], edges: SplitEdges): { body: Body; topology: Topology } {
    // Its failures are the split's: a user knows of no second operation.
    this.alive("split");
    return this.run(this.ask("joinLumps", lumps, edges), `${lumps.length} piece(s)`, "split");
  }

  untrim(source: NamedBody, face: number, holes: readonly Vec3[] | "all", outer: boolean, inPlace: boolean): { body: Body; topology: Topology } {
    const asked = this.ask("untrim", source, face, holes, outer, inPlace);
    const summary = `face ${face}, holes ${holes === "all" ? "all" : JSON.stringify(holes)}${outer ? ", outer" : ""}${inPlace ? ", in place" : ""}`;
    this.picked(source.body, [face], "untrim", summary);
    return this.run(asked, summary);
  }

  patchEdges(sources: readonly NamedBody[], edges: readonly PatchEdge[], points: readonly Vec3[], crown: number, asSaved?: boolean): { body: Body; topology: Topology } {
    const asked = this.ask("patchEdges", sources, edges, points, crown, asSaved), summary = `${edges.length} edges, ${points.length} points, crown ${crown}`;
    if (!edges.length) this.refuse("patchEdges", "no edge to patch", summary);
    if (!isCrown(crown)) this.refuse("patchEdges", CROWN_RANGE, summary);
    for (const { at } of edges) this.finite(at, "patchEdges", `no edge of the bodies at (${at.map((x) => +x.toPrecision(6)).join(", ")})`, () => summary);
    this.finite(points.flat(), "patchEdges", "the points must be finite", () => summary);
    return this.run(asked, summary);
  }

  extend(source: NamedBody, edges: readonly Vec3[], mode: ExtendMode, limit: ExtendLimit, options: ExtendOptions): { body: Body; topology: Topology; meets?: "own" | "unread" | "other" } {
    const how = "distance" in limit ? `${limit.distance} mm` : "upTo" in limit ? `up to a ${limit.upTo.kind}` : "to the surface's bounds";
    // Only a law strip has an angle: the other modes take no notice of what is there. A broken one of a strip is refused below.
    const angle = mode === "law" && Number.isFinite(options.angle) ? options.angle : 0;
    const asked = this.ask("extend", source, edges, mode, limit, { ...options, angle }), summary = `${edges.length} edge(s), ${mode}, ${how}`;
    if (!edges.length) this.refuse("extend", "no edge to extend", summary);
    if ("distance" in limit && !(limit.distance > 0 && limit.distance <= 1_000_000)) this.refuse("extend", limit.distance > 0 ? "the extension distance must be at most 1000000 mm" : "the extension distance must be positive", summary);
    if (mode === "law" && !("bounds" in limit)) this.finite([options.angle], "extend", "a law strip's angle must lie between -90 and 90 deg", () => summary);
    if ("upTo" in limit) this.tool(limit.upTo, "extend", summary);
    return this.run(asked, summary);
  }

  ruled(source: NamedBody, edges: readonly Vec3[], options: RuledOptions): { body: Body; topology: Topology } {
    // A face that is none of the body's borders no edge: as if none was picked.
    const asked = this.ask("ruled", source, edges, { ...options, face: options.face !== null && isPlace(options.face) ? options.face : null });
    const { distance, mode } = options, summary = `${edges.length} edges, distance ${distance}, ${mode.kind}${options.flip ? ", flipped" : ""}`;
    const before = {
      "the distance must be positive and finite": !(distance > 0 && distance < 1e6),
      "pick the edges of a chain": !edges.length,
      "the angle must be finite, a full turn at most": mode.kind === "angle" && !(Math.abs(mode.angle) <= 2 * Math.PI),
    };
    this.finite([distance], "ruled", "the distance must be positive and finite", () => summary);
    if (mode.kind === "angle") this.finite([mode.angle, ...(mode.reference ?? [])], "ruled", "the reference direction must be finite", () => summary, before);
    else if (mode.kind === "direction") this.finite(mode.direction, "ruled", "the direction must be finite", () => summary, before);
    return this.run(asked, summary);
  }

  blend(from: BlendSide, to: BlendSide): { body: Body; topology: Topology } {
    const asked = this.ask("blend", from, to), summary = `${from.edges.length} + ${to.edges.length} edges, ${from.continuity}/${to.continuity}`;
    this.finite([...(from.seam ?? []), ...(to.seam ?? [])], "blend", "the seams must be finite", () => summary);
    return this.run(asked, summary);
  }

  matchSurface(source: NamedBody, face: number, target: NamedBody, edges: readonly Vec3[], order: PatchContinuity, asSaved?: boolean): { body: Body; topology: Topology } {
    this.alive("match");
    const summary = `face ${face}, ${edges.length} target edge(s), ${order}`;
    const asked = this.ask("matchSurface", source, face, target, edges, order, asSaved);
    if (!isPlace(face)) this.refuse("match", `the body has no face ${face}`, summary);
    return this.run(asked, summary, "match");
  }

  boundaryLoop(frame: Frame, sides: readonly { readonly chain: SegmentChain; readonly label: string; readonly continuity: PatchContinuity }[], crown: number): { body: Body; topology: Topology } {
    this.alive("boundaryLoop");
    const summary = `${sides.length} curves, crown ${crown}`;
    if (sides.length < 2 || sides.length > 4) this.refuse("boundary", "a boundary patch runs through 2 to 4 curves", summary);
    if (!isCrown(crown)) this.refuse("boundary", CROWN_RANGE, summary);
    this.finite([...frameNumbers(frame), ...sides.flatMap((s) => s.chain).flatMap(segmentNumbers)], "boundary", "the curves and their plane must be finite", () => summary, {
      "not supported yet: a crown on a patch through three or four curves (it is the flat patch of its sides)": crown !== 0 && sides.length > 2,
    });
    return this.run(this.ask("boundaryLoop", frame, sides, crown), summary, "boundary");
  }

  boundaryNetwork(u: readonly NetworkCurve[], v: readonly NetworkCurve[]): { body: Body; topology: Topology; off: string | null } {
    this.alive("boundaryNetwork");
    const summary = `${u.length} u-curves, ${v.length} v-curves`;
    this.finite([...u, ...v].flatMap((c) => ("point" in c ? c.point : [...frameNumbers(c.frame), ...c.chain.flatMap(segmentNumbers)])), "boundary", "the curves and their planes must be finite", () => summary, {
      "a network needs two or more u-curves": u.length < 2,
      "a network needs two or more v-curves, or none": v.length === 1,
    });
    return this.run(this.ask("boundaryNetwork", u, v), summary, "boundary");
  }

  surfaceCorner(a: CornerSide, b: CornerSide, shape: CornerShape, trim: CornerTrim): { body: Body; topology: Topology } {
    const round = shape.kind === "fillet", size = round ? shape.radius : shape.distance, operation = round ? "surfaceFillet" : "surfaceChamfer";
    this.alive(operation);
    const asked = this.ask("surfaceCorner", a, b, shape, trim), summary = `${shape.kind} ${size} mm between ${a.name} and ${b.name}, trim ${trim}`;
    this.finite([size], operation, `the ${round ? "radius" : "distance"} must be finite and at least ${MIN_LENGTH_MM} mm`, () => summary);
    if (!round) this.finite([shape.distance2, shape.angle], operation, "the second distance and the angle must be finite", () => summary);
    this.finite([...a.keep, ...b.keep], operation, "the points on what is kept must be finite", () => summary);
    return this.run(asked, summary, operation);
  }

  fairFaces(source: NamedBody, faces: readonly number[] | "all", options: FairOptions): { body: Body; topology: Topology; report: FairReport } {
    this.alive("fair");
    const summary = `${facesWord(faces)}, strength ${options.strength}, ${options.iterations} step(s), tolerance ${options.tolerance}${options.keepEdges ? ", edges kept" : ""}`;
    const asked = this.ask("fairFaces", source, faces, options), bad = fairOptionsError(options);
    if (bad) this.refuse("fair", bad, summary);
    this.picked(source.body, faces, "fair", summary);
    return this.run(asked, summary, "fair");
  }

  sweep(section: ProfileLoop, path: PlanarPath, binormal: Vec3): { body: Body; topology: Topology } {
    const summary = `a ${section.segments.length}-piece section along a ${path.segments.length}-piece path`;
    const drawn = [...path.segments, ...section.segments].flatMap(segmentNumbers);
    this.finite([...binormal, ...frameNumbers(path.frame), ...drawn], "sweep", `the path, the section and the binormal must be finite and within ±${MODELLING_RANGE_MM} mm`, () => summary, {
      "the path and the section need at least one piece each": !path.segments.length || !section.segments.length,
    });
    return this.run(this.ask("sweep", section, path, binormal), summary);
  }

  sweepPath(section: SweepSection, path: SpacePath, orientation: SweepOrientation, twist?: number, asSaved?: boolean): { body: Body; topology: Topology } {
    const holes = section.holes.length ? ` with ${section.holes.length} hole(s)` : "";
    const summary = `a ${section.outer.segments.length}-piece section${holes} along a ${path.pieces.length}-piece path`;
    const loops = [section.outer, ...section.holes], drawn = loops.flatMap((l) => l.segments).flatMap(segmentNumbers), along = path.pieces.flatMap(pieceNumbers);
    const before = {
      [`the path needs 1…${MAX_PATH_PIECES} segments`]: !path.pieces.length || path.pieces.length > MAX_PATH_PIECES,
      "every loop of the section needs at least one piece": loops.some((l) => !l.segments.length),
    };
    this.finite([...frameNumbers(section.frame), ...(typeof orientation === "string" ? [] : orientation.direction), ...along, ...drawn], "sweep", `the path and the section must be finite and within ±${MODELLING_RANGE_MM} mm`, () => summary, before);
    if (twist !== undefined) this.finite([twist], "sweep", `the sweep twist must be within four turns (${MAX_TWIST_DEG} deg)`, () => (Object.values(before).some(Boolean) ? summary : `${twist} deg`), before);
    return this.run(this.ask("sweepPath", section, path, orientation, twist, asSaved), summary, "sweep");
  }

  screwSweep(section: ProfileLoop, frame: Frame, axis: { readonly origin: Vec3; readonly direction: Vec3 }, pitch: number, turns: number): { body: Body; topology: Topology } {
    const summary = `a ${section.segments.length}-piece section, pitch ${pitch} mm, ${turns} turns`;
    this.finite([...frameNumbers(frame), ...axis.origin, ...axis.direction, pitch, turns, ...section.segments.flatMap(segmentNumbers)], "coil", `the section, the axis and the height must be finite and within ±${MODELLING_RANGE_MM} mm`, () => summary, {
      "the section needs at least one piece": !section.segments.length,
    });
    return this.run(this.ask("screwSweep", section, frame, axis, pitch, turns), summary, "coil");
  }

  revolve(section: ProfileLoop, frame: Frame, axis: PlanarAxis, angle: number): { body: Body; topology: Topology } {
    const summary = `a ${section.segments.length}-piece section turned ${angle}°`;
    this.finite([angle, ...frameNumbers(frame), ...axis.origin, ...axis.direction, ...section.segments.flatMap(segmentNumbers)], "revolve", `the section, the axis and the angle must be finite and within ±${MODELLING_RANGE_MM} mm`, () => summary, {
      "the section needs at least one piece": !section.segments.length,
    });
    return this.run(this.ask("revolve", section, frame, axis, angle), summary);
  }

  revolveProfiles(profiles: readonly Profile[], frame: Frame, axis: PlanarAxis, span: RevolveSpan): { body: Body; topology: Topology } {
    const segments = profileSegments(profiles), summary = `${profiles.length} profile(s), ${segments.length} curves, ${spanText(span)}`;
    this.finite([...spanNumbers(span), ...frameNumbers(frame), ...axis.origin, ...axis.direction, ...segments.flatMap(segmentNumbers)], "revolve", `the profile, the axis and the angles must be finite and within ±${MODELLING_RANGE_MM} mm`, () => summary, { "no profile to revolve": !profiles.length });
    return this.run(this.ask("revolveProfiles", profiles, frame, axis, span), summary, "revolve");
  }

  loftProfiles(sections: readonly LoftSection[]): { body: Body; topology: Topology; crosses: boolean } {
    const summary = `${sections.length} sections`;
    const drawn = sections.flatMap((s) => ("point" in s ? s.point : [...frameNumbers(s.frame), ...profileSegments([s.profile]).flatMap(segmentNumbers)]));
    const drawnOn = sections.filter((s) => "profile" in s), holes = drawnOn[0]?.profile.holes.length ?? 0;
    this.finite(drawn, "loft", "the sections must be finite", () => summary, {
      "a loft needs two or more sections, one of them a profile": sections.length < 2 || !drawnOn.length,
      "every section needs the same number of holes": drawnOn.some((s) => s.profile.holes.length !== holes),
      "a loft to a point takes sections without holes": holes > 0 && drawnOn.length !== sections.length,
    });
    return this.run(this.ask("loftProfiles", sections), summary, "loft");
  }

  wrap(profiles: readonly Profile[], frame: Frame, wall: CylinderAxis, from: number, to: number): { body: Body; topology: Topology } {
    const segments = profileSegments(profiles);
    const summary = `${profiles.length} profile(s), ${segments.length} curves, radius ${from} to ${to} mm round a wall of radius ${wall.radius} mm`;
    this.finite([from, to, wall.radius, ...wall.origin, ...wall.axis, ...frameNumbers(frame), ...segments.flatMap(segmentNumbers)], "wrap", `the profiles, the frame and the wall must be finite and within ±${MODELLING_RANGE_MM} mm`, () => summary, { "no profile to wrap": !profiles.length });
    return this.run(this.ask("wrap", profiles, frame, wall, from, to), summary);
  }

  writeStep(product: string, bodies: readonly StepBody[]): string {
    this.alive("writeStep");
    const summary = `${bodies.length} bodies as ${JSON.stringify(product)}`;
    return this.run(this.ask("writeStep", product, bodies), summary);
  }

  writeStepAssembly(products: readonly StepProduct[], root: number): string {
    this.alive("writeStepAssembly");
    const summary = `an assembly of ${products.length} products`;
    const place = (i: number) => Number.isInteger(i) && i >= 0 && i < 2 ** 32;
    if (!place(root)) this.refuse("writeStepAssembly", `no product ${root} to write`, summary);
    const placed = new Set([root]);
    for (const i of placed) for (const c of products[i]?.children ?? []) {
      if (!place(c.product)) this.refuse("writeStepAssembly", `a product is placed that is not in the list (${c.product})`, summary);
      placed.add(c.product);
    }
    // What nothing places is not looked at: its bodies may be gone, or another kernel's.
    const asked = Array.from(products, (p, i) => (placed.has(i) ? p : { name: "", bodies: [], children: [] }));
    return this.run(this.ask("writeStepAssembly", asked, root), summary);
  }

  meshToSolid(body: Body, tolerance: number): { body: Body; topology: Topology } {
    this.alive("meshToSolid");
    const asked = this.ask("meshToSolid", body, tolerance);
    const summary = `a mesh of ${isMeshBody(body) ? body.mesh.indices.length / 3 : 0} triangles, tolerance ${tolerance} mm`;
    if (!Number.isFinite(tolerance)) this.refuse("meshToSolid", `the tolerance must be more than 0 and at most 10 mm, not ${tolerance}`, summary);
    return this.run(asked, summary);
  }

  section(body: Body, frame: Frame, faceAt?: Vec3): EdgeCurve[] {
    return this.run(this.ask("section", body, frame, faceAt), `plane through ${JSON.stringify(frame.origin)}`);
  }

  sectionRegions(body: Body, plane: { readonly origin: Vec3; readonly normal: Vec3 }): SectionRegion[] {
    return this.run(this.ask("sectionRegions", body, plane), `plane through ${JSON.stringify(plane.origin)}`);
  }

  silhouette(body: Body, frame: Frame): EdgeCurve[] {
    return this.run(this.ask("silhouette", body, frame), `along ${JSON.stringify(frame.normal)}`);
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
    this.own.add(id);
    this.maker?.live.set(id.serial, id);
    this.gone?.register(body, { id, ledger: this.maker });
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
    if (faces.some((k) => !isPlace(k))) this.refuse(operation, "no such face", input);
  }

  /** The same for faces of a body, in the sentence the module has for a face that is not there. */
  private picked(body: Body, faces: readonly number[] | "all", operation: string, input: string): void {
    const wrong = faces === "all" ? undefined : faces.find((k) => !isPlace(k));
    if (wrong !== undefined) this.refuse(operation, `the body has no face ${wrong} (it has ${this.topology(body).faces.length})`, input);
  }

  /** Refuses what a cutting tool can't carry to the module. */
  private tool(tool: TrimTool, operation: string, input: string): void {
    const summary = () => input;
    if (tool.kind === "plane") {
      this.finite(tool.normal, operation, "the plane's normal must not be zero", summary);
      this.finite(tool.origin, operation, "the plane's point must be finite", summary);
    } else if (tool.kind === "surface") {
      if (!isPlace(tool.face)) this.refuse(operation, `the tool body has no face ${tool.face}`, input);
    } else if (tool.kind === "curves") {
      this.finite(tool.along, operation, "the direction the curves are swept along must not be zero", summary);
      this.finite([...frameNumbers(tool.frame), ...tool.chains.flat().flatMap(segmentNumbers)], operation, "the curves and their plane must be finite", summary);
    }
  }

  /** The same, naming the number: `whose` body has no such face. */
  private countFaces(faces: readonly number[], operation: string, whose: string, input: string): void {
    const bad = faces.find((k) => place(k) !== k);
    if (bad !== undefined) this.refuse(operation, `${whose} has no face ${bad}`, input);
  }

  /** Refuses a number that is not finite, which no request can hold. `before`: what today's adapter refuses ahead of that,
   *  and whether it holds; where every number is finite, the module says it itself. */
  private finite(numbers: readonly unknown[], operation: string, detail: string, input: () => string, before: Readonly<Record<string, boolean>> = {}): void {
    this.alive(operation);
    if (!numbers.some((x) => typeof x === "number" && !Number.isFinite(x))) return;
    this.refuse(operation, Object.keys(before).find((why) => before[why]) ?? detail, input());
  }
}

export async function initModuleKernel(start: StartModule, source?: ModuleSource, options?: { readonly trace?: boolean }): Promise<ModuleKernel> {
  const reload = () => KernelInstance.load(start, source);
  return new ModuleKernel(await reload(), { reload, ...options });
}

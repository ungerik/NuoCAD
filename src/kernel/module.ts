// NuoCAD's own kernel module behind the GeometryKernel seam (step KM0, the gate, of
// docs/plans/2026-12-27-occt-kernel-module.md, and step KM2, the operations). The gate compares its methods with today's
// adapter (replicad.ts). A method it has not yet is not here, so a call of one fails at once.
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
import { pieceNumbers } from "./spacePath.js";
import { MAX_TWIST_DEG } from "./twist.js";
import {
  KernelFailure, MIN_LENGTH_MM, MIN_SHELL_MM,
  type Body, type BodyDistance, type BooleanOperation, type BooleanResult, type ChamferSize, type CylinderAxis, type EdgeAt, type EdgeCurve, type EdgeEnds,
  type EdgeTopology, type Extent, type FaceAmong, type FaceDescriptor, type FaceGeometry, type FaceSetRefusal, type FaceSetTool, type FaceSurface,
  type FilletNames, type Frame, type GeometryKernel, type LoftSection, type Measures, type NamedBody, type PlanarAxis, type PlanarPath, type PointToSkin,
  type PrimitiveSolid, type Profile, type ProfileLoop, type ProfileSegment, type RevolveSpan, type RoledBody, type SectionRegion, type ShellNames,
  type ShellOptions, type SpacePath, type SpacePiece, type StepBody, type StepFrame, type StepProduct, type StepRead, type StepUp, type SweepOrientation,
  type SweepSection, type TessellationFor, type TessellationPurpose, type Topology, type Vec3,
} from "./types.js";

/** The methods the module has. */
export const MODULE_METHODS = [
  "primitive", "extrude", "boolean", "fillet", "chamfer", "fullRound", "shell", "draftFaces", "offsetFaces", "thicken",
  "tessellate", "measure", "topology", "faceSurfaces", "meets", "transform", "facesShare", "faceStays", "readStep",
  "lumps", "faceSetTool", "faceSlab", "triangles", "edgeCurve", "edgePieces", "edgesAt", "edgeEnds", "edgeTopology", "faceGeometry", "faceDescriptors", "facesAt", "facesAmong", "faceInside",
  "faceNormal", "faceNearest", "smoothFaces", "holds", "where", "distance", "signedDistances", "openEdges",
  "sweep", "sweepPath", "screwSweep", "revolve", "revolveProfiles", "loftProfiles", "wrap",
  "writeStep", "writeStepAssembly", "meshToSolid", "section", "sectionRegions", "silhouette",
] as const satisfies readonly Method[];
export type ModuleMethod = (typeof MODULE_METHODS)[number];

const MODELLING_RANGE_MM = 1e7;
/** Most pieces of a path (MAX_PIECES in kernel/ops/src/sweeps/path.rs). */
const MAX_PATH_PIECES = 1000;

const frameNumbers = (f: Frame): readonly number[] => [...f.origin, ...f.xDir, ...f.yDir, ...f.normal];
const segmentNumbers = (s: ProfileSegment): readonly unknown[] => Object.values(s).flat(3) as unknown[];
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
    const turn = "toPoint" in span ? span.toPoint : "toPlane" in span ? [...span.toPlane.origin, ...span.toPlane.normal] : [span.start, span.sweep];
    this.finite([...turn, ...frameNumbers(frame), ...axis.origin, ...axis.direction, ...segments.flatMap(segmentNumbers)], "revolve", `the profile, the axis and the angles must be finite and within ±${MODELLING_RANGE_MM} mm`, () => summary, { "no profile to revolve": !profiles.length });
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
  return new ModuleKernel(await KernelInstance.load(start, source), options);
}

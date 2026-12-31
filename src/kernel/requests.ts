// Every method of GeometryKernel as a request to NuoCAD's kernel module, and the module's answer as what the method
// returns (docs/kernel-api.md, "Requests"). Data only: src/kernel/module.ts sends the requests, and the comparison of two
// modules and the tests read recorded calls with the same table.
//
// The two sides differ in how a body is written: an object here, an id of its session there. What a caller may leave out
// here (a tolerance, an option) has its value there.

import type { TriMesh } from "../mesh/trimesh.js";
import type * as api from "./generated/api.js";
import {
  KernelFailure,
  type BlendSide, type Body, type CornerSide, type ExtendLimit, type GeometryKernel, type NamedBody, type RoledBody, type SplitTool, type StepBody, type StepRead, type TessellationFor,
  type TessellationPurpose, type Topology, type TrimTool,
} from "./types.js";

/** The methods that are requests: all but `memoryBytes`, which the client answers without one. */
export type Method = Exclude<keyof GeometryKernel, "memoryBytes">;

/** What a kernel knows of its bodies. */
export interface Bodies {
  /** The id of an exact body. Refuses a mesh body and one that is not this kernel's. */
  id(body: Body): api.BodyId;
  body(id: api.BodyId): Body;
  /** The mesh of a mesh body; null for an exact one. */
  mesh(body: Body): TriMesh | null;
  meshBody(mesh: TriMesh): Body;
}

type RequestOf<M extends Method> = Extract<api.Request, { readonly op: M }>;
type Entry<M extends Method> = {
  readonly request: (b: Bodies, ...args: Parameters<GeometryKernel[M]>) => RequestOf<M>;
  /** `notices` is what the module found besides, of which only some methods tell. */
  readonly answer: (b: Bodies, value: api.Answers[M], notices: readonly api.Notice[]) => ReturnType<GeometryKernel[M]>;
};

const same = <T>(_: Bodies, value: T): T => value;
/** A list as one the caller owns: the types of the answers are read only. */
const own = <T>(_: Bodies, value: readonly T[]): T[] => [...value];
const built = <T extends { readonly body: api.BodyId; readonly topology: Topology }>(b: Bodies, value: T): Omit<T, "body"> & { body: Body; topology: Topology } => ({ ...value, body: b.body(value.body) });
const text = (_: Bodies, bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const named = (b: Bodies, x: NamedBody): api.NamedBody => ({ body: b.id(x.body), topology: x.topology });
const roled = (b: Bodies, x: RoledBody): api.RoledBody => ({ body: b.id(x.body), faceRoles: x.faceRoles });
const blendSide = (b: Bodies, x: BlendSide): api.BlendSide => ({ ...x, source: named(b, x.source) });
const cornerSide = (b: Bodies, x: CornerSide): api.CornerSide => ({ ...x, source: named(b, x.source) });
const trimTool = (b: Bodies, x: TrimTool): api.TrimTool => (x.kind === "sheet" || x.kind === "surface" ? { ...x, body: b.id(x.body) } : x);
const splitTool = (b: Bodies, x: SplitTool): api.SplitTool => (x.kind === "surface" || x.kind === "faces" ? { ...x, body: b.id(x.body) } : x);
const limitOf = (b: Bodies, x: ExtendLimit): api.ExtendLimit => ("upTo" in x ? { upTo: trimTool(b, x.upTo) } : x);
/** A mesh body's triangles, without their paint, which no operation needs; null for an exact body. */
const triangles = (b: Bodies, body: Body): api.Mesh | null => {
  const mesh = b.mesh(body);
  return mesh && { positions: mesh.positions, indices: mesh.indices };
};
const stepBody = (b: Bodies, x: StepBody): api.StepBody => ({ ...x, body: triangles(b, x.body) ?? b.id(x.body) });
/** The bodies whose edges a fillet's midpoints were read from; null for the filleted body itself. */
const namedOn = (b: Bodies, body: Body, on: readonly Body[]) => on.map((x) => (x === body ? null : b.id(x)));

export const REQUESTS: { readonly [M in Method]: Entry<M> } = {
  // a. Solids and reads
  primitive: { request: (_, solid, frame) => ({ op: "primitive", solid, frame }), answer: built },
  extrude: { request: (_, profiles, frame, extent) => ({ op: "extrude", profiles, frame, extent }), answer: built },
  boolean: {
    request: (b, operation, target, tools) => ({ op: "boolean", operation, target: roled(b, target), tools: tools.map((t) => roled(b, t)) }),
    answer: (b, r) => ({ ...r, body: r.body && b.body(r.body) }),
  },
  lumps: { request: (b, body) => ({ op: "lumps", body: b.id(body) }), answer: (b, ids) => ids.map((id) => b.body(id)) },
  transform: { request: (b, body, matrix) => ({ op: "transform", body: b.id(body), matrix }), answer: (b, id) => b.body(id) },
  faceSetTool: {
    request: (b, body, faces, roles) => ({ op: "faceSetTool", body: b.id(body), faces, roles }),
    answer: (b, r) => (typeof r === "string" ? r : { ...r, tools: r.tools.map((t) => ({ ...t, body: b.body(t.body) })) }),
  },
  faceSlab: { request: (b, body, at, from, to) => ({ op: "faceSlab", body: b.id(body), at, from, to }), answer: built },
  measure: { request: (b, body) => ({ op: "measure", body: b.id(body) }), answer: same },
  topology: { request: (b, body) => ({ op: "topology", body: b.id(body) }), answer: same },
  tessellate: {
    request: (b, body, purpose, tolerance = 0.01) => ({ op: "tessellate", body: b.id(body), purpose, tolerance }),
    // The answer is of the purpose that was asked for, which a table's type cannot say.
    answer: <P extends TessellationPurpose>(_: Bodies, t: api.Tessellation) => t as TessellationFor<P>,
  },
  triangles: { request: (b, body, tolerance) => ({ op: "triangles", body: b.id(body), tolerance }), answer: same },
  edgeCurve: { request: (b, body, at) => ({ op: "edgeCurve", body: b.id(body), at }), answer: same },
  edgePieces: { request: (b, body, at) => ({ op: "edgePieces", body: b.id(body), at }), answer: (b, x) => x && own(b, x) },
  edgesAt: { request: (b, body, at) => ({ op: "edgesAt", body: b.id(body), at }), answer: own },
  edgeEnds: { request: (b, body) => ({ op: "edgeEnds", body: b.id(body) }), answer: own },
  edgeTopology: { request: (b, body) => ({ op: "edgeTopology", body: b.id(body) }), answer: same },
  faceGeometry: { request: (b, body, at) => ({ op: "faceGeometry", body: b.id(body), at }), answer: same },
  faceSurfaces: { request: (b, body) => ({ op: "faceSurfaces", body: b.id(body) }), answer: own },
  faceDescriptors: { request: (b, body) => ({ op: "faceDescriptors", body: b.id(body) }), answer: own },
  facesAt: { request: (b, body, at, within) => ({ op: "facesAt", body: b.id(body), at, ...(within === undefined ? {} : { within }) }), answer: own },
  facesAmong: { request: (b, body, faces) => ({ op: "facesAmong", body: b.id(body), faces }), answer: own },
  faceInside: { request: (b, body, face) => ({ op: "faceInside", body: b.id(body), face }), answer: same },
  faceNormal: { request: (b, body, face, at) => ({ op: "faceNormal", body: b.id(body), face, at }), answer: same },
  faceNearest: { request: (b, body, face, at) => ({ op: "faceNearest", body: b.id(body), face, at }), answer: same },
  smoothFaces: { request: (b, body, face) => ({ op: "smoothFaces", body: b.id(body), face }), answer: own },
  holds: { request: (b, body, at) => ({ op: "holds", body: b.id(body), at }), answer: same },
  where: { request: (b, body, points) => ({ op: "where", body: b.id(body), points }), answer: own },
  meets: { request: (b, x, y) => ({ op: "meets", a: b.id(x), b: b.id(y) }), answer: same },
  distance: {
    request: (b, x, y, aFaces, bFaces, shift) => ({ op: "distance", a: b.id(x), b: b.id(y), ...(aFaces ? { aFaces } : {}), ...(bFaces ? { bFaces } : {}), ...(shift ? { shift } : {}) }),
    answer: same,
  },
  signedDistances: { request: (b, body, points) => ({ op: "signedDistances", body: b.id(body), points }), answer: own },
  facesShare: { request: (b, x, face, y, other) => ({ op: "facesShare", a: b.id(x), face, b: b.id(y), other }), answer: same },
  faceStays: {
    request: (b, x, face, y, other, between) => ({ op: "faceStays", a: b.id(x), face, b: b.id(y), other, between: between.map((z) => ({ body: b.id(z.body), faces: z.faces })) }),
    answer: same,
  },
  openEdges: { request: (b, body) => ({ op: "openEdges", body: b.id(body) }), answer: same },

  // b. Rounds and walls
  fillet: {
    request: (b, body, edges, radius, names, on) => ({ op: "fillet", body: b.id(body), edges, radius, ...(names ? { names } : {}), ...(on ? { namedOn: namedOn(b, body, on) } : {}) }),
    answer: built,
  },
  fullRound: { request: (b, body, faces, names) => ({ op: "fullRound", body: b.id(body), faces, ...(names ? { names } : {}) }), answer: built },
  chamfer: {
    request: (b, body, edges, size, names, on) => ({ op: "chamfer", body: b.id(body), edges, size, ...(names ? { names } : {}), ...(on ? { namedOn: namedOn(b, body, on) } : {}) }),
    answer: (b, value, notices) => ({ ...built(b, value), ...(notices.length ? { notices } : {}) }),
  },
  shell: { request: (b, body, open, options, names) => ({ op: "shell", body: b.id(body), open, options, ...(names ? { names } : {}) }), answer: built },
  draftFaces: {
    request: (b, body, topology, faces, neutral, angle) => ({ op: "draftFaces", source: named(b, { body, topology }), faces, neutral, angle }),
    answer: built,
  },
  offsetFaces: {
    request: (b, source, faces, distance, tolerance, chain, solid) => ({ op: "offsetFaces", source: named(b, source), faces, distance, tolerance, chain, solid }),
    answer: built,
  },
  thicken: { request: (b, body, thickness, symmetric, topology) => ({ op: "thicken", source: named(b, { body, topology }), thickness, symmetric }), answer: built },

  // c. Sweeps
  sweep: { request: (_, section, path, binormal) => ({ op: "sweep", section, path, binormal }), answer: built },
  sweepPath: {
    request: (_, section, path, orientation, twist, asSaved) => ({ op: "sweepPath", section, path, orientation, ...(twist === undefined ? {} : { twist }), ...(asSaved === undefined ? {} : { asSaved }) }),
    answer: built,
  },
  screwSweep: { request: (_, section, frame, axis, pitch, turns) => ({ op: "screwSweep", section, frame, axis, pitch, turns }), answer: built },
  revolve: { request: (_, section, frame, axis, angle) => ({ op: "revolve", section, frame, axis, angle }), answer: built },
  revolveProfiles: { request: (_, profiles, frame, axis, span) => ({ op: "revolveProfiles", profiles, frame, axis, span }), answer: built },
  loftProfiles: { request: (_, sections) => ({ op: "loftProfiles", sections }), answer: built },
  wrap: { request: (_, profiles, frame, wall, from, to) => ({ op: "wrap", profiles, frame, wall, from, to }), answer: built },

  // d. Surfaces
  extrudeSheet: { request: (_, chains, frame, extent) => ({ op: "extrudeSheet", chains, frame, extent }), answer: built },
  revolveSheet: { request: (_, chains, frame, axis, span, options) => ({ op: "revolveSheet", chains, frame, axis, span, options }), answer: built },
  sweepSheet: { request: (_, chains, frame, path, options) => ({ op: "sweepSheet", chains, frame, path, options }), answer: built },
  loftSheet: { request: (_, sections, options) => ({ op: "loftSheet", sections, options }), answer: built },
  stitch: {
    request: (b, parts, tolerance, { staysSurface = false, countSeams = false } = {}) => ({ op: "stitch", parts: parts.map((p) => named(b, p)), tolerance, staysSurface, countSeams }),
    answer: built,
  },
  unstitch: { request: (b, source, faces) => ({ op: "unstitch", source: named(b, source), faces }), answer: (b, { taken, rest }) => ({ taken: built(b, taken), rest: rest && built(b, rest) }) },
  reverseFaces: { request: (b, source, faces) => ({ op: "reverseFaces", source: named(b, source), faces }), answer: built },
  patchRegions: { request: (_, profiles, frame) => ({ op: "patchRegions", profiles, frame }), answer: built },
  patchEdges: {
    request: (b, sources, edges, points, crown, asSaved) => ({ op: "patchEdges", sources: sources.map((s) => named(b, s)), edges, points, crown, ...(asSaved === undefined ? {} : { asSaved }) }),
    answer: built,
  },
  trim: { request: (b, source, tool, keep) => ({ op: "trim", source: named(b, source), tool: trimTool(b, tool), keep }), answer: built },
  split: {
    request: (b, source, cuts, sides) => ({ op: "split", source: named(b, source), cuts: cuts.map((c) => ({ ...c, tool: splitTool(b, c.tool) })), ...(sides ? { sides } : {}) }),
    answer: (b, { lumps, ...rest }) => ({ ...rest, lumps: lumps.map((l) => ({ ...l, body: b.body(l.body) })) }),
  },
  joinLumps: { request: (b, lumps, edges) => ({ op: "joinLumps", lumps: lumps.map((l) => roled(b, l)), edges }), answer: built },
  untrim: { request: (b, source, face, holes, outer, inPlace) => ({ op: "untrim", source: named(b, source), face, holes, outer, inPlace }), answer: built },
  extend: { request: (b, source, edges, mode, limit, options) => ({ op: "extend", source: named(b, source), edges, mode, limit: limitOf(b, limit), options }), answer: built },
  ruled: { request: (b, source, edges, options) => ({ op: "ruled", source: named(b, source), edges, options }), answer: built },
  blend: { request: (b, from, to) => ({ op: "blend", from: blendSide(b, from), to: blendSide(b, to) }), answer: built },
  boundaryLoop: { request: (_, frame, sides, crown) => ({ op: "boundaryLoop", frame, sides, crown }), answer: built },
  boundaryNetwork: { request: (_, u, v) => ({ op: "boundaryNetwork", u, v }), answer: built },
  surfaceCorner: { request: (b, x, y, shape, trim) => ({ op: "surfaceCorner", a: cornerSide(b, x), b: cornerSide(b, y), shape, trim }), answer: built },
  matchSurface: {
    request: (b, source, face, target, edges, order, asSaved) => ({ op: "matchSurface", source: named(b, source), face, target: named(b, target), edges, order, ...(asSaved === undefined ? {} : { asSaved }) }),
    answer: built,
  },
  fairFaces: { request: (b, source, faces, options) => ({ op: "fairFaces", source: named(b, source), faces, options }), answer: built },

  // e. Exchange
  readStep: {
    request: (_, file, up, frame = "file") => ({ op: "readStep", file, up, frame }),
    answer: (b, { shapes, leftOut }): StepRead => ({ shapes: shapes.map((s) => ({ ...s, body: "positions" in s.body ? b.meshBody(s.body) : b.body(s.body) })), leftOut }),
  },
  writeStep: { request: (b, product, bodies) => ({ op: "writeStep", product, bodies: bodies.map((x) => stepBody(b, x)) }), answer: text },
  writeStepAssembly: {
    request: (b, products, root) => ({ op: "writeStepAssembly", products: products.map((p) => ({ ...p, bodies: p.bodies.map((x) => stepBody(b, x)) })), root }),
    answer: text,
  },
  meshToSolid: {
    request: (b, body, tolerance) => {
      const mesh = triangles(b, body);
      if (!mesh) throw new KernelFailure("meshToSolid", "the body is not a mesh body", "a B-rep body");
      return { op: "meshToSolid", mesh, tolerance };
    },
    answer: built,
  },

  // f. Sections and outlines
  section: { request: (b, body, frame, faceAt) => ({ op: "section", body: b.id(body), frame, ...(faceAt ? { faceAt } : {}) }), answer: own },
  sectionRegions: { request: (b, body, plane) => ({ op: "sectionRegions", body: b.id(body), plane }), answer: own },
  silhouette: { request: (b, body, frame) => ({ op: "silhouette", body: b.id(body), frame }), answer: own },
};

// What an operation needs besides its request (src/kernel/kernel.ts): the name a user reads, its input in short, what is
// refused before the module is asked, and what a mesh body answers without it.
//
// The operations, their names, refusals and checks are in the module (kernel/ops). Here is only what JavaScript has and the
// module has not: mesh bodies, which are JavaScript's own (meshbody.ts), and the refusals of what JSON cannot carry: a number
// that is not finite, a word the types do not have. Their sentences are the module's for the same fault where it has one.

import { applyPoint, determinant } from "../geom/placement.js";
import { mapMesh, measureMesh } from "../mesh/trimesh.js";
import { fairOptionsError } from "./fair.js";
import type { AnswerOf, KernelRequest, Op, RequestOf } from "./kernel.js";
import { isMeshBody, meshBody, tessellateMesh, type MeshBody } from "./meshbody.js";
import { pieceNumbers } from "./spacePath.js";
import { MAX_TWIST_DEG, MIN_LENGTH_MM, MIN_SHELL_MM, type Body, type Extent, type Frame, type Profile, type ProfileSegment, type RevolveSpan, type SegmentChain, type TrimTool } from "./types.js";

const MODELLING_RANGE_MM = 1e7;
/** Most pieces of a path (MAX_PIECES in kernel/ops/src/sweeps/path.rs). */
const MAX_PATH_PIECES = 1000;

/** What `refused` may ask and say. Each of them throws the refusal. */
export interface Check {
  refuse(detail: string): never;
  /** Refuses a number that is not finite, which no request can hold. `before`: what is refused ahead of that, and whether it
   *  holds; where every number is finite, the module says it itself. */
  finite(numbers: readonly unknown[], detail: string, before?: Readonly<Record<string, boolean>>): void;
  /** How many faces a body has. */
  faces(body: Body): number;
}

export interface Operation<R extends KernelRequest> {
  /** What its failures call it, where that is not its `op`. */
  readonly name?: string | ((r: R) => string);
  /** What it was given, in short. */
  readonly input: string | ((r: R) => string);
  /** What is refused before the module is asked. */
  readonly refused?: (r: R, check: Check) => void;
  /** `refused` comes before anything is said of the bodies. */
  readonly first?: true;
  /** Of an operation that takes a mesh body: what one answers. */
  readonly mesh?: (body: MeshBody, r: R) => AnswerOf<R>;
  /** What the refusal of a mesh body calls it, where that is not its `op`. */
  readonly meshName?: string;
  /** The request as the module takes it, where a caller may leave something open. */
  readonly sent?: (r: R) => KernelRequest;
  /** Its answer holds bodies. */
  readonly makes?: true;
}

/** Whether a number can count a face or a product: the module's own numbers go from 0 to 2³² − 1. */
const isPlace = (k: number): boolean => Number.isInteger(k) && k >= 0 && k < 2 ** 32;
/** The last number that the module's own can be, for one that counts no face: no body has that many. */
const NO_FACE = 2 ** 32 - 1;
// Adding 0 makes -0 a 0, which is the only one of the two that is a whole number to the module.
const place = (face: number): number => (Number.isInteger(face) && face >= 0 && face < NO_FACE ? face + 0 : NO_FACE);
/** Whether there is nothing to draw, or a chain of nothing. */
const isEmpty = (chains: readonly SegmentChain[]): boolean => !chains.length || chains.some((c) => !c.length);
/** What a patch may bulge by, and the sentence for anything else. */
const isCrown = (crown: number): boolean => crown >= -0.9 && crown <= 3;
const CROWN_RANGE = "the crown must be between -0.9 and 3";
const IN_RANGE = `finite and within ±${MODELLING_RANGE_MM} mm`;

const at = (p: unknown): string => JSON.stringify(p);
const facesWord = (faces: readonly number[] | "all"): string => (faces === "all" ? "every face" : `faces ${faces.join(", ")}`);
const edgesWord = (edges: readonly unknown[] | "all"): string => `${edges === "all" ? "all" : edges.length} edges`;
const frameNumbers = (f: Frame): readonly number[] => [...f.origin, ...f.xDir, ...f.yDir, ...f.normal];
const segmentNumbers = (s: ProfileSegment): readonly unknown[] => Object.values(s).flat(3) as unknown[];
const drawn = (segments: readonly ProfileSegment[]): readonly unknown[] => segments.flatMap(segmentNumbers);
const profileSegments = (profiles: readonly Profile[]): readonly ProfileSegment[] => profiles.flatMap((p) => [p.outer, ...p.holes]).flatMap((l) => l.segments);
const extentNumbers = (extent: Extent): readonly number[] => (extent.type === "span" ? [extent.low, extent.high] : [extent.distance]);
const spanNumbers = (span: RevolveSpan): readonly number[] => ("toPoint" in span ? span.toPoint : "toPlane" in span ? [...span.toPlane.origin, ...span.toPlane.normal] : [span.start, span.sweep]);
/** How far a revolve turns, as its refusals say it (span_text in kernel/ops/src/sweeps/turn.rs). */
const spanText = (span: RevolveSpan): string =>
  "sweep" in span ? `from ${span.start}° through ${span.sweep}°` : "toPoint" in span ? `to [${span.toPoint.map((x) => Number(x.toFixed(6))).join(", ")}]` : "to a plane";
const axisNumbers = (axis: { readonly origin: readonly number[]; readonly direction: readonly number[] }): readonly number[] => [...axis.origin, ...axis.direction];

/** Refuses what counts no face: a negative number or a broken one, which the module's own numbers cannot be. */
const places = (faces: readonly number[], check: Check): void => {
  if (faces.some((k) => !isPlace(k))) check.refuse("no such face");
};
/** The same for faces of a body, in the sentence the module has for a face that is not there. */
const picked = (body: Body, faces: readonly number[] | "all", check: Check): void => {
  const wrong = faces === "all" ? undefined : faces.find((k) => !isPlace(k));
  if (wrong !== undefined) check.refuse(`the body has no face ${wrong} (it has ${check.faces(body)})`);
};
/** The same, naming the number: `whose` body has no such face. */
const counted = (faces: readonly number[], whose: string, check: Check): void => {
  const bad = faces.find((k) => place(k) !== k);
  if (bad !== undefined) check.refuse(`${whose} has no face ${bad}`);
};
/** Refuses what a cutting tool can't carry to the module. */
const cutter = (tool: TrimTool, check: Check): void => {
  if (tool.kind === "plane") {
    check.finite(tool.normal, "the plane's normal must not be zero");
    check.finite(tool.origin, "the plane's point must be finite");
  } else if (tool.kind === "surface") {
    if (!isPlace(tool.face)) check.refuse(`the tool body has no face ${tool.face}`);
  } else if (tool.kind === "curves") {
    check.finite(tool.along, "the direction the curves are swept along must not be zero");
    check.finite([...frameNumbers(tool.frame), ...drawn(tool.chains.flat())], "the curves and their plane must be finite");
  }
};
/** The sizes of a basic solid. */
const sizesOf = (s: RequestOf<"primitive">["solid"]): readonly number[] => (s.kind === "box" ? s.size : s.kind === "cylinder" ? [s.radius, s.height] : s.kind === "sphere" ? [s.radius] : [s.major, s.minor]);

export const OPERATIONS: { readonly [O in Op]: Operation<RequestOf<O>> } = {
  // a. Solids and reads
  /** A basic solid on `frame` (OCCT BRepPrimAPI): a box from the frame's origin along its three axes, a cylinder along its
   *  normal, a sphere and a torus about its origin. Faces (upstream lineage.rs): a box's `+x`, `-x`, `+y`, `-y`, `+z` and
   *  `-z` by the frame's axes, a cylinder's `side`, `bottom` and `top`, a sphere's and a torus's `side`; the seams of a
   *  round face `seam:side` (a torus's second, round the tube, `seam:side#2`). */
  primitive: {
    name: (r) => r.solid.kind, makes: true,
    input: (r) => `${r.solid.kind} ${sizesOf(r.solid).join(" × ")}`,
    refused: (r, check) => check.finite([...sizesOf(r.solid), ...r.frame.origin, ...r.frame.xDir, ...r.frame.normal], `the sizes and the place must be ${IN_RANGE}`),
  },
  /** Extrude closed profiles on a frame into one body. Faces and edges of the result carry roles derived from the profiles'
   *  curve ids (`top`, `bottom`, `side:<curveId>`, edges `<faceRole>|<faceRole>`; a second cap or a wall split in two takes
   *  `#2`, `#3`… in position order: a two-sided taper whose sides lean differently has two walls per curve). A tapered side
   *  is a real draft (OCCT BRepOffsetAPI_DraftAngle on the straight prism, its neutral plane the frame's), not a scaled
   *  profile; a taper that closes the profile before the far end is a failure. */
  extrude: {
    makes: true,
    input: (r) => `${r.profiles.length} profile(s), ${profileSegments(r.profiles).length} curves`,
    refused: ({ profiles, frame, extent }, check) => {
      if (extent.type === "span" ? !(extent.high - extent.low >= MIN_LENGTH_MM) : Number.isNaN(extent.distance)) check.refuse(`extent must be at least ${MIN_LENGTH_MM} mm`);
      if (extent.type === "span" && extent.taper) check.finite(extent.taper, "taper must be between −90° and 90°");
      check.finite([...extentNumbers(extent), ...frameNumbers(frame), ...drawn(profileSegments(profiles))], "extent, origin and profile must be finite");
    },
  },
  /** What is wrong with a tapered extrude that builds on past where the taper closes its profile, or null: OCCT runs the cone
   *  of a circle on through its tip and lets it widen again. A sentence in upstream's words, with how wide the profile is
   *  there and how deep it closes. */
  checkTaper: { name: "extrude", input: (r) => `${r.profiles.length} profile(s)` },
  /** The target joined with, cut by, or intersected with the tools (OCCT BRepAlgoAPI_Fuse, _Cut, _Common; an intersect's
   *  tools are joined first and act as one body), coplanar and tangent faces left by the operation merged. Every operand
   *  must be a closed solid. Faces keep the roles of the operand faces they came from (BooleanResult). A failure when the
   *  operation fails or leaves an invalid shape. */
  boolean: {
    first: true, makes: true,
    input: (r) => `${r.operation} of 1 target and ${r.tools.length} tool(s)`,
    refused: ({ operation, tools }, check) => {
      if (operation !== "join" && operation !== "cut" && operation !== "intersect") check.refuse(`the operation must be join, cut or intersect, not ${JSON.stringify(operation)}`);
      // Before anything is said of the target.
      if (!tools.length) check.refuse("no tool body to combine with");
    },
  },
  /** The separate solids of a body, each a body of its own (what a cut left in several pieces, upstream Body::lumps); a
   *  mesh body is one. Empty for a surface body. */
  lumps: { makes: true, input: "1 body", mesh: (body) => [body] },
  /** A copy of `body` moved by `matrix`, a row-major 3×4 matrix (geom/placement.ts): a rigid placement, or a reflection,
   *  whose result is a valid body the right way out (an occurrence's place in the world, an opposite-hand mirror). Faces
   *  keep their order, so a topology read of the copy names the same faces. */
  transform: {
    first: true, makes: true, input: "1 body",
    refused: ({ matrix }, check) => {
      if (matrix.length !== 12 || !matrix.every(Number.isFinite)) check.refuse("the matrix must be 12 finite numbers");
    },
    mesh: (body, { matrix }) => meshBody(mapMesh(body.mesh, (x, y, z) => applyPoint(matrix, [x, y, z]), determinant(matrix) < 0)),
  },
  /** The pockets, holes or bosses that `faces` (indices) of a solid are the walls of, each closed where it opens on the
   *  faces round it: on such a face's own surface where the opening is a hole in the face, else (a slot that runs out at
   *  the side of a plate) by the surfaces beside it, extended. Faces on one surface side by side count as one. Where the
   *  picked faces do not close, they grow over the faces beside them to the openings (`added`). `roles`: the body's face
   *  roles, by index. */
  faceSetTool: { makes: true, input: (r) => `${r.faces.length} faces`, refused: (r, check) => counted(r.faces, "the body", check) },
  /** The flat face of `body` that holds `at`, swept along its outward normal from `from` to `to` mm off it (`from` < `to`)
   *  into a solid slab: caps `top` (at `to`) and `bottom` (at `from`), walls `wall:<k>`. A curved face, or none at `at`, is
   *  a failure. */
  faceSlab: {
    first: true, makes: true,
    input: (r) => `face at ${at(r.at)}, ${r.from} to ${r.to} mm`,
    refused: ({ body, at: p, from, to }, check) => {
      const range = `the offsets and the point must be ${IN_RANGE}`;
      check.finite([from, to, ...p], range);
      // The module never sees a mesh: what is wrong with the numbers is said here, before anything is said of the body.
      if (!isMeshBody(body)) return;
      if ([from, to, ...p].some((x) => Math.abs(x) > MODELLING_RANGE_MM)) check.refuse(range);
      if (!(to - from >= MIN_LENGTH_MM)) check.refuse(`the slab must be at least ${MIN_LENGTH_MM} mm thick`);
    },
  },
  /** A body's volume, area, centre and box; a mesh body's from its triangles. */
  measure: { input: "body measures", mesh: (body) => measureMesh(body.mesh) },
  // A mesh has no faces, edges or corners a step can name.
  /** Faces and edges of any body, roles unknown (`face:<k>`, `edge:<k>`), for inspection. */
  topology: { input: "body topology", mesh: () => ({ faces: [], edges: [], vertices: [] }) },
  /** The body's triangles for `purpose`, within `tolerance` mm of the exact surface. A `print` tessellation that is not
   *  closed, is empty, or whose weld gap (`weld_gap` in kernel/geom/src/mesh.rs) passes `tolerance` is refused (a failure),
   *  never returned. */
  tessellate: {
    first: true,
    input: (r) => `${String(r.purpose)}, tolerance ${String(r.tolerance)}`,
    refused: ({ purpose, tolerance }, check) => {
      if (purpose !== "display" && purpose !== "print") check.refuse(`the purpose must be "display" or "print", not ${JSON.stringify(purpose)}`);
      if (!(typeof tolerance === "number" && tolerance > 0 && Number.isFinite(tolerance))) check.refuse(`the tolerance must be a positive number of mm, not ${String(tolerance)}`);
    },
    mesh: (body, { purpose, tolerance }) => tessellateMesh(body, purpose, tolerance) as never,
  },
  /** The body's triangles within `tolerance` mm of its surface, in doubles, but with corners rounded to single precision
   *  (about 0.0005 mm at 10 m from the origin): what a rib's rays are cast at. */
  triangles: {
    name: "tessellate", input: (r) => `triangles, tolerance ${r.tolerance}`,
    mesh: ({ mesh }) => ({ positions: Float64Array.from(mesh.positions), indices: Uint32Array.from(mesh.indices) }),
  },
  /** The edge of `body` that passes through `at` (a point an edge's topology reported), as a curve; null when none does. */
  edgeCurve: { input: (r) => `edge at ${at(r.at)}` },
  /** The exact curve of the edge of `body` through `at`, as pieces end to end the way the edge's own curve runs: a line, an
   *  arc or whole circle, or the Bézier pieces of anything else. Null when no edge passes there. */
  edgePieces: { input: (r) => `edge at ${at(r.at)}` },
  /** Every edge of `body` through `at`, each as edgeCurve and edgePieces give one, with its midpoint and whether it ends at
   *  `at`. */
  edgesAt: { input: (r) => `edges at ${at(r.at)}` },
  /** Both ends of every edge of `body` that has a curve, with the way it runs there (as edgePieces has it) and its
   *  midpoint, by which edgePieces finds it again. */
  edgeEnds: { input: "the body's edges" },
  /** How the body's edges and faces hang together (EdgeTopology). A mesh body has neither: both lists are empty. */
  edgeTopology: { input: "body edges", mesh: () => ({ edges: [], faces: [] }) },
  /** The face of `body` that holds `at` (a face's reported centre), as a plane and loops; null when none does. */
  faceGeometry: { input: (r) => `face at ${at(r.at)}` },
  /** The surface of each face of `body`, in face order (the order its Topology indexes). */
  faceSurfaces: { input: "body faces" },
  /** Each face of `body`, in face order, as matching faces across two reads of a file needs it (FaceDescriptor). */
  faceDescriptors: { input: "body faces" },
  /** The faces of `body` that hold `at`, within the body's size × 1e-4 (at least 1e-5 mm) of the trimmed face, by index in
   *  face order (upstream Body::faces_within at Body::size() * 1e-4): two where `at` is on the edge between them. `within`
   *  (mm) instead of that distance. */
  facesAt: { input: (r) => `faces at ${at(r.at)}` },
  /** How the faces `faces` of `body` lie to one another, in their order. */
  facesAmong: { input: (r) => facesWord(r.faces), sent: (r) => ({ ...r, faces: r.faces.map(place) }) },
  /** A point on face `face` of `body` itself (its centre may lie in a hole), by which faceGeometry and section find it
   *  again; null when the body has no such face. Asked for only where a face is read, never for every face. */
  faceInside: { input: (r) => `face ${r.face}`, sent: (r) => ({ ...r, face: place(r.face) }) },
  /** Which way face `face` of `body` faces at the point of it nearest to `at`, out of a solid; null when the body has no
   *  such face. */
  faceNormal: { input: (r) => `face ${r.face}`, sent: (r) => ({ ...r, face: place(r.face) }) },
  /** The point of face `face` of `body`, as it is trimmed, nearest `at`, and which way the face faces there, out of a
   *  solid; null when the body has no such face. */
  faceNearest: { input: (r) => `face ${r.face}`, sent: (r) => ({ ...r, face: place(r.face) }) },
  /** Face `face` of `body` and every face joined to it across smooth edges, one after another. */
  smoothFaces: { input: (r) => `face ${r.face}`, refused: (r, check) => counted([r.face], "the body", check) },
  // The faces at the point are asked for first, so a mesh is refused in the words of that question.
  /** Whether `at` is in a solid of `body` or on one of its faces (within 1e-5 mm); of a surface body, on a face. */
  holds: { meshName: "facesAt", input: (r) => `a point at ${at(r.at)}` },
  /** Where each of `points` lies against a solid's exact faces: in its material, on its skin (within the kernel's
   *  tolerance), or outside. A mesh body and a surface body are refused. */
  where: { input: "1 body" },
  /** Whether two bodies touch or overlap (their distance is within the kernel's tolerance, or one lies inside the other). */
  meets: { input: "two bodies" },
  /** The shortest distance between `a` and `b` on their exact faces and edges (OCCT BRepExtrema_DistShapeShape), or between
   *  only the faces of each listed by index (`aFaces`, `bFaces`: the body's own face order); a list that is absent means
   *  the whole body. `shift` measures `a` moved by that vector (the closest points then lie on the moved `a`), without
   *  keeping the moved copy. A failure when the kernel cannot measure it or a face index is not on the body. */
  distance: {
    input: ({ aFaces, bFaces, shift }) => `two bodies${aFaces ? `, ${aFaces.length} face(s) of the first` : ""}${bFaces ? `, ${bFaces.length} face(s) of the second` : ""}${shift ? `, the first moved by ${at(shift)}` : ""}`,
    refused: (r, check) => (counted(r.aFaces ?? [], "the first body", check), counted(r.bFaces ?? [], "the second body", check)),
  },
  /** Where each of `points` lies to the skin of `body`, a closed solid: how far off it, negative inside the material and 0
   *  on the skin (within 1e-6 mm), with the closest point of the skin and the index of a face there (the body's own face
   *  order). A failure for a surface body, and when the kernel cannot measure it. */
  signedDistances: { input: (r) => `${r.points.length} point(s) and a body` },
  /** Whether face `face` of `a` and face `other` of `b` have an area in common: "same" where they face the same way there,
   *  "opposite" where they do not (a ball's outside and the wall of a hollow of its size), null for faces that only meet. A
   *  failure when the kernel can't tell. */
  facesShare: { input: (r) => `face ${r.face} of one body and face ${r.other} of another`, refused: (r, check) => places([r.face, r.other], check) },
  /** Whether one and the same part of face `face` of `a` lies on face `other` of `b` and, for each of `between`, on one of
   *  its `faces`. A failure when the kernel can't tell. */
  faceStays: {
    input: (r) => `face ${r.face} of one body on faces of ${r.between.length + 1} others`,
    refused: (r, check) => places([r.face, r.other, ...r.between.flatMap((x) => x.faces)], check),
  },
  /** How many edges bound a face on one side only (upstream open_edge_count): a body with any is a surface body. A face's
   *  periodic seam is used twice and is not open. */
  openEdges: { input: "open edges", mesh: ({ defects }) => defects.open + defects.overShared },

  // b. Rounds and walls
  /** Constant-radius fillet on the edges whose midpoints are given (every edge when `edges` is "all"). Faces of the input
   *  keep their roles (`names.topology`, the body's topology), a round takes `names.blend` of the role of the edge it
   *  replaced and a corner patch of the corner's (upstream `F<feature>:blend(<edge>)`); a face the history does not explain
   *  is numbered `face:<k>`. Without `names`, the body's own topology (topology) and `blend(…)`. Midpoint `i` is of an edge
   *  of `namedOn[i]`, the body as an earlier step made it (default: `body`): what is left of such an edge now is rounded,
   *  every piece of it. A hole or pocket the round runs over stays, open on the round; one that lies wholly in the material
   *  the round takes goes with it. A failure for a surface body, when a given edge is gone or takes no fillet (a seam,
   *  faces that meet smoothly), and, naming the edge, when the round does not fit: it would drop a boss or fill a hole, or
   *  runs into another part of the body or another round. A round OCCT gives up on fails with OCCT's own error, which names
   *  no edge. */
  fillet: {
    makes: true, input: (r) => `radius ${r.radius} on ${edgesWord(r.edges)}`,
    refused: (r, check) => check.finite([r.radius], `radius must be finite and at least ${MIN_LENGTH_MM} mm`),
    sent: namedOnOthers,
  },
  /** The end faces[1] of a solid made one half round between its parallel sides faces[0] and faces[2] (indices; upstream
   *  full_round), and the round's radius, half the distance between them. The end is flat with four straight edges, and may
   *  slope between the sides; its two other neighbours are flat and square to the edges taken away. The round takes
   *  `names.blend` of the end's role, every other face keeps its role; a hole the round runs over stays, open on it. A
   *  failure for other faces, a surface body, and where the round would not take the whole end or leave both sides. */
  fullRound: { makes: true, input: (r) => facesWord(r.faces), refused: (r, check) => places(r.faces, check) },
  /** A flat bevel on the edges whose midpoints are given and on each one's whole tangent chain (every edge that takes one
   *  when `edges` is "all"). Faces are named as a fillet's are, each edge of a chain giving its bevel its own name.
   *  Midpoint `i` is of an edge of `namedOn[i]`, the body as an earlier step made it (default: `body`): what is left of
   *  such an edge now is chamfered, every piece of it. `size.corner` says how three bevels meet at a corner; one asked to
   *  run to a point stays flat, with the notice `cornerFlat`, where the kernel cannot build the point. A failure for a
   *  surface body, and when a given edge is gone or takes no chamfer (a seam, faces that meet smoothly) or the size does
   *  not fit. */
  chamfer: {
    makes: true,
    input: ({ size: { distance, distance2, angle }, edges }) => `distance ${distance}${distance2 !== null ? ` and ${distance2}` : ""}${angle !== null ? ` at ${(angle * 180) / Math.PI}°` : ""} on ${edgesWord(edges)}`,
    refused: ({ size }, check) => {
      check.finite([size.distance, size.distance2], `a distance must be finite and at least ${MIN_LENGTH_MM} mm`);
      check.finite([size.angle], "the angle must be more than 0° and less than 180°");
    },
    sent: namedOnOthers,
  },
  /** The body hollowed out, the faces in `open` (indices) left open; none leaves a closed cavity. The walls' faces meet at
   *  their intersections, sharp. The outer side of a wall keeps the role of the body's face, also where the walls grew
   *  outward, its inner side takes `names.inner` of that role, and the rim round an opening the opened face's own role,
   *  numbered where it falls apart; the opening has a side of its own, `names.opening` of the role, only where the opened
   *  face runs smoothly into a wall. Every wall is checked to be `thickness` thick: a failure says why it cannot be (a
   *  round of just that radius, a body too thin), and refuses a surface body, a modeled thread, and opening every face. A
   *  body in several pieces is hollowed in the pieces with an opened face, in all when none is opened; `pieces` counts the
   *  result's, which a cavity can cut apart. */
  shell: {
    makes: true,
    input: ({ options, open }) => `walls of ${options.thickness} mm ${options.direction}, ${open.length === 1 ? "1 opened face" : `${open.length} opened faces`}`,
    refused: (r, check) => {
      check.finite([r.options.thickness], `the thickness must be finite and at least ${MIN_SHELL_MM} mm`);
      places(r.open, check);
    },
  },
  /** The body with some of its flat, cylindrical and conical faces tilted by `angle` degrees about where each meets the
   *  `neutral` plane, leaning in along `pull` and out against it (positive): a face's own `pull` is the direction in it
   *  that stays square to the line it turns about. Every face keeps its role. A failure when a face cannot be tilted so. */
  draftFaces: {
    name: "draft", makes: true, input: (r) => `${r.faces.length} faces by ${r.angle}°`,
    refused: ({ faces, angle, neutral }, check) => {
      places(faces.map((x) => x.index), check);
      check.finite([angle, ...faces.flatMap((x) => x.pull), ...neutral.origin, ...neutral.normal], "the angle, the pulls and the neutral plane must be finite");
    },
  },
  /** The listed faces of a body offset by `distance` mm along their normals into a new surface body (upstream
   *  offset_surface; 0 copies them): each face its exact offset, neighbours joined where their offsets meet within
   *  `tolerance` mm. `chain`: each listed face's smooth chain of faces (neighbours meeting it tangent) with it. An offset
   *  that would fold a curved face over (past its radius of curvature) is refused. Each face keeps the role of the face it
   *  is the offset of; edges are named by their faces, an open one `open:<face>`. `solid`: a result whose shells close
   *  becomes a solid (upstream stays_surface false); otherwise it stays a surface. */
  offsetFaces: {
    makes: true, input: (r) => `${facesWord(r.faces)}, distance ${r.distance}${r.chain ? ", chain" : ""}`,
    refused: (r, check) => {
      check.finite([r.distance], `the distance must be ${IN_RANGE}`);
      check.finite([r.tolerance], "the tolerance must be a length above 0");
      places(r.faces, check);
    },
  },
  /** A surface body grown into a solid along its faces' normals by `thickness` (negative: against them), or half each way
   *  when `symmetric` (upstream thicken). `source.topology` is the surface's own, which names the result: the skin a face R
   *  becomes on the side its normal points to keeps R, the skin on the other side is `opposite:R`, and the wall on an open
   *  edge E is `wall:E`; edges are named by their two faces, a seam `seam:<face role>`. Refused for a body that is closed
   *  already, and when the result would not close (an offset that reaches a face's radius of curvature collapses it). */
  thicken: {
    makes: true, input: (r) => `thickness ${r.thickness}${r.symmetric ? ", symmetric" : ""}`,
    refused: (r, check) => check.finite([r.thickness], `the thickness must be finite, at least ${MIN_LENGTH_MM} mm either way and within ±${MODELLING_RANGE_MM} mm`),
  },

  // c. Sweeps
  /** A closed section swept along a path into a solid, its y axis held on `binormal` (OCCT BRepOffsetAPI_MakePipeShell in
   *  binormal mode): along a path in a plane square to `binormal` the section stays upright, as a tool held square to a
   *  face does. The section is in its own coordinates at the path's start: x along the path's tangent × binormal (the
   *  right-hand side, seen from the binormal's tip), y along the binormal. Faces: `side:<curveId>` for the face each
   *  section piece sweeps (`#2`, `#3`… along a path of several pieces), `start` and `end` for the caps of an open path. A
   *  sweep that crosses itself (a path bending tighter than the section is wide) is a failure, never an invalid body. */
  sweep: {
    makes: true, input: (r) => `a ${r.section.segments.length}-piece section along a ${r.path.segments.length}-piece path`,
    refused: ({ section, path, binormal }, check) => check.finite([...binormal, ...frameNumbers(path.frame), ...drawn([...path.segments, ...section.segments])], `the path, the section and the binormal must be ${IN_RANGE}`, {
      "the path and the section need at least one piece each": !path.segments.length || !section.segments.length,
    }),
  },
  /** A region swept along a path in space into a solid (upstream sweep_with, here OCCT BRepOffsetAPI_MakePipeShell): the
   *  section is used where it lies, so the body passes through it and covers the whole path (a section part-way along is
   *  carried back to the start); it turns by `orientation`, and every corner of the path is a mitre: the walls run on and
   *  meet in the plane that halves the corner, and stretches of the path that pass through each other are joined. Faces:
   *  the section's `wallRole` of the curve per wall (`#2`, `#3`… along a path of several pieces), `start` and `end` for the
   *  caps of an open path (a closed path has none), and `mitre` for a part of a corner's plane that no other stretch
   *  covers. A sweep that crosses itself, or sweeps no volume, is a failure, never an invalid body. `twist` (degrees,
   *  within 1440 either way): the section turns that much about the path over its length, evenly along it, right-handed
   *  about the way the path leaves the section; the walls are then the exact surfaces of the motion to 1e-6 mm, with the
   *  roles they have without the twist (one for each piece of the path, also where the plain sweep has one flat wall over
   *  several). Refused along a path with corners (but for orientation parallel), and where the twisted sweep would cross
   *  itself or, round a closed path, not come back to its first section. */
  sweepPath: {
    name: "sweep", makes: true,
    input: ({ section, path }) => `a ${section.outer.segments.length}-piece section${section.holes.length ? ` with ${section.holes.length} hole(s)` : ""} along a ${path.pieces.length}-piece path`,
    refused: ({ section, path, orientation, twist }, check) => {
      const loops = [section.outer, ...section.holes];
      const before = {
        [`the path needs 1…${MAX_PATH_PIECES} segments`]: !path.pieces.length || path.pieces.length > MAX_PATH_PIECES,
        "every loop of the section needs at least one piece": loops.some((l) => !l.segments.length),
      };
      check.finite([...frameNumbers(section.frame), ...(typeof orientation === "string" ? [] : orientation.direction), ...path.pieces.flatMap(pieceNumbers), ...drawn(loops.flatMap((l) => l.segments))], `the path and the section must be ${IN_RANGE}`, before);
      if (twist !== undefined) check.finite([twist], `the sweep twist must be within four turns (${MAX_TWIST_DEG} deg)`, before);
    },
  },
  /** What sweepPath would make of `section`, without a twist, as far as its path and its outlines tell: the worst bend that
   *  folds the section back through itself (`bend`; its `reach` towards the inside is more than `allowed`), and whether its
   *  walls cross where the path comes back past them (`intoItself`). Refuses a path and a section that sweepPath refuses
   *  for what they are, in its words; what a mode of turning can't follow is for sweepPath to say. */
  checkSweep: { name: "sweep", input: (r) => `a ${r.section.outer.segments.length}-piece section along a ${r.path.pieces.length}-piece path` },
  /** A closed section on `frame` carried by a screw motion into a solid (upstream sweep_helix): it turns `turns` times
   *  counter-clockwise about `axis`'s direction while it moves `pitch` mm along it a turn (a negative pitch moves the other
   *  way, a left-handed helix). The walls are the exact screw surfaces of the section's curves to 2e-8 of their radius. The
   *  section stays off the axis and clear of its own next turn: one that reaches the axis, folds over itself or runs into
   *  the turn before is a failure. Faces: `side:<curveId>` for the walls of each section piece, the first turn's first,
   *  `#2`, `#3`… after it: one wall a turn, but one for each Bézier piece of a spline a turn; `start` and `end` for the
   *  caps. */
  screwSweep: {
    name: "coil", makes: true, input: (r) => `a ${r.section.segments.length}-piece section, pitch ${r.pitch} mm, ${r.turns} turns`,
    refused: ({ section, frame, axis, pitch, turns }, check) => check.finite([...frameNumbers(frame), ...axisNumbers(axis), pitch, turns, ...drawn(section.segments)], `the section, the axis and the height must be ${IN_RANGE}`, { "the section needs at least one piece": !section.segments.length }),
  },
  /** A closed section on a frame's plane turned `angle` degrees (0 < angle ≤ 360, counter-clockwise about the axis's
   *  direction) about an axis in that plane into a solid (OCCT BRepPrimAPI_MakeRevol). The section lies on one side of the
   *  axis; a piece on the axis grows no face. Faces: `side:<curveId>` for the face each section piece turns, `start` and
   *  `end` for the caps of a turn short of 360. */
  revolve: {
    makes: true, input: (r) => `a ${r.section.segments.length}-piece section turned ${r.angle}°`,
    refused: ({ section, frame, axis, angle }, check) => check.finite([angle, ...frameNumbers(frame), ...axisNumbers(axis), ...drawn(section.segments)], `the section, the axis and the angle must be ${IN_RANGE}`, { "the section needs at least one piece": !section.segments.length }),
  },
  /** Profiles on `frame` turned about an axis in its plane into a solid (upstream solid.revolve, the sketch_normal
   *  convention): the turn's positive sense carries the first profile's centre toward +frame.normal, it starts `span.start`
   *  degrees round from the sketch plane and runs `span.sweep` degrees (a negative sweep turns the other way; 0 < |sweep| ≤
   *  360). The profiles lie on one side of the axis (a piece may lie on it). Faces: `side:<curveId>` for the face each
   *  profile piece turns, `start` and `end` for the caps of a turn short of 360. */
  revolveProfiles: {
    name: "revolve", makes: true, input: (r) => `${r.profiles.length} profile(s), ${profileSegments(r.profiles).length} curves, ${spanText(r.span)}`,
    refused: ({ profiles, frame, axis, span }, check) => check.finite([...spanNumbers(span), ...frameNumbers(frame), ...axisNumbers(axis), ...drawn(profileSegments(profiles))], `the profile, the axis and the angles must be ${IN_RANGE}`, { "no profile to revolve": !profiles.length }),
  },
  /** A solid lofted through profiles in order (upstream solid.loft): ruled between two sections, smooth through three or
   *  more, closing at a point section; each hole lofted through its sections and cut. Faces `side:<curveId>` (by the first
   *  section's curves), `start`, `end`. `crosses`: a smooth loft's flat walls pass through each other between the sections,
   *  which OCCT builds as a wrong body it calls valid (upstream refuse_crossing_walls). */
  loftProfiles: {
    name: "loft", makes: true, input: (r) => `${r.sections.length} sections`,
    refused: ({ sections }, check) => {
      const drawnOn = sections.filter((s) => "profile" in s), holes = drawnOn[0]?.profile.holes.length ?? 0;
      check.finite(sections.flatMap((s) => ("point" in s ? s.point : [...frameNumbers(s.frame), ...drawn(profileSegments([s.profile]))])), "the sections must be finite", {
        "a loft needs two or more sections, one of them a profile": sections.length < 2 || !drawnOn.length,
        "every section needs the same number of holes": drawnOn.some((s) => s.profile.holes.length !== holes),
        "a loft to a point takes sections without holes": holes > 0 && drawnOn.length !== sections.length,
      });
    },
  },
  /** Profiles on `frame`, a plane tangent to the wall of `wall`, wrapped round that wall as upstream's cylinder emboss lays
   *  them (emboss.rs emboss_cylinder): a sketch point `x` mm across the axis from the line the plane touches lands `x /
   *  wall.radius` radians round the axis from it, at its own height along the axis, so lengths along the wall are kept. The
   *  solid fills the wrapped profiles from radius `from` to radius `to` (0 < `from` < `to`), its side walls running
   *  straight out from the axis: faces `outer` (at `to`), `inner` (at `from`) and `side:<curveId>` for the wall each
   *  profile curve grows. Profiles that reach a whole turn round are a failure. */
  wrap: {
    makes: true,
    input: ({ profiles, from, to, wall }) => `${profiles.length} profile(s), ${profileSegments(profiles).length} curves, radius ${from} to ${to} mm round a wall of radius ${wall.radius} mm`,
    refused: ({ profiles, frame, wall, from, to }, check) => check.finite([from, to, wall.radius, ...wall.origin, ...wall.axis, ...frameNumbers(frame), ...drawn(profileSegments(profiles))], `the profiles, the frame and the wall must be ${IN_RANGE}`, { "no profile to wrap": !profiles.length }),
  },

  // d. Surfaces
  /** Chains of sketch segments, open or closed, swept straight along the frame's normal into a surface body: walls only, no
   *  caps (upstream extrude_sheet). Each face faces the curve's direction crossed with the frame's normal, so out of a
   *  profile traced counter-clockwise. Roles: `side:<curveId>` per wall; an edge two walls share `<roleA>|<roleB>`, a
   *  circle's wall's seam `seam:<role>`, an open edge its wall's role with `bottom` (the start plane), `top` (the far
   *  plane) or `end` (a chain's end), sorted and joined with `|`; `#2`, `#3`… in position order where a role repeats. */
  extrudeSheet: {
    makes: true, input: (r) => `${r.chains.length} chain(s), ${r.chains.flat().length} curves`,
    refused: ({ chains, frame, extent }, check) => {
      if (isEmpty(chains)) check.refuse("no curves to extrude");
      check.finite([...extentNumbers(extent), ...frameNumbers(frame), ...drawn(chains.flat())], "extent, origin and curves must be finite", {
        [`extent must be at least ${MIN_LENGTH_MM} mm`]: !((extent.type === "span" ? extent.high - extent.low : extent.distance) >= MIN_LENGTH_MM),
      });
    },
    // A sheet has no taper: one that is given is left out.
    sent: (r) => (r.extent.type === "span" ? { ...r, extent: { type: "span", low: r.extent.low, high: r.extent.high } } : r),
  },
  /** Chains of sketch curves on `frame` turned about an axis in its plane into a surface body (upstream surface.revolve):
   *  each chain turns toward +frame.normal from its point farthest from the axis, `span` as revolveProfiles. `faced`: each
   *  face faces as Surface Extrude's would (the curve's direction crossed with the sketch normal); otherwise along OCCT's
   *  own normal. `solid`: a turn whose shells close becomes a solid. Faces `side:<curveId>`; an open edge `<face>|start`,
   *  `<face>|end` (the turn's ends) or `<face>|rim` (the circle a chain's end turns). */
  revolveSheet: {
    name: "revolve", makes: true, input: (r) => `${r.chains.length} chain(s), ${r.chains.flat().length} curves, ${spanText(r.span)}`,
    refused: ({ chains, frame, axis, span }, check) => check.finite([...spanNumbers(span), ...frameNumbers(frame), ...axisNumbers(axis), ...drawn(chains.flat())], `the profile, the axis and the angles must be ${IN_RANGE}`, { "no curves to revolve": isEmpty(chains) }),
  },
  /** Chains of sketch curves on `frame` swept along `path` into a surface body (upstream surface.sweep), carried along the
   *  path as `options` says, sharp corners mitred; `faced` and `solid` as revolveSheet's. Faces `side:<curveId>`; open
   *  edges `<face>|start`, `|end`, `|rim`; a closed chain's seams `seam:<face>`. */
  sweepSheet: {
    name: "sweep", makes: true, input: (r) => `${r.chains.length} chain(s), ${r.chains.flat().length} curves, along a ${r.path.segments.length}-piece path`,
    refused: ({ chains, frame, path, options }, check) => {
      const toward = typeof options.orientation === "string" ? [] : options.orientation;
      check.finite([...frameNumbers(path.frame), ...frameNumbers(frame), ...drawn([...path.segments, ...chains.flat()]), ...toward], `the path and the profile must be ${IN_RANGE}`, {
        "no curves to sweep": isEmpty(chains),
        "the path needs at least one curve": !path.segments.length,
      });
      if (options.scale !== undefined) check.finite([options.scale], "the end scale must be within 0.01…100");
    },
  },
  /** A surface lofted through chains of curves (upstream surface.loft), ruled between two, smooth through more; all open or
   *  all closed; `faced` and `solid` as revolveSheet's. Faces `side:<curveId>` by the first section's curves; open edges
   *  `<face>|start`, `|end`, `|rim`; a closed loft's seam `seam:<face>`. */
  loftSheet: {
    name: "loft", makes: true, input: (r) => `${r.sections.length} sections`,
    refused: ({ sections }, check) => check.finite(sections.flatMap((s) => [...frameNumbers(s.frame), ...drawn(s.chain)]), "the sections must be finite", { "a loft needs two or more sections": sections.length < 2 }),
  },
  /** Surface bodies sewn along edges that coincide within `tolerance` mm (upstream stitch; 0: the bodies' size × 1e-6 +
   *  1e-6): one body, a solid when its shells close (OCCT BRepBuilderAPI_Sewing, then a solid made of each closed shell and
   *  turned outward). Faces keep their roles (`parts`' topologies, already told apart by the caller); an edge sewn between
   *  two faces is named by them, an edge left open keeps its role. `open` counts the result's open edges. `staysSurface`: a
   *  result whose shells close stays a surface body, its faces turned outward. `countSeams`: `seams` counts the edges a
   *  face of one part shares with a face of another (upstream sewn_seams), else it is null. Counting open edges misses a
   *  seam where one edge is longer: the stitch splits the longer one where the shorter ends. */
  stitch: {
    makes: true, input: (r) => `${r.parts.length} bodies, tolerance ${r.tolerance}`,
    refused: ({ parts, tolerance }, check) => {
      if (!parts.length) check.refuse("nothing to stitch");
      check.finite([tolerance], "the tolerance must be a finite length of 0 or more");
    },
  },
  /** A body's faces taken apart (upstream unstitch): the faces listed (by index; every face for "all") taken out into one
   *  surface body, each face a sheet of its own in it (owner, 2026-12-20: one body per step, where upstream makes one per
   *  face), and the faces left one surface body (null when none is left). A solid comes apart into surfaces. Faces and
   *  edges keep their roles, but only an edge already open in the source keeps its name: an edge the cut opens is named
   *  `open:<face>` on each side, so the two bodies never share an edge's role. */
  unstitch: { makes: true, input: (r) => facesWord(r.faces), refused: (r, check) => picked(r.source.body, r.faces, check) },
  /** A surface body with the listed faces turned over (upstream reverse_faces): their normals point the other way. A solid
   *  is refused (its faces face out). Roles are kept. */
  reverseFaces: { makes: true, input: (r) => facesWord(r.faces), refused: (r, check) => picked(r.source.body, r.faces, check) },
  /** Sketch regions filled with their plane (upstream patch_region): one flat face per region, all in one body (owner,
   *  2026-12-20: one body per step, where upstream makes one per region), each `patch` (`patch#2`… in position order),
   *  their edges named `patch|side:<curveId>` after the sketch curve each lies on. */
  patchRegions: {
    makes: true, input: (r) => `${r.profiles.length} regions, ${profileSegments(r.profiles).length} curves`,
    refused: ({ profiles, frame }, check) => check.finite([...frameNumbers(frame), ...drawn(profileSegments(profiles))], "the regions and their plane must be finite", { "no region to patch": !profiles.length }),
  },
  /** A closed loop of edges filled with one face (upstream patch_edges): the loop's edges are found on `sources` (the named
   *  body first, then the other surface bodies the loop may run across) by a point on each; the face is the plane where the
   *  loop lies in one, else a smooth surface (OCCT BRepOffsetAPI_MakeFilling) meeting each face beside the loop as `edges`
   *  ask, through `points`, with `crown` (−0.9…3: the middle made fuller by crown × the loop's size, in one smooth rise of
   *  the loop's own shape, level along it). A loop of fewer than three corners, and a crowned one, is a height field over
   *  the loop's plane where it has one. The face is `patch`; its edges `patch|<role of the edge filled>`. */
  patchEdges: {
    makes: true, input: (r) => `${r.edges.length} edges, ${r.points.length} points, crown ${r.crown}`,
    refused: ({ edges, points, crown }, check) => {
      if (!edges.length) check.refuse("no edge to patch");
      if (!isCrown(crown)) check.refuse(CROWN_RANGE);
      for (const { at: p } of edges) check.finite(p, `no edge of the bodies at (${p.map((x) => +x.toPrecision(6)).join(", ")})`);
      check.finite(points.flat(), "the points must be finite");
    },
  },
  /** A surface body cut by `tool` and only what `keep` picks kept (upstream trim_keep). The cut must cross the body; a
   *  point to keep must lie on it, off the cut. Each piece keeps the role of the face it was cut from (`#2`… for a second
   *  piece of one face, in position order); an edge along the cut is `trim:<face>`, the others keep their roles. A solid is
   *  refused (Trim cuts sheets). */
  trim: {
    makes: true, input: (r) => `${r.tool.kind} tool, keep ${at("side" in r.keep ? [r.keep.side] : r.keep.regions)}`,
    refused: ({ tool, keep }, check) => {
      const picks = "side" in keep ? [keep.side] : keep.regions;
      if (picks.length) cutter(tool, check);
      check.finite(picks.flat(), "the points to keep must be finite");
    },
  },
  /** A solid or surface body cut apart by `cuts`, one after another (upstream split_body), into its connected pieces.
   *  `sides`, when given, are the keys (SplitLump.key) there may be: a cut that would make only another one is not made
   *  there. Faces keep their roles, those along a cut take `cut.role`. */
  split: {
    makes: true, input: (r) => `${r.cuts.length} cut(s): ${r.cuts.map((c) => c.tool.kind).join(", ")}`,
    refused: ({ cuts }, check) => {
      for (const { tool } of cuts) {
        if (tool.kind === "faces") {
          if (tool.faces !== "all" && tool.faces.some((k) => !isPlace(k))) check.refuse("the tool body has no such face");
        } else cutter(tool.kind === "curves" ? { kind: "curves", chains: [tool.chain], frame: tool.frame, along: tool.frame.normal } : tool, check);
      }
    },
  },
  // Its failures are the split's: a user knows of no second operation.
  /** Pieces of one split made one body, whose faces and edges are named as any body's are. It shares no face or edge with
   *  them, the body they were cut from or another such body. `edges`: the split's. */
  joinLumps: { name: "split", makes: true, input: (r) => `${r.lumps.length} piece(s)` },
  /** Face `face` of a body with holes taken away (upstream untrim): the inner loops with an edge through a point of `holes`
   *  (each point on one), or every one; `outer` also gives the face its surface's whole span back (a free-form surface's
   *  own bounds, an analytic surface's span of the face). `inPlace`: the face replaced in the body (a surface body only),
   *  else the face alone as a new surface body. The face keeps its role; a new boundary edge is `untrim:<face>`. Refused
   *  when there is nothing to take away. */
  untrim: {
    makes: true, input: ({ face, holes, outer, inPlace }) => `face ${face}, holes ${holes === "all" ? "all" : at(holes)}${outer ? ", outer" : ""}${inPlace ? ", in place" : ""}`,
    refused: (r, check) => picked(r.source.body, [r.face], check),
  },
  /** A surface body grown past open edges (upstream extend_surface), each given by its midpoint: in `natural`, `tangent`
   *  and `curvature` mode each edge's face continued across it, `limit` far (a distance across the surface, up to a tool,
   *  or the surface's bounds); in `law` mode a ruled strip off the edges at `angle` radians to the surface (positive toward
   *  the side its normal points to). `neighbours` (a planar face's straight edges): the edges beside a moved edge
   *  lengthened to meet it, else the extension's sides square to it. Faces keep their roles (an extended face grows under
   *  its own role); a strip of its own is `extend:<edge>`. `solid`: a result whose shells close becomes a solid (upstream
   *  stays_surface false). `meets`, for an extension by a distance outside `law` mode: that it runs back through the face
   *  it extends ("own"), that this could not be read ("unread"), or that it runs through another face of the body
   *  ("other"). */
  extend: {
    makes: true,
    input: ({ edges, mode, limit }) => `${edges.length} edge(s), ${mode}, ${"distance" in limit ? `${limit.distance} mm` : "upTo" in limit ? `up to a ${limit.upTo.kind}` : "to the surface's bounds"}`,
    refused: ({ edges, mode, limit, options }, check) => {
      if (!edges.length) check.refuse("no edge to extend");
      if ("distance" in limit && !(limit.distance > 0 && limit.distance <= 1_000_000)) check.refuse(limit.distance > 0 ? "the extension distance must be at most 1000000 mm" : "the extension distance must be positive");
      if (mode === "law" && !("bounds" in limit)) check.finite([options.angle], "a law strip's angle must lie between -90 and 90 deg");
      if ("upTo" in limit) cutter(limit.upTo, check);
    },
    // Only a law strip has an angle: the other modes take no notice of what is there.
    sent: (r) => ({ ...r, options: { ...r.options, angle: r.mode === "law" && Number.isFinite(r.options.angle) ? r.options.angle : 0 } }),
  },
  /** A strip hanging off a chain of the body's edges (upstream ruled_surface), each edge given by its midpoint, open or
   *  closed: one strip per edge, ruled by straight lines `distance` long in the direction `mode` sets. A straight edge with
   *  one ruling all along is a plane, mitred at a sharp corner of the chain (its far edge extended or cut back to meet its
   *  neighbour's); an arc whose rulings keep their angle to its axis a cylinder, cone or plane ring; any other edge the
   *  ruled surface to a far curve fitted through the rulings' ends. Strips are named `ruled(<edge>)`. */
  ruled: {
    makes: true, input: ({ edges, options }) => `${edges.length} edges, distance ${options.distance}, ${options.mode.kind}${options.flip ? ", flipped" : ""}`,
    refused: ({ edges, options: { distance, mode } }, check) => {
      const before = {
        "the distance must be positive and finite": !(distance > 0 && distance < 1e6),
        "pick the edges of a chain": !edges.length,
        "the angle must be finite, a full turn at most": mode.kind === "angle" && !(Math.abs(mode.angle) <= 2 * Math.PI),
      };
      check.finite([distance], "the distance must be positive and finite");
      if (mode.kind === "angle") check.finite([mode.angle, ...(mode.reference ?? [])], "the reference direction must be finite", before);
      else if (mode.kind === "direction") check.finite(mode.direction, "the direction must be finite", before);
    },
    // A face that is none of the body's borders no edge: as if none was picked.
    sent: (r) => ({ ...r, options: { ...r.options, face: r.options.face !== null && isPlace(r.options.face) ? r.options.face : null } }),
  },
  /** A surface spanning two open chains of edges (upstream surface_blend): a sheet bounded by both chains and the two
   *  straight lines that join their ends (start to start, unless a seam says otherwise, the pairing that does not twist),
   *  meeting the faces beside each chain as its continuity asks. A loop in one plane met at g0, or at g1 and up along faces
   *  in that plane, is that plane exactly. The face is `blend`; the chain edges `blend|<face beside>`. */
  blend: {
    makes: true, input: ({ from, to }) => `${from.edges.length} + ${to.edges.length} edges, ${from.continuity}/${to.continuity}`,
    refused: ({ from, to }, check) => check.finite([...(from.seam ?? []), ...(to.seam ?? [])], "the seams must be finite"),
  },
  /** A boundary patch through a loop of one sketch's curves (upstream surface.boundary's loop): two curves are the sides of
   *  a bridge (the straight lines joining their ends close it), three or four run round the loop end to end. The patch is
   *  the loop's flat face in the sketch's plane, facing along its normal; with `crown` (two curves only) its middle bows
   *  along the normal, leaving each curve along the plane as its continuity asks (g0: touching it only). The face is
   *  `boundary`, its edges on the curves `boundary|side:<curve>`. */
  boundaryLoop: {
    name: "boundary", makes: true, input: (r) => `${r.sides.length} curves, crown ${r.crown}`,
    refused: ({ frame, sides, crown }, check) => {
      if (sides.length < 2 || sides.length > 4) check.refuse("a boundary patch runs through 2 to 4 curves");
      if (!isCrown(crown)) check.refuse(CROWN_RANGE);
      check.finite([...frameNumbers(frame), ...drawn(sides.flatMap((s) => s.chain))], "the curves and their plane must be finite", {
        "not supported yet: a crown on a patch through three or four curves (it is the flat patch of its sides)": crown !== 0 && sides.length > 2,
      });
    },
  },
  /** A surface through a network of curves (upstream boundary_surface): `u` alone lofted through; with `v`, crossing every
   *  u-curve, the surface through all of them (two each way a Coons patch on the four, more a surface also passing through
   *  the inner ones), between the outer curves, however far a curve runs past the ones it crosses. A pair that misses by
   *  more than 0.01 mm is refused, by name. `off`: why the surface does not run along an outer curve, or null. */
  boundaryNetwork: {
    name: "boundary", makes: true, input: (r) => `${r.u.length} u-curves, ${r.v.length} v-curves`,
    refused: ({ u, v }, check) => check.finite([...u, ...v].flatMap((c) => ("point" in c ? c.point : [...frameNumbers(c.frame), ...drawn(c.chain)])), "the curves and their planes must be finite", {
      "a network needs two or more u-curves": u.length < 2,
      "a network needs two or more v-curves, or none": v.length === 1,
    }),
  },
  /** A round or bevel where two bodies meet (upstream surface_fillet and surface_chamfer): each surface is cut where the
   *  other meets it, the kept pieces (CornerSide.keep) are sewn, and every seam between them rounded or bevelled. What
   *  comes back follows `trim`: both, one body of both surfaces and the rounds; first, or with a solid on either side, the
   *  surface cut back and sewn to the rounds; none, the rounds alone (rounds that do not meet, pieces of one body). A round
   *  is `blend(<a's face>|<b's face>)`, a bevel `chamfer(…)`. Not both solids; a seam where the ball or bevel does not fit
   *  is refused, named by a point on it. */
  surfaceCorner: {
    name: (r) => (r.shape.kind === "fillet" ? "surfaceFillet" : "surfaceChamfer"), makes: true,
    input: ({ a, b, shape, trim }) => `${shape.kind} ${shape.kind === "fillet" ? shape.radius : shape.distance} mm between ${a.name} and ${b.name}, trim ${trim}`,
    refused: ({ a, b, shape }, check) => {
      check.finite([shape.kind === "fillet" ? shape.radius : shape.distance], `the ${shape.kind === "fillet" ? "radius" : "distance"} must be finite and at least ${MIN_LENGTH_MM} mm`);
      if (shape.kind !== "fillet") check.finite([shape.distance2, shape.angle], "the second distance and the angle must be finite");
      check.finite([...a.keep, ...b.keep], "the points on what is kept must be finite");
    },
  },
  /** Face `face` of surface body `source` rebuilt (upstream match_surface) so its side running along the chain of
   *  `target`'s edges (`edges`, their middles) lies on that chain and meets the target's face there at `order` (g1 or g2),
   *  while the side opposite keeps its edges and meets the face it was at g1. Of the bridges between the two (each end's
   *  crown tried), the one that strays least from the original surface is kept. The body becomes that one face, named as
   *  the face was, turned to face the way the target does at the seam, its holes and the cuts into its other two sides
   *  where they were. */
  matchSurface: {
    name: "match", makes: true, input: (r) => `face ${r.face}, ${r.edges.length} target edge(s), ${r.order}`,
    refused: (r, check) => {
      if (!isPlace(r.face)) check.refuse(`the body has no face ${r.face}`);
    },
  },
  /** The B-spline faces `faces` (indices in face order, or every face) faired in place (upstream fair_faces): each face's
   *  interior control points move to lower its thin-plate energy while its boundary rows (and with keepEdges the rows next
   *  to them) stay bit for bit, no control point further than the tolerance. The body keeps every face, edge and vertex and
   *  their names; only the surfaces under the faces change. A face that is not a B-spline is refused by index; one whose
   *  held rows are its whole net is left as it is. */
  fairFaces: {
    name: "fair", makes: true,
    input: ({ faces, options }) => `${facesWord(faces)}, strength ${options.strength}, ${options.iterations} step(s), tolerance ${options.tolerance}${options.keepEdges ? ", edges kept" : ""}`,
    refused: (r, check) => {
      const bad = fairOptionsError(r.options);
      if (bad) check.refuse(bad);
      picked(r.source.body, r.faces, check);
    },
  },

  // e. Exchange
  /** The bodies a STEP file holds (OCCT STEPControl_Reader, lengths in mm whatever unit the file is in), turned `up`. A
   *  file OCCT cannot read, or one with no face in it, is a failure. */
  readStep: {
    makes: true, input: ({ file, up, frame }) => `STEP file of ${file.length} bytes, ${up} up${frame === "part" ? ", each in its part's frame" : ""}`,
    refused: ({ file, up, frame }, check) => {
      if (frame !== "file" && frame !== "part") check.refuse(`frame must be "file" or "part", not ${JSON.stringify(frame)}`);
      if (!(file instanceof Uint8Array) || !file.length) check.refuse("the file is empty");
      if (up !== "z" && up !== "y") check.refuse(`up must be "z" or "y", not ${JSON.stringify(up)}`);
    },
  },
  // A mesh body goes in as its triangles, without their paint, which no file of the kind holds.
  /** STEP text (AP242, mm) of `bodies` as named solids (or surface models) of one product named `product` (OCCT
   *  STEPCAFControl_Writer), the flat structure of upstream's step_export_bodies. The header is OCCT's: the caller writes
   *  its own (src/ops/step.ts). */
  writeStep: { input: (r) => `${r.bodies.length} bodies as ${JSON.stringify(r.product)}`, sent: (r) => ({ ...r, bodies: r.bodies.map(stepBody) }) },
  /** STEP text (AP242, mm) of an assembly (OCCT STEPCAFControl_Writer with XCAF components): `products[root]` and the
   *  products placed in it, each product written once however often it is placed, each placement a
   *  NEXT_ASSEMBLY_USAGE_OCCURRENCE named after its instance. A product with bodies and children holds its bodies as a part
   *  of its own name placed where it stands. A product with neither is left out. The header is OCCT's. */
  writeStepAssembly: {
    first: true,
    input: (r) => `an assembly of ${r.products.length} products`,
    refused: ({ products, root }, check) => {
      if (!isPlace(root)) check.refuse(`no product ${root} to write`);
      for (const i of placed(products, root)) for (const c of products[i]?.children ?? []) if (!isPlace(c.product)) check.refuse(`a product is placed that is not in the list (${c.product})`);
    },
    // What nothing places is not looked at: its bodies may be gone, or another kernel's.
    sent: (r) => {
      const there = placed(r.products, r.root);
      return { ...r, products: r.products.map((p, i) => (there.has(i) ? { ...p, bodies: p.bodies.map(stepBody) } : { name: "", bodies: [], children: [] })) };
    },
  },
  /** A closed mesh body rebuilt as a solid (mesh.convert, decision 44): its coplanar triangles joined into flat faces, sewn
   *  within `tolerance` mm, voids kept. A failure for a body that is no closed mesh, or a solid OCCT cannot make of it. */
  meshToSolid: {
    makes: true, input: (r) => `a mesh of ${r.mesh.indices.length / 3} triangles, tolerance ${r.tolerance} mm`,
    refused: (r, check) => {
      if (!Number.isFinite(r.tolerance)) check.refuse(`the tolerance must be more than 0 and at most 10 mm, not ${r.tolerance}`);
    },
    sent: (r) => ({ ...r, mesh: { positions: r.mesh.positions, indices: r.mesh.indices } }),
  },

  // f. Sections and outlines
  /** Where the plane of `frame` cuts `body` (only the face holding `faceAt`, when given): the section's curves. */
  section: { input: (r) => `plane through ${at(r.frame.origin)}` },
  /** The curves in which a plane cuts `body`, each as its exact pieces end to end (as edgePieces gives an edge's): what a
   *  fit to a section is measured against. In no order, and a curve's pieces run as its edge does. */
  sectionPieces: { input: (r) => `plane through ${at(r.plane.origin)}` },
  /** The separate regions where a plane cuts a solid body, from its exact faces: largest first, none where it misses. A
   *  plane within 1e-6 mm of a flat face, on either side, measures that face. */
  sectionRegions: { input: (r) => `plane through ${at(r.plane.origin)}` },
  /** The body's outline seen along the frame's normal: its visible edges and the rims of its curved faces, laid onto the
   *  frame's plane. */
  silhouette: { input: (r) => `along ${at(r.frame.normal)}` },

  // g. Exact measuring
  /** Every edge of `body` but those without a length (a ball's poles): its curve, its length, its ends and middle (which
   *  names it to other requests), a circle's or an ellipse's place, and the faces it bounds. */
  edgeShapes: { input: "the body's edges", mesh: () => [] },
  /** Every face as the kernel holds it, in face order: its surface with its sizes, its parameters' range, what bounds it. */
  faceForms: { input: "the body's faces" },
  /** Places spread over faces with their two principal curvatures (1/mm), positive where the face is hollow as seen from
   *  outside. At least one place of every face that has a normal anywhere. */
  sampleFaces: { input: (r) => `${facesWord(r.faces)}, ${r.across} across`, refused: (r, check) => picked(r.body, r.faces, check) },
  /** Faces as exact patches (or the place of a flat or round surface) with their edges in the surface's own parameters, so that
   *  a caller can bound them over their whole extent (src/ops/bounds). A surface of revolution, and one offset from it, has
   *  no patches; an edge without an exact form, or one that is not drawn alike on both its faces, no pieces. */
  faceNets: { input: (r) => facesWord(r.faces), refused: (r, check) => picked(r.body, r.faces, check) },
  /** The smallest radius of curvature of faces and edges, and where: looked for on a grid and then closed in on, so a dip
   *  narrower than a 24th of a face or a 128th of an edge may be missed. Null for what is straight or flat. */
  tightest: {
    input: (r) => `${r.faces.length} faces and ${r.edges.length} edges`,
    refused: (r, check) => {
      picked(r.body, r.faces, check);
      check.finite(r.edges.flat(), "an edge's middle must be finite");
    },
  },
  /** How the two faces at each edge meet at `samples` places: the gap between them, the angle between their normals, and in
   *  the section square to the edge each face's curvature, its change and that change's rate, the last two by differences
   *  over a step of 0.05 mm at most. Null for an edge that bounds one face, or more than two. */
  seams: { input: (r) => `${r.edges.length} edges at ${r.samples} places`, refused: (r, check) => check.finite(r.edges.flat(), "an edge's middle must be finite") },
  /** Where each ray first meets a face further away than `least`. */
  rays: { input: (r) => `${r.rays.length} rays`, refused: (r, check) => check.finite([r.least, ...r.rays.flatMap((x) => [...x.from, ...x.way])], "a ray's start and way must be finite") },
  /** The curves in which faces of two bodies meet, one list of exact pieces for each. Empty where they don't. */
  crossings: {
    input: (r) => `${r.a.faces.length} faces with ${r.b.faces.length}`,
    refused: (r, check) => {
      picked(r.a.body, r.a.faces, check);
      picked(r.b.body, r.b.faces, check);
    },
  },
  /** Curves laid onto faces along a direction, wherever it meets them, or square to the faces: what falls beside the faces is
   *  left out. */
  projectOnto: {
    input: (r) => `${r.pieces.length} pieces onto ${r.onto.faces.length} faces`,
    refused: (r, check) => {
      picked(r.onto.body, r.onto.faces, check);
      check.finite([...r.pieces.flatMap(pieceNumbers), ...(r.along ?? [])], "the curves and their way must be finite");
    },
  },

  // h. Changing a finished body
  /** A body made larger or smaller about a point. The same factor three times keeps planes, cylinders and the rest what they
   *  are; different ones make B-spline surfaces of the curved ones. */
  scale: {
    makes: true, input: (r) => `by ${r.factors.join(" × ")}`,
    refused: (r, check) => check.finite([...r.factors, ...r.about], "every factor must be above 0"),
    mesh: (body, { about, factors: [x, y, z] }) => meshBody(mapMesh(body.mesh, (a, b, c) => [about[0] + x * (a - about[0]), about[1] + y * (b - about[1]), about[2] + z * (c - about[2])])),
  },
  /** A solid without the picked faces, those round them grown until they meet (OCCT BRepAlgoAPI_Defeaturing). Every other
   *  face keeps its role. Refused where the gap doesn't close, and where some picked face would stay. */
  removeFaces: { makes: true, input: (r) => facesWord(r.faces), refused: (r, check) => picked(r.source.body, r.faces, check) },
  /** Faces of a solid moved one after another, each keeping its role: between a face's old place and its new one, what the
   *  faces round it enclose on their own surfaces is added or taken away. Refused for a face that runs smoothly into
   *  another (a round beside it), and where the faces round it don't reach the new place. */
  moveFaces: {
    makes: true, input: (r) => `${facesWord(r.faces)}, ${r.by.kind}`,
    refused: (r, check) => {
      picked(r.source.body, r.faces, check);
      if (r.by.kind === "offset") check.finite([r.by.distance], "the distance must not be zero");
      else if (r.by.kind === "motion") check.finite(r.by.matrix, "a motion has three rows of four numbers");
      else check.finite([...r.by.plane.origin, ...r.by.plane.normal], "the plane's point and normal must be finite");
    },
  },
  /** Faces of a body cut in pieces along tools; its shape stays as it is. The pieces keep the face's role, numbered by where
   *  they lie. `laid`: curves laid onto each face as `projectOnto` does, which then cut it. Refused where nothing crosses a
   *  picked face, and where a cut ends inside it. */
  splitFaces: {
    makes: true, input: (r) => `${facesWord(r.faces)} by ${[...r.tools.map((t) => t.kind), ...(r.laid ? ["laid curves"] : [])].join(", ")}`,
    refused: (r, check) => {
      picked(r.source.body, r.faces, check);
      if (r.laid) check.finite([...r.laid.pieces.flatMap(pieceNumbers), ...(r.laid.along ?? [])], "the curves and their way must be finite");
      for (const tool of r.tools) {
        if (tool.kind === "faces") {
          if (tool.faces !== "all" && tool.faces.some((k) => !isPlace(k))) check.refuse("the tool body has no such face");
        } else cutter(tool.kind === "curves" ? { kind: "curves", chains: [tool.chain], frame: tool.frame, along: tool.frame.normal } : tool, check);
      }
    },
  },
  /** Everything a solid passes through as it slides or turns (its swept volume), exact: the body where it starts, joined with
   *  what each part of a face that leads on the way sweeps. Faces keep their roles where the body starts; `end:<face>` is
   *  that face where the way ends, `swept:<face>` what its border sweeps. Flat faces and balls go any way, cylinders and
   *  cones slide any way, a ring along its axis and the round of a rim square to it; what turns with its own axis sweeps nothing more. Any other face is
   *  refused by name unless all of it leads or trails. */
  carryBody: {
    makes: true, input: (r) => (r.by.kind === "slide" ? "a slide" : `a turn of ${r.by.angle}°`),
    refused: (r, check) => check.finite(r.by.kind === "slide" ? r.by.along : [...axisNumbers(r.by.axis), r.by.angle], r.by.kind === "slide" ? "the way must not be zero" : "a turn needs an axis and an angle of more than 0 and at most 360°"),
  },
  /** An open or faulty body made sound: its parts fixed (OCCT ShapeFix), open edges within `gap` sewn and, with `patchHoles`,
   *  the loops left closed with a face named `patch`. The other faces keep their roles. `report` says what was found and what
   *  is left. Refused where there is nothing to repair, and where nothing helped. */
  repair: { makes: true, input: (r) => `gap ${r.gap}${r.patchHoles ? ", holes patched" : ""}`, refused: (r, check) => check.finite([r.gap], "the gap must be above 0 and 1 mm at most") },
};

/** Every operation by name: the type of the table keeps it whole. */
export const OPS = Object.keys(OPERATIONS) as readonly Op[];

/** A blend's edges may be named as they were on an earlier body; on the body itself is how the module takes them anyway. */
function namedOnOthers<R extends RequestOf<"fillet"> | RequestOf<"chamfer">>(r: R): R {
  return r.namedOn ? { ...r, namedOn: r.namedOn.map((x) => (x === r.body ? null : x)) } : r;
}

type StepBodies = RequestOf<"writeStep">["bodies"];
function stepBody(x: StepBodies[number]): StepBodies[number] {
  const { body } = x;
  return "__brand" in body && isMeshBody(body) ? { ...x, body: { positions: body.mesh.positions, indices: body.mesh.indices } } : x;
}

/** The products of an assembly that are placed in it, by their place in the list. */
function placed(products: RequestOf<"writeStepAssembly">["products"], root: number): ReadonlySet<number> {
  const found = new Set([root]);
  for (const i of found) for (const c of products[i]?.children ?? []) if (isPlace(c.product)) found.add(c.product);
  return found;
}

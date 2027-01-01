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
import { MAX_TWIST_DEG } from "./twist.js";
import { MIN_LENGTH_MM, MIN_SHELL_MM, type Body, type Extent, type Frame, type Profile, type ProfileSegment, type RevolveSpan, type SegmentChain, type TrimTool } from "./types.js";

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
  primitive: {
    name: (r) => r.solid.kind, makes: true,
    input: (r) => `${r.solid.kind} ${sizesOf(r.solid).join(" × ")}`,
    refused: (r, check) => check.finite([...sizesOf(r.solid), ...r.frame.origin, ...r.frame.xDir, ...r.frame.normal], `the sizes and the place must be ${IN_RANGE}`),
  },
  extrude: {
    makes: true,
    input: (r) => `${r.profiles.length} profile(s), ${profileSegments(r.profiles).length} curves`,
    refused: ({ profiles, frame, extent }, check) => {
      if (extent.type === "span" ? !(extent.high - extent.low >= MIN_LENGTH_MM) : Number.isNaN(extent.distance)) check.refuse(`extent must be at least ${MIN_LENGTH_MM} mm`);
      if (extent.type === "span" && extent.taper) check.finite(extent.taper, "taper must be between −90° and 90°");
      check.finite([...extentNumbers(extent), ...frameNumbers(frame), ...drawn(profileSegments(profiles))], "extent, origin and profile must be finite");
    },
  },
  boolean: {
    first: true, makes: true,
    input: (r) => `${r.operation} of 1 target and ${r.tools.length} tool(s)`,
    refused: ({ operation, tools }, check) => {
      if (operation !== "join" && operation !== "cut" && operation !== "intersect") check.refuse(`the operation must be join, cut or intersect, not ${JSON.stringify(operation)}`);
      // Before anything is said of the target.
      if (!tools.length) check.refuse("no tool body to combine with");
    },
  },
  lumps: { makes: true, input: "1 body", mesh: (body) => [body] },
  transform: {
    first: true, makes: true, input: "1 body",
    refused: ({ matrix }, check) => {
      if (matrix.length !== 12 || !matrix.every(Number.isFinite)) check.refuse("the matrix must be 12 finite numbers");
    },
    mesh: (body, { matrix }) => meshBody(mapMesh(body.mesh, (x, y, z) => applyPoint(matrix, [x, y, z]), determinant(matrix) < 0)),
  },
  faceSetTool: { makes: true, input: (r) => `${r.faces.length} faces`, refused: (r, check) => counted(r.faces, "the body", check) },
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
  measure: { input: "body measures", mesh: (body) => measureMesh(body.mesh) },
  // A mesh has no faces, edges or corners a step can name.
  topology: { input: "body topology", mesh: () => ({ faces: [], edges: [], vertices: [] }) },
  tessellate: {
    first: true,
    input: (r) => `${String(r.purpose)}, tolerance ${String(r.tolerance)}`,
    refused: ({ purpose, tolerance }, check) => {
      if (purpose !== "display" && purpose !== "print") check.refuse(`the purpose must be "display" or "print", not ${JSON.stringify(purpose)}`);
      if (!(typeof tolerance === "number" && tolerance > 0 && Number.isFinite(tolerance))) check.refuse(`the tolerance must be a positive number of mm, not ${String(tolerance)}`);
    },
    mesh: (body, { purpose, tolerance }) => tessellateMesh(body, purpose, tolerance) as never,
  },
  triangles: {
    name: "tessellate", input: (r) => `triangles, tolerance ${r.tolerance}`,
    mesh: ({ mesh }) => ({ positions: Float64Array.from(mesh.positions), indices: Uint32Array.from(mesh.indices) }),
  },
  edgeCurve: { input: (r) => `edge at ${at(r.at)}` },
  edgePieces: { input: (r) => `edge at ${at(r.at)}` },
  edgesAt: { input: (r) => `edges at ${at(r.at)}` },
  edgeEnds: { input: "the body's edges" },
  edgeTopology: { input: "body edges", mesh: () => ({ edges: [], faces: [] }) },
  faceGeometry: { input: (r) => `face at ${at(r.at)}` },
  faceSurfaces: { input: "body faces" },
  faceDescriptors: { input: "body faces" },
  facesAt: { input: (r) => `faces at ${at(r.at)}` },
  facesAmong: { input: (r) => facesWord(r.faces), sent: (r) => ({ ...r, faces: r.faces.map(place) }) },
  faceInside: { input: (r) => `face ${r.face}`, sent: (r) => ({ ...r, face: place(r.face) }) },
  faceNormal: { input: (r) => `face ${r.face}`, sent: (r) => ({ ...r, face: place(r.face) }) },
  faceNearest: { input: (r) => `face ${r.face}`, sent: (r) => ({ ...r, face: place(r.face) }) },
  smoothFaces: { input: (r) => `face ${r.face}`, refused: (r, check) => counted([r.face], "the body", check) },
  // The faces at the point are asked for first, so a mesh is refused in the words of that question.
  holds: { meshName: "facesAt", input: (r) => `a point at ${at(r.at)}` },
  where: { input: "1 body" },
  meets: { input: "two bodies" },
  distance: {
    input: ({ aFaces, bFaces, shift }) => `two bodies${aFaces ? `, ${aFaces.length} face(s) of the first` : ""}${bFaces ? `, ${bFaces.length} face(s) of the second` : ""}${shift ? `, the first moved by ${at(shift)}` : ""}`,
    refused: (r, check) => (counted(r.aFaces ?? [], "the first body", check), counted(r.bFaces ?? [], "the second body", check)),
  },
  signedDistances: { input: (r) => `${r.points.length} point(s) and a body` },
  facesShare: { input: (r) => `face ${r.face} of one body and face ${r.other} of another`, refused: (r, check) => places([r.face, r.other], check) },
  faceStays: {
    input: (r) => `face ${r.face} of one body on faces of ${r.between.length + 1} others`,
    refused: (r, check) => places([r.face, r.other, ...r.between.flatMap((x) => x.faces)], check),
  },
  openEdges: { input: "open edges", mesh: ({ defects }) => defects.open + defects.overShared },

  // b. Rounds and walls
  fillet: {
    makes: true, input: (r) => `radius ${r.radius} on ${edgesWord(r.edges)}`,
    refused: (r, check) => check.finite([r.radius], `radius must be finite and at least ${MIN_LENGTH_MM} mm`),
    sent: namedOnOthers,
  },
  fullRound: { makes: true, input: (r) => facesWord(r.faces), refused: (r, check) => places(r.faces, check) },
  chamfer: {
    makes: true,
    input: ({ size: { distance, distance2, angle }, edges }) => `distance ${distance}${distance2 !== null ? ` and ${distance2}` : ""}${angle !== null ? ` at ${(angle * 180) / Math.PI}°` : ""} on ${edgesWord(edges)}`,
    refused: ({ size }, check) => {
      check.finite([size.distance, size.distance2], `a distance must be finite and at least ${MIN_LENGTH_MM} mm`);
      check.finite([size.angle], "the angle must be more than 0° and less than 180°");
    },
    sent: namedOnOthers,
  },
  shell: {
    makes: true,
    input: ({ options, open }) => `walls of ${options.thickness} mm ${options.direction}, ${open.length === 1 ? "1 opened face" : `${open.length} opened faces`}`,
    refused: (r, check) => {
      check.finite([r.options.thickness], `the thickness must be finite and at least ${MIN_SHELL_MM} mm`);
      places(r.open, check);
    },
  },
  draftFaces: {
    name: "draft", makes: true, input: (r) => `${r.faces.length} faces by ${r.angle}°`,
    refused: ({ faces, angle, neutral }, check) => {
      places(faces.map((x) => x.index), check);
      check.finite([angle, ...faces.flatMap((x) => x.pull), ...neutral.origin, ...neutral.normal], "the angle, the pulls and the neutral plane must be finite");
    },
  },
  offsetFaces: {
    makes: true, input: (r) => `${facesWord(r.faces)}, distance ${r.distance}${r.chain ? ", chain" : ""}`,
    refused: (r, check) => {
      check.finite([r.distance], `the distance must be ${IN_RANGE}`);
      check.finite([r.tolerance], "the tolerance must be a length above 0");
      places(r.faces, check);
    },
  },
  thicken: {
    makes: true, input: (r) => `thickness ${r.thickness}${r.symmetric ? ", symmetric" : ""}`,
    refused: (r, check) => check.finite([r.thickness], `the thickness must be finite, at least ${MIN_LENGTH_MM} mm either way and within ±${MODELLING_RANGE_MM} mm`),
  },

  // c. Sweeps
  sweep: {
    makes: true, input: (r) => `a ${r.section.segments.length}-piece section along a ${r.path.segments.length}-piece path`,
    refused: ({ section, path, binormal }, check) => check.finite([...binormal, ...frameNumbers(path.frame), ...drawn([...path.segments, ...section.segments])], `the path, the section and the binormal must be ${IN_RANGE}`, {
      "the path and the section need at least one piece each": !path.segments.length || !section.segments.length,
    }),
  },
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
  screwSweep: {
    name: "coil", makes: true, input: (r) => `a ${r.section.segments.length}-piece section, pitch ${r.pitch} mm, ${r.turns} turns`,
    refused: ({ section, frame, axis, pitch, turns }, check) => check.finite([...frameNumbers(frame), ...axisNumbers(axis), pitch, turns, ...drawn(section.segments)], `the section, the axis and the height must be ${IN_RANGE}`, { "the section needs at least one piece": !section.segments.length }),
  },
  revolve: {
    makes: true, input: (r) => `a ${r.section.segments.length}-piece section turned ${r.angle}°`,
    refused: ({ section, frame, axis, angle }, check) => check.finite([angle, ...frameNumbers(frame), ...axisNumbers(axis), ...drawn(section.segments)], `the section, the axis and the angle must be ${IN_RANGE}`, { "the section needs at least one piece": !section.segments.length }),
  },
  revolveProfiles: {
    name: "revolve", makes: true, input: (r) => `${r.profiles.length} profile(s), ${profileSegments(r.profiles).length} curves, ${spanText(r.span)}`,
    refused: ({ profiles, frame, axis, span }, check) => check.finite([...spanNumbers(span), ...frameNumbers(frame), ...axisNumbers(axis), ...drawn(profileSegments(profiles))], `the profile, the axis and the angles must be ${IN_RANGE}`, { "no profile to revolve": !profiles.length }),
  },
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
  wrap: {
    makes: true,
    input: ({ profiles, from, to, wall }) => `${profiles.length} profile(s), ${profileSegments(profiles).length} curves, radius ${from} to ${to} mm round a wall of radius ${wall.radius} mm`,
    refused: ({ profiles, frame, wall, from, to }, check) => check.finite([from, to, wall.radius, ...wall.origin, ...wall.axis, ...frameNumbers(frame), ...drawn(profileSegments(profiles))], `the profiles, the frame and the wall must be ${IN_RANGE}`, { "no profile to wrap": !profiles.length }),
  },

  // d. Surfaces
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
  revolveSheet: {
    name: "revolve", makes: true, input: (r) => `${r.chains.length} chain(s), ${r.chains.flat().length} curves, ${spanText(r.span)}`,
    refused: ({ chains, frame, axis, span }, check) => check.finite([...spanNumbers(span), ...frameNumbers(frame), ...axisNumbers(axis), ...drawn(chains.flat())], `the profile, the axis and the angles must be ${IN_RANGE}`, { "no curves to revolve": isEmpty(chains) }),
  },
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
  loftSheet: {
    name: "loft", makes: true, input: (r) => `${r.sections.length} sections`,
    refused: ({ sections }, check) => check.finite(sections.flatMap((s) => [...frameNumbers(s.frame), ...drawn(s.chain)]), "the sections must be finite", { "a loft needs two or more sections": sections.length < 2 }),
  },
  stitch: {
    makes: true, input: (r) => `${r.parts.length} bodies, tolerance ${r.tolerance}`,
    refused: ({ parts, tolerance }, check) => {
      if (!parts.length) check.refuse("nothing to stitch");
      check.finite([tolerance], "the tolerance must be a finite length of 0 or more");
    },
  },
  unstitch: { makes: true, input: (r) => facesWord(r.faces), refused: (r, check) => picked(r.source.body, r.faces, check) },
  reverseFaces: { makes: true, input: (r) => facesWord(r.faces), refused: (r, check) => picked(r.source.body, r.faces, check) },
  patchRegions: {
    makes: true, input: (r) => `${r.profiles.length} regions, ${profileSegments(r.profiles).length} curves`,
    refused: ({ profiles, frame }, check) => check.finite([...frameNumbers(frame), ...drawn(profileSegments(profiles))], "the regions and their plane must be finite", { "no region to patch": !profiles.length }),
  },
  patchEdges: {
    makes: true, input: (r) => `${r.edges.length} edges, ${r.points.length} points, crown ${r.crown}`,
    refused: ({ edges, points, crown }, check) => {
      if (!edges.length) check.refuse("no edge to patch");
      if (!isCrown(crown)) check.refuse(CROWN_RANGE);
      for (const { at: p } of edges) check.finite(p, `no edge of the bodies at (${p.map((x) => +x.toPrecision(6)).join(", ")})`);
      check.finite(points.flat(), "the points must be finite");
    },
  },
  trim: {
    makes: true, input: (r) => `${r.tool.kind} tool, keep ${at("side" in r.keep ? [r.keep.side] : r.keep.regions)}`,
    refused: ({ tool, keep }, check) => {
      const picks = "side" in keep ? [keep.side] : keep.regions;
      if (picks.length) cutter(tool, check);
      check.finite(picks.flat(), "the points to keep must be finite");
    },
  },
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
  joinLumps: { name: "split", makes: true, input: (r) => `${r.lumps.length} piece(s)` },
  untrim: {
    makes: true, input: ({ face, holes, outer, inPlace }) => `face ${face}, holes ${holes === "all" ? "all" : at(holes)}${outer ? ", outer" : ""}${inPlace ? ", in place" : ""}`,
    refused: (r, check) => picked(r.source.body, [r.face], check),
  },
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
  blend: {
    makes: true, input: ({ from, to }) => `${from.edges.length} + ${to.edges.length} edges, ${from.continuity}/${to.continuity}`,
    refused: ({ from, to }, check) => check.finite([...(from.seam ?? []), ...(to.seam ?? [])], "the seams must be finite"),
  },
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
  boundaryNetwork: {
    name: "boundary", makes: true, input: (r) => `${r.u.length} u-curves, ${r.v.length} v-curves`,
    refused: ({ u, v }, check) => check.finite([...u, ...v].flatMap((c) => ("point" in c ? c.point : [...frameNumbers(c.frame), ...drawn(c.chain)])), "the curves and their planes must be finite", {
      "a network needs two or more u-curves": u.length < 2,
      "a network needs two or more v-curves, or none": v.length === 1,
    }),
  },
  surfaceCorner: {
    name: (r) => (r.shape.kind === "fillet" ? "surfaceFillet" : "surfaceChamfer"), makes: true,
    input: ({ a, b, shape, trim }) => `${shape.kind} ${shape.kind === "fillet" ? shape.radius : shape.distance} mm between ${a.name} and ${b.name}, trim ${trim}`,
    refused: ({ a, b, shape }, check) => {
      check.finite([shape.kind === "fillet" ? shape.radius : shape.distance], `the ${shape.kind === "fillet" ? "radius" : "distance"} must be finite and at least ${MIN_LENGTH_MM} mm`);
      if (shape.kind !== "fillet") check.finite([shape.distance2, shape.angle], "the second distance and the angle must be finite");
      check.finite([...a.keep, ...b.keep], "the points on what is kept must be finite");
    },
  },
  matchSurface: {
    name: "match", makes: true, input: (r) => `face ${r.face}, ${r.edges.length} target edge(s), ${r.order}`,
    refused: (r, check) => {
      if (!isPlace(r.face)) check.refuse(`the body has no face ${r.face}`);
    },
  },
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
  readStep: {
    makes: true, input: ({ file, up, frame }) => `STEP file of ${file.length} bytes, ${up} up${frame === "part" ? ", each in its part's frame" : ""}`,
    refused: ({ file, up, frame }, check) => {
      if (frame !== "file" && frame !== "part") check.refuse(`frame must be "file" or "part", not ${JSON.stringify(frame)}`);
      if (!(file instanceof Uint8Array) || !file.length) check.refuse("the file is empty");
      if (up !== "z" && up !== "y") check.refuse(`up must be "z" or "y", not ${JSON.stringify(up)}`);
    },
  },
  // A mesh body goes in as its triangles, without their paint, which no file of the kind holds.
  writeStep: { input: (r) => `${r.bodies.length} bodies as ${JSON.stringify(r.product)}`, sent: (r) => ({ ...r, bodies: r.bodies.map(stepBody) }) },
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
  meshToSolid: {
    makes: true, input: (r) => `a mesh of ${r.mesh.indices.length / 3} triangles, tolerance ${r.tolerance} mm`,
    refused: (r, check) => {
      if (!Number.isFinite(r.tolerance)) check.refuse(`the tolerance must be more than 0 and at most 10 mm, not ${r.tolerance}`);
    },
    sent: (r) => ({ ...r, mesh: { positions: r.mesh.positions, indices: r.mesh.indices } }),
  },

  // f. Sections and outlines
  section: { input: (r) => `plane through ${at(r.frame.origin)}` },
  sectionRegions: { input: (r) => `plane through ${at(r.plane.origin)}` },
  silhouette: { input: (r) => `along ${at(r.frame.normal)}` },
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

// Comparing two bodies for inspect.compare (upstream crates/engine/src/cmd/compare.rs at
// b01cd9515700fedc2f2bc2051b472dc93859d65e; behaviour re-implemented from reading, see ATTRIBUTION.md): both are meshed,
// the places where they differ are found on the two meshes (src/mesh/compare.ts), and only then measured exactly, on the
// pieces of the cuts a − b and b − a that lie there.
//
// Where NuoCAD differs, because OCCT runs on one thread, cannot be stopped once it started, and now and then answers a
// cut wrongly without saying so (14 of the 348 records of the BenchCAD corpus):
// - The cuts are left out when the bodies have so many faces, or such detailed free-form ones, that a cut could take
//   minutes (MAX_CUT_FACES, MAX_CUT_FREEFORM). Upstream starts the cut and stops it after 30 s.
// - A cut is believed only where it agrees with the volume found on the meshes, place by place, and where a − (a − b) and
//   b − (b − a), which are the same material, have the same volume. Otherwise the volumes from the meshes stand, as they
//   do for a cut that failed, and a warning says so. When one cut of two failed, only the first of these checks can be
//   made of the other, and a warning says that too.
// - The meshes are refined in steps up to a budget of triangles. When that is too coarse for the tolerance asked for,
//   the tolerance is raised to what the meshes can tell apart, and a warning says so.
// - Regions one piece of the cut covers are one region: a layer thinner than the tolerance can join what the meshes show as
//   several. (Upstream gives the piece to one of them and leaves the others unmeasured.)
// - A region no piece of the cut lies in keeps its volume from the meshes (upstream leaves it unmeasured).
// - Where curved surfaces are so near the tolerance that the meshes' own error decides on which side of it they are, both
//   bodies are meshed again more closely, and a warning says when that did not settle it. A place within a few times the
//   sample spacing of a region does not count: surfaces pass through the tolerance at every region's edge.

import { isMeshBody, type MeshBody } from "../kernel/meshbody.js";
import type { Kernel } from "../kernel/kernel.js";
import { KernelFailure, type Body, type DisplayTessellation, type Measures, type Vec3 } from "../kernel/types.js";
import { compareMeshes, enclosedVolume, inflated, joinedBox, MAX_SEARCH_WORK, ROUGH_WITHIN, treeOf, type Box, type CompareMesh, type MeshComparison, type MeshDeviation, type MeshRegion, type RegionSurface, type Side, type TriangleTree } from "../mesh/compare.js";
import { meshFaces } from "../mesh/display.js";
import { triangleCount } from "../mesh/trimesh.js";
import type { EvidenceMesh } from "./replay.js";

/** The parts of the kernel a comparison uses. */
export type CompareKernel = Pick<Kernel, "take">;

export interface CompareBodiesOptions {
  /** Distances up to this are agreement (mm). */
  readonly tolerance: number;
  /** The largest piece of a face sampled as one point (mm). */
  readonly spacing: number;
  /** Samples per body, about. */
  readonly maxPoints: number;
  readonly maxRegions: number;
  /** Whether to measure the regions' volumes. */
  readonly measure: boolean;
  /** Whether a region measured on the cut comes with its pieces' triangles. */
  readonly evidence: boolean;
}

export interface ComparedRegion extends Omit<MeshRegion, "volume" | "center" | "among" | "nearestTo" | "rough" | "sampled"> {
  readonly volume: number | null;
  readonly center: Vec3 | null;
  readonly measuredBy: "boolean" | "sampled" | "not measured";
  /** Why there is no volume; null when there is one. */
  readonly notMeasured: string | null;
  readonly evidence?: EvidenceMesh;
}

export interface BodyComparison extends Omit<MeshComparison, "regions" | "rest" | "between" | "betweenIn" | "undecided"> {
  /** Largest first, `maxRegions` at most. */
  readonly regions: readonly ComparedRegion[];
  /** How many more there are, by side. */
  readonly unlisted: Readonly<Record<Side, number>>;
  /** The tolerance used: the one asked for, or more when the meshes are too coarse for it (mm). */
  readonly tolerance: number;
  /** About how closely the meshes follow the surfaces (mm); 0 for two mesh bodies, which are compared as they are. */
  readonly chord: number;
  readonly triangles: readonly [number, number];
  /** What makes the comparison less certain; `a` and `b` stand for the bodies as `{a}` and `{b}`. */
  readonly warnings: readonly string[];
}

/** Triangles the meshes of the bodies that are not mesh bodies are refined up to, together: about 2 s of meshing and 2 s of sampling. */
export const TRIANGLE_BUDGET = 120_000;
/** Triangles compared at most, of both bodies: more take over ten seconds and are refused. */
export const MAX_COMPARED_TRIANGLES = 1_000_000;
/** Faces of the two bodies together up to which the exact cuts are made. Two plates of 106 faces each took 1 to 3 s a cut
 *  and two of 406 took 20 s, whatever the size of the difference. */
export const MAX_CUT_FACES = 300;
/** Triangles on the two bodies' free-form faces up to which the exact cuts are made, meshed at a chord of 1/500 of their
 *  size. A pair of worm screws (4,100) took 9 s a cut, a pair of torsion springs (26,800) more than a minute. */
export const MAX_CUT_FREEFORM = 2_500;
/** How far a region's volume on the cut and on the meshes may be apart (a share of it) before the cut is not believed;
 *  the meshes' error over its surface is allowed on top, and for a larger cut the material where the surfaces agree. */
const CUT_AGREEMENT = 0.1;
/** The same for the volume both cuts leave, as a share of the larger body's: both are measured exactly. */
const COMMON_AGREEMENT = 1e-5;

/** How far a sampled volume may be off, as a share of it, before the volumes are said not to add up. */
const SAMPLED_WITHIN = 0.05;

/** OCCT's names of the surfaces that are round both ways. */
const ROUND = new Set(["SPHERE", "TORUS"]);

const diagonal = (b: Box) => Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
const plus = (p: Vec3, q: Vec3): Vec3 => [p[0] + q[0], p[1] + q[1], p[2] + q[2]];
const trianglesOf = (t: { readonly indices: ArrayLike<number> }) => t.indices.length / 3;

/** Whether a face is flat, straight one way (a cylinder or cone), round both ways (a sphere or torus) or free-form, in
 *  face order; none for a mesh. */
type FaceKind = "flat" | "straight" | "round" | "free";
function faceKinds(kernel: CompareKernel, body: Body): FaceKind[] {
  if (isMeshBody(body)) return [];
  return kernel.take({ op: "faceSurfaces", body }).map((s) => (s.kind === "plane" ? "flat" : s.kind === "cylinder" || s.type === "CONE" ? "straight" : ROUND.has(s.type) ? "round" : "free"));
}

/** The furthest OCCT's meshes are taken to leave a surface, in chords: a sphere's was measured at 2.1 whatever the chord. */
const MOST_CHORDS = 2.5;

/** A body's triangles as they are compared: a display tessellation's, or a mesh body's own (without normals or edges). */
interface BodyMesh extends CompareMesh {
  readonly normals: ArrayLike<number>;
  readonly edges: DisplayTessellation["edges"];
}

/** A mesh body's triangles, by the faces its display tessellation has, with the corners `moved`, a copy of it, holds: the
 *  tessellation rounds them to single precision, which is more than a thin sheet's thickness where the bodies are far
 *  apart. The copy's own faces could differ: moving rounds a bend that is just the crease angle. */
function ownMesh({ mesh }: MeshBody, moved: MeshBody): BodyMesh {
  const indices = new Uint32Array(mesh.indices.length), faces: { start: number; count: number }[] = [];
  let end = 0;
  for (const triangles of meshFaces(mesh).triangles) {
    faces.push({ start: end, count: 3 * triangles.length });
    for (const t of triangles) for (let c = 0; c < 3; c++) indices[end++] = mesh.indices[3 * t + c]!;
  }
  return { positions: moved.mesh.positions, indices, faces, normals: [], edges: [] };
}

/** About how far a mesh made at `chord` is off its surfaces. OCCT keeps to the chord on a face that is straight one way,
 *  but not on others: there the normals at a triangle's corners tell how far the surface bulges over it (between two
 *  points, an eighth of their distance times how much the normal turns along it). */
function offSurfaces(t: BodyMesh, kinds: readonly FaceKind[], chord: number): number {
  let most = chord;
  const { positions: p, normals: n, indices } = t;
  const turn = (i: number, j: number) => (p[i]! - p[j]!) * (n[i]! - n[j]!) + (p[i + 1]! - p[j + 1]!) * (n[i + 1]! - n[j + 1]!) + (p[i + 2]! - p[j + 2]!) * (n[i + 2]! - n[j + 2]!);
  t.faces.forEach((f, k) => {
    if (kinds[k] !== "round" && kinds[k] !== "free") return;
    for (let i = f.start; i < f.start + f.count; i += 3) {
      const [a, b, c] = [3 * indices[i]!, 3 * indices[i + 1]!, 3 * indices[i + 2]!];
      const ab = turn(a, b), bc = turn(b, c), ca = turn(c, a);
      // Over a side's middle, or the triangle's.
      most = Math.max(most, Math.abs(ab) / 8, Math.abs(bc) / 8, Math.abs(ca) / 8, Math.abs(ab + bc + ca) / 18);
    }
  });
  // A normal can say too much: at a kink in a free-form face.
  return Math.min(most, MOST_CHORDS * chord);
}

interface Meshed {
  readonly meshes: readonly [BodyMesh, BodyMesh];
  readonly chord: number;
  /** About how far they are off the surfaces: more than the chord on faces curved both ways. */
  readonly off: number;
  /** Triangles on free-form faces at the first, coarse chord. */
  readonly freeform: number;
  /** Whether a face or an edge is curved: only there do the meshes leave the surfaces. */
  readonly curved: boolean;
}

/** How many of a mesh's faces have no triangles: a small one's absence does not show in the volume enclosed. */
const bareFaces = (m: BodyMesh) => m.faces.filter((f) => !f.count).length;

/** Both bodies meshed at one chord: at `want` when the triangles stay in the budget, else as closely as they do; closer
 *  still where the meshes would be off the surfaces by more than twice that. `given`: a mesh body's triangles, which are
 *  what they are, whatever the chord. */
function meshBoth(kernel: CompareKernel, bodies: readonly [Body, Body], given: readonly (BodyMesh | null)[], want: number, size: number): Meshed {
  const kinds = bodies.map((b) => faceKinds(kernel, b));
  // The kernel's meshes are held in single precision: no closer than they can tell apart.
  const target = Math.max(want, size * 1e-6);
  const mesh = (chord: number) => bodies.map((b, k) => given[k] ?? kernel.take({ op: "tessellate", body: b, purpose: "display", tolerance: chord })) as unknown as [BodyMesh, BodyMesh];
  const on = (meshes: readonly BodyMesh[], which: (kind: string) => boolean) => meshes.reduce((n, m, k) => n + m.faces.reduce((s, f, i) => s + (which(kinds[k]![i] ?? "flat") ? f.count / 3 : 0), 0), 0);
  // The first chord is the same whatever the tolerance: MAX_CUT_FREEFORM counts on it.
  let chord = size / 500;
  let meshes = mesh(chord);
  const freeform = on(meshes, (k) => k === "free");
  while (chord > target) {
    // A face curved both ways needs as many times more triangles as the chord gets shorter; any other face fewer.
    const curved = on(meshes, (k) => k !== "flat"), own = meshes.reduce((n, m, k) => n + (given[k] ? 0 : trianglesOf(m)), 0);
    const most = Math.min(TRIANGLE_BUDGET, MAX_COMPARED_TRIANGLES - (trianglesOf(meshes[0]) + trianglesOf(meshes[1]) - own));
    const room = curved > 0 ? (most - (own - curved)) / curved : Infinity;
    const by = Math.min(4, room, chord / target);
    // Not worth meshing again for less, unless it reaches the chord asked for.
    if (by < 1.25 && by < chord / target) break;
    chord = chord / by <= target * 1.001 ? target : chord / by;
    meshes = mesh(chord);
  }
  const offBy = () => Math.max(...meshes.map((m, k) => (given[k] ? 0 : offSurfaces(m, kinds[k]!, chord))));
  let off = offBy();
  if (off > 2 * target && chord <= target) {
    const own = meshes.reduce((n, m, k) => n + (given[k] ? 0 : trianglesOf(m)), 0), by = (1.05 * off) / (2 * target);
    if (by * own <= Math.min(TRIANGLE_BUDGET, MAX_COMPARED_TRIANGLES - (trianglesOf(meshes[0]) + trianglesOf(meshes[1]) - own))) {
      chord /= by;
      meshes = mesh(chord);
      off = offBy();
    }
  }
  // A flat face can have a curved outline, in a body without the wall that would follow it.
  const bent = meshes.some((m, k) => !given[k] && m.edges.some((e) => e.count > 2));
  return { meshes, chord, off, freeform, curved: bent || on(meshes, (k) => k !== "flat") > 0 };
}

/** One solid of a cut, or several taken together. */
interface Piece {
  readonly volume: number;
  readonly center: Vec3;
  readonly bbox: Box;
  /** Each solid's own box. */
  readonly boxes: readonly Box[];
  readonly bodies: readonly Body[];
}

function together(p: Piece, q: Piece): Piece {
  const volume = p.volume + q.volume;
  return { volume, center: p.center.map((x, k) => (x * p.volume + q.center[k]! * q.volume) / volume) as unknown as Vec3, bbox: joinedBox(p.bbox, q.bbox), boxes: [...p.boxes, ...q.boxes], bodies: [...p.bodies, ...q.bodies] };
}

/** The solids of `from` − `tool`, measured. A KernelFailure when the cut fails or one of them has no volume. */
function cutPieces(kernel: CompareKernel, from: Body, tool: Body): Piece[] {
  const made = kernel.take({ op: "boolean", operation: "cut", target: { body: from, faceRoles: [] }, tools: [{ body: tool, faceRoles: [] }] });
  if (!made.body) return [];
  return kernel.take({ op: "lumps", body: made.body }).map((body) => {
    const m = kernel.take({ op: "measure", body });
    if (m.volume_mm3 === null || !m.center_of_mass || !(m.volume_mm3 >= 0)) throw new KernelFailure("boolean", "a piece of the result encloses no volume", "a cut");
    return { volume: m.volume_mm3, center: m.center_of_mass, bbox: m.bbox, boxes: [m.bbox], bodies: [body] };
  }).filter((p) => p.volume > 0);
}

/** How far a place is from a piece's surface. */
type FarFrom = (p: Piece) => (x: number, y: number, z: number) => number;

/** Measures it on the pieces' own meshes, each made once. Throws a KernelFailure when the kernel cannot mesh one, or when
 *  the searches take too much work: then the pieces' boxes have to tell them apart. */
function farFrom(kernel: CompareKernel): FarFrom {
  const trees = new Map<Body, TriangleTree>(), search = { left: MAX_SEARCH_WORK / 5 };
  return (p) => {
    const own = p.bodies.map((body, k) => {
      let t = trees.get(body);
      if (!t) trees.set(body, (t = treeOf(kernel.take({ op: "tessellate", body, purpose: "display", tolerance: Math.max(diagonal(p.boxes[k]!) * 2e-3, 1e-3) }), search)));
      return t;
    });
    return (x, y, z) => own.reduce((d, t) => Math.min(d, t.nearest(x, y, z)), Infinity);
  };
}

/** What `of` answers, or `otherwise` when the kernel cannot tell. */
function orElse<T>(of: () => T, otherwise: () => T): T {
  try {
    return of();
  } catch (e) {
    if (!(e instanceof KernelFailure)) throw e;
    return otherwise();
  }
}

/** Whether the volume the meshes gave a region cannot check a cut's: there is none, or it may be far off. */
const unsure = (r: MeshRegion) => r.volume === null || r.sparse;

/** By how much the volume found along the lines that met a region may be off, as a factor: less, the more there were. */
const lineFactor = (r: MeshRegion) => 1 + 5 / Math.sqrt(Math.max(1, r.hits - r.lines.skipped));

/** The most material such a region can have, by the volume found along its lines. Where none met any, the material fills
 *  no more of the box than a few of the lines stand for; those left out at a gap in a mesh may each have been in material
 *  all the way through the box. And it is never more than the surface sampled there leaves room for: a layer holds half
 *  its two sides' area times their distance. */
function most(r: MeshRegion, tolerance: number): number {
  const room = 2 * r.sampled * (r.maxDeviation + tolerance);
  const box = [0, 1, 2].reduce((v, k) => v * (r.bbox.max[k]! - r.bbox.min[k]!), 1);
  const { count, skipped } = r.lines;
  const met = count ? (r.volume === null ? (20 * box) / count : r.volume * lineFactor(r)) + (1.5 * box * skipped) / count : Infinity;
  return Math.min(room, met + tolerance * r.sampled);
}

/** Whether a piece can be the material of such a region at all: no larger than that nor much smaller than what was found,
 *  and not reaching far beyond it. The meshes are `off` the surfaces. */
function fits(p: Piece, r: MeshRegion, pad: number, tolerance: number, off: number): boolean {
  const b = inflated(r.bbox, pad);
  const least = (r.volume ?? 0) / lineFactor(r) - off * r.sampled;
  return p.volume >= least && p.volume <= most(r, tolerance) && p.bbox.min.every((v, k) => v >= b.min[k]!) && p.bbox.max.every((v, k) => v <= b.max[k]!);
}

/** How much of `piece` lies by `region`: the volume their boxes, each grown by `pad`, share (0 when they do not meet). */
function shared(piece: Box, region: Box, pad: number): number {
  const [p, r] = [inflated(piece, pad), inflated(region, pad)];
  return [0, 1, 2].reduce((v, k) => v * Math.max(0, Math.min(p.max[k]!, r.max[k]!) - Math.max(p.min[k]!, r.min[k]!)), 1);
}

/** The surface of several regions together. */
function surfaceOf(regions: readonly RegionSurface[]): RegionSurface {
  const bySurface = [...regions].sort((p, q) => q.sampled - p.sampled);
  const faces = (of: "facesA" | "facesB") => [...new Set(bySurface.flatMap((r) => r[of]))];
  const furthest = regions.reduce((m, r) => (r.maxDeviation > m.maxDeviation ? r : m));
  const area = (of: "areaA" | "areaB" | "sampled") => regions.reduce((s, r) => s + r[of], 0);
  return { areaA: area("areaA"), areaB: area("areaB"), sampled: area("sampled"), maxDeviation: furthest.maxDeviation, at: furthest.at, facesA: faces("facesA"), facesB: faces("facesB") };
}

/** Several regions of one side as one, named by the first. */
function asOne(regions: readonly MeshRegion[]): MeshRegion {
  const sum = (of: (r: MeshRegion) => number) => regions.reduce((s, r) => s + of(r), 0);
  const known = sum((r) => r.volume ?? 0);
  return {
    ...regions[0]!,
    ...(known > 0 ? { center: [0, 1, 2].map((k) => sum((r) => (r.volume ?? 0) * r.center[k]!) / known) as unknown as Vec3 } : {}),
    ...surfaceOf(regions),
    volume: regions.every((r) => r.volume === null) ? null : sum((r) => r.volume ?? 0),
    sparse: regions.some((r) => r.sparse),
    hits: sum((r) => r.hits),
    bbox: regions.map((r) => r.bbox).reduce(joinedBox),
  };
}

interface Cuts {
  /** The comparison's regions, those one piece of a cut covers taken together. */
  readonly regions: readonly MeshRegion[];
  /** By region: what the cut on its side has there; absent where the volume from the meshes stands. */
  readonly pieces: ReadonlyMap<MeshRegion, Piece>;
  readonly warnings: string[];
}

/** The regions' exact measures, from the cut on each side that has one. */
function exactCuts(kernel: CompareKernel, [a, b]: readonly [Body, Body], [ma, mb]: readonly [Measures, Measures], c: MeshComparison, tolerance: number, off: number, far: FarFrom): Cuts {
  const warnings: string[] = [], pieces = new Map<MeshRegion, Piece>();
  let all: readonly MeshRegion[] = [...c.regions, ...c.rest];
  const cuts = new Map<Side, Piece[] | string>();
  const cut = (side: Side): Piece[] | string => {
    let r = cuts.get(side);
    if (r === undefined) {
      try {
        r = side === "only_in_a" ? cutPieces(kernel, a, b) : cutPieces(kernel, b, a);
      } catch (e) {
        if (!(e instanceof KernelFailure)) throw e;
        r = e.detail;
      }
      cuts.set(side, r);
    }
    return r;
  };
  const NAMES = { only_in_a: "{a} − {b}", only_in_b: "{b} − {a}" } as const;
  const sides = (["only_in_a", "only_in_b"] as const).filter((s) => all.some((r) => r.side === s));
  for (const side of sides) {
    const r = cut(side);
    if (typeof r === "string") warnings.push(`the cut ${NAMES[side]} could not be made (${r}): its regions' volumes are estimated by sampling`);
  }
  if (sides.length === 2 && warnings.length === 1) warnings.push("without that cut, the volumes of the other could only be checked against sampling, to about 10 %");
  const total = (r: Piece[]) => r.reduce((v, p) => v + p.volume, 0);
  // What a loses to b and b to a leaves the same material of each. A side without a region has nothing to cut, or
  // nothing thicker than the tolerance: that cut is made only when the volumes do not add up without it.
  const slack = COMMON_AGREEMENT * Math.max(ma.volume_mm3!, mb.volume_mm3!);
  const apart = (x: number, y: number) => Math.abs(ma.volume_mm3! - x - (mb.volume_mm3! - y)) > slack;
  if (sides.some((s) => typeof cuts.get(s) !== "string")) {
    const known = (s: Side) => (sides.includes(s) ? cuts.get(s)! : []);
    let [x, y] = [known("only_in_a"), known("only_in_b")];
    if (typeof x !== "string" && typeof y !== "string" && apart(total(x), total(y))) {
      [x, y] = [cut("only_in_a"), cut("only_in_b")];
      if (typeof x === "string" || typeof y === "string") {
        warnings.push(`the cut ${NAMES[sides[0]!]} does not fit the bodies' volumes, and the other cut, which would tell why, could not be made: the regions' volumes are estimated by sampling`);
        return { regions: all, pieces, warnings };
      }
    }
    if (typeof x !== "string" && typeof y !== "string" && apart(total(x), total(y))) {
      warnings.push(`the cuts {a} − {b} (${total(x).toFixed(3)} mm³) and {b} − {a} (${total(y).toFixed(3)} mm³) do not fit the bodies' volumes, so the kernel got one of them wrong: the regions' volumes are estimated by sampling`);
      return { regions: all, pieces, warnings };
    }
  }
  for (const side of sides) {
    const r = cuts.get(side)!;
    if (typeof r === "string") continue;
    let regions = all.filter((x) => x.side === side);
    // A piece can go on past what sampling found of it, where it is no thicker than the tolerance. It can't have less.
    const agree = (p: Piece, x: MeshRegion) => {
      const area = x.sampled, more = p.volume - (x.volume ?? 0), meshes = CUT_AGREEMENT * (x.volume ?? 0) + off * area;
      if (Math.abs(more) <= meshes) return true;
      return more > 0 && more <= meshes + Math.min(c.between, tolerance * area) && more <= meshes + c.betweenIn(p.boxes, tolerance);
    };
    // Grown, so that a region found as a flat patch of surface still holds the piece on it.
    const pad = Math.max(c.spacing, tolerance);
    // How much of a region each piece at it has, where there are several: a large thin piece's box can hold regions it has
    // nothing of.
    const has = new Map<MeshRegion, ReadonlyMap<Piece, number>>();
    orElse(() => {
      for (const x of regions) {
        const at = r.filter((p) => shared(p.bbox, x.bbox, pad) > 0);
        const areas = at.length > 1 ? x.nearestTo(at.map(far)) : at.map(() => 1), sum = areas.reduce((n, v) => n + v, 0);
        has.set(x, new Map(at.map((p, k) => [p, areas[k]! / sum])));
      }
    }, () => has.clear());
    const largest = <T>(all: readonly T[], of: (t: T) => number) => all.map((t) => [t, of(t)] as const).reduce((m, y) => (y[1] > m[1] ? y : m));
    const holderOf = new Map<Piece, MeshRegion>();
    for (const p of r) {
      const bySurface = largest(regions, (x) => (has.get(x)?.get(p) ?? 0) * x.sampled);
      const [best, by] = bySurface[1] > 0 ? bySurface : largest(regions, (x) => shared(p.bbox, x.bbox, pad));
      if (!(by > 0)) continue;
      pieces.set(best, pieces.has(best) ? together(pieces.get(best)!, p) : p);
      holderOf.set(p, best);
    }
    // A region without a piece may be part of the material of one that has it: then the piece has the volume of both.
    const parts = new Map<MeshRegion, MeshRegion[]>();
    const holders = regions.filter((x) => pieces.has(x));
    const known = (["only_in_a", "only_in_b"] as const).every((s) => typeof cuts.get(s) !== "string");
    for (const x of regions) {
      // One that sampling found no sure volume for is part of a piece only when both cuts are known and add up.
      if (pieces.has(x) || !holders.length || (unsure(x) && !known)) continue;
      const bySurface = largest(holders, (h) => [...(has.get(x) ?? [])].reduce((n, [p, share]) => n + (holderOf.get(p) === h ? share : 0), 0));
      const [holder, by] = bySurface[1] > 0 ? bySurface : largest(holders, (h) => Math.max(...pieces.get(h)!.boxes.map((b) => shared(b, x.bbox, pad))));
      if (by > 0) parts.set(holder, [...(parts.get(holder) ?? []), x]);
    }
    /** Takes `rest` into `holder`, with the piece `p` of them all, when it has their volume. */
    const merge = (holder: MeshRegion, rest: readonly MeshRegion[], p: Piece) => {
      const one = asOne([holder, ...rest]);
      if (!agree(p, one)) return;
      for (const x of [holder, ...rest]) pieces.delete(x);
      pieces.set(one, p);
      all = all.flatMap((x) => (x === holder ? [one] : rest.includes(x) ? [] : [x]));
      regions = all.filter((x) => x.side === side);
    };
    for (const [holder, rest] of parts) merge(holder, rest, pieces.get(holder)!);
    // And one whose own piece has too little, or not all of its places, may have the rest of its material in another's.
    const holds = (p: Piece, x: MeshRegion) => {
      const b = inflated(p.bbox, pad + x.lines.spacing);
      return x.bbox.min.every((v, k) => v >= b.min[k]!) && x.bbox.max.every((v, k) => v <= b.max[k]!);
    };
    for (const x of known ? [...regions] : []) {
      const p = pieces.get(x);
      if (!p || unsure(x) || (agree(p, x) && holds(p, x))) continue;
      const [holder, by] = regions.map((h) => [h, h === x || !pieces.has(h) ? 0 : Math.max(...pieces.get(h)!.boxes.map((b) => shared(b, x.bbox, pad)))] as const).reduce((m, y) => (y[1] > m[1] ? y : m));
      if (by > 0) merge(holder, [x], together(pieces.get(holder)!, p));
    }
    let doubted = 0;
    for (const x of regions) {
      const p = pieces.get(x);
      // Nothing sampled to check a piece against: it stands only when both cuts are known and add up, and it can be there.
      if (unsure(x) && typeof cuts.get(side === "only_in_a" ? "only_in_b" : "only_in_a") === "string") pieces.delete(x);
      if (unsure(x) ? !pieces.has(x) || (fits(p!, x, 2 * pad, tolerance, off) && holds(p!, x)) : p && agree(p, x) && holds(p, x)) continue;
      pieces.delete(x);
      // The rest is measured too roughly to say so.
      if (!c.rest.includes(x)) doubted++;
    }
    if (doubted) warnings.push(`the cut ${NAMES[side]} does not have the volume the surfaces enclose at ${doubted} of its ${regions.length} region${regions.length === 1 ? "" : "s"}: ${doubted === 1 ? "that region's volume is" : "those regions' volumes are"} estimated by sampling`);
  }
  return { regions: all, pieces, warnings };
}

/** Why the exact cuts are left out; null when they are made. */
function cutsLeftOut(bodies: readonly [Body, Body], m: readonly [Measures, Measures], freeform: number): string | null {
  if (bodies.some(isMeshBody)) return "a mesh body cannot be cut";
  const faces = m[0].faces + m[1].faces;
  if (faces > MAX_CUT_FACES) return `the bodies have ${faces} faces together, more than the ${MAX_CUT_FACES} an exact cut is made of in reasonable time`;
  if (freeform > MAX_CUT_FREEFORM) return "the bodies' free-form faces are too detailed for an exact cut in reasonable time";
  return null;
}

const MESH_CHORD = 0;

/** Compares `a` and `b` where they stand. A KernelFailure when a body cannot be measured or meshed, or has too many
 *  triangles. */
export function compareBodies(kernel: CompareKernel, a: Body, b: Body, o: CompareBodiesOptions): BodyComparison {
  const tooMany = (n: number, of: string) => new KernelFailure("compare", `the ${of} ${n} triangles together, more than the ${MAX_COMPARED_TRIANGLES} a comparison takes`, "two bodies");
  // A mesh body's triangles are known before anything is made of them.
  const held = [a, b].reduce((n, x) => n + (isMeshBody(x) ? triangleCount(x.mesh) : 0), 0);
  if (held > MAX_COMPARED_TRIANGLES) throw tooMany(held, "bodies' meshes have");
  const measures = [kernel.take({ op: "measure", body: a }), kernel.take({ op: "measure", body: b })] as const;
  const all = joinedBox(measures[0].bbox, measures[1].bbox);
  // Compared about the middle of both, moved there by whole millimetres: the kernel's meshes are held in single precision,
  // too coarse far from the origin. Copies, so that the meshes the app draws stay as they are and the answer does not depend on how
  // a body was meshed before.
  const origin = all.min.map((x, k) => Math.round((x + all.max[k]!) / 2)) as unknown as Vec3;
  const near = [1, 0, 0, -origin[0], 0, 1, 0, -origin[1], 0, 0, 1, -origin[2]];
  const bodies = [kernel.take({ op: "transform", body: a, matrix: near }), kernel.take({ op: "transform", body: b, matrix: near })] as const;
  const own = [a, b].map((x, k) => (isMeshBody(x) ? ownMesh(x, bodies[k] as MeshBody) : null));
  let meshed = meshBoth(kernel, bodies, own, o.tolerance / 4, diagonal(all));
  const given = bodies.every(isMeshBody), freeform = meshed.freeform;
  let off = given ? MESH_CHORD : meshed.off;
  const count = ({ meshes }: Meshed) => [trianglesOf(meshes[0]), trianglesOf(meshes[1])] as const;
  let triangles = count(meshed);
  if (triangles[0] + triangles[1] > MAX_COMPARED_TRIANGLES) throw tooMany(triangles[0] + triangles[1], "bodies have");
  // Nothing to compare is not agreement.
  if (triangles.includes(0)) throw new KernelFailure("compare", "one of them came out of meshing without triangles", "two bodies");
  const warnings: string[] = [];
  let tolerance = o.tolerance;
  // How far rounding alone can put one mesh from the same place of the other: the kernel's meshes are held in single
  // precision. Two mesh bodies are in double precision, where finding the nearest point of a triangle a thousand times as
  // long as it is wide loses the most.
  const rounding = diagonal(all) * 2 ** (given ? -33 : -23);
  const closest = Math.max(off, rounding);
  if (closest > tolerance / 2) {
    tolerance = 2 * closest;
    warnings.push(`the bodies are too large or too detailed to compare within ${o.tolerance} mm: their meshes follow the surfaces to ${closest.toPrecision(3)} mm, so only differences over ${tolerance.toPrecision(3)} mm are found`);
  }
  // A body whose surface does not enclose what it measures is open or has faces that failed. A thin plate's volume shows
  // the rounding of its corners too.
  // Taken about four corners of all that are in no one plane: a missing flat face shows about any point out of its own.
  const corners = [[0, 0, 0], [1, 1, 0], [1, 0, 1], [0, 1, 1]].map((c) => c.map((x, k) => (x ? all.max : all.min)[k]! - origin[k]!) as unknown as Vec3);
  const wrongVolume = (m: Meshed) => measures.map(({ volume_mm3: v, area_mm2: area }, k) => {
    if (v === null) return null;
    const worst = corners.map((p) => enclosedVolume(m.meshes[k]!, p)).reduce((p, q) => (Math.abs(q - v) > Math.abs(p - v) ? q : p));
    return Math.abs(worst - v) > ((given ? MESH_CHORD : m.off) + rounding) * area + 1e-6 * v ? worst : null;
  });
  const wrong = wrongVolume(meshed);
  measures.forEach(({ volume_mm3: v }, k) => {
    const enclosed = wrong[k];
    if (v === null || enclosed === null || enclosed === undefined) return;
    warnings.push(`{${"ab"[k]}}: its surface encloses ${enclosed.toFixed(3)} mm³ but the body measures ${v.toFixed(3)} mm³: it is open or has faces that failed, so its measures and the regions near the gap are unreliable`);
  });
  const bare = (m: Meshed) => m.meshes.map(bareFaces), missed = bare(meshed);
  missed.forEach((n, k) => {
    if (n) warnings.push(`{${"ab"[k]}}: the kernel could not mesh ${n} of its ${meshed.meshes[k]!.faces.length} faces, so what differs there is not found`);
  });
  const closed = measures.map((m) => m.closed);
  const compared = () => compareMeshes(...meshed.meshes, { tolerance, spacing: o.spacing, maxPoints: o.maxPoints, maxRegions: o.maxRegions, measure: o.measure, closed: [closed[0]!, closed[1]!], chord: error() });
  // Whether the meshes' error decides if surfaces are within the tolerance. Triangles cut a curve's corners, and their
  // own are rounded.
  const error = () => (meshed.curved ? off : 0) + rounding;
  const undecided = (x: MeshComparison) => x.undecided || [...x.regions, ...x.rest].some((r) => r.maxDeviation > tolerance && r.maxDeviation <= tolerance + error());
  let c = compared();
  if (undecided(c)) {
    // A closer mesh has at least 1.4 times the triangles for half the chord: none is made that cannot stay in the budget.
    const closer = meshed.curved && 1.4 * triangles.reduce((n, x, k) => n + (isMeshBody(bodies[k]!) ? 0 : x), 0) < TRIANGLE_BUDGET ? orElse<Meshed | null>(() => meshBoth(kernel, bodies, own, tolerance / 32, diagonal(all)), () => null) : null;
    // It is of no use when it has too many triangles, or when it lost a face the first one has.
    const total = (m: Meshed) => count(m)[0] + count(m)[1];
    if (closer && closer.chord < meshed.chord / 2 && total(closer) <= MAX_COMPARED_TRIANGLES && !count(closer).includes(0) && !bare(closer).some((n, k) => n > missed[k]!) && !wrongVolume(closer).some((x, k) => x !== null && wrong[k] === null)) {
      const first = [meshed, off, triangles] as const;
      [meshed, off, triangles] = [closer, closer.off, count(closer)];
      try {
        c = compared();
      } catch (e) {
        // Too much work: the first comparison stands.
        if (!(e instanceof KernelFailure)) throw e;
        [meshed, off, triangles] = first;
      }
    }
    if (undecided(c)) warnings.push(`some surfaces are apart by so nearly the tolerance (${Number(tolerance.toPrecision(3))} mm) that the comparison cannot tell whether they agree: the meshes are about ${error().toPrecision(2)} mm off the surfaces`);
  }
  if (c.coarseAtLowWalls !== null) warnings.push(`beside some very low walls samples could only be taken every ${c.coarseAtLowWalls.toPrecision(3)} mm: a narrower hole through a sheet hardly thicker than the tolerance can go unseen there (give more \`max_points\`)`);
  const far = farFrom(kernel);
  let cuts: Cuts = { regions: [...c.regions, ...c.rest], pieces: new Map(), warnings: [] };
  let notMeasured: string | null = null;
  if (c.regions.length && !o.measure) notMeasured = "not asked (measure_regions: false): the regions' volumes are not measured";
  else if (c.regions.length && !closed.every(Boolean)) {
    notMeasured = "a body encloses no volume, so the regions' volumes are not measured";
    warnings.push(notMeasured);
  } else if (c.regions.length) {
    const why = cutsLeftOut(bodies, measures, freeform);
    if (why) warnings.push(`${why}: the regions' volumes are estimated by sampling`);
    else cuts = exactCuts(kernel, bodies, measures, c, tolerance, error(), far);
    warnings.push(...cuts.warnings);
  } else if (closed[0] !== closed[1]) warnings.push(closed[0] ? "{b} encloses no volume and {a} does" : "{a} encloses no volume and {b} does");
  const enclosed = meshed.meshes.map((m) => enclosedVolume(m));
  // No place is outside the bodies, but a sampled region's box reaches half a line's spacing past its material, and far
  // from the origin a mesh's single precision past the body.
  const back = (p: Vec3) => plus(p, origin).map((v, k) => Math.min(all.max[k]!, Math.max(all.min[k]!, v))) as unknown as Vec3;
  const boxBack = (x: Box): Box => ({ min: back(x.min), max: back(x.max) });
  const deviation = (d: MeshDeviation): MeshDeviation => ({ ...d, at: back(d.at) });
  // Largest first, by the volumes as they are given.
  const volumeOf = (r: MeshRegion) => cuts.pieces.get(r)?.volume ?? (notMeasured === null ? r.volume : null) ?? -1;
  const ordered = [...cuts.regions].sort((p, q) => volumeOf(q) - volumeOf(p)), left = ordered.slice(o.maxRegions);
  const pieces = new Map((["only_in_a", "only_in_b"] as const).map((side) => [side, [...cuts.pieces].filter(([r]) => r.side === side).map(([, p]) => p)]));
  // An exact place's own surface: what lies in the piece's boxes, and nearer to it than to any other piece that reaches in.
  const surfaceAt = (among: MeshRegion["among"], p: Piece, side: Side) => {
    const pad = tolerance / 100 + error(), others = pieces.get(side)!.filter((q) => q !== p && p.boxes.some((b) => q.boxes.some((c) => shared(b, c, pad) > 0)));
    if (!others.length) return among(p.boxes, pad);
    return orElse(() => {
      const own = far(p), rest = others.map(far);
      return among(p.boxes, pad, (...at) => {
        const d = own(...at);
        return rest.every((q) => d <= q(...at));
      });
    }, () => among(p.boxes, pad));
  };
  const regions = ordered.slice(0, o.maxRegions).map(({ among, nearestTo: _, rough: __, sampled: ___, ...r }, k): ComparedRegion => {
    const p = cuts.pieces.get(ordered[k]!);
    // An exact place says nothing of a neighbour's surface that sampling put in the same region.
    const s = (p && surfaceAt(among, p, r.side)) || r;
    const at = { ...r, ...s, at: back(s.at) };
    if (p) {
      const mesh = o.evidence ? evidenceOf(kernel, p, origin) : null;
      return { ...at, volume: p.volume, center: back(p.center), bbox: boxBack(p.bbox), measuredBy: "boolean", notMeasured: null, ...(mesh ? { evidence: mesh } : {}) };
    }
    if (notMeasured === null && r.volume !== null) return { ...at, center: back(r.center), bbox: boxBack(r.bbox), measuredBy: "sampled", notMeasured: null };
    return { ...at, volume: null, center: null, bbox: boxBack(r.bbox), measuredBy: "not measured", notMeasured: notMeasured ?? (r.lines.count ? "sampling found no volume here, and no cut that could be checked measured it" : "the regions have too much surface to sample them all, and no cut that could be checked measured this one") };
  });
  const few = ordered.slice(0, o.maxRegions).filter((r, k) => r.sparse && regions[k]!.measuredBy === "sampled").length;
  if (few) warnings.push(`${few === 1 ? "one region is" : `${few} regions are`} so thin that ${few === 1 ? "its volume" : "their volumes"}, sampled along lines few of which met ${few === 1 ? "it" : "them"} or which did not agree, may be far off`);
  const roughly = ordered.slice(0, o.maxRegions).filter((r, k) => r.rough && !r.sparse && regions[k]!.measuredBy === "sampled").length;
  if (roughly) warnings.push(`there was too much to measure: the volume${roughly === 1 ? " of one region comes" : `s of ${roughly} regions come`} from a few lines only, or could not be checked along others, and may be off by about ${Math.round(100 * (ROUGH_WITHIN - 1))} %`);
  const rounded = ordered.slice(0, o.maxRegions).filter((r, k) => regions[k]!.measuredBy === "sampled" && rounding * r.sampled > CUT_AGREEMENT * r.volume!).length;
  if (rounded) warnings.push(`${rounded === 1 ? "one region is" : `${rounded} regions are`} so thin, in bodies that reach so far, that rounding the meshes' corners (to ${rounding.toPrecision(2)} mm) shows: ${rounded === 1 ? "that volume" : "those volumes"} may be far off`);
  if (notMeasured === null && c.regions.length) {
    const listed = Math.min(...ordered.slice(0, o.maxRegions).map(volumeOf));
    const unknown = left.filter((r) => volumeOf(r) < 0 || (!cuts.pieces.has(r) && ((r.sparse && most(r, tolerance) > listed) || (r.rough && volumeOf(r) * ROUGH_WITHIN > listed)))).length;
    if (unknown) warnings.push(`${unknown} of the ${left.length} places not listed ${unknown === 1 ? "has no sure volume, and" : "have no sure volume, and one"} may be larger than those listed: there were too many to measure, or sampling missed ${unknown === 1 ? "it" : "them"}`);
    // What the surfaces that agree have between them, beyond what the meshes' error alone could give.
    const besides = c.between - error() * Math.max(...[c.aToB, c.bToA].map((d) => d.area - d.beyondArea));
    const short = (["only_in_a", "only_in_b"] as const).some((side) => {
      const sampled = cuts.regions.filter((r) => r.side === side && !cuts.pieces.has(r));
      return sampled.length > 0 && besides > SAMPLED_WITHIN * sampled.reduce((v, r) => v + (r.volume ?? 0), 0);
    });
    if (short) warnings.push(`the sampled volumes count only the material near the places over the tolerance: elsewhere the surfaces agree, but may have up to ${Number(c.between.toPrecision(2))} mm³ between them that those volumes leave out`);
  }
  if (o.measure && closed.every(Boolean)) {
    const missing = unaccounted(cuts, enclosed, c.between, (r) => error() * r.sampled) - rounding * Math.max(...measures.map((m) => m.area_mm2));
    if (missing > 0) warnings.push(`the ${regions.length ? "regions do" : "surfaces agree, but that does"} not account for the difference between the bodies' volumes: ${Number(missing.toPrecision(3))} mm³ of it ${regions.length ? "are missing, so a region was missed or its volume is wrong" : "are missing, so something narrower than the samples stand apart was missed"}`);
  }
  const unlisted = (side: Side) => left.filter((r) => r.side === side).length;
  return { aToB: deviation(c.aToB), bToA: deviation(c.bToA), regions, unlisted: { only_in_a: unlisted("only_in_a"), only_in_b: unlisted("only_in_b") }, spacing: c.spacing, coarseAtLowWalls: c.coarseAtLowWalls, tolerance, chord: off, triangles, warnings };
}

/** How much of the difference between the volumes the meshes enclose the regions and the surfaces that agree leave open
 *  (mm³); 0 when a region has no volume to tell. `between` is the volume between surfaces that agree, `off` how far a
 *  region's volume on the cut may be from the meshes'. */
function unaccounted({ regions, pieces }: Cuts, [a, b]: readonly number[], between: number, off: (r: MeshRegion) => number): number {
  let gap = a! - b!, allowed = 2 * between + 1e-6 * Math.max(a!, b!);
  for (const r of regions) {
    const p = pieces.get(r), v = p?.volume ?? r.volume;
    if (v === null) return 0;
    gap -= r.side === "only_in_a" ? v : -v;
    allowed += p ? off(r) : SAMPLED_WITHIN * v;
  }
  return Math.abs(gap) - allowed;
}

/** The pieces' triangles for a view to draw, at a chord of 0.2 % of their size (at least 0.001 mm), as an overlap's;
 *  null when the kernel cannot mesh them. */
function evidenceOf(kernel: CompareKernel, p: Piece, origin: Vec3): EvidenceMesh | null {
  const positions: number[] = [], indices: number[] = [];
  try {
    for (const body of p.bodies) {
      const t = kernel.take({ op: "tessellate", body, purpose: "display", tolerance: Math.max(diagonal(p.bbox) * 2e-3, 1e-3) });
      const first = positions.length / 3;
      t.positions.forEach((v, k) => positions.push(Math.round((v + origin[k % 3]!) * 1e4) / 1e4));
      t.indices.forEach((v) => indices.push(v + first));
    }
  } catch (e) {
    if (e instanceof KernelFailure) return null;
    throw e;
  }
  return { positions, indices };
}

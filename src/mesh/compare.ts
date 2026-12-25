// Comparing two closed triangle meshes without a boolean of the two: how far each surface strays from the other, and the
// places where only one of them has material.
//
// Adapted from solidcraft crates/geom/src/compare.rs and the point-in-mesh test of crates/geom/src/mesh.rs (InsideIndex,
// ray_crosses) at b01cd9515700fedc2f2bc2051b472dc93859d65e, © the solidcraft authors, MIT OR Apache-2.0, taken under MIT;
// see NOTICE and ATTRIBUTION.md.
//
// Each surface is sampled: the corners of its triangles, and inside the larger ones the corners and centres of pieces at
// most `spacing` across. Every sample measures its distance to the other surface. Samples further away than the tolerance
// are the deviating surface: one outside the other mesh bounds material only its own mesh has, one inside it bounds
// material only the other mesh has. The deviating samples are clustered into regions, and each region's volume is
// integrated along parallel lines through its box: on each line, the stretches inside one mesh and outside the other.
// Nothing here intersects the two surfaces, so bodies that share almost every face compare as well as any others.
//
// Where NuoCAD differs:
// - One thread, so the caller's `maxPoints` is far lower than upstream's. A triangle both meshes hold is not measured (its
//   distance is 0) and costs none of them: the samples go where the bodies differ.
// - A region's lines stand on a lattice instead of a square grid. A grid's rows run along the walls of a box-shaped part,
//   so a wall moved by less than a row's spacing was missed whole or counted many times over; every strip of the lattice
//   holds its share of the lines, to within one.
// - Every listed volume is measured again along lines spread at random, and along more where the two do not agree: narrow
//   material can run along the lattice's rows too.
// - Where the other mesh has walls hardly higher than the tolerance, a mesh is sampled more finely (lowWalls): upstream
//   misses a hole narrower than `spacing` through a sheet that thin.
//   A hole through a sheet thinner than two tolerances is sure to be found when it strays a quarter over the tolerance.
// - Between two closed meshes a surface agrees with one that faces the other way only where no material thicker than the
//   tolerance lies between them. Upstream calls a cube identical to one that is hollow just under its surface.
// - A region few lines meet, such as a rim 0.01 mm wide round a large plate, is a layer between the two surfaces: its volume
//   is their area times how far apart they are, taken where that is along their normals and both give the same.
// - A piece whose centre agrees is sampled where the surface strays, not at its centre, when a few steps from there find
//   such a place: on the walls of a hole narrower than the tolerance through a thicker plate.
// - As upstream, deviating places of one side are one region where their boxes, along X, Y and Z, overlap: so no material is
//   counted twice, but two slots at 45° to the axes can be one region that would be two along them.
// - Which regions are listed, when there are more than `maxRegions`, goes by a rough volume of each. Upstream goes by area
//   times distance, which puts a tall pin before a flat boss of more volume.

import { KernelFailure, type Vec3 } from "../kernel/types.js";

/** A body's triangles, facing out, and the range of `indices` each of its faces occupies. */
export interface CompareMesh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly faces: readonly { readonly start: number; readonly count: number }[];
}

export interface CompareMeshOptions {
  /** Distances up to this are agreement (mm). */
  readonly tolerance: number;
  /** The largest size of the pieces a triangle is sampled in (mm); raised when a mesh would need more than `maxPoints`. */
  readonly spacing: number;
  /** Samples per mesh, about (a mesh with more triangles is still sampled at each one's centre and corners). */
  readonly maxPoints: number;
  /** Regions measured finely, largest first; the others are the comparison's `rest`. */
  readonly maxRegions: number;
  /** Whether to integrate the regions' volumes; without them the largest are those with the most surface times distance. */
  readonly measure: boolean;
  /** Whether each mesh is closed and faces out. Between two that are, material hidden between surfaces that agree is found
   *  too; one that is not encloses nothing, so nothing lies inside it. */
  readonly closed: readonly [boolean, boolean];
  /** How far the meshes may be from the surfaces they stand for (mm). */
  readonly chord: number;
  /** Nodes the searches may visit, when not MAX_SEARCH_WORK (tests). A KernelFailure when they are not enough. */
  readonly maxSearch?: number;
}

/** Which mesh has the material of a region. */
export type Side = "only_in_a" | "only_in_b";

export interface Box {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** How far one mesh's surface lies from the other's, over its samples. */
export interface MeshDeviation {
  /** The largest distance (mm) and the sample where it was found (the first one when none strays). */
  readonly max: number;
  readonly at: Vec3;
  /** The mean distance, weighted by the surface each sample stands for (mm). */
  readonly mean: number;
  /** The surface further than the tolerance from the other mesh, and all of it (mm²). */
  readonly beyondArea: number;
  readonly area: number;
  readonly points: number;
}

/** The lines a region's volume was integrated along: they run along `axis` (0 = X), the region box's shortest. */
export interface RegionLines {
  readonly axis: number;
  /** The mean distance between neighbouring lines (mm). */
  readonly spacing: number;
  readonly count: number;
  /** Lines left out because they entered a mesh more or less often than they left it (a gap in it). */
  readonly skipped: number;
}

/** What a region says about its deviating surface. */
export type RegionSurface = Pick<MeshRegion, "areaA" | "areaB" | "sampled" | "maxDeviation" | "at" | "facesA" | "facesB">;

/** A place where only one mesh has material. */
export interface MeshRegion {
  readonly side: Side;
  /** The volume integrated along `lines`, or of a layer few of them meet (mm³); null when that found none, would take too long or was not asked for. */
  readonly volume: number | null;
  /** That volume's centre and box; the deviating surface's when there is none. */
  readonly center: Vec3;
  readonly bbox: Box;
  /** The deviating surface of each mesh here (mm²). */
  readonly areaA: number;
  readonly areaB: number;
  /** The surface of both the samples here stand for (mm²): more than that where only a part of a piece deviates. What it can
   *  hide bounds the material here. */
  readonly sampled: number;
  /** The largest distance between the surfaces here (mm), and where. Within the tolerance where the material is hidden
   *  between surfaces that agree: one mesh is hollow just under the other's surface. */
  readonly maxDeviation: number;
  readonly at: Vec3;
  /** The faces the deviating surface lies on, the one with the most of it first. */
  readonly facesA: readonly number[];
  readonly facesB: readonly number[];
  /** The same of all the deviating surface of its side within one of `boxes`, each grown by `pad`, whichever region it was
   *  put in; null when none of it is. */
  readonly among: (boxes: readonly Box[], pad: number, on?: (x: number, y: number, z: number) => boolean) => RegionSurface | null;
  /** Which of several solids its surface lies on: by solid, the area of it that is nearest to that one, by how far each is
   *  from a place. Some of its samples tell, spread over all of them. */
  readonly nearestTo: (solids: readonly ((x: number, y: number, z: number) => number)[]) => number[];
  /** Whether its volume comes from a few lines only, or could not be checked along others: it may be up to ROUGH_WITHIN
   *  times that. */
  readonly rough: boolean;
  readonly lines: RegionLines;
  /** Whether so few lines met the material, or found so different volumes, that the volume may be far off. */
  readonly sparse: boolean;
  /** How many lines met it, or were left out at a gap. */
  readonly hits: number;
}

export interface MeshComparison {
  readonly aToB: MeshDeviation;
  readonly bToA: MeshDeviation;
  /** Largest first, by volume, then by deviation. */
  readonly regions: readonly MeshRegion[];
  /** The regions beyond `maxRegions`, with volumes to a few per cent. */
  readonly rest: readonly MeshRegion[];
  /** The sample spacing used (mm). */
  readonly spacing: number;
  /** The spacing at low walls (lowWalls) when `maxPoints` did not allow one that finds every hole there (mm); else null. */
  readonly coarseAtLowWalls: number | null;
  /** The volume between the surfaces that agree, about (mm³): their area times how far apart they are. */
  readonly between: number;
  /** The same, counting only the surfaces within `pad` of the boxes. */
  readonly betweenIn: (boxes: readonly Box[], pad: number) => number;
  /** Whether surfaces that agree are apart by the tolerance less `chord` or more, and not beside a region: every region's
   *  edge has such a place. */
  readonly undecided: boolean;
}

/** A mesh's triangles with finite corners, corner by corner (9 numbers each), with each one's face and corner indices. */
interface Triangles {
  readonly count: number;
  readonly xyz: Float64Array;
  readonly face: Uint32Array;
  readonly corner: Uint32Array;
  readonly corners: number;
}

function trianglesOf(mesh: CompareMesh): Triangles {
  const { positions: p, indices } = mesh;
  const total = Math.floor(indices.length / 3);
  const faceOf = new Uint32Array(total);
  mesh.faces.forEach((f, k) => faceOf.fill(k, f.start / 3, (f.start + f.count) / 3));
  const xyz = new Float64Array(9 * total), face = new Uint32Array(total), corner = new Uint32Array(3 * total);
  let count = 0;
  for (let t = 0; t < total; t++) {
    let finite = true;
    for (let c = 0; c < 3; c++) {
      const v = indices[3 * t + c]!;
      corner[3 * count + c] = v;
      for (let k = 0; k < 3; k++) {
        const x = p[3 * v + k];
        if (x === undefined || !Number.isFinite(x)) finite = false;
        else xyz[9 * count + 3 * c + k] = x;
      }
    }
    if (!finite) continue;
    face[count++] = faceOf[t]!;
  }
  return { count, xyz: xyz.subarray(0, 9 * count), face: face.subarray(0, count), corner: corner.subarray(0, 3 * count), corners: Math.floor(p.length / 3) };
}

/** Squared distance from (x, y, z) to the segment from `p` to `q` of `t`. */
function segmentDistance2(t: ArrayLike<number>, p: number, q: number, x: number, y: number, z: number): number {
  const ux = t[q]! - t[p]!, uy = t[q + 1]! - t[p + 1]!, uz = t[q + 2]! - t[p + 2]!, px = x - t[p]!, py = y - t[p + 1]!, pz = z - t[p + 2]!;
  const long = ux * ux + uy * uy + uz * uz, s = long > 0 ? Math.min(1, Math.max(0, (ux * px + uy * py + uz * pz) / long)) : 0;
  const dx = px - s * ux, dy = py - s * uy, dz = pz - s * uz;
  return dx * dx + dy * dy + dz * dz;
}

/** triangleDistance2 for a triangle whose sides at its first corner run almost along each other: where the point is over
 *  the triangle, its height, else its distance from the nearest side. Nothing here divides by a small difference of large
 *  products, as the shares of the corners do. */
function narrowDistance2(t: ArrayLike<number>, o: number, x: number, y: number, z: number): number {
  const ux = t[o + 3]! - t[o]!, uy = t[o + 4]! - t[o + 1]!, uz = t[o + 5]! - t[o + 2]!, vx = t[o + 6]! - t[o]!, vy = t[o + 7]! - t[o + 1]!, vz = t[o + 8]! - t[o + 2]!;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, n2 = nx * nx + ny * ny + nz * nz;
  // Whether the point is on the inner side of the side from corner `p` to corner `q`.
  const inner = (p: number, q: number) => {
    const ex = t[q]! - t[p]!, ey = t[q + 1]! - t[p + 1]!, ez = t[q + 2]! - t[p + 2]!, px = x - t[p]!, py = y - t[p + 1]!, pz = z - t[p + 2]!;
    return (ey * pz - ez * py) * nx + (ez * px - ex * pz) * ny + (ex * py - ey * px) * nz >= 0;
  };
  if (n2 > 0 && inner(o, o + 3) && inner(o + 3, o + 6) && inner(o + 6, o)) {
    const height = (x - t[o]!) * nx + (y - t[o + 1]!) * ny + (z - t[o + 2]!) * nz;
    return (height * height) / n2;
  }
  return Math.min(segmentDistance2(t, o, o + 3, x, y, z), segmentDistance2(t, o + 3, o + 6, x, y, z), segmentDistance2(t, o + 6, o, x, y, z));
}

/** Squared distance from (x, y, z) to the triangle at `o` of `t` (Ericson, Real-Time Collision Detection, 5.1.5). */
export function triangleDistance2(t: ArrayLike<number>, o: number, x: number, y: number, z: number): number {
  const ax = t[o]!, ay = t[o + 1]!, az = t[o + 2]!;
  const abx = t[o + 3]! - ax, aby = t[o + 4]! - ay, abz = t[o + 5]! - az;
  const acx = t[o + 6]! - ax, acy = t[o + 7]! - ay, acz = t[o + 8]! - az;
  const apx = x - ax, apy = y - ay, apz = z - az;
  // The nearest point is a + v·ab + w·ac.
  let v = 0, w = 0;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 > 0 || d2 > 0) {
    const bb = abx * abx + aby * aby + abz * abz, cc = acx * acx + acy * acy + acz * acz, bc = abx * acx + aby * acy + abz * acz;
    // Below a thousandth of a radian the corners' shares lose too many digits; with two corners in one place there are none.
    if (bb * cc - bc * bc <= 1e-6 * bb * cc) return narrowDistance2(t, o, x, y, z);
    const bpx = x - t[o + 3]!, bpy = y - t[o + 4]!, bpz = z - t[o + 5]!;
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    const cpx = x - t[o + 6]!, cpy = y - t[o + 7]!, cpz = z - t[o + 8]!;
    const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) v = 1;
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) v = d1 - d3 > 0 ? d1 / (d1 - d3) : 0;
    else if (d6 >= 0 && d5 <= d6) w = 1;
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) w = d2 - d6 > 0 ? d2 / (d2 - d6) : 0;
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const den = d4 - d3 + (d5 - d6);
      w = den > 0 ? (d4 - d3) / den : 0;
      v = 1 - w;
    } else {
      const den = va + vb + vc;
      if (Math.abs(den) >= 1e-300) (v = vb / den), (w = vc / den);
    }
  }
  const dx = apx - v * abx - w * acx, dy = apy - v * aby - w * acy, dz = apz - v * abz - w * acz;
  return dx * dx + dy * dy + dz * dz;
}

/** The unit normal of the triangle at `o` of `t`; zero for one without area. */
function normalAt(t: ArrayLike<number>, o: number): Vec3 {
  const ux = t[o + 3]! - t[o]!, uy = t[o + 4]! - t[o + 1]!, uz = t[o + 5]! - t[o + 2]!, vx = t[o + 6]! - t[o]!, vy = t[o + 7]! - t[o + 1]!, vz = t[o + 8]! - t[o + 2]!;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, n = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  return [nx / n, ny / n, nz / n];
}
/** A unit vector square to the unit vector `n`. */
function across([x, y, z]: Vec3): Vec3 {
  const [ux, uy, uz] = Math.abs(x) < 0.6 ? [0, z, -y] : [-z, 0, x], n = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
  return [ux / n, uy / n, uz / n];
}
const cosine = (p: Vec3, q: Vec3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
/** Two unit normals point against each other below this cosine: more than the two sides of a square edge do. */
const AGAINST = -0.5;
/** And alike over this one: less than the two sides of a square edge do. */
const ALIKE = 0.5;

/** Triangles in a leaf of the tree, at most: also of those that lie on each other, so that the nodes a search visits count
 *  the triangles it tests. */
const LEAF = 4;

/** The rays a point is tested along: inside when two of the three cross the mesh an odd number of times (upstream
 *  RAY_DIRS). None runs along an axis or a face of a box. */
const RAYS: readonly Vec3[] = [[0.5773, 0.5774, 0.5776], [-0.6123, 0.3141, 0.7254], [0.2718, -0.8414, 0.4673]];

/** Nodes of the triangles' trees the searches of one comparison may visit: what bounds its time where many surfaces lie
 *  one behind another, as each ray meets them all. */
export const MAX_SEARCH_WORK = 1e9;
const TOO_MUCH_WORK = "too many of their surfaces lie one behind another or on each other to compare them in reasonable time (give a larger `spacing` or fewer `max_points`)";

/** What is left of the nodes the searches of a comparison may visit. */
export interface SearchWork {
  left: number;
}

/** Takes `nodes` off what is left; refuses to go on when that was too little. */
function spend(work: SearchWork, nodes: number): void {
  if ((work.left -= nodes) < 0) throw new KernelFailure("compare", TOO_MUCH_WORK, "two bodies");
}

/** A bounding-volume hierarchy over a mesh's triangles: the nearest point of the surface, whether a point is inside, and
 *  the triangles a line can cross. */
export class TriangleTree {
  /** The triangles in tree order, 9 numbers each. */
  readonly xyz: Float64Array;
  readonly count: number;
  /** Each one's number in the mesh. */
  private readonly order: Uint32Array;
  /** Per node: its box (min, then max), and a leaf's range of triangles or an inner node's two children. */
  private readonly box: Float64Array;
  private readonly a: Int32Array;
  private readonly b: Int32Array;
  private readonly leaf: Uint8Array;
  /** No path from the root is longer than the nodes' depth, and each step leaves one sibling waiting. */
  private readonly stack = new Int32Array(256);
  /** What a box is grown by before a ray is tested against it, so rounding never loses a triangle. */
  private readonly pad: number;

  /** `search`: the nodes the searches of this tree, and of those that share it, may still visit. */
  constructor(xyz: Float64Array, readonly search: SearchWork = { left: Infinity }) {
    const n = (this.count = xyz.length / 9);
    const centre = new Float64Array(3 * n);
    let far = 0;
    for (let i = 0; i < xyz.length; i++) far = Math.max(far, Math.abs(xyz[i]!));
    this.pad = 1e-9 * (1 + far);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) centre[3 * i + k] = (xyz[9 * i + k]! + xyz[9 * i + 3 + k]! + xyz[9 * i + 6 + k]!) / 3;
    const order = (this.order = Uint32Array.from({ length: n }, (_, i) => i));
    const most = Math.max(1, 2 * n);
    const box = (this.box = new Float64Array(6 * most)), a = (this.a = new Int32Array(most)), b = (this.b = new Int32Array(most)), leaf = (this.leaf = new Uint8Array(most));
    let nodes = 1;
    const work: [number, number, number][] = [[0, 0, n]];
    while (work.length) {
      const [node, lo, hi] = work.pop()!;
      const cl = [Infinity, Infinity, Infinity], ch = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < 3; k++) (box[6 * node + k] = Infinity), (box[6 * node + 3 + k] = -Infinity);
      for (let q = lo; q < hi; q++) {
        const i = order[q]!;
        for (let k = 0; k < 3; k++) {
          for (let c = 0; c < 9; c += 3) {
            const x = xyz[9 * i + c + k]!;
            if (x < box[6 * node + k]!) box[6 * node + k] = x;
            if (x > box[6 * node + 3 + k]!) box[6 * node + 3 + k] = x;
          }
          const x = centre[3 * i + k]!;
          if (x < cl[k]!) cl[k] = x;
          if (x > ch[k]!) ch[k] = x;
        }
      }
      const size = ch.map((x, k) => x - cl[k]!);
      const axis = size[0]! >= size[1]! && size[0]! >= size[2]! ? 0 : size[1]! >= size[2]! ? 1 : 2;
      if (hi - lo <= LEAF) {
        (a[node] = lo), (b[node] = hi), (leaf[node] = 1);
        continue;
      }
      const mid = lo + ((hi - lo) >> 1);
      splitAt(order, centre, axis, lo, hi - 1, mid);
      (a[node] = nodes), (b[node] = nodes + 1);
      work.push([nodes, lo, mid], [nodes + 1, mid, hi]);
      nodes += 2;
    }
    this.xyz = new Float64Array(9 * n);
    for (let q = 0; q < n; q++) this.xyz.set(xyz.subarray(9 * order[q]!, 9 * order[q]! + 9), 9 * q);
  }

  private boxDistance2(node: number, x: number, y: number, z: number): number {
    const b = this.box, o = 6 * node;
    const dx = Math.max(b[o]! - x, x - b[o + 3]!, 0), dy = Math.max(b[o + 1]! - y, y - b[o + 4]!, 0), dz = Math.max(b[o + 2]! - z, z - b[o + 5]!, 0);
    return dx * dx + dy * dy + dz * dz;
  }

  /** The triangle (by its place in the tree) the last `nearest` found: where the next search starts, since samples that
   *  follow each other lie near each other. It changes how long a search takes, never its distance. */
  private last = 0;

  /** The distance from a point to the nearest point of the surface (Infinity for an empty mesh). */
  nearest(x: number, y: number, z: number): number {
    if (!this.count) return Infinity;
    let best = triangleDistance2(this.xyz, 9 * this.last, x, y, z);
    const { stack, a, b, leaf } = this;
    let top = 0, visited = 0;
    stack[top++] = 0;
    while (top) {
      visited++;
      const node = stack[--top]!;
      if (this.boxDistance2(node, x, y, z) >= best) continue;
      if (leaf[node]) {
        for (let k = a[node]!; k < b[node]!; k++) {
          const d = triangleDistance2(this.xyz, 9 * k, x, y, z);
          if (d < best) (best = d), (this.last = k);
        }
        continue;
      }
      const da = this.boxDistance2(a[node]!, x, y, z), db = this.boxDistance2(b[node]!, x, y, z);
      // The nearer child is searched first (pushed last).
      if (da <= db) {
        if (db < best) stack[top++] = b[node]!;
        if (da < best) stack[top++] = a[node]!;
      } else {
        if (da < best) stack[top++] = a[node]!;
        if (db < best) stack[top++] = b[node]!;
      }
    }
    spend(this.search, visited);
    return Math.sqrt(best);
  }

  /** The unit normal of the triangle the last `nearest` found. */
  normalThere(): Vec3 {
    return normalAt(this.xyz, 9 * this.last);
  }

  /** The distance from a point to the nearest triangle whose unit normal is `facing`; Infinity when none lies within
   *  `reach`. */
  nearestOf(x: number, y: number, z: number, reach: number, facing: (normal: Vec3) => boolean): number {
    const { stack, a, b, leaf } = this;
    let top = 0, visited = 0, best = Infinity, within = reach * reach;
    if (this.count) stack[top++] = 0;
    while (top) {
      visited++;
      const node = stack[--top]!;
      if (this.boxDistance2(node, x, y, z) > within) continue;
      if (!leaf[node]) (stack[top++] = a[node]!), (stack[top++] = b[node]!);
      else
        for (let k = a[node]!; k < b[node]!; k++) {
          const d = triangleDistance2(this.xyz, 9 * k, x, y, z);
          if (d <= within && d < best && facing(normalAt(this.xyz, 9 * k))) best = within = d;
        }
    }
    spend(this.search, visited);
    return Math.sqrt(best);
  }

  /** Whether a triangle whose unit normal is `facing` lies within `reach` of a point. */
  hasNear(x: number, y: number, z: number, reach: number, facing: (normal: Vec3) => boolean): boolean {
    const { stack, a, b, leaf } = this;
    let top = 0, visited = 0, found = false;
    if (this.count) stack[top++] = 0;
    while (top && !found) {
      visited++;
      const node = stack[--top]!;
      if (this.boxDistance2(node, x, y, z) > reach * reach) continue;
      if (!leaf[node]) (stack[top++] = a[node]!), (stack[top++] = b[node]!);
      else for (let k = a[node]!; k < b[node]!; k++) if (triangleDistance2(this.xyz, 9 * k, x, y, z) <= reach * reach && facing(normalAt(this.xyz, 9 * k))) found = true;
    }
    spend(this.search, visited);
    return found;
  }

  /** Whether a point off the surface lies inside the mesh. */
  inside(x: number, y: number, z: number): boolean {
    const odd = (k: number) => this.crossings(x, y, z, RAYS[k]!) % 2 === 1, first = odd(0);
    // The third decides only when the first two differ.
    return first === odd(1) ? first : odd(2);
  }

  /** How often a ray crosses the mesh: an odd number of times from inside a closed one. */
  crossings(x: number, y: number, z: number, [dx, dy, dz]: Vec3): number {
    const { stack, a, b, leaf, box, pad } = this;
    let n = 0, top = 0, visited = 0;
    if (this.count) stack[top++] = 0;
    while (top) {
      visited++;
      const node = stack[--top]!, o = 6 * node;
      const x0 = (box[o]! - pad - x) / dx, x1 = (box[o + 3]! + pad - x) / dx;
      const y0 = (box[o + 1]! - pad - y) / dy, y1 = (box[o + 4]! + pad - y) / dy;
      const z0 = (box[o + 2]! - pad - z) / dz, z1 = (box[o + 5]! + pad - z) / dz;
      if (Math.max(0, Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)) > Math.min(Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1))) continue;
      if (leaf[node]) for (let k = a[node]!; k < b[node]!; k++) n += this.crosses(9 * k, x, y, z, dx, dy, dz) ? 1 : 0;
      else (stack[top++] = a[node]!), (stack[top++] = b[node]!);
    }
    spend(this.search, visited);
    return n;
  }

  /** Where a ray from `p` along the unit `d` meets the triangles in front of it, as distances in no order. One through an
   *  edge or a corner may be given for each triangle there, and one that grazes an edge from just outside too, so what lies
   *  between two of them is to be asked of `inside`. */
  along(p: Vec3, d: Vec3): number[] {
    const { stack, a, b, leaf, box, pad, xyz: t } = this, out: number[] = [];
    let top = 0, visited = 0;
    if (this.count) stack[top++] = 0;
    while (top) {
      visited++;
      const node = stack[--top]!, o = 6 * node;
      let from = 0, to = Infinity;
      for (let k = 0; k < 3; k++) {
        const lo = box[o + k]! - pad - p[k]!, hi = box[o + 3 + k]! + pad - p[k]!;
        if (d[k] === 0) {
          if (lo > 0 || hi < 0) to = -1;
        } else {
          const s = lo / d[k]!, e = hi / d[k]!;
          (from = Math.max(from, Math.min(s, e))), (to = Math.min(to, Math.max(s, e)));
        }
      }
      if (from > to) continue;
      if (!leaf[node]) {
        (stack[top++] = a[node]!), (stack[top++] = b[node]!);
        continue;
      }
      for (let i = 9 * a[node]!; i < 9 * b[node]!; i += 9) {
        const v = [0, 3, 6].map((c): Vec3 => [t[i + c]! - p[0], t[i + c + 1]! - p[1], t[i + c + 2]! - p[2]]) as [Vec3, Vec3, Vec3];
        const u: Vec3 = [v[1][0] - v[0][0], v[1][1] - v[0][1], v[1][2] - v[0][2]], w: Vec3 = [v[2][0] - v[0][0], v[2][1] - v[0][1], v[2][2] - v[0][2]];
        const n: Vec3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
        const lean = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
        // A ray in the triangle's own plane does not cross it.
        if (Math.abs(lean) <= 1e-12 * Math.hypot(...n)) continue;
        const sides = [0, 1, 2].map((c) => {
          const q = v[c]!, r = v[(c + 1) % 3]!, size = Math.hypot(r[0] - q[0], r[1] - q[1], r[2] - q[2]) || 1;
          return ((d[0] * (q[1] * r[2] - q[2] * r[1]) + d[1] * (q[2] * r[0] - q[0] * r[2]) + d[2] * (q[0] * r[1] - q[1] * r[0])) / size) * Math.sign(lean);
        });
        if (Math.min(...sides) < -pad) continue;
        const s = (v[0][0] * n[0] + v[0][1] * n[1] + v[0][2] * n[2]) / lean;
        if (s > 0) out.push(s);
      }
    }
    spend(this.search, visited);
    return out;
  }

  /** Whether the ray from (x, y, z) crosses triangle `o` in front of it. Watertight: each side's signed volume is
   *  antisymmetric in its two corners, so a ray through an edge two triangles share crosses exactly one of them, and a ray
   *  exactly on the edge's line is put on one side by the corners' order, the same for both. */
  private crosses(o: number, x: number, y: number, z: number, dx: number, dy: number, dz: number): boolean {
    const t = this.xyz;
    const side = (p: number, q: number): boolean => {
      const px = t[p]! - x, py = t[p + 1]! - y, pz = t[p + 2]! - z, qx = t[q]! - x, qy = t[q + 1]! - y, qz = t[q + 2]! - z;
      const v = dx * (py * qz - pz * qy) + dy * (pz * qx - px * qz) + dz * (px * qy - py * qx);
      if (v !== 0) return v > 0;
      return t[p] !== t[q] ? t[p]! < t[q]! : t[p + 1] !== t[q + 1] ? t[p + 1]! < t[q + 1]! : t[p + 2]! < t[q + 2]!;
    };
    const s = side(o, o + 3);
    if (side(o + 3, o + 6) !== s || side(o + 6, o) !== s) return false;
    const ux = t[o + 3]! - t[o]!, uy = t[o + 4]! - t[o + 1]!, uz = t[o + 5]! - t[o + 2]!;
    const vx = t[o + 6]! - t[o]!, vy = t[o + 7]! - t[o + 1]!, vz = t[o + 8]! - t[o + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const along = dx * nx + dy * ny + dz * nz;
    return along !== 0 && ((t[o]! - x) * nx + (t[o + 1]! - y) * ny + (t[o + 2]! - z) * nz) / along > 0;
  }

  /** Calls `f` with the number of every triangle in a leaf whose box meets `region`. */
  meeting(region: Box, f: (triangle: number) => void): void {
    const { a, b, leaf, box } = this, stack = this.count ? [0] : [];
    while (stack.length) {
      const node = stack.pop()!, o = 6 * node;
      if ([0, 1, 2].some((k) => box[o + k]! > region.max[k]! || box[o + 3 + k]! < region.min[k]!)) continue;
      if (!leaf[node]) stack.push(a[node]!, b[node]!);
      else for (let k = a[node]!; k < b[node]!; k++) f(this.order[k]!);
    }
  }

  /** Calls `f` with every triangle (its offset in `xyz`) whose box overlaps `region` on the two axes other than `axis`:
   *  those a line along `axis` through the region can cross. */
  column(region: Box, axis: number, f: (o: number) => void): void {
    const { a, b, leaf, box, xyz } = this;
    const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
    const stack = this.count ? [0] : [];
    while (stack.length) {
      const node = stack.pop()!, o = 6 * node;
      if (box[o + u]! > region.max[u]! || box[o + 3 + u]! < region.min[u]! || box[o + v]! > region.max[v]! || box[o + 3 + v]! < region.min[v]!) continue;
      if (!leaf[node]) stack.push(a[node]!, b[node]!);
      else
        for (let k = 9 * a[node]!; k < 9 * b[node]!; k += 9) {
          const apart = (w: number) => Math.min(xyz[k + w]!, xyz[k + 3 + w]!, xyz[k + 6 + w]!) > region.max[w]! || Math.max(xyz[k + w]!, xyz[k + 3 + w]!, xyz[k + 6 + w]!) < region.min[w]!;
          if (!apart(u) && !apart(v)) f(k);
        }
    }
  }
}

/** Puts `order[lo..hi]` so that the triangle at `mid` is the one a sort by centre along `axis` would put there, none
 *  before it further along and none after it less far (Hoare's selection). */
function splitAt(order: Uint32Array, centre: Float64Array, axis: number, lo: number, hi: number, mid: number): void {
  while (lo < hi) {
    const pivot = centre[3 * order[(lo + hi) >> 1]! + axis]!;
    let i = lo, j = hi;
    while (i <= j) {
      while (centre[3 * order[i]! + axis]! < pivot) i++;
      while (centre[3 * order[j]! + axis]! > pivot) j--;
      if (i > j) break;
      const s = order[i]!;
      (order[i++] = order[j]!), (order[j--] = s);
    }
    if (mid <= j) hi = j;
    else if (mid >= i) lo = i;
    else return;
  }
}

/** Per triangle of `of`: 1 when `among` holds the same triangle (the same three corners, bit for bit, and with `oriented`
 *  the same way round). */
function sharedTriangles(of: Triangles, among: Triangles, oriented: boolean): Uint8Array {
  const key = (t: Triangles, i: number) => {
    const c = [0, 3, 6].map((k) => `${t.xyz[9 * i + k]},${t.xyz[9 * i + k + 1]},${t.xyz[9 * i + k + 2]}`);
    if (!oriented) return c.sort().join(";");
    const first = c[0]! <= c[1]! && c[0]! <= c[2]! ? 0 : c[1]! <= c[2]! ? 1 : 2;
    return `${c[first]};${c[(first + 1) % 3]};${c[(first + 2) % 3]}`;
  };
  const known = new Set<string>();
  for (let i = 0; i < among.count; i++) known.add(key(among, i));
  return Uint8Array.from({ length: of.count }, (_, i) => (known.has(key(of, i)) ? 1 : 0));
}

/** Pieces one triangle is sampled in, at most. */
const MAX_PIECES = 1 << 22;

/** Places where a mesh is sampled in pieces of `size` instead of the spacing. */
interface Finer {
  readonly size: number;
  /** Whether a piece with this centre and longest side is at such a place. */
  readonly near: (x: number, y: number, z: number, longest: number) => boolean;
}

/** Halves the triangle at `o` of `xyz` across its longest side until every piece's sides are at most `h` long, or
 *  `finer.size` where `finer` says so. `corner` gets each new corner a cut makes, `centre` each piece's centre, area and
 *  longest side; where `centre` answers true, `corner` also gets the middles of the piece's sides. Answers the cuts it
 *  made; after `most` it leaves the pieces as large as they are. `centre`'s last argument holds the piece's corners, until the
 *  next one. */
function pieces(xyz: Float64Array, o: number, h: number, finer: Finer | null, stack: number[], corner: (x: number, y: number, z: number) => void, centre: (x: number, y: number, z: number, area: number, longest: number, piece: Float64Array) => boolean | void, most = MAX_PIECES): number {
  stack.length = 0;
  const piece = new Float64Array(9);
  for (let k = 0; k < 9; k++) stack.push(xyz[o + k]!);
  let cut = 0;
  while (stack.length) {
    const cz = stack.pop()!, cy = stack.pop()!, cx = stack.pop()!, bz = stack.pop()!, by = stack.pop()!, bx = stack.pop()!, az = stack.pop()!, ay = stack.pop()!, ax = stack.pop()!;
    const ab = (bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2, bc = (cx - bx) ** 2 + (cy - by) ** 2 + (cz - bz) ** 2, ca = (ax - cx) ** 2 + (ay - cy) ** 2 + (az - cz) ** 2;
    const longest = Math.max(ab, bc, ca);
    const small = !(longest > h * h) && !(finer && longest > finer.size * finer.size && finer.near((ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3, Math.sqrt(longest)));
    if (small || ++cut >= most) {
      const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      piece.set([ax, ay, az, bx, by, bz, cx, cy, cz]);
      if (centre((ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3, Math.sqrt(nx * nx + ny * ny + nz * nz) / 2, Math.sqrt(longest), piece)) {
        corner((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
        corner((bx + cx) / 2, (by + cy) / 2, (bz + cz) / 2);
        corner((cx + ax) / 2, (cy + ay) / 2, (cz + az) / 2);
      }
    } else if (ab >= bc && ab >= ca) {
      const x = (ax + bx) / 2, y = (ay + by) / 2, z = (az + bz) / 2;
      corner(x, y, z);
      stack.push(ax, ay, az, x, y, z, cx, cy, cz, x, y, z, bx, by, bz, cx, cy, cz);
    } else if (bc >= ca) {
      const x = (bx + cx) / 2, y = (by + cy) / 2, z = (bz + cz) / 2;
      corner(x, y, z);
      stack.push(ax, ay, az, bx, by, bz, x, y, z, ax, ay, az, x, y, z, cx, cy, cz);
    } else {
      const x = (cx + ax) / 2, y = (cy + ay) / 2, z = (cz + az) / 2;
      corner(x, y, z);
      stack.push(ax, ay, az, bx, by, bz, x, y, z, x, y, z, bx, by, bz, cx, cy, cz);
    }
  }
  return cut;
}

/** The spacing at which the triangles of `t` the other mesh does not hold need about `max` samples: at least `want`; a
 *  mesh whose triangles alone need more gets one piece a triangle. */
function spacingFor(t: Triangles, shared: Uint8Array, want: number, max: number): number {
  const own: number[] = [];
  for (let i = 0; i < t.count; i++) if (!shared[i]) own.push(9 * i);
  // A piece is sampled at its centre and at the corner that made it.
  const fewest = 2 * own.length;
  let h = want;
  // First by an estimate, cheaply; then by counting, since the estimate can be a few times off (long thin triangles).
  const estimate = () => {
    let n = 0;
    for (const o of own) {
      const x = t.xyz;
      const ux = x[o + 3]! - x[o]!, uy = x[o + 4]! - x[o + 1]!, uz = x[o + 5]! - x[o + 2]!, vx = x[o + 6]! - x[o]!, vy = x[o + 7]! - x[o + 1]!, vz = x[o + 8]! - x[o + 2]!;
      const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
      const longest = Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(vx - ux, vy - uy, vz - uz));
      n += longest > h ? Math.min(MAX_PIECES, Math.max((4 * area) / (h * h), (2 * longest) / h, 1)) : 1;
    }
    return 2 * n;
  };
  const stack: number[] = [];
  const counted = () => {
    let n = 0;
    for (const o of own) pieces(t.xyz, o, h, null, stack, () => {}, () => void n++);
    return 2 * n;
  };
  for (const samples of [estimate, counted]) {
    for (let k = 0; k < 40; k++) {
      const n = samples();
      if (n <= max || n <= fewest * 1.001) break;
      h *= Math.sqrt(n / max) * 1.02;
    }
  }
  return h;
}

/** A wall lower than this many tolerances can go unseen: its samples stand at a third of its height, or a half. */
const LOW_WALL = 4;
/** A surface leaves the other one steeply where the distance grows by more than this along it, mm per mm. */
const STEEP = 0.25;
/** Two surfaces run the same way when their normals' cosine is over this. */
const SAME_WAY = 0.9;

/** The edges only one triangle of `t` has, as triangles without area. */
function rims(t: Triangles): Float64Array {
  const open = new Map<string, number[]>();
  for (let i = 0; i < t.count; i++) {
    const c = [0, 3, 6].map((k) => Array.from(t.xyz.subarray(9 * i + k, 9 * i + k + 3)));
    for (const [p, q] of [[c[0]!, c[1]!], [c[1]!, c[2]!], [c[2]!, c[0]!]] as const) {
      const key = [p.join(), q.join()].sort().join(";");
      if (!open.delete(key)) open.set(key, [...p, ...q, ...q]);
    }
  }
  return Float64Array.from([...open.values()].flat());
}

/** Where `other` has walls so low that they do not stray from the mesh `t`, and `t` has none: round a hole through a sheet
 *  not much thicker than the tolerance, or a bridge across such a gap. Where two sides of `t` are that near each other, a
 *  wall may lean until it runs almost as they do. A surface that encloses nothing has no walls: there, the rims of `other`
 *  that are none of `t` (`edges`) count. Only samples of `t` inside the hole can show its size. One wider than `h` holds a
 *  sample anyway; for the others `t` is sampled within h / 2 of such a wall in pieces as small as the tolerance, or coarser
 *  ones to need at most `max` samples. Null when `other` has no such wall. */
function lowWalls(t: Triangles, shared: Uint8Array, tree: TriangleTree, other: Triangles, sharedOther: Uint8Array, h: number, { tolerance, chord, maxPoints: max }: CompareMeshOptions, closed: boolean, edges: Float64Array): Finer | null {
  if (tolerance >= h || !t.count) return null;
  const x = other.xyz, low = Array.from(edges);
  let length = 0;
  for (let e = 0; e < edges.length; e += 9) length += Math.hypot(edges[e + 3]! - edges[e]!, edges[e + 4]! - edges[e + 1]!, edges[e + 5]! - edges[e + 2]!);
  for (let i = 0; i < other.count; i++) {
    if (sharedOther[i]) continue;
    const o = 9 * i;
    const ux = x[o + 3]! - x[o]!, uy = x[o + 4]! - x[o + 1]!, uz = x[o + 5]! - x[o + 2]!, vx = x[o + 6]! - x[o]!, vy = x[o + 7]! - x[o + 1]!, vz = x[o + 8]! - x[o + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, n = Math.hypot(nx, ny, nz);
    const longest = Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(vx - ux, vy - uy, vz - uz));
    if (!(n > 0)) continue;
    const cx = x[o]! + (ux + vx) / 3, cy = x[o + 1]! + (uy + vy) / 3, cz = x[o + 2]! + (uz + vz) / 3;
    const along = (m: Vec3) => cosine(m, [nx, ny, nz]) > SAME_WAY * n, back = (m: Vec3) => cosine(m, [nx, ny, nz]) < -SAME_WAY * n;
    // One that strays shows the place by itself, and one that lies on the surface of `t` is no wall.
    const off = [tree.nearest(cx, cy, cz), ...[0, 3, 6].map((c) => tree.nearest(x[o + c]!, x[o + c + 1]!, x[o + c + 2]!))];
    if (off.some((d) => d > tolerance) || off.every((d) => d <= 1e-6 * tolerance)) continue;
    // Whether two sides of `t`, of a sheet or of a gap, are so near each other here that no wall between them need stray:
    // within two tolerances behind the triangle it is out of `t`, or in front of it in `t`. Asked first, because a search
    // for a side that is not there goes through all of `t` nearby.
    const deep = 2 * tolerance, inT = (s: number) => tree.crossings(cx + (s * nx) / n, cy + (s * ny) / n, cz + (s * nz) / n, RAYS[0]!) % 2 === 1;
    const thin = closed && [deep / 3, (2 * deep) / 3, deep].some((s) => !inT(-s) || inT(s)) && tree.hasNear(cx, cy, cz, deep, back) && tree.hasNear(cx, cy, cz, deep, along);
    if (!thin && n > LOW_WALL * tolerance * longest) continue;
    // A triangle of a surface `t` has too is no wall; between two sides, only one that lies on that surface is of it: as
    // near to it as the meshes follow the surfaces, and nearer than to the other side.
    const leaves = (px: number, py: number, pz: number) => {
      const d = tree.nearestOf(px, py, pz, deep, along);
      return d > Math.max(tolerance / 100, 1.1 * chord) || (d > 0 && tree.nearestOf(px, py, pz, deep, back) <= 1.01 * d);
    };
    if (thin ? [0, 3, 6].some((c) => leaves(x[o + c]!, x[o + c + 1]!, x[o + c + 2]!)) : !tree.hasNear(cx, cy, cz, tolerance, along) && !tree.hasNear(cx, cy, cz, tolerance, back)) {
      length += longest / 2;
      for (let k = 0; k < 9; k++) low.push(x[o + k]!);
    }
  }
  if (!low.length) return null;
  const walls = new TriangleTree(Float64Array.from(low), tree.search), stack: number[] = [];
  // A piece reaches at most two thirds of its longest side from its centre.
  const near = (px: number, py: number, pz: number, longest: number) => walls.nearest(px, py, pz) <= h / 2 + (2 / 3) * longest;
  // The strips beside the walls are about length · h large, less where they overlap: no size is tried that would need many
  // times more samples than `max`, and no trial makes more than 2 · max cuts.
  for (let size = Math.max(tolerance, Math.sqrt((length * h) / max) / 2); size < h; size *= 1.5) {
    let n = 0, left = 2 * max;
    for (let i = 0; i < t.count && 2 * n <= max && left > 0; i++) {
      if (!shared[i]) left -= pieces(t.xyz, 9 * i, h, { size, near }, stack, () => {}, (px, py, pz) => void (n += near(px, py, pz, size) ? 1 : 0), left);
    }
    if (2 * n <= max && left > 0) return { size, near };
  }
  return { size: h, near };
}

/** Searches made for how much of the pieces the tolerance runs through is over it, for each mesh, shared out among them;
 *  and the fewest that tell it of one. When there are too many pieces, those looked at stand for the others of their kind. */
const MAX_DIVISIONS = 120_000;
const FEWEST_DIVISIONS = 32;

/** The share of a triangle where a value is positive that changes evenly between these three at its corners. */
function positiveShare(a: number, b: number, c: number): number {
  const [low, mid, high] = [a, b, c].sort((p, q) => p - q) as [number, number, number];
  if (high <= 0) return 0;
  if (low > 0) return 1;
  return mid <= 0 ? (high * high) / ((high - low) * (high - mid)) : 1 - (low * low) / ((low - high) * (low - mid));
}

/** Samples further than the tolerance from the other surface, or with hidden material beside them: position, distance and
 *  the area each stands for (0 for a corner), five numbers each; how much of that area strays; the triangle each lies on;
 *  and whose the hidden material is, where there is some. */
interface Strayed {
  readonly at: number[];
  readonly over: number[];
  readonly triangle: number[];
  readonly hidden: ("own" | "other" | null)[];
}

function deviate(from: Triangles, shared: Uint8Array, own: TriangleTree, to: TriangleTree, h: number, finer: Finer | null, { tolerance, closed, chord }: CompareMeshOptions, cap: number): { deviation: MeshDeviation; strayed: Strayed; agreed: number[]; between: number; nearly: number[] } {
  const strayed: Strayed = { at: [], over: [], triangle: [], hidden: [] };
  const seen = new Uint8Array(from.corners);
  const stack: number[] = [], nearly: number[] = [];
  // Where the surfaces agree but are apart: x, y, z and the volume between them there.
  const agreed: number[] = [];
  let max = 0, atX = 0, atY = 0, atZ = 0, sum = 0, area = 0, beyondArea = 0, points = 0, triangle = 0, normal: Vec3 = [0, 0, 0], between = 0;
  const oriented = closed[0] && closed[1], against = (m: Vec3) => cosine(m, normal) < AGAINST, alike = (m: Vec3) => cosine(m, normal) > ALIKE, any = () => true;
  // Which mesh alone has material `off` a sample, with no surface within `clear`: the other on the side the sample faces, or
  // its own behind it.
  const hiddenAt = (x: number, y: number, z: number, off: number, clear: number): "own" | "other" | null => {
    for (const s of [off, -off]) {
      const p = [x + s * normal[0], y + s * normal[1], z + s * normal[2]] as const;
      if (clear > 0 && (to.hasNear(...p, clear, any) || own.hasNear(...p, clear, any))) continue;
      if (own.inside(...p) === s < 0 && to.inside(...p) === s > 0) return s > 0 ? "other" : "own";
    }
    return null;
  };
  // Whether what lies the tolerance off a sample, on the side of `s`, begins beside it: none of its own mesh's surfaces lies
  // between, and one of the other mesh at most, about as near as its nearest, `d`. Else it is some other place's.
  const begins = (x: number, y: number, z: number, s: number, d: number): boolean => {
    const ray: Vec3 = [s * normal[0], s * normal[1], s * normal[2]];
    const past = (t: TriangleTree, off: number) => t.crossings(x + off * ray[0], y + off * ray[1], z + off * ray[2], ray);
    const e = tolerance / 1000, end = past(to, tolerance);
    return past(own, e) === past(own, tolerance) && past(to, e) - end <= 1 && past(to, Math.min(2 * d + e, tolerance)) === end;
  };
  // Material hidden beside a sample whose nearest surface does not face the same way. Surfaces that agree leave no room for
  // a ball wider than the tolerance between them, so where one fits, one mesh alone has material, whatever else is near.
  // Where samples stand too far apart to find that room, no surface within the tolerance that faces the same way tells too.
  const hiddenBy = (x: number, y: number, z: number, w: number, d: number, facing: Vec3): "own" | "other" | null => {
    if (alike(facing)) return null;
    const roomy = hiddenAt(x, y, z, 0.55 * tolerance, 0.51 * tolerance);
    // Straight off a corner the walls beside it run along, which is no place to ask what is inside: the pieces' centres tell.
    if (roomy || !against(facing) || !w) return roomy;
    // The search comes last: with a large tolerance it can go through much of the mesh.
    const beyond = hiddenAt(x, y, z, tolerance, 0);
    return beyond && begins(x, y, z, beyond === "other" ? 1 : -1, d) && !to.hasNear(x, y, z, tolerance, alike) ? beyond : null;
  };
  // Steps along the surface from a place on it, always to where `f` grows, until it is over `enough`: that place, or null
  // when `f` stops growing or the surface ends first. `f` grows by no more than the steps are long, so what a place is off
  // the surface, past its edge or in single precision, counts against it.
  const climb = (from: Vec3, f: (x: number, y: number, z: number) => number, enough: number): Vec3 | null => {
    const u = across(normal), v: Vec3 = [normal[1] * u[2] - normal[2] * u[1], normal[2] * u[0] - normal[0] * u[2], normal[0] * u[1] - normal[1] * u[0]];
    const e = tolerance / 100;
    let [x, y, z] = from, here = f(x, y, z), stride = tolerance / 8;
    for (let k = 0; k < 40; k++) {
      if (here - own.nearest(x, y, z) > enough) return [x, y, z];
      const gu = (f(x + e * u[0], y + e * u[1], z + e * u[2]) - here) / e, gv = (f(x + e * v[0], y + e * v[1], z + e * v[2]) - here) / e, g = Math.hypot(gu, gv);
      if (g < STEEP) return null;
      const [su, sv] = [(stride * gu) / g, (stride * gv) / g];
      const [nx, ny, nz] = [x + su * u[0] + sv * v[0], y + su * u[1] + sv * v[1], z + su * u[2] + sv * v[2]], next = f(nx, ny, nz);
      if (next > here && own.hasNear(nx, ny, nz, e / 10, any)) [x, y, z, here] = [nx, ny, nz, next];
      else if ((stride /= 2) < e) return null;
    }
    return null;
  };
  // Where the surface strays near a place that does not: up the wall of a narrow hole, say, or towards the middle of
  // material that is hidden there, so that a ball wider than the tolerance fits beside it.
  const straysNear = (x: number, y: number, z: number, d: number, facing: Vec3, longest: number): Vec3 | null => {
    if (oriented && !alike(facing)) {
      const near = hiddenAt(x, y, z, 0.55 * tolerance, 0);
      if (near && hiddenAt(x, y, z, 1.02 * tolerance, 0) === near) {
        const s = (near === "other" ? 0.55 : -0.55) * tolerance;
        const room = (px: number, py: number, pz: number) => {
          const c = [px + s * normal[0], py + s * normal[1], pz + s * normal[2]] as const;
          return Math.min(own.nearest(...c), to.nearest(...c));
        };
        const at = climb([x, y, z], room, 0.51 * tolerance);
        if (at) return at;
      }
    }
    if (d <= tolerance / 4 || d + (2 / 3) * longest <= tolerance) return null;
    // How fast the distance grows straight off the surface tells how fast it does along it: the squares make up 1.
    const e = tolerance / 100, off = (to.nearest(x + e * normal[0], y + e * normal[1], z + e * normal[2]) - d) / e;
    return 1 - off * off > STEEP * STEEP ? climb([x, y, z], (...p) => to.nearest(...p), tolerance) : null;
  };
  // The share of a triangle that is further off than the tolerance. A distance changes by no more than one goes along the
  // surface, so only a part it can be the tolerance in is looked at closely: quartered, until the distance changes evenly
  // over it, or its searches are used up.
  let divisions = 0;
  const over = (p: Vec3) => (divisions--, to.nearest(...p) - tolerance);
  const half = (p: Vec3, q: Vec3): Vec3 => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
  // The quarters share what searches are left above `spare`.
  const part = (a: Vec3, b: Vec3, c: Vec3, fa: number, fb: number, fc: number, spare: number, depth: number): number => {
    if (divisions <= spare) return positiveShare(fa, fb, fc);
    const m: Vec3 = [0, 1, 2].map((k) => (a[k]! + b[k]! + c[k]!) / 3) as unknown as Vec3, fm = over(m);
    const reach = Math.max(...[a, b, c].map((p) => Math.hypot(p[0] - m[0], p[1] - m[1], p[2] - m[2])));
    if (Math.abs(fm) >= reach) return fm > 0 ? 1 : 0;
    if (depth > 1 && Math.abs(fm - (fa + fb + fc) / 3) < reach / 100) return positiveShare(fa, fb, fc);
    if (depth === 7 || divisions <= spare) return (positiveShare(fa, fb, fm) + positiveShare(fb, fc, fm) + positiveShare(fc, fa, fm)) / 3;
    const ab = half(a, b), bc = half(b, c), ca = half(c, a), [fab, fbc, fca] = [over(ab), over(bc), over(ca)];
    const quarter = (k: number, ...q: [Vec3, Vec3, Vec3, number, number, number]) => part(...q, divisions - (divisions - spare) / k, depth + 1);
    return (quarter(4, ab, bc, ca, fab, fbc, fca) + quarter(3, a, ab, ca, fa, fab, fca) + quarter(2, ab, b, bc, fab, fb, fbc) + quarter(1, ca, bc, c, fca, fbc, fc)) / 4;
  };
  // The pieces the tolerance runs through: their corners and area, the strayed sample that stands for them, and of which
  // kind they are: their centre strays, or it does not, or it is beside hidden material.
  const edge = { corners: [] as number[], area: [] as number[], sample: [] as number[], kind: [] as (0 | 1 | 2)[] };
  // The strayed samples by their places, or by the centre of the piece one was found in. Every corner of a piece comes
  // before its centre.
  const strayedAt = new Map<number, number>(), placeOf = (x: number, y: number, z: number) => x + y * Math.SQRT2 + z * Math.E;
  const stray = (x: number, y: number, z: number, d: number, w: number, hidden: "own" | "other" | null) => {
    if (d > max || !points) (max = d), (atX = x), (atY = y), (atZ = z);
    if (d > tolerance) strayedAt.set(placeOf(x, y, z), strayed.triangle.length);
    strayed.at.push(x, y, z, d, w);
    strayed.over.push(w);
    strayed.triangle.push(triangle);
    strayed.hidden.push(hidden);
  };
  const divided = (piece: Float64Array, w: number, kind: 0 | 1 | 2, sample: number) => {
    for (const v of piece) edge.corners.push(v);
    edge.area.push(w), edge.sample.push(sample), edge.kind.push(kind);
  };
  // Gives the strayed samples, and `beyondArea`, what of those pieces is over the tolerance.
  const share = () => {
    const n = edge.area.length, some = Math.min(1, MAX_DIVISIONS / (FEWEST_DIVISIONS * n)), asked = Math.max(1, Math.floor(n * some));
    const shares = new Float64Array(n).fill(-1), sums = [0, 0, 0], areas = [0, 0, 0];
    for (let i = 0, done = 0, left = MAX_DIVISIONS; i < n; i++) {
      if (some < 1 && (i * 0.6180339887498949) % 1 >= some) continue;
      const own = (divisions = Math.max(FEWEST_DIVISIONS, Math.floor(left / Math.max(1, asked - done++))));
      const [a, b, c] = [0, 3, 6].map((k) => [0, 1, 2].map((q) => edge.corners[9 * i + k + q]!) as unknown as Vec3) as [Vec3, Vec3, Vec3];
      shares[i] = part(a, b, c, over(a), over(b), over(c), 0, 0);
      left -= own - divisions;
      const kind = edge.kind[i]!;
      (sums[kind]! += shares[i]! * edge.area[i]!), (areas[kind]! += edge.area[i]!);
    }
    for (let i = 0; i < n; i++) {
      const kind = edge.kind[i]!, w = edge.area[i]!, k = edge.sample[i]!;
      const strays = w * (shares[i]! >= 0 ? shares[i]! : areas[kind]! > 0 ? sums[kind]! / areas[kind]! : kind === 0 ? 1 : 0);
      beyondArea += kind === 0 ? strays - w : strays;
      // All of a piece beside hidden material belongs to its place, whatever part is over the tolerance.
      if (kind !== 2) strayed.over[k]! += kind === 0 ? strays - w : strays;
    }
  };
  const agree = (x: number, y: number, z: number, d: number, w: number) => {
    between += w * d;
    if (w * d > 0) agreed.push(x, y, z, w * d);
  };
  // A place that stands for the area `w`, of a piece (its corners) whose sides are up to `longest`; where it does not stray
  // but one near it does, that one strays in its stead. Answers whether the distance is so near the tolerance that a
  // piece's sides may be over it where its centre is not.
  const sample = (x: number, y: number, z: number, w: number, longest = 0, piece?: Float64Array): boolean => {
    const d = Math.min(to.nearest(x, y, z), cap);
    let hidden: "own" | "other" | null = null;
    area += w;
    sum += w * d;
    if (d <= tolerance) {
      const facing = to.normalThere();
      hidden = oriented ? hiddenBy(x, y, z, w, d, facing) : null;
      const at = piece && !hidden ? straysNear(x, y, z, d, facing, longest) : null;
      if (at) {
        const there = Math.min(to.nearest(...at), cap), beside = there <= tolerance && oriented ? hiddenBy(...at, w, there, to.normalThere()) : null;
        if (there > tolerance || beside) {
          // The place was looked for: how much of the piece is like it is another question.
          stray(...at, there, w, beside);
          if (!beside) strayed.over[strayed.over.length - 1] = 0;
          agree(x, y, z, d, w);
          divided(piece!, w, beside ? 2 : 1, strayed.over.length - 1);
          points++;
          return false;
        }
      }
    }
    const corners = piece && strayedAt.size ? [0, 3, 6].map((o) => strayedAt.get(placeOf(piece[o]!, piece[o + 1]!, piece[o + 2]!))).filter((k) => k !== undefined) : [];
    if (d > tolerance) {
      stray(x, y, z, d, w, null);
      beyondArea += w;
      if (piece && corners.length < 3 && d - tolerance < longest) divided(piece, w, 0, strayed.over.length - 1);
    } else if (hidden) {
      stray(x, y, z, d, w, hidden);
      if (piece && tolerance - d < longest) divided(piece, w, 2, strayed.over.length - 1);
    } else {
      if (d > max || !points) (max = d), (atX = x), (atY = y), (atZ = z);
      agree(x, y, z, d, w);
      if (d > tolerance - chord) nearly.push(x, y, z);
      if (corners.length) divided(piece!, w, 1, corners[0]!);
    }
    points++;
    return d > tolerance / 2 && d <= tolerance;
  };
  const corner = (x: number, y: number, z: number) => void sample(x, y, z, 0);
  const t = from.xyz;
  for (let i = 0; i < from.count; i++) {
    const o = 9 * i;
    if (shared[i]) {
      // On the other surface whole: distance 0 all over it.
      const ux = t[o + 3]! - t[o]!, uy = t[o + 4]! - t[o + 1]!, uz = t[o + 5]! - t[o + 2]!, vx = t[o + 6]! - t[o]!, vy = t[o + 7]! - t[o + 1]!, vz = t[o + 8]! - t[o + 2]!;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      area += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
      if (!points) (atX = t[o]!), (atY = t[o + 1]!), (atZ = t[o + 2]!);
      points++;
      continue;
    }
    triangle = i;
    normal = normalAt(t, o);
    for (let c = 0; c < 3; c++) {
      const v = from.corner[3 * i + c]!;
      if (seen[v]) continue;
      seen[v] = 1;
      sample(t[o + 3 * c]!, t[o + 3 * c + 1]!, t[o + 3 * c + 2]!, 0);
    }
    pieces(t, o, h, finer, stack, corner, sample);
  }
  share();
  return { deviation: { max, at: [atX, atY, atZ], mean: area > 0 ? sum / area : 0, beyondArea, area, points }, strayed, agreed, between, nearly };
}

/** The strayed samples of both meshes, with the mesh each is of and the side of the material it bounds. */
interface Points {
  readonly count: number;
  /** x, y, z, distance, area: five numbers a point. */
  readonly at: number[];
  /** How much of its area strays. */
  readonly over: number[];
  /** The triangle of its mesh each is on. */
  readonly triangle: number[];
  readonly ofB: Uint8Array;
  readonly onlyInB: Uint8Array;
}

/** Outside the other mesh, a sample bounds material only its own mesh has; inside it, material only the other has. Every
 *  sample is outside a mesh that is not closed. */
function sided(a: Strayed, b: Strayed, treeA: TriangleTree, treeB: TriangleTree, closed: readonly [boolean, boolean]): Points {
  const fromA = a.triangle.length, count = fromA + b.triangle.length;
  const at = a.at.concat(b.at), ofB = new Uint8Array(count), onlyInB = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const isB = i >= fromA;
    const hidden = isB ? b.hidden[i - fromA]! : a.hidden[i]!;
    const within = hidden ? hidden === "other" : closed[isB ? 0 : 1] && (isB ? treeA : treeB).inside(at[5 * i]!, at[5 * i + 1]!, at[5 * i + 2]!);
    ofB[i] = isB ? 1 : 0;
    onlyInB[i] = within === isB ? 0 : 1;
  }
  return { count, at, over: a.over.concat(b.over), triangle: a.triangle.concat(b.triangle), ofB, onlyInB };
}

/** Whether one of the places `at` (x, y, z each) has no strayed sample within `reach`; those more than twice as far never
 *  count as having one. */
function apartFrom(pts: Points, at: readonly number[], reach: number): boolean {
  if (!at.length) return false;
  const cell = (x: number, y: number, z: number) => `${Math.floor(x / reach)},${Math.floor(y / reach)},${Math.floor(z / reach)}`;
  const strayed = new Set<string>(), asked = new Set<string>(), steps = [0, -reach, reach];
  for (let i = 0; i < pts.count; i++) strayed.add(cell(pts.at[5 * i]!, pts.at[5 * i + 1]!, pts.at[5 * i + 2]!));
  for (let i = 0; i < at.length; i += 3) {
    const [x, y, z] = [at[i]!, at[i + 1]!, at[i + 2]!], here = cell(x, y, z);
    if (asked.has(here)) continue;
    asked.add(here);
    if (!steps.some((dx) => steps.some((dy) => steps.some((dz) => strayed.has(cell(x + dx, y + dy, z + dz)))))) return true;
  }
  return false;
}

/** Disjoint sets of 0..n-1, each named by its lowest member. */
class Sets {
  private readonly parent: Uint32Array;
  constructor(n: number) {
    this.parent = Uint32Array.from({ length: n }, (_, i) => i);
  }
  find(i: number): number {
    const p = this.parent;
    while (p[i] !== i) i = p[i] = p[p[i]!]!;
    return i;
  }
  /** Whether the two were apart. */
  join(i: number, j: number): boolean {
    const a = this.find(i), b = this.find(j);
    if (a === b) return false;
    this.parent[Math.max(a, b)] = Math.min(a, b);
    return true;
  }
}

interface Grown {
  readonly min: [number, number, number];
  readonly max: [number, number, number];
}
const emptyBox = (): Grown => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
function grow(b: Grown, x: number, y: number, z: number): void {
  (b.min[0] = Math.min(b.min[0], x)), (b.min[1] = Math.min(b.min[1], y)), (b.min[2] = Math.min(b.min[2], z));
  (b.max[0] = Math.max(b.max[0], x)), (b.max[1] = Math.max(b.max[1], y)), (b.max[2] = Math.max(b.max[2], z));
}
export const joinedBox = (p: Box, q: Box): Box => ({ min: p.min.map((x, k) => Math.min(x, q.min[k]!)) as unknown as Vec3, max: p.max.map((x, k) => Math.max(x, q.max[k]!)) as unknown as Vec3 });
export const inflated = (b: Box, by: number): Box => ({ min: b.min.map((x) => x - by) as unknown as Vec3, max: b.max.map((x) => x + by) as unknown as Vec3 });

/** Whether a point lies within `pad` of one of the boxes. */
const inOne = (boxes: readonly Box[], pad: number, at: readonly number[], o: number) => boxes.some((b) => [0, 1, 2].every((k) => at[o + k]! >= b.min[k]! - pad && at[o + k]! <= b.max[k]! + pad));

/** Groups of samples, one side each: samples in the same or neighbouring cells of a grid of `cell` join, and so do groups
 *  of one side whose boxes, grown by `cell`, overlap (so that no two regions measure the same material). */
function clusters(pts: Points, cell: number): number[][] {
  if (!pts.count) return [];
  const all = emptyBox();
  for (let i = 0; i < pts.count; i++) grow(all, pts.at[5 * i]!, pts.at[5 * i + 1]!, pts.at[5 * i + 2]!);
  // A cell's number: a whole number below 2^53, with a row to spare on every side for the neighbours looked up.
  const cells = () => all.min.map((lo, k) => Math.floor((all.max[k]! - lo) / cell) + 3) as [number, number, number];
  let [nx, ny, nz] = cells();
  while (nx * ny * nz * 2 > Number.MAX_SAFE_INTEGER) (cell *= 2), ([nx, ny, nz] = cells());
  const ids = new Map<number, number>();
  const cellOf = new Uint32Array(pts.count);
  for (let i = 0; i < pts.count; i++) {
    const [x, y, z] = [0, 1, 2].map((k) => Math.floor((pts.at[5 * i + k]! - all.min[k]!) / cell) + 1) as [number, number, number];
    const key = ((x * ny + y) * nz + z) * 2 + pts.onlyInB[i]!;
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    cellOf[i] = id;
  }
  const sets = new Sets(ids.size);
  for (const [key, id] of ids) {
    // Half of the 26 neighbours: the other half finds this one.
    for (let dx = 0; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          if (dx === 0 && (dy < 0 || (dy === 0 && dz <= 0))) continue;
          const other = ids.get(key + ((dx * ny + dy) * nz + dz) * 2);
          if (other !== undefined) sets.join(id, other);
        }
  }
  for (let round = 0; round < 16; round++) {
    const boxes = new Map<number, { set: number; side: number; box: Grown }>();
    for (let i = 0; i < pts.count; i++) {
      const set = sets.find(cellOf[i]!);
      let g = boxes.get(set);
      if (!g) boxes.set(set, (g = { set, side: pts.onlyInB[i]!, box: emptyBox() }));
      grow(g.box, pts.at[5 * i]!, pts.at[5 * i + 1]!, pts.at[5 * i + 2]!);
    }
    const list = [...boxes.values()].map((g) => ({ ...g, box: inflated(g.box as Box, cell) }));
    // A tree of the boxes, each as a triangle from corner to corner.
    const tree = new TriangleTree(Float64Array.from(list.flatMap(({ box: b }) => [...b.min, ...b.max, ...b.max])));
    let joined = false;
    for (const p of list) {
      tree.meeting(p.box, (j) => {
        const q = list[j]!;
        if (p.side === q.side && [0, 1, 2].every((w) => p.box.min[w]! <= q.box.max[w]! && q.box.min[w]! <= p.box.max[w]!) && sets.join(p.set, q.set)) joined = true;
      });
    }
    if (!joined) break;
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < pts.count; i++) {
    const set = sets.find(cellOf[i]!);
    const g = groups.get(set);
    if (g) g.push(i);
    else groups.set(set, [i]);
  }
  return [...groups.values()];
}

/** Where the lines through a region stand: line k of n at k / n along the box's first side, and at `across[k]` (0 to 1) of
 *  its second. Both are off the edges by an odd part of a step, so that a line through a mesh's edge is rare. */
interface Lines {
  readonly n: number;
  readonly across: Float64Array;
}
const LINE_OFFSET = [0.51372, 0.52718] as const;
/** In a Fibonacci lattice: frac(k · step / n) along the second side. Of so many lines, these measure most places best. */
const lattice = (n: number, step: number): Lines => ({ n, across: Float64Array.from({ length: n }, (_, k) => (((k * step) % n) + LINE_OFFSET[1]) / n) });
/** Spread as evenly, but at random and without the lattice's rows, by a number of their own: van der Corput's sequence in
 *  base 2 with its digits scrambled (Owen's way, by the hash of Laine and Karras, EGSR 2011). `n` is a power of 2. */
function scrambled(n: number, seed: number): Lines {
  const across = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let x = (k + seed) | 0;
    for (const m of [0x6c50b47c, 0xb82f1e52, 0xc7afe638, 0x8d22f6e6]) x ^= Math.imul(x, m);
    let back = 0;
    for (let bit = 0; bit < 32; bit++) back = (back << 1) | ((x >>> bit) & 1);
    across[k] = ((back >>> 0) + 0.5) / 2 ** 32;
  }
  return { n, across };
}
/** Made when first needed, and kept. */
function kept<T>(make: () => T): () => T {
  let made: T | undefined;
  return () => (made ??= make());
}

export const LINES = 28_657;
const FULL = kept(() => lattice(LINES, 17_711));
/** For telling large regions from small ones: within a few per cent. */
const ROUGH = kept(() => lattice(610, 377));
/** Narrow material that runs along a lattice's rows can fall between them, or on more of them than its share: so a volume is
 *  measured again along scrambled lines. Where the two are further apart than LINES_AGREE (a share of the volume), both are
 *  replaced by two sets of more lines, scrambled each its own way; where the last two are still apart by more than
 *  LINES_APART, the volume is not sure. */
const OTHERS = kept(() => scrambled(2 ** 15, 0x1f35)), OTHERS_ROUGH = kept(() => scrambled(2 ** 9, 0x1f35));
const CLOSER = [17, 19].map((bits) => [0x2b71, 0x6d0d].map((seed) => kept(() => scrambled(2 ** bits, seed))) as [() => Lines, () => Lines]);
const LINES_AGREE = 0.01;
const LINES_APART = 0.05;
/** Lines that have to meet the material before two sets that agree are believed: so many leave about 3 %. */
const SURE_HITS = 1_000;
/** With fewer lines than this share of them through its material, a region may be a layer. */
const FEW_LINES = 1 / 20;
/** How closely both surfaces must give a layer's volume, and how much of them may not face each other. */
const LAYER_AGREEMENT = 0.05;
/** Lines that must meet any other region's material for its volume to count as sure. */
const enough = (hits: number, n: number) => hits >= Math.min(n / 10, 300);

/** How much larger than its rough volume a place is taken to be at most, when it is decided which are listed; and how often
 *  that is decided again with the volumes measured closely since. */
export const ROUGH_WITHIN = 1.15;
const MAX_ROUNDS = 8;

/** Samples of a region that tell which solid it lies on, about. */
const VOTES = 300;

/** Line and triangle pairs tested for all regions together, at most; a region past it has no volume. Half as many again
 *  are for checking the volumes. */
const MAX_LINE_WORK = 300_000_000;
/** The pairs whose crossings are held at once: about 64 MB. The lines are worked through in batches of so many. */
const LINE_BATCH = 2_000_000;

interface LineVolume {
  readonly volume: number;
  readonly center: Vec3;
  readonly bbox: Box;
  readonly lines: RegionLines;
  /** Lines that met material, or were left out at a gap. */
  readonly hits: number;
  /** The box they were drawn through. */
  readonly through: Box;
}

/** How far two volumes of one region are apart, as a share of the larger. */
const apartBy = (p: LineVolume, q: LineVolume) => (p.volume === q.volume ? 0 : Math.abs(p.volume - q.volume) / Math.max(p.volume, q.volume));

/** The volume along the lines of both, as many each. */
function meanOf(p: LineVolume, q: LineVolume): LineVolume {
  const volume = (p.volume + q.volume) / 2, lines = { ...p.lines, spacing: p.lines.spacing / Math.SQRT2, count: 2 * p.lines.count, skipped: p.lines.skipped + q.lines.skipped };
  if (!(volume > 0)) return { ...p, lines, hits: p.hits + q.hits };
  const center = p.center.map((x, k) => (x * p.volume + q.center[k]! * q.volume) / (2 * volume)) as unknown as Vec3;
  return { ...p, volume, center, bbox: p.volume === 0 ? q.bbox : q.volume === 0 ? p.bbox : joinedBox(p.bbox, q.bbox), lines, hits: p.hits + q.hits };
}

/** `m`, found along FULL's lines, or the volume along more lines when others through the same box found another.
 *  `sure`: whether two sets of lines agree in the end; null when that took more than `work.left`. */
function checkedVolume(trees: readonly [TriangleTree, TriangleTree], m: LineVolume, side: Side, work: { left: number }): { readonly found: LineVolume; readonly sure: boolean | null } {
  const along = (lines: () => Lines) => lineVolume(trees, m.through, side, lines(), work);
  const other = along(OTHERS);
  if (!other) return { found: m, sure: null };
  let apart = apartBy(m, other), found = apart > LINES_APART ? other : m;
  if (apart <= LINES_AGREE && m.hits >= SURE_HITS) return { found, sure: true };
  for (const [first, second] of CLOSER) {
    const p = along(first), q = p && along(second);
    if (!p || !q) break;
    (found = meanOf(p, q)), (apart = apartBy(p, q));
    if (apart <= 2 * LINES_AGREE && found.hits >= SURE_HITS) break;
  }
  // Two sets of few lines can agree by chance.
  return { found, sure: apart <= LINES_APART && found.hits >= SURE_HITS };
}

/** The volume of the material only `side`'s mesh has inside `region`; null when that takes more than `work.left`. The
 *  region's box is a sample cell wider than the material all round, most of it empty for a small region: the lines are
 *  drawn again through the box the material was found in, while that makes it at least a quarter narrower. When they miss
 *  the material, they are drawn hardly further than `samples` (by `margin`), the box of the region's samples: those are on the
 *  material whether a line met it there or not. */
function regionVolume(trees: readonly [TriangleTree, TriangleTree], region: Box, samples: Box, margin: number, side: Side, along: Lines, work: { left: number }): LineVolume | null {
  if (work.left <= 0) return null;
  const through = (box: Box) => lineVolume(trees, box, side, along, work), tight = inflated(samples, margin);
  const within = (box: Box): Box => ({ min: box.min.map((x, k) => Math.max(x, region.min[k]!)) as unknown as Vec3, max: box.max.map((x, k) => Math.min(x, region.max[k]!)) as unknown as Vec3 });
  let found = through(region);
  if (found && !found.hits) {
    const box = within(tight), again = through(box);
    if (again) [found, region] = [again, box];
  }
  for (let pass = 0; pass < 8 && found && found.volume > 0; pass++) {
    const { bbox: b, hits, lines } = found, across = (x: Box) => [0, 1, 2].reduce((p, k) => (k === lines.axis ? p : p * (x.max[k]! - x.min[k]!)), 1);
    // Few lines leave its ends in doubt: material goes on past the last of them by about the gap between two.
    const past = b.min.map((x, k) => lines.spacing + (3 * (b.max[k]! - x)) / hits);
    let box = within(joinedBox({ min: b.min.map((x, k) => x - past[k]!) as unknown as Vec3, max: b.max.map((x, k) => x + past[k]!) as unknown as Vec3 }, samples));
    if (across(box) > 0.75 * across(region)) break;
    let again = through(box);
    if (again && !again.hits) (box = within(joinedBox(b, tight))), (again = through(box));
    if (!again || !(again.volume > 0)) break;
    [found, region] = [again, box];
  }
  return found;
}

/** regionVolume's one pass, along lines through `region` that run along its shortest side. */
function lineVolume(trees: readonly [TriangleTree, TriangleTree], region: Box, side: Side, { n, across }: Lines, work: { left: number }): LineVolume | null {
  if (work.left <= 0) return null;
  const size = region.max.map((x, k) => x - region.min[k]!) as [number, number, number];
  const axis = size[0] <= size[1] && size[0] <= size[2] ? 0 : size[1] <= size[2] ? 1 : 2;
  const [u, v] = [(axis + 1) % 3, (axis + 2) % 3] as [number, number];
  const [eu, ev] = [size[u]!, size[v]!], [u0, v0] = [region.min[u]!, region.min[v]!];
  const lineU = (k: number) => u0 + ((k + LINE_OFFSET[0]) / n) * eu;
  const lineV = (k: number) => v0 + across[k]! * ev;
  // The triangles the lines can cross, each with the first and last line that can: a range, since the lines are numbered
  // along `u`. `pairs[k]` counts the triangles to test against line k.
  const at: number[] = [], firsts: number[] = [], lasts: number[] = [];
  const pairs = new Float64Array(n + 1);
  let spent = 0, ofA = 0;
  trees.forEach((tree, mesh) => {
    const t = tree.xyz;
    tree.column(region, axis, (o) => {
      const au = t[o + u]!, bu = t[o + 3 + u]!, cu = t[o + 6 + u]!;
      const first = Math.max(0, Math.ceil(((Math.min(au, bu, cu) - u0) / eu) * n - LINE_OFFSET[0])), last = Math.min(n - 1, Math.floor(((Math.max(au, bu, cu) - u0) / eu) * n - LINE_OFFSET[0]));
      spent++;
      if (last < first) return;
      at.push(o), firsts.push(first), lasts.push(last);
      pairs[first]! += 1;
      pairs[last + 1]! -= 1;
      spent += last - first;
    });
    if (mesh === 0) ofA = at.length;
  });
  work.left -= Math.min(spent + n, work.left);
  if (work.left <= 0) return null;
  for (let k = 0; k < n; k++) pairs[k + 1]! += pairs[k]!;

  const own = side === "only_in_a" ? 0 : 1, spacing = Math.sqrt((eu * ev) / n), low = region.min[axis]!, high = region.max[axis]!;
  const found = emptyBox(), moment: [number, number, number] = [0, 0, 0];
  let length = 0, skipped = 0, met = 0;
  const point = (pu: number, pv: number, h: number): [number, number, number] => {
    const p: [number, number, number] = [0, 0, 0];
    (p[u] = pu), (p[v] = pv), (p[axis] = h);
    return p;
  };
  // Where each line of a batch crosses each mesh, going up the axis: into it (+1) where its outward normal points down.
  const hitLine: number[] = [], hitAt: number[] = [], hitMesh: number[] = [], hitSign: number[] = [];
  const stretches: number[] = [];
  for (let from = 0, to = 0; from < n; from = to) {
    let held = pairs[to++]!;
    while (to < n && held + pairs[to]! <= LINE_BATCH) held += pairs[to++]!;
    if (!held) continue;
    hitLine.length = hitAt.length = hitMesh.length = hitSign.length = 0;
    for (let i = 0; i < at.length; i++) {
      const first = Math.max(from, firsts[i]!), last = Math.min(to - 1, lasts[i]!);
      if (last < first) continue;
      const mesh = i < ofA ? 0 : 1, t = trees[mesh]!.xyz, o = at[i]!;
      const au = t[o + u]!, av = t[o + v]!, bu = t[o + 3 + u]!, bv = t[o + 3 + v]!, cu = t[o + 6 + u]!, cv = t[o + 6 + v]!;
      const normal = (bu - au) * (cv - av) - (bv - av) * (cu - au);
      if (normal === 0) continue;
      const lowV = Math.min(av, bv, cv), highV = Math.max(av, bv, cv);
      for (let k = first; k <= last; k++) {
        const pv = lineV(k);
        if (pv < lowV || pv > highV) continue;
        // Watertight edge tests (Woop, Benthin & Wald, JCGT 2013): two triangles get opposite values on the edge they share.
        const pu = lineU(k);
        const ax = au - pu, ay = av - pv, bx = bu - pu, by = bv - pv, cx = cu - pu, cy = cv - pv;
        const wa = cx * by - cy * bx, wb = ax * cy - ay * cx, wc = bx * ay - by * ax;
        if ((wa < 0 || wb < 0 || wc < 0) && (wa > 0 || wb > 0 || wc > 0)) continue;
        const det = wa + wb + wc;
        if (det === 0) continue;
        hitLine.push(k - from), hitAt.push((wa * t[o + axis]! + wb * t[o + 3 + axis]! + wc * t[o + 6 + axis]!) / det), hitMesh.push(mesh), hitSign.push(normal < 0 ? 1 : -1);
      }
    }
    // The hits line by line, each line's going up.
    const startOf = new Uint32Array(to - from + 1);
    for (const k of hitLine) startOf[k + 1]!++;
    for (let k = 0; k < to - from; k++) startOf[k + 1]! += startOf[k]!;
    const byLine = new Uint32Array(hitLine.length), next = startOf.slice();
    hitLine.forEach((k, h) => (byLine[next[k]!++] = h));
    for (let k = from; k < to; k++) {
      const hits = byLine.subarray(startOf[k - from]!, startOf[k - from + 1]!);
      if (!hits.length) continue;
      hits.sort((p, q) => hitAt[p]! - hitAt[q]! || p - q);
      const depth = [0, 0], lastAt = [NaN, NaN], lastSign = [0, 0];
      let before = -Infinity;
      stretches.length = 0;
      for (const h of hits) {
        const height = hitAt[h]!, mesh = hitMesh[h]!, sign = hitSign[h]!;
        // What rounding can put between two crossings at one height: anything longer is material.
        const eps = 1e-12 * (1 + Math.abs(height));
        // A line through an edge or corner several triangles share crosses there once.
        if (lastSign[mesh] === sign && Math.abs(height - lastAt[mesh]!) <= eps) continue;
        if (depth[own]! > 0 && depth[1 - own]! <= 0) {
          const s0 = Math.max(before, low), s1 = Math.min(height, high);
          if (s1 - s0 > eps) stretches.push(s0, s1);
        }
        depth[mesh]! += sign;
        (lastAt[mesh] = height), (lastSign[mesh] = sign);
        before = height;
      }
      if (depth[0] !== 0 || depth[1] !== 0) {
        skipped++;
        continue;
      }
      if (stretches.length) met++;
      const pu = lineU(k), pv = lineV(k);
      for (let s = 0; s < stretches.length; s += 2) {
        const [s0, s1] = [stretches[s]!, stretches[s + 1]!];
        length += s1 - s0;
        const middle = point(pu, pv, (s0 + s1) / 2);
        for (let c = 0; c < 3; c++) moment[c]! += middle[c]! * (s1 - s0);
        grow(found, ...point(Math.max(pu - spacing / 2, u0), Math.max(pv - spacing / 2, v0), s0));
        grow(found, ...point(Math.min(pu + spacing / 2, u0 + eu), Math.min(pv + spacing / 2, v0 + ev), s1));
      }
    }
  }
  const lines = { axis, spacing, count: n, skipped };
  if (!(length > 0)) return { volume: 0, center: [0, 0, 0], bbox: region, lines, hits: skipped, through: region };
  return { volume: (length * eu * ev) / n, center: moment.map((x) => x / length) as unknown as Vec3, bbox: found as Box, lines, hits: met + skipped, through: region };
}

/** A mesh's triangles as a tree. */
export const treeOf = (mesh: CompareMesh, search?: SearchWork): TriangleTree => new TriangleTree(trianglesOf(mesh).xyz, search);

/** Compares the closed meshes `a` and `b`, in one frame. */
export function compareMeshes(a: CompareMesh, b: CompareMesh, o: CompareMeshOptions): MeshComparison {
  const ta = trianglesOf(a), tb = trianglesOf(b);
  const oriented = o.closed[0] && o.closed[1];
  // Only closed meshes have an inside to integrate over.
  const measure = o.measure && oriented;
  const sharedA = sharedTriangles(ta, tb, oriented), sharedB = sharedTriangles(tb, ta, oriented);
  const h = Math.max(spacingFor(ta, sharedA, o.spacing, o.maxPoints), spacingFor(tb, sharedB, o.spacing, o.maxPoints));
  const search = { left: o.maxSearch ?? MAX_SEARCH_WORK }, treeA = new TriangleTree(ta.xyz, search), treeB = new TriangleTree(tb.xyz, search);
  const all = emptyBox();
  for (const t of [ta, tb]) for (let i = 0; i < t.xyz.length; i += 3) grow(all, t.xyz[i]!, t.xyz[i + 1]!, t.xyz[i + 2]!);
  const cap = Math.max(1, Math.hypot(all.max[0] - all.min[0], all.max[1] - all.min[1], all.max[2] - all.min[2]));
  // The rims of one that are not the other's, where a mesh is not closed.
  const [rimsA, rimsB] = [o.closed[0] ? new Float64Array(0) : rims(ta), o.closed[1] ? new Float64Array(0) : rims(tb)];
  const without = (own: Float64Array, others: Float64Array) => {
    const tree = new TriangleTree(others, search), at = (e: number) => [0, 1, 2].map((k) => own[e + k]!) as [number, number, number];
    const on = (e: number) => [at(e), at(e + 3), at(e).map((x, k) => (x + at(e + 3)[k]!) / 2) as [number, number, number]].every((p) => tree.nearest(...p) <= o.tolerance);
    return own.filter((_, i) => !on(i - (i % 9)));
  };
  const finerA = lowWalls(ta, sharedA, treeA, tb, sharedB, h, o, o.closed[0], without(rimsB, rimsA)), finerB = lowWalls(tb, sharedB, treeB, ta, sharedA, h, o, o.closed[1], without(rimsA, rimsB));
  const da = deviate(ta, sharedA, treeA, treeB, h, finerA, o, cap), db = deviate(tb, sharedB, treeB, treeA, h, finerB, o, cap);
  const pts = sided(da.strayed, db.strayed, treeA, treeB, o.closed);
  // Samples on one surface are at most `h` apart, and the two surfaces at a region's rim come within the tolerance of each
  // other: cells of that size keep a region together.
  const cell = Math.max(h, 3 * o.tolerance, 1e-6);
  const surfaceOf = (group: readonly number[]) => {
    const box = emptyBox(), area = [0, 0], faces = [new Map<number, number>(), new Map<number, number>()];
    const layer = [0, 0], moment = [0, 0, 0];
    let max = -1, at: Vec3 = [0, 0, 0], sampled = 0;
    for (const i of group) {
      const [x, y, z, d, w] = [pts.at[5 * i]!, pts.at[5 * i + 1]!, pts.at[5 * i + 2]!, pts.at[5 * i + 3]!, pts.at[5 * i + 4]!];
      const m = pts.ofB[i]!;
      area[m]! += pts.over[i]!;
      sampled += w;
      layer[m]! += w * d;
      [x, y, z].forEach((v, k) => (moment[k]! += w * d * v));
      const face = (m ? tb : ta).face[pts.triangle[i]!]!;
      faces[m]!.set(face, (faces[m]!.get(face) ?? 0) + w);
      grow(box, x, y, z);
      if (d > max) (max = d), (at = [x, y, z]);
    }
    const ordered = faces.map((f) => [...f].sort((p, q) => q[1] - p[1] || p[0] - q[0]).map(([k]) => k));
    return { side: (pts.onlyInB[group[0]!] ? "only_in_b" : "only_in_a") as Side, box: box as Box, area, sampled, faces: ordered, weight: layer[0]! + layer[1]!, layer, moment, max, at, group };
  };
  const found = clusters(pts, cell).map(surfaceOf);
  const said = (f: ReturnType<typeof surfaceOf>): RegionSurface => ({ areaA: f.area[0]!, areaB: f.area[1]!, sampled: f.sampled, maxDeviation: f.max, at: f.at, facesA: f.faces[0]!, facesB: f.faces[1]! });
  // Which to list: the largest by volume, roughly, or by the volume the surfaces suggest (area × distance).
  found.sort((p, q) => q.weight - p.weight || q.max - p.max);
  const volumeOf = (f: (typeof found)[number], along: Lines, work: { left: number }) => regionVolume([treeA, treeB], inflated(f.box, cell), f.box, Math.max(o.tolerance, Math.max(...f.box.max.map((x, k) => x - f.box.min[k]!)) / 20), f.side, along, work);
  const rough = new Map<(typeof found)[number], LineVolume | null>(), fine = new Map<(typeof found)[number], LineVolume | null>();
  if (measure && found.length > o.maxRegions) {
    const work = { left: MAX_LINE_WORK / 10 };
    const rows = new Set<(typeof found)[number]>();
    for (const f of found) {
      const m = volumeOf(f, ROUGH(), work), again = m && lineVolume([treeA, treeB], m.through, f.side, OTHERS_ROUGH(), work);
      rough.set(f, m);
      if (m && again && apartBy(m, again) > ROUGH_WITHIN - 1) rows.add(f);
    }
    // One the few lines hardly met, or found unlike volumes for, may be larger than any other: it is measured with as many
    // as a listed one, while there is time.
    const more = { left: MAX_LINE_WORK / 2 };
    for (const f of found) {
      const m = rough.get(f);
      const closer = m && (rows.has(f) || !enough(m.hits, m.lines.count)) ? volumeOf(f, FULL(), more) : null;
      if (closer) fine.set(f, closer);
    }
  }
  // Whether a region is a layer: from nearly all of each surface the other lies straight ahead, as far as it is away.
  const thin = new Map<(typeof found)[number], boolean>();
  const isLayer = (f: (typeof found)[number], m: LineVolume): boolean => {
    if (m.hits >= FEW_LINES * m.lines.count) return false;
    if (!thin.has(f)) thin.set(f, isThin(f));
    return thin.get(f)!;
  };
  const isThin = (f: (typeof found)[number]): boolean => {
    if (!(f.weight > 0) || Math.abs(f.layer[0]! - f.layer[1]!) > LAYER_AGREEMENT * Math.max(...f.layer)) return false;
    let straight = 0;
    for (const i of f.group) {
      const [x, y, z, d, w] = [pts.at[5 * i]!, pts.at[5 * i + 1]!, pts.at[5 * i + 2]!, pts.at[5 * i + 3]!, pts.at[5 * i + 4]!];
      if (!(w > 0)) continue;
      const isB = pts.ofB[i] === 1, n = normalAt((isB ? tb : ta).xyz, 9 * pts.triangle[i]!), s = (pts.onlyInB[i] === 1) === isB ? -d : d;
      if ((isB ? treeA : treeB).nearest(x + s * n[0], y + s * n[1], z + s * n[2]) <= d / 10) straight += w * d;
    }
    return straight >= (1 - LAYER_AGREEMENT) * f.weight;
  };
  const regionOf = (f: (typeof found)[number], m: LineVolume | null): MeshRegion => {
    const middle = f.box.min.map((x, k) => (x + f.box.max[k]!) / 2) as unknown as Vec3;
    // Too few lines meet a rim that narrow to tell its volume, but what they tell must not speak against its surface's.
    const sure = checked.get(f), layer = m !== null && !sure && Math.abs(f.weight / 2 - m.volume) <= (LINES_APART + 3 / Math.sqrt(Math.max(1, m.hits))) * Math.max(f.weight / 2, m.volume) && isLayer(f, m);
    // The lines can miss a part too narrow for them, but what strays belongs to it all the same.
    const measured = layer ? { volume: f.weight / 2, center: f.moment.map((x) => x / f.weight) as unknown as Vec3, bbox: f.box } : m && m.volume > 0 ? { volume: m.volume, center: m.center, bbox: joinedBox(m.bbox, f.box) } : { volume: null, center: middle, bbox: f.box };
    const among = (boxes: readonly Box[], pad: number, on?: (x: number, y: number, z: number) => boolean) => {
      // From every region of the side: sampling may have put some of it in a neighbour.
      const near = found.filter((g) => g.side === f.side && boxes.some((b) => [0, 1, 2].every((k) => g.box.max[k]! >= b.min[k]! - pad && g.box.min[k]! <= b.max[k]! + pad)));
      const own = near.flatMap((g) => g.group.filter((i) => inOne(boxes, pad, pts.at, 5 * i) && (!on || on(pts.at[5 * i]!, pts.at[5 * i + 1]!, pts.at[5 * i + 2]!))));
      return own.length ? said(surfaceOf(own)) : null;
    };
    const nearestTo = (solids: readonly ((x: number, y: number, z: number) => number)[]) => {
      const areas = solids.map(() => 0), step = Math.max(1, Math.floor(f.group.length / VOTES));
      for (let g = 0; g < f.group.length; g += step) {
        const i = 5 * f.group[g]!, far = solids.map((d) => d(pts.at[i]!, pts.at[i + 1]!, pts.at[i + 2]!));
        // A corner stands for no area, but tells where there is nothing else.
        areas[far.indexOf(Math.min(...far))]! += pts.at[i + 4]! + 1e-9;
      }
      return areas;
    };
    return { side: f.side, ...measured, ...said(f), among, nearestTo, rough: !fine.get(f) || (!layer && sure === null), sparse: m !== null && !layer && (sure === false || !enough(m.hits, m.lines.count)), hits: m?.hits ?? 0, lines: m?.lines ?? { axis: 0, spacing: 0, count: 0, skipped: 0 } };
  };
  /** The listed regions whose volumes were checked, and what came of it. */
  const checked = new Map<(typeof found)[number], boolean | null>();
  if (measure) {
    const work = { left: MAX_LINE_WORK }, checks = { left: MAX_LINE_WORK / 2 };
    // Without a volume, as when there are too many to measure: what the surfaces suggest, no more than the box holds.
    const about = (f: (typeof found)[number]) => (fine.get(f) ?? rough.get(f))?.volume ?? Math.min(f.weight / 2, [0, 1, 2].reduce((v, k) => v * (f.box.max[k]! - f.box.min[k]!), 1));
    // Every place listed is measured closely, and so is one the rough volumes only just leave out: until the list holds.
    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (found.length > o.maxRegions) found.sort((p, q) => about(q) - about(p));
      const listed = found.slice(0, o.maxRegions), least = Math.min(...listed.map(about));
      const open = [...listed, ...found.slice(o.maxRegions).filter((f) => !fine.has(f) && about(f) * ROUGH_WITHIN > least).slice(0, o.maxRegions)].filter((f) => !fine.has(f));
      const unchecked = listed.filter((f) => !checked.has(f));
      if (!open.length && !unchecked.length) break;
      for (const f of open) fine.set(f, volumeOf(f, FULL(), work));
      for (const f of unchecked) {
        const m = fine.get(f), r = m && checkedVolume([treeA, treeB], m, f.side, checks);
        if (r) fine.set(f, r.found);
        checked.set(f, r ? r.sure : null);
      }
    }
  }
  const volumeFound = (f: (typeof found)[number]) => fine.get(f) ?? rough.get(f) ?? null;
  const regions = found.slice(0, o.maxRegions).map((f) => regionOf(f, volumeFound(f)));
  if (measure) regions.sort((p, q) => (q.volume ?? -1) - (p.volume ?? -1) || q.maxDeviation - p.maxDeviation);
  const rest = found.slice(o.maxRegions).map((f) => regionOf(f, volumeFound(f)));
  const coarse = Math.max(...[finerA, finerB].map((f) => (f && f.size > o.tolerance ? f.size : 0)));
  const betweenIn = (boxes: readonly Box[], pad: number) => Math.max(...[da.agreed, db.agreed].map((at) => {
    let v = 0;
    for (let i = 0; i < at.length; i += 4) if (inOne(boxes, pad, at, i)) v += at[i + 3]!;
    return v;
  }));
  return { aToB: da.deviation, bToA: db.deviation, regions, rest, spacing: h, coarseAtLowWalls: coarse || null, between: Math.max(da.between, db.between), betweenIn, undecided: apartFrom(pts, da.nearly.concat(db.nearly), 2 * cell) };
}

/** The volume a closed mesh encloses (divergence theorem, about its first corner, or `about`: only an open one's depends
 *  on the place). */
export function enclosedVolume({ positions: p, indices }: CompareMesh, about?: Vec3): number {
  const o = 3 * (indices[0] ?? 0);
  const [ox, oy, oz] = about ?? [p[o] ?? 0, p[o + 1] ?? 0, p[o + 2] ?? 0];
  let six = 0;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const [i, j, k] = [3 * indices[t]!, 3 * indices[t + 1]!, 3 * indices[t + 2]!];
    const ax = p[i]! - ox, ay = p[i + 1]! - oy, az = p[i + 2]! - oz, bx = p[j]! - ox, by = p[j + 1]! - oy, bz = p[j + 2]! - oz, cx = p[k]! - ox, cy = p[k + 1]! - oy, cz = p[k + 2]! - oz;
    six += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return six / 6;
}

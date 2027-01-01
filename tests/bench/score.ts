// How far one solid is from another, for BenchCAD's parts (docs/plans/2026-12-21-benchcad-corpus.md, "The checks"):
// shared by the corpus's tests (tests/bench/checks.ts) and, later, the agent benchmark (step B4). It asks the kernel for
// booleans on bodies of its own, so a recorded design never holds a reference body. Test code, not a command: the command
// is `inspect.compare` (src/ops/commands/inspect.compare.ts), which says where two bodies differ rather than score them.
//
// Three measures, because each alone misleads:
//   exactIou     the kernel's booleans, the parts where they stand: the tests' measure. OCCT's booleans sometimes answer
//                a valid, wrong solid (an empty intersection of two bolts that differ by a slot), so an answer below 1 is
//                held to the other two booleans, and every answer to gridIou.
//   gridIou      sample points on a grid, in or out by the parts' triangles: coarse, but no boolean is involved.
//   benchcadIou  BenchCAD's own number: each part scaled to its own bounding box, 64 voxels a side, every voxel the
//                surface touches counted as solid. It forgives position and size and flatters or punishes thin walls, so
//                no test passes on it; it is what BenchCAD's records and leaderboards hold.

import type { Kernel } from "../../src/kernel/kernel.js";
import type { Body, Measures, Vec3 } from "../../src/kernel/types.js";

/** A STEP file's closed solid, or its separate solids as one body. */
export interface Reference {
  readonly body: Body;
  readonly measures: Measures;
}

/** Reads a BenchCAD STEP file: exactly one closed solid with a volume, or an error saying what it holds. A part that is
 *  `pieces` solids apart from each other (a part copied beside itself) is read as one body, as NuoCAD's join leaves it. */
export function readReference(kernel: Kernel, bytes: Uint8Array, pieces = 1): Reference {
  const { shapes, leftOut } = kernel.take({ op: "readStep", file: bytes, up: "z", frame: "file" });
  if (shapes.length !== pieces || leftOut) throw new Error(`the file holds ${shapes.length} bodies and ${leftOut} loose faces and edges, not ${pieces === 1 ? "one solid" : `${pieces} solids`}`);
  const [first, ...rest] = shapes.map((s) => ({ body: s.body, faceRoles: [] }));
  const joined = rest.length ? kernel.take({ op: "boolean", operation: "join", target: first!, tools: rest }) : null;
  if (joined && joined.pieces !== pieces) throw new Error(`the file's ${pieces} solids join to ${joined.pieces}`);
  const body = joined ? joined.body! : first!.body;
  const measures = kernel.take({ op: "measure", body });
  if (!measures.closed || !(measures.volume_mm3! > 0)) throw new Error("the file's body is no closed solid with a volume");
  return { body, measures };
}

/** The exact intersection over union of two solids where they stand. */
export interface Iou {
  readonly iou: number;
  /** The volume of `a` outside `b`, and of `b` outside `a`, in mm³. */
  readonly extra: number;
  readonly missing: number;
}

/** At this IoU two parts are one shape (the plan's check 3). */
export const SAME_IOU = 1 - 1e-6;

/** How far gridIou may lie from a right exact answer: 0.009 at most on the 334 of BenchCAD's records whose booleans agree
 *  (2026-12-22). */
const GRID_ERROR = 0.02;

/** Lines a side for the quick look at an answer of one shape: a tenth of a second for both parts of a case. */
const QUICK_GRID = 50;

/** How far that look may lie from 1 for the answer to be believed without the cuts. Two bodies of one shape have the same
 *  triangles, or nearly: 5e-8 at most on the core cases (2026-12-22). */
const QUICK_ERROR = 1e-3;

/** The exact IoU of `a` and `b` by the kernel's booleans, or an error when they fail or contradict each other or the
 *  sample points. An answer of one shape (SAME_IOU) is held to a coarse grid of sample points only: an intersection that
 *  hands back one of its operands says the same of two parts of equal volume. */
export function exactIou(kernel: Kernel, a: Body, b: Body): Iou {
  const va = kernel.take({ op: "measure", body: a }).volume_mm3!, vb = kernel.take({ op: "measure", body: b }).volume_mm3!;
  const slack = 1e-6 * Math.max(va, vb);
  const roled = (body: Body) => ({ body, faceRoles: kernel.take({ op: "topology", body }).faces.map((f) => f.role) });
  /** The volume two bodies leave by a boolean, or null where the kernel fails. */
  const left = (operation: "intersect" | "cut", x: Body, y: Body): number | null => {
    try {
      const { body } = kernel.take({ op: "boolean", operation, target: roled(x), tools: [roled(y)] });
      return body ? kernel.take({ op: "measure", body }).volume_mm3 : 0;
    } catch {
      return null;
    }
  };
  const iouOf = (common: number): Iou => ({ iou: common / (va + vb - common), extra: va - common, missing: vb - common });
  const common = left("intersect", a, b);
  if (common !== null && common <= Math.min(va, vb) + slack && iouOf(common).iou >= SAME_IOU && gridIou(kernel, a, b, QUICK_GRID) >= 1 - QUICK_ERROR) return iouOf(common);
  // The volume in common, said three ways; two that agree, and with the sample points too, are believed.
  const extra = left("cut", a, b), missing = left("cut", b, a);
  const said = [common, extra === null ? null : va - extra, missing === null ? null : vb - missing].filter((v) => v !== null && v >= -slack && v <= Math.min(va, vb) + slack) as number[];
  const agreed = said.find((v, i) => said.some((w, j) => j > i && Math.abs(v - w) <= slack));
  const grid = gridIou(kernel, a, b);
  if (agreed === undefined) throw new Error(`the kernel's booleans disagree on the volume in common (${said.join(", ") || "all failed"} mm³); by sample points the IoU is ${grid.toFixed(3)}`);
  const found = iouOf(agreed);
  if (Math.abs(found.iou - grid) > GRID_ERROR) throw new Error(`the kernel's booleans answer an IoU of ${found.iou.toFixed(4)}, the sample points ${grid.toFixed(4)}: the booleans are wrong`);
  return found;
}

/** A body's triangles: xyz per vertex, three vertex indices per triangle. */
interface Mesh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

/** The deviation BenchCAD tessellates with, in mm. */
const TESSELLATION_MM = 0.05;
const meshOf = (kernel: Kernel, body: Body): Mesh => kernel.take({ op: "tessellate", body, purpose: "display", tolerance: TESSELLATION_MM });

function boxOf(positions: ArrayLike<number>): { min: Vec3; max: Vec3 } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    min[i % 3] = Math.min(min[i % 3]!, positions[i]!);
    max[i % 3] = Math.max(max[i % 3]!, positions[i]!);
  }
  return { min: min as unknown as Vec3, max: max as unknown as Vec3 };
}

/** The IoU of two bodies where they stand, by sample points: `n` × `n` lines along Z over the box round both, the length
 *  of each inside a part read from where it crosses the part's triangles. */
export function gridIou(kernel: Kernel, a: Body, b: Body, n = 200): number {
  const meshes = [meshOf(kernel, a), meshOf(kernel, b)];
  const boxes = meshes.map((m) => boxOf(m.positions));
  const lo = [0, 1].map((i) => Math.min(boxes[0]!.min[i]!, boxes[1]!.min[i]!));
  const step = [0, 1].map((i) => (Math.max(boxes[0]!.max[i]!, boxes[1]!.max[i]!) - lo[i]!) / n);
  // Off the grid's middle by an odd part of a step, so no line runs along a wall or through a vertex; another part on each
  // axis, or the lines on the box's diagonal would run through the edge between a rectangle's two triangles and cross both.
  const off = [0.4871, 0.5239];
  const at = (axis: number, k: number) => lo[axis]! + (k + off[axis]!) * step[axis]!;
  const crossings = meshes.map(({ positions: p, indices }) => {
    const lines: number[][] = Array.from({ length: n * n }, () => []);
    for (let t = 0; t < indices.length; t += 3) {
      const [i, j, k] = [indices[t]! * 3, indices[t + 1]! * 3, indices[t + 2]! * 3];
      const [x0, y0, x1, y1, x2, y2] = [p[i]!, p[i + 1]!, p[j]!, p[j + 1]!, p[k]!, p[k + 1]!];
      const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (area === 0) continue;
      const first = (axis: number, v: number) => Math.max(0, Math.floor((v - lo[axis]!) / step[axis]! - off[axis]!));
      for (let u = first(0, Math.min(x0, x1, x2)); u < n && at(0, u) <= Math.max(x0, x1, x2); u++) {
        for (let v = first(1, Math.min(y0, y1, y2)); v < n && at(1, v) <= Math.max(y0, y1, y2); v++) {
          const [x, y] = [at(0, u), at(1, v)];
          const w1 = ((x - x0) * (y2 - y0) - (x2 - x0) * (y - y0)) / area;
          const w2 = ((x1 - x0) * (y - y0) - (x - x0) * (y1 - y0)) / area;
          if (w1 < 0 || w2 < 0 || w1 + w2 > 1) continue;
          lines[u * n + v]!.push(p[i + 2]! + w1 * (p[j + 2]! - p[i + 2]!) + w2 * (p[k + 2]! - p[i + 2]!));
        }
      }
    }
    for (const line of lines) line.sort((x, y) => x - y);
    return lines;
  });
  let common = 0, whole = 0;
  for (let l = 0; l < n * n; l++) {
    const [p, q] = [crossings[0]![l]!, crossings[1]![l]!];
    // A line that meets a part an odd number of times grazed an edge: left out of both.
    if (p.length % 2 || q.length % 2) continue;
    const inside = (c: readonly number[]) => c.reduce((sum, z, i) => sum + (i % 2 ? z : -z), 0);
    let both = 0;
    for (let i = 0; i < p.length; i += 2) for (let j = 0; j < q.length; j += 2) both += Math.max(0, Math.min(p[i + 1]!, q[j + 1]!) - Math.max(p[i]!, q[j]!));
    common += both;
    whole += inside(p) + inside(q) - both;
  }
  return whole > 0 ? common / whole : 0;
}

/** BenchCAD's IoU of two bodies, as its records hold it (`iou_step_vs_step` in benchcad_core/scoring/iou.py at 83883c84,
 *  re-implemented from reading, with trimesh's voxelisation by subdivision): each part is moved and scaled so its own
 *  bounding box is centred and its longest side is 1, a voxel of 1/64 is solid where the surface touches it or closes it
 *  in, and the two grids are laid centre on centre. */
export function benchcadIou(kernel: Kernel, a: Body, b: Body): number {
  const [x, y] = [voxels(meshOf(kernel, a)), voxels(meshOf(kernel, b))];
  let common = 0, either = 0;
  for (let i = 0; i < x.length; i++) {
    common += x[i]! & y[i]!;
    either += x[i]! | y[i]!;
  }
  return either ? common / either : 0;
}

const PITCH = 1 / 64;
/** BenchCAD's grid: 64 voxels and 2 on each side. */
const GRID = 68;

/** BenchCAD's voxels of a mesh: a GRID³ array of 0 and 1. */
function voxels({ positions, indices }: Mesh): Uint8Array {
  const { min, max } = boxOf(positions);
  const longest = Math.max(...min.map((v, i) => max[i]! - v));
  // In voxels: the point (0.5, 0.5, 0.5) is the box's centre; voxel k is centred on k (trimesh rounds to the nearest).
  const p = Float64Array.from(positions, (v, i) => ((v - (min[i % 3]! + max[i % 3]!) / 2) / longest + 0.5) / PITCH);
  // The surface's voxels start at the voxel of the box's low corner, and the grid is centred by how many it spans.
  const box = boxOf(p);
  const first = box.min.map(roundEven), size = box.max.map((v, i) => roundEven(v) - first[i]! + 1);
  const offset = size.map((s) => Math.max(0, Math.floor((GRID - s) / 2)));
  const at = (i: number, j: number, k: number) => (i * GRID + j) * GRID + k;
  const grid = new Uint8Array(GRID ** 3);
  const [ox, oy, oz] = [0, 1, 2].map((d) => offset[d]! - first[d]!) as [number, number, number];
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t]! * 3, indices[t + 1]! * 3, indices[t + 2]! * 3];
    const side = (u: number, v: number) => Math.hypot(p[u]! - p[v]!, p[u + 1]! - p[v + 1]!, p[u + 2]! - p[v + 2]!);
    // trimesh halves a triangle's sides until none is longer than half a voxel and takes the corners: a lattice of 2^k
    // steps a side.
    let n = 1;
    for (let longest = Math.max(side(a, b), side(b, c), side(c, a)); longest / n > 0.5; ) n *= 2;
    const [ux, uy, uz] = [(p[b]! - p[a]!) / n, (p[b + 1]! - p[a + 1]!) / n, (p[b + 2]! - p[a + 2]!) / n];
    const [vx, vy, vz] = [(p[c]! - p[a]!) / n, (p[c + 1]! - p[a + 1]!) / n, (p[c + 2]! - p[a + 2]!) / n];
    for (let r = 0; r <= n; r++) {
      for (let s = 0; s <= n - r; s++) {
        const x = roundEven(p[a]! + r * ux + s * vx), y = roundEven(p[a + 1]! + r * uy + s * vy), z = roundEven(p[a + 2]! + r * uz + s * vz);
        grid[at(x + ox, y + oy, z + oz)] = 1;
      }
    }
  }
  // Filled: what the outside cannot reach through faces of empty voxels is inside.
  const outside = new Uint8Array(GRID ** 3);
  const queue = [0];
  outside[0] = 1;
  while (queue.length) {
    const v = queue.pop()!;
    const [i, j, k] = [Math.floor(v / GRID ** 2), Math.floor(v / GRID) % GRID, v % GRID];
    for (const [x, y, z] of [[i - 1, j, k], [i + 1, j, k], [i, j - 1, k], [i, j + 1, k], [i, j, k - 1], [i, j, k + 1]] as const) {
      if (x < 0 || y < 0 || z < 0 || x >= GRID || y >= GRID || z >= GRID) continue;
      const w = at(x, y, z);
      if (grid[w] || outside[w]) continue;
      outside[w] = 1;
      queue.push(w);
    }
  }
  return outside.map((o) => 1 - o);
}

/** Rounds as numpy does: a half to the even neighbour. */
function roundEven(v: number): number {
  const r = Math.round(v);
  return Math.abs(v % 1) === 0.5 && r % 2 ? r - 1 : r;
}

// What a shell's cavity must be, worked out from the body: whether there is room for one at all (hasRoom), and the material
// a shell should have hollowed out and did not (solidBehindWalls): points a wall's thickness behind the walls, many enough
// that a room OCCT left solid holds some. Worked out on triangles, in plain arithmetic: asking OCCT for as many distances
// takes seconds. What it answers are suspects, which the caller confirms on the shapes themselves.

import type { Vec3 } from "./types.js";

/** A face's triangles, nine coordinates each, wound so that their normals point out of the solid. */
export type FaceTriangles = Float64Array;

/** The most points taken on the walls together, about. */
const MOST_SAMPLES = 3000;
/** The most suspects answered: each costs the caller some exact distances. */
const MOST_SUSPECTS = 400;
/** A direction no face or edge of a drawn part runs along, for the ray that counts crossings. */
const RAY: Vec3 = [0.5377, 0.2718, 0.7981];

/** The area of a face's triangles, and what they add to the volume the solid's faces enclose. */
export function measureTriangles(f: FaceTriangles): { area: number; volume: number } {
  let area = 0, volume = 0;
  for (let i = 0; i < f.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = f.subarray(i, i + 9) as unknown as [number, number, number, number, number, number, number, number, number];
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay), ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az), nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    area += Math.hypot(nx, ny, nz) / 2;
    volume += (ax * nx + ay * ny + az * nz) / 6;
  }
  return { area, volume };
}

/** The square of the distance from a point to triangle `i` of `f` (Ericson, Real-Time Collision Detection, 5.1.5). */
function squaredDistance(f: FaceTriangles, i: number, px: number, py: number, pz: number): number {
  const ax = f[i]!, ay = f[i + 1]!, az = f[i + 2]!;
  const abx = f[i + 3]! - ax, aby = f[i + 4]! - ay, abz = f[i + 5]! - az, acx = f[i + 6]! - ax, acy = f[i + 7]! - ay, acz = f[i + 8]! - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const to = (v: number, w: number): number => {
    const x = apx - v * abx - w * acx, y = apy - v * aby - w * acy, z = apz - v * abz - w * acz;
    return x * x + y * y + z * z;
  };
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return to(0, 0);
  const ab2 = abx * abx + aby * aby + abz * abz, ac2 = acx * acx + acy * acy + acz * acz, bc = abx * acx + aby * acy + abz * acz;
  const d3 = d1 - ab2, d4 = d2 - bc;
  if (d3 >= 0 && d4 <= d3) return to(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return to(d1 / (d1 - d3), 0);
  const d5 = d1 - bc, d6 = d2 - ac2;
  if (d6 >= 0 && d5 <= d6) return to(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return to(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return to(1 - w, w);
  }
  const sum = va + vb + vc;
  return sum > 0 ? to(vb / sum, vc / sum) : Math.min(to(0, 0), to(1, 0), to(0, 1));
}

/** Faces with their boxes, so that most are passed over without a look at their triangles. */
class Faces {
  private readonly boxes: readonly (readonly [number, number, number, number, number, number])[];

  constructor(private readonly faces: readonly FaceTriangles[]) {
    this.boxes = faces.map((f) => {
      const b: [number, number, number, number, number, number] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let i = 0; i < f.length; i++) (b[i % 3] = Math.min(b[i % 3]!, f[i]!)), (b[(i % 3) + 3] = Math.max(b[(i % 3) + 3]!, f[i]!));
      return b;
    });
  }

  /** Whether some triangle lies nearer to the point than `reach`. */
  within([x, y, z]: Vec3, reach: number): boolean {
    const most = reach * reach;
    return this.faces.some((f, k) => {
      const b = this.boxes[k]!;
      const dx = Math.max(0, b[0] - x, x - b[3]), dy = Math.max(0, b[1] - y, y - b[4]), dz = Math.max(0, b[2] - z, z - b[5]);
      if (dx * dx + dy * dy + dz * dz >= most) return false;
      for (let i = 0; i < f.length; i += 9) if (squaredDistance(f, i, x, y, z) < most) return true;
      return false;
    });
  }

  /** How far the point lies from the nearest triangle. */
  distance([x, y, z]: Vec3): number {
    let least = Infinity;
    const near = this.boxes.map((b, k) => ({ k, d: Math.max(0, b[0] - x, x - b[3]) ** 2 + Math.max(0, b[1] - y, y - b[4]) ** 2 + Math.max(0, b[2] - z, z - b[5]) ** 2 })).sort((p, q) => p.d - q.d);
    for (const { k, d } of near) {
      if (d >= least) break;
      const f = this.faces[k]!;
      for (let i = 0; i < f.length; i += 9) least = Math.min(least, squaredDistance(f, i, x, y, z));
    }
    return Math.sqrt(least);
  }

  /** Whether the point lies inside the solid the faces close: a ray from it crosses them an odd number of times. */
  holds([x, y, z]: Vec3): boolean {
    const [dx, dy, dz] = RAY;
    let crossings = 0;
    this.faces.forEach((f, k) => {
      const b = this.boxes[k]!;
      if (x > b[3] || y > b[4] || z > b[5]) return; // the ray only climbs
      for (let i = 0; i < f.length; i += 9) {
        const ax = f[i]!, ay = f[i + 1]!, az = f[i + 2]!;
        const e1x = f[i + 3]! - ax, e1y = f[i + 4]! - ay, e1z = f[i + 5]! - az, e2x = f[i + 6]! - ax, e2y = f[i + 7]! - ay, e2z = f[i + 8]! - az;
        const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
        const det = e1x * hx + e1y * hy + e1z * hz;
        if (det === 0) continue;
        const sx = x - ax, sy = y - ay, sz = z - az;
        const u = (sx * hx + sy * hy + sz * hz) / det;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) / det;
        if (v < 0 || u + v > 1) continue;
        if ((e2x * qx + e2y * qy + e2z * qz) / det > 0) crossings++;
      }
    });
    return crossings % 2 === 1;
  }
}

/** Points spread evenly over some of a body's faces, half a thickness apart, or as near as the budget goes on a large body. */
function* spreadOver(body: readonly FaceTriangles[], walls: readonly number[], t: number): Generator<{ at: Vec3; normal: Vec3 }> {
  const triangles: { a: Vec3; ab: Vec3; ac: Vec3; normal: Vec3; area: number }[] = [];
  for (const k of walls) {
    const f = body[k]!;
    for (let i = 0; i < f.length; i += 9) {
      const a: Vec3 = [f[i]!, f[i + 1]!, f[i + 2]!];
      const ab: Vec3 = [f[i + 3]! - a[0], f[i + 4]! - a[1], f[i + 5]! - a[2]], ac: Vec3 = [f[i + 6]! - a[0], f[i + 7]! - a[1], f[i + 8]! - a[2]];
      const n: Vec3 = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
      const twice = Math.hypot(...n);
      if (twice > 0) triangles.push({ a, ab, ac, normal: [n[0] / twice, n[1] / twice, n[2] / twice], area: twice / 2 });
    }
  }
  const area = triangles.reduce((s, x) => s + x.area, 0);
  const each = Math.max((t * t) / 4, area / MOST_SAMPLES);
  let owed = 0.5, n = 0;
  for (const { a, ab, ac, normal, area: own } of triangles) {
    for (owed += own / each; owed >= 1; owed--) {
      // The R2 sequence (Roberts, 2018), folded into the triangle: even without a grid's lines, and the same every run.
      n++;
      let u = (0.5 + n * 0.7548776662466927) % 1, v = (0.5 + n * 0.5698402909980532) % 1;
      if (u + v > 1) (u = 1 - u), (v = 1 - v);
      yield { at: [0, 1, 2].map((i) => a[i]! + u * ab[i]! + v * ac[i]!) as unknown as Vec3, normal };
    }
  }
}

/** `at`, moved `by` along `normal`. */
const moved = (at: Vec3, normal: Vec3, by: number): Vec3 => [at[0] + by * normal[0], at[1] + by * normal[1], at[2] + by * normal[2]];

/**
 * Points deeper behind the walls than `t` that the shell still holds: `depth` (a little more than `t`) behind points spread
 * over the walls by area, to the `side` the walls grow (−1 into the body), nowhere nearer to a wall than `least`, and
 * inside the shell.
 */
export function solidBehindWalls(body: readonly FaceTriangles[], walls: readonly number[], shell: readonly FaceTriangles[], side: 1 | -1, t: number, depth: number, least: number): Vec3[] {
  const whole = new Faces(body), wallFaces = new Faces(walls.map((k) => body[k]!)), made = new Faces(shell);
  const out: Vec3[] = [];
  for (const { at, normal } of spreadOver(body, walls, t)) {
    const q = moved(at, normal, side * depth);
    if (!wallFaces.within(q, least) && made.holds(q) && whole.holds(q) === (side === -1)) out.push(q);
  }
  // Spread over the walls, not the first of them.
  const every = Math.ceil(out.length / MOST_SUSPECTS);
  return out.filter((_, k) => k % every === 0);
}

/** The most cells hasRoom cuts a box into, and the most points it has the caller measure. */
const MOST_CELLS = 10000, MOST_MEASURED = 200;

/** Whether walls of `t` leave a cavity inside the solid: a point deeper than `t` behind all of `walls`, which `measured`
 *  confirms on the shapes themselves, as the triangles lie up to `off` from them. True is certain. False may miss a
 *  cavity thinner than `step`, or one so small beside the body that neither search comes upon it. */
export function hasRoom(body: readonly FaceTriangles[], walls: readonly number[], t: number, step: number, off: number, measured: (q: Vec3) => boolean): boolean {
  const whole = new Faces(body), wallFaces = new Faces(walls.map((k) => body[k]!));
  // A cavity's skin lies `t` behind the walls, and a flat one is all skin: look right behind it first.
  const behind = [...spreadOver(body, walls, t)].map(({ at, normal }) => moved(at, normal, -t - step)).filter((q) => !wallFaces.within(q, t - off) && whole.holds(q));
  const every = Math.ceil((2 * behind.length) / MOST_MEASURED);
  if (behind.some((q, k) => k % every === 0 && measured(q))) return true;
  // Then anywhere: the box in cells, the one that may reach deepest halved first, until none can reach `t`.
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (const f of body) for (let i = 0; i < f.length; i++) (low[i % 3] = Math.min(low[i % 3]!, f[i]!)), (high[i % 3] = Math.max(high[i % 3]!, f[i]!));
  type Cell = { at: Vec3; half: Vec3; depth: number; inside: boolean; reach: number };
  const cells = new Heap<Cell>((c) => c.reach);
  const add = (at: Vec3, half: Vec3) => {
    const r = Math.hypot(...half), inside = whole.holds(at);
    if (!inside && !whole.within(at, r)) return;
    const depth = wallFaces.distance(at);
    if (depth + r >= t - off) cells.push({ at, half, depth, inside, reach: depth + r });
  };
  add([0, 1, 2].map((i) => (low[i]! + high[i]!) / 2) as unknown as Vec3, [0, 1, 2].map((i) => (high[i]! - low[i]!) / 2) as unknown as Vec3);
  for (let seen = 0, asked = 0; seen < MOST_CELLS; seen++) {
    const cell = cells.pop();
    if (!cell) return false;
    if (cell.inside && cell.depth >= t - off && asked++ < MOST_MEASURED / 2 && measured(cell.at)) return true;
    const axis = cell.half.indexOf(Math.max(...cell.half));
    const half = cell.half.map((x, i) => (i === axis ? x / 2 : x)) as unknown as Vec3;
    for (const s of [-1, 1]) add(cell.at.map((x, i) => (i === axis ? x + s * half[i]! : x)) as unknown as Vec3, half);
  }
  return false;
}

/** What was pushed, the greatest by `key` first. */
class Heap<T> {
  private readonly items: T[] = [];
  constructor(private readonly key: (x: T) => number) {}

  push(x: T): void {
    const a = this.items;
    let i = a.push(x) - 1;
    for (let up = (i - 1) >> 1; i > 0 && this.key(a[up]!) < this.key(x); i = up, up = (i - 1) >> 1) a[i] = a[up]!;
    a[i] = x;
  }

  pop(): T | undefined {
    const a = this.items, top = a[0], x = a.pop();
    if (x === undefined || !a.length) return top;
    let i = 0;
    for (let c = 1; c < a.length; i = c, c = 2 * i + 1) {
      if (c + 1 < a.length && this.key(a[c + 1]!) > this.key(a[c]!)) c++;
      if (this.key(a[c]!) <= this.key(x)) break;
      a[i] = a[c]!;
    }
    a[i] = x;
    return top;
  }
}

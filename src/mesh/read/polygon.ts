// Splitting the faces of mesh files (OBJ, PLY) into triangles (upstream crates/io/src/polygon.rs and
// solidcore/crates/cad-geom/src/ring.rs outline_a_fan_leaves, #37681, at 0b976da3bc24; solidcraft is MIT
// OR Apache-2.0, taken under MIT, and its solidcore/ is Apache-2.0 only, rewritten here in TypeScript; see NOTICE and
// ATTRIBUTION.md). The triangulation itself is NuoCAD's: ears cut off one by one.

type Point = readonly [number, number, number];

/** The most corners of a face that is split inside its outline: the work grows with their square, and the file is
 *  untrusted. A face of a real model has far fewer. One with more keeps its fan. */
const MAX_CORNERS = 10_000;

/** The triangles that fill a face a fan about its first corner does not (a concave one, such as an L), as places in
 *  `corners`, two fewer than the corners and turning the way they do. A corner written twice, such as the first one
 *  again at the end, has a triangle without area. Null when the fan is right, and when the outline crosses or touches
 *  itself, so nothing fills it better. */
export function beyondAFan(corners: readonly Point[]): [number, number, number][] | null {
  if (corners.length > MAX_CORNERS) return null;
  // The corners at places of their own, and each other one after the one it repeats.
  const own: number[] = [];
  const repeats: [number, number][] = [];
  const same = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  corners.forEach((c, i) => {
    const last = own[own.length - 1];
    if (last !== undefined && same(corners[last]!, c)) repeats.push([own.length - 1, i]);
    else own.push(i);
  });
  while (own.length > 1 && same(corners[own[own.length - 1]!]!, corners[0]!)) repeats.push([0, own.pop()!]);
  const outline = outlineAFanLeaves(own.map((i) => corners[i]!));
  if (!outline || !isSimple(outline)) return null;
  const filled = cutEars(outline);
  if (!filled) return null;
  const place = (k: number) => own[k % own.length]!;
  return [
    ...filled.map(([a, b, c]): [number, number, number] => [place(a), place(b), place(c)]),
    ...repeats.map(([k, i]): [number, number, number] => [place(k), i, place(k + 1)]),
  ];
}

type Flat = readonly [number, number];

/** The face seen flat and counter-clockwise, when a fan about its first corner does not fill it: the fan of a concave
 *  face covers the notch and folds back. The coordinates are two of the corners' own three, so nothing is rounded.
 *  Null when the fan is right (every convex face, and a concave one whose first corner sees all the others), and for a
 *  face with fewer than four corners, no area or a corner that is not finite. */
function outlineAFanLeaves(polygon: readonly Point[]): Flat[] | null {
  if (polygon.length < 4) return null;
  const o = polygon[0]!;
  const fan: Point[] = [];
  const n = [0, 0, 0];
  for (let k = 1; k + 1 < polygon.length; k++) {
    const a = polygon[k]!, b = polygon[k + 1]!;
    const [ax, ay, az, bx, by, bz] = [a[0] - o[0], a[1] - o[1], a[2] - o[2], b[0] - o[0], b[1] - o[1], b[2] - o[2]];
    const c: Point = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
    fan.push(c);
    for (let i = 0; i < 3; i++) n[i]! += c[i]!;
  }
  const whole = n[0]! * n[0]! + n[1]! * n[1]! + n[2]! * n[2]!;
  if (!(whole > 0 && Number.isFinite(whole))) return null;
  // Rounding turns a triangle whose corners are in line by far less than this share of the face.
  if (fan.every((c) => c[0] * n[0]! + c[1] * n[1]! + c[2] * n[2]! >= -1e-9 * whole)) return null;
  const [x, y, z] = n.map(Math.abs) as [number, number, number];
  const [u, v, up] = z >= x && z >= y ? [0, 1, n[2]!] : y >= x ? [2, 0, n[1]!] : [1, 2, n[0]!];
  return polygon.map((p) => (up > 0 ? [p[u]!, p[v]!] : [p[v]!, p[u]!]));
}

/** Twice the area of a, b, c: above 0 when they turn counter-clockwise. */
const turn = (a: Flat, b: Flat, c: Flat) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/** Whether no two sides of the outline meet but neighbours in the corner they share. The sides are compared in order of
 *  where they start, each only with those that start before it ends. */
function isSimple(p: readonly Flat[]): boolean {
  const n = p.length;
  const sides = p.map((a, i) => {
    const b = p[(i + 1) % n]!;
    return { i, a, b, x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]), y0: Math.min(a[1], b[1]), y1: Math.max(a[1], b[1]) };
  });
  for (let i = 0; i < n; i++) {
    // A side that runs back along the one before it.
    const a = p[i]!, b = p[(i + 1) % n]!, c = p[(i + 2) % n]!;
    if (turn(a, b, c) === 0 && (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0) return false;
  }
  sides.sort((s, t) => s.x0 - t.x0);
  for (let i = 0; i < n; i++) {
    const s = sides[i]!;
    for (let j = i + 1; j < n && sides[j]!.x0 <= s.x1; j++) {
      const t = sides[j]!;
      const apart = Math.abs(s.i - t.i);
      if (apart === 1 || apart === n - 1 || t.y0 > s.y1 || t.y1 < s.y0) continue;
      const [a, b] = [Math.sign(turn(s.a, s.b, t.a)), Math.sign(turn(s.a, s.b, t.b))];
      const [c, d] = [Math.sign(turn(t.a, t.b, s.a)), Math.sign(turn(t.a, t.b, s.b))];
      if (a * b <= 0 && c * d <= 0) return false;
    }
  }
  return true;
}

/** The triangles of a simple counter-clockwise outline, every one with area: a corner whose triangle holds no other
 *  corner, on its sides neither, is cut off, until three are left. Only the two neighbours of a corner cut off can
 *  become such a corner, so each is looked at again then. Null when rounding leaves none to cut. */
function cutEars(p: readonly Flat[]): [number, number, number][] | null {
  const n = p.length;
  const prev = Array.from({ length: n }, (_, i) => (i + n - 1) % n);
  const next = Array.from({ length: n }, (_, i) => (i + 1) % n);
  const convex = (i: number) => turn(p[prev[i]!]!, p[i]!, p[next[i]!]!) > 0;
  // The corners that may lie in another's triangle: those that turn the other way, or not at all.
  const blunt = new Set<number>();
  for (let i = 0; i < n; i++) if (!convex(i)) blunt.add(i);
  const isEar = (i: number): boolean => {
    if (blunt.has(i)) return false;
    const h = prev[i]!, j = next[i]!, a = p[h]!, b = p[i]!, c = p[j]!;
    for (const k of blunt) {
      if (k === h || k === j) continue;
      const q = p[k]!;
      if (turn(a, b, q) >= 0 && turn(b, c, q) >= 0 && turn(c, a, q) >= 0) return false;
    }
    return true;
  };
  const cut = new Uint8Array(n);
  const waiting = Array.from({ length: n }, (_, i) => i);
  const out: [number, number, number][] = [];
  let left = n;
  for (let at = 0; at < waiting.length && left > 3; at++) {
    const i = waiting[at]!;
    if (cut[i] || !isEar(i)) continue;
    const h = prev[i]!, j = next[i]!;
    out.push([h, i, j]);
    cut[i] = 1;
    left--;
    next[h] = j;
    prev[j] = h;
    for (const k of [h, j]) {
      if (convex(k)) blunt.delete(k);
      else blunt.add(k);
      waiting.push(k);
    }
  }
  const last = cut.indexOf(0);
  if (left !== 3 || !convex(last)) return null;
  out.push([prev[last]!, last, next[last]!]);
  return out;
}

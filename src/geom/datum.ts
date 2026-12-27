// Planes, lines and points made from planes, lines and points, and where a round surface touches: the closed forms the
// construction commands are made of (src/ops/construct.ts). No document, no kernel: every input is a number, and what has
// no answer throws a DatumRefusal, which the command words for what it was asked.
//
// Two directions count as parallel by how far they part over the reach of what was picked, not by an angle alone
// (`tiltWithin`), with the tolerances upstream's kernel gives a model: 1e-5 mm, over at least 50 mm.
//
// Ported from solidcraft's solidcore at 0b976da3 (Apache-2.0, rewritten here in TypeScript; see NOTICE and
// ATTRIBUTION.md): solidcore/crates/solidcore-kernel/src/geom/datum.rs, datum/curve.rs and datum/surface.rs.

import type { Frame, Vec3 } from "./types.js";
import { add, cross, dist3, dot, len3, scale, sub } from "./vec3.js";

/** A line through `origin` along the unit direction `dir`. */
export interface Line3 {
  readonly origin: Vec3;
  readonly dir: Vec3;
}

/** Why there is no such plane, line or point (upstream DatumFailure). */
export type DatumFailure =
  | "coincident points" | "collinear points" | "parallel planes" | "parallel lines" | "not coplanar" | "line parallel to plane"
  | "line square to plane" | "point on axis" | "behind apex" | "reference along axis" | "no axis" | "no centre" | "no direction";

export class DatumRefusal extends Error {
  constructor(readonly why: DatumFailure) {
    super(why);
    this.name = "DatumRefusal";
  }
}

const refuse = (why: DatumFailure): never => {
  throw new DatumRefusal(why);
};

/** What counts as one place, in mm (upstream's zone tolerance), and how far a model reaches at least (its size estimate). */
export const DATUM_LINEAR = 1e-5;
const REACH = 50;

const neg = (v: Vec3): Vec3 => [-v[0] || 0, -v[1] || 0, -v[2] || 0];
const tidy = (v: Vec3): Vec3 => v.map((x) => (Math.abs(x) < 1e-15 ? 0 : x)) as unknown as Vec3;

function direction(v: Vec3): Vec3 {
  const l = len3(v);
  return l > 1e-300 && Number.isFinite(l) ? [v[0] / l, v[1] / l, v[2] / l] : refuse("no direction");
}

/** How far `points` reach: over it a tilt is measured. */
function extent(points: readonly Vec3[]): number {
  const span = (k: 0 | 1 | 2) => Math.max(...points.map((p) => p[k])) - Math.min(...points.map((p) => p[k]));
  return Math.max(points.length ? Math.hypot(span(0), span(1), span(2)) : 0, DATUM_LINEAR) + REACH;
}

/** Whether a tilt of this sine parts by no more than the tolerance over `reach`. */
const tiltWithin = (sine: number, reach: number): boolean => Math.abs(sine) * reach <= DATUM_LINEAR;
const parallel = (u: Vec3, v: Vec3, reach: number): boolean => tiltWithin(len3(cross(u, v)), reach);

/** The plane at `origin` with this normal and this x axis (laid square to the normal). */
function planeOf(origin: Vec3, normal: Vec3, x: Vec3): Frame {
  const n = direction(normal), xDir = direction(add(x, n, -dot(n, x)));
  return { origin: tidy(origin), xDir: tidy(xDir), yDir: tidy(cross(n, xDir)), normal: tidy(n) };
}

/** The plane at `origin` with this normal, its x axis along world X where it lies near level, else level (upstream
 *  Plane::from_normal, as a sketch on a face has it). */
export function planeFromNormal(origin: Vec3, normal: Vec3): Frame {
  const n = direction(normal);
  return planeOf(origin, n, Math.abs(n[2]) > 0.9 ? [1, 0, 0] : cross([0, 0, 1], n));
}

const offLine = (l: Line3, p: Vec3): number => {
  const w = sub(p, l.origin);
  return len3(add(w, l.dir, -dot(w, l.dir)));
};

/** The line from `a` towards `b`. */
export function lineThroughPoints(a: Vec3, b: Vec3): Line3 {
  if (dist3(a, b) <= DATUM_LINEAR) refuse("coincident points");
  return { origin: a, dir: direction(sub(b, a)) };
}

/** Where three planes, each a point and a normal, meet; null when they do in no one point. */
function meetOfThree(planes: readonly (readonly [Vec3, Vec3])[]): Vec3 | null {
  const [[o1, n1], [o2, n2], [o3, n3]] = planes as [[Vec3, Vec3], [Vec3, Vec3], [Vec3, Vec3]];
  const det = dot(n1, cross(n2, n3));
  if (det === 0 || !Number.isFinite(det)) return null;
  return scale(add(add(scale(cross(n2, n3), dot(o1, n1)), cross(n3, n1), dot(o2, n2)), cross(n1, n2), dot(o3, n3)), 1 / det);
}

/** The line where two planes meet, along a's normal × b's, from its point nearest the middle of the two origins. */
export function planesMeet(a: Frame, b: Frame): Line3 {
  if (parallel(a.normal, b.normal, extent([a.origin, b.origin]))) refuse("parallel planes");
  const dir = direction(cross(a.normal, b.normal));
  const origin = meetOfThree([[a.origin, a.normal], [b.origin, b.normal], [scale(add(a.origin, b.origin), 0.5), dir]]);
  return { origin: tidy(origin ?? refuse("parallel planes")), dir: tidy(dir) };
}

export function planesParallel(a: Frame, b: Frame): boolean {
  return parallel(a.normal, b.normal, extent([a.origin, b.origin]));
}

/** The point three planes meet in. */
export function threePlanes(a: Frame, b: Frame, c: Frame): Vec3 {
  const reach = extent([a.origin, b.origin, c.origin]);
  for (const [p, q] of [[a, b], [a, c], [b, c]] as const) if (parallel(p.normal, q.normal, reach)) refuse("parallel planes");
  if (tiltWithin(dot(planesMeet(a, b).dir, c.normal), reach)) refuse("parallel lines");
  return tidy(meetOfThree([[a.origin, a.normal], [b.origin, b.normal], [c.origin, c.normal]]) ?? refuse("parallel lines"));
}

export function lineMeetsPlane(l: Line3, p: Frame): Vec3 {
  const toward = dot(l.dir, p.normal);
  if (toward === 0 || tiltWithin(toward, extent([l.origin, p.origin]))) refuse("line parallel to plane");
  return tidy(add(l.origin, l.dir, dot(sub(p.origin, l.origin), p.normal) / toward));
}

/** The middle of the closest points of two lines, and how far apart those are. */
export function linesClosest(a: Line3, b: Line3): { readonly at: Vec3; readonly gap: number } {
  if (parallel(a.dir, b.dir, extent([a.origin, b.origin]))) refuse("parallel lines");
  // By the cross product: one less the square of the cosine loses the angle of lines that are nearly parallel.
  const n = cross(a.dir, b.dir), w = sub(b.origin, a.origin), den = dot(n, n);
  const pa = add(a.origin, a.dir, dot(cross(w, b.dir), n) / den), pb = add(b.origin, b.dir, dot(cross(w, a.dir), n) / den);
  return { at: tidy(scale(add(pa, pb), 0.5)), gap: dist3(pa, pb) };
}

/** The plane that holds two lines, its origin and x axis the first's. */
export function planeThroughLines(a: Line3, b: Line3): Frame {
  if (parallel(a.dir, b.dir, extent([a.origin, b.origin]))) {
    if (offLine(a, b.origin) <= DATUM_LINEAR) refuse("collinear points");
    return planeOf(a.origin, cross(a.dir, sub(b.origin, a.origin)), a.dir);
  }
  if (linesClosest(a, b).gap > DATUM_LINEAR) refuse("not coplanar");
  return planeOf(a.origin, cross(a.dir, b.dir), a.dir);
}

/** The plane through three points, its origin the first and its x axis towards the second. */
export function planeThroughPoints(a: Vec3, b: Vec3, c: Vec3): Frame {
  if (dist3(a, b) <= DATUM_LINEAR || dist3(b, c) <= DATUM_LINEAR || dist3(a, c) <= DATUM_LINEAR) refuse("coincident points");
  const ab = direction(sub(b, a));
  if (offLine({ origin: a, dir: ab }, c) <= DATUM_LINEAR) refuse("collinear points");
  return planeOf(a, cross(ab, sub(c, a)), ab);
}

/** The plane that holds a line and a point off it. */
export function planeThroughLineAndPoint(l: Line3, p: Vec3): Frame {
  if (offLine(l, p) <= DATUM_LINEAR) refuse("point on axis");
  return planeOf(l.origin, cross(l.dir, sub(p, l.origin)), l.dir);
}

/** The plane halfway between two parallel planes, or the one that halves the angle between two that meet: of the two that
 *  do, the one whose normal lies between the normals, one of them turned over where they face apart. */
export function midplane(a: Frame, b: Frame): Frame {
  if (planesParallel(a, b)) return { ...a, origin: tidy(add(a.origin, a.normal, dot(sub(b.origin, a.origin), a.normal) / 2)) };
  const l = planesMeet(a, b);
  return planeOf(l.origin, add(a.normal, b.normal, dot(a.normal, b.normal) > 0 ? 1 : -1), l.dir);
}

/** The plane through a line square to another plane. */
export function planePerpendicular(p: Frame, l: Line3): Frame {
  if (parallel(l.dir, p.normal, extent([l.origin, p.origin]))) refuse("line square to plane");
  return planeOf(l.origin, cross(l.dir, p.normal), l.dir);
}

/** The average of two or more points. */
export function centroid(points: readonly Vec3[]): Vec3 {
  return tidy(scale(points.reduce((sum, p) => add(sum, p), [0, 0, 0] as Vec3), 1 / points.length));
}

/** A surface a plane can touch by a closed form. A cone opens from its apex along `axis`. */
export type RoundSurface =
  | { readonly kind: "plane"; readonly origin: Vec3; readonly normal: Vec3 }
  | { readonly kind: "cylinder"; readonly origin: Vec3; readonly axis: Vec3; readonly radius: number }
  | { readonly kind: "cone"; readonly apex: Vec3; readonly axis: Vec3; readonly halfAngle: number }
  | { readonly kind: "sphere"; readonly center: Vec3; readonly radius: number }
  | { readonly kind: "torus"; readonly center: Vec3; readonly axis: Vec3; readonly major: number; readonly minor: number };

/** The axis of a cylinder, cone or torus. */
export function surfaceAxis(s: RoundSurface): Line3 {
  if (s.kind === "cylinder") return { origin: s.origin, dir: s.axis };
  if (s.kind === "cone") return { origin: s.apex, dir: s.axis };
  if (s.kind === "torus") return { origin: s.center, dir: s.axis };
  return refuse("no axis");
}

/** The centre of a sphere or torus. */
export function surfaceCentre(s: RoundSurface): Vec3 {
  return s.kind === "sphere" || s.kind === "torus" ? s.center : refuse("no centre");
}

/** The point of a surface nearest `p`, and the surface's normal there, away from its axis or centre. */
export function footAndNormal(s: RoundSurface, p: Vec3): { readonly at: Vec3; readonly normal: Vec3 } {
  const found = (at: Vec3, normal: Vec3) => ({ at: tidy(at), normal: tidy(normal) });
  /** `p` from `anchor`: its height along `axis`, and the unit direction away from the axis. */
  const round = (anchor: Vec3, axis: Vec3): { h: number; out: Vec3 } => {
    const w = sub(p, anchor), h = dot(w, axis), r = add(w, axis, -h);
    return { h, out: len3(r) <= DATUM_LINEAR ? refuse("point on axis") : direction(r) };
  };
  switch (s.kind) {
    case "plane": return found(add(p, s.normal, -dot(sub(p, s.origin), s.normal)), s.normal);
    case "cylinder": {
      const { h, out } = round(s.origin, s.axis);
      return found(add(add(s.origin, s.axis, h), out, s.radius), out);
    }
    case "sphere": {
      if (dist3(p, s.center) <= DATUM_LINEAR) refuse("point on axis");
      const out = direction(sub(p, s.center));
      return found(add(s.center, out, s.radius), out);
    }
    case "cone": {
      const { out } = round(s.apex, s.axis);
      const sin = Math.sin(s.halfAngle), cos = Math.cos(s.halfAngle);
      const along = add(scale(s.axis, cos), out, sin), reach = dot(sub(p, s.apex), along);
      if (reach <= DATUM_LINEAR) refuse("behind apex");
      return found(add(s.apex, along, reach), add(scale(out, cos), s.axis, -sin));
    }
    case "torus": {
      const tube = add(s.center, round(s.center, s.axis).out, s.major), q = sub(p, tube);
      if (len3(q) <= DATUM_LINEAR) refuse("point on axis");
      const out = direction(q);
      return found(add(tube, out, s.minor), out);
    }
  }
}

/** The point of a surface where it faces along `towards`, turned by `angle` (radians) about its axis: of the two, the one on
 *  the side of `at`. */
export function facingPoint(s: RoundSurface, at: Vec3, towards: Vec3, angle: number): Vec3 {
  if (s.kind === "plane") return at;
  if (s.kind === "sphere") {
    if (angle !== 0) refuse("no axis");
    const t = direction(towards);
    return add(s.center, t, dot(t, sub(at, s.center)) < 0 ? -s.radius : s.radius);
  }
  const { origin: anchor, dir: axis } = surfaceAxis(s), w = sub(at, anchor), h = dot(w, axis);
  const t = direction(towards);
  if (tiltWithin(len3(cross(t, axis)), extent([at, anchor]))) refuse("reference along axis");
  const from = direction(add(t, axis, -dot(t, axis)));
  const turned = add(scale(from, Math.cos(angle)), cross(axis, from), Math.sin(angle));
  const out = dot(turned, add(w, axis, -h)) < 0 ? neg(turned) : turned;
  if (s.kind === "cylinder") return add(add(anchor, axis, h), out, s.radius);
  if (s.kind === "torus") return add(anchor, out, s.major + s.minor);
  if (h <= DATUM_LINEAR) refuse("behind apex");
  return add(add(anchor, axis, h), out, h * Math.tan(s.halfAngle));
}

/** How a path's direction is read along it: 16 even steps, each at its middle too, halved where it turns by a right angle
 *  or more. */
const PATH_STEPS = 16;
const PATH_READS_MAX = 256;
const PATH_STEP_NARROWEST = 1e-6;

/** The directions a path runs along, from its start (0) to its end (1), near enough together to add up its turn. */
export function pathDirections(directionAt: (t: number) => Vec3): Vec3[] {
  type Read = { readonly t: number; readonly d: Vec3 };
  const read = (t: number): Read | null => {
    const d = directionAt(t);
    return len3(d) > 0 ? { t, d: direction(d) } : null;
  };
  const even = Array.from({ length: PATH_STEPS + 1 }, (_, k) => read(k / PATH_STEPS)).filter((r) => r !== null);
  let reads = PATH_STEPS + 1;
  const out: Vec3[] = even.length ? [even[0]!.d] : [];
  for (let i = 0; i + 1 < even.length; i++) {
    let from = even[i]!;
    const ahead: Read[] = [even[i + 1]!];
    while (ahead.length) {
      const to = ahead[ahead.length - 1]!;
      const middle = reads < PATH_READS_MAX && to.t - from.t > PATH_STEP_NARROWEST ? (reads++, read((from.t + to.t) / 2)) : null;
      if (middle && (dot(from.d, middle.d) <= 0 || dot(middle.d, to.d) <= 0)) {
        ahead.push(middle);
        continue;
      }
      if (middle) out.push(middle.d);
      out.push(to.d);
      from = to;
      ahead.pop();
    }
  }
  return out;
}

/** The plane that lies along a path at `origin`, where it runs along `tangent`: it holds the tangent and stands square to
 *  the plane the path turns in, facing out of its turn. A wall (the normal of a face beside the path) within 60° of the
 *  plane's normal decides the side instead. `directions`: pathDirections of the whole path. */
export function planeAlongPath(origin: Vec3, tangent: Vec3, walls: readonly Vec3[], directions: readonly Vec3[]): Frame {
  const along = direction(tangent), reach = extent([origin]);
  const turns = directions.slice(1).map((b, i) => ({ c: cross(directions[i]!, b), cos: dot(directions[i]!, b) }));
  const widest = turns.reduce((w, t) => (len3(t.c) >= len3(w) ? t.c : w), [0, 0, 0] as Vec3);
  // A path that bends one way and then the other still lies in one plane: every turn counts the way the widest one goes.
  const spanned = turns.reduce((sum, t) => add(sum, t.c, dot(t.c, widest) < 0 ? -1 : 1), [0, 0, 0] as Vec3);
  if (tiltWithin(len3(spanned), reach)) refuse("no direction");
  const axis = direction(spanned);
  const angles = turns.map((t) => Math.atan2(dot(t.c, axis), t.cos));
  const total = angles.reduce((a, b) => a + b, 0);
  const sense = tiltWithin(total, reach) ? (angles.find((a) => !tiltWithin(a, reach)) ?? 1) : total;
  const out = cross(along, sense < 0 ? neg(axis) : axis);
  if (tiltWithin(len3(out), reach)) refuse("line square to plane");
  const normal = direction(out);
  const wall = walls.filter((w) => len3(w) > 0).map((w) => dot(direction(w), normal)).filter((cos) => Math.abs(cos) >= 0.5).reduce((a, b) => (Math.abs(b) >= Math.abs(a) ? b : a), 0);
  return planeOf(origin, wall < 0 ? neg(normal) : normal, along);
}

/** A plane seen from its other side, in the same place: its x axis stays (upstream PlaneRef::reversed). */
export const reversedPlane = (f: Frame): Frame => ({ ...f, yDir: neg(f.yDir), normal: neg(f.normal) });
export const reversedLine = (l: Line3): Line3 => ({ origin: l.origin, dir: neg(l.dir) });

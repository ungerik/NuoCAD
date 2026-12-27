// solid.emboss's geometry that needs no kernel: where its profiles go (the offsets and the turn that place them on the face
// without changing the sketch), points along their outlines, which cylinder walls a sketch plane is tangent to, and the
// rules of the cylinder wrap: which wall, what is refused, where a sketch off the wall lays each profile.
//
// Adapted from solidcraft crates/doc/src/eval.rs (emboss_placement, emboss_middle), crates/doc/src/frame.rs
// (profile_bounds, anchor_point), crates/feature-plastic/src/emboss.rs (wall_frame, wall_angles, profile_interval_overlaps,
// complete_wall, full_turn_bands, emboss_impl's checks, infer_cylinder_emboss, emboss_project_pieces' cylinder branch) and
// solidcore/crates/cad-geom/src/cylinder.rs (region_half_width, ring_pad) at 0d753a903ace19a2d8c0ddee6f98d845df70b223
// (crates/: MIT OR Apache-2.0, taken under MIT; solidcore/: Apache-2.0 only, rewritten here in TypeScript; see NOTICE and
// ATTRIBUTION.md): the rule, not the Rust.

import { homogeneous, homogeneousAt } from "../kernel/bezier.js";
import type { FaceSurface, Frame, Profile, ProfileLoop, ProfileSegment, Vec2, Vec3 } from "../kernel/types.js";
import { cross, dot, sub } from "../geom/vec3.js";

/** Upstream's limit on the points a flat-face check samples; NuoCAD's checks use profile prisms, so this bounds only the
 *  outline points the tangent-wall test reads. */
const OUTLINE_POINTS_MAX = 20_000;

/** The middle of the bounds of the profiles' outer loops (upstream emboss_middle): the point the angle turns them about. */
export function profilesMiddle(profiles: readonly Profile[]): Vec2 {
  let lo: [number, number] = [Infinity, Infinity], hi: [number, number] = [-Infinity, -Infinity];
  for (const p of profiles) {
    for (const q of loopExtremes(p.outer)) {
      lo = [Math.min(lo[0], q[0]), Math.min(lo[1], q[1])];
      hi = [Math.max(hi[0], q[0]), Math.max(hi[1], q[1])];
    }
  }
  return lo[0] <= hi[0] && lo[1] <= hi[1] ? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2] : [0, 0];
}

/** Points that bound a loop: each piece's ends, an arc's or a circle's extremes along x and y, a free-form piece's samples. */
function loopExtremes(loop: ProfileLoop): Vec2[] {
  const out: Vec2[] = [];
  for (const s of loop.segments) {
    if (s.kind === "line") out.push(s.from, s.to);
    else if (s.kind === "circle") out.push([s.center[0] - s.r, s.center[1]], [s.center[0] + s.r, s.center[1]], [s.center[0], s.center[1] - s.r], [s.center[0], s.center[1] + s.r]);
    else if (s.kind === "arc") {
      out.push(s.from, s.to);
      const r = Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]);
      const ang = (p: Vec2) => Math.atan2(p[1] - s.center[1], p[0] - s.center[0]);
      // The span counter-clockwise from its start: a clockwise arc runs counter-clockwise from its end.
      const [a0, a1] = s.ccw ? [ang(s.from), ang(s.to)] : [ang(s.to), ang(s.from)];
      const span = (((a1 - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      for (let k = 0; k < 4; k++) {
        const t = (k * Math.PI) / 2;
        const off = (((t - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        if (off <= span) out.push([s.center[0] + r * Math.cos(t), s.center[1] + r * Math.sin(t)]);
      }
    } else out.push(...bezierSamples(s, 64));
  }
  return out;
}

function bezierSamples(s: ProfileSegment & { kind: "bezier" }, per: number): Vec2[] {
  const out: Vec2[] = [];
  s.pieces.forEach((pts, k) => {
    const h = homogeneous(pts, s.weights?.[k]);
    for (let i = k ? 1 : 0; i <= per; i++) {
      const [x, y, w] = homogeneousAt(h, i / per);
      out.push([x / w, y / w]);
    }
  });
  return out;
}

/**
 * The profiles as the emboss lays them on its face (upstream emboss_placement, #20386): turned `angleDeg` degrees
 * counter-clockwise about the middle of their bounds, then moved by (`dx`, `dy`) along the sketch's x and y, so the shift
 * runs along the sketch's axes whatever the angle. Exact: a line stays a line, an arc an arc. With no shift and no turn
 * the profiles come back as they are.
 */
export function placeProfiles(profiles: readonly Profile[], dx: number, dy: number, angleDeg: number): Profile[] {
  if (dx === 0 && dy === 0 && angleDeg === 0) return [...profiles];
  // Whole turns change nothing.
  const a = ((angleDeg % 360) * Math.PI) / 180;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  const m = a !== 0 ? profilesMiddle(profiles) : ([0, 0] as Vec2);
  const map = (p: Vec2): Vec2 => {
    const q = [p[0] - m[0], p[1] - m[1]];
    return [m[0] + c * q[0]! - s * q[1]! + dx, m[1] + s * q[0]! + c * q[1]! + dy];
  };
  const seg = (g: ProfileSegment): ProfileSegment => {
    switch (g.kind) {
      case "line": return { ...g, from: map(g.from), to: map(g.to) };
      case "arc": return { ...g, from: map(g.from), to: map(g.to), center: map(g.center), mid: map(g.mid) };
      case "circle": return { ...g, center: map(g.center) };
      case "bezier": return { ...g, from: map(g.from), to: map(g.to), pieces: g.pieces.map((p) => p.map(map)) };
    }
  };
  const loop = (l: ProfileLoop): ProfileLoop => ({ segments: l.segments.map(seg) });
  return profiles.map((p) => ({ outer: loop(p.outer), holes: p.holes.map(loop), area: p.area }));
}

/** Points along every outline and hole of the profiles, in sketch coordinates: each line's ends, 32 per arc or circle,
 *  16 per free-form piece; at most OUTLINE_POINTS_MAX (the rest are left out). */
export function outlinePoints(profiles: readonly Profile[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of profiles) {
    for (const l of [p.outer, ...p.holes]) {
      for (const s of l.segments) {
        if (s.kind === "line") out.push(s.from, s.to);
        else if (s.kind === "circle") for (let i = 0; i < 32; i++) out.push([s.center[0] + s.r * Math.cos((i * Math.PI) / 16), s.center[1] + s.r * Math.sin((i * Math.PI) / 16)]);
        else if (s.kind === "arc") out.push(...arcSamples(s, 32));
        else out.push(...bezierSamples(s, 16));
        if (out.length >= OUTLINE_POINTS_MAX) return out.slice(0, OUTLINE_POINTS_MAX);
      }
    }
  }
  return out;
}

function arcSamples(s: ProfileSegment & { kind: "arc" }, n: number): Vec2[] {
  const r = Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]);
  const a0 = Math.atan2(s.from[1] - s.center[1], s.from[0] - s.center[0]);
  const a1 = Math.atan2(s.to[1] - s.center[1], s.to[0] - s.center[0]);
  let sweep = s.ccw ? a1 - a0 : a0 - a1;
  sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
  const dir = s.ccw ? 1 : -1;
  return Array.from({ length: n + 1 }, (_, i) => [s.center[0] + r * Math.cos(a0 + dir * sweep * (i / n)), s.center[1] + r * Math.sin(a0 + dir * sweep * (i / n))] as Vec2);
}

/**
 * The cylinder walls of a body the sketch plane is tangent to and the profiles reach, by face index: upstream
 * infer_cylinder_emboss's first test (a wall the plane touches from either side, its axis parallel to the plane, which the
 * profiles' outline overlaps along the axis and within half a turn of the line where the plane touches it). Upstream wraps
 * the profiles round such a wall; NuoCAD refuses until that is ported. `tol` is the distance tolerance in mm.
 */
export function tangentWalls(surfaces: readonly FaceSurface[], frame: Frame, points: readonly Vec3[], tol: number): number[] {
  const out: number[] = [];
  if (!points.length) return out;
  surfaces.forEach((s, i) => {
    if (s.kind !== "cylinder") return;
    if (Math.abs(dot(s.axis, frame.normal)) > 1e-9) return;
    // The plane's distance from the axis is the radius: it touches the wall along a line.
    const h = dot([s.origin[0] - frame.origin[0], s.origin[1] - frame.origin[1], s.origin[2] - frame.origin[2]], frame.normal);
    if (Math.abs(Math.abs(h) - s.radius) > tol) return;
    // The profiles' reach along the axis, and across it (along the plane, square to the axis) from the touching line.
    const across = cross(s.axis, frame.normal);
    let aLo = Infinity, aHi = -Infinity, cLo = Infinity, cHi = -Infinity;
    for (const p of points) {
      const d: Vec3 = [p[0] - s.origin[0], p[1] - s.origin[1], p[2] - s.origin[2]];
      const a = dot(d, s.axis), c = dot(d, across);
      aLo = Math.min(aLo, a), aHi = Math.max(aHi, a), cLo = Math.min(cLo, c), cHi = Math.max(cHi, c);
    }
    const half = Math.PI * s.radius;
    if (aHi < s.along[0] - tol || aLo > s.along[1] + tol) return;
    if (cHi < -half - tol || cLo > half + tol) return;
    out.push(i);
  });
  return out;
}

// ---- The cylinder wrap (upstream emboss.rs infer_cylinder_emboss, emboss_impl) and the lay of a sketch off a wall
// (emboss_project_pieces' cylinder branch), as rules: which wall, what is refused, and where each profile goes. The
// solids are the kernel's (GeometryKernel.wrap, extrude, boolean).

/** A cylinder face of a body, by its index there. */
export type WallFace = Extract<FaceSurface, { kind: "cylinder" }> & { readonly index: number };

/** The cylinder faces of a body's surfaces. */
export function wallFaces(surfaces: readonly FaceSurface[]): WallFace[] {
  return surfaces.flatMap((s, index) => (s.kind === "cylinder" ? [{ ...s, index }] : []));
}

/** Why the wrap refuses: upstream's fail, `cylinder emboss: <why>`. */
export class WrapRefused extends RangeError {
  constructor(why: string) {
    super(`cylinder emboss: ${why}`);
  }
}

/** Why an emboss onto a picked face refuses: upstream's refuse, `emboss: <why>`. */
export const NOT_FITTING = "the text is not fitting the selected target face. Either scale the face up or the text down";

const addScaled = (a: Vec3, b: Vec3, s: number): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const scaled = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const unit3 = (a: Vec3): Vec3 => scaled(a, 1 / Math.hypot(...a));
const toPi = (x: number) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));

/**
 * Upstream wall_frame: for a plane (normal `normal`, `w` from the axis's point to a point of the plane) tangent to the wall
 * about `axis` of radius `r`, the direction from the axis to the line the plane touches and the way the wrapped profile's
 * x runs. An exterior (`convex`) wall needs the normal pointing away from the axis; a bore takes either side. Null when
 * the plane is not parallel to the axis or not `r` from it, within ten times `tol`.
 */
export function wallFrame(normal: Vec3, w: Vec3, axis: Vec3, r: number, convex: boolean, tol: number): { radial: Vec3; tangent: Vec3 } | null {
  if (Math.abs(dot(normal, axis)) > 1e-8) return null;
  const s = dot(w, normal);
  let radial: Vec3;
  if (convex) {
    if (Math.abs(s - r) > tol * 10) return null;
    radial = normal;
  } else {
    if (Math.abs(Math.abs(s) - r) > tol * 10) return null;
    radial = scaled(normal, s < 0 ? -1 : 1);
  }
  radial = unit3(radial);
  return { radial, tangent: convex ? cross(axis, radial) : cross(radial, axis) };
}

/** Upstream wall_angles: the angles a wall face spans about its axis, seen from `radial` towards `tangent`: its ends either
 *  side of the angle of its middle (a face all the way round, half a turn either way of its middle). */
export function wallAngles(f: WallFace, radial: Vec3, tangent: Vec3): [number, number] {
  const y = cross(f.axis, f.xDir);
  const dir = (t: number): Vec3 => addScaled(scaled(f.xDir, Math.cos(t)), y, Math.sin(t));
  const ang = (d: Vec3) => Math.atan2(dot(d, tangent), dot(d, radial));
  const am = ang(dir((f.angles[0] + f.angles[1]) / 2));
  if (f.fullTurn) return [am - Math.PI, am + Math.PI];
  const [d0, d1] = [toPi(ang(dir(f.angles[0])) - am), toPi(ang(dir(f.angles[1])) - am)];
  return [am + Math.min(d0, d1), am + Math.max(d0, d1)];
}

/** How high a face of the wall reaches along `axis` from `o` (its own reach moved to `o`). The shift is measured along
 *  `axis` already; only the face's own reach turns over when its axis points the other way. */
export function heights(f: WallFace, o: Vec3, axis: Vec3): [number, number] {
  const shift = dot(sub(f.origin, o), axis);
  const [a, b] = dot(f.axis, axis) >= 0 ? f.along : [-f.along[1], -f.along[0]];
  return [a + shift, b + shift];
}

/**
 * Upstream profile_interval_overlaps: whether any profile's outline reaches between `lo` and `hi` along the direction
 * `dir` from `o` (conservative: a line's ends, an arc's or a circle's centre ± its radius, a free-form piece's control
 * points).
 */
export function profilesReach(frame: Frame, profiles: readonly Profile[], o: Vec3, dir: Vec3, lo: number, hi: number): boolean {
  const z0 = dot(sub(frame.origin, o), dir);
  const [dx, dy] = [dot(frame.xDir, dir), dot(frame.yDir, dir)];
  const reach = Math.hypot(dx, dy);
  return profiles.some((p) => {
    let min = Infinity, max = -Infinity;
    const add = (q: Vec2, r = 0) => {
      const z = z0 + q[0] * dx + q[1] * dy;
      min = Math.min(min, z - r * reach), max = Math.max(max, z + r * reach);
    };
    for (const s of p.outer.segments) {
      if (s.kind === "line") add(s.from), add(s.to);
      else if (s.kind === "circle") add(s.center, s.r);
      else if (s.kind === "arc") add(s.center, Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]));
      else for (const piece of s.pieces) for (const q of piece) add(q);
    }
    return min < hi && max > lo;
  });
}

/** A body that is a whole cylinder or coaxial sleeve round a wall (upstream complete_wall): the heights of its two flat
 *  ends along the axis, and the largest bore inside an outside wall, the smallest outside round a bore. */
export interface WholeWall {
  readonly lo: number;
  readonly hi: number;
  readonly inner: number;
  readonly outer: number;
}

/** Upstream complete_wall: the body as a whole cylinder or coaxial sleeve round the wall about `axis` through `o` of radius
 *  `r` (at most 16 faces, each that wall, a coaxial wall across the material, or one of two flat ends square to the axis);
 *  null for any other body (a partial wall). */
export function completeWall(surfaces: readonly FaceSurface[], o: Vec3, axis: Vec3, r: number, outside: boolean, tol: number): WholeWall | null {
  if (surfaces.length > 16) return null;
  const caps: number[] = [];
  let inner = 0, outer = Infinity;
  for (const s of surfaces) {
    if (s.kind === "plane" && Math.abs(dot(s.normal, axis)) > 1 - 1e-8) caps.push(dot(sub(s.origin, o), axis));
    else if (s.kind === "cylinder" && Math.abs(dot(s.axis, axis)) > 1 - 1e-8 && Math.hypot(...addScaled(sub(s.origin, o), axis, -dot(sub(s.origin, o), axis))) < tol * 10) {
      if (s.convex === outside) {
        if (Math.abs(s.radius - r) > tol * 10) return null;
      } else if (outside) inner = Math.max(inner, s.radius);
      else outer = Math.min(outer, s.radius);
    } else return null;
  }
  // A cap is read once for each face that lies on it.
  const levels = caps.filter((c, i) => caps.findIndex((d) => Math.abs(d - c) <= tol * 10) === i);
  if (levels.length !== 2) return null;
  return { lo: Math.min(...levels), hi: Math.max(...levels), inner, outer };
}

/** A sketch point on the wall (upstream on_wall): `x` round the wall from the line the sketch touches, along `tangent`, and
 *  `y` along the axis from `o`. The plane touches the wall, so the map keeps lengths. */
export function onWall(frame: Frame, o: Vec3, axis: Vec3, tangent: Vec3): (p: Vec2) => Vec2 {
  const off = sub(frame.origin, o);
  const [s0, z0] = [dot(off, tangent), dot(off, axis)];
  const [tx, ty, kx, ky] = [dot(frame.xDir, tangent), dot(frame.yDir, tangent), dot(frame.xDir, axis), dot(frame.yDir, axis)];
  return (p) => [s0 + p[0] * tx + p[1] * ty, z0 + p[0] * kx + p[1] * ky];
}

/** The box round a segment once `map` (a map that keeps lengths) has laid it on the wall: a line's ends, an arc's or a
 *  circle's ends and the extremes it sweeps over, exactly, and points along a free-form piece. */
function wallBox(s: ProfileSegment, map: (p: Vec2) => Vec2): { lo: Vec2; hi: Vec2 } {
  let pts: Vec2[];
  if (s.kind === "line") pts = [map(s.from), map(s.to)];
  else if (s.kind === "bezier") pts = bezierSamples(s, 64).map(map);
  else {
    const c = map(s.center), r = s.kind === "circle" ? s.r : Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]);
    // The map's linear part, to take each extreme of the laid circle back to the sketch.
    const o = map([0, 0]), ex = sub2(map([1, 0]), o), ey = sub2(map([0, 1]), o);
    pts = s.kind === "arc" ? [map(s.from), map(s.to)] : [];
    for (const e of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const back: Vec2 = [s.center[0] + r * (e[0] * ex[0] + e[1] * ex[1]), s.center[1] + r * (e[0] * ey[0] + e[1] * ey[1])];
      if (s.kind === "circle" || onArc(s, back)) pts.push([c[0] + r * e[0], c[1] + r * e[1]]);
    }
  }
  const lo: Vec2 = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))];
  const hi: Vec2 = [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
  return { lo, hi };
}

const sub2 = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];

/** Whether a point of an arc's circle lies on the arc. */
function onArc(s: ProfileSegment & { kind: "arc" }, p: Vec2): boolean {
  const ang = (q: Vec2) => Math.atan2(q[1] - s.center[1], q[0] - s.center[0]);
  const [a0, a1] = s.ccw ? [ang(s.from), ang(s.to)] : [ang(s.to), ang(s.from)];
  const turn = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return turn(ang(p) - a0) <= (turn(a1 - a0) || 2 * Math.PI);
}

/** One whole-turn band (upstream FullBand): heights along the axis of its two rims. */
export interface Band {
  readonly lo: number;
  readonly hi: number;
}

/**
 * Upstream full_turn_bands: on a whole cylinder or sleeve, profiles that are each a rectangle of lines along the axis and
 * round it, a whole turn wide (within `closeTol`), strictly between the ends (`lo`, `hi`) and apart from each other close
 * into rings round the axis rather than meeting at a seam. Null when any profile is not such a band.
 */
function fullTurnBands(profiles: readonly Profile[], map: (p: Vec2) => Vec2, r: number, lo: number, hi: number, tol: number, closeTol: number): Band[] | null {
  const turn = 2 * Math.PI * r;
  const bands: Band[] = [];
  for (const p of profiles) {
    if (p.holes.length || !p.outer.segments.length) return null;
    const lines: [Vec2, Vec2][] = [];
    for (const s of p.outer.segments) {
      if (s.kind !== "line") return null;
      lines.push([map(s.from), map(s.to)]);
    }
    const xs = lines.flat().map((q) => q[0]), ys = lines.flat().map((q) => q[1]);
    const [xLo, xHi, yLo, yHi] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    if (Math.abs(xHi - xLo - turn) > closeTol) return null;
    if (!(yLo > lo + tol && yHi < hi - tol && yHi - yLo > tol)) return null;
    let rimLo = false, rimHi = false;
    for (const [a, b] of lines) {
      const on = (v: number, i: 0 | 1) => Math.abs(a[i] - v) <= tol && Math.abs(b[i] - v) <= tol;
      if (on(yLo, 1)) rimLo = true;
      else if (on(yHi, 1)) rimHi = true;
      else if (!(on(xLo, 0) || on(xHi, 0))) return null;
    }
    let area = 0;
    for (const [a, b] of lines) area += a[0] * b[1] - b[0] * a[1];
    if (!rimLo || !rimHi || Math.abs(Math.abs(area / 2) - (xHi - xLo) * (yHi - yLo)) > tol * 2 * (xHi - xLo + (yHi - yLo))) return null;
    bands.push({ lo: yLo, hi: yHi });
  }
  bands.sort((a, b) => a.lo - b.lo);
  if (bands.some((b, i) => i > 0 && bands[i - 1]!.hi + 2 * tol >= b.lo)) return null;
  return bands;
}

/** What the wrap builds on (upstream emboss_impl, past its checks): the wall face, its axis and radius, which side the
 *  material is on, the frame the profiles are laid out in, the radius the raised or sunk cap lies on, the body as a whole
 *  wall when it is one, and the whole-turn bands it closes into rings instead. */
export interface WrapPlan {
  readonly face: number;
  readonly origin: Vec3;
  readonly axis: Vec3;
  readonly radius: number;
  readonly outside: boolean;
  readonly radial: Vec3;
  readonly tangent: Vec3;
  readonly cap: number;
  readonly whole: WholeWall | null;
  readonly bands: readonly Band[] | null;
}

/** A tangent wall the wrap cannot read yet (NuoCAD): a face of it is not a rectangle in angle and height. */
export class WallNotPorted extends RangeError {}

/**
 * Upstream emboss_impl's checks, for profiles (placed by the offsets and the angle) on a sketch tangent to a cylinder wall
 * of a body with faces `surfaces`, raised (`depth` > 0) or sunk: the one wall face the sketch touches (the face holding
 * `anchor`, the picked face's point, among several), its whole-wall bounds or its own, and every profile clear of the
 * ends, the seam (a whole wall's, or a face's own that goes all the way round, is wherever the profiles leave room) and the
 * face's edges. Refusals are upstream's (WrapRefused); a face that is not a rectangle in angle and height (a slot cut
 * across it, a slanted end) is WallNotPorted. With `qualify` (upstream's inference), null when the profiles miss the wall.
 */
export function planWrap(surfaces: readonly FaceSurface[], frame: Frame, profiles: readonly Profile[], depth: number, tol: number, anchor: Vec3 | null, qualify: boolean): WrapPlan | null {
  if (!Number.isFinite(depth) || Math.abs(depth) < 1e-6 || Math.abs(depth) > 1e6 || !profiles.length || profiles.length > 4096) throw new WrapRefused("needs finite nonzero depth and 1..4096 profiles");
  const walls = wallFaces(surfaces);
  type Candidate = { f: WallFace; radial: Vec3; tangent: Vec3; alo: number; ahi: number };
  let candidates: Candidate[] = [];
  for (const f of walls) {
    const wf = wallFrame(frame.normal, sub(frame.origin, f.origin), f.axis, f.radius, f.convex, tol);
    if (!wf) continue;
    // A face all the way round has its seam wherever the kernel put it: the profiles keep a turn's room about themselves.
    const [alo, ahi] = f.fullTurn ? [-Math.PI, Math.PI] : wallAngles(f, wf.radial, wf.tangent);
    if (!f.fullTurn && (alo >= -tol / f.radius || ahi <= tol / f.radius)) continue;
    candidates.push({ f, ...wf, alo, ahi });
  }
  if (candidates.length > 1) {
    candidates = candidates.filter((c) => profilesReach(frame, profiles, c.f.origin, c.tangent, c.alo * c.f.radius, c.ahi * c.f.radius) && profilesReach(frame, profiles, c.f.origin, c.f.axis, ...heights(c.f, c.f.origin, c.f.axis)));
  }
  if (candidates.length > 1 && anchor) {
    candidates = candidates.filter((c) => {
      const h = dot(sub(anchor, c.f.origin), c.f.axis);
      const [lo, hi] = heights(c.f, c.f.origin, c.f.axis);
      return Math.abs(Math.hypot(...addScaled(sub(anchor, c.f.origin), c.f.axis, -h)) - c.f.radius) <= tol * 10 && h > lo + tol && h < hi - tol;
    });
  }
  if (!candidates.length) throw new WrapRefused("sketch must be tangent to one cylindrical wall, outside or inside, clear of its seam");
  if (candidates.length > 1) throw new WrapRefused("ambiguous cylindrical face");
  const { f, radial, tangent, alo, ahi } = candidates[0]!;
  const [o, axis, r, outside] = [f.origin, f.axis, f.radius, f.convex];
  if (qualify && !profilesReach(frame, profiles, o, tangent, alo * r, ahi * r)) return null;
  const whole = completeWall(surfaces, o, axis, r, outside, tol);
  if (!whole && !f.rectangular) throw new WallNotPorted("the cylinder wall the sketch touches is not bounded by two arcs round its axis and two lines along it (a cut across it, a slanted end): wrapping onto such a wall is not ported yet");
  const [lo, hi] = whole ? [whole.lo, whole.hi] : heights(f, o, axis);
  if (qualify && !profilesReach(frame, profiles, o, axis, lo, hi)) return null;
  // Raised is out of the material: away from the axis outside, towards it in a bore.
  const cap = outside ? r + depth : r - depth;
  if (whole && outside && cap <= whole.inner + tol * 10) throw new WrapRefused("depth reaches the axis or inner wall");
  if (cap <= tol * 10) throw new WrapRefused("depth reaches the axis");
  if (whole && !outside && (!Number.isFinite(whole.outer) || cap >= whole.outer - tol * 10)) throw new WrapRefused("depth breaks through the outer wall");
  if (anchor) {
    // The picked face's point is on the wall between its ends, and on a partial wall within its angles.
    const h = dot(sub(anchor, o), axis);
    const v = addScaled(sub(anchor, o), axis, -h);
    const angle = alo + ((((Math.atan2(dot(v, tangent), dot(v, radial)) - alo) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI));
    const offFace = !whole && !f.fullTurn && (angle <= alo + tol / r || angle >= ahi - tol / r);
    if (Math.abs(Math.hypot(...v) - r) > tol * 10 || h <= lo + tol || h >= hi - tol || offFace) throw new WrapRefused("saved selection no longer identifies the sketch's cylindrical face");
  }
  const map = onWall(frame, o, axis, tangent);
  const closeTol = 2 * Math.max(tol, 1e-7);
  const bands = whole ? fullTurnBands(profiles, map, r, lo, hi, tol, closeTol) : null;
  if (!bands) {
    const boxes = profiles.map((p) => [p.outer, ...p.holes].flatMap((l) => l.segments.map((s) => wallBox(s, map))));
    const all = boxes.flat();
    const xLo = Math.min(...all.map((b) => b.lo[0])), xHi = Math.max(...all.map((b) => b.hi[0]));
    // Round a whole wall, or a face all the way round, the seam is put where the profiles leave the most room.
    const round = whole !== null || f.fullTurn;
    const [wLo, wHi] = round ? [(xLo + xHi) / 2 - Math.PI * r, (xLo + xHi) / 2 + Math.PI * r] : [alo * r, ahi * r];
    for (const [k, profile] of boxes.entries()) {
      for (const b of profile) {
        if (b.lo[0] > wLo + tol && b.hi[0] < wHi - tol && b.lo[1] > lo + tol && b.hi[1] < hi - tol) continue;
        if (whole && b.lo[1] > lo + tol && b.hi[1] < hi - tol) {
          const width = Math.max(...profile.map((q) => q.hi[0])) - Math.min(...profile.map((q) => q.lo[0]));
          if (width > 2 * Math.PI * r + closeTol) throw new WrapRefused("profile wraps past a full turn across the cylinder seam");
          if (width >= 2 * Math.PI * r - closeTol) throw new WrapRefused("profile wraps a full turn without closing cleanly around the cylinder");
          // Profiles that fit a turn each but not together.
          if (xHi - xLo >= 2 * Math.PI * r - 2 * tol) throw new WrapRefused(`profile ${k + 1} of ${profiles.length} crosses the cylinder seam the other profiles leave: together they wrap past a full turn`);
        }
        throw new WrapRefused("profile crosses a cylinder seam or endcap boundary");
      }
    }
    // A hole in the face (an earlier emboss's footprint): upstream reads the face's edges exactly (wall_outline); NuoCAD
    // keeps every profile out of the box round each hole, on whichever turn the hole is nearest them.
    const turn = 2 * Math.PI * r;
    for (const hole of f.holes) {
      let prev: number | null = null;
      const xs: number[] = [], ys: number[] = [];
      for (const p of hole) {
        const w = sub(p, o);
        let x = Math.atan2(dot(w, tangent), dot(w, radial)) * r;
        if (prev !== null) x += turn * Math.round((prev - x) / turn);
        prev = x;
        xs.push(x), ys.push(dot(w, axis));
      }
      if (!xs.length) continue;
      const shift = turn * Math.round(((xLo + xHi) / 2 - (Math.min(...xs) + Math.max(...xs)) / 2) / turn);
      const [hLo, hHi, vLo, vHi] = [Math.min(...xs) + shift, Math.max(...xs) + shift, Math.min(...ys), Math.max(...ys)];
      if (all.some((b) => b.lo[0] < hHi - tol && b.hi[0] > hLo + tol && b.lo[1] < vHi - tol && b.hi[1] > vLo + tol)) {
        throw new WrapRefused("profile crosses an edge of the cylindrical face (a cut's, a seam's or an endcap's)");
      }
    }
  }
  return { face: f.index, origin: o, axis, radius: r, outside, radial, tangent, cap, whole, bands };
}

/**
 * Upstream infer_cylinder_emboss: whether profiles of a sketch with no face picked wrap round a cylinder wall of the body
 * with faces `surfaces`. A wall counts when the sketch touches it from either side, within half a turn of the line it
 * touches and along its reach; an outside wall the sketch faces into is refused. Null when no wall counts or the profiles
 * miss the one that does; the plan (planWrap with `qualify`) when they wrap.
 */
export function inferWrap(surfaces: readonly FaceSurface[], frame: Frame, profiles: readonly Profile[], depth: number, tol: number): WrapPlan | null {
  let tangent = false;
  for (const f of wallFaces(surfaces)) {
    const wf = wallFrame(frame.normal, sub(frame.origin, f.origin), f.axis, f.radius, false, tol);
    if (!wf) continue;
    const r = f.radius;
    const wrapX = f.convex ? scaled(wf.tangent, -1) : wf.tangent;
    if (!profilesReach(frame, profiles, f.origin, wrapX, -Math.PI * r, Math.PI * r)) continue;
    if (!f.fullTurn) {
      const [lo, hi] = wallAngles(f, wf.radial, wrapX);
      if (lo >= -tol / r || hi <= tol / r) continue;
      if (!profilesReach(frame, profiles, f.origin, wrapX, lo * r, hi * r)) continue;
    }
    const relevant = profilesReach(frame, profiles, f.origin, f.axis, ...heights(f, f.origin, f.axis));
    if (relevant && f.convex && dot(wf.radial, frame.normal) < 0) throw new WrapRefused("sketch normal must point outwards from the exterior wall");
    tangent ||= relevant;
  }
  if (!tangent) return null;
  return planWrap(surfaces, frame, profiles, depth, tol, null, true);
}

/** Upstream cad_geom::cylinder region_half_width: how far a region reaches from its centre across a wall's tangent plane,
 *  at the widest, along the sketch's y where it reads along the axis and along its x otherwise. */
export function regionHalfWidth(c: Vec2, lo: Vec2, hi: Vec2, alongAxis: boolean): number {
  return alongAxis ? Math.max(c[1] - lo[1], hi[1] - c[1]) : Math.max(c[0] - lo[0], hi[0] - c[0]);
}

/** Upstream cad_geom::cylinder ring_pad: how deep a prism through a wall's ring (outer radius `r`, inner `rIn`) reaches each
 *  side of a region's tangent plane, to cover the ring under a region `w` wide for an emboss `reach` deep overlapping the
 *  wall by `overlap`: past the ring's inside, short of its far side. */
export function ringPad(r: number, rIn: number, w: number, reach: number, overlap: number): number {
  const inside = Math.sqrt(Math.max(rIn * rIn - w * w, 0));
  const sag = r - inside;
  const far = Math.max(r + inside - overlap, r);
  return Math.min(reach * 2.5 + 2 + sag, far);
}

/** The middle of a region's area (upstream Region2 centroid: the outline's less its holes'), from points along its loops. */
export function regionCentroid(p: Profile): Vec2 {
  const ring = (l: ProfileLoop) => outlinePoints([{ outer: l, holes: [], area: 0 }]);
  const moment = (pts: readonly Vec2[]): { a: number; c: Vec2 } => {
    const o = pts[0] ?? [0, 0];
    let a2 = 0, cx = 0, cy = 0;
    pts.forEach((p0, i) => {
      const q0 = pts[(i + 1) % pts.length]!;
      const [px, py, qx, qy] = [p0[0] - o[0], p0[1] - o[1], q0[0] - o[0], q0[1] - o[1]];
      const k = px * qy - qx * py;
      a2 += k, cx += (px + qx) * k, cy += (py + qy) * k;
    });
    return Math.abs(a2) < 1e-15 ? { a: 0, c: o } : { a: Math.abs(a2 / 2), c: [o[0] + cx / (3 * a2), o[1] + cy / (3 * a2)] };
  };
  const outer = moment(ring(p.outer));
  let a = outer.a, cx = outer.c[0] * outer.a, cy = outer.c[1] * outer.a;
  for (const h of p.holes) {
    const m = moment(ring(h));
    a -= m.a, cx -= m.c[0] * m.a, cy -= m.c[1] * m.a;
  }
  return Math.abs(a) < 1e-15 ? outer.c : [cx / a, cy / a];
}

/** One profile of a sketch off a wall as upstream lays it (emboss_project_pieces): its prism through the ring, `pad` either
 *  side of the plane on `frame` that touches the wall under its centroid, the profile keeping its sketch coordinates. */
export interface LaidPrism {
  readonly profile: Profile;
  readonly frame: Frame;
  readonly pad: number;
}

/** The ring a sketch off a wall is cut to (upstream's slab): between radii `rIn` and `rOut` about `axis` through `origin`,
 *  from `zLo` to `zHi` along it. */
export interface WallRing {
  readonly origin: Vec3;
  readonly axis: Vec3;
  readonly rIn: number;
  readonly rOut: number;
  readonly zLo: number;
  readonly zHi: number;
}

/**
 * Upstream emboss_project_pieces' cylinder branch, for profiles of a sketch that is not tangent to the picked wall face
 * `face` (of a body with faces `surfaces`, `at` a point on it, which says the side; a face all the way round is laid on
 * the side facing the sketch): each profile laid on the wall at its centroid, as far round
 * as the sketch has the centroid across the axis (its x round the wall when the sketch's x runs more round it than along
 * it, else along the axis) and at its height, its prism standing square to the wall there, and the ring every face of
 * that wall makes, between `depth` out (in, debossed) and a little the other way, as long as those faces reach along the
 * axis. A depth that does not stay below the radius, and a profile whose centroid or the corners of its box land off the
 * wall's faces, are refused (`emboss: ...`, upstream's words). `stacked`: the sketch is square to the axis and the
 * profiles lie apart across the direction that runs round the wall, which is lost, so all land at one height (upstream
 * stacks_at_one_height, #37373).
 */
export function layOnWall(surfaces: readonly FaceSurface[], face: number, at: Vec3, frame: Frame, profiles: readonly Profile[], depth: number, tol: number): { ring: WallRing; prisms: LaidPrism[]; stacked: boolean } {
  const f = surfaces[face];
  if (f?.kind !== "cylinder") throw new RangeError("emboss: selected face is not a cylindrical wall");
  const d = Math.abs(depth);
  const overlap = Math.min(2, Math.max(0.1, d * 0.2));
  const [lo, hi] = depth > 0 ? [-overlap, d] : [-d, overlap];
  const [o, a, r, convex] = [f.origin, f.axis, f.radius, f.convex];
  if (d + overlap >= r) throw new RangeError("emboss: the depth must stay below the cylinder's radius");
  const [rIn, rOut] = convex ? [r + lo, r + hi] : [r - hi, r - lo];
  const wall = wallFaces(surfaces).filter((g) => g.index === face || (g.convex === convex && Math.abs(g.radius - r) <= tol && Math.abs(dot(g.axis, a)) > 1 - 1e-8 && Math.hypot(...addScaled(sub(g.origin, o), a, -dot(sub(g.origin, o), a))) <= tol));
  const reach = wall.map((g) => heights(g, o, a));
  const ring: WallRing = { origin: o, axis: a, rIn, rOut, zLo: Math.min(...reach.map((h) => h[0])), zHi: Math.max(...reach.map((h) => h[1])) };
  const w = sub(at, o);
  const radialAt = unit3(addScaled(w, a, -dot(w, a)));
  // Text reads round the wall when the sketch's x runs round it, along the axis otherwise.
  const [kx, ky] = [dot(frame.xDir, a), dot(frame.yDir, a)];
  const alongAxis = Math.abs(kx) > Math.abs(ky);
  const reading = alongAxis ? frame.yDir : frame.xDir;
  const v = cross(reading, a);
  const vn = Math.hypot(...v) > 1e-12 ? unit3(v) : radialAt;
  // Upstream lays the profiles on the side of the point the face was picked at. NuoCAD records the face, not that point:
  // a face that is part of the wall is on one side; one all the way round is laid on the side facing the sketch.
  const side = f.fullTurn ? dot(vn, sub(frame.origin, o)) : dot(vn, radialAt);
  const radial0 = side >= 0 ? vn : scaled(vn, -1);
  const t = cross(a, radial0);
  const tangent0 = dot(t, reading) >= 0 ? t : scaled(t, -1);
  const off = sub(frame.origin, o);
  const [u0, z0] = [dot(off, tangent0), dot(off, a)];
  const angles = wall.map((g) => wallAngles(g, radial0, tangent0));
  const [tx, ty] = [dot(frame.xDir, tangent0), dot(frame.yDir, tangent0)];
  const laid = (p: Vec2): [number, number] => [(u0 + p[0] * tx + p[1] * ty) / r, z0 + p[0] * kx + p[1] * ky];
  const eps = 1e-9 * (1 + tol / 1e-8);
  const onFaces = ([theta, height]: [number, number]) =>
    angles.some(([alo, ahi], i) => [theta - 2 * Math.PI, theta, theta + 2 * Math.PI].some((x) => x >= alo - eps && x <= ahi + eps) && height >= reach[i]![0] - eps && height <= reach[i]![1] + eps);
  const sign = (x: number) => (x >= 0 ? 1 : -1);
  const across = Math.abs(kx) <= 1e-8 && Math.abs(ky) <= 1e-8;
  const lost = profiles.map((profile) => { const c = regionCentroid(profile); return c[1] * tx - c[0] * ty; });
  const prisms = profiles.map((profile) => {
    const c = regionCentroid(profile);
    const [theta, height] = laid(c);
    // The whole region lies on the wall, not just its centroid: the corners of the box round its outline.
    const pts = outlinePoints([{ outer: profile.outer, holes: [], area: 0 }]);
    const lo2: Vec2 = [Math.min(c[0], ...pts.map((q) => q[0])), Math.min(c[1], ...pts.map((q) => q[1]))];
    const hi2: Vec2 = [Math.max(c[0], ...pts.map((q) => q[0])), Math.max(c[1], ...pts.map((q) => q[1]))];
    const corners: Vec2[] = [lo2, [hi2[0], lo2[1]], hi2, [lo2[0], hi2[1]]];
    // The prism runs square to the wall at the centroid, so a point s round it lands at asin(s / r), not s / r; where the
    // depth goes towards the axis, a point past the ring's inner circle misses the cap or floor.
    const reachTurn = convex === depth > 0 ? 1 : rIn / r;
    const lands = ([tt, h]: [number, number]) => Math.abs(tt - theta) <= reachTurn && onFaces([theta + Math.asin(Math.max(-1, Math.min(1, tt - theta))), h]);
    if (!onFaces([theta, height]) || !corners.every((q) => lands(laid(q)))) {
      // Upstream #34035: a sketch square to the axis beside the wall's ends misses it however small it is.
      const wide = corners.some((q) => Math.abs(laid(q)[0] - theta) > reachTurn);
      if (across && !wide && reach.every(([zlo, zhi]) => z0 < zlo - eps || z0 > zhi + eps)) throw new RangeError("emboss: the sketch plane must face the selected wall: parallel to the axis and outside it");
      throw new RangeError(`emboss: ${NOT_FITTING}`);
    }
    const radial = addScaled(scaled(radial0, Math.cos(theta)), tangent0, Math.sin(theta));
    const tangent = addScaled(scaled(tangent0, Math.cos(theta)), radial0, -Math.sin(theta));
    const atC = addScaled(addScaled(o, a, height), radial, r);
    const [x, y] = alongAxis ? [scaled(a, sign(kx)), tangent] : [tangent, scaled(a, sign(ky))];
    const origin = addScaled(addScaled(atC, x, -c[0]), y, -c[1]);
    const pad = ringPad(r, rIn, regionHalfWidth(c, lo2, hi2, alongAxis), d + overlap, overlap);
    return { profile, frame: { origin, xDir: x, yDir: y, normal: cross(x, y) }, pad };
  });
  return { ring, prisms, stacked: across && lost.some((x) => Math.abs(x - lost[0]!) > tol) };
}

/** The box round the profiles' outlines laid on a planned wall (upstream wall_sector's box): `x` round the wall along the
 *  plan's tangent, `y` along its axis from its origin. */
export function wallBounds(frame: Frame, plan: WrapPlan, profiles: readonly Profile[]): { lo: Vec2; hi: Vec2 } {
  const map = onWall(frame, plan.origin, plan.axis, plan.tangent);
  const boxes = profiles.flatMap((p) => p.outer.segments.map((s) => wallBox(s, map)));
  return {
    lo: [Math.min(...boxes.map((b) => b.lo[0])), Math.min(...boxes.map((b) => b.lo[1]))],
    hi: [Math.max(...boxes.map((b) => b.hi[0])), Math.max(...boxes.map((b) => b.hi[1]))],
  };
}

/** The plane that touches a planned wall where its tangent line is: wall coordinates (wallBounds) as sketch coordinates. */
export function wallTouching(plan: WrapPlan): Frame {
  return { origin: addScaled(plan.origin, plan.radial, plan.radius), xDir: plan.tangent, yDir: plan.axis, normal: cross(plan.tangent, plan.axis) };
}

/** A rectangle profile from `lo` to `hi`, its sides named `<name>:0` to `<name>:3`. */
export function rectangleProfile(lo: Vec2, hi: Vec2, name: string): Profile {
  const pts: Vec2[] = [lo, [hi[0], lo[1]], hi, [lo[0], hi[1]]];
  return { outer: { segments: pts.map((from, i) => ({ kind: "line" as const, from, to: pts[(i + 1) % 4]!, curveId: `${name}:${i}` })) }, holes: [], area: (hi[0] - lo[0]) * (hi[1] - lo[1]) };
}

/** A ring round `axis` through `origin` between radii `rIn` (0: a disc) and `rOut`, from `zLo` to `zHi` along the axis,
 *  as a profile on a frame square to the axis at `zLo` and the length to extrude it. Its circles are `<name>:outer` and
 *  `<name>:inner`. */
export function ringOnAxis(origin: Vec3, axis: Vec3, rIn: number, rOut: number, zLo: number, zHi: number, name: string): { profile: Profile; frame: Frame; length: number } {
  const pick: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const xDir = unit3(cross(axis, pick));
  const circle = (r: number, id: string): ProfileLoop => ({ segments: [{ kind: "circle", center: [0, 0], r, curveId: `${name}:${id}` }] });
  return {
    profile: { outer: circle(rOut, "outer"), holes: rIn > 0 ? [circle(rIn, "inner")] : [], area: Math.PI * (rOut * rOut - rIn * rIn) },
    frame: { origin: addScaled(origin, axis, zLo), xDir, yDir: cross(axis, xDir), normal: axis },
    length: zHi - zLo,
  };
}

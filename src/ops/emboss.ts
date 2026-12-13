// solid.emboss's geometry that needs no kernel: where its profiles go (the offsets and the turn that place them on the face
// without changing the sketch), points along their outlines, and which cylinder walls a sketch plane is tangent to (where
// upstream wraps the profiles round the wall, which NuoCAD does not yet).
//
// Adapted from solidcraft crates/doc/src/eval.rs (emboss_placement, emboss_middle) and crates/doc/src/frame.rs
// (profile_bounds, anchor_point) at 0d753a903ace19a2d8c0ddee6f98d845df70b223 (MIT OR Apache-2.0, taken under MIT; see
// NOTICE and ATTRIBUTION.md): the rule, not the Rust.

import { homogeneous, homogeneousAt } from "../kernel/bezier.js";
import type { FaceSurface, Frame, Profile, ProfileLoop, ProfileSegment, Vec2, Vec3 } from "../kernel/types.js";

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

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A sketch point in the world. */
export function onFrame(frame: Frame, p: Vec2): Vec3 {
  return [frame.origin[0] + frame.xDir[0] * p[0] + frame.yDir[0] * p[1], frame.origin[1] + frame.xDir[1] * p[0] + frame.yDir[1] * p[1], frame.origin[2] + frame.xDir[2] * p[0] + frame.yDir[2] * p[1]];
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

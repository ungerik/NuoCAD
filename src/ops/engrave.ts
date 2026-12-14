// solid.engrave's geometry that needs no kernel (NuoCAD's own command; upstream has none): the cutting tool's shape and
// the groove's width, the tool's cross-section square to the path and its half section for the solid it leaves where it
// plunges, turns a corner and lifts, the sketch curves as path pieces, where the tool stops or turns sharply, where a
// curve bends tighter than the groove is wide, and whether points lie on a flat face.

import { homogeneous, homogeneousAt } from "../kernel/bezier.js";
import type { EdgeCurve, FaceGeometry, Frame, ProfileLoop, ProfileSegment, Vec2, Vec3 } from "../kernel/types.js";
import { ellipseQuarters } from "../sketch/ellipse.js";
import { arcAngles, pointById, type SketchCurve, type SketchModel } from "../sketch/model.js";
import { pieceAt } from "../sketch/profiles-freeform.js";
import { splinePieces } from "../sketch/spline.js";

/** A V tool's included angle (degrees): the range the params take. */
export const V_ANGLE_MIN = 10;
export const V_ANGLE_MAX = 170;

/** The cutting tool, rotationally symmetric about the face normal, as a CNC engraving bit: a V with an included angle and
 *  an optional flat tip, a ball nose, or a flat end mill; each cuts `depth` below the face. */
export type EngraveTool =
  | { readonly shape: "v"; readonly angle: number; readonly depth: number; readonly tip_diameter?: number }
  | { readonly shape: "ball"; readonly diameter: number; readonly depth: number }
  | { readonly shape: "flat"; readonly diameter: number; readonly depth: number };

/** The keys each tool shape takes. */
export const TOOL_KEYS: Readonly<Record<EngraveTool["shape"], readonly string[]>> = {
  v: ["shape", "angle", "depth", "tip_diameter"],
  ball: ["shape", "diameter", "depth"],
  flat: ["shape", "diameter", "depth"],
};

/** What is wrong with a tool (its pointer below `/tool` and what it must be), or null. `range` bounds a length (mm),
 *  `min` is the smallest length the kernel builds. */
export function toolError(tool: unknown, min: number, range: number): { pointer: string; expected: string; value: unknown } | null {
  if (tool === null || typeof tool !== "object" || Array.isArray(tool)) return { pointer: "/tool", expected: "{shape: \"v\", angle, depth, tip_diameter?}, {shape: \"ball\", diameter, depth} or {shape: \"flat\", diameter, depth}", value: tool };
  const t = tool as Record<string, unknown>;
  const shape = t["shape"];
  if (shape !== "v" && shape !== "ball" && shape !== "flat") return { pointer: "/tool/shape", expected: "v, ball or flat", value: shape };
  const keys = TOOL_KEYS[shape];
  for (const k of Object.keys(t)) if (!keys.includes(k)) return { pointer: `/tool/${k}`, expected: `absent: a ${shape} tool takes ${keys.join(", ")}`, value: t[k] };
  const length = (k: string, optional = false, zero = false) => {
    const v = t[k];
    if (optional && v === undefined) return null;
    const ok = typeof v === "number" && Number.isFinite(v) && (zero ? v >= 0 : v >= min) && v <= range;
    return ok ? null : { pointer: `/tool/${k}`, expected: `a number in mm from ${zero ? 0 : min} to ${range} (expressions are not ported yet)`, value: v };
  };
  const bad = length("depth") ?? (shape === "v" ? length("tip_diameter", true, true) : length("diameter"));
  if (bad) return bad;
  if (shape === "v") {
    const a = t["angle"];
    if (!(typeof a === "number" && Number.isFinite(a) && a >= V_ANGLE_MIN && a <= V_ANGLE_MAX)) return { pointer: "/tool/angle", expected: `the V's included angle in degrees, from ${V_ANGLE_MIN} to ${V_ANGLE_MAX}`, value: a };
  }
  return null;
}

/** The groove's width at the face: a V's 2 × depth × tan(angle / 2) + its tip, a ball's chord at the face (its diameter
 *  once the depth reaches the radius), a flat end's diameter. */
export function grooveWidth(tool: EngraveTool): number {
  switch (tool.shape) {
    case "v": return 2 * tool.depth * Math.tan((tool.angle * Math.PI) / 360) + (tool.tip_diameter ?? 0);
    case "ball": {
      const r = tool.diameter / 2;
      return tool.depth >= r ? tool.diameter : 2 * Math.sqrt(tool.depth * (2 * r - tool.depth));
    }
    case "flat": return tool.diameter;
  }
}

/** How far the tool's solid reaches above the face (mm), so the cut starts in the air rather than on the face. */
export function toolOverlap(tool: EngraveTool): number {
  return Math.min(2, Math.max(0.1, tool.depth * 0.2));
}

/**
 * The tool's cross-section square to the path, in (across, up) coordinates: 0 across on the path, 0 up on the face, the
 * cut below it. Below the face it is the tool's shape (the V with its tip, the ball's circle and its straight walls
 * past the radius, the flat end); above the face it rises straight at the groove's half width for `toolOverlap`, so no
 * part of it is wider than the groove. `half` is the part on the positive side with its axis (0 across), the section the
 * tool's solid of revolution turns. Piece ids: `floor` (the tip, the ball's round, the flat end), `wall:left` and
 * `wall:right` (the sides below the face, as the path runs; `wall` in the half section), `top` (what is above it), `axis`
 * (the half section's piece on the axis, which grows no face).
 */
export function toolSection(tool: EngraveTool, half: boolean): ProfileLoop {
  const d = tool.depth, h = toolOverlap(tool), w = grooveWidth(tool) / 2;
  const line = (from: Vec2, to: Vec2, curveId: string): ProfileSegment => ({ kind: "line", from, to, curveId });
  // Positive across is the path's right (the tangent × the face normal), so the sides are named as the path runs.
  const wall = half ? "wall" : "wall:right";
  // From the bottom (the axis, or the left of the floor) up the right side to the face, run counter-clockwise.
  const right: ProfileSegment[] = [];
  // Where the right side meets the face's level, and its mirror's way back down from it.
  let left: ProfileSegment[] = [];
  if (tool.shape === "ball") {
    const r = tool.diameter / 2, c = r - d; // the ball's centre: above the face while the depth is under the radius
    const e = Math.min(0, c); // where the round ends: at the face, or at the centre's height below it
    const at = (a: number): Vec2 => [r * Math.cos(a), c + r * Math.sin(a)];
    const mid = (-Math.PI / 2 + Math.atan2(e - c, w)) / 2;
    right.push(half ? { kind: "arc", from: [0, -d], to: [w, e], center: [0, c], mid: at(mid), ccw: true, curveId: "floor" } : { kind: "arc", from: [-w, e], to: [w, e], center: [0, c], mid: [0, -d], ccw: true, curveId: "floor" });
    if (e < 0) right.push(line([w, e], [w, 0], wall)), left.push(line([-w, 0], [-w, e], "wall:left"));
  } else if (tool.shape === "flat") {
    right.push(line(half ? [0, -d] : [-w, -d], [w, -d], "floor"), line([w, -d], [w, 0], wall));
    left = [line([-w, 0], [-w, -d], "wall:left")];
  } else {
    const t = (tool.tip_diameter ?? 0) / 2;
    if (t > 0) right.push(line(half ? [0, -d] : [-t, -d], [t, -d], "floor"));
    right.push(line([t, -d], [w, 0], wall));
    left = [line([-w, 0], [-t, -d], "wall:left")];
  }
  right.push(line([w, 0], [w, h], "top"));
  if (half) return { segments: [...right, line([w, h], [0, h], "top"), line([0, h], [0, -d], "axis")] };
  return { segments: [...right, line([w, h], [-w, h], "top"), line([-w, h], [-w, 0], "top"), ...left] };
}

/** One piece of a path the tool follows: a segment of a sketch curve (a line, an arc, a circle, one Bézier piece of a
 *  spline or an ellipse), with its curve's id. */
export interface PathPiece {
  readonly curveId: string;
  readonly segment: ProfileSegment;
}

/** A point where the tool plunges, lifts or turns sharply: where its solid of revolution goes, named by the curve end
 *  there (`l3.end`). */
export interface ToolStop {
  readonly name: string;
  readonly at: Vec2;
}

/** The pieces of a sketch curve, in sketch coordinates: a line, an arc (counter-clockwise from its start), a circle, a
 *  spline's Bézier pieces and an ellipse's four rational quarters. */
export function curvePieces(m: SketchModel, c: SketchCurve): ProfileSegment[] {
  switch (c.type) {
    case "line": return [{ kind: "line", from: pointById(m, c.start).pos, to: pointById(m, c.end).pos, curveId: c.id }];
    case "circle": return [{ kind: "circle", center: pointById(m, c.center).pos, r: c.r, curveId: c.id }];
    case "arc": {
      const ctr = pointById(m, c.center).pos, s = pointById(m, c.start).pos;
      const r = Math.hypot(s[0] - ctr[0], s[1] - ctr[1]);
      const [a0, a1] = arcAngles(m, c);
      const at = (a: number): Vec2 => [ctr[0] + r * Math.cos(a), ctr[1] + r * Math.sin(a)];
      return [{ kind: "arc", from: s, to: pointById(m, c.end).pos, center: ctr, mid: at((a0 + a1) / 2), ccw: true, curveId: c.id }];
    }
    case "spline":
      return splinePieces(m, c).map((p) => ({ kind: "bezier", from: p[0]!, to: p[p.length - 1]!, pieces: [p], curveId: c.id }));
    case "ellipse": {
      const q = ellipseQuarters(m, c);
      return q.pieces.map((p, k) => ({ kind: "bezier", from: p[0]!, to: p[p.length - 1]!, pieces: [p], weights: [q.weights[k]!], curveId: c.id }));
    }
  }
}

/** A segment's point and unit tangent at its start (`end` false) or its end, along its run. */
function endOf(s: ProfileSegment, end: boolean): { at: Vec2; dir: Vec2 } {
  const unit = (v: Vec2): Vec2 => {
    const l = Math.hypot(v[0], v[1]);
    return l > 0 ? [v[0] / l, v[1] / l] : [0, 0];
  };
  switch (s.kind) {
    case "line": return { at: end ? s.to : s.from, dir: unit([s.to[0] - s.from[0], s.to[1] - s.from[1]]) };
    case "arc": {
      const p = end ? s.to : s.from;
      const radial: Vec2 = [p[0] - s.center[0], p[1] - s.center[1]];
      return { at: p, dir: unit(s.ccw ? [-radial[1], radial[0]] : [radial[1], -radial[0]]) };
    }
    case "circle": return { at: [s.center[0] + s.r, s.center[1]], dir: [0, 1] };
    case "bezier": {
      const fc = { pieces: s.pieces, ...(s.weights ? { weights: s.weights } : {}), closed: false };
      const k = end ? s.pieces.length - 1 : 0;
      const d = pieceAt(fc, k, end ? 1 : 0);
      // A Bézier whose first two points coincide has no first derivative there: its second points the way.
      const dir = Math.hypot(...d.d1) > 1e-12 ? d.d1 : d.d2;
      return { at: end ? s.to : s.from, dir: unit(dir) };
    }
  }
}

/** Below this angle (radians) between the tangents where two pieces meet, the tool runs on without a corner. */
const TANGENT_TOL = 1e-4;

/**
 * Where the tool's solid of revolution goes: every end of a path that is not met by another piece, and every place where
 * pieces meet other than one piece running smoothly on into the next (a sharp corner, three or more pieces at one point).
 * A closed curve (a circle, an ellipse, a closed spline) has none. Points within `tol` mm are one place.
 */
export function toolStops(pieces: readonly PathPiece[], tol: number): ToolStop[] {
  type End = { name: string; at: Vec2; dir: Vec2; out: boolean };
  const ends: End[] = [];
  const byCurve = new Map<string, number>();
  for (const p of pieces) byCurve.set(p.curveId, (byCurve.get(p.curveId) ?? 0) + 1);
  const seen = new Map<string, number>();
  for (const p of pieces) {
    if (p.segment.kind === "circle") continue;
    const k = seen.get(p.curveId) ?? 0, n = byCurve.get(p.curveId)!;
    seen.set(p.curveId, k + 1);
    const s = endOf(p.segment, false), e = endOf(p.segment, true);
    ends.push({ name: k === 0 ? `${p.curveId}.start` : `${p.curveId}.p${k}`, at: s.at, dir: s.dir, out: true });
    ends.push({ name: k === n - 1 ? `${p.curveId}.end` : `${p.curveId}.p${k + 1}`, at: e.at, dir: e.dir, out: false });
  }
  const groups: End[][] = [];
  for (const e of ends) {
    const g = groups.find((x) => Math.hypot(x[0]!.at[0] - e.at[0], x[0]!.at[1] - e.at[1]) <= tol);
    if (g) g.push(e);
    else groups.push([e]);
  }
  const stops: ToolStop[] = [];
  for (const g of groups) {
    if (g.length === 2) {
      const [a, b] = g as [End, End];
      // The direction of travel through the point: one piece arriving and the other leaving it, or two arriving (or two
      // leaving) from opposite sides.
      const da = a.dir, db = b.out === a.out ? ([-b.dir[0], -b.dir[1]] as Vec2) : b.dir;
      const cross = da[0] * db[1] - da[1] * db[0], dot = da[0] * db[0] + da[1] * db[1];
      if (dot > 0 && Math.abs(cross) < TANGENT_TOL) continue;
    }
    // Named by the curve end listed first: a curve's own start or end before a piece's inner joint.
    const named = g.find((e) => !/\.p\d+$/.test(e.name)) ?? g[0]!;
    stops.push({ name: named.name, at: named.at });
  }
  return stops;
}

/** Where a piece bends tighter than `radius` (its radius of curvature there is smaller): the first such place, or null. */
export function tightBend(pieces: readonly PathPiece[], radius: number): { curveId: string; at: Vec2; radius: number } | null {
  for (const p of pieces) {
    const s = p.segment;
    if (s.kind === "line") continue;
    if (s.kind === "circle" || s.kind === "arc") {
      const r = s.kind === "circle" ? s.r : Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]);
      if (r <= radius) return { curveId: p.curveId, at: s.kind === "circle" ? [s.center[0] + r, s.center[1]] : s.mid, radius: r };
      continue;
    }
    const fc = { pieces: s.pieces, ...(s.weights ? { weights: s.weights } : {}), closed: false };
    let worst: { at: Vec2; radius: number } | null = null;
    for (let k = 0; k < s.pieces.length; k++) {
      for (let i = 0; i <= 64; i++) {
        const { p: q, d1, d2 } = pieceAt(fc, k, i / 64);
        const speed = Math.hypot(d1[0], d1[1]), bend = Math.abs(d1[0] * d2[1] - d1[1] * d2[0]);
        if (!(speed > 1e-12)) continue;
        const r = bend > 0 ? speed ** 3 / bend : Infinity;
        if (r <= radius && (!worst || r < worst.radius)) worst = { at: q, radius: r };
      }
    }
    if (worst) return { curveId: p.curveId, ...worst };
  }
  return null;
}

/** Points along the pieces, in sketch coordinates: 16 along a line, 32 along an arc or a circle, 16 along each Bézier
 *  piece, each with its curve. */
export function pathSamples(pieces: readonly PathPiece[]): { curveId: string; at: Vec2 }[] {
  const out: { curveId: string; at: Vec2 }[] = [];
  for (const p of pieces) {
    const s = p.segment;
    if (s.kind === "line") for (let i = 0; i <= 16; i++) out.push({ curveId: p.curveId, at: [s.from[0] + ((s.to[0] - s.from[0]) * i) / 16, s.from[1] + ((s.to[1] - s.from[1]) * i) / 16] });
    else if (s.kind === "circle") for (let i = 0; i < 32; i++) out.push({ curveId: p.curveId, at: [s.center[0] + s.r * Math.cos((i * Math.PI) / 16), s.center[1] + s.r * Math.sin((i * Math.PI) / 16)] });
    else if (s.kind === "arc") {
      const r = Math.hypot(s.from[0] - s.center[0], s.from[1] - s.center[1]);
      const a0 = Math.atan2(s.from[1] - s.center[1], s.from[0] - s.center[0]);
      let sweep = Math.atan2(s.to[1] - s.center[1], s.to[0] - s.center[0]) - a0;
      sweep = s.ccw ? ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI : -((((-sweep) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI);
      for (let i = 0; i <= 32; i++) out.push({ curveId: p.curveId, at: [s.center[0] + r * Math.cos(a0 + (sweep * i) / 32), s.center[1] + r * Math.sin(a0 + (sweep * i) / 32)] });
    } else {
      s.pieces.forEach((pts, k) => {
        const h = homogeneous(pts, s.weights?.[k]);
        for (let i = 0; i <= 16; i++) {
          const [x, y, w] = homogeneousAt(h, i / 16);
          out.push({ curveId: p.curveId, at: [x / w, y / w] });
        }
      });
    }
  }
  return out;
}

const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** The sketch's frame moved along its normal onto the plane through `onPlane` (the sketch laid on a face parallel to it). */
export function frameOnPlane(frame: Frame, onPlane: Vec3): Frame {
  const k = dot3(sub3(onPlane, frame.origin), frame.normal);
  return { ...frame, origin: [frame.origin[0] + frame.normal[0] * k, frame.origin[1] + frame.normal[1] * k, frame.origin[2] + frame.normal[2] * k] };
}

/** A flat face's outline and holes as polygons in `frame`'s coordinates (the frame lies in the face's plane), each with
 *  how far its chords may lie inside the exact curve (mm). */
export function facePolygons(geometry: FaceGeometry, frame: Frame): { poly: Vec2[]; sag: number }[] {
  const local = (p: Vec3): Vec2 => [dot3(sub3(p, frame.origin), frame.xDir), dot3(sub3(p, frame.origin), frame.yDir)];
  const N = 64;
  return geometry.loops.map((loop) => {
    let sag = 0;
    const pieces = loop.map((c) => curvePoints(c, local, N, (r) => (sag = Math.max(sag, r * (1 - Math.cos(Math.PI / N))))));
    return { poly: chained(pieces), sag };
  });
}

/** Point runs end to end as one polygon: each next run the one whose end lies nearest the last point, turned to start
 *  there (a loop's edges may come in any order, each either way round). */
function chained(pieces: Vec2[][]): Vec2[] {
  const left = pieces.filter((p) => p.length > 0);
  const first = left.shift();
  if (!first) return [];
  const d = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  // The first run turned so that its end meets another run's end (it may come either way round too).
  const near = (q: Vec2) => Math.min(...left.map((p) => Math.min(d(q, p[0]!), d(q, p[p.length - 1]!))));
  const poly = left.length && near(first[0]!) < near(first[first.length - 1]!) ? [...first].reverse() : [...first];
  while (left.length) {
    const end = poly[poly.length - 1]!;
    let best = 0, flip = false, gap = Infinity;
    left.forEach((p, i) => {
      const a = d(end, p[0]!), b = d(end, p[p.length - 1]!);
      if (a < gap) (gap = a), (best = i), (flip = false);
      if (b < gap) (gap = b), (best = i), (flip = true);
    });
    const next = left.splice(best, 1)[0]!;
    poly.push(...(flip ? [...next].reverse() : next));
  }
  return poly;
}

function curvePoints(c: EdgeCurve, local: (p: Vec3) => Vec2, n: number, round: (r: number) => void): Vec2[] {
  switch (c.kind) {
    case "line": return [local(c.a), local(c.b)];
    case "other": return c.points.map(local);
    case "circle": {
      round(c.r);
      const ctr = local(c.center);
      return Array.from({ length: n }, (_, i) => [ctr[0] + c.r * Math.cos((2 * Math.PI * i) / n), ctr[1] + c.r * Math.sin((2 * Math.PI * i) / n)] as Vec2);
    }
    case "arc": {
      const ctr = local(c.center), a = local(c.a), b = local(c.b), m = local(c.mid);
      const r = Math.hypot(a[0] - ctr[0], a[1] - ctr[1]);
      round(r);
      const ang = (p: Vec2) => Math.atan2(p[1] - ctr[1], p[0] - ctr[0]);
      const a0 = ang(a);
      const wrap = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      // The way round that passes the middle.
      const ccw = wrap(ang(m) - a0) < wrap(ang(b) - a0);
      const sweep = ccw ? wrap(ang(b) - a0) || 2 * Math.PI : -(wrap(a0 - ang(b)) || 2 * Math.PI);
      const k = Math.max(2, Math.ceil((Math.abs(sweep) / (2 * Math.PI)) * n));
      return Array.from({ length: k + 1 }, (_, i) => [ctr[0] + r * Math.cos(a0 + (sweep * i) / k), ctr[1] + r * Math.sin(a0 + (sweep * i) / k)] as Vec2);
    }
  }
}

/** Whether `q` lies on the face the polygons outline (inside its outline and outside its holes, by the even-odd rule),
 *  its boundary included within `tol` mm. */
export function onFacePolygons(polys: readonly { poly: readonly Vec2[]; sag: number }[], q: Vec2, tol: number): boolean {
  let inside = false;
  for (const { poly, sag } of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[j]!, b = poly[i]!;
      if (segmentDistance2(q, a, b) <= tol + sag) return true;
      if (a[1] > q[1] !== b[1] > q[1] && q[0] < a[0] + ((q[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) inside = !inside;
    }
  }
  return inside;
}

function segmentDistance2(q: Vec2, a: Vec2, b: Vec2): number {
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]], l2 = d[0] * d[0] + d[1] * d[1];
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1]) / l2)) : 0;
  return Math.hypot(q[0] - a[0] - d[0] * t, q[1] - a[1] - d[1] * t);
}

/** A number as a reply names it: at most four decimals. */
export function mm(x: number): string {
  return String(Math.round(x * 1e4) / 1e4);
}

/** A one-piece Bézier segment cut at its middle into two (homogeneous de Casteljau, so a rational piece stays exact). */
export function splitBezier(s: ProfileSegment & { kind: "bezier" }): (ProfileSegment & { kind: "bezier" })[] {
  return s.pieces.flatMap((pts, k) => {
    const w = s.weights?.[k];
    let v = homogeneous(pts, w);
    const left: (typeof v)[number][] = [v[0]!], right: (typeof v)[number][] = [v[v.length - 1]!];
    while (v.length > 1) {
      v = v.slice(1).map((b, i) => [(v[i]![0] + b[0]) / 2, (v[i]![1] + b[1]) / 2, (v[i]![2] + b[2]) / 2] as (typeof v)[number]);
      left.push(v[0]!), right.unshift(v[v.length - 1]!);
    }
    return [left, right].map((h) => {
      const points = h.map((c) => [c[0] / c[2], c[1] / c[2]] as Vec2);
      return { kind: "bezier" as const, from: points[0]!, to: points[points.length - 1]!, pieces: [points], ...(w ? { weights: [h.map((c) => c[2])] } : {}), curveId: s.curveId };
    });
  });
}

// Adapted from solidcraft solidcore/crates/cad-geom/src/path.rs (PathSpan) at
// b01cd9515700fedc2f2bc2051b472dc93859d65e (Apache-2.0, rewritten here in TypeScript; see NOTICE and
// ATTRIBUTION.md).
//
// The pieces of a path in space (SpacePiece): their ends, points and tangents along them, and the piece run the other
// way. Plain arithmetic, no OCCT: the path resolver (src/ops/spacePath.ts) chains with it and the kernel checks a
// sweep's path with it. Arc angles on SpacePiece are degrees; trig converts to radians inside this boundary.

import { bezierPoint, splitRationalBezier } from "../geom/bezier.js";
import { add as addv, dist3, len3, scale as mul, sub as sub3, unit3 } from "../geom/vec3.js";
import type { SpacePiece, Vec3 } from "./types.js";

export { dist3 };

const DEG_TO_RAD = Math.PI / 180;

/** The point at `t` in [0, 1] along a piece (a Bézier piece by its parameter, an arc by its angle in degrees). */
export function piecePoint(p: SpacePiece, t: number): Vec3 {
  switch (p.kind) {
    case "line": return addv(mul(p.from, 1 - t), mul(p.to, t));
    case "arc": {
      const a = (p.start + (p.end - p.start) * t) * DEG_TO_RAD;
      return addv(p.center, addv(mul(p.x, p.radius * Math.cos(a)), mul(p.y, p.radius * Math.sin(a))));
    }
    case "bezier": return bezierPoint(p.points, p.weights, t);
  }
}

/** Where a piece starts. */
export const pieceStart = (p: SpacePiece): Vec3 => (p.kind === "line" ? p.from : p.kind === "bezier" ? p.points[0]! : piecePoint(p, 0));

/** Where a piece ends. */
export const pieceEnd = (p: SpacePiece): Vec3 => (p.kind === "line" ? p.to : p.kind === "bezier" ? p.points[p.points.length - 1]! : piecePoint(p, 1));

/** The unit tangent at `t` along a piece, the way it runs; [0, 0, 0] where it has none (a Bézier piece whose first two
 *  points coincide falls back to its second derivative's direction at its ends). */
export function pieceTangent(p: SpacePiece, t: number): Vec3 {
  switch (p.kind) {
    case "line": return unit3(sub3(p.to, p.from));
    case "arc": {
      const a = (p.start + (p.end - p.start) * t) * DEG_TO_RAD;
      return unit3(addv(mul(p.x, -Math.sin(a)), mul(p.y, Math.cos(a))));
    }
    case "bezier": {
      // A difference quotient over the curve itself: exact enough for a direction, and the same for rational pieces.
      const h = 1e-6;
      const a = Math.max(0, t - h), b = Math.min(1, t + h);
      const d = unit3(sub3(bezierPoint(p.points, p.weights, b), bezierPoint(p.points, p.weights, a)));
      if (len3(d) > 0) return d;
      const far = t < 0.5 ? 1e-3 : 1 - 1e-3;
      return unit3(t < 0.5 ? sub3(bezierPoint(p.points, p.weights, far), pieceStart(p)) : sub3(pieceEnd(p), bezierPoint(p.points, p.weights, far)));
    }
  }
}

/** The piece run the other way: the same curve from its end to its start. */
export function reversePiece(p: SpacePiece): SpacePiece {
  switch (p.kind) {
    case "line": return { kind: "line", from: p.to, to: p.from, curveId: p.curveId };
    // The angle θ about x × y is the angle −θ about x × (−y).
    case "arc": return { kind: "arc", center: p.center, x: p.x, y: mul(p.y, -1), radius: p.radius, start: -p.end, end: -p.start, curveId: p.curveId };
    case "bezier": return { kind: "bezier", points: [...p.points].reverse(), ...(p.weights ? { weights: [...p.weights].reverse() } : {}), curveId: p.curveId };
  }
}

/** The piece with its start moved onto `at` (a line's or a Bézier piece's first point; an arc is exact and stays). */
export function pieceFrom(p: SpacePiece, at: Vec3): SpacePiece {
  if (p.kind === "line") return { ...p, from: at };
  if (p.kind === "bezier") return { ...p, points: [at, ...p.points.slice(1)] };
  return p;
}

/** The piece with its end moved onto `at` (as pieceFrom). */
export function pieceTo(p: SpacePiece, at: Vec3): SpacePiece {
  if (p.kind === "line") return { ...p, to: at };
  if (p.kind === "bezier") return { ...p, points: [...p.points.slice(0, -1), at] };
  return p;
}

/** A piece split at `t` into the part before and the part after, each exactly on the curve. */
export function splitPiece(p: SpacePiece, t: number): [SpacePiece, SpacePiece] {
  if (p.kind === "line") {
    const at = piecePoint(p, t);
    return [{ ...p, to: at }, { ...p, from: at }];
  }
  if (p.kind === "arc") {
    const a = p.start + (p.end - p.start) * t;
    return [{ ...p, end: a }, { ...p, start: a }];
  }
  const { left, right } = splitRationalBezier(p.points, p.weights, t);
  return [
    { kind: "bezier", ...left, curveId: p.curveId },
    { kind: "bezier", ...right, curveId: p.curveId },
  ];
}

/** Points along a piece: its ends and `n` − 1 between them, evenly in its parameter. */
export function pieceSamples(p: SpacePiece, n = 16): Vec3[] {
  if (p.kind === "line") return [p.from, p.to];
  return Array.from({ length: n + 1 }, (_, i) => (i === 0 ? pieceStart(p) : i === n ? pieceEnd(p) : piecePoint(p, i / n)));
}

/** Every number a piece holds, for the kernel's range check. */
export function pieceNumbers(p: SpacePiece): number[] {
  switch (p.kind) {
    case "line": return [...p.from, ...p.to];
    case "arc": return [...p.center, ...p.x, ...p.y, p.radius, p.start, p.end];
    case "bezier": return [...p.points.flat(), ...(p.weights ?? [])];
  }
}

/** The piece's length along its curve (a Bézier piece's by 64 chords). */
export function pieceLength(p: SpacePiece): number {
  if (p.kind === "line") return dist3(p.from, p.to);
  if (p.kind === "arc") return p.radius * (p.end - p.start) * DEG_TO_RAD;
  const s = pieceSamples(p, 64);
  let sum = 0;
  for (let i = 1; i < s.length; i++) sum += dist3(s[i - 1]!, s[i]!);
  return sum;
}

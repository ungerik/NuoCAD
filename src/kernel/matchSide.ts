// Which side of a face a surface match moves (upstream SurfaceEval::match_side, solidcore-kernel/src/eval/surface.rs,
// #35139, issue #34799; Apache-2.0, see NOTICE and ATTRIBUTION.md): the side that runs along the picked target edges, not the one that happens to pass closest.

import type { Vec3 } from "../geom/types.js";

/** Points read along each side of the face, both ends included. */
export const SIDE_SAMPLES = 17;
/** Starting points tried round a closed target. */
const CLOSED_SHIFTS = 16;
/** The least a side must run along the target (the mean cosine between the two): below it the match would twist. */
const MIN_ALIGNMENT = 0.5;
/** Two sides within this of each other tie. */
const TIE = 1e-2;
const NO_LENGTH = 1e-9;

/** One side of the face: SIDE_SAMPLES points evenly spaced in its parameter, with the surface's derivative along it. */
export interface SideSamples {
  readonly points: readonly Vec3[];
  readonly tangents: readonly Vec3[];
}

export type MatchSideFailure = "no-length" | "not-aligned" | "tie";

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const along = (a: Vec3, d: Vec3, s: number): Vec3 => [a[0] + d[0] * s, a[1] + d[1] * s, a[2] + d[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 | null => {
  const l = length(a);
  return l > 0 && Number.isFinite(l) ? [a[0] / l, a[1] / l, a[2] / l] : null;
};

/** The index of the side of `sides` that moves onto `target` (the picked chain as a polyline), or why none can be told.
 *  Each side is paired with the target by the fraction of their lengths, both ways round (and from every start round a
 *  closed target). A side runs along the target when the paired tangents, the two chords, or its tangents against the
 *  nearest target segments agree to MIN_ALIGNMENT; of those the least paired distance over alignment moves. Sides within
 *  TIE of the best are told apart by their mean distance to the target, and tie when that is within TIE too. */
export function matchSide(sides: readonly SideSamples[], target: readonly Vec3[]): number | MatchSideFailure {
  const segments: { from: Vec3; dir: Vec3; start: number; end: number }[] = [];
  let total = 0;
  for (let k = 1; k < target.length; k++) {
    const d = sub(target[k]!, target[k - 1]!), l = length(d);
    if (!(l > NO_LENGTH)) continue;
    segments.push({ from: target[k - 1]!, dir: [d[0] / l, d[1] / l, d[2] / l], start: total, end: total + l });
    total += l;
  }
  if (!segments.length) return "no-length";
  const first = segments[0]!.from, tail = segments.at(-1)!, last = along(tail.from, tail.dir, tail.end - tail.start);
  const chord = sub(last, first), closed = length(chord) <= 1e-6 * total;
  const targetChord = closed ? null : unit(chord);
  const at = (fraction: number): { p: Vec3; dir: Vec3 } => {
    const s = Math.min(1, Math.max(0, fraction)) * total;
    const seg = segments.find((x) => x.end >= s) ?? tail;
    return { p: along(seg.from, seg.dir, Math.min(seg.end - seg.start, Math.max(0, s - seg.start))), dir: seg.dir };
  };

  const candidates: { side: number; score: number; near: number }[] = [];
  for (const [side, { points, tangents }] of sides.entries()) {
    const run = [0];
    for (let k = 1; k < points.length; k++) run.push(run[k - 1]! + length(sub(points[k]!, points[k - 1]!)));
    const sideLength = run.at(-1)!;
    const units = tangents.map(unit), withTangent = units.filter((t) => t !== null).length;
    // A side that is one point (a cone's tip) runs along nothing.
    if (!(sideLength > NO_LENGTH) || !withTangent) continue;
    const sideChordVec = sub(points.at(-1)!, points[0]!);
    const sideChord = length(sideChordVec) > 1e-6 * sideLength ? unit(sideChordVec) : null;

    let near = 0, nearAlignment = 0;
    points.forEach((p, k) => {
      let best = Infinity, dir: Vec3 = [0, 0, 0];
      for (const s of segments) {
        const d = length(sub(p, along(s.from, s.dir, Math.min(s.end - s.start, Math.max(0, dot(sub(p, s.from), s.dir))))));
        if (d < best) (best = d), (dir = s.dir);
      }
      near += best / points.length;
      const t = units[k];
      if (t) nearAlignment += Math.abs(dot(t, dir)) / withTangent;
    });

    let score = Infinity;
    for (const way of [1, -1])
      for (let shift = 0; shift < (closed ? CLOSED_SHIFTS : 1); shift++) {
        let distance = 0, alignment = 0;
        points.forEach((p, k) => {
          const f = run[k]! / sideLength, g = way > 0 ? f : 1 - f;
          const q = at(closed ? (g + shift / CLOSED_SHIFTS) % 1 : g);
          distance += length(sub(p, q.p)) / points.length;
          const t = units[k];
          if (t) alignment += (way * dot(t, q.dir)) / withTangent;
        });
        if (!closed) {
          if (sideChord && targetChord) alignment = Math.max(alignment, way * dot(sideChord, targetChord));
          const [a, z] = way > 0 ? [first, last] : [last, first];
          distance = 0.5 * distance + 0.25 * (length(sub(points[0]!, a)) + length(sub(points.at(-1)!, z)));
        }
        alignment = Math.max(alignment, nearAlignment);
        if (alignment >= MIN_ALIGNMENT) score = Math.min(score, distance / alignment);
      }
    if (Number.isFinite(score)) candidates.push({ side, score, near });
  }
  if (!candidates.length) return "not-aligned";
  const best = Math.min(...candidates.map((c) => c.score));
  const tied = candidates.filter((c) => c.score - best <= TIE * Math.max(c.score, NO_LENGTH)).sort((a, b) => a.near - b.near);
  const second = tied[1];
  return second && second.near - tied[0]!.near <= TIE * Math.max(second.near, NO_LENGTH) ? "tie" : tied[0]!.side;
}

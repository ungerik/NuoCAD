// A sweep round the sharp corners of its path: the smooth runs between the corners with the section's place on each, the
// plane that halves each corner, and whether the kernel's own mitres are enough. Pure arithmetic. The kernel module has a
// copy in Rust (kernel/geom/src/mitre.rs), and builds the runs, cuts them and joins them.
//
// The construction is solidcraft's, crates/kernel-solidcore/src/smlib_sweeps.rs (smooth_runs, cornered, mitre_of,
// corner_mitre_lead, mitre_cutter) at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0, taken under MIT; see
// NOTICE and ATTRIBUTION.md): each run is swept on its own, straight on past its corners, and cut back to the planes that
// halve them, where the next run, cut the same way, meets it face to face. So a stretch shorter than its mitres take keeps
// what lies between their planes and no more, and runs that pass through each other are joined into one solid.

import { add, cross, dot, len3, scale, sub, unit } from "../geom/vec3.js";
import type { Vec2, Vec3 } from "../geom/types.js";
import { pieceEnd, pieceLength, pieceStart, splitPiece } from "./spacePath.js";
import { apart, atPathStart, carriedFrame, centreOf, CORNER_TURN, outlinePoints, tangentOf, turnBetween, turnedFrame, turnsOntoItself } from "./twist.js";
import type { Frame, ProfileLoop, SpacePiece, SweepOrientation } from "./types.js";

/** The plane that halves a corner of the path. */
export interface Mitre {
  readonly at: Vec3;
  /** Halfway between the directions into the corner and out of it, along the path. */
  readonly normal: Vec3;
  /** What the path turns about there. */
  readonly axis: Vec3;
}

/** A stretch of a path without corners. */
export interface PathRun {
  readonly pieces: readonly SpacePiece[];
  /** The section's frame where each piece starts, and where the last one ends. */
  readonly poses: readonly Frame[];
}

/** A path with corners. */
export interface MitredPath {
  readonly runs: readonly PathRun[];
  /** Where each run starts, and where the last one ends: null at an open path's ends, and where a closed one is parted
   *  without a corner. */
  readonly mitres: readonly (Mitre | null)[];
  readonly closed: boolean;
}

/** The most two directions may differ by for the path to turn a corner (upstream mitre_of): past it the path runs back. */
const TURNS_BACK = Math.PI - 1e-3;
/** How far apart the ends of a closed path may lie, in mm (the kernel's own tolerance). */
const CLOSED_MM = 1e-6;
/** How much of a stretch must be left between its mitres for the kernel's own mitres to be trusted, in mm. */
const LEFT_MM = 1e-6;
/** The parts a curved piece is read in, where the section's way is taken for straight: this many a turn. */
const PARTS_PER_TURN = 36;

const point = (f: Frame, q: Vec2): Vec3 => add(add(f.origin, f.xDir, q[0]), f.yDir, q[1]);

/** Whether a section with this orientation turns with the path as one kept square to it does: also toward a direction
 *  square to the plane the path lies in. */
function turnsWithPath(pieces: readonly SpacePiece[], orientation: SweepOrientation): boolean {
  if (typeof orientation !== "object") return orientation === "perpendicular";
  const d = unit(orientation.direction);
  return pieces.every((p) => Array.from({ length: p.kind === "line" ? 1 : 33 }, (_, i) => tangentOf(p, i / 32)).every((t) => Math.abs(dot(t, d)) < 1e-6));
}

/** Where each piece of a path ends, with the way it runs there and the way the next one leaves (the first one's after the
 *  last), and the turn between them in radians: 0 at the end of an open path. */
function jointsOf(pieces: readonly SpacePiece[]): { joints: { into: Vec3; out: Vec3; at: Vec3; turn: number }[]; closed: boolean } {
  const closed = len3(sub(pieceEnd(pieces.at(-1)!), pieceStart(pieces[0]!))) < CLOSED_MM;
  return { closed, joints: pieces.map((p, i) => {
    const into = tangentOf(p, 1), out = tangentOf(pieces[(i + 1) % pieces.length]!, 0);
    return { into, out, at: pieceEnd(p), turn: i < pieces.length - 1 || closed ? turnBetween(into, out) : 0 };
  }) };
}

/** Whether a path turns a corner, also where a closed one starts. */
export const hasCorner = (pieces: readonly SpacePiece[]): boolean => jointsOf(pieces).joints.some((j) => j.turn > CORNER_TURN);

/**
 * The runs of a path with corners and the section on `frame` (its outline first in `loops`) at each of their pieces. Null
 * for a path without corners and for a section that does not turn with the path; a string says why there is no sweep.
 */
export function mitredPath(pieces: readonly SpacePiece[], orientation: SweepOrientation, frame: Frame, loops: readonly ProfileLoop[]): MitredPath | string | null {
  const { joints, closed } = jointsOf(pieces), turns = joints.map((j) => j.turn);
  if (turns.every((t) => t <= CORNER_TURN) || !turnsWithPath(pieces, orientation)) return null;
  const back = turns.findIndex((t) => t > TURNS_BACK);
  if (back >= 0) return `the path turns back on itself at a corner, at (${joints[back]!.at.map((x) => Number(x.toFixed(3))).join(", ")})`;
  const first = atPathStart(pieces, "perpendicular", frame, centreOf(loops[0]!, frame));
  if (typeof first === "string") return first;
  const mitre = (i: number): Mitre | null => (turns[i]! > CORNER_TURN ? { at: joints[i]!.at, normal: unit(add(joints[i]!.into, joints[i]!.out)), axis: unit(cross(joints[i]!.into, joints[i]!.out)) } : null);
  let runs: { pieces: SpacePiece[]; poses: Frame[] }[] = [], mitres: (Mitre | null)[] = [];
  let pose = first;
  pieces.forEach((p, i) => {
    if (i === 0 || turns[i - 1]! > CORNER_TURN) runs.push({ pieces: [], poses: [pose] }), mitres.push(i ? mitre(i - 1) : closed ? mitre(pieces.length - 1) : null);
    const run = runs.at(-1)!, end = carriedFrame(p, pose, 0, 1);
    run.pieces.push(p), run.poses.push(end);
    pose = i < joints.length - 1 ? turnedFrame(end, joints[i]!.at, joints[i]!.into, joints[i]!.out) : end;
  });
  mitres.push(closed ? mitres[0]! : null);
  if (closed && !mitres[0]) {
    // A closed path that starts inside a run: that run whole, so that both its mitres cut all of it. Not where the section
    // comes back turned, which leaves a step at the start as upstream does.
    const [head, last] = [runs[0]!, runs.at(-1)!], ends = [first, last.poses.at(-1)!] as const;
    if (loops.every((l) => turnsOntoItself(pieces, first, l)) || outlinePoints(loops).flat().every((q) => len3(sub(point(ends[0], q), point(ends[1], q))) < CLOSED_MM)) {
      const whole = { pieces: [...last.pieces, ...head.pieces], poses: [...last.poses.slice(0, -1), ...head.poses] };
      const cut = mitres[runs.length - 1]!;
      [runs, mitres] = [[whole, ...runs.slice(1, -1)], [cut, ...mitres.slice(1, runs.length - 1), cut]];
    }
  }
  if (runs.length === 1) {
    // One run round to its own corner: in two, so that no solid has to meet itself.
    return { runs: halved(runs[0]!), mitres: [mitres[0]!, null, mitres[1]!], closed };
  }
  return { runs, mitres, closed };
}

/** A run as two that meet half-way along it, or at a joint of its pieces next to there. Half-way is as far from the corner as
 *  a run gets: what mitres one end also cuts a part of the run that lies beside that end, past the corner's plane. */
function halved({ pieces, poses }: PathRun): [PathRun, PathRun] {
  const lengths = pieces.map(pieceLength), long = lengths.reduce((a, b) => a + b), joint = 0.01 * long;
  let k = 0, left = long / 2;
  while (left > lengths[k]!) left -= lengths[k++]!;
  if (lengths[k]! - left < joint) k++, left = 0;
  if (left < joint) return [{ pieces: pieces.slice(0, k), poses: poses.slice(0, k + 1) }, { pieces: pieces.slice(k), poses: poses.slice(k) }];
  const t = left / lengths[k]!, middle = carriedFrame(pieces[k]!, poses[k]!, 0, t), [before, after] = splitPiece(pieces[k]!, t);
  return [{ pieces: [...pieces.slice(0, k), before], poses: [...poses.slice(0, k + 1), middle] }, { pieces: [after, ...pieces.slice(k + 1)], poses: [middle, ...poses.slice(k + 1)] }];
}

/** The least value over a loop of one that is linear in its plane: exact for lines and for a circle. */
function leastOver(loop: ProfileLoop, points: readonly Vec2[], value: (q: Vec2) => number): number {
  const s = loop.segments[0]!;
  if (s.kind !== "circle") return Math.min(...points.map(value));
  const [x, y] = s.center, middle = value([x, y]);
  return middle - Math.hypot(value([x + s.r, y]) - middle, value([x, y + s.r]) - middle);
}

/**
 * Whether the kernel's own mitres (OCCT's BRepBuilderAPI_RightCorner) make the right solid of an outline round this path:
 * every corner lies between two lines, each line keeps some length between its ends for all of the outline, and no two
 * runs come near each other but where they meet. OCCT says nothing where one of these fails: a wall with less than nothing
 * left runs backwards, and its solid passes through itself. Where a curve is only read in parts, a near miss counts as one
 * that fails.
 */
export function mitresHold(path: MitredPath, outline: ProfileLoop): boolean {
  const points = outlinePoints([outline])[0]!, straight = outline.segments.every((s) => s.kind === "line" || s.kind === "circle");
  const size = Math.max(...points.map((q) => Math.hypot(q[0] - points[0]![0], q[1] - points[0]![1])));
  // The parts of the sweep, each the hull of its points; a curve's bulge between them is `slack`.
  const parts: { run: number; hull: Vec3[]; middle: Vec3; reach: number; slack: number; first: boolean; last: boolean }[] = [];
  for (const [r, run] of path.runs.entries()) {
    const entry = path.mitres[r]!, exit = path.mitres[r + 1]!, last = run.pieces.length - 1;
    if ((entry && run.pieces[0]!.kind !== "line") || (exit && run.pieces[last]!.kind !== "line")) return false;
    const from = parts.length;
    for (const [i, piece] of run.pieces.entries()) {
      const pose = run.poses[i]!;
      if (piece.kind === "line") {
        const t = tangentOf(piece, 0), long = pieceLength(piece);
        const until = (m: Mitre | null, else_: number) => (q: Vec2) => (m ? dot(sub(m.at, point(pose, q)), m.normal) / dot(t, m.normal) : else_);
        const start = until(i === 0 ? entry : null, 0), end = until(i === last ? exit : null, long);
        if (!(leastOver(outline, points, (q) => end(q) - start(q)) > (straight ? LEFT_MM : 1e-3 * size))) return false;
        parts.push(part(r, points.flatMap((q) => [add(point(pose, q), t, start(q)), add(point(pose, q), t, end(q))]), 0));
        continue;
      }
      let turn = 0;
      for (let k = 0; k < 32; k++) turn += turnBetween(tangentOf(piece, k / 32), tangentOf(piece, (k + 1) / 32));
      const n = Math.max(1, Math.ceil((turn / (2 * Math.PI)) * PARTS_PER_TURN));
      let at = pose;
      for (let k = 0; k < n; k++) {
        const next = carriedFrame(piece, at, k / n, (k + 1) / n), ends = points.flatMap((q) => [point(at, q), point(next, q)]);
        const wide = Math.max(...points.map((q) => len3(sub(point(at, q), point(next, q)))));
        parts.push(part(r, ends, wide * Math.tan(turn / n / 2)));
        at = next;
      }
    }
    if (parts.length > from) parts[from]!.first = parts.at(-1)!.last = true;
  }
  function part(run: number, hull: Vec3[], slack: number): (typeof parts)[number] {
    const middle = scale(hull.reduce((a, b) => add(a, b)), 1 / hull.length);
    return { run, hull, middle, slack, reach: Math.max(...hull.map((p) => len3(sub(p, middle)))), first: false, last: false };
  }
  const n = path.runs.length;
  return parts.every((a, i) => parts.slice(i + 1).every((b) => {
    // Within one run runsIntoItself looks; beside a corner the mitre's plane lies between the two.
    if (a.run === b.run || (a.last && b.first && b.run === a.run + 1) || (path.closed && a.first && b.last && a.run === 0 && b.run === n - 1)) return true;
    const gap = LEFT_MM + a.slack + b.slack;
    return len3(sub(a.middle, b.middle)) > a.reach + b.reach + gap || apart(a.hull, b.hull, gap);
  }));
}

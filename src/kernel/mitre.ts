// A sweep round the sharp corners of its path: the smooth runs between the corners with the section's place on each, the
// plane that halves each corner. Pure arithmetic. The kernel module has a copy in Rust (kernel/geom/src/mitre.rs), which
// also says whether the kernel's own mitres are enough, and builds the runs, cuts them and joins them.
//
// The construction is solidcraft's, crates/kernel-solidcore/src/smlib_sweeps.rs (smooth_runs, cornered, mitre_of,
// corner_mitre_lead, mitre_cutter) at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0, taken under MIT; see
// NOTICE and ATTRIBUTION.md): each run is swept on its own, straight on past its corners, and cut back to the planes that
// halve them, where the next run, cut the same way, meets it face to face. So a stretch shorter than its mitres take keeps
// what lies between their planes and no more, and runs that pass through each other are joined into one solid.

import { add, cross, dot, len3, sub, unit } from "../geom/vec3.js";
import type { Vec2, Vec3 } from "../geom/types.js";
import { pieceEnd, pieceLength, pieceStart, splitPiece } from "./spacePath.js";
import { atPathStart, carriedFrame, centreOf, CORNER_TURN, outlinePoints, tangentOf, turnBetween, turnedFrame, turnsOntoItself } from "./twist.js";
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

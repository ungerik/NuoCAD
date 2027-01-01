// What a surface extrude sweeps (upstream crates/doc/src/eval_surface.rs sheet_chains at 54dafd85): chains of sketch
// curves, open or closed. Picked curves are chained end to end as upstream's curve_chains joins them; picked profiles
// give their boundaries, merged where two picked regions share one as upstream's merge_regions merges them, each loop
// turned so its walls face out of the material (outer loops counter-clockwise, holes clockwise).

import type { Profile, ProfileLoop, ProfileSegment, SegmentChain, Vec2 } from "../kernel/types.js";
import { ellipseQuarters } from "./ellipse.js";
import { arcAngles, pointById, type SketchCurve, type SketchModel } from "./model.js";
import { loopPolyline, signedArea } from "./profiles.js";
import { splineCourse } from "./spline.js";

/** Curve ends this close are one point of a chain (upstream chain_ends_meet). */
export const CHAIN_JOIN_MM = 1e-6;

/** At most this many picked curves (upstream MAX_CHAIN_CURVES). */
export const MAX_CHAIN_CURVES = 1000;

const near = (p: Vec2, q: Vec2) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= CHAIN_JOIN_MM;

/** Where a segment starts and ends (a circle at the point its wire starts, angle 0). */
function ends(s: ProfileSegment): [Vec2, Vec2] {
  if (s.kind === "circle") {
    const p: Vec2 = [s.center[0] + s.r, s.center[1]];
    return [p, p];
  }
  return [s.from, s.to];
}

/** A segment run the other way. */
export function reversedSegment(s: ProfileSegment): ProfileSegment {
  switch (s.kind) {
    case "line": return { ...s, from: s.to, to: s.from };
    case "arc": return { ...s, from: s.to, to: s.from, ccw: !s.ccw };
    case "circle": return s.cw ? { kind: "circle", center: s.center, r: s.r, curveId: s.curveId } : { ...s, cw: true };
    case "bezier": return { ...s, from: s.to, to: s.from, pieces: [...s.pieces].reverse().map((p) => [...p].reverse()), ...(s.weights ? { weights: [...s.weights].reverse().map((w) => [...w].reverse()) } : {}) };
  }
}

/** A chain run the other way. */
export function reversedChain(chain: readonly ProfileSegment[]): ProfileSegment[] {
  return [...chain].reverse().map(reversedSegment);
}

/** A sketch curve as the segments it sweeps, the way it was drawn: a line from its start to its end, an arc round from
 *  where it was started, a circle counter-clockwise, a spline's Bézier pieces, an ellipse's four exact rational
 *  quarters (upstream exact_segs). */
export function curveSegments(m: SketchModel, c: SketchCurve): ProfileSegment[] {
  const at = (id: string) => pointById(m, id).pos;
  switch (c.type) {
    case "line": return [{ kind: "line", from: at(c.start), to: at(c.end), curveId: c.id }];
    case "circle": return [{ kind: "circle", center: at(c.center), r: c.r, curveId: c.id }];
    case "arc": {
      const center = at(c.center), s = at(c.start), e = at(c.end);
      const r = Math.hypot(s[0] - center[0], s[1] - center[1]);
      const [a0, a1] = arcAngles(m, c);
      const am = (a0 + a1) / 2;
      const arc: ProfileSegment = { kind: "arc", from: s, to: e, center, mid: [center[0] + r * Math.cos(am), center[1] + r * Math.sin(am)], ccw: true, curveId: c.id };
      // Drawn clockwise: the model keeps it counter-clockwise from its end back to its start.
      return c.reversed ? [reversedSegment(arc)] : [arc];
    }
    case "spline": {
      const course = splineCourse(m, c), { pieces } = course;
      if (!pieces.length) return [];
      return [{ kind: "bezier", from: pieces[0]![0]!, to: pieces.at(-1)!.at(-1)!, ...course, curveId: c.id }];
    }
    case "ellipse": {
      const { pieces, weights } = ellipseQuarters(m, c);
      const p = pieces[0]![0]!;
      return [{ kind: "bezier", from: p, to: p, pieces, weights, curveId: c.id }];
    }
  }
}

/** The picked curves as chains (upstream curve_chains): each chain grows from the first curve left, taking at either
 *  end any curve that meets it there (turned round if it must be), until it closes or nothing meets it. Throws for an
 *  id the sketch has no curve for. */
export function curveChains(m: SketchModel, ids: readonly string[]): ProfileSegment[][] {
  if (ids.length > MAX_CHAIN_CURVES) throw new RangeError(`at most ${MAX_CHAIN_CURVES} curves`);
  const pieces = ids
    .map((id) => {
      const c = m.curves.find((x) => x.id === id);
      if (!c) throw new RangeError(`no curve ${id} in the sketch`);
      return curveSegments(m, c);
    })
    .filter((p) => p.length > 0);
  const chains: ProfileSegment[][] = [];
  for (let chain = pieces.shift(); chain; chain = pieces.shift()) {
    for (;;) {
      const head = ends(chain[0]!)[0], tail = ends(chain.at(-1)!)[1];
      if (near(head, tail)) break;
      const i = pieces.findIndex((p) => {
        const [s, e] = [ends(p[0]!)[0], ends(p.at(-1)!)[1]];
        return near(s, tail) || near(e, tail) || near(s, head) || near(e, head);
      });
      if (i < 0) break;
      const p = pieces.splice(i, 1)[0]!;
      const [s, e] = [ends(p[0]!)[0], ends(p.at(-1)!)[1]];
      if (near(s, tail)) chain = [...chain, ...p];
      else if (near(e, tail)) chain = [...chain, ...reversedChain(p)];
      else if (near(e, head)) chain = [...p, ...chain];
      else chain = [...reversedChain(p), ...chain];
    }
    chains.push(chain);
  }
  return chains;
}

/** A loop turned counter-clockwise (`ccw`) or clockwise. */
function oriented(loop: ProfileLoop, ccw: boolean): ProfileSegment[] {
  const only = loop.segments[0];
  if (loop.segments.length === 1 && only?.kind === "circle") return [ccw ? { kind: "circle", center: only.center, r: only.r, curveId: only.curveId } : { ...only, cw: true }];
  return signedArea(loopPolyline(loop)) > 0 === ccw ? [...loop.segments] : reversedChain(loop.segments);
}

/** Whether `a` and `b` are one boundary piece run both ways (two picked regions' shared side). */
function opposite(a: ProfileSegment, b: ProfileSegment): boolean {
  if (a.kind === "circle" && b.kind === "circle") return near(a.center, b.center) && Math.abs(a.r - b.r) <= CHAIN_JOIN_MM && !a.cw !== !b.cw;
  if (a.kind !== b.kind || a.kind === "circle" || b.kind === "circle") return false;
  if (!(near(a.from, b.to) && near(a.to, b.from))) return false;
  if (a.kind === "arc" && b.kind === "arc") return near(a.mid, b.mid);
  if (a.kind === "bezier" && b.kind === "bezier") {
    const pa = loopPolyline({ segments: [a] }), pb = loopPolyline({ segments: [reversedSegment(b)] });
    return pa.length === pb.length && pa.every((p, i) => Math.hypot(p[0] - pb[i]![0], p[1] - pb[i]![1]) < 1e-6);
  }
  return true;
}

/** The picked profiles' boundaries as closed chains (upstream merge_regions, then each region's outer loop and holes):
 *  every outer loop counter-clockwise and every hole clockwise, so the walls face out of the material; a side two picked
 *  regions share runs both ways and is dropped, so adjacent regions sweep their union's outline. */
export function profileChains(profiles: readonly Profile[]): ProfileSegment[][] {
  const loops = profiles.flatMap((p) => [oriented(p.outer, true), ...p.holes.map((h) => oriented(h, false))]);
  if (profiles.length < 2) return loops;
  // Tagged by loop, so a sliver's two sides never cancel each other.
  const segs = loops.flatMap((l, k) => l.map((s) => ({ s, k, gone: false })));
  for (const a of segs) {
    if (a.gone) continue;
    const b = segs.find((x) => !x.gone && x !== a && x.k !== a.k && opposite(a.s, x.s));
    if (b) a.gone = b.gone = true;
  }
  if (!segs.some((x) => x.gone)) return loops;
  // What is left runs round the union's loops: follow each piece to the one that starts where it ends.
  const left = segs.filter((x) => !x.gone).map((x) => x.s);
  const chains: ProfileSegment[][] = [];
  while (left.length) {
    const chain = [left.shift()!];
    for (;;) {
      const tail = ends(chain.at(-1)!)[1];
      if (near(tail, ends(chain[0]!)[0])) break;
      const i = left.findIndex((s) => near(ends(s)[0], tail));
      if (i < 0) break;
      chain.push(left.splice(i, 1)[0]!);
    }
    chains.push(chain);
  }
  return chains;
}

/** The chains a surface extrude sweeps: the picked profiles' boundaries first, then the picked curves' chains (upstream
 *  sheet_chains). Throws when there is nothing to sweep. */
export function sheetChains(profileLoops: readonly SegmentChain[], curves: readonly SegmentChain[]): SegmentChain[] {
  const chains = [...profileLoops, ...curves];
  if (!chains.length) throw new RangeError("pick the profiles or curves");
  return chains;
}

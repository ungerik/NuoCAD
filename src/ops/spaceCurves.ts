// The 3D curves a sketch takes from the design and keeps linked to it: a helix wound on a round face (sketch.helix), where
// two bodies, faces or sketch curves cross (sketch.intersection_curve), and a sketch's curves laid onto faces
// (sketch.project_to_surface). Each reads its sources through the sketch's place in the design (projectedGeometry.ts
// LinkWorld), asks the kernel for exact pieces and joins those that meet end to end into one curve each.
//
// The rules are solidcraft's at ca999a7d: crates/doc/src/project3d.rs (meeting, join_ends, smooth_ends, span_over) and
// crates/doc/src/project.rs (helix_on_face, projected_wires, first_hits, past_face_wires, dropped_wires, joined_wires;
// MIT OR Apache-2.0, taken under MIT). See NOTICE and ATTRIBUTION.md.

import { planeFromNormal, type RoundSurface } from "../geom/datum.js";
import { applyDir, applyPoint, placeFrame, type Mat34 } from "../geom/placement.js";
import type { Frame, Vec3 } from "../geom/types.js";
import { add, cross, dist3, dot, len3, scale, sub, unit3 } from "../geom/vec3.js";
import type { Kernel } from "../kernel/kernel.js";
import { pieceEnd, pieceLength, piecePoint, pieceStart, pieceTangent, reversePiece, splitPiece } from "../kernel/spacePath.js";
import { unlessStopped } from "../kernel/limits.js";
import { KernelFailure, type Body, type ProfileSegment, type SpacePiece } from "../kernel/types.js";
import type { LinkGeom } from "../sketch/link.js";
import { wireById } from "../sketch/wire.js";
import type { WireExact } from "../sketch/wireGeom.js";
import { roundSurface } from "./construct.js";
import { curvePieces } from "./engrave.js";
import { helixPieces, placeHelix, type Helix, type HelixEnd } from "./helix.js";
import { roundFaces } from "./holes.js";
import { describeRef, LinkConflict, producer, standingFace, type LinkRef, type LinkWorld, type SpaceNotes } from "./projectedGeometry.js";
import type { SpaceCurveCommand } from "./spaceRefs.js";
import { planarPieces, wirePieces } from "./spacePath.js";

/** What a reference names, as these commands read it. `rel` brings its own component's coordinates to the sketch's. */
export type SpaceSource =
  | { readonly kind: "face"; readonly what: string; readonly body: Body; readonly face: number; readonly rel: Mat34 | undefined }
  | { readonly kind: "body"; readonly what: string; readonly body: Body; readonly rel: Mat34 | undefined }
  /** A sketch's curve in the coordinates of this sketch's component, with the plane it is drawn in (none for a 3D curve). */
  | { readonly kind: "curve"; readonly what: string; readonly id: string; readonly pieces: readonly SpacePiece[]; readonly drawn: { readonly segments: readonly ProfileSegment[]; readonly frame: Frame } | null };

/** A projected curve that no part of the faces is met by: it is left out where others land. */
export class MissesFace extends RangeError {}

/** What came of one link: its curves, or why it has none. */
export type SpaceRead = LinkGeom[] | Error;

/** What reference `r` names, read as the design stands; throws as readLink does. */
export function readSpaceSource(w: LinkWorld, r: LinkRef): SpaceSource {
  const what = describeRef(r);
  if (r.kind === "face") {
    const { body, inside } = standingFace(w, r.ref);
    const face = w.kernel.take({ op: "facesAt", body, at: inside })[0];
    if (face === undefined) throw new RangeError(`${what} cannot be found on its body`);
    return { kind: "face", what, body, face, rel: w.rel };
  }
  if (r.kind === "body") {
    const b = producer(w, r.ref, "body");
    return { kind: "body", what, body: w.current(b.name) ?? b.body, rel: w.rel };
  }
  if (r.kind !== "sketch" || r.curve === undefined) throw new RangeError(`${what} is no face, body or sketch curve`);
  const src = w.sketchOf(r.sketch);
  if (!src) throw new LinkConflict({ step: r.sketch, role: r.curve }, [], `no sketch \`${r.sketch}\` on the path`);
  if (src.stepId === w.sketch) throw new RangeError("a sketch's own curves cannot be its references: name a curve of another sketch");
  if (w.order(src.stepId) > w.order(w.sketch)) throw new RangeError(`sketch \`${src.name}\` comes after this sketch in the timeline, so its geometry cannot be used here. Use a sketch after it, or name a sketch made before it.`);
  const curve = src.model.curves.find((c) => c.id === r.curve);
  if (curve) {
    const frame = w.rel ? placeFrame(w.rel, src.frame) : src.frame, segments = curvePieces(src.model, curve);
    return { kind: "curve", what, id: r.curve, pieces: planarPieces(segments, frame), drawn: { segments, frame } };
  }
  const wire = wireById(src.model, r.curve);
  if (!wire) throw new LinkConflict({ step: src.stepId, role: r.curve }, src.model.curves.map((c) => c.id), `sketch curve ${r.curve} does not exist in sketch ${src.stepId}`);
  const pieces = wirePieces(wire, null);
  if (typeof pieces === "string") throw new RangeError(pieces);
  if (!pieces.length) throw new RangeError(`\`${r.curve}\` is a 3D point, not a curve`);
  return { kind: "curve", what, id: r.curve, pieces: w.rel ? pieces.map((p) => placedBy(w.rel!, p)) : pieces, drawn: null };
}

const placedBy = (m: Mat34, p: SpacePiece): SpacePiece =>
  p.kind === "line" ? { ...p, from: applyPoint(m, p.from), to: applyPoint(m, p.to) } : p.kind === "arc" ? { ...p, center: applyPoint(m, p.center), x: applyDir(m, p.x), y: applyDir(m, p.y) } : { ...p, points: p.points.map((q) => applyPoint(m, q)) };

/** A body where it stands seen from the sketch's component. */
const placed = (kernel: Kernel, s: { readonly body: Body; readonly rel: Mat34 | undefined }): Body => (s.rel ? kernel.take({ op: "transform", body: s.body, matrix: s.rel }) : s.body);

/** A piece as a 3D curve of a sketch holds it. */
const exactOf = (p: SpacePiece): WireExact =>
  p.kind === "line" ? { type: "bezier", points: [p.from, p.to] } : p.kind === "arc" ? { type: "circle", origin: p.center, x: p.x, y: p.y, radius: p.radius, interval: [p.start, p.end] } : { type: "bezier", points: p.points, ...(p.weights ? { weights: p.weights } : {}) };

const wiresOf = (runs: readonly Run[]): LinkGeom[] => runs.map((r) => ({ kind: "wire", exact: r.map(exactOf) }));

// Runs: curves as pieces end to end

type Run = readonly SpacePiece[];
const runStart = (r: Run): Vec3 => pieceStart(r[0]!);
const runEnd = (r: Run): Vec3 => pieceEnd(r.at(-1)!);
const turned = (r: Run): Run => [...r].reverse().map(reversePiece);
const closes = (r: Run, near: number): boolean => dist3(runStart(r), runEnd(r)) <= near && r.reduce((l, p) => l + pieceLength(p), 0) > 4 * near;

/** How straight two runs go on into each other at a joint: the cosine of the turn, 1 for none. */
const goesOn = (a: Run, b: Run): number => dot(pieceTangent(a.at(-1)!, 1), pieceTangent(b[0]!, 0));

/** The cosine within which two curves that meet run on into each other smoothly (upstream TANGENT_CHAIN, 1°). */
const SMOOTH = Math.cos(Math.PI / 180);

/** Runs that meet end to end, within `near`, as one, in any order and whichever way each runs. Where more than two ends
 *  meet, those that run on smoothly into each other are joined, and no others: curves that cross stay whole. */
export function joinRuns(runs: readonly Run[], near: number): Run[] {
  const left = runs.filter((r) => r.length);
  const out: Run[] = [];
  /** The run of `left` that goes on from the end of `cur`, turned to do so, and its place. */
  const next = (cur: Run): { at: number; run: Run } | null => {
    const end = runEnd(cur);
    const met = left.flatMap((r, at) => [r, turned(r)].flatMap((run) => (dist3(runStart(run), end) <= near ? [{ at, run, on: goesOn(cur, run) }] : [])));
    if (met.length < 2) return met[0] ?? null;
    const best = met.reduce((a, b) => (b.on > a.on ? b : a));
    return best.on >= SMOOTH ? best : null;
  };
  while (left.length) {
    let cur: Run = left.shift()!;
    for (const way of [0, 1]) {
      for (let on = closes(cur, near) ? null : next(cur); on; on = closes(cur, near) ? null : next(cur)) {
        left.splice(on.at, 1);
        cur = [...cur, ...on.run];
      }
      // Then from its other end, and back to the way it ran.
      cur = way === 0 ? turned(cur) : turned(cur);
    }
    out.push(cur);
  }
  return out;
}

/** The point halfway along a run. */
function middleOf(run: Run): Vec3 {
  const lengths = run.map(pieceLength);
  let left = lengths.reduce((a, b) => a + b, 0) / 2;
  for (const [i, l] of lengths.entries()) {
    if (left <= l || i === run.length - 1) return piecePoint(run[i]!, l > 0 ? Math.min(1, left / l) : 0);
    left -= l;
  }
  return runStart(run);
}

/** Places along a run, `n` to a piece. */
const places = (run: Run, n: number): Vec3[] => run.flatMap((p) => Array.from({ length: n + 1 }, (_, k) => piecePoint(p, k / n)));

/** How near a run passes a point: by places along it, then closer in between them. */
function nearness(run: Run, at: Vec3): number {
  let best = Infinity;
  for (const p of run) {
    const n = p.kind === "line" ? 1 : 32, d = (t: number) => dist3(piecePoint(p, Math.min(1, Math.max(0, t))), at);
    const k = Array.from({ length: n + 1 }, (_, i) => i / n).reduce((a, b) => (d(b) < d(a) ? b : a));
    let [lo, hi] = [Math.max(0, k - 1 / n), Math.min(1, k + 1 / n)];
    for (let i = 0; i < 60; i++) {
      const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3;
      if (d(a) < d(b)) hi = b;
      else lo = a;
    }
    best = Math.min(best, d(k), d((lo + hi) / 2));
  }
  return best;
}

// A helix

/** The helix `p` asks for on the face, and its curve. The axis is taken the way its largest component is positive, so that
 *  "the low end" is the lower one of an upright cylinder whichever way the kernel has its axis. */
function helix(kernel: Kernel, p: Record<string, unknown>, s: SpaceSource): { geom: LinkGeom[]; helix: Helix } {
  if (s.kind !== "face") throw new RangeError("a helix is wound on a face");
  const surfaces = kernel.take({ op: "faceSurfaces", body: s.body }), own = surfaces[s.face], round = roundSurface(own);
  if (!own || !round || (round.kind !== "cylinder" && round.kind !== "cone")) throw new RangeError(`a helix is wound on a cylindrical or conical face, which ${s.what} is not`);
  let origin: Vec3, radius = 0, slope = 0, extent: readonly [number, number];
  if (round.kind === "cylinder") {
    [origin, radius, extent] = [round.origin, round.radius, own.kind === "cylinder" ? own.along : [0, 0]];
  } else {
    const cone = roundFaces(kernel.take({ op: "faceForms", body: s.body, faces: "all" }), kernel.take({ op: "edgeShapes", body: s.body })).cones.find((c) => c.face === s.face);
    if (!cone) throw new RangeError(`how far ${s.what} reaches along its axis cannot be read`);
    [origin, slope, extent] = [round.apex, Math.tan(round.halfAngle), dot(cone.axis, round.axis) > 0 ? cone.t : [-cone.t[1], -cone.t[0]]];
  }
  let axis = round.axis;
  if (s.rel) [origin, axis] = [applyPoint(s.rel, origin), applyDir(s.rel, axis)];
  const largest = axis.reduce((a, b) => (Math.abs(b) > Math.abs(a) + 1e-9 ? b : a));
  if (largest < 0) [axis, slope, extent] = [scale(axis, -1), -slope, [-extent[1], -extent[0]]];
  const end = (v: unknown): HelixEnd => {
    const o = (v ?? {}) as { angle?: number; point?: Vec3 };
    return o.point ? { point: o.point } : { angle: o.angle ?? 0 };
  };
  const made = placeHelix({
    wall: { origin, axis, radius, slope }, extent, input: (p["input"] as "turns" | undefined) ?? "turns",
    turns: p["turns"] as number, pitch: p["pitch"] as number, start: end(p["start"]), end: end(p["end"]), clockwise: p["direction"] !== "counterclockwise",
  });
  return { geom: [{ kind: "wire", exact: helixPieces(made).map((q) => ({ type: "bezier", ...q })) }], helix: made };
}

// Where two things cross

type Box = { readonly min: Vec3; readonly max: Vec3 };
const boxOf = (points: readonly Vec3[]): Box => ({ min: [0, 1, 2].map((i) => Math.min(...points.map((p) => p[i]!))) as unknown as Vec3, max: [0, 1, 2].map((i) => Math.max(...points.map((p) => p[i]!))) as unknown as Vec3 });
const diagonal = (b: Box): number => dist3(b.min, b.max);

/** How far above and below `frame` a box reaches, and a little more. */
function spanOver(frame: Frame, b: Box): { type: "span"; low: number; high: number } {
  const heights = Array.from({ length: 8 }, (_, i) => dot(sub([i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]], frame.origin), frame.normal));
  const pad = diagonal(b) * 0.02 + 1e-3;
  return { type: "span", low: Math.min(...heights) - pad, high: Math.max(...heights) + pad };
}

/** The curves in which two sources cross. A sketch curve stands for the wall it makes straight along its sketch's normal,
 *  as far as the other side reaches. */
function crossing(kernel: Kernel, a: SpaceSource, b: SpaceSource): LinkGeom[] {
  const drawn = (s: SpaceSource) => {
    if (s.kind !== "curve") return null;
    if (!s.drawn) throw new RangeError(`3D ${s.what} has no sketch plane to extrude along: name a curve drawn on a sketch's plane, a face or a body`);
    return { ...s.drawn, box: boxOf(places(s.pieces, 8)) };
  };
  const [da, db] = [drawn(a), drawn(b)];
  const solid = (s: SpaceSource): { body: Body; faces: number[]; box: Box } | null => {
    if (s.kind === "curve") return null;
    const body = placed(kernel, s), faces = s.kind === "face" ? [s.face] : kernel.take({ op: "faceSurfaces", body: s.body }).map((_, i) => i);
    return { body, faces, box: kernel.take({ op: "measure", body }).bbox };
  };
  const [sa, sb] = [solid(a), solid(b)];
  const wall = (d: NonNullable<typeof da>, other: typeof da, across: typeof sa) => {
    let extent: { type: "span"; low: number; high: number };
    if (across) extent = spanOver(d.frame, across.box);
    else {
      // As far as a crossing of the two walls can lie: |s| · sin(angle between their normals) is at most how far apart the curves are.
      const sin = len3(cross(d.frame.normal, other!.frame.normal));
      if (sin < 1e-6) throw new RangeError("the two curves' sketches are parallel, so their extrusions never cross in a curve");
      const reach = (diagonal(boxOf([d.box.min, d.box.max, other!.box.min, other!.box.max])) / sin) * 1.05 + 1e-3;
      extent = { type: "span", low: -reach, high: reach };
    }
    const { body, topology } = kernel.take({ op: "extrudeSheet", chains: [d.segments], frame: d.frame, extent });
    return { body, faces: topology.faces.map((f) => f.index), box: d.box };
  };
  const [x, y] = [sa ?? wall(da!, db, sb), sb ?? wall(db!, da, sa)];
  const met = kernel.take({ op: "crossings", a: { body: x.body, faces: x.faces }, b: { body: y.body, faces: y.faces } });
  const size = Math.max(diagonal(x.box), diagonal(y.box), 1);
  const runs = joinRuns(met, Math.max(2e-5, size * 1e-7));
  if (!runs.length) throw new RangeError(`${a.what} and ${b.what} do not meet in a curve`);
  return wiresOf(runs);
}

// Curves onto a face

/** The parts of a run between the places where, seen along `d`, it turns back: past the outline of a round face a
 *  projected curve runs on behind it. */
function turnParts(run: Run, d: Vec3): { run: Run; ends: readonly [boolean, boolean] }[] {
  const aside = (p: SpacePiece, t: number): Vec3 => {
    const v = pieceTangent(p, t);
    return sub(v, scale(d, dot(v, d)));
  };
  const parts: SpacePiece[][] = [[]];
  let last: Vec3 | null = null;
  for (const whole of run) {
    let rest = whole, from = 0, before = 0;
    const n = whole.kind === "line" ? 1 : 48;
    for (let i = 0; i <= n; i++) {
      const t = i / n, v = aside(whole, t);
      if (len3(v) < 1e-5) continue;
      if (last && dot(last, v) < 0) {
        let [lo, hi] = [before, t];
        if (i > 0) for (let k = 0; k < 60; k++) {
          const mid = (lo + hi) / 2;
          if (dot(last, aside(whole, mid)) > 0) lo = mid;
          else hi = mid;
        }
        const at = (hi - from) / (1 - from);
        if (at > 1e-9 && at < 1 - 1e-9) {
          const [a, b] = splitPiece(rest, at);
          parts.at(-1)!.push(a);
          [rest, from] = [b, hi];
        } else if (at >= 1 - 1e-9) break;
        parts.push([]);
      }
      [last, before] = [v, t];
    }
    parts.at(-1)!.push(rest);
  }
  const kept = parts.filter((p) => p.length);
  return kept.map((p, i) => ({ run: p, ends: [i > 0, i < kept.length - 1] }));
}

interface Target {
  readonly kernel: Kernel;
  readonly body: Body;
  readonly face: number;
  /** The face alone, where it is asked for. */
  alone(): { readonly body: Body; readonly face: number };
  readonly size: number;
  /** How far off a curve the kernel laid on a face may lie, and what counts as met at the source. */
  readonly slack: number;
}

/** Whether a projection along `d` from the plane `from` meets the face at this part first, told by the part's middle:
 *  neither behind the source nor behind another face. A face the source itself lies on does not hide it. */
function meetsFirst(t: Target, on: { readonly body: Body; readonly face: number }, part: Run, d: Vec3, from: Frame): boolean {
  const mid = middleOf(part), lean = dot(d, from.normal), reach = 2 * t.size;
  let ahead = reach;
  if (Math.abs(lean) > 1e-9) {
    ahead = dot(sub(mid, from.origin), from.normal) / lean;
    if (ahead < -t.slack) return false;
    ahead = Math.min(Math.max(ahead, 0), reach);
  }
  const ray = { from: add(mid, d, -(ahead + t.slack)), way: d };
  const hit = (least: number) => t.kernel.take({ op: "rays", body: on.body, rays: [ray], least })[0] ?? null;
  let first = hit(0);
  if (first && first.face !== on.face && first.distance <= 2 * t.slack) first = hit(2 * t.slack);
  return !first || first.distance >= ahead;
}

interface Landed { readonly runs: Run[]; readonly cut: boolean }

/** A curve laid onto one face along `way` or against it: what the projection meets first, its parts joined. */
function alongWay(t: Target, curve: Extract<SpaceSource, { kind: "curve" }>, way: Vec3, past: boolean): Landed | null {
  const runs = t.kernel.take({ op: "projectOnto", pieces: curve.pieces, onto: { body: t.body, faces: [t.face] }, along: way });
  for (const d of [way, scale(way, -1)]) {
    const from = curve.drawn?.frame ?? planeFromNormal(pieceStart(curve.pieces[0]!), d);
    const parts = runs.flatMap((r) => turnParts(r, d)).map((p) => p.run);
    // What hangs in front of the middle of every part hides none of them: they are judged by the face alone.
    for (const on of [() => t, () => t.alone()]) {
      const judge = on(), seen = parts.map((p) => meetsFirst(t, judge, p, d, from));
      if (!seen.includes(true)) continue;
      const kept = parts.filter((_, i) => seen[i]);
      if (!past) return { runs: joinRuns(kept, 2 * t.slack), cut: false };
      return pastEdge(t, curve, d, kept, parts.filter((_, i) => !seen[i]));
    }
  }
  return null;
}

/** The parts of a projected curve continued past the face's edge on its surface, to the curve's own ends or to where the
 *  surface turns away. A part that something hides stays hidden, so its neighbours stand as they are. */
function pastEdge(t: Target, curve: Extract<SpaceSource, { kind: "curve" }>, d: Vec3, kept: readonly Run[], hidden: readonly Run[]): Landed {
  const open = curve.pieces.length ? [pieceStart(curve.pieces[0]!), pieceEnd(curve.pieces.at(-1)!)] : [];
  const over = (p: Vec3) => open.some((q) => { const v = sub(p, q); return len3(sub(v, scale(d, dot(v, d)))) <= 10 * t.slack; });
  let whole: { run: Run; ends: readonly [boolean, boolean] }[] = [];
  try {
    const on = surfaceOf(t, curve, d);
    const runs = on.kind === "plane" ? [onPlane(curve.pieces, on.origin, on.normal, d)] : joinRuns(t.kernel.take({ op: "projectOnto", pieces: curve.pieces, onto: { body: on.body, faces: on.faces }, along: d }), 2 * t.slack);
    whole = runs.flatMap((r) => {
      const parts = turnParts(r, d);
      // A closed run begins anywhere: its first and last parts are one where it goes on from one into the other.
      if (parts.length > 1 && closes(r, 2 * t.slack)) {
        const [a, z] = [parts[0]!, parts.at(-1)!], v = pieceTangent(z.run.at(-1)!, 1), u = pieceTangent(a.run[0]!, 0);
        const sideways = (x: Vec3) => sub(x, scale(d, dot(x, d)));
        if (dot(sideways(v), sideways(u)) > 0) return [{ run: [...z.run, ...a.run], ends: [z.ends[0], a.ends[1]] as const }, ...parts.slice(1, -1)];
        return parts.map((p, i) => ({ run: p.run, ends: [i === 0 ? true : p.ends[0], i === parts.length - 1 ? true : p.ends[1]] as const }));
      }
      return parts;
    });
  } catch (e) {
    // A surface that can't be continued leaves the projection as it is at the face's edge, which the answer says.
    if (!(e instanceof RangeError) && !(e instanceof KernelFailure)) throw e;
    unlessStopped(e);
  }
  const holds = (w: Run, part: Run) => nearness(w, middleOf(part)) <= 10 * t.slack;
  const out: Run[] = [];
  let cut = false;
  const taken = new Set<unknown>();
  for (const part of kept) {
    const on = whole.find((w) => holds(w.run, part));
    if (on && hidden.some((h) => holds(on.run, h))) {
      out.push(part);
      cut = true;
    } else if (!on) out.push(part);
    else if (!taken.has(on)) {
      taken.add(on);
      out.push(on.run);
      if (!closes(on.run, 2 * t.slack)) cut ||= ![on.ends[0] || over(runStart(on.run)), on.ends[1] || over(runEnd(on.run))].every(Boolean);
    }
  }
  const runs = joinRuns(out, 2 * t.slack);
  if (!whole.length) cut = runs.some((r) => !closes(r, 2 * t.slack) && !(over(runStart(r)) && over(runEnd(r))));
  return { runs, cut };
}

/** The surface a face lies on, past its edges: a plane as itself, a round one whole, any other the face grown as far as the
 *  curve reaches. */
function surfaceOf(t: Target, curve: Extract<SpaceSource, { kind: "curve" }>, d: Vec3): { kind: "plane"; origin: Vec3; normal: Vec3 } | { kind: "faces"; body: Body; faces: number[] } {
  const s: RoundSurface | null = roundSurface(t.kernel.take({ op: "faceSurfaces", body: t.body })[t.face]);
  const all = (body: Body) => ({ kind: "faces" as const, body, faces: t.kernel.take({ op: "faceSurfaces", body }).map((_, i) => i) });
  const ends = places(curve.pieces, 8);
  /** From where to where along an axis the projection of the curve may meet a wall round it, `wide` at most. */
  const along = (origin: Vec3, axis: Vec3, wide: number): [number, number] => {
    // The line from a point of the curve leaves the axis's neighbourhood within `wide` of its nearest pass.
    const lean = Math.sqrt(Math.max(0, 1 - dot(d, axis) ** 2));
    if (lean < 1e-6) throw new RangeError("the projection runs along the face's axis");
    const at = ends.flatMap((p) => {
      const v = sub(p, origin), across = sub(d, scale(axis, dot(d, axis))), off = sub(v, scale(axis, dot(v, axis)));
      const pass = -dot(off, across) / (lean * lean), run = wide / lean;
      return [pass - run, pass + run].map((k) => dot(v, axis) + k * dot(d, axis));
    });
    return [Math.min(...at) - 1, Math.max(...at) + 1];
  };
  switch (s?.kind) {
    case "plane": return { kind: "plane", origin: s.origin, normal: s.normal };
    case "cylinder": {
      const [low, high] = along(s.origin, s.axis, s.radius);
      return all(t.kernel.take({ op: "extrudeSheet", chains: [[{ kind: "circle", center: [0, 0], r: s.radius, curveId: "round" }]], frame: planeFromNormal(s.origin, s.axis), extent: { type: "span", low, high } }).body);
    }
    case "sphere": return all(t.kernel.take({ op: "primitive", solid: { kind: "sphere", radius: s.radius }, frame: planeFromNormal(s.center, [0, 0, 1]) }).body);
    case "torus": return all(t.kernel.take({ op: "primitive", solid: { kind: "torus", major: s.major, minor: s.minor }, frame: planeFromNormal(s.center, s.axis) }).body);
    default: {
      const { body, face } = t.alone();
      const topology = t.kernel.take({ op: "topology", body });
      // Every edge the face uses once: a seam stands in its loop twice.
      const used = t.kernel.take({ op: "edgeTopology", body }).faces.flatMap((f) => f.loops.flat());
      const edges = topology.edges.filter((e) => used.filter((i) => i === e.index).length === 1).map((e) => e.midpoint);
      const inside = t.kernel.take({ op: "faceInside", body, face }) ?? ends[0]!;
      const grown = t.kernel.take({ op: "extend", source: { body, topology }, edges, mode: "natural", limit: { distance: diagonal(boxOf([...ends, inside])) + t.size }, options: { angle: 0, neighbours: true, solid: false } });
      return all(grown.body);
    }
  }
}

/** Pieces carried along `d` onto a plane: a line stays one, any other curve a (rational) Bézier curve, exactly. */
function onPlane(pieces: readonly SpacePiece[], origin: Vec3, normal: Vec3, d: Vec3): Run {
  const lean = dot(d, normal);
  if (Math.abs(lean) < 1e-9) throw new RangeError("the projection runs along the face");
  const put = (p: Vec3): Vec3 => add(p, d, dot(sub(origin, p), normal) / lean);
  return pieces.flatMap((p): SpacePiece[] => {
    if (p.kind === "line") return [{ ...p, from: put(p.from), to: put(p.to) }];
    if (p.kind === "bezier") return [{ ...p, points: p.points.map(put) }];
    const n = Math.max(1, Math.ceil((p.end - p.start) / 90 - 1e-9)), step = (((p.end - p.start) / n) * Math.PI) / 180, w = Math.cos(step / 2);
    const at = (a: number, r: number): Vec3 => add(add(p.center, p.x, r * Math.cos(a)), p.y, r * Math.sin(a));
    return Array.from({ length: n }, (_, i) => {
      const a = (p.start * Math.PI) / 180 + step * i;
      return { kind: "bezier", points: [at(a, p.radius), at(a + step / 2, p.radius / w), at(a + step, p.radius)].map(put), weights: [1, w, 1], curveId: p.curveId };
    });
  });
}

/** A curve dropped onto a face, each point to its foot: the line from it that meets the face squarely. */
function squarely(t: Target, curve: Extract<SpaceSource, { kind: "curve" }>): Landed | null {
  const pieces = curve.pieces, source = places(pieces, 24);
  const normalAt = (q: Vec3) => t.kernel.take({ op: "faceNearest", body: t.body, face: t.face, at: q })?.normal ?? null;
  /** How far beside the line through `q` along `n` a point of the curve lies. */
  const beside = (p: Vec3, q: Vec3, n: Vec3) => { const v = sub(p, q); return len3(sub(v, scale(n, dot(v, n)))); };
  const runs = joinRuns(t.kernel.take({ op: "projectOnto", pieces, onto: { body: t.body, faces: [t.face] } }), 2 * t.slack).filter((run) => {
    // Of several feet (a ball's two sides) the nearest one is meant.
    const q = middleOf(run), n = normalAt(q);
    if (!n) return true;
    const from = source.reduce((a, b) => (beside(b, q, n) < beside(a, q, n) ? b : a));
    const near = t.kernel.take({ op: "faceNearest", body: t.body, face: t.face, at: from });
    return !near || dist3(from, q) <= dist3(from, near.at) + 0.1 * t.size * Math.min(1, dist3(from, near.at) / t.size) + 10 * t.slack;
  });
  if (!runs.length) return null;
  const ends = [pieceStart(pieces[0]!), pieceEnd(pieces.at(-1)!)];
  for (const run of runs) {
    if (closes(run, 2 * t.slack)) continue;
    for (const q of [runStart(run), runEnd(run)]) {
      const n = normalAt(q);
      if (n && !ends.some((p) => beside(p, q, n) <= 20 * t.slack + 1e-4 * dist3(p, q))) throw new RangeError("the curve dropped along the face's normal runs off the face's edge; project it along a direction, or name a face it lies over");
    }
  }
  return { runs, cut: false };
}

/** What the sources of such a step give, one entry for each link it makes: a helix's and an intersection's one, a projection's
 *  for each curve and face in turn. A source that could not be read stands as its error, or null where nothing follows it. */
export function spaceCurves(kernel: Kernel, command: SpaceCurveCommand, p: Record<string, unknown>, sources: readonly (SpaceSource | Error | null)[], frame: Frame, recall: Recall): { geom: (SpaceRead | null)[]; notes: SpaceNotes } {
  const made = <T>(of: readonly (SpaceSource | Error | null | undefined)[], build: (s: readonly SpaceSource[]) => T): T | Error | null => {
    const bad = of.find((s) => s instanceof Error);
    if (bad) return bad as Error;
    if (of.some((s) => !s)) return null;
    const known = of as readonly SpaceSource[];
    return recall(known.flatMap((s) => (s.kind === "curve" ? [] : [s.body])), [command, { ...p, sketch: null }, known.map((s) => (s.kind === "curve" ? s : { ...s, body: null })), frame.normal], (): T | Error => {
      try {
        return build(known);
      } catch (e) {
        unlessStopped(e);
        if (e instanceof RangeError || e instanceof KernelFailure) return e;
        throw e;
      }
    });
  };
  if (command === "sketch.helix") {
    const r = made([sources[0]], ([s]) => helix(kernel, p, s!));
    return r && !(r instanceof Error) ? { geom: [r.geom], notes: { helix: r.helix } } : { geom: [r], notes: {} };
  }
  if (command === "sketch.intersection_curve") return { geom: [made([sources[0], sources[1]], ([a, b]) => crossing(kernel, a!, b!))], notes: {} };
  const count = (p["curves"] as readonly unknown[]).length, faces = sources.slice(count);
  const cut: number[] = [];
  const targets = new Map<SpaceSource, Target>();
  const geom = sources.slice(0, count).flatMap((c, i) => faces.map((f, k): SpaceRead | null => {
    const r = made([c, f], ([curve, face]) => {
      if (curve!.kind !== "curve" || face!.kind !== "face") throw new RangeError("a sketch's curves are laid onto faces");
      let t = targets.get(face!);
      if (!t) targets.set(face!, (t = targetOf(kernel, face!)));
      const how = p["direction"];
      if (how === "curve" && !curve!.drawn) throw new RangeError(`3D curve ${curve!.id} has no sketch plane to project along; use direction sketch or face_normal`);
      const way = unit3(how === "curve" ? curve!.drawn!.frame.normal : frame.normal);
      const landed = how === "face_normal" ? squarely(t, curve!) : alongWay(t, curve!, p["flip"] === true ? scale(way, -1) : way, p["past_edge"] === true);
      if (!landed) throw new MissesFace(how === "face_normal" ? `no curve on the face: ${curve!.what} drops onto the surface of ${face!.what} only outside the face` : `no curve on the face: ${curve!.what}, projected along ${how === "curve" ? "its sketch's" : "the sketch's"} normal, misses ${face!.what}`);
      return { geom: wiresOf(landed.runs), cut: landed.cut };
    });
    if (r === null || r instanceof Error) return r;
    if (r.cut) cut.push(i * faces.length + k);
    return r.geom;
  }));
  return { geom, notes: cut.length ? { cut } : {} };
}

/** What `build` gave for these bodies and this key before, or gives now. */
export type Recall = <T>(bodies: readonly Body[], key: unknown, build: () => T) => T;

function targetOf(kernel: Kernel, s: Extract<SpaceSource, { kind: "face" }>): Target {
  const body = placed(kernel, s), size = Math.max(diagonal(kernel.take({ op: "measure", body }).bbox), 1);
  let sheet: { body: Body; face: number } | null = null;
  const single = kernel.take({ op: "faceSurfaces", body }).length === 1;
  const alone = () => (sheet ??= single ? { body, face: s.face } : { body: kernel.take({ op: "unstitch", source: { body, topology: kernel.take({ op: "topology", body }) }, faces: [s.face] }).taken.body, face: 0 });
  return { kernel, body, face: s.face, alone, size, slack: Math.max(2e-5, size * 2e-6) };
}

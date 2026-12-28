// Dragging sketch geometry, ported in behaviour from solidcraft's crates/engine/src/cmd/sketch_drag.rs (drag_entity, plan,
// plan_group, step_count and its step guards) onto planegcs. The grabbed entity follows the cursor where it can: a point
// moves to it, a line slides by the cursor's move, a circle or arc grabbed on its edge takes the cursor's distance from its
// centre as its radius (or, where the constraints hold its radius, moves whole by the cursor's move), and `with` slides the rest of a selection along as one. The rest of the sketch moves as little as it
// can and stays on the solution it started on.
//
// Upstream holds the dragged geometry exactly and, where that cannot be solved, halves the way and corrects toward the
// cursor in a second pass. planegcs has FreeCAD's drag built in instead: `temporary` targets solved as a least-squares
// subsystem under the constraints (SolveOptions.toward), so a step the constraints cannot follow exactly lands as near as
// they allow. What upstream's steps are for stays: a long move is walked in short steps, each solved from the last
// (continuation keeps the elbow of a two-link arm on its side), and a step that shrinks a line or circle to a point, sweeps
// an arc through its own start, or flings geometry far away is undone and the drag ends before it. A line grabbed alone
// keeps the spot it was grabbed at under the cursor (upstream LineGrab): where the walk's slide of both ends leaves that
// spot short of the cursor (an end held by the constraints), a cursor correction moves the spot on toward it, so a line
// pinned at one end turns until the grabbed spot is under the cursor (upstream move_line_towards).
//
// A drag is one step from the sketch as it stands to the cursor: the walk is the straight way there, not the path the
// pointer took (upstream's live frames each continue from the last one; NuoCAD previews every frame from the committed
// sketch, design.md "Widget drags"). So continuation keeps the branch along that straight way only, and a move longer
// than MAX_STEPS quarter-lengths (16 times the smallest moved length or radius) takes longer steps than that.

import type { Vec2 } from "../kernel/types.js";
import { addConstraint, along, arcAnglesAt, centerOf, coincidentGroups, constraintRefs, curveById, curvePoints, dist, lineEnds, MODEL_RANGE_MM, ORIGIN, pointById, radiusInRange, radiusOf, ellipseSize, resolvePoint, sub, type SketchCurve, type SketchModel } from "./model.js";
import type { Solve, SolveOptions } from "./solver.js";
import { restoreSolveState, saveSolveState, type SolveState } from "./offset.js";

/** Longest step, as a fraction of the smallest length or radius of the dragged geometry (upstream STEP_FRACTION). */
const STEP_FRACTION = 0.25;
/** Shortest step (mm), so a tiny feature cannot make a drag crawl (upstream MIN_STEP). */
const MIN_STEP = 1e-3;
/** Most steps one drag is split into (upstream MAX_STEPS). */
const MAX_STEPS = 64;
/** Halvings of the way to a step that could not be taken, to stop as close before it as that finds. */
const HALVINGS = 8;
/** An arc whose sweep gets this close (radians) to 0 or a full turn has run into its start (upstream SWEEP_EPS). */
const SWEEP_EPS = 1e-6;
/** A line or circle longer or wider than SHRINK_FROM before a step and under SHRINK_TO after it was shrunk to a point. */
const SHRINK_FROM = 1e-3;
const SHRINK_TO = 1e-4;
/** A step that moves some point further than this many times the sketch's size and the drag's way has thrown the
 *  geometry to a far solution (upstream FLUNG). */
const FLUNG = 1000;
/** Most cursor-correction rounds after the walk (each one solve), and the largest gain on a round's request. */
const MAX_CORRECTIONS = 64;
const MAX_GAIN = 16;

export interface DragTarget {
  /** A point (an id, or `<curve>.start|end|center`) or a curve id. */
  readonly entity: string;
  /** Where a curve was grabbed (a line's material point; a circle's edge); a line's midpoint or a round curve's centre
   *  when absent. Ignored for a point, which moves from where it is. */
  readonly from?: Vec2;
  readonly to: Vec2;
  /** The rest of a selection, moved with the entity by the cursor's move as one; circles and ellipses keep their radii. */
  readonly with?: readonly string[];
  /** A circle or arc grabbed on its edge whose radius the constraints hold moves whole (upstream held_radius, #37854). A
   *  drag recorded before asked for the radius then, and is replayed so (replay.ts, `decided.whole`). */
  readonly whole?: boolean;
}

export interface Dragged {
  /** The part of the way from where it was grabbed to the cursor the grab followed (0..1, upstream `reached`): a point
   *  or line grab's progress along that way, a round curve's radius's progress toward the cursor's distance. */
  readonly reached: number;
  /** Where the grab ended up (upstream `at`). */
  readonly at: Vec2;
  /** Set when the drag moved nothing, saying why: a drag to where the grab starts, or geometry its constraints hold.
   *  sketch.drag refuses such a drag when it lands; replay keeps one an earlier amend made still, as a step that
   *  changes nothing (upstream records it with reached 0). */
  readonly still?: string;
  /** The constraint of the snap the drag let go on (sketch.drag `constraint`, upstream drag_end's): what it added, or why
   *  it was not kept. */
  readonly snap?: DragSnap;
}

/** What the snap's constraint command added on release: its main constraint and every constraint it added (a Fix of
 *  several points adds one each); `{}` when it added nothing (the point was already held there); or why it was not kept. */
export type DragSnap =
  | { readonly constraint?: string; readonly constraints?: readonly string[]; readonly error?: never }
  | { readonly error: string; readonly constraint?: never; readonly constraints?: never };

/** What a drag moves from where it is (t = 0) to where the cursor puts it (t = 1) (upstream Path). */
type Path =
  /** Points slide by `d`; `radii` are held where they are (a selection's circles). */
  | { readonly kind: "slide"; readonly pts: readonly (readonly [string, Vec2])[]; readonly d: Vec2; readonly radii: readonly (readonly [string, number])[] }
  /** A circle's radius follows the cursor about its held centre. */
  | { readonly kind: "radius"; readonly circle: string; readonly center: readonly [string, Vec2]; readonly from: number; readonly to: number }
  /** An arc's ends move along their rays from the held centre to the cursor's radius. */
  | { readonly kind: "arc"; readonly center: readonly [string, Vec2]; readonly ends: readonly (readonly [string, Vec2])[]; readonly from: number; readonly to: number };

/** The grab whose progress `reached` and `at` report, each starting where the grab is before the drag. */
type Grab =
  /** Follows a point's move: a point itself, or a round curve's centre when a selection slides it. */
  | { readonly kind: "point"; readonly point: string; readonly was: Vec2; readonly from: Vec2 }
  /** The grabbed spot in the line's own frame (upstream LineGrab): `s` along it from its start, `v` across it. */
  | { readonly kind: "line"; readonly line: string; readonly s: number; readonly v: number }
  /** A circle or arc grabbed on its edge in direction `u` from its centre, its radius on its way from `r0` to `r1`. */
  | { readonly kind: "round"; readonly curve: string; readonly center: string; readonly u: Vec2; readonly r0: number; readonly r1: number };

/**
 * Drags `t.entity` in place in `m` (upstream drag_entity): the walk from where it is to where the cursor puts it, in steps
 * each solved from the last with the moved geometry as temporary targets. A step that fails or trips a guard is
 * approached by halving, and the drag ends at the last step that held; a step whose solve throws counts as one that
 * failed. A sketch whose constraints do not solve at all takes the move unsolved, as upstream leaves a step placed for
 * the edit's ordinary solve to judge. Throws RangeError for an entity the sketch does not have. A drag that moves
 * nothing (to where the grab starts, or geometry its constraints hold) says why in `still`. `redundant`: what the last
 * solve of `m` named redundant, when the caller knows it (replay does); none named spares the drag the solve that would
 * look for them, which every drag preview and replayed drag would otherwise pay.
 */
export function dragEntity(m: SketchModel, t: DragTarget, solveAll: Solve, redundant?: readonly string[]): Dragged {
  const solve = withoutRedundant(m, solveAll, redundant);
  const held = t.whole && !t.with?.length ? heldRadius(m, t.entity, solveAll) : null;
  const { path, grab, start } = held ? wholePlan(m, t, held) : plan(m, t);
  const length = pathLength(path);
  // A drag to where the grab starts asks for no move: said as such, not as geometry its constraints hold. A circle or
  // arc grabbed on its edge and dragged onto its centre keeps its radius (upstream), so it asks for none either.
  if (!(length > 0)) {
    const onCentre = path.kind !== "slide" && dist(path.center[1], t.to) <= 1e-9;
    return { ...progress(m, grab, start, t.to), still: onCentre ? `nothing to drag: a cursor on the centre of ${t.entity} leaves its radius as it is` : `nothing to drag: \`to\` is where the grab of ${t.entity} starts` };
  }
  // The geometry the drag asks for must lie in the modelling range, as drawn geometry must (sketch/model.ts).
  if (!inRange(targets(path, 1))) throw new RangeError(`the drag would put ${t.entity} outside the modelling range (coordinates within ±${MODEL_RANGE_MM} mm, radii up to ${MODEL_RANGE_MM} mm)`);
  const n = stepCount(m, path, length);
  const found = Geometry.take(m);
  const reach = FLUNG * Math.max(extent(m) + length, 1);
  /** The geometry after the last step that held. */
  let last = found;
  // A point dragged alone that ends tangent lines: each step first tries with their far ends held too, and only when
  // that cannot be solved lets them move (upstream keep_line_ends, #4925). Unheld, the solver spread the change over
  // every free point, so a line's far end moved where the curve it is tangent to could have taken it.
  const far = t.with?.length ? null : tangentLineEnds(m, held?.center ?? t.entity);
  // An arc that moves whole takes its free ends along where the constraints let them; else only its centre leads.
  const keep = far ?? (held?.ends.length ? [] : null);
  const alone: Path = held && path.kind === "slide" ? { ...path, pts: path.pts.slice(0, 1) } : path;
  const spot = grab.kind === "line" && !t.with?.length ? grabbedAt(grab) : undefined;
  /** Whether the sketch follows the path to `s` (with `hold` held); a step that does not is undone. Held, the step
   *  must also meet its targets: the drag's targets are soft (`toward`), so a solve can be ok with the dragged point
   *  short of them, where upstream, which places the path exactly, fails the held solve and retries unheld. */
  const tryStep = (s: number, hold?: readonly string[]): boolean => {
    const along = hold ? path : alone;
    if (solvedToward(m, along, s, solve, hold, spot) && (!hold || metTargets(m, along, s))) {
      const now = Geometry.take(m);
      if (!now.shrankSince(last) && !now.wrappedSince(last) && !now.flungSince(last, reach) && !now.squashedSince(found)) {
        last = now;
        return true;
      }
    }
    last.restore(m);
    return false;
  };
  const step = (s: number): boolean => (keep !== null && tryStep(s, keep)) || tryStep(s);
  let done = 0;
  for (let i = 1; i <= n; i++) {
    const s = i / n;
    if (step(s)) {
      done = s;
      continue;
    }
    let hi = s;
    for (let h = 0; h < HALVINGS; h++) {
      const mid = (done + hi) / 2;
      if (step(mid)) done = mid;
      else hi = mid;
    }
    break;
  }
  // A line grabbed alone: the spot it was grabbed at goes on toward the cursor where the slide left it short.
  if (grab.kind === "line" && !t.with?.length) last = towardCursor(m, grab, t.to, solve, last, found, reach);
  // Nothing held, not even a short way: when the sketch does not solve as it is, the move is placed unsolved.
  if (done === 0 && Geometry.take(m).sameAs(found) && solve(structuredClone(m)).status !== "ok") place(m, path, 1);
  // Geometry the constraints carried along may land outside the range even when the targets do not: undone, and refused.
  // Only what the drag moved is judged: geometry already outside (constraints can put it there) does not block a drag.
  if (!Geometry.take(m).movedInRange(found)) {
    found.restore(m);
    throw new RangeError(`the drag would carry ${t.entity}'s sketch outside the modelling range (±${MODEL_RANGE_MM} mm)`);
  }
  const dragged = progress(m, grab, start, t.to);
  if (!Geometry.take(m).sameAs(found)) return dragged;
  // Projected geometry follows its source, not the sketch's constraints: say what frees it, as Move, Trim and Fillet do
  // (sketchops.ts applySketchEdit).
  const linked = [t.entity, ...(t.with ?? [])].find((id) => isLinked(m, id));
  return { ...dragged, still: linked !== undefined ? `\`${linked}\` is projected from the model — use Break Link on it, then drag it again` : `${t.entity} cannot move: its constraints hold it where it is` };
}

/** Whether `id` names projected (linked) geometry: a curve or a point with a link (sketch/link.ts). */
function isLinked(m: SketchModel, id: string): boolean {
  const c = m.curves.find((x) => x.id === id);
  if (c) return c.link !== undefined;
  const p = resolvePoint(m, id);
  return p !== null && m.points.find((q) => q.id === p)?.link !== undefined;
}

/**
 * Upstream move_line_towards: moves the spot a line was grabbed at (its frame `s`, `v`) toward `to` through what the
 * constraints let move, after the walk slid both ends. Each round splits the spot's remaining way between the line's ends
 * by the spot's weights (the least-norm split: the spot is (1 - s - iv)·a + (s + iv)·b in complex terms), capped at a
 * quarter of the line's length, and solves toward those ends; the share the constraints let through raises the next
 * round's request (an end held still lets half of it through for a grab at the middle), up to MAX_GAIN. A round that
 * trips a step guard is undone, and the correction stops when a round brings the spot no nearer. Returns the geometry
 * it ends with.
 */
function towardCursor(m: SketchModel, grab: Extract<Grab, { kind: "line" }>, to: Vec2, solve: Solve, last: Geometry, found: Geometry, reach: number): Geometry {
  const line = curveById(m, grab.line) as SketchCurve & { type: "line" };
  const spot = (): Vec2 => {
    const [a, b] = lineEnds(m, line), d = sub(b, a);
    return [a[0] + d[0] * grab.s - d[1] * grab.v, a[1] + d[1] * grab.s + d[0] * grab.v];
  };
  // The spot's weights on each end, as complex numbers: wa = (1 - s) - iv, wb = s + iv.
  const wa: Vec2 = [1 - grab.s, -grab.v], wb: Vec2 = [grab.s, grab.v];
  const norm = wa[0] ** 2 + wa[1] ** 2 + wb[0] ** 2 + wb[1] ** 2;
  /** conj(w)·r / norm: the end's share of the spot's move `r`. */
  const share = (w: Vec2, r: Vec2): Vec2 => [(w[0] * r[0] + w[1] * r[1]) / norm, (w[0] * r[1] - w[1] * r[0]) / norm];
  let gain = 1;
  for (let i = 0; i < MAX_CORRECTIONS; i++) {
    const at = spot(), r = sub(to, at), miss = Math.hypot(r[0], r[1]);
    if (miss < 1e-7) break;
    const [a, b] = lineEnds(m, line);
    const cap = Math.max(STEP_FRACTION * dist(a, b), MIN_STEP);
    const scale = Math.min(gain, cap / miss);
    const want: Vec2 = [r[0] * scale, r[1] * scale];
    const da = share(wa, want), db = share(wb, want);
    let held = false;
    try {
      held = solve(m, { toward: { points: [[line.start, [a[0] + da[0], a[1] + da[1]]], [line.end, [b[0] + db[0], b[1] + db[1]]]], grabbed: grabbedAt(grab) } }).status === "ok";
    } catch {
      held = false;
    }
    const now = Geometry.take(m);
    if (!held || now.shrankSince(last) || now.wrappedSince(last) || now.flungSince(last, reach) || now.squashedSince(found)) {
      last.restore(m);
      break;
    }
    const moved = sub(spot(), at);
    const asked = want[0] ** 2 + want[1] ** 2;
    const got = asked > 0 ? (moved[0] * want[0] + moved[1] * want[1]) / asked : 0;
    // No nearer (by a nanometre): the constraints hold the spot here, or it is as near as they let it get.
    if (!(dist(spot(), to) < miss - 1e-9)) {
      last.restore(m);
      break;
    }
    last = now;
    // Asked for the whole remaining way: let the next round ask for what this one did not get through.
    if (scale >= gain && got > 1e-3) gain = Math.min(MAX_GAIN, Math.max(1, gain / got));
  }
  return last;
}

/** Whether the sketch solves with the path's geometry at `s` as temporary targets. A solve that throws (a solver
 *  abort) is a step that did not hold; the caller's solve has already seen the abort, so the step is not cached. */
function solvedToward(m: SketchModel, path: Path, s: number, solve: Solve, hold?: readonly string[], grabbed?: Grabbed): boolean {
  try {
    return solve(m, { toward: { ...targets(path, s), ...(grabbed ? { grabbed } : {}) }, ...(hold ? { hold } : {}) }).status === "ok";
  } catch {
    return false;
  }
}

/**
 * The drag's solve: the sketch without the constraints the solver reports as redundant (implied by the others), for a
 * sketch that has them. Redundant constraints (a linkage of parallelograms held parallel and equal on both pairs of
 * sides) are dependent only at an exact solution; under the drag's targets planegcs's rank analysis takes them for
 * independent rows and leaves the drag no freedom, so the linkage did not move (upstream #4585, which loosened its own
 * solver's null-space tolerance; planegcs exposes none). The others imply them, so the geometry still meets them; the
 * points and driven values a solve writes are the sketch's own objects. planegcs names a set whose removal leaves the
 * rest independent (one of two duplicate constraints, not both), so the others still imply every one dropped. A sketch
 * whose last solve named none has none: it was solved at an exact solution, where they are dependent and get named.
 */
function withoutRedundant(m: SketchModel, solve: Solve, known?: readonly string[]): Solve {
  if (known && !known.length) return solve;
  // planegcs names a few of them at a time: they go in rounds until it names none (each round one solve of a copy).
  const redundant = new Set<string>(known?.filter((id) => m.constraints.some((c) => c.id === id)));
  const lite = () => m.constraints.filter((c) => !redundant.has(c.id));
  for (let round = 0; round < m.constraints.length; round++) {
    let named: readonly string[] = [];
    try {
      const r = solve(structuredClone({ ...m, constraints: lite() }));
      named = r.status === "ok" ? r.redundant.filter((id) => !redundant.has(id)) : [];
    } catch {
      named = [];
    }
    if (!named.length) break;
    named.forEach((id) => redundant.add(id));
  }
  if (!redundant.size) return solve;
  const constraints = lite();
  return (sk, o) => (sk === m ? solve({ ...m, constraints }, o) : solve(sk, o));
}

/** The centre and the free ends of the circle or arc `entity` whose radius cannot change while its centre stays: a radius
 *  or diameter dimension on it, an Equal to a dimensioned circle, or anything else the constraints determine it by. Null
 *  for a free radius (the edge drag sets it), a centre that cannot move, and other entities (upstream held_radius). */
function heldRadius(m: SketchModel, entity: string, solve: Solve): { center: string; ends: string[] } | null {
  if (resolvePoint(m, entity)) return null;
  const c = m.curves.find((x) => x.id === entity);
  if (!c || (c.type !== "circle" && c.type !== "arc") || c.link !== undefined) return null;
  const driving = m.constraints.filter((k) => !k.driven);
  const locked = (q: string) => {
    const p = q === ORIGIN ? null : pointById(m, q);
    return p === null || p.fixed === true || p.link !== undefined || driving.some((k) => k.kind.kind === "fix" && k.kind.point === q);
  };
  if (locked(c.center)) return null;
  const ends = c.type === "arc" ? [c.start, c.end] : [];
  const dimensioned = driving.some((k) => (k.kind.kind === "radius" || k.kind.kind === "diameter") && k.kind.curve === c.id);
  // Without a dimension the freedoms are counted only when something can hold the radius at all.
  const bound = () =>
    ends.some(locked) ||
    driving.some((k) => {
      const r = constraintRefs(k.kind);
      return r.curves.includes(c.id) || r.points.some((q) => ends.includes(q));
    });
  if (!dimensioned && !(bound() && radiusDetermined(m, c.id, c.center, solve))) return null;
  return { center: c.center, ends: ends.filter((q) => !locked(q)) };
}

/** Whether the constraints determine the radius of `curve` with its centre held: a radius dimension added to them then
 *  takes no degree of freedom away (upstream radius_determined). */
function radiusDetermined(m: SketchModel, curve: string, center: string, solve: Solve): boolean {
  const probe = structuredClone(m);
  try {
    const before = solve(probe, { hold: [center] });
    if (before.status !== "ok") return false;
    addConstraint(probe, { kind: "radius", curve, value: radiusOf(probe, curveById(probe, curve)) });
    const after = solve(probe, { hold: [center] });
    return after.status === "ok" && after.dof === before.dof;
  } catch {
    return false;
  }
}

/** The drag of a circle or arc by its centre, by the cursor's move, so the grabbed spot stays under the cursor; an arc's
 *  free ends go along. */
function wholePlan(m: SketchModel, t: DragTarget, held: { center: string; ends: readonly string[] }): { path: Path; grab: Grab; start: Vec2 } {
  const pos = (q: string): Vec2 => pointById(m, q).pos;
  const start = t.from ?? pos(held.center);
  const pts = [held.center, ...held.ends].map((q) => [q, pos(q)] as const);
  return { path: { kind: "slide", pts, d: sub(t.to, start), radii: [] }, grab: { kind: "point", point: held.center, was: pos(held.center), from: start }, start };
}

/** The far ends of the lines tangent to a curve that the point `entity` ends (not fixed ones), or null when it is no
 *  point or ends none (upstream keep_line_ends). */
function tangentLineEnds(m: SketchModel, entity: string): string[] | null {
  const q = resolvePoint(m, entity);
  if (!q) return null;
  const tangent = (line: string) => m.constraints.some((k) => k.kind.kind === "tangent" && (k.kind.a === line || k.kind.b === line));
  const far = m.curves.flatMap((c) => {
    if (c.type !== "line" || !tangent(c.id)) return [];
    const other = c.start === q ? c.end : c.end === q ? c.start : null;
    return other && other !== q && !pointById(m, other).fixed ? [other] : [];
  });
  return far.length ? [...new Set(far)] : null;
}

/** The path the drag takes, the grab it reports, and where the grab starts (upstream plan / plan_group): a point where
 *  it is, a curve where it was grabbed (when not given, a line's midpoint or a round curve's centre). */
function plan(m: SketchModel, t: DragTarget): { path: Path; grab: Grab; start: Vec2 } {
  const pos = (id: string): Vec2 => pointById(m, id).pos;
  /** The point an id resolves to, or the curve it names. */
  const entity = (id: string): string | SketchCurve => {
    const e = resolvePoint(m, id) ?? m.curves.find((c) => c.id === id);
    if (!e) throw new RangeError(`unknown sketch entity ${id}`);
    return e;
  };
  const e = entity(t.entity);
  const start = typeof e === "string" ? pos(e) : (t.from ?? (e.type === "line" ? midpoint(...lineEnds(m, e)) : e.type === "spline" ? pos(e.points[0]!) : e.type === "ellipse" ? pos(e.center) : centerOf(m, e)));
  // A selection, a point and a line slide by the cursor's move from where the grab starts.
  const d = sub(t.to, start);
  const follow = (q: string): Grab => ({ kind: "point", point: q, was: pos(q), from: start });
  if (t.with?.length) {
    const pts = new Set<string>();
    // By circle id: a selection that names a circle twice (or the grabbed circle again) holds its radius once.
    const radii = new Map<string, number>();
    for (const x of [e, ...t.with.map(entity)]) {
      if (typeof x === "string") {
        pts.add(x);
        continue;
      }
      for (const q of curvePoints(x)) pts.add(q);
      if (x.type === "circle") radii.set(x.id, x.r);
    }
    for (const [id, r] of ellipseRadii(m, pts)) radii.set(id, r);
    const grab = typeof e === "string" ? follow(e) : e.type === "line" ? lineGrab(m, e, start) : e.type === "spline" ? follow(e.points[0]!) : follow(e.center);
    return { path: { kind: "slide", pts: [...pts].map((q) => [q, pos(q)] as const), d, radii: [...radii] }, grab, start };
  }
  if (typeof e === "string" || e.type === "line" || e.type === "spline" || e.type === "ellipse") {
    // A spline or an ellipse slides whole, every one of its points by the cursor's move (an ellipse keeps its size).
    const pts = typeof e === "string" ? [e] : curvePoints(e);
    const grab = typeof e === "string" ? follow(e) : e.type === "spline" ? follow(e.points[0]!) : e.type === "ellipse" ? follow(e.center) : lineGrab(m, e, start);
    return { path: { kind: "slide", pts: pts.map((q) => [q, pos(q)] as const), d, radii: ellipseRadii(m, new Set(pts)) }, grab, start };
  }
  // A cursor on the centre leaves the radius as it is.
  const o = pos(e.center), r = radiusOf(m, e);
  const r1 = dist(o, t.to) > 1e-9 ? dist(o, t.to) : r;
  const grab: Grab = { kind: "round", curve: e.id, center: e.center, u: unit(sub(start, o)) ?? unit(sub(t.to, o)) ?? [1, 0], r0: r, r1 };
  if (e.type === "circle") return { path: { kind: "radius", circle: e.id, center: [e.center, o], from: r, to: r1 }, grab, start };
  const ends = [e.start, e.end].flatMap((q) => {
    const u = unit(sub(pos(q), o));
    return u ? [[q, u] as const] : [];
  });
  return { path: { kind: "arc", center: [e.center, o], ends, from: r, to: r1 }, grab, start };
}

/** The radius across of each ellipse whose centre or major end is among the moved points `pts` (or coincident with one),
 *  held where it is: planegcs solves it as a free radius or from a focus (planegcs-ellipse.ts), so a drag that moves the
 *  ellipse's axis would reshape it otherwise. A circle's radius needs no hold: moving its centre leaves it. */
function ellipseRadii(m: SketchModel, pts: ReadonlySet<string>): [string, number][] {
  const groups = coincidentGroups(m), root = (p: string) => groups.get(p) ?? p;
  const moved = new Set([...pts].map(root));
  return m.curves.flatMap((c) => (c.type === "ellipse" && (moved.has(root(c.center)) || moved.has(root(c.major))) ? [[c.id, c.r] as [string, number]] : []));
}

/** The spot `at` grabbed on line `l`, in the line's own frame (upstream LineGrab::new); a line with no length has no
 *  frame, so its start is followed instead. */
function lineGrab(m: SketchModel, l: SketchCurve & { type: "line" }, at: Vec2): Grab {
  const [a, b] = lineEnds(m, l), d = sub(b, a), q = sub(at, a), len2 = d[0] * d[0] + d[1] * d[1];
  if (!(len2 > 1e-18)) return { kind: "point", point: l.start, was: a, from: at };
  return { kind: "line", line: l.id, s: (q[0] * d[0] + q[1] * d[1]) / len2, v: (d[0] * q[1] - d[1] * q[0]) / len2 };
}

type Grabbed = NonNullable<NonNullable<SolveOptions["toward"]>["grabbed"]>;

/** The spot a line was grabbed at, as a solve is told it. */
const grabbedAt = ({ line, s, v }: Extract<Grab, { kind: "line" }>): Grabbed => ({ line, spot: [s, v] });

/** The temporary targets of the path at `s` (SolveOptions.toward). */
function targets(path: Path, s: number): NonNullable<SolveOptions["toward"]> {
  switch (path.kind) {
    case "slide": return { points: path.pts.map(([q, p]) => [q, [p[0] + path.d[0] * s, p[1] + path.d[1] * s]] as const), radii: path.radii };
    case "radius": return { points: [path.center], radii: [[path.circle, lerp(path.from, path.to, s)]] };
    case "arc": {
      const r = lerp(path.from, path.to, s), o = path.center[1];
      return { points: [path.center, ...path.ends.map(([q, u]) => [q, [o[0] + u[0] * r, o[1] + u[1] * r]] as const)] };
    }
  }
}

/** Whether the moved geometry is where the path puts it at `s`, within the solver's precision. */
function metTargets(m: SketchModel, path: Path, s: number): boolean {
  const { points = [], radii = [] } = targets(path, s);
  const near = (a: number, b: number) => Math.abs(a - b) <= TARGET_TOL * Math.max(1, Math.abs(b));
  return points.every(([q, p]) => {
    const at = pointById(m, q).pos;
    return near(at[0], p[0]) && near(at[1], p[1]);
  }) && radii.every(([id, r]) => near(radiusOf(m, curveById(m, id)), r));
}

/** How near a held step's geometry must come to its targets (relative above 1 mm, else in mm). */
const TARGET_TOL = 1e-7;

/** Puts the moved geometry where it is at `s` along the path, unsolved. */
function place(m: SketchModel, path: Path, s: number): void {
  const { points = [], radii = [] } = targets(path, s);
  for (const [q, p] of points) {
    const pt = pointById(m, q);
    if (!pt.fixed) pt.pos = [p[0], p[1]];
  }
  for (const [id, r] of radii) {
    const c = curveById(m, id);
    // A linked circle keeps its source's radius, as a fixed point keeps its place.
    if (c.type === "circle" && c.link === undefined) c.r = r;
  }
}

function pathLength(path: Path): number {
  return path.kind === "slide" ? Math.hypot(path.d[0], path.d[1]) : Math.abs(path.to - path.from);
}

/** Steps of at most STEP_FRACTION of the smallest length or radius among the curves the drag moves (upstream
 *  step_count): at least one, at most MAX_STEPS. */
function stepCount(m: SketchModel, path: Path, length: number): number {
  const moved = new Set(targets(path, 0).points?.map(([q]) => q));
  let size = Infinity;
  for (const c of m.curves) {
    if (!curvePoints(c).some((q) => moved.has(q))) continue;
    // A spline's size is its shortest span between consecutive points.
    const s = c.type === "line" ? dist(...lineEnds(m, c)) : c.type === "spline" ? Math.min(...c.points.slice(1).map((q, i) => dist(pointById(m, q).pos, pointById(m, c.points[i]!).pos))) : c.type === "ellipse" ? ellipseSize(m, c) : radiusOf(m, c);
    if (s > 1e-9) size = Math.min(size, s);
  }
  if (!Number.isFinite(size)) return 1;
  const n = Math.ceil(length / Math.max(STEP_FRACTION * size, MIN_STEP));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_STEPS) : 1;
}

/** How far the grab got toward the cursor, and where it is (upstream Dragged::at and reached). A point or line grab
 *  starts at `start` (a line's frame puts the grabbed spot there), so geometry that does not move reaches none of the
 *  way; a round grab's progress is its radius's, which is what its path drives. */
function progress(m: SketchModel, grab: Grab, start: Vec2, to: Vec2): Dragged {
  if (grab.kind === "round") {
    const o = pointById(m, grab.center).pos, r = radiusOf(m, curveById(m, grab.curve));
    const at: Vec2 = [o[0] + grab.u[0] * r, o[1] + grab.u[1] * r];
    const way = grab.r1 - grab.r0;
    return { reached: Math.abs(way) > 1e-9 ? Math.max(0, Math.min(1, (r - grab.r0) / way)) : 1, at };
  }
  let at: Vec2;
  if (grab.kind === "point") {
    const p = pointById(m, grab.point).pos;
    at = [grab.from[0] + p[0] - grab.was[0], grab.from[1] + p[1] - grab.was[1]];
  } else {
    const [a, b] = lineEnds(m, curveById(m, grab.line)), d = sub(b, a);
    at = [a[0] + d[0] * grab.s - d[1] * grab.v, a[1] + d[1] * grab.s + d[0] * grab.v];
  }
  // Upstream: at the cursor (to 1e-6 mm) is all the way, whatever rounding the projection leaves.
  return { reached: dist(at, to) < 1e-6 ? 1 : along(start, to, at, 1), at };
}

/** The point positions, line lengths, radii and arc sweeps after a step: kept to undo the next one, and compared by the
 *  guards that judge it (upstream Geometry). Measured once per step from one position map. */
class Geometry {
  private constructor(
    private readonly pos: ReadonlyMap<string, Vec2>,
    private readonly lengths: ReadonlyMap<string, number>,
    private readonly radii: ReadonlyMap<string, number>,
    private readonly sweeps: ReadonlyMap<string, number>,
    /** With a rounded convex outline's offset, whose refresh retires and revives corner arcs: the sketch to go back to. */
    private readonly topology: SolveState | null,
    /** The offsets' copies: their refresh rebuilds them from their sources and refuses a copy that collapses, and a
     *  rounded copy's corner arc retires (leaves the sketch) where it would shrink to a point. */
    private readonly copies: ReadonlySet<string>,
  ) {}

  static take(m: SketchModel): Geometry {
    const pos = new Map(m.points.map((p) => [p.id, p.pos]));
    const at = (id: string): Vec2 => pos.get(id)!;
    const lengths = new Map<string, number>(), radii = new Map<string, number>(), sweeps = new Map<string, number>();
    for (const c of m.curves) {
      if (c.type === "line") lengths.set(c.id, dist(at(c.start), at(c.end)));
      else if (c.type === "circle") radii.set(c.id, c.r);
      else if (c.type === "ellipse") {
        // Its radius across is undone with the step, and its major axis guarded as a line's length is.
        radii.set(c.id, c.r);
        lengths.set(`${c.id}#axis`, dist(at(c.center), at(c.major)));
      } else if (c.type === "arc") {
        radii.set(c.id, dist(at(c.center), at(c.start)));
        const [a0, a1] = arcAnglesAt(at(c.center), at(c.start), at(c.end));
        sweeps.set(c.id, a1 - a0);
      }
    }
    return new Geometry(pos, lengths, radii, sweeps, m.offsets?.some((o) => o.roles) ? saveSolveState(m) : null, new Set(m.offsets?.flatMap((o) => o.outputs)));
  }

  restore(m: SketchModel): void {
    if (this.topology) restoreSolveState(m, this.topology);
    for (const p of m.points) {
      const at = this.pos.get(p.id);
      if (at) p.pos = at;
    }
    for (const c of m.curves) {
      const r = this.radii.get(c.id);
      if ((c.type === "circle" || c.type === "ellipse") && r !== undefined) c.r = r;
    }
  }

  /** Did a line or circle shrink to a point since `before`? A line with no length has no direction left for the
   *  constraints on it (upstream #9062: a horizontal line pressed to 1e-5 mm let a point it could not reach sit on it).
   *  An offset's copy is left to its refresh, and a curve gone since (a retired corner arc) did not shrink. */
  shrankSince(before: Geometry): boolean {
    const shrank = (was: ReadonlyMap<string, number>, now: ReadonlyMap<string, number>): boolean => {
      for (const [id, w] of was) {
        const r = now.get(id);
        if (r !== undefined && !before.copies.has(id) && w > SHRINK_FROM && !(r >= SHRINK_TO)) return true;
      }
      return false;
    };
    return shrank(before.lengths, this.lengths) || shrank(before.radii, this.radii);
  }

  /** Did an arc's end run through its start since `before`: the sweep jumped through 0 or a full turn, or ran onto one? */
  wrappedSince(before: Geometry): boolean {
    for (const [id, was] of before.sweeps) {
      const now = this.sweeps.get(id);
      if (now === undefined) continue; // a retired corner arc
      if (Math.abs(now - was) > Math.PI || (nearFullOrNone(now) && !nearFullOrNone(was))) return true;
    }
    return false;
  }

  /** Was some point thrown further than `reach` (or to no number at all) since `before`? */
  flungSince(before: Geometry, reach: number): boolean {
    for (const [id, p] of this.pos) {
      const was = before.pos.get(id);
      if (was !== undefined && !(dist(was, p) <= reach)) return true;
    }
    return false;
  }

  /** Was a line pressed to under 1/1000 of the length it had when the drag found it (`found`)? */
  squashedSince(found: Geometry): boolean {
    for (const [id, was] of found.lengths) {
      const now = this.lengths.get(id);
      if (now !== undefined && was > SHRINK_FROM && !(now >= was * 1e-3)) return true;
    }
    return false;
  }

  /** Is every point and radius that moved since `before` within the modelling range (a radius one a sketch accepts)? */
  movedInRange(before: Geometry): boolean {
    for (const [id, p] of this.pos) {
      const was = before.pos.get(id);
      if (!(was && dist(was, p) <= 1e-9) && !coordInRange(p)) return false;
    }
    for (const [id, r] of this.radii) if (!(Math.abs(r - before.radii.get(id)!) <= 1e-9) && !radiusInRange(r)) return false;
    return true;
  }

  /** Is every point and radius where it was in `other` (to 1e-9 mm): did the drag move nothing? */
  sameAs(other: Geometry): boolean {
    for (const [id, p] of this.pos) {
      const was = other.pos.get(id);
      if (!was || !(dist(was, p) <= 1e-9)) return false;
    }
    for (const [id, r] of this.radii) if (!(Math.abs(r - other.radii.get(id)!) <= 1e-9)) return false;
    return true;
  }
}

/** Whether the targets put every point within the modelling range and give every radius one a sketch accepts. */
function inRange(t: NonNullable<SolveOptions["toward"]>): boolean {
  return (t.points ?? []).every(([, p]) => coordInRange(p)) && (t.radii ?? []).every(([, r]) => radiusInRange(r));
}

function coordInRange(p: Vec2): boolean {
  return Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= MODEL_RANGE_MM && Math.abs(p[1]) <= MODEL_RANGE_MM;
}

/** Whether an arc's sweep is about 0 or a full turn. */
function nearFullOrNone(sweep: number): boolean {
  return sweep < SWEEP_EPS || sweep > 2 * Math.PI - SWEEP_EPS;
}

/** The radius of the smallest circle about the sketch origin that holds every point (the sketch's size). */
function extent(m: SketchModel): number {
  return m.points.reduce((r, p) => Math.max(r, Math.hypot(p.pos[0], p.pos[1])), 0);
}

function midpoint(a: Vec2, b: Vec2): Vec2 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

function unit(v: Vec2): Vec2 | null {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-12 ? [v[0] / l, v[1] / l] : null;
}

function lerp(a: number, b: number, s: number): number {
  return a + (b - a) * s;
}

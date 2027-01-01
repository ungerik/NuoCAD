// Adapted from solidcraft crates/sketch/src/model.rs (add_spline_handles, renew_natural_handles, carry_spline_handles),
// crates/sketch/src/spline_points.rs (a reversed spline's handles) and crates/engine/src/cmd/sketch_create.rs
// (spline_handles, spline_reset_handles) at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see
// NOTICE and ATTRIBUTION.md).
//
// A fit spline's tangent handles: a point for each fit point, which says how the curve goes through it, and a construction
// line from the one to the other that constraints can hold. Made, they leave the curve as it is. Directions are set at the
// fit points named, and every solve takes a handle along with its fit point (NuoCAD's own: upstream only does in a drag).

import type { Vec2 } from "../kernel/types.js";
import { handleAt, handleDerivative, len, naturalHandles, SHORT_HANDLE } from "./curves.js";
import { addLine, addPoint, constraintRefs, idTaken, ORIGIN, pointById, type SketchLine, type SketchModel, type SketchSpline } from "./model.js";
import { cosSin } from "./pattern.js";
import { splinePieces, splinePositions } from "./spline.js";

/** A spline whose handles lie this near to the natural ones (and a share of their place) has nobody's direction in it. */
const NATURAL = 1e-6;
/** The strength a direction may have: 1 is the pace of the chord beside the fit point. */
export const MAX_STRENGTH = 100;
const DEG = Math.PI / 180;

const apart = (a: Vec2, b: Vec2): number => len(a[0] - b[0], a[1] - b[1]);
export const splineById = (m: SketchModel, id: string): SketchSpline => {
  const c = m.curves.find((x) => x.id === id);
  if (c?.type !== "spline") throw new RangeError(c ? `\`${id}\` is not a spline` : `no sketch curve ${id}`);
  return c;
};

/** The spline point `id` is a tangent handle of. */
export const splineOfHandle = (m: SketchModel, id: string): SketchSpline | undefined => m.curves.find((c): c is SketchSpline => c.type === "spline" && c.handles?.includes(id) === true);

/** The construction line from fit point `i` of `s` to its handle, where it is still there. */
export function guideOf(m: SketchModel, s: SketchSpline, i: number): SketchLine | undefined {
  const p = s.points[i]!, h = s.handles![i]!;
  return m.curves.find((c): c is SketchLine => c.type === "line" && c.construction && ((c.start === p && c.end === h) || (c.start === h && c.end === p)));
}

/** The lines that show the tangents of `s`. */
export const guidesOf = (m: SketchModel, s: SketchSpline): string[] => (s.handles ?? []).flatMap((_, i) => guideOf(m, s, i)?.id ?? []);

/** Why spline `s` can't have tangent handles, or null (upstream spline_handles_allowed). */
export function handlesRefused(m: SketchModel, s: SketchSpline): string | null {
  const id = `\`${s.id}\``;
  if (s.control) return `${id} runs over control points, not through fit points: move its points instead`;
  if (s.link !== undefined) return `${id} is projected from the model: break its link first`;
  if (s.points.every((p) => pointById(m, p).fixed)) return `${id} gets its shape from a formula or another curve, so it has no tangents to set`;
  if ((m.offsets ?? []).some((o) => o.outputs.includes(s.id))) return `${id} is an offset's copy and follows its source`;
  if ((m.patterns ?? []).some((x) => x.entities.includes(s.id) || x.instances.some((i) => i.curves.includes(s.id)))) return `${id} is part of a pattern`;
  return null;
}

const without = (s: SketchSpline): SketchSpline => { const { handles: _, ...rest } = s; return rest; };
const replace = (m: SketchModel, s: SketchSpline): void => { m.curves = m.curves.map((c) => (c.id === s.id ? s : c)); };

/** Gives `id` its tangent handles, where the curve has its own tangents, and the lines that show them; only what it lacks. */
export function addHandles(m: SketchModel, id: string): void {
  let s = splineById(m, id);
  if (!s.handles) {
    const refused = handlesRefused(m, s);
    if (refused) throw new RangeError(refused);
    const handles = naturalHandles(splinePositions(m, s), s.periodic).map((at, i) => { const name = `${id}.h${i + 1}`; return addPoint(m, at, idTaken(m, name) ? undefined : name).id; });
    replace(m, (s = { ...s, handles }));
  }
  s.handles!.forEach((h, i) => {
    if (guideOf(m, s, i)) return;
    const name = `${id}t${i + 1}`, p = s.points[i]!, last = !s.periodic && i === s.points.length - 1;
    addLine(m, last ? h : p, last ? p : h, true, idTaken(m, name) ? undefined : name);
  });
}

/** Takes the tangent handles of `id` away with their lines and what holds them: the curve is the natural one again. */
export function removeHandles(m: SketchModel, id: string): void {
  const s = splineById(m, id);
  if (!s.handles) throw new RangeError(`\`${id}\` has no tangent handles`);
  const guides = new Set(guidesOf(m, s));
  replace(m, without(s));
  m.curves = m.curves.filter((c) => !guides.has(c.id));
  // A handle another curve was drawn on stays as that curve's point.
  const used = new Set(m.curves.flatMap((c) => (c.type === "line" || c.type === "arc" ? [c.start, c.end, ...(c.type === "arc" ? [c.center] : [])] : c.type === "spline" ? c.points : c.type === "ellipse" ? [c.center, c.major] : [c.center])));
  const gone = new Set(s.handles.filter((h) => h !== ORIGIN && !used.has(h)));
  m.points = m.points.filter((p) => !gone.has(p.id));
  m.constraints = m.constraints.filter((k) => {
    const r = constraintRefs(k.kind);
    return !r.points.some((p) => gone.has(p)) && !r.curves.some((c) => guides.has(c));
  });
}

/** What is asked of the curve at a fit point: the direction it goes there in degrees from the sketch's x, and how strongly. */
export interface HandleSet { readonly point: string; readonly direction?: number; readonly strength?: number }

/** The fit point `point` is of `s`, counted from 0; a periodic one's last is its first. */
function fitIndex(s: SketchSpline, point: string): number {
  const i = s.points.indexOf(point);
  if (i < 0) throw new RangeError(`\`${point}\` is no fit point of \`${s.id}\`, which has ${[...new Set(s.points)].join(", ")}`);
  return i;
}

/** Puts the handles where `sets` want them, and answers where that is. A direction alone keeps the strength, and the other way
 *  round. */
export function setHandles(m: SketchModel, id: string, sets: readonly HandleSet[]): Map<string, Vec2> {
  const s = splineById(m, id), fit = splinePositions(m, s), put = new Map<string, Vec2>();
  for (const x of sets) {
    const i = fitIndex(s, x.point), h = s.handles![i]!;
    if (put.has(h)) throw new RangeError(`\`${x.point}\` is listed twice`);
    if (isLocked(m, h)) throw new RangeError(`the tangent handle \`${h}\` of \`${x.point}\` is fixed`);
    const now = handleDerivative(fit, s.periodic, i, pointById(m, h).pos), l = len(now[0], now[1]);
    const strength = x.strength ?? l;
    if (!(strength > 0) || (x.direction === undefined && !(l > 0))) throw new RangeError(`the curve has no direction at \`${x.point}\` yet: give both \`direction\` and \`strength\``);
    const [cos, sin] = x.direction !== undefined ? cosSin(x.direction * DEG) : [now[0] / l, now[1] / l];
    const at = handleAt(fit, s.periodic, i, [cos * strength, sin * strength]);
    if (apart(at, fit[i]!) <= SHORT_HANDLE) throw new RangeError(`a strength of ${strength} at \`${x.point}\` is too little to tell a direction by`);
    put.set(h, at);
  }
  for (const [h, at] of put) pointById(m, h).pos = at;
  return put;
}

/** The handles of a spline whose points were turned round: the same curve, run the other way. An inner handle points the
 *  other way then; an open spline's two lie on the curve's side of their ends either way. */
export function reverseHandles(m: SketchModel, s: SketchSpline): readonly string[] | undefined {
  if (!s.handles) return undefined;
  const n = s.handles.length, moved = s.handles.filter((_, i) => s.periodic || (i > 0 && i < n - 1));
  for (const h of moved) {
    if (isLocked(m, h)) throw new RangeError(`the tangent handle \`${h}\` is fixed, and would have to point the other way: free it first`);
    const p = pointById(m, s.points[s.handles.indexOf(h)]!).pos, q = pointById(m, h);
    q.pos = [2 * p[0] - q.pos[0], 2 * p[1] - q.pos[1]];
  }
  const back = [...s.handles].reverse();
  // A periodic spline starts on the same point whichever way it runs.
  return s.periodic ? [back[n - 1]!, ...back.slice(0, n - 1)] : back;
}

export function isLocked(m: SketchModel, id: string): boolean {
  const q = pointById(m, id);
  return q.fixed || q.link !== undefined || m.constraints.some((k) => k.kind.kind === "fix" && k.kind.point === id);
}

/** How the curve goes through one fit point. */
export interface FitTangent {
  readonly point: string;
  /** Degrees from the sketch's x, the way the curve runs; null where it has no direction. */
  readonly direction: number | null;
  /** The derivative's length per unit of chord: 1 is the pace of the chord. */
  readonly strength: number;
  /** Signed curvature in 1/mm where the curve comes in and where it leaves, positive to its left; null where there is no side. */
  readonly curvature: readonly [number | null, number | null];
  readonly handle?: string;
  readonly line?: string;
}

/** How the curve of fit spline `s` goes through each of its fit points, with handles or without; a periodic one's last is its
 *  first. */
export function fitTangents(m: SketchModel, s: SketchSpline): FitTangent[] {
  const pieces = splinePieces(m, s), n = s.periodic ? pieces.length : pieces.length + 1, fit = splinePositions(m, s);
  const bend = (c: readonly Vec2[], end: boolean): number | null => {
    const [a, b, d] = end ? [c[3]!, c[2]!, c[1]!] : [c[0]!, c[1]!, c[2]!], u: Vec2 = [b[0] - a[0], b[1] - a[1]], v: Vec2 = [d[0] - b[0], d[1] - b[1]], l = len(u[0], u[1]);
    return l > SHORT_HANDLE ? ((end ? -1 : 1) * (2 / 3) * (u[0] * v[1] - u[1] * v[0])) / l ** 3 : null;
  };
  return Array.from({ length: n }, (_, i): FitTangent => {
    const into = pieces[i - 1] ?? (s.periodic ? pieces[n - 1] : undefined), out = pieces[i];
    const [a, b] = out ? [out[0]!, out[1]!] : [into![2]!, into![3]!], chord = out ? apart(fit[i]!, fit[i + 1]!) : apart(fit[i - 1]!, fit[i]!);
    const l = apart(a, b), line = s.handles ? guideOf(m, s, i)?.id : undefined;
    return {
      point: s.points[i]!,
      direction: l > SHORT_HANDLE ? Math.atan2(b[1] - a[1], b[0] - a[0]) / DEG : null,
      strength: (3 * l) / Math.max(chord, 1e-9),
      curvature: [into ? bend(into, true) : null, out ? bend(out, false) : null],
      ...(s.handles ? { handle: s.handles[i]! } : {}),
      ...(line !== undefined ? { line } : {}),
    };
  });
}

/**
 * Takes the tangent handles along with their fit points: called before a solve, it gives what to do after it (null without
 * any handle). A spline nobody gave a direction stays the natural one through its points; in any other a handle keeps its
 * distance and direction from the fit point that moves. A handle that is fixed, or one of `own` that is moved itself, stays. What is given back tells whether a constraint may not hold any more where the handles
 * are now, and the sketch has to be solved once more.
 */
export function handleKeeper(m: SketchModel, own: ReadonlySet<string>): ((m: SketchModel) => boolean) | null {
  const splines = m.curves.filter((c): c is SketchSpline => c.type === "spline" && c.handles !== undefined);
  if (!splines.length) return null;
  const copies = new Set((m.offsets ?? []).flatMap((o) => o.outputs));
  const was = splines.filter((s) => !copies.has(s.id)).map((s) => {
    const fit = splinePositions(m, s).map((p): Vec2 => [p[0], p[1]]), at = s.handles!.map((h): Vec2 => [...pointById(m, h).pos] as Vec2);
    const named = new Set([s.id, ...s.handles!, ...guidesOf(m, s)]);
    const held = m.constraints.some((k) => { const r = constraintRefs(k.kind); return r.points.some((p) => named.has(p)) || r.curves.some((c) => named.has(c)); });
    return { id: s.id, fit, at, held, natural: !held && !s.handles!.some((h) => own.has(h) || isLocked(m, h)) && isNatural(fit, at, s.periodic) };
  });
  return (now) => {
    let again = false;
    for (const w of was) {
      const s = now.curves.find((c): c is SketchSpline => c.id === w.id && c.type === "spline");
      if (!s?.handles) continue;
      const fit = splinePositions(now, s);
      if (!fit.some((p, i) => p[0] !== w.fit[i]![0] || p[1] !== w.fit[i]![1])) continue;
      const natural = w.natural ? naturalOr(fit, s.periodic) : null;
      s.handles.forEach((h, i) => {
        if (own.has(h) || isLocked(now, h)) return;
        const moved = fit[i]![0] !== w.fit[i]![0] || fit[i]![1] !== w.fit[i]![1];
        if (!natural && !moved) return;
        const p = pointById(now, h);
        p.pos = natural ? natural[i]! : [w.at[i]![0] + fit[i]![0] - w.fit[i]![0], w.at[i]![1] + fit[i]![1] - w.fit[i]![1]];
      });
      again ||= w.held;
    }
    return again;
  };
}

const naturalOr = (fit: readonly Vec2[], periodic: boolean): Vec2[] | null => { try { return naturalHandles(fit, periodic); } catch { return null; } };

/** Whether handles at `at` leave the spline through `fit` as it is without them (upstream natural_handle_splines). */
export function isNatural(fit: readonly Vec2[], at: readonly Vec2[], periodic: boolean): boolean {
  // Measured by how large the curve is, not by how far from the sketch's origin it was drawn (upstream takes the latter).
  const n = naturalOr(fit, periodic), size = Math.max(...fit.map((p) => apart(p, fit[0]!)));
  return n !== null && n.length === at.length && n.every((h, i) => apart(h, at[i]!) <= NATURAL * (1 + size) + 1e-14 * len(h[0], h[1]));
}

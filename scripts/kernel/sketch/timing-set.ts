// The timing set of the sketch solver gate: the sketches whose solves are timed one by one beside PlaneGCS (KS0's sixth
// measurement; docs/kernel-gate-ks0.md lists them). Each is a sketch built here, the same every time, in the state a
// solve is given: solved, then one value edited, or its points moved off, or something dragged. The recorded sessions
// add the ten solves with the most unknowns (`RECORDED`).

import { addDrawing, planForSketch } from "../../../src/sketch/drawing.js";
import { addArc, addCircle, addConstraint, addEllipse, addLine, addPoint, addSpline, emptySketch, ORIGIN, pointById, type ConstraintKind, type SketchModel } from "../../../src/sketch/model.js";
import { applyOffset } from "../../../src/sketch/offset.js";
import { updatePattern } from "../../../src/sketch/pattern.js";
import type { SolveOptions } from "../../../src/sketch/solver.js";

export interface Timed {
  readonly name: string;
  /** What it is, as the report's table says it. */
  readonly what: string;
  readonly model: SketchModel;
  readonly options?: SolveOptions;
  /** Whether its constraints contradict each other, so both solvers are to fail it. */
  readonly fails?: true;
  /** Past PlaneGCS's size limits: only the Rust solver answers, and it stands outside the bar. */
  readonly beyond?: true;
}

const free = (m: SketchModel) => m.points.filter((p) => !p.fixed);
/** Gives dimension `id` the value `f` makes of the one it has. */
function edit(m: SketchModel, id: string, f: (v: number) => number): SketchModel {
  m.constraints = m.constraints.map((c) => (c.id === id && "value" in c.kind ? { ...c, kind: { ...c.kind, value: f(c.kind.value) } as ConstraintKind } : c));
  return m;
}
/** Moves every free point off its place by up to `by` mm, each its own way, the same every time. */
function shaken(m: SketchModel, by: number): SketchModel {
  let k = 0;
  const w = () => 2 * ((++k * 0.618033988749895) % 1) - 1;
  for (const p of free(m)) p.pos = [p.pos[0] + by * w(), p.pos[1] + by * w()];
  return m;
}

/** `n` lines up a staircase from the origin, each level or plumb with its length given: fully constrained, one group. */
function stairs(n: number): { m: SketchModel; dims: string[] } {
  const m = emptySketch(), dims: string[] = [];
  let at: [number, number] = [0, 0], from = ORIGIN;
  for (let i = 0; i < n; i++) {
    const l = 5 + (i % 7);
    at = i % 2 ? [at[0], at[1] + l] : [at[0] + l, at[1]];
    const to = addPoint(m, at).id, line = addLine(m, from, to).id;
    addConstraint(m, { kind: i % 2 ? "vertical" : "horizontal", curve: line });
    dims.push(addConstraint(m, { kind: "length", curve: line, value: l }).id);
    from = to;
  }
  return { m, dims };
}

/** `n` lines in a wave from the origin, each with its length, and with `angles` the angle at each corner too. */
function wave(n: number, angles: boolean): { m: SketchModel; lengths: string[]; corners: string[] } {
  const m = emptySketch(), lengths: string[] = [], corners: string[] = [];
  let at: [number, number] = [0, 0], from = ORIGIN, before: { id: string; a: number } | null = null;
  for (let i = 0; i < n; i++) {
    const a = 0.6 * Math.sin(i * 0.7) + (i % 2 ? 0.35 : -0.35), l = 6 + (i % 5);
    at = [at[0] + l * Math.cos(a), at[1] + l * Math.sin(a)];
    const to = addPoint(m, at).id, line = addLine(m, from, to).id;
    lengths.push(addConstraint(m, { kind: "length", curve: line, value: l }).id);
    if (angles) {
      if (!before) addConstraint(m, { kind: "line_angle", curve: line, value: a });
      else {
        const t = a - before.a;
        corners.push(addConstraint(m, t > 0 ? { kind: "angle", a: before.id, b: line, value: t } : { kind: "angle", a: line, b: before.id, value: -t }).id);
      }
    }
    before = { id: line, a };
    from = to;
  }
  return { m, lengths, corners };
}

/** A rectangle with its sides level and plumb and its width and height given; with `more`, held several times over. */
function rectangle(m: SketchModel, x: number, y: number, w: number, h: number, more = false): { lines: string[]; width: string; corner: string; points: string[] } {
  const p = ([[x, y], [x + w, y], [x + w, y + h], [x, y + h]] as const).map((q) => addPoint(m, q).id);
  const l = [0, 1, 2, 3].map((i) => addLine(m, p[i]!, p[(i + 1) % 4]!).id);
  for (const i of [0, 2]) addConstraint(m, { kind: "horizontal", curve: l[i]! });
  for (const i of [1, 3]) addConstraint(m, { kind: "vertical", curve: l[i]! });
  const width = addConstraint(m, { kind: "length", curve: l[0]!, value: w }).id;
  addConstraint(m, { kind: "length", curve: l[1]!, value: h });
  if (more) {
    addConstraint(m, { kind: "parallel", a: l[0]!, b: l[2]! });
    addConstraint(m, { kind: "parallel", a: l[1]!, b: l[3]! });
    addConstraint(m, { kind: "perpendicular", a: l[0]!, b: l[1]! });
    addConstraint(m, { kind: "equal", a: l[0]!, b: l[2]! });
    addConstraint(m, { kind: "equal", a: l[1]!, b: l[3]! });
  }
  return { lines: l, width, corner: p[2]!, points: p };
}

/** `n` rectangles apart from each other, in rows of 15. */
function rectangles(n: number, more = false): { m: SketchModel; widths: string[]; corners: string[] } {
  const m = emptySketch(), widths: string[] = [], corners: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = rectangle(m, 10 + (i % 15) * 30, 10 + Math.floor(i / 15) * 30, 20, 20 - (i % 3), more);
    widths.push(r.width), corners.push(r.corner);
  }
  return { m, widths, corners };
}

/** A strip of `n` redundantly held rectangles, each tied to the one before by a Coincident at two corners. */
function strip(n: number): { m: SketchModel; first: string } {
  const m = emptySketch();
  let first = "", last: string[] | null = null;
  for (let i = 0; i < n; i++) {
    const r = rectangle(m, i * 12, 0, 12, 9, true);
    if (!first) (first = r.width), addConstraint(m, { kind: "coincident", a: ORIGIN, b: r.points[0]! });
    if (last) addConstraint(m, { kind: "coincident", a: last[1]!, b: r.points[0]! }), addConstraint(m, { kind: "coincident", a: last[2]!, b: r.points[3]! });
    last = r.points;
  }
  return { m, first };
}

/** A closed comb of `n` teeth, each side level or plumb with its length given but the last two. */
function comb(n: number): { m: SketchModel; dims: string[]; lines: string[] } {
  const m = emptySketch(), dims: string[] = [], lines: string[] = [];
  const pts: [number, number][] = [[0, 0], [n * 20, 0]];
  for (let i = n - 1; i >= 0; i--) pts.push([i * 20 + 20, 30], [i * 20 + 10, 30], ...(i ? ([[i * 20 + 10, 15], [i * 20, 15]] as [number, number][]) : ([[10, 20], [0, 20]] as [number, number][])));
  const ids = pts.map((q, i) => (i ? addPoint(m, q).id : ORIGIN));
  pts.forEach((q, i) => {
    const j = (i + 1) % pts.length, to = pts[j]!, level = to[1] === q[1];
    const l = addLine(m, ids[i]!, ids[j]!).id;
    lines.push(l);
    addConstraint(m, { kind: level ? "horizontal" : "vertical", curve: l });
    if (i < pts.length - 2) dims.push(addConstraint(m, { kind: "length", curve: l, value: Math.abs(to[0] - q[0]) + Math.abs(to[1] - q[1]) }).id);
  });
  return { m, dims, lines };
}

/** The comb with its outline offset outward by 2 mm. With `held`, the copy's first line is given a length too, in place of
 *  the source's, so the solve reads the copies as unknowns. */
function offsetComb(n: number, held: boolean): SketchModel {
  const { m, dims } = comb(n);
  const [side] = applyOffset(m, { curves: ["l1"], distance: 2, side: [-5, -5] });
  if (!held) return edit(m, dims[0]!, (v) => v + 4);
  m.constraints = m.constraints.filter((c) => c.id !== dims[0]);
  const copy = side!.curves[0]!, k = addConstraint(m, { kind: "length", curve: copy, value: n * 20 + 4 }).id;
  return edit(m, k, (v) => v + 4);
}

/** A circle and a triangle about it, patterned `n` by `n`, 25 mm apart; the seed's radius and place given. */
function patterned(n: number): { m: SketchModel; radius: string; x: string; pattern: { instances: readonly { readonly points: readonly (readonly [string, string])[]; readonly curves: readonly string[] }[] } } {
  const m = emptySketch();
  const c = addPoint(m, [10, 12]).id, o = addCircle(m, { pos: [10, 12], ref: c }, 3).id;
  const t = ([[4, 6], [16, 6], [10, 20]] as const).map((q) => addPoint(m, q).id), l = [0, 1, 2].map((i) => addLine(m, t[i]!, t[(i + 1) % 3]!).id);
  const radius = addConstraint(m, { kind: "radius", curve: o, value: 3 }).id;
  const x = addConstraint(m, { kind: "distance_x", a: ORIGIN, b: c, value: 10 }).id;
  addConstraint(m, { kind: "distance_y", a: ORIGIN, b: c, value: 12 });
  addConstraint(m, { kind: "horizontal", curve: l[0]! });
  addConstraint(m, { kind: "length", curve: l[0]!, value: 12 });
  m.patterns = [{ id: "pat1", entities: [o, ...l], kind: { type: "rectangular", dir: [1, 0], dir2: [0, 1], direction: null, direction2: null, count: n, spacing: 25, count2: n, spacing2: 25, alignment: "right", alignment2: "right", reversed: false, reversed2: false }, instances: [] }];
  updatePattern(m, 0, m.patterns[0]!.kind);
  return { m, radius, x, pattern: m.patterns[0]! };
}

/** `n` copies of a line and a circle round the origin, and a line of its own tied to the last copy's circle centre. */
function turned(n: number): SketchModel {
  const m = emptySketch();
  const c = addPoint(m, [40, 0]).id, o = addCircle(m, { pos: [40, 0], ref: c }, 2).id;
  const a = addPoint(m, [30, 0]).id, l = addLine(m, a, c).id;
  addConstraint(m, { kind: "radius", curve: o, value: 2 });
  addConstraint(m, { kind: "horizontal", curve: l });
  addConstraint(m, { kind: "length", curve: l, value: 10 });
  const d = addConstraint(m, { kind: "distance", a: ORIGIN, b: c, value: 40 }).id;
  m.patterns = [{ id: "pat1", entities: [o, l], kind: { type: "circular", center: ORIGIN, count: n, angle: 360, alignment: "right", reversed: false }, instances: [] }];
  updatePattern(m, 0, m.patterns[0]!.kind);
  const last = m.patterns[0]!.instances.at(-1)!.points.find(([p]) => p === c)![1], at = pointById(m, last).pos;
  const e = addPoint(m, [at[0] + 15, at[1]]).id, own = addLine(m, last, e).id;
  addConstraint(m, { kind: "horizontal", curve: own });
  addConstraint(m, { kind: "length", curve: own, value: 15 });
  return edit(m, d, (v) => v + 3);
}

/** A closed belt round `n` rollers in a row on each side: lines and half-round arcs, tangent at every joint, the arcs'
 *  radii equal and one given, each line's length given. A meander: up, over an arc, down, under an arc. */
function meander(n: number): { m: SketchModel; radius: string } {
  const m = emptySketch(), r = 5, h = 30;
  const first = addPoint(m, [0, 0]).id;
  addConstraint(m, { kind: "coincident", a: ORIGIN, b: first });
  let from = first, radius = "", arc0 = "", line = addLine(m, from, (from = addPoint(m, [0, h]).id)).id;
  addConstraint(m, { kind: "vertical", curve: line });
  addConstraint(m, { kind: "length", curve: line, value: h });
  for (let i = 0; i < n; i++) {
    const x = i * 2 * r, up = i % 2 === 0, y = up ? h : 0;
    const c = addPoint(m, [x + r, y]).id, to = addPoint(m, [x + 2 * r, y]).id;
    // Over the top runs clockwise, so its counter-clockwise start is the far end.
    const a = up ? addArc(m, { pos: [x + r, y], ref: c }, { pos: [x + 2 * r, y], ref: to }, { pos: [x, y], ref: from }, true).id : addArc(m, { pos: [x + r, y], ref: c }, { pos: [x, y], ref: from }, { pos: [x + 2 * r, y], ref: to }).id;
    addConstraint(m, { kind: "tangent", a: line, b: a });
    if (!arc0) (arc0 = a), (radius = addConstraint(m, { kind: "radius", curve: a, value: r }).id);
    else addConstraint(m, { kind: "equal", a: arc0, b: a });
    const end = addPoint(m, [x + 2 * r, h - y]).id;
    line = addLine(m, to, end).id;
    addConstraint(m, { kind: "tangent", a, b: line });
    addConstraint(m, { kind: "length", curve: line, value: h });
    from = end;
  }
  return { m, radius };
}

/** Ellipses, a control point spline and a fit point spline: a line tangent to each ellipse, the splines tangent to lines. */
function freeform(): { m: SketchModel; r: string } {
  const m = emptySketch();
  let r = "";
  for (let i = 0; i < 4; i++) {
    const x = i * 60;
    const e = addEllipse(m, { pos: [x, 0] }, { pos: [x + 20, 0] }, 10);
    const own = addConstraint(m, { kind: "radius", curve: e.id, value: 10 }).id;
    r ||= own;
    addConstraint(m, { kind: "fix", point: e.center, at: [x, 0] });
    addConstraint(m, { kind: "horizontal_points", a: e.center, b: e.major });
    addConstraint(m, { kind: "distance", a: e.center, b: e.major, value: 20 });
    const a = addPoint(m, [x - 15, 10]).id, b = addPoint(m, [x + 15, 10]).id, l = addLine(m, a, b).id;
    addConstraint(m, { kind: "horizontal", curve: l });
    addConstraint(m, { kind: "tangent", a: l, b: e.id });
    addConstraint(m, { kind: "length", curve: l, value: 30 });
  }
  for (const [y, control] of [[-60, true], [-100, false]] as const) {
    const pts = ([[0, y], [10, y], [25, y + 14], [45, y + 6], [60, y + 12]] as const).map((q) => addPoint(m, q).id);
    const s = addSpline(m, pts.map((ref) => ({ pos: pointById(m, ref).pos, ref })), control, 3, false).id;
    const a = addPoint(m, [-20, y]).id, l = addLine(m, a, pts[0]!).id;
    addConstraint(m, { kind: "horizontal", curve: l });
    addConstraint(m, { kind: "length", curve: l, value: 20 });
    addConstraint(m, { kind: "tangent", a: l, b: s });
  }
  return { m, r };
}

/** An SVG of `n` closed outlines of 9 corners each, as an import brings it in. */
function drawing(n: number, fixed: boolean): SketchModel {
  const path = (i: number) => {
    const x = 20 + (i % 10) * 40, y = 20 + Math.floor(i / 10) * 40;
    return `M ${Array.from({ length: 9 }, (_, k) => `${(x + (12 + (k % 3)) * Math.cos((k * 2 * Math.PI) / 9)).toFixed(4)} ${(y + (12 + (k % 3)) * Math.sin((k * 2 * Math.PI) / 9)).toFixed(4)}`).join(" L ")} Z`;
  };
  const m = emptySketch();
  addDrawing(m, planForSketch(m, { text: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 ${40 * Math.ceil(n / 10)}">${Array.from({ length: n }, (_, i) => `<path d="${path(i)}"/>`).join("")}</svg>`, fixed }, "svg"));
  if (fixed) return m;
  // A width given to one outline, as a person starts to dimension an import.
  const l = m.curves[0]!;
  if (l.type !== "line") throw new Error("the drawing's first curve is no line");
  const [a, b] = [pointById(m, l.start).pos, pointById(m, l.end).pos];
  addConstraint(m, { kind: "length", curve: l.id, value: Math.hypot(b[0] - a[0], b[1] - a[1]) * 1.2 });
  return m;
}

/** The timing set, built anew. */
export function timingSet(): Timed[] {
  const out: Timed[] = [];
  const add = (name: string, what: string, model: SketchModel, more: Partial<Timed> = {}) => out.push({ name, what, model, ...more });
  for (const n of [50, 150, 290]) {
    const s = stairs(n);
    add(`stairs-${n}`, `${n} level and plumb lines end to end, every length given; the first length changed by 10%`, edit(s.m, s.dims[0]!, (v) => v * 1.1));
  }
  add("stairs-150-shaken", "the same 150 lines, every point moved off by up to 1 mm", shaken(stairs(150).m, 1));
  for (const n of [50, 150]) {
    const w = wave(n, false);
    add(`wave-${n}`, `${n} lines end to end, only their lengths given; the middle length changed by 10%`, edit(w.m, w.lengths[n / 2]!, (v) => v * 1.1));
  }
  for (const n of [50, 150]) {
    const w = wave(n, true);
    add(`wave-angles-${n}`, `${n} lines end to end, every length and corner angle given; the middle angle changed by 5%`, edit(w.m, w.corners[n / 2]!, (v) => v * 1.05));
  }
  for (const n of [36, 225]) {
    const r = rectangles(n);
    add(`rectangles-${n}`, `${n} separate dimensioned rectangles; one width changed by 10%`, edit(r.m, r.widths[0]!, (v) => v * 1.1));
  }
  add("rectangles-60-shaken", "60 separate dimensioned rectangles, every point moved off by up to 1 mm", shaken(rectangles(60).m, 1));
  for (const n of [9, 45]) {
    const r = rectangles(n, true);
    add(`redundant-${n}`, `${n} separate rectangles, each held several times over; one width changed by 10%`, edit(r.m, r.widths[0]!, (v) => v * 1.1));
  }
  for (const n of [5, 20]) {
    const s = strip(n);
    add(`redundant-strip-${n}`, `${n} such rectangles joined in a strip, their heights given again and again; every point moved off by up to 0.5 mm`, shaken(s.m, 0.5));
  }
  for (const n of [4, 14]) {
    add(`offset-${n * 4}`, `a comb of ${n * 4} lines and its offset; one length changed by 4 mm`, offsetComb(n, false));
    add(`offset-held-${n * 4}`, `the same with the length given on the offset's copy`, offsetComb(n, true));
  }
  for (const n of [5, 10]) {
    const p = patterned(n);
    add(`pattern-${n}x${n}`, `a circle and a triangle patterned ${n} by ${n}; the seed moved 2 mm`, edit(p.m, p.x, (v) => v + 2));
  }
  {
    // Copies in the solve: a chain of equal radii and a distance between two copies' centres.
    const p = patterned(5), last = p.pattern.instances.at(-1)!, a = addPoint(p.m, [150, 150]).id;
    addConstraint(p.m, { kind: "distance", a, b: last.points[0]![1], value: 30 });
    add("pattern-5x5-held", "the 5 by 5 pattern with a point held at a distance from its last copy; the seed moved 2 mm", edit(p.m, p.x, (v) => v + 2));
  }
  add("pattern-round-36", "36 copies round the origin, a line tied to the last; the seed 3 mm farther out", turned(36));
  add("drawing-60", "an imported SVG of 60 outlines (540 lines), one line given a length", drawing(60, false));
  add("drawing-12-fixed", "an imported SVG of 12 outlines (108 lines), every point fixed", drawing(12, true));
  for (const n of [6, 24]) {
    const b = meander(n);
    add(`meander-${n}`, `${n} half-round arcs and ${n + 1} lines in a meander, tangent at every joint; the radius changed by 10%`, edit(b.m, b.radius, (v) => v * 1.1));
  }
  add("meander-24-shaken", "the same 24 arcs, every point moved off by up to 0.3 mm", shaken(meander(24).m, 0.3));
  {
    const f = freeform();
    add("freeform", "four ellipses with a tangent line each, a control point and a fit point spline tangent to lines; one ellipse's radius changed by 10%", edit(f.m, f.r, (v) => v * 1.1));
  }
  {
    const s = stairs(50), l = s.m.curves.at(-1)! as { end: string };
    addConstraint(s.m, { kind: "distance", a: ORIGIN, b: l.end, value: 10 });
    add("stairs-50-conflict", "the 50 lines with a distance between their ends that contradicts them", s.m, { fails: true });
  }
  {
    const w = wave(50, false), end = (w.m.curves.at(-1)! as { end: string }).end, at = pointById(w.m, end).pos;
    add("wave-50-dragged", "50 lines with their lengths given, the far end dragged 5 mm", w.m, { options: { toward: { points: [[end, [at[0] + 3, at[1] + 4]]] } } });
  }
  {
    const r = rectangles(36), at = pointById(r.m, r.corners[0]!).pos;
    add("rectangles-36-dragged", "36 dimensioned rectangles, one dragged 5 mm by a corner", r.m, { options: { toward: { points: [[r.corners[0]!, [at[0] + 3, at[1] + 4]]] } } });
  }
  {
    const b = meander(6), first = b.m.curves[0]! as { start: string; end: string };
    add("meander-6-held", "the 6 arcs with the first line held in place; the radius changed by 10%", edit(b.m, b.radius, (v) => v * 1.1), { options: { hold: [first.start, first.end] } });
  }
  for (const n of [500, 1500]) {
    const s = stairs(n);
    add(`stairs-${n}`, `${n} level and plumb lines end to end; the first length changed by 10%`, edit(s.m, s.dims[0]!, (v) => v * 1.1), { beyond: true });
  }
  {
    const r = rectangles(600);
    add("rectangles-600", "600 separate dimensioned rectangles; one width changed by 10%", edit(r.m, r.widths[0]!, (v) => v * 1.1), { beyond: true });
  }
  return out;
}

/** How many of the recorded sessions' solves join the timing set: over every sketch solve of every recording under
 *  tests/sessions/ and demos/, replayed entry by entry on PlaneGCS, the one with the most unknowns of each recording, and
 *  of those the largest. Unknowns are counted by `unknownsOf`; a tie goes to the first name. */
export const RECORDED = 10;

/** The unknowns a sketch has: two for each free point, one for each circle's and ellipse's radius. */
export function unknownsOf(m: SketchModel): number {
  return 2 * free(m).length + m.curves.filter((c) => c.type === "circle" || c.type === "ellipse").length;
}

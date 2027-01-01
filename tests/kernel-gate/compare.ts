// What "agreeing" means between two adapters of GeometryKernel (docs/plans/2026-12-27-occt-kernel-module.md, "How the gate
// is measured is fixed apart from the slice"):
//
//   - the same success, or the same failure with the same sentence;
//   - the same faces, edges and corners in the same order, every role on the same geometry: a face's with its centre and
//     its surface, an edge's with its midpoint, a corner's with its point;
//   - measures within the golden files' tolerances (src/ops/player.ts TOLERANCES).
//
// Whether numbers are the same bit for bit is counted and not required. What this cannot see is listed in
// docs/kernel-gate-km0-measuring.md.

import { edgeDefects } from "../../src/kernel/tessellation.js";
import { TOLERANCES } from "../../src/ops/player.js";
import { KernelFailure, type Body, DisplayTessellation, FaceSurface, GeometryKernel, Measures, Tessellation, Topology, Vec3 } from "../../src/kernel/types.js";
import type { Method } from "./methods.js";

/** The numbers compared: how many, how many of them the same bit for bit, and the most of its tolerance one used up. */
export interface Tally {
  values: number;
  identical: number;
  /** 1 is the whole tolerance: above it the values differ. A value that is no number does not count here. */
  worst: number;
  meshes: number;
  /** Meshes with the same triangles, point by point within the tolerance. */
  sameMeshes: number;
}

export const newTally = (): Tally => ({ values: 0, identical: 0, worst: 0, meshes: 0, sameMeshes: 0 });

const MOST_LINES = 12;
/** Places as a person reads them; what is no number, though its type says so, as it is. */
const at = (p: readonly number[]) => `(${p.map((x) => (typeof x === "number" ? Number(x.toPrecision(9)) : String(x))).join(", ")})`;

/** What a difference comes to: the same geometry under other names or in another order, or other geometry (or an answer
 *  of another kind). */
export type Moved = "names" | "geometry";

export class Comparison {
  readonly lines: string[] = [];
  /** The gravest of what differs; null while nothing does. */
  moved: Moved | null = null;
  /** Where each face of the first body stands in the second's list, when only its names or its order differ. */
  private faceOrder: readonly number[] | null = null;
  constructor(readonly tally: Tally = newTally()) {}

  say(line: string, moved: Moved = "geometry"): void {
    if (this.moved !== "geometry") this.moved = moved;
    if (this.lines.length < MOST_LINES) this.lines.push(line);
    else if (this.lines.length === MOST_LINES) this.lines.push("… and more");
  }

  exact(what: string, a: unknown, b: unknown): boolean {
    // JSON has no NaN: it would be null, which some results mean.
    const written = (x: unknown) => JSON.stringify(x, (_, v: unknown) => (typeof v === "number" && !Number.isFinite(v) ? String(v) : v));
    const same = written(a) === written(b);
    if (!same) this.say(`${what}: ${written(a)}, the second adapter ${written(b)}`);
    return same;
  }

  /** Whether `b` is `a` within `tolerance`, counted. */
  private near(a: number, b: number, tolerance: number): boolean {
    this.tally.values++;
    if (Object.is(a, b)) this.tally.identical++;
    if (Object.is(a, b) || a === b) return true;
    const used = apart(a, b) / tolerance;
    if (Number.isFinite(used)) this.tally.worst = Math.max(this.tally.worst, used);
    return used <= 1; // not for NaN
  }

  /** Counts how many of a mesh's numbers are the same bit for bit; how far others may lie is for `mesh` to say. */
  private bits(a: Places, b: Places): void {
    this.tally.values += a.length;
    a.forEach((x, i) => Object.is(x, b[i]) && this.tally.identical++);
  }

  private numbers(what: string, a: number | readonly number[], b: number | readonly number[], tolerance: (x: number) => number): boolean {
    const xs = typeof a === "number" ? [a] : a, ys = typeof b === "number" ? [b] : b;
    if (xs.length !== ys.length) return this.exact(`${what}, how many numbers`, xs.length, ys.length);
    let same = true;
    xs.forEach((x, i) => (same = this.near(x, ys[i]!, tolerance(x)) && same));
    if (!same) this.say(`${what}: ${at(xs)}, the second adapter ${at(ys)}`);
    return same;
  }

  /** Lengths and places, in mm. */
  mm(what: string, a: number | readonly number[], b: number | readonly number[]): boolean {
    return this.numbers(what, a, b, () => TOLERANCES.mm);
  }

  /** Volumes, areas, directions and angles: one part in a million, of 1 at the least. */
  relative(what: string, a: number | readonly number[], b: number | readonly number[]): boolean {
    return this.numbers(what, a, b, (x) => TOLERANCES.relative * Math.max(1, Math.abs(x)));
  }

  /** The fields a result has: a warning only one adapter gives is a difference. */
  fields(what: string, a: object, b: object): boolean {
    const had = (x: object) => Object.entries(x).filter(([, v]) => v !== undefined).map(([k]) => k).sort();
    return this.exact(`${what}, its fields`, had(a), had(b));
  }

  /** Two results of plain data, field by field: texts, truths and nulls the same, numbers as `units` says for the field
   *  they stand in, or for the nearest one round it that is named there; places and lengths in mm where none is. A body is
   *  left to compareBodies. */
  like(what: string, a: unknown, b: unknown, units: Readonly<Record<string, "exact" | "relative">> = {}, unit: "exact" | "relative" | "mm" = "mm"): void {
    if (typeof a === "number" && typeof b === "number") return void this[unit](what, a, b);
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return void this.exact(what, a, b);
    if (Array.isArray(a) && Array.isArray(b)) {
      // Numbers of one place are shown together.
      if (a.length && [...a, ...(b as unknown[])].every((x) => typeof x === "number")) return void this[unit](what, a as number[], b as number[]);
      if (this.exact(`${what}, how many`, a.length, b.length)) a.forEach((x, i) => this.like(`${what} ${i}`, x, b[i], units, unit));
      return;
    }
    if ((a as Partial<Body>).__brand === "Body" || !this.fields(what, a, b)) return;
    for (const [k, x] of Object.entries(a)) this.like(`${what}, ${k}`, x, (b as Record<string, unknown>)[k], units, units[k] ?? unit);
  }

  /** Two lists of named geometry, place by place: same length, same names, each name at the same place. */
  private named<T extends { readonly index: number; readonly role: string; readonly of?: string }>(what: string, a: readonly T[], b: readonly T[], place: (x: T) => Vec3, normal: (x: T) => Vec3 | null = () => null): readonly number[] | null {
    const names = (x: T) => { const { index, role, of } = x, { also, mixed } = x as { also?: readonly string[]; mixed?: true }; return { index, role, of, also, mixed }; };
    if (a.length !== b.length) {
      this.say(`${a.length} ${what}s, the second adapter ${b.length}`);
      return null;
    }
    const far = (p: Vec3, q: Vec3) => p.some((x, i) => !(apart(x, q[i]!) <= TOLERANCES.mm));
    const wrong = a.flatMap((x, i) => (JSON.stringify(names(x)) !== JSON.stringify(names(b[i]!)) || far(place(x), place(b[i]!)) ? [i] : []));
    let order: readonly number[] | null = null;
    if (wrong.length) {
      const facing = (x: T, y: T) => { const n = normal(x), m = normal(y); return !n || !m || n.every((v, i) => apart(v, m[i]!) <= TOLERANCES.relative); };
      order = pairing(a, b, (x, y) => !far(place(x), place(y)) && facing(x, y), (x, y) => x.role === y.role);
      const moved = order ? "names" : "geometry";
      // What the list differs in, in words: another order, or names on other geometry.
      const places = a.every((x, i) => !far(place(x), place(b[i]!)));
      const twin = (x: T) => b.some((y) => y.role === x.role && !far(place(x), place(y)));
      this.say(places ? `${what}s in the same places have other names` : a.every(twin) ? `the ${what}s come in another order` : `${what}s lie elsewhere or have other names`, moved);
      for (const i of wrong) this.say(`${what} ${i}: ${describe(names(a[i]!))} at ${at(place(a[i]!))}, the second adapter ${describe(names(b[i]!))} at ${at(place(b[i]!))}`, moved);
    }
    a.forEach((x, i) => place(x).forEach((v, k) => this.near(v, place(b[order ? order[i]! : i]!)[k]!, TOLERANCES.mm)));
    return order;
  }

  topology(a: Topology, b: Topology): void {
    const order = (this.faceOrder = this.named("face", a.faces, b.faces, (f) => f.center, (f) => f.normal));
    if (a.faces.length === b.faces.length) a.faces.forEach((f, i) => this.relative(`face ${i} \`${f.role}\`, its normal`, f.normal, b.faces[order ? order[i]! : i]!.normal));
    this.named("edge", a.edges, b.edges, (e) => e.midpoint);
    if (this.exact("whether corners are listed", !!a.vertices, !!b.vertices)) this.named("corner", a.vertices ?? [], b.vertices ?? [], (v) => v.point);
  }

  measures(a: Measures, b: Measures): void {
    this.exact("closed", a.closed, b.closed);
    this.exact("faces counted", a.faces, b.faces);
    this.exact("edges counted", a.edges, b.edges);
    if (a.volume_mm3 === null || b.volume_mm3 === null) this.exact("volume", a.volume_mm3, b.volume_mm3);
    else this.relative("volume (mm³)", a.volume_mm3, b.volume_mm3);
    this.relative("area (mm²)", a.area_mm2, b.area_mm2);
    if (a.center_of_mass === null || b.center_of_mass === null) this.exact("centre of mass", a.center_of_mass, b.center_of_mass);
    else this.mm("centre of mass", a.center_of_mass, b.center_of_mass);
    this.mm("bounding box, its least corner", a.bbox.min, b.bbox.min);
    this.mm("bounding box, its greatest corner", a.bbox.max, b.bbox.max);
  }

  surface(what: string, a: FaceSurface, b: FaceSurface): void {
    if (a.kind !== b.kind) return void this.exact(`${what}, its surface's kind`, a.kind, b.kind);
    if (a.kind === "plane" && b.kind === "plane") {
      this.mm(`${what}, a point of its plane`, a.origin, b.origin);
      this.relative(`${what}, its plane's normal`, a.normal, b.normal);
    } else if (a.kind === "cylinder" && b.kind === "cylinder") {
      this.mm(`${what}, its radius`, a.radius, b.radius);
      this.mm(`${what}, a point of its axis`, a.origin, b.origin);
      this.relative(`${what}, its axis`, a.axis, b.axis);
      this.relative(`${what}, where its turn starts`, a.xDir, b.xDir);
      this.relative(`${what}, how far round it goes`, a.angles, b.angles);
      this.mm(`${what}, how far along it goes`, a.along, b.along);
      this.exact(`${what}, convex, all the way round, rectangular`, [a.convex, a.fullTurn, a.rectangular], [b.convex, b.fullTurn, b.rectangular]);
      if (this.exact(`${what}, its holes`, a.holes.map((h) => h.length), b.holes.map((h) => h.length))) this.mm(`${what}, its holes' points`, a.holes.flat(2), b.holes.flat(2));
    } else if (a.kind === "other" && b.kind === "other" && a.type === b.type) {
      this.mm(`${what}, points of its ${a.type}`, a.marks.flat(), b.marks.flat());
      this.mm(`${what}, sizes of its ${a.type}`, a.sizes, b.sizes);
    } else this.exact(`${what}, its surface`, a.kind === "other" ? a.type : a.kind, b.kind === "other" ? b.type : b.kind);
  }

  surfaces(a: readonly FaceSurface[], b: readonly FaceSurface[]): void {
    if (!this.exact("faces with a surface", a.length, b.length)) return;
    // Faces that only come in another order are held to the ones that lie where they do.
    const order = this.faceOrder?.length === a.length ? this.faceOrder : null;
    a.forEach((s, i) => this.surface(`face ${i}`, s, b[order ? order[i]! : i]!));
  }

  /** Two meshes of one body: every face's and edge's part of it in the same place, each face's triangles facing the same
   *  way with the same area, about as many triangles, and the same volume enclosed; a print mesh as closed as the other; a
   *  display mesh's normals on the side its triangles face, and its edges' lines along the same path. Two meshers may cut
   *  a face into other triangles; that is counted (`sameMeshes`) and no difference. */
  mesh(a: Mesh, b: Mesh, tolerance: number): void {
    if (!this.exact("purpose", a.purpose, b.purpose)) return;
    this.tally.meshes++;
    const faults = [faultOf(a), faultOf(b)];
    if (faults[0] || faults[1]) return void this.say(`the mesh can't be compared: ${faults[0] ?? "nothing wrong"}, the second adapter's: ${faults[1] ?? "nothing wrong"}`);
    const display = a.purpose === "display" && b.purpose === "display" ? { a, b } : null;
    this.bits(a.positions, b.positions);
    if (display) this.bits(display.a.normals, display.b.normals), this.bits(display.a.lines, display.b.lines);
    // 32-bit places are off by up to 1e-7 of their size.
    const rounding = a.positions instanceof Float64Array && b.positions instanceof Float64Array ? 1e-12 : 1e-6;
    const close = (x: Places, y: Places, t: number) => x.length === y.length && x.every((v, i) => Math.abs(v - y[i]!) <= Math.max(t, rounding * Math.abs(v)));
    if (close(a.positions, b.positions, TOLERANCES.mm) && a.indices.length === b.indices.length && a.indices.every((v, i) => v === b.indices[i]) && (!display || (close(display.a.normals, display.b.normals, 1e-4) && close(display.a.lines, display.b.lines, TOLERANCES.mm)))) this.tally.sameMeshes++;

    // The same OCCT meshes alike. Far fewer triangles are a mesh coarser than was asked for, which nothing below sees.
    this.aboutAsMany("triangles", a.indices.length / 3, b.indices.length / 3);
    // How the triangles hang together: a triangle twice where its neighbour is missing keeps the box, the area and the
    // volume. Print promises a closed mesh; a display mesh's faces have points of their own, so its rims are open.
    const p = edgeDefects(a.indices), q = edgeDefects(b.indices);
    if (a.purpose === "print") this.exact("open edges of the print mesh", p.open, q.open);
    this.exact("edges of the mesh that two triangles run the same way", p.overShared, q.overShared);

    // A mesh lies within `tolerance` of its surface.
    const reach = (p: readonly number[]) => 2 * tolerance + TOLERANCES.mm + rounding * Math.max(...p.map(Math.abs));
    const spans = (what: string, x: Part, y: Part, xs: (k: number) => Point, ys: (k: number) => Point): number[] | null => {
      this.mm(`${what}, its middle`, x.middle, y.middle);
      const p = boxOf(x, xs), q = boxOf(y, ys);
      if (!p || !q) this.exact(`${what}, whether it has a part of the mesh`, !!p, !!q);
      else if (!p.every((v, k) => Math.abs(v - q[k]!) <= reach(p))) this.say(`${what} spans ${at(p)}, the second adapter's ${at(q)}`);
      return p && q ? p : null;
    };
    if (this.exact("faces meshed", a.faces.length, b.faces.length)) a.faces.forEach((f, i) => {
      const g = b.faces[i]!, what = `meshed face ${i}`;
      const box = spans(what, { ...f, middle: f.center }, { ...g, middle: g.center }, (k) => vertex(a.positions, a.indices[k]!), (k) => vertex(b.positions, b.indices[k]!));
      if (!box) return;
      // What a face's triangles add up to as vectors depends on its outline alone, which each mesh meets within
      // `tolerance`: one turned over or missing shows, on whichever face it is.
      const p = facing(a, f), q = facing(b, g), off = 8 * tolerance * diagonal(box) + 1e-4 * Math.max(1, p[3]!);
      if (!p.every((v, k) => Math.abs(v - q[k]!) <= off)) this.say(`${what} faces ${at(p.slice(0, 3))} with ${p[3]!.toPrecision(6)} mm², the second adapter's ${at(q.slice(0, 3))} with ${q[3]!.toPrecision(6)} mm²`);
      // A wall that closes round, a pin's or a hole's, adds up to nothing whichever way it faces: what it encloses with
      // the middle of its box tells, but for a wall of a radius below about three tolerances, whose facets may lie as far off it.
      const middle = [0, 1, 2].map((d) => (box[d]! + box[d + 3]!) / 2) as Point, bulge = (reach(box) - tolerance) * p[3]!;
      const x = enclosed(a, middle, f).volume, y = enclosed(b, middle, g).volume;
      if (x * y < 0 && Math.min(Math.abs(x), Math.abs(y)) > bulge) this.say(`${what} faces the other way: it encloses ${x.toPrecision(6)} mm³ with the middle of its box, the second adapter's ${y.toPrecision(6)}`);
      if (!display) return;
      const lit = [astray(display.a, f), astray(display.b, g)] as const, isFlat = Math.hypot(p[0]!, p[1]!, p[2]!) > (1 - 1e-6) * p[3]!;
      if (lit[1].long > lit[0].long) this.say(`${what}: ${lit[1].long} of its ${g.count} corners have a normal that is not of length 1, the first adapter's ${lit[0].long}`);
      // Round a tight bend a facet may lean past the normal of one of its corners, on a flat face none can.
      if (lit[1].away > lit[0].away + (isFlat ? 0 : Math.max(2, 0.01 * g.count))) this.say(`${what}: ${lit[1].away} of its ${g.count} corners have a normal that points away from the side the triangle faces, the first adapter's ${lit[0].away}`);
    });
    if (display && this.exact("edges meshed", display.a.edges.length, display.b.edges.length)) display.a.edges.forEach((e, i) => {
      const f = display.b.edges[i]!, what = `meshed edge ${i}`, xs = (k: number) => vertex(display.a.lines, k), ys = (k: number) => vertex(display.b.lines, k);
      const box = spans(what, { ...e, middle: e.midpoint }, { ...f, middle: f.midpoint }, xs, ys);
      if (!box) return;
      this.aboutAsMany(`pieces of line for edge ${i}`, e.count / 2, f.count / 2);
      const off = Math.max(strayed(e, xs, f, ys), strayed(f, ys, e, xs));
      if (!(off <= reach(box))) this.say(`${what}: the two lines lie up to ${off.toPrecision(3)} mm apart`);
      // A piece left out, or drawn twice, lies on the same path: the lengths differ by it.
      const long = [length(e, xs), length(f, ys)] as const, piece = Math.max(...long) / (Math.max(e.count, f.count) / 2);
      if (!(Math.abs(long[0] - long[1]) <= piece / 2 + reach(box) - 2 * tolerance)) this.say(`${what}: ${long[0].toPrecision(6)} mm of line, the second adapter ${long[1].toPrecision(6)}`);
    });

    // The app draws every line, an edge's or not. A mesh body has only such as belong to none.
    const loose = (m: DisplayTessellation) => m.lines.length / 3 - m.edges.reduce((n, e) => n + e.count, 0);
    if (display) this.exact("points of line that belong to no edge", loose(display.a), loose(display.b));

    // Both counted from one point: what an open surface encloses with a point depends on which, and on how each mesh cuts
    // the surface's rim. The triangles of a closed one add up to nothing.
    const from = a.indices.length ? vertex(a.positions, a.indices[0]!) : ([0, 0, 0] as Point), whole = { start: 0, count: a.indices.length };
    const x = enclosed(a, from, whole), y = enclosed(b, from, { start: 0, count: b.indices.length }), [sx, sy, sz, area] = facing(a, whole) as [number, number, number, number];
    const rim = Math.hypot(sx, sy, sz) > 1e-3 * area ? x.reach ** 2 : 0;
    if (!(Math.abs(x.volume - y.volume) <= 2 * tolerance * (Math.max(x.area, y.area) + rim) + 1e-4 * Math.max(1, Math.abs(x.volume)))) this.say(`the mesh encloses ${x.volume.toPrecision(8)} mm³, the second adapter's ${y.volume.toPrecision(8)}`);
  }

  private aboutAsMany(what: string, a: number, b: number): void {
    if (!(Math.abs(a - b) <= Math.max(2, a / 10))) this.say(`${a} ${what}, the second adapter ${b}`);
  }
}

type Places = Float32Array | Float64Array;
/** A mesh for the screen or a file, or one whose places are in double precision (`triangles`). */
type Mesh = Tessellation | (Omit<Extract<Tessellation, { readonly purpose: "print" }>, "positions"> & { readonly positions: Float64Array });
type Point = [number, number, number];
interface Range { readonly start: number; readonly count: number }
type Part = Range & { readonly middle: Vec3 };

/** How far two numbers lie apart; NaN when one is none, which a value from another language can be whatever its type says
 *  (null would count as 0). */
const apart = (a: number, b: number): number => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) : NaN);
const diagonal = (box: readonly number[]) => Math.hypot(box[3]! - box[0]!, box[4]! - box[1]!, box[5]! - box[2]!);

/** For each of `a` its own partner in `b`, one that `fits`, and of several rather one that is `alike`; null where one has none. */
function pairing<T>(a: readonly T[], b: readonly T[], fits: (x: T, y: T) => boolean, alike: (x: T, y: T) => boolean): readonly number[] | null {
  const free = new Set(b.keys()), order = a.map(() => -1);
  for (const only of [true, false]) {
    a.forEach((x, i) => {
      if (order[i] !== -1) return;
      for (const j of free) {
        if (!fits(x, b[j]!) || (only && !alike(x, b[j]!))) continue;
        order[i] = j;
        free.delete(j);
        return;
      }
    });
  }
  return free.size ? null : order;
}

const describe = (x: { index: number; role: string; of?: string | undefined; also?: readonly string[] | undefined; mixed?: true | undefined }) => `\`${x.role}\`${x.of === undefined ? "" : ` of ${x.of}`}${x.also ? ` with ${x.also.join(", ")}` : ""}${x.mixed ? " (mixed)" : ""}`;
const vertex = (xs: Places, k: number): Point => [xs[3 * k]!, xs[3 * k + 1]!, xs[3 * k + 2]!];

/** The box of the points a range of a mesh holds; null for an empty one. */
function boxOf(range: Range, point: (k: number) => Point): number[] | null {
  if (!range.count) return null;
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let k = range.start; k < range.start + range.count; k++) {
    point(k).forEach((v, d) => {
      box[d] = Math.min(box[d]!, v);
      box[d + 3] = Math.max(box[d + 3]!, v);
    });
  }
  return box;
}

/** How far the points of one edge's lines lie from another's at the most. */
function strayed(x: Range, xs: (k: number) => Point, y: Range, ys: (k: number) => Point): number {
  let most = 0;
  for (let k = x.start; k < x.start + x.count; k++) {
    const p = xs(k);
    // The same piece of the other's line in most cases: the rest is looked through only when it isn't.
    const twin = y.start + k - x.start, same = ys(Math.min(twin, y.start + y.count - 1));
    let least = Math.hypot(p[0] - same[0], p[1] - same[1], p[2] - same[2]);
    for (let j = y.start; least > most && j + 1 < y.start + y.count; j += 2) least = Math.min(least, toSegment(p, ys(j), ys(j + 1)));
    most = Math.max(most, least);
  }
  return most;
}
function toSegment(p: Point, a: Point, b: Point): number {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const l = u[0]! ** 2 + u[1]! ** 2 + u[2]! ** 2, t = l ? Math.min(1, Math.max(0, (u[0]! * w[0]! + u[1]! * w[1]! + u[2]! * w[2]!) / l)) : 0;
  return Math.hypot(w[0]! - t * u[0]!, w[1]! - t * u[1]!, w[2]! - t * u[2]!);
}

/** How long the pieces of an edge's line are together. */
function length(x: Range, xs: (k: number) => Point): number {
  let sum = 0;
  for (let k = x.start; k + 1 < x.start + x.count; k += 2) {
    const p = xs(k), q = xs(k + 1);
    sum += Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  }
  return sum;
}

/** A triangle's corners, and the cross product of two of its sides: twice its area, on the side it faces. */
function triangle(m: Mesh, i: number): { readonly corners: readonly [Point, Point, Point]; readonly cross: Point } {
  const [a, b, c] = [0, 1, 2].map((k) => vertex(m.positions, m.indices[i + k]!)) as [Point, Point, Point];
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const, w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
  return { corners: [a, b, c], cross: [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]] };
}

/** How many corners of a face's triangles have a normal that is not of length 1 (`long`), or that points away from the
 *  side the triangle faces. A triangle no wider than its 32-bit corners are exact faces nowhere. */
function astray(m: DisplayTessellation, f: Range): { readonly long: number; readonly away: number } {
  let long = 0, away = 0;
  for (let i = f.start; i < f.start + f.count; i += 3) {
    const { corners: [a, b, c], cross } = triangle(m, i), twice = Math.hypot(...cross);
    const side = Math.max(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2])), isLine = twice <= 1e-6 * Math.max(...a.map(Math.abs), ...b.map(Math.abs), ...c.map(Math.abs)) * side;
    for (let k = 0; k < 3; k++) {
      const [x, y, z] = vertex(m.normals, m.indices[i + k]!);
      if (Math.abs(Math.hypot(x, y, z) - 1) > 1e-3) long++;
      if (!isLine && x * cross[0] + y * cross[1] + z * cross[2] < 0) away++;
    }
  }
  return { long, away };
}

/** Why a mesh can't be read, or null: a place that is no number, a triangle on a point that isn't there, or faces that
 *  don't share out the triangles among them. */
function faultOf(m: Mesh): string | null {
  const points = m.positions.length / 3;
  if (!Number.isInteger(points) || !m.positions.every(Number.isFinite)) return "its points are no numbers";
  if (m.indices.length % 3 || !m.indices.every((k) => k < points)) return "a triangle names a point that is not there";
  let next = 0;
  for (const f of m.faces.filter((f) => f.count).sort((f, g) => f.start - g.start)) {
    if (f.start !== next || f.count % 3) return "two faces share triangles, or some belong to none";
    next += f.count;
  }
  if (next !== m.indices.length) return "two faces share triangles, or some belong to none";
  if (m.purpose !== "display") return null;
  const d = m as DisplayTessellation;
  if (d.normals.length !== d.positions.length || !d.normals.every(Number.isFinite)) return "its normals are not one for each point";
  if (!d.lines.every(Number.isFinite) || d.edges.some((e) => e.count % 2 || 3 * (e.start + e.count) > d.lines.length)) return "its edges' points are not there";
  return null;
}

/** The sum of a face's triangles as vectors, half the cross product of two sides each, and the sum of their areas. */
function facing(m: Mesh, f: Range): number[] {
  const sum = [0, 0, 0, 0];
  for (let i = f.start; i < f.start + f.count; i += 3) {
    const { cross } = triangle(m, i);
    cross.forEach((v, d) => (sum[d]! += v / 2));
    sum[3]! += Math.hypot(...cross) / 2;
  }
  return sum;
}

/** The area of a range of a mesh's triangles, what they enclose with the point `from` (those turned inside out count
 *  against it), and how far from there they reach. */
function enclosed(m: Mesh, from: Point, range: Range): { volume: number; area: number; reach: number } {
  let volume = 0, area = 0, reach = 0;
  for (let i = range.start; i < range.start + range.count; i += 3) {
    const { corners: [a], cross } = triangle(m, i), r = [a[0] - from[0], a[1] - from[1], a[2] - from[2]] as const;
    area += Math.hypot(...cross) / 2;
    volume += (r[0] * cross[0] + r[1] * cross[1] + r[2] * cross[2]) / 6;
    reach = Math.max(reach, Math.hypot(...r));
  }
  return { volume, area, reach };
}

export type Outcome<T> = { readonly value: T } | { readonly thrown: unknown };

export function outcomeOf<T>(f: () => T): Outcome<T> {
  try {
    return { value: f() };
  } catch (thrown) {
    return { thrown };
  }
}

/** A failure's sentence as a person reads it on a failed step: the operation, why, and on what. */
export function sentence(e: unknown): string {
  if (e instanceof Error || (typeof e === "object" && e !== null && "message" in e)) {
    const { message, detail, inputSummary } = e as Error & { detail?: string; inputSummary?: string };
    return detail === undefined ? `${(e as Error).constructor?.name ?? "Error"}: ${message}` : `${message} (${inputSummary})`;
  }
  return String(e);
}

/** Compares how two calls ended; `true` when both returned and their values are left to compare. */
export function sameEnd<A, B>(c: Comparison, a: Outcome<A>, b: Outcome<B>): b is { readonly value: B } {
  if ("thrown" in a) {
    if ("thrown" in b) {
      c.exact("the failure", sentence(a.thrown), sentence(b.thrown));
      // The app asks for the class: a failed boolean is tried again tool by tool only after a KernelFailure.
      const known = [a.thrown, b.thrown].map((e) => e instanceof KernelFailure);
      if (known[0] !== known[1]) c.say(`the failure is ${known[0] ? "a" : "no"} KernelFailure of src/kernel/types.ts, the second adapter's is ${known[1] ? "one" : "not"}`);
    }
    else c.say(`refused with "${sentence(a.thrown)}", the second adapter returned a result`);
    return false;
  }
  if ("thrown" in b) c.say(`returned a result, the second adapter refused with "${sentence(b.thrown)}"`);
  return "value" in b;
}

/** Compares one body made by both adapters, read by each from its own: what it measures, its faces, edges and corners
 *  with their places, and the surface of each face. A role the operation gave holds the geometry its index names here. */
export function compareBodies(c: Comparison, first: Reader, a: Body, second: Reader, b: Body): void {
  const read = <T>(what: string, f: (k: Reader, body: Body) => T, compare: (x: T, y: T) => void) => {
    const had = c.lines.length, x = outcomeOf(() => f(first, a)), y = outcomeOf(() => f(second, b));
    if (sameEnd(c, x, y)) compare((x as { value: T }).value, y.value);
    if (c.lines.length > had) c.lines.splice(had, 0, `the body's ${what}:`);
  };
  read("measures", (k, body) => k.measure(body), (x, y) => c.measures(x, y));
  read("faces, edges and corners", (k, body) => k.topology(body), (x, y) => c.topology(x, y));
  read("surfaces", (k, body) => k.faceSurfaces(body), (x, y) => c.surfaces(x, y));
}

export type Reader = Pick<GeometryKernel, "measure" | "topology" | "faceSurfaces">;

/** How two results of a method are compared, beside the bodies in them, which compareBodies reads. The rules stand in one
 *  file for each family of methods (tests/kernel-gate/families/). */
export type Rule<M extends Method> = (c: Comparison, a: ReturnType<GeometryKernel[M]>, b: ReturnType<GeometryKernel[M]>, args: readonly unknown[]) => void;
export type Rules<M extends Method> = { readonly [K in M]: Rule<K> };

/** The rule of a method that makes one body and names its parts. */
export const made = (c: Comparison, a: { readonly topology: Topology }, b: { readonly topology: Topology }): void => {
  c.fields("the result", a, b);
  c.topology(a.topology, b.topology);
};

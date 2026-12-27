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

import { TOLERANCES } from "../../src/ops/player.js";
import type { Body, BooleanResult, DisplayTessellation, FaceSurface, GeometryKernel, Measures, StepRead, Tessellation, Topology, Vec3 } from "../../src/kernel/types.js";
import type { SliceMethod } from "./methods.js";

/** The numbers compared: how many, how many of them the same bit for bit, and the most of its tolerance one used up. */
export interface Tally {
  values: number;
  identical: number;
  /** 1 is the whole tolerance: above it the values differ. */
  worst: number;
  meshes: number;
  /** Meshes with the same triangles, point by point within the tolerance. */
  sameMeshes: number;
}

export const newTally = (): Tally => ({ values: 0, identical: 0, worst: 0, meshes: 0, sameMeshes: 0 });

const MOST_LINES = 12;
const at = (p: readonly number[]) => `(${p.map((x) => Number(x.toPrecision(9))).join(", ")})`;

export class Comparison {
  readonly lines: string[] = [];
  constructor(readonly tally: Tally = newTally()) {}

  say(line: string): void {
    if (this.lines.length < MOST_LINES) this.lines.push(line);
    else if (this.lines.length === MOST_LINES) this.lines.push("… and more");
  }

  exact(what: string, a: unknown, b: unknown): boolean {
    const same = JSON.stringify(a) === JSON.stringify(b);
    if (!same) this.say(`${what}: ${JSON.stringify(a)}, the second adapter ${JSON.stringify(b)}`);
    return same;
  }

  /** Whether `b` is `a` within `tolerance`, counted. */
  private near(a: number, b: number, tolerance: number): boolean {
    this.tally.values++;
    if (Object.is(a, b)) this.tally.identical++;
    if (Object.is(a, b) || a === b) return true;
    const used = Math.abs(a - b) / tolerance;
    if (!(used <= 1)) return false; // NaN too
    this.tally.worst = Math.max(this.tally.worst, used);
    return true;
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

  /** Two lists of named geometry, place by place: same length, same names, each name at the same place. */
  private named<T extends { readonly index: number; readonly role: string; readonly of?: string }>(what: string, a: readonly T[], b: readonly T[], place: (x: T) => Vec3): void {
    const names = (x: T) => { const { index, role, of } = x, { also, mixed } = x as { also?: readonly string[]; mixed?: true }; return { index, role, of, also, mixed }; };
    if (a.length !== b.length) return void this.say(`${a.length} ${what}s, the second adapter ${b.length}`);
    const far = (p: Vec3, q: Vec3) => p.some((x, i) => !(Math.abs(x - q[i]!) <= TOLERANCES.mm));
    const wrong = a.flatMap((x, i) => (JSON.stringify(names(x)) !== JSON.stringify(names(b[i]!)) || far(place(x), place(b[i]!)) ? [i] : []));
    if (wrong.length) {
      // What the list differs in, in words: another order, or names on other geometry.
      const places = a.every((x, i) => !far(place(x), place(b[i]!)));
      const twin = (x: T) => b.some((y) => y.role === x.role && !far(place(x), place(y)));
      this.say(places ? `${what}s in the same places have other names` : a.every(twin) ? `the ${what}s come in another order` : `${what}s lie elsewhere or have other names`);
      for (const i of wrong) this.say(`${what} ${i}: ${describe(names(a[i]!))} at ${at(place(a[i]!))}, the second adapter ${describe(names(b[i]!))} at ${at(place(b[i]!))}`);
    }
    a.forEach((x, i) => place(x).forEach((v, k) => this.near(v, place(b[i]!)[k]!, TOLERANCES.mm)));
  }

  topology(a: Topology, b: Topology): void {
    this.named("face", a.faces, b.faces, (f) => f.center);
    if (a.faces.length === b.faces.length) a.faces.forEach((f, i) => this.relative(`face ${i} \`${f.role}\`, its normal`, f.normal, b.faces[i]!.normal));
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
    a.forEach((s, i) => this.surface(`face ${i}`, s, b[i]!));
  }

  /** Two meshes of one body: every face's and edge's part of it in the same place, each face's triangles facing the same
   *  way with the same area, about as many triangles, and the same volume enclosed. Two meshers may cut a face into other
   *  triangles; that is counted (`sameMeshes`) and no difference. */
  mesh(a: Tessellation, b: Tessellation, tolerance: number): void {
    this.exact("purpose", a.purpose, b.purpose);
    this.tally.meshes++;
    const faults = [faultOf(a), faultOf(b)];
    if (faults[0] || faults[1]) return void this.say(`the mesh can't be compared: ${faults[0] ?? "nothing wrong"}, the second adapter's: ${faults[1] ?? "nothing wrong"}`);
    // The same OCCT meshes alike. Far fewer triangles are a mesh coarser than was asked for, which nothing below sees.
    const most = Math.max(2, a.indices.length / 3 / 10);
    if (!(Math.abs(a.indices.length - b.indices.length) / 3 <= most)) this.say(`${a.indices.length / 3} triangles, the second adapter ${b.indices.length / 3}`);
    const close = (x: Float32Array, y: Float32Array, t: number) => x.length === y.length && x.every((v, i) => Math.abs(v - y[i]!) <= Math.max(t, 1e-6 * Math.abs(v)));
    const display = a.purpose === "display" && b.purpose === "display";
    if (close(a.positions, b.positions, TOLERANCES.mm) && a.indices.length === b.indices.length && a.indices.every((v, i) => v === b.indices[i]) && (!display || (close((a as DisplayTessellation).normals, (b as DisplayTessellation).normals, 1e-4) && close((a as DisplayTessellation).lines, (b as DisplayTessellation).lines, TOLERANCES.mm)))) this.tally.sameMeshes++;
    // A mesh lies within `tolerance` of its surface, and 32-bit places are off by up to 1e-7 of their size.
    const reach = (p: readonly number[]) => 2 * tolerance + TOLERANCES.mm + 1e-6 * Math.max(...p.map(Math.abs));
    const parts = (what: string, x: readonly { start: number; count: number; middle: Vec3 }[], y: readonly { start: number; count: number; middle: Vec3 }[], point: (m: Tessellation, k: number) => [number, number, number]) => {
      if (!this.exact(`${what}s meshed`, x.length, y.length)) return;
      x.forEach((f, i) => {
        const g = y[i]!;
        this.mm(`meshed ${what} ${i}, its middle`, f.middle, g.middle);
        const p = boxOf(a, f, point), q = boxOf(b, g, point);
        if (!p || !q) return void this.exact(`meshed ${what} ${i}, whether it has a part of the mesh`, !!p, !!q);
        if (!p.every((v, k) => Math.abs(v - q[k]!) <= reach(p))) this.say(`meshed ${what} ${i} spans ${at(p)}, the second adapter's ${at(q)}`);
      });
    };
    parts("face", a.faces.map((f) => ({ ...f, middle: f.center })), b.faces.map((f) => ({ ...f, middle: f.center })), (m, k) => vertex(m.positions, m.indices[k]!));
    if (display) parts("edge", a.edges.map((e) => ({ ...e, middle: e.midpoint })), b.edges.map((e) => ({ ...e, middle: e.midpoint })), (m, k) => vertex((m as DisplayTessellation).lines, k));
    // What a face's triangles add up to as vectors depends on its outline alone, which each mesh meets within `tolerance`:
    // one turned over or missing shows, on whichever face it is.
    if (a.faces.length === b.faces.length) a.faces.forEach((f, i) => {
      const p = facing(a, f), q = facing(b, b.faces[i]!), box = boxOf(a, f, (m, k) => vertex(m.positions, m.indices[k]!));
      if (!box) return;
      const round = 4 * Math.hypot(box[3]! - box[0]!, box[4]! - box[1]!, box[5]! - box[2]!), off = 2 * tolerance * round + 1e-4 * Math.max(1, p[3]!);
      if (!p.every((v, k) => Math.abs(v - q[k]!) <= off)) this.say(`meshed face ${i} faces ${at(p.slice(0, 3))} with ${p[3]!.toPrecision(6)} mm², the second adapter's ${at(q.slice(0, 3))} with ${q[3]!.toPrecision(6)} mm²`);
    });
    const x = enclosed(a), y = enclosed(b);
    if (!(Math.abs(x.volume - y.volume) <= 2 * tolerance * Math.max(x.area, y.area) + 1e-4 * Math.max(1, Math.abs(x.volume)))) this.say(`the mesh encloses ${x.volume.toPrecision(8)} mm³, the second adapter's ${y.volume.toPrecision(8)}`);
  }
}

const describe = (x: { index: number; role: string; of?: string | undefined; also?: readonly string[] | undefined; mixed?: true | undefined }) => `\`${x.role}\`${x.of === undefined ? "" : ` of ${x.of}`}${x.also ? ` with ${x.also.join(", ")}` : ""}${x.mixed ? " (mixed)" : ""}`;
const vertex = (xs: Float32Array, k: number): [number, number, number] => [xs[3 * k]!, xs[3 * k + 1]!, xs[3 * k + 2]!];

/** The box of the points `range` of a mesh holds; null for an empty one. */
function boxOf(m: Tessellation, range: { readonly start: number; readonly count: number }, point: (m: Tessellation, k: number) => [number, number, number]): number[] | null {
  if (!range.count) return null;
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let k = range.start; k < range.start + range.count; k++) {
    point(m, k).forEach((v, d) => {
      box[d] = Math.min(box[d]!, v);
      box[d + 3] = Math.max(box[d + 3]!, v);
    });
  }
  return box;
}

/** Why a mesh can't be read, or null: a place that is no number, a triangle on a point that isn't there, or faces that
 *  don't share out the triangles among them. */
function faultOf(m: Tessellation): string | null {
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
  if (!d.lines.every(Number.isFinite) || d.edges.some((e) => 3 * (e.start + e.count) > d.lines.length)) return "its edges' points are not there";
  return null;
}

/** The sum of a face's triangles as vectors, half the cross product of two sides each, and the sum of their areas. */
function facing(m: Tessellation, f: { readonly start: number; readonly count: number }): number[] {
  const sum = [0, 0, 0, 0];
  for (let i = f.start; i < f.start + f.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k): number[] => vertex(m.positions, m.indices[i + k]!)) as [number[], number[], number[]];
    const u = a.map((v, d) => b[d]! - v), w = a.map((v, d) => c[d]! - v);
    const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
    n.forEach((v, d) => (sum[d]! += v / 2));
    sum[3]! += Math.hypot(...n) / 2;
  }
  return sum;
}

/** A mesh's area and what its triangles enclose, counted from its first point: triangles turned inside out count against it. */
function enclosed(m: Tessellation): { volume: number; area: number } {
  let volume = 0, area = 0;
  if (!m.indices.length) return { volume, area };
  const [ox, oy, oz] = vertex(m.positions, m.indices[0]!);
  for (let i = 0; i < m.indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => { const [x, y, z] = vertex(m.positions, m.indices[i + k]!); return [x - ox, y - oy, z - oz]; }) as [number[], number[], number[]];
    const u = a.map((v, d) => b[d]! - v), w = a.map((v, d) => c[d]! - v);
    const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
    area += Math.hypot(...n) / 2;
    volume += (a[0]! * n[0]! + a[1]! * n[1]! + a[2]! * n[2]!) / 6;
  }
  return { volume, area };
}

export type Outcome<T> = { readonly value: T } | { readonly thrown: unknown };

export function outcomeOf<T>(f: () => T): Outcome<T> {
  try {
    return { value: f() };
  } catch (thrown) {
    return { thrown };
  }
}

/** A failure's sentence as a person reads it on a failed step: the operation, why, and on what. Read by its fields, not
 *  its class: a test may hold another copy of the module that defines KernelFailure. */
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
    if ("thrown" in b) c.exact("the failure", sentence(a.thrown), sentence(b.thrown));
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

type Rule<M extends SliceMethod> = (c: Comparison, a: ReturnType<GeometryKernel[M]>, b: ReturnType<GeometryKernel[M]>, args: readonly unknown[]) => void;

type Made = { readonly body: Body; readonly topology: Topology };
const made = (c: Comparison, a: Made, b: Made) => {
  c.fields("the result", a, b);
  c.topology(a.topology, b.topology);
};

/** How the results of each method are compared, beside the bodies in them, which compareBodies reads. A method that joins
 *  the comparison (step KM2's families) gets its rule here; the harness refuses one without. */
export const RULES: { readonly [M in SliceMethod]: Rule<M> } = {
  primitive: made,
  extrude: made,
  fillet: made,
  boolean: (c, a: BooleanResult, b: BooleanResult) => {
    c.fields("the result", a, b);
    c.exact("whether anything is left", a.body !== null, b.body !== null);
    c.exact("solids", a.pieces, b.pieces);
    c.topology(a.topology, b.topology);
  },
  transform: () => undefined,
  topology: (c, a, b) => c.topology(a, b),
  measure: (c, a, b) => c.measures(a, b),
  faceSurfaces: (c, a, b) => c.surfaces(a, b),
  tessellate: (c, a: Tessellation, b: Tessellation, args) => c.mesh(a, b, typeof args[2] === "number" ? args[2] : 0.01),
  meets: (c, a, b) => void c.exact("whether they meet", a, b),
  facesShare: (c, a, b) => void c.exact("what the faces share", a, b),
  faceStays: (c, a, b) => void c.exact("whether the face stays", a, b),
  readStep: (c, a: StepRead, b: StepRead) => {
    c.exact("faces, edges and points in no body", a.leftOut, b.leftOut);
    if (!c.exact("bodies read", a.shapes.length, b.shapes.length)) return;
    a.shapes.forEach((x, i) => {
      const y = b.shapes[i]!;
      made(c, x, y);
      c.exact(`body ${i}, solid, valid, its entity`, [x.solid, x.valid, x.entity], [y.solid, y.valid, y.entity]);
      // A row-major 3×4 matrix: how it is turned, and in its last column how far it is moved.
      const column = (m: readonly number[], moved: boolean) => m.filter((_, k) => (k % 4 === 3) === moved);
      if (x.location && y.location) {
        c.relative(`body ${i}, how the file turns it`, column(x.location, false), column(y.location, false));
        c.mm(`body ${i}, where the file moves it`, column(x.location, true), column(y.location, true));
      }
      else c.exact(`body ${i}, whether the file places it`, !!x.location, !!y.location);
    });
  },
};

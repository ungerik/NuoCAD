// Finding what a solidcraft document picked on the model (docs/plans/2026-12-28-solidcraft-files.md). Upstream records an
// edge or a face as a point on it, in the component of the feature that uses it, and since format 9 also by a name such as
// `F2:side:l1|F2:top` (feature 2's wall over curve l1, where it meets its top). NuoCAD names the same places as a step and
// a role ("side:l1", "top"), so a pick is looked up by its point on the body as it is rebuilt here, and by its name where the
// point is on nothing or on several. What is found by neither is
// the nearest thing of its kind close by, which the report says, or nothing.

import { applyPoint, IDENTITY_MAT, invertRigid, mulMat, type Mat34 } from "../geom/placement.js";
import type { Vec3 } from "../geom/types.js";
import type { DisplayBody } from "../ops/cadops.js";
import type { Kernel } from "../kernel/kernel.js";
import type { Body, DisplayTessellation } from "../kernel/types.js";

export interface PickRef {
  readonly step: string;
  readonly role: string;
}

export interface Picked {
  readonly ref: PickRef;
  /** How far off it was (mm), where nothing was at the place and only what is nearest was left. */
  readonly off?: number;
}

export interface PickOptions {
  /** The component the point is in, by NuoCAD id. */
  readonly component: string;
  /** Upstream's name of the edge or face. */
  readonly name?: string | undefined;
  /** The body it is on, by its NuoCAD name. */
  readonly body?: string | undefined;
}

/** What the picks read of the design as it stands: DesignOps answers both. */
export interface PickSource {
  displayBodies(): readonly DisplayBody[];
  displayPlacements(): { readonly first: ReadonlyMap<string, Mat34> };
}

/** How far a point may lie from the edge or face it was read on (mm, or as a part of the body's size). */
const ON = 2e-3, ON_PART = 2e-5;
/** How near the triangles and lines of a body run to its curved faces and edges (mm). */
const MESH = 0.01;
/** ON for an edge, which is measured by its lines. */
const ON_EDGE = ON + MESH;
/** How far the last resort looks: a part of the body's size. */
const NEAR_PART = 2e-2;

interface Held {
  readonly mesh: DisplayTessellation;
  readonly box: Box;
  roles?: readonly string[];
  topology?: DisplayBody["topology"];
}
type Box = { readonly min: Vec3; readonly max: Vec3; readonly size: number };

export class Picks {
  /** Per body object, which a step that changes the body replaces. */
  private readonly meshes = new WeakMap<Body, Held>();

  /** `stepOf`: the NuoCAD step a solidcraft feature became, by the feature's id. */
  constructor(private readonly kernel: Kernel, private readonly ops: PickSource, private readonly stepOf: (feature: number) => readonly string[]) {}

  edge(at: Vec3, o: PickOptions): Picked | null {
    return this.find(at, o, ON_EDGE, (b, p) => {
      const { mesh } = this.meshOf(b.body);
      return this.edgesOf(b).map((role, i) => ({ role, d: role === "" ? Infinity : edgeDistance(mesh, i, p) }));
    });
  }

  face(at: Vec3, o: PickOptions): Picked | null {
    return this.find(at, o, ON, (b, p) => {
      const { mesh } = this.meshOf(b.body);
      return (b.topology?.faces ?? []).map((f) => {
        const rough = faceDistance(mesh, f.index, p);
        // A curved face's triangles run beside it: the exact distance decides where they come near.
        const exact = rough < this.meshOf(b.body).box.size * NEAR_PART ? this.kernel.take({ op: "faceNearest", body: b.body, face: f.index, at: p }) : null;
        return { role: f.role, d: exact ? distance(exact.at, p) : rough };
      });
    });
  }

  vertex(at: Vec3, o: PickOptions): Picked | null {
    return this.find(at, o, ON, (b, p) => (b.topology?.vertices ?? []).map((v) => ({ role: v.role, d: distance(v.point, p) })));
  }

  /** The role of each edge of a body in the body's own order, which its triangles and EdgeTopology keep and its topology
   *  does not: the two meet at the edges' midpoints. "" for an edge the topology does not name. */
  edgesOf(b: DisplayBody): readonly string[] {
    const held = this.meshOf(b.body);
    if (held.roles && held.topology === b.topology) return held.roles;
    const left = new Set(b.topology?.edges ?? []);
    held.topology = b.topology;
    return (held.roles = held.mesh.edges.map(({ midpoint }) => {
      let best: { readonly role: string; readonly midpoint: Vec3 } | undefined, d = held.box.size * 1e-6 + 1e-6;
      for (const e of left) {
        const to = distance(e.midpoint, midpoint);
        if (to <= d) [best, d] = [e, to];
      }
      if (best) left.delete(best as never);
      return best?.role ?? "";
    }));
  }

  /** Whether edges of different groups end at the same corner. */
  meet(groups: readonly (readonly PickRef[])[]): boolean {
    if (groups.length < 2) return false;
    const seen: { readonly at: Vec3; readonly group: number }[] = [];
    for (const [group, refs] of groups.entries()) {
      for (const { step, role } of refs) {
        const b = this.ops.displayBodies().find((d) => d.step === step && d.topology?.edges.some((e) => e.role === role));
        if (!b) continue;
        for (const at of edgeEnds(this.meshOf(b.body).mesh, this.edgesOf(b).indexOf(role))) {
          if (seen.some((s) => s.group !== group && distance(s.at, at) <= MESH)) return true;
          seen.push({ at, group });
        }
      }
    }
    return false;
  }

  private find(at: Vec3, o: PickOptions, tolerance: number, measure: (b: DisplayBody, p: Vec3) => { readonly role: string; readonly d: number }[]): Picked | null {
    const first = this.ops.displayPlacements().first;
    const from = first.get(o.component) ?? IDENTITY_MAT;
    const all = this.ops.displayBodies().filter((b) => b.topology);
    const own = all.filter((b) => (b.component ?? "root") === o.component);
    // The body the pick names; else its component's, then any: upstream reads a pick on the feature's own bodies first.
    let nearest: Picked | null = null;
    for (const group of o.body === undefined ? [own, all] : [all.filter((b) => b.name === o.body)]) {
      const found: { b: DisplayBody; role: string; d: number; size: number }[] = [];
      for (const b of group) {
        const p = applyPoint(mulMat(invertRigid(first.get(b.component ?? "root") ?? IDENTITY_MAT), from), at);
        const { box } = this.meshOf(b.body);
        if (outside(box, p) > box.size * NEAR_PART) continue;
        measure(b, p).forEach(({ role, d }) => {
          if (Number.isFinite(d)) found.push({ b, role, d, size: box.size });
        });
      }
      found.sort((x, y) => x.d - y.d);
      const on = found.filter((f) => f.d <= Math.max(tolerance, f.size * ON_PART));
      const byName = o.name === undefined ? [] : this.named(found, o.name);
      const hit = on.length === 1 ? on[0] : (on.find((f) => byName.includes(f)) ?? on[0] ?? byName[0]);
      if (hit) return { ref: { step: hit.b.step, role: hit.role } };
      const close = found.find((f) => f.d <= f.size * NEAR_PART);
      if (close) nearest ??= { ref: { step: close.b.step, role: close.role }, off: close.d };
    }
    return nearest;
  }

  /** Of `found`, those whose role says what upstream's name does. */
  private named<F extends { readonly b: DisplayBody; readonly role: string }>(found: readonly F[], name: string): F[] {
    const want = this.canonical(name);
    if (want === null) return [];
    return found.filter((f) => sameParts(want, f.role.split("|").map((part) => (/^[^:|()]+:/.test(part) && this.isStep(part) ? part : `${f.b.maker}:${part}`))));
  }

  private isStep(part: string): boolean {
    return this.known.has(part.slice(0, part.indexOf(":")));
  }

  /** The steps features became, which a role's prefix can name. */
  readonly known = new Set<string>();

  /** Upstream's name with each `F<n>` as the step it became and its caps by NuoCAD's words; null for a name whose features
   *  are not here. */
  private canonical(name: string): readonly (readonly string[])[] | null {
    const parts = name.split("|").map((part) => {
      const m = /^F(\d+):(.+)$/.exec(part);
      if (!m) return null;
      const cap = /^cap:(high|low)(?::|$)/.exec(m[2]!)?.[1];
      const what = m[2] === "start" || cap === "low" ? "bottom" : m[2] === "end" || cap === "high" ? "top" : m[2]!;
      return this.stepOf(Number(m[1])).map((s) => `${s}:${what}`);
    });
    return parts.every((p): p is string[] => p !== null && p.length > 0) ? parts : null;
  }

  private meshOf(body: Body): Held {
    let got = this.meshes.get(body);
    if (!got) {
      const mesh = this.kernel.take({ op: "tessellate", body, purpose: "display", tolerance: MESH });
      this.meshes.set(body, (got = { mesh, box: boxOf(mesh) }));
    }
    return got;
  }
}

const sameParts = (want: readonly (readonly string[])[], has: readonly string[]): boolean => want.length === has.length && want.every((w) => has.some((h) => w.includes(h)));

const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function boxOf(mesh: DisplayTessellation): Box {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const list of [mesh.positions, mesh.lines]) {
    for (let i = 0; i < list.length; i++) {
      const k = i % 3;
      if (list[i]! < min[k]!) min[k] = list[i]!;
      if (list[i]! > max[k]!) max[k] = list[i]!;
    }
  }
  return { min: min as unknown as Vec3, max: max as unknown as Vec3, size: Math.max(1e-3, Math.hypot(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!) || 0) };
}

const outside = (b: Box, p: Vec3): number => Math.hypot(...[0, 1, 2].map((k) => Math.max(0, b.min[k]! - p[k]!, p[k]! - b.max[k]!)));

/** The two ends of an edge; none for one that closes on itself. */
function edgeEnds(mesh: DisplayTessellation, i: number): Vec3[] {
  const e = mesh.edges[i];
  if (!e?.count) return [];
  const at = (k: number): Vec3 => [mesh.lines[k * 3]!, mesh.lines[k * 3 + 1]!, mesh.lines[k * 3 + 2]!];
  const ends = [at(e.start), at(e.start + e.count - 1)];
  return distance(ends[0]!, ends[1]!) <= MESH ? [] : ends;
}

/** How far `p` is from edge `i` of a tessellated body, by its polyline. */
function edgeDistance(mesh: DisplayTessellation, i: number, p: Vec3): number {
  const e = mesh.edges[i];
  if (!e) return Infinity;
  let best = Infinity;
  for (let k = e.start; k + 1 < e.start + e.count; k += 2) best = Math.min(best, segmentDistance(mesh.lines, k * 3, k * 3 + 3, p));
  return best;
}

function segmentDistance(xyz: Float32Array, a: number, b: number, p: Vec3): number {
  const d = [xyz[b]! - xyz[a]!, xyz[b + 1]! - xyz[a + 1]!, xyz[b + 2]! - xyz[a + 2]!], q = [p[0] - xyz[a]!, p[1] - xyz[a + 1]!, p[2] - xyz[a + 2]!];
  const n = d[0]! ** 2 + d[1]! ** 2 + d[2]! ** 2;
  const t = n > 0 ? Math.min(1, Math.max(0, (d[0]! * q[0]! + d[1]! * q[1]! + d[2]! * q[2]!) / n)) : 0;
  return Math.hypot(q[0]! - t * d[0]!, q[1]! - t * d[1]!, q[2]! - t * d[2]!);
}

/** How far `p` is from face `i` of a tessellated body, by its triangles. */
function faceDistance(mesh: DisplayTessellation, i: number, p: Vec3): number {
  const f = mesh.faces[i];
  if (!f) return Infinity;
  let best = Infinity;
  for (let k = f.start; k < f.start + f.count; k += 3) {
    const [a, b, c] = [0, 1, 2].map((j) => mesh.indices[k + j]! * 3) as [number, number, number];
    best = Math.min(best, triangleDistance(mesh.positions, a, b, c, p));
  }
  return best;
}

function triangleDistance(xyz: Float32Array, a: number, b: number, c: number, p: Vec3): number {
  const at = (i: number): Vec3 => [xyz[i]!, xyz[i + 1]!, xyz[i + 2]!];
  const [A, B, C] = [at(a), at(b), at(c)];
  const sub = (u: Vec3, v: Vec3): Vec3 => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const cross = (u: Vec3, v: Vec3): Vec3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const dot = (u: Vec3, v: Vec3): number => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const n = cross(sub(B, A), sub(C, A)), len = Math.hypot(...n);
  if (len > 0 && [[A, B], [B, C], [C, A]].every(([s, e]) => dot(cross(sub(e!, s!), sub(p, s!)), n) >= 0)) return Math.abs(dot(sub(p, A), n)) / len;
  return Math.min(segmentDistance(xyz, a, b, p), segmentDistance(xyz, b, c, p), segmentDistance(xyz, c, a, p));
}

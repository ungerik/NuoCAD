// The check of a copied component history against the original it copies (step PN6 of "Paste New of moved work, as
// upstream" in docs/plans/2026-11-18-extensions-mesh-assemblies.md; upstream crates/engine/src/cmd/component_clone.rs
// cc 1925-2051, its mesh_distance and material_probe_matches cc 18-73, and Mesh::contains in crates/geom/src/mesh.rs
// 926-1075, at b01cd9515700, MIT OR Apache-2.0). After a copy lands, the design must read as before around it (every
// original step as it built, its history and parameters, its bodies) and the copy must hold every body of the copied
// tree as the original has it: the same volume, area, centre of mass and bounding box, and material at the same places.
//
// Written for every copy of a history: component.paste_new calls it, and A3b's Break Link (a linked component made an
// independent copy, decision 64 on PR #87) is to call it too, keeping a body the copied history does not rebuild as an
// imported body rather than refusing (the caller decides what to do with a refusal; this module only says what failed).

import { unlessStopped } from "../kernel/limits.js";
import type { FoldedStep } from "../log/document.js";
import type { Body, Measures, PrintTessellation, Vec3 } from "../kernel/types.js";
import type { ReplayState, StepResult } from "./replay.js";

/** The reads the geometry check needs (Replayer.measure and .printMesh). */
export interface CopyReads {
  measure(body: Body): Measures;
  printMesh(body: Body, tolerance: number): PrintTessellation;
}

/** The design where the check reads it: the steps on the path (FoldedStep, in log order) and what replay made of them. */
export interface CopySide {
  readonly steps: readonly FoldedStep[];
  readonly state: Pick<ReplayState, "steps" | "bodies" | "parameters">;
}

export interface CopyCheck {
  readonly before: CopySide;
  readonly after: CopySide;
  /** The components of the copied tree (the original's), and those of the copy. */
  readonly tree: ReadonlySet<string>;
  readonly copies: ReadonlySet<string>;
  /** The step that makes, in the copy, the body an original step makes (the copy of the step, or the snapshot that holds
   *  the body); undefined when the copy has none (upstream's clone identity). */
  readonly identity: (maker: string) => string | undefined;
}

/** Upstream's limit on the work of the geometry check: triangles × probes × containment rays charged before any probe
 *  runs, for each copied body on its own. It was 50 million over the whole copy, which refused a component for the number
 *  of its ordinary bodies (seven small spheres); per body it stops only one whose meshes are too fine to check (#33003). */
export const COPY_CHECK_WORK = 200_000_000;

/** What checking one copied body costs at most: 27 probes, up to six replacements each, against the triangles of both
 *  meshes for the distance and the three containment rays (upstream proof_work). */
export function copyCheckWork(trianglesA: number, trianglesB: number): number {
  return (trianglesA + trianglesB) * 27 * 7 * 4;
}

/** A copied step that did not build (upstream "copied feature failed", cc 1963): the refusal, or null when it built (or
 *  was retracted, which a copy of a retracted step is). `what` says which step of the copy it is. */
export function copiedFeatureFailed(made: StepResult | undefined, what: string): string | null {
  if (made && (made.status === "ok" || made.status === "retracted")) return null;
  return `copied feature failed: ${what}: ${made ? (made.error ?? made.status) : "not on the path"}`;
}

/**
 * Why the copy does not reproduce the original, in upstream's words, or null when it does. In upstream's order: an
 * original step's error state changed (cc 1925); a step of the copy failed (cc 1963); the original's history or
 * parameters changed (cc 1975); the copy holds another number of bodies than the copied tree (cc 1985-1998); an
 * original body is gone or changed (cc 1999-2006); a body of the tree has no copy, or one that differs (cc 2007-2052).
 * Each body is compared in its own component's frame: the original in its component, the copy in the copy of it.
 */
export function copyRefusal(c: CopyCheck, reads: CopyReads): string | null {
  const { before, after } = c;
  const was = new Map(before.state.steps.map((r) => [r.stepId, r]));
  const now = new Map(after.state.steps.map((r) => [r.stepId, r]));
  for (const [sid, r] of was) {
    const n = now.get(sid);
    if (!n || n.status !== r.status || n.error !== r.error) return "copy would change an original feature's error state";
  }
  const original = new Set(before.steps.map((s) => s.stepId));
  for (const s of after.steps) {
    if (original.has(s.stepId)) continue;
    const failed = copiedFeatureFailed(now.get(s.stepId), `${s.command} ${s.stepId}`);
    if (failed) return failed;
  }
  const kept = after.steps.filter((s) => original.has(s.stepId));
  if (kept.length !== before.steps.length || kept.some((s, i) => !sameStep(s, before.steps[i]!)) || !sameJson(before.state.parameters, after.state.parameters)) {
    return "copy would change original feature history or parameters";
  }
  const expected = [...before.state.bodies].filter(([, b]) => c.tree.has(b.component));
  const actual = [...after.state.bodies].filter(([, b]) => c.copies.has(b.component));
  if (expected.length !== actual.length) return "copy produced an incomplete or unexpected set of bodies";
  for (const [name, b] of before.state.bodies) {
    const n = after.state.bodies.get(name);
    if (!n || n.maker !== b.maker) return `copy would remove a source body outside its independent history: ${name}`;
    if (n.step !== b.step || n.component !== b.component) return `copy would modify a source body; external destructive dependencies are not supported: ${name}`;
  }
  const byMaker = new Map(actual.map(([, b]) => [b.maker, b.body]));
  for (const [name, b] of expected) {
    const holder = c.identity(b.maker);
    if (holder === undefined) return `body ${name} has no clone identity`;
    const copy = byMaker.get(holder);
    if (!copy) return `copy did not reproduce body ${name}`;
    const differs = bodyDiffers(b.body, copy, reads);
    if (differs === "work") return "geometry verification exceeds copy work limit";
    if (differs !== null) return differs === "geometry" ? `copy geometry differs for body ${name}` : `copy geometry of body ${name} cannot be checked: ${differs.error}`;
  }
  return null;
}

/**
 * Whether `copy` differs from `original` (upstream cc 2008-2052), each in its own frame: null when it reproduces it,
 * `geometry` when a measure or a probe differs, `work` when probing both meshes would take more than COPY_CHECK_WORK, or the reason a body could not be meshed for its probes.
 */
export function bodyDiffers(original: Body, copy: Body, reads: CopyReads): null | "geometry" | "work" | { readonly error: string } {
  if (copy === original) return null;
  const ma = reads.measure(original), mb = reads.measure(copy);
  if (!sameMeasures(ma, mb)) return "geometry";
  // A surface body encloses nothing to probe (and has no closed print mesh): its measures are the whole check.
  if (!ma.closed) return null;
  const tolA = probeTolerance(ma), tolB = probeTolerance(mb);
  let meshA: ProbeMesh, meshB: ProbeMesh;
  try {
    meshA = probeMesh(reads.printMesh(original, tolA));
    meshB = probeMesh(reads.printMesh(copy, tolB));
  } catch (e) {
    unlessStopped(e);
    return { error: e instanceof Error ? e.message : String(e) };
  }
  if (copyCheckWork(meshA.count, meshB.count) > COPY_CHECK_WORK) return "work"; // before any probe runs
  return probesMatch(meshA, meshB, ma.bbox, tolA, tolB) ? null : "geometry";
}

function sameStep(a: FoldedStep, b: FoldedStep): boolean {
  if (a === b) return true;
  return a.stepId === b.stepId && a.command === b.command && a.component === b.component && sameJson(a.params, b.params) && sameJson(a.decided, b.decided);
}

function sameJson(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

const EPS = Number.EPSILON;
const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const distance = (a: Vec3, b: Vec3) => len(sub(a, b));

/** Upstream's measure comparison (cc 2014, 2041-2050): volume and area within 1e-5 of their size (plus one), centre of mass and
 *  both corners of the bounding box within 1e-5 of the box's diagonal (plus one) and the roundoff of their distance
 *  from the origin. Upstream may take a certified prism for a volume that differs (a STEP snapshot's chord bias in its
 *  meshed volume); NuoCAD's volumes are the kernel's exact ones, a snapshot keeps the exact surfaces, so it never needs
 *  to. */
export function sameMeasures(a: Measures, b: Measures): boolean {
  if (a.closed !== b.closed) return false;
  const tolerance = 1e-5 * (1 + distance(a.bbox.max, a.bbox.min)) + 64 * EPS * (len(a.bbox.min) + len(a.bbox.max));
  const near = (x: number | null, y: number | null) => (x === null || y === null ? x === y : Math.abs(x - y) <= 1e-5 * (1 + Math.abs(x)));
  const at = (x: Vec3 | null, y: Vec3 | null) => (x === null || y === null ? x === y : distance(x, y) <= tolerance);
  return near(a.volume_mm3, b.volume_mm3) && near(a.area_mm2, b.area_mm2) && at(a.center_of_mass, b.center_of_mass) && at(a.bbox.min, b.bbox.min) && at(a.bbox.max, b.bbox.max);
}

/** The chord tolerance a body is meshed within for its probes (cc 2016): a thousandth of its size (its bounding box's
 *  diagonal), at least 1e-3 mm. */
export function probeTolerance(m: Measures): number {
  const size = distance(m.bbox.max, m.bbox.min);
  return Math.max(size * 1e-3, 1e-3, size * 1e-6);
}

/** A closed triangle mesh as the probes read it: corners in float64, nine per triangle. */
export interface ProbeMesh {
  readonly corners: Float64Array;
  readonly count: number;
}

export function probeMesh(t: Pick<PrintTessellation, "positions" | "indices">): ProbeMesh {
  const corners = new Float64Array(t.indices.length * 3);
  for (let i = 0; i < t.indices.length; i++) {
    const v = t.indices[i]! * 3;
    corners[i * 3] = t.positions[v]!;
    corners[i * 3 + 1] = t.positions[v + 1]!;
    corners[i * 3 + 2] = t.positions[v + 2]!;
  }
  return { corners, count: t.indices.length / 3 };
}

function corner(m: ProbeMesh, k: number, j: number): Vec3 {
  const o = (k * 3 + j) * 3;
  return [m.corners[o]!, m.corners[o + 1]!, m.corners[o + 2]!];
}

/** The 27 probes (cc 2026-2034): the points at 0.2, 0.5 and 0.8 of the original's bounding box along each axis, where
 *  both meshes must hold material or both void. */
export function probesMatch(a: ProbeMesh, b: ProbeMesh, box: Measures["bbox"], tolA: number, tolB: number): boolean {
  const d = sub(box.max, box.min);
  for (const x of [0.2, 0.5, 0.8]) {
    for (const y of [0.2, 0.5, 0.8]) {
      for (const z of [0.2, 0.5, 0.8]) {
        const p: Vec3 = [box.min[0] + d[0] * x, box.min[1] + d[1] * y, box.min[2] + d[2] * z];
        const roundoff = 64 * EPS * (1 + len(p));
        if (!materialProbeMatches(a, b, p, tolA + roundoff, tolB + roundoff)) return false;
      }
    }
  }
  return true;
}

/** Upstream material_probe_matches (cc 41-73): both meshes hold `point` or neither does; a point one mesh's chords put
 *  on the other side (within both meshes' tolerance of their surfaces) is judged by six points `4 × tolerance` off it
 *  along the axes, which must agree, the ones near either surface left out, and see both material and void. */
export function materialProbeMatches(a: ProbeMesh, b: ProbeMesh, point: Vec3, tolA: number, tolB: number): boolean {
  if (!point.every(Number.isFinite) || !Number.isFinite(tolA) || !Number.isFinite(tolB) || tolA <= 0 || tolB <= 0) return false;
  if (meshContains(a, point) === meshContains(b, point)) return true;
  if (meshDistance(a, point) > tolA || meshDistance(b, point) > tolB) return false;
  const offset = 4 * Math.max(tolA, tolB);
  let material = false, voids = false;
  for (const axis of [0, 1, 2]) {
    for (const sign of [-1, 1]) {
      const q: Vec3 = [point[0] + (axis === 0 ? sign * offset : 0), point[1] + (axis === 1 ? sign * offset : 0), point[2] + (axis === 2 ? sign * offset : 0)];
      if (!q.every(Number.isFinite)) return false;
      if (meshDistance(a, q) <= tolA || meshDistance(b, q) <= tolB) continue;
      const inside = meshContains(a, q);
      if (inside !== meshContains(b, q)) return false;
      material ||= inside;
      voids ||= !inside;
    }
  }
  return material && voids;
}

/** Upstream mesh_distance (cc 18-39): the shortest distance from `point` to the mesh's triangles. */
export function meshDistance(m: ProbeMesh, point: Vec3): number {
  let best = Infinity;
  for (let k = 0; k < m.count; k++) {
    const a = corner(m, k, 0), b = corner(m, k, 1), c = corner(m, k, 2);
    const normal = cross(sub(b, a), sub(c, a));
    const squared = dot(normal, normal);
    const edges: [Vec3, Vec3][] = [[a, b], [b, c], [c, a]];
    let d: number;
    if (squared > 0) {
      const s = dot(sub(point, a), normal) / squared;
      const projected: Vec3 = [point[0] - normal[0] * s, point[1] - normal[1] * s, point[2] - normal[2] * s];
      if (edges.every(([p, q]) => dot(cross(sub(q, p), sub(projected, p)), normal) >= 0)) {
        best = Math.min(best, distance(point, projected));
        continue;
      }
    }
    d = Infinity;
    for (const [p, q] of edges) {
      const e = sub(q, p);
      const ee = dot(e, e);
      const t = ee > 0 ? Math.min(1, Math.max(0, dot(sub(point, p), e) / ee)) : 0;
      d = Math.min(d, distance(point, [p[0] + e[0] * t, p[1] + e[1] * t, p[2] + e[2] * t]));
    }
    best = Math.min(best, d);
  }
  return best;
}

/** Upstream's three containment rays (mesh.rs RAY_DIRS): off every axis and diagonal, so a box's faces and edges are
 *  never run along. */
const RAY_DIRS: readonly Vec3[] = [
  [0.5773, 0.5774, 0.5776],
  [-0.6123, 0.3141, 0.7254],
  [0.2718, -0.8414, 0.4673],
];

/** Upstream Mesh::contains (mesh.rs 993): `p` is inside when at least two of the three rays from it cross the mesh an odd
 *  number of times. */
export function meshContains(m: ProbeMesh, p: Vec3): boolean {
  let odd = 0;
  for (const dir of RAY_DIRS) {
    let n = 0;
    for (let k = 0; k < m.count; k++) if (rayCrosses(corner(m, k, 0), corner(m, k, 1), corner(m, k, 2), p, dir)) n++;
    if (n % 2 === 1) odd++;
  }
  return odd >= 2;
}

/** Upstream ray_crosses (mesh.rs 1048-1063): whether the ray from `o` along `dir` crosses the triangle in front of `o`.
 *  Watertight: each edge's side of the ray is a signed volume, exactly antisymmetric in floating point, and a ray on an
 *  edge's line is put on one side by the edge's endpoints in lexicographic order, so a ray through an edge two
 *  triangles share crosses exactly one of them. A triangle the ray runs along is not crossed. */
function rayCrosses(a: Vec3, b: Vec3, c: Vec3, o: Vec3, dir: Vec3): boolean {
  if (!rayMeetsBox(a, b, c, o, dir)) return false;
  const side = (p: Vec3, q: Vec3) => {
    const v = dot(dir, cross(sub(p, o), sub(q, o)));
    return v !== 0 ? v > 0 : lexLess(p, q);
  };
  const normal = cross(sub(b, a), sub(c, a));
  const along = dot(dir, normal);
  if (along === 0 || !Number.isFinite(along)) return false;
  const s = side(a, b);
  return side(b, c) === s && side(c, a) === s && dot(sub(a, o), normal) / along > 0;
}

/** Whether the ray can reach the triangle's bounding box (upstream certifies it with outward rounding; here the box is
 *  widened by its own roundoff), so a far-off origin's cancellation does not fake a crossing. */
function rayMeetsBox(a: Vec3, b: Vec3, c: Vec3, o: Vec3, dir: Vec3): boolean {
  let lo = 0, hi = Infinity;
  for (let k = 0; k < 3; k++) {
    const pad = 4 * EPS * (Math.abs(a[k]!) + Math.abs(b[k]!) + Math.abs(c[k]!) + Math.abs(o[k]!) + 1);
    const min = Math.min(a[k]!, b[k]!, c[k]!) - pad, max = Math.max(a[k]!, b[k]!, c[k]!) + pad;
    const d = dir[k]!;
    if (d === 0) {
      if (o[k]! < min || o[k]! > max) return false;
      continue;
    }
    let t0 = (min - o[k]!) / d, t1 = (max - o[k]!) / d;
    if (t0 > t1) [t0, t1] = [t1, t0];
    lo = Math.max(lo, t0);
    hi = Math.min(hi, t1);
    if (lo > hi) return false;
  }
  return true;
}

function lexLess(p: Vec3, q: Vec3): boolean {
  return p[0] !== q[0] ? p[0] < q[0] : p[1] !== q[1] ? p[1] < q[1] : p[2] < q[2];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

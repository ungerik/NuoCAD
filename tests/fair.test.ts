// The fairing core (src/kernel/fair.ts), ported from solidcraft at b01cd951 (crates/kernel-solidcore/src/fair.rs) with
// its tests: a plane's (or a line's) control net has zero thin-plate energy, so a bumped net must come back to it exactly,
// its held layers bit for bit as they were, and a tolerance must bound how far any control point moves.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { combinedReport, fairNet, localBasis, MAX_FAIR_POINTS, type ControlNet, type FairOptions } from "../src/kernel/fair.js";
import type { Vec3 } from "../src/kernel/types.js";

/** A clamped uniform knot vector over [0, spans] of degree `degree`. */
function clamped(spans: number, degree: number): number[] {
  return [...Array(degree + 1).fill(0), ...Array.from({ length: spans - 1 }, (_, i) => i + 1), ...Array(degree + 1).fill(spans)];
}

/** The knot average of control point `i`: control points at a + b·ξᵢ describe the affine curve a + b·t exactly. */
function average(knots: readonly number[], degree: number, i: number): number {
  let s = 0;
  for (let r = 1; r <= degree; r++) s += knots[i + r] ?? 0;
  return s / degree;
}

/** The control net (u fastest) of the plane (ξ, η) ↦ a + b·ξ + c·η: zero thin-plate energy. */
function planarNet(ku: number[], kv: number[], degree: [number, number], a: Vec3, b: Vec3, c: Vec3): Vec3[] {
  const cu = ku.length - degree[0] - 1, cv = kv.length - degree[1] - 1;
  const out: Vec3[] = [];
  for (let j = 0; j < cv; j++)
    for (let i = 0; i < cu; i++) {
      const xi = average(ku, degree[0], i), eta = degree[1] === 0 ? 0 : average(kv, degree[1], j);
      out.push([0, 1, 2].map((d) => a[d]! + b[d]! * xi + c[d]! * eta) as unknown as Vec3);
    }
  return out;
}

const net = (degree: [number, number], ku: number[], kv: number[], points: Vec3[]): ControlNet => ({
  degree,
  knots: [ku, kv],
  count: [ku.length - degree[0] - 1, kv.length - degree[1] - 1],
  points,
});
/** A curve as a net one row deep: degree 0 across, knots [0, 1]. */
const curve = (degree: number, knots: number[], points: Vec3[]) => net([degree, 0], knots, [0, 1], points);
const opts = (strength: number, iterations: number, keepEdges: boolean, tolerance: number): FairOptions => ({ strength, iterations, keepEdges, tolerance });
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const worst = (a: readonly Vec3[], b: readonly Vec3[], keep: (k: number) => boolean = () => true) => a.reduce((m, p, k) => (keep(k) ? Math.max(m, dist(p, b[k]!)) : m), 0);
const bump = (points: Vec3[], cu: number, at: [number, number, number][], axis = 2): Vec3[] => {
  const out = points.map((p) => [...p]);
  for (const [i, j, d] of at) out[j * cu + i]![axis]! += d;
  return out as unknown as Vec3[];
};
/** A point of a non-rational B-spline net at (u, v), by the same local basis the energy uses. */
function surfaceAt(n: ControlNet, points: readonly Vec3[], u: number, v: number): Vec3 {
  const [cu, cv] = n.count;
  const basis = (d: 0 | 1, i: number, t: number) => {
    const p = n.degree[d], k = n.knots[d];
    // The closing span from the left at the domain's end.
    const end = k[n.count[d]]!;
    if (t >= end) return i === n.count[d] - 1 ? 1 : 0;
    return localBasis(k.slice(i, i + p + 2), t)[0];
  };
  const out: [number, number, number] = [0, 0, 0];
  for (let j = 0; j < cv; j++)
    for (let i = 0; i < cu; i++) {
      const w = basis(0, i, u) * basis(1, j, v);
      if (!w) continue;
      const p = points[j * cu + i]!;
      out[0] += w * p[0], out[1] += w * p[1], out[2] += w * p[2];
    }
  return out;
}

describe("fairing a control net", () => {
  // Value: protects=a bumped curve fairs back to its line with its ends bit-identical and the energy falling at every step
  // (a_perturbed_curve_is_faired_back_to_its_smooth_shape_and_its_ends_stay_put); fails_when=the Gram matrices, the Newton
  // step or the clamping are wrong; why_new=T5 of the surfaces plan; seam=fairNet; no_claim=OCCT faces (surface-fair.test).
  it("fairs a bumped curve back to its line, the ends held", () => {
    const knots = [0, 0, 0, 0, 1, 3, 5, 9, 9, 9, 9];
    const smooth = planarNet(knots, [0, 1], [3, 0], [-20, 5, 1.5], [4, -2.5, 3], [0, 0, 0]);
    const rough = bump(bump(bump(smooth, 7, [[2, 0, 1.5], [4, 0, -1.25]], 0), 7, [[2, 0, -2], [5, 0, 1.75]], 1), 7, [[2, 0, 3], [3, 0, 2.5]]);
    const far = worst(rough, smooth);
    const { points, report } = fairNet(curve(3, knots, rough), opts(1, 8, false, 100));
    expect(points[0]).toEqual(rough[0]);
    expect(points[6]).toEqual(rough[6]);
    expect(worst(points, smooth)).toBeLessThan(1e-6);
    expect(report.energyBefore).toBeGreaterThan(1e-3);
    expect(report.energyAfter).toBeLessThan(1e-9 * report.energyBefore);
    expect(report.steps).toBe(report.energyTrace.length);
    expect(report.energyTrace.at(-1)).toBe(report.energyAfter);
    for (let k = 1; k < report.energyTrace.length; k++) expect(report.energyTrace[k]!).toBeLessThan(report.energyTrace[k - 1]!);
    expect(Math.abs(report.movement - far)).toBeLessThan(1e-9);
    for (let k = 0; k <= 32; k++) {
      const t = (9 * k) / 32;
      expect(dist(surfaceAt(curve(3, knots, points), points, t, 0), [-20 + 4 * t, 5 - 2.5 * t, 1.5 + 3 * t])).toBeLessThan(1e-6);
    }
  });

  // Value: protects=a half-strength run walks to the same shape, the energy falling at every step
  // (a_half_strength_run_walks_to_the_same_shape_over_its_iterations); fails_when=strength is ignored or a step raises the
  // energy; why_new=T5; seam=fairNet; no_claim=-.
  it("walks to the same shape at half strength", () => {
    const knots = [0, 0, 0, 0, 1, 3, 5, 9, 9, 9, 9];
    const smooth = planarNet(knots, [0, 1], [3, 0], [-20, 5, 1.5], [4, -2.5, 3], [0, 0, 0]);
    const rough = bump(bump(smooth, 7, [[2, 0, 4]]), 7, [[3, 0, 2]], 0);
    const { points, report } = fairNet(curve(3, knots, rough), opts(0.5, 40, false, 100));
    expect(report.energyTrace.length).toBeGreaterThan(4);
    for (let k = 1; k < report.energyTrace.length; k++) expect(report.energyTrace[k]!).toBeLessThan(report.energyTrace[k - 1]!);
    expect(report.energyAfter).toBeLessThan(1e-9 * report.energyBefore);
    expect(points[0]).toEqual(rough[0]);
    expect(dist(points[3]!, smooth[3]!)).toBeLessThan(1e-6);
  });

  // Value: protects=a perturbed bicubic net comes back to its plane with its boundary rows, and with keep_edges its two
  // outer layers, bit-identical (a_perturbed_net_is_faired_back_to_its_plane_with_its_boundary_rows_held);
  // fails_when=the band's width or the interior's layers are wrong; why_new=T5; seam=fairNet; no_claim=-.
  it("fairs a bumped bicubic net back to its plane, the boundary held", () => {
    const ku = clamped(3, 3), kv = clamped(4, 3);
    const cu = ku.length - 4, cv = kv.length - 4;
    const smooth = planarNet(ku, kv, [3, 3], [1, -2, 4], [2, 0.5, -0.25], [-0.5, 1.5, 0.75]);
    const rough = bump(smooth, cu, [[2, 2, 3], [3, 3, -2.5], [1, 4, 1.5], [4, 5, -1]]);
    const { points, report } = fairNet(net([3, 3], ku, kv, rough), opts(1, 6, false, 100));
    const edge = (k: number) => k % cu === 0 || k % cu === cu - 1 || Math.floor(k / cu) === 0 || Math.floor(k / cu) === cv - 1;
    points.forEach((p, k) => { if (edge(k)) expect(p).toEqual(rough[k]); });
    expect(worst(points, smooth)).toBeLessThan(1e-6);
    expect(report.energyAfter).toBeLessThan(1e-9 * report.energyBefore);

    const inner = bump(smooth, cu, [[2, 2, 3], [3, 3, -2.5], [2, 3, 1.5], [3, 2, -1]]);
    const kept = fairNet(net([3, 3], ku, kv, inner), opts(1, 6, true, 100));
    const shell = (k: number) => { const i = k % cu, j = Math.floor(k / cu); return i < 2 || i + 2 >= cu || j < 2 || j + 2 >= cv; };
    kept.points.forEach((p, k) => { if (shell(k)) expect(p).toEqual(inner[k]); });
    expect(worst(kept.points, smooth, (k) => !shell(k))).toBeLessThan(1e-6);
    expect(kept.report.energyAfter).toBeLessThan(kept.report.energyBefore);
  });

  // Value: protects=the tolerance bounds the surface itself, not only its control points (the convex-hull bound of
  // a_faired_geom_surface_stays_within_the_tolerance_of_the_design_and_keeps_its_weights); fails_when=limit() lets a point
  // past the ball; why_new=T5; seam=fairNet; no_claim=weights (OCCT keeps them in the kernel).
  it("keeps the surface within the tolerance of the design", () => {
    const ku = clamped(3, 3), kv = clamped(3, 3);
    const cu = ku.length - 4;
    const smooth = planarNet(ku, kv, [3, 3], [0, 0, 0], [20, 0, 0], [0, 15, 0]);
    const rough = bump(smooth, cu, [[2, 2, 4], [3, 3, -3], [1, 2, 2]]);
    const n = net([3, 3], ku, kv, rough);
    const tolerance = 0.5;
    const { points, report } = fairNet(n, opts(1, 8, false, tolerance));
    let off = 0;
    for (let k = 0; k <= 24; k++) for (let l = 0; l <= 24; l++) off = Math.max(off, dist(surfaceAt(n, rough, (3 * k) / 24, (3 * l) / 24), surfaceAt(n, points, (3 * k) / 24, (3 * l) / 24)));
    expect(report.movement).toBeLessThanOrEqual(tolerance);
    expect(off).toBeLessThanOrEqual(tolerance * (1 + 1e-9));
    expect(off).toBeGreaterThan(0.1);
    expect(report.energyAfter).toBeLessThan(report.energyBefore);
    expect(worst(points, smooth)).toBeLessThan(worst(rough, smooth));
  });

  // Value: protects=other degrees and band shapes: a 5 × 5 quadratic net, a quintic curve and a 3 × 1 net that has no S_vv
  // (a_small_quadratic_net_and_a_quintic_curve_fair_the_same_way, a_net_of_degree_one_across_fairs_along_its_curved_direction_only);
  // fails_when=the band is too narrow or a term beyond the degree is kept; why_new=T5; seam=fairNet; no_claim=-.
  it("fairs a quadratic net, a quintic curve and a net of degree one across", () => {
    const k2 = clamped(3, 2);
    const smooth = planarNet(k2, k2, [2, 2], [0, 0, 0], [12, 1, 0], [-2, 9, 0]);
    const rough = bump(smooth, 5, [[1, 2, 2.5], [2, 2, -1.5], [3, 3, 3], [2, 1, -2]]);
    const q = fairNet(net([2, 2], k2, k2, rough), opts(1, 8, false, 100));
    expect(worst(q.points, smooth)).toBeLessThan(1e-6);
    expect(q.report.energyAfter).toBeLessThan(1e-9 * q.report.energyBefore);

    const k5 = clamped(3, 5);
    const line = planarNet(k5, [0, 1], [5, 0], [-10, 0, 2], [6, 4, -1], [0, 0, 0]);
    const pulled = bump(bump(line, line.length, [[3, 0, 3]], 1), line.length, [[4, 0, -2]]);
    const c = fairNet(curve(5, k5, pulled), opts(1, 8, false, 100));
    expect(worst(c.points, line)).toBeLessThan(1e-6);
    expect(c.points[0]).toEqual(pulled[0]);
    expect(c.points.at(-1)).toEqual(pulled.at(-1));

    const ku = clamped(3, 3), kv = [0, 0, 1, 2, 2];
    const flat = planarNet(ku, kv, [3, 1], [0, 0, 0], [30, 0, 0], [0, 20, 4]);
    const cu = ku.length - 4;
    const bent = bump(flat, cu, [[2, 1, 2], [3, 1, -1]]);
    const o = fairNet(net([3, 1], ku, kv, bent), opts(1, 8, false, 100));
    expect(worst(o.points, flat)).toBeLessThan(1e-6);
    expect(o.report.energyAfter).toBeLessThan(1e-9 * o.report.energyBefore);
  });

  // Value: protects=an already fair curve stays put and a net whose held layers are all of it is left as it is
  // (an_already_fair_curve_is_left_where_it_is, a_face_whose_edges_hold_its_whole_net_is_left_as_it_is); fails_when=a fair
  // input churns or a fully held net errors; why_new=T5; seam=fairNet; no_claim=-.
  it("leaves a fair curve and a fully held net where they are", () => {
    const knots = clamped(4, 3);
    const line = planarNet(knots, [0, 1], [3, 0], [1, 2, 3], [5, -1, 0.5], [0, 0, 0]);
    const f = fairNet(curve(3, knots, line), opts(1, 20, false, 10));
    expect(f.report.energyAfter).toBeLessThanOrEqual(f.report.energyBefore);
    expect(f.report.movement).toBeLessThan(1e-9);

    const k1 = clamped(1, 3);
    const one = bump(planarNet(k1, k1, [3, 3], [0, 0, 0], [20, 0, 0], [0, 15, 0]), 4, [[1, 1, 2]]);
    const held = fairNet(net([3, 3], k1, k1, one), opts(1, 10, true, 1));
    expect(held.moved).toBe(false);
    expect(held.points).toEqual(one);
    expect([held.report.steps, held.report.movement]).toEqual([0, 0]);
    expect(held.report.energyBefore).toBeGreaterThan(0);
    expect(held.report.energyAfter).toBe(held.report.energyBefore);
  });

  // Value: protects=every hostile input is an error, never a NaN or a move (hostile_fairing_inputs_are_refused);
  // fails_when=a check is missing; why_new=T5; seam=fairNet; no_claim=-.
  it("refuses hostile inputs", () => {
    const knots = clamped(3, 3);
    const ctrl: Vec3[] = Array.from({ length: 6 }, (_, i) => [i, i % 2, 0]);
    const ok = opts(1, 4, false, 10);
    for (const s of [0, -0.5, 1.5, NaN, Infinity]) expect(() => fairNet(curve(3, knots, ctrl), opts(s, 4, false, 10))).toThrow(/strength/);
    for (const n of [0, 1001, 2.5]) expect(() => fairNet(curve(3, knots, ctrl), opts(1, n, false, 10))).toThrow(/iterations/);
    for (const t of [0, -1, NaN, Infinity]) expect(() => fairNet(curve(3, knots, ctrl), opts(1, 4, false, t))).toThrow(/tolerance/);
    for (const bad of [NaN, Infinity]) expect(() => fairNet(curve(3, knots, ctrl.map((p, i) => (i === 2 ? [bad, 0, 0] : p))), ok)).toThrow(/finite/);
    expect(() => fairNet({ ...curve(3, knots, ctrl), knots: [knots.slice(0, 9), [0, 1]] }, ok)).toThrow(/knots/);
    expect(() => fairNet(curve(3, [0, 0, 0, 0, 2, 1, 3, 4, 4, 4], ctrl), ok)).toThrow(/decrease/);
    expect(() => fairNet(curve(3, knots.map(() => NaN), ctrl), ok)).toThrow(/finite/);
    expect(() => fairNet({ ...curve(17, clamped(1, 17), Array(18).fill([0, 0, 0])) }, ok)).toThrow(/degree 17/);
    expect(() => fairNet(curve(2, [0, 0, 0, 1, 1, 1], [[0, 0, 0], [5, 2, 0], [10, 0, 1]]), ok)).toThrow(/at least two interior/);
    const flat = [0, 0, 1, 2, 2];
    // A 3 × 3 net: one free point without keep_edges; with it, as for a face (upstream's held_face), nothing moves.
    expect(() => fairNet(net([1, 1], flat, flat, Array(9).fill([0, 0, 0])), opts(1, 4, false, 1))).toThrow(/at least two interior/);
    expect(fairNet(net([1, 1], flat, flat, Array(9).fill([0, 0, 0])), opts(1, 4, true, 1)).moved).toBe(false);
    const big = Array.from({ length: 129 }, (_, i) => i / 128);
    const wide = [0, ...big, 1];
    expect(() => fairNet(net([1, 1], wide, wide, Array(129 * 129).fill([0, 0, 0])), ok)).toThrow(new RegExp(`at most ${MAX_FAIR_POINTS}`));
    const odd = [0, 0, 0, 0, 0.5, 0.5, 0.5, 1, 1, 1];
    expect(() => fairNet(curve(3, odd, Array.from({ length: 6 }, (_, i) => [i, 0, 1] as Vec3)), ok)).toThrow(/singular/);
  });

  // Value: protects=several faces report as one, the way upstream's fair_faces sums them; fails_when=the trace of a face
  // that stopped early drops out; why_new=T5; seam=combinedReport; no_claim=-.
  it("sums several faces' reports", () => {
    const r = combinedReport([
      { energyBefore: 10, energyAfter: 2, steps: 2, movement: 0.5, energyTrace: [5, 2] },
      { energyBefore: 4, energyAfter: 1, steps: 1, movement: 0.25, energyTrace: [1] },
    ]);
    expect(r).toEqual({ energyBefore: 14, energyAfter: 3, steps: 2, movement: 0.5, energyTrace: [6, 3] });
  });

  // Value: protects=the commands and the kernel module fair alike: these are the numbers that the Rust copy of the fairing
  // (kernel/geom/src/fair.rs) is held to as well; fails_when=one of the two changes alone; why_new=the fairing exists
  // twice from step KM2 of the kernel plan on; seam=fairNet; no_claim=OCCT faces.
  it("fairs the nets of the shared vectors as the kernel module does", () => {
    const cases = JSON.parse(readFileSync(new URL("../kernel/geom/vectors/fair.json", import.meta.url), "utf8")) as { name: string; net: ControlNet; options: FairOptions; fair: ReturnType<typeof fairNet> }[];
    expect(cases.length).toBeGreaterThan(5);
    for (const { name, net, options, fair } of cases) {
      const { points, report, moved } = fairNet(net, options);
      expect([moved, report.steps, report.energyTrace.length], name).toEqual([fair.moved, fair.report.steps, fair.report.energyTrace.length]);
      expect(worst(points, fair.points), name).toBeLessThan(1e-9);
      expect(Math.abs(report.energyAfter - fair.report.energyAfter), name).toBeLessThan(1e-9 * (1 + report.energyBefore));
      expect(Math.abs(report.movement - fair.report.movement), name).toBeLessThan(1e-9);
    }
  });
});

// The bounds that document.certify_geometry, inspect.curvature_map and inspect.draft stand on (src/ops/bounds): what they
// say of a whole box of a surface has to be true of every point of it. Held against the kernel's own points and against
// shapes whose answer is known by hand.

import { beforeAll, describe, expect, it } from "vitest";
import type { FaceNet, NamedBody, Vec3 } from "../src/kernel/types.js";
import { cross, dist3, dot } from "../src/geom/vec3.js";
import { offset, range, rolled, seam, tightest, type Verdict } from "../src/ops/bounds/claims.js";
import { cosine, exactly, hull, jDot, middle, minus, over, plus, root, sine, squared, times, vFixed, type Iv } from "../src/ops/bounds/interval.js";
import { boxJets, outOf, surfaceOver } from "../src/ops/bounds/surface.js";
import { trimOf } from "../src/ops/bounds/trim.js";
import { expectClose, kernel } from "./support.js";

const at = (origin: Vec3, x: Vec3 = [1, 0, 0], y: Vec3 = [0, 1, 0]) => ({ origin, xDir: x, yDir: y, normal: cross(x, y) });
const holds = (i: Iv, x: number, slack = 1e-9) => i[0] <= x + slack && i[1] >= x - slack;
/** A run of numbers that is the same each time. */
function steady(seed: number) { let s = seed; return () => (s = (s * 16807) % 2147483647) / 2147483647; }

const named = (b: NamedBody) => ({ body: b.body, faceRoles: b.topology.faces.map((f) => f.role) });
/** Two cylinders across each other, Ø20 and Ø12, joined, with a 1 mm round where they meet: its surface is rational patches. */
function crossed(r = 1) {
  const rod = (radius: number, height: number, frame: ReturnType<typeof at>) => kernel.take({ op: "primitive", solid: { kind: "cylinder", radius, height }, frame });
  const a = rod(10, 60, at([0, 0, -30])), b = rod(6, 30, at([0, 0, 0], [0, 1, 0], [0, 0, 1]));
  const tee = kernel.take({ op: "boolean", operation: "join", target: named(a), tools: [{ body: b.body, faceRoles: b.topology.faces.map((f) => `b ${f.role}`) }] });
  const where = kernel.take({ op: "edgeShapes", body: tee.body! }).filter((e) => e.kind !== "line" && e.kind !== "circle").map((e) => e.mid);
  return { where, tee, round: kernel.take({ op: "fillet", body: tee.body!, edges: where, radius: r }) };
}

describe("intervals", () => {
  it("hold what they are made of, rounding included", () => {
    const next = steady(7), pick = (): Iv => { const a = next() * 20 - 10, b = next() * 20 - 10; return [Math.min(a, b), Math.max(a, b)]; }, inside = (i: Iv) => i[0] + (i[1] - i[0]) * next();
    for (let k = 0; k < 4000; k++) {
      const a = pick(), b = pick(), x = inside(a), y = inside(b);
      expect(holds(plus(a, b), x + y, 0) && holds(minus(a, b), x - y, 0) && holds(times(a, b), x * y, 0) && holds(squared(a), x * x, 0) && holds(hull(a, b), x, 0)).toBe(true);
      expect(holds(cosine(a), Math.cos(x), 0) && holds(sine(a), Math.sin(x), 0)).toBe(true);
      if (x > 0) expect(holds(root(a), Math.sqrt(x), 0)).toBe(true);
      if (b[0] > 0 || b[1] < 0) expect(holds(over(a, b), x / y, 0)).toBe(true);
    }
    // Dividing by what may be nothing says nothing, and no more.
    expect(over([1, 1], [-1, 1])).toEqual([-Infinity, Infinity]);
    expect(cosine([0, 7])).toEqual([-1, 1]);
  });
});

describe("surfaces over a box", () => {
  let nets: readonly FaceNet[], places: readonly (readonly { at: Vec3; bends: readonly [number, number] }[])[];
  beforeAll(() => {
    const { round } = crossed();
    nets = kernel.take({ op: "faceNets", body: round.body, faces: "all" });
    places = kernel.take({ op: "sampleFaces", body: round.body, faces: round.topology.faces.map((_, k) => k), across: 9 });
  });

  it("hold points, normals and slopes of every box they are asked for", () => {
    const next = steady(11);
    let looked = 0;
    const wrong: string[] = [];
    for (const net of nets) {
      const s = surfaceOver(net);
      if (!s) continue;
      for (const [cu, cv] of s.cells) for (let k = 0; k < 12; k++) {
        const size = 10 ** (-3 * next()), part = (c: Iv): Iv => { const w = (c[1] - c[0]) * size, a = c[0] + (c[1] - c[0] - w) * next(); return [a, a + w]; };
        const u = part(cu), v = part(cv), box = s.at(...(boxJets([u, v]) as [never, never]));
        for (let m = 0; m < 4; m++) {
          const x = u[0] + (u[1] - u[0]) * next(), y = v[0] + (v[1] - v[0]) * next(), p = s.at(...(boxJets([exactly(x), exactly(y)]) as [never, never]));
          for (let c = 0; c < 3; c++) if (!holds(box.s[c]!.v, middle(p.s[c]!.v)) || !holds(box.n[c]!.v, middle(p.n[c]!.v))) wrong.push(`${net.kind} at ${x}, ${y} in ${u} × ${v}`);
          looked++;
        }
        // The slope told for the box takes one corner to the other.
        const ends = [s.at(...(boxJets([exactly(u[0]), exactly(v[0])]) as [never, never])), s.at(...(boxJets([exactly(u[1]), exactly(v[0])]) as [never, never]))];
        if (box.smooth) for (let c = 0; c < 3; c++) expect(holds(plus(ends[0]!.s[c]!.v, times(box.s[c]!.d[0]!, [u[1] - u[0], u[1] - u[0]])), ends[1]!.s[c]!.v[0], 1e-7)).toBe(true);
      }
    }
    expect(wrong).toEqual([]);
    expect(looked).toBeGreaterThan(400);
  });

  it("are the kernel's own faces: its points lie on them, and its normals are theirs", () => {
    for (const [k, net] of nets.entries()) {
      for (const p of places[k]!) {
        const off = outOf(net, vFixed(p.at, 1));
        if (off) expect(Math.max(Math.abs(off.v[0]), Math.abs(off.v[1]))).toBeLessThan(1e-6);
      }
      // No point of the face reaches further along x than its bound, and the bound is no further out than 1 µm.
      const r = range(net, 1e-3, 20_000, (q) => jDot(q.s, vFixed([1, 0, 0], 2)))!;
      for (const p of places[k]!) { expect(p.at[0]).toBeLessThanOrEqual(r.max[1] + 1e-7); expect(p.at[0]).toBeGreaterThanOrEqual(r.min[0] - 1e-7); }
      expect(r.max[1] - r.max[0]).toBeLessThan(2e-3);
      expect(dot(r.most_at!, [1, 0, 0])).toBeCloseTo(r.max[0], 2);
    }
  });

  it("know what of a round surface's parameters a face takes up", () => {
    const next = steady(3), rod = kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 10, height: 20 }, frame: at([0, 0, 0]) }), disc = kernel.take({ op: "faceNets", body: rod.body, faces: "all" }).find((n) => n.kind === "plane")!;
    const where = trimOf(disc)!, wrong: string[] = [];
    // A line along u from the first of these passes exactly where the circle closes.
    for (const [box, is] of [[[[-1, 1], [-1, 1]], "in"], [[[-10, 10], [-10, 10]], "middle"], [[[9, 10], [9, 10]], "out"]] as const) expect(where(box)).toBe(is);
    for (let k = 0; k < 3000; k++) {
      const size = 10 ** (-4 * next()), u = next() * 20 - 10, v = k % 3 ? next() * 20 - 10 : 0, box: [Iv, Iv] = [[u, u + size], [v - size / 2, v + size / 2]], r = Math.hypot(u + size / 2, v), says = where(box);
      const far = Math.max(...box[0].flatMap((x) => box[1].map((y) => Math.hypot(x, y)))), near = Math.hypot(box[0][0] > 0 ? box[0][0] : Math.max(0, -box[0][1]), box[1][0] > 0 ? box[1][0] : Math.max(0, -box[1][1]));
      if ((says === "in" && far > 10 + 1e-9) || (says === "out" && near < 10 - 1e-9) || (says === "middle" && r > 10 + 1e-9) || (far < 8 && says !== "in") || (near > 12 && says !== "out")) wrong.push(`${says}: ${JSON.stringify(box)}`);
    }
    expect(wrong).toEqual([]);
  });

  it("bound how tightly a face bends from both sides", () => {
    const round = nets.findIndex((n) => n.patches.length > 0);
    expect(round).toBeGreaterThanOrEqual(0);
    for (const [k, net] of nets.entries()) for (const side of ["hollow", "bulging"] as const) {
      const t = tightest(net, side, 0.05, 3000)!, seen = Math.max(0, ...places[k]!.map((p) => (side === "hollow" ? p.bends[0] : -p.bends[1])));
      if (!t.radius) { expect(seen).toBeLessThan(1e-6); continue; }
      // No place the kernel sees bends more tightly than the bound allows.
      if (seen > 1e-6) expect(1 / seen).toBeGreaterThanOrEqual(t.radius[0] * (1 - 1e-6));
    }
    // Asked only whether it is tighter than 0.9 mm anywhere, the bounds say no for certain.
    expect(tightest(nets[round]!, "hollow", 0.05, 20_000, 0.9)!.radius![0]).toBeGreaterThan(0.9 - 1e-9);
  });
});

describe("what is claimed of a surface", () => {
  const says = (v: Verdict | null, outcome: string, least: number, most: number | null) => {
    expect(v!.outcome).toBe(outcome);
    expect(v!.lower).toBeLessThanOrEqual(least + 1e-9);
    if (most !== null) expect(v!.upper!).toBeLessThanOrEqual(most);
    if (v!.upper !== null) expect(v!.upper).toBeGreaterThanOrEqual(v!.lower);
  };

  it("proves a rolled ball's radius within the tolerance and disproves one that is off by more", () => {
    const { round } = crossed(), net = kernel.take({ op: "faceNets", body: round.body, faces: "all" }).find((n) => n.patches.length)!;
    says(rolled(net, 1, 0.01, 20_000), "proven", 0.01, 0.01);
    for (const wrong of [0.9, 1.1]) {
      const v = rolled(net, wrong, 0.01, 20_000);
      says(v, "disproven", 0.11, null);
      expect(v.lower).toBeGreaterThan(0.01);
      expect(v.at).not.toBeNull();
    }
    // Too little work to tell is told as that, never as proven.
    const short = rolled(net, 1, 1e-3, 200);
    expect(short.outcome).toBe("indeterminate");
    expect(short.open.length).toBeGreaterThan(0);
    expect(short.share).toBeLessThan(1);
  });

  it("knows a cylinder's radius and a flat face by their forms, without bounds", () => {
    const rod = kernel.take({ op: "primitive", solid: { kind: "cylinder", radius: 5, height: 20 }, frame: at([0, 0, 0]) }), nets = kernel.take({ op: "faceNets", body: rod.body, faces: "all" });
    const side = nets.find((n) => n.kind === "cylinder")!, flat = nets.find((n) => n.kind === "plane")!;
    expect(rolled(side, 5, 1e-6, 10)).toMatchObject({ outcome: "proven", method: "closed_form" });
    expect(rolled(side, 5.1, 1e-3, 10)).toMatchObject({ outcome: "disproven", method: "closed_form" });
    expect(rolled(flat, 5, 1e-3, 10).outcome).toBe("disproven");
  });

  it("measures an offset, and sees one that leans by less than samples would be trusted with", () => {
    const plate = (z: number, lean: number) => { const c = Math.cos(lean), s = Math.sin(lean); return kernel.take({ op: "primitive", solid: { kind: "box", size: [100, 20, 1] }, frame: at([0, 0, z], [c, 0, s]) }); };
    const top = (b: NamedBody) => kernel.take({ op: "faceNets", body: b.body, faces: "all" })[b.topology.faces.findIndex((f) => f.role === "+z")]!;
    const low = top(plate(0, 0)), high = top(plate(3, 0)), leaning = top(plate(3, 2e-4));
    says(offset(high, low, 3, 1e-6, 1000), "proven", 1e-6, 1e-6);
    // 100 mm at 0.0002 rad: 0.02 mm out at the far end.
    says(offset(leaning, low, 3, 0.03, 5000), "proven", 0.021, 0.03);
    const off = offset(leaning, low, 3, 0.01, 5000)!;
    expect(off.outcome).toBe("disproven");
    expect(off.lower).toBeGreaterThan(0.01);
    expect(off.lower).toBeLessThan(0.0201);
    expect(offset(high, low, -3, 1e-3, 1000)!.outcome).toBe("disproven");
  });

  it("proves that two faces close along their edge, and how they meet", () => {
    const { round, tee, where } = crossed();
    const seams = (body: NamedBody["body"], angle: number) => {
      const nets = kernel.take({ op: "faceNets", body, faces: "all" });
      return kernel.take({ op: "edgeShapes", body }).flatMap((e, k) => {
        const on = [...new Set(e.faces)];
        if (on.length !== 2) return [];
        const sides = on.map((f) => ({ surface: surfaceOver(nets[f]!)!, pieces: nets[f]!.borders.find((b) => b.edge === k)!.pieces }));
        return [{ mid: e.mid, ...seam(sides[0]!, sides[1]!, { gap: 0.01, angle }, 20_000) }];
      });
    };
    const rounded = seams(round.body, 0.5);
    expect(rounded.every((s) => s.gap.outcome === "proven")).toBe(true);
    // Both borders of the round run on smoothly; the rods' ends do not.
    expect(rounded.filter((s) => s.angle.outcome === "proven").length).toBeGreaterThanOrEqual(2);
    expect(rounded.filter((s) => s.angle.outcome === "disproven").length).toBeGreaterThanOrEqual(3);
    // Where the rods met before the round, the corner is sharp all along, and a place on it is named.
    const sharp = seams(tee.body!, 0.5).filter((s) => where.some((w) => dist3(w, s.mid) < 1e-6));
    expect(sharp.length).toBeGreaterThan(0);
    for (const s of sharp) { expect(s.gap.outcome).toBe("proven"); expect(s.angle.outcome).toBe("disproven"); expect(s.angle.lower).toBeGreaterThan(30); expectClose(Math.hypot(s.angle.at![0], s.angle.at![1]), 10, 1e-4); }
  });
});

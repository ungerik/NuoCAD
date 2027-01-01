// The kernel's sweep along a path in space (the kernel's sweepPath), against upstream's oracles in
// crates/kernel-solidcore/src/sweep_path.rs and smlib_sweeps_tests.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e; round
// sharp corners, against the volumes upstream's app gives at 0b976da3bc2406ccde5b057f049805e1a13a8ab6.

import type { AnswerOf, RequestOf } from "../src/kernel/kernel.js";
import { describe, expect, it } from "vitest";
import type { Frame, ProfileLoop, SpacePiece, SweepSection, Vec3 } from "../src/kernel/types.js";
import { KernelFailure } from "../src/kernel/types.js";
import { pieceEnd, pieceLength, pieceStart } from "../src/kernel/spacePath.js";
import { chainPath, type PathCurve } from "../src/ops/spacePath.js";
import { kernel } from "./support.js";

const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };

const line = (from: Vec3, to: Vec3, curveId = "p"): SpacePiece => ({ kind: "line", from, to, curveId });
const circle = (r: number, curveId = "c"): ProfileLoop => ({ segments: [{ kind: "circle", center: [0, 0], r, curveId }] });
const square = (h: number, id = "q"): ProfileLoop => {
  const c: [number, number][] = [[-h, -h], [h, -h], [h, h], [-h, h]];
  return { segments: c.map((p, i) => ({ kind: "line" as const, from: p, to: c[(i + 1) % 4]!, curveId: `${id}${i + 1}` })) };
};
const on = (frame: Frame, outer: ProfileLoop, holes: ProfileLoop[] = []): SweepSection => ({ frame, outer, holes });
const volume = (b: AnswerOf<RequestOf<"sweepPath">>) => kernel.take({ op: "measure", body: b.body }).volume_mm3!;
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

describe("sweepPath", () => {
  it("sweeps a circle round an L with a mitred corner (SP:387 sweeps_along_3d_paths)", () => {
    const path = { pieces: [line([0, 0, 0], [0, 0, 20], "a"), line([0, 0, 20], [20, 0, 20], "b")] };
    const made = kernel.take({ op: "sweepPath", section: on(XY, circle(2)), path, orientation: "perpendicular" });
    expect(rel(volume(made), Math.PI * 4 * 40)).toBeLessThan(1e-9);
    const roles = made.topology.faces.map((f) => f.role).sort();
    expect(roles).toEqual(["end", "side:c", "side:c#2", "start"]);
    const m = kernel.take({ op: "measure", body: made.body });
    expect(m.bbox.min.map((x) => +x.toFixed(6))).toEqual([-2, -2, 0]);
    expect(m.bbox.max.map((x) => +x.toFixed(6))).toEqual([20, 2, 22]);
  });

  it("cuts the section's holes from it (SP:387: a ±3 square with a ±1 hole round the L)", () => {
    const path = { pieces: [line([0, 0, 0], [0, 0, 20]), line([0, 0, 20], [20, 0, 20])] };
    const made = kernel.take({ op: "sweepPath", section: on(XY, square(3), [square(1, "h")]), path, orientation: "perpendicular" });
    expect(rel(volume(made), 32 * 40)).toBeLessThan(1e-9);
    const roles = new Set(made.topology.faces.map((f) => f.role.replace(/#\d+$/, "")));
    expect([...roles].sort()).toEqual(["end", "side:h1", "side:h2", "side:h3", "side:h4", "side:q1", "side:q2", "side:q3", "side:q4", "start"]);
  });

  it("follows an exact arc (4π·10π for a quarter of radius 20, upstream sketch_3d_frame_tests.rs:495)", () => {
    const arc: SpacePiece = { kind: "arc", center: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], radius: 20, start: 0, end: 90, curveId: "a" };
    const frame: Frame = { origin: [20, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
    const made = kernel.take({ op: "sweepPath", section: on(frame, circle(2)), path: { pieces: [arc] }, orientation: "perpendicular" });
    expect(rel(volume(made), 4 * Math.PI * 10 * Math.PI)).toBeLessThan(1e-6);
  });

  it("closes round a closed path with no caps (a torus, upstream tests.rs:5400)", () => {
    const ring: SpacePiece = { kind: "arc", center: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], radius: 10, start: 0, end: 360, curveId: "r" };
    const frame: Frame = { origin: [10, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
    const made = kernel.take({ op: "sweepPath", section: on(frame, circle(2)), path: { pieces: [ring] }, orientation: "perpendicular" });
    expect(rel(volume(made), 2 * Math.PI ** 2 * 10 * 4)).toBeLessThan(1e-6);
    expect(made.topology.faces.map((f) => f.role)).toEqual(["side:c"]);
  });

  it("uses a section drawn part-way along the path where it lies (smlib_sweeps_tests.rs:726)", () => {
    const path = { pieces: [line([0, 0, 0], [0, 0, 20]), line([0, 0, 20], [20, 0, 20])] };
    const mid: Frame = { ...XY, origin: [0, 0, 10] };
    const made = kernel.take({ op: "sweepPath", section: on(mid, circle(2)), path, orientation: "perpendicular" });
    expect(rel(volume(made), Math.PI * 4 * 40)).toBeLessThan(1e-9);
    expect(kernel.take({ op: "measure", body: made.body }).bbox.min[2]).toBeCloseTo(0, 6);
  });

  it("meets a slanted section at every mitre (SP:427 a_slanted_profile_meets_itself_at_every_mitre)", () => {
    const points: Vec3[] = Array.from({ length: 21 }, (_, i) => [10 * Math.sin(0.2 * i), 0, i]);
    const pieces = points.slice(1).map((p, i) => line(points[i]!, p, `s${i}`));
    const lengths = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i]![0], p[2] - points[i]![2])), length = lengths.reduce((a, b) => a + b);
    // The section lies on XY, at a slant to the first piece.
    const slant = 1 / lengths[0]!, made = kernel.take({ op: "sweepPath", section: on(XY, square(2)), path: { pieces }, orientation: "perpendicular" });
    expect(rel(volume(made), 16 * slant * length)).toBeLessThan(1e-6);
    const roles = made.topology.faces.map((f) => f.role);
    expect(roles.filter((r) => r === "start")).toHaveLength(1);
    expect(roles.filter((r) => r === "end")).toHaveLength(1);
    expect(roles.every((r) => r === "start" || r === "end" || r.startsWith("side:q"))).toBe(true);
    // Square to the path: the section's area times the path's length.
    const t = points[1]!, across: Frame = { origin: [0, 0, 0], xDir: [t[2] * slant, 0, -t[0] * slant], yDir: [0, 1, 0], normal: [t[0] * slant, 0, t[2] * slant] };
    expect(rel(volume(kernel.take({ op: "sweepPath", section: on(across, square(2)), path: { pieces }, orientation: "perpendicular" })), 16 * length)).toBeLessThan(1e-5);
  });

  it("keeps a parallel section square to its normal (orientation parallel, sweep_options_tests.rs:131)", () => {
    const made = kernel.take({ op: "sweepPath", section: on(XY, square(5)), path: { pieces: [line([0, 0, 0], [20, 0, 40])] }, orientation: "parallel" });
    expect(rel(volume(made), 4000)).toBeLessThan(1e-9);
    const m = kernel.take({ op: "measure", body: made.body });
    expect(m.bbox.min[2]).toBeCloseTo(0, 6);
    expect(m.bbox.max[2]).toBeCloseTo(40, 6);
    // Round a corner too: the section's area times the height.
    const bent = kernel.take({ op: "sweepPath", section: on(XY, square(5)), path: { pieces: [line([0, 0, 0], [20, 0, 40], "a"), line([20, 0, 40], [0, 0, 80], "b")] }, orientation: "parallel" });
    expect(rel(volume(bent), 8000)).toBeLessThan(1e-9);
    expect(kernel.take({ op: "measure", body: bent.body }).bbox.max[2]).toBeCloseTo(80, 6);
  });

  it("refuses a parallel sweep along a path that turns into the section's plane (SP:557)", () => {
    const quarter: SpacePiece = { kind: "arc", center: [30, 0, 0], x: [-1, 0, 0], y: [0, 0, 1], radius: 30, start: 0, end: 90, curveId: "a" };
    expect(() => kernel.take({ op: "sweepPath", section: on(XY, square(3)), path: { pieces: [quarter] }, orientation: "parallel" })).toThrow(/kept parallel, the profile would lie along the sweep path/);
    const eighth: SpacePiece = { ...quarter, end: 45 };
    const made = kernel.take({ op: "sweepPath", section: on(XY, square(3)), path: { pieces: [eighth] }, orientation: "parallel" });
    expect(rel(volume(made), 36 * 30 * Math.sin(Math.PI / 4))).toBeLessThan(5e-3);
  });

  it("follows a direction along a quarter circle (SP:590 direction_orientation_follows_the_vector)", () => {
    const quarter: SpacePiece = { kind: "arc", center: [30, 0, 0], x: [-1, 0, 0], y: [0, 0, 1], radius: 30, start: 0, end: 90, curveId: "a" };
    const made = kernel.take({ op: "sweepPath", section: on(XY, square(3)), path: { pieces: [quarter] }, orientation: { direction: [0, 1, 0] } });
    expect(rel(volume(made), 36 * ((30 * Math.PI) / 2))).toBeLessThan(5e-3);
    const m = kernel.take({ op: "measure", body: made.body });
    expect(Math.max(Math.abs(m.bbox.min[1]), Math.abs(m.bbox.max[1]))).toBeLessThanOrEqual(3 + 1e-6);
    expect(() => kernel.take({ op: "sweepPath", section: on(XY, square(3)), path: { pieces: [line([0, 0, 0], [0, 0, 40])] }, orientation: { direction: [0, 0, 1] } })).toThrow(/runs along the orientation direction/);
    expect(() => kernel.take({ op: "sweepPath", section: on(XY, square(3)), path: { pieces: [quarter] }, orientation: { direction: [0, 0, 0] } })).toThrow(/non-zero vector/);
  });

  it("follows a cubic Bézier piece (smlib_sweeps_tests.rs:647: a 4 × 4 square along a cubic on XZ)", () => {
    const cubic: SpacePiece = { kind: "bezier", points: [[0, 0, 0], [0, 0, 20], [20, 0, 20], [20, 0, 40]], curveId: "s" };
    const made = kernel.take({ op: "sweepPath", section: on(XY, square(2)), path: { pieces: [cubic] }, orientation: "perpendicular" });
    expect(rel(volume(made), 16 * 46.220575543)).toBeLessThan(1e-3);
  });

  it("refuses a section along the path where it starts, an empty path and a piece of no length", () => {
    const xz: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
    expect(() => kernel.take({ op: "sweepPath", section: on(xz, square(2)), path: { pieces: [line([0, 0, 0], [0, 0, 20])] }, orientation: "perpendicular" })).toThrow(/the profile lies along the path where the sweep starts/);
    expect(() => kernel.take({ op: "sweepPath", section: on(XY, square(2)), path: { pieces: [] }, orientation: "perpendicular" })).toThrow(KernelFailure);
    expect(() => kernel.take({ op: "sweepPath", section: on(XY, square(2)), path: { pieces: [line([0, 0, 0], [0, 0, 0])] }, orientation: "perpendicular" })).toThrow(/a path segment has no direction/);
    expect(() => kernel.take({ op: "sweepPath", section: on(XY, square(2)), path: { pieces: [line([0, 0, 0], [0, 0, Number.NaN])] }, orientation: "perpendicular" })).toThrow(/finite/);
  });

  it("names the walls with the section's own rule (a pipe's side and inner)", () => {
    const pipe: SweepSection = { frame: XY, outer: circle(5, "side"), holes: [circle(3, "inner")], wallRole: { before: "", after: "" } };
    const made = kernel.take({ op: "sweepPath", section: pipe, path: { pieces: [line([0, 0, 0], [0, 0, 50])] }, orientation: "perpendicular" });
    expect(rel(volume(made), Math.PI * 16 * 50)).toBeLessThan(1e-9);
    expect(made.topology.faces.map((f) => f.role).sort()).toEqual(["end", "inner", "side", "start"]);
  });
});

describe("sweepPath round sharp corners", () => {
  type P2 = [number, number];
  /** Lines and arcs on XZ, from the first point on: a point is the end of a line, two are what an arc runs through. */
  const route = (from: P2, ...to: (P2 | [P2, P2])[]): SpacePiece[] => {
    let at = from;
    return to.map((next, i) => {
      const a = at, curveId = `p${i + 1}`;
      if (typeof next[0] === "number") return { kind: "line", from: [a[0], 0, a[1]], to: [(at = next as P2)[0], 0, at[1]], curveId };
      const [m, b] = next as [P2, P2], [bx, bz, cx, cz] = [m[0] - a[0], m[1] - a[1], b[0] - a[0], b[1] - a[1]], d = 2 * (bx * cz - bz * cx);
      // The centre, from the arc's start.
      const u = (cz * (bx * bx + bz * bz) - bz * (cx * cx + cz * cz)) / d, w = (bx * (cx * cx + cz * cz) - cx * (bx * bx + bz * bz)) / d, radius = Math.hypot(u, w);
      const x: Vec3 = [-u / radius, 0, -w / radius], s = Math.sign(d), y: Vec3 = [-s * x[2], 0, s * x[0]];
      const end = Math.atan2((cx - u) * y[0] + (cz - w) * y[2], (cx - u) * x[0] + (cz - w) * x[2]);
      at = b;
      return { kind: "arc", center: [a[0] + u, 0, a[1] + w], x, y, radius, start: 0, end: ((end + 2 * Math.PI) % (2 * Math.PI)) * (180 / Math.PI), curveId };
    });
  };
  const spline = (...points: Vec3[]): SpacePiece => ({ kind: "bezier", points, curveId: "s" });
  const rectangle = (x0: number, y0: number, x1: number, y1: number): ProfileLoop => {
    const c: P2[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    return { segments: c.map((p, i) => ({ kind: "line" as const, from: p, to: c[(i + 1) % 4]!, curveId: `q${i + 1}` })) };
  };
  const zigzag = route([0, 0], [0, 10], [22, 4], [3, 40]), crossing = route([0, 0], [0, 40], [30, 40], [30, 20], [-20, 20]);

  // Where a leg is shorter than its mitres take, where legs meet beside a corner, and at a corner into an arc or a spline,
  // the kernel's own mitres fail or make a solid it calls valid of another volume.
  it.each<[string, SweepSection, SpacePiece[], number]>([
    ["a disc round a short leg", on(XY, circle(12)), zigzag, 33385.54],
    ["a tube round it", on(XY, circle(12), [circle(10, "h")]), zigzag, 10265.68],
    ["a square round a U narrower than itself", on(XY, square(10)), route([0, 0], [0, 40], [10, 40], [10, 0]), 30000],
    ["a square on a first leg of half its width", on(XY, square(10)), route([0, 0], [0, 5], [40, 5]), 18250],
    ["a disc on a last leg shorter than its radius", on(XY, circle(10)), route([0, 0], [0, 40], [6, 40]), 14524.28],
    ["a tube round an S", on(XY, circle(10), [circle(8, "h")]), route([0, 0], [0, 40], [8, 40], [8, 80]), 9952.57],
    ["a rectangle beside the path", on(XY, rectangle(2, -5, 14, 5)), route([0, 0], [0, 40], [12, 40], [12, 80]), 11040],
    ["a slanted square", on(XY, square(5)), route([0, 0], [10, 30], [40, 30], [50, 60]), 8846.05],
    ["a disc along a path that crosses itself", on(XY, circle(3)), crossing, 3814.41],
    ["a disc round a closed square of 15 mm", on(XY, circle(10)), route([0, 0], [0, 15], [15, 15], [15, 0], [0, 0]), 19032.98],
    ["a disc into an arc", on(XY, circle(4)), route([0, 0], [20, 20], [[40, 40], [60, 20]]), 3236.04],
    ["a square into an arc and out of it", on(XY, square(4)), route([0, 0], [0, 30], [[25, 40], [50, 30]], [50, 70]), 8030.66],
    ["a disc into an arc from a leg of half its radius", on(XY, circle(6)), route([0, 0], [0, 3], [[25, 13], [50, 3]]), 6578.59],
    ["a tube into an arc", on(XY, circle(6), [circle(5, "h")]), route([0, 0], [0, 30], [[25, 40], [50, 30]]), 2943.03],
    ["a square along a path that curls back behind its corners", on(XY, square(0.75)), route([0, 0], [0, 9], [12, 9], [12, 18], [[2, 28], [-8, 18]]), 138.19],
    ["a tube into a spline", on(XY, circle(3), [circle(2, "h")]), [...route([0, 0], [0, 30]), spline([0, 0, 30], [20, 0, 30], [40, 0, 50], [60, 0, 50])], 1474.19],
    ["a disc into a spline in space", on(XY, circle(6)), [...route([0, 0], [0, 4]), spline([0, 0, 4], [20, 0, 10], [40, 0, 40], [60, 10, 40])], 8632.42],
  ])("%s has upstream's volume", (_, section, pieces, want) => {
    // Upstream's are read to 0.01 mm³.
    expect(Math.abs(volume(kernel.take({ op: "sweepPath", section, path: { pieces }, orientation: "perpendicular" })) - want)).toBeLessThan(0.006 + 1e-6 * want);
  });

  it("names a part of a mitre's plane no other stretch covers, and the walls by the pieces of the path", () => {
    const roles = (section: SweepSection, pieces: SpacePiece[]) => kernel.take({ op: "sweepPath", section, path: { pieces }, orientation: "perpendicular" }).topology.faces.map((f) => f.role).sort();
    expect(roles(on(XY, circle(12)), zigzag)).toEqual(["end", "mitre", "side:c", "side:c#2", "side:c#3", "start"]);
    expect(roles(on(XY, circle(3)), zigzag)).toEqual(["end", "side:c", "side:c#2", "side:c#3", "start"]);
  });

  it("is the same body for a section drawn part-way along the path, and for a closed path from any place on it", () => {
    const mid: Frame = { ...XY, origin: [0, 0, 5] };
    expect(rel(volume(kernel.take({ op: "sweepPath", section: on(mid, circle(12)), path: { pieces: zigzag }, orientation: "perpendicular" })), 33385.54)).toBeLessThan(1e-6);
    // From inside a leg, where no mitre parts the first stretch from the last: 34 + 30 + 34 + 30 long.
    const ring = kernel.take({ op: "sweepPath", section: on(XY, circle(6)), path: { pieces: route([0, 0], [0, 4], [30, 4], [30, -30], [0, -30], [0, 0]) }, orientation: "perpendicular" });
    expect(rel(volume(ring), 36 * Math.PI * 128)).toBeLessThan(1e-6);
    expect(ring.topology.faces.map((f) => f.role).sort()).toEqual(["side:c", "side:c#2", "side:c#3", "side:c#4"]);
  });

  // A drop: two legs of 20√2 from its only corner, at (0, 0), and three quarters of a circle of radius 20√2 from one to the
  // other. The stretch from the corner round to itself is built as two halves. Were they to meet near the corner, what
  // mitres one half would cut into the other: a wide pipe then loses up to 4% of its volume and the kernel calls it valid.
  it("is the same body for a closed path with one corner, begun at the corner, beside it or in the bend", () => {
    const s = Math.SQRT1_2, up = 40, R = 20 * Math.SQRT2, long = 40 * Math.SQRT2 + 30 * Math.SQRT2 * Math.PI;
    const from = (at: P2, d: P2): Frame => ({ origin: [at[0], 0, at[1]], xDir: [d[1], 0, -d[0]], yDir: [0, 1, 0], normal: [d[0], 0, d[1]] });
    const starts: [Frame, SpacePiece[]][] = [
      [from([0, 0], [s, s]), route([0, 0], [20, 20], [[0, up + R], [-20, 20]], [0, 0])],
      [from([2, 2], [s, s]), route([2, 2], [20, 20], [[0, up + R], [-20, 20]], [0, 0], [2, 2])],
      [from([-18, 18], [s, -s]), route([-18, 18], [0, 0], [20, 20], [[0, up + R], [-20, 20]], [-18, 18])],
      [from([0, up + R], [-1, 0]), route([0, up + R], [[-R, up], [-20, 20]], [0, 0], [20, 20], [[R, up], [0, up + R]])],
    ];
    for (const [frame, pieces] of starts) {
      for (const [r, bore] of [[6, 0], [19, 0], [19, 15]] as const) {
        const made = kernel.take({ op: "sweepPath", section: on(frame, circle(r), bore ? [circle(bore, "h")] : []), path: { pieces }, orientation: "perpendicular" });
        expect(rel(volume(made), Math.PI * (r * r - bore * bore) * long)).toBeLessThan(1e-6);
        expect(made.topology.faces.filter((f) => !f.role.startsWith("side:")).map((f) => f.role)).toEqual([]);
      }
    }
  });

  // The section lies on the third leg, beside it: 4 × 10 mm, and its centre 4 mm off the path on the outside of both turns,
  // which adds 4 mm to the first and last leg and 8 to the middle one. With 10 mm between the legs it lies past the first.
  it("carries a section drawn on a later leg back to the start", () => {
    for (const [w, want] of [[20, 3360], [10, 2280]] as const) {
      const down: Frame = { origin: [w, 0, 20], xDir: [-1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, -1] };
      expect(rel(volume(kernel.take({ op: "sweepPath", section: on(down, rectangle(2, -5, 6, 5)), path: { pieces: route([0, 0], [0, 40], [w, 40], [w, 0]) }, orientation: "perpendicular" })), want)).toBeLessThan(1e-6);
    }
  });

  // Where the last leg's bend comes back through the first leg, the crossing counts once: 9π times the path's length, less
  // what two rods of radius 3 that cross square to each other share, 16/3·27. The bend makes that a little more than exact.
  it("counts a crossing in a bend once", () => {
    const pieces = route([0, 0], [0, 60], [20, 60], [20, 40], [[0, 20], [-20, 40]]), long = pieces.reduce((sum, p) => sum + pieceLength(p), 0);
    expect(Math.abs(volume(kernel.take({ op: "sweepPath", section: on(XY, circle(3)), path: { pieces }, orientation: "perpendicular" })) - (9 * Math.PI * long - 144))).toBeLessThan(2);
  });

  // A turn of less than 0.001 rad is no corner: 40 of them in a row bow the path 4 mm off the line between its ends.
  it("follows lines that bend by less than a corner's turn, before corners the kernel's own mitres get wrong", () => {
    const bow: Vec3[] = [[0, 0, 0]];
    for (let i = 0; i < 40; i++) bow.push([bow[i]![0] + 25 * Math.sin(9e-4 * i), 0, bow[i]![2] + 25 * Math.cos(9e-4 * i)]);
    const [x, , z] = bow[40]!, points: Vec3[] = [...bow, [x + 10, 0, z], [x + 4, 0, z + 22], [x + 40, 0, z + 3]];
    const { faces } = kernel.take({ op: "sweepPath", section: on(XY, circle(12)), path: { pieces: points.slice(1).map((p, i) => line(points[i]!, p)) }, orientation: "perpendicular" }).topology;
    const middle = bow[20]!.map((v, k) => (v + bow[21]![k]!) / 2);
    expect(Math.min(...faces.map((f) => Math.hypot(...f.center.map((v, k) => v - middle[k]!))))).toBeLessThan(0.05);
  });

  it("a tube round a bend of 25 straight steps: section times length", () => {
    const step = Math.PI / 50, points: Vec3[] = [[0, 0, -30], ...Array.from({ length: 26 }, (_, i): Vec3 => [20 * (1 - Math.cos(step * i)), 0, 20 * Math.sin(step * i)])];
    const made = kernel.take({ op: "sweepPath", section: on({ ...XY, origin: points[0]! }, circle(10), [circle(9, "h")]), path: { pieces: points.slice(1).map((p, i) => line(points[i]!, p)) }, orientation: "perpendicular" });
    expect(rel(volume(made), 19 * Math.PI * (30 + 25 * 40 * Math.sin(step / 2)))).toBeLessThan(1e-6);
  });

  it("mitres the corner where one spline comes back to its start", () => {
    const back = spline([0, 0, 0], [20, 0, 40], [-20, 0, 40], [0, 0, 0]), l = Math.hypot(1, 2);
    const across: Frame = { origin: [0, 0, 0], xDir: [2 / l, 0, -1 / l], yDir: [0, 1, 0], normal: [1 / l, 0, 2 / l] };
    for (const [holes, area] of [[[], 2.25 * Math.PI], [[circle(1, "h")], 1.25 * Math.PI]] as const) {
      const made = kernel.take({ op: "sweepPath", section: on(across, circle(1.5), [...holes]), path: { pieces: [back] }, orientation: "perpendicular" });
      // The path's length by 64 chords, a little short.
      expect(rel(volume(made), area * pieceLength(back))).toBeLessThan(2e-3);
      expect(made.topology.faces.some((f) => f.role === "start" || f.role === "end")).toBe(false);
    }
  });

  /** A section's frame at the start of a path along +Z: square to it, then turned by `tilt` degrees about a direction that
   *  lies `around` degrees off the path's plane's normal. */
  const slanted = (tilt: number, around = 0): Frame => {
    const [t, a] = [tilt * (Math.PI / 180), around * (Math.PI / 180)], n: Vec3 = [Math.sin(t) * Math.cos(a), Math.sin(t) * Math.sin(a), Math.cos(t)], l = Math.hypot(n[0], n[2]);
    const x: Vec3 = [n[2] / l, 0, -n[0] / l];
    return { origin: [0, 0, 0], xDir: x, yDir: [n[1] * x[2], n[2] * x[0] - n[0] * x[2], -n[1] * x[0]], normal: n };
  };
  /** A leg along +Z, then an arc that leaves it at a corner of `turn` degrees and bends on the same way. */
  const intoArc = (leg: number, turn: number, radius: number, sweep: number): SpacePiece[] => {
    const t = turn * (Math.PI / 180), y: Vec3 = [Math.sin(t), 0, Math.cos(t)], x: Vec3 = [-y[2], 0, y[0]];
    return [line([0, 0, 0], [0, 0, leg], "p1"), { kind: "arc", center: [-radius * x[0], 0, leg - radius * x[2]], x, y, radius, start: 0, end: sweep, curveId: "p2" }];
  };

  // With the circle's seam along the inside of the turn, where it runs else, OCCT cannot join these: they were refused.
  // Swept along its path a section's middle lies on, it fills its own area, as seen along the path, times the path's length.
  it.each<[string, number, number, SweepSection, SpacePiece[]]>([
    ["a tube half a degree off square", 1.2 ** 2 * 0.64, 0.5, on(slanted(0.5, 90), circle(1.2), [circle(0.72, "h")]), intoArc(8.4, 3, 13.6, 80)],
    ["a disc a degree off square", 1.68 ** 2, 1, on(slanted(-1, 40), circle(1.68)), intoArc(13.2, 3, 14.3, 94)],
    ["a disc a fifth of a degree off square", 1.91 ** 2, 0.2, on(slanted(-0.2), circle(1.91)), intoArc(14.7, 1, 12.9, 69)],
  ])("%s goes round a corner of a few degrees into an arc", (_, r2, tilt, section, pieces) => {
    const long = pieces.reduce((sum, p) => sum + pieceLength(p), 0);
    expect(rel(volume(kernel.take({ op: "sweepPath", section, path: { pieces }, orientation: "perpendicular" })), Math.PI * r2 * Math.cos(tilt * (Math.PI / 180)) * long)).toBeLessThan(1e-5);
  });

  // Such a body lies evenly about a line, and its walls are measured by an integration that refines until every moment is
  // right to a share of itself. A moment of zero took it seconds a body, at every rebuild of a design.
  it("measures a slanted disc round a corner: its volume, its middle, and without delay", () => {
    const leg = 12, turn = 80 * (Math.PI / 180), pieces = route([0, 0], [0, leg], [leg * Math.sin(turn), leg + leg * Math.cos(turn)]);
    const { body } = kernel.take({ op: "sweepPath", section: on(slanted(30, 90), circle(1)), path: { pieces }, orientation: "perpendicular" }), begun = performance.now(), m = kernel.take({ op: "measure", body });
    // Far from either: about 20 ms now, 4 s before.
    expect(performance.now() - begun).toBeLessThan(1500);
    expect(rel(m.volume_mm3!, Math.PI * Math.cos(Math.PI / 6) * 2 * leg)).toBeLessThan(1e-6);
    // Leaning out of the path's plane, the section makes the two legs the same turned half round about the line that halves
    // the corner, and the middle lies on that line.
    const [x, y, z] = m.center_of_mass!;
    expect(Math.abs(y)).toBeLessThan(1e-6);
    expect(Math.abs(x * Math.sin(turn / 2) + (z - leg) * Math.cos(turn / 2))).toBeLessThan(1e-6);
  });

  it("turns with a flat path when it is held toward a direction square to it", () => {
    expect(rel(volume(kernel.take({ op: "sweepPath", section: on(XY, circle(12)), path: { pieces: zigzag }, orientation: { direction: [0, 1, 0] } })), 33385.54)).toBeLessThan(1e-6);
  });

  it("refuses a path that turns back on itself and a section no leg has room for", () => {
    expect(() => kernel.take({ op: "sweepPath", section: on(XY, circle(3)), path: { pieces: route([0, 0], [0, 40], [0.01, 0]) }, orientation: "perpendicular" })).toThrow(/the path turns back on itself at a corner, at \(0, 0, 40\)/);
    expect(() => kernel.take({ op: "sweepPath", section: on(XY, rectangle(12, -5, 14, 5)), path: { pieces: route([0, 0], [0, 40], [10, 40], [10, 0]) }, orientation: "perpendicular" })).toThrow(/the corners of the path leave nothing of the sweep along its line at \(0, 0, 40\)/);
  });
});

describe("chainPath", () => {
  const arc = (center: Vec3, start: number, end: number, curveId: string): SpacePiece => ({ kind: "arc", center, x: [1, 0, 0], y: [0, 1, 0], radius: 10, start, end, curveId });
  /** Every joint of the chained pieces exact, the closing one too when `closed`. */
  const exactJoints = (pieces: SpacePiece[] | string, closed: boolean) => {
    if (typeof pieces === "string") throw new Error(pieces);
    for (let i = 1; i < pieces.length; i++) expect(pieceStart(pieces[i]!)).toEqual(pieceEnd(pieces[i - 1]!));
    if (closed) expect(pieceStart(pieces[0]!)).toEqual(pieceEnd(pieces.at(-1)!));
  };

  // Protects the bridge between two arcs that meet within WIRE_JOINT (1e-3 mm, a path with a 3D wire): neither arc can
  // leave its circle, so a short line closes the gap. Without it the arcs reach the kernel still 5e-4 apart, the joint
  // left inexact.
  it("joins two arcs 5e-4 apart with a line across the gap, so every joint is exact", () => {
    const curves: PathCurve[] = [
      { id: "w1", pieces: [arc([0, 0, 0], 0, 90, "w1")], wire: true },
      { id: "c2", pieces: [arc([-10, 10.0005, 0], 0, 90, "c2")], wire: false },
    ];
    const out = chainPath(curves, null);
    exactJoints(out, false);
    expect((out as SpacePiece[]).map((p) => p.kind)).toEqual(["arc", "line", "arc"]);
  });

  // Protects the same bridge at the joint that closes a path: two half circles 5e-4 apart at both ends. Without it the
  // closing gap stays open, and the path is neither closed exactly nor open.
  it("closes a path of two arcs 5e-4 apart at both ends with a line across each gap", () => {
    const curves: PathCurve[] = [
      { id: "w1", pieces: [arc([0, 0, 0], 0, 180, "w1")], wire: true },
      { id: "w2", pieces: [arc([0, 0, 5e-4], 180, 360, "w2")], wire: true },
    ];
    const out = chainPath(curves, null);
    exactJoints(out, true);
    expect((out as SpacePiece[]).map((p) => p.kind)).toEqual(["arc", "line", "arc", "line"]);
  });
});

// The kernel's sweep along a path in space (GeometryKernel.sweepPath), against upstream's oracles in
// crates/kernel-solidcore/src/sweep_path.rs and smlib_sweeps_tests.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e.

import { describe, expect, it } from "vitest";
import type { Frame, ProfileLoop, SpacePiece, SweepSection, Vec3 } from "../src/kernel/types.js";
import { KernelFailure } from "../src/kernel/types.js";
import { pieceEnd, pieceStart } from "../src/kernel/spacePath.js";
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
const volume = (b: ReturnType<typeof kernel.sweepPath>) => kernel.measure(b.body).volume_mm3!;
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

describe("sweepPath", () => {
  it("sweeps a circle round an L with a mitred corner (SP:387 sweeps_along_3d_paths)", () => {
    const path = { pieces: [line([0, 0, 0], [0, 0, 20], "a"), line([0, 0, 20], [20, 0, 20], "b")] };
    const made = kernel.sweepPath(on(XY, circle(2)), path, "perpendicular");
    expect(rel(volume(made), Math.PI * 4 * 40)).toBeLessThan(1e-9);
    const roles = made.topology.faces.map((f) => f.role).sort();
    expect(roles).toEqual(["end", "side:c", "side:c#2", "start"]);
    const m = kernel.measure(made.body);
    expect(m.bbox.min.map((x) => +x.toFixed(6))).toEqual([-2, -2, 0]);
    expect(m.bbox.max.map((x) => +x.toFixed(6))).toEqual([20, 2, 22]);
  });

  it("cuts the section's holes from it (SP:387: a ±3 square with a ±1 hole round the L)", () => {
    const path = { pieces: [line([0, 0, 0], [0, 0, 20]), line([0, 0, 20], [20, 0, 20])] };
    const made = kernel.sweepPath(on(XY, square(3), [square(1, "h")]), path, "perpendicular");
    expect(rel(volume(made), 32 * 40)).toBeLessThan(1e-9);
    const roles = new Set(made.topology.faces.map((f) => f.role.replace(/#\d+$/, "")));
    expect([...roles].sort()).toEqual(["end", "side:h1", "side:h2", "side:h3", "side:h4", "side:q1", "side:q2", "side:q3", "side:q4", "start"]);
  });

  it("follows an exact arc (4π·10π for a quarter of radius 20, upstream sketch_3d_frame_tests.rs:495)", () => {
    const arc: SpacePiece = { kind: "arc", center: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], radius: 20, start: 0, end: Math.PI / 2, curveId: "a" };
    const frame: Frame = { origin: [20, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
    const made = kernel.sweepPath(on(frame, circle(2)), { pieces: [arc] }, "perpendicular");
    expect(rel(volume(made), 4 * Math.PI * 10 * Math.PI)).toBeLessThan(1e-6);
  });

  it("closes round a closed path with no caps (a torus, upstream tests.rs:5400)", () => {
    const ring: SpacePiece = { kind: "arc", center: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], radius: 10, start: 0, end: 2 * Math.PI, curveId: "r" };
    const frame: Frame = { origin: [10, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
    const made = kernel.sweepPath(on(frame, circle(2)), { pieces: [ring] }, "perpendicular");
    expect(rel(volume(made), 2 * Math.PI ** 2 * 10 * 4)).toBeLessThan(1e-6);
    expect(made.topology.faces.map((f) => f.role)).toEqual(["side:c"]);
  });

  it("uses a section drawn part-way along the path where it lies (smlib_sweeps_tests.rs:726)", () => {
    const path = { pieces: [line([0, 0, 0], [0, 0, 20]), line([0, 0, 20], [20, 0, 20])] };
    const mid: Frame = { ...XY, origin: [0, 0, 10] };
    const made = kernel.sweepPath(on(mid, circle(2)), path, "perpendicular");
    expect(rel(volume(made), Math.PI * 4 * 40)).toBeLessThan(1e-9);
    expect(kernel.measure(made.body).bbox.min[2]).toBeCloseTo(0, 6);
  });

  // Upstream's oracle runs 20 pieces; OCCT's RightCorner mitres a slanted section over three exactly and breaks down past
  // that (measured: an invalid solid from five pieces on), so the longer path is refused in its own words (TODOS.md).
  it("meets a slanted section at every mitre (SP:427 a_slanted_profile_meets_itself_at_every_mitre, three pieces)", () => {
    const pts: Vec3[] = Array.from({ length: 4 }, (_, i) => [10 * Math.sin(0.2 * i), 0, i]);
    const pieces = pts.slice(1).map((p, i) => line(pts[i]!, p, `s${i}`));
    const long: Vec3[] = Array.from({ length: 21 }, (_, i) => [10 * Math.sin(0.2 * i), 0, i]);
    expect(() => kernel.sweepPath(on(XY, square(2)), { pieces: long.slice(1).map((p, i) => line(long[i]!, p)) }, "perpendicular")).toThrow(/could not mitre the corners of this path for a section drawn slanted to it/);
    const length = pieces.reduce((s, p) => s + Math.hypot(...(p.kind === "line" ? [p.to[0] - p.from[0], p.to[1] - p.from[1], p.to[2] - p.from[2]] : [0])), 0);
    const t0 = pieces[0]!.kind === "line" ? pieces[0]!.to : [0, 0, 1];
    const slant = t0[2] / Math.hypot(...t0);
    const made = kernel.sweepPath(on(XY, square(2)), { pieces }, "perpendicular");
    expect(rel(volume(made), 16 * slant * length)).toBeLessThan(1e-6);
    const roles = made.topology.faces.map((f) => f.role);
    expect(roles.filter((r) => r === "start")).toHaveLength(1);
    expect(roles.filter((r) => r === "end")).toHaveLength(1);
    expect(roles.every((r) => r === "start" || r === "end" || r.startsWith("side:q"))).toBe(true);
    // Square to the path, the same 20 pieces mitre exactly: the section's area times the path's length.
    const sl = long.slice(1).map((p, i) => line(long[i]!, p));
    const len = sl.reduce((s, p) => s + (p.kind === "line" ? Math.hypot(p.to[0] - p.from[0], p.to[1] - p.from[1], p.to[2] - p.from[2]) : 0), 0);
    const t: Vec3 = [long[1]![0], 0, 1], tl = Math.hypot(...t);
    const across: Frame = { origin: [0, 0, 0], xDir: [t[2] / tl, 0, -t[0] / tl], yDir: [0, 1, 0], normal: [t[0] / tl, 0, t[2] / tl] };
    expect(rel(volume(kernel.sweepPath(on(across, square(2)), { pieces: sl }, "perpendicular")), 16 * len)).toBeLessThan(1e-5);
  });

  it("keeps a parallel section square to its normal (orientation parallel, sweep_options_tests.rs:131)", () => {
    const made = kernel.sweepPath(on(XY, square(5)), { pieces: [line([0, 0, 0], [20, 0, 40])] }, "parallel");
    expect(rel(volume(made), 4000)).toBeLessThan(1e-9);
    const m = kernel.measure(made.body);
    expect(m.bbox.min[2]).toBeCloseTo(0, 6);
    expect(m.bbox.max[2]).toBeCloseTo(40, 6);
  });

  it("refuses a parallel sweep along a path that turns into the section's plane (SP:557)", () => {
    const quarter: SpacePiece = { kind: "arc", center: [30, 0, 0], x: [-1, 0, 0], y: [0, 0, 1], radius: 30, start: 0, end: Math.PI / 2, curveId: "a" };
    expect(() => kernel.sweepPath(on(XY, square(3)), { pieces: [quarter] }, "parallel")).toThrow(/kept parallel, the profile would lie along the sweep path/);
    const eighth: SpacePiece = { ...quarter, end: Math.PI / 4 };
    const made = kernel.sweepPath(on(XY, square(3)), { pieces: [eighth] }, "parallel");
    expect(rel(volume(made), 36 * 30 * Math.sin(Math.PI / 4))).toBeLessThan(5e-3);
  });

  it("follows a direction along a quarter circle (SP:590 direction_orientation_follows_the_vector)", () => {
    const quarter: SpacePiece = { kind: "arc", center: [30, 0, 0], x: [-1, 0, 0], y: [0, 0, 1], radius: 30, start: 0, end: Math.PI / 2, curveId: "a" };
    const made = kernel.sweepPath(on(XY, square(3)), { pieces: [quarter] }, { direction: [0, 1, 0] });
    expect(rel(volume(made), 36 * ((30 * Math.PI) / 2))).toBeLessThan(5e-3);
    const m = kernel.measure(made.body);
    expect(Math.max(Math.abs(m.bbox.min[1]), Math.abs(m.bbox.max[1]))).toBeLessThanOrEqual(3 + 1e-6);
    expect(() => kernel.sweepPath(on(XY, square(3)), { pieces: [line([0, 0, 0], [0, 0, 40])] }, { direction: [0, 0, 1] })).toThrow(/runs along the orientation direction/);
    expect(() => kernel.sweepPath(on(XY, square(3)), { pieces: [quarter] }, { direction: [0, 0, 0] })).toThrow(/non-zero vector/);
  });

  it("follows a cubic Bézier piece (smlib_sweeps_tests.rs:647: a 4 × 4 square along a cubic on XZ)", () => {
    const cubic: SpacePiece = { kind: "bezier", points: [[0, 0, 0], [0, 0, 20], [20, 0, 20], [20, 0, 40]], curveId: "s" };
    const made = kernel.sweepPath(on(XY, square(2)), { pieces: [cubic] }, "perpendicular");
    expect(rel(volume(made), 16 * 46.220575543)).toBeLessThan(1e-3);
  });

  it("refuses a section along the path where it starts, an empty path and a piece of no length", () => {
    const xz: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
    expect(() => kernel.sweepPath(on(xz, square(2)), { pieces: [line([0, 0, 0], [0, 0, 20])] }, "perpendicular")).toThrow(/the profile lies along the path where the sweep starts/);
    expect(() => kernel.sweepPath(on(XY, square(2)), { pieces: [] }, "perpendicular")).toThrow(KernelFailure);
    expect(() => kernel.sweepPath(on(XY, square(2)), { pieces: [line([0, 0, 0], [0, 0, 0])] }, "perpendicular")).toThrow(/a path segment has no direction/);
    expect(() => kernel.sweepPath(on(XY, square(2)), { pieces: [line([0, 0, 0], [0, 0, Number.NaN])] }, "perpendicular")).toThrow(/finite/);
  });

  it("names the walls with the section's own rule (a pipe's side and inner)", () => {
    const pipe: SweepSection = { frame: XY, outer: circle(5, "side"), holes: [circle(3, "inner")], wallRole: (id) => id };
    const made = kernel.sweepPath(pipe, { pieces: [line([0, 0, 0], [0, 0, 50])] }, "perpendicular");
    expect(rel(volume(made), Math.PI * 16 * 50)).toBeLessThan(1e-9);
    expect(made.topology.faces.map((f) => f.role).sort()).toEqual(["end", "inner", "side", "start"]);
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
      { id: "w1", pieces: [arc([0, 0, 0], 0, Math.PI / 2, "w1")], wire: true },
      { id: "c2", pieces: [arc([-10, 10.0005, 0], 0, Math.PI / 2, "c2")], wire: false },
    ];
    const out = chainPath(curves, null);
    exactJoints(out, false);
    expect((out as SpacePiece[]).map((p) => p.kind)).toEqual(["arc", "line", "arc"]);
  });

  // Protects the same bridge at the joint that closes a path: two half circles 5e-4 apart at both ends. Without it the
  // closing gap stays open, and the path is neither closed exactly nor open.
  it("closes a path of two arcs 5e-4 apart at both ends with a line across each gap", () => {
    const curves: PathCurve[] = [
      { id: "w1", pieces: [arc([0, 0, 0], 0, Math.PI, "w1")], wire: true },
      { id: "w2", pieces: [arc([0, 0, 5e-4], Math.PI, 2 * Math.PI, "w2")], wire: true },
    ];
    const out = chainPath(curves, null);
    exactJoints(out, true);
    expect((out as SpacePiece[]).map((p) => p.kind)).toEqual(["arc", "line", "arc", "line"]);
  });
});

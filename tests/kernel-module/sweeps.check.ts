// Sweeps that no test of the app reaches, and what the module says of them: how it found an answer, and how well it knows
// where the faces came from.

import { beforeAll, describe, expect, it } from "vitest";
import type { Kernel } from "../../src/kernel/kernel.js";
import { KernelFailure, type Body, type Frame, type ProfileLoop, type Vec3 } from "../../src/kernel/types.js";
import { FLAT, plate } from "./exercise.js";
import { failureOf, openModule } from "./module.js";

const AXIAL: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
const disc = (x: number, r: number): ProfileLoop => ({ segments: [{ kind: "circle", center: [x, 0], r, curveId: "wire" }] });

let kernel: Awaited<ReturnType<typeof openModule>>;
beforeAll(async () => {
  kernel = await openModule();
});

describe("helical bodies", () => {
  it("are told apart by their boxes, without a search of their distance", async () => {
    const coil = (x: number, turns: number) => kernel.take({ op: "screwSweep", section: disc(10, 1), frame: { ...AXIAL, origin: [x, 0, 0] }, axis: { origin: [x, 0, 0], direction: [0, 0, 1] }, pitch: 3, turns }).body;
    const a = coil(0, 6), b = coil(100, 3);
    /** How often the last operation searched a distance. Each starts the record anew, and one that fills it would hide some. */
    const searches = () => {
      const calls = kernel.instance.debugArea()!.calls;
      expect(calls[0]!.order).toBe(1);
      return calls.filter((c) => c.text === "nk_distance").reduce((n, c) => n + c.repeats, 0);
    };
    expect(kernel.take({ op: "meets", a, b: a })).toBe(true);
    expect(searches()).toBe(1);
    expect(kernel.take({ op: "meets", a, b })).toBe(false);
    expect(searches()).toBe(0);
  });
});

describe("a full turn", () => {
  it("runs from -360 to 0 degrees or from 0 to 360 by the signs of its frame's zeros", () => {
    const ring: ProfileLoop = { segments: ([[5, 0, 6, 0], [6, 0, 6, 2], [6, 2, 5, 2], [5, 2, 5, 0]] as const).map(([a, b, c, d], i) => ({ kind: "line", from: [a, b], to: [c, d], curveId: `c${i}` })) };
    // A frame as a cross product leaves it (wallFrame in src/ops/threadcut.ts), and the same with every zero positive.
    const frame: Frame = { origin: [40, 0, 0], xDir: [-0, -1, 0], yDir: [-0, 0, -1], normal: [1, 0, 0] };
    const plain: Frame = { origin: [40, 0, 0], xDir: [0, -1, 0], yDir: [0, 0, -1], normal: [1, 0, 0] };
    const angles = (f: Frame) => {
      const { body } = kernel.take({ op: "revolve", section: ring, frame: f, axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 });
      return kernel.take({ op: "faceSurfaces", body }).flatMap((s) => (s.kind === "cylinder" ? [s.angles.map((a) => Math.round(a * 180 / Math.PI))] : []));
    };
    expect([angles(frame), angles(plain)]).toEqual([[[-360, 0], [0, 360]], [[0, 360], [0, 360]]]);
  });
});

describe("a twisted sweep whose path crosses the profile's plane twice", () => {
  it("starts where the path is nearest to the middle of the outline's points", () => {
    // The round end holds most of the points, so their middle lies nearer the second crossing (x = 12), the area's the first.
    const outer: ProfileLoop = { segments: [
      { kind: "line", from: [0.5, 0], to: [9.5, 0], curveId: "a" }, { kind: "arc", from: [9.5, 0], to: [9.5, 2], center: [9.5, 1], mid: [10.5, 1], ccw: true, curveId: "b" },
      { kind: "line", from: [9.5, 2], to: [0.5, 2], curveId: "c" }, { kind: "line", from: [0.5, 2], to: [0.5, 0], curveId: "d" },
    ] };
    const line = (x: number, from: number, to: number) => ({ kind: "line", from: [x, 0, from], to: [x, 0, to], curveId: "p" }) as const;
    const half = (x: number, z: number, radius: number, start: number) => ({ kind: "arc", center: [x, 0, z], x: [1, 0, 0], y: [0, 0, 1], radius, start, end: start + 180, curveId: "p" }) as const;
    const pieces = [line(0, -2, 2), half(-15, 2, 15, 0), line(-30, 2, -2), half(-9, -2, 21, 180), line(12, -2, 2)];
    expect(kernel.take({ op: "measure", body: kernel.take({ op: "sweepPath", section: { frame: FLAT, outer, holes: [] }, path: { pieces }, orientation: "perpendicular", twist: 5 }).body }).volume_mm3).toBeCloseTo(1632.0255, 3);
  });
});

describe("the history of a sweep", () => {
  it("says whether the kernel's own record or a point of the face names a wall, and that no body went in", async () => {
    const square = plate(4, 4, []), up = { kind: "line", from: [2, 2, 0], to: [2, 2, 20], curveId: "p" } as const;
    const historyOf = (request: Parameters<typeof kernel.request>[0]) => {
      const r = kernel.request(request);
      if (!r.ok) throw new Error(r.failure.detail);
      return r.history;
    };
    const none = { modified: "exact", deleted: "exact", faces: [] };
    expect(historyOf({ op: "sweepPath", section: { frame: FLAT, outer: square.outer, holes: [] }, path: { pieces: [up] }, orientation: "perpendicular" })).toEqual({ generated: "exact", ...none });
    expect(historyOf({ op: "revolve", section: disc(20, 2), frame: AXIAL, axis: { origin: [0, 0], direction: [0, 1] }, angle: 90 })).toEqual({ generated: "inferred", ...none });
  });
});

describe("a failed sweep", () => {
  it("leaves its checks and the ways it tried in the record", async () => {
    const square = plate(4, 4, []), line = (from: Vec3, to: Vec3) => ({ kind: "line", from, to, curveId: "p" }) as const;
    // A bend of 1 mm for a section 4 mm wide.
    const bend = { kind: "arc", center: [3, 2, 20], x: [-1, 0, 0], y: [0, 0, 1], radius: 1, start: 0, end: 90, curveId: "b" } as const;
    const f = failureOf(kernel, { op: "sweepPath", section: { frame: FLAT, outer: square.outer, holes: [] }, path: { pieces: [line([2, 2, 0], [2, 2, 20]), bend] }, orientation: "perpendicular" });
    expect(f).toMatchObject({ operation: "sweep", kind: { type: "notBuilt" }, detail: expect.stringContaining("the sweep crosses itself") });
    // Built twice: with the corners mitred, then without.
    expect(f.debug.attempts).toEqual([{ what: "mitred corners", outcome: "the sweep crosses itself" }]);
    expect(f.debug.checks.map((c) => c.what)).toContain("the sweep is one valid solid");
    expect(f.debug.stages.map((x) => x.stage)).toContain("sweep");
  });
});

describe("a sweep given what it cannot take", () => {
  const up = { pieces: [{ kind: "line", from: [10, 0, 0], to: [10, 0, 20], curveId: "p" }] } as const;
  const Z = { origin: [0, 0, 0], direction: [0, 0, 1] } as const, Y = { origin: [0, 0], direction: [0, 1] } as const;
  const wall = { origin: [0, 0, 0], axis: [0, 1, 0], radius: 20 } as const;
  const on = (x: number, holes = 0) => ({ frame: { ...FLAT, origin: [0, 0, x] as Vec3 }, profile: plate(10, 10, Array.from({ length: holes }, () => [5, 5, 1])) });
  type Call = (k: Pick<Kernel, "take">) => { readonly body: Body };
  const refusal = (k: Parameters<Call>[0], call: Call) => {
    try {
      k.take({ op: "measure", body: call(k).body });
    } catch (e) {
      if (!(e instanceof KernelFailure)) throw e;
      return { operation: e.operation, detail: e.detail, input: e.inputSummary };
    }
    throw new Error("it was built");
  };

  // A number that is not finite is refused before the request is sent, and the other fault by the module.
  it.each<[string, unknown, Call]>([
    ["sweep, no path", { operation: "sweep", detail: "the path and the section need at least one piece each", input: "a 1-piece section along a 0-piece path" }, (k) => k.take({ op: "sweep", section: disc(10, 1), path: { frame: FLAT, segments: [] }, binormal: [0, 0, NaN] })],
    ["sweepPath, no path", { operation: "sweep", detail: "the path needs 1…1000 segments", input: "a 1-piece section along a 0-piece path" }, (k) => k.take({ op: "sweepPath", section: { frame: FLAT, outer: disc(NaN, 1), holes: [] }, path: { pieces: [] }, orientation: "perpendicular" })],
    ["sweepPath, no path and no twist", { operation: "sweep", detail: "the path needs 1…1000 segments", input: "a 1-piece section along a 0-piece path" }, (k) => k.take({ op: "sweepPath", section: { frame: FLAT, outer: disc(10, 1), holes: [] }, path: { pieces: [] }, orientation: "perpendicular", twist: NaN })],
    ["sweepPath, no section", { operation: "sweep", detail: "every loop of the section needs at least one piece", input: "a 0-piece section along a 1-piece path" }, (k) => k.take({ op: "sweepPath", section: { frame: FLAT, outer: { segments: [] }, holes: [] }, path: up, orientation: { direction: [0, NaN, 1] } })],
    ["screwSweep, no section", { operation: "coil", detail: "the section needs at least one piece", input: "a 0-piece section, pitch NaN mm, 2 turns" }, (k) => k.take({ op: "screwSweep", section: { segments: [] }, frame: AXIAL, axis: Z, pitch: NaN, turns: 2 })],
    ["revolve, no section", { operation: "revolve", detail: "the section needs at least one piece", input: "a 0-piece section turned NaN°" }, (k) => k.take({ op: "revolve", section: { segments: [] }, frame: AXIAL, axis: Y, angle: NaN })],
    ["revolveProfiles, no profile", { operation: "revolve", detail: "no profile to revolve", input: "0 profile(s), 0 curves, from NaN° through 90°" }, (k) => k.take({ op: "revolveProfiles", profiles: [], frame: AXIAL, axis: Y, span: { start: NaN, sweep: 90 } })],
    ["loftProfiles, one section", { operation: "loft", detail: "a loft needs two or more sections, one of them a profile", input: "1 sections" }, (k) => k.take({ op: "loftProfiles", sections: [{ ...on(NaN) }] })],
    ["loftProfiles, holes that differ", { operation: "loft", detail: "every section needs the same number of holes", input: "2 sections" }, (k) => k.take({ op: "loftProfiles", sections: [on(0), on(NaN, 1)] })],
    ["loftProfiles, holes and a point", { operation: "loft", detail: "a loft to a point takes sections without holes", input: "2 sections" }, (k) => k.take({ op: "loftProfiles", sections: [on(0, 1), { point: [0, 0, NaN] }] })],
    ["wrap, no profile", { operation: "wrap", detail: "no profile to wrap", input: "0 profile(s), 0 curves, radius NaN to 5 mm round a wall of radius 20 mm" }, (k) => k.take({ op: "wrap", profiles: [], frame: { ...FLAT, origin: [0, 0, 20] }, wall, from: NaN, to: 5 })],
  ])("says the first of two faults: %s", (_, said, call) => {
    expect(refusal(kernel, call)).toEqual(said);
  });

  const curved = (weights: number[]): ProfileLoop => ({ segments: [
    { kind: "bezier", from: [9, 0], to: [11, 0], pieces: [[[9, 0], [10, 2], [11, 0]]], weights: [weights], curveId: "b" }, { kind: "line", from: [11, 0], to: [9, 0], curveId: "l" },
  ] });
  const along = (points: Vec3[], weights: number[]): Call => (k) =>
    k.take({ op: "sweepPath", section: { frame: FLAT, outer: disc(0, 1), holes: [] }, path: { pieces: [{ kind: "bezier", points, weights, curveId: "p" }] }, orientation: "perpendicular" });

  it.each<[string, Call]>([
    ["more", along([[0, 0, 0], [0, 0, 10]], [1, 1, 1])],
    ["fewer", along([[0, 0, 0], [0, 0, 5], [0, 0, 10]], [1, 1])],
  ])("refuses a path with %s weights than points", (_, call) => {
    expect(refusal(kernel, call)).toEqual({ operation: "sweep", detail: "Standard_ConstructionError: Geom_BSplineCurve: Weights and Poles array size mismatch", input: "a 1-piece section along a 1-piece path" });
  });

  it("refuses a path without points as one without a direction", () => {
    expect(refusal(kernel, along([], [])).detail).toBe("a path segment has no direction");
  });

  const few: [string, (section: ProfileLoop) => Call][] = [
    ["sweepPath", (s) => (k) => k.take({ op: "sweepPath", section: { frame: FLAT, outer: s, holes: [] }, path: up, orientation: "perpendicular" })],
    ["sweepPath round a corner", (s) => (k) => k.take({ op: "sweepPath", section: { frame: FLAT, outer: s, holes: [] }, path: { pieces: [...up.pieces, { kind: "line", from: [10, 0, 20], to: [40, 0, 20], curveId: "q" }] }, orientation: "perpendicular" })],
    ["a twisted sweepPath", (s) => (k) => k.take({ op: "sweepPath", section: { frame: FLAT, outer: s, holes: [] }, path: up, orientation: "perpendicular", twist: 30 })],
    ["screwSweep", (s) => (k) => k.take({ op: "screwSweep", section: s, frame: AXIAL, axis: Z, pitch: 5, turns: 2 })],
    ["revolve", (s) => (k) => k.take({ op: "revolve", section: s, frame: AXIAL, axis: Y, angle: 90 })],
    ["extrude", (s) => (k) => k.take({ op: "extrude", profiles: [{ outer: s, holes: [], area: 1 }], frame: FLAT, extent: { type: "distance", distance: 5, direction: "positive" } })],
    ["wrap", (s) => (k) => k.take({ op: "wrap", profiles: [{ outer: s, holes: [], area: 1 }], frame: { ...FLAT, origin: [0, 0, 20] }, wall, from: 19, to: 21 })],
  ];
  it.each(few)("refuses a drawn curve with fewer weights than points: %s", (_, of) => {
    expect(refusal(kernel, of(curved([1, 1]))).detail).toBe("piece b has fewer weights than points");
    expect(kernel.take({ op: "measure", body: of(curved([1, 1, 1]))(kernel).body }).volume_mm3).toBeGreaterThan(0);
  });

  it.each(few)("refuses a drawn curve with a part that has no points: %s", (_, of) => {
    const section: ProfileLoop = { segments: [
      { kind: "bezier", from: [9, 0], to: [11, 0], pieces: [[[9, 0], [10, 2], [11, 0]], []], curveId: "b" }, { kind: "line", from: [11, 0], to: [9, 0], curveId: "l" },
    ] };
    expect(refusal(kernel, of(section)).detail).toBe("piece b has a part without points");
  });

  it("refuses a coil of a curve with more weights than points", () => {
    const call: Call = (k) => k.take({ op: "screwSweep", section: curved([1, 1, 1, 1]), frame: AXIAL, axis: Z, pitch: 5, turns: 2 });
    expect(refusal(kernel, call).detail).toBe("the kernel could not make the wall side:b");
  });
});

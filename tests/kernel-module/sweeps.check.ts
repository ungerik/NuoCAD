// What only the module says of its sweeps: how it found an answer, and how well it knows where the faces came from.

import { describe, expect, it } from "vitest";
import { initReplicadKernel } from "../../src/kernel/replicad.js";
import type { Frame, GeometryKernel, ProfileLoop, Vec3 } from "../../src/kernel/types.js";
import { FLAT, plate } from "./exercise.js";
import { failureOf, openModule } from "./module.js";

const AXIAL: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
const disc = (x: number, r: number): ProfileLoop => ({ segments: [{ kind: "circle", center: [x, 0], r, curveId: "wire" }] });

describe("helical bodies", () => {
  // tests/helix.test.ts asks the same of today's adapter, by a search that throws.
  it("are told apart by their boxes, without a search of their distance", async () => {
    const kernel = await openModule();
    const coil = (x: number, turns: number) => kernel.screwSweep(disc(10, 1), { ...AXIAL, origin: [x, 0, 0] }, { origin: [x, 0, 0], direction: [0, 0, 1] }, 3, turns).body;
    const a = coil(0, 6), b = coil(100, 3);
    /** How often the last operation searched a distance. Each starts the record anew, and one that fills it would hide some. */
    const searches = () => {
      const calls = kernel.instance.debugArea()!.calls;
      expect(calls[0]!.order).toBe(1);
      return calls.filter((c) => c.text === "nk_distance").reduce((n, c) => n + c.repeats, 0);
    };
    expect(kernel.meets(a, a)).toBe(true);
    expect(searches()).toBe(1);
    expect(kernel.meets(a, b)).toBe(false);
    expect(searches()).toBe(0);
  });
});

describe("a full turn", () => {
  it("runs from -360 to 0 degrees or from 0 to 360 by the signs of its frame's zeros, as on today's adapter", async () => {
    const kernel = await openModule(), today = await initReplicadKernel();
    const ring: ProfileLoop = { segments: ([[5, 0, 6, 0], [6, 0, 6, 2], [6, 2, 5, 2], [5, 2, 5, 0]] as const).map(([a, b, c, d], i) => ({ kind: "line", from: [a, b], to: [c, d], curveId: `c${i}` })) };
    // A frame as a cross product leaves it (wallFrame in src/ops/threadcut.ts), and the same with every zero positive.
    const frame: Frame = { origin: [40, 0, 0], xDir: [-0, -1, 0], yDir: [-0, 0, -1], normal: [1, 0, 0] };
    const plain: Frame = { origin: [40, 0, 0], xDir: [0, -1, 0], yDir: [0, 0, -1], normal: [1, 0, 0] };
    const angles = (k: Pick<GeometryKernel, "revolve" | "faceSurfaces">, f: Frame) => {
      const { body } = k.revolve(ring, f, { origin: [0, 0], direction: [0, 1] }, 360);
      return k.faceSurfaces(body).flatMap((s) => (s.kind === "cylinder" ? [s.angles.map((a) => Math.round(a * 180 / Math.PI))] : []));
    };
    for (const k of [kernel, today]) expect([angles(k, frame), angles(k, plain)]).toEqual([[[-360, 0], [0, 360]], [[0, 360], [0, 360]]]);
  });
});

describe("a twisted sweep whose path crosses the profile's plane twice", () => {
  it("starts where the path is nearest to the middle of the outline's points, as on today's adapter", async () => {
    const kernel = await openModule(), today = await initReplicadKernel();
    // The round end holds most of the points, so their middle lies nearer the second crossing (x = 12), the area's the first.
    const outer: ProfileLoop = { segments: [
      { kind: "line", from: [0.5, 0], to: [9.5, 0], curveId: "a" }, { kind: "arc", from: [9.5, 0], to: [9.5, 2], center: [9.5, 1], mid: [10.5, 1], ccw: true, curveId: "b" },
      { kind: "line", from: [9.5, 2], to: [0.5, 2], curveId: "c" }, { kind: "line", from: [0.5, 2], to: [0.5, 0], curveId: "d" },
    ] };
    const line = (x: number, from: number, to: number) => ({ kind: "line", from: [x, 0, from], to: [x, 0, to], curveId: "p" }) as const;
    const half = (x: number, z: number, radius: number, start: number) => ({ kind: "arc", center: [x, 0, z], x: [1, 0, 0], y: [0, 0, 1], radius, start, end: start + 180, curveId: "p" }) as const;
    const pieces = [line(0, -2, 2), half(-15, 2, 15, 0), line(-30, 2, -2), half(-9, -2, 21, 180), line(12, -2, 2)];
    const [there, here] = [today, kernel].map((k) => k.measure(k.sweepPath({ frame: FLAT, outer, holes: [] }, { pieces }, "perpendicular", 5).body).volume_mm3);
    expect(there).toBeCloseTo(1632.0255, 3);
    expect(here).toBeCloseTo(there!, 3);
  });
});

describe("the history of a sweep", () => {
  it("says whether the kernel's own record or a point of the face names a wall, and that no body went in", async () => {
    const kernel = await openModule(), square = plate(4, 4, []), up = { kind: "line", from: [2, 2, 0], to: [2, 2, 20], curveId: "p" } as const;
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
    const kernel = await openModule(), square = plate(4, 4, []), line = (from: Vec3, to: Vec3) => ({ kind: "line", from, to, curveId: "p" }) as const;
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

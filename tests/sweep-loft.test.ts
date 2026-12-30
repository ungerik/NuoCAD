// solid.sweep, surface.sweep, solid.loft and surface.loft (docs/plans/2026-12-07-surfaces.md, slice T3), ported from
// solidcraft at b01cd951 (crates/engine/src/cmd/features.rs sweep and loft, crates/engine/src/cmd/surface.rs
// surface_sweep and surface_loft, crates/doc/src/eval.rs path_segments_at). The values are closed forms: a disc of area
// A swept a length L along a path that turns slower than its radius makes A·L (Pappus along a curve); scaled linearly
// to k at the end, A·L·(1 + k + k²)/3; a ruled loft of similar sections a frustum, h/3·(A₁ + A₂ + √(A₁A₂)).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { replayLog } from "../src/ops/player.js";
import type { Result } from "../src/ops/errors.js";
import { gaussKronrod } from "./gauss-kronrod.js";
import { expectClose, kernel, meta, must, onReplicad, solver } from "./support.js";

type P2 = [number, number];

const measures = (ops: PilotCadOps, name: string) => must(ops.inspect.measure({ body: name })).bodies[0]!.measures;
const volume = (ops: PilotCadOps, name: string) => measures(ops, name).volume_mm3!;
const area = (ops: PilotCadOps, name: string) => measures(ops, name).area_mm2;
const topology = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!.topology!;
const π = Math.PI;

/** What a refused call says, and that it changed nothing. */
function refusal(r: Result<unknown>, code = "BadParams"): string {
  if (r.ok) throw new Error("expected a refusal, got a committed result");
  expect(r.error.sideEffects).toBe("none");
  expect(r.error.code).toBe(code);
  return r.error.what;
}

let sketches = 0;

/** A finished sketch on `plane` drawn by `draw`; its step id and the ids of the curves and points it made. */
function sketch(ops: PilotCadOps, name: string, plane: unknown, draw: (o: PilotCadOps) => unknown): { id: string; curves: string[]; points: string[] } {
  const id = must(ops.sketch.create({ plane, name: `${name} ${++sketches}` } as never, meta(ops, name))).feature;
  const made: { created?: { curves: string[]; points: string[] } }[] = [];
  const recording = new Proxy(ops.sketch, {
    get: (t, k) => {
      const v = (t as unknown as Record<string | symbol, unknown>)[k];
      return typeof v === "function" ? (...args: unknown[]) => {
        const r = (v as (...a: unknown[]) => Result<{ created?: { curves: string[]; points: string[] } }>).apply(t, args);
        if (r.ok) made.push(r.value);
        return r;
      } : v;
    },
  });
  draw(Object.assign(Object.create(ops) as PilotCadOps, { sketch: recording }));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return { id, curves: made.flatMap((m) => m.created?.curves ?? []), points: made.flatMap((m) => m.created?.points ?? []) };
}

/** A plane parallel to XY at height `z`. */
const at = (z: number) => ({ origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });

/** A disc of radius `r` on the YZ plane through x = `x` (its centre (x, cy, cz) in the world). */
const disc = (ops: PilotCadOps, x = 0, r = 1, c: P2 = [0, 0]) =>
  sketch(ops, "Disc", { origin: [x, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, (o) => must(o.sketch.circleCenter({ center: c, radius: r }, meta(o, "the disc"))));

/** A path on XY: the line (0,0)–(`length`,0) (drawn from `from`), then with `bend` a quarter arc about (10,10) to (20,10). */
function path(ops: PilotCadOps, from: "start" | "end" = "start", bend = false, plane: unknown = "XY", length = 10): { id: string; curves: string[] } {
  return sketch(ops, "Path", plane, (o) => {
    const points: [P2, P2] = from === "start" ? [[0, 0], [length, 0]] : [[length, 0], [0, 0]];
    must(o.sketch.line({ points }, meta(o, "the straight")));
    if (bend) must(o.sketch.arcCenterPoint({ center: [10, 10], start: [10, 0], sweep: 90 }, meta(o, "the bend")));
  });
}

// solid.sweep is the 3D sketches plan's (W9, #82); these cases, written for slice T3's own sweep before #82 landed, check
// it against the same closed forms, so the solid and the surface sweep agree.
describe("solid.sweep", () => {
  // Value: protects=a profile carried along a straight and a bent path keeps its section (A·L), the path runs from its
  // end nearest the profile whichever way it was drawn, and the faces are named by the profile's curve with start and
  // end caps; fails_when=the path is followed from the far end or the faces lose their curve roles; why_new=T3 of the
  // surfaces plan; seam=Replayer.sweep, ReplicadKernel.sweepPath.
  it("carries a profile along a path", () => {
    const ops = new PilotCadOps(kernel, solver);
    const d = disc(ops);
    const straight = path(ops);
    const rod = must(ops.solid.sweep({ sketch: d.id, path_sketch: straight.id, path: straight.curves, name: "Rod" }, meta(ops, "a rod")));
    expectClose(volume(ops, "Rod"), 10 * π, 1e-6);
    expect(topology(ops, rod.feature).faces.map((f) => f.role).sort()).toEqual([`side:${d.curves[0]}`, "end", "start"].sort());
    const bent = path(ops, "start", true);
    must(ops.solid.sweep({ sketch: d.id, path_sketch: bent.id, path: bent.curves, name: "Elbow" }, meta(ops, "an elbow")));
    expectClose(volume(ops, "Elbow"), 10 * π + 5 * π * π, 1e-6);
    expectClose(measures(ops, "Elbow").bbox.max.slice(0, 2), [21, 10], 1e-6);
    // Drawn from its far end, the path still runs from the profile.
    const back = path(ops, "end");
    must(ops.solid.sweep({ sketch: d.id, path_sketch: back.id, path: back.curves, name: "Back" }, meta(ops, "drawn backwards")));
    expectClose(volume(ops, "Back"), 10 * π, 1e-6);
    expectClose([measures(ops, "Back").bbox.min[0], measures(ops, "Back").bbox.max[0]], [0, 10], 1e-6);
    // A profile at the path's far end sweeps back along it.
    const far = disc(ops, 10);
    must(ops.solid.sweep({ sketch: far.id, path_sketch: straight.id, path: straight.curves, name: "Flare" }, meta(ops, "from the far end")));
    expectClose(volume(ops, "Flare"), 10 * π, 1e-6);
    expectClose([measures(ops, "Flare").bbox.min[0], measures(ops, "Flare").bbox.max[0]], [0, 10], 1e-6);
    // A direction fixes the disc's turn about the path.
    must(ops.solid.sweep({ sketch: d.id, path_sketch: bent.id, path: bent.curves, orientation: [0, 0, 1], name: "Fixed" }, meta(ops, "turn fixed by z")));
    expectClose(volume(ops, "Fixed"), 10 * π + 5 * π * π, 1e-6);
    // Kept parallel round a quarter bend, the disc would end lying along the path: refused, as upstream's is.
    expect(refusal(ops.solid.sweep({ sketch: d.id, path_sketch: bent.id, path: bent.curves, orientation: "parallel", name: "Parallel" }, meta(ops, "without turning")))).toMatch(/kept parallel/);
  });

  // Value: protects=a sweep cuts and joins as an extrude does, an amend of its path rebuilds it and replays the same
  // from the log, and an end scale (not ported on this sweep) is refused by name; fails_when=the boolean scope or the
  // amend is not wired for sweeps; why_new=T3; seam=Replayer.sweep's boolScope, PilotCadOps.amend.
  it("cuts a groove, amends and replays", () => {
    const ops = new PilotCadOps(kernel, solver);
    const base = sketch(ops, "Block sketch", "XY", (o) => must(o.sketch.rectangleTwoPoint({ p0: [-5, -5], p1: [15, 5] }, meta(o, "the block"))));
    must(ops.solid.extrude({ sketch: base.id, distance: 5, name: "Block" }, meta(ops, "the block")));
    // The disc's centre on the block's top edge, the path through it.
    const d = disc(ops, 0, 1, [0, 5]);
    const straight = path(ops, "start", false, at(5));
    const groove = must(ops.solid.sweep({ sketch: d.id, path_sketch: straight.id, path: straight.curves, operation: "cut" }, meta(ops, "a groove")));
    expectClose(volume(ops, "Block"), 1000 - 5 * π, 1e-6);
    expect(refusal(ops.amend(groove.feature, { scale: 2 }, meta(ops, "a flared groove")))).toMatch(/scale/);
    // The path's first half only: half the groove.
    const half = path(ops, "start", false, at(5), 5);
    must(ops.amend(groove.feature, { path_sketch: half.id, path: half.curves }, meta(ops, "a shorter groove")));
    expectClose(volume(ops, "Block"), 1000 - 2.5 * π, 1e-6);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expectClose(must(fresh.inspect.measure({ body: "Block" })).bodies[0]!.measures.volume_mm3!, 1000 - 2.5 * π, 1e-6);
    must(ops.undo(meta(ops, "back to the whole groove")));
    expectClose(volume(ops, "Block"), 1000 - 5 * π, 1e-6);
    must(ops.solid.sweep({ sketch: d.id, path_sketch: straight.id, path: straight.curves, operation: "join" }, meta(ops, "a bead")));
    expectClose(volume(ops, "Block"), 1000 + 5 * π, 1e-6);
  });

  // Value: protects=what is not ported is refused by name, and a path that does not chain is refused before anything
  // lands; fails_when=an unported param is dropped silently or a bad sweep lands a
  // failed step; why_new=T3 (owner decision: unported params refused by name); seam=sweepParamsError, landTried.
  it("refuses what it cannot build", () => {
    const ops = new PilotCadOps(kernel, solver);
    const d = disc(ops);
    const straight = path(ops);
    const call = (extra: Record<string, unknown>) => ops.solid.sweep({ sketch: d.id, path_sketch: straight.id, path: straight.curves, ...extra } as never, meta(ops, "refused"));
    expect(refusal(call({ scale: 0.5 }))).toMatch(/scale/);
    expect(refusal(call({ rails: [] }))).toMatch(/rails/);
    expect(refusal(call({ path_body: "Body1" }))).toMatch(/path_body/);
    expect(refusal(call({ scale: 2 }))).toMatch(/scale must be absent/);
    expect(refusal(call({ whole_curves: false }))).toMatch(/whole_curves/);
    expect(refusal(call({ orientation: "sideways" }))).toMatch(/perpendicular/);
    expect(refusal(call({ path: ["nope"] }))).toMatch(/unknown path curve/);
    const apart = sketch(ops, "Apart", "XY", (o) => {
      must(o.sketch.line({ points: [[0, 0], [10, 0]] }, meta(o, "one")));
      must(o.sketch.line({ points: [[20, 0], [30, 0]] }, meta(o, "another")));
    });
    expect(refusal(ops.solid.sweep({ sketch: d.id, path_sketch: apart.id, path: apart.curves }, meta(ops, "apart")))).toMatch(/not connected end to end/);
    // A path that bends tighter than the profile reaches lands on this sweep (TODOS: the guard surface.sweep has).
    expect(ops.getState().steps.filter((s) => s.command === "solid.sweep")).toHaveLength(0);
  });
});

describe("GeometryKernel sweepSheet at a corner", () => {
  // Value: protects=a path whose line meets its arc at a corner (a drag that broke their tangency) still sweeps into a
  // surface: OCCT's mitre fails there, so the sweep is built again with the curve carried round the corner as
  // transformed; fails_when=the fallback is dropped and such a path is refused as crossing itself; why_new=T3 (found recording the
  // sweep-loft session); seam=mitredOrTransformed; no_claim=the corner's exact shape (upstream mitres it).
  it("sweeps a path with a corner into an arc", () => {
    type V3 = [number, number, number];
    const xy = { origin: [0, 0, 0] as V3, xDir: [1, 0, 0] as V3, yDir: [0, 1, 0] as V3, normal: [0, 0, 1] as V3 };
    const yz = { origin: [0, 0, 0] as V3, xDir: [0, 1, 0] as V3, yDir: [0, 0, 1] as V3, normal: [1, 0, 0] as V3 };
    const circle = [{ kind: "circle" as const, center: [0, 0] as P2, r: 1, curveId: "c" }];
    // The line ends 0.5 below the arc's start tangent: a corner of about 3°.
    const e: P2 = [10, -0.5], c: P2 = [10, 10];
    const r = Math.hypot(e[0] - c[0], e[1] - c[1]), t0 = Math.atan2(e[1] - c[1], e[0] - c[0]);
    const on = (t: number): P2 => [c[0] + r * Math.cos(t0 + t), c[1] + r * Math.sin(t0 + t)];
    const segments = [
      { kind: "line" as const, from: [0, 0] as P2, to: e, curveId: "l" },
      { kind: "arc" as const, from: e, to: on(π / 4), center: c, mid: on(π / 8), ccw: true, curveId: "a" },
    ];
    const made = kernel.sweepSheet([circle], yz, { frame: xy, segments }, { orientation: "perpendicular", faced: true, solid: false });
    // About the circle's length along the path's (10 + r·π/4), within the corner's few mm².
    expectClose(kernel.measure(made.body).area_mm2, 2 * π * (Math.hypot(...e) + (r * π) / 4), 0.05);
  });
});

describe("surface.sweep", () => {
  // Value: protects=curves swept along a path make walls without caps (L·length), a closed curve an open tube that
  // stays a surface, and stays_surface false is refused when the shells do not close, nor a path bending too tight;
  // fails_when=caps are added or the faced rule turns the walls, or the open edges lose their start/end/rim roles; why_new=T3; seam=ReplicadKernel.sweepSheet.
  it("sweeps curves into a surface", () => {
    const ops = new PilotCadOps(kernel, solver);
    const wall = sketch(ops, "Wall", { origin: [0, 0, 0], x_dir: [0, 1, 0], y_dir: [0, 0, 1] }, (o) => must(o.sketch.line({ points: [[0, 0], [2, 0]] }, meta(o, "a strip"))));
    const straight = path(ops);
    const made = must(ops.surface.sweep({ sketch: wall.id, curves: wall.curves, path_sketch: straight.id, path: straight.curves, name: "Strip" }, meta(ops, "a strip")));
    expectClose(area(ops, "Strip"), 20, 1e-6);
    expect(measures(ops, "Strip").volume_mm3 ?? null).toBeNull();
    expect(topology(ops, made.feature).faces.map((f) => f.role)).toEqual([`side:${wall.curves[0]}`]);
    // Its open edges by where they lie, not by position: the profile (start), the far end, and the two rims its ends
    // draw along the path (numbered by position, as any two edges with one role are).
    const strip = `side:${wall.curves[0]}`;
    expect(topology(ops, made.feature).edges.map((e) => e.role).sort()).toEqual([`${strip}|end`, `${strip}|rim`, `${strip}|rim#2`, `${strip}|start`]);
    const d = disc(ops);
    must(ops.surface.sweep({ sketch: d.id, path_sketch: straight.id, path: straight.curves, name: "Tube" }, meta(ops, "a tube")));
    expectClose(area(ops, "Tube"), 20 * π, 1e-6);
    const bent = path(ops, "start", true);
    must(ops.surface.sweep({ sketch: wall.id, curves: wall.curves, path_sketch: bent.id, path: bent.curves, name: "Ribbon" }, meta(ops, "a ribbon")));
    // The strip lies in the bend's plane, inside it: its centre line turns at radius 9.
    expectClose(area(ops, "Ribbon"), 20 + 9 * π, 1e-6);
    expect(refusal(ops.surface.sweep({ sketch: wall.id, curves: wall.curves, path_sketch: straight.id, path: straight.curves, twist: 10 } as never, meta(ops, "twist")))).toMatch(/twist/);
    expect(refusal(ops.surface.sweep({ sketch: wall.id, curves: wall.curves, path_sketch: straight.id, path: straight.curves, operation: "join" } as never, meta(ops, "join")))).toMatch(/operation/);
    // A path bending tighter than the curves reach from it would cross itself: refused before anything lands.
    const tight = sketch(ops, "Tight", "XY", (o) => must(o.sketch.arcCenterPoint({ center: [0, 0.5], start: [0, 0], sweep: 90 }, meta(o, "a tight bend"))));
    expect(refusal(ops.surface.sweep({ sketch: d.id, path_sketch: tight.id, path: tight.curves }, meta(ops, "too tight")))).toMatch(/bends tighter/);
  });

  // An L whose second leg runs along the path (upstream a_sheet_sweep_with_a_leg_along_its_path_is_refused, #34115): the
  // first leg alone is a band of area 10.
  it("refuses a profile curve that runs along the path", () => {
    const ops = new PilotCadOps(kernel, solver);
    const ell = sketch(ops, "Ell", "XZ", (o) => must(o.sketch.line({ points: [[-1, 0], [0, 0], [0, -1]] }, meta(o, "an L"))));
    const up = sketch(ops, "Up", "YZ", (o) => must(o.sketch.line({ points: [[0, 0], [0, 10]] }, meta(o, "the path"))));
    const along = (curves: string[], name: string) => ops.surface.sweep({ sketch: ell.id, curves, path_sketch: up.id, path: up.curves, name }, meta(ops, name));
    for (const curves of [ell.curves, ell.curves.slice(1)]) expect(refusal(along(curves, "Lost leg"))).toMatch(/a profile curve runs along the path: the wall it sweeps has no width/);
    must(along(ell.curves.slice(0, 1), "Band"));
    expectClose(area(ops, "Band"), 10, 1e-9);
  });

  // Upstream surface_sweep_refuses_a_3d_sketch_profile_with_what_to_do (#35787).
  it("refuses a profile curve of a 3D sketch, saying what to draw", () => {
    const ops = new PilotCadOps(kernel, solver);
    const prof = must(ops.sketch.create3d({ name: "Prof" }, meta(ops, "a 3D sketch"))).feature;
    const wire = must(ops.sketch.spline3d({ points: [[0, 0, 0], [0, 4, 3], [0, -2, 8], [0, 1, 12]] }, meta(ops, "a wire"))).created!.wires![0]!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    const along = sketch(ops, "Along", "XY", (o) => must(o.sketch.splineFitPoint({ points: [[0, 0], [15, 5], [30, 0], [45, -5]] }, meta(o, "the path"))));
    const what = refusal(ops.surface.sweep({ sketch: prof, curves: [wire], path_sketch: along.id, path: along.curves }, meta(ops, "a wire swept")));
    expect(what).toContain(`the profile curve \`${wire}\` is drawn in a 3D sketch`);
    expect(what).toContain("draw the profile in a sketch on the plane it lies in");
  });
});

describe("solid.sweep refuses what crosses itself", () => {
  // Upstream's block 400 × 400 × 300 below z 0 with a profile across the start of a path drawn on XY.
  const block = 400 * 400 * 300;
  const swept = (x_dir: P2, profile: (o: PilotCadOps) => unknown, along: (o: PilotCadOps) => unknown, extra: Record<string, unknown> = {}) => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.solid.box({ corner: [-200, -200, -300], length: 400, width: 400, height: 300, name: "Base" } as never, meta(ops, "the block")));
    const p = sketch(ops, "P", { origin: [0, 0, 0], x_dir: [...x_dir, 0], y_dir: [0, 0, 1] }, profile);
    const w = sketch(ops, "W", "XY", along);
    return { ops, r: ops.solid.sweep({ sketch: p.id, path_sketch: w.id, path: w.curves, ...extra } as never, meta(ops, "the sweep")) };
  };
  const disc = (radius: number) => (o: PilotCadOps) => must(o.sketch.circleCenter({ center: [0, 0], radius }, meta(o, "a disc")));
  const rectangle = (p0: P2, p1: P2) => (o: PilotCadOps) => must(o.sketch.rectangleTwoPoint({ p0, p1 }, meta(o, "a rectangle")));
  const spline = (...points: P2[]) => (o: PilotCadOps) => must(o.sketch.splineControlPoint({ points } as never, meta(o, "a spline")));
  /** The parabola y = (x − 10)²/10 − 10: radius 5 at (10, −10), 29.578857151 long, turning by 2 atan 2. */
  const parabola = spline([0, 0], [10, -20], [20, 0]), across: P2 = [2 / Math.sqrt(5), 1 / Math.sqrt(5)], length = 29.578_857_151;

  // The largest disc that the next test's bend takes; the volume is OCCT's own integration.
  it("joins and cuts a profile that just fits a bend, to its volume", onReplicad(() => {
    const half = (π * 4.99 * 4.99 * length) / 2;
    for (const [operation, want] of [["join", half], ["cut", -half]] as const) {
      // The whole block is far larger than the tube, so its volume is read as exactly as OCCT can.
      const { ops, r } = swept(across, disc(4.99), parabola, { operation });
      must(r);
      expect(Math.abs(gaussKronrod(ops, "Base").volume - block - want)).toBeLessThan(1e-3 * half);
    }
  }));

  it("joins and cuts that profile on the kernel the app runs on, too", () => {
    const half = (π * 4.99 * 4.99 * length) / 2;
    for (const [operation, want] of [["join", half], ["cut", -half]] as const) {
      const { ops, r } = swept(across, disc(4.99), parabola, { operation });
      must(r);
      expect(Math.abs(volume(ops, "Base") - block - want)).toBeLessThan(1e-3);
    }
  });

  // The tube lies evenly about z 0, the top of the block: half of it is a half disc carried along the path. The top has a
  // strip 2r wide of it, its two ends are half discs, and the half disc's centre lies 4r/3π below. The two halves share the
  // tube's own closed form, whatever the bend. A fixed order put the largest off by 266 mm³ (23 %) and 77 mm².
  it.each([3, 4, 4.5, 4.9, 4.99])("measures what a cut, a join and an intersection leave of a tube of radius %d round that bend", (radius) => {
    const half = (π * radius * radius * length) / 2, skin = π * radius * length + π * radius * radius, strip = 2 * radius * length;
    for (const [operation, wantVolume, wantArea] of [["cut", 36_000 - half, 9_600 + skin - strip], ["join", 36_000 + half, 9_600 + skin - strip], ["intersect", half, skin + strip]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.solid.box({ corner: [-20, -40, -10], length: 60, width: 60, height: 10, name: "Base" } as never, meta(ops, "the block")));
      const p = sketch(ops, "P", { origin: [0, 0, 0], x_dir: [...across, 0], y_dir: [0, 0, 1] }, disc(radius));
      const w = sketch(ops, "W", "XY", parabola);
      must(ops.solid.sweep({ sketch: p.id, path_sketch: w.id, path: w.curves, operation } as never, meta(ops, "the sweep")));
      const m = measures(ops, "Base");
      expect(Math.abs(m.volume_mm3! - wantVolume)).toBeLessThan(1e-3);
      expect(Math.abs(m.area_mm2 - wantArea)).toBeLessThan(1e-3);
      if (operation !== "intersect") continue;
      expect(Math.abs(m.center_of_mass![0] - 10)).toBeLessThan(1e-4);
      expect(Math.abs(m.center_of_mass![2] + (4 * radius) / (3 * π))).toBeLessThan(1e-4);
    }
  });

  // The tube's walls close round its section where the disc starts, there on the plane that halves it: here at its top.
  it("measures half of it with the line where its walls close off the cut", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.solid.box({ corner: [-20, -40, -10], length: 60, width: 60, height: 10, name: "Base" } as never, meta(ops, "the block")));
    const p = sketch(ops, "P", { origin: [0, 0, 0], x_dir: [0, 0, 1], y_dir: [...across, 0] }, disc(4.99));
    const w = sketch(ops, "W", "XY", parabola);
    must(ops.solid.sweep({ sketch: p.id, path_sketch: w.id, path: w.curves, operation: "cut" } as never, meta(ops, "the sweep")));
    expect(Math.abs(volume(ops, "Base") - 36_000 + (π * 4.99 * 4.99 * length) / 2)).toBeLessThan(1e-3);
  });

  // Split Body holds the pieces against the body by their volumes, and refused these: "the kernel lost part of the body".
  it.each([3, 4.99])("splits a tube of radius %d along that bend into its two halves", (radius) => {
    const ops = new PilotCadOps(kernel, solver);
    const p = sketch(ops, "P", { origin: [0, 0, 0], x_dir: [...across, 0], y_dir: [0, 0, 1] }, disc(radius));
    const w = sketch(ops, "W", "XY", parabola);
    must(ops.solid.sweep({ sketch: p.id, path_sketch: w.id, path: w.curves, name: "Tube" } as never, meta(ops, "the sweep")));
    must(ops.solid.splitBody({ body: "Tube", plane: "XY" }, meta(ops, "in two halves")));
    const halves = must(ops.inspect.measure({})).bodies.map((b) => b.measures.volume_mm3!);
    expect(halves).toHaveLength(2);
    for (const v of halves) expect(Math.abs(v - (π * radius * radius * length) / 2)).toBeLessThan(1e-3);
  });

  // Value: protects=upstream a_sweep_too_wide_for_its_path_says_so_whatever_its_operation and ..._gives_its_reason_wherever_
  // the_operation_stops (#39597): a disc wider than the path's tightest bend is refused with the place and the sizes, the
  // same for every operation, and one just inside it is swept to its volume; the reach counts towards the inside of the
  // bend only, so a profile that reaches further on the outside builds; fails_when=a fold lands, the boolean's own words
  // come first, or the outside counts; why_new=OCCT builds the fold and calls it valid; seam=twist.ts foldingBend,
  // replay sweepFlaw, saying.
  it("refuses a profile too wide for a bend, by its reach towards the inside", () => {
    const words = "the profile reaches too far into a bend in the path: at (10, -10, 0) the path's radius is 5 mm and the profile reaches 6 mm towards the inside of the bend";
    for (const operation of ["new", "join", "cut", "intersect"]) expect(refusal(swept(across, disc(6), parabola, { operation }).r)).toContain(words);
    // 6 mm towards the outside, 2 towards the inside: its centre runs 2 mm outside the path.
    const outward = swept(across, rectangle([-2, 0], [6, 4]), parabola, { name: "Rail" });
    const inward = swept(across, rectangle([-6, 0], [2, 4]), parabola, { name: "Rail" });
    const [good, bad] = outward.r.ok ? [outward, inward] : [inward, outward];
    must(good.r);
    expectClose(volume(good.ops, "Rail"), 32 * (length + 2 * 2 * Math.atan(2)), 1e-3);
    expect(refusal(bad.r)).toContain("the path's radius is 5 mm and the profile reaches 6 mm towards the inside of the bend");
    const cases: [P2, (o: PilotCadOps) => unknown, P2[]][] = [
      [[-0.3527698366671525, 0.9357101273032319], disc(18.14239242185207), [[0, 0], [23.66, 8.92], [10.02, -8.11], [34.03, -11.42]]],
      [[0.16507493122006012, -0.9862810284511674], disc(1.4919250854821764), [[0, 0], [-11.83, -1.98], [30.64, -10.68], [2.67, -27.4]]],
      [[0.507197616901908, 0.8618297844754643], rectangle([-4.960221, -2], [4.305341, 2]), [[0, 0], [33.95, -19.98], [20.65, -0.92], [28.71, 17.14]]],
    ];
    for (const [x, profile, points] of cases) {
      const why = refusal(swept(x, profile, spline(...points)).r);
      expect(why).toContain("the profile reaches too far into a bend in the path");
      for (const operation of ["join", "cut"]) expect(refusal(swept(x, profile, spline(...points), { operation }).r)).toBe(why);
    }
    // An arc folds a profile that reaches past its centre, and none that stays short of it.
    const bend = (o: PilotCadOps) => must(o.sketch.arcCenterPoint({ center: [0, 5], start: [0, 0], sweep: 90 }, meta(o, "a bend")));
    expect(refusal(swept([0, 1], disc(6), bend).r)).toContain("the path's radius is 5 mm and the profile reaches 6 mm");
    const quarter = swept([0, 1], disc(4.9), bend, { name: "Elbow" });
    must(quarter.r);
    expectClose(volume(quarter.ops, "Elbow"), π * 4.9 * 4.9 * 5 * (π / 2), 1e-6);
  });

  // Value: protects=upstream a_disc_swept_leaning_into_its_own_return_is_refused (#34650, its path and disc), a loop that
  // crosses its own way, and a saved design with such a sweep, which keeps its body with the words as a warning and may be
  // edited; fails_when=the overlap is counted twice in silence, a sweep that passes clear of itself is refused, or a
  // saved one is lost; why_new=TODOS.md of the twist slice; seam=twist.ts runsIntoItself; no_claim=paths with corners.
  it("refuses a sweep that runs into itself, and keeps a saved one", () => {
    const back = (y: number) => (o: PilotCadOps) => {
      must(o.sketch.line({ points: [[0, 0], [0, 10]] }, meta(o, "up")));
      must(o.sketch.arcCenterPoint({ center: [5, 10], start: [0, 10], sweep: -180 }, meta(o, "over")));
      must(o.sketch.line({ points: [[10, 10], [10, y + 5]] }, meta(o, "down")));
      must(o.sketch.arcCenterPoint({ center: [5, y + 5], start: [10, y + 5], sweep: -90 }, meta(o, "round")));
      return must(o.sketch.line({ points: [[5, y], [-10, y]] }, meta(o, "back")));
    };
    const leaning = (y: number) => {
      const ops = new PilotCadOps(kernel, solver);
      const p = sketch(ops, "Disc", { origin: [0, 0, 0], x_dir: [0, 0, 1], y_dir: [0.5, -0.8660254037844386, 0] }, disc(1));
      const w = sketch(ops, "Path", "XY", back(y));
      return { ops, w, r: ops.solid.sweep({ sketch: p.id, path_sketch: w.id, path: w.curves, name: "Tube" }, meta(ops, "the tube")) };
    };
    const words = "the sweep runs into itself: its walls cross where the path comes back past them";
    expect(refusal(leaning(-1.1).r)).toContain(words);
    const clear = leaning(-2);
    const made = must(clear.r);
    expectClose(volume(clear.ops, "Tube"), π * 0.5 * (10 + 5 * π + 7 + 2.5 * π + 15), 1e-5);
    // The path edited until it comes back into the tube: an edit of the sketch lands, and the sweep says why it is wrong.
    const crossing = sketch(clear.ops, "Crossing", "XY", back(-1.1));
    expect(refusal(clear.ops.amend(made.feature, { path_sketch: crossing.id, path: crossing.curves }, meta(clear.ops, "onto the other path")))).toContain(words);
    const old = clear.ops.entries().map((e) => e.entry).map((e) => (e.kind === "op" && e.stepId === made.feature ? { ...e, params: { ...e.params, path_sketch: crossing.id, path: crossing.curves } } : e));
    const last = old.findIndex((e) => e.kind === "op" && e.stepId === made.feature);
    const saved = PilotCadOps.fromEntries(kernel, solver, [...old.slice(0, last), ...old.slice(last + 1), old[last]!] as never);
    const kept = saved.getState().steps.find((s) => s.stepId === made.feature)!;
    expect(kept.status).toBe("ok");
    expect(kept.warning).toContain(words);
    expectClose(volume(saved, "Tube"), π * 0.5 * (31.1 + 7.5 * π), 1e-5);
    // A loop of a spline that crosses its own way.
    expect(refusal(swept([0, 1], disc(1), spline([0, 0], [60, 0], [-20, 60], [20, -20])).r)).toContain(words);
  });
});

describe("solid.loft", () => {
  // Value: protects=a loft through two sections is ruled (a frustum), through three smooth, closes at a point section
  // in an apex, lofts each hole through and cuts it, and names its walls by the first section's curves; fails_when=two
  // sections are smoothed, the apex is lost, or holes fill in; why_new=T3; seam=Replayer.loftStep,
  // ReplicadKernel.loftProfiles.
  it("lofts through sections", () => {
    const ops = new PilotCadOps(kernel, solver);
    const square = (z: number, h: number, name: string) => sketch(ops, name, at(z), (o) => must(o.sketch.rectangleTwoPoint({ p0: [-h, -h], p1: [h, h] }, meta(o, name))));
    const s0 = square(0, 5, "Bottom");
    const s1 = square(10, 2.5, "Top");
    const made = must(ops.solid.loft({ sections: [{ sketch: s0.id }, { sketch: s1.id }], name: "Frustum" }, meta(ops, "a frustum")));
    expectClose(volume(ops, "Frustum"), (10 / 3) * (100 + 25 + 50), 1e-6);
    expect(topology(ops, made.feature).faces.map((f) => f.role).sort()).toEqual([...s0.curves.map((c) => `side:${c}`), "end", "start"].sort());
    const tip = sketch(ops, "Tip", at(10), (o) => must(o.sketch.point({ point: [0, 0] }, meta(o, "the apex"))));
    must(ops.solid.loft({ sections: [{ sketch: s0.id }, { sketch: tip.id, point: tip.points[0]! }], name: "Pyramid" }, meta(ops, "a pyramid")));
    expectClose(volume(ops, "Pyramid"), 1000 / 3, 1e-6);
    const mid = square(5, 3, "Waist");
    const top = square(10, 5, "Rim");
    must(ops.solid.loft({ sections: [{ sketch: s0.id }, { sketch: mid.id }, { sketch: top.id }], name: "Waisted" }, meta(ops, "a waisted block")));
    // Smooth through three: less than the two ruled halves would hold, more than the waist's prism.
    expect(volume(ops, "Waisted")).toBeLessThan(2 * (5 / 3) * (100 + 36 + 60));
    expect(volume(ops, "Waisted")).toBeGreaterThan(360);
    const holed = (z: number, h: number, r: number, name: string) =>
      sketch(ops, name, at(z + 20), (o) => {
        must(o.sketch.rectangleTwoPoint({ p0: [-h, -h], p1: [h, h] }, meta(o, name)));
        must(o.sketch.circleCenter({ center: [0, 0], radius: r }, meta(o, "the hole")));
      });
    const h0 = holed(0, 5, 2, "Holed bottom");
    const h1 = holed(10, 2.5, 1, "Holed top");
    must(ops.solid.loft({ sections: [{ sketch: h0.id }, { sketch: h1.id }], name: "Sleeve" }, meta(ops, "a sleeve")));
    expectClose(volume(ops, "Sleeve"), (10 / 3) * (175) - (π * 10 / 3) * (4 + 2 + 1), 1e-6);
  });

  // Value: protects=upstream's lofts whose walls cross (#34280, #37433, #37707, #38139: solidcore-ops sweep.rs tests
  // a_loft_of_a_groove_whose_flat_floor_turns_round_is_refused, ..._typed_as_rounded_numbers_..., a_loft_of_a_slot_...,
  // rounded_rectangle_loft_refuses_..., a_loft_of_a_step_whose_corner_passes_the_wall_below_it_builds, ..._narrowing_to_
  // nearly_nothing_builds, a_loft_of_a_twisted_square_builds, with their volumes): refused as the loft lands or is edited,
  // while a saved one keeps opening with the words as a warning; fails_when=a groove whose sides cross builds in silence,
  // or a step, a twist or a narrow groove is refused; why_new=OCCT calls the crossed body valid; seam=replicad.ts
  // loftWallsCross, Replayer.loftStep, refusedAsItLands; no_claim=curved walls that cross.
  it("refuses a loft whose walls cross between its sections, and no other", () => {
    type Section = (o: PilotCadOps) => unknown;
    const outline = (pts: P2[], degrees = 0, decimals = 9): Section => (o) => {
      const [s, c] = [Math.sin((degrees * π) / 180), Math.cos((degrees * π) / 180)], typed = (v: number) => Number(v.toFixed(decimals));
      return must(o.sketch.line({ points: pts.map(([x, y]): P2 => [typed(c * x - s * y), typed(s * x + c * y)]), closed: true }, meta(o, "the outline")));
    };
    const loftOf = (sections: Section[], zs = [0, 30, 60], extra: Record<string, unknown> = {}, ops = new PilotCadOps(kernel, solver)) => {
      const ids = sections.map((draw, i) => sketch(ops, "Section", at(zs[i]!), draw).id);
      return { ops, r: ops.solid.loft({ sections: ids.map((id) => ({ sketch: id })), name: "Loft", ...extra } as never, meta(ops, "the loft")) };
    };
    const words = /loft walls cross between sections: widen the narrow section or add an intermediate section to keep the walls apart/;
    const groove = (w: number, floor = 15): P2[] => [[-30, 0], [30, 0], [30, 30], [w / 2 + 5, 30], [w / 2, floor], [-w / 2, floor], [-w / 2 - 5, 30], [-30, 30]];
    for (const floors of [[15, 15, 15], [12, 18, 15]]) {
      expect(refusal(loftOf([10, 0.5, 0.5].map((w, i) => outline(groove(w, floors[i]))) ).r)).toMatch(words);
      must(loftOf([10, 5, 5].map((w, i) => outline(groove(w, floors[i])))).r);
    }
    // An outline of more than 64 walls (its underside a zigzag) that starts at the groove's floor: the sides that cross
    // are its first wall and its last but one, either side of the seam. The floor tilts in the middle section, so it does
    // not turn round along one line, which would be found without them.
    const comb = (w: number, tilt: number): P2[] => [[-w / 2, 15 + tilt], [-w / 2 - 5, 30], [-30, 30], ...Array.from({ length: 61 }, (_, i): P2 => [-30 + i, i % 2]), [30, 30], [w / 2 + 5, 30], [w / 2, 15]];
    expect(comb(10, 0).length).toBeGreaterThan(64);
    expect(refusal(loftOf([10, 0.5, 0.5].map((w, i) => outline(comb(w, i % 2)))).r)).toMatch(words);
    must(loftOf([10, 5, 5].map((w, i) => outline(comb(w, i % 2)))).r);
    const typed = (w: number, degrees: number, decimals: number) => outline([[-30, -15], [30, -15], [30, 15], [15, 15], [w / 2, 0], [-w / 2, 0], [-15, 15], [-30, 15]], degrees, decimals);
    for (const [degrees, decimals] of [[0, 9], [90, 9], [17, 2], [17, 4], [33, 3], [33, 6]] as const) {
      expect(refusal(loftOf([10, 0.5, 0.5].map((w) => typed(w, degrees, decimals))).r)).toMatch(words);
    }
    for (const [degrees, decimals] of [[0, 4], [17, 4]] as const) {
      const { ops, r } = loftOf([10, 2.6, 0.01].map((w) => typed(w, degrees, decimals)));
      must(r);
      expect(Math.abs(volume(ops, "Loft") - 92_969)).toBeLessThan(30);
    }
    const slot = (w: number, h: number) => outline([[0, 0], [20, 0], [20, 10], [6 + w, 10], [6 + w, h], [6, h], [6, 10], [0, 10]]);
    expect(refusal(loftOf([slot(8, 5), slot(0.2, 3), slot(0.2, 5)]).r)).toMatch(words);
    const step = (w: number, h: number) => outline([[0, 0], [10, 0], [10, h], [w, h], [w, 10], [0, 10]]);
    const stepped = loftOf([step(8, 5), step(12, 7), step(8, 5)]);
    must(stepped.r);
    expectClose(volume(stepped.ops, "Loft"), 6104, 1e-5);
    const square: P2[] = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
    const twisted = loftOf([-40, 0, 40].map((d) => outline(square, d)));
    must(twisted.r);
    expectClose(volume(twisted.ops, "Loft"), 23_824.85, 1e-5);
    // Rounded top corners: the top between them turns round, its neighbours tangent to it.
    const rounded = (top: number, r: number): Section => (o) => {
      must(o.sketch.line({ points: [[-68, top - r], [-68, -60], [68, -60], [68, top - r]] }, meta(o, "sides")));
      must(o.sketch.arcCenterPoint({ center: [68 - r, top - r], start: [68, top - r], sweep: 90 }, meta(o, "right corner")));
      must(o.sketch.line({ points: [[68 - r, top], [-68 + r, top]] }, meta(o, "the top")));
      return must(o.sketch.arcCenterPoint({ center: [-68 + r, top - r], start: [-68 + r, top], sweep: 90 }, meta(o, "left corner")));
    };
    expect(refusal(loftOf([rounded(97.6, 43), rounded(182.6, 67), rounded(357.6, 67)], [70, 120, 200]).r)).toMatch(words);
    must(loftOf([rounded(97.6, 43), rounded(182.6, 43), rounded(357.6, 43)], [70, 120, 200]).r);
    // An edit is refused as well; a design saved with the crossed loft keeps it, with the words.
    const { ops, r } = loftOf([10, 5, 5].map((w) => outline(groove(w))));
    const good = must(r);
    const narrow = [30, 60].map((z) => sketch(ops, "Narrow", at(z), outline(groove(0.5))).id);
    const steps = ops.entries().map((e) => e.entry).flatMap((e) => (e.kind === "op" ? [e] : []));
    const sections = [{ sketch: steps.find((e) => e.command === "sketch.create")!.stepId }, ...narrow.map((id) => ({ sketch: id }))];
    expect(refusal(ops.amend(good.feature, { sections }, meta(ops, "narrower")))).toMatch(words);
    const old = [...steps.filter((e) => e.stepId !== good.feature), { ...steps.find((e) => e.stepId === good.feature)!, params: { sections, name: "Loft" }, decided: undefined }];
    const saved = PilotCadOps.fromEntries(kernel, solver, old as never);
    const kept = saved.getState().steps.find((s) => s.stepId === good.feature)!;
    expect(kept.status).toBe("ok");
    expect(kept.warning).toMatch(words);
    expectClose(volume(saved, "Loft"), 101_625.02, 1e-6);
  });

  // Value: protects=a smooth loft's measures are integrated by fixed order (untrimmedPatch: its walls are single
  // polynomial patches) and still agree with Gauss–Kronrod to rounding; fails_when=fixed order is chosen for a face it
  // does not integrate exactly, or the patch test passes a trimmed or many-span face; why_new=fixed order for loft walls
  // (2026-12-21: Gauss–Kronrod took seconds a loft and a fifth of the test suite's time); seam=volumeProperties,
  // untrimmedPatch; no_claim=how fast it is.
  it("measures a smooth loft as Gauss–Kronrod does", onReplicad(() => {
    const ops = new PilotCadOps(kernel, solver);
    const foot = sketch(ops, "Foot", at(0), (o) => must(o.sketch.rectangleTwoPoint({ p0: [-20, -20], p1: [20, 20] }, meta(o, "the foot"))));
    const shoulder = sketch(ops, "Shoulder", at(50), (o) => must(o.sketch.circleCenter({ center: [0, 0], radius: 18 }, meta(o, "the shoulder"))));
    const neck = sketch(ops, "Neck", at(75), (o) => must(o.sketch.circleCenter({ center: [0, 0], radius: 8 }, meta(o, "the neck"))));
    must(ops.solid.loft({ sections: [{ sketch: foot.id }, { sketch: shoulder.id }, { sketch: neck.id }], name: "Jug" }, meta(ops, "the jug")));
    const m = measures(ops, "Jug"), gk = gaussKronrod(ops, "Jug");
    expectClose(m.volume_mm3!, gk.volume, 1e-12 * gk.volume);
    expectClose(m.center_of_mass!, gk.centre, 1e-10);
  }));

  // A hole through one wall trims it: that wall alone needs Gauss–Kronrod (volumeProperties), which took 2.3 s over the whole
  // body and 80 ms over the wall. The two parts add up to the whole, far from the origin too, where the cones they are
  // integrated as are large and cancel.
  it.each([["at the origin", 0], ["far from it", 400]])("measures a smooth loft with a hole in one wall as Gauss–Kronrod does, %s", onReplicad((_, x) => {
    const ops = new PilotCadOps(kernel, solver);
    const foot = sketch(ops, "Foot", at(0), (o) => must(o.sketch.rectangleTwoPoint({ p0: [x - 20, -20], p1: [x + 20, 20] }, meta(o, "the foot"))));
    const waist = sketch(ops, "Waist", at(30), (o) => must(o.sketch.rectangleTwoPoint({ p0: [x - 12, -12], p1: [x + 12, 12] }, meta(o, "the waist"))));
    const rim = sketch(ops, "Rim", at(60), (o) => must(o.sketch.rectangleTwoPoint({ p0: [x - 18, -18], p1: [x + 18, 18] }, meta(o, "the rim"))));
    must(ops.solid.loft({ sections: [{ sketch: foot.id }, { sketch: waist.id }, { sketch: rim.id }], name: "Vase" }, meta(ops, "a vase")));
    const whole = measures(ops, "Vase").volume_mm3!;
    sketch(ops, "Bore", "XZ" /* its v axis is -Z */, (o) => must(o.sketch.circleCenter({ center: [x, -30], radius: 4 }, meta(o, "the bore"))));
    must(ops.solid.extrude({ distance: 40, name: "Pin" }, meta(ops, "a pin through one wall")));
    must(ops.solid.combine({ target: "Vase", tools: ["Pin"], operation: "cut" }, meta(ops, "bore it")));
    const m = measures(ops, "Vase"), gk = gaussKronrod(ops, "Vase");
    expect(m.volume_mm3!).toBeLessThan(whole - 100);
    expectClose(m.volume_mm3!, gk.volume, 1e-10);
    expectClose(m.center_of_mass!, gk.centre, 1e-9);
  }));

  // Value: protects=what is not ported is refused by name, a section of several profiles or a point between the ends
  // is refused before anything lands, and a loft joins as an extrude does; fails_when=an unported param is dropped
  // silently; why_new=T3; seam=loftParamsError, PilotCadOps.sectionsError.
  it("refuses what it cannot build, and joins", () => {
    const ops = new PilotCadOps(kernel, solver);
    const s0 = sketch(ops, "Bottom", "XY", (o) => must(o.sketch.rectangleTwoPoint({ p0: [-5, -5], p1: [5, 5] }, meta(o, "bottom"))));
    const s1 = sketch(ops, "Top", at(10), (o) => must(o.sketch.rectangleTwoPoint({ p0: [-2.5, -2.5], p1: [2.5, 2.5] }, meta(o, "top"))));
    const two = sketch(ops, "Two", at(5), (o) => {
      must(o.sketch.rectangleTwoPoint({ p0: [-4, -4], p1: [-1, 4] }, meta(o, "left")));
      must(o.sketch.rectangleTwoPoint({ p0: [1, -4], p1: [4, 4] }, meta(o, "right")));
    });
    const tip = sketch(ops, "Tip", at(5), (o) => must(o.sketch.point({ point: [0, 0] }, meta(o, "a point"))));
    const sections = [{ sketch: s0.id }, { sketch: s1.id }];
    const call = (extra: Record<string, unknown>) => ops.solid.loft({ sections, ...extra } as never, meta(ops, "refused"));
    for (const k of ["rails", "centerline", "connectors", "leave", "continuity"]) expect(refusal(call({ [k]: [] }))).toMatch(new RegExp(k));
    expect(refusal(call({ sections: [{ sketch: s0.id }] }))).toMatch(/2 to 50/);
    expect(refusal(call({ sections: [{ sketch: s0.id }, { sketch: tip.id, point: tip.points[0] }, { sketch: s1.id }] }))).toMatch(/first or last/);
    expect(refusal(call({ sections: [{ sketch: s0.id }, { sketch: tip.id, point: tip.points[0], tip: "tangent" }] }))).toMatch(/tangent/);
    expect(refusal(call({ sections: [{ sketch: s0.id }, { face: [0, 0, 0] }] }))).toMatch(/not ported/);
    expect(refusal(call({ sections: [{ sketch: s0.id }, { sketch: tip.id, point: "nope" }] }))).toMatch(/point of sketch/);
    expect(refusal(call({ sections: [{ sketch: s0.id }, { sketch: two.id }] }))).toMatch(/section 1: .* has 2 profiles: pick one/);
    expect(ops.getState().steps.filter((s) => s.command === "solid.loft")).toHaveLength(0);
    // A join onto a block below: one body.
    const base = sketch(ops, "Base", at(-5), (o) => must(o.sketch.rectangleTwoPoint({ p0: [-5, -5], p1: [5, 5] }, meta(o, "base"))));
    must(ops.solid.extrude({ sketch: base.id, distance: 5, name: "Base" }, meta(ops, "the base")));
    must(ops.solid.loft({ sections, operation: "join" }, meta(ops, "the frustum on it")));
    expectClose(volume(ops, "Base"), 500 + (10 / 3) * 175, 1e-6);
    expect(must(ops.inspect.measure({})).bodies.map((b) => b.name)).toEqual(["Base"]);
  });
});

describe("a loft's picks in the log", () => {
  // Value: protects=a loft section that picks a profile by index keeps the region it picked when an earlier edit makes
  // another region of its sketch larger (profiles are numbered by area), as an extrude's pick does; fails_when=the loft
  // moves to the region that now has the index, its volume and box change; why_new=pre-landing review of T3 (found by the
  // red team, the extrude beside it stayed); seam=CadOps.loftDecision, Replayer.loftStep, loftChain.
  it("keeps the region a section picked by index after an earlier region grows", () => {
    const ops = new PilotCadOps(kernel, solver);
    const bottom = must(ops.sketch.create({ plane: "XY", name: "Bottom" }, meta(ops, "two squares"))).feature;
    const small = must(ops.sketch.rectangleTwoPoint({ p0: [-1, -1], p1: [1, 1] }, meta(ops, "A, 2 × 2")));
    must(ops.sketch.rectangleTwoPoint({ p0: [10, -3], p1: [16, 3] }, meta(ops, "B, 6 × 6")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const top = sketch(ops, "Top", at(10), (o) => must(o.sketch.rectangleTwoPoint({ p0: [12, -1], p1: [14, 1] }, meta(o, "the top"))));
    // Index 0 is the larger region, B, when the lofts land.
    must(ops.solid.loft({ sections: [{ sketch: bottom, profiles: [0] }, { sketch: top.id }], name: "L" }, meta(ops, "B lofted up")));
    must(ops.surface.loft({ sections: [{ sketch: bottom, profiles: [0] }, { sketch: top.id }], name: "S" }, meta(ops, "B's skin")));
    const frustum = (10 / 3) * (36 + 4 + 12);
    expectClose(volume(ops, "L"), frustum, 1e-6);
    const skin = area(ops, "S");
    must(ops.amend(small.feature, { p0: [-5, -5], p1: [5, 5] }, meta(ops, "A grows past B")));
    expectClose(volume(ops, "L"), frustum, 1e-6);
    expect(must(ops.inspect.measure({ body: "L" })).bodies[0]!.measures.bbox.min[0]).toBeCloseTo(10, 6);
    expectClose(area(ops, "S"), skin, 1e-6);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expectClose(must(fresh.inspect.measure({ body: "L" })).bodies[0]!.measures.volume_mm3!, frustum, 1e-6);
  });
});

describe("surface.loft", () => {
  // Value: protects=a surface lofted through open chains is a ruled sheet between two, through closed ones an open tube
  // without caps that stays a surface, and open and closed sections together are refused; fails_when=caps are added or
  // sections are chained wrong, or the open edges lose their start/end/rim roles; why_new=T3; seam=ReplicadKernel.loftSheet.
  it("lofts curves into a surface", () => {
    const ops = new PilotCadOps(kernel, solver);
    const line = (z: number, name: string) => sketch(ops, name, at(z), (o) => must(o.sketch.line({ points: [[0, 0], [10, 0]] }, meta(o, name))));
    const a = line(0, "Low");
    const b = line(10, "High");
    const made = must(ops.surface.loft({ sections: [{ sketch: a.id, curves: a.curves }, { sketch: b.id, curves: b.curves }], name: "Sheet" }, meta(ops, "a sheet")));
    expectClose(area(ops, "Sheet"), 100, 1e-6);
    expect(topology(ops, made.feature).faces.map((f) => f.role)).toEqual([`side:${a.curves[0]}`]);
    // Its open edges: the first section (start), the last (end), and the two rims between the sections' ends.
    const sheet = `side:${a.curves[0]}`;
    expect(topology(ops, made.feature).edges.map((e) => e.role).sort()).toEqual([`${sheet}|end`, `${sheet}|rim`, `${sheet}|rim#2`, `${sheet}|start`]);
    const ring = (z: number, r: number, name: string) => sketch(ops, name, at(z), (o) => must(o.sketch.circleCenter({ center: [0, 0], radius: r }, meta(o, name))));
    const r0 = ring(0, 2, "Wide");
    const r1 = ring(10, 1, "Narrow");
    must(ops.surface.loft({ sections: [{ sketch: r0.id }, { sketch: r1.id }], name: "Funnel" }, meta(ops, "a funnel")));
    expectClose(area(ops, "Funnel"), 3 * π * Math.sqrt(101), 1e-6);
    expect(measures(ops, "Funnel").volume_mm3 ?? null).toBeNull();
    expect(refusal(ops.surface.loft({ sections: [{ sketch: a.id, curves: a.curves }, { sketch: r1.id }] }, meta(ops, "open and closed")))).toMatch(/all open or all closed/);
    expect(refusal(ops.surface.loft({ sections: [{ sketch: a.id }, { sketch: b.id }], crown: [0, 0] } as never, meta(ops, "crown")))).toMatch(/crown/);
    expect(refusal(ops.surface.loft({ sections: [{ sketch: a.id }, { body: "Sheet", edges: [] }] } as never, meta(ops, "edges")))).toMatch(/not ported/);
  });

  // Upstream a_refused_surface_loft_section_is_named_with_its_reason (#36306).
  it("names a refused section and says why", () => {
    const ops = new PilotCadOps(kernel, solver);
    const circles = (z: number, name: string, radii: number[]) => sketch(ops, name, at(z), (o) => radii.forEach((radius) => must(o.sketch.circleCenter({ center: [0, 0], radius }, meta(o, name)))));
    const nameOf = (id: string) => String((ops.entries().find((e) => (e.entry as { stepId?: string }).stepId === id)!.entry as { params: Record<string, unknown> }).params["name"]);
    const ring = circles(0, "Ring", [10, 5]), plain = circles(8, "Plain", [6]);
    const apart = sketch(ops, "Lines", at(16), (o) => { must(o.sketch.line({ points: [[0, 0], [5, 0]] }, meta(o, "one"))); must(o.sketch.line({ points: [[0, 9], [5, 9]] }, meta(o, "two"))); });
    const loft = (sections: unknown[]) => refusal(ops.surface.loft({ sections } as never, meta(ops, "a loft")));
    expect(loft([{ sketch: ring.id }, { sketch: plain.id }])).toContain(`loft section 1 (sketch \`${nameOf(ring.id)}\`): its profile has a hole: pick a profile without a hole, or use Loft, which makes a solid and takes profiles with holes`);
    expect(loft([{ sketch: plain.id }, { sketch: apart.id, curves: apart.curves }])).toContain(`loft section 2 (sketch \`${nameOf(apart.id)}\`): its curves do not form one chain: pick one profile, or curves that meet end to end`);
  });

  // Upstream a_surface_refused_for_having_no_profile_says_its_open_curves_can_be_listed (#36838).
  it("says that a sketch's open curves can be listed where it has no profile", () => {
    const hint = "; to build the surface from the sketch's open curves, list their ids in `curves`";
    const ops = new PilotCadOps(kernel, solver);
    const line = (z: number, name: string) => sketch(ops, name, at(z), (o) => must(o.sketch.line({ points: [[0, 0], [20, 0]] }, meta(o, name))));
    const a = line(0, "A"), b = line(30, "B");
    expect(refusal(ops.surface.loft({ sections: [{ sketch: a.id }, { sketch: b.id }] }, meta(ops, "a loft")))).toContain(hint);
    expect(refusal(ops.surface.extrude({ sketch: a.id, distance: 5 }, meta(ops, "an extrude")))).toContain(hint);
    expect(refusal(ops.surface.revolve({ sketch: a.id, axis: "y" }, meta(ops, "a revolve")))).toContain(hint);
    expect(refusal(ops.surface.sweep({ sketch: a.id, path_sketch: b.id, path: b.curves }, meta(ops, "a sweep")))).toContain(hint);
    // A solid cannot use open curves, so it does not offer them.
    const solid = ops.solid.extrude({ sketch: a.id, distance: 5 }, meta(ops, "a solid"));
    const why = solid.ok ? solid.value.evaluation.error!.what : solid.error.what;
    expect(why).toContain("the sketch has no closed profile");
    expect(why).not.toContain(hint);
    if (solid.ok) must(ops.undo(meta(ops, "without it")));
    must(ops.surface.loft({ sections: [{ sketch: a.id, curves: a.curves }, { sketch: b.id, curves: b.curves }], name: "Loft" }, meta(ops, "the curves listed")));
    const wall = must(ops.surface.extrude({ sketch: a.id, curves: a.curves, distance: 5, name: "Wall" }, meta(ops, "the curve listed")));
    // An edit that takes the list away is refused as the call is.
    expect(refusal(ops.amend(wall.feature, { curves: null }, meta(ops, "no list")))).toContain(hint);
    expectClose(area(ops, "Wall"), 100, 1e-9);
  });
});

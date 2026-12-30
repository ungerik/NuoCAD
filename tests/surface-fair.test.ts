// surface.fair (docs/plans/2026-12-07-surfaces.md, slice T5), ported from solidcraft at b01cd951
// (crates/engine/src/cmd/surface.rs fair, crates/doc/src/eval_surface.rs SurfaceFair, crates/kernel-solidcore/src/fair.rs
// fair_faces). The fairing core's own oracles are in fair.test.ts; here the command: a face keeps its edges and its name,
// no control point moves further than the tolerance (so the face's box moves no further), the energy falls, a solid stays
// closed, and a face with nothing to fair is refused by its role.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { replayLog } from "../src/ops/player.js";
import type { Result } from "../src/ops/errors.js";
import { gaussKronrod } from "./gauss-kronrod.js";
import { expectClose, kernel, meta, must, onReplicad, solver } from "./support.js";

type P2 = [number, number];

const measures = (ops: PilotCadOps, name: string) => must(ops.inspect.measure({ body: name })).bodies[0]!.measures;
const stepOf = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!;
const line = (ops: PilotCadOps, a: P2, b: P2): string => must(ops.sketch.line({ points: [a, b], infer: false, connect: false }, meta(ops, "a side"))).created!.curves[0]!;

/** What a refused call says, and that it changed nothing. */
function refusal(r: Result<unknown>, code = "BadParams"): string {
  if (r.ok) throw new Error("expected a refusal, got a committed result");
  expect(r.error.sideEffects).toBe("none");
  expect(r.error.code).toBe(code);
  return r.error.what;
}

/** The energies and movement a fair's warning reports. */
function report(warning: string | undefined): { faces: number; before: number; after: number; steps: number; movement: number } {
  const m = /^faired (\d+) face\(s\): energy ([\d.]+) → ([\d.]+) in (\d+) step\(s\), control points moved up to ([\d.]+) mm$/.exec(warning ?? "");
  if (!m) throw new Error(`not a fair's warning: ${warning}`);
  return { faces: Number(m[1]), before: Number(m[2]), after: Number(m[3]), steps: Number(m[4]), movement: Number(m[5]) };
}

/** A bridge between two 40 mm walls 30 apart, bowed up by a crown: one B-spline face (OCCT's filling, degree 8). */
function dome(ops: PilotCadOps): string {
  must(ops.sketch.create({ plane: "XY", name: "Walls" }, meta(ops, "the walls")));
  const curves = ([[[0, 0], [40, 0]], [[0, 30], [40, 30]]] as [P2, P2][]).map(([a, b]) => line(ops, a, b));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.surface.boundary({ curves, crown: 0.3, name: "Dome" }, meta(ops, "the dome"))).feature;
}

/** A solid lofted through three circles, waisted in the middle: its wall one B-spline face, its ends planes. */
function waisted(ops: PilotCadOps): string {
  const circle = (z: number, r: number, name: string) => {
    const id = must(ops.sketch.create({ plane: { origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name } as never, meta(ops, name))).feature;
    must(ops.sketch.circleCenter({ center: [0, 0], radius: r }, meta(ops, name)));
    must(ops.sketch.finish({}, meta(ops, "done")));
    return id;
  };
  const s0 = circle(0, 5, "Bottom"), s1 = circle(5, 3, "Waist"), s2 = circle(10, 5, "Rim");
  return must(ops.solid.loft({ sections: [{ sketch: s0 }, { sketch: s1 }, { sketch: s2 }], name: "Vase" }, meta(ops, "a waisted vase"))).feature;
}

describe("surface.fair", () => {
  // Value: protects=a face is faired in place: the body keeps its name, its face and edges and their roles, the energy
  // falls, no control point moves further than the tolerance, and the face's box moves no further either (the convex-hull
  // bound); undo, redo, an amend and a fresh replay follow; fails_when=the poles are written to the source body's shared
  // surface, the boundary moves, or the tolerance is ignored; why_new=T5 of the surfaces plan; seam=ReplicadKernel.fairFaces
  // through PilotCadOps; no_claim=upstream's energies (OCCT's filling is not SMLib's surface).
  it("fairs a face in place within its tolerance", () => {
    const ops = new PilotCadOps(kernel, solver);
    const made = dome(ops);
    const before = measures(ops, "Dome");
    const topology = stepOf(ops, made).topology!;
    const r = must(ops.surface.fair({ body: "Dome", faces: [{ step: made, role: "boundary" }], keep_edges: false, tolerance: 0.5, iterations: 10 }, meta(ops, "fair the dome")));
    const faired = report(r.warnings?.[0]);
    expect(faired.faces).toBe(1);
    expect(faired.after).toBeLessThan(faired.before);
    expect(faired.steps).toBeGreaterThanOrEqual(1);
    expectClose(faired.movement, 0.5, 1e-4);
    const after = measures(ops, "Dome");
    expect([after.faces, after.edges, after.closed]).toEqual([before.faces, before.edges, before.closed]);
    for (let c = 0; c < 3; c++) {
      expect(Math.abs(after.bbox.max[c]! - before.bbox.max[c]!)).toBeLessThanOrEqual(0.5 + 1e-6);
      expect(Math.abs(after.bbox.min[c]! - before.bbox.min[c]!)).toBeLessThanOrEqual(0.5 + 1e-6);
    }
    // The bow comes down: less bending, less area.
    expect(after.area_mm2).toBeLessThan(before.area_mm2);
    const now = stepOf(ops, r.feature).topology!;
    expect(now.faces.map((f) => f.role)).toEqual(topology.faces.map((f) => f.role));
    expect(now.edges.map((e) => e.role)).toEqual(topology.edges.map((e) => e.role));
    // The source step's body is not touched: an undo shows the dome as it was.
    must(ops.undo(meta(ops, "unfair")));
    expectClose(measures(ops, "Dome").area_mm2, before.area_mm2, 1e-9);
    must(ops.redo(meta(ops, "fair again")));
    expectClose(measures(ops, "Dome").area_mm2, after.area_mm2, 1e-9);
    // A tighter tolerance moves it less.
    must(ops.amend(r.feature, { tolerance: 0.05 }, meta(ops, "less")));
    const tight = measures(ops, "Dome");
    expect(tight.area_mm2).toBeGreaterThan(after.area_mm2);
    expect(tight.area_mm2).toBeLessThan(before.area_mm2);
    expect(report(stepOf(ops, r.feature).warning).movement).toBeLessThanOrEqual(0.05);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expectClose(must(fresh.inspect.measure({ body: "Dome" })).bodies[0]!.measures.area_mm2, tight.area_mm2, 1e-9);
  });

  // Value: protects=upstream's defaults: every face, strength 1, one step, keep_edges, and a tolerance of a thousandth of
  // the body's size recorded in the step; fails_when=a default drifts or the tolerance is read again on replay;
  // why_new=T5; seam=PilotCadOps.bodyFacesOp; no_claim=-.
  it("records upstream's defaults", () => {
    const ops = new PilotCadOps(kernel, solver);
    dome(ops);
    const box = measures(ops, "Dome").bbox;
    const size = Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]);
    const r = must(ops.surface.fair({ body: "Dome" }, meta(ops, "fair it")));
    expect((ops.entries().at(-1)!.entry as { params?: unknown }).params).toEqual({ body: "Dome", tolerance: Number((size * 1e-3).toFixed(6)) });
    const faired = report(r.warnings?.[0]);
    expect(faired.steps).toBe(1);
    expect(faired.movement).toBeLessThanOrEqual(size * 1e-3 + 1e-6);
  });

  // Value: protects=a solid's B-spline wall is faired with the solid kept closed and its plane ends untouched, while a
  // plane is refused by its role (upstream: not a B-spline face) and a face whose held rows are its whole net is left as
  // it is (upstream's held_face); fails_when=the seam or the ends lose their edges, or a plane is faired silently;
  // why_new=T5; seam=ReplicadKernel.fairFaces; no_claim=-.
  it("fairs a solid's wall and refuses its planes", onReplicad(() => {
    const ops = new PilotCadOps(kernel, solver);
    const vase = waisted(ops);
    const before = measures(ops, "Vase");
    const wall = { step: vase, role: "side:c1" };
    // Every face by default: the first plane refuses the whole step.
    expect(refusal(ops.surface.fair({ body: "Vase" }, meta(ops, "all")))).toMatch(/face `(start|end)` is not a B-spline face: a plane, cylinder, cone, sphere, torus or revolution has no control points to fair/);
    expect(refusal(ops.surface.fair({ body: "Vase", faces: [{ step: vase, role: "end" }] }, meta(ops, "the rim")))).toMatch(/face `end` is not a B-spline face/);
    // keep_edges holds the wall's two outer rows of three: nothing to move, the vase as it was.
    const held = must(ops.surface.fair({ body: "Vase", faces: [wall], tolerance: 1 }, meta(ops, "held")));
    expect(report(held.warnings?.[0])).toMatchObject({ steps: 0, movement: 0 });
    expectClose(measures(ops, "Vase").volume_mm3!, before.volume_mm3!, 1e-9);
    must(ops.undo(meta(ops, "back")));
    const r = must(ops.surface.fair({ body: "Vase", faces: [wall], keep_edges: false, tolerance: 0.5, iterations: 5 }, meta(ops, "the wall")));
    expectClose(report(r.warnings?.[0]).movement, 0.5, 1e-4);
    const after = measures(ops, "Vase");
    expect(after.closed).toBe(true);
    expect([after.faces, after.edges]).toEqual([before.faces, before.edges]);
    // The ends do not move: the height is the same, the wall bends less (the thin-plate energy pulls the ring in).
    expectClose([after.bbox.min[2], after.bbox.max[2]], [before.bbox.min[2], before.bbox.max[2]], 1e-6);
    expect(after.volume_mm3!).toBeLessThan(before.volume_mm3!);
    // The faired wall is a patch of degree 14, past what fixed order integrates to rounding (8e-10 of the volume off):
    // its body keeps Gauss–Kronrod (untrimmedPatch, PATCH_MAX_DEGREE).
    const gk = gaussKronrod(ops, "Vase");
    expectClose(after.volume_mm3!, gk.volume, 1e-12 * gk.volume);
    expectClose(after.center_of_mass!, gk.centre, 1e-10);
    expect(stepOf(ops, r.feature).topology!.faces.map((f) => f.role)).toEqual(["side:c1", "start", "end"]);
  }));

  // Value: protects=every parameter is checked before anything is built, faces must be the body's, and the keys upstream
  // has and NuoCAD names otherwise are refused by name; fails_when=a bad value reaches the kernel; why_new=T5;
  // seam=surfaceToolParamsError, PilotCadOps.bodyFacesOp; no_claim=-.
  it("refuses bad parameters", () => {
    const ops = new PilotCadOps(kernel, solver);
    const made = dome(ops);
    const vase = waisted(ops);
    const head = ops.entries().length;
    const no = (p: Record<string, unknown>) => refusal(ops.surface.fair({ body: "Dome", ...p } as never, meta(ops, "bad")));
    for (const strength of [0, -0.5, 1.5, "1"]) expect(no({ strength })).toMatch(/strength must be a number greater than 0 and at most 1/);
    for (const iterations of [0, 1001, 2.5]) expect(no({ iterations })).toMatch(/iterations must be a whole number from 1 to 1000/);
    for (const tolerance of [0, -1]) expect(no({ tolerance })).toMatch(/tolerance must be a number in mm, above 0/);
    expect(no({ keep_edges: "yes" })).toMatch(/keep_edges must be true or false/);
    expect(no({ faces: [] })).toMatch(/faces must be a list of 1 to 1000 faces/);
    expect(no({ faces: [[20, 15, 5]] })).toMatch(/names by reference/);
    expect(no({ faces: [{ step: vase, role: "side:c1" }] })).toMatch(/a face of Dome/);
    expect(no({ name: "Smooth" })).toMatch(/name/);
    expect(refusal(ops.surface.fair({ body: "Nope" }, meta(ops, "no body")))).toMatch(/Nope|body/);
    expect(refusal(ops.surface.fair({ body: "Dome", faces: [{ step: made, role: "nope" }] }, meta(ops, "no face")), "UnresolvedReference")).toMatch(/nope/);
    expect(ops.entries().length).toBe(head);
  });
});

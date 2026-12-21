// The surface tools on imported STEP shells (docs/plans/2026-12-07-surfaces.md, slices T1 and T5; STEP import is step X2
// of docs/plans/2026-11-18-extensions-mesh-assemblies.md). What the import tools are for: an open shell from another CAD
// system closed by Patch and Stitch, or grown by Thicken, and a surface tool on an imported face named by its role `f1`.
// The STEP file is made here by NuoCAD's own export, as tests/step-import.test.ts makes its files.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { EntityRef } from "../src/log/document.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

type P2 = [number, number];

const measures = (ops: PilotCadOps, name: string) => must(ops.inspect.measure({ body: name })).bodies[0]!.measures;
const topology = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!.topology!;

/** A design holding the STEP text `data` imported (`file.insert_step`), working in the import's component; the
 *  file.import_body step of its first body. */
function imported(data: string): { ops: PilotCadOps; body: string } {
  const ops = new PilotCadOps(kernel, solver);
  const { asset } = must(ops.addAsset(new TextEncoder().encode(data)));
  const r = must(ops.execute("file.insert_step", { path: asset, name: "Imported" }, meta(ops, "bring the file in")));
  must(ops.execute("component.activate", { component: r.component }, meta(ops, "work in the import")));
  return { ops, body: r.generated!["body-1"]! };
}

/** A STEP file of a square tube 10 × 10 × 10 without top or bottom: an open shell of four faces, named Tube. */
function tubeStep(): string {
  const src = new PilotCadOps(kernel, solver);
  must(src.sketch.create({ plane: "XY", name: "S" }, meta(src, "the square's sketch")));
  must(src.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(src, "a square")));
  must(src.sketch.finish({}, meta(src, "done")));
  must(src.surface.extrude({ distance: 10, name: "Tube" }, meta(src, "four walls")));
  return must(src.file.exportStep({ name: "Tube" })).data;
}

/** The open edges of step `step` at height `z`, as references: `open:<face>`, or `<step>:open:<face>` after a stitch. */
function rim(ops: PilotCadOps, step: string, z: number): EntityRef[] {
  return topology(ops, step).edges.filter((e) => /(^|:)open:/.test(e.role) && Math.abs(e.midpoint[2] - z) < 1e-6).map((e) => ({ step, role: e.role }));
}

describe("the surface tools on an imported STEP shell", () => {
  // Value: protects=the task's first STEP case: an imported open shell's rims have stable roles (open:<face>), Patch
  // closes each from them and Stitch sews the patches on into a closed 1000 mm³ cube, which a fresh replay of the log
  // builds again from the STEP asset; fails_when=an import's open edges are named by position (edge:<k>, refused as a
  // reference), the patch misses the rim, or the stitch leaves the shell open; why_new=T1's STEP case, waiting for X2
  // (PR #66); seam=namedTopology's open edges, surface.patch and surface.stitch on a file.import_body body;
  // no_claim=shells another CAD system wrote (NuoCAD's own export stands in for them).
  it("closes an imported open shell with Patch and Stitch", () => {
    const { ops, body } = imported(tubeStep());
    const tube = topology(ops, body);
    expect(tube.faces.map((f) => f.role)).toEqual(["f1", "f2", "f3", "f4"]);
    expect(measures(ops, "Tube").closed).toBe(false);
    const bottom = rim(ops, body, 0), top = rim(ops, body, 10);
    expect([bottom.length, top.length]).toEqual([4, 4]);
    must(ops.surface.patch({ edges: bottom, name: "Lid" }, meta(ops, "the bottom")));
    const first = must(ops.surface.stitch({ bodies: ["Tube", "Lid"], allow_open: true }, meta(ops, "lid on")));
    must(ops.surface.patch({ edges: rim(ops, first.feature, 10), name: "Cap" }, meta(ops, "the top")));
    must(ops.surface.stitch({ bodies: ["Tube", "Cap"] }, meta(ops, "cap on")));
    const cube = measures(ops, "Tube");
    expect(cube.closed).toBe(true);
    expectClose(cube.volume_mm3!, 1000, 1e-6);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry), { assets: ops.assets });
    expectClose(must(fresh.inspect.measure({ body: "Tube" })).bodies[0]!.measures.volume_mm3!, 1000, 1e-6);
  });

  // Value: protects=an imported open shell grows into a solid with Thicken, as an extruded one does: four 10 × 10 walls
  // 1 mm thick outward make a 12 × 12 frame less its 10 × 10 hole, 440 mm³; fails_when=the import's shell is not taken
  // as a surface body or the offset turns inward; why_new=T1's STEP case; seam=surface.thicken on a file.import_body
  // body; no_claim=-.
  it("thickens an imported open shell into a solid", () => {
    const { ops } = imported(tubeStep());
    must(ops.surface.thicken({ bodies: ["Tube"], thickness: 1, name: "Frame" }, meta(ops, "thicken the tube")));
    const frame = measures(ops, "Frame");
    expect(frame.closed).toBe(true);
    expectClose(frame.volume_mm3!, (12 * 12 - 10 * 10) * 10, 1e-3);
  });
});

describe("a surface tool on an imported face", () => {
  /** A STEP file of a crowned bridge between two 40 mm lines 30 apart: one B-spline face, named Dome. */
  function domeStep(): string {
    const src = new PilotCadOps(kernel, solver);
    must(src.sketch.create({ plane: "XY", name: "Walls" }, meta(src, "the walls")));
    const curves = ([[[0, 0], [40, 0]], [[0, 30], [40, 30]]] as [P2, P2][]).map(([a, b]) => must(src.sketch.line({ points: [a, b], infer: false, connect: false }, meta(src, "a side"))).created!.curves[0]!);
    must(src.sketch.finish({}, meta(src, "done")));
    must(src.surface.boundary({ curves, crown: 0.3, name: "Dome" }, meta(src, "the dome")));
    return must(src.file.exportStep({ name: "Dome" })).data;
  }

  // Value: protects=the task's second STEP case: a surface tool takes an imported face by its role f1 (surface.fair on
  // the imported bridge, surface.offset of the tube's f1), and both replay from the asset; fails_when=a file.import_body
  // face role does not resolve for the surface tools (NAMED_STEPS), or the import's B-spline surface is not read back as
  // one; why_new=T1 and T5 STEP case, waiting for X2 (PR #66); seam=surfaceFaces and offsetFaces on a file.import_body
  // step; no_claim=faces another CAD system wrote.
  it("fairs an imported face and offsets another, each named f1", () => {
    const { ops, body } = imported(domeStep());
    expect(topology(ops, body).faces.map((f) => f.role)).toEqual(["f1"]);
    const before = measures(ops, "Dome");
    const r = must(ops.surface.fair({ body: "Dome", faces: [{ step: body, role: "f1" }], keep_edges: false, tolerance: 0.5 }, meta(ops, "fair the imported face")));
    expect(r.warnings?.[0]).toMatch(/^faired 1 face\(s\): energy/);
    expect(measures(ops, "Dome").area_mm2).toBeLessThan(before.area_mm2);
    expect(topology(ops, r.feature).faces.map((f) => f.role)).toEqual(["f1"]);

    const tube = imported(tubeStep());
    const f1 = topology(tube.ops, tube.body).faces.find((f) => f.role === "f1")!;
    const off = must(tube.ops.surface.offset({ faces: [{ step: tube.body, role: "f1" }], distance: 2, name: "Shifted" }, meta(tube.ops, "a copy of f1, 2 mm off")));
    expect(off.created_bodies).toEqual(["Shifted"]);
    const shifted = measures(tube.ops, "Shifted");
    expectClose(shifted.area_mm2, 100, 1e-6);
    // The copy lies 2 mm off f1 along its normal.
    const centre = shifted.bbox.min.map((v, i) => (v + shifted.bbox.max[i]!) / 2);
    const moved = centre.map((v, i) => v - f1.center[i]!);
    expectClose(Math.hypot(...moved), 2, 1e-6);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry), { assets: ops.assets });
    expectClose(must(fresh.inspect.measure({ body: "Dome" })).bodies[0]!.measures.area_mm2, measures(ops, "Dome").area_mm2, 1e-9);
    const freshTube = PilotCadOps.fromEntries(kernel, solver, tube.ops.entries().map((e) => e.entry), { assets: tube.ops.assets });
    expectClose(must(freshTube.inspect.measure({ body: "Shifted" })).bodies[0]!.measures.area_mm2, 100, 1e-6);
  });
});

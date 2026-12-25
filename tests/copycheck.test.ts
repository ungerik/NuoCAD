// The check of a copy against its original (src/ops/copycheck.ts; step PN6 of "Paste New of moved work, as upstream" in
// docs/plans/2026-11-18-extensions-mesh-assemblies.md, decision 68): upstream's component_clone.rs measure and probe
// comparison, material_probe_matches and mesh_distance, and Mesh::contains, at b01cd9515700. The paste itself is
// tested in tests/paste-new-moved.test.ts (its PN6 block).

import { describe, expect, it } from "vitest";
import type { Body, Vec3 } from "../src/kernel/types.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import { bodyDiffers, copyCheckWork, COPY_CHECK_WORK, materialProbeMatches, meshContains, meshDistance, probeMesh, probesMatch, probeTolerance, sameMeasures, type CopyReads } from "../src/ops/copycheck.js";
import type { ReplayState } from "../src/ops/replay.js";
import { kernel, meta, must, solver } from "./support.js";

/** The unit cube [0, 1]³ as a closed mesh, its triangles facing out. */
function cube(at: Vec3 = [0, 0, 0], size = 1) {
  const positions: number[] = [];
  for (const z of [0, 1]) for (const y of [0, 1]) for (const x of [0, 1]) positions.push(at[0] + x * size, at[1] + y * size, at[2] + z * size);
  // Corners k = x + 2y + 4z.
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const indices = quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]);
  return probeMesh({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices) });
}

/** A 40 × 10 × 10 block with two 8 × 10 × 3 pockets: one into the top at x 4-12 and one into the bottom at x 28-36, or
 *  (`mirrored`) the other way round. Both have the same volume, area, centre of mass and box; only where the material
 *  is differs. */
function pocketed(mirrored: boolean): { ops: PilotCadOps; body: Body; reads: CopyReads } {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "the block")));
  must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 10] }, meta(ops, "40 by 10")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  const block = must(ops.solid.extrude({ distance: 10, name: "Block" }, meta(ops, "the block")));
  const [top, bottom] = mirrored ? [28, 4] : [4, 28];
  must(ops.sketch.create({ plane: { face: { step: block.feature, role: "top" } } }, meta(ops, "on the top")));
  must(ops.sketch.rectangleTwoPoint({ p0: [top, 0], p1: [top + 8, 10] }, meta(ops, "the top pocket")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 3, direction: "negative", operation: "cut", targets: ["Block"] }, meta(ops, "the top pocket")));
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "on the bottom")));
  must(ops.sketch.rectangleTwoPoint({ p0: [bottom, 0], p1: [bottom + 8, 10] }, meta(ops, "the bottom pocket")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 3, operation: "cut", targets: ["Block"] }, meta(ops, "the bottom pocket")));
  const inner = ops as unknown as { state: ReplayState; replayer: CopyReads };
  return { ops, body: inner.state.bodies.get("Block")!.body, reads: inner.replayer };
}

describe("the check of a copy against its original (PN6)", () => {
  // Value: protects=upstream Mesh::contains and ray_crosses: a point is inside a closed mesh when two of three rays cross
  // it an odd number of times, watertight along the edges two triangles share (a probe straight down a cube's diagonal
  // plane, where every ray passes an edge), and mesh_distance is the distance to the nearest triangle (a face, an edge,
  // a corner); fails_when=a ray through a shared edge counts both triangles or neither, or the distance measures to a
  // triangle's plane past its edges; why_new=PN6; seam=copycheck.ts meshContains, meshDistance; no_claim=meshes that
  // are not closed (the check only probes closed bodies).
  it("tells inside from outside of a closed mesh and measures the distance to it", () => {
    const m = cube();
    expect(m.count).toBe(12);
    expect(meshContains(m, [0.5, 0.5, 0.5])).toBe(true);
    expect(meshContains(m, [0.25, 0.25, 0.25])).toBe(true);
    expect(meshContains(m, [0.1, 0.9, 0.5])).toBe(true);
    expect(meshContains(m, [1.5, 0.5, 0.5])).toBe(false);
    expect(meshContains(m, [-0.5, -0.5, -0.5])).toBe(false);
    expect(meshContains(m, [0.5, 0.5, 3])).toBe(false);
    expect(meshDistance(m, [0.5, 0.5, 1.25])).toBeCloseTo(0.25, 12);
    expect(meshDistance(m, [1.3, 0.5, 1.4])).toBeCloseTo(0.5, 12);
    expect(meshDistance(m, [2, 2, 2])).toBeCloseTo(Math.sqrt(3), 12);
    expect(meshDistance(m, [0.5, 0.5, 0.5])).toBeCloseTo(0.5, 12);
  });

  // Value: protects=upstream material_probe_matches: a probe both meshes put on the same side matches; one their chords
  // put on opposite sides matches only within both tolerances of the surfaces and when the six points around it agree and
  // see both material and void (a probe on the face of two cubes a chord apart); a probe the meshes disagree on away from
  // the surfaces does not; fails_when=a boundary probe is refused for chord noise, or a real difference near a surface
  // passes; why_new=PN6; seam=copycheck.ts materialProbeMatches; no_claim=the 27 probe places (the next test).
  it("judges a probe on a surface by the points around it", () => {
    const a = cube(), b = cube([0, 0, 0.004]);
    expect(meshContains(a, [0.5, 0.5, 1.002])).toBe(false);
    expect(meshContains(b, [0.5, 0.5, 1.002])).toBe(true);
    expect(materialProbeMatches(a, b, [0.5, 0.5, 1.002], 0.01, 0.01)).toBe(true);
    expect(materialProbeMatches(a, b, [0.5, 0.5, 1.002], 0.001, 0.001)).toBe(false);
    expect(materialProbeMatches(a, cube([0.5, 0, 0]), [0.25, 0.5, 0.5], 0.01, 0.01)).toBe(false);
    expect(materialProbeMatches(a, a, [0.5, 0.5, 0.5], 0.01, 0.01)).toBe(true);
    expect(materialProbeMatches(a, a, [0.5, 0.5, 0.5], 0, 0.01)).toBe(false);
  });

  // Value: protects=upstream's measure comparison and 27 probes (cc 2014-2051) as the kernel measures and meshes real
  // bodies: a block pocketed top-left and bottom-right and the same block pocketed the other way round have the same
  // volume, area, centre of mass and box, so only the probes (here the ones at 0.2 and 0.8 of the length and height,
  // inside one block's pockets and the other's material) tell them apart, and a block built again the same way matches
  // although it is another body; fails_when=the check stops at the measures, or a probe is placed off the original's box;
  // why_new=PN6; seam=copycheck.ts bodyDiffers, sameMeasures, probesMatch; no_claim=surface bodies (measures only).
  it("tells two blocks with the same measures apart by where their material is", () => {
    const a = pocketed(false), again = pocketed(false), b = pocketed(true);
    const ma = a.reads.measure(a.body), mb = b.reads.measure(b.body);
    expect(ma.volume_mm3).toBeCloseTo(40 * 10 * 10 - 2 * 8 * 10 * 3, 6);
    expect(sameMeasures(ma, mb)).toBe(true);
    const tol = probeTolerance(ma);
    expect(tol).toBeCloseTo(Math.hypot(40, 10, 10) * 1e-3, 12);
    expect(probesMatch(probeMesh(a.reads.printMesh(a.body, tol)), probeMesh(b.reads.printMesh(b.body, tol)), ma.bbox, tol, tol)).toBe(false);
    expect(bodyDiffers(a.body, b.body, a.reads)).toBe("geometry");
    expect(again.body).not.toBe(a.body);
    expect(bodyDiffers(a.body, again.body, a.reads)).toBeNull();
    expect(bodyDiffers(a.body, a.body, a.reads)).toBeNull();
    const longer = { ...mb, bbox: { min: mb.bbox.min, max: [mb.bbox.max[0] + 1e-3, mb.bbox.max[1], mb.bbox.max[2]] as Vec3 } };
    expect(sameMeasures(ma, longer)).toBe(false);
    expect(sameMeasures(ma, { ...mb, volume_mm3: mb.volume_mm3! * (1 + 2e-5) })).toBe(false);
    expect(sameMeasures(ma, { ...mb, volume_mm3: mb.volume_mm3! * (1 + 5e-6) })).toBe(true);
  });

  // Value: protects=upstream's work limit per body (one_body_too_fine_to_check_is_refused_by_name, #33003): 200 million
  // over 756 a triangle, 264,550 triangles of a body and its copy together; past it the check refuses rather than run
  // on; fails_when=the limit is summed over a copy's bodies again, or checked after the probes ran; why_new=#33003;
  // seam=copycheck.ts bodyDiffers, copyCheckWork; no_claim=how long a check of that size takes.
  it("refuses one body too fine to check, before any probe runs", () => {
    expect(copyCheckWork(132_275, 132_275)).toBeLessThanOrEqual(COPY_CHECK_WORK);
    expect(copyCheckWork(132_276, 132_275)).toBeGreaterThan(COPY_CHECK_WORK);
    const a = pocketed(false), again = pocketed(false);
    const fine = { positions: new Float32Array(9), indices: new Uint32Array(3 * 132_276) };
    const reads: CopyReads = { measure: (b) => a.reads.measure(b), printMesh: () => fine as ReturnType<CopyReads["printMesh"]> };
    expect(bodyDiffers(a.body, again.body, reads)).toBe("work");
  });

  // Value: protects=upstream a_component_of_seven_small_spheres_copies and …_forty_… (#33003): the number of ordinary
  // bodies in a component never refuses its copy; fails_when=the work is summed over the bodies; why_new=#33003;
  // seam=cadops pasteNewComponent, copycheck.ts copyRefusal.
  it.each([7, 40])("copies a component of %i small spheres", (count) => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Balls" }, meta(ops, "a part of balls"))).component!;
    for (let i = 0; i < count; i++) must(ops.execute("solid.sphere", { radius: 4, center: [10 * (i % 8), 10 * Math.floor(i / 8), 0], name: `Ball${i}` }, meta(ops, `ball ${i}`)));
    const pasted = must(ops.component.pasteNew({ component: part, translate: [0, 100, 0] }, meta(ops, "a copy")));
    const volume = (component: string) => ops.getState().bodies.filter((b) => b.component === component).reduce((v, b) => v + b.measures.volume_mm3!, 0);
    expect(ops.getState().bodies).toHaveLength(2 * count);
    expect(volume(pasted.component!)).toBeCloseTo(count * (4 / 3) * Math.PI * 64, 6);
    expect(volume(part)).toBeCloseTo(volume(pasted.component!), 6);
  });
});

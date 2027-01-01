// Surface bodies (docs/plans/2026-12-07-surfaces.md S1 and S2): surface.extrude sweeps sketch curves into a body with
// open edges, inspect.measure answers it as upstream's measure_sheet does, and surface.thicken grows it into a solid.
// The bent sheet is upstream's oracle (crates/engine/src/cmd/features_more_tests.rs at 54dafd85, #13704); the other
// values are analytic.

import { describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import { replayLog } from "../src/ops/player.js";
import { KernelFailure } from "../src/kernel/types.js";
import type { OpCall, Response } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

/** A sketch on `plane` holding what `draw` adds, finished. */
function sketched(plane: string, draw: (ops: DesignOps) => void): DesignOps {
  const ops = new DesignOps(kernel, solver);
  must(ops.sketch.create({ plane, name: "S" }, meta(ops, "the sheet's sketch")));
  draw(ops);
  must(ops.sketch.finish({}, meta(ops, "done")));
  return ops;
}

/** A 10 mm line along x on XY swept 5 mm up: one wall facing -y (the line's direction crossed with +z). */
function lineSheet(): DesignOps {
  const ops = sketched("XY", (o) => must(o.sketch.line({ points: [[0, 0], [10, 0]] }, meta(o, "a line"))));
  must(ops.surface.extrude({ curves: ["l1"], distance: 5, name: "Sheet" }, meta(ops, "a wall")));
  return ops;
}

/** Upstream's bent sheet on XZ: a 10 mm floor, a quarter bend of radius 2 and a 10 mm wall, swept 8 mm. */
function bentSheet(): DesignOps {
  const half = Math.SQRT1_2 * 2;
  const ops = sketched("XZ", (o) => {
    must(o.sketch.line({ points: [[-10, 0], [0, 0]] }, meta(o, "the floor")));
    must(o.sketch.arcThreePoint({ start: [0, 0], through: [half, 2 - half], end: [2, 2] }, meta(o, "the bend")));
    must(o.sketch.line({ points: [[2, 2], [2, 12]] }, meta(o, "the wall")));
  });
  must(ops.surface.extrude({ curves: ["l1", "a1", "l2"], distance: 8, name: "Sheet" }, meta(ops, "the bent sheet")));
  return ops;
}

const measures = (ops: DesignOps, name: string) => must(ops.inspect.measure({ body: name })).bodies[0]!.measures;

describe("surface.extrude", () => {
  // Value: protects=a swept curve is a surface body: one wall, open edges, no volume (upstream measure_sheet) and no
  // print mesh; fails_when=the sweep caps the curve, measure reports a volume of 0 or a centre of mass, or the print
  // tessellation hands out an open mesh; why_new=S1 of the surfaces plan; seam=none; no_claim=STL or STEP export (not
  // ported).
  it("sweeps an open curve into a surface body that measures no volume", () => {
    const ops = lineSheet();
    const step = ops.getState().steps.at(-1)!;
    expect(step.status).toBe("ok");
    expect(step.topology!.faces.map((f) => f.role)).toEqual(["side:l1"]);
    expectClose(step.topology!.faces[0]!.normal, [0, -1, 0], 1e-12);
    expect(step.topology!.edges.map((e) => e.role)).toEqual(["bottom|side:l1", "end|side:l1", "end|side:l1#2", "side:l1|top"]);
    const m = measures(ops, "Sheet");
    expect(m.closed).toBe(false);
    expect(m.volume_mm3).toBeNull();
    expect(m.center_of_mass).toBeNull();
    expectClose(m.area_mm2, 50, 1e-12);
    expectClose([...m.bbox.min, ...m.bbox.max], [0, 0, 0, 10, 0, 5], 1e-9);
    const body = ops.displayBodies()[0]!.body;
    expect(kernel.take({ op: "openEdges", body })).toBe(4);
    expect(kernel.take({ op: "tessellate", body, purpose: "display", tolerance: 0.01 }).indices.length).toBeGreaterThan(0);
    expect(() => kernel.take({ op: "tessellate", body, purpose: "print", tolerance: 0.01 })).toThrow(KernelFailure);
    expect(() => kernel.take({ op: "tessellate", body, purpose: "print", tolerance: 0.01 })).toThrow(/surface body \(4 open edges\).*Thicken/);
  });

  // Value: protects=a profile's boundary sweeps by default, walls facing out (outer loop counter-clockwise, its hole
  // clockwise), and a hole and the disc inside it merge away as upstream's merge_regions merges them; fails_when=the
  // default sweeps nothing, a wall faces in, or the shared circle grows twice; why_new=S1 (profiles); seam=none.
  it("sweeps profiles' boundaries facing out of the material, shared sides merged", () => {
    const ops = sketched("XY", (o) => {
      must(o.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(o, "a square")));
      must(o.sketch.circleCenter({ center: [5, 5], radius: 3 }, meta(o, "a circle inside")));
    });
    // Every profile by default: the ring and the disc share the circle, so only the square's walls are left.
    const all = must(ops.surface.extrude({ distance: 5, name: "Box" }, meta(ops, "every profile")));
    expect(all.faces!.map((f) => f.role).sort()).toEqual(["side:l1", "side:l2", "side:l3", "side:l4"]);
    for (const f of ops.getState().steps.at(-1)!.topology!.faces) expect(f.normal[0] * (f.center[0] - 5) + f.normal[1] * (f.center[1] - 5)).toBeGreaterThan(0);
    expectClose(measures(ops, "Box").area_mm2, 200, 1e-12);
    // The ring alone (the larger profile, index 0): its hole's wall faces into the hole.
    const ring = must(ops.surface.extrude({ profiles: [0], distance: 5, name: "Ring" }, meta(ops, "the ring")));
    expect(ring.faces!.map((f) => f.role).sort()).toEqual(["side:c1", "side:l1", "side:l2", "side:l3", "side:l4"]);
    expectClose(measures(ops, "Ring").area_mm2, 200 + 2 * Math.PI * 3 * 5, 1e-9);
    // Thickened along the normals: out of the square, into the hole (toward the circle's axis, 1 < its radius 3).
    must(ops.surface.thicken({ bodies: ["Ring"], thickness: 1, name: "Thick" }, meta(ops, "thicken the ring")));
    expectClose(measures(ops, "Thick").volume_mm3, (12 * 12 - 10 * 10) * 5 + Math.PI * (3 * 3 - 2 * 2) * 5, 1e-9);
    // The index pick is recorded by its region's curves, as solid.extrude records it.
    const ringStep = ops.getState().steps.find((s) => s.bodyName === "Ring")!.stepId;
    const entry = ops.entries().map((e) => e.entry).find((e) => e.kind === "op" && e.stepId === ringStep);
    expect(entry && "decided" in entry ? entry.decided : undefined).toEqual({ profiles: [{ curves: ["l1", "l2", "l3", "l4"], holes: [["c1"]] }] });
  });

  // Value: protects=two regions that share a straight side sweep their union's outline (upstream merge_regions on line
  // pieces), and one region alone keeps the shared side as its wall; fails_when=profileChains stops cancelling a line
  // run both ways, so the shared wall grows twice inside the union, or the leftover pieces fail to close into one loop;
  // why_new=the existing merge case only cancels a circle against itself; seam=none; no_claim=arcs or splines shared.
  it("merges two regions that share a line into their union's outline", () => {
    // A 20 × 10 rectangle cut in two by a line across it at x = 10.
    const ops = sketched("XY", (o) => {
      must(o.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(o, "a rectangle")));
      must(o.sketch.line({ points: [[10, -5], [10, 15]] }, meta(o, "a line across it")));
    });
    // Both regions by default: the union's perimeter, 60 mm, times 5; the cut line grows no wall.
    const all = must(ops.surface.extrude({ distance: 5, name: "Union" }, meta(ops, "both regions")));
    expect(all.faces!.some((f) => f.role.startsWith("side:l5"))).toBe(false);
    expectClose(measures(ops, "Union").area_mm2, 300, 1e-9);
    // Closed into one shell: thickened outward by 1 it is the 22 × 12 ring less the 20 × 10 one, 5 high.
    must(ops.surface.thicken({ bodies: ["Union"], thickness: 1, name: "Frame" }, meta(ops, "a frame")));
    expectClose(measures(ops, "Frame").volume_mm3, (22 * 12 - 20 * 10) * 5, 1e-9);
    // The left region alone: a 10 × 10 square whose right wall is the cut line.
    const left = must(ops.surface.extrude({ profiles: [{ point: [5, 5] }], distance: 5, name: "Left" }, meta(ops, "the left region")));
    expect(left.faces!.some((f) => f.role === "side:l5")).toBe(true);
    expectClose(measures(ops, "Left").area_mm2, 200, 1e-9);
    // Extended (ship coverage audit, 2026-12-11): Value: protects=a shared arc side cancels as a shared line does: the
    // union of the two regions an arc cuts the rectangle into sweeps the rectangle's outline only; fails_when=profileChains
    // matches shared sides by line pieces alone, so the arc grows a wall inside the union (or twice) and the frame is not
    // one shell; why_new=only lines and a circle were cancelled; seam=none; no_claim=splines shared by two regions.
    const arcCut = sketched("XY", (o) => {
      must(o.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(o, "a rectangle")));
      must(o.sketch.arcThreePoint({ start: [10, 10], through: [12, 5], end: [10, 0] }, meta(o, "an arc across it")));
    });
    const arcUnion = must(arcCut.surface.extrude({ distance: 5, name: "Union" }, meta(arcCut, "both regions")));
    expect(arcUnion.faces!.some((f) => f.role.startsWith("side:a1"))).toBe(false);
    expectClose(measures(arcCut, "Union").area_mm2, 300, 1e-9);
    must(arcCut.surface.thicken({ bodies: ["Union"], thickness: 1, name: "Frame" }, meta(arcCut, "a frame")));
    expectClose(measures(arcCut, "Frame").volume_mm3, (22 * 12 - 20 * 10) * 5, 1e-9);
  });

  // Value: protects=picked curves chain end to end in any order and either way round (upstream curve_chains), and a
  // closed chain sweeps a closed run of walls; fails_when=a reversed curve breaks the chain or the walls of one chain
  // face different ways; why_new=S1 (curves); seam=none.
  it("chains picked curves end to end, turning one round where it must", () => {
    const ops = sketched("XY", (o) => {
      must(o.sketch.line({ points: [[0, 0], [10, 0]] }, meta(o, "bottom")));
      must(o.sketch.line({ points: [[0, 10], [10, 10]] }, meta(o, "top, drawn the other way")));
      must(o.sketch.line({ points: [[10, 0], [10, 10]] }, meta(o, "right")));
      must(o.sketch.line({ points: [[0, 10], [0, 0]] }, meta(o, "left")));
    });
    must(ops.surface.extrude({ curves: ["l1", "l2", "l3", "l4"], distance: 5, name: "Loop" }, meta(ops, "the loop")));
    const m = measures(ops, "Loop");
    expect(m.closed).toBe(false);
    expect(m.faces).toBe(4);
    expect(kernel.take({ op: "openEdges", body: ops.displayBodies()[0]!.body })).toBe(8);
    // One way round: thickening by 1 is all outward (220) or all inward (180), never a mix.
    must(ops.surface.thicken({ bodies: ["Loop"], thickness: 1, name: "Wall" }, meta(ops, "a wall")));
    expectClose(measures(ops, "Wall").volume_mm3, 220, 1e-9);
    // Extended (ship coverage audit, 2026-12-11): Value: protects=an open chain joins at its head as at its tail: an L
    // picked second leg first, and two legs drawn out of the same corner, each sweep one L facing out of the corner;
    // fails_when=curveChains only appends at the tail, so the legs sweep as two chains, or one leg turns round and the
    // walls face opposite ways; why_new=only a closed loop was chained here; seam=none; no_claim=a chain that branches.
    const corner = (draw: (o: DesignOps) => void, curves: string[]) => {
      const o = sketched("XY", draw);
      must(o.surface.extrude({ curves, distance: 5, name: "L" }, meta(o, `picked ${curves.join(", ")}`)));
      expect(o.getState().steps.at(-1)!.status).toBe("ok");
      must(o.surface.thicken({ bodies: ["L"], thickness: 1, name: "Bracket" }, meta(o, "a bracket")));
      // Out of the corner: two 10 × 1 × 5 legs and the 1 × 1 × 5 block that closes their outer corner (95 if inward).
      expectClose(measures(o, "Bracket").volume_mm3, 105, 1e-9);
    };
    corner((o) => must(o.sketch.line({ points: [[0, 0], [10, 0], [10, 10]] }, meta(o, "an L"))), ["l2", "l1"]);
    corner((o) => {
      must(o.sketch.line({ points: [[10, 0], [10, 10]] }, meta(o, "up from the corner")));
      must(o.sketch.line({ points: [[10, 0], [0, 0]] }, meta(o, "left from the corner")));
    }, ["l1", "l2"]);
  });

  // Value: protects=a circle picked as a curve is a closed chain of its own whose wall faces out, as a counter-clockwise
  // profile's does (facingOut turns OCCT's prism of a full circle, which faces in); fails_when=facingOut misreads a
  // circle's tangent and leaves its wall facing in, so a positive thickness grows toward the axis; why_new=circles were
  // swept only as profiles (the ring's hole); seam=none; no_claim=splines and ellipses (their thicken is not covered).
  it("sweeps a circle picked as a curve facing out", () => {
    const ops = sketched("XY", (o) => must(o.sketch.circleCenter({ center: [20, 0], radius: 3 }, meta(o, "a circle"))));
    must(ops.surface.extrude({ curves: ["c1"], distance: 5, name: "Tube" }, meta(ops, "a tube")));
    expectClose(measures(ops, "Tube").area_mm2, 2 * Math.PI * 3 * 5, 1e-9);
    // Out by 1: radii 3 to 4 (35π); a wall facing in would give radii 2 to 3 (25π).
    must(ops.surface.thicken({ bodies: ["Tube"], thickness: 1, name: "Pipe" }, meta(ops, "a pipe")));
    expectClose(measures(ops, "Pipe").volume_mm3, Math.PI * (4 * 4 - 3 * 3) * 5, 1e-9);
    expectClose(measures(ops, "Pipe").center_of_mass, [20, 0, 2.5], 1e-9);
  });

  // Value: protects=a curve that ends at a circle's angle-0 point sweeps in either pick order: curveChains joins the
  // circle onto the line's chain when the line comes first, as upstream's curve_chains does, and the wire runs the
  // circle as two half arcs (one shell); picked circle first, the two are chains of their own (two shells), as upstream
  // builds them; fails_when=chainWire refuses a circle inside a chain, so the same picks build in one order and fail in
  // the other; why_new=the S1/S2 adversarial review (2026-12-08); seam=none; no_claim=thickening either (three walls
  // meet at the joint, or the two shells touch).
  it("sweeps a radius line and its circle in either pick order", () => {
    for (const [curves, faces] of [[["l1", "c1"], 3], [["c1", "l1"], 2]] as const) {
      const ops = sketched("XY", (o) => {
        must(o.sketch.circleCenter({ center: [0, 0], radius: 3 }, meta(o, "a circle")));
        must(o.sketch.line({ points: [[0, 0], [3, 0]] }, meta(o, "a radius to its angle-0 point")));
      });
      must(ops.surface.extrude({ curves: [...curves], distance: 5, name: "Flag" }, meta(ops, `picked ${curves.join(", ")}`)));
      expect(ops.getState().steps.at(-1)!.status).toBe("ok");
      expectClose(measures(ops, "Flag").area_mm2, 3 * 5 + 2 * Math.PI * 3 * 5, 1e-9);
      // The line's wall, and the circle's as two half arcs (one chain) or as one closed wall (a chain of its own).
      expect(measures(ops, "Flag").faces).toBe(faces);
    }
  });

  // Value: protects=a picked curve made construction geometry by a later Edit Sketch stops sweeping: the step fails
  // naming it, as surface.extrude refuses construction picks when it lands; fails_when=replay sweeps the construction
  // line and the wall stays ok (the S1/S2 outside review, 2026-12-08); why_new=the review; seam=none.
  it("fails a surface whose picked curve became construction geometry", () => {
    const ops = lineSheet();
    const sketch = ops.getState().steps.find((s) => s.command === "sketch.create")!.stepId;
    must(ops.sketch.edit({ sketch }, meta(ops, "edit the sketch")));
    must(ops.sketch.construction({ curves: ["l1"], value: true }, meta(ops, "the line is construction")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const sheet = ops.getState().steps.find((s) => s.command === "surface.extrude")!;
    expect(sheet.status).toBe("failed");
    expect(sheet.error).toMatch(/curve l1 .*construction geometry now/);
    expect(ops.getState().bodies).toEqual([]);
  });

  // Value: protects=bad picks are refused before anything lands; fails_when=an unknown or construction curve is
  // logged and fails later; why_new=S1; seam=none.
  // Extended (ship coverage audit): Value: protects=surface.extrude's other guards: a profile index the sketch lacks, a
  // direction with a symmetric extent, a body name a surface or a thicken already holds, an open sketch; fails_when=one
  // of those checks is dropped and the step lands to fail on replay, or BODY_MAKERS forgets a surface command so two
  // bodies share a name; why_new=only the curve picks were refused here; seam=none; no_claim=solid.extrude's own guards.
  it("refuses curves the sketch does not have, and construction curves", () => {
    const ops = sketched("XY", (o) => {
      must(o.sketch.line({ points: [[0, 0], [10, 0]] }, meta(o, "a line")));
      must(o.sketch.line({ points: [[0, 5], [10, 5]], construction: true }, meta(o, "a guide")));
    });
    expect(refused(ops.surface.extrude({ curves: ["l9"], distance: 5 }, meta(ops, "no such curve")), "BadParams").context?.["pointer"] ?? "/curves/0").toBe("/curves/0");
    refused(ops.surface.extrude({ curves: ["l2"], distance: 5 }, meta(ops, "a construction line")), "BadParams");
    refused(ops.surface.extrude({ curves: ["l1", "l1"], distance: 5 }, meta(ops, "twice")), "BadParams");
    refused(ops.execute("surface.extrude", { curves: ["l1"], distance: 5, taper: 3 }, meta(ops, "a taper")), "BadParams");
    // The sketch has no closed profile: an index pick names nothing.
    refused(ops.surface.extrude({ profiles: [0], distance: 5 }, meta(ops, "a profile it lacks")), "BadParams");
    refused(ops.surface.extrude({ curves: ["l1"], distance: 5, extent: "symmetric", direction: "negative" }, meta(ops, "both ways and one way")), "BadParams");
    expect(ops.getState().steps.filter((s) => s.command === "surface.extrude")).toEqual([]);
    // Extended (ship coverage audit, 2026-12-10): Value: protects=surface.extrude checks its sketch as solid.extrude does:
    // a step id that is no sketch is an unresolved reference, and a document without a finished sketch disables it;
    // fails_when=the sketchError or lastSketch check is dropped for surface.extrude, so the step lands and fails on replay;
    // why_new=only curve and profile picks were refused; seam=none; no_claim=a sketch whose last finish did not solve.
    expect(refused(ops.surface.extrude({ sketch: "nope", curves: ["l1"], distance: 5 }, meta(ops, "no such sketch")), "UnresolvedReference").what).toMatch(/names no sketch on the path/);
    const empty = new DesignOps(kernel, solver);
    expect(refused(empty.surface.extrude({ curves: ["l1"], distance: 5 }, meta(empty, "no sketch yet")), "Disabled").what).toMatch(/no finished sketch/);
    expect(empty.getState().steps).toEqual([]);
    // A name a surface extrude or a thicken holds is taken for the next surface extrude.
    must(ops.surface.extrude({ curves: ["l1"], distance: 5, name: "Sheet" }, meta(ops, "a wall")));
    must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 1, name: "Slab" }, meta(ops, "a slab")));
    for (const name of ["Sheet", "Slab"]) {
      expect(refused(ops.surface.extrude({ curves: ["l1"], distance: 5, name }, meta(ops, `the name ${name} again`)), "BadParams").what).toMatch(/a name no other body uses/);
    }
    // While a sketch is open, neither command lands.
    must(ops.sketch.create({ plane: "XY", name: "T" }, meta(ops, "another sketch")));
    refused(ops.surface.extrude({ sketch: ops.getState().steps[0]!.stepId, curves: ["l1"], distance: 5 }, meta(ops, "while sketching")), "Disabled");
    refused(ops.surface.thicken({ bodies: ["Sheet"], thickness: 1 }, meta(ops, "while sketching")), "Disabled");
    expect(ops.getState().steps.filter((s) => s.command.startsWith("surface.")).length).toBe(2);
  });

  // Value: protects=two curves that cross each sweep a wall named for its own curve and facing the way that curve runs;
  // fails_when=a wall's role is read from the curve nearest one sample on it alone (both walls' samples lie on the
  // crossing, so both were named for l1 and the sweep refused); why_new=found by the Codex review of PR #44;
  // seam=none; no_claim=two curves that touch tangentially (their walls share a direction there).
  it("sweeps curves that cross each into a wall of its own", () => {
    const ops = sketched("XY", (o) => {
      must(o.sketch.line({ points: [[-5, 0], [5, 0]] }, meta(o, "along x")));
      must(o.sketch.line({ points: [[0, -5], [0, 5]] }, meta(o, "along y, crossing it in the middle")));
    });
    must(ops.surface.extrude({ curves: ["l1", "l2"], distance: 5, name: "Cross" }, meta(ops, "a wall each")));
    const step = ops.getState().steps.at(-1)!;
    expect(step.status).toBe("ok");
    const faces = step.topology!.faces;
    expect(faces.map((f) => f.role).sort()).toEqual(["side:l1", "side:l2"]);
    expectClose(faces.find((f) => f.role === "side:l1")!.normal, [0, -1, 0], 1e-12); // +x crossed with +z
    expectClose(faces.find((f) => f.role === "side:l2")!.normal, [1, 0, 0], 1e-12); // +y crossed with +z
    expectClose(measures(ops, "Cross").area_mm2, 100, 1e-9);
  });

  // Value: protects=an arc whose ends lie closer than the chain closes within sweeps into the full ring wall it is;
  // fails_when=the arc's length is its chord (0.5 nm here, so it is refused as too short) or its wire is three points two
  // of which coincide; why_new=found by the Codex review of PR #44; seam=none; no_claim=arcs whose ends lie farther
  // apart than that (they sweep as before).
  it("sweeps an arc whose ends all but meet as the full turn it is", () => {
    const a = 2 * Math.PI - 5e-8;
    const ops = sketched("XY", (o) => must(o.sketch.arcThreePoint({ start: [10, 0], through: [-10, 0], end: [10 * Math.cos(a), 10 * Math.sin(a)] }, meta(o, "all but a circle"))));
    must(ops.surface.extrude({ curves: ["a1"], distance: 5, name: "Ring" }, meta(ops, "a ring wall")));
    const step = ops.getState().steps.at(-1)!;
    expect(step.status).toBe("ok");
    expect(step.topology!.faces.map((f) => f.role).sort()).toEqual(["side:a1", "side:a1#2"]);
    const m = measures(ops, "Ring");
    expect(m.closed).toBe(false);
    expectClose(m.area_mm2, 2 * Math.PI * 10 * 5, 1e-6);
  });

  // Value: protects=an arc drawn clockwise sweeps a wall facing the way the arc runs crossed with the normal, toward its
  // centre (+y at its middle), so a positive thickness grows inward; fails_when=facingOut reads an arc's tangent as if
  // every arc ran counter-clockwise, and the wall faces away from the centre (thicken 1 gives 52.5π, not 47.5π);
  // why_new=every arc swept here ran counter-clockwise; seam=none; no_claim=arcs inside a closed chain.
  it("sweeps a clockwise arc facing the way it runs", () => {
    const ops = sketched("XY", (o) => must(o.sketch.arcThreePoint({ start: [10, 0], through: [0, -10], end: [-10, 0] }, meta(o, "a clockwise half turn"))));
    must(ops.surface.extrude({ curves: ["a1"], distance: 5, name: "Half" }, meta(ops, "a half-pipe wall")));
    const step = ops.getState().steps.at(-1)!;
    expect(step.status).toBe("ok");
    // One wall, its centre at the arc's middle (x = 0). Its normal is OCCT's surface derivative, the radius long on a
    // cylinder, so only its direction is the claim.
    const faces = step.topology!.faces;
    expect(faces.map((f) => f.role)).toEqual(["side:a1"]);
    expectClose(faces[0]!.center[0], 0, 1e-6);
    const n = faces[0]!.normal;
    expectClose(n.map((x) => x / Math.hypot(...n)), [0, 1, 0], 1e-9);
    // Inward by 1: half of the ring between radii 9 and 10, 5 high.
    must(ops.surface.thicken({ bodies: ["Half"], thickness: 1, name: "Slab" }, meta(ops, "a slab")));
    expectClose(measures(ops, "Slab").volume_mm3, 47.5 * Math.PI, 1e-9);
  });

  // Value: protects=a surface extrude's extent: direction negative sweeps from the sketch plane down its normal, a
  // symmetric extent half each way, the wall facing the same way in both; fails_when=extentSpan loses the sign or the
  // half, so the sheet grows up from the plane or twice as far; why_new=only the default (positive) extent was swept in
  // these tests, symmetric only in the session golden; seam=none; no_claim=the open edges' roles under those extents.
  it("sweeps down the sketch's normal, and about its plane", () => {
    for (const [extent, z0, z1] of [[{ direction: "negative" }, -5, 0], [{ extent: "symmetric" }, -2.5, 2.5]] as const) {
      const ops = sketched("XY", (o) => must(o.sketch.line({ points: [[0, 0], [10, 0]] }, meta(o, "a line"))));
      must(ops.surface.extrude({ curves: ["l1"], distance: 5, name: "Sheet", ...extent }, meta(ops, "a wall")));
      const m = measures(ops, "Sheet");
      expectClose([...m.bbox.min, ...m.bbox.max], [0, 0, z0, 10, 0, z1], 1e-9);
      expectClose(m.area_mm2, 50, 1e-12);
      expectClose(ops.getState().steps.at(-1)!.topology!.faces[0]!.normal, [0, -1, 0], 1e-12);
    }
  });

  // Value: protects=an amended profile pick rebuilds the sheet on the region it now names and records that region's
  // curves; fails_when=amendDecision keeps the old decided record for surface.extrude (replay reads the recorded region
  // first), so the walls of the old region stay; why_new=only curve and distance amends were tested; seam=none;
  // no_claim=picks moved to another sketch.
  it("rebuilds on an amended profile pick, recording the new region", () => {
    const ops = sketched("XY", (o) => {
      must(o.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(o, "a square")));
      must(o.sketch.circleCenter({ center: [5, 5], radius: 3 }, meta(o, "a circle inside")));
    });
    const walls = must(ops.surface.extrude({ profiles: [0], distance: 5, name: "Walls" }, meta(ops, "the ring")));
    expectClose(measures(ops, "Walls").area_mm2, 200 + 2 * Math.PI * 3 * 5, 1e-9);
    must(ops.amend(walls.feature, { profiles: [1] }, meta(ops, "the disc instead")));
    expectClose(measures(ops, "Walls").area_mm2, 2 * Math.PI * 3 * 5, 1e-9);
    const entry = ops.entries().map((e) => e.entry).filter((e) => e.kind === "amend" && e.stepId === walls.feature).at(-1);
    expect(entry && "decided" in entry ? entry.decided : undefined).toEqual({ profiles: [{ curves: ["c1"], holes: [] }] });
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expect(measures(fresh, "Walls")).toEqual(measures(ops, "Walls"));
  });

  // Value: protects=a surface extrude whose sketch is retracted fails naming the sketch rather than going quietly with it
  // (as solid.extrude does: a body's step stays on the timeline), and builds again on undo; fails_when=replay's noSketch
  // retracts the surface extrude along with its sketch; why_new=no test retracted a surface's sketch; seam=none.
  it("fails, rather than retracts, when its sketch is retracted", () => {
    const ops = lineSheet();
    const sketch = ops.getState().steps[0]!.stepId;
    const sheet = ops.getState().steps.at(-1)!.stepId;
    const step = () => ops.getState().steps.find((s) => s.stepId === sheet)!;
    must(ops.retract(sketch, meta(ops, "drop the sketch")));
    expect([step().status, step().error]).toEqual(["failed", `sketch ${sketch} is not on the path`]);
    expect(ops.getState().bodies).toEqual([]);
    must(ops.undo(meta(ops, "the sketch back")));
    expect(step().status).toBe("ok");
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Sheet"]);
  });
});

describe("surface.thicken", () => {
  // Value: protects=Thicken grows the surface along its normal, against it when negative, about it when symmetric,
  // and keeps the surface (operation new); fails_when=the sign or the symmetric split is lost, or the source body is
  // consumed; why_new=S2 of the surfaces plan; seam=none.
  it("grows the surface along, against and about its normal, keeping the surface", () => {
    const cases: [number, boolean, number, number][] = [[2, false, -2, 0], [-2, false, 0, 2], [2, true, -1, 1]];
    for (const [thickness, symmetric, y0, y1] of cases) {
      const ops = lineSheet();
      const r = must(ops.surface.thicken({ bodies: ["Sheet"], thickness, symmetric, name: "Slab" }, meta(ops, "a slab")));
      expect(r.evaluation.status).toBe("ok");
      expect(r.created_bodies).toEqual(["Slab"]);
      expect(ops.getState().bodies.map((b) => b.name).sort()).toEqual(["Sheet", "Slab"]);
      const m = measures(ops, "Slab");
      expect(m.closed).toBe(true);
      expectClose(m.volume_mm3, 100, 1e-9);
      expectClose([m.bbox.min[1], m.bbox.max[1]], [y0, y1], 1e-6);
      expectClose(m.center_of_mass, [5, (y0 + y1) / 2, 2.5], 1e-9);
      const roles = r.faces!.map((f) => f.role).sort();
      expect(roles).toEqual(["opposite:side:l1", "side:l1", "wall:bottom|side:l1", "wall:end|side:l1", "wall:end|side:l1#2", "wall:side:l1|top"]);
      // The skin on the side the normal points to keeps the surface's role.
      const front = r.faces!.find((f) => f.role === "side:l1")!.index;
      const y = ops.getState().steps.at(-1)!.topology!.faces.find((f) => f.index === front)!.center[1];
      expectClose(y, y0, 1e-9);
      expect(measures(ops, "Sheet").closed).toBe(false);
    }
  });

  // Value: protects=upstream's oracle: the bent sheet thickened by -1 toward the bend's axis is 8 (20 + 3π/4) mm³, and
  // by the bend's radius or more it is refused naming the collapse and the radius (#13704); fails_when=the offset
  // crosses itself into a broken solid, or the crease thickening of MakeThickSolidBySimple comes back; why_new=S2;
  // seam=none.
  it("matches upstream's bent sheet, and refuses to thicken past the bend's radius", () => {
    const ops = bentSheet();
    must(ops.surface.thicken({ bodies: ["Sheet"], thickness: -1, name: "Slab" }, meta(ops, "by one")));
    // Measured 178.84955592153884 against 178.84955592153875: the walls are exact planes and the bend an exact cylinder.
    expectClose(measures(ops, "Slab").volume_mm3, 8 * (20 + 0.75 * Math.PI), 1e-12);
    for (const t of [-2, -3]) {
      const again = bentSheet();
      const r = must(again.surface.thicken({ bodies: ["Sheet"], thickness: t, name: "Slab" }, meta(again, `by ${t}`)));
      expect(r.evaluation.status).toBe("failed");
      expect(r.evaluation.error!.what).toMatch(/collapses side:a1.*radius of curvature \(2 mm\)/);
      expect(again.getState().bodies.map((b) => b.name)).toEqual(["Sheet"]);
    }
    // Extended (ship coverage audit, 2026-12-11): Value: protects=a symmetric thicken collapses a wall when half its
    // thickness reaches the radius, and the error says thicken by less than the radius each way; fails_when=the collapse
    // check compares the whole thickness (refusing 5 about a 3 mm tube) or ignores the inward half; why_new=only one-sided
    // collapses were checked; seam=none; no_claim=symmetric collapses of free-form walls (sampled curvature).
    for (const [t, ok] of [[5, true], [7, false]] as const) {
      const ops = sketched("XY", (o) => must(o.sketch.circleCenter({ center: [0, 0], radius: 3 }, meta(o, "a circle"))));
      must(ops.surface.extrude({ curves: ["c1"], distance: 5, name: "Tube" }, meta(ops, "a tube")));
      const r = must(ops.surface.thicken({ bodies: ["Tube"], thickness: t, symmetric: true, name: "Pipe" }, meta(ops, `${t} about it`)));
      expect(r.evaluation.status).toBe(ok ? "ok" : "failed");
      // 5 about the wall: radii 0.5 to 5.5, 5 high (150π); 7 about it reaches 3.5 inward, past the radius.
      if (ok) expectClose(measures(ops, "Pipe").volume_mm3, 150 * Math.PI, 1e-9);
      else expect(r.evaluation.error!.what).toMatch(/collapses side:c1.*\(3 mm\).*each way/);
    }
  });

  // Value: protects=sheets swept from free-form curves thicken: OCCT's offset refuses a face that is C0 inside, which a
  // B-spline joined from Bézier pieces is by its knots (found by the ship coverage audit, 2026-12-07); fails_when=the
  // spline's joins are not relaxed to C1, or an ellipse's quarters are not walls of their own, and the offset fails;
  // why_new=only lines, arcs and circles were thickened; seam=none; no_claim=a spline sheet's exact volume (the
  // oracle is the strip identity, not a closed form).
  it("thickens sheets swept from a spline and an ellipse", () => {
    // An ellipse's wall offset by ±1 encloses 5 (P ± π) (Steiner's formula), P its perimeter: the integral below
    // converges to rounding, its integrand being smooth and periodic.
    const [a, b, n] = [10, 4, 4096];
    let sum = 0;
    for (let i = 0; i < n; i++) sum += Math.hypot(a * Math.sin((2 * Math.PI * (i + 0.5)) / n), b * Math.cos((2 * Math.PI * (i + 0.5)) / n));
    const perimeter = (sum * 2 * Math.PI) / n;
    for (const t of [1, -1]) {
      const ops = sketched("XY", (o) => must(o.sketch.ellipse({ center: [0, 0], major: [a, 0], minor_radius: b, axes: false }, meta(o, "an ellipse"))));
      must(ops.surface.extrude({ curves: ["e1"], distance: 5, name: "Shell" }, meta(ops, "an elliptic shell")));
      expectClose(measures(ops, "Shell").area_mm2, 5 * perimeter, 1e-6);
      const r = must(ops.surface.thicken({ bodies: ["Shell"], thickness: t, name: "Slab" }, meta(ops, `by ${t}`)));
      expect(r.evaluation.status).toBe("ok");
      const m = measures(ops, "Slab");
      expect(m.closed).toBe(true);
      expectClose(m.volume_mm3, 5 * (perimeter + t * Math.PI), 1e-6);
      // The quarters are walls of their own, tangent to each other; the skin the normals point to keeps their roles.
      expect(r.faces!.map((f) => f.role).filter((x) => x.startsWith("side:")).sort()).toEqual(["side:e1", "side:e1#2", "side:e1#3", "side:e1#4"]);
    }
    // A spline's pieces stay one wall. An open strip thickened by t and by -t together enclose 2 t times its area.
    const volumes = [1, -1].map((t) => {
      const ops = sketched("XY", (o) => must(o.sketch.splineFitPoint({ points: [[20, 0], [25, 5], [30, 0]] }, meta(o, "a spline"))));
      must(ops.surface.extrude({ curves: ["s1"], distance: 5, name: "Sheet" }, meta(ops, "a curved sheet")));
      expect(measures(ops, "Sheet").faces).toBe(1);
      must(ops.surface.thicken({ bodies: ["Sheet"], thickness: t, name: "Slab" }, meta(ops, `by ${t}`)));
      expect(measures(ops, "Slab").closed).toBe(true);
      return [measures(ops, "Slab").volume_mm3!, measures(ops, "Sheet").area_mm2] as const;
    });
    // The volumes are integrated span by span to rounding; the sheet's area at OCCT's fixed order, about 1e-5 off over a
    // spline's wall (kernel/ops/src/measure.rs), hence the tolerance.
    expectClose(volumes[0]![0] + volumes[1]![0], 2 * volumes[0]![1], 1e-4);
  });

  // Value: protects=Thicken refuses what it would build broken: an ellipse's wall offset inward past its smallest
  // radius of curvature (b²/a = 1.6 mm at the ends of its major axis), and a ring's outline and hole grown into each
  // other; fails_when=the collapse check knows cylinders only, or the shells' solids are put in one compound
  // overlapping, and the step lands ok with a self-intersecting solid or material counted twice (the S1/S2 outside
  // review, 2026-12-08: 669 mm³ inside a 628 mm³ prism, 571 mm³ inside a 500 mm³ one); why_new=the review; seam=none;
  // no_claim=the exact threshold (the curvature is sampled).
  it("refuses an offset past a free-form wall's curvature, and shells grown into each other", () => {
    for (const [t, ok] of [[-1.5, true], [-1.7, false]] as const) {
      const ops = sketched("XY", (o) => must(o.sketch.ellipse({ center: [0, 0], major: [10, 0], minor_radius: 4, axes: false }, meta(o, "an ellipse"))));
      must(ops.surface.extrude({ curves: ["e1"], distance: 5, name: "Shell" }, meta(ops, "an elliptic shell")));
      const r = must(ops.surface.thicken({ bodies: ["Shell"], thickness: t, name: "Slab" }, meta(ops, `by ${t}`)));
      expect(r.evaluation.status).toBe(ok ? "ok" : "failed");
      if (!ok) expect(r.evaluation.error!.what).toMatch(/collapses side:e1(#\d)?: .*radius of curvature \(about 1\.6 mm\)/);
    }
    // Upstream a_fold_refusal_names_the_point_that_sets_the_wall (#33983): two control-point splines turning left, the
    // tightest bend, radius 0.44796 mm, near the second's end at (5.1227, 11.9838).
    const bends = sketched("XY", (o) => {
      must(o.sketch.splineControlPoint({ points: [[0, 0], [4, 0], [6, 1], [6, 6]] }, meta(o, "the first bend")));
      must(o.sketch.splineControlPoint({ points: [[6, 6], [6, 9], [6, 12], [5, 12]] }, meta(o, "the second bend")));
    });
    must(bends.surface.extrude({ curves: ["s1", "s2"], distance: 10, name: "Sheet" }, meta(bends, "the sheet")));
    const fold = must(bends.surface.thicken({ bodies: ["Sheet"], thickness: -2, name: "Wall" }, meta(bends, "too thick"))).evaluation.error!.what;
    const said = /at \(([^)]*)\), so the face's offset would fold there; on that side the wall must be thinner than about ([\d.]+) mm/.exec(fold);
    expect(said, fold).not.toBeNull();
    const [x, y, z] = said![1]!.split(", ").map(Number) as [number, number, number];
    expect(Math.abs(Number(said![2]) - 0.44796)).toBeLessThan(0.01);
    expect(Math.max(Math.abs(x - 5.1227), Math.abs(y - 11.9838))).toBeLessThan(0.05);
    expect(Math.abs(z - 5)).toBeLessThanOrEqual(5);
    const ring = (t: number) => {
      const ops = sketched("XY", (o) => {
        must(o.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(o, "a square")));
        must(o.sketch.circleCenter({ center: [5, 5], radius: 3 }, meta(o, "a hole")));
      });
      must(ops.surface.extrude({ profiles: [0], distance: 5, name: "Ring" }, meta(ops, "the ring")));
      return { ops, r: must(ops.surface.thicken({ bodies: ["Ring"], thickness: t, name: "Thick" }, meta(ops, `by ${t}`))) };
    };
    // Against the normals: into the square, away from the hole's axis. By 0.5 the two bands stay apart.
    const apart = ring(-0.5);
    expect(apart.r.evaluation.status).toBe("ok");
    expectClose(measures(apart.ops, "Thick").volume_mm3, (10 * 10 - 9 * 9) * 5 + Math.PI * (3.5 * 3.5 - 3 * 3) * 5, 1e-9);
    // By 2 the hole's band (radius 3 to 5) reaches into the square's (2 mm in from each side).
    const crossed = ring(-2);
    expect(crossed.r.evaluation.status).toBe("failed");
    expect(crossed.r.evaluation.error!.what).toMatch(/shells 1 and 2 overlap/);
    expect(crossed.ops.getState().bodies.map((b) => b.name)).toEqual(["Ring"]);
  });

  // Value: protects=Thicken refuses one open chain whose walls grow into each other: a hook whose inner leg (y = 1) is
  // thickened toward the outer one (y = 0) touches it at 1 and crosses it at 2, and both fail naming the walls; by 0.5 it
  // builds, the 33 mm chain × 5 × 0.5 plus a 0.5 × 0.5 × 5 block at each of its four outer corners; fails_when=only
  // separate shells are checked against each other (overlapError), so the hook lands ok with a self-intersecting solid
  // (364.44 mm³ at 2 where the union is 370); why_new=the read-only review of the final head (r3p1/outside-voice#3);
  // seam=none; no_claim=a single face folding over itself (the curvature samples cover that).
  it("refuses walls of one chain grown into each other", () => {
    for (const [t, ok] of [[0.5, true], [1, false], [2, false]] as const) {
      const ops = sketched("XY", (o) => must(o.sketch.line({ points: [[0, 0], [10, 0], [10, 5], [2, 5], [2, 1], [8, 1]] }, meta(o, "a hook"))));
      must(ops.surface.extrude({ curves: ["l1", "l2", "l3", "l4", "l5"], distance: 5, name: "Hook" }, meta(ops, "the hook's walls")));
      const r = must(ops.surface.thicken({ bodies: ["Hook"], thickness: t, name: "Thick" }, meta(ops, `by ${t}`)));
      expect(r.evaluation.status).toBe(ok ? "ok" : "failed");
      if (ok) expectClose(measures(ops, "Thick").volume_mm3, 33 * 5 * 0.5 + 4 * 0.5 * 0.5 * 5, 1e-9);
      else expect(r.evaluation.error!.what).toMatch(/thickened walls run into each other/);
    }
  });

  // Value: protects=Thicken takes one surface body and new only; fails_when=a solid is thickened, an unknown body or a
  // boolean operation is logged; why_new=S2 (decision 4: join, cut and intersect wait for booleans); seam=none.
  it("refuses a solid, an unknown body and operations it does not know", () => {
    const ops = lineSheet();
    must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 1, name: "Slab" }, meta(ops, "a slab")));
    expect(refused(ops.surface.thicken({ bodies: ["Slab"], thickness: 1 }, meta(ops, "thicken a solid")), "BadParams").what).toMatch(/closed already/);
    expect(refused(ops.surface.thicken({ bodies: ["Nope"], thickness: 1 }, meta(ops, "no such body")), "BadParams").what).toMatch(/Sheet, Slab/);
    refused(ops.execute("surface.thicken", { bodies: ["Sheet"], thickness: 1, operation: "auto" }, meta(ops, "auto")), "BadParams");
    expect(refused(ops.execute("surface.thicken", { bodies: ["Sheet"], thickness: 1, targets: ["Slab"] }, meta(ops, "targets of a new body")), "BadParams").context["pointer"]).toBe("/targets");
    expect(refused(ops.execute("surface.thicken", { bodies: ["Sheet"], thickness: 1, operation: "cut", name: "Cut" }, meta(ops, "a cut named")), "BadParams").context["pointer"]).toBe("/name");
    refused(ops.execute("surface.thicken", { bodies: ["Sheet", "Slab"], thickness: 1 }, meta(ops, "two")), "BadParams");
    refused(ops.execute("surface.thicken", { bodies: ["Sheet"], thickness: 0 }, meta(ops, "none")), "BadParams");
    refused(ops.surface.thicken({ bodies: ["Sheet"], thickness: 1, name: "Sheet" }, meta(ops, "a taken name")), "BadParams");
  });

  // Value: protects=solid.fillet refuses a surface body, whose faces need not face one way: a filleted sheet thickened
  // into a broken solid that landed ok with a wrong volume (the S1/S2 final review, 2026-12-08); its thickened solid
  // still fillets; fails_when=the {all: <step>} pick skips the closed check; why_new=the review; seam=none;
  // no_claim=surface.fillet (S5, not ported).
  it("refuses to fillet a surface body, and fillets the solid thickened from it", () => {
    const ops = sketched("XY", (o) => must(o.sketch.line({ points: [[0, 0], [10, 0], [10, 10]] }, meta(o, "an L"))));
    must(ops.surface.extrude({ curves: ["l1", "l2"], distance: 5, name: "Sheet" }, meta(ops, "an L-shaped sheet")));
    const sheet = ops.getState().steps.at(-1)!.stepId;
    expect(refused(ops.solid.fillet({ edges: { all: sheet }, radius: 1 }, meta(ops, "round the sheet")), "BadParams").what).toMatch(/Sheet is a surface body/);
    must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 1, name: "Slab" }, meta(ops, "a slab")));
    const slab = ops.getState().steps.at(-1)!.stepId;
    must(ops.solid.fillet({ edges: { all: slab }, radius: 0.2 }, meta(ops, "round the slab")));
    expect(ops.getState().steps.at(-1)!.status).toBe("ok");
  });

  // Value: protects=undo, an amend and a fresh replay of the log build the same solid; fails_when=the thicken's memo
  // keys miss its thickness or its surface, or replay cannot find the surface it names; why_new=the plan's "Done when";
  // seam=none.
  it("builds the same solid after an amend, an undo and a fresh replay", () => {
    const ops = lineSheet();
    const t = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, name: "Slab" }, meta(ops, "a slab")));
    must(ops.amend(t.feature, { thickness: 3 }, meta(ops, "thicker")));
    expectClose(measures(ops, "Slab").volume_mm3, 150, 1e-9);
    must(ops.undo(meta(ops, "back to 2")));
    expectClose(measures(ops, "Slab").volume_mm3, 100, 1e-9);
    must(ops.redo(meta(ops, "3 again")));
    // The surface's distance amended: the thicken rebuilds on the taller surface.
    const sheet = ops.getState().steps.find((s) => s.command === "surface.extrude")!.stepId;
    must(ops.amend(sheet, { distance: 8 }, meta(ops, "taller")));
    expectClose(measures(ops, "Slab").volume_mm3, 240, 1e-9);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    for (const name of ["Sheet", "Slab"]) expect(measures(fresh, name)).toEqual(measures(ops, name));
    expect(fresh.getState().steps.map((s) => s.topology?.faces.map((f) => f.role))).toEqual(ops.getState().steps.map((s) => s.topology?.faces.map((f) => f.role)));
  });

  // Value: protects=a thicken whose surface did not build is skipped naming the producer step, one whose surface left
  // the path fails naming the body, and both build again when the surface comes back; fails_when=replay thickens a
  // stale body, drops the producer lookup (surface.thicken in producersOf), or reports the wrong reason; why_new=every
  // other thicken test has a surface that builds; seam=none; no_claim=a surface made by a later step under the same name.
  it("skips a thicken whose surface did not build, and fails one whose surface is gone", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "S" }, meta(ops, "a sketch")));
    const rect = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "a square")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const sheet = must(ops.surface.extrude({ distance: 5, name: "Sheet" }, meta(ops, "the square's walls")));
    const thick = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 1, name: "Slab" }, meta(ops, "a frame")));
    const step = (id: string) => ops.getState().steps.find((s) => s.stepId === id)!;
    // The square retracted: the sketch has no profile, the surface fails, and the thicken is skipped.
    const r = must(ops.retract(rect.feature, meta(ops, "drop the square")));
    expect([...r.removed_bodies].sort()).toEqual(["Sheet", "Slab"]);
    expect(step(sheet.feature).status).toBe("failed");
    expect([step(thick.feature).status, step(thick.feature).error]).toEqual(["skipped", `producer step ${sheet.feature} did not build body Sheet`]);
    must(ops.undo(meta(ops, "the square back")));
    expect(step(thick.feature).status).toBe("ok");
    expectClose(measures(ops, "Slab").volume_mm3, (12 * 12 - 10 * 10) * 5, 1e-9);
    // The surface step retracted: the step the thicken reads is off the path, so the thicken fails.
    must(ops.retract(sheet.feature, meta(ops, "drop the walls")));
    expect([step(thick.feature).status, step(thick.feature).error]).toEqual(["failed", `the surface body it thickens (made by step ${sheet.feature}) is not on the path`]);
    expect(ops.getState().bodies).toEqual([]);
    must(ops.undo(meta(ops, "the walls back")));
    expect(ops.getState().bodies.map((b) => b.name).sort()).toEqual(["Sheet", "Slab"]);
  });

  // Value: protects=a thicken reads the body of the step that made its surface when it landed, not a name: renaming the
  // surface keeps the thicken, a later body given the old name is not thickened instead, retracting the surface fails
  // the thicken although a body of the old name exists, the recorded name sent back keeps the recorded body, and an
  // amend can name only a body made before the thicken;
  // fails_when=replay looks the surface up by name again (owner, 2026-12-10: a reference by name never breaks on a
  // rename); why_new=the S1/S2 review left it open as upstream's behaviour; seam=the log's decided record.
  it("keeps its surface across a rename, and never thickens another body that takes the name", () => {
    const ops = lineSheet();
    const sheet = ops.getState().steps.at(-1)!.stepId;
    const thick = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, name: "Slab" }, meta(ops, "a slab")));
    const step = (id: string) => ops.getState().steps.find((s) => s.stepId === id)!;
    must(ops.amend(sheet, { name: "Wall" }, meta(ops, "rename the surface")));
    expect(step(thick.feature).status).toBe("ok");
    expectClose(measures(ops, "Slab").volume_mm3, 100, 1e-9);
    // A taller surface takes the old name after the thicken: the slab stays on the renamed one (10 × 5 × 2, not × 8).
    const taller = must(ops.surface.extrude({ sketch: ops.getState().steps[0]!.stepId, curves: ["l1"], distance: 8, name: "Sheet" }, meta(ops, "a taller wall")));
    expect(step(thick.feature).status).toBe("ok");
    expectClose(measures(ops, "Slab").volume_mm3, 100, 1e-9);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expectClose(measures(fresh, "Slab").volume_mm3, 100, 1e-9);
    // The name sent back as the thicken recorded it keeps the body it recorded (an amend's unchanged keys change nothing);
    // a new name may name only a body made before the thicken.
    must(ops.amend(thick.feature, { bodies: ["Sheet"], thickness: 2 }, meta(ops, "sent back as recorded")));
    expectClose(measures(ops, "Slab").volume_mm3, 100, 1e-9);
    must(ops.amend(taller.feature, { name: "Tall" }, meta(ops, "rename the taller wall")));
    expect(refused(ops.amend(thick.feature, { bodies: ["Tall"] }, meta(ops, "the taller wall")), "BadParams").what).toMatch(/made before the thicken/);
    // The renamed surface retracted: the thicken fails, and the body now called Sheet is not thickened.
    must(ops.retract(sheet, meta(ops, "drop the first wall")));
    expect([step(thick.feature).status, step(thick.feature).error]).toEqual(["failed", `the surface body it thickens (made by step ${sheet}) is not on the path`]);
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Tall"]);
    expect(step(taller.feature).status).toBe("ok");
  });

  // Value: protects=an amend naming another surface made before the thicken rebinds it: the thicken records the new
  // surface's step and keeps it across that surface's rename and a fresh replay; fails_when=amendDecision keeps the step
  // the thicken first recorded, so it goes on thickening the old surface whatever its bodies say; why_new=the rename
  // test only sends the recorded name back or names a later body; seam=the log's decided record.
  it("thickens the other surface an amend names, across its rename and a fresh replay", () => {
    const ops = lineSheet();
    must(ops.surface.extrude({ sketch: ops.getState().steps[0]!.stepId, curves: ["l1"], distance: 8, name: "Tall" }, meta(ops, "a taller wall")));
    const tall = ops.getState().steps.at(-1)!.stepId;
    const thick = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 1, name: "Slab" }, meta(ops, "a slab")));
    expectClose(measures(ops, "Slab").volume_mm3, 50, 1e-9);
    must(ops.amend(thick.feature, { bodies: ["Tall"] }, meta(ops, "thicken the taller wall")));
    expectClose(measures(ops, "Slab").volume_mm3, 80, 1e-9);
    must(ops.amend(tall, { name: "Taller" }, meta(ops, "rename the taller wall")));
    expect(ops.getState().steps.find((s) => s.stepId === thick.feature)!.status).toBe("ok");
    expectClose(measures(ops, "Slab").volume_mm3, 80, 1e-9);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expectClose(measures(fresh, "Slab").volume_mm3, 80, 1e-9);
  });

  // Value: protects=a log whose thicken records no step (written by hand, or by a build before the record) still reads
  // its surface by name, as it stands at the thicken; fails_when=an entry without the record fails or reads nothing;
  // why_new=the record is new; seam=the log's decided record.
  it("reads the surface by name for an entry that records no step", () => {
    const ops = lineSheet();
    must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, name: "Slab" }, meta(ops, "a slab")));
    const entries = ops.entries().map((e) => e.entry);
    const last = entries.at(-1)!;
    expect(last.kind === "op" && last.decided).toEqual({ bodies: [ops.getState().steps[ops.getState().steps.length - 2]!.stepId] });
    const { decided: _d, ...bare } = last as typeof last & { decided?: unknown };
    void _d;
    const fresh = replayLog(kernel, solver, [...entries.slice(0, -1), bare as typeof last]);
    expect(fresh.getState().steps.at(-1)!.status).toBe("ok");
    expectClose(measures(fresh, "Slab").volume_mm3, 100, 1e-9);
  });

  // Value: protects=an entry that records no step reads only a body made before it: with its surface retracted, a taller
  // surface made after it under the same name is not thickened, and the thicken fails naming the body; fails_when=the
  // name fallback counts makers anywhere in the log (producersOf), so the thicken waits for the later surface and
  // thickens it (160 mm³, not a failure); why_new=the read-only review of the final head (r3p1/outside-voice#1); seam=the
  // log's decided record, removed as a hand edit would.
  it("never reads a body made after an entry that records no step", () => {
    const ops = lineSheet();
    const sheet = ops.getState().steps.at(-1)!.stepId;
    const thick = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, name: "Slab" }, meta(ops, "a slab")));
    must(ops.retract(sheet, meta(ops, "drop the wall")));
    must(ops.surface.extrude({ sketch: ops.getState().steps[0]!.stepId, curves: ["l1"], distance: 8, name: "Sheet" }, meta(ops, "a taller wall")));
    const entries = ops.entries().map((e) => e.entry).map((e) => {
      if (!(e.kind === "op" && e.stepId === thick.feature)) return e;
      const { decided: _d, ...bare } = e as typeof e & { decided?: unknown };
      void _d;
      return bare as typeof e;
    });
    const fresh = replayLog(kernel, solver, entries);
    const step = fresh.getState().steps.find((s) => s.stepId === thick.feature)!;
    expect([step.status, step.error]).toEqual(["failed", "no body Sheet made before it on the path"]);
    expect(fresh.getState().bodies.map((b) => b.name)).toEqual(["Sheet"]);
  });

  // Value: protects=replay checks a thicken's operation and symmetric as the command does: a log edited to an operation
  // it does not know, or to a symmetric that is not a boolean, fails the step naming the param instead of building a new
  // body; fails_when=replay reads symmetric as `=== true` and ignores operation, so the edited entry lands as an ok new
  // body; why_new=the read-only review of the final head (r3p1/outside-voice#2); seam=the log's params, edited as a hand
  // edit would.
  it.each([
    [{ operation: "auto" }, /unknown operation "auto"/],
    [{ symmetric: "yes" }, /symmetric must be true or false/],
  ])("fails a logged thicken edited to %j", (edit, error) => {
    const ops = lineSheet();
    const thick = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, name: "Slab" }, meta(ops, "a slab")));
    const entries = ops.entries().map((e) => e.entry).map((e) => (e.kind === "op" && e.stepId === thick.feature ? { ...e, params: { ...(e as { params: object }).params, ...edit } } : e));
    const fresh = replayLog(kernel, solver, entries);
    const step = fresh.getState().steps.find((s) => s.stepId === thick.feature)!;
    expect(step.status).toBe("failed");
    expect(step.error).toMatch(error);
    expect(fresh.getState().bodies.map((b) => b.name)).toEqual(["Sheet"]);
  });

  // Value: protects=amends of both commands are checked as their first landing is (curves of the sketch, not construction;
  // a surface body to thicken; a body name no other body holds, never null), and an amended curve pick rebuilds the sheet;
  // fails_when=the amend path skips curvesError or surfaceBodyError, or the memo key misses the curves so the old sheet
  // stays; why_new=only distance and thickness amends were tested; seam=none; no_claim=amends that move to another sketch.
  it("checks amends of curves, bodies and names, and rebuilds on new curves", () => {
    const ops = sketched("XY", (o) => {
      must(o.sketch.line({ points: [[0, 0], [10, 0]] }, meta(o, "a line")));
      must(o.sketch.line({ points: [[10, 0], [10, 4]] }, meta(o, "a second line on its end")));
      must(o.sketch.line({ points: [[0, 5], [10, 5]], construction: true }, meta(o, "a guide")));
    });
    const sheet = must(ops.surface.extrude({ curves: ["l1"], distance: 5, name: "Sheet" }, meta(ops, "one wall")));
    const thick = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 1, name: "Slab" }, meta(ops, "a slab")));
    const revision = ops.getState().revision;
    expect(refused(ops.amend(sheet.feature, { curves: ["l3"] }, meta(ops, "onto the guide")), "BadParams").what).toMatch(/not construction geometry/);
    expect(refused(ops.amend(thick.feature, { bodies: ["Slab"] }, meta(ops, "thicken its own solid")), "BadParams").what).toMatch(/closed already/);
    refused(ops.amend(thick.feature, { name: null }, meta(ops, "no name")), "BadParams");
    expect(refused(ops.amend(thick.feature, { name: "Sheet" }, meta(ops, "the surface's name")), "BadParams").what).toMatch(/a name no other body uses/);
    expect(ops.getState().revision).toBe(revision);
    // The second line added: one chain of 14 mm, swept 5; the slab follows it.
    must(ops.amend(sheet.feature, { curves: ["l1", "l2"] }, meta(ops, "round the corner")));
    expectClose(measures(ops, "Sheet").area_mm2, 14 * 5, 1e-9);
    expect(ops.getState().steps.find((s) => s.stepId === thick.feature)!.status).toBe("ok");
    expect(measures(ops, "Slab").faces).toBe(10);
  });
});

describe("a surface body in the app's runtime", () => {
  // Value: protects=the viewport gets a surface body's mesh and its open edges to draw (decision 3 of the surfaces plan:
  // both sides lit by the two-sided body shader, open edges drawn as edges); fails_when=the display mesh of an open body
  // is refused or comes without its boundary; why_new=S1; seam=the runtime protocol as the worker drives it;
  // no_claim=how the shader lights the back face (src/ui/viewport/materials.ts).
  it("sends the surface's mesh with every edge, open ones included", () => {
    const rt = new CadRuntime(kernel, solver);
    const mutate = (call: OpCall, intent: string): Extract<Response, { kind: "mutated" }> => {
      const r = rt.handle({ kind: "mutate", mutation: { call, intent, expectedRevision: rt.ops.getState().revision } });
      if (r.kind !== "mutated" || !r.ok) throw new Error(`unexpected ${JSON.stringify(r).slice(0, 200)}`);
      return r;
    };
    mutate({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    mutate({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [10, 0]] } }, "a line");
    mutate({ op: "sketch.finish", params: {} }, "done");
    const s = mutate({ op: "execute", id: "surface.extrude", params: { curves: ["l1"], distance: 5 } }, "a wall").snapshot;
    const body = s.bodies[0]!;
    expect(body.faces).toHaveLength(1);
    expect(body.edges).toHaveLength(4);
    const mesh = s.meshes[body.meshId]!;
    expect(mesh.indices.length).toBeGreaterThan(0);
    expect(mesh.lines.length).toBeGreaterThan(0);
  });
});

describe("surface.thicken join, cut and intersect", () => {
  // The box is 40 × 30 × 20 at the origin (tests/support box). The sheet is the plane x = 10 from y = -10 to 40, 20 tall,
  // facing +x (the line runs along +y): thickened by 2 it is the slab x 10..12, 2 × 50 × 20 = 2000 mm³, of which
  // 2 × 30 × 20 = 1200 lies in the box.
  const BOX = 40 * 30 * 20;
  const SLAB = 2 * 50 * 20;
  const INSIDE = 2 * 30 * 20;

  /** The box, then the sheet across it, called Sheet. */
  function boxAndSheet(): { ops: DesignOps; box: string } {
    const ops = new DesignOps(kernel, solver);
    const made = box(ops);
    must(ops.sketch.create({ plane: "XY", name: "Blade" }, meta(ops, "the sheet's sketch")));
    must(ops.sketch.line({ points: [[10, -10], [10, 40]] }, meta(ops, "a line across the box")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.surface.extrude({ curves: ["l1"], distance: 20, name: "Sheet" }, meta(ops, "the sheet")));
    return { ops, box: made.extrude.feature! };
  }
  const volume = (ops: DesignOps, name: string) => measures(ops, name).volume_mm3!;
  const names = (ops: DesignOps) => ops.getState().bodies.map((b) => b.name).sort();

  // Value: protects=upstream's thicken applies its solid as an extrude's tool (apply_traced): a cut, a join and an
  // intersect with the box as target change the box by the slab's part in it, and the sheet stays a surface body;
  // fails_when=the thicken builds a new body whatever the operation, or consumes its surface, or the boolean misses the
  // slab's part outside the box; why_new=the booleans landed before S2 (decision 4 of the surfaces plan); seam=replay
  // boolScope and applyTool, as the extrude's.
  it.each([
    ["cut", BOX - INSIDE],
    ["join", BOX + SLAB - INSIDE],
    ["intersect", INSIDE],
  ] as const)("%s applies the thickened sheet to the box it targets", (operation, want) => {
    const { ops } = boxAndSheet();
    const r = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, operation, targets: ["Box"] }, meta(ops, operation)));
    expect(r.evaluation.status).toBe("ok");
    expectClose(volume(ops, "Box"), want, 1e-6);
    expect(names(ops)).toEqual(["Box", "Sheet"]);
    expect(measures(ops, "Sheet").closed).toBe(false);
  });

  // Value: protects=upstream's default scope leaves surface bodies alone (#12326, #17587): with no targets a join joins
  // the solids only, a cut cuts them, and an intersect keeps the box's part in the slab while its own sheet stays;
  // fails_when=the sheet is joined, cut or intersected (the kernel refuses an open operand, so the step fails); why_new=the
  // booleans' scope is every body before the step, which now holds surfaces; seam=replay boolScope.
  it.each([
    ["cut", BOX - INSIDE],
    ["join", BOX + SLAB - INSIDE],
    ["intersect", INSIDE],
  ] as const)("%s with no targets leaves the surface bodies alone", (operation, want) => {
    const { ops } = boxAndSheet();
    const r = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, operation }, meta(ops, operation)));
    expect(r.evaluation.status).toBe("ok");
    expectClose(volume(ops, "Box"), want, 1e-6);
    expect(names(ops)).toEqual(["Box", "Sheet"]);
  });

  // Value: protects=a join with nothing solid to join makes a new body, which the thicken names as a new one, and a
  // join with no targets is told apart from one with them; fails_when=the join tries to fuse the slab with its own sheet,
  // or lands with no name; why_new=upstream's apply_traced makes a new body when a join's scope is empty; seam=cadops
  // hasSolidBody, replay boolScope.
  it("joins into a new body when the design has no solid", () => {
    const ops = lineSheet();
    const r = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 1, operation: "join" }, meta(ops, "join, nothing to join")));
    expect(r.evaluation.status).toBe("ok");
    expect(r.created_bodies).toEqual(["Body1"]);
    expectClose(volume(ops, "Body1"), 50, 1e-9);
  });

  // Value: protects=a cut with no targets whose sheet is the only body has nothing to cut and says so; fails_when=the
  // look for a mesh near the tool reads a target the empty scope lacks, and the step fails; why_new=review fix;
  // seam=replay applyTool, meshNear.
  it("cuts nothing when its own sheet is the only body, and says so", () => {
    const ops = lineSheet();
    const r = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 1, operation: "cut" }, meta(ops, "cut, nothing to cut")));
    expect(r.evaluation.status).toBe("ok");
    expect(r.warnings).toEqual(["the cut removes no material; check that the thickened surface overlaps a body"]);
    expect(names(ops)).toEqual(["Sheet"]);
  });

  // Value: protects=upstream's refusals of a surface as a boolean's operand: a named surface target of a cut, an
  // intersect whose default scope holds another surface, a combine joining a surface and an extrude intersect beside a
  // surface fail naming the surface; an extrude cut with no targets leaves the surface alone; fails_when=the kernel's
  // open-operand error stands in for the message, or a default cut fails on the surface; why_new=booleans landed before
  // surfaces existed, so no scope knew them; seam=replay boolScope, applyTool, combine.
  it("refuses a surface body as a boolean's operand, naming it", () => {
    const { ops } = boxAndSheet();
    const named = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, operation: "cut", targets: ["Sheet"] }, meta(ops, "cut its own sheet")));
    expect(named.evaluation.status).toBe("failed");
    expect(named.evaluation.error!.what).toMatch(/Sheet is a surface body, and a cut needs a solid: Thicken it first/);
    must(ops.edit.undo(meta(ops, "undo")));
    must(ops.sketch.create({ plane: "XY", name: "Other" }, meta(ops, "another sheet's sketch")));
    must(ops.sketch.line({ points: [[30, -10], [30, 40]] }, meta(ops, "another line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.surface.extrude({ curves: ["l1"], distance: 20, name: "Other" }, meta(ops, "another sheet")));
    const intersect = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, operation: "intersect" }, meta(ops, "intersect beside a surface")));
    expect(intersect.evaluation.status).toBe("failed");
    expect(intersect.evaluation.error!.what).toMatch(/Other is a surface body, and an intersect needs a solid/);
    must(ops.edit.undo(meta(ops, "undo")));
    const cut = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, operation: "cut" }, meta(ops, "a cut leaves both sheets")));
    expect(cut.evaluation.status).toBe("ok");
    expectClose(volume(ops, "Box"), BOX - INSIDE, 1e-6);
    must(ops.edit.undo(meta(ops, "undo")));
    const join = must(ops.solid.combine({ target: "Box", tools: ["Other"] }, meta(ops, "join a sheet")));
    expect(join.evaluation.status).toBe("failed");
    expect(join.evaluation.error!.what).toMatch(/Other is a surface body, and a join needs solids: Thicken it first/);
    must(ops.edit.undo(meta(ops, "undo")));
    must(ops.sketch.create({ plane: "XY", name: "Pocket" }, meta(ops, "a pocket's sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [15, 5], p1: [25, 15] }, meta(ops, "inside the box")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const pocket = must(ops.solid.extrude({ distance: 5, operation: "cut" }, meta(ops, "a pocket beside the sheets")));
    expect(pocket.evaluation.status).toBe("ok");
    expectClose(volume(ops, "Box"), BOX - 10 * 10 * 5, 1e-6);
    must(ops.edit.undo(meta(ops, "undo")));
    const keep = must(ops.solid.extrude({ distance: 5, operation: "intersect" }, meta(ops, "an intersect beside the sheets")));
    expect(keep.evaluation.status).toBe("failed");
    expect(keep.evaluation.error!.what).toMatch(/Sheet is a surface body, and an intersect needs a solid/);
  });

  // Value: protects=upstream's emboss and engrave apply their tools through apply_traced, whose default scope leaves
  // surface bodies alone (#12326, #17587): a square raised or sunk on the box's top and a V groove across it, each over
  // the sheet's top edge, change the box alone; fails_when=the emboss joins the sheet (the kernel refuses an open
  // operand) or the deboss and the engrave refuse the sheet they touch; why_new=emboss and engrave landed beside surface
  // bodies (plan scans P8, P9); seam=replay solidScope in emboss and engrave.
  it("leaves the sheet alone under an emboss, a deboss and an engrave with no targets", () => {
    const { ops } = boxAndSheet();
    const top = { origin: [0, 0, 20], x_dir: [1, 0, 0], y_dir: [0, 1, 0] };
    const logo = must(ops.sketch.create({ plane: top, name: "Logo" } as never, meta(ops, "a logo over the sheet's edge")));
    must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [15, 15] }, meta(ops, "a square across x = 10")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const raised = must(ops.execute("solid.emboss", { sketch: logo.feature, depth: 2 }, meta(ops, "emboss")));
    expect(raised.evaluation.status).toBe("ok");
    expectClose(volume(ops, "Box"), BOX + 200, 1e-6);
    must(ops.edit.undo(meta(ops, "undo")));
    const sunk = must(ops.execute("solid.emboss", { sketch: logo.feature, depth: 3, mode: "deboss" }, meta(ops, "deboss")));
    expect(sunk.evaluation.status).toBe("ok");
    expectClose(volume(ops, "Box"), BOX - 300, 1e-6);
    must(ops.edit.undo(meta(ops, "undo")));
    const path = must(ops.sketch.create({ plane: top, name: "Path" } as never, meta(ops, "a groove across the sheet's edge")));
    must(ops.sketch.line({ points: [[2, 10], [18, 10]] }, meta(ops, "a line across x = 10")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const groove = must(ops.execute("solid.engrave", { sketch: path.feature, tool: { shape: "v", angle: 90, depth: 2 } }, meta(ops, "engrave")));
    expect(groove.evaluation.status).toBe("ok");
    // A V 2 deep at 90° is 4 wide: a 4 mm² section along 16 mm, and a cone split over the two ends.
    expectClose(BOX - volume(ops, "Box"), 4 * 16 + (Math.PI * 4 * 2) / 3, 1e-6);
    expect(names(ops)).toEqual(["Box", "Sheet"]);
    expect(measures(ops, "Sheet").closed).toBe(false);
  });

  // Value: protects=the emboss's paths that skip the default scope: an emboss on a sheet's face (refused when called, as
  // every reference to a surface role is; a log edited by hand fails naming the surface) and a deboss with only a cylinder
  // sheet before it (which the wrap onto a wall would take) fail instead of building an open body; fails_when=a surface
  // reaches the face or wrap boolean; why_new=code review of the rebase onto plan scans; seam=replay emboss.
  it("refuses an emboss on a sheet's face and a deboss with only a tube before it", () => {
    const { ops, box: made } = boxAndSheet();
    const sheet = ops.getState().steps.find((s) => s.command === "surface.extrude")!.stepId;
    const logo = must(ops.sketch.create({ plane: { origin: [0, 0, 20], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Logo" } as never, meta(ops, "a logo on the box")));
    must(ops.sketch.rectangleTwoPoint({ p0: [20, 5], p1: [30, 15] }, meta(ops, "beside the sheet")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    refused(ops.execute("solid.emboss", { sketch: logo.feature, depth: 1, face: { step: sheet, role: "side:l1" } }, meta(ops, "emboss the sheet")), "BadParams");
    const r = must(ops.execute("solid.emboss", { sketch: logo.feature, depth: 1, face: { step: made, role: "top" } }, meta(ops, "emboss the box")));
    expect(r.evaluation.status).toBe("ok");
    const edited = ops.entries().map((e) => e.entry).map((e) => (e.kind === "op" && e.stepId === r.feature ? { ...e, params: { ...e.params, face: { step: sheet, role: "side:l1" } } } : e));
    const fresh = replayLog(kernel, solver, edited);
    expect(fresh.getState().steps.find((s) => s.stepId === r.feature)!.error).toMatch(/Sheet is a surface body, and a join needs solids: Thicken it first/);

    const tube = new DesignOps(kernel, solver);
    must(tube.sketch.create({ plane: "XY", name: "Ring" }, meta(tube, "a ring")));
    must(tube.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(tube, "a circle")));
    must(tube.sketch.finish({}, meta(tube, "done")));
    must(tube.surface.extrude({ distance: 20, name: "Tube" }, meta(tube, "a tube")));
    // A plane tangent to the tube at y = -10, facing -y (x along +x, y along +z).
    const mark = must(tube.sketch.create({ plane: { origin: [0, -10, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] }, name: "Mark" } as never, meta(tube, "a mark on the tube")));
    must(tube.sketch.rectangleTwoPoint({ p0: [-3, 5], p1: [3, 15] }, meta(tube, "a label")));
    must(tube.sketch.finish({}, meta(tube, "done")));
    // A deboss that fails as it lands is refused, naming the surface.
    expect(refused(tube.execute("solid.emboss", { sketch: mark.feature, depth: 1, mode: "deboss" }, meta(tube, "deboss the tube")), "BadParams").what).toMatch(/Tube is a surface body, and a cut needs a solid: Thicken it first/);
    expect(measures(tube, "Tube").closed).toBe(false);
  });

  // Value: protects=an intersect (an extrude's, a thicken's) or a raised emboss with no targets and only surface bodies
  // before it is refused when it is called, as a cut with no body is, rather than logged and failing in replay;
  // fails_when=the guard counts surface bodies as bodies to intersect or raise onto; why_new=code review of the rebase;
  // seam=cadops solid.extrude, solid.emboss, surface.thicken.
  it("refuses an intersect or a raised emboss when the design has only surface bodies", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Blade" }, meta(ops, "the sheet's sketch")));
    must(ops.sketch.line({ points: [[10, -10], [10, 40]] }, meta(ops, "a line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.surface.extrude({ curves: ["l1"], distance: 20, name: "Sheet" }, meta(ops, "the sheet")));
    const plate = must(ops.sketch.create({ plane: "XY", name: "Plate" }, meta(ops, "a plate's sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 20] }, meta(ops, "a square")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    refused(ops.solid.extrude({ sketch: plate.feature, distance: 5, operation: "intersect" }, meta(ops, "intersect")), "Disabled");
    refused(ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, operation: "intersect" }, meta(ops, "intersect")), "Disabled");
    refused(ops.execute("solid.emboss", { sketch: plate.feature, depth: 1 }, meta(ops, "emboss")), "Disabled");
  });

  // Value: protects=foldedSteps names a thicken's surface by its binding, so Edit Thicken and the timeline show the
  // renamed body; fails_when=the params' old name is shown after a rename; why_new=code review of the rebase;
  // seam=cadops foldedSteps bodyNames.
  it("names a thicken's surface as it is called now", () => {
    const { ops } = boxAndSheet();
    const r = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, name: "Slab" }, meta(ops, "a slab")));
    const sheet = ops.getState().steps.find((s) => s.command === "surface.extrude")!.stepId;
    must(ops.amend(sheet, { name: "Bent" }, meta(ops, "rename the sheet")));
    const step = ops.foldedSteps().find((s) => s.stepId === r.feature)!;
    expect(step.params["bodies"]).toEqual(["Sheet"]);
    expect(step.bodyNames).toEqual({ bodies: ["Bent"] });
  });

  // Value: protects=the owner's rule that references survive renames, for a thicken's targets: the cut records the box's
  // maker, so renaming the box keeps the cut, an amend of the thickness rebuilds it, and a fresh replay of the log builds
  // the same; fails_when=the thicken binds its targets by name, or its memo key misses the thickness under a boolean;
  // why_new=thicken's targets; seam=cadops thickenDecision, replay extrudeScope.
  it("keeps its targets through a rename, an amend and a fresh replay", () => {
    const { ops, box: made } = boxAndSheet();
    const r = must(ops.surface.thicken({ bodies: ["Sheet"], thickness: 2, operation: "cut", targets: ["Box"] }, meta(ops, "a slot")));
    const step = ops.entries().map((e) => e.entry).find((e) => e.kind === "op" && e.stepId === r.feature) as { decided?: Record<string, unknown> };
    expect(step.decided).toMatchObject({ targets: [made] });
    must(ops.amend(made, { name: "Block" }, meta(ops, "rename the box")));
    expect(ops.getState().steps.find((s) => s.stepId === r.feature)!.status).toBe("ok");
    expectClose(volume(ops, "Block"), BOX - INSIDE, 1e-6);
    must(ops.amend(r.feature!, { thickness: 4 }, meta(ops, "a wider slot")));
    expectClose(volume(ops, "Block"), BOX - 2 * INSIDE, 1e-6);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.every((s) => s.status === "ok")).toBe(true);
    expectClose(must(fresh.inspect.measure({ body: "Block" })).bodies[0]!.measures.volume_mm3!, BOX - 2 * INSIDE, 1e-6);
  });

  // Value: protects=upstream warn_empty_cut for a thicken (fa54c63e77, #30117): a cut whose slab misses every body lands
  // and says so in the thicken's words; fails_when=the warning is the extrude's (profile, direction, distance) or none;
  // why_new=ported with the thicken's cut; seam=replay applyTool.
  it("warns when its cut removes no material", () => {
    const { ops } = boxAndSheet();
    must(ops.sketch.create({ plane: "XY", name: "Far" }, meta(ops, "a far sheet's sketch")));
    must(ops.sketch.line({ points: [[100, 0], [100, 10]] }, meta(ops, "far from the box")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.surface.extrude({ curves: ["l1"], distance: 5, name: "Far" }, meta(ops, "a far sheet")));
    const r = must(ops.surface.thicken({ bodies: ["Far"], thickness: 1, operation: "cut", targets: ["Box"] }, meta(ops, "cut nothing")));
    expect(r.evaluation.status).toBe("ok");
    expect(r.warnings).toContain("the cut removes no material; check that the thickened surface overlaps a body");
    expectClose(volume(ops, "Box"), BOX, 1e-9);
  });
});

describe("surface bodies beside the rest of replay and the kernel", () => {
  // Value: protects=a surface extrude a log written by hand leaves nameless takes a name no later step holds, as an
  // extrude does (freshName); fails_when=it takes Body1 and the later extrude named Body1 fails on a taken name;
  // why_new=code review of the rebase; seam=replay surface.extrude.
  it("names a nameless surface extrude in a log by freshName", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Blade" }, meta(ops, "the sheet's sketch")));
    must(ops.sketch.line({ points: [[50, 0], [50, 10]] }, meta(ops, "a line")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.surface.extrude({ curves: ["l1"], distance: 5, name: "Sheet" }, meta(ops, "the sheet")));
    box(ops, { name: "Body1" });
    const entries = ops.entries().map((e) => e.entry).map((e) => {
      if (e.kind !== "op" || e.command !== "surface.extrude") return e;
      const { name: _name, ...params } = e.params as Record<string, unknown>;
      return { ...e, params };
    });
    const fresh = replayLog(kernel, solver, entries);
    expect(fresh.getState().steps.every((s) => s.status === "ok")).toBe(true);
    expect(fresh.getState().bodies.map((b) => b.name).sort()).toEqual(["Body1", "Body2"]);
  });

  // Value: protects=the wrap's and the sweep's tiny-piece checks read an arc's chord, as before surfaces: a nearly closed
  // arc (ends 1e-7 apart) is refused by name rather than handed to OCCT's three-point arc; only extrudeSheet measures
  // along the arc, and splits such an arc; fails_when=the shared length helper measures along the arc; why_new=code
  // review of the rebase (engrave sweeps with it); seam=the kernel's sweep.
  it("refuses a nearly closed arc as a sweep's path", () => {
    const frame = { origin: [0, 0, 0] as [number, number, number], xDir: [1, 0, 0] as [number, number, number], yDir: [0, 1, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
    const square = { segments: [
      { kind: "line" as const, from: [-1, -2] as [number, number], to: [1, -2] as [number, number], curveId: "floor" },
      { kind: "line" as const, from: [1, -2] as [number, number], to: [1, 0] as [number, number], curveId: "right" },
      { kind: "line" as const, from: [1, 0] as [number, number], to: [-1, 0] as [number, number], curveId: "top" },
      { kind: "line" as const, from: [-1, 0] as [number, number], to: [-1, -2] as [number, number], curveId: "left" },
    ] };
    const loop = { kind: "arc" as const, from: [10, 0] as [number, number], to: [10, 1e-7] as [number, number], center: [0, 0] as [number, number], mid: [-10, 0] as [number, number], ccw: true, curveId: "a1" };
    expect(() => kernel.take({ op: "sweep", section: square, path: { frame, segments: [loop] }, binormal: [0, 0, 1] })).toThrow(/piece a1 is shorter than/);
  });
});

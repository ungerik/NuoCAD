// The surface tools for imported shells (docs/plans/2026-12-07-surfaces.md, slice T1): surface.stitch, unstitch,
// reverse_normal, offset and patch, ported from solidcraft at b01cd951 (crates/engine/src/cmd/surface.rs,
// crates/doc/src/eval_surface.rs). An open shell is a 10 mm square tube swept from a sketch, standing in for an imported
// one until the STEP import lands; the values are analytic (a 10 mm cube is 1000 mm³ and 600 mm²).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { replayLog } from "../src/ops/player.js";
import type { EntityRef } from "../src/log/document.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

/** A 10 mm square on XY swept 10 mm up into four walls: an open shell, its top and bottom open. */
function tube(): { ops: PilotCadOps; tube: string } {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY", name: "S" }, meta(ops, "the square's sketch")));
  must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "a square")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  const made = must(ops.surface.extrude({ distance: 10, name: "Tube" }, meta(ops, "four walls")));
  return { ops, tube: made.feature };
}

/** The edges of step `step` whose roles hold `part`, as references. */
function edgesOf(ops: PilotCadOps, step: string, part: string): EntityRef[] {
  return ops.getState().steps.find((s) => s.stepId === step)!.topology!.edges.filter((e) => e.role.split("|").some((r) => r.endsWith(part))).map((e) => ({ step, role: e.role }));
}

/** The tube with a lid patched on its bottom loop and a cap on its top loop, both stitched in: a closed 10 mm cube. */
function closedBox(): { ops: PilotCadOps; tube: string; stitched: string } {
  const { ops, tube: t } = tube();
  must(ops.surface.patch({ edges: edgesOf(ops, t, "bottom"), name: "Lid" }, meta(ops, "the bottom")));
  const first = must(ops.surface.stitch({ bodies: ["Tube", "Lid"], allow_open: true }, meta(ops, "lid on")));
  must(ops.surface.patch({ edges: edgesOf(ops, first.feature, ":top"), name: "Cap" }, meta(ops, "the top")));
  const closed = must(ops.surface.stitch({ bodies: ["Tube", "Cap"] }, meta(ops, "cap on")));
  return { ops, tube: t, stitched: closed.feature };
}

const measures = (ops: PilotCadOps, name: string) => must(ops.inspect.measure({ body: name })).bodies[0]!.measures;
const step = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!;

describe("surface.patch and surface.stitch", () => {
  // Value: protects=an open shell is closed by patching each opening on its edges and stitching the patches in (upstream
  // patch_edges, stitch); fails_when=the planar loop is not the exact plane, the stitch keeps the patch as its own body,
  // the open result says nothing, or the closed one stays a surface; why_new=T1 of the surfaces plan; seam=the edges'
  // roles carried through the stitch (`<maker>:side:l1|<maker>:top`); no_claim=imported shells (the STEP branch).
  it("closes an open shell into a solid: a patch on each opening's edges, stitched in", () => {
    const { ops, tube: t } = tube();
    const lid = must(ops.surface.patch({ edges: edgesOf(ops, t, "bottom"), name: "Lid" }, meta(ops, "the bottom")));
    expect(lid.faces!.map((f) => f.role)).toEqual(["patch"]);
    expect(lid.edges!.map((e) => e.role)).toEqual(["patch|side:l1", "patch|side:l2", "patch|side:l3", "patch|side:l4"]);
    // A planar g0 loop is the exact plane: the square's 100 mm².
    expectClose(measures(ops, "Lid").area_mm2, 100, 1e-9);
    const first = must(ops.surface.stitch({ bodies: ["Tube", "Lid"] }, meta(ops, "lid on")));
    expect(first.name).toBe("Tube");
    expect(first.removed_bodies).toEqual(["Lid"]);
    // Upstream's warning for a result left open: the four top edges.
    expect(first.warnings).toContain("Stitch result `Tube` remains open (boundary edges: 4).");
    expect(first.faces!.map((f) => f.role)).toContain(`${lid.feature}:patch`);
    const top = edgesOf(ops, first.feature, ":top");
    expect(top.map((e) => e.role)).toEqual([1, 2, 3, 4].map((k) => `${t}:side:l${k}|${t}:top`));
    must(ops.surface.patch({ edges: top, name: "Cap" }, meta(ops, "the top")));
    const closed = must(ops.surface.stitch({ bodies: ["Tube", "Cap"] }, meta(ops, "cap on")));
    expect(closed.warnings).toEqual([]);
    const m = measures(ops, "Tube");
    expect(m.closed).toBe(true);
    expectClose(m.volume_mm3!, 1000, 1e-6);
    expectClose(m.area_mm2, 600, 1e-6);
    expect(ops.displayBodies().map((b) => b.name)).toEqual(["Tube"]);
  });

  // Value: protects=allow_open says an open result is meant, and a name makes the stitch a body of its own with every
  // body it sewed gone; fails_when=the warning shows anyway, or the first body keeps its name beside the new one;
  // why_new=upstream's allow_open and body_name; seam=Outcome changes.
  it("keeps quiet about a sheet left open on purpose, and names a body of its own", () => {
    const { ops, tube: t } = tube();
    must(ops.surface.patch({ edges: edgesOf(ops, t, "bottom"), name: "Lid" }, meta(ops, "the bottom")));
    const cup = must(ops.surface.stitch({ bodies: ["Tube", "Lid"], allow_open: true, name: "Cup" }, meta(ops, "a cup")));
    expect(cup.warnings).toEqual([]);
    expect(cup.created_bodies).toEqual(["Cup"]);
    expect([...cup.removed_bodies].sort()).toEqual(["Lid", "Tube"]);
    expectClose(measures(ops, "Cup").area_mm2, 500, 1e-6);
  });

  // Value: protects=a fitted patch meets the faces beside the loop as continuity asks, passes through its points, and a
  // crown makes the middle fuller (upstream fill.rs: crown × size × 16 s(1−s) t(1−t)); fails_when=g1 builds the plane,
  // the points are dropped, or the crown leaves the patch flat; why_new=T1; seam=BRepOffsetAPI_MakeFilling.
  it("fits a smooth patch through points, to the walls' tangents, crowned", () => {
    const { ops, tube: t } = tube();
    const bottom = edgesOf(ops, t, "bottom");
    must(ops.surface.patch({ edges: bottom, continuity: "g1", name: "G1" }, meta(ops, "tangent to the walls")));
    // Tangent to four vertical walls: no longer the plane, a little more than 100 mm².
    expect(measures(ops, "G1").area_mm2).toBeGreaterThan(100.01);
    must(ops.surface.patch({ edges: bottom, points: [[5, 5, -2]], name: "Dent" }, meta(ops, "through a point below")));
    const dent = measures(ops, "Dent");
    expectClose(dent.bbox.min[2], -2, 1e-3);
    expect(dent.area_mm2).toBeGreaterThan(105);
    // A crown on a planar g0 loop is still the exact plane.
    must(ops.surface.patch({ edges: bottom, crown: 0.5, name: "Flat" }, meta(ops, "crowned but planar")));
    expectClose(measures(ops, "Flat").area_mm2, 100, 1e-9);
    // Crowned and tangent: the middle rises by crown × the loop's size (its box diagonal, √200) along the loop's normal
    // turned to +z (upstream loop_frame), so into the tube from its bottom.
    must(ops.surface.patch({ edges: bottom, continuity: { all: "g1" }, crown: 0.3, name: "Dome" }, meta(ops, "a dome")));
    const dome = measures(ops, "Dome");
    expectClose(dome.bbox.max[2], 0.3 * Math.sqrt(200), 0.5);
    expect(dome.bbox.min[2]).toBeGreaterThan(-1e-3);
  });

  // Value: protects=a patch of a sketch's regions is one flat face per region with its holes (upstream patch on a
  // sketch); fails_when=a hole is filled or the region faces away from the sketch's normal; why_new=T1; seam=selectProfiles.
  it("patches a sketch's regions flat, holes kept", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "S" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "a square")));
    must(ops.sketch.circleCenter({ center: [5, 5], radius: 3 }, meta(ops, "a hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const ring = must(ops.surface.patch({ profiles: [0], name: "Ring" }, meta(ops, "the ring")));
    expect(ring.faces!.map((f) => f.role)).toEqual(["patch"]);
    expectClose(measures(ops, "Ring").area_mm2, 100 - Math.PI * 9, 1e-6);
    expectClose(step(ops, ring.feature).topology!.faces[0]!.normal, [0, 0, 1], 1e-9);
  });
});

/** A 40 mm high prism over the outline `draw` draws on XY, its top cut by a cylinder of radius 60 lying along Y with its
 *  axis at z = 70: the step of the cut and its rim's edges. The rim's height is 70 - √(3600 - x²). */
function cup(draw: (ops: PilotCadOps) => unknown): { ops: PilotCadOps; rim: EntityRef[] } {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY", name: "S" }, meta(ops, "the outline's sketch")));
  draw(ops);
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 40, name: "Cup" }, meta(ops, "a prism")));
  const cut = must(ops.solid.cylinder({ radius: 60, height: 200, base: [0, -100, 70], axis: "Y", operation: "cut", targets: ["Cup"] }, meta(ops, "a hollow top")));
  const rim = step(ops, cut.feature).topology!.edges.filter((e) => e.midpoint[2] > 9.9 && /\|.*side/.test(e.role) && !e.role.split("|").every((r) => r.includes("side:l")));
  return { ops, rim: rim.map((e) => ({ step: cut.feature, role: e.role })) };
}
const roundCup = () => cup((ops) => must(ops.sketch.circleCenter({ center: [0, 0], radius: 25 }, meta(ops, "a circle"))));
const squareCup = () => cup((ops) => must(ops.sketch.rectangleTwoPoint({ p0: [-20, -20], p1: [20, 20] }, meta(ops, "a square"))));

describe("surface.patch on a curved rim", () => {
  // The least-bending fill's middle lies at the rim's mean height, by its symmetry, and the crown's rise is highest there:
  // crown × the loop's size, 50√2. OCCT's filling, used before, left the rim by millimetres on its one edge.
  it("fills a rim of one edge between the edge, crowned by one smooth rise (upstream #32372, #37997)", () => {
    const { ops, rim } = roundCup();
    expect(rim).toHaveLength(1);
    must(ops.surface.patch({ edges: rim, name: "Cap" }, meta(ops, "the plain cap")));
    const cap = measures(ops, "Cap");
    const high = 70 - Math.sqrt(3600 - 625);
    expectClose([...cap.bbox.min, ...cap.bbox.max], [-25, -25, 10, 25, 25, high], 1e-3);
    expect(cap.edges).toBe(1);
    // More than the flat disc under it, less than the cylinder's piece over that disc (2009.161 mm²).
    expect(cap.area_mm2).toBeGreaterThan(625 * Math.PI);
    expect(cap.area_mm2).toBeLessThan(2009.161);
    const n = 720, mean = Array.from({ length: n }, (_, k) => 70 - Math.sqrt(3600 - (25 * Math.cos((2 * Math.PI * k) / n)) ** 2)).reduce((a, z) => a + z / n, 0);
    must(ops.surface.patch({ edges: rim, crown: 0.12, name: "Dome" }, meta(ops, "crowned")));
    expectClose(measures(ops, "Dome").bbox.max[2], mean + 0.12 * 50 * Math.SQRT2, 1e-3);
    must(ops.surface.patch({ edges: rim, crown: -0.12, name: "Dish" }, meta(ops, "hollowed")));
    expectClose(measures(ops, "Dish").bbox.min[2], mean - 0.12 * 50 * Math.SQRT2, 1e-3);
    // Each keeps the rim's own edge, so the dome closes the cup its hollow top is taken off. Over the disc the plain fill
    // is as high as the rim on average, and the dome H (1 - r²/R²)² a third of H more.
    const hollow = step(ops, rim[0]!.step).topology!.faces.find((f) => f.center[2] > 5 && f.center[2] < 19 && Math.abs(f.normal[2]) > 0.5)!;
    must(ops.surface.unstitch({ body: "Cup", faces: [{ step: rim[0]!.step, role: hollow.role }], name: "Top" }, meta(ops, "the top off")));
    must(ops.surface.stitch({ bodies: ["Cup", "Dome"] }, meta(ops, "the dome on")));
    expectClose(measures(ops, "Cup").volume_mm3, 625 * Math.PI * (mean + (0.12 * 50 * Math.SQRT2) / 3), 2e-4);
  });

  // Two arcs of radius 25 that meet in points at (0, ±20).
  it("fills a rim of two edges, plain and crowned, without leaving it", () => {
    const { ops, rim } = cup((ops) => {
      must(ops.sketch.arcThreePoint({ start: [0, -20], through: [10, 0], end: [0, 20] }, meta(ops, "one side")));
      must(ops.sketch.arcThreePoint({ start: [0, 20], through: [-10, 0], end: [0, -20] }, meta(ops, "the other")));
    });
    expect(rim).toHaveLength(2);
    must(ops.surface.patch({ edges: rim, name: "Leaf" }, meta(ops, "a leaf")));
    const leaf = measures(ops, "Leaf"), high = 70 - Math.sqrt(3500);
    expectClose([...leaf.bbox.min, ...leaf.bbox.max], [-10, -20, 10, 10, 20, high], 1e-3);
    // The outline is two segments of a circle of radius 25, each less a triangle: 2 (25² asin(20/25) - 20 · 15).
    const flat = 2 * (625 * Math.asin(0.8) - 300);
    expect(leaf.area_mm2).toBeGreaterThan(flat);
    expect(leaf.area_mm2).toBeLessThan(1.01 * flat);
    must(ops.surface.patch({ edges: rim, crown: 0.1, name: "Bud" }, meta(ops, "a crowned leaf")));
    const top = measures(ops, "Bud").bbox.max[2] - 0.1 * Math.hypot(20, 40);
    expect(top).toBeGreaterThan(10);
    expect(top).toBeLessThan(high);
  });

  it("passes a round rim's fill through its points", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "S" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 15 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const wall = must(ops.surface.extrude({ distance: 20, name: "Wall" }, meta(ops, "a round wall"))).feature;
    must(ops.surface.patch({ edges: edgesOf(ops, wall, "top"), points: [[0, 0, 26]], name: "Dome" }, meta(ops, "a dome through its top")));
    const m = measures(ops, "Dome");
    expect(m.edges).toBe(1);
    expectClose([...m.bbox.min, ...m.bbox.max], [-15, -15, 20, 15, 15, 26], 1e-3);
  });

  // Upstream round_holes_in_a_curved_sheet_are_filled_tangent_to_it: the sheet is a cylinder of radius
  // R = (50² + rise²) / (2 rise), so the piece cut out of it has the area ∬ R / √(R² - x²) over the hole.
  it("fills round holes in a curved sheet, tangent to it", () => {
    for (const [rise, centre, a, b] of [[3.555, -3.769, 16.581, 16.581], [2.421, 0, 8.757, 3.027], [3.745, 4.601, 31.448, 31.448], [1.725, 0, 25.519, 10.991]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      const radius = (2500 + rise * rise) / (2 * rise);
      must(ops.sketch.create({ plane: { origin: [0, 50, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] }, name: "P" }, meta(ops, "the sheet's sketch")));
      const arc = must(ops.sketch.arcThreePoint({ start: [-50, rise], through: [0, 0], end: [50, rise] }, meta(ops, "an arc"))).created!.curves![0]!;
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.surface.extrude({ curves: [arc], distance: 100, name: "Sheet" }, meta(ops, "the sheet")));
      const cutter = must(ops.sketch.create({ plane: "XY", name: "Cut" }, meta(ops, "the hole's sketch"))).feature;
      const hole = a === b
        ? must(ops.sketch.circleCenter({ center: [centre, 0], radius: a }, meta(ops, "a circle")))
        : must(ops.sketch.ellipse({ center: [centre, 0], major: [centre + a, 0], minor_radius: b, axes: false }, meta(ops, "an ellipse")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const height = (x: number) => radius - Math.sqrt(radius * radius - x * x);
      const cut = must(ops.surface.trim({ body: "Sheet", curves: { sketch: cutter, curves: [hole.created!.curves![0]!] }, keep: [49, 0, height(49)] }, meta(ops, "the hole")));
      const rim = step(ops, cut.feature).topology!.edges.filter((e) => Math.abs(e.midpoint[0]) < 49 && Math.abs(e.midpoint[1]) < 49);
      must(ops.surface.patch({ edges: rim.map((e) => ({ step: cut.feature, role: e.role })), continuity: "g1", name: "Fill" }, meta(ops, "the hole filled")));
      let area = 0;
      for (let i = 0; i < 2000; i++) {
        const t = Math.PI * ((i + 0.5) / 2000 - 0.5), x = centre + a * Math.sin(t);
        area += (2 * a * b * Math.cos(t) ** 2 * radius * Math.PI) / 2000 / Math.sqrt(radius * radius - x * x);
      }
      const m = measures(ops, "Fill");
      expectClose(m.area_mm2, area, 2e-4);
      expectClose([m.bbox.min[2], m.bbox.max[2]], [Math.abs(centre) > a ? height(Math.abs(centre) - a) : 0, height(Math.abs(centre) + a)], 1e-2);
    }
  });

  // A crown saved before was a bump over the loop's box, 16 s(1 - s) t(1 - t): such a step keeps it, and one that is
  // edited takes the smooth rise.
  it("keeps the crown of a patch saved before the smooth rise, until the patch is edited", () => {
    const { ops, rim } = squareCup();
    expect(rim).toHaveLength(4);
    const made = must(ops.surface.patch({ edges: rim, crown: 0.1, name: "Cover" }, meta(ops, "a crowned cover")));
    const now = measures(ops, "Cover");
    const n = 40 * Math.SQRT2;
    const old = reopened(ops, { edit: (text) => text.replace(/,?"decided":\{"loop_fill":true\}/, "") });
    const before = measures(old, "Cover");
    expect(Math.abs(before.area_mm2 - now.area_mm2)).toBeGreaterThan(1);
    expectClose(before.area_mm2, 1652.72478623, 1e-9);
    // The rise's top is crown × the loop's size over the plain fill's middle, which lies between the rim's heights.
    expect(now.bbox.max[2]).toBeGreaterThan(10 + 0.1 * n);
    expect(now.bbox.max[2]).toBeLessThan(70 - Math.sqrt(3200) + 0.1 * n);
    must(old.amend(made.feature, { crown: 0.1000001 }, meta(old, "the crown again")));
    expectClose(measures(old, "Cover").area_mm2, now.area_mm2, 1e-5);
    must(old.amend(made.feature, { name: "Top" }, meta(old, "another name")));
    expectClose(measures(old, "Top").area_mm2, now.area_mm2, 1e-5);
  });

  // Tangent to the cup's upright wall no height field is, and OCCT's filling rises to z = 38 between its points for a
  // crown of 7 mm.
  it("refuses a fill that runs wild, saying how far", () => {
    const { ops, rim } = roundCup();
    expect(refused(ops.surface.patch({ edges: rim, continuity: "g1", crown: 0.1 }, meta(ops, "crowned")), "BadParams").what).toMatch(/the fill runs [\d.]+ mm past where it should end: patch the opening in parts, or change the continuity or the crown/);
  });
});

describe("surface.stitch with stays_surface", () => {
  /** The tube, its two ends patched and all three stitched, the result kept a surface or not. */
  const cube = (stays_surface?: boolean) => {
    const { ops, tube: t } = tube();
    must(ops.surface.patch({ edges: edgesOf(ops, t, "bottom"), name: "Lid" }, meta(ops, "the bottom")));
    must(ops.surface.patch({ edges: edgesOf(ops, t, "top"), name: "Cap" }, meta(ops, "the top")));
    const stitched = must(ops.surface.stitch({ bodies: ["Tube", "Lid", "Cap"], ...(stays_surface === undefined ? {} : { stays_surface }) }, meta(ops, "closed")));
    return { ops, stitched };
  };
  const isSurface = (ops: PilotCadOps) => {
    const m = measures(ops, "Tube");
    expect([m.closed, m.volume_mm3, m.faces, m.edges]).toEqual([false, null, 6, 12]);
    expectClose(m.area_mm2, 600, 1e-6);
  };
  const isSolid = (ops: PilotCadOps) => {
    const m = measures(ops, "Tube");
    expect(m.closed).toBe(true);
    expectClose(m.volume_mm3!, 1000, 1e-6);
  };

  // Upstream stitch_keeps_a_closed_result_a_surface_body_when_asked (#35179), on a 10 mm cube.
  it("keeps a closed result a surface body when asked, through a replay, until it is made a solid", () => {
    const { ops, stitched } = cube(true);
    expect(stitched.warnings).toEqual([]);
    isSurface(ops);
    // Its faces are turned outward, as the solid's are.
    const top = step(ops, stitched.feature).topology!.faces.find((f) => f.center[2] > 9.99)!;
    expectClose(top.normal, [0, 0, 1], 1e-9);
    isSurface(reopened(ops));
    must(ops.amend(stitched.feature, { tolerance: 0.001 }, meta(ops, "an edit that leaves the option out")));
    isSurface(ops);
    // A later stitch of the closed surface body alone makes the solid, and so does the option taken back.
    must(ops.surface.stitch({ bodies: ["Tube"] }, meta(ops, "a solid of it")));
    isSolid(ops);
    must(ops.undo(meta(ops, "back")));
    must(ops.amend(stitched.feature, { stays_surface: false }, meta(ops, "a solid after all")));
    isSolid(ops);
    isSolid(cube().ops);
    const wrong = cube().ops;
    expect(refused(wrong.surface.stitch({ bodies: ["Tube"], stays_surface: "yes" as never }, meta(wrong, "no")), "BadParams").what).toMatch(/true or false/);
  });

  // Upstream a_stitch_kept_a_surface_is_trimmed_and_thickened_as_one (#35179): cut at z = 4 the bottom and four walls 4
  // high are left, 100 + 4 · 10 · 4 = 260; thickened half a millimetre each way it is the hollow box 11³ − 9³ = 602.
  it("trims and thickens the closed surface as a surface", () => {
    let { ops } = cube(true);
    must(ops.surface.trim({ body: "Tube", plane: { origin: [0, 0, 4], normal: [0, 0, 1] }, keep: [5, 5, 0] }, meta(ops, "the lower part")));
    expectClose(measures(ops, "Tube").area_mm2, 260, 1e-6);
    const solid = cube().ops;
    expect(refused(solid.surface.trim({ body: "Tube", plane: { origin: [0, 0, 4], normal: [0, 0, 1] }, keep: [5, 5, 0] }, meta(solid, "a solid")), "BadParams").what).toMatch(/closed already/);

    ({ ops } = cube(true));
    for (const [thickness, symmetric, volume] of [[1, true, 11 ** 3 - 9 ** 3], [1, false, 12 ** 3 - 1000], [-1, false, 1000 - 8 ** 3]] as const) {
      const thick = must(ops.surface.thicken({ bodies: ["Tube"], thickness, symmetric, name: "Wall" }, meta(ops, "a hollow box")));
      const m = measures(ops, "Wall");
      expect([m.closed, m.faces]).toEqual([true, 12]);
      expectClose(m.volume_mm3!, volume, 1e-4);
      const roles = step(ops, thick.feature).topology!.faces.map((f) => f.role);
      expect(roles.filter((r) => r.startsWith("opposite:"))).toHaveLength(6);
      expect(new Set(roles).size).toBe(12);
      must(ops.undo(meta(ops, "back")));
    }
  });
});

describe("surface.unstitch and surface.reverse_normal", () => {
  // Value: protects=the faces an unstitch names go to one new body, a sheet each, the rest keep the body's name, and a
  // stitch puts them back into the solid (owner decision 2026-12-20: one body per step); fails_when=the rest is renamed,
  // the taken face loses its role, or the stitch cannot close the box again; why_new=T1; seam=carriedTopology.
  it("takes faces out into a body of their own, and the stitch puts them back", () => {
    const { ops, tube: t } = closedBox();
    const un = must(ops.surface.unstitch({ body: "Tube", faces: [{ step: t, role: "side:l1" }], name: "Piece" }, meta(ops, "one wall out")));
    expect(un.created_bodies).toEqual(["Piece"]);
    expect(un.changed_bodies).toEqual(["Tube"]);
    expect(measures(ops, "Tube").closed).toBe(false);
    expect(measures(ops, "Tube").faces).toBe(5);
    expectClose(measures(ops, "Piece").area_mm2, 100, 1e-9);
    // The wall faces -y (the square's first side); reversed it faces +y, and the stitch turns it back to close the box.
    const piece = step(ops, un.feature).bodies!.find((b) => b.name === "Piece")!.topology.faces[0]!;
    expectClose(piece.normal, [0, -1, 0], 1e-9);
    const rev = must(ops.surface.reverseNormal({ body: "Piece" }, meta(ops, "turn it over")));
    expectClose(step(ops, rev.feature).topology!.faces[0]!.normal, [0, 1, 0], 1e-9);
    must(ops.surface.stitch({ bodies: ["Tube", "Piece"] }, meta(ops, "back in")));
    const m = measures(ops, "Tube");
    expect(m.closed).toBe(true);
    expectClose(m.volume_mm3!, 1000, 1e-6);
  });

  // Value: protects=an edge an unstitch opens is named on each side by its own face, so a pick of the rest's edge edits
  // the rest; fails_when=both bodies carry the source's name for the cut edge and the edit lands on the taken body (the
  // pass 3 review's blocker: Piece grew by 50 mm², Tube stayed); why_new=review fix; seam=unstitch's carried edges.
  it("names the edges it opens apart on each body, so an edit of the rest's edge changes the rest", () => {
    const { ops, tube: t } = tube();
    const un = must(ops.surface.unstitch({ body: "Tube", faces: [{ step: t, role: "side:l1" }], name: "Piece" }, meta(ops, "one wall out")));
    const parts = step(ops, un.feature).bodies!;
    const roles = (name: string) => parts.find((b) => b.name === name)!.topology.edges.map((e) => e.role);
    expect(roles("Tube").filter((r) => roles("Piece").includes(r))).toEqual([]);
    expect(roles("Tube")).toEqual(expect.arrayContaining(["open:side:l2", "open:side:l4"]));
    // The edges that were open in the tube keep their names, on the body that has them now.
    expect(roles("Piece")).toEqual(expect.arrayContaining(["bottom|side:l1", "side:l1|top"]));
    must(ops.surface.extend({ edges: [{ step: un.feature, role: "open:side:l2" }], distance: 5 }, meta(ops, "the rest's cut edge out")));
    expectClose(measures(ops, "Tube").area_mm2, 350, 1e-6);
    expectClose(measures(ops, "Piece").area_mm2, 100, 1e-9);
  });

  // Value: protects=an unstitch that names no faces takes every face, and a solid comes apart into surfaces; fails_when=
  // the source body stays beside its pieces, or the pieces are one shell; why_new=upstream's default (every face);
  // seam=Outcome changes (the source removed).
  it("takes a solid apart into sheets, one per face, in one body", () => {
    const { ops } = closedBox();
    const all = must(ops.surface.unstitch({ body: "Tube", name: "Sheets" }, meta(ops, "apart")));
    expect(all.removed_bodies).toEqual(["Tube"]);
    const m = measures(ops, "Sheets");
    expect(m.closed).toBe(false);
    expect(m.faces).toBe(6);
    expect(m.edges).toBe(24);
    expectClose(m.area_mm2, 600, 1e-6);
  });

  // Value: protects=upstream's refusals: a solid's faces face out, a one-face body has nothing to unstitch, and a face
  // of another body is not this body's; fails_when=any lands a step; why_new=T1; seam=landTried.
  it("refuses a solid's reverse, a one-face unstitch and another body's face", () => {
    const { ops, tube: t } = closedBox();
    expect(refused(ops.surface.reverseNormal({ body: "Tube" }, meta(ops, "a solid")), "BadParams").what).toMatch(/a solid's faces face out/);
    must(ops.surface.unstitch({ body: "Tube", faces: [{ step: t, role: "side:l1" }], name: "Piece" }, meta(ops, "one wall out")));
    expect(refused(ops.surface.unstitch({ body: "Piece" }, meta(ops, "one face")), "BadParams").what).toMatch(/one face: nothing to unstitch/);
    const other = refused(ops.surface.reverseNormal({ body: "Piece", faces: [{ step: t, role: "side:l2" }] }, meta(ops, "a face of Tube")), "BadParams");
    expect(other.what).toMatch(/a face of Piece/);
  });
});

describe("surface.offset", () => {
  // Value: protects=each face moves its exact distance along its normals into a new body that keeps the faces' roles, 0
  // copies, and a closed result stays a surface unless stays_surface is false (upstream offset); fails_when=the copy
  // moves, the faces lose their roles, or a closed offset turns solid unasked; why_new=T1; seam=offsetShell.
  it("offsets faces along their normals into a new surface body", () => {
    const { ops, tube: t } = tube();
    const one = must(ops.surface.offset({ faces: [{ step: t, role: "side:l2" }], distance: 2, name: "Off" }, meta(ops, "2 mm out")));
    expect(one.faces!.map((f) => f.role)).toEqual(["side:l2"]);
    const m = measures(ops, "Off");
    expectClose(m.area_mm2, 100, 1e-9);
    expectClose([...m.bbox.min, ...m.bbox.max], [12, 0, 0, 12, 10, 10], 1e-6);
    must(ops.surface.offset({ faces: [{ step: t, role: "side:l2" }], distance: 0, name: "Copy" }, meta(ops, "a copy")));
    expectClose([...measures(ops, "Copy").bbox.min, ...measures(ops, "Copy").bbox.max], [10, 0, 0, 10, 10, 10], 1e-9);
    // Two walls meeting at a corner: each 2 mm out, joined along their shared edge.
    must(ops.surface.offset({ faces: [{ step: t, role: "side:l2" }, { step: t, role: "side:l3" }], distance: 2, name: "Corner" }, meta(ops, "two walls")));
    expect(measures(ops, "Corner").faces).toBe(2);
    expect(refused(ops.surface.offset({ faces: [{ step: t, role: "side:l2" }, { step: t, role: "side:l2" }], distance: 1 }, meta(ops, "twice")), "BadParams").what).toMatch(/each face once/);
  });

  // Value: protects=stays_surface: a closed offset is a surface by default (Stitch makes it a solid) and a solid when
  // false; fails_when=the default makes a solid; why_new=upstream's stays_surface; seam=Measures.closed (a solid's).
  it("keeps a closed offset a surface unless stays_surface is false", () => {
    const { ops, stitched } = closedBox();
    const faces = step(ops, stitched).topology!.faces.map((f) => ({ step: stitched, role: f.role }));
    must(ops.surface.offset({ faces, distance: 1, name: "Shell" }, meta(ops, "a shell around")));
    expect(measures(ops, "Shell").closed).toBe(false);
    must(ops.surface.offset({ faces, distance: 1, stays_surface: false, name: "Grown" }, meta(ops, "a solid around")));
    const m = measures(ops, "Grown");
    expect(m.closed).toBe(true);
    expectClose(m.volume_mm3!, 12 * 12 * 12, 1e-3);
  });
});

describe("surface tools in the log", () => {
  // Value: protects=the tools name faces and edges by role, so an amend of the shell before them, a rename, an undo and
  // a fresh replay keep what they build; fails_when=a taller tube leaves the cap at 10 mm, a rename breaks the stitch, or
  // a fresh replay differs; why_new=T1 (references survive renames, 2026-12-10); seam=surfaceToolMakers, surfaceFaces.
  it("follows an amend of the shell, a rename, an undo and a fresh replay", () => {
    const { ops, tube: t } = closedBox();
    must(ops.amend(t, { distance: 12 }, meta(ops, "taller")));
    expectClose(measures(ops, "Tube").volume_mm3!, 1200, 1e-6);
    must(ops.amend(t, { name: "Walls" }, meta(ops, "rename the walls")));
    // The stitches name the tube by its maker: the box keeps the new name.
    expect(ops.displayBodies().map((b) => b.name)).toEqual(["Walls"]);
    expectClose(measures(ops, "Walls").volume_mm3!, 1200, 1e-6);
    must(ops.undo(meta(ops, "the old name back")));
    must(ops.undo(meta(ops, "10 mm back")));
    expectClose(measures(ops, "Tube").volume_mm3!, 1000, 1e-6);
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.map((s) => s.status)).toEqual(ops.getState().steps.map((s) => s.status));
    expectClose(must(fresh.inspect.measure({ body: "Tube" })).bodies[0]!.measures.volume_mm3!, 1000, 1e-6);
  });

  // Value: protects=a face whose step leaves the path is a conflict a rebind answers (as a fillet's edge); fails_when=
  // the offset fails instead, or the rebind is not checked as the call checks faces; why_new=T1; seam=resolve.
  it("raises a conflict for a face whose step is retracted, answered by a rebind", () => {
    const { ops, tube: t } = tube();
    const other = must(ops.surface.extrude({ distance: 5, name: "Low" }, meta(ops, "lower walls")));
    const off = must(ops.surface.offset({ faces: [{ step: t, role: "side:l2" }], distance: 2, name: "Off" }, meta(ops, "2 mm out")));
    must(ops.retract(t, meta(ops, "the tall tube goes")));
    const c = ops.getState().conflicts.find((x) => x.ownerStep === off.feature)!;
    expect(c).toBeDefined();
    expect(refused(ops.resolve(c.conflictKey, { rebind: { step: other.feature, role: "side:l9" } }, meta(ops, "no such face")), "UnresolvedReference")).toBeDefined();
    must(ops.resolve(c.conflictKey, { rebind: { step: other.feature, role: "side:l2" } }, meta(ops, "the low wall")));
    expectClose([...measures(ops, "Off").bbox.min, ...measures(ops, "Off").bbox.max], [12, 0, 0, 12, 10, 5], 1e-6);
  });

  // Value: protects=the params upstream refuses, and the roles NuoCAD cannot keep: fewer than two bodies, a repeated
  // body, an order a patch does not build (g3, and g2 against a face), crown with points and only g0, 3D sketch loops,
  // and a role that holds a position number; fails_when=any lands; why_new=T1; seam=surfaceToolParamsError, surfaceRefs.
  it("refuses what upstream refuses, before anything lands", () => {
    const { ops, tube: t } = tube();
    const bottom = edgesOf(ops, t, "bottom");
    const head = ops.entries().length;
    expect(refused(ops.surface.stitch({ bodies: ["Tube"] }, meta(ops, "one")), "BadParams").what).toMatch(/2 to/);
    expect(refused(ops.surface.stitch({ bodies: ["Tube", "Tube"] }, meta(ops, "twice")), "BadParams").what).toMatch(/listed more than once/);
    expect(refused(ops.surface.patch({ edges: bottom, continuity: "g3" }, meta(ops, "g3")), "BadParams").what).toMatch(/not supported yet: continuity g3/);
    // g2 against the walls: this OCCT build's filling holds their tangent plane, not their curvature (T5 found).
    expect(refused(ops.surface.patch({ edges: bottom, continuity: "g2" }, meta(ops, "g2")), "BadParams").what).toMatch(/not supported yet: g2 against a face/);
    expect(refused(ops.surface.patch({ edges: bottom, points: [[5, 5, -1]], crown: 1 }, meta(ops, "crown")), "BadParams").what).toMatch(/crown needs a g1 or higher edge/);
    expect(refused(ops.surface.patch({ edges: bottom, points: Array.from({ length: 65 }, () => [5, 5, -1] as [number, number, number]) }, meta(ops, "too many")), "BadParams").what).toMatch(/at most 64/);
    expect(refused(ops.execute("surface.patch", { profiles_3d: [0] }, meta(ops, "3D")), "BadParams").what).toMatch(/3D sketches are not ported/);
    expect(refused(ops.surface.patch({ edges: [bottom[0]!, bottom[1]!] }, meta(ops, "half a loop")), "BadParams").what).toMatch(/closed loop/);
    expect(refused(ops.surface.offset({ faces: [{ step: t, role: "face:0" }], distance: 1 }, meta(ops, "a number")), "UnresolvedReference")).toBeDefined();
    expect(ops.entries().length).toBe(head);
  });
});

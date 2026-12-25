// The surface editing tools (docs/plans/2026-12-07-surfaces.md, slice T2): surface.trim, untrim and extend, ported from
// solidcraft at b01cd951 (crates/engine/src/cmd/surface.rs, crates/kernel-solidcore/src/surface_trim.rs and
// surface_extend.rs). The values are upstream's oracles: analytic areas of planar and cylindrical sheets.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { replayLog } from "../src/ops/player.js";
import type { EntityRef } from "../src/log/document.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type P3 = [number, number, number];
type Vec3 = [number, number, number];
type P2 = [number, number];

const measures = (ops: PilotCadOps, name: string) => must(ops.inspect.measure({ body: name })).bodies[0]!.measures;
const area = (ops: PilotCadOps, name: string) => measures(ops, name).area_mm2;
const topology = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!.topology!;

/** The edge of step `step` whose middle lies nearest `p`, as a reference. */
function edgeAt(ops: PilotCadOps, step: string, p: P3): EntityRef {
  const edges = topology(ops, step).edges;
  const d = (e: (typeof edges)[number]) => Math.hypot(e.midpoint[0] - p[0], e.midpoint[1] - p[1], e.midpoint[2] - p[2]);
  const best = [...edges].sort((a, b) => d(a) - d(b))[0]!;
  return { step, role: best.role };
}

/** A rectangle on XY patched into a planar sheet. */
function sheet(ops: PilotCadOps, name: string, p0: P2, p1: P2): string {
  must(ops.sketch.create({ plane: "XY", name: `${name} sketch` }, meta(ops, `${name}'s sketch`)));
  must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "a rectangle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.surface.patch({ profiles: [0], name }, meta(ops, name))).feature;
}

/** A polyline on XY swept 10 mm each way along z into an open wall. */
function wall(ops: PilotCadOps, name: string, points: P2[]): string {
  must(ops.sketch.create({ plane: "XY", name: `${name} sketch` }, meta(ops, `${name}'s sketch`)));
  const line = must(ops.sketch.line({ points }, meta(ops, "the wall's line")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.surface.extrude({ curves: [...line.created!.curves!], distance: 20, extent: "symmetric", name }, meta(ops, name))).feature;
}

/** An arc of radius 10 about the z axis from (10, 0) through `through` to `end`, swept 20 mm up. */
function arcSheet(ops: PilotCadOps, name: string, end: P2, through: P2): string {
  must(ops.sketch.create({ plane: "XY", name: `${name} sketch` }, meta(ops, `${name}'s sketch`)));
  const arc = must(ops.sketch.arcThreePoint({ start: [10, 0], end, through }, meta(ops, "an arc")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.surface.extrude({ curves: [...arc.created!.curves!], distance: 20, name }, meta(ops, name))).feature;
}

/** A box on XY from `p0` to `p1`, 10 mm thick about z = 0. */
function box(ops: PilotCadOps, name: string, p0: P2, p1: P2): string {
  must(ops.sketch.create({ plane: "XY", name: `${name} sketch` }, meta(ops, `${name}'s sketch`)));
  must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "a rectangle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: 10, extent: "symmetric", name }, meta(ops, name))).feature;
}

/** The floor x −10…10, y 0…10 and the bent wall (0, 0) (0, 10) (5, 15) across it, z −10…10. */
function floorAndWall(): { ops: PilotCadOps; floor: string; wall: string } {
  const ops = new PilotCadOps(kernel, solver);
  const floor = sheet(ops, "Floor", [-10, 0], [10, 10]);
  return { ops, floor, wall: wall(ops, "Wall", [[0, 0], [0, 10], [5, 15]]) };
}

const bent = 10 * (10 + 5 * Math.SQRT2);
const q = Math.SQRT1_2 * 10;

describe("surface.trim", () => {
  // Value: protects=a sheet cut by another body, and two sheets cutting each other (upstream mutual_trim), keep the side
  // of each keep point, each piece its face's; fails_when=the wrong side is kept, the wall's second face is lost, or the
  // stitch leaves two bodies; why_new=T2 of the surfaces plan; seam=splitBy, cutTopology.
  it("trims a floor by a wall, and both by each other, stitched or not", () => {
    let { ops, floor } = floorAndWall();
    const byTool = must(ops.surface.trim({ body: "Floor", tool: { body: "Wall" }, keep: [7, 6, 0] }, meta(ops, "the floor's right half")));
    expectClose(area(ops, "Floor"), 100, 1e-9);
    expect(byTool.faces!.map((f) => f.role)).toEqual(["patch"]);
    expect(byTool.edges!.map((e) => e.role)).toContain("trim:patch");
    expect(floor).toBeDefined();

    ({ ops } = floorAndWall());
    must(ops.surface.trim({ body: "Floor", with: "Wall", keep: [7, 6, 0], keep_with: [0, 6, 6] }, meta(ops, "each other")));
    expectClose(area(ops, "Floor"), 100, 1e-9);
    expectClose(area(ops, "Wall"), bent, 1e-9);
    expect(measures(ops, "Wall").faces).toBe(2);

    ({ ops } = floorAndWall());
    const joined = must(ops.surface.trim({ body: "Floor", with: "Wall", keep: [7, 6, 0], keep_with: [0, 6, 6], stitch: true }, meta(ops, "each other, joined")));
    expect(ops.displayBodies().map((b) => b.name)).toEqual(["Floor"]);
    expect(joined.faces!.length).toBe(3);
    expectClose(area(ops, "Floor"), 100 + bent, 1e-9);
  });

  // Upstream mutual_trim_stitches_a_wall_narrower_or_wider_than_the_floor (#33299): the stitch splits the longer cut edge
  // where the shorter one ends, so the sewn body has more open edges than the two pieces had.
  it("stitches a wall narrower or wider than the floor, and refuses one beside it", () => {
    const across = (y0: number, y1: number) => {
      const ops = new PilotCadOps(kernel, solver);
      sheet(ops, "Floor", [-10, 0], [10, 10]);
      wall(ops, "Wall", [[0, y0], [0, y1]]);
      return ops;
    };
    for (const [y0, y1, wallArea] of [[2, 8, 60], [-5, 15, 200]] as const) {
      const ops = across(y0, y1);
      must(ops.surface.trim({ body: "Floor", with: "Wall", keep: [5, 5, 0], keep_with: [0, 5, 5], stitch: true }, meta(ops, "an L")));
      expect(ops.displayBodies().map((b) => b.name)).toEqual(["Floor"]);
      const m = measures(ops, "Floor");
      // One sheet, the longer cut edge in three pieces.
      expect([m.faces, m.edges]).toEqual([2, 9]);
      expectClose(m.area_mm2, 100 + wallArea, 1e-9);
      expectClose(area(reopened(ops), "Floor"), 100 + wallArea, 1e-9);
    }
    const ops = across(12, 18);
    expect(refused(ops.surface.trim({ body: "Floor", with: "Wall", keep: [5, 5, 0], keep_with: [0, 15, 5], stitch: true }, meta(ops, "apart")), "BadParams").what).toMatch(/don't meet along an edge: they can't be stitched/);
  });

  // Value: protects=two sheets of the same shape trimmed by each other, not stitched, name their faces and edges apart
  // (each by its body's maker, as a stitch does), so a pick on the second edits the second; fails_when=both hold
  // trim:side:l1 and the extension of B's cut edge grows A; why_new=review fix (pass 3 found it beside the unstitch
  // blocker); seam=qualifiedTopology on the mutual trim's pieces.
  it("names two like walls trimmed by each other apart, so an edit of the second's edge changes the second", () => {
    const ops = new PilotCadOps(kernel, solver);
    wall(ops, "A", [[-15, 0], [15, 0]]);
    wall(ops, "B", [[0, -15], [0, 15]]);
    const cut = must(ops.surface.trim({ body: "A", with: "B", keep: [10, 0, 0], keep_with: [0, 10, 0] }, meta(ops, "each other")));
    const parts = ops.getState().steps.find((s) => s.stepId === cut.feature)!.bodies!;
    const roles = (name: string) => parts.find((b) => b.name === name)!.topology;
    const a = roles("A"), b = roles("B");
    expect([...a.faces, ...a.edges].map((x) => x.role).filter((r) => [...b.faces, ...b.edges].some((x) => x.role === r))).toEqual([]);
    const bCut = b.edges.find((e) => e.role.endsWith(":trim:side:l1"))!;
    expectClose(area(ops, "A"), 300, 1e-9);
    must(ops.surface.extend({ edges: [{ step: cut.feature, role: bCut.role }], distance: 5 }, meta(ops, "B's cut edge out")));
    expectClose(area(ops, "A"), 300, 1e-9);
    expectClose(area(ops, "B"), 400, 1e-9);
  });

  // Value: protects=a plane through a curved sheet, and sketch curves swept along the sketch's normal, keeping several
  // regions; fails_when=the slanted cut is measured wrong or a region beside the kept ones survives; why_new=T2;
  // seam=trimCutter (plane, curves).
  it("trims by a plane and by sketch curves, keeping several regions", () => {
    const ops = new PilotCadOps(kernel, solver);
    arcSheet(ops, "Half", [-10, 0], [0, 10]);
    // The half cylinder (radius 10, 0…20) cut by the plane through (0, 0, 15) with normal (0, ½, 1): z = 15 − y/2.
    must(ops.surface.trim({ body: "Half", plane: { origin: [0, 0, 15], normal: [0, 0.5, 1] }, keep: [0, 10, 1] }, meta(ops, "below the slant")));
    expectClose(area(ops, "Half"), 150 * Math.PI - 100, 1e-9);

    const floor = sheet(ops, "Floor", [-10, 0], [10, 10]);
    expect(floor).toBeDefined();
    const sk = must(ops.sketch.create({ plane: "XY", name: "Cuts" }, meta(ops, "the cuts"))).feature;
    must(ops.sketch.line({ points: [[-5, -1], [-5, 11]] }, meta(ops, "one cut")));
    must(ops.sketch.line({ points: [[5, -1], [5, 11]] }, meta(ops, "another")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const t = must(ops.surface.trim({ body: "Floor", curves: { sketch: sk }, keep: [[-7, 5, 0], [7, 5, 0]] }, meta(ops, "the two ends")));
    expectClose(area(ops, "Floor"), 100, 1e-9);
    expect(t.faces!.length).toBe(2);
  });

  // Value: protects=upstream's refusals of a trim that does nothing; fails_when=a missing plane or keeping every piece
  // lands; why_new=T2; seam=KernelFailure → BadParams.
  it("refuses a tool that misses, a keep point on the cut, and keeping every piece", () => {
    const { ops } = floorAndWall();
    const head = ops.entries().length;
    expect(refused(ops.surface.trim({ body: "Floor", plane: { origin: [0, 0, 5], normal: [0, 0, 1] }, keep: [-7, 5, 0] }, meta(ops, "above")), "BadParams").what).toMatch(/does not cut the surface/);
    expect(refused(ops.surface.trim({ body: "Floor", tool: { body: "Wall" }, keep: [[-7, 5, 0], [7, 5, 0]] }, meta(ops, "both")), "BadParams").what).toMatch(/every piece is kept/);
    expect(refused(ops.surface.trim({ body: "Floor", tool: { body: "Wall" }, keep: [0, 5, 0] }, meta(ops, "on the cut")), "BadParams").what).toMatch(/not on the cut/);
    expect(refused(ops.surface.trim({ body: "Floor", keep: [7, 5, 0] }, meta(ops, "no tool")), "BadParams")).toBeDefined();
    expect(refused(ops.surface.trim({ body: "Floor", with: "Wall", keep: [7, 6, 0], keep_with: [0, 6, 6], extend: true }, meta(ops, "extend")), "BadParams").what).toMatch(/not supported yet/);
    expect(ops.entries().length).toBe(head);
  });
});

/** The can of radius 10 and height 20 from z = 0 a full Surface Revolve makes: a surface that closes on itself. */
function can(ops: PilotCadOps, name: string): void {
  must(ops.sketch.create({ plane: "XZ", name: `${name} sketch` }, meta(ops, "half the can")));
  const half = must(ops.sketch.line({ points: [[0, 0], [10, 0], [10, -20], [0, -20]] }, meta(ops, "bottom, wall and top")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.surface.revolve({ curves: [...half.created!.curves!], axis: "Z", name }, meta(ops, name)));
}

// Upstream crates/engine/src/cmd/surface.rs (#36279, issue #34048), its sheets on z = 0 and its bodies about it.
describe("surface.trim by a body that closes", () => {
  it("keeps the inside or the outside of a solid, or the pieces a list picks", () => {
    // Upstream trim_by_a_solid_keeps_its_inside_or_outside: a 20 mm cube across a 40 × 40 sheet.
    for (const [keep, want] of [
      [[10, 10, 0], 400],
      [[-5, -5, 0], 1200],
      // Above the cube is outside it.
      [[10, 10, 21], 1200],
      [[[10, 10, 0]], 400],
    ] as [Vec3 | Vec3[], number][]) {
      const ops = new PilotCadOps(kernel, solver);
      sheet(ops, "Sheet", [-10, -10], [30, 30]);
      box(ops, "Cube", [0, 0], [20, 20]);
      must(ops.surface.trim({ body: "Sheet", tool: { body: "Cube" }, keep } as never, meta(ops, "trimmed by the cube")));
      expectClose(area(ops, "Sheet"), want, 1e-9);
      expectClose(area(reopened(ops), "Sheet"), want, 1e-9);
      expect(must(ops.inspect.measure({ body: "Cube" })).bodies[0]!.measures.volume_mm3).toBeCloseTo(4000, 6);
    }
  });

  it("keeps every piece on the point's side, where a trim saved before keeps the one the point is on", () => {
    const ops = new PilotCadOps(kernel, solver);
    // The block's middle 10 of the sheet's 30 lie inside it, with a piece left on either side.
    sheet(ops, "Sheet", [0, 0], [30, 10]);
    box(ops, "Block", [10, -5], [20, 15]);
    const trim = must(ops.surface.trim({ body: "Sheet", tool: { body: "Block" }, keep: [5, 5, 0] }, meta(ops, "outside the block")));
    expectClose(area(ops, "Sheet"), 200, 1e-9);
    const old = reopened(ops, { edit: (text) => text.replace(/,"keeps_side":true/g, "") });
    expectClose(area(old, "Sheet"), 100, 1e-9);
    // Edited, it takes the meaning a new trim has; a list keeps the pieces its points are on in both.
    must(old.amend(trim.feature, { keep: [25, 5, 0] }, meta(old, "the other end")));
    expectClose(area(old, "Sheet"), 200, 1e-9);
    must(old.amend(trim.feature, { keep: [[25, 5, 0]] }, meta(old, "the other piece alone")));
    expectClose(area(old, "Sheet"), 100, 1e-9);
  });

  it("takes a surface that closes on itself for a solid, as the tool and as what is cut", () => {
    // Upstream trim_by_a_closed_surface_keeps_its_inside_or_outside.
    for (const [keep, want] of [[[0, 0, 0], 100 * Math.PI], [[15, 15, 0], 1600 - 100 * Math.PI]] as [Vec3, number][]) {
      const ops = new PilotCadOps(kernel, solver);
      can(ops, "Can");
      sheet(ops, "Sheet", [-20, -20], [20, 20]);
      // The can stands on the sheet: moved down, the sheet crosses its wall.
      must(ops.solid.move({ bodies: ["Can"], translate: [0, 0, -8] } as never, meta(ops, "down 8")));
      must(ops.surface.trim({ body: "Sheet", tool: { body: "Can" }, keep }, meta(ops, "trimmed by the can")));
      expectClose(area(ops, "Sheet"), want, 1e-9);
    }
    // Upstream trim_by_a_solid_cuts_a_closed_revolved_surface: the block's inside holds the can below z = 5.
    for (const [keep, want] of [[[0, 0, 0], 100 + 2 * 10 * 5], [[0, 0, 20], 100 + 2 * 10 * 15]] as [Vec3, number][]) {
      const ops = new PilotCadOps(kernel, solver);
      can(ops, "Can");
      box(ops, "Block", [-15, -15], [15, 15]);
      must(ops.surface.trim({ body: "Can", tool: { body: "Block" }, keep }, meta(ops, "trimmed by the block")));
      expectClose(area(ops, "Can"), want * Math.PI, 1e-9);
    }
  });

  it("refuses what it cannot tell", () => {
    // Upstream trim_by_a_solid_refuses_what_it_cannot_tell.
    const ops = new PilotCadOps(kernel, solver);
    sheet(ops, "Sheet", [-10, -10], [30, 30]);
    sheet(ops, "Within", [5, 5], [15, 15]);
    box(ops, "Cube", [0, 0], [20, 20]);
    const no = (p: { body: string; tool: { body: string }; keep: Vec3 }) => refused(ops.surface.trim(p, meta(ops, "no")), "BadParams").what;
    expect(no({ body: "Sheet", tool: { body: "Cube" }, keep: [0, 10, 0] })).toMatch(/pick inside or outside the cutting solid, not on its boundary/);
    expect(no({ body: "Within", tool: { body: "Cube" }, keep: [10, 10, 0] })).toMatch(/the cutting solid does not cut the surface/);
    expect(no({ body: "Sheet", tool: { body: "Sheet" }, keep: [10, 10, 0] })).toMatch(/the cutting body must be another body/);
    expect(no({ body: "Cube", tool: { body: "Sheet" }, keep: [10, 10, 0] })).toMatch(/must be a surface body.*Cube is closed already/);
  });
});

describe("surface.untrim", () => {
  /** A 40 × 20 plate 2 thick with three holes of radius 2 at x = 10, 20, 30. */
  function plate(): { ops: PilotCadOps; plate: string } {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Plate sketch" }, meta(ops, "the plate's sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "the outline")));
    for (const x of [10, 20, 30]) must(ops.sketch.circleCenter({ center: [x, 10], radius: 2 }, meta(ops, "a hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    return { ops, plate: must(ops.solid.extrude({ distance: 2, name: "Plate", profiles: [0] }, meta(ops, "the plate"))).feature };
  }

  // Value: protects=every hole of a face removed, or the picked one alone, as a new surface body; fails_when=the copy
  // keeps a hole, loses the outline, or its rims lose their roles; why_new=T2; seam=untrim, carried edge roles.
  it("removes every hole of a face, or the picked one, into a new sheet", () => {
    const { ops, plate: p } = plate();
    const all = must(ops.surface.untrim({ face: { step: p, role: "top" }, name: "Top" }, meta(ops, "no holes")));
    expectClose(area(ops, "Top"), 800, 1e-9);
    expect(all.edges!.map((e) => e.role)).toEqual(["side:l1|top", "side:l2|top", "side:l3|top", "side:l4|top"]);
    must(ops.surface.untrim({ face: { step: p, role: "top" }, holes: [edgeAt(ops, p, [22, 10, 2])], name: "Two" }, meta(ops, "the middle hole")));
    expectClose(area(ops, "Two"), 800 - 8 * Math.PI, 1e-9);
    expect(refused(ops.surface.untrim({ face: { step: p, role: "side:l1" } }, meta(ops, "no holes there")), "BadParams").what).toMatch(/nothing to untrim/);
  });

  // Value: protects=outer: a trimmed face back to its whole surface, in place; fails_when=the cut half cylinder stays cut
  // or a new body appears; why_new=T2 (upstream untrim outer); seam=untrim in place.
  it("restores the outer boundary of a trimmed face in place", () => {
    const ops = new PilotCadOps(kernel, solver);
    arcSheet(ops, "Half", [-10, 0], [0, 10]);
    const t = must(ops.surface.trim({ body: "Half", plane: { origin: [0, 0, 15], normal: [0, 0.5, 1] }, keep: [0, 10, 1] }, meta(ops, "below the slant")));
    must(ops.surface.untrim({ face: { step: t.feature, role: "side:a1" }, outer: true, in_place: true }, meta(ops, "whole again")));
    expectClose(area(ops, "Half"), 150 * Math.PI, 1e-9);
    expect(ops.displayBodies().map((b) => b.name)).toEqual(["Half"]);
  });
});

describe("surface.extend: the final review's cases", () => {
  // Value: protects=an extension of one sheet of a body of two separate sheets keeps the other; fails_when=the sewn
  // result's loose face (the sheet that sewed to nothing) is dropped and the body loses a sheet, 200 → 150 mm²
  // reported ok; why_new=review fix; seam=sheetOf.
  it("keeps the other sheet of a two-sheet body", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Two" }, meta(ops, "two squares")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "one")));
    must(ops.sketch.rectangleTwoPoint({ p0: [20, 0], p1: [30, 10] }, meta(ops, "two")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const pair = must(ops.surface.patch({ profiles: [0, 1], name: "Pair" }, meta(ops, "both"))).feature;
    expectClose(area(ops, "Pair"), 200, 1e-9);
    must(ops.surface.extend({ edges: [edgeAt(ops, pair, [10, 5, 0])], distance: 5, mode: "law" }, meta(ops, "one sheet out")));
    expectClose(area(ops, "Pair"), 250, 1e-6);
    expect(measures(ops, "Pair").faces).toBe(3);
  });

  // Value: protects=a tangent or curvature extension of a cylinder's whole rim goes all the way round; fails_when=the
  // strip spans the rim's samples' extremes, 15/16 of the period, and leaves a gap (1551.15 mm² for 1570.80);
  // why_new=review fix; seam=taylorStrip (a closed edge's whole box).
  it("goes all the way round a closed rim in modes tangent and curvature", () => {
    for (const mode of ["tangent", "curvature"] as const) {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: "XY", name: "C" }, meta(ops, "a circle")));
      const c = must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "r 10")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const t = must(ops.surface.extrude({ curves: [...c.created!.curves!], distance: 20, name: "Cyl" }, meta(ops, "the wall"))).feature;
      must(ops.surface.extend({ edges: [edgeAt(ops, t, [-10, 0, 20])], distance: 5, mode }, meta(ops, "the rim up")));
      expectClose(area(ops, "Cyl"), 2 * Math.PI * 10 * 25, 1e-5);
    }
  });

  // Value: protects=a natural extension of an edge along part of a side of its face's parameter box is a trimmed edge's
  // (upstream surface_extend.rs): the trapezoid's 5 mm side moves out 2 mm and the sides beside it lengthen to meet it
  // (84 mm²), a whole side grows by its length (95 mm²); fails_when=the part side grows the whole box side, 10 mm past
  // the edge (95 for 84); why_new=review fix; seam=uvSide (the whole side, or a closed edge).
  it("grows an edge along part of a side as a trimmed edge", () => {
    for (const [at, want] of [[[0, 2.5, 0], 84], [[10, 5, 0], 95]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: "XY", name: "T" }, meta(ops, "a trapezoid")));
      must(ops.sketch.line({ points: [[0, 0], [10, 0], [10, 10], [0, 5], [0, 0]] }, meta(ops, "its sides")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const t = must(ops.surface.patch({ profiles: [0], name: "Trap" }, meta(ops, "the patch"))).feature;
      expectClose(area(ops, "Trap"), 75, 1e-9);
      must(ops.surface.extend({ edges: [edgeAt(ops, t, [...at])], distance: 2 }, meta(ops, "one side out")));
      expectClose(area(ops, "Trap"), want, 1e-9);
    }
  });
});

describe("surface.extend", () => {
  /** The 10 × 10 square on XY and its edge x = 10. */
  function square(): { ops: PilotCadOps; edge: EntityRef } {
    const ops = new PilotCadOps(kernel, solver);
    const sq = sheet(ops, "Sq", [0, 0], [10, 10]);
    return { ops, edge: edgeAt(ops, sq, [10, 5, 0]) };
  }

  // Value: protects=each mode by a distance and up to a plane, as upstream measures them; fails_when=a mode grows the
  // wrong way, a natural extension adds a face, or a law strip leans the wrong way; why_new=T2; seam=extendFace,
  // taylorStrip, lawStrip.
  it("extends a square's edge by each mode, by a distance and up to a plane", () => {
    const { ops, edge } = square();
    const cases: [Record<string, unknown>, number, number?][] = [
      [{ distance: 5 }, 150, 1],
      [{ distance: 5, mode: "tangent" }, 150],
      [{ distance: 5, mode: "law" }, 150, 2],
      [{ distance: 5, mode: "law", angle: 30 }, 150, 2],
      [{ up_to: { origin: [0, 0, 2], normal: [0, 0, 1] }, mode: "law", angle: 30 }, 140],
      [{ up_to: { origin: [13, 0, 0], normal: [1, 0, 0] } }, 130, 1],
    ];
    for (const [p, want, faces] of cases) {
      must(ops.surface.extend({ edges: [edge], ...p }, meta(ops, JSON.stringify(p))));
      expectClose(area(ops, "Sq"), want, 1e-9);
      if (faces) expect(measures(ops, "Sq").faces).toBe(faces);
      if (p["angle"] === 30 && p["distance"]) expectClose([measures(ops, "Sq").bbox.max[0], measures(ops, "Sq").bbox.max[2]], [10 + 5 * Math.cos(Math.PI / 6), 2.5], 1e-6);
      must(ops.undo(meta(ops, "back")));
    }
  });

  // Upstream extend_perpendicular_stands_square_to_the_surface (#31971): 90 stands the strip up on the side the face's
  // normal points to, -90 on the other.
  it("stands a law strip square to the surface at 90 and -90 degrees", () => {
    const { ops, edge } = square();
    for (const [angle, low, high] of [[90, 0, 5], [-90, -5, 0]] as const) {
      const made = must(ops.surface.extend({ edges: [edge], distance: 5, mode: "law", angle }, meta(ops, `${angle} degrees`)));
      const m = measures(ops, "Sq");
      expectClose(m.area_mm2, 150, 1e-9);
      expectClose([m.bbox.max[0], m.bbox.min[2], m.bbox.max[2]], [10, low, high], 1e-6);
      // The strip faces the way a strip leaning almost as far does: back over the square on one side, away on the other.
      const strip = topology(ops, made.feature).faces.find((f) => f.role.startsWith("extend:"))!;
      expectClose(strip.normal, [angle > 0 ? -1 : 1, 0, 0], 1e-9);
      must(ops.undo(meta(ops, "back")));
    }
    // Off the quarter cylinder's straight side at (0, 10): out to y = 15, or in to y = 5, inside the sheet's own reach.
    const round = new PilotCadOps(kernel, solver);
    const c = arcSheet(round, "Quarter", [0, 10], [q, q]);
    const tops = ([90, -90] as const).map((angle) => {
      must(round.surface.extend({ edges: [edgeAt(round, c, [0, 10, 10])], distance: 5, mode: "law", angle }, meta(round, `${angle} degrees`)));
      expectClose(area(round, "Quarter"), 100 * Math.PI + 100, 1e-6);
      const top = measures(round, "Quarter").bbox.max[1];
      must(round.undo(meta(round, "back")));
      return top;
    });
    expectClose(tops.sort((a, b) => a - b), [10, 15], 1e-6);
  });

  // Value: protects=a whole body as the limit: a stair stops the edge at both its faces, a half wall's face, extended,
  // stops all of it, a wall beside it or across the square is refused, and a box stops a law strip; fails_when=the half
  // wall is refused, the crossing wall cuts the square, or the box's far face is used; why_new=T2 (upstream #31077);
  // seam=keptPieceWith, the crossing check.
  it("extends up to a whole body, a smaller one, and refuses one beside or across it", () => {
    const { ops, edge } = square();
    wall(ops, "Stair", [[15, -1], [15, 5], [18, 5], [18, 11]]);
    wall(ops, "Short", [[15, -1], [15, 5]]);
    wall(ops, "Aside", [[15, 20], [15, 30]]);
    wall(ops, "Across", [[5, -1], [5, 11]]);
    box(ops, "Box", [13, -5], [20, 15]);
    box(ops, "HalfBox", [13, -5], [20, 5]);
    const to = (body: string, extra: Record<string, unknown> = {}) => ops.surface.extend({ edges: [edge], up_to: { body }, ...extra }, meta(ops, `up to ${body}`));
    for (const [body, want, extra] of [
      ["Stair", 165, {}],
      ["Short", 150, {}],
      ["Box", 130, { mode: "law" }],
      ["Box", 100 + 30 / Math.cos(Math.PI / 6), { mode: "law", angle: 30 }],
      ["HalfBox", 130, { mode: "law" }],
    ] as const) {
      must(to(body, extra));
      expectClose(area(ops, "Sq"), want, 1e-9);
      must(ops.undo(meta(ops, "back")));
    }
    expect(measures(ops, "Sq").bbox.max[0]).toBe(10);
    expect(refused(to("Aside"), "BadParams").what).toMatch(/never meets/);
    expect(refused(to("Across"), "BadParams").what).toMatch(/not supported yet: the body it extends up to already meets the surface/);
    expect(refused(to("Stair", { mode: "tangent" }), "BadParams").what).toMatch(/only a natural or law extension goes up to a whole body/);
  });

  // Value: protects=extensions of a cylindrical sheet along and across its axis, natural ones exact; fails_when=a
  // natural extension leaves the cylinder or a tangent one curves; why_new=T2; seam=grownFace, taylorStrip.
  it("extends a quarter cylinder along its axis and round its arc", () => {
    const ops = new PilotCadOps(kernel, solver);
    const c = arcSheet(ops, "Quarter", [0, 10], [q, q]);
    const top = edgeAt(ops, c, [q, q, 20]);
    const side = edgeAt(ops, c, [0, 10, 10]);
    const cases: [Record<string, unknown>, number, number][] = [
      [{ edges: [top], distance: 5 }, 125 * Math.PI, 1e-12],
      [{ edges: [top], up_to: { origin: [0, 0, 30], normal: [0, 0, 1] } }, 150 * Math.PI, 1e-9],
      [{ edges: [top], distance: 5, mode: "law" }, 125 * Math.PI, 1e-6],
      [{ edges: [side], distance: 5 }, 100 * Math.PI + 100, 1e-12],
      [{ edges: [side], distance: 5, mode: "tangent" }, 100 * Math.PI + 100, 1e-6],
      [{ edges: [side], distance: 5, mode: "curvature" }, 100 * Math.PI + 100, 1e-6],
    ];
    for (const [p, want, tol] of cases) {
      must(ops.surface.extend(p as never, meta(ops, JSON.stringify(p))));
      expectClose(area(ops, "Quarter"), want, tol);
      must(ops.undo(meta(ops, "back")));
    }
    expect(measures(ops, "Quarter").faces).toBe(1);
  });

  // Value: protects=what NuoCAD does not port yet says so; fails_when=any lands; why_new=T2; seam=surfaceEditParamsError.
  it("refuses what is not ported, before anything lands", () => {
    const { ops, edge } = square();
    const head = ops.entries().length;
    const no = (p: Record<string, unknown>) => refused(ops.surface.extend({ edges: [edge], ...p } as never, meta(ops, "no")), "BadParams").what;
    expect(no({ up_to: "each_other" })).toMatch(/not supported yet/);
    expect(no({ distance: 5, angle: 10 })).toMatch(/belongs to a law extension/);
    expect(no({ distance: 5, up_to: { origin: [13, 0, 0], normal: [1, 0, 0] } })).toMatch(/absent with `up_to`/);
    expect(no({ up_to: "bounds", mode: "law" })).toMatch(/only a natural extension goes back/);
    expect(no({})).toMatch(/`distance` is required/);
    expect(no({ distance: 5, mode: "law", angle: 91 })).toMatch(/degrees from -90 to 90/);
    expect(ops.entries().length).toBe(head);
  });
});

// Upstream crates/kernel-solidcore/src/surface_extend.rs runs_back_through_nothing (#34728, #35483, #35135).
describe("surface.extend back through the body", () => {
  /** Upstream's hook, the cubic (0, 0) (15, 0) (4, 12) (4, 6), after a line from (−10, 0) where `led`, extruded 20 up. */
  function hook(ops: PilotCadOps, led: boolean): ReturnType<typeof edgeAt> {
    must(ops.sketch.create({ plane: "XY", name: "Hook sketch" }, meta(ops, "a hook")));
    const lead = led ? must(ops.sketch.line({ points: [[-10, 0], [0, 0]] }, meta(ops, "led in"))).created!.curves! : [];
    const curve = must(ops.sketch.splineControlPoint({ points: [[0, 0], [15, 0], [4, 12], [4, 6]] }, meta(ops, "the hook"))).created!.curves!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    return edgeAt(ops, must(ops.surface.extrude({ curves: [...lead, ...curve], distance: 20, name: "Hook" }, meta(ops, "a sheet"))).feature, [4, 6, 10]);
  }
  const back = /the extension would run back through the face it extends: extend it a shorter distance, or in another mode/;

  it("refuses a hook extended through its own start, in a sheet of one face or two", () => {
    // Upstream a_hooked_sheet_run_back_through_itself_is_never_passed_in_silence: the run-off past (4, 6) goes straight
    // down x = 4 and meets the hook near its start, 5.66 below the edge.
    for (const led of [false, true])
      for (const mode of ["tangent", "curvature", "natural"] as const) {
        const ops = new PilotCadOps(kernel, solver);
        const edge = hook(ops, led);
        for (const distance of [10, 20]) expect(refused(ops.surface.extend({ edges: [edge], distance, mode }, meta(ops, "too far")), "BadParams").what).toMatch(back);
        const made = must(ops.surface.extend({ edges: [edge], distance: 3, mode }, meta(ops, "short of it")));
        expect(made.warnings ?? []).toEqual([]);
        if (mode !== "natural") expect(measures(ops, "Hook").bbox.min[1]).toBeCloseTo(0, 5);
        // An edit is checked as a new extension is.
        expect(refused(ops.amend(made.feature, { distance: 10 }, meta(ops, "farther")), "BadParams").what).toMatch(back);
      }
  });

  it("keeps such an extension in a design saved before, and says so", () => {
    const ops = new PilotCadOps(kernel, solver);
    const edge = hook(ops, true);
    const step = must(ops.surface.extend({ edges: [edge], distance: 3, mode: "tangent" }, meta(ops, "short of it"))).feature;
    const old = reopened(ops, { edit: (text) => text.replace('"distance":3', '"distance":10') });
    // Upstream's area of this sheet as its 0.69.0 release saved it (a_two_face_hook_saved_through_itself_by_0_69_0…).
    expectClose(area(old, "Hook"), 740.7167944402997, 1e-6);
    expect(measures(old, "Hook").bbox.min[1]).toBeCloseTo(-4, 5);
    const kept = old.getState().steps.find((s) => s.stepId === step)!;
    expect(kept.status).toBe("ok");
    expect(kept.warning).toMatch(back);
  });

  it("says nothing of an extension that runs clear of its face", () => {
    // Upstream a_tangent_extension_of_the_issues_two_face_sheet_builds_flat_at_every_distance: the flat run-off of a
    // quarter cylinder never comes back to it, however far it goes.
    for (const distance of [15, 26, 40]) {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: "XY", name: "Q" }, meta(ops, "a quarter and a flat")));
      const arc = must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], sweep: 90 }, meta(ops, "the quarter")));
      const flat = must(ops.sketch.line({ points: [[10, 0], [20, 0]] }, meta(ops, "the flat")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const t = must(ops.surface.extrude({ curves: [...arc.created!.curves!, ...flat.created!.curves!], distance: 20, name: "QC" }, meta(ops, "a sheet"))).feature;
      const made = must(ops.surface.extend({ edges: [edgeAt(ops, t, [0, 10, 10])], distance, mode: "tangent" }, meta(ops, "run off")));
      expect(made.warnings ?? []).toEqual([]);
      expectClose(area(ops, "QC"), 100 * Math.PI + 200 + distance * 20, 1e-6);
    }
  });

  it("warns of an extension through another face of the body", () => {
    // A strip folded back over its own floor: its last side, 5 above the floor, runs through it.
    const ops = new PilotCadOps(kernel, solver);
    const t = wall(ops, "Fold", [[0, 0], [10, 0], [10, 10], [5, 10], [5, 5]]);
    const edge = edgeAt(ops, t, [5, 5, 0]);
    expect(must(ops.surface.extend({ edges: [edge], distance: 4 }, meta(ops, "short of the floor"))).warnings ?? []).toEqual([]);
    const through = must(ops.amend(ops.getState().steps.at(-1)!.stepId, { distance: 8 }, meta(ops, "through it")));
    expect(through.warnings).toContain("the extension runs through another face of the body: look it over");
  });
});

describe("surface editing in the log", () => {
  // Value: protects=a trim keeps its place in the log, so an amend cannot point its tool at a sheet made after it (the
  // trim would cut with what is not there yet); fails_when=the amend lands, or its refusal does not name the later
  // step; why_new=pre-landing review of T2; seam=surfaceAmendError, madeAfterError.
  it("refuses an amend that points a trim's tool at a later sheet", () => {
    const { ops } = floorAndWall();
    const t = must(ops.surface.trim({ body: "Floor", tool: { body: "Wall" }, keep: [7, 6, 0] }, meta(ops, "the right half")));
    const later = wall(ops, "Later", [[2, 0], [2, 10]]);
    const head = ops.entries().length;
    const r = ops.amend(t.feature, { tool: { body: "Later" } }, meta(ops, "a later tool"));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("BadParams");
      expect(r.error.context["pointer"]).toBe("/tool/body");
      expect(r.error.what).toContain(`step ${later} makes Later after it`);
    }
    expect(ops.entries().length).toBe(head);
  });

  // Value: protects=trim and extend name their sheets by maker and their edges by role, so a rename before them, an
  // undo and a fresh replay keep what they build; fails_when=the renamed floor loses its trim or extension, or a fresh
  // replay differs; why_new=T2 (references survive renames, 2026-12-10); seam=surfaceToolMakers, surfaceRefList.
  it("follows an amend of the floor, an undo and a fresh replay", () => {
    const { ops, floor } = floorAndWall();
    const t = must(ops.surface.trim({ body: "Floor", tool: { body: "Wall" }, keep: [7, 6, 0] }, meta(ops, "the right half")));
    const cut = topology(ops, t.feature).edges.find((e) => e.role === "trim:patch")!;
    expect(cut).toBeDefined();
    const far = edgeAt(ops, t.feature, [10, 5, 0]);
    must(ops.surface.extend({ edges: [far], distance: 5 }, meta(ops, "5 mm on")));
    expectClose(area(ops, "Floor"), 150, 1e-9);
    must(ops.amend(floor, { name: "Ground" }, meta(ops, "rename")));
    expectClose(area(ops, "Ground"), 150, 1e-9);
    must(ops.undo(meta(ops, "the old name")));
    const fresh = replayLog(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.map((s) => s.status)).toEqual(ops.getState().steps.map((s) => s.status));
    expectClose(must(fresh.inspect.measure({ body: "Floor" })).bodies[0]!.measures.area_mm2, 150, 1e-9);
  });
});

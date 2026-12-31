// Constraints on projected (linked) geometry, as upstream answers them at 578451de, called through DesignOps as an
// agent would: Fix leaves linked points and curves alone (crates/engine/src/cmd/sketch.rs c_fix skips them, "projected
// geometry is always fixed"), and an edit refused for over-constraining names only constraints the sketch had before it
// (sketch.rs settle), not the ones it added itself.

import { describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

/** A box whose top face is `w` × `h`, and a sketch on XY with that face's outline projected into it: its four lines. */
function projectedOutline(w: number, h: number): { ops: DesignOps; lines: string[] } {
  const ops = new DesignOps(kernel, solver);
  const { extrude } = box(ops, { p1: [w, h] });
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch under the box")));
  const r = must(ops.sketch.project({ refs: [{ face: { step: extrude.feature, role: "top" } }] }, meta(ops, "the top face's outline")));
  return { ops, lines: [...r.created!.curves] };
}

const view = (ops: DesignOps) => ops.sketches().at(-1)!;

describe("a Fix on projected geometry that is linked again after it", () => {
  // The Fix lands while the point is free, and a later step deletes its constraint by name. An edit of an earlier step then
  // links the point, which a Fix leaves alone as it lands (below): this one keeps the constraint the later step names.
  it.each(["the Break Link before it is taken away", "the projection is made linked"])("keeps the constraint a later step deletes: %s", (how) => {
    for (const later of ["delete", "take off"]) {
      const ops = new DesignOps(kernel, solver);
      const { extrude } = box(ops, { p1: [40, 30] });
      const sketch = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch under the box"))).feature!;
      const breaks = how.startsWith("the Break Link");
      const refs = [{ face: { step: extrude.feature, role: "top" } }];
      const projected = must(ops.sketch.project({ refs, ...(breaks ? {} : { projection_link: false }) }, meta(ops, "the top face's outline")));
      const line = view(ops).curves.find((c) => projected.created!.curves.includes(c.id))!;
      if (line.type !== "line") throw new Error("no line");
      const broken = breaks ? must(ops.sketch.breakLink({ entities: [line.id] }, meta(ops, "on its own"))).feature! : null;
      must(ops.sketch.constraintFix({ entity: line.start }, meta(ops, "fix its corner")));
      const fix = view(ops).constraints.at(-1)!;
      expect(fix.kind.kind).toBe("fix");
      must(later === "delete" ? ops.execute("sketch.delete", { entities: [fix.id] }, meta(ops, "not fixed")) : ops.sketch.constraintFix({ entity: line.start, fixed: false }, meta(ops, "not fixed")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ sketch, distance: 5, name: "Plate" }, meta(ops, "a plate of it")));
      must(broken === null ? ops.amend(projected.feature!, { projection_link: true }, meta(ops, "linked")) : ops.retract(broken, meta(ops, "linked again")));
      expect(ops.getState().steps.filter((s) => s.stepId !== broken && s.status !== "ok"), later).toEqual([]);
      expect(ops.getState().bodies.find((b) => b.name === "Plate")!.measures.volume_mm3, later).toBeCloseTo(40 * 30 * 5, 6);
    }
  });
});

describe("constraints on projected geometry", () => {
  // Value: protects=Fix on a projected line or its end changes nothing (upstream c_fix skips linked points and curves),
  // so the sketch reports no redundant constraint after it; fails_when=Fix adds Fix constraints on linked points, which
  // the solve then reports redundant at once; why_new=the 2026-11-21 review; seam=sketchops fixTargets; no_claim=Fix
  // on a mix of linked and free geometry beyond the free part being fixed.
  it("Fix on projected geometry adds nothing, as upstream c_fix", () => {
    const { ops, lines } = projectedOutline(40, 30);
    const before = view(ops).constraints.length;
    const line = view(ops).curves.find((c) => c.id === lines[0])!;
    if (line.type !== "line") throw new Error("no line");
    must(ops.sketch.constraintFix({ entity: line.id }, meta(ops, "fix the projected line")));
    must(ops.sketch.constraintFix({ entity: line.start, fixed: true }, meta(ops, "fix its corner")));
    expect(view(ops).constraints.length).toBe(before);
    expect(view(ops).report).toMatchObject({ status: "ok", redundant: [] });
    // A free point picked with it is fixed as usual.
    const pt = must(ops.sketch.point({ point: [60, 60] }, meta(ops, "a point"))).created!.points[0]!;
    must(ops.sketch.constraintFix({ entities: [line.id, pt] }, meta(ops, "both")));
    expect(view(ops).constraints.filter((k) => k.kind.kind === "fix").map((k) => (k.kind as { point: string }).point)).toEqual([pt]);
    expect(view(ops).report).toMatchObject({ status: "ok", redundant: [] });
  });

  // Value: protects=Polygon over a projected 40 × 30 outline is refused for over-constraining without naming its own
  // equals, which the sketch never had (upstream settle keeps only constraints from before the edit); a projected square
  // takes it; fails_when=the refusal lists the polygon's own constraint ids; why_new=same review; seam=sketchops
  // conflictsWith, replay.ts strict refusal; no_claim=the redundant equals a square reports (upstream shows them too).
  it("Polygon over a projected rectangle conflicts with what the sketch already determines, naming nothing it lacks", () => {
    const { ops, lines } = projectedOutline(40, 30);
    const had = new Set(view(ops).constraints.map((k) => k.id));
    const e = refused(ops.sketch.constraintPolygon({ lines }, meta(ops, "a regular polygon")), "BadParams");
    expect(e.what).toContain("that would over-constrain the sketch (it conflicts with what the other constraints already determine)");
    for (const id of e.what.match(/\bk\d+\b/g) ?? []) expect(had.has(id), id).toBe(true);
    const square = projectedOutline(30, 30);
    must(square.ops.sketch.constraintPolygon({ lines: square.lines }, meta(square.ops, "a regular polygon")));
    expect(view(square.ops).report.status).toBe("ok");
  });
});

// solid.loft.handles (docs/plans/2027-01-01-agent-command-interfaces.md): which place of a section a loft joins to which of
// the next, how it twists and how it leaves its ends, read off the loft itself.

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

type Reply = OpResult & Record<string, any>;
const ID = "solid.loft.handles";
const fresh = () => new DesignOps(kernel, solver);
const run = (ops: DesignOps, command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command))) as Reply;
const handles = (ops: DesignOps, params: Record<string, unknown>) => must(ops.read(ID, params)) as any;
const no = (ops: DesignOps, params: Record<string, unknown>, code = "BadParams") => refused(ops.read(ID, params), code as never);
const DEG = Math.PI / 180;
const square = (half: number, turn: number) => [45, 135, 225, 315].map((a) => [half * Math.SQRT2 * Math.cos((a + turn) * DEG), half * Math.SQRT2 * Math.sin((a + turn) * DEG)]);

function section(ops: DesignOps, z: number, draw: () => void, name: string): string {
  const id = run(ops, "sketch.create", { plane: { origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name }).feature!;
  draw();
  run(ops, "sketch.finish", {});
  return id;
}
const poly = (ops: DesignOps, points: number[][]) => () => void must(ops.sketch.line({ points: points as never, closed: true }, meta(ops, "outline")));
const round = (ops: DesignOps, radius: number) => () => void must(ops.sketch.circleCenter({ center: [0, 0], radius }, meta(ops, "outline")));

describe("solid.loft.handles", () => {
  it("pairs a square's corners with those of one turned 20°, and says that it twists", () => {
    const ops = fresh(), a = section(ops, 0, poly(ops, square(10, 0)), "Foot"), b = section(ops, 30, poly(ops, square(10, 20)), "Head"), before = ops.revision;
    const plan = handles(ops, { sections: [{ sketch: a }, { sketch: b }] });
    expect(plan).toMatchObject({ feature: null, ruled: true, walls_cross: false, ends: { condition: "free" } });
    expect(plan.walls).toHaveLength(4);
    expect(plan.sections.map((s: any) => [s.sketch, s.curves.length])).toEqual([[a, 4], [b, 4]]);
    expectClose(plan.sections[1].center, [0, 0, 30]);
    expectClose(plan.sections[1].normal, [0, 0, 1]);
    const corners = plan.lines.filter((l: any) => l.kind === "edge");
    expect(corners).toHaveLength(4);
    for (const l of corners) {
      expect(l.points.every((p: any) => p.corner)).toBe(true);
      expectClose(Math.hypot(l.points[0].at[0], l.points[0].at[1]), 10 * Math.SQRT2, 1e-9);
      expectClose(l.turn_deg, [20], 1e-6);
      // Straight from corner to corner: a chord of 2·14.14·sin 10° over 30 mm.
      expectClose(l.leaves.off_normal_deg, Math.atan2(2 * 10 * Math.SQRT2 * Math.sin(10 * DEG), 30) / DEG, 1e-6);
      expectClose(Math.hypot(...l.leaves.direction), 1, 1e-9);
    }
    expectClose(plan.twist[0].mean_deg, 20, 1e-6);
    // The loft that is then made answers the same, by its step id and by its name.
    const loft = run(ops, "solid.loft", { sections: [{ sketch: a }, { sketch: b }], name: "Tower" }).feature!;
    const made = handles(ops, { feature: loft });
    expect({ ...made, feature: null }).toEqual(plan);
    expect(handles(ops, { feature: "Tower" })).toEqual(made);
    expect(ops.revision).toBe(before + 1);
  });

  it("follows a third section back, and gives the line through a place asked for", () => {
    const ops = fresh(), s = [[0, 0], [20, 20], [40, 0]].map(([z, turn], k) => section(ops, z!, poly(ops, square(10, turn!)), `S${k}`));
    const r = handles(ops, { sections: s.map((sketch) => ({ sketch })), between: 0 });
    expect(r.ruled).toBe(false);
    expect(r.lines.every((l: any) => l.kind === "edge" && l.points.length === 3)).toBe(true);
    for (const l of r.lines) expectClose(l.turn_deg, [20, -20], 1e-5);
    expect(r.twist.map((t: any) => Math.round(t.mean_deg))).toEqual([20, -20]);
    const curve = r.sections[0].curves[0].curve, one = handles(ops, { sections: s.map((sketch) => ({ sketch })), between: 0, through: [{ section: 0, curve, fraction: 0.25 }] }), asked = one.lines.find((l: any) => l.kind === "asked");
    expect(asked.points[0]).toMatchObject({ curve, corner: false });
    expectClose(asked.points[0].fraction, 0.25, 1e-6);
    expect(asked.points).toHaveLength(3);
  });

  it("tells a change of shape from a twist, and what pairs unequal outlines", () => {
    const ops = fresh(), a = section(ops, 0, poly(ops, square(10, 0)), "Foot"), b = section(ops, 30, round(ops, 8), "Head");
    const r = handles(ops, { sections: [{ sketch: a }, { sketch: b }], between: 3 });
    expect(Math.abs(r.twist[0].mean_deg)).toBeLessThan(0.1);
    expect(r.notes.join(" ")).toMatch(/different numbers of curves \(4, 1\)/);
    expect(r.ends.first.most_deg).toBeLessThan(0);
  });

  it("reads a loft that closes at a point, one with a hole, and a sheet", () => {
    const ops = fresh(), foot = section(ops, 0, round(ops, 10), "Foot");
    let point = "";
    const tip = section(ops, 30, () => { point = run(ops, "sketch.point", { point: [0, 0] }).created!.points[0]!; }, "Tip");
    const cone = handles(ops, { sections: [{ sketch: foot }, { sketch: tip, point }] });
    expect(cone.sections[1]).toMatchObject({ closes_at_a_point: true, normal: null, curves: [] });
    for (const l of cone.lines) {
      expect(l.turn_deg).toEqual([null]);
      expectClose(l.points[1].at, [0, 0, 30], 1e-9);
      // A cone 10 wide and 30 high narrows by atan(1/3).
      expectClose(l.leaves.outward_deg, -Math.atan(1 / 3) / DEG, 1e-6);
    }
    const tube = (z: number, name: string) => section(ops, z, () => { round(ops, 10)(); round(ops, 6)(); }, name), p = tube(50, "P"), q = tube(70, "Q");
    const piped = handles(ops, { sections: [{ sketch: p }, { sketch: q }] });
    expect(piped.walls.map((w: any) => w.loop).sort()).toEqual([0, 1]);
    expect(piped.twist[0]).toMatchObject({ mean_deg: 0 });
    const lid = section(ops, 90, round(ops, 4), "Lid"), sheet = run(ops, "surface.loft", { sections: [{ sketch: foot }, { sketch: lid }], name: "Sheet" }).feature!;
    expect(handles(ops, { feature: sheet }).walls).toHaveLength(1);
  });

  it("gives places in the design's space for a loft in a placed part", () => {
    const ops = fresh(), part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    must(ops.component.activate({ component: part }, meta(ops, "in") as never));
    const a = section(ops, 0, poly(ops, square(10, 0)), "Foot"), b = section(ops, 30, poly(ops, square(5, 0)), "Head"), loft = run(ops, "solid.loft", { sections: [{ sketch: a }, { sketch: b }] }).feature!;
    must(ops.component.activate({ component: "root" }, meta(ops, "out") as never));
    const occurrence = [...ops.getState().occurrences!][0]!.id, was = handles(ops, { feature: loft });
    run(ops, "occurrence.ground", { occurrence, grounded: false });
    run(ops, "occurrence.move", { occurrence, translate: [100, 0, 0] });
    const now = handles(ops, { feature: loft });
    expectClose(now.sections[0].center, [100, 0, 0], 1e-9);
    expectClose(now.lines[0].points[1].at, was.lines[0].points[1].at.map((v: number, k: number) => v + (k ? 0 : 100)), 1e-9);
    expect(now.twist).toEqual(was.twist);
  });

  it("refuses what it can't read", () => {
    const ops = fresh(), a = section(ops, 0, poly(ops, square(10, 0)), "Foot"), b = section(ops, 30, poly(ops, square(5, 0)), "Head"), sections = [{ sketch: a }, { sketch: b }];
    no(ops, {});
    no(ops, { feature: "x", sections });
    no(ops, { feature: a });
    no(ops, { sections: [{ sketch: a }] });
    no(ops, { sections: [{ sketch: a }, { sketch: "nope" }] });
    no(ops, { sections, between: 17 });
    no(ops, { sections, through: [{ section: 2, curve: "x", fraction: 0 }] });
    no(ops, { sections, through: [{ section: 0, curve: "x", fraction: 0 }] });
    no(ops, { sections, through: [{ section: 0, curve: "x", fraction: 1.5 }] });
  });
});

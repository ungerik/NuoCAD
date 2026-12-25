// The corner where three chamfers meet (upstream's `corner` of solid.chamfer, #35110 and #34854, at 0b976da3): a mitre
// runs the bevels on to a point and is the default, `chamfer` cuts the corner off flat. The volumes and face counts are
// solidcraft's own, measured with its CLI on the same bodies. A chamfer saved before NuoCAD had `corner` stays flat.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { SolidChamferParams } from "../src/ops/chamfer.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

type At = readonly [number, number, number];
const newOps = () => new PilotCadOps(kernel, solver);
const stepOf = (ops: PilotCadOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)!;
const facesOf = (ops: PilotCadOps, step: string) => stepOf(ops, step).topology!.faces;
const volume = (ops: PilotCadOps, body: string) => must(ops.inspect.measure({ body })).bodies[0]!.measures.volume_mm3!;
/** The edges of a step's body with their middles at the given places. */
const near = (ops: PilotCadOps, step: string, at: readonly At[]) =>
  at.map((p) => {
    const e = stepOf(ops, step).topology!.edges.find((x) => Math.hypot(...x.midpoint.map((v, k) => v - p[k]!)) < 1e-6);
    if (!e) throw new Error(`no edge at ${p.join(", ")}`);
    return { step, role: e.role };
  });
const chamfer = (ops: PilotCadOps, params: SolidChamferParams) => must(ops.solid.chamfer(params, meta(ops, "break the corner")));

/** A closed outline on XY, extruded. */
function prism(points: [number, number][], height: number) {
  const ops = newOps();
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "outline")));
  must(ops.sketch.line({ points, closed: true }, meta(ops, "lines")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return { ops, body: "Part", base: must(ops.solid.extrude({ distance: height, name: "Part" }, meta(ops, "the part"))).feature! };
}
function boxed() {
  const ops = newOps();
  return { ops, body: "Box", base: box(ops).extrude.feature! };
}
const BOX_CORNER: readonly At[] = [[20, 30, 20], [40, 15, 20], [40, 30, 10]];
const L_OUTLINE: [number, number][] = [[0, 0], [40, 0], [40, 20], [20, 20], [20, 40], [0, 40]];
const L_CORNER: readonly At[] = [[30, 20, 20], [20, 30, 20], [20, 20, 10]];
/** A block 40 by `depth` by `height` with a 20 mm wide block cut into it or standing on it. */
function stepped(depth: number, height: number, inner: { size: [number, number]; from: number; operation: "cut" | "join" }) {
  const ops = newOps();
  must(ops.execute("solid.box", { length: 40, width: depth, height, corner: [0, 0, 0], name: "Part" }, meta(ops, "the block")));
  const r = must(ops.execute("solid.box", { length: inner.size[0], width: inner.size[1], height: 10, corner: [10, 10, inner.from], operation: inner.operation, targets: ["Part"] }, meta(ops, "the step in it"))) as { feature?: string };
  return { ops, body: "Part", base: r.feature! };
}
function halfDisc() {
  const ops = newOps();
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "outline")));
  must(ops.execute("sketch.arc.three_point", { start: [20, 0], through: [0, 20], end: [-20, 0] }, meta(ops, "the arc")));
  must(ops.sketch.line({ points: [[-20, 0], [20, 0]] }, meta(ops, "the flat side")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return { ops, body: "Part", base: must(ops.solid.extrude({ distance: 10, name: "Part" }, meta(ops, "the part"))).feature! };
}

describe("the corner where three chamfers meet", () => {
  it.each<[string, () => { ops: PilotCadOps; body: string; base: string }, readonly At[] | "all", Omit<SolidChamferParams, "edges">, number, number]>([
    ["a box corner", boxed, BOX_CORNER, { distance: 2 }, 24000 - 174, 9],
    ["a box corner, the word spelled the other way", boxed, BOX_CORNER, { distance: 2, corner: "miter" }, 24000 - 174, 9],
    ["a box corner cut flat", boxed, BOX_CORNER, { distance: 2, corner: "chamfer" }, 24000 - 524 / 3, 10],
    ["two distances", boxed, BOX_CORNER, { distance: 2, distance2: 3 }, 24000 - 258.8, 9],
    ["two distances far apart", boxed, BOX_CORNER, { distance: 2, distance2: 10 }, 23185.555555555555, 9],
    ["an angle", boxed, BOX_CORNER, { distance: 2, angle: 30 }, 23898.787207639798, 9],
    ["every edge of a box", boxed, "all", { distance: 2 }, 24000 - 672, 18],
    ["an L's inner corner", () => prism(L_OUTLINE, 20), L_CORNER, { distance: 2 }, 23952.666666666668, 11],
    ["an L's inner corner, two distances", () => prism(L_OUTLINE, 20), L_CORNER, { distance: 2, distance2: 3 }, 23925.2, 11],
    ["an L's inner corner, the distances the other way round", () => prism(L_OUTLINE, 20), L_CORNER, { distance: 2, distance2: 3, flip: true }, 23927.2, 11],
    ["every edge of an L", () => prism(L_OUTLINE, 20), "all", { distance: 2 }, 23245.333333333332, 26],
    ["a triangular prism's corner", () => prism([[0, 0], [40, 0], [10, 30]], 20), [[20, 0, 20], [0, 0, 10], [5, 15, 20]], { distance: 2 }, 11827.701650431409, 8],
    ["a triangular prism's corner cut flat", () => prism([[0, 0], [40, 0], [10, 30]], 20), [[20, 0, 20], [0, 0, 10], [5, 15, 20]], { distance: 2, corner: "chamfer" }, 11827.036739367342, 9],
    ["the bottom corner of a pocket", () => stepped(30, 20, { size: [20, 10], from: 10, operation: "cut" }), [[20, 10, 10], [10, 15, 10], [10, 10, 15]], { distance: 2 }, 22074, 14],
    ["the foot of a block's corner", () => stepped(40, 10, { size: [20, 20], from: 10, operation: "join" }), [[20, 10, 10], [10, 20, 10], [10, 10, 15]], { distance: 2 }, 20067.333333333332, 14],
    ["a corner with a round side", halfDisc, [[0, 20, 10], [0, 0, 10], [20, 0, 5]], { distance: 2 }, 6070.183518097452, 7],
  ])("is as solidcraft makes it: %s", (_, make, at, size, want, faces) => {
    const { ops, body, base } = make();
    const r = chamfer(ops, { edges: at === "all" ? { all: base } : near(ops, base, at), ...size });
    expect(r.evaluation).toMatchObject({ status: "ok" });
    expectClose(volume(ops, body), want, 1e-5);
    expect(facesOf(ops, r.feature!)).toHaveLength(faces);
    expect(stepOf(ops, r.feature!)).not.toHaveProperty("warning");
  });

  // Two distances, the same with flip, 30 and 60 degrees: at a corner with inner and outer edges OCCT's facet is warped.
  // The round side is without the angles, which one chamfer beside a round wall already measures otherwise (TODOS.md).
  const PRISM_CORNER: readonly At[] = [[20, 0, 20], [0, 0, 10], [5, 15, 20]];
  it.each<[string, () => { ops: PilotCadOps; body: string; base: string }, readonly At[], number, readonly number[]]>([
    ["an L's inner corner", () => prism(L_OUTLINE, 20), L_CORNER, 11, [23925.2, 23927.2, 23973.870377224004, 23911.56326715887]],
    ["the foot of a block's corner", () => stepped(40, 10, { size: [20, 20], from: 10, operation: "join" }), [[20, 10, 10], [10, 20, 10], [10, 10, 15]], 14, [20104.8, 20102.8, 20037.67662815979, 20123.077748992513]],
    ["the bottom corner of a pocket", () => stepped(30, 20, { size: [20, 10], from: 10, operation: "cut" }), [[20, 10, 10], [10, 15, 10], [10, 10, 15]], 14, [22108.8, 22108.8, 22043.477765441232, 22124.481160836855]],
    ["a triangular prism's corner", () => prism([[0, 0], [40, 0], [10, 30]], 20), PRISM_CORNER, 8, [11743.678525541261, 11746.00732742056, 11902.219732335541, 11724.15773732469]],
    ["a corner with a round side", halfDisc, [[0, 20, 10], [0, 0, 10], [20, 0, 5]], 7, [5966.042043268518, 5970.68484132979]],
  ])("is as solidcraft makes it with unequal sides: %s", (_, make, at, faces, want) => {
    const got = [{ distance2: 3 }, { distance2: 3, flip: true }, { angle: 30 }, { angle: 60 }].slice(0, want.length).map((size) => {
      const { ops, body, base } = make();
      const r = chamfer(ops, { edges: near(ops, base, at), distance: 2, ...size });
      return { faces: facesOf(ops, r.feature!).length, volume: Math.round(volume(ops, body) * 1e4) / 1e4 };
    });
    expect(got).toEqual(want.map((v) => ({ faces, volume: Math.round(v * 1e4) / 1e4 })));
  });

  it("leaves no face for the corner, and every other face keeps its name", () => {
    const { ops, base } = boxed();
    const before = facesOf(ops, base).map((f) => f.role);
    const edges = near(ops, base, BOX_CORNER);
    const r = chamfer(ops, { edges, distance: 2 });
    expect(facesOf(ops, r.feature!).map((f) => f.role).sort()).toEqual([...before, ...edges.map((e) => `${r.feature}:blend(${e.role})`)].sort());
  });

  it("is a later step's to use: the point's edges take a fillet", () => {
    const { ops, base } = boxed();
    const c = chamfer(ops, { edges: near(ops, base, BOX_CORNER), distance: 4 }).feature!;
    const point = stepOf(ops, c).topology!.edges.find((e) => (e.role.match(/blend\(/g) ?? []).length === 2)!;
    expect(must(ops.solid.fillet({ edges: [{ step: c, role: point.role }], radius: 1 }, meta(ops, "soften it"))).evaluation.status).toBe("ok");
  });

  it("refuses a flat corner for two distances and for an angle, live and in an edit", () => {
    const { ops, base } = boxed();
    const edges = near(ops, base, BOX_CORNER);
    const at = ops.getState().revision;
    for (const size of [{ distance2: 3 }, { angle: 30 }]) {
      const e = refused(ops.solid.chamfer({ edges, distance: 2, ...size, corner: "chamfer" }, meta(ops, "flat")), "BadParams");
      expect(e.what).toContain("/corner");
      expect(e.what).toContain("equal-distance chamfers only");
    }
    expect(refused(ops.execute("solid.chamfer", { edges, distance: 2, corner: "round" }, meta(ops, "round")), "BadParams").what).toContain("/corner");
    expect(ops.getState().revision).toBe(at);
    const c = chamfer(ops, { edges, distance: 2, corner: "chamfer" }).feature!;
    refused(ops.amend(c, { distance2: 3 }, meta(ops, "two distances")), "BadParams");
    must(ops.amend(c, { distance2: 3, corner: null }, meta(ops, "and a mitre")));
    expectClose(volume(ops, "Box"), 24000 - 258.8, 1e-6);
  });

  it("changes with an amend, back and forth, and with undo", () => {
    const { ops, base } = boxed();
    const c = chamfer(ops, { edges: near(ops, base, BOX_CORNER), distance: 2 }).feature!;
    must(ops.amend(c, { corner: "chamfer" }, meta(ops, "cut it off")));
    expectClose(volume(ops, "Box"), 24000 - 524 / 3, 1e-6);
    must(ops.amend(c, { corner: null }, meta(ops, "to a point")));
    expectClose(volume(ops, "Box"), 24000 - 174, 1e-6);
    must(ops.undo(meta(ops, "flat after all")));
    expectClose(volume(ops, "Box"), 24000 - 524 / 3, 1e-6);
  });

  it("stays flat in a chamfer saved before, also when it is edited, until its corner is set", () => {
    const { ops: made, base } = boxed();
    const c = chamfer(made, { edges: near(made, base, BOX_CORNER), distance: 2 }).feature!;
    const entries = made.entries().map(({ entry: x }) => {
      if (x.kind !== "op" || x.stepId !== c) return x;
      const { corner, ...decided } = x.decided as Record<string, unknown>;
      expect(corner).toBe("mitre");
      const { decided: _, ...rest } = x;
      return (Object.keys(decided).length ? { ...rest, decided } : rest) as typeof x;
    });
    const ops = PilotCadOps.fromEntries(kernel, solver, entries);
    const shown = () => ops.foldedSteps().find((s) => s.stepId === c)!;
    expectClose(volume(ops, "Box"), 24000 - 524 / 3, 1e-6);
    expect(shown().flatCorners).toBe(true);
    must(ops.amend(c, { distance: 3 }, meta(ops, "a bigger one")));
    expect(facesOf(ops, c)).toHaveLength(10);
    must(ops.amend(c, { edges: [...near(ops, base, BOX_CORNER), ...near(ops, base, [[0, 15, 0]])] }, meta(ops, "one more edge")));
    expect(facesOf(ops, c)).toHaveLength(11);
    must(ops.amend(c, { corner: "mitre" }, meta(ops, "to a point")));
    expect(facesOf(ops, c)).toHaveLength(10);
    expect(shown().flatCorners).toBeUndefined();
  });

  it("cuts a corner flat that it cannot run to a point, and says so", () => {
    const ops = newOps();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "outline")));
    must(ops.execute("sketch.spline.fit_point", { points: [[40, 0], [30, 12], [10, 14], [0, 30]] }, meta(ops, "a free side")));
    must(ops.sketch.line({ points: [[0, 30], [0, 0], [40, 0]] }, meta(ops, "two straight ones")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const base = must(ops.solid.extrude({ distance: 20, name: "Part" }, meta(ops, "the part"))).feature!;
    const upright = near(ops, base, [[0, 30, 10]]);
    const top = stepOf(ops, base).topology!.edges.filter((e) => /top/.test(e.role) && /side:(s|l1)/.test(e.role)).map((e) => ({ step: base, role: e.role }));
    const r = chamfer(ops, { edges: [...upright, ...top], distance: 1 });
    expect(JSON.stringify(r)).toContain("stays cut flat");
  });
});

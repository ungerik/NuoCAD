// solid.engrave: NuoCAD's own command (upstream solidcraft has none at 0d753a903ace19a2d8c0ddee6f98d845df70b223), called
// through DesignOps as an agent calls it. A groove along sketch curves cut by a tool turning about the face normal; the
// volumes it removes are checked against closed forms: the tool's cross-section area times the path length, plus the
// tool's solid of revolution split over the path's ends and corners (Pappus for the closed circle).

import { describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import type { OpResult } from "../src/ops/cadops.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";
import fs from "node:fs";
import { COMMAND_IDS } from "../src/ops/cadops.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import { OWN_COMMANDS } from "../src/ops/own-commands.js";
import { describeCommand } from "../src/runtime/commands.js";

const REL = 1e-6;
const close = (got: number, want: number, rel = REL) => expect(Math.abs(got - want)).toBeLessThanOrEqual(rel * Math.max(1, Math.abs(want)));
const volumeOf = (ops: DesignOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures.volume_mm3!;
const engrave = (ops: DesignOps, params: Record<string, unknown>, intent = "engrave") => ops.execute("solid.engrave", params, meta(ops, intent));
const landed = (r: OpResult) => expect(r.evaluation.status).toBe("ok");
const BLOCK = 40 * 30 * 10;

/** The box Block, 40 × 30 × 10, and a sketch Path on its top face drawn by `draw`. */
function blockPath(draw: (ops: DesignOps) => void, onFace = true) {
  const ops = new DesignOps(kernel, solver);
  const block = box(ops, { p1: [40, 30], distance: 10, name: "Block" }).extrude;
  const plane = onFace ? { face: { step: block.feature, role: "top" } } : { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] };
  const path = must(ops.sketch.create({ plane, name: "Path" } as never, meta(ops, "the groove's sketch")));
  draw(ops);
  must(ops.sketch.finish({}, meta(ops, "done")));
  return { ops, block, path };
}
const line = (ops: DesignOps, points: [number, number][]) => must(ops.sketch.line({ points }, meta(ops, "a line")));

/** The V's numbers: half width w at the face, cross-section area, the cone at an end. */
const V90 = { shape: "v", angle: 90, depth: 2 } as const;
const W = 2, A = 4, CONE = (Math.PI * W * W * 2) / 3;
const removed = (ops: DesignOps) => BLOCK - volumeOf(ops, "Block");
const steps = (ops: DesignOps) => ops.getState().steps.filter((s) => s.command === "solid.engrave");
const bodies = (ops: DesignOps) => ops.getState().bodies.map((b) => b.name);

/** The length of a plane curve given by its derivative over [0, 1] (Simpson, 4000 steps). */
function lengthOf(d: (t: number) => [number, number], n = 4000): number {
  const f = (t: number) => Math.hypot(...d(t));
  let sum = f(0) + f(1);
  for (let i = 1; i < n; i++) sum += (i % 2 ? 4 : 2) * f(i / n);
  return (sum / (3 * n));
}

describe("solid.engrave", () => {
  // Value: protects=the V groove's volume along a straight line: triangle (w·d) × length plus a cone split over the two
  // ends, the reply's width 2·d·tan(a/2), and face roles named by curve and section piece; fails_when=the section is
  // swept on the wrong side of the face, the end caps are missing or doubled, or the width is wrong; why_new=new command;
  // seam=the kernel's sweep/revolve, replay engrave, applyTool; no_claim=curved paths (later tests).
  it("cuts a straight V groove with conical ends", () => {
    const { ops, block, path } = blockPath((o) => line(o, [[5, 15], [35, 15]]));
    const r = must(engrave(ops, { sketch: path.feature, tool: V90 }));
    landed(r);
    expect(r.width).toBeCloseTo(4, 12);
    close(removed(ops), A * 30 + CONE);
    expect(bodies(ops)).toEqual(["Block"]);
    // The groove's faces, named by the body's maker, the step, the curve and the side as the path runs (+x: right is −y).
    const faces = ops.getState().steps.find((s) => s.stepId === r.feature)!.topology!.faces;
    const at = `${block.feature}:${r.feature}:`;
    expect(faces.map((f) => f.role)).toEqual(expect.arrayContaining([`${at}l1:wall:left`, `${at}l1:wall:right`, `${at}l1.start:wall`, `${at}l1.end:wall`]));
    expect(faces.find((f) => f.role === `${at}l1:wall:right`)!.center[1]).toBeLessThan(15);
    expect(faces.find((f) => f.role === `${at}l1:wall:left`)!.center[1]).toBeGreaterThan(15);
  });

  // Value: protects=the other tool shapes on a straight line: a V with a flat tip (a trapezoid and frustum ends), a ball
  // at, below and past its radius (a segment of a circle and spherical caps; a half disc over a rectangle and a hemisphere
  // on a cylinder) and a flat end mill (a rectangle and cylinder ends), each against its closed form, and the reply's
  // width; fails_when=a tool's section is drawn with the wrong arc, the ball's centre is off, the straight walls above the
  // ball are missing, or an end cap is not the section turned about the axis; why_new=new command; seam=engrave.ts
  // toolSection/grooveWidth, the kernel's revolve; no_claim=curved paths.
  it("cuts V, ball and flat grooves to their closed forms", () => {
    const L = 30;
    const cases: [Record<string, unknown>, number, number][] = [
      [{ shape: "v", angle: 90, depth: 2, tip_diameter: 1 }, 5, 6 * L + ((2 * Math.PI) / 3) * (2.5 * 2.5 + 2.5 * 0.5 + 0.25)],
      [{ shape: "v", angle: 60, depth: 3 }, 2 * 3 * Math.tan(Math.PI / 6), 3 * 3 * Math.tan(Math.PI / 6) * L + (Math.PI * (3 * Math.tan(Math.PI / 6)) ** 2 * 3) / 3],
      [{ shape: "ball", diameter: 4, depth: 2 }, 4, 2 * Math.PI * L + (16 * Math.PI) / 3],
      [{ shape: "ball", diameter: 4, depth: 1 }, 2 * Math.sqrt(3), ((4 * Math.PI) / 3 - Math.sqrt(3)) * L + (5 * Math.PI) / 3],
      [{ shape: "ball", diameter: 4, depth: 3 }, 4, (2 * Math.PI + 4) * L + (16 * Math.PI) / 3 + 4 * Math.PI],
      [{ shape: "flat", diameter: 4, depth: 2 }, 4, 8 * L + 8 * Math.PI],
    ];
    for (const [tool, width, want] of cases) {
      const { ops, path } = blockPath((o) => line(o, [[5, 15], [35, 15]]));
      const r = must(engrave(ops, { sketch: path.feature, tool }));
      landed(r);
      expect(r.width).toBeCloseTo(width, 12);
      close(removed(ops), want);
    }
  });

  // Value: protects=closed paths: a circle groove has no end caps (Pappus: area × 2πR, the V's centroid on the path), a
  // closed rectangle has a cone quarter outside each corner less the prisms' overlap inside it, and an open arc is area ×
  // arc length plus the end cone; fails_when=a closed chain gets end caps, a corner is left notched or counted twice, or
  // an arc is swept with the section turning off the normal; why_new=new command; seam=the kernel's sweep
  // (binormal mode), engrave.ts toolStops; no_claim=free-form paths (next test).
  it("cuts circles, closed corners and arcs to their closed forms", () => {
    const circle = blockPath((o) => must(o.sketch.circleCenter({ center: [20, 15], radius: 8 }, meta(o, "a ring"))));
    landed(must(engrave(circle.ops, { sketch: circle.path.feature, tool: V90 })));
    close(removed(circle.ops), A * 2 * Math.PI * 8);
    const rect = blockPath((o) => must(o.sketch.rectangleTwoPoint({ p0: [10, 8], p1: [30, 22] }, meta(o, "a frame"))));
    landed(must(engrave(rect.ops, { sketch: rect.path.feature, tool: V90 })));
    close(removed(rect.ops), A * 68 + CONE - (4 * W * W * 2) / 3);
    const arc = blockPath((o) => must(o.sketch.arcThreePoint({ start: [10, 15], end: [30, 15], through: [20, 25] }, meta(o, "a bow"))));
    landed(must(engrave(arc.ops, { sketch: arc.path.feature, tool: V90 })));
    close(removed(arc.ops), A * 10 * Math.PI + CONE);
  });

  // Value: protects=a sharp corner of an open chain: the two prisms, the tool's cone at the corner (a quarter of it
  // outside both) and the half cones at the ends, the prisms' overlap counted once, as one valid solid; fails_when=the
  // corner is notched (no corner solid), the overlap is double counted, or the union leaves two pieces; why_new=new
  // command; seam=engrave.ts toolStops (a corner stop), kernel boolean join; no_claim=corners sharper than 90°.
  it("fills a sharp corner with the tool's solid of revolution", () => {
    const { ops, path } = blockPath((o) => line(o, [[5, 5], [30, 5], [30, 25]]));
    const r = must(engrave(ops, { sketch: path.feature, tool: V90 }));
    landed(r);
    close(removed(ops), 45 * A + CONE * (1 + 1 / 4) - (W * W * 2) / 3);
    expect(bodies(ops)).toEqual(["Block"]);
    // Bounds: more than the prisms alone, less than prisms and two whole cones at every stop.
    expect(removed(ops)).toBeGreaterThan(45 * A);
    expect(removed(ops)).toBeLessThan(45 * A + 3 * CONE);
  });

  // Value: protects=free-form paths: a closed ellipse (four rational quarters) and an open cubic spline cut area × length
  // (+ the end cone), the length integrated numerically; fails_when=a quarter is swept with the wrong weights, the spline's
  // pieces leave gaps or overlaps, or tangent joins get extra solids; why_new=new command; seam=engrave.ts curvePieces
  // (ellipse quarters, spline pieces), toolStops (tangent joins); no_claim=bends tighter than the groove (refused below).
  it("follows ellipses and splines", () => {
    const ell = blockPath((o) => must(o.sketch.ellipse({ center: [20, 15], major: [30, 15], minor_radius: 6 }, meta(o, "an oval"))));
    landed(must(engrave(ell.ops, { sketch: ell.path.feature, tool: V90 })));
    const perimeter = lengthOf((t) => [-10 * 2 * Math.PI * Math.sin(2 * Math.PI * t), 6 * 2 * Math.PI * Math.cos(2 * Math.PI * t)]);
    close(removed(ell.ops), A * perimeter, 1e-5);
    const P: [number, number][] = [[5, 10], [15, 20], [25, 10], [35, 20]];
    const spline = blockPath((o) => must(o.sketch.splineControlPoint({ points: P }, meta(o, "a wave"))));
    landed(must(engrave(spline.ops, { sketch: spline.path.feature, tool: V90 })));
    const d = (t: number): [number, number] => {
      const u = 1 - t;
      const k = [3 * u * u, 6 * u * t, 3 * t * t];
      return [0, 1].map((i) => k[0]! * (P[1]![i]! - P[0]![i]!) + k[1]! * (P[2]![i]! - P[1]![i]!) + k[2]! * (P[3]![i]! - P[2]![i]!)) as [number, number];
    };
    close(removed(spline.ops), A * lengthOf(d) + CONE, 1e-5);
    expect(bodies(spline.ops)).toEqual(["Block"]);
  });

  // Value: protects=the picked-face path: a groove on a flat face of a step's body, the sketch laid on it along its
  // normal (here a sketch 5 above the top), the same volume as on the face itself, the face recorded by role and its body
  // by maker; and curves off the face are refused with where; fails_when=the sketch's height is used instead of the
  // face's, or a curve off the face lands; why_new=new command; seam=replay engrave (face), cadops embossFace;
  // no_claim=curved faces (refused below).
  it("engraves a picked flat face and refuses curves off it", () => {
    const ops = new DesignOps(kernel, solver);
    const block = box(ops, { p1: [40, 30], distance: 10, name: "Block" }).extrude;
    const path = must(ops.sketch.create({ plane: { origin: [0, 0, 15], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Above" } as never, meta(ops, "above the block")));
    line(ops, [[5, 15], [35, 15]]);
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = must(engrave(ops, { sketch: path.feature, tool: V90, face: { step: block.feature, role: "top" } }));
    landed(r);
    close(removed(ops), A * 30 + CONE);
    const op = ops.entries().map((e) => e.entry).find((e) => e.kind === "op" && e.stepId === r.feature);
    expect(op).toMatchObject({ params: { face: { step: block.feature, role: "top" } } });
    must(ops.edit.undo(meta(ops, "undo")));
    const off = blockPath((o) => line(o, [[5, 15], [45, 15]]));
    const why = refused(engrave(off.ops, { sketch: off.path.feature, tool: V90, face: { step: off.block.feature, role: "top" } }), "BadParams");
    expect(why.what).toMatch(/curve l1 runs off face top at \(4\d(\.\d+)?, 15\) in the sketch/);
    expect(steps(off.ops)).toEqual([]);
  });

  // Value: protects=a second groove on a face the first one already cut: the face's outline is read with its edges in any
  // order and either way round (the first groove is a hole in it), so a curve on the face is not taken for one off it;
  // fails_when=the face's edges are joined in the order the kernel lists them; why_new=found recording the engrave
  // session; seam=engrave.ts facePolygons; no_claim=a curve crossing the first groove (it lies off the face there).
  it("engraves a face a groove already cuts", () => {
    const { ops, block, path } = blockPath((o) => {
      line(o, [[5, 5], [15, 5], [15, 25]]);
      must(o.sketch.circleCenter({ center: [28, 15], radius: 6 }, meta(o, "a ring")));
    });
    landed(must(engrave(ops, { sketch: path.feature, tool: V90, curves: ["l1", "l2"], face: { step: block.feature, role: "top" } })));
    landed(must(engrave(ops, { sketch: path.feature, tool: V90, curves: ["c1"], face: { step: block.feature, role: "top" } })));
    close(removed(ops), 30 * A + CONE * (1 + 1 / 4) - (W * W * 2) / 3 + A * 2 * Math.PI * 6);
  });

  // Value: protects=the refusals, each before anything lands: a bend tighter than the groove's half width (BadParams on
  // /tool naming the curve, the place and the radius it needs), a tool as deep as the body is thick, a curved face and a
  // sketch not parallel to the picked face (not ported / refused), unknown and construction curves, no body, and the
  // hostile numbers; fails_when=a refusal lands a step or a self-crossing sweep is cut; why_new=new command;
  // seam=cadops engravePathError, replay engraveInto/engrave; no_claim=hostile-params.test.ts's seeds.
  it("refuses what it cannot cut", () => {
    const tight = blockPath((o) => must(o.sketch.arcThreePoint({ start: [18.5, 15], end: [21.5, 15], through: [20, 16.5] }, meta(o, "a tight bow"))));
    const bend = refused(engrave(tight.ops, { sketch: tight.path.feature, tool: V90 }), "BadParams");
    expect(bend.context["pointer"]).toBe("/tool");
    expect(bend.context).toMatchObject({ curve: "a1", radius: expect.closeTo(1.5, 9), min_radius: expect.closeTo(2, 9) });
    expect(bend.what).toContain("curve a1 bends with a radius of 1.5 mm at (");
    // A narrower tool cuts it.
    landed(must(engrave(tight.ops, { sketch: tight.path.feature, tool: { shape: "v", angle: 60, depth: 1 } })));

    const deep = blockPath((o) => line(o, [[5, 15], [35, 15]]));
    const through = refused(engrave(deep.ops, { sketch: deep.path.feature, tool: { shape: "flat", diameter: 2, depth: 10 } }), "BadParams");
    expect(through.what).toContain("through `Block`, which is 10 mm thick below the face");
    for (const [k, v, pointer] of [
      ["tool", { shape: "v", angle: 5, depth: 1 }, "/tool/angle"],
      ["tool", { shape: "ball", depth: 1 }, "/tool/diameter"],
      ["tool", { shape: "flat", diameter: 2, depth: 0 }, "/tool/depth"],
      ["tool", { shape: "drill", diameter: 2, depth: 1 }, "/tool/shape"],
      ["tool", { shape: "flat", diameter: 2, depth: 1, angle: 90 }, "/tool/angle"],
      ["curves", [], "/curves"],
      ["curves", ["l1", "l1"], "/curves"],
      ["curves", ["nope"], "/curves/0"],
      ["targets", [], "/targets"],
      ["face", { step: deep.block.feature }, "/face"],
    ] as const) {
      expect(refused(engrave(deep.ops, { sketch: deep.path.feature, tool: V90, [k]: v }), "BadParams").context["pointer"]).toBe(pointer);
    }
    expect(steps(deep.ops)).toEqual([]);

    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "the can's sketch")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 20 }, meta(ops, "the can")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const can = must(ops.solid.extrude({ distance: 40, name: "Can" }, meta(ops, "the can")));
    const side = must(ops.sketch.create({ plane: { origin: [0, 20, 0], x_dir: [-1, 0, 0], y_dir: [0, 0, 1] }, name: "Side" } as never, meta(ops, "tangent to the wall"))).feature;
    line(ops, [[-5, 20], [5, 20]]);
    must(ops.sketch.finish({}, meta(ops, "done")));
    const wall = refused(engrave(ops, { sketch: side, tool: V90, face: { step: can.feature, role: "side:c1" } }), "BadParams");
    expect(wall.context["cause"]).toBe("not_ported");
    expect(wall.what).toMatch(/face side:c1 is curved: an engrave on a curved face .* is not ported yet/);
    const wrap = refused(engrave(ops, { sketch: side, tool: V90 }), "BadParams");
    expect(wrap.context["cause"]).toBe("not_ported");
    expect(wrap.what).toMatch(/tangent to a cylinder wall of Can/);
    const tilted = refused(engrave(ops, { sketch: side, tool: V90, face: { step: can.feature, role: "top" } }), "BadParams");
    expect(tilted.what).toContain("the sketch is not parallel to face top");
    expect(steps(ops)).toEqual([]);

    const guide = blockPath((o) => {
      line(o, [[5, 15], [35, 15]]);
      must(o.sketch.line({ points: [[5, 5], [35, 5]], construction: true }, meta(o, "a guide")));
    });
    expect(refused(engrave(guide.ops, { sketch: guide.path.feature, tool: V90, curves: ["l2"] }), "BadParams").what).toContain("a construction curve");
    // By default the construction line is left out: one groove.
    landed(must(engrave(guide.ops, { sketch: guide.path.feature, tool: V90 })));
    close(removed(guide.ops), A * 30 + CONE);

    const empty = new DesignOps(kernel, solver);
    const alone = must(empty.sketch.create({ plane: "XY" }, meta(empty, "a sketch"))).feature;
    line(empty, [[0, 0], [10, 0]]);
    must(empty.sketch.finish({}, meta(empty, "done")));
    refused(engrave(empty, { sketch: alone, tool: V90 }), "Disabled");
  });

  // Value: protects=a refusal names the command that was called: an unfinished sketch refuses solid.engrave and
  // solid.emboss under their own ids, and a picked face with another body's targets says "an engrave"; fails_when=the
  // shared checks (sketchError, embossFace) name solid.extrude or an emboss again; why_new=code review; seam=none;
  // no_claim=the resolve rebind of a lost face (it names the owner step's command the same way).
  it("names itself when it refuses a sketch or a face's targets", () => {
    const { ops, block, path } = blockPath((o) => line(o, [[5, 15], [35, 15]]));
    box(ops, { p0: [60, 0], p1: [70, 10], distance: 5, name: "Other" });
    const why = refused(engrave(ops, { sketch: path.feature, tool: V90, face: { step: block.feature, role: "top" }, targets: ["Other"] }), "BadParams");
    expect(why.what).toContain("an engrave on a face changes the face's body only");
    const open = blockPath((o) => line(o, [[5, 15], [35, 15]]));
    const finish = open.ops.getState().steps.filter((s) => s.command === "sketch.finish").at(-1)!;
    must(open.ops.retract(finish.stepId, meta(open.ops, "unfinish the path")));
    expect(refused(engrave(open.ops, { sketch: open.path.feature, tool: V90 }), "Disabled").context["id"]).toBe("solid.engrave");
    expect(refused(open.ops.execute("solid.emboss", { sketch: open.path.feature, depth: 1 }, meta(open.ops, "emboss")), "Disabled").context["id"]).toBe("solid.emboss");
  });

  // Value: protects=guide §10 and the rename rule for engrave: the step follows an amend of its sketch's geometry and of
  // its body's step, survives a rename of its body (bound by maker), its own amend (tool, curves) rebuilds or is refused
  // as the call is, and a fresh replay of the log builds the same body; fails_when=the memo key misses the sketch, the
  // target is bound by name, or the log lacks what a replay needs; why_new=new command; seam=cadops amendError/
  // amendDecision, replay engrave memo key, DesignOps.fromEntries; no_claim=resolve of a lost face (emboss's tests).
  it("follows amends and renames, and replays from the log", () => {
    const { ops, block, path } = blockPath((o) => {
      line(o, [[5, 15], [35, 15]]);
      line(o, [[5, 25], [35, 25]]);
    });
    const r = must(engrave(ops, { sketch: path.feature, tool: V90, curves: ["l1"], targets: ["Block"] }));
    landed(r);
    close(removed(ops), A * 30 + CONE);
    must(ops.amend(block.feature, { name: "Base" }, meta(ops, "rename")));
    expect(ops.getState().steps.find((s) => s.stepId === r.feature)!.status).toBe("ok");
    const removedFrom = (name: string, total: number) => total - volumeOf(ops, name);
    close(removedFrom("Base", BLOCK), A * 30 + CONE);
    must(ops.amend(r.feature, { curves: null }, meta(ops, "both lines")));
    close(removedFrom("Base", BLOCK), 2 * (A * 30 + CONE));
    must(ops.amend(r.feature, { tool: { shape: "flat", diameter: 2, depth: 1 } }, meta(ops, "a flat mill")));
    close(removedFrom("Base", BLOCK), 2 * (2 * 30 + Math.PI));
    expect(refused(ops.amend(r.feature, { tool: { shape: "flat", diameter: 2, depth: 0 } }, meta(ops, "no depth")), "BadParams").context["pointer"]).toBe("/tool/depth");
    must(ops.amend(block.feature, { distance: 20 }, meta(ops, "a taller block")));
    close(removedFrom("Base", 2 * BLOCK), 2 * (2 * 30 + Math.PI));
    const fresh = DesignOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.find((s) => s.stepId === r.feature)!.status).toBe("ok");
    close(volumeOf(fresh, "Base"), volumeOf(ops, "Base"));
  });
});

describe("NuoCAD's own commands", () => {
  // Value: protects=the own-command convention (porting guide §4): an own id is implemented, is no upstream id (neither
  // the catalogue overlay nor upstream's extracted command list has it, so a later pin that adds one is noticed), is
  // allowed in the docs, and describe_command gives its sentence and schema; fails_when=upstream adds solid.engrave (the
  // port must then follow it), or the schema stops reaching agents; why_new=first own command; seam=src/ops/own-commands.ts,
  // runtime describeCommand; no_claim=the schema's agreement with paramsError (hostile-params.test.ts).
  it("are implemented, not upstream's, allowed in the docs, and described with their schema", () => {
    const overlay = JSON.parse(fs.readFileSync("docs/cad-catalogue.overlay.json", "utf8")) as { entries: Record<string, unknown> };
    const upstream = fs.readFileSync("docs/generated/solidcraft-commands.json", "utf8");
    const allowed = fs.readFileSync("scripts/port-docs-allowlist.txt", "utf8").split("\n").map((l) => l.split(" ")[0]);
    for (const c of OWN_COMMANDS) {
      // By hand (cadops.ts KEYS), or a read of the registry.
      expect(COMMAND_IDS.has(c.id) || REGISTRY.get(c.id)?.own).toBe(true);
      expect(overlay.entries[c.id]).toBeUndefined();
      expect(upstream).not.toContain(`"${c.id}"`);
      expect(allowed).toContain(c.id);
      const d = describeCommand(c.id);
      expect(d.ok && d.value.summary).toBe(c.summary);
      if (c.paramsSchema) expect(d.ok && d.value.params).toEqual(c.paramsSchema);
      else expect(REGISTRY.has(c.id)).toBe(true);
    }
  });
});

describe("Kernel sweep and revolve", () => {
  // Value: protects=the generic seams later solid.sweep and solid.revolve build on: a square swept along an arc keeps its
  // up on the binormal (volume = area × arc length, Pappus), a quarter disc turned 360° about the axis is a hemisphere and
  // 90° a quarter of one with start and end caps, faces named side:<curve>, a section crossing the axis and a path bending
  // tighter than the section are KernelFailures; fails_when=the section is placed in the wrong frame, the mode frees the
  // binormal, or a self-crossing solid is returned; why_new=new kernel seams; seam=the kernel's sweep/revolve;
  // no_claim=paths of several pieces with corners (the caller unites pieces).
  it("sweeps a section along a path and turns one about an axis", () => {
    const frame = { origin: [0, 0, 0] as [number, number, number], xDir: [1, 0, 0] as [number, number, number], yDir: [0, 1, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
    const square = { segments: [
      { kind: "line" as const, from: [-1, -2] as [number, number], to: [1, -2] as [number, number], curveId: "floor" },
      { kind: "line" as const, from: [1, -2] as [number, number], to: [1, 0] as [number, number], curveId: "right" },
      { kind: "line" as const, from: [1, 0] as [number, number], to: [-1, 0] as [number, number], curveId: "top" },
      { kind: "line" as const, from: [-1, 0] as [number, number], to: [-1, -2] as [number, number], curveId: "left" },
    ] };
    const arc = { kind: "arc" as const, from: [10, 0] as [number, number], to: [-10, 0] as [number, number], center: [0, 0] as [number, number], mid: [0, 10] as [number, number], ccw: true, curveId: "a1" };
    const swept = kernel.take({ op: "sweep", section: square, path: { frame, segments: [arc] }, binormal: [0, 0, 1] });
    close(kernel.take({ op: "measure", body: swept.body }).volume_mm3!, 4 * 10 * Math.PI);
    expect(kernel.take({ op: "measure", body: swept.body }).bbox.min[2]).toBeCloseTo(-2, 9);
    expect(swept.topology.faces.map((f) => f.role).sort()).toEqual(["end", "side:floor", "side:left", "side:right", "side:top", "start"]);
    const tight = { ...arc, from: [0.5, 0] as [number, number], to: [-0.5, 0] as [number, number], mid: [0, 0.5] as [number, number] };
    expect(() => kernel.take({ op: "sweep", section: square, path: { frame, segments: [tight] }, binormal: [0, 0, 1] })).toThrow(/crosses itself/);

    const quarter = { segments: [
      { kind: "line" as const, from: [0, 0] as [number, number], to: [3, 0] as [number, number], curveId: "base" },
      { kind: "arc" as const, from: [3, 0] as [number, number], to: [0, 3] as [number, number], center: [0, 0] as [number, number], mid: [3 * Math.SQRT1_2, 3 * Math.SQRT1_2] as [number, number], ccw: true, curveId: "round" },
      { kind: "line" as const, from: [0, 3] as [number, number], to: [0, 0] as [number, number], curveId: "axis" },
    ] };
    const axis = { origin: [0, 0] as [number, number], direction: [0, 1] as [number, number] };
    const whole = kernel.take({ op: "revolve", section: quarter, frame, axis, angle: 360 });
    close(kernel.take({ op: "measure", body: whole.body }).volume_mm3!, (2 / 3) * Math.PI * 27);
    expect(whole.topology.faces.map((f) => f.role).sort()).toEqual(["side:base", "side:round"]);
    const part = kernel.take({ op: "revolve", section: quarter, frame, axis, angle: 90 });
    close(kernel.take({ op: "measure", body: part.body }).volume_mm3!, (2 / 3) * Math.PI * 27 / 4);
    expect(part.topology.faces.map((f) => f.role).sort()).toEqual(["end", "side:base", "side:round", "start"]);
    const across = { segments: [
      { kind: "line" as const, from: [-1, 0] as [number, number], to: [1, 0] as [number, number], curveId: "a" },
      { kind: "line" as const, from: [1, 0] as [number, number], to: [1, 1] as [number, number], curveId: "b" },
      { kind: "line" as const, from: [1, 1] as [number, number], to: [-1, 1] as [number, number], curveId: "c" },
      { kind: "line" as const, from: [-1, 1] as [number, number], to: [-1, 0] as [number, number], curveId: "d" },
    ] };
    expect(() => kernel.take({ op: "revolve", section: across, frame, axis, angle: 360 })).toThrow(/crosses the axis/);
  });
});

describe("solid.engrave follows a Break or Trim of a listed curve", () => {
  // Value: protects=a Break or Trim after the engrave of a curve it lists puts every piece in its list, as surface.extrude
  // follows them (upstream follow_split_curve, 53fceb367d; owner decision 2026-12-18 to extend it to NuoCAD's engrave),
  // so the groove keeps its whole run; undo and redo agree; fails_when=the engrave keeps only the piece that keeps the
  // id (a third of the groove after a Break); why_new=the owner's decision; seam=replay engrave (followSplits).
  // A 30 mm line along y = 15 with construction lines at x = 15 and 25, cut with a 90° V 2 deep: the half cones at the
  // inner ends of the pieces lie inside the neighbouring groove, so a Break leaves the volume as it was.
  const cuts = [
    ["break", "sketch.break", { curve: "l1", at: [20, 15] }, A * 30 + CONE],
    ["trim", "sketch.trim", { curve: "l1", at: [20, 15] }, A * 20 + 2 * CONE],
  ] as const;
  for (const [how, cut, params, want] of cuts) {
    it(`${how}: the groove follows every piece`, () => {
      const { ops, path } = blockPath((o) => {
        line(o, [[5, 15], [35, 15]]);
        for (const x of [15, 25]) must(o.sketch.line({ points: [[x, 5], [x, 25]], construction: true }, meta(o, `a construction line at x = ${x}`)));
      });
      landed(must(engrave(ops, { sketch: path.feature, curves: ["l1"], tool: V90 })));
      close(removed(ops), A * 30 + CONE);
      must(ops.sketch.edit({ sketch: path.feature }, meta(ops, "back into the path")));
      must(ops.execute(cut, structuredClone(params) as Record<string, unknown>, meta(ops, `${how} the line in the middle`)));
      must(ops.sketch.finish({}, meta(ops, "done again")));
      close(removed(ops), want);
      for (let i = 0; i < 3; i++) must(ops.undo(meta(ops, "back")));
      close(removed(ops), A * 30 + CONE);
      for (let i = 0; i < 3; i++) must(ops.redo(meta(ops, "again")));
      close(removed(ops), want);
    });
  }

  // Value: protects=an amend of the curves after a cut keeps the list it names, as upstream's stored list stands once a
  // later edit sets it; fails_when=Edit Engrave cuts the pieces the user left out (the whole 30 mm groove for a 10 mm
  // pick); why_new=Codex outside review of the b01cd951 port; seam=CadOps.splitsSeen and replay splitsAfter.
  it("an amend after a Break keeps the piece it names", () => {
    const { ops, path } = blockPath((o) => {
      line(o, [[5, 15], [35, 15]]);
      for (const x of [15, 25]) must(o.sketch.line({ points: [[x, 5], [x, 25]], construction: true }, meta(o, `a construction line at x = ${x}`)));
    });
    const r = must(engrave(ops, { sketch: path.feature, curves: ["l1"], tool: V90 }));
    must(ops.sketch.edit({ sketch: path.feature }, meta(ops, "back into the path")));
    must(ops.sketch.break({ curve: "l1", at: [20, 15] }, meta(ops, "break the line")));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    close(removed(ops), A * 30 + CONE);
    // The step's curves read as the cut left them (foldedSteps, as upstream's list rewritten at the cut), and Edit
    // Engrave's OK with them changes nothing: the cut is still followed, so taking the Break back keeps the groove.
    const shown = () => ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["curves"];
    expect(shown()).toEqual(["l1", "l4", "l5"]);
    must(ops.amend(r.feature, { curves: shown() as string[], tool: { ...V90, depth: 2 } }, meta(ops, "OK with the curves shown")));
    close(removed(ops), A * 30 + CONE);
    const brk = ops.getState().steps.find((s) => s.command === "sketch.break")!.stepId;
    must(ops.retract(brk, meta(ops, "take the Break back")));
    close(removed(ops), A * 30 + CONE);
    expect(shown()).toEqual(["l1"]);
    must(ops.undo(meta(ops, "the Break again")));
    must(ops.amend(r.feature, { curves: ["l1"] }, meta(ops, "only the first piece")));
    close(removed(ops), A * 10 + CONE);
    expect(shown()).toEqual(["l1"]);
  });

  // Value: protects=an engrave that fails because a piece it follows is gone still reads with the pieces in its list, so
  // Edit Engrave starts from them and the user takes the missing one out; fails_when=the failed step shows its list as
  // stored ([l1]) and an OK drops the surviving middle piece silently; why_new=fix-check review of the amend fix;
  // seam=replay engrave followedIn on its failure path.
  it("a failed engrave still lists the pieces it follows", () => {
    const { ops, path } = blockPath((o) => {
      line(o, [[5, 15], [35, 15]]);
      for (const x of [15, 25]) must(o.sketch.line({ points: [[x, 5], [x, 25]], construction: true }, meta(o, `a construction line at x = ${x}`)));
    });
    const r = must(engrave(ops, { sketch: path.feature, curves: ["l1"], tool: V90 }));
    must(ops.sketch.edit({ sketch: path.feature }, meta(ops, "back into the path")));
    must(ops.sketch.break({ curve: "l1", at: [20, 15] }, meta(ops, "break the line")));
    must(ops.sketch.delete({ entities: ["l5"] }, meta(ops, "the last piece goes")));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    expect(steps(ops)[0]!.status).toBe("failed");
    const shown = ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["curves"];
    expect(shown).toEqual(["l1", "l4", "l5"]);
    must(ops.amend(r.feature, { curves: ["l1", "l4"] }, meta(ops, "the pieces left")));
    close(removed(ops), A * 20 + CONE);
  });

  // Value: protects=an engrave that fails because its target is gone, not its curves, still reads with the pieces it
  // follows, so Edit Engrave neither shows the stored list nor drops a pick of the first piece as unchanged;
  // fails_when=the failure on the target path returns without followedIn and the step shows [l1]; why_new=Codex re-check
  // of the amend fix; seam=replay engrave's shown wrapper.
  it("an engrave whose target is gone still lists the pieces it follows", () => {
    const { ops, block, path } = blockPath((o) => {
      line(o, [[5, 15], [35, 15]]);
      for (const x of [15, 25]) must(o.sketch.line({ points: [[x, 5], [x, 25]], construction: true }, meta(o, `a construction line at x = ${x}`)));
    }, false);
    const r = must(engrave(ops, { sketch: path.feature, curves: ["l1"], tool: V90 }));
    must(ops.sketch.edit({ sketch: path.feature }, meta(ops, "back into the path")));
    must(ops.sketch.break({ curve: "l1", at: [20, 15] }, meta(ops, "break the line")));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    must(ops.retract(block.feature, meta(ops, "take the block back")));
    expect(steps(ops)[0]!.status).toBe("failed");
    expect(ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["curves"]).toEqual(["l1", "l4", "l5"]);
  });
});

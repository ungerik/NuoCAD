// The draft contract in spec/cad-api.ts against what PilotCadOps takes: a value typed by the spec is sent as it is. The
// type check (`bun run check`) is the first half of each test: a spec type that lacks an input the implementation takes
// does not compile here.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { SketchCreateParams } from "../spec/cad-api.js";
import { box, kernel, meta, must, solver } from "./support.js";

describe("spec/cad-api.ts SketchCreateParams", () => {
  // Value: protects=the spec's SketchCreateParams and PlaneRef name every form sketch.create takes since #27: a flat face
  // of a body built before (`plane: {face: {step, role}}` or `{face: {step, index}}`) and `flip` (true, "x" or "y") on
  // a plane; fails_when=the spec loses a form or the implementation stops taking one; why_new=#27 added them to the
  // implementation only; seam=spec types and cadops sketch.create; no_claim=sketch.redefine, which the spec does not type.
  it("types a sketch on a face and a flipped plane as sketch.create takes them", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    const onFace: SketchCreateParams = { plane: { face: { step: extrude.feature, role: "top" } }, name: "On top" };
    const top = must(ops.sketch.create(onFace, meta(ops, "a sketch on the top face")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const byIndex: SketchCreateParams = { plane: { face: { step: extrude.feature, index: extrude.faces!.find((f) => f.role === "top")!.index } } };
    const recorded = must(ops.sketch.create(byIndex, meta(ops, "the same face by its index")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const flipped: SketchCreateParams = { plane: "XY", flip: true };
    must(ops.sketch.create(flipped, meta(ops, "XY turned over")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const aboutY: SketchCreateParams = { plane: "XZ", flip: "y" };
    must(ops.sketch.create(aboutY, meta(ops, "XZ turned about y")));
    const steps = ops.foldedSteps();
    expect(steps.find((s) => s.stepId === top.feature)!.params["plane"]).toEqual({ face: { step: extrude.feature, role: "top" } });
    expect(steps.find((s) => s.stepId === recorded.feature)!.params["plane"]).toEqual({ face: { step: extrude.feature, role: "top" } });
    expect(steps.filter((s) => s.command === "sketch.create").map((s) => s.params["flip"])).toEqual([undefined, undefined, undefined, "x", "y"]);
  });
});

// A test extension (docs/plans/2026-11-22-mcp-library.md, "Testing": an extension fixture with a step, a read and an
// external command), defined as an extension defines its commands: with defineCommand and the schema builder of
// nuocad/sdk. Registration is per process, and vitest runs each test file in its own, so a file registers it once.

import { defineCommand, length, object, optional, number, text, type GeneratedStep } from "../src/lib/sdk.js";
import { registerExtension, registeredExtensions } from "../src/lib/index.js";

export const PLATE = "test.nuocad.plate/plate";
export const AREA = "test.nuocad.plate/area";
export const ANALYSE = "test.nuocad.plate/analyse";

/** A plate: a rectangle sketched on XY and extruded, from its width, depth and thickness. With `holes`, a second
 *  rectangle and extrude beside it (a step that comes and goes with a value). */
export const plateStep = defineCommand({
  id: PLATE,
  effects: "mutating",
  summary: "A rectangular plate from its width, depth and thickness, in mm.",
  params: object({ width: length("along X"), depth: length("along Y"), thickness: length("along Z"), lug: optional(length("a second, square block of this size beside the plate")) }),
  result: object({}),
  build(v): GeneratedStep[] {
    const steps: GeneratedStep[] = [
      { local: "sketch", command: "sketch.create", params: { plane: "XY" } },
      { local: "outline", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [v.width, v.depth] } },
      { local: "finish", command: "sketch.finish", params: {} },
      { local: "body", command: "solid.extrude", params: { distance: v.thickness, name: "Plate" } },
    ];
    if (v.lug !== undefined) {
      steps.push(
        { local: "lug-sketch", command: "sketch.create", params: { plane: "XY" } },
        { local: "lug-outline", command: "sketch.rectangle.two_point", params: { p0: [v.width + 10, 0], p1: [v.width + 10 + v.lug, v.lug] } },
        { local: "lug-finish", command: "sketch.finish", params: {} },
        { local: "lug-body", command: "solid.extrude", params: { distance: v.lug, name: "Lug" } },
      );
    }
    return steps;
  },
});

/** A read of the extension: a plate step's area, from its values. */
export const areaRead = defineCommand({
  id: AREA,
  effects: "read-only",
  summary: "A plate step's area from its values, in mm².",
  params: object({ step: text(200, "the plate step's id") }),
  result: object({ area_mm2: number() }),
  read(p, doc) {
    const step = doc.folded.steps.find((s) => s.stepId === p.step && s.command === PLATE);
    if (!step) return { ok: false, error: { code: "BadParams", what: `no plate step ${p.step}`, recovery: "name a plate step", sideEffects: "none", context: { pointer: "/step" } } };
    return { ok: true, value: { area_mm2: (step.params["width"] as number) * (step.params["depth"] as number) } };
  },
});

/** An external command: the host runs it (a stand-in for Studio's aerodynamic analysis). */
export const analyseExternal = defineCommand({
  id: ANALYSE,
  effects: "external",
  summary: "Analyse a plate outside the runtime.",
  params: object({ step: text(200, "the plate step's id"), load: optional(number("a load in N")) }),
  result: object({ stress: number() }),
});

/** Registers the fixture once in this process. */
export function registerFixture(): void {
  if (registeredExtensions().some((e) => e.id === "test.nuocad.plate")) return;
  registerExtension({ id: "test.nuocad.plate", version: "1.0.0", commands: [plateStep, areaRead, analyseExternal] });
}

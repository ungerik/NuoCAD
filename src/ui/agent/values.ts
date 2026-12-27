// The values of the design an agent can ask the user to set, and hears the user set (docs/plans/2026-12-18-agent-views.md,
// step V12): a feature's, by the params its window lists (featureDims.ts), and a sketch dimension's, whose step holds it as
// `value`, or under its role when a shape was drawn at typed sizes (`dimensions/width`). A value is addressed as {step,
// param}, with `param` as FEATURE_VALUES names it (`translate/0`).

import type { Snapshot, StepParams } from "../../runtime/protocol.js";
import { sketchNames } from "../../view/sketchNames.js";
import { featureList } from "../shell/features.js";
import { dimensionAmend } from "../sketch/SketchOverlay.js";
import { inputsOf } from "../viewport/featureDims.js";

export type ValueKind = "length" | "angle" | "number" | "count";

/** A value as its step holds it: a number (mm, degrees, plain), or an expression as `text`. */
export interface StepValue {
  readonly param: string;
  readonly label: string;
  readonly kind: ValueKind;
  readonly value: number | null;
  readonly text: string | null;
}

/** The steps that hold a sketch dimension's value, as `value`. */
const DIMENSIONS: ReadonlySet<string> = new Set(["sketch.dimension", "sketch.toggle_driven"]);
/** The step of a shape drawn at typed sizes, which holds its dimensions by role (`dimensions/width`). */
const DRAWN = "sketch.draw.dimensioned";

/** The values `step` holds, by param, as it holds them (a number or an expression's text). */
export function rawValues(step: Pick<StepParams, "command" | "params">): [param: string, value: number | string][] {
  const held = (v: unknown): v is number | string => typeof v === "number" || typeof v === "string";
  if (step.command === DRAWN) return Object.entries((step.params["dimensions"] ?? {}) as Record<string, unknown>).flatMap(([role, v]): [string, number | string][] => (held(v) ? [[`dimensions/${role}`, v]] : []));
  if (DIMENSIONS.has(step.command)) {
    const v = step.params["value"];
    return step.params["driven"] !== true && held(v) ? [["value", v]] : [];
  }
  return inputsOf(step).flatMap((v): [string, number | string][] => ((v.text ?? v.value) === null ? [] : [[v.key, (v.text ?? v.value)!]]));
}

/** The live step `id`, with what the user calls it: its feature's name, or its sketch's. */
export function namedStep(id: string, snap: Snapshot): { readonly step: StepParams; readonly name: string } | null {
  const step = snap.steps.find((s) => s.stepId === id && !s.retracted);
  if (!step || snap.state.steps.find((s) => s.stepId === id)?.status === "retracted") return null;
  const sketch = step.params["sketch"];
  const name = step.command.startsWith("sketch.") && typeof sketch === "string" ? sketchNames(snap).get(sketch) : featureList(snap).find((f) => f.step === id)?.name;
  return { step, name: name ?? step.command };
}

/** The values of `step` a person can set. A dimension that a later step set again has none: that step holds it. */
export function settableValues(step: StepParams, snap: Snapshot): StepValue[] {
  if (step.command !== DRAWN && !DIMENSIONS.has(step.command)) return inputsOf(step).map(({ key, ...v }) => ({ param: key, ...v }));
  const sketch = step.params["sketch"], made = snap.state.steps.find((s) => s.stepId === step.stepId)?.sketch?.created?.dimensions ?? [];
  if (typeof sketch !== "string") return [];
  // A typed sweep places no dimension; the rest were placed in the order of the roles (SketchOverlay.tsx dimensionAmend).
  return rawValues(step).filter(([param]) => param !== "dimensions/sweep").flatMap(([param, raw], i): StepValue[] => {
    const id = step.command === "sketch.toggle_driven" ? step.params["constraint"] : made[i];
    if (typeof id !== "string" || dimensionAmend(id, 0, sketch)?.stepId !== step.stepId) return [];
    const angle = snap.sketches.find((k) => k.stepId === sketch)?.constraints.find((c) => c.id === id)?.kind.kind === "angle";
    const role = param.split("/")[1], label = role === undefined ? "Dimension" : `${role[0]!.toUpperCase()}${role.slice(1).replaceAll("_", " ")}`;
    return [{ param, label, kind: angle ? "angle" : "length", value: typeof raw === "number" ? raw : null, text: typeof raw === "string" ? raw : null }];
  });
}

/** The params of an amend of `step` that sets `values`, by param. */
export function amendParams(step: StepParams, values: ReadonlyMap<string, number>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [param, value] of values) {
    const [name, part] = param.split("/") as [string, string?], held = out[name] ?? step.params[name];
    if (part === undefined) out[name] = value;
    else out[name] = Array.isArray(held) ? held.map((x, i) => (i === Number(part) ? value : x)) : { ...(held as object), [part]: value };
  }
  return out;
}

// Whole steps in a dialog's body field (upstream ui-egui selection.rs BODY_OR_FEATURE, dialogs.rs put_bodies_and_features and
// sel_feature_ids, #23780): a step clicked in the timeline or on its browser row stands for every body it has when the
// step taking them runs (src/ops/featureBodies.ts). The dialog holds the step's id, which no rename changes, and shows it
// by the name the timeline gives it.

import type { FeatureKey } from "../../log/stepOrder";
import { canHaveBodies } from "../../ops/featureBodies";
import type { Snapshot } from "../../runtime/protocol";
import { featureList } from "../shell/features";
import type { Sel } from "../store";

/** A step in a body field: its id, and its name when it was picked. */
export interface StepPick {
  readonly step: string;
  readonly label: string;
}

/** The step's name as the timeline shows it, its command when it has no row there (a generated step), null when the
 *  design has no such step. */
export function stepName(snap: Snapshot | null | undefined, step: string): string | null {
  if (!snap) return null;
  return featureList(snap).find((f) => f.step === step)?.name ?? snap.steps.find((s) => s.stepId === step && !s.retracted)?.command ?? null;
}

/** The steps a command's params list under `key`, as an edit dialog shows them; none when it lists none. */
export function stepPicks(params: Readonly<Record<string, unknown>>, key: FeatureKey, snap?: Snapshot | null): { features?: readonly StepPick[] } {
  const ids = params[key];
  return Array.isArray(ids) && ids.length ? { features: ids.map((id) => ({ step: String(id), label: stepName(snap, String(id)) ?? "a deleted step" })) } : {};
}

/** The step ids of a field's steps under `key`, as the command takes them; nothing when it has none, and for the edit of a
 *  step (`editing`) null once they were taken out, which removes the key (DocumentLog.fold). */
export function stepParams(features: readonly StepPick[] | undefined, key: FeatureKey, editing?: string): Record<string, string[] | null> {
  return features?.length ? { [key]: features.map((f) => f.step) } : features && editing !== undefined ? { [key]: null } : {};
}

/** A body field in words: its bodies by name, then "all of <step>" for each step; empty when nothing is in it. */
export function fieldBodies(bodies: readonly string[], features: readonly StepPick[] | undefined): string {
  return [...bodies, ...(features ?? []).map((f) => `all of ${f.label}`)].join(", ");
}

/** The steps selected in the timeline or the browser that have bodies: what a dialog that takes whole steps opens with. */
export function selectedSteps(selection: readonly Sel[], snap: Snapshot | null): readonly StepPick[] {
  return selection.flatMap((x) => {
    const step = x.kind === "feature" ? snap?.steps.find((s) => s.stepId === x.step && !s.retracted) : undefined;
    return step && canHaveBodies(step.command) ? [{ step: step.stepId, label: stepName(snap, step.stepId)! }] : [];
  });
}

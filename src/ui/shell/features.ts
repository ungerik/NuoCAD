// Features as the timeline and the browser list them (ui-egui timeline.rs:40-128): upstream's timeline holds one
// Sketch feature per sketch, while NuoCAD's log holds sketch.create, the geometry ops and sketch.finish as separate
// steps, so those are folded into the sketch.create step's item.

import type { StepStatus } from "../../ops/replay";
import type { Snapshot } from "../../runtime/protocol";

export interface FeatureItem {
  readonly step: string;
  readonly command: string;
  readonly name: string;
  readonly icon: string;
  readonly status: StepStatus;
  readonly error?: string;
  readonly intent: string;
}

/** Timeline icons by command (timeline.rs:40-115 by FeatureKind). */
const ICON: Record<string, string> = { "sketch.create": "sketch", "solid.extrude": "extrude", "solid.fillet": "fillet", "solid.combine": "combine", "solid.emboss": "emboss", "solid.engrave": "engrave" };
const KIND: Record<string, string> = { "sketch.create": "Sketch", "solid.extrude": "Extrude", "solid.fillet": "Fillet", "solid.combine": "Combine", "solid.emboss": "Emboss", "solid.engrave": "Engrave" };

/** The browser's Features folder: the features other than sketches, which have their own folder (browser/features.rs,
 *  upstream #3584); the folder is shown only when there are any. */
export function featureFolder(snap: Snapshot): FeatureItem[] {
  return featureList(snap).filter((f) => f.command !== "sketch.create");
}

export function featureList(snap: Snapshot): FeatureItem[] {
  const status = new Map(snap.state.steps.map((s) => [s.stepId, s]));
  const counts = new Map<string, number>();
  const out: FeatureItem[] = [];
  for (const s of snap.steps) {
    if (s.retracted || !(s.command in ICON)) continue;
    const st = status.get(s.stepId);
    const kind = KIND[s.command]!;
    const n = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, n);
    // A sketch is broken when any of its own steps is: the finish carries the solve.
    let worst: StepStatus = st?.status ?? "ok";
    let error = st?.error;
    if (s.command === "sketch.create") {
      for (const own of snap.steps) {
        if (own.params["sketch"] !== s.stepId || own.retracted || own.command === "solid.extrude") continue;
        const o = status.get(own.stepId);
        if (o && o.status !== "ok" && o.status !== "retracted") (worst = o.status), (error = o.error);
      }
    }
    const name = `${kind}${n}`;
    out.push({ step: s.stepId, command: s.command, name, icon: ICON[s.command]!, status: worst, ...(error ? { error } : {}), intent: s.intent });
  }
  return out;
}

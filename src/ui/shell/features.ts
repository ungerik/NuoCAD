// Features as the timeline and the browser list them (ui-egui timeline.rs:40-128): upstream's timeline holds one
// Sketch feature per sketch, while NuoCAD's log holds sketch.create, the geometry ops and sketch.finish as separate
// steps, so those are folded into the sketch.create step's item. A sketch shows by its name, as upstream's rows show
// a feature's stored name (browser.rs, timeline.rs: `feature.name`): the one its sketch.create step was given (a traced
// "Canvas1 sketch", a renamed one), else Sketch<n> by its place among the sketches, as the core names it
// (cadops.ts inspectOf). References never go by this name: they hold the sketch's step id.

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
  readonly component?: string;
}

/** Timeline icons by command (timeline.rs:40-115 by FeatureKind). */
const ICON: Record<string, string> = { "sketch.create": "sketch", "solid.extrude": "extrude", "solid.fillet": "fillet", "solid.combine": "combine", "solid.emboss": "emboss", "solid.engrave": "engrave", "solid.hole": "hole", "surface.extrude": "surface_extrude", "surface.thicken": "surface_thicken", "file.import_body": "import" };
/** Feature names by command: upstream's type names (document.rs type_name), numbered per kind. */
const KIND: Record<string, string> = { "sketch.create": "Sketch", "solid.extrude": "Extrude", "solid.fillet": "Fillet", "solid.combine": "Combine", "solid.emboss": "Emboss", "solid.engrave": "Engrave", "solid.hole": "Hole", "surface.extrude": "SurfaceExtrude", "surface.thicken": "Thicken", "file.import_body": "Import" };

/** The browser's Features folder: the features other than sketches, which have their own folder (browser/features.rs,
 *  upstream #3584); the folder is shown only when there are any. */
export function featureFolder(snap: Snapshot): FeatureItem[] {
  return featureList(snap).filter((f) => f.command !== "sketch.create");
}

/** Each sketch's name by its sketch.create step id: the name the step was given, else Sketch<n> by its place among the
 *  sketches. */
export function sketchNames(snap: Pick<Snapshot, "steps" | "sketches">): Map<string, string> {
  const given = new Map<string, string>();
  for (const s of snap.steps) if (s.command === "sketch.create" && typeof s.params["name"] === "string") given.set(s.stepId, s.params["name"]);
  return new Map(snap.sketches.map((k, i) => [k.stepId, given.get(k.stepId) ?? `Sketch${i + 1}`]));
}

/** A sketch's name as the browser and timeline show it, or null when it is no sketch of the snapshot. */
export function sketchName(snap: Pick<Snapshot, "steps" | "sketches">, stepId: string): string | null {
  return sketchNames(snap).get(stepId) ?? null;
}

export function featureList(snap: Snapshot): FeatureItem[] {
  const sketches = sketchNames(snap);
  const status = new Map(snap.state.steps.map((s) => [s.stepId, s]));
  const counts = new Map<string, number>();
  const out: FeatureItem[] = [];
  for (const s of snap.steps) {
    if (s.retracted || !(s.command in ICON)) continue;
    const st = status.get(s.stepId);
    const kind = KIND[s.command]!;
    const n = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, n);
    // A sketch is broken when any of its own steps is: the finish carries the solve. A step with an item of its own (an
    // extrude or a surface extrude that reads the sketch) shows its status there.
    let worst: StepStatus = st?.status ?? "ok";
    let error = st?.error;
    if (s.command === "sketch.create") {
      for (const own of snap.steps) {
        if (own.params["sketch"] !== s.stepId || own.retracted || own.command in ICON) continue;
        const o = status.get(own.stepId);
        if (o && o.status !== "ok" && o.status !== "retracted") (worst = o.status), (error = o.error);
      }
    }
    const name = (s.command === "sketch.create" ? sketches.get(s.stepId) : undefined) ?? `${kind}${n}`;
    out.push({ step: s.stepId, command: s.command, name, icon: ICON[s.command]!, status: worst, ...(error ? { error } : {}), intent: s.intent, ...(s.component ? { component: s.component } : {}) });
  }
  return out;
}

/** The bodies the features of `steps` made, as V on their Features rows shows and hides them (context_menu.rs
 *  toggle_visibility, upstream dd4a40b25c, #31675: session.feature_bodies, a body standing for the feature that last
 *  built it, as upstream's `feature`). Sketches have their own visibility and make no body. */
export function bodiesMadeBy(snap: Pick<Snapshot, "state" | "steps">, steps: readonly string[]): string[] {
  const features = new Set(steps.filter((id) => snap.steps.some((s) => s.stepId === id && s.command !== "sketch.create" && !s.retracted)));
  return snap.state.bodies.filter((b) => features.has(b.step)).map((b) => b.name);
}

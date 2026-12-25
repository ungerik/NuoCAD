// The features a pattern dialog has picked (Object Type Features): a row of the browser's Features or a step of the
// timeline, a click on a face for the feature that made it (upstream ui-egui timeline.rs pick_feature_into_dialog,
// dialogs.rs switch_pattern_to_features and feature_of_face, at solidcraft 0b976da3).

import type { BodyView, Snapshot } from "../../runtime/protocol";
import { featureRefusal } from "../../ops/bodyPattern";
import { PLANE_COMMANDS } from "../../ops/constructplane";
import { featureList } from "../shell/features";
import { useStore, type Dialog, type Sel } from "../store";
import type { SolidPatternState } from "./solidPattern";

/** A feature picked, by its step, and what the timeline calls it. */
export interface FeaturePick {
  readonly step: string;
  readonly label: string;
}

/** The features of steps `ids`, a step without a row of its own by its id. */
export function featurePicks(ids: readonly string[], snap: Snapshot | null | undefined): FeaturePick[] {
  const names = new Map(snap ? featureList(snap).map((f) => [f.step, f.name]) : []);
  return ids.map((step) => ({ step, label: names.get(step) ?? step }));
}

/** The steps selected that a pattern can copy, as a fresh dialog picks them. */
export const selectedFeatures = (selection: readonly Sel[], snap: Snapshot): FeaturePick[] => featurePicks(selection.flatMap((x) => (x.kind === "feature" && refusalOf(x.step, snap) === null ? [x.step] : [])), snap);

/** Why a pattern (the one of step `editing`) cannot copy step `id`, or null. */
function refusalOf(id: string, snap: Snapshot, editing?: string): string | null {
  const rows = featureList(snap), at = rows.findIndex((f) => f.step === id), step = snap.steps.find((s) => s.stepId === id);
  if (at < 0 || !step) return "an imported body has no features: choose Faces for one of its holes, pockets or bosses, or Bodies for all of it";
  if (step.command === "sketch.create") return "pick bodies or features: a sketch is neither. Repeat its curves with the sketch's own Pattern, or extrude it first";
  if (id === editing) return "that is the pattern being edited";
  const own = editing === undefined ? -1 : rows.findIndex((f) => f.step === editing);
  if (own >= 0 && at > own) return `\`${rows[at]!.name}\` comes after the pattern being edited: a pattern copies the features before it`;
  return featureRefusal(rows[at]!.name, step.command, step.params);
}

/** The step that made a face: the one its role starts with, after the maker of its body (`<maker>:<step>:side`, a
 *  pattern's copy `<maker>:<pattern>~3:…`), else the one that made the body. */
export function featureOfFace(body: BodyView, index: number, snap: Pick<Snapshot, "steps">): string | null {
  const ref = body.faces[index]?.ref;
  if (!ref) return null;
  const maker = body.maker.split("~")[0]!, role = ref.role ?? "";
  const own = role.startsWith(`${body.maker}:`) ? role.slice(body.maker.length + 1) : role;
  return snap.steps.find((s) => !s.retracted && (own.startsWith(`${s.stepId}:`) || own.startsWith(`${s.stepId}~`)))?.stepId ?? maker;
}

/** Whether the open dialog takes features from a click on the model now. */
export const takesFeatures = (d: Dialog | null): boolean => d?.kind === "solidPattern" && d.active === "objects" && d.objects === "features";

/** Puts step `id` into the open pattern dialog; false when it takes no feature now. A dialog picking bodies turns to
 *  features. Clicked in a list, a step stays picked until it is clicked with Ctrl or Cmd (`toggle`). */
export function pickFeature(id: string, toggle: boolean): boolean {
  const s = useStore.getState(), d = s.dialog, snap = s.snapshot;
  if (d?.kind !== "solidPattern" || d.active !== "objects" || !snap) return false;
  if (d.objects === "faces" || (d.objects === "bodies" && d.editing !== undefined)) return false;
  if (PLANE_COMMANDS.has(snap.steps.find((x) => x.stepId === id)?.command ?? "")) return false;
  const refused = refusalOf(id, snap, d.editing);
  if (refused) return s.say(`Pattern: ${refused}`, true), true;
  const has = d.features.some((f) => f.step === id);
  s.patchDialog({ objects: "features", features: has ? (toggle ? d.features.filter((f) => f.step !== id) : d.features) : [...d.features, ...featurePicks([id], snap)] });
  return true;
}

/** The faces the picked features made, lit as a selection. */
export function litFeatures(d: SolidPatternState, snap: Pick<Snapshot, "steps"> | null | undefined, bodies: readonly BodyView[]): Sel[] {
  const picked = new Set(d.features.map((f) => f.step));
  if (!snap || !picked.size) return [];
  return bodies.flatMap((b) => b.faces.flatMap((_, k) => (picked.has(featureOfFace(b, k, snap) ?? "") ? [{ kind: "face" as const, body: b.name, index: k }] : [])));
}

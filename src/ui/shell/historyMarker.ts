// The history marker as the app shows and moves it (upstream's timeline.rs, at solidcraft ca999a7d): every move is a
// command of the registry (src/ops/commands/marker.ts), so it is the same one agents see and move.

import type { RolledBack } from "../../ops/rolledBack";
import type { Snapshot } from "../../runtime/protocol";
import { useStore } from "../store";
import type { FeatureItem } from "./features";

/** The feature a row stands for: an extension's generated step has a row of its own, and its owner is the feature. */
const featureOf = (step: string): string => useStore.getState().snapshot?.steps.find((s) => s.stepId === step)?.owner ?? step;

/** How many rows are in front of the marker. */
export function markerSlot(items: readonly FeatureItem[]): number {
  const at = items.findIndex((f) => f.rolledBack);
  return at < 0 ? items.length : at;
}

/** The features of the rows behind the marker, each once. */
export const behindMarker = (items: readonly FeatureItem[]): string[] => [...new Set(items.filter((f) => f.rolledBack).map((f) => featureOf(f.step)))];

export const leftOut = (r: RolledBack): string => {
  const n = r.feature_count - r.position;
  return `${n} of ${r.feature_count} feature${r.feature_count === 1 ? "" : "s"} ${n === 1 ? "is" : "are"} left out`;
};

export type MarkerMove = "timeline.step_back" | "timeline.step_forward" | "timeline.roll_to_start" | "timeline.roll_to_end";

/** Moves the marker, and says where it stands and which features came back without being built. */
async function roll(id: string, params: Record<string, unknown>, intent: string): Promise<boolean> {
  const r = await useStore.getState().mutate({ op: "execute", id, params }, intent);
  if (!r.ok) return false;
  const s = useStore.getState(), at = s.snapshot?.state.rolledBack;
  const failing = ((r.result as { failing?: readonly { name: string; error: string }[] }).failing ?? []).slice();
  const where = at ? `History rolled back to ${at.after ? at.after.name : "the start"}: ${leftOut(at)}` : "History rolled forward to the end";
  s.say(failing.length ? `${where}. Not built: ${failing.slice(0, 3).map((f) => `${f.name} (${f.error})`).join("; ")}${failing.length > 3 ? `; and ${failing.length - 3} more` : ""}` : where, failing.length > 0);
  return true;
}

const MOVES: Record<MarkerMove, string> = { "timeline.step_back": "step back one feature", "timeline.step_forward": "step forward one feature", "timeline.roll_to_start": "roll the history back to the start", "timeline.roll_to_end": "roll the history forward to the end" };
export const moveMarker = (id: MarkerMove): Promise<boolean> => roll(id, {}, MOVES[id]);

/** Rolls to just after the row's feature. */
export const rollTo = (f: Pick<FeatureItem, "step" | "name">): Promise<boolean> => roll("timeline.rollback", { feature: featureOf(f.step) }, `roll the history to ${f.name}`);

/** Puts the marker in front of row `slot` of `items`. */
export function rollToSlot(items: readonly FeatureItem[], slot: number): Promise<boolean> {
  return slot <= 0 ? moveMarker("timeline.roll_to_start") : slot >= items.length ? moveMarker("timeline.roll_to_end") : rollTo(items[slot - 1]!);
}

/** Why the marker can't move now, or null. */
export const markerHeld = (snap: Snapshot | null): string | null => (snap?.state.activeSketch ? "finish the sketch first" : null);

// What a pick in the view, the browser or the timeline becomes in Offset Plane and Plane at Angle (planes.ts holds the
// dialogs): the value the command takes, in the dialog's active input.

import type { Snapshot } from "../../runtime/protocol";
import { modelRef } from "../sketch/reference";
import { sketchName } from "../shell/features";
import { useStore, type Dialog, type Sel } from "../store";
import { newAnglePlane, newOffsetPlane, putPick, type PlaneDialogState, type PlanePick } from "./planes";

type Input = "base" | "through" | "axis" | "pivot";
/** What a click in the view may pick for each input. Sketch lines and points are looked for beside these. */
export const ACCEPTS: Readonly<Record<Input, readonly Sel["kind"][]>> = {
  base: ["plane", "cplane", "face"],
  axis: ["edge", "face"],
  through: ["vertex"],
  pivot: ["vertex"],
};

/** The pick `sel` makes in `input`, a refusal when it has no reference yet, or null when the input does not take it. */
export function planePickOf(sel: Sel, input: Input, snap: Snapshot | null = useStore.getState().snapshot): PlanePick | { readonly refused: string } | null {
  if (input === "base") {
    if (sel.kind === "plane") return { ref: sel.name, label: `${sel.name} plane` };
    // A plane's timeline item stands for the plane, a sketch's row or item for the plane it is on.
    if (sel.kind === "cplane" || sel.kind === "feature") {
      const name = snap?.planes?.find((p) => p.id === sel.step)?.name;
      if (name) return { ref: sel.step, label: name };
    }
    if (sel.kind === "sketch" || sel.kind === "feature") {
      const name = snap && sketchName(snap, sel.step);
      return name ? { ref: { sketch: sel.step }, label: name } : null;
    }
  }
  if (input === "axis" && sel.kind === "axis") return { ref: sel.name, label: `${sel.name} axis` };
  if (!ACCEPTS[input].includes(sel.kind) || (sel.kind !== "face" && sel.kind !== "edge" && sel.kind !== "vertex")) return null;
  return modelRef(sel);
}

/** What `sel` clicked while the dialog `d` is open changes in it: its active input's pick. A plane at an angle goes on
 *  to its axis once it has a plane. Null when the input does not take it. */
export function planeDialogPatch(d: PlaneDialogState, sel: Sel): Partial<Dialog> | { readonly refused: string } | null {
  // Plane at Angle takes a sketch's plane from Offset Plane only (construct.plane.at_angle's base).
  const pick = planePickOf(sel, d.active);
  if (pick && d.kind === "anglePlane" && d.active === "base" && typeof pick === "object" && "ref" in pick && isSketchRef(pick.ref)) return { refused: "Plane at Angle: pick a plane or a flat face (Offset Plane with 0 mm makes a sketch's plane)" };
  return pick && !("refused" in pick) ? putPick(d, pick) : pick;
}

const isSketchRef = (v: unknown) => typeof v === "object" && v !== null && "sketch" in v;

/** What is selected when Offset Plane or Plane at Angle starts becomes its inputs (dialogs.rs take_preselection). */
export function planePreselection(kind: PlaneDialogState["kind"], selection: readonly Sel[]): PlaneDialogState {
  const first = (input: Input): PlanePick | undefined => {
    for (const x of selection) {
      const p = planePickOf(x, input);
      if (p && !("refused" in p) && !(kind === "anglePlane" && isSketchRef(p.ref))) return p;
    }
    return undefined;
  };
  const through = first("through");
  const axis = kind === "anglePlane" ? first("axis") : undefined;
  // One face alone is the plane, not the axis: a face is an axis only beside a plane picked before it.
  const base = first("base");
  const isBase = axis && base && JSON.stringify(axis.ref) === JSON.stringify(base.ref);
  if (kind === "offsetPlane") return newOffsetPlane({ ...(base ? { base } : {}), ...(through ? { through } : {}) });
  return newAnglePlane({ ...(base ? { base } : {}), ...(axis && !isBase ? { axis, active: "axis" } : {}) });
}

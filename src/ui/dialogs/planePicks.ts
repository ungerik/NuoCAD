// What a pick in the view, the browser or the timeline becomes in the dialogs of the construction planes, axes and points
// (planes.ts and datums.ts hold them): the value the command takes, in the dialog's active input.

import { applyPoint } from "../../geom/placement";
import type { Vec3 } from "../../kernel/types";
import { isObj } from "../../view/names";
import { resolveRef } from "../../view/refs";
import type { AutoCommand, DatumCommand } from "../../ops/construct";
import type { BodyView, Snapshot } from "../../runtime/protocol";
import { modelRef } from "../sketch/reference";
import { sketchName } from "../shell/features";
import { useStore, type Dialog, type Sel } from "../store";
import { datumInputs, fits, NEED_ACCEPTS, newDatum, putDatumPick, sketchTakes, type DatumDialogState, type DatumInput } from "./datums";
import { dialogComponent, pickFrames } from "./frames";
import { newAnglePlane, newOffsetPlane, putPick, type MeasuredPlaneState, type PlaneDialogState, type PlanePick } from "./planes";

type Input = "base" | "through" | "axis" | "pivot";
type Refused = { readonly refused: string };
/** What a click in the view may pick for each input. Sketch lines and points are looked for beside these. */
const ACCEPTS: Readonly<Record<Input, readonly Sel["kind"][]>> = {
  base: ["plane", "cplane", "face"],
  axis: ["edge", "face", "caxis"],
  through: NEED_ACCEPTS.point,
  pivot: NEED_ACCEPTS.point,
};

const activeInput = (d: DatumDialogState): DatumInput => datumInputs(d.command).find((x) => x.key === d.active)!;

/** What a click in the view may pick for the dialog's active input. */
export function dialogAccepts(d: PlaneDialogState): readonly Sel["kind"][] {
  if (d.kind !== "datum") return ACCEPTS[d.active];
  // A plane touches a round face, never another plane.
  return d.command === "construct.plane.tangent" && d.active === "face" ? ["face"] : NEED_ACCEPTS[activeInput(d).need];
}

/** What a click on a sketch may pick for the dialog's active input. */
export function dialogSketchTakes(d: PlaneDialogState): ReturnType<typeof sketchTakes> {
  if (d.kind === "datum") return sketchTakes(d.command, activeInput(d).need);
  return d.active === "base" ? [] : d.active === "axis" ? ["line"] : ["point", "circle"];
}

/** The dialog waits for a plane: the origin planes show, and planes are drawn and picked through the bodies. */
export function choosesPlane(d: PlaneDialogState): boolean {
  return dialogAccepts(d).includes("cplane");
}

/** Whether a picked face is flat or round, a picked edge straight or round, as the design shown has it. */
export function shapeOf(ref: unknown): "flat" | "round" | "straight" | null {
  if (!isObj(ref) || !(isObj(ref["face"]) || isObj(ref["edge"]))) return null;
  const s = useStore.getState(), found = resolveRef(ref, s)[0];
  const body = found && "body" in found ? s.snapshot?.bodies.find((b) => b.name === found.body) : undefined;
  return found && body && (found.kind === "face" || found.kind === "edge") ? shapeAt(body, found.kind, found.index) : null;
}

function shapeAt(body: BodyView, kind: "face" | "edge", index: number): "flat" | "round" | "straight" | null {
  if (kind === "face") return body.faces[index]?.flat ? "flat" : body.faces[index]?.curved ? "round" : null;
  const edge = useStore.getState().meshes.get(body.meshId)?.edges[index];
  return edge ? (edge.count === 2 ? "straight" : "round") : null;
}

/** Whether the active input takes the face or edge: a point needs a round edge, a line no flat face. What it does not
 *  take is not lit and not picked. */
export function dialogTakes(d: PlaneDialogState, body: BodyView, kind: "face" | "edge", index: number): boolean {
  const shape = shapeAt(body, kind, index);
  if (d.kind !== "datum") return d.active === "through" || d.active === "pivot" ? fits({ [kind]: { step: body.maker, role: "x" } }, "point", () => shape) : !(kind === "face" && d.active === "axis" && shape === "flat");
  if (d.command === "construct.plane.tangent" && d.active === "face" && shape === "flat") return false;
  return fits({ [kind]: { step: body.maker, role: "x" } }, activeInput(d).need, () => shape);
}

const named = (list: readonly { readonly id: string; readonly name: string }[] | undefined, step: string) => list?.find((x) => x.id === step)?.name;

/** The pick `sel` makes in `input` of Offset Plane or Plane at Angle, a refusal when it has no reference yet, or null
 *  when the input does not take it. */
export function planePickOf(sel: Sel, input: Input, snap: Snapshot | null = useStore.getState().snapshot): PlanePick | Refused | null {
  if (input === "base") {
    if (sel.kind === "plane") return { ref: sel.name, label: `${sel.name} plane` };
    // A plane's timeline item stands for the plane, a sketch's row or item for the plane it is on.
    if (sel.kind === "cplane" || sel.kind === "feature") {
      const name = named(snap?.planes, sel.step);
      if (name) return { ref: sel.step, label: name };
    }
    if (sel.kind === "sketch" || sel.kind === "feature") {
      const name = snap && sketchName(snap, sel.step);
      return name ? { ref: { sketch: sel.step }, label: name } : null;
    }
  } else if (input === "axis") {
    if (sel.kind === "axis") return { ref: sel.name, label: `${sel.name} axis` };
    if (sel.kind === "caxis" || sel.kind === "feature") {
      const name = named(snap?.axes, sel.step);
      return name ? { ref: sel.step, label: name } : null;
    }
  } else {
    if (sel.kind === "origin") return ORIGIN_PICK;
    if (sel.kind === "cpoint" || sel.kind === "feature") {
      const name = named(snap?.points, sel.step);
      return name ? { ref: { construct_point: sel.step }, label: name } : null;
    }
  }
  if (!ACCEPTS[input].includes(sel.kind)) return null;
  const pick = bodyPick(sel);
  // A point is a corner, or the centre of something round.
  return pick && "ref" in pick && (input === "through" || input === "pivot") && !fits(pick.ref, "point", shapeOf) ? null : pick;
}

const ORIGIN_PICK: PlanePick = { ref: { point: [0, 0, 0] }, label: "origin" };
const bodyPick = (sel: Sel): PlanePick | Refused | null => (sel.kind === "face" || sel.kind === "edge" || sel.kind === "vertex" ? modelRef(sel) : null);

/** `sel` as the other construction commands name it, whatever it is; a refusal where it has no reference yet, null where
 *  nothing is built from it. */
function geoPickOf(sel: Sel, snap: Snapshot | null): PlanePick | Refused | null {
  switch (sel.kind) {
    case "plane": return { ref: { plane: sel.name }, label: `${sel.name} plane` };
    case "axis": return { ref: { axis: sel.name }, label: `${sel.name} axis` };
    case "origin": return ORIGIN_PICK;
    case "cplane": case "caxis": case "cpoint": case "feature": case "sketch": {
      const plane = named(snap?.planes, sel.step), axis = named(snap?.axes, sel.step), point = named(snap?.points, sel.step);
      if (plane) return { ref: { plane: sel.step }, label: plane };
      if (axis) return { ref: { axis: sel.step }, label: axis };
      if (point) return { ref: { construct_point: sel.step }, label: point };
      const sketch = snap && sketchName(snap, sel.step);
      return sketch ? { ref: { sketch: sel.step }, label: sketch } : null;
    }
    default: return bodyPick(sel);
  }
}

/** Where on `body` a click in the view landed: `placement` is the place of its component it was clicked in. */
export interface ClickedAt {
  readonly point: Vec3;
  readonly placement?: number | undefined;
}

/** What `sel` clicked while the dialog `d` is open changes in it: its active input's pick. A plane at an angle goes on
 *  to its axis once it has a plane. Null when the input does not take it. */
export function planeDialogPatch(d: PlaneDialogState, sel: Sel, at?: ClickedAt): Partial<Dialog> | Refused | null {
  if (d.kind === "datum") {
    const snap = useStore.getState().snapshot, input = activeInput(d);
    const pick = geoPickOf(sel, snap);
    if (!pick || "refused" in pick) return pick;
    if (!fits(pick.ref, input.need, shapeOf) || (d.command === "construct.plane.tangent" && input.key === "face" && sel.kind !== "face")) return null;
    const clicked = at && snap && sel.kind === "face" ? inDialog(snap, d, sel.body, at) : undefined;
    return putDatumPick(d, clicked ? { ...pick, at: clicked } : pick, shapeOf);
  }
  // Plane at Angle takes a sketch's plane from Offset Plane only (construct.plane.at_angle's base).
  const pick = planePickOf(sel, d.active);
  if (pick && d.kind === "anglePlane" && d.active === "base" && "ref" in pick && isSketchRef(pick.ref)) return { refused: "Plane at Angle: pick a plane or a flat face (Offset Plane with 0 mm makes a sketch's plane)" };
  return pick && !("refused" in pick) ? putPick(d, pick) : pick;
}

/** A sketch's line, curve or point in the dialog's active input (viewport/planePick.ts finds it). */
export const sketchPatch = (d: PlaneDialogState, pick: PlanePick): Partial<Dialog> => (d.kind === "datum" ? putDatumPick(d, pick, shapeOf) : putPick(d, pick));

/** A point clicked on a body, in the coordinates of the component the dialog's step is in. */
function inDialog(snap: Snapshot, d: DatumDialogState, name: string, at: ClickedAt): Vec3 | undefined {
  const body = snap.bodies.find((b) => b.name === name && b.placement === at.placement);
  return body && (applyPoint(pickFrames(snap, body, dialogComponent(snap, d.editing)).read, at.point) as Vec3);
}

const isSketchRef = (v: unknown) => typeof v === "object" && v !== null && "sketch" in v;

/** What is selected when Offset Plane or Plane at Angle starts becomes its inputs (dialogs.rs take_preselection). */
export function planePreselection(kind: MeasuredPlaneState["kind"], selection: readonly Sel[]): MeasuredPlaneState {
  const first = (input: Input, but?: PlanePick, among = selection): PlanePick | undefined => {
    for (const x of among) {
      const p = planePickOf(x, input);
      if (p && !("refused" in p) && !(kind === "anglePlane" && isSketchRef(p.ref)) && JSON.stringify(p.ref) !== JSON.stringify(but?.ref)) return p;
    }
    return undefined;
  };
  const base = first("base");
  if (kind === "offsetPlane") {
    // Only what is a point: a round edge or face selected with the base is not there to give its centre, a click on one is.
    const points = selection.filter((x) => x.kind !== "edge" && x.kind !== "face");
    const through = first("through", base, points);
    return newOffsetPlane({ ...(base ? { base } : {}), ...(through ? { through } : {}) });
  }
  // The face that is the plane is not the axis too: what else is selected may be (an edge of it, a round face).
  const axis = first("axis", base);
  return newAnglePlane({ ...(base ? { base } : {}), ...(axis ? { axis, active: "axis" } : {}) });
}

/** What is selected when another construction command starts becomes its inputs, each where it fits. */
export function datumPreselection(command: DatumCommand | AutoCommand, selection: readonly Sel[]): DatumDialogState {
  const snap = useStore.getState().snapshot;
  const picks = selection.flatMap((x): PlanePick[] => {
    const p = geoPickOf(x, snap);
    return p && !("refused" in p) ? [p] : [];
  });
  return newDatum(command, picks, shapeOf);
}

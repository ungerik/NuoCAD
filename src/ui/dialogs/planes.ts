// Offset Plane and Plane at Angle (ui-egui dialogs.rs Kind::OffsetPlane :270, :10958 and Kind::AnglePlane :274, :11132, at
// b01cd951): what the two dialogs hold, the call their OK sends, and
// the dialog an existing plane opens again. What a pick in the view or the browser becomes is in planePicks.ts. A pick
// is kept as the command takes it (a plane or a sketch by its step id, a face, an edge or a corner by its step and role), so
// an edited plane goes back with the references it had.

import type { OpCall, Snapshot } from "../../runtime/protocol";
import { parsePlaneAxis, parsePlaneBase, parsePlanePoint } from "../../ops/constructplane";
import { sketchName } from "../shell/features";
import { parseAngle, parseLength, valueOrExpr } from "../sketch/snap";
import type { AutoCommand } from "../../ops/construct";
import type { Vec3 } from "../../kernel/types";
import type { Dialog } from "../store";
import type { DatumDialogState } from "./datums";
import { fieldText } from "./calls";

/** Something picked into a plane dialog: the value the command takes and how the dialog names it. */
export interface PlanePick {
  readonly ref: unknown;
  readonly label: string;
  /** Where a face was clicked, in the coordinates of the step's component: a plane that touches it does so there. */
  readonly at?: Vec3;
}

export interface OffsetPlaneState {
  readonly kind: "offsetPlane";
  readonly base: PlanePick | null;
  /** The point the plane goes through; while one is picked the distance is not sent. */
  readonly through: PlanePick | null;
  readonly distance: string;
  /** Reverse normal: the plane faces the other way, in the same place; absent for no, as in a track recorded before the
   *  tick was there. */
  readonly reverse?: boolean;
  /** Plane, where the dialog was opened as that and its Type row chose this one (datums.ts). */
  readonly tool?: AutoCommand;
  readonly active: "base" | "through";
  /** The base, as JSON, whose origin the edited step's `centred` places (upstream keep_origin): with another base it goes. */
  readonly centredOn?: string;
  /** The step being edited, else a new plane. */
  readonly editing?: string;
}

export interface AnglePlaneState {
  readonly kind: "anglePlane";
  /** Empty: the axis alone places the plane. */
  readonly base: PlanePick | null;
  readonly axis: PlanePick | null;
  readonly angle: string;
  /** Use axis direction only: the axis is projected onto the plane and turned about a point of it, `pivot`. */
  readonly directionOnly: boolean;
  readonly pivot: PlanePick | null;
  /** Through the axis: the plane is moved onto the axis first. */
  readonly throughAxis: boolean;
  /** Reverse normal: the plane faces the other way, in the same place; absent for no, as in a track recorded before the
   *  tick was there. */
  readonly reverse?: boolean;
  readonly tool?: AutoCommand;
  readonly active: "base" | "axis" | "pivot";
  readonly editing?: string;
}

/** Offset Plane and Plane at Angle, measured from a plane. */
export type MeasuredPlaneState = OffsetPlaneState | AnglePlaneState;
/** The dialogs that make construction geometry: these two, and those of datums.ts. */
export type PlaneDialogState = MeasuredPlaneState | DatumDialogState;
export const isMeasuredPlane = (d: Dialog | null): d is MeasuredPlaneState => d?.kind === "offsetPlane" || d?.kind === "anglePlane";
export const isPlaneDialog = (d: Dialog | null): d is PlaneDialogState => isMeasuredPlane(d) || d?.kind === "datum";

/** Upstream's defaults: 0 mm, and 45° through the axis. */
export const newOffsetPlane = (picks: Partial<OffsetPlaneState> = {}): OffsetPlaneState => ({ kind: "offsetPlane", base: null, through: null, distance: "0 mm", active: "base", ...picks });
export const newAnglePlane = (picks: Partial<AnglePlaneState> = {}): AnglePlaneState => ({
  kind: "anglePlane", base: null, axis: null, angle: "45 deg", directionOnly: false, pivot: null, throughAxis: true, active: picks.base ? "axis" : "base", ...picks,
});

const OR_EXPR = ", or an expression such as width / 2";

export function offsetPlaneCall(d: OffsetPlaneState): OpCall | string {
  if (!d.base) return "pick a plane, a flat face or a sketch";
  const offset = d.through ? null : valueOrExpr(d.distance, parseLength);
  if (!d.through && offset === null) return `Distance must be a length such as 10 or 10 mm${OR_EXPR}`;
  const moved = d.centredOn !== undefined && d.centredOn !== JSON.stringify(d.base.ref);
  return planeCall("construct.plane.offset", d.editing, { base: d.base.ref, offset, through: d.through?.ref ?? null, reverse: d.reverse || null, ...(moved ? { centred: null } : {}) });
}

export function anglePlaneCall(d: AnglePlaneState): OpCall | string {
  if (!d.axis) return "pick an axis: a straight edge, a round face, a line of a sketch, or X, Y or Z";
  if (d.directionOnly && !d.base) return "pick a plane: Use axis direction only projects the axis onto it";
  const angle = valueOrExpr(d.angle, parseAngle);
  if (angle === null) return `Angle must be an angle such as 45 or 45 deg${OR_EXPR}`;
  return planeCall("construct.plane.at_angle", d.editing, {
    base: d.base?.ref ?? null,
    axis: d.axis.ref,
    angle,
    direction_only: d.directionOnly || null,
    pivot: d.directionOnly ? (d.pivot?.ref ?? null) : null,
    // Without a plane the new one goes through the axis anyway; with the direction only it cannot.
    through_axis: (d.base !== null && d.throughAxis && !d.directionOnly) || null,
    reverse: d.reverse || null,
  });
}

/** A new plane's call, or the edit of one: what the dialog leaves empty is absent from the first, null in the second (an
 *  amend's way to take a key out). */
function planeCall(id: "construct.plane.offset" | "construct.plane.at_angle", editing: string | undefined, params: Record<string, unknown>): OpCall {
  if (editing) return { op: "amend", stepId: editing, params };
  return { op: "execute", id, params: Object.fromEntries(Object.entries(params).filter(([, v]) => v !== null)) };
}

/** The dialog with `pick` in its active input. */
export function putPick(d: MeasuredPlaneState, pick: PlanePick): Partial<Dialog> {
  return { [d.active]: pick, ...(d.kind === "anglePlane" && d.active === "base" && !d.axis ? { active: "axis" } : {}) } as Partial<Dialog>;
}

// ---- edit ---------------------------------------------------------------------------------------------------------------

const planeName = (snap: Snapshot | null, step: string) => (snap?.planes?.find((p) => p.id === step) ?? snap?.axes?.find((a) => a.id === step))?.name;

/** How the dialog names a value a step recorded: the plane, sketch, face, edge or corner it means now; without a design to
 *  look in (a demo's card, demo-track.ts), what kind of thing it is. */
export function planePickLabel(v: unknown, snap: Snapshot | null): string {
  if (typeof v === "string") return planeName(snap, v) ?? (v.length === 1 ? `${v} axis` : v.length === 2 ? `${v} plane` : snap ? "a plane that is gone" : "a construction plane");
  if (typeof v !== "object" || v === null) return "?";
  const o = v as Record<string, unknown>;
  for (const key of ["plane", "axis"] as const) if (typeof o[key] === "string") return planeName(snap, o[key]) ?? (/^[XYZ]{1,2}$/.test(o[key]) ? `${o[key]} ${key}` : snap ? `${key === "axis" ? "an axis" : "a plane"} that is gone` : `a construction ${key}`);
  if (typeof o["construct_point"] === "string") return snap?.points?.find((p) => p.id === o["construct_point"])?.name ?? (snap ? "a point that is gone" : "a construction point");
  if (Array.isArray(o["point"])) return o["point"].every((x) => x === 0) ? "origin" : `point (${o["point"].map((x) => Number(Number(x).toFixed(3))).join(", ")})`;
  if (o["plane"] !== undefined || o["normal"] !== undefined) return "a fixed plane";
  if (typeof o["sketch"] === "string") {
    const sketch = snap ? (sketchName(snap, o["sketch"]) ?? "a sketch that is gone") : "a sketch";
    const line = snap?.sketches.find((k) => k.stepId === o["sketch"])?.curves.some((c) => c.id === o["curve"] && c.type === "line");
    return typeof o["curve"] === "string" ? `${line ? "line" : "curve"} ${o["curve"]} of ${sketch}` : typeof o["point"] === "string" ? `point ${o["point"]} of ${sketch}` : sketch;
  }
  for (const [key, list] of [["face", "faces"], ["edge", "edges"], ["vertex", "vertices"]] as const) {
    const ref = o[key] as { step?: unknown; role?: unknown; index?: unknown } | undefined;
    if (!ref) continue;
    for (const b of snap?.bodies ?? []) {
      const hit = (b[list] ?? []).find((x) => x.ref?.step === ref.step && (ref.role !== undefined ? x.ref?.role === ref.role : x.ref?.index === ref.index));
      if (hit) return hit.label;
    }
    return `${key === "vertex" ? "corner" : key} ${String(ref.role ?? ref.index)}`;
  }
  return "a fixed line";
}

/** The dialog that edits a construction plane's step. */
export function editPlaneDialog(step: string, command: string, p: Readonly<Record<string, unknown>>, snap: Snapshot | null): MeasuredPlaneState {
  const pick = (v: unknown, known: (v: unknown) => unknown): PlanePick | null => (v !== undefined && known(v) ? { ref: v, label: planePickLabel(v, snap) } : null);
  const base = pick(p["base"], parsePlaneBase);
  if (command === "construct.plane.offset") {
    const through = pick(p["through"], parsePlanePoint);
    return newOffsetPlane({ base, through, distance: fieldText(p["offset"], "mm", "0 mm"), ...(p["reverse"] === true ? { reverse: true } : {}), active: through ? "through" : "base", ...(p["centred"] !== undefined ? { centredOn: JSON.stringify(p["base"]) } : {}), editing: step });
  }
  return newAnglePlane({
    base,
    axis: pick(p["axis"], parsePlaneAxis),
    angle: fieldText(p["angle"], "deg", "45 deg"),
    directionOnly: p["direction_only"] === true,
    pivot: pick(p["pivot"], parsePlanePoint),
    // A plane through its axis alone has the box on, for when a plane is picked; one measured from a plane shows its own.
    throughAxis: base === null || p["through_axis"] === true,
    ...(p["reverse"] === true ? { reverse: true } : {}),
    active: "axis",
    editing: step,
  });
}

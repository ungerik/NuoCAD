// Move/Copy and Mirror (upstream ui-egui dialogs_move.rs and dialogs.rs Kind::Mirror at solidcraft b01cd951): the two
// dialogs' fields and the solid.move and solid.mirror calls they make. Upstream's Move/Copy has five move types and a
// gizmo; NuoCAD's is its Translate and Rotate in one window of typed values: a distance along each world axis and a turn
// about one, through the component's origin or along an edge or a round face picked in the view.

import type { OpCall, Snapshot } from "../../runtime/protocol";
import type { EntityRef } from "../../log/document";
import { parseAngle, parseLength, valueOrExpr } from "../sketch/snap";
import { fieldText } from "./calls";
import { stepParams, stepPicks, type StepPick } from "./stepPicks";

type Vec3 = readonly [number, number, number];
const AXES: Readonly<Record<"X" | "Y" | "Z", Vec3>> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

/** An edge or a face picked in the view: how a call names it, and how its chip shows it. */
export interface MotionPick {
  readonly ref: { readonly edge: EntityRef } | { readonly face: EntityRef };
  readonly label: string;
}

export interface MoveBodiesState {
  readonly kind: "moveBodies";
  readonly bodies: readonly string[];
  /** Whole steps in Bodies (stepPicks.ts): every body each has when the move runs. */
  readonly features?: readonly StepPick[];
  /** Distances and the angle as typed: a value or an expression; empty is none. */
  readonly x: string;
  readonly y: string;
  readonly z: string;
  /** The world axis the turn is about; `kept`: the edited step's own, of another direction (`keptAxis`), or none given
   *  (no `keptAxis`), which is the Z axis of each body's component. */
  readonly axis: "X" | "Y" | "Z" | "kept";
  readonly keptAxis?: Vec3;
  readonly angle: string;
  /** The edge or round face the turn's axis runs along; null: the axis through the component's origin (or `origin`). */
  readonly about: MotionPick | null;
  /** The edited step's own point its axis runs through, kept while no line is picked. */
  readonly origin?: readonly (number | string)[];
  readonly copy: boolean;
  /** The input a click in the view goes to. */
  readonly active: "bodies" | "about";
  readonly editing?: string;
}

export interface MirrorBodiesState {
  readonly kind: "mirrorBodies";
  readonly bodies: readonly string[];
  /** The plane: one of the origin planes, a construction plane, a flat face, or an edited step's own (`kept`); null until picked. */
  readonly plane: { readonly value: unknown; readonly label: string } | null;
  /** Operation: Join (each image into its own body) or New Body. */
  readonly combine: boolean;
  /** The bodies and plane (mirrorPicks) the operation was last set for, by the preview's answer or by hand: it stays
   *  until they change (upstream preview.rs mirror_decided). */
  readonly decidedFor?: string;
  /** The bodies and plane (mirrorPicks) for which an OK set the operation to one the row did not show: the window stays
   *  open and says why, and the next OK applies it (upstream preview.rs mirror_ok_set, #34434). */
  readonly setByOk?: string | null;
  readonly active: "bodies" | "plane";
  readonly editing?: string;
}

export function newMoveBodies(bodies: readonly string[]): MoveBodiesState {
  return { kind: "moveBodies", bodies, x: "0 mm", y: "0 mm", z: "0 mm", axis: "Z", angle: "0 deg", about: null, copy: false, active: "bodies" };
}

export function newMirrorBodies(bodies: readonly string[]): MirrorBodiesState {
  return { kind: "mirrorBodies", bodies, plane: null, combine: false, active: bodies.length ? "plane" : "bodies" };
}

/** How the dialog lists an edited step's own axis: its direction, or whose Z axis it is when the step names none. */
export const keptAxisName = (axis: Vec3 | undefined): string => (axis ? axis.map((v) => Number(v.toFixed(3))).join(", ") : "Component Z");

/** The solid.move call the fields make (an amend of the edited step), or why they make none yet. */
export function moveBodiesCall(d: MoveBodiesState): OpCall | string {
  if (!d.bodies.length && !d.features?.length) return "select the bodies to move";
  if (d.copy && d.features?.length) return "Create Copy takes bodies, not whole steps: a copy is a step of its own for each body, so their number cannot follow a step. Click the bodies to copy";
  // An empty box is no distance; text that is no number goes as an expression, which the core evaluates or refuses.
  const [x, y, z] = [d.x, d.y, d.z].map((t) => valueOrExpr(t, parseLength) ?? 0) as [number | string, number | string, number | string];
  const angle = valueOrExpr(d.angle, parseAngle) ?? 0;
  const moves = x !== 0 || y !== 0 || z !== 0;
  const turns = angle !== 0;
  if (!moves && !turns) return "type a distance or an angle";
  const params: Record<string, unknown> = { ...(d.bodies.length ? { bodies: [...d.bodies] } : {}), ...stepParams(d.features, "body_features", d.editing) };
  if (moves) params["translate"] = [x, y, z];
  if (turns) {
    const axis = d.axis === "kept" ? d.keptAxis : AXES[d.axis];
    if (axis) params["axis"] = [...axis];
    params["angle"] = angle;
    if (d.about) params["about"] = d.about.ref;
    else if (d.origin) params["origin"] = [...d.origin];
  }
  if (d.editing === undefined) return { op: "execute", id: "solid.move", params: { ...params, ...(d.copy ? { copy: true } : {}) } };
  // An amend sets keys: the ones this move no longer has are taken out.
  for (const k of ["translate", "axis", "angle", "about", "origin", ...(d.bodies.length ? [] : ["bodies"])]) if (!(k in params)) params[k] = null;
  return { op: "amend", stepId: d.editing, params };
}

/** What a Mirror's operation is set for once: its bodies and plane. Null while either is missing. */
export function mirrorPicks(d: MirrorBodiesState): string | null {
  return d.bodies.length && d.plane ? JSON.stringify([d.bodies, d.plane.value]) : null;
}

/** `picks` (mirrorPicks) with its bodies under the names `called` gives them. */
export function renamedPicks(picks: string, called: (name: string) => string): string {
  const [bodies, plane] = JSON.parse(picks) as [string[], unknown];
  return JSON.stringify([bodies.map(called), plane]);
}

/** Whether the operation of a new Mirror is still to be set for its bodies and plane. Until then the dialog previews new
 *  bodies, whose answer says whether an image meets the body it was made from. */
export function operationOpen(d: MirrorBodiesState): boolean {
  const picks = mirrorPicks(d);
  return d.editing === undefined && picks !== null && d.decidedFor !== picks;
}

/** The dialog with its operation set for its bodies and plane: Join when an image meets its body, else New Body
 *  (upstream decide_mirror_operation), or what the user chose. */
export function withOperation(d: MirrorBodiesState, combine: boolean): MirrorBodiesState {
  const picks = mirrorPicks(d);
  return { ...d, combine, ...(picks === null ? {} : { decidedFor: picks }) };
}

/** What the Mirror window says under its Operation after an OK set it to what the row now shows, until the bodies, the
 *  plane or the operation change (upstream mirror_ok_note). */
export function mirrorOkNote(d: MirrorBodiesState): string | null {
  if (d.setByOk == null || d.setByOk !== mirrorPicks(d)) return null;
  return d.combine
    ? "The copy touches its body, so the operation is now Join. Press OK again to apply it, or pick New Body."
    : "The copy is apart from its body, so the operation is now New Body. Press OK again to apply it.";
}

/** The solid.mirror call the fields make (an amend of the edited step), or why they make none yet. */
export function mirrorBodiesCall(d: MirrorBodiesState): OpCall | string {
  if (!d.bodies.length) return "select the bodies to mirror";
  if (!d.plane) return "select the mirror plane: an origin plane, or click a flat face or a construction plane";
  const params = { bodies: [...d.bodies], plane: d.plane.value };
  if (d.editing !== undefined) return { op: "amend", stepId: d.editing, params };
  return { op: "execute", id: "solid.mirror", params: { ...params, ...(d.combine ? { combine: true } : {}) } };
}

const refOf = (v: unknown): EntityRef | null => {
  const r = v as { step?: unknown; role?: unknown; index?: unknown } | null | undefined;
  if (!r || typeof r.step !== "string") return null;
  return typeof r.role === "string" ? { step: r.step, role: r.role } : typeof r.index === "number" ? { step: r.step, index: r.index } : null;
};
const refLabel = (kind: string, r: EntityRef): string => r.role ?? `${kind} ${r.index}`;

/** Edit Feature of a solid.move step, or why the dialog cannot show it. `bodies`: its bodies by the names they have now. */
export function moveBodiesFromParams(step: string, p: Readonly<Record<string, unknown>>, bodies: readonly string[], snap?: Snapshot | null): MoveBodiesState | string {
  if (p["matrix"] !== undefined) return "Edit Feature: this move was given as a matrix, which has no dialog (an agent amends it)";
  const t = Array.isArray(p["translate"]) ? p["translate"] : [0, 0, 0];
  const given = Array.isArray(p["axis"]) && p["axis"].length === 3 ? (p["axis"] as unknown as Vec3) : undefined;
  // A turn that names no axis is about its component's Z, which is not the design's when the component is turned.
  const axis = given ?? AXES.Z;
  const named = given === undefined && p["angle"] !== undefined ? undefined : (Object.keys(AXES) as ("X" | "Y" | "Z")[]).find((k) => AXES[k].every((v, i) => v === axis[i]));
  const about = p["about"] as { edge?: unknown; face?: unknown } | undefined;
  const edge = refOf(about?.edge), face = refOf(about?.face);
  return {
    ...newMoveBodies(bodies),
    ...stepPicks(p, "body_features", snap),
    x: fieldText(t[0], "mm"),
    y: fieldText(t[1], "mm"),
    z: fieldText(t[2], "mm"),
    axis: named ?? "kept",
    ...(named || !given ? {} : { keptAxis: given }),
    angle: fieldText(p["angle"], "deg", "0 deg"),
    about: edge ? { ref: { edge }, label: refLabel("Edge", edge) } : face ? { ref: { face }, label: refLabel("Face", face) } : null,
    ...(Array.isArray(p["origin"]) ? { origin: p["origin"] as (number | string)[] } : {}),
    copy: p["copy"] === true,
    editing: step,
  };
}

/** Edit Feature of a solid.mirror step (`planes`: the design's construction planes, whose names it shows). */
export function mirrorBodiesFromParams(step: string, p: Readonly<Record<string, unknown>>, bodies: readonly string[], planes?: Snapshot["planes"]): MirrorBodiesState {
  const plane = p["plane"];
  const face = refOf((plane as { face?: unknown } | null)?.face);
  return { kind: "mirrorBodies", bodies, plane: { value: plane, label: typeof plane === "string" ? (planes?.find((x) => x.id === plane)?.name ?? plane) : face ? refLabel("Face", face) : "Plane by its point and normal" }, combine: p["combine"] === true, active: "plane", editing: step };
}

/** A body clicked while the bodies input is active: in, or out again. A copy or a new-body mirror being edited keeps one
 *  body (each copy is a step of its own): the click replaces it. */
export function toggledBody(d: MoveBodiesState | MirrorBodiesState, body: string): readonly string[] {
  if (d.editing !== undefined && (d.kind === "moveBodies" ? d.copy : !d.combine)) return [body];
  return d.bodies.includes(body) ? d.bodies.filter((b) => b !== body) : [...d.bodies, body];
}

// What the Coil and Thread dialogs hold and send (upstream crates/ui-egui/src/dialogs.rs Kind::Primitive "solid.coil" and
// Kind::Thread, dialogs_thread.rs, at b01cd9515700fedc2f2bc2051b472dc93859d65e), and an Edit Coil's or Edit Thread's
// dialog from the step's params.

import { applyDir, applyPoint, IDENTITY_MAT, type Mat34 } from "../../geom/placement";
import { coilAxis } from "../../ops/coil";
import { readThread } from "../../ops/threadcut";
import { seriesNamed, type ThreadSeriesKey } from "../../ops/threads";
import type { OpCall, StepParams } from "../../runtime/protocol";
import { parseAngle, parseLength, valueOrExpr } from "../sketch/snap";
import type { Dialog } from "../store";
import { fieldText, operationParams, OR_EXPR } from "./calls";

export type CoilDialogState = Extract<Dialog, { kind: "coil" }>;
export type ThreadDialogState = Extract<Dialog, { kind: "thread" }>;
type V3 = readonly [number, number, number];

/** A number as a box holds it. */
const text = (v: number) => String(+v.toFixed(6));
const vec3 = (v: unknown): V3 | null => {
  const l = Array.isArray(v) ? v : v !== null && typeof v === "object" ? ["x", "y", "z"].map((k) => (v as Record<string, unknown>)[k]) : [];
  return l.length === 3 && l.every((x) => typeof x === "number") ? (l as unknown as V3) : null;
};

/** A new Coil: upstream's spring (40 mm across, 4 turns 8 mm apart, a 3 mm round wire) standing on the origin. */
export function newCoilDialog(over: Partial<Omit<CoilDialogState, "kind">> = {}): CoilDialogState {
  return {
    kind: "coil", axis: "Z", base: ["0 mm", "0 mm", "0 mm"], reversed: false, sizeBy: "pitch", diameter: "40 mm", revolutions: "4", height: "32 mm", pitch: "8 mm",
    section: "circular", sectionSize: "3 mm", position: "on_center", startAngle: "", clockwise: false, ...over,
  };
}

/** The coil a round face gives: about its axis, as wide as it, its foot where the face's own axis starts (upstream
 *  coil_diameter_from_pick). `into` carries the wall from the world into the coil's component (worldInto). */
export function coilFromWall(wall: { readonly origin: V3; readonly axis: V3; readonly radius: number }, into: Mat34 = IDENTITY_MAT): Partial<CoilDialogState> {
  const origin = applyPoint(into, wall.origin), axis = applyDir(into, wall.axis);
  const k = axis.findIndex((x) => Math.abs(x) > 1 - 1e-9);
  return {
    axis: k >= 0 ? (["X", "Y", "Z"] as const)[k]! : axis,
    base: [`${text(origin[0])} mm`, `${text(origin[1])} mm`, `${text(origin[2])} mm`],
    diameter: `${text(2 * wall.radius)} mm`,
    pickAxis: false,
  };
}

/** The Coil dialog's call: the two sizes chosen of revolutions, height and pitch, everything at its default left out. */
export function coilCall(d: CoilDialogState): OpCall | string {
  const len = (t: string) => valueOrExpr(t, parseLength);
  const base = d.base.map(parseLength);
  if (base.some((x) => x === null)) return "Base X, Y and Z must be lengths such as 10 or 10 mm";
  const positive = (t: string, what: string): number | string => {
    const v = len(t);
    if (v === null || (typeof v === "number" && v <= 0)) throw new RangeError(`${what} must be a positive length such as 10 or 10 mm${OR_EXPR}`);
    return v;
  };
  try {
    const params: Record<string, unknown> = {
      base,
      axis: typeof d.axis === "string" ? d.axis : [...d.axis],
      ...(d.reversed ? { reversed: true } : {}),
      diameter: positive(d.diameter, "Diameter"),
      section_size: positive(d.sectionSize, "Section Size"),
    };
    if (d.sizeBy !== "height_pitch") {
      const t = d.revolutions.trim(), n = Number(t);
      if (!t || (Number.isFinite(n) && n <= 0)) return `Revolutions must be a number above 0${OR_EXPR}`;
      params["revolutions"] = Number.isFinite(n) ? n : t;
    }
    if (d.sizeBy !== "pitch") {
      // A height below 0 winds down the axis, as a pitch below 0 does.
      const height = len(d.height);
      if (height === null || height === 0) return `Height must be a length other than 0, such as 32 or 32 mm${OR_EXPR}`;
      params["height"] = height;
    }
    if (d.sizeBy !== "height") {
      const pitch = len(d.pitch);
      if (pitch === null || pitch === 0) return `Pitch must be a length other than 0, such as 8 or 8 mm${OR_EXPR}`;
      params["pitch"] = pitch;
    }
    if (d.section !== "circular") params["section"] = d.section;
    if (d.position !== "on_center") params["section_position"] = d.position;
    const start = valueOrExpr(d.startAngle, parseAngle);
    if (start !== null && start !== 0) params["start_angle"] = start;
    if (d.clockwise) params["clockwise"] = true;
    Object.assign(params, operationParams(d));
    if (!d.editing) return { op: "execute", id: "solid.coil", params };
    const cleared = { reversed: null, revolutions: null, height: null, pitch: null, section: null, section_position: null, start_angle: null, clockwise: null, operation: null, targets: null, ...(d.sizeBy === "pitch" ? { height_measure: null } : {}) };
    return { op: "amend", stepId: d.editing, params: { ...cleared, ...params } };
  } catch (e) {
    return (e as Error).message;
  }
}

/** Edit Coil's dialog (`step` null: the same fields for a call not made yet). `targets`: the target bodies by the names
 *  they hold now. */
export function coilDialogFromParams(step: string | null, p: Readonly<Record<string, unknown>>, targets?: readonly string[]): CoilDialogState {
  const blank = newCoilDialog(), base = vec3(p["base"]) ?? [0, 0, 0];
  const axis = typeof p["axis"] === "string" && /^[XYZ]$/i.test(p["axis"]) ? (p["axis"].toUpperCase() as "X" | "Y" | "Z") : (coilAxis(p["axis"]) ?? "Z");
  const op = p["operation"];
  return {
    ...blank,
    axis,
    base: [`${text(base[0])} mm`, `${text(base[1])} mm`, `${text(base[2])} mm`],
    reversed: p["reversed"] === true,
    sizeBy: p["pitch"] === undefined ? "height" : p["height"] === undefined ? "pitch" : "height_pitch",
    diameter: fieldText(p["diameter"], "mm"),
    revolutions: p["revolutions"] === undefined ? blank.revolutions : String(p["revolutions"]),
    height: fieldText(p["height"], "mm", blank.height),
    pitch: fieldText(p["pitch"], "mm", blank.pitch),
    section: p["section"] === "square" || p["section"] === "triangle" ? p["section"] : "circular",
    sectionSize: fieldText(p["section_size"], "mm"),
    position: p["section_position"] === "inside" || p["section_position"] === "outside" ? p["section_position"] : "on_center",
    startAngle: fieldText(p["start_angle"], "deg"),
    clockwise: p["clockwise"] === true,
    ...(op === "join" || op === "cut" || op === "intersect" ? { operation: op } : {}),
    ...(targets ? { targets } : {}),
    ...(step !== null ? { editing: step } : {}),
  };
}

/** A new Thread, of the size that fits the face picked. */
export function newThreadDialog(over: Partial<Omit<ThreadDialogState, "kind">> = {}): ThreadDialogState {
  return { kind: "thread", face: null, from: null, series: "iso_metric_coarse", size: "", threadClass: "", hand: "right", starts: 1, modeled: false, toBottom: false, extent: "full", length: "10 mm", offset: "", ...over };
}

/** A round face clicked in the Thread dialog: the face, and the point that says which end a thread starts from. In Edit
 *  Thread a body's faces are named by its last step, the thread itself or a later one, which the thread can't name: a
 *  click on the wall it runs on keeps the face it has (or had, when the field was cleared), one on another wall is
 *  refused (the string). */
export function threadPick(d: ThreadDialogState, face: NonNullable<ThreadDialogState["face"]>, from: V3, steps: readonly Pick<StepParams, "stepId" | "params">[]): Partial<ThreadDialogState> | string {
  const at = (id: string) => steps.findIndex((s) => s.stepId === id);
  if (!d.editing || at(face.ref.step) < at(d.editing)) return { face, from };
  const own = d.face ?? threadDialogFromParams(d.editing, steps[at(d.editing)]?.params ?? {}).face;
  return own && wallName(face.ref) === wallName(own.ref) ? { face: own, from } : "Thread: this face is named by the thread being edited or by a later step; click the wall the thread runs on, or delete the thread and make one on this wall";
}

/** A wall by the step and role it was made with, without the number that tells apart the pieces it was cut into: a role
 *  that a later step keeps carries its maker's step id. */
const wallName = (ref: { readonly step: string; readonly role: string }) => (/^[0-9A-HJKMNP-TV-Z]{26}:/.test(ref.role) ? ref.role : `${ref.step}:${ref.role}`).replace(/#\d+$/, "");

/** The Thread dialog's call. The point the face was clicked at says which end a thread over a length, or with an offset,
 *  starts from. */
export function threadCall(d: ThreadDialogState): OpCall | string {
  if (!d.face) return "select the round wall of a hole or a shaft in the viewport";
  const params: Record<string, unknown> = { face: d.face.ref };
  if (d.size.trim()) params["designation"] = d.size.trim();
  else if (d.series !== "iso_metric_coarse") params["series"] = d.series;
  if (d.threadClass.trim() && d.size.trim() && !d.modeled) params["class"] = d.threadClass.trim();
  if (d.hand === "left") params["hand"] = "left";
  if (d.starts > 1) params["starts"] = d.starts;
  if (d.modeled) params["modeled"] = true;
  if (d.modeled && d.toBottom) params["to_bottom"] = true;
  if (d.extent === "length") {
    const length = valueOrExpr(d.length, parseLength);
    if (length === null || (typeof length === "number" && length <= 0)) return `Length must be a positive length such as 10 or 10 mm${OR_EXPR}`;
    params["length"] = length;
  }
  const offset = valueOrExpr(d.offset, parseLength);
  if (typeof offset === "number" && offset < 0) return `Offset must be a length of 0 or more${OR_EXPR}`;
  if (offset !== null && offset !== 0) params["offset"] = offset;
  if (d.from && (params["length"] !== undefined || params["offset"] !== undefined)) params["from"] = [...d.from];
  if (!d.editing) return { op: "execute", id: "solid.thread", params };
  return { op: "amend", stepId: d.editing, params: { designation: null, series: null, class: null, hand: null, starts: null, extent: null, length: null, offset: null, from: null, modeled: null, to_bottom: null, ...params } };
}

/** Edit Thread's dialog, as Edit Coil's. */
export function threadDialogFromParams(step: string | null, p: Readonly<Record<string, unknown>>): ThreadDialogState {
  const face = p["face"] as { step?: unknown; role?: unknown } | undefined;
  // A designation may write its class and its hand after the size (`M10-6g-LH`): each shows in its own field.
  const read = typeof p["designation"] === "string" ? readThread(p["designation"]) : null;
  const written = read && !("error" in read) ? read : null;
  const series: ThreadSeriesKey = written ? written.thread.series : ((typeof p["series"] === "string" ? seriesNamed(p["series"])?.key : undefined) ?? "iso_metric_coarse");
  return newThreadDialog({
    face: typeof face?.step === "string" && typeof face.role === "string" ? { ref: { step: face.step, role: face.role }, label: face.role } : null,
    from: vec3(p["from"]),
    series,
    size: written?.thread.designation ?? "",
    threadClass: typeof p["class"] === "string" ? p["class"] : (written?.class ?? ""),
    hand: p["hand"] === "left" || written?.left ? "left" : "right",
    starts: typeof p["starts"] === "number" ? p["starts"] : 1,
    modeled: p["modeled"] === true,
    toBottom: p["to_bottom"] === true,
    extent: p["length"] !== undefined ? "length" : "full",
    length: fieldText(p["length"], "mm", "10 mm"),
    offset: fieldText(p["offset"], "mm"),
    ...(step !== null ? { editing: step } : {}),
  });
}

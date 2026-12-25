// What the Coil and Thread dialogs hold and send (upstream crates/ui-egui/src/dialogs.rs Kind::Primitive "solid.coil" and
// Kind::Thread, dialogs_thread.rs, at b01cd9515700fedc2f2bc2051b472dc93859d65e), and an Edit Coil's or Edit Thread's
// dialog from the step's params.

import { applyDir, applyPoint, IDENTITY_MAT, invertRigid, isIdentityMat, mulMat, type Mat34 } from "../../geom/placement";
import { add, dot, scale, sub } from "../../geom/vec3";
import type { DisplayTessellation } from "../../kernel/types";
import { coilAxis } from "../../ops/coil";
import type { ThreadInfo } from "../../ops/hole";
import { readThread } from "../../ops/threadcut";
import { seriesNamed, type ThreadSeriesKey } from "../../ops/threads";
import type { BodyView, OpCall, Snapshot, StepParams } from "../../runtime/protocol";
import { parseAngle, parseLength, valueOrExpr } from "../sketch/snap";
import type { ProfilePick } from "../../sketch/profiles";
import type { Dialog } from "../store";
import { fieldText, operationParams, OR_EXPR, profilePicks, sameRegions } from "./calls";
import { dialogComponent, intoBody, pickFrames } from "./frames";
import { stepPicks } from "./stepPicks";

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

/** A direction as the dialog holds it: X, Y or Z along one of these, else itself. */
function axisOf(v: V3): CoilDialogState["axis"] {
  const k = v.findIndex((x) => Math.abs(x) > 1 - 1e-9);
  if (k < 0) return v;
  return v[k]! > 0 ? (["X", "Y", "Z"] as const)[k]! : ([0, 1, 2].map((i) => (i === k ? -1 : 0)) as unknown as V3);
}

/** The coil a round face of `body` gives: about its axis, as wide as it, its foot where the face's own axis starts
 *  (upstream coil_diameter_from_pick). Which way a wall's axis points is the kernel's own choice (down, for a circle
 *  extruded up), so along X, Y or Z the coil goes up it. `frames` carry the wall from the world into the coil's
 *  component (pickFrames). */
export function coilFromWall(body: string, wall: { readonly origin: V3; readonly axis: V3; readonly radius: number }, frames: { readonly seen: Mat34; readonly read: Mat34 } = { seen: IDENTITY_MAT, read: IDENTITY_MAT }): Partial<CoilDialogState> {
  const origin = applyPoint(frames.seen, wall.origin), axis = applyDir(frames.seen, wall.axis), carry = mulMat(frames.read, invertRigid(frames.seen));
  return {
    axis: axis.some((x) => x < -1 + 1e-9) ? axisOf([-axis[0], -axis[1], -axis[2]]) : axisOf(axis),
    base: [`${text(origin[0])} mm`, `${text(origin[1])} mm`, `${text(origin[2])} mm`],
    diameter: `${text(2 * wall.radius)} mm`,
    pickAxis: false,
    picked: isIdentityMat(carry, 1e-9) ? null : { body, carry },
  };
}

/** The Coil dialog's call: the two sizes chosen of revolutions, height and pitch, everything at its default left out. With
 *  a profile the section's own fields are never sent, whatever they hold (upstream #17870: the command refuses them). */
export function coilCall(d: CoilDialogState): OpCall | string {
  const len = (t: string) => valueOrExpr(t, parseLength);
  let base = d.base.map(parseLength), axis = typeof d.axis === "string" ? d.axis : ([...d.axis] as unknown as V3);
  if (base.some((x) => x === null)) return "Base X, Y and Z must be lengths such as 10 or 10 mm";
  // A step that changes the body picked reads it where that body stands first, not where it was clicked.
  if (d.picked && d.operation !== undefined && d.operation !== "new" && d.targets?.includes(d.picked.body)) {
    const carry = d.picked.carry as unknown as Mat34;
    base = applyPoint(carry, base as unknown as V3).map((x) => +x.toFixed(9));
    axis = axisOf(applyDir(carry, coilAxis(axis)!));
  }
  const positive = (t: string, what: string): number | string => {
    const v = len(t);
    if (v === null || (typeof v === "number" && v <= 0)) throw new RangeError(`${what} must be a positive length such as 10 or 10 mm${OR_EXPR}`);
    return v;
  };
  const drawn = typeof d.sketch === "string", picked = d.profiles ?? [];
  if (drawn && !picked.length && !d.all) return "select the profile first: click a closed region of a sketch, or clear Profile for a section of its own";
  try {
    const profiles = d.editing && d.all ? "all" : d.defaults !== undefined && sameRegions(picked, d.defaults) ? undefined : profilePicks(picked);
    const params: Record<string, unknown> = {
      base,
      axis,
      ...(d.reversed ? { reversed: true } : {}),
      ...(drawn ? { sketch: d.sketch, ...(profiles !== undefined ? { profiles } : {}) } : { diameter: positive(d.diameter, "Diameter"), section_size: positive(d.sectionSize, "Section Size") }),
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
    if (!drawn) {
      if (d.section !== "circular") params["section"] = d.section;
      if (d.position !== "on_center") params["section_position"] = d.position;
      const start = valueOrExpr(d.startAngle, parseAngle);
      if (start !== null && start !== 0) params["start_angle"] = start;
    }
    if (d.clockwise) params["clockwise"] = true;
    Object.assign(params, operationParams(d));
    if (!d.editing) return { op: "execute", id: "solid.coil", params };
    const cleared = { reversed: null, revolutions: null, height: null, pitch: null, section: null, section_position: null, start_angle: null, clockwise: null, operation: null, targets: null, ...(d.sizeBy === "pitch" || drawn ? { height_measure: null } : {}), ...(drawn ? { diameter: null, section_size: null, end_cut: null } : { sketch: null }), profiles: null };
    return { op: "amend", stepId: d.editing, params: { ...cleared, ...params } };
  } catch (e) {
    return (e as Error).message;
  }
}

/** Edit Coil's dialog (`step` null: the same fields for a call not made yet). `targets`: the target bodies by the names
 *  they hold now; `picks`: the regions of its sketch the step winds, and those the command would take by default. */
export function coilDialogFromParams(step: string | null, p: Readonly<Record<string, unknown>>, targets?: readonly string[], picks?: { readonly profiles: readonly ProfilePick[]; readonly defaults: readonly ProfilePick[] | undefined }, snap?: Snapshot | null): CoilDialogState {
  const blank = newCoilDialog(), base = vec3(p["base"]) ?? [0, 0, 0];
  const axis = typeof p["axis"] === "string" && /^[XYZ]$/i.test(p["axis"]) ? (p["axis"].toUpperCase() as "X" | "Y" | "Z") : (coilAxis(p["axis"]) ?? "Z");
  const op = p["operation"];
  return {
    ...blank,
    axis,
    base: [`${text(base[0])} mm`, `${text(base[1])} mm`, `${text(base[2])} mm`],
    reversed: p["reversed"] === true,
    sizeBy: p["pitch"] === undefined ? "height" : p["height"] === undefined ? "pitch" : "height_pitch",
    ...(typeof p["sketch"] === "string"
      ? { sketch: p["sketch"], profiles: picks?.profiles ?? (Array.isArray(p["profiles"]) ? p["profiles"].filter((x) => typeof x === "object") : []), ...(picks?.defaults ? { defaults: picks.defaults } : {}), ...(p["profiles"] === "all" || (!picks && !Array.isArray(p["profiles"])) ? { all: true as const } : {}) }
      : {}),
    diameter: fieldText(p["diameter"], "mm", blank.diameter),
    revolutions: p["revolutions"] === undefined ? blank.revolutions : String(p["revolutions"]),
    height: fieldText(p["height"], "mm", blank.height),
    pitch: fieldText(p["pitch"], "mm", blank.pitch),
    section: p["section"] === "square" || p["section"] === "triangle" ? p["section"] : "circular",
    sectionSize: fieldText(p["section_size"], "mm", blank.sectionSize),
    position: p["section_position"] === "inside" || p["section_position"] === "outside" ? p["section_position"] : "on_center",
    startAngle: fieldText(p["start_angle"], "deg"),
    clockwise: p["clockwise"] === true,
    ...(op === "join" || op === "cut" || op === "intersect" ? { operation: op } : {}),
    ...(targets ? { targets } : {}),
    ...stepPicks(p, "target_features", snap),
    ...(step !== null ? { editing: step } : {}),
  };
}

/** A new Thread, of the size that fits the face picked. */
export function newThreadDialog(over: Partial<Omit<ThreadDialogState, "kind">> = {}): ThreadDialogState {
  return { kind: "thread", face: null, from: null, series: "iso_metric_coarse", size: "", threadClass: "", hand: "right", starts: 1, modeled: false, toBottom: false, extent: "full", length: "10 mm", offset: "", ...over };
}

/** Whether a face of `body` is the wall the thread `t` runs on: on its cylinder, over some of its length. `into` carries
 *  the world, in which `mesh` and the wall lie, into the body's own coordinates (intoBody). */
export function onThreadWall(t: ThreadInfo, body: string, wall: { readonly origin: V3; readonly axis: V3; readonly radius: number; readonly convex: boolean }, mesh: DisplayTessellation | undefined, face: number, into: Mat34): boolean {
  if (t.body !== body || t.internal !== !wall.convex || Math.abs(wall.radius - t.drill_diameter / 2) > 1e-2) return false;
  const range = mesh?.faces[face];
  if (!mesh || !range) return false;
  const along = (p: V3) => dot(sub(applyPoint(into, p), t.axis_point), t.axis);
  const d = sub(applyPoint(into, wall.origin), t.axis_point), h = dot(d, t.axis);
  if (Math.abs(dot(applyDir(into, wall.axis), t.axis)) < 1 - 1e-6 || Math.hypot(...sub(d, [h * t.axis[0], h * t.axis[1], h * t.axis[2]])) > 1e-2) return false;
  let lo = Infinity, hi = -Infinity;
  for (let i = range.start; i < range.start + range.count; i++) {
    const v = 3 * mesh.indices[i]!, x = along([mesh.positions[v]!, mesh.positions[v + 1]!, mesh.positions[v + 2]!]);
    lo = Math.min(lo, x), hi = Math.max(hi, x);
  }
  return Math.min(hi, t.end) - Math.max(lo, t.start) > 1e-3;
}

/** A round face clicked in the Thread dialog: the face, and the point that says which end a thread starts from. In Edit
 *  Thread a body's faces are named by its last step, the thread itself or a later one, which the thread can't name: a
 *  click on the wall it runs on (`threaded`, onThreadWall) takes the face its step names, one on another wall is refused
 *  (the string). */
export function threadPick(d: ThreadDialogState, face: NonNullable<ThreadDialogState["face"]>, from: V3, steps: readonly Pick<StepParams, "stepId" | "params">[], threaded: boolean): Partial<ThreadDialogState> | string {
  const at = (id: string) => steps.findIndex((s) => s.stepId === id);
  if (!d.editing || at(face.ref.step) < at(d.editing)) return { face, from };
  const own = threaded ? threadDialogFromParams(d.editing, steps[at(d.editing)]?.params ?? {}).face : null;
  return own ? { face: own, from } : "Thread: this face is named by the thread being edited or by a later step; click the wall the thread runs on, or delete the thread and make one on this wall";
}

/** A click at the world point `at` on the round face `index` of `view`, in the Thread dialog (threadPick). The point is
 *  read in the step's component, and in Edit Thread where the wall lay when it was threaded, as the step runs before the
 *  later moves of its body. */
export function threadClick(d: ThreadDialogState, snap: Pick<Snapshot, "state" | "steps" | "placements">, view: BodyView, index: number, face: NonNullable<ThreadDialogState["face"]>, mesh: DisplayTessellation | undefined, at: V3): Partial<ThreadDialogState> | string {
  const wall = view.faces[index]?.wall, into = intoBody(snap, view);
  const now = wall && snap.state.threads?.find((t) => t.step === d.editing && onThreadWall(t, view.name, wall, mesh, index, into));
  const then = now && snap.steps.find((s) => s.stepId === now.step)?.threaded;
  let point = applyPoint(into, at);
  if (now && then && Math.hypot(...sub(now.axis_point, then.axis_point), ...sub(now.axis, then.axis)) > 1e-9) point = add(then.axis_point, scale(then.axis, dot(sub(point, now.axis_point), now.axis)));
  const { read } = pickFrames(snap, view, dialogComponent(snap, d.editing));
  return threadPick(d, face, applyPoint(mulMat(read, invertRigid(into)), point), snap.steps, now !== undefined);
}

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

// What a dialog's fields become: the op call its OK runs (and its live preview replays), or the reason it cannot
// run yet. Ported from ui-egui dialogs.rs apply_commands (extrude :3852-3956, fillet :3973-4038).

import type { OpCall } from "../../runtime/protocol";
import { parseAngle, parseLength } from "../sketch/snap";
import type { Dialog } from "../store";
import { pickKey, type ProfilePick } from "../../sketch/profiles";
import { V_ANGLE_MAX, V_ANGLE_MIN } from "../../ops/engrave";

export function extrudeCall(d: Extract<Dialog, { kind: "extrude" }>): OpCall | string {
  const distance = parseLength(d.distance);
  if (distance === null) return "Distance must be a length such as 10 or 10 mm (expressions are not ported to NuoCAD yet)";
  if (distance === 0) return "extrude distance is zero";
  const reverse = d.reverse !== distance < 0;
  const params: Record<string, unknown> = { distance: Math.abs(distance) };
  if (d.direction === "symmetric") params["extent"] = "symmetric";
  else if (reverse) params["direction"] = "negative";
  // Operation and the Target Bodies (dialogs.rs:7874, extrude_targets): picked for Join and Cut; an edited Intersect keeps
  // the targets it has without an input for them, as upstream keeps them in the dialog's extra.
  const operation = d.operation ?? "new";
  if (operation !== "new") params["operation"] = operation;
  if (operation !== "new" && d.targets?.length) params["targets"] = [...d.targets];
  // "all" left alone goes back as "all" even while the sketch lists no region: the step takes whatever its sketch has.
  if (d.editing && d.all) return { op: "amend", stepId: d.editing, params: { ...amendShape(params, d), profiles: "all" } };
  if (!d.profiles.length) return d.sketch || d.editing ? "select a profile: click a closed region of the sketch" : "select a profile: finish a sketch with a closed loop first";
  const profiles = d.profiles.map((p) => ("curves" in p ? { curves: [...p.curves] } : { point: [p.point[0], p.point[1]] as [number, number] }));
  // The selection the default takes goes as the default (no profiles), so the step records the rule and keeps following
  // the sketch through Edit Sketch, where curve picks would stop matching an outline that changed.
  const asDefault = d.defaults !== undefined && sameRegions(d.profiles, d.defaults);
  if (d.editing) return { op: "amend", stepId: d.editing, params: { ...amendShape(params, d), profiles: asDefault ? null : profiles } };
  return { op: "solid.extrude", params: { sketch: d.sketch!, ...(params as { distance: number }), ...(asDefault ? {} : { profiles }) } };
}

/** Edit Extrude's amend of the shape keys: keys that go away are set to null (DocumentLog.fold removes them). Operation and
 *  targets go along once the dialog has an operation (the step had one, or it was chosen), so a plain edit of a new
 *  body's extrude amends what it always did. */
function amendShape(params: Record<string, unknown>, d: Extract<Dialog, { kind: "extrude" }>): Record<string, unknown> {
  const shape: Record<string, unknown> = { distance: params["distance"], extent: params["extent"] ?? null, direction: params["direction"] ?? null };
  if (d.operation !== undefined) Object.assign(shape, { operation: params["operation"] ?? null, targets: params["targets"] ?? null });
  return shape;
}

/** The Combine dialog's call (dialogs.rs:9153-9190): the target, the tools other than it, the operation, Keep Tools. */
export function combineCall(d: Extract<Dialog, { kind: "combine" }>): OpCall | string {
  if (!d.target) return "select the target body";
  const tools = d.tools.filter((t) => t !== d.target);
  if (!tools.length) return "select tool bodies";
  const params = { target: d.target, tools, operation: d.operation, keep_tools: d.keepTools };
  if (d.editing) return { op: "amend", stepId: d.editing, params };
  return { op: "solid.combine", params };
}

/** Upstream's dialog.no_shown_body_show_one (assets/locales/en.json): a new Emboss with no Target Face while every body is
 *  hidden. */
export const NO_SHOWN_BODY = "No shown body to change: show one";

/** The bodies the view shows, in the design's order, when some are hidden; null when every body is shown (upstream
 *  shown_scope, crates/engine/src/cmd/features.rs). A hidden name no body has any more (renamed, undone) hides nothing. */
export function shownScope(bodies: readonly { readonly name: string }[], hidden: ReadonlySet<string>): string[] | null {
  if (bodies.every((b) => !hidden.has(b.name))) return null;
  return bodies.filter((b) => !hidden.has(b.name)).map((b) => b.name);
}

/** The Emboss dialog's call (dialogs.rs Kind::Emboss apply): the profiles as Extrude sends them, the depth, the mode, the
 *  face when one is picked, and the offsets and angle when their fields are filled (upstream leaves an empty one out).
 *  `shown` (shownScope): a new Emboss with no Target Face changes only the shown bodies, named as its `targets`, and with
 *  none shown it has nothing to change (upstream op_auto.rs scope_targets); an edit keeps what it was saved with. */
export function embossCall(d: Extract<Dialog, { kind: "emboss" }>, shown: readonly string[] | null = null): OpCall | string {
  const depth = parseLength(d.depth);
  if (depth === null || depth <= 0) return "Depth must be a positive length such as 1 or 1 mm (expressions are not ported to NuoCAD yet)";
  const params: Record<string, unknown> = { depth, mode: d.mode };
  for (const [key, text, parse, what] of [["offset_x", d.offsetX, parseLength, "Offset X must be a length such as 5 or 5 mm"], ["offset_y", d.offsetY, parseLength, "Offset Y must be a length such as 5 or 5 mm"], ["angle", d.angle, parseAngle, "Angle must be an angle such as 30 or 30 deg"]] as const) {
    if (!text.trim()) continue;
    const v = parse(text);
    if (v === null) return what;
    params[key] = v;
  }
  if (d.face) params["face"] = { step: d.face.ref.step, role: d.face.ref.role };
  if (d.editing) {
    // Keys that go away are set to null (DocumentLog.fold removes them).
    const shape = { offset_x: null, offset_y: null, angle: null, face: null, ...params };
    if (d.all) return { op: "amend", stepId: d.editing, params: { ...shape, profiles: "all" } };
    if (!d.profiles.length) return "select a profile: click a closed region of the sketch";
    const asDefault = d.defaults !== undefined && sameRegions(d.profiles, d.defaults);
    return { op: "amend", stepId: d.editing, params: { ...shape, profiles: asDefault ? null : profilePicks(d.profiles) } };
  }
  if (!d.profiles.length) return d.sketch ? "select a profile: click a closed region of the sketch" : "select a profile: finish a sketch with a closed loop first";
  // With a Target Face the emboss changes that face's body only, so it is left as it is.
  if (shown && !d.face) {
    if (!shown.length) return NO_SHOWN_BODY;
    params["targets"] = [...shown];
  }
  const asDefault = d.defaults !== undefined && sameRegions(d.profiles, d.defaults);
  return { op: "execute", id: "solid.emboss", params: { sketch: d.sketch!, ...params, ...(asDefault ? {} : { profiles: profilePicks(d.profiles) }) } };
}

/** The Engrave dialog's call (NuoCAD's own solid.engrave): the sketch, its picked curves (none: every drawn curve, the
 *  key left out), the tool as its shape takes it (a V's empty Tip Diameter left out), and the face when one is picked. */
export function engraveCall(d: Extract<Dialog, { kind: "engrave" }>): OpCall | string {
  const depth = parseLength(d.depth);
  if (depth === null || depth <= 0) return "Depth must be a positive length such as 1 or 1 mm (expressions are not ported to NuoCAD yet)";
  let tool: Record<string, unknown>;
  if (d.shape === "v") {
    const angle = parseAngle(d.angle);
    if (angle === null || angle < V_ANGLE_MIN || angle > V_ANGLE_MAX) return `Angle must be the V's included angle, from ${V_ANGLE_MIN} to ${V_ANGLE_MAX} deg`;
    tool = { shape: "v", angle, depth };
    if (d.tip.trim()) {
      const tip = parseLength(d.tip);
      if (tip === null || tip < 0) return "Tip Diameter must be a length such as 0.2 or 0.2 mm, or empty";
      if (tip > 0) tool["tip_diameter"] = tip;
    }
  } else {
    const diameter = parseLength(d.diameter);
    if (diameter === null || diameter <= 0) return "Diameter must be a positive length such as 2 or 2 mm";
    tool = { shape: d.shape, diameter, depth };
  }
  const params: Record<string, unknown> = { tool };
  if (d.curves.length) params["curves"] = [...d.curves];
  if (d.face) params["face"] = { step: d.face.ref.step, role: d.face.ref.role };
  // Keys that go away are set to null (DocumentLog.fold removes them).
  if (d.editing) return { op: "amend", stepId: d.editing, params: { curves: null, face: null, ...params } };
  if (!d.sketch) return "select curves: finish a sketch with the lines to engrave first";
  return { op: "execute", id: "solid.engrave", params: { sketch: d.sketch, ...params } };
}

/** Region picks as the commands take them. */
function profilePicks(picks: readonly ProfilePick[]): unknown[] {
  return picks.map((p) => ("curves" in p ? { curves: [...p.curves] } : { point: [p.point[0], p.point[1]] }));
}

/** Whether two region selections name the same regions (each by its pick), in any order. */
function sameRegions(a: readonly ProfilePick[], b: readonly ProfilePick[]): boolean {
  const ka = a.map(pickKey).sort(), kb = b.map(pickKey).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i]);
}

export function filletCall(d: Extract<Dialog, { kind: "fillet" }>): OpCall | string {
  const radius = parseLength(d.radius);
  if (radius === null || radius <= 0) return "Radius must be a positive length such as 2 or 2 mm";
  // An {all} fillet's edges left alone go back as {all}: it keeps rounding every edge of its body.
  if (d.editing && d.all !== undefined) return { op: "amend", stepId: d.editing, params: { edges: { all: d.all }, radius } };
  if (!d.edges.length) return "select edges first";
  const edges = d.edges.map((e) => e.ref);
  if (d.editing) return { op: "amend", stepId: d.editing, params: { edges, radius } };
  return { op: "solid.fillet", params: { edges, radius } };
}

/** The Offset dialog's call (sketch_modify_ui.rs Mod::Offset build): the curves, the distance as typed (Flip reverses its
 *  side; Symmetric hides Flip), Chain, and for Two Sides the second distance the other way. */
export function offsetCall(d: Extract<Dialog, { kind: "offset" }>): OpCall | string {
  if (!d.curves.length) return "Select the curves to offset first";
  const distance = parseLength(d.distance);
  if (distance === null) return "Distance must be a length such as 2 or 2 mm (expressions are not ported to NuoCAD yet)";
  if (distance === 0) return "Distance must not be zero";
  const params: Extract<OpCall, { op: "sketch.edit"; command: "sketch.offset" }>["params"] = { curves: [...d.curves], distance };
  if (d.flip && d.mode !== "symmetric") params.flip = true;
  if (!d.chain) params.chain = false;
  if (d.mode === "symmetric") params.symmetric = true;
  if (d.mode === "two") {
    const d2 = parseLength(d.distance2);
    if (d2 === null || d2 === 0) return "Distance 2 must be a length such as 2 or 2 mm";
    // The other way is the value's size: a negative entry means the same distance.
    params.distance2 = Math.abs(d2);
  }
  return { op: "sketch.edit", command: "sketch.offset", params };
}

// What a dialog's fields become: the op call its OK runs (and its live preview replays), or the reason it cannot
// run yet. Ported from ui-egui dialogs.rs apply_commands (extrude :3852-3956, fillet :3973-4038).

import type { BodyView, OpCall } from "../../runtime/protocol";
import { parseAngle, parseLength, valueOrExpr } from "../sketch/snap";
import type { Dialog, EdgePick, ExtrudeTo } from "../store";
import { pickKey, type ProfilePick } from "../../sketch/profiles";
import { V_ANGLE_MAX, V_ANGLE_MIN } from "../../ops/engrave";
import { clearanceDiameter, clearanceSizeName, HEAD_GAP_MM, headCounterbore, headCountersink, headStandard, MIN_HOLE_ANGLE_DEG, normalizeFit, screwHeadDimensions } from "../../ops/hole";
import { parseTappedThread } from "../../ops/threads";
import { MAX_TWIST_DEG } from "../../kernel/twist";
import { stepParams, type StepPick } from "./stepPicks";
import { unported } from "../unported";

/** A recorded value as its field shows it (an Edit dialog's text): a number with its unit, an expression as typed, else
 *  `fallback`. */
export function fieldText(v: unknown, unit: string, fallback = ""): string {
  return typeof v === "number" ? `${v} ${unit}` : typeof v === "string" ? v : fallback;
}

/** What a field takes, for its refusal: a length or an angle, or an expression. */
export const OR_EXPR = ", or an expression such as width / 2";

export function extrudeCall(d: Extract<Dialog, { kind: "extrude" }>): OpCall | string {
  const extent = d.extent ?? "distance";
  if (d.direction === "symmetric" && extent === "to") return "To Object runs one way: choose One Side or Two Sides";
  const params: Record<string, unknown> = {};
  let reverse = d.reverse;
  if (extent === "distance") {
    const distance = valueOrExpr(d.distance, parseLength);
    if (distance === null) return `Distance must be a length such as 10 or 10 mm${OR_EXPR}`;
    if (typeof distance === "number") {
      if (distance === 0) return "extrude distance is zero";
      reverse = d.reverse !== distance < 0;
      params["distance"] = Math.abs(distance);
    } else params["distance"] = distance; // an expression goes as typed: its side is Reverse's alone
  } else if (extent === "all") params["through_all"] = true;
  else {
    // To Object (dialogs.rs apply): the object and, when filled, the offset past it.
    if (!d.to) return "select the To object: click a face parallel to the sketch, or a corner";
    params["to"] = d.to.ref;
    const offset = valueOrExpr(d.toOffset ?? "", parseLength) ?? 0;
    if (offset !== 0) params["to_offset"] = offset;
  }
  // To Object runs toward its object: no direction of its own.
  if (d.direction === "symmetric") params["extent"] = "symmetric";
  else if (reverse && extent !== "to") params["direction"] = "negative";
  // Two Sides (dialogs.rs apply): Distance 2 for a Distance second side, through_all2 for All.
  if (d.direction === "two") {
    if ((d.extent2 ?? "distance") === "all") params["through_all2"] = true;
    else {
      const d2 = valueOrExpr(d.distance2 ?? "", parseLength);
      if (d2 === null) return `Distance 2 must be a length such as 10 or 10 mm${OR_EXPR}`;
      if (d2 === 0) return "Distance 2 must not be zero";
      params["distance2"] = d2;
    }
  }
  // Taper Angle when filled and not zero; Taper Angle 2 with a Distance second side.
  const taper = valueOrExpr(d.taper ?? "", parseAngle) ?? 0;
  if (taper !== 0) params["taper"] = taper;
  if (d.direction === "two" && params["distance2"] !== undefined && d.taper2?.trim()) params["taper2"] = valueOrExpr(d.taper2, parseAngle)!;
  // Operation and the Target Bodies (dialogs.rs:7874, extrude_targets): picked for Join and Cut; an edited Intersect keeps
  // the targets it has without an input for them, as upstream keeps them in the dialog's extra.
  const operation = d.operation ?? "new";
  if (operation !== "new") params["operation"] = operation;
  if (operation !== "new" && d.targets?.length) params["targets"] = [...d.targets];
  Object.assign(params, stepParams(operation === "new" && d.features ? [] : d.features, "target_features", d.editing));
  // "all" left alone goes back as "all" even while the sketch lists no region: the step takes whatever its sketch has.
  if (d.editing && d.all) return { op: "amend", stepId: d.editing, params: { ...amendShape(params, d), profiles: "all" } };
  if (!d.profiles.length) return d.sketch || d.editing ? "select a profile: click a closed region of the sketch" : "select a profile: finish a sketch with a closed loop first";
  const profiles = d.profiles.map((p) => ("curves" in p ? { curves: [...p.curves] } : { point: [p.point[0], p.point[1]] as [number, number] }));
  // The selection the default takes goes as the default (no profiles), so the step records the rule and keeps following
  // the sketch through Edit Sketch, where curve picks would stop matching an outline that changed.
  const asDefault = d.defaults !== undefined && sameRegions(d.profiles, d.defaults);
  if (d.editing) return { op: "amend", stepId: d.editing, params: { ...amendShape(params, d), profiles: asDefault ? null : profiles } };
  return { op: "solid.extrude", params: { sketch: d.sketch!, ...params, ...(asDefault ? {} : { profiles }) } };
}

/** Edit Extrude's Direction for a step's params: Symmetric, Two Sides when it has a second side, else One Side. */
export function extrudeDirection(p: Readonly<Record<string, unknown>>): "one" | "two" | "symmetric" {
  return p["extent"] === "symmetric" ? "symmetric" : p["distance2"] !== undefined || p["through_all2"] === true ? "two" : "one";
}

/** Edit Extrude's fields for where a step runs (the inverse of extrudeCall's): Extent Type, the To object and its offset,
 *  the second side and the tapers. A recorded To point (on no body) has no object to show: the dialog asks for one. */
export function extrudeExtentFields(p: Readonly<Record<string, unknown>>): Partial<Extract<Dialog, { kind: "extrude" }>> {
  const out: { -readonly [K in keyof Extract<Dialog, { kind: "extrude" }>]?: Extract<Dialog, { kind: "extrude" }>[K] } = {};
  // A number shows with its unit, an expression as typed.
  const text = (v: unknown, unit: string) => (typeof v === "number" || typeof v === "string" ? fieldText(v, unit) : undefined);
  if (p["through_all"] === true || p["extent"] === "through_all") out.extent = "all";
  if (p["to"] !== undefined) {
    out.extent = "to";
    const to = p["to"] as Record<string, { step?: unknown; role?: unknown }>;
    const kind = "face" in to ? "face" : "vertex" in to ? "vertex" : null;
    const ref = kind ? to[kind] : undefined;
    out.to = kind && typeof ref?.step === "string" && typeof ref.role === "string" ? { ref: { [kind]: { step: ref.step, role: ref.role } } as ExtrudeTo, label: `${kind === "face" ? "Face" : "Corner"} ${ref.role}` } : null;
    if (p["to_offset"] !== undefined) out.toOffset = text(p["to_offset"], "mm")!;
  }
  if (p["through_all2"] === true) out.extent2 = "all";
  if (p["distance2"] !== undefined) out.distance2 = text(p["distance2"], "mm")!;
  if (p["taper"] !== undefined) out.taper = text(p["taper"], "deg")!;
  if (p["taper2"] !== undefined) out.taper2 = text(p["taper2"], "deg")!;
  const held = EXTENT_KEYS.slice(3).filter((k) => p[k] !== undefined);
  if (held.length) out.held = held;
  return out;
}

/** The keys that say where an extrude runs: an edit sends each, null for one that goes away. */
const EXTENT_KEYS = ["distance", "extent", "direction", "through_all", "to", "to_offset", "distance2", "through_all2", "taper", "taper2"] as const;

/** Edit Extrude's amend of the shape keys: keys that go away are set to null (DocumentLog.fold removes them). Operation and
 *  targets go along once the dialog has an operation (the step had one, or it was chosen), so a plain edit of a new
 *  body's extrude amends what it always did. */
function amendShape(params: Record<string, unknown>, d: Extract<Dialog, { kind: "extrude" }>): Record<string, unknown> {
  // distance, extent and direction always go (as they did before the other keys came); the others when the step holds
  // them or the edit sets them, so an edit of an extrude by a distance amends what it always did.
  const sent = EXTENT_KEYS.filter((k, i) => i < 3 || params[k] !== undefined || d.held?.includes(k));
  const shape: Record<string, unknown> = Object.fromEntries(sent.map((k) => [k, params[k] ?? null]));
  if (d.operation !== undefined) Object.assign(shape, { operation: params["operation"] ?? null, targets: params["targets"] ?? null, ...("target_features" in params ? { target_features: params["target_features"] } : {}) });
  return shape;
}

/** The Combine dialog's call (dialogs.rs:9153-9190): the target, the tools other than it, the operation, Keep Tools. */
export function combineCall(d: Extract<Dialog, { kind: "combine" }>): OpCall | string {
  if (!d.target) return "select the target body";
  const tools = d.tools.filter((t) => t !== d.target);
  if (!tools.length && !d.features?.length) return "select tool bodies";
  const params = { target: d.target, ...(tools.length ? { tools } : {}), ...stepParams(d.features, "tool_features", d.editing), operation: d.operation, keep_tools: d.keepTools };
  if (d.editing) return { op: "amend", stepId: d.editing, params: { ...(tools.length ? {} : { tools: null }), ...params } };
  return { op: "solid.combine", params: params as Extract<OpCall, { op: "solid.combine" }>["params"] };
}

/** Upstream's dialog.no_shown_body_show_one (assets/locales/en.json): a new Emboss with no Target Face while every body is
 *  hidden. */
export const NO_SHOWN_BODY = "No shown body to change: show one";

/** The bodies the view shows, in the design's order, when some are hidden; null when every body is shown (upstream
 *  shown_scope, crates/engine/src/cmd/features.rs). A hidden name no body has any more (renamed, undone) hides nothing.
 *  A mesh body shown beside a solid is left out: a join and a cut that name one are refused (shown_scope_for, #36141).
 *  Meshes alone stay, for that refusal to say how to go on (Convert Mesh). */
export function shownScope(bodies: readonly Pick<BodyView, "name" | "mesh">[], hidden: ReadonlySet<string>): string[] | null {
  if (bodies.every((b) => !hidden.has(b.name))) return null;
  const shown = bodies.filter((b) => !hidden.has(b.name));
  const solids = shown.filter((b) => !b.mesh);
  return (solids.length ? solids : shown).map((b) => b.name);
}

/** The hidden bodies a previewed Join takes in, in the design's order: those the preview changes, or no longer has
 *  because another body took them in (dialogs_targets.rs hidden_joined_note, upstream #28521). Nothing in the view tells
 *  that a Join with no Target Bodies reaches them too. */
export function hiddenJoined(committed: readonly BodyView[], preview: readonly BodyView[], hidden: ReadonlySet<string>): string[] {
  const now = new Map(preview.map((b) => [b.name, b.meshId]));
  return committed.filter((b) => hidden.has(b.name) && b.placement === undefined && now.get(b.name) !== b.meshId).map((b) => b.name);
}

/** The Emboss dialog's call (dialogs.rs Kind::Emboss apply): the profiles as Extrude sends them, the depth, the mode, the
 *  face when one is picked, and the offsets and angle when their fields are filled (upstream leaves an empty one out).
 *  `shown` (shownScope): a new Emboss with no Target Face changes only the shown bodies, named as its `targets`, and with
 *  none shown it has nothing to change (upstream op_auto.rs scope_targets); an edit keeps what it was saved with. */
export function embossCall(d: Extract<Dialog, { kind: "emboss" }>, shown: readonly string[] | null = null): OpCall | string {
  const depth = parseLength(d.depth);
  if (depth === null || depth <= 0) return `Depth must be a positive length such as 1 or 1 mm ${unported().expressionsInNuoCAD}`;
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

/** A recorded Target Face (an emboss's or an engrave's) as the dialog holds it, or null. */
function targetFace(v: unknown): Extract<Dialog, { kind: "emboss" }>["face"] {
  const f = v as { step?: unknown; role?: unknown } | null | undefined;
  return f && typeof f.step === "string" && typeof f.role === "string" ? { ref: { step: f.step, role: f.role }, label: f.role } : null;
}

/** The Emboss dialog's fields for a recorded solid.emboss, but its profiles. */
export function embossFields(p: Readonly<Record<string, unknown>>): Pick<Extract<Dialog, { kind: "emboss" }>, "face" | "depth" | "mode" | "offsetX" | "offsetY" | "angle"> {
  return {
    face: targetFace(p["face"]),
    depth: fieldText(p["depth"], "mm"),
    mode: p["mode"] === "deboss" ? "deboss" : "emboss",
    offsetX: fieldText(p["offset_x"], "mm"),
    offsetY: fieldText(p["offset_y"], "mm"),
    angle: fieldText(p["angle"], "deg"),
  };
}

/** The Engrave dialog's fields for a recorded solid.engrave. */
export function engraveFields(p: Readonly<Record<string, unknown>>): Pick<Extract<Dialog, { kind: "engrave" }>, "curves" | "face" | "shape" | "angle" | "tip" | "diameter" | "depth"> {
  const t = (p["tool"] ?? {}) as { shape?: unknown; angle?: unknown; tip_diameter?: unknown; diameter?: unknown; depth?: unknown };
  return {
    curves: Array.isArray(p["curves"]) ? p["curves"].map(String) : [],
    face: targetFace(p["face"]),
    shape: t.shape === "ball" || t.shape === "flat" ? t.shape : "v",
    angle: fieldText(t.angle, "deg", "90 deg"),
    tip: fieldText(t.tip_diameter, "mm"),
    diameter: fieldText(t.diameter, "mm", "2 mm"),
    depth: fieldText(t.depth, "mm"),
  };
}

/** The Engrave dialog's call (NuoCAD's own solid.engrave): the sketch, its picked curves (none: every drawn curve, the
 *  key left out), the tool as its shape takes it (a V's empty Tip Diameter left out), and the face when one is picked. */
export function engraveCall(d: Extract<Dialog, { kind: "engrave" }>): OpCall | string {
  const depth = parseLength(d.depth);
  if (depth === null || depth <= 0) return `Depth must be a positive length such as 1 or 1 mm ${unported().expressionsInNuoCAD}`;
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

/** Operation and Target Bodies as a pipe, a sweep or a coil takes them: New Body sends neither; none picked is All (no targets). */
export function operationParams(d: { readonly operation?: "new" | "join" | "cut" | "intersect"; readonly targets?: readonly string[]; readonly features?: readonly StepPick[]; readonly editing?: string }): { operation?: string; targets?: string[]; target_features?: string[] | null } {
  const operation = d.operation ?? "new";
  if (operation === "new") return stepParams(d.features && [], "target_features", d.editing);
  return { operation, ...(d.targets?.length ? { targets: [...d.targets] } : {}), ...stepParams(d.features, "target_features", d.editing) };
}

/** The Pipe dialog's call (upstream dialogs.rs:11250-11262): the path's curves, which must be of one sketch, Diameter,
 *  and Wall for a hollow pipe. Edit Pipe amends every key, emptied ones as null. */
export function pipeCall(d: Extract<Dialog, { kind: "pipe" }>): OpCall | string {
  if (!d.path.length) return "select the path first: click curves of a sketch";
  const sketch = d.path[0]!.sketch;
  if (d.path.some((x) => x.sketch !== sketch)) return "the path curves must be in one sketch";
  const diameter = parseLength(d.diameter);
  if (diameter === null || diameter <= 0) return `Diameter must be a positive length such as 5 or 5 mm ${unported().expressionsInNuoCAD}`;
  let wall: number | undefined;
  if (d.hollow) {
    if (!d.wall.trim()) return "type a wall thickness for a hollow pipe";
    const w = parseLength(d.wall);
    if (w === null || w <= 0 || w >= diameter / 2) return "Wall must be a length above 0 and below half the diameter";
    wall = w;
  }
  const params: Record<string, unknown> = { path_sketch: sketch, path: d.path.map((x) => x.curve), diameter, ...(wall !== undefined ? { wall } : {}), ...operationParams(d) };
  if (d.editing) return { op: "amend", stepId: d.editing, params: { wall: null, operation: null, targets: null, ...params } };
  return { op: "execute", id: "solid.pipe", params };
}

/** The Sweep dialog's call (upstream dialogs.rs:10906-10956, dialogs_sweep.rs:338-348): the profiles as Extrude sends
 *  them, the path's curves (those of the first curve's sketch by id, others as {sketch, curve}), Orientation (Turn with
 *  Path sends none, Keep as Drawn "parallel", Follow Direction its vector), Twist (none while empty or 0), Operation and
 *  Target Bodies. */
export function sweepCall(d: Extract<Dialog, { kind: "sweep" }>): OpCall | string {
  if (!d.sketch || (!d.profiles.length && !(d.editing && d.all))) return "select profiles first: click closed regions of a sketch";
  if (!d.path.length) return "select the path first: click curves of a sketch (Path)";
  const home = d.path[0]!.sketch;
  const path = d.path.map((x) => (x.sketch === home ? x.curve : { sketch: x.sketch, curve: x.curve }));
  if (d.orientation === "direction" && !d.direction) return `Follow Direction needs a direction, which the dialog cannot pick yet ${unported().option}: use Turn with Path or Keep as Drawn`;
  const orientation = d.orientation === "parallel" ? "parallel" : d.orientation === "direction" ? [...d.direction!] : undefined;
  const twist = valueOrExpr(d.twist ?? "", parseAngle);
  if (typeof twist === "number" && Math.abs(twist) > MAX_TWIST_DEG) return `Twist must be within four turns (${MAX_TWIST_DEG} deg) either way`;
  const params: Record<string, unknown> = { path_sketch: home, path, ...(orientation !== undefined ? { orientation } : {}), ...(twist ? { twist } : {}), ...operationParams(d) };
  const asDefault = d.defaults !== undefined && sameRegions(d.profiles, d.defaults);
  const profiles = d.editing && d.all ? "all" : asDefault ? undefined : profilePicks(d.profiles);
  if (d.editing) return { op: "amend", stepId: d.editing, params: { orientation: null, twist: null, operation: null, targets: null, sketch: d.sketch, ...params, profiles: profiles ?? null } };
  return { op: "execute", id: "solid.sweep", params: { sketch: d.sketch, ...params, ...(profiles !== undefined ? { profiles } : {}) } };
}

export type HoleDialogState = Extract<Dialog, { kind: "hole" }>;

/** Default state for a fresh Hole dialog (upstream dialogs.rs hole_defaults). */
export function newHoleDialog(overrides: Partial<Omit<HoleDialogState, "kind">> = {}): HoleDialogState {
  return {
    kind: "hole",
    placement: "point",
    position: null,
    positionLabel: null,
    sketch: null,
    points: [],
    flip: false,
    holeType: "simple",
    tapType: "simple",
    extent: "distance",
    angled: true,
    diameter: "10 mm",
    depth: "15 mm",
    to: null,
    tipAngle: "118 deg",
    cbDiameter: "16 mm",
    cbDepth: "5 mm",
    csDiameter: "16 mm",
    csAngle: "90 deg",
    headClearance: "",
    clearanceSize: "M5",
    clearanceFit: "normal",
    head: "",
    headGap: `${HEAD_GAP_MM} mm`,
    thread: "M8",
    threadClass: "6H",
    modeled: false,
    threadFullDepth: true,
    threadDepth: "10 mm",
    hand: "right",
    ...overrides,
  };
}

/** Populate Edit Hole from a stored `solid.hole` step's params. */
export function holeDialogFromParams(stepId: string, p: Record<string, unknown>): HoleDialogState {
  // A recorded number shows with its unit, an expression as typed (fieldText).
  const num = (v: unknown, unit: string, fallback: string) => fieldText(v, unit, fallback);
  const useSketch = typeof p["sketch"] === "string";
  const posArr = Array.isArray(p["position"]) && p["position"].length === 3 ? (p["position"] as [number, number, number]) : null;
  const rawClearance = typeof p["clearance"] === "string" ? p["clearance"] : "";
  const rawThread = typeof p["thread"] === "string" ? p["thread"] : "";
  const tapType: HoleDialogState["tapType"] = rawThread ? "tapped" : rawClearance ? "clearance" : "simple";
  const fit = typeof p["fit"] === "string" ? (normalizeFit(p["fit"]) ?? "normal") : "normal";
  const rawHead = typeof p["head"] === "string" ? (headStandard(p["head"]) ?? "") : "";
  const rawType = typeof p["type"] === "string" ? p["type"] : "";
  const holeType: HoleDialogState["holeType"] =
    rawType === "counterbore" || (rawHead === "ISO 4762" || rawHead === "ISO 7380-1")
      ? "counterbore"
      : rawType === "countersink" || rawHead === "ISO 10642"
        ? "countersink"
        : "simple";
  const toRaw = p["to"] as
    | { face?: { step?: unknown; role?: unknown }; vertex?: { step?: unknown; role?: unknown }; point?: unknown }
    | undefined;
  const toPt = Array.isArray(toRaw?.point) && toRaw.point.length === 3 && toRaw.point.every((x) => typeof x === "number")
    ? (toRaw.point as [number, number, number])
    : null;
  const to: HoleDialogState["to"] =
    toRaw?.face && typeof toRaw.face.step === "string" && typeof toRaw.face.role === "string"
      ? { ref: { face: { step: toRaw.face.step, role: toRaw.face.role } }, label: toRaw.face.role }
      : toRaw?.vertex && typeof toRaw.vertex.step === "string" && typeof toRaw.vertex.role === "string"
        ? { ref: { vertex: { step: toRaw.vertex.step, role: toRaw.vertex.role } }, label: toRaw.vertex.role }
        : toPt
          ? { ref: { point: toPt }, label: `(${toPt.map((c) => Number(c.toFixed(2))).join(", ")})` }
          : null;
  const extent: HoleDialogState["extent"] = to || p["to"] !== undefined ? "to" : typeof p["depth"] === "number" || typeof p["depth"] === "string" ? "distance" : "all";
  const clearanceSize = rawClearance ? (clearanceSizeName(rawClearance) ?? rawClearance) : "M5";
  const gapVal = typeof p["head_gap"] === "number" && Number.isFinite(p["head_gap"]) && p["head_gap"] >= 0 ? p["head_gap"] : HEAD_GAP_MM;
  const parsedT = rawThread ? parseTappedThread(rawThread) : null;
  const defaultDia =
    tapType === "clearance"
      ? (clearanceDiameter(clearanceSize, fit) ?? 5.5)
      : tapType === "tapped" && parsedT?.ok
        ? parsedT.thread.tapDrill
        : 10;
  const cbAuto = rawHead === "ISO 4762" || rawHead === "ISO 7380-1" ? headCounterbore(rawHead, clearanceSize, gapVal) : null;
  const csAuto = rawHead === "ISO 10642" ? headCountersink(rawHead, clearanceSize, gapVal) : null;
  const tipVal = typeof p["tip_angle"] === "number" ? p["tip_angle"] : undefined;
  // A tip angle given as an expression is a drill point (a flat bottom records no tip_angle, or 180).
  const tipExpr = typeof p["tip_angle"] === "string" ? p["tip_angle"] : undefined;
  const angled = tipExpr !== undefined || (tipVal !== undefined ? tipVal < 180 : rawType === "drilled");
  const dirRaw = p["direction"];
  const direction: readonly [number, number, number] | undefined =
    Array.isArray(dirRaw) && dirRaw.length === 3 && dirRaw.every((x) => typeof x === "number" && Number.isFinite(x))
      ? [dirRaw[0]!, dirRaw[1]!, dirRaw[2]!]
      : dirRaw && typeof dirRaw === "object" && !Array.isArray(dirRaw) &&
          typeof (dirRaw as Record<string, unknown>)["x"] === "number" &&
          typeof (dirRaw as Record<string, unknown>)["y"] === "number" &&
          typeof (dirRaw as Record<string, unknown>)["z"] === "number"
        ? [(dirRaw as { x: number; y: number; z: number }).x, (dirRaw as { x: number; y: number; z: number }).y, (dirRaw as { x: number; y: number; z: number }).z]
        : undefined;
  const fromPosition = p["from_position"] === true ? true : undefined;
  const single = p["single"] === true ? true : undefined;
  const series = typeof p["series"] === "string" && p["series"].trim() ? p["series"].trim() : undefined;
  return newHoleDialog({
    placement: useSketch ? "sketch" : "point",
    position: posArr,
    positionLabel: posArr ? `(${posArr.map((c) => Number(c.toFixed(2))).join(", ")})` : null,
    sketch: useSketch ? String(p["sketch"]) : null,
    points: Array.isArray(p["points"]) ? p["points"].map(String) : [],
    flip: p["flip"] === true,
    holeType,
    tapType,
    extent,
    angled,
    diameter: num(p["diameter"], "mm", `${defaultDia} mm`),
    depth: num(p["depth"], "mm", "15 mm"),
    to,
    tipAngle: num(tipExpr ?? (tipVal !== undefined && tipVal < 180 ? tipVal : undefined), "deg", "118 deg"),
    cbDiameter: num(p["cb_diameter"], "mm", cbAuto ? `${cbAuto[0]} mm` : "16 mm"),
    cbDepth: num(p["cb_depth"], "mm", cbAuto ? `${cbAuto[1]} mm` : "5 mm"),
    csDiameter: num(p["cs_diameter"], "mm", csAuto !== null ? `${csAuto} mm` : "16 mm"),
    csAngle: num(p["cs_angle"], "deg", "90 deg"),
    headClearance: typeof p["head_clearance"] === "string" || (typeof p["head_clearance"] === "number" && p["head_clearance"] > 0) ? fieldText(p["head_clearance"], "mm") : "",
    clearanceSize,
    clearanceFit: fit,
    head: rawHead,
    headGap: num(p["head_gap"], "mm", `${HEAD_GAP_MM} mm`),
    thread: rawThread || "M8",
    threadClass: typeof p["thread_class"] === "string" ? p["thread_class"] : "",
    modeled: p["modeled"] === true,
    threadFullDepth: typeof p["thread_depth"] !== "number" && typeof p["thread_depth"] !== "string",
    threadDepth: num(p["thread_depth"], "mm", "10 mm"),
    hand: p["hand"] === "left" ? "left" : "right",
    ...(fromPosition ? { fromPosition } : {}),
    ...(direction ? { direction } : {}),
    ...(single ? { single } : {}),
    ...(series ? { series } : {}),
    editing: stepId,
  });
}

/** The Hole dialog's call (upstream dialogs.rs Hole apply): simple, counterbore or countersink, with Simple, Clearance
 *  (ISO 273 + optional screw head recess) or Tapped (cosmetic or modeled) sizing, placed on a face point or at sketch points. */
export function holeCall(
  d: HoleDialogState,
  shown: readonly string[] | null = null,
  sketchFaceBody: string | null = null,
): OpCall | string {
  const params: Record<string, unknown> = {};
  if (d.placement === "sketch") {
    if (!d.sketch) return "select a finished sketch with hole points";
    params["sketch"] = d.sketch;
    if (d.points.length) params["points"] = [...d.points];
    if (d.single) {
      params["single"] = true;
      if (d.direction) params["direction"] = [...d.direction];
    } else if (d.flip) {
      params["flip"] = true;
    }
  } else {
    if (!d.position) return "select a point on a face in the viewport";
    params["position"] = [...d.position];
    if (d.fromPosition) params["from_position"] = true;
    if (d.direction) params["direction"] = [...d.direction];
  }

  // Each length and angle box takes a number or an expression (valueOrExpr): a number is checked here as before, and
  // compared with what the size or head would make so a value left at that is not recorded; an expression goes as typed
  // (the core evaluates and checks it).
  const len = (t: string) => valueOrExpr(t, parseLength);
  const ang = (t: string) => valueOrExpr(t, parseAngle);
  const positive = (v: number | string | null): v is number | string => v !== null && (typeof v === "string" || v > 0);
  const differs = (v: number | string, auto: number | null | undefined) => typeof v === "string" || auto === null || auto === undefined || Math.abs(v - auto) > 1e-6;

  // Sizing: Simple, Clearance (ISO 273 + optional screw head), or Tapped (cosmetic)
  let headMatches = false;
  let headCbAuto: readonly [number, number] | null = null;
  let headCsAuto: number | null = null;

  if (d.tapType === "clearance") {
    const size = d.clearanceSize.trim();
    const tableDia = clearanceDiameter(size, d.clearanceFit);
    if (tableDia === null) return `Clearance size \`${size}\` is not in ISO 273 (M1.6 to M64)`;
    params["clearance"] = size;
    params["fit"] = d.clearanceFit;
    const dia = len(d.diameter);
    if (!positive(dia)) return `Diameter must be a positive length such as 5.5 or 5.5 mm${OR_EXPR}`;
    if (differs(dia, tableDia)) params["diameter"] = dia;

    if (d.head) {
      const wantType = d.head === "ISO 10642" ? "countersink" : "counterbore";
      if (wantType === d.holeType) {
        const dim = screwHeadDimensions(d.head, size);
        if (!dim.ok) return dim.error;
        headMatches = true;
        params["head"] = d.head;
        const gap = len(d.headGap) ?? HEAD_GAP_MM;
        if (typeof gap === "number" && gap < 0) return `Head gap must be a non-negative length such as 0.5 mm${OR_EXPR}`;
        if (differs(gap, HEAD_GAP_MM)) params["head_gap"] = gap;
        // A gap given as an expression has no number here: the recess the head makes is not known, so its boxes are sent.
        if (typeof gap === "number") {
          if (wantType === "counterbore") headCbAuto = headCounterbore(d.head, size, gap);
          else headCsAuto = headCountersink(d.head, size, gap);
        }
      }
    }
  } else if (d.tapType === "tapped") {
    const t = d.thread.trim();
    const parsed = parseTappedThread(t);
    if (!parsed.ok) return parsed.error;
    params["thread"] = t;
    if (d.series) params["series"] = d.series;
    // A modelled thread is cut at its basic size: it has no class (solid.hole refuses one).
    if (d.modeled) params["modeled"] = true;
    else if (d.threadClass.trim()) params["thread_class"] = d.threadClass.trim();
    if (d.hand === "left") params["hand"] = "left";
    if (!d.threadFullDepth) {
      const td = len(d.threadDepth);
      if (!positive(td)) return `Thread depth must be a positive length such as 10 mm${OR_EXPR}`;
      params["thread_depth"] = td;
    }
    const dia = len(d.diameter);
    if (!positive(dia)) return `Drill diameter must be a positive length${OR_EXPR}`;
    if (differs(dia, parsed.thread.tapDrill)) params["diameter"] = dia;
  } else {
    const dia = len(d.diameter);
    if (!positive(dia)) return `Diameter must be a positive length such as 10 or 10 mm${OR_EXPR}`;
    params["diameter"] = dia;
  }

  // Hole Type & Recess
  if (d.holeType === "counterbore") {
    params["type"] = "counterbore";
    const cbDia = len(d.cbDiameter);
    const cbDep = len(d.cbDepth);
    if (!positive(cbDia)) return `Counterbore diameter must be a positive length${OR_EXPR}`;
    if (!positive(cbDep)) return `Counterbore depth must be a positive length${OR_EXPR}`;
    if (!headMatches || differs(cbDia, headCbAuto?.[0])) params["cb_diameter"] = cbDia;
    if (!headMatches || differs(cbDep, headCbAuto?.[1])) params["cb_depth"] = cbDep;
  } else if (d.holeType === "countersink") {
    params["type"] = "countersink";
    const csDia = len(d.csDiameter);
    const csAng = ang(d.csAngle);
    if (!positive(csDia)) return `Countersink diameter must be a positive length${OR_EXPR}`;
    if (csAng === null || (typeof csAng === "number" && (csAng <= MIN_HOLE_ANGLE_DEG || csAng >= 180))) return `Countersink angle must be more than ${MIN_HOLE_ANGLE_DEG} and less than 180 deg${OR_EXPR}`;
    if (!headMatches || differs(csDia, headCsAuto)) params["cs_diameter"] = csDia;
    if (!headMatches || differs(csAng, 90)) params["cs_angle"] = csAng;
    const hc = len(d.headClearance);
    if (typeof hc === "number" && hc < 0) return `Head clearance must be a non-negative length${OR_EXPR}`;
    if (hc !== null && hc !== 0) params["head_clearance"] = hc;
  } else {
    params["type"] = "simple";
  }

  // Extent & Drill Point
  if (d.extent === "distance") {
    const dep = len(d.depth);
    if (!positive(dep)) return `Depth must be a positive length such as 15 or 15 mm${OR_EXPR}`;
    params["depth"] = dep;
  } else if (d.extent === "to") {
    if (!d.to) return "select the To face or corner in the viewport";
    params["to"] = d.to.ref;
  }
  if (d.extent !== "all" && d.angled) {
    const tip = ang(d.tipAngle);
    if (tip === null || (typeof tip === "number" && (tip <= MIN_HOLE_ANGLE_DEG || tip > 180))) return `Drill tip angle must be more than ${MIN_HOLE_ANGLE_DEG} and at most 180 deg${OR_EXPR}`;
    params["tip_angle"] = tip;
  }

  if (d.editing) {
    const cleared: Record<string, unknown> = {
      position: null,
      from_position: null,
      sketch: null,
      points: null,
      flip: null,
      single: null,
      direction: null,
      diameter: null,
      clearance: null,
      fit: null,
      head: null,
      head_gap: null,
      depth: null,
      to: null,
      type: null,
      tip_angle: null,
      cb_diameter: null,
      cb_depth: null,
      cs_diameter: null,
      cs_angle: null,
      head_clearance: null,
      thread: null,
      series: null,
      thread_class: null,
      thread_depth: null,
      modeled: null,
      hand: null,
      ...params,
    };
    return { op: "amend", stepId: d.editing, params: cleared };
  }
  if (shown) {
    if (!shown.length) return NO_SHOWN_BODY;
    if (d.placement === "point") {
      params["targets"] = [...shown];
    } else if (sketchFaceBody) {
      if (!shown.includes(sketchFaceBody)) return NO_SHOWN_BODY;
      // Visible face-sketch host body: let replay target that single visible host body rather than widening to all shown.
    } else {
      params["targets"] = [...shown];
    }
  }
  return { op: "execute", id: "solid.hole", params };
}

/** Region picks as the commands take them. */
export function profilePicks(picks: readonly ProfilePick[]): unknown[] {
  return picks.map((p) => ("curves" in p ? { curves: [...p.curves] } : { point: [p.point[0], p.point[1]] }));
}

/** Whether two region selections name the same regions (each by its pick), in any order. */
export function sameRegions(a: readonly ProfilePick[], b: readonly ProfilePick[]): boolean {
  const ka = a.map(pickKey).sort(), kb = b.map(pickKey).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i]);
}

/** What a full round asks for (upstream ui.fillet_full_round_tip). */
export const FULL_ROUND_TIP = "Pick three flat faces on one solid. Start with a side, then pick the end to round and the parallel side. The sides set the radius.";

export function filletCall(d: Extract<Dialog, { kind: "fillet" }>): OpCall | string {
  if (d.type === "full_round") {
    if (d.faces?.length !== 3) return FULL_ROUND_TIP;
    const params = { type: "full_round" as const, faces: d.faces.map((f) => f.ref) };
    // An edit may turn a round of edges into one: what that took goes.
    return d.editing ? { op: "amend", stepId: d.editing, params: { ...params, edges: null, radius: null } } : { op: "solid.fillet", params };
  }
  const radius = valueOrExpr(d.radius, parseLength);
  if (radius === null || (typeof radius === "number" && radius <= 0)) return `Radius must be a positive length such as 2 or 2 mm${OR_EXPR}`;
  // An {all} fillet's edges left alone go back as {all}: it keeps rounding every edge of its body.
  if (d.editing && d.all !== undefined) return { op: "amend", stepId: d.editing, params: { edges: { all: d.all }, radius } };
  if (!d.edges.length) return "select edges first";
  const edges = d.edges.map(edgeNow);
  // An edit that turned a full round into a round of edges.
  if (d.editing) return { op: "amend", stepId: d.editing, params: { ...(d.faces ? { type: null, faces: null } : {}), ...(d.edges === d.editedEdges ? {} : { edges }), radius } };
  // The protocol's fillet radius is typed a number; the core takes an expression's text there too (exprFields.ts).
  return { op: "solid.fillet", params: { edges, radius } };
}

/** An edge picked, by the name it has now: the app's amends are read so (store.ts asShown). */
const edgeNow = (e: EdgePick): EdgePick["ref"] => e.match ?? e.ref;

/** Chamfer Type's choices, as upstream names them. */
export const CHAMFER_TYPES: Readonly<Record<Extract<Dialog, { kind: "chamfer" }>["size"], string>> = { equal: "Equal Distance", two: "Two Distances", angle: "Distance and Angle" };

/** Corners' choices, as upstream names them. */
export const CHAMFER_CORNERS: Readonly<Record<Extract<Dialog, { kind: "chamfer" }>["corner"], string>> = { mitre: "Mitre", chamfer: "Chamfer" };

/** The corners a Chamfer dialog stands for: a mitre for two distances or an angle, whose corners are not cut flat, except
 *  in a chamfer that was made when all were. */
export const chamferCorner = (d: Extract<Dialog, { kind: "chamfer" }>): "mitre" | "chamfer" => (d.size === "equal" || d.cornerWas === "flat" ? d.corner : "mitre");

/** The Chamfer dialog's call: the sizes its type shows, Flip where the two faces differ, and Corners when they
 *  are not what the chamfer has (a new one: a mitre). An edit clears the sizes the type does not use, so a change of type
 *  leaves no second size behind. */
export function chamferCall(d: Extract<Dialog, { kind: "chamfer" }>): OpCall | string {
  const positive = (v: number | string | null): v is number | string => v !== null && !(typeof v === "number" && v <= 0);
  const distance = valueOrExpr(d.distance, parseLength);
  if (!positive(distance)) return `Distance must be a positive length such as 1 or 1 mm${OR_EXPR}`;
  const sizes: Record<string, unknown> = { distance };
  if (d.size === "two") {
    const second = valueOrExpr(d.distance2, parseLength);
    if (!positive(second)) return `Distance 2 must be a positive length such as 1 or 1 mm${OR_EXPR}`;
    sizes["distance2"] = second;
  }
  if (d.size === "angle") {
    const angle = valueOrExpr(d.angle, parseAngle);
    if (!positive(angle) || (typeof angle === "number" && angle >= 180)) return `Angle must be more than 0 and less than 180 degrees, such as 45 or 45 deg${OR_EXPR}`;
    sizes["angle"] = angle;
  }
  if (d.size !== "equal" && d.flip) sizes["flip"] = true;
  const corner = chamferCorner(d);
  if (corner !== (d.cornerWas === "flat" ? "chamfer" : (d.cornerWas ?? "mitre"))) sizes["corner"] = corner;
  if (d.all === undefined && !d.edges.length) return "select edges first";
  // An {all} chamfer's edges left alone go back as {all}, as a fillet's.
  const edges = d.all !== undefined ? { all: d.all } : d.edges.map(edgeNow);
  if (d.editing) return { op: "amend", stepId: d.editing, params: { ...(d.edges === d.editedEdges ? {} : { edges }), distance2: null, angle: null, flip: null, ...sizes } };
  return { op: "execute", id: "solid.chamfer", params: { edges, ...sizes } };
}

/** The Chamfer dialog's sizes and corners for a stored `solid.chamfer` step's params (Edit Feature); `flat`: one made when
 *  every corner was cut flat (StepParams.flatCorners). */
export function chamferFields(p: Readonly<Record<string, unknown>>, flat = false): Pick<Extract<Dialog, { kind: "chamfer" }>, "size" | "distance" | "distance2" | "angle" | "flip" | "corner" | "cornerWas"> {
  const has = (k: string) => p[k] !== undefined && p[k] !== null;
  const corner = p["corner"] === "chamfer" || (!has("corner") && flat) ? "chamfer" : "mitre";
  return {
    size: has("distance2") ? "two" : has("angle") ? "angle" : "equal",
    distance: fieldText(p["distance"], "mm"),
    distance2: fieldText(p["distance2"], "mm", "1 mm"),
    angle: fieldText(p["angle"], "deg", "45 deg"),
    flip: p["flip"] === true,
    corner,
    cornerWas: !has("corner") && flat ? "flat" : corner,
  };
}

/** The Offset dialog's call (sketch_modify_ui.rs Mod::Offset build): the curves, the distance as typed (Flip reverses its
 *  side; Symmetric hides Flip), Chain, and for Two Sides the second distance the other way. In Construction mode
 *  (`construction`) the copies are construction geometry, in OK as in the preview (sketch_palette.rs
 *  construction_policy, upstream #37265). */
export function offsetCall(d: Extract<Dialog, { kind: "offset" }>, construction = false): OpCall | string {
  if (!d.curves.length) return "Select the curves to offset first";
  const distance = parseLength(d.distance);
  if (distance === null) return `Distance must be a length such as 2 or 2 mm ${unported().expressionsInNuoCAD}`;
  if (distance === 0) return "Distance must not be zero";
  const params: Extract<OpCall, { op: "sketch.edit"; command: "sketch.offset" }>["params"] = { curves: [...d.curves], distance };
  if (d.flip && d.mode !== "symmetric") params.flip = true;
  if (!d.chain) params.chain = false;
  if (d.mode === "symmetric") params.symmetric = true;
  if (construction) params.construction = true;
  if (d.mode === "two") {
    const d2 = parseLength(d.distance2);
    if (d2 === null || d2 === 0) return "Distance 2 must be a length such as 2 or 2 mm";
    // The other way is the value's size: a negative entry means the same distance.
    params.distance2 = Math.abs(d2);
  }
  return { op: "sketch.edit", command: "sketch.offset", params };
}

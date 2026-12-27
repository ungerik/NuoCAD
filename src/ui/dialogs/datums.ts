// The dialogs of the construction axes, points and planes of src/ops/construct.ts (ui-egui dialogs.rs Kind::Construct,
// Kind::Midplane, Kind::TangentPlane, Kind::PathPlane and dialogs_auto.rs at 0b976da3): one state for all of them, the call
// their OK sends, and the dialog an existing step opens again. Offset Plane and Plane at Angle are in planes.ts. A pick is
// kept as the command takes it, so an edited step goes back with the references it had. Nothing here needs a window: a
// demo's cards are made with it too (runtime/demo-track.ts).

import type { OpCall, Snapshot } from "../../runtime/protocol";
import type { Vec3 } from "../../kernel/types";
import { constructionRefs, isAutoCommand, isDatumCommand, methodLabel, methodsOf, parseGeoRef, pickedRef, slotsOf, type AutoCommand, type DatumCommand, type Need } from "../../ops/construct";
import { isObj } from "../../view/names";
import { parseAngle, parseLength, valueOrExpr } from "../sketch/snap";
import type { Sel } from "../store";
import { fieldText, OR_EXPR } from "./calls";
import { newAnglePlane, newOffsetPlane, planePickLabel, type AnglePlaneState, type OffsetPlaneState, type PlanePick } from "./planes";

export interface DatumDialogState {
  readonly kind: "datum";
  /** The command, or construct.plane, .axis or .point while the picks choose one (its References are `refs`). */
  readonly command: DatumCommand | AutoCommand;
  /** What is picked, by the param it goes into; a list param holds several. */
  readonly picks: Readonly<Record<string, readonly PlanePick[]>>;
  /** The param the next click fills. */
  readonly active: string;
  /** The values, as typed; absent while they stand at their defaults. */
  readonly t?: string;
  readonly angle?: string;
  readonly distance?: string;
  readonly chain?: boolean;
  readonly along?: boolean;
  readonly otherSide?: boolean;
  readonly reverse?: boolean;
  /** Plane, Axis or Point, where the dialog was opened as one of these: it has a Type row then. */
  readonly tool?: AutoCommand;
  /** With `command` a tool: the command that took the picks, as the preview answered, or the one tried first (firstTry);
   *  "" when that one did not take them. */
  readonly method?: string | undefined;
  readonly editing?: string;
}

type Value = "t" | "angle" | "distance" | "chain" | "along" | "otherSide";
/** The values each command has besides its references. */
const VALUES: Readonly<Record<string, readonly Value[]>> = {
  "construct.plane.offset": ["distance"],
  "construct.plane.at_angle": ["angle"],
  "construct.plane.tangent": ["angle"],
  "construct.plane.along_path": ["t", "chain", "along"],
  "construct.point.along_path": ["t", "chain"],
  "construct.point.edge_plane": ["otherSide"],
};
export const DEFAULTS = { t: "0.5", distance: "0 mm" } as const;
export const defaultAngle = (method: string): string => (method === "construct.plane.at_angle" ? "45 deg" : "0 deg");

/** The dialogs' titles and what their inputs are called (dialogs.rs construct_picks). */
const FORMS: Readonly<Record<DatumCommand, { readonly title: string; readonly inputs: Readonly<Record<string, string>> }>> = {
  "construct.axis.through_cylinder": { title: "AXIS THROUGH CYLINDER", inputs: { face: "Face" } },
  "construct.axis.normal_to_face": { title: "AXIS PERPENDICULAR TO FACE OR PLANE", inputs: { face: "Face or plane", point: "Point" } },
  "construct.axis.two_planes": { title: "AXIS THROUGH TWO PLANES", inputs: { a: "First plane", b: "Second plane" } },
  "construct.axis.two_points": { title: "AXIS THROUGH TWO POINTS", inputs: { a: "First point", b: "Second point" } },
  "construct.axis.edge": { title: "AXIS THROUGH EDGE", inputs: { edge: "Edge" } },
  "construct.point.vertex": { title: "POINT AT VERTEX", inputs: { point: "Point" } },
  "construct.point.two_edges": { title: "POINT THROUGH TWO EDGES", inputs: { a: "First edge", b: "Second edge" } },
  "construct.point.three_planes": { title: "POINT THROUGH THREE PLANES", inputs: { a: "First plane", b: "Second plane", c: "Third plane" } },
  "construct.point.center": { title: "POINT AT CENTER", inputs: { of: "Circle or sphere" } },
  "construct.point.edge_plane": { title: "POINT AT EDGE AND PLANE", inputs: { edge: "Edge", plane: "Plane" } },
  "construct.point.along_path": { title: "POINT ALONG PATH", inputs: { path: "Path" } },
  "construct.point.average": { title: "POINT AT AVERAGE OF POINTS", inputs: { points: "Points" } },
  "construct.plane.midplane": { title: "MIDPLANE", inputs: { a: "First plane", b: "Second plane" } },
  "construct.plane.two_edges": { title: "PLANE THROUGH TWO EDGES", inputs: { a: "First edge", b: "Second edge" } },
  "construct.plane.axis_point": { title: "PLANE THROUGH AXIS AND POINT", inputs: { axis: "Axis", point: "Point" } },
  "construct.plane.three_points": { title: "PLANE THROUGH THREE POINTS", inputs: { a: "First point", b: "Second point", c: "Third point" } },
  "construct.plane.tangent": { title: "TANGENT PLANE", inputs: { face: "Face", reference: "Reference plane", point: "At point" } },
  "construct.plane.along_path": { title: "PLANE ALONG PATH", inputs: { path: "Path" } },
  "construct.plane.perpendicular": { title: "PERPENDICULAR PLANE", inputs: { plane: "Plane", line: "Line" } },
  "construct.plane.square_to_line": { title: "PLANE THROUGH POINT, SQUARE TO LINE", inputs: { line: "Line", point: "Point" } },
};
const TOOL_TITLES: Readonly<Record<AutoCommand, string>> = { "construct.plane": "PLANE", "construct.axis": "AXIS", "construct.point": "POINT" };

export const datumTitle = (command: DatumDialogState["command"]): string => (isAutoCommand(command) ? TOOL_TITLES[command] : FORMS[command].title);

/** The command's name as the toolbar has it. */
export const datumLabel = (command: DatumDialogState["command"]): string => (isAutoCommand(command) ? { "construct.plane": "Plane", "construct.axis": "Axis", "construct.point": "Point" }[command] : methodLabel(command));

/** An input of a dialog: the param it fills, its label, and what it takes. */
export interface DatumInput {
  readonly key: string;
  readonly label: string;
  readonly need: Need | "any";
  readonly optional: boolean;
  /** How many picks it takes. */
  readonly max: number;
}

/** The most references Plane, Axis and Point take. */
const MAX_REFS = 3;

export function datumInputs(command: DatumDialogState["command"]): readonly DatumInput[] {
  if (isAutoCommand(command)) return [{ key: "refs", label: "References", need: "any", optional: false, max: MAX_REFS }];
  return slotsOf(command).map((s) => ({ key: s.key, label: FORMS[command].inputs[s.key]!, need: s.need, optional: s.optional === true, max: s.list ? Infinity : 1 }));
}

/** The values the dialog shows and sends: its command's, or those of the method the picks chose. */
export function datumValues(d: DatumDialogState): readonly Value[] {
  const method = isAutoCommand(d.command) ? (d.method ?? "") : d.command, values = VALUES[method] ?? [];
  const refs = d.picks["refs"] ?? [];
  // Tangent Plane's angle turns it from its reference; a plane through a point has no distance.
  const reference = isAutoCommand(d.command) ? refs.some((x) => PLANES.has(parseGeoRef(x.ref)?.kind ?? "")) : !!d.picks["reference"]?.length;
  return values.filter((v) => !(v === "angle" && method === "construct.plane.tangent" && !reference) && !(v === "distance" && refs.length > 1));
}

const PLANES: ReadonlySet<string> = new Set(["origin", "free", "plane", "sketchPlane"]);

/** The command Plane tries first for its picks: Offset Plane and Plane at Angle build only with a distance or an angle, so
 *  they are asked for with the one their dialogs start at (dialogs_auto.rs `choose` tries each method's dialog so). A
 *  sketch line alone is left to Plane Along Path (#17274). Null: the picks alone decide. */
function firstTry(command: DatumDialogState["command"], picks: readonly PlanePick[], shapeOf?: Shape): string | undefined {
  if (command !== "construct.plane" || !picks.length || picks.length > 2) return undefined;
  const plane = picks.findIndex((x) => fits(x.ref, "plane", shapeOf)), other = picks.find((_, i) => i !== plane);
  if (picks.length === 1) return plane === 0 ? "construct.plane.offset" : lineAlone(picks[0]!.ref, shapeOf) ? "construct.plane.at_angle" : undefined;
  // A round edge beside a plane is the point the plane goes through (Offset Plane takes it before an angle is needed).
  const round = parseGeoRef(other!.ref)?.kind === "edge" && shapeOf?.(other!.ref) === "round";
  return plane >= 0 && !round && fits(other!.ref, "line", shapeOf) ? "construct.plane.at_angle" : undefined;
}

/** An axis or a straight edge, which places a plane by itself. */
const lineAlone = (ref: unknown, shapeOf?: Shape): boolean => {
  const kind = parseGeoRef(ref)?.kind;
  return kind === "axis" || kind === "world" || (kind === "edge" && shapeOf?.(ref) === "straight");
};

/** What the sketch entities under the pointer may be, for an input: a line, any curve, a circle or arc, a point. */
export function sketchTakes(command: DatumDialogState["command"], need: DatumInput["need"]): readonly ("line" | "curve" | "circle" | "point")[] {
  switch (need) {
    // The curve itself crosses the plane.
    case "line": return command === "construct.point.edge_plane" ? ["curve"] : ["line"];
    case "point": return ["point", "circle"];
    case "centre": return ["circle"];
    case "path": return ["curve"];
    case "any": return ["point", "curve"];
    default: return [];
  }
}

/** What a click in the view may pick for each kind of input. Sketch entities are looked for beside these. */
export const NEED_ACCEPTS: Readonly<Record<DatumInput["need"], readonly Sel["kind"][]>> = {
  plane: ["plane", "cplane", "face"],
  face: ["plane", "cplane", "face"],
  line: ["edge", "face", "caxis"],
  point: ["vertex", "cpoint", "edge", "face"],
  centre: ["edge", "face"],
  path: ["edge"],
  any: ["vertex", "cpoint", "edge", "caxis", "face", "plane", "cplane"],
};

/** Whether a face is flat or round and an edge straight or round, where the design says. */
export type Shape = (ref: unknown) => "flat" | "round" | "straight" | null;

/** Whether a reference can stand in an input: by its kind, and for a face whether it is flat, for an edge whether it is
 *  straight, where the design says (`shapeOf`). What only the geometry tells is the command's to refuse. */
export function fits(ref: unknown, need: DatumInput["need"], shapeOf: Shape = () => null): boolean {
  if (need === "any") return true;
  const g = parseGeoRef(ref), shape = shapeOf(ref);
  switch (g?.kind) {
    case "origin": case "free": case "plane": case "sketchPlane": return need === "plane" || need === "face";
    case "world": case "axis": return need === "line";
    case "fixed": case "vertex": case "point": case "sketchPoint": return need === "point";
    case "sketchCurve": return need === "line" || need === "path" || need === "centre" || need === "point";
    case "edge": return need === "line" || need === "path" || ((need === "point" || need === "centre") && shape !== "straight");
    case "face": return need === "face" || (need === "plane" ? shape !== "round" : need !== "path" && shape !== "flat");
    default: return false;
  }
}

/** `picks` put into the command's inputs, each where it fits, every one if there is a way; else as many as fit, the first
 *  picked first. */
export function place(command: DatumDialogState["command"], picks: readonly PlanePick[], shapeOf?: Shape): Readonly<Record<string, readonly PlanePick[]>> {
  const inputs = datumInputs(command);
  // What fits nowhere is left out first: trying around it would double the ways with every pick of a list.
  // Of picks that fit the same inputs, no more than those inputs hold can matter.
  const alike = new Map<string, number>();
  const able = picks.map((pick) => ({ pick, in: inputs.filter((x) => fits(pick.ref, x.need, shapeOf)) })).filter((x) => {
    const key = x.in.map((y) => y.key).join(), n = (alike.get(key) ?? 0) + 1;
    alike.set(key, n);
    return n <= x.in.reduce((sum, y) => sum + y.max, 0);
  });
  const all = Math.min(able.length, inputs.reduce((n, x) => n + x.max, 0));
  let best: Record<string, readonly PlanePick[]> = {}, most = 0;
  const put = (i: number, into: Record<string, readonly PlanePick[]>, placed: number): boolean => {
    if (placed > most) (best = into), (most = placed);
    if (placed === all) return true;
    // Not even with every pick left would this way place more than the best one.
    if (placed + able.length - i <= most) return false;
    const { pick, in: takers } = able[i]!;
    for (const { key, max } of takers) {
      const has = into[key] ?? [];
      if (has.length < max && put(i + 1, { ...into, [key]: [...has, pick] }, placed + 1)) return true;
    }
    return put(i + 1, into, placed);
  };
  put(0, {}, 0);
  return best;
}

/** The input to fill next: the first that needs a pick and has none, else `now`. */
export function nextInput(command: DatumDialogState["command"], picks: DatumDialogState["picks"], now?: string): string {
  const inputs = datumInputs(command);
  return inputs.find((x) => !x.optional && !picks[x.key]?.length)?.key ?? now ?? inputs[0]!.key;
}

/** A fresh dialog of `command`, with what was selected in its inputs. */
export function newDatum(command: DatumDialogState["command"], selected: readonly PlanePick[] = [], shapeOf?: Shape): DatumDialogState {
  const picks = place(command, isAutoCommand(command) ? selected.slice(0, MAX_REFS) : selected, shapeOf);
  return { kind: "datum", command, picks, active: nextInput(command, picks), ...(isAutoCommand(command) ? { tool: command, method: firstTry(command, picks["refs"] ?? [], shapeOf) } : {}) };
}

/** The dialog with `pick` in its active input: in place of the one there, or beside those of a list (out of it when it is
 *  there already). */
export function putDatumPick(d: DatumDialogState, pick: PlanePick, shapeOf?: Shape): Partial<DatumDialogState> {
  const input = datumInputs(d.command).find((x) => x.key === d.active)!;
  const has = d.picks[d.active] ?? [], same = (x: PlanePick) => JSON.stringify(x.ref) === JSON.stringify(pick.ref);
  const now = input.max === 1 ? [pick] : has.some(same) ? has.filter((x) => !same(x)) : [...has, pick].slice(-input.max);
  const picks = { ...d.picks, [d.active]: now };
  return {
    picks,
    active: nextInput(d.command, picks, d.active),
    // Other picks may call for another method, which has other values.
    ...(isAutoCommand(d.command) ? { method: firstTry(d.command, now, shapeOf) } : {}),
  };
}

/** The dialog without pick `i` of input `key`. */
export function clearDatumPick(d: DatumDialogState, key: string, i: number, shapeOf?: Shape): Partial<DatumDialogState> {
  const now = (d.picks[key] ?? []).filter((_, k) => k !== i);
  return {
    picks: { ...d.picks, [key]: now },
    active: key,
    ...(isAutoCommand(d.command) ? { method: firstTry(d.command, now, shapeOf) } : {}),
  };
}

// ---- the Type row of Plane, Axis and Point ------------------------------------------------------------------------------

type ConstructDialog = DatumDialogState | OffsetPlaneState | AnglePlaneState;

/** A reference as construct.* takes it; Offset Plane and Plane at Angle hold a plane or an axis by its bare name. */
const geoOf = (pick: PlanePick, bare: "plane" | "axis"): PlanePick => (typeof pick.ref === "string" ? { ...pick, ref: { [bare]: pick.ref } } : pick);
const bareOf = (pick: PlanePick, bare: "plane" | "axis"): PlanePick => {
  const v = pick.ref as Record<string, unknown> | null;
  return typeof v === "object" && v !== null && bare in v ? { ...pick, ref: v[bare] } : pick;
};

/** Everything picked in a construction dialog, as references. */
export function picksOfDialog(d: ConstructDialog): readonly PlanePick[] {
  if (d.kind === "datum") return datumInputs(d.command).flatMap((x) => d.picks[x.key] ?? []);
  return d.kind === "offsetPlane" ? [d.base && geoOf(d.base, "plane"), d.through].filter((x) => x !== null) : [d.base && geoOf(d.base, "plane"), d.axis && geoOf(d.axis, "axis"), d.pivot].filter((x) => x !== null);
}

/** The construction planes, axes and points picked in a construction dialog, by step id: the view draws them as selected. */
export const pickedDatums = (d: ConstructDialog): readonly string[] =>
  picksOfDialog(d).flatMap(({ ref }) => {
    const g = parseGeoRef(ref);
    return g?.kind === "plane" || g?.kind === "axis" || g?.kind === "point" ? [g.step] : [];
  });

/** The sketch curves picked in a construction dialog. */
export const pickedCurves = (d: ConstructDialog): readonly { readonly sketch: string; readonly curve: string }[] =>
  picksOfDialog(d).flatMap(({ ref }) => {
    const g = parseGeoRef(ref);
    return g?.kind === "sketchCurve" ? [{ sketch: g.sketch, curve: g.curve }] : [];
  });

/** The dialog of another method of the tool with the picks it takes, or the tool's own again (`to` null: Automatic). */
export function withMethod(d: ConstructDialog, tool: AutoCommand, to: string | null, shapeOf?: Shape): ConstructDialog {
  const picks = picksOfDialog(d), reverse = d.reverse ? { reverse: true } : {};
  if (to === "construct.plane.offset" || to === "construct.plane.at_angle") {
    const first = (need: Need, but?: PlanePick) => picks.find((x) => x !== but && fits(x.ref, need, shapeOf));
    const plane = first("plane"), base = plane ? { base: bareOf(plane, "plane") } : {};
    if (to === "construct.plane.offset") {
      const through = first("point", plane);
      return newOffsetPlane({ ...base, ...(through ? { through } : {}), ...reverse, tool });
    }
    const axis = first("line", plane);
    return newAnglePlane({ ...base, ...(axis ? { axis: bareOf(axis, "axis") } : {}), ...reverse, tool });
  }
  const command = to !== null && isDatumCommand(to) ? to : tool;
  const placed = place(command, command === tool ? picks.slice(-MAX_REFS) : picks, shapeOf);
  return { kind: "datum", command, picks: placed, active: nextInput(command, placed), ...reverse, tool, ...(isAutoCommand(command) ? { method: firstTry(command, placed["refs"] ?? [], shapeOf) } : {}) };
}

/** The commands the Type row lists. */
export const toolMethods = (tool: AutoCommand): readonly string[] => methodsOf(tool);

// ---- the call -----------------------------------------------------------------------------------------------------------

/** A position along a path: 0 to 1, or an expression. */
const parseShare = (text: string): number | null => {
  const t = text.trim().replace(",", ".");
  return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? Number(t) : null;
};

const PICK: Readonly<Record<DatumInput["need"], string>> = { plane: "a plane or a flat face", face: "a face or a plane", line: "an edge, a line or an axis", point: "a point", centre: "a circle, a sphere or a torus", path: "an edge or a sketch curve", any: "what to build from" };

/** The call OK sends, or what is missing. */
export function datumCall(d: DatumDialogState): OpCall | string {
  for (const x of datumInputs(d.command)) {
    const n = d.picks[x.key]?.length ?? 0;
    if (x.max === Infinity && n < 2) return `pick two or more ${x.label.toLowerCase()}`;
    if (!x.optional && !n) return x.need === "any" ? "select references to build from first" : `pick ${x.label.toLowerCase()}: ${PICK[x.need]}`;
  }
  const auto = isAutoCommand(d.command), method = auto ? (d.method ?? "") : d.command;
  const values: Record<string, unknown> = {};
  for (const v of datumValues(d)) {
    switch (v) {
      case "t": {
        const t = valueOrExpr(d.t ?? DEFAULTS.t, parseShare);
        if (t === null) return `Position must be a number from 0 to 1${OR_EXPR}`;
        if (!auto || d.t !== undefined) values["t"] = t;
        break;
      }
      case "angle": {
        const angle = valueOrExpr(d.angle ?? defaultAngle(method), parseAngle);
        if (angle === null) return `Angle must be an angle such as 45 or 45 deg${OR_EXPR}`;
        if (!auto || d.angle !== undefined || method === "construct.plane.at_angle") values["angle"] = angle;
        break;
      }
      case "distance": {
        const offset = valueOrExpr(d.distance ?? DEFAULTS.distance, parseLength);
        if (offset === null) return `Distance must be a length such as 10 or 10 mm${OR_EXPR}`;
        values["offset"] = offset;
        break;
      }
      case "chain": values["chain"] = d.chain || null; break;
      case "along": values["orientation"] = d.along ? "along" : null; break;
      case "otherSide": values["other_side"] = d.otherSide || null; break;
    }
  }
  if (!d.command.startsWith("construct.point")) values["reverse"] = d.reverse || null;
  const given = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));
  if (auto) {
    const other = given(values);
    return { op: "execute", id: d.command, params: { refs: d.picks["refs"]!.map((x) => (x.at && d.command === "construct.plane" && isObj(x.ref) ? { ...x.ref, at: [...x.at] } : x.ref)), ...(Object.keys(other).length ? { with: other } : {}) } };
  }
  const params: Record<string, unknown> = {};
  for (const x of datumInputs(d.command)) {
    const picks = d.picks[x.key] ?? [];
    params[x.key] = x.max === Infinity ? picks.map((p) => p.ref) : (picks[0]?.ref ?? null);
  }
  if (d.command === "construct.plane.tangent") {
    // The point decides where the plane touches by itself.
    const at = d.picks["face"]?.[0]?.at;
    params["at"] = params["point"] === null && at ? [...at] : null;
    if (params["reference"] === null) params["angle"] = null;
  }
  Object.assign(params, values);
  // What the dialog leaves empty is absent from a new step, null in an amend (its way to take a key out).
  return d.editing !== undefined ? { op: "amend", stepId: d.editing, params } : { op: "execute", id: d.command, params: given(params) };
}

/** What the status line and the log call it. */
export const datumIntent = (d: DatumDialogState): string =>
  `${d.editing !== undefined ? "edit " : ""}${datumTitle(d.command).toLowerCase()}: ${picksOfDialog(d).map((x) => x.label).join(", ")}`;

// ---- edit ---------------------------------------------------------------------------------------------------------------

/** The dialog that edits the step of a command of construct.ts. */
export function editDatumDialog(step: string | undefined, command: DatumCommand, p: Readonly<Record<string, unknown>>, snap: Snapshot | null): DatumDialogState {
  const picks: Record<string, readonly PlanePick[]> = {};
  for (const x of datumInputs(command)) {
    const v = p[x.key];
    const refs = (x.max === Infinity ? (Array.isArray(v) ? v : []) : v === undefined ? [] : [v]).filter((r) => parseGeoRef(r) !== null);
    const at = x.key === "face" && Array.isArray(p["at"]) ? { at: p["at"] as unknown as Vec3 } : {};
    if (refs.length) picks[x.key] = refs.map((ref) => ({ ref, label: planePickLabel(typeof ref === "string" ? { plane: ref } : ref, snap), ...at }));
  }
  return {
    kind: "datum", command, picks, active: nextInput(command, picks),
    ...(p["t"] !== undefined ? { t: fieldText(p["t"], "").trim() } : {}),
    ...(p["angle"] !== undefined ? { angle: fieldText(p["angle"], "deg") } : {}),
    ...(p["chain"] === true ? { chain: true } : {}),
    ...(p["orientation"] === "along" ? { along: true } : {}),
    ...(p["other_side"] === true ? { otherSide: true } : {}),
    ...(p["reverse"] === true ? { reverse: true } : {}),
    ...(step !== undefined ? { editing: step } : {}),
  };
}

/** A construct.plane, .axis or .point call as its dialog (a demo's card). */
export function autoDialogOf(command: AutoCommand, p: Readonly<Record<string, unknown>>, snap: Snapshot | null): DatumDialogState {
  return newDatum(command, constructionRefs(command, p).map((given) => {
    const { ref, at } = pickedRef(given);
    return { ref, label: planePickLabel(typeof ref === "string" ? { plane: ref } : ref, snap), ...(at ? { at } : {}) };
  }));
}

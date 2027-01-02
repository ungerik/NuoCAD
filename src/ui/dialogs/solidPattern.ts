// Rectangular Pattern and Circular Pattern of bodies, of features and of picked faces (upstream ui-egui dialogs.rs Kind::PatternRect and Kind::PatternCirc,
// dialogs_dense.rs pattern_direction_group, at solidcraft 0b976da3): the dialog's fields, what a pick becomes in them, and
// the solid.pattern.* calls they make. Upstream leaves copies out by markers in the view; here they are listed in a field.

import type { Vec3 } from "../../kernel/types";
import { parseRevolveAxis } from "../../ops/revolve";
import type { PatternDistance, DialogPatternCommand } from "../../ops/bodyPattern";
import type { OpCall, Snapshot, StepParams } from "../../runtime/protocol";
import { modelRefIn } from "../sketch/modelRef";
import { parseAngle, parseLength, valueOrExpr } from "../sketch/snap";
import type { Dialog, EdgePick, Sel } from "../store";
import type { DisplayTessellation } from "../../kernel/types";
import { fieldText, OR_EXPR } from "./calls";
import { storedFaces } from "./facePicks";
import type { FeaturePick } from "./featurePicks";

/** Something picked for a direction or the axis: the value the command takes, and how its chip shows it. */
export interface LinePick {
  readonly value: unknown;
  readonly label: string;
}

/** One direction's fields, as typed; a ring uses the count, Flip and Center of the first. */
export interface PatternRowFields {
  readonly distance: PatternDistance;
  readonly count: string;
  readonly spacing: string;
  readonly extent: string;
  /** The gaps, separated by semicolons (`10 mm; 20 mm; 30 mm`), so a decimal comma stays in its number. */
  readonly list: string;
  readonly atEnd: boolean;
  /** Alignment as upstream's dialog offers it: left alignment is right flipped. */
  readonly flip: boolean;
  readonly centered: boolean;
}

export interface SolidPatternState {
  readonly kind: "solidPattern";
  readonly command: DialogPatternCommand;
  /** Object Type: what is copied, whole bodies, steps of the history, or the pocket, hole or boss of picked faces. Each
   *  keeps its own picks. */
  readonly objects: "bodies" | "features" | "faces";
  readonly bodies: readonly string[];
  readonly features: readonly FeaturePick[];
  readonly faces: readonly EdgePick[];
  readonly dir1: LinePick | null;
  readonly dir2: LinePick | null;
  readonly axis: LinePick | null;
  readonly rows: readonly [PatternRowFields, PatternRowFields];
  readonly angle: string;
  readonly join: boolean;
  /** The copies to leave out, as typed (skipOf). */
  readonly skip: string;
  /** The input a click in the view goes to. */
  readonly active: "objects" | "dir1" | "dir2" | "axis";
  readonly editing?: string;
}

/** Distance Type's choices, in upstream's order and words (SOLID_PATTERN_DISTANCES). */
export const PATTERN_DISTANCES: readonly (readonly [PatternDistance, string])[] = [
  ["count_spacing", "Quantity and Pitch"],
  ["count_extent", "Quantity and Extent"],
  ["count_total", "Quantity and Total Length"],
  ["spacing_extent", "Pitch and Extent"],
  ["count_list", "Quantity and List"],
];
export const usesCount = (d: PatternDistance): boolean => d !== "spacing_extent";
export const usesSpacing = (d: PatternDistance): boolean => d === "count_spacing" || d === "spacing_extent";
export const usesExtent = (d: PatternDistance): boolean => d === "count_extent" || d === "count_total" || d === "spacing_extent";

const newRow = (count: string): PatternRowFields => ({ distance: "count_spacing", count, spacing: "20 mm", extent: "100 mm", list: "10 mm; 20 mm", atEnd: false, flip: false, centered: false });

/** A fresh dialog with upstream's defaults: the bodies selected picked already, or the features where some are, and the
 *  faces for when Faces is chosen. */
export function newSolidPattern(command: DialogPatternCommand, bodies: readonly string[] = [], faces: readonly EdgePick[] = [], features: readonly FeaturePick[] = []): SolidPatternState {
  const round = command === "solid.pattern.circular";
  return { kind: "solidPattern", command, objects: features.length ? "features" : "bodies", bodies, features, faces, dir1: null, dir2: null, axis: null, rows: [newRow(round ? "6" : "3"), newRow("1")], angle: "360 deg", join: false, skip: "", active: bodies.length || features.length ? lineInput(command) : "objects" };
}

/** The input picked after the objects. */
const lineInput = (command: DialogPatternCommand): "axis" | "dir1" => (command === "solid.pattern.circular" ? "axis" : "dir1");

/** The dialog copying the other type of object; what was picked of either stays for when it is chosen again. */
export function withObjects(d: SolidPatternState, objects: SolidPatternState["objects"]): SolidPatternState {
  return d.objects === objects ? d : { ...d, objects, active: "objects" };
}
/** Whether the dialog has something to copy. */
export const hasObjects = (d: SolidPatternState): boolean => d[d.objects].length > 0;

/** The dialog as the other type of pattern, with what the two share. */
export function asType(d: SolidPatternState, command: DialogPatternCommand): SolidPatternState {
  if (d.command === command) return d;
  const fresh = newSolidPattern(command, d.bodies, d.faces, d.features);
  return { ...fresh, objects: d.objects, active: hasObjects(d) ? fresh.active : "objects", join: d.join, dir1: d.dir1, dir2: d.dir2, axis: d.axis };
}

/** `d` with fields of direction `k` changed. */
export const withRow = (d: SolidPatternState, k: 0 | 1, patch: Partial<PatternRowFields>): Pick<SolidPatternState, "rows"> => ({ rows: k === 0 ? [{ ...d.rows[0], ...patch }, d.rows[1]] : [d.rows[0], { ...d.rows[1], ...patch }] });

/** What the inputs a line goes into are called where a click does not fit. */
const INPUTS = { dir1: "Direction", dir2: "Direction 2", axis: "Axis" } as const;

/** Whether a click goes into a direction or the axis now: these take a sketch line too (viewport/planePick.ts). */
export const picksLine = (d: Dialog | null): d is SolidPatternState => d?.kind === "solidPattern" && d.active !== "objects";

const AXES: Readonly<Record<"X" | "Y" | "Z", Vec3>> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

/** A direction as its chip shows it: the axis it runs along, else its numbers. */
function directionLabel(v: Vec3): string {
  const along = (["X", "Y", "Z"] as const).find((k) => AXES[k].every((x, i) => Math.abs(Math.abs(v[i]!) - x) < 1e-12));
  return along ? `${v[["X", "Y", "Z"].indexOf(along)]! < 0 ? "−" : ""}${along} axis` : v.map((x) => Number(x.toFixed(3))).join(", ");
}

/** The unit direction from `a` to `b`, without the float noise of a direction along an axis; null where they meet. */
function towards(a: Vec3, b: Vec3): Vec3 | null {
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], len = Math.hypot(...d);
  if (!(len > 1e-9)) return null;
  const clean = (x: number): number => (Math.abs(x) < 1e-7 ? 0 : 1 - Math.abs(x) < 1e-13 ? Math.sign(x) : x);
  return [clean(d[0] / len), clean(d[1] / len), clean(d[2] / len)];
}

/** The direction of a straight edge: between its drawn ends, taken from the body's corners there, which are exact. */
function edgeDirection(sel: Extract<Sel, { kind: "edge" }>, snap: Snapshot, mesh: DisplayTessellation | undefined): Vec3 | null {
  const e = mesh?.edges[sel.index];
  if (!mesh || !e || e.count < 2) return null;
  const point = (k: number): Vec3 => [mesh.lines[k * 3]!, mesh.lines[k * 3 + 1]!, mesh.lines[k * 3 + 2]!];
  const a = point(e.start), b = point(e.start + e.count - 1), dir = towards(a, b);
  if (!dir) return null;
  for (let k = e.start; k < e.start + e.count; k++) {
    const p = point(k), t = [p[0] - a[0], p[1] - a[1], p[2] - a[2]], along = t[0]! * dir[0] + t[1]! * dir[1] + t[2]! * dir[2];
    if (Math.hypot(t[0]! - along * dir[0], t[1]! - along * dir[1], t[2]! - along * dir[2]) > 1e-3) return null;
  }
  const corners = snap.bodies.find((x) => x.name === sel.body)?.vertices ?? [];
  const exact = (p: Vec3): Vec3 => corners.find((c) => Math.hypot(c.point[0] - p[0], c.point[1] - p[1], c.point[2] - p[2]) < 1e-3)?.point ?? p;
  return towards(exact(a), exact(b));
}

type Patch = Partial<SolidPatternState> | { readonly refused: string };

/** `line` in the dialog's active direction or axis; the axis of the pattern is the last input, a direction stays active. */
const put = (d: SolidPatternState, line: LinePick): Patch => (d.active === "objects" ? {} : { [d.active]: line });

/** An axis of the origin, by its button or its row in the browser. */
export function originAxisPick(d: SolidPatternState, name: "X" | "Y" | "Z"): Patch {
  return put(d, { value: d.active === "axis" ? name : [...AXES[name]], label: `${name} axis` });
}

/** A line of a sketch: the axis follows it, a direction is the way it runs now (from `a` to `b`, in the world). */
export function sketchLinePick(d: SolidPatternState, line: { readonly sketch: string; readonly curve: string; readonly label: string }, a: Vec3, b: Vec3): Patch {
  if (d.active === "axis") return put(d, { value: { sketch: line.sketch, curve: line.curve }, label: line.label });
  const dir = towards(a, b);
  return dir ? put(d, { value: dir, label: directionLabel(dir) }) : { refused: `${INPUTS[d.active === "dir2" ? "dir2" : "dir1"]}: this line has no length` };
}

/** What a click on the model or a row of the browser puts into the active direction or axis; null when it takes none. */
export function linePick(d: SolidPatternState, sel: Sel, snap: Snapshot, meshes: ReadonlyMap<string, DisplayTessellation>): Patch | null {
  if (d.active === "objects") return null;
  if (sel.kind === "axis") return originAxisPick(d, sel.name);
  if (d.active === "axis") {
    // A construction axis, or its item in the timeline, by its step.
    const built = sel.kind === "caxis" || sel.kind === "feature" ? snap.axes?.find((a) => a.id === sel.step) : undefined;
    if (built) return put(d, { value: { axis: built.id }, label: built.name });
    if (sel.kind !== "edge" && sel.kind !== "face") return null;
    const found = modelRefIn(sel, snap);
    return found && !("refused" in found) ? put(d, { value: found.ref, label: found.label }) : found;
  }
  if (sel.kind !== "edge") return null;
  const mesh = meshes.get(snap.bodies.find((b) => b.name === sel.body && b.placement === undefined)?.meshId ?? "");
  const dir = edgeDirection(sel, snap, mesh);
  return dir ? put(d, { value: dir, label: directionLabel(dir) }) : { refused: `${INPUTS[d.active]}: pick a straight edge, a sketch line or an axis of the origin` };
}

/** Whether a body clicked goes in, or out again. */
export const withBody = (d: SolidPatternState, body: string): readonly string[] => (d.bodies.includes(body) ? d.bodies.filter((b) => b !== body) : [...d.bodies, body]);

// The copies left out.

/** `skip` as the field shows it: the third along the first direction as `3`, the second along direction 2 beside it as
 *  `3.2`, which another quantity leaves the same copy. */
export function skipText(skip: unknown): string {
  return (Array.isArray(skip) ? skip : []).map((s: unknown) => {
    if (typeof s === "number") return String(s);
    const [, i, j] = (s as readonly (readonly [number, number, number])[])[0]!;
    return j === 0 ? `${i + 1}` : `${i + 1}.${j + 1}`;
  }).join(", ");
}

/** The places the field names, or why it names none. */
function skipOf(text: string): [number, number, number][][] | string {
  const out: [number, number, number][][] = [];
  for (const t of text.split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d{1,4})(?:\.(\d{1,4}))?$/.exec(t);
    const i = m ? Number(m[1]) - 1 : -1, j = m?.[2] === undefined ? 0 : Number(m[2]) - 1;
    if (i < 0 || j < 0) return `Instances to skip: \`${t}\` is no copy; list them like 2, 5 (in a grid 3.2 is the third along the first direction, second along the other)`;
    if (i + j === 0) return "Instances to skip: instance 1 is the original and always stays";
    out.push([[0, i, j]]);
  }
  return out;
}

// The calls.

const WHOLE = (t: string): number | null => (/^\s*\d+\s*$/.test(t) ? Number(t) : null);

/** The params of direction `k`, those its Distance Type uses, or what its fields still lack. */
function rowParams(row: PatternRowFields, k: 1 | 2): Record<string, unknown> | string {
  const label = (what: string) => (k === 1 ? what : `${what} 2`);
  const out: Record<string, unknown> = {};
  if (row.distance !== "count_spacing") out[`distance${k}`] = row.distance;
  const put = (key: string, what: string, text: string, parse: (t: string) => number | null, kind: string): string | null => {
    const v = valueOrExpr(text, parse);
    if (v === null) return `${label(what)} must be ${kind}${OR_EXPR}`;
    out[`${key}${k}`] = v;
    return null;
  };
  const why = (usesCount(row.distance) ? put("count", "Quantity", row.count, WHOLE, "a whole number") : null)
    ?? (usesSpacing(row.distance) ? put("spacing", "Pitch", row.spacing, parseLength, "a length") : null)
    ?? (usesExtent(row.distance) ? put("extent", row.distance === "count_total" ? "Total Length" : "Extent", row.extent, parseLength, "a length") : null);
  if (why) return why;
  if (row.distance === "count_list") {
    const gaps = row.list.split(";").flatMap((g) => valueOrExpr(g, parseLength) ?? []);
    if (!gaps.length) return `${label("Spacing List")} needs at least one length, such as 10 mm; 20 mm`;
    out[`spacing_list${k}`] = gaps;
  }
  if (row.distance === "spacing_extent" && row.atEnd) out[`copy_at_end${k}`] = true;
  return out;
}
const alignmentParams = (row: PatternRowFields, suffix: "" | "2"): Record<string, unknown> => ({ ...(row.centered ? { [`alignment${suffix}`]: "center" } : {}), ...(row.flip ? { [`reversed${suffix}`]: true } : {}) });

/** The keys the dialog sets: an amend takes out the ones a pattern no longer has. */
const DIRECTION_KEYS = ["dir", "count", "spacing", "distance", "extent", "copy_at_end", "spacing_list"].flatMap((k) => [`${k}1`, `${k}2`]);
const KEYS: Readonly<Record<DialogPatternCommand, readonly string[]>> = {
  "solid.pattern.rectangular": [...DIRECTION_KEYS, "alignment", "alignment2", "reversed", "reversed2", "join", "skip"],
  "solid.pattern.circular": ["angle", "alignment", "reversed", "join", "skip"],
};

/** The call the fields make (an amend of the edited step), or why they make none yet. */
export function solidPatternCall(d: SolidPatternState): OpCall | string {
  const ofFaces = d.objects === "faces";
  if (!hasObjects(d)) return { bodies: "select the bodies to pattern", features: "select the features to pattern", faces: "select the faces of a pocket, hole or boss" }[d.objects];
  const params: Record<string, unknown> = ofFaces ? { faces: d.faces.map((f) => f.ref) } : d.objects === "features" ? { features: d.features.map((f) => f.step) } : { bodies: [...d.bodies] };
  if (d.command === "solid.pattern.circular") {
    if (!d.axis) return "select an axis: X, Y or Z, or click a straight or circular edge, a round face, a sketch line or a construction axis";
    const count = valueOrExpr(d.rows[0].count, WHOLE), angle = valueOrExpr(d.angle, parseAngle);
    if (count === null) return `Quantity must be a whole number${OR_EXPR}`;
    if (angle === null) return `Total angle must be an angle${OR_EXPR}`;
    Object.assign(params, { axis: d.axis.value, count, angle }, alignmentParams(d.rows[0], ""));
  } else {
    if (!d.dir1) return "select a direction (an axis, a sketch line or a straight edge) first";
    const row1 = rowParams(d.rows[0], 1);
    if (typeof row1 === "string") return row1;
    Object.assign(params, { dir1: d.dir1.value }, row1, alignmentParams(d.rows[0], ""));
    if (d.dir2) {
      const row2 = rowParams(d.rows[1], 2);
      if (typeof row2 === "string") return row2;
      Object.assign(params, { dir2: d.dir2.value }, row2, alignmentParams(d.rows[1], "2"));
    }
  }
  // Copies of faces are always joined to their body or cut from it, and none is left out (upstream).
  if (!ofFaces) {
    if (d.join) params["join"] = true;
    const skip = skipOf(d.skip);
    if (typeof skip === "string") return skip;
    if (skip.length) params["skip"] = skip;
  }
  if (d.editing === undefined) return { op: "execute", id: d.command, params };
  for (const k of KEYS[d.command]) if (!(k in params) && !(ofFaces && (k === "join" || k === "skip"))) params[k] = null;
  return { op: "amend", stepId: d.editing, params };
}

/** The bodies or features picked, by name. */
export const objectNames = (d: SolidPatternState): string => (d.objects === "features" ? d.features.map((f) => f.label) : d.bodies).join(", ");

/** What the dialog's undo entry says. */
export function solidPatternIntent(d: SolidPatternState): string {
  return `${d.editing === undefined ? "a" : "edit the"} ${d.command === "solid.pattern.circular" ? "circular" : "rectangular"} pattern of ${d.objects === "faces" ? `${d.faces.length} face${d.faces.length === 1 ? "" : "s"}` : objectNames(d)}`;
}

/** Edit Feature of a pattern step (`bodies`: its bodies by the names they have now; `features`: its features by theirs; `stored`:
 *  how its picked faces are named; `axes`: the design's construction axes, whose names it shows). */
export function solidPatternFromParams(command: DialogPatternCommand, step: string | null, p: Readonly<Record<string, unknown>>, bodies: readonly string[], stored: Partial<Pick<StepParams, "picks" | "shelled">> = {}, features: readonly FeaturePick[] = [], axes?: Snapshot["axes"]): SolidPatternState {
  const base = newSolidPattern(command, bodies, storedFaces(p, stored), features), round = command === "solid.pattern.circular";
  const count = (v: unknown, none: string) => (typeof v === "number" ? String(v) : typeof v === "string" ? v : none);
  const row = (k: 1 | 2): PatternRowFields => {
    const fresh = base.rows[k - 1]!, s = k === 1 ? "" : "2", v = (key: string) => p[round ? key : `${key}${k}`];
    const list = v("spacing_list");
    const distance = round ? "count_spacing" : ((v("distance") as PatternDistance | undefined) ?? "count_spacing");
    // A direction 2 without its spacing or its total length makes one row (bodyPattern.ts rowOf), whatever its count.
    const single = k === 2 && ((distance === "count_spacing" && v("spacing") === undefined) || (distance === "count_total" && v("extent") === undefined));
    return {
      distance,
      count: single ? fresh.count : count(v("count"), fresh.count),
      spacing: fieldText(v("spacing"), "mm", fresh.spacing),
      extent: fieldText(v("extent"), "mm", fresh.extent),
      list: Array.isArray(list) ? list.map((g) => fieldText(g, "mm")).join("; ") : fresh.list,
      atEnd: v("copy_at_end") === true,
      centered: p[`alignment${s}`] === "center",
      flip: (p[`reversed${s}`] === true) !== (p[`alignment${s}`] === "left"),
    };
  };
  const dir = (v: unknown): LinePick | null => (Array.isArray(v) && v.length === 3 ? { value: v, label: directionLabel(v as unknown as Vec3) } : null);
  return {
    ...base,
    objects: p["faces"] !== undefined ? "faces" : p["features"] !== undefined ? "features" : "bodies",
    dir1: dir(p["dir1"]),
    dir2: dir(p["dir2"]),
    axis: round ? { value: p["axis"], label: axisLabel(p["axis"], axes) } : null,
    rows: round ? [row(1), base.rows[1]] : [row(1), row(2)],
    angle: fieldText(p["angle"], "deg", base.angle),
    join: p["join"] === true,
    skip: skipText(p["skip"]),
    active: "objects",
    ...(step === null ? {} : { editing: step }),
  };
}

function axisLabel(v: unknown, axes: Snapshot["axes"]): string {
  // A construction axis: by its step, or in a call by its name.
  const built = typeof v === "string" ? (v in AXES ? undefined : v) : (v as { axis?: unknown } | null)?.axis;
  if (typeof built === "string") return axes?.find((a) => a.id === built)?.name ?? built;
  if (typeof v === "string") return `${v} axis`;
  const ref = v as { edge?: { role?: string }; face?: { role?: string } } | null;
  if (ref?.edge) return ref.edge.role ?? "Edge";
  if (ref?.face) return ref.face.role ?? "Face";
  const a = parseRevolveAxis(v);
  return a?.kind === "other" ? `line ${a.curve}` : "Axis by its point and direction";
}

/** The dialog's fields as a replay's card lists them. */
export function solidPatternFields(d: SolidPatternState): [string, string][] {
  const row = (k: 0 | 1): [string, string][] => {
    const r = d.rows[k], n = k === 0 ? "" : " 2", pick = k === 0 ? d.dir1 : d.dir2;
    if (!pick && k === 1) return [];
    return [
      [`Direction${n}`, pick?.label ?? "none"],
      ...(r.distance === "count_spacing" ? [] : [[`Distance Type${n}`, PATTERN_DISTANCES.find(([id]) => id === r.distance)![1]] as [string, string]]),
      ...(usesCount(r.distance) ? [[`Quantity${n}`, r.count] as [string, string]] : []),
      ...(usesSpacing(r.distance) ? [[`Pitch${n}`, r.spacing] as [string, string]] : []),
      ...(usesExtent(r.distance) ? [[r.distance === "count_total" ? `Total Length${n}` : `Extent${n}`, r.extent] as [string, string]] : []),
      ...(r.distance === "count_list" ? [[`Spacing List${n}`, r.list] as [string, string]] : []),
      ...(r.distance === "spacing_extent" && r.atEnd ? [[`Copy at the end${n}`, "yes"] as [string, string]] : []),
      ...alignmentFields(r, n),
    ];
  };
  const round = d.command === "solid.pattern.circular";
  return [
    ["Type", round ? "Circular" : "Rectangular"],
    ...(d.objects === "faces" ? ([["Object Type", "Faces"], ["Faces", d.faces.map((f) => f.label).join(", ") || "none"]] as [string, string][]) : d.objects === "features" ? ([["Object Type", "Features"], ["Features", objectNames(d) || "none"]] as [string, string][]) : ([["Objects", d.bodies.join(", ") || "none"]] as [string, string][])),
    ...(round ? ([["Axis", d.axis?.label ?? "none"], ["Quantity", d.rows[0].count], ["Total angle", d.angle], ...alignmentFields(d.rows[0], "")] as [string, string][]) : [...row(0), ...row(1)]),
    ...(d.join && d.objects !== "faces" ? [["Join bodies if possible", "yes"] as [string, string]] : []),
    ...(d.skip.trim() && d.objects !== "faces" ? [["Instances to skip", d.skip] as [string, string]] : []),
  ];
}
const alignmentFields = (r: PatternRowFields, n: string): [string, string][] => (r.flip || r.centered ? [[`Alignment${n}`, [...(r.centered ? ["Center"] : []), ...(r.flip ? ["Flip direction"] : [])].join(", ")]] : []);

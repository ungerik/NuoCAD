// What the Box, Cylinder, Sphere and Torus dialogs hold and send, and the points picked to place them (upstream
// crates/ui-egui/src/dialogs.rs Kind::Primitive and box_corner, primitive_placement.rs, at
// b01cd9515700fedc2f2bc2051b472dc93859d65e), and an edit's dialog from the step's params.

import { applyDir, applyPoint, invertRigid, isIdentityMat, mulMat, type Mat34 } from "../../geom/placement";
import { add, cross, dot, len3, sub, unit3 } from "../../geom/vec3";
import type { DisplayTessellation, Vec3 } from "../../kernel/types";
import { definition, withoutFormulaMarker } from "../../ops/expr";
import { isAxisWord, placeKey, type PrimitiveCommand } from "../../ops/primitives";
import type { BodyView, OpCall, Snapshot } from "../../runtime/protocol";
import { parseLength, valueOrExpr } from "../sketch/snap";
import type { Dialog } from "../store";
import { fieldText, operationParams, OR_EXPR } from "./calls";
import { dialogComponent, pickFrames } from "./frames";

export type PrimitiveDialogState = Extract<Dialog, { kind: "primitive" }>;
type Axis = PrimitiveDialogState["axis"];
type Texts = readonly [string, string, string];

/** Each dialog's title and its size fields, as upstream opens them. */
export const PRIMITIVE_FIELDS: Readonly<Record<PrimitiveCommand, { readonly title: string; readonly fields: readonly (readonly [key: string, label: string, first: string])[] }>> = {
  "solid.box": { title: "Box", fields: [["length", "Length", "20 mm"], ["width", "Width", "20 mm"], ["height", "Height", "20 mm"]] },
  "solid.cylinder": { title: "Cylinder", fields: [["diameter", "Diameter", "20 mm"], ["height", "Height", "20 mm"]] },
  "solid.sphere": { title: "Sphere", fields: [["diameter", "Diameter", "20 mm"]] },
  "solid.torus": { title: "Torus", fields: [["major", "Major Radius", "20 mm"], ["minor", "Minor Radius", "5 mm"]] },
};

/** The size fields a dialog shows: a step sized by its radius keeps it in place of the diameter. */
export const sizeFields = (d: Pick<PrimitiveDialogState, "command" | "sizes">): readonly (readonly [key: string, label: string, first: string])[] =>
  PRIMITIVE_FIELDS[d.command].fields.map((f) => (f[0] === "diameter" && d.sizes["radius"] !== undefined ? ["radius", "Radius", "10 mm"] : f));

/** A length in mm as a field holds it. The kernel joins what lies within 1e-7 mm, so a place keeps more than that. */
const text = (v: number) => `${+v.toFixed(9) + 0} mm`;

/** A size as part of a longer expression: without the `=` of a formula. */
const sizeExpression = (typed: string) => withoutFormulaMarker(typed).trim();

/** What stands between `(` and `close`, when those two parentheses are a pair (upstream length_input.rs inside). */
function inside(s: string, close: string): string | null {
  if (!s.startsWith("(") || !s.endsWith(close) || s.length <= close.length) return null;
  const inner = s.slice(1, -close.length);
  let depth = 0;
  for (const c of inner) {
    if (c === "(" || c === "（") depth++;
    else if ((c === ")" || c === "）") && --depth < 0) return null;
  }
  return depth === 0 ? inner : null;
}

/** The sizes of a cylinder or a sphere given by its diameter or its radius instead (upstream round_size_row): the value
 *  goes over to the other field, halved or doubled, so the solid stays as it is. Null for a definition (`d = 20`): the
 *  other field can't hold it without losing the parameter it makes. */
export function sizedBy(sizes: PrimitiveDialogState["sizes"], by: "diameter" | "radius"): PrimitiveDialogState["sizes"] | null {
  const from = by === "radius" ? "diameter" : "radius", typed = sizes[from];
  if (typed === undefined) return sizes;
  if (definition(typed)) return null;
  const size = parseLength(typed), expression = sizeExpression(typed);
  // An expression doubled again after it was halved is the one it was.
  const back = inside(expression, by === "radius" ? ") * 2" : ") / 2");
  const value = !expression ? "" : size !== null ? text(by === "radius" ? size / 2 : size * 2) : (back ?? `(${expression}) ${by === "radius" ? "/" : "*"} 2`);
  return Object.fromEntries(Object.entries(sizes).map(([k, v]) => (k === from ? [by, value] : [k, v])));
}

const ZERO: Texts = ["0 mm", "0 mm", "0 mm"];

type FacePlane = { readonly origin: Vec3; readonly normal: Vec3 };

/** A new basic solid at the origin. */
export function newPrimitiveDialog(command: PrimitiveCommand, over: Partial<Omit<PrimitiveDialogState, "kind" | "command">> = {}): PrimitiveDialogState {
  return { kind: "primitive", command, sizes: Object.fromEntries(PRIMITIVE_FIELDS[command].fields.map(([k, , first]) => [k, first])), at: ZERO, centred: false, axis: "Z", ...over };
}

/** A unit vector within 1e-9 of an axis as that axis, any other as it is: a face turned by less than a display mesh can
 *  tell is still not square to the axis. */
const alongAxis = (v: Vec3): Vec3 => {
  const k = v.findIndex((_, i) => v.every((x, j) => i === j || Math.abs(x) < 1e-9));
  return k < 0 ? v : ([0, 1, 2].map((i) => (i === k ? Math.sign(v[k]!) : 0)) as unknown as Vec3);
};

/** A direction as the dialog holds it: X, Y or Z along one of these, else itself. */
function axisOf(v: Vec3): Axis {
  const n = alongAxis(v), k = n.every((x) => x === 0 || x === 1) ? n.indexOf(1) : -1;
  return k < 0 ? (n.map((x) => +x.toFixed(12) + 0) as unknown as Vec3) : (["X", "Y", "Z"] as const)[k]!;
}

/** Whether the call changes the body picked, so the place is read where that body stands first, not where it was clicked. */
const changesPicked = (d: PrimitiveDialogState) => d.on?.carry !== undefined && d.operation !== undefined && d.operation !== "new" && (d.targets?.includes(d.on.body) ?? false);

/** X, Y and Z as the fields show them and the call sends them: typed, or worked out from the face or corner picked. A
 *  box picked onto a flat face stands on it, centred on the point across it, whatever its size becomes: a size that is
 *  an expression stays one in the place (upstream box_corner). */
export function placeTexts(d: PrimitiveDialogState): Texts {
  if (!d.on) return d.at;
  const carry = changesPicked(d) ? (d.on.carry as unknown as Mat34) : null;
  const p = carry ? applyPoint(carry, d.on.point) : d.on.point;
  const n = d.on.normal && carry ? applyDir(carry, d.on.normal) : d.on.normal;
  if (d.command !== "solid.box" || !n) return [text(p[0]), text(p[1]), text(p[2])];
  return (["length", "width", "height"] as const).map((k, i) => {
    // How much of the size lies behind the point: none or all along the face's normal, half across it; a centre lies half
    // a size further on.
    const behind = (n[i]! > 1 - 1e-9 ? 0 : n[i]! < -1 + 1e-9 ? 1 : 0.5) - (d.centred ? 0.5 : 0);
    const typed = d.sizes[k] ?? "", size = parseLength(typed);
    if (behind === 0 || !typed.trim()) return text(p[i]!);
    if (size !== null) return text(p[i]! - behind * size);
    // A size typed as `h = 20` is read by its name, so the box stays on the face when the parameter changes (upstream
    // places it by the value it has now).
    const expression = definition(typed)?.name ?? sizeExpression(typed);
    return behind === 1 ? `${text(p[i]!)} - (${expression})` : `${text(p[i]!)} ${behind > 0 ? "-" : "+"} (${expression}) / 2`;
  }) as unknown as Texts;
}

/** The axis the fields show: a cylinder picked onto a flat face stands along its normal. */
export function axisNow(d: PrimitiveDialogState): Axis {
  if (!d.on?.normal || d.command !== "solid.cylinder") return d.axis;
  return axisOf(changesPicked(d) ? applyDir(d.on.carry as unknown as Mat34, d.on.normal) : d.on.normal);
}

/** The dialog's call, or why it can't be made yet. */
export function primitiveCall(d: PrimitiveDialogState): OpCall | string {
  const params: Record<string, unknown> = {};
  for (const [k, label] of sizeFields(d)) {
    const v = valueOrExpr(d.sizes[k] ?? "", parseLength);
    if (v === null || (typeof v === "number" && v <= 0)) return `${label} must be a positive length such as 10 or 10 mm${OR_EXPR}`;
    params[k] = v;
  }
  if (d.command === "solid.torus" && typeof params["major"] === "number" && typeof params["minor"] === "number" && params["minor"] >= params["major"]) return "Minor Radius must be less than Major Radius: a tube that reaches the axis crosses itself";
  const key = d.command === "solid.box" ? (d.centred ? "center" : "corner") : placeKey(d.command, {});
  // An empty field is 0 (upstream).
  const at = placeTexts(d).map((t) => valueOrExpr(t, parseLength) ?? 0);
  if (d.editing || at.some((x) => x !== 0) || (d.command === "solid.box" && d.centred)) params[key] = at;
  const axis = axisNow(d);
  if (d.command === "solid.cylinder" && (d.editing || axis !== "Z")) params["axis"] = typeof axis === "string" ? axis : [...axis];
  Object.assign(params, operationParams(d));
  if (!d.editing) return { op: "execute", id: d.command, params };
  // The fields of a pair not sent are dropped by the amend itself (primitiveAmend).
  return { op: "amend", stepId: d.editing, params: { operation: null, targets: null, ...params } };
}

/** An edit's dialog (`step` null: the same fields for a call not made yet). `targets`: the target bodies by the names they
 *  hold now. */
export function primitiveDialogFromParams(command: PrimitiveCommand, step: string | null, p: Readonly<Record<string, unknown>>, targets?: readonly string[]): PrimitiveDialogState {
  const at = p[placeKey(command, p)], xyz = Array.isArray(at) ? at : at !== null && typeof at === "object" ? ["x", "y", "z"].map((k) => (at as Record<string, unknown>)[k]) : [];
  const axis = p["axis"], direction = isAxisWord(axis) ? (axis.trim().toUpperCase() as "X" | "Y" | "Z") : Array.isArray(axis) ? (axis as unknown as Axis) : axis !== null && typeof axis === "object" ? (["x", "y", "z"].map((k) => (axis as Record<string, unknown>)[k]) as unknown as Axis) : "Z";
  const op = p["operation"], blank = newPrimitiveDialog(command);
  const sizes = command !== "solid.box" && command !== "solid.torus" && p["radius"] !== undefined ? { ...blank.sizes, diameter: undefined, radius: "" } : blank.sizes;
  return {
    ...blank,
    sizes: Object.fromEntries(Object.entries(sizes).flatMap(([k, first]) => (first === undefined ? [] : [[k, fieldText(p[k], "mm", first)]]))),
    at: [0, 1, 2].map((i) => fieldText(xyz[i], "mm", "0 mm")) as unknown as Texts,
    centred: command === "solid.box" && p["center"] !== undefined,
    axis: direction,
    ...(op === "join" || op === "cut" || op === "intersect" ? { operation: op } : {}),
    ...(targets ? { targets } : {}),
    ...(step !== null ? { editing: step } : {}),
  };
}

/** A custom axis as its row shows it. */
export const axisText = (axis: Axis): string => (typeof axis === "string" ? axis : axis.map((v) => (typeof v === "number" ? Number(v.toFixed(4)) : v)).join(", "));

/** A point read from the display mesh, without the digits single precision makes up. A body's corner is exact as it is. */
export const onMesh = (p: Vec3): Vec3 => p.map((x) => +x.toFixed(6)) as unknown as Vec3;

/** The plane of a picked flat face, null for a curved one: the kernel's, and for a face it has none of (a mesh body's, a
 *  flat patch of a free-form surface) the display mesh's. */
export function facePlane(view: BodyView, mesh: DisplayTessellation, face: number): FacePlane | null {
  const { flat, curved } = view.faces[face] ?? {};
  if (curved) return null;
  if (flat) return { origin: flat.origin, normal: alongAxis(flat.normal) };
  const normal = flatNormal(mesh, face);
  return normal && { origin: mesh.faces[face]!.center, normal };
}

/** The outward normal of a flat face of a display mesh, or null for a curved one: by the vertices' own normals, which the
 *  kernel reads from the surface, so a sliver triangle and a wall drawn as one quad are told right. */
export function flatNormal(mesh: DisplayTessellation, face: number): Vec3 | null {
  const range = mesh.faces[face];
  if (!range || range.count < 3) return null;
  const normals = Array.from({ length: range.count }, (_, k): Vec3 => {
    const i = 3 * mesh.indices[range.start + k]!;
    return [mesh.normals[i]!, mesh.normals[i + 1]!, mesh.normals[i + 2]!];
  });
  const n = normals[0]!;
  if (!(len3(n) > 0.5) || normals.some((m) => dot(m, n) < 1 - 1e-6)) return null;
  const out = unit3(n);
  // A face square to an axis is square to it exactly.
  const k = out.findIndex((x) => Math.abs(x) > 1 - 1e-7);
  return k < 0 ? out : ([0, 1, 2].map((i) => (i === k ? Math.sign(out[k]!) : 0)) as unknown as Vec3);
}

/** The middle of a flat face when it lies on the face, else the middle of its first triangle (a ring's middle is a hole):
 *  where a face selected before the dialog opened places the solid. */
export function faceMiddle(mesh: DisplayTessellation, face: number): Vec3 | null {
  const range = mesh.faces[face], n = flatNormal(mesh, face);
  if (!range || !n) return null;
  const triangles: [Vec3, Vec3, Vec3][] = [];
  for (let k = range.start; k + 2 < range.start + range.count; k += 3) triangles.push([0, 1, 2].map((j) => [0, 1, 2].map((i) => mesh.positions[3 * mesh.indices[k + j]! + i]!)) as unknown as [Vec3, Vec3, Vec3]);
  let area = 0;
  const sum = [0, 0, 0];
  for (const [a, b, c] of triangles) {
    const s = len3(cross(sub(b, a), sub(c, a)));
    area += s;
    for (const i of [0, 1, 2] as const) sum[i]! += (s * (a[i] + b[i] + c[i])) / 3;
  }
  if (!(area > 0)) return null;
  const middle = sum.map((x) => x / area) as unknown as Vec3;
  const holds = ([a, b, c]: readonly [Vec3, Vec3, Vec3]) => [[a, b], [b, c], [c, a]].map(([p, q]) => dot(cross(sub(q!, p!), sub(middle, p!)), n)).every((x, _, all) => x * Math.sign(all.find((y) => Math.abs(y) > 1e-9) ?? 1) >= -1e-9);
  const first = triangles[0]!;
  return onMesh(triangles.some(holds) ? middle : ([0, 1, 2].map((i) => (first[0][i]! + first[1][i]! + first[2][i]!) / 3) as unknown as Vec3));
}

/** The dialog's change for a face or a corner of `view` picked at the world point `at`: the solid is placed there, a box
 *  or a cylinder standing on a flat face (`plane`, in the world). */
export function placedOn(d: Pick<PrimitiveDialogState, "editing">, snap: Pick<Snapshot, "state" | "steps" | "placements">, view: BodyView, at: Vec3, plane: FacePlane | null, label: string): Partial<PrimitiveDialogState> {
  const { seen, read } = pickFrames(snap, view, dialogComponent(snap, d.editing));
  const carry = mulMat(read, invertRigid(seen));
  // A box brought in turned does not lie along the axes it would be stood on: the point fills its corner.
  const turned = d.editing !== undefined && snap.steps.some((s) => s.stepId === d.editing && s.turned);
  // A click lands on the display mesh, which is single precision: along the normal the point is taken from the plane.
  const point = plane ? add(at, plane.normal, -dot(sub(at, plane.origin), plane.normal)) : at;
  return { on: { body: view.name, label, point: applyPoint(seen, point), normal: plane && !turned ? applyDir(seen, plane.normal) : null, ...(isIdentityMat(carry, 1e-9) ? {} : { carry }) }, pickPoint: false };
}

/** The dialog a face selected before the command started opens, or a plain one: also for a body that stands in several
 *  places, as a selection does not say in which of them the face was clicked. */
export function primitiveOnSelection(command: PrimitiveCommand, snap: Pick<Snapshot, "state" | "steps" | "placements" | "bodies">, meshes: ReadonlyMap<string, DisplayTessellation>, face: { readonly body: string; readonly index: number } | undefined): PrimitiveDialogState {
  const d = newPrimitiveDialog(command, { pickPoint: true });
  const places = snap.bodies.filter((b) => b.name === face?.body), view = places.length === 1 ? places[0] : undefined, mesh = view && meshes.get(view.meshId);
  const at = face && mesh && !view.faces[face.index]?.curved ? faceMiddle(mesh, face.index) : null;
  return face && view && mesh && at ? { ...d, ...placedOn(d, snap, view, at, facePlane(view, mesh, face.index), view.faces[face.index]?.label ?? view.name) } : d;
}

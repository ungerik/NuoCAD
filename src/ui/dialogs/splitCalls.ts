// The Split Body dialog's state, picks and call, ported from solidcraft crates/ui-egui/src/dialogs.rs (Kind::Split),
// dialogs_dense.rs (Cut with) and dialogs_split_trim.rs (Keep One Piece) at 0b976da3. Upstream names a face by a point on
// it and a plane by its name; NuoCAD names both by step, as everywhere.

import { sameRef, trimTool } from "../../ops/surfacetools.js";
import type { EntityRef } from "../../log/document";
import type { BodyView, OpCall, Snapshot, StepParams } from "../../runtime/protocol";
import type { Sel } from "../store";
import { planePickLabel } from "./planes";
import { faceMadeSince, faceOwner, picksFace } from "./shellCalls";

type Vec3 = readonly [number, number, number];

/** A picked face: the body it is on, how the command names it and how its chip shows it. */
export interface SplitFace {
  readonly body: string;
  readonly ref: EntityRef;
  readonly label: string;
}

/** What a split cuts with. `flat`: the face cuts with its plane, the piece it faces first (upstream tool_plane). A curve
 *  carries the rest of an edited split's chain (`curves`, its own place in it with it) and whether that ends where it does. */
export type SplitTool =
  | { readonly kind: "plane"; readonly value: unknown; readonly label: string }
  | ({ readonly kind: "face"; readonly flat: boolean } & SplitFace)
  | { readonly kind: "body"; readonly body: string; readonly label: string }
  | { readonly kind: "curve"; readonly sketch: string; readonly curve: string; readonly label: string; readonly curves?: readonly string[]; readonly extend?: false };

/** One piece of a body cut by several planes: on which side of each plane it is, and a point in it. */
export interface SplitPieceSide {
  readonly sides: readonly boolean[];
  readonly at?: Vec3;
}
/** The pieces a preview found, for the cut they are pieces of (`of`: splitSetup) and the design it was of. */
export interface SplitPieces {
  readonly of: string;
  readonly design: string;
  readonly list: readonly (SplitPieceSide & { readonly name: string })[];
}

export interface SplitBodyState {
  readonly kind: "splitBody";
  /** Body to split. */
  readonly body: string | null;
  /** Splitting tool: one pick, or several planes; with keepOne, Trimming Planes. */
  readonly tools: readonly SplitTool[];
  /** Result: Keep One Piece rather than Keep All Pieces. */
  readonly keepOne: boolean;
  /** Cut with, while a face is the tool: its surface, extended; the picked faces as they are; its whole body. */
  readonly cutWith: "extended" | "faces" | "body";
  /** Other tool faces, with Picked faces. */
  readonly faces: readonly SplitFace[];
  /** Other bodies, with a whole body as the tool. */
  readonly bodies: readonly string[];
  /** Piece to Keep, and the cut it was chosen for (splitSetup): another cut asks again. */
  readonly piece: SplitPieceSide | null;
  readonly pieceOf?: string;
  readonly pieces?: SplitPieces | null;
  /** The input a click goes to: `more` is Other tool faces or Other bodies. */
  readonly active: "body" | "tool" | "more";
  /** An edited split's planes in its order, which the same planes picked again keep (upstream original_order). */
  readonly planes?: readonly unknown[];
  readonly editing?: string;
}

export const CUT_WITH: Readonly<Record<SplitBodyState["cutWith"], string>> = { extended: "Face, extended", faces: "Picked faces", body: "Whole body" };
export const SPLIT_ITSELF = "The body to split cannot be its own splitting tool.";

export function newSplitBody(over: Partial<Omit<SplitBodyState, "kind">> = {}): SplitBodyState {
  return { kind: "splitBody", body: null, tools: [], keepOne: false, cutWith: "extended", faces: [], bodies: [], piece: null, active: over.body ? "tool" : "body", ...over };
}

const key = (t: SplitTool): string => (t.kind === "plane" ? JSON.stringify(["plane", t.value]) : t.kind === "face" ? JSON.stringify(["face", t.ref.step, t.ref.role ?? t.ref.index]) : t.kind === "body" ? JSON.stringify(["body", t.body]) : JSON.stringify(["curve", t.sketch, t.curve]));
const allPlanes = (tools: readonly SplitTool[]): boolean => tools.length > 0 && tools.every((t) => t.kind === "plane");

/** What `d`'s second further input takes now: Other tool faces, Other bodies, or nothing (it is not shown). */
export function moreInput(d: SplitBodyState): "faces" | "bodies" | null {
  const tool = d.keepOne ? undefined : d.tools[0];
  if (tool?.kind === "body") return "bodies";
  return tool?.kind !== "face" || d.cutWith === "extended" ? null : d.cutWith === "faces" ? "faces" : "bodies";
}

/** The body whose whole shape cuts, or null: a body picked whole, or the picked face's with Whole body. */
const toolBody = (d: SplitBodyState): string | null => {
  const t = d.keepOne ? undefined : d.tools[0];
  return t?.kind === "body" || (t?.kind === "face" && d.cutWith === "body") ? t.body : null;
};

/** The planes the split sends, in the order that keeps an edited split's own (its sides are told by that order). */
function planesOf(d: SplitBodyState): readonly unknown[] {
  const picked = d.tools.flatMap((t) => (t.kind === "plane" ? [t.value] : []));
  const sorted = (l: readonly unknown[]) => l.map((v) => JSON.stringify(v)).sort().join("\n");
  return d.planes && d.planes.length === picked.length && sorted(d.planes) === sorted(picked) ? d.planes : picked;
}

/** The cut a piece of Keep One Piece is told by. Not its body: another one picked lets go of the piece (withBody), and this
 *  one renamed keeps it. */
export const splitSetup = (d: SplitBodyState): string => JSON.stringify(planesOf(d));

/** Every key a split's tool is told by: an amend takes out those the dialog's tool does not use. */
const TOOL_KEYS = ["plane", "trim_planes", "trim_piece", "tool", "tool_plane", "tool_sheet", "tool_faces", "tool_bodies", "sketch", "line", "curves", "extend"] as const;
const named = (ref: EntityRef): EntityRef => (ref.role !== undefined ? { step: ref.step, role: ref.role } : ref);
/** Whether `f` is the face `ref` of `view`, whichever step names it now (picksFace). */
const isFace = (f: SplitFace, view: Pick<BodyView, "name" | "maker">, ref: EntityRef): boolean => picksFace({ ...f, index: -1 }, view.name, named(ref), view.maker);

function toolParams(d: SplitBodyState): Record<string, unknown> | string {
  const t = d.tools[0];
  if (d.keepOne) return allPlanes(d.tools) ? { trim_planes: [...planesOf(d)] } : "select one or more trimming planes";
  if (!t) return "select the splitting tool: a plane, a face, a body or a sketch curve";
  // An edited split by several planes stays one when a single plane is left of it.
  if (allPlanes(d.tools) && (d.tools.length > 1 || d.planes)) return { trim_planes: [...planesOf(d)] };
  if (t.kind === "plane") return { plane: t.value };
  if (t.kind === "curve") return { sketch: t.sketch, ...(t.curves ? { curves: [...t.curves] } : { line: t.curve }), ...(t.extend === false ? { extend: false } : {}) };
  const whole = toolBody(d);
  if (whole !== null) {
    if (whole === d.body) return SPLIT_ITSELF;
    if (!whole) return "pick the splitting tool again: the body its face was on is not there now";
    const more = d.bodies.filter((b) => b !== whole);
    return { tool: { body: whole }, ...(more.length ? { tool_bodies: more } : {}) };
  }
  if (t.kind === "body") return SPLIT_ITSELF; // not reached: a whole body is answered above
  if (d.cutWith === "faces") {
    const more = d.faces.filter((f) => !sameRef(f.ref, t.ref)).map((f) => named(f.ref));
    return { tool: named(t.ref), tool_sheet: "faces", ...(more.length ? { tool_faces: more } : {}) };
  }
  return { tool: named(t.ref), ...(t.flat ? { tool_plane: true } : {}) };
}

/** The dialog's call: with `keeping` and Keep One Piece, only once a piece is chosen; without, every piece, which a preview
 *  shows to choose from. An edit keeps what the dialog does not show: the point that chose the piece with the name. */
export function splitBodyCall(d: SplitBodyState, keeping = true): OpCall | string {
  if (d.body === null) return "select the body to split";
  const tool = toolParams(d);
  if (typeof tool === "string") return tool;
  const piece = chosenPiece(d);
  if (d.keepOne && keeping && !piece) return "select the piece to keep in the preview, or choose it above";
  const params: Record<string, unknown> = { body: d.body, ...tool, ...(d.keepOne && keeping && piece ? { trim_piece: { sides: [...piece.sides], ...(piece.at ? { at: [...piece.at] } : {}) } } : {}) };
  if (d.editing === undefined) return { op: "execute", id: "solid.split_body", params };
  for (const k of TOOL_KEYS) if (!(k in params)) params[k] = null;
  // One piece is told by its sides, not by a name.
  if (d.keepOne) params["keep_name_at"] = null;
  return { op: "amend", stepId: d.editing, params };
}

/** The piece chosen for the cut as it is now; null once the pieces found have none on its sides (a plane moved since). */
export function chosenPiece(d: SplitBodyState): SplitPieceSide | null {
  if (!d.keepOne || !d.piece || d.pieceOf !== splitSetup(d)) return null;
  const list = knownPieces(d);
  return !list || pieceIndex(list, d.piece) >= 0 ? d.piece : null;
}
/** The pieces found for the cut as it is now. */
export const knownPieces = (d: SplitBodyState): SplitPieces["list"] | null => (d.keepOne && d.pieces?.of === splitSetup(d) ? d.pieces.list : null);

/** Which of `list` is `piece`: on its sides, and where several are, the nearest to its point. -1: none. */
export function pieceIndex(list: SplitPieces["list"], piece: SplitPieceSide | null): number {
  if (!piece) return -1;
  const far = (p: SplitPieceSide) => (piece.at && p.at ? Math.hypot(...piece.at.map((v, i) => v - p.at![i]!)) : 0);
  const on = list.flatMap((p, i) => (p.sides.length === piece.sides.length && p.sides.every((s, k) => s === piece.sides[k]) ? [i] : []));
  return on.sort((a, b) => far(list[a]!) - far(list[b]!))[0] ?? -1;
}

/** Piece `i` of those found, chosen. Its point goes with it only where its sides hold several. */
export function choosePiece(d: SplitBodyState, i: number): Partial<SplitBodyState> {
  const list = knownPieces(d), p = list?.[i];
  if (!list || !p) return { piece: null };
  const alone = list.filter((q) => q.sides.every((s, k) => s === p.sides[k])).length === 1;
  return { piece: { sides: p.sides, ...(alone || !p.at ? {} : { at: p.at }) }, pieceOf: splitSetup(d) };
}

/** Result set to `keepOne`: each mode's planes go over to the other, and no other tool goes into Trimming Planes. */
export function withResult(d: SplitBodyState, keepOne: boolean): Partial<SplitBodyState> {
  if (keepOne === d.keepOne) return {};
  return { keepOne, piece: null, active: d.body === null ? "body" : "tool", ...(keepOne ? { tools: d.tools.filter((t) => t.kind === "plane"), faces: [], bodies: [] } : {}) };
}

/** `t` picked into Splitting tool. A plain pick replaces the tool; a plane with `add` (Ctrl/Cmd or Shift), or once there are
 *  several or in Trimming Planes, joins the planes, or comes out again. */
export function withTool(d: SplitBodyState, t: SplitTool, add: boolean): Partial<SplitBodyState> | string {
  if (d.keepOne && t.kind !== "plane") return "Split Body: Keep One Piece cuts with planes; for another tool, set Result to Keep All Pieces";
  if (t.kind === "body" && t.body === d.body) return SPLIT_ITSELF;
  const fresh = { faces: [], bodies: [] };
  if (t.kind === "plane" && allPlanes(d.tools) && (d.keepOne || d.tools.length > 1 || add)) {
    const has = d.tools.some((x) => key(x) === key(t));
    return { ...fresh, tools: has ? d.tools.filter((x) => key(x) !== key(t)) : [...d.tools, t] };
  }
  // The same body picked whole or by a face keeps how it cuts; another tool starts over.
  return { ...fresh, tools: [t], ...(t.kind === "face" ? {} : { cutWith: "extended" as const }) };
}

/** A body picked, into the input that waits for one; null when none does. */
export function withBody(d: SplitBodyState, body: string): Partial<SplitBodyState> | string | null {
  if (d.active === "body") return { body, piece: null, pieces: null, tools: d.tools.filter((t) => t.kind !== "body" || t.body !== body), bodies: d.bodies.filter((b) => b !== body), active: "tool" };
  if (d.active === "tool") return d.keepOne ? null : withTool(d, { kind: "body", body, label: body }, false);
  if (moreInput(d) !== "bodies") return null;
  if (body === d.body) return SPLIT_ITSELF;
  if (body === toolBody(d)) return "Split Body: that body is the splitting tool already";
  return { bodies: d.bodies.includes(body) ? d.bodies.filter((b) => b !== body) : [...d.bodies, body] };
}

/** Face `index` of `view` as a pick, or why it cannot be one: an edited split takes no face made by it or after it. */
export function splitFace(d: SplitBodyState, snap: Pick<Snapshot, "steps">, view: BodyView, index: number): SplitFace | string {
  const face = view.faces[index];
  if (!face?.ref) return "Split Body: this face has no stable reference yet (its step does not name it by a role)";
  const since = d.editing !== undefined ? faceMadeSince(d.editing, snap, view, face.ref) : null;
  if (since) return `Split Body: this face was made ${since} the split being edited`;
  return { body: view.name, ref: named(face.ref), label: face.label };
}

/** A face of `view` clicked in the view, into the input that waits for one. */
export function withFace(d: SplitBodyState, view: Pick<BodyView, "name" | "maker">, face: SplitFace, flat: boolean, add: boolean): Partial<SplitBodyState> | string | null {
  if (d.active === "tool") return withTool(d, { kind: "face", flat, ...face }, add);
  if (d.active !== "more" || moreInput(d) !== "faces") return null;
  const tool = d.tools[0];
  if (tool?.kind !== "face") return null;
  const same = (f: SplitFace) => isFace(f, view, face.ref);
  if (d.faces.some(same)) return { faces: d.faces.filter((f) => !same(f)) };
  if (same(tool)) return "Split Body: that face is the splitting tool already";
  // An edited split's face may be on a body that is gone; the split itself then says whether they are on one.
  if (tool.body && face.body !== tool.body) return "Split Body: pick the other tool faces on the splitting tool's body";
  return { faces: [...d.faces, face] };
}

/** Whether the dialog holds the face `ref` of `view`. */
export const holdsFace = (d: SplitBodyState, view: Pick<BodyView, "name" | "maker">, ref: EntityRef): boolean => d.tools.some((t) => t.kind === "face" && isFace(t, view, ref)) || (moreInput(d) === "faces" && d.faces.some((f) => isFace(f, view, ref)));

/** The bodies the dialog holds. */
export const splitBodies = (d: SplitBodyState): string[] => [...new Set([d.body, toolBody(d), ...(moreInput(d) === "bodies" ? d.bodies : [])].filter((b) => b !== null))];

/** A plane selected or clicked, as a tool: an origin plane by its name, a construction plane by its step. */
export function planeTool(sel: Sel, snap: Pick<Snapshot, "planes"> | null): SplitTool | null {
  if (sel.kind === "plane") return { kind: "plane", value: sel.name, label: `${sel.name} plane` };
  const step = sel.kind === "cplane" || sel.kind === "feature" ? sel.step : undefined;
  const plane = snap?.planes?.find((p) => p.id === step);
  return plane ? { kind: "plane", value: plane.id, label: plane.name } : null;
}

/** What the selection fills as the dialog opens: the first body is split; planes, or else the first face or further body,
 *  cut it. A design's one body is split without being picked. `flat`: whether a face is. */
export function splitPreselection(selection: readonly Sel[], snap: Pick<Snapshot, "planes" | "steps" | "bodies">, flat: (view: BodyView, index: number) => boolean): SplitBodyState {
  const picked = [...new Set(selection.flatMap((x) => (x.kind === "body" ? [x.body] : [])))];
  const own = [...new Set(snap.bodies.map((b) => b.name))];
  const body = picked[0] ?? (own.length === 1 ? own[0]! : null);
  let d = newSplitBody({ body });
  // A plane selected in the view and by its row is one plane.
  const planes = selection.flatMap((x) => planeTool(x, snap) ?? []).filter((t, i, all) => all.findIndex((x) => key(x) === key(t)) === i);
  if (planes.length) return { ...d, tools: planes };
  for (const x of selection) {
    const view = x.kind === "face" ? snap.bodies.find((b) => b.name === x.body) : undefined;
    const face = x.kind === "face" && view ? splitFace(d, snap, view, x.index) : null;
    if (face && typeof face !== "string" && view && x.kind === "face") return { ...d, tools: [{ kind: "face", flat: flat(view, x.index), ...face }] };
  }
  if (picked.length > 1) d = { ...d, tools: [{ kind: "body", body: picked[1]!, label: picked[1]! }], bodies: picked.slice(2) };
  return d;
}

/** A sketch's curve as its chip shows it, whatever kind of curve it is. */
export const curveLabel = (sketch: string, curve: string, snap: Snapshot | null): string => `${curve} of ${planePickLabel({ sketch }, snap)}`;

const isPlaneName = (v: unknown): boolean => typeof v === "string" || (typeof v === "object" && v !== null && "face" in v);

/** Edit Split Body's dialog for a stored step (null: the card a replay shows, which edits nothing). */
export function splitBodyFromParams(step: string | null, p: Readonly<Record<string, unknown>>, stored: Partial<Pick<StepParams, "bodyNames">> = {}, snap: Snapshot | null = null): SplitBodyState {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const names = stored.bodyNames?.tools;
  const plane = (value: unknown, i: number): SplitTool => ({ kind: "plane", value, label: isPlaneName(value) ? planePickLabel(value, snap) : `Fixed plane ${i + 1}` });
  const face = (ref: EntityRef): SplitFace => {
    const view = faceOwner(snap, ref), found = { body: view?.name ?? "", ref, label: planePickLabel({ face: ref }, snap) };
    return { ...found, label: view?.faces.find((f) => f.ref && isFace(found, view, f.ref))?.label ?? found.label };
  };
  const base = newSplitBody({ body: stored.bodyNames?.target ?? (str(p["body"]) || null), active: "tool", ...(step !== null ? { editing: step } : {}) });
  const planes = p["trim_planes"];
  if (Array.isArray(planes)) {
    const piece = p["trim_piece"] as SplitPieceSide | undefined;
    const d: SplitBodyState = { ...base, tools: planes.map(plane), planes, keepOne: piece !== undefined };
    return piece ? { ...d, piece, pieceOf: splitSetup(d) } : d;
  }
  if (typeof p["sketch"] === "string") {
    const curves = Array.isArray(p["curves"]) ? p["curves"].map(String) : undefined, curve = curves?.[0] ?? str(p["line"]);
    return { ...base, tools: [{ kind: "curve", sketch: p["sketch"], curve, label: curveLabel(p["sketch"], curve, snap), ...(curves ? { curves } : {}), ...(p["extend"] === false ? { extend: false as const } : {}) }] };
  }
  const tool = p["tool"] === undefined ? null : trimTool(p["tool"]);
  if (!tool) return p["plane"] === undefined ? base : { ...base, tools: [plane(p["plane"], 0)] };
  if ("body" in tool) {
    const body = names?.[0] ?? tool.body;
    return { ...base, tools: [{ kind: "body", body, label: body }], bodies: [...(names?.slice(1) ?? (Array.isArray(p["tool_bodies"]) ? p["tool_bodies"].map(String) : []))] };
  }
  const more = p["tool_sheet"] === "faces" && Array.isArray(p["tool_faces"]) ? (p["tool_faces"] as EntityRef[]) : [];
  return { ...base, tools: [{ kind: "face", flat: p["tool_plane"] === true, ...face(tool.face) }], cutWith: p["tool_sheet"] === "faces" ? "faces" : "extended", faces: more.map(face) };
}

// The cameras a design keeps: which way its standard views face (view.frame), and named views that know what they were
// made to show (view.save, view.list, view.delete). All of it is the log's: undone and replayed with the rest, and no part
// of what is built.

import type { Vec3, ViewFrame } from "../../geom/types.js";
import { applyDir, applyPoint, type Mat34 } from "../../geom/placement.js";
import { add, dot } from "../../geom/vec3.js";
import { ROOT_COMPONENT, VIEW_DELETE_COMMAND, VIEW_FRAME_COMMAND, VIEW_SAVE_COMMAND, type SavedView } from "../../log/document.js";
import { frameOf, WORLD_FRAME } from "../../view/viewFrame.js";
import type { Meta, OpResult } from "../cadops.js";
import { worldOf, type Scene, type World } from "../entities.js";
import { badParams, fail, ok, type ErrorBase, type Result } from "../errors.js";
import { samePath } from "../occurrences.js";
import { anglesOf, cameraAt, directionsOf, type Angles, type CameraGiven } from "./camera.js";
import { withContext, type AgentHost } from "./host.js";
import { lookAt, near, printOf, standingOf, type Looked, type Print, type Target } from "./looked.js";

/** A direction a call gives: a vector, or what looks or runs that way. */
export type Direction = Vec3 | Target;

const isVector = (d: Direction): d is Vec3 => Array.isArray(d);
export const sceneOf = (h: AgentHost): Scene => ({ ...h.now(), replayer: h.replayer() });

/** A direction in the world, and what it was read from. */
export function directionOf(doc: Scene, world: World, id: string, d: Direction, pointer: string): { readonly way: Vec3; readonly from: Looked | null } | { readonly error: ErrorBase } {
  if (isVector(d)) return Math.hypot(...d) > 1e-9 ? { way: d, from: null } : { error: badParams(id, pointer, "a direction that is not zero", d) };
  const at = lookAt(doc, world, id, d, pointer);
  if ("error" in at) return at;
  return at.way ? { way: at.way, from: at } : { error: badParams(id, pointer, `something that looks or runs one way (a flat face, a straight edge, a circle, a plane, an axis, a sketch), or a vector: ${at.label} has no one direction`, d) };
}

export interface FrameParams {
  readonly front?: Direction;
  readonly top?: Direction;
  readonly reset?: true;
}

export function setViewFrame(h: AgentHost, p: FrameParams, meta: Meta): Result<OpResult> {
  const id = VIEW_FRAME_COMMAND, was = h.now().folded.viewFrame ?? null;
  const said = (r: Result<OpResult>, now: ViewFrame | null, changed: boolean) => (r.ok ? ok({ ...r.value, frame: now ?? WORLD_FRAME, set: now !== null, was: was ?? WORLD_FRAME, changed } as unknown as OpResult) : r);
  if (p.reset) return was ? said(h.appendOp(id, { reset: true }, meta, h.mintStep(), ROOT_COMPONENT), null, true) : said(h.unchanged(meta), null, false);
  const doc = sceneOf(h), world = worldOf(doc);
  const front = directionOf(doc, world, id, p.front!, "/front");
  if ("error" in front) return fail(front.error);
  const top = directionOf(doc, world, id, p.top!, "/top");
  if ("error" in top) return fail(top.error);
  // An edge runs both ways: which one is meant is the caller's to say, as the picture would stand on its head.
  for (const [k, d] of [["front", front], ["top", top]] as const) {
    if (d.from && !d.from.sided && d.from.kind !== "axis") return fail(withContext(badParams(id, `/${k}`, `a direction with a side to it: ${d.from.label} runs both ways. Give one of the two as a vector`, p[k]), { either: [d.way, d.way.map((x) => -x + 0)] }));
  }
  const frame = frameOf(front.way, top.way);
  if ("wrong" in frame) {
    if (frame.wrong !== "square") return fail(badParams(id, `/${frame.wrong}`, "a direction that is not zero", p[frame.wrong]));
    const e = badParams(id, "/top", `a direction square to \`front\`: the two are ${frame.angle_deg!.toFixed(4)}° apart${frame.nearest_top ? ` (the nearest that is square is ${JSON.stringify(frame.nearest_top)})` : ""}`, p.top);
    return fail(withContext(e, { angle_deg: frame.angle_deg, ...(frame.nearest_top ? { nearest_top: frame.nearest_top } : {}) }));
  }
  const same = (a: Vec3, b: Vec3) => a.every((v, i) => Math.abs(v - b[i]!) < 1e-12);
  const now = was ?? WORLD_FRAME;
  if (same(now.front, frame.front) && same(now.top, frame.top)) return said(h.unchanged(meta), was, false);
  return said(h.appendOp(id, { front: [...frame.front], top: [...frame.top] }, meta, h.mintStep(), ROOT_COMPONENT), frame, true);
}

/** What a saved view keeps of a target: its reference, the body by what made it and where it stands, and its print. */
interface Kept {
  readonly ref: Target;
  readonly label: string;
  /** The body by its maker and its place: a rename does not lose it. */
  readonly of?: { readonly maker: string; readonly path: readonly string[] };
  readonly print: Print;
}

export interface SaveParams {
  readonly name: string;
  readonly camera: CameraGiven;
  readonly targets?: readonly Target[];
  readonly replace?: boolean;
}

/** The names view.apply takes for the standard views, in any letter case. */
const STANDARD = new Set(["front", "back", "top", "bottom", "left", "right", "iso", "home", "isometric", "fit"]);

export function saveView(h: AgentHost, p: SaveParams, meta: Meta): Result<OpResult> {
  const id = VIEW_SAVE_COMMAND, doc = sceneOf(h), name = p.name.trim(), there = doc.folded.views?.get(name);
  if (!name) return fail(badParams(id, "/name", "a name", p.name));
  if (STANDARD.has(name.toLowerCase())) return fail(badParams(id, "/name", "a name that is not a standard view's (front, back, top, bottom, left, right, iso, isometric, home, fit)", p.name));
  if (there && !p.replace) return fail(badParams(id, "/replace", `true, to save over the view "${name}" there is, or another name`, p.replace));
  const given = anglesOf(id, "/camera", p.camera);
  if ("error" in given) return fail(given.error);
  const world = worldOf(doc), kept: Kept[] = [], looked: Looked[] = [];
  for (const [k, t] of (p.targets ?? []).entries()) {
    const at = lookAt(doc, world, id, t, `/targets/${k}`);
    if ("error" in at) return fail(at.error);
    if ("face" in at.ref || "edge" in at.ref) return fail(badParams(id, `/targets/${k}`, `something a name leads to, which an edit keeps: ${at.label} has none. Name its body instead`, t));
    const body = at.body === undefined ? undefined : world.bodies.get(at.body)!;
    kept.push({ ref: at.ref, label: at.label, ...(body ? { of: { maker: body.maker, path: [...body.path] } } : {}), print: printOf(at) });
    looked.push(at);
  }
  const r = h.appendOp(id, { name, camera: { ...given.camera }, targets: kept as unknown as Record<string, unknown>[] }, meta, h.mintStep(), ROOT_COMPONENT);
  return r.ok ? ok({ ...r.value, view: name, camera: given.camera, targets: looked.map((t) => ({ kind: t.kind, label: t.label, ref: t.ref })), replaced: there !== undefined } as unknown as OpResult) : r;
}

export function deleteView(h: AgentHost, p: { readonly name: string }, meta: Meta): Result<OpResult> {
  const names = [...(h.now().folded.views?.keys() ?? [])], name = p.name.trim();
  if (!names.includes(name)) return fail(withContext(badParams(VIEW_DELETE_COMMAND, "/name", `a saved view (${names.map((n) => JSON.stringify(n)).join(", ") || "there is none"})`, p.name), { candidates: names }));
  const r = h.appendOp(VIEW_DELETE_COMMAND, { name }, meta, h.mintStep(), ROOT_COMPONENT);
  return r.ok ? ok({ ...r.value, deleted: name, left: names.filter((n) => n !== name) } as unknown as OpResult) : r;
}

export type TargetStatus = "same" | "moved" | "changed" | "missing";
export interface ViewRow {
  readonly name: string;
  readonly saved_at_revision: number;
  readonly intent: string;
  readonly camera: Angles;
  /** current: nothing it shows has changed; moved: all of it moved as one, and `camera_now` went with it; stale: a target
   *  changed, is gone, or they moved apart; untied: it names no target, so nothing says whether it still shows the same. */
  readonly status: "current" | "moved" | "stale" | "untied";
  readonly camera_now?: Angles;
  readonly targets: readonly { readonly kind: string; readonly label: string; readonly ref: Target; readonly status: TargetStatus; readonly what?: string }[];
}

/** Where a camera goes with a rigid move of what it looks at. */
function carried(c: Angles, by: Mat34): Angles {
  const { back, up } = directionsOf(c);
  return cameraAt(applyPoint(by, c.target), applyDir(by, back), applyDir(by, up), { distance: c.distance }, c.fov);
}

/** How a saved view stands to the design as it is now. */
export function viewRow(doc: Scene, world: World, v: SavedView): ViewRow {
  const camera = v.camera as unknown as Angles, moves: Mat34[] = [];
  const targets = (v.targets as unknown as readonly Kept[]).map((t) => {
    const body = t.of && [...world.bodies.values()].find((b) => b.maker === t.of!.maker && samePath(b.path, t.of!.path));
    const ref = body && "body" in t.ref ? ({ ...t.ref, body: body.name } as Target) : t.ref;
    const at = t.of && !body ? { error: null } : lookAt(doc, world, "view.list", ref, "");
    const row = { kind: t.print.kind, label: t.label, ref };
    if ("error" in at) return { ...row, status: "missing" as const, what: t.of && !body ? "its body is gone" : "nothing has that name any more" };
    const s = standingOf(t.print, at);
    if (s.status === "moved") moves.push(s.by);
    return { ...row, label: at.label, status: s.status, ...(s.status === "changed" ? { what: s.what } : {}) };
  });
  const sound = targets.every((t) => t.status === "same" || t.status === "moved");
  const together = moves.length === targets.length && moves.every((m) => near(m, moves[0]!));
  const status = !targets.length ? "untied" : !sound || (moves.length > 0 && !together) ? "stale" : moves.length ? "moved" : "current";
  return { name: v.name, saved_at_revision: v.revision, intent: v.intent, camera, status, ...(status === "moved" ? { camera_now: carried(camera, moves[0]!) } : {}), targets };
}

/** The component of `v` square to the unit vector `n`. */
export const flat = (v: Vec3, n: Vec3): Vec3 => add(v, n, -dot(v, n));

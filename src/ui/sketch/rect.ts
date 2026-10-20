// The 2-point rectangle tool (R), ported from ui-egui tools.rs and sketch_dims.rs: the first click places a corner,
// the second the opposite corner (or press, drag and release); Width and Height value boxes follow the cursor until
// typed in (a typed box is locked), Tab cycles them, Enter places the corner, Esc clears the pending corner and a
// second Esc ends the tool. After a rectangle the tool stays active.

import { create } from "zustand";
import type { SketchView } from "../../ops/cadops";
import { useStore } from "../store";
import { camera, gridStep, halfHeight } from "../viewport/camera";
import { onPlane, pixelSize } from "../viewport/view";
import { formatLength, parseLength, snapPoint, type P2 } from "./snap";

export interface RectToolState {
  /** Cursor after snapping, sketch coordinates; null when off the plane. */
  readonly cursor: P2 | null;
  readonly label: string | null;
  readonly cursorPx: { x: number; y: number } | null;
  readonly width: string;
  readonly height: string;
  readonly locked: { readonly width: boolean; readonly height: boolean };
  readonly focus: "width" | "height" | null;
  /** Where the press that started the shape was (press-drag-release, viewport.rs:2537-2548). */
  readonly pressAt: { x: number; y: number } | null;
}

const initial: RectToolState = { cursor: null, label: null, cursorPx: null, width: "", height: "", locked: { width: false, height: false }, focus: null, pressAt: null };
export const useRectTool = create<RectToolState>()(() => initial);

export function activeSketch(): SketchView | null {
  const s = useStore.getState();
  const id = s.snapshot?.state.activeSketch;
  return s.snapshot?.sketches.find((k) => k.stepId === id) ?? null;
}

function toSketch(sk: SketchView, x: number, y: number): P2 | null {
  const f = sk.frame;
  const w = onPlane(x, y, f.origin, f.normal);
  if (!w) return null;
  const d = [w[0] - f.origin[0], w[1] - f.origin[1], w[2] - f.origin[2]];
  return [d[0]! * f.xDir[0] + d[1]! * f.xDir[1] + d[2]! * f.xDir[2], d[0]! * f.yDir[0] + d[1]! * f.yDir[1] + d[2]! * f.yDir[2]];
}

function snapAt(sk: SketchView, x: number, y: number, mods: { ctrl: boolean; alt: boolean; shift: boolean }): { pos: P2; label: string | null } | null {
  const raw = toSketch(sk, x, y);
  if (!raw) return null;
  const pos = new Map(sk.points.map((p) => [p.id, p.pos]));
  const lines = sk.curves.flatMap((c) => {
    const a = pos.get(c.start), b = pos.get(c.end);
    return a && b ? [{ id: c.id, a, b }] : [];
  });
  return snapPoint({
    cursor: raw,
    px: pixelSize(camera.get()),
    points: sk.points,
    lines,
    minor: gridStep(halfHeight(camera.get())).minor,
    snapOn: useStore.getState().snap,
    suppress: mods.ctrl || mods.alt,
    midpointsOnly: mods.shift,
  });
}

/** The opposite corner: the cursor, with typed (locked) sizes taking over their axis in the cursor's direction. */
export function secondCorner(first: P2, st: RectToolState): P2 | null {
  const c = st.cursor ?? first;
  const sx = Math.sign(c[0] - first[0]) || 1, sy = Math.sign(c[1] - first[1]) || 1;
  const w = st.locked.width ? parseLength(st.width) : Math.abs(c[0] - first[0]);
  const h = st.locked.height ? parseLength(st.height) : Math.abs(c[1] - first[1]);
  if (w === null || h === null) return null;
  return [first[0] + sx * Math.abs(w), first[1] + sy * Math.abs(h)];
}

export function rectMove(x: number, y: number, mods: { ctrl: boolean; alt: boolean; shift: boolean }): void {
  const sk = activeSketch();
  if (!sk) return;
  const s = snapAt(sk, x, y, mods);
  const tool = useStore.getState().tool;
  const st = useRectTool.getState();
  const first = tool?.first ?? null;
  const patch: { -readonly [K in keyof RectToolState]?: RectToolState[K] } = { cursor: s?.pos ?? null, label: s?.label ?? null, cursorPx: { x, y } };
  if (first && s) {
    if (!st.locked.width) patch.width = formatLength(Math.abs(s.pos[0] - first[0]));
    if (!st.locked.height) patch.height = formatLength(Math.abs(s.pos[1] - first[1]));
  }
  useRectTool.setState(patch);
}

export function rectPress(x: number, y: number): void {
  useRectTool.setState({ pressAt: { x, y } });
}

/** A click (or a release far from the press) places the next corner. */
export async function rectClick(x: number, y: number, released: boolean): Promise<void> {
  const st = useRectTool.getState();
  const press = st.pressAt;
  useRectTool.setState({ pressAt: null });
  const tool = useStore.getState().tool;
  if (!tool || !st.cursor) return;
  // A release within 24 px of its press is the click itself (viewport.rs:408, 2537-2548).
  if (released && (!press || Math.hypot(x - press.x, y - press.y) < 24)) return;
  if (!tool.first) return startRect(st.cursor);
  await placeSecond();
}

function startRect(at: P2): void {
  useStore.getState().setTool({ kind: "rectangle", first: at });
  useRectTool.setState({ width: formatLength(0), height: formatLength(0), locked: { width: false, height: false }, focus: "width" });
}

export async function placeSecond(): Promise<void> {
  const s = useStore.getState();
  const first = s.tool?.first;
  if (!first) {
    const st = useRectTool.getState();
    if (st.cursor) startRect(st.cursor);
    return;
  }
  const p1 = secondCorner(first, useRectTool.getState());
  if (!p1) return s.say("2-Point Rectangle: a typed size must be a length such as 20 or 20 mm (expressions are not ported yet)", true);
  if (Math.abs(p1[0] - first[0]) < 1e-6 || Math.abs(p1[1] - first[1]) < 1e-6) return; // a degenerate shape is never attempted (tools.rs:198)
  s.setTool({ kind: "rectangle", first: null });
  useRectTool.setState({ ...initial, cursor: useRectTool.getState().cursor, cursorPx: useRectTool.getState().cursorPx });
  await s.mutate({ op: "sketch.rectangle.two_point", params: { p0: [first[0], first[1]], p1: [p1[0], p1[1]] } }, `a ${Math.abs(p1[0] - first[0]).toFixed(2)} × ${Math.abs(p1[1] - first[1]).toFixed(2)} mm rectangle`);
}

/** Esc (and right-click): a pending corner is dropped and the tool stays; otherwise the tool ends (tools.rs:542-562). */
export function rectEscape(): void {
  const s = useStore.getState();
  if (s.tool?.first) {
    s.setTool({ kind: "rectangle", first: null });
    useRectTool.setState({ ...initial, cursor: useRectTool.getState().cursor, cursorPx: useRectTool.getState().cursorPx });
  } else {
    s.setTool(null);
    useRectTool.setState(initial);
  }
}

export function setRectValue(which: "width" | "height", text: string): void {
  const st = useRectTool.getState();
  useRectTool.setState({ [which]: text, locked: { ...st.locked, [which]: true } } as Partial<RectToolState>);
}

export function cycleRectFocus(backwards: boolean): void {
  const f = useRectTool.getState().focus;
  void backwards; // two boxes: either direction alternates
  useRectTool.setState({ focus: f === "width" ? "height" : "width" });
}
